/* public/libraries/guided-experiences/guided-setup.js
 * The setup players for guided experiences (docs/architecture/guided-experiences.md), played by the flow player
 * (docs/architecture/flows.md, "Setups are flows"):
 *
 * - `modal`: the steps in a sheet in front of a dimmed page, the `setup_sheet` style.
 * - `agentic`: the same sheet with the agent beside it, the `setup_agentic` style. The widget for each step is on the
 *   left and rises into place as the steps change; the conversation is on the right. The agent's lines for the known
 *   steps are programmatic (the definition's `say`), written into the person's own project conversation. If the person
 *   types, the real assistant answers in that conversation knowing the step and the choices so far, then the scripted
 *   steps carry on. When it finishes, the sheet closes and the conversation flies to the right to become the project's
 *   agent tray, which holds the same conversation.
 *
 * What plays is a flow: the experience's steps are decoded with `guided_steps@1` (`decode` below, the same as the
 * server's v1/flows/decode/guided-steps-v1.ts), each step one `module` block (libraries/flows/blocks/module.js, the
 * setup-step module contract) and, for a setup step, its save. The style (libraries/flows/styles/setup-sheet.js) draws
 * the sheet, its footer and its transitions; the flow player mounts each step's blocks. This file is the run: guided
 * experiences keep deciding whether, when and to whom a setup plays and keep its progress and events, so the run moves
 * through the steps as before. Steps can branch (a step's `next`, decided on the server); Back returns along the way
 * taken. There is no step count: setup steps the experience requires (docs/architecture/setup-steps.md) are injected by
 * the server while unanswered and saved by their own action on Continue.
 * The finish offers "Start generating materials" and "View the price book" (the price book renderer, in the sheet).
 *
 * Step widgets registered by id (`registerWidget`) are drawn by a `module` block's `legacy_widget`: they are given the
 * step's options (data from the server) and the selections so far, and report a selection patch, whether it is
 * complete, and a plain summary of it.
 */
