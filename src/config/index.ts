/**
 * Configuration: a YAML file with ${ENV_VAR} and ${ENV_VAR:-default} substitution.
 * Path comes from --config, REVIEW_AGENT_CONFIG, or ./config.yaml.
 */
import { existsSync, readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { log } from "../lib/logger.js";
import { PLATFORMS, SEVERITIES, type Platform, type Severity } from "../core/types.js";

export interface LLMConfig {
  provider: string;
  model: string;
  base_url: string;
  api_key: string;
  temperature: number | null;
  max_tokens: number;
  json_mode: boolean;
  timeout_seconds: number;
  headers: Record<string, string>;
}

export interface ReviewSettings {
  max_files: number;
  max_chunk_chars: number;
  max_comments: number;
  min_severity: Severity;
  ignore: string[];
  include: string[];
  instructions: string;
}

export interface Triggers {
  on_open: boolean; // PR opened / reopened / marked ready
  on_push: boolean; // new commits pushed to the PR
  comment_command: string; // e.g. "/ronin"; empty disables
  skip_drafts: boolean;
}

export interface GitHubConfig {
  token: string;
  api_url: string;
  webhook_secret: string;
  app_id: string; // GitHub App: reviews are posted by the app's bot instead of the token's owner
  private_key: string; // the app's PEM key, or a path to the .pem file
}
export interface GitLabConfig {
  token: string;
  url: string;
  webhook_secret: string;
}
export interface BitbucketConfig {
  token: string;
  username: string; // set for Atlassian API tokens (Basic auth); leave empty for access tokens (Bearer)
  api_url: string;
  webhook_secret: string;
}

export interface ServerConfig {
  host: string;
  port: number;
  max_concurrent_reviews: number;
  shutdown_timeout_seconds: number; // how long to let running reviews finish on SIGTERM
}

/**
 * Hosted mode: one public GitHub App serving many accounts. Each installation brings its own model and
 * API key through the setup page; keys are encrypted at rest.
 */
export interface HostedConfig {
  enabled: boolean;
  public_url: string; // https://ronin.example.com (the app's Setup URL and OAuth callback live here)
  encryption_key: string; // 32 random bytes, base64. `ronin keygen` prints one
  mongodb_uri: string; // where installation settings and review history live; empty → a local file in data_dir
  mongodb_database: string; // optional; defaults to the database named in the URI
  data_dir: string; // file storage when there's no MongoDB
  oauth_client_id: string; // GitHub App → Client ID
  oauth_client_secret: string; // GitHub App → Generate a new client secret
  providers: string[]; // providers installers may choose; custom URLs are never allowed in hosted mode
}

export interface LoggingConfig {
  level: string; // debug | info | warn | error
  format: string; // json | pretty | auto
}

export interface Config {
  llm: LLMConfig;
  review: ReviewSettings;
  triggers: Triggers;
  github: GitHubConfig;
  gitlab: GitLabConfig;
  bitbucket: BitbucketConfig;
  server: ServerConfig;
  logging: LoggingConfig;
  hosted: HostedConfig;
}

export const DEFAULT_IGNORE = [
  "*.lock",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "go.sum",
  "*.min.js",
  "*.min.css",
  "*.map",
  "*.snap",
  "*.svg",
  "*.png",
  "*.jpg",
  "*.jpeg",
  "*.gif",
  "*.ico",
  "*.pdf",
  "**/dist/**",
  "**/build/**",
  "**/vendor/**",
  "**/node_modules/**",
  "**/__generated__/**",
];

export function defaultConfig(): Config {
  return {
    llm: {
      provider: "ollama",
      model: "qwen2.5-coder:14b",
      base_url: "",
      api_key: "",
      temperature: 0.1,
      max_tokens: 4096,
      json_mode: true,
      timeout_seconds: 300,
      headers: {},
    },
    review: {
      max_files: 50,
      max_chunk_chars: 60_000,
      max_comments: 25,
      min_severity: "minor",
      ignore: [...DEFAULT_IGNORE],
      include: [],
      instructions: "",
    },
    triggers: { on_open: true, on_push: false, comment_command: "/ronin", skip_drafts: true },
    github: { token: "", api_url: "https://api.github.com", webhook_secret: "", app_id: "", private_key: "" },
    gitlab: { token: "", url: "https://gitlab.com", webhook_secret: "" },
    bitbucket: { token: "", username: "", api_url: "https://api.bitbucket.org/2.0", webhook_secret: "" },
    server: { host: "0.0.0.0", port: 8080, max_concurrent_reviews: 2, shutdown_timeout_seconds: 120 },
    logging: { level: "info", format: "auto" },
    hosted: {
      enabled: false,
      public_url: "",
      encryption_key: "",
      mongodb_uri: "",
      mongodb_database: "",
      data_dir: "./data",
      oauth_client_id: "",
      oauth_client_secret: "",
      providers: ["anthropic", "openai", "gemini", "openrouter", "groq", "deepseek", "mistral"],
    },
  };
}

const ENV_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

export function expandEnv<T>(v: T, env: NodeJS.ProcessEnv = process.env): T {
  if (typeof v === "string") return v.replace(ENV_RE, (_, name: string, def?: string) => env[name] || def || "") as T;
  if (Array.isArray(v)) return v.map((x) => expandEnv(x, env)) as T;
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expandEnv(x, env)])) as T;
  }
  return v;
}

