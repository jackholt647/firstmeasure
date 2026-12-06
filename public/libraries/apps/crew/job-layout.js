/* public/libraries/apps/crew/job-layout.js
 * The crew job view (docs/architecture/project-overview.md "The crew job view"): the crew Visit tab, drawn from a
 * layout of tiles the server resolves for this job (GET /crew/projects/:id/job-layout; the person's own, else the
 * organization's, else the platform's, by board). The layout is data an agent changes (job-view.layout.save); an open
 * job view hears the change on the realtime topic `overview.layout` (surface crew_job) and redraws at once.
 *
 * Tile kinds are the ones platform/overview/layout.ts names for the crew_job surface; each is drawn here. The visit
 * workflow (FMFieldVisit) is one tile, mounted embedded. Every tile hides when it has nothing to show, and a tile shows
 * only at the visit stages it lists (scheduled, en_route, on_site, completed).
 * Exposes window.FirstMateCrewJob.mount(root, context) -> { destroy, activate, deactivate, setActive, reload }.
 */
(function(){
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
.cjl{height:100%;min-height:0;overflow:auto;-webkit-overflow-scrolling:touch;background:var(--fm-bg,#f4f7fb);color:var(--fm-text,#101828);container-type:inline-size}
.cjl *{box-sizing:border-box}
.cjl-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;width:min(860px,100%);margin:0 auto;padding:12px 12px calc(20px + env(safe-area-inset-bottom))}
@container (min-width:640px){.cjl-grid{grid-template-columns:repeat(2,minmax(0,1fr));padding:16px}.cjl-tile.w2{grid-column:1/-1}}
.cjl-tile{min-width:0}.cjl-tile:empty{display:none}
.cjl-card{border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;background:var(--fm-surface,#fff);padding:14px;min-width:0}
.cjl-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
.cjl-card-head h3{margin:0;font-size:14px;font-weight:850;color:var(--fm-text,#101828)}
.cjl-card-head small{color:var(--fm-text-3,#667085);font-size:12px;font-weight:750}
.cjl-link{border:0;background:none;color:var(--primary-readable,var(--primary,#1769aa));font:inherit;font-size:13px;font-weight:850;padding:4px 0;cursor:pointer;text-decoration:none;white-space:nowrap}
.cjl-muted{color:var(--fm-text-3,#667085);font-size:13px;line-height:1.45;margin:0}
.cjl-head{padding:2px 2px 0}
.cjl-head h2{margin:0;font-size:20px;line-height:1.15;font-weight:850;overflow-wrap:anywhere}
.cjl-head-addr{margin-top:4px;color:var(--fm-text-2,#344054);font-size:14px;font-weight:650;overflow-wrap:anywhere}
.cjl-head-addr span{color:var(--fm-text-3,#667085);font-weight:600}
.cjl-head-meta{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
.cjl-pill{display:inline-flex;align-items:center;gap:6px;min-height:26px;padding:0 10px;border-radius:999px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054);font-size:12px;font-weight:800;white-space:nowrap}
.cjl-pill.on_site,.cjl-pill.en_route{background:var(--fm-info-soft,#eff8ff);color:var(--fm-info,#175cd3)}
.cjl-pill.completed{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}
.cjl-actions{display:grid;grid-template-columns:repeat(auto-fit,minmax(72px,1fr));gap:8px}
.cjl-act{min-height:62px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:12px;font-weight:800;text-decoration:none;padding:8px 4px;cursor:pointer;text-align:center}
.cjl-act i{font-size:17px;color:var(--primary-readable,var(--primary,#1769aa))}
.cjl-act.primary{background:var(--primary,#1769aa);border-color:var(--primary,#1769aa);color:var(--on-primary,#fff)}
.cjl-act.primary i{color:var(--on-primary,#fff)}
.cjl-act.primary{grid-column:1/-1;flex-direction:row;min-height:50px;font-size:15px;gap:8px}
.cjl-act:disabled{opacity:.55}
.cjl-act b{font-variant-numeric:tabular-nums}
.cjl-rows{display:grid;gap:8px}
.cjl-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border-radius:12px;background:var(--fm-surface-2,#f8fafc)}
.cjl-row span{color:var(--fm-text-3,#667085);font-size:12px;font-weight:750}
.cjl-row strong{font-size:15px;font-variant-numeric:tabular-nums;text-align:right}
.cjl-notes{white-space:pre-wrap;line-height:1.5;font-size:14px;color:var(--fm-text-2,#344054);overflow-wrap:anywhere}
.cjl-notes+.cjl-notes{margin-top:10px;padding-top:10px;border-top:1px solid var(--fm-border,#e4e7ec)}
.cjl-label{display:block;margin-bottom:4px;color:var(--fm-text-3,#667085);font-size:11px;font-weight:850;text-transform:uppercase;letter-spacing:.02em}
.cjl-bar{height:6px;border-radius:99px;background:var(--fm-surface-3,#eaecf0);overflow:hidden;margin:6px 0 10px}
.cjl-bar span{display:block;height:100%;background:var(--primary,#1769aa);border-radius:inherit}
.cjl-check{width:100%;display:flex;align-items:center;gap:10px;border:0;border-top:1px solid var(--fm-border,#e4e7ec);background:none;color:var(--fm-text,#101828);font:inherit;font-size:14px;text-align:left;padding:10px 0;cursor:pointer}
.cjl-check:first-of-type{border-top:0}
.cjl-check i{width:24px;height:24px;flex:none;display:grid;place-items:center;border:2px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;color:transparent;font-size:12px}
.cjl-check.done{color:var(--fm-text-3,#667085)}.cjl-check.done i{border-color:var(--fm-success,#12b76a);background:var(--fm-success,#12b76a);color:#fff}
.cjl-check:disabled{opacity:.6}
.cjl-photos{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.cjl-photos img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;display:block;background:var(--fm-surface-3,#f2f4f7)}
.cjl-btn{min-height:42px;width:100%;margin-top:10px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:12px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:14px;font-weight:850;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px}
.cjl-btn i{color:var(--primary-readable,var(--primary,#1769aa))}
.cjl-visit{border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;overflow:hidden;background:var(--fm-surface,#fff)}
.cjl-widget fm-platform-widget{display:block;min-height:160px}
.cjl-state{display:grid;place-items:center;min-height:50vh;color:var(--fm-text-3,#667085);text-align:center;padding:24px}
.cjl .crew-todo-item{background:transparent}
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
    const facts = { todos: null, checklists: null, materials: null, photos: null };
    const loading = new Set();
    let visitHandle = null;
    let stopRealtime = null;
    let ticker = 0;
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
      if (name || address()) context.setHeaderIdentity?.({ ownerTab: clean(context.activeTab || 'crew_overview'), title: name || shortAddress(address()), subtitle: name ? shortAddress(address()) : cityLine(address()) });
    }

    function openTab(tab){
      if (typeof window.setActivePreviewTab === 'function') window.setActivePreviewTab(tab, { history: 'push', source: 'project-tab' });
      else window.Portal?.modules?.request?.openProject?.({ ...project, id: pid }, { tab });
    }

    // ---- tiles

    const tileStages = (tile) => arr(tile.stages).length ? arr(tile.stages) : arr(obj(layoutAnswer?.tile_stages)[tile.tile]);
    const shows = (tile) => { const stages = tileStages(tile); return !stages.length || stages.includes(stage()); };

    function headerTile(){
      const name = customerName();
      const where = address();
      const ev = event();
      const start = clean(ev.start_at);
      const end = clean(ev.end_at);
      const when = start
        ? `${isToday(start) ? T('cjl_today', 'Today') : dayText(start)} · ${timeText(start)}${end ? `–${timeText(end)}` : ''}`
        : first(ev.start_date && dayText(`${ev.start_date}T12:00:00`), '');
      const current = stage();
      return `<div class="cjl-head"><h2>${esc(name || shortAddress(where) || T('cjl_job', 'Job'))}</h2>${where ? `<div class="cjl-head-addr">${esc(shortAddress(where))}${cityLine(where) ? ` <span>${esc(cityLine(where))}</span>` : ''}</div>` : ''}<div class="cjl-head-meta">${when ? `<span class="cjl-pill"><i class="fa-regular fa-clock"></i>${esc(when)}</span>` : ''}${visit?.event ? `<span class="cjl-pill ${esc(current)}">${esc(STAGE_LABEL[current]())}</span>` : ''}</div></div>`;
    }

    /** This person's time on the job: the visit timer an "I've arrived" press (or their location) started. */
    function myTimer(){
      const timers = obj(visit?.state?.timers);
      return obj(timers[userId(context)]);
    }
    const stepFor = (predicate) => steps().find(predicate);
    const arriveStep = () => stepFor((step) => clean(step.action?.transition) === 'arrived');
    const completeStep = () => stepFor((step) => clean(step.kind) === 'complete' || clean(step.action?.transition) === 'completed');

    function actionsTile(tile){
      const wanted = arr(obj(tile.config).buttons);
      const order = wanted.length ? wanted : ['directions', 'call', 'text', 'time', 'complete'];
      const phone = customerPhone();
      const where = address();
      const name = customerName();
      const current = stage();
      // The visit tile, when it shows, already carries the arrive and complete buttons: the bar does not repeat them.
      const visitShown = !!visit?.configured && arr(layoutAnswer?.layout?.tiles).some((entry) => entry.tile === 'visit' && shows(entry));
      const buttons = order.map((kind) => {
        if (kind === 'directions' && where) {
          return `<a class="cjl-act" href="${esc(directionsUrl(where, visit?.project?.lat ?? project.lat, visit?.project?.lng ?? project.lng))}" target="_blank" rel="noopener" data-cjl-directions><i class="fa-solid fa-diamond-turn-right"></i>${H('cjl_directions', 'Directions')}</a>`;
        }
        if (kind === 'call' && phone) {
          return `<a class="cjl-act" href="tel:${esc(dial(phone))}" data-fm-customer-call="${esc(phone)}" data-project-id="${esc(pid)}" data-customer-name="${esc(name)}"><i class="fa-solid fa-phone"></i>${H('cjl_call', 'Call')}</a>`;
        }
        if (kind === 'text' && phone) {
          return `<a class="cjl-act" href="sms:${esc(dial(phone))}"><i class="fa-solid fa-comment-sms"></i>${H('cjl_text', 'Text')}</a>`;
        }
        if (kind === 'time' && visit?.configured && current !== 'completed') {
          const timer = myTimer();
          if (clean(timer.arrived_at) && !clean(timer.left_at)) {
            return `<div class="cjl-act" role="timer" aria-live="off"><i class="fa-solid fa-stopwatch"></i><b data-cjl-elapsed="${esc(timer.arrived_at)}">${esc(duration(Date.now() - Date.parse(timer.arrived_at)))}</b></div>`;
          }
          const arrive = arriveStep();
          if (arrive && !arrive.completed && !visitShown) return `<button type="button" class="cjl-act" data-cjl-step="${esc(arrive.id)}"><i class="fa-solid fa-play"></i>${esc(first(arrive.action?.label, T('cjl_start', 'Start')))}</button>`;
          return '';
        }
        if (kind === 'complete' && visit?.configured && current === 'on_site' && !visitShown) {
          const done = completeStep();
          if (done && !done.completed && clean(visit?.state?.current_step_id) === clean(done.id)) {
            return `<button type="button" class="cjl-act primary" data-cjl-step="${esc(done.id)}"><i class="fa-solid fa-flag-checkered"></i>${esc(first(done.action?.label, T('cjl_complete', 'Complete visit')))}</button>`;
          }
        }
        return '';
      }).filter(Boolean);
      return buttons.length ? `<div class="cjl-actions">${buttons.join('')}</div>` : '';
    }

    function arrivalTile(){
      const travel = obj(layoutAnswer?.travel);
      const ev = event();
      const enRoute = obj(obj(obj(visit?.state?.step_results).en_route).notification);
      const sentAt = Date.parse(clean(enRoute.sent_at || visit?.state?.en_route_at));
      const told = Number.isFinite(sentAt) && Number(enRoute.eta_minutes) > 0 ? new Date(sentAt + Number(enRoute.eta_minutes) * 60000).toISOString() : '';
      const rows = [
        Number(travel.minutes) > 0 ? `<div class="cjl-row"><span>${esc(clean(travel.from_title) ? T('cjl_drive_from', 'Drive from {place}', { place: shortAddress(travel.from_title) }) : T('cjl_drive', 'Drive time'))}</span><strong>${esc(duration(Number(travel.minutes) * 60000))}</strong></div>` : '',
        clean(ev.start_at) ? `<div class="cjl-row"><span>${H('cjl_scheduled_arrival', 'Scheduled arrival')}</span><strong>${esc(timeText(ev.start_at))}</strong></div>` : '',
        told ? `<div class="cjl-row"><span>${H('cjl_told_customer', 'Told the customer')}</span><strong>${esc(timeText(told))}</strong></div>` : ''
      ].filter(Boolean);
      return rows.length ? `<section class="cjl-card"><div class="cjl-card-head"><h3>${H('cjl_arrival', 'Arrival')}</h3></div><div class="cjl-rows">${rows.join('')}</div></section>` : '';
    }

    function notesTile(){
      const ev = event();
      const instructions = first(ev.instructions, ev.notes, ev.description);
      const notes = row().notes;
      if (!instructions && !notes) return '';
      return `<section class="cjl-card"><div class="cjl-card-head"><h3>${H('cjl_instructions', 'Instructions')}</h3></div>${instructions ? `<div class="cjl-notes"><span class="cjl-label">${H('cjl_for_visit', 'For this visit')}</span>${esc(instructions)}</div>` : ''}${notes && notes !== instructions ? `<div class="cjl-notes"><span class="cjl-label">${H('cjl_project_notes', 'Project notes')}</span>${esc(notes)}</div>` : ''}</section>`;
    }

    function todosTile(){
      const todos = arr(facts.todos);
      const open = todos.filter((todo) => clean(todo.status) !== 'completed');
      if (!open.length || !window.FirstMateCrew?.todoRowHtml) return '';
      return `<section class="cjl-card" data-cjl-todos><div class="cjl-card-head"><h3>${H('cjl_todos', 'To-dos')}</h3><small>${H('cjl_open_count', '{count} open', { count: open.length })}</small></div><div class="crew-todo-list">${open.map((todo) => window.FirstMateCrew.todoRowHtml(todo)).join('')}</div></section>`;
    }

    // A plain tick can be checked here; anything that needs a rating, a photo or a note opens the Checklists tab.
    const plainItem = (item) => !clean(item.item_type) || clean(item.item_type) === 'checkbox' ? !arr(item.evidence_requirements || item.requirements).length && item.requires_photo !== true : false;
    function checklistsTile(){
      const lists = arr(facts.checklists).filter((list) => arr(list.items).length);
      if (!lists.length) return '';
      const items = lists.flatMap((list) => arr(list.items));
      const done = items.filter((item) => item.completed).length;
      const open = lists.flatMap((list) => arr(list.items).filter((item) => !item.completed).map((item) => ({ list, item }))).slice(0, 6);
      return `<section class="cjl-card"><div class="cjl-card-head"><h3>${H('cjl_checklists', 'Checklists')}</h3><small>${H('cjl_done_of', '{done} of {total} done', { done, total: items.length })}</small></div><div class="cjl-bar"><span style="width:${Math.round(done / Math.max(1, items.length) * 100)}%"></span></div>${open.map(({ list, item }) => `<button type="button" class="cjl-check" data-cjl-check="${esc(list.id)}::${esc(item.id)}" data-cjl-plain="${plainItem(item) ? '1' : ''}"><i class="fa-solid fa-check"></i><span>${esc(first(item.title, item.label, item.description, T('cjl_item', 'Item')))}</span></button>`).join('')}<button type="button" class="cjl-btn" data-cjl-tab="crew_checklists"><i class="fa-solid fa-list-check"></i>${H('cjl_open_checklists', 'Open checklists')}</button></section>`;
    }

    function materialsTile(){
      const lists = arr(obj(facts.materials).material_lists || obj(facts.materials).lists || facts.materials);
      if (!lists.length) return '';
      const rows = lists.slice(0, 4).map((list) => {
        const items = arr(list.current_items || list.items || list.line_items);
        const order = obj(arr(list.orders)[0]);
        const status = clean(order.delivery_status || list.delivery_status).replace(/_/g, ' ');
        return `<div class="cjl-row"><span>${esc(first(list.title, list.name, T('cjl_materials', 'Materials')))}</span><strong>${esc(status ? `${T('cjl_items', '{count} items', { count: items.length })} · ${status}` : T('cjl_items', '{count} items', { count: items.length }))}</strong></div>`;
      }).join('');
      return `<section class="cjl-card"><div class="cjl-card-head"><h3>${H('cjl_materials', 'Materials')}</h3></div><div class="cjl-rows">${rows}</div><button type="button" class="cjl-btn" data-cjl-tab="crew_materials"><i class="fa-solid fa-boxes-stacked"></i>${H('cjl_open_materials', 'Open materials')}</button></section>`;
    }

    function photosTile(){
      const photos = arr(facts.photos);
      const shown = photos.slice(0, 6);
      return `<section class="cjl-card"><div class="cjl-card-head"><h3>${H('cjl_photos', 'Photos')}</h3>${photos.length ? `<small>${esc(String(photos.length))}</small>` : ''}</div>${shown.length ? `<div class="cjl-photos">${shown.map((photo) => `<img src="${esc(photo.thumb)}" alt="" loading="lazy" decoding="async">`).join('')}</div>` : `<p class="cjl-muted">${H('cjl_no_photos', 'No photos of this job yet.')}</p>`}<button type="button" class="cjl-btn" data-cjl-tab="photos"><i class="fa-solid fa-camera"></i>${photos.length ? H('cjl_open_photos', 'Open photos') : H('cjl_add_photos', 'Add photos')}</button></section>`;
    }

    function widgetTile(tile){
      const config = obj(tile.config);
      if (!clean(config.id)) return '';
      if (!window.FirstMateWidgets) Promise.resolve(window.FirstMateEmbeddableApps?.need?.('FirstMateWidgets')).catch(() => null);
      const reference = { id: config.id, version: clean(config.version) || '1', config: obj(config.config), target: { scope: 'project', organizationId: oid, projectId: pid } };
      return `<section class="cjl-card cjl-widget"><fm-platform-widget reference="${esc(JSON.stringify(reference))}" surface="project"></fm-platform-widget></section>`;
    }

    const RENDER = { job_header: headerTile, actions: actionsTile, arrival: arrivalTile, notes: notesTile, todos: todosTile, checklists: checklistsTile, materials: materialsTile, photos: photosTile, widget: widgetTile };
    const NEEDS = { todos: 'todos', checklists: 'checklists', materials: 'materials', photos: 'photos' };

    // ---- data

    async function loadFact(name){
      if (loading.has(name) || facts[name] !== null) return;
      loading.add(name);
      try {
        await Promise.resolve();
        if (name === 'todos') facts.todos = window.FirstMateCrew?.crewTodos?.(await api().todos(oid, pid)) || [];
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
    async function loadLayout(){
      layoutAnswer = await api().jobLayout(oid, pid, eventId(context));
    }

    // ---- drawing

    function frame(){
      const tiles = arr(layoutAnswer?.layout?.tiles);
      const keys = tiles.map((tile) => tile.key).join('|');
      if (shell.dataset.keys === keys && shell.querySelector('.cjl-grid')) return;
      visitHandle?.destroy?.(); visitHandle = null;
      shell.dataset.keys = keys;
      shell.innerHTML = `<div class="cjl-grid">${tiles.map((tile) => `<div class="cjl-tile ${Number(tile.w) >= 2 ? 'w2' : ''}" data-cjl-tile="${esc(tile.key)}" data-cjl-kind="${esc(tile.tile)}"></div>`).join('')}</div>`;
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
    }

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

    function bindTile(tile, host){
      host.querySelectorAll('[data-cjl-tab]').forEach((button) => button.addEventListener('click', () => openTab(button.dataset.cjlTab)));
      host.querySelectorAll('[data-cjl-step]').forEach((button) => button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          visit = await api().visitAction(oid, pid, button.dataset.cjlStep, { event_id: clean(visit?.event?.id) });
          renderTiles();
        } catch (error) {
          button.disabled = false;
          window.PortalToast?.error?.(error?.message || T('cjl_update_failed', 'Could not update the visit.'));
        }
      }));
      if (tile.tile === 'todos') window.FirstMateCrew?.bindTodoRows?.(host, arr(facts.todos), context, async () => { facts.todos = null; await loadFact('todos'); });
      host.querySelectorAll('[data-cjl-check]').forEach((button) => button.addEventListener('click', async () => {
        if (!button.dataset.cjlPlain) { openTab('crew_checklists'); return; }
        const [listId, itemId] = String(button.dataset.cjlCheck).split('::');
        button.disabled = true;
        try {
          await api().updateItemInChecklist(oid, pid, listId, itemId, { completed: true });
          facts.checklists = null;
          await loadFact('checklists');
        } catch (error) {
          button.disabled = false;
          window.PortalToast?.error?.(error?.message || T('cjl_check_failed', 'Could not update the checklist.'));
        }
      }));
    }

    function tick(){
      clearInterval(ticker);
      if (!shell.querySelector('[data-cjl-elapsed]')) return;
      ticker = setInterval(() => {
        if (destroyed) return clearInterval(ticker);
        shell.querySelectorAll('[data-cjl-elapsed]').forEach((node) => { node.textContent = duration(Date.now() - Date.parse(node.dataset.cjlElapsed)); });
      }, 30000);
    }

    async function load(){
      try {
        await Promise.all([loadLayout(), loadVisit()]);
        if (destroyed) return;
        if (!arr(layoutAnswer?.layout?.tiles).length) throw new Error('empty layout');
        frame();
        renderTiles();
      } catch (error) {
        if (destroyed) return;
        // No layout (an older server, or none reachable): the visit page as it was.
        if (!layoutAnswer && options.onUnavailable) { options.onUnavailable(); return; }
        shell.innerHTML = `<div class="cjl-state"><div><i class="fa-solid fa-triangle-exclamation"></i><strong>${esc(error?.message || T('cjl_load_failed', 'Could not load this job.'))}</strong></div></div>`;
      }
    }

    // The organization's or this person's crew job layout changed (an agent or an admin): draw the new one at once.
    stopRealtime = window.PlatformRealtime?.subscribe?.(oid, '', (message) => {
      if (clean(message?.topic) !== 'overview.layout' || clean(obj(message.payload).surface) !== 'crew_job') return;
      loadLayout().then(() => { if (!destroyed) { frame(); renderTiles(); } }).catch(() => null);
    }) || null;

    void load();
    return {
      destroy(){ destroyed = true; clearInterval(ticker); try { stopRealtime?.(); } catch (_) {} visitHandle?.destroy?.(); context.setHeaderIdentity?.(null); root.innerHTML = ''; },
      deactivate(){ active = false; context.setHeaderIdentity?.(null); },
      activate(next = {}){ Object.assign(context, next); active = true; applyHeaderIdentity(); },
      setActive(value, next = {}){ Object.assign(context, next); active = !!value; if (value) applyHeaderIdentity(); else context.setHeaderIdentity?.(null); },
      reload: () => { facts.todos = facts.checklists = facts.materials = facts.photos = null; return load(); }
    };
  }

  window.FirstMateCrewJob = Object.freeze({ mount, visitStage, shortAddress });
})();
