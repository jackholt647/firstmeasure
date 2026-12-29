/* public/libraries/apps/comms/project.js
 * A project's Comms tab (GP-745, docs/architecture/communications-app.md): the Communications inbox (comms/kit.js) filtered
 * to this project, under the tab's one header (Send, settings). Who is notified and what the assistant should know about
 * this project are in the settings window the gear opens.
 *
 * Portal.CommsTab is what other tabs use: composeEmail and openContactDraft start a message here, filled in.
 */
(function(){
  'use strict';

  const rootWindow = window;
  const Portal = rootWindow.Portal = rootWindow.Portal || {};
  const runtime = rootWindow.FirstMateEmbeddableApps;
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const t = (key, english) => globalThis.PlatformLanguage?.text?.('comms', key, english) ?? english;
  const can = (key) => { try { return typeof Portal.can === 'function' ? Portal.can(key) !== false : true; } catch (_) { return true; } };
  const SLOT = 'project.comms.header';

  const state = { context:null, host:null, project:null, panelRoot:null, mounted:false, active:false, inbox:null, slot:null, waiting:[], overview:null, overviewFor:'', types:null, settings:null, ticket:0 };

  const orgId = () => clean(state.context?.orgId || rootWindow.__APP?.userOrgId || rootWindow.__APP?.orgId);
  // The project the tab was mounted for. A new project is a draft with no id until its first save, so the host's live
  // project wins (GP-193).
  const mountedProjectId = () => clean(state.project?.id || state.context?.projectId || state.context?.entityId);
  const liveProject = () => { try { return state.host?.getProject?.() || state.project; } catch (_) { return state.project; } };
  const projectId = () => clean(liveProject()?.id) || mountedProjectId();
  const contacts = () => Array.isArray(state.overview?.contacts) ? state.overview.contacts : [];

  const load = () => Portal.CommunicationsUI.inbox();

  // ---- What the address calls a view: a channel's name is the inbox with only that channel --------------------------------
  const CHANNEL_VIEWS = { email:'email', sms:'sms', chat:'webchat', webchat:'webchat' };
  function routeOf(view, conversation){
    const name = clean(view);
    return { view:name === 'overview' || CHANNEL_VIEWS[name] ? '' : name, channel:CHANNEL_VIEWS[name] || '', conversation:clean(conversation) };
  }
  const viewName = (next) => next.view || ({ webchat:'chat' }[next.channel] || next.channel) || null;
  const readRoute = () => { const route = Portal.navigation?.read?.() || {}; return routeOf(route.commsView, route.commsConversation); };

  // ---- What kind of contact a conversation is with (GP-233): the list's filter ----------------------------------------------
  const TYPE_LIST = 'comms-project';
  const Types = () => rootWindow.FirstMateContactTypes || null;
  function loadTypes(){
    const types = Types(), org = orgId(), project = projectId();
    if (!types || !org) return;
    const mine = state.types = { hidden:types.readHidden(TYPE_LIST), kinds:null, suppliers:null, records:new Map() };
    const get = rootWindow.PlatformAPI?.contacts?.get;
    Promise.all([types.load(org), ...contacts().map((contact) => get && clean(contact.id) ? Promise.resolve(get(org, contact.id)).then((result) => result?.contact || result).catch(() => null) : null)]).then(([kinds, ...records]) => {
      if (state.types !== mine || project !== projectId()) return;
      Object.assign(mine, { kinds, suppliers:types.supplierIndex(kinds?.suppliers || []) });
      records.forEach((record) => { if (record?.id) mine.records.set(clean(record.id), record); });
      state.inbox?.repaint?.();
    }).catch(() => {});
  }
  function typesOf(row){
    const types = Types(), known = state.types, found = new Set(row.audience === 'supplier' ? ['supplier'] : []);
    if (!types || !known) return [...found];
    const facts = types.projectFacts(liveProject() || {}), people = row.people?.length ? row.people : [{ address:row.address, contact_id:row.contact_id }];
    for (const person of people) {
      if (known.suppliers?.of(person.address)) found.add('supplier');
      const key = types.addressKey(person.address);
      const contact = contacts().find((entry) => (clean(person.contact_id) && clean(entry.id) === clean(person.contact_id)) || (key && [entry.email, entry.phone].some((value) => types.addressKey(value) === key)));
      if (contact) types.ofContact(known.records.get(clean(contact.id)) || contact, { projects:[facts], suppliers:known.suppliers }).forEach((type) => found.add(type));
    }
    if (!found.size && row.audience === 'customer') types.ofContact({}, { projects:[facts] }).forEach((type) => found.add(type));
    if (found.size > 1) found.delete('other');
    return found.size ? [...found] : ['other'];
  }
  const typeFilter = {
    // Offered once this project has more than one kind of contact to tell apart, or something is hidden.
    useful:(rows) => !!Types() && !!state.types?.kinds && (state.types.hidden.size > 0 || new Set(rows.flatMap(typesOf)).size > 1),
    on:() => !!state.types?.hidden.size,
    shown:(row) => !state.types?.hidden.size || Types().shown(typesOf(row), state.types.hidden),
    open(button, rows, redraw){
      const types = Types();
      types.open(button, { list:TYPE_LIST, types:types.catalog(state.types.kinds?.tags || []), counts:types.counts(rows, typesOf), hidden:state.types.hidden, title:t('kit_filter_people', 'Show'), onChange:(hidden) => { state.types.hidden = hidden; types.saveHidden(TYPE_LIST, hidden); redraw(); } });
    }
  };

  async function loadOverview(){
    const project = projectId();
    if (!project || !orgId() || !rootWindow.CommsAPI || state.overviewFor === project) return;
    state.overviewFor = project;
    try {
      const result = await rootWindow.CommsAPI.overview(orgId(), project);
      if (project !== projectId()) return;
      state.overview = object(result?.overview || result);
      state.overview.inbox = clean(result?.org_inbox_address || state.overview.org_inbox_address);
      loadTypes();
    } catch (_) { state.overviewFor = ''; }
  }

  // ---- The settings of this project's communications ---------------------------------------------------------------------------
  // The settings routes' own permission (public/v1/comms/api.ts); not known yet counts as yes.
  const maySet = () => { try { return Portal.util?.mayUse?.('manage_projects|manage_company_settings') !== false; } catch (_) { return true; } };
  /** One page of Communications' settings, for this project (comms/settings-messages.js, 'project'). */
  async function openSettings(){
    const org = orgId(), project = projectId();
    if (state.settings || !rootWindow.AppChrome?.settingsModal || !project) return;
    const opening = state.settings = {};
    const gone = () => { if (state.settings === opening) state.settings = null; };
    try {
      const settings = await Portal.CommunicationsUI.settings();
      if (project !== projectId() || !state.mounted) { gone(); return; }
      opening.modal = settings.open('', { only:'project', projectId:project, orgId:org, title:t('m_c4955421e825c8', 'Project communication settings'), onClose:gone });
    } catch (error) { gone(); (Portal.ui?.showToast || rootWindow.PlatformUI?.showToast)?.(t('m_c4955421e825c8', 'Project communication settings'), error?.message, false); }
  }

  // ---- The tab ---------------------------------------------------------------------------------------------------------------------
  function panelHtml(){
    // Until its styles are here the tab is one spinner in the shell's own look, then it fades in.
    return `<div class="ck-app" data-comms-root><div class="ck-app-wait" data-comms-wait role="status" style="display:grid;place-items:center;height:100%"><i class="fas fa-circle-notch fa-spin" aria-hidden="true" style="font-size:22px;color:var(--fm-text-4,#98a2b3)"></i></div><div class="ck-app-top" hidden><div><header class="ck-app-head"><i class="fa-solid fa-inbox" aria-hidden="true"></i><h2>${esc(t('m_da0c54815d9259', 'Comms'))}</h2><app-slot data-comms-tools></app-slot></header></div></div><div class="ck-app-body" data-comms-body hidden></div></div>`;
  }
  function mountSlot(){
    const slots = rootWindow.AppSlots, place = state.panelRoot?.querySelector('[data-comms-tools]');
    if (!slots || !place || state.slot) return;
    if (!slots.has?.(SLOT)) { slots.ready?.then?.(() => { if (state.mounted && slots.has?.(SLOT)) mountSlot(); }); return; }
    if (!mountSlot.registered) { mountSlot.registered = true; slots.handler('comms.settings', { state:() => ({ hidden:!maySet() }), run:() => openSettings() }); }
    state.slot = slots.mount(place, SLOT, { context:{ project:{ id:projectId() }, comms:{ mount:state.inbox?.id || '' } } });
  }
  async function start(){
    const ticket = ++state.ticket, body = state.panelRoot?.querySelector('[data-comms-body]');
    if (!body) return;
    // The look first: the header is drawn with the kit's styles, not before them.
    const shown = () => { const frame = state.panelRoot?.querySelector('[data-comms-root]'); frame?.querySelector('[data-comms-wait]')?.remove(); frame?.querySelectorAll(':scope>[hidden]').forEach((part) => { part.hidden = false; }); };
    let kit;
    try { kit = await load(); shown(); } catch (_) {
      if (ticket !== state.ticket || !state.mounted) return;
      shown();
      body.innerHTML = `<div class="ck-app-wait" role="alert"><button type="button">${esc(t('kit_try_again', 'Try again'))}</button></div>`;
      body.querySelector('button').onclick = () => { body.replaceChildren(); void start(); };
      return;
    }
    if (ticket !== state.ticket || !state.mounted || state.inbox) return;
    body.replaceChildren();
    kit.registerHandlers();
    state.inbox = kit.mount(body, {
      surface:'project', projectId, contacts, types:typeFilter, ...readRoute(),
      ensureProject:() => state.host?.ensureProject?.(),
      onReading:(reading) => state.panelRoot?.querySelector('[data-comms-root]')?.classList.toggle('is-reading', reading),
      onRoute:(next, { push }) => Portal.navigation?.[push ? 'push' : 'replace']?.({ commsView:viewName(next), commsConversation:next.conversation.startsWith('pending:') ? null : next.conversation || null })
    });
    state.inbox.setActive(state.active);
    mountSlot();
    void loadOverview();
    state.waiting.splice(0).forEach((run) => run(state.inbox));
  }
  /** Runs with the inbox, once it is there. */
  const withInbox = (run) => { if (state.inbox) run(state.inbox); else state.waiting.push(run); };

  const wide = (on) => document.getElementById('rOverlay')?.classList.toggle('communications-wide', on);
  const projectFromContext = (context) => context.project || context.projectModel?.project || null;
  function mount(context = {}){
    const next = clean(projectFromContext(context)?.id || context.projectId || context.entityId), before = mountedProjectId();
    if (before && next && before !== next) reset();
    state.context = context;
    state.host = context.host || context.projectWorkspace || state.host;
    state.project = projectFromContext(context);
    const root = context.panelRoot || context.roots?.main || context.root || state.panelRoot;
    if (root !== state.panelRoot) reset();
    state.panelRoot = root;
    state.active = context.active !== false;
    state.mounted = !!root;
    wide(state.active);
    if (root && !root.querySelector('[data-comms-root]')) root.innerHTML = panelHtml();
    if (state.inbox) { state.inbox.setActive(state.active); state.inbox.route(readRoute()); } else void start();
    return api;
  }
  function setActive(active){
    state.active = !!active;
    wide(state.active);
    state.inbox?.setActive(state.active);
    if (state.active) void loadOverview();
  }
  function reset(){
    state.ticket += 1;
    state.settings?.modal?.close(); state.settings = null;
    state.inbox?.destroy(); state.inbox = null;
    state.slot?.destroy?.(); state.slot = null;
    Object.assign(state, { overview:null, overviewFor:'', types:null, waiting:[] });
  }
  function destroy(){ wide(false); reset(); state.mounted = false; state.panelRoot?.querySelector('[data-comms-root]')?.remove(); state.panelRoot = null; }

  /** Another tab, or a contact, starts an email or a text here. */
  function openContactDraft(channel, recipient){
    if (!['email', 'sms'].includes(channel) || !can('apps.comms')) throw new Error('This communication channel is not available.');
    // A channel that is not set up yet starts its setup, as Send does.
    withInbox((inbox) => inbox.compose({ channel, to:[clean(recipient)] }));
  }
  /** GP-243: a new email, filled in (the Customer portal tab's Email). `body` is Markdown; `button` ({ label, url }) is
   *  added below it. Without email set up its setup starts, and the draft opens once that turned email on. */
  function composeEmail({ to = '', subject = '', body = '', button = null } = {}){
    const url = clean(button?.url).replace(/\(/g, '%28').replace(/\)/g, '%29');
    const link = url ? `[${clean(button.label || url).replace(/([\[\]\\])/g, '\\$1')}](${url})` : '';
    withInbox((inbox) => inbox.compose({ channel:'email', to:clean(to) ? [clean(to)] : [], subject:clean(subject), text:[String(body || '').trim(), link].filter(Boolean).join('\n\n'), buttons:url ? [url] : [] }));
    return can('comms.email');
  }

  const api = {
    openContactDraft, composeEmail, mount, setActive, reset, destroy,
    activate:() => setActive(true), deactivate:() => setActive(false), render:() => state.inbox?.refresh(), unmount:destroy,
    context:() => ({ mounted:state.mounted, active:state.active, ...object(state.inbox?.context()), channels:{ email:can('comms.email'), sms:can('comms.sms') } }),
    // The dev console (dev-console/sections/comms.js) simulates the customer replying on this project.
    async simulateInbound({ channel, text }){
      if (!state.mounted || !['email', 'sms'].includes(channel) || !clean(text)) throw new Error('Open a project\'s Comms tab first.');
      await rootWindow.CommsAPI.simulateInbound(orgId(), projectId(), { channel, text:clean(text), ...(channel === 'email' ? { subject:'Message from your customer' } : {}) });
      state.inbox?.refresh();
    }
  };
  Portal.modules = Portal.modules || {};
  Portal.modules.commsTab = api;
  Portal.CommsTab = api;

  // Back and Forward, a link and a notification: the view and the conversation the address names.
  Portal.navigation?.registerHandler?.('project-comms-route', { priority:600, apply:(route) => { if (route.project && route.projectTab === 'comms' && state.mounted) state.inbox?.route(routeOf(route.commsView, route.commsConversation)); } });
  rootWindow.addEventListener('fm:open-project-comms', (event) => {
    const detail = object(event.detail);
    if (state.mounted && (!clean(detail.project_id) || clean(detail.project_id) === projectId())) withInbox((inbox) => inbox.route({ ...routeOf(detail.comms_view, detail.conversation_id), view:'', channel:'' }));
  });

  runtime?.registerApp?.({
    id:'project.comms', kind:'project_modal_app', title:t('m_da0c54815d9259', 'Comms'), label:t('m_da0c54815d9259', 'Comms'), icon:'fa-inbox', order:45, visible:true,
    surfaces:['project_modal'], regions:['main'], requiresContext:['project'], dependencies:[], panelHtml, mount
  });
})();
