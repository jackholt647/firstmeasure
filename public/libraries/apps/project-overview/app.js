/* public/libraries/apps/project-overview/app.js
 * The project Overview (GP-503, docs/architecture/project-overview.md): where the job is, at a glance.
 *
 * It sits beside the open details tray (contact, address and measurements live there, so nothing here repeats them):
 *   - the header: the journey (Lead, Sold, In progress, Done, the current one lit) and, on the same row, the one thing
 *     that happens next with the one button that does it. It is the tab's app header, so the project's agent opens
 *     under it, inside the overview;
 *   - tiles from a layout: a grid of 4 columns whose rows share the tab's height. The layout is data
 *     (project-overview.layout: the person's own, else the config library's default), each tile a kind drawn here
 *     (schedule, proposal, money, materials, checklists, photos, a Stats number, a platform widget) with a width, a
 *     height share and the stages it shows at. The person's agent changes it with overview.layout.save; the open tab
 *     hears it on the realtime topic overview.layout and redraws.
 * The tab never scrolls on a desktop: photos shrink first, and rows that still do not fit wait behind "Show N more".
 *
 * Quick actions use each app's own dialog or writer (book through the schedule app, take a payment in Money, a
 * proposal in Docs, photos into the Photos tab's upload). Data comes from each app's browser API; there are no routes
 * of our own. Background updates (realtime, other apps' refresh events, a slow PlatformAttention poll while the tab
 * shows) re-read only what they concern and patch the drawn nodes with PlatformUI.patchChildren
 * (docs/architecture/incremental-refresh.md). The old Overview (project-map/app.js) keeps the report order's map: no
 * #rMap, no Portal.modules.projectMap here.
 */
