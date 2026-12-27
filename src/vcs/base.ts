import type { FileDiff, Platform, PullRequest, Review, ReviewComment } from "../core/types.js";

/** The comment that asked for a review, so Ronin can react to it (👀 → 🚀). */
export interface CommentRef {
  kind: "issue_comment" | "review_comment";
  id: number;
}

export interface ProgressOptions {
  command?: string; // shown on the status card
  trigger?: CommentRef;
}

/** The live status card on the PR. Every method is best-effort and never throws. */
export interface Progress {
  update(step: string, fraction: number): Promise<void>;
  finish(result: { review: Review; reviewUrl?: string } | { error: unknown }): Promise<void>;
}

export interface PostedReview {
  url?: string;
}

export interface VCSClient {
  readonly platform: Platform;
  getPullRequest(repo: string, number: number): Promise<PullRequest>;
  getFiles(pr: PullRequest): Promise<FileDiff[]>;
  /** Post the summary and inline comments. Comments the platform rejects are folded into the summary. */
  postReview(pr: PullRequest, summary: string, comments: ReviewComment[]): Promise<PostedReview | void>;
  /** Optional: put a one-off message in the PR's status card (e.g. "set up your model"). */
  postNotice?(pr: PullRequest, body: string): Promise<void>;
  /** Optional: show a live status card on the PR while the review runs. */
  startProgress?(pr: PullRequest, opts?: ProgressOptions): Promise<Progress>;
}
