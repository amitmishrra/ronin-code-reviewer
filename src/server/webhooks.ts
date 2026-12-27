/** Turn webhook events into review jobs, and verify webhook signatures. Pure functions, easy to test. */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Triggers } from "../config/index.js";
import type { Platform } from "../core/types.js";
import type { CommentRef } from "../vcs/base.js";

export interface Job {
  platform: Platform;
  repo: string;
  number: number;
  force: boolean; // explicit command: re-review even if this commit was already reviewed
  reason: string;
  delivery?: string; // webhook delivery / request id, for tracing a review back to its event
  trigger?: CommentRef; // the comment that asked for this review
  installation?: number; // GitHub App installation that sent the event (hosted mode picks the model by it)
}

function isCommand(body: unknown, t: Triggers): boolean {
  return Boolean(t.comment_command) && String(body ?? "").trim().startsWith(t.comment_command);
}

export function githubJob(event: string, p: any, t: Triggers): Job | null {
  const job = githubJobInner(event, p, t);
  if (job && typeof p?.installation?.id === "number") job.installation = p.installation.id;
  return job;
}

/** The installation GitHub says was removed, if this event is an uninstall. */
export function githubUninstall(event: string, p: any): number | null {
  return event === "installation" && p?.action === "deleted" && typeof p?.installation?.id === "number" ? p.installation.id : null;
}

function githubJobInner(event: string, p: any, t: Triggers): Job | null {
  const repo: string | undefined = p?.repository?.full_name;
  if (!repo) return null;
  if (event === "pull_request") {
    const pr = p.pull_request;
    const action = p.action;
    if (t.skip_drafts && pr?.draft) return null;
    const mk = (reason: string): Job => ({ platform: "github", repo, number: pr.number, force: false, reason });
    if (t.on_open && ["opened", "reopened", "ready_for_review"].includes(action)) return mk(action);
    if (t.on_push && action === "synchronize") return mk("new commits");
  }
  const fromBot = p.comment?.user?.type === "Bot"; // never react to Ronin's own comments
  const asked = p.action === "created" && !fromBot && isCommand(p.comment?.body, t);
  // A comment in the PR's Conversation tab.
  if (event === "issue_comment" && asked && p.issue?.pull_request) {
    return { platform: "github", repo, number: p.issue.number, force: true, reason: "comment command", trigger: { kind: "issue_comment", id: p.comment.id } };
  }
  // An inline comment on a line in "Files changed".
  if (event === "pull_request_review_comment" && asked && p.pull_request?.number) {
    return { platform: "github", repo, number: p.pull_request.number, force: true, reason: "comment command", trigger: { kind: "review_comment", id: p.comment.id } };
  }
  return null;
}

export function gitlabJob(event: string, p: any, t: Triggers): Job | null {
  const repo: string | undefined = p?.project?.path_with_namespace;
  if (!repo) return null;
  if (event === "Merge Request Hook") {
    const a = p.object_attributes ?? {};
    const mk = (reason: string): Job => ({ platform: "gitlab", repo, number: a.iid, force: false, reason });
    if (t.skip_drafts && (a.draft || a.work_in_progress)) return null;
    if (t.on_open && ["open", "reopen"].includes(a.action)) return mk(a.action);
    if (a.action === "update") {
      const draftChange = p.changes?.draft ?? p.changes?.work_in_progress;
      if (t.on_open && draftChange?.previous && !draftChange?.current) return mk("marked ready");
      if (t.on_push && a.oldrev) return mk("new commits"); // oldrev is only present when commits were pushed
    }
  }
  if (event === "Note Hook") {
    const a = p.object_attributes ?? {};
    if (a.noteable_type === "MergeRequest" && p.merge_request?.iid && isCommand(a.note, t)) {
      return { platform: "gitlab", repo, number: p.merge_request.iid, force: true, reason: "comment command" };
    }
  }
  return null;
}

export function bitbucketJob(event: string, p: any, t: Triggers): Job | null {
  const repo: string | undefined = p?.repository?.full_name;
  const pr = p?.pullrequest;
  if (!repo || !pr?.id) return null;
  const mk = (reason: string, force = false): Job => ({ platform: "bitbucket", repo, number: pr.id, force, reason });
  if (event === "pullrequest:comment_created") {
    return isCommand(p.comment?.content?.raw, t) ? mk("comment command", true) : null;
  }
  if (t.skip_drafts && pr.draft) return null;
  if (t.on_open && event === "pullrequest:created") return mk("opened");
  // "updated" also fires for title/description edits; the runner skips commits it already reviewed.
  if (t.on_push && event === "pullrequest:updated") return mk("updated");
  return null;
}

/** GitHub (X-Hub-Signature-256) and Bitbucket Cloud (X-Hub-Signature) both use "sha256=<hex HMAC>". */
export function verifyHmacSha256(secret: string, body: Buffer, header: string | undefined): boolean {
  if (!header) return false;
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(body).digest("hex"));
  const got = Buffer.from(header.trim());
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** GitLab sends the secret as-is in X-Gitlab-Token. */
export function verifyToken(secret: string, header: string | undefined): boolean {
  if (!header) return false;
  const a = Buffer.from(secret);
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}
