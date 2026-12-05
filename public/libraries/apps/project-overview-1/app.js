/* public/libraries/apps/project-overview-1/app.js
 * Overview 1 (GP-503, round two GP-540): one of three competing designs of the project window's Overview tab.
 *
 * Where the project is, at a glance, and the one thing to do next. It sits beside the details tray (contact, address,
 * measurements), so nothing here repeats them. From top to bottom:
 *   - a journey (Lead, Sold, Scheduled, Work, Done) with the current step lit in the stage's colour;
 *   - one "next step" card: a sentence about where the job is and at most two buttons that open the owning app's own
 *     dialog or writer (book, schedule, camera, take payment, new document, start a scope);
 *   - a slim line only when someone is waiting (a customer's message, an overdue payment);
 *   - two to four tiles that matter at this stage, each a picture first (a ring, a date, a status dot) and one tap from
 *     its tab; what isn't relevant yet (money on a new lead, checklists before work) is not shown;
 *   - the latest photos, large;
 *   - the project agent: suggestions that follow the stage, sent to the window's Agent tray. While the tray is open the
 *     question box steps aside and only the suggestions stay.
 *
 * Data comes from each app's existing browser API (no routes of its own), and only the sources the stage shows are read.
 * The original Overview (project-map/app.js) and the report order's map (#rMap, Portal.modules.projectMap) are not
 * touched. A background refresh patches only what changed (docs/architecture/incremental-refresh.md); polling runs on
 * PlatformAttention.every, so an unseen window does nothing (frontend-performance.md). Layout follows the panel's own
 * width with container queries, so the docked agent tray or a phone needs no script.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  const POLL_MS = 90000;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clean = (value) => String(value ?? '').trim();
  const arr = (value) => Array.isArray(value) ? value : [];
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value)) ? value : {};
  const num = (value) => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
  const first = (...values) => { for (const value of values) { const text = clean(value); if (text) return text; } return ''; };

  // ------------------------------------------------------------------ styles
  // Every accent is the organization's brand colour (--primary, set on :root by the portal from its branding) or a tint
  // of it; stages differ by position and state, never by hue. Greys carry text and lines; green, amber and red appear
  // only as small status marks (paid, waiting, overdue).
  const CSS = `
.po1{container-type:inline-size;container-name:po1;box-sizing:border-box;height:100%;overflow:auto;background:#fff;color:#101828;font-size:14px;line-height:1.4;-webkit-overflow-scrolling:touch;overscroll-behavior-y:contain;display:flex;flex-direction:column;
  --c:var(--primary,#d93025);--c-text:var(--primary-readable,var(--primary-dark,var(--c)));
  --c-soft:color-mix(in srgb,var(--c) 13%,#fff);--c-tint:color-mix(in srgb,var(--c) 5%,#fff);--c-line:color-mix(in srgb,var(--c) 24%,#fff);--c-glow:color-mix(in srgb,var(--c) 22%,transparent)}
.po1[data-phase=lost]{--c:#667085;--c-text:#475467}
/* A project that is not going ahead has little to show: its card sits calmly in the middle rather than atop an empty panel. */
.po1[data-phase=lost][data-bare] .po1-inner{justify-content:center}
.po1 *,.po1 *::before,.po1 *::after{box-sizing:border-box}
.po1 button{font:inherit;color:inherit}
.po1 :is(button,select,a):focus-visible{outline:2px solid var(--c);outline-offset:2px}
.po1-inner{flex:1 0 auto;width:100%;max-width:1280px;margin:0 auto;padding:20px 22px 22px;display:flex;flex-direction:column;gap:16px}
.po1-hero{flex:0 0 auto;border-radius:20px;background:linear-gradient(160deg,var(--c-soft) 0%,var(--c-tint) 75%);border:1px solid var(--c-line);padding:18px 22px 22px;display:flex;flex-direction:column;gap:18px}
.po1-trail{display:flex;align-items:flex-start;list-style:none;margin:0;padding:0}
.po1-step{flex:1 1 0;display:flex;flex-direction:column;align-items:center;gap:6px;position:relative;min-width:0}
.po1-step::before{content:'';position:absolute;top:16px;right:50%;width:100%;height:3px;background:#e4e7ec;border-radius:2px;z-index:0}
.po1-step:first-child::before{display:none}
.po1-step[data-state=done]::before,.po1-step[data-state=now]::before{background:var(--c)}
.po1-dot{position:relative;z-index:1;width:28px;height:28px;margin-top:3px;border-radius:50%;background:#f2f4f7;border:2px solid #e4e7ec;display:flex;align-items:center;justify-content:center;font-size:11px;color:#98a2b3}
.po1-step[data-state=done] .po1-dot{background:var(--c);border-color:var(--c);color:#fff}
.po1-step[data-state=now] .po1-dot{width:36px;height:36px;margin-top:-1px;font-size:14px;background:var(--c);border-color:#fff;color:#fff;box-shadow:0 0 0 5px var(--c-glow),0 6px 14px -6px var(--c)}
.po1-step-label{font-size:12px;font-weight:600;color:#98a2b3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.po1-step[data-state=done] .po1-step-label{color:#475467}
.po1-step[data-state=now] .po1-step-label{color:var(--c-text);font-weight:700}
.po1-next{display:flex;align-items:center;gap:18px;min-width:0}
.po1-badge{flex:0 0 auto;width:64px;height:64px;border-radius:18px;background:var(--c);color:#fff;display:flex;align-items:center;justify-content:center;font-size:26px;box-shadow:0 8px 18px -8px var(--c)}
.po1-cal{flex:0 0 auto;width:64px;height:68px;border-radius:16px;background:#fff;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 8px 18px -10px rgba(16,24,40,.35);border:1px solid var(--c-line)}
.po1-cal small{display:block;background:var(--c);color:#fff;font-size:11px;font-weight:700;letter-spacing:.06em;text-align:center;padding:3px 0;text-transform:uppercase}
.po1-cal b{flex:1;display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:700;color:#101828;font-variant-numeric:tabular-nums}
.po1-next-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.po1-next-title{font-size:22px;font-weight:700;letter-spacing:-.01em;line-height:1.2;color:#101828}
.po1-next-sub{font-size:14px;color:#475467;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po1-next-acts{display:flex;align-items:center;gap:8px;flex:0 0 auto;flex-wrap:wrap;justify-content:flex-end}
.po1-btn{appearance:none;border:1px solid transparent;border-radius:12px;height:42px;padding:0 16px;font-size:14px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;white-space:nowrap;transition:transform .12s,background .15s,box-shadow .15s,border-color .15s}
.po1-btn:active{transform:scale(.97)}
.po1-btn:disabled{opacity:.55;cursor:default}
.po1-btn.primary{background:var(--c);color:#fff !important;box-shadow:0 6px 14px -8px var(--c)}
.po1-btn.primary:hover{filter:brightness(1.07)}
.po1-btn.ghost{background:#fff;border-color:var(--c-line);color:var(--c-text)}
.po1-btn.ghost:hover{border-color:var(--c);background:var(--c-tint)}
.po1-btn i{font-size:13px}
.po1-select{height:42px;min-width:0;max-width:220px;border:1px solid var(--c-line);border-radius:12px;padding:0 10px;background:#fff;font:inherit;font-size:14px;color:#101828}
.po1-select:focus-visible{outline:2px solid var(--c);outline-offset:1px}
.po1-alerts{display:flex;flex-direction:column;gap:8px}
.po1-alerts:empty{display:none}
.po1-alert{display:flex;align-items:center;gap:12px;padding:8px 8px 8px 12px;border-radius:14px;background:#fff;border:1px solid #eaecf0;min-width:0;box-shadow:0 1px 2px rgba(16,24,40,.04)}
.po1-alert>i{width:30px;height:30px;border-radius:50%;background:var(--c);color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;flex:0 0 auto}
.po1-alert[data-tone=bad]>i{background:#ef4444}
.po1-alert span{flex:1;min-width:0;font-weight:600;color:#101828;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po1-alert .po1-btn{height:34px;border-radius:10px;padding:0 12px;background:#fff;border-color:var(--c-line);color:var(--c-text)}
.po1-alert .po1-btn:hover{border-color:var(--c);background:var(--c-tint)}
.po1-mid{display:flex;flex-direction:column;gap:16px}
.po1-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}
.po1-tiles:empty{display:none}
.po1-tile{appearance:none;border:1px solid #eaecf0;background:#fff;border-radius:18px;padding:16px;text-align:left;cursor:pointer;display:flex;align-items:center;gap:14px;min-width:0;min-height:96px;transition:border-color .15s,box-shadow .15s,transform .12s}
.po1-tile:hover{border-color:var(--c-line);box-shadow:0 6px 16px -10px var(--c-glow)}
.po1-tile:active{transform:scale(.985)}
.po1-tile-viz{flex:0 0 auto;width:56px;height:56px;position:relative;display:flex;align-items:center;justify-content:center}
.po1-tile-viz>i{width:48px;height:48px;border-radius:15px;display:flex;align-items:center;justify-content:center;font-size:20px;background:var(--c-soft);color:var(--c-text)}
.po1-ring{position:absolute;inset:0;width:100%;height:100%;transform:rotate(-90deg)}
.po1-ring circle{fill:none;stroke-width:6}
.po1-ring .track{stroke:var(--c-soft)}
.po1-ring .fill{stroke:var(--c);stroke-linecap:round;transition:stroke-dashoffset .6s ease}
.po1-tile-viz>.po1-ring+i{width:auto;height:auto;background:none;font-size:15px}
.po1-tile-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.po1-tile-label{font-size:12px;font-weight:600;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po1-tile-head{font-size:19px;font-weight:700;color:#101828;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
.po1-tile-cap{font-size:12.5px;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:6px}
.po1-tile-cap::before{content:'';width:7px;height:7px;border-radius:50%;background:var(--dot,transparent);flex:0 0 auto;display:var(--dot-display,none)}
.po1-tile[data-dot]{--dot-display:block}
.po1-tile[data-dot=good]{--dot:#22c55e}
.po1-tile[data-dot=warn]{--dot:#f59e0b}
.po1-tile[data-dot=bad]{--dot:#ef4444}
.po1-tile[data-dot=idle]{--dot:#cbd5e1}
.po1-tile.skel{cursor:default}
.po1-tile.skel .po1-tile-viz>i{background:#f2f4f7;color:transparent}
.po1-tile.skel .po1-tile-head{width:60%;height:18px;border-radius:6px;background:#f2f4f7;color:transparent}
.po1-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 2px;min-height:28px}
.po1-section-head h3{margin:0;font-size:13px;font-weight:700;color:#344054;display:flex;align-items:center;gap:8px}
.po1-section-head h3>i{color:var(--c-text)}
.po1-link{appearance:none;border:0;background:none;padding:4px 6px;border-radius:8px;color:var(--c-text);font-size:13px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
.po1-link:hover{background:var(--c-tint)}
.po1-gallery{flex:1 0 auto;display:flex;flex-direction:column;gap:10px;min-height:0}
.po1-gallery:empty{display:none}
.po1-count{color:#98a2b3;font-weight:600}
.po1-photos{flex:1 0 260px;min-height:260px;display:grid;gap:8px;grid-template-rows:repeat(2,minmax(0,1fr))}
.po1-photos[data-n="1"]{grid-template-columns:repeat(5,minmax(0,1fr));grid-template-rows:minmax(0,1fr);grid-template-areas:"f f f f x"}
.po1-photos[data-n="2"]{grid-template-columns:repeat(3,minmax(0,1fr));grid-template-areas:"f f a" "f f x"}
.po1-photos[data-n="3"]{grid-template-columns:repeat(4,minmax(0,1fr));grid-template-areas:"f f a b" "f f x x"}
.po1-photos[data-n="4"]{grid-template-columns:repeat(4,minmax(0,1fr));grid-template-areas:"f f a b" "f f c x"}
.po1-photos[data-n="5"]{grid-template-columns:repeat(5,minmax(0,1fr));grid-template-areas:"f f a b c" "f f d x x"}
.po1-photos[data-n="6"]{grid-template-columns:repeat(5,minmax(0,1fr));grid-template-areas:"f f a b c" "f f d e x"}
.po1-photo:nth-child(1):not(.add){grid-area:f}
.po1-photo:nth-child(2):not(.add){grid-area:a}
.po1-photo:nth-child(3):not(.add){grid-area:b}
.po1-photo:nth-child(4):not(.add){grid-area:c}
.po1-photo:nth-child(5):not(.add){grid-area:d}
.po1-photo:nth-child(6):not(.add){grid-area:e}
.po1-photo{appearance:none;border:0;padding:0;border-radius:14px;overflow:hidden;min-height:0;background:#f2f4f7;cursor:pointer;position:relative;display:block;width:100%;height:100%}
.po1-photo:nth-child(1):not(.add){border-radius:16px}
.po1-photo img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .3s}
.po1-photo:hover img{transform:scale(1.03)}
.po1-photo>i{position:absolute;left:8px;bottom:8px;width:28px;height:28px;border-radius:50%;background:rgba(255,255,255,.92);color:var(--c-text);font-size:11px;display:flex;align-items:center;justify-content:center}
.po1-photo[data-more]::after,.po1-photo[data-more-md]::after,.po1-photo[data-more-sm]::after{content:none;position:absolute;right:8px;bottom:8px;padding:4px 11px;border-radius:999px;background:var(--c);color:#fff;font-weight:700;font-size:14px;box-shadow:0 4px 10px -4px rgba(16,24,40,.4)}
.po1-photo[data-more]::after{content:attr(data-more)}
.po1-photo.add{grid-area:x;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;background:var(--c-tint);border:1.5px dashed var(--c-line);color:var(--c-text);font-size:13px;font-weight:600}
.po1-photo.add i{position:static;width:44px;height:44px;border-radius:50%;background:var(--c);color:#fff;display:flex;align-items:center;justify-content:center;font-size:17px;box-shadow:0 6px 14px -8px var(--c)}
.po1-photo.add:hover,.po1-photo.add[data-drag]{border-color:var(--c);background:var(--c-soft)}
.po1-nophotos{flex:1 0 200px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;border:1.5px dashed var(--c-line);border-radius:18px;padding:24px 16px;background:var(--c-tint);color:#475467;text-align:center;cursor:pointer;transition:background .15s,border-color .15s}
.po1-nophotos:hover,.po1-nophotos[data-drag],.po1-photo.add[data-drag]{background:var(--c-soft);border-color:var(--c)}
.po1-nophotos-art{width:88px;height:88px;border-radius:50%;background:var(--c-soft);display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 10px color-mix(in srgb,var(--c) 6%,transparent)}
.po1-nophotos-art i{width:56px;height:56px;border-radius:50%;background:var(--c);color:#fff;display:flex;align-items:center;justify-content:center;font-size:22px;box-shadow:0 8px 18px -8px var(--c)}
.po1-nophotos-title{font-size:15px;font-weight:600;color:#344054}
.po1-ask{display:flex;flex-direction:column;justify-content:center;gap:10px;border-radius:18px;padding:14px;background:linear-gradient(135deg,var(--c-tint),color-mix(in srgb,var(--c) 9%,#fff));border:1px solid var(--c-line);min-width:0}
.po1-ask[hidden]{display:none}
.po1-ask-form{display:flex;align-items:center;gap:10px;background:#fff;border:1px solid var(--c-line);border-radius:14px;padding:5px 5px 5px 14px}
.po1-ask-form:focus-within{border-color:var(--c);box-shadow:0 0 0 4px var(--c-glow)}
.po1-ask-form>i{color:var(--c-text);font-size:15px}
.po1-ask-form input{flex:1;min-width:0;border:0;outline:0;background:transparent;font:inherit;font-size:14px;padding:8px 0;color:#101828}
.po1-ask-send{appearance:none;border:0;border-radius:10px;background:var(--c);color:#fff !important;width:36px;height:36px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto}
.po1-ask-send:hover{filter:brightness(1.08)}
.po1-ask-label{display:none;font-size:12px;font-weight:700;color:var(--c-text);align-items:center;gap:6px}
.po1[data-agent-open] .po1-ask-form{display:none}
.po1[data-agent-open] .po1-ask-label{display:flex}
.po1-chips{display:flex;gap:8px;flex-wrap:wrap}
.po1-chip{appearance:none;border:1px solid var(--c-line);background:#fff;border-radius:999px;padding:7px 13px;font-size:13px;font-weight:500;color:#344054;cursor:pointer;display:inline-flex;align-items:center;gap:7px;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.po1-chip i{color:var(--c-text);font-size:12px}
.po1-chip:hover{background:var(--c-tint);border-color:var(--c)}
@container po1 (min-width:861px){
  /* One or two tiles share their row with the agent, so no tile is stretched across the whole panel. */
  .po1-mid[data-n="1"],.po1-mid[data-n="2"]{display:grid;gap:12px;align-items:stretch}
  .po1-mid[data-n="1"]{grid-template-columns:minmax(0,1fr) minmax(0,2fr)}
  .po1-mid[data-n="2"]{grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,1.5fr)}
  .po1-mid[data-n="1"] .po1-tiles,.po1-mid[data-n="2"] .po1-tiles{display:contents}
  .po1-mid[data-n="1"] .po1-tile,.po1-mid[data-n="2"] .po1-tile{flex-direction:column;align-items:center;justify-content:center;gap:12px;text-align:center}
  .po1-mid[data-n="1"] .po1-tile-viz,.po1-mid[data-n="2"] .po1-tile-viz{width:64px;height:64px}
  .po1-mid[data-n="1"] .po1-tile-viz>i:only-child,.po1-mid[data-n="2"] .po1-tile-viz>i:only-child{width:56px;height:56px;font-size:22px;border-radius:17px}
  .po1-mid[data-n="1"] .po1-tile-text,.po1-mid[data-n="2"] .po1-tile-text{flex:0 0 auto;width:100%;align-items:center}
  .po1-mid[data-n="1"] .po1-tile-cap,.po1-mid[data-n="2"] .po1-tile-cap{justify-content:center;max-width:100%}
}
@container po1 (max-width:720px){
  .po1-next{flex-wrap:wrap}
  .po1-next-acts{width:100%;justify-content:flex-start}
  .po1-next-acts .po1-btn{flex:1 1 auto}
  .po1-photos[data-n="5"],.po1-photos[data-n="6"]{grid-template-columns:repeat(4,minmax(0,1fr));grid-template-areas:"f f a b" "f f c x"}
  .po1-photos[data-n] .po1-photo:nth-child(n+5):not(.add){display:none}
  .po1-photo[data-more]::after{content:none}
  .po1-photo[data-more-md]::after{content:attr(data-more-md)}
}
@container po1 (max-width:520px){
  .po1-inner{padding:12px 12px 18px;gap:12px}
  .po1-hero{padding:14px 14px 16px;gap:14px;border-radius:18px}
  .po1-step-label{display:none}
  .po1-step[data-state=now] .po1-step-label{display:block;position:absolute;top:40px;white-space:nowrap;max-width:none}
  .po1-trail{padding-bottom:20px}
  .po1-next{gap:14px}
  .po1-badge,.po1-cal{width:54px;height:56px;border-radius:14px;font-size:22px}
  .po1-cal b{font-size:22px}
  .po1-next-title{font-size:19px}
  .po1-next-sub{white-space:normal}
  .po1-mid{gap:12px}
  .po1-tiles{grid-template-columns:minmax(0,1fr);gap:8px}
  .po1-tile{padding:12px 14px;min-height:0;gap:12px;border-radius:16px}
  .po1-tile-viz{width:48px;height:48px}
  .po1-tile-viz>i{width:44px;height:44px;font-size:18px;border-radius:13px}
  .po1-tile-head{font-size:17px}
  .po1-photos{flex-basis:240px;min-height:240px;grid-template-rows:minmax(0,2fr) minmax(0,1fr)}
  .po1-photos[data-n="1"]{grid-template-columns:minmax(0,1fr);grid-template-areas:"f" "x"}
  .po1-photos[data-n="2"]{grid-template-columns:repeat(2,minmax(0,1fr));grid-template-areas:"f f" "a x"}
  .po1-photos[data-n="3"],.po1-photos[data-n="4"],.po1-photos[data-n="5"],.po1-photos[data-n="6"]{grid-template-columns:repeat(3,minmax(0,1fr));grid-template-areas:"f f f" "a b x"}
  .po1-photos[data-n] .po1-photo:nth-child(n+4):not(.add){display:none}
  .po1-photo[data-more-md]::after{content:none}
  .po1-photo[data-more-sm]::after{content:attr(data-more-sm)}
  .po1-photo.add{font-size:12px;gap:6px}
  .po1-photo.add i{width:36px;height:36px;font-size:15px}
  .po1-nophotos{flex-basis:180px;gap:10px;padding:18px 14px}
  .po1-nophotos-art{width:68px;height:68px}
  .po1-nophotos-art i{width:44px;height:44px;font-size:18px}
  .po1-chips{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;touch-action:pan-x pan-y;margin:0 -14px;padding:0 14px}
  .po1-chips::-webkit-scrollbar{display:none}
  .po1-chip{flex:0 0 auto;max-width:none}
}
@media (prefers-reduced-motion:reduce){.po1 *{transition:none !important}}
`;
  function injectCss(){
    if (document.getElementById('po1-css')) return;
    const style = document.createElement('style');
    style.id = 'po1-css';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  // ------------------------------------------------------------------ state
  const state = {
    host: null,
    root: null,
    projectId: '',
    data: {},           // source -> { value, error, loaded }
    loading: new Set(),
    drawn: {},          // region -> last html applied
    photoSrc: new Map(),// photo id -> the src first drawn (signed URLs change per read; a kept photo keeps its image)
    poll: null,
    bound: null,
    timers: {},
    leadScopes: null,
    resize: null
  };

  function host(){ return state.host || {}; }
  function callHost(name, ...args){ const fn = host()[name]; return typeof fn === 'function' ? fn(...args) : undefined; }
  function project(){ return callHost('getProject') || window.activeBaseProject || {}; }
  function orgId(){ return first(callHost('projectOrgId'), window.__APP?.userOrgId, window.__APP?.orgId, window.Portal?.cfg?.userOrgId); }
  function projectId(p = project()){ return first(p?.platform_project_id, p?.base_project_id, p?.id); }
  function toast(title, message = '', ok = true){ (window.Portal?.ui?.showToast || window.showToast || (() => {}))(title, message, ok); }
  function openTab(tab){ callHost('setActivePreviewTab', tab); }

  // An app shows here when the person has it and it is started: an offered app (welcome, Get Started) is left to its
  // tab. Without the entitlement list (an older page) everything is assumed on; the read itself still decides.
  function hasApp(id){
    const list = window.Portal?.currentUser?.appEntitlements;
    if (!Array.isArray(list)) return true;
    const entry = list.find((item) => item?.id === `project.${id}`);
    return !!entry && !entry.offered;
  }
  function hostFlag(name){ const value = callHost(name); return value === undefined ? true : !!value; }
  const SECTIONS = {
    schedule: () => hasApp('schedule') && hostFlag('schedulingEnabled'),
    money: () => hasApp('money') && hostFlag('moneyEnabled') && !!window.PaymentsAPI?.projects?.summary,
    photos: () => hasApp('photos'),
    materials: () => hasApp('materials') && hostFlag('materialsEnabled') && !!window.MaterialsAPI?.projects?.list,
    checklists: () => hasApp('checklists') && !!window.CrewAPI?.projects?.checklists,
    comms: () => hasApp('comms') && !!window.CommsAPI?.overview,
    docs: () => hasApp('docs') && !!window.DocumentsAPI?.documents?.listForProject
  };
  function shown(section){ try { return !!SECTIONS[section]?.(); } catch (_) { return false; } }
  // The camera only where there is one to hold: on a desktop Chrome would turn on the webcam with no preview, so there
  // a photo button picks files instead (and the empty photos area takes dropped ones).
  function touchDevice(){ try { return !!window.matchMedia?.('(pointer: coarse)').matches; } catch (_) { return false; } }
  function photoAction(){
    return touchDevice()
      ? { do:'photos:camera', icon:'fa-camera', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_d44f08ed3a5c25","Take photos") ?? "Take photos") }
      : { do:'photos:upload', icon:'fa-arrow-up-from-bracket', label:(globalThis.PlatformLanguage?.text("project-overview-1","add_photos","Add photos") ?? "Add photos") };
  }
  function agentAvailable(){
    try { return !!(window.PlatformAssistant?.mountProject || window.parent?.PlatformAssistant?.mountProject); } catch (_) { return false; }
  }

  // ------------------------------------------------------------------ formatting
  function currency(){ return clean(obj(obj(src('money')).summary).expense_summary?.currency) || 'USD'; }
  function money(cents){
    const value = num(cents) / 100;
    try { return new Intl.NumberFormat(undefined, { style:'currency', currency:currency(), maximumFractionDigits:0, minimumFractionDigits:0 }).format(value); }
    catch (_) { return `$${Math.round(value).toLocaleString()}`; }
  }
  function dateOf(value){ const d = value instanceof Date ? value : new Date(value || ''); return Number.isFinite(d.getTime()) ? d : null; }
  function dayStart(d = new Date()){ const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function daysFromToday(d){ return Math.round((dayStart(d) - dayStart()) / 86400000); }
  function shortDate(value){ const d = dateOf(value); return d ? d.toLocaleDateString(undefined, { month:'short', day:'numeric' }) : ''; }
  function dayName(value){ const d = dateOf(value); return d ? d.toLocaleDateString(undefined, { weekday:'long', month:'short', day:'numeric' }) : ''; }
  function timeText(value){ const d = dateOf(value); return d ? d.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' }) : ''; }
  const cap = (text) => text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  function whenText(value){
    const d = dateOf(value);
    if (!d) return '';
    const days = daysFromToday(d);
    const near = { '0':{ label:(globalThis.PlatformLanguage?.text("project-overview-1","m_142008e9368105","today") ?? "today") }, '1':{ label:(globalThis.PlatformLanguage?.text("project-overview-1","m_256862fe49e533","tomorrow") ?? "tomorrow") }, '-1':{ label:(globalThis.PlatformLanguage?.text("project-overview-1","m_8c80d685a29d5f","yesterday") ?? "yesterday") } }[days];
    if (near) return near.label;
    if (days > 1 && days < 7) return d.toLocaleDateString(undefined, { weekday:'long' });
    return shortDate(d);
  }

  // ------------------------------------------------------------------ data
  function src(name){ return state.data[name]?.value; }
  function loaded(name){ return !!state.data[name]?.loaded; }

  const LOADERS = {
    materials: () => window.MaterialsAPI.projects.list(orgId(), projectId()),
    money: () => window.PaymentsAPI.projects.summary(orgId(), projectId()),
    checklists: () => window.CrewAPI.projects.checklists(orgId(), projectId()),
    comms: () => window.CommsAPI.overview(orgId(), projectId()),
    docs: () => window.DocumentsAPI.documents.listForProject(orgId(), projectId())
  };
  // What each stage reads: nothing is fetched for what the stage does not show.
  const NEEDS = {
    lead: ['docs', 'comms'],
    sold: ['money', 'materials', 'docs', 'comms'],
    scheduled: ['money', 'materials', 'comms'],
    progress: ['money', 'materials', 'checklists', 'comms'],
    wrapup: ['money', 'checklists', 'comms'],
    done: ['money', 'checklists', 'comms'],
    lost: []
  };

  // A background read never shows a loading state and keeps what is drawn when it fails.
  async function load(name){
    const pid = projectId();
    if (!pid || !orgId() || state.loading.has(name) || !shown(name)) return;
    state.loading.add(name);
    try {
      const value = await LOADERS[name]();
      if (projectId() !== pid) return;
      state.data[name] = { value, error:'', loaded:true };
    } catch (error) {
      if (projectId() !== pid) return;
      const prior = state.data[name];
      const denied = /not (enabled|available)|forbidden|permission|403/i.test(String(error?.message || error?.status || ''));
      state.data[name] = prior?.loaded && !denied ? { ...prior } : { value:null, error: denied ? 'denied' : clean(error?.message) || 'failed', loaded:true };
    } finally {
      state.loading.delete(name);
    }
    paint();
  }
  function loadNeeded(){ (NEEDS[phase().id] || []).forEach((name) => { load(name).catch(() => null); }); }
  function refreshSoon(names, delay = 400){
    const needed = new Set(NEEDS[phase().id] || []);
    for (const name of names.filter((n) => needed.has(n))) {
      clearTimeout(state.timers[name]);
      state.timers[name] = setTimeout(() => { if (isSeen()) load(name).catch(() => null); }, delay);
    }
  }
  function isSeen(){
    const root = state.root;
    if (!root?.isConnected || root.closest('[hidden],[inert]')) return false;
    return callHost('getActivePreviewTab') === 'overview_1' || root.getClientRects().length > 0;
  }

  // ------------------------------------------------------------------ derived
  const startOf = (event) => dateOf(event.start_at || event.start);
  const endOf = (event) => dateOf(event.end_at || event.end) || startOf(event);
  function events(){
    return arr(project().events).filter((event) => {
      const status = clean(event?.status).toLowerCase();
      return event && !['cancelled', 'canceled', 'unscheduled', 'deleted'].includes(status) && startOf(event);
    }).sort((a, b) => startOf(a) - startOf(b));
  }
  function eventType(event){ return clean(event.event_type_id || event.type_id || event.event_type_default_id).toLowerCase(); }
  function isWork(event){ return /work|production|install|crew|job/.test(eventType(event)); }
  function finished(event){ return clean(event.status).toLowerCase() === 'completed' || endOf(event) < new Date(); }
  function eventWho(event){
    const users = arr(event.assigned_users).map((user) => first(user?.name, user?.email)).filter(Boolean);
    if (users.length) return users.join(', ');
    const refs = arr(event.resource_refs).filter((ref) => ref && ref.role !== 'operator' && ['organization_user','resource_group','organization_connection'].includes(ref.kind)).map((ref) => first(ref.name)).filter(Boolean);
    return refs.length ? refs.join(', ') : first(event.assigned_user_name);
  }
  function scopes(){
    return arr(obj(project().work_projection).instances).filter((instance) => !['canceled','cancelled'].includes(clean(instance.status).toLowerCase()));
  }
  // The scope the person is most likely following: a running production scope, else a running sales one, else the last.
  function leadingScope(){
    const list = scopes();
    return list.find((s) => !s.sales && clean(s.status) === 'active') || list.find((s) => clean(s.status) === 'active') || list[list.length - 1] || null;
  }

  // Where the job is. Read from the project alone (lifecycle and schedule), so it is known before any app answers.
  function phase(){
    const p = project();
    const life = obj(p.lifecycle);
    const status = clean(life.status).toLowerCase();
    if (status === 'lost' || status === 'canceled') return { id:'lost', step:-1 };
    if (status === 'completed' || clean(life.completed_at)) return { id:'done', step:4, at: dateOf(life.completed_at) };
    const sold = !!clean(life.sold_at) || num(obj(life.opportunities).won) > 0 || scopes().some((s) => !s.sales);
    if (!sold) return { id:'lead', step:0, fresh: life.new_lead === true || !scopes().length };
    const work = events().filter(isWork);
    if (!work.length) return { id:'sold', step:1, at: dateOf(life.sold_at) };
    const now = new Date();
    const open = work.filter((event) => !finished(event));
    const started = work.filter((event) => startOf(event) <= now);
    if (!started.length) return { id:'scheduled', step:2, next: open[0] || work[0], work };
    const current = work.find((event) => startOf(event) <= now && !finished(event));
    if (current || open.length) return { id:'progress', step:3, current, next: open.find((event) => startOf(event) > now) || null, work };
    return { id:'wrapup', step:4, last: work[work.length - 1], work };
  }

  function photos(){
    const listed = arr(callHost('getPhotos')).length ? arr(callHost('getPhotos')) : arr(project().photos);
    const receipt = window.Portal?.PhotoFeed?.isReceiptMedia;
    return listed.filter((photo) => {
      if (!photo || typeof photo !== 'object') return false;
      if (photo.kind === 'external_image' || photo.source === 'google_static_map' || photo.is_top_down_thumbnail) return false;
      if (typeof receipt === 'function' && receipt(photo)) return false;
      return !!(photo.thumb || photo.src || photo.media_id || photo.id);
    }).slice().reverse();
  }
  function photoKey(photo){ return first(photo.media_id, photo.photo_id, photo.id, photo.src); }
  // The large first photo asks for a bigger thumbnail, so it stays sharp at the size it is drawn.
  function photoThumb(photo, large = false){
    const key = (large ? 'L:' : '') + photoKey(photo);
    if (state.photoSrc.has(key)) return state.photoSrc.get(key);
    const sized = photo.media_id && window.PlatformAPI?.media?.thumbnailUrl ? (size) => window.PlatformAPI.media.thumbnailUrl(orgId(), photo.media_id, size) : null;
    let url = large && sized ? sized(960) : first(photo.thumb, photo.thumbnail_url, photo.src);
    if (!url && sized) url = sized(360);
    if (url && !/^blob:/.test(url)) state.photoSrc.set(key, url);
    return url;
  }
  function isVideo(photo){ return /video/.test(clean(photo.media_type || photo.mime_type || photo.kind)); }

  function moneySummary(){
    const summary = obj(obj(src('money')).summary);
    const revenue = num(summary.projected_revenue_cents ?? summary.project_total_cents);
    const collected = num(summary.total_collected_cents);
    const remaining = Math.max(0, num(summary.total_remaining_cents ?? (revenue - collected)));
    const today = dayStart();
    const overdue = arr(summary.obligations).map((item) => {
      const amount = num(item.amount_cents ?? item.total_cents);
      const paid = num(item.paid_cents ?? item.collected_cents);
      return { left: num(item.remaining_cents ?? item.balance_due_cents ?? item.balance_cents ?? Math.max(0, amount - paid)), due: dateOf(item.due_at || item.due_date || item.due_on), status: clean(item.status).toLowerCase() };
    }).filter((item) => item.left > 0 && item.due && item.due < today && !['paid','void','canceled','cancelled'].includes(item.status));
    return { revenue, collected, remaining, overdue: overdue.reduce((sum, item) => sum + item.left, 0), overdueSince: overdue.map((item) => item.due).sort((a, b) => a - b)[0] || null };
  }
  function materialLists(){
    return arr(obj(src('materials')).material_lists).filter((list) => list && !list.archived && clean(list.status).toLowerCase() !== 'archived' && clean(list.resource_type || 'material') === 'material' && arr(list.current_items || list.items).length);
  }
  function listOrdered(list){ return ['ordered', 'partially_delivered', 'delivered'].includes(clean(list?.status).toLowerCase()) || !!clean(list?.ordered_at); }
  function listDelivered(list){ return clean(list?.status).toLowerCase() === 'delivered'; }
  function checkCounts(){
    let done = 0, total = 0;
    for (const list of arr(obj(src('checklists')).checklists)) for (const item of arr(list?.items)) { total += 1; if (item.completed) done += 1; }
    return { done, total };
  }
  // Documents people make and send (proposals, contracts, invoices); report PDFs and uploads are left to the Docs tab.
  function sentDocs(){
    const value = src('docs');
    return arr(value?.documents || value?.items || value).filter((doc) => doc && !doc.special && clean(doc.source) !== 'report' && !doc.deleted_at && clean(doc.status).toLowerCase() !== 'archived')
      .sort((a, b) => (dateOf(b.updated_at || b.created_at || b.uploaded_at) || 0) - (dateOf(a.updated_at || a.created_at || a.uploaded_at) || 0));
  }
  function docStatus(doc){ return clean(window.FMDocModel?.documentProgress?.(doc) || obj(doc.summary).status || doc.status).toLowerCase(); }
  function lastInbound(){
    const recent = arr(obj(obj(src('comms')).overview).recent).slice().sort((a, b) => (dateOf(b.created_at) || 0) - (dateOf(a.created_at) || 0));
    return recent[0]?.direction === 'inbound' ? recent[0] : null;
  }
  function customerName(){
    const p = project();
    return first(p.primary_contact_name, p.customer_name, obj(arr(p.contacts)[0]).name).split(/\s+/)[0] || '';
  }

  // ------------------------------------------------------------------ agent
  // The project agent lives in the window's Agent tray. Nothing hands its conversation out, so a suggestion opens the
  // tray (the tray's own select event) and sends through the tray's composer, exactly as typing there would.
  function agentComposer(){
    return [...document.querySelectorAll('.fma-drawer textarea[data-fma="input"]')].find((el) => el.getClientRects().length) || null;
  }
  function agentOpen(){
    return !!document.querySelector('.fm-project-tray-tabs [data-tray="agent"][aria-selected="true"]') || !!agentComposer();
  }
  function whenAgentReady(timeout = 10000){
    const found = agentComposer();
    if (found) return Promise.resolve(found);
    return new Promise((resolve) => {
      const scope = document.getElementById('rOverlay') || document.body;
      let done = false;
      const finish = (value) => { if (done) return; done = true; observer.disconnect(); clearTimeout(timer); resolve(value); };
      const observer = new MutationObserver(() => { const el = agentComposer(); if (el) finish(el); });
      observer.observe(scope, { childList:true, subtree:true, attributes:true, attributeFilter:['hidden','class','aria-hidden'] });
      const timer = setTimeout(() => finish(agentComposer()), timeout);
    });
  }
  async function askAgent(text){
    const prompt = clean(text);
    window.dispatchEvent(new CustomEvent('fm:project-trays:select', { detail:{ key:'agent' } }));
    if (!prompt) return;
    const input = await whenAgentReady();
    if (!input) { toast((globalThis.PlatformLanguage?.text("project-overview-1","m_9e57d09c29e1e1","The agent could not be opened") ?? "The agent could not be opened"), '', false); return; }
    input.value = prompt;
    input.dispatchEvent(new Event('input', { bubbles:true }));
    const send = input.closest('.fma-drawer')?.querySelector('[data-fma="send"]');
    if (send && !send.disabled) send.click();
    else input.focus();
    syncAgentState();
  }
  // Two or three questions that fit the stage. The first is always "catch me up".
  function suggestions(ph){
    const out = [{ icon:'fa-bolt', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_1e069990e0e8d7","Catch me up") ?? "Catch me up"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_96a40911413b56","Catch me up on this project in a few lines: where it stands, what happened last and what should happen next.") ?? "Catch me up on this project in a few lines: where it stands, what happened last and what should happen next.") }];
    if (lastInbound()) out.push({ icon:'fa-reply', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_f0293ad0fa7d70","Draft a reply") ?? "Draft a reply"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_67df0cc06dc52a","Read the latest message from the customer on this project and draft a reply for me to review.") ?? "Read the latest message from the customer on this project and draft a reply for me to review.") });
    if (ph.id === 'lead') {
      out.push({ icon:'fa-file-signature', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_290546112caa14","Help me price it") ?? "Help me price it"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_fe7c0225831b55","Help me put together a proposal for this project: what it needs, a fair price, and anything I should check first.") ?? "Help me put together a proposal for this project: what it needs, a fair price, and anything I should check first.") });
      out.push({ icon:'fa-paper-plane', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_0307a1de90a6aa","Follow up") ?? "Follow up"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_6cce80e970decb","Draft a short, friendly follow-up to the customer on this lead for me to review.") ?? "Draft a short, friendly follow-up to the customer on this lead for me to review.") });
    } else if (ph.id === 'sold') {
      out.push({ icon:'fa-calendar-plus', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_a2a62eec7e10c2","When can we start?") ?? "When can we start?"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_b1593c5a694634","This job is sold and not scheduled. When is the team free to do it, and what needs to happen first?") ?? "This job is sold and not scheduled. When is the team free to do it, and what needs to happen first?") });
    } else if (ph.id === 'scheduled') {
      out.push({ icon:'fa-list-check', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_13c27600552ca0","Are we ready?") ?? "Are we ready?"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_f92ce3827ef1d9","Is everything ready for the work on this project: materials, crew, permits, payments? List anything missing.") ?? "Is everything ready for the work on this project: materials, crew, permits, payments? List anything missing.") });
      out.push({ icon:'fa-comment-sms', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_485b5f7eecae5d","Remind the customer") ?? "Remind the customer"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_1076db5f789c83","Draft a short text reminding the customer when work starts and what to expect, for me to review.") ?? "Draft a short text reminding the customer when work starts and what to expect, for me to review.") });
    } else if (ph.id === 'progress') {
      out.push({ icon:'fa-images', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_f25513d2081c54","What do the photos show?") ?? "What do the photos show?"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_f34769dcdb7655","Look at this project's latest photos and tell me what they show and anything that needs attention.") ?? "Look at this project's latest photos and tell me what they show and anything that needs attention.") });
      out.push({ icon:'fa-comment-sms', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_11f7623f92f012","Update the customer") ?? "Update the customer"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_78d377ad8b8ba8","Draft a short progress update text for the customer on this project for me to review.") ?? "Draft a short progress update text for the customer on this project for me to review.") });
    } else if (ph.id === 'wrapup') {
      out.push({ icon:'fa-flag-checkered', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_48576d71c9e220","What's left to close?") ?? "What's left to close?"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_4195c371f22ebe","What is still left to do before this project can be closed out? List it in order.") ?? "What is still left to do before this project can be closed out? List it in order.") });
    } else if (ph.id === 'done') {
      out.push({ icon:'fa-file-lines', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_4a790441bb504e","Sum up the job") ?? "Sum up the job"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_dac7909df3c6f3","Write a short summary of this finished job: what was done, what it cost against what we charged, and anything to remember for next time.") ?? "Write a short summary of this finished job: what was done, what it cost against what we charged, and anything to remember for next time.") });
    }
    return out.slice(0, 3);
  }

  // ------------------------------------------------------------------ html: journey + next step
  const STEPS = [
    { id:'lead', icon:'fa-user-plus', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_a63709a1d4eb08","Lead") ?? "Lead") },
    { id:'sold', icon:'fa-handshake', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_1a5ca7044b67ff","Sold") ?? "Sold") },
    { id:'scheduled', icon:'fa-calendar-check', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_6abe57e6a307d5","Scheduled") ?? "Scheduled") },
    { id:'progress', icon:'fa-helmet-safety', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_222066ef57ae0e","Work") ?? "Work") },
    { id:'done', icon:'fa-flag-checkered', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_8cb6b086a0e69c","Done") ?? "Done") }
  ];
  function trailHtml(ph){
    return `<ol class="po1-trail" aria-label="${(globalThis.PlatformLanguage?.htmlText("project-overview-1","m_aa9040e817ff3e","Project progress") ?? "Project progress")}">${STEPS.map((step, index) => {
      const stateName = ph.id === 'done' || index < ph.step ? 'done' : index === ph.step ? 'now' : 'next';
      const icon = stateName === 'done' ? 'fa-check' : step.icon;
      return `<li class="po1-step" data-state="${stateName}"${stateName === 'now' ? ' aria-current="step"' : ''}><span class="po1-dot"><i class="fas ${icon}" aria-hidden="true"></i></span><span class="po1-step-label">${esc(step.label)}</span></li>`;
    }).join('')}</ol>`;
  }
  const btn = (action, primary = false) => action ? `<button type="button" class="po1-btn ${primary ? 'primary' : 'ghost'}" data-po1-do="${esc(action.do)}"${action.message ? ` data-po1-ask="${esc(action.message)}"` : ''}><i class="fas ${action.icon}" aria-hidden="true"></i>${esc(action.label)}</button>` : '';
  function calHtml(date){
    return `<span class="po1-cal" aria-hidden="true"><small>${esc(date.toLocaleDateString(undefined, { month:'short' }))}</small><b>${date.getDate()}</b></span>`;
  }

  // The one sentence and the one or two buttons for where the job is.
  function nextStep(ph){
    const p = project();
    const name = customerName();
    const scope = leadingScope();
    const stage = first(scope?.stage_title);
    const m = moneySummary();
    const canSchedule = shown('schedule');
    const book = canSchedule ? { do:'schedule:sales_appointment', icon:'fa-calendar-plus', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_5e420eb51d1087","Book a visit") ?? "Book a visit") } : null;
    const newDoc = shown('docs') ? { do:'docs:new', icon:'fa-file-signature', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_9fe59aa624293d","New proposal") ?? "New proposal") } : null;
    const camera = shown('photos') ? photoAction() : null;
    const collect = shown('money') && m.remaining > 0 ? { do:'money:take_payment', icon:'fa-credit-card', label:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_a3d1f511fd2ec7",`Collect ${v0}`,{v0}) ?? `Collect ${v0}`)(money(m.remaining)) } : null;
    if (ph.id === 'lead') {
      if (ph.fresh && !scopes().length && window.PlatformAPI?.scopes?.startOnProject) {
        return { icon:'fa-user-plus', title:(globalThis.PlatformLanguage?.text("project-overview-1","m_00e270cb959287","New lead") ?? "New lead"), ...(name ? { subtitle:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_c6fa36631048fc",`${v0} is waiting to hear from you`,{v0}) ?? `${v0} is waiting to hear from you`)(name) } : { subtitle:(globalThis.PlatformLanguage?.text("project-overview-1","m_3b8581d7d5c23f","Start the scope it needs") ?? "Start the scope it needs") }), lead:true };
      }
      const visit = events().find((event) => !isWork(event) && !finished(event));
      if (visit) {
        const at = startOf(visit);
        return { date:at, title:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_745a7e47b617f8",`Visit ${v0}`,{v0}) ?? `Visit ${v0}`)(whenText(at)), subtitle:[visit.all_day ? '' : timeText(at), eventWho(visit)].filter(Boolean).join(' · '), primary:newDoc, secondary:{ do:`event:${visit.id}`, icon:'fa-pen', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_35c18a19eaaaac","Change") ?? "Change") } };
      }
      const waiting = sentDocs().find((doc) => ['sent','viewed','issued','open','in_progress'].includes(docStatus(doc)));
      if (waiting) {
        const viewed = docStatus(waiting) === 'viewed';
        return { icon:'fa-paper-plane', ...(viewed ? { title:(globalThis.PlatformLanguage?.text("project-overview-1","m_f14491eb3bbed8","They opened the proposal") ?? "They opened the proposal") } : { title:(globalThis.PlatformLanguage?.text("project-overview-1","m_3f8139b6794d8f","Proposal sent") ?? "Proposal sent") }), ...(name ? { subtitle:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_ca352be00c3318",`Waiting on ${v0} to sign`,{v0}) ?? `Waiting on ${v0} to sign`)(name) } : { subtitle:(globalThis.PlatformLanguage?.text("project-overview-1","m_6c2a864c6aed4e","Waiting on the customer to sign") ?? "Waiting on the customer to sign") }), primary:{ do:'ask', icon:'fa-wand-magic-sparkles', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_0307a1de90a6aa","Follow up") ?? "Follow up"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_5a1c3ff267ac27","Draft a short, friendly follow-up to the customer about the proposal on this project, for me to review.") ?? "Draft a short, friendly follow-up to the customer about the proposal on this project, for me to review.") }, secondary:{ do:'tab:docs', icon:'fa-file-lines', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_c25cc66b28cc9d","Open") ?? "Open") } };
      }
      const price = name ? { subtitle:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_94e864c9a8e02a",`Get ${v0} a price`,{v0}) ?? `Get ${v0} a price`)(name) } : { subtitle:(globalThis.PlatformLanguage?.text("project-overview-1","m_e408c22a0a3f11","Get them a price") ?? "Get them a price") };
      return { icon:'fa-user-plus', ...(book ? { title:(globalThis.PlatformLanguage?.text("project-overview-1","m_b7cb0da979d326","No visit booked yet") ?? "No visit booked yet") } : { title:(globalThis.PlatformLanguage?.text("project-overview-1","m_4b5a7546fe5e96","No proposal yet") ?? "No proposal yet") }), subtitle:[first(scope?.title), stage].filter(Boolean).join(' · ') || price.subtitle, primary: book || newDoc, secondary: book ? newDoc : null };
    }
    if (ph.id === 'sold') {
      const lists = materialLists();
      const order = lists.length && !lists.every(listOrdered) ? { do:'tab:materials', icon:'fa-boxes-stacked', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_36be482213df36","Order materials") ?? "Order materials") } : null;
      return { icon:'fa-handshake', title:(globalThis.PlatformLanguage?.text("project-overview-1","m_2b50ea955462cb","Sold. Time to schedule it") ?? "Sold. Time to schedule it"), subtitle: ph.at ? [{ subtitle:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_75b0c0b1ff7081",`Signed ${v0}`,{v0}) ?? `Signed ${v0}`)(shortDate(ph.at)) }.subtitle, m.revenue ? money(m.revenue) : ''].filter(Boolean).join(' · ') : [first(scope?.title), stage].filter(Boolean).join(' · '), primary: canSchedule ? { do:'schedule:project_work', icon:'fa-calendar-plus', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_718f77fd4c1259","Schedule work") ?? "Schedule work") } : null, secondary: order };
    }
    if (ph.id === 'scheduled') {
      const at = startOf(ph.next);
      const days = daysFromToday(at);
      const lists = materialLists();
      const order = lists.length && !lists.every(listOrdered) ? { do:'tab:materials', icon:'fa-boxes-stacked', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_36be482213df36","Order materials") ?? "Order materials") } : null;
      const text = shown('comms') ? { do:'text:', icon:'fa-comment-sms', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_fa6d2ce23d2d17","Text customer") ?? "Text customer") } : null;
      const day = days <= 1 ? whenText(at) : dayName(at);
      return { date:at, title:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_80618d2f813564",`Work starts ${v0}`,{v0}) ?? `Work starts ${v0}`)(day), subtitle:[days > 1 ? { caption:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_af59d04ec4a81c",`In ${v0} days`,{v0}) ?? `In ${v0} days`)(days) }.caption : '', eventWho(ph.next)].filter(Boolean).join(' · '), primary: order || text, secondary:{ do:`event:${ph.next.id}`, icon:'fa-calendar', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_c25cc66b28cc9d","Open") ?? "Open") } };
    }
    if (ph.id === 'progress') {
      const days = [...new Set(ph.work.map((event) => dayStart(startOf(event)).getTime()))].sort((a, b) => a - b);
      const today = dayStart().getTime();
      const index = days.filter((day) => day <= today).length;
      const counts = checkCounts();
      const checks = shown('checklists') && counts.total > counts.done ? { do:'tab:checklists', icon:'fa-list-check', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_4890d3d11dc3eb","Checklists") ?? "Checklists") } : null;
      const title = days.length > 1 ? { title:((v0,v1) => globalThis.PlatformLanguage?.text("project-overview-1","m_188ef2ba51c289",`Day ${v0} of ${v1}`,{v0,v1}) ?? `Day ${v0} of ${v1}`)(index,days.length) } : { title:(globalThis.PlatformLanguage?.text("project-overview-1","m_f703be73d88e08","Work is underway") ?? "Work is underway") };
      const who = eventWho(ph.current || ph.next || ph.work[ph.work.length - 1]);
      const when = ph.next ? [whenText(startOf(ph.next)), ph.next.all_day ? '' : timeText(startOf(ph.next))].filter(Boolean).join(' ') : '';
      const after = !ph.current && ph.next ? { caption:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_a2239f83587677",`Next: ${v0}`,{v0}) ?? `Next: ${v0}`)(when) }.caption : '';
      return { icon:'fa-helmet-safety', ...title, subtitle:[who, after].filter(Boolean).join(' · ') || stage, primary: camera, secondary: checks };
    }
    if (ph.id === 'wrapup') {
      const counts = checkCounts();
      const checks = shown('checklists') && counts.total > counts.done ? { do:'tab:checklists', icon:'fa-list-check', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_882eb6e2c0fcc9","Finish checklists") ?? "Finish checklists") } : null;
      return { icon:'fa-flag-checkered', title:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_775c223e6744af",`Work finished ${v0}`,{v0}) ?? `Work finished ${v0}`)(whenText(endOf(ph.last))), ...(collect ? { subtitle:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_97cc4655dc46af",`${v0} left to collect`,{v0}) ?? `${v0} left to collect`)(money(m.remaining)) } : { subtitle:(globalThis.PlatformLanguage?.text("project-overview-1","m_e68e66ea97cdd5","Close it out") ?? "Close it out") }), primary: collect || checks || camera, secondary: collect ? checks : null };
    }
    if (ph.id === 'done') {
      const closed = ph.at ? { subtitle:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_da2f5f6b0f5820",`Closed ${v0}`,{v0}) ?? `Closed ${v0}`)(shortDate(ph.at)) } : loaded('money') && m.revenue && !m.remaining ? { subtitle:(globalThis.PlatformLanguage?.text("project-overview-1","m_2b5e1869601a4f","Paid in full") ?? "Paid in full") } : {};
      return { icon:'fa-trophy', ...(collect ? { title:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_9d8f13bc8d2bfe",`Finished, ${v0} to collect`,{v0}) ?? `Finished, ${v0} to collect`)(money(m.remaining)) } : { title:(globalThis.PlatformLanguage?.text("project-overview-1","m_7f034c2d76c30b","Finished") ?? "Finished") }), ...closed, primary: collect, secondary:{ do:'ask', icon:'fa-star', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_f89ac135496932","Ask for a review") ?? "Ask for a review"), message:(globalThis.PlatformLanguage?.text("project-overview-1","m_687e69e0999181","Draft a short thank-you text to the customer asking for a review, for me to review first.") ?? "Draft a short thank-you text to the customer asking for a review, for me to review first.") } };
    }
    return { icon:'fa-circle-xmark', title:(globalThis.PlatformLanguage?.text("project-overview-1","m_3a03d731786b60","Not going ahead") ?? "Not going ahead"), subtitle: first(obj(p.lifecycle).lost_reason, p.lost_reason, stage), primary:null, secondary:null };
  }
  function heroHtml(ph){
    const next = nextStep(ph);
    const visual = next.date ? calHtml(next.date) : `<span class="po1-badge" aria-hidden="true"><i class="fas ${next.icon}"></i></span>`;
    const acts = next.lead ? leadControlsHtml() : `${btn(next.secondary)}${btn(next.primary, true)}`;
    return `${ph.id === 'lost' ? '' : trailHtml(ph)}
      <div class="po1-next" data-po1-next="${esc(ph.id)}">
        ${visual}
        <div class="po1-next-text"><div class="po1-next-title">${esc(next.title)}</div>${next.subtitle ? `<div class="po1-next-sub">${esc(next.subtitle)}</div>` : ''}</div>
        ${acts ? `<div class="po1-next-acts">${acts}</div>` : ''}
      </div>`;
  }
  function leadControlsHtml(){
    const templates = state.leadScopes?.templates;
    const options = !templates ? `<option value="">${(globalThis.PlatformLanguage?.htmlText("project-overview-1","m_d2da77452877dd","Loading…") ?? "Loading…")}</option>`
      : templates.length ? templates.map((template) => `<option value="${esc(template.id)}">${esc(template.name || template.id)}</option>`).join('')
        : `<option value="">${(globalThis.PlatformLanguage?.htmlText("project-overview-1","m_d1cdc1e124853b","No scopes are turned on") ?? "No scopes are turned on")}</option>`;
    const lost = { do:'lead:lost', icon:'fa-ban', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_02e1fe90c9551e","Not a lead") ?? "Not a lead") };
    const start = { do:'lead:start', icon:'fa-play', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_5a35275926b722","Start") ?? "Start") };
    return `<select class="po1-select" data-po1-lead-scope aria-label="${(globalThis.PlatformLanguage?.htmlText("project-overview-1","m_60e691df713323","Scope to start") ?? "Scope to start")}">${options}</select>${btn(lost)}${btn(start, true).replace('<button', `<button${templates?.length ? '' : ' disabled'}`)}`;
  }
  function loadLeadScopes(){
    if (state.leadScopes) return;
    state.leadScopes = { templates:null };
    const branchId = clean(project().branch_id) || 'default';
    Promise.resolve(window.PlatformAPI?.scopes?.list?.(orgId(), branchId) || { templates:[] }).then((result) => {
      const rank = (template) => { const ids = arr(template?.definition?.category_ids); return ids.includes('sales') ? 0 : ids.includes('intake') ? 1 : 2; };
      state.leadScopes = { templates: arr(result?.templates).filter((template) => template && template.enabled !== false && template.status !== 'archived').sort((a, b) => rank(a) - rank(b) || String(a.name || '').localeCompare(String(b.name || ''))) };
      paint();
    }).catch(() => { state.leadScopes = { templates:[] }; paint(); });
  }

  // ------------------------------------------------------------------ html: someone is waiting
  function alertsHtml(ph){
    const out = [];
    const inbound = shown('comms') && loaded('comms') ? lastInbound() : null;
    if (inbound) {
      const who = first(obj(inbound.sender).name, customerName()) || { label:(globalThis.PlatformLanguage?.text("project-overview-1","m_f18bb18683f9e5","The customer") ?? "The customer") }.label;
      const channel = inbound.channel === 'call' ? 'calls' : inbound.channel === 'webchat' ? 'chat' : clean(inbound.channel) || 'overview';
      out.push({ key:'reply', icon:'fa-comment-dots', message:((v0,v1) => globalThis.PlatformLanguage?.text("project-overview-1","m_b05a0c00535ffe",`${v0} messaged ${v1}`,{v0,v1}) ?? `${v0} messaged ${v1}`)(who,whenText(inbound.created_at)), buttonText:(globalThis.PlatformLanguage?.text("project-overview-1","m_b7aa8fbdbd8d21","Reply") ?? "Reply"), do:`comms:${channel}` });
    }
    if (shown('money') && loaded('money') && ph.id !== 'lead') {
      const m = moneySummary();
      if (m.overdue > 0) out.push({ key:'overdue', tone:'bad', icon:'fa-exclamation', message:((v0,v1) => globalThis.PlatformLanguage?.text("project-overview-1","m_d560117a3586f9",`${v0} overdue since ${v1}`,{v0,v1}) ?? `${v0} overdue since ${v1}`)(money(m.overdue),shortDate(m.overdueSince)), buttonText:(globalThis.PlatformLanguage?.text("project-overview-1","m_377f336f0d4d29","Take payment") ?? "Take payment"), do:'money:take_payment' });
    }
    return out.map((item) => `<div class="po1-alert" data-po1-alert="${item.key}"${item.tone ? ` data-tone="${item.tone}"` : ''}><i class="fas ${item.icon}" aria-hidden="true"></i><span>${esc(item.message)}</span><button type="button" class="po1-btn" data-po1-do="${esc(item.do)}">${esc(item.buttonText)}</button></div>`).join('');
  }

  // ------------------------------------------------------------------ html: tiles
  function ringSvg(fraction){
    const r = 24, c = 2 * Math.PI * r;
    const f = Math.max(0, Math.min(1, fraction));
    return `<svg class="po1-ring" viewBox="0 0 56 56" aria-hidden="true"><circle class="track" cx="28" cy="28" r="${r}"/><circle class="fill" cx="28" cy="28" r="${r}" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - f)).toFixed(2)}"${f <= 0 ? ' style="stroke:none"' : ''}/></svg>`;
  }
  function tileHtml(tile){
    const viz = tile.ring == null ? `<i class="fas ${tile.icon}" aria-hidden="true"></i>` : `${ringSvg(tile.ring)}<i class="fas ${tile.icon}" aria-hidden="true"></i>`;
    return `<button type="button" class="po1-tile${tile.skel ? ' skel' : ''}" data-po1-tile="${tile.key}" data-po1-do="${esc(tile.do)}"${tile.dot ? ` data-dot="${tile.dot}"` : ''} aria-label="${esc([tile.label, tile.heading, tile.caption].filter(Boolean).join(': '))}">
      <span class="po1-tile-viz">${viz}</span>
      <span class="po1-tile-text"><span class="po1-tile-label">${esc(tile.label)}</span><span class="po1-tile-head">${esc(tile.heading || '')}</span>${tile.caption ? `<span class="po1-tile-cap">${esc(tile.caption)}</span>` : ''}</span>
    </button>`;
  }
  const skelTile = (tile) => ({ ...tile, heading:'…', skel:true });

  function moneyTile(ph){
    if (!shown('money')) return null;
    if (!loaded('money')) return skelTile({ key:'money', t:'money', icon:'fa-dollar-sign', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_956173c8527121","Paid") ?? "Paid"), do:'tab:money' });
    const m = moneySummary();
    if (!m.revenue && !m.collected) return ph.id === 'sold' || ph.id === 'scheduled' ? { key:'money', t:'money', icon:'fa-dollar-sign', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_894309a0cbf8a4","Deposit") ?? "Deposit"), heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_324ef7371715b5","Not taken") ?? "Not taken"), caption:(globalThis.PlatformLanguage?.text("project-overview-1","m_020bfefc535c0e","Take a deposit") ?? "Take a deposit"), dot:'idle', do:'money:take_payment' } : null;
    const paid = m.revenue ? m.collected / m.revenue : 1;
    const caption = m.overdue > 0 ? { caption:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_4eb5305d6a5157",`${v0} overdue`,{v0}) ?? `${v0} overdue`)(money(m.overdue)) } : m.remaining > 0 ? { caption:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_c4a81dbe0fc065",`${v0} to go`,{v0}) ?? `${v0} to go`)(money(m.remaining)) } : { caption:(globalThis.PlatformLanguage?.text("project-overview-1","m_2b5e1869601a4f","Paid in full") ?? "Paid in full") };
    const heading = m.revenue ? { heading:((v0,v1) => globalThis.PlatformLanguage?.text("project-overview-1","m_1e1c07222eea9e",`${v0} of ${v1}`,{v0,v1}) ?? `${v0} of ${v1}`)(money(m.collected),money(m.revenue)) } : { heading: money(m.collected) };
    return { key:'money', t:'money', icon:'fa-dollar-sign', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_956173c8527121","Paid") ?? "Paid"), ...heading, ...caption, ring:paid, dot: m.overdue > 0 ? 'bad' : m.remaining > 0 ? '' : 'good', do:'tab:money' };
  }
  function materialsTile(){
    if (!shown('materials')) return null;
    if (!loaded('materials')) return skelTile({ key:'materials', t:'materials', icon:'fa-boxes-stacked', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_691187e28aba8e","Materials") ?? "Materials"), do:'tab:materials' });
    const lists = materialLists();
    if (!lists.length) return { key:'materials', t:'materials', icon:'fa-boxes-stacked', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_691187e28aba8e","Materials") ?? "Materials"), heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_bc7ef095a4e351","No list yet") ?? "No list yet"), caption:(globalThis.PlatformLanguage?.text("project-overview-1","m_0bd8e925362be2","Add what the job needs") ?? "Add what the job needs"), dot:'idle', do:'tab:materials' };
    const ordered = lists.filter(listOrdered).length;
    const delivered = lists.filter(listDelivered).length;
    if (delivered === lists.length) return { key:'materials', t:'materials', icon:'fa-truck-ramp-box', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_691187e28aba8e","Materials") ?? "Materials"), heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_08395ff7aa8e3a","Delivered") ?? "Delivered"), ...(lists.length === 1 ? { caption:(globalThis.PlatformLanguage?.text("project-overview-1","m_b09aa52bc02182","On site") ?? "On site") } : { caption:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_7f419d4b982ef0",`${v0} orders on site`,{v0}) ?? `${v0} orders on site`)(lists.length) }), dot:'good', do:'tab:materials' };
    if (ordered === lists.length) return { key:'materials', t:'materials', icon:'fa-truck-fast', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_691187e28aba8e","Materials") ?? "Materials"), heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_46c14a5ec722c6","Ordered") ?? "Ordered"), caption:(globalThis.PlatformLanguage?.text("project-overview-1","m_e5bc8006f9a533","On the way") ?? "On the way"), dot:'good', do:'tab:materials' };
    return { key:'materials', t:'materials', icon:'fa-boxes-stacked', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_691187e28aba8e","Materials") ?? "Materials"), heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_09204b7049847d","Not ordered") ?? "Not ordered"), ...(ordered ? { caption:((v0,v1) => globalThis.PlatformLanguage?.text("project-overview-1","m_998c088dc59cd2",`${v0} of ${v1} ordered`,{v0,v1}) ?? `${v0} of ${v1} ordered`)(ordered,lists.length) } : { caption:(globalThis.PlatformLanguage?.text("project-overview-1","m_7a5bb0f2b214a1","Ready to order") ?? "Ready to order") }), dot:'warn', do:'tab:materials' };
  }
  function checklistTile(){
    if (!shown('checklists')) return null;
    if (!loaded('checklists')) return skelTile({ key:'checklists', t:'checklists', icon:'fa-list-check', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_4890d3d11dc3eb","Checklists") ?? "Checklists"), do:'tab:checklists' });
    const { done, total } = checkCounts();
    if (!total) return null;
    return { key:'checklists', t:'checklists', icon: done === total ? 'fa-check' : 'fa-list-check', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_4890d3d11dc3eb","Checklists") ?? "Checklists"), heading:((v0,v1) => globalThis.PlatformLanguage?.text("project-overview-1","m_1e1c07222eea9e",`${v0} of ${v1}`,{v0,v1}) ?? `${v0} of ${v1}`)(done,total), ...(done === total ? { caption:(globalThis.PlatformLanguage?.text("project-overview-1","m_8dfa52fe29c705","All done") ?? "All done") } : { caption:((v0) => globalThis.PlatformLanguage?.text("project-overview-1","m_c4a81dbe0fc065",`${v0} to go`,{v0}) ?? `${v0} to go`)(total - done) }), ring: done / total, dot: done === total ? 'good' : '', do:'tab:checklists' };
  }
  function visitTile(ph){
    if (!shown('schedule')) return null;
    const list = events();
    if (ph.id === 'lead') {
      // An upcoming visit is the next-step card itself; a past one says the visit happened.
      const visit = list.filter((event) => !isWork(event) && finished(event)).pop();
      if (!visit) return null;
      return { key:'visit', t:'schedule', icon:'fa-calendar-check', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_d8d2e84c5e4d8b","Visit") ?? "Visit"), heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_8cb6b086a0e69c","Done") ?? "Done"), caption:[shortDate(startOf(visit)), eventWho(visit)].filter(Boolean).join(' · '), dot:'good', do:`event:${visit.id}` };
    }
    return null;
  }
  function proposalTile(){
    if (!shown('docs')) return null;
    if (!loaded('docs')) return skelTile({ key:'docs', t:'docs', icon:'fa-file-signature', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_1d8655e967c464","Proposal") ?? "Proposal"), do:'tab:docs' });
    const doc = sentDocs()[0];
    if (!doc) return null;
    const status = docStatus(doc);
    const sent = { heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_3468b446cb1456","Sent") ?? "Sent") }, opened = { heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_9212d954ad54f9","Opened") ?? "Opened") }, signed = { heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_ab7ec8db303996","Signed") ?? "Signed") };
    const words = { draft:{ heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_9ce407c87de615","Draft") ?? "Draft") }, sent, issued:sent, open:sent, viewed:opened, in_progress:opened, signed, accepted:signed, completed:signed, paid:{ heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_956173c8527121","Paid") ?? "Paid") }, declined:{ heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_bf5390659e3677","Declined") ?? "Declined") }, expired:{ heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_e685fe954b1758","Expired") ?? "Expired") }, void:{ heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_ce16922c5208b8","Void") ?? "Void") } };
    const tone = ['signed','accepted','completed','paid'].includes(status) ? 'good' : ['declined','expired','void'].includes(status) ? 'bad' : ['sent','viewed','issued','open','in_progress'].includes(status) ? 'warn' : 'idle';
    return { key:'docs', t:'docs', icon:'fa-file-signature', label: first(doc.type_label) || { label:(globalThis.PlatformLanguage?.text("project-overview-1","m_1d8655e967c464","Proposal") ?? "Proposal") }.label, heading: words[status]?.heading || status.replace(/_/g, ' ') || words.draft.heading, caption: first(doc.title, doc.name), dot:tone, do:'tab:docs' };
  }
  const CHANNEL_ICONS = { email:'fa-envelope', sms:'fa-comment-sms', webchat:'fa-comment-dots', call:'fa-phone', chat:'fa-comment-dots' };
  function contactTile(){
    if (!shown('comms')) return null;
    if (!loaded('comms')) return skelTile({ key:'comms', t:'comms', icon:'fa-comments', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_d24a623986494c","Last contact") ?? "Last contact"), do:'tab:comms' });
    // A customer waiting for a reply is already the line above the tiles.
    if (lastInbound()) return null;
    const last = arr(obj(obj(src('comms')).overview).recent).slice().sort((a, b) => (dateOf(b.created_at) || 0) - (dateOf(a.created_at) || 0))[0];
    if (!last) return { key:'comms', t:'comms', icon:'fa-comments', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_d24a623986494c","Last contact") ?? "Last contact"), heading:(globalThis.PlatformLanguage?.text("project-overview-1","m_caef743bb94555","None yet") ?? "None yet"), caption:(globalThis.PlatformLanguage?.text("project-overview-1","m_93d64da87163d3","Reach out") ?? "Reach out"), dot:'warn', do:'tab:comms' };
    const inbound = last.direction === 'inbound';
    return { key:'comms', t:'comms', icon: CHANNEL_ICONS[clean(last.channel)] || 'fa-comments', label:(globalThis.PlatformLanguage?.text("project-overview-1","m_d24a623986494c","Last contact") ?? "Last contact"), heading: cap(whenText(last.created_at)), ...(inbound ? { caption:(globalThis.PlatformLanguage?.text("project-overview-1","m_563a8f822379d0","They wrote last") ?? "They wrote last") } : { caption:(globalThis.PlatformLanguage?.text("project-overview-1","m_aed6823e987f87","You wrote last") ?? "You wrote last") }), dot: inbound ? 'warn' : 'good', do:'tab:comms' };
  }
  function tiles(ph){
    const pick = {
      lead: [contactTile(), visitTile(ph), proposalTile()],
      sold: [moneyTile(ph), materialsTile(), proposalTile()],
      scheduled: [materialsTile(), moneyTile(ph)],
      progress: [checklistTile(), materialsTile(), moneyTile(ph)],
      wrapup: [moneyTile(ph), checklistTile()],
      done: [moneyTile(ph), checklistTile()],
      lost: []
    }[ph.id] || [];
    return pick.filter(Boolean).slice(0, 4);
  }

  // ------------------------------------------------------------------ html: photos and agent
  // Photos fill the room the stage leaves: the newest large, the next few beside it, and the add tile last. The grid
  // follows how many there are (data-n) so no cell is left empty; narrower panels show fewer, each with its own "+N".
  function photosHtml(ph){
    if (!shown('photos')) return '';
    const list = photos();
    if (ph.id === 'lost' && !list.length) return '';
    const head = (count) => `<div class="po1-section-head"><h3><i class="fas fa-images" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("project-overview-1","m_be4cfb58b9c4d7","Photos") ?? "Photos")}</span>${count ? `<span class="po1-count">${count}</span>` : ''}</h3>${count ? `<button type="button" class="po1-link" data-po1-do="tab:photos"><span>${(globalThis.PlatformLanguage?.htmlText("project-overview-1","m_b26d98ef4798b5","See all") ?? "See all")}</span><i class="fas fa-arrow-right" aria-hidden="true"></i></button>` : ''}</div>`;
    const touch = touchDevice();
    if (!list.length) {
      // One calm area with one action: the camera on a phone; elsewhere pick files, or drop them here.
      const action = photoAction();
      const title = touch ? (globalThis.PlatformLanguage?.htmlText("project-overview-1","m_263f95cae40350","No photos yet") ?? "No photos yet")
        : (globalThis.PlatformLanguage?.htmlText("project-overview-1","drop_photos","Drop photos here, or click to choose") ?? "Drop photos here, or click to choose");
      return `${head(0)}<div class="po1-nophotos" data-po1-drop data-po1-do="${action.do}"><span class="po1-nophotos-art" aria-hidden="true"><i class="fas ${touch ? 'fa-camera' : 'fa-cloud-arrow-up'}"></i></span><span class="po1-nophotos-title">${title}</span>${btn(action, true)}</div>`;
    }
    const shownPhotos = list.slice(0, 6);
    const n = shownPhotos.length;
    // Where the "+N" sits at each width: the last photo shown on a wide panel, the fourth on a narrower one, the third on a phone.
    const moreAt = (count) => { const at = Math.min(n, count); return list.length > at ? { index: at - 1, text: `+${list.length - at}` } : null; };
    const wide = moreAt(6), md = moreAt(4), sm = moreAt(3);
    const cells = shownPhotos.map((photo, index) => {
      const url = photoThumb(photo, index === 0);
      const more = `${wide?.index === index ? ` data-more="${wide.text}"` : ''}${md?.index === index ? ` data-more-md="${md.text}"` : ''}${sm?.index === index ? ` data-more-sm="${sm.text}"` : ''}`;
      return `<button type="button" class="po1-photo" data-po1-photo="${esc(photoKey(photo))}"${more} aria-label="${esc(first(photo.caption, photo.name) || { label:(globalThis.PlatformLanguage?.text("project-overview-1","m_9aa4740fd235ab","Photo") ?? "Photo") }.label)}">${url ? `<img src="${esc(url)}" alt="" ${index === 0 ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">` : ''}${isVideo(photo) ? '<i class="fas fa-play" aria-hidden="true"></i>' : ''}</button>`;
    });
    const action = photoAction();
    const add = ph.id === 'lost' ? '' : `<button type="button" class="po1-photo add" data-po1-do="${action.do}"${touch ? '' : ' data-po1-drop'}><i class="fas ${action.icon}" aria-hidden="true"></i><span>${esc(touch ? (globalThis.PlatformLanguage?.text("project-overview-1","m_c807a71e1c06f5","Add") ?? "Add") : action.label)}</span></button>`;
    return `${head(list.length)}<div class="po1-photos" data-n="${n}">${cells.join('')}${add}</div>`;
  }
  function askHtml(ph){
    const chips = suggestions(ph).map((s) => `<button type="button" class="po1-chip" data-po1-ask="${esc(s.message)}"><i class="fas ${s.icon}" aria-hidden="true"></i>${esc(s.label)}</button>`).join('');
    return `<form class="po1-ask-form" data-po1-ask-form><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i><input name="q" type="text" autocomplete="off" placeholder="${(globalThis.PlatformLanguage?.htmlText("project-overview-1","m_bee7df47bbf412","Ask the agent about this job…") ?? "Ask the agent about this job…")}"><button type="submit" class="po1-ask-send" aria-label="${(globalThis.PlatformLanguage?.htmlText("project-overview-1","m_3d37708ae1ab2b","Ask") ?? "Ask")}"><i class="fas fa-arrow-up" aria-hidden="true"></i></button></form>
      <div class="po1-ask-label"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("project-overview-1","m_b6af437527fa83","Ask the agent") ?? "Ask the agent")}</span></div>
      <div class="po1-chips" data-po1-chips>${chips}</div>`;
  }

  // ------------------------------------------------------------------ paint
  function shellHtml(){
    return `<div class="po1" data-project-overview-1 data-phase="${esc(phase().id)}">
      <div class="po1-inner">
        <section class="po1-hero" data-po1-region="hero" aria-live="polite"></section>
        <div class="po1-alerts" data-po1-region="alerts" role="status"></div>
        <div class="po1-mid" data-po1-mid>
          <div class="po1-tiles" data-po1-region="tiles"></div>
          <div class="po1-ask" data-po1-region="ask"${agentAvailable() ? '' : ' hidden'}></div>
        </div>
        <div class="po1-gallery" data-po1-region="photos"></div>
      </div>
    </div>`;
  }
  const keyOf = (node) => node?.dataset?.po1Tile || node?.dataset?.po1Photo || node?.dataset?.po1Alert || null;
  function patchRegion(region, html){
    if (!region) return;
    const id = region.dataset.po1Region;
    if (state.drawn[id] === html) return;
    // Keep what the person is using: a select or input with focus inside the region waits for the next refresh.
    const focused = document.activeElement;
    if (state.drawn[id] !== undefined && focused && region.contains(focused) && focused.matches?.('select, textarea, input')) return;
    state.drawn[id] = html;
    const patch = window.PlatformUI?.patchChildren;
    if (typeof patch === 'function') patch(region, html, { key:keyOf });
    else region.innerHTML = html;
  }
  function syncAgentState(){
    const shell = state.root?.querySelector('[data-project-overview-1]');
    if (!shell) return;
    const open = agentOpen();
    if (open !== shell.hasAttribute('data-agent-open')) shell.toggleAttribute('data-agent-open', open);
  }
  function paint(){
    const root = state.root;
    if (!root?.isConnected) return;
    const shell = root.querySelector('[data-project-overview-1]');
    if (!shell) return;
    const ph = phase();
    if (shell.dataset.phase !== ph.id) {
      shell.dataset.phase = ph.id;
      loadNeeded();
    }
    if (ph.id === 'lead' && ph.fresh && !scopes().length) loadLeadScopes();
    patchRegion(shell.querySelector('[data-po1-region="hero"]'), heroHtml(ph));
    patchRegion(shell.querySelector('[data-po1-region="alerts"]'), alertsHtml(ph));
    const tileList = tiles(ph);
    patchRegion(shell.querySelector('[data-po1-region="tiles"]'), tileList.map(tileHtml).join(''));
    const gallery = photosHtml(ph);
    patchRegion(shell.querySelector('[data-po1-region="photos"]'), gallery);
    if (!gallery !== shell.hasAttribute('data-bare')) shell.toggleAttribute('data-bare', !gallery);
    const ask = shell.querySelector('[data-po1-region="ask"]');
    if (ask && !ask.hidden) patchRegion(ask, askHtml(ph));
    const mid = shell.querySelector('[data-po1-mid]');
    const n = ask && !ask.hidden ? String(tileList.length) : 'solo';
    if (mid && mid.dataset.n !== n) mid.dataset.n = n;
    syncAgentState();
  }

  // ------------------------------------------------------------------ actions
  async function run(doKey, button){
    const [kind, ...rest] = String(doKey || '').split(':');
    const arg = rest.join(':');
    const pid = projectId();
    try {
      if (kind === 'ask') return askAgent(button?.dataset.po1Ask || '');
      if (kind === 'tab') return openTab(arg);
      if (kind === 'event') {
        const item = events().find((entry) => String(entry.id) === arg);
        const schedule = window.Portal?.ProjectScheduleApp;
        if (item && typeof schedule?.openScheduleDialog === 'function') return await schedule.openScheduleDialog(eventType(item) || 'sales_appointment', null, { event:item });
        return openTab('schedule');
      }
      if (kind === 'schedule') {
        const schedule = window.Portal?.ProjectScheduleApp;
        if (typeof schedule?.openScheduleDialog === 'function') return await schedule.openScheduleDialog(arg || 'sales_appointment', null, {});
        return openTab('schedule');
      }
      if (kind === 'money') {
        const navigate = window.Portal?.navigation?.navigate;
        if (typeof navigate === 'function' && pid) return navigate({ project:pid, projectTab:'money', moneyView:arg }, { source:'project-overview-1' });
        return openTab('money');
      }
      if (kind === 'photos') {
        if (arg === 'camera') {
          if (!touchDevice()) return pickPhotos();
          window.FirstMateCamera?.prestart?.();
          const opener = window.Portal?.modules?.request?.openCamera;
          return typeof opener === 'function' ? await opener() : openTab('photos');
        }
        if (arg === 'upload') return pickPhotos();
      }
      if (kind === 'docs' && arg === 'new') {
        const docsTab = window.Portal?.ProjectDocsTab;
        const opened = typeof docsTab?.openNewDocument === 'function' ? await docsTab.openNewDocument({ document_type:'proposal', choose:true }, { onFinish: () => openTab('overview_1') }) : false;
        if (!opened) openTab('docs');
        return;
      }
      if (kind === 'comms') {
        openTab('comms');
        if (arg && arg !== 'overview') requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('fm:open-project-comms', { detail:{ comms_view: arg } })));
        return;
      }
      if (kind === 'text' || kind === 'email') {
        const draft = window.Portal?.modules?.request?.openProjectContactDraft;
        if (typeof draft === 'function') return await draft(kind === 'text' ? 'sms' : 'email', arg);
        return openTab('comms');
      }
      if (kind === 'lead') return await leadAction(arg, button);
    } catch (error) {
      toast((globalThis.PlatformLanguage?.text("project-overview-1","m_a8f5c20e1ab081","That did not work") ?? "That did not work"), clean(error?.message), false);
    }
  }

  // Files picked or dropped go to the Photos app's own uploader, which works whether or not its tab was opened.
  async function addFiles(files){
    const list = [...(files || [])].filter((file) => /^(image|video)\//.test(file?.type || ''));
    if (!list.length) return;
    const tab = window.Portal?.ProjectPhotosTab;
    if (typeof tab?.invoke !== 'function') { openTab('photos'); return; }
    try { await tab.invoke('addPhotoFiles', [list]); } catch (error) { toast((globalThis.PlatformLanguage?.text("project-overview-1","m_54aaa12d846ca5","Those photos could not be added") ?? "Those photos could not be added"), clean(error?.message), false); }
    paint();
  }
  function pickPhotos(){
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = 'image/*,video/*';
    input.addEventListener('change', () => { addFiles(input.files); }, { once:true });
    input.click();
  }

  // A new lead: start the scope it needs (the scopes API, as the lead's own controls do) or close it as not a lead.
  async function leadAction(which, button){
    const box = button?.closest('[data-po1-next]');
    const buttons = box ? [...box.querySelectorAll('button, select')] : [];
    if (which === 'start') {
      const templateId = clean(box?.querySelector('[data-po1-lead-scope]')?.value);
      if (!templateId) return;
      buttons.forEach((b) => { b.disabled = true; });
      try {
        await window.PlatformAPI.scopes.startOnProject(orgId(), projectId(), templateId);
        toast((globalThis.PlatformLanguage?.text("project-overview-1","m_6b61c26ff08827","Scope started") ?? "Scope started"), '', true);
      } finally { buttons.forEach((b) => { b.disabled = false; }); }
    } else {
      const reason = await Promise.resolve(window.prompt((globalThis.PlatformLanguage?.text("project-overview-1","m_3c382d0805c91e","Why is this not a lead? For example: wrong number, spam, existing customer.") ?? "Why is this not a lead? For example: wrong number, spam, existing customer."), 'not_a_lead'));
      if (reason === null || reason === undefined) return;
      buttons.forEach((b) => { b.disabled = true; });
      try {
        await window.PlatformAPI.work.markProjectLost(orgId(), projectId(), { reason: clean(reason) || 'not_a_lead' });
        toast((globalThis.PlatformLanguage?.text("project-overview-1","m_ad91ad4fb58e18","Closed as not a lead") ?? "Closed as not a lead"), '', true);
      } finally { buttons.forEach((b) => { b.disabled = false; }); }
    }
    const result = await window.PlatformAPI?.projects?.get?.(orgId(), projectId()).catch(() => null);
    const data = result?.document?.data;
    if (data) callHost('setProject', { ...project(), lifecycle: data.lifecycle, work_projection: data.work_projection });
    window.dispatchEvent(new CustomEvent('fm:work:updated', { detail:{ project_id: projectId() } }));
    paint();
  }

  function bind(root){
    if (state.bound === root) return;
    state.bound = root;
    root.addEventListener('click', (event) => {
      const target = event.target;
      const doer = target.closest?.('[data-po1-do]');
      if (doer && !doer.disabled) { event.preventDefault(); run(doer.dataset.po1Do, doer); return; }
      const ask = target.closest?.('[data-po1-ask]');
      if (ask) { event.preventDefault(); askAgent(ask.dataset.po1Ask); return; }
      if (target.closest?.('[data-po1-photo]')) openTab('photos');
    });
    // The empty photos area takes dropped files.
    const zoneOf = (event) => event.target.closest?.('[data-po1-drop]') || null;
    const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
    root.addEventListener('dragover', (event) => {
      const zone = zoneOf(event);
      if (!zone || !hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      if (!zone.hasAttribute('data-drag')) zone.setAttribute('data-drag', '');
    });
    root.addEventListener('dragleave', (event) => {
      const zone = zoneOf(event);
      if (zone && !zone.contains(event.relatedTarget)) zone.removeAttribute('data-drag');
    });
    root.addEventListener('drop', (event) => {
      const zone = zoneOf(event);
      if (!zone) return;
      event.preventDefault();
      zone.removeAttribute('data-drag');
      addFiles(event.dataTransfer?.files);
    });
    root.addEventListener('submit', (event) => {
      const form = event.target.closest?.('[data-po1-ask-form]');
      if (!form) return;
      event.preventDefault();
      const input = form.querySelector('input[name="q"]');
      const text = clean(input?.value);
      if (input) input.value = '';
      askAgent(text);
    });
  }

  // Other apps say when their data changed; only the source they name is read again.
  const WINDOW_EVENTS = {
    'fm:project-schedule:changed': [], 'fm:calendar:refresh': [],
    'fm:money:invoice-made': ['money'], 'fm:payments-setup-updated': ['money'],
    'fm:documents:refresh': ['docs', 'checklists'],
    'fm:photos:changed': [], 'fm:project-media-upload-resolved': [],
    'fm:work:updated': [], 'fm:projects:refresh': ['money'],
    'fm:comms:setup-changed': ['comms']
  };
  let listening = false;
  function onWindowEvent(event){
    if (!state.root?.isConnected) return;
    const names = WINDOW_EVENTS[event.type] || [];
    if (names.length) refreshSoon(names);
    clearTimeout(state.timers.paint);
    state.timers.paint = setTimeout(paint, 120);
  }
  function listen(){
    if (listening) return;
    listening = true;
    Object.keys(WINDOW_EVENTS).forEach((type) => window.addEventListener(type, onWindowEvent));
  }
  function unlisten(){
    if (!listening) return;
    listening = false;
    Object.keys(WINDOW_EVENTS).forEach((type) => window.removeEventListener(type, onWindowEvent));
  }
  function startPolling(){
    if (state.poll || !window.PlatformAttention?.every) return;
    state.poll = window.PlatformAttention.every(POLL_MS, () => { if (isSeen()) { loadNeeded(); paint(); } });
  }
  function stopPolling(){ state.poll?.stop?.(); state.poll = null; }
  // The Agent tray docking beside the panel changes its width: that is when the question box steps aside.
  function watchWidth(root){
    if (state.resize || typeof ResizeObserver !== 'function') return;
    let last = 0;
    state.resize = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect?.width || 0);
      if (width === last) return;
      last = width;
      syncAgentState();
    });
    state.resize.observe(root);
  }

  // ------------------------------------------------------------------ lifecycle
  function panelHtml(){ injectCss(); return shellHtml(); }

  function mount(context = {}){
    injectCss();
    state.host = context.projectWorkspace || context.host?.projectWorkspace || context.host || state.host;
    const root = context.panelRoot || context.roots?.main || state.root;
    if (!root) return api;
    const pid = projectId();
    if (pid !== state.projectId) {
      state.projectId = pid;
      state.data = {};
      state.drawn = {};
      state.photoSrc.clear();
      state.leadScopes = null;
    }
    if (state.root !== root || !root.querySelector('[data-project-overview-1]')) {
      state.root = root;
      state.drawn = {};
      state.resize?.disconnect();
      state.resize = null;
      if (!root.querySelector('[data-project-overview-1]')) root.innerHTML = shellHtml();
    }
    bind(root);
    listen();
    startPolling();
    watchWidth(root);
    paint();
    loadNeeded();
    return api;
  }
  function activate(context = {}){ return mount(context); }
  function reset(){
    stopPolling();
    unlisten();
    state.resize?.disconnect();
    state.resize = null;
    Object.values(state.timers).forEach(clearTimeout);
    state.timers = {};
    state.data = {};
    state.drawn = {};
    state.projectId = '';
    state.photoSrc.clear();
    state.leadScopes = null;
  }
  // What the overview shows right now, for a test or an agent that wants the same at-a-glance read.
  function context(){
    const ph = phase();
    const next = state.root?.isConnected ? nextStep(ph) : null;
    return { mounted: !!state.root?.isConnected, projectId: state.projectId, phase: ph.id, next: next ? { title: next.title, subtitle: next.subtitle } : null, loaded: Object.keys(state.data).filter(loaded), tiles: [...(state.root?.querySelectorAll('[data-po1-tile]') || [])].map((node) => node.dataset.po1Tile) };
  }

  const api = { mount, activate, reset, destroy: reset, unmount: reset, refresh(){ loadNeeded(); paint(); }, askAgent, context };
  window.FirstMateProjectOverview1 = api;

  runtime.registerApp({
    id: 'project.overview_1',
    kind: 'project_modal_app',
    title: (globalThis.PlatformLanguage?.text("project-overview-1","m_d16d521f3e4c9f","Overview 1") ?? "Overview 1"),
    label: (globalThis.PlatformLanguage?.text("project-overview-1","m_d16d521f3e4c9f","Overview 1") ?? "Overview 1"),
    icon: 'fa-gauge-high',
    order: 11,
    visible: true,
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    panelHtml,
    mount
  });
})();
