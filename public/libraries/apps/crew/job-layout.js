/* public/libraries/apps/crew/job-layout.js
 * The crew job view (docs/architecture/project-overview.md "The crew job view"): the crew Visit tab, drawn from a
 * layout of tiles the server resolves for this job (GET /crew/projects/:id/job-layout; one an administrator set for the
 * person, else the organization's, else the platform's, by board). The layout is data an administrator's agent changes
 * (job-view.layout.save); an open job view hears the change on the realtime topic `overview.layout` (surface crew_job)
 * and redraws at once. The person never changes it.
 *
 * The home fits one phone screen with no scrolling: tiles are small, listed in order of relevance, and the fit pass
 * folds the last rows of the least relevant tiles (then whole tiles) until it fits; what is folded is one tap away on
 * its tab. Tile kinds are the ones platform/overview/layout.ts names for the crew_job surface. Every tile hides when it
 * has nothing to show, and a tile shows only at the visit stages it lists (scheduled, en_route, on_site, completed).
 * Exposes window.FirstMateCrewJob.mount(root, context) -> { destroy, activate, deactivate, setActive, reload }.
 */
(function(){
  // Scheduled work reads in the company's time zone, not the device's (platform-scheduling/company-time.js).
  const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;
  const clean = (value) => String(value ?? '').trim();
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const arr = (value) => Array.isArray(value) ? value : [];
  const esc = (value) => clean(value).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const first = (...values) => { for (const value of values) { const text = clean(value); if (text) return text; } return ''; };
  const fill = (text, values = {}) => String(text).replace(/\{(\w+)\}/g, (_, key) => values[key] ?? '');
  const T = (key, fallback, values) => globalThis.PlatformLanguage?.text?.('crew', key, fallback, values) ?? fill(fallback, values);
  const H = (key, fallback, values) => esc(T(key, fallback, values));
  const orgId = (context) => clean(context.organizationId || context.orgId || window.__APP?.userOrgId || window.__APP?.orgId);
  const projectId = (context) => clean(context.project?.id || context.projectId || context.entityId);
  const eventId = (context) => clean(context.event?.id || context.project?.event?.id || context.project?.schedule?.event_id);
  const userId = (context) => clean(window.FirstMateCrew?.userId?.(context) || context.currentUser?.id || window.__APP?.userId);
  const locale = () => globalThis.PlatformLanguage?.formatLocale?.('en-US') || undefined;
  const timeText = (value) => { const date = new Date(clean(value)); return Number.isFinite(date.getTime()) ? date.toLocaleTimeString(locale(), { hour:'numeric', minute:'2-digit' }) : ''; };
  const dayText = (value) => { const date = new Date(clean(value)); return Number.isFinite(date.getTime()) ? date.toLocaleDateString(locale(), { weekday:'short', month:'short', day:'numeric' }) : ''; };
  const isToday = (value) => { const date = new Date(clean(value)); return Number.isFinite(date.getTime()) && date.toDateString() === new Date().toDateString(); };
  const duration = (ms) => { const minutes = Math.max(0, Math.floor(ms / 60000)); const h = Math.floor(minutes / 60); return h ? T('cjl_hours_minutes', '{h}h {m}m', { h, m: String(minutes % 60).padStart(2, '0') }) : T('cjl_minutes', '{m} min', { m: minutes }); };

  /** The street line of an address: "123 Main St" from "123 Main St, Springfield, OH 45501". */
  function shortAddress(address){
    const parts = clean(address).split(',').map(clean).filter(Boolean);
    return parts.length > 1 ? parts[0] : clean(address);
  }
  function cityLine(address){
    const parts = clean(address).split(',').map(clean).filter(Boolean);
    return parts.length > 1 ? parts.slice(1).join(', ').replace(/,?\s*(USA|United States)$/i, '') : '';
  }
  /** Directions in the phone's own maps app: Apple Maps on an iPhone, the Android chooser, else Google Maps. */
  function directionsUrl(address, lat, lng){
    const point = Number(lat) && Number(lng) ? `${Number(lat)},${Number(lng)}` : '';
    const target = encodeURIComponent(point || address);
    const ua = navigator.userAgent || '';
    if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return `https://maps.apple.com/?daddr=${target}`;
    if (/Android/i.test(ua)) return `geo:${point || '0,0'}?q=${target}`;
    return `https://www.google.com/maps/dir/?api=1&destination=${target}`;
  }
  const dial = (phone) => clean(phone).replace(/[^0-9+]/g, '');

  /** The visit's stage, from its saved state: scheduled, en_route, on_site or completed. */
  function visitStage(visit){
    const event = obj(visit?.event);
    const state = obj(visit?.state);
    if (clean(event.status) === 'completed' || clean(state.completed_at) || clean(state.status) === 'completed') return 'completed';
    if (clean(state.arrived_at)) return 'on_site';
    if (clean(state.en_route_at)) return 'en_route';
    return 'scheduled';
  }
  const STAGE_LABEL = {
    scheduled: () => T('cjl_stage_scheduled', 'Scheduled'),
    en_route: () => T('cjl_stage_en_route', 'On the way'),
    on_site: () => T('cjl_stage_on_site', 'On site'),
    completed: () => T('cjl_stage_completed', 'Completed')
  };

  function css(){
    if (document.getElementById('crew_job_layout_css')) return;
    const style = document.createElement('style');
    style.id = 'crew_job_layout_css';
    style.textContent = `
.cjl{height:100%;min-height:0;overflow:hidden auto;-webkit-overflow-scrolling:touch;background:var(--fm-bg,#f4f7fb);color:var(--fm-text,#101828);container-type:inline-size}
.cjl *{box-sizing:border-box}
.cjl-grid{display:flex;flex-direction:column;gap:8px;width:min(860px,100%);height:100%;min-height:100%;margin:0 auto;padding:10px 10px calc(10px + env(safe-area-inset-bottom))}
.cjl-tile{min-width:0;flex:none}.cjl-tile:empty,.cjl-tile[data-cjl-folded],.cjl [data-cjl-fold][data-cjl-folded]{display:none}
.cjl-tile.cjl-bottom{margin-top:auto}
@container (min-width:640px){.cjl-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-content:start;height:auto;padding:14px}.cjl-tile[data-cjl-kind="checklists"]{min-height:0}.cjl-cl-items{max-height:340px}.cjl-tile.w2{grid-column:1/-1}.cjl-tile.cjl-bottom{margin-top:0}}
.cjl-card{border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);padding:10px 12px;min-width:0}
.cjl-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px}
.cjl-card-head h3{margin:0;font-size:13px;font-weight:850;color:var(--fm-text,#101828)}
.cjl-card-head small{color:var(--fm-text-3,#667085);font-size:12px;font-weight:750}
.cjl-more{border:0;background:none;color:var(--primary-readable,var(--primary,#1769aa));font:inherit;font-size:12px;font-weight:850;padding:2px 0;cursor:pointer;white-space:nowrap}
.cjl-more[hidden]{display:none}
.cjl-muted{color:var(--fm-text-3,#667085);font-size:13px;line-height:1.4;margin:0}
.cjl-head{display:grid;gap:6px}
.cjl-addr{display:flex;align-items:center;gap:10px;min-height:44px;padding:6px 12px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);text-decoration:none}
.cjl-addr i{color:var(--primary-readable,var(--primary,#1769aa));font-size:17px;flex:none}
.cjl-addr span{display:grid;min-width:0;flex:1}
.cjl-addr strong{font-size:15px;font-weight:850;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cjl-addr small{color:var(--fm-text-3,#667085);font-size:12px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cjl-addr em{font-style:normal;color:var(--primary-readable,var(--primary,#1769aa));font-size:12px;font-weight:850;flex:none}
.cjl-contact{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px}
.cjl-phone,.cjl-sms{display:flex;align-items:center;gap:10px;min-height:44px;padding:6px 12px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);text-decoration:none;font-size:15px;font-weight:800;font-variant-numeric:tabular-nums}
.cjl-phone i,.cjl-sms i{color:var(--primary-readable,var(--primary,#1769aa));font-size:16px}
.cjl-sms{font-size:13px}
.cjl-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.cjl-pill{display:inline-flex;align-items:center;gap:6px;min-height:24px;padding:0 9px;border-radius:999px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054);font-size:12px;font-weight:800;white-space:nowrap}
.cjl-pill.on_site,.cjl-pill.en_route{background:var(--fm-info-soft,#eff8ff);color:var(--fm-info,#175cd3)}
.cjl-pill.completed,.cjl-pill.on_time{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}
.cjl-pill.late{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
.cjl-pill.early{background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708)}
.cjl-actions{display:grid;grid-template-columns:repeat(auto-fit,minmax(72px,1fr));gap:8px}
.cjl-act{min-height:52px;display:flex;align-items:center;justify-content:center;gap:8px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:14px;font-weight:850;text-decoration:none;padding:8px;cursor:pointer;text-align:center}
.cjl-act i{font-size:16px;color:var(--primary-readable,var(--primary,#1769aa))}
.cjl-act.primary{background:var(--primary,#1769aa);border-color:var(--primary,#1769aa);color:var(--on-primary,#fff);font-size:16px}
.cjl-act.primary i{color:var(--on-primary,#fff)}
.cjl-act:disabled{opacity:.55}
.cjl-stages-bar{display:flex;gap:4px;margin:0;padding:0;list-style:none}
.cjl-stage{flex:1 1 0;min-width:0;display:flex;flex-direction:column;gap:5px;font-size:11px;font-weight:800;color:var(--fm-text-muted,#667085);text-align:center}
.cjl-stage::before{content:"";height:6px;border-radius:999px;background:var(--fm-border,#e4e7ec)}
.cjl-stage.done::before{background:var(--primary,#1769aa)}
.cjl-stage.current{color:var(--fm-text,#101828)}.cjl-stage.current::before{background:color-mix(in srgb,var(--primary,#1769aa) 45%,var(--fm-border,#e4e7ec))}
.cjl-stage span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cjl-stage-now{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.cjl-stage-now strong{font-size:15px}
.cjl-stage-buttons{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.cjl-stage-done{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.cjl-stage-chip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--fm-border,#e4e7ec);border-radius:999px;background:var(--fm-surface-muted,#f9fafb);color:var(--fm-text,#101828);font:inherit;font-size:12px;font-weight:750;padding:5px 10px;cursor:pointer}
.cjl-stage-chip i{color:var(--primary-readable,var(--primary,#1769aa))}
.cjl-buttons:empty{display:none}
.cjl-buttons>app-slot{width:100%}
.cjl-act b{font-variant-numeric:tabular-nums}
.cjl-rows{display:grid;gap:4px}
.cjl-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:30px;padding:4px 0;border-top:1px solid var(--fm-border,#e4e7ec)}
.cjl-row:first-child{border-top:0}
.cjl-row span{color:var(--fm-text-3,#667085);font-size:12px;font-weight:750;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cjl-row strong{font-size:14px;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.cjl-eta{display:grid;gap:2px;margin-top:4px;padding:8px 10px;border-radius:10px;background:var(--fm-surface-2,#f8fafc)}
.cjl-eta-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.cjl-eta small{font-size:12px;font-weight:650;opacity:.85}
.cjl-eta.late{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
.cjl-eta.early{background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708)}
.cjl-eta-top>span:first-child{font-size:12px;font-weight:800}
.cjl-eta strong{font-size:16px;margin-left:4px;font-variant-numeric:tabular-nums}
.cjl-bar{height:5px;border-radius:99px;background:var(--fm-surface-3,#eaecf0);overflow:hidden;margin:2px 0 4px}
.cjl-bar span{display:block;height:100%;background:var(--primary,#1769aa);border-radius:inherit}
/* Checklists: one slide per checklist, swiped sideways (native scroll snap); each slide's items scroll inside the tile,
   which takes the screen's spare height and never makes the page scroll. */
.cjl-tile[data-cjl-kind="checklists"]:not([data-cjl-folded]):not(:empty){flex:1 1 auto;min-height:0;display:flex;flex-direction:column}
.cjl-cl{flex:1;min-height:0;display:flex;flex-direction:column;padding-bottom:6px}
.cjl-cl .cjl-card-head{margin-bottom:4px}
.cjl-cl-dots{display:flex;align-items:center;gap:2px}
.cjl-cl-dot{width:22px;height:22px;border:0;background:none;padding:0;display:grid;place-items:center;cursor:pointer}
.cjl-cl-dot::before{content:"";width:7px;height:7px;border-radius:99px;background:var(--fm-border-strong,#d0d5dd);transition:width .15s,background-color .15s}
.cjl-cl-dot[aria-current="true"]::before{width:18px;background:var(--primary,#1769aa)}
.cjl-cl-track{flex:1;min-height:0;display:flex;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;overscroll-behavior-x:contain;scrollbar-width:none;gap:12px}
.cjl-cl-track::-webkit-scrollbar{display:none}
.cjl-cl-slide{flex:0 0 100%;min-width:0;min-height:0;display:flex;flex-direction:column;scroll-snap-align:start;scroll-snap-stop:always}
.cjl-cl-top{display:flex;align-items:baseline;gap:8px;min-width:0}
.cjl-cl-top strong{font-size:15px;font-weight:850;min-width:0;flex:1;overflow-wrap:anywhere}
.cjl-cl-top small{color:var(--fm-text-3,#667085);font-size:12px;font-weight:750;white-space:nowrap}
.cjl-cl-open{border:0;background:none;padding:2px 0;font:inherit;font-size:12px;font-weight:850;color:var(--primary-readable,var(--primary,#1769aa));cursor:pointer;white-space:nowrap}
.cjl-cl-items{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;position:relative}
.cjl-cl-items.cjl-fade-end{-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 24px),transparent);mask-image:linear-gradient(to bottom,#000 calc(100% - 24px),transparent)}
.cjl-cl-items.cjl-fade-start{-webkit-mask-image:linear-gradient(to bottom,transparent,#000 12px);mask-image:linear-gradient(to bottom,transparent,#000 12px)}
.cjl-cl-items.cjl-fade-start.cjl-fade-end{-webkit-mask-image:linear-gradient(to bottom,transparent,#000 24px,#000 calc(100% - 24px),transparent);mask-image:linear-gradient(to bottom,transparent,#000 24px,#000 calc(100% - 24px),transparent)}
.cjl-cl-more{display:flex;justify-content:center;align-items:center;gap:6px;min-height:20px;color:var(--fm-text-3,#667085);font-size:11px;font-weight:800}
.cjl-cl-more[hidden]{display:none}
.cjl-cl .cjl-check span{white-space:normal;overflow-wrap:anywhere}
.cjl-check.done{cursor:default;color:var(--fm-text-3,#667085)}
.cjl-check.done span{text-decoration:line-through}
.cjl-check.done i{background:var(--primary,#1769aa);border-color:var(--primary,#1769aa);color:var(--on-primary,#fff)}
.cjl-check,.cjl-todo{width:100%;display:flex;align-items:center;gap:10px;border:0;border-top:1px solid var(--fm-border,#e4e7ec);background:none;color:var(--fm-text,#101828);font:inherit;font-size:14px;text-align:left;padding:6px 0;min-height:40px;cursor:pointer}
.cjl-check:first-child,.cjl-todo:first-child{border-top:0}
.cjl-check i,.cjl-tick i{width:24px;height:24px;flex:none;display:grid;place-items:center;border:2px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;color:transparent;font-size:12px}
.cjl-check:disabled,.cjl-tick:disabled{opacity:.6}
.cjl-check span,.cjl-todo-text{min-width:0;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cjl-todo{cursor:default}
.cjl-tick{border:0;background:none;padding:0;cursor:pointer;flex:none;min-width:32px;min-height:32px;display:grid;place-items:center}
.cjl-todo-text{border:0;background:none;padding:0;font:inherit;color:inherit;text-align:left;font-weight:700}
.cjl-todo-text small{display:block;color:var(--fm-text-3,#667085);font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis}
button.cjl-todo-text{cursor:pointer}
.cjl-todo .fa-chevron-right{color:var(--fm-text-3,#667085);font-size:12px;flex:none}
.cjl-flag{color:var(--fm-warning,#b54708);font-size:11px;margin-right:6px}
.cjl-pins{display:grid}
.cjl-pin{border-top:1px solid var(--fm-border,#e4e7ec);padding:6px 0}
.cjl-pin:first-child{border-top:0;padding-top:0}
.cjl-pin-text{margin:0;font-size:14px;line-height:1.4;color:var(--fm-text,#101828);white-space:pre-wrap;overflow-wrap:anywhere}
.cjl-pin:not(.open) .cjl-pin-text{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.cjl-pin[data-cjl-lines="2"]:not(.open) .cjl-pin-text{-webkit-line-clamp:2}
.cjl-pin[data-cjl-lines="1"]:not(.open) .cjl-pin-text{-webkit-line-clamp:1}
.cjl-pin-meta{display:flex;align-items:center;gap:8px;margin-top:2px;color:var(--fm-text-3,#667085);font-size:12px;font-weight:700}
.cjl-pin-meta i{color:var(--primary-readable,var(--primary,#1769aa));font-size:11px}
.cjl-pin-meta span{min-width:0;flex:1}
.cjl-pin-toggle{border:0;background:none;padding:0;font:inherit;font-size:12px;font-weight:850;color:var(--primary-readable,var(--primary,#1769aa));cursor:pointer;flex:none}
.cjl-pin-toggle[hidden]{display:none}
.cjl-photos{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.cjl-photos img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;display:block;background:var(--fm-surface-3,#f2f4f7)}
.cjl-photo-add{display:flex;align-items:center;justify-content:center;gap:8px;min-height:40px;width:100%;border:1px dashed var(--fm-border-strong,#d0d5dd);border-radius:10px;background:none;color:var(--fm-text-2,#344054);font:inherit;font-size:13px;font-weight:800;cursor:pointer}
.cjl-photo-add i{color:var(--primary-readable,var(--primary,#1769aa))}
.cjl-visit{border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;overflow:hidden;background:var(--fm-surface,#fff)}
.cjl-widget fm-platform-widget{display:block;min-height:140px}
.cjl-state{display:grid;place-items:center;min-height:50vh;color:var(--fm-text-3,#667085);text-align:center;padding:24px}
.cjl-state.cjl-state-inline{min-height:0;padding:28px 0}
`;
    document.head.appendChild(style);
  }

  function mount(root, context = {}, options = {}){
    css();
    let destroyed = false;
    let active = context.active !== false;
    let layoutAnswer = null;
    let visit = null;
    let project = { ...obj(context.project) };
    const facts = { todos: null, pinned: null, checklists: null, materials: null, photos: null };
    const loading = new Set();
    let visitHandle = null;
    let stopRealtime = null;
    let ticker = null;
    const api = () => window.CrewAPI?.projects;
    const oid = orgId(context);
    const pid = projectId(context);

    root.innerHTML = `<div class="cjl"><div class="cjl-state"><div><div class="fm-visit-spinner"></div><strong>${H('cjl_loading', 'Loading this job')}</strong></div></div></div>`;
    const shell = root.firstElementChild;

    const row = () => window.FirstMateCrew?.projectFields?.(project) || { address: clean(project.address), customer: clean(project.customer_name), phone: clean(project.customer_phone), notes: clean(project.notes), title: clean(project.title) };
    const visitContext = () => obj(visit?.integrations?.visit_context);
    const customerName = () => first(visitContext().customer_name, row().customer, project.customer_name, row().title);
    const customerPhone = () => first(visitContext().customer_phone, row().phone, project.customer_phone);
    const address = () => first(row().address, project.address, visit?.project?.address);
    const stage = () => visitStage(visit);
    const event = () => obj(visit?.event);
    const steps = () => arr(visit?.workflow?.steps);

    function applyHeaderIdentity(){
      if (!active || destroyed) return;
      const name = customerName();
      if (name || address()) context.setHeaderIdentity?.({ ownerTab: clean(context.activeTab || 'crew_overview'), title: name || shortAddress(address()), subtitle: name ? '' : cityLine(address()) });
    }

    function openTab(tab){
      const host = context.projectWorkspace || context.host;
      if (typeof host?.setActivePreviewTab === 'function') host.setActivePreviewTab(tab);
      else if (typeof window.setActivePreviewTab === 'function') window.setActivePreviewTab(tab, { history: 'push', source: 'project-tab' });
      else window.Portal?.modules?.request?.openProject?.({ ...project, id: pid }, { tab });
    }

    // ---- tiles

    const tileStages = (tile) => arr(tile.stages).length ? arr(tile.stages) : arr(obj(layoutAnswer?.tile_stages)[tile.tile]);
    const shows = (tile) => { const stages = tileStages(tile); return !stages.length || stages.includes(stage()); };

    /** A visit has a time of day only when it was scheduled at one (the server's rule); an all-day visit is a date. */
    const specificTime = (ev) => ev.all_day === false || clean(ev.schedule_granularity).toLowerCase() === 'time';
    const localDay = (value) => { const date = new Date(clean(value)); return Number.isFinite(date.getTime()) ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` : ''; };
    /** The visit's first and last calendar day, YYYY-MM-DD in this device's zone. An all-day visit keeps its stored dates. */
    function visitDays(){
      const ev = event();
      const startDate = clean(ev.start_date).slice(0, 10);
      if (startDate) return [startDate, clean(ev.end_date).slice(0, 10) || startDate];
      const start = clean(ev.start_at);
      if (!start) return ['', ''];
      if (!specificTime(ev)) { const day = start.slice(0, 10); const end = clean(ev.end_at).slice(0, 10); return [day, end && end >= day ? end : day]; }
      const end = clean(ev.end_at) ? localDay(new Date(Date.parse(ev.end_at) - 1).toISOString()) : '';
      return [localDay(start), end && end >= localDay(start) ? end : localDay(start)];
    }
    /** "I've arrived" belongs to the visit's day (or a visit already under way), not to a job two days out. */
    function onVisitDay(){
      if (['en_route', 'on_site'].includes(stage())) return true;
      const [startDay, endDay] = visitDays();
      if (!startDay) return true;
      const today = localDay(new Date().toISOString());
      return startDay <= today && today <= endDay;
    }
    const dayLabel = (day) => day === localDay(new Date().toISOString()) ? T('cjl_today', 'Today') : dayText(`${day}T12:00:00`);
    const when = () => {
      const ev = event();
      const windowStart = clean(ev.arrival_window_start_at);
      const windowEnd = clean(ev.arrival_window_end_at);
      const range = (start, end) => `${timeText(start)}${end && end !== start ? `–${timeText(end)}` : ''}`;
      if (windowStart) return `${dayLabel(localDay(windowStart))} · ${range(windowStart, windowEnd)}`;
      const [startDay, endDay] = visitDays();
      if (!startDay) return '';
      if (specificTime(ev) && clean(ev.start_at)) return `${dayLabel(startDay)} · ${range(clean(ev.start_at), clean(ev.end_at))}`;
      const days = endDay && endDay !== startDay ? `${dayLabel(startDay)}–${dayLabel(endDay)}` : dayLabel(startDay);
      return `${days} · ${T('cjl_all_day', 'All day')}`;
    };
    /** Where and who: the street (opens the phone's maps app) and the customer's phone (call through FirstMate, or text). The name is in the window's title. */
    function headerTile(){
      const where = address();
      const phone = customerPhone();
      const name = customerName();
      const current = stage();
      const at = when();
      const addr = where ? `<a class="cjl-addr" href="${esc(directionsUrl(where, visit?.project?.lat ?? project.lat, visit?.project?.lng ?? project.lng))}" target="_blank" rel="noopener" data-cjl-directions><i class="fa-solid fa-location-dot"></i><span><strong>${esc(shortAddress(where))}</strong>${cityLine(where) ? `<small>${esc(cityLine(where))}</small>` : ''}</span><em>${H('cjl_map', 'Map')}</em></a>` : '';
      const contact = phone ? `<div class="cjl-contact"><a class="cjl-phone" href="tel:${esc(dial(phone))}" data-fm-customer-call="${esc(phone)}" data-project-id="${esc(pid)}" data-customer-name="${esc(name)}"><i class="fa-solid fa-phone"></i>${esc(phone)}</a><a class="cjl-sms" href="sms:${esc(dial(phone))}" aria-label="${H('cjl_text', 'Text')}"><i class="fa-solid fa-comment-sms"></i>${H('cjl_text', 'Text')}</a></div>` : '';
      const meta = at || visit?.event ? `<div class="cjl-meta">${at ? `<span class="cjl-pill"><i class="fa-regular fa-clock"></i>${esc(at)}</span>` : ''}${visit?.event ? `<span class="cjl-pill ${esc(current)}">${esc(STAGE_LABEL[current]())}</span>` : ''}</div>` : '';
      return addr || contact || meta ? `<div class="cjl-head">${addr}${contact}${meta}</div>` : '';
    }

    /** This person's time on the job: the visit timer an "I've arrived" press (or their location) started. */
    function myTimer(){
      const timers = obj(visit?.state?.timers);
      return obj(timers[userId(context)]);
    }
    const stepFor = (predicate) => steps().find(predicate);
    const arriveStep = () => stepFor((step) => clean(step.action?.transition) === 'arrived');
    const completeStep = () => stepFor((step) => clean(step.kind) === 'complete' || clean(step.action?.transition) === 'completed');
    const arrivedAt = () => first(myTimer().arrived_at, visit?.state?.arrived_at);

    /** The visit's buttons: I've arrived (records the arrival and can clock the person in), then time on the job and Complete. */
    function actionsTile(tile){
      const wanted = arr(obj(tile.config).buttons);
      const order = wanted.length ? wanted : ['time', 'complete'];
      const phone = customerPhone();
      const where = address();
      const name = customerName();
      const current = stage();
      // The visit tile, or the stages tile, has the arrival and completion as its own buttons.
      const visitShown = !!visit?.configured && arr(layoutAnswer?.layout?.tiles).some((entry) => (entry.tile === 'visit' || entry.tile === 'stages') && shows(entry));
      const buttons = order.map((kind) => {
        if (kind === 'directions' && where) return `<a class="cjl-act" href="${esc(directionsUrl(where, visit?.project?.lat ?? project.lat, visit?.project?.lng ?? project.lng))}" target="_blank" rel="noopener"><i class="fa-solid fa-diamond-turn-right"></i>${H('cjl_directions', 'Directions')}</a>`;
        if (kind === 'call' && phone) return `<a class="cjl-act" href="tel:${esc(dial(phone))}" data-fm-customer-call="${esc(phone)}" data-project-id="${esc(pid)}" data-customer-name="${esc(name)}"><i class="fa-solid fa-phone"></i>${H('cjl_call', 'Call')}</a>`;
        if (kind === 'text' && phone) return `<a class="cjl-act" href="sms:${esc(dial(phone))}"><i class="fa-solid fa-comment-sms"></i>${H('cjl_text', 'Text')}</a>`;
        if (kind === 'time' && visit?.configured && current !== 'completed') {
          const timer = myTimer();
          if (clean(timer.arrived_at) && !clean(timer.left_at)) return `<div class="cjl-act" role="timer" aria-live="off"><i class="fa-solid fa-stopwatch"></i><b data-cjl-elapsed="${esc(timer.arrived_at)}">${esc(duration(Date.now() - Date.parse(timer.arrived_at)))}</b></div>`;
          const arrive = arriveStep();
          if (arrive && !arrive.completed && !arrivedAt() && !visitShown && onVisitDay()) return `<button type="button" class="cjl-act primary" data-cjl-step="${esc(arrive.id)}" data-cjl-arrive><i class="fa-solid fa-location-crosshairs"></i>${H('cjl_arrived_button', "I've arrived")}</button>`;
          return '';
        }
        if (kind === 'complete' && visit?.configured && current === 'on_site' && !visitShown) {
          const done = completeStep();
          if (done && !done.completed) return `<button type="button" class="cjl-act primary" data-cjl-step="${esc(done.id)}"><i class="fa-solid fa-flag-checkered"></i>${esc(first(done.action?.label, T('cjl_complete', 'Complete visit')))}</button>`;
        }
        return '';
      }).filter(Boolean);
      return buttons.length ? `<div class="cjl-actions">${buttons.join('')}</div>` : '';
    }

    /** When they should get there and when they will: the window, and the drive from where they are now (or their last stop). */
    function arrivalTile(){
      const arrival = obj(layoutAnswer?.arrival);
      if (clean(arrival.arrived_at) || arrivedAt()) return '';
      const windowStart = clean(arrival.window_start_at);
      const windowEnd = clean(arrival.window_end_at);
      const windowText = windowStart ? (windowEnd && windowEnd !== windowStart ? `${timeText(windowStart)}–${timeText(windowEnd)}` : timeText(windowStart)) : '';
      const status = clean(arrival.status);
      const off = Number(arrival.minutes_off) || 0;
      const from = clean(arrival.source) === 'live' ? T('cjl_from_here', 'from where you are') : clean(arrival.from_title) ? T('cjl_from_place', 'from {place}', { place: shortAddress(arrival.from_title) }) : '';
      const verdict = status === 'late' ? T('cjl_eta_late', '{m} min past the window', { m: off }) : status === 'early' ? T('cjl_eta_early', '{m} min before the window', { m: off }) : status === 'on_time' ? T('cjl_eta_on_time', 'In the window') : '';
      const eta = clean(arrival.eta_at) ? `<div class="cjl-eta ${esc(status)}" data-cjl-eta="${esc(status)}"><div class="cjl-eta-top"><span>${H('cjl_eta', 'Estimated arrival')} <strong>${esc(timeText(arrival.eta_at))}</strong></span>${verdict ? `<span class="cjl-pill ${esc(status)}">${status === 'late' ? '<i class="fa-solid fa-triangle-exclamation"></i>' : ''}${esc(verdict)}</span>` : ''}</div><small>${esc(T('cjl_drive_minutes', '{m} min drive', { m: Number(arrival.minutes) || 0 }))}${from ? ` ${esc(from)}` : ''}</small></div>` : '';
      if (!windowText && !eta) return '';
      return `<section class="cjl-card"><div class="cjl-card-head"><h3>${H('cjl_arrival', 'Arrival')}</h3>${windowText ? `<small>${esc(windowStart !== windowEnd && windowEnd ? T('cjl_window', 'Window {time}', { time: windowText }) : T('cjl_due_at', 'Due {time}', { time: windowText }))}</small>` : ''}</div>${eta}</section>`;
    }

    /** A list tile's rows fold from the bottom when the screen is full; "+N more" opens its tab. */
    const moreButton = (tab) => `<button type="button" class="cjl-more" data-cjl-tab="${esc(tab)}" data-cjl-more hidden></button>`;

    /** This person's open to-dos on this job, first: what the job asks of them (a scope template's on-the-job to-dos among them). */
    function todosTile(){
      const open = arr(facts.todos).filter((todo) => !['completed', 'skipped'].includes(clean(todo.status)));
      if (!open.length) return '';
      const rows = open.map((todo) => {
        const action = obj(obj(todo.metadata).frontend_action);
        const checklist = clean(action.kind) === 'open_checklist';
        const detail = clean(todo.description || todo.body);
        const text = `${Number(todo.priority) > 0 ? '<i class="fa-solid fa-flag cjl-flag"></i>' : ''}${esc(first(todo.title, T('cjl_todo', 'To-do')))}${detail ? `<small>${esc(detail)}</small>` : ''}`;
        return `<div class="cjl-todo"><button type="button" class="cjl-tick" data-cjl-todo="${esc(todo.id)}" aria-label="${H('cjl_complete_todo', 'Complete to-do')}"><i class="fa-solid fa-check"></i></button>${checklist ? `<button type="button" class="cjl-todo-text" data-cjl-tab="crew_checklists">${text}</button><i class="fa-solid fa-chevron-right"></i>` : `<span class="cjl-todo-text">${text}</span>`}</div>`;
      }).join('');
      return `<section class="cjl-card" data-cjl-todos><div class="cjl-card-head"><h3>${H('cjl_your_todos', 'Your to-dos here')}</h3><small>${H('cjl_open_count', '{count} open', { count: open.length })}</small></div><div>${rows}</div></section>`;
    }

    /** Notes the office pinned for the crew on this job (project notes, pinned with manage_projects): the text, who wrote it
     * and when. A long note is cut to three lines with "Show all", never left with its end missing; the rest of the notes
     * stay in the Notes tray. */
    function pinnedTile(){
      const pins = arr(facts.pinned);
      if (!pins.length) return '';
      const rows = pins.map((pin) => {
        const when = dayText(pin.at);
        const who = first(pin.author, T('cjl_someone', 'Someone'));
        return `<article class="cjl-pin" data-cjl-fold data-cjl-pin="${esc(pin.id)}"><p class="cjl-pin-text">${esc(pin.text)}</p><div class="cjl-pin-meta"><i class="fa-solid fa-thumbtack"></i><span>${esc(when ? T('cjl_pinned_who_when', '{who} · {when}', { who, when }) : who)}</span><button type="button" class="cjl-pin-toggle" data-cjl-pin-toggle hidden>${H('cjl_show_all', 'Show all')}</button></div></article>`;
      }).join('');
      return `<section class="cjl-card"><div class="cjl-card-head"><h3>${H('cjl_pinned', 'Pinned')}</h3><button type="button" class="cjl-more" data-cjl-tray="notes">${H('cjl_all_notes', 'All notes')}</button></div><div class="cjl-pins">${rows}</div></section>`;
    }

    // A plain tick can be checked here; anything that needs a rating, a photo or a note opens the Checklists tab.
    const plainItem = (item) => !clean(item.item_type) || clean(item.item_type) === 'checkbox' ? !arr(item.evidence_requirements || item.requirements).length && item.requires_photo !== true : false;
    const listName = (list) => first(list.title, list.name, T('cjl_checklist', 'Checklist'));
    const itemName = (item) => first(item.title, item.label, item.description, T('cjl_item', 'Item'));
    /** Each checklist on its own slide (name, progress, its items to tick), swiped sideways; the items scroll inside the
     * tile. The slide shown and each list's scroll survive a redraw. */
    const clView = { list: '', scroll: {} };
    function checklistsTile(){
      const lists = arr(facts.checklists).filter((list) => arr(list.items).length);
      if (!lists.length) return '';
      if (!lists.some((list) => clean(list.id) === clView.list)) clView.list = clean(obj(lists.find((list) => arr(list.items).some((item) => !item.completed)) || lists[0]).id);
      const slides = lists.map((list) => {
        const items = arr(list.items);
        const done = items.filter((item) => item.completed).length;
        // Open items first, in the list's order; done ones after them, ticked.
        const ordered = [...items.filter((item) => !item.completed), ...items.filter((item) => item.completed)];
        const rows = ordered.map((item) => item.completed
          ? `<button type="button" class="cjl-check done" disabled><i class="fa-solid fa-check"></i><span>${esc(itemName(item))}</span></button>`
          : `<button type="button" class="cjl-check" data-cjl-check="${esc(list.id)}::${esc(item.id)}" data-cjl-plain="${plainItem(item) ? '1' : ''}"><i class="fa-solid fa-check"></i><span>${esc(itemName(item))}</span></button>`).join('');
        return `<article class="cjl-cl-slide" data-cjl-cl-slide="${esc(list.id)}" aria-label="${esc(listName(list))}"><div class="cjl-cl-top"><strong>${esc(listName(list))}</strong><small data-cjl-cl-count>${H('cjl_done_of', '{done} of {total} done', { done, total: items.length })}</small><button type="button" class="cjl-cl-open" data-cjl-cl-open="${esc(list.id)}">${H('cjl_open', 'Open')}</button></div><div class="cjl-bar"><span style="width:${Math.round(done / Math.max(1, items.length) * 100)}%"></span></div><div class="cjl-cl-items" data-cjl-cl-items="${esc(list.id)}">${rows}</div><div class="cjl-cl-more" data-cjl-cl-more hidden><i class="fa-solid fa-angles-down"></i>${H('cjl_scroll_more', 'Scroll for more')}</div></article>`;
      }).join('');
      const dots = lists.length > 1 ? `<div class="cjl-cl-dots" role="tablist" aria-label="${H('cjl_checklists', 'Checklists')}">${lists.map((list) => `<button type="button" class="cjl-cl-dot" role="tab" data-cjl-cl-dot="${esc(list.id)}" aria-current="${clean(list.id) === clView.list ? 'true' : 'false'}" aria-label="${esc(listName(list))}"></button>`).join('')}</div>` : '';
      return `<section class="cjl-card cjl-cl"><div class="cjl-card-head"><h3>${H('cjl_checklists', 'Checklists')}</h3>${dots}</div><div class="cjl-cl-track" data-cjl-cl-track>${slides}</div></section>`;
    }

    /** The checklist tile's slide, scroll cues and dots, from where it is now: read everything, then write what changed. */
    function syncChecklists(host){
      const track = host.querySelector('[data-cjl-cl-track]');
      if (!track) return;
      const slides = [...track.querySelectorAll('[data-cjl-cl-slide]')];
      const offsets = slideOffsets(slides);
      const index = offsets.reduce((best, left, i) => Math.abs(left - track.scrollLeft) < Math.abs(offsets[best] - track.scrollLeft) ? i : best, 0);
      const current = clean(slides[index]?.dataset.cjlClSlide);
      const boxes = slides.map((slide) => { const box = slide.querySelector('[data-cjl-cl-items]'); const more = slide.querySelector('[data-cjl-cl-more]'); return { slide, box, top: box.scrollTop, room: box.scrollHeight - box.clientHeight, tall: box.clientHeight + (more && !more.hidden ? more.offsetHeight : 0) }; });
      if (current) clView.list = current;
      for (const { slide, box, top, room, tall } of boxes) {
        clView.scroll[box.dataset.cjlClItems] = top;
        const start = top > 2, end = room - top > 2;
        if (box.classList.contains('cjl-fade-start') !== start) box.classList.toggle('cjl-fade-start', start);
        if (box.classList.contains('cjl-fade-end') !== end) box.classList.toggle('cjl-fade-end', end);
        const more = slide.querySelector('[data-cjl-cl-more]');
        // A short list keeps its rows for items: the fade and the scroll bar say there is more.
        const show = end && tall >= 150;
        if (more && more.hidden !== !show) more.hidden = !show;
      }
      host.querySelectorAll('[data-cjl-cl-dot]').forEach((dot) => { const on = dot.dataset.cjlClDot === clView.list ? 'true' : 'false'; if (dot.getAttribute('aria-current') !== on) dot.setAttribute('aria-current', on); });
    }
    // "Show all" only where the lines shown cut the note: read every height, then write.
    function syncPinToggles(host){
      const pins = [...host.querySelectorAll('.cjl-pin:not(.open)')];
      const cut = pins.map((pin) => { const text = pin.querySelector('.cjl-pin-text'); return !!text && text.scrollHeight - text.clientHeight > 1; });
      pins.forEach((pin, index) => { const button = pin.querySelector('[data-cjl-pin-toggle]'); if (button && button.hidden !== !cut[index]) button.hidden = !cut[index]; });
    }
    const slideOffsets = (slides) => slides.map((slide) => slide.offsetLeft - (slides[0]?.offsetLeft || 0));
    function bindChecklists(host){
      const track = host.querySelector('[data-cjl-cl-track]');
      if (!track) return;
      // Back to the slide and the place in each list the person was at before this draw.
      const slides = [...track.querySelectorAll('[data-cjl-cl-slide]')];
      const at = Math.max(0, slides.findIndex((slide) => slide.dataset.cjlClSlide === clView.list));
      requestAnimationFrame(() => {
        if (at) track.scrollTo({ left: slideOffsets(slides)[at], behavior: 'instant' });
        for (const box of track.querySelectorAll('[data-cjl-cl-items]')) { const top = clView.scroll[box.dataset.cjlClItems]; if (top) box.scrollTop = top; }
        syncChecklists(host);
      });
      let queued = 0;
      const later = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; syncChecklists(host); }); };
      track.addEventListener('scroll', later, { passive: true });
      track.querySelectorAll('[data-cjl-cl-items]').forEach((box) => box.addEventListener('scroll', later, { passive: true }));
      host.querySelectorAll('[data-cjl-cl-dot]').forEach((dot) => dot.addEventListener('click', () => {
        const index = slides.findIndex((slide) => slide.dataset.cjlClSlide === dot.dataset.cjlClDot);
        if (index >= 0) track.scrollTo({ left: slideOffsets(slides)[index], behavior: 'smooth' });
      }));
      host.querySelectorAll('[data-cjl-cl-open]').forEach((button) => button.addEventListener('click', () => openChecklist(button.dataset.cjlClOpen)));
    }
    /** The Checklists tab, at this checklist (crew/app.js scrolls to it when it draws). */
    function openChecklist(listId){
      window.dispatchEvent(new CustomEvent('fm:crew:checklist-focus', { detail: { project_id: pid, checklist_id: clean(listId) } }));
      openTab('crew_checklists');
    }
    /** A ticked item in place: the row, the count and the bar change; nothing else is drawn again. */
    function markChecked(button, listId, itemId){
      const list = arr(facts.checklists).find((entry) => clean(entry.id) === listId);
      const item = arr(list?.items).find((entry) => clean(entry.id) === itemId);
      if (item) item.completed = true;
      button.classList.add('done');
      button.removeAttribute('data-cjl-check');
      const slide = button.closest('[data-cjl-cl-slide]');
      if (!slide || !list) return;
      const items = arr(list.items), done = items.filter((entry) => entry.completed).length;
      const count = slide.querySelector('[data-cjl-cl-count]');
      if (count) count.textContent = T('cjl_done_of', '{done} of {total} done', { done, total: items.length });
      const bar = slide.querySelector('.cjl-bar span');
      if (bar) bar.style.width = `${Math.round(done / Math.max(1, items.length) * 100)}%`;
    }

    function materialsTile(){
      const lists = arr(obj(facts.materials).material_lists || obj(facts.materials).lists || facts.materials);
      if (!lists.length) return '';
      const rows = lists.slice(0, 6).map((list) => {
        const items = arr(list.current_items || list.items || list.line_items);
        const order = obj(arr(list.orders)[0]);
        const status = clean(order.delivery_status || list.delivery_status).replace(/_/g, ' ');
        return `<div class="cjl-row" data-cjl-fold><span>${esc(first(list.title, list.name, T('cjl_materials', 'Materials')))}</span><strong>${esc(status ? `${T('cjl_items', '{count} items', { count: items.length })} · ${status}` : T('cjl_items', '{count} items', { count: items.length }))}</strong></div>`;
      }).join('');
      return `<section class="cjl-card"><div class="cjl-card-head"><h3>${H('cjl_materials', 'Materials')}</h3><button type="button" class="cjl-more" data-cjl-tab="crew_materials">${H('cjl_all', 'All')}</button></div><div class="cjl-rows">${rows}</div></section>`;
    }

    function photosTile(){
      const photos = arr(facts.photos);
      const shown = photos.slice(0, 4);
      return `<section class="cjl-card"><div class="cjl-card-head"><h3>${H('cjl_photos', 'Photos')}</h3>${photos.length ? `<button type="button" class="cjl-more" data-cjl-tab="photos">${H('cjl_all_count', 'All {count}', { count: photos.length })}</button>` : ''}</div>${shown.length ? `<div class="cjl-photos" data-cjl-tab-area="photos">${shown.map((photo) => `<img src="${esc(photo.thumb)}" alt="" loading="lazy" decoding="async">`).join('')}</div>` : `<button type="button" class="cjl-photo-add" data-cjl-tab="photos"><i class="fa-solid fa-camera"></i>${H('cjl_add_photos', 'Add photos')}</button>`}</section>`;
    }

    function widgetTile(tile){
      const config = obj(tile.config);
      if (!clean(config.id)) return '';
      if (!window.FirstMateWidgets) Promise.resolve(window.FirstMateEmbeddableApps?.need?.('FirstMateWidgets')).catch(() => null);
      const reference = { id: config.id, version: clean(config.version) || '1', config: obj(config.config), target: { scope: 'project', organizationId: oid, projectId: pid } };
      return `<section class="cjl-card cjl-widget"><fm-platform-widget reference="${esc(JSON.stringify(reference))}" surface="project"></fm-platform-widget></section>`;
    }

    /**
     * The visit's stages (the visit workflow's steps) as a bar, the current stage and its buttons, and a chip for each
     * done stage whose flow ran ("Safety check done"), which opens that run in the completed-flow viewer. A button
     * advances the visit, or first starts its flow (the step is done when the flow ends) or runs its published action
     * (the server runs it as the person). Everything here is the workflow's data (kinds/visit_workflow.ts).
     */
    const stepActions = (step) => arr(step.actions).length ? arr(step.actions) : step.action ? [step.action] : [];
    /** The platform toast (platform-ui.js), present in the portal and in every project window frame. */
    const toast = (ok, message) => window.PlatformUI?.showToast?.(message, '', ok);
    function stagesTile(){
      if (!visit?.configured) return '';
      const list = steps();
      if (!list.length) return '';
      const currentId = clean(visit?.state?.current_step_id);
      const results = obj(visit?.state?.step_results);
      const bar = list.map((step) => `<li class="cjl-stage ${step.completed ? 'done' : ''} ${clean(step.id) === currentId && !step.completed ? 'current' : ''}"${clean(step.id) === currentId ? ' aria-current="step"' : ''}><span>${esc(first(step.navigation_title, step.title))}</span></li>`).join('');
      const current = list.find((step) => clean(step.id) === currentId && !step.completed);
      let now = '';
      if (current && stage() !== 'completed') {
        const buttons = stepActions(current).map((action, index) => {
          const actionId = first(action.id, index ? `action_${index}` : '');
          const tone = action.tone === 'success' || (!action.tone && index === 0) ? 'primary' : '';
          return `<button type="button" class="cjl-act ${tone}" data-cjl-stage="${esc(current.id)}" data-cjl-stage-action="${esc(actionId)}">${action.icon ? `<i class="fa-solid ${esc(action.icon)}"></i>` : ''}${esc(action.label)}</button>`;
        });
        if (!buttons.length && clean(current.target_tab)) buttons.push(`<button type="button" class="cjl-act primary" data-cjl-tab="${esc(current.target_tab)}">${H('cjl_stage_open', 'Open')}</button>`);
        now = `<div class="cjl-stage-now"><strong>${esc(current.title)}</strong>${buttons.length ? `<div class="cjl-stage-buttons">${buttons.join('')}</div>` : ''}</div>`;
      }
      const flows = list.filter((step) => step.completed && clean(obj(results[step.id]).flow_run_id)).map((step) => {
        const result = obj(results[step.id]);
        const action = stepActions(step).find((entry) => clean(entry.id) === clean(result.action_id)) || stepActions(step)[0] || {};
        return `<button type="button" class="cjl-stage-chip" data-cjl-flow-run="${esc(result.flow_run_id)}"><i class="fa-solid fa-circle-check"></i>${H('cjl_flow_done', '{name} done', { name: first(action.label, step.navigation_title, step.title) })}</button>`;
      });
      return `<section class="cjl-card cjl-stages" aria-label="${H('cjl_stages_label', 'Visit stages')}"><ol class="cjl-stages-bar">${bar}</ol>${now}${flows.length ? `<div class="cjl-stage-done">${flows.join('')}</div>` : ''}</section>`;
    }

    /** The job view's buttons: the declared slot crew_job.actions (slots.md), drawn by AppSlots; its items are the
     *  organization's (slot_defaults plus its overlay), so edit mode and the assistant's slot tools change them. */
    function buttonsTile(){
      return window.AppSlots?.mount ? '<div class="cjl-buttons" data-cjl-slot="crew_job.actions"></div>' : '';
    }
    function mountSlot(host){
      const slots = window.AppSlots;
      if (!host || !slots?.mount) return;
      const go = () => {
        if (!host.isConnected || host.querySelector('app-slot') || !slots.has?.(host.dataset.cjlSlot)) return;
        slots.mount(host, host.dataset.cjlSlot, { context: { project: { id: pid }, event: { id: clean(visit?.event?.id) || eventId(context) } } });
      };
      if (slots.has?.(host.dataset.cjlSlot)) go(); else slots.ready?.then?.(go);
    }

    /** The run that completed a stage, in the flow run viewer (libraries/flows/run-view.js, loaded by AppSlots when first
     *  needed). A person who may not see the run gets the viewer's own "couldn't load" state. */
    async function openFlowRun(runId){
      const viewer = window.FirstMateFlowRunView?.open ? window.FirstMateFlowRunView : await window.AppSlots?.runViewer?.();
      viewer?.open?.({ runId });
    }

    const RENDER = { job_header: headerTile, actions: actionsTile, arrival: arrivalTile, todos: todosTile, pinned: pinnedTile, checklists: checklistsTile, materials: materialsTile, photos: photosTile, widget: widgetTile, stages: stagesTile, buttons: buttonsTile };
    const NEEDS = { todos: 'todos', pinned: 'pinned', checklists: 'checklists', materials: 'materials', photos: 'photos' };

    // ---- data

    async function loadFact(name){
      if (loading.has(name) || facts[name] !== null) return;
      loading.add(name);
      try {
        await Promise.resolve();
        if (name === 'todos') facts.todos = window.FirstMateCrew?.crewTodos?.(await api().todos(oid, pid)) || [];
        else if (name === 'pinned') {
          // Read only: nothing is created or joined.
          const listed = window.ChannelsAPI?.pins?.project ? await window.ChannelsAPI.pins.project(oid, pid) : null;
          facts.pinned = arr(listed?.messages).filter((message) => !message.deleted_at && clean(message.text))
            .map((message) => ({ id: clean(message.id), text: clean(message.text), author: clean(obj(message.author).name), at: first(message.created_at, message.pinned_at) }))
            .sort((a, b) => clean(b.at).localeCompare(clean(a.at)));
        }
        else if (name === 'checklists') facts.checklists = arr(obj(await api().checklists(oid, pid)).checklists);
        else if (name === 'materials') facts.materials = await api().materials(oid, pid);
        else if (name === 'photos') {
          const result = window.PlatformAPI?.media?.list ? await window.PlatformAPI.media.list(oid, { project_id: pid }).catch(() => null) : null;
          facts.photos = arr(result?.media).filter((item) => /^(image|video)|photo/.test(clean(item.kind || item.media_type || item.content_type).toLowerCase()) && !arr(item.tags).includes('receipt') && item.kind !== 'external_image')
            .map((item) => ({ id: first(item.media_id, item.id), thumb: first(window.PlatformAPI?.media?.thumbnailUrl?.(oid, first(item.media_id, item.id), 320), item.thumbnail_url, item.url), at: first(item.taken_at, item.created_at) }))
            .filter((item) => item.thumb).sort((a, b) => clean(b.at).localeCompare(clean(a.at)));
        }
      } catch (_) {
        facts[name] = [];
      } finally {
        loading.delete(name);
      }
      if (!destroyed) renderTiles((tile) => NEEDS[tile.tile] === name);
    }

    async function loadVisit(){
      if (!api()?.visit) return;
      try {
        visit = await api().visit(oid, pid, eventId(context));
        if (visit?.project) project = { ...project, ...obj(visit.project) };
      } catch (_) { visit = visit || null; }
    }
    /** The layout, asked again (0.4 s, then 1.2 s) after an answer that may pass (a server between releases, a
     *  session being switched): the early header stays up meanwhile, so no other page is drawn and then swapped. */
    async function readLayout(){
      for (const wait of [0, 400, 1200]) {
        if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
        if (destroyed) return null;
        try { return await api().jobLayout(oid, pid, eventId(context)); }
        catch (error) {
          const status = Number(error?.status || 0);
          // 409 offline_identity_mismatch, 401 and 403 are a sign-in being switched: asked again, never the old page.
          const switching = status === 409 && clean(error?.data?.error) === 'offline_identity_mismatch';
          if (error?.offline || wait === 1200 || !(switching || status === 0 || status >= 500 || status === 401 || status === 403 || status === 429)) throw error;
        }
      }
      return null;
    }
    /** No job layout here at all: a server without the route (404 that names no record), or offline with none saved. */
    const layoutUnavailable = (error) => !!error?.offline || (Number(error?.status) === 404 && !/_not_found$/.test(clean(error?.data?.error)) && clean(error?.data?.error) !== 'crew_project_forbidden');
    async function loadLayout(){
      layoutAnswer = await readLayout();
      // The layout may name the job window's tabs (layout.tabs): the window keeps only those of the person's apps, in
      // that order (project-request projectViewOrder). Told every time, so a layout without tabs puts them all back.
      const tabs = arr(layoutAnswer?.layout?.tabs).map(String).filter(Boolean);
      window.dispatchEvent(new CustomEvent('fm:job-view:tabs', { detail: { project_id: pid, tabs } }));
    }

    // ---- drawing

    function frame(){
      const tiles = arr(layoutAnswer?.layout?.tiles);
      const keys = tiles.map((tile) => tile.key).join('|');
      if (shell.dataset.keys === keys && shell.querySelector('.cjl-grid')) return;
      visitHandle?.destroy?.(); visitHandle = null;
      shell.dataset.keys = keys;
      // The action bar, when it is the last tile, sits at the bottom of the screen, under the thumb.
      shell.innerHTML = `<div class="cjl-grid">${tiles.map((tile, index) => `<div class="cjl-tile ${Number(tile.w) >= 2 ? 'w2' : ''} ${tile.tile === 'actions' && index === tiles.length - 1 ? 'cjl-bottom' : ''}" data-cjl-tile="${esc(tile.key)}" data-cjl-kind="${esc(tile.tile)}"></div>`).join('')}</div>`;
    }

    function renderTiles(filter = () => true){
      if (destroyed || !layoutAnswer) return;
      for (const tile of arr(layoutAnswer.layout?.tiles)) {
        if (!filter(tile)) continue;
        const host = shell.querySelector(`[data-cjl-tile="${CSS.escape(tile.key)}"]`);
        if (!host) continue;
        if (tile.tile === 'visit') { renderVisit(tile, host); continue; }
        if (!shows(tile)) { host.innerHTML = ''; continue; }
        const need = NEEDS[tile.tile];
        if (need && facts[need] === null) { host.innerHTML = ''; void loadFact(need); continue; }
        const draw = RENDER[tile.tile];
        host.innerHTML = draw ? draw(tile) : '';
        bindTile(tile, host);
      }
      applyHeaderIdentity();
      tick();
      scheduleFit();
    }

    // ---- one screen
    // The home never scrolls: when the tiles are taller than the screen, the last rows of the least relevant tiles
    // (the last in the layout) fold first, keeping at least one row each, then whole tiles from the end. The header,
    // the action bar and the to-dos never fold. Read every height once, decide, then write; a second pass corrects
    // the estimate (a two-column tablet grid does not shrink row for row).
    const KEEP = new Set(['job_header', 'actions', 'todos']);
    // The checklists tile takes the height the other tiles leave and scrolls its items inside it. Its smallest is a
    // slide's name and its first two rows; below that it folds.
    const FLEX = new Set(['checklists']);
    let fitFrame = 0;
    function scheduleFit(){
      if (fitFrame || destroyed) return;
      fitFrame = requestAnimationFrame(() => { fitFrame = 0; fit(); });
    }
    // How much taller a flex tile must be to show its smallest: the first two rows of the slide shown, whole.
    function flexDeficit(tile){
      const slides = [...tile.querySelectorAll('[data-cjl-cl-slide]')];
      const slide = slides.find((one) => one.dataset.cjlClSlide === clView.list) || slides[0];
      const box = slide?.querySelector('[data-cjl-cl-items]');
      if (!box) return 0;
      const rows = [...box.children].slice(0, 2).reduce((sum, row) => sum + row.offsetHeight, 0);
      return rows - box.clientHeight;
    }
    function fit(){
      if (destroyed || !active) return;
      const grid = shell.querySelector('.cjl-grid');
      if (!grid) return;
      for (const node of grid.querySelectorAll('[data-cjl-folded]')) node.removeAttribute('data-cjl-folded');
      for (const node of grid.querySelectorAll('[data-cjl-lines]')) node.removeAttribute('data-cjl-lines');
      const extraRows = (tile) => [...tile.querySelectorAll('[data-cjl-fold]:not([data-cjl-folded])')].slice(1);
      for (let pass = 0; pass < 3; pass += 1) {
        let over = shell.scrollHeight - shell.clientHeight;
        if (over <= 1) break;
        const tiles = [...grid.querySelectorAll('.cjl-tile')].filter((tile) => tile.childElementCount && !tile.hasAttribute('data-cjl-folded')).reverse();
        const gap = parseFloat(getComputedStyle(grid).rowGap) || 0;
        const plan = [];
        // From the least relevant tile up: a tile whose extra rows would not free enough goes whole (the header, the
        // action bar and the to-dos never do); otherwise its last rows fold, keeping one. The flex tile is passed: it
        // gives its own height up first, and whether it stays is decided below.
        for (const tile of tiles) {
          if (over <= 1) break;
          if (FLEX.has(tile.dataset.cjlKind)) continue;
          const rows = extraRows(tile);
          const spare = rows.reduce((sum, node) => sum + node.offsetHeight, 0);
          if (over > spare && !KEEP.has(tile.dataset.cjlKind)) { plan.push(tile); over -= tile.offsetHeight + gap; continue; }
          for (const node of rows.reverse()) { if (over <= 1) break; plan.push(node); over -= node.offsetHeight; }
        }
        if (!plan.length) break;
        for (const node of plan) node.setAttribute('data-cjl-folded', '');
      }
      // A flex tile below its smallest takes room, one step at a time and measured after each: from the less relevant
      // tiles after it (their extra rows, then the whole tile), then the extra rows of the tiles before it (least
      // relevant first), then pinned notes cut to two lines and then one. If a slide's name and two rows still do not
      // fit, it folds and everything it took comes back.
      const column = getComputedStyle(grid).display === 'flex';
      for (const flex of column ? grid.querySelectorAll('.cjl-tile:not([data-cjl-folded])') : []) {
        if (!FLEX.has(flex.dataset.cjlKind) || !flex.childElementCount) continue;
        if (flexDeficit(flex) <= 1) continue;
        const all = [...grid.querySelectorAll('.cjl-tile')];
        const at = all.indexOf(flex);
        const shown = (tile) => tile.childElementCount && !tile.hasAttribute('data-cjl-folded');
        const steps = [];
        for (const tile of all.slice(at + 1).reverse().filter(shown)) {
          for (const node of extraRows(tile).reverse()) steps.push(() => node.setAttribute('data-cjl-folded', ''));
          if (!KEEP.has(tile.dataset.cjlKind)) steps.push(() => tile.setAttribute('data-cjl-folded', ''));
        }
        for (const tile of all.slice(0, at).reverse().filter(shown)) {
          for (const node of extraRows(tile).reverse()) steps.push(() => node.setAttribute('data-cjl-folded', ''));
        }
        for (const lines of ['2', '1']) {
          for (const pin of grid.querySelectorAll('.cjl-tile:not([data-cjl-folded]) .cjl-pin:not(.open):not([data-cjl-folded])')) steps.push(() => pin.setAttribute('data-cjl-lines', lines));
        }
        const undo = [...grid.querySelectorAll('[data-cjl-folded]')];
        let fits = false;
        for (const step of steps) { step(); if (flexDeficit(flex) <= 1) { fits = true; break; } }
        if (fits) continue;
        for (const node of grid.querySelectorAll('[data-cjl-folded]')) if (!undo.includes(node)) node.removeAttribute('data-cjl-folded');
        for (const node of grid.querySelectorAll('[data-cjl-lines]')) node.removeAttribute('data-cjl-lines');
        flex.setAttribute('data-cjl-folded', '');
      }
      // A shown flex tile below its smallest (a tile brought back takes its height, never the page's).
      const squeezed = () => column && [...grid.querySelectorAll('.cjl-tile:not([data-cjl-folded])')].some((tile) => FLEX.has(tile.dataset.cjlKind) && tile.childElementCount && flexDeficit(tile) > 1);
      // Space left over: bring folded tiles back in order of relevance, cut to their first row, while they fit (a flex
      // tile only at its smallest). The first that does not fit ends it, so a less relevant tile never shows in place
      // of a more relevant one.
      for (const tile of grid.querySelectorAll('.cjl-tile[data-cjl-folded]')) {
        const rows = [...tile.querySelectorAll('[data-cjl-fold]')].slice(1);
        tile.removeAttribute('data-cjl-folded');
        for (const node of rows) node.setAttribute('data-cjl-folded', '');
        if (shell.scrollHeight - shell.clientHeight > 1 || squeezed()) {
          tile.setAttribute('data-cjl-folded', '');
          for (const node of rows) node.removeAttribute('data-cjl-folded');
          break;
        }
      }
      syncPinToggles(grid);
      // The checklist tile's height came out of this pass: its scroll cues follow.
      grid.querySelectorAll('.cjl-tile[data-cjl-kind="checklists"]').forEach(syncChecklists);
      for (const tile of grid.querySelectorAll('.cjl-tile')) {
        const more = tile.querySelector('[data-cjl-more]');
        if (!more) continue;
        const folded = tile.querySelectorAll('[data-cjl-fold][data-cjl-folded]').length;
        const label = folded ? T('cjl_more', '+{count} more', { count: folded }) : '';
        if (more.textContent !== label) more.textContent = label;
        if (more.hidden !== !folded) more.hidden = !folded;
      }
    }
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => scheduleFit()) : null;
    resize?.observe(shell);

    function renderVisit(tile, host){
      if (!shows(tile) || !visit?.configured || !window.FMFieldVisit?.mount) { visitHandle?.destroy?.(); visitHandle = null; host.innerHTML = ''; return; }
      if (visitHandle && host.contains(visitHandle.root || host.firstElementChild)) { visitHandle.setData?.(visit); return; }
      host.innerHTML = '<div class="cjl-visit"></div>';
      visitHandle = window.FMFieldVisit.mount(host.firstElementChild, { ...context, setHeaderIdentity: null }, {
        embedded: true,
        data: visit,
        onData: (next) => { visit = next; if (next?.project) project = { ...project, ...obj(next.project) }; renderTiles((entry) => entry.tile !== 'visit'); }
      });
    }

    /** A stage's button: its flow first (the step is done once the run ends), else straight to the visit writer. */
    async function pressStage(button){
      const step = steps().find((entry) => clean(entry.id) === button.dataset.cjlStage);
      if (!step) return;
      const actions = stepActions(step);
      const actionId = clean(button.dataset.cjlStageAction);
      const action = actions.find((entry, index) => first(entry.id, index ? `action_${index}` : '') === actionId) || actions[0] || {};
      // A button that only opens a tab (Build the proposal, Present on this device): the work happens there.
      if (clean(action.target_tab) && !clean(action.transition)) { openTab(clean(action.target_tab)); return; }
      const send = async (extra = {}) => {
        button.disabled = true;
        try {
          const answer = await api().visitAction(oid, pid, step.id, { event_id: clean(visit?.event?.id), ...(clean(action.id) ? { action_id: clean(action.id) } : {}), ...extra });
          visit = answer;
          if (visit?.project) project = { ...project, ...obj(visit.project) };
          if (clean(action.transition) === 'arrived') {
            const clockedIn = clean(obj(answer?.clocked_in).clocked_in_at);
            toast(true, clockedIn ? T('cjl_arrived_clocked_in', 'Arrived. Clocked in at {time}.', { time: timeText(clockedIn) }) : T('cjl_arrived_done', 'Arrival recorded.'));
            window.dispatchEvent(new CustomEvent('fm:crew:time-clock', { detail: { source: 'arrived' } }));
            await loadLayout().catch(() => null);
          }
          renderTiles();
        } catch (error) {
          button.disabled = false;
          toast(false, error?.message || T('cjl_update_failed', 'Could not update the visit.'));
        }
      };
      const todo = obj(action.do);
      if (todo.type === 'flow') {
        try {
          await window.AppSlots?.performAction?.(todo, { context: { project: { id: pid } }, label: action.label,
            source: { kind: 'visit', project_id: pid, event_id: clean(visit?.event?.id), step_id: clean(step.id), action_id: clean(action.id) },
            onDone: (view) => { const runId = clean(view?.run?.id); if (runId && view?.run?.status === 'done') void send({ flow_run_id: runId }); } });
        } catch (error) { toast(false, error?.message || T('cjl_update_failed', 'Could not update the visit.')); }
        return;
      }
      if (todo.type === 'action' && clean(todo.confirm) && !(await (window.PlatformUI?.confirm?.(clean(todo.confirm)) ?? Promise.resolve(window.confirm(clean(todo.confirm)))))) return;
      await send();
    }

    function bindTile(tile, host){
      host.querySelectorAll('[data-cjl-tab]').forEach((button) => button.addEventListener('click', () => openTab(button.dataset.cjlTab)));
      host.querySelectorAll('[data-cjl-tray]').forEach((button) => button.addEventListener('click', () => window.dispatchEvent(new CustomEvent('fm:project-trays:select', { detail: { key: button.dataset.cjlTray } }))));
      host.querySelectorAll('[data-cjl-pin-toggle]').forEach((button) => button.addEventListener('click', () => {
        const pin = button.closest('.cjl-pin');
        const open = !pin.classList.contains('open');
        pin.classList.toggle('open', open);
        button.textContent = open ? T('cjl_show_less', 'Show less') : T('cjl_show_all', 'Show all');
        scheduleFit();
      }));
      if (tile.tile === 'checklists') bindChecklists(host);
      if (host.querySelector('[data-cjl-pin-toggle]')) requestAnimationFrame(() => syncPinToggles(host));
      host.querySelectorAll('[data-cjl-step]').forEach((button) => button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          const answer = await api().visitAction(oid, pid, button.dataset.cjlStep, { event_id: clean(visit?.event?.id) });
          visit = answer;
          if (visit?.project) project = { ...project, ...obj(visit.project) };
          // I've arrived recorded the arrival (and, when the organization has it on, clocked the person in).
          if (button.hasAttribute('data-cjl-arrive')) {
            const clockedIn = clean(obj(answer?.clocked_in).clocked_in_at);
            toast(true, clockedIn ? T('cjl_arrived_clocked_in', 'Arrived. Clocked in at {time}.', { time: timeText(clockedIn) }) : T('cjl_arrived_done', 'Arrival recorded.'));
            window.dispatchEvent(new CustomEvent('fm:crew:time-clock', { detail: { source: 'arrived' } }));
            await loadLayout().catch(() => null);
          }
          renderTiles();
        } catch (error) {
          button.disabled = false;
          toast(false, error?.message || T('cjl_update_failed', 'Could not update the visit.'));
        }
      }));
      host.querySelectorAll('[data-cjl-stage]').forEach((button) => button.addEventListener('click', () => pressStage(button)));
      host.querySelectorAll('[data-cjl-flow-run]').forEach((button) => button.addEventListener('click', () => openFlowRun(button.dataset.cjlFlowRun)));
      host.querySelectorAll('[data-cjl-slot]').forEach(mountSlot);
      host.querySelectorAll('[data-cjl-todo]').forEach((button) => button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await api().completeTodo(oid, pid, button.dataset.cjlTodo, { completed: true });
          facts.todos = null;
          await loadFact('todos');
        } catch (error) {
          button.disabled = false;
          toast(false, error?.message || T('cjl_todo_failed', 'Could not complete the to-do.'));
        }
      }));
      host.querySelectorAll('[data-cjl-check]').forEach((button) => button.addEventListener('click', async () => {
        const [listId, itemId] = String(button.dataset.cjlCheck).split('::');
        if (!button.dataset.cjlPlain) { openChecklist(listId); return; }
        button.disabled = true;
        try {
          await api().updateItemInChecklist(oid, pid, listId, itemId, { completed: true });
          markChecked(button, listId, itemId);
        } catch (error) {
          button.disabled = false;
          toast(false, error?.message || T('cjl_check_failed', 'Could not update the checklist.'));
        }
      }));
    }

    // Time on the job ticks, and the arrival estimate is read again while the person is still on the way; both only
    // while the page is seen (PlatformAttention, docs/architecture/frontend-performance.md).
    const every = (ms, fn) => window.PlatformAttention?.every ? window.PlatformAttention.every(ms, fn) : (() => { const id = setInterval(fn, ms); return { stop: () => clearInterval(id) }; })();
    function tick(){
      ticker?.stop?.(); ticker = null;
      const timing = !!shell.querySelector('[data-cjl-elapsed]');
      const coming = !!shell.querySelector('[data-cjl-eta]');
      if (!timing && !coming) return;
      ticker = every(timing ? 30000 : 120000, async () => {
        if (destroyed) return ticker?.stop?.();
        shell.querySelectorAll('[data-cjl-elapsed]').forEach((node) => { const next = duration(Date.now() - Date.parse(node.dataset.cjlElapsed)); if (node.textContent !== next) node.textContent = next; });
        if (!timing) { const before = JSON.stringify(layoutAnswer?.arrival || null); await loadLayout().catch(() => null); if (JSON.stringify(layoutAnswer?.arrival || null) !== before) renderTiles((entry) => entry.tile === 'arrival'); }
      });
    }

    /** The street and phone from the project the window already has, while the layout and the visit load. */
    function drawEarlyHeader(){
      if (shell.querySelector('.cjl-grid')) return;
      const head = headerTile();
      if (!head) return;
      shell.innerHTML = `<div class="cjl-grid"><div class="cjl-tile w2" data-cjl-early>${head}</div></div><div class="cjl-state cjl-state-inline"><div class="fm-visit-spinner"></div></div>`;
      applyHeaderIdentity();
    }
    /** Starts the data the layout's tiles need as soon as the layout is known, without waiting for the visit. */
    function prefetchFacts(){
      for (const tile of arr(layoutAnswer?.layout?.tiles)) { const need = NEEDS[tile.tile]; if (need && shows(tile)) void loadFact(need); }
    }

    async function load(){
      try {
        drawEarlyHeader();
        // To-dos come first on every job: ask for them alongside the layout rather than after it.
        if (facts.todos === null) void loadFact('todos');
        await Promise.all([loadLayout().then(prefetchFacts), loadVisit()]);
        if (destroyed) return;
        if (!arr(layoutAnswer?.layout?.tiles).length) {
          // A layout with nothing in it is no layout: the visit page as it was.
          if (options.onUnavailable) { options.onUnavailable(); return; }
          throw new Error(T('cjl_load_failed', 'Could not load this job.'));
        }
        frame();
        renderTiles();
      } catch (error) {
        if (destroyed) return;
        // No job layout here (an older server, or offline with none saved): the visit page as it was. A failure that
        // may pass shows its message under the header instead, never another page that a later answer replaces.
        if (!layoutAnswer && options.onUnavailable && layoutUnavailable(error)) { options.onUnavailable(); return; }
        shell.innerHTML = `<div class="cjl-state"><div><i class="fa-solid fa-triangle-exclamation"></i><strong>${esc(error?.message || T('cjl_load_failed', 'Could not load this job.'))}</strong><button type="button" class="cjl-act primary" data-cjl-reload>${H('cjl_retry', 'Retry')}</button></div></div>`;
        shell.querySelector('[data-cjl-reload]')?.addEventListener('click', () => { layoutAnswer = null; void load(); });
      }
    }

    // The organization's or this person's crew job layout changed (an agent or an admin): draw the new one at once.
    stopRealtime = window.PlatformRealtime?.subscribe?.(oid, '', (message) => {
      if (clean(message?.topic) !== 'overview.layout' || clean(obj(message.payload).surface) !== 'crew_job') return;
      loadLayout().then(() => { if (!destroyed) { frame(); renderTiles(); } }).catch(() => null);
    }) || null;

    void load();
    return {
      destroy(){ destroyed = true; ticker?.stop?.(); resize?.disconnect(); cancelAnimationFrame(fitFrame); try { stopRealtime?.(); } catch (_) {} visitHandle?.destroy?.(); context.setHeaderIdentity?.(null); root.innerHTML = ''; },
      deactivate(){ active = false; context.setHeaderIdentity?.(null); },
      activate(next = {}){ Object.assign(context, next); active = true; applyHeaderIdentity(); scheduleFit(); },
      setActive(value, next = {}){ Object.assign(context, next); active = !!value; if (value) applyHeaderIdentity(); else context.setHeaderIdentity?.(null); },
      reload: () => { facts.todos = facts.pinned = facts.checklists = facts.materials = facts.photos = null; return load(); }
    };
  }

  window.FirstMateCrewJob = Object.freeze({ mount, visitStage, shortAddress });
})();
