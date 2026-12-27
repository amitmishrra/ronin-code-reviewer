import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configFromObject, defaultConfig, validateConfig } from "../src/config/index.js";
import { parsePatch } from "../src/core/diff.js";
import type { PullRequest } from "../src/core/types.js";
import { generateKey, Secrets } from "../src/hosted/crypto.js";
import { GitHubOAuth, type SessionUser } from "../src/hosted/github-oauth.js";
import type { ModelTest } from "../src/hosted/models.js";
import { HostedApp } from "../src/hosted/routes.js";
import { FileStore, MemoryStore } from "../src/hosted/store.js";
import type { LLM } from "../src/llm/index.js";
import { createApp } from "../src/server/app.js";
import { ReviewRunner } from "../src/server/runner.js";
import type { VCSClient } from "../src/vcs/base.js";
import { PATCH, json, mockFetch, on } from "./helpers.js";

const KEY = generateKey();

describe("Secrets", () => {
  const s = new Secrets(KEY);

  it("encrypts with a fresh IV and detects tampering", () => {
    const a = s.encrypt("sk-ant-secret-1234");
    expect(a).not.toContain("secret");
    expect(s.encrypt("sk-ant-secret-1234")).not.toBe(a);
    expect(s.decrypt(a)).toBe("sk-ant-secret-1234");
    const parts = a.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => s.decrypt(parts.join("."))).toThrow();
    expect(() => new Secrets(generateKey()).decrypt(a)).toThrow();
  });

  it("seals values with a signature and expiry", () => {
    const t = s.seal({ id: 1 }, 60);
    expect(s.unseal(t)).toEqual({ id: 1 });
    expect(s.unseal(t.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).toBeUndefined();
    expect(s.unseal(s.seal({ id: 1 }, -1))).toBeUndefined();
    expect(new Secrets(generateKey()).unseal(t)).toBeUndefined();
  });
});

describe("FileStore", () => {
  it("persists across restarts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ronin-store-"));
    const rec = { installationId: 7, account: "acme", provider: "anthropic", model: "m", apiKeySealed: "v1.x", apiKeyHint: "1234", instructions: "", updatedBy: "u", updatedAt: "t" };
    await new FileStore(dir).put(rec);
    expect(await new FileStore(dir).get(7)).toEqual(rec);
    expect(await new FileStore(dir).delete(7)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, "installations.json"), "utf8"))).toEqual({ settings: {}, events: {} });
  });

  it("keeps review history and computes 30-day stats", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ronin-store-"));
    const store = new FileStore(dir);
    const ev = (outcome: "completed" | "failed" | "needs_setup", durationMs: number, comments: number, daysAgo = 0) => ({
      installationId: 3, repo: "o/r", number: 1, sha: "abc", outcome, durationMs, comments, critical: 0, filesReviewed: 2,
      at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
    });
    await store.recordReview(ev("completed", 40_000, 3, 45)); // outside the 30-day window
    await store.recordReview(ev("completed", 10_000, 2));
    await store.recordReview(ev("failed", 5_000, 0));
    await store.recordReview(ev("completed", 30_000, 1));
    await store.recordReview(ev("needs_setup", 0, 0));
    const reopened = new FileStore(dir);
    expect((await reopened.recentReviews(3, 2)).map((e) => e.outcome)).toEqual(["needs_setup", "completed"]);
    expect(await reopened.stats(3)).toMatchObject({ reviews: 2, failed: 1, avgDurationMs: 20_000, issues: 3 });
    expect((await reopened.stats(3)).lastReviewAt).toBe((await reopened.recentReviews(3))[1].at);
  });

  it("reads the older plain-map file format", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ronin-store-"));
    const rec = { installationId: 9, account: "a", provider: "openai", model: "m", apiKeySealed: "v1.x", apiKeyHint: "1", instructions: "", updatedBy: "u", updatedAt: "t" };
    writeFileSync(join(dir, "installations.json"), JSON.stringify({ "9": rec }));
    expect(await new FileStore(dir).get(9)).toEqual(rec);
  });
});

