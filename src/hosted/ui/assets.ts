/**
 * Stylesheet and script for the hosted pages, served from /assets/* (so the CSP can stay at 'self').
 * The script only adds polish: pages work fully without it.
 */
import { createHash } from "node:crypto";

export const CSS = String.raw`
:root{
  --bg:#050505;--bg2:#0a0a0b;--panel:#0e0e10;--panel2:#131316;--line:#1e1e22;--line2:#2a2a30;
  --text:#f4f4f5;--soft:#c9c9cf;--muted:#85858f;--dim:#55555d;
  --red:#ff2b3d;--red2:#e0102a;--redglow:rgba(255,43,61,.35);--redbg:rgba(255,43,61,.08);
  --ok:#3ddc84;--warn:#f5b301;
  --r:14px;--mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;
}
*{box-sizing:border-box}html,body{margin:0}
html{color-scheme:dark}
body{background:var(--bg);color:var(--text);font:15px/1.55 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;min-height:100vh;position:relative;overflow-x:hidden}
body::before{content:"";position:fixed;inset:0;pointer-events:none;z-index:0;
  background-image:linear-gradient(rgba(255,255,255,.035) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.035) 1px,transparent 1px);
  background-size:56px 56px;mask-image:radial-gradient(ellipse 80% 60% at 50% 0%,#000 30%,transparent 75%)}
body::after{content:"";position:fixed;left:50%;top:-340px;width:1100px;height:620px;transform:translateX(-50%);pointer-events:none;z-index:0;
  background:radial-gradient(closest-side,rgba(255,43,61,.20),rgba(255,43,61,.06) 55%,transparent)}
a{color:var(--text);text-decoration:none}
::selection{background:var(--red);color:#fff}
.i{flex:none;vertical-align:-3px}
.wrap{position:relative;z-index:1;max-width:1080px;margin:0 auto;padding:0 24px 96px}

/* nav */
nav{display:flex;align-items:center;justify-content:space-between;height:72px;margin-bottom:24px;border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:12px}
.word{font-weight:700;letter-spacing:.32em;font-size:13px}
.navr{display:flex;align-items:center;gap:14px;color:var(--muted);font-size:14px}
.chip{display:flex;align-items:center;gap:8px;padding:5px 12px 5px 5px;border:1px solid var(--line);border-radius:99px;background:var(--panel)}
.chip img{width:24px;height:24px;border-radius:50%}
.chip .ph{width:24px;height:24px;border-radius:50%;background:var(--panel2);display:grid;place-items:center;font-size:11px;color:var(--soft)}
.navr form{margin:0}
.ghostlink{display:inline-flex;align-items:center;gap:6px;background:none;border:0;color:var(--muted);font:inherit;cursor:pointer;padding:6px 4px}
.ghostlink:hover{color:var(--text)}

/* type */
h1{font-size:clamp(40px,6.4vw,76px);line-height:1.02;letter-spacing:-.045em;margin:0 0 20px;font-weight:700}
h1 .r{color:var(--red);text-shadow:0 0 40px var(--redglow)}
h2{font-size:26px;letter-spacing:-.025em;margin:0 0 6px;font-weight:650}
h3{font-size:15px;margin:0 0 4px;font-weight:600;letter-spacing:-.01em}
.lead{color:var(--muted);font-size:18px;max-width:600px;line-height:1.6}
.eyebrow{font-family:var(--mono);font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
.muted{color:var(--muted)}.dim{color:var(--dim)}.mono{font-family:var(--mono)}
code{font-family:var(--mono);font-size:12.5px;background:var(--panel2);border:1px solid var(--line);border-radius:6px;padding:2px 6px;color:var(--soft)}

/* buttons */
.btn{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:9px;height:44px;padding:0 20px;border-radius:10px;border:1px solid transparent;
  font-family:inherit;font-size:14.5px;font-weight:600;line-height:1;letter-spacing:-.005em;cursor:pointer;transition:transform .12s ease,box-shadow .2s ease,background .2s ease,border-color .2s;white-space:nowrap}
.btn:active{transform:translateY(1px)}
.btn.primary{background:linear-gradient(180deg,#ff3b4c,var(--red2));color:#fff;box-shadow:0 0 0 1px rgba(255,43,61,.5),0 10px 30px -8px var(--redglow),inset 0 1px 0 rgba(255,255,255,.18)}
.btn.primary:hover{box-shadow:0 0 0 1px rgba(255,43,61,.7),0 14px 40px -8px rgba(255,43,61,.55),inset 0 1px 0 rgba(255,255,255,.2)}
.btn.ghost{background:rgba(255,255,255,.02);border-color:var(--line2);color:var(--text)}
.btn.ghost:hover{border-color:#3a3a42;background:rgba(255,255,255,.04)}
.btn.danger{background:transparent;border-color:rgba(255,43,61,.35);color:#ff6b77}
.btn.danger:hover{background:var(--redbg)}
.btn.sm{height:36px;padding:0 14px;font-size:13.5px}
.btn[disabled]{cursor:progress;opacity:.92}
.btn .spin{display:none}
.btn.loading .spin{display:inline-block}
.btn.loading .lbl-idle{display:none}
.btn .lbl-busy{display:none}.btn.loading .lbl-busy{display:inline}

/* spinner + loaders */
.spin{width:16px;height:16px;border-radius:50%;border:2px solid rgba(255,255,255,.25);border-top-color:#fff;animation:rot .7s linear infinite}
@keyframes rot{to{transform:rotate(360deg)}}
.pulse{position:relative;display:inline-block;width:8px;height:8px;border-radius:50%;background:currentColor}
.pulse::after{content:"";position:absolute;inset:-4px;border-radius:50%;border:1.5px solid currentColor;opacity:0;animation:ping 1.8s cubic-bezier(0,0,.2,1) infinite}
@keyframes ping{0%{transform:scale(.6);opacity:.9}100%{transform:scale(1.8);opacity:0}}
.bar{position:relative;height:6px;border-radius:99px;background:var(--panel2);overflow:hidden;border:1px solid var(--line)}
.bar>i{position:absolute;inset:0 auto 0 0;width:62%;border-radius:99px;background:linear-gradient(90deg,var(--red2),var(--red));box-shadow:0 0 18px var(--redglow);animation:grow 3.6s ease-in-out infinite}
.bar>i::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(255,255,255,.45),transparent);transform:translateX(-100%);animation:shine 1.6s ease-in-out infinite}
@keyframes grow{0%{width:8%}60%{width:78%}100%{width:96%}}
@keyframes shine{to{transform:translateX(100%)}}
.shimmer{background:linear-gradient(90deg,var(--panel2) 0%,#1d1d22 50%,var(--panel2) 100%);background-size:200% 100%;animation:sh 1.4s linear infinite;border-radius:6px}
@keyframes sh{to{background-position:-200% 0}}

/* hero */
.hero{display:grid;grid-template-columns:1.05fr .95fr;gap:56px;align-items:center;padding:56px 0 40px}
@media(max-width:900px){.hero{grid-template-columns:1fr;gap:40px;padding-top:32px}}
.badge{display:inline-flex;align-items:center;gap:10px;padding:6px 14px 6px 10px;border:1px solid rgba(255,43,61,.3);background:var(--redbg);border-radius:99px;color:#ff8892;font-size:13px;font-weight:500;margin-bottom:26px}
.badge .pulse{color:var(--red)}
.ctas{display:flex;gap:12px;flex-wrap:wrap;margin-top:32px}
.trust{display:flex;gap:22px;flex-wrap:wrap;margin-top:28px;color:var(--dim);font-size:13px}
.trust span{display:inline-flex;align-items:center;gap:7px}

/* window mock */
.win{border:1px solid var(--line2);border-radius:16px;background:linear-gradient(180deg,#101013,#0b0b0d);box-shadow:0 40px 120px -30px rgba(255,43,61,.25),0 0 0 1px rgba(255,255,255,.02) inset;overflow:hidden}
.winbar{display:flex;align-items:center;gap:8px;height:42px;padding:0 16px;border-bottom:1px solid var(--line);color:var(--dim);font-size:12.5px;font-family:var(--mono)}
.dots{display:flex;gap:6px;margin-right:8px}.dots i{width:10px;height:10px;border-radius:50%;background:#26262b}
.winbody{padding:22px}
.statrow{display:flex;align-items:center;justify-content:space-between;padding:12px 0;border-bottom:1px dashed var(--line);font-size:14px}
.statrow:last-child{border-bottom:0}
.statrow .k{display:flex;align-items:center;gap:10px;color:var(--muted)}
.sev{display:flex;gap:6px}
.sev b{display:inline-flex;align-items:center;gap:5px;font:500 12px var(--mono);padding:3px 8px;border-radius:6px;background:var(--panel2);border:1px solid var(--line)}
.sev b::before{content:"";width:7px;height:7px;border-radius:2px;background:var(--c)}
.wintitle{display:flex;align-items:center;gap:10px;font-weight:600;margin-bottom:6px}
.wintitle .spin{border-color:rgba(255,43,61,.25);border-top-color:var(--red)}

/* sections */
.section{margin-top:96px}
.grid4{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-top:28px}
.grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-top:28px}
@media(max-width:900px){.grid4,.grid3{grid-template-columns:1fr 1fr}}
@media(max-width:560px){.grid4,.grid3{grid-template-columns:1fr}}
.card{position:relative;background:linear-gradient(180deg,var(--panel),var(--bg2));border:1px solid var(--line);border-radius:var(--r);padding:22px}
.card.hover{transition:border-color .2s,transform .2s}
.card.hover:hover{border-color:var(--line2);transform:translateY(-2px)}
.ic{display:grid;place-items:center;width:38px;height:38px;border-radius:10px;border:1px solid rgba(255,43,61,.3);background:var(--redbg);color:var(--red);margin-bottom:16px}
.card p{margin:0;color:var(--muted);font-size:14px}
.step .n{font:600 13px var(--mono);color:var(--red);letter-spacing:.08em}
.step h3{margin-top:10px}

/* app pages */
.pagehead{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;flex-wrap:wrap;margin:24px 0 28px}
.pagehead h1{font-size:36px;margin:6px 0 4px;letter-spacing:-.035em}
.crumb{display:inline-flex;align-items:center;gap:6px;color:var(--muted);font-size:14px}
.crumb:hover{color:var(--text)}
.list{display:flex;flex-direction:column;gap:12px}
.inst{display:grid;grid-template-columns:auto 1fr auto auto;gap:20px;align-items:center;padding:18px 20px}
@media(max-width:760px){.inst{grid-template-columns:auto 1fr}.inst .mini,.inst .btn{grid-column:1/-1}}
.avatar{display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:var(--panel2);border:1px solid var(--line2);color:var(--soft);font-weight:700}
.title{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.tag{font:500 11px var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted);border:1px solid var(--line2);padding:2px 7px;border-radius:5px}
.status{display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:500}
.status.ok{color:var(--ok)}.status.warn{color:var(--warn)}.status.bad{color:var(--red)}
.meta{display:flex;align-items:center;gap:10px;flex-wrap:wrap;color:var(--muted);font-size:13.5px;margin-top:4px}
.meta .sep{width:3px;height:3px;border-radius:50%;background:var(--dim)}
.mini{display:flex;gap:22px}
.mini div{display:flex;flex-direction:column;align-items:flex-end}
.mini b{font:600 15px var(--mono)}.mini span{font-size:12px;color:var(--dim)}

.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:20px}
@media(max-width:760px){.tiles{grid-template-columns:1fr 1fr}}
.tile{padding:18px 20px}
.tile .k{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:13px}
.tile .v{font:600 28px/1.2 var(--mono);letter-spacing:-.03em;margin-top:8px}
.tile .v small{font-size:14px;color:var(--muted);font-weight:500;margin-left:2px}

.two{display:grid;grid-template-columns:1.25fr 1fr;gap:16px;align-items:start}
@media(max-width:900px){.two{grid-template-columns:1fr}}
.cardhead{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:6px}
.cardhead h2{font-size:17px;margin:0;display:flex;align-items:center;gap:10px}
.cardhead h2 .i{color:var(--red)}

label{display:block;font-size:13px;font-weight:600;color:var(--soft);margin:20px 0 8px}
.field{position:relative}
.field>.i{position:absolute;left:13px;top:50%;transform:translateY(-50%);color:var(--dim);pointer-events:none}
input,select,textarea{width:100%;background:var(--bg2);color:var(--text);border:1px solid var(--line2);border-radius:10px;padding:12px 14px;font:inherit;font-size:14.5px;transition:border-color .15s,box-shadow .15s}
.field>input,.field>select{padding-left:40px}
input::placeholder,textarea::placeholder{color:var(--dim)}
input:focus,select:focus,textarea:focus{outline:none;border-color:rgba(255,43,61,.7);box-shadow:0 0 0 4px rgba(255,43,61,.12)}
select{appearance:none;-webkit-appearance:none;padding-right:40px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8'%3E%3Cpath d='M1 1l5 5 5-5' fill='none' stroke='%2385858f' stroke-width='1.8'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 15px center}
textarea{min-height:120px;resize:vertical;font-family:var(--mono);font-size:13px;line-height:1.6}
.hint{color:var(--dim);font-size:12.5px;margin-top:8px}
.hint a{color:var(--muted);text-decoration:underline;text-decoration-color:var(--line2);text-underline-offset:3px}
.hint a:hover{color:var(--text)}
.formfoot{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-top:26px;padding-top:20px;border-top:1px solid var(--line)}

.working{display:none;margin-top:16px;padding:14px 16px;border:1px solid rgba(255,43,61,.25);background:var(--redbg);border-radius:12px}
.working.on{display:block}
.working .top{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13.5px;margin-bottom:10px}
.working .top span{display:flex;align-items:center;gap:10px;color:#ffb3ba}
.working .spin{border-color:rgba(255,43,61,.25);border-top-color:var(--red)}
.working .t{font:600 13px var(--mono);color:var(--text)}
.working p{margin:10px 0 0;font-size:12.5px;color:var(--muted)}

.toast{display:flex;gap:12px;align-items:flex-start;padding:14px 16px;border-radius:12px;margin:0 0 20px;border:1px solid;font-size:14px;animation:in .35s ease}
.toast.ok{background:rgba(61,220,132,.06);border-color:rgba(61,220,132,.25);color:#a5f0c5}
.toast.err{background:var(--redbg);border-color:rgba(255,43,61,.35);color:#ffb3ba}
@keyframes in{from{opacity:0;transform:translateY(-6px)}}

.feed{list-style:none;margin:0;padding:0}
.feed li{display:grid;grid-template-columns:auto 1fr auto;gap:12px;align-items:center;padding:12px 0;border-bottom:1px solid var(--line)}
.feed li:last-child{border-bottom:0}
.feed .dot{width:28px;height:28px;border-radius:8px;display:grid;place-items:center;border:1px solid var(--line2);background:var(--panel2)}
.feed .dot.ok{color:var(--ok)}.feed .dot.bad{color:var(--red);border-color:rgba(255,43,61,.35)}.feed .dot.warn{color:var(--warn)}
.feed .what{font-size:14px;min-width:0}
.feed .what a:hover{color:var(--red)}
.feed .sub{display:flex;gap:8px;align-items:center;color:var(--dim);font:12px var(--mono);margin-top:2px;flex-wrap:wrap}
.feed .when{text-align:right;font:12px var(--mono);color:var(--muted);white-space:nowrap}
.empty{padding:28px 8px;text-align:center;color:var(--muted);font-size:14px}
.empty .i{color:var(--dim);margin-bottom:10px}
.danger{margin-top:16px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;border-color:rgba(255,43,61,.18)}
.danger p{margin:2px 0 0}

footer{position:relative;z-index:1;border-top:1px solid var(--line);margin-top:96px;padding:28px 0;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;color:var(--dim);font-size:13px}
footer a{color:var(--muted)}footer a:hover{color:var(--text)}
.prose{max-width:720px}.prose li{margin:10px 0;color:var(--soft)}
`;

