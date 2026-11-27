/* libraries/flows/flow-player.js
 * The flow player (docs/architecture/flows.md): one runtime that plays any flow, the same way wherever it is embedded.
 * The run lives on the server (/v1/flows): this sends a step's answers and draws the step the server returns.
 *
 * Three things meet here and nowhere else:
 *   - blocks: each kind has one renderer, `FirstMateFlows.registerBlock(kind, { css, mount(el, ctx) })`, in
 *     `blocks/<family>.js`, loaded on demand. A block draws itself and reports its value; it never draws navigation.
 *   - styles: `FirstMateFlows.registerStyle(id, { css, window?, mount(host, ctx) })` in `styles/<id>.js`, loaded on
 *     demand. A style draws everything around the blocks: header, Back/Next, the sheet. `modal`, `panel` and
 *     `call_script` are the v1 wrappers, and look and behave as v1 did.
 *   - the run: answers, Back, Forward, the outcome; one owner per step change.
 *
 * Which style plays: the instance (`mount(el, { style })`) → the presentation (the flow's own `style`, the
 * organization's overrides from `setPresentationSource`, an edit-mode draft; each may override one surface) → the
 * surface's default (modal → modal, panel/preview → panel, call → call_script). A style that does not offer the
 * surface is passed over.
 *
 *   FirstMateFlows.open(flowId, { label, source })            // a flow in its own window (New menu, CRM, project)
 *   FirstMateFlows.mount(el, { flowId | runId, surface, source, style, onDone })
 *   FirstMateFlows.preview(el, definition)                    // play a definition without saving anything
 *   FirstMateFlows.newMenu()                                  // [{ id, label, icon }] the New menu offers
 *
 * Edit mode (docs/architecture/edit-mode.md): every mounted flow registers with `window.FirstMateEditables` when it is
 * on the page (`kind: 'flow'`, target `flow:<id>`), marks its outer box `data-fm-flow-surface`, describes its
 * presentation parameters and redraws the same run at the same step with the same answers in a draft presentation.
 */
