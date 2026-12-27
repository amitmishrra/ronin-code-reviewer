/** Webhook server (Node's built-in http, no framework). */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { performance } from "node:perf_hooks";
import { VERSION } from "../lib/version.js";
import { enabledPlatforms, githubAppConfigured, isConfigured, type Config } from "../config/index.js";
import { log as rootLog, type Logger } from "../lib/logger.js";
import type { Platform } from "../core/types.js";
import type { HostedApp } from "../hosted/routes.js";
import { bitbucketJob, githubJob, githubUninstall, gitlabJob, verifyHmacSha256, verifyToken, type Job } from "./webhooks.js";

const MAX_BODY = 25 * 1024 * 1024;

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("payload too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

/** The platform's own delivery id when it sends one, so a log line can be matched to the webhook UI. */
function requestId(h: IncomingMessage["headers"]): string {
  const v = h["x-github-delivery"] ?? h["x-gitlab-event-uuid"] ?? h["x-request-uuid"] ?? h["x-request-id"];
  const id = Array.isArray(v) ? v[0] : v;
  return id && /^[A-Za-z0-9._:-]{1,128}$/.test(id) ? id : randomUUID();
}

export interface AppOptions {
  /** False while starting up or shutting down; /readyz then answers 503 and webhooks are refused. */
  isReady?: () => boolean;
  /** Extra numbers for /healthz, e.g. the runner's queue. */
  stats?: () => Record<string, unknown>;
  /** Hosted mode: landing page, sign-in and setup, plus uninstall cleanup. */
  hosted?: HostedApp;
}

type Handler = (headers: IncomingMessage["headers"], body: Buffer) => { status: number; error?: string; job?: Job | null; uninstalled?: number | null };

function header(h: IncomingMessage["headers"], name: string): string | undefined {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
}

export function createApp(cfg: Config, submit: (job: Job) => Promise<void>, opts: AppOptions = {}): Server {
  const isReady = opts.isReady ?? (() => true);
  const startedAt = Date.now();
  const warned = new Set<string>();
  const noSecret = (p: Platform) => {
    if (!warned.has(p)) rootLog.warn("Webhook secret not set; accepting unsigned webhooks", { platform: p, setting: `${p}.webhook_secret` });
    warned.add(p);
  };
  const parse = (body: Buffer) => JSON.parse(body.toString("utf8") || "{}");

  const handlers: Record<string, [Platform, Handler]> = {
    "/webhook/github": [
      "github",
      (h, body) => {
        const secret = cfg.github.webhook_secret;
        if (secret && !verifyHmacSha256(secret, body, header(h, "x-hub-signature-256"))) return { status: 401, error: "bad signature" };
        if (!secret) noSecret("github");
        const event = header(h, "x-github-event") ?? "";
        const payload = parse(body);
        return { status: 200, job: githubJob(event, payload, cfg.triggers), uninstalled: githubUninstall(event, payload) };
      },
    ],
    "/webhook/gitlab": [
      "gitlab",
      (h, body) => {
        const secret = cfg.gitlab.webhook_secret;
        if (secret && !verifyToken(secret, header(h, "x-gitlab-token"))) return { status: 401, error: "bad token" };
        if (!secret) noSecret("gitlab");
        return { status: 200, job: gitlabJob(header(h, "x-gitlab-event") ?? "", parse(body), cfg.triggers) };
      },
    ],
    "/webhook/bitbucket": [
      "bitbucket",
      (h, body) => {
        const secret = cfg.bitbucket.webhook_secret;
        if (secret && !verifyHmacSha256(secret, body, header(h, "x-hub-signature"))) return { status: 401, error: "bad signature" };
        if (!secret) noSecret("bitbucket");
        return { status: 200, job: bitbucketJob(header(h, "x-event-key") ?? "", parse(body), cfg.triggers) };
      },
    ],
  };

  const server = createServer(async (req, res) => {
    const started = performance.now();
    const id = requestId(req.headers);
    const path = (req.url ?? "/").split("?")[0];
    const log: Logger = rootLog.child({ requestId: id });
    res.setHeader("X-Request-Id", id);
    let platform: Platform | undefined;
    let outcome: string | undefined;

    res.on("finish", () => {
      const quiet = path === "/healthz" || path === "/readyz" || path === "/";
      const level = res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : quiet ? "debug" : "info";
      log[level]("HTTP request", {
        method: req.method,
        path,
        status: res.statusCode,
        durationMs: Math.round(performance.now() - started),
        platform,
        event: outcome,
      });
    });

    try {
      if (req.method === "GET" && (path === "/healthz" || (path === "/" && !opts.hosted))) {
        return send(res, 200, {
          ok: true,
          bot: "Ronin",
          version: VERSION,
          uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
          ready: isReady(),
          github_app: githubAppConfigured(cfg),
          hosted: Boolean(opts.hosted),
          platforms: enabledPlatforms(cfg),
          provider: opts.hosted ? "per installation" : cfg.llm.provider,
          model: opts.hosted ? "per installation" : cfg.llm.model,
          reviews: opts.stats?.(),
        });
      }
      if (req.method === "GET" && path === "/readyz") {
        return isReady() ? send(res, 200, { ready: true }) : send(res, 503, { ready: false });
      }
      if (opts.hosted && !path.startsWith("/webhook/") && (await opts.hosted.handle(req, res, path, log))) return;
      const entry = handlers[path];
      if (!entry) return send(res, 404, { error: "not found" });
      if (req.method !== "POST") return send(res, 405, { error: "method not allowed" });
      const [p, handle] = entry;
      platform = p;
      if (!isConfigured(cfg, platform)) return send(res, 503, { error: `${platform} is not configured on this server` });
      if (!isReady()) return send(res, 503, { error: "server is shutting down" });

      const body = await readBody(req);
      let result;
      try {
        result = handle(req.headers, body);
      } catch {
        return send(res, 400, { error: "invalid JSON payload" });
      }
      if (result.error) {
        log.warn("Webhook rejected", { platform, reason: result.error });
        return send(res, result.status, { error: result.error });
      }
      if (result.uninstalled && opts.hosted) {
        outcome = "uninstalled";
        await opts.hosted.onUninstall(result.uninstalled, log);
        return send(res, 200, { status: "uninstalled" });
      }
      if (!result.job) {
        outcome = "ignored";
        return send(res, 200, { status: "ignored" });
      }

      const job: Job = { ...result.job, delivery: id };
      outcome = job.reason;
      log.info("Review queued", { pr: `${platform}:${job.repo}#${job.number}`, reason: job.reason, force: job.force });
      void submit(job).catch((e) => log.error("Review job crashed", { err: e instanceof Error ? e : new Error(String(e)) }));
      return send(res, 202, { status: "queued", repo: job.repo, number: job.number, requestId: id });
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      if (err.message === "payload too large") return send(res, 413, { error: "payload too large" });
      log.error("Webhook handler error", { err });
      if (!res.headersSent) send(res, 500, { error: "internal error", requestId: id });
    }
  });

  // Protect against slow or stuck clients.
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  return server;
}
