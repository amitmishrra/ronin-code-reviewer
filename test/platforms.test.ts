import { describe, expect, it } from "vitest";
import type { PullRequest, ReviewComment } from "../src/core/types.js";
import { BitbucketClient } from "../src/vcs/bitbucket.js";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { GitHubAppAuth } from "../src/vcs/github-app.js";
import { GitHubClient } from "../src/vcs/github.js";
import { GitLabClient } from "../src/vcs/gitlab.js";
import { PATCH, json, mockFetch, on } from "./helpers.js";

const added: ReviewComment = { path: "app.py", line: 3, body: "added-line comment", severity: "major" };
const context: ReviewComment = { path: "app.py", line: 5, body: "context-line comment", severity: "minor", oldPath: "app.py", oldLine: 4 };

describe("GitHub", () => {
  it("reads a PR and paginates files", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ filename: `f${i}.ts`, status: "modified", patch: PATCH }));
    const { fetch, calls } = mockFetch(
      on("GET", /\/repos\/o\/r\/pulls\/7$/, () => json({ title: "T", body: null, head: { sha: "h1" }, base: { sha: "b1" }, html_url: "u", draft: false })),
      on("GET", /\/pulls\/7\/files$/, (c) =>
        json(c.url.searchParams.get("page") === "1" ? page1 : [{ filename: "img.png", status: "added" }, { filename: "n.ts", previous_filename: "o.ts", status: "renamed", patch: PATCH }]),
      ),
    );
    const gh = new GitHubClient("tok", "https://api.github.com", fetch);
    const pr = await gh.getPullRequest("o/r", 7);
    expect(pr).toMatchObject({ headSha: "h1", description: "", title: "T" });
    const files = await gh.getFiles(pr);
    expect(files).toHaveLength(102);
    expect(files[100]).toMatchObject({ path: "img.png", status: "added", binary: true });
    expect(files[101]).toMatchObject({ path: "n.ts", oldPath: "o.ts", status: "renamed" });
    expect(calls[0].headers.authorization).toBe("Bearer tok");
  });

  it("posts one review with inline comments, and falls back on 422", async () => {
    const pr = { repo: "o/r", number: 7, headSha: "h1" } as PullRequest;
    let first = true;
    const { fetch, calls } = mockFetch(
      on("POST", /\/pulls\/7\/reviews$/, () => {
        if (first) return (first = false), json({ message: "Unprocessable: line must be part of the diff" }, 422);
        return json({ id: 1 });
      }),
    );
    await new GitHubClient("tok", undefined, fetch).postReview(pr, "SUMMARY <!-- ronin-review -->", [added]);
    expect(calls[0].body).toEqual({
      commit_id: "h1",
      body: "SUMMARY <!-- ronin-review -->",
      event: "COMMENT",
      comments: [{ path: "app.py", line: 3, side: "RIGHT", body: "added-line comment" }],
    });
    expect(calls[1].body.comments).toBeUndefined();
    expect(calls[1].body.body).toContain("`app.py:3` added-line comment");
  });
});

