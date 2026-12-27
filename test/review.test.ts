import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config/index.js";
import { parsePatch } from "../src/core/diff.js";
import { renderSummary } from "../src/core/format.js";
import type { LLM } from "../src/llm/index.js";
import { Reviewer, parseModelJson, runReview } from "../src/core/review.js";
import type { FileDiff, PullRequest, ReviewComment } from "../src/core/types.js";
import type { VCSClient } from "../src/vcs/base.js";
import { PATCH } from "./helpers.js";

class FakeLLM implements LLM {
  model = "fake-model";
  prompts: string[] = [];
  constructor(private replies: string[]) {}
  async complete(_system: string, user: string) {
    this.prompts.push(user);
    return this.replies.shift() ?? '{"summary":"ok","comments":[]}';
  }
}

const PR: PullRequest = { platform: "github", repo: "o/r", number: 1, title: "Add mode", description: "", headSha: "abc", baseSha: "def", url: "", draft: false };
const FILE: FileDiff = { path: "app.py", status: "modified", hunks: parsePatch(PATCH) };

describe("parseModelJson", () => {
  it("handles fences, think blocks and surrounding prose", () => {
    expect(parseModelJson('<think>hmm {"x":1}</think>Sure!\n```json\n{"summary":"s","comments":[]}\n```')).toEqual({ summary: "s", comments: [] });
    expect(parseModelJson('Here: {"a": {"b": 1}} done')).toEqual({ a: { b: 1 } });
    expect(() => parseModelJson("no json here")).toThrow();
  });
});

describe("Reviewer", () => {
  const settings = () => ({ ...defaultConfig().review });

  it("anchors comments, snaps near misses, demotes bad lines to notes, filters severity", async () => {
    const llm = new FakeLLM([
      JSON.stringify({
        summary: "File handle leaks.",
        comments: [
          { path: "app.py", line: 3, severity: "major", category: "reliability", body: "File is never closed." },
          { path: "app.py", line: 7, severity: "high", body: "Off by two; snaps to line 5." },
          { path: "app.py", line: 99, severity: "minor", body: "Not in diff." },
          { path: "other.py", line: 1, severity: "critical", body: "Unknown file." },
          { path: "app.py", line: 4, severity: "nit", body: "Dropped by min_severity." },
          { path: "app.py", line: 4, severity: "minor", body: "" },
        ],
      }),
    ]);
    const review = await new Reviewer(llm, settings()).review(PR, [FILE]);
    expect(review.summary).toBe("File handle leaks.");
    expect(review.comments.map((c) => [c.line, c.severity, c.oldLine])).toEqual([
      [3, "major", undefined], // added line: no old line
      [5, "major", 4], // context line: GitLab needs old line
    ]);
    expect(review.notes).toHaveLength(2);
    expect(review.notes[0]).toContain("app.py:99");
    expect(llm.prompts[0]).toContain('     2 + def load(path, mode="r"):');
  });

  it("retries once on bad JSON, then falls back to plain text", async () => {
    const llm = new FakeLLM(["not json", "still not json"]);
    const review = await new Reviewer(llm, settings()).review(PR, [FILE]);
    expect(llm.prompts).toHaveLength(2);
    expect(llm.prompts[1]).toContain("not valid JSON");
    expect(review.summary).toBe("still not json");
  });

  it("skips ignored, deleted and binary files, honours max_files, and chunks big diffs", async () => {
    const files: FileDiff[] = [
      { path: "package-lock.json", status: "modified", hunks: parsePatch(PATCH) },
      { path: "gone.py", status: "deleted", hunks: parsePatch(PATCH) },
      { path: "img.png", status: "added", hunks: [], binary: true },
      ...Array.from({ length: 4 }, (_, i) => ({ path: `f${i}.py`, status: "modified" as const, hunks: parsePatch(PATCH) })),
    ];
    const llm = new FakeLLM([]);
    const review = await new Reviewer(llm, { ...settings(), max_files: 3, max_chunk_chars: 200 }).review(PR, files);
    expect(review.filesReviewed).toEqual(["f0.py", "f1.py", "f2.py"]);
    expect(review.filesSkipped).toEqual(["package-lock.json", "gone.py", "img.png", "f3.py"]);
    expect(llm.prompts.length).toBe(3);
    expect(llm.prompts[0]).toContain("part 1 of 3");
  });

  it("runReview posts a rendered summary and formatted comments", async () => {
    const posted: { summary: string; comments: ReviewComment[] }[] = [];
    const vcs: VCSClient = {
      platform: "github",
      getPullRequest: async () => PR,
      getFiles: async () => [FILE],
      postReview: async (_pr, summary, comments) => void posted.push({ summary, comments }),
    };
    const llm = new FakeLLM([JSON.stringify({ summary: "Looks risky.", comments: [{ path: "app.py", line: 3, severity: "critical", category: "bug", body: "Leak." }] })]);
    await runReview(vcs, new Reviewer(llm, settings()), "o/r", 1);
    expect(posted[0].summary).toContain("## ⚔️ Ronin Review");
    expect(posted[0].summary).toContain("> [!CAUTION]");
    expect(posted[0].summary).toContain("Blocking issues");
    expect(posted[0].summary).not.toContain("fake-model");
    expect(posted[0].summary).not.toContain("file(s) with");
    expect(posted[0].comments[0].body).toBe("**🔴 Critical** · `bug`\n\nLeak.");

    posted.length = 0;
    await runReview(vcs, new Reviewer(new FakeLLM([]), settings()), "o/r", 1, { dryRun: true });
    expect(posted).toHaveLength(0);
  });

  it("runReview drives the loading indicator and clears it on success or failure", async () => {
    const events: string[] = [];
    const vcs: VCSClient = {
      platform: "github",
      getPullRequest: async () => PR,
      getFiles: async () => [FILE],
      postReview: async () => void events.push("posted"),
      startProgress: async () => ({
        update: async (s, f) => void events.push(`update:${s}@${f}`),
        finish: async (r) => void events.push("review" in r ? "finish:ok" : "finish:error"),
      }),
    };
    await runReview(vcs, new Reviewer(new FakeLLM([JSON.stringify({ summary: "ok", comments: [] })]), settings()), "o/r", 1);
    expect(events).toEqual(["update:Scouting the diff…@0.05", "update:Reviewing 1 file…@0.15", "update:Writing up the verdict…@0.9", "posted", "finish:ok"]);

    events.length = 0;
    const failing = { ...vcs, postReview: async () => { throw new Error("boom"); } };
    await expect(runReview(failing, new Reviewer(new FakeLLM([JSON.stringify({ summary: "ok" })]), settings()), "o/r", 1)).rejects.toThrow("boom");
    expect(events.at(-1)).toBe("finish:error");
  });

  it("renders a summary with skipped files", () => {
    const md = renderSummary({ summary: "s", comments: [], notes: ["n1"], filesReviewed: ["a"], filesSkipped: ["b.lock"] }, { command: "/ronin" });
    expect(md).toContain("Clean cut");
    expect(md).toContain("comment <code>/ronin</code> to run again");
    expect(md).toContain("1 file reviewed</b> · 1 skipped");
    expect(md).toContain("- n1");
    expect(md).toContain("- `b.lock`");
  });
});
