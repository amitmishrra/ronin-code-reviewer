/**
 * Markdown for everything Ronin posts.
 *
 * Written for GitHub first (alerts, <details>, <sub>). GitLab renders all of it; Bitbucket shows the
 * HTML tags as text but stays readable.
 */
import { SEVERITIES, type Review, type ReviewComment, type Severity } from "./types.js";

export const BOT_NAME = "Ronin";
export const BOT_MARKER = "<!-- ronin-review -->";
export const STATUS_MARKER = "<!-- ronin-status -->";

export const ICON: Record<Severity, string> = { critical: "🔴", major: "🟠", minor: "🟡", nit: "⚪" };
const BY_RANK = [...SEVERITIES].reverse(); // critical → nit
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const shortSha = (sha: string) => sha.slice(0, 7);

function counts(review: Review): Record<Severity, number> {
  const c = { critical: 0, major: 0, minor: 0, nit: 0 };
  for (const x of review.comments) c[x.severity]++;
  return c;
}

/** One line like "🔴 1 · 🟠 2 · 🟡 0 · ⚪ 0". */
export function severityLine(review: Review): string {
  const c = counts(review);
  return BY_RANK.map((s) => `${ICON[s]} ${c[s]}`).join(" · ");
}

export function formatDuration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

function commitRef(sha: string, url?: string): string {
  return url ? `[\`${shortSha(sha)}\`](${url})` : `\`${shortSha(sha)}\``;
}

function footer(command?: string): string {
  return `<sub>⚔️ Reviewed by ${BOT_NAME}${command ? ` · comment <code>${command}</code> to run again` : ""}</sub>`;
}

// ---------------------------------------------------------------------------------------------
// Inline comments and the review summary
// ---------------------------------------------------------------------------------------------

export function renderComment(c: ReviewComment): string {
  return `**${ICON[c.severity]} ${cap(c.severity)}**${c.category ? ` · \`${c.category}\`` : ""}\n\n${c.body}`;
}

function verdict(review: Review): { alert: string; title: string; detail: string } {
  const c = counts(review);
  const total = review.comments.length;
  const parts = BY_RANK.filter((s) => c[s]).map((s) => `${c[s]} ${s}`);
  if (c.critical) return { alert: "CAUTION", title: "Blocking issues — hold the merge", detail: parts.join(", ") };
  if (c.major) return { alert: "WARNING", title: "Worth a second look before merging", detail: parts.join(", ") };
  if (total) return { alert: "TIP", title: "Looks good — a few small suggestions", detail: parts.join(", ") };
  return { alert: "TIP", title: "Clean cut — nothing to flag", detail: "No issues found on the changed lines." };
}

export interface SummaryOptions {
  command?: string; // comment command that re-runs a review
  sha?: string;
  commitUrl?: string;
}

export function renderSummary(review: Review, opts: SummaryOptions = {}): string {
  const v = verdict(review);
  const title = `## ⚔️ ${BOT_NAME} Review${opts.sha ? ` · ${commitRef(opts.sha, opts.commitUrl)}` : ""}`;
  const out = [title, "", `> [!${v.alert}]`, `> **${v.title}**`, `> ${v.detail}`, ""];

  out.push("### 📝 Summary", "", review.summary.trim() || "_No summary returned._", "");

  if (review.comments.length) {
    const c = counts(review);
    out.push(
      "### 🔎 Findings",
      "",
      `| ${BY_RANK.map((s) => `${ICON[s]} ${cap(s)}`).join(" | ")} |`,
      `|${BY_RANK.map(() => ":---:").join("|")}|`,
      `| ${BY_RANK.map((s) => (c[s] ? `**${c[s]}**` : "–")).join(" | ")} |`,
      "",
      "Details are in the inline comments below.",
      "",
    );
  }

  if (review.notes.length) {
    out.push(`<details>`, `<summary>📌 <b>Also noticed</b> (${review.notes.length})</summary>`, "", ...review.notes.map((n) => `- ${n}`), "", `</details>`, "");
  }

  const reviewed = review.filesReviewed;
  const skipped = review.filesSkipped;
  if (reviewed.length || skipped.length) {
    const label = `📂 <b>${plural(reviewed.length, "file")} reviewed</b>${skipped.length ? ` · ${skipped.length} skipped` : ""}`;
    const list = (files: string[]) => files.slice(0, 50).map((f) => `- \`${f}\``).concat(files.length > 50 ? [`- …and ${files.length - 50} more`] : []);
    out.push(`<details>`, `<summary>${label}</summary>`, "", ...list(reviewed));
    if (skipped.length) out.push("", "**Skipped** (filtered, binary or too large)", ...list(skipped));
    out.push("", `</details>`, "");
  }

  out.push("---", footer(opts.command), "", BOT_MARKER);
  return out.join("\n");
}