describe("GitHub sign-in", () => {
  it("lets users manage their own account and orgs where they are admin, nothing else", async () => {
    const { fetch } = mockFetch(
      on("POST", /\/login\/oauth\/access_token$/, () => json({ access_token: "gho_user" })),
      on("GET", /^\/user$/, () => json({ id: 10, login: "amit", avatar_url: "a" })),
      on("GET", /\/user\/installations$/, () =>
        json({
          installations: [
            { id: 1, account: { id: 10, login: "amit", type: "User" } },
            { id: 2, account: { id: 20, login: "acme", type: "Organization" } },
            { id: 3, account: { id: 30, login: "other-org", type: "Organization" } },
            { id: 4, account: { id: 40, login: "someone-else", type: "User" } },
          ],
        }),
      ),
      on("GET", /memberships\/orgs\/acme$/, () => json({ state: "active", role: "admin" })),
      on("GET", /memberships\/orgs\/other-org$/, () => json({ state: "active", role: "member" })),
    );
    const oauth = new GitHubOAuth("cid", "csecret", "https://ronin.test/auth/callback", "https://api.github.com", fetch);
    expect(oauth.authorizeUrl("st")).toBe("https://github.com/login/oauth/authorize?client_id=cid&redirect_uri=https%3A%2F%2Fronin.test%2Fauth%2Fcallback&state=st");
    const user = await oauth.signIn("code");
    expect(user.installations.map((i) => i.id)).toEqual([1, 2]);
  });
});

