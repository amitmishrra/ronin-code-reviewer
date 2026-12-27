/** Server-rendered pages for the hosted app. Styles and the (optional) script live in ui/assets.ts. */
import { formatDuration } from "../core/format.js";
import type { ManagedInstallation, SessionUser } from "./github-oauth.js";
import type { ProviderInfo } from "./models.js";
import type { InstallationSettings, InstallationStats, ReviewEvent } from "./store.js";
import { ASSET_VERSION } from "./ui/assets.js";
import { icon, logo } from "./ui/icons.js";

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** "3m ago", rendered on the server and kept fresh by the page script. */
export function relTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const s = Math.round((now - Date.parse(iso)) / 1000);
  let text: string;
  if (Number.isNaN(s)) text = "";
  else if (s < 45) text = "just now";
  else if (s < 3600) text = `${Math.round(s / 60)}m ago`;
  else if (s < 86_400) text = `${Math.round(s / 3600)}h ago`;
  else if (s < 30 * 86_400) text = `${Math.round(s / 86_400)}d ago`;
  else text = iso.slice(0, 10);
  return `<time datetime="${esc(iso)}" data-rel title="${esc(iso)}">${text}</time>`;
}

const initials = (s: string) => esc(s.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?");

export interface Layout {
  title: string;
  user?: SessionUser;
  csrf?: string;
  body: string;
}

export function layout({ title, user, csrf, body }: Layout): string {
  const right = user
    ? `<a class="ghostlink" href="/setup">Dashboard</a>
       <span class="chip">${user.avatar ? `<img src="${esc(user.avatar)}&s=48" alt="">` : `<span class="ph">${initials(user.login)}</span>`}<span>${esc(user.login)}</span></span>
       <form method="post" action="/auth/logout"><input type="hidden" name="csrf" value="${esc(csrf)}"><button class="ghostlink" title="Sign out">${icon("logout", 16)}</button></form>`
    : `<a class="btn ghost sm" href="/setup">${icon("github", 16)} Sign in</a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark"><title>${esc(title)} · Ronin</title>
<link rel="stylesheet" href="/assets/ronin.css?v=${ASSET_VERSION}"><script src="/assets/ronin.js?v=${ASSET_VERSION}" defer></script></head>
<body><div class="wrap">
<nav><a class="brand" href="/">${logo(30)}<span class="word">RONIN</span></a><div class="navr">${right}</div></nav>
${body}
<footer><span>${logo(16)} &nbsp;Ronin, AI code review with your own model</span><span><a href="/privacy">Privacy</a></span></footer>
</div></body></html>`;
}

// ---------------------------------------------------------------------------------------------
// Landing
// ---------------------------------------------------------------------------------------------

export function landingPage(installUrl: string, user?: SessionUser, csrf?: string): string {
  const features: Array<[string, string, string]> = [
    ["cpu", "Your model, your key", "Claude, GPT, Gemini, OpenRouter and more. You choose the model and pay your provider directly."],
    ["activity", "Live status card", "One card on the PR tracks progress in real time, then links to the full review."],
    ["zap", "Every push, or on demand", "New commits are reviewed automatically. Comment /ronin to run it again."],
    ["shield", "Sealed by default", "Keys are encrypted with AES-256-GCM before storage and never shown again."],
  ];
  return layout({
    title: "AI code review with your own model",
    user,
    csrf,
    body: `
<section class="hero">
  <div>
    <span class="badge"><span class="pulse"></span>Bring your own model</span>
    <h1>Code review,<br><span class="r">unsheathed.</span></h1>
    <p class="lead">Ronin reviews every pull request and every new commit, then posts a sharp, severity-ranked review right in the PR, powered by the AI model and key you choose.</p>
    <div class="ctas">
      <a class="btn primary" href="${esc(installUrl)}">${icon("github", 17)} Install on GitHub</a>
      <a class="btn ghost" href="/setup">Configure your model ${icon("arrowRight", 16)}</a>
    </div>
    <div class="trust"><span>${icon("lock", 14)} Keys encrypted at rest</span><span>${icon("shield", 14)} Org admins only</span><span>${icon("x", 14)} No code stored</span></div>
  </div>
  <div class="win" aria-hidden="true">
    <div class="winbar"><span class="dots"><i></i><i></i><i></i></span>acme/api · pull request #482</div>
    <div class="winbody">
      <div class="wintitle"><span class="spin"></span>Ronin is reviewing <code>a1b2c3d</code></div>
      <div class="muted" style="font-size:13px;margin-bottom:16px">Reviewing 12 files · part 2 of 3</div>
      <div class="bar"><i></i></div>
      <div style="margin-top:18px">
        <div class="statrow"><span class="k">${icon("clock", 16)} Elapsed</span><span class="mono">0:38</span></div>
        <div class="statrow"><span class="k">${icon("cpu", 16)} Model</span><span class="mono">claude-sonnet-5-5</span></div>
        <div class="statrow"><span class="k">${icon("alert", 16)} Findings so far</span><span class="sev"><b style="--c:#ff2b3d">1</b><b style="--c:#ff8a3d">2</b><b style="--c:#f5b301">4</b></span></div>
      </div>
    </div>
  </div>
</section>

<section class="section">
  <span class="eyebrow">Why Ronin</span>
  <h2 style="margin-top:10px">Built to be quiet until it matters.</h2>
  <div class="grid4">${features.map(([i, t, d]) => `<div class="card hover"><div class="ic">${icon(i, 18)}</div><h3>${t}</h3><p>${d}</p></div>`).join("")}</div>
</section>

<section class="section">
  <span class="eyebrow">How it works</span>
  <h2 style="margin-top:10px">Three steps. About two minutes.</h2>
  <div class="grid3">
    <div class="card step"><span class="n">01</span><h3>Install</h3><p>Add Ronin to the repositories you choose on GitHub.</p></div>
    <div class="card step"><span class="n">02</span><h3>Bring your model</h3><p>Sign in, pick a provider and model, paste your key. Ronin tests it before saving.</p></div>
    <div class="card step"><span class="n">03</span><h3>Open a pull request</h3><p>Ronin reviews it, and every push after that. Comment <code>/ronin</code> any time.</p></div>
  </div>
</section>`,
  });
}

export function privacyPage(user?: SessionUser, csrf?: string): string {
  return layout({
    title: "Privacy",
    user,
    csrf,
    body: `<div class="pagehead"><div><span class="eyebrow">Legal</span><h1>Privacy</h1></div></div>
<div class="card prose"><ul>
<li>Ronin reads a pull request's diff only to review it, sends it to <b>the model provider you chose</b> with <b>your</b> key, and posts the result. Code is not stored.</li>
<li>Your API key is encrypted (AES-256-GCM) before it is saved and is never shown again, only its last four characters.</li>
<li>Ronin keeps a short review history (repository, PR number, commit, duration, number of findings) for your dashboard. It expires after 90 days.</li>
<li>Only the account owner, or an organization admin, can view or change an installation's settings.</li>
<li>Uninstalling Ronin deletes the installation's settings, key and history.</li>
</ul></div>`,
  });
}

// ---------------------------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------------------------

export interface InstallationRow {
  inst: ManagedInstallation;
  settings?: InstallationSettings;
  stats?: InstallationStats;
}

export function setupListPage(user: SessionUser, csrf: string, rows: InstallationRow[], installUrl: string): string {
  const items = rows.length
    ? rows
        .map(({ inst, settings, stats }) => {
          const status = settings
            ? `<span class="status ok"><span class="pulse"></span>Active</span>`
            : `<span class="status warn"><span class="pulse"></span>Needs a model</span>`;
          const meta = settings
            ? `<div class="meta">${icon("cpu", 14)}<span>${esc(settings.provider)}</span><span class="sep"></span><code>${esc(settings.model)}</code><span class="sep"></span>${icon("key", 14)}<span class="mono">••••${esc(settings.apiKeyHint)}</span></div>`
            : `<div class="meta">Reviews are paused until a model and key are set.</div>`;
          const mini = stats
            ? `<div class="mini"><div><b>${stats.reviews}</b><span>reviews · 30d</span></div><div><b>${stats.avgDurationMs != null ? formatDuration(stats.avgDurationMs) : "–"}</b><span>avg time</span></div><div><b>${stats.lastReviewAt ? relTime(stats.lastReviewAt) : "–"}</b><span>last review</span></div></div>`
            : `<div class="mini"></div>`;
          return `<div class="card inst hover">
            <div class="avatar">${inst.type === "Organization" ? icon("building", 20) : initials(inst.account)}</div>
            <div><div class="title"><h3 style="margin:0">${esc(inst.account)}</h3><span class="tag">${inst.type === "Organization" ? "Org" : "Personal"}</span>${status}</div>${meta}</div>
            ${mini}
            <a class="btn ${settings ? "ghost" : "primary"} sm" href="/setup/${inst.id}">${settings ? "Manage" : "Set up"} ${icon("arrowRight", 15)}</a></div>`;
        })
        .join("")
    : `<div class="card empty"><div>${icon("pr", 28)}</div><h3>No installations to manage yet</h3>
       <p class="muted">Install Ronin on your account, or on an organization you administer.</p>
       <div style="margin-top:18px"><a class="btn primary" href="${esc(installUrl)}">${icon("github", 16)} Install on GitHub</a></div></div>`;
  return layout({
    title: "Dashboard",
    user,
    csrf,
    body: `<div class="pagehead"><div><span class="eyebrow">Dashboard</span><h1>Installations</h1><div class="muted">Choose the model and key Ronin uses for each account.</div></div>
<a class="btn ghost sm" href="${esc(installUrl)}">${icon("plus", 15)} Add account</a></div>
<div class="list">${items}</div>
<p class="dim" style="margin-top:18px;font-size:13px">Organization settings can be changed by org admins only.</p>`,
  });
}

// ---------------------------------------------------------------------------------------------
// Installation page
// ---------------------------------------------------------------------------------------------

export interface FormState {
  provider?: string;
  model?: string;
  instructions?: string;
  flash?: { kind: "ok" | "err"; text: string };
}

function activity(events: ReviewEvent[]): string {
  if (!events.length) {
    return `<div class="empty"><div>${icon("activity", 26)}</div>No reviews yet. Open a pull request or comment <code>/ronin</code> on one.</div>`;
  }
  return `<ul class="feed">${events
    .map((e) => {
      const [cls, ic, word] =
        e.outcome === "completed" ? ["ok", "check", e.comments ? `${e.comments} finding${e.comments === 1 ? "" : "s"}` : "clean"] : e.outcome === "failed" ? ["bad", "x", "failed"] : ["warn", "alert", "needed setup"];
      const name = `${esc(e.repo)}<span class="dim">#${e.number}</span>`;
      const link = e.reviewUrl ? `<a href="${esc(e.reviewUrl)}" target="_blank" rel="noopener">${name}</a>` : name;
      return `<li><span class="dot ${cls}">${icon(ic, 15)}</span>
        <div class="what">${link}<div class="sub">${e.sha ? `<span>${esc(e.sha.slice(0, 7))}</span>·` : ""}<span>${word}</span>${e.critical ? `·<span style="color:var(--red)">${e.critical} critical</span>` : ""}</div></div>
        <div class="when">${e.outcome === "needs_setup" ? "" : `<div>${formatDuration(e.durationMs)}</div>`}<div class="dim">${relTime(e.at)}</div></div></li>`;
    })
    .join("")}</ul>`;
}

export function setupFormPage(
  user: SessionUser,
  csrf: string,
  inst: ManagedInstallation,
  providers: ProviderInfo[],
  settings: InstallationSettings | undefined,
  state: FormState = {},
  extra: { stats?: InstallationStats; events?: ReviewEvent[] } = {},
): string {
  const provider = state.provider ?? settings?.provider ?? providers[0]?.id;
  const model = state.model ?? settings?.model ?? "";
  const instructions = state.instructions ?? settings?.instructions ?? "";
  const providerInfo = providers.find((p) => p.id === provider);
  const suggestions = providers.flatMap((p) => p.models);
  const st = extra.stats;
  const events = (extra.events ?? []).slice(0, 15);
  const flash = state.flash ? `<div class="toast ${state.flash.kind}">${icon(state.flash.kind === "ok" ? "check" : "alert", 18)}<div>${esc(state.flash.text)}</div></div>` : "";
  const keyLinks = providers.map((p) => `<a href="${esc(p.keyUrl)}" target="_blank" rel="noopener">${esc(p.label.split(" ")[0])}</a>`).join(" · ");
  const status = settings
    ? `<span class="status ok"><span class="pulse"></span>Active</span>`
    : `<span class="status warn"><span class="pulse"></span>Needs a model</span>`;

  return layout({
    title: inst.account,
    user,
    csrf,
    body: `<a class="crumb" href="/setup">${icon("arrowLeft", 15)} Installations</a>
