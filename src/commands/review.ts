/** `review <url>`: review one PR now (CI or manual). With --dry-run, print the review instead of posting it. */
import type { Config } from "../config/index.js";
import { Reviewer, runReview } from "../core/review.js";
import { parsePrUrl } from "../core/urls.js";
import { buildLLM } from "../llm/index.js";
import { buildVCS } from "../vcs/index.js";

export async function reviewOnce(cfg: Config, url: string | undefined, dryRun: boolean): Promise<void> {
  if (!url) throw new Error("review needs a PR/MR URL");
  const ref = parsePrUrl(url);
  const reviewer = new Reviewer(buildLLM(cfg.llm), cfg.review);
  const review = await runReview(buildVCS(cfg, ref.platform), reviewer, ref.repo, ref.number, { dryRun, command: cfg.triggers.comment_command });
  if (!dryRun) return;
  // Dry-run output is the product here, so it goes to stdout as plain text, not through the logger.
  console.log(`\n=== Summary ===\n${review.summary}\n`);
  for (const c of review.comments) console.log(`--- ${c.path}:${c.line} [${c.severity}${c.category ? `/${c.category}` : ""}]\n${c.body}\n`);
  if (review.notes.length) console.log(`=== Other notes ===\n${review.notes.map((n) => `- ${n}`).join("\n")}`);
  console.log(`\n${review.comments.length} inline comment(s); ${review.filesReviewed.length} file(s) reviewed, ${review.filesSkipped.length} skipped. Nothing was posted (--dry-run).`);
}