describe("hosted routes", () => {
  const cfg = configFromObject({
    github: { app_id: "1", private_key: "unused", webhook_secret: "whsec" },
    hosted: { enabled: true, public_url: "https://ronin.test", encryption_key: KEY, oauth_client_id: "c", oauth_client_secret: "s" },
  });
  const store = new MemoryStore();
  let testResult: ModelTest = { ok: true };
  const hosted = new HostedApp(cfg, { store, appSlug: "ronin-test", testModel: async () => testResult });
  const server = createApp(cfg, async () => {}, { hosted });
  let base = "";
  beforeAll(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", () => ((base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`), r()))));
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const user: SessionUser = { id: 10, login: "amit", avatar: "", installations: [{ id: 1, account: "amit", type: "User" }] };
  const token = hosted.secrets.seal(user, 3600);
  const cookie = `ronin_session=${encodeURIComponent(token)}`;
  const csrf = hosted.secrets.sign(`csrf:${token}`);
  const post = (path: string, fields: Record<string, string>, withCookie = true) =>
    fetch(`${base}${path}`, {
      method: "POST",
      redirect: "manual",
      body: new URLSearchParams(fields),
      headers: { "content-type": "application/x-www-form-urlencoded", ...(withCookie ? { cookie } : {}) },
    });

  it("serves the landing page with strict headers", async () => {
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await res.text()).toContain("https://github.com/apps/ronin-test/installations/new");
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });

  it("serves its stylesheet and script same-origin, cacheable", async () => {
    const page = await (await fetch(`${base}/`)).text();
    const href = /href="(\/assets\/ronin\.css\?v=[0-9a-f]+)"/.exec(page)![1];
    const css = await fetch(base + href);
    expect(css.headers.get("content-type")).toContain("text/css");
    expect(css.headers.get("cache-control")).toContain("immutable");
    expect(await css.text()).toContain("--red:");
    expect((await fetch(`${base}/assets/ronin.js`)).headers.get("content-type")).toContain("javascript");
    expect((await fetch(`${base}/`)).headers.get("content-security-policy")).toContain("script-src 'self'");
  });

  it("sends signed-out users to sign in, and never redirects off-site", async () => {
    const res = await fetch(`${base}/setup`, { redirect: "manual" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/login?next=%2Fsetup");
  });

  it("lists and guards installations", async () => {
    const list = await fetch(`${base}/setup`, { headers: { cookie } });
    expect(await list.text()).toContain("Needs a model");
    expect((await fetch(`${base}/setup/999`, { headers: { cookie } })).status).toBe(403);
    expect((await post("/setup/1", { provider: "anthropic", model: "m", api_key: "k" })).status).toBe(403); // no csrf
  });

  it("tests the key before saving, stores it encrypted, and keeps it when left blank", async () => {
    testResult = { ok: false, message: "The provider rejected this API key." };
    const bad = await post("/setup/1", { csrf, provider: "anthropic", model: "claude-sonnet-5-5", api_key: "sk-ant-wrong" });
    expect(bad.status).toBe(422);
    expect(await bad.text()).toContain("rejected this API key");
    expect(await store.get(1)).toBeUndefined();

    testResult = { ok: true };
    const ok = await post("/setup/1", { csrf, provider: "anthropic", model: "claude-sonnet-5-5", api_key: "sk-ant-good-9876", instructions: "Be strict." });
    expect(ok.status).toBe(303);
    const saved = (await store.get(1))!;
    expect(saved).toMatchObject({ provider: "anthropic", model: "claude-sonnet-5-5", apiKeyHint: "9876", updatedBy: "amit", instructions: "Be strict." });
    expect(saved.apiKeySealed).not.toContain("sk-ant");
    expect(hosted.secrets.decrypt(saved.apiKeySealed)).toBe("sk-ant-good-9876");

    const page = await (await fetch(`${base}/setup/1`, { headers: { cookie } })).text();
    expect(page).toContain("••••9876");
    expect(page).not.toContain("sk-ant-good");

    expect((await post("/setup/1", { csrf, provider: "anthropic", model: "claude-opus-5-5", api_key: "" })).status).toBe(303);
    expect(hosted.secrets.decrypt((await store.get(1))!.apiKeySealed)).toBe("sk-ant-good-9876");
    expect((await post("/setup/1", { csrf, provider: "openai", model: "x", api_key: "" })).status).toBe(422);
    expect((await post("/setup/1", { csrf, provider: "ollama", model: "x", api_key: "k" })).status).toBe(422); // not an allowed provider
  });

  it("saves a slow-but-working model with a note instead of refusing it", async () => {
    testResult = { ok: "slow" };
    const res = await post("/setup/1", { csrf, provider: "gemini", model: "gemini-slow", api_key: "AQ.slowbutvalid" });
    expect(res.headers.get("location")).toBe("/setup/1?saved=slow");
    expect((await store.get(1))!.model).toBe("gemini-slow");
    expect(await (await fetch(`${base}/setup/1?saved=slow`, { headers: { cookie } })).text()).toContain("over 90 seconds");
    testResult = { ok: true };
  });

  it("deletes the installation's key when the app is uninstalled", async () => {
    await store.put({ installationId: 5, account: "x", provider: "openai", model: "m", apiKeySealed: hosted.secrets.encrypt("k"), apiKeyHint: "k", instructions: "", updatedBy: "u", updatedAt: "t" });
    const body = JSON.stringify({ action: "deleted", installation: { id: 5 } });
    const sig = "sha256=" + createHmac("sha256", "whsec").update(body).digest("hex");
    const res = await fetch(`${base}/webhook/github`, { method: "POST", body, headers: { "x-github-event": "installation", "x-hub-signature-256": sig } });
    expect(await res.json()).toEqual({ status: "uninstalled" });
    expect(await store.get(5)).toBeUndefined();
  });

  it("safeNext: login keeps only same-site paths", async () => {
    const withOAuth = new HostedApp(cfg, { store, appSlug: "r", oauth: new GitHubOAuth("c", "s", "https://ronin.test/auth/callback") });
    const srv = createApp(cfg, async () => {}, { hosted: withOAuth });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    try {
      const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/auth/login?next=//evil.example`, { redirect: "manual" });
      const state = decodeURIComponent(/ronin_oauth=([^;]+)/.exec(res.headers.get("set-cookie")!)![1]);
      expect(withOAuth.secrets.unseal<{ next: string }>(state)!.next).toBe("/setup");
      expect(res.headers.get("location")).toContain("github.com/login/oauth/authorize");
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});

describe("hosted config validation", () => {
  it("requires the pieces a public app needs", () => {
    const v = validateConfig(configFromObject({ hosted: { enabled: true } }));
    const all = v.errors.join("\n");
    expect(all).toMatch(/GitHub App/);
    expect(all).toMatch(/public_url/);
    expect(all).toMatch(/encryption_key/);
    expect(all).toMatch(/client id and secret/);
    expect(all).toMatch(/webhook_secret/);
    expect(all).not.toMatch(/llm\./); // no global model needed in hosted mode
  });
});

describe("runner in hosted mode", () => {
  const pr: PullRequest = { platform: "github", repo: "o/r", number: 1, title: "t", description: "", headSha: "abc1234", baseSha: "b", url: "", draft: false };
  const job = { platform: "github" as const, repo: "o/r", number: 1, force: true, reason: "test", installation: 42 };

  it("posts the setup card when the installation has no model", async () => {
    const notices: string[] = [];
    let posted = 0;
    const vcs: VCSClient = { platform: "github", getPullRequest: async () => pr, getFiles: async () => [], postReview: async () => void posted++, postNotice: async (_p, b) => void notices.push(b) };
    const events: any[] = [];
    const hosted = { modelFor: async () => ({ missing: true, setupUrl: "https://ronin.test/setup/42" }), recordReview: async (e: any) => void events.push(e) } as unknown as HostedApp;
    const runner = new ReviewRunner(defaultConfig(), undefined, () => vcs, hosted);
    await runner.submit(job);
    expect(events[0]).toMatchObject({ installationId: 42, outcome: "needs_setup", sha: "abc1234" });
    expect(posted).toBe(0);
    expect(notices[0]).toContain("needs a model");
    expect(notices[0]).toContain("https://ronin.test/setup/42");
    expect(runner.stats().needsSetup).toBe(1);
  });

  it("reviews with the installation's own model and rules", async () => {
    const prompts: string[] = [];
    const llm: LLM = { model: "their-model", complete: async (_s, u) => (prompts.push(u), '{"summary":"ok","comments":[]}') };
    let posted = 0;
    const vcs: VCSClient = { platform: "github", getPullRequest: async () => pr, getFiles: async () => [{ path: "a.py", status: "modified", hunks: parsePatch(PATCH) }], postReview: async () => void posted++ };
    const events: any[] = [];
    const hosted = {
      modelFor: async (id: number) => (id === 42 ? { llm, instructions: "No raw SQL." } : { missing: true, setupUrl: "" }),
      recordReview: async (e: any) => void events.push(e),
    } as unknown as HostedApp;
    await new ReviewRunner(defaultConfig(), undefined, () => vcs, hosted).submit(job);
    expect(posted).toBe(1);
    expect(events[0]).toMatchObject({ installationId: 42, outcome: "completed", model: "their-model", filesReviewed: 1, repo: "o/r", number: 1 });
    expect(events[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(prompts[0]).toContain("No raw SQL.");
  });
});

describe("MongoStore (runs when MONGODB_URI_TEST is set)", () => {
  const uri = process.env.MONGODB_URI_TEST;
  it.skipIf(!uri)("stores settings and history, and computes stats", async () => {
    const { MongoStore } = await import("../src/hosted/store.js");
    const db = `ronin_test_${Date.now()}`;
    const store = await MongoStore.connect(uri!, { database: db });
    try {
      const rec = { installationId: 77, account: "acme", provider: "anthropic", model: "m", apiKeySealed: "v1.a.b.c", apiKeyHint: "1234", instructions: "", updatedBy: "u", updatedAt: new Date().toISOString() };
      await store.put(rec);
      expect(await store.get(77)).toEqual(rec);
      const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
      await store.recordReview({ installationId: 77, repo: "o/r", number: 1, sha: "a", outcome: "completed", durationMs: 10_000, comments: 2, critical: 1, filesReviewed: 3, at: at(5) });
      await store.recordReview({ installationId: 77, repo: "o/r", number: 2, sha: "b", outcome: "completed", durationMs: 30_000, comments: 1, critical: 0, filesReviewed: 1, at: at(1) });
      expect((await store.recentReviews(77)).map((e) => e.number)).toEqual([2, 1]);
      expect(await store.stats(77)).toMatchObject({ reviews: 2, avgDurationMs: 20_000, issues: 3 });
      expect(await store.delete(77)).toBe(true);
      expect(await store.recentReviews(77)).toEqual([]);
    } finally {
      await store.close();
    }
  });
});