(function(){
  const root = window;
  if (root.FirstMateFlows) return;
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[m]));
  const L = (key, fallback, values) => root.PlatformLanguage?.text?.('flows', key, fallback, values) ?? fallback;
  const orgId = () => clean(root.__APP?.userOrgId || root.__APP?.orgId);
  /** `/v1/flows`, beside the platform API's base (`/v1/platform`), absolute so PlatformAPI does not prefix it. */
  const flowsBase = () => new URL((clean(root.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows'), location.href).href.replace(/\/$/, '');
  const api = (path, options = {}) => {
    if (!root.PlatformAPI?.request) return Promise.reject(new Error(L('unavailable', 'Flows are not available here.')));
    return root.PlatformAPI.request(`${flowsBase()}/organizations/${encodeURIComponent(orgId())}${path}`, options);
  };

  // ── Modules on demand ────────────────────────────────────────────────────
  // Blocks and styles sit beside this file; they load with this file's own version so a release refreshes them together.
  const ASSET_REV = '20261127-flows-setups';
  const here = (() => { try { const src = document.currentScript?.src; return src ? new URL(src) : null; } catch { return null; } })();
  const moduleBase = here ? new URL('./', here).href : new URL('/libraries/flows/', location.href).href;
  const moduleVersion = `${here?.searchParams.get('v') || ''}${here?.searchParams.get('v') ? '-' : ''}${ASSET_REV}`;
  /** Which family file renders a kind. A kind not listed here renders nothing (an older player meeting a newer kind). */
  const FAMILIES = { say: 'core', note: 'core', ask: 'core', choice: 'core', buttons: 'core', outcome: 'core', group: 'core', contact: 'records', project: 'records', action: 'actions', widget: 'widget', check: 'check', module: 'module' };
  const STYLE_FILES = { modal: 'modal', panel: 'panel', call_script: 'call-script', setup_sheet: 'setup-sheet', setup_agentic: 'setup-sheet' };
  /** What each surface plays when nothing else says (mirrors `SURFACE_DEFAULT_STYLE`, v1/flows/styles.ts). */
  const SURFACE_STYLE = { modal: 'modal', panel: 'panel', call: 'call_script', preview: 'panel', page: 'panel', setup: 'setup_sheet' };
  const loading = new Map();
  function loadScript(path){
    const url = `${moduleBase}${path}?v=${encodeURIComponent(moduleVersion)}`;
    if (!loading.has(url)) loading.set(url, new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = url; tag.async = true;
      tag.onload = () => resolve(); tag.onerror = () => { loading.delete(url); reject(new Error(L('load_failed', 'This flow could not be loaded.'))); };
      document.head.appendChild(tag);
    }));
    return loading.get(url);
  }
  const blocks = new Map(), styles = new Map();
  function registerBlock(kind, definition){ blocks.set(kind, definition); if (definition.css) addCss(`fm-flow-block-${kind}`, definition.css); }
  function registerStyle(id, definition){ styles.set(id, definition); if (definition.css) addCss(`fm-flow-style-${id}`, definition.css); }
  function addCss(id, text){
    if (document.getElementById(id)) return;
    const style = document.createElement('style'); style.id = id; style.textContent = text; document.head.appendChild(style);
  }
  const kindsOf = (list) => (list || []).flatMap((block) => [block.kind, ...kindsOf(block.blocks)]);
  function ensureBlocks(step){
    const families = [...new Set(kindsOf(step?.blocks).map((kind) => FAMILIES[kind]).filter(Boolean))].filter((family) => ![...blocks.keys()].some((kind) => FAMILIES[kind] === family));
    return Promise.all(families.map((family) => loadScript(`blocks/${family}.js`)));
  }
  function ensureStyle(id){
    if (styles.has(id)) return Promise.resolve(styles.get(id));
    return loadScript(`styles/${STYLE_FILES[id] || id}.js`).then(() => styles.get(id));
  }

  // ── The style catalog and presentation ───────────────────────────────────
  let library = null;
  /** Styles with their parameters and what they offer, and whether this person may edit flows (GET /flows/library, cached). */
  function flowLibrary(){
    if (!library) library = api('/flows/library').then((result) => ({ styles: Array.isArray(result?.styles) ? result.styles : [], can_edit: result?.can_edit === true }))
      .catch(() => { library = null; return { styles: [], can_edit: false }; });
    return library;
  }
  let presentationSource = null;
  const players = new Set();
  /** Where the organization's presentation overrides come from (edit mode's overlays): `(target) => presentation | null`. */
  function setPresentationSource(source){ presentationSource = typeof source === 'function' ? source : null; overrides.custom = !!presentationSource; players.forEach((player) => player.restyle()); }
  /**
   * The organization's published overrides (edit mode's `ui_overlays`, GET /v1/edit-mode/organizations/:orgId/overlays),
   * read once when the first flow mounts and again on the `ui_overlays.changed` platform event; a page that set its own
   * source keeps it.
   */
  const overrides = { org: '', values: {}, custom: false };
  function loadOverrides(){
    const org = orgId();
    if (!org || overrides.custom || overrides.org === org || !root.PlatformAPI?.request) return;
    overrides.org = org;
    const fetchAll = () => root.PlatformAPI.request(new URL(`/v1/edit-mode/organizations/${encodeURIComponent(org)}/overlays`, root.location.origin).href).then((answer) => {
      overrides.values = answer?.overlays && typeof answer.overlays === 'object' ? answer.overlays : {};
      if (!overrides.custom) { presentationSource = (target) => overrides.values[target]?.value || null; players.forEach((player) => player.restyle()); }
    }).catch(() => {});
    fetchAll();
    root.PlatformRealtime?.subscribe?.(org, 'ui_overlays.changed', () => fetchAll());
  }
  /** Edit mode's flat form (`{ style, size, ... }`) as a presentation (`{ id, params }`); the structured form passes through. */
  function presentationOf(value){
    if (!value || typeof value !== 'object') return null;
    if ('id' in value || 'params' in value || 'surfaces' in value) return value;
    const { style, ...params } = value;
    return { ...(style ? { id: style } : {}), params };
  }
  /** Mirrors `resolvePresentation` (v1/flows/styles.ts): layers weakest first, each with a per-surface override. */
  function resolvePresentation(surface, layers, instance, catalog){
    const byId = new Map((catalog || []).map((style) => [style.id, style]));
    let style = '', params = {};
    for (const layer of layers) {
      if (!layer) continue;
      for (const part of [layer, layer.surfaces?.[surface]]) {
        if (!part) continue;
        if (part.id && byId.has(part.id)) style = part.id;
        params = { ...params, ...(part.params || {}) };
      }
    }
    if (instance?.style && (byId.has(instance.style) || !byId.size)) { style = instance.style; params = { ...params, ...(instance.params || {}) }; }
    else if (!style || !byId.get(style)?.offers?.surfaces?.includes(surface)) style = SURFACE_STYLE[surface] || 'panel';
    const chosen = byId.get(style);
    const accepts = (param, value) => param.type === 'choice' ? (param.options || []).some((option) => option.value === value) : param.type === 'boolean' ? typeof value === 'boolean'
      : param.type === 'number' ? typeof value === 'number' && (param.min === undefined || value >= param.min) && (param.max === undefined || value <= param.max) : typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
    return { style, params: chosen ? Object.fromEntries((chosen.params || []).map((param) => [param.key, accepts(param, params[param.key]) ? params[param.key] : param.default])) : params };
  }

  // ── The shared card frame (the v1 look; modal, panel and call_script draw it) ─
  const css = `
.fmf{display:flex;flex-direction:column;gap:14px;min-width:0;color:#101828;font-size:14px}
.fmf-head{display:flex;align-items:center;gap:10px;min-width:0}
.fmf-head i.fmf-icon{width:32px;height:32px;border-radius:9px;display:grid;place-items:center;background:rgba(var(--primary-rgb,37,99,235),.1);color:var(--primary,#2563eb);flex:none}
.fmf-head h3{margin:0;font-size:16px;font-weight:900;letter-spacing:-.01em;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmf-head .fmf-who{margin-left:auto;color:#667085;font-size:12px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:45%}
.fmf-blocks{display:flex;flex-direction:column;gap:12px}
.fmf-b{display:contents}
.fmf-done{display:flex;flex-direction:column;gap:10px;align-items:flex-start}
.fmf-outcome{display:inline-flex;align-items:center;gap:8px;padding:6px 12px;border-radius:999px;font-weight:850;font-size:13px;color:#fff}
.fmf-foot{display:flex;gap:8px;justify-content:flex-end;align-items:center;flex-wrap:wrap;margin-top:4px}
.fmf-err{flex:1;color:#b42318;font-weight:750;font-size:12.5px}
.fmf-btn{display:inline-flex;align-items:center;gap:7px;height:38px;padding:0 15px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;font:inherit;font-weight:850;cursor:pointer}
.fmf-btn.primary{background:var(--primary,#2563eb);border-color:var(--primary,#2563eb);color:#fff}
.fmf-btn[disabled]{opacity:.55;cursor:default}
.fmf-loading{display:grid;place-items:center;min-height:120px;color:#98a2b3}
.fmf-preview-tag{align-self:flex-start;font-size:11px;font-weight:850;text-transform:uppercase;letter-spacing:.06em;color:#b54708;background:#fffaeb;border:1px solid #fedf89;border-radius:999px;padding:3px 9px}
.fmf-note{margin:0;display:flex;gap:8px;align-items:flex-start;color:#475467;font-weight:650;line-height:1.5;white-space:pre-wrap}
.fmf-note i{color:#98a2b3;margin-top:3px}
`;
  function ensureStyles(){ addCss('fm-flow-player-css', css); }

  /**
   * The card frame: icon and title, the step's blocks, then the footer with the error, Back and Next (or the end
   * buttons). `ctx`: { surface, kind, style, params, preview, flow, handlers: { back, next, button(kind, target), restart } }.
   */
  function cardFrame(host, ctx){
    let rootEl = null, last = null;
    const headHtml = (title, who) => ctx.params?.header === 'none' ? '' : `<div class="fmf-head"><i class="fas ${esc(ctx.flow?.icon || 'fa-diagram-project')} fmf-icon" aria-hidden="true"></i><h3>${esc(title)}</h3>${who ? `<span class="fmf-who">${esc(who)}</span>` : ''}</div>`;
    const attrs = () => `class="fmf" data-kind="${esc(ctx.kind)}" data-surface="${esc(ctx.surface)}" data-style="${esc(ctx.style)}"${Object.entries(ctx.params || {}).map(([key, value]) => ` data-${esc(key.replace(/_/g, '-'))}="${esc(value)}"`).join('')}`;
    const onClick = (event) => {
      if (!rootEl?.contains(event.target)) return;
      if (event.target.closest('.fmf-foot [data-next]')) return ctx.handlers.next();
      if (event.target.closest('.fmf-foot [data-back]')) return ctx.handlers.back();
      if (event.target.closest('.fmf-foot [data-restart]')) return ctx.handlers.restart();
      const button = event.target.closest('.fmf-foot [data-button]');
      if (button) ctx.handlers.button(button.dataset.button, button.dataset.target);
    };
    host.addEventListener('click', onClick);
    return {
      /** Puts a step on screen. `info`: { step, title, who, direction }. */
      show(stepEl, info){
        host.innerHTML = `<div ${attrs()} data-step="${esc(info.step.id)}">${ctx.preview ? `<span class="fmf-preview-tag">${esc(L('preview', 'Preview: nothing is saved'))}</span>` : ''}${headHtml(info.title, info.who)}
        <div class="fmf-blocks"></div>
        <div class="fmf-foot"></div></div>`;
        rootEl = host.firstElementChild;
        rootEl.querySelector('.fmf-blocks').replaceWith(stepEl);
        stepEl.classList.add('fmf-blocks');
        last = info;
      },
      /** Draws the footer: `{ canBack, error, busy, nextLabel, end: [{ kind, label, target }], previewEnd: { outcome } }`. */
      nav(state){
        const foot = rootEl?.querySelector('.fmf-foot');
        if (!foot) return;
        if (state.previewEnd) {
          const outcome = state.previewEnd.outcome;
          foot.innerHTML = `${outcome ? `<span class="fmf-outcome" style="background:${esc(outcome.color)}">${esc(outcome.label)}</span>` : `<span class="fmf-note">${esc(L('preview_end', 'The flow ends here.'))}</span>`}<button type="button" class="fmf-btn" data-restart>${esc(L('start_over', 'Start over'))}</button>`;
          return;
        }
        foot.innerHTML = `${state.error ? `<span class="fmf-err" role="alert">${esc(state.error)}</span>` : ''}
          ${state.canBack ? `<button type="button" class="fmf-btn" data-back><i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(L('back', 'Back'))}</button>` : ''}
          ${state.end ? state.end.map((button, index) => `<button type="button" class="fmf-btn ${index === 0 ? 'primary' : ''}" data-button="${esc(button.kind)}" data-target="${esc(button.target || '')}">${esc(button.label || L(button.kind, button.kind))}</button>`).join('')
            : `<button type="button" class="fmf-btn primary" data-next ${state.busy ? 'disabled' : ''}>${esc(state.nextLabel)}</button>`}`;
      },
      /** The end of a run with no end buttons: its outcome, "Done", and the records it found or made. */
      done(info){
        host.innerHTML = `<div ${attrs()} data-done>${headHtml(info.title, info.who)}<div class="fmf-done">${info.outcome ? `<span class="fmf-outcome" style="background:${esc(info.outcome.color || '#667085')}">${esc(info.outcome.label)}</span>` : ''}<p class="fmf-note"><i class="fas fa-circle-check" aria-hidden="true"></i><span>${esc(L('done', 'Done. Everything is saved.'))}</span></p></div>
          <div class="fmf-foot">${info.contact ? `<button type="button" class="fmf-btn" data-button="open_contact">${esc(L('open_contact', 'Open contact'))}</button>` : ''}${info.project ? `<button type="button" class="fmf-btn" data-button="open_project">${esc(L('open_project', 'Open project'))}</button>` : ''}<button type="button" class="fmf-btn primary" data-button="close">${esc(L('close', 'Close'))}</button></div></div>`;
        rootEl = host.firstElementChild;
      },
      title(text){ const h = rootEl?.querySelector('.fmf-head h3'); if (h) h.textContent = text; },
      agent(){ return null; },
      get root(){ return rootEl; },
      get last(){ return last; },
      destroy(){ host.removeEventListener('click', onClick); }
    };
  }

  /** Where the end-of-run buttons go. `open_project` and `open_contact` open the run's records. */
  function runButton(kind, target, view, handlers){
    if (kind === 'open_project' && view.project?.id) {
      handlers.close?.();
      if (root.FirstMateProjectWindows?.open) root.FirstMateProjectWindows.open(view.project.id); else root.Portal?.modules?.projects?.open?.(view.project.id);
    } else if (kind === 'open_contact' && view.contact?.id) {
      handlers.close?.();
      root.Portal?.modules?.contacts?.open?.({ id: view.contact.id, name: view.contact.name });
    } else if (kind === 'go_to' && target) {
      handlers.close?.();
      if (/^https?:\/\//.test(target)) root.open(target, '_blank', 'noopener'); else root.Portal?.navigation?.go?.(target);
    } else if (kind === 'start_flow' && target) { handlers.close?.(); open(target, { source: { kind: 'manual', ...(view.project?.id ? { project_id: view.project.id } : {}), ...(view.contact?.id ? { contact_id: view.contact.id } : {}) } }); }
    else if (kind === 'restart') handlers.restart?.();
    else handlers.close?.();
  }

  const COLLECTS = new Set(['ask', 'choice', 'widget']);
  const flat = (list) => (list || []).flatMap((block) => [block, ...flat(block.blocks)]);

  /**
   * Draws a run in `el`. With `definition` it plays a preview: the server says where each answer goes, nothing is
   * saved, records and actions are only described.
   */
  function mount(el, options = {}){
    ensureStyles();
    loadOverrides();
    let alive = true, view = null, busy = false, error = '', preview = null, frame = null, frameKey = '', mounted = [], generation = 0, draft = null, editable = null;
    const surface = options.surface || 'panel';
    const handlers = { close: options.onClose, restart: () => start() };
    el.innerHTML = '<div class="fmf-loading"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></div>';

    const flowOf = () => preview ? preview.flow : view?.flow || {};
    const flowId = () => clean(preview ? preview.definition.id || options.flowId : view?.run?.flow_id || options.flowId);
    const target = () => `flow:${flowId() || 'preview'}`;
    function presentation(catalog){
      const flow = flowOf(), kind = flow.kind || 'workflow';
      const source = (name) => { try { return presentationOf(presentationSource?.(name)); } catch { return null; } };
      // Edit mode's draft of a target is its whole value with the editor's changes: it replaces the published one.
      const editing = (name) => root.FirstMateEditables?.active ? presentationOf(root.FirstMateEditables.draftFor?.(name)) : null;
      const instance = options.style ? { style: options.style, params: options.styleParams || (options.hideHead ? { header: 'none' } : {}) } : null;
      const layers = [editing(`flows:${kind}`) || source(`flows:${kind}`), flow.style || null, editing(target()) || source(target()), draft, options.hideHead ? { params: { header: 'none' } } : null];
      return resolvePresentation(surface, layers, instance, catalog);
    }

    /** The values on screen now, by key: what a redraw in another style keeps. */
    function collect(){
      const answers = {};
      for (const entry of mounted) {
        const key = entry.block.key;
        if (!key || !COLLECTS.has(entry.block.kind)) continue;
        const value = entry.handle?.value?.();
        if (value !== undefined) answers[key] = value;
      }
      return answers;
    }
    function destroyBlocks(){ for (const entry of mounted) { try { entry.handle?.destroy?.(); } catch {} } mounted = []; }

    /** Mounts one block into its own box (`display: contents`, so the step's spacing is v1's). */
    function mountBlock(block, parent, step, values, collecting){
      const renderer = blocks.get(block.kind);
      const box = document.createElement('div');
      box.className = 'fmf-b'; box.dataset.kind = block.kind;
      parent.appendChild(box);
      if (!renderer) return;
      const ctx = {
        block, value: values[block.key], answers: values, preview: !!preview, kind: flowOf().kind, surface, audience: 'staff',
        context: { contact: view?.contact || null, project: view?.project || null, run: view?.run || null, flow: flowOf() },
        orgId: orgId(), L, esc,
        /** This choice is the only thing on the step to answer: picking it moves on at once (v1). */
        soleChoice: block.kind === 'choice' && collecting.length === 1 && collecting[0] === block,
        change(){ /* values are read on Next; a block may call this so a style can enable Next later */ },
        advance: () => advance(),
        mount: (child, container) => mountBlock(child, container, step, values, collecting)
      };
      const entry = { block, handle: null };
      mounted.push(entry);
      try { entry.handle = renderer.mount(box, ctx) || null; } catch (failure) { console.warn('[flows] block failed to draw', block.kind, failure); }
    }

    function nav(){
      if (!frame) return;
      const step = preview ? preview.step : view?.step;
      if (preview?.done) {
        const outcome = (preview.definition.outcomes || []).find((entry) => entry.id === preview.done);
        frame.nav({ previewEnd: { outcome: outcome || null } });
        return;
      }
      const finished = !preview && view?.run?.status !== 'open';
      const buttons = (step?.blocks || []).find((block) => block.kind === 'buttons');
      // The last step (its buttons) is the end: there is nothing to go back and change once the run has saved it.
      const canBack = !buttons && !finished && (preview ? preview.path.length > 0 : view?.can_back);
      frame.nav({ canBack, error, busy, end: buttons || finished ? (buttons?.buttons || []) : null,
        nextLabel: busy ? L('saving', 'Saving…') : preview ? L('next', 'Next') : L('continue', 'Continue') });
    }

    /** Draws the current step from the run: one owner per step change (a newer draw wins over an older one still loading). */
    async function draw(options2 = {}){
      if (!alive) return;
      const mine = ++generation;
      const step = preview ? preview.step : view?.step;
      if (!step) return;
      const lib = await flowLibrary();
      const chosen = presentation(lib.styles);
      await Promise.all([ensureStyle(chosen.style).catch(() => null), ensureBlocks(step).catch(() => null)]);
      if (!alive || mine !== generation) return;
      const style = styles.get(chosen.style) || styles.get(SURFACE_STYLE[surface]);
      const flow = flowOf(), kind = flow.kind;
      const key = JSON.stringify([chosen, kind]);
      if (!frame || key !== frameKey) {
        frame?.destroy?.();
        frame = style ? style.mount(el, { surface, kind, style: chosen.style, params: chosen.params, preview: !!preview, flow, window: options.window || null,
          handlers: { next: () => advance(), back: () => back(), restart: () => { preview = null; start(); }, button: (k, t) => view ? runButton(k, t, view, handlers) : handlers.close?.() } }) : null;
        frameKey = key;
        mark();
      }
      if (!frame) { el.innerHTML = `<p class="fmf-err" role="alert" style="padding:12px 0">${esc(L('load_failed', 'This flow could not be loaded.'))}</p>`; return; }
      const finished = !preview && view?.run?.status !== 'open';
      const buttons = (step.blocks || []).find((block) => block.kind === 'buttons');
      const who = [view?.contact?.name, view?.project?.title].filter(Boolean).join(' · ');
      const values = { ...(preview ? preview.answers : view?.run?.answers || {}), ...(options2.keep || {}) };
      destroyBlocks();
      if (finished && !buttons) {
        frame.done({ title: step.title || flow.name || '', who, outcome: view.outcome, contact: !!view.contact?.id, project: !!view.project?.id });
        editable?.changed?.();
        options.onDone?.(view);
        return;
      }
      const stepEl = document.createElement('div');
      const collecting = flat(step.blocks).filter((block) => COLLECTS.has(block.kind) && block.key);
      frame.show(stepEl, { step, title: step.title || flow.name || '', who, direction: options2.direction || 'jump' });
      for (const block of step.blocks || []) mountBlock(block, stepEl, step, values, collecting);
      nav();
      editable?.changed?.();
      if (buttons && view?.run?.status === 'open' && !preview) {
        // A step that only offers buttons ends the run as soon as it shows.
        advance(true);
      }
      if (buttons?.auto && !preview && finished) runButton(buttons.auto, '', view, handlers);
      el.querySelector('input,textarea')?.focus?.({ preventScroll: true });
    }

    async function start(){
      error = ''; busy = false;
      try {
        if (options.definition) {
          const definition = options.definition;
          preview = { definition, flow: definition, kind: definition.kind, path: [], answers: {}, step: null };
          await previewTo(null);
        } else if (options.runId) {
          view = await api(`/runs/${encodeURIComponent(options.runId)}`);
        } else {
          view = await api('/runs', { method: 'POST', body: { flow_id: options.flowId, source: options.source || { kind: surface === 'modal' ? 'new_menu' : 'manual' } } });
        }
        await draw();
      } catch (failure) {
        if (alive) el.innerHTML = `<p class="fmf-err" role="alert" style="padding:12px 0">${esc(failure?.message || L('load_failed', 'This flow could not be loaded.'))}</p>`;
      }
    }
    async function previewTo(stepId, answers = preview.answers){
      const result = await api('/flows/preview', { method: 'POST', body: { definition: preview.definition, ...(stepId ? { step_id: stepId } : {}), answers } });
      preview.step = result.step; preview.next = result.next;
    }

    async function advance(silent = false){
      if (busy) return;
      const step = preview ? preview.step : view.step;
      const answers = collect();
      busy = true; error = ''; if (!silent) nav();
      let moved = false;
      try {
        if (preview) {
          preview.answers = { ...preview.answers, ...answers };
          await previewTo(step.id, preview.answers);
          const next = preview.next || {};
          if (next.to) { preview.path.push(step.id); await previewTo(next.to); moved = true; }
          else { preview.done = next.outcome || 'end'; }
        } else {
          view = await api(`/runs/${encodeURIComponent(view.run.id)}/steps/${encodeURIComponent(step.id)}`, { method: 'POST', body: { answers, revision: view.run.revision } });
          moved = true;
          if (view.project?.id && !options.projectId) root.dispatchEvent(new CustomEvent('fm:flow-run:changed', { detail: { run_id: view.run.id, project_id: view.project.id, contact_id: view.contact?.id || '' } }));
        }
      } catch (failure) { error = clean(failure?.message) || L('failed', 'That didn’t save. Try again.'); }
      busy = false;
      // A failed save keeps the step and what was typed (focus back on the first field, as v1); a silent advance (a
      // step of end buttons) changes nothing on screen.
      if (error) { nav(); if (!el.contains(document.activeElement)) el.querySelector('input,textarea')?.focus?.({ preventScroll: true }); }
      else if (!silent && moved) await draw({ direction: 'forward' });
      else if (!silent) nav();
    }
    async function back(){
      if (busy) return;
      busy = true; error = '';
      try {
        if (preview) { const to = preview.path.pop(); preview.done = null; await previewTo(to); }
        else view = await api(`/runs/${encodeURIComponent(view.run.id)}/back`, { method: 'POST', body: {} });
      } catch (failure) { error = clean(failure?.message); }
      busy = false;
      if (error) nav(); else await draw({ direction: 'back' });
    }

    /** Edit mode: announce this flow, and redraw it in a draft presentation at the same step with the same answers. */
    function mark(){
      const surfaceEl = frame?.surfaceEl || options.window?.shell || el;
      surfaceEl.setAttribute('data-fm-flow-surface', '');
      surfaceEl.setAttribute('data-fm-editable', target());
      const registry = root.FirstMateEditables;
      if (!registry?.register || editable?.el === surfaceEl) return;
      editable?.unregister?.();
      const handle = registry.register(surfaceEl, {
        kind: 'flow', target: target(), label: ['em_flow', L('flow', 'Flow')],
        describe: () => describe(),
        preview: (value) => restyle(value === null ? null : presentationOf(value), true)
      });
      editable = handle ? { ...handle, el: surfaceEl } : null;
    }
    async function describe(){
      const lib = await flowLibrary();
      const chosen = presentation(lib.styles);
      const offered = lib.styles.filter((style) => style.offers?.surfaces?.includes(surface));
      const style = lib.styles.find((entry) => entry.id === chosen.style);
      return {
        kind: 'flow', flow_id: flowId(), flow_kind: flowOf().kind || 'workflow', surface,
        presentation: { style: chosen.style, ...chosen.params },
        parameters: [
          { key: 'style', label: ['flows_param_style', L('param_style', 'Style')], type: 'choice', options: offered.map((entry) => ({ value: entry.id, label: entry.label })) },
          ...(style?.params || []).map((param) => ({ key: param.key, label: param.label, type: param.type, ...(param.options ? { options: param.options } : {}), ...(param.min !== undefined ? { min: param.min } : {}), ...(param.max !== undefined ? { max: param.max } : {}) }))
        ],
        editable: { flow: lib.can_edit },
        hot_edit_id: clean(options.hotEditId || flowId())
      };
    }
    /** Redraws in the current presentation, keeping the step and what was typed. */
    async function restyle(value, isDraft){
      if (isDraft) draft = value || null;
      if (!frame || (!view && !preview)) return;
      const keep = collect();
      frameKey = '';
      await draw({ keep, direction: 'jump' });
    }
    const onEditables = () => { if (alive) restyle(draft, false); };
    root.FirstMateEditables?.on?.('change', onEditables);

    const player = { restyle: () => restyle(draft, false) };
    players.add(player);
    start();
    return {
      get view(){ return view; },
      get presentation(){ return frameKey ? JSON.parse(frameKey)[0] : null; },
      restyle: (value) => restyle(presentationOf(value), true),
      destroy(){
        alive = false; destroyBlocks(); frame?.destroy?.(); players.delete(player);
        root.FirstMateEditables?.off?.('change', onEditables); editable?.unregister?.();
        // A run closed before it ended is left open to resume from its project; nothing is lost.
      }
    };
  }

  /** A flow in its own window: the modal style's window, with the player inside it. */
  function open(flowId, options = {}){
    ensureStyles();
    const holder = { close: () => {}, modal: null };
    const ready = ensureStyle('modal').then((style) => {
      const win = style.window({ flowId, label: options.label || L('flow', 'Flow'), L, esc, onClose: () => player?.destroy?.() });
      let player = null;
      holder.close = win.close; holder.modal = win.modal;
      player = mount(win.body, { flowId, surface: 'modal', source: options.source, onClose: win.close, onDone: options.onDone, window: win });
      return holder;
    });
    holder.ready = ready;
    return holder;
  }

  function preview(el, definition, options = {}){ return mount(el, { ...options, definition, surface: 'preview' }); }

  /**
   * A run its host keeps (guided setups, docs/architecture/flows.md "Setups are flows"): guided experiences decide
   * whether, when and for whom a setup plays and keep its progress and events, so the host moves the run; the player
   * loads the style and every block family the flow uses (and the ones the style names in `blocks`), mounts the style's
   * frame and mounts each step's blocks into the box the frame gives it.
   *
   *   const played = await FirstMateFlows.host({ flow, style, params, surface, frame: { ...what the style's mount takes } });
   *   played.frame                                   // the style's frame
   *   played.mountStep(step, body, (block) => ctx)   // mounts the step's blocks; returns the handle (one block) or a list
   *
   * `draw(block)` (optional) says which blocks are drawn: a setup step's save (`action via: action`) is the host's and
   * draws nothing. Each block's ctx is `{ block, value, esc, L, ...context(block) }`.
   */
  async function host(options = {}){
    const flow = options.flow || {}, surface = options.surface || 'setup';
    const styleId = options.style || flow.style?.id || SURFACE_STYLE[surface] || 'panel';
    const style = await ensureStyle(styleId);
    if (!style) throw new Error(L('load_failed', 'This flow could not be loaded.'));
    const families = [...new Set([...(style.blocks || []), ...(flow.steps || []).flatMap((step) => kindsOf(step.blocks).map((kind) => FAMILIES[kind]))].filter(Boolean))];
    await Promise.all(families.map((family) => loadScript(`blocks/${family}.js`)));
    const params = { ...(flow.style?.id === styleId ? flow.style.params || {} : {}), ...(options.params || {}) };
    const frame = style.mount(options.container || null, { ...(options.frame || {}), surface, style: styleId, params, flow, L, esc });
    const draws = typeof options.draw === 'function' ? options.draw : () => true;
    return {
      frame, style: styleId, params,
      /** The renderer of a kind, for a host that needs to know a block's needs before mounting it (a module that fills). */
      renderer: (kind) => blocks.get(kind) || null,
      mountStep(step, body, context){
        const handles = [];
        for (const block of step?.blocks || []) {
          if (!draws(block)) continue;
          const renderer = blocks.get(block.kind);
          if (!renderer) continue;
          const ctx = { esc, L, block, value: undefined, ...(typeof context === 'function' ? context(block) : {}) };
          try { handles.push(renderer.mount(body, ctx) || {}); } catch (failure) { console.warn('[flows] block failed to draw', block.kind, failure); handles.push({}); }
        }
        return handles.length === 1 ? handles[0] : handles;
      }
    };
  }

  let menuCache = { org: '', at: 0, flows: [], pending: null };
  /** The flows the New menu offers this person (entry.new_menu), briefly cached. */
  function newMenu(options = {}){
    const org = orgId();
    if (!org || !root.PlatformAPI?.request) return Promise.resolve([]);
    if (!options.fresh && menuCache.org === org && Date.now() - menuCache.at < 60_000) return Promise.resolve(menuCache.flows);
    if (menuCache.pending && menuCache.org === org) return menuCache.pending;
    menuCache.org = org;
    menuCache.pending = api('/flows/new-menu').then((result) => { menuCache = { org, at: Date.now(), flows: Array.isArray(result?.flows) ? result.flows : [], pending: null }; return menuCache.flows; })
      .catch(() => { menuCache = { org, at: Date.now(), flows: [], pending: null }; return []; });
    return menuCache.pending;
  }
  const cachedMenu = () => menuCache.org === orgId() ? menuCache.flows : [];
  root.addEventListener('fm:flows:changed', () => { menuCache.at = 0; library = null; });

  root.FirstMateFlows = { mount, open, preview, host, newMenu, cachedMenu, api, registerBlock, registerStyle, setPresentationSource, resolvePresentation, presentationOf, frames: { card: cardFrame },
    /** A kind's renderer (`{ mount }`), or null; for the editor's previews and tests. */
    blockRenderer: (kind) => blocks.get(kind) || null,
    get blockKinds(){ return [...blocks.keys()]; }, get styleIds(){ return [...styles.keys()]; } };
})();
