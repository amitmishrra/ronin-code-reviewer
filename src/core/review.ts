/** The review engine: select files, chunk the diff, ask the model, anchor comments to real diff lines. */
import type { ReviewSettings } from "../config/index.js";
import { buildChunks } from "./diff.js";
import { ICON, renderComment, renderSummary } from "./format.js";
import { matchAny } from "./glob.js";
import type { LLM } from "../llm/index.js";
import { performance } from "node:perf_hooks";
import { log as rootLog, type Logger } from "../lib/logger.js";
import { RETRY_SUFFIX, SYSTEM_PROMPT, userPrompt } from "./prompts.js";
import {
  SEVERITIES,
  lineMap,
  type FileDiff,
  type PullRequest,
  type Review,
  type ReviewComment,
  type Severity,
} from "./types.js";
import type { CommentRef, Progress, VCSClient } from "../vcs/base.js";

const SEVERITY_ALIASES: Record<string, Severity> = {
  blocker: "critical",
  high: "major",
  error: "major",
  medium: "minor",
  warning: "minor",
  low: "nit",
  info: "nit",
  suggestion: "nit",
};

export function normalizeSeverity(s: unknown): Severity {
  const v = String(s ?? "").toLowerCase().trim();
  if ((SEVERITIES as readonly string[]).includes(v)) return v as Severity;
  return SEVERITY_ALIASES[v] ?? "minor";
}

/** Pull a JSON object out of a model reply, tolerating code fences and <think> blocks. */
export function parseModelJson(text: string): Record<string, any> {
  let t = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const fence = /```(?:json)?\s*(\{[\s\S]*\})\s*```/.exec(t);
  if (fence) t = fence[1];
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("no JSON object in model output");
  const data = JSON.parse(t.slice(start, end + 1));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("model output is not a JSON object");
  return data;
}

export interface ReviewCallOptions {
  onProgress?: (step: string, fraction: number) => Promise<void>;
  log?: Logger;
}

export class Reviewer {
  constructor(
    private llm: LLM,
    private settings: ReviewSettings,
  ) {}

  get model() {
    return this.llm.model;
  }

  selectFiles(files: FileDiff[]): { selected: FileDiff[]; skipped: string[] } {
    const selected: FileDiff[] = [];
    const skipped: string[] = [];
    for (const f of files) {
      const excluded =
        f.status === "deleted" ||
        f.binary ||
        !f.hunks.length ||
        matchAny(f.path, this.settings.ignore) ||
        (this.settings.include.length > 0 && !matchAny(f.path, this.settings.include));
      if (excluded || selected.length >= this.settings.max_files) skipped.push(f.path);
      else selected.push(f);
    }
    return { selected, skipped };
  }

  private async complete(log: Logger, prompt: string, part: number, total: number): Promise<string> {
    const started = performance.now();
    const reply = await this.llm.complete(SYSTEM_PROMPT, prompt);
    log.debug("Model replied", { part, total, durationMs: Math.round(performance.now() - started), promptChars: prompt.length, replyChars: reply.length });
    return reply;
  }

  private async ask(log: Logger, pr: PullRequest, chunk: string, part: number, total: number): Promise<Record<string, any>> {
    const prompt = userPrompt(pr, chunk, part, total, this.settings.instructions);
    let reply = await this.complete(log, prompt, part, total);
    try {
      return parseModelJson(reply);
    } catch (e) {
      log.warn("Model reply was not valid JSON; retrying once", { part, error: (e as Error).message });
    }
    reply = await this.complete(log, prompt + RETRY_SUFFIX, part, total);
    try {
      return parseModelJson(reply);
    } catch {
      log.warn("Model reply still not JSON; using it as a plain-text summary", { part });
      return { summary: reply.trim().slice(0, 4000), comments: [] };
    }
  }