describe("GitHub App (Ronin bot identity)", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

  it("signs a JWT, finds the installation, and caches the installation token", async () => {
    const { fetch, calls } = mockFetch(
      on("GET", /\/repos\/o\/r\/installation$/, () => json({ id: 42 })),
      on("POST", /\/app\/installations\/42\/access_tokens$/, () => json({ token: "ghs_inst", expires_at: new Date(Date.now() + 3600_000).toISOString() })),
      on("GET", /\/repos\/o\/r\/pulls\/7$/, () => json({ title: "T", head: { sha: "h" }, base: { sha: "b" } })),
    );
    const auth = new GitHubAppAuth("123", pem.replace(/\n/g, "\\n"), "https://api.github.com", fetch); // escaped newlines, as in .env
    const gh = new GitHubClient(auth, "https://api.github.com", fetch);
    await gh.getPullRequest("o/r", 7);
    await gh.getPullRequest("o/r", 7);

    const jwt = calls[0].headers.authorization.replace("Bearer ", "");
    const [h, b, sig] = jwt.split(".");
    expect(createVerify("RSA-SHA256").update(`${h}.${b}`).verify(publicKey, Buffer.from(sig, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(b, "base64url").toString()).iss).toBe("123");
    expect(calls.filter((c) => c.url.pathname.endsWith("/access_tokens"))).toHaveLength(1);
    expect(calls.filter((c) => c.url.pathname.endsWith("/pulls/7")).map((c) => c.headers.authorization)).toEqual(["Bearer ghs_inst", "Bearer ghs_inst"]);
  });

  it("explains when the app is not installed on the repo", async () => {
    const { fetch } = mockFetch(on("GET", /\/installation$/, () => json({ message: "Not Found" }, 404)));
    await expect(new GitHubAppAuth("1", pem, undefined, fetch).tokenFor("o/r")).rejects.toThrow("not installed on o/r");
  });

  it("edits one status card in place, reacts to the asking comment, and runs a check", async () => {
    const { fetch, calls } = mockFetch(
      on("GET", /\/installation$/, () => json({ id: 1 })),
      on("POST", /access_tokens$/, () => json({ token: "t", expires_at: new Date(Date.now() + 3600_000).toISOString() })),
      on("GET", /\/issues\/7\/comments$/, () => json([{ id: 5, body: "hi" }, { id: 99, body: "old card <!-- ronin-status -->" }])),
      on("POST", /\/reactions$/, () => json({ id: 1 }, 201)),
      on("POST", /\/check-runs$/, () => json({ id: 55 }, 201)),
      on("PATCH", /./, () => json({})),
    );
    const gh = new GitHubClient(new GitHubAppAuth("1", pem, undefined, fetch), undefined, fetch);
    const pr = { repo: "o/r", number: 7, headSha: "abcdef123456", url: "https://github.com/o/r/pull/7" } as PullRequest;
    const progress = await gh.startProgress(pr, { command: "/ronin", trigger: { kind: "issue_comment", id: 321 } });
    await progress.update("Reviewing 3 files · part 2 of 4", 0.5);
    await progress.finish({ review: { summary: "s", comments: [], notes: [], filesReviewed: ["a"], filesSkipped: [] }, reviewUrl: "https://r" });

    const by = (m: string, re: RegExp) => calls.filter((c) => c.method === m && re.test(c.url.pathname));
    expect(by("POST", /issues\/7\/comments$/)).toHaveLength(0); // reused the existing card
    const cardEdits = by("PATCH", /issues\/comments\/99$/).map((c) => c.body.body as string);
    expect(cardEdits[0]).toContain("Ronin is reviewing");
    expect(cardEdits[1]).toContain("part 2 of 4");
    expect(cardEdits[1]).toContain("50%");
    expect(cardEdits.at(-1)).toContain("clean cut");
    expect(cardEdits.at(-1)).toContain("[Read the full review →](https://r)");
    expect(by("POST", /issues\/comments\/321\/reactions$/).map((c) => c.body.content)).toEqual(["eyes", "rocket"]);
    expect(by("POST", /check-runs$/)[0].body).toMatchObject({ name: "Ronin", head_sha: "abcdef123456", status: "in_progress" });
    expect(by("PATCH", /check-runs\/55$/).at(-1)!.body).toMatchObject({ status: "completed", conclusion: "success", details_url: "https://r" });
  });
});