export const JS = String.raw`
(() => {
  // Live relative times: <time datetime="ISO" data-rel>
  const rel = (iso) => {
    const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (isNaN(s)) return "";
    if (s < 45) return "just now";
    const m = Math.round(s / 60); if (m < 60) return m + "m ago";
    const h = Math.round(m / 60); if (h < 24) return h + "h ago";
    const d = Math.round(h / 24); if (d < 30) return d + "d ago";
    return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  };
  const tick = () => document.querySelectorAll("time[data-rel]").forEach((t) => {
    t.textContent = rel(t.getAttribute("datetime"));
    t.title = new Date(t.getAttribute("datetime")).toLocaleString();
  });
  tick(); setInterval(tick, 30000);

  // "Save & test": spinner, elapsed timer, and a hint once it takes a while.
  document.querySelectorAll("form[data-busy]").forEach((form) => {
    form.addEventListener("submit", () => {
      const btn = form.querySelector("button[type=submit]");
      const box = document.getElementById(form.getAttribute("data-busy"));
      if (btn) { btn.classList.add("loading"); btn.setAttribute("disabled", ""); }
      if (!box) return;
      box.classList.add("on");
      const t = box.querySelector(".t"), hint = box.querySelector("p"), start = Date.now();
      const fmt = (s) => Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
      setInterval(() => {
        const s = Math.floor((Date.now() - start) / 1000);
        if (t) t.textContent = fmt(s);
        if (hint && s === 12) hint.textContent = "Still waiting on the model. Reasoning models think before answering, even for a one-word test.";
        if (hint && s === 45) hint.textContent = "Almost there. Ronin waits up to 90 seconds; a slow model is saved with a note, a wrong key is refused.";
      }, 250);
    });
  });
})();
`;

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 10);
export const ASSET_VERSION = hash(CSS + JS);
