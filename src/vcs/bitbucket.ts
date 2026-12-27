/** Bitbucket Cloud via the REST API 2.0. */
import { parseUnifiedDiff } from "../core/diff.js";
import { appendUnposted } from "../core/format.js";
import { HttpClient, type FetchFn } from "../lib/http.js";
import { log } from "../lib/logger.js";
import type { FileDiff, PullRequest, ReviewComment } from "../core/types.js";
import type { VCSClient } from "./base.js";

export class BitbucketClient implements VCSClient {
  readonly platform = "bitbucket" as const;
  private http: HttpClient;

  /**
   * Auth: with `username` set, uses Basic auth (Atlassian account email + API token).
   * Without it, uses Bearer auth (repository / project / workspace access token).
   */
  constructor(token: string, username = "", apiUrl = "https://api.bitbucket.org/2.0", fetchFn?: FetchFn) {
    const auth = username
      ? `Basic ${Buffer.from(`${username}:${token}`).toString("base64")}`
      : `Bearer ${token}`;
    this.http = new HttpClient(apiUrl, { Authorization: auth, Accept: "application/json" }, fetchFn);
  }

  private pr(repo: string, id: number) {
    return `/repositories/${repo}/pullrequests/${id}`;
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequest> {
    const d = await this.http.getJson(this.pr(repo, number));
    return {
      platform: "bitbucket",
      repo,
      number,
      title: d.title ?? "",
      description: d.description ?? "",
      headSha: d.source?.commit?.hash ?? "",
      baseSha: d.destination?.commit?.hash ?? "",
      url: d.links?.html?.href ?? "",
      draft: Boolean(d.draft),
    };
  }

  async getFiles(pr: PullRequest): Promise<FileDiff[]> {
    // Returns a plain git diff (via a redirect that fetch follows).
    const res = await this.http.ok("GET", `${this.pr(pr.repo, pr.number)}/diff`);
    return parseUnifiedDiff(await res.text());
  }

  async postReview(pr: PullRequest, summary: string, comments: ReviewComment[]): Promise<void> {
    const path = `${this.pr(pr.repo, pr.number)}/comments`;
    const failed: ReviewComment[] = [];
    for (const c of comments) {
      const res = await this.http.request("POST", path, {
        json: { content: { raw: c.body }, inline: { path: c.path, to: c.line } },
      });
      if (!res.ok) {
        log.warn("Bitbucket rejected inline comment", { file: `${c.path}:${c.line}`, status: res.status, response: (await res.text()).slice(0, 200) });
        failed.push(c);
      }
    }
    await this.http.ok("POST", path, { json: { content: { raw: appendUnposted(summary, failed) } } });
  }
}
