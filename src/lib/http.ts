/** Small fetch wrapper: base URL, default headers, timeouts, retries, and injectable fetch for tests. */
import { performance } from "node:perf_hooks";
import { log as rootLog } from "./logger.js";

const log = rootLog.child({ component: "http" });

export type FetchFn = typeof fetch;

export class HttpError extends Error {
  constructor(
    public status: number,
    public body: string,
    public url: string,
  ) {
    super(`HTTP ${status} from ${url}: ${body.slice(0, 500)}`);
  }
}

export interface RequestOpts {
  params?: Record<string, string | number>;
  json?: unknown;
  headers?: Record<string, string>;
}

const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);

export class HttpClient {
  constructor(
    private baseUrl: string,
    private defaultHeaders: Record<string, string> = {},
    private fetchFn: FetchFn = fetch,
    private timeoutMs = 60_000,
    private retries = 2,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  url(path: string, params?: RequestOpts["params"]): string {
    const u = new URL(path.startsWith("http") ? path : this.baseUrl + path);
    for (const [k, v] of Object.entries(params ?? {})) u.searchParams.set(k, String(v));
    return u.toString();
  }

  async request(method: string, path: string, opts: RequestOpts = {}): Promise<Response> {
    const url = this.url(path, opts.params);
    const headers: Record<string, string> = { ...this.defaultHeaders, ...opts.headers };
    let body: string | undefined;
    if (opts.json !== undefined) {
      body = JSON.stringify(opts.json);
      headers["Content-Type"] = "application/json";
    }
    const target = `${new URL(url).host}${new URL(url).pathname}`; // no query string: it can hold keys
    for (let attempt = 0; ; attempt++) {
      const started = performance.now();
      const ms = () => Math.round(performance.now() - started);
      try {
        const res = await this.fetchFn(url, { method, headers, body, signal: AbortSignal.timeout(this.timeoutMs) });
        log.debug("HTTP request", { method, url: target, status: res.status, durationMs: ms(), attempt: attempt + 1 });
        if (!RETRY_STATUS.has(res.status) || attempt >= this.retries) return res;
        log.warn("HTTP request will be retried", { method, url: target, status: res.status, attempt: attempt + 1, of: this.retries + 1 });
      } catch (e) {
        if (attempt >= this.retries) throw new Error(`${method} ${target} failed: ${(e as Error).message}`, { cause: e });
        log.warn("HTTP request failed; retrying", { method, url: target, error: (e as Error).message, durationMs: ms(), attempt: attempt + 1, of: this.retries + 1 });
      }
      await sleep(Math.min(2 ** (attempt + 1) * 1000, 30_000));
    }
  }

  /** Request and throw HttpError on a non-2xx status. */
  async ok(method: string, path: string, opts: RequestOpts = {}): Promise<Response> {
    const res = await this.request(method, path, opts);
    if (!res.ok) throw new HttpError(res.status, await res.text(), this.url(path, opts.params));
    return res;
  }

  async getJson<T = any>(path: string, params?: RequestOpts["params"]): Promise<T> {
    return (await this.ok("GET", path, { params })).json() as Promise<T>;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
