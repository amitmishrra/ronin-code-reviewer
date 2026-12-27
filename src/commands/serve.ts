/** `serve`: run the webhook server until SIGTERM/SIGINT, then finish running reviews and exit. */
import type { Config } from "../config/index.js";
import { enabledPlatforms, githubAppConfigured } from "../config/index.js";
import { log } from "../lib/logger.js";
import { VERSION } from "../lib/version.js";
import { createApp } from "../server/app.js";
import { ReviewRunner } from "../server/runner.js";
import { GitHubOAuth } from "../hosted/github-oauth.js";
import { HostedApp } from "../hosted/routes.js";
import { FileStore, importFromFile, MongoStore, type SettingsStore } from "../hosted/store.js";
import { buildVCS, githubAppAuth } from "../vcs/index.js";

async function openStore(cfg: Config): Promise<SettingsStore> {
  const h = cfg.hosted;
  if (!h.mongodb_uri) return new FileStore(h.data_dir);
  const started = Date.now();
  const store = await MongoStore.connect(h.mongodb_uri, { database: h.mongodb_database });
  const imported = await importFromFile(h.data_dir, store);
  log.info("Connected to MongoDB", { durationMs: Date.now() - started, database: h.mongodb_database || "(from URI)", importedFromFile: imported || undefined });
  return store;
}

async function startHosted(cfg: Config): Promise<HostedApp> {
  const h = cfg.hosted;
  const app = await githubAppAuth(cfg).app();
  const publicUrl = h.public_url.replace(/\/+$/, "");
  const store = await openStore(cfg);
  const hosted = new HostedApp(cfg, {
    store,
    oauth: new GitHubOAuth(h.oauth_client_id, h.oauth_client_secret, `${publicUrl}/auth/callback`, cfg.github.api_url),
    appSlug: app.slug,
  });
  log.info("Hosted mode on", { app: app.slug, publicUrl, setupUrl: `${publicUrl}/setup`, callbackUrl: `${publicUrl}/auth/callback`, storage: h.mongodb_uri ? "mongodb" : `file (${h.data_dir})`, providers: h.providers });
  return hosted;
}

export async function serve(cfg: Config, opts: { port?: string; host?: string }): Promise<void> {
  const port = Number(opts.port ?? process.env.PORT ?? cfg.server.port);
  const host = opts.host ?? cfg.server.host;
  const platforms = enabledPlatforms(cfg);

  // Build every client now so a bad key or URL fails at startup, not on the first webhook.
  for (const p of platforms) buildVCS(cfg, p);
  const hosted = cfg.hosted.enabled ? await startHosted(cfg) : undefined;
  const runner = new ReviewRunner(cfg, undefined, undefined, hosted);

  let ready = false;
  const server = createApp(cfg, (job) => runner.submit(job), {
    isReady: () => ready && runner.accepting,
    stats: () => ({ ...runner.stats() }),
    hosted,
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  ready = true;
  log.info("⚔️  Ronin is listening", {
    version: VERSION,
    url: `http://${host}:${port}`,
    github: githubAppConfigured(cfg) ? "app" : cfg.github.token ? "token" : "off",
    platforms,
    model: hosted ? "per installation" : `${cfg.llm.provider}/${cfg.llm.model}`,
    concurrency: cfg.server.max_concurrent_reviews,
  });
  log.info("Routes", { webhooks: ["/webhook/github", "/webhook/gitlab", "/webhook/bitbucket"], health: "/healthz", ready: "/readyz" });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) {
      log.warn("Second signal received; exiting now", { signal });
      process.exit(1);
    }
    stopping = true;
    ready = false;
    const timeoutMs = cfg.server.shutdown_timeout_seconds * 1000;
    log.info("Shutting down", { signal, timeoutMs });
    const closed = new Promise<void>((r) => server.close(() => r()));
    server.closeIdleConnections?.();
    const finished = await runner.drain(timeoutMs);
    if (!finished) log.warn("Shutdown timeout reached; abandoning running reviews", runner.stats() as unknown as Record<string, unknown>);
    server.closeAllConnections?.();
    await closed;
    await hosted?.close();
    log.info("Stopped", { ...runner.stats() });
    process.exit(finished ? 0 : 1);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}
