/** HTTP routes for the hosted app (landing, sign-in, setup) and per-installation model lookup. */
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Config } from "../config/index.js";
import type { Logger } from "../lib/logger.js";
import type { LLM } from "../llm/index.js";
import { Secrets } from "./crypto.js";
import { GitHubOAuth, type ManagedInstallation, type SessionUser } from "./github-oauth.js";
import { allowedProviders, llmFor, llmFromSettings, MODEL_ID, testModel, type ModelTest } from "./models.js";
import { landingPage, messagePage, privacyPage, setupFormPage, setupListPage, type FormState } from "./pages.js";
import { CSS, JS } from "./ui/assets.js";
import type { ReviewEvent, SettingsStore } from "./store.js";

const SESSION = "ronin_session";
const STATE = "ronin_oauth";
const SESSION_TTL = 8 * 3600;
const MAX_FORM = 64 * 1024;

export type ModelLookup = { llm: LLM; instructions: string } | { missing: true; setupUrl: string } | { broken: true; setupUrl: string };

export interface HostedDeps {
  store: SettingsStore;
  oauth?: GitHubOAuth;
  appSlug: string;
  /** Overridable for tests. */
  testModel?: (llm: LLM) => Promise<ModelTest>;
}

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_FORM) {
        reject(new Error("form too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))));
    req.on("error", reject);
  });
}