(function(root){
  'use strict';
  const document = root.document;
  const scriptUrl = document.currentScript?.src || new URL('/libraries/guided-experiences/guided-setup.js',location.href).href;
  const G = () => root.FirstMateGuides;
  const clean = (value) => String(value ?? '').trim();
  const array = (value) => Array.isArray(value) ? value : [];
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (copy, fallback) => G()?.L ? G().L(copy, fallback) : (copy?.text ?? fallback);
  /** Visible copy: escaped, and editable in place for a development editor (guided-experiences.js `copyHtml`). */
  const H = (copy, fallback) => G()?.copyHtml ? G().copyHtml(copy, fallback) : esc(L(copy, fallback));
  const reduced = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const money = (value) => { try { return new Intl.NumberFormat(undefined, { style:'currency', currency:'USD' }).format(Number(value) || 0); } catch (_) { return '$' + (Number(value) || 0).toFixed(2); } };
  const widgets = new Map();

  // ── The flow player ────────────────────────────────────────────────────
  // The portal loads it before this file; a page that did not gets it beside this one, when a setup first plays.
  let flowsLoading = null;
  function flows(){
    if (root.FirstMateFlows?.host) return Promise.resolve(root.FirstMateFlows);
    if (!flowsLoading) flowsLoading = new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = new URL('../flows/flow-player.js', scriptUrl).href; tag.async = true;
      tag.onload = () => root.FirstMateFlows?.host ? resolve(root.FirstMateFlows) : reject(new Error('The flow player did not load.'));
      tag.onerror = () => { flowsLoading = null; reject(new Error('The flow player did not load.')); };
      document.head.appendChild(tag);
    });
    return flowsLoading;
  }

  /**
   * Decoder `guided_steps@1`, the browser's copy of v1/flows/decode/guided-steps-v1.ts (tests compare the two): a
   * resolved modal or agentic experience as a schema-2 flow. Pure; it never changes the experience it reads.
   */
  const words = (value) => typeof value === 'string' ? value.trim() : clean(object(value).text);
  const copyOf = (value) => { const entry = object(value); return entry.key || entry.text !== undefined ? { ...(entry.key ? { key: clean(entry.key) } : {}), text: String(entry.text ?? '') } : { text: words(value) }; };
  function decodeNext(next, following, ids){
    const known = (to) => to === '$finish' || ids.has(clean(to));
    if (next === undefined || next === null || next === '') return following;
    if (typeof next === 'string') return next === '$finish' ? { branches: [], otherwise: '$finish' } : known(next) ? next : following;
    const value = object(next);
    const branches = array(value.branches).map(object).filter((branch) => known(branch.to)).map((branch) => ({ when: branch.when, to: clean(branch.to) }));
    return { branches, otherwise: known(value.otherwise) ? clean(value.otherwise) : following };
  }
  function decode(resolved){
    const experience = object(resolved), steps = array(experience.steps).map(object), completion = object(experience.completion);
    const ids = new Set(steps.map((step) => clean(step.id)));
    return {
      schema_version: 2,
      name: words(experience.title).slice(0, 120) || clean(experience.id),
      description: words(experience.description).slice(0, 1000),
      icon: 'fa-wand-magic-sparkles', kind: 'workflow', audience: 'staff',
      style: { id: experience.kind === 'agentic' ? 'setup_agentic' : 'setup_sheet', params: {} },
      start: clean(steps[0]?.id),
      steps: steps.map((step, index) => {
        const setup = object(step.setup_step), widget = clean(step.widget), stepId = clean(step.id), writes = object(setup.writes);
        const module = {
          id: 'module', kind: 'module',
          ...(widget === 'module' ? { src: clean(step.module) } : { legacy_widget: widget }),
          ...(setup.id ? { key: clean(setup.id) } : {}),
          selects: array(step.selects).map(clean).filter(Boolean),
          options: object(step.options),
          required: step.required !== false,
          ...(step.skip_label ? { skip_label: copyOf(step.skip_label) } : {}),
          ...(step.each && typeof step.each === 'object' ? { each: object(step.each) } : {}),
          ...(setup.id ? { setup_step: { id: clean(setup.id), ...(Number.isInteger(setup.version) ? { version: setup.version } : {}), injected_for: clean(setup.injected_for),
            ...(setup.skip_answer && typeof setup.skip_answer === 'object' ? { skip_answer: object(setup.skip_answer) } : {}), ...(setup.answered ? { answered: true } : {}) } } : {})
        };
        const blocks = [module];
        if (setup.id && clean(writes.action)) blocks.push({ id: 'save', kind: 'action', via: 'action', action: clean(writes.action), target: 'organization', input: {}, input_from: clean(setup.id) });
        const say = array(step.say).map(words).filter(Boolean).slice(0, 6).map((line) => line.slice(0, 1000));
        return {
          id: stepId, title: words(step.title).slice(0, 200) || stepId,
          ...(words(step.subtitle) ? { subtitle: words(step.subtitle).slice(0, 400) } : {}),
          audience: ['staff'],
          ...(step.when !== undefined && step.when !== null ? { when: step.when } : {}),
          blocks,
          ...(say.length ? { agent: { say } } : {}),
          next: decodeNext(step.next, clean(steps[index + 1]?.id) || null, ids)
        };
      }),
      outcomes: [],
      entry: {},
      metadata: {
        decoded_from: { key: 'guided_steps', version: 1, decoder: 1 },
        experience: clean(experience.id),
        completion: { ...(object(completion.action).id ? { action: clean(object(completion.action).id) } : {}), screen: clean(completion.screen) || 'pricebook' }
      }
    };
  }

  // ── The player ─────────────────────────────────────────────────────────
  function player(kind){
    return (ctx) => new Promise((resolve) => {
      const { experience } = ctx;
      // Nothing left to ask (a setup that only requires setup steps, all answered): nothing is drawn.
      if (!array(experience.steps).length) return resolve({ status: 'satisfied' });
      flows().then((F) => run(F, kind, ctx, resolve)).catch((error) => {
        console.warn('The setup could not open.', error);
        resolve({ status: 'ended' });
      });
    });
  }

  async function run(F, kind, ctx, resolve){
    const { experience, track } = ctx;
    const here = ctx.where();
    const steps = array(experience.steps);
    const orgId = clean(root.__APP?.userOrgId);
    // The agent is the platform assistant itself, in the person's own project conversation (the one the tray shows).
    // A modal setup can call it in when a step needs it (a pay sheet to read, GP-28): `canAgent` says it can be.
    const canAgent = !!here.projectId && !!orgId && !!root.AssistantAPI && typeof root.PlatformAssistant?.mountProject === 'function';
    let agentic = kind === 'agentic' && canAgent;
    // What plays: the experience's steps as a flow. A run plays the definition it decoded when it started; a live edit
    // that changes the setup's definition decodes it again (reloadDefinition).
    let flow = decode(experience);
    // A setup opened from another one for a known answer (Operations' Proposals card opens the document setup for a
    // proposal, FM-607) starts with that answer and at the step after the question it answers; Back stops there.
    const selections = { ...object(experience.progress?.data), ...object(ctx.options?.selections) };
    const summaries = {};
    // A setup step this experience requires (docs/architecture/setup-steps.md) is answered on its own, through its
    // published action: its answer is kept here per step and never mixed into the experience's selections.
    const answers = {};
    let index = Math.max(0, steps.findIndex((step) => step.id === experience.progress?.step_id));
    if (index >= steps.length) index = 0;
    let mounted = null, busy = false, saving = false, closed = false, assistant = null, doneWaiter = null;
    // A setup played from one of this one's steps that goes on without showing this one again (runGuide `onward`), and
    // whether this one, played from another's step, left by its Back (GP-173).
    let afterGuide = null, leftBack = false;
    // The way through: the steps visited (Back returns along them) and each branch the server decided.
    const visited = [], decided = {};
    const indexOf = (id) => steps.findIndex((entry) => entry.id === id);
    const flowStep = (at) => flow.steps.find((entry) => entry.id === steps[at]?.id) || null;
    /** The step after `at` as far as is known here: a decided branch, a fixed next, the first branch, else the next in order. */
    function after(at){
      // A copy of a repeated step goes on to its next copy; the last goes where the step goes.
      if (steps[at]?.__repeat && steps[at + 1]?.id === steps[at].id) return at + 1;
      const step = steps[at], n = flowStep(at)?.next;
      if (step && decided[step.id] !== undefined) return decided[step.id];
      const target = typeof n === 'string' ? n : n && typeof n === 'object' ? (array(n.branches)[0]?.to || n.otherwise) : '';
      // `$finish` (GP-275): the setup finishes after this step.
      if (target === '$finish') return steps.length;
      const found = target ? indexOf(target) : -1;
      // The next step in order (decoded explicitly) is simply the next one.
      if (found === at + 1) return at + 1;
      return found > at ? entryOf(found) : at + 1;
    }
    /**
     * Where to land when going to step `to`: the first of the unanswered setup steps the server put just before it
     * (they are asked first), else the step itself. A branch or a fixed next that jumps to a step goes through them.
     */
    function entryOf(to){
      const target = steps[to]?.id;
      let at = to;
      while (at > 0 && target && steps[at - 1]?.setup_step?.injected_for === target && !answered.has(steps[at - 1].id)) at -= 1;
      return at;
    }
    /** Whether the server decides where this step goes (its branches); a fixed target needs no answer from it. */
    const branches = (at) => { const n = flowStep(at)?.next; return !!n && typeof n === 'object' && array(n.branches).length > 0; };
    /**
     * A step with a condition (`when`, the one condition contract over `{ selections }`) is decided on the server, as a
     * branch is (guided-experiences/service.ts `nextStep`): moving to one waits for the server's answer.
     */
    const conditional = (at) => { const when = flowStep(at)?.when; return when !== undefined && when !== null; };
    /**
     * Repeated steps (`each` on the step's module block, `{ read: 'provider.export', args?, path?, row_key }`): entered
     * from outside, the step is played once per row of a published read, as the person; each copy hands its code
     * `ctx.item` (`{ key, row, at, count }`) and its events say which (`properties.item`). No rows: the step is passed.
     */
    const eachOf = (at) => flowStep(at)?.blocks?.find((block) => block.kind === 'module' && block.each)?.each || null;
    const itemOf = (at) => { const copy = steps[at]?.__repeat; return copy ? { key: copy.key, row: copy.row, at: copy.at, count: copy.count } : null; };
    const itemProps = (at, more = {}) => { const item = itemOf(at); return item || Object.keys(more).length ? { properties: { ...more, ...(item ? { item: item.key } : {}) } } : {}; };
    async function eachRows(each){
      const [provider, exportName] = clean(each.read).split('.');
      const value = await readData(provider, exportName, each.args && typeof each.args === 'object' ? { args: each.args } : {});
      const list = clean(each.path) ? clean(each.path).split('.').reduce((node, key) => node && typeof node === 'object' ? node[key] : undefined, value) : value;
      return array(list).slice(0, 30);
    }
    /** Replaces a repeated step (or its copies) with one copy per row; returns where the copies start. */
    async function expandAt(at){
      const id = steps[at].id, each = eachOf(at);
      let start = at, end = at;
      while (start > 0 && steps[start - 1].id === id) start -= 1;
      while (end + 1 < steps.length && steps[end + 1].id === id) end += 1;
      const original = steps[at].__repeat?.original || steps[at];
      let rows;
      // Rows that cannot be read: one copy with none, so the step's own code says why.
      try { rows = await eachRows(each); } catch (error) { console.warn('A repeated setup step could not read its rows.', error); rows = [null]; }
      const key = clean(each.row_key) || 'id';
      const copies = rows.map((row, n) => ({ ...original, __repeat: { original, at: n, count: rows.length, key: clean(row && typeof row === 'object' ? row[key] : '') || String(n), row } }));
      steps.splice(start, end - start + 1, ...copies);
      return start;
    }
    // Setup steps saved in this run: going back to one and on again does not ask the steps before it again.
    const answered = new Set();
    // A tab that started the setup may have it welcome the person first (GP-54); not on a replay or a nested start.
    let welcome = !ctx.options?.replay && !ctx.options?.nested && ctx.options?.trigger?.kind === 'tab_opened' && ctx.options.trigger.welcome?.title ? ctx.options.trigger.welcome : null;
    const start = clean(ctx.options?.start) ? indexOf(clean(ctx.options.start)) : -1;
    if (start >= 0) index = start;
    // A setup that brings its answered steps (review_answered) starts at the first one still to answer; Back goes
    // to the answered ones before it.
    else { const open = steps.findIndex((step) => !step.setup_step?.answered); if (open > 0) index = open; }
    index = entryOf(index);
    const first = start >= 0 ? index : 0;
    // Reopened after a reload (GP-203), the setup opens where it was inside its step: the place its module kept
    // (ctx.place.keep) is saved with progress whenever it changes, and handed back as ctx.place.restored the first time
    // that step is drawn. Not on a replay or a start asked for, and only for the step it was saved on.
    const savedPlace = object(experience.progress?.place);
    let resumePlace = experience.progress?.status === 'started' && !ctx.options?.replay && !ctx.options?.preview && start < 0 && clean(savedPlace.step) && clean(savedPlace.step) === clean(steps[index]?.id)
      ? Object.fromEntries(Object.entries(savedPlace).filter(([key]) => key !== 'step')) : null;

    // Played with a `container` (an element in this page, GP-78), the sheet is drawn inside it instead of over the page:
    // a setup started from a settings pane plays in that pane. `signal` aborting (the pane went away) ends it.
    const container = ctx.options?.container?.nodeType === 1 && ctx.options.container.isConnected && ctx.options.container.ownerDocument === document ? ctx.options.container : null;
    // Opened from a step of a setup on screen (runGuide, GP-173), it is that setup's next step, not a second modal.
    const continues = !container && ctx.options?.continues && typeof ctx.options.continues === 'object' ? ctx.options.continues : null;
    const previousFocus = document.activeElement;
    const played = await F.host({
      flow, surface: 'setup', style: agentic ? 'setup_agentic' : 'setup_sheet',
      // A setup step's save is the run's, when its step is left: it draws nothing.
      draw: (block) => block.kind !== 'action',
      frame: {
        kind: agentic ? 'agentic' : 'modal', embedded: container, continues, experienceId: experience.id,
        labels: { aria: esc(L(experience.title)), closeAttr: esc(L('gx_ui_close_setup', 'Close setup')), badge: H(experience.title), back: H('gx_ui_back', 'Back'),
          skip: H('gx_ui_skip_step', 'Skip step'), agentAttr: esc(L('gx_ui_agent', 'Agent')), agent: H('gx_ui_agent', 'Agent') },
        handlers: { click: onAction, back: (count) => { for (let n = 0; n < count && !closed; n += 1) pressBack(); syncBack(); }, ownChanged: () => { if (!closed) footer(); } }
      }
    });
    const frame = played.frame, host = frame.host, stage = frame.stage, chat = frame.chat;
    const moduleRenderer = played.renderer('module');
    /** What a step's block needs before it is drawn: whether it fills the sheet, and whether its code has pages of its own. */
    const stepInfo = (at) => { const block = flowStep(at)?.blocks?.find((entry) => entry.kind === 'module'); return moduleRenderer?.info ? moduleRenderer.info(block, (id) => widgets.get(id)) : { fill: false, pages: false }; };
    // The phone's back control is the sheet's Back (FM-554): one history entry per step behind the one on screen, and
    // one more that leaves the first step. Back on the finish closes it, as the X does. A step with steps of its own
    // (the Operations workflow) adds one per step of its own behind the one it shows (`backDepth`, FM-604).
    const syncBack = () => frame.syncBack(closed || (finished && !doneWaiter) ? 0 : doneWaiter ? (bookPane ? 2 : 1) : (visited.length || index - first) + 1 + Math.max(0, Number(mounted?.backDepth?.()) || 0));
    const refit = () => frame.refit();
    const setStatus = (text, error = false) => frame.setStatus(text, error);

    // The agent: a platform assistant instance running this setup as a preprogrammed workflow.
    function mountAgent(){
      try {
        assistant = root.PlatformAssistant.mountProject(frame.agent(), {
          orgId, projectId: here.projectId,
          getContext: () => ({ surface: 'project', projectId: here.projectId, tab: here.tab, tray: 'guided_setup' }),
          workflow: {
            // Typing hands this turn to the real assistant, which is told the step and choices (guidedConversationContext).
            onUserMessage: (text) => { track('question', { step_id: steps[index]?.id, properties: { length: String(text).length } }); return false; },
            onReply: () => { if (!closed) say([L('gx_ui_back_to_step', 'Whenever you’re ready, carry on with the step on the left.')], '', ''); },
            onChoice: (id) => { if (id === 'continue' && !closed) next(false); },
            // A price sheet changes the price book: what is chosen so far is saved first, so the agent has items to price.
            onUpload: async (files) => {
              track('question', { step_id: steps[index]?.id, properties: { upload: true, files: files.length } });
              const saved = await saveDraft();
              // With exactly one supplier chosen, a price sheet is that supplier's: say so, naming it.
              const chosenSuppliers = array(selections.suppliers);
              if (steps[index]?.widget === 'supplier-columns' && chosenSuppliers.length === 1 && root.FirstMateSupplierColumns?.sheetMessage) {
                const match = array(saved?.suppliers).find((entry) => clean(entry.name).toLowerCase() === clean(chosenSuppliers[0].name).toLowerCase());
                return root.FirstMateSupplierColumns.sheetMessage({ id: match?.id, name: chosenSuppliers[0].name });
              }
              return undefined;
            }
          }
        });
      } catch (error) {
        console.warn('The setup could not open the assistant; it continues without it.', error);
        agentic = false; frame.setKind('modal'); assistant = null;
      }
    }
    if (agentic) mountAgent();
    /** Calls the agent in beside a modal setup, the way an agentic one starts (the sheet makes room for it). */
    function ensureAgent(){
      if (assistant || closed || !canAgent) return assistant;
      agentic = true; frame.setKind('agentic');
      mountAgent();
      refit();
      return assistant;
    }
    /** The agent's scripted lines, shown in the assistant as it would type them. */
    /** `at` is the step (or 'done') whose lines these are: their keys match the ones the server stores. */
    function say(lines, choice, at){
      if (!assistant || closed) return Promise.resolve();
      if (choice) assistant.post({ role: 'user', content: choice, data: { source: 'guided_experience' } });
      const keys = at === 'done' ? array(experience.completion?.say) : array(steps.find((entry) => entry.id === at)?.say);
      // A step can offer an upload inside one of its lines; the file goes to the real assistant (platform-assistant `upload`).
      const upload = at && at !== 'done' ? steps.find((entry) => entry.id === at)?.upload : null;
      return assistant.say(lines.map((content, i) => ({ content, data: { source: 'guided_experience', ...(at ? { line_key: `${experience.id}:${at}:say:${i}` } : {}), ...(keys[i]?.key ? { copy_key: keys[i].key } : {}),
        ...(upload && keys[i]?.key === upload.line ? { upload: { label: L(upload.button), message: L(upload.message), accept: clean(upload.accept) } } : {}) } })));
    }
    /**
     * Saves what is chosen so far through the completion action (the same writer the finish uses), so an agent asked
     * to read a price sheet mid-setup finds the price book items and suppliers. The finish writes again and keeps
     * prices the agent set (pricebook price_source "price_sheet", saved supplier prices).
     */
    async function saveDraft(){
      const action = experience.completion?.action;
      if (!action?.id || !orgId || !root.PlatformAPI?.publication?.invoke) return null;
      try {
        const result = await root.PlatformAPI.publication.invoke(orgId, action.id, { scope: 'organization', organizationId: orgId }, { ...object(action.input), ...selections }, { idempotencyKey: `${experience.id}:draft:${Date.now()}:${Math.random().toString(36).slice(2)}` });
        return object(result?.value ?? result);
      } catch (error) { console.warn('The setup could not save its draft before the price sheet.', error); return null; }
    }
    /**
     * A published data read for a step's code, as the person, in their organization: the value, or an error with the
     * layer's reason. Steps read what they show (a catalog, an earlier answer) here, never from private routes.
     */
    async function readData(provider, exportName, extra = {}){
      if (!orgId || !root.PlatformAPI?.publication?.read) throw new Error(L('gx_ui_read_unavailable', 'This can’t be loaded here. Reload the page and try again.'));
      const result = await root.PlatformAPI.publication.read(orgId, { provider, export: exportName, target: { scope: 'organization', organizationId: orgId }, ...object(extra) });
      const value = result?.result ?? result;
      if (value?.status && value.status !== 'ready') throw Object.assign(new Error(clean(value.message) || L('gx_ui_read_failed', 'This couldn’t be loaded. Try again.')), { code: value.code, status: value.status });
      return value?.value;
    }
    /** A supplier's price sheet: saved first so it has an id, then the file goes to the agent with the supplier named. */
    function supplierPriceSheet(supplier){
      if (!assistant || !root.FirstMateSupplierColumns?.priceSheet) return null;
      frame.openAgent();
      track('question', { step_id: steps[index]?.id, properties: { upload: true, supplier: clean(supplier?.name) } });
      return root.FirstMateSupplierColumns.priceSheet({ supplier, assistant, before: async () => {
        const saved = array((await saveDraft())?.suppliers).find((entry) => clean(entry.name).toLowerCase() === clean(supplier?.name).toLowerCase());
        return saved ? { id: saved.id, name: saved.name } : supplier;
      } });
    }
    /**
     * Someone's pay sheet for the agent: pick the file, save the setup so far (which adds the group or company), then
     * send it naming that assignee's key, so the agent writes their pay sheet (pay-sheets.try, pay-sheets.sheet.save).
     */
    function laborPaySheet(entry){
      if (!assistant && !canAgent) return null;
      return new Promise((resolvePick) => {
        const picker = document.createElement('input'); picker.type = 'file'; picker.accept = '.csv,.xlsx,.xls,.pdf,.txt,.png,.jpg,.jpeg';
        picker.addEventListener('change', async () => {
          const files = [...(picker.files || [])];
          if (!files.length) return resolvePick(null);
          // A modal setup (the workforce setup) calls the agent in now, beside it.
          if (!ensureAgent()) return resolvePick(null);
          frame.openAgent();
          track('question', { step_id: steps[index]?.id, properties: { upload: true, assignee: clean(entry?.name) } });
          const saved = array(object((await saveDraft())?.labor).assignees).find((row) => clean(row.name).toLowerCase() === clean(entry?.name).toLowerCase() && row.kind === entry.kind);
          const ref = saved?.ref || entry.ref;
          const key = ref?.type && ref?.id ? `${ref.type}:${ref.id}` : '';
          const message = `${L('gx_lab_sheet_message', 'Here is the pay sheet for')} ${clean(entry?.name)}${key ? ` (assignee ${key})` : ''}. ${L('gx_lab_sheet_ask', 'Please set up how they are paid for roofing from it.')}`;
          await assistant?.sendWithFiles?.(message, files);
          resolvePick(true);
        }, { once: true });
        picker.click();
      });
    }
    /** The scripted turn, written into the project conversation so a reload and the agent tray hold it too. */
    function persist(body){
      if (!agentic) return Promise.resolve();
      return ctx.api.conversation(experience.id, { project_id: here.projectId, tab: here.tab, ...body }).catch((error) => console.warn('Setup conversation not saved.', error));
    }

    // Steps. There is no step count or progress bar: a flow's length is not known ahead (setup steps it requires are
    // asked only while unanswered, branches and answers add or remove steps), so the frame only ever goes forward
    // to the next step, with Back along the way taken.
    function footer(){
      const step = steps[index];
      const last = after(index) >= steps.length;
      const finishLabel = experience.completion?.screen === 'none' ? H('gx_ui_done', 'Done') : ctx.options?.nested ? H('gx_ui_finish_setup','Finish setup') : H('gx_ui_finish', 'Build my price book');
      const blocked = step.required !== false && mounted?.valid?.() === false;
      // A page lifted into the footer (flows phase 2) may name its own primary (a page that saves says Save).
      const own = object(mounted?.nav?.());
      frame.nav({
        // A page drawing its own footer (ctx.footer) with nothing in it yet shows none, as its old row was not drawn.
        hidden: !!stepInfo(index).pages || mounted?.handlesNavigation?.() === true || (!!ownFooterEl && !ownFooterEl.childElementCount),
        ownSkip: !!own.skip,
        // A lifted page may say there is nothing to go back to (the equipment is written): `nav().back === false`.
        canBack: own.back !== false && !(!visited.length && index <= first && !continues),
        // An optional last page (labor prices) can be skipped too; skipping it finishes without its part.
        // A lifted page may offer a Skip of its own (`nav().skip`, the invite page's "Not now"): its `skip()` runs instead.
        canSkip: !!own.skip || !(step.required !== false || (last && !Object.keys(object(step.options?.skip_sets)).length && !step.setup_step?.skip_answer)),
        skipHtml: own.skip ? H(own.skip) : step.skip_label ? H(step.skip_label) : H('gx_ui_skip_step', 'Skip step'),
        nextHtml: busy ? `<span class="gxs-spin" aria-hidden="true"></span>${saving ? H('gx_ui_saving', 'Saving…') : H('gx_ui_building', 'Building…')}` : own.next ? H(own.next) : step.next_label ? H(step.next_label) : (last ? finishLabel : H('gx_ui_continue', 'Continue')),
        disabled: busy || blocked,
        // A disabled button shows no tooltip of its own, so its wrapper says why.
        hint: blocked ? clean(mounted?.hint?.()) || L('gx_ui_hint_choose', 'Make a choice to continue.') : ''
      });
    }
    function infoHtml(step){ return step?.subtitle ? ` <span class="gxs-info" role="button" tabindex="0" data-gxs-info aria-label="${esc(L(step.subtitle))}"><span aria-hidden="true">i</span><span class="gxs-info-tip" role="tooltip">${H(step.subtitle)}</span></span>` : ''; }
    const setHeadTitle = (html, info = '') => frame.title(html, info);
    // A live edit redraws the step on screen where it was (redraw below): no slide, no focus move, no step_view.
    // Every setup says where it is through ctx.place (one contract, no per-setup state): `keep(getter)` names a getter
    // of a JSON-safe snapshot ({ page, ... }); a live redraw hands that snapshot back as `restored`, and an issue filed
    // from the dev tray names its page (FirstMateGuidedSetup.where).
    let hotCarry, keeper = null, ownFooterEl = null;
    const placeNow = () => { try { const value = keeper?.(); return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : null; } catch (_) { return null; } };
    /**
     * The place goes to the server with progress (GP-203) so a reload reopens on the same page: with each step view, and
     * as a `place` event whenever what the module keeps changes (checked a moment after the step's content changes or
     * the person types, and when the page goes away). A place the server would refuse (over 4 KB, markup) is cut to its
     * page. While a module is still drawing the place it was handed back, nothing else it reports is saved over it
     * until it reaches that place or the person does something.
     */
    const placeKey = (value) => JSON.stringify(value ?? null);
    const sendable = (value) => {
      if (!value) return null;
      const ok = (candidate) => { const text = JSON.stringify(candidate); return text.length <= 4000 && !/[<>]|data:/i.test(text); };
      if (ok(value)) return value;
      const page = { page: clean(value.page) };
      return page.page && ok(page) ? page : null;
    };
    let savedKey = 'null', placeGuard = '', placeTimer = 0;
    function savePlace(){
      clearTimeout(placeTimer); placeTimer = 0;
      if (closed || !keeper || !frame.pane?.isConnected || ctx.options?.preview) return;
      // A copy of a repeated step says which one, so a reload reopens on it.
      const copy = itemOf(index), kept = sendable(placeNow());
      const value = kept && copy ? { ...kept, item: copy.key } : kept, key = placeKey(value);
      if (placeGuard) { if (key !== placeGuard) return; placeGuard = ''; }
      if (key === savedKey) return;
      savedKey = key;
      track('place', { step_id: clean(steps[index]?.id), place: value });
    }
    const placeSoon = () => { if (!closed && !placeTimer) placeTimer = setTimeout(savePlace, 400); };
    function show(to, direction = 1, hot = false){
      const step = steps[to];
      mounted?.destroy?.(); mounted = null;
      // A step's own footer is its own: the next step starts with Back, Skip and the primary.
      if (ownFooterEl) { ownFooterEl = null; frame.ownFooter(false); }
      // A compact header: the title, and its explanation in a tooltip. A copy editor edits it in the tooltip, which
      // stays open while it has focus. The setup's intro (why it asks) leads its first page, whichever step that is (FM-553).
      const intro = to === 0 && experience.intro ? `<p class="gxs-intro">${H(experience.intro)}</p>` : '';
      const pane = frame.newPane({ id: step.id, titleHtml: H(step.title), infoHtml: infoHtml(step), introHtml: intro, fill: stepInfo(to).fill, direction, hot });
      const el = pane.el;
      index = to;
      // A setup step's answer is its own (answers[step.id], saved by its action on Continue); an experience step's
      // goes into the selections the completion reads.
      const global = step.setup_step || null;
      if (global && !answers[step.id]) answers[step.id] = {};
      const carried = hot ? hotCarry : resumePlace && !visited.length ? resumePlace : undefined; hotCarry = undefined; resumePlace = null; keeper = null;
      clearTimeout(placeTimer); placeTimer = 0; placeGuard = carried ? placeKey(sendable(carried)) : '';
      // A module that cannot get back there (what it was waiting for has happened meanwhile) lets go after a moment.
      if (placeGuard) setTimeout(() => { if (frame.pane === el && placeGuard) { placeGuard = ''; placeSoon(); } }, 8000);
      const place = { restored: carried ?? null, keep(getter){ if (frame.pane === el && typeof getter === 'function') keeper = getter; } };
      // The setup-step module contract (docs/architecture/setup-steps.md): what every step's code is given.
      const widgetCtx = { step, item: itemOf(to), options: object(step.options), selections, answer: global ? answers[step.id] : null, place, L, H, esc, money, where:here, orgId, read: readData, actions: pane.actions, priceSheet: assistant ? supplierPriceSheet : null, paySheet: assistant || canAgent ? laborPaySheet : null,
        legacyWidget: (id) => widgets.get(id),
        advance:()=>next(false), complete:completeDirectly, nested:!!ctx.options?.nested,
        // A step that hides the sheet's footer (handlesNavigation) has its own Back: to the step before this one; and
        // says when its own steps change, so the phone's back walks them first (FM-604).
        back(){ if (frame.pane !== el || closed || busy) return; if (visited.length || index > first) back(); else if (continues) backOut(); }, syncBack(){ if (frame.pane === el) syncBack(); },
        // Whether there is a step before this one to go Back to (a step with its own Back shows it only then, GP-85).
        canBack:()=>frame.pane === el && !closed && !!(visited.length || index > first || continues),
        // A step whose page needs room (the workforce setup's cards, GP-66) asks for the large sheet, about the project
        // window's size, and lets it go when it no longer needs it (also when it goes away).
        setWide(on){ if (closed || (on && frame.pane !== el)) return; host.classList.toggle('gxs-wide', !!on); },
        // What a click just opened is the new focus: the pane scrolls to show it (GP-179). A click that opens nothing
        // never calls this, and the pane stays where it was.
        bringIntoView(node){ if (frame.pane === el && !closed) frame.bringIntoView(el, node); },
        // The step names what is on screen now (plain text); empty goes back to the step's own title.
        setTitle(text){ if (frame.pane !== el || closed) return; const value = clean(text); if (value) setHeadTitle(esc(value)); else setHeadTitle(H(step.title), infoHtml(step)); }, checkpoint:()=>track('step_view',{step_id:step.id,selections}), restart(){visited.length=0;show(0,-1);},
        // A page lifted into the style's footer says when its own Back, Continue or labels change.
        navChanged(){ if (frame.pane === el && !closed) footer(); },
        /**
         * The footer's own buttons (flows phase 2, "Host footer"): an element in the sheet's footer, in place of Back,
         * Skip and the primary, for a page (or a workflow drawn in the step) with buttons of its own; `footer(false)`
         * gives them back. Its buttons keep their own listeners; empty, the footer is not shown.
         */
        footer(on = true){
          if (frame.pane !== el || closed) return null;
          ownFooterEl = on ? frame.ownFooter(true) : (frame.ownFooter(false), null);
          footer();
          return ownFooterEl;
        },
        // Another guide from this step: this sheet goes while it plays (not with keepVisible). A setup in a modal of its own
        // carries on in this one's place (`continues`, GP-173): this sheet goes only once that one is drawn, and comes back
        // at the size that one had, so the two read as one modal; an embedded one plays in the same container.
        // With `onward` this step goes on once the other one is over (the appointment setup finishes and Scheduling's tour
        // plays, GP-173): this sheet is not shown again unless the person came Back out of it; `reveal()` shows it if
        // going on fails.
        async runGuide(id,options={}){
          const hide=!options.keepVisible; let taken=false; afterGuide=null;
          const take=()=>{ if(taken||closed)return; taken=true; host.hidden=true; host.inert=true; };
          // Shown again, the sheet does not rise again as if new (a display change replays its CSS animations).
          const give=(rect,how)=>{ if(!taken)return; if(options.onward&&how&&!how.back){ afterGuide=()=>{ afterGuide=null; give(rect); }; return; } afterGuide=null; taken=false; if(closed)return; host.classList.add('gxs-continued'); host.hidden=false; host.inert=false; frame.resumeFrom(rect); };
          const at=hide&&!container?frame.sheet.getBoundingClientRect():null;
          if(hide&&container)take();
          try{return await ctx.playChild?.(id,{...options,...(container?{container,signal:ctx.options?.signal}:{}),...(at?{continues:{width:at.width,height:at.height,take,give}}:{}),from:clean(steps[index]?.id)});}
          finally{ if(!afterGuide)give(); }
        },
        reveal(){ afterGuide?.(); },
        change(patch, summary){ Object.assign(global ? answers[step.id] : selections, patch); if (summary !== undefined) summaries[step.id] = summary; setStatus(''); footer(); } };
      mounted = played.mountStep(flowStep(to), pane.body, () => widgetCtx);
      if (Array.isArray(mounted)) mounted = mounted[0] || null;
      frame.enter(el);
      footer();
      frame.fitTo(el);
      syncBack();
      if (hot) { if (pane.scrolled) requestAnimationFrame(() => { el.scrollTop = pane.scrolled; }); return; }
      const generation = pane.generation;
      setTimeout(() => { if (frame.pane === el && generation === pane.generation) el.querySelector('button,input')?.focus?.({ preventScroll: true }); }, reduced() ? 0 : 450);
      // A new step starts with no place of its own; a step reopened after a reload keeps the one it was handed back.
      const placed = sendable(carried ?? null); savedKey = placeKey(placed);
      track('step_view', { step_id: step.id, selections, place: placed, ...itemProps(to) });
    }
    /** Redraws the step on screen in place after a live edit, handing the module back its place (ctx.place.restored). */
    function redraw(){
      if (closed || busy || !steps[index] || !frame.pane?.isConnected) return;
      hotCarry = placeNow();
      show(index, 0, true);
      frame.hotFlash(L('gx_ui_hot_updated', 'Updated'));
    }
    /**
     * Reads the experience again (its steps, copy and order are config library data) and redraws in place, staying
     * on the same step when it is still there. Used when an agent says its live edit is done: the run then plays the
     * new definition (decoded again).
     */
    async function reloadDefinition(){
      const fresh = await G()?.reloadExperience?.(experience.id).catch?.(() => null);
      if (closed || !fresh || !Array.isArray(fresh.steps) || !fresh.steps.length) return redraw();
      const on = steps[index]?.id, copy = itemOf(index)?.key;
      for (const key of ['title', 'intro', 'completion']) if (fresh[key] !== undefined) experience[key] = fresh[key];
      steps.splice(0, steps.length, ...fresh.steps);
      flow = decode({ ...experience, steps });
      let at = indexOf(on);
      // On a copy of a repeated step: laid out again, and the same copy kept.
      if (at >= 0 && copy !== undefined && eachOf(at)) {
        const start = await expandAt(at);
        const same = steps.findIndex((entry, n) => n >= start && entry.id === on && entry.__repeat?.key === copy);
        at = same >= 0 ? same : start;
      }
      index = at >= 0 ? at : Math.min(index, steps.length - 1);
      redraw();
    }
    function hotSignal(signal){
      const was = frame.hotSignal(signal ? { text: L('gx_ui_hot_working', 'Changing…'), title: clean(signal.note) || L('gx_ui_hot_working_title', 'This setup is being changed. It updates here when the change is ready.') } : null);
      if (!signal && was) reloadDefinition();
    }
    const hotPlayer = { id: experience.id, redraw,
      uses: (key) => !closed && [...(frame.pane?.querySelectorAll?.('[data-gx-module]') || [])].some((node) => node.dataset.gxModule === key),
      where: () => ({ experience: experience.id, step: clean(steps[index]?.id), page: clean(placeNow()?.page) }) };
    livePlayers.add(hotPlayer); F.moduleHosts?.add(hotPlayer);
    const stopHotEdits = watchHotEdits(experience.id, hotSignal);
    function go(to, direction, choice){
      show(to, direction);
      if (direction > 0) {
        const lines = array(steps[to].say).map((copy) => L(copy));
        persist({ step_id: steps[to].id, choice: choice || '' });
        if (lines.length || choice) say(lines, choice, steps[to].id);
      }
    }
    /**
     * Moves on at once; the event goes to the server in the background. Only a step whose next step depends on the
     * choices (branches, decided on the server) waits for the answer. A burst of presses counts once.
     */
    let movingUntil = 0;
    // Working in the step between two presses makes the second one deliberate.
    ['input', 'change', 'pointerdown'].forEach((name) => stage.addEventListener(name, () => { movingUntil = 0; }, true));
    // What the person does in a step, and what the step draws, may move its place (GP-203): saved a moment later.
    ['input', 'change', 'pointerdown', 'keydown'].forEach((name) => stage.addEventListener(name, () => { placeGuard = ''; placeSoon(); }, true));
    const placeWatch = root.MutationObserver ? new root.MutationObserver(placeSoon) : null;
    placeWatch?.observe(stage, { childList: true, subtree: true, characterData: true });
    const placeFlush = () => { if (placeTimer) savePlace(); };
    root.addEventListener('pagehide', placeFlush);
    async function next(skip = false){
      if (busy || closed || Date.now() < movingUntil) return;
      // A second press within a moment of the first is the same press: a burst never skips a step.
      movingUntil = Date.now() + 250;
      const step = steps[index];
      // The page's own Skip (`nav().skip`): its `skip()` hook is its answer, and the run goes on as from Continue.
      const own = skip && !!object(mounted?.nav?.()).skip && typeof mounted?.skip === 'function';
      if (!skip && step.required !== false && mounted?.valid?.() === false) return;
      // A page lifted into the footer does its own work first (a page that saves): a failure stays with the reason.
      if ((!skip && typeof mounted?.commit === 'function') || own) {
        busy = true; saving = true; footer(); setStatus('');
        try { const kept = await (own ? mounted.skip() : mounted.commit()); if (kept === false) { busy = false; saving = false; footer(); return; } }
        catch (error) { busy = false; saving = false; footer(); setStatus(clean(error?.message) || L('gx_ui_finish_failed', 'That didn’t save. Try again.'), true); return; }
        busy = false; saving = false;
        if (closed) return;
      }
      const choice = skip ? '' : clean(summaries[step.id] || mounted?.summary?.() || '');
      // An optional step skipped leaves its part out (the labor prices page: no labor lines).
      if (skip) Object.assign(selections, object(step.options?.skip_sets));
      // A setup step is saved before the flow moves on: its published action (the step's `action` block), run as the
      // person. A failure stays on the step with the reason, so nothing later is asked on an answer that was not kept.
      const global = step.setup_step;
      const save = flowStep(index)?.blocks?.find((block) => block.kind === 'action' && block.via === 'action');
      // A setup step that may be skipped saves its skip answer, so it counts as answered (leads.script: no script).
      const skipAnswer = skip && global?.skip_answer && typeof global.skip_answer === 'object' ? global.skip_answer : null;
      if (save?.action && (!skip || skipAnswer)) {
        const answer = skipAnswer ? object(skipAnswer) : object(mounted?.answer?.() ?? answers[step.id]);
        busy = true; saving = true; footer(); setStatus('');
        try {
          if (!orgId || !root.PlatformAPI?.publication?.invoke) throw new Error(L('gx_ui_save_unavailable', 'This can’t be saved here. Reload the page and try again.'));
          await root.PlatformAPI.publication.invoke(orgId, save.action, { scope: 'organization', organizationId: orgId }, answer, { idempotencyKey: `${experience.id}:${step.id}:${Date.now()}:${Math.random().toString(36).slice(2)}` });
          answered.add(step.id);
        } catch (error) {
          busy = false; saving = false; footer();
          setStatus(clean(error?.message) || L('gx_ui_finish_failed', 'That didn’t save. Try again.'), true);
          return;
        }
        busy = false; saving = false;
      }
      const sent = track(skip ? 'step_skip' : 'step_done', { step_id: step.id, selections, ...itemProps(index) });
      let to = after(index);
      const waits = branches(index) || (to < steps.length && steps[to].id !== step.id && conditional(to));
      if (waits) {
        busy = true; footer();
        const answer = await sent, target = clean(answer?.next_step);
        busy = false;
        const found = indexOf(target);
        // A branch is decided once; a condition is asked again whenever the step is left.
        const keep = branches(index);
        if (found > index) { to = entryOf(found); if (keep) decided[step.id] = to; }
        // The server says no step comes after this one (a branch to `$finish`, GP-275): the setup finishes here.
        else if (answer && typeof answer === 'object' && 'next_step' in answer && answer.next_step === null) { to = steps.length; if (keep) decided[step.id] = to; }
      }
      // A step that says it does not apply (a page with nothing to ask now) is passed in the direction of travel: never
      // drawn, never recorded.
      if (to < steps.length) { busy = true; to = await applicableFrom(to, 1, step.id); busy = false; }
      if (closed) return;
      if (to >= steps.length) return finish(choice);
      visited.push(index); go(to, 1, choice);
    }
    /**
     * Whether a step applies now, going forward (1) or back (-1): its block's code may say it does not
     * (`applies(id, ctx, direction)`, libraries/flows/blocks/module.js). Anything that cannot say applies.
     */
    async function appliesAt(at, direction){
      const block = flowStep(at)?.blocks?.find((entry) => entry.kind === 'module');
      if (!block || typeof moduleRenderer?.applies !== 'function') return true;
      const step = steps[at];
      try { return (await moduleRenderer.applies(block, { step, item: itemOf(at), options: object(step?.options), selections, read: readData, orgId, where: here, L, legacyWidget: (id) => widgets.get(id) }, direction)) !== false; }
      catch (error) { console.warn('A setup step could not say whether it applies; it is shown.', error); return true; }
    }
    /** The first step from `to` on that applies, going forward: past the last is the finish. */
    async function applicableFrom(to, direction, fromId = ''){
      let at = to;
      const expanded = new Set();
      while (at < steps.length) {
        // A repeated step entered from outside its copies is laid out again (its rows may have changed).
        const id = steps[at].id;
        if (eachOf(at) && id !== fromId && !expanded.has(id)) { expanded.add(id); at = await expandAt(at); continue; }
        if (await appliesAt(at, direction)) break;
        at = after(at);
      }
      return at;
    }
    async function finish(choice){
      // Nested setups, and setups with no finish screen (one that only asks setup steps), close as they finish.
      if(ctx.options?.nested || experience.completion?.screen === 'none') { try{return await completeDirectly();}catch{return;} }
      busy = true; footer(); setStatus('');
      try {
        const result = await ctx.api.complete(experience.id, { selections, tab: here.tab, project_id: here.projectId, idempotency_key: `${experience.id}:${Date.now()}:${Math.random().toString(36).slice(2)}` });
        const value = object(result.result);
        mounted?.destroy?.(); mounted = null;
        const done = document.createElement('div'); done.className = 'gxs-step gxs-done-step'; done.dataset.gxStep = 'done';
        done.innerHTML = `<div class="gxs-done"><svg viewBox="0 0 84 84" aria-hidden="true"><circle cx="42" cy="42" r="38"/><path d="M26 43l11 11 21-23"/></svg><h2>${H('gx_ui_done_title', 'Your price book is ready')}</h2><p>${H('gx_ui_done_body_2', 'New materials lists start from your defaults, and everything else is in your price book to search.')}</p></div>`;
        frame.screen(done, { clear: true });
        finished = value;
        setHeadTitle('');
        // Two ways on: look at the price book here first, or close and generate this project's materials.
        const foot = frame.foot;
        [...foot.children].forEach((child) => { child.hidden = true; });
        const button = (kind, action, html) => { const el = document.createElement('button'); el.type = 'button'; el.className = kind; el.dataset.gxs = action; el.innerHTML = html; return el; };
        const bookBack = button('gxs-btn ghost', 'book-back', `<i class="fas fa-arrow-left" aria-hidden="true"></i>${H('gx_ui_back', 'Back')}`); bookBack.hidden = true;
        const view = button('gxs-btn', 'view', `<i class="fas fa-book-open" aria-hidden="true"></i>${H('gx_ui_done_view', 'View the price book')}`);
        const generate = button('gxs-btn primary', 'generate', H('gx_ui_done_generate', 'Start generating materials'));
        view.style.marginLeft = 'auto'; bookBack.style.marginRight = 'auto';
        foot.append(bookBack, view, generate);
        frame.fitTo(done);
        generate.focus({ preventScroll: true });
        const lines = array(experience.completion?.say).map((copy) => L(copy));
        persist({ phase: 'done', choice: choice || '' });
        say(lines, choice, 'done');
        const how = await new Promise((resolveDone) => { doneWaiter = resolveDone; syncBack(); });
        book?.destroy?.(); book = null;
        const handoff = agentic && array(experience.completion?.then).some((entry) => entry.handoff === 'assistant_tray');
        await close(handoff ? 'handoff' : 'plain');
        resolve({ status: 'completed', result: value, ...(how === 'generate' ? { generate: true } : {}) });
      } catch (error) {
        busy = false; footer();
        setStatus(clean(error?.message) || L('gx_ui_finish_failed', 'That didn’t save. Try again.'), true);
      }
    }

    // Widgets that finish with their own checklist can use the same server completion
    // contract without the legacy price-book confirmation screen.
    async function completeDirectly(outcome = {}){
      if (busy || closed) return;
      busy=true; footer();
      try {
        const result=await ctx.api.complete(experience.id,{selections,tab:here.tab,project_id:here.projectId,idempotency_key:`${experience.id}:${Date.now()}:${Math.random().toString(36).slice(2)}`});
        await close('plain');
        resolve({status:'completed',result:object(result.result),...(outcome.generate===true?{generate:true}:{}),...(outcome.resume===false?{resume:false}:{})});
      } catch(error) { busy=false;footer();setStatus(error?.message||L('gx_ui_finish_failed','That didn’t save. Try again.'),true);throw error; }
    }
    /**
     * The price book that was just set up, in the sheet in place of the finish, with the agent still beside it: the
     * price book renderer (the one Materials settings mounts), showing only the items this setup wrote.
     */
    let finished = null, book = null, bookPane = null;
    function showPricebook(open){
      const done = stage.querySelector('[data-gx-step=done]'), foot = frame.foot;
      foot.querySelector('[data-gxs=view]').hidden = open; foot.querySelector('[data-gxs=book-back]').hidden = !open;
      host.classList.toggle('gxs-wide', open);
      if (!open) {
        if (bookPane) { const pane = bookPane; bookPane = null; pane.classList.add('gxs-below'); setTimeout(() => { book?.destroy?.(); book = null; pane.remove(); }, reduced() ? 0 : 420); }
        done?.classList.remove('gxs-above'); if (done) { done.inert = false; done.removeAttribute('aria-hidden'); }
        setHeadTitle('');
        foot.querySelector('[data-gxs=view]').focus({ preventScroll: true });
        syncBack();
        return;
      }
      if (bookPane) return;
      const ids = new Set(array(finished?.item_ids).map(String));
      const pane = document.createElement('div'); pane.className = 'gxs-step gxs-book-step' + (reduced() ? '' : ' gxs-below'); pane.dataset.fill = ''; pane.dataset.gxStep = 'pricebook';
      pane.innerHTML = `<div class="gxs-titlebar"><h2>${H('gx_ui_book_title', 'Your price book')}</h2><div class="gxs-title-actions"><span class="gxs-book-count">${ids.size} ${H('gx_ui_book_items', 'items set up')}</span></div></div><div class="gxs-body"><div class="gxs-book"></div></div>`;
      stage.appendChild(pane); bookPane = pane;
      syncBack();
      setHeadTitle(H('gx_ui_book_title', 'Your price book'));
      if (done) { done.classList.add('gxs-above'); done.inert = true; done.setAttribute('aria-hidden', 'true'); }
      requestAnimationFrame(() => requestAnimationFrame(() => pane.classList.remove('gxs-below')));
      const shelf = pane.querySelector('.gxs-book');
      const library = root.FirstMatePricebook || root.Portal?.modules?.pricebook;
      if (!library?.mount) { shelf.innerHTML = `<p class="gxs-book-missing">${H('gx_ui_book_missing', 'The price book opens from Materials settings.')}</p>`; return; }
      shelf.innerHTML = `<div class="gxs-book-loading"><span class="gxs-spin" aria-hidden="true"></span>${H('gx_ui_book_loading', 'Opening your price book…')}</div>`;
      library.configure?.({ currentOrganizationId: () => orgId });
      // The setup has just written the price book: read it again before drawing.
      Promise.resolve(library.loadState?.(true)).catch(() => null).then(() => {
        if (bookPane !== pane) return;
        shelf.innerHTML = '';
        book = library.mount(shelf, { title: L('gx_ui_book_title', 'Your price book'), itemFilter: ids.size ? (item) => ids.has(String(item.id)) : null });
      });
    }
    /** The X asks first (the style's `x-confirm`): what happens after a skip is the trigger's note when a skip there only puts it off (FM-553), else the setup's own. */
    function confirmSkip(){
      if (busy || closed || frame.asking()) return;
      const skipNote = ctx.options?.trigger?.skip_note || experience.skip_note || null;
      frame.ask({ titleHtml: H('gx_ui_skip_dialog_title', 'Skip setup for now?'),
        textHtml: skipNote ? H(skipNote) : !String(experience.id || '').startsWith('materials.') ? H('gx_ui_skip_dialog_later', 'You can come back to this any time.') : H('gx_ui_skip_dialog_text', 'Materials will use typical products. You can set up your price book any time in Materials settings.'),
        keepHtml: H('gx_ui_keep_going', 'Keep going'), dismissHtml: H('gx_ui_skip_setup', 'Skip setup') });
    }
    const keepGoing = () => frame.keepGoing();
    /**
     * The welcome (GP-54): started by a tab whose trigger has one, the setup first says what the tab is for. Set up now
     * goes on to the first question; Back puts the setup off as a skip does (`dismiss`, which a `skip: "later"` trigger
     * records as `defer`) and returns to the portal tab the person came from; the X and Escape put it off and stay.
     */
    function showWelcome(){
      const el = document.createElement('div');
      el.className = 'gxs-step gxs-welcome-step'; el.dataset.gxStep = 'welcome';
      const points = array(welcome.points).map((point) => `<li><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg><span>${H(point)}</span></li>`).join('');
      el.innerHTML = `<div class="gxs-titlebar"><h2>${H(welcome.title)}</h2><div class="gxs-title-actions"></div></div><div class="gxs-body"><div class="gxs-welcome"><p>${H(welcome.body)}</p>${points ? `<ul>${points}</ul>` : ''}${welcome.note ? `<p class="gxs-welcome-note">${H(welcome.note)}</p>` : ''}</div></div>`;
      frame.screen(el);
      setHeadTitle(H(welcome.title));
      frame.nav({ canSkip: false, canBack: true, backHtml: welcome.back ? H(welcome.back) : H('gx_ui_back', 'Back'), disabled: false, nextHtml: welcome.start ? H(welcome.start) : H('gx_ui_set_up_now', 'Set up now') });
      frame.fitTo(el);
      syncBack();
      setTimeout(() => { if (frame.pane === el && !closed) frame.foot.querySelector('[data-gxs=next]').focus({ preventScroll: true }); }, reduced() ? 0 : 300);
      // Events name a step of the setup (the server refuses any other): the one the welcome leads to, marked as the welcome.
      track('step_view', { step_id: steps[index]?.id, properties: { welcome: true } });
    }
    function startFromWelcome(){
      if (!welcome || closed) return;
      welcome = null;
      frame.nav({ backHtml: H('gx_ui_back', 'Back') });
      go(index, 1, '');
    }
    async function leaveWelcome(returnToTab){
      if (!welcome || closed || host.dataset.dismissing) return;
      host.dataset.dismissing = 'true';
      await track('dismiss', { step_id: steps[index]?.id, selections, properties: { welcome: returnToTab ? 'back' : 'close' } });
      await close('plain');
      // The tab before this one, when the setup belongs to a portal tab and the portal can say which (core.js).
      const tabs = root.Portal?.tabs;
      const before = returnToTab && clean(ctx.options?.trigger?.tab).startsWith('portal.') ? clean(tabs?.previous?.()) : '';
      if (before) { try { tabs.activateTab(before, false, { history: 'push', source: 'guided-welcome-back' }); } catch (error) { console.warn('Could not return to the previous tab.', error); } }
      resolve({ status: 'dismissed', welcome: returnToTab ? 'back' : 'close' });
    }
    /** What a press in the sheet does (the style hands every `data-gxs` press here). */
    function onAction(action){
      if (welcome && ['next', 'back', 'close'].includes(action)) { if (action === 'next') startFromWelcome(); else leaveWelcome(action === 'back'); return; }
      if (action === 'next') next(false);
      else if (action === 'skip') next(true);
      else if (action === 'back' && !doneWaiter && (visited.length || index > first)) back();
      else if (action === 'back' && !doneWaiter && continues) backOut();
      else if (action === 'generate' && doneWaiter) { const goOn = doneWaiter; doneWaiter = null; goOn('generate'); }
      else if (action === 'view' && doneWaiter) showPricebook(true);
      else if (action === 'book-back' && doneWaiter) showPricebook(false);
      else if (action === 'done' || (action === 'close' && doneWaiter)) { const goOn = doneWaiter; doneWaiter = null; goOn?.(); }
      else if (action === 'close') confirmSkip();
      else if (action === 'keep') keepGoing();
      else if (action === 'dismiss' && !host.dataset.dismissing) { host.dataset.dismissing = 'true'; (async () => { await track('dismiss', { step_id: steps[index]?.id, selections }); await close('plain'); resolve({ status: 'dismissed' }); })(); }
    }
    let backing = false;
    async function back(){
      if (backing || closed) return;
      backing = true;
      try {
        // Back along the way taken, passing a step that does not apply going back; nothing behind that applies: stay.
        const trail = [...visited];
        let to = trail.length ? trail.pop() : index - 1;
        while (to >= 0 && !(await appliesAt(to, -1))) to = trail.length ? trail.pop() : to - 1 >= first ? to - 1 : -1;
        if (to < 0 || closed) return;
        visited.length = trail.length;
        track('back', { step_id: steps[index].id }); show(to, -1);
      } finally { backing = false; }
    }
    /**
     * Back from the first page of a setup that carried on from another one's step (GP-173): the page before it is that
     * setup's, so this one ends (`back`: neither done nor dismissed, still to do) and that page shows again.
     */
    function backOut(){
      if (!continues || closed || busy || host.dataset.dismissing) return;
      host.dataset.dismissing = 'true'; leftBack = true;
      track('back', { step_id: steps[index]?.id, properties: { to: 'parent' } });
      close('plain').then(() => resolve({ status: 'back' }), () => resolve({ status: 'back' }));
    }
    /**
     * The phone's back control, as Escape does with one difference: on a step with steps behind it, it goes back one.
     * A step saving, or hidden under a guide it runs, stays where it is.
     */
    function pressBack(){
      if (host.hidden) return;
      if (welcome) leaveWelcome(true);
      else if (frame.asking()) keepGoing();
      else if (doneWaiter && bookPane) showPricebook(false);
      else if (doneWaiter) { const goOn = doneWaiter; doneWaiter = null; goOn(); }
      else if (busy || mounted?.escape?.() === true) return;
      else if (mounted?.back?.() === true) return;
      else if (visited.length || index > first) back();
      else if (continues) backOut();
      else confirmSkip();
    }
    // Escape never reaches the page (the project window closes on it). A step that has something of its own open
    // (a dropdown, a full-screen preview) closes that first: its `escape()` returns true. On the window, ahead of the
    // portal's modal stack, which listens on the document and closed the project window first (FM-608). A confirm
    // or prompt open over the sheet (PlatformUI's) is answered first: its Escape is Cancel, through that stack (GP-198).
    const onKey = (event) => { if (event.key === 'Escape' && !closed && !document.querySelector('.fm-dialog-backdrop')) { event.preventDefault(); event.stopPropagation(); if (welcome) { leaveWelcome(false); return; } if (!doneWaiter && !frame.asking() && mounted?.escape?.() === true) return; if (doneWaiter && bookPane) showPricebook(false); else if (doneWaiter) { const goOn = doneWaiter; doneWaiter = null; goOn(); } else if (frame.asking()) keepGoing(); else confirmSkip(); } };
    root.addEventListener('keydown', onKey, true);

    /** Closes the sheet. `handoff` flies the conversation to the project's agent tray, which opens with it. */
    async function close(mode){
      closed = true;
      livePlayers.delete(hotPlayer); F.moduleHosts?.delete(hotPlayer); stopHotEdits();
      clearTimeout(placeTimer); placeWatch?.disconnect(); root.removeEventListener('pagehide', placeFlush);
      root.removeEventListener('keydown', onKey, true);
      mounted?.destroy?.();
      // The tray has its own instance on the same conversation; this one goes with the sheet.
      const { unwound } = await frame.close(mode, { back: leftBack, before: () => { try { assistant?.destroy?.(); } catch (_) {} assistant = null; } });
      try { previousFocus?.focus?.({ preventScroll: true }); } catch (_) {}
      await unwound;
    }

    // Embedded: the container's owner took it away (Operations settings closed). It ends, neither done nor dismissed.
    const signal = container ? ctx.options?.signal : null;
    const abort = () => { if (closed) return; close('plain').then(() => resolve({ status: 'ended' }), () => resolve({ status: 'ended' })); };
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener?.('abort', abort, { once: true });
    // The first step that applies (a page with nothing to ask is passed); Back still reaches the ones before it.
    let opening = await applicableFrom(index, 1);
    if (closed) return;
    if (opening >= steps.length) { await close('plain'); resolve({ status: 'satisfied' }); return; }
    // Reopened on a copy of a repeated step (GP-203): the copy the place names.
    if (resumePlace && steps[opening]?.__repeat && clean(savedPlace.item)) {
      const copy = steps.findIndex((entry) => entry.id === steps[opening].id && entry.__repeat?.key === clean(savedPlace.item));
      if (copy >= 0) opening = copy;
      delete resumePlace.item;
    }
    if (opening !== index) { index = opening; resumePlace = resumePlace && clean(savedPlace.step) === clean(steps[index]?.id) ? resumePlace : null; }
    if (welcome) showWelcome();
    else go(index, 1, '');
    // The very first time, the scripted greeting already ran in go(); a resumed setup says where it left off.
  }

  // ── Widgets ────────────────────────────────────────────────────────────
  /**
   * A widget by id, drawn by a `module` block's `legacy_widget` (libraries/flows/blocks/module.js). Every setup's own
   * code is a module in FLOW_MODULES there, or a step's `module` path; a page may still register a widget (tests).
   * `render(el, ctx)` gets the setup-step module contract and returns its handle; `fill` and `handlesNavigation` say
   * what it needs from the sheet.
   */
  function registerWidget(id, widget){ widgets.set(id, widget); }

  // ── Editing a setup live (docs/architecture/guided-experiences.md, "Editing a setup live") ──────────────────────
  // Development only. A changed step module is swapped by the module block (FirstMateFlows.moduleHosts, module.js). A
  // signal file an agent writes while it works (libraries/hot-edits/<experience id>.json, tools/live-layer/hot-edit.mjs)
  // shows the working spinner beside the X; when the agent says done, the setup's definition is read again and the
  // step redrawn.
  const livePlayers = new Set();
  const HOT_DIR = 'libraries/hot-edits/';
  const HOT_MAX_AGE = 15 * 60 * 1000;
  /** The windows whose live layer this frame hears: its own, and the top page's (the page that holds the stream). */
  function liveWindows(){
    const list = [root];
    try { if (root.top && root.top !== root && root.top.document) list.push(root.top); } catch (_) {}
    return list;
  }
  /** Calls onSignal(signal | null) whenever the experience's hot-edit file appears, changes or goes away. */
  function watchHotEdits(id, onSignal){
    const file = HOT_DIR + String(id).replace(/[^A-Za-z0-9._-]/g, '_') + '.json'; // as tools/live-layer/hot-edit.mjs hotFile
    let last = null;
    async function read(sha){
      sha = sha || '';
      if (sha === last) return;
      const first = last === null;
      last = sha;
      if (!sha) { if (!first) onSignal(null); return; }
      try {
        const response = await fetch('/' + file + '?hot=' + sha.slice(0, 12), { cache: 'no-store', credentials: 'same-origin' });
        const signal = response.ok ? await response.json() : null;
        onSignal(signal && signal.state === 'working' && Date.now() - Date.parse(signal.at || 0) < HOT_MAX_AGE ? signal : null);
      } catch (_) { onSignal(null); }
    }
    const filesOf = (win) => { try { return win.FirstMateLiveAssets?.files?.() || null; } catch (_) { return null; } };
    const listeners = [];
    for (const win of liveWindows()) {
      const listener = (event) => {
        const detail = event.detail || {};
        if (detail.event === 'hello') read(filesOf(win)?.[file] || '');
        else if (Array.isArray(detail.files)) { const hit = detail.files.find((entry) => entry.path === file); if (hit) read(hit.sha || ''); }
      };
      try { win.addEventListener('fm:live-assets', listener); listeners.push([win, listener]); } catch (_) {}
      const files = filesOf(win);
      if (files) read(files[file] || '');
    }
    return () => listeners.forEach(([win, listener]) => { try { win.removeEventListener('fm:live-assets', listener); } catch (_) {} });
  }

  function register(){
    if (!G()?.registerKind) return false;
    G().registerKind('modal', player('modal'));
    G().registerKind('agentic', player('agentic'));
    return true;
  }
  if (!register()) root.addEventListener?.('DOMContentLoaded', register, { once: true });
  /** Where the open setup is: { experience, step, page } (the dev tray puts it in an issue), or null. */
  const where = () => { const open = [...livePlayers].pop(); return open ? open.where() : null; };
  root.FirstMateGuidedSetup = { registerWidget, widgets: () => [...widgets.keys()], where, decode, flows,
    /** The shared choice row (now the `choice` block's tiles, libraries/flows/blocks/core.js), once the flow blocks are loaded. */
    get choiceCss(){ return root.FirstMateFlows?.tilesCss || ''; },
    /** Every setup's code (the `module` block's allow list, libraries/flows/blocks/module.js), once it is loaded. */
    get FLOW_MODULES(){ return root.FirstMateFlows?.FLOW_MODULES || {}; } };
})(window);