describe("GitLab", () => {
  const MR = { title: "T", description: "D", web_url: "u", diff_refs: { base_sha: "b", start_sha: "s", head_sha: "h" } };

  it("waits for diff_refs, paginates /diffs and URL-encodes nested project paths", async () => {
    let n = 0;
    const { fetch, calls } = mockFetch(
      on("GET", /merge_requests\/3$/, () => json(n++ === 0 ? { ...MR, diff_refs: null } : MR)),
      on("GET", /merge_requests\/3\/diffs$/, (c) =>
        c.url.searchParams.get("page") === "1"
          ? json([{ old_path: "a.py", new_path: "a.py", diff: PATCH }], 200, { "x-next-page": "2" })
          : json([{ old_path: "x.py", new_path: "y.py", renamed_file: true, diff: PATCH }, { old_path: "z.py", new_path: "z.py", deleted_file: true, diff: "" }], 200, { "x-next-page": "" }),
      ),
    );
    const gl = new GitLabClient("tok", "https://gitlab.example.com/", fetch, async () => {});
    const pr = await gl.getPullRequest("grp/sub/proj", 3);
    expect(pr).toMatchObject({ headSha: "h", baseSha: "b", startSha: "s" });
    expect(calls[0].url.toString()).toBe("https://gitlab.example.com/api/v4/projects/grp%2Fsub%2Fproj/merge_requests/3");
    expect(calls[0].headers["private-token"]).toBe("tok");
    const files = await gl.getFiles(pr);
    expect(files.map((f) => [f.path, f.status])).toEqual([["a.py", "modified"], ["y.py", "renamed"], ["z.py", "deleted"]]);
  });

  it("falls back to /changes on old GitLab", async () => {
    const { fetch } = mockFetch(
      on("GET", /\/diffs$/, () => json({ message: "404" }, 404)),
      on("GET", /\/changes$/, () => json({ changes: [{ old_path: "a", new_path: "a", diff: PATCH }] })),
    );
    const files = await new GitLabClient("t", undefined, fetch).getFiles({ repo: "p", number: 1 } as PullRequest);
    expect(files).toHaveLength(1);
  });

  it("posts positioned discussions (old_line for context lines) and the summary note", async () => {
    const pr = { repo: "g/p", number: 3, headSha: "h", baseSha: "b", startSha: "s" } as PullRequest;
    let d = 0;
    const { fetch, calls } = mockFetch(
      on("POST", /\/discussions$/, () => (d++ === 0 ? json({}, 201) : json({ message: "line_code invalid" }, 400))),
      on("POST", /\/notes$/, () => json({}, 201)),
    );
    await new GitLabClient("t", undefined, fetch).postReview(pr, "SUM", [added, context]);
    expect(calls[0].body.position).toEqual({ position_type: "text", base_sha: "b", start_sha: "s", head_sha: "h", old_path: "app.py", new_path: "app.py", new_line: 3 });
    expect(calls[1].body.position.old_line).toBe(4);
    expect(calls[2].url.pathname).toMatch(/\/notes$/);
    expect(calls[2].body.body).toContain("`app.py:5` context-line comment"); // the rejected one
    expect(calls[2].body.body).not.toContain("added-line comment");
  });
});

describe("Bitbucket", () => {
  it("uses Bearer for access tokens and Basic for API tokens", async () => {
    const m1 = mockFetch(on("GET", /pullrequests\/9$/, () => json({ title: "T", source: { commit: { hash: "h" } }, destination: { commit: { hash: "b" } }, links: { html: { href: "u" } } })));
    const pr = await new BitbucketClient("tok", "", undefined, m1.fetch).getPullRequest("ws/repo", 9);
    expect(pr).toMatchObject({ headSha: "h", baseSha: "b", url: "u" });
    expect(m1.calls[0].headers.authorization).toBe("Bearer tok");

    const m2 = mockFetch(on("GET", /pullrequests\/9$/, () => json({ title: "T" })));
    await new BitbucketClient("tok", "me@example.com", undefined, m2.fetch).getPullRequest("ws/repo", 9);
    expect(m2.calls[0].headers.authorization).toBe(`Basic ${Buffer.from("me@example.com:tok").toString("base64")}`);
  });

  it("parses the raw diff and posts inline + summary comments", async () => {
    const diff = `diff --git a/app.py b/app.py\n--- a/app.py\n+++ b/app.py\n${PATCH}\n`;
    const { fetch, calls } = mockFetch(
      on("GET", /\/diff$/, () => new Response(diff)),
      on("POST", /\/comments$/, () => json({}, 201)),
    );
    const bb = new BitbucketClient("t", "", undefined, fetch);
    const pr = { repo: "ws/repo", number: 9 } as PullRequest;
    const files = await bb.getFiles(pr);
    expect(files[0].path).toBe("app.py");
    await bb.postReview(pr, "SUM", [added]);
    expect(calls[1].body).toEqual({ content: { raw: "added-line comment" }, inline: { path: "app.py", to: 3 } });
    expect(calls[2].body).toEqual({ content: { raw: "SUM" } });
  });
});
