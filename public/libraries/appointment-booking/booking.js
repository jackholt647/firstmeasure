/* libraries/appointment-booking/booking.js
 * The New appointment pop-up (FirstMateBooking.open): the flow `appointment_new` (config library
 * `flow_template/appointment_new`, GP-325, docs/architecture/flows.md "The New appointment pop-up"), played by the flow
 * library. Its steps and their order are data; each piece is a block (booking-blocks.js: the type, the project, a new
 * project, the time, what was booked); everything around them is the style `booking_dialog`
 * (libraries/flows/styles/booking-dialog.js): the dialog, the progress, Previous / Next / Create event / Done.
 * Phones get the steps one at a time (type → project or address → time); wider screens see the steps the flow puts on
 * the page in one form (the style's `layout`: auto, steps or page).
 *
 * This file is the flow's host, as a guided setup is for its flow: it keeps where the booking is and moves between
 * steps; the blocks share one booking and book it through the appointments writer (PlatformAPI.appointments.book).
 * All writes use authenticated APIs. Every caller opens it the same way:
 *
 *   FirstMateBooking.open({ orgId, projectId, lockProject, date, steps, typeIds, onBooked })
 *
 * `typeIds` (appointment type ids, the ids in the catalog's presets) limits the booking to those types: only they are
 * offered, with no Custom or New type (canvassing passes the branch's `appointment_type_ids`, GP-658). With exactly one,
 * it is chosen already: a phone starts at the next step (the type step is passed over, Back never returns to it) and a
 * page shows the type locked. Ids the catalog no longer has are dropped; when none is left every type is offered.
 * `onBooked({ event_id, project_id, event })` runs once the appointment is saved. `prefill: { type, project, date, time,
 * duration_minutes, duration_days }` fills the booking in ahead (the assistant's play-a-flow: a type id, a project id,
 * YYYY-MM-DD, HH:MM or an instant); the person still chooses Create event. `onProgress({ answers, done, summary })` follows
 * what is chosen (type, project, where, start_at, and event_id once booked). `open` resolves with the dialog once
 * it is drawn (its `close` event is when the person is done), or with nothing when one is already open.
 */