<div class="pagehead"><div><div class="title"><h1>${esc(inst.account)}</h1><span class="tag">${inst.type === "Organization" ? "Org" : "Personal"}</span>${status}</div>
<div class="muted">${settings ? `Last changed by <b>@${esc(settings.updatedBy)}</b> ${relTime(settings.updatedAt)}` : "Pick a model and paste your key to start reviewing."}</div></div></div>
${flash}
<div class="tiles">
  <div class="card tile"><div class="k">${icon("pr", 15)} Reviews · 30d</div><div class="v">${st?.reviews ?? 0}</div></div>
  <div class="card tile"><div class="k">${icon("clock", 15)} Avg review time</div><div class="v">${st?.avgDurationMs != null ? formatDuration(st.avgDurationMs) : "–"}</div></div>
  <div class="card tile"><div class="k">${icon("alert", 15)} Findings · 30d</div><div class="v">${st?.issues ?? 0}</div></div>
  <div class="card tile"><div class="k">${icon("activity", 15)} Last review</div><div class="v" style="font-size:20px;padding-top:6px">${st?.lastReviewAt ? relTime(st.lastReviewAt) : "–"}</div></div>
</div>
<div class="two">
  <form class="card" method="post" action="/setup/${inst.id}" data-busy="working">
    <div class="cardhead"><h2>${icon("cpu", 18)} Model</h2>${settings ? `<span class="dim mono" style="font-size:12px">••••${esc(settings.apiKeyHint)}</span>` : ""}</div>
    <input type="hidden" name="csrf" value="${esc(csrf)}">
    <label for="provider">Provider</label>
    <div class="field">${icon("sparkles", 16)}<select id="provider" name="provider">${providers.map((p) => `<option value="${esc(p.id)}"${p.id === provider ? " selected" : ""}>${esc(p.label)}</option>`).join("")}</select></div>

    <label for="model">Model</label>
    <div class="field">${icon("terminal", 16)}<input id="model" name="model" required maxlength="120" list="models" value="${esc(model)}" placeholder="${esc(providerInfo?.models[0] ?? "model id from your provider")}" autocomplete="off" spellcheck="false"></div>
    <datalist id="models">${suggestions.map((m) => `<option value="${esc(m)}">`).join("")}</datalist>
    <div class="hint">The exact model id from your provider's docs.</div>

    <label for="api_key">API key</label>
    <div class="field">${icon("key", 16)}<input id="api_key" name="api_key" type="password" maxlength="500" autocomplete="off" spellcheck="false"
      placeholder="${settings ? `Saved ••••${esc(settings.apiKeyHint)}. Leave blank to keep it` : "Paste your API key"}"${settings ? "" : " required"}></div>
    <div class="hint">${icon("lock", 12)} Encrypted before it's stored, never shown again. Get one: ${keyLinks}</div>

    <label for="instructions">Team rules <span class="dim" style="font-weight:400">· optional</span></label>
    <textarea id="instructions" name="instructions" maxlength="4000" placeholder="- We use Postgres; flag raw SQL string building.&#10;- Public API changes need a CHANGELOG entry.">${esc(instructions)}</textarea>
    <div class="hint">Added to every review for ${esc(inst.account)}.</div>

    <div class="formfoot"><span class="dim" style="font-size:13px">Ronin makes one tiny test call before saving.</span>
      <button class="btn primary" type="submit"><span class="spin"></span><span class="lbl-idle">${icon("check", 16)} Save &amp; test</span><span class="lbl-busy">Testing…</span></button></div>
    <div class="working" id="working" role="status" aria-live="polite">
      <div class="top"><span><span class="spin"></span>Testing your key with ${esc(providerInfo?.label ?? "the provider")}</span><span class="t">0:00</span></div>
      <div class="bar"><i></i></div>
      <p>Sending a one-word request and waiting for the model's reply.</p>
    </div>
  </form>

  <div>
    <div class="card">
      <div class="cardhead"><h2>${icon("activity", 18)} Recent activity</h2>${events.length ? `<span class="dim" style="font-size:12px">last ${events.length}</span>` : ""}</div>
      ${activity(events)}
    </div>
    ${
      settings
        ? `<form class="card danger" method="post" action="/setup/${inst.id}/delete"><input type="hidden" name="csrf" value="${esc(csrf)}">
          <div><h3>Remove model &amp; key</h3><p class="muted" style="font-size:13px">Reviews pause until a new key is added.</p></div>
          <button class="btn danger sm" type="submit">${icon("trash", 15)} Remove</button></form>`
        : ""
    }
  </div>
</div>`,
  });
}

export function messagePage(title: string, text: string, user?: SessionUser, csrf?: string): string {
  return layout({
    title,
    user,
    csrf,
    body: `<div class="card" style="max-width:560px;margin:72px auto;text-align:center;padding:40px 32px">
<div class="ic" style="margin:0 auto 18px">${icon("alert", 18)}</div><h2>${esc(title)}</h2><p class="muted">${esc(text)}</p>
<div style="margin-top:22px;display:flex;gap:10px;justify-content:center"><a class="btn ghost sm" href="/">${icon("arrowLeft", 15)} Home</a><a class="btn primary sm" href="/setup">Dashboard</a></div></div>`,
  });
}
