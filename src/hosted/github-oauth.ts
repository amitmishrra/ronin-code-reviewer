/**
 * "Sign in with GitHub" for the setup page, using the GitHub App's own OAuth credentials, and the rule
 * for who may manage an installation: the account itself for personal installs, an org admin for orgs.
 */
import { HttpClient, type FetchFn } from "../lib/http.js";
import { log as rootLog } from "../lib/logger.js";

const log = rootLog.child({ component: "oauth" });

export interface ManagedInstallation {
  id: number;
  account: string;
  type: "User" | "Organization";
}

export interface SessionUser {
  id: number;
  login: string;
  avatar: string;
  installations: ManagedInstallation[]; // only the ones this user may manage
}

/** github.com for api.github.com; https://host for GitHub Enterprise's https://host/api/v3. */
export function webUrlFor(apiUrl: string): string {
  const u = new URL(apiUrl);
  if (u.hostname === "api.github.com") return "https://github.com";
  return `${u.protocol}//${u.host}`;
}

export class GitHubOAuth {
  private api: HttpClient;
  private web: HttpClient;
  readonly webUrl: string;

  constructor(
    private clientId: string,
    private clientSecret: string,
    private redirectUri: string,
    apiUrl = "https://api.github.com",
    fetchFn?: FetchFn,
  ) {
    this.webUrl = webUrlFor(apiUrl);
    const headers = { "User-Agent": "ronin", Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    this.api = new HttpClient(apiUrl, headers, fetchFn, 20_000, 1);
    this.web = new HttpClient(this.webUrl, { "User-Agent": "ronin", Accept: "application/json" }, fetchFn, 20_000, 1);
  }

  authorizeUrl(state: string): string {
    const u = new URL("/login/oauth/authorize", this.webUrl);
    u.searchParams.set("client_id", this.clientId);
    u.searchParams.set("redirect_uri", this.redirectUri);
    u.searchParams.set("state", state);
    return u.toString();
  }

  /** Exchange the callback code for the user's identity and the installations they may manage. */
  async signIn(code: string): Promise<SessionUser> {
    const res = await this.web.ok("POST", "/login/oauth/access_token", {
      json: { client_id: this.clientId, client_secret: this.clientSecret, code, redirect_uri: this.redirectUri },
    });
    const tok = await res.json();
    if (!tok.access_token) throw new Error(`GitHub sign-in failed: ${tok.error_description ?? tok.error ?? "no token returned"}`);
    const auth = { Authorization: `Bearer ${tok.access_token}` };
    const get = async (path: string, params?: Record<string, string | number>) => (await this.api.ok("GET", path, { headers: auth, params })).json();

    const user = await get("/user");
    const all: any[] = [];
    for (let page = 1; page <= 10; page++) {
      const d = await get("/user/installations", { per_page: 100, page });
      all.push(...(d.installations ?? []));
      if ((d.installations ?? []).length < 100) break;
    }

    const installations: ManagedInstallation[] = [];
    for (const i of all) {
      const account = i.account?.login as string;
      const type = i.account?.type === "Organization" ? "Organization" : "User";
      let allowed = false;
      if (type === "User") {
        allowed = i.account?.id === user.id;
      } else {
        // Needs the app's "Members: Read" organization permission. Anything but an active admin is a no.
        const r = await this.api.request("GET", `/user/memberships/orgs/${encodeURIComponent(account)}`, { headers: auth });
        if (r.ok) {
          const m = await r.json();
          allowed = m.state === "active" && m.role === "admin";
        } else {
          log.debug("Org membership check failed", { org: account, status: r.status });
        }
      }
      if (allowed) installations.push({ id: i.id, account, type });
    }
    log.info("User signed in to setup", { user: user.login, installations: installations.length, visible: all.length });
    return { id: user.id, login: user.login, avatar: user.avatar_url ?? "", installations };
  }
}