(function(){
  if (window.FirstMateBooking) return;
  const clean = value => String(value ?? '').trim();
  const source = document.currentScript?.src || new URL('/libraries/appointment-booking/booking.js', location.href).href;
  const version = () => new URL(source).searchParams.get('v') || '20261005-appointment-picker-v1';
  const FLOW_ID = 'appointment_new';
  let loading, active, flowCache = null;

  async function ensureLibraries(){
    if (window.FirstMateAvailability && window.FirstMateProjectSelector && window.FirstMateAppointmentConfiguration && window.FirstMateAppointmentWidgets && window.FirstMateFlows?.host) return;
    // The steps mount the appointment.type and appointment.slots widgets' inline mounts (widgets.js) and the project
    // picker's selector (project-selector.js, the project.picker widget's).
    await (loading ||= Promise.all([!window.FirstMateAppointmentConfiguration ? 'configuration.js' : '', !window.FirstMateAvailability ? 'availability.js' : '', !window.FirstMateAppointmentWidgets ? 'widgets.js' : '', !window.FirstMateProjectSelector ? '../project-selector/project-selector.js' : '', !window.FirstMateFlows?.host ? '../flows/flow-player.js' : ''].filter(Boolean).map(path => new Promise((resolve, reject) => {
      const script = document.createElement('script'); const url = new URL(path, source); url.searchParams.set('v', version()); script.src = url.href;
      script.onload = resolve;
      script.onerror = () => { loading = null; script.remove(); reject(new Error('Could not load the appointment calendar.')); };
      document.head.append(script);
    }))));
  }
  /** The style's own file at this script's version (it registers over a copy the flow player loaded earlier), once a page. */
  let styleLoading = null;
  function ensureStyle(){
    return styleLoading ||= new Promise(resolve => {
      const script = document.createElement('script'); const url = new URL('../flows/styles/booking-dialog.js', source); url.searchParams.set('v', version()); script.src = url.href;
      script.onload = resolve; script.onerror = () => { styleLoading = null; resolve(); };
      document.head.append(script);
    });
  }
  /** The flow's own blocks (booking-blocks.js) load at this script's version, so a release reaches pages already open. */
  const BLOCKS_PATH = new URL('booking-blocks.js', source).pathname;
  function versioned(flow){
    const steps = (flow.steps || []).map(step => ({ ...step, blocks: (step.blocks || []).map(block => block?.kind === 'module' && String(block.src || '').split('?')[0] === BLOCKS_PATH ? { ...block, src: `${BLOCKS_PATH}?v=${encodeURIComponent(version())}` } : block) }));
    return { ...flow, steps };
  }
  /** The booking flow as it plays for the organization (its own copy, else the library's), read once a minute. */
  async function readFlow(api, orgId){
    if (flowCache && flowCache.orgId === orgId && Date.now() - flowCache.at < 60_000) return flowCache.definition;
    if (!api?.request) throw new Error('Appointment booking is unavailable in this session.');
    const base = new URL((clean(api.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows'), location.href).href.replace(/\/$/, '');
    const answer = await api.request(`${base}/organizations/${encodeURIComponent(orgId)}/flows/${FLOW_ID}`);
    const definition = answer?.flow?.definition;
    if (!definition || !Array.isArray(definition.steps)) throw new Error('Appointment booking could not be loaded.');
    flowCache = { orgId, at: Date.now(), definition };
    return definition;
  }
  window.addEventListener('fm:flows:changed', () => { flowCache = null; });

  async function open(options = {}){
    if (active?.isConnected) { active.focus(); return; }
    await ensureLibraries();
    if (active?.isConnected) return;
    const api = window.PlatformAPI;
    // `prefill` (the assistant playing this flow): its project and day open the booking there; the blocks apply the rest.
    const prefill = options.prefill && typeof options.prefill === 'object' ? options.prefill : null;
    if (prefill) options = { ...options, ...(!options.projectId && clean(prefill.project) ? { projectId: clean(prefill.project) } : {}), ...(!options.date && /^\d{4}-\d{2}-\d{2}$/.test(clean(prefill.date)) ? { date: clean(prefill.date) } : {}) };
    const orgId = clean(options.orgId || window.Portal?.cfg?.userOrgId || window.__APP?.userOrgId);
    if (!orgId || !api?.appointments?.book) throw new Error('Appointment booking is unavailable in this session.');
    const asked = [...new Set((Array.isArray(options.typeIds) ? options.typeIds : []).map(clean).filter(Boolean))];
    const [flow, , catalog] = await Promise.all([readFlow(api, orgId), ensureStyle(), asked.length ? api.appointments.catalog(orgId).catch(() => null) : null]);
    if (active?.isConnected) return;
    // The types this booking offers: the asked ones the catalog still has (none left: every type, never an empty step).
    const presets = Array.isArray(catalog?.catalog?.presets) ? catalog.catalog.presets : [];
    const typeIds = asked.filter(id => presets.some(preset => preset?.id === id));
    window.FirstMateAppointmentConfiguration.ensureStyle();
    const layoutAsked = clean(flow.style?.id === 'booking_dialog' ? flow.style.params?.layout : '') || 'auto';
    const stepped = layoutAsked === 'steps' || (layoutAsked !== 'page' && (options.steps ?? !!window.matchMedia?.('(max-width:720px)').matches));
    return play(versioned(flow), { api, orgId, options, layout: stepped ? 'steps' : 'page', typeIds, catalog: typeIds.length ? catalog : null });
  }

  /** Plays the booking flow: the style's frame, every step's blocks mounted once, then one step at a time (or the page). */
  async function play(flow, { api, orgId, options, layout, typeIds = [], catalog = null }){
    const F = window.FirstMateFlows;
    const previousFocus = document.activeElement;
    const P = step => step?.presentation && typeof step.presentation === 'object' ? step.presentation : {};
    const lockedProject = !!(options.lockProject && options.projectId);
    const page = layout === 'page';
    // A step the flow leaves out of this booking: the project step when the caller fixed the project. A page keeps it
    // (the project shows in the settings row, fixed).
    const skipped = step => !(page && P(step).page === true) && (Array.isArray(P(step).skip_when) ? P(step).skip_when : []).some(rule => rule === 'project_locked' && lockedProject);
    const steps = flow.steps.filter(step => !skipped(step));
    const byId = id => steps.find(step => step.id === id) || null;
    // A step passed over: the type step when the caller left one type (`typeIds`), chosen already. It is still mounted
    // (it holds the type's configuration and the Advanced sheet) but never shown, and no path leads back to it.
    const fixedType = !page && typeIds.length === 1;
    const passed = step => fixedType && Array.isArray(step?.blocks) && step.blocks.length > 0 && step.blocks.every(block => block.kind === 'module' && block.options?.part === 'type');
    // The path: from the start along each step's `next` (a step the flow leaves out passes on to where it would go).
    const path = [];
    for (let id = flow.start, guard = 0; id && guard < 40; guard += 1) {
      const step = flow.steps.find(entry => entry.id === id);
      if (!step || path.includes(id)) break;
      if (!skipped(step) && !passed(step)) path.push(id);
      id = typeof step.next === 'string' ? step.next : null;
    }
    const shownSteps = page ? steps.filter(step => P(step).page === true) : steps;
    const played = await F.host({ flow, style: 'booking_dialog', surface: 'modal', params: { ...(flow.style?.params || {}), layout },
      frame: { outline: path.filter(id => P(byId(id)).progress), handlers: { next: () => goNext(), back: () => goPrev(), jump: id => go(id), close: () => close(), action: id => press(id) } } });
    const frame = played.frame, dialog = frame.dialog;
    active = dialog;
    const mounted = new Map();   // step id → { el, blocks: [{ block, handle }] }
    let current = page ? '' : path[0], closing = false, advancing = false;
    const visited = new Set([current]);
    const session = () => hub.session;
    let markReady = () => {};
    const ready = new Promise(resolve => { markReady = resolve; });
    const hub = {
      api, orgId, options, layout, dialog, frame, ready: () => markReady(),
      typeIds, catalog, fixedType,
      parts: shownSteps.flatMap(step => (step.blocks || []).filter(block => block.kind === 'module' && block.options?.part).map(block => block.options.part)),
      current: () => current,
      sync: () => sync(),
      go: (id, opts) => go(id, opts),
      advance: () => goNext(),
      close: () => close(),
      /** Closes the dialog, plays the setup, and opens the dialog again for the booking once it is over (book again with whoever it added). */
      async runSetup(setup){
        // Gone before the setup opens (its close takes its history entries off), so it can open again after.
        await new Promise(resolve => { dialog.addEventListener('close', resolve, { once: true }); dialog.close(); });
        await Promise.resolve(setup()).catch(() => null);
        open(options).catch(() => {});
      }
    };

    const L = (key, fallback) => F.util.L(key, fallback);
    function mountStep(step){
      const el = document.createElement('div');
      el.className = 'fm-booking-blocks';
      el.style.display = 'contents';
      const blocks = [];
      for (const block of step.blocks || []) {
        const renderer = played.renderer(block.kind);
        const box = document.createElement('div');
        box.className = 'fm-booking-block'; box.dataset.kind = block.kind;
        el.append(box);
        if (!renderer) continue;
        const ctx = { block, step, value: undefined, answers: {}, options: block.options || {}, orgId, L, H: (key, fallback) => F.util.esc(L(key, fallback)), esc: F.util.esc,
          where: 'booking', surface: 'modal', audience: 'staff', preview: false, place: null, services: { booking: hub },
          change: () => sync(), navChanged: () => sync(), advance: () => goNext(), live: () => ({}), mount: () => null, busy: () => !!session()?.busy };
        let handle = null;
        try { handle = renderer.mount(box, ctx) || null; } catch (failure) { console.warn('[booking] a block failed to draw', block.kind, failure); }
        blocks.push({ block, handle });
      }
      mounted.set(step.id, { el, blocks });
      frame.add(el, { step });
      return el;
    }
    const handles = id => (mounted.get(id)?.blocks || []).map(entry => entry.handle).filter(Boolean);
    const first = (id, method) => handles(id).find(handle => typeof handle[method] === 'function') || null;
    const valid = id => handles(id).every(handle => handle.valid?.() !== false);
    // The steps every primary goes through on a page: the last one on it holds the submit.
    const primaryStep = () => page ? shownSteps[shownSteps.length - 1]?.id : current;
    const rank = id => { const step = byId(id); if (P(step).done) return path.length; const of = clean(P(step).progress_of); return of ? path.indexOf(of) + .5 : path.indexOf(id); };

    function sync(){
      if (!dialog.isConnected || closing) return;
      for (const id of mounted.keys()) for (const handle of handles(id)) handle.refresh?.();
      const id = primaryStep(), step = byId(id), own = first(id, 'nav')?.nav?.() || {};
      const busy = !!session()?.busy, done = !!own.finish;
      const primary = own.finish ? { kind: 'finish' } : own.submit ? { kind: 'submit', label: own.submit, disabled: !valid(id) } : { kind: 'next', disabled: !valid(id) };
      const progressId = clean(P(step).progress_of) || id;
      const index = path.indexOf(progressId);
      const enabled = {};
      path.forEach((stepId, at) => { enabled[stepId] = visited.has(stepId) && path.slice(0, at).every(valid); });
      frame.nav({
        prev: { visible: !page && (index > 0 || !!P(step).progress_of) },
        actions: page ? [] : own.actions || [],
        primary, busy, done,
        progress: { current: progressId, enabled },
        behind: done ? 0 : P(step).progress_of ? path.indexOf(P(step).progress_of) + 1 : Math.max(0, index)
      });
    }
    function go(name, { focus = true } = {}){
      if (page || closing || !byId(name) || passed(byId(name)) || name === current || session()?.busy) return;
      // Never past a step that is not answered yet (Time waits for a project, an address or No project).
      const at = path.indexOf(name);
      if (at > 0) { const open = path.slice(0, at).find(id => !valid(id)); if (open && open !== current) name = open; else if (open) return; }
      if (name === current) return;
      const forward = rank(name) > rank(current);
      current = name; visited.add(name);
      frame.status('');
      const entry = mounted.get(name);
      frame.show(entry.el, { step: byId(name), direction: forward ? 'forward' : 'back', focus: false });
      for (const handle of handles(name)) handle.enter?.();
      sync();
      if (!focus) return;
      if (first(name, 'focus')?.focus?.() === true) return;
      if (P(byId(name)).done) { dialog.querySelector('[data-finish]')?.focus({ preventScroll: true }); return; }
      dialog.querySelector(`[data-step="${CSS.escape(name)}"] h3`)?.focus({ preventScroll: true });
    }
    async function goNext(){
      if (closing || advancing || session()?.busy) return;
      const id = primaryStep();
      if (!valid(id)) return;
      const commit = first(id, 'commit');
      let to = true;
      if (commit) { advancing = true; try { to = await commit.commit(); } finally { advancing = false; } }
      if (to === false || !dialog.isConnected) return;
      if (typeof to === 'string') { go(to); return; }
      if (page) { sync(); return; }
      const following = path[path.indexOf(current) + 1];
      if (following) go(following);
    }
    function goPrev(){
      if (page || session()?.busy) return;
      const back = clean(first(current, 'nav')?.nav?.()?.back);
      if (back && byId(back)) { go(back); return; }
      const preceding = path[path.indexOf(current) - 1];
      if (preceding) go(preceding);
    }
    function press(id){ first(primaryStep(), 'action')?.action?.(id); }
    function close(){ if (!session()?.busy) dialog.close(); }

    dialog.addEventListener('close', () => {
      closing = true;
      for (const id of mounted.keys()) for (const handle of handles(id)) { try { handle.destroy?.(); } catch (_) {} }
      session()?.destroy();
      frame.destroy();
      dialog.remove();
      if (active === dialog) active = null;
      previousFocus?.focus?.();
    }, { once: true });

    for (const step of shownSteps) mountStep(step);
    if (page) for (const step of shownSteps) frame.show(mounted.get(step.id).el, { step });
    else {
      frame.show(mounted.get(current).el, { step: byId(current), direction: 'jump', focus: true });
      for (const handle of handles(current)) handle.enter?.();
    }
    sync();
    // Open once the booking's settings are drawn (the blocks load, then the type's configuration), as it always was.
    await Promise.race([ready, new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }))]);
    return dialog;
  }
  window.FirstMateBooking = { open };
})();
