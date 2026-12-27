/** GitHub (github.com and GitHub Enterprise Server) via the REST API. */
import { appendUnposted, BOT_NAME, renderStatus, severityLine, STATUS_MARKER } from "../core/format.js";
import { HttpClient, HttpError, type FetchFn, type RequestOpts } from "../lib/http.js";
import { log } from "../lib/logger.js";
import { parsePatch } from "../core/diff.js";
import type { FileDiff, FileStatus, PullRequest, ReviewComment } from "../core/types.js";
import type { PostedReview, Progress, ProgressOptions, VCSClient } from "./base.js";
import type { GitHubAppAuth } from "./github-app.js";

const STATUS: Record<string, FileStatus> = { added: "added", removed: "deleted", renamed: "renamed" };

/** A personal access token, or a GitHub App that gets an installation token per repo. */
export type GitHubAuth = string | GitHubAppAuth;

export class GitHubClient implements VCSClient {
  readonly platform = "github" as const;
  private http: HttpClient;

  constructor(
    private auth: GitHubAuth,
    apiUrl = "https://api.github.com",
    fetchFn?: FetchFn,
  ) {
    this.http = new HttpClient(
      apiUrl,
      { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ronin" },
      fetchFn,
    );
  }

  private get isApp() {
    return typeof this.auth !== "string";
  }

  private async call(method: string, repo: string, path: string, opts: RequestOpts = {}): Promise<Response> {
    const token = typeof this.auth === "string" ? this.auth : await this.auth.tokenFor(repo);
    return this.http.ok(method, path, { ...opts, headers: { ...opts.headers, Authorization: `Bearer ${token}` } });
  }

  private async getJson(repo: string, path: string, params?: RequestOpts["params"]): Promise<any> {
    return (await this.call("GET", repo, path, { params })).json();
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequest> {
    const d = await this.getJson(repo, `/repos/${repo}/pulls/${number}`);
    return {
      platform: "github",
      repo,
      number,
      title: d.title ?? "",
      description: d.body ?? "",
      headSha: d.head.sha,
      baseSha: d.base.sha,
      url: d.html_url ?? "",
      draft: Boolean(d.draft),
    };
  }

  async getFiles(pr: PullRequest): Promise<FileDiff[]> {
    const out: FileDiff[] = [];
    for (let page = 1; page <= 30; page++) {
      const items: any[] = await this.getJson(pr.repo, `/repos/${pr.repo}/pulls/${pr.number}/files`, { per_page: 100, page });
      for (const f of items) {
        out.push({
          path: f.filename,
          oldPath: f.previous_filename ?? f.filename,
          status: STATUS[f.status] ?? "modified",
          hunks: parsePatch(f.patch), // no patch => binary or too large; filtered out later
          binary: f.patch === undefined,
        });
      }
      if (items.length < 100) break;
    }
    return out;
  }

  async postReview(pr: PullRequest, summary: string, comments: ReviewComment[]): Promise<PostedReview> {
    const path = `/repos/${pr.repo}/pulls/${pr.number}/reviews`;
    const payload = {
      commit_id: pr.headSha,
      body: summary,
      event: "COMMENT",
      comments: comments.map((c) => ({ path: c.path, line: c.line, side: "RIGHT", body: c.body })),
    };
    let res: Response;
    try {
      res = await this.call("POST", pr.repo, path, { json: payload });
    } catch (e) {
      // 422 usually means a line wasn't part of the diff (e.g. the PR moved on). Post one review
      // with everything in the body instead of losing the findings.
      if (!(e instanceof HttpError) || e.status !== 422 || !comments.length) throw e;
      log.warn("GitHub rejected inline comments; posting them in the summary", { comments: comments.length, response: e.body.slice(0, 200) });
      res = await this.call("POST", pr.repo, path, {
        json: { commit_id: pr.headSha, body: appendUnposted(summary, comments), event: "COMMENT" },
      });
    }
    const d = await res.json().catch(() => ({}));
    return { url: d?.html_url };
  }

  /** Find Ronin's status card on this PR, if an earlier run left one. */
  private async findStatusComment(pr: PullRequest): Promise<number | undefined> {
    const key = `${pr.repo}#${pr.number}`;
    if (statusComments.has(key)) return statusComments.get(key);
    for (let page = 1; page <= 5; page++) {
      const items: any[] = await this.getJson(pr.repo, `/repos/${pr.repo}/issues/${pr.number}/comments`, { per_page: 100, page });
      const mine = items.find((c) => typeof c.body === "string" && c.body.includes(STATUS_MARKER));
      if (mine) {
        statusComments.set(key, mine.id);
        return mine.id;
      }
      if (items.length < 100) break;
    }
    return undefined;
  }

  /** Create or edit Ronin's single status card on the PR. */
  private async upsertCard(pr: PullRequest, body: string, quiet: <T>(what: string, fn: () => Promise<T>) => Promise<T | undefined>): Promise<void> {
    const repo = pr.repo;
    const key = `${repo}#${pr.number}`;
    const id = await quiet("card lookup", () => this.findStatusComment(pr));
    if (id) {
      if (await quiet("card update", () => this.call("PATCH", repo, `/repos/${repo}/issues/comments/${id}`, { json: { body } }))) return;
      statusComments.delete(key); // deleted by someone; post a fresh one
    }
    const created = await quiet("card create", async () => {
      const res = await this.call("POST", repo, `/repos/${repo}/issues/${pr.number}/comments`, { json: { body } });
      return (await res.json()).id as number;
    });
    if (created) statusComments.set(key, created);
  }

  async postNotice(pr: PullRequest, body: string): Promise<void> {
    await this.upsertCard(pr, body, async (what, fn) => {
      try {
        return await fn();
      } catch (e) {
        log.debug("Notice step failed (non-fatal)", { step: what, error: (e as Error).message });
        return undefined;
      }
    });
  }

  /**
   * The live status: one card comment per PR that is edited in place on every run, 👀 then 🚀 on the
   * comment that asked for the review, and (GitHub App only) a "Ronin" check run with a spinner.
   */
  async startProgress(pr: PullRequest, opts: ProgressOptions = {}): Promise<Progress> {
    const repo = pr.repo;
    const started = Date.now();
    const sha = pr.headSha;
    const commitUrl = pr.url ? `${pr.url}/commits/${sha}` : undefined;
    const command = opts.command;
    const quiet = async <T>(what: string, fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (e) {
        log.debug("Status step failed (non-fatal)", { step: what, error: (e as Error).message });
        return undefined;
      }
    };

    const react = (content: string) => {
      const t = opts.trigger;
      if (!t) return Promise.resolve(undefined);
      const path = t.kind === "issue_comment" ? `/repos/${repo}/issues/comments/${t.id}/reactions` : `/repos/${repo}/pulls/comments/${t.id}/reactions`;
      return quiet(`reaction ${content}`, () => this.call("POST", repo, path, { json: { content } }));
    };

    const writeCard = (body: string) => this.upsertCard(pr, body, quiet);

    await react("eyes");
    await writeCard(renderStatus({ kind: "running", sha, commitUrl, step: "Unsheathing…", fraction: 0.02, command }));

    const checkId: number | undefined = this.isApp
      ? await quiet("check run", async () => {
          const res = await this.call("POST", repo, `/repos/${repo}/check-runs`, {
            json: {
              name: BOT_NAME,
              head_sha: sha,
              status: "in_progress",
              started_at: new Date(started).toISOString(),
              output: { title: "Reviewing…", summary: `${BOT_NAME} is reviewing this commit.` },
            },
          });
          return (await res.json()).id as number;
        })
      : undefined;
    const patchCheck = (json: unknown) => quiet("check update", () => this.call("PATCH", repo, `/repos/${repo}/check-runs/${checkId}`, { json }));

    return {
      update: async (step, fraction) => {
        await writeCard(renderStatus({ kind: "running", sha, commitUrl, step, fraction, elapsedMs: Date.now() - started, command }));
        if (checkId) await patchCheck({ output: { title: `Reviewing… ${Math.round(fraction * 100)}%`, summary: step } });
      },
      finish: async (result) => {
        const completed_at = new Date().toISOString();
        if ("review" in result) {
          const { review, reviewUrl } = result;
          await writeCard(renderStatus({ kind: "done", sha, commitUrl, review, reviewUrl, durationMs: Date.now() - started, command }));
          await react("rocket");
          if (checkId) {
            const n = review.comments.length;
            const blocking = review.comments.some((c) => c.severity === "critical");
            await patchCheck({
              status: "completed",
              conclusion: n ? "neutral" : "success",
              completed_at,
              details_url: reviewUrl,
              output: {
                title: n ? `${n} issue${n === 1 ? "" : "s"} found${blocking ? " · blocking" : ""}` : "Clean cut — no issues",
                summary: [`**Findings:** ${severityLine(review)}`, "", review.summary.slice(0, 60_000)].join("\n"),
              },
            });
          }
        } else {
          await writeCard(renderStatus({ kind: "error", sha, commitUrl, command }));
          await react("confused");
          if (checkId) {
            await patchCheck({
              status: "completed",
              conclusion: "neutral",
              completed_at,
              output: { title: "Review didn't finish", summary: `Something went wrong. Check the server logs${command ? `, then comment \`${command}\` to retry` : ""}.` },
            });
          }
        }
      },
    };
  }
}

/** PR → status card comment id, so each run edits the same card instead of searching again. */
const statusComments = new Map<string, number>();
