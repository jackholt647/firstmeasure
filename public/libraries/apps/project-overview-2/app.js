/* public/libraries/apps/project-overview-2/app.js
 * Overview 2 (GP-503, built in GP-506): one of three competing redesigns of the project window's Overview tab.
 *
 * A dashboard meant to sit beside the open details tray (contact, address and measurements live there, so nothing
 * here repeats them). From the top:
 *   - Where it stands: each running scope's stages as a track, and the to-dos that are ready now (they open the
 *     project's To Do tray, which owns completing them and their call outcomes).
 *   - The agent strip: asks the project agent a question picked from what this page shows (an unsigned document, a
 *     balance, nothing booked, ...). Every card has its own ask button too. The agent is opened in the window's own
 *     agent tray (fm:project-trays:select) and the question goes through its composer, so it is the same
 *     conversation the person sees.
 *   - One card per project app the organization has: Photos, Schedule, Scope & materials, Money, Documents,
 *     Checklists, Conversations. Each shows its state and the one or two quick actions people take from it; an
 *     action that needs an app's own dialog opens that tab with the dialog (take a payment, book, new document,
 *     email), the camera and checklist items work in place.
 *
 * Data comes from each app's own browser API (no routes of its own). Background updates (realtime, other apps'
 * refresh events, a slow PlatformAttention poll while the tab shows) re-read only the sections they concern and
 * patch the cards with PlatformUI.patchChildren (docs/architecture/incremental-refresh.md). The original Overview
 * (project-map/app.js) and the report order's map are not touched: no #rMap, no Portal.modules.projectMap.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  const NS = 'project-overview-2';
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
    busy: new Set(),
    justChecked: new Map(),
    loadedAt: 0,
    generation: 0
  };

  // ---------------------------------------------------------------------------------------------------------------
  // Small helpers

  const clean = (value) => String(value ?? '').trim();
  const array = (value) => (Array.isArray(value) ? value : []);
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
  function dayLabel(date){
    if (!date) return '';
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const that = new Date(date); that.setHours(0, 0, 0, 0);
    const days = Math.round((that - today) / 86400000);
    if (days === 0) return T('today', 'Today');
    if (days === 1) return T('tomorrow', 'Tomorrow');
    if (days === -1) return T('yesterday', 'Yesterday');
    const sameYear = that.getFullYear() === today.getFullYear();
    return new Intl.DateTimeFormat(locale(), sameYear ? { weekday:'short', month:'short', day:'numeric' } : { month:'short', day:'numeric', year:'numeric' }).format(date);
  }
  /** dayLabel for the middle of a sentence ("today", not "Today"). */
  function inlineDay(date){
    const label = dayLabel(date);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const that = new Date(date); that.setHours(0, 0, 0, 0);
    return Math.abs(Math.round((that - today) / 86400000)) <= 1 ? label.toLowerCase() : label;
  }
  function timeLabel(date){
    return date ? new Intl.DateTimeFormat(locale(), { hour:'numeric', minute:'2-digit' }).format(date) : '';
  }
  function shortDate(value){
    const date = toDate(value);
    return date ? new Intl.DateTimeFormat(locale(), { month:'short', day:'numeric' }).format(date) : '';
  }
  function humanize(value){
    const text = clean(value).replace(/[_-]+/g, ' ');
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
  }
  function plural(count, one, many){ return Number(count) === 1 ? one : many; }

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
  // Data: each section reads through its app's own API. A section the organization does not have is `off` and its
  // card is left out.

  const SECTIONS = ['plans', 'photos', 'events', 'materials', 'money', 'docs', 'checklists', 'comms'];

  function sectionEnabled(name){
    const ctx = state.context || {};
    if (name === 'photos') return ctx.projectPhotosEnabled !== false;
    if (name === 'events') return ctx.schedulePreviewAvailable !== false;
    if (name === 'materials') return ctx.materialsEnabled === true && !!window.MaterialsAPI?.projects?.list;
    if (name === 'money') return ctx.moneyEnabled === true && !!window.PaymentsAPI?.projects?.summary;
    if (name === 'docs') return ctx.projectDocsEnabled !== false && !!window.DocumentsAPI?.documents?.listForProject;
    if (name === 'checklists') return !!window.CrewAPI?.projects?.checklists;
    if (name === 'comms') return !!window.CommsAPI?.overview;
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
      const items = (media || fromHost).filter((item) => {
        const kind = clean(item?.kind || item?.media_type || item?.metadata?.media_type || item?.content_type || item?.mime_type || item?.type).toLowerCase();
        const tags = array(item?.tags).map((tag) => clean(tag).toLowerCase());
        if (tags.includes('receipt') || clean(item?.collection) === 'receipts' || item?.receipt) return false;
        return !kind || kind.startsWith('image') || kind.startsWith('video') || kind === 'photo';
      });
      return items.map((item) => {
        const id = firstText(item.media_id, item.id);
        const video = /video/i.test(clean(item.kind || item.media_type || item.metadata?.media_type || item.content_type || item.mime_type));
        const thumb = firstText(id && window.PlatformAPI?.media?.thumbnailUrl ? window.PlatformAPI.media.thumbnailUrl(oid, id, 320) : '', item.thumb, item.thumbnail_url, item.src, item.url);
        return { id, thumb, video, at: firstText(item.taken_at, item.metadata?.taken_at, item.uploaded_at, item.created_at), label: firstText(item.label, item.alt, item.name) };
      }).filter((item) => item.thumb)
        .sort((a, b) => (toDate(b.at)?.getTime() || 0) - (toDate(a.at)?.getTime() || 0));
    },
    async events(oid, pid, options = {}){
      let events = array(project()?.events);
      if (options.fresh && window.PlatformAPI?.projects?.get) {
        const result = await window.PlatformAPI.projects.get(oid, pid).catch(() => null);
        if (result?.document?.data) events = array(result.document.data.events);
      }
      return events;
    },
    async materials(oid, pid){
      const result = await window.MaterialsAPI.projects.list(oid, pid);
      return array(result?.material_lists).filter((list) => !clean(list?.archived_at));
    },
    async money(oid, pid){
      const [summary, invoices] = await Promise.all([
        window.PaymentsAPI.projects.summary(oid, pid),
        window.PaymentsAPI.invoices?.list ? window.PaymentsAPI.invoices.list(oid, pid).catch(() => null) : Promise.resolve(null)
      ]);
      return { summary: summary?.summary || {}, invoices: array(invoices?.invoices) };
    },
    async docs(oid, pid){
      const result = await window.DocumentsAPI.documents.listForProject(oid, pid);
      return array(result?.documents).filter((doc) => !clean(doc?.archived_at) && !clean(doc?.deleted_at));
    },
    async checklists(oid, pid){
      const result = await window.CrewAPI.projects.checklists(oid, pid);
      return array(result?.checklists);
    },
    async comms(oid, pid){
      const result = await window.CommsAPI.overview(oid, pid);
      return result?.overview || {};
    }
  };

  async function load(names, options = {}){
    const oid = state.orgId, pid = state.projectId, generation = state.generation;
    if (!oid || !pid) return;
    await Promise.all(names.map(async (name) => {
      if (!sectionEnabled(name)) { state.off[name] = true; return; }
      if (!options.quiet) state.loading[name] = true;
      try {
        const value = await loaders[name](oid, pid, options);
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

  // ---------------------------------------------------------------------------------------------------------------
  // Derived facts

  function walk(nodes, visit, parents = []){
    for (const node of array(nodes)) {
      visit(node, parents);
      walk(node.children, visit, [...parents, node]);
    }
  }

  function planStages(plan){
    const roots = array(plan?.root_nodes);
    let stages = [];
    walk(roots, (node) => { if (clean(node.terminology_key) === 'work.stage') stages.push(node); });
    if (!stages.length) stages = roots.length === 1 ? array(roots[0].children) : roots;
    return stages.sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
  }

  const DONE = new Set(['completed', 'skipped']);
  function planSummary(plan){
    const stages = planStages(plan);
    const done = stages.filter((stage) => DONE.has(clean(stage.status))).length;
    const finished = clean(plan.status) === 'completed' || !!clean(plan.completed_at);
    const current = finished ? null : (stages.find((stage) => ['active', 'ready'].includes(clean(stage.status))) || stages.find((stage) => !DONE.has(clean(stage.status))) || null);
    return { plan, stages, done, current, finished, color: firstText(plan.metadata?.board_color, 'var(--primary,#d93025)') };
  }

  function readyTodos(){
    const todos = [];
    for (const plan of array(state.data.plans)) {
      walk(plan.root_nodes, (node, parents) => {
        if (!node.actionable || !['ready', 'active'].includes(clean(node.status))) return;
        const stage = [...parents].reverse().find((parent) => clean(parent.terminology_key) === 'work.stage');
        todos.push({ id: node.id, title: clean(node.title), stage: clean(stage?.title), plan: clean(plan.title), due: toDate(node.due_at), color: firstText(plan.metadata?.board_color, 'var(--primary,#d93025)') });
      });
    }
    return todos.sort((a, b) => (a.due?.getTime() || Infinity) - (b.due?.getTime() || Infinity));
  }

  function eventStart(event){
    try { const date = window.PlatformScheduling?.eventStart?.(event); if (date instanceof Date && Number.isFinite(date.getTime())) return date; } catch (_) {}
    return toDate(event?.start_at || event?.start || event?.scheduled_at);
  }
  function eventEnd(event){ return toDate(event?.end_at || event?.end); }
  function eventScheduled(event){
    try { if (typeof window.PlatformScheduling?.eventIsScheduled === 'function') return window.PlatformScheduling.eventIsScheduled(event); } catch (_) {}
    return !['unscheduled', 'cancelled', 'canceled'].includes(clean(event?.status).toLowerCase()) && !!eventStart(event);
  }
  function eventKind(event){
    const type = clean(event?.event_type_default_id || event?.event_type_id || event?.type_id || event?.type).toLowerCase();
    if (/appointment|sales|consult|estimate|inspection/.test(type)) return 'appointment';
    if (/deliver/.test(type)) return 'delivery';
    return 'work';
  }
  function eventAssignee(event){
    const users = array(event?.assigned_users).map((user) => firstText(user?.name, user?.email)).filter(Boolean);
    if (users.length) return users.join(', ');
    return array(event?.resource_refs)
      .filter((ref) => ['organization_user', 'resource_group', 'organization_connection'].includes(ref?.kind) && ref.role !== 'operator')
      .map((ref) => clean(ref.name)).filter(Boolean).join(', ');
  }
  function scheduleFacts(){
    const now = Date.now();
    const events = array(state.data.events).filter((event) => !clean(event?.parent_event_id)).filter(eventScheduled)
      .map((event) => ({ event, start: eventStart(event), end: eventEnd(event) }))
      .filter((entry) => entry.start)
      .sort((a, b) => a.start - b.start);
    const upcoming = events.filter((entry) => (entry.end || entry.start).getTime() >= now);
    const past = events.filter((entry) => (entry.end || entry.start).getTime() < now);
    return { upcoming, last: past[past.length - 1] || null };
  }

  function docStatus(doc){
    try { const progress = window.FMDocModel?.documentProgress?.(doc); if (progress) return clean(progress).toLowerCase(); } catch (_) {}
    if (clean(doc?.signed_at)) return 'signed';
    return clean(doc?.status || 'draft').toLowerCase();
  }
  const WAITING_DOC = new Set(['sent', 'viewed', 'opened', 'awaiting_signature', 'pending_signature']);

  function checklistFacts(){
    const lists = array(state.data.checklists).map((list) => {
      const items = array(list.items).filter((item) => !clean(item?.deleted_at));
      return { list, items, done: items.filter((item) => item.completed).length };
    }).filter((entry) => entry.items.length);
    const open = [];
    // An item ticked here a moment ago stays in place (done, with Undo) until its undo window closes.
    for (const entry of lists) for (const item of entry.items) if ((!item.completed || state.justChecked.has(item.id)) && clean(item.item_type || 'check') !== 'rating') open.push({ list: entry.list, item });
    return { lists, open, total: lists.reduce((sum, entry) => sum + entry.items.length, 0), done: lists.reduce((sum, entry) => sum + entry.done, 0) };
  }

  function moneyFacts(){
    const value = state.data.money;
    if (!value) return null;
    const summary = value.summary || {};
    const total = Number(summary.project_total_cents ?? summary.projected_revenue_cents ?? 0);
    const collected = Number(summary.total_collected_cents || 0);
    const remaining = Number(summary.total_remaining_cents ?? Math.max(0, total - collected));
    const currency = firstText(summary.currency, summary.expense_summary?.currency, 'USD');
    const profit = Number(summary.forecast_profit_cents ?? summary.projected_profit_cents ?? 0);
    const expenses = Number(summary.forecast_expenses_cents ?? summary.projected_expenses_cents ?? 0);
    const invoices = array(value.invoices).slice().sort((a, b) => (toDate(b.issue_date || b.created_at)?.getTime() || 0) - (toDate(a.issue_date || a.created_at)?.getTime() || 0));
    const overdue = invoices.filter((invoice) => clean(invoice.status).toLowerCase() === 'overdue');
    return { total, collected, remaining, currency, profit, expenses, invoices, overdue };
  }

  function listItemCount(list){ return array(list?.current_items || list?.items).length; }
  function listStatus(list){
    const delivery = clean(list?.delivery_status).toLowerCase();
    const status = clean(list?.status).toLowerCase();
    if (delivery === 'delivered' || status === 'delivered') return { key:'done', text: T('st_delivered', 'Delivered') };
    if (status === 'partially_delivered' || delivery === 'partially_delivered') return { key:'progress', text: T('st_partly_delivered', 'Partly delivered') };
    if (status === 'ordered' || clean(list?.ordered_at)) return { key:'progress', text: T('st_ordered', 'Ordered') };
    if (clean(list?.schedule_status) === 'scheduled' || clean(list?.schedule_event_id)) return { key:'progress', text: T('st_scheduled', 'Scheduled') };
    if (clean(list?.resource_type) === 'labor') return { key:'idle', text: list?.assignment && Object.keys(list.assignment).length ? T('st_assigned', 'Assigned') : T('st_not_assigned', 'Not assigned') };
    return { key:'idle', text: T('st_not_ordered', 'Not ordered') };
  }

  // What the agent strip suggests asking, most useful first.
  function agentSuggestions(){
    const out = [];
    const docs = array(state.data.docs);
    const waiting = docs.find((doc) => WAITING_DOC.has(docStatus(doc)));
    const moneyNow = moneyFacts();
    const schedule = scheduleFacts();
    const todos = readyTodos();
    const checks = checklistFacts();
    if (waiting) out.push({ label: T('ask_doc_follow', 'Follow up on “{title}”', { title: firstText(waiting.title, T('the_document', 'the document')) }), prompt: T('ask_doc_follow_prompt', 'The document “{title}” on this project was sent but is not signed yet. Draft a short, friendly follow-up message to the customer about it. Do not send anything.', { title: firstText(waiting.title, T('the_document', 'the document')) }) });
    if (moneyNow && moneyNow.remaining > 0 && moneyNow.collected > 0) out.push({ label: T('ask_balance', 'Draft a payment reminder'), prompt: T('ask_balance_prompt', 'This project still has {amount} to collect. Draft a polite payment reminder to the customer. Do not send anything.', { amount: money(moneyNow.remaining, moneyNow.currency) }) });
    if (!state.off.events && !schedule.upcoming.length) out.push({ label: T('ask_book', 'What should be booked next?'), prompt: T('ask_book_prompt', 'Nothing is on the schedule for this project. Based on where the project stands, what should be booked next and when? Suggest it, do not book it.') });
    if (todos[0]) out.push({ label: T('ask_todo', 'Help with “{title}”', { title: todos[0].title }), prompt: T('ask_todo_prompt', 'Help me with the to-do “{title}” on this project: what does it involve and what do I need to do it?', { title: todos[0].title }) });
    if (checks.open.length) out.push({ label: T('ask_checklists', 'What’s left on the checklists?'), prompt: T('ask_checklists_prompt', 'Which checklist items on this project are still open, and which matter most right now?') });
    out.push({ label: T('ask_risks', 'Anything at risk?'), prompt: T('ask_risks_prompt', 'Look over this project (schedule, documents, money, materials, to-dos) and tell me anything that looks late, missing or at risk.') });
    return out.slice(0, 3);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Rendering. Every block carries data-po2-key so a refresh patches it in place.

  function icon(name){ return `<i class="fas ${esc(name)}" aria-hidden="true"></i>`; }
  function action(act, label, iconName, extra = '', kind = ''){
    return `<button type="button" class="po2-btn${kind ? ` po2-btn-${kind}` : ''}" data-po2-act="${esc(act)}"${extra}>${iconName ? icon(iconName) : ''}<span>${esc(label)}</span></button>`;
  }
  function askButton(topic, label){
    return `<button type="button" class="po2-ask" data-po2-act="ask-card" data-po2-topic="${esc(topic)}" title="${esc(label)}" aria-label="${esc(label)}">${icon('fa-wand-magic-sparkles')}</button>`;
  }
  function card({ key, iconName, title, open, openLabel, ask, status = '', statusKind = '', body = '', actions = '', wide = false }){
    const head = open
      ? `<button type="button" class="po2-card-title" data-po2-act="open" data-po2-tab="${esc(open)}" title="${esc(openLabel || title)}">${icon(iconName)}<span>${esc(title)}</span>${icon('fa-chevron-right po2-chev')}</button>`
      : `<div class="po2-card-title">${icon(iconName)}<span>${esc(title)}</span></div>`;
    return `<section class="po2-card${wide ? ' po2-card-wide' : ''}" data-po2-key="${esc(key)}" aria-label="${esc(title)}">
      <header class="po2-card-head">${head}${ask ? askButton(key, ask) : ''}</header>
      ${status ? `<div class="po2-status${statusKind ? ` po2-status-${statusKind}` : ''}">${status}</div>` : ''}
      <div class="po2-card-body">${body}</div>
      ${actions ? `<footer class="po2-actions">${actions}</footer>` : ''}
    </section>`;
  }
  function skeleton(key, iconName, title){
    return `<section class="po2-card is-loading" data-po2-key="${esc(key)}" aria-busy="true"><header class="po2-card-head"><div class="po2-card-title">${icon(iconName)}<span>${esc(title)}</span></div></header><div class="po2-card-body"><div class="po2-skel"></div><div class="po2-skel short"></div></div></section>`;
  }
  function empty(text){ return `<div class="po2-empty">${esc(text)}</div>`; }
  function pill(text, kind){ return `<span class="po2-pill po2-pill-${esc(kind || 'idle')}">${esc(text)}</span>`; }

  function renderStanding(){
    const plans = array(state.data.plans).map(planSummary).filter((entry) => entry.stages.length);
    const todos = readyTodos();
    const loading = state.loading.plans && !state.data.plans;
    let track = '';
    if (loading) track = '<div class="po2-skel"></div><div class="po2-skel short"></div>';
    else if (!plans.length) track = `<div class="po2-track-empty">${icon('fa-diagram-project')}<span>${esc(T('no_scope', 'No scope is running on this project yet.'))}</span>${action('open', T('open_project_tab', 'Open Project'), '', ' data-po2-tab="materials"', 'link')}</div>`;
    else track = plans.map(({ plan, stages, done, current, finished, color }) => {
      const outcome = clean(plan.outcome).toLowerCase();
      const label = finished ? (outcome === 'lost' ? T('plan_lost', 'Lost') : T('plan_done', 'Complete')) : firstText(current?.title, T('plan_started', 'Started'));
      const segments = stages.map((stage) => {
        const status = clean(stage.status);
        const cls = DONE.has(status) || finished ? 'done' : (stage === current ? 'now' : 'next');
        return `<span class="po2-seg po2-seg-${cls}" title="${esc(`${clean(stage.title)} · ${humanize(status)}`)}"></span>`;
      }).join('');
      return `<button type="button" class="po2-plan" data-po2-act="tray" data-po2-tray="todo" style="--po2-plan:${esc(color)}">
        <span class="po2-plan-head"><span class="po2-plan-name">${esc(plan.title)}</span><span class="po2-plan-step">${esc(finished ? label : T('stage_of', 'Stage {n} of {total}', { n: Math.min(stages.length, done + 1), total: stages.length }))}</span></span>
        <span class="po2-segs" aria-hidden="true">${segments}</span>
        <span class="po2-plan-now">${finished ? icon('fa-circle-check') : icon('fa-location-dot')}<strong>${esc(label)}</strong></span>
      </button>`;
    }).join('');
    const todoRows = todos.slice(0, 4).map((todo) => `<button type="button" class="po2-todo" data-po2-act="tray" data-po2-tray="todo" data-po2-key="todo-${esc(todo.id)}">
        <span class="po2-todo-dot" style="--po2-plan:${esc(todo.color)}"></span>
        <span class="po2-todo-text"><strong>${esc(todo.title)}</strong><small>${esc([todo.stage, todo.plan].filter(Boolean).join(' · '))}</small></span>
        ${todo.due ? `<span class="po2-todo-due">${esc(dayLabel(todo.due))}</span>` : ''}
      </button>`).join('');
    const more = todos.length > 4 ? `<button type="button" class="po2-more" data-po2-act="tray" data-po2-tray="todo">${esc(T('more_todos', '{n} more to-dos', { n: todos.length - 4 }))}</button>` : '';
    return `<section class="po2-standing" data-po2-key="standing">
      <div class="po2-where"><div class="po2-kicker">${esc(T('where_it_stands', 'Where it stands'))}</div>${track}</div>
      <div class="po2-next"><div class="po2-kicker">${esc(T('next_up', 'Next up'))}${todos.length ? `<span class="po2-count">${todos.length}</span>` : ''}</div>
        ${loading ? '<div class="po2-skel"></div>' : (todoRows ? `<div class="po2-todos">${todoRows}${more}</div>` : empty(T('no_todos', 'Nothing is waiting on anyone right now.')))}
      </div>
    </section>`;
  }

  function renderAgent(){
    const chips = agentSuggestions().map((entry, index) => `<button type="button" class="po2-chip" data-po2-act="ask" data-po2-prompt="${esc(entry.prompt)}" data-po2-key="chip-${index}">${esc(entry.label)}</button>`).join('');
    const lead = state.agentOpen ? T('agent_open', 'The agent is open. Ask it about anything on this page.') : T('agent_closed', 'Ask the project agent');
    return `<section class="po2-agent${state.agentOpen ? ' is-open' : ''}" data-po2-key="agent">
      <button type="button" class="po2-agent-ask" data-po2-act="ask" data-po2-prompt="" aria-label="${esc(T('agent_ask_label', 'Ask the project agent'))}">${icon('fa-wand-magic-sparkles')}<span>${esc(lead)}</span></button>
      <div class="po2-chips"><button type="button" class="po2-chip po2-chip-main" data-po2-act="ask" data-po2-key="chip-main" data-po2-prompt="${esc(T('ask_catch_up_prompt', 'Catch me up on this project: where it stands, what happened last, and what should happen next.'))}">${icon('fa-bolt')}${esc(T('ask_catch_up', 'Catch me up'))}</button>${chips}</div>
    </section>`;
  }

  function renderPhotos(){
    const key = 'photos', title = T('photos', 'Photos');
    if (state.off.photos) return '';
    if (!state.data.photos && state.loading.photos) return skeleton(key, 'fa-images', title);
    const photos = array(state.data.photos);
    const shown = photos.slice(0, 8);
    const body = shown.length
      ? `<div class="po2-photos">${shown.map((photo, index) => `<button type="button" class="po2-photo" data-po2-act="open" data-po2-tab="photos" data-po2-key="photo-${esc(photo.id || index)}" title="${esc(photo.label || title)}"><img src="${esc(photo.thumb)}" alt="${esc(photo.label)}" loading="lazy" decoding="async">${photo.video ? `<span class="po2-photo-video">${icon('fa-play')}</span>` : ''}${index === shown.length - 1 && photos.length > shown.length ? `<span class="po2-photo-more">+${photos.length - shown.length + 1}</span>` : ''}</button>`).join('')}</div>`
      : `<button type="button" class="po2-photo-empty" data-po2-act="camera">${icon('fa-camera')}<span>${esc(T('no_photos', 'No photos yet. Take the first ones.'))}</span></button>`;
    const latest = toDate(photos[0]?.at);
    return card({
      key, iconName:'fa-images', title, open:'photos', openLabel: T('open_photos', 'Open Photos'), ask: T('ask_photos_label', 'Ask the agent about the photos'),
      status: photos.length ? esc(T('photos_status', '{n} {noun}', { n: photos.length, noun: plural(photos.length, T('photo', 'photo'), T('photos_lc', 'photos')) })) + (latest ? ` · ${esc(T('latest', 'latest {date}', { date: inlineDay(latest) }))}` : '') : '',
      body,
      actions: action('camera', T('camera', 'Camera'), 'fa-camera', '', 'primary') + (photos.length ? action('open', T('all_photos', 'All photos'), 'fa-images', ' data-po2-tab="photos"') : '')
    });
  }

  function renderSchedule(){
    const key = 'schedule', title = T('schedule', 'Schedule');
    if (state.off.events) return '';
    if (!state.data.events && state.loading.events) return skeleton(key, 'fa-calendar-days', title);
    const { upcoming, last } = scheduleFacts();
    const kinds = { appointment: T('kind_appointment', 'Appointment'), work: T('kind_work', 'Work'), delivery: T('kind_delivery', 'Delivery') };
    const rows = upcoming.slice(0, 3).map(({ event, start, end }) => {
      const who = eventAssignee(event);
      const allDay = event.all_day === true;
      return `<button type="button" class="po2-event po2-event-${eventKind(event)}" data-po2-act="open" data-po2-tab="schedule" data-po2-key="event-${esc(event.id)}">
        <span class="po2-date"><small>${esc(new Intl.DateTimeFormat(locale(), { month:'short' }).format(start))}</small><strong>${start.getDate()}</strong></span>
        <span class="po2-event-text"><strong>${esc(firstText(event.title, kinds[eventKind(event)]))}</strong><small>${esc([dayLabel(start), allDay ? T('all_day', 'All day') : `${timeLabel(start)}${end ? `–${timeLabel(end)}` : ''}`, who].filter(Boolean).join(' · '))}</small></span>
        ${pill(kinds[eventKind(event)], eventKind(event))}
      </button>`;
    }).join('');
    const status = upcoming.length
      ? esc(T('next_event', 'Next: {what} {when}', { what: firstText(upcoming[0].event.title, kinds[eventKind(upcoming[0].event)]), when: inlineDay(upcoming[0].start) }))
      : esc(T('nothing_booked', 'Nothing booked'));
    const footnote = last ? `<div class="po2-foot">${icon('fa-clock-rotate-left')}${esc(T('last_event', 'Last: {what}, {when}', { what: firstText(last.event.title, kinds[eventKind(last.event)]), when: inlineDay(last.start) }))}</div>` : '';
    return card({
      key, iconName:'fa-calendar-days', title, open:'schedule', openLabel: T('open_schedule', 'Open Schedule'), ask: T('ask_schedule_label', 'Ask the agent about the schedule'),
      status, statusKind: upcoming.length ? '' : 'warn',
      body: (rows ? `<div class="po2-rows">${rows}</div>` : empty(T('no_events', 'No appointments or work on the calendar.'))) + footnote,
      actions: action('book', T('book', 'Book'), 'fa-calendar-plus', '', 'primary') + (upcoming.length > 3 ? action('open', T('more_events', '{n} more', { n: upcoming.length - 3 }), '', ' data-po2-tab="schedule"') : '')
    });
  }

  function renderScope(){
    const key = 'scope', title = T('scope_materials', 'Scope & materials');
    if (state.off.materials) return '';
    if (!state.data.materials && state.loading.materials) return skeleton(key, 'fa-boxes-stacked', title);
    const lists = array(state.data.materials);
    const types = { material: T('type_material', 'Materials'), labor: T('type_labor', 'Work order'), equipment: T('type_equipment', 'Equipment') };
    const typeIcon = { material: 'fa-boxes-stacked', labor: 'fa-helmet-safety', equipment: 'fa-truck-pickup' };
    const rows = lists.slice(0, 5).map((list) => {
      const st = listStatus(list), count = listItemCount(list), type = clean(list.resource_type) || 'material';
      return `<button type="button" class="po2-list" data-po2-act="open" data-po2-tab="materials" data-po2-key="list-${esc(list.id)}">
        <span class="po2-list-icon" style="--po2-color:${esc(firstText(list.color, 'var(--primary,#d93025)'))}">${icon(typeIcon[type] || 'fa-list')}</span>
        <span class="po2-list-text"><strong>${esc(firstText(list.title, types[type]))}</strong><small>${esc([types[type], T('items_count', '{n} {noun}', { n: count, noun: plural(count, T('item', 'item'), T('items', 'items')) })].join(' · '))}</small></span>
        ${pill(st.text, st.key)}
      </button>`;
    }).join('');
    const notOrdered = lists.filter((list) => clean(list.resource_type || 'material') === 'material' && listStatus(list).key === 'idle' && listItemCount(list) > 0).length;
    const status = lists.length
      ? esc(T('lists_status', '{n} {noun}', { n: lists.length, noun: plural(lists.length, T('list', 'list'), T('lists', 'lists')) })) + (notOrdered ? ` · <span class="po2-warn-text">${esc(T('not_ordered_n', '{n} not ordered', { n: notOrdered }))}</span>` : '')
      : '';
    return card({
      key, iconName:'fa-boxes-stacked', title, open:'materials', openLabel: T('open_project_tab', 'Open Project'), ask: T('ask_scope_label', 'Ask the agent about the scope and materials'),
      status,
      body: rows ? `<div class="po2-rows">${rows}</div>` : empty(T('no_lists', 'No materials, work orders or equipment yet.')),
      actions: action('open', lists.length ? T('open_lists', 'Open lists') : T('add_lists', 'Add materials'), lists.length ? 'fa-arrow-right' : 'fa-plus', ' data-po2-tab="materials"')
    });
  }

  function renderMoney(){
    const key = 'money', title = T('money', 'Money');
    if (state.off.money) return '';
    if (!state.data.money && state.loading.money) return skeleton(key, 'fa-dollar-sign', title);
    const facts = moneyFacts();
    if (!facts) return card({ key, iconName:'fa-dollar-sign', title, open:'money', body: empty(T('money_unreadable', 'Money could not be read just now.')) });
    const { total, collected, remaining, currency, profit, expenses, invoices, overdue } = facts;
    const percent = total > 0 ? Math.max(0, Math.min(100, Math.round((collected / total) * 100))) : 0;
    const figures = total > 0
      ? `<div class="po2-money">
          <div class="po2-money-main"><strong>${esc(money(collected, currency))}</strong><span>${esc(T('collected_of', 'collected of {total}', { total: money(total, currency) }))}</span></div>
          <div class="po2-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span style="width:${percent}%"></span></div>
          <div class="po2-money-facts">
            <span><small>${esc(T('to_collect', 'To collect'))}</small><strong class="${remaining > 0 ? 'po2-warn-text' : ''}">${esc(money(remaining, currency))}</strong></span>
            ${expenses ? `<span><small>${esc(T('costs', 'Costs'))}</small><strong>${esc(money(expenses, currency))}</strong></span>` : ''}
            <span><small>${esc(T('profit', 'Profit'))}</small><strong class="${profit < 0 ? 'po2-bad-text' : ''}">${esc(money(profit, currency))}</strong></span>
          </div>
        </div>`
      : `<div class="po2-money"><div class="po2-money-main is-empty"><strong>${esc(T('no_contract', 'No contract total yet'))}</strong>${expenses ? `<span>${esc(T('costs_so_far', 'Costs planned: {amount}', { amount: money(expenses, currency) }))}</span>` : ''}</div></div>`;
    const invoiceRows = invoices.slice(0, 3).map((invoice) => {
      const st = clean(invoice.status).toLowerCase();
      const kind = st === 'paid' ? 'done' : (st === 'overdue' ? 'bad' : (['sent', 'due', 'open', 'partially_paid'].includes(st) ? 'progress' : 'idle'));
      return `<button type="button" class="po2-line" data-po2-act="open" data-po2-tab="money" data-po2-key="invoice-${esc(invoice.id)}">
        <span>${icon('fa-file-invoice-dollar')}${esc(firstText(invoice.invoice_number && `#${invoice.invoice_number}`, invoice.title, T('invoice', 'Invoice')))}</span>
        <span class="po2-line-end">${esc(money(invoice.total_cents, currency))}${pill(humanize(st) || T('draft', 'Draft'), kind)}</span>
      </button>`;
    }).join('');
    return card({
      key, iconName:'fa-dollar-sign', title, open:'money', openLabel: T('open_money', 'Open Money'), ask: T('ask_money_label', 'Ask the agent about the money'),
      status: overdue.length ? `<span class="po2-bad-text">${esc(T('overdue_n', '{n} overdue {noun}', { n: overdue.length, noun: plural(overdue.length, T('invoice_lc', 'invoice'), T('invoices_lc', 'invoices')) }))}</span>` : '',
      body: figures + (invoiceRows ? `<div class="po2-lines">${invoiceRows}</div>` : ''),
      actions: action('money', T('take_payment', 'Take payment'), 'fa-hand-holding-dollar', ' data-po2-view="take_payment"', 'primary') + action('money', T('new_invoice', 'Invoice'), 'fa-file-invoice-dollar', ' data-po2-view="new_invoice"')
    });
  }

  function renderDocs(){
    const key = 'docs', title = T('documents', 'Documents');
    if (state.off.docs) return '';
    if (!state.data.docs && state.loading.docs) return skeleton(key, 'fa-file-signature', title);
    const docs = array(state.data.docs).slice().sort((a, b) => (toDate(b.updated_at || b.created_at)?.getTime() || 0) - (toDate(a.updated_at || a.created_at)?.getTime() || 0));
    const kindOf = (status) => (['signed', 'paid', 'completed', 'accepted'].includes(status) ? 'done' : (['declined', 'expired', 'void', 'overdue'].includes(status) ? 'bad' : (WAITING_DOC.has(status) ? 'progress' : 'idle')));
    const rows = docs.slice(0, 4).map((doc) => {
      const status = docStatus(doc);
      return `<button type="button" class="po2-line" data-po2-act="doc" data-po2-doc="${esc(doc.id)}" data-po2-key="doc-${esc(doc.id)}">
        <span>${icon('fa-file-lines')}${esc(firstText(doc.title, doc.name, humanize(doc.document_type || doc.type), T('document', 'Document')))}</span>
        <span class="po2-line-end"><small>${esc(shortDate(doc.updated_at || doc.created_at))}</small>${pill(humanize(status), kindOf(status))}</span>
      </button>`;
    }).join('');
    const waiting = docs.filter((doc) => WAITING_DOC.has(docStatus(doc))).length;
    const signed = docs.filter((doc) => kindOf(docStatus(doc)) === 'done').length;
    const bits = [];
    if (signed) bits.push(esc(T('signed_n', '{n} signed', { n: signed })));
    if (waiting) bits.push(`<span class="po2-warn-text">${esc(T('waiting_n', '{n} waiting on the customer', { n: waiting }))}</span>`);
    return card({
      key, iconName:'fa-file-signature', title, open:'docs', openLabel: T('open_docs', 'Open Docs'), ask: T('ask_docs_label', 'Ask the agent about the documents'),
      status: bits.join(' · '),
      body: rows ? `<div class="po2-lines">${rows}</div>` : empty(T('no_docs', 'No proposals, contracts or other documents yet.')),
      actions: action('new-doc', T('new_document', 'New document'), 'fa-plus', '', 'primary') + (docs.length > 4 ? action('open', T('all_docs', 'All {n}', { n: docs.length }), '', ' data-po2-tab="docs"') : '')
    });
  }

  function renderChecklists(){
    const key = 'checklists', title = T('checklists', 'Checklists');
    if (state.off.checklists) return '';
    if (!state.data.checklists && state.loading.checklists) return skeleton(key, 'fa-list-check', title);
    const facts = checklistFacts();
    const bars = facts.lists.slice(0, 3).map(({ list, items, done }) => {
      const percent = items.length ? Math.round((done / items.length) * 100) : 0;
      return `<div class="po2-check-list" data-po2-key="cl-${esc(list.id)}"><span class="po2-check-name">${esc(firstText(list.title, title))}</span><span class="po2-bar small"><span style="width:${percent}%"></span></span><span class="po2-check-count">${done}/${items.length}</span></div>`;
    }).join('');
    const open = facts.open.slice(0, 4).map(({ list, item }) => {
      const busy = state.busy.has(item.id);
      const done = !!item.completed;
      const sub = facts.lists.length > 1 ? `<small>${esc(firstText(list.title))}</small>` : '';
      return `<button type="button" class="po2-check${done ? ' is-done' : ''}" data-po2-act="${done ? 'uncheck' : 'check'}" data-po2-list="${esc(list.id)}" data-po2-item="${esc(item.id)}" data-po2-key="ci-${esc(item.id)}"${busy ? ' disabled aria-busy="true"' : ''} aria-label="${esc(done ? T('mark_not_done', 'Undo “{title}”', { title: clean(item.title) }) : T('mark_done', 'Mark “{title}” done', { title: clean(item.title) }))}">
        <span class="po2-box">${busy ? icon('fa-spinner fa-spin') : (done ? icon('fa-check') : '')}</span><span class="po2-check-text">${esc(clean(item.title))}${sub}</span>${done && !busy ? `<span class="po2-undo">${esc(T('undo', 'Undo'))}</span>` : ''}
      </button>`;
    }).join('');
    return card({
      key, iconName:'fa-list-check', title, open:'checklists', openLabel: T('open_checklists', 'Open Checklists'), ask: T('ask_checklists_label', 'Ask the agent about the checklists'),
      status: facts.total ? esc(T('checks_status', '{done} of {total} done', { done: facts.done, total: facts.total })) : '',
      statusKind: facts.total && facts.done === facts.total ? 'good' : '',
      body: facts.lists.length ? `${bars ? `<div class="po2-check-lists">${bars}</div>` : ''}${open ? `<div class="po2-checks">${open}</div>` : `<div class="po2-empty good">${icon('fa-circle-check')}${esc(T('all_checked', 'Every item is done.'))}</div>`}` : empty(T('no_checklists', 'No checklists on this project.')),
      actions: action('open', facts.lists.length ? T('open_checklists_short', 'All checklists') : T('add_checklist', 'Add a checklist'), facts.lists.length ? 'fa-arrow-right' : 'fa-plus', ' data-po2-tab="checklists"')
    });
  }

  function renderComms(){
    const key = 'comms', title = T('conversations', 'Conversations');
    if (state.off.comms) return '';
    if (!state.data.comms && state.loading.comms) return skeleton(key, 'fa-comments', title);
    const overview = state.data.comms || {};
    const channelIcon = { email: 'fa-envelope', sms: 'fa-comment-sms', call: 'fa-phone', webchat: 'fa-comments', portal: 'fa-comments' };
    const recent = array(overview.recent).slice(0, 3).map((message) => {
      const channel = clean(message.channel).toLowerCase();
      const inbound = clean(message.direction).toLowerCase() === 'inbound';
      const who = firstText(message.sender?.name, message.sender?.address, inbound ? T('customer', 'Customer') : T('you', 'Your team'));
      const text = firstText(message.subject, message.text, message.summary).replace(/\s+/g, ' ').slice(0, 140);
      return `<button type="button" class="po2-msg${inbound ? ' is-in' : ''}" data-po2-act="open" data-po2-tab="comms" data-po2-key="msg-${esc(message.id)}">
        <span class="po2-msg-icon">${icon(channelIcon[channel] || 'fa-message')}</span>
        <span class="po2-msg-text"><strong>${esc(who)}</strong><small>${esc(text || humanize(channel))}</small></span>
        <span class="po2-msg-when">${esc(shortDate(message.created_at))}</span>
      </button>`;
    }).join('');
    const drafts = array(overview.pending_ai_drafts).length;
    const total = Number(overview.total_messages || 0);
    const status = [total ? esc(T('messages_n', '{n} {noun}', { n: total, noun: plural(total, T('message', 'message'), T('messages', 'messages')) })) : '', drafts ? `<span class="po2-warn-text">${esc(T('drafts_n', '{n} {noun} to review', { n: drafts, noun: plural(drafts, T('draft_lc', 'draft'), T('drafts_lc', 'drafts')) }))}</span>` : ''].filter(Boolean).join(' · ');
    return card({
      key, iconName:'fa-comments', title, open:'comms', openLabel: T('open_comms', 'Open Comms'), ask: T('ask_comms_label', 'Ask the agent about the conversations'),
      status,
      body: recent ? `<div class="po2-rows">${recent}</div>` : empty(T('no_messages', 'No texts, emails or calls yet.')),
      actions: action('text', T('text', 'Text'), 'fa-comment-sms', '', 'primary') + action('email', T('email', 'Email'), 'fa-envelope') + (window.Portal?.ProjectCallTray ? action('call', T('call', 'Call'), 'fa-phone') : '')
    });
  }

  function markup(){
    if (!state.projectId) return `<div class="po2-draft" data-po2-key="draft">${icon('fa-gauge-high')}<p>${esc(T('draft_project', 'Save this project to see its overview: photos, schedule, scope, money and documents in one place.'))}</p></div>`;
    const cards = [renderSchedule(), renderPhotos(), renderMoney(), renderScope(), renderDocs(), renderChecklists(), renderComms()].filter(Boolean).join('');
    return `${renderStanding()}${renderAgent()}<div class="po2-grid" data-po2-key="grid">${cards}</div>`;
  }

  function render(){
    if (!state.body?.isConnected) return;
    const html = markup();
    if (html === state.lastHtml) return;
    const first = !state.lastHtml;
    state.lastHtml = html;
    const patch = window.PlatformUI?.patchChildren;
    if (first || typeof patch !== 'function') { state.body.innerHTML = html; return; }
    patch(state.body, html, { key: (node) => node?.dataset?.po2Key || '' });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Actions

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

  const CARD_PROMPTS = {
    photos: () => T('ask_photos_prompt', 'Look at the photos on this project. What do they show, and is anything missing that we should photograph?'),
    schedule: () => T('ask_schedule_prompt', 'Summarize this project’s schedule: what is booked, who is on it, and whether anything should be scheduled that is not.'),
    scope: () => T('ask_scope_prompt', 'Summarize this project’s scope: its material lists, work orders and equipment, and what still needs ordering, scheduling or assigning.'),
    money: () => T('ask_money_prompt', 'Summarize the money on this project: contract total, what is collected, what is owed, costs and expected profit. Flag anything unusual.'),
    docs: () => T('ask_docs_prompt', 'Summarize the documents on this project and where each one stands. Which ones need a follow-up?'),
    checklists: () => T('ask_checklists_prompt', 'Which checklist items on this project are still open, and which matter most right now?'),
    comms: () => T('ask_comms_prompt', 'Summarize the recent conversations with the customer on this project and tell me if anyone is waiting on a reply.')
  };

  async function camera(){
    try { window.FirstMateCamera?.prestart?.(); } catch (_) {}
    const open = window.Portal?.modules?.request?.openCamera;
    if (typeof open === 'function') return open();
    openTab('photos');
    const tab = await whenReady('photos', () => window.Portal?.ProjectPhotosTab);
    tab?.openCamera?.();
  }

  async function book(){
    openTab('schedule');
    const app = await whenReady('schedule', () => (typeof window.Portal?.ProjectScheduleApp?.openScheduleDialog === 'function' ? window.Portal.ProjectScheduleApp : null));
    if (!app) return;
    const production = array(state.data.plans).some((plan) => !plan.sales && clean(plan.status) === 'active');
    app.openScheduleDialog(production ? 'project_work' : 'sales_appointment');
  }

  function moneyDialog(view){
    openTab('money');
    window.Portal?.navigation?.push?.({ projectTab:'money', moneyView:view }, { ownedKeys:['projectTab', 'moneyView'] });
  }

  async function newDocument(){
    openTab('docs');
    const docs = await whenReady('docs', () => (typeof window.Portal?.ProjectDocsTab?.openNewDocument === 'function' ? window.Portal.ProjectDocsTab : null));
    docs?.openNewDocument?.();
  }

  function openDocument(id){
    openTab('docs');
    window.Portal?.navigation?.push?.({ projectTab:'docs', document:id }, { ownedKeys:['projectTab', 'document'] });
  }

  async function email(){
    openTab('comms');
    const comms = await whenReady('comms', () => (typeof window.Portal?.CommsTab?.composeEmail === 'function' ? window.Portal.CommsTab : null));
    comms?.composeEmail?.({});
  }

  function call(){
    window.Portal?.ProjectCallTray?.open?.({ project_id: state.projectId });
  }

  /** Ticks (or, within its undo window, unticks) a checklist item through the Checklists app's own writer. */
  async function checkItem(listId, itemId, completed = true){
    if (!listId || !itemId || state.busy.has(itemId) || !window.CrewAPI?.projects?.updateItemInChecklist) return;
    state.busy.add(itemId);
    clearTimeout(state.justChecked.get(itemId));
    state.justChecked.delete(itemId);
    render();
    try {
      await window.CrewAPI.projects.updateItemInChecklist(state.orgId, state.projectId, listId, itemId, { completed });
      const list = array(state.data.checklists).find((entry) => entry.id === listId);
      const item = array(list?.items).find((entry) => entry.id === itemId);
      if (item) { item.completed = completed; item.completed_at = completed ? new Date().toISOString() : null; }
      if (completed) state.justChecked.set(itemId, setTimeout(() => { state.justChecked.delete(itemId); render(); }, 6000));
    } catch (error) {
      toast(completed ? T('check_failed', 'That item could not be marked done.') : T('uncheck_failed', 'That item could not be put back.'), error?.message || '');
    } finally {
      state.busy.delete(itemId);
      render();
    }
  }

  function onClick(event){
    const button = event.target.closest?.('[data-po2-act]');
    if (!button || !state.root?.contains(button) || button.disabled) return;
    event.preventDefault();
    const act = button.dataset.po2Act;
    if (act === 'open') return openTab(button.dataset.po2Tab);
    if (act === 'tray') return openTray(button.dataset.po2Tray);
    if (act === 'ask') return void askAgent(button.dataset.po2Prompt || '');
    if (act === 'ask-card') return void askAgent(CARD_PROMPTS[button.dataset.po2Topic]?.() || '');
    if (act === 'camera') return void camera();
    if (act === 'book') return void book();
    if (act === 'money') return moneyDialog(button.dataset.po2View);
    if (act === 'new-doc') return void newDocument();
    if (act === 'doc') return openDocument(button.dataset.po2Doc);
    if (act === 'text') return openTray('messages');
    if (act === 'email') return void email();
    if (act === 'call') return call();
    if (act === 'check') return void checkItem(button.dataset.po2List, button.dataset.po2Item, true);
    if (act === 'uncheck') return void checkItem(button.dataset.po2List, button.dataset.po2Item, false);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Updates nobody asked for: re-read only what changed, then patch.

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
    void load(names, { quiet:true, fresh:true });
  }

  const TOPICS = [
    [/^work\./, ['plans']],
    [/^platform\.media\./, ['photos']],
    [/^platform\.project\./, ['events']],
    [/^(materials|equipment)\./, ['materials', 'money']],
    [/^payments\./, ['money']],
    [/^documents\./, ['docs', 'money']],
    [/^(workforce|crew|checklists?)\./, ['checklists']],
    [/^(communication|communications|channels|messaging|comms)\./, ['comms']]
  ];

  const WINDOW_EVENTS = {
    'fm:photos:changed': ['photos'],
    'fm:project-media-upload-resolved': ['photos'],
    'fm:calendar:refresh': ['events'],
    'fm:project-schedule:changed': ['events'],
    'fm:documents:refresh': ['docs', 'money'],
    'fm:work:updated': ['plans'],
    'fm:projects:refresh': ['events', 'plans']
  };
  const windowListeners = Object.entries(WINDOW_EVENTS).map(([name, sections]) => [name, (event) => {
    const id = clean(event?.detail?.projectId || event?.detail?.project_id);
    if (!id || id === state.projectId) queue(sections);
  }]);
  const hydrated = (event) => {
    const id = clean(event?.detail?.projectId);
    if (id && state.projectId && id !== state.projectId) return;
    queue(SECTIONS);
  };

  function startWatching(){
    stopWatching();
    for (const [name, listener] of windowListeners) window.addEventListener(name, listener);
    window.addEventListener('fm:project-modal:hydrated', hydrated);
    state.stopRealtime = window.PlatformRealtime?.subscribe?.(state.orgId, '', (event) => {
      const payload = event?.payload || {};
      const id = clean(payload.project_id || payload.projectId || payload.context?.project_id);
      if (!id || id !== state.projectId) return;
      const topic = clean(event.topic);
      const match = TOPICS.find(([pattern]) => pattern.test(topic));
      if (match) queue(match[1]);
    }, { onResync: () => queue(SECTIONS) }) || null;
    startPoll();
    watchAgent();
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
    clearTimeout(state.refreshTimer);
    state.refreshTimer = 0;
  }

  // The agent tray beside (or inside) the tab: the strip says so, and the cards' ask buttons stay visible.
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
    state.root?.classList.toggle('po2-agent-is-open', open);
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
.po2{container-type:inline-size;container-name:po2;box-sizing:border-box;height:100%;overflow:auto;overscroll-behavior:contain;background:#fff;color:#101828;padding:14px 16px 28px;font-size:13px;line-height:1.35;-webkit-font-smoothing:antialiased}
:where(.po2) *{box-sizing:border-box}
:where(.po2) button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;text-align:left;cursor:pointer;box-shadow:none;min-height:0;text-transform:none;letter-spacing:normal}
:where(.po2) button:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px;border-radius:8px}
.po2-body{display:flex;flex-direction:column;gap:12px;max-width:1480px;margin:0 auto}
.po2-kicker{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#667085;margin-bottom:8px}
.po2-count{min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:11px;letter-spacing:0;display:inline-flex;align-items:center;justify-content:center}
.po2-standing{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:12px;border:1px solid #eaecf0;border-radius:14px;padding:14px;background:linear-gradient(180deg,#fcfcfd,#fff)}
.po2-where{min-width:0;display:flex;flex-direction:column;gap:8px}
.po2-plan{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:"head now" "segs segs";gap:6px 10px;width:100%;padding:8px 10px;border-radius:10px;transition:background .15s}
.po2-plan:hover{background:#f9fafb}
.po2-plan-head{grid-area:head;display:flex;align-items:baseline;gap:8px;min-width:0}
.po2-plan-name{font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po2-plan-step{color:#667085;font-size:12px;white-space:nowrap}
.po2-plan-now{grid-area:now;display:flex;align-items:center;gap:6px;color:var(--po2-plan);font-size:12.5px;white-space:nowrap;max-width:220px;overflow:hidden}
.po2-plan-now strong{overflow:hidden;text-overflow:ellipsis;color:#101828}
.po2-segs{grid-area:segs;display:flex;gap:3px}
.po2-seg{flex:1;height:7px;border-radius:4px;background:#eaecf0}
.po2-seg-done{background:var(--po2-plan)}
.po2-seg-now{background:repeating-linear-gradient(-45deg,var(--po2-plan) 0 5px,color-mix(in srgb,var(--po2-plan) 55%,#fff) 5px 10px)}
.po2-track-empty{display:flex;align-items:center;gap:8px;color:#667085;padding:6px 2px;flex-wrap:wrap}
.po2-next{min-width:0;border-left:1px solid #eaecf0;padding-left:12px}
.po2-todos{display:flex;flex-direction:column;gap:2px}
.po2-todo{display:flex;align-items:center;gap:10px;width:100%;padding:7px 8px;border-radius:9px}
.po2-todo:hover{background:#f9fafb}
.po2-todo-dot{flex:none;width:14px;height:14px;border-radius:50%;border:2px solid var(--po2-plan)}
.po2-todo-text{display:flex;flex-direction:column;min-width:0;flex:1}
.po2-todo-text strong,.po2-todo-text small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po2-todo-text strong{font-weight:600}
.po2-todo-text small{color:#667085;font-size:11.5px}
.po2-todo-due{flex:none;font-size:11.5px;color:#b54708;font-weight:600}
.po2-more{font-size:12px;color:var(--primary,#d93025);font-weight:600;padding:4px 8px}
.po2-agent{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px;border-radius:14px;background:linear-gradient(90deg,color-mix(in srgb,var(--primary,#d93025) 7%,#fff),#fff 70%);border:1px solid color-mix(in srgb,var(--primary,#d93025) 18%,#eaecf0)}
.po2-agent-ask{display:flex;align-items:center;gap:8px;flex:1 1 200px;max-width:340px;min-width:0;height:36px;padding:0 12px;border-radius:10px;background:#fff;border:1px solid #e4e7ec;color:#475467;box-shadow:0 1px 2px rgba(16,24,40,.05)}
.po2-agent-ask i{color:var(--primary,#d93025)}
.po2-agent-ask span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po2-agent-ask:hover{border-color:color-mix(in srgb,var(--primary,#d93025) 45%,#e4e7ec)}
.po2-agent.is-open .po2-agent-ask{color:#101828;font-weight:600}
.po2-chips{display:flex;gap:6px;flex-wrap:wrap;flex:1 1 320px;min-width:0}
.po2-chip{display:inline-flex;align-items:center;gap:6px;max-width:100%;height:30px;padding:0 11px;border-radius:15px;background:#fff;border:1px solid #e4e7ec;font-size:12.5px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po2-chip:hover{border-color:var(--primary,#d93025);color:var(--primary,#d93025)}
.po2-chip-main{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.po2-chip-main:hover{color:var(--on-primary,#fff);filter:brightness(.95)}
.po2-grid{columns:3;column-gap:12px}
.po2-grid>.po2-card{break-inside:avoid;margin-bottom:12px}
.po2-card{display:flex;flex-direction:column;min-width:0;border:1px solid #eaecf0;border-radius:14px;background:#fff;padding:12px 12px 10px;box-shadow:0 1px 2px rgba(16,24,40,.04)}
.po2-card-head{display:flex;align-items:center;gap:6px;margin-bottom:4px}
.po2-card-title{display:flex;align-items:center;gap:8px;min-width:0;flex:1;font-size:14px;font-weight:700;padding:2px 4px 2px 0;border-radius:8px}
.po2-card-title>i:first-child{width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--primary,#d93025) 9%,#fff);color:var(--primary,#d93025);font-size:13px;flex:none}
.po2-card-title span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po2-chev{font-size:10px;color:#98a2b3;transition:transform .15s}
button.po2-card-title:hover .po2-chev{transform:translateX(2px);color:#475467}
.po2-ask{flex:none;width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;color:#98a2b3;opacity:.0;transition:opacity .15s,background .15s,color .15s}
.po2-card:hover .po2-ask,.po2-ask:focus-visible,.po2-agent-is-open .po2-ask{opacity:1}
.po2-ask:hover{background:color-mix(in srgb,var(--primary,#d93025) 9%,#fff);color:var(--primary,#d93025)}
@media (hover:none){.po2-ask{opacity:1}}
.po2-status{font-size:12px;color:#475467;margin:0 0 8px 36px}
.po2-status-warn{color:#b54708}
.po2-status-good{color:#067647}
.po2-warn-text{color:#b54708;font-weight:600}
.po2-bad-text{color:#b42318;font-weight:600}
.po2-card-body{min-width:0}
.po2-empty{color:#667085;font-size:12.5px;padding:10px 4px}
.po2-empty.good{color:#067647;display:flex;gap:6px;align-items:center}
.po2-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;padding-top:10px;border-top:1px solid #f2f4f7}
.po2-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 11px;border-radius:8px;border:1px solid #e4e7ec;background:#fff;font-size:12.5px;font-weight:600;color:#344054;white-space:nowrap}
.po2-btn:hover{background:#f9fafb}
.po2-btn-primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.po2-btn-primary:hover{background:var(--primary,#d93025);filter:brightness(.94)}
.po2-btn-link{border:0;color:var(--primary,#d93025);padding:0 4px;height:auto}
.po2-rows,.po2-lines{display:flex;flex-direction:column;gap:2px}
.po2-event,.po2-list,.po2-msg{display:flex;align-items:center;gap:10px;width:100%;padding:6px;border-radius:9px;min-width:0}
.po2-event:hover,.po2-list:hover,.po2-msg:hover,.po2-line:hover,.po2-check:hover{background:#f9fafb}
.po2-date{flex:none;width:40px;height:42px;border-radius:9px;border:1px solid #eaecf0;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.05}
.po2-date small{font-size:10px;font-weight:700;text-transform:uppercase;color:var(--primary,#d93025)}
.po2-date strong{font-size:16px}
.po2-event-text,.po2-list-text,.po2-msg-text{display:flex;flex-direction:column;min-width:0;flex:1}
.po2-event-text strong,.po2-list-text strong,.po2-msg-text strong{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po2-event-text small,.po2-list-text small,.po2-msg-text small{color:#667085;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po2-foot{display:flex;align-items:center;gap:6px;color:#667085;font-size:11.5px;padding:6px 6px 0}
.po2-pill{flex:none;display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:10px;font-size:11px;font-weight:600;white-space:nowrap;background:#f2f4f7;color:#475467}
.po2-pill-done{background:#ecfdf3;color:#067647}
.po2-pill-progress{background:#eff8ff;color:#175cd3}
.po2-pill-bad{background:#fef3f2;color:#b42318}
.po2-pill-appointment{background:#f4f3ff;color:#5925dc}
.po2-pill-work{background:#fff6ed;color:#c4320a}
.po2-pill-delivery{background:#f0f9ff;color:#026aa2}
.po2-list-icon{flex:none;width:30px;height:30px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--po2-color) 12%,#fff);color:var(--po2-color);font-size:12px}
.po2-photos{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;border-radius:10px;overflow:hidden}
.po2-photo{position:relative;display:block;aspect-ratio:1;background:#f2f4f7;overflow:hidden}
.po2-photo img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .2s}
.po2-photo:hover img{transform:scale(1.04)}
.po2-photo-video{position:absolute;left:6px;bottom:6px;width:20px;height:20px;border-radius:50%;background:rgba(16,24,40,.6);color:#fff;font-size:8px;display:flex;align-items:center;justify-content:center}
.po2-photo-more{position:absolute;inset:0;background:rgba(16,24,40,.55);color:#fff;font-weight:700;font-size:16px;display:flex;align-items:center;justify-content:center}
.po2-photo-empty{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;height:96px;border:1.5px dashed #d0d5dd;border-radius:10px;color:#475467;font-weight:500}
.po2-photo-empty i{color:var(--primary,#d93025);font-size:18px}
.po2-photo-empty:hover{border-color:var(--primary,#d93025)}
.po2-money{display:flex;flex-direction:column;gap:8px;padding:2px 4px 4px}
.po2-money-main{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
.po2-money-main strong{font-size:22px;letter-spacing:-.01em}
.po2-money-main.is-empty strong{font-size:15px}
.po2-money-main span{color:#667085}
.po2-bar{display:block;height:8px;border-radius:4px;background:#eaecf0;overflow:hidden}
.po2-bar>span{display:block;height:100%;border-radius:4px;background:var(--primary,#d93025)}
.po2-bar.small{height:6px;flex:1;min-width:40px}
.po2-money-facts{display:flex;gap:16px;flex-wrap:wrap}
.po2-money-facts span{display:flex;flex-direction:column}
.po2-money-facts small{color:#667085;font-size:11px}
.po2-money-facts strong{font-size:13.5px}
.po2-lines{margin-top:6px}
.po2-line{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:6px;border-radius:9px;min-width:0}
.po2-line>span:first-child{display:flex;align-items:center;gap:8px;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500}
.po2-line>span:first-child i{color:#98a2b3}
.po2-line-end{display:flex;align-items:center;gap:8px;flex:none;color:#475467}
.po2-line-end small{color:#98a2b3;font-size:11.5px}
.po2-check-lists{display:flex;flex-direction:column;gap:6px;padding:2px 4px 8px}
.po2-check-list{display:flex;align-items:center;gap:8px;font-size:12px}
.po2-check-name{flex:0 1 45%;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500}
.po2-check-count{flex:none;color:#667085;font-variant-numeric:tabular-nums}
.po2-checks{display:flex;flex-direction:column;gap:1px;border-top:1px solid #f2f4f7;padding-top:4px}
.po2-check{display:flex;align-items:center;gap:10px;width:100%;padding:6px;border-radius:9px}
.po2-box{flex:none;width:18px;height:18px;border-radius:5px;border:1.5px solid #d0d5dd;display:inline-flex;align-items:center;justify-content:center;font-size:10px;color:#667085;background:#fff;transition:border-color .15s}
.po2-check:hover .po2-box{border-color:var(--primary,#d93025)}
.po2-check-text{display:flex;flex-direction:column;min-width:0;flex:1}
.po2-check.is-done .po2-box{background:#12b76a;border-color:#12b76a;color:#fff}
.po2-check.is-done .po2-check-text{color:#98a2b3;text-decoration:line-through}
.po2-undo{flex:none;font-size:12px;font-weight:600;color:var(--primary,#d93025)}
.po2-check-text,.po2-check-text small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.po2-check-text small{color:#98a2b3;font-size:11px}
.po2-msg-icon{flex:none;width:30px;height:30px;border-radius:50%;background:#f2f4f7;color:#475467;display:inline-flex;align-items:center;justify-content:center;font-size:12px}
.po2-msg.is-in .po2-msg-icon{background:color-mix(in srgb,var(--primary,#d93025) 10%,#fff);color:var(--primary,#d93025)}
.po2-msg-when{flex:none;font-size:11.5px;color:#98a2b3}
.po2-skel{height:12px;border-radius:6px;margin:8px 4px;background:linear-gradient(90deg,#f2f4f7,#eaecf0,#f2f4f7);background-size:200% 100%;animation:po2-shimmer 1.2s ease-in-out infinite}
.po2-skel.short{width:55%}
@keyframes po2-shimmer{to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){.po2-skel{animation:none}.po2 *{transition:none!important}}
.po2-draft{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;min-height:240px;color:#667085;text-align:center}
.po2-draft i{font-size:28px;color:#98a2b3}
.po2-draft p{max-width:360px;margin:0}
@container po2 (max-width:1080px){.po2-grid{columns:2}}
@container po2 (max-width:760px){
  .po2-standing{grid-template-columns:minmax(0,1fr)}
  .po2-next{border-left:0;border-top:1px solid #eaecf0;padding:10px 0 0}
}
@container po2 (max-width:620px){
  .po2{padding:10px 10px 24px}
  .po2-grid{columns:1}
  .po2-grid>.po2-card{margin-bottom:10px}
  .po2-standing{padding:10px}
  .po2-plan{padding:6px 4px}
  .po2-chips{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;flex-basis:100%;touch-action:pan-x pan-y}
  .po2-chips::-webkit-scrollbar{display:none}
  .po2-chip{flex:none;max-width:80vw}
  .po2-agent-ask{flex-basis:100%;max-width:none}
  .po2-btn{height:34px}
  .po2-event,.po2-list,.po2-msg,.po2-line,.po2-check,.po2-todo{padding:8px 6px}
}
`;

  function injectCss(){
    if (document.getElementById('po2-css')) return;
    const style = document.createElement('style');
    style.id = 'po2-css';
    style.textContent = CSS_TEXT;
    document.head.appendChild(style);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Lifecycle

  function panelHtml(){
    return '<div class="po2" data-project-overview-2><div class="po2-body"></div></div>';
  }

  function adoptContext(context = {}){
    state.context = { ...(state.context || {}), ...context };
    state.host = context.projectWorkspace || context.host?.projectWorkspace || context.host || state.host || null;
    const root = context.panelRoot || context.roots?.main || null;
    if (root) {
      let mine = root.querySelector('[data-project-overview-2]');
      if (!mine) { root.innerHTML = panelHtml(); mine = root.querySelector('[data-project-overview-2]'); }
      if (state.root !== mine) {
        state.root?.removeEventListener('click', onClick);
        state.root = mine;
        state.body = mine.querySelector('.po2-body');
        state.lastHtml = '';
        mine.addEventListener('click', onClick);
      }
    }
  }

  function begin(){
    const pid = currentProjectId(), oid = currentOrgId();
    if (pid === state.projectId && oid === state.orgId && state.lastHtml) return false;
    state.generation += 1;
    state.projectId = pid;
    state.orgId = oid;
    state.data = {};
    state.off = {};
    state.loading = Object.fromEntries(SECTIONS.map((name) => [name, !!pid]));
    state.dirty.clear();
    state.lastHtml = '';
    render();
    if (pid) void load(SECTIONS);
    startWatching();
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
    state.generation += 1;
    Object.assign(state, { root:null, body:null, host:null, context:null, projectId:'', orgId:'', data:{}, off:{}, loading:{}, lastHtml:'', agentOpen:false });
    state.dirty.clear();
    state.busy.clear();
    state.justChecked.forEach((timer) => clearTimeout(timer));
    state.justChecked.clear();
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
    context: () => ({ projectId: state.projectId, active: state.active, agentOpen: state.agentOpen, off: { ...state.off } })
  };

  runtime.registerApp({
    id: 'project.overview_2',
    kind: 'project_modal_app',
    title: T('app_title', 'Overview 2'),
    label: T('app_label', 'Overview 2'),
    icon: 'fa-gauge-high',
    order: 12,
    visible: true,
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    panelHtml,
    mount
  });
})();
