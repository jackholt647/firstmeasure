/* public/libraries/apps/project-overview-3/app.js
 * Overview 3 (GP-503, round two GP-542): one of three competing redesigns of the project window's Overview tab.
 *
 * Where the project is up to, at a glance. The project details column already shows the contact, the address and
 * the measurements, so this tab shows none of that. It shows:
 *   - the journey: Lead, Sold, Scheduled, In progress, Done, read from the project's scopes and schedule, with one
 *     short headline for where it is now and the one thing to do next (a big button) beside a few one-tap shortcuts;
 *   - at most two warnings that need someone today (an overdue invoice, a customer waiting for a reply);
 *   - three picture-like tiles chosen for the stage (a lead sees its visit, proposal and last contact; a sold job its
 *     booking, materials and money; a job in progress today's work and its checklists; a finished one what is left
 *     to collect), and the photos once there are any.
 * What does not matter yet is not shown. Every tile opens the app that owns it; quick actions use that app's own
 * dialog. Two agent suggestions for the stage go to the project's Agent tray.
 *
 * Rules kept: data is read through the owning apps' APIs; a background refresh patches what changed
 * (PlatformUI.patchChildren, incremental-refresh.md); the only poll runs through PlatformAttention.every; updates
 * ride the page's one realtime stream (PlatformRealtime.subscribe). The original Overview (project-map/app.js) and
 * the report order's map (#rMap, Portal.modules.projectMap) are not touched.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  const CSS_ID = 'po3-css';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clean = (value) => String(value ?? '').trim();
  // Fills {name} placeholders the language runtime did not (no runtime, or no catalog entry yet).
  const fill = (text, values) => String(text ?? '').replace(/\{(\w+)\}/g, (whole, name) => (name in values ? String(values[name]) : whole));
  const array = (value) => Array.isArray(value) ? value : [];
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const first = (...values) => { for (const v of values) { if (v && typeof v === 'object') continue; const s = clean(v); if (s) return s; } return ''; };
  const toast = (message, detail = '', ok = true) => (window.Portal?.ui?.showToast || window.PlatformUI?.showToast || (() => {}))(message, detail, ok);
  const icon = (name) => `<i class="fas ${esc(name)}" aria-hidden="true"></i>`;

  const state = {
    root: null,
    host: null,
    model: null,
    context: null,
    projectKey: '',
    poll: null,
    stopRealtime: null,
    loads: {},
    data: {},
    drawn: new Map(),
    dirty: new Set(),
    refreshTimer: 0,
    agentObserver: null,
    agentOpen: false,
    agentWorking: false,
    turnObserver: null,
    turnWaiting: false,
    refreshed: false,
    listening: false,
    stale: false,
    destroyed: false
  };

  /* ---------- host and project ---------- */

  function callHost(name, ...args){
    const fn = state.host && state.host[name];
    try { return typeof fn === 'function' ? fn(...args) : undefined; } catch (_) { return undefined; }
  }
  function windowProject(){
    const hosted = callHost('getProject');
    if (hosted) return hosted;
    return state.model?.state?.activeBaseProject || window.activeBaseProject || state.context?.project || {};
  }
  // The window's copy, or the stored project once a refresh read it again (the agent or someone else may have
  // scheduled or moved it since the window opened).
  function project(){
    const win = windowProject();
    const stored = state.data.project?.ok ? object(state.data.project.value) : null;
    return stored && Object.keys(stored).length ? { ...win, ...stored } : win;
  }
  function orgId(){
    const cfg = window.Portal?.cfg || window.__APP || {};
    return clean(state.context?.orgId || cfg.userOrgId || cfg.orgId || window.__APP?.userOrgId);
  }
  function projectId(p = windowProject()){ return first(p?.platform_project_id, p?.base_project_id, p?.id, state.context?.projectId); }
  function flag(group, key, fallback){
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    try {
      if (!flags?.current?.()) return fallback;
      if (flags.has?.(group, key)) return true;
      const value = flags.value?.(group, key, undefined);
      return typeof value === 'boolean' ? value : fallback;
    } catch (_) { return fallback; }
  }
  // An organization switch, as the window tells its apps (host call or context), else the app flags.
  function enabled(hostName, contextName, group, key, fallback){
    const hosted = callHost(hostName);
    if (hosted !== undefined) return !!hosted;
    const fromContext = state.context?.[contextName];
    if (typeof fromContext === 'boolean') return fromContext;
    return flag(group, key, fallback);
  }
  function doc(){ return state.root?.ownerDocument || document; }
  // Which tabs this window has: a tile opens a tab only when the person has it.
  function tabIds(){ return new Set([...doc().querySelectorAll('.r-tabbar [data-tab], #rProjectViewerTabs [data-tab]')].map((b) => b.dataset.tab)); }
  function hasTab(tab){ return tabIds().has(tab); }
  function openTab(tab){
    if (!tab) return;
    // An app that is not pinned opens as the view editor opens it: a tab while it is open.
    const go = window.setActivePreviewTab;
    if (typeof go === 'function') { try { go(tab, { history: 'push', source: hasTab(tab) ? 'project-tab' : 'view-editor' }); return; } catch (_) {} }
    callHost('setActivePreviewTab', tab);
  }
  function hasTray(key){ return !!doc().querySelector(`.fm-project-tray-tabs [data-tray="${key}"]`); }
  function openTray(key){ window.dispatchEvent(new CustomEvent('fm:project-trays:select', { detail: { key } })); }

  /* ---------- formatting ---------- */

  function money(cents, currency){
    const n = Number(cents);
    if (!Number.isFinite(n)) return '';
    try { return new Intl.NumberFormat(undefined, { style:'currency', currency: clean(currency) || 'USD', maximumFractionDigits: Math.abs(n) >= 100000 ? 0 : 2 }).format(n / 100); }
    catch (_) { return `$${(n / 100).toFixed(2)}`; }
  }
  function toDate(value){
    if (!value) return null;
    const d = value instanceof Date ? value : new Date(value);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  function dayDiff(date){
    const a = new Date(); a.setHours(0,0,0,0);
    const b = new Date(date); b.setHours(0,0,0,0);
    return Math.round((b - a) / 86400000);
  }
  function dayLabel(value){
    const d = toDate(value);
    if (!d) return '';
    return d.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year:'numeric' } : {}) });
  }
  function timeLabel(value){
    const d = toDate(value);
    if (!d || (d.getHours() === 0 && d.getMinutes() === 0)) return '';
    return d.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });
  }
  // "Today", "Tomorrow", "In 3 days", "2 days ago".
  function relDay(value){
    const d = toDate(value);
    if (!d) return '';
    const diff = dayDiff(d);
    if (diff === 0) return (globalThis.PlatformLanguage?.text("project-overview-3", "today", "Today") ?? "Today");
    if (diff === 1) return (globalThis.PlatformLanguage?.text("project-overview-3", "tomorrow", "Tomorrow") ?? "Tomorrow");
    if (diff === -1) return (globalThis.PlatformLanguage?.text("project-overview-3", "yesterday", "Yesterday") ?? "Yesterday");
    if (diff > 1) return ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "in_days", "In {n} days", v) ?? "In {n} days", v))({ n: diff });
    return ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "days_ago_long", "{n} days ago", v) ?? "{n} days ago", v))({ n: -diff });
  }
  function agoLabel(value){
    const d = toDate(value);
    if (!d) return '';
    const s = Math.round((Date.now() - d.getTime()) / 1000);
    if (s < 60) return (globalThis.PlatformLanguage?.text("project-overview-3", "just_now", "Just now") ?? "Just now");
    if (s < 3600) return ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "min_ago", "{n}m ago", v) ?? "{n}m ago", v))({ n: Math.floor(s / 60) });
    if (s < 86400) return ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "hours_ago", "{n}h ago", v) ?? "{n}h ago", v))({ n: Math.floor(s / 3600) });
    if (s < 86400 * 7) return ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "days_ago", "{n}d ago", v) ?? "{n}d ago", v))({ n: Math.floor(s / 86400) });
    return dayLabel(d);
  }

  /* ---------- styles ---------- */

  function injectCss(){
    if (document.getElementById(CSS_ID)) return;
    const style = document.createElement('style');
    style.id = CSS_ID;
    style.textContent = `
/* Every accent is the organization's brand colour (--primary from the portal's branding) or a tint of it; stages
   differ by position and state, never by hue. Green, amber and red appear only as small status marks. */
.po3{--po3-c:var(--primary,#d93025);--po3-rgb:var(--primary-rgb,217,48,37);--po3-text:var(--primary-readable,color-mix(in srgb,var(--po3-c) 82%,#000));
  --po3-ink:#101828;--po3-sub:#667085;--po3-faint:#98a2b3;--po3-line:#eaecf0;--po3-pic:clamp(52px,7vh,80px);
  height:100%;min-height:0;overflow:auto;display:flex;flex-direction:column;background:#fff;color:var(--po3-ink);font-size:14px;line-height:1.35;box-sizing:border-box;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;container-type:inline-size;container-name:po3}
.po3 *,.po3 *::before,.po3 *::after{box-sizing:border-box}
.po3 button{font:inherit;color:inherit;margin:0}
/* The page fills the panel: the hero and tiles take what they need, the photos take the rest. */
/* .po3 is a column of definite height, so the wrap's grown height is definite and the photo rows can share it. */
.po3-wrap{flex:1 0 auto;width:100%;max-width:1280px;margin:0 auto;padding:20px 24px 24px;display:flex;flex-direction:column;gap:16px}
.po3-wrap>[data-po3-region]{flex:none}
.po3-wrap>[data-po3-region=photos]{flex:1 1 0;display:flex;flex-direction:column;min-height:0}
.po3-wrap>[data-po3-region=photos]:empty{display:none}
/* Hero: the journey, where it is now, and what to do next */
.po3-hero{position:relative;border-radius:22px;padding:22px 24px 18px;background:linear-gradient(135deg,rgba(var(--po3-rgb),.13) 0%,rgba(var(--po3-rgb),.05) 62%,#fff 100%);border:1px solid rgba(var(--po3-rgb),.18);overflow:hidden}
.po3-hero::after{content:"";position:absolute;right:-60px;top:-80px;width:260px;height:260px;border-radius:50%;background:radial-gradient(circle,rgba(var(--po3-rgb),.14),transparent 70%);pointer-events:none}
.po3-journey{position:relative;z-index:1;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));margin:0 0 20px;padding:0;list-style:none}
.po3-step{position:relative;display:flex;flex-direction:column;align-items:center;gap:7px;min-width:0}
.po3-step::before{content:"";position:absolute;top:17px;right:50%;width:100%;height:4px;border-radius:4px;background:#e4e7ec;z-index:0}
.po3-step:first-child::before{display:none}
.po3-step.is-past::before,.po3-step.is-now::before{background:var(--po3-c)}
.po3-dot{position:relative;z-index:1;width:38px;height:38px;border-radius:50%;display:grid;place-items:center;background:#fff;border:2px solid #e4e7ec;color:#98a2b3;font-size:14px}
.po3-step.is-past .po3-dot{background:var(--po3-c);border-color:var(--po3-c);color:#fff;font-size:13px}
.po3-step.is-now .po3-dot{width:46px;height:46px;margin-top:-4px;margin-bottom:-4px;background:var(--po3-c);border-color:#fff;color:#fff;font-size:18px;box-shadow:0 0 0 5px rgba(var(--po3-rgb),.22),0 6px 16px rgba(var(--po3-rgb),.35)}
.po3-step-name{font-size:12px;font-weight:600;color:var(--po3-faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.po3-step.is-past .po3-step-name{color:var(--po3-sub)}
.po3-step.is-now .po3-step-name{color:var(--po3-text);font-weight:700}
.po3-hero.is-closed{background:#f9fafb;border-color:var(--po3-line)}
.po3-hero.is-closed::after{display:none}
.po3-hero.is-closed .po3-journey{opacity:.45;filter:grayscale(1)}
.po3-now{position:relative;z-index:1;display:flex;align-items:center;gap:20px;flex-wrap:wrap}
.po3-now-text{flex:1 1 280px;min-width:0}
.po3-now-text h2{margin:0;font-size:26px;line-height:1.15;font-weight:750;letter-spacing:-.02em;color:var(--po3-ink)}
.po3-now-text p{margin:6px 0 0;font-size:15px;color:#475467}
.po3-scope{display:inline-flex;align-items:center;gap:7px;margin-top:10px;max-width:100%;height:26px;padding:0 11px 0 9px;border-radius:999px;background:rgba(255,255,255,.75);border:1px solid rgba(16,24,40,.06);font-size:12px;font-weight:600;color:#344054;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.po3-scope>b{flex:none;width:8px;height:8px;border-radius:50%;background:var(--po3-c)}
.po3-scope>span{overflow:hidden;text-overflow:ellipsis}
.po3-scope:hover{background:#fff}
.po3-do{flex:0 1 auto;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.po3-go{display:inline-flex;align-items:center;gap:10px;height:48px;padding:0 22px 0 18px;border:0;border-radius:14px;background:var(--po3-c);color:#fff!important;font-size:15px!important;font-weight:700;cursor:pointer;white-space:nowrap;box-shadow:0 6px 18px rgba(var(--po3-rgb),.32);transition:transform .12s,box-shadow .12s,filter .12s}
.po3-go>i{font-size:16px}
.po3-go:hover{filter:brightness(.94);transform:translateY(-1px)}
.po3-go:active{transform:none}
.po3-go:disabled{opacity:.55;cursor:default;transform:none}
.po3 button:focus-visible,.po3-photos:focus-visible{outline:3px solid rgba(var(--po3-rgb),.45);outline-offset:2px}
.po3-quick{width:44px;height:44px;border-radius:50%;border:1px solid rgba(var(--po3-rgb),.2);background:#fff;color:var(--po3-text)!important;display:grid;place-items:center;font-size:16px;cursor:pointer;transition:transform .12s,background .12s,border-color .12s}
.po3-quick:hover{background:rgba(var(--po3-rgb),.08);border-color:rgba(var(--po3-rgb),.4);transform:translateY(-1px)}
.po3-lead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.po3-lead select{height:48px;min-width:0;max-width:240px;border:1px solid rgba(16,24,40,.12);border-radius:14px;background:#fff;font:inherit;font-size:14px;padding:0 12px;color:var(--po3-ink)}
.po3-link{border:0;background:none;padding:4px 2px;font-size:13px!important;font-weight:600;color:var(--po3-sub)!important;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
.po3-ask{position:relative;z-index:1;display:flex;align-items:center;gap:8px;margin-top:18px;padding-top:14px;border-top:1px solid rgba(var(--po3-rgb),.14);overflow-x:auto;scrollbar-width:none;touch-action:pan-x pan-y}
.po3-ask::-webkit-scrollbar{display:none}
.po3-ask-mark{flex:none;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:var(--po3-c);color:#fff;font-size:12px}
.po3-chip{flex:none;display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 14px;border-radius:999px;border:1px solid rgba(var(--po3-rgb),.22);background:rgba(255,255,255,.85);font-size:13px!important;font-weight:600;color:var(--po3-text)!important;cursor:pointer;white-space:nowrap}
.po3-chip:hover{background:rgba(var(--po3-rgb),.07);border-color:rgba(var(--po3-rgb),.45)}
.po3-working{flex:none;display:none;align-items:center;gap:8px;height:32px;padding:0 12px;border-radius:999px;background:rgba(var(--po3-rgb),.08);color:var(--po3-text);font-size:13px;font-weight:600;white-space:nowrap}
.po3-working>b{width:8px;height:8px;border-radius:50%;background:var(--po3-c);animation:po3pulse 1.1s ease-in-out infinite}
.po3[data-agent-working=true] .po3-working{display:inline-flex}
.po3[data-agent-working=true] .po3-chip{display:none}
@keyframes po3pulse{0%,100%{opacity:.35;transform:scale(.8)}50%{opacity:1;transform:scale(1)}}
/* Warnings: only what needs someone today. A neutral bar; the small round mark carries the colour. */
.po3-alerts{display:flex;flex-direction:column;gap:8px}
.po3-alerts:empty{display:none}
.po3-alert{display:flex;align-items:center;gap:12px;min-height:52px;padding:8px 10px 8px 12px;border-radius:14px;background:#fff;border:1px solid var(--po3-line);color:var(--po3-ink);box-shadow:0 1px 2px rgba(16,24,40,.04)}
.po3-alert>i{flex:none;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;background:#fef0c7;color:#b54708;font-size:13px}
.po3-alert.bad>i{background:#fee4e2;color:#b42318}
.po3-alert>span{flex:1 1 auto;min-width:0;font-weight:600;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-alert>button{flex:none;height:34px;padding:0 14px;border-radius:10px;border:0;background:rgba(var(--po3-rgb),.1);font-size:13px!important;font-weight:700;color:var(--po3-text)!important;cursor:pointer}
.po3-alert>button:hover{background:rgba(var(--po3-rgb),.17)}
/* Tiles: one picture each, all in the brand colour; taller when the window is */
.po3-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px}
.po3-tile{--t:var(--po3-c);position:relative;min-width:0;min-height:clamp(160px,calc(19vh - 4px),206px);display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:18px 18px 16px;border-radius:20px;background:linear-gradient(180deg,rgba(var(--po3-rgb),.045),#fff 60%);border:1px solid var(--po3-line);overflow:hidden;transition:border-color .15s,box-shadow .15s,transform .15s}
.po3-tile::before{content:"";position:absolute;inset:0 0 auto 0;height:4px;background:var(--t);opacity:.85}
.po3-tile:hover{border-color:rgba(var(--po3-rgb),.35);box-shadow:0 8px 24px rgba(16,24,40,.07);transform:translateY(-1px)}
.po3-hit{position:absolute;inset:0;z-index:1;border:0;background:transparent;border-radius:20px;cursor:pointer;padding:0}
.po3-tile-top{display:flex;align-items:center;justify-content:space-between;width:100%;gap:10px;margin-bottom:12px;min-height:var(--po3-pic)}
.po3-badge{width:var(--po3-pic);height:var(--po3-pic);border-radius:calc(var(--po3-pic) * .3);display:grid;place-items:center;background:rgba(var(--po3-rgb),.11);color:var(--po3-c);font-size:calc(var(--po3-pic) * .4);flex:none}
.po3-tile-text{display:flex;flex-direction:column;gap:3px;min-width:0;max-width:100%}
.po3-tile-big{font-size:22px;font-weight:750;letter-spacing:-.01em;line-height:1.15;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-tile-label{font-size:13.5px;color:var(--po3-sub);max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-tile-act{position:relative;z-index:2;align-self:flex-start;display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 13px;border-radius:10px;border:0;background:rgba(var(--po3-rgb),.1);color:var(--po3-text)!important;font-size:13px!important;font-weight:700;cursor:pointer;white-space:nowrap}
.po3-tile-act:hover{background:rgba(var(--po3-rgb),.18)}
.po3-tile-acts{position:relative;z-index:2;margin-top:auto;padding-top:12px;display:flex;gap:8px;flex-wrap:wrap}
.po3-tile-acts .po3-tile-act{margin:0}
.po3-tile.is-empty{background:#fcfcfd;border-style:dashed;border-color:#d0d5dd}
.po3-tile.is-empty::before{display:none}
.po3-tile.is-empty .po3-tile-big{color:#475467}
.po3-tile.is-loading .po3-tile-big,.po3-tile.is-loading .po3-tile-label{color:transparent;background:#f2f4f7;border-radius:8px;min-width:60%}
.po3-tile.is-loading .po3-tile-label{min-width:40%}
/* Tile pictures */
.po3-cal{width:var(--po3-pic);border-radius:14px;overflow:hidden;background:#fff;border:1px solid rgba(var(--po3-rgb),.25);text-align:center;box-shadow:0 2px 6px rgba(16,24,40,.06);flex:none}
.po3-cal>small{display:block;font-size:10.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#fff;background:var(--t);padding:3px 0}
.po3-cal>strong{display:block;font-size:calc(var(--po3-pic) * .4);font-weight:750;padding:2px 0 4px;line-height:1.2}
.po3-ringwrap{position:relative;width:var(--po3-pic);height:var(--po3-pic);flex:none}
.po3-ring{width:100%;height:100%;display:block}
.po3-ring circle{fill:none;stroke-width:7}
.po3-ring .bg{stroke:rgba(var(--po3-rgb),.13)}
.po3-ring .fg{stroke:var(--t);stroke-linecap:round;transition:stroke-dasharray .5s ease}
.po3-ringwrap>span{position:absolute;inset:0;display:grid;place-items:center;font-size:calc(var(--po3-pic) * .22);font-weight:750;color:var(--po3-text)}
.po3-pips{display:flex;align-items:center;gap:5px}
.po3-pips>i{width:22px;height:7px;border-radius:7px;background:rgba(var(--po3-rgb),.14)}
.po3-pips>i.on{background:var(--t)}
.po3-pill{display:inline-flex;align-items:center;height:24px;padding:0 10px;border-radius:999px;font-size:12px;font-weight:700;background:#fffaeb;color:#b54708;white-space:nowrap}
.po3-pill.good{background:#ecfdf3;color:#067647}
.po3-pill.bad{background:#fef3f2;color:#b42318}
.po3-faces{display:flex;flex:none}
.po3-faces>i{width:calc(var(--po3-pic) * .7);height:calc(var(--po3-pic) * .7);border-radius:50%;display:grid;place-items:center;color:#fff;font-style:normal;font-size:13px;font-weight:750;border:3px solid #fff;margin-left:-10px;background:var(--po3-c)}
.po3-faces>i:nth-child(2){background:color-mix(in srgb,var(--po3-c) 78%,#000)}
.po3-faces>i:nth-child(3){background:color-mix(in srgb,var(--po3-c) 60%,#000)}
.po3-faces>i:first-child{margin-left:0}
/* Photos: they take the rest of the panel. The newest is large; the others fill two rows beside it. */
.po3-photos{flex:1 1 0;display:flex;flex-direction:column;gap:10px;min-height:0}
.po3-photos-head{flex:none;display:flex;align-items:center;gap:10px;min-height:34px}
.po3-photos-head>button.po3-title{border:0;background:none;padding:0;font-size:15px!important;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:8px}
.po3-photos-head>button.po3-title>i{color:var(--po3-c)}
.po3-photos-head>button.po3-title small{font-size:13px;font-weight:600;color:var(--po3-faint)}
.po3-photos-head>.po3-tile-act{margin-left:auto}
.po3-gallery{flex:1 1 0;min-height:clamp(200px,28vh,480px);display:grid;grid-template-rows:repeat(2,minmax(0,1fr));grid-auto-flow:column dense;grid-auto-columns:minmax(0,1fr);gap:10px}
.po3-photo{position:relative;min-height:0;border-radius:16px;overflow:hidden;background:#f2f4f7;border:0;padding:0;cursor:pointer}
.po3-photo.is-big{grid-row:span 2;grid-column:span 2}
.po3-photo.is-tall{grid-row:span 2}
.po3-photo img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block;transition:transform .25s}
.po3-photo:hover img{transform:scale(1.03)}
.po3-photo>em{position:absolute;inset:0;display:grid;place-items:center;background:rgba(var(--po3-rgb),.72);color:#fff;font-style:normal;font-size:20px;font-weight:750}
.po3-photo>.po3-play{position:absolute;right:8px;bottom:8px;width:26px;height:26px;border-radius:50%;display:grid;place-items:center;background:var(--po3-c);color:#fff;font-size:10px}
.po3-gallery.is-loading{background:linear-gradient(180deg,#f9fafb,#fff);border-radius:18px}
.po3-gallery.is-drop .po3-drop,.po3-gallery.is-drop .po3-photo{outline:3px dashed rgba(var(--po3-rgb),.6);outline-offset:-3px}
/* No photos yet: one calm area with one action (the camera on a phone, pick or drop files elsewhere) */
.po3-drop{grid-row:1 / -1;grid-column:1 / -1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;border-radius:20px;border:2px dashed rgba(var(--po3-rgb),.3);background:radial-gradient(ellipse at 50% 40%,rgba(var(--po3-rgb),.08),rgba(var(--po3-rgb),.02) 70%);color:var(--po3-text)!important;cursor:pointer;padding:20px;transition:background .15s,border-color .15s}
.po3-drop:hover{border-color:rgba(var(--po3-rgb),.55);background:radial-gradient(ellipse at 50% 40%,rgba(var(--po3-rgb),.13),rgba(var(--po3-rgb),.03) 70%)}
.po3-drop-pic{width:clamp(64px,10vh,104px);height:clamp(64px,10vh,104px);border-radius:50%;display:grid;place-items:center;background:var(--po3-c);color:#fff;font-size:clamp(24px,3.6vh,38px);box-shadow:0 0 0 10px rgba(var(--po3-rgb),.1),0 10px 24px rgba(var(--po3-rgb),.28)}
.po3-drop>b{font-size:15px;font-weight:700}
.po3-drop>small{margin-top:-10px;font-size:13px;font-weight:500;color:var(--po3-sub)}
/* Narrower: the agent beside the tab, or a small window */
@container po3 (max-width:820px){
  .po3-wrap{padding:16px 16px 20px;gap:14px}
  .po3-hero{padding:18px 18px 14px}
  .po3-now-text h2{font-size:22px}
  .po3-gallery>.po3-photo:nth-child(n+6){display:none}
  .po3-photo>em{display:none}
}
@container po3 (max-width:700px){
  .po3-tiles{grid-template-columns:minmax(0,1fr);gap:10px}
  .po3-tile{min-height:0;flex-direction:row;align-items:center;gap:14px;padding:14px 16px;border-radius:16px;--po3-pic:48px}
  .po3-tile::before{inset:0 auto 0 0;width:4px;height:auto}
  .po3-tile-top{width:auto;margin:0;padding:0;min-height:0;flex:none}
  .po3-tile-top>:not(:first-child){display:none}
  .po3-tile-text{flex:1 1 auto}
  .po3-tile-big{font-size:19px}
  .po3-tile-acts{margin:0;padding:0;flex:none}
}
@container po3 (max-width:560px){
  .po3-wrap{padding:12px 12px 16px;gap:12px}
  .po3-hero{border-radius:18px;padding:16px 14px 12px}
  .po3-journey{margin-bottom:16px}
  .po3-dot{width:30px;height:30px;font-size:12px}
  .po3-step::before{top:13px;height:3px}
  .po3-step.is-now .po3-dot{width:38px;height:38px;font-size:15px}
  .po3-step-name{font-size:10.5px}
  .po3-now{gap:14px}
  .po3-now-text{flex-basis:100%}
  .po3-now-text h2{font-size:21px}
  .po3-now-text p{font-size:14px}
  .po3-do{width:100%}
  .po3-go{flex:1 1 auto;justify-content:center}
  .po3-lead{width:100%}.po3-lead select{flex:1 1 auto;max-width:none}
  .po3-tile{padding:12px 14px;gap:12px}
  .po3-tile-big{font-size:18px}
  .po3-gallery{min-height:200px;gap:6px}
  .po3-gallery>.po3-photo:nth-child(n+4){display:none}
  .po3-photo{border-radius:12px}
}
@container po3 (max-width:380px){.po3-tile-acts .po3-tile-act{padding:0 11px}.po3-tile-acts .po3-tile-act>span{display:none}}
@media (prefers-reduced-motion:reduce){.po3 *{transition:none!important;animation:none!important}}
`;
    document.head.append(style);
  }

  /* ---------- data: what the window holds ---------- */

  function events(){
    const p = project();
    const list = array(p?.events).length ? p.events : array(p?.schedule_events).length ? p.schedule_events : array(p?.appointments);
    return list.filter(Boolean);
  }
  function eventStart(e){
    try { const d = window.PlatformScheduling?.eventStart?.(e); if (d instanceof Date && Number.isFinite(d.getTime())) return d; } catch (_) {}
    return toDate(e?.start_at || e?.start || e?.starts_at || e?.scheduled_at);
  }
  function eventEnd(e){
    try { const d = window.PlatformScheduling?.eventEnd?.(e); if (d instanceof Date && Number.isFinite(d.getTime())) return d; } catch (_) {}
    return toDate(e?.end_at || e?.end) || eventStart(e);
  }
  function eventScheduled(e){
    try { if (typeof window.PlatformScheduling?.eventIsScheduled === 'function') return window.PlatformScheduling.eventIsScheduled(e); } catch (_) {}
    return !['unscheduled','cancelled','canceled'].includes(clean(e?.status).toLowerCase()) && !!eventStart(e);
  }
  function eventIsAppointment(e){
    const s = clean(e?.event_type_default_id || e?.event_type_id || e?.type_id || e?.type || e?.mapped_type?.id).toLowerCase();
    return /appoint|sales|consult|estimate|inspect/.test(s);
  }
  function eventWho(e){
    const users = array(e?.assigned_users).map((u) => first(u?.name, u?.email)).filter(Boolean);
    if (users.length) return users;
    return array(e?.resource_refs).filter((r) => ['organization_user', 'resource_group', 'organization_connection'].includes(r?.kind) && r.role !== 'operator').map((r) => first(r?.name, r?.label)).filter(Boolean);
  }
  function eventTitle(e){ return first(e?.title, e?.name, e?.mapped_type?.label, eventIsAppointment(e) ? (globalThis.PlatformLanguage?.text("project-overview-3", "appointment", "Appointment") ?? "Appointment") : (globalThis.PlatformLanguage?.text("project-overview-3", "work", "Work") ?? "Work")); }
  function schedule(){
    const now = Date.now();
    const all = events().filter((e) => !clean(e.parent_event_id) && eventScheduled(e))
      .map((e) => ({ e, start: eventStart(e), end: eventEnd(e), appt: eventIsAppointment(e) }))
      .filter((x) => x.start).sort((a, b) => a.start - b.start);
    const work = all.filter((x) => !x.appt);
    const appts = all.filter((x) => x.appt);
    return {
      current: work.find((x) => x.start.getTime() <= now && x.end.getTime() >= now) || null,
      nextWork: work.find((x) => x.start.getTime() > now) || null,
      lastWork: [...work].reverse().find((x) => x.end.getTime() < now) || null,
      workDays: work,
      nextAppt: appts.find((x) => x.end.getTime() >= now) || null,
      lastAppt: [...appts].reverse().find((x) => x.end.getTime() < now) || null
    };
  }
  function customerFirst(){
    const p = project();
    const contact = array(p.contacts).find((c) => c?.primary) || array(p.contacts)[0] || {};
    return first(contact.first_name, clean(contact.name).split(/\s+/)[0], clean(p.customer_name).split(/\s+/)[0]);
  }
  function proposals(){
    const hosted = callHost('getProposals');
    return array(hosted).length ? hosted : array(project()?.proposals);
  }

  /* ---------- the stage ---------- */

  const STEPS = ['lead', 'sold', 'scheduled', 'working', 'done'];
  const STEP_ICONS = { lead:'fa-user-plus', sold:'fa-handshake', scheduled:'fa-calendar-check', working:'fa-helmet-safety', done:'fa-flag-checkered' };
  function stepName(id){
    if (id === 'lead') return (globalThis.PlatformLanguage?.text("project-overview-3", "step_lead", "Lead") ?? "Lead");
    if (id === 'sold') return (globalThis.PlatformLanguage?.text("project-overview-3", "step_sold", "Sold") ?? "Sold");
    if (id === 'scheduled') return (globalThis.PlatformLanguage?.text("project-overview-3", "step_scheduled", "Scheduled") ?? "Scheduled");
    if (id === 'working') return (globalThis.PlatformLanguage?.text("project-overview-3", "step_working", "In progress") ?? "In progress");
    return (globalThis.PlatformLanguage?.text("project-overview-3", "step_done", "Done") ?? "Done");
  }

  function walk(nodes, visit){ for (const node of array(nodes)) { visit(node); walk(node.children, visit); } }
  function planStages(plan){
    const stages = [];
    walk(plan?.root_nodes, (node) => { if (clean(node.terminology_key) === 'work.stage') stages.push(node); });
    return stages.sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
  }
  // Where a scope is in its own stages: { index, count }, from the plans when they are read.
  function scopePosition(instance){
    const plan = array(state.data.plans?.value).find((p) => p.id === instance?.plan_id);
    const stages = planStages(plan);
    if (!stages.length) return null;
    const id = clean(instance.stage_id);
    let index = stages.findIndex((s) => clean(s.template_node_id) === id || clean(s.id) === id);
    if (index < 0) index = stages.findIndex((s) => ['active', 'ready'].includes(clean(s.status)));
    return index < 0 ? null : { index, count: stages.length };
  }
  function scopeFinished(instance){
    if (clean(instance.status) === 'completed' || clean(instance.completed_at)) return true;
    const pos = scopePosition(instance);
    if (pos) return pos.count > 1 && pos.index === pos.count - 1;
    return /complet|finish|closed|done/i.test(clean(instance.stage_title));
  }

  // The project's place on the journey, read from its lifecycle, its scopes and its schedule.
  function stage(){
    const p = project();
    const lc = object(p.lifecycle || p.work_projection?.lifecycle);
    const status = clean(lc.status).toLowerCase();
    const instances = array(p.work_projection?.instances).filter((i) => !['canceled', 'cancelled'].includes(clean(i.status)));
    const production = instances.filter((i) => !i.sales);
    const sales = instances.filter((i) => i.sales);
    const s = schedule();
    let id;
    if (/lost|cancel/.test(status) || clean(lc.canceled_at)) id = 'closed';
    else if (clean(lc.completed_at) || status === 'completed' || (production.length && production.every(scopeFinished))) id = 'done';
    else if (production.length || clean(lc.sold_at)) id = s.current || s.lastWork ? 'working' : s.nextWork ? 'scheduled' : 'sold';
    else id = 'lead';
    const focus = id === 'lead' ? (sales.find((i) => clean(i.status) === 'active') || sales[0])
      : (production.find((i) => clean(i.status) === 'active' && !scopeFinished(i)) || production[0] || sales[0]);
    return { id, focus: focus || null, s, newLead: lc.new_lead === true || object(lc.opportunities).new_lead === true, instances };
  }

  /* ---------- data: read from the apps that own it ---------- */

  // One load per kind and project at a time; a background read keeps what is drawn until its answer comes.
  function load(kind, loader){
    const key = state.projectKey;
    const current = state.loads[kind];
    if (current?.key === key && current.pending) return current.pending;
    const pending = Promise.resolve().then(loader).then((value) => {
      if (state.projectKey !== key) return;
      state.data[kind] = { ok: true, value, at: Date.now() };
    }, (error) => {
      if (state.projectKey !== key) return;
      if (!state.data[kind]?.ok) state.data[kind] = { ok: false, error: clean(error?.message) || 'Could not load', at: Date.now() };
    }).finally(() => {
      if (state.loads[kind]?.pending === pending) state.loads[kind] = { key, pending: null };
      schedulePaint();
    });
    state.loads[kind] = { key, pending };
    return pending;
  }

  const paymentsApi = () => window.PaymentsAPI || (() => { try { return window.top.PaymentsAPI; } catch (_) { return null; } })();
  const crewApi = () => window.CrewAPI || (() => { try { return window.top.CrewAPI; } catch (_) { return null; } })();
  const documentsApi = () => window.DocumentsAPI || (() => { try { return window.top.DocumentsAPI; } catch (_) { return null; } })();
  const commsApi = () => window.CommsAPI || (() => { try { return window.top.CommsAPI; } catch (_) { return null; } })();

  const on = {
    photos: () => enabled('projectPhotosEnabled', 'projectPhotosEnabled', 'platform', 'project_photos', true),
    schedule: () => enabled('schedulingEnabled', 'schedulePreviewAvailable', 'platform', 'scheduling', true),
    materials: () => enabled('materialsEnabled', 'materialsEnabled', 'platform', 'materials', false) && !!window.MaterialsAPI?.projects?.list,
    money: () => enabled('moneyEnabled', 'moneyEnabled', 'platform', 'money', false) && !!paymentsApi()?.projects?.summary,
    checklists: () => hasTab('checklists') && !!crewApi()?.projects?.checklists,
    docs: () => (hasTab('docs') || state.context?.projectDocsEnabled === true) && !!documentsApi()?.documents?.listForProject,
    comms: () => (hasTab('comms') || hasTray('messages')) && !!commsApi()?.overview,
    agent: () => hasTray('agent')
  };

  const loaders = {
    async plans(){
      const result = await window.PlatformAPI.work.plans(orgId(), projectId(), { includeTree: true });
      return array(result?.plans).filter((plan) => clean(plan?.status) !== 'canceled' && !clean(plan?.canceled_at));
    },
    async project(){ return object((await window.PlatformAPI.projects.get(orgId(), projectId()))?.document?.data); },
    async photos(){
      const oid = orgId(), pid = projectId();
      let media = null;
      if (window.PlatformAPI?.media?.list) media = await window.PlatformAPI.media.list(oid, { project_id: pid }).then((r) => array(r?.media), () => null);
      const isReceipt = (p) => window.Portal?.PhotoFeed?.isReceiptMedia ? window.Portal.PhotoFeed.isReceiptMedia(p) : !!p?.receipt;
      const items = (media || array(callHost('getPhotos')) || []).filter((item) => {
        if (!item || item.uploading || isReceipt(item)) return false;
        const tags = array(item.tags).map((t) => clean(t).toLowerCase());
        if (tags.includes('receipt') || clean(item.collection) === 'receipts') return false;
        const kind = clean(item.kind || item.media_type || item.metadata?.media_type || item.content_type || item.mime_type || item.type).toLowerCase();
        return !kind || kind.startsWith('image') || kind.startsWith('video') || kind === 'photo';
      });
      return items.map((item) => {
        const id = first(item.media_id, item.id);
        const video = /video/i.test(clean(item.kind || item.media_type || item.metadata?.media_type || item.content_type || item.mime_type));
        const thumb = first(id && window.PlatformAPI?.media?.thumbnailUrl ? window.PlatformAPI.media.thumbnailUrl(oid, id, 480) : '', item.thumb, item.thumbnail, item.thumbnail_url, item.src, item.url);
        return { id, thumb, video, at: first(item.taken_at, item.metadata?.taken_at, item.uploaded_at, item.created_at) };
      }).filter((item) => item.thumb).sort((a, b) => (toDate(b.at)?.getTime() || 0) - (toDate(a.at)?.getTime() || 0));
    },
    async materials(){
      const api = window.MaterialsAPI;
      const result = await api.projects.list(orgId(), projectId());
      const lists = array(result?.material_lists).filter((l) => l && !l.archived && !clean(l.archived_at) && clean(l.status).toLowerCase() !== 'archived');
      const materialLists = lists.filter((l) => clean(l.resource_type || l.type || 'material').toLowerCase().startsWith('material'));
      let orders = [];
      if (api.lists?.orders) {
        const groups = await Promise.all(materialLists.slice(0, 4).map((l) => api.lists.orders(orgId(), l.id).catch(() => ({ orders: [] }))));
        orders = groups.flatMap((g) => array(g?.orders));
      }
      return { lists: materialLists, orders };
    },
    async money(){
      const api = paymentsApi();
      const [summary, invoices] = await Promise.all([
        api.projects.summary(orgId(), projectId()),
        api.invoices?.list ? api.invoices.list(orgId(), projectId()).catch(() => ({ invoices: [] })) : { invoices: [] }
      ]);
      return { summary: object(summary?.summary), invoices: array(invoices?.invoices) };
    },
    async docs(){
      const res = await documentsApi().documents.listForProject(orgId(), projectId());
      return array(res?.documents || res?.items).filter((d) => !clean(d?.archived_at) && !clean(d?.deleted_at));
    },
    async checklists(){ return array((await crewApi().projects.checklists(orgId(), projectId()))?.checklists); },
    async comms(){ return object((await commsApi().overview(orgId(), projectId()))?.overview); },
    async scopes(){
      const result = await window.PlatformAPI.scopes.list(orgId(), clean(project()?.branch_id) || 'default');
      const rank = (tpl) => { const ids = array(tpl?.definition?.category_ids); return ids.includes('sales') ? 0 : ids.includes('intake') ? 1 : 2; };
      return array(result?.templates).filter((tpl) => tpl && tpl.enabled !== false && tpl.status !== 'archived')
        .sort((a, b) => rank(a) - rank(b) || clean(a.name).localeCompare(clean(b.name)));
    }
  };

  // What each stage shows, so only that is read.
  const NEEDS = {
    lead: ['schedule', 'docs', 'comms', 'photos'],
    sold: ['schedule', 'materials', 'money', 'comms', 'photos'],
    scheduled: ['schedule', 'materials', 'money', 'comms', 'photos'],
    working: ['schedule', 'checklists', 'materials', 'money', 'comms', 'photos'],
    done: ['money', 'checklists', 'comms', 'photos'],
    closed: ['comms']
  };
  function wanted(){
    const st = stage();
    const kinds = new Set(['plans', ...array(NEEDS[st.id])]);
    if (st.newLead && !st.instances.length) kinds.add('scopes');
    return kinds;
  }
  function available(kind){
    if (kind === 'plans') return !!window.PlatformAPI?.work?.plans;
    if (kind === 'project') return state.refreshed && !!window.PlatformAPI?.projects?.get;
    if (kind === 'scopes') return !!window.PlatformAPI?.scopes?.list;
    if (kind === 'schedule') return false;
    return !!on[kind]?.();
  }
  // Reads the kinds named (or everything the stage shows), each at most once at a time.
  function loadAll(kinds = null){
    if (!projectId() || !orgId()) return;
    const need = wanted();
    if (state.refreshed) need.add('project');
    for (const kind of need) {
      if (kinds && !kinds.includes(kind)) continue;
      // A kind read once for this project is read again only when asked to (a refresh).
      if (!kinds && state.data[kind]) continue;
      if (available(kind) && loaders[kind]) load(kind, loaders[kind]);
    }
  }

  /* ---------- the agent ---------- */

  function agentTab(){ return doc().querySelector('.fm-project-tray-tabs [data-tray="agent"]'); }
  function agentIsOpen(){ return agentTab()?.getAttribute('aria-selected') === 'true' || doc().querySelector('.fm-project-content')?.dataset.agentInline === 'true'; }
  function agentComposer(){
    const inputs = [...doc().querySelectorAll('.fm-project-tray-panel [data-fma="input"], .fm-project-content [data-fma="input"], .fm-project-tray [data-fma="input"]')];
    return inputs.find((node) => node.getClientRects().length) || null;
  }
  function waitFor(test, ms = 6000){
    return new Promise((resolve) => {
      const found = test();
      if (found) { resolve(found); return; }
      const target = doc().querySelector('.fm-project-content') || doc().querySelector('#rOverlay') || doc().body;
      const observer = new MutationObserver(() => { const hit = test(); if (hit) { observer.disconnect(); clearTimeout(timer); resolve(hit); } });
      observer.observe(target, { childList: true, subtree: true });
      const timer = setTimeout(() => { observer.disconnect(); resolve(test()); }, ms);
    });
  }
  // Sends a message to the project's agent, as if the person typed it in the tray and pressed send.
  async function askAgent(message){
    const text = clean(message);
    if (!agentIsOpen()) openTray('agent');
    const input = await waitFor(agentComposer);
    if (!input) { toast((globalThis.PlatformLanguage?.text("project-overview-3", "agent_unavailable", "The project agent is not available here.") ?? "The project agent is not available here."), '', false); return; }
    input.focus({ preventScroll: true });
    if (!text) return;
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => requestAnimationFrame(r));
    const composer = input.closest('[data-fma="composer"]') || input.closest('form') || input.parentElement?.parentElement;
    const send = composer?.querySelector('[data-fma="send"]') || doc().querySelector('.fm-project-tray-panel [data-fma="send"], .fm-project-content [data-fma="send"]');
    if (send && !send.disabled) send.click();
    else input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }
  // While the agent runs a turn its conversation shows typing dots; when they go, the agent may have changed the
  // project, so the overview reads it again. Only the agent's message list is watched, and only while it is open.
  function setAgentWorking(working){
    const was = state.agentWorking;
    if (was === working) return;
    state.agentWorking = working;
    if (state.root) state.root.dataset.agentWorking = String(working);
    if (was && !working) refresh();
  }
  function watchAgentTurns(open){
    const list = open ? [...doc().querySelectorAll('.fm-project-content [data-fma="msgs"], .fm-project-tray [data-fma="msgs"], .fm-project-tray-panel [data-fma="msgs"]')].find((node) => node.getClientRects().length) : null;
    if (state.turnObserver?.target === list) return;
    state.turnObserver?.observer.disconnect();
    state.turnObserver = null;
    if (!list) { setAgentWorking(false); return; }
    const check = () => setAgentWorking(!!list.querySelector('.fma-typing'));
    const observer = new MutationObserver(check);
    observer.observe(list, { childList: true, subtree: true });
    state.turnObserver = { target: list, observer };
    check();
  }
  function watchAgent(){
    const tabs = doc().querySelector('.fm-project-tray-tabs');
    const sync = () => {
      const open = agentIsOpen();
      // The agent's conversation is drawn a moment after its tray opens.
      if (open && !state.turnObserver && !state.turnWaiting) { state.turnWaiting = true; waitFor(agentComposer, 4000).then(() => { state.turnWaiting = false; if (agentIsOpen()) watchAgentTurns(true); }); }
      if (!open) watchAgentTurns(false);
      if (open === state.agentOpen && state.root?.dataset.agentOpen === String(open)) return;
      state.agentOpen = open;
      if (state.root) state.root.dataset.agentOpen = String(open);
    };
    sync();
    if (!tabs || state.agentObserver?.target === tabs) return;
    state.agentObserver?.observer.disconnect();
    // The tray buttons are redrawn when one is chosen: watch only that small bar.
    const observer = new MutationObserver(sync);
    observer.observe(tabs, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
    state.agentObserver = { target: tabs, observer };
  }

  /* ---------- quick actions: the owning apps' own dialogs ---------- */

  async function scheduleApp(){
    openTab('schedule');
    return waitFor(() => { const app = window.Portal?.ProjectScheduleApp || window.Portal?.modules?.projectSchedule; return app?.openScheduleDialog && (!app.context || app.context().mounted) ? app : null; }, 8000);
  }
  async function docsTab(){
    openTab('docs');
    return waitFor(() => { const tab = window.Portal?.ProjectDocsTab; return tab?.openNewDocument ? tab : null; }, 8000);
  }
  async function commsTab(){
    openTab('comms');
    return waitFor(() => { const tab = window.Portal?.CommsTab || window.Portal?.modules?.commsTab; return tab?.openContactDraft && (!tab.context || tab.context().mounted) ? tab : null; }, 8000);
  }
  function moneyView(view){
    openTab('money');
    // Money reads its dialogs from the window's own navigation.
    try { window.Portal?.navigation?.push?.({ projectTab: 'money', moneyView: view }, { source: 'project-overview-3', ownedKeys: ['projectTab', 'moneyView'] }); } catch (_) {}
  }
  function backHere(){ openTab('overview_3'); }
  async function startLead(button){
    const templateId = clean(button?.closest('.po3-lead')?.querySelector('[data-po3-lead-scope]')?.value);
    if (!templateId) return;
    button.disabled = true;
    try {
      await window.PlatformAPI.scopes.startOnProject(orgId(), projectId(), templateId);
      toast((globalThis.PlatformLanguage?.text("project-overview-3", "lead_started", "Scope started") ?? "Scope started"), '', true);
      await refreshProjectNow();
    } finally { button.disabled = false; }
  }
  async function closeLead(button){
    const ask = window.PlatformUI?.prompt || ((message, value) => Promise.resolve(window.prompt(message, value)));
    const reason = await ask((globalThis.PlatformLanguage?.text("project-overview-3", "lead_lost_prompt", "Why is this not a lead? For example: wrong number, spam, existing customer.") ?? "Why is this not a lead? For example: wrong number, spam, existing customer."), 'not_a_lead');
    if (reason === null || reason === undefined) return;
    button.disabled = true;
    try {
      await window.PlatformAPI.work.markProjectLost(orgId(), projectId(), { reason: clean(reason) || 'not_a_lead' });
      toast((globalThis.PlatformLanguage?.text("project-overview-3", "lead_closed", "Closed as not a lead") ?? "Closed as not a lead"), '', true);
      await refreshProjectNow();
    } finally { button.disabled = false; }
  }
  async function refreshProjectNow(){
    const data = (await window.PlatformAPI?.projects?.get?.(orgId(), projectId()))?.document?.data;
    if (data) callHost('setProject', { ...(windowProject() || {}), lifecycle: data.lifecycle, work_projection: data.work_projection });
    window.dispatchEvent(new CustomEvent('fm:work:updated', { detail: { project_id: projectId() } }));
    refresh();
  }

  // The camera only where it is a phone or tablet camera; on a desktop it would turn the webcam on. There a photo
  // button picks files (or they are dropped on the photos area) and the Photos tab's upload takes them.
  function touchDevice(){ try { return !!window.matchMedia?.('(pointer: coarse)').matches; } catch (_) { return false; } }
  function photoAction(){
    return touchDevice()
      ? { icon: 'fa-camera', label: (globalThis.PlatformLanguage?.text("project-overview-3", "take_photos", "Take photos") ?? "Take photos") }
      : { icon: 'fa-upload', label: (globalThis.PlatformLanguage?.text("project-overview-3", "add_photos", "Add photos") ?? "Add photos") };
  }
  async function addPhotoFiles(files){
    const list = [...(files || [])].filter((file) => /^(image|video)\//.test(file.type || '') || !file.type);
    if (!list.length) return;
    const tab = window.Portal?.ProjectPhotosTab;
    if (typeof tab?.invoke !== 'function') { openTab('photos'); return; }
    try { await tab.invoke('addPhotoFiles', [list]); }
    catch (error) { toast((globalThis.PlatformLanguage?.text("project-overview-3", "photos_failed", "Those photos could not be added") ?? "Those photos could not be added"), clean(error?.message), false); }
    queue(['photos']);
  }
  function pickPhotos(){
    const input = doc().createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = 'image/*,video/*';
    input.addEventListener('change', () => { void addPhotoFiles(input.files); }, { once: true });
    input.click();
  }

  const actions = {
    async camera(){
      if (!touchDevice()) { pickPhotos(); return; }
      try { window.FirstMateCamera?.prestart?.(); } catch (_) {}
      const opener = window.Portal?.modules?.request?.openCamera;
      if (typeof opener === 'function') return opener();
      openTab('photos');
      const tab = await waitFor(() => window.Portal?.ProjectPhotosTab?.openCamera ? window.Portal.ProjectPhotosTab : null, 6000);
      tab?.openCamera?.();
    },
    async 'book-visit'(){ const app = await scheduleApp(); if (app) await app.openScheduleDialog('sales_appointment'); },
    async 'book-work'(){ const app = await scheduleApp(); if (app) await app.openScheduleDialog('project_work'); },
    async event(id){
      const app = await scheduleApp();
      const ev = events().find((e) => String(e.id) === String(id));
      if (app && ev) await app.openScheduleDialog(first(ev.event_type_default_id, ev.event_type_id, ev.type_id) || 'project_work', null, { event: ev });
    },
    'take-payment'(){ moneyView('take_payment'); },
    'new-invoice'(){ moneyView('new_invoice'); },
    async 'new-doc'(){
      const tab = await docsTab();
      if (!tab) return;
      // A proposal, not any document (GP-503): one proposal template starts at once; with several, only proposals are offered.
      const opened = await tab.openNewDocument({ document_type: 'proposal', choose: true }, { onFinish: backHere });
      if (opened === false) toast((globalThis.PlatformLanguage?.text("project-overview-3", "docs_unavailable", "Documents are not available here.") ?? "Documents are not available here."), '', false);
    },
    async 'open-doc'(id){
      const record = array(state.data.docs?.value).find((d) => String(d.id) === String(id));
      const tab = await docsTab();
      if (tab?.openEngineDocument && record) await tab.openEngineDocument(record, { onFinish: backHere });
    },
    async text(){
      if (hasTray('messages')) { openTray('messages'); return; }
      const tab = await commsTab(); tab?.openContactDraft('sms');
    },
    async email(){ const tab = await commsTab(); tab?.openContactDraft('email'); },
    async call(){
      if (window.Portal?.ProjectCallTray?.open) { window.Portal.ProjectCallTray.open({ project_id: projectId() }); return; }
      openTab('comms');
    },
    'lead-start': (arg, button) => startLead(button),
    'lead-lost': (arg, button) => closeLead(button)
  };

  /* ---------- what each stage shows ---------- */

  const ASK = {
    status: () => (globalThis.PlatformLanguage?.text("project-overview-3", "ask_status", "Catch me up on this project in a few lines: where it stands, what happened last and the next thing to do.") ?? "Catch me up on this project in a few lines: where it stands, what happened last and the next thing to do."),
    lead: () => (globalThis.PlatformLanguage?.text("project-overview-3", "ask_lead", "This project is a lead. What do we know about it, what is the next step to win it, and draft a message to the customer for me to review.") ?? "This project is a lead. What do we know about it, what is the next step to win it, and draft a message to the customer for me to review."),
    sold: () => (globalThis.PlatformLanguage?.text("project-overview-3", "ask_sold", "This job is sold but the work is not booked yet. What has to happen before we can schedule it, and when could it go?") ?? "This job is sold but the work is not booked yet. What has to happen before we can schedule it, and when could it go?"),
    scheduled: () => (globalThis.PlatformLanguage?.text("project-overview-3", "ask_scheduled", "The work on this project is booked. Check materials, people and anything open that could hold it up, and tell me what to do before the day.") ?? "The work on this project is booked. Check materials, people and anything open that could hold it up, and tell me what to do before the day."),
    working: () => (globalThis.PlatformLanguage?.text("project-overview-3", "ask_working", "Draft a short progress update for the customer from today's work and photos. Show it to me before sending anything.") ?? "Draft a short progress update for the customer from today's work and photos. Show it to me before sending anything."),
    done: () => (globalThis.PlatformLanguage?.text("project-overview-3", "ask_done", "This job is finished. What is left to close it out (payment, checklists, documents)? Then draft a thank-you that asks for a review, for me to review.") ?? "This job is finished. What is left to close it out (payment, checklists, documents)? Then draft a thank-you that asks for a review, for me to review."),
    closed: () => (globalThis.PlatformLanguage?.text("project-overview-3", "ask_closed", "This project is closed. Summarize why, and whether it is worth reaching out again.") ?? "This project is closed. Summarize why, and whether it is worth reaching out again.")
  };
  function chips(st){
    const label = {
      lead: (globalThis.PlatformLanguage?.text("project-overview-3", "chip_lead", "Next step to win it") ?? "Next step to win it"),
      sold: (globalThis.PlatformLanguage?.text("project-overview-3", "chip_sold", "Plan the work") ?? "Plan the work"),
      scheduled: (globalThis.PlatformLanguage?.text("project-overview-3", "chip_scheduled", "Get ready") ?? "Get ready"),
      working: (globalThis.PlatformLanguage?.text("project-overview-3", "chip_working", "Update the customer") ?? "Update the customer"),
      done: (globalThis.PlatformLanguage?.text("project-overview-3", "chip_done", "Wrap it up") ?? "Wrap it up"),
      closed: (globalThis.PlatformLanguage?.text("project-overview-3", "chip_closed", "Worth another try?") ?? "Worth another try?")
    }[st.id];
    return [
      { key: 'status', icon: 'fa-bolt', label: (globalThis.PlatformLanguage?.text("project-overview-3", "chip_status", "Catch me up") ?? "Catch me up"), ask: ASK.status() },
      { key: st.id, icon: 'fa-wand-magic-sparkles', label, ask: ASK[st.id]() }
    ];
  }

  // Money, from the payments summary and invoices.
  function moneyFacts(){
    const loaded = state.data.money;
    if (!loaded?.ok) return loaded ? { failed: true } : null;
    const s = object(loaded.value.summary);
    const currency = first(s.currency, s.currency_code);
    const contract = Number(s.projected_revenue_cents ?? s.project_total_cents) || 0;
    const collected = Number(s.total_collected_cents) || 0;
    const remaining = Number.isFinite(Number(s.total_remaining_cents)) ? Number(s.total_remaining_cents) : Math.max(0, contract - collected);
    const invoices = array(loaded.value.invoices).filter((inv) => !['void', 'voided'].includes(clean(inv.status).toLowerCase()));
    const open = invoices.filter((inv) => !['paid', 'void', 'voided', 'cancelled', 'canceled', 'draft', 'refunded'].includes(clean(inv.status).toLowerCase()) && Number(inv.balance_due_cents ?? inv.total_cents) > 0);
    const due = open.reduce((sum, inv) => sum + (Number(inv.balance_due_cents ?? inv.total_cents) || 0), 0);
    const overdue = open.filter((inv) => toDate(inv.due_date) && dayDiff(toDate(inv.due_date)) < 0);
    const invoiced = invoices.filter((inv) => clean(inv.status).toLowerCase() !== 'draft').reduce((sum, inv) => sum + (Number(inv.total_cents) || 0), 0);
    const base = contract || invoiced;
    return { currency, contract, collected, remaining, due, overdue, invoiced, invoices, base, pct: base > 0 ? Math.round(Math.min(1, collected / base) * 100) : 0 };
  }
  function materialFacts(){
    const loaded = state.data.materials;
    if (!loaded?.ok) return loaded ? { failed: true } : null;
    const lists = array(loaded.value.lists);
    const orders = array(loaded.value.orders);
    const items = lists.reduce((sum, l) => sum + (Number(l.item_count ?? l.line_count ?? array(l.current_items || l.items || l.lines || l.line_items).length) || 0), 0);
    const listStatus = (l) => clean(l.delivery_status).toLowerCase();
    const isDelivered = (v) => /deliver|received/.test(v) && !/not|un|pending|partial/.test(v);
    const delivered = (lists.length && lists.every((l) => isDelivered(listStatus(l)))) || orders.length && orders.every((o) => /deliver|received|complete/.test(clean(first(o.delivery_status, o.status)).toLowerCase()));
    const late = orders.filter((o) => { const d = toDate(o.delivery_date || o.delivery_at); return d && d.getTime() < Date.now() && !/deliver|received|complete/.test(clean(first(o.delivery_status, o.status)).toLowerCase()); });
    const nextDelivery = orders.map((o) => toDate(o.delivery_date || o.delivery_at || o.requested_delivery_at)).filter((d) => d && d.getTime() >= Date.now()).sort((a, b) => a - b)[0] || null;
    const ordered = orders.length > 0 || lists.some((l) => /order|ship|transit|deliver|received/.test(listStatus(l)) && !/not|un/.test(listStatus(l)));
    return { lists, orders, items, delivered, ordered, late, nextDelivery, step: delivered ? 3 : ordered ? 2 : lists.length ? 1 : 0 };
  }
  function checklistFacts(){
    const loaded = state.data.checklists;
    if (!loaded?.ok) return loaded ? { failed: true } : null;
    const lists = array(loaded.value);
    const items = lists.flatMap((c) => array(c.items));
    const done = items.filter((i) => i.completed).length;
    const unsigned = lists.filter((c) => c.signature_required && !c.crew_signature?.signer_name && array(c.items).length && array(c.items).every((i) => i.completed));
    return { lists, total: items.length, done, pct: items.length ? Math.round(done / items.length * 100) : 0, unsigned };
  }
  function docFacts(){
    const loaded = state.data.docs;
    const engine = loaded?.ok ? array(loaded.value) : [];
    const legacy = proposals().map((p, i) => ({ id: first(p.id, 'p' + i), title: first(p.title, p.name), document_type: 'proposal', status: first(p.status, p.delivery_status, 'draft'), updated_at: first(p.updated_at, p.created_at), legacy: true }));
    const all = [...engine, ...legacy.filter((p) => !engine.some((d) => String(d.id) === String(p.id)))];
    const sales = all.filter((d) => ['proposal', 'contract', 'estimate', 'quote'].includes(clean(d.document_type).toLowerCase()) && clean(d.status).toLowerCase() !== 'archived')
      .sort((a, b) => (toDate(b.updated_at || b.created_at)?.getTime() || 0) - (toDate(a.updated_at || a.created_at)?.getTime() || 0));
    if (!loaded && !legacy.length) return null;
    const docStep = (d) => {
      const s = clean(d?.status).toLowerCase();
      if (/sign|accept|complete|approved|won/.test(s)) return 4;
      if (/view|open/.test(s)) return 3;
      if (/sent|issued|deliver|in_progress|await/.test(s)) return 2;
      return d ? 1 : 0;
    };
    const lead = sales[0] || null;
    return { doc: lead, step: docStep(lead), count: all.length };
  }
  function commsFacts(){
    const loaded = state.data.comms;
    if (!loaded?.ok) return loaded ? { failed: true } : null;
    const o = object(loaded.value);
    const recent = array(o.recent).filter(Boolean).sort((a, b) => (toDate(b.created_at)?.getTime() || 0) - (toDate(a.created_at)?.getTime() || 0));
    const last = recent[0] || null;
    const inbound = !!last && clean(last.direction).toLowerCase() === 'inbound';
    const waiting = inbound && ['sms', 'email', 'webchat'].includes(clean(last.channel).toLowerCase());
    return { last, inbound, waiting, who: first(last?.sender?.name, (globalThis.PlatformLanguage?.text("project-overview-3", "the_customer", "The customer") ?? "The customer")) };
  }

  /* ---------- drawing ---------- */

  function ring(pct){
    const v = Math.max(0, Math.min(100, Math.round(pct || 0)));
    const c = 2 * Math.PI * 25;
    return `<span class="po3-ringwrap"><svg class="po3-ring" viewBox="0 0 60 60" aria-hidden="true"><circle class="bg" cx="30" cy="30" r="25"/>${v ? `<circle class="fg" cx="30" cy="30" r="25" stroke-dasharray="${(c * v / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 30 30)"/>` : ''}</svg><span>${v}%</span></span>`;
  }
  function cal(date){ return `<span class="po3-cal" aria-hidden="true"><small>${esc(date.toLocaleDateString([], { month: 'short' }))}</small><strong>${date.getDate()}</strong></span>`; }
  function pips(on, count){ return `<span class="po3-pips" aria-hidden="true">${Array.from({ length: count }, (_, i) => `<i${i < on ? ' class="on"' : ''}></i>`).join('')}</span>`; }
  function avatars(names){
    const initials = (n) => clean(n).split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase();
    return `<span class="po3-faces" aria-hidden="true">${names.slice(0, 3).map((n) => `<i>${esc(initials(n))}</i>`).join('')}</span>`;
  }
  const badge = (name) => `<span class="po3-badge">${icon(name)}</span>`;
  function actHtml(a){
    if (!a) return '';
    const attrs = a.ask ? `data-po3-ask="${esc(a.ask)}"` : a.tab ? `data-po3-tab="${esc(a.tab)}"` : `data-po3-act="${esc(a.act)}"${a.arg ? ` data-po3-arg="${esc(a.arg)}"` : ''}`;
    return `<button type="button" class="po3-tile-act" ${attrs}>${a.icon ? icon(a.icon) : ''}<span>${esc(a.label)}</span></button>`;
  }
  // A tile: { key, pic, side, big, label, tab|act, actions[], empty, loading }. Every tile is in the brand colour.
  function tileHtml(t){
    const open = t.tab ? `data-po3-tab="${esc(t.tab)}"` : t.act ? `data-po3-act="${esc(t.act)}"${t.arg ? ` data-po3-arg="${esc(t.arg)}"` : ''}` : '';
    const acts = array(t.actions).filter(Boolean);
    return `<div class="po3-tile${t.empty ? ' is-empty' : ''}${t.loading ? ' is-loading' : ''}" data-po3-key="tile-${esc(t.key)}">
      ${open ? `<button type="button" class="po3-hit" ${open} aria-label="${esc([t.big, t.label].filter(Boolean).join(', '))}"></button>` : ''}
      <span class="po3-tile-top">${t.pic || ''}${t.side || ''}</span>
      <span class="po3-tile-text"><span class="po3-tile-big">${esc(t.big)}</span>${t.label ? `<span class="po3-tile-label">${esc(t.label)}</span>` : ''}</span>
      ${acts.length ? `<span class="po3-tile-acts">${acts.map(actHtml).join('')}</span>` : ''}
    </div>`;
  }
  const loadingTile = (key, name) => ({ key, pic: badge(name), big: '…', label: '…', loading: true });

  // The schedule tile: the visit for a lead, the work for a sold job.
  function scheduleTile(st){
    if (!on.schedule()) return null;
    const s = st.s;
    if (st.id === 'lead') {
      const x = s.nextAppt;
      if (x) return { key: 'visit', pic: cal(x.start), big: relDay(x.start), label: [eventTitle(x.e), timeLabel(x.start)].filter(Boolean).join(' · '), act: 'event', arg: x.e.id };
      if (s.lastAppt) return { key: 'visit', pic: cal(s.lastAppt.start), big: (globalThis.PlatformLanguage?.text("project-overview-3", "visit_done", "Visit done") ?? "Visit done"), label: [eventTitle(s.lastAppt.e), dayLabel(s.lastAppt.start)].join(' · '), act: 'event', arg: s.lastAppt.e.id };
      return { key: 'visit', empty: true, pic: badge('fa-calendar-plus'), big: (globalThis.PlatformLanguage?.text("project-overview-3", "no_visit", "No visit booked") ?? "No visit booked"), label: (globalThis.PlatformLanguage?.text("project-overview-3", "no_visit_sub", "Meet the customer") ?? "Meet the customer"), actions: [{ act: 'book-visit', icon: 'fa-plus', label: (globalThis.PlatformLanguage?.text("project-overview-3", "book_visit", "Book a visit") ?? "Book a visit") }] };
    }
    if (st.id === 'working') {
      // The hero already says what is on today: the tile shows what comes next.
      const x = s.nextWork || (s.current ? null : s.lastWork);
      if (!x) return s.current ? { key: 'work', pic: cal(new Date()), big: (globalThis.PlatformLanguage?.text("project-overview-3", "on_site_today", "On site today") ?? "On site today"), label: (globalThis.PlatformLanguage?.text("project-overview-3", "no_more_visits", "No more visits booked") ?? "No more visits booked"), act: 'event', arg: s.current.e.id } : null;
      const next = x === s.nextWork;
      return { key: 'work', pic: cal(x.start), big: next ? relDay(x.start) : (globalThis.PlatformLanguage?.text("project-overview-3", "last_visit", "Last visit") ?? "Last visit"), label: [next ? eventTitle(x.e) : dayLabel(x.start), next ? timeLabel(x.start) : ''].filter(Boolean).join(' · '), act: 'event', arg: x.e.id };
    }
    if (st.id === 'scheduled' && s.nextWork) {
      // The hero already gives the day: the tile says who is going.
      const x = s.nextWork;
      const who = eventWho(x.e);
      if (who.length) return { key: 'who', pic: avatars(who), big: who.length === 1 ? who[0] : ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "n_people", "{n} people", v) ?? "{n} people", v))({ n: who.length }), label: ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "going_to", "Going to {title}", v) ?? "Going to {title}", v))({ title: eventTitle(x.e) }), act: 'event', arg: x.e.id };
      return { key: 'who', empty: true, pic: badge('fa-user-plus'), big: (globalThis.PlatformLanguage?.text("project-overview-3", "no_one_assigned", "No one assigned") ?? "No one assigned"), label: (globalThis.PlatformLanguage?.text("project-overview-3", "assign_sub", "Who is doing the work?") ?? "Who is doing the work?"), actions: [{ act: 'event', arg: x.e.id, icon: 'fa-user-plus', label: (globalThis.PlatformLanguage?.text("project-overview-3", "assign", "Assign") ?? "Assign") }] };
    }
    return { key: 'work', empty: true, pic: badge('fa-calendar-plus'), big: (globalThis.PlatformLanguage?.text("project-overview-3", "not_booked", "Not booked yet") ?? "Not booked yet"), label: (globalThis.PlatformLanguage?.text("project-overview-3", "not_booked_sub", "Pick a day for the work") ?? "Pick a day for the work"), actions: [{ act: 'book-work', icon: 'fa-plus', label: (globalThis.PlatformLanguage?.text("project-overview-3", "book_work", "Book the work") ?? "Book the work") }] };
  }
  function moneyTile(st){
    if (!on.money()) return null;
    const m = moneyFacts();
    if (!m) return loadingTile('money', 'fa-dollar-sign');
    if (m.failed) return null;
    const tab = 'money';
    if (!m.base) return { key: 'money', empty: true, pic: badge('fa-dollar-sign'), big: (globalThis.PlatformLanguage?.text("project-overview-3", "no_price", "No price yet") ?? "No price yet"), label: (globalThis.PlatformLanguage?.text("project-overview-3", "no_price_sub", "Nothing invoiced") ?? "Nothing invoiced"), tab, actions: [{ act: 'new-invoice', icon: 'fa-file-invoice', label: (globalThis.PlatformLanguage?.text("project-overview-3", "invoice", "Invoice") ?? "Invoice") }] };
    const fmt = (c) => money(c, m.currency);
    if (m.remaining <= 0 && m.collected > 0) return { key: 'money', pic: ring(100), big: (globalThis.PlatformLanguage?.text("project-overview-3", "paid_in_full", "Paid in full") ?? "Paid in full"), label: fmt(m.collected), tab };
    const pay = m.due > 0 ? { act: 'take-payment', icon: 'fa-credit-card', label: (globalThis.PlatformLanguage?.text("project-overview-3", "take_payment", "Take payment") ?? "Take payment") } : { act: 'new-invoice', icon: 'fa-file-invoice', label: (globalThis.PlatformLanguage?.text("project-overview-3", "invoice", "Invoice") ?? "Invoice") };
    return { key: 'money', pic: ring(m.pct), side: m.overdue.length ? `<span class="po3-pill bad">${esc((globalThis.PlatformLanguage?.text("project-overview-3", "overdue_short", "Overdue") ?? "Overdue"))}</span>` : '', big: fmt(m.remaining), label: (globalThis.PlatformLanguage?.text("project-overview-3", "left_to_collect", "left to collect") ?? "left to collect"), tab, actions: st.id === 'done' || m.overdue.length || m.due > 0 ? [pay] : [] };
  }
  function materialsTile(){
    if (!on.materials()) return null;
    const f = materialFacts();
    if (!f) return loadingTile('materials', 'fa-boxes-stacked');
    if (f.failed) return null;
    const tab = 'materials';
    if (!f.lists.length) return { key: 'materials', empty: true, pic: badge('fa-boxes-stacked'), big: (globalThis.PlatformLanguage?.text("project-overview-3", "no_materials", "No materials yet") ?? "No materials yet"), label: (globalThis.PlatformLanguage?.text("project-overview-3", "no_materials_sub", "Build the list") ?? "Build the list"), tab };
    const big = f.late.length ? (globalThis.PlatformLanguage?.text("project-overview-3", "delivery_late", "Delivery late") ?? "Delivery late") : f.delivered ? (globalThis.PlatformLanguage?.text("project-overview-3", "delivered", "Delivered") ?? "Delivered") : f.ordered ? (f.nextDelivery ? ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "arrives", "Arrives {when}", v) ?? "Arrives {when}", v))({ when: relDay(f.nextDelivery).toLowerCase() }) : (globalThis.PlatformLanguage?.text("project-overview-3", "ordered", "Ordered") ?? "Ordered")) : (globalThis.PlatformLanguage?.text("project-overview-3", "not_ordered", "Not ordered") ?? "Not ordered");
    return { key: 'materials', pic: badge('fa-boxes-stacked'), side: f.late.length ? `<span class="po3-pill bad">${esc((globalThis.PlatformLanguage?.text("project-overview-3", "late", "Late") ?? "Late"))}</span>` : pips(f.step, 3), big, label: ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "n_items", "{n} items", v) ?? "{n} items", v))({ n: f.items }), tab };
  }
  function checklistTile(){
    if (!on.checklists()) return null;
    const f = checklistFacts();
    if (!f) return loadingTile('checklists', 'fa-list-check');
    if (f.failed || !f.total) return null;
    return { key: 'checklists', pic: ring(f.pct), big: ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "n_of_m", "{n} of {m}", v) ?? "{n} of {m}", v))({ n: f.done, m: f.total }), label: f.unsigned.length ? (globalThis.PlatformLanguage?.text("project-overview-3", "needs_signoff", "Needs sign-off") ?? "Needs sign-off") : (globalThis.PlatformLanguage?.text("project-overview-3", "checklist_done", "checklist items done") ?? "checklist items done"), tab: 'checklists' };
  }
  function proposalTile(){
    if (!on.docs()) return null;
    const f = docFacts();
    if (!f) return loadingTile('proposal', 'fa-file-signature');
    if (!f.doc) return { key: 'proposal', empty: true, pic: badge('fa-file-signature'), big: (globalThis.PlatformLanguage?.text("project-overview-3", "no_proposal", "No proposal yet") ?? "No proposal yet"), label: (globalThis.PlatformLanguage?.text("project-overview-3", "no_proposal_sub", "Price the job") ?? "Price the job"), tab: 'docs', actions: [{ act: 'new-doc', icon: 'fa-plus', label: (globalThis.PlatformLanguage?.text("project-overview-3", "new_proposal", "New proposal") ?? "New proposal") }] };
    const words = ['', (globalThis.PlatformLanguage?.text("project-overview-3", "doc_draft", "Draft") ?? "Draft"), (globalThis.PlatformLanguage?.text("project-overview-3", "doc_sent", "Sent") ?? "Sent"), (globalThis.PlatformLanguage?.text("project-overview-3", "doc_viewed", "Viewed") ?? "Viewed"), (globalThis.PlatformLanguage?.text("project-overview-3", "doc_signed", "Signed") ?? "Signed")];
    const when = agoLabel(f.doc.updated_at || f.doc.created_at);
    return { key: 'proposal', pic: badge(f.step === 4 ? 'fa-file-circle-check' : 'fa-file-signature'), side: pips(f.step, 4), big: words[f.step], label: [first(f.doc.title, (globalThis.PlatformLanguage?.text("project-overview-3", "proposal", "Proposal") ?? "Proposal")), when].filter(Boolean).join(' · '), act: f.doc.legacy ? '' : 'open-doc', arg: f.doc.id, tab: f.doc.legacy ? 'docs' : '' };
  }
  function contactTile(){
    if (!on.comms()) return null;
    const f = commsFacts();
    if (!f) return loadingTile('contact', 'fa-comments');
    if (f.failed) return null;
    const tab = hasTab('comms') ? 'comms' : '';
    if (!f.last) return { key: 'contact', empty: true, pic: badge('fa-comments'), big: (globalThis.PlatformLanguage?.text("project-overview-3", "no_contact", "No contact yet") ?? "No contact yet"), label: (globalThis.PlatformLanguage?.text("project-overview-3", "no_contact_sub", "Say hello") ?? "Say hello"), tab, actions: [{ act: 'call', icon: 'fa-phone', label: (globalThis.PlatformLanguage?.text("project-overview-3", "call", "Call") ?? "Call") }, { act: 'text', icon: 'fa-comment-sms', label: (globalThis.PlatformLanguage?.text("project-overview-3", "text", "Text") ?? "Text") }] };
    const channel = clean(f.last.channel).toLowerCase();
    const glyph = { sms: 'fa-comment-sms', email: 'fa-envelope', call: 'fa-phone', voice: 'fa-phone', webchat: 'fa-comments' }[channel] || 'fa-comments';
    return { key: 'contact', pic: badge(glyph), side: f.waiting ? `<span class="po3-pill">${esc((globalThis.PlatformLanguage?.text("project-overview-3", "waiting_on_you", "Waiting on you") ?? "Waiting on you"))}</span>` : '', big: agoLabel(f.last.created_at), label: f.inbound ? ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "last_from", "Last from {who}", v) ?? "Last from {who}", v))({ who: f.who }) : (globalThis.PlatformLanguage?.text("project-overview-3", "last_from_you", "Last from you") ?? "Last from you"), tab };
  }

  // A finished job: how long it took on site.
  function jobTile(st){
    if (!on.schedule()) return null;
    const work = st.s.workDays;
    if (!work.length) return null;
    const days = new Set();
    work.forEach((x) => { const d = new Date(x.start); const end = x.end; while (d <= end && days.size < 400) { days.add(d.toDateString()); d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); } });
    const firstDay = work[0].start, lastDay = work[work.length - 1].end;
    return { key: 'job', pic: cal(lastDay), big: days.size === 1 ? (globalThis.PlatformLanguage?.text("project-overview-3", "one_day_on_site", "1 day on site") ?? "1 day on site") : ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "days_on_site", "{n} days on site", v) ?? "{n} days on site", v))({ n: days.size }), label: dayDiff(firstDay) === dayDiff(lastDay) ? dayLabel(firstDay) : `${dayLabel(firstDay)} – ${dayLabel(lastDay)}`, tab: hasTab('schedule') ? 'schedule' : '' };
  }

  function tilesFor(st){
    const pick = (...builders) => builders.map((b) => b()).filter(Boolean).slice(0, 3);
    if (st.id === 'lead') return pick(() => scheduleTile(st), proposalTile, contactTile, () => moneyTile(st));
    if (st.id === 'sold') return pick(() => scheduleTile(st), materialsTile, () => moneyTile(st), contactTile);
    if (st.id === 'scheduled') return pick(() => scheduleTile(st), materialsTile, () => moneyTile(st), contactTile);
    if (st.id === 'working') return pick(() => scheduleTile(st), checklistTile, materialsTile, () => moneyTile(st));
    if (st.id === 'done') return pick(() => moneyTile(st), checklistTile, () => jobTile(st), () => { const t = contactTile(); return t && !t.empty ? t : null; });
    return pick(() => { const t = contactTile(); return t && !t.empty ? t : null; });
  }

  // The headline, one line under it, and the one thing to do next.
  function now(st){
    const s = st.s;
    const m = moneyFacts();
    const f = materialFacts();
    const d = docFacts();
    const sched = on.schedule();
    const go = (act, iconName, label, extra = {}) => ({ act, icon: iconName, label, ...extra });
    if (st.id === 'closed') {
      const lc = object(project().lifecycle);
      const when = toDate(lc.canceled_at || lc.lost_at || object(lc.opportunities).lost_at);
      return { title: /lost/.test(clean(lc.status).toLowerCase()) ? (globalThis.PlatformLanguage?.text("project-overview-3", "lost", "Lost") ?? "Lost") : (globalThis.PlatformLanguage?.text("project-overview-3", "closed", "Closed") ?? "Closed"), sub: when ? ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "closed_on", "Closed {when}", v) ?? "Closed {when}", v))({ when: dayLabel(when) }) : (globalThis.PlatformLanguage?.text("project-overview-3", "closed_sub", "This project is no longer active.") ?? "This project is no longer active."), go: null };
    }
    if (st.id === 'lead') {
      if (st.newLead && !st.instances.length) return { title: (globalThis.PlatformLanguage?.text("project-overview-3", "new_lead", "New lead") ?? "New lead"), sub: (globalThis.PlatformLanguage?.text("project-overview-3", "new_lead_sub", "Start the scope it needs to get going.") ?? "Start the scope it needs to get going."), lead: true };
      if (sched && s.nextAppt) return { title: (globalThis.PlatformLanguage?.text("project-overview-3", "visit_booked", "Visit booked") ?? "Visit booked"), sub: customerFirst() ? ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "meet_customer", "Meet {name} {when}", v) ?? "Meet {name} {when}", v))({ name: customerFirst(), when: relDay(s.nextAppt.start).toLowerCase() }) : relDay(s.nextAppt.start), go: d && !d.doc && on.docs() ? go('new-doc', 'fa-file-signature', (globalThis.PlatformLanguage?.text("project-overview-3", "new_proposal", "New proposal") ?? "New proposal")) : go('call', 'fa-phone', (globalThis.PlatformLanguage?.text("project-overview-3", "call_customer", "Call the customer") ?? "Call the customer")) };
      if (d?.doc && d.step >= 2) return { title: d.step === 3 ? (globalThis.PlatformLanguage?.text("project-overview-3", "proposal_viewed", "Proposal viewed") ?? "Proposal viewed") : (globalThis.PlatformLanguage?.text("project-overview-3", "proposal_sent", "Proposal sent") ?? "Proposal sent"), sub: ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "waiting_on_customer", "Waiting on the customer since {when}", v) ?? "Waiting on the customer since {when}", v))({ when: dayLabel(d.doc.updated_at || d.doc.created_at) }), go: go('ask', 'fa-paper-plane', (globalThis.PlatformLanguage?.text("project-overview-3", "follow_up", "Follow up") ?? "Follow up"), { ask: (globalThis.PlatformLanguage?.text("project-overview-3", "ask_follow_up", "The proposal on this project has not been signed yet. Draft a short, friendly follow-up to the customer and show it to me before sending.") ?? "The proposal on this project has not been signed yet. Draft a short, friendly follow-up to the customer and show it to me before sending.") }) };
      if (sched && s.lastAppt && on.docs()) return { title: (globalThis.PlatformLanguage?.text("project-overview-3", "needs_proposal", "Ready for a proposal") ?? "Ready for a proposal"), sub: ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "visited_on", "Visited {when}", v) ?? "Visited {when}", v))({ when: dayLabel(s.lastAppt.start) }), go: go('new-doc', 'fa-file-signature', (globalThis.PlatformLanguage?.text("project-overview-3", "new_proposal", "New proposal") ?? "New proposal")) };
      return { title: (globalThis.PlatformLanguage?.text("project-overview-3", "new_lead", "New lead") ?? "New lead"), sub: (globalThis.PlatformLanguage?.text("project-overview-3", "lead_sub", "Get in touch and book a visit.") ?? "Get in touch and book a visit."), go: sched ? go('book-visit', 'fa-calendar-plus', (globalThis.PlatformLanguage?.text("project-overview-3", "book_visit", "Book a visit") ?? "Book a visit")) : go('call', 'fa-phone', (globalThis.PlatformLanguage?.text("project-overview-3", "call_customer", "Call the customer") ?? "Call the customer")) };
    }
    if (st.id === 'sold') return { title: (globalThis.PlatformLanguage?.text("project-overview-3", "ready_to_schedule", "Ready to schedule") ?? "Ready to schedule"), sub: (globalThis.PlatformLanguage?.text("project-overview-3", "sold_sub", "Sold. Nothing is on the calendar yet.") ?? "Sold. Nothing is on the calendar yet."), go: sched ? go('book-work', 'fa-calendar-plus', (globalThis.PlatformLanguage?.text("project-overview-3", "book_work", "Book the work") ?? "Book the work")) : go('tab', 'fa-boxes-stacked', (globalThis.PlatformLanguage?.text("project-overview-3", "open_project", "Open the project") ?? "Open the project"), { tab: 'materials' }) };
    if (st.id === 'scheduled') {
      const x = s.nextWork;
      const days = dayDiff(x.start);
      const title = days <= 0 ? (globalThis.PlatformLanguage?.text("project-overview-3", "starts_today", "Starts today") ?? "Starts today") : days === 1 ? (globalThis.PlatformLanguage?.text("project-overview-3", "starts_tomorrow", "Starts tomorrow") ?? "Starts tomorrow") : ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "starts_in", "Starts in {n} days", v) ?? "Starts in {n} days", v))({ n: days });
      const next = f && !f.failed && f.lists.length && !f.ordered ? go('tab', 'fa-truck', (globalThis.PlatformLanguage?.text("project-overview-3", "order_materials", "Order materials") ?? "Order materials"), { tab: 'materials' }) : go('text', 'fa-comment-sms', (globalThis.PlatformLanguage?.text("project-overview-3", "message_customer", "Message the customer") ?? "Message the customer"));
      return { title, sub: [eventTitle(x.e), dayLabel(x.start), timeLabel(x.start)].filter(Boolean).join(' · '), go: next };
    }
    if (st.id === 'working') {
      const x = s.current || s.lastWork;
      const sub = s.current ? [eventTitle(s.current.e), s.workDays.length > 1 ? ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "visit_n_of_m", "Visit {n} of {m}", v) ?? "Visit {n} of {m}", v))({ n: s.workDays.indexOf(s.current) + 1, m: s.workDays.length }) : ''].filter(Boolean).join(' · ')
        : x ? ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "started_on", "Started {when}", v) ?? "Started {when}", v))({ when: dayLabel(s.workDays[0]?.start || x.start) }) : '';
      return { title: s.current ? (globalThis.PlatformLanguage?.text("project-overview-3", "work_today", "Work underway") ?? "Work underway") : (globalThis.PlatformLanguage?.text("project-overview-3", "in_progress", "In progress") ?? "In progress"), sub, go: on.photos() ? go('camera', photoAction().icon, photoAction().label) : go('text', 'fa-comment-sms', (globalThis.PlatformLanguage?.text("project-overview-3", "message_customer", "Message the customer") ?? "Message the customer")) };
    }
    // done
    const finished = s.lastWork ? ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "finished_on", "Finished {when}", v) ?? "Finished {when}", v))({ when: dayLabel(s.lastWork.end) }) : (globalThis.PlatformLanguage?.text("project-overview-3", "done_sub", "The work is finished.") ?? "The work is finished.");
    if (m && !m.failed && m.base && m.remaining > 0) return { title: (globalThis.PlatformLanguage?.text("project-overview-3", "job_complete", "Job complete") ?? "Job complete"), sub: finished, go: m.due > 0 ? go('take-payment', 'fa-credit-card', (globalThis.PlatformLanguage?.text("project-overview-3", "take_payment", "Take payment") ?? "Take payment")) : go('new-invoice', 'fa-file-invoice', (globalThis.PlatformLanguage?.text("project-overview-3", "send_final_invoice", "Send the final invoice") ?? "Send the final invoice")) };
    return { title: (globalThis.PlatformLanguage?.text("project-overview-3", "job_complete", "Job complete") ?? "Job complete"), sub: finished, go: on.agent() ? go('ask', 'fa-star', (globalThis.PlatformLanguage?.text("project-overview-3", "ask_review", "Ask for a review") ?? "Ask for a review"), { ask: ASK.done() }) : null };
  }
  function quick(st, taken = new Set()){
    const list = {
      lead: ['call', 'text', 'camera'],
      sold: ['call', 'text', 'camera'],
      scheduled: ['text', 'call', 'camera'],
      working: ['text', 'call', hasTab('checklists') ? 'tab:checklists' : ''],
      done: ['text', 'camera', on.money() ? 'new-invoice' : ''],
      closed: ['text']
    }[st.id] || [];
    const meta = {
      call: ['fa-phone', (globalThis.PlatformLanguage?.text("project-overview-3", "call", "Call") ?? "Call")],
      text: ['fa-comment-sms', (globalThis.PlatformLanguage?.text("project-overview-3", "text", "Text") ?? "Text")],
      camera: [photoAction().icon, photoAction().label],
      'take-payment': ['fa-credit-card', (globalThis.PlatformLanguage?.text("project-overview-3", "take_payment", "Take payment") ?? "Take payment")],
      'new-invoice': ['fa-file-invoice', (globalThis.PlatformLanguage?.text("project-overview-3", "new_invoice", "New invoice") ?? "New invoice")],
      'tab:checklists': ['fa-list-check', (globalThis.PlatformLanguage?.text("project-overview-3", "checklists", "Checklists") ?? "Checklists")]
    };
    return list.filter((act) => act && meta[act] && !taken.has(act) && !(act === 'camera' && !on.photos()) && !((act === 'text' || act === 'call') && !on.comms() && !hasTab('comms')))
      .map((act) => `<button type="button" class="po3-quick" data-po3-act="${esc(act)}" title="${esc(meta[act][1])}" aria-label="${esc(meta[act][1])}">${icon(meta[act][0])}</button>`).join('');
  }

  function heroHtml(st, n, taken){
    const at = STEPS.indexOf(st.id);
    const steps = STEPS.map((id, i) => {
      const cls = st.id === 'closed' ? '' : i < at ? 'is-past' : i === at ? 'is-now' : '';
      return `<li class="po3-step ${cls}"${i === at ? ' aria-current="step"' : ''}><span class="po3-dot">${icon(i < at ? 'fa-check' : STEP_ICONS[id])}</span><span class="po3-step-name">${esc(stepName(id))}</span></li>`;
    }).join('');
    let action = '';
    if (n.lead) {
      const loaded = state.data.scopes;
      const templates = loaded?.ok ? array(loaded.value) : [];
      const options = templates.length ? templates.map((tpl) => `<option value="${esc(tpl.id)}">${esc(first(tpl.name, tpl.id))}</option>`).join('')
        : `<option value="">${esc(loaded ? (globalThis.PlatformLanguage?.text("project-overview-3", "lead_no_scopes", "No scopes are turned on") ?? "No scopes are turned on") : (globalThis.PlatformLanguage?.text("project-overview-3", "lead_loading", "Loading scopes…") ?? "Loading scopes…"))}</option>`;
      action = `<span class="po3-lead"><select data-po3-lead-scope aria-label="${esc((globalThis.PlatformLanguage?.text("project-overview-3", "lead_scope", "Scope to start") ?? "Scope to start"))}"${templates.length ? '' : ' disabled'}>${options}</select><button type="button" class="po3-go" data-po3-act="lead-start"${templates.length ? '' : ' disabled'}>${icon('fa-play')}${esc((globalThis.PlatformLanguage?.text("project-overview-3", "lead_start", "Start") ?? "Start"))}</button><button type="button" class="po3-link" data-po3-act="lead-lost">${esc((globalThis.PlatformLanguage?.text("project-overview-3", "lead_lost", "Not a lead") ?? "Not a lead"))}</button></span>`;
    } else if (n.go) {
      const g = n.go;
      if (!(g.ask && !on.agent())) {
        const attrs = g.ask ? `data-po3-ask="${esc(g.ask)}"` : g.tab ? `data-po3-tab="${esc(g.tab)}"` : `data-po3-act="${esc(g.act)}"`;
        action = `<button type="button" class="po3-go" ${attrs}>${icon(g.icon)}<span>${esc(g.label)}</span></button>`;
      }
    }
    const focus = st.focus;
    const pos = focus ? scopePosition(focus) : null;
    const scope = focus && clean(focus.stage_title) ? `<button type="button" class="po3-scope" data-po3-tab="${hasTab('materials') ? 'materials' : ''}"><b></b><span>${esc([first(focus.title), clean(focus.stage_title)].filter(Boolean).join(' · '))}${pos ? ` · ${pos.index + 1}/${pos.count}` : ''}</span></button>` : '';
    const ask = on.agent() ? `<div class="po3-ask" data-po3-key="ask"><span class="po3-ask-mark" aria-hidden="true">${icon('fa-wand-magic-sparkles')}</span><span class="po3-working" role="status"><b></b>${esc((globalThis.PlatformLanguage?.text("project-overview-3", "agent_working", "Agent is working…") ?? "Agent is working…"))}</span>${chips(st).map((c) => `<button type="button" class="po3-chip" data-po3-ask="${esc(c.ask)}" data-po3-key="chip-${esc(c.key)}">${esc(c.label)}</button>`).join('')}</div>` : '';
    return `<section class="po3-hero${st.id === 'closed' ? ' is-closed' : ''}" data-po3-key="hero">
      <ol class="po3-journey" data-po3-key="journey" aria-label="${esc((globalThis.PlatformLanguage?.text("project-overview-3", "journey", "Project progress") ?? "Project progress"))}">${steps}</ol>
      <div class="po3-now" data-po3-key="now">
        <div class="po3-now-text"><h2>${esc(n.title)}</h2>${n.sub ? `<p>${esc(n.sub)}</p>` : ''}${scope}</div>
        <div class="po3-do">${action}${quick(st, taken)}</div>
      </div>
      ${ask}
    </section>`;
  }

  // Only what needs someone today; at most two.
  function alertsHtml(st){
    const list = [];
    const m = moneyFacts();
    if (m && !m.failed && m.overdue.length) list.push({ key: 'overdue', level: 'bad', icon: 'fa-file-invoice-dollar', text: ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "alert_overdue", "Invoice overdue · {amount}", v) ?? "Invoice overdue · {amount}", v))({ amount: money(m.overdue.reduce((sum, inv) => sum + (Number(inv.balance_due_cents ?? inv.total_cents) || 0), 0), m.currency) }), act: { act: 'take-payment', label: (globalThis.PlatformLanguage?.text("project-overview-3", "take_payment", "Take payment") ?? "Take payment") } });
    const c = commsFacts();
    if (c && !c.failed && c.waiting) list.push({ key: 'reply', level: 'warn', icon: 'fa-reply', text: ((v) => fill(globalThis.PlatformLanguage?.text("project-overview-3", "alert_reply", "{who} is waiting for a reply · {when}", v) ?? "{who} is waiting for a reply · {when}", v))({ who: c.who, when: agoLabel(c.last.created_at) }), act: hasTab('comms') ? { tab: 'comms', label: (globalThis.PlatformLanguage?.text("project-overview-3", "reply", "Reply") ?? "Reply") } : { act: 'text', label: (globalThis.PlatformLanguage?.text("project-overview-3", "reply", "Reply") ?? "Reply") } });
    const f = materialFacts();
    if (f && !f.failed && f.late.length && st.id !== 'done') list.push({ key: 'late', level: 'bad', icon: 'fa-truck', text: (globalThis.PlatformLanguage?.text("project-overview-3", "alert_late", "Material delivery is late") ?? "Material delivery is late"), act: { tab: 'materials', label: (globalThis.PlatformLanguage?.text("project-overview-3", "open", "Open") ?? "Open") } });
    const k = checklistFacts();
    if (k && !k.failed && k.unsigned.length && (st.id === 'working' || st.id === 'done')) list.push({ key: 'signoff', level: 'warn', icon: 'fa-signature', text: (globalThis.PlatformLanguage?.text("project-overview-3", "alert_signoff", "Checklist waiting for sign-off") ?? "Checklist waiting for sign-off"), act: { tab: 'checklists', label: (globalThis.PlatformLanguage?.text("project-overview-3", "sign", "Sign") ?? "Sign") } });
    return list.slice(0, 2).map((a) => `<div class="po3-alert ${a.level}" data-po3-key="alert-${a.key}" role="status">${icon(a.icon)}<span>${esc(a.text)}</span>${a.act.tab ? `<button type="button" data-po3-tab="${esc(a.act.tab)}">${esc(a.act.label)}</button>` : `<button type="button" data-po3-act="${esc(a.act.act)}">${esc(a.act.label)}</button>`}</div>`).join('');
  }

  // The photos take the rest of the panel: the newest large, the others filling two rows beside it (fewer in a narrow
  // window, see the CSS). With none yet, the whole area is one calm place to add them: the camera on a phone, a click
  // or a drop of files elsewhere.
  function showsPhotos(st){ return on.photos() && (st.id !== 'closed' || !!array(state.data.photos?.value).length); }
  function photosHtml(st){
    if (!showsPhotos(st)) return '';
    const loaded = state.data.photos;
    const list = loaded?.ok ? array(loaded.value) : [];
    const tab = 'photos';
    const add = photoAction();
    const max = 7;
    const shown = list.slice(0, max);
    // The large photo takes two columns of both rows; the others pair up in columns. An odd one out stands tall.
    const tallLast = shown.length > 1 && (shown.length - 1) % 2 === 1;
    const tiles = shown.map((p, i) => {
      const more = i === shown.length - 1 && list.length > shown.length;
      const cls = i === 0 ? ' is-big' : tallLast && i === shown.length - 1 ? ' is-tall' : '';
      return `<button type="button" class="po3-photo${cls}" data-po3-tab="${tab}" data-po3-key="ph-${esc(p.id || i)}" aria-label="${esc((globalThis.PlatformLanguage?.text("project-overview-3", "photo", "Photo") ?? "Photo"))}"><img src="${esc(p.thumb)}" alt="" loading="lazy" decoding="async">${p.video ? `<span class="po3-play">${icon('fa-play')}</span>` : ''}${more ? `<em>+${list.length - shown.length + 1}</em>` : ''}</button>`;
    }).join('');
    const empty = loaded && !list.length
      ? `<button type="button" class="po3-drop" data-po3-act="camera" data-po3-key="drop"><span class="po3-drop-pic">${icon(touchDevice() ? 'fa-camera' : 'fa-images')}</span><b>${esc(add.label)}</b>${touchDevice() ? '' : `<small>${esc((globalThis.PlatformLanguage?.text("project-overview-3", "drop_photos", "or drop them here") ?? "or drop them here"))}</small>`}</button>`
      : '';
    return `<section class="po3-photos" data-po3-key="photos">
      <div class="po3-photos-head"><button type="button" class="po3-title" data-po3-tab="${tab}">${icon('fa-images')}<span>${esc((globalThis.PlatformLanguage?.text("project-overview-3", "photos", "Photos") ?? "Photos"))}</span>${list.length ? `<small>${list.length}</small>` : ''}</button>${list.length ? `<button type="button" class="po3-tile-act" data-po3-act="camera" data-po3-key="add">${icon(add.icon)}<span>${esc(add.label)}</span></button>` : ''}</div>
      <div class="po3-gallery${loaded ? '' : ' is-loading'}" data-po3-key="gallery" data-po3-drop>${tiles}${empty}</div>
    </section>`;
  }

  let paintFrame = 0;
  function schedulePaint(){
    if (paintFrame || state.destroyed) return;
    paintFrame = requestAnimationFrame(() => { paintFrame = 0; paint(); });
  }
  function paint(){
    const root = state.root;
    if (!root?.isConnected || state.destroyed) return;
    const regions = {};
    root.querySelectorAll('[data-po3-region]').forEach((node) => { regions[node.dataset.po3Region] = node; });
    if (!regions.hero) return;
    let st;
    try { st = stage(); } catch (error) { console.warn('[po3] stage', error); return; }
    // A stage that changed shows other things: read what it needs.
    if (state.stageId !== st.id) { state.stageId = st.id; loadAll(); }
    const safe = (fn) => { try { return fn(); } catch (error) { console.warn('[po3] draw', error); return ''; } };
    // Each action is offered once: the big button, then a tile, then the round shortcuts.
    const n = safe(() => now(st)) || { title: '' };
    const primary = n.go ? (n.go.act || '') : '';
    const tiles = safe(() => tilesFor(st)) || [];
    tiles.forEach((t) => { t.actions = array(t.actions).filter((a) => !a.act || a.act !== primary); });
    const taken = new Set([primary, ...tiles.flatMap((t) => array(t.actions).map((a) => a.act))].filter(Boolean));
    if (showsPhotos(st)) taken.add('camera');
    patch(regions.hero, 'hero', safe(() => heroHtml(st, n, taken)));
    patch(regions.alerts, 'alerts', safe(() => alertsHtml(st)));
    patch(regions.tiles, 'tiles', safe(() => tiles.map(tileHtml).join('')));
    patch(regions.photos, 'photos', safe(() => photosHtml(st)));
  }

  // Patch a region only when what it shows changed, keyed so open things survive.
  function patch(target, key, html){
    if (!target || state.drawn.get(key) === html) return;
    state.drawn.set(key, html);
    const patchChildren = window.PlatformUI?.patchChildren;
    if (patchChildren) patchChildren(target, html, { key: (node) => node.getAttribute?.('data-po3-key') || null });
    else target.innerHTML = html;
  }

  /* ---------- events ---------- */

  function onClick(event){
    const target = event.target.closest?.('[data-po3-ask],[data-po3-act],[data-po3-tab]');
    if (!target || !state.root?.contains(target) || target.disabled) return;
    if (target.hasAttribute('data-po3-ask')) { event.preventDefault(); void askAgent(target.getAttribute('data-po3-ask')); return; }
    if (target.hasAttribute('data-po3-act')) {
      const act = target.getAttribute('data-po3-act');
      if (act.startsWith('tab:')) { openTab(act.slice(4)); return; }
      const fn = actions[act];
      if (fn) { event.preventDefault(); Promise.resolve().then(() => fn(target.getAttribute('data-po3-arg') || '', target)).catch((error) => toast((globalThis.PlatformLanguage?.text("project-overview-3", "action_failed", "That did not work") ?? "That did not work"), clean(error?.message), false)); }
      return;
    }
    const tab = target.getAttribute('data-po3-tab');
    if (tab) openTab(tab);
  }

  // Files dragged onto the photos area are added to the project's photos.
  function dropZone(event){
    const zone = event.target.closest?.('.po3-photos');
    return zone && state.root?.contains(zone) && Array.from(event.dataTransfer?.types || []).includes('Files') ? zone : null;
  }
  function onDrag(event){
    const zone = dropZone(event);
    if (!zone) return;
    event.preventDefault();
    const gallery = zone.querySelector('.po3-gallery');
    if (event.type === 'dragover') { if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'; if (!gallery?.classList.contains('is-drop')) gallery?.classList.add('is-drop'); return; }
    if (event.type === 'dragleave' && zone.contains(event.relatedTarget)) return;
    gallery?.classList.remove('is-drop');
    if (event.type === 'drop') void addPhotoFiles(event.dataTransfer?.files);
  }
  const DRAG_EVENTS = ['dragover', 'dragleave', 'drop'];

  function panelHtml(){
    return `<div class="po3" data-project-overview-3 data-agent-open="false"><div class="po3-wrap"><div data-po3-region="hero"></div><div class="po3-alerts" data-po3-region="alerts"></div><div class="po3-tiles" data-po3-region="tiles"></div><div data-po3-region="photos"></div></div></div>`;
  }

  // Data other apps announce: re-read that kind and patch. While the tab is not on screen nothing is read; it
  // catches up when it is shown again.
  const WINDOW_EVENTS = {
    'fm:work:updated': ['plans', 'project', 'materials', 'checklists'],
    'fm:projects:refresh': null,
    'fm:project-modal:hydrated': null,
    'fm:money:updated': ['money'],
    'fm:documents:refresh': ['docs', 'money'],
    'fm:calendar:refresh': ['project'],
    'fm:project-schedule:changed': ['project'],
    'fm:customer-calls:changed': ['comms'],
    'fm:photos:changed': ['photos'],
    'fm:project-media-upload-resolved': ['photos'],
    'fm:projects:optimistic-update': []
  };
  const TOPICS = [
    [/^work\./, ['plans', 'project']],
    [/^platform\.media\./, ['photos']],
    [/^platform\.project\./, ['project']],
    [/^(materials|equipment)\./, ['materials', 'money']],
    [/^payments\./, ['money']],
    [/^documents\./, ['docs', 'money']],
    [/^(workforce|crew|checklists?)\./, ['checklists']],
    [/^(communication|communications|channels|messaging|comms)\./, ['comms']]
  ];
  function onScreen(){ return !!(state.root?.isConnected && state.root.getClientRects().length); }
  // Gathers what changed for a moment, then reads only that.
  function queue(kinds){
    if (kinds === null) kinds = ['*'];
    kinds.forEach((k) => state.dirty.add(k));
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(flush, 600);
  }
  function flush(){
    state.refreshTimer = 0;
    if (!state.root?.isConnected || state.destroyed) return;
    if (!onScreen()) { state.stale = true; return; }
    const all = state.dirty.has('*');
    const kinds = [...state.dirty].filter((k) => k !== '*');
    state.dirty.clear();
    refresh(all ? null : kinds);
  }
  function refresh(kinds = null){
    if (!state.root?.isConnected) return;
    state.refreshed = true;
    if (!onScreen()) { state.stale = true; return; }
    const need = kinds || [...wanted(), 'project'];
    loadAll(need.length ? need : null);
    schedulePaint();
  }
  const windowListeners = Object.entries(WINDOW_EVENTS).map(([name, kinds]) => [name, (event) => {
    const id = clean(event?.detail?.projectId || event?.detail?.project_id);
    if (id && id !== projectId()) return;
    if (kinds && !kinds.length) { schedulePaint(); return; }
    queue(kinds);
  }]);

  function startWatching(){
    if (state.listening) return;
    state.listening = true;
    windowListeners.forEach(([name, fn]) => window.addEventListener(name, fn));
    // Updates ride the page's one realtime stream.
    state.stopRealtime = window.PlatformRealtime?.subscribe?.(orgId(), '', (event) => {
      const payload = event?.payload || {};
      const id = clean(payload.project_id || payload.projectId || payload.context?.project_id);
      if (!id || id !== projectId()) return;
      const match = TOPICS.find(([pattern]) => pattern.test(clean(event.topic)));
      if (match) queue(match[1]);
    }, { onResync: () => queue(null) }) || null;
    // A slow safety net while the tab is seen; PlatformAttention pauses it when nobody sees this window.
    if (!state.poll) state.poll = window.PlatformAttention?.every ? window.PlatformAttention.every(120000, () => { if (onScreen()) queue(null); }) : null;
  }
  function stopWatching(){
    if (state.listening) windowListeners.forEach(([name, fn]) => window.removeEventListener(name, fn));
    state.listening = false;
    try { state.stopRealtime?.(); } catch (_) {}
    state.stopRealtime = null;
    state.poll?.stop?.();
    state.poll = null;
    clearTimeout(state.refreshTimer);
    state.refreshTimer = 0;
  }

  function mount(context = {}){
    injectCss();
    state.context = context;
    state.host = context.projectWorkspace || context.host?.projectWorkspace || context.host || state.host || {};
    state.model = context.projectModel || context.model || window.FirstMateAppContext?.modelFromContext?.(context) || state.model;
    const panel = context.panelRoot || context.roots?.main || null;
    if (!panel) return api;
    let root = panel.querySelector('[data-project-overview-3]');
    if (!root) { panel.innerHTML = panelHtml(); root = panel.querySelector('[data-project-overview-3]'); }
    if (state.root !== root) {
      state.root?.removeEventListener('click', onClick);
      DRAG_EVENTS.forEach((name) => state.root?.removeEventListener(name, onDrag));
      state.root = root;
      state.drawn.clear();
      root.addEventListener('click', onClick);
      DRAG_EVENTS.forEach((name) => root.addEventListener(name, onDrag));
    }
    state.destroyed = false;
    const key = `${orgId()}:${projectId()}`;
    if (key !== state.projectKey) { state.projectKey = key; state.data = {}; state.loads = {}; state.refreshed = false; state.stageId = ''; state.drawn.clear(); }
    startWatching();
    watchAgent();
    // Back on screen after something changed while it was hidden: read it now.
    if (state.stale) { state.stale = false; refresh(); }
    loadAll();
    paint();
    return api;
  }

  function activate(context = {}){
    if (context.panelRoot || context.roots?.main || context.projectWorkspace || context.host) return mount(context);
    watchAgent();
    if (state.stale) { state.stale = false; refresh(); }
    loadAll();
    schedulePaint();
    return api;
  }

  function destroy(){
    state.destroyed = true;
    if (paintFrame) cancelAnimationFrame(paintFrame);
    paintFrame = 0;
    stopWatching();
    state.agentObserver?.observer.disconnect();
    state.agentObserver = null;
    state.turnObserver?.observer.disconnect();
    state.turnObserver = null;
    state.root?.removeEventListener('click', onClick);
    DRAG_EVENTS.forEach((name) => state.root?.removeEventListener(name, onDrag));
    state.root = null;
    state.drawn.clear();
  }

  const api = { mount, activate, reset(){}, destroy, unmount: destroy, refresh: () => refresh(), askAgent };

  runtime.registerApp({
    id: 'project.overview_3',
    kind: 'project_modal_app',
    title: (globalThis.PlatformLanguage?.text("project-overview-3", "title", "Overview 3") ?? "Overview 3"),
    label: (globalThis.PlatformLanguage?.text("project-overview-3", "label", "Overview 3") ?? "Overview 3"),
    icon: 'fa-gauge-high',
    order: 13,
    visible: true,
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    panelHtml,
    mount,
    activate
  });
})();
