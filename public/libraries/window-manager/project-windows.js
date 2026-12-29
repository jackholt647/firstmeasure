/* Retained project workspaces. Each document owns its legacy app state and IDs;
 * the outer portal owns placement, docking, minimization and lifetime. */
(function(root){
  'use strict';
  if (root.FirstMateProjectWindows) return;
  const records = new Map();
  const contactsModuleUrl = document.currentScript?.src ? new URL('../apps/contacts/modal.js?v=20261204-images', document.currentScript.src).href : '/libraries/apps/contacts/modal.js?v=20261204-images';
  let active = null;
  // Reload continuity belongs to this browser tab, not to the saved project.
  const orderSessionKey = 'fm-project-order-reload-v1';
  let reloadOrderSession = null;
  const ownsProjectWindows = !/^fm-project-(window|pane):/.test(root.name) && !new URLSearchParams(root.location.search).has('projectWindow') && !new URLSearchParams(root.location.search).has('projectPane');
  try {
    if (ownsProjectWindows && root.performance?.getEntriesByType('navigation')[0]?.type === 'reload') reloadOrderSession = JSON.parse(root.sessionStorage.getItem(orderSessionKey) || 'null');
    if (ownsProjectWindows) root.sessionStorage.removeItem(orderSessionKey);
  } catch (_) {}
  function sessionOrgId(){ return String(root.Portal?.cfg?.userOrgId || root.Portal?.cfg?.orgId || root.__APP?.userOrgId || ''); }
  function saveOrderSessionForReload(){
    try {
      const projectId = String(root.Portal?.routeState?.get?.().project || '');
      const record = [...records.values()].find(item => item.projectId === projectId);
      const state = record?.api?.orderSession?.();
      if (projectId && state) root.sessionStorage.setItem(orderSessionKey, JSON.stringify({projectId,orgId:sessionOrgId(),state}));
      else root.sessionStorage.removeItem(orderSessionKey);
    } catch (_) {}
  }
  if (ownsProjectWindows) {
    root.addEventListener('pagehide', saveOrderSessionForReload);
    root.addEventListener('beforeunload', saveOrderSessionForReload);
  }
  function identity(project){ return String(project?.platform_project_id || project?.base_project_id || project?.id || '').trim(); }
  function host(){ return document.querySelector('main.main') || document.querySelector('.main'); }
  function styles(){
    if (document.getElementById('fm-project-window-host-style')) return;
    const style = document.createElement('style'); style.id = 'fm-project-window-host-style';
    style.textContent = `.fm-project-window-layer{position:fixed;inset:0;pointer-events:none;z-index:2147483100}.fm-project-window-layer[data-mode=modal],.fm-project-window-layer[data-mode=fullscreen]{background:rgba(11,16,24,.78);pointer-events:auto}.fm-project-frame{position:fixed;left:2vw;top:4vh;width:96vw;height:92vh;pointer-events:auto;overflow:hidden!important;border-radius:14px;background:#fff}.fm-project-frame iframe{display:block;width:100%;height:100%;border:0}.fm-project-window-loading{position:absolute;inset:4%;display:flex;align-items:center;justify-content:center;gap:10px;background:#fff;border-radius:14px;pointer-events:auto;color:#475467;font-weight:800;font-size:13px;font-family:inherit}.fm-project-window-loading:before{content:"";width:16px;height:16px;border:2px solid #d0d5dd;border-top-color:var(--primary,#d93025);border-radius:50%;animation:fm-project-window-spin .8s linear infinite}.fm-project-window-loading.failed:before{display:none}@keyframes fm-project-window-spin{to{transform:rotate(360deg)}}.fm-project-window-loading button{position:absolute;top:10px;right:10px;height:32px;padding:0 12px;border:1px solid rgba(15,23,42,.14);border-radius:9px;background:#fff;color:#344054;font-weight:900;font-size:12px;font-family:inherit;display:inline-flex;align-items:center;gap:6px;cursor:pointer}.fm-project-window-loading button:hover{background:#f2f4f7;color:#101828}.fm-project-window-loading button:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}.fm-project-frame[hidden]{display:none!important}
.fm-project-frame{animation:fm-project-open .14s cubic-bezier(.22,1,.36,1)}
@keyframes fm-project-open{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:none}}
@media(max-width:760px){.fm-project-frame{animation:fm-project-open-mobile .22s cubic-bezier(.22,1,.36,1)}}
@keyframes fm-project-open-mobile{from{transform:translateY(100%)}to{transform:translateY(0)}}
@media(prefers-reduced-motion:reduce){.fm-project-frame{animation:none}}
`;
    document.head.append(style);
    style.textContent += `
      .fm-project-window-loading{inset:0;border-radius:inherit;display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;gap:0;color:#101828;font-weight:400}
      .fm-project-window-loading:before{display:none}.fm-project-window-loading[hidden]{display:none!important}
      .fm-report-workflow-header .fm-shell-tabs,.fm-report-workflow-header .r-project-stage-bar{display:none!important}.fm-report-workflow-header .fm-shell-identity{grid-row:1 / 3!important}.fm-report-workflow-header .r-window-project-title{font-size:24px;font-weight:700}.fm-report-workflow-header .r-project-identity-trigger::after{display:none}.fm-report-workflow-header .r-project-identity-trigger{pointer-events:none}
      .fm-project-loading-header{position:relative;background:#fff;border-bottom:1px solid #e4e7ec;color:#101828}
      .fm-project-loading-header .fm-shell-identity{display:flex;align-items:center;gap:8px;min-width:0}
      .fm-project-loading-header .fm-shell-identity>i{color:var(--primary,#d93025)}
      .fm-project-window-loading button{position:static;inset:auto;font-family:inherit}
      .fm-project-window-loading .fm-window-controls{display:flex;gap:0}
      .fm-project-window-loading .fm-window-controls button{padding:0;border:0;background:none}
      .fm-project-window-loading .fm-window-controls button[aria-pressed=true]{background:#e4e7ec}
      .fm-project-window-loading .fm-window-controls button:hover{background:#66708520}
      .fm-project-window-loading .fm-window-controls button[data-window-action=close]:hover{background:#d92d20;color:#fff}
      .fm-project-window-loading .r-project-identity-trigger{height:auto;border:0;background:none;padding:4px 0;color:inherit;font:inherit}.fm-project-window-loading .r-project-tag{height:auto;font-family:inherit;border-radius:999px;font-size:10.5px;font-weight:1000;line-height:1;min-height:25px;padding:4px 9px;gap:5px}.fm-project-window-loading .r-project-tag.property-type{padding:0;gap:0}.fm-project-window-loading .r-property-type-trigger{height:25px;border:0;background:transparent;color:inherit;padding:4px 8px;border-radius:0;font:inherit;font-weight:1000;line-height:1;gap:6px;display:flex}.fm-project-window-loading .r-project-tag i{color:inherit}\n      .fm-project-window-loading .fm-shell-tabs button{display:flex;align-items:center;gap:6px}
      .fm-project-loading-header[data-window-mobile=true] .r-project-stage-bar{display:none!important}
      .fm-project-loading-header[data-window-mobile=true] .r-window-project-title{font-size:18px}
      .fm-project-loading-header.flat-report-navigation .fm-shell-tabs{display:grid!important;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);grid-column:1 / -1!important;width:100%}
      .fm-project-loading-header.flat-report-navigation .fm-shell-tabs button{justify-content:center;min-width:0;width:100%;padding:0!important;font-size:17px}
      .fm-project-loading-header.flat-report-navigation .fm-project-tray-tabs{display:none}
      .fm-project-window-loading [role=status]{position:relative;inset:auto;flex:1;min-height:0;display:flex;align-items:center;justify-content:center;gap:10px;color:#667085;font-size:13px}
      .fm-project-window-loading [role=status]:before{content:"";width:16px;height:16px;border:2px solid #d0d5dd;border-top-color:var(--primary,#d93025);border-radius:50%;animation:fm-project-window-spin .8s linear infinite}
      .fm-project-window-loading.failed [role=status]:before{display:none}
      @media(max-width:760px){.fm-project-frame{inset:0;width:100%;height:100%;border-radius:0}}
    `;
    // A spare is laid out like a window (its document boots at a real size) but nobody can see or reach it.
    style.textContent += `.fm-project-window-layer.fm-project-spare{visibility:hidden!important;pointer-events:none!important;background:none!important}.fm-project-spare .fm-project-frame{animation:none!important}`;
    style.textContent += `/* The minimized project is a bar of its own over the hidden frame; it reads the shared minimized look (window-manager.js, GP-153). */.fm-project-minimized-bar{position:absolute;inset:0;display:flex;align-items:center;gap:0;padding:0 2px 0 4px;background:#fff;font-family:inherit}.fm-project-minimized-bar[hidden]{display:none}.fm-project-minimized-bar button{height:28px;padding:0;border:0;border-radius:6px;background:none;color:var(--fm-min-color,#344054);font:inherit;font-size:12px;cursor:pointer}.fm-project-minimized-bar>button:not(.fm-project-minimized-title){display:inline-flex;align-items:center;justify-content:center;flex:none;width:var(--fm-min-button-width,26px)}.fm-project-minimized-bar>button:not(.fm-project-minimized-title):hover{background:#66708520}.fm-project-minimized-bar .fm-project-minimized-title{display:flex;align-items:center;gap:var(--fm-min-gap,7px);min-width:0;flex:1;padding:0 4px;font-size:var(--fm-min-font-size,13px);font-weight:var(--fm-min-font-weight,400);text-align:left}.fm-project-minimized-title span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.fm-project-minimized-title i{display:grid;place-items:center;flex:none;width:18px;height:18px;color:var(--primary,#d93025);font-size:var(--fm-min-icon-size,14px)}.fm-project-minimized-bar button:last-child:hover{background:#d92d20;color:white}`;
  }
  // The portal paints a project-shaped skeleton (#fmProjectRoutePrecover) on a
  // direct ?project= load. Once a project window layer exists it owns the
  // screen (and its own loading state); a leftover skeleton would sit over the
  // page, blocking clicks, as soon as the window closes or stops being modal.
  function clearRoutePrecover(){ document.getElementById('fmProjectRoutePrecover')?.remove(); }
  const PROJECT_SCOPED_ROUTE_KEYS=['projectScheduleView','projectScheduleTarget','projectScheduleDate','financeList','financeRecord','financeNew','moneyView','receipt'];
  // Route keys a window's own navigation mirrors to the browser address while
  // it is the routed project (the portal already mirrors project/projectTab
  // on focus; the Schedule tab's view, target and date and Financials'
  // list, open record and open form (GP-750) live in the window; moneyView and receipt are older links to them).
  function mirrorRouteFromWindow(record, detail = {}){
    const route = detail?.route || {};
    const changed = Array.isArray(detail?.changedKeys) ? detail.changedKeys : [];
    const keys = ['projectTab', ...PROJECT_SCOPED_ROUTE_KEYS].filter((key)=>changed.includes(key));
    // Only once the window has opened its project and applied the deep link
    // (its first renders use defaults that must not replace the address).
    if (!keys.length || !record.routeMirrorReady || active !== record || !record.projectId || String(route.project || '') !== record.projectId) return;
    const current = root.Portal?.routeState?.get?.() || {};
    if (String(current.project || '') !== record.projectId) return;
    const patch = {};
    for (const key of keys) patch[key] = String(route[key] || '').trim() || null;
    if (patch.projectTab) record.options.tab = patch.projectTab;
    try { root.Portal?.routeState?.set?.(patch, {history:'replace',source:'project-window-route'}); } catch(_) {}
  }
  function projectRouteParams(projectId, options = {}){
    const params={};
    const current=root.Portal?.routeState?.get?.() || {};
    const routed=!!projectId && String(current.project || '') === projectId;
    for(const key of PROJECT_SCOPED_ROUTE_KEYS){
      const value=String(options[key] || (routed ? current[key] || '' : '')).trim();
      if(value)params[key]=value;
    }
    return params;
  }
  function applyRouteParams(record, params = {}){
    const child=record?.frame?.contentWindow;
    const navigation=child?.Portal?.navigation;
    if(!navigation || !Object.keys(params || {}).length)return;
    try{
      navigation.replace?.(params,{source:'project-window-deep-link'});
      navigation.applyCurrent?.({source:'project-window-deep-link',only:'project-schedule-route'});
      if(['financeList','financeRecord','financeNew','moneyView','receipt'].some(key=>params[key]))navigation.applyCurrent?.({source:'project-window-deep-link',only:'project-money-route',force:true});
    }catch(_){}
  }
  // Schedule changes in one surface refresh the others: a window's changes are
  // relayed to the portal as its usual refresh events, and portal refreshes
  // reach every other window as fm:project-schedule:external, which only the
  // project apps consume (so nothing is relayed back).
  function relayToWindows(exceptToken = ''){
    for(const record of records.values()){
      if(record.token === exceptToken || !record.api)continue;
      try{ const child=record.frame.contentWindow; child?.dispatchEvent(new child.CustomEvent('fm:project-schedule:external',{detail:{fromPortal:true}})); }catch(_){}
    }
  }
  for(const type of ['fm:calendar:refresh','fm:projects:refresh']){
    root.addEventListener(type,event=>relayToWindows(event.detail?.fromProjectWindow || ''));
  }
  // Which project the route has just come to name (GP-592). Every navigation re-applies the whole route, so a project
  // the route still names is opened again from it when another app only switches a sub-tab; a minimized window comes
  // back from a route only when the route has just come to name it (Back/Forward, a link) or the navigation named it,
  // never when an unchanged route is applied again.
  let routeProjectSeen=null,routeArrival='';
  if (ownsProjectWindows) root.addEventListener('fm:route-state:updated',event=>{
    const project=String((event.detail?.route || event.detail)?.project || '').trim();
    if(routeProjectSeen!==null && project!==routeProjectSeen)routeArrival=project;
    routeProjectSeen=project;
  });
  function publishRoute(record){
    if (!record.projectId) return;
    const current = root.Portal?.routeState?.get?.() || {};
    if (current.project === record.projectId) return;
    // The focused window's own schedule view/date replace the previous
    // project's (never carried over to a different project).
    const patch={project:record.projectId, projectTab:record.options.tab || null};
    let childRoute={};
    try{ childRoute=record.frame?.contentWindow?.Portal?.navigation?.read?.() || {}; }catch(_){}
    const own=String(childRoute.project || '') === record.projectId;
    for(const key of PROJECT_SCOPED_ROUTE_KEYS) patch[key]=own ? (String(childRoute[key] || '').trim() || null) : null;
    if(own && childRoute.projectTab) patch.projectTab=childRoute.projectTab;
    root.Portal?.routeState?.set?.(patch, {history:'replace',source:'project-window-focus'});
    // The window put itself in the route: that is no arrival.
    routeArrival='';
  }
  // Who can see what (GP-441, PlatformAttention in platform-api.js). A window's document is seen while it is shown, not
  // minimized and not behind a modal or full-screen window; the portal is not seen while a modal or full-screen window
  // covers it. Checked once per task, after the window manager has placed and stacked everything.
  const coveringModes = ['modal','fullscreen'];
  function windowSeen(record){
    const state = record.controller?.state;
    if (!record.shellVisible || !state?.visible || state.mode === 'minimized') return false;
    const z = Number(record.layer.style.zIndex) || 0;
    return ![...records.values()].some(other => other !== record && other.controller?.state?.visible && coveringModes.includes(other.controller.state.mode) && (Number(other.layer.style.zIndex) || 0) > z);
  }
  let attentionQueued = false;
  function scheduleAttention(){
    if (attentionQueued) return;
    attentionQueued = true;
    queueMicrotask(() => {
      attentionQueued = false;
      let covered = false;
      for (const record of records.values()) {
        const unseen = String(!windowSeen(record));
        if (record.frame.dataset.fmUnseen !== unseen) { record.frame.dataset.fmUnseen = unseen; try { record.frame.contentWindow?.PlatformAttention?.update(); } catch (_) {} }
        const state = record.controller?.state;
        if (state?.visible && coveringModes.includes(state.mode)) covered = true;
      }
      root.PlatformAttention?.cover('project-windows', covered);
    });
  }
  if (ownsProjectWindows) root.addEventListener('fm:windows:covering', scheduleAttention);
  function sync(record){
    if (!record.controller) return;
    const mode = record.controller.state.mode;
    record.layer.dataset.mode = mode;
    // Moving a live iframe between parents reloads its document. Keep its layer
    // in the workspace for its entire lifetime; fixed geometry fills the screen.
    record.layer.style.background = ['modal','fullscreen'].includes(mode) ? '' : 'transparent';
    record.modal?.unregister?.(); record.modal = null;
    if (record.controller.state.visible && ['modal','fullscreen'].includes(mode)) {
      record.modal = root.Portal?.modals?.register?.(record.layer, {id:`project-${record.token}`,closeOnEscape:true,closeOnBackdrop:false,closePredicate:reason=>reason!=='escape' || !escapeInside(record),onClose:()=>close(record.token)}) || null;
    }
  }
  /** Escape pressed outside the window's document is heard by what is in it first: an open menu or panel takes it. */
  function escapeInside(record){
    const child=record.api && record.frame?.contentWindow;if(!child?.KeyboardEvent)return false;
    const press=new child.KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true});
    (child.document.activeElement || child.document.body).dispatchEvent(press);
    return press.defaultPrevented;
  }
  function closed(token){
    const record = records.get(token); if (!record) return;
    records.delete(token); record.priorityHeaderAbort?.abort(); record.resolveReady?.(null); clearTimeout(record.timer); record.modal?.unregister?.();
    record.controller?.destroy(); record.layer.remove(); clearRoutePrecover(); scheduleAttention();
    if (active === record) {
      active = null;
      if ((root.Portal?.routeState?.get?.() || {}).project === record.projectId) root.Portal?.routeState?.set?.({project:null,projectTab:null,projectFullscreen:null,projectScheduleView:null,projectScheduleTarget:null,projectScheduleDate:null,financeList:null,financeRecord:null,financeNew:null,moneyView:null,receipt:null},{history:'replace',source:'project-window-close'});
    }
    root.dispatchEvent(new CustomEvent('fm:projects:refresh', {detail:{redraw:true}}));
  }
  function close(token = active?.token){
    const record = records.get(token); if (!record) return;
    if (record.api && record.api.close({skipHistory:true}) === false) {record.controller?.restore();return false;}
    closed(token);
  }
  // Offline (docs/architecture/offline.md): a project that is opened is kept on the device, the ten most recent
  // ones. The service worker downloads what its tabs read; asked at most once every two minutes per project.
  const offlinePins = new Map();
  function keepOnDevice(projectId){
    const offline = root.PlatformOffline;
    if (!projectId || !offline?.pinProject || !offline.state?.().controlled) return;
    if (Date.now() - (offlinePins.get(projectId) || 0) < 120000) return;
    offlinePins.set(projectId, Date.now());
    try { Promise.resolve(offline.pinProject(sessionOrgId(), projectId, {auto:true})).catch(() => { offlinePins.delete(projectId); }); } catch (error) { offlinePins.delete(projectId); }
  }
  // A spare project document, booted while the portal is idle, so opening a project does not wait for a whole
  // portal to load in its frame (FM-542). Opening takes it, frame and all (moving an iframe would reload it), and
  // another is booted once that window has loaded. There is never more than one. A spare is a frame like any project
  // window's before its project opens: hidden, sharing the portal's realtime stream and session.
  const SPARE_BOOT_LIMIT = 20000, SPARE_MAX_AGE = 30 * 60000;
  let spare = null, spareTimer = 0;
  function spareAllowed(){
    if (!ownsProjectWindows || !host() || !root.FirstMateWindows || !sessionOrgId()) return false;
    if (root.navigator?.connection?.saveData || root.navigator?.onLine === false) return false;
    // Each spare is a whole portal document; small devices keep only the windows they open.
    return !(Number(root.navigator?.deviceMemory) > 0 && Number(root.navigator.deviceMemory) < 4);
  }
  function discardSpare(){
    if (!spare) return;
    clearTimeout(spare.expiry);
    spare.layer.remove();
    spare = null;
  }
  // A frame added while the page loads holds back its load event (the theme and offline start then), so a spare
  // is only ever added after it.
  function afterPageLoad(callback){
    if (document.readyState === 'complete') callback();
    else root.addEventListener('load', () => callback(), {once:true});
  }
  // The thread has settled after a second in which idle callbacks kept coming with no long task between them (a gap
  // of 70 ms or more, or one that had to be forced). A phone at 4x is busy for ~45 s after a load and a fixed delay
  // started the spare inside that (GP-441).
  let settleRun = 0;
  function whenSettled(callback){
    const run = ++settleRun;
    if (typeof root.requestIdleCallback !== 'function') { setTimeout(() => { if (run === settleRun) callback(); }, 3000); return; }
    let since = 0, last = 0;
    const step = deadline => {
      if (run !== settleRun) return;
      const now = root.performance.now();
      if (!since || deadline.didTimeout || now - last >= 70) since = now;
      last = now;
      if (now - since >= 1000) callback(); else root.requestIdleCallback(step, {timeout:1000});
    };
    root.requestIdleCallback(step, {timeout:1000});
  }
  function scheduleSpare(delay = 2000){
    clearTimeout(spareTimer); settleRun++;
    if (!ownsProjectWindows) return;
    if (document.readyState !== 'complete') { afterPageLoad(() => scheduleSpare(delay)); return; }
    spareTimer = setTimeout(() => {
      if (document.hidden) { root.addEventListener('visibilitychange', () => scheduleSpare(delay), {once:true}); return; }
      // Never beside the portal's own boot or a window that is still loading (it schedules the next spare once it has).
      whenSettled(() => {
        if (document.body?.classList.contains('platform-booting') || document.hidden) { scheduleSpare(delay); return; }
        if (!spare && ![...records.values()].some(record => !record.loaded) && spareAllowed()) warmSpare();
      });
    }, delay);
  }
  function warmSpare(){
    styles();
    const token = root.crypto.randomUUID();
    const layer = document.createElement('div');layer.className='fm-project-window-layer fm-project-spare';layer.setAttribute('aria-hidden','true');
    const element = document.createElement('section');element.className='fm-project-frame';
    const frame = document.createElement('iframe');frame.name='fm-project-window:'+token;frame.style.visibility='hidden';frame.tabIndex=-1;frame.setAttribute('allow','clipboard-write; microphone; camera; fullscreen');
    // Nobody sees a spare: its pollers wait (PlatformAttention, GP-441) until it is a window that is shown.
    frame.dataset.fmUnseen='true';
    element.append(frame);layer.append(element);host().append(layer);
    const url=new URL(root.location.href);url.search='';url.hash='';url.searchParams.set('projectWindow',token);
    spare={token,layer,element,frame,orgId:sessionOrgId(),started:Date.now(),api:null,child:null,document:null};
    // Boot-time data (flags, terms, permissions) ages like any open window's; an unused spare is renewed.
    spare.expiry=setTimeout(()=>{discardSpare();scheduleSpare(0);},SPARE_MAX_AGE);
    frame.src=url.href;
  }
  // The spare as it can be used now: same organization, its document still the one that booted (or still booting).
  function takeSpare(){
    const candidate = spare;
    if (!candidate) return null;
    spare = null;
    clearTimeout(candidate.expiry);
    let usable = candidate.orgId === sessionOrgId() && candidate.layer.isConnected;
    if (usable && candidate.api) {
      try { usable = candidate.frame.contentDocument === candidate.document; } catch (_) { usable = false; }
    } else if (usable) usable = Date.now() - candidate.started < SPARE_BOOT_LIMIT;
    if (!usable) { candidate.layer.remove(); return null; }
    return candidate;
  }
  // Every project window, and the spare, is a portal document that read the organization's theme when it booted.
  // When the portal's theme changes (the onboarding wizard's colors, Company settings), each one takes the new theme
  // at once rather than keeping the old colors until the page is reloaded (GP-170). A spare still booting is renewed.
  let themeKey = '';
  function themeChanged(event){
    const theme = event?.detail || {};
    const key = [theme.primary, theme.secondary, theme.logo, theme.name].join('|');
    if (key === themeKey) return;
    themeKey = key;
    for (const record of records.values()) {
      try { record.frame.contentWindow?.__applyTheme?.(theme); } catch (_) {}
    }
    if (!spare) return;
    let applied = false;
    try { const child = spare.frame.contentWindow; if (spare.api && typeof child?.__applyTheme === 'function') { child.__applyTheme(theme); applied = true; } } catch (_) {}
    if (!applied) { discardSpare(); scheduleSpare(); }
  }
  if (ownsProjectWindows) root.addEventListener('fm:theme:updated', themeChanged);
  // Not sooner: a spare booting beside the portal's own boot slows both (a project link took twice as long). A
  // link or reload that names a project boots none until that project's window has loaded.
  if (ownsProjectWindows && typeof root.PlatformCommerce?.onReady === 'function' && !new URLSearchParams(root.location.search).get('project')) root.PlatformCommerce.onReady(() => scheduleSpare(2500));
  // The camera from a project's card or map pin (FM-559, GP-278): the window opens on its Photos tab and, once its
  // project is open, starts that tab's own camera, the one the project's camera button opens (every mode, tags,
  // markup). Closing the camera leaves the project's window on Photos.
  function startCamera(record){
    record.ready.catch(() => {}).then(() => {
      if (records.get(record.token) !== record) return;
      try { record.frame.contentWindow?.Portal?.modules?.request?.openCamera?.(); } catch (error) { console.warn('The camera could not be opened', error); }
    });
  }
  function open(project, options = {}){
    if (!host() || !root.FirstMateWindows) return null;
    const camera = options.camera;
    if (camera) { options = {...options, tab:'photos'}; delete options.camera; }
    // GP-444: with the window already loaded (or a loaded spare to open it in), the camera's stream is asked for now,
    // in the tap, and the window's camera takes it; a window that must boot first asks itself, once it is there.
    if (camera && (spare?.api || [...records.values()].some(record=>record.api && record.projectId===identity(project)))) root.FirstMateCamera?.prestart?.();
    // A window put back after a reload beside the routed one opens behind it and leaves the address alone.
    const background = options.background === true;
    if ('background' in options) { options = {...options}; delete options.background; }
    const routeNamed = options.routeNamed === true;
    if ('routeNamed' in options) { options = {...options}; delete options.routeNamed; }
    styles();
    root.Portal?.modules?.request?.ensureStyles?.();
    root.FirstMateWindows.ensureStyles?.();
    root.FirstMateWindowShell?.ensureStyles?.();
    const projectId = identity(project);
    if (options.fromRoute && reloadOrderSession?.projectId === projectId && reloadOrderSession.orgId === sessionOrgId()) {
      options = {...options, workflow:'report', orderSession:reloadOrderSession.state};
      reloadOrderSession = null;
    }
    const arrived = !!projectId && routeArrival === projectId;
    if (arrived) routeArrival = '';
    const existing = projectId && [...records.values()].find(record=>record.projectId === projectId);
    if (existing) {
      keepOnDevice(projectId);
      clearRoutePrecover();
      // Opening a minimized window brings it back (GP-544), from a route too when the route has just come to name it or
      // the navigation named it; an unchanged route applied again (another app's sub-tab) leaves it minimized (GP-592).
      const minimized = existing.controller?.state?.mode === 'minimized';
      const shouldFocus = !options.fromRoute || active !== existing || (minimized && (arrived || routeNamed));
      if (shouldFocus) { existing.controller?.restore(); existing.controller?.focus(); active=existing; publishRoute(existing); scheduleAttention(); }
      const routeParams=projectRouteParams(projectId,options);
      if (options.tab || options.photo || options.layout) {
        if(existing.api) {
          existing.ready=existing.ready.catch(()=>{}).then(()=>existing.api.openProject(project,{...options,fromRoute:false})).then(result=>{applyRouteParams(existing,routeParams);return result;});
          existing.ready.catch(()=>{});
        }
        else {existing.options={...existing.options,...options};existing.routeParams=routeParams;}
      }
      else applyRouteParams(existing,routeParams);
      if (camera) startCamera(existing);
      return existing;
    }
    const warm = takeSpare();
    const token = warm?.token || root.crypto.randomUUID();
    const layer = warm?.layer || document.createElement('div'); layer.className='fm-project-window-layer';layer.removeAttribute('aria-hidden');layer.dataset.mode='modal';layer.dataset.projectWindow=token;
    const element = warm?.element || document.createElement('section');element.className='fm-project-frame';element.hidden=false;
    const frame = warm?.frame || document.createElement('iframe');frame.name='fm-project-window:'+token;frame.style.visibility='hidden';frame.removeAttribute('tabindex');frame.setAttribute('aria-label',String(project?.title || project?.address || (globalThis.PlatformLanguage?.text("window-manager","project_workspace","Project workspace") ?? "Project workspace")));frame.setAttribute('allow','clipboard-write; microphone; camera; fullscreen');frame.dataset.fmUnseen='true';
    const loading = document.createElement('div');loading.className='fm-project-window-loading fm-entity-window';
    const header=document.createElement('header');header.className='fm-project-loading-header fm-shell-header';header.dataset.headerRows='2';header.dataset.windowMobile=String(root.matchMedia('(max-width:760px)').matches);
    const identityNode=document.createElement('div');identityNode.className='r-window-identity fm-shell-identity';identityNode.innerHTML='<i class="fas fa-folder-open" aria-hidden="true"></i>';
    const title=document.createElement('span');title.className='fm-project-loading-title r-window-project-title';
    title.textContent=String(project?.title || project?.project_title || project?.address || (projectId ? (globalThis.PlatformLanguage?.text("window-manager","project","Project") ?? "Project") : (globalThis.PlatformLanguage?.text("window-manager","new_project","New Project") ?? "New Project")));
    const identityTrigger=document.createElement('button');identityTrigger.type='button';identityTrigger.className='r-project-identity-trigger';identityTrigger.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("window-manager","edit_project_identity","Edit project contact and address") ?? "Edit project contact and address"));identityTrigger.append(title);
    const pills=document.createElement('div');pills.className='r-project-stage-bar';
    identityNode.append(identityTrigger,pills);
    const controls=document.createElement('div');controls.className='r-window-bar-actions';
    const tabs=document.createElement('nav');tabs.className='fm-shell-tabs';tabs.dataset.tabStyle='underline';tabs.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("window-manager","project_tabs","Project tabs") ?? "Project tabs"));
    const overview=document.createElement('button');overview.type='button';overview.dataset.tab='map';overview.innerHTML='<i class="fas fa-columns" aria-hidden="true"></i>';const overviewLabel=document.createElement('span');overviewLabel.textContent=(globalThis.PlatformLanguage?.text("window-manager","overview","Overview") ?? "Overview");overview.append(overviewLabel);overview.setAttribute('aria-selected',String(!options.tab || options.tab==='map'));tabs.append(overview);
    const trays=document.createElement('nav');trays.className='fm-project-tray-tabs';trays.setAttribute('role','tablist');trays.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("window-manager","project_trays","Project trays") ?? "Project trays"));
    for(const [label,icon] of (root.FirstMateProjectTrays?.definitions?.() || []).map(item=>[item.label,item.icon.replace(/^fa-/, '')])){
      const button=document.createElement('button');button.type='button';button.setAttribute('role','tab');button.setAttribute('aria-label',label);button.setAttribute('aria-selected','false');button.disabled=true;button.title=(globalThis.PlatformLanguage?.text("window-manager","tab_loading","{tab} - loading project",{tab:label}) ?? `${label} - loading project`);button.innerHTML='<i class="fas fa-'+icon+'" aria-hidden="true"></i>';trays.append(button);
    }
    const status=document.createElement('span');status.textContent=(globalThis.PlatformLanguage?.text("window-manager","opening_project","Opening project…") ?? "Opening project…");status.setAttribute('role','status');
    header.append(identityNode,tabs,controls,trays);loading.append(header,status);
    const record={token,projectId,project,options,layer,element,frame,loading,controller:null,api:null,modal:null,background,started:Date.now()};
    const selectOpeningTab=id=>{
      record.options={...record.options,tab:id,...(id!=='photos' ? {photo:''} : {}),...(record.options.layout?.panes ? {layout:{...record.options.layout,panes:[{tab:id}]}} : {})};
      tabs.querySelectorAll('[data-tab]').forEach(button=>button.setAttribute('aria-selected',String(button.dataset.tab===id)));
    };
    const paintHeader=()=>{
      if(record.shellVisible || !records.has(token))return;
      const focused=record.options.workflow==='report' && !identity(record.project);header.classList.toggle('fm-report-workflow-header',focused);
      const metadata=root.Portal?.modules?.request?.openingHeader?.(record.project || {},record.options);
      if(!metadata){title.textContent=record.project?.title || record.project?.address || (globalThis.PlatformLanguage?.text("window-manager","project","Project") ?? "Project");return;}
      title.innerHTML=metadata.identityHtml;
      pills.innerHTML='<div class="r-project-tags">'+metadata.pillsHtml+'</div>';
      // These are the eventual controls; queue the action while the child boots.
      pills.querySelectorAll('button').forEach(button=>button.addEventListener('click',()=>{
        const selector=button.hasAttribute('data-manual-stage-trigger')?'[data-manual-stage-trigger]':'[data-header-property-type]';
        record.ready.then(()=>record.frame.contentDocument?.querySelector(selector)?.click()).catch(()=>{});
      }));
      record.frame.setAttribute('aria-label',metadata.title);
      paintTabs();
    };
    identityTrigger.onclick=()=>record.ready.then(()=>record.frame.contentDocument?.querySelector('#rProjectIdentityTrigger')?.click()).catch(()=>{});
    overview.onclick=()=>selectOpeningTab('map');
    function paintTabs(){
      if(record.shellVisible)return;
      try{
        const items=root.Portal?.modules?.request?.openingTabs?.(record.project,record.options) || [];
        if(!items.length)return;
        const flat=items.some(tab=>tab.id==='project:map');
        header.classList.toggle('flat-report-navigation',flat);
        const selected=flat ? (record.options.tab && record.options.tab!=='measurements' ? 'project:'+record.options.tab : record.options.reportView || 'standard') : record.options.tab || 'map';
        root.Portal.ProjectViewer.renderTabs(tabs,items.map(tab=>({...tab,active:tab.id===selected})),{tabClass:'fm-opening-tab',iconOnly:flat,onTabClick:tab=>{
          const projectTab=tab.id.startsWith('project:') ? tab.id.slice(8) : flat ? 'measurements' : tab.id;
          selectOpeningTab(projectTab);
          if(flat && projectTab==='measurements'){
            record.options.reportView=tab.id;
            record.ready.then(()=>record.frame.contentDocument?.querySelector('#rMeasureTabs [data-tab="'+tab.id+'"]')?.click()).catch(()=>{});
          }
          paintTabs();
        }});
        tabs.querySelectorAll('[data-tab]').forEach(button=>button.setAttribute('aria-selected',String(button.dataset.tab===selected)));
      }catch(error){console.warn('Project opening tabs unavailable',error);}
    }
    paintTabs();
    record.openingTabIds=[...tabs.querySelectorAll('[data-tab]')].map(button=>button.dataset.tab);
    record.ready = new Promise((resolve,reject)=>{record.resolveReady=resolve;record.rejectReady=reject;});
    record.ready.catch(()=>{});
    records.set(token,record);if(!background)active=record;
    record.priorityHeaderAbort=new AbortController();
    root.addEventListener('fm:priority-fields:resolved',event=>{if(event.detail?.projectId===record.projectId)paintHeader();},{signal:record.priorityHeaderAbort.signal});
    paintHeader();
    Promise.resolve(root.Portal?.modules?.request?.prepareHeader?.()).then(paintHeader).catch(()=>{});
    // Fetch the authoritative project while the isolated document boots,
    // instead of waiting for its scripts, session and commerce to finish.
    const orgId=String(root.Portal?.cfg?.userOrgId || root.Portal?.cfg?.orgId || root.__APP?.userOrgId || '').trim();
    if(orgId && /^(project|base|__optimistic)_/i.test(projectId) && root.PlatformAPI?.projects?.get){
      record.projectRead={orgId,projectId,started:Date.now(),promise:Promise.resolve().then(()=>root.PlatformAPI.projects.get(orgId,projectId)).then(result=>{
        const data=result?.document?.data;
        if(data && records.get(token)===record && !root.Portal?.ProjectStore?.hasPendingSave?.(projectId)){record.project={...record.project,...data,id:data.id || result.document.id || projectId};paintHeader();}
        return result;
      }).catch(()=>null)};
    }
    // A spare's layer is already in place: moving it would reload its document.
    if(warm)element.append(loading);
    else{element.append(frame,loading);layer.append(element);host().append(layer);}
    clearRoutePrecover();
    if(!header.classList.contains('flat-report-navigation'))root.FirstMateWindowShell?.revealTabs?.(tabs);
    attach(token,frame.contentWindow,{
      header,title,controlsHost:controls,customChrome:true,presentationModes:true,mobileFullscreen:true,allowFullscreen:false,viewportCoordinates:true,
      name:'project',label:(globalThis.PlatformLanguage?.text("window-manager","project","Project") ?? "Project"),mode:'modal',width:1200,height:800,dockWidth:900,minWidth:360,minimizedHeight:32,narrowWidth:760
    },true);

    // Project-scoped deep-link state (e.g. the Schedule tab's view, target and
    // date) is applied inside the window once its project has opened.
    record.routeParams=projectRouteParams(projectId,options);
    const boot=()=>{
      if(records.get(token)!==record)return;
      if(!warm){const url=new URL(root.location.href);url.search='';url.hash='';url.searchParams.set('projectWindow',token);frame.src=url.href;}
      // A spare that already booted opens the project once this header has painted; one still booting reports
      // ready() like a new frame.
      if(warm?.api)root.requestAnimationFrame(()=>setTimeout(()=>{if(records.get(token)===record)ready(token,warm.child,warm.api);},0));
    };
    boot();
    scheduleRetry(record,BOOT_RETRY_DELAYS[0]);
    if(background)active?.controller?.focus();
    else publishRoute(record);
    if(options.fromRoute)record.ready.catch(()=>{}).then(reopenAfterReload);
    if(camera)startCamera(record);
    // Once this window has loaded (not while it loads: the downloads would compete with it), the project is kept
    // on the device and the next open gets a spare too.
    record.ready.catch(()=>{}).then(()=>{record.loaded=true;keepOnDevice(record.projectId || projectId);scheduleSpare(1500);});
    return record;
  }
  // After a reload (GP-148) the route reopens only its own project; the other project windows that were open come
  // back too, where they were, behind it and one at a time once it has loaded (each is a whole portal document).
  let reopenPending = ownsProjectWindows;
  function reopenAfterReload(){
    if (!reopenPending) return;
    reopenPending = false;
    const routed = String(root.Portal?.routeState?.get?.().project || '');
    const queue = (root.FirstMateWindows?.reloadPlacements?.('project:') || []).map(item => item.key.slice(8)).filter(id => id && id !== routed);
    const next = () => {
      while (queue.length) {
        const projectId = queue.shift();
        if ([...records.values()].some(record => record.projectId === projectId)) continue;
        const record = open(root.Portal?.ProjectStore?.get?.(projectId) || {id:projectId}, {background:true});
        if (record?.ready) { record.ready.catch(() => {}).then(next); return; }
      }
    };
    next();
  }
  if (ownsProjectWindows && root.FirstMateWindows?.reloadPlacements?.('project:').length) {
    // A routed window starts them once it has loaded (open() above); this covers no route, or one that never opens.
    const later = () => afterPageLoad(() => setTimeout(reopenAfterReload, root.Portal?.routeState?.get?.().project ? 20000 : 1500));
    if (typeof root.PlatformCommerce?.onReady === 'function') root.PlatformCommerce.onReady(later); else later();
  }
  // A window whose document never reports ready (a request stalled while the phone slept, a script that failed to
  // load, a rolling release's 5xx) or whose project read failed reloads its own document until the project opens, as
  // a page refresh would, waiting longer each time (GP-430). Nothing tells the person to close it and try again.
  // A hidden page waits until it is seen again; a device that was offline tries at once when it is back.
  const BOOT_RETRY_DELAYS=[25000,40000,60000],FAILURE_RETRY_DELAYS=[2000,5000,15000,30000,60000];
  function scheduleRetry(record,delay){
    clearTimeout(record.timer);
    record.retryAt=Date.now()+delay;
    record.timer=setTimeout(()=>retryNow(record),delay);
  }
  function retryNow(record){
    if(records.get(record.token)!==record || record.api)return;
    if(document.hidden || root.navigator?.onLine===false)return;
    record.retries=(record.retries || 0)+1;
    reloadWindow(record);
    scheduleRetry(record,BOOT_RETRY_DELAYS[Math.min(record.retries,BOOT_RETRY_DELAYS.length-1)]);
  }
  for(const type of ['online','visibilitychange']){
    root.addEventListener(type,()=>{
      if(document.hidden)return;
      for(const record of records.values()){
        if(record.api || !record.retryAt)continue;
        // Back online: a document that has been waiting a few seconds most likely lost a request with the network.
        if(Date.now()>=record.retryAt || (type==='online' && Date.now()-(record.started || 0)>5000))retryNow(record);
      }
    });
  }
  // The opening shell covers the window again while its document boots once more.
  function showOpening(record){
    record.shellVisible=false;record.frame.style.visibility='hidden';scheduleAttention();
    if(record.childAttached)record.controller?.rebindChrome({header:record.loading.querySelector('header'),title:record.loading.querySelector('.fm-project-loading-title'),controlsHost:record.loading.querySelector('.r-window-bar-actions')});
    if(!record.loading.isConnected)record.element.append(record.loading);
    record.loading.hidden=record.controller?.state?.mode==='minimized';record.loading.classList.remove('failed');
    const status=record.loading.querySelector('[role=status]');
    if(status)status.textContent=(globalThis.PlatformLanguage?.text("window-manager","opening_project","Opening project…") ?? "Opening project…");
  }
  function reloadWindow(record){
    showOpening(record);
    record.api=null;record.childAttached=false;record.childChrome=null;record.projectRead=null;record.routeMirrorReady=false;record.started=Date.now();
    const url=new URL(root.location.href);url.search='';url.hash='';url.searchParams.set('projectWindow',record.token);
    // replace() keeps the reload out of the page's history (Back would otherwise step through the frame).
    try{record.frame.contentWindow.location.replace(url.href);}catch(_){record.frame.src=url.href;}
  }
  function accepts(token, child){
    if(spare && spare.token===token && spare.frame.contentWindow===child)return true;
    return records.get(token)?.frame.contentWindow === child;
  }
  function takeProjectRead(token, child, orgId, projectId){
    const record=records.get(token),read=record?.projectRead;
    if(!read || !accepts(token,child) || read.orgId!==orgId || read.projectId!==projectId)return null;
    record.projectRead=null;
    // This is a one-open handoff, never a cache for later refreshes or edits.
    if(Date.now()-read.started>10000)return null;
    return read.promise;
  }
  function ready(token, child, api){
    if(spare && spare.token===token && spare.frame.contentWindow===child && !records.has(token)){spare.api=api;spare.child=child;spare.document=child.document;return;}
    const record=records.get(token);if(!record || !accepts(token,child) || record.api)return;
    record.api=api;clearTimeout(record.timer);
    const relayUp=type=>()=>root.dispatchEvent(new CustomEvent(type,{detail:{redraw:true,fromProjectWindow:token}}));
    child.addEventListener('fm:project-agent:state',event=>{const live=event.detail?.voice || event.detail?.pending || event.detail?.pinned;const icon=record.minimizedBar?.querySelector('i');if(icon){icon.className=live?'fas fa-headset':'fas fa-folder-open';icon.title=live?'Agent conversation active':'';icon.setAttribute('aria-label',live?'Agent conversation active':(globalThis.PlatformLanguage?.text("window-manager","project","Project") ?? "Project"));}});
    child.addEventListener('fm:projects:refresh',relayUp('fm:projects:refresh'));
    child.addEventListener('fm:calendar:refresh',relayUp('fm:calendar:refresh'));
    child.addEventListener('fm:project-schedule:changed',relayUp('fm:calendar:refresh'));
    child.document.addEventListener('pointerdown',()=>{active=record;record.background=false;record.controller?.focus();publishRoute(record);scheduleAttention();},true);
    child.addEventListener('fm:route-state:updated',event=>mirrorRouteFromWindow(record,event.detail));
    // Back inside the window (also how a panel closes there) changes its address without that event.
    child.addEventListener('popstate',()=>mirrorRouteFromWindow(record,{route:child.Portal?.navigation?.read?.() || {},changedKeys:PROJECT_SCOPED_ROUTE_KEYS}));
    const openedTab=record.options.tab || '';
    Promise.resolve(record.project ? api.openProject(record.project,{...record.options,fromRoute:false}) : api.open(null,record.options)).then(result=>{
      applyRouteParams(record,record.routeParams);record.routeMirrorReady=true;
      try{ mirrorRouteFromWindow(record,{route:child.Portal?.navigation?.read?.() || {},changedKeys:PROJECT_SCOPED_ROUTE_KEYS}); }catch(_){}
      // A tab picked in the opening header while the project loaded.
      if(record.project && (record.options.tab || '')!==openedTab && records.has(token))Promise.resolve(api.openProject(record.project,{tab:record.options.tab,fromRoute:false})).catch(()=>{});
      record.resolveReady(result);
      // Keyboard focus follows the window that just opened, so Escape and
      // keyboard navigation reach it without a click inside first.
      if(active===record && records.has(token) && record.controller?.state?.mode!=='minimized'){try{record.frame.focus({preventScroll:true});child.focus();}catch(_){}}
    }).catch(error=>{
      if(!records.has(token))return;
      // Anything but a project that is gone or refused opens again by itself (GP-430).
      const status=Number(error?.cause?.status ?? error?.status);
      const refused=status>=400 && status<500 && ![408,425,429].includes(status);
      if(error?.code!=='project_not_found' && !refused){
        console.warn('Project workspace could not finish loading; retrying',error);
        record.api=null;showOpening(record);
        scheduleRetry(record,FAILURE_RETRY_DELAYS[Math.min(record.retries || 0,FAILURE_RETRY_DELAYS.length-1)]);
        return;
      }
      record.rejectReady(error);
      console.warn('Project workspace could not finish loading',error);
      record.controller?.rebindChrome({header:record.loading.querySelector('header'),title:record.loading.querySelector('.fm-project-loading-title'),controlsHost:record.loading.querySelector('.r-window-bar-actions')});
      record.element.append(record.loading);
      record.loading.hidden=false;record.loading.classList.add('failed');
      // A link to a project that cannot be read says so; the window holds no stand-in ("New Project") that could be saved.
      const unreadable=['project_not_found','project_load_failed'].includes(error?.code);
      if(unreadable){const title=record.loading.querySelector('.fm-project-loading-title');if(title)title.textContent=(globalThis.PlatformLanguage?.text("window-manager","project","Project") ?? "Project");}
      record.loading.querySelector('[role=status]').textContent=unreadable && error?.message ? error.message : 'Unable to load this project. Close this window and try again.';
    });
  }
  function attach(token, child, options, loadingShell=false){
    const record=records.get(token);if(!record || !accepts(token,child))throw Error('Unknown project window');
    if(record.childAttached)throw Error('Project workspace already attached');
    if(!loadingShell)record.childAttached=true;
    child.FirstMateWindows?.ensureStyles?.();
    record.minimizedBar?.remove();
    const bar=document.createElement('div');bar.className='fm-project-minimized-bar';bar.hidden=true;
    const title=document.createElement('button');title.type='button';title.className='fm-project-minimized-title';title.innerHTML='<i class="fas fa-folder-open" aria-hidden="true"></i><span></span>';
    const restore=document.createElement('button');restore.type='button';restore.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("window-manager","restore_project","Restore project") ?? "Restore project"));restore.innerHTML='<i class="fas fa-window-restore" aria-hidden="true"></i>';
    const dismiss=document.createElement('button');dismiss.type='button';dismiss.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("window-manager","close_project","Close project") ?? "Close project"));dismiss.innerHTML='<i class="fas fa-xmark" aria-hidden="true"></i>';
    title.onclick=restore.onclick=()=>{active=record;record.background=false;record.controller.restore();publishRoute(record);scheduleAttention();};dismiss.onclick=()=>close(token);bar.append(title,restore,dismiss);record.element.append(bar);record.minimizedBar=bar;
    // The bar shows the project's name; its contact and address are in the tooltip, under a divider (GP-153).
    record.paintMinimizedLabel=()=>{
      const source=options.title,name=(source?.querySelector('strong')?.textContent || source?.textContent || record.frame.getAttribute('aria-label') || '').trim();
      bar.querySelector('span').textContent=name;
      root.FirstMateWindows?.minimizedTooltip?.(title,{name,detail:[...(source?.querySelectorAll('.r-project-identity-secondary') || [])].map(node=>node.textContent)});
    };
    function placement(state,notify=true){
      const minimized=state.mode==='minimized';bar.hidden=!minimized;
      record.loading.hidden=minimized;
      if(loadingShell && notify)record.userPlacement=true;
      record.paintMinimizedLabel();
      if(!minimized){record.frame.style.width='100%';record.frame.style.height='100%';}
      clearRoutePrecover();
      record.frame.style.visibility=minimized || !record.shellVisible?'hidden':'visible';
      sync(record);scheduleAttention();if(notify)options.onChange?.(state);
      child.dispatchEvent(new child.CustomEvent('fm:project-window:placement',{detail:{mode:state.mode}}));
    }
    const controllerOptions={...options,element:record.element,host:host(),stackElement:record.layer,contentTarget:document.getElementById('mainPanels'),nativeModalLayout:false,titleMenu:false,animateGeometry:true,
      topInset:()=>document.getElementById('platformTopbar')?.offsetHeight || 0,
      onBeforeModeChange:({mode})=>{if(mode==='minimized'){record.frame.style.width=record.frame.clientWidth+'px';record.frame.style.height=record.frame.clientHeight+'px';}},
      onClose:()=>close(token),onChange:placement,
      // An agent at work in the project (GP-382): its dots go beside the name on this bar.
      activityAnchor:()=>title,
      // A reload puts the window back where it was (GP-148).
      restoreKey:()=>record.projectId ? 'project:'+record.projectId : ''
    };
    // The child's header is hidden until setVisible(true): while the opening shell shows, the window's controls (its
    // close X above all) stay in the opening header, so a window that is still loading can be closed at once (GP-653).
    const loadingChrome=()=>({header:record.loading.querySelector('header'),title:record.loading.querySelector('.fm-project-loading-title'),controlsHost:record.loading.querySelector('.r-window-bar-actions')});
    if(!loadingShell)record.childChrome={header:options.header,title:options.title,controlsHost:options.controlsHost};
    if(record.controller)record.controller.rebindChrome(record.shellVisible ? controllerOptions : {...controllerOptions,...loadingChrome()});
    else{
      record.controller=root.FirstMateWindows.attach(controllerOptions);
      // The document's own opening mode must not undo it.
      if(record.controller.state.restored)record.userPlacement=true;
    }
    placement(record.controller.state,false);
    // attach() runs while the child is still building its shell and CSS.
    // Only setVisible(true), at the end of open(), may expose that document.
    return {
      get state(){return record.controller.state;},
      setMode(mode,opts){if(!record.shellVisible && record.userPlacement)return;record.controller.setMode(mode,opts);if(opts?.silent)placement(record.controller.state,false);},
      setVisible(value){
        if(value && !record.shellVisible){
          // The embedded shell has its own ready state; unrelated credits
          // refreshes must not put the portal's boot cover above it.
          child.document.body.classList.remove('platform-booting');
          child.document.getElementById('fmPlatformBootCover')?.remove();
          record.shellVisible=true;record.priorityHeaderAbort?.abort();
          if(record.childChrome)record.controller.rebindChrome(record.childChrome);
          record.loading.remove();
          child.FirstMateWindowShell?.revealTabs?.(child.document.getElementById('rProjectViewerTabs'),record.openingTabIds);
        }
        record.controller.setVisible(value);placement(record.controller.state);
        if(value && record.background && active && active!==record && records.has(active.token)){active.controller?.focus();scheduleAttention();}
      },
      refresh(){record.controller.refresh();},focus(){active=record;record.controller.focus();scheduleAttention();},restore(){record.controller.restore();}
    };
  }
  function update(token, data){const record=records.get(token);if(!record)return;if(data.projectId)record.projectId=data.projectId;if(data.title){record.frame.setAttribute('aria-label',data.title);record.element.setAttribute('aria-label',data.title);record.paintMinimizedLabel?.();const loadingTitle=record.loading.querySelector('.fm-project-loading-title');if(loadingTitle && !loadingTitle.querySelector('strong'))loadingTitle.textContent=data.title;}}
  function headerState(token,child){return accepts(token,child) ? root.Portal?.modules?.request?.headerState?.() : null;}
  async function openContact(token,child,contact,options={}){
    if(!accepts(token,child))throw Error('Unknown project window');
    if(!root.Portal?.modules?.contacts?.open)await import(contactsModuleUrl);
    if(!accepts(token,child))return;
    if(!root.Portal?.modules?.contacts?.open)throw Error('Contacts could not be opened.');
    await root.Portal.modules.contacts.open(contact,options);
    if(accepts(token,child))close(token);
  }
  // What is open, for the agent navigator (docs/architecture/agent-navigation.md): read-only views of each window.
  // minimize() is the window's own minimize (its animation included); the navigator presses the visible button when
  // it can and falls back to this.
  function list(){
    return [...records.values()].map(record=>Object.freeze({
      token:record.token,projectId:record.projectId,active:active===record,loaded:!!record.api,
      get mode(){return record.controller?.state?.mode || 'modal';},
      element:record.element,frame:record.frame,ready:record.ready,
      minimize(){record.controller?.setMode('minimized');},
      restore(){active=record;record.background=false;record.controller?.restore();record.controller?.focus();publishRoute(record);scheduleAttention();}
    }));
  }
  root.FirstMateProjectWindows={openContact,headerState,open,close,closed,ready,attach,accepts,update,takeProjectRead,list,get active(){return active;},get size(){return records.size;}};
})(window);