/** Only same-site paths, so ?next= can't be used to bounce users to another site. */
const safeNext = (n: string | null | undefined) => (n && n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/setup");

export class HostedApp {
  readonly secrets: Secrets;
  private secure: boolean;
  private publicUrl: string;

  constructor(
    private cfg: Config,
    private deps: HostedDeps,
  ) {
    this.secrets = new Secrets(cfg.hosted.encryption_key);
    this.publicUrl = cfg.hosted.public_url.replace(/\/+$/, "");
    this.secure = this.publicUrl.startsWith("https://");
  }

  get installUrl(): string {
    const web = this.deps.oauth?.webUrl ?? "https://github.com";
    return `${web}/apps/${this.deps.appSlug}/installations/new`;
  }

  setupUrl(installationId?: number): string {
    return `${this.publicUrl}/setup${installationId ? `/${installationId}` : ""}`;
  }

  // -------------------------------------------------------------------------------------------
  // Model lookup for reviews
  // -------------------------------------------------------------------------------------------

  async modelFor(installationId: number, log: Logger): Promise<ModelLookup> {
    const s = await this.deps.store.get(installationId);
    if (!s) return { missing: true, setupUrl: this.setupUrl(installationId) };
    try {
      return { llm: llmFromSettings(this.cfg, this.secrets, s), instructions: s.instructions };
    } catch (e) {
      log.error("Stored API key could not be decrypted (was RONIN_ENCRYPTION_KEY changed?)", { installation: installationId, err: e as Error });
      return { broken: true, setupUrl: this.setupUrl(installationId) };
    }
  }

  async recordReview(e: ReviewEvent, log: Logger) {
    try {
      await this.deps.store.recordReview(e);
    } catch (err) {
      log.warn("Could not record review history (non-fatal)", { err: err as Error });
    }
  }

  async close() {
    await this.deps.store.close?.();
  }

  async onUninstall(installationId: number, log: Logger) {
    if (await this.deps.store.delete(installationId)) log.info("Installation removed; deleted its settings and key", { installation: installationId });
  }

  // -------------------------------------------------------------------------------------------
  // HTTP
  // -------------------------------------------------------------------------------------------

  private headers(res: ServerResponse) {
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src https://avatars.githubusercontent.com data:; form-action 'self' https://github.com; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Cache-Control", "no-store");
    if (this.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
  }

  private html(res: ServerResponse, status: number, body: string) {
    this.headers(res);
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
    res.end(body);
  }

  private redirect(res: ServerResponse, to: string, setCookies: string[] = []) {
    this.headers(res);
    if (setCookies.length) res.setHeader("Set-Cookie", setCookies);
    res.writeHead(303, { Location: to });
    res.end();
  }

  private cookie(name: string, value: string, maxAge: number) {
    return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${this.secure ? "; Secure" : ""}`;
  }

  private session(req: IncomingMessage): { user?: SessionUser; csrf?: string } {
    const token = cookies(req)[SESSION];
    const user = this.secrets.unseal<SessionUser>(token);
    return user ? { user, csrf: this.secrets.sign(`csrf:${token}`) } : {};
  }

  private managed(user: SessionUser, id: number): ManagedInstallation | undefined {
    return user.installations.find((i) => i.id === id);
  }

  /** Returns true if it handled the request. */
  async handle(req: IncomingMessage, res: ServerResponse, path: string, log: Logger): Promise<boolean> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://x");
    const { user, csrf } = this.session(req);

    if (method === "GET" && (path === "/assets/ronin.css" || path === "/assets/ronin.js")) {
      const css = path.endsWith(".css");
      res.writeHead(200, {
        "Content-Type": css ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8",
        "Cache-Control": "public, max-age=31536000, immutable", // URLs carry ?v=<hash of contents>
        "X-Content-Type-Options": "nosniff",
      });
      res.end(css ? CSS : JS);
      return true;
    }
    if (method === "GET" && path === "/") return this.html(res, 200, landingPage(this.installUrl, user, csrf)), true;
    if (method === "GET" && path === "/privacy") return this.html(res, 200, privacyPage(user, csrf)), true;

    if (method === "GET" && path === "/auth/login") {
      if (!this.deps.oauth) return this.html(res, 503, messagePage("Sign-in unavailable", "GitHub sign-in is not configured on this server.")), true;
      const state = randomBytes(16).toString("base64url");
      const sealed = this.secrets.seal({ state, next: safeNext(url.searchParams.get("next")) }, 600);
      return this.redirect(res, this.deps.oauth.authorizeUrl(state), [this.cookie(STATE, sealed, 600)]), true;
    }

    if (method === "GET" && path === "/auth/callback") {
      const saved = this.secrets.unseal<{ state: string; next: string }>(cookies(req)[STATE]);
      const code = url.searchParams.get("code");
      if (!this.deps.oauth || !saved || !code || url.searchParams.get("state") !== saved.state) {
        return this.html(res, 400, messagePage("Sign-in expired", "That sign-in link is no longer valid. Please try again.")), true;
      }
      try {
        const signedIn = await this.deps.oauth.signIn(code);
        const token = this.secrets.seal(signedIn, SESSION_TTL);
        return this.redirect(res, saved.next, [this.cookie(SESSION, token, SESSION_TTL), this.cookie(STATE, "", 0)]), true;
      } catch (e) {
        log.warn("GitHub sign-in failed", { err: e as Error });
        return this.html(res, 502, messagePage("Sign-in failed", "GitHub didn't accept the sign-in. Please try again.")), true;
      }
    }

    if (method === "POST" && path === "/auth/logout") {
      const form = await readForm(req);
      if (user && form.get("csrf") !== csrf) return this.html(res, 403, messagePage("Expired form", "Please reload the page and try again.")), true;
      return this.redirect(res, "/", [this.cookie(SESSION, "", 0)]), true;
    }

    if (!path.startsWith("/setup")) return false;

    // Everything under /setup needs a signed-in user.
    if (!user || !csrf) return this.redirect(res, `/auth/login?next=${encodeURIComponent(path + url.search)}`), true;

    if (method === "GET" && path === "/setup") {
      // GitHub sends people here right after installing, with ?installation_id=…
      const fresh = Number(url.searchParams.get("installation_id"));
      if (fresh) {
        if (this.managed(user, fresh)) return this.redirect(res, `/setup/${fresh}`), true;
        // The session predates this install: sign in again to pick it up.
        if (!url.searchParams.has("retried")) return this.redirect(res, `/auth/login?next=${encodeURIComponent(`/setup?installation_id=${fresh}&retried=1`)}`), true;
      }
      const rows = await Promise.all(
        user.installations.map(async (inst) => ({ inst, settings: await this.deps.store.get(inst.id), stats: await this.deps.store.stats(inst.id) })),
      );
      return this.html(res, 200, setupListPage(user, csrf, rows, this.installUrl)), true;
    }

    const m = /^\/setup\/(\d+)(\/delete)?$/.exec(path);
    if (!m) return false;
    const inst = this.managed(user, Number(m[1]));
    if (!inst) return this.html(res, 403, messagePage("Not allowed", "You can only configure installations on your own account or on organizations you administer.", user, csrf)), true;
    const providers = allowedProviders(this.cfg);
    const existing = await this.deps.store.get(inst.id);
    const extra = async () => ({ stats: await this.deps.store.stats(inst.id), events: await this.deps.store.recentReviews(inst.id, 15) });

    if (method === "GET" && !m[2]) {
      const saved = url.searchParams.get("saved");
      const flash: FormState["flash"] =
        saved === "slow"
          ? { kind: "ok", text: "Saved. The model accepted the key but took over 90 seconds to answer a one-word test, so reviews with it may be slow. A faster model will review quicker." }
          : saved
            ? { kind: "ok", text: "Saved. The key works and Ronin will use this model for the next review." }
            : undefined;
      return this.html(res, 200, setupFormPage(user, csrf, inst, providers, existing, { flash }, await extra())), true;
    }
    if (method !== "POST") return false;

    const form = await readForm(req);
    if (form.get("csrf") !== csrf) return this.html(res, 403, messagePage("Expired form", "Please reload the page and try again.", user, csrf)), true;

    if (m[2]) {
      await this.deps.store.delete(inst.id);
      log.info("Installation settings removed", { installation: inst.id, account: inst.account, by: user.login });
      return this.redirect(res, "/setup"), true;
    }

    const provider = form.get("provider") ?? "";
    const model = (form.get("model") ?? "").trim();
    const apiKey = (form.get("api_key") ?? "").trim();
    const instructions = (form.get("instructions") ?? "").slice(0, 4000);
    const state: FormState = { provider, model, instructions };
    const fail = async (text: string) => this.html(res, 422, setupFormPage(user, csrf, inst, providers, existing, { ...state, flash: { kind: "err", text } }, await extra()));

    if (!providers.some((p) => p.id === provider)) return await fail("Choose one of the listed providers."), true;
    if (!MODEL_ID.test(model)) return await fail("Enter a valid model id (letters, numbers, . _ : / @ -)."), true;
    if (!apiKey && !existing) return await fail("Paste an API key."), true;
    if (apiKey && /\s/.test(apiKey)) return await fail("The API key contains spaces. Paste it again."), true;

    // Keeping the saved key is only allowed for the same provider.
    let key = apiKey;
    if (!key && existing) {
      if (existing.provider !== provider) return await fail("You changed the provider, so paste a key for it."), true;
      key = this.secrets.decrypt(existing.apiKeySealed);
    }

    const started = Date.now();
    const result = await (this.deps.testModel ?? testModel)(llmFor(this.cfg, { provider, model }, key));
    log.info("Model tested on setup", { installation: inst.id, provider, model, result: result.ok === true ? "ok" : result.ok === false ? "failed" : "slow", durationMs: Date.now() - started });
    if (result.ok === false) return await fail(`${result.message} Nothing was saved.`), true;

    await this.deps.store.put({
      installationId: inst.id,
      account: inst.account,
      provider,
      model,
      apiKeySealed: this.secrets.encrypt(key),
      apiKeyHint: key.slice(-4),
      instructions,
      updatedBy: user.login,
      updatedAt: new Date().toISOString(),
    });
    log.info("Installation settings saved", { installation: inst.id, account: inst.account, provider, model, by: user.login });
    return this.redirect(res, `/setup/${inst.id}?saved=${result.ok === "slow" ? "slow" : "1"}`), true;
  }
}
