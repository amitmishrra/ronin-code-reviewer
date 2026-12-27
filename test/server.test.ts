import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configFromObject, defaultConfig, validateConfig } from "../src/config/index.js";
import type { LLM } from "../src/llm/index.js";
import { ReviewRunner } from "../src/server/runner.js";
import { createApp } from "../src/server/app.js";
import { parsePrUrl } from "../src/core/urls.js";
import type { PullRequest } from "../src/core/types.js";
import type { VCSClient } from "../src/vcs/base.js";
import { bitbucketJob, githubJob, gitlabJob, type Job } from "../src/server/webhooks.js";
import { PATCH } from "./helpers.js";
import { parsePatch } from "../src/core/diff.js";

const T = defaultConfig().triggers;

describe("webhook event mapping", () => {
  it("GitHub", () => {
    const base = { repository: { full_name: "o/r" }, pull_request: { number: 5, draft: false } };
    expect(githubJob("pull_request", { ...base, action: "opened" }, T)).toMatchObject({ repo: "o/r", number: 5, force: false });
    expect(githubJob("pull_request", { ...base, action: "synchronize" }, T)).toBeNull(); // on_push off by default
    expect(githubJob("pull_request", { ...base, action: "synchronize" }, { ...T, on_push: true })).not.toBeNull();
    expect(githubJob("pull_request", { ...base, action: "opened", pull_request: { number: 5, draft: true } }, T)).toBeNull();
    const comment = { action: "created", repository: { full_name: "o/r" }, issue: { number: 5, pull_request: {} }, comment: { body: "/ronin please" } };
    expect(githubJob("issue_comment", comment, T)).toMatchObject({ number: 5, force: true });
    expect(githubJob("issue_comment", { ...comment, comment: { body: "lgtm" } }, T)).toBeNull();
    expect(githubJob("issue_comment", { ...comment, comment: { body: "/ronin", user: { type: "Bot" } } }, T)).toBeNull();
    expect(githubJob("issue_comment", { ...comment, comment: { id: 9, body: "/ronin" } }, T)).toMatchObject({ trigger: { kind: "issue_comment", id: 9 } });
    const inline = { action: "created", repository: { full_name: "o/r" }, pull_request: { number: 5 }, comment: { id: 77, body: "/ronin" } };
    expect(githubJob("pull_request_review_comment", inline, T)).toMatchObject({ number: 5, force: true, trigger: { kind: "review_comment", id: 77 } });
    expect(githubJob("pull_request_review_comment", { ...inline, comment: { id: 78, body: "nit: rename" } }, T)).toBeNull();
    expect(githubJob("ping", { repository: { full_name: "o/r" } }, T)).toBeNull();
  });

  it("GitLab", () => {
    const mr = (attrs: object, extra: object = {}) => ({ project: { path_with_namespace: "g/p" }, object_attributes: { iid: 4, ...attrs }, ...extra });
    expect(gitlabJob("Merge Request Hook", mr({ action: "open" }), T)).toMatchObject({ repo: "g/p", number: 4 });
    expect(gitlabJob("Merge Request Hook", mr({ action: "update", oldrev: "x" }), T)).toBeNull();
    expect(gitlabJob("Merge Request Hook", mr({ action: "update", oldrev: "x" }), { ...T, on_push: true })).not.toBeNull();
    expect(gitlabJob("Merge Request Hook", mr({ action: "update" }, { changes: { draft: { previous: true, current: false } } }), T)).toMatchObject({ reason: "marked ready" });
    expect(gitlabJob("Merge Request Hook", mr({ action: "open", draft: true }), T)).toBeNull();
    const note = { project: { path_with_namespace: "g/p" }, object_attributes: { noteable_type: "MergeRequest", note: "/ronin" }, merge_request: { iid: 4 } };
    expect(gitlabJob("Note Hook", note, T)).toMatchObject({ force: true });
  });

  it("Bitbucket", () => {
    const p = { repository: { full_name: "ws/r" }, pullrequest: { id: 2 } };
    expect(bitbucketJob("pullrequest:created", p, T)).toMatchObject({ repo: "ws/r", number: 2 });
    expect(bitbucketJob("pullrequest:updated", p, T)).toBeNull();
    expect(bitbucketJob("pullrequest:comment_created", { ...p, comment: { content: { raw: "/ronin" } } }, T)).toMatchObject({ force: true });
  });
});

