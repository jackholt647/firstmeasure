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
 * surface's default (modal → modal, panel/preview → panel, call → stage). A style that does not offer the
 * surface is passed over.
 *
 *   FirstMateFlows.open(flowId, { label, source, style, projectId, subtitle, onChange, toast })
 *                                                             // a flow in its own window (New menu, CRM, project); a
 *                                                             // style with a window of its own (rail) draws it
 *
 * Blocks with `each` come from the server once per row (`instances`); consecutive ones are drawn together, one box per
 * row (closeout: a work order's Cancel the rest and its completion widget). A block placed `aside` goes beside them, one
 * placed `footer` into the style's footer note area. An `action` with `run: button` is pressed, not run on Next: it
 * shows in the style's footer (or in its row) and runs on the server while the step stays.
 *   FirstMateFlows.mount(el, { flowId | runId, surface, source, style, onDone, prefill, onAnswers })   // prefill: answers by key asked for ahead; onAnswers(answers): every change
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
  const ASSET_REV = '20261230-gp746';
  const here = (() => { try { const src = document.currentScript?.src; return src ? new URL(src) : null; } catch { return null; } })();
  const moduleBase = here ? new URL('./', here).href : new URL('/libraries/flows/', location.href).href;
  const moduleVersion = `${here?.searchParams.get('v') || ''}${here?.searchParams.get('v') ? '-' : ''}${ASSET_REV}`;
  /** Which family file renders a kind. A kind not listed here renders nothing (an older player meeting a newer kind). */
  const FAMILIES = { say: 'core', note: 'core', ask: 'core', choice: 'core', buttons: 'core', outcome: 'core', group: 'core', contact: 'records', project: 'records', action: 'actions', widget: 'widget', check: 'check', module: 'module',
    // Document flows (phase 4): the stepper's renderers under the block contract.
    measurements: 'documents', media: 'documents', piece_select: 'documents', line_items_review: 'documents', line_item_editor: 'documents',
    content_blocks: 'documents', payment_schedule: 'documents', review: 'documents', signature: 'documents', payment: 'documents',
    // Public flows (phase 3, website forms): the form's own blocks.
    contact_details: 'public', consent: 'public', appointment: 'public', property_measurement: 'public' };
  const STYLE_FILES = { modal: 'modal', panel: 'panel', call_script: 'call-script', stage: 'stage', rail: 'rail', setup_sheet: 'setup-sheet', setup_agentic: 'setup-sheet', document_stepper: 'document-stepper', booking_dialog: 'booking-dialog', event_editor: 'event-editor', public_page: 'public-page' };
  /** What each surface plays when nothing else says (mirrors `SURFACE_DEFAULT_STYLE`, v1/flows/styles.ts). */
  const SURFACE_STYLE = { modal: 'modal', panel: 'panel', call: 'stage', preview: 'panel', page: 'panel', setup: 'setup_sheet', document: 'document_stepper' };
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
    // A line that waits for an answer on its own step is shown by the platform's one condition contract.
    const waits = (list) => (list || []).some((block) => block.live_when || waits(block.blocks));
    return Promise.all([...families.map((family) => loadScript(`blocks/${family}.js`)), ...(waits(step?.blocks) && !root.FirstMateConditions ? [loadScript('../conditions/conditions.js').catch(() => null)] : [])]);
  }
  function ensureStyle(id){
    if (styles.has(id)) return Promise.resolve(styles.get(id));
    // A style may stand on a file of its own (the stage's cards): it is there before the style draws.
    return loadScript(`styles/${STYLE_FILES[id] || id}.js`).then(() => Promise.all((styles.get(id)?.needs || []).map(loadScript))).then(() => styles.get(id));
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
  /** Mirrors `concreteParams` (v1/flows/styles.ts): "preset" and missing values as the chosen preset's. */
  function concreteParams(style, params){
    if (!style?.presets) return { ...params };
    const chosen = String(params.preset ?? style.params?.find((param) => param.key === 'preset')?.default ?? '');
    const preset = style.presets[chosen] || Object.values(style.presets)[0] || {};
    return Object.fromEntries((style.params || []).map((param) => {
      const value = params[param.key];
      return [param.key, param.key !== 'preset' && (value === undefined || value === 'preset') && preset[param.key] !== undefined ? preset[param.key] : value ?? param.default];
    }));
  }
  /** Mirrors `presetGroups` (v1/flows/styles.ts): each preset's values by parameter group. */
  function presetGroups(style){
    if (!style?.presets) return null;
    return Object.fromEntries(Object.entries(style.presets).map(([name, values]) => {
      const groups = {};
      for (const param of style.params || []) if (param.group && values[param.key] !== undefined) (groups[param.group] ||= {})[param.key] = values[param.key];
      return [name, groups];
    }));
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
    // `size` (GP-332): an option, or a custom size of lengths (flows/styles.ts paramAccepts, SIZE_PARTS).
    const length = (v) => { const m = typeof v === 'string' && /^(\d{1,4}(?:\.\d{1,2})?)(px|%)$/.exec(v); return !!m && (m[2] === '%' ? m[1] >= 5 && m[1] <= 100 : m[1] >= 120 && m[1] <= 4000); };
    const customSize = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0 && Object.entries(v).every(([part, l]) => ['width', 'height', 'min_width', 'max_width', 'min_height', 'max_height'].includes(part) && length(l));
    const accepts = (param, value) => param.type === 'choice' ? (param.options || []).some((option) => option.value === value)
      : param.type === 'size' ? (param.options || []).some((option) => option.value === value) || customSize(value) : param.type === 'boolean' ? typeof value === 'boolean'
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
.fmf-b{display:contents}.fmf-b[hidden]{display:none!important}
.fmf-done{display:flex;flex-direction:column;gap:10px;align-items:flex-start}
.fmf-outcome{display:inline-flex;align-items:center;gap:8px;padding:6px 12px;border-radius:999px;font-weight:850;font-size:13px;color:#fff}
.fmf-foot{display:flex;gap:8px;justify-content:flex-end;align-items:center;flex-wrap:wrap;margin-top:4px}
.fmf-err{flex:1;color:#b42318;font-weight:750;font-size:12.5px}
.fmf-test{margin:0 0 12px;padding:8px 10px;border:1px dashed #b54708;border-radius:8px;background:#fffaeb;color:#7a2e0e;font-size:12.5px;line-height:1.4}
.fmf-test-pill{display:inline-block;margin-right:6px;padding:0 6px;border-radius:999px;border:1px dashed currentColor;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.02em}
.fmf-test ul{margin:6px 0 0;padding-left:18px}.fmf-test li{margin:2px 0}
.fmf-btn{display:inline-flex;align-items:center;gap:7px;height:38px;padding:0 15px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;font:inherit;font-weight:850;cursor:pointer}
.fmf-btn.primary{background:var(--primary,#2563eb);border-color:var(--primary,#2563eb);color:var(--on-primary,#fff)}
.fmf-btn[disabled]{opacity:.55;cursor:default}
.fmf-loading{display:grid;place-items:center;min-height:120px;color:#98a2b3}
.fmf-preview-tag{align-self:flex-start;font-size:11px;font-weight:850;text-transform:uppercase;letter-spacing:.06em;color:#b54708;background:#fffaeb;border:1px solid #fedf89;border-radius:999px;padding:3px 9px}
.fmf-note{margin:0;display:flex;gap:8px;align-items:flex-start;color:#475467;font-weight:650;line-height:1.5;white-space:pre-wrap}
.fmf-note i{color:#98a2b3;margin-top:3px}
`;
  function ensureStyles(){ addCss('fm-flow-player-css', css); }

  /**
   * A test run's note (edit-mode.md, "Test mode"): the run plays the newest version and every effect is a dry run on
   * the server; this says so and lists what would have happened so far, newest first.
   */
  function testNote(view, done){
    const note = document.createElement('div');
    note.className = 'fmf-test'; note.setAttribute('role', 'note'); note.dataset.fmrIgnore = ''; note.dataset.flowTest = '';
    const would = (view.test?.would || []).slice(-6).reverse();
    note.innerHTML = `<span class="fmf-test-pill">${esc(L('test_pill', 'Test'))}</span>${esc(done ? L('test_would', 'What it would have done:') : L('test_run', 'Test run: nothing is saved. Actions only show what they would do.'))}`
      + (would.length ? `<ul>${would.map((entry) => `<li>${esc(entry.summary || '')}</li>`).join('')}</ul>` : '');
    return note;
  }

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
        host.innerHTML = `<div ${attrs()} data-done>${headHtml(info.title, info.who)}<div class="fmf-done">${info.outcome ? `<span class="fmf-outcome" style="background:${esc(info.outcome.color || '#667085')}">${esc(info.outcome.label)}</span>` : ''}<p class="fmf-note"><i class="fas fa-circle-check" aria-hidden="true"></i><span>${esc(info.test ? L('test_done', 'Test run finished. Nothing was saved.') : L('done', 'Done. Everything is saved.'))}</span></p></div>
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
    } else if (kind === 'start_flow' && target) { handlers.close?.(); open(target, { source: { kind: 'manual', ...(view.project?.id ? { project_id: view.project.id } : {}), ...(view.contact?.id ? { contact_id: view.contact.id } : {}), ...(view.run?.test ? { test: true } : {}) } }); }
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
    let alive = true, view = null, busy = false, error = '', preview = null, frame = null, frameKey = '', mounted = [], generation = 0, draft = null, editable = null, footerActions = [];
    const surface = options.surface || 'panel';
    const handlers = { close: options.onClose, restart: () => start() };
    // A style's own window may show its own words while the run loads (the rail: "Checking the project…").
    if (!options.window?.ownLoading) el.innerHTML = '<div class="fmf-loading"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></div>';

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
    const typed = new Map();
    function collect(only){
      const answers = {};
      for (const entry of mounted) {
        if ((only && entry.step !== only) || entry.box?.hidden) continue;
        const key = entry.key || entry.block.key;
        if (!key || !COLLECTS.has(entry.block.kind)) continue;
        const value = entry.handle?.value?.();
        if (value === undefined) continue;
        // A block repeated by `each` answers per row.
        if (entry.row !== undefined) answers[key] = { ...(answers[key] || {}), [entry.row]: value };
        else answers[key] = value;
      }
      return answers;
    }
    function destroyBlocks(){ for (const entry of mounted) { try { entry.handle?.destroy?.(); } catch {} } mounted = []; footerActions = []; }

    /** Mounts one block into its own box (`display: contents`, so the step's spacing is v1's). */
    function mountBlock(block, parent, step, values, collecting, each = null){
      const renderer = blocks.get(block.kind);
      const box = document.createElement('div');
      box.className = 'fmf-b'; box.dataset.kind = block.kind; if (preview) box.dataset.block = block.id || ''; if (block.width) { box.dataset.width = block.width; parent.dataset.rows = ''; }
      if (each) box.dataset.row = each.row;
      parent.appendChild(box);
      if (!renderer) return;
      const key = each ? each.key : block.key;
      const ctx = {
        block, value: each ? (values[key] || {})[each.row] : values[block.key], answers: values, preview: !!preview, kind: flowOf().kind, surface, audience: 'staff',
        row: each ? each.row : undefined,
        context: { contact: view?.contact || null, project: view?.project || null, run: view?.run || null, flow: flowOf() },
        orgId: orgId(), L, esc,
        /** This choice is the only thing on the step to answer: picking it moves on at once (v1). */
        soleChoice: block.kind === 'choice' && collecting.length === 1 && collecting[0] === block,
        /** Values are read on Next; a change redraws the footer (a button that counts what is confirmed) and tells a
         *  host that follows the answers (`options.onAnswers`). */
        change(){ follow(); nav(); if (typeof options.onAnswers === 'function') { try { options.onAnswers({ ...(view?.run?.answers || {}), ...collect() }, view); } catch {} } },
        advance: () => advance(false, step.id),
        mount: (child, container) => mountBlock(child, container, step, values, collecting),
        /** What every block on the step holds now, by key (per row for `each`). */
        live: () => collect(),
        /** A button action of this step, in the style's footer: `{ id, label(), icon, tone, enabled(), press() }`. */
        footerAction: (action) => { footerActions.push(action); },
        /** Runs a `run: button` action on the server and stays on the step (`reason`, `row` for a repeated one). */
        run: (target, extra) => runAction(target, extra),
        /** Asks for a reason in the style's own dialog. */
        prompt: (spec) => frame?.prompt ? frame.prompt(spec) : Promise.resolve(clean(root.prompt?.(`${spec.title}\n\n${spec.body}`) || '')),
        /** Goes straight to a step the run knows (free navigation styles). */
        jump: (stepId) => jump(stepId),
        /** How the style marks a step ("F" in closeout's rail). */
        marker: (stepId) => clean(frame?.marker?.(stepId)) || String(Math.max(0, (view?.outline || []).findIndex((entry) => entry.id === stepId)) + 1),
        busy: () => busy
      };
      const entry = { block, handle: null, key, row: each ? each.row : undefined, step: step.id, box };
      mounted.push(entry);
      try { entry.handle = renderer.mount(box, ctx) || null; } catch (failure) { console.warn('[flows] block failed to draw', block.kind, failure); }
    }

    /** Shows each line that waits for an answer on its own step (`live_when`) while that answer says so. */
    function follow(){
      const waiting = mounted.filter((entry) => entry.block.live_when);
      // The answer that says where the step goes changes what can be seen coming.
      const by = cards().likelyBy?.key, way = by ? clean(collect()[by]) : ''; if (follow.way !== way) { const was = follow.way; follow.way = way; if (was !== undefined) frame?.changed?.(); }
      if (!waiting.length || !root.FirstMateConditions) return;
      let moved = false;
      // A line may wait for one that waits itself: once round more for each.
      for (let round = 0; round <= waiting.length; round++) {
        const answers = { ...(preview ? preview.answers : view?.run?.answers || {}) }; for (const entry of mounted) if (entry.key) delete answers[entry.key];
        const context = { answers: { ...answers, ...collect() } }; let turned = false;
        for (const entry of waiting) { const hidden = !root.FirstMateConditions.evaluate(entry.block.live_when, context); if (entry.box.hidden !== hidden) { entry.box.hidden = hidden; turned = moved = true; } }
        if (!turned) break;
      }
      if (moved) frame?.changed?.();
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
      frame.nav({ canBack, canNext: !buttons && !finished && !step?.hide_next, error, busy, end: buttons || finished ? (buttons?.buttons || []) : null, status: step?.status || '',
        actions: footerActions.map((action) => ({ id: action.id, label: action.label(), icon: action.icon, tone: action.tone, enabled: action.enabled(), press: action.press })),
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
          handlers: { next: () => advance(), back: () => back(), jump: (id) => jump(id), restart: () => { preview = null; start(); }, button: (k, t) => view ? runButton(k, t, view, handlers) : handlers.close?.() } }) : null;
        frameKey = key;
        mark();
      }
      if (!frame) { el.innerHTML = `<p class="fmf-err" role="alert" style="padding:12px 0">${esc(L('load_failed', 'This flow could not be loaded.'))}</p>`; return; }
      const finished = !preview && view?.run?.status !== 'open';
      const buttons = (step.blocks || []).find((block) => block.kind === 'buttons');
      const who = [view?.contact?.name, view?.project?.title].filter(Boolean).join(' · ');
      // `prefill` (answers asked for ahead: the assistant playing a flow) fills a block the run has not answered yet.
      const values = { ...(!preview && options.prefill && typeof options.prefill === 'object' ? options.prefill : {}), ...(preview ? preview.answers : view?.run?.answers || {}), ...(options2.keep || {}) };
      destroyBlocks();
      if (finished && !buttons) {
        // A test run's end says nothing was saved (the frame's own words), and lists what would have happened, if anything.
        frame.done({ title: step.title || flow.name || '', who, outcome: view.outcome, contact: !!view.contact?.id, project: !!view.project?.id, test: !!view?.run?.test, ...cards(), step, answers: values });
        if (view?.run?.test && view.test?.would?.length) el.appendChild(testNote(view, true));
        editable?.changed?.();
        options.onDone?.(view);
        return;
      }
      const stepEl = document.createElement('div');
      const collects = (one) => flat(one.blocks).filter((block) => COLLECTS.has(block.kind) && block.key), collecting = collects(step), around = cards();
      // A style that keeps every step on screen (the stage) gets back what was typed on this one before the person went elsewhere.
      if (frame.keeps && typed.has(step.id) && !finished) Object.assign(values, typed.get(step.id));
      const live = frame.whole && !finished ? around.ahead.map((one) => ({ step: one, el: document.createElement('div') })) : [];
      follow.way = undefined;
      frame.show(stepEl, { step, title: step.title || flow.name || '', who, direction: options2.direction || 'jump', outline: view?.outline || [...around.trail, step, ...around.ahead].map(({ id, title, icon }) => ({ id, title, ...(icon ? { icon } : {}) })), ...around, answers: values, live, answer: (key) => collect(step.id)[key],
        sole: collecting.length === 1 && collecting[0].kind === 'choice' && !live.length, answered: () => collect(step.id)[collecting[0]?.key] !== undefined,
        missing: () => mounted.filter((entry) => !entry.box?.hidden && entry.block.required && COLLECTS.has(entry.block.kind) && entry.row === undefined && entry.handle?.valid?.() === false).map((entry) => entry.box) });
      if (!preview && view?.run?.test) stepEl.appendChild(testNote(view, false));
      layout(step, stepEl, values, collecting);
      for (const one of live) { await ensureBlocks(one.step).catch(() => null); if (!alive || mine !== generation) return; layout(one.step, one.el, { ...values, ...(typed.get(one.step.id) || {}) }, collects(one.step)); }
      follow(); nav();
      editable?.changed?.();
      if (buttons && view?.run?.status === 'open' && !preview) {
        // A step that only offers buttons ends the run as soon as it shows.
        advance(true);
      }
      if (buttons?.auto && !preview && finished) runButton(buttons.auto, '', view, handlers);
      if (frame.autofocus !== false) el.querySelector('input,textarea')?.focus?.({ preventScroll: true });
    }

    /** The steps either side of this one, as the server reads them, for a style that shows them (the stage). */
    function cards(){
      if (!preview) { const ahead = view?.ahead || []; return { trail: view?.trail || [], ahead, likely: view?.likely || [], likelyBy: view?.likely_by || null, last: view?.last === true, lastAhead: view?.last_ahead === true }; }
      return { trail: preview.path.map((id) => preview.seen.get(id)).filter(Boolean), ahead: preview.ahead || [], likely: preview.likely || [], likelyBy: preview.likelyBy || null, last: preview.last === true, lastAhead: preview.lastAhead === true };
    }
    /** What is typed on the steps on screen stays with them while the person looks elsewhere. */
    function hold(){ if (frame?.keeps) for (const id of new Set(mounted.map((entry) => entry.step))) typed.set(id, collect(id)); }

    /**
     * Puts a step's blocks on screen: in order; consecutive blocks with `each` one box per row (`.fmf-row`); blocks
     * placed `aside` in a column beside those rows (`.fmf-split`); blocks placed `footer` in the style's footer note
     * area when it has one.
     */
    function layout(step, stepEl, values, collecting){
      const list = step.blocks || [];
      const footer = frame.footerSlot?.() || null;
      const asides = list.some((block) => block.place === 'aside');
      let split = null;
      const columns = () => {
        if (split) return split;
        const box = document.createElement('div'); box.className = 'fmf-split';
        const main = document.createElement('div'), aside = document.createElement('div');
        box.append(main, aside); stepEl.appendChild(box);
        return (split = { main, aside });
      };
      for (let index = 0; index < list.length;) {
        const block = list[index];
        if (block.place === 'footer' && footer) { mountBlock(block, footer, step, values, collecting); index += 1; continue; }
        if (block.place === 'aside') { const row = document.createElement('div'); row.className = 'fmf-row'; columns().aside.appendChild(row); mountBlock(block, row, step, values, collecting); index += 1; continue; }
        if (Array.isArray(block.instances)) {
          const run = [];
          while (index < list.length && Array.isArray(list[index].instances) && list[index].place !== 'footer') run.push(list[index++]);
          const keys = [];
          // Rows in the read's order (a member may skip a row by its `when`), then any the server sent without it.
          for (const member of run) for (const key of [...(member.each?.rows || []), ...member.instances.map((instance) => instance.key)]) if (!keys.includes(key) && run.some((entry) => entry.instances.some((instance) => instance.key === key))) keys.push(key);
          if (!keys.length) continue;
          const parent = asides ? columns().main : stepEl;
          for (const key of keys) {
            const row = document.createElement('div'); row.className = 'fmf-row'; row.dataset.row = key;
            parent.appendChild(row);
            for (const member of run) {
              const instance = member.instances.find((entry) => entry.key === key);
              if (instance) mountBlock({ ...instance.block, id: member.id }, row, step, values, collecting, { row: key, key: member.key });
            }
          }
          continue;
        }
        mountBlock(block, stepEl, step, values, collecting);
        index += 1;
      }
    }

    /** Presses a button action: the step's answers go with it, the run stays on the step (or `after` moves it). */
    async function runAction(block, extra = {}){
      if (busy || preview || !view) return;
      const step = view.step;
      busy = true; error = ''; nav();
      try {
        const result = await api(`/runs/${encodeURIComponent(view.run.id)}/steps/${encodeURIComponent(step.id)}/blocks/${encodeURIComponent(block.id)}`, { method: 'POST',
          body: { answers: collect(), revision: view.run.revision, ...(extra.reason ? { reason: extra.reason } : {}), ...(extra.row !== undefined ? { row: String(extra.row) } : {}) } });
        view = result;
        busy = false;
        const failed = Array.isArray(result.ran?.failed) ? result.ran.failed : [];
        if (!failed.length && block.after?.close) {
          handlers.close?.();
          if (block.after.toast) options.toast?.(block.after.toast.title, block.after.toast.body, true);
          options.onChange?.(view);
          return;
        }
        options.onChange?.(view);
        error = failed.join(' ');
        await draw({ direction: 'jump' });
      } catch (failure) {
        busy = false;
        error = clean(failure?.message) || L('failed', 'That didn’t save. Try again.');
        nav();
      }
    }
    /** Free navigation: straight to a step the run knows (never past a step that does something on leaving). */
    async function jump(stepId){
      if (busy) return;
      if (preview) {
        const at = preview.path.indexOf(stepId); if (at < 0) return;
        hold(); preview.path = preview.path.slice(0, at); preview.done = null;
        await previewTo(stepId).catch((failure) => { error = clean(failure?.message); });
        return draw({ direction: 'back' });
      }
      if (!view || stepId === view.step?.id) return;
      const earlier = (view.run?.path || []).includes(stepId);
      hold(); busy = true; error = '';
      try { view = await api(`/runs/${encodeURIComponent(view.run.id)}/jump`, { method: 'POST', body: { step_id: stepId, revision: view.run.revision } }); }
      catch (failure) { error = clean(failure?.message); }
      busy = false;
      if (error) nav(); else await draw({ direction: earlier ? 'back' : 'jump' });
    }

    async function start(){
      error = ''; busy = false; typed.clear();
      try {
        if (options.definition) {
          const definition = options.definition;
          preview = { definition, flow: definition, kind: definition.kind, path: [], seen: new Map(), answers: { ...(options.answers || {}) }, step: null };
          // The editor's style preview opens on the step being edited (`stepId`); a missing step falls back to the start.
          await previewTo(options.stepId && (definition.steps || []).some((entry) => entry.id === options.stepId) ? options.stepId : null);
        } else if (options.runId) {
          view = await api(`/runs/${encodeURIComponent(options.runId)}`);
        } else {
          view = await api('/runs', { method: 'POST', body: { flow_id: options.flowId, source: options.source || (options.projectId ? { kind: 'project', project_id: options.projectId } : { kind: surface === 'modal' ? 'new_menu' : 'manual' }) } });
        }
        await draw();
      } catch (failure) {
        if (alive) el.innerHTML = `<p class="fmf-err" role="alert" style="padding:12px 0">${esc(failure?.message || L('load_failed', 'This flow could not be loaded.'))}</p>`;
      }
    }
    async function previewTo(stepId, answers = preview.answers){
      const result = await api('/flows/preview', { method: 'POST', body: { definition: preview.definition, ...(stepId ? { step_id: stepId } : {}), answers } });
      preview.step = result.step; preview.next = result.next; preview.ahead = result.ahead || []; preview.likely = result.likely || []; preview.likelyBy = result.likely_by || null; preview.last = result.last === true; preview.lastAhead = result.last_ahead === true;
      preview.seen.set(result.step.id, result.step);
    }

    /**
     * Leaves the step with what is on it. A style with every step on screen (`whole`) leaves them one after another, up to
     * the one that asked (`upTo`: an answer that decides the way) or to the end, and stops where something is missing.
     */
    async function advance(silent = false, upTo = ''){
      if (busy) return;
      const live = [...new Set(mounted.map((entry) => entry.step))], first = (preview ? preview.step : view.step).id;
      const chain = frame?.whole && !silent ? [first, ...live.filter((id) => id !== first)].slice(0, upTo && live.includes(upTo) ? Math.max(1, [first, ...live.filter((id) => id !== first)].indexOf(upTo) + 1) : undefined) : [first];
      const held = new Map(chain.map((id) => [id, collect(live.length > 1 ? id : undefined)]));
      busy = true; error = ''; if (!silent) nav();
      if (frame?.whole) hold();
      let moved = false;
      try {
        for (const id of chain) {
          const step = preview ? preview.step : view.step, answers = held.get(id);
          // The way turned out to be another one than what is on screen: stop there and draw it.
          if (step.id !== id || (!preview && view.run.status !== 'open')) break;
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
          typed.delete(step.id);
        }
      } catch (failure) { error = clean(failure?.message) || L('failed', 'That didn’t save. Try again.'); }
      busy = false;
      // Left some steps before one refused: draw where the run is now, with its error.
      if (error && moved) { const said = error; await draw({ direction: 'forward' }); error = said; nav(); return; }
      // A failed save keeps the step and what was typed (focus back on the first field, as v1); a silent advance (a
      // step of end buttons) changes nothing on screen.
      if (error) { nav(); if (!el.contains(document.activeElement)) el.querySelector('input,textarea')?.focus?.({ preventScroll: true }); }
      else if (!silent && moved) await draw({ direction: 'forward' });
      else if (!silent) nav();
    }
    async function back(){
      if (busy) return;
      hold(); busy = true; error = '';
      try {
        if (preview) { const to = preview.path.pop(); preview.done = null; await previewTo(to); }
        else view = await api(`/runs/${encodeURIComponent(view.run.id)}/back`, { method: 'POST', body: {} });
      } catch (failure) { error = clean(failure?.message); }
      busy = false;
      if (error) nav(); else await draw({ direction: 'back' });
    }

    /** Edit mode: announce this flow, and redraw it in a draft presentation at the same step with the same answers. */
    function mark(){
      // An editor's own preview (the style picker) is not a flow on the page: edit mode leaves it alone.
      if (options.editable === false) return;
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
      // A host that chose the style (closeout opens in the rail's own window) plays only that one: the picker lists
      // only styles that would draw here, never one a choice would not change.
      const offered = lib.styles.filter((style) => options.style ? style.id === options.style : style.offers?.surfaces?.includes(surface));
      const style = lib.styles.find((entry) => entry.id === chosen.style);
      return {
        kind: 'flow', flow_id: flowId(), flow_kind: flowOf().kind || 'workflow', surface,
        presentation: { style: chosen.style, ...chosen.params },
        // Each preset's full value set (from the style's declaration) and every parameter as the concrete value drawn
        // now: edit mode shows these and writes all of a preset's values when one is chosen.
        presets: style?.presets || null,
        resolved: { style: chosen.style, ...concreteParams(style, chosen.params) },
        // The same values split by group (steps, window), for "Reset to preset" on one group.
        preset_groups: presetGroups(style),
        parameters: [
          { key: 'style', label: ['flows_param_style', L('param_style', 'Style')], type: 'choice', options: offered.map((entry) => ({ value: entry.id, label: entry.label })) },
          ...(style?.params || []).map((param) => ({ key: param.key, label: param.label, type: param.type, ...(param.group ? { group: param.group } : {}), ...(param.options ? { options: param.options } : {}), ...(param.min !== undefined ? { min: param.min } : {}), ...(param.max !== undefined ? { max: param.max } : {}) }))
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

    /**
     * The flow was saved in an editor (edit mode's "Edit flow"): a run on screen is moved to the new published version
     * (`POST flows/:id/push`, refused by the server to anyone who may not edit flows, and never for a run on a step the
     * new version lacks) and redrawn at its step with what was typed. A preview is redrawn from `definition` if given.
     */
    async function reload(definition){
      if (!alive) return;
      const keep = collect();
      if (preview && definition) { preview.definition = definition; preview.flow = definition; await previewTo(preview.step?.id || null).catch(() => {}); }
      else if (view?.run?.id && view.run.status === 'open') {
        try {
          await api(`/flows/${encodeURIComponent(view.run.flow_id)}/push`, { method: 'POST', body: { run_ids: [view.run.id] } });
          view = await api(`/runs/${encodeURIComponent(view.run.id)}`);
        } catch (failure) { console.warn('[flows] the saved flow could not be pushed to this run', failure); return; }
      } else return;
      frameKey = '';
      await draw({ keep, direction: 'jump' });
    }
    const player = { restyle: () => restyle(draft, false), flowId, reload };
    players.add(player);
    start();
    return {
      get view(){ return view; },
      get presentation(){ return frameKey ? JSON.parse(frameKey)[0] : null; },
      restyle: (value) => restyle(presentationOf(value), true),
      reload,
      destroy(){
        alive = false; destroyBlocks(); frame?.destroy?.(); players.delete(player);
        root.FirstMateEditables?.off?.('change', onEditables); editable?.unregister?.();
        // A run closed before it ended is left open to resume from its project; nothing is lost. A flow that does not
        // resume (closeout starts from its checks each time) is abandoned instead.
        if (view?.run?.status === 'open' && view.flow?.resume === false) api(`/runs/${encodeURIComponent(view.run.id)}/abandon`, { method: 'POST', body: {} }).catch(() => {});
      }
    };
  }

  /**
   * A flow in its own window: the modal style's window, or the window of the style named in `options.style` when it
   * has one (the rail), with the player inside it. `projectId` starts the run on that project; `onChange(view)` is
   * called after a button action ran (the host refreshes what it shows); `toast(title, body, ok)` shows an action's toast.
   */
  function open(flowId, options = {}){
    ensureStyles();
    const holder = { close: () => {}, modal: null, player: null };
    // Which window: the style the host names, else the one the flow resolves to on this surface (its own `style`, the
    // organization's overrides), so a flow saved in the rail (new workflows are, decision 20) opens in the rail's window.
    const which = options.style ? Promise.resolve({ style: options.style, params: options.styleParams || {} }) : (async () => {
      loadOverrides();
      const [lib, answer] = await Promise.all([flowLibrary(), api(`/flows/${encodeURIComponent(flowId)}`)]);
      const flow = answer?.flow?.definition || {}, kind = flow.kind || 'workflow';
      const source = (name) => { try { return presentationOf(presentationSource?.(name)); } catch { return null; } };
      const editing = (name) => root.FirstMateEditables?.active ? presentationOf(root.FirstMateEditables.draftFor?.(name)) : null;
      return resolvePresentation('modal', [editing(`flows:${kind}`) || source(`flows:${kind}`), flow.style || null, editing(`flow:${flowId}`) || source(`flow:${flowId}`)], null, lib.styles);
    })().catch(() => ({ style: 'modal', params: {} }));
    const ready = which.then((resolved) => ensureStyle(resolved.style).catch(() => null).then(async (chosen) => {
      const style = chosen?.window ? chosen : await ensureStyle('modal');
      const styleId = chosen?.window ? resolved.style : undefined, styleParams = options.style ? options.styleParams : chosen?.window ? resolved.params : undefined;
      let player = null;
      const win = style.window({ flowId, label: options.label || L('flow', 'Flow'), subtitle: options.subtitle || '', icon: options.icon || '', params: styleParams || {}, L, esc, onClose: () => player?.destroy?.() });
      holder.close = win.close; holder.modal = win.modal;
      player = mount(win.body, { flowId, surface: 'modal', source: options.source, projectId: options.projectId, style: styleId, styleParams: options.style ? options.styleParams : undefined,
        onClose: win.close, onDone: options.onDone, onChange: options.onChange, toast: options.toast, prefill: options.prefill, onAnswers: options.onAnswers, window: { ...win, ownLoading: chosen?.window ? true : false } });
      holder.player = player;
      return holder;
    }));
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
    // A style that plays through a library of its own (the document stepper) says when it is ready.
    if (typeof style.ready === 'function') await style.ready();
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
  /** Redraws every flow on screen that plays `flowId` from its newly saved version (see each player's `reload`). */
  function reloadFlow(flowId, definition){
    const id = clean(flowId);
    return Promise.all([...players].filter((player) => id && player.flowId() === id).map((player) => player.reload(definition || null)));
  }

  root.FirstMateFlows = { mount, open, preview, reloadFlow, host, newMenu, cachedMenu, api, registerBlock, registerStyle, setPresentationSource, resolvePresentation, presentationOf, frames: { card: cardFrame },
    /** A style already loaded (by `host`), for a host that draws its frame again without waiting (the appointment editor). */
    styleOf: (id) => styles.get(id) || null,
    /** Shared helpers for block and style modules. */
    util: { esc, L, clean },
    /** A kind's renderer (`{ mount }`), or null; for the editor's previews and tests. */
    blockRenderer: (kind) => blocks.get(kind) || null,
    /** For a host that draws a step's blocks itself (an agentic flow's step widget, GP-321): the player's CSS and the
     *  block families the step uses, loaded; then each block mounts with `blockRenderer(kind).mount(el, ctx)`. */
    prepareStep: (step) => { ensureStyles(); return ensureBlocks(step); },
    get blockKinds(){ return [...blocks.keys()]; }, get styleIds(){ return [...styles.keys()]; } };
})();