  /** Tie a model comment to a real diff line, snapping up to 2 lines if the model was slightly off. */
  private anchor(raw: any, byPath: Map<string, FileDiff>): ReviewComment | string | null {
    const body = String(raw?.body ?? "").trim();
    if (!body) return null;
    const path = String(raw?.path ?? "").trim().replace(/^\/+/, "").replace(/^[ab]\//, "");
    const severity = normalizeSeverity(raw?.severity);
    const category = raw?.category ? String(raw.category) : undefined;
    const line = Number.parseInt(String(raw?.line ?? ""), 10);
    const fd = byPath.get(path);
    const asNote = () => `${ICON[severity]} ${path ? `\`${path}${Number.isFinite(line) ? `:${line}` : ""}\` ` : ""}${body.replace(/\n+/g, " ")}`;
    if (!fd || !Number.isFinite(line)) return asNote();

    const lines = lineMap(fd);
    let target = lines.has(line) ? line : null;
    for (const d of [1, -1, 2, -2]) {
      if (target !== null) break;
      if (lines.has(line + d)) target = line + d;
    }
    if (target === null) return asNote();
    const dl = lines.get(target)!;
    return {
      path: fd.path,
      line: target,
      body,
      severity,
      category,
      oldPath: fd.oldPath ?? fd.path,
      oldLine: dl.kind === " " ? (dl.oldNo ?? undefined) : undefined,
    };
  }

  async review(pr: PullRequest, files: FileDiff[], opts: ReviewCallOptions = {}): Promise<Review> {
    const { onProgress, log = rootLog } = opts;
    const { selected, skipped } = this.selectFiles(files);
    const result: Review = { summary: "", comments: [], notes: [], filesReviewed: selected.map((f) => f.path), filesSkipped: skipped };
    if (!selected.length) {
      result.summary = "Nothing to review: no reviewable text changes after filters.";
      return result;
    }

    const chunks = buildChunks(selected, this.settings.max_chunk_chars);
    const byPath = new Map(selected.map((f) => [f.path, f]));
    const summaries: string[] = [];
    log.info("Sending diff to the model", { model: this.model, files: selected.length, skipped: skipped.length, parts: chunks.length });

    for (let i = 0; i < chunks.length; i++) {
      const files = `Reviewing ${selected.length} file${selected.length === 1 ? "" : "s"}`;
      await onProgress?.(chunks.length > 1 ? `${files} · part ${i + 1} of ${chunks.length}` : `${files}…`, 0.15 + (0.7 * i) / chunks.length);
      const data = await this.ask(log, pr, chunks[i], i + 1, chunks.length);
      if (data.summary) summaries.push(String(data.summary).trim());
      for (const raw of Array.isArray(data.comments) ? data.comments : []) {
        const a = this.anchor(raw, byPath);
        if (a === null) continue;
        if (typeof a === "string") result.notes.push(a);
        else result.comments.push(a);
      }
    }

    const minRank = SEVERITIES.indexOf(this.settings.min_severity);
    const rank = (s: Severity) => SEVERITIES.indexOf(s);
    const seen = new Set<string>();
    result.comments = result.comments
      .filter((c) => rank(c.severity) >= minRank)
      .filter((c) => {
        const key = `${c.path}:${c.line}:${c.body}`;
        return seen.has(key) ? false : (seen.add(key), true);
      })
      .sort((a, b) => rank(b.severity) - rank(a.severity))
      .slice(0, this.settings.max_comments);
    result.notes = result.notes.slice(0, 20);
    result.summary = summaries.join("\n\n");
    return result;
  }
}

export interface RunOptions {
  dryRun?: boolean;
  pr?: PullRequest; // already fetched
  command?: string; // comment command, shown in the summary footer
  log?: Logger; // carries context (PR, delivery id) onto every log line
  trigger?: CommentRef; // the comment that asked for this review
}

/** Fetch a PR, review it and (unless dryRun) post the results. */
export async function runReview(
  vcs: VCSClient,
  reviewer: Reviewer,
  repo: string,
  number: number,
  opts: RunOptions = {},
): Promise<Review> {
  const log = opts.log ?? rootLog.child({ pr: `${vcs.platform}:${repo}#${number}` });
  const pr = opts.pr ?? (await vcs.getPullRequest(repo, number));
  const progress: Progress | undefined = opts.dryRun
    ? undefined
    : await vcs.startProgress?.(pr, { command: opts.command, trigger: opts.trigger }).catch(() => undefined);
  try {
    await progress?.update("Scouting the diff…", 0.05);
    const files = await vcs.getFiles(pr);
    log.debug("Fetched changed files", { files: files.length });
    const review = await reviewer.review(pr, files, { log, onProgress: progress && ((step, f) => progress.update(step, f)) });
    let reviewUrl: string | undefined;
    if (!opts.dryRun) {
      await progress?.update("Writing up the verdict…", 0.9);
      const comments = review.comments.map((c) => ({ ...c, body: renderComment(c) }));
      const commitUrl = pr.platform === "github" && pr.url ? `${pr.url}/commits/${pr.headSha}` : undefined;
      const posted = await vcs.postReview(pr, renderSummary(review, { command: opts.command, sha: pr.headSha, commitUrl }), comments);
      reviewUrl = posted?.url;
      review.reviewUrl = reviewUrl;
      log.info("Review posted", { inlineComments: comments.length, url: reviewUrl });
    }
    await progress?.finish({ review, reviewUrl });
    return review;
  } catch (error) {
    await progress?.finish({ error });
    throw error;
  }
}