describe("parsePrUrl", () => {
  it("recognises all three platforms", () => {
    expect(parsePrUrl("https://github.com/o/r/pull/12")).toEqual({ platform: "github", repo: "o/r", number: 12 });
    expect(parsePrUrl("https://git.corp.io/a/b/c/-/merge_requests/34/diffs")).toEqual({ platform: "gitlab", repo: "a/b/c", number: 34 });
    expect(parsePrUrl("https://bitbucket.org/ws/repo/pull-requests/56/overview")).toEqual({ platform: "bitbucket", repo: "ws/repo", number: 56 });
    expect(() => parsePrUrl("https://example.com/x")).toThrow();
  });
});

describe("config", () => {
  it("expands env vars and coerces types", () => {
    const cfg = configFromObject(
      { llm: { provider: "openai", api_key: "${KEY}", temperature: "${TEMP:-0.3}" }, server: { port: "${PORT:-9000}" }, triggers: { on_push: "${PUSH}" } },
      { KEY: "sk-1", PUSH: "true" },
    );
    expect(cfg.llm.api_key).toBe("sk-1");
    expect(cfg.llm.temperature).toBe(0.3);
    expect(cfg.server.port).toBe(9000);
    expect(cfg.triggers.on_push).toBe(true);
    expect(cfg.review.ignore).toContain("package-lock.json");
  });

  it("parses config.example.yaml with env values", async () => {
    const { readFileSync } = await import("node:fs");
    const { parse } = await import("yaml");
    const raw = parse(readFileSync(new URL("../config.example.yaml", import.meta.url), "utf8"));
    const cfg = configFromObject(raw, { LLM_PROVIDER: "anthropic", LLM_MODEL: "claude-sonnet-5-5", GITLAB_TOKEN: "glpat", REVIEW_ON_PUSH: "true" });
    expect(cfg.llm).toMatchObject({ provider: "anthropic", model: "claude-sonnet-5-5", temperature: 0.1, base_url: "" });
    expect(cfg.gitlab).toMatchObject({ token: "glpat", url: "https://gitlab.com" });
    expect(cfg.triggers).toMatchObject({ on_push: true, comment_command: "/ronin" });
    expect(cfg.review.instructions).toBe("");
    expect(cfg.server.port).toBe(8080);
  });
});

