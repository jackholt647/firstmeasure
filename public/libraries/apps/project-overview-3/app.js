/* public/libraries/apps/project-overview-3/app.js
 * Overview 3 (GP-503, GP-507): one of three competing redesigns of the project window's Overview tab.
 *
 * A dense dashboard that complements the project details column (contact, address and measurements stay there):
 * an agent bar and the project's key numbers, what needs attention with one-tap actions, then compact cards for
 * photos, schedule, money, scope and materials, checklists, documents and conversations. Every card reads through the
 * apps that own the data and opens their tab or their own dialog for anything longer than a tap.
 *
 * Rules kept: background refreshes patch card by card (PlatformUI.patchChildren, incremental-refresh.md), polls run
 * only through PlatformAttention.every (frontend-performance.md), no new streams (realtime.md). The original Overview
 * (project-map/app.js) and the report order's map (#rMap, Portal.modules.projectMap) are not touched.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  const NS = 'project-overview-3';
  const CSS_ID = 'po3-css';
  const t = (key, fallback, vars) => globalThis.PlatformLanguage?.text?.(NS, key, fallback, vars) ?? fallback;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clean = (value) => String(value ?? '').trim();
  const array = (value) => Array.isArray(value) ? value : [];
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const first = (...values) => { for (const v of values) { if (v && typeof v === 'object') continue; const s = clean(v); if (s) return s; } return ''; };
  const toast = (message, detail = '', ok = true) => (window.Portal?.ui?.showToast || window.PlatformUI?.showToast || (() => {}))(message, detail, ok);

  const state = {
    root: null,
    host: null,
    model: null,
    context: null,
    projectKey: '',
    poll: null,
    loads: {},
    data: {},
    drawn: new Map(),
    agentObserver: null,
    agentOpen: false,
    agentWorking: false,
    refreshed: false,
    listening: false,
    destroyed: false
  };

  /* ---------- host and project ---------- */

  function callHost(name, ...args){
    const fn = state.host && state.host[name];
    try { return typeof fn === 'function' ? fn(...args) : undefined; } catch (_) { return undefined; }
  }
  function project(){
    const hosted = callHost('getProject');
    if (hosted) return hosted;
    return state.model?.state?.activeBaseProject || window.activeBaseProject || {};
  }
  function orgId(){
    const cfg = window.Portal?.cfg || window.__APP || {};
    return clean(cfg.userOrgId || cfg.orgId || window.__APP?.userOrgId || window.__APP?.orgId);
  }
  function projectId(p = project()){ return first(p?.platform_project_id, p?.base_project_id, p?.id); }
  function flag(group, key, fallback){
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    try {
      if (!flags?.current?.()) return fallback;
      if (flags.has?.(group, key)) return true;
      const value = flags.value?.(group, key, undefined);
      return typeof value === 'boolean' ? value : fallback;
    } catch (_) { return fallback; }
  }
  function hostFlag(name, group, key, fallback){
    const hosted = callHost(name);
    return hosted === undefined ? flag(group, key, fallback) : !!hosted;
  }
  // Which tabs this window has: a card links only to a tab the person has.
  function tabIds(){
    const doc = state.root?.ownerDocument || document;
    return new Set([...doc.querySelectorAll('.r-tabbar [data-tab]')].map((b) => b.dataset.tab));
  }
  function openTab(tab){
    if (!tab) return;
    callHost('setActivePreviewTab', tab);
  }

  /* ---------- formatting ---------- */

  function money(cents, opts = {}){
    const n = Number(cents);
    if (!Number.isFinite(n)) return '';
    const currency = clean(opts.currency) || 'USD';
    try { return new Intl.NumberFormat(undefined, { style:'currency', currency, maximumFractionDigits: Math.abs(n) >= 100000 ? 0 : 2 }).format(n / 100); }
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
  function whenLabel(value, withTime = true){
    const d = toDate(value);
    if (!d) return '';
    const diff = dayDiff(d);
    const time = withTime ? d.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' }) : '';
    let day;
    if (diff === 0) day = t('today', 'Today');
    else if (diff === 1) day = t('tomorrow', 'Tomorrow');
    else if (diff === -1) day = t('yesterday', 'Yesterday');
    else if (diff > 1 && diff < 7) day = d.toLocaleDateString([], { weekday:'short' });
    else day = d.toLocaleDateString([], { month:'short', day:'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year:'numeric' } : {}) });
    return time && !(d.getHours() === 0 && d.getMinutes() === 0) ? `${day} · ${time}` : day;
  }
  function agoLabel(value){
    const d = toDate(value);
    if (!d) return '';
    const s = Math.round((Date.now() - d.getTime()) / 1000);
    if (s < 60) return t('just_now', 'just now');
    if (s < 3600) return t('min_ago', '{n}m ago', { n: Math.floor(s / 60) }).replace('{n}', Math.floor(s / 60));
    if (s < 86400) return t('hours_ago', '{n}h ago', { n: Math.floor(s / 3600) }).replace('{n}', Math.floor(s / 3600));
    if (s < 86400 * 7) return t('days_ago', '{n}d ago', { n: Math.floor(s / 86400) }).replace('{n}', Math.floor(s / 86400));
    return whenLabel(d, false);
  }
  function humanize(value, fallback = ''){
    const s = clean(value);
    if (!s) return fallback;
    return s.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
  }
  function tone(status){
    const v = clean(status).toLowerCase().replace(/[\s-]+/g, '_');
    if (/^(complete|completed|done|paid|signed|accepted|approved|delivered|confirmed|ready|finalized|received)$/.test(v)) return 'good';
    if (/^(overdue|failed|rejected|declined|cancelled|canceled|void|past_due|expired|bounced)$/.test(v)) return 'bad';
    if (/^(draft|planning|pending|unsent|not_sent|open|unscheduled|partially_paid|partial)$/.test(v)) return 'warn';
    if (/^(sent|viewed|scheduled|ordered|processing|in_progress|queued|opened|booked)$/.test(v)) return 'info';
    return '';
  }
  const pill = (label, status) => label ? `<em class="po3-pill ${tone(status ?? label)}">${esc(label)}</em>` : '';
  const icon = (name) => `<i class="fas ${esc(name)}" aria-hidden="true"></i>`;

  /* ---------- styles ---------- */

  function injectCss(){
    const doc = document;
    if (doc.getElementById(CSS_ID)) return;
    const style = doc.createElement('style');
    style.id = CSS_ID;
    style.textContent = `
.po3{--po3-line:#eaecf0;--po3-ink:#101828;--po3-sub:#667085;--po3-faint:#98a2b3;--po3-accent:var(--primary-readable,var(--primary,#d93025));--po3-accent-rgb:var(--primary-rgb,217,48,37);
  height:100%;min-height:0;overflow:auto;background:#fff;color:var(--po3-ink);font-size:13px;line-height:1.35;box-sizing:border-box;-webkit-overflow-scrolling:touch;overscroll-behavior:contain}
.po3 *,.po3 *::before,.po3 *::after{box-sizing:border-box}
.po3-wrap{container-type:inline-size;container-name:po3;min-height:100%}
.po3 button{font:inherit;color:inherit}
.po3-top{display:grid;grid-template-columns:minmax(0,1fr);border-bottom:1px solid var(--po3-line);background:linear-gradient(180deg,#fcfcfd,#fff)}
.po3-ask{display:flex;align-items:center;gap:8px;padding:12px 16px 8px}
.po3-ask-box{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:8px;height:38px;padding:0 6px 0 12px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;transition:border-color .15s,box-shadow .15s}
.po3-ask-box:focus-within{border-color:rgba(var(--po3-accent-rgb),.55);box-shadow:0 0 0 3px rgba(var(--po3-accent-rgb),.12)}
.po3-ask-box>i{color:var(--po3-accent);font-size:14px}
.po3-ask-box input{flex:1 1 auto;min-width:0;border:0;outline:0;background:transparent;font:inherit;font-size:13.5px;color:var(--po3-ink);height:100%}
.po3-ask-send{flex:none;width:28px;height:28px;border-radius:8px;border:0;background:var(--po3-accent);color:#fff!important;display:grid;place-items:center;cursor:pointer}
.po3-ask-send:disabled{opacity:.35;cursor:default}
.po3-chips{display:flex;align-items:center;gap:6px;padding:0 16px 12px;overflow-x:auto;scrollbar-width:none;touch-action:pan-x pan-y;-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 28px),transparent)}
.po3-working{flex:none;display:none;align-items:center;gap:7px;height:26px;padding:0 10px 0 8px;border-radius:999px;background:#f4f3ff;color:#5925dc;font-size:12px;font-weight:600;white-space:nowrap}
.po3-working>span{width:8px;height:8px;border-radius:50%;background:#7a5af8;animation:po3pulse 1.1s ease-in-out infinite}
.po3[data-agent-working=true] .po3-working{display:inline-flex}
@keyframes po3pulse{0%,100%{opacity:.35;transform:scale(.8)}50%{opacity:1;transform:scale(1)}}
.po3-chips::-webkit-scrollbar{display:none}
.po3-chip{flex:none;display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:999px;border:1px solid #e4e7ec;background:#fff;font-size:12px!important;font-weight:600;color:#344054!important;cursor:pointer;white-space:nowrap}
.po3-chip i{color:var(--po3-accent);font-size:11px}
.po3-chip:hover{border-color:rgba(var(--po3-accent-rgb),.4);background:rgba(var(--po3-accent-rgb),.04)}
.po3[data-agent-open=true] .po3-ask{display:none}
.po3[data-agent-open=true] .po3-chips{padding-top:12px}
.po3-kpis{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);border-top:1px solid var(--po3-line);overflow-x:auto;scrollbar-width:none;touch-action:pan-x pan-y}
.po3-kpis::-webkit-scrollbar{display:none}
.po3-kpi{all:unset;box-sizing:border-box;display:flex;flex-direction:column;gap:2px;min-width:0;padding:10px 16px 11px;border-right:1px solid var(--po3-line);cursor:pointer;position:relative}
.po3-kpi:last-child{border-right:0}
.po3-kpi:hover{background:#f9fafb}
.po3-kpi:focus-visible{outline:2px solid var(--po3-accent);outline-offset:-2px}
.po3-kpi-label{font-size:11px;font-weight:600;color:var(--po3-sub);text-transform:uppercase;letter-spacing:.04em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-kpi-value{font-size:18px;font-weight:700;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-kpi-sub{font-size:11.5px;color:var(--po3-sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-kpi-bar{height:4px;border-radius:4px;background:#f2f4f7;overflow:hidden;margin-top:4px}
.po3-kpi-bar>span{display:block;height:100%;background:#12b76a;border-radius:4px}
.po3-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));grid-auto-flow:row dense}
.po3-card{min-width:0;border-right:1px solid var(--po3-line);border-bottom:1px solid var(--po3-line);display:flex;flex-direction:column}
.po3-card[data-span="2"]{grid-column:span 2}
.po3-card[data-span="3"]{grid-column:1/-1}
.po3-card-head{display:flex;align-items:center;gap:8px;padding:11px 12px 6px 16px;min-height:40px}
.po3-card-title{all:unset;display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto;cursor:pointer;font-size:13px;font-weight:700;color:var(--po3-ink)}
.po3-card-title>i{width:16px;text-align:center;color:var(--po3-accent);font-size:13px}
.po3-card-title>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-card-title>small{font-size:12px;font-weight:500;color:var(--po3-sub);white-space:nowrap}
.po3-card-title:hover>span{text-decoration:underline;text-underline-offset:3px}
.po3-card-title:focus-visible{outline:2px solid var(--po3-accent);outline-offset:2px;border-radius:4px}
.po3-tools{display:flex;align-items:center;gap:2px;flex:none}
.po3-tool{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:28px;min-width:28px;padding:0 8px;border:0;border-radius:7px;background:transparent;font-size:12px!important;font-weight:600;color:#475467!important;cursor:pointer;white-space:nowrap}
.po3-tool:hover{background:#f2f4f7;color:var(--po3-ink)!important}
.po3-tool.is-primary{color:var(--po3-accent)!important}
.po3-tool.is-primary:hover{background:rgba(var(--po3-accent-rgb),.08)}
.po3-tool.is-agent{color:#7a5af8!important;padding:0}
.po3-tool.is-agent:hover{background:#f4f3ff}
.po3-card-body{padding:2px 16px 14px;min-width:0;flex:1 1 auto}
.po3-empty{color:var(--po3-faint);font-size:12.5px;padding:6px 0 2px}
.po3-empty button{all:unset;color:var(--po3-accent);font-weight:600;cursor:pointer}
.po3-rows{display:flex;flex-direction:column}
.po3-row{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:10px;min-height:34px;padding:5px 0;border-top:1px solid #f2f4f7;cursor:pointer;min-width:0}
.po3-row:first-child{border-top:0}
.po3-row:hover .po3-row-main>strong{color:var(--po3-accent)}
.po3-row:focus-visible{outline:2px solid var(--po3-accent);outline-offset:1px;border-radius:4px}
.po3-row-ico{flex:none;width:28px;height:28px;border-radius:8px;display:grid;place-items:center;background:#f2f4f7;color:#475467;font-size:12px}
.po3-row-ico.is-accent{background:rgba(var(--po3-accent-rgb),.08);color:var(--po3-accent)}
.po3-row-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column}
.po3-row-main>strong{font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-row-main>span{font-size:12px;color:var(--po3-sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-row-end{flex:none;display:flex;align-items:center;gap:6px;font-size:12px;color:var(--po3-sub);font-variant-numeric:tabular-nums}
.po3-pill{font-style:normal;display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;font-size:11px;font-weight:600;background:#f2f4f7;color:#344054;white-space:nowrap}
.po3-pill.good{background:#ecfdf3;color:#067647}
.po3-pill.info{background:#eff8ff;color:#175cd3}
.po3-pill.warn{background:#fffaeb;color:#b54708}
.po3-pill.bad{background:#fef3f2;color:#b42318}
/* Needs attention */
.po3-c-attention .po3-row{min-height:40px}
.po3-c-attention .po3-row-ico{background:#fffaeb;color:#dc6803}
.po3-c-attention .po3-row-ico.bad{background:#fef3f2;color:#d92d20}
.po3-c-attention .po3-row-ico.info{background:#eff8ff;color:#1570ef}
.po3-c-attention .po3-row-ico.good{background:#ecfdf3;color:#079455}
.po3-act{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border-radius:7px;border:1px solid #d0d5dd;background:#fff;font-size:12px;font-weight:600;color:#344054;cursor:pointer;white-space:nowrap}
.po3-act:hover{border-color:rgba(var(--po3-accent-rgb),.45);color:var(--po3-accent)}
.po3-act.is-agent{border-color:#d9d6fe;color:#6938ef;background:#fbfaff}
.po3-act.is-agent:hover{background:#f4f3ff}
.po3-act:focus-visible{outline:2px solid var(--po3-accent);outline-offset:1px}
.po3-allgood{display:flex;align-items:center;gap:10px;padding:8px 0;color:#067647;font-weight:600}
/* Photos */
.po3-photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:6px}
.po3-photo{all:unset;position:relative;aspect-ratio:1/1;border-radius:8px;overflow:hidden;background:#f2f4f7;cursor:pointer}
.po3-photo img{width:100%;height:100%;object-fit:cover;display:block}
.po3-photo .po3-photo-video{position:absolute;right:5px;bottom:5px;color:#fff;font-size:11px;text-shadow:0 1px 3px rgba(0,0,0,.6)}
.po3-photo:focus-visible{outline:2px solid var(--po3-accent);outline-offset:2px}
.po3-photo.is-add{display:grid;place-items:center;border:1.5px dashed #d0d5dd;background:#fcfcfd;color:var(--po3-sub);font-size:12px;font-weight:600;text-align:center}
.po3-photo.is-add i{display:block;font-size:17px;color:var(--po3-accent);margin-bottom:4px}
.po3-photo.is-more{display:grid;place-items:center;background:#101828;color:#fff;font-weight:700;font-size:14px}
/* Money */
.po3-money-figs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:2px 0 8px}
.po3-fig{min-width:0}
.po3-fig small{display:block;font-size:11px;color:var(--po3-sub);font-weight:600;text-transform:uppercase;letter-spacing:.04em}
.po3-fig strong{display:block;font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-fig.is-due strong{color:#b42318}
.po3-meter{display:flex;height:6px;border-radius:6px;background:#f2f4f7;overflow:hidden;margin-bottom:8px}
.po3-meter>span{height:100%}
.po3-meter>.paid{background:#12b76a}
.po3-meter>.billed{background:#fdb022}
/* Checklists */
.po3-check{display:flex;align-items:center;gap:10px;min-height:32px;padding:3px 0;border-top:1px solid #f2f4f7}
.po3-check:first-child{border-top:0}
.po3 .po3-check-box{all:unset;flex:none;width:18px;height:18px;border-radius:5px;border:1.5px solid #d0d5dd;display:grid;place-items:center;cursor:pointer;color:transparent;font-size:10px;background:#fff}
.po3 .po3-check-box:hover{border-color:var(--po3-accent)}
.po3 .po3-check-box[aria-checked=true]{background:#12b76a;border-color:#12b76a;color:#fff}
.po3-check-box:disabled{opacity:.5;cursor:progress}
.po3-check-box:focus-visible{outline:2px solid var(--po3-accent);outline-offset:2px}
.po3-check>span{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-check>small{flex:none;color:var(--po3-faint);font-size:11.5px}
.po3-progress{display:flex;align-items:center;gap:10px;min-height:30px}
.po3-progress>strong{flex:1 1 auto;min-width:0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-progress>.po3-bar{flex:0 0 34%;height:6px;border-radius:6px;background:#f2f4f7;overflow:hidden}
.po3-progress>.po3-bar>span{display:block;height:100%;background:#12b76a}
.po3-progress>small{flex:none;width:44px;text-align:right;color:var(--po3-sub);font-size:12px;font-variant-numeric:tabular-nums}
.po3-sub{margin:10px 0 2px;font-size:11px;font-weight:600;color:var(--po3-sub);text-transform:uppercase;letter-spacing:.04em}
/* Next event */
.po3-next{display:flex;gap:12px;align-items:center;padding:4px 0 8px}
.po3-date{flex:none;width:46px;border-radius:9px;border:1px solid var(--po3-line);text-align:center;overflow:hidden}
.po3-date>small{display:block;font-size:10px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#fff;background:var(--po3-accent);padding:2px 0}
.po3-date>strong{display:block;font-size:18px;font-weight:700;padding:2px 0 3px}
.po3-next-main{min-width:0;flex:1 1 auto}
.po3-next-main>strong{display:block;font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-next-main>span{display:block;font-size:12px;color:var(--po3-sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po3-skel{height:12px;border-radius:6px;background:#f2f4f7;margin:8px 0}
.po3-skel.w60{width:60%}.po3-skel.w40{width:40%}.po3-skel.w80{width:80%}
/* Narrower: the agent beside the tab, or a smaller window. */
@container po3 (max-width:1080px){.po3-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.po3-card[data-span="2"]{grid-column:1/-1}.po3-kpis{grid-auto-columns:minmax(124px,1fr)}}
@container po3 (max-width:640px){
  .po3-grid{grid-template-columns:minmax(0,1fr)}
  .po3-card{border-right:0}
  .po3-kpis{grid-auto-columns:minmax(128px,42%)}
  .po3-kpi{padding:9px 12px 10px}
  .po3-kpi-value{font-size:16px}
  .po3-ask{padding:10px 12px 6px}.po3-chips{padding:0 12px 10px}
  .po3-card-head{padding-left:12px}.po3-card-body{padding:2px 12px 12px}
  .po3-photos{grid-template-columns:repeat(4,minmax(0,1fr))}
  .po3-tool .po3-tool-word{display:none}
}
@media (prefers-reduced-motion:reduce){.po3 *{transition:none!important}}
`;
    doc.head.append(style);
  }

  /* ---------- data: what the window already holds ---------- */

  function photos(){
    const hosted = callHost('getPhotos');
    const list = Array.isArray(hosted) ? hosted : array(project()?.photos);
    const isReceipt = (p) => window.Portal?.PhotoFeed?.isReceiptMedia ? window.Portal.PhotoFeed.isReceiptMedia(p) : !!p?.receipt;
    return list.filter((p) => p && !p.uploading && !isReceipt(p));
  }
  function photoThumb(p){ return first(p?.thumb, p?.thumbnail, p?.thumb_url, p?.thumbnail_url, p?.src, p?.url); }
  function photoIsVideo(p){ return /^video\//.test(clean(p?.mime_type)) || clean(p?.media_type) === 'video'; }

  function events(){
    // After a refresh, the stored project (the agent or another person may have scheduled something since it opened).
    const stored = state.data.project?.ok ? object(state.data.project.value) : null;
    const p = Array.isArray(stored?.events) ? stored : project();
    const list = array(p?.events).length ? p.events : array(p?.schedule_events).length ? p.schedule_events : array(p?.appointments);
    return list.filter(Boolean);
  }
  function eventStart(e){ return window.PlatformScheduling?.eventStart?.(e) || toDate(e?.start_at || e?.start || e?.starts_at || e?.scheduled_at); }
  function eventScheduled(e){
    if (typeof window.PlatformScheduling?.eventIsScheduled === 'function') { try { return window.PlatformScheduling.eventIsScheduled(e); } catch (_) {} }
    return !['unscheduled','cancelled','canceled'].includes(clean(e?.status).toLowerCase()) && !!eventStart(e);
  }
  function eventWho(e){
    const users = array(e?.assigned_users).map((u) => first(u?.name, u?.email)).filter(Boolean);
    if (users.length) return users.join(', ');
    const refs = array(e?.resource_refs).filter((r) => ['organization_user','resource_group','organization_connection'].includes(r?.kind) && r.role !== 'operator').map((r) => first(r?.name, r?.label)).filter(Boolean);
    return refs.join(', ');
  }
  function eventKind(e){
    const s = clean(e?.event_type_default_id || e?.event_type_id || e?.type_id || e?.type || e?.title).toLowerCase();
    if (/appoint|sales|consult|estimate|inspect/.test(s)) return 'appointment';
    return 'work';
  }

  function proposals(){
    const hosted = callHost('getProposals');
    return array(hosted).length ? hosted : array(project()?.proposals);
  }

  /* ---------- data: loaded from the apps that own it ---------- */

  // One load per kind and project at a time; a background reload keeps what is drawn until the answer comes.
  function load(kind, loader){
    const key = state.projectKey;
    const current = state.loads[kind];
    if (current?.key === key && current.pending) return current.pending;
    const pending = Promise.resolve().then(loader).then((value) => {
      if (state.projectKey !== key) return;
      state.data[kind] = { ok: true, value, at: Date.now() };
    }, (error) => {
      if (state.projectKey !== key) return;
      // A failed background read keeps what is drawn.
      if (!state.data[kind]?.ok) state.data[kind] = { ok: false, error: clean(error?.message) || 'Could not load', at: Date.now() };
    }).finally(() => {
      if (state.loads[kind]?.pending === pending) state.loads[kind] = { key, pending: null };
      schedulePaint();
    });
    state.loads[kind] = { key, pending };
    return pending;
  }

  async function loadMaterials(){
    const api = window.MaterialsAPI;
    if (!api?.projects?.list) return null;
    const result = await api.projects.list(orgId(), projectId());
    const lists = array(result?.material_lists).filter((l) => l && !l.archived && clean(l.status).toLowerCase() !== 'archived');
    let orders = [];
    if (api.lists?.orders) {
      const groups = await Promise.all(lists.filter((l) => clean(l.resource_type || l.type || 'material').toLowerCase().startsWith('material')).slice(0, 4)
        .map((l) => api.lists.orders(orgId(), l.id).catch(() => ({ orders: [] }))));
      orders = groups.flatMap((g) => array(g?.orders));
    }
    return { lists, orders };
  }

  // Reads the areas named (all of them when none are), each at most once at a time.
  function loadAll(kinds = null){
    if (!projectId()) return;
    const wanted = (kind) => !kinds || kinds.includes(kind);
    if (wanted('materials') && hostFlag('materialsEnabled', 'platform', 'materials', false)) load('materials', loadMaterials);
    extraLoaders.forEach(([kind, enabled, loader]) => { if (wanted(kind) && enabled()) load(kind, loader); });
  }
  // Filled in below, by area. The stored project is read again only on a refresh: on mount the window's copy is fresh.
  const extraLoaders = [['project', () => state.refreshed && !!window.PlatformAPI?.projects?.get, async () => object((await window.PlatformAPI.projects.get(orgId(), projectId()))?.document?.data)]];

  /* ---------- the agent ---------- */

  function agentTab(){
    const doc = state.root?.ownerDocument || document;
    return doc.querySelector('.fm-project-tray-tabs [data-tray="agent"]');
  }
  function agentAvailable(){ return !!agentTab() || !!window.FirstMateProjectTrays; }
  function agentIsOpen(){ return agentTab()?.getAttribute('aria-selected') === 'true'; }
  function agentComposer(){
    const doc = state.root?.ownerDocument || document;
    const inputs = [...doc.querySelectorAll('.fm-project-content textarea[data-fma="input"], .fm-project-tray textarea[data-fma="input"]')];
    return inputs.find((node) => node.getClientRects().length) || inputs[0] || null;
  }
  function waitFor(test, ms = 6000){
    return new Promise((resolve) => {
      const found = test();
      if (found) { resolve(found); return; }
      const doc = state.root?.ownerDocument || document;
      const target = doc.querySelector('.fm-project-content') || doc.body;
      const observer = new MutationObserver(() => { const hit = test(); if (hit) { observer.disconnect(); clearTimeout(timer); resolve(hit); } });
      observer.observe(target, { childList: true, subtree: true });
      const timer = setTimeout(() => { observer.disconnect(); resolve(test()); }, ms);
    });
  }
  async function openAgent(){
    if (!agentIsOpen()) window.dispatchEvent(new CustomEvent('fm:project-trays:select', { detail: { key: 'agent' } }));
    return waitFor(() => { const input = agentComposer(); return input && input.getClientRects().length ? input : null; });
  }
  // Sends a message to the project's agent, as if the person typed it in the tray and pressed send.
  async function askAgent(message, { send = true } = {}){
    const text = clean(message);
    const input = await openAgent();
    if (!input) { toast(t('agent_unavailable', 'The project agent is not available here.'), '', false); return; }
    if (!text) { input.focus({ preventScroll: true }); return; }
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (!send) { input.focus({ preventScroll: true }); return; }
    const button = input.closest('.fma-drawer, .fma-surface, form, [data-fma="composer"]')?.querySelector('[data-fma="send"]')
      || (input.ownerDocument).querySelector('.fm-project-content [data-fma="send"], .fm-project-tray [data-fma="send"]');
    await new Promise((r) => requestAnimationFrame(r));
    if (button && !button.disabled) button.click();
    else input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }
  // The tray says when a turn is running; when it ends the agent may have changed the project, so read it again.
  function onAgentState(event){
    const pending = !!event.detail?.pending;
    const was = state.agentWorking;
    state.agentWorking = pending;
    if (state.root) state.root.dataset.agentWorking = String(pending);
    if (was && !pending) refresh();
  }
  function watchAgent(){
    const doc = state.root?.ownerDocument || document;
    const tabs = doc.querySelector('.fm-project-tray-tabs');
    const sync = () => {
      const open = agentIsOpen();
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

  /* ---------- cards ---------- */

  // A card: { id, span, icon, title, count, tab, tools:[{act, icon, label, primary}], ask, body }
  function cardHtml(card){
    const tools = array(card.tools).map((tool) => `<button type="button" class="po3-tool${tool.primary ? ' is-primary' : ''}" data-po3-act="${esc(tool.act)}"${tool.arg ? ` data-po3-arg="${esc(tool.arg)}"` : ''} title="${esc(tool.label)}" aria-label="${esc(tool.label)}">${icon(tool.icon)}<span class="po3-tool-word">${esc(tool.short || tool.label)}</span></button>`).join('');
    const ask = card.ask && agentAvailable() ? `<button type="button" class="po3-tool is-agent" data-po3-ask="${esc(card.ask)}" title="${esc(t('ask_agent_about', 'Ask the agent about this'))}" aria-label="${esc(t('ask_agent_about', 'Ask the agent about this'))}">${icon('fa-wand-magic-sparkles')}</button>` : '';
    const title = `<span>${esc(card.title)}</span>${card.count != null && card.count !== '' ? `<small>${esc(card.count)}</small>` : ''}`;
    return `<section class="po3-card po3-c-${esc(card.id)}" data-po3-card="${esc(card.id)}"${card.span ? ` data-span="${card.span}"` : ''}>
      <header class="po3-card-head">
        ${card.tab ? `<button type="button" class="po3-card-title" data-po3-tab="${esc(card.tab)}" title="${esc(t('open_tab', 'Open {name}').replace('{name}', card.title))}">${icon(card.icon)}${title}</button>` : `<div class="po3-card-title">${icon(card.icon)}${title}</div>`}
        <div class="po3-tools">${tools}${ask}</div>
      </header>
      <div class="po3-card-body">${card.body}</div>
    </section>`;
  }
  const skeleton = () => '<div class="po3-skel w80"></div><div class="po3-skel w60"></div><div class="po3-skel w40"></div>';
  const empty = (text, action) => `<div class="po3-empty">${esc(text)}${action ? ` <button type="button" data-po3-act="${esc(action.act)}">${esc(action.label)}</button>` : ''}</div>`;
  function row({ key, act, arg, tab, ico, accent, title, sub, end, cls }){
    const attrs = act ? `data-po3-act="${esc(act)}"${arg ? ` data-po3-arg="${esc(arg)}"` : ''}` : tab ? `data-po3-tab="${esc(tab)}"` : '';
    const tag = attrs ? 'button type="button"' : 'div';
    return `<${tag} class="po3-row${cls ? ' ' + cls : ''}" ${attrs} data-po3-key="${esc(key || title)}">
      ${ico ? `<span class="po3-row-ico${accent ? ' is-accent' : ''}">${icon(ico)}</span>` : ''}
      <span class="po3-row-main"><strong>${esc(title)}</strong>${sub ? `<span>${esc(sub)}</span>` : ''}</span>
      ${end ? `<span class="po3-row-end">${end}</span>` : ''}
    </${tag.split(' ')[0]}>`;
  }

  /* ---------- quick actions: the owning apps' own dialogs ---------- */

  // Waits for something another tab draws (its app mounting), by watching the window's content, with one timeout.
  function whenReady(test, ms = 4000){
    return waitFor(test, ms);
  }
  function route(values){
    // The project window's own navigation: the apps in it (Money's dialogs) read their route there.
    try { window.Portal?.navigation?.push?.(values, { source: 'project-overview-3', ownedKeys: Object.keys(values) }); } catch (_) {}
  }
  async function scheduleApp(){
    openTab('schedule');
    return whenReady(() => { const app = window.Portal?.ProjectScheduleApp || window.Portal?.modules?.projectSchedule; return app?.context?.().mounted && app.openScheduleDialog ? app : null; });
  }
  async function docsTab(){
    openTab('docs');
    return whenReady(() => { const tab = window.Portal?.ProjectDocsTab; return tab?.openNewDocument ? tab : null; });
  }
  async function commsTab(){
    openTab('comms');
    return whenReady(() => { const tab = window.Portal?.CommsTab || window.Portal?.modules?.commsTab; return tab?.context?.().mounted && tab.openContactDraft ? tab : null; });
  }
  function backHere(){ openTab('overview_3'); }

  const actions = {
    camera(){
      window.FirstMateCamera?.prestart?.();
      const opener = window.Portal?.modules?.request?.openCamera;
      if (opener) return opener();
      openTab('photos');
    },
    photo(){ openTab('photos'); },
    async 'new-event'(){
      const app = await scheduleApp();
      if (app) await app.openScheduleDialog(undefined, null, {});
    },
    async event(id){
      const app = await scheduleApp();
      const ev = events().find((e) => String(e.id) === String(id));
      if (app && ev) await app.openScheduleDialog(first(ev.event_type_default_id, ev.event_type_id, ev.type_id), null, { event: ev });
    },
    'take-payment'(){ openTab('money'); route({ projectTab: 'money', moneyView: 'take_payment' }); },
    'new-invoice'(){ openTab('money'); route({ projectTab: 'money', moneyView: 'new_invoice' }); },
    async 'new-doc'(){
      const tab = await docsTab();
      if (!tab) return;
      const opened = await tab.openNewDocument({}, { onFinish: backHere });
      if (opened === false) toast(t('docs_unavailable', 'Documents are not available here.'), '', false);
    },
    async 'open-doc'(id){
      const doc = array(state.data.docs?.value).find((d) => String(d.id) === String(id));
      const tab = await docsTab();
      if (tab?.openEngineDocument && doc) await tab.openEngineDocument(doc);
    },
    async text(){ const tab = await commsTab(); tab?.openContactDraft('sms'); },
    async email(){ const tab = await commsTab(); tab?.openContactDraft('email'); }
  };

  /* Each area: a builder returns { card, kpi?, attention?[], chips?[] } from the data at hand, or null when the
   * organization does not have it. Areas are registered below and drawn in this order. */
  const areas = [];
  function area(def){ areas.push(def); }

  // Photos
  area({
    id: 'photos',
    enabled: () => hostFlag('projectPhotosEnabled', 'platform', 'project_photos', true),
    build(){
      const list = photos();
      const tabs = tabIds();
      const tab = tabs.has('photos') ? 'photos' : '';
      const recent = [...list].sort((a, b) => (toDate(b?.uploaded_at || b?.created_at)?.getTime() || 0) - (toDate(a?.uploaded_at || a?.created_at)?.getTime() || 0));
      const max = 11;
      const tiles = recent.slice(0, max).map((p, i) => {
        const src = photoThumb(p);
        return `<button type="button" class="po3-photo" data-po3-act="photo" data-po3-arg="${esc(p.id || p.media_id || i)}" data-po3-key="${esc(p.id || p.media_id || i)}" aria-label="${esc(p.label || p.alt || t('photo', 'Photo'))}">${src && !photoIsVideo(p) ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">` : ''}${photoIsVideo(p) ? `<span class="po3-photo-video">${icon('fa-play')}</span>` : ''}</button>`;
      });
      const more = list.length > max ? `<button type="button" class="po3-photo is-more" data-po3-tab="photos" data-po3-key="more">+${list.length - max}</button>` : '';
      const add = `<button type="button" class="po3-photo is-add" data-po3-act="camera" data-po3-key="add">${icon('fa-camera')}${esc(t('add_photos', 'Add photos'))}</button>`;
      return {
        card: {
          id: 'photos', span: 2, icon: 'fa-images', title: t('photos', 'Photos'), count: list.length ? String(list.length) : '', tab,
          tools: [{ act: 'camera', icon: 'fa-camera', label: t('take_photos', 'Take photos'), short: t('camera', 'Camera'), primary: true }],
          ask: list.length ? t('ask_photos', 'Look at the photos on this project and tell me what they show and anything that looks like a problem.') : '',
          body: `<div class="po3-photos">${add}${tiles.join('')}${more}</div>${!list.length ? empty(t('no_photos', 'No photos yet.')) : ''}`
        },
        attention: !list.length ? [] : []
      };
    }
  });

  // Schedule
  area({
    id: 'schedule',
    enabled: () => hostFlag('schedulingEnabled', 'platform', 'scheduling', false),
    build(){
      const tabs = tabIds();
      const tab = tabs.has('schedule') ? 'schedule' : '';
      const all = events().filter(eventScheduled).map((e) => ({ e, at: eventStart(e) })).filter((x) => x.at).sort((a, b) => a.at - b.at);
      const now = Date.now();
      const upcoming = all.filter((x) => (toDate(x.e?.end_at || x.e?.end)?.getTime() || x.at.getTime()) >= now);
      const past = all.filter((x) => !upcoming.includes(x));
      const unscheduled = events().filter((e) => !eventScheduled(e) && !['cancelled','canceled'].includes(clean(e?.status).toLowerCase()));
      const next = upcoming[0];
      let body = '';
      if (next) {
        const d = next.at;
        body += `<button type="button" class="po3-row" data-po3-act="event" data-po3-arg="${esc(next.e.id || '')}" data-po3-key="next" style="border:0">
          <span class="po3-date"><small>${esc(d.toLocaleDateString([], { month:'short' }))}</small><strong>${d.getDate()}</strong></span>
          <span class="po3-next-main"><strong>${esc(first(next.e.title, next.e.name, eventKind(next.e) === 'appointment' ? t('appointment', 'Appointment') : t('work', 'Work')))}</strong><span>${esc([whenLabel(d), eventWho(next.e)].filter(Boolean).join(' · '))}</span></span>
        </button>`;
      }
      const rest = upcoming.slice(1, 4).map(({ e, at }) => row({ key: e.id, act: 'event', arg: e.id, ico: eventKind(e) === 'appointment' ? 'fa-handshake' : 'fa-helmet-safety', title: first(e.title, e.name, t('event', 'Event')), sub: eventWho(e), end: esc(whenLabel(at)) })).join('');
      if (rest) body += `<div class="po3-rows">${rest}</div>`;
      const last = past[past.length - 1];
      if (last) body += `<div class="po3-sub">${esc(t('last', 'Last'))}</div><div class="po3-rows">${row({ key: 'last-' + (last.e.id || ''), act: 'event', arg: last.e.id, ico: 'fa-clock-rotate-left', title: first(last.e.title, last.e.name, t('event', 'Event')), sub: eventWho(last.e), end: esc(whenLabel(last.at, false)) })}</div>`;
      if (!body) body = empty(t('nothing_scheduled', 'Nothing scheduled.'), { act: 'new-event', label: t('schedule_something', 'Schedule something') });
      if (unscheduled.length) body += `<div class="po3-sub">${esc(t('to_schedule', 'To schedule'))}</div><div class="po3-rows">${unscheduled.slice(0, 2).map((e) => row({ key: 'u-' + (e.id || ''), act: 'event', arg: e.id, ico: 'fa-calendar-plus', title: first(e.title, e.name, t('event', 'Event')), end: pill(t('unscheduled', 'Unscheduled'), 'unscheduled') })).join('')}</div>`;
      const attention = [];
      if (!upcoming.length) attention.push({ key: 'no-upcoming', level: 'warn', ico: 'fa-calendar-xmark', title: t('attn_nothing_ahead', 'Nothing on the calendar'), sub: past.length ? t('attn_last_event', 'Last event {when}').replace('{when}', whenLabel(last.at, false)) : t('attn_never_scheduled', 'No appointment or work has been scheduled'), action: { act: 'new-event', label: t('schedule', 'Schedule') }, ask: t('ask_schedule_next', 'What should be scheduled next on this project, and when could it happen?') });
      if (unscheduled.length) attention.push({ key: 'unscheduled', level: 'info', ico: 'fa-calendar-plus', title: t('attn_unscheduled', '{n} to schedule').replace('{n}', unscheduled.length), sub: unscheduled.map((e) => first(e.title, e.name)).filter(Boolean).slice(0, 2).join(', '), action: tab ? { tab, label: t('open', 'Open') } : null });
      return {
        card: { id: 'schedule', icon: 'fa-calendar-days', title: t('schedule', 'Schedule'), count: upcoming.length ? t('n_upcoming', '{n} upcoming').replace('{n}', upcoming.length) : '', tab,
          tools: [{ act: 'new-event', icon: 'fa-plus', label: t('new_event', 'New event'), short: t('event_short', 'Event'), primary: true }],
          ask: t('ask_schedule', 'Summarize the schedule for this project: what is booked, who is on it, and what still needs scheduling.'), body },
        chips: next ? [{ key: 'prep', icon: 'fa-clipboard-check', label: t('chip_prep', 'Get ready for {title}').replace('{title}', first(next.e.title, next.e.name, t('the_next_visit', 'the next visit'))), ask: t('ask_prep', 'Get me ready for "{title}" on {when}: who is going, what they need on site, and anything open that could hold it up.').replace('{title}', first(next.e.title, next.e.name)).replace('{when}', whenLabel(next.at)) }] : [],
        kpi: { id: 'schedule', tab, label: t('next_up', 'Next up'), value: next ? whenLabel(next.at, false) : '—', sub: next ? first(next.e.title, next.e.name) : t('nothing_scheduled_short', 'Nothing scheduled') },
        attention
      };
    }
  });

  // Scope and materials (Operations)
  area({
    id: 'scope',
    enabled: () => hostFlag('materialsEnabled', 'platform', 'materials', false),
    build(){
      const tabs = tabIds();
      const tab = tabs.has('materials') ? 'materials' : '';
      const loaded = state.data.materials;
      const value = loaded?.ok ? object(loaded.value) : null;
      let body;
      const attention = [];
      if (!loaded) body = skeleton();
      else if (!loaded.ok) body = empty(t('scope_failed', 'Lists could not be loaded.'));
      else {
        const lists = array(value.lists);
        const orders = array(value.orders);
        const listRows = lists.slice(0, 4).map((l) => {
          const items = array(l.items || l.lines || l.line_items);
          const count = Number(l.item_count ?? l.line_count ?? items.length) || 0;
          const kind = clean(l.resource_type || l.type || 'material').toLowerCase();
          const totalCents = Number(l.total_cents ?? l.totals?.total_cents ?? l.summary?.total_cents);
          return row({ key: 'l-' + l.id, tab, ico: kind.startsWith('labor') ? 'fa-helmet-safety' : kind.startsWith('equip') ? 'fa-truck-pickup' : 'fa-boxes-stacked', accent: true,
            title: first(l.title, l.name, t('list', 'List')),
            sub: [count ? t('n_items', '{n} items').replace('{n}', count) : '', humanize(kind)].filter(Boolean).join(' · '),
            end: [Number.isFinite(totalCents) && totalCents ? esc(money(totalCents)) : '', pill(humanize(first(l.status, l.delivery_status)), first(l.status, l.delivery_status))].join('') });
        }).join('');
        const orderRows = orders.slice(0, 3).map((o) => row({ key: 'o-' + o.id, tab, ico: 'fa-truck', title: first(o.title, o.vendor?.name, o.supplier_name, t('material_order', 'Material order')), sub: [first(o.po_number, o.number), whenLabel(o.delivery_date || o.delivery_at || o.requested_delivery_at, false)].filter(Boolean).join(' · '), end: pill(humanize(first(o.delivery_status, o.status), t('ordered', 'Ordered')), first(o.delivery_status, o.status)) })).join('');
        body = listRows ? `<div class="po3-rows">${listRows}</div>` : empty(t('no_lists', 'No lists yet.'), tab ? { act: 'tab:' + tab, label: t('start_scope', 'Start the scope') } : null);
        if (orderRows) body += `<div class="po3-sub">${esc(t('orders', 'Orders'))}</div><div class="po3-rows">${orderRows}</div>`;
        const materialLists = lists.filter((l) => clean(l.resource_type || l.type || 'material').toLowerCase().startsWith('material'));
        if (materialLists.length && !orders.length) attention.push({ key: 'no-orders', level: 'info', ico: 'fa-truck', title: t('attn_no_orders', 'Materials not ordered'), sub: t('attn_no_orders_sub', '{n} material list(s), no order yet').replace('{n}', materialLists.length), action: tab ? { tab, label: t('open', 'Open') } : null, ask: t('ask_order', 'Are the materials for this project ready to order? Check the lists and tell me what is missing.') });
        const late = orders.filter((o) => { const d = toDate(o.delivery_date || o.delivery_at); return d && d.getTime() < Date.now() && !/deliver|received|complete/.test(clean(first(o.delivery_status, o.status)).toLowerCase()); });
        if (late.length) attention.push({ key: 'late-orders', level: 'bad', ico: 'fa-truck-ramp-box', title: t('attn_late_orders', 'Delivery overdue'), sub: late.map((o) => first(o.title, o.vendor?.name)).filter(Boolean).join(', '), action: tab ? { tab, label: t('open', 'Open') } : null });
      }
      return {
        card: { id: 'scope', icon: 'fa-clipboard-list', title: t('scope', 'Scope & materials'), count: value ? String(array(value.lists).length || '') : '', tab,
          ask: t('ask_scope', 'Summarize the scope of work on this project: the lists, what is in them, and what is ordered or still to order.'), body },
        attention
      };
    }
  });

  // Money (Finance): the project's summary and invoices, from the payments API the Money tab reads.
  const paymentsApi = () => window.PaymentsAPI || (() => { try { return window.top.PaymentsAPI; } catch (_) { return null; } })();
  const moneyOn = () => hostFlag('moneyEnabled', 'platform', 'money', false) && !!paymentsApi()?.projects?.summary;
  extraLoaders.push(['money', moneyOn, async () => {
    const api = paymentsApi();
    const [summary, invoices] = await Promise.all([
      api.projects.summary(orgId(), projectId()),
      api.invoices?.list ? api.invoices.list(orgId(), projectId()).catch(() => ({ invoices: [] })) : { invoices: [] }
    ]);
    return { summary: object(summary?.summary), invoices: array(invoices?.invoices) };
  }]);
  function invoiceOpen(inv){
    const status = clean(inv.status).toLowerCase();
    return !['paid','void','voided','cancelled','canceled','draft','refunded'].includes(status) && Number(inv.balance_due_cents ?? inv.total_cents) > 0;
  }
  area({
    id: 'money',
    enabled: moneyOn,
    build(){
      const tab = tabIds().has('money') ? 'money' : '';
      const loaded = state.data.money;
      const v = loaded?.ok ? object(loaded.value) : null;
      const attention = [];
      let body;
      let kpis = [];
      const chips = [];
      if (!loaded) body = skeleton();
      else if (!loaded.ok) body = empty(t('money_failed', 'Financials could not be loaded.'));
      else {
        const s = object(v.summary);
        const currency = first(s.currency, s.currency_code);
        const contract = Number(s.projected_revenue_cents ?? s.project_total_cents) || 0;
        const collected = Number(s.total_collected_cents) || 0;
        const remaining = Number.isFinite(Number(s.total_remaining_cents)) ? Number(s.total_remaining_cents) : Math.max(0, contract - collected);
        const invoices = array(v.invoices).filter((inv) => !['void','voided'].includes(clean(inv.status).toLowerCase()));
        const billedOpen = invoices.filter(invoiceOpen).reduce((sum, inv) => sum + (Number(inv.balance_due_cents ?? inv.total_cents) || 0), 0);
        const overdue = invoices.filter((inv) => invoiceOpen(inv) && toDate(inv.due_date) && dayDiff(toDate(inv.due_date)) < 0);
        const drafts = invoices.filter((inv) => clean(inv.status || 'draft').toLowerCase() === 'draft');
        const paidPct = contract > 0 ? Math.round(collected / contract * 100) : 0;
        const billedPct = contract > 0 ? Math.min(100 - paidPct, Math.round(billedOpen / contract * 100)) : 0;
        const fmt = (c) => money(c, { currency });
        body = `<div class="po3-money-figs">
            <div class="po3-fig"><small>${esc(t('contract', 'Contract'))}</small><strong>${esc(contract ? fmt(contract) : '—')}</strong></div>
            <div class="po3-fig"><small>${esc(t('collected', 'Collected'))}</small><strong>${esc(fmt(collected))}</strong></div>
            <div class="po3-fig${overdue.length ? ' is-due' : ''}"><small>${esc(t('balance', 'Balance'))}</small><strong>${esc(contract || remaining ? fmt(remaining) : '—')}</strong></div>
          </div>
          ${contract > 0 ? `<div class="po3-meter" title="${esc(t('meter_title', '{paid}% collected').replace('{paid}', paidPct))}"><span class="paid" style="width:${paidPct}%"></span><span class="billed" style="width:${billedPct}%"></span></div>` : ''}`;
        const rows = [...invoices].sort((a, b) => (toDate(b.issue_date || b.created_at)?.getTime() || 0) - (toDate(a.issue_date || a.created_at)?.getTime() || 0)).slice(0, 3).map((inv) => {
          const due = toDate(inv.due_date);
          const isOverdue = invoiceOpen(inv) && due && dayDiff(due) < 0;
          const status = isOverdue ? 'overdue' : clean(inv.status || 'draft');
          return row({ key: 'i-' + inv.id, tab, ico: 'fa-file-invoice-dollar', title: inv.invoice_number ? t('invoice_n', 'Invoice {n}').replace('{n}', inv.invoice_number) : t('invoice', 'Invoice'),
            sub: [due ? t('due_when', 'Due {when}').replace('{when}', whenLabel(due, false)) : '', first(array(inv.line_items)[0]?.description)].filter(Boolean).join(' · '),
            end: `${esc(fmt(Number(invoiceOpen(inv) ? (inv.balance_due_cents ?? inv.total_cents) : inv.total_cents) || 0))}${pill(humanize(status), status)}` });
        }).join('');
        body += rows ? `<div class="po3-rows">${rows}</div>` : empty(t('no_invoices', 'No invoices yet.'), { act: 'new-invoice', label: t('create_invoice', 'Create one') });
        if (overdue.length) attention.push({ key: 'overdue', level: 'bad', ico: 'fa-file-invoice-dollar', title: t('attn_overdue', '{n} overdue invoice(s)').replace('{n}', overdue.length), sub: fmt(overdue.reduce((sum, inv) => sum + (Number(inv.balance_due_cents ?? inv.total_cents) || 0), 0)), action: { act: 'take-payment', label: t('take_payment', 'Take payment') }, ask: t('ask_overdue', 'An invoice on this project is overdue. Draft a polite payment reminder to the customer and show it to me before sending.') });
        if (drafts.length) attention.push({ key: 'draft-invoices', level: 'warn', ico: 'fa-file-invoice', title: t('attn_draft_invoices', '{n} invoice draft(s) not sent').replace('{n}', drafts.length), sub: fmt(drafts.reduce((sum, inv) => sum + (Number(inv.total_cents) || 0), 0)), action: tab ? { tab, label: t('review', 'Review') } : null });
        if (contract > 0 && remaining > 0 && !billedOpen && !drafts.length && invoices.length) attention.push({ key: 'unbilled', level: 'info', ico: 'fa-hand-holding-dollar', title: t('attn_unbilled', '{amount} not invoiced yet').replace('{amount}', fmt(remaining)), sub: t('attn_unbilled_sub', 'Nothing is billed against the balance'), action: { act: 'new-invoice', label: t('invoice', 'Invoice') } });
        if (overdue.length || remaining > 0) chips.push(overdue.length
          ? { key: 'remind', icon: 'fa-bell', label: t('chip_remind', 'Payment reminder'), ask: t('ask_overdue', 'An invoice on this project is overdue. Draft a polite payment reminder to the customer and show it to me before sending.') }
          : { key: 'collect', icon: 'fa-hand-holding-dollar', label: t('chip_collect', 'What is owed?'), ask: t('ask_collect', 'What does the customer still owe on this project, what is invoiced, and when is it due?') });
        kpis = [
          { id: 'contract', tab, label: t('contract', 'Contract'), value: contract ? fmt(contract) : '—', sub: contract ? t('pct_collected', '{n}% collected').replace('{n}', paidPct) : t('no_contract', 'No contract value yet'), bar: contract ? paidPct : NaN },
          { id: 'balance', tab, label: t('balance_due', 'Balance due'), value: fmt(remaining), sub: overdue.length ? t('n_overdue', '{n} overdue').replace('{n}', overdue.length) : billedOpen ? t('billed_open', '{amount} invoiced').replace('{amount}', fmt(billedOpen)) : t('nothing_invoiced', 'Nothing invoiced') }
        ];
      }
      return {
        card: { id: 'money', icon: 'fa-dollar-sign', title: t('money', 'Money'), tab,
          tools: [{ act: 'take-payment', icon: 'fa-credit-card', label: t('take_payment', 'Take payment'), short: t('payment', 'Payment'), primary: true }, { act: 'new-invoice', icon: 'fa-file-invoice', label: t('new_invoice', 'New invoice'), short: t('invoice', 'Invoice') }],
          ask: t('ask_money', 'Review the money on this project: contract, invoiced, collected and what is still owed, and tell me what should happen next.'), body },
        kpis, attention, chips
      };
    }
  });

  // Checklists: progress per checklist and the next open items, ticked right here.
  const crewApi = () => window.CrewAPI || (() => { try { return window.top.CrewAPI; } catch (_) { return null; } })();
  const checklistsOn = () => tabIds().has('checklists') && !!crewApi()?.projects?.checklists;
  extraLoaders.push(['checklists', checklistsOn, async () => {
    const data = await crewApi().projects.checklists(orgId(), projectId());
    return array(data?.checklists);
  }]);
  const ticking = new Set();
  area({
    id: 'checklists',
    enabled: checklistsOn,
    build(){
      const tab = 'checklists';
      const loaded = state.data.checklists;
      let body;
      let kpi = null;
      const attention = [];
      if (!loaded) body = skeleton();
      else if (!loaded.ok) body = empty(t('checklists_failed', 'Checklists could not be loaded.'));
      else {
        const lists = array(loaded.value);
        const all = lists.flatMap((c) => array(c.items).map((item) => ({ c, item })));
        const done = all.filter(({ item }) => item.completed).length;
        const progress = lists.slice(0, 4).map((c) => {
          const items = array(c.items);
          const n = items.filter((i) => i.completed).length;
          const pct = items.length ? Math.round(n / items.length * 100) : 0;
          return `<button type="button" class="po3-row po3-progress" data-po3-tab="${tab}" data-po3-key="c-${esc(c.id)}"><strong>${esc(first(c.title, t('checklist', 'Checklist')))}</strong><span class="po3-bar"><span style="width:${pct}%"></span></span><small>${n}/${items.length}</small></button>`;
        }).join('');
        const open = all.filter(({ item }) => !item.completed && clean(item.item_type || 'todo') === 'todo').slice(0, 5);
        const checks = open.map(({ c, item }) => {
          const busy = ticking.has(`${c.id}:${item.id}`);
          return `<div class="po3-check" data-po3-key="k-${esc(c.id)}-${esc(item.id)}"><button type="button" class="po3-check-box" role="checkbox" aria-checked="false" data-po3-act="tick" data-po3-arg="${esc(c.id)}|${esc(item.id)}" aria-label="${esc(t('mark_done', 'Mark done: {item}').replace('{item}', first(item.title)))}"${busy ? ' disabled' : ''}>${icon('fa-check')}</button><span>${esc(first(item.title, t('item', 'Item')))}</span><small>${esc(first(c.title))}</small></div>`;
        }).join('');
        body = progress ? `<div class="po3-rows">${progress}</div>` : empty(t('no_checklists', 'No checklists on this project.'), { act: 'tab:checklists', label: t('add_checklist', 'Add one') });
        if (checks) body += `<div class="po3-sub">${esc(t('next_items', 'Next items'))}</div><div class="po3-rows">${checks}</div>`;
        else if (all.length && done === all.length) body += `<div class="po3-allgood">${icon('fa-circle-check')}<span>${esc(t('all_done', 'Every item is done.'))}</span></div>`;
        const unsigned = lists.filter((c) => c.signature_required && !c.crew_signature?.signer_name && array(c.items).length && array(c.items).every((i) => i.completed));
        if (unsigned.length) attention.push({ key: 'unsigned', level: 'warn', ico: 'fa-signature', title: t('attn_unsigned', 'Checklist waiting for sign-off'), sub: unsigned.map((c) => c.title).join(', '), action: { tab, label: t('sign', 'Sign') } });
        if (all.length) kpi = { id: 'checklists', tab, label: t('checklists', 'Checklists'), value: `${all.length ? Math.round(done / all.length * 100) : 0}%`, sub: t('n_of_m_done', '{n} of {m} done').replace('{n}', done).replace('{m}', all.length), bar: all.length ? done / all.length * 100 : 0 };
      }
      return {
        card: { id: 'checklists', icon: 'fa-list-check', title: t('checklists', 'Checklists'), tab,
          ask: t('ask_checklists', 'Which checklist items on this project are still open, and is anything blocking them?'), body },
        kpi, attention
      };
    }
  });
  actions.tick = async (arg, button) => {
    const [checklistId, itemId] = String(arg).split('|');
    const key = `${checklistId}:${itemId}`;
    const list = array(state.data.checklists?.value).find((c) => String(c.id) === checklistId);
    const item = array(list?.items).find((i) => String(i.id) === itemId);
    if (!item || ticking.has(key)) return;
    ticking.add(key);
    button?.setAttribute('aria-checked', 'true');
    if (button) button.disabled = true;
    try {
      const result = await crewApi().projects.updateItemInChecklist(orgId(), projectId(), checklistId, itemId, { completed: true });
      Object.assign(item, object(result?.item), { completed: true });
      toast(t('item_done', 'Marked done'), first(item.title), true);
    } catch (error) {
      button?.setAttribute('aria-checked', 'false');
      toast(t('item_failed', 'Could not mark it done'), clean(error?.message), false);
    } finally {
      ticking.delete(key);
      if (button) button.disabled = false;
      schedulePaint();
    }
  };

  // Documents: proposals, contracts and other engine documents, with what the customer did with them.
  const documentsApi = () => window.DocumentsAPI || (() => { try { return window.top.DocumentsAPI; } catch (_) { return null; } })();
  const docsOn = () => tabIds().has('docs');
  extraLoaders.push(['docs', docsOn, async () => {
    const api = documentsApi();
    const oid = orgId(), pid = projectId();
    // The documents engine (proposals, contracts) is an organization capability; uploads are read either way.
    const [engine, uploads] = await Promise.all([
      api?.documents?.listForProject ? api.documents.listForProject(oid, pid).then((res) => array(res?.documents || res?.items), () => null) : null,
      window.PlatformAPI?.projectDocuments?.list ? window.PlatformAPI.projectDocuments.list(oid, pid).then((res) => array(res?.uploaded_documents || res?.documents), () => []) : []
    ]);
    return { engine, uploads };
  }]);
  const DOC_ICONS = { proposal: 'fa-file-signature', invoice: 'fa-file-invoice-dollar', change_order: 'fa-file-medical', contract: 'fa-file-contract', work_order: 'fa-clipboard-check', receipt: 'fa-receipt' };
  function docTotal(doc){
    const summary = Number(object(doc?.summary).total_cents);
    if (Number.isFinite(summary) && summary > 0) return summary;
    const params = object(doc?.params);
    for (const k of ['amount_due_cents', 'total_cents', 'amount_cents']) { const n = Number(params[k]); if (Number.isFinite(n) && n > 0) return n; }
    return 0;
  }
  area({
    id: 'docs',
    enabled: docsOn,
    build(){
      const tab = 'docs';
      const loaded = state.data.docs;
      const attention = [];
      const engineOn = !!(loaded?.ok && Array.isArray(loaded.value?.engine));
      const engine = engineOn ? loaded.value.engine : [];
      const uploads = loaded?.ok ? array(loaded.value?.uploads).map((u, i) => ({ id: first(u.id, u.media_id, 'u' + i), title: first(u.title, u.label, u.name, u.file_name, t('file', 'File')), document_type: 'upload', status: '', updated_at: first(u.updated_at, u.created_at, u.uploaded_at), upload: true })) : [];
      const legacy = proposals().map((p, i) => ({ id: first(p.id, 'p' + i), title: first(p.title, p.name, p.proposal_title, t('proposal', 'Proposal')), document_type: 'proposal', status: first(p.status, p.delivery_status, 'draft'), updated_at: first(p.updated_at, p.created_at), legacy: true }));
      const docs = [...engine, ...legacy.filter((p) => !engine.some((d) => String(d.id) === String(p.id))), ...uploads]
        .filter((d) => !['archived'].includes(clean(d.status).toLowerCase()))
        .sort((a, b) => (toDate(b.updated_at || b.created_at)?.getTime() || 0) - (toDate(a.updated_at || a.created_at)?.getTime() || 0));
      let body;
      if (!loaded && !legacy.length) body = skeleton();
      else {
        const rows = docs.slice(0, 4).map((d) => {
          const type = clean(d.document_type || 'generic');
          const total = docTotal(d);
          return row({ key: 'd-' + d.id, act: d.legacy || d.upload ? '' : 'open-doc', arg: d.id, tab, ico: d.upload ? 'fa-paperclip' : (DOC_ICONS[type] || 'fa-file-lines'), accent: !d.upload,
            title: first(d.title, humanize(type, t('document', 'Document'))),
            sub: [d.upload ? t('uploaded', 'Uploaded') : humanize(type), agoLabel(d.updated_at || d.created_at)].filter(Boolean).join(' · '),
            end: d.upload ? '' : `${total ? esc(money(total)) : ''}${pill(humanize(first(d.status, 'draft')), first(d.status, 'draft'))}` });
        }).join('');
        body = rows ? `<div class="po3-rows">${rows}</div>` : empty(t('no_docs', 'No documents yet.'), { act: 'new-doc', label: t('create_document', 'Create one') });
        const waiting = docs.filter((d) => ['sent', 'viewed', 'issued', 'in_progress'].includes(clean(d.status).toLowerCase()) && ['proposal', 'contract', 'change_order'].includes(clean(d.document_type)));
        waiting.slice(0, 2).forEach((d) => {
          const since = toDate(d.sent_at || d.updated_at || d.created_at);
          const days = since ? -dayDiff(since) : 0;
          attention.push({ key: 'wait-' + d.id, level: days >= 3 ? 'warn' : 'info', ico: 'fa-file-signature', title: t('attn_waiting_doc', '{title} not signed yet').replace('{title}', first(d.title, humanize(d.document_type))), sub: [humanize(d.status), since ? t('since_when', 'since {when}').replace('{when}', whenLabel(since, false)) : ''].filter(Boolean).join(' '), action: { act: 'open-doc', arg: d.id, label: t('open', 'Open') }, ask: t('ask_follow_up_doc', 'The {title} on this project has not been signed. Draft a short follow-up to the customer and show it to me before sending.').replace('{title}', first(d.title, humanize(d.document_type))) });
        });
        if (engineOn && !engine.length && !legacy.length) attention.push({ key: 'no-docs', level: 'info', ico: 'fa-file-signature', title: t('attn_no_proposal', 'No proposal yet'), sub: t('attn_no_proposal_sub', 'Nothing has been sent to the customer'), action: { act: 'new-doc', label: t('create', 'Create') }, ask: t('ask_proposal', 'Help me put together a proposal for this project from what you know about it. Ask me what you need.') });
      }
      return {
        card: { id: 'docs', icon: 'fa-folder-open', title: t('documents', 'Documents'), count: docs.length ? String(docs.length) : '', tab,
          tools: [{ act: 'new-doc', icon: 'fa-plus', label: t('new_document', 'New document'), short: t('new', 'New'), primary: true }],
          ask: t('ask_docs', 'List the documents on this project with their status, and tell me which ones need a follow-up.'), body },
        attention
      };
    }
  });

  // Conversations: the latest texts, emails and calls with the customer.
  const commsApi = () => window.CommsAPI || (() => { try { return window.top.CommsAPI; } catch (_) { return null; } })();
  const commsOn = () => tabIds().has('comms') && !!commsApi()?.overview;
  extraLoaders.push(['comms', commsOn, async () => {
    const res = await commsApi().overview(orgId(), projectId());
    return object(res?.overview);
  }]);
  const CHANNEL_ICONS = { sms: 'fa-comment-sms', email: 'fa-envelope', call: 'fa-phone', voice: 'fa-phone', webchat: 'fa-comments' };
  area({
    id: 'comms',
    enabled: commsOn,
    build(){
      const tab = 'comms';
      const loaded = state.data.comms;
      const attention = [];
      let body;
      let kpi = null;
      if (!loaded) body = skeleton();
      else if (!loaded.ok) body = empty(t('comms_failed', 'Conversations could not be loaded.'));
      else {
        const o = object(loaded.value);
        const recent = array(o.recent).filter(Boolean).sort((a, b) => (toDate(b.created_at)?.getTime() || 0) - (toDate(a.created_at)?.getTime() || 0));
        const rows = recent.slice(0, 4).map((m) => {
          const channel = clean(m.channel).toLowerCase();
          const inbound = clean(m.direction).toLowerCase() === 'inbound';
          const who = inbound ? first(m.sender?.name, m.sender?.address, t('customer', 'Customer')) : t('you', 'You');
          return row({ key: 'm-' + (m.id || m.created_at), tab, ico: CHANNEL_ICONS[channel] || 'fa-message', accent: inbound,
            title: `${who}${m.subject ? ' — ' + clean(m.subject) : ''}`, sub: clean(m.text).replace(/\s+/g, ' ').slice(0, 120), end: esc(agoLabel(m.created_at)) });
        }).join('');
        body = rows ? `<div class="po3-rows">${rows}</div>` : empty(t('no_messages', 'No texts, emails or calls yet.'), { act: 'text', label: t('send_text', 'Send a text') });
        const last = recent[0];
        if (last && clean(last.direction).toLowerCase() === 'inbound' && ['sms', 'email', 'webchat'].includes(clean(last.channel).toLowerCase())) attention.push({ key: 'reply', level: 'warn', ico: CHANNEL_ICONS[clean(last.channel).toLowerCase()] || 'fa-reply', title: t('attn_reply', '{who} is waiting for a reply').replace('{who}', first(last.sender?.name, t('the_customer', 'The customer'))), sub: `${agoLabel(last.created_at)} · ${clean(last.text).replace(/\s+/g, ' ').slice(0, 80)}`, action: { tab, label: t('reply', 'Reply') }, ask: t('ask_reply', 'Read the customer\'s latest message on this project and draft a reply. Show it to me before sending.') });
        const missed = recent.find((m) => ['call', 'voice'].includes(clean(m.channel).toLowerCase()) && clean(m.direction).toLowerCase() === 'inbound' && /missed|no.?answer|voicemail/i.test(`${m.status || ''} ${m.disposition || ''} ${m.text || ''}`));
        if (missed && missed === last) attention.push({ key: 'missed', level: 'warn', ico: 'fa-phone-slash', title: t('attn_missed', 'Missed call from {who}').replace('{who}', first(missed.sender?.name, missed.sender?.address, t('the_customer', 'the customer'))), sub: agoLabel(missed.created_at), action: { tab, label: t('call_back', 'Call back') } });
        const drafts = Number(o.pending_ai_drafts) || 0;
        if (drafts) attention.push({ key: 'ai-drafts', level: 'info', ico: 'fa-wand-magic-sparkles', title: t('attn_ai_drafts', '{n} reply draft(s) to review').replace('{n}', drafts), action: { tab, label: t('review', 'Review') } });
        kpi = { id: 'comms', tab, label: t('last_contact', 'Last contact'), value: last ? agoLabel(last.created_at) : '—', sub: last ? `${clean(last.direction).toLowerCase() === 'inbound' ? t('from_customer', 'From customer') : t('from_you', 'From you')} · ${humanize(last.channel)}` : t('no_contact', 'No contact yet') };
      }
      return {
        card: { id: 'comms', icon: 'fa-comments', title: t('conversations', 'Conversations'), tab,
          tools: [{ act: 'text', icon: 'fa-comment-sms', label: t('send_text', 'Send a text'), short: t('text', 'Text'), primary: true }, { act: 'email', icon: 'fa-envelope', label: t('send_email', 'Send an email'), short: t('email', 'Email') }],
          ask: t('ask_comms', 'Summarize the conversation with the customer on this project and tell me if anything is waiting on us.'), body },
        kpi, attention
      };
    }
  });

  /* ---------- painting ---------- */

  let paintFrame = 0;
  function schedulePaint(){
    if (paintFrame || state.destroyed) return;
    paintFrame = requestAnimationFrame(() => { paintFrame = 0; paint(); });
  }

  function attentionHtml(items){
    if (!items.length) return `<div class="po3-allgood">${icon('fa-circle-check')}<span>${esc(t('all_clear', 'Nothing needs attention right now.'))}</span></div>`;
    const order = { bad: 0, warn: 1, info: 2, good: 3 };
    return `<div class="po3-rows">${items.sort((a, b) => (order[a.level] ?? 9) - (order[b.level] ?? 9)).slice(0, 6).map((item) => {
      const action = item.action ? (item.action.tab
        ? `<button type="button" class="po3-act" data-po3-tab="${esc(item.action.tab)}">${esc(item.action.label)}</button>`
        : `<button type="button" class="po3-act" data-po3-act="${esc(item.action.act)}"${item.action.arg ? ` data-po3-arg="${esc(item.action.arg)}"` : ''}>${esc(item.action.label)}</button>`) : '';
      const ask = item.ask && agentAvailable() ? `<button type="button" class="po3-act is-agent" data-po3-ask="${esc(item.ask)}" title="${esc(t('ask_agent', 'Ask the agent'))}" aria-label="${esc(t('ask_agent', 'Ask the agent'))}">${icon('fa-wand-magic-sparkles')}</button>` : '';
      return `<div class="po3-row" data-po3-key="${esc(item.key)}">
        <span class="po3-row-ico ${esc(item.level || '')}">${icon(item.ico || 'fa-circle-exclamation')}</span>
        <span class="po3-row-main"><strong>${esc(item.title)}</strong>${item.sub ? `<span>${esc(item.sub)}</span>` : ''}</span>
        <span class="po3-row-end">${action}${ask}</span>
      </div>`;
    }).join('')}</div>`;
  }

  function kpiHtml(kpi){
    const bar = Number.isFinite(kpi.bar) ? `<span class="po3-kpi-bar"><span style="width:${Math.max(0, Math.min(100, kpi.bar))}%"></span></span>` : '';
    const attrs = kpi.tab ? `data-po3-tab="${esc(kpi.tab)}"` : kpi.act ? `data-po3-act="${esc(kpi.act)}"` : '';
    return `<button type="button" class="po3-kpi" ${attrs} data-po3-key="${esc(kpi.id)}"><span class="po3-kpi-label">${esc(kpi.label)}</span><span class="po3-kpi-value">${esc(kpi.value)}</span>${kpi.sub ? `<span class="po3-kpi-sub">${esc(kpi.sub)}</span>` : ''}${bar}</button>`;
  }

  function chipsFor(built){
    const chips = [{ key: 'status', icon: 'fa-wand-magic-sparkles', label: t('chip_status', 'Where does this stand?'), ask: t('ask_status', 'Give me a short status of this project: where it stands, what happened last, and the next three things to do.') }];
    built.forEach((b) => array(b.chips).forEach((c) => chips.push(c)));
    chips.push({ key: 'update', icon: 'fa-message', label: t('chip_update', 'Draft a customer update'), ask: t('ask_update', 'Draft a short update for the customer on this project. Show me the draft before sending anything.') });
    chips.push({ key: 'todo', icon: 'fa-list-check', label: t('chip_todos', 'Make my to-dos'), ask: t('ask_todos', 'Look at this project and suggest to-dos for what is still open. Ask me before creating them.') });
    return chips.slice(0, 6);
  }

  function paint(){
    const root = state.root;
    if (!root?.isConnected || state.destroyed) return;
    const top = root.querySelector('[data-po3-region="top"]');
    const grid = root.querySelector('[data-po3-region="grid"]');
    if (!top || !grid) return;
    const built = areas.filter((a) => { try { return a.enabled(); } catch (_) { return false; } }).map((a) => { try { return a.build(); } catch (error) { console.warn('[gp507] area failed', a.id, error); return null; } }).filter(Boolean);
    const attention = built.flatMap((b) => array(b.attention));
    const kpis = built.flatMap((b) => [b.kpi, ...array(b.kpis)]).filter(Boolean).sort((a, b) => kpiOrder.indexOf(a.id) - kpiOrder.indexOf(b.id));
    const chips = agentAvailable() ? chipsFor(built) : [];
    const ask = agentAvailable() ? `<div class="po3-ask"><label class="po3-ask-box">${icon('fa-wand-magic-sparkles')}<input type="text" data-po3-ask-input placeholder="${esc(t('ask_placeholder', 'Ask the agent about this project, or tell it what to do…'))}" aria-label="${esc(t('ask_label', 'Ask the project agent'))}" enterkeyhint="send" autocomplete="off"><button type="button" class="po3-ask-send" data-po3-ask-send aria-label="${esc(t('send', 'Send'))}" title="${esc(t('send', 'Send'))}">${icon('fa-arrow-up')}</button></label></div>` : '';
    const chipHtml = chips.length ? `<div class="po3-chips" role="list"><span class="po3-working" data-po3-key="working" role="status"><span></span>${esc(t('agent_working', 'Agent is working…'))}</span>${chips.map((c) => `<button type="button" role="listitem" class="po3-chip" data-po3-ask="${esc(c.ask)}" data-po3-key="${esc(c.key)}">${icon(c.icon)}${esc(c.label)}</button>`).join('')}</div>` : '';
    const topHtml = `${ask}${chipHtml}${kpis.length ? `<div class="po3-kpis">${kpis.map(kpiHtml).join('')}</div>` : ''}`;
    const attentionCard = cardHtml({ id: 'attention', span: 1, icon: 'fa-bell', title: t('needs_attention', 'Needs attention'), count: attention.length ? String(attention.length) : '', ask: attention.length ? t('ask_attention', 'Go through what needs attention on this project and tell me what to do first. Offer to do the parts you can.') : '', body: `<div class="po3-attn">${attentionHtml(attention)}</div>` });
    const order = ['attention', ...cardOrder];
    const cards = [attentionCard, ...built.map((b) => b.card).filter(Boolean).map(cardHtml)];
    const byId = new Map(cards.map((html) => [html.match(/data-po3-card="([^"]+)"/)?.[1], html]));
    const gridHtml = order.filter((id) => byId.has(id)).map((id) => byId.get(id)).join('') + [...byId.keys()].filter((id) => !order.includes(id)).map((id) => byId.get(id)).join('');
    patch(top, 'top', topHtml);
    patch(grid, 'grid', gridHtml);
  }
  const kpiOrder = ['contract', 'balance', 'schedule', 'checklists', 'comms', 'photos'];
  const cardOrder = ['photos', 'schedule', 'money', 'scope', 'checklists', 'docs', 'comms'];

  // Patch a region only when what it shows changed; keyed by card and row so open things survive.
  function patch(target, key, html){
    if (state.drawn.get(key) === html) return;
    state.drawn.set(key, html);
    const patchChildren = window.PlatformUI?.patchChildren;
    const keep = (node) => node.matches?.('[data-po3-keep]');
    if (patchChildren) patchChildren(target, html, { key: (node) => node.getAttribute?.('data-po3-card') || node.getAttribute?.('data-po3-key') || null, keep });
    else target.innerHTML = html;
  }

  /* ---------- actions ---------- */

  function onClick(event){
    const target = event.target.closest?.('[data-po3-ask],[data-po3-act],[data-po3-tab],[data-po3-ask-send]');
    if (!target || !state.root?.contains(target)) return;
    if (target.hasAttribute('data-po3-ask-send')) { submitAsk(); return; }
    if (target.hasAttribute('data-po3-ask')) { event.preventDefault(); askAgent(target.getAttribute('data-po3-ask')); return; }
    if (target.hasAttribute('data-po3-act')) {
      const act = target.getAttribute('data-po3-act');
      if (act.startsWith('tab:')) { openTab(act.slice(4)); return; }
      const fn = actions[act];
      if (fn) { event.preventDefault(); Promise.resolve().then(() => fn(target.getAttribute('data-po3-arg') || '', target)).catch((error) => toast(t('action_failed', 'That did not work'), clean(error?.message), false)); }
      return;
    }
    const tab = target.getAttribute('data-po3-tab');
    if (tab) openTab(tab);
  }
  function submitAsk(){
    const input = state.root?.querySelector('[data-po3-ask-input]');
    const text = clean(input?.value);
    if (!text) { askAgent('', { send: false }); return; }
    input.value = '';
    askAgent(text);
  }
  function onKey(event){
    if (event.key === 'Enter' && event.target.matches?.('[data-po3-ask-input]') && !event.isComposing) { event.preventDefault(); submitAsk(); }
  }

  /* ---------- lifecycle ---------- */

  function panelHtml(){
    return `<div class="po3" data-project-overview-3 data-agent-open="false"><div class="po3-wrap"><div class="po3-top" data-po3-region="top"></div><div class="po3-grid" data-po3-region="grid"></div></div></div>`;
  }

  // Data other apps announce: re-read that area and patch. While the tab is not on screen nothing is read; it
  // catches up when it is shown again.
  const refreshEvents = [
    ['fm:work:updated', ['materials', 'checklists', 'project']],
    ['fm:projects:refresh', ['*']],
    ['fm:project-modal:hydrated', ['*']],
    ['fm:money:updated', ['money']],
    ['fm:documents:refresh', ['docs']],
    ['fm:calendar:refresh', ['project']],
    ['fm:project-schedule:changed', ['project']],
    ['fm:customer-calls:changed', ['comms']],
    ['fm:projects:optimistic-update', []],
    ['fm:project-photos-uploaded', []],
    ['fm:project-media-upload-resolved', []]
  ];
  function onScreen(){ return !!(state.root?.isConnected && state.root.getClientRects().length); }
  function refresh(kinds = null){
    if (!state.root?.isConnected) return;
    state.refreshed = true;
    if (!onScreen()) { state.stale = true; return; }
    loadAll(kinds);
    schedulePaint();
  }
  const onRefresh = (kinds) => () => refresh(kinds.includes('*') ? null : kinds);
  const listeners = refreshEvents.map(([name, kinds]) => [name, onRefresh(kinds)]);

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
      state.root = root;
      state.drawn.clear();
      root.addEventListener('click', onClick);
      root.addEventListener('keydown', onKey);
    }
    state.destroyed = false;
    const key = `${orgId()}:${projectId()}`;
    if (key !== state.projectKey) { state.projectKey = key; state.data = {}; state.loads = {}; state.refreshed = false; state.drawn.clear(); }
    if (!state.listening) {
      state.listening = true;
      listeners.forEach(([name, fn]) => window.addEventListener(name, fn));
      window.addEventListener('fm:project-agent:state', onAgentState);
    }
    if (!state.poll) {
      // A quiet re-read while the window is seen; nothing runs while it is hidden (PlatformAttention).
      const tick = () => { if (onScreen()) refresh(); };
      state.poll = window.PlatformAttention?.every ? window.PlatformAttention.every(60000, tick) : null;
    }
    watchAgent();
    state.stale = false;
    loadAll();
    paint();
    return api;
  }

  function activate(context = {}){
    if (context.panelRoot || context.roots?.main || context.projectWorkspace || context.host) return mount(context);
    state.stale = false;
    loadAll();
    schedulePaint();
    return api;
  }

  function destroy(){
    state.destroyed = true;
    if (paintFrame) cancelAnimationFrame(paintFrame);
    paintFrame = 0;
    state.poll?.stop?.();
    state.poll = null;
    state.agentObserver?.observer.disconnect();
    state.agentObserver = null;
    if (state.listening) { listeners.forEach(([name, fn]) => window.removeEventListener(name, fn)); window.removeEventListener('fm:project-agent:state', onAgentState); }
    state.listening = false;
    state.root?.removeEventListener('click', onClick);
    state.root?.removeEventListener('keydown', onKey);
    state.root = null;
    state.drawn.clear();
  }

  const api = { mount, activate, reset(){}, destroy, unmount: destroy, refresh: () => refresh(), askAgent };

  // The areas that read other apps (money, checklists, documents, conversations) are added by the files below.
  window.FirstMateOverview3 = { area, extraLoaders, load, state, helpers: { t, esc, clean, array, object, first, money, toDate, whenLabel, agoLabel, humanize, tone, pill, icon, row, empty, skeleton, callHost, project, orgId, projectId, hostFlag, flag, tabIds, openTab, askAgent, toast, actions, schedulePaint } };

  runtime.registerApp({
    id: 'project.overview_3',
    kind: 'project_modal_app',
    title: t('title', 'Overview 3'),
    label: t('label', 'Overview 3'),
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
