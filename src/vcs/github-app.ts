/**
 * GitHub App authentication, so reviews are posted by the app's own bot account (e.g. "ronin[bot]")
 * instead of a personal access token's owner.
 *
 * Flow: sign a short-lived JWT with the app's private key, look up the app's installation on the repo,
 * and exchange it for an installation token (valid ~1 hour, cached and refreshed automatically).
 */
import { createSign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { HttpClient, type FetchFn } from "../lib/http.js";

const REFRESH_MARGIN_MS = 5 * 60_000;

/** Accepts the PEM itself (newlines may be written as "\n", handy in .env files) or a path to the .pem file. */
export function loadPrivateKey(keyOrPath: string): string {
  const v = keyOrPath.trim();
  if (v.includes("-----BEGIN")) return v.replace(/\\n/g, "\n");
  if (!existsSync(v)) throw new Error(`GitHub App private key not found: ${v}`);
  return readFileSync(v, "utf8");
}

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

export class GitHubAppAuth {
  private http: HttpClient;
  private privateKey: string;
  private installations = new Map<string, number>(); // owner -> installation id
  private tokens = new Map<number, { token: string; expires: number }>();

  constructor(
    private appId: string,
    privateKey: string,
    apiUrl = "https://api.github.com",
    fetchFn?: FetchFn,
    private now: () => number = Date.now,
  ) {
    this.privateKey = loadPrivateKey(privateKey);
    this.http = new HttpClient(
      apiUrl,
      { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ronin" },
      fetchFn,
    );
  }

  /** App JWT (RS256). Backdated 60s for clock drift; GitHub allows at most 10 minutes. */
  jwt(): string {
    const iat = Math.floor(this.now() / 1000) - 60;
    const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const body = b64url(JSON.stringify({ iat, exp: iat + 9 * 60, iss: this.appId }));
    const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(this.privateKey);
    return `${head}.${body}.${b64url(sig)}`;
  }

  private appHeaders() {
    return { Authorization: `Bearer ${this.jwt()}` };
  }

  /** The app itself: slug, name, owner. */
  async app(): Promise<{ slug: string; name: string; html_url: string }> {
    return (await this.http.ok("GET", "/app", { headers: this.appHeaders() })).json();
  }

  /** Installation token that can act on `repo` ("owner/name"). */
  async tokenFor(repo: string): Promise<string> {
    const owner = repo.split("/")[0];
    let id = this.installations.get(owner);
    if (id === undefined) {
      const res = await this.http.request("GET", `/repos/${repo}/installation`, { headers: this.appHeaders() });
      if (res.status === 404) throw new Error(`The GitHub App is not installed on ${repo}. Install it from the app's settings page.`);
      if (!res.ok) throw new Error(`GitHub App installation lookup for ${repo} failed: HTTP ${res.status} ${await res.text()}`);
      id = Number((await res.json()).id);
      this.installations.set(owner, id);
    }

    const cached = this.tokens.get(id);
    if (cached && cached.expires - REFRESH_MARGIN_MS > this.now()) return cached.token;

    const res = await this.http.ok("POST", `/app/installations/${id}/access_tokens`, { headers: this.appHeaders() });
    const d = await res.json();
    this.tokens.set(id, { token: d.token, expires: Date.parse(d.expires_at) || this.now() + 55 * 60_000 });
    return d.token;
  }
}
