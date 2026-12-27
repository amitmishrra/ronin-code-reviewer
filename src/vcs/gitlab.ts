/** GitLab (gitlab.com and self-managed) via the REST API v4. */
import { parsePatch } from "../core/diff.js";
import { appendUnposted } from "../core/format.js";
import { HttpClient, sleep, type FetchFn } from "../lib/http.js";
import { log } from "../lib/logger.js";
import type { FileDiff, PullRequest, ReviewComment } from "../core/types.js";
import type { VCSClient } from "./base.js";

export class GitLabClient implements VCSClient {
  readonly platform = "gitlab" as const;
  private http: HttpClient;

  constructor(
    token: string,
    url = "https://gitlab.com",
    fetchFn?: FetchFn,
    private wait: (ms: number) => Promise<unknown> = sleep,
  ) {
    this.http = new HttpClient(url.replace(/\/+$/, "") + "/api/v4", { "PRIVATE-TOKEN": token }, fetchFn);
  }

  private mr(repo: string, iid: number) {
    return `/projects/${encodeURIComponent(repo)}/merge_requests/${iid}`;
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequest> {
    let d: any;
    // diff_refs are computed asynchronously and can be null right after an MR is opened.
    for (let attempt = 0; attempt < 6; attempt++) {
      d = await this.http.getJson(this.mr(repo, number));
      if (d.diff_refs?.head_sha) break;
      await this.wait(2000);
    }
    const refs = d.diff_refs ?? {};
    return {
      platform: "gitlab",
      repo,
      number,
      title: d.title ?? "",
      description: d.description ?? "",
      headSha: refs.head_sha ?? d.sha ?? "",
      baseSha: refs.base_sha ?? "",
      startSha: refs.start_sha ?? "",
      url: d.web_url ?? "",
      draft: Boolean(d.draft ?? d.work_in_progress),
    };
  }

  private toFile(d: any): FileDiff {
    return {
      path: d.new_path,
      oldPath: d.old_path,
      status: d.new_file ? "added" : d.deleted_file ? "deleted" : d.renamed_file ? "renamed" : "modified",
      hunks: parsePatch(d.diff),
      binary: !d.diff,
    };
  }

  async getFiles(pr: PullRequest): Promise<FileDiff[]> {
    const out: FileDiff[] = [];
    let page = 1;
    while (page) {
      const res = await this.http.request("GET", `${this.mr(pr.repo, pr.number)}/diffs`, { params: { page, per_page: 100 } });
      if (res.status === 404 && page === 1) {
        // GitLab < 15.7 has no /diffs endpoint; fall back to the older /changes.
        const legacy = await this.http.getJson(`${this.mr(pr.repo, pr.number)}/changes`);
        return (legacy.changes ?? []).map((d: any) => this.toFile(d));
      }
      if (!res.ok) throw new Error(`GitLab /diffs returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
      for (const d of (await res.json()) as any[]) out.push(this.toFile(d));
      page = Number(res.headers.get("x-next-page") || 0);
    }
    return out;
  }

  async postReview(pr: PullRequest, summary: string, comments: ReviewComment[]): Promise<void> {
    const failed: ReviewComment[] = [];
    for (const c of comments) {
      const position: Record<string, unknown> = {
        position_type: "text",
        base_sha: pr.baseSha,
        start_sha: pr.startSha,
        head_sha: pr.headSha,
        old_path: c.oldPath ?? c.path,
        new_path: c.path,
        new_line: c.line,
      };
      // Unchanged context lines need both old and new line numbers; added lines only new_line.
      if (c.oldLine != null) position.old_line = c.oldLine;
      const res = await this.http.request("POST", `${this.mr(pr.repo, pr.number)}/discussions`, {
        json: { body: c.body, position },
      });
      if (!res.ok) {
        log.warn("GitLab rejected inline comment", { file: `${c.path}:${c.line}`, status: res.status, response: (await res.text()).slice(0, 200) });
        failed.push(c);
      }
    }
    await this.http.ok("POST", `${this.mr(pr.repo, pr.number)}/notes`, { json: { body: appendUnposted(summary, failed) } });
  }
}
