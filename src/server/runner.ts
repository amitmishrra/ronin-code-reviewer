/** Runs review jobs in the background with a concurrency limit, per-PR de-duplication and coalescing. */
import { performance } from "node:perf_hooks";
import type { Config } from "../config/index.js";
import { Reviewer, runReview } from "../core/review.js";
import type { Platform } from "../core/types.js";
import { log } from "../lib/logger.js";
import { buildLLM, type LLM } from "../llm/index.js";
import { buildVCS, type VCSClient } from "../vcs/index.js";
import { renderStatus } from "../core/format.js";
import type { HostedApp } from "../hosted/routes.js";
import type { ReviewEvent } from "../hosted/store.js";
import type { Job } from "./webhooks.js";

export interface RunnerStats {
  active: number; // reviews running now
  waiting: number; // reviews waiting for a free slot
  completed: number;
  failed: number;
  skipped: number; // commit already reviewed
  needsSetup: number; // hosted mode: installation hasn't chosen a model yet
}

export class ReviewRunner {
  private defaultReviewer?: Reviewer;
  private active = 0;
  private waiting: Array<() => void> = [];
  private inflight = new Set<string>();
  private pending = new Map<string, Job>(); // a newer event arrived while this PR was being reviewed
  private lastSha = new Map<string, string>(); // in-memory; resets on restart
  private counts = { completed: 0, failed: 0, skipped: 0, needsSetup: 0 };
  private closing = false;
  private idle: Array<() => void> = [];

  constructor(
    private cfg: Config,
    private llm?: LLM,
    private vcsFactory: (p: Platform) => VCSClient = (p) => buildVCS(cfg, p),
    private hosted?: HostedApp,
  ) {}

  /** The server's own model from config. Not used for GitHub reviews in hosted mode. */
  get reviewer(): Reviewer {
    this.defaultReviewer ??= new Reviewer(this.llm ?? buildLLM(this.cfg.llm), this.cfg.review);
    return this.defaultReviewer;
  }

  /** False once shutdown has started; the server then answers 503 so the platform retries elsewhere/later. */
  get accepting(): boolean {
    return !this.closing;
  }

  stats(): RunnerStats {
    return { active: this.active, waiting: this.waiting.length, ...this.counts };
  }

  /** Queue a job. Resolves when it (and any job coalesced into it) has finished. */
  async submit(job: Job): Promise<void> {
    const key = `${job.platform}:${job.repo}#${job.number}`;
    const jlog = log.child({ pr: key, delivery: job.delivery });
    if (this.closing) {
      jlog.warn("Shutting down; review not started", { reason: job.reason });
      return;
    }
    if (this.inflight.has(key)) {
      const prev = this.pending.get(key);
      this.pending.set(key, prev?.force ? prev : job);
      jlog.info("Review already running; will re-check when it finishes", { reason: job.reason });
      return;
    }
    this.inflight.add(key);
    try {
      let next: Job | undefined = job;
      while (next && !this.closing) {
        await this.runOne(key, next);
        next = this.pending.get(key);
        this.pending.delete(key);
      }
    } finally {
      this.inflight.delete(key);
      if (!this.inflight.size) this.idle.splice(0).forEach((r) => r());
    }
  }

  private async runOne(key: string, job: Job) {
    const jlog = log.child({ pr: key, delivery: job.delivery, reason: job.reason });
    await this.acquire();
    const started = performance.now();
    const ms = () => Math.round(performance.now() - started);
    let sha = "";
    let model: string | undefined;
    const history = (e: Omit<ReviewEvent, "installationId" | "repo" | "number" | "sha" | "at" | "durationMs" | "model">) => {
      if (!this.hosted || !job.installation) return Promise.resolve();
      return this.hosted.recordReview(
        { installationId: job.installation, repo: job.repo, number: job.number, sha, model, durationMs: ms(), at: new Date().toISOString(), ...e },
        jlog,
      );
    };
    try {
      const vcs = this.vcsFactory(job.platform);
      const pr = await vcs.getPullRequest(job.repo, job.number);
      sha = pr.headSha ?? "";
      if (!job.force && pr.headSha && this.lastSha.get(key) === pr.headSha) {
        this.counts.skipped++;
        jlog.info("Commit already reviewed; skipping", { sha: sha.slice(0, 8) });
        return;
      }
      let reviewer: Reviewer;
      if (this.hosted && job.platform === "github") {
        if (!job.installation) throw new Error("hosted mode: webhook had no installation id");
        const m = await this.hosted.modelFor(job.installation, jlog);
        if (!("llm" in m)) {
          this.counts.needsSetup++;
          jlog.info("Installation has no usable model yet; posted the setup card", { installation: job.installation, broken: "broken" in m });
          await vcs.postNotice?.(pr, renderStatus({ kind: "setup", setupUrl: m.setupUrl, command: this.cfg.triggers.comment_command, broken: "broken" in m }));
          await history({ outcome: "needs_setup", comments: 0, critical: 0, filesReviewed: 0 });
          return;
        }
        const instructions = [this.cfg.review.instructions, m.instructions].filter(Boolean).join("\n");
        reviewer = new Reviewer(m.llm, { ...this.cfg.review, instructions });
      } else {
        reviewer = this.reviewer;
      }
      model = reviewer.model;
      jlog.info("Review started", { sha: sha.slice(0, 8), url: pr.url || undefined, model, installation: job.installation });
      const review = await runReview(vcs, reviewer, job.repo, job.number, {
        pr,
        command: this.cfg.triggers.comment_command,
        log: jlog.child({ sha: sha.slice(0, 8) }),
        trigger: job.trigger,
      });
      this.lastSha.set(key, pr.headSha);
      this.counts.completed++;
      await history({
        outcome: "completed",
        comments: review.comments.length,
        critical: review.comments.filter((c) => c.severity === "critical").length,
        filesReviewed: review.filesReviewed.length,
        reviewUrl: review.reviewUrl,
      });
      jlog.info("Review completed", {
        sha: sha.slice(0, 8),
        durationMs: ms(),
        filesReviewed: review.filesReviewed.length,
        filesSkipped: review.filesSkipped.length,
        comments: review.comments.length,
        notes: review.notes.length,
      });
    } catch (e) {
      this.counts.failed++;
      jlog.error("Review failed", { durationMs: ms(), err: e instanceof Error ? e : new Error(String(e)) });
      await history({ outcome: "failed", comments: 0, critical: 0, filesReviewed: 0 });
    } finally {
      this.release();
    }
  }

  /** Stop taking jobs and wait for running ones. Resolves true if everything finished within the timeout. */
  async drain(timeoutMs: number): Promise<boolean> {
    this.closing = true;
    if (!this.inflight.size) return true;
    log.info("Waiting for running reviews to finish", { running: this.inflight.size, timeoutMs });
    let timer: NodeJS.Timeout | undefined;
    const done = await Promise.race([
      new Promise<boolean>((r) => this.idle.push(() => r(true))),
      new Promise<boolean>((r) => (timer = setTimeout(() => r(false), timeoutMs))),
    ]);
    clearTimeout(timer);
    return done;
  }

  private async acquire() {
    if (this.active < Math.max(1, this.cfg.server.max_concurrent_reviews)) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
  }

  private release() {
    this.active--;
    this.waiting.shift()?.();
  }
}
