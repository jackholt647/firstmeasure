/* public/libraries/apps/project-overview-1/app.js
 * Overview 1 (GP-503, GP-505): one of three competing redesigns of the project window's Overview tab.
 *
 * A dense dashboard meant to sit beside the details tray (which already shows the contact, the address and the
 * measurements, so nothing here repeats them). From top to bottom:
 *   - a pulse strip: the next visit, money collected, scope value, checklist progress, photos and messages, each one
 *     tap from its tab;
 *   - an "Ask the agent" bar whose suggestions follow what the project needs, sent to the project's own agent tray;
 *   - Needs attention: what is late or waiting (an overdue payment, an unsigned document, an unanswered message,
 *     work not scheduled), each with the one action that settles it;
 *   - cards in flowing columns: Schedule, Money, Photos, Scope, Checklists, Messages and Documents, with their quick
 *     actions (new appointment or work, take a payment, invoice, camera, upload, tick a checklist item, text, email,
 *     new document). The actions open each app's own dialog or writer; nothing here writes data another way.
 *
 * Data comes from each app's existing browser API (no routes of its own). The original Overview (project-map/app.js)
 * and the report order's map (#rMap, Portal.modules.projectMap) are not touched. Background refreshes compare what
 * was drawn and patch only the cards that changed (docs/architecture/incremental-refresh.md); polling runs on
 * PlatformAttention.every, so an unseen window does nothing (frontend-performance.md). The grid reflows on the
 * panel's own width with a container query, so the agent tray docking beside it or a phone needs no script.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  const NS = 'project-overview-1';
  const POLL_MS = 90000;
  const T = (key, english, vars) => globalThis.PlatformLanguage?.text?.(NS, key, english, vars) ?? english;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clean = (value) => String(value ?? '').trim();
  const arr = (value) => Array.isArray(value) ? value : [];
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value)) ? value : {};
  const num = (value) => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
  const first = (...values) => { for (const value of values) { const text = clean(value); if (text) return text; } return ''; };

  // ------------------------------------------------------------------ styles
  const CSS = `
.po1{container-type:inline-size;container-name:po1;box-sizing:border-box;height:100%;overflow:auto;background:#fff;color:#101828;font-size:13px;line-height:1.35;-webkit-overflow-scrolling:touch;overscroll-behavior:contain}
.po1 *,.po1 *::before,.po1 *::after{box-sizing:border-box}
.po1 button{font:inherit;color:inherit}
.po1-inner{display:flex;flex-direction:column;gap:10px;padding:10px 12px 18px}
.po1-pulse{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:1px;border:1px solid #eaecf0;border-radius:10px;overflow:hidden;background:#eaecf0}
.po1-kpi{appearance:none;border:0;background:#fff;text-align:left;padding:8px 12px 9px;cursor:pointer;min-width:0;display:flex;flex-direction:column;gap:1px}
.po1-kpi:last-child{grid-column-end:-1}
.po1-kpi:hover{background:#f9fafb}
.po1-kpi-label{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po1-kpi-label i{font-size:11px;color:#98a2b3;width:12px;text-align:center;flex:0 0 auto}
.po1-kpi-value{font-size:15px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
.po1-kpi-sub{font-size:11.5px;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po1-kpi[data-tone=warn] .po1-kpi-value{color:#b54708}
.po1-kpi[data-tone=good] .po1-kpi-value{color:#067647}
.po1-kpi[data-tone=muted] .po1-kpi-value{color:#98a2b3;font-weight:500}
.po1-meter{height:4px;border-radius:2px;background:#eaecf0;overflow:hidden;margin-top:4px}
.po1-meter>span{display:block;height:100%;background:#12b76a;border-radius:2px}
.po1-ask{display:flex;flex-direction:column;gap:6px}
.po1-ask[hidden]{display:none}
.po1-ask-form{display:flex;align-items:center;gap:8px;border:1px solid #d6bbfb;border-radius:10px;padding:4px 4px 4px 10px;background:#fcfaff}
.po1-ask-form:focus-within{border-color:#9e77ed;box-shadow:0 0 0 3px #f4ebff}
.po1-ask-form>i{color:#7f56d9}
.po1-ask-form input{flex:1;min-width:0;border:0;outline:0;background:transparent;font:inherit;font-size:13px;padding:6px 0;color:#101828}
.po1-ask-send{appearance:none;border:0;border-radius:7px;background:#7f56d9;color:#fff !important;width:30px;height:30px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto}
.po1-ask-send:hover{background:#6941c6}
.po1-chips{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;touch-action:pan-x pan-y}
.po1-chips::-webkit-scrollbar{display:none}
.po1-chip{appearance:none;flex:0 0 auto;border:1px solid #e9d7fe;background:#fff;border-radius:999px;padding:3px 10px;font-size:12px;color:#53389e;cursor:pointer;white-space:nowrap}
.po1-chip:hover{background:#f9f5ff;border-color:#d6bbfb}
.po1-attn{border:1px solid #fedf89;background:#fffcf5;border-radius:10px;overflow:hidden}
.po1-attn[hidden]{display:none}
.po1-attn-head{font-size:11px;font-weight:650;color:#b54708;padding:7px 10px 3px;display:flex;align-items:center;gap:6px}
.po1-attn-row{display:flex;align-items:center;gap:8px;padding:5px 6px 5px 10px;min-width:0;border-top:1px solid #fef0c7}
.po1-attn-head+.po1-attn-row{border-top:0}
.po1-attn-row>i{color:#dc6803;width:14px;text-align:center;flex:0 0 auto}
.po1-attn-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.po1-attn-row select{max-width:180px;min-width:0;font:inherit;font-size:12px;border:1px solid #d0d5dd;border-radius:7px;padding:3px 6px;background:#fff}
.po1-cards{columns:3 260px;column-gap:10px}
.po1-card{break-inside:avoid;display:inline-block;width:100%;margin:0 0 10px;border:1px solid #eaecf0;border-radius:10px;background:#fff;vertical-align:top}
.po1-card-head{display:flex;align-items:center;gap:6px;padding:7px 8px 5px 10px;min-height:36px}
.po1-card-title{appearance:none;border:0;background:none;padding:0;display:flex;align-items:center;gap:7px;font-weight:650;font-size:13px;cursor:pointer;min-width:0;white-space:nowrap}
.po1-card-title i{color:#667085;width:14px;text-align:center}
.po1-card-title:hover span{text-decoration:underline}
.po1-card-meta{color:#667085;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.po1-card-tools{margin-left:auto;display:flex;align-items:center;gap:2px;flex:0 0 auto}
.po1-card-body{padding:0 10px 10px;min-width:0}
.po1-card-foot{display:flex;flex-wrap:wrap;gap:6px;padding:0 10px 10px}
.po1-act{appearance:none;border:1px solid #d0d5dd;background:#fff;border-radius:7px;padding:4px 9px;font-size:12px;font-weight:600;color:#344054;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:5px;flex:0 0 auto}
.po1-act:hover{background:#f9fafb;border-color:#98a2b3}
.po1-act:disabled{opacity:.5;cursor:default}
.po1-act i{font-size:11px;color:#667085}
.po1-act.primary{background:#101828;border-color:#101828;color:#fff}
.po1-act.primary i{color:#fff}
.po1-act.primary:hover{background:#344054}
.po1-icon{appearance:none;border:0;background:none;width:26px;height:26px;border-radius:6px;color:#98a2b3;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto}
.po1-icon:hover{background:#f2f4f7;color:#344054}
.po1-icon.agent:hover{background:#f9f5ff;color:#7f56d9}
.po1-empty{color:#98a2b3;font-size:12px;padding:2px 0 4px}
.po1-row{display:flex;align-items:center;gap:8px;padding:5px 0;min-width:0;border-top:1px solid #f2f4f7}
.po1-row:first-child{border-top:0}
button.po1-row{appearance:none;border:0;border-top:1px solid #f2f4f7;background:none;text-align:left;cursor:pointer;width:100%}
button.po1-row:first-child{border-top:0}
button.po1-row:hover .po1-row-title{text-decoration:underline}
.po1-row-ico{flex:0 0 22px;height:22px;border-radius:6px;background:#f2f4f7;color:#667085;display:inline-flex;align-items:center;justify-content:center;font-size:11px}
.po1-row-ico.in{background:#ecfdf3;color:#067647}
.po1-row-main{flex:1;min-width:0;display:flex;flex-direction:column}
.po1-row-title{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po1-row-sub{color:#667085;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po1-row-end{flex:0 0 auto;color:#344054;font-variant-numeric:tabular-nums;font-size:12px;display:flex;align-items:center;gap:6px}
.po1-date{flex:0 0 36px;text-align:center;border:1px solid #eaecf0;border-radius:6px;padding:2px 0;line-height:1.1}
.po1-date b{display:block;font-size:14px}
.po1-date small{display:block;font-size:9.5px;color:#667085;text-transform:uppercase;letter-spacing:.02em}
.po1-date.past{opacity:.55}
.po1-pill{display:inline-block;border-radius:999px;padding:1px 7px;font-size:11px;font-weight:600;background:#f2f4f7;color:#344054;white-space:nowrap}
.po1-pill[data-tone=good]{background:#ecfdf3;color:#067647}
.po1-pill[data-tone=warn]{background:#fffaeb;color:#b54708}
.po1-pill[data-tone=bad]{background:#fef3f2;color:#b42318}
.po1-pill[data-tone=info]{background:#eff8ff;color:#175cd3}
.po1-photos{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px}
.po1-photo{appearance:none;border:0;padding:0;border-radius:6px;overflow:hidden;aspect-ratio:1;background:#f2f4f7;cursor:pointer;position:relative;display:block;width:100%}
.po1-photo img{width:100%;height:100%;object-fit:cover;display:block}
.po1-photo>i{position:absolute;right:4px;bottom:4px;color:#fff;font-size:11px;text-shadow:0 1px 2px rgba(0,0,0,.6)}
.po1-photo[data-more]::after{content:attr(data-more);position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(16,24,40,.55);color:#fff;font-weight:650;font-size:14px}
.po1-photo.add{display:flex;align-items:center;justify-content:center;flex-direction:column;gap:3px;border:1px dashed #d0d5dd;background:#fcfcfd;color:#667085;font-size:11px}
.po1-photo.add i{position:static;color:#667085;text-shadow:none;font-size:15px}
.po1-money{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-bottom:6px}
.po1-money div{min-width:0}
.po1-money small{display:block;color:#667085;font-size:11px}
.po1-money b{display:block;font-size:15px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po1-money b.warn{color:#b54708}
.po1-bar{display:flex;height:6px;border-radius:3px;overflow:hidden;background:#eaecf0;margin-bottom:4px}
.po1-bar>span{display:block;height:100%;background:#12b76a}
.po1-check{display:flex;align-items:center;gap:8px;padding:4px 0;min-width:0;cursor:pointer}
.po1-check input{margin:0;width:15px;height:15px;accent-color:#12b76a;flex:0 0 auto;cursor:pointer}
.po1-check span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po1-check[data-done] span{color:#98a2b3;text-decoration:line-through}
.po1-group{font-size:11.5px;font-weight:650;color:#475467;padding:6px 0 2px;display:flex;align-items:center;gap:8px;min-width:0}
.po1-group:first-child{padding-top:0}
.po1-group>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.po1-group .po1-meter{flex:1;margin:0;min-width:40px}
.po1-group em{font-style:normal;color:#667085;font-weight:500;flex:0 0 auto;font-variant-numeric:tabular-nums}
.po1-skel{height:12px;border-radius:4px;background:#f2f4f7;margin:7px 0}
.po1-skel.short{width:60%}
.po1[data-po1-busy] .po1-skel{animation:po1-pulse 1.2s ease-in-out infinite}
@keyframes po1-pulse{50%{opacity:.45}}
@container po1 (max-width:720px){.po1-pulse{grid-template-columns:repeat(3,minmax(0,1fr))}}
@container po1 (max-width:540px){
  .po1-inner{padding:8px 8px 18px;gap:8px}
  .po1-cards{columns:1}
}
@container po1 (max-width:400px){
  .po1-pulse{grid-template-columns:repeat(2,minmax(0,1fr))}
  .po1-kpi-sub{display:none}
}
@media (prefers-reduced-motion:reduce){.po1[data-po1-busy] .po1-skel{animation:none}}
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
    data: {},          // source -> { value, error, loaded }
    loading: new Set(),
    drawn: {},         // region -> last html applied
    photoSrc: new Map(),// photo id -> the src first drawn (signed URLs change per read; a kept photo keeps its image)
    poll: null,
    bound: null,
    timers: {},
    leadScopes: null,
    pendingChecks: new Set()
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
    scope: () => (hasApp('materials') && hostFlag('materialsEnabled')) || arr(obj(project().work_projection).instances).length > 0,
    checklists: () => hasApp('checklists') && !!window.CrewAPI?.projects?.checklists,
    comms: () => hasApp('comms') && !!window.CommsAPI?.overview,
    docs: () => hasApp('docs') && !!window.DocumentsAPI?.documents?.listForProject
  };
  function shown(section){ try { return !!SECTIONS[section]?.(); } catch (_) { return false; } }
  function agentAvailable(){
    try { return !!(window.PlatformAssistant?.mountProject || window.parent?.PlatformAssistant?.mountProject); } catch (_) { return false; }
  }

  // ------------------------------------------------------------------ formatting
  function currency(){ return clean(obj(obj(src('money')).summary).expense_summary?.currency) || 'USD'; }
  function money(cents, options = {}){
    const value = num(cents) / 100;
    try {
      return new Intl.NumberFormat(undefined, { style:'currency', currency:currency(), maximumFractionDigits: options.exact ? 2 : 0, minimumFractionDigits: options.exact ? 2 : 0 }).format(value);
    } catch (_) { return `$${Math.round(value).toLocaleString()}`; }
  }
  function dateOf(value){ const d = value instanceof Date ? value : new Date(value || ''); return Number.isFinite(d.getTime()) ? d : null; }
  function dayStart(d = new Date()){ const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
  function shortDate(value){ const d = dateOf(value); return d ? d.toLocaleDateString(undefined, { month:'short', day:'numeric' }) : ''; }
  function timeText(value){ const d = dateOf(value); return d ? d.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' }) : ''; }
  function whenText(value){
    const d = dateOf(value);
    if (!d) return '';
    const days = Math.round((dayStart(d) - dayStart()) / 86400000);
    if (days === 0) return T('when_today', 'Today');
    if (days === 1) return T('when_tomorrow', 'Tomorrow');
    if (days === -1) return T('when_yesterday', 'Yesterday');
    if (days > 1 && days < 7) return d.toLocaleDateString(undefined, { weekday:'short' });
    return shortDate(d);
  }
  function humanize(value){ return clean(value).replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()); }

  // ------------------------------------------------------------------ data
  function src(name){ return state.data[name]?.value; }
  function loaded(name){ return !!state.data[name]?.loaded; }

  const LOADERS = {
    materials: () => window.MaterialsAPI?.projects?.list ? window.MaterialsAPI.projects.list(orgId(), projectId()) : null,
    money: () => window.PaymentsAPI.projects.summary(orgId(), projectId()),
    checklists: () => window.CrewAPI.projects.checklists(orgId(), projectId()),
    comms: () => window.CommsAPI.overview(orgId(), projectId()),
    docs: () => window.DocumentsAPI.documents.listForProject(orgId(), projectId())
  };
  const LOADER_SECTION = { materials:'scope', money:'money', checklists:'checklists', comms:'comms', docs:'docs' };

  // A background read never shows a loading state and keeps what is drawn when it fails.
  async function load(name){
    const pid = projectId();
    if (!pid || !orgId() || state.loading.has(name) || !shown(LOADER_SECTION[name])) return;
    if (name === 'materials' && !(hasApp('materials') && hostFlag('materialsEnabled'))) return;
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
  function loadAll(){ Object.keys(LOADERS).forEach((name) => { load(name).catch(() => null); }); }
  function refreshSoon(names, delay = 400){
    for (const name of names) {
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
  function events(){
    return arr(project().events).filter((event) => {
      const status = clean(event?.status).toLowerCase();
      return event && !['cancelled', 'canceled', 'unscheduled', 'deleted'].includes(status) && dateOf(event.start_at || event.start);
    }).sort((a, b) => dateOf(a.start_at || a.start) - dateOf(b.start_at || b.start));
  }
  function upcoming(){ const today = dayStart(); return events().filter((event) => (dateOf(event.end_at) || dateOf(event.start_at || event.start)) >= today); }
  function eventType(event){ return clean(event.event_type_id || event.type_id || event.event_type_default_id).toLowerCase(); }
  function isWork(event){ const type = eventType(event); return /work|production|install|crew|job/.test(type); }
  function eventWho(event){
    const users = arr(event.assigned_users).map((user) => first(user?.name, user?.email)).filter(Boolean);
    if (users.length) return users.join(', ');
    const refs = arr(event.resource_refs).filter((ref) => ref && ref.role !== 'operator' && ['organization_user','resource_group','organization_connection'].includes(ref.kind)).map((ref) => first(ref.name)).filter(Boolean);
    return refs.length ? refs.join(', ') : first(event.assigned_user_name);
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
  function photoThumb(photo){
    const key = photoKey(photo);
    if (state.photoSrc.has(key)) return state.photoSrc.get(key);
    let url = first(photo.thumb, photo.thumbnail_url, photo.src);
    if (!url && photo.media_id && window.PlatformAPI?.media?.thumbnailUrl) url = window.PlatformAPI.media.thumbnailUrl(orgId(), photo.media_id, 240);
    if (url && !/^blob:/.test(url)) state.photoSrc.set(key, url);
    return url;
  }
  function isVideo(photo){ return /video/.test(clean(photo.media_type || photo.mime_type || photo.kind)); }

  function moneySummary(){
    const summary = obj(obj(src('money')).summary);
    const revenue = num(summary.projected_revenue_cents ?? summary.project_total_cents);
    const collected = num(summary.total_collected_cents);
    const remaining = Math.max(0, num(summary.total_remaining_cents ?? (revenue - collected)));
    const obligations = arr(summary.obligations).map((item) => {
      const amount = num(item.amount_cents ?? item.total_cents);
      const paid = num(item.paid_cents ?? item.collected_cents);
      const left = num(item.remaining_cents ?? item.balance_due_cents ?? item.balance_cents ?? Math.max(0, amount - paid));
      const due = dateOf(item.due_at || item.due_date || item.due_on);
      return { id: first(item.id), title: first(item.title, item.label, item.name, item.description, T('payment', 'Payment')), amount, left, due, status: clean(item.status).toLowerCase() };
    }).filter((item) => item.left > 0 && !['paid','void','canceled','cancelled'].includes(item.status));
    const today = dayStart();
    const overdue = obligations.filter((item) => item.due && item.due < today);
    const next = obligations.filter((item) => !item.due || item.due >= today).sort((a, b) => (a.due || Infinity) - (b.due || Infinity))[0] || null;
    const payments = arr(summary.payments).slice().sort((a, b) => (dateOf(b.received_at || b.paid_at || b.created_at) || 0) - (dateOf(a.received_at || a.paid_at || a.created_at) || 0));
    return { revenue, collected, remaining, overdue, next, payments, costs: num(summary.actual_expenses_cents ?? summary.expenses_to_date_cents), costForecast: num(summary.forecast_expenses_cents ?? summary.projected_expenses_cents) };
  }

  function listTotal(list){
    return arr(list.current_items || list.items).reduce((sum, item) => sum + (item.projected_total == null ? num(item.quantity) * num(item.projected_unit_price) : num(item.projected_total)), 0);
  }
  function materialLists(){ return arr(obj(src('materials')).material_lists).filter((list) => list && !list.archived && clean(list.status).toLowerCase() !== 'archived'); }
  function scopes(){
    const projection = obj(project().work_projection);
    return arr(projection.instances).filter((instance) => !['canceled','cancelled'].includes(clean(instance.status).toLowerCase()));
  }

  const CHECKABLE = new Set(['', 'todo', 'task', 'checkbox', 'check']);
  function checklists(){ return arr(obj(src('checklists')).checklists).filter((list) => arr(list.items).length); }
  function checkPermissions(){ return obj(obj(src('checklists')).permissions); }
  function checkCounts(){
    let done = 0, total = 0;
    for (const list of checklists()) for (const item of arr(list.items)) { total += 1; if (item.completed) done += 1; }
    return { done, total };
  }

  function docs(){
    const value = src('docs');
    const list = arr(value?.documents || value?.items || value);
    return list.filter((doc) => doc && !doc.deleted_at && clean(doc.status).toLowerCase() !== 'archived')
      .sort((a, b) => (dateOf(b.updated_at || b.created_at) || 0) - (dateOf(a.updated_at || a.created_at) || 0));
  }
  const DOC_TONES = { draft:'', issued:'info', sent:'info', open:'info', viewed:'warn', in_progress:'warn', partially_paid:'warn', needs_review:'warn', signed:'good', paid:'good', completed:'good', accepted:'good', declined:'bad', expired:'bad', void:'bad', overdue:'bad' };
  function docStatus(doc){ return clean(window.FMDocModel?.documentProgress?.(doc) || obj(doc.summary).status || doc.status).toLowerCase(); }
  function docWaiting(doc){ return ['sent','viewed','issued','open','in_progress'].includes(docStatus(doc)); }

  function comms(){ return obj(obj(src('comms')).overview); }
  function recentMessages(){ return arr(comms().recent); }
  function lastInbound(){
    const recent = recentMessages().slice().sort((a, b) => (dateOf(b.created_at) || 0) - (dateOf(a.created_at) || 0));
    return recent[0]?.direction === 'inbound' ? recent[0] : null;
  }
  const CHANNEL_ICONS = { email:'fa-envelope', sms:'fa-comment-sms', webchat:'fa-message', call:'fa-phone', chat:'fa-message' };

  // ------------------------------------------------------------------ agent
  // The project agent lives in the window's Agent tray. Nothing hands its conversation out, so a suggestion opens the
  // tray (the tray's own select event) and sends through the tray's composer, exactly as typing there would.
  function agentComposer(){
    return [...document.querySelectorAll('.fma-drawer textarea[data-fma="input"]')].find((el) => el.getClientRects().length) || null;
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
    if (!input) { toast(T('agent_unavailable', 'The agent could not be opened'), '', false); return; }
    input.value = prompt;
    input.dispatchEvent(new Event('input', { bubbles:true }));
    const send = input.closest('.fma-drawer')?.querySelector('[data-fma="send"]');
    if (send && !send.disabled) send.click();
    else input.focus();
  }
  function agentButton(prompt, label){
    return `<button type="button" class="po1-icon agent" data-po1-ask="${esc(prompt)}" aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}"><i class="fas fa-wand-magic-sparkles"></i></button>`;
  }
  function suggestions(){
    const out = [{ text: T('ask_status', 'Where does this job stand?'), prompt: T('ask_status_prompt', 'Give me a short status of this project: where it stands, what happened last, and what should happen next.') }];
    const m = moneySummary();
    if (shown('comms') && lastInbound()) out.push({ text: T('ask_reply', 'Draft a reply'), prompt: T('ask_reply_prompt', 'Read the latest message from the customer on this project and draft a reply for me to review.') });
    if (shown('money') && m.overdue.length) out.push({ text: T('ask_remind', 'Payment reminder'), prompt: T('ask_remind_prompt', 'A payment on this project is overdue. Draft a friendly payment reminder to the customer for me to review.') });
    if (shown('schedule') && !upcoming().length) out.push({ text: T('ask_schedule', 'Help me schedule'), prompt: T('ask_schedule_prompt', 'Nothing is scheduled on this project. What should be scheduled next, and when is the team free?') });
    out.push({ text: T('ask_next', "What's left to finish?"), prompt: T('ask_next_prompt', 'What is still left to do before this project can be closed out? List it in order.') });
    out.push({ text: T('ask_update', 'Customer update'), prompt: T('ask_update_prompt', 'Draft a short progress update text for the customer on this project for me to review.') });
    if (shown('photos') && photos().length) out.push({ text: T('ask_photos', 'What do the photos show?'), prompt: T('ask_photos_prompt', "Look at this project's latest photos and tell me what they show and anything that needs attention.") });
    return out;
  }

  // ------------------------------------------------------------------ html: pulse
  function kpi({ key, tab, icon, label, value, sub = '', tone = '', meter = null }){
    return `<button type="button" class="po1-kpi" data-po1-kpi="${key}" data-po1-tab="${esc(tab)}"${tone ? ` data-tone="${tone}"` : ''} aria-label="${esc(`${label}: ${value}${sub ? `, ${sub}` : ''}`)}">
      <span class="po1-kpi-label"><i class="fas ${icon}" aria-hidden="true"></i>${esc(label)}</span>
      <span class="po1-kpi-value">${esc(value)}</span>
      ${sub ? `<span class="po1-kpi-sub">${esc(sub)}</span>` : ''}
      ${meter == null ? '' : `<span class="po1-meter" aria-hidden="true"><span style="width:${Math.max(0, Math.min(100, Math.round(meter)))}%"></span></span>`}
    </button>`;
  }
  function pulseHtml(){
    const tiles = [];
    if (shown('schedule')) {
      const next = upcoming()[0];
      tiles.push(next
        ? kpi({ key:'next', tab:'schedule', icon:'fa-calendar-day', label:T('kpi_next', 'Next up'), value:`${whenText(next.start_at || next.start)}${next.all_day ? '' : ` ${timeText(next.start_at || next.start)}`}`, sub:first(next.title, next.mapped_type?.label, T('event', 'Event')) })
        : kpi({ key:'next', tab:'schedule', icon:'fa-calendar-day', label:T('kpi_next', 'Next up'), value:T('kpi_nothing', 'Nothing scheduled'), tone:'muted' }));
    }
    if (shown('money')) {
      const m = moneySummary();
      if (!loaded('money')) tiles.push(kpi({ key:'money', tab:'money', icon:'fa-dollar-sign', label:T('kpi_collected', 'Collected'), value:'…', tone:'muted' }));
      else if (m.revenue > 0) tiles.push(kpi({ key:'money', tab:'money', icon:'fa-dollar-sign', label:T('kpi_collected', 'Collected'), value:money(m.collected), sub:T('kpi_of', `of ${money(m.revenue)}`, { total: money(m.revenue) }), tone: m.overdue.length ? 'warn' : (m.remaining <= 0 ? 'good' : ''), meter: m.collected / m.revenue * 100 }));
      else tiles.push(kpi({ key:'money', tab:'money', icon:'fa-dollar-sign', label:T('kpi_collected', 'Collected'), value:money(m.collected), sub:T('kpi_no_revenue', 'No revenue yet'), tone: m.collected ? '' : 'muted' }));
    }
    if (shown('scope')) {
      const lists = materialLists();
      const total = lists.reduce((sum, list) => sum + listTotal(list), 0);
      const scope = scopes()[0];
      tiles.push(kpi({ key:'scope', tab:'materials', icon:'fa-clipboard-list', label:T('kpi_scope', 'Scope'), value: total > 0 ? money(total * 100) : (scope ? first(scope.stage_title, scope.title) : T('kpi_none', 'None yet')), sub: lists.length ? (lists.length === 1 ? T('kpi_lists_one', '1 list') : T('kpi_lists', `${lists.length} lists`, { count: lists.length })) : (scope ? first(scope.title) : ''), tone: total > 0 || scope ? '' : 'muted' }));
    }
    if (shown('checklists')) {
      const { done, total } = checkCounts();
      tiles.push(kpi({ key:'checklists', tab:'checklists', icon:'fa-list-check', label:T('kpi_checklists', 'Checklists'), value: total ? `${done}/${total}` : (loaded('checklists') ? T('kpi_none', 'None yet') : '…'), tone: total ? (done === total ? 'good' : '') : 'muted', meter: total ? done / total * 100 : null }));
    }
    if (shown('photos')) {
      const list = photos();
      const latest = list.map((photo) => dateOf(photo.created_at || photo.uploaded_at || photo.taken_at)).filter(Boolean).sort((a, b) => b - a)[0];
      tiles.push(kpi({ key:'photos', tab:'photos', icon:'fa-images', label:T('kpi_photos', 'Photos'), value: String(list.length), sub: latest ? T('kpi_latest', `Latest ${whenText(latest)}`, { when: whenText(latest) }) : '', tone: list.length ? '' : 'muted' }));
    }
    if (shown('comms')) {
      const overview = comms();
      const total = num(overview.total_messages) || recentMessages().length;
      const inbound = lastInbound();
      tiles.push(kpi({ key:'comms', tab:'comms', icon:'fa-comments', label:T('kpi_messages', 'Messages'), value: loaded('comms') ? String(total) : '…', sub: inbound ? T('kpi_awaiting', 'Customer waiting') : (recentMessages()[0] ? T('kpi_last', `Last ${whenText(recentMessages()[0].created_at)}`, { when: whenText(recentMessages()[0].created_at) }) : ''), tone: inbound ? 'warn' : (total ? '' : 'muted') }));
    }
    return tiles.join('');
  }

  // ------------------------------------------------------------------ html: attention
  function attentionItems(){
    const items = [];
    const p = project();
    if (p?.lifecycle?.new_lead === true) items.push({ key:'lead', icon:'fa-user-plus', text:T('attn_lead', 'New lead: no scope yet. Start the one it needs.'), lead:true });
    if (shown('money') && loaded('money')) {
      const m = moneySummary();
      if (m.overdue.length) {
        const owed = m.overdue.reduce((sum, item) => sum + item.left, 0);
        items.push({ key:'overdue', icon:'fa-triangle-exclamation', text:T('attn_overdue', `${money(owed)} overdue since ${shortDate(m.overdue[0].due)}`, { amount: money(owed), date: shortDate(m.overdue[0].due) }), action:{ label:T('act_take_payment', 'Take payment'), do:'money:take_payment' }, ask:T('ask_remind_prompt', 'A payment on this project is overdue. Draft a friendly payment reminder to the customer for me to review.') });
      }
    }
    if (shown('comms') && loaded('comms')) {
      const inbound = lastInbound();
      if (inbound) items.push({ key:'reply', icon:'fa-reply', text:T('attn_reply', `${first(obj(inbound.sender).name, T('customer', 'Customer'))} is waiting for a reply (${whenText(inbound.created_at)})`, { who: first(obj(inbound.sender).name, T('customer', 'Customer')), when: whenText(inbound.created_at) }), action:{ label:T('act_reply', 'Reply'), do:`comms:${inbound.channel === 'call' ? 'calls' : inbound.channel === 'webchat' ? 'chat' : clean(inbound.channel) || 'overview'}` }, ask:T('ask_reply_prompt', 'Read the latest message from the customer on this project and draft a reply for me to review.') });
      const drafts = arr(comms().pending_ai_drafts).length;
      if (drafts) items.push({ key:'drafts', icon:'fa-wand-magic-sparkles', text: drafts === 1 ? T('attn_draft_one', '1 AI drafted reply waiting for review') : T('attn_drafts', `${drafts} AI drafted replies waiting for review`, { count: drafts }), action:{ label:T('act_review', 'Review'), do:'tab:comms' } });
    }
    if (shown('docs') && loaded('docs')) {
      const waiting = docs().filter(docWaiting);
      if (waiting.length) items.push({ key:'docs', icon:'fa-file-signature', text: waiting.length === 1 ? T('attn_doc', `${first(waiting[0].title, waiting[0].name, T('document', 'Document'))} is ${humanize(docStatus(waiting[0])).toLowerCase()}, not signed yet`, { title: first(waiting[0].title, waiting[0].name), status: humanize(docStatus(waiting[0])).toLowerCase() }) : T('attn_docs', `${waiting.length} documents sent and not signed yet`, { count: waiting.length }), action:{ label:T('act_open', 'Open'), do:'tab:docs' } });
    }
    if (shown('schedule')) {
      const sold = !!(p?.lifecycle?.sold_at) || scopes().some((scope) => !scope.sales);
      if (sold && !upcoming().some(isWork) && !events().some(isWork)) items.push({ key:'work', icon:'fa-helmet-safety', text:T('attn_work', 'No work is scheduled yet'), action:{ label:T('act_schedule_work', 'Schedule work'), do:'schedule:project_work' }, ask:T('ask_schedule_prompt', 'Nothing is scheduled on this project. What should be scheduled next, and when is the team free?') });
    }
    return items;
  }
  function attentionHtml(items){
    if (!items.length) return '';
    return `<div class="po1-attn-head"><i class="fas fa-bell" aria-hidden="true"></i>${esc(T('attn_title', 'Needs attention'))}</div>` + items.map((item) => `
      <div class="po1-attn-row" data-po1-attn="${esc(item.key)}">
        <i class="fas ${item.icon}" aria-hidden="true"></i>
        <span class="po1-attn-text">${esc(item.text)}</span>
        ${item.lead ? leadControlsHtml() : ''}
        ${item.ask ? agentButton(item.ask, T('ask_agent_this', 'Ask the agent to handle this')) : ''}
        ${item.action ? `<button type="button" class="po1-act" data-po1-do="${esc(item.action.do)}">${esc(item.action.label)}</button>` : ''}
      </div>`).join('');
  }
  function leadControlsHtml(){
    const templates = state.leadScopes?.templates;
    const options = !templates ? `<option value="">${esc(T('lead_loading', 'Loading scopes…'))}</option>`
      : templates.length ? templates.map((template) => `<option value="${esc(template.id)}">${esc(template.name || template.id)}</option>`).join('')
        : `<option value="">${esc(T('lead_none', 'No scopes are turned on'))}</option>`;
    return `<select data-po1-lead-scope aria-label="${esc(T('lead_scope', 'Scope to start'))}">${options}</select>
      <button type="button" class="po1-act primary" data-po1-do="lead:start"${templates?.length ? '' : ' disabled'}>${esc(T('lead_start', 'Start scope'))}</button>
      <button type="button" class="po1-act" data-po1-do="lead:lost">${esc(T('lead_lost', 'Not a lead'))}</button>`;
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

  // ------------------------------------------------------------------ html: cards
  function card({ key, tab, icon, title, meta = '', tools = '', body = '', foot = '', label = title }){
    return `<section class="po1-card" data-po1-card="${key}" aria-label="${esc(label)}">
      <header class="po1-card-head">
        <button type="button" class="po1-card-title" data-po1-tab="${esc(tab)}" aria-label="${esc(T('open_tab', `Open ${title}`, { title }))}"><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(title)}</span></button>
        ${meta ? `<span class="po1-card-meta">${esc(meta)}</span>` : ''}
        <span class="po1-card-tools">${tools}</span>
      </header>
      <div class="po1-card-body">${body}</div>
      ${foot ? `<div class="po1-card-foot">${foot}</div>` : ''}
    </section>`;
  }
  const skeleton = () => '<div class="po1-skel"></div><div class="po1-skel short"></div>';
  const failed = (name) => state.data[name]?.error && state.data[name]?.error !== 'denied' ? `<div class="po1-empty">${esc(T('load_failed', 'This could not be loaded right now.'))}</div>` : '';
  const act = (doKey, icon, label, primary = false) => `<button type="button" class="po1-act${primary ? ' primary' : ''}" data-po1-do="${esc(doKey)}"><i class="fas ${icon}" aria-hidden="true"></i>${esc(label)}</button>`;

  function scheduleCard(){
    const list = upcoming();
    const past = events().filter((event) => !list.includes(event));
    const rows = [...list.slice(0, 4), ...(list.length ? [] : past.slice(-2).reverse())];
    const now = dayStart();
    const body = rows.length ? rows.map((event) => {
      const start = dateOf(event.start_at || event.start);
      const end = dateOf(event.end_at);
      const span = end && event.all_day && Math.round((dayStart(end) - dayStart(start)) / 86400000) > 1 ? ` – ${shortDate(new Date(end.getTime() - 1))}` : '';
      const who = eventWho(event);
      const sub = [event.all_day ? T('all_day', 'All day') + span : `${timeText(start)}${end ? ` – ${timeText(end)}` : ''}`, first(event.mapped_type?.label), who].filter(Boolean).join(' · ');
      return `<button type="button" class="po1-row" data-po1-event="${esc(event.id)}" aria-label="${esc(T('edit_event', `Edit ${first(event.title, T('event', 'Event'))}`, { title: first(event.title) }))}">
        <span class="po1-date${(end || start) < now ? ' past' : ''}"><small>${esc(start.toLocaleDateString(undefined, { month:'short' }))}</small><b>${start.getDate()}</b></span>
        <span class="po1-row-main"><span class="po1-row-title">${esc(first(event.title, event.mapped_type?.label, T('event', 'Event')))}</span><span class="po1-row-sub">${esc(sub)}</span></span>
        ${who ? '' : `<span class="po1-row-end"><span class="po1-pill">${esc(T('unassigned', 'Unassigned'))}</span></span>`}
      </button>`;
    }).join('') : `<div class="po1-empty">${esc(T('schedule_empty', 'Nothing on the schedule yet.'))}</div>`;
    return card({
      key:'schedule', tab:'schedule', icon:'fa-calendar-days', title:T('card_schedule', 'Schedule'),
      meta: list.length > 4 ? T('more_upcoming', `${list.length - 4} more coming up`, { count: list.length - 4 }) : (!list.length && past.length ? T('schedule_past', 'Earlier') : ''),
      tools: agentButton(T('ask_schedule_card', "What's coming up on this project's schedule, and is anything missing or unassigned?"), T('ask_agent_schedule', 'Ask the agent about the schedule')),
      body,
      foot: act('schedule:sales_appointment', 'fa-handshake', T('act_appointment', 'Appointment')) + act('schedule:project_work', 'fa-helmet-safety', T('act_work', 'Work'))
    });
  }

  function moneyCard(){
    if (!loaded('money')) return card({ key:'money', tab:'money', icon:'fa-dollar-sign', title:T('card_money', 'Money'), body:skeleton() });
    const m = moneySummary();
    const share = m.revenue > 0 ? Math.max(0, Math.min(100, m.collected / m.revenue * 100)) : 0;
    const nextRow = m.overdue[0] || m.next;
    const lastPayment = m.payments[0];
    const rows = [];
    if (nextRow) rows.push(`<div class="po1-row"><span class="po1-row-main"><span class="po1-row-title">${esc(nextRow.title)}</span><span class="po1-row-sub">${esc(nextRow.due ? T('due_on', `Due ${shortDate(nextRow.due)}`, { date: shortDate(nextRow.due) }) : T('no_due', 'No due date'))}</span></span><span class="po1-row-end">${esc(money(nextRow.left))}${m.overdue.includes(nextRow) ? `<span class="po1-pill" data-tone="bad">${esc(T('overdue', 'Overdue'))}</span>` : ''}</span></div>`);
    if (lastPayment) rows.push(`<div class="po1-row"><span class="po1-row-main"><span class="po1-row-title">${esc(T('last_payment', 'Last payment'))}</span><span class="po1-row-sub">${esc([shortDate(lastPayment.received_at || lastPayment.paid_at || lastPayment.created_at), humanize(lastPayment.method || lastPayment.payment_method)].filter(Boolean).join(' · '))}</span></span><span class="po1-row-end">${esc(money(lastPayment.amount_cents ?? lastPayment.total_cents))}</span></div>`);
    const body = `${failed('money')}
      <div class="po1-money">
        <div><small>${esc(T('revenue', 'Revenue'))}</small><b>${esc(money(m.revenue))}</b></div>
        <div><small>${esc(T('collected', 'Collected'))}</small><b>${esc(money(m.collected))}</b></div>
        <div><small>${esc(T('remaining', 'Remaining'))}</small><b class="${m.overdue.length ? 'warn' : ''}">${esc(money(m.remaining))}</b></div>
      </div>
      <div class="po1-bar" role="img" aria-label="${esc(T('collected_share', `${Math.round(share)}% collected`, { percent: Math.round(share) }))}"><span style="width:${share.toFixed(1)}%"></span></div>
      ${m.costForecast || m.costs ? `<div class="po1-row-sub">${esc(T('costs_line', `Costs ${money(m.costs)} of ${money(m.costForecast)} forecast`, { spent: money(m.costs), forecast: money(m.costForecast) }))}</div>` : ''}
      ${rows.length ? `<div style="margin-top:4px">${rows.join('')}</div>` : ''}`;
    return card({
      key:'money', tab:'money', icon:'fa-dollar-sign', title:T('card_money', 'Money'),
      tools: agentButton(T('ask_money_card', "Explain this project's money: what has been paid, what is still owed and when, and whether the margin looks right."), T('ask_agent_money', 'Ask the agent about the money')),
      body,
      foot: act('money:take_payment', 'fa-credit-card', T('act_take_payment', 'Take payment')) + act('money:new_invoice', 'fa-file-invoice-dollar', T('act_invoice', 'Invoice'))
    });
  }

  function photosCard(){
    const list = photos();
    const shownCount = 7;
    const tiles = list.slice(0, shownCount).map((photo, index) => {
      const url = photoThumb(photo);
      const more = index === shownCount - 1 && list.length > shownCount ? ` data-more="+${list.length - shownCount + 1}"` : '';
      return `<button type="button" class="po1-photo" data-po1-photo="${esc(photoKey(photo))}"${more} aria-label="${esc(first(photo.label, photo.alt, T('photo', 'Photo')))}">${url ? `<img src="${esc(url)}" alt="" loading="lazy" decoding="async">` : ''}${isVideo(photo) ? '<i class="fas fa-play" aria-hidden="true"></i>' : ''}</button>`;
    }).join('');
    const add = `<button type="button" class="po1-photo add" data-po1-do="photos:camera" aria-label="${esc(T('act_camera', 'Take photos'))}"><i class="fas fa-camera" aria-hidden="true"></i>${esc(T('act_camera_short', 'Camera'))}</button>`;
    return card({
      key:'photos', tab:'photos', icon:'fa-images', title:T('card_photos', 'Photos'),
      meta: list.length ? String(list.length) : '',
      tools: (list.length ? agentButton(T('ask_photos_prompt', "Look at this project's latest photos and tell me what they show and anything that needs attention."), T('ask_agent_photos', 'Ask the agent about the photos')) : '')
        + `<button type="button" class="po1-icon" data-po1-do="photos:upload" aria-label="${esc(T('act_upload', 'Upload photos'))}" data-fm-tooltip="${esc(T('act_upload', 'Upload photos'))}"><i class="fas fa-arrow-up-from-bracket"></i></button>`,
      body: `<div class="po1-photos">${add}${tiles}</div>${list.length ? '' : `<div class="po1-empty" style="padding-top:6px">${esc(T('photos_empty', 'No photos yet.'))}</div>`}`
    });
  }

  function scopeCard(){
    const instances = scopes();
    const lists = materialLists();
    const materialsOn = hasApp('materials') && hostFlag('materialsEnabled');
    const rows = instances.map((scope) => `<div class="po1-row" data-po1-scope="${esc(first(scope.plan_id, scope.template_id, scope.title))}">
        <span class="po1-row-ico"><i class="fas ${scope.sales ? 'fa-handshake' : 'fa-diagram-project'}" aria-hidden="true"></i></span>
        <span class="po1-row-main"><span class="po1-row-title">${esc(first(scope.title, T('scope', 'Scope')))}</span><span class="po1-row-sub">${esc(scope.completed_at ? T('completed', 'Completed') : first(scope.stage_title) ? T('stage', `Stage: ${scope.stage_title}`, { stage: scope.stage_title }) : humanize(scope.status))}</span></span>
        ${scope.outcome ? `<span class="po1-row-end"><span class="po1-pill" data-tone="${/won|sold/.test(scope.outcome) ? 'good' : /lost/.test(scope.outcome) ? 'bad' : ''}">${esc(humanize(scope.outcome))}</span></span>` : ''}
      </div>`);
    const listRows = lists.slice(0, 5).map((list) => {
      const items = arr(list.current_items || list.items);
      const total = listTotal(list);
      const type = clean(list.resource_type) || 'material';
      return `<button type="button" class="po1-row" data-po1-tab="materials" data-po1-list="${esc(list.id)}">
        <span class="po1-row-ico"><i class="fas ${type === 'labor' ? 'fa-people-carry-box' : type === 'equipment' ? 'fa-truck-pickup' : 'fa-boxes-stacked'}" aria-hidden="true"></i></span>
        <span class="po1-row-main"><span class="po1-row-title">${esc(first(list.title, humanize(type)))}</span><span class="po1-row-sub">${esc([(items.length === 1 ? T('items_one', '1 item') : T('items', `${items.length} items`, { count: items.length })), humanize(list.status)].filter(Boolean).join(' · '))}</span></span>
        <span class="po1-row-end">${total > 0 ? esc(money(total * 100)) : ''}</span>
      </button>`;
    });
    const loadingLists = materialsOn && !loaded('materials');
    const body = (rows.length || listRows.length)
      ? [...rows, ...listRows].join('') + (loadingLists ? skeleton() : '') + (lists.length > 5 ? `<div class="po1-row-sub" style="padding-top:4px">${esc(T('more_lists', `${lists.length - 5} more lists`, { count: lists.length - 5 }))}</div>` : '')
      : (loadingLists ? skeleton() : `<div class="po1-empty">${esc(T('scope_empty', 'No scope or lists yet.'))}</div>`);
    const total = lists.reduce((sum, list) => sum + listTotal(list), 0);
    return card({
      key:'scope', tab: materialsOn ? 'materials' : 'schedule', icon:'fa-clipboard-list', title:T('card_scope', 'Scope'),
      meta: total > 0 ? money(total * 100) : '',
      tools: agentButton(T('ask_scope_card', 'Summarize the scope of work on this project: what is included, what materials and labor it needs, and anything missing.'), T('ask_agent_scope', 'Ask the agent about the scope')),
      body: failed('materials') + body,
      foot: materialsOn ? act('tab:materials', 'fa-arrow-right', T('act_open_lists', 'Open lists')) : ''
    });
  }

  function checklistsCard(){
    if (!loaded('checklists')) return card({ key:'checklists', tab:'checklists', icon:'fa-list-check', title:T('card_checklists', 'Checklists'), body:skeleton() });
    const lists = checklists();
    const canComplete = checkPermissions().complete !== false;
    let budget = 8;
    const body = lists.length ? lists.map((list) => {
      const items = arr(list.items);
      const done = items.filter((item) => item.completed).length;
      const open = items.filter((item) => !item.completed);
      const show = open.slice(0, Math.max(0, budget));
      budget -= show.length;
      return `<div class="po1-group" data-po1-checklist="${esc(list.id)}"><span>${esc(first(list.title, T('checklist', 'Checklist')))}</span><span class="po1-meter" aria-hidden="true"><span style="width:${items.length ? Math.round(done / items.length * 100) : 0}%"></span></span><em>${done}/${items.length}</em></div>`
        + show.map((item) => {
          const type = clean(item.item_type).toLowerCase();
          const checkable = canComplete && CHECKABLE.has(type);
          const pending = state.pendingChecks.has(`${list.id}:${item.id}`);
          return checkable
            ? `<label class="po1-check" data-po1-item="${esc(`${list.id}:${item.id}`)}"><input type="checkbox" data-po1-check="${esc(list.id)}" data-po1-check-item="${esc(item.id)}"${pending ? ' disabled' : ''}><span>${esc(first(item.title, T('item', 'Item')))}</span></label>`
            : `<button type="button" class="po1-row" data-po1-tab="checklists" data-po1-item="${esc(`${list.id}:${item.id}`)}"><span class="po1-row-ico"><i class="fas ${type === 'photo' ? 'fa-camera' : type === 'signature' ? 'fa-signature' : 'fa-pen'}" aria-hidden="true"></i></span><span class="po1-row-main"><span class="po1-row-title">${esc(first(item.title, T('item', 'Item')))}</span></span></button>`;
        }).join('');
    }).join('') : `<div class="po1-empty">${esc(T('checklists_empty', 'No checklists on this project.'))}</div>`;
    const { done, total } = checkCounts();
    return card({
      key:'checklists', tab:'checklists', icon:'fa-list-check', title:T('card_checklists', 'Checklists'),
      meta: total ? (done === total ? T('all_done', 'All done') : T('left', `${total - done} left`, { count: total - done })) : '',
      tools: total && done < total ? agentButton(T('ask_checklists_card', 'Which checklist items on this project are still open, and who should do them next?'), T('ask_agent_checklists', 'Ask the agent about the checklists')) : '',
      body: failed('checklists') + body
    });
  }

  function commsCard(){
    if (!loaded('comms')) return card({ key:'comms', tab:'comms', icon:'fa-comments', title:T('card_messages', 'Messages'), body:skeleton() });
    const recent = recentMessages().slice().sort((a, b) => (dateOf(b.created_at) || 0) - (dateOf(a.created_at) || 0)).slice(0, 4);
    const who = (message) => message.direction === 'inbound' ? first(obj(message.sender).name, obj(message.sender).address, T('customer', 'Customer')) : message.source_kind === 'ai' ? T('ai_agent', 'AI agent') : message.source_kind === 'automation' ? T('automation', 'Automation') : first(obj(message.sender).name, T('team', 'Team'));
    const preview = (message) => { const subject = clean(message.subject), text = clean(message.text).replace(/\s+/g, ' '); return subject ? (text ? `${subject} — ${text}` : subject) : (text || humanize(message.channel)); };
    const body = recent.length ? recent.map((message) => `<button type="button" class="po1-row" data-po1-do="comms:${esc(message.channel === 'call' ? 'calls' : message.channel === 'webchat' ? 'chat' : clean(message.channel) || 'overview')}" data-po1-message="${esc(message.id)}">
        <span class="po1-row-ico${message.direction === 'inbound' ? ' in' : ''}"><i class="fas ${CHANNEL_ICONS[message.channel] || 'fa-envelope'}" aria-hidden="true"></i></span>
        <span class="po1-row-main"><span class="po1-row-title">${esc(who(message))}</span><span class="po1-row-sub">${esc(preview(message))}</span></span>
        <span class="po1-row-end">${esc(whenText(message.created_at))}</span>
      </button>`).join('') : `<div class="po1-empty">${esc(T('messages_empty', 'No messages on this project yet.'))}</div>`;
    const contact = callHost('primaryContact') || {};
    const phone = first(contact.phone, project().customer_phone, project().primary_contact_phone);
    const email = first(contact.email, project().customer_email, project().primary_contact_email);
    return card({
      key:'comms', tab:'comms', icon:'fa-comments', title:T('card_messages', 'Messages'),
      meta: num(comms().total_messages) ? String(num(comms().total_messages)) : '',
      tools: recent.length ? agentButton(T('ask_comms_card', 'Summarize the conversation with the customer on this project and tell me if anything is waiting on us.'), T('ask_agent_messages', 'Ask the agent about the messages')) : '',
      body: failed('comms') + body,
      foot: act(`text:${phone}`, 'fa-comment-sms', T('act_text', 'Text')) + act(`email:${email}`, 'fa-envelope', T('act_email', 'Email'))
    });
  }

  function docsCard(){
    if (!loaded('docs')) return card({ key:'docs', tab:'docs', icon:'fa-file-lines', title:T('card_documents', 'Documents'), body:skeleton() });
    const list = docs();
    const body = list.length ? list.slice(0, 5).map((doc) => {
      const status = docStatus(doc);
      const summary = obj(doc.summary);
      const total = num(summary.total_cents ?? doc.total_cents);
      return `<button type="button" class="po1-row" data-po1-doc="${esc(doc.id)}" data-po1-tab="docs">
        <span class="po1-row-ico"><i class="fas fa-file-lines" aria-hidden="true"></i></span>
        <span class="po1-row-main"><span class="po1-row-title">${esc(first(doc.title, doc.name, humanize(doc.document_type), T('document', 'Document')))}</span><span class="po1-row-sub">${esc([humanize(doc.document_type), shortDate(doc.updated_at || doc.created_at)].filter(Boolean).join(' · '))}</span></span>
        <span class="po1-row-end">${total ? esc(money(total)) : ''}${status ? `<span class="po1-pill" data-tone="${DOC_TONES[status] || ''}">${esc(humanize(status))}</span>` : ''}</span>
      </button>`;
    }).join('') : `<div class="po1-empty">${esc(T('docs_empty', 'No documents yet.'))}</div>`;
    return card({
      key:'docs', tab:'docs', icon:'fa-file-lines', title:T('card_documents', 'Documents'),
      meta: list.length > 5 ? T('more_docs', `${list.length - 5} more`, { count: list.length - 5 }) : '',
      tools: list.some(docWaiting) ? agentButton(T('ask_docs_card', 'Which documents on this project are still waiting on the customer, and what should I do about each?'), T('ask_agent_docs', 'Ask the agent about the documents')) : '',
      body: failed('docs') + body,
      foot: act('docs:new', 'fa-plus', T('act_new_document', 'New document'))
    });
  }

  function cardsHtml(){
    const out = [];
    const deny = (name) => state.data[name]?.error === 'denied';
    if (shown('schedule')) out.push(scheduleCard());
    if (shown('photos')) out.push(photosCard());
    if (shown('money') && !deny('money')) out.push(moneyCard());
    if (shown('comms') && !deny('comms')) out.push(commsCard());
    if (shown('scope')) out.push(scopeCard());
    if (shown('checklists') && !deny('checklists')) out.push(checklistsCard());
    if (shown('docs') && !deny('docs')) out.push(docsCard());
    return out.join('');
  }

  function askHtml(){
    return `<form class="po1-ask-form" data-po1-ask-form>
        <i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>
        <input type="text" name="q" autocomplete="off" enterkeyhint="send" placeholder="${esc(T('ask_placeholder', 'Ask the agent about this project…'))}" aria-label="${esc(T('ask_label', 'Ask the project agent'))}">
        <button type="submit" class="po1-ask-send" aria-label="${esc(T('ask_send', 'Send to the agent'))}"><i class="fas fa-arrow-up" aria-hidden="true"></i></button>
      </form>
      <div class="po1-chips" data-po1-chips></div>`;
  }
  function chipsHtml(){
    return suggestions().map((item) => `<button type="button" class="po1-chip" data-po1-ask="${esc(item.prompt)}">${esc(item.text)}</button>`).join('');
  }

  // ------------------------------------------------------------------ painting
  function shellHtml(){
    return `<div class="po1" data-project-overview-1>
      <div class="po1-inner">
        <div class="po1-pulse" data-po1-region="pulse"></div>
        <div class="po1-ask" data-po1-ask-region${agentAvailable() ? '' : ' hidden'}>${askHtml()}</div>
        <div class="po1-attn" data-po1-region="attention" role="region" aria-label="${esc(T('attn_title', 'Needs attention'))}" hidden></div>
        <div class="po1-cards" data-po1-region="cards"></div>
      </div>
    </div>`;
  }

  const keyOf = (node) => node?.dataset?.po1Card || node?.dataset?.po1Kpi || node?.dataset?.po1Attn || node?.dataset?.po1Ask || null;
  function patchRegion(region, html){
    if (!region) return;
    const id = region.dataset.po1Region || (region.hasAttribute('data-po1-chips') ? 'chips' : '');
    if (state.drawn[id] === html) return;
    // Keep what the person is using: a select or input with focus inside the region waits for the next refresh.
    const focused = document.activeElement;
    if (state.drawn[id] !== undefined && focused && region.contains(focused) && focused.matches?.('select, textarea, input:not([type=checkbox]):not([type=radio])')) return;
    state.drawn[id] = html;
    const patch = window.PlatformUI?.patchChildren;
    if (typeof patch === 'function') patch(region, html, { key:keyOf });
    else region.innerHTML = html;
  }

  function paint(){
    const root = state.root;
    if (!root?.isConnected) return;
    const shell = root.querySelector('[data-project-overview-1]');
    if (!shell) return;
    // Skeletons pulse only while a card's first read runs; a background read shows nothing (incremental-refresh.md).
    const busy = [...state.loading].some((name) => !loaded(name));
    if (busy !== shell.hasAttribute('data-po1-busy')) shell.toggleAttribute('data-po1-busy', busy);
    patchRegion(shell.querySelector('[data-po1-region="pulse"]'), pulseHtml());
    const items = attentionItems();
    if (items.some((item) => item.lead)) loadLeadScopes();
    const attention = shell.querySelector('[data-po1-region="attention"]');
    patchRegion(attention, attentionHtml(items));
    if (attention && attention.hidden !== !items.length) attention.hidden = !items.length;
    const chips = shell.querySelector('[data-po1-chips]');
    if (chips) patchRegion(chips, chipsHtml());
    patchRegion(shell.querySelector('[data-po1-region="cards"]'), cardsHtml());
  }

  // ------------------------------------------------------------------ actions
  async function run(doKey, button){
    const [kind, ...rest] = String(doKey || '').split(':');
    const arg = rest.join(':');
    const pid = projectId();
    try {
      if (kind === 'tab') return openTab(arg);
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
          window.FirstMateCamera?.prestart?.();
          const opener = window.Portal?.modules?.request?.openCamera;
          return typeof opener === 'function' ? await opener() : openTab('photos');
        }
        if (arg === 'upload') return pickPhotos();
      }
      if (kind === 'docs' && arg === 'new') {
        const docsTab = window.Portal?.ProjectDocsTab;
        const opened = typeof docsTab?.openNewDocument === 'function' ? await docsTab.openNewDocument({}, {}) : false;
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
      toast(T('action_failed', 'That did not work'), clean(error?.message), false);
    }
  }

  function pickPhotos(){
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = 'image/*,video/*';
    input.addEventListener('change', async () => {
      const files = [...(input.files || [])];
      if (!files.length) return;
      const tab = window.Portal?.ProjectPhotosTab;
      if (typeof tab?.invoke === 'function') {
        try { await tab.invoke('addPhotoFiles', [files]); } catch (error) { toast(T('upload_failed', 'Those photos could not be added'), clean(error?.message), false); }
        paint();
      } else openTab('photos');
    }, { once:true });
    input.click();
  }

  async function leadAction(which, button){
    const row = button?.closest('[data-po1-attn]');
    const buttons = row ? [...row.querySelectorAll('button')] : [];
    if (which === 'start') {
      const templateId = clean(row?.querySelector('[data-po1-lead-scope]')?.value);
      if (!templateId) return;
      buttons.forEach((b) => { b.disabled = true; });
      try {
        await window.PlatformAPI.scopes.startOnProject(orgId(), projectId(), templateId);
        toast(T('lead_started', 'Scope started'), '', true);
      } finally { buttons.forEach((b) => { b.disabled = false; }); }
    } else {
      const reason = await Promise.resolve(window.prompt(T('lead_lost_prompt', 'Why is this not a lead? For example: wrong number, spam, existing customer.'), 'not_a_lead'));
      if (reason === null || reason === undefined) return;
      buttons.forEach((b) => { b.disabled = true; });
      try {
        await window.PlatformAPI.work.markProjectLost(orgId(), projectId(), { reason: clean(reason) || 'not_a_lead' });
        toast(T('lead_closed', 'Closed as not a lead'), '', true);
      } finally { buttons.forEach((b) => { b.disabled = false; }); }
    }
    const result = await window.PlatformAPI?.projects?.get?.(orgId(), projectId()).catch(() => null);
    const data = result?.document?.data;
    if (data) callHost('setProject', { ...project(), lifecycle: data.lifecycle, work_projection: data.work_projection });
    window.dispatchEvent(new CustomEvent('fm:work:updated', { detail:{ project_id: projectId() } }));
    paint();
  }

  // Ticking an item writes through the Checklists app's own writer; the row waits for the answer and the read after it.
  async function toggleCheck(input){
    const listId = input.dataset.po1Check, itemId = input.dataset.po1CheckItem;
    const key = `${listId}:${itemId}`;
    if (state.pendingChecks.has(key)) return;
    state.pendingChecks.add(key);
    input.disabled = true;
    input.closest('.po1-check')?.toggleAttribute('data-done', input.checked);
    try {
      await window.CrewAPI.projects.updateItemInChecklist(orgId(), projectId(), listId, itemId, { completed: !!input.checked });
      const item = arr(checklists().find((list) => String(list.id) === listId)?.items).find((entry) => String(entry.id) === itemId);
      if (item) item.completed = !!input.checked;
    } catch (error) {
      input.checked = !input.checked;
      input.closest('.po1-check')?.toggleAttribute('data-done', input.checked);
      toast(T('check_failed', 'That item could not be updated'), clean(error?.message), false);
    } finally {
      state.pendingChecks.delete(key);
      input.disabled = false;
    }
    // Give the person a moment to see the tick before the item leaves the open list.
    setTimeout(() => { paint(); load('checklists').catch(() => null); }, 700);
  }

  function bind(root){
    if (state.bound === root) return;
    state.bound = root;
    root.addEventListener('click', (event) => {
      const target = event.target;
      const ask = target.closest?.('[data-po1-ask]');
      if (ask) { event.preventDefault(); askAgent(ask.dataset.po1Ask); return; }
      const doer = target.closest?.('[data-po1-do]');
      if (doer && !doer.disabled) { event.preventDefault(); run(doer.dataset.po1Do, doer); return; }
      const eventRow = target.closest?.('[data-po1-event]');
      if (eventRow) {
        const item = events().find((entry) => String(entry.id) === eventRow.dataset.po1Event);
        const schedule = window.Portal?.ProjectScheduleApp;
        if (item && typeof schedule?.openScheduleDialog === 'function') { schedule.openScheduleDialog(eventType(item) || 'sales_appointment', null, { event:item }); return; }
        openTab('schedule');
        return;
      }
      const photo = target.closest?.('[data-po1-photo]');
      if (photo) { openTab('photos'); return; }
      const tab = target.closest?.('[data-po1-tab]');
      if (tab) { openTab(tab.dataset.po1Tab); }
    });
    root.addEventListener('change', (event) => {
      const input = event.target.closest?.('input[data-po1-check]');
      if (input) toggleCheck(input);
    });
    root.addEventListener('submit', (event) => {
      const form = event.target.closest?.('[data-po1-ask-form]');
      if (!form) return;
      event.preventDefault();
      const input = form.querySelector('input[name="q"]');
      const text = clean(input?.value);
      if (!text) { askAgent(''); return; }
      input.value = '';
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
    state.poll = window.PlatformAttention.every(POLL_MS, () => { if (isSeen()) { loadAll(); paint(); } });
  }
  function stopPolling(){ state.poll?.stop?.(); state.poll = null; }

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
      if (!root.querySelector('[data-project-overview-1]')) root.innerHTML = shellHtml();
    }
    bind(root);
    listen();
    startPolling();
    paint();
    loadAll();
    return api;
  }
  function activate(context = {}){ return mount(context); }
  function reset(){
    stopPolling();
    unlisten();
    Object.values(state.timers).forEach(clearTimeout);
    state.timers = {};
    state.data = {};
    state.drawn = {};
    state.projectId = '';
    state.photoSrc.clear();
    state.leadScopes = null;
  }
  function context(){
    return { mounted: !!state.root?.isConnected, projectId: state.projectId, loaded: Object.keys(state.data).filter(loaded), cards: [...(state.root?.querySelectorAll('[data-po1-card]') || [])].map((node) => node.dataset.po1Card) };
  }

  const api = { mount, activate, reset, destroy: reset, unmount: reset, refresh(){ loadAll(); paint(); }, askAgent, context };
  window.FirstMateProjectOverview1 = api;

  runtime.registerApp({
    id: 'project.overview_1',
    kind: 'project_modal_app',
    title: 'Overview 1',
    label: 'Overview 1',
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