/** Add comments that the platform refused to place inline to the summary, so nothing is lost. */
export function appendUnposted(summary: string, failed: ReviewComment[]): string {
  if (!failed.length) return summary;
  const items = failed.map((c) => `- ${ICON[c.severity]} \`${c.path}:${c.line}\` ${c.body.replace(/\n+/g, " ")}`);
  const block = ["### 📍 Comments that couldn't be placed inline", "", ...items, ""].join("\n");
  const at = summary.lastIndexOf("\n---\n");
  if (at !== -1) return `${summary.slice(0, at)}\n${block}${summary.slice(at)}`;
  return summary.includes(BOT_MARKER) ? summary.replace(BOT_MARKER, `${block}\n${BOT_MARKER}`) : `${summary}\n\n${block}`;
}

// ---------------------------------------------------------------------------------------------
// The status card: one comment per PR, edited in place on every run (like a deploy-preview bot)
// ---------------------------------------------------------------------------------------------

export type StatusState =
  | { kind: "running"; sha: string; commitUrl?: string; step: string; fraction: number; elapsedMs?: number; model?: string; command?: string }
  | { kind: "done"; sha: string; commitUrl?: string; review: Review; reviewUrl?: string; durationMs: number; command?: string }
  | { kind: "error"; sha: string; commitUrl?: string; command?: string }
  | { kind: "setup"; setupUrl: string; command?: string; broken?: boolean };

export function progressBar(fraction: number, width = 12): string {
  const f = Math.max(0, Math.min(1, fraction));
  const filled = Math.round(f * width);
  return `\`${"█".repeat(filled)}${"░".repeat(width - filled)}\` ${Math.round(f * 100)}%`;
}

function card(heading: string, rows: Array<[string, string]>, note: string): string {
  return [
    `### ${heading}`,
    "",
    "| | |",
    "|:--|:--|",
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
    "",
    note,
    "",
    STATUS_MARKER,
  ].join("\n");
}

export function renderStatus(s: StatusState): string {
  if (s.kind === "setup") {
    return card(
      s.broken ? `🔧 ${BOT_NAME} needs its API key again` : `🔧 ${BOT_NAME} needs a model before it can review`,
      [
        ["🧠 **Bring your own model**", "Claude, GPT, Gemini, OpenRouter and more, with your own API key"],
        ["⚙️ **Set it up**", `[Choose a model & key →](${s.setupUrl})`],
        ["🔐 **Who can do this**", "The account owner, or an org admin"],
      ],
      `<sub>⚔️ Once it's set up, Ronin reviews new commits automatically${s.command ? `, or comment <code>${s.command}</code> to run it now` : ""}.</sub>`,
    );
  }
  const commit: [string, string] = ["🔨 **Latest commit**", commitRef(s.sha, s.commitUrl)];

  if (s.kind === "running") {
    return card(
      `⏳ ${BOT_NAME} is reviewing ${commitRef(s.sha)}…`,
      [
        commit,
        ["⚔️ **Stage**", s.step],
        ["📈 **Progress**", progressBar(s.fraction)],
        ...(s.elapsedMs !== undefined ? ([["⏱️ **Elapsed**", formatDuration(s.elapsedMs)]] as Array<[string, string]>) : []),
      ],
      `<sub>This card updates live. The full review lands on the PR when it's done.</sub>`,
    );
  }

  if (s.kind === "error") {
    return card(
      `❌ ${BOT_NAME} couldn't finish reviewing ${commitRef(s.sha)}`,
      [commit, ["🩹 **What now**", `Comment ${s.command ? `\`${s.command}\`` : "the review command"} to retry. If it keeps failing, check the server logs.`]],
      footer(s.command),
    );
  }

  const c = counts(s.review);
  const total = s.review.comments.length;
  const heading = c.critical
    ? `🛑 ${BOT_NAME} found blocking issues in ${commitRef(s.sha)}`
    : total
      ? `⚠️ ${BOT_NAME} found ${plural(total, "issue")} in ${commitRef(s.sha)}`
      : `✅ ${BOT_NAME} reviewed ${commitRef(s.sha)} — clean cut`;
  const rows: Array<[string, string]> = [commit];
  if (s.reviewUrl) rows.push(["🔍 **Review**", `[Read the full review →](${s.reviewUrl})`]);
  rows.push(
    ["🛡️ **Findings**", severityLine(s.review)],
    ["📁 **Files**", `${s.review.filesReviewed.length} reviewed${s.review.filesSkipped.length ? ` · ${s.review.filesSkipped.length} skipped` : ""}`],
    ["⏱️ **Took**", formatDuration(s.durationMs)],
  );
  return card(heading, rows, footer(s.command));
}