/** Merge user values over defaults, coercing strings (from env vars) to the default's type. */
function merge(defaults: any, user: any, path: string): any {
  if (user === undefined || user === null) return defaults;
  if (Array.isArray(defaults)) return Array.isArray(user) ? user.map(String) : defaults;
  if (defaults !== null && typeof defaults === "object") {
    const out: any = { ...defaults };
    for (const [k, v] of Object.entries(user)) {
      if (!(k in defaults)) {
        log.warn(`Unknown config key "${path}${k}" ignored`);
        continue;
      }
      out[k] = merge(defaults[k], v, `${path}${k}.`);
    }
    return out;
  }
  if (typeof defaults === "number" || (defaults === null && path.endsWith("temperature."))) {
    if (user === "") return defaults;
    const n = Number(user);
    if (Number.isNaN(n)) throw new Error(`Config "${path.slice(0, -1)}" must be a number, got ${JSON.stringify(user)}`);
    return n;
  }
  if (typeof defaults === "boolean") {
    if (typeof user === "string") return ["1", "true", "yes", "on"].includes(user.toLowerCase());
    return Boolean(user);
  }
  return String(user);
}

export function configFromObject(raw: unknown, env: NodeJS.ProcessEnv = process.env): Config {
  const cfg = merge(defaultConfig(), expandEnv(raw ?? {}, env), "") as Config;
  // Allow headers map to pass through as-is.
  const rawHeaders = (raw as any)?.llm?.headers;
  if (rawHeaders && typeof rawHeaders === "object") cfg.llm.headers = expandEnv(rawHeaders, env);
  if (!SEVERITIES.includes(cfg.review.min_severity)) {
    throw new Error(`review.min_severity must be one of ${SEVERITIES.join(", ")}`);
  }
  return cfg;
}

/** Used when there is no config file: everything comes from environment variables (handy in CI). */
const ENV_ONLY = {
  llm: {
    provider: "${LLM_PROVIDER:-ollama}",
    model: "${LLM_MODEL:-qwen2.5-coder:14b}",
    base_url: "${LLM_BASE_URL}",
    api_key: "${LLM_API_KEY}",
  },
  github: {
    token: "${GITHUB_TOKEN}",
    api_url: "${GITHUB_API_URL:-https://api.github.com}",
    webhook_secret: "${GITHUB_WEBHOOK_SECRET}",
    app_id: "${GITHUB_APP_ID}",
    private_key: "${GITHUB_APP_PRIVATE_KEY}",
  },
  gitlab: { token: "${GITLAB_TOKEN}", url: "${GITLAB_URL:-https://gitlab.com}", webhook_secret: "${GITLAB_WEBHOOK_SECRET}" },
  bitbucket: { token: "${BITBUCKET_TOKEN}", username: "${BITBUCKET_USERNAME}", webhook_secret: "${BITBUCKET_WEBHOOK_SECRET}" },
  triggers: { on_push: "${REVIEW_ON_PUSH:-false}" },
  review: { min_severity: "${REVIEW_MIN_SEVERITY:-minor}", instructions: "${REVIEW_INSTRUCTIONS}" },
  server: { port: "${PORT:-8080}" },
  logging: { level: "${LOG_LEVEL:-info}", format: "${LOG_FORMAT:-auto}" },
  hosted: {
    enabled: "${RONIN_HOSTED:-false}",
    public_url: "${RONIN_PUBLIC_URL}",
    encryption_key: "${RONIN_ENCRYPTION_KEY}",
    mongodb_uri: "${MONGODB_URI}",
    mongodb_database: "${MONGODB_DATABASE}",
    data_dir: "${RONIN_DATA_DIR:-./data}",
    oauth_client_id: "${GITHUB_CLIENT_ID}",
    oauth_client_secret: "${GITHUB_CLIENT_SECRET}",
  },
};

