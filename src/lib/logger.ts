/**
 * Structured logger (no dependencies).
 *
 * - `json` format: one JSON object per line, for log collectors (Docker, Loki, Datadog, CloudWatch…).
 * - `pretty` format: readable lines with key=value fields, colored on a terminal.
 * - Child loggers carry context (request id, repo, PR…) onto every line they write.
 * - Secrets (tokens, API keys, private keys, Authorization headers) are redacted from messages and fields.
 *
 * Configure with LOG_LEVEL (debug|info|warn|error) and LOG_FORMAT (json|pretty|auto). `auto` means
 * json when NODE_ENV=production or stdout is not a terminal, pretty otherwise.
 */

export type Level = "debug" | "info" | "warn" | "error";
export type LogFormat = "json" | "pretty" | "auto";
export type Fields = Record<string, unknown>;

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const COLOR: Record<Level, string> = { debug: "\x1b[90m", info: "\x1b[36m", warn: "\x1b[33m", error: "\x1b[31m" };
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

// ---------------------------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------------------------

const SECRET_KEY = /(^|_|-)(token|secret|password|passwd|api[_-]?key|private[_-]?key|authorization|cookie)$/i;
const R = "[REDACTED]";
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, R],
  [/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${R}`],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, R], // GitHub
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, R], // GitLab
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/g, R], // OpenAI / Anthropic
  [/\bAIza[A-Za-z0-9_-]{30,}/g, R], // Google
  [/\bAQ\.[A-Za-z0-9_-]{30,}/g, R], // Google (newer keys)
  [/([?&](?:key|api_key|access_token|token)=)[^&\s"]+/gi, `$1${R}`], // secrets in query strings
];

export function redact(s: string): string {
  return SECRET_PATTERNS.reduce((out, [re, rep]) => out.replace(re, rep), s);
}

function clean(value: unknown, key = "", depth = 0): unknown {
  if (key && SECRET_KEY.test(key) && value) return "[REDACTED]";
  if (typeof value === "string") return redact(value);
  if (value instanceof Error) return serializeError(value);
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => clean(v, "", depth + 1));
  return Object.fromEntries(Object.entries(value as Fields).map(([k, v]) => [k, clean(v, k, depth + 1)]));
}

function serializeError(e: Error): Fields {
  const out: Fields = { name: e.name, message: redact(e.message) };
  if (e.stack) out.stack = redact(e.stack);
  const extra = e as unknown as Fields;
  if (typeof extra.status === "number") out.status = extra.status;
  if (e.cause instanceof Error) out.cause = serializeError(e.cause);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Logger
// ---------------------------------------------------------------------------------------------

interface Settings {
  level: Level;
  format: "json" | "pretty";
  color: boolean;
  write: (level: Level, line: string) => void;
}

function resolveFormat(f: string | undefined): "json" | "pretty" {
  if (f === "json" || f === "pretty") return f;
  return process.env.NODE_ENV === "production" || !process.stdout.isTTY ? "json" : "pretty";
}

const isLevel = (l: unknown): l is Level => typeof l === "string" && l in ORDER;

const settings: Settings = {
  level: isLevel(process.env.LOG_LEVEL) ? process.env.LOG_LEVEL : "info",
  format: resolveFormat(process.env.LOG_FORMAT),
  color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
  write: (level, line) => (ORDER[level] >= ORDER.warn ? process.stderr : process.stdout).write(line + "\n"),
};

export function configureLogger(opts: { level?: string; format?: string; write?: Settings["write"] }) {
  if (opts.level !== undefined) {
    if (!isLevel(opts.level)) throw new Error(`Invalid log level "${opts.level}" (use debug, info, warn or error)`);
    settings.level = opts.level;
  }
  if (opts.format !== undefined) settings.format = resolveFormat(opts.format);
  if (opts.write) {
    settings.write = opts.write;
    settings.color = false;
  }
}

/** Kept for existing callers. */
export const setLogLevel = (level: Level) => configureLogger({ level });

function prettyValue(v: unknown): string {
  if (typeof v === "string") return /[\s="]/.test(v) ? JSON.stringify(v) : v;
  return JSON.stringify(v);
}

export class Logger {
  constructor(private bindings: Fields = {}) {}

  /** A logger that adds `fields` to every line. */
  child(fields: Fields): Logger {
    return new Logger({ ...this.bindings, ...fields });
  }

  isEnabled(level: Level): boolean {
    return ORDER[level] >= ORDER[settings.level];
  }

  debug(msg: string, extra?: Fields | Error) {
    this.emit("debug", msg, extra);
  }
  info(msg: string, extra?: Fields | Error) {
    this.emit("info", msg, extra);
  }
  warn(msg: string, extra?: Fields | Error) {
    this.emit("warn", msg, extra);
  }
  error(msg: string, extra?: Fields | Error) {
    this.emit("error", msg, extra);
  }

  private emit(level: Level, msg: string, extra?: Fields | Error) {
    if (!this.isEnabled(level)) return;
    const fields = extra instanceof Error ? { err: extra } : (extra ?? {});
    const data = clean({ ...this.bindings, ...fields }) as Fields;
    const time = new Date().toISOString();
    const text = redact(msg);

    if (settings.format === "json") {
      settings.write(level, JSON.stringify({ time, level, msg: text, ...data }));
      return;
    }

    const err = data.err as Fields | undefined;
    delete data.err;
    delete data.service; // useful to log collectors, noise in a terminal
    const kv = Object.entries(data)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${prettyValue(v)}`)
      .join(" ");
    const c = settings.color;
    const lvl = level.toUpperCase().padEnd(5);
    let line = `${c ? DIM : ""}${time}${c ? RESET : ""} ${c ? COLOR[level] : ""}${lvl}${c ? RESET : ""} ${text}`;
    if (kv) line += ` ${c ? DIM : ""}${kv}${c ? RESET : ""}`;
    if (err) line += `\n${err.stack ?? `${err.name}: ${err.message}`}`;
    settings.write(level, line);
  }
}

/** The root logger. Use `log.child({...})` to add context. */
export const log = new Logger({ service: "ronin" });