describe("HTTP server", () => {
  const cfg = configFromObject({ github: { token: "t", webhook_secret: "s3cret" }, gitlab: { token: "t", webhook_secret: "gl" } });
  const jobs: Job[] = [];
  const server = createApp(cfg, async (j) => void jobs.push(j));
  let base = "";
  beforeAll(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", () => ((base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`), r()))));
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const ghBody = JSON.stringify({ action: "opened", repository: { full_name: "o/r" }, pull_request: { number: 1 } });
  const sig = (b: string, s = "s3cret") => "sha256=" + createHmac("sha256", s).update(b).digest("hex");

  it("queues a correctly signed GitHub webhook", async () => {
    const res = await fetch(`${base}/webhook/github`, { method: "POST", body: ghBody, headers: { "x-github-event": "pull_request", "x-hub-signature-256": sig(ghBody) } });
    expect(res.status).toBe(202);
    expect(jobs.at(-1)).toMatchObject({ platform: "github", repo: "o/r", number: 1 });
  });

  it("rejects bad signatures and tokens", async () => {
    const r1 = await fetch(`${base}/webhook/github`, { method: "POST", body: ghBody, headers: { "x-github-event": "pull_request", "x-hub-signature-256": sig(ghBody, "wrong") } });
    expect(r1.status).toBe(401);
    const r2 = await fetch(`${base}/webhook/gitlab`, { method: "POST", body: "{}", headers: { "x-gitlab-event": "Merge Request Hook", "x-gitlab-token": "nope" } });
    expect(r2.status).toBe(401);
  });

  it("refuses unconfigured platforms and ignores irrelevant events", async () => {
    expect((await fetch(`${base}/webhook/bitbucket`, { method: "POST", body: "{}" })).status).toBe(503);
    const body = JSON.stringify({ zen: "hi", repository: { full_name: "o/r" } });
    const res = await fetch(`${base}/webhook/github`, { method: "POST", body, headers: { "x-github-event": "ping", "x-hub-signature-256": sig(body) } });
    expect(await res.json()).toEqual({ status: "ignored" });
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });

  it("returns a request id, using the platform's delivery id when present", async () => {
    const res = await fetch(`${base}/webhook/github`, {
      method: "POST",
      body: ghBody,
      headers: { "x-github-event": "pull_request", "x-hub-signature-256": sig(ghBody), "x-github-delivery": "d-123" },
    });
    expect(res.headers.get("x-request-id")).toBe("d-123");
    expect(jobs.at(-1)?.delivery).toBe("d-123");
    expect((await fetch(`${base}/healthz`)).headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("readiness", () => {
  it("/readyz and webhooks answer 503 while not ready", async () => {
    let ready = false;
    const cfg = configFromObject({ github: { token: "t" } });
    const server = createApp(cfg, async () => {}, { isReady: () => ready });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect((await fetch(`${base}/readyz`)).status).toBe(503);
      expect((await fetch(`${base}/webhook/github`, { method: "POST", body: "{}" })).status).toBe(503);
      ready = true;
      expect((await fetch(`${base}/readyz`)).status).toBe(200);
      expect(await (await fetch(`${base}/healthz`)).json()).toMatchObject({ ok: true, ready: true, bot: "Ronin" });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("validateConfig", () => {
  it("flags broken and risky settings", () => {
    const ok = validateConfig(configFromObject({ llm: { provider: "ollama", model: "m" }, github: { token: "t", webhook_secret: "s" } }));
    expect(ok).toEqual({ errors: [], warnings: [] });

    const bad = validateConfig(configFromObject({ llm: { provider: "gemini", model: "m" }, github: { app_id: "abc" } }));
    expect(bad.errors.join("\n")).toMatch(/private_key is not/);
    expect(bad.errors.join("\n")).toMatch(/numeric App ID/);
    expect(bad.errors.join("\n")).toMatch(/api_key is required/);

    const risky = validateConfig(configFromObject({ llm: { model: "m" }, github: { token: "t" } }));
    expect(risky.warnings.join("\n")).toMatch(/webhook_secret is not set/);
  });
});

describe("ReviewRunner", () => {
  it("skips a commit it already reviewed unless forced, and coalesces concurrent events", async () => {
    let posts = 0;
    let head = "sha1";
    const pr = (): PullRequest => ({ platform: "github", repo: "o/r", number: 1, title: "t", description: "", headSha: head, baseSha: "b", url: "", draft: false });
    const vcs: VCSClient = {
      platform: "github",
      getPullRequest: async () => pr(),
      getFiles: async () => [{ path: "a.py", status: "modified", hunks: parsePatch(PATCH) }],
      postReview: async () => void posts++,
    };
    const llm: LLM = { model: "m", complete: async () => (await new Promise((r) => setTimeout(r, 20)), '{"summary":"s","comments":[]}') };
    const runner = new ReviewRunner(defaultConfig(), llm, () => vcs);
    const job: Job = { platform: "github", repo: "o/r", number: 1, force: false, reason: "test" };

    await runner.submit(job);
    expect(posts).toBe(1);
    await runner.submit(job); // same sha -> skipped
    expect(posts).toBe(1);
    await runner.submit({ ...job, force: true }); // comment command -> re-reviewed
    expect(posts).toBe(2);

    expect(runner.stats()).toMatchObject({ completed: 2, skipped: 1, failed: 0, active: 0 });
    head = "sha2";
    const first = runner.submit(job);
    await runner.submit(job); // arrives while in flight -> coalesced, then skipped (same sha)
    await first;
    expect(posts).toBe(3);
  });
});

describe("ReviewRunner shutdown", () => {
  it("drain waits for running reviews, then refuses new ones", async () => {
    let posts = 0;
    const vcs: VCSClient = {
      platform: "github",
      getPullRequest: async () => ({ platform: "github", repo: "o/r", number: 1, title: "t", description: "", headSha: "s", baseSha: "b", url: "", draft: false }),
      getFiles: async () => [{ path: "a.py", status: "modified", hunks: parsePatch(PATCH) }],
      postReview: async () => void posts++,
    };
    const llm: LLM = { model: "m", complete: async () => (await new Promise((r) => setTimeout(r, 50)), '{"summary":"s","comments":[]}') };
    const runner = new ReviewRunner(defaultConfig(), llm, () => vcs);
    const job: Job = { platform: "github", repo: "o/r", number: 1, force: true, reason: "test" };

    const running = runner.submit(job);
    await new Promise((r) => setTimeout(r, 5));
    expect(await runner.drain(2000)).toBe(true);
    await running;
    expect(posts).toBe(1);
    expect(runner.accepting).toBe(false);
    await runner.submit({ ...job, number: 2 });
    expect(posts).toBe(1);
  });
});