export function loadConfig(path?: string): Config {
  const file = path || process.env.REVIEW_AGENT_CONFIG || "config.yaml";
  if (!existsSync(file)) {
    if (path) throw new Error(`Config file not found: ${file}`);
    log.info(`No ${file} found; reading settings from environment variables`);
    return configFromObject(ENV_ONLY);
  }
  return configFromObject(parseYaml(readFileSync(file, "utf8")));
}

/** GitHub can run as a GitHub App (app_id + private_key) instead of with a token. */
export function githubAppConfigured(cfg: Config): boolean {
  return Boolean(cfg.github.app_id && cfg.github.private_key);
}

export function isConfigured(cfg: Config, p: Platform): boolean {
  return Boolean(cfg[p].token) || (p === "github" && githubAppConfigured(cfg));
}

export function enabledPlatforms(cfg: Config): Platform[] {
  return PLATFORMS.filter((p) => isConfigured(cfg, p));
}

const CLOUD_PROVIDERS = new Set(["openai", "anthropic", "claude", "gemini", "openrouter", "groq", "deepseek", "mistral"]);

/**
 * Checks that are cheap to run at startup. Errors mean the server can't work and should not start;
 * warnings are settings that work but are risky in production.
 */
export function validateConfig(cfg: Config): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const gh = cfg.github;

  if (gh.app_id && !gh.private_key) errors.push("github.app_id is set but github.private_key is not (GITHUB_APP_PRIVATE_KEY)");
  if (gh.private_key && !gh.app_id && !gh.token) errors.push("github.private_key is set but github.app_id is not (GITHUB_APP_ID)");
  if (gh.app_id && !/^\d+$/.test(gh.app_id)) errors.push(`github.app_id must be the numeric App ID, got "${gh.app_id}"`);
  if (githubAppConfigured(cfg) && gh.token) warnings.push("github.token is set but ignored because the GitHub App is configured");
  if (!Number.isInteger(cfg.server.port) || cfg.server.port < 0 || cfg.server.port > 65535) errors.push(`server.port must be 0-65535, got ${cfg.server.port}`);
  if (cfg.server.max_concurrent_reviews < 1) errors.push("server.max_concurrent_reviews must be at least 1");
  if (!cfg.hosted.enabled && !cfg.llm.model) errors.push("llm.model is not set (LLM_MODEL)");
  if (!cfg.hosted.enabled && CLOUD_PROVIDERS.has(cfg.llm.provider.toLowerCase()) && !cfg.llm.api_key && !cfg.llm.base_url) {
    errors.push(`llm.api_key is required for provider "${cfg.llm.provider}" (LLM_API_KEY)`);
  }

  if (cfg.hosted.enabled) {
    const h = cfg.hosted;
    if (!githubAppConfigured(cfg)) errors.push("hosted mode needs the GitHub App (github.app_id, github.private_key)");
    if (!/^https:\/\/[^/]+/.test(h.public_url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(h.public_url)) {
      errors.push("hosted.public_url must be the https:// address Ronin is served at (RONIN_PUBLIC_URL)");
    }
    if (Buffer.from(h.encryption_key, "base64").length !== 32) errors.push("hosted.encryption_key must be 32 bytes, base64 (RONIN_ENCRYPTION_KEY); run `ronin keygen`");
    if (!h.oauth_client_id || !h.oauth_client_secret) errors.push("hosted mode needs the GitHub App's OAuth client id and secret (GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET)");
    if (!cfg.github.webhook_secret) errors.push("hosted mode requires github.webhook_secret; a public app must not accept unsigned webhooks");
    if (h.mongodb_uri && !/^mongodb(\+srv)?:\/\//.test(h.mongodb_uri)) errors.push("hosted.mongodb_uri must start with mongodb:// or mongodb+srv:// (MONGODB_URI)");
    if (!h.mongodb_uri) warnings.push("hosted.mongodb_uri is not set; storing installations in a local file (fine for one server, not for production)");
  }

  const platforms = enabledPlatforms(cfg);
  if (!platforms.length) warnings.push("No platform is configured; every webhook will be refused");
  for (const p of platforms) {
    if (!cfg[p].webhook_secret) warnings.push(`${p}.webhook_secret is not set; anyone who finds the URL can trigger reviews`);
  }
  return { errors, warnings };
}