(function(){
  // Scheduled work reads in the company's time zone, not the device's (platform-scheduling/company-time.js).
  const Date = window.FirstMateCompanyTime?.Date || globalThis.Date;
  const Intl = window.FirstMateCompanyTime?.Intl || globalThis.Intl;
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  const NS = 'project-overview';
  /** User-visible text, through the platform language catalog. `{name}` placeholders take `values`. */
  function T(key, english, values){
    const text = globalThis.PlatformLanguage?.text(NS, key, english, values) ?? english;
    return values ? String(text).replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match)) : text;
  }

  const state = {
    root: null,
    body: null,
    host: null,
    context: null,
    projectId: '',
    orgId: '',
    active: false,
    phase: '',
    data: {},
    off: {},
    loading: {},
    lastHtml: '',
    dirty: new Set(),
    refreshTimer: 0,
    poll: null,
    stopRealtime: null,
    agentObserver: null,
    agentOpen: false,
    loadedAt: 0,
    generation: 0,
    // The layout (project-overview.layout), kept across projects: it is the person's, not the project's.
    layout: null,
    layoutSource: '',
    layoutLoading: false,
    // Rows that fit the tab's height (Infinity until measured), and whether the person asked for the rest.
    fitRows: Infinity,
    showAll: false,
    resize: null,
    // Stats numbers by tile key: { status: 'loading' | 'ready' | 'off', value, signature }.
    stats: {},
    widgetsLoading: false
  };

  // ---------------------------------------------------------------------------------------------------------------
  // Small helpers

  const clean = (value) => String(value ?? '').trim();
  const array = (value) => (Array.isArray(value) ? value : []);
  const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  function firstText(...values){
    for (const value of values) { const text = clean(value); if (text) return text; }
    return '';
  }
  function locale(){ return clean(document.documentElement.lang) || undefined; }
  function money(cents, currency){
    const value = Number(cents || 0) / 100;
    try { return new Intl.NumberFormat(locale(), { style:'currency', currency: currency || 'USD', maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2 }).format(value); }
    catch (_) { return `$${value.toFixed(0)}`; }
  }
  function toDate(value){
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  function dayDiff(date){
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const that = new Date(date); that.setHours(0, 0, 0, 0);
    return Math.round((that - today) / 86400000);
  }
  function dayLabel(date){
    if (!date) return '';
    const days = dayDiff(date);
    if (days === 0) return T('today', 'Today');
    if (days === 1) return T('tomorrow', 'Tomorrow');
    if (days === -1) return T('yesterday', 'Yesterday');
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return new Intl.DateTimeFormat(locale(), sameYear ? { weekday:'short', month:'short', day:'numeric' } : { month:'short', day:'numeric', year:'numeric' }).format(date);
  }
  /** dayLabel for the middle of a sentence ("today", not "Today"). */
  function inlineDay(date){
    const label = dayLabel(date);
    return Math.abs(dayDiff(date)) <= 1 ? label.toLowerCase() : label;
  }
  function timeLabel(date){
    return date ? new Intl.DateTimeFormat(locale(), { hour:'numeric', minute:'2-digit' }).format(date) : '';
  }
  function shortDate(value){
    const date = toDate(value);
    if (!date) return '';
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return new Intl.DateTimeFormat(locale(), sameYear ? { month:'short', day:'numeric' } : { month:'short', day:'numeric', year:'numeric' }).format(date);
  }

  function host(){ return state.host || {}; }
  function project(){
    try { return host().getProject?.() || state.context?.project || {}; } catch (_) { return state.context?.project || {}; }
  }
  function currentProjectId(){
    const current = project();
    return firstText(current?.platform_project_id, current?.id, state.context?.projectId);
  }
  function currentOrgId(){
    return firstText(state.context?.orgId, window.__APP?.userOrgId, window.Portal?.currentUser?.organization_id);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Where the project is. Read from the project itself (its lifecycle and schedule), so the journey draws at once and
  // decides which of the other apps are read at all.

  const PHASES = [
    { id:'lead', icon:'fa-user-plus', color:'', label: () => T('ph_lead', 'Lead') },
    { id:'sold', icon:'fa-handshake', color:'', label: () => T('ph_sold', 'Sold') },
    { id:'work', icon:'fa-helmet-safety', color:'', label: () => T('ph_work', 'In progress') },
    { id:'done', icon:'fa-flag-checkered', color:'', label: () => T('ph_done', 'Done') }
  ];
  const LOST_COLOR = '#98a2b3';

  function eventStart(event){
    try { const date = window.PlatformScheduling?.eventStart?.(event); if (date instanceof Date && Number.isFinite(date.getTime())) return date; } catch (_) {}
    return toDate(event?.start_at || event?.start || event?.scheduled_at);
  }
  function eventEnd(event){ return toDate(event?.end_at || event?.end); }
  function eventScheduled(event){
    try { if (typeof window.PlatformScheduling?.eventIsScheduled === 'function') return window.PlatformScheduling.eventIsScheduled(event); } catch (_) {}
    return !['unscheduled', 'cancelled', 'canceled', 'deleted'].includes(clean(event?.status).toLowerCase()) && !!eventStart(event);
  }
  function eventIsAppointment(event){
    const type = clean(event?.event_type_default_id || event?.event_type_id || event?.type_id || event?.type).toLowerCase();
    return /appointment|sales|consult|estimate|inspection/.test(type);
  }
  function eventIsDelivery(event){
    const type = clean(event?.event_type_default_id || event?.event_type_id || event?.type_id || event?.type).toLowerCase();
    return /deliver/.test(type) || /\bdeliver/i.test(clean(event?.title));
  }
  function eventWho(event){
    const users = array(event?.assigned_users).map((user) => firstText(user?.name, user?.email)).filter(Boolean);
    if (users.length) return users.join(', ');
    return array(event?.resource_refs)
      .filter((ref) => ['organization_user', 'resource_group', 'organization_connection'].includes(ref?.kind) && ref.role !== 'operator')
      .map((ref) => clean(ref.name)).filter(Boolean).join(', ');
  }
  function events(){
    const list = state.data.events || array(project()?.events);
    return list.filter((event) => event && !clean(event.parent_event_id)).filter(eventScheduled)
      .map((event) => ({ event, start: eventStart(event), end: eventEnd(event), appointment: eventIsAppointment(event), delivery: eventIsDelivery(event) }))
      .filter((entry) => entry.start)
      .sort((a, b) => a.start - b.start);
  }
  /** Before the sale every booking is an appointment (a repair's visit is booked as work, but nothing is built yet). */
  function scheduleFacts(beforeSale = false){
    const now = Date.now();
    const all = events();
    const work = beforeSale ? [] : all.filter((entry) => !entry.appointment && !entry.delivery);
    const appointments = beforeSale ? all : all.filter((entry) => entry.appointment);
    const ended = (entry) => (entry.end || entry.start).getTime() < now;
    const upcomingWork = work.filter((entry) => !ended(entry));
    return {
      all,
      work,
      appointments,
      nextAppointment: appointments.find((entry) => !ended(entry)) || null,
      lastAppointment: appointments.filter(ended).pop() || null,
      nextWork: upcomingWork[0] || null,
      workToday: work.find((entry) => entry.start.getTime() <= now && !ended(entry)) || work.find((entry) => !ended(entry) && dayDiff(entry.start) === 0) || null,
      // The day the crew is first booked, the job is in progress.
      workStarted: work.some((entry) => entry.start.getTime() <= now || dayDiff(entry.start) === 0),
      lastWork: work.filter(ended).pop() || null,
      firstWork: work[0] || null
    };
  }

  function scopes(){
    return array(object(project().work_projection).instances).filter((instance) => !['canceled', 'cancelled'].includes(clean(instance?.status).toLowerCase()));
  }

  /** The project's phase: lead, sold, work, done or lost, plus the facts the journey prints. */
  function stage(){
    const current = project();
    const life = object(current.lifecycle || object(current.work_projection).lifecycle);
    const status = clean(life.status).toLowerCase();
    const running = scopes();
    const sales = running.filter((scope) => scope.sales === true);
    const jobs = running.filter((scope) => scope.sales !== true);
    const soldAt = toDate(life.sold_at || current.won_at);
    // A job with no sales scope running is past the sale (docs/architecture/opportunities.md: only a new lead or a
    // sales scope is an opportunity).
    const sold = !!soldAt || (jobs.length > 0 && !sales.some((entry) => clean(entry.status) === 'active'));
    const schedule = scheduleFacts(!sold);
    const scope = (jobs.find((entry) => clean(entry.status) === 'active') || sales.find((entry) => clean(entry.status) === 'active') || running[0] || null);
    const base = { soldAt, scope, schedule, doneAt: toDate(life.completed_at), closedAt: toDate(life.canceled_at) };
    if (status === 'lost' || status === 'canceled') return { ...base, phase:'lost', lost: status === 'lost' };
    if (status === 'completed') return { ...base, phase:'done' };
    if (!sold) return { ...base, phase:'lead', newLead: life.new_lead === true || !running.length };
    if (schedule.workStarted) return { ...base, phase:'work' };
    return { ...base, phase:'sold', scheduled: !!schedule.nextWork };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Data: each section reads through its app's own API, and only when the stage shows it. A section the organization
  // does not have is `off` and its tile is left out.

  const SECTIONS = ['plans', 'photos', 'events', 'materials', 'money', 'docs', 'checklists'];
  // What the header's next step reads at each stage; the tiles add their own (TILE_SECTIONS).
  const HEADER_NEEDS = { lead: ['plans', 'docs'], sold: [], work: [], done: ['money'], lost: [] };
  function needed(phase = state.phase){
    const names = new Set(HEADER_NEEDS[phase] || []);
    for (const tile of layoutTiles(phase)) for (const name of TILE_SECTIONS[tile.tile] || []) names.add(name);
    return [...names];
  }

  function sectionEnabled(name){
    const ctx = state.context || {};
    if (name === 'photos') return ctx.projectPhotosEnabled !== false && !!(window.PlatformAPI?.media?.list || host().getPhotos);
    if (name === 'events') return ctx.schedulePreviewAvailable !== false;
    if (name === 'materials') return ctx.materialsEnabled === true && !!window.MaterialsAPI?.projects?.list;
    if (name === 'money') return ctx.moneyEnabled === true && !!window.PaymentsAPI?.projects?.summary;
    if (name === 'docs') return ctx.projectDocsEnabled !== false && !!window.DocumentsAPI?.documents?.listForProject;
    if (name === 'checklists') return !!window.CrewAPI?.projects?.checklists;
    if (name === 'plans') return !!window.PlatformAPI?.work?.plans;
    return true;
  }

  function isCapabilityError(error){
    const text = clean(error?.message || error).toLowerCase();
    return Number(error?.status) === 403 || Number(error?.status) === 404 || /not enabled|not available|capability|disabled|forbidden/.test(text);
  }

  const loaders = {
    async plans(oid, pid){
      const result = await window.PlatformAPI.work.plans(oid, pid, { includeTree:true });
      return array(result?.plans).filter((plan) => !clean(plan?.canceled_at) && clean(plan?.status) !== 'canceled');
    },
    async photos(oid, pid){
      const fromHost = array(host().getPhotos?.());
      let media = null;
      if (window.PlatformAPI?.media?.list) {
        const result = await window.PlatformAPI.media.list(oid, { project_id: pid }).catch(() => null);
        media = result ? array(result.media) : null;
      }
      const receipt = window.Portal?.PhotoFeed?.isReceiptMedia;
      const items = (media || fromHost).filter((item) => {
        if (!item || typeof item !== 'object') return false;
        if (item.kind === 'external_image' || item.source === 'google_static_map' || item.is_top_down_thumbnail) return false;
        if (typeof receipt === 'function' && receipt(item)) return false;
        const kind = clean(item.kind || item.media_type || item.metadata?.media_type || item.content_type || item.mime_type || item.type).toLowerCase();
        const tags = array(item.tags).map((tag) => clean(tag).toLowerCase());
        if (tags.includes('receipt') || clean(item.collection) === 'receipts' || item.receipt) return false;
        return !kind || kind.startsWith('image') || kind.startsWith('video') || kind === 'photo';
      });
      return items.map((item) => {
        const id = firstText(item.media_id, item.id);
        const video = /video/i.test(clean(item.kind || item.media_type || item.metadata?.media_type || item.content_type || item.mime_type));
        const thumb = firstText(id && window.PlatformAPI?.media?.thumbnailUrl ? window.PlatformAPI.media.thumbnailUrl(oid, id, 480) : '', item.thumb, item.thumbnail_url, item.src, item.url);
        const aerial = /satellite|top_down|static_map/.test(clean(item.metadata?.source || item.source));
        return { id, thumb, video, aerial, at: firstText(item.taken_at, item.metadata?.taken_at, item.metadata?.uploaded_at, item.uploaded_at, item.created_at), label: firstText(item.metadata?.label, item.label, item.alt, item.name) };
      }).filter((item) => item.thumb)
        // Real photos first, newest first; the report's top-down satellite image is the fallback picture of the house.
        .sort((a, b) => (a.aerial - b.aerial) || ((toDate(b.at)?.getTime() || 0) - (toDate(a.at)?.getTime() || 0)));
    },
    // The project's own schedule items; a background refresh reads the project again so a booking made elsewhere shows.
    async events(oid, pid){
      if (!window.PlatformAPI?.projects?.get) return array(project()?.events);
      const result = await window.PlatformAPI.projects.get(oid, pid).catch(() => null);
      return result?.document?.data ? array(result.document.data.events) : array(project()?.events);
    },
    async materials(oid, pid){
      const result = await window.MaterialsAPI.projects.list(oid, pid);
      return array(result?.material_lists).filter((list) => !clean(list?.archived_at) && !list?.archived);
    },
    async money(oid, pid){
      const result = await window.PaymentsAPI.projects.summary(oid, pid);
      return object(result?.summary);
    },
    async docs(oid, pid){
      const result = await window.DocumentsAPI.documents.listForProject(oid, pid);
      return array(result?.documents).filter((doc) => !clean(doc?.archived_at) && !clean(doc?.deleted_at) && clean(doc?.status).toLowerCase() !== 'archived');
    },
    async checklists(oid, pid){
      const result = await window.CrewAPI.projects.checklists(oid, pid);
      return array(result?.checklists);
    }
  };

  async function load(names, options = {}){
    const oid = state.orgId, pid = state.projectId, generation = state.generation;
    if (!oid || !pid) return;
    await Promise.all(names.map(async (name) => {
      if (!sectionEnabled(name)) { state.off[name] = true; return; }
      if (!options.quiet) state.loading[name] = true;
      try {
        const value = await loaders[name](oid, pid);
        if (generation !== state.generation) return;
        state.data[name] = value;
        state.off[name] = false;
      } catch (error) {
        if (generation !== state.generation) return;
        if (isCapabilityError(error)) state.off[name] = true;
        else if (!(name in state.data)) state.data[name] = null;
      } finally {
        if (generation === state.generation) state.loading[name] = false;
      }
      if (!options.quiet) render();
    }));
    if (generation === state.generation) state.loadedAt = Date.now();
    if (options.quiet && generation === state.generation) render();
  }

  /** Reads what the current stage shows and has not been read yet (a stage change brings new tiles). */
  function loadMissing(){
    const missing = needed().filter((name) => !(name in state.data) && !state.loading[name] && !state.off[name]);
    if (missing.length) void load(missing);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Derived facts for the tiles

  function walk(nodes, visit, parents = []){
    for (const node of array(nodes)) {
      visit(node, parents);
      walk(node.children, visit, [...parents, node]);
    }
  }
  function nextTodo(){
    const todos = [];
    for (const plan of array(state.data.plans)) {
      walk(plan.root_nodes, (node) => {
        if (!node.actionable || !['ready', 'active'].includes(clean(node.status))) return;
        todos.push({ id: node.id, title: clean(node.title), due: toDate(node.due_at) });
      });
    }
    return todos.filter((todo) => todo.title).sort((a, b) => (a.due?.getTime() || Infinity) - (b.due?.getTime() || Infinity))[0] || null;
  }

  function docStatus(doc){
    try { const progress = window.FMDocModel?.documentProgress?.(doc); if (progress) return clean(progress).toLowerCase(); } catch (_) {}
    if (clean(doc?.signed_at)) return 'signed';
    return clean(object(doc?.summary).status || doc?.status || 'draft').toLowerCase();
  }
  const SIGNED_DOC = new Set(['signed', 'accepted', 'completed', 'paid']);
  const WAITING_DOC = new Set(['sent', 'viewed', 'opened', 'issued', 'open', 'awaiting_signature', 'pending_signature', 'in_progress', 'partially_signed']);
  const DEAD_DOC = new Set(['declined', 'expired', 'void', 'voided']);
  /** The document that tells the sale's story: a signed one, else one waiting on the customer, else the newest draft. */
  function keyDocument(){
    const docs = array(state.data.docs).slice().sort((a, b) => (toDate(b.updated_at || b.created_at)?.getTime() || 0) - (toDate(a.updated_at || a.created_at)?.getTime() || 0));
    const withStatus = docs.map((doc) => ({ doc, status: docStatus(doc) }));
    return withStatus.find((entry) => SIGNED_DOC.has(entry.status))
      || withStatus.find((entry) => WAITING_DOC.has(entry.status))
      || withStatus.find((entry) => !DEAD_DOC.has(entry.status))
      || withStatus[0] || null;
  }

  function moneyFacts(){
    const summary = state.data.money;
    if (!summary) return null;
    const total = Number(summary.project_total_cents ?? summary.projected_revenue_cents ?? 0);
    const collected = Number(summary.total_collected_cents || 0);
    const remaining = Math.max(0, Number(summary.total_remaining_cents ?? (total - collected)));
    const currency = firstText(summary.currency, summary.expense_summary?.currency, 'USD');
    return { total, collected, remaining, currency };
  }

  function listItemCount(list){ return array(list?.current_items || list?.items).length; }
  function listProgress(list){
    const delivery = clean(list?.delivery_status).toLowerCase();
    const status = clean(list?.status).toLowerCase();
    if (delivery === 'delivered' || status === 'delivered') return 2;
    if (status === 'ordered' || status === 'partially_delivered' || delivery === 'partially_delivered' || clean(list?.ordered_at)) return 1;
    return 0;
  }
  function materialFacts(){
    const lists = array(state.data.materials).filter((list) => clean(list.resource_type || 'material') === 'material' && listItemCount(list) > 0);
    const ordered = lists.filter((list) => listProgress(list) >= 1).length;
    const delivered = lists.filter((list) => listProgress(list) >= 2).length;
    return { lists, ordered, delivered };
  }

  function checklistFacts(){
    let total = 0, done = 0;
    for (const list of array(state.data.checklists)) {
      for (const item of array(list.items)) {
        if (clean(item?.deleted_at)) continue;
        total += 1;
        if (item.completed) done += 1;
      }
    }
    return { total, done };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Rendering. Every block carries data-po2-key so a refresh patches it in place.

  function icon(name){ return `<i class="fas ${esc(name)}" aria-hidden="true"></i>`; }

  function journey(facts){
    const lostPhase = facts.phase === 'lost';
    // A lost or closed project stops where it was: before or after the sale.
    const reached = lostPhase ? (facts.soldAt ? 1 : 0) : PHASES.findIndex((phase) => phase.id === facts.phase);
    const dates = { lead: shortDate(project().created_at), sold: shortDate(facts.soldAt), work: facts.phase !== 'sold' ? shortDate(facts.schedule.firstWork?.start) : '', done: shortDate(facts.doneAt) };
    const steps = PHASES.map((phase, index) => {
      const cls = index < reached ? 'done' : (index === reached ? (lostPhase ? 'stopped' : 'now') : 'next');
      const mark = cls === 'done' ? 'fa-check' : (cls === 'stopped' ? 'fa-xmark' : phase.icon);
      const date = cls === 'next' ? '' : dates[phase.id] || '';
      return `<li class="po2-step is-${cls}" ${cls === 'stopped' ? `style="--c:${LOST_COLOR}"` : ''} data-po2-key="step-${phase.id}"${cls === 'now' ? ' aria-current="step"' : ''}>
        <span class="po2-dot">${icon(mark)}</span>
        <span class="po2-step-label">${esc(phase.label())}${date ? `<small>${esc(date)}</small>` : ''}</span>
      </li>`;
    }).join('');
    return `<ol class="po2-journey" aria-label="${esc(T('journey_label', 'Where this project is'))}" data-po2-key="journey">${steps}</ol>`;
  }

  /** The one thing that happens next at this stage, and the button that does it. */
  function nextStep(facts){
    const { schedule } = facts;
    const appointmentWhen = (entry) => [entry.event.all_day === true ? T('all_day', 'All day') : timeLabel(entry.start), eventWho(entry.event)].filter(Boolean).join(' · ');
    if (facts.phase === 'lead') {
      const key = keyDocument();
      if (key && WAITING_DOC.has(key.status)) return {
        about:'docs', icon:'fa-file-signature', title: T('next_proposal_waiting', 'Waiting for a signature'),
        sub: T('next_proposal_sent', '{title} · sent {when}', { title: firstText(key.doc.title, T('proposal', 'Proposal')), when: shortDate(key.doc.sent_at || key.doc.updated_at || key.doc.created_at) }),
        primary: { act:'doc', label: T('open', 'Open'), icon:'fa-arrow-right', attrs:` data-po2-doc="${esc(key.doc.id)}"` }
      };
      if (key && SIGNED_DOC.has(key.status)) return {
        about:'docs', icon:'fa-circle-check', title: T('next_signed', 'Signed. Mark it sold'),
        sub: firstText(key.doc.title, T('proposal', 'Proposal')),
        primary: { act:'tray', label: T('open_todos', 'To-dos'), icon:'fa-list-check', attrs:' data-po2-tray="todo"' }
      };
      if (schedule.nextAppointment) return {
        about:'appointment', icon:'fa-calendar-check', title: T('next_appointment', 'Appointment {when}', { when: inlineDay(schedule.nextAppointment.start) }),
        sub: appointmentWhen(schedule.nextAppointment),
        primary: { act:'open', label: T('schedule', 'Schedule'), icon:'fa-calendar-days', attrs:' data-po2-tab="schedule"' }
      };
      const todo = nextTodo();
      if (todo) return {
        icon:'fa-circle-dot', title: todo.title,
        sub: todo.due ? T('due_when', 'Due {when}', { when: inlineDay(todo.due) }) : firstText(facts.scope?.stage_title, T('ph_lead', 'Lead')),
        primary: { act:'tray', label: T('open_todos', 'To-dos'), icon:'fa-list-check', attrs:' data-po2-tray="todo"' }
      };
      if (schedule.lastAppointment) return {
        icon:'fa-file-signature', title: T('next_send_proposal', 'Send a proposal'),
        sub: T('met_on', 'Met {when}', { when: inlineDay(schedule.lastAppointment.start) }),
        primary: { act:'new-doc', label: T('new_proposal', 'New proposal'), icon:'fa-plus' }
      };
      return {
        about:'appointment', icon:'fa-calendar-plus', title: T('next_book_appointment', 'Book an appointment'),
        sub: facts.newLead ? T('new_lead', 'New lead') : firstText(facts.scope?.stage_title),
        primary: { act:'book', label: T('book', 'Book'), icon:'fa-calendar-plus', attrs:' data-po2-kind="sales_appointment"' }
      };
    }
    if (facts.phase === 'sold') {
      if (schedule.nextWork) return {
        about:'work', icon:'fa-calendar-check', title: T('next_work_starts', 'Work starts {when}', { when: inlineDay(schedule.nextWork.start) }),
        sub: [firstText(schedule.nextWork.event.title), eventWho(schedule.nextWork.event)].filter(Boolean).join(' · '),
        primary: { act:'open', label: T('schedule', 'Schedule'), icon:'fa-calendar-days', attrs:' data-po2-tab="schedule"' }
      };
      return {
        about:'work', icon:'fa-calendar-plus', title: T('next_ready_to_schedule', 'Ready to schedule'), tone:'attention',
        sub: facts.soldAt ? T('sold_on', 'Sold {when}', { when: inlineDay(facts.soldAt) }) : firstText(facts.scope?.stage_title),
        primary: { act:'book', label: T('schedule_work', 'Schedule work'), icon:'fa-calendar-plus', attrs:' data-po2-kind="project_work"' }
      };
    }
    if (facts.phase === 'work') {
      // Nothing to press while the work goes on (GP-503): the photos tile takes photos.
      const camera = null;
      if (schedule.workToday) return {
        about:'work', icon:'fa-helmet-safety', title: T('next_on_site_today', 'On site today'),
        sub: [firstText(schedule.workToday.event.title), eventWho(schedule.workToday.event)].filter(Boolean).join(' · '), primary: camera
      };
      if (schedule.nextWork) return {
        about:'work', icon:'fa-calendar-day', title: T('next_on_site', 'Back on site {when}', { when: inlineDay(schedule.nextWork.start) }),
        sub: [firstText(schedule.nextWork.event.title), eventWho(schedule.nextWork.event)].filter(Boolean).join(' · '), primary: camera
      };
      return {
        about:'work', icon:'fa-flag-checkered', title: T('next_wrapping_up', 'Wrapping up'),
        sub: schedule.lastWork ? T('last_on_site', 'Last on site {when}', { when: inlineDay(schedule.lastWork.start) }) : firstText(facts.scope?.stage_title), primary: camera
      };
    }
    if (facts.phase === 'done') {
      const cash = moneyFacts();
      if (cash && cash.remaining > 0) return {
        about:'money', icon:'fa-hand-holding-dollar', title: T('next_collect', 'Collect {amount}', { amount: money(cash.remaining, cash.currency) }), tone:'attention',
        sub: facts.doneAt ? T('finished_on', 'Finished {when}', { when: inlineDay(facts.doneAt) }) : '',
        primary: { act:'money', label: T('take_payment', 'Take payment'), icon:'fa-hand-holding-dollar', attrs:' data-po2-view="take_payment"' }
      };
      return {
        icon:'fa-champagne-glasses', title: T('next_complete', 'Job complete'),
        sub: [facts.doneAt ? T('finished_on', 'Finished {when}', { when: inlineDay(facts.doneAt) }) : '', cash && cash.total > 0 ? T('paid_in_full', 'Paid in full') : ''].filter(Boolean).join(' · '),
        primary: { act:'ask', label: T('ask_review', 'Ask for a review'), icon:'fa-star', attrs:` data-po2-prompt="${esc(T('ask_review_send_prompt', 'Ask the customer for a review.'))}"` }
      };
    }
    return {
      icon:'fa-circle-xmark', title: facts.lost ? T('next_lost', 'Lost') : T('next_closed', 'Closed'),
      sub: facts.closedAt ? T('closed_on', 'Closed {when}', { when: inlineDay(facts.closedAt) }) : ''
    };
  }

  function hero(facts){
    const phase = PHASES.find((entry) => entry.id === facts.phase);
    const color = phase ? phase.color : LOST_COLOR;
    const next = nextStep(facts);
    const primary = next.primary
      ? `<button type="button" class="po2-primary" data-po2-act="${esc(next.primary.act)}"${next.primary.attrs || ''}>${icon(next.primary.icon)}<span>${esc(next.primary.label)}</span></button>`
      : '';
    // The journey and the next step are one row, and the tab's header (data-app-header, GP-503): the project's agent
    // opens under it, inside the overview, the way it does on the other tabs; the agent has its own button above.
    return `<section class="po2-hero${next.tone ? ` is-${next.tone}` : ''}" ${phase ? '' : `style="--stage:${color}"`} data-app-header data-po2-key="hero" data-po2-phase="${esc(facts.phase)}">
      ${journey(facts)}
      <div class="po2-next" data-po2-key="next">
        <span class="po2-next-icon">${icon(next.icon)}</span>
        <span class="po2-next-text"><strong>${esc(next.title)}</strong>${next.sub ? `<small>${esc(next.sub)}</small>` : ''}</span>
        ${primary ? `<span class="po2-next-acts">${primary}</span>` : ''}
      </div>
    </section>`;
  }

  // ---- tiles

  function ring(fraction, color, center){
    const r = 26, c = 2 * Math.PI * r;
    const f = Math.max(0, Math.min(1, Number(fraction) || 0));
    return `<span class="po2-ring" style="--rc:${esc(color)}"><svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="${r}" class="po2-ring-track"/>${f > 0 ? `<circle cx="32" cy="32" r="${r}" class="po2-ring-fill" stroke-dasharray="${(f * c).toFixed(1)} ${c.toFixed(1)}"/>` : ''}</svg><span class="po2-ring-center">${center}</span></span>`;
  }
  function tile({ key, tone, iconName, label, act, attrs = '', visual, value = '', sub = '', loading = false }){
    if (loading) return `<div class="po2-tile is-loading po2-tone-${tone}" data-po2-key="tile-${key}" aria-busy="true"><span class="po2-tile-label">${icon(iconName)}${esc(label)}</span><span class="po2-skel"></span><span class="po2-skel short"></span></div>`;
    return `<button type="button" class="po2-tile po2-tone-${tone}" data-po2-key="tile-${key}" data-po2-act="${esc(act)}"${attrs}>
      <span class="po2-tile-label">${icon(iconName)}${esc(label)}</span>
      <span class="po2-tile-body">${visual || ''}<span class="po2-tile-text">${value ? `<strong>${value}</strong>` : ''}${sub ? `<small>${sub}</small>` : ''}</span></span>
    </button>`;
  }
  function pending(name){ return !(name in state.data) && (state.loading[name] || !state.loadedAt); }

  function calendarPage(date, tone){
    if (!date) return `<span class="po2-cal is-empty po2-cal-${tone}"><small>&nbsp;</small><strong>${icon('fa-plus')}</strong></span>`;
    return `<span class="po2-cal po2-cal-${tone}"><small>${esc(new Intl.DateTimeFormat(locale(), { month:'short' }).format(date))}</small><strong>${date.getDate()}</strong></span>`;
  }

  function appointmentTile(facts){
    if (state.off.events) return '';
    const { nextAppointment, lastAppointment } = facts.schedule;
    const entry = nextAppointment || lastAppointment;
    return tile({
      key:'appointment', tone:'blue', iconName:'fa-calendar-days', label: T('appointment', 'Appointment'),
      act: entry ? 'open' : 'book', attrs: entry ? ' data-po2-tab="schedule"' : ' data-po2-kind="sales_appointment"',
      visual: calendarPage(entry?.start, 'blue'),
      value: esc(entry ? dayLabel(entry.start) : T('not_booked', 'Not booked')),
      sub: esc(entry ? (nextAppointment ? (entry.event.all_day === true ? T('all_day', 'All day') : timeLabel(entry.start)) : T('appointment_done', 'Done')) : T('tap_to_book', 'Tap to book'))
    });
  }
  function workTile(facts){
    if (state.off.events) return '';
    const { nextWork, lastWork } = facts.schedule;
    const entry = nextWork || lastWork;
    return tile({
      key:'work', tone:'blue', iconName:'fa-calendar-days', label: T('schedule', 'Schedule'),
      act: entry ? 'open' : 'book', attrs: entry ? ' data-po2-tab="schedule"' : ' data-po2-kind="project_work"',
      visual: calendarPage(entry?.start, 'blue'),
      value: esc(nextWork ? dayLabel(nextWork.start) : (lastWork ? dayLabel(lastWork.start) : T('not_scheduled', 'Not scheduled'))),
      sub: esc(nextWork ? (nextWork.event.all_day === true ? T('all_day', 'All day') : timeLabel(nextWork.start)) : (lastWork ? T('last_visit', 'Last day on site') : T('tap_to_schedule', 'Tap to schedule')))
    });
  }
  function proposalTile(facts){
    if (state.off.docs) return '';
    const label = T('proposal', 'Proposal');
    if (pending('docs')) return tile({ key:'docs', tone:'violet', iconName:'fa-file-signature', label, loading:true });
    const key = keyDocument();
    if (!key && facts.phase !== 'lead') return '';
    if (!key) return tile({ key:'docs', tone:'violet', iconName:'fa-file-signature', label, act:'new-doc', visual:`<span class="po2-badge-icon is-empty">${icon('fa-plus')}</span>`, value: esc(T('none_yet', 'None yet')), sub: esc(T('tap_to_create', 'Tap to create one')) });
    const status = key.status;
    const look = SIGNED_DOC.has(status) ? ['done', 'fa-check', T('signed', 'Signed')]
      : WAITING_DOC.has(status) ? ['wait', 'fa-hourglass-half', T('waiting', 'Waiting')]
        : DEAD_DOC.has(status) ? ['bad', 'fa-xmark', T('declined', 'Declined')]
          : ['draft', 'fa-pen', T('draft', 'Draft')];
    return tile({
      key:'docs', tone:'violet', iconName:'fa-file-signature', label: SIGNED_DOC.has(status) ? T('contract', 'Contract') : label,
      act:'doc', attrs:` data-po2-doc="${esc(key.doc.id)}"`,
      visual:`<span class="po2-badge-icon is-${look[0]}">${icon('fa-file-lines')}<em>${icon(look[1])}</em></span>`,
      value: esc(look[2]), sub: esc(firstText(key.doc.title, key.doc.name, label))
    });
  }
  function moneyTile(facts){
    if (state.off.money) return '';
    const label = T('money', 'Money');
    if (pending('money')) return tile({ key:'money', tone:'green', iconName:'fa-dollar-sign', label, loading:true });
    const cash = moneyFacts();
    if (!cash) return '';
    if (cash.total <= 0) return tile({ key:'money', tone:'green', iconName:'fa-dollar-sign', label, act:'open', attrs:' data-po2-tab="money"', visual: ring(0, 'var(--primary,#d93025)', icon('fa-dollar-sign')), value: esc(T('no_price', 'No price yet')), sub: '' });
    const fraction = cash.collected / cash.total;
    const paid = cash.remaining <= 0;
    return tile({
      key:'money', tone:'green', iconName:'fa-dollar-sign', label,
      act: !paid && facts.phase === 'done' ? 'money' : 'open', attrs: !paid && facts.phase === 'done' ? ' data-po2-view="take_payment"' : ' data-po2-tab="money"',
      visual: ring(fraction, 'var(--primary,#d93025)', `${Math.round(fraction * 100)}%`),
      value: esc(money(cash.total, cash.currency)),
      sub: paid ? `<span class="po2-good">${esc(T('paid_in_full', 'Paid in full'))}</span>` : esc(T('to_collect', '{amount} to collect', { amount: money(cash.remaining, cash.currency) }))
    });
  }
  function materialsTile(facts){
    if (state.off.materials) return '';
    // Named and drawn like the tab it opens (the organization may call it Operations, Ops, ...).
    const label = globalThis.PlatformTerminology?.get?.('scope.project_tab', '') || T('materials', 'Materials');
    if (pending('materials')) return tile({ key:'materials', tone:'amber', iconName:'fa-clipboard-list', label, loading:true });
    const { lists, ordered, delivered } = materialFacts();
    if (!lists.length) return tile({ key:'materials', tone:'amber', iconName:'fa-clipboard-list', label, act:'open', attrs:' data-po2-tab="materials"', visual:`<span class="po2-badge-icon is-empty">${icon('fa-plus')}</span>`, value: esc(T('none_yet', 'None yet')), sub: esc(T('tap_to_add', 'Tap to add')) });
    const total = lists.length;
    // Before work the question is "is it ordered?"; once ordered (or once work started), "has it arrived?".
    const tracking = ordered >= total || facts.phase === 'work' || facts.phase === 'done' ? 'delivered' : 'ordered';
    const count = tracking === 'delivered' ? delivered : ordered;
    const all = count >= total;
    const value = all
      ? (tracking === 'delivered' ? T('all_delivered', 'Delivered') : T('all_ordered', 'Ordered'))
      : (!ordered ? T('not_ordered', 'Not ordered') : (tracking === 'delivered' ? T('n_delivered', '{n} of {total} delivered', { n: count, total }) : T('n_ordered', '{n} of {total} ordered', { n: count, total })));
    return tile({
      key:'materials', tone:'amber', iconName:'fa-clipboard-list', label, act:'open', attrs:' data-po2-tab="materials"',
      visual: ring(count / total, 'var(--primary,#d93025)', all ? icon('fa-check') : `${count}/${total}`),
      value: esc(value),
      sub: !ordered ? `<span class="po2-warn">${esc(T('tap_to_order', 'Tap to order'))}</span>` : ''
    });
  }
  function checklistTile(facts){
    if (state.off.checklists) return '';
    const label = T('checklists', 'Checklists');
    if (pending('checklists')) return tile({ key:'checklists', tone:'teal', iconName:'fa-list-check', label, loading:true });
    const { total, done } = checklistFacts();
    if (!total) return facts.phase === 'done' ? '' : tile({ key:'checklists', tone:'teal', iconName:'fa-list-check', label, act:'open', attrs:' data-po2-tab="checklists"', visual:`<span class="po2-badge-icon is-empty">${icon('fa-plus')}</span>`, value: esc(T('none_yet', 'None yet')), sub: '' });
    return tile({
      key:'checklists', tone:'teal', iconName:'fa-list-check', label, act:'open', attrs:' data-po2-tab="checklists"',
      visual: ring(done / total, 'var(--primary,#d93025)', done >= total ? icon('fa-check') : `${Math.round((done / total) * 100)}%`),
      value: esc(done >= total ? T('all_done', 'All done') : T('n_of_total', '{n} of {total}', { n: done, total })),
      sub: done >= total ? '' : esc(T('n_left', '{n} left', { n: total - done }))
    });
  }

  // ---- photos: a mosaic that fills its cell, or with none yet a place to add them

  function photosCell(){
    if (state.off.photos) return '';
    const label = T('photos', 'Photos');
    if (pending('photos')) return `<section class="po2-photos" data-po2-key="photos" aria-busy="true"><div class="po2-mosaic" data-count="3"><span class="po2-photo is-skel"></span><span class="po2-photo is-skel"></span><span class="po2-photo is-skel"></span></div></section>`;
    const photos = array(state.data.photos);
    if (!photos.length) {
      // On a desktop the empty area takes dropped files; on a phone it opens the camera.
      const touch = touchDevice();
      return `<button type="button" class="po2-photos-empty" data-po2-key="photos-empty" data-po2-act="camera"${touch ? '' : ' data-po2-drop'}>
        <span class="po2-photos-empty-icon">${icon(photoAction().icon)}</span>
        <strong>${esc(touch ? T('take_photos', 'Take photos') : T('add_photos', 'Add photos'))}</strong>
        <small>${esc(touch ? T('none_yet', 'None yet') : T('drop_photos', 'Drop photos here, or click to choose'))}</small>
      </button>`;
    }
    // The newest photo large, a few more beside it, the count of the rest on the last one.
    const capacity = photos.length >= 5 ? 5 : (photos.length >= 3 ? 3 : photos.length);
    const shown = photos.slice(0, capacity);
    const extra = photos.length - shown.length;
    const thumbs = shown.map((photo, index) => `<button type="button" class="po2-photo" data-po2-act="open" data-po2-tab="photos" data-po2-key="ph-${esc(photo.id || index)}" title="${esc(photo.label || label)}"><img src="${esc(photo.thumb)}" alt="${esc(photo.label)}" loading="lazy" decoding="async">${photo.video ? `<span class="po2-photo-video">${icon('fa-play')}</span>` : ''}${index === shown.length - 1 && extra > 0 ? `<span class="po2-photo-more">+${extra}</span>` : ''}</button>`).join('');
    return `<section class="po2-photos" data-po2-key="photos" aria-label="${esc(label)}">
      <div class="po2-mosaic" data-count="${shown.length}" data-po2-key="mosaic">${thumbs}${shown.length === 1 ? `<button type="button" class="po2-photo-add" data-po2-act="camera" data-po2-drop>${icon(photoAction().icon)}<span>${esc(T('add_photos', 'Add photos'))}</span></button>` : ''}</div>
      ${shown.length > 1 ? `<button type="button" class="po2-photo-cam" data-po2-act="camera" title="${esc(photoAction().label)}" aria-label="${esc(photoAction().label)}">${icon(photoAction().icon)}</button>` : ''}
    </section>`;
  }

  // ---- a number from Stats about this project (tile kind `stat`)

  function statSpec(tile){
    const metric = object(tile.config?.metric);
    // This project only: the filter is ours, whatever the layout says.
    return { ...metric, filters: [...array(metric.filters).filter((filter) => clean(filter?.field) !== 'project_id'), { field:'project_id', op:'eq', value: state.projectId }] };
  }
  function statValue(value, config){
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    const format = clean(config.format) || 'number';
    if (format === 'currency') {
      const cents = /_cents$/.test(clean(object(config.metric).measure));
      return money(cents ? n : n * 100);
    }
    if (format === 'percent') return `${Math.round(Math.abs(n) <= 1 ? n * 100 : n)}%`;
    const text = new Intl.NumberFormat(locale(), { maximumFractionDigits: Math.abs(n) >= 100 ? 0 : 1 }).format(n);
    return config.unit ? `${text} ${config.unit}` : text;
  }
  function statTile(tile){
    const config = object(tile.config);
    const entry = state.stats[tile.key];
    if (entry?.status === 'off') return '';
    const label = clean(config.label) || T('stat', 'Stat');
    if (!entry || entry.status === 'loading') return `<div class="po2-tile is-loading" data-po2-key="stat-${esc(tile.key)}" aria-busy="true"><span class="po2-tile-label">${icon('fa-chart-simple')}${esc(label)}</span><span class="po2-skel"></span><span class="po2-skel short"></span></div>`;
    const goal = Number(config.goal);
    const ringed = clean(config.visual) === 'ring' && goal > 0 && Number.isFinite(Number(entry.value));
    const fraction = ringed ? Number(entry.value) / goal : 0;
    const visual = ringed ? ring(fraction, 'var(--primary,#d93025)', `${Math.round(fraction * 100)}%`) : `<span class="po2-stat-number">${esc(statValue(entry.value, config))}</span>`;
    return `<div class="po2-tile is-stat" data-po2-key="stat-${esc(tile.key)}">
      <span class="po2-tile-label">${icon('fa-chart-simple')}${esc(label)}</span>
      <span class="po2-tile-body">${visual}${ringed ? `<span class="po2-tile-text"><strong>${esc(statValue(entry.value, config))}</strong><small>${esc(T('of_goal', 'of {goal}', { goal: statValue(goal, config) }))}</small></span>` : ''}</span>
    </div>`;
  }
  /** Reads the Stats numbers of the stat tiles on screen (one request), when a tile or the project changed. */
  async function loadStats(tiles){
    const oid = state.orgId, pid = state.projectId, generation = state.generation;
    const wanted = tiles.filter((tile) => {
      const entry = state.stats[tile.key];
      const signature = `${pid}:${JSON.stringify(tile.config?.metric || {})}`;
      return !entry || entry.signature !== signature;
    });
    if (!wanted.length || !oid || !pid) return;
    const queries = {};
    for (const tile of wanted) {
      state.stats[tile.key] = { status:'loading', signature: `${pid}:${JSON.stringify(tile.config?.metric || {})}` };
      queries[tile.key] = statSpec(tile);
    }
    // The Stats route itself (what StatsAPI.query calls); people without Stats get no stat tiles.
    let results = null;
    try {
      const url = new URL(`/v1/stats/organizations/${encodeURIComponent(oid)}/query`, location.origin).href;
      results = object((await window.PlatformAPI.request(url, { method:'POST', body:{ queries } }))?.results);
    } catch (_) { results = null; }
    if (generation !== state.generation) return;
    for (const tile of wanted) {
      const rows = array(object(results?.[tile.key]).rows);
      const value = rows.length ? (rows[0].value ?? rows[0].v ?? null) : 0;
      state.stats[tile.key] = { ...state.stats[tile.key], status: results ? 'ready' : 'off', value };
    }
    render();
  }

  // ---- a platform widget on the project surface (tile kind `widget`), drawn by the widget runtime

  function widgetTile(tile){
    const config = object(tile.config);
    if (!clean(config.id)) return '';
    if (!window.FirstMateWidgets && !state.widgetsLoading) {
      state.widgetsLoading = true;
      Promise.resolve(window.FirstMateEmbeddableApps?.need?.('FirstMateWidgets')).catch(() => null).finally(() => { state.widgetsLoading = false; render(); });
    }
    const reference = { id: config.id, version: clean(config.version) || '1', config: object(config.config), target: { scope:'project', organizationId: state.orgId, projectId: state.projectId } };
    return `<div class="po2-widget" data-po2-key="widget-${esc(tile.key)}"><fm-platform-widget reference="${esc(JSON.stringify(reference))}" surface="project"></fm-platform-widget></div>`;
  }

  // ---- the Overview's buttons (tile kind `buttons`): the declared slot project.overview.actions, drawn by AppSlots

  /** The holder is opaque to the patcher (data-patch-opaque, attributes never change), so the mounted slot stays. */
  function buttonsTile(tile){
    if (!window.AppSlots?.mount) return '';
    return `<div class="po2-buttons" data-po2-key="buttons-${esc(tile.key)}" data-po2-slot="project.overview.actions" data-patch-opaque></div>`;
  }
  function mountSlots(){
    const slots = window.AppSlots;
    if (!slots?.mount || !state.body) return;
    state.body.querySelectorAll('[data-po2-slot]').forEach((host) => {
      const go = () => {
        if (!host.isConnected || host.querySelector('app-slot') || !slots.has?.(host.dataset.po2Slot)) return;
        slots.mount(host, host.dataset.po2Slot, { context: { project: { id: state.projectId } } });
      };
      if (slots.has?.(host.dataset.po2Slot)) go(); else slots.ready?.then?.(go);
    });
  }

  // ---- the layout

  const COLUMNS = 4;
  const GRID_COLUMNS = COLUMNS * 3;
  const ALL_STAGES = ['lead', 'sold', 'work', 'done', 'lost'];
  /** A tile kind's own stages, when the layout does not say (the same as platform/overview/layout.ts). */
  const TILE_STAGES = {
    schedule: ['lead', 'sold', 'work'], proposal: ['lead', 'sold'], money: ['sold', 'work', 'done'],
    materials: ['sold', 'work'], checklists: ['work', 'done'], photos: ALL_STAGES, stat: ['lead', 'sold', 'work', 'done'], widget: ALL_STAGES, buttons: ALL_STAGES
  };
  /** What each tile kind reads. */
  const TILE_SECTIONS = { schedule: [], proposal: ['docs'], money: ['money'], materials: ['materials'], checklists: ['checklists'], photos: ['photos'], stat: [], widget: [], buttons: [] };
  /** The least height a tile still reads at; the photos give way first. */
  const TILE_MIN = { photos: 170, widget: 220, stat: 120, buttons: 64 };
  const minHeight = (tile) => TILE_MIN[tile.tile] || 128;
  const GAP = 12;

  function layoutTiles(phase = state.phase){
    return array(state.layout?.tiles)
      .filter((tile) => TILE_STAGES[tile?.tile])
      .filter((tile) => (array(tile.stages).length ? tile.stages : TILE_STAGES[tile.tile]).includes(phase));
  }

  /** One tile's markup, or '' when there is nothing to show (an app that is off, a fact the header already says). */
  function cellHtml(tile, facts, about){
    switch (tile.tile) {
      case 'schedule': return about === 'appointment' || about === 'work' ? '' : (facts.phase === 'lead' ? appointmentTile(facts) : workTile(facts));
      case 'proposal': return about === 'docs' ? '' : proposalTile(facts);
      case 'money': return about === 'money' ? '' : moneyTile(facts);
      case 'materials': return materialsTile(facts);
      case 'checklists': return checklistTile(facts);
      case 'photos': return photosCell();
      case 'stat': return statTile(tile);
      case 'widget': return widgetTile(tile);
      case 'buttons': return buttonsTile(tile);
      default: return '';
    }
  }

  /** Tiles into rows of 4 columns, in order; a row's spare columns go to its tiles, so no row has a hole. */
  function packRows(cells){
    const rows = [];
    let row = null;
    for (const cell of cells) {
      const w = Math.min(COLUMNS, Math.max(1, Number(cell.tile.w) || 1));
      if (!row || row.used + w > COLUMNS) { row = { cells: [], used: 0, h: 1, min: 0 }; rows.push(row); }
      row.cells.push({ ...cell, w });
      row.used += w;
      row.h = Math.max(row.h, Math.min(4, Math.max(1, Number(cell.tile.h) || 1)));
      row.min = Math.max(row.min, minHeight(cell.tile));
    }
    // The grid has 12 columns (3 per layout column), so a row's spare room is shared evenly: three tiles in a row of
    // four columns get 4, 4 and 4, not 6, 3 and 3 (GP-503: the first tile took it all).
    for (const each of rows) {
      for (const cell of each.cells) cell.span = cell.w * 3;
      let spare = GRID_COLUMNS - each.used * 3;
      const share = Math.floor(spare / each.cells.length);
      for (const cell of each.cells) { cell.span += share; spare -= share; }
      for (let index = 0; spare > 0; spare -= 1, index += 1) each.cells[index % each.cells.length].span += 1;
    }
    return rows;
  }

  function grid(facts){
    if (!state.layout) return `<section class="po2-grid is-loading" data-po2-key="grid" aria-busy="true"></section>`;
    const about = nextStep(facts).about || '';
    const cells = layoutTiles(facts.phase).map((tile) => ({ tile, html: cellHtml(tile, facts, about) })).filter((cell) => cell.html);
    const stats = cells.filter((cell) => cell.tile.tile === 'stat').map((cell) => cell.tile);
    if (stats.length) void loadStats(stats);
    if (!cells.length) return '';
    const rows = packRows(cells);
    const shown = state.showAll ? rows.length : Math.max(1, Math.min(rows.length, state.fitRows));
    const hidden = rows.slice(shown).reduce((count, row) => count + row.cells.length, 0);
    const template = rows.slice(0, shown).map((row) => `minmax(${row.min}px, ${row.h}fr)`).join(' ');
    const html = rows.slice(0, shown).flatMap((row) => row.cells.map((cell) => `<div class="po2-cell is-${esc(cell.tile.tile)}" data-po2-key="cell-${esc(cell.tile.key)}" style="--span:${cell.span};--min:${row.min}px">${cell.html}</div>`)).join('');
    state.rows = rows.map((row) => row.min);
    return `<section class="po2-grid${state.showAll ? ' is-all' : ''}" data-po2-key="grid" data-rows="${shown}" style="--rows:${esc(template)}">${html}</section>${hidden ? `<button type="button" class="po2-more" data-po2-key="more" data-po2-act="more">${icon('fa-angles-down')}<span>${esc(T('show_more', 'Show {n} more', { n: hidden }))}</span></button>` : ''}`;
  }

  function markup(){
    if (!state.projectId) return `<div class="po2-draft" data-po2-key="draft">${icon('fa-route')}<p>${esc(T('draft_project', 'Save this project to see where it is.'))}</p></div>`;
    const facts = stage();
    return `${hero(facts)}${grid(facts)}`;
  }

  /** How many rows fit under the header without scrolling (all of them on a phone, or once the person asked). */
  function measureFit(){
    if (!state.root?.isConnected || !state.body) return;
    let rows = Infinity;
    const phone = state.root.clientWidth <= 560;
    if (!phone && !state.showAll && array(state.rows).length) {
      const style = getComputedStyle(state.root);
      const hero = state.body.querySelector('.po2-hero');
      const room = state.root.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0) - (hero ? hero.offsetHeight + 16 : 0);
      let used = 0;
      rows = 0;
      for (const [index, min] of state.rows.entries()) {
        const more = index < state.rows.length - 1 ? 44 : 0; // the "Show more" button, if this is not the last row
        if (rows > 0 && used + GAP + min + more > room) break;
        used += (rows ? GAP : 0) + min;
        rows += 1;
      }
      if (rows >= state.rows.length) rows = Infinity;
    }
    if (rows !== state.fitRows) { state.fitRows = rows; render(); }
  }
  function watchSize(){
    if (state.resize || typeof ResizeObserver !== 'function' || !state.root) return;
    let frame = 0;
    state.resize = new ResizeObserver(() => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; measureFit(); }); });
    state.resize.observe(state.root);
  }

  /** The person's layout (their own, else the default), read once and then kept by the realtime topic. */
  async function loadLayout(){
    const oid = state.orgId;
    if (!oid || state.layoutLoading || !window.PlatformAPI?.publication?.read) return;
    state.layoutLoading = true;
    try {
      const response = await window.PlatformAPI.publication.read(oid, { provider:'project-overview', export:'layout', target:{ scope:'organization', organizationId: oid } });
      const value = object(object(response?.result ?? response).value);
      if (value.layout) applyLayout(value.layout, value.source);
    } catch (_) {
      if (!state.layout) applyLayout({ version: 1, tiles: [] }, 'none');
    } finally { state.layoutLoading = false; }
  }
  function applyLayout(layout, source){
    state.layout = { version: 1, tiles: array(layout?.tiles) };
    state.layoutSource = source || '';
    state.fitRows = Infinity;
    render();
    loadMissing();
    requestAnimationFrame(measureFit);
  }

  function render(){
    if (!state.body?.isConnected) return;
    const phase = state.projectId ? stage().phase : '';
    if (phase !== state.phase) { state.phase = phase; state.root?.setAttribute('data-po2-phase', phase); loadMissing(); }
    const html = markup();
    if (html === state.lastHtml) return;
    const first = !state.lastHtml;
    state.lastHtml = html;
    const patch = window.PlatformUI?.patchChildren;
    if (first || typeof patch !== 'function') state.body.innerHTML = html;
    else patch(state.body, html, { key: (node) => node?.dataset?.po2Key || '' });
    state.body.classList.toggle('is-all', state.showAll);
    mountSlots();
    // New rows (another stage, another layout): measure what fits again once they are drawn.
    const rows = array(state.rows).join(',');
    if (rows !== state.rowsMeasured) { state.rowsMeasured = rows; requestAnimationFrame(measureFit); }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Actions: each opens the owning app's own dialog or writer.

  function toast(title, message = '', ok = false){
    const show = window.PlatformUI?.showToast || window.showToast;
    if (typeof show === 'function') show(title, message, ok);
  }

  function tabShown(tab){ return !!document.querySelector(`#rProjectViewerTabs [data-tab="${CSS.escape(tab)}"]`); }

  /** Opens another tab of this window. An app that is not pinned opens as the view editor opens it: a tab while open. */
  function openTab(tab){
    const go = window.setActivePreviewTab;
    if (typeof go === 'function') go(tab, { history:'push', source: tabShown(tab) ? 'project-tab' : 'view-editor' });
    else host().setActivePreviewTab?.(tab);
  }

  /** Resolves with `read()` once the tab's app has drawn (its panel changed), or null after a few seconds. */
  function whenReady(tab, read, ms = 8000){
    const now = read();
    if (now) return Promise.resolve(now);
    const panel = document.querySelector(`#rOverlay .r-preview-panel[data-panel="${CSS.escape(tab)}"]`) || document.querySelector('#rOverlay') || document.body;
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => { if (done) return; done = true; observer.disconnect(); clearTimeout(timer); resolve(value || null); };
      const observer = new MutationObserver(() => { const value = read(); if (value) finish(value); });
      observer.observe(panel, { childList:true, subtree:true });
      const timer = setTimeout(() => finish(read()), ms);
    });
  }

  function openTray(key){
    window.dispatchEvent(new CustomEvent('fm:project-trays:select', { detail:{ key } }));
  }

  function agentInput(){
    const inputs = [...document.querySelectorAll('.fm-project-tray-panel [data-fma="input"], .fm-project-content [data-fma="input"]')];
    return inputs.find((input) => input.offsetParent !== null) || null;
  }

  /** Opens the window's agent and asks `prompt` in its own conversation (or just focuses it, with no prompt). */
  async function askAgent(prompt){
    openTray('agent');
    const input = await whenReady('agent', agentInput, 6000);
    if (!input) { toast(T('agent_unavailable', 'The agent could not be opened here.')); return; }
    input.focus({ preventScroll:true });
    if (!prompt) return;
    input.value = prompt;
    input.dispatchEvent(new Event('input', { bubbles:true }));
    const composer = input.closest('[data-fma="composer"]') || input.closest('form') || input.parentElement?.parentElement;
    const send = composer?.querySelector('[data-fma="send"]') || document.querySelector('.fm-project-tray-panel [data-fma="send"]');
    if (send && !send.disabled) send.click();
  }

  // A desktop has no camera to take photos with (GP-503): there the photo buttons add files instead.
  function touchDevice(){ return !!window.matchMedia?.('(pointer: coarse)')?.matches; }
  function photoAction(){
    return touchDevice()
      ? { icon:'fa-camera', label: T('camera', 'Camera') }
      : { icon:'fa-cloud-arrow-up', label: T('add_photos', 'Add photos') };
  }
  function uploadPhotos(fileList){
    const files = [...(fileList || [])];
    if (!files.length) return;
    const tab = window.Portal?.ProjectPhotosTab;
    if (typeof tab?.invoke !== 'function') { openTab('photos'); return; }
    Promise.resolve(tab.invoke('addPhotoFiles', [files])).catch((error) => toast(T('upload_failed', 'Those photos could not be added'), clean(error?.message), false));
  }
  function pickPhotos(){
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = 'image/*,video/*';
    input.addEventListener('change', () => uploadPhotos(input.files), { once:true });
    input.click();
  }
  function hasFiles(event){ return [...(event.dataTransfer?.types || [])].includes('Files'); }
  function onDragOver(event){
    const zone = event.target?.closest?.('[data-po2-drop]');
    if (!zone || !hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    zone.classList.add('is-over');
  }
  function onDragLeave(event){
    const zone = event.target?.closest?.('[data-po2-drop]');
    if (zone && !zone.contains(event.relatedTarget)) zone.classList.remove('is-over');
  }
  function onDrop(event){
    const zone = event.target?.closest?.('[data-po2-drop]');
    if (!zone || !hasFiles(event)) return;
    event.preventDefault();
    zone.classList.remove('is-over');
    uploadPhotos(event.dataTransfer.files);
  }

  async function camera(){
    if (!touchDevice()) return pickPhotos();
    try { window.FirstMateCamera?.prestart?.(); } catch (_) {}
    const open = window.Portal?.modules?.request?.openCamera;
    if (typeof open === 'function') return open();
    openTab('photos');
    const tab = await whenReady('photos', () => window.Portal?.ProjectPhotosTab);
    tab?.openCamera?.();
  }

  async function book(kind){
    openTab('schedule');
    const app = await whenReady('schedule', () => (typeof window.Portal?.ProjectScheduleApp?.openScheduleDialog === 'function' ? window.Portal.ProjectScheduleApp : null));
    app?.openScheduleDialog?.(kind === 'project_work' ? 'project_work' : 'sales_appointment');
  }

  function moneyDialog(view){
    openTab('money');
    window.Portal?.navigation?.push?.({ projectTab:'money', moneyView:view }, { ownedKeys:['projectTab', 'moneyView'] });
  }

  // A proposal, not any document (GP-503): with one proposal template it starts at once; with several the person
  // picks among the proposals only. Done with it, they come back here.
  async function newDocument(){
    openTab('docs');
    const docs = await whenReady('docs', () => (typeof window.Portal?.ProjectDocsTab?.openNewDocument === 'function' ? window.Portal.ProjectDocsTab : null));
    const opened = await Promise.resolve(docs?.openNewDocument?.({ document_type:'proposal', choose:true }, { onFinish: () => openTab('overview') })).catch(() => false);
    if (!opened) toast(T('proposal_failed', 'The proposal could not be started'), T('open_docs', 'Open Docs to create it.'), false);
  }

  function openDocument(id){
    openTab('docs');
    window.Portal?.navigation?.push?.({ projectTab:'docs', document:id }, { ownedKeys:['projectTab', 'document'] });
  }

  function onClick(event){
    const button = event.target.closest?.('[data-po2-act]');
    if (!button || !state.root?.contains(button) || button.disabled) return;
    event.preventDefault();
    const act = button.dataset.po2Act;
    if (act === 'open') return openTab(button.dataset.po2Tab);
    if (act === 'tray') return openTray(button.dataset.po2Tray);
    if (act === 'agent') return void askAgent('');
    if (act === 'ask') return void askAgent(button.dataset.po2Prompt || '');
    if (act === 'camera') return void camera();
    if (act === 'book') return void book(button.dataset.po2Kind);
    if (act === 'money') return moneyDialog(button.dataset.po2View);
    if (act === 'new-doc') return void newDocument();
    if (act === 'doc') return openDocument(button.dataset.po2Doc);
    if (act === 'more') { state.showAll = true; render(); }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Updates nobody asked for: re-read only what changed and what this stage shows, then patch.

  function queue(names){
    for (const name of names) state.dirty.add(name);
    if (!state.active) return;
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(flush, 700);
  }

  function flush(){
    state.refreshTimer = 0;
    if (!state.active || !state.dirty.size) return;
    const names = [...state.dirty];
    state.dirty.clear();
    // The project's own record carries the stage; others are read only while their tile shows.
    const wanted = names.filter((name) => name === 'events' || needed().includes(name));
    if (wanted.length) void load(wanted, { quiet:true });
    else render();
  }

  const TOPICS = [
    [/^work\./, ['plans', 'events']],
    [/^platform\.media\./, ['photos']],
    [/^platform\.project\./, ['events']],
    [/^(materials|equipment)\./, ['materials', 'money']],
    [/^payments\./, ['money']],
    [/^documents\./, ['docs', 'money']],
    [/^(workforce|crew|checklists?)\./, ['checklists']]
  ];

  const WINDOW_EVENTS = {
    'fm:photos:changed': ['photos'],
    'fm:project-media-upload-resolved': ['photos'],
    'fm:calendar:refresh': ['events'],
    'fm:project-schedule:changed': ['events'],
    'fm:documents:refresh': ['docs', 'money'],
    'fm:work:updated': ['plans', 'events'],
    'fm:projects:refresh': ['events', 'plans']
  };
  const windowListeners = Object.entries(WINDOW_EVENTS).map(([name, sections]) => [name, (event) => {
    const id = clean(event?.detail?.projectId || event?.detail?.project_id);
    if (!id || id === state.projectId) queue(sections);
  }]);
  // The window read the project again (stage, schedule): redraw from it, and catch up on the rest quietly.
  const hydrated = (event) => {
    const id = clean(event?.detail?.projectId);
    if (id && state.projectId && id !== state.projectId) return;
    delete state.data.events;
    queue(SECTIONS);
  };

  function startWatching(){
    stopWatching();
    for (const [name, listener] of windowListeners) window.addEventListener(name, listener);
    window.addEventListener('fm:project-modal:hydrated', hydrated);
    state.stopRealtime = window.PlatformRealtime?.subscribe?.(state.orgId, '', (event) => {
      const payload = event?.payload || {};
      // The person's layout changed (by them or their agent, in any window): draw it at once.
      if (clean(event?.topic) === 'overview.layout') { if (payload.layout) applyLayout(payload.layout, payload.source); return; }
      const id = clean(payload.project_id || payload.projectId || payload.context?.project_id);
      if (!id || id !== state.projectId) return;
      const topic = clean(event.topic);
      const match = TOPICS.find(([pattern]) => pattern.test(topic));
      if (match) queue(match[1]);
    }, { onResync: () => queue(SECTIONS) }) || null;
    startPoll();
    watchAgent();
    watchSize();
  }

  // A slow safety net while the tab shows; PlatformAttention pauses it when nobody sees this window.
  function startPoll(){
    if (state.poll || !state.active) return;
    state.poll = window.PlatformAttention?.every?.(120000, () => { if (state.active) queue(SECTIONS); }) || null;
  }

  function stopWatching(){
    for (const [name, listener] of windowListeners) window.removeEventListener(name, listener);
    window.removeEventListener('fm:project-modal:hydrated', hydrated);
    try { state.stopRealtime?.(); } catch (_) {}
    state.stopRealtime = null;
    state.poll?.stop?.();
    state.poll = null;
    state.agentObserver?.disconnect();
    state.agentObserver = null;
    state.resize?.disconnect();
    state.resize = null;
    clearTimeout(state.refreshTimer);
    state.refreshTimer = 0;
  }

  // The agent tray beside (or inside) the tab: the journey offers questions for this stage while it is open.
  function readAgentOpen(){
    const content = state.root?.closest('.fm-project-content') || document.querySelector('.fm-project-content');
    if (!content) return false;
    if (content.dataset.agentInline === 'true') return true;
    const selected = content.querySelector('.fm-project-tray-tabs [data-tray="agent"][aria-selected="true"]') || document.querySelector('.fm-project-tray-tabs [data-tray="agent"][aria-selected="true"]');
    return !!selected && content.dataset.trayOpen !== 'false';
  }
  function syncAgentOpen(){
    const open = readAgentOpen();
    if (open === state.agentOpen) return;
    state.agentOpen = open;
    render();
  }
  function watchAgent(){
    const content = state.root?.closest('.fm-project-content') || document.querySelector('.fm-project-content');
    if (!content || typeof MutationObserver !== 'function') return;
    state.agentObserver = new MutationObserver(syncAgentOpen);
    state.agentObserver.observe(content, { attributes:true, attributeFilter:['data-tray-open', 'data-agent-inline'] });
    const tabs = document.querySelector('.fm-project-tray-tabs');
    if (tabs) state.agentObserver.observe(tabs, { attributes:true, subtree:true, attributeFilter:['aria-selected'] });
    syncAgentOpen();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Styles (one sheet per document)

  const CSS_TEXT = `
.po2{--p:var(--primary,#d93025);--pt:var(--primary-readable,var(--p));--stage:var(--p);--c:var(--p);container-type:inline-size;container-name:po2;box-sizing:border-box;height:100%;overflow:auto;overscroll-behavior:contain;background:#fff;color:#101828;padding:18px 20px 32px;font-size:14px;line-height:1.35;-webkit-font-smoothing:antialiased}
:where(.po2) *{box-sizing:border-box}
:where(.po2) button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;text-align:left;cursor:pointer;box-shadow:none;min-height:0;text-transform:none;letter-spacing:normal}
:where(.po2) button:focus-visible{outline:2px solid var(--stage);outline-offset:2px}
.po2-body{display:flex;flex-direction:column;gap:16px;height:100%}
.po2-body.is-all{height:auto;min-height:100%}
/* The tiles: 4 columns, rows that share the height (--rows from the layout), cells that size their pictures to
   themselves (container units), so the tab fills the window without scrolling. */
.po2-grid{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:repeat(12,minmax(0,1fr));grid-template-rows:var(--rows);gap:12px}
.po2-grid.is-loading{min-height:160px}
.po2-cell{grid-column:span var(--span);min-width:0;min-height:0;display:flex;container-type:size;container-name:po2cell}
.po2-cell>*{flex:1 1 auto;min-width:0;min-height:0}
.po2-body.is-all .po2-grid{flex:none;grid-template-rows:none;grid-auto-rows:auto}
.po2-body.is-all .po2-cell{height:max(var(--min),180px)}
.po2-cell.is-photos{min-height:0}
.po2-more{align-self:center;flex:none;display:inline-flex;align-items:center;gap:8px;height:32px;padding:0 14px;border-radius:16px;background:color-mix(in srgb,var(--p) 8%,#fff);color:var(--pt);font-weight:600;font-size:13px}
.po2-more:hover{background:color-mix(in srgb,var(--p) 14%,#fff)}
.po2-hero{position:relative;border-radius:20px;padding:22px 22px 18px;background:linear-gradient(135deg,color-mix(in srgb,var(--stage) 13%,#fff) 0%,color-mix(in srgb,var(--stage) 4%,#fff) 60%,#fff 100%);border:1px solid color-mix(in srgb,var(--stage) 16%,#fff)}
.po2-journey{display:flex;list-style:none;margin:0 0 20px;padding:0}
.po2-step{position:relative;flex:1;display:flex;flex-direction:column;align-items:center;gap:8px;min-width:0;text-align:center}
.po2-step::before{content:"";position:absolute;top:21px;right:50%;width:100%;height:4px;border-radius:2px;background:#e4e7ec;z-index:0}
.po2-step:first-child::before{display:none}
.po2-step.is-done::before,.po2-step.is-now::before,.po2-step.is-stopped::before{background:var(--c)}
.po2-dot{position:relative;z-index:1;width:46px;height:46px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:17px;background:#fff;color:#98a2b3;border:3px solid #e4e7ec;transition:transform .25s}
.po2-step.is-done .po2-dot{background:var(--c);border-color:var(--c);color:#fff;font-size:15px}
.po2-step.is-now .po2-dot{width:58px;height:58px;margin-top:-6px;font-size:21px;background:var(--c);border-color:#fff;color:#fff;box-shadow:0 0 0 5px color-mix(in srgb,var(--c) 22%,transparent),0 8px 20px color-mix(in srgb,var(--c) 35%,transparent)}
.po2-step.is-now::before{top:21px}
.po2-step.is-stopped .po2-dot{background:#fff;border-color:#f04438;color:#f04438}
.po2-step-label{display:flex;flex-direction:column;align-items:center;font-size:12.5px;font-weight:600;color:#667085;max-width:100%}
.po2-step.is-now .po2-step-label{color:#101828;font-size:14px;font-weight:700;margin-top:-6px}
.po2-step.is-done .po2-step-label{color:#344054}
.po2-step-label small{font-size:11.5px;font-weight:500;color:#98a2b3}
.po2-next{container:po2next/inline-size;display:flex;align-items:center;gap:14px;background:#fff;border-radius:16px;padding:14px 14px 14px 16px;box-shadow:0 1px 2px rgba(16,24,40,.05),0 4px 14px rgba(16,24,40,.05)}
/* One row (GP-503): the journey on the left, the next step on its right, so the header stays short. */
.po2-hero{display:flex;align-items:center;gap:22px;padding:16px 18px}
.po2-hero>.po2-journey{flex:1.6 1 0;min-width:0;margin:0}
.po2-hero>.po2-next{flex:1 1 0;min-width:0;max-width:440px}
.po2-next-icon{flex:none;width:46px;height:46px;border-radius:14px;display:flex;align-items:center;justify-content:center;font-size:19px;background:color-mix(in srgb,var(--stage) 12%,#fff);color:var(--pt)}
.po2-hero.is-attention .po2-next-icon{background:#fff4e5;color:#e47b00}
.po2-next-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.po2-next-text strong{font-size:18px;font-weight:700;letter-spacing:-.01em;line-height:1.2;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.po2-next-text small{font-size:13px;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po2-next-acts{flex:none;display:flex;align-items:center;gap:8px}
.po2-primary{display:inline-flex;align-items:center;gap:8px;height:42px;padding:0 18px;border-radius:12px;background:var(--stage);color:#fff;font-weight:700;font-size:14px;white-space:nowrap;transition:filter .15s,transform .15s}
.po2-primary:hover{filter:brightness(.94)}
.po2-primary:active{transform:scale(.98)}
.po2-tile{--tc:var(--pt);--tb:color-mix(in srgb,var(--p) 7%,#fff);display:flex;flex-direction:column;gap:12px;min-width:0;min-height:132px;padding:14px 16px 16px;border-radius:18px;background:var(--tb);transition:transform .15s,box-shadow .15s}
button.po2-tile:hover{transform:translateY(-1px);box-shadow:0 6px 18px color-mix(in srgb,var(--p) 18%,transparent)}
.po2-tile-label{flex:none;display:flex;align-items:center;gap:7px;font-size:12px;font-weight:700;color:var(--tc);text-transform:uppercase;letter-spacing:.05em}
.po2-tile-label i{font-size:12px}
.po2-tile-body{display:flex;align-items:center;gap:14px;min-width:0;flex:1}
.po2-tile-text{display:flex;flex-direction:column;gap:3px;min-width:0}
.po2-tile-text strong{font-size:18px;font-weight:700;letter-spacing:-.01em;line-height:1.2;color:#101828;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.po2-tile-text small{font-size:12.5px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.po2-good{color:#067647;font-weight:600}
.po2-warn{color:#c4320a;font-weight:600}
.po2-cal{flex:none;width:58px;height:62px;border-radius:12px;background:#fff;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 1px 3px rgba(16,24,40,.1)}
.po2-cal small{display:block;height:18px;line-height:18px;text-align:center;background:var(--p);color:var(--on-primary,#fff);font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:.06em}
.po2-cal strong{flex:1;display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:800;color:#101828}
.po2-cal.is-empty small{background:color-mix(in srgb,var(--p) 35%,#fff)}
.po2-cal.is-empty strong{font-size:16px;color:var(--tc)}
.po2-ring{position:relative;flex:none;width:62px;height:62px}
.po2-ring svg{width:100%;height:100%;transform:rotate(-90deg)}
.po2-ring circle{fill:none;stroke-width:7}
.po2-ring-track{stroke:color-mix(in srgb,var(--p) 14%,#fff)}
.po2-ring-fill{stroke:var(--rc);stroke-linecap:round;transition:stroke-dasharray .5s ease}
.po2-ring-center{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:12.5px;letter-spacing:-.02em;font-weight:800;color:var(--rc)}
.po2-badge-icon{position:relative;flex:none;width:56px;height:62px;border-radius:12px;background:#fff;display:flex;align-items:center;justify-content:center;font-size:24px;color:var(--tc);box-shadow:0 1px 3px rgba(16,24,40,.1)}
.po2-badge-icon em{position:absolute;right:-6px;bottom:-6px;width:24px;height:24px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:11px;color:#fff;border:2px solid var(--tb);font-style:normal}
.po2-badge-icon.is-done em{background:#12b76a}
.po2-badge-icon.is-wait em{background:#f79009}
.po2-badge-icon.is-bad em{background:#f04438}
.po2-badge-icon.is-draft em{background:#98a2b3}
.po2-badge-icon.is-camera{background:var(--p);color:var(--on-primary,#fff);font-size:22px;box-shadow:0 6px 16px color-mix(in srgb,var(--p) 30%,transparent)}
.po2-badge-icon.is-empty{box-shadow:none;border:2px dashed color-mix(in srgb,var(--p) 40%,#fff);background:transparent;font-size:18px}
.po2-photos{position:relative;min-width:0}
.po2-mosaic{--h:200px;display:grid;gap:8px;height:var(--h);grid-template-columns:1fr;grid-template-rows:minmax(0,1fr)}
.po2-mosaic[data-count="1"]{grid-template-columns:2fr 1fr}
.po2-mosaic[data-count="2"]{grid-template-columns:1fr 1fr}
.po2-photo-add{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;border:2px dashed color-mix(in srgb,var(--p) 35%,#fff);border-radius:14px;color:var(--pt);background:color-mix(in srgb,var(--p) 4%,#fff);font-weight:600;transition:border-color .15s,color .15s}
.po2-photo-add i{font-size:22px;color:var(--p)}
.po2-photo-add:hover{border-color:var(--p)}
.po2-mosaic[data-count="3"]{grid-template-columns:2fr 1fr;grid-template-rows:repeat(2,minmax(0,1fr))}
.po2-mosaic[data-count="5"]{grid-template-columns:2fr 1fr 1fr;grid-template-rows:repeat(2,minmax(0,1fr))}
.po2-mosaic[data-count="3"]>:first-child,.po2-mosaic[data-count="5"]>:first-child{grid-row:span 2}
.po2-photo{position:relative;display:block;min-height:0;border-radius:14px;overflow:hidden;background:color-mix(in srgb,var(--p) 6%,#f2f4f7)}
.po2-photo img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .25s}
.po2-photo:hover img{transform:scale(1.03)}
.po2-photo.is-skel{background:linear-gradient(90deg,#f2f4f7,#eaecf0,#f2f4f7);background-size:200% 100%;animation:po2-shimmer 1.2s ease-in-out infinite}
.po2-photo-cam{position:absolute;left:14px;bottom:14px;width:50px;height:50px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:19px;color:var(--on-primary,#fff);background:var(--p);box-shadow:0 4px 14px rgba(16,24,40,.3);transition:transform .15s,background .15s}
.po2-photo-cam:hover{background:var(--primary-dark,var(--p));transform:scale(1.05)}
.po2-photo-video{position:absolute;left:8px;bottom:8px;width:24px;height:24px;border-radius:50%;background:rgba(16,24,40,.6);color:#fff;font-size:9px;display:flex;align-items:center;justify-content:center}
.po2-photo-more{position:absolute;inset:0;background:rgba(16,24,40,.5);color:#fff;font-weight:800;font-size:20px;display:flex;align-items:center;justify-content:center}
.po2-tile.is-loading{cursor:default}
.po2-cell>.po2-tile{height:100%;min-height:0;overflow:hidden}
.po2-cell .po2-ring{width:clamp(56px,40cqmin,124px);height:clamp(56px,40cqmin,124px)}
.po2-cell .po2-ring-center{font-size:clamp(12px,9cqmin,22px)}
.po2-cell .po2-cal,.po2-cell .po2-badge-icon{width:clamp(52px,32cqmin,92px);height:clamp(56px,34cqmin,98px);font-size:clamp(22px,13cqmin,36px)}
.po2-cell .po2-cal strong{font-size:clamp(22px,15cqmin,40px)}
.po2-cell .po2-cal small{height:clamp(18px,8cqmin,26px);line-height:clamp(18px,8cqmin,26px)}
/* A narrow tile (the agent docked beside a row of three) puts its picture over its words, which wrap; a very narrow
   one keeps only the picture and its label, never cut-off words. */
@container po2cell (max-width:250px){
  .po2-tile{padding:12px}
  .po2-tile-body{flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:8px}
  .po2-tile-text{align-items:center;max-width:100%}
  .po2-tile-text strong,.po2-tile-text small{white-space:normal;overflow-wrap:anywhere;text-align:center}
  .po2-tile-text strong{font-size:15px}
  .po2-tile-label{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
}
@container po2cell (max-width:150px){
  .po2-tile-text{display:none}
}
/* A tile stretched across a wide, low cell keeps its picture and words together in the middle. */
@container po2cell (min-aspect-ratio: 3/1){
  .po2-tile-body{justify-content:center}
}
@container po2cell (min-height:190px){
  .po2-tile-body{flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:14px}
  .po2-tile-text{align-items:center;max-width:100%}
  .po2-tile-text strong{font-size:clamp(18px,7cqmin,24px)}
}
.po2-stat-number{font-size:clamp(26px,20cqmin,56px);font-weight:800;line-height:1;letter-spacing:-.02em;color:var(--pt)}
.po2-tile.is-stat{cursor:default}
.po2-tile.is-stat .po2-tile-body{justify-content:center}
.po2-buttons{display:flex;align-items:center;min-width:0}.po2-buttons>app-slot{width:100%}
.po2-widget{display:flex;border-radius:18px;overflow:hidden;background:#fff;border:1px solid color-mix(in srgb,var(--p) 12%,#eaecf0)}
.po2-widget>fm-platform-widget{display:block;flex:1;min-width:0;min-height:0}
.po2-photos-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;border-radius:18px;background:color-mix(in srgb,var(--p) 5%,#fff);outline:2px dashed color-mix(in srgb,var(--p) 35%,transparent);outline-offset:-8px;color:#101828;text-align:center;padding:16px;transition:background .15s,outline-color .15s}
.po2-photos-empty:hover{background:color-mix(in srgb,var(--p) 9%,#fff)}
.po2-photos-empty.is-over{outline-color:var(--p);background:color-mix(in srgb,var(--p) 14%,#fff)}
.po2-photos-empty-icon{display:grid;place-items:center;width:clamp(48px,20cqmin,84px);height:clamp(48px,20cqmin,84px);border-radius:18px;background:var(--p);color:var(--on-primary,#fff);font-size:clamp(20px,8cqmin,32px);box-shadow:0 6px 16px color-mix(in srgb,var(--p) 30%,transparent)}
.po2-photos-empty strong{font-size:clamp(16px,6cqmin,22px);font-weight:700}
.po2-photos-empty small{font-size:13px;color:#667085}
.po2-cell>.po2-photos{display:flex;flex-direction:column}
.po2-cell .po2-mosaic{flex:1 1 auto;height:auto;min-height:0}
.po2-tile[data-po2-drop],.po2-photo-add[data-po2-drop]{outline:2px dashed color-mix(in srgb,var(--p) 35%,transparent);outline-offset:-8px;transition:outline-color .15s,background .15s}
.po2-tile[data-po2-drop].is-over,.po2-photo-add[data-po2-drop].is-over{outline-color:var(--p);background:color-mix(in srgb,var(--p) 14%,#fff)}
.po2-skel{display:block;height:14px;border-radius:7px;background:linear-gradient(90deg,rgba(255,255,255,.7),rgba(255,255,255,1),rgba(255,255,255,.7));background-size:200% 100%;animation:po2-shimmer 1.2s ease-in-out infinite}
.po2-skel.short{width:55%}
@keyframes po2-shimmer{to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){.po2-skel,.po2-photo.is-skel{animation:none}.po2 *{transition:none!important}}
.po2-draft{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;min-height:240px;color:#667085;text-align:center}
.po2-draft i{font-size:28px;color:#98a2b3}
.po2-draft p{max-width:360px;margin:0}
@container po2 (max-width:720px){
  .po2-hero{flex-direction:column;align-items:stretch;gap:18px;padding:20px 20px 16px}
}
@container po2 (max-width:560px){
  .po2-body{height:auto;min-height:100%}
  .po2-grid{flex:none;grid-template-columns:repeat(2,minmax(0,1fr));grid-template-rows:none;grid-auto-rows:auto}
  .po2-cell{grid-column:span 1;height:max(var(--min),150px)}
  .po2-cell.is-photos,.po2-cell.is-widget{grid-column:1/-1;height:240px}
}
@container po2 (max-width:520px){
  .po2{padding:12px 12px 24px}
  .po2-body{gap:12px}
  .po2-hero{padding:16px 12px 12px;border-radius:18px}
  .po2-journey{margin-bottom:14px}
  .po2-dot{width:34px;height:34px;font-size:13px;border-width:2px}
  .po2-step.is-done .po2-dot{font-size:12px}
  .po2-step.is-now .po2-dot{width:44px;height:44px;margin-top:-5px;font-size:17px}
  .po2-step::before{top:15px;height:3px}
  .po2-step.is-now::before{top:15px}
  .po2-step-label{font-size:11px}
  .po2-step.is-now .po2-step-label{font-size:12.5px;margin-top:-5px}
  .po2-step-label small{display:none}
  .po2-next{padding:12px;gap:12px}
  .po2-next-icon{width:40px;height:40px;font-size:16px;border-radius:12px}
  .po2-next-text strong{font-size:16px}
  .po2-tile{min-height:0;padding:12px;gap:10px;border-radius:16px}
  .po2-tile-body{flex-direction:column;align-items:flex-start;gap:10px}
  .po2-tile-text strong{font-size:16px;white-space:normal}
  .po2-cal,.po2-badge-icon{width:50px;height:54px}
  .po2-ring{width:54px;height:54px}
  .po2-mosaic{--h:170px;gap:6px}
  .po2-photo{border-radius:12px}
  .po2-photo-cam{left:10px;bottom:10px;width:44px;height:44px;font-size:17px}
}
/* The next step stays one row at every width (Jack, 2026-12-07): tighter, then the button label on two lines, then no icon. After the phone rules so they win. */
@container po2next (max-width:480px){.po2-next-icon{width:38px;height:38px;font-size:16px;border-radius:12px}}
@container po2next (max-width:400px){.po2-primary{max-width:8.2em;white-space:normal;height:auto;min-height:44px;padding:6px 14px;line-height:1.15;text-align:left}}
@container po2next (max-width:320px){.po2-next-icon{display:none}.po2-next-text strong{font-size:16px}}
`;

  function injectCss(){
    const existing = document.getElementById('po2-css');
    if (existing) { if (existing.textContent !== CSS_TEXT) existing.textContent = CSS_TEXT; return; }
    const style = document.createElement('style');
    style.id = 'po2-css';
    style.textContent = CSS_TEXT;
    document.head.appendChild(style);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Lifecycle

  function panelHtml(){
    return '<div class="po2" data-project-overview><div class="po2-body"></div></div>';
  }

  function adoptContext(context = {}){
    state.context = { ...(state.context || {}), ...context };
    state.host = context.projectWorkspace || context.host?.projectWorkspace || context.host || state.host || null;
    const root = context.panelRoot || context.roots?.main || null;
    if (root) {
      let mine = root.querySelector('[data-project-overview]');
      if (!mine) { root.innerHTML = panelHtml(); mine = root.querySelector('[data-project-overview]'); }
      if (state.root !== mine) {
        state.root?.removeEventListener('click', onClick);
        state.root?.removeEventListener('dragover', onDragOver);
        state.root?.removeEventListener('dragleave', onDragLeave);
        state.root?.removeEventListener('drop', onDrop);
        state.root = mine;
        state.body = mine.querySelector('.po2-body');
        state.lastHtml = '';
        mine.addEventListener('click', onClick);
        mine.addEventListener('dragover', onDragOver);
        mine.addEventListener('dragleave', onDragLeave);
        mine.addEventListener('drop', onDrop);
      }
    }
  }

  function begin(){
    const pid = currentProjectId(), oid = currentOrgId();
    if (pid === state.projectId && oid === state.orgId && state.lastHtml) return false;
    state.generation += 1;
    state.projectId = pid;
    state.orgId = oid;
    state.phase = '';
    state.data = {};
    state.off = {};
    state.loading = {};
    state.loadedAt = 0;
    state.dirty.clear();
    state.lastHtml = '';
    state.stats = {};
    state.showAll = false;
    state.fitRows = Infinity;
    render();
    startWatching();
    if (!state.layout) void loadLayout();
    return true;
  }

  function mount(context = {}){
    injectCss();
    adoptContext(context);
    state.active = context.active !== false;
    if (state.active) begin();
    else render();
    return api;
  }

  function activate(context = {}){
    adoptContext(context);
    state.active = true;
    if (!begin()) {
      startPoll();
      // Back on the tab: catch up quietly on what changed meanwhile (events marked it), or on everything when the
      // last read is old.
      if (state.dirty.size) queue([...state.dirty]);
      else if (Date.now() - state.loadedAt > 30000) queue(SECTIONS);
    }
    syncAgentOpen();
  }

  function deactivate(){
    state.active = false;
    clearTimeout(state.refreshTimer);
    state.refreshTimer = 0;
    state.poll?.stop?.();
    state.poll = null;
  }

  function destroy(){
    deactivate();
    stopWatching();
    state.root?.removeEventListener('click', onClick);
    state.root?.removeEventListener('dragover', onDragOver);
    state.root?.removeEventListener('dragleave', onDragLeave);
    state.root?.removeEventListener('drop', onDrop);
    state.generation += 1;
    Object.assign(state, { root:null, body:null, host:null, context:null, projectId:'', orgId:'', phase:'', data:{}, off:{}, loading:{}, lastHtml:'', agentOpen:false, loadedAt:0, stats:{}, showAll:false, fitRows:Infinity });
    state.dirty.clear();
  }

  function setActive(active, context = {}){
    if (active) activate(context);
    else deactivate();
  }

  const api = {
    mount,
    activate,
    deactivate,
    setActive,
    reset: destroy,
    destroy,
    unmount: destroy,
    refresh: () => queue(SECTIONS),
    context: () => ({ projectId: state.projectId, active: state.active, phase: state.phase, agentOpen: state.agentOpen, off: { ...state.off } })
  };

  runtime.registerApp({
    id: 'project.overview',
    kind: 'project_modal_app',
    title: T('app_title', 'Overview'),
    label: T('app_label', 'Overview'),
    terminologyKey: 'projects.overview_tab',
    icon: 'fa-gauge-high',
    order: 10,
    visible: true,
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    panelHtml,
    mount
  });
})();
