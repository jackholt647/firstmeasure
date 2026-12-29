/* public/libraries/doc-workflow/firstmate-doc-workflow.js
 * The document engine's workflow RUNTIME (contracts §8, tiers spec §4.2).
 *
 * One shared stepper that renders a workflow definition
 *   { schema_version, name, contract:{params,outputs},
 *     steps:[{ id, title, when?, audience?, items:[{ kind, writes, ... }] }],
 *     audiences:{ internal:{...}, customer:{ theme, hide_steps } } }
 * against a document instance's params/outputs. The host owns persistence:
 * every item write goes through onWrite(path, value) ("params.x" /
 * "outputs.y") exactly like the Data panel PATCHes the instance.
 *
 * Mounts in: the project Documents tab (audience "internal"), the customer
 * portal (audience "customer", portal-skinned), the studio test pane.
 *
 *   FMDocWorkflow.mount(container, {
 *     workflow, audience, state:{params,outputs,current_step,completed_steps},
 *     contract, onWrite(path,value), onStepState(state), onComplete(),
 *     preview:{ resolve():Promise<resolved>, mount(el,resolved)?, pinned? },  pinned: always shown, sharing the space
 *       after the step list equally with the questions until dragged (its own remembered width), stacked below when
 *       narrow, with no Preview toggle or hide button; collapsible: stacked (narrow), the pinned preview folds to its
 *       bar, which opens and closes it. It starts folded and opens by itself on the review step (a step with a
 *       `review` item, else the last step).
 *     onStepTitle({ id, title, index, count })?  the host shows the step's title in its own bar: on a phone the
 *       workflow leaves its own step title out
 *     phoneSteps: 'bottom'?  on a phone the step numbers sit in one row at the bottom, under the preview
 *     onBackFromFirst()?  the host has a page before the first step (the Operations setup's choice): the first step
 *       shows Previous too, and it calls this
 *     footer: false?  the host has its own buttons (the Finances invoice dialog, GP-104): no Previous/Next bar; the host
 *       checks the step with handle.validate() and finishes it itself
 *     footer: Element?  the host's footer (a guided setup sheet's; flows phase 2, "Host footer"): the bar's controls
 *       (Previous, the note, the deliverables, Next/finish) are drawn there instead, with their own listeners; it is
 *       emptied on destroy
 *   workflow.layout: 'pages' (default: this stepper) | 'cards' | 'long' | 'focus': the steps on the stage the other
 *     workflows play on (libraries/flows/stage.js, loaded when a workflow asks for it; docs/architecture/flows.md,
 *     "Layouts"). The same items, writes, preview, footer options and handle; only how the steps are laid out differs.
 *   A workflow of one step has no step list (GP-104): the step is the whole page beside its preview.
 *     services:{ pricebook, pieceCatalog, generateScopeItems, media }, scope:{...extra}, theme,
 *     document:{ id, type }?  the document this fills; announced with `fm:doc-workflow:opened` (guided experiences)
 *   }) -> { destroy, goTo(stepId), back(), position(), refresh(state), validate() }
 *
 *   FMDocWorkflow.registerKind(kind, renderer(el, ctx) -> { validate?, destroy? })
 *
 * Styles self-inject (style#fmdw-styles, fmdw- prefix) and follow the visual
 * language of documents.css / customer_portal.css. No hard dependency on any
 * other engine library: FMDocModel powers `when` conditions, FMDocRenderer
 * powers the live preview, FMDocWidgets powers signature/payment — each
 * degrades cleanly when absent.
 */
(function(){
  const root = typeof window !== 'undefined' ? window : globalThis;

  // ------------------------------------------------------------- utilities
  function cleanText(value){ return String(value ?? '').trim(); }
  function esc(value){
    return String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
  }
  function clone(value){
    try { return structuredClone(value); } catch (e) {
      try { return JSON.parse(JSON.stringify(value ?? null)); } catch (e2) { return value; }
    }
  }
  function obj(value){ return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  function arr(value){ return Array.isArray(value) ? value : []; }
  // Info tips are drawn by the page's shared tooltip (PlatformUI) when it has one: it sits in the top layer, above
  // every pane, overlay and scroller (GP-561: the CSS bubble was cut off by a scrolling pane in the agentic overlay).
  // The CSS bubble stays only for pages without PlatformUI.
  function sharedTips(){ const ui = root.PlatformUI; return ui && typeof ui.showTooltip === 'function' ? ui : null; }
  function tipAttrs(text){ return ` data-fmdw-tip="${esc(text)}"${sharedTips() ? ` data-fm-tooltip="${esc(text)}"` : ''}`; }
  let tipTapsBound = false;
  // Touch has no hover and the shared tooltip ignores the focus a tap gives, so a tap on a tip shows it.
  function bindTipTaps(){
    if (tipTapsBound || typeof document === 'undefined') return;
    tipTapsBound = true;
    document.addEventListener('click', (event) => {
      const tip = event.target?.closest?.('.fmdw-step-info[data-fm-tooltip]');
      if (tip) sharedTips()?.showTooltip(tip, { force: true });
    }, true);
  }
  function firstText(...values){
    for (const value of values) { const text = cleanText(value); if (text) return text; }
    return '';
  }
  let uidCounter = 0;
  function uid(prefix){ return `${prefix}_${Date.now().toString(36)}${(++uidCounter).toString(36)}${Math.random().toString(36).slice(2, 6)}`; }
  function moneyFromCents(cents){
    return (Number(cents || 0) / 100).toLocaleString((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), { style: 'currency', currency: 'USD' });
  }
  function moneyFromDollars(dollars){
    return (Number(dollars || 0)).toLocaleString((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), { style: 'currency', currency: 'USD' });
  }
  function prettyKey(key){
    return cleanText(key).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
  function isEmptyValue(value){
    if (value === null || value === undefined) return true;
    if (typeof value === 'string') return cleanText(value) === '';
    if (Array.isArray(value)) return value.length === 0;
    if (typeof value === 'object') return Object.keys(value).length === 0;
    return false; // numbers (incl. 0) and booleans (incl. false) count as answered
  }
  function getPath(source, path){
    const parts = cleanText(path).split('.').filter(Boolean);
    let cursor = source;
    for (const part of parts) {
      if (cursor === null || cursor === undefined) return undefined;
      cursor = cursor[part];
    }
    return cursor;
  }
  function setPath(target, path, value){
    const parts = cleanText(path).split('.').filter(Boolean);
    if (!parts.length) return;
    let cursor = target;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (cursor[parts[i]] === null || typeof cursor[parts[i]] !== 'object') cursor[parts[i]] = {};
      cursor = cursor[parts[i]];
    }
    cursor[parts[parts.length - 1]] = value;
  }

  // ------------------------------------------------- expression evaluation
  // `when` conditions, options_from, and prefill use the SAME expression
  // language as documents (FMDocModel). Missing model → conditions pass,
  // expressions resolve to undefined (never crash the stepper).
  function evalExpr(raw, scope){
    const model = root.FMDocModel;
    if (raw === null || raw === undefined) return undefined;
    if (typeof raw !== 'string') return raw;
    const text = raw.trim();
    if (!text) return undefined;
    if (!model) return undefined;
    try {
      if (typeof model.hasInterpolation === 'function' && model.hasInterpolation(text) && typeof model.interpolate === 'function') {
        return model.interpolate(text, scope || {});
      }
      if (typeof model.evaluateSafe === 'function') return model.evaluateSafe(text, scope || {}, undefined);
    } catch (e) { /* defensive */ }
    return undefined;
  }
  function whenPasses(when, scope){
    const text = cleanText(when);
    if (!text) return true;
    if (!root.FMDocModel) return true; // no evaluator — never hide content
    const value = evalExpr(text, scope);
    if (value === undefined || value === '') return false;
    return !!value;
  }

  // ------------------------------------------------------------ audiences
  const DEFAULT_STEP_AUDIENCE = ['internal'];
  function stepAudiences(step){
    const list = arr(step.audience).map(cleanText).filter(Boolean);
    return list.length ? list : DEFAULT_STEP_AUDIENCE;
  }
  function stepVisibleFor(step, audience, workflow){
    if (!stepAudiences(step).includes(audience)) return false;
    const hidden = arr(obj(obj(workflow.audiences)[audience]).hide_steps).map(cleanText);
    if (hidden.includes(cleanText(step.id))) return false;
    return true;
  }
  function itemVisibleFor(item, audience){
    if (audience === 'customer' && cleanText(item.kind) === 'note') return false; // written for whoever plays it
    const list = arr(item.audience).map(cleanText).filter(Boolean);
    if (!list.length) return true; // inherits the step's audience
    return list.includes(audience);
  }

  /**
   * The pages in the order they are met (docs/architecture/flows.md, "One editor"): from the start, each page goes where
   * its answers, its rules or its `next` say, and otherwise on to the page after it. A workflow that says none of this
   * plays its pages in their order. `entries`: [{ id, next, start, shown, passes, routes: [{ writes, options }] }].
   */
  function pathOf(entries, start, scope){
    const routed = (entry) => entry.next !== undefined || entry.routes.length > 0;
    const at = new Map(entries.map((entry, index) => [entry.id, index]));
    if (!at.has(cleanText(start)) && !entries.some(routed)) return entries.filter((entry) => entry.shown);
    const read = (path) => cleanText(path).split('.').filter(Boolean).reduce((value, key) => value === null || value === undefined ? undefined : value[key], scope);
    const told = (entry) => {
      // A page skipped by its condition answered nothing; one another person fills in still decides.
      for (const route of entry.passes ? entry.routes : []) {
        const raw = read(route.writes), answer = cleanText(raw && typeof raw === 'object' ? (raw.value ?? raw.id) : raw);
        const picked = answer && route.options.map(obj).find((option) => [option.value, option.id, option.label].some((value) => cleanText(value) === answer));
        if (picked && (cleanText(picked.to) || cleanText(picked.outcome))) return cleanText(picked.to) || null;
      }
      if (!entry.next || typeof entry.next !== 'object') return entry.next;
      const branch = arr(entry.next.branches).map(obj).find((rule) => cleanText(rule.when) && whenPasses(rule.when, scope));
      return branch ? branch.to : entry.next.otherwise;
    };
    const path = [], met = new Set();
    let index = at.has(cleanText(start)) ? at.get(cleanText(start)) : 0;
    while (index >= 0 && index < entries.length && !met.has(index)) {
      met.add(index);
      const entry = entries[index], to = told(entry);
      if (entry.shown) path.push(entry);
      index = to === undefined ? index + 1 : !to || to === '$finish' ? -1 : at.has(to) ? at.get(to) : index + 1;
    }
    return path;
  }
  /** The questions of a page whose answer decides where it goes. */
  const routesOf = (items) => items.map(obj).filter((item) => arr(item.options).some((option) => cleanText(obj(option).to) || cleanText(obj(option).outcome))).map((item) => ({ writes: item.writes, options: arr(item.options) }));

  /** A stored workflow's pages in the order these answers lead through them. `seen(step)`: the pages this person plays. */
  function workflowPath(workflow, scope, seen){
    const entries = arr(workflow.steps).map(obj).filter((step) => cleanText(step.id)).map((step) => {
      const passes = whenPasses(step.when, scope);
      return { step, id: cleanText(step.id), next: step.next, passes, shown: passes && (!seen || seen(step)), routes: routesOf([...arr(step.sections).map(obj).flatMap((section) => arr(section.items)), ...arr(step.items)]) };
    });
    return pathOf(entries, workflow.start, scope).map((entry) => entry.step);
  }

  // ------------------------------------------------------- options helpers
  function normalizeOption(option){
    if (option === null || option === undefined) return null;
    if (typeof option !== 'object') {
      const value = cleanText(option);
      return value ? { value, label: prettyKey(value) } : null;
    }
    const value = firstText(option.value, option.id, option.key, option.name);
    if (!value && option.label === undefined) return null;
    return {
      value: value || cleanText(option.label),
      label: firstText(option.label, option.name, option.display_name, value),
      description: cleanText(option.description),
      image: firstText(option.image, option.image_url, option.thumbnail, option.thumb_url),
      media_id: firstText(option.media_id, option.mediaId),
      icon: firstText(option.icon),
      price_cents: Number.isFinite(Number(option.price_cents)) ? Number(option.price_cents)
        : (Number.isFinite(Number(option.unit_price)) ? Math.round(Number(option.unit_price) * 100) : null)
    };
  }
  /** item.options, or options_from (expression / pricebook sugar), or []. */
  function resolveOptions(item, scope, services){
    const direct = arr(item.options).map(normalizeOption).filter(Boolean);
    if (direct.length) return direct;
    const from = cleanText(item.options_from || item.optionsFrom || item.source);
    if (!from) return [];
    // pricebook.category('shingles') sugar — resolvable client-side.
    const pbMatch = from.match(/pricebook\.category\(\s*['"]([^'"]+)['"]\s*\)/);
    if (pbMatch) {
      const category = pbMatch[1];
      const pricebook = obj(services).pricebook;
      try {
        const items = arr(
          (typeof pricebook?.category === 'function' && pricebook.category(category))
          || arr(obj(typeof pricebook?.getState === 'function' ? pricebook.getState() : null).items)
            .filter((entry) => cleanText(obj(entry).category) === category)
        );
        const mapped = items.map(normalizeOption).filter(Boolean);
        if (mapped.length) return mapped;
      } catch (e) { /* fall through */ }
    }
    const evaluated = evalExpr(from, scope);
    return arr(evaluated).map(normalizeOption).filter(Boolean);
  }

  // ---------------------------------------------------- scope item helpers
  // Line items keep EXACTLY the proposal builder's editable.scope.root_items
  // item shape so the server's doc.line_items resolver understands them.
  function makeScopeItem(overrides){
    return {
      id: uid('scope'),
      type: 'scope_item',
      pricebook_ref: {},
      name: '',
      display_name: '',
      description: '',
      unit: 'ea',
      quantity: '1',
      unit_price: 0,
      base_price: 0,
      included: false,
      price_driving: true,
      selection: { mode: 'always', selected: true },
      variations: [],
      children: [],
      ...obj(overrides)
    };
  }
  function normalizeScopeItem(item){
    const source = obj(item);
    return {
      ...makeScopeItem(),
      ...source,
      id: firstText(source.id, uid('scope')),
      type: firstText(source.type, 'scope_item'),
      name: firstText(source.name, source.display_name, 'Line item'),
      quantity: String(source.quantity ?? '1'),
      unit_price: Number(source.unit_price ?? source.unitPrice ?? source.base_price ?? source.basePrice ?? source.amount ?? 0) || 0,
      base_price: Number(source.base_price ?? source.basePrice ?? source.unit_price ?? 0) || 0,
      children: arr(source.children).map(normalizeScopeItem)
    };
  }
  /** Mirrors proposals/scope.ts: fixed lines always count; choice and
   *  optional lines count only while selected. "Included" hides a line's
   *  price on a package proposal but the line still adds to the total. */
  function scopeItemSelected(item){
    const selection = obj(obj(item).selection);
    if (cleanText(selection.mode || 'fixed') === 'fixed') return true;
    return selection.selected === true;
  }
  function scopeItemOwnAmount(item){
    const line = obj(item);
    if (!scopeItemSelected(line) || line.price_driving === false) return 0;
    return Math.max(0, Number(line.quantity || 0) || 0) * (Number(line.unit_price || 0) || 0);
  }
  function scopeItemAmount(item){
    if (!scopeItemSelected(item)) return 0;
    return scopeItemOwnAmount(item) + arr(obj(item).children).reduce((sum, child) => sum + scopeItemAmount(child), 0);
  }
  /** What a line and the lines under it cost when it is the one chosen: the
   *  price of a whole option (Good / Better / Best), selected or not. */
  function scopeItemAmountIfSelected(item){
    const line = obj(item);
    return scopeItemAmount({ ...line, selection: { ...obj(line.selection), selected: true } });
  }
  function scopeItemsTotal(items){
    return arr(items).reduce((sum, item) => sum + scopeItemAmount(item), 0);
  }
  function countScopeItems(items){
    let count = 0;
    const walk = (list) => arr(list).forEach((item) => { count += 1; walk(obj(item).children); });
    walk(items);
    return count;
  }
  /** Measurement keys referenced by scope-item pricing formulas. */
  function scopeMeasurementKeys(items){
    const keys = new Set();
    const pricebook = root.FirstMatePricebook;
    const addFromConfig = (config) => {
      arr(obj(config).tokens).forEach((raw) => {
        const token = obj(raw);
        if (cleanText(token.type) === 'measurement' && cleanText(token.value)) keys.add(cleanText(token.value));
      });
    };
    const walk = (list) => arr(list).forEach((raw) => {
      const item = obj(raw);
      addFromConfig(item.formula_config || item.formulaConfig);
      arr(item.variations).forEach((variation) => addFromConfig(obj(variation).formula_config || obj(variation).formulaConfig));
      const ref = obj(item.pricebook_ref);
      const refId = firstText(ref.item_id, ref.catalog_item_id, ref.id);
      if (refId && typeof pricebook?.getItem === 'function') {
        try {
          const pbItem = obj(pricebook.getItem(refId));
          addFromConfig(pbItem.formula_config || pbItem.formulaConfig);
        } catch (e) { /* pricebook not hydrated */ }
      }
      walk(item.children);
    });
    walk(items);
    return [...keys];
  }
  /** Measurement keys declared by the piece selection (piece_select writes
   *  them to params.measurement_requirements after derivation). */
  function requiredMeasurementKeys(sc){
    return arr(getPath(sc, 'params.measurement_requirements')).map(cleanText).filter(Boolean);
  }
  /** True when an item already holds a complete answer — used by the
   *  step-level `auto_skip_when_complete` flag. Measurements items driven by
   *  scope formulas count as complete when EVERY formula-derived key has a
   *  value (vacuously true when the scope needs no measurements). */
  function itemAnswered(item, sc){
    const source = obj(item);
    const value = getPath(sc, cleanText(source.writes));
    if (cleanText(source.kind) === 'measurements') {
      const from = cleanText(source.fields_from || source.fieldsFrom);
      let needed = null;
      if (from === 'scope_items_formulas') needed = scopeMeasurementKeys(arr(getPath(sc, 'params.scope_items')));
      else if (from === 'measurement_requirements' || from === 'piece_selection') needed = requiredMeasurementKeys(sc);
      if (needed) {
        const current = obj(value);
        return needed.every((key) => !(current[key] === undefined || current[key] === null || current[key] === ''));
      }
    }
    return !isEmptyValue(value);
  }

  function measurementLabelFor(key){
    const pricebook = root.FirstMatePricebook;
    let fields = [];
    try { fields = arr(pricebook?.formulaFields?.() || pricebook?.measurementFields); }
    catch (e) { fields = arr(pricebook?.measurementFields); }
    return firstText(fields.find((field) => obj(field).key === key)?.label, prettyKey(key));
  }

  // ------------------------------------------------------- value formatting
  function formatValue(item, value){
    const kind = cleanText(obj(item).kind);
    if (isEmptyValue(value) && typeof value !== 'number' && typeof value !== 'boolean') return '—';
    if (kind === 'currency') return moneyFromCents(value);
    if (kind === 'boolean') return value ? 'Yes' : 'No';
    if (kind === 'date') return cleanText(value).slice(0, 10) || '—';
    if (kind === 'multi_select') return arr(value).map((v) => prettyKey(v)).join(', ') || '—';
    if (kind === 'line_item_editor' || kind === 'piece_picker' || kind === 'line_items_review') {
      const count = countScopeItems(value);
      return count ? `${count} line item${count === 1 ? '' : 's'} · ${moneyFromDollars(scopeItemsTotal(value))}` : '—';
    }
    if (kind === 'piece_select') {
      const names = arr(value).map((p) => firstText(obj(p).name, obj(p).template_id, typeof p === 'string' ? p : '')).filter(Boolean);
      return names.length ? names.join(', ') : '—';
    }
    if (kind === 'measurements') {
      const entries = Object.keys(obj(value));
      return entries.length ? `${entries.length} measurement${entries.length === 1 ? '' : 's'}` : '—';
    }
    if (kind === 'payment_schedule') {
      const rows = arr(value).map(obj);
      return rows.length ? rows.map((row) => `${firstText(row.label, 'Payment')} ${Number(row.amount_cents) > 0 ? moneyFromCents(row.amount_cents) : `${Number(row.percent) || 0}%`}`).join(' · ') : '—';
    }
    if (kind === 'content_blocks') {
      const count = arr(value).length;
      return count ? `${count} content block${count === 1 ? '' : 's'}` : '—';
    }
    if (kind === 'media_picker') {
      if (Array.isArray(value)) return value.length ? `${value.length} photo${value.length === 1 ? '' : 's'}` : '—';
      return obj(value).media_id ? '1 photo' : '—';
    }
    if (kind === 'signature') {
      const sig = obj(value);
      return sig.signer_name ? `Signed by ${sig.signer_name}` : (isEmptyValue(value) ? 'Not signed' : 'Signed');
    }
    if (kind === 'payment') return isEmptyValue(value) ? 'Not paid' : 'Paid';
    if (kind === 'choice_group') {
      if (Array.isArray(value)) return value.map((v) => prettyKey(typeof v === 'object' ? firstText(v.value, v.id) : v)).join(', ') || '—';
      if (value && typeof value === 'object') return prettyKey(firstText(value.value, value.id, JSON.stringify(value)));
      return prettyKey(value);
    }
    if (typeof value === 'object') {
      const shown = Object.entries(obj(value)).filter(([key]) => !['evidence', 'recorded_at', 'captured_at', 'source'].includes(key));
      if (!shown.length) return 'Answered';
      return shown.map(([key, entry]) => `${prettyKey(key.split(':').pop())}: ${typeof entry === 'object' ? 'set' : prettyKey(String(entry))}`).join(' · ');
    }
    return String(value);
  }

  // ============================================================ kind registry
  const kindRegistry = new Map();

  // ------------------------------------------------- flows (phase 4)
  // With the organization's `platform.flows_documents` switch on (or a host that says `flows: true`, the customer
  // portal), the stepper plays the stored definition as a flow decoded by `document_workflow@1`
  // (libraries/flows/document-plan.js; docs/architecture/flows.md, "What phase 4 built"; decisions 18 and 19): the
  // steps, sections and items it shows are the decoded flow's. The decoded flow is lossless and decides exactly as the
  // stepper's own selection does (tests/document-workflow-decoder.test.ts), so what anyone sees is the same either
  // way. With the switch off nothing here runs and nothing extra is loaded.
  const SCRIPT_SRC = (() => { try { return document.currentScript?.src || ''; } catch (e) { return ''; } })();
  const PLAN_REV = '20261229-gp746';
  let planLoading = null;
  function flowsDocumentsOn(opts){
    if (opts.flows === true) return true;
    if (opts.flows === false) return false;
    try { return root.PlatformAPI?.appFlags?.has?.('platform', 'flows_documents') === true; } catch (e) { return false; }
  }
  /** The plan library, loaded once the first time a stepper plays a decoded flow; until it is there the stepper's own
   *  selection (which decides the same) is used. */
  function documentPlan(){
    if (root.FirstMateDocumentPlan) return root.FirstMateDocumentPlan;
    if (!planLoading && typeof document !== 'undefined') {
      planLoading = new Promise((resolve) => {
        const tag = document.createElement('script');
        let src = `/libraries/flows/document-plan.js?v=${PLAN_REV}`;
        try { if (SCRIPT_SRC) src = new URL(`../flows/document-plan.js?v=${PLAN_REV}`, SCRIPT_SRC).href; } catch (e) { /* the default path */ }
        tag.src = src; tag.async = true;
        tag.onload = () => resolve(root.FirstMateDocumentPlan || null);
        tag.onerror = () => resolve(null);
        document.head.appendChild(tag);
      });
    }
    return null;
  }
  function registerKind(kind, renderer){
    if (!cleanText(kind) || typeof renderer !== 'function') return;
    kindRegistry.set(cleanText(kind), renderer);
  }

  // Simple field wrapper used by the scalar kinds.
  function fieldShell(el, ctx, controlHtml){
    el.innerHTML = `
      <label class="fmdw-field">
        <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
        ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
        ${controlHtml}
        <span class="fmdw-field-error" data-fmdw-error hidden></span>
      </label>`;
    return el.querySelector('[data-fmdw-control]');
  }
  function itemLabel(item){
    return firstText(item.label, item.title, prettyKey(cleanText(item.writes).split('.').pop()), 'Field');
  }
  function requiredError(ctx){
    if (ctx.item.required && isEmptyValue(ctx.value())) return 'This field is required.';
    return null;
  }

  // ------------------------------------------------------------ scalar kinds
  registerKind('text', (el, ctx) => {
    const multiline = cleanText(obj(ctx.item.presentation).style) === 'multiline' || obj(ctx.item.presentation).multiline === true;
    const value = ctx.value();
    const control = fieldShell(el, ctx, multiline
      ? `<textarea data-fmdw-control ${ctx.readonly ? 'disabled' : ''} placeholder="${esc(ctx.item.placeholder || '')}">${esc(value ?? '')}</textarea>`
      : `<input type="text" data-fmdw-control ${ctx.readonly ? 'disabled' : ''} value="${esc(value ?? '')}" placeholder="${esc(ctx.item.placeholder || '')}">`);
    // Written soon after each pause in typing, so the preview follows the words (GP-168), and on change as before.
    let last = String(value ?? ''), timer = 0;
    const write = () => { clearTimeout(timer); if (!control || control.value === last) return; last = control.value; ctx.write(control.value); };
    // A box of several lines grows with its words, up to a point, so text that has the room never scrolls (GP-231).
    const fit = () => {
      if (!multiline || !control?.isConnected || !control.clientWidth) return;
      control.style.height = 'auto';
      control.style.height = `${Math.min(Math.max(control.scrollHeight + 2, 58), 420)}px`;
    };
    // Fitted once it is laid out (a host may attach the workflow a moment after it mounts).
    let tries = 0;
    const fitWhenShown = () => { if (control?.clientWidth) fit(); else if (++tries < 40) requestAnimationFrame(fitWhenShown); };
    if (multiline) requestAnimationFrame(fitWhenShown);
    control?.addEventListener('input', () => { fit(); clearTimeout(timer); timer = setTimeout(write, 150); });
    control?.addEventListener('change', write);
    return { validate: () => requiredError(ctx) };
  });

  registerKind('number', (el, ctx) => {
    const value = ctx.value();
    const control = fieldShell(el, ctx, `<input type="number" step="any" data-fmdw-control ${ctx.readonly ? 'disabled' : ''} value="${value === null || value === undefined || value === '' ? '' : esc(value)}">`);
    control?.addEventListener('change', () => ctx.write(cleanText(control.value) === '' ? null : Number(control.value)));
    return { validate: () => requiredError(ctx) };
  });

  registerKind('currency', (el, ctx) => {
    const cents = ctx.value();
    const dollars = cents === null || cents === undefined || cents === '' ? '' : (Number(cents || 0) / 100).toFixed(2);
    const control = fieldShell(el, ctx, `<span class="fmdw-money"><input type="number" step="0.01" min="0" data-fmdw-control ${ctx.readonly ? 'disabled' : ''} value="${esc(dollars)}" placeholder="0.00"></span>`);
    control?.addEventListener('change', () => ctx.write(cleanText(control.value) === '' ? null : Math.round(Number(control.value || 0) * 100)));
    return { validate: () => requiredError(ctx) };
  });

  registerKind('percent', (el, ctx) => {
    const value = ctx.value();
    const control = fieldShell(el, ctx, `<span class="fmdw-percent"><input type="number" step="0.01" min="0" max="100" inputmode="decimal" data-fmdw-control ${ctx.readonly ? 'disabled' : ''} value="${value === null || value === undefined || value === '' ? '' : esc(value)}" placeholder="0"></span>`);
    control?.addEventListener('change', () => ctx.write(cleanText(control.value) === '' ? null : Math.min(100, Math.max(0, Number(control.value) || 0))));
    return { validate: () => requiredError(ctx) };
  });

  registerKind('date', (el, ctx) => {
    const control = fieldShell(el, ctx, `<input type="date" data-fmdw-control ${ctx.readonly ? 'disabled' : ''} value="${esc(cleanText(ctx.value()).slice(0, 10))}">`);
    control?.addEventListener('change', () => ctx.write(control.value || null));
    return { validate: () => requiredError(ctx) };
  });

  registerKind('boolean', (el, ctx) => {
    if (ctx.stage) {
      const words = [{ value: 'yes', label: L('yes', 'Yes') }, { value: 'no', label: L('no', 'No') }];
      const handle = renderWays(el, ctx, words, { chosen: () => ctx.value() === true ? ['yes'] : ctx.value() === false ? ['no'] : [], pick: (value) => ctx.write(value === 'yes') });
      return { ...handle, validate: () => (ctx.item.required && ctx.value() !== true && ctx.value() !== false ? 'Choose an option.' : null) };
    }
    el.innerHTML = `
      <label class="fmdw-toggle-row">
        <span class="fmdw-toggle ${ctx.value() === true ? 'on' : ''}" data-fmdw-toggle role="switch" aria-checked="${ctx.value() === true}" tabindex="${ctx.readonly ? -1 : 0}"><i></i></span>
        <span class="fmdw-toggle-copy">
          <strong>${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</strong>
          ${ctx.item.description ? `<small>${esc(ctx.item.description)}</small>` : ''}
        </span>
        <span class="fmdw-field-error" data-fmdw-error hidden></span>
      </label>`;
    const toggle = el.querySelector('[data-fmdw-toggle]');
    const flip = () => {
      if (ctx.readonly) return;
      const next = !(ctx.value() === true);
      ctx.write(next);
      toggle.classList.toggle('on', next);
      toggle.setAttribute('aria-checked', String(next));
    };
    toggle?.addEventListener('click', flip);
    toggle?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); flip(); }
    });
    return { validate: () => (ctx.item.required && ctx.value() !== true && ctx.value() !== false ? 'Choose an option.' : null) };
  });

  /** One answer of a few. An answer that need not be given can be taken back by pressing it again. */
  const oneWay = (el, ctx, options) => renderWays(el, ctx, options, { chosen: () => [cleanText(ctx.value())], pick: (value, on) => { if (on) ctx.write(value); else if (!ctx.item.required) ctx.write(null); } });
  registerKind('select', (el, ctx) => {
    const options = ctx.options();
    const presentation = obj(ctx.item.presentation);
    if (['cards', 'tiles', 'buttons', ...(ctx.stage ? [] : ['list'])].includes(cleanText(presentation.style))) {
      if (ctx.stage && cleanText(presentation.style) === 'buttons' && plainOptions(options, ctx.services)) return oneWay(el, ctx, options);
      renderChoiceCards(el, ctx, options, false);
      return { validate: () => requiredError(ctx) };
    }
    const look = cleanText(presentation.style);
    if (ctx.stage && options.length && (look === 'list' || (look !== 'dropdown' && plainOptions(options, ctx.services)))) return oneWay(el, ctx, options);
    const current = cleanText(ctx.value());
    const control = fieldShell(el, ctx, `
      <select data-fmdw-control ${ctx.readonly ? 'disabled' : ''}>
        <option value="">—</option>
        ${options.map((opt) => `<option value="${esc(opt.value)}" ${opt.value === current ? 'selected' : ''}>${esc(opt.label)}</option>`).join('')}
      </select>`);
    control?.addEventListener('change', () => ctx.write(control.value || null));
    return { validate: () => requiredError(ctx) };
  });

  registerKind('multi_select', (el, ctx) => {
    const options = ctx.options();
    if (['cards', 'tiles', 'buttons', ...(ctx.stage ? [] : ['list'])].includes(cleanText(obj(ctx.item.presentation).style))) {
      renderChoiceCards(el, ctx, options, true);
      return { validate: () => requiredError(ctx) };
    }
    if (ctx.stage && options.length && (cleanText(obj(ctx.item.presentation).style) === 'list' || plainOptions(options, ctx.services))) {
      const held = () => arr(ctx.value()).map(cleanText);
      return renderWays(el, ctx, options, { multi: true, chosen: held, pick: (value, on) => ctx.write(on ? [...held(), value] : held().filter((entry) => entry !== value)) });
    }
    const selected = arr(ctx.value()).map(cleanText);
    el.innerHTML = `
      <div class="fmdw-field">
        <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
        ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
        <div class="fmdw-check-list">
          ${options.length ? options.map((opt) => `
            <label class="fmdw-check">
              <input type="checkbox" value="${esc(opt.value)}" ${selected.includes(opt.value) ? 'checked' : ''} ${ctx.readonly ? 'disabled' : ''}>
              <span>${esc(opt.label)}</span>
            </label>`).join('') : `<p class="fmdw-hint">${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_2eeb0742b30735","No options are configured for this question.") ?? "No options are configured for this question.")}</p>`}
        </div>
        <span class="fmdw-field-error" data-fmdw-error hidden></span>
      </div>`;
    el.querySelectorAll('input[type="checkbox"]').forEach((input) => input.addEventListener('change', () => {
      const values = [...el.querySelectorAll('input[type="checkbox"]:checked')].map((box) => box.value);
      ctx.write(values);
    }));
    return { validate: () => requiredError(ctx) };
  });

  // ---------------------------------------------------------- lines that are only shown
  // Words, a heading, a picture, a rule, a note for whoever plays it, a widget (workflow-lines.js `SHOWN`): they write
  // nothing and hold nobody up.
  const SHOWN_KINDS = ['say', 'note', 'heading', 'image', 'divider', 'widget', 'block'];
  const isShownKind = (kind) => SHOWN_KINDS.includes(cleanText(kind));
  const pictureOf = (item, services) => optionImageUrl({ image: firstText(item.url, item.image), media_id: cleanText(item.media_id) }, services);
  const headingHtml = (text) => `<h4 class="fmdw-h">${esc(text)}</h4>`;
  const pictureHtml = (url, alt) => `<img class="fmdw-img" src="${esc(url)}" alt="${esc(alt || '')}" loading="lazy">`;
  /** A shown line as it reads; '' when there is nothing to show. */
  function shownHtml(item, services){
    const kind = cleanText(item.kind), text = cleanText(item.text);
    if (kind === 'heading') return text ? headingHtml(text) : '';
    if (kind === 'divider') return '<hr class="fmdw-hr">';
    if (kind === 'note') return text ? `<p class="fmdw-note"><i class="fas fa-circle-info" aria-hidden="true"></i><span>${esc(item.text)}</span></p>` : '';
    if (kind === 'image') { const url = pictureOf(item, services); return url ? pictureHtml(url, firstText(item.alt, item.label)) : ''; }
    if (kind === 'say') { const url = cleanText(item.image); return `${cleanText(item.heading) ? headingHtml(item.heading) : ''}${url ? pictureHtml(url, item.alt) : ''}${text ? `<p class="fmdw-say">${esc(item.text)}</p>` : ''}`; }
    return '';
  }
  for (const kind of ['say', 'note', 'heading', 'image', 'divider']) registerKind(kind, (el, ctx) => {
    // Its words say the values they name ({{contact.first_name}}), and say them again when an answer changes one.
    const filled = (words) => { const text = String(words ?? ''); return text.includes('{{') ? String(evalExpr(text, ctx.scope()) ?? '') : words; };
    let drawn = null;
    const say = () => { const html = shownHtml({ ...ctx.item, text: filled(ctx.item.text), heading: filled(ctx.item.heading) }, ctx.services); if (html === drawn) return; drawn = html; el.innerHTML = html; el.hidden = !el.childElementCount; };
    say();
    return { say };
  });
  // A call script's own block (an action, a check) has nothing to show in a document.
  registerKind('block', (el) => { el.hidden = true; return {}; });

  /** A file beside this one, loaded once when something needs it. */
  const besides = new Map();
  function loadBeside(path, there){
    if (there()) return Promise.resolve(true);
    if (!besides.has(path)) besides.set(path, new Promise((resolve) => {
      const tag = document.createElement('script');
      let src = `/libraries/${path.replace(/^(\.\.|\.)\//, (match) => match === './' ? 'doc-workflow/' : '')}`;
      try { if (SCRIPT_SRC) { const at = new URL(path, SCRIPT_SRC); at.search = new URL(SCRIPT_SRC).search; src = at.href; } } catch (e) { /* the default path */ }
      tag.src = src; tag.async = true;
      tag.onload = () => resolve(there()); tag.onerror = () => { besides.delete(path); resolve(false); };
      document.head.appendChild(tag);
    }));
    return besides.get(path);
  }
  /** A platform widget, drawn by the flow player's own `widget` block so there is one way to mount one. */
  registerKind('widget', (el, ctx) => {
    let alive = true, handle = null;
    const id = cleanText(ctx.item.widget);
    if (!id) { el.hidden = true; return {}; }
    const missing = () => {
      // A customer is never told about something that is not there for them.
      if (ctx.audience === 'customer') { el.hidden = true; return; }
      el.innerHTML = `<div class="fmdw-field">${cleanText(ctx.item.label) ? `<span class="fmdw-field-label">${esc(ctx.item.label)}</span>` : ''}<p class="fmdw-hint">${esc(L('widget_unavailable', 'This widget is not available here.'))}</p></div>`;
    };
    const project = obj(ctx.scope().project), config = obj(ctx.item.config);
    if (typeof ctx.services.mountWidget === 'function') {
      try { handle = ctx.services.mountWidget(el, { id, version: firstText(ctx.item.version, '1'), config }); } catch (e) { missing(); }
    } else if (ctx.audience === 'customer') missing();
    else loadBeside('../flows/flow-player.js', () => !!root.FirstMateFlows).then((ready) => {
      if (!ready) throw new Error('no player');
      return root.FirstMateFlows.prepareStep({ blocks: [{ kind: 'widget' }] });
    }).then(() => {
      if (!alive) return;
      const flows = root.FirstMateFlows, renderer = flows.blockRenderer('widget');
      if (!renderer) return missing();
      handle = renderer.mount(el, { block: { id: firstText(ctx.item.id, 'widget'), kind: 'widget', label: cleanText(ctx.item.label), widget: id, version: firstText(ctx.item.version, '1'), config }, esc, L: flows.util.L,
        orgId: firstText(obj(root.__APP).userOrgId, obj(root.__APP).orgId), context: { project: { id: firstText(project.id, project.project_id) } }, preview: ctx.sample === true, change(){} });
    }).catch(() => { if (alive) missing(); });
    return { destroy(){ alive = false; try { handle?.destroy?.(); } catch (e) {} } };
  });

  // ---------------------------------------------------------- answers as buttons
  /** On the stage a few answers are buttons, not a drop-down: how many still read at a glance. */
  const WAYS_MOST = 6;
  const plainOptions = (options, services) => options.length > 0 && options.length <= WAYS_MOST && options.every((opt) => !opt.description && !optionImageUrl(opt, services) && (opt.price_cents === null || opt.price_cents === undefined));
  /** `pick(value, on)` is told what was pressed; the buttons follow what the question now holds (`chosen()`). */
  function renderWays(el, ctx, options, { multi = false, chosen, pick }){
    el.innerHTML = `
      <div class="fmdw-field">
        <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
        ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
        <div class="fmdw-ways"${cleanText(obj(ctx.item.presentation).style) === 'list' ? ' data-look="list"' : ''} role="${multi ? 'group' : 'radiogroup'}" aria-label="${esc(itemLabel(ctx.item))}">
          ${options.map((opt) => `<button type="button" class="fms-way" data-fmdw-way="${esc(opt.value)}" ${multi ? '' : 'role="radio"'} ${ctx.readonly ? 'disabled' : ''}>${opt.icon ? `<i class="fas ${esc(opt.icon)}" aria-hidden="true"></i>` : ''}<span>${esc(opt.label)}${opt.description ? `<small>${esc(opt.description)}</small>` : ''}</span></button>`).join('')}
        </div>
        <span class="fmdw-field-error" data-fmdw-error hidden></span>
      </div>`;
    const buttons = [...el.querySelectorAll('[data-fmdw-way]')];
    const paint = () => { const on = chosen(); buttons.forEach((button) => { const picked = on.includes(button.dataset.fmdwWay); button.setAttribute('aria-pressed', String(picked)); if (!multi) button.setAttribute('aria-checked', String(picked)); }); };
    buttons.forEach((button) => button.addEventListener('click', () => { pick(button.dataset.fmdwWay, button.getAttribute('aria-pressed') !== 'true'); paint(); if (!multi) ctx.picked?.(); }));
    paint();
    return { validate: () => requiredError(ctx) };
  }

  // ------------------------------------------------------------ choice cards
  function optionImageUrl(opt, services){
    if (opt.image) return opt.image;
    if (opt.media_id && typeof obj(services).media?.url === 'function') {
      try { return cleanText(obj(services).media.url(opt.media_id)); } catch (e) { return ''; }
    }
    return '';
  }
  function renderChoiceCards(el, ctx, options, multi){
    const showImages = obj(ctx.item.presentation).images === true || options.some((opt) => optionImageUrl(opt, ctx.services));
    const selectedValues = multi
      ? arr(ctx.value()).map((v) => cleanText(typeof v === 'object' ? obj(v).value : v))
      : [cleanText(typeof ctx.value() === 'object' ? obj(ctx.value()).value : ctx.value())].filter(Boolean);
    el.innerHTML = `
      <div class="fmdw-field">
        <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
        ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
        <div class="fmdw-choice-grid">
          ${options.length ? options.map((opt) => {
            const image = showImages ? optionImageUrl(opt, ctx.services) : '';
            const active = selectedValues.includes(opt.value);
            return `
              <button type="button" class="fmdw-choice-card ${active ? 'active' : ''}" data-fmdw-choice="${esc(opt.value)}" ${ctx.readonly ? 'disabled' : ''}>
                ${image ? `<span class="fmdw-choice-img"><img src="${esc(image)}" alt="" loading="lazy"></span>` : (opt.icon ? `<span class="fmdw-choice-icon"><i class="fas ${esc(opt.icon)}"></i></span>` : '')}
                <strong>${esc(opt.label)}</strong>
                ${opt.description ? `<small>${esc(opt.description)}</small>` : ''}
                ${opt.price_cents !== null && opt.price_cents !== undefined ? `<span class="fmdw-choice-price">${esc(moneyFromCents(opt.price_cents))}</span>` : ''}
                <span class="fmdw-choice-tick"><i class="fas fa-check"></i></span>
              </button>`;
          }).join('') : `<p class="fmdw-hint">${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_2eeb0742b30735","No options are configured for this question.") ?? "No options are configured for this question.")}</p>`}
        </div>
        <span class="fmdw-field-error" data-fmdw-error hidden></span>
      </div>`;
    el.querySelectorAll('[data-fmdw-choice]').forEach((button) => button.addEventListener('click', () => {
      const value = button.dataset.fmdwChoice;
      if (multi) {
        const current = arr(ctx.value()).map((v) => cleanText(typeof v === 'object' ? obj(v).value : v));
        const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
        ctx.write(next);
      } else if (obj(ctx.item.presentation).clearable === true && !ctx.item.required && selectedValues.includes(value)) {
        // A choice that may be left unanswered (presentation.clearable): picking it again clears it (GP-157).
        ctx.write(null);
      } else {
        ctx.write(value);
      }
      renderChoiceCards(el, ctx, options, multi);
      ctx.requestPreview();
    }));
  }

  /** A question's hint as an info tooltip beside its label (GP-157); it opens toward the side with room. */
  function addItemTip(holder, text){
    const label = holder.querySelector('.fmdw-field-label, .fmdw-toggle-copy strong');
    if (!label) return;
    const tip = document.createElement('button');
    tip.type = 'button';
    tip.className = 'fmdw-step-info fmdw-item-tip';
    tip.setAttribute('aria-label', text);
    tip.setAttribute('data-fmdw-tip', text);
    if (sharedTips()) tip.setAttribute('data-fm-tooltip', text);
    tip.innerHTML = '<i class="fas fa-circle-info"></i>';
    const place = () => {
      const box = holder.closest('.fmdw-section') || holder.parentElement;
      const area = box?.getBoundingClientRect?.();
      const at = tip.getBoundingClientRect();
      tip.classList.toggle('end', !!area && at.left > area.left + area.width / 2);
    };
    tip.addEventListener('mouseenter', place);
    tip.addEventListener('focus', place);
    // Inside a label: a tap shows the tip, it never works the label's control.
    tip.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); tip.focus(); });
    label.appendChild(tip);
  }

  registerKind('choice_group', (el, ctx) => {
    const source = cleanText(ctx.item.options_from || ctx.item.optionsFrom);
    // options_from:"scope_items" — the customer-facing choices ARE the scope's
    // choice groups (shingle profile, underlayment, optional add-ons...).
    // Internal reps set the defaults directly on params.scope_items; the
    // customer audience records picks as outputs.selections (outputs-only).
    if (source === 'scope_items' || source === 'scope_item_choice_groups') {
      return renderScopeChoiceGroups(el, ctx);
    }
    const options = ctx.options();
    const multi = ctx.item.multi === true || obj(ctx.item.presentation).multi === true;
    renderChoiceCards(el, ctx, options, multi);
    return { validate: () => requiredError(ctx) };
  });

  /** A line only staff turn on or off (a scope of work's, GP-196): never offered to the customer. */
  function staffToggle(item){
    const sel = obj(obj(item).selection);
    return sel.customer_visible === false && !arr(sel.selectable_by).includes('customer');
  }

  function collectScopeChoiceGroups(scopeItems){
    const groups = new Map();
    const optionals = [];
    const groupTitles = new Map();
    const walk = (items) => {
      for (const raw of arr(items)) {
        const item = obj(raw);
        for (const def of arr(item.selection_groups)) {
          const g = obj(def);
          if (cleanText(g.id)) groupTitles.set(cleanText(g.id), { title: choiceGroupTitle(firstNonEmpty(g.title, g.label), g.id), behavior: cleanText(g.behavior) || 'single' });
        }
        const sel = obj(item.selection);
        const customer = !staffToggle(item);
        if (customer && cleanText(sel.mode) === 'choice' && cleanText(sel.group_id)) {
          const gid = cleanText(sel.group_id);
          if (!groups.has(gid)) groups.set(gid, []);
          groups.get(gid).push(item);
          if (!groupTitles.has(gid)) groupTitles.set(gid, { title: choiceGroupTitle(sel.group_title, gid), behavior: 'single' });
        } else if (customer && cleanText(sel.mode) === 'optional') {
          optionals.push(item);
        }
        walk(item.children);
      }
    };
    walk(scopeItems);
    return { groups, optionals, groupTitles };
  }

  /** A choice group's name for people: its title, or its key made readable; never a raw key. */
  function choiceGroupTitle(title, groupId){
    const text = cleanText(title);
    const looksLikeKey = /^[\w:.-]+$/.test(text) && /[_:]/.test(text);
    if (text && !looksLikeKey) return text;
    return prettyKey(cleanText(text || groupId).split(':').pop().replace(/_(profile|group|choice)$/i, ''));
  }

  function firstNonEmpty(...values){
    for (const value of values) { const text = cleanText(value); if (text) return text; }
    return '';
  }

  function renderScopeChoiceGroups(el, ctx){
    const render = () => {
      const scope = ctx.scope();
      const scopeItems = arr(getPath(scope, 'params.scope_items'));
      const { groups, optionals, groupTitles } = collectScopeChoiceGroups(scopeItems);
      const customerAudience = ['customer', 'field'].includes(ctx.audience);
      const selections = customerAudience ? obj(getPath(scope, 'outputs.selections')) : {};
      const isSelected = (item) => {
        const sel = obj(item.selection);
        if (!customerAudience) return sel.selected === true;
        const gid = cleanText(sel.group_id);
        if (gid && selections[gid] !== undefined) return cleanText(selections[gid]) === cleanText(item.id);
        if (!gid && selections[cleanText(item.id)] !== undefined) return selections[cleanText(item.id)] === true;
        return sel.selected === true;
      };
      const isPackage = (item) => arr(item.children).length > 0;
      const lineAmount = (item) => (isPackage(item) ? scopeItemAmountIfSelected(item) : Math.max(0, Number(item.quantity || 0) || 0) * (Number(item.unit_price || item.base_price || 0) || 0));
      // In a choice group the customer is choosing between alternatives, so
      // each card shows the difference from the option currently selected;
      // optional add-ons show what they add. A whole option (its own set of
      // lines) shows its full price: that is what is being compared.
      const priceTag = (item, gid) => {
        if (!gid) { const price = lineAmount(item); return price > 0 ? `<em>+ ${esc(moneyFromDollars(price))}</em>` : ''; }
        if (isPackage(item)) return `<em>${esc(moneyFromDollars(lineAmount(item)))}</em>`;
        const current = arr(groups.get(gid)).find((other) => isSelected(other));
        if (!current || current === item) return '';
        const delta = lineAmount(item) - lineAmount(current);
        if (Math.abs(delta) < 0.005) return '<em>Same price</em>';
        return `<em>${delta > 0 ? '+' : '−'} ${esc(moneyFromDollars(Math.abs(delta)))}</em>`;
      };
      const optionCard = (item, gid) => `
        <button type="button" class="fmdw-choice-card ${isSelected(item) ? 'active' : ''}" data-fmdw-scg-option="${esc(cleanText(item.id))}" data-fmdw-scg-group="${esc(gid)}" ${ctx.readonly ? 'disabled' : ''}>
          <strong>${esc(firstNonEmpty(item.display_name, item.name, 'Option'))}</strong>
          ${cleanText(item.description) ? `<span>${esc(cleanText(item.description))}</span>` : ''}
          ${arr(item.highlights).length ? `<span class="fmdw-choice-includes">${arr(item.highlights).map((line) => esc(cleanText(line))).join('<br>')}</span>` : ''}
          ${priceTag(item, gid)}
          <span class="fmdw-choice-tick"><i class="fas fa-check"></i></span>
        </button>`;
      const sections = [];
      for (const [gid, items] of groups.entries()) {
        const meta = groupTitles.get(gid) || { title: gid, behavior: 'single' };
        sections.push(`
          <div class="fmdw-scg-group">
            <span class="fmdw-field-label">${esc(meta.title)}</span>
            <div class="fmdw-choice-grid">${items.map((item) => optionCard(item, gid)).join('')}</div>
          </div>`);
      }
      if (optionals.length) {
        sections.push(`
          <div class="fmdw-scg-group">
            <span class="fmdw-field-label">${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_1ad84cd7f804e7","Optional add-ons") ?? "Optional add-ons")}</span>
            <div class="fmdw-choice-grid">${String(optionals.map((item) => optionCard(item, '')).join(''))}</div>
          </div>`);
      }
      el.innerHTML = `
        <div class="fmdw-field fmdw-scg ${customerAudience ? 'fmdw-scg-customer' : ''}">
          ${customerAudience ? '' : `<span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
          ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}`}
          ${sections.length
            ? sections.join('')
            : `<div class="fmdw-card"><p class="fmdw-hint" style="margin:0"><i class="fas fa-circle-info"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_7bbfcb28626c80"," No customer-facing options in this scope yet. Options come from the line items’ choice groups and customer-optional rows.") ?? " No customer-facing options in this scope yet. Options come from the line items’ choice groups and customer-optional rows.")}</p></div>`}
          <span class="fmdw-field-error" data-fmdw-error hidden></span>
        </div>`;
      if (ctx.readonly) return;
      el.querySelectorAll('[data-fmdw-scg-option]').forEach((button) => button.addEventListener('click', () => {
        const optionId = cleanText(button.dataset.fmdwScgOption);
        const gid = cleanText(button.dataset.fmdwScgGroup);
        if (customerAudience) {
          const next = obj(clone(selections));
          if (gid) next[gid] = optionId;
          else {
            const target = optionals.find((item) => cleanText(item.id) === optionId);
            next[optionId] = !(target && isSelected(target));
          }
          ctx.writePath('outputs.selections', next);
        } else {
          const tree = clone(scopeItems);
          const walk = (items) => {
            for (const item of arr(items)) {
              const sel = obj(item.selection);
              if (gid && cleanText(sel.group_id) === gid && cleanText(sel.mode) === 'choice') {
                item.selection = { ...sel, selected: cleanText(item.id) === optionId };
              } else if (!gid && cleanText(item.id) === optionId && cleanText(sel.mode) === 'optional') {
                item.selection = { ...sel, selected: sel.selected !== true };
              }
              walk(item.children);
            }
          };
          walk(tree);
          ctx.writePath('params.scope_items', tree);
        }
        ctx.requestPreview?.();
        render();
      }));
    };
    render();
    return {
       validate: () => null,
       // Called when the person moves on: keeping what was recommended is an
       // answer too, so it is recorded the same as a click would be.
       commit: () => {
         if (ctx.readonly || !['customer', 'field'].includes(ctx.audience)) return;
         const scope = ctx.scope();
         if (Object.keys(obj(getPath(scope, 'outputs.selections'))).length) return;
         const { groups, optionals } = collectScopeChoiceGroups(arr(getPath(scope, 'params.scope_items')));
         const picks = {};
         for (const [gid, items] of groups) {
           const chosen = arr(items).find((item) => obj(item.selection).selected === true) || arr(items)[0];
           if (chosen) picks[gid] = cleanText(chosen.id);
         }
         for (const item of arr(optionals)) picks[cleanText(item.id)] = obj(item.selection).selected === true;
         if (Object.keys(picks).length) ctx.writePath('outputs.selections', picks);
       }
     };
  }

  // ------------------------------------------------- measurement structures
  // A report can measure several structures (house, garage, shed). The
  // measurements item keeps them on the document, at
  // params.measurement_structures (item.structures_writes names another path):
  //   { version, report_totals:{key:n}, source:{label, dataset_id, revision},
  //     pricing:'combined'|'per_structure', shared_keys:[key],
  //     structures:[{ id, name, origin:'report'|'manual', included,
  //                   values:{key:n}, units:{key:unit}, entered_by?, entered_at? }] }
  // The estimate's measurements (params.measurements) stay the combined values
  // every formula reads: the report's totals, less what a structure that is
  // turned off measured, plus what a structure entered by hand measured. With
  // everything on and nothing added they are exactly the report's totals,
  // which stay authoritative (a report's structures need not sum to them).
  const STRUCTURES_VERSION = 1;
  const DEFAULT_STRUCTURES_PATH = 'params.measurement_structures';
  const STRUCTURE_UNIT_LABELS = { roofing_square: 'sq', ft2: 'sq ft', ft: 'ft', count: 'ea', m: 'm', m2: 'm²' };
  /** Copy for the structure controls: the catalog's text when it has the key, with {name} filled in. */
  function L(key, fallback, vars){
    let text = fallback;
    try { text = firstText(globalThis.PlatformLanguage?.text?.('doc-workflow', key, fallback), fallback); } catch (e) { text = fallback; }
    return vars ? text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match)) : text;
  }
  function roundMeasure(value){ return Math.round((Number(value) || 0) * 100) / 100; }
  function measureNumbers(values){
    const out = {};
    Object.entries(obj(values)).forEach(([key, value]) => {
      const number = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
      if (Number.isFinite(number)) out[key] = number;
    });
    return out;
  }
  /** Structure ids end up inside choice-group ids (`piece@structure:group`). */
  function structureIdText(value){ return cleanText(value).replace(/[:@\s]+/g, '-'); }
  function structureList(state){ return arr(obj(state).structures).map(obj).filter((structure) => cleanText(structure.id)); }
  function structureIncluded(structure){ return obj(structure).included !== false; }
  function isManualStructure(structure){ return cleanText(obj(structure).origin) === 'manual'; }
  function includedStructures(state){ return structureList(state).filter(structureIncluded); }
  /** The estimate's measurements from its structures, and which keys carry a value entered by hand. */
  function combineStructures(state){
    const values = measureNumbers(obj(state).report_totals);
    const manualKeys = [];
    structureList(state).forEach((structure) => {
      const own = measureNumbers(structure.values);
      if (isManualStructure(structure)) {
        Object.keys(own).forEach((key) => { if (!(key in values)) values[key] = 0; });
        if (!structureIncluded(structure)) return;
        Object.entries(own).forEach(([key, value]) => {
          values[key] += value;
          if (value && !manualKeys.includes(key)) manualKeys.push(key);
        });
      } else if (!structureIncluded(structure)) {
        Object.entries(own).forEach(([key, value]) => { if (key in values) values[key] -= value; });
      }
    });
    Object.keys(values).forEach((key) => { values[key] = Math.max(0, roundMeasure(values[key])); });
    return { values, manualKeys };
  }
  /** Fold the project's report into what the document saved: report structures
   *  keep their saved name and on/off by id, structures entered by hand stay as
   *  they are. A report that measured one structure is one structure. */
  function mergeReportStructures(previous, report, options = {}){
    const prev = obj(previous);
    const result = obj(report);
    const totals = measureNumbers(result.values);
    const saved = new Map(structureList(prev).map((structure) => [structure.id, structure]));
    let measured = arr(result.structures).map(obj).filter((structure) => cleanText(structure.id) && Object.keys(measureNumbers(structure.values)).length);
    if (!measured.length && Object.keys(totals).length) measured = [{ id: 'report', name: cleanText(options.singleName), values: totals, units: obj(result.units) }];
    const fromReport = measured.map((structure, index) => {
      const id = structureIdText(structure.id);
      const before = obj(saved.get(id));
      return {
        id,
        name: firstText(before.name, structure.name, L('structure_n', 'Structure {n}', { n: index + 1 })),
        origin: 'report',
        included: before.included !== false,
        values: measureNumbers(structure.values),
        units: obj(structure.units)
      };
    });
    const source = {
      label: firstText(result.source),
      ...(cleanText(result.dataset_id) ? { dataset_id: cleanText(result.dataset_id) } : {}),
      ...(result.revision != null && result.revision !== '' ? { revision: result.revision } : {})
    };
    return {
      version: STRUCTURES_VERSION,
      report_totals: totals,
      source,
      pricing: firstText(prev.pricing, options.pricing, 'combined'),
      shared_keys: arr(options.sharedKeys || prev.shared_keys).map(cleanText).filter(Boolean),
      structures: [...fromReport, ...structureList(prev).filter(isManualStructure)]
    };
  }
  /** Move the estimate's measurements from one combination to the next. A value
   *  someone changed by hand (it no longer matches the old combination) stays. */
  function rebaseMeasurements(current, before, after){
    const next = { ...obj(current) };
    const prev = obj(before);
    const upcoming = obj(after);
    new Set([...Object.keys(prev), ...Object.keys(upcoming)]).forEach((key) => {
      const value = next[key];
      const untouched = value === undefined || value === null || value === ''
        || (key in prev && Math.abs((Number(value) || 0) - Number(prev[key])) < 0.005);
      if (untouched && key in upcoming) next[key] = upcoming[key];
    });
    return next;
  }
  /** The structures a project's measurement dataset (a publication read:
   *  { datasetId, revision, value:{ structures:[{ id, name, measurements:{ key:{ value, unit } } }] } })
   *  measured separately, as { id, name, values, units }. Only the units the
   *  shared loader accepts for totals are kept (squares, feet, counts), so a
   *  structure and the totals always speak the same units. */
  function structuresFromDataset(dataset){
    const source = obj(dataset);
    const structures = arr(obj(source.value).structures).map(obj).map((structure) => {
      const values = {};
      const units = {};
      Object.entries(obj(structure.measurements)).forEach(([key, raw]) => {
        const entry = obj(raw);
        let value = Number(entry.value);
        if (entry.value == null || !Number.isFinite(value)) return;
        const expected = /Squares$/.test(key) ? 'roofing_square' : /Lf$/.test(key) ? 'ft' : /Ea$/.test(key) ? 'count' : '';
        if (!expected) return;
        if (entry.unit === 'm' && expected === 'ft') value *= 3.280839895;
        else if (cleanText(entry.unit) !== expected) return;
        values[key] = value;
        units[key] = expected;
      });
      return { id: cleanText(structure.id), name: cleanText(structure.name), values, units };
    }).filter((structure) => structure.id && Object.keys(structure.values).length);
    return {
      structures,
      ...(cleanText(source.datasetId) ? { dataset_id: cleanText(source.datasetId) } : {}),
      ...(source.revision != null ? { revision: source.revision } : {})
    };
  }
  /** What the document calls the structures it covers: the included ones' names. */
  function structuresLabel(state){
    return includedStructures(state).map((structure) => cleanText(structure.name)).filter(Boolean).join(' + ');
  }
  /** Each structure is priced on its own once the document says so and more than one is on. */
  function pricesPerStructure(state){
    return cleanText(obj(state).pricing) === 'per_structure' && includedStructures(state).length > 1;
  }
  /** What each included structure is priced from when it gets its own lines.
   *  A key measured per structure comes from the structure (a change made to
   *  the combined value goes to the first one); a shared value (waste, in
   *  percent) applies to every structure; anything else the document holds
   *  belongs to the first structure, so nothing is counted twice. */
  function structurePricingMeasurements(state, current){
    const included = includedStructures(state);
    const computed = combineStructures(state).values;
    const values = measureNumbers(current);
    const perStructure = new Set(structureList(state).flatMap((structure) => Object.keys(measureNumbers(structure.values))));
    const shared = new Set(arr(obj(state).shared_keys).map(cleanText));
    return included.map((structure, index) => {
      const own = measureNumbers(structure.values);
      const out = {};
      new Set([...perStructure, ...Object.keys(values)]).forEach((key) => {
        if (perStructure.has(key)) {
          let value = Number(own[key]) || 0;
          if (index === 0 && key in values && key in computed) value += values[key] - computed[key];
          out[key] = Math.max(0, roundMeasure(value));
        } else {
          out[key] = shared.has(key) || /percent$/i.test(key) || index === 0 ? values[key] : 0;
        }
      });
      return { structure, values: out };
    });
  }
  /** The measurements a structure entered by hand asks for: the structure-level
   *  measurements of the schemas the selected scope templates name, narrowed to
   *  the ones this estimate reads. A part of a partition the estimate holds
   *  (squares by pitch band) brings its siblings, and a whole whose complete
   *  partition is asked for adds up from its parts. With nothing in use, a
   *  schema's required measurements are asked for. */
  function structureFieldsFromSchemas(vocabulary, schemaIds, keysInUse, measurements){
    const v = obj(vocabulary);
    const ids = arr(schemaIds).map(cleanText).filter(Boolean);
    const dictionary = new Map(arr(v.dictionary).map(obj).map((definition) => [cleanText(definition.id), definition]));
    const using = new Set(arr(keysInUse).map(cleanText).filter(Boolean));
    const present = new Set(Object.keys(obj(measurements)));
    const partitionOf = (definition) => cleanText(obj(obj(definition).slice).partition);
    const fields = [];
    arr(v.catalog).map(obj).filter((schema) => ids.includes(cleanText(schema.id))).forEach((schema) => {
      const entries = arr(schema.measurements).map(obj)
        .map((entry) => ({ entry, definition: obj(dictionary.get(cleanText(entry.definition))) }))
        .filter(({ definition }) => cleanText(definition.key) && arr(definition.levels).includes('structure'));
      const partitionsInUse = new Set(entries
        .filter(({ definition }) => partitionOf(definition) && (using.has(definition.key) || present.has(definition.key)))
        .map(({ definition }) => partitionOf(definition)));
      let chosen = entries.filter(({ definition }) => using.has(definition.key) || partitionsInUse.has(partitionOf(definition)));
      if (!chosen.length) chosen = entries.filter(({ entry }) => entry.required === true);
      chosen.forEach(({ entry, definition }) => {
        const existing = fields.find((field) => field.key === definition.key);
        if (existing) { existing.required = existing.required || entry.required === true; return; }
        fields.push({
          key: definition.key,
          definition: cleanText(definition.id),
          label: firstText(definition.label, prettyKey(definition.key)),
          unit: cleanText(definition.unit),
          unit_label: STRUCTURE_UNIT_LABELS[cleanText(definition.unit)] || cleanText(definition.unit),
          required: entry.required === true,
          ...(partitionOf(definition) ? { partition: partitionOf(definition) } : {})
        });
      });
    });
    arr(v.partitions).map(obj).filter((partition) => partition.complete === true).forEach((partition) => {
      const whole = fields.find((field) => field.definition === cleanText(partition.of));
      if (!whole) return;
      const parts = [...dictionary.values()].filter((definition) => partitionOf(definition) === cleanText(partition.id) && cleanText(definition.key));
      if (parts.length && parts.every((definition) => fields.some((field) => field.key === definition.key))) whole.derive_from = parts.map((definition) => definition.key);
    });
    return fields;
  }
  /** A structure entered by hand, from the form's values. Derived wholes add up from their parts. */
  function manualStructure(input, fields, who){
    const source = obj(input);
    const values = {};
    const units = {};
    arr(fields).map(obj).forEach((field) => {
      const raw = obj(source.values)[field.key];
      if (raw === undefined || raw === null || cleanText(raw) === '' || !Number.isFinite(Number(raw))) return;
      values[field.key] = roundMeasure(Math.max(0, Number(raw)));
      if (cleanText(field.unit)) units[field.key] = cleanText(field.unit);
    });
    arr(fields).map(obj).filter((field) => arr(field.derive_from).length).forEach((field) => {
      const parts = arr(field.derive_from).filter((key) => key in values);
      if (!parts.length) return;
      values[field.key] = roundMeasure(parts.reduce((sum, key) => sum + values[key], 0));
      if (cleanText(field.unit)) units[field.key] = cleanText(field.unit);
    });
    const person = obj(who);
    return {
      id: structureIdText(firstText(source.id, uid('manual'))),
      name: firstText(source.name, L('structure_manual_default', 'Added structure')),
      origin: 'manual',
      included: source.included !== false,
      values,
      units,
      ...(firstText(person.name, person.id) ? { entered_by: { ...(cleanText(person.id) ? { id: cleanText(person.id) } : {}), ...(cleanText(person.name) ? { name: cleanText(person.name) } : {}) } } : {}),
      entered_at: firstText(source.entered_at, new Date().toISOString())
    };
  }
  /** What is still missing from a structure entered by hand, or null. */
  function manualStructureError(structure, fields){
    const values = obj(obj(structure).values);
    const missing = arr(fields).map(obj).filter((field) => field.required && !(Number(values[field.key]) > 0));
    if (missing.length) return L('structure_manual_missing', 'Enter {fields} to add this structure.', { fields: missing.map((field) => firstText(field.label, field.key)).join(', ') });
    if (!Object.values(values).some((value) => Number(value) > 0)) return L('structure_manual_empty', 'Enter at least one measurement for this structure.');
    return null;
  }
  /** Give a structure's own lines its name and a reference back to it. */
  function tagStructureScope(rootItem, structure){
    const name = cleanText(obj(structure).name);
    const ref = { id: cleanText(structure.id), name, origin: isManualStructure(structure) ? 'manual' : 'report' };
    rootItem.display_name = `${firstText(rootItem.display_name, rootItem.name)} — ${name}`;
    rootItem.name = rootItem.display_name;
    const walk = (item) => {
      item.structure_ref = ref;
      const selection = obj(item.selection);
      if (cleanText(selection.group_title)) item.selection = { ...selection, group_title: `${cleanText(selection.group_title)} — ${name}` };
      arr(item.children).forEach((child) => walk(obj(child)));
    };
    walk(rootItem);
    return rootItem;
  }

  // ------------------------------------------------------------ measurements
  registerKind('measurements', (el, ctx) => {
    const services = obj(ctx.services);
    // item.fields names the measurements to ask for, in order; otherwise the
    // scope decides (fields_from). item.prefill is the project value to start
    // from: a scope expression, plus services.projectMeasurements() when the
    // host can read the project's selected measurement dataset.
    const explicitFields = arr(ctx.item.fields).map(obj).filter((field) => cleanText(field.key));
    const round = (value) => Math.round((Number(value) || 0) * 100) / 100;
    const hasValue = (value) => !(value === undefined || value === null || value === '');
    let report = { status: typeof services.projectMeasurements === 'function' && cleanText(ctx.item.prefill) ? 'loading' : 'none', values: {}, source: '' };

    // A field may name the pieces it is for (`pieces`: template ids): it is asked only when one of them is selected
    // (params.scope_pieces, or item.selection_from), so a gutter job is not asked for its roof. With nothing
    // selected every field is asked.
    function selectedPieceIds(){
      return new Set(arr(getPath(ctx.scope(), cleanText(ctx.item.selection_from) || 'params.scope_pieces')).map((p) => cleanText(typeof p === 'string' ? p : (obj(p).template_id || obj(p).id))).filter(Boolean));
    }
    function forSelection(list){
      const selected = selectedPieceIds();
      if (!selected.size) return list;
      return list.filter((field) => !arr(field.pieces).length || arr(field.pieces).some((id) => selected.has(cleanText(id))));
    }
    function fields(){
      if (explicitFields.length) return forSelection(explicitFields).map((field) => ({ ...field, label: firstText(field.label, measurementLabelFor(field.key)) }));
      const fieldsFrom = cleanText(ctx.item.fields_from || ctx.item.fieldsFrom);
      let keys = [];
      if (fieldsFrom === 'scope_items_formulas') keys = scopeMeasurementKeys(arr(getPath(ctx.scope(), 'params.scope_items')));
      else if (fieldsFrom === 'measurement_requirements' || fieldsFrom === 'piece_selection') keys = requiredMeasurementKeys(ctx.scope());
      return keys.map((key) => ({ key, label: measurementLabelFor(key) }));
    }
    function expressionPrefill(){
      const expr = cleanText(ctx.item.prefill);
      if (!expr) return {};
      return obj(expr.includes('{{') || /[()]/.test(expr) ? evalExpr(expr, ctx.scope()) : getPath(ctx.scope(), expr));
    }
    // The document's structures (see "measurement structures" above): which the
    // report measured, which are off, which were entered by hand.
    const structuresPath = cleanText(ctx.item.structures_writes) || DEFAULT_STRUCTURES_PATH;
    const structureState = () => obj(getPath(ctx.scope(), structuresPath));
    const hasStructures = () => structureList(structureState()).length > 0;
    const sharedKeys = () => fields().filter((field) => cleanText(field.unit) === '%').map((field) => field.key);
    let structureForm = null; // { id?, name, values, fields, loading, error } while adding or editing one by hand
    function projectValues(){
      const out = {};
      Object.entries({ ...expressionPrefill(), ...obj(report.values) }).forEach(([key, value]) => {
        if (typeof value === 'number' && Number.isFinite(value)) out[key] = round(value);
        else if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) out[key] = round(value);
      });
      // With structures, the project's values are their combination.
      return hasStructures() ? { ...out, ...combineStructures(structureState()).values } : out;
    }
    /** Save a new structure state and move the estimate's measurements with it,
     *  keeping any value someone changed by hand. */
    // item.structure_label_writes names a param that says which structures the document covers ("House + Shed"),
    // kept in step with the structures. Reading the report only names them when there are several, so a single
    // structure never overwrites what someone wrote there; anything a person changes here always does.
    function writeStructuresLabel(state, automatic){
      const path = cleanText(ctx.item.structure_label_writes);
      if (!path || ctx.readonly || !structureList(state).length || (automatic && structureList(state).length < 2)) return;
      const label = structuresLabel(state);
      if (label && label !== cleanText(getPath(ctx.scope(), path))) ctx.writePath(path, label);
    }
    function writeStructures(nextState){
      const before = combineStructures(structureState()).values;
      const after = combineStructures(nextState).values;
      ctx.writePath(structuresPath, nextState);
      writeStructuresLabel(nextState);
      const next = rebaseMeasurements(ctx.value(), before, after);
      if (JSON.stringify(next) !== JSON.stringify(obj(ctx.value()))) ctx.write(Object.keys(next).length ? next : null);
      ctx.requestPreview();
    }
    /** Fold a freshly read report into the saved structures. */
    function syncReportStructures(){
      if (ctx.readonly || report.status !== 'ready') return;
      const saved = structureState();
      const merged = mergeReportStructures(saved, report, { pricing: cleanText(ctx.item.structure_pricing), sharedKeys: sharedKeys(), singleName: cleanText(ctx.item.structure_default_name) });
      if (JSON.stringify(merged) !== JSON.stringify(saved)) ctx.writePath(structuresPath, merged);
      writeStructuresLabel(merged, true);
    }
    /** Start from the project's values; fields the report does not measure
     *  take their declared default. Hand-entered values survive unless the
     *  user asks to reload. */
    function applyProject(overwrite){
      syncReportStructures();
      const next = overwrite ? {} : obj(clone(ctx.value()));
      const fromProject = projectValues();
      Object.entries(fromProject).forEach(([key, value]) => { if (overwrite || !hasValue(next[key])) next[key] = value; });
      // A report lists only what the roof has: no hips means no hips entry,
      // not an unknown. So once a report is loaded, anything it leaves out is
      // zero. The first field is the one the document cannot do without, so
      // it stays empty rather than becoming a silent zero.
      const reported = Object.keys(fromProject).length > 0;
      fields().forEach((field, index) => {
        if (hasValue(next[field.key])) return;
        if (hasValue(field.default)) next[field.key] = Number(field.default) || 0;
        else if (reported && index > 0) next[field.key] = 0;
      });
      // Nothing to fill: leave the document untouched (no save, no re-resolve).
      if (!overwrite && JSON.stringify(next) === JSON.stringify(obj(ctx.value()))) return;
      ctx.write(Object.keys(next).length ? next : null);
    }

    // ---- structures: the report's, turned on or off, and ones entered by hand
    const DISPLAY_UNITS = { sq: 'roofing_square', 'sq ft': 'ft2', ft: 'ft', ea: 'count' };
    function unitLabel(key, unit){
      const field = fields().find((entry) => entry.key === key);
      return firstText(field?.unit, STRUCTURE_UNIT_LABELS[cleanText(unit)], unit);
    }
    function formatMeasure(value){ return String(roundMeasure(value)); }
    /** A structure's own measurements as compact read-only rows. A report structure shows the
     *  step's measurements it has; one entered by hand shows everything entered. */
    function structureRows(structure){
      const values = measureNumbers(structure.values);
      const order = [...new Set([...fields().map((field) => field.key), ...(isManualStructure(structure) ? Object.keys(values) : [])])].filter((key) => Number(values[key]) > 0);
      return order.map((key) => {
        const label = firstText(fields().find((entry) => entry.key === key)?.label, measurementLabelFor(key));
        const unit = unitLabel(key, obj(structure.units)[key]);
        return `<div class="fmdw-meas-field ro"><span class="fmdw-meas-label" title="${esc(label)}">${esc(label)}</span><span class="fmdw-meas-input"><b>${esc(formatMeasure(values[key]))}</b>${unit ? `<i>${esc(unit)}</i>` : ''}</span></div>`;
      });
    }
    function originHtml(structure){
      if (!isManualStructure(structure)) return `<span class="fmdw-struct-origin"><i class="fas fa-ruler-combined"></i> ${esc(L('structure_origin_report', 'From the report'))}</span>`;
      const who = firstText(obj(structure.entered_by).name);
      const when = cleanText(structure.entered_at).slice(0, 10);
      const detail = [who, when].filter(Boolean).join(', ');
      return `<span class="fmdw-struct-origin manual"><i class="fas fa-hand"></i> ${esc(L('structure_origin_manual', 'Entered by hand'))}${detail ? ` <small>(${esc(detail)})</small>` : ''}</span>`;
    }
    function structureFormHtml(){
      const form = obj(structureForm);
      const list = arr(form.fields).map(obj);
      const values = obj(form.values);
      const editing = !!cleanText(form.id);
      return `
        <section class="fmdw-ms form" data-fmdw-sform>
          <label class="fmdw-struct-form-name"><span>${esc(L('structure_form_name', 'Structure name'))}</span>
            <input type="text" data-fmdw-sform-name value="${esc(firstText(form.name))}" placeholder="${esc(L('structure_form_name_placeholder', 'Garage, shed, porch…'))}"></label>
          ${form.loading ? `<p class="fmdw-hint"><i class="fas fa-circle-notch fa-spin"></i> ${esc(L('structure_form_loading', 'Finding the measurements this work needs…'))}</p>` : `
            <p class="fmdw-hint">${esc(L('structure_form_intro', 'The measurements this kind of work needs for a structure. They are marked as entered by hand, not report data.'))}</p>
            <div class="fmdw-meas-grid">
              ${list.map((field) => {
                const derived = arr(field.derive_from).length > 0;
                const value = derived
                  ? arr(field.derive_from).reduce((sum, key) => sum + (Number(values[key]) || 0), 0)
                  : values[field.key];
                return `
                  <label class="fmdw-meas-field ${derived ? 'derived' : ''}">
                    <span class="fmdw-meas-label">${esc(firstText(field.label, field.key))}${field.required ? '<i class="fmdw-req">*</i>' : ''}${derived ? ` <em>${esc(L('structure_form_sum', 'sum'))}</em>` : ''}</span>
                    <span class="fmdw-meas-input">
                      <input type="number" step="any" min="0" ${derived ? `data-fmdw-sform-derived="${esc(field.key)}" disabled` : `data-fmdw-sform-value="${esc(field.key)}"`} value="${value === undefined || value === null || value === '' || (derived && !value) ? '' : esc(roundMeasure(value))}" placeholder="—">
                      ${firstText(field.unit_label, field.unit) ? `<i>${esc(firstText(field.unit_label, field.unit))}</i>` : ''}
                    </span>
                  </label>`;
              }).join('')}
            </div>`}
          ${form.error ? `<p class="fmdw-meas-note"><i class="fas fa-triangle-exclamation"></i> ${esc(form.error)}</p>` : ''}
          <div class="fmdw-row-actions">
            <button type="button" class="fmdw-btn primary" data-fmdw-sform-save ${form.loading ? 'disabled' : ''}><i class="fas fa-check"></i> ${esc(editing ? L('structure_form_save', 'Save structure') : L('structure_form_add', 'Add structure'))}</button>
            <button type="button" class="fmdw-btn ghost" data-fmdw-sform-cancel>${esc(L('structure_form_cancel', 'Cancel'))}</button>
          </div>
        </section>`;
    }
    /** A structure's header: on/off, its name, where it came from, and edit/remove for one entered by hand. */
    function structureHeadHtml(structure){
      const included = structureIncluded(structure);
      return `
        <header class="fmdw-ms-head">
          <label class="fmdw-struct-toggle" title="${esc(included ? L('structure_turn_off', 'Leave this structure out of the estimate') : L('structure_turn_on', 'Put this structure back in the estimate'))}">
            <input type="checkbox" data-fmdw-struct-toggle="${esc(structure.id)}" ${included ? 'checked' : ''} ${ctx.readonly ? 'disabled' : ''}>
            <span class="fmdw-struct-switch"></span>
          </label>
          ${ctx.readonly ? `<strong class="fmdw-ms-title">${esc(structure.name)}</strong>` : `<input type="text" class="fmdw-struct-name" data-fmdw-struct-name="${esc(structure.id)}" value="${esc(structure.name)}" aria-label="${esc(L('structure_form_name', 'Structure name'))}">`}
          ${originHtml(structure)}
          ${included ? '' : `<span class="fmdw-ms-off">${esc(L('structure_left_out', 'Left out of this estimate'))}</span>`}
          ${isManualStructure(structure) && !ctx.readonly ? `
            <span class="fmdw-struct-actions">
              <button type="button" class="fmdw-btn ghost" data-fmdw-struct-edit="${esc(structure.id)}" title="${esc(L('structure_edit', 'Edit the measurements'))}"><i class="fas fa-pen"></i></button>
              <button type="button" class="fmdw-btn ghost" data-fmdw-struct-remove="${esc(structure.id)}" title="${esc(L('structure_remove', 'Remove this structure'))}"><i class="fas fa-trash-can"></i></button>
            </span>` : ''}
        </header>`;
    }
    function pricingHtml(state){
      const perStructure = cleanText(state.pricing) === 'per_structure';
      return `
        <div class="fmdw-struct-pricing" role="radiogroup" aria-label="${esc(L('structures_pricing_label', 'How the structures are priced'))}">
          <label><input type="radio" name="fmdw-struct-pricing" value="combined" data-fmdw-struct-pricing ${perStructure ? '' : 'checked'} ${ctx.readonly ? 'disabled' : ''}> ${esc(L('structures_pricing_combined', 'Price them together'))}</label>
          <label><input type="radio" name="fmdw-struct-pricing" value="per_structure" data-fmdw-struct-pricing ${perStructure ? 'checked' : ''} ${ctx.readonly ? 'disabled' : ''}> ${esc(L('structures_pricing_each', 'One section of line items per structure'))}</label>
        </div>`;
    }
    /** The structure list to change, starting one when the document has none yet. */
    function editableStructureState(){
      const state = structureState();
      if (Object.keys(state).length) return clone(state);
      return { version: STRUCTURES_VERSION, report_totals: {}, source: {}, pricing: firstText(ctx.item.structure_pricing, 'combined'), shared_keys: sharedKeys(), structures: [] };
    }
    async function manualFields(){
      const itemFields = fields();
      const keysInUse = [...itemFields.map((field) => field.key), ...requiredMeasurementKeys(ctx.scope()), ...scopeMeasurementKeys(arr(getPath(ctx.scope(), 'params.scope_items')))];
      if (typeof services.structureMeasurementFields === 'function') {
        try {
          const list = arr(await services.structureMeasurementFields({
            selection: clone(arr(getPath(ctx.scope(), cleanText(ctx.item.selection_from) || 'params.scope_pieces'))),
            keys: keysInUse,
            measurements: clone(obj(ctx.value()))
          })).map(obj).filter((field) => cleanText(field.key));
          if (list.length) return list;
        } catch (error) { console.warn('FMDocWorkflow: structure measurements unavailable — asking for this step\'s fields', error); }
      }
      // No schema to ask from: the step's own fields, less shared values such as waste.
      return itemFields.filter((field) => cleanText(field.unit) !== '%').map((field, index) => ({
        key: field.key, label: field.label, unit: DISPLAY_UNITS[cleanText(field.unit)] || cleanText(field.unit), unit_label: cleanText(field.unit), required: index === 0
      }));
    }
    function openStructureForm(existing){
      const structure = obj(existing);
      structureForm = { id: cleanText(structure.id), name: cleanText(structure.name), entered_at: '', values: { ...measureNumbers(structure.values) }, fields: [], loading: true, error: '' };
      render();
      el.querySelector('[data-fmdw-sform-name]')?.focus();
      manualFields().then((list) => {
        if (!structureForm) return;
        structureForm.fields = list;
        structureForm.loading = false;
        const name = el.querySelector('[data-fmdw-sform-name]')?.value;
        if (name !== undefined) structureForm.name = name;
        render();
      });
    }
    function currentPerson(){
      try {
        const fromHost = obj(typeof services.currentUser === 'function' ? services.currentUser() : null);
        if (firstText(fromHost.name, fromHost.id)) return fromHost;
      } catch (e) { /* fall through */ }
      const app = obj(root.__APP);
      return { id: firstText(app.userId, app.user_id), name: firstText(app.userName, app.userEmail) };
    }
    function saveStructureForm(){
      const form = obj(structureForm);
      const structure = manualStructure({ id: form.id, name: form.name, values: form.values }, form.fields, currentPerson());
      const error = manualStructureError(structure, form.fields);
      if (error) { structureForm.error = error; render(); return; }
      const state = editableStructureState();
      const list = structureList(state);
      const index = list.findIndex((entry) => entry.id === structure.id);
      if (index >= 0) list[index] = { ...structure, included: list[index].included !== false };
      else list.push(structure);
      structureForm = null;
      writeStructures({ ...state, structures: list });
      render();
    }
    function bindStructures(){
      const changeStructure = (id, patch) => {
        const state = editableStructureState();
        writeStructures({ ...state, structures: structureList(state).map((structure) => (structure.id === id ? { ...structure, ...patch } : structure)) });
      };
      el.querySelectorAll('[data-fmdw-struct-toggle]').forEach((input) => input.addEventListener('change', () => {
        changeStructure(input.dataset.fmdwStructToggle, { included: input.checked });
        render();
      }));
      // Renaming changes no value: save it without rebuilding the step under the cursor.
      el.querySelectorAll('[data-fmdw-struct-name]').forEach((input) => input.addEventListener('change', () => {
        const name = cleanText(input.value);
        if (name) changeStructure(input.dataset.fmdwStructName, { name });
      }));
      el.querySelectorAll('[data-fmdw-struct-edit]').forEach((button) => button.addEventListener('click', () => {
        openStructureForm(structureList(structureState()).find((structure) => structure.id === button.dataset.fmdwStructEdit));
      }));
      // The portal's confirm answers with a promise (PlatformUI), a plain page's synchronously: await both.
      el.querySelectorAll('[data-fmdw-struct-remove]').forEach((button) => button.addEventListener('click', async () => {
        const structure = structureList(structureState()).find((entry) => entry.id === button.dataset.fmdwStructRemove);
        if (!structure || !(await root.confirm(L('structure_remove_confirm', 'Remove "{name}" and the measurements entered for it?', { name: structure.name })))) return;
        const state = editableStructureState();
        writeStructures({ ...state, structures: structureList(state).filter((entry) => entry.id !== structure.id) });
        render();
      }));
      el.querySelector('[data-fmdw-struct-add]')?.addEventListener('click', () => openStructureForm(null));
      el.querySelectorAll('[data-fmdw-struct-pricing]').forEach((input) => input.addEventListener('change', () => {
        if (!input.checked) return;
        writeStructures({ ...editableStructureState(), pricing: input.value === 'per_structure' ? 'per_structure' : 'combined' });
        render();
      }));
      const form = el.querySelector('[data-fmdw-sform]');
      if (!form || !structureForm) return;
      form.querySelector('[data-fmdw-sform-name]')?.addEventListener('input', (event) => { structureForm.name = event.target.value; });
      form.querySelectorAll('[data-fmdw-sform-value]').forEach((input) => input.addEventListener('input', () => {
        const key = input.dataset.fmdwSformValue;
        if (cleanText(input.value) === '') delete structureForm.values[key];
        else structureForm.values[key] = Number(input.value) || 0;
        // Wholes that add up from their parts follow as they are typed.
        arr(structureForm.fields).map(obj).filter((field) => arr(field.derive_from).includes(key)).forEach((field) => {
          const total = arr(field.derive_from).reduce((sum, part) => sum + (Number(structureForm.values[part]) || 0), 0);
          const target = form.querySelector(`[data-fmdw-sform-derived="${field.key}"]`);
          if (target) target.value = total ? String(roundMeasure(total)) : '';
        });
      }));
      form.querySelector('[data-fmdw-sform-save]')?.addEventListener('click', () => saveStructureForm());
      form.querySelector('[data-fmdw-sform-cancel]')?.addEventListener('click', () => { structureForm = null; render(); });
    }

    const render = () => {
      const current = obj(ctx.value());
      const list = fields();
      const fromProject = projectValues();
      const hasProject = Object.keys(fromProject).length > 0;
      const keys = list.map((field) => field.key);
      const extra = Object.entries(current).filter(([key, value]) => !keys.includes(key) && hasValue(value) && typeof value !== 'object');
      const missing = list.filter((field) => !hasValue(current[field.key]));
      const state = structureState();
      const structures = structureList(state);
      const manualKeys = structures.length ? combineStructures(state).manualKeys : [];
      const orderable = !hasProject && orderOffered();
      const statusLine = report.status === 'loading'
        ? `<p class="fmdw-hint fmdw-meas-source"><i class="fas fa-circle-notch fa-spin"></i> Reading this project's measurements…</p>`
        : (report.status === 'ordered' && !hasProject
          ? `<p class="fmdw-hint fmdw-meas-source"><i class="fas fa-circle-check"></i> ${esc(L('measurements_ordered', 'Measurements ordered. They fill in here when the report is ready; until then you can enter them by hand.'))}</p>`
          : (orderable
            ? `<div class="fmdw-meas-order"><p class="fmdw-hint fmdw-meas-source"><i class="fas fa-circle-info"></i> ${esc(L('measurements_order_hint', 'This project has no measurement report yet. Order one, or enter the measurements by hand.'))}</p><button type="button" class="fmdw-btn ghost" data-fmdw-meas-order><i class="fas fa-ruler-combined"></i> ${esc(L('measurements_order', 'Order measurements'))}</button></div>`
            : (!hasProject && cleanText(ctx.item.prefill) ? `<p class="fmdw-hint fmdw-meas-source"><i class="fas fa-circle-info"></i> ${esc(report.status === 'error' ? 'This project\'s measurements could not be read. Enter them by hand.' : 'This project has no measurement report yet. Enter the measurements by hand.')}</p>` : '')));
      // The values the estimate prices from, and the only ones typed here: under the one structure, or under the total.
      const valuesHtml = `
        ${list.length ? `
          <div class="fmdw-meas-grid">
            ${list.map((field) => {
              const filled = hasValue(current[field.key]);
              const edited = filled && hasValue(fromProject[field.key]) && Number(current[field.key]) !== Number(fromProject[field.key]);
              const manual = !edited && filled && manualKeys.includes(field.key);
              return `
                <label class="fmdw-meas-field ${filled ? '' : 'needed'} ${edited ? 'edited' : ''} ${manual ? 'manual' : ''}" ${edited ? `title="Report value: ${esc(fromProject[field.key])}"` : (manual ? `title="${esc(L('structures_manual_value_title', 'Includes measurements entered by hand'))}"` : `title="${esc(field.label)}"`)}>
                  <span class="fmdw-meas-label">${esc(field.label)}${edited ? ' <em>edited</em>' : (manual ? ` <em class="manual">${esc(L('structures_manual_tag', 'incl. by hand'))}</em>` : '')}</span>
                  <span class="fmdw-meas-input">
                    <input type="number" step="any" min="0" data-fmdw-meas="${esc(field.key)}" ${ctx.readonly ? 'disabled' : ''} value="${filled ? esc(Number(current[field.key])) : ''}" placeholder="—">
                    ${cleanText(field.unit) ? `<i>${esc(field.unit)}</i>` : ''}
                  </span>
                </label>`;
            }).join('')}
          </div>
          ${missing.length ? `<p class="fmdw-meas-note"><i class="fas fa-triangle-exclamation"></i> ${missing.length} measurement${missing.length === 1 ? '' : 's'} still needed</p>` : ''}` : (extra.length ? '' : `<p class="fmdw-hint">${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_08781c4c9e5c9b","No measurements yet.") ?? "No measurements yet.")}</p>`)}
        ${extra.length ? `
          <details class="fmdw-meas-extra">
            <summary>${extra.length} more value${extra.length === 1 ? '' : 's'} from the report</summary>
            <div class="fmdw-stat-grid">
              ${extra.map(([key, value]) => `<span class="fmdw-stat"><i>${esc(measurementLabelFor(key))}</i><b>${esc(String(value))}</b></span>`).join('')}
            </div>
          </details>` : ''}`;
      const editingId = cleanText(obj(structureForm).id);
      const structureHtml = (structure) => {
        if (editingId && editingId === structure.id) return structureFormHtml();
        const included = structureIncluded(structure);
        const rows = structures.length > 1 && included ? structureRows(structure) : [];
        return `
          <section class="fmdw-ms ${included ? '' : 'off'} ${isManualStructure(structure) ? 'manual' : ''}" data-fmdw-struct="${esc(structure.id)}">
            ${structureHeadHtml(structure)}
            ${structures.length === 1 ? valuesHtml : (!included ? '' : (rows.length ? `<div class="fmdw-meas-grid">${rows.join('')}</div>` : `<p class="fmdw-hint">${esc(L('structure_no_values', 'No measurements'))}</p>`))}
          </section>`;
      };
      const reloading = hasProject && Object.keys(current).length > 0;
      // The step is its sections: each structure, then (with more than one) the total; no wrapper around them.
      el.classList.add('fmdw-meas-step');
      el.innerHTML = `
        ${el.classList.contains('fmdw-item-sole') ? '' : `<span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>`}
        ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
        ${statusLine}
        ${structures.map(structureHtml).join('')}
        ${structureForm && !editingId ? structureFormHtml() : ''}
        ${structures.length > 1 ? `
          <section class="fmdw-ms total" data-fmdw-meas-total>
            <header class="fmdw-ms-head"><strong class="fmdw-ms-title">${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_9403c7637d4905","Total") ?? "Total")}</strong></header>
            ${pricesPerStructure(state) ? `<p class="fmdw-ms-note">${esc(L('structures_combined_each', 'All structures together. Each structure is priced from its own measurements; a value changed here applies to the first one.'))}</p>` : ''}
            ${valuesHtml}
            ${includedStructures(state).length > 1 ? pricingHtml(state) : ''}
          </section>` : (structures.length ? '' : `<section class="fmdw-ms">${valuesHtml}</section>`)}
        ${ctx.readonly ? '' : `
          <div class="fmdw-row-actions">
            ${structureForm || (!structures.length && report.status === 'loading') ? '' : `<button type="button" class="fmdw-btn ghost" data-fmdw-struct-add><i class="fas fa-plus"></i> ${esc(L('structure_add', 'Add a structure'))}</button>`}
            <button type="button" class="fmdw-btn ghost" data-fmdw-meas-reload ${hasProject ? '' : 'disabled'} title="${hasProject ? 'Replace every value with the project\'s measurements' : 'This project has no measurements to load'}"><i class="fas fa-rotate"></i>${reloading ? (globalThis.PlatformLanguage?.htmlText("doc-workflow","m_5bf330924a659a"," Reload from project") ?? " Reload from project") : (globalThis.PlatformLanguage?.htmlText("doc-workflow","m_641beeb7a2ff91"," Load from project") ?? " Load from project")}</button>
            ${Object.keys(current).length ? `<button type="button" class="fmdw-btn ghost" data-fmdw-meas-clear><i class="fas fa-xmark"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_687e1653230514"," Clear") ?? " Clear")}</button>` : ''}
          </div>`}
        <span class="fmdw-field-error" data-fmdw-error hidden></span>`;
      el.querySelectorAll('[data-fmdw-meas]').forEach((input) => input.addEventListener('change', () => {
        const next = obj(clone(ctx.value()));
        const key = input.dataset.fmdwMeas;
        if (cleanText(input.value) === '') delete next[key];
        else next[key] = Number(input.value) || 0;
        ctx.write(Object.keys(next).length ? next : null);
        // NO re-render here: change fires on Tab/blur, and rebuilding the DOM
        // mid-Tab destroys focus order. Update the highlight in place; the
        // full field list re-renders on step entry.
        const wrap = input.closest('.fmdw-meas-field') || input;
        wrap.classList?.toggle('needed', cleanText(input.value) === '');
      }));
      el.querySelector('[data-fmdw-meas-reload]')?.addEventListener('click', () => { applyProject(true); render(); });
      el.querySelector('[data-fmdw-meas-order]')?.addEventListener('click', (event) => orderMeasurements(event.currentTarget));
      el.querySelector('[data-fmdw-meas-clear]')?.addEventListener('click', () => { ctx.write(null); render(); });
      bindStructures();
    };

    /** Read the project's measurements and fill what is still empty. A report ordered and not ready yet (just now,
     *  or as the host says: services.measurementsOrdered) leaves the step "ordered" rather than "missing". */
    function readReport(orderedNow){
      const pending = () => {
        try { return orderedNow || services.measurementsOrdered?.() === true; } catch (e) { return orderedNow; }
      };
      Promise.resolve().then(() => services.projectMeasurements()).then((result) => {
        const ordered = pending();
        const values = obj(obj(result).values);
        // Structures the report measured separately, with the dataset they came from.
        report = { status: Object.keys(values).length ? 'ready' : (ordered ? 'ordered' : 'missing'), values, source: cleanText(obj(result).source), structures: arr(obj(result).structures), units: obj(obj(result).units), dataset_id: cleanText(obj(result).dataset_id), revision: obj(result).revision };
      }).catch(() => { report = { status: pending() ? 'ordered' : 'error', values: {}, source: '' }; }).then(() => {
        if (!el.isConnected) return;
        if (!ctx.readonly && Object.keys(projectValues()).length) applyProject(false);
        render();
      });
    }
    // Ordering them (GP-19): while the project has no measurements, a host that can order them for the measurements
    // this step asks for (FirstMeasure roof reports) offers its own order workflow here, and the step reads the
    // project again once an order is placed. orderMeasurements() resolves true when one was.
    function orderOffered(){
      if (ctx.readonly || !cleanText(ctx.item.prefill) || typeof services.orderMeasurements !== 'function') return false;
      if (report.status !== 'missing' && report.status !== 'error') return false;
      try { return services.canOrderMeasurements?.({ keys: fields().map((field) => field.key) }) === true; } catch (e) { return false; }
    }
    async function orderMeasurements(button){
      if (button) button.disabled = true;
      let placed = false;
      try { placed = await services.orderMeasurements({ keys: fields().map((field) => field.key) }) === true; }
      catch (error) { console.warn('FMDocWorkflow: the measurement order could not be opened', error); }
      if (!el.isConnected) return;
      if (!placed) { render(); return; }
      report = { status: 'loading', values: {}, source: '' };
      render();
      readReport(true);
    }

    // Start from the project automatically. Values already entered are kept;
    // only what is still empty is filled in.
    if (!ctx.readonly && Object.keys(projectValues()).length) applyProject(false);
    render();
    if (report.status === 'loading') readReport(false);
    return {
      validate: () => {
        const error = requiredError(ctx);
        if (error || !ctx.item.required) return error;
        const first = fields()[0];
        return first && !(Number(obj(ctx.value())[first.key]) > 0) ? `Enter the ${String(first.label).toLowerCase()} to continue.` : null;
      }
    };
  });

  // ------------------------------------------------------------ media picker
  registerKind('media_picker', (el, ctx) => {
    const media = obj(ctx.services).media;
    const multi = ctx.item.multi === true || obj(ctx.item.presentation).multi === true;
    const render = () => {
      let photos = [];
      try { photos = arr(typeof media?.photos === 'function' ? media.photos() : media?.photos).map(obj).filter((p) => firstText(p.media_id, p.id)); }
      catch (e) { photos = []; }
      const selectedIds = multi
        ? arr(ctx.value()).map((v) => firstText(obj(v).media_id, obj(v).id, typeof v === 'string' ? v : ''))
        : [firstText(obj(ctx.value()).media_id, obj(ctx.value()).id)].filter(Boolean);
      const urlFor = (photo) => {
        if (firstText(photo.url, photo.thumb_url, photo.src)) return firstText(photo.url, photo.thumb_url, photo.src);
        try { return typeof media?.url === 'function' ? cleanText(media.url(firstText(photo.media_id, photo.id))) : ''; } catch (e) { return ''; }
      };
      el.innerHTML = `
        <div class="fmdw-field">
          <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
          ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
          <div class="fmdw-card">
            ${photos.length ? `
              <div class="fmdw-photo-grid">
                ${photos.slice(0, 30).map((photo) => {
                  const id = firstText(photo.media_id, photo.id);
                  const active = selectedIds.includes(id);
                  return `
                    <button type="button" class="fmdw-photo ${active ? 'active' : ''}" data-fmdw-photo="${esc(id)}" ${ctx.readonly ? 'disabled' : ''} title="${esc(photo.label || '')}">
                      <img src="${esc(urlFor(photo))}" alt="${esc(photo.label || 'Photo')}" loading="lazy">
                      ${active ? '<i class="fas fa-circle-check"></i>' : ''}
                    </button>`;
                }).join('')}
              </div>`
              : `<p class="fmdw-hint">${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_f236362c34b933","No project photos are available to choose from yet.") ?? "No project photos are available to choose from yet.")}</p>`}
            ${!ctx.readonly && selectedIds.length ? `<div class="fmdw-row-actions"><button type="button" class="fmdw-btn ghost" data-fmdw-photo-clear><i class="fas fa-xmark"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_4f893b8c92cc5a"," Clear selection") ?? " Clear selection")}</button></div>` : ''}
          </div>
          <span class="fmdw-field-error" data-fmdw-error hidden></span>
        </div>`;
      el.querySelectorAll('[data-fmdw-photo]').forEach((button) => button.addEventListener('click', () => {
        const id = button.dataset.fmdwPhoto;
        if (multi) {
          const current = arr(ctx.value()).map((v) => obj(typeof v === 'string' ? { media_id: v } : v));
          const exists = current.some((v) => firstText(v.media_id, v.id) === id);
          const next = exists ? current.filter((v) => firstText(v.media_id, v.id) !== id) : [...current, { media_id: id, variant: 'display' }];
          ctx.write(next);
        } else {
          ctx.write({ media_id: id, variant: 'display' });
        }
        render();
        ctx.requestPreview();
      }));
      el.querySelector('[data-fmdw-photo-clear]')?.addEventListener('click', () => { ctx.write(multi ? [] : null); render(); });
    };
    render();
    return { validate: () => requiredError(ctx) };
  });

  // ----------------------------------------------------------- content blocks
  // Tiers spec §10.1 — edits params.content_blocks rows:
  //   { id, title, body, media: {media_id|url} | null, video: {url} | null,
  //     gif: {id, url, title, width, height} | null,
  //     layout: "auto"|"media_left"|"media_right"|"text_only",
  //     display: "inline"|"popup" }
  // body is Markdown written by the platform's shared rich text editor (the
  // one Notes and Channels use); plain text from before is valid Markdown.
  // Document-side the rows render through a repeater over a media_text_row
  // component; layout "auto" alternates left/right via the repeater's
  // variant_by_index (doc-model), and display "popup" rows emit the
  // data-fmdoc-media-popup lightbox chip (doc-widgets contract).
  const CONTENT_BLOCK_LAYOUTS = [
    ['auto', 'Alternate sides'],
    ['media_left', 'Media left'],
    ['media_right', 'Media right'],
    ['text_only', 'Text only']
  ];
  const CONTENT_BLOCK_DISPLAYS = [['inline', 'Inline'], ['popup', 'Popup']];
  const GIPHY_URL = /^https:\/\/media\d*\.giphy\.com\/media\//i;

  /** The platform's shared rich text editor (Notes, Channels) with its
   *  standard toolbar, reading and writing Markdown. Falls back to a plain
   *  text box where the editor is not loaded or the field is read-only. */
  function mountRichText(host, options){
    const opts = obj(options);
    const channels = globalThis.FirstMateChannels;
    const widgets = obj(channels?.composerWidgets);
    const placeholder = cleanText(opts.placeholder);
    let editor;
    if (!opts.readonly && typeof widgets.createEditor === 'function') {
      editor = widgets.createEditor(placeholder);
      editor.classList.add('fmdw-rich-editor');
      const bar = typeof widgets.formatBar === 'function' ? widgets.formatBar(editor) : null;
      if (bar && typeof opts.onGif === 'function' && typeof channels.createGifPickerButton === 'function') {
        bar.append(channels.createGifPickerButton({ orgId: cleanText(opts.orgId), onSelect: (gif) => opts.onGif(gif), onError: () => {} }));
      }
      if (bar) host.append(bar);
      host.append(editor);
      editor.value = String(opts.value ?? '');
    } else {
      editor = document.createElement('textarea');
      editor.placeholder = placeholder;
      editor.disabled = !!opts.readonly;
      editor.value = String(opts.value ?? '');
      host.append(editor);
    }
    let last = editor.value;
    let timer = 0;
    const flush = () => {
      clearTimeout(timer);
      const next = editor.value;
      if (next === last) return;
      last = next;
      opts.onChange?.(next);
    };
    // Soon after each pause in typing, so the preview follows the words (GP-168).
    editor.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(flush, 120); });
    editor.addEventListener('blur', flush);
    editor.addEventListener('change', flush);
    return { editor, flush };
  }
  function normalizeContentBlock(raw){
    const source = obj(raw);
    const media = obj(source.media);
    const video = obj(source.video);
    return {
      id: firstText(source.id, uid('cb')),
      title: cleanText(source.title),
      body: String(source.body ?? ''),
      media: firstText(media.media_id, media.url) ? { ...media } : null,
      video: firstText(video.url) ? { ...video } : null,
      gif: GIPHY_URL.test(firstText(obj(source.gif).url)) ? { ...obj(source.gif) } : null,
      layout: CONTENT_BLOCK_LAYOUTS.some(([value]) => value === cleanText(source.layout)) ? cleanText(source.layout) : 'auto',
      display: cleanText(source.display) === 'popup' ? 'popup' : 'inline'
    };
  }

  registerKind('content_blocks', (el, ctx) => {
    let blocks = arr(ctx.value()).map(normalizeContentBlock);
    const media = obj(ctx.services).media;
    const orgId = firstText(obj(obj(obj(ctx.services).api).signing).organizationId, globalThis.Portal?.cfg?.userOrgId);
    const commit = () => { ctx.write(clone(blocks)); ctx.requestPreview(); };
    const blockThumb = (block) => {
      const source = obj(block.media);
      if (firstText(source.url)) return cleanText(source.url);
      const id = firstText(source.media_id);
      if (id && typeof media?.url === 'function') { try { return cleanText(media.url(id)); } catch (e) { return ''; } }
      return '';
    };

    const render = () => {
      const cards = blocks.map((block, index) => {
        const thumb = blockThumb(block);
        const hasVideo = !!firstText(obj(block.video).url);
        return `
          <div class="fmdw-cb-card" data-fmdw-cb="${String(esc(block.id))}">
            <div class="fmdw-cb-head">
              <span class="fmdw-cb-index">${String(index + 1)}</span>
              <input type="text" class="fmdw-cb-title" data-fmdw-cb-title value="${String(esc(block.title))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_09242ff7fde37f","Block title") ?? "Block title")}" ${String(ctx.readonly ? 'disabled' : '')}>
              ${String(ctx.readonly ? '' : `
                <button type="button" class="fmdw-icon-btn" data-fmdw-cb-up title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_f51d0d563b4d76","Move up") ?? "Move up")}" ${index === 0 ? 'disabled' : ''}><i class="fas fa-arrow-up"></i></button>
                <button type="button" class="fmdw-icon-btn" data-fmdw-cb-down title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_8dda6677ff0f34","Move down") ?? "Move down")}" ${index === blocks.length - 1 ? 'disabled' : ''}><i class="fas fa-arrow-down"></i></button>
                <button type="button" class="fmdw-icon-btn danger" data-fmdw-cb-remove title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_e635189453de2e","Remove block") ?? "Remove block")}"><i class="fas fa-xmark"></i></button>`)}
            </div>
            <div class="fmdw-cb-main">
              <button type="button" class="fmdw-cb-thumb ${String(thumb || hasVideo ? '' : 'empty')}" data-fmdw-cb-media ${String(ctx.readonly ? 'disabled' : '')} title="${thumb || hasVideo ? 'Change the photo or video' : 'Add a photo or video: pick from your library, upload, or paste a link'}">
                ${String(thumb ? `<img src="${esc(thumb)}" alt="">` : `<i class="fas ${hasVideo ? 'fa-circle-play' : 'fa-image'}"></i>`)}
                <span>${thumb || hasVideo ? 'Change' : 'Add media'}</span>
              </button>
              <div class="fmdw-cb-body fmdw-cb-rich" data-fmdw-cb-body><div class="fmdw-cb-gif" data-fmdw-cb-gif></div></div>
            </div>
            <div class="fmdw-cb-settings">
              <label>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_414b43a606b221","Layout\n                ") ?? "Layout\n                ")}<select data-fmdw-cb-layout ${String(ctx.readonly ? 'disabled' : '')}>
                  ${String(CONTENT_BLOCK_LAYOUTS.map(([value, label]) => `<option value="${esc(value)}" ${block.layout === value ? 'selected' : ''}>${esc(label)}</option>`).join(''))}
                </select>
              </label>
              <label>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_0a1b926b9ae7f2","Media display\n                ") ?? "Media display\n                ")}<select data-fmdw-cb-display ${String(ctx.readonly ? 'disabled' : '')}>
                  ${String(CONTENT_BLOCK_DISPLAYS.map(([value, label]) => `<option value="${esc(value)}" ${block.display === value ? 'selected' : ''}>${esc(label)}</option>`).join(''))}
                </select>
              </label>
            </div>
          </div>`;
      });
      el.innerHTML = `
        <div class="fmdw-field">
          <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
          ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
          <div class="fmdw-cb-list">
            ${cards.length ? cards.join('') : `<div class="fmdw-card"><p class="fmdw-hint" style="margin:0"><i class="fas fa-circle-info"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_9b58eb110cbbc5"," No content blocks yet — add one to pair photos and text on the document.") ?? " No content blocks yet — add one to pair photos and text on the document.")}</p></div>`}
          </div>
          ${ctx.readonly ? '' : `<div class="fmdw-row-actions"><button type="button" class="fmdw-btn" data-fmdw-cb-add><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_d2da9449c9549c"," Add block") ?? " Add block")}</button></div>`}
          <span class="fmdw-field-error" data-fmdw-error hidden></span>
        </div>`;

      const blockAt = (id) => blocks.find((b) => b.id === id);
      el.querySelectorAll('[data-fmdw-cb]').forEach((card) => {
        const id = card.dataset.fmdwCb;
        card.querySelector('[data-fmdw-cb-title]')?.addEventListener('change', (event) => {
          const block = blockAt(id);
          if (block) { block.title = cleanText(event.target.value); commit(); }
        });
        const bodyHost = card.querySelector('[data-fmdw-cb-body]');
        const gifHost = card.querySelector('[data-fmdw-cb-gif]');
        const paintGif = () => {
          const block = blockAt(id);
          const gif = obj(block?.gif);
          if (!gifHost) return;
          if (!GIPHY_URL.test(firstText(gif.url)) || !globalThis.FirstMateGifWidgets) { gifHost.replaceChildren(); return; }
          globalThis.FirstMateGifWidgets.renderDraft(gifHost, gif, ctx.readonly ? null : () => {
            const current = blockAt(id);
            if (current) { current.gif = null; commit(); paintGif(); }
          });
          if (ctx.readonly) gifHost.querySelector('[data-gif-remove]')?.remove();
        };
        if (bodyHost) {
          const initial = blockAt(id);
          const rich = mountRichText(bodyHost, {
            value: initial?.body || '',
            readonly: ctx.readonly,
            orgId,
            placeholder: (globalThis.PlatformLanguage?.text("doc-workflow","m_8b606c39e02eaa","Body text \u2014 what should the customer read here?") ?? "Body text \u2014 what should the customer read here?"),
            onChange: (value) => {
              const block = blockAt(id);
              if (block) { block.body = String(value ?? ''); commit(); }
            },
            onGif: (gif) => {
              const block = blockAt(id);
              if (!block || !GIPHY_URL.test(firstText(obj(gif).url))) return;
              block.gif = { id: firstText(gif.id), url: firstText(gif.url), title: firstText(gif.title, 'GIF'), width: Number(gif.width) || 0, height: Number(gif.height) || 0 };
              commit();
              paintGif();
            }
          });
          // Keep the GIF under the text, as Notes shows it.
          if (gifHost) bodyHost.append(gifHost);
          rich.editor.setAttribute('aria-label', firstText(initial?.title) ? `${initial.title} body` : 'Block body');
        }
        paintGif();
        // The same attach popover the line items use: the shared media library
        // (with upload) inside it, or one link that may be an image or a video.
        card.querySelector('[data-fmdw-cb-media]')?.addEventListener('click', (event) => {
          const block = blockAt(id);
          if (!block) return;
          openMediaAttach({
            anchor: event.currentTarget,
            item: { media: block.media ? [block.media] : [], video: block.video, display: block.display },
            services: ctx.services,
            hideDisplay: true,
            onSave: (patch) => {
              block.media = obj(arr(obj(patch).media)[0]).media_id || obj(arr(obj(patch).media)[0]).url ? arr(patch.media)[0] : null;
              block.video = obj(patch).video && firstText(obj(obj(patch).video).url) ? obj(patch).video : null;
              commit();
              render();
            }
          });
        });
        card.querySelector('[data-fmdw-cb-layout]')?.addEventListener('change', (event) => {
          const block = blockAt(id);
          if (block) { block.layout = cleanText(event.target.value) || 'auto'; commit(); }
        });
        card.querySelector('[data-fmdw-cb-display]')?.addEventListener('change', (event) => {
          const block = blockAt(id);
          if (block) { block.display = cleanText(event.target.value) === 'popup' ? 'popup' : 'inline'; commit(); }
        });
        card.querySelector('[data-fmdw-cb-remove]')?.addEventListener('click', () => {
          const index = blocks.findIndex((b) => b.id === id);
          if (index !== -1) { blocks.splice(index, 1); commit(); render(); }
        });
        card.querySelector('[data-fmdw-cb-up]')?.addEventListener('click', () => {
          const index = blocks.findIndex((b) => b.id === id);
          if (index > 0) { blocks.splice(index - 1, 0, blocks.splice(index, 1)[0]); commit(); render(); }
        });
        card.querySelector('[data-fmdw-cb-down]')?.addEventListener('click', () => {
          const index = blocks.findIndex((b) => b.id === id);
          if (index !== -1 && index < blocks.length - 1) { blocks.splice(index + 1, 0, blocks.splice(index, 1)[0]); commit(); render(); }
        });
      });
      el.querySelector('[data-fmdw-cb-add]')?.addEventListener('click', () => {
        blocks.push(normalizeContentBlock({ title: '', body: '' }));
        commit();
        render();
      });
    };
    render();
    return { validate: () => (ctx.item.required && !arr(ctx.value()).length ? 'Add at least one content block.' : null) };
  });

  // ---------------------------------------------------- media attach popover
  // Shared by line_items_review rows and the documents app's scope editor
  // (FMDocWorkflow.openMediaAttach): attaches media/video to a scope item —
  //   item.media   = [{ media_id|url, caption? }]
  //   item.video   = { url, caption? } | null
  //   item.display = "inline" | "popup"
  // — persisted with params.scope_items, so the server line-items resolver and
  // doc.line_items / li_row repeater components can render thumbs or the
  // data-fmdoc-media-popup lightbox chip.
  /** Place a body-level popover by its anchor: below when it fits, above when
   *  it does not, and always inside the window. */
  function placePopover(pop, anchor, width){
    const rect = anchor.getBoundingClientRect?.() || { left: 40, right: 80, top: 40, bottom: 40 };
    const w = Math.min(width, Math.max(240, window.innerWidth - 16));
    pop.style.width = `${w}px`;
    const left = rect.right - w >= 8 ? rect.right - w : rect.left;
    pop.style.left = `${Math.max(8, Math.min(left, window.innerWidth - w - 8))}px`;
    const height = pop.offsetHeight || 0;
    const below = rect.bottom + 6;
    const above = rect.top - height - 6;
    const top = below + height <= window.innerHeight - 8 ? below : (above >= 8 ? above : Math.max(8, window.innerHeight - height - 8));
    pop.style.top = `${top}px`;
  }
  const VIDEO_URL = /(youtube\.com|youtu\.be|vimeo\.com|loom\.com|wistia\.)|\.(mp4|mov|webm|m4v)(\?|#|$)/i;

  function openMediaAttach(options){
    if (typeof document === 'undefined') return null;
    ensureStyles();
    const opts = obj(options);
    const anchor = opts.anchor;
    const item = obj(opts.item);
    const media = obj(obj(opts.services).media);
    document.querySelectorAll('.fmdw-attach-pop').forEach((existing) => existing.remove());
    if (!anchor || typeof opts.onSave !== 'function') return null;

    const mediaUrl = (id) => {
      try { return typeof media.url === 'function' ? cleanText(media.url(id)) : ''; } catch (e) { return ''; }
    };
    const current = obj(arr(item.media)[0]);
    const hadAttachment = arr(item.media).length > 0 || !!firstText(obj(item.video).url);
    // One link field holds either an image or a video; a library pick fills
    // media_id instead.
    const state = {
      media_id: firstText(current.media_id),
      preview_url: firstText(current.url, current.media_id ? mediaUrl(current.media_id) : ''),
      link: firstText(obj(item.video).url, current.url),
      caption: cleanText(current.caption || obj(item.video).caption),
      display: cleanText(item.display) === 'popup' ? 'popup' : 'inline'
    };
    // A host that can mount the media library inline (the media.picker
    // widget) shows it inside this popover; otherwise pick() opens it.
    const canMount = typeof media.mount === 'function';
    const canPick = canMount || typeof media.pick === 'function';
    let library = null;

    const pop = document.createElement('div');
    pop.className = 'fmdw-attach-pop';
    const usePicked = (value) => {
      const picked = obj(value);
      const id = firstText(picked.media_id, picked.id);
      if (!id && !firstText(picked.url)) return false;
      state.media_id = id;
      state.preview_url = firstText(picked.thumb_url, id ? mediaUrl(id) : '', picked.url);
      state.link = id ? '' : firstText(picked.url);
      return true;
    };
    /** A photo picked from the library is the attachment: save it now. */
    const savePicked = () => {
      state.caption = cleanText(pop.querySelector('[data-fmdw-attach-caption]')?.value ?? state.caption);
      const display = cleanText(pop.querySelector('[data-fmdw-attach-display]')?.value);
      if (display) state.display = display === 'popup' ? 'popup' : 'inline';
      const mediaEntry = state.media_id ? { media_id: state.media_id } : { url: state.link };
      if (state.caption) mediaEntry.caption = state.caption;
      close();
      opts.onSave({ media: [mediaEntry], video: null, display: state.display });
    };
    let attachError = '';
    const closeLibrary = () => {
      const open = library;
      library = null;
      Promise.resolve(open).then((handle) => handle?.destroy?.()).catch(() => {});
      pop.classList.remove('library');
    };
    const showForm = () => {
      closeLibrary();
      renderPop();
      placePopover(pop, anchor, 420);
    };
    const showLibrary = () => {
      pop.classList.add('library');
      pop.innerHTML = `
        <div class="fmdw-attach-head">
          <button type="button" class="fmdw-attach-x" data-fmdw-attach-back title="Back"><i class="fas fa-arrow-left"></i></button>
          <span class="fmdw-attach-title"></span>
          <button type="button" class="fmdw-attach-x" data-fmdw-attach-cancel title="Close"><i class="fas fa-xmark"></i></button>
        </div>
        <div class="fmdw-attach-library" data-fmdw-attach-library></div>`;
      pop.querySelector('[data-fmdw-attach-back]').addEventListener('click', showForm);
      pop.querySelector('[data-fmdw-attach-cancel]').addEventListener('click', () => close());
      const host = pop.querySelector('[data-fmdw-attach-library]');
      const place = () => { if (!closed && library) placePopover(pop, anchor, 640); };
      place();
      try {
        library = media.mount(host, {
          selected: state.media_id,
          onPick: (picked) => { if (usePicked(picked)) savePicked(); },
          onResize: place
        });
        Promise.resolve(library).then(place).catch((error) => { attachError = cleanText(error?.message) || 'Your photos could not be opened.'; showForm(); });
      } catch (error) { attachError = cleanText(error?.message) || 'Your photos could not be opened.'; showForm(); }
      place();
    };
    const renderPop = () => {
      const isVideo = !state.media_id && VIDEO_URL.test(state.link);
      const preview = state.media_id ? state.preview_url : (isVideo ? '' : state.link);
      pop.innerHTML = `
        <div class="fmdw-attach-head">
          <span><i class="fas fa-paperclip"></i> Photo or video</span>
          <button type="button" class="fmdw-attach-x" data-fmdw-attach-cancel title="Close"><i class="fas fa-xmark"></i></button>
        </div>
        <div class="fmdw-attach-body">
          <button type="button" class="fmdw-attach-thumb ${canPick ? 'pick' : ''}" data-fmdw-attach-pick ${canPick ? '' : 'disabled'} title="${canPick ? 'Choose from your photos' : ''}">
            ${preview ? `<img src="${esc(preview)}" alt="">` : ''}
            <i class="fas ${isVideo ? 'fa-circle-play' : (canPick ? 'fa-images' : 'fa-image')}"></i>
            ${canPick ? '<span>Choose photo</span>' : ''}
          </button>
          <div class="fmdw-attach-fields">
            <div class="fmdw-attach-link">
              <input type="text" data-fmdw-attach-link value="${esc(state.media_id ? '' : state.link)}" placeholder="${state.media_id ? 'Photo from your library' : 'Paste an image or video link'}" title="Paste a link to an image, or to a video on YouTube, Vimeo or a video file.">
              ${canPick ? `<button type="button" class="fmdw-icon-btn" data-fmdw-attach-pick title="Choose from your photos"><i class="fas fa-images"></i></button>` : ''}
            </div>
            <input type="text" data-fmdw-attach-caption value="${esc(state.caption)}" placeholder="Caption (optional)">
          </div>
        </div>
        ${attachError ? `<p class="fmdw-attach-error" role="alert"><i class="fas fa-triangle-exclamation"></i> ${esc(attachError)}</p>` : ''}
        ${opts.hideDisplay ? '' : `<details class="fmdw-attach-more" ${state.display === 'popup' ? 'open' : ''}>
          <summary>Display options</summary>
          <select data-fmdw-attach-display>
            <option value="inline" ${state.display === 'inline' ? 'selected' : ''}>Show in the line on the proposal</option>
            <option value="popup" ${state.display === 'popup' ? 'selected' : ''}>Show as a chip that opens the photo</option>
          </select>
        </details>`}
        <div class="fmdw-attach-actions">
          ${hadAttachment ? `<button type="button" class="fmdw-btn ghost" data-fmdw-attach-remove><i class="fas fa-trash-can"></i> Remove</button>` : ''}
          <button type="button" class="fmdw-btn primary" data-fmdw-attach-save>Save</button>
        </div>`;
      // A photo that will not load shows the placeholder, never a broken image.
      pop.querySelector('.fmdw-attach-thumb img')?.addEventListener('error', (event) => { event.target.remove(); });
      pop.querySelectorAll('[data-fmdw-attach-pick]').forEach((button) => button.addEventListener('click', async () => {
        if (!canPick) return;
        attachError = '';
        if (canMount) { showLibrary(); return; }
        picking = true;
        // The library is its own window; this popover steps aside for it.
        pop.style.visibility = 'hidden';
        try {
          if (usePicked(await media.pick())) { savePicked(); return; }
        } catch (error) {
          attachError = cleanText(error?.message) || 'Your photos could not be opened.';
          renderPop();
          placePopover(pop, anchor, 420);
        }
        pop.style.visibility = '';
        // The library closes with a click outside this popover; keep it open.
        setTimeout(() => { picking = false; }, 0);
      }));
      pop.querySelector('[data-fmdw-attach-link]')?.addEventListener('change', (event) => {
        state.link = cleanText(event.target.value);
        if (state.link) { state.media_id = ''; state.preview_url = ''; }
        renderPop();
      });
      pop.querySelector('[data-fmdw-attach-caption]')?.addEventListener('change', (event) => { state.caption = cleanText(event.target.value); });
      pop.querySelector('[data-fmdw-attach-display]')?.addEventListener('change', (event) => {
        state.display = cleanText(event.target.value) === 'popup' ? 'popup' : 'inline';
      });
      pop.querySelector('[data-fmdw-attach-remove]')?.addEventListener('click', () => {
        close();
        opts.onSave({ media: [], video: null, display: 'inline' });
      });
      pop.querySelector('[data-fmdw-attach-cancel]')?.addEventListener('click', () => close());
      pop.querySelector('[data-fmdw-attach-save]')?.addEventListener('click', () => {
        // Read the fields directly too, so typing without blurring still lands.
        const typed = cleanText(pop.querySelector('[data-fmdw-attach-link]')?.value);
        if (typed) { state.link = typed; state.media_id = ''; }
        state.caption = cleanText(pop.querySelector('[data-fmdw-attach-caption]')?.value ?? state.caption);
        const video = !state.media_id && VIDEO_URL.test(state.link);
        const mediaEntry = state.media_id
          ? { media_id: state.media_id }
          : (state.link && !video ? { url: state.link } : null);
        if (mediaEntry && state.caption) mediaEntry.caption = state.caption;
        close();
        opts.onSave({
          media: mediaEntry ? [mediaEntry] : [],
          video: video ? { url: state.link, ...(state.caption ? { caption: state.caption } : {}) } : null,
          display: state.display
        });
      });
    };

    let picking = false;
    function onDocDown(event){
      // The library may open its own menus and file dialog outside this
      // popover; it closes with Back, the X or Escape.
      if (picking || library) return;
      if (!pop.contains(event.target) && event.target !== anchor && !anchor.contains?.(event.target)) close();
    }
    function onKey(event){
      if (event.key !== 'Escape' || picking) return;
      event.stopPropagation();
      if (library) showForm(); else close();
    }
    let closed = false;
    function close(){
      if (closed) return;
      closed = true;
      document.removeEventListener('mousedown', onDocDown, true);
      document.removeEventListener('keydown', onKey, true);
      closeLibrary();
      pop.remove();
    }

    renderPop();
    document.body.appendChild(pop);
    placePopover(pop, anchor, 420);
    // Defer so the click that opened the popover doesn't instantly close it.
    setTimeout(() => {
      if (closed) return;
      document.addEventListener('mousedown', onDocDown, true);
      document.addEventListener('keydown', onKey, true);
    }, 0);
    return { close, element: pop };
  }

  // -------------------------------------------------------- line item editor
  registerKind('line_item_editor', (el, ctx) => {
    let items = arr(ctx.value()).map(normalizeScopeItem);
    const services = obj(ctx.services);
    const commit = () => ctx.write(clone(items));
    const render = () => {
      const rows = [];
      const pushRow = (item, depth) => {
        rows.push(`
          <div class="fmdw-li-row ${String(depth ? 'child' : '')}" data-fmdw-li="${String(esc(item.id))}">
            <div class="fmdw-li-name">
              ${String(ctx.readonly
                ? `<strong>${esc(firstText(item.display_name, item.name, 'Line item'))}</strong>`
                : `<input type="text" data-fmdw-li-name value="${esc(firstText(item.display_name, item.name))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_83915801b47db5","Line item") ?? "Line item")}">`)}
              ${String(item.description ? `<small>${esc(item.description)}</small>` : '')}
            </div>
            <input class="fmdw-li-qty" type="number" step="any" min="0" data-fmdw-li-qty value="${String(esc(item.quantity))}" ${String(ctx.readonly ? 'disabled' : '')} title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_9c689ddee2f502","Quantity") ?? "Quantity")}">
            <span class="fmdw-li-unit">${String(esc(item.unit || 'ea'))}</span>
            <input class="fmdw-li-price" type="number" step="0.01" min="0" data-fmdw-li-price value="${String(esc(Number(item.unit_price || 0).toFixed(2)))}" ${String(ctx.readonly ? 'disabled' : '')} title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_c68827ddeaf565","Unit price ($)") ?? "Unit price ($)")}">
            ${String(ctx.readonly ? '' : `<button type="button" class="fmdw-icon-btn danger" data-fmdw-li-remove title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_f643f568915438","Remove") ?? "Remove")}"><i class="fas fa-xmark"></i></button>`)}
          </div>`);
        arr(item.children).forEach((child) => pushRow(child, depth + 1));
      };
      items.forEach((item) => pushRow(item, 0));
      el.innerHTML = `
        <div class="fmdw-field">
          <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
          ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
          <div class="fmdw-card">
            ${ctx.readonly ? '' : `
              <div class="fmdw-row-actions" style="margin-bottom:2px">
                ${String(services.pricebook && typeof services.pricebook.pick === 'function' ? `<button type="button" class="fmdw-btn" data-fmdw-li-pricebook><i class="fas fa-book-open"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_c38fcf1b64a2ea"," Pricebook") ?? " Pricebook")}</button>` : '')}
                <button type="button" class="fmdw-btn" data-fmdw-li-add><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_8e13db264d4c9f"," Add row") ?? " Add row")}</button>
              </div>`}
            <div class="fmdw-li-list">
              ${rows.length ? rows.join('') : `<p class="fmdw-hint">${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_0b854052709977","No line items yet.") ?? "No line items yet.")}</p>`}
            </div>
            ${rows.length ? `<div class="fmdw-li-total"><span>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_9403c7637d4905","Total") ?? "Total")}</span><b>${String(esc(moneyFromDollars(scopeItemsTotal(items))))}</b></div>` : ''}
          </div>
          <span class="fmdw-field-error" data-fmdw-error hidden></span>
        </div>`;
      const findItem = (list, id) => {
        for (const item of arr(list)) {
          if (item.id === id) return { item, list };
          const found = findItem(item.children, id);
          if (found) return found;
        }
        return null;
      };
      el.querySelectorAll('[data-fmdw-li]').forEach((row) => {
        const id = row.dataset.fmdwLi;
        row.querySelector('[data-fmdw-li-name]')?.addEventListener('change', (event) => {
          const found = findItem(items, id);
          if (found) {
            found.item.name = cleanText(event.target.value) || found.item.name;
            found.item.display_name = cleanText(event.target.value) || found.item.display_name;
            commit();
          }
        });
        row.querySelector('[data-fmdw-li-qty]')?.addEventListener('change', (event) => {
          const found = findItem(items, id);
          if (found) { found.item.quantity = String(Math.max(0, Number(event.target.value || 0))); commit(); render(); }
        });
        row.querySelector('[data-fmdw-li-price]')?.addEventListener('change', (event) => {
          const found = findItem(items, id);
          if (found) { found.item.unit_price = Math.max(0, Number(event.target.value || 0)); commit(); render(); }
        });
        row.querySelector('[data-fmdw-li-remove]')?.addEventListener('click', () => {
          const found = findItem(items, id);
          if (found) { found.list.splice(found.list.indexOf(found.item), 1); commit(); render(); }
        });
      });
      el.querySelector('[data-fmdw-li-add]')?.addEventListener('click', () => {
        items.push(makeScopeItem({ name: 'New line item', display_name: 'New line item' }));
        commit();
        render();
      });
      el.querySelector('[data-fmdw-li-pricebook]')?.addEventListener('click', async () => {
        try {
          const picked = await services.pricebook.pick();
          if (arr(picked).length) { items = [...items, ...arr(picked).map(normalizeScopeItem)]; commit(); render(); }
        } catch (e) { /* cancelled */ }
      });
    };
    render();
    return { validate: () => requiredError(ctx) };
  });

  // ------------------------------------------------------------ piece picker


  // ------------------------------------------------------------ piece select
  // Native "What are we doing?" cards — the proposal piece-type vocabulary
  // (scope templates) sourced from services.pieceCatalog(). Writes the
  // selection (params.scope_pieces by convention) and derives
  // params.measurement_requirements — the measurement keys the selected
  // pieces' pricing formulas reference — so later steps (`when` conditions,
  // the measurements item) can condition on the selection BEFORE any line
  // items exist. Changing the selection clears previously generated
  // params.scope_items so the line-items step regenerates.
  const renderPieceSelectKind = (el, ctx) => {
    const services = obj(ctx.services);
    let catalog = null; // null = loading; [] = unavailable

    const selectionValue = () => arr(ctx.value()).map((p) => (typeof p === 'string' ? { template_id: p } : obj(p)));
    const selectedIds = () => selectionValue().map((p) => cleanText(p.template_id || p.id)).filter(Boolean);

    // item.pieces lists the step's own pieces (the work a proposal can cover, each with the kinds of work it is
    // measured as); the host's services.offeredPieces keeps the ones the company does, and what is already chosen
    // stays offered. Without item.pieces the host's piece catalog is offered.
    async function ownPieces(){
      const pieces = arr(ctx.item.pieces).map(obj).filter((piece) => cleanText(piece.id || piece.template_id));
      let offered = pieces;
      try { if (typeof services.offeredPieces === 'function') offered = arr(await services.offeredPieces(clone(pieces))).map(obj); } catch (e) { offered = pieces; }
      const keep = new Set([...offered.map((piece) => cleanText(piece.id || piece.template_id)), ...selectedIds()]);
      return pieces.filter((piece) => keep.has(cleanText(piece.id || piece.template_id)));
    }
    async function loadCatalog(){
      try {
        const raw = arr(ctx.item.pieces).length ? await ownPieces() : (typeof services.pieceCatalog === 'function' ? await services.pieceCatalog() : null);
        catalog = arr(raw).map(obj).map((piece) => ({
          variant: cleanText(piece.variant),
          id: cleanText(piece.id || piece.template_id),
          name: firstText(piece.name, prettyKey(cleanText(piece.id || piece.template_id))),
          description: cleanText(piece.description),
          icon: firstText(piece.icon, 'fa-diagram-project'),
          color: cleanText(piece.color)
        })).filter((piece) => piece.id);
      } catch (e) { catalog = []; }
      if (el.isConnected) render();
    }

    async function deriveRequirements(selection){
      let keys = [];
      try {
        if (typeof services.measurementKeysForSelection === 'function') {
          keys = arr(await services.measurementKeysForSelection(selection)).map(cleanText).filter(Boolean);
        } else if (arr(selection).length && typeof services.generateScopeItems === 'function') {
          // Provisional generation (current measurements) just to read which
          // measurement keys the generated scope's pricing formulas reference.
          const provisional = arr(await services.generateScopeItems(clone(selection), obj(getPath(ctx.scope(), 'params.measurements'))));
          keys = scopeMeasurementKeys(provisional);
        }
      } catch (e) { keys = []; }
      ctx.writePath('params.measurement_requirements', keys);
    }

    async function toggle(pieceId){
      if (ctx.readonly) return;
      const multi = ctx.item.multi !== false && obj(ctx.item.presentation).multi !== false;
      const current = selectionValue();
      const exists = current.some((p) => cleanText(p.template_id || p.id) === pieceId);
      const meta = arr(catalog).find((p) => p.id === pieceId) || { id: pieceId, name: prettyKey(pieceId) };
      const next = exists
        ? current.filter((p) => cleanText(p.template_id || p.id) !== pieceId)
        : [...(multi ? current : []), {
            id: `piece_${pieceId}`,
            template_id: pieceId,
            ...(meta.variant ? { variant: meta.variant } : {}),
            name: meta.name,
            ...(meta.icon ? { icon: meta.icon } : {}),
            ...(meta.color ? { color: meta.color } : {})
          }];
      ctx.write(next);
      // Any previously generated items belong to the old selection.
      ctx.writePath('params.scope_items', []);
      render();
      await deriveRequirements(next);
      ctx.requestPreview();
    }

    function render(){
      const ids = selectedIds();
      el.innerHTML = `
        <div class="fmdw-field">
          <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
          ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
          ${catalog === null
            ? `<p class="fmdw-hint"><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_900d0404687053"," Loading project types…") ?? " Loading project types…")}</p>`
            : (catalog.length ? `
          <div class="fmdw-choice-grid fmdw-piece-grid">
            ${catalog.map((piece) => `
              <button type="button" class="fmdw-choice-card fmdw-piece-type ${ids.includes(piece.id) ? 'active' : ''}" data-fmdw-piece-type="${esc(piece.id)}" ${ctx.readonly ? 'disabled' : ''}${piece.color ? ` style="--fmdw-piece-color:${esc(piece.color)}"` : ''}>
                <span class="fmdw-piece-type-icon"><i class="fas ${esc(piece.icon)}"></i></span>
                <strong>${esc(piece.name)}</strong>
                ${piece.description ? `<small>${esc(piece.description)}</small>` : ''}
                <span class="fmdw-choice-tick"><i class="fas fa-check"></i></span>
              </button>`).join('')}
          </div>` : `<p class="fmdw-hint">${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_0a1a27b7480d52","No project types are available in this session.") ?? "No project types are available in this session.")}</p>`)}
          <span class="fmdw-field-error" data-fmdw-error hidden></span>
        </div>`;
      el.querySelectorAll('[data-fmdw-piece-type]').forEach((button) => button.addEventListener('click', () => toggle(button.dataset.fmdwPieceType)));
    }

    render();
    loadCatalog();
    return { validate: () => (ctx.item.required && !selectionValue().length ? 'Choose at least one project type.' : null) };
  };
  registerKind('piece_select', renderPieceSelectKind);
  // Old seeded workflows still reference 'piece_picker' — they render the
  // SAME native cards. The legacy inline/modal scope builder is gone from
  // the workflow runtime entirely.
  registerKind('piece_picker', renderPieceSelectKind);

  // ------------------------------------------------------- line items review
  // Generated line items, priced from the price book. On entry with an empty
  // value it runs services.generateScopeItems(selection, measurements), then
  // shows the scope the way it prices: each root heads its group with a
  // subtotal and its lines indent under it; alternatives of one choice group
  // sit together with the priced option marked; optional lines carry a
  // checkbox. Amounts use the same rule as the server (scopeItemAmount), so
  // the total here is the document total. Lines that a quantity modifier
  // touched (waste) carry its badge in a pill that turns modifiers on or off
  // for the line; the settings button opens the modifiers (beside what the
  // list shows: prices, costs, margin), where one adds modifiers (Steep +50%) and edits
  // one (badge, percent / multiplier / add, value) for every line it applies to.
  // Writes the scope-item tree (params.scope_items). An item with
  // generate:false has nothing to generate from (a change order's added
  // work): its lines are added by hand or from the price book.
  // The line items' short tour (documents.compare_tutorial: adding lines,
  // Compare and List, the preview, reading the columns). Its trigger is
  // manual: the first time this page shows a compare view, it is asked for
  // once; the guided experiences runtime keeps who has seen it.
  const COMPARE_TOUR = 'documents.compare_tutorial';
  let compareTourAsked = false;
  // What the list shows (prices, costs, margin) is the person's, per browser.
  const LINE_ITEMS_VIEW_KEY = 'fmdw:line-items-view';
  registerKind('line_items_review', (el, ctx) => {
    const services = obj(ctx.services);
    const generates = ctx.item.generate !== false;
    let items = arr(ctx.value()).map(normalizeScopeItem);
    let generating = false;
    let generateNote = '';
    const findItem = (list, id, parent = null) => {
      for (const item of arr(list)) {
        if (item.id === id) return { item, list, parent };
        const found = findItem(item.children, id, item);
        if (found) return found;
      }
      return null;
    };
    const walkItems = (list, visit) => arr(list).forEach((item) => { visit(item); walkItems(item.children, visit); });
    const choiceGroupOf = (item) => {
      const sel = obj(item.selection);
      return cleanText(sel.mode) === 'choice' ? cleanText(sel.group_id) : '';
    };
    const isOptional = (item) => cleanText(obj(item.selection).mode) === 'optional';
    // Alternatives and optional lines left on the estimate are the customer's to pick; to send one, remove the others.
    // A scope of work's are staff toggles (GP-196).
    const customerPicks = (item) => !staffToggle(item);
    const groupTitle = (groupId, options) => choiceGroupTitle(obj(obj(arr(options)[0]).selection).group_title, groupId);
    /** How many decisions the customer is offered (choice groups + optional
     *  lines); later steps show the customer's choosing step only when > 0. */
    function customerChoiceCount(){
      const { groups, optionals } = collectScopeChoiceGroups(items);
      return [...groups.values()].filter((options) => options.length > 1).length + optionals.length;
    }
    const commit = () => {
      ctx.write(clone(items));
      ctx.writePath('params.customer_choice_count', customerChoiceCount());
    };
    const selection = () => arr(getPath(ctx.scope(), cleanText(ctx.item.selection_from) || 'params.scope_pieces'));
    const measurements = () => obj(getPath(ctx.scope(), 'params.measurements'));
    const stampOf = (value) => JSON.stringify(Object.keys(obj(value)).sort().map((key) => [key, obj(value)[key]]));
    // The document's structures (written by the measurements item). Priced
    // one section per structure, what each structure measured is part of
    // what the lines were generated from.
    const structureState = () => obj(getPath(ctx.scope(), cleanText(ctx.item.structures_from) || DEFAULT_STRUCTURES_PATH));
    const basisOf = (values) => {
      const state = structureState();
      if (!pricesPerStructure(state)) return values;
      return { ...obj(values), __structures: includedStructures(state).map((structure) => [structure.id, structure.name, measureNumbers(structure.values)]) };
    };
    // What the lines looked like when they were generated: lines nobody has
    // changed since follow the measurements without asking.
    const linesStamp = (list) => {
      const text = JSON.stringify(arr(list));
      let hash = 5381;
      for (let index = 0; index < text.length; index += 1) hash = ((hash * 33) ^ text.charCodeAt(index)) >>> 0;
      return `${text.length}:${hash.toString(36)}`;
    };
    const untouchedSinceGenerated = () => cleanText(getPath(ctx.scope(), 'params.scope_generated_lines')) === linesStamp(items);
    // Lines were generated from one set of measurements; a later change to
    // them leaves the quantities behind until the user regenerates.
    const stale = () => {
      const stamp = cleanText(getPath(ctx.scope(), 'params.scope_generated_from'));
      return !!stamp && countScopeItems(items) > 0 && stamp !== stampOf(basisOf(measurements()));
    };
    /** What the line costs when it is priced, whether or not it is selected. */
    const lineAmount = (item) => (item.price_driving === false ? 0 : Math.max(0, Number(item.quantity || 0) || 0) * (Number(item.unit_price || 0) || 0));
    /** A whole option (a pick with its own lines) shows what all of it costs. */
    const isPackage = (item) => !!(choiceGroupOf(item) || isOptional(item)) && arr(item.children).length > 0;
    const rowAmount = (item) => (isPackage(item) ? scopeItemAmountIfSelected(item) : lineAmount(item));
    const formatNumber = (value) => String(Math.round((Number(value) || 0) * 100) / 100);

    // ------------------------------------------------------ what is shown
    // The settings button (GP-222) holds the modifiers and, beside them, what
    // the list shows: prices (on unless the workflow item says
    // show_prices: false, as a scope of work does: each line is then an item
    // and its count), and the organization's own costs, split into materials
    // and labor, with the margin. It is a view, kept per browser apart for
    // priced and unpriced lists; nothing here is written to the document, so
    // costs never reach what the customer sees.
    const pricedByDefault = ctx.item.show_prices !== false;
    const viewKey = `${LINE_ITEMS_VIEW_KEY}:${pricedByDefault ? 'priced' : 'unpriced'}`;
    const view = (() => {
      let saved = {};
      try { saved = obj(JSON.parse(root.localStorage?.getItem(viewKey) || '{}')); } catch (e) { saved = {}; }
      const flag = (key, fallback) => (typeof saved[key] === 'boolean' ? saved[key] : fallback);
      return { prices: flag('prices', pricedByDefault), costs: flag('costs', false), split: flag('split', false), margin: flag('margin', false) };
    })();
    function setView(key, on){
      view[key] = on;
      try { root.localStorage?.setItem(viewKey, JSON.stringify(view)); } catch (e) { /* storage unavailable */ }
      if (view.costs) loadCostKinds();
      render();
    }
    // A line's cost is its price book cost per unit (internal_cost, kept on
    // the line when it was priced) times its quantity. A line or its price
    // book item may say how much of that is materials and how much labor
    // (material_cost, labor_cost per unit); otherwise all of it is labor for
    // a labor item (by its type) and materials for anything else.
    let costKinds = null;
    let costKindsLoading = false;
    const pricebookIdOf = (item) => firstText(obj(item.pricebook_ref).item_id, obj(item.pricebook_ref).catalog_item_id);
    function loadCostKinds(){
      if (costKinds || costKindsLoading) return;
      costKindsLoading = true;
      loadPricebookItems().then((list) => {
        costKinds = new Map(list.map((entry) => [cleanText(entry.id), {
          kind: /labou?r/i.test([entry.type, entry.product_type, entry.itemTypeId, entry.item_type_id, entry.category].map(cleanText).join(' ')) ? 'labor' : 'material',
          material: entry.material_cost, labor: entry.labor_cost
        }]));
      }).catch(() => { costKinds = new Map(); }).finally(() => {
        costKindsLoading = false;
        if (el.isConnected && view.costs) refreshCosts();
      });
    }
    const costNumber = (value) => (value === null || value === undefined || value === '' ? NaN : Number(value));
    /** What one line costs at its quantity, { material, labor }; null when it has no cost. */
    function ownCost(item){
      const quantity = Math.max(0, Number(item.quantity || 0) || 0);
      const book = costKinds?.get(pricebookIdOf(item)) || null;
      const material = costNumber(item.material_cost ?? book?.material);
      const labor = costNumber(item.labor_cost ?? book?.labor);
      if (Number.isFinite(material) || Number.isFinite(labor)) {
        const parts = { material: quantity * (Number.isFinite(material) ? material : 0), labor: quantity * (Number.isFinite(labor) ? labor : 0) };
        return parts.material + parts.labor > 0 || quantity === 0 ? parts : null;
      }
      const unit = costNumber(item.internal_cost ?? obj(item.pricebook_snapshot).internal_cost);
      if (!(unit > 0)) return null;
      return firstText(item.cost_kind, book?.kind) === 'labor' ? { material: 0, labor: quantity * unit } : { material: quantity * unit, labor: 0 };
    }
    /** A line and the lines under it, counted like its amount; `whole` counts
     *  it whether or not it is selected. Lines with no cost are counted apart,
     *  and the margin is read from what the lines with a cost are charged. */
    function costOf(item, whole = false){
      const total = { material: 0, labor: 0, price: 0, known: 0, unknown: 0 };
      const walk = (line, force) => {
        if (!force && !scopeItemSelected(line)) return;
        const own = ownCost(line);
        if (own) { total.material += own.material; total.labor += own.labor; total.price += lineAmount(line); total.known += 1; }
        else if (!arr(line.children).length) total.unknown += 1;
        arr(line.children).forEach((child) => walk(child, false));
      };
      walk(item, whole);
      return total;
    }
    const percentText = (value) => `${Math.round(value * 10) / 10}%`;
    function costLineHtml(cost){
      if (!cost.known) return `<span class="fmdw-lir-cost-none">${cost.unknown > 1 ? 'No costs in the price book' : 'No cost in the price book'}</span>`;
      const sum = cost.material + cost.labor;
      const parts = [];
      if (view.split) parts.push(`<span>Materials <b>${esc(moneyFromDollars(cost.material))}</b></span>`, `<span>Labor <b>${esc(moneyFromDollars(cost.labor))}</b></span>`);
      parts.push(`<span>Cost <b>${esc(moneyFromDollars(sum))}</b></span>`);
      if (view.margin) {
        const margin = cost.price - sum;
        parts.push(cost.price > 0
          ? `<span class="fmdw-lir-margin ${margin < 0 ? 'loss' : ''}" title="${cost.unknown ? 'What the lines with a cost are charged, less what they cost' : 'What is charged less what it costs'}">Margin <b>${esc(moneyFromDollars(margin))}</b> <em>${esc(percentText((margin / cost.price) * 100))}</em></span>`
          : `<span class="fmdw-lir-margin">Margin <b>—</b></span>`);
      }
      if (cost.unknown) parts.unshift(`<span class="fmdw-lir-cost-none" title="These lines have no cost in the price book, so neither their cost nor their price is counted here">${cost.unknown} without a cost</span>`);
      return parts.join('');
    }
    /** The cost subline under a row (`of`: row, base or group). */
    function costHtml(item, of = 'row'){
      if (!view.costs) return '';
      return `<div class="fmdw-lir-cost" data-fmdw-lir-cost="${esc(item.id)}" data-fmdw-cost-of="${of}">${costHtmlFor(item, of)}</div>`;
    }
    function costHtmlFor(item, of){
      if (of === 'group') return costLineHtml(costOf(item));
      return costLineHtml(costOf(of === 'base' ? { ...item, children: [] } : item, true));
    }
    function totalCostHtml(){
      const total = { material: 0, labor: 0, price: 0, known: 0, unknown: 0 };
      items.forEach((rootItem) => {
        const cost = costOf(rootItem);
        Object.keys(total).forEach((key) => { total[key] += cost[key]; });
      });
      return costLineHtml(total);
    }
    function refreshCosts(){
      el.querySelectorAll('[data-fmdw-lir-cost]').forEach((node) => {
        const found = findItem(items, node.dataset.fmdwLirCost);
        if (found) node.innerHTML = costHtmlFor(found.item, node.dataset.fmdwCostOf);
      });
      const total = el.querySelector('[data-fmdw-lir-cost-total]');
      if (total) total.innerHTML = totalCostHtml();
    }

    // ------------------------------------------------------------ modifiers
    // A modifier adjusts a line's quantity: waste from the price book, or one
    // added here (Steep +50%). Each is declared once on root.quantity_modifiers
    // ({ id, label, badge, color, operation, value }); a line lists the ones
    // applied to it in quantity_adjustments, and its quantity is base_quantity
    // with them applied in order, then rounded: the same steps as
    // pricebook/scope-generation.ts, so the server prices what is shown.
    const MODIFIER_COLORS = ['#e8a317', '#2e90fa', '#12b76a', '#f04438', '#7a5af8', '#ee46bc', '#0ba5ec', '#f97316', '#15b79e', '#6172f3', '#a15c07', '#667085'];
    const MODIFIER_OPERATIONS = [['percent', 'Percent', '+ %'], ['multiply', 'Multiplier', '×'], ['add', 'Add', '+']];
    /** Modifiers the scope declares, by id, plus any a line still carries
     *  after the section that declared it was removed. */
    function modifiers(){
      const byId = new Map();
      items.forEach((root) => arr(root.quantity_modifiers).map(obj).forEach((modifier) => {
        if (cleanText(modifier.id) && !byId.has(modifier.id)) byId.set(modifier.id, modifier);
      }));
      walkItems(items, (item) => arr(item.quantity_adjustments).map(obj).forEach((entry) => {
        if (cleanText(entry.id) && !byId.has(entry.id)) byId.set(entry.id, entry);
      }));
      return [...byId.values()];
    }
    const modifierById = (modifierId) => modifiers().find((modifier) => modifier.id === modifierId) || null;
    const modifierColor = (modifier) => (/^#[0-9a-f]{6}$/i.test(cleanText(obj(modifier).color)) ? cleanText(modifier.color) : MODIFIER_COLORS[0]);
    const badgeFor = (label) => (cleanText(label).match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase();
    const modifierLetter = (modifier) => firstText(obj(modifier).badge, badgeFor(obj(modifier).label)).slice(0, 2);
    /** A colour no other modifier uses, picked at random. */
    function unusedColor(){
      const used = new Set(modifiers().map(modifierColor));
      const free = MODIFIER_COLORS.filter((color) => !used.has(color));
      const pool = free.length ? free : MODIFIER_COLORS;
      return pool[Math.floor(Math.random() * pool.length)];
    }
    const affectedBy = (modifierId) => {
      let count = 0;
      walkItems(items, (item) => { if (arr(item.quantity_adjustments).some((entry) => obj(entry).id === modifierId)) count += 1; });
      return count;
    };
    const applyModifier = (quantity, adjustment) => {
      const value = Number(adjustment.value) || 0;
      if (adjustment.operation === 'multiply') return quantity * value;
      if (adjustment.operation === 'add') return quantity + value;
      return quantity * (1 + value / 100);
    };
    const roundQuantity = (value, rounding) => {
      const rule = obj(rounding);
      if (cleanText(rule.mode) === 'none') return Math.round(value * 1e4) / 1e4;
      const factor = 10 ** (Number(rule.decimals) || 0);
      const scaled = Math.round(value * factor * 1e6) / 1e6;
      return Math.max(0, (cleanText(rule.mode) === 'up' ? Math.ceil(scaled) : Math.round(scaled)) / factor);
    };
    /** The line's rounding, or the server's default for its unit (quantityRounding). */
    const roundingOf = (item) => {
      const declared = obj(item.quantity_rounding);
      if (cleanText(declared.mode)) return declared;
      const unit = cleanText(item.unit).toLowerCase();
      if (['sq', 'lf', 'ft', 'sf', 'sqft'].includes(unit)) return { mode: 'up', decimals: 0 };
      if (['ea', 'each', 'count', 'job', 'scope'].includes(unit)) return { mode: 'nearest', decimals: 0 };
      return { mode: 'nearest', decimals: 2 };
    };
    /** Quantity from the measured base and the modifiers on the line. A typed quantity is left alone. */
    function requantify(item){
      if (item.manual_quantity === true) return;
      const next = arr(item.quantity_adjustments).reduce((quantity, entry) => applyModifier(quantity, obj(entry)), Number(item.base_quantity) || 0);
      item.quantity = String(roundQuantity(next, roundingOf(item)));
    }
    const adjustmentOf = (modifier) => {
      const source = obj(modifier);
      return {
        id: source.id, label: source.label, badge: modifierLetter(source), color: modifierColor(source),
        operation: source.operation === 'multiply' || source.operation === 'add' ? source.operation : 'percent',
        ...(cleanText(source.variable) ? { variable: source.variable } : {}), value: Number(source.value) || 0
      };
    };
    /** Percent and multiplier say the same thing two ways (10% = × 1.1); an amount added has no equivalent. */
    const convertModifierValue = (value, from, to) => {
      if (from === to) return value;
      if (from === 'percent' && to === 'multiply') return Math.round((1 + value / 100) * 1e6) / 1e6;
      if (from === 'multiply' && to === 'percent') return Math.round((value - 1) * 100 * 1e4) / 1e4;
      return null;
    };
    const modifierEffect = (adjustment) => {
      const value = Number(adjustment.value) || 0;
      if (adjustment.operation === 'multiply') return `× ${formatNumber(value)}`;
      if (adjustment.operation === 'add') return `${value < 0 ? '−' : '+'} ${formatNumber(Math.abs(value))}`;
      return `${value < 0 ? '−' : '+'}${formatNumber(Math.abs(value))}%`;
    };
    const badgeHtml = (modifier, extra = '', tip = '') => `<span class="fmdw-lir-mod ${extra}" style="--fmdw-mod:${esc(modifierColor(modifier))}"${tip ? ` title="${esc(tip)}"` : ''}>${esc(modifierLetter(modifier))}</span>`;
    function modifierBadges(item){
      const adjustments = arr(item.quantity_adjustments).map(obj).filter((entry) => cleanText(entry.id));
      if (!adjustments.length) return '';
      const base = Number(item.base_quantity) || 0;
      return adjustments.map((entry) => {
        const modifier = { ...entry, ...obj(modifierById(entry.id)) };
        const label = firstText(modifier.label, 'Modifier');
        const tip = item.manual_quantity === true
          ? `${label}: this quantity was entered by hand, so ${label.toLowerCase()} is not applied to it.`
          : `${label} ${modifierEffect(entry)}: ${formatNumber(base)} ${item.unit || ''} measured becomes ${formatNumber(item.quantity)} ${item.unit || ''}${cleanText(roundingOf(item).mode) === 'up' ? ', rounded up' : ''}.`;
        return badgeHtml(modifier, item.manual_quantity === true ? 'off' : '', tip);
      }).join('');
    }
    /** The badges on a line, in a pill that opens its modifiers. A line with
     *  none shows a dotted circle while it is hovered. */
    function modifierPill(item){
      const badges = modifierBadges(item);
      if (ctx.readonly || isPackage(item)) return badges ? `<span class="fmdw-lir-mods">${badges}</span>` : '';
      return `<button type="button" class="fmdw-lir-mods ${badges ? '' : 'empty'}" data-fmdw-lir-mods title="Modifiers on this line">${badges || '<span class="fmdw-lir-mod none"></span>'}</button>`;
    }
    /** After a value or operation change: the Roof step and a later
     *  regenerate read a price book modifier's value from the measurements. */
    function syncModifierVariable(modifier, untouched){
      if (!cleanText(modifier.variable)) return;
      const value = convertModifierValue(Number(modifier.value) || 0, modifier.operation, firstText(modifier.variable_operation, modifier.operation));
      if (value === null) return;
      const next = { ...measurements(), [modifier.variable]: value };
      ctx.writePath('params.measurements', next);
      ctx.writePath('params.scope_generated_from', stampOf(basisOf(next)));
      // A regenerate would give these same lines, so they still count as generated.
      if (untouched) ctx.writePath('params.scope_generated_lines', linesStamp(items));
    }
    /** Change a modifier (name, badge, colour, operation, value) everywhere it
     *  is declared and on every line it applies to. */
    function updateModifier(modifierId, patch){
      const untouched = untouchedSinceGenerated();
      let declared = null;
      items.forEach((root) => arr(root.quantity_modifiers).forEach((modifier) => {
        if (obj(modifier).id !== modifierId) return;
        if (patch.operation && patch.operation !== modifier.operation && cleanText(modifier.variable) && !modifier.variable_operation) modifier.variable_operation = modifier.operation;
        Object.assign(modifier, patch);
        declared = declared || modifier;
      }));
      if (!declared) {
        const carried = modifierById(modifierId);
        if (!carried || !items.length) return;
        declared = { ...adjustmentOf(carried), ...patch };
        items[0].quantity_modifiers = [...arr(items[0].quantity_modifiers), declared];
      }
      const moves = 'operation' in patch || 'value' in patch;
      walkItems(items, (item) => {
        const entry = arr(item.quantity_adjustments).find((adjustment) => obj(adjustment).id === modifierId);
        if (!entry) return;
        Object.assign(entry, adjustmentOf(declared));
        if (moves) requantify(item);
      });
      commit();
      if (moves) syncModifierVariable(declared, untouched);
      ctx.requestPreview();
    }
    function addModifier(draft){
      if (!items.length) return null;
      const modifier = { ...adjustmentOf({ ...draft, id: uid('mod') }), description: '', custom: true };
      items[0].quantity_modifiers = [...arr(items[0].quantity_modifiers), modifier];
      commit();
      return modifier;
    }
    /** Delete a modifier added here, taking it off every line. */
    function removeModifier(modifierId){
      items.forEach((root) => { if (Array.isArray(root.quantity_modifiers)) root.quantity_modifiers = root.quantity_modifiers.filter((modifier) => obj(modifier).id !== modifierId); });
      walkItems(items, (item) => {
        const adjustments = arr(item.quantity_adjustments);
        if (!adjustments.some((entry) => obj(entry).id === modifierId)) return;
        item.quantity_adjustments = adjustments.filter((entry) => obj(entry).id !== modifierId);
        requantify(item);
      });
      commit();
      ctx.requestPreview();
    }
    /** Turn a modifier on or off for one line. A line with no measured base
     *  (added by hand) or a typed quantity takes its quantity as the base. */
    function setLineModifier(item, modifierId, on){
      const modifier = modifierById(modifierId);
      if (!modifier) return;
      const hasBase = item.base_quantity !== undefined && item.base_quantity !== null && item.base_quantity !== '' && Number.isFinite(Number(item.base_quantity));
      if (!hasBase || item.manual_quantity === true) {
        item.base_quantity = Math.max(0, Number(item.quantity) || 0);
        delete item.manual_quantity;
      }
      if (!cleanText(obj(item.quantity_rounding).mode)) item.quantity_rounding = roundingOf(item);
      const order = modifiers().map((entry) => entry.id);
      const kept = arr(item.quantity_adjustments).filter((entry) => obj(entry).id !== modifierId);
      item.quantity_adjustments = (on ? [...kept, adjustmentOf(modifier)] : kept).sort((a, b) => order.indexOf(obj(a).id) - order.indexOf(obj(b).id));
      requantify(item);
      commit();
      ctx.requestPreview();
    }
    /** The Modifiers popover. From the toolbar it is the list's settings:
     *  every modifier on the left, what the list shows on the right. From a
     *  line's pill (lineId) each modifier has a checkbox that applies it to
     *  that line. A modifier opens in an edit view (name, badge letter and
     *  colour, percent / multiplier / add, value); + Add modifier makes a new one. */
    function openModifiers(anchor, options = {}){
      document.querySelectorAll('.fmdw-mod-pop').forEach((existing) => existing.remove());
      const lineId = cleanText(options.lineId);
      const settings = !lineId;
      const pop = document.createElement('div');
      pop.className = `fmdw-attach-pop fmdw-mod-pop${settings ? ' fmdw-set-pop' : ''}`;
      if (lineId) pop.dataset.fmdwModLine = lineId;
      let editing = null;
      let draft = null;
      const line = () => (lineId ? findItem(items, lineId)?.item || null : null);
      const startEdit = (modifierId, look = false) => {
        const source = modifierId ? modifierById(modifierId) : null;
        editing = modifierId || 'new';
        draft = source
          ? { label: firstText(source.label), badge: modifierLetter(source), color: modifierColor(source), operation: adjustmentOf(source).operation, value: Number(source.value) || 0, look, autoBadge: false, custom: source.custom === true }
          : { label: '', badge: '', color: unusedColor(), operation: 'percent', value: 0, look, autoBadge: true, custom: true };
        draw();
        pop.querySelector(look ? '[data-fmdw-mod-letter]' : '[data-fmdw-mod-label]')?.focus();
      };
      const opSign = (operation) => (operation === 'multiply' ? '×' : '+');
      const editHtml = () => {
        const isNew = editing === 'new';
        return `
          <div class="fmdw-mod-edit" data-fmdw-mod-edit>
            <div class="fmdw-mod-edit-top">
              <button type="button" class="fmdw-mod-badge-btn" data-fmdw-mod-look title="Change the badge's letter or colour">${badgeHtml({ ...draft, badge: draft.badge || badgeFor(draft.label) }, 'big')}</button>
              <input type="text" data-fmdw-mod-label maxlength="40" placeholder="Name, such as Steep" value="${esc(draft.label)}">
            </div>
            <div class="fmdw-mod-look" ${draft.look ? '' : 'hidden'}>
              <label class="fmdw-mod-letter"><span>Letter</span><input type="text" data-fmdw-mod-letter maxlength="2" value="${esc(draft.badge || badgeFor(draft.label))}"></label>
              <span class="fmdw-mod-swatches" role="group" aria-label="Badge colour">${MODIFIER_COLORS.map((color) => `<button type="button" class="fmdw-mod-swatch ${color === draft.color ? 'on' : ''}" data-fmdw-mod-color="${color}" style="--fmdw-mod:${color}" title="Use this colour"></button>`).join('')}</span>
            </div>
            <div class="fmdw-mod-ops" role="group" aria-label="How it changes the quantity">${MODIFIER_OPERATIONS.map(([operation, label, sign]) => `<button type="button" class="${draft.operation === operation ? 'on' : ''}" data-fmdw-mod-op="${operation}"><b>${esc(sign)}</b> ${esc(label)}</button>`).join('')}</div>
            <div class="fmdw-mod-value-row">
              <span class="fmdw-lir-num"><i data-fmdw-mod-sign>${opSign(draft.operation)}</i><input type="number" step="any" ${draft.operation === 'multiply' ? 'min="0"' : ''} data-fmdw-mod-edit-value value="${esc(formatNumber(draft.value))}"><i data-fmdw-mod-unit>${draft.operation === 'percent' ? '%' : ''}</i></span>
              <small class="fmdw-mod-example" data-fmdw-mod-example></small>
            </div>
            <div class="fmdw-attach-actions">
              ${!isNew && draft.custom ? `<button type="button" class="fmdw-btn ghost danger" data-fmdw-mod-delete title="Delete this modifier and take it off every line"><i class="fas fa-trash-can"></i> Delete</button>` : ''}
              <button type="button" class="fmdw-btn ghost" data-fmdw-mod-cancel style="margin-left:auto">Cancel</button>
              <button type="button" class="fmdw-btn primary" data-fmdw-mod-save>${isNew ? (lineId ? 'Add to this line' : 'Add modifier') : 'Save'}</button>
            </div>
          </div>`;
      };
      const rowHtmlFor = (modifier, index) => {
        const item = line();
        const count = affectedBy(modifier.id);
        const on = !!item && arr(item.quantity_adjustments).some((entry) => obj(entry).id === modifier.id);
        const summary = lineId ? modifierEffect(modifier) : `${modifierEffect(modifier)} · ${count} line${count === 1 ? '' : 's'}`;
        return `
          <div class="fmdw-mod-row ${index === 0 ? 'first' : ''}" data-fmdw-mod-row="${esc(modifier.id)}">
            ${lineId ? `<input type="checkbox" data-fmdw-mod-apply="${esc(modifier.id)}" ${on ? 'checked' : ''} aria-label="Apply ${esc(modifier.label)} to this line">` : ''}
            <button type="button" class="fmdw-mod-badge-btn" data-fmdw-mod-open="${esc(modifier.id)}" data-fmdw-mod-open-look title="Change the badge">${badgeHtml(modifier)}</button>
            <span class="fmdw-mod-copy" ${lineId ? `data-fmdw-mod-toggle="${esc(modifier.id)}"` : `data-fmdw-mod-open="${esc(modifier.id)}"`}><strong>${esc(firstText(modifier.label, 'Modifier'))}</strong><small>${esc(summary)}</small></span>
            <button type="button" class="fmdw-icon-btn fmdw-mod-pen" data-fmdw-mod-open="${esc(modifier.id)}" title="Edit ${esc(firstText(modifier.label, 'this modifier'))}"><i class="fas fa-pen"></i></button>
          </div>`;
      };
      const switchHtml = (key, title, note, off = false) => `
        <button type="button" class="fmdw-set-switch" role="switch" data-fmdw-view="${key}" aria-checked="${view[key] && !off}" title="${esc(note)}" ${off ? 'disabled' : ''}>
          <span class="fmdw-toggle ${view[key] && !off ? 'on' : ''}"><i></i></span>
          <span class="fmdw-set-copy"><strong>${esc(title)}</strong><i class="fas fa-circle-info fmdw-mod-info" aria-hidden="true"></i></span>
        </button>`;
      const showHtml = () => `
        ${switchHtml('prices', 'Show prices', 'Unit prices, amounts and the total.')}
        ${switchHtml('costs', 'Show costs', 'What each line costs you, from your price book. Never on the document.')}
        <div class="fmdw-set-sub" ${view.costs ? '' : 'data-off'}>
          ${switchHtml('split', 'Materials and labor', 'Split each cost in two.', !view.costs)}
          ${switchHtml('margin', 'Show margin', 'The price less the cost.', !view.costs)}
        </div>`;
      const closeHtml = `<button type="button" class="fmdw-attach-x" data-fmdw-mod-close title="Close"><i class="fas fa-xmark"></i></button>`;
      const infoHtml = `<i class="fas fa-circle-info fmdw-mod-info" title="A modifier adjusts the quantity of every line it applies to, such as waste. Lines it touched show its badge."></i>`;
      const draw = () => {
        const list = modifiers();
        const item = line();
        const typed = !!item && item.manual_quantity === true;
        const modifiersHtml = editing ? editHtml() : `
            ${list.length ? list.map(rowHtmlFor).join('') : `<p class="fmdw-hint" style="margin:0">No modifiers yet. Lines generated from the price book carry the ones it defines, such as waste; add your own, such as Steep +50%.</p>`}
            ${typed ? `<p class="fmdw-hint fmdw-mod-note">This quantity was typed. A change here applies the modifiers to ${esc(formatNumber(item.quantity))} ${esc(item.unit || '')}.</p>` : ''}
            ${items.length ? `<button type="button" class="fmdw-mod-add" data-fmdw-mod-new><i class="fas fa-plus"></i> Add modifier</button>` : ''}`;
        pop.innerHTML = settings ? `
          <div class="fmdw-attach-head"><span><i class="fas fa-sliders"></i> Settings</span>${closeHtml}</div>
          <div class="fmdw-set-cols">
            <section class="fmdw-set-col" data-fmdw-set-modifiers><h4>Modifiers ${infoHtml}</h4>${modifiersHtml}</section>
            <section class="fmdw-set-col fmdw-set-show" data-fmdw-set-show><h4>Show</h4>${showHtml()}</section>
          </div>` : `
          <div class="fmdw-attach-head"><span><i class="fas fa-sliders"></i> Modifiers on this line ${infoHtml}</span>${closeHtml}</div>
          ${modifiersHtml}`;
        wire();
        refreshExample();
      };
      const refreshExample = () => {
        const example = pop.querySelector('[data-fmdw-mod-example]');
        if (!example || !draft) return;
        const item = line();
        if (!item) { example.textContent = `10 becomes ${formatNumber(applyModifier(10, draft))}`; return; }
        // This line with its other modifiers and this one as edited.
        const hasBase = item.manual_quantity !== true && Number.isFinite(Number(item.base_quantity)) && item.base_quantity !== null && item.base_quantity !== undefined && item.base_quantity !== '';
        const base = hasBase ? Number(item.base_quantity) : Math.max(0, Number(item.quantity) || 0);
        const others = arr(item.quantity_adjustments).map(obj).filter((entry) => entry.id !== editing);
        const result = roundQuantity([...others, draft].reduce((quantity, entry) => applyModifier(quantity, entry), base), roundingOf(item));
        const unit = cleanText(item.unit);
        const applied = editing === 'new' || arr(item.quantity_adjustments).some((entry) => obj(entry).id === editing);
        example.textContent = `${applied ? 'This line' : 'With it, this line'}: ${formatNumber(base)}${unit ? ` ${unit}` : ''} becomes ${formatNumber(result)}${unit ? ` ${unit}` : ''}`;
      };
      const save = () => {
        const label = cleanText(draft.label);
        if (!label) { pop.querySelector('[data-fmdw-mod-label]')?.focus(); return; }
        const fields = { label, badge: (cleanText(draft.badge) || badgeFor(label)).toUpperCase().slice(0, 2), color: draft.color, operation: draft.operation, value: Number(draft.value) || 0 };
        if (editing === 'new') {
          const added = addModifier(fields);
          const item = line();
          if (added && item) setLineModifier(item, added.id, true);
        } else {
          updateModifier(editing, fields);
        }
        editing = null;
        draft = null;
        render();
        draw();
      };
      const wire = () => {
        pop.querySelector('[data-fmdw-mod-close]')?.addEventListener('click', close);
        pop.querySelectorAll('[data-fmdw-view]').forEach((button) => button.addEventListener('click', () => {
          setView(button.dataset.fmdwView, !view[button.dataset.fmdwView]);
          draw();
          pop.querySelector(`[data-fmdw-view="${button.dataset.fmdwView}"]`)?.focus();
        }));
        pop.querySelector('[data-fmdw-mod-new]')?.addEventListener('click', () => startEdit(null));
        pop.querySelectorAll('[data-fmdw-mod-open]').forEach((target) => target.addEventListener('click', () => startEdit(target.dataset.fmdwModOpen, target.hasAttribute('data-fmdw-mod-open-look'))));
        const toggle = (modifierId, on) => {
          const item = line();
          if (!item) return;
          setLineModifier(item, modifierId, on);
          render();
          draw();
        };
        pop.querySelectorAll('[data-fmdw-mod-apply]').forEach((box) => box.addEventListener('change', () => toggle(box.dataset.fmdwModApply, box.checked)));
        pop.querySelectorAll('[data-fmdw-mod-toggle]').forEach((copy) => copy.addEventListener('click', () => {
          const box = [...pop.querySelectorAll('[data-fmdw-mod-apply]')].find((input) => input.dataset.fmdwModApply === copy.dataset.fmdwModToggle);
          if (box) toggle(copy.dataset.fmdwModToggle, !box.checked);
        }));
        if (!editing) return;
        const labelInput = pop.querySelector('[data-fmdw-mod-label]');
        const letterInput = pop.querySelector('[data-fmdw-mod-letter]');
        const paintBadge = () => {
          const badge = pop.querySelector('[data-fmdw-mod-look] .fmdw-lir-mod');
          if (!badge) return;
          badge.textContent = (cleanText(draft.badge) || badgeFor(draft.label)).toUpperCase().slice(0, 2);
          badge.style.setProperty('--fmdw-mod', draft.color);
        };
        labelInput?.addEventListener('input', () => {
          draft.label = labelInput.value;
          // The letter follows the name until it is changed by hand.
          if (draft.autoBadge) { draft.badge = badgeFor(draft.label); if (letterInput) letterInput.value = draft.badge; }
          paintBadge();
        });
        labelInput?.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); save(); } });
        letterInput?.addEventListener('input', () => { draft.badge = cleanText(letterInput.value).toUpperCase(); draft.autoBadge = !draft.badge; paintBadge(); });
        pop.querySelector('[data-fmdw-mod-look]')?.addEventListener('click', () => {
          draft.look = !draft.look;
          pop.querySelector('.fmdw-mod-look').hidden = !draft.look;
          if (draft.look) letterInput?.focus();
        });
        pop.querySelectorAll('[data-fmdw-mod-color]').forEach((swatch) => swatch.addEventListener('click', () => {
          draft.color = swatch.dataset.fmdwModColor;
          pop.querySelectorAll('[data-fmdw-mod-color]').forEach((other) => other.classList.toggle('on', other === swatch));
          paintBadge();
        }));
        const valueInput = pop.querySelector('[data-fmdw-mod-edit-value]');
        valueInput?.addEventListener('input', () => { draft.value = Number(valueInput.value) || 0; refreshExample(); });
        valueInput?.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); draft.value = Number(valueInput.value) || 0; save(); } });
        pop.querySelectorAll('[data-fmdw-mod-op]').forEach((button) => button.addEventListener('click', () => {
          const next = button.dataset.fmdwModOp;
          if (next === draft.operation) return;
          // 10% becomes × 1.1 and back; an amount added starts from what was typed.
          const converted = convertModifierValue(Number(draft.value) || 0, draft.operation, next);
          draft.value = converted === null ? (next === 'multiply' ? 1 : Number(draft.value) || 0) : converted;
          draft.operation = next;
          pop.querySelectorAll('[data-fmdw-mod-op]').forEach((other) => other.classList.toggle('on', other === button));
          pop.querySelector('[data-fmdw-mod-sign]').textContent = opSign(next);
          pop.querySelector('[data-fmdw-mod-unit]').textContent = next === 'percent' ? '%' : '';
          valueInput.value = formatNumber(draft.value);
          if (next === 'multiply') valueInput.min = '0'; else valueInput.removeAttribute('min');
          refreshExample();
        }));
        pop.querySelector('[data-fmdw-mod-cancel]')?.addEventListener('click', () => { editing = null; draft = null; draw(); });
        pop.querySelector('[data-fmdw-mod-save]')?.addEventListener('click', save);
        pop.querySelector('[data-fmdw-mod-delete]')?.addEventListener('click', async () => {
          const modifierId = editing;
          const modifier = modifierById(modifierId);
          const count = affectedBy(modifierId);
          // The portal's confirm answers with a promise (PlatformUI), a plain page's synchronously: await both.
          if (count && !(await root.confirm(`Delete "${firstText(modifier?.label, 'this modifier')}" and take it off ${count} line${count === 1 ? '' : 's'}?`))) return;
          removeModifier(modifierId);
          editing = null;
          draft = null;
          render();
          draw();
        });
      };
      // Escape backs out of the edit view, then closes. Catch it in window
      // capture, ahead of the portal's modal stack, which would close the project window.
      const onEscape = (event) => {
        if (event.key !== 'Escape') return;
        if (!pop.isConnected) { window.removeEventListener('keydown', onEscape, true); return; }
        event.preventDefault();
        event.stopImmediatePropagation();
        if (editing) { editing = null; draft = null; draw(); } else close();
      };
      const close = () => {
        document.removeEventListener('mousedown', onDown, true);
        window.removeEventListener('keydown', onEscape, true);
        pop.remove();
      };
      const onDown = (event) => {
        if (!pop.isConnected) { close(); return; }
        if (!pop.contains(event.target) && !anchor.contains(event.target)) close();
      };
      draw();
      document.body.appendChild(pop);
      placePopover(pop, anchor, settings ? 620 : 340);
      window.addEventListener('keydown', onEscape, true);
      setTimeout(() => document.addEventListener('mousedown', onDown, true), 0);
      if (options.create) startEdit(null);
    }

    // ------------------------------------------------------------- variants
    // A line's colors and options (variant_dimensions) live on the line, not
    // as lines of their own. One value per dimension is selected: it sets the
    // unit price and prints on the proposal. `variant_offered` lists the
    // values the customer may be offered. A value can rule out values of
    // another dimension (excludes).
    const openVariants = new Set();
    // View state of the tree: which items have their sub-lines folded away,
    // and which choice groups are shown side by side. A workflow can open its
    // groups in compare (item.compare: true, or a list of group ids).
    const folded = new Set();
    const compared = new Map();
    const compareDefault = (groupId) => ctx.item.compare === true || arr(ctx.item.compare).includes(cleanText(groupId).split(':').pop()) || arr(ctx.item.compare).includes(groupId);
    const isCompared = (groupId) => (compared.has(groupId) ? compared.get(groupId) : compareDefault(groupId));
    const lineCount = (item) => { let n = 0; walkItems(item.children, () => { n += 1; }); return n; };
    const foldHtml = (item) => (arr(item.children).length ? `<button type="button" class="fmdw-lir-fold ${folded.has(item.id) ? 'folded' : ''}" data-fmdw-lir-fold="${esc(item.id)}" title="${folded.has(item.id) ? 'Show' : 'Hide'} the ${lineCount(item)} lines under this" aria-expanded="${!folded.has(item.id)}"><i class="fas fa-chevron-down"></i></button>` : '');
    const foldCountHtml = (item) => (arr(item.children).length ? `<span class="fmdw-lir-fold-count" data-fmdw-fold-count="${esc(item.id)}" ${folded.has(item.id) ? '' : 'hidden'}>${lineCount(item)} lines</span>` : '');
    /** The name and description as shown, each renamed for this estimate by a
     *  double-click or by its pen, which shows on hover (always on touch). */
    const penHtml = (label) => (ctx.readonly ? '' : `<button type="button" class="fmdw-lir-pen" data-fmdw-rename-pen title="${label}" aria-label="${label}"><i class="fas fa-pen"></i></button>`);
    const nameHtml = (item, fallback) => `<strong data-fmdw-rename="name" title="Double-click to rename for this estimate">${esc(firstText(item.display_name, item.name, fallback))}${penHtml('Rename for this estimate')}</strong>`;
    const descHtml = (item) => (item.description ? `<small class="fmdw-lir-desc" data-fmdw-rename="description" title="Double-click to edit"><span class="fmdw-lir-desc-text">${esc(item.description)}</span>${penHtml('Edit description for this estimate')}</small>` : '');
    const dimensionsOf = (item) => arr(item.variant_dimensions).map(obj).filter((dimension) => cleanText(dimension.id) && arr(dimension.values).length);
    /** A dimension left off the contract: nothing offered, nothing chosen, no price change. */
    const omittedOf = (item, dimension) => obj(item.variant_omitted)[dimension.id] === true;
    const offeredOf = (item, dimension) => {
      if (omittedOf(item, dimension)) return [];
      const listed = obj(item.variant_offered)[dimension.id];
      return Array.isArray(listed) ? listed.map(cleanText) : arr(dimension.values).map((value) => cleanText(obj(value).id));
    };
    const selectedOf = (item, dimension) => cleanText(obj(item.selected_variants)[dimension.id]);
    /** Values of `dimension` that another dimension's selected value rules out. */
    function excludedOf(item, dimension){
      const out = new Set();
      dimensionsOf(item).forEach((other) => {
        if (other.id === dimension.id) return;
        const chosen = arr(other.values).map(obj).find((value) => cleanText(value.id) === selectedOf(item, other));
        arr(obj(obj(chosen).excludes)[dimension.id]).forEach((id) => out.add(cleanText(id)));
      });
      return out;
    }
    /** Keep every selection legal, then set the price, summary and variables. */
    function applyVariants(item){
      const dimensions = dimensionsOf(item);
      if (!dimensions.length) return;
      const selected = { ...obj(item.selected_variants) };
      dimensions.forEach((dimension) => {
        const excluded = excludedOf({ ...item, selected_variants: selected }, dimension);
        const offered = offeredOf(item, dimension);
        const ids = arr(dimension.values).map((value) => cleanText(obj(value).id));
        const allowed = ids.filter((id) => !excluded.has(id));
        // "" is a real answer: no default, the customer (or nobody) decides.
        if (omittedOf(item, dimension)) selected[dimension.id] = '';
        else if (selected[dimension.id] === '') { /* left without a default on purpose */ }
        else if (!allowed.includes(cleanText(selected[dimension.id]))) selected[dimension.id] = allowed.find((id) => offered.includes(id)) || allowed[0] || ids[0];
      });
      item.selected_variants = selected;
      let price = Number(item.variant_base_price);
      if (Number.isFinite(price)) {
        dimensions.forEach((dimension) => {
          const adjustment = obj(obj(arr(dimension.values).map(obj).find((value) => cleanText(value.id) === cleanText(selected[dimension.id]))).adjustment);
          if (adjustment.operation === 'add') price += Number(adjustment.value) || 0;
          else if (adjustment.operation === 'multiply') price *= Number(adjustment.value) || 1;
        });
        item.unit_price = Math.round(price * 100) / 100;
      }
      item.variant_summary = dimensions.map((dimension) => cleanText(obj(arr(dimension.values).map(obj).find((value) => cleanText(value.id) === cleanText(selected[dimension.id]))).label)).filter(Boolean).join(' · ');
      item.variables = { ...obj(item.variables), ...selected };
    }
    const valuePriceText = (value) => {
      const adjustment = obj(obj(value).adjustment);
      if (adjustment.operation === 'multiply') return `× ${formatNumber(adjustment.value)}`;
      const amount = adjustment.operation === 'add' ? Number(adjustment.value) || 0 : 0;
      return `${amount < 0 ? '−' : '+'}$${formatNumber(Math.abs(amount))}`;
    };
    function variantChipHtml(item){
      const dimensions = dimensionsOf(item);
      if (!dimensions.length) return '';
      const color = dimensions.find((dimension) => dimension.kind === 'color');
      const swatch = color ? cleanText(obj(arr(color.values).map(obj).find((value) => cleanText(value.id) === selectedOf(item, color))).hex) : '';
      const summary = firstText(item.variant_summary, dimensions.map((dimension) => dimension.label).join(' · '));
      return `<button type="button" class="fmdw-lir-variant-chip ${openVariants.has(item.id) ? 'open' : ''}" data-fmdw-lir-variants title="Colors and options for this line">${swatch ? `<i class="fmdw-var-sw" style="background:${esc(swatch)}"></i>` : ''}<span>${esc(summary)}</span><i class="fas fa-chevron-down"></i></button>`;
    }
    /** Black or white, whichever reads on this color. */
    function inkOn(hex){
      const match = /^#?([0-9a-f]{6})$/i.exec(cleanText(hex));
      if (!match) return '#101828';
      const value = parseInt(match[1], 16);
      const luminance = (0.299 * (value >> 16) + 0.587 * ((value >> 8) & 255) + 0.114 * (value & 255)) / 255;
      return luminance > 0.62 ? '#101828' : '#ffffff';
    }
    /** Every tile is a toggle for "offered"; the star marks the default, and there may be none. */
    function variantPanelHtml(item){
      const dimensions = dimensionsOf(item);
      if (!dimensions.length) return '';
      return `
        <div class="fmdw-lir-variants-wrap ${openVariants.has(item.id) ? 'open' : ''}" data-fmdw-var-wrap><div class="fmdw-lir-variants-clip"><div class="fmdw-lir-variants">
          ${dimensions.map((dimension) => {
            const omitted = omittedOf(item, dimension);
            const offered = offeredOf(item, dimension);
            const excluded = excludedOf(item, dimension);
            const values = arr(dimension.values).map(obj);
            const chosen = values.find((value) => cleanText(value.id) === selectedOf(item, dimension));
            const name = cleanText(dimension.label).toLowerCase();
            const status = omitted ? `not on this proposal` : `${offered.length} of ${values.length} \u00b7 ${chosen ? `default ${esc(chosen.label)}` : 'no default'}`;
            return `
              <div class="fmdw-var-dim ${omitted ? 'omitted' : ''}" data-fmdw-var-dim="${esc(dimension.id)}">
                <div class="fmdw-var-head">
                  ${ctx.readonly
                    ? `<strong>${esc(dimension.label)}</strong>`
                    : `<label class="fmdw-var-include" title="${omitted ? `Add ${esc(name)} to this proposal` : `On this proposal \u2014 untick to leave ${esc(name)} off entirely`}"><input type="checkbox" data-fmdw-var-include ${omitted ? '' : 'checked'}><i class="fas fa-check"></i><strong>${esc(dimension.label)}</strong></label>`}
                  <small>${status}</small>
                  ${ctx.readonly || omitted ? '' : `<button type="button" class="fmdw-var-all" data-fmdw-var-all title="${offered.length === values.length ? 'Stop offering every one' : 'Offer every one'}">${offered.length === values.length ? 'None' : 'All'}</button>`}
                </div>
                <div class="fmdw-var-tiles">
                  ${values.map((value) => {
                    const id = cleanText(value.id);
                    const isExcluded = excluded.has(id);
                    const isOffered = offered.includes(id) && !isExcluded;
                    const isDefault = !omitted && selectedOf(item, dimension) === id;
                    const face = dimension.kind === 'color' ? firstText(value.hex, '#d0d5dd') : '#eef1f6';
                    const tip = isExcluded ? `${value.label} is not available with the options selected` : (isOffered ? `${value.label} is offered \u2014 click to stop offering it` : `${value.label} is not offered \u2014 click to offer it`);
                    return `
                      <div class="fmdw-var-tile ${isDefault ? 'default' : ''} ${isOffered ? '' : 'off'} ${isExcluded ? 'excluded' : ''}" data-fmdw-var-value="${esc(id)}">
                        <button type="button" class="fmdw-var-face" data-fmdw-var-toggle style="background:${esc(face)};color:${inkOn(face)}" title="${esc(tip)}" aria-pressed="${isOffered}" ${isExcluded || omitted || ctx.readonly ? 'disabled' : ''}><b>${esc(valuePriceText(value))}</b></button>
                        ${ctx.readonly || isExcluded || omitted ? '' : `<button type="button" class="fmdw-var-star" data-fmdw-var-default title="${isDefault ? 'This is the default \u2014 click for no default' : 'Make this the default'}" aria-pressed="${isDefault}"><i class="fas fa-star"></i></button>`}
                        <span>${esc(value.label)}</span>
                      </div>`;
                  }).join('')}
                </div>
              </div>`;
          }).join('')}
        </div></div></div>`;
    }

    // ------------------------------------------------------- add an option
    /** Search the price book items that fit a choice group and add one. */
    async function openAddOption(anchor, groupId){
      document.querySelectorAll('.fmdw-mod-pop').forEach((existing) => existing.remove());
      const host = (() => {
        let match = null;
        walkItems(items, (item) => { if (!match && arr(item.children).some((child) => choiceGroupOf(child) === groupId)) match = item; });
        return match;
      })();
      if (!host) return;
      const rootOf = items.find((rootItem) => rootItem === host || findItem(rootItem.children, host.id)) || host;
      const pop = document.createElement('div');
      pop.className = 'fmdw-attach-pop fmdw-mod-pop';
      const title = groupTitle(groupId, arr(host.children).filter((child) => choiceGroupOf(child) === groupId));
      let candidates = null;
      let failed = false;
      const present = () => new Set(arr(host.children).filter((child) => choiceGroupOf(child) === groupId).map((child) => firstText(obj(child.pricebook_ref).item_id, obj(child.pricebook_ref).catalog_item_id)));
      const close = () => { document.removeEventListener('mousedown', onDown, true); pop.remove(); };
      const onDown = (event) => { if (!pop.contains(event.target) && !anchor.contains(event.target)) close(); };
      const draw = (query = '') => {
        const needle = cleanText(query).toLowerCase();
        const have = present();
        const rows = arr(candidates).filter((line) => !have.has(firstText(obj(line.pricebook_ref).item_id))).filter((line) => !needle || `${line.name} ${line.description}`.toLowerCase().includes(needle));
        pop.querySelector('[data-fmdw-opt-list]').innerHTML = candidates === null
          ? `<p class="fmdw-hint" style="margin:0"><i class="fas fa-circle-notch fa-spin"></i> Loading ${esc(title.toLowerCase())} options…</p>`
          : (failed ? `<p class="fmdw-hint" style="margin:0">The price book could not be searched. Use Pricebook to add a line instead.</p>`
          : (rows.length ? rows.map((line) => `
              <button type="button" class="fmdw-opt-row" data-fmdw-opt-add="${esc(firstText(obj(line.pricebook_ref).item_id))}">
                <span><strong>${esc(firstText(line.display_name, line.name))}</strong>${line.description ? `<small>${esc(line.description)}</small>` : ''}</span>
                <b>${esc(moneyFromDollars(Number(line.unit_price) || 0))}<i>/${esc(line.unit || 'ea')}</i></b>
              </button>`).join('') : `<p class="fmdw-hint" style="margin:0">${needle ? 'Nothing matches that search.' : `Every ${esc(title.toLowerCase())} in your price book is already an option here.`}</p>`));
        pop.querySelectorAll('[data-fmdw-opt-add]').forEach((button) => button.addEventListener('click', () => {
          const line = arr(candidates).find((entry) => firstText(obj(entry.pricebook_ref).item_id) === button.dataset.fmdwOptAdd);
          if (!line) return;
          const added = normalizeScopeItem({ ...clone(line), selection: { ...obj(line.selection), group_id: groupId, selected: false, default_selected: false } });
          const lastIndex = host.children.reduce((last, child, index) => (choiceGroupOf(child) === groupId ? index : last), host.children.length - 1);
          host.children.splice(lastIndex + 1, 0, added);
          commit();
          ctx.requestPreview();
          close();
          render();
        }));
      };
      pop.innerHTML = `
        <div class="fmdw-attach-head"><span><i class="fas fa-plus"></i> Add ${esc(title.toLowerCase())} option</span><button type="button" class="fmdw-attach-x" data-fmdw-opt-close title="Close"><i class="fas fa-xmark"></i></button></div>
        <input type="text" data-fmdw-opt-search placeholder="Search ${esc(title.toLowerCase())} in your price book">
        <div class="fmdw-opt-list" data-fmdw-opt-list></div>`;
      pop.querySelector('[data-fmdw-opt-close]').addEventListener('click', close);
      pop.querySelector('[data-fmdw-opt-search]').addEventListener('input', (event) => draw(event.target.value));
      document.body.appendChild(pop);
      draw();
      placePopover(pop, anchor, 400);
      setTimeout(() => { document.addEventListener('mousedown', onDown, true); pop.querySelector('[data-fmdw-opt-search]')?.focus(); }, 0);
      try {
        candidates = arr(await services.scopeCandidates(cleanText(rootOf.scope_template_id), groupId, clone(measurements()))).map(obj);
      } catch (e) { candidates = []; failed = true; }
      if (!pop.isConnected) return;
      draw(pop.querySelector('[data-fmdw-opt-search]')?.value || '');
      placePopover(pop, anchor, 400);
    }

    // ------------------------------------------------------------ generate
    async function generate(){
      if (generating || ctx.readonly) return;
      if (typeof services.generateScopeItems !== 'function') {
        generateNote = 'Automatic generation is not available in this session — add lines by hand or from the price book.';
        render();
        return;
      }
      if (!selection().length) {
        generateNote = 'This document has no scope to generate from — add lines by hand or from the price book.';
        render();
        return;
      }
      generating = true;
      generateNote = '';
      render();
      try {
        const used = clone(measurements());
        const state = structureState();
        let roots = [];
        if (pricesPerStructure(state)) {
          // One section per structure, each from its own measurements. Piece ids
          // carry the structure so each keeps its own choices.
          for (const { structure, values } of structurePricingMeasurements(state, used)) {
            const pieces = selection().map((piece, index) => {
              const entry = obj(clone(piece));
              return { ...entry, id: `${firstText(entry.id, `piece_${firstText(entry.template_id, 'scope')}_${index}`)}@${structureIdText(structure.id)}` };
            });
            const generated = arr(await services.generateScopeItems(pieces, clone(values))).map(normalizeScopeItem);
            generated.forEach((rootItem) => roots.push(tagStructureScope(rootItem, structure)));
          }
          const seen = new Set();
          walkItems(roots, (item) => { if (seen.has(item.id)) item.id = uid('scope'); seen.add(item.id); });
        } else {
          roots = arr(await services.generateScopeItems(clone(selection()), clone(used))).map(normalizeScopeItem);
        }
        if (roots.length) {
          items = roots;
          walkItems(items, applyVariants);
          commit();
          ctx.writePath('params.scope_generated_from', stampOf(basisOf(used)));
          ctx.writePath('params.scope_generated_lines', linesStamp(items));
          ctx.requestPreview();
        } else {
          generateNote = 'Generation produced no lines — add them by hand or from the price book.';
        }
      } catch (e) {
        // The server says why (e.g. the organization removed the assembly this work uses); keep its reason.
        const why = String(e?.message || '').trim().replace(/\.$/, '');
        generateNote = `Could not generate lines${why ? `: ${why}` : ''} — add them by hand or from the price book.`;
      }
      generating = false;
      if (el.isConnected) render();
    }

    function attachThumbHtml(item){
      const entry = obj(arr(item.media)[0]);
      const hasVideo = !!firstText(obj(item.video).url);
      let url = firstText(entry.url);
      const mediaId = firstText(entry.media_id);
      if (!url && mediaId && typeof obj(ctx.services).media?.url === 'function') {
        try { url = cleanText(obj(ctx.services).media.url(mediaId)); } catch (e) { url = ''; }
      }
      if (url) return `<span class="fmdw-li-thumb" title="${esc(entry.caption || 'Attached photo')}"><img src="${esc(url)}" alt=""></span>`;
      if (mediaId || hasVideo) return `<span class="fmdw-li-thumb video" title="${esc(hasVideo ? 'Attached video' : 'Attached photo')}"><i class="fas ${hasVideo ? 'fa-circle-play' : 'fa-image'}"></i></span>`;
      return '';
    }
    const hasAttachment = (item) => arr(item.media).length > 0 || !!firstText(obj(item.video).url);

    /** One editable line. `pick` adds the radio/checkbox that decides whether
     *  the line is priced. The description shows on hover or focus. With
     *  prices hidden a line is its quantity; with costs shown a subline says
     *  what it costs (`of`: base for a group's own price). */
    function rowHtml(item, pick, of = 'row'){
      const on = scopeItemSelected(item);
      const control = pick === 'choice'
        ? `<input type="radio" name="fmdw-lir-${esc(choiceGroupOf(item))}" data-fmdw-lir-choose ${on ? 'checked' : ''} ${ctx.readonly ? 'disabled' : ''} title="Price and print this option">`
        : (pick === 'optional' ? `<input type="checkbox" data-fmdw-lir-toggle ${on ? 'checked' : ''} ${ctx.readonly ? 'disabled' : ''} title="Include this line">` : '');
      return `
        <div class="fmdw-lir-row ${on ? '' : 'off'} ${control ? 'pick' : ''}" data-fmdw-lir="${esc(item.id)}">
          ${control ? `<span class="fmdw-lir-pick">${control}</span>` : ''}
          <div class="fmdw-lir-name">
            <span class="fmdw-lir-name-line">${foldHtml(item)}${attachThumbHtml(item)}${nameHtml(item, 'Line item')}${foldCountHtml(item)}${modifierPill(item)}${pick === 'optional' && customerPicks(item) ? `<span class="fmdw-li-flag optional">Optional</span>` : ''}${variantChipHtml(item)}</span>
            ${descHtml(item)}
          </div>
          <div class="fmdw-lir-nums">
            ${isPackage(item) ? '' : `<label class="fmdw-lir-num" title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_9c689ddee2f502","Quantity") ?? "Quantity")}"><input type="number" step="any" min="0" data-fmdw-lir-qty value="${esc(formatNumber(item.quantity))}" ${ctx.readonly ? 'disabled' : ''}><i>${esc(item.unit || 'ea')}</i></label>
            ${view.prices ? `<span class="fmdw-lir-x">×</span>
            <label class="fmdw-lir-num price" title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_c68827ddeaf565","Unit price ($)") ?? "Unit price ($)")}"><i>$</i><input type="number" step="0.01" min="0" data-fmdw-lir-price value="${esc(Number(item.unit_price || 0).toFixed(2))}" ${ctx.readonly ? 'disabled' : ''}></label>` : ''}`}
            ${view.prices ? `<b class="fmdw-lir-amount" data-fmdw-lir-amount="${esc(item.id)}" ${on ? '' : `title="Not selected — this is what ${isPackage(item) ? 'this option costs' : 'it would add'}"`}>${esc(moneyFromDollars(rowAmount(item)))}</b>` : ''}
          </div>
          ${ctx.readonly ? '' : `<div class="fmdw-lir-actions">
            <button type="button" class="fmdw-icon-btn ${hasAttachment(item) ? 'has-media' : ''}" data-fmdw-lir-attach title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_74c8aa88118d1c","Attach photo or video") ?? "Attach photo or video")}"><i class="fas fa-camera"></i></button>
            <button type="button" class="fmdw-icon-btn danger" data-fmdw-lir-remove title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_f643f568915438","Remove") ?? "Remove")}"><i class="fas fa-xmark"></i></button>
          </div>`}
          ${costHtml(item, of)}
          ${variantPanelHtml(item)}
        </div>`;
    }

    /** Children in order, with each choice group rendered once, together. */
    function childrenHtml(children){
      const out = [];
      const done = new Set();
      arr(children).forEach((child) => {
        const groupId = choiceGroupOf(child);
        if (groupId) {
          if (done.has(groupId)) return;
          done.add(groupId);
          const options = arr(children).filter((other) => choiceGroupOf(other) === groupId);
          const customer = options.some(customerPicks);
          const comparing = isCompared(groupId);
          out.push(`
            <div class="fmdw-lir-choice ${comparing ? 'comparing' : ''}">
              <div class="fmdw-lir-choice-head">
                <strong>${esc(groupTitle(groupId, options))}</strong>
                <span class="fmdw-li-flag choice" title="${customer ? 'The selected option is your recommendation: the proposal prices it, and the customer can switch before approving.' : 'The selected option is the one this proposal prices and prints.'}">${customer ? 'Customer can choose' : 'Choose one'}</span>
                ${ctx.readonly || typeof services.scopeCandidates !== 'function' || options.some(isPackage) ? '' : `<button type="button" class="fmdw-lir-add-option" data-fmdw-lir-add-option="${esc(groupId)}" title="Add another option from your price book"><i class="fas fa-plus"></i> Add option</button>`}
                <span class="fmdw-lir-view" role="group" aria-label="How to show these options">
                  <button type="button" class="${comparing ? '' : 'on'}" data-fmdw-lir-view="list" data-fmdw-lir-view-group="${esc(groupId)}" title="One under another"><i class="fas fa-list"></i> List</button>
                  <button type="button" class="${comparing ? 'on' : ''}" data-fmdw-lir-view="compare" data-fmdw-lir-view-group="${esc(groupId)}" title="Side by side"><i class="fas fa-table-columns"></i> Compare</button>
                </span>
              </div>
              ${comparing ? compareHtml(options) : `<div class="fmdw-lir-children">
                ${options.map((option) => rowHtml(option, 'choice') + nestedHtml(option)).join('')}
              </div>`}
            </div>`);
          return;
        }
        out.push(rowHtml(child, isOptional(child) ? 'optional' : '') + nestedHtml(child));
      });
      return out.join('');
    }
    const nestedHtml = (item) => (arr(item.children).length ? `<div class="fmdw-lir-fold-body ${folded.has(item.id) ? 'folded' : ''}" data-fmdw-fold-body="${esc(item.id)}"><div class="fmdw-lir-children">${childrenHtml(item.children)}</div></div>` : '');
    /** The same line in every column: the price book item, or else the name. */
    const compareKey = (line) => {
      const ref = obj(line.pricebook_ref);
      const id = firstText(ref.item_id, ref.catalog_item_id);
      return id ? `pb:${id}` : `name:${firstText(line.display_name, line.name).toLowerCase()}`;
    };
    /** A typed amount: "$1,250.50" or "1250.5". NaN when it is not a number. */
    const amountTyped = (text) => {
      const digits = String(text ?? '').replace(/[^0-9.\-]/g, '');
      return digits === '' ? NaN : Number(digits);
    };
    const amountText = (dollars) => (Number(dollars) || 0).toLocaleString((globalThis.PlatformLanguage?.formatLocale?.('en-US') || 'en-US'), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    /** The columns' widths: the chosen option a little wider than the others. */
    const compareColumns = (options) => options.map((option) => (options.length > 1 && scopeItemSelected(option) ? 'minmax(0,1.3fr)' : 'minmax(0,1fr)')).join(' ');
    const lastColumns = new Map();
    /**
     * The options of a choice group as columns, so prices can be read across.
     * The chosen option is a little wider and is edited in place: a line's
     * name and price, a line added from the price book (+ at the bottom), a
     * line taken off. Hovering a line marks the same line in every column.
     */
    function compareHtml(options){
      const group = cleanText(choiceGroupOf(options[0]));
      const column = (option) => {
        const on = scopeItemSelected(option);
        const editing = on && !ctx.readonly;
        const lines = [];
        walkItems(option.children, (line) => { if (!arr(line.children).length) lines.push(line); });
        const lineHtml = (line) => {
          const off = scopeItemSelected(line) || !cleanText(obj(line.selection).mode) || cleanText(obj(line.selection).mode) === 'fixed' ? '' : 'off';
          const name = firstText(line.display_name, line.name);
          const attrs = `data-fmdw-cmp-line="${esc(line.id)}" data-fmdw-cmp-key="${esc(compareKey(line))}"`;
          if (!editing) return `<li class="${off}" ${attrs}><span>${esc(name)}</span>${view.prices ? `<b>${esc(moneyFromDollars(lineAmount(line)))}</b>` : ''}</li>`;
          const quantity = Number(line.quantity || 0) || 0;
          // A measured line says how its price is made up.
          const per = quantity !== 1 && line.price_driving !== false ? `${formatNumber(quantity)} ${line.unit || 'ea'} × ${moneyFromDollars(line.unit_price)}` : '';
          return `
            <li class="${off} edit" ${attrs}>
              <input type="text" class="fmdw-cmp-name" data-fmdw-cmp-name value="${esc(name)}" maxlength="160" aria-label="Name on this estimate">
              ${view.prices ? `<label class="fmdw-cmp-price" ${per ? `title="${esc(per)}"` : ''}><i>$</i><input type="text" inputmode="decimal" data-fmdw-cmp-price value="${esc(amountText(lineAmount(line)))}" aria-label="Price of ${esc(name)}" ${line.price_driving === false ? 'disabled' : ''}></label>` : ''}
              <button type="button" class="fmdw-cmp-remove" data-fmdw-cmp-remove title="Take this line off" aria-label="Take ${esc(name)} off"><i class="fas fa-xmark"></i></button>
            </li>`;
        };
        return `
          <div class="fmdw-lir-col ${on ? 'on' : ''}" data-fmdw-lir="${esc(option.id)}">
            <label class="fmdw-lir-col-head">
              <input type="radio" name="fmdw-lir-${esc(group)}" data-fmdw-lir-choose ${on ? 'checked' : ''} ${ctx.readonly ? 'disabled' : ''} title="Price and print this option">
              <span class="fmdw-lir-name">${nameHtml(option, 'Option')}${descHtml(option)}</span>
            </label>
            ${view.prices ? `<b class="fmdw-lir-col-total" data-fmdw-lir-amount="${esc(option.id)}">${esc(moneyFromDollars(rowAmount(option)))}</b>` : ''}
            ${costHtml(option)}
            ${lines.length ? `<ul class="fmdw-lir-col-lines">${lines.map(lineHtml).join('')}</ul>` : (cleanText(option.description) && !editing ? '' : '<p class="fmdw-lir-col-empty">No lines under this option.</p>')}
            ${editing ? `<div class="fmdw-cmp-add" data-fmdw-cmp-add="${esc(option.id)}"><button type="button" class="fmdw-cmp-add-open" data-fmdw-cmp-add-open title="Add a line to ${esc(firstText(option.display_name, option.name, 'this option'))}"><i class="fas fa-plus"></i> Add line</button></div>` : ''}
          </div>`;
      };
      return `<div class="fmdw-lir-compare" data-fmdw-cmp-group="${esc(group)}" style="--fmdw-cols:${options.length};--fmdw-cmp-cols:${compareColumns(options)}">${options.map(column).join('')}</div>`;
    }

    /** The tour waits for a compare view with a chosen option; a list with no
     *  choices to compare (a scope of work) gets it as soon as it has lines,
     *  for its settings step. */
    const tourReady = () => !!el.querySelector('.fmdw-lir-compare .fmdw-lir-col.on') || (countScopeItems(items) > 0 && !el.querySelector('.fmdw-lir-choice'));
    function offerCompareTour(){
      const guides = root.FirstMateGuides;
      if (compareTourAsked || typeof guides?.play !== 'function') return;
      compareTourAsked = true;
      const showing = () => el.isConnected && el.getClientRects().length > 0 && tourReady();
      // After the step has laid out; inside a setup it plays over the setup (`over`).
      setTimeout(() => { if (showing()) Promise.resolve(guides.play(COMPARE_TOUR, { over: true, showing })).catch(() => {}); }, 700);
    }

    // ------------------------------------------------- add a line in Compare
    let pricebookItems = null;
    /** The organization's price book items, loaded once; [] where there is none. */
    async function loadPricebookItems(){
      if (pricebookItems) return pricebookItems;
      const book = root.FirstMatePricebook || root.Portal?.modules?.pricebook || null;
      try { await Promise.resolve(book?.loadState?.()); } catch (e) { /* the list below may still be there */ }
      let list = [];
      try { list = arr(obj(book?.getState?.()).items); } catch (e) { list = []; }
      if (!list.length) { try { list = arr(obj(services.pricebook?.getState?.()).items); } catch (e) { list = []; } }
      pricebookItems = list.map(obj).filter((item) => cleanText(item.id) && firstText(item.display_name, item.name) && item.active !== false && !item.archived);
      return pricebookItems;
    }
    /** A price book item as a line, sized from this document's measurements where the price book can. */
    function lineFromPricebook(entry){
      const book = root.FirstMatePricebook || root.Portal?.modules?.pricebook || null;
      let made = null;
      try { made = book?.scopeItemFromPricebook?.(entry.id, clone(measurements())); } catch (e) { made = null; }
      // Nothing measured for it (no gutter length yet): one, at its price, until someone types the price.
      if (made && !(Number(made.quantity) > 0)) made = { ...made, quantity: '1', manual_quantity: true };
      return normalizeScopeItem(made || {
        name: firstText(entry.name, entry.display_name, 'Line item'),
        display_name: firstText(entry.display_name, entry.name),
        description: cleanText(entry.description),
        unit: firstText(entry.unit, 'ea'),
        quantity: '1',
        unit_price: Number(entry.unit_price ?? entry.base_price ?? entry.basePrice ?? 0) || 0,
        base_price: Number(entry.base_price ?? entry.basePrice ?? entry.unit_price ?? 0) || 0,
        pricebook_ref: { item_id: entry.id, catalog_item_id: entry.id }
      });
    }
    /**
     * The + at the bottom of the chosen column opens a small row: type a name
     * (price book items that match are offered under it) and a price, Enter.
     * A price book item keeps its quantity and unit price; a typed price is
     * the line's price.
     */
    function openCompareAdd(holder){
      const optionId = holder.dataset.fmdwCmpAdd;
      holder.classList.add('open');
      holder.innerHTML = `
        <div class="fmdw-cmp-add-row">
          <input type="text" class="fmdw-cmp-name" data-fmdw-cmp-add-name placeholder="Name, or search your price book" maxlength="160" aria-label="New line name" autocomplete="off">
          <label class="fmdw-cmp-price"><i>$</i><input type="text" inputmode="decimal" data-fmdw-cmp-add-price placeholder="0.00" aria-label="New line price"></label>
          <button type="button" class="fmdw-cmp-remove" data-fmdw-cmp-add-cancel title="Cancel (Esc)" aria-label="Cancel"><i class="fas fa-xmark"></i></button>
        </div>
        <div class="fmdw-cmp-suggest" data-fmdw-cmp-suggest role="listbox" hidden></div>
        <small class="fmdw-cmp-add-hint">Enter adds it. Pick a price book item to use its price.</small>`;
      const nameInput = holder.querySelector('[data-fmdw-cmp-add-name]');
      const priceInput = holder.querySelector('[data-fmdw-cmp-add-price]');
      const suggest = holder.querySelector('[data-fmdw-cmp-suggest]');
      let matches = [];
      let active = -1;
      const close = () => { root.removeEventListener('keydown', onEscape, true); render(); };
      const add = (line) => {
        const found = findItem(items, optionId);
        if (!found) return close();
        root.removeEventListener('keydown', onEscape, true);
        found.item.children = [...arr(found.item.children), line];
        commit();
        ctx.requestPreview();
        render();
        // Ready for the next one.
        [...el.querySelectorAll('[data-fmdw-cmp-add]')].find((next) => next.dataset.fmdwCmpAdd === optionId)?.querySelector('[data-fmdw-cmp-add-open]')?.click();
      };
      const addTyped = () => {
        const name = cleanText(nameInput.value);
        if (!name) { nameInput.focus(); return; }
        const price = Math.max(0, amountTyped(priceInput.value) || 0);
        add(makeScopeItem({ name, display_name: name, unit_price: price, base_price: price }));
      };
      const drawSuggestions = () => {
        const needle = cleanText(nameInput.value).toLowerCase();
        matches = needle && pricebookItems ? pricebookItems.filter((entry) => `${firstText(entry.display_name, entry.name)} ${cleanText(entry.description)}`.toLowerCase().includes(needle)).slice(0, 6) : [];
        active = matches.length ? Math.min(Math.max(active, 0), matches.length - 1) : -1;
        suggest.hidden = !matches.length;
        suggest.innerHTML = matches.map((entry, index) => `
          <button type="button" class="fmdw-cmp-suggest-row ${index === active ? 'active' : ''}" data-fmdw-cmp-pick="${index}" role="option" aria-selected="${index === active}">
            <span>${esc(firstText(entry.display_name, entry.name))}</span>
            <b>${esc(moneyFromDollars(Number(entry.unit_price ?? entry.base_price ?? 0) || 0))}<i>/${esc(entry.unit || 'ea')}</i></b>
          </button>`).join('');
        suggest.querySelectorAll('[data-fmdw-cmp-pick]').forEach((button) => {
          // mousedown, so the name field's blur does not close the list first.
          button.addEventListener('mousedown', (event) => { event.preventDefault(); add(lineFromPricebook(matches[Number(button.dataset.fmdwCmpPick)])); });
        });
      };
      // Escape cancels here, before the window behind (a project window) takes it as "close".
      function onEscape(event){
        if (event.key !== 'Escape' || !holder.isConnected || !holder.contains(document.activeElement)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
      }
      root.addEventListener('keydown', onEscape, true);
      nameInput.addEventListener('input', () => { active = 0; drawSuggestions(); });
      nameInput.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (!matches.length) return;
          event.preventDefault();
          active = (active + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length;
          drawSuggestions();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          // A typed price means the typed line; otherwise the highlighted price book item, if any.
          if (matches[active] && !cleanText(priceInput.value)) add(lineFromPricebook(matches[active]));
          else if (cleanText(priceInput.value)) addTyped();
          else priceInput.focus();
        } else if (event.key === 'Tab' && !event.shiftKey) {
          suggest.hidden = true;
        }
      });
      priceInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); addTyped(); } });
      holder.querySelector('[data-fmdw-cmp-add-cancel]').addEventListener('click', (event) => { event.stopPropagation(); close(); });
      holder.addEventListener('click', (event) => event.stopPropagation());
      // Left empty and clicked away from: the + comes back.
      holder.addEventListener('focusout', () => setTimeout(() => {
        if (holder.isConnected && !holder.contains(document.activeElement) && !cleanText(nameInput.value) && !cleanText(priceInput.value)) close();
      }, 0));
      nameInput.focus();
      loadPricebookItems().then(() => { if (holder.isConnected) drawSuggestions(); }).catch(() => {});
    }

    function rootHtml(item){
      if (!arr(item.children).length) return rowHtml(item, isOptional(item) ? 'optional' : '');
      return `
        <section class="fmdw-lir-group" data-fmdw-lir-group="${esc(item.id)}">
          <header class="fmdw-lir-row fmdw-lir-group-head">
            <div class="fmdw-lir-name" data-fmdw-rename-item="${esc(item.id)}"><span class="fmdw-lir-name-line">${foldHtml(item)}${nameHtml(item, 'Scope')}${foldCountHtml(item)}</span>${descHtml(item)}</div>
            ${view.prices ? `<b class="fmdw-lir-amount" data-fmdw-lir-subtotal="${esc(item.id)}">${esc(moneyFromDollars(scopeItemAmount(item)))}</b>` : '<span></span>'}
            ${ctx.readonly ? '' : `<div class="fmdw-lir-actions"><button type="button" class="fmdw-icon-btn danger" data-fmdw-lir-remove-group="${esc(item.id)}" title="Remove this whole group"><i class="fas fa-xmark"></i></button></div>`}
            ${costHtml(item, 'group')}
          </header>
          <div class="fmdw-lir-fold-body ${folded.has(item.id) ? 'folded' : ''}" data-fmdw-fold-body="${esc(item.id)}"><div class="fmdw-lir-children">
            ${Number(item.unit_price || 0) > 0 && view.prices ? rowHtml({ ...item, display_name: 'Base price', description: '', children: [] }, '', 'base') : ''}
            ${childrenHtml(item.children)}
          </div></div>
        </section>`;
    }

    /** Numeric edits update amounts in place so focus and scroll survive. */
    function refreshAmounts(){
      el.querySelectorAll('[data-fmdw-lir-amount]').forEach((node) => {
        const found = findItem(items, node.dataset.fmdwLirAmount);
        if (found) node.textContent = moneyFromDollars(rowAmount(found.item));
      });
      el.querySelectorAll('[data-fmdw-lir-subtotal]').forEach((node) => {
        const found = findItem(items, node.dataset.fmdwLirSubtotal);
        if (found) node.textContent = moneyFromDollars(scopeItemAmount(found.item));
      });
      const total = el.querySelector('[data-fmdw-lir-total]');
      if (total) total.textContent = moneyFromDollars(scopeItemsTotal(items));
      refreshCosts();
    }

    // The step's own header carries the actions when this list is the step.
    const actionsHost = ctx.stepActions || null;
    const titled = !actionsHost || cleanText(itemLabel(ctx.item)).toLowerCase() !== cleanText(obj(ctx.step).title).toLowerCase();

    const render = () => {
      const count = countScopeItems(items);
      const toolbar = ctx.readonly ? '' : `
        ${count || modifiers().length ? `<button type="button" class="fmdw-btn fmdw-lir-settings-btn" data-fmdw-lir-settings data-fmdw-lir-modifiers title="Settings: modifiers such as waste, and whether prices and costs show" aria-label="Settings"><i class="fas fa-sliders"></i></button>` : ''}
        ${generates ? `<button type="button" class="fmdw-btn ${count ? '' : 'primary'}" data-fmdw-lir-generate ${generating ? 'disabled' : ''} title="Rebuild every line from the roof measurements and price book">
          <i class="fas ${generating ? 'fa-circle-notch fa-spin' : 'fa-rotate'}"></i> ${generating ? 'Generating…' : (count ? 'Regenerate' : 'Generate lines')}
        </button>` : ''}
        ${services.pricebook && typeof services.pricebook.pick === 'function' ? `<button type="button" class="fmdw-btn" data-fmdw-lir-pricebook><i class="fas fa-book-open"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_c38fcf1b64a2ea"," Pricebook") ?? " Pricebook")}</button>` : ''}
        <button type="button" class="fmdw-btn" data-fmdw-lir-add><i class="fas fa-plus"></i> Add line</button>`;
      if (actionsHost) actionsHost.innerHTML = toolbar;
      el.innerHTML = `
        <div class="fmdw-field fmdw-lir-field">
          ${titled ? `<span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>` : ''}
          ${titled && ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
          <div class="fmdw-lir">
            ${actionsHost || !toolbar ? '' : `<div class="fmdw-lir-bar">${toolbar}</div>`}
            ${stale() ? `<p class="fmdw-lir-stale"><i class="fas fa-triangle-exclamation"></i> The roof measurements changed after these lines were generated. Regenerate to recalculate the quantities; edits made here will be replaced.</p>` : ''}
            ${generateNote ? `<p class="fmdw-hint"><i class="fas fa-circle-info"></i> ${esc(generateNote)}</p>` : ''}
            <div class="fmdw-lir-list">
              ${count ? items.map(rootHtml).join('') : (generating ? `<p class="fmdw-hint"><i class="fas fa-circle-notch fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_2b766d3ceb94da"," Generating line items…") ?? " Generating line items…")}</p>` : `<p class="fmdw-hint">${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_0b854052709977","No line items yet.") ?? "No line items yet.")}</p>`)}
            </div>
            ${count && view.prices ? `<div class="fmdw-lir-total"><span>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_9403c7637d4905","Total") ?? "Total")}</span><b data-fmdw-lir-total>${esc(moneyFromDollars(scopeItemsTotal(items)))}</b></div>` : ''}
            ${count && view.costs ? `<div class="fmdw-lir-cost total" data-fmdw-lir-cost-total>${totalCostHtml()}</div>` : ''}
          </div>
          <span class="fmdw-field-error" data-fmdw-error hidden></span>
        </div>`;
      // Fold and unfold in place: a class on what is already there.
      el.querySelectorAll('[data-fmdw-lir-fold]').forEach((button) => button.addEventListener('click', (event) => {
        event.stopPropagation();
        const id = button.dataset.fmdwLirFold;
        const fold = !folded.has(id);
        if (fold) folded.add(id); else folded.delete(id);
        button.classList.toggle('folded', fold);
        button.setAttribute('aria-expanded', String(!fold));
        el.querySelectorAll('[data-fmdw-fold-body]').forEach((body) => { if (body.dataset.fmdwFoldBody === id) body.classList.toggle('folded', fold); });
        el.querySelectorAll('[data-fmdw-fold-count]').forEach((count) => { if (count.dataset.fmdwFoldCount === id) count.hidden = !fold; });
      }));
      // A compare column is chosen by a click anywhere on it, not only on its heading.
      el.querySelectorAll('.fmdw-lir-col').forEach((column) => column.addEventListener('click', (event) => {
        const radio = column.querySelector('[data-fmdw-lir-choose]');
        if (!radio || radio.disabled || radio.checked || event.target.closest('label, button, input, textarea, .fmdw-lir-edit')) return;
        radio.checked = true;
        radio.dispatchEvent(new Event('change', { bubbles: true }));
      }));
      el.querySelectorAll('.fmdw-lir-compare').forEach((grid) => {
        // The chosen column widens: from the widths it had, so it slides.
        const group = grid.dataset.fmdwCmpGroup;
        const columns = grid.style.getPropertyValue('--fmdw-cmp-cols');
        const before = lastColumns.get(group);
        lastColumns.set(group, columns);
        if (before && before !== columns && !root.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
          grid.style.setProperty('--fmdw-cmp-cols', before);
          void grid.offsetWidth;
          grid.style.setProperty('--fmdw-cmp-cols', columns);
        }
        // Hovering a line marks the same line in every column.
        const mark = (key) => grid.querySelectorAll('[data-fmdw-cmp-key]').forEach((line) => line.classList.toggle('hover', !!key && line.dataset.fmdwCmpKey === key));
        const keyAt = (target) => cleanText(target?.closest?.('[data-fmdw-cmp-key]')?.dataset.fmdwCmpKey);
        grid.addEventListener('mouseover', (event) => mark(keyAt(event.target)));
        grid.addEventListener('mouseleave', () => mark(keyAt(grid.querySelector('[data-fmdw-cmp-key]:focus-within'))));
        grid.addEventListener('focusin', (event) => mark(keyAt(event.target)));
        grid.addEventListener('focusout', () => setTimeout(() => { if (grid.isConnected && !grid.contains(document.activeElement)) mark(''); }, 0));
      });
      // The chosen column's lines are edited in place: name, price, taken off.
      if (!ctx.readonly) el.querySelectorAll('.fmdw-lir-col.on [data-fmdw-cmp-line]').forEach((line) => {
        const id = line.dataset.fmdwCmpLine;
        const name = line.querySelector('[data-fmdw-cmp-name]');
        const price = line.querySelector('[data-fmdw-cmp-price]');
        const shown = () => findItem(items, id);
        name?.addEventListener('change', () => {
          const found = shown();
          if (!found) return;
          const title = cleanText(name.value);
          // The price book name stays as `name`; this estimate shows display_name.
          if (!title) { name.value = firstText(found.item.display_name, found.item.name); return; }
          if (title !== cleanText(found.item.name)) found.item.display_name = title; else delete found.item.display_name;
          line.dataset.fmdwCmpKey = compareKey(found.item);
          commit();
          ctx.requestPreview();
        });
        price?.addEventListener('change', () => {
          const found = shown();
          if (!found) return;
          const typed = amountTyped(price.value);
          if (!Number.isFinite(typed)) { price.value = amountText(lineAmount(found.item)); return; }
          const amount = Math.max(0, typed);
          // The quantity stays (it may come from the measurements); the unit price makes up the amount.
          let quantity = Number(found.item.quantity || 0) || 0;
          if (quantity <= 0) { quantity = 1; found.item.quantity = '1'; found.item.manual_quantity = true; }
          found.item.unit_price = Math.round((amount / quantity) * 10000) / 10000;
          commit();
          ctx.requestPreview();
          price.value = amountText(lineAmount(found.item));
          const label = price.closest('.fmdw-cmp-price');
          if (label && quantity !== 1) label.title = `${formatNumber(quantity)} ${found.item.unit || 'ea'} × ${moneyFromDollars(found.item.unit_price)}`;
          refreshAmounts();
        });
        [name, price].forEach((input) => input?.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
        }));
        line.querySelector('[data-fmdw-cmp-remove]')?.addEventListener('click', (event) => {
          event.stopPropagation();
          const found = shown();
          if (!found) return;
          found.list.splice(found.list.indexOf(found.item), 1);
          commit();
          ctx.requestPreview();
          render();
        });
      });
      el.querySelectorAll('[data-fmdw-cmp-add-open]').forEach((button) => button.addEventListener('click', (event) => {
        event.stopPropagation();
        openCompareAdd(button.closest('[data-fmdw-cmp-add]'));
      }));
      if (!ctx.readonly && tourReady()) offerCompareTour();
      el.querySelectorAll('[data-fmdw-lir-view]').forEach((button) => button.addEventListener('click', () => {
        compared.set(button.dataset.fmdwLirViewGroup, button.dataset.fmdwLirView === 'compare');
        render();
      }));
      // Rename for this estimate: double-click the name or the description, or click its pen.
      const openRename = (target) => {
        const holder = target.closest('[data-fmdw-lir],[data-fmdw-rename-item]');
        const id = holder ? (holder.dataset.fmdwLir || holder.dataset.fmdwRenameItem) : '';
        const found = findItem(items, id);
        const name = target.closest('.fmdw-lir-name');
        if (!found || !name || name.querySelector('.fmdw-lir-edit')) return;
        const editor = document.createElement('div');
        editor.className = 'fmdw-lir-edit';
        editor.innerHTML = `
          <input type="text" data-fmdw-edit-name value="${esc(firstText(found.item.display_name, found.item.name))}" placeholder="${esc(firstText(found.item.name, 'Name'))}" maxlength="160" aria-label="Name on this estimate">
          <textarea data-fmdw-edit-description rows="2" maxlength="600" placeholder="Description (optional)" aria-label="Description on this estimate">${esc(found.item.description || '')}</textarea>
          <span class="fmdw-lir-edit-actions"><small>Only this estimate changes.</small><button type="button" class="fmdw-icon-btn" data-fmdw-edit-cancel title="Cancel (Esc)"><i class="fas fa-xmark"></i></button><button type="button" class="fmdw-icon-btn done" data-fmdw-edit-done title="Done (Enter)"><i class="fas fa-check"></i></button></span>`;
        name.classList.add('editing');
        name.appendChild(editor);
        // Next frame, so the opening height animates from nothing.
        requestAnimationFrame(() => editor.classList.add('open'));
        const first = editor.querySelector(target.dataset.fmdwRename === 'description' ? '[data-fmdw-edit-description]' : '[data-fmdw-edit-name]');
        first.focus();
        first.select();
        // Escape cancels only the rename. Catch it in window capture, ahead of the
        // portal's modal stack (document capture), which would close the project window.
        const onEscape = (key) => {
          if (!editor.isConnected) { window.removeEventListener('keydown', onEscape, true); return; }
          if (key.key !== 'Escape' || !editor.contains(document.activeElement)) return;
          key.preventDefault();
          key.stopImmediatePropagation();
          finish(false);
        };
        window.addEventListener('keydown', onEscape, true);
        const finish = (save) => {
          window.removeEventListener('keydown', onEscape, true);
          if (save) {
            const title = cleanText(editor.querySelector('[data-fmdw-edit-name]').value);
            const description = cleanText(editor.querySelector('[data-fmdw-edit-description]').value);
            // The price book name stays as `name`; this estimate shows display_name.
            if (title && title !== cleanText(found.item.name)) found.item.display_name = title; else delete found.item.display_name;
            found.item.description = description;
            commit();
            ctx.requestPreview();
          }
          render();
        };
        editor.querySelector('[data-fmdw-edit-done]').addEventListener('click', () => finish(true));
        editor.querySelector('[data-fmdw-edit-cancel]').addEventListener('click', () => finish(false));
        editor.addEventListener('keydown', (key) => {
          if (key.key === 'Enter' && (key.target.matches('[data-fmdw-edit-name]') || key.ctrlKey || key.metaKey)) { key.preventDefault(); finish(true); }
        });
        editor.addEventListener('click', (click) => click.stopPropagation());
      };
      if (!ctx.readonly) el.querySelectorAll('[data-fmdw-rename]').forEach((target) => target.addEventListener('dblclick', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openRename(target);
      }));
      // The pen sits in a compare column's label: keep the click from choosing the column.
      if (!ctx.readonly) el.querySelectorAll('[data-fmdw-rename-pen]').forEach((pen) => pen.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openRename(pen.closest('[data-fmdw-rename]'));
      }));
      el.querySelectorAll('[data-fmdw-lir]').forEach((row) => {
        const id = row.dataset.fmdwLir;
        const edit = (apply) => {
          const found = findItem(items, id);
          if (!found) return;
          apply(found);
          commit();
          ctx.requestPreview();
        };
        row.querySelector('[data-fmdw-lir-qty]')?.addEventListener('change', (event) => {
          // A typed quantity stands on its own; modifiers no longer move it.
          edit((found) => { found.item.quantity = String(Math.max(0, Number(event.target.value || 0))); found.item.manual_quantity = true; });
          row.querySelectorAll('.fmdw-lir-mod:not(.none)').forEach((badge) => badge.classList.add('off'));
          refreshAmounts();
        });
        row.querySelector('[data-fmdw-lir-mods]')?.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          openModifiers(event.currentTarget, { lineId: id });
        });
        row.querySelector('[data-fmdw-lir-price]')?.addEventListener('change', (event) => {
          edit((found) => { found.item.unit_price = Math.max(0, Number(event.target.value || 0)); });
          refreshAmounts();
        });
        row.querySelector('[data-fmdw-lir-choose]')?.addEventListener('change', () => {
          edit((found) => {
            const groupId = choiceGroupOf(found.item);
            arr(found.list).filter((other) => choiceGroupOf(other) === groupId).forEach((other) => {
              other.selection = { ...obj(other.selection), selected: other === found.item };
            });
          });
          render();
        });
        row.querySelector('[data-fmdw-lir-toggle]')?.addEventListener('change', (event) => {
          edit((found) => { found.item.selection = { ...obj(found.item.selection), selected: event.target.checked }; });
          render();
        });
        row.querySelector('[data-fmdw-lir-remove]')?.addEventListener('click', () => {
          edit((found) => { found.list.splice(found.list.indexOf(found.item), 1); });
          render();
        });
        // Opening a line's colors grows the line (the lines below move down);
        // a click inside patches this row only, so nothing else re-renders.
        const setVariantsOpen = (open) => {
          if (open) openVariants.add(id); else openVariants.delete(id);
          row.querySelector('[data-fmdw-lir-variants]')?.classList.toggle('open', open);
          row.querySelector('[data-fmdw-var-wrap]')?.classList.toggle('open', open);
        };
        const bindVariants = () => {
          row.querySelector('[data-fmdw-lir-variants]')?.addEventListener('click', () => setVariantsOpen(!openVariants.has(id)));
          row.querySelectorAll('[data-fmdw-var-dim]').forEach((dimEl) => {
            const dimId = dimEl.dataset.fmdwVarDim;
            const change = (apply) => {
              edit((found) => {
                const dimension = dimensionsOf(found.item).find((entry) => entry.id === dimId);
                if (!dimension) return;
                apply(found.item, dimension);
                applyVariants(found.item);
              });
              const found = findItem(items, id);
              if (!found) return;
              const swap = (selector, html) => {
                const node = row.querySelector(selector);
                if (!node) return;
                const holder = document.createElement('div');
                holder.innerHTML = html.trim();
                if (holder.firstElementChild) node.replaceWith(holder.firstElementChild);
              };
              swap('[data-fmdw-var-wrap]', variantPanelHtml(found.item));
              swap('[data-fmdw-lir-variants]', variantChipHtml(found.item));
              const price = row.querySelector('[data-fmdw-lir-price]');
              if (price) price.value = Number(found.item.unit_price || 0).toFixed(2);
              bindVariants();
              refreshAmounts();
            };
            const valueOf = (button) => button.closest('[data-fmdw-var-value]').dataset.fmdwVarValue;
            dimEl.querySelectorAll('[data-fmdw-var-toggle]').forEach((button) => button.addEventListener('click', () => {
              const valueId = valueOf(button);
              change((item, dimension) => {
                const offered = offeredOf(item, dimension);
                const on = !offered.includes(valueId);
                item.variant_offered = { ...obj(item.variant_offered), [dimension.id]: on ? [...offered, valueId] : offered.filter((entry) => entry !== valueId) };
                // A default that is no longer offered is no default.
                if (!on && selectedOf(item, dimension) === valueId) item.selected_variants = { ...obj(item.selected_variants), [dimension.id]: '' };
              });
            }));
            dimEl.querySelectorAll('[data-fmdw-var-default]').forEach((button) => button.addEventListener('click', () => {
              const valueId = valueOf(button);
              change((item, dimension) => {
                const isDefault = selectedOf(item, dimension) === valueId;
                item.selected_variants = { ...obj(item.selected_variants), [dimension.id]: isDefault ? '' : valueId };
                // The default is one you offer.
                if (!isDefault) item.variant_offered = { ...obj(item.variant_offered), [dimension.id]: [...new Set([...offeredOf(item, dimension), valueId])] };
              });
            }));
            dimEl.querySelector('[data-fmdw-var-include]')?.addEventListener('change', (event) => change((item, dimension) => {
              const omitted = { ...obj(item.variant_omitted) };
              if (event.target.checked) delete omitted[dimension.id]; else omitted[dimension.id] = true;
              item.variant_omitted = omitted;
            }));
            dimEl.querySelector('[data-fmdw-var-all]')?.addEventListener('click', () => change((item, dimension) => {
              const all = arr(dimension.values).map((value) => cleanText(obj(value).id));
              const none = offeredOf(item, dimension).length === all.length;
              item.variant_offered = { ...obj(item.variant_offered), [dimension.id]: none ? [] : all };
              if (none) item.selected_variants = { ...obj(item.selected_variants), [dimension.id]: '' };
            }));
          });
        };
        bindVariants();
        row.querySelector('[data-fmdw-lir-attach]')?.addEventListener('click', (event) => {
          const found = findItem(items, id);
          if (!found) return;
          openMediaAttach({
            anchor: event.currentTarget,
            item: found.item,
            services,
            onSave: (patch) => {
              found.item.media = arr(obj(patch).media);
              found.item.video = obj(patch).video && firstText(obj(obj(patch).video).url) ? obj(patch).video : null;
              found.item.display = cleanText(obj(patch).display) === 'popup' ? 'popup' : 'inline';
              commit();
              render();
              ctx.requestPreview();
            }
          });
        });
      });
      el.querySelectorAll('[data-fmdw-lir-add-option]').forEach((button) => button.addEventListener('click', () => openAddOption(button, button.dataset.fmdwLirAddOption)));
      // The portal's confirm answers with a promise (PlatformUI): wait for the answer, then act on the list as it is then.
      el.querySelectorAll('[data-fmdw-lir-remove-group]').forEach((button) => button.addEventListener('click', async () => {
        const id = button.dataset.fmdwLirRemoveGroup;
        const asked = findItem(items, id);
        if (!asked || !(await root.confirm(`Remove "${firstText(asked.item.display_name, asked.item.name)}" and every line under it?`))) return;
        const found = findItem(items, id);
        if (!found) return;
        found.list.splice(found.list.indexOf(found.item), 1);
        commit();
        render();
        ctx.requestPreview();
      }));
      const bar = actionsHost || el;
      bar.querySelector('[data-fmdw-lir-modifiers]')?.addEventListener('click', (event) => openModifiers(event.currentTarget));
      bar.querySelector('[data-fmdw-lir-generate]')?.addEventListener('click', async () => {
        if (countScopeItems(items) && !(await root.confirm('Regenerate every line from the roof measurements and price book? Edits made here will be replaced.'))) return;
        generate();
      });
      bar.querySelector('[data-fmdw-lir-add]')?.addEventListener('click', () => {
        items.push(makeScopeItem({ name: 'New line item', display_name: 'New line item' }));
        commit();
        render();
        ctx.requestPreview();
      });
      bar.querySelector('[data-fmdw-lir-pricebook]')?.addEventListener('click', async () => {
        try {
          const picked = await services.pricebook.pick();
          if (arr(picked).length) { items = [...items, ...arr(picked).map(normalizeScopeItem)]; commit(); render(); ctx.requestPreview(); }
        } catch (e) { /* cancelled */ }
      });
    };

    render();
    if (view.costs) loadCostKinds();
    // Auto-generate on entry when nothing has been generated yet, and again
    // when the measurements (or the structures in the estimate) changed under
    // lines nobody has edited since they were generated.
    if (generates && !countScopeItems(items)) generate();
    else if (generates && !ctx.readonly && stale() && untouchedSinceGenerated()) {
      generate().then(() => {
        if (!stale() && el.isConnected) { generateNote = L('lines_followed_measurements', 'Updated for the changed measurements.'); render(); }
      });
    }
    return {
      validate: () => (ctx.item.required && !countScopeItems(arr(ctx.value())) ? (generates ? 'Generate or add at least one line item.' : 'Add at least one line item.') : null),
      destroy: () => {
        if (actionsHost) actionsHost.innerHTML = '';
        document.querySelectorAll('.fmdw-mod-pop').forEach((existing) => existing.remove());
      }
    };
  });

  // -------------------------------------------------------- payment schedule
  // Payment terms as milestones: each is a percent of the document total or a
  // fixed amount, with when it falls due. Writes the payment_schedule param
  // the document's schedule and pay widgets, and the receivables minted at
  // signing, all read. On a proposal the milestone due on signature is the
  // deposit; a workflow whose payments are something else names their kind
  // as item.payment_kind (a change order's is change_order), and its rows
  // and copy say payment instead (GP-99).
  const SCHEDULE_DUE_OPTIONS = [
    { value: 'on_receipt', label: 'On receipt' },
    { value: 'on_signature', label: 'On signature' },
    { value: 'project_completion', label: 'On completion' },
    { value: 'on_invoice', label: 'When invoiced' },
    { value: 'on_date', label: 'Specific date' }
  ];
  // Starting points for a payment schedule. A workflow can supply its own as
  // item.presets: [{ label, title?, parts: [{ label, percent, due_rule }] }].
  const SCHEDULE_PRESETS = [
    { label: '30 / 70', title: '30% deposit on signature, 70% on completion', parts: [{ label: 'Deposit', percent: 30, due_rule: 'on_signature' }, { label: 'Final payment', percent: 70, due_rule: 'project_completion' }] },
    { label: '50 / 50', title: '50% deposit on signature, 50% on completion', parts: [{ label: 'Deposit', percent: 50, due_rule: 'on_signature' }, { label: 'Final payment', percent: 50, due_rule: 'project_completion' }] },
    { label: '40 / 30 / 30', title: '40% deposit on signature, 30% when invoiced mid-job, 30% on completion', parts: [{ label: 'Deposit', percent: 40, due_rule: 'on_signature' }, { label: 'Progress payment', percent: 30, due_rule: 'on_invoice' }, { label: 'Final payment', percent: 30, due_rule: 'project_completion' }] },
    { label: 'On completion', title: 'Paid in full on completion', parts: [{ label: 'Payment in full', percent: 100, due_rule: 'project_completion' }] }
  ];
  /** Paid when the customer approves: due on signature, or on receipt. */
  const dueNow = (row) => ['on_signature', 'on_receipt'].includes(cleanText(obj(row).due_rule));
  /** What a payment due at signing is called: a deposit, unless the workflow says its payments are another kind. */
  const dueNowWord = (item) => (['', 'deposit'].includes(cleanText(obj(item).payment_kind)) ? 'deposit' : 'payment');

  // Taking the payments online (GP-26). The host says whether the customer
  // can pay in their customer portal (services.paymentsStatus: { ready,
  // reason, can_set_up }, the server's payments readiness) and opens payment
  // setup (services.setUpPayments, resolving once it closes). Payment terms
  // marks the deposit with it and, the first time, offers setup in a callout;
  // Review & send says whether the proposal will carry a pay link. Hosts
  // without these services (the customer's own views) show none of it.
  // Each page's first payment terms and review ask once for their short
  // tours (config library, manual triggers); the guided experiences runtime
  // keeps who has seen them.
  const PAYMENT_TERMS_TOUR = 'documents.payment_terms_tutorial';
  const REVIEW_TOUR = 'documents.review_send_tutorial';
  const toursAsked = new Set();
  /** A tour of this step, over a setup when one is playing; asked once per page, after the step has laid out. */
  function offerStepTour(id, showing){
    const guides = root.FirstMateGuides;
    if (toursAsked.has(id) || typeof guides?.play !== 'function') return;
    toursAsked.add(id);
    setTimeout(() => { if (showing()) Promise.resolve(guides.play(id, { over: true, showing })).catch(() => {}); }, 700);
  }
  /** True while this person has not finished (or skipped) a tour; false when unknown. */
  function tourPending(id){
    const guides = root.FirstMateGuides;
    if (typeof guides?.experience !== 'function') return Promise.resolve(false);
    return Promise.resolve(guides.refresh?.()).catch(() => null).then(() => {
      const experience = guides.experience(id);
      return !!experience && (!experience.progress || experience.progress.status === 'started');
    }, () => false);
  }
  function paymentsServices(ctx){
    const services = obj(ctx.services);
    return ctx.audience !== 'customer' && typeof services.paymentsStatus === 'function' ? services : null;
  }
  /** The setup callout's answer for this page: undefined until decided, then shown (true) or not (false). */
  let paymentCallout;
  /**
   * One line under the schedule's title when a payment falls due at signing (GP-168: by the title, not between the
   * milestones): where it is paid, and setup when online payments are not on.
   */
  function depositPayHtml(pay, word = 'deposit'){
    if (!pay) return '';
    const reason = cleanText(pay.reason);
    const what = word === 'deposit' ? 'the deposit' : 'what is due at signing';
    const What = word === 'deposit' ? 'The deposit is' : 'What is due at signing is';
    const [state, icon, text] = pay.ready
      ? ['ready', 'fa-circle-check', `${What} paid online in the customer portal when the customer signs.`]
      : pay.can_set_up || ['online_processing_off', 'no_merchant_account'].includes(reason)
        ? ['setup', 'fa-credit-card', pay.can_set_up ? `The customer can pay ${what} in their customer portal once you set up payments.` : `The customer can pay ${what} in their customer portal once an administrator sets up payments.`]
        : reason === 'not_approved'
          ? ['setup', 'fa-hourglass-half', `The customer can pay ${what} in their customer portal once your payment account is approved.`]
          : ['off', 'fa-circle-info', `Online payments are off, so the customer pays ${what} outside the portal.`];
    return `<div class="fmdw-sched-pay ${state}" data-fmdw-sched-pay="${state}"><i class="fas ${icon}"></i><span>${esc(text)}</span>${pay.can_set_up ? `<button type="button" class="fmdw-setup-pill" data-fmdw-pay-setup title="Set up payments">Set up</button>` : ''}</div>`;
  }
  function normalizeScheduleRow(row, index){
    const source = obj(row);
    const kind = cleanText(source.kind) === 'fixed' || Number(source.amount_cents) > 0 ? 'fixed' : 'percent';
    return {
      ...source,
      id: firstText(source.id, uid('sched')),
      label: firstText(source.label, source.title, index === 0 ? 'Deposit' : 'Payment'),
      kind,
      percent: Number(source.percent ?? (Number(source.percent_bps) ? Number(source.percent_bps) / 100 : 0)) || 0,
      amount_cents: Math.round(Number(source.amount_cents) || 0),
      due_rule: firstText(source.due_rule, source.due, 'on_signature'),
      due_date: cleanText(source.due_date).slice(0, 10)
    };
  }
  registerKind('payment_schedule', (el, ctx) => {
    let rows = arr(ctx.value()).map(normalizeScheduleRow);
    const payments = ctx.readonly ? null : paymentsServices(ctx);
    let pay = null;
    let destroyed = false;
    function setUpPayments(){
      Promise.resolve(payments.setUpPayments?.()).catch(() => null)
        .then(() => payments.paymentsStatus({ fresh: true })).catch(() => null)
        .then((next) => { if (destroyed || !next) return; pay = next; if (!pay.can_set_up) paymentCallout = false; render(); });
    }
    const word = dueNowWord(ctx.item);
    const dueAtSigning = (row) => dueNow(row) && (row.kind === 'fixed' ? row.amount_cents > 0 : row.percent > 0);
    const itemKind = cleanText(ctx.item.payment_kind);
    function calloutHtml(){
      if (!pay?.can_set_up || paymentCallout !== true) return '';
      const tip = `Set up payments once and your customer pays ${word === 'deposit' ? 'the deposit' : 'what is due at signing'} in their customer portal as they sign. You can skip it now and set it up any time.`;
      return `
        <div class="fmdw-pay-callout" data-fmdw-pay-callout>
          <span class="fmdw-pay-callout-icon"><i class="fas fa-credit-card"></i></span>
          <div class="fmdw-pay-callout-copy">
            <strong>Get paid when they sign <button type="button" class="fmdw-step-info" aria-label="About online payments"${tipAttrs(tip)}><i class="fas fa-circle-info"></i></button></strong>
          </div>
          <div class="fmdw-pay-callout-actions">
            <button type="button" class="fmdw-btn primary" data-fmdw-pay-setup><i class="fas fa-credit-card"></i> Set up payments</button>
            <button type="button" class="fmdw-btn ghost" data-fmdw-pay-skip>Skip for now</button>
          </div>
        </div>`;
    }
    // Percent rows resolve against the scope total the workflow is pricing.
    const basisCents = () => Math.round(scopeItemsTotal(arr(getPath(ctx.scope(), cleanText(ctx.item.total_from) || 'params.scope_items'))) * 100);
    const rowCents = (row) => (row.kind === 'fixed' ? row.amount_cents : Math.round(basisCents() * row.percent / 100));
    const commit = () => {
      // payment_kind tells receivables which milestone is the deposit, or
      // that every milestone is the workflow's own kind (a change order's).
      const out = rows.map((row, index) => {
        const next = { ...row };
        if (!cleanText(next.payment_kind) || ['deposit', 'final', 'progress', itemKind].includes(cleanText(next.payment_kind))) {
          next.payment_kind = itemKind || (dueNow(next) ? 'deposit' : (index === rows.length - 1 ? 'final' : 'progress'));
        }
        if (next.kind === 'percent') delete next.amount_cents; else delete next.percent;
        if (next.due_rule !== 'on_date') delete next.due_date;
        return next;
      });
      ctx.write(out.length ? out : null);
      // Later steps ask for a deposit only when one falls due at signing.
      ctx.writePath('params.deposit_at_signing', rows.some((row) => dueNow(row) && (row.kind === 'fixed' ? row.amount_cents > 0 : row.percent > 0)));
      ctx.requestPreview();
    };
    const presets = (arr(ctx.item.presets).length ? arr(ctx.item.presets) : SCHEDULE_PRESETS).map(obj).filter((entry) => cleanText(entry.label) && arr(entry.parts).length);
    const preset = (parts) => {
      rows = arr(parts).map(obj).map((part, index, all) => normalizeScheduleRow({ id: index === 0 && part.due_rule === 'on_signature' ? 'deposit' : (index === all.length - 1 ? 'final' : `milestone_${index}`), label: part.label, kind: 'percent', percent: Number(part.percent) || 0, due_rule: firstText(part.due_rule, 'project_completion') }, index));
      commit();
      render();
    };
    const gapCents = () => basisCents() - rows.reduce((sum, row) => sum + rowCents(row), 0);
    /** Put the difference on the largest milestone, so the schedule adds up to the total. */
    function balance(){
      const gap = gapCents();
      const basis = basisCents();
      if (!rows.length || !gap || basis <= 0) return;
      const largest = rows.reduce((best, row) => (rowCents(row) > rowCents(best) ? row : best), rows[0]);
      const cents = Math.max(0, rowCents(largest) + gap);
      if (largest.kind === 'fixed') largest.amount_cents = cents;
      else largest.percent = Math.round(cents / basis * 10000) / 100;
      commit();
      render();
    }
    function summaryHtml(){
      const basis = basisCents();
      const scheduled = rows.reduce((sum, row) => sum + rowCents(row), 0);
      const deposit = rows.filter(dueNow).reduce((sum, row) => sum + rowCents(row), 0);
      const gap = basis - scheduled;
      // Percent rows round to the cent one by one; a cent or two of drift is not a gap.
      const shown = Math.abs(gap) <= rows.length ? basis : scheduled;
      const parts = [`<span>Due at signing <b>${esc(moneyFromCents(deposit))}</b></span>`, `<span>Scheduled <b>${esc(moneyFromCents(shown))}</b> of ${esc(moneyFromCents(basis))}</span>`];
      const warning = !rows.length ? '' : (Math.abs(gap) > rows.length
        ? `<p class="fmdw-meas-note fmdw-sched-gap"><i class="fas fa-triangle-exclamation"></i> <span>${gap > 0 ? `${esc(moneyFromCents(gap))} of the total is not scheduled.` : `The schedule is ${esc(moneyFromCents(-gap))} over the total.`}</span>${ctx.readonly ? '' : `<button type="button" class="fmdw-btn" data-fmdw-sched-balance title="${gap > 0 ? 'Add the remainder to the largest milestone' : 'Take the overage out of the largest milestone'}"><i class="fas fa-scale-balanced"></i> Balance</button>`}</p>`
        : '');
      return `<div class="fmdw-sched-summary">${parts.join('')}</div>${warning}`;
    }
    const render = () => {
      el.innerHTML = `
        <div class="fmdw-field" data-fmdw-due-word="${word}">
          <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
          ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
          ${calloutHtml()}
          ${rows.some(dueAtSigning) ? depositPayHtml(pay, word) : ''}
          <div class="fmdw-card fmdw-sched">
            ${rows.length ? rows.map((row, index) => `
              <div class="fmdw-sched-row" data-fmdw-sched="${index}">
                ${ctx.readonly ? '<span></span>' : `<button type="button" class="fmdw-sched-grip" data-fmdw-sched-grip title="Drag to reorder (or Alt + arrow keys)" aria-label="Reorder ${esc(row.label)}"><i class="fas fa-grip-vertical"></i></button>`}
                <input type="text" class="fmdw-sched-label" data-fmdw-sched-label value="${esc(row.label)}" placeholder="Milestone" ${ctx.readonly ? 'disabled' : ''}>
                <span class="fmdw-sched-amount">
                  <select data-fmdw-sched-kind ${ctx.readonly ? 'disabled' : ''} title="Percent of the total, or a fixed amount">
                    <option value="percent" ${row.kind === 'percent' ? 'selected' : ''}>%</option>
                    <option value="fixed" ${row.kind === 'fixed' ? 'selected' : ''}>$</option>
                  </select>
                  <input type="number" min="0" step="${row.kind === 'percent' ? '0.5' : '0.01'}" ${row.kind === 'percent' ? 'max="100"' : ''} data-fmdw-sched-value value="${esc(row.kind === 'percent' ? row.percent : (row.amount_cents / 100).toFixed(2))}" ${ctx.readonly ? 'disabled' : ''}>
                </span>
                <select class="fmdw-sched-due" data-fmdw-sched-due ${ctx.readonly ? 'disabled' : ''}>
                  ${SCHEDULE_DUE_OPTIONS.map((option) => `<option value="${esc(option.value)}" ${row.due_rule === option.value ? 'selected' : ''}>${esc(option.label)}</option>`).join('')}
                </select>
                ${row.due_rule === 'on_date' ? `<input type="date" data-fmdw-sched-date value="${esc(row.due_date)}" ${ctx.readonly ? 'disabled' : ''}>` : ''}
                <b class="fmdw-sched-cents" data-fmdw-sched-cents>${esc(moneyFromCents(rowCents(row)))}</b>
                ${ctx.readonly ? '' : `<button type="button" class="fmdw-icon-btn danger" data-fmdw-sched-remove title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_f643f568915438","Remove") ?? "Remove")}"><i class="fas fa-xmark"></i></button>`}
              </div>`).join('') : `<p class="fmdw-hint" style="margin:0">No payment terms yet. Pick a starting point or add milestones.</p>`}
            <div data-fmdw-sched-summary>${rows.length ? summaryHtml() : ''}</div>
            ${ctx.readonly ? '' : `
              <div class="fmdw-row-actions">
                <button type="button" class="fmdw-btn" data-fmdw-sched-add><i class="fas fa-plus"></i> Add milestone</button>
                <span class="fmdw-sched-presets">${presets.map((entry, index) => `<button type="button" class="fmdw-sched-pill" data-fmdw-sched-preset="${index}" title="${esc(firstText(entry.title, entry.label))}">${esc(entry.label)}</button>`).join('')}</span>
              </div>`}
          </div>
          <span class="fmdw-field-error" data-fmdw-error hidden></span>
        </div>`;
      const refreshAmounts = () => {
        el.querySelectorAll('[data-fmdw-sched]').forEach((rowEl) => {
          const row = rows[Number(rowEl.dataset.fmdwSched)];
          const cents = rowEl.querySelector('[data-fmdw-sched-cents]');
          if (row && cents) cents.textContent = moneyFromCents(rowCents(row));
        });
        const summary = el.querySelector('[data-fmdw-sched-summary]');
        if (summary) summary.innerHTML = rows.length ? summaryHtml() : '';
      };
      el.querySelectorAll('[data-fmdw-sched]').forEach((rowEl) => {
        const index = Number(rowEl.dataset.fmdwSched);
        const row = rows[index];
        if (!row) return;
        rowEl.querySelector('[data-fmdw-sched-label]')?.addEventListener('change', (event) => { row.label = cleanText(event.target.value) || row.label; commit(); });
        rowEl.querySelector('[data-fmdw-sched-kind]')?.addEventListener('change', (event) => {
          // Keep the same money when switching between percent and dollars.
          const cents = rowCents(row);
          row.kind = event.target.value === 'fixed' ? 'fixed' : 'percent';
          if (row.kind === 'fixed') row.amount_cents = cents;
          else row.percent = basisCents() > 0 ? Math.round(cents / basisCents() * 1000) / 10 : 0;
          commit();
          render();
        });
        rowEl.querySelector('[data-fmdw-sched-value]')?.addEventListener('change', (event) => {
          if (row.kind === 'percent') row.percent = Math.min(100, Math.max(0, Number(event.target.value) || 0));
          else row.amount_cents = Math.max(0, Math.round(Number(event.target.value || 0) * 100));
          commit();
          refreshAmounts();
        });
        rowEl.querySelector('[data-fmdw-sched-due]')?.addEventListener('change', (event) => { row.due_rule = event.target.value; commit(); render(); });
        rowEl.querySelector('[data-fmdw-sched-date]')?.addEventListener('change', (event) => { row.due_date = cleanText(event.target.value); commit(); });
        rowEl.querySelector('[data-fmdw-sched-remove]')?.addEventListener('click', () => { rows.splice(index, 1); commit(); render(); });
      });
      el.querySelector('[data-fmdw-sched-add]')?.addEventListener('click', () => {
        const scheduled = rows.filter((row) => row.kind === 'percent').reduce((sum, row) => sum + row.percent, 0);
        rows.push(normalizeScheduleRow({ label: rows.length || word !== 'deposit' ? 'Payment' : 'Deposit', kind: 'percent', percent: Math.max(0, 100 - scheduled), due_rule: rows.length ? 'project_completion' : 'on_signature' }, rows.length));
        commit();
        render();
      });
      el.querySelectorAll('[data-fmdw-sched-preset]').forEach((button) => button.addEventListener('click', () => preset(obj(presets[Number(button.dataset.fmdwSchedPreset)]).parts)));
      el.querySelectorAll('[data-fmdw-pay-setup]').forEach((button) => button.addEventListener('click', setUpPayments));
      el.querySelector('[data-fmdw-pay-skip]')?.addEventListener('click', () => { paymentCallout = false; el.querySelector('[data-fmdw-pay-callout]')?.remove(); });
      // The summary is redrawn on every amount edit, so its button is found from the card.
      // Pressing it must not lose to the field being edited: leaving that
      // field redraws the summary, and a click would land on nothing.
      const card = el.querySelector('.fmdw-sched');
      card?.addEventListener('pointerdown', (event) => {
        if (!event.target.closest?.('[data-fmdw-sched-balance]')) return;
        event.preventDefault();
        if (el.contains(document.activeElement)) document.activeElement.blur();
        balance();
      });
      card?.addEventListener('click', (event) => { if (event.target.closest?.('[data-fmdw-sched-balance]')) balance(); });
      // Reorder: drag a row by its grip, or Alt + arrow keys on the grip.
      const move = (from, to) => {
        if (from === to || from < 0 || to < 0 || from >= rows.length || to >= rows.length) return;
        rows.splice(to, 0, rows.splice(from, 1)[0]);
        commit();
        render();
        el.querySelectorAll('[data-fmdw-sched-grip]')[to]?.focus();
      };
      let dragging = -1;
      el.querySelectorAll('[data-fmdw-sched]').forEach((rowEl) => {
        const index = Number(rowEl.dataset.fmdwSched);
        const grip = rowEl.querySelector('[data-fmdw-sched-grip]');
        if (!grip) return;
        grip.addEventListener('pointerdown', () => { rowEl.draggable = true; });
        grip.addEventListener('keydown', (event) => {
          if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
          event.preventDefault();
          move(index, index + (event.key === 'ArrowUp' ? -1 : 1));
        });
        rowEl.addEventListener('dragstart', (event) => {
          dragging = index;
          rowEl.classList.add('dragging');
          try { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', String(index)); } catch (e) { /* older browsers */ }
        });
        rowEl.addEventListener('dragend', () => {
          dragging = -1;
          rowEl.draggable = false;
          el.querySelectorAll('.fmdw-sched-row').forEach((other) => other.classList.remove('dragging', 'drop-before', 'drop-after'));
        });
        rowEl.addEventListener('dragover', (event) => {
          if (dragging < 0 || dragging === index) return;
          event.preventDefault();
          const rect = rowEl.getBoundingClientRect();
          const after = event.clientY > rect.top + rect.height / 2;
          rowEl.classList.toggle('drop-after', after);
          rowEl.classList.toggle('drop-before', !after);
        });
        rowEl.addEventListener('dragleave', () => rowEl.classList.remove('drop-before', 'drop-after'));
        rowEl.addEventListener('drop', (event) => {
          if (dragging < 0 || dragging === index) return;
          event.preventDefault();
          const after = rowEl.classList.contains('drop-after');
          const from = dragging;
          let to = index + (after ? 1 : 0);
          if (from < to) to -= 1;
          dragging = -1;
          move(from, to);
        });
      });
    };
    render();
    if (payments) {
      // The callout is for this person's first payment terms (their tour not finished yet) while setup is to do.
      Promise.all([
        Promise.resolve().then(() => payments.paymentsStatus()).catch(() => null),
        paymentCallout === undefined ? tourPending(PAYMENT_TERMS_TOUR) : Promise.resolve(paymentCallout)
      ]).then(([status, first]) => {
        if (destroyed) return;
        pay = status && typeof status.ready === 'boolean' ? status : null;
        if (paymentCallout === undefined && pay) paymentCallout = !!(pay.can_set_up && first);
        render();
        offerStepTour(PAYMENT_TERMS_TOUR, () => !destroyed && el.isConnected && el.getClientRects().length > 0);
      });
    }
    return {
      destroy: () => { destroyed = true; },
      validate: () => {
        if (ctx.item.required && !rows.length) return 'Add the payment terms to continue.';
        const basis = basisCents();
        const scheduled = rows.reduce((sum, row) => sum + rowCents(row), 0);
        return rows.length && basis > 0 && scheduled - basis > rows.length ? 'The payment schedule adds up to more than the total.' : null;
      }
    };
  });

  // ----------------------------------------------------------------- review
  // What the sender should know before this goes out: the total, anything
  // that looks unfinished, then the answers the workflow collected.
  /** "GAF Timberline NS, GAF Tiger Paw, + Drip edge upgrade" from a selections answer and the scope it picks from. */
  function scopePicksSummary(value, scopeItems){
    const picks = obj(value);
    const byId = new Map();
    const walk = (list) => arr(list).forEach((raw) => { const item = obj(raw); byId.set(cleanText(item.id), item); walk(item.children); });
    walk(scopeItems);
    const names = [];
    Object.entries(picks).forEach(([key, entry]) => {
      if (['evidence', 'recorded_at', 'captured_at', 'source'].includes(key)) return;
      if (typeof entry === 'string') { const item = byId.get(cleanText(entry)); if (item) names.push(firstText(item.name, item.label, prettyKey(entry))); }
      else if (entry === true) { const item = byId.get(cleanText(key)); if (item) names.push(`+ ${firstText(item.name, item.label, prettyKey(key))}`); }
    });
    return names.join(', ');
  }

  registerKind('review', (el, ctx) => {
    const workflow = ctx.workflow;
    const rows = [];
    const checks = [];
    let total = null;
    let schedule = [];
    let dueWord = 'deposit';
    // The questions of a page wherever it keeps them; a workflow that forks is reviewed along the way it took.
    const asked = (step) => { const inside = arr(obj(step).sections).flatMap((section) => arr(obj(section).items)); return inside.length ? inside : arr(obj(step).items); };
    const forks = arr(workflow.steps).some((step) => obj(step).next !== undefined || routesOf(asked(step)).length > 0);
    (forks ? workflowPath(workflow, ctx.scope()) : arr(workflow.steps)).forEach((step) => {
      asked(step).forEach((item) => {
        const kind = cleanText(obj(item).kind);
        if (kind === 'review') return;
        const writes = cleanText(obj(item).writes);
        if (!writes) return;
        const value = getPath(ctx.scope(), writes);
        if (kind === 'payment_schedule' && stepVisibleFor(obj(step), ctx.audience, workflow)) {
          dueWord = dueNowWord(item);
          // Percents of the total the schedule prices, as the payment terms step reads it.
          const basis = Math.round(scopeItemsTotal(arr(getPath(ctx.scope(), cleanText(obj(item).total_from) || 'params.scope_items'))) * 100);
          schedule = schedule.concat(arr(value).map(normalizeScheduleRow).map((row) => ({ ...row, cents: row.kind === 'fixed' ? row.amount_cents : Math.round(basis * row.percent / 100) })));
        }
        const hiddenHere = !stepVisibleFor(obj(step), ctx.audience, workflow) || !itemVisibleFor(obj(item), ctx.audience);
        if (kind === 'line_items_review' || kind === 'line_item_editor') {
          total = (total || 0) + scopeItemsTotal(value);
          let zeroQuantity = 0;
          let unpriced = 0;
          const groups = new Map();
          const walk = (list) => arr(list).forEach((raw) => {
            const line = obj(raw);
            const selection = obj(line.selection);
            if (cleanText(selection.mode) === 'choice' && cleanText(selection.group_id) && !groups.has(cleanText(selection.group_id))) groups.set(cleanText(selection.group_id), choiceGroupTitle(selection.group_title, cleanText(selection.group_id)));
            if (!scopeItemSelected(line)) return;
            const leaf = !arr(line.children).length;
            if (leaf && !(Number(line.quantity) > 0)) zeroQuantity += 1;
            else if (leaf && line.price_driving !== false && !(Number(line.unit_price) > 0)) unpriced += 1;
            walk(line.children);
          });
          walk(value);
          if (zeroQuantity) checks.push(`${zeroQuantity} line${zeroQuantity === 1 ? ' has' : 's have'} a quantity of 0. ${zeroQuantity === 1 ? 'It prints on the proposal and adds' : 'They print on the proposal and add'} nothing to the price — remove ${zeroQuantity === 1 ? 'it' : 'them'} or enter a quantity.`);
          if (unpriced) checks.push(`${unpriced} line${unpriced === 1 ? ' has' : 's have'} no unit price.`);
          if (groups.size) {
            // Plain words: which items have options, and that the price uses the one selected.
            const names = [...groups.values()];
            let list = names.join(', ');
            try { list = new Intl.ListFormat(globalThis.PlatformLanguage?.formatLocale?.() || 'en-US', { style: 'long', type: 'conjunction' }).format(names); } catch (e) { /* keep the comma list */ }
            checks.push(names.length === 1
              ? (globalThis.PlatformLanguage?.text("doc-workflow", "review_options_priced_one", `${list} has options. The price uses the one selected.`, { list }) ?? `${list} has options. The price uses the one selected.`)
              : (globalThis.PlatformLanguage?.text("doc-workflow", "review_options_priced_many", `${list} have options. The price uses the one selected for each.`, { list }) ?? `${list} have options. The price uses the one selected for each.`));
          }
        }
        if (isEmptyValue(value) && typeof value !== 'number' && typeof value !== 'boolean') {
          if (obj(item).required && !hiddenHere) checks.push(`${itemLabel(obj(item))} is not filled in.`);
          return;
        }
        const chosen = kind === 'select' ? resolveOptions(obj(item), ctx.scope(), ctx.services).find((option) => option.value === cleanText(value)) : null;
        // The customer's options read as the products they picked.
        const scopeSource = ['scope_items', 'scope_item_choice_groups'].includes(cleanText(obj(item).options_from || obj(item).optionsFrom));
        const picked = kind === 'choice_group' && scopeSource ? scopePicksSummary(value, arr(getPath(ctx.scope(), 'params.scope_items'))) : '';
        // Who answered: the customer's steps say so, rather than "your project team".
        const byCustomer = hiddenHere && stepAudiences(obj(step)).includes('customer');
        rows.push({ label: itemLabel(obj(item)), value: picked || (chosen ? chosen.label : formatValue(obj(item), value)), hidden: hiddenHere, byCustomer });
      });
    });
    el.innerHTML = `
      <div class="fmdw-field">
        <span class="fmdw-field-label">${esc(itemLabel(ctx.item) === 'Field' ? 'Review' : itemLabel(ctx.item))}</span>
        ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
        ${total === null ? '' : `<div class="fmdw-card fmdw-review-total"><span>${esc(firstText(ctx.item.total_label, 'Scope total'))}</span><b>${esc(moneyFromDollars(total))}</b></div>`}
        ${checks.length ? `<div class="fmdw-card fmdw-review-checks">${checks.map((text) => `<p><i class="fas fa-triangle-exclamation"></i> ${esc(text)}</p>`).join('')}</div>` : ''}
        <div data-fmdw-review-pay hidden></div>
        <div class="fmdw-card fmdw-review">
          ${rows.length ? rows.map((row) => `
            <div class="fmdw-review-row ${row.hidden ? 'muted' : ''}">
              <span>${esc(row.label)}${row.hidden ? ` <em>${row.byCustomer ? 'chosen by the customer' : (globalThis.PlatformLanguage?.htmlText("doc-workflow","m_b355543c278b0d","(set by your project team)") ?? "(set by your project team)")}</em>` : ''}</span>
              <b>${esc(row.value)}</b>
            </div>`).join('') : `<p class="fmdw-hint">${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_c36246dea049d6","Nothing has been filled in yet.") ?? "Nothing has been filled in yet.")}</p>`}
        </div>
        ${ctx.hasPreview ? `<p class="fmdw-hint"><i class="fas fa-eye"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_eff08b0fc06db7"," The live preview shows the finished document with these answers.") ?? " The live preview shows the finished document with these answers.")}</p>` : ''}
      </div>`;
    // Whether the document carries a pay link (GP-26): a coloured note, and a quiet way into setup when it does not.
    const payments = ctx.readonly ? null : paymentsServices(ctx);
    let destroyed = false;
    const depositCents = schedule.filter(dueNow).reduce((sum, row) => sum + row.cents, 0);
    const drawPay = (pay) => {
      const host = el.querySelector('[data-fmdw-review-pay]');
      if (!host || destroyed) return;
      if (!pay || typeof pay.ready !== 'boolean' || !schedule.length) { host.hidden = true; host.innerHTML = ''; return; }
      const reason = cleanText(pay.reason);
      const [state, icon, title, text] = pay.ready
        ? ['ready', 'fa-circle-check', 'Payments are on', depositCents > 0 ? `The customer can pay the ${moneyFromCents(depositCents)} ${dueWord} online in their customer portal when they sign.` : 'The customer can pay online in their customer portal.']
        : reason === 'not_approved'
          ? ['off', 'fa-hourglass-half', 'Payments are not on yet', 'Online payments start once your payment account is approved. Until then the payment terms show read-only, with no pay link.']
          : ['off', 'fa-circle-info', 'Payments are not set up', 'The payment terms show read-only, with no pay link. The customer pays you another way.'];
      host.hidden = false;
      host.innerHTML = `
        <div class="fmdw-pay-note ${state}" data-fmdw-pay-note="${state}">
          <i class="fas ${icon}"></i>
          <div class="fmdw-piece-copy"><strong>${esc(title)}</strong><small>${esc(text)}</small></div>
          ${pay.can_set_up ? `<button type="button" class="fmdw-btn ghost" data-fmdw-pay-setup><i class="fas fa-credit-card"></i> Set up payments</button>` : ''}
        </div>`;
      host.querySelector('[data-fmdw-pay-setup]')?.addEventListener('click', () => {
        Promise.resolve(payments.setUpPayments?.()).catch(() => null)
          .then(() => payments.paymentsStatus({ fresh: true })).catch(() => null)
          .then((next) => { if (next) drawPay(next); });
      });
    };
    if (payments) {
      Promise.resolve().then(() => payments.paymentsStatus()).catch(() => null).then((pay) => {
        drawPay(pay);
        if (!destroyed) offerStepTour(REVIEW_TOUR, () => !destroyed && el.isConnected && el.getClientRects().length > 0);
      });
    }
    return { destroy: () => { destroyed = true; } };
  });

  // ------------------------------------------------------ signature / payment
  function outputKeyFor(item, fallback){
    const writes = cleanText(obj(item).writes);
    if (writes.startsWith('outputs.')) return writes.slice('outputs.'.length);
    return firstText(obj(item).output_key, fallback);
  }
  function widgetContext(ctx, config, refresh){
    return {
      node: { id: uid('fmdw_widget'), type: 'widget', props: { widget: '', config } },
      config,
      data: null,
      mode: ctx.readonly ? 'static' : 'interactive',
      scope: ctx.scope(),
      themeVars: {},
      skin: {},
      outputs: obj(getPath(ctx.scope(), 'outputs')),
      api: obj(ctx.services).api || {},
      submitOutput: (key, value) => {
        return Promise.resolve(ctx.writePath(`outputs.${key}`, value)).then(result => { ctx.requestPreview(); return result; });
      },
      refresh: () => { try { refresh(); } catch (e) {} }
    };
  }
  function statusCardHtml(icon, title, sub, done){
    return `
      <div class="fmdw-card fmdw-status-card ${done ? 'done' : ''}">
        <span class="fmdw-status-icon"><i class="fas ${icon}"></i></span>
        <div class="fmdw-piece-copy"><strong>${esc(title)}</strong>${sub ? `<small>${esc(sub)}</small>` : ''}</div>
      </div>`;
  }

  // Server-generated document (receipt / follow-up): the backend mints the
  // configured document when this step completes and records its ref at the
  // item's outputs.* path — this card just reflects that state.
  registerKind('generate_document', (el, ctx) => {
    function draw(){
      const current = obj(ctx.value());
      const config = obj(ctx.item.config);
      const label = firstText(ctx.item.label, config.title, 'Generated document');
      if (cleanText(current.document_id)) {
        const canOpen = typeof obj(ctx.services).openDocument === 'function' && ctx.audience !== 'customer';
        el.innerHTML = `
          <div class="fmdw-field">
            <span class="fmdw-field-label">${String(esc(label))}</span>
            <div class="fmdw-gen-doc done">
              <i class="fas fa-clipboard-check"></i>
              <span class="fmdw-gen-doc-copy"><strong>${String(esc(firstText(current.title, label)))}</strong><small>${((v2) => globalThis.PlatformLanguage?.htmlText("doc-workflow","m_7cda0ae68e2436",`Generated ${v2}`,{v2}) ?? `Generated ${v2}`)(esc(cleanText(current.generated_at).slice(0, 10)))}</small></span>
              ${String(canOpen ? `<button type="button" class="fmdw-gen-doc-open" data-fmdw-gen-open>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_c25cc66b28cc9d","Open") ?? "Open")}</button>` : '')}
            </div>
          </div>`;
        el.querySelector('[data-fmdw-gen-open]')?.addEventListener('click', () => {
          try { obj(ctx.services).openDocument(cleanText(current.document_id)); } catch (e) { /* host handles */ }
        });
      } else {
        el.innerHTML = `
          <div class="fmdw-field">
            <span class="fmdw-field-label">${String(esc(label))}</span>
            <div class="fmdw-gen-doc pending">
              <i class="fas fa-file-medical"></i>
              <span class="fmdw-gen-doc-copy"><strong>${String(esc(firstText(config.title, label)))}</strong><small>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_3aae9c62ecf927","Created automatically when this step is completed.") ?? "Created automatically when this step is completed.")}</small></span>
            </div>
          </div>`;
      }
    }
    draw();
    return { validate: () => null };
  });

  registerKind('signature', (el, ctx) => {
    const key = outputKeyFor(ctx.item, 'sig_customer');
    const render = () => {
      const value = obj(getPath(ctx.scope(), `outputs.${key}`));
      const signed = !!firstText(value.signer_name, value.text, value.image_data);
      if (!['customer', 'field'].includes(ctx.audience) || ctx.readonly) {
        el.innerHTML = `
          <div class="fmdw-field">
            <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
            ${statusCardHtml('fa-signature', signed ? `Signed by ${firstText(value.signer_name, 'customer')}` : 'Awaiting customer signature', signed ? cleanText(value.signed_at).slice(0, 10) : 'The customer signs from their portal.', signed)}
            <span class="fmdw-field-error" data-fmdw-error hidden></span>
          </div>`;
        return;
      }
      const widget = root.FMDocWidgets?.get?.('doc.signature', 1);
      el.innerHTML = `
        <div class="fmdw-field">
          <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
          ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
          <div class="fmdw-card"><div class="fmdw-widget-host" data-fmdw-widget></div></div>
          <span class="fmdw-field-error" data-fmdw-error hidden></span>
        </div>`;
      const host = el.querySelector('[data-fmdw-widget]');
      if (widget?.renderInteractive) {
        try {
          widget.renderInteractive(host, widgetContext(ctx, { label: itemLabel(ctx.item), output_key: key, signer: 'customer' }, render));
          return;
        } catch (e) { /* fall through to the fallback card */ }
      }
      host.outerHTML = statusCardHtml('fa-signature', signed ? `Signed by ${firstText(value.signer_name, 'you')}` : 'Signature required', signed ? '' : 'Open the document view to sign.', signed);
    };
    render();
    return {
      validate: () => {
        if (!ctx.item.required) return null;
        const value = obj(getPath(ctx.scope(), `outputs.${key}`));
        return firstText(value.signer_name, value.text, value.image_data) ? null : 'A signature is required before continuing.';
      }
    };
  });

  registerKind('payment', (el, ctx) => {
    const key = outputKeyFor(ctx.item, 'payment');
    const render = () => {
      const value = getPath(ctx.scope(), `outputs.${key}`);
      const paymentValue = obj(value);
      const paid = !isEmptyValue(value) && !!firstText(paymentValue.payment_method, paymentValue.method, obj(paymentValue.checkout).payment_method);
      if (!['customer', 'field'].includes(ctx.audience) || ctx.readonly) {
        el.innerHTML = `
          <div class="fmdw-field">
            <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
            ${statusCardHtml('fa-credit-card', paid ? 'Payment received' : 'Awaiting payment', paid ? '' : 'The customer pays from their portal.', paid)}
            <span class="fmdw-field-error" data-fmdw-error hidden></span>
          </div>`;
        return;
      }
      const widget = root.FMDocWidgets?.get?.('doc.pay_now', 1);
      el.innerHTML = `
        <div class="fmdw-field">
          <span class="fmdw-field-label">${esc(itemLabel(ctx.item))}${ctx.item.required ? '<i class="fmdw-req">*</i>' : ''}</span>
          ${ctx.item.description ? `<span class="fmdw-field-desc">${esc(ctx.item.description)}</span>` : ''}
          <div class="fmdw-card"><div class="fmdw-widget-host" data-fmdw-widget></div></div>
          <span class="fmdw-field-error" data-fmdw-error hidden></span>
        </div>`;
      const host = el.querySelector('[data-fmdw-widget]');
      if (widget?.renderInteractive) {
        try {
          const config = { ...obj(ctx.item.config), label: itemLabel(ctx.item), output_key: key };
          const source = cleanText(config.source || ctx.item.amount_from);
          const scopedAmount = source
            ? getPath(ctx.scope(), source)
            : getPath(ctx.scope(), key === 'final_payment' ? 'params.final_payment_cents' : 'params.deposit_cents');
          if (scopedAmount !== undefined && scopedAmount !== null && scopedAmount !== '') config.amount_cents = Number(scopedAmount) || 0;
          widget.renderInteractive(host, widgetContext(ctx, config, render));
          return;
        } catch (e) { /* fall through */ }
      }
      host.outerHTML = statusCardHtml('fa-credit-card', paid ? 'Payment received' : 'Payment', paid ? '' : 'Payment can be completed from the document view.', paid);
    };
    render();
    return {
      validate: () => (ctx.item.required && isEmptyValue(getPath(ctx.scope(), `outputs.${key}`)) ? 'Payment is required before continuing.' : null)
    };
  });

  // ============================================================= mount
  function mount(container, options = {}){
    if (!container) throw new Error('FMDocWorkflow.mount: container is required');
    ensureStyles();

    const opts = obj(options);
    let workflow = obj(opts.workflow);
    // Laid out as the stepper (`pages`) unless the workflow says; on the stage for the others.
    const layout = ['cards', 'long', 'focus'].includes(cleanText(workflow.layout)) ? cleanText(workflow.layout) : 'pages';
    const requestedAudience = cleanText(opts.audience);
    const audience = ['customer', 'field'].includes(requestedAudience) ? requestedAudience : 'internal';
    const contract = obj(opts.contract && Object.keys(obj(opts.contract)).length ? opts.contract : workflow.contract);
    const services = obj(opts.services);
    const preview = opts.preview && typeof obj(opts.preview).resolve === 'function' ? obj(opts.preview) : null;
    const pinnedPreview = !!preview && preview.pinned === true;
    const collapsiblePreview = pinnedPreview && preview.collapsible === true;
    const hostTitle = typeof opts.onStepTitle === 'function';
    // What its words name about the customer, the company and the project comes with the workflow; a host's own values win.
    const extraScope = { ...obj(obj(opts.workflow).said_with) };
    for (const [key, value] of Object.entries(obj(opts.scope))) extraScope[key] = Object.keys(obj(extraScope[key])).length && value && typeof value === 'object' ? { ...extraScope[key], ...value } : value;
    const theme = firstText(opts.theme, obj(obj(workflow.audiences)[audience]).theme);
    const showWorkflowTitle = opts.showWorkflowTitle !== false;
    const ownFooter = opts.footer === false;
    const hostFooter = typeof Element !== 'undefined' && opts.footer instanceof Element ? opts.footer : null;

    const st = {
      params: obj(clone(obj(opts.state).params)),
      outputs: obj(clone(obj(opts.state).outputs)),
      completed: new Set(arr(obj(opts.state).completed_steps).map(cleanText).filter(Boolean)),
      currentId: cleanText(obj(opts.state).current_step),
      destroyed: false,
      itemHandles: [],
      previewTimer: 0,
      previewBusy: false,
      previewHandle: null,
      previewStale: false,
      // A collapsible preview: the person's choice (true open, false folded), or null for the step's default.
      previewOpen: null,
      // The stage (`stage` below): on once its files are there; `ask` is the question a `focus` step stands on.
      stage: false,
      ask: 0
    };

    function scope(){
      return { params: st.params, outputs: st.outputs, contract, ...extraScope };
    }

    // The decoded flow this stepper plays (flows phase 4), once the plan library is there; null with the switch off.
    const flowsOn = flowsDocumentsOn(opts);
    let played = null;
    function playedFlow(){
      if (!flowsOn) return null;
      if (played) return played;
      const plan = documentPlan();
      if (!plan) return null;
      const flow = obj(opts.flow).schema_version === 2 ? obj(opts.flow) : plan.decode(workflow);
      // The stored step objects, rebuilt once from the flow (the stepper compares steps by identity).
      const stepsById = new Map(arr(flow.steps).map((step) => [step, plan.storedStepOf(step)]));
      played = { plan, flow, stepsById, storedOf: (step) => stepsById.get(step), decodedOf: (stored) => [...stepsById.entries()].find(([, value]) => value === stored)?.[0] || plan.stepFor(flow, cleanText(obj(stored).id)) };
      return played;
    }

    function visibleSteps(){
      const sc = scope();
      const playing = playedFlow();
      if (playing) return playing.plan.steps(playing.flow, { audience, scope: sc }).map(playing.storedOf);
      return workflowPath(workflow, sc, (step) => stepVisibleFor(step, audience, workflow));
    }

    function stepItems(step){
      const sc = scope();
      const playing = playedFlow(), decodedStep = playing && playing.decodedOf(step);
      if (decodedStep) return playing.plan.items(playing.flow, decodedStep, { audience, scope: sc });
      // A step may itself be `{kind:"review"}` sugar with no items array.
      const sectionItems = arr(step.sections)
        .map(obj)
        .filter((section) => itemVisibleFor(section, audience))
        .filter((section) => whenPasses(section.when, sc))
        .flatMap((section) => arr(section.items));
      const items = sectionItems.length ? sectionItems : (arr(step.items).length ? arr(step.items) : (cleanText(step.kind) ? [{ kind: step.kind, ...obj(step.item) }] : []));
      return items.map(obj).filter((item) => itemVisibleFor(item, audience)).filter((item) => whenPasses(item.when, sc));
    }

    function stepSections(step){
      const sc = scope();
      const playing = playedFlow(), decodedStep = playing && playing.decodedOf(step);
      if (decodedStep) return playing.plan.sections(playing.flow, decodedStep, { audience, scope: sc });
      const sections = arr(step.sections).map(obj).filter((section) => itemVisibleFor(section, audience)).filter((section) => whenPasses(section.when, sc));
      if (sections.length) return sections.map((section) => ({ ...section, items: arr(section.items).map(obj).filter((item) => itemVisibleFor(item, audience)).filter((item) => whenPasses(item.when, sc)) }));
      return [{ id: `${cleanText(step.id)}_default`, title: '', items: stepItems(step), legacy: true }];
    }

    // Step-level `auto_skip_when_complete: true`: when FORWARD navigation
    // lands on the step and every answerable item already holds a complete
    // answer, the step is skipped (marked done). Manual entry — a rail click
    // or Back — always enters the step, even when it is complete.
    function stepAutoSkips(step, sc){
      if (obj(step).auto_skip_when_complete !== true) return false;
      const items = stepItems(step).filter((item) => !['review', 'signature', 'payment'].includes(cleanText(item.kind)) && !isShownKind(item.kind));
      if (!items.length) return false;
      return items.every((item) => itemAnswered(item, sc));
    }

    function currentIndex(steps){
      const index = steps.findIndex((step) => cleanText(step.id) === st.currentId);
      if (index >= 0) return index;
      // Default: first step not yet completed.
      const firstOpen = steps.findIndex((step) => !st.completed.has(cleanText(step.id)));
      return firstOpen >= 0 ? firstOpen : Math.max(0, steps.length - 1);
    }

    // Index of the first step that may NOT be jumped to: everything after the
    // first incomplete step (you can revisit done steps + the next open one).
    function firstLockedIndex(steps){
      for (let i = 0; i < steps.length; i += 1) {
        if (!st.completed.has(cleanText(steps[i].id))) return i + 1;
      }
      return steps.length;
    }

    // ------------------------------------------------------------- writes
    function allowedWrite(path){
      if (audience !== 'customer') return true;
      return cleanText(path).startsWith('outputs.');
    }
    function writePath(path, value){
      const target = cleanText(path);
      if (!target || !allowedWrite(target)) return false;
      if (target.startsWith('outputs.') && value?.__signing) {
        return Promise.resolve(opts.onWrite?.(target, clone(value))).then(result => {
          if (result === false) throw new Error('Signature was not recorded.');
          const retained = clone(value); delete retained.__signing;
          setPath(st.outputs, target.slice('outputs.'.length), retained);
          schedulePreview(); updateRail(); return true;
        });
      }
      const shape = stepShape();
      if (target.startsWith('params.')) setPath(st.params, target.slice('params.'.length), clone(value));
      else if (target.startsWith('outputs.')) setPath(st.outputs, target.slice('outputs.'.length), clone(value));
      else setPath(st.params, target, clone(value));
      try { opts.onWrite?.(target, clone(value)); } catch (e) { console.warn('FMDocWorkflow onWrite failed', e); }
      schedulePreview();
      // An answer that shows or hides questions on this step (`when`) redraws it where it stands (GP-104: sales tax
      // switched off hides its percentage).
      if (stepShape() !== shape) redrawInPlace();
      else { st.itemHandles.forEach((entry) => entry.handle?.say?.()); updateRail(); }
      return true;
    }

    /** Redraw the step where it stands; while someone is typing in it, once they leave the field. */
    function redrawInPlace(){
      if (st.redrawPending) return;
      st.redrawPending = true;
      const run = () => { st.redrawPending = false; if (!st.destroyed) renderStep({ inPlace: true }); };
      const active = container.ownerDocument?.activeElement;
      const typing = active && el.items.contains(active) && active.matches?.('textarea,select,input:not([type=checkbox]):not([type=radio]):not([type=button])');
      if (typing) active.addEventListener('blur', () => setTimeout(run, 0), { once: true });
      else setTimeout(run, 0);
    }

    /** Which questions the current step shows: a write that changes it redraws the step. */
    function stepShape(){
      const steps = visibleSteps();
      if (st.stage && layout === 'long') return stage.live(steps).map((entry) => `${cleanText(entry.id)}>${shapeOf(entry)}`).join('||');
      const step = steps.find((entry) => cleanText(entry.id) === st.currentId);
      return step ? shapeOf(step) : '';
    }
    const shapeOf = (step) => stepSections(step).map((section) => `${cleanText(section.id)}:${arr(section.items).map((item) => firstText(item.id, item.writes, item.kind)).join(',')}`).join('|');

    /** The deliverables are ready once the workflow stands on its last step (or has finished every one before it). */
    function deliverablesReady(){
      const steps = visibleSteps();
      if (steps.length <= 1) return true;
      if (st.stage && layout === 'long') return stage.whole(steps);
      const last = cleanText(steps[steps.length - 1].id);
      return cleanText(st.currentId) === last || steps.slice(0, -1).every((step) => st.completed.has(cleanText(step.id)));
    }
    function emitStepState(){
      const payload = { current_step: st.currentId, completed_steps: [...st.completed], ready: deliverablesReady() };
      try { opts.onStepState?.(payload); } catch (e) { /* host issue */ }
      try { opts.onStepChange?.(payload); } catch (e) { /* legacy alias */ }
    }

    // -------------------------------------------------------------- layout
    // A host with its own full-screen preview (Docs, the document setup) has no footer Preview toggle, so once the
    // person closes the docked preview with its X, this button at the top right of every step brings it back (GP-24).
    // It shows only while the preview is closed (`preview-closed`).
    const reopenPreviewHtml = preview && !pinnedPreview && typeof services.openFullPreview === 'function'
      ? `<button type="button" class="fmdw-btn ghost fmdw-preview-reopen" data-fmdw-preview-reopen title="Show the live preview"><i class="fas fa-eye"></i><span> Preview</span></button>`
      : '';
    container.innerHTML = `
      <div class="fmdw ${String(theme === 'portal' ? 'fmdw-portal' : '')} ${String(preview ? 'has-preview' : '')} ${String(pinnedPreview ? 'preview-pinned' : '')} ${String(collapsiblePreview ? 'preview-collapsible' : '')} ${String(hostTitle ? 'fmdw-host-title' : '')} ${String(cleanText(opts.phoneSteps) === 'bottom' ? 'fmdw-steps-bottom' : '')} ${String(ownFooter || hostFooter ? 'fmdw-host-foot' : '')}" data-fmdw-root>
        <aside class="fmdw-rail">
          <div class="fmdw-rail-head ${String(showWorkflowTitle ? '' : 'titleless')}">
            ${String(showWorkflowTitle ? `<strong>${esc(firstText(workflow.name, 'Workflow'))}</strong>` : '')}
            <span data-fmdw-rail-sub></span>
          </div>
          <nav class="fmdw-steps" data-fmdw-steps></nav>
        </aside>
        <section class="fmdw-main">
          <header class="fmdw-step-head" data-fmdw-step-head></header>
          <div class="fmdw-items" data-fmdw-items></div>
          <footer class="fmdw-foot">
            <button type="button" class="fmdw-btn" data-fmdw-back title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_9c5b830c019950"," Previous") ?? " Previous").trim()}"><i class="fas fa-arrow-left"></i><span class="fmdw-btn-label">${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_9c5b830c019950"," Previous") ?? " Previous")}</span></button>
            <span class="fmdw-foot-note" data-fmdw-foot-note></span>
            ${String(preview && !pinnedPreview && typeof services.openFullPreview !== 'function' ? `<button type="button" class="fmdw-btn ghost fmdw-preview-toggle" data-fmdw-preview-toggle title="Show or hide the live preview"><i class="fas fa-eye"></i><span> Preview</span></button>` : '')}
            <span class="fmdw-foot-deliver" data-fmdw-foot-deliver></span>
            <button type="button" class="fmdw-btn primary" data-fmdw-continue>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_854c72abba5166","Continue ") ?? "Continue ")}<i class="fas fa-arrow-right"></i></button>
          </footer>
        </section>
        ${String(preview ? `
        <div class="fmdw-resizer" data-fmdw-resizer title="Drag to resize the preview" role="separator" aria-orientation="vertical"></div>
        <aside class="fmdw-preview" data-fmdw-preview>
          <div class="fmdw-preview-head" data-fmdw-preview-head>
            <strong><i class="fas fa-eye"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_a979f59edfcd90"," Live preview") ?? " Live preview")}</strong>
            <div class="fmdw-preview-zoom">
              <button type="button" class="fmdw-icon-btn" data-fmdw-zoom-out title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_acf282d479dddf","Zoom out") ?? "Zoom out")}"><i class="fas fa-magnifying-glass-minus"></i></button>
              <button type="button" class="fmdw-zoom-pct" data-fmdw-zoom-fit title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_b4e9fa5595e7cf","Fit width") ?? "Fit width")}" data-fmdw-zoom-pct>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_2d8510904d5879","Fit") ?? "Fit")}</button>
              <button type="button" class="fmdw-icon-btn" data-fmdw-zoom-in title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_a593d968057ce9","Zoom in") ?? "Zoom in")}"><i class="fas fa-magnifying-glass-plus"></i></button>
              <button type="button" class="fmdw-icon-btn" data-fmdw-preview-refresh title="${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_acf1841e689f24","Refresh preview") ?? "Refresh preview")}"><i class="fas fa-rotate"></i></button>
              ${String(typeof services.openFullPreview === 'function' ? `<button type="button" class="fmdw-icon-btn" data-fmdw-preview-full title="Full screen"><i class="fas fa-expand"></i></button>` : '')}
              ${String(pinnedPreview ? '' : `<button type="button" class="fmdw-icon-btn" data-fmdw-preview-hide title="Hide the preview"><i class="fas fa-xmark"></i></button>`)}
            </div>
            ${String(collapsiblePreview ? `<button type="button" class="fmdw-icon-btn fmdw-preview-fold" data-fmdw-preview-fold aria-expanded="true" title="Show or hide the preview" aria-label="Show or hide the preview"><i class="fas fa-chevron-down"></i></button>` : '')}
          </div>
          <div class="fmdw-preview-stage" data-fmdw-preview-stage>
            <div class="fmdw-preview-empty"><i class="fas fa-file-lines"></i><span>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_cec49be42c7614","The preview updates as you answer.") ?? "The preview updates as you answer.")}</span></div>
          </div>
        </aside>` : '')}
      </div>`;

    const el = {
      root: container.querySelector('[data-fmdw-root]'),
      railSub: container.querySelector('[data-fmdw-rail-sub]'),
      steps: container.querySelector('[data-fmdw-steps]'),
      stepHead: container.querySelector('[data-fmdw-step-head]'),
      items: container.querySelector('[data-fmdw-items]'),
      back: container.querySelector('[data-fmdw-back]'),
      cont: container.querySelector('[data-fmdw-continue]'),
      footNote: container.querySelector('[data-fmdw-foot-note]'),
      deliver: container.querySelector('[data-fmdw-foot-deliver]'),
      previewToggle: container.querySelector('[data-fmdw-preview-toggle]'),
      preview: container.querySelector('[data-fmdw-preview]'),
      previewStage: container.querySelector('[data-fmdw-preview-stage]')
    };
    // A host footer: the bar's controls move there (their listeners and references go with them); the bar stays hidden.
    if (hostFooter) {
      const bar = container.querySelector('.fmdw-foot');
      hostFooter.innerHTML = '';
      while (bar?.firstChild) hostFooter.appendChild(bar.firstChild);
    }

    // ---------------------------------------------------------------- rail
    function updateRail(){
      if (st.destroyed) return;
      const steps = visibleSteps();
      const index = currentIndex(steps);
      const lockedFrom = firstLockedIndex(steps);
      st.currentId = cleanText(obj(steps[index]).id);
      if (st.stage) { stage.around(steps); return; }
      // One step needs no list of steps (GP-104).
      el.root.classList.toggle('single-step', steps.length <= 1);
      el.railSub.textContent = steps.length ? `Step ${index + 1} of ${steps.length}` : 'No steps';
      el.steps.innerHTML = steps.map((step, i) => {
        const id = cleanText(step.id);
        const done = st.completed.has(id);
        const current = i === index;
        const locked = !done && !current && i >= lockedFrom;
        return `
          <button type="button" class="fmdw-step ${current ? 'current' : ''} ${done ? 'done' : ''} ${locked ? 'locked' : ''}" data-fmdw-step="${esc(id)}" ${locked ? 'disabled' : ''}>
            <span class="fmdw-step-dot">${done && !current ? '<i class="fas fa-check"></i>' : (locked ? '<i class="fas fa-lock"></i>' : i + 1)}</span>
            <span class="fmdw-step-title">${esc(firstText(step.navigation_title, step.short_title, step.title, prettyKey(id)))}</span>
          </button>`;
      }).join('');
      el.steps.querySelectorAll('[data-fmdw-step]').forEach((button) => button.addEventListener('click', () => goTo(button.dataset.fmdwStep)));
    }

    // --------------------------------------------------------------- items
    function destroyItemHandles(){
      st.itemHandles.forEach((entry) => { try { entry.handle?.destroy?.(); } catch (e) {} });
      st.itemHandles = [];
    }

    function renderStep(options = {}){
      if (st.destroyed || st.waiting) return;
      if (stage) { stage.draw(obj(options)); if (st.stage) return; }
      const inPlace = obj(options).inPlace === true;
      const scrollTop = inPlace ? el.items.scrollTop : 0;
      const steps = visibleSteps();
      if (!steps.length) {
        el.stepHead.innerHTML = `<h2>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_cdf312ca4a3b4e","Nothing to fill in") ?? "Nothing to fill in")}</h2><p>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_44399b69b88f2d","This workflow has no steps for you right now.") ?? "This workflow has no steps for you right now.")}</p>`;
        el.items.innerHTML = `<div class="fmdw-empty"><i class="fas fa-circle-check"></i><span>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_b4700fabfa5e9b","You are all set.") ?? "You are all set.")}</span></div>`;
        el.back.hidden = true;
        el.cont.hidden = true;
        return;
      }
      const index = currentIndex(steps);
      const step = steps[index];
      st.currentId = cleanText(step.id);
      destroyItemHandles();
      const stepTip = cleanText(step.description) || (arr(step.items).length === 1 && audience === 'customer' ? cleanText(obj(arr(step.items)[0]).description) : '');
      el.stepHead.innerHTML = `
        <div class="fmdw-step-heading">
          <h2>${esc(firstText(step.title, prettyKey(step.id)))}${stepTip ? ` <button type="button" class="fmdw-step-info" aria-label="About this step"${tipAttrs(stepTip)}><i class="fas fa-circle-info"></i></button>` : ''}</h2>
        </div>
        <div class="fmdw-step-actions" data-fmdw-step-actions></div>
        ${reopenPreviewHtml}`;
      el.items.innerHTML = '';
      el.footNote.textContent = '';
      if (hostTitle) { try { opts.onStepTitle({ id: st.currentId, title: firstText(step.title, prettyKey(step.id)), index, count: steps.length }); } catch (e) { /* host bar */ } }
      // The review step opens a collapsible preview, whatever was chosen before it.
      if (collapsiblePreview && !inPlace && isReviewStep(step, steps)) st.previewOpen = null;
      const sections = stepSections(step);
      const items = sections.flatMap((section) => arr(section.items));
      if (!items.length) {
        el.items.innerHTML = `<div class="fmdw-empty"><i class="fas fa-circle-info"></i><span>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_8a8fecd55b2bdc","Nothing to answer on this step.") ?? "Nothing to answer on this step.")}</span></div>`;
      }
      mountSections(step, sections, items, el.items, el.stepHead.querySelector('[data-fmdw-step-actions]'), { inPlace });
      drawFooter(steps, step, index >= steps.length - 1, index === 0);
      updateRail();
      if (collapsiblePreview) applyPreviewLayout();
      // Scroll the pane back to the top on step change; a step redrawn in place stays where it was.
      try { el.items.scrollTop = scrollTop; } catch (e) {}
    }

    /** Draws a step's sections and their items into `into`, and keeps their handles. */
    function mountSections(step, sections, items, into, stepActions, { inPlace = false } = {}){
      const renderItem = (item, parent, section) => {
        const holder = document.createElement('div');
        // A hint shown as an info tooltip beside the label rather than as text under it
        // (presentation.hint "tooltip" on the item, or presentation.hints on its section; GP-157).
        const tipText = firstText(obj(item.presentation).hint, obj(obj(section).presentation).hints) === 'tooltip' ? cleanText(item.description) : '';
        const itemTransition = obj(obj(item.presentation).transition);
        // Lists and grids need the full row; simple fields pair up.
        const wide = ['measurements', 'payment_schedule', 'line_items_review', 'line_item_editor', 'review', 'content_blocks', 'piece_select', 'piece_picker', 'choice_group'].includes(cleanText(item.kind))
          || obj(item.presentation).multiline === true || ['cards', 'tiles'].includes(cleanText(obj(item.presentation).style));
        holder.className = `fmdw-item ${wide ? 'fmdw-item-wide' : ''} fmdw-enter-${inPlace ? 'none' : firstText(itemTransition.type, 'fade').replace(/[^a-z-]/gi, '')}`;
        // The step's only question, a whole-width one: the step title already names it, so a
        // narrow host (the documents app on a phone) can leave out its own label.
        if (wide && items.length === 1 && !sections.some((section) => cleanText(section.title))) holder.classList.add('fmdw-item-sole');
        holder.style.setProperty('--fmdw-enter-ms', `${Math.max(0, Number(itemTransition.duration_ms || 180))}ms`);
        if (item.disabled === true) {
          holder.classList.add('fmdw-capability-disabled');
          holder.setAttribute('aria-disabled', 'true');
          holder.setAttribute('data-disabled-reason', firstText(item.disabled_reason, 'This feature is disabled for this organization.'));
        }
        if (['half', 'third'].includes(cleanText(item.width))) holder.dataset.width = cleanText(item.width);
        if (isShownKind(item.kind)) holder.classList.add('fmdw-item-shown');
        parent.appendChild(holder);
        const renderer = kindRegistry.get(cleanText(item.kind));
        const readonly = item.disabled === true || opts.readonly === true || !allowedWrite(cleanText(item.writes) || 'params._');
        const ctx = {
          item: tipText ? { ...item, description: '' } : item,
          step,
          audience,
          readonly,
          disabled: item.disabled === true,
          workflow,
          services,
          hasPreview: !!preview,
          // A step made of one item may put its actions beside the step title.
          stepActions: items.length === 1 ? stepActions : null,
          // On the stage: a few answers are buttons, and picking the only thing asked moves on.
          stage: st.stage,
          picked: () => stage?.picked(step, item),
          sample: opts.sample === true,
          scope,
          value: () => getPath(scope(), cleanText(item.writes)),
          write: (value) => writePath(cleanText(item.writes), value),
          writePath,
          options: () => resolveOptions(item, scope(), services),
          requestPreview: () => schedulePreview(),
          // Advance the stepper (validation still applies) — used by kinds
          // whose embedded flow finishing means "this step is done".
          next: () => goNext(),
          helpers: { esc, cleanText, moneyFromCents, moneyFromDollars, prettyKey, clone }
        };
        if (!renderer) {
          holder.innerHTML = `<div class="fmdw-card"><p class="fmdw-hint"><i class="fas fa-puzzle-piece"></i>${((v0) => globalThis.PlatformLanguage?.htmlText("doc-workflow","m_2060888166e53b",` This question type ("${v0}") is not supported in this view.`,{v0}) ?? ` This question type ("${v0}") is not supported in this view.`)(esc(item.kind))}</p></div>`;
          st.itemHandles.push({ item, el: holder, handle: {}, step: cleanText(step.id) });
          return;
        }
        let handle = {};
        try { handle = obj(renderer(holder, ctx)); }
        catch (error) {
          console.warn('FMDocWorkflow kind renderer failed', item.kind, error);
          holder.innerHTML = `<div class="fmdw-card"><p class="fmdw-hint"><i class="fas fa-triangle-exclamation"></i>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_63c83caf528f7c"," This question could not be displayed.") ?? " This question could not be displayed.")}</p></div>`;
        }
        if (tipText) addItemTip(holder, tipText);
        st.itemHandles.push({ item, el: holder, ctx, handle, step: cleanText(step.id) });
      };
      sections.forEach((section) => {
        const sectionEl = document.createElement('section');
        const transition = obj(section.transition);
        const sectionLook = obj(section.presentation);
        // presentation.columns (2 or 3) lays a section's questions out in that many columns; dense tightens it (GP-157).
        const columns = [2, 3].includes(Number(sectionLook.columns)) ? Number(sectionLook.columns) : 0;
        sectionEl.className = `fmdw-section${columns ? ' fmdw-section-cols' : ''}${sectionLook.dense === true ? ' fmdw-section-dense' : ''} fmdw-enter-${esc(inPlace ? 'none' : firstText(transition.type, section.legacy ? 'none' : 'grow'))}`;
        sectionEl.style.setProperty('--fmdw-enter-ms', `${Math.max(0, Number(transition.duration_ms || 220))}ms`);
        const background = firstText(obj(section.style).background);
        if (background) sectionEl.style.background = background;
        if (cleanText(section.title) && cleanText(section.title).toLowerCase() !== cleanText(step.title).toLowerCase()) sectionEl.innerHTML = `<h3>${esc(section.title)}</h3>${cleanText(section.description) ? `<p>${esc(section.description)}</p>` : ''}`;
        const body = document.createElement('div'); body.className = `fmdw-section-items${columns ? ` fmdw-cols-${columns}` : ''}`; sectionEl.appendChild(body); into.appendChild(sectionEl);
        // Lines that say how wide they are share rows by that; the ones that do not have a row of their own (GP-746).
        if (!columns && arr(section.items).some((item) => ['half', 'third'].includes(cleanText(item.width)))) body.classList.add('fmdw-lines');
        arr(section.items).forEach((item) => renderItem(item, body, section));
      });
    }

    /** The bar's buttons as this step has them. */
    function drawFooter(steps, step, isLast, isFirst){
      el.back.hidden = isFirst && typeof opts.onBackFromFirst !== 'function';
      el.cont.hidden = false;
      el.cont.innerHTML = isLast
        ? `${esc(firstText(obj(opts.labels).finish, 'Submit'))} <i class="fas fa-check"></i>`
        : `${esc(firstText(obj(opts.labels).continue, 'Next'))} <i class="fas fa-arrow-right"></i>`;
      // On the last step the host says what else the workflow hands over
      // (present, share...): [{ label, icon, title?, disabled?, run }]. They
      // sit beside the finish button; a workflow that declares none has none.
      const deliver = el.deliver;
      if (deliver) {
        deliver.innerHTML = '';
        const forStep = st.currentId;
        if (isLast && opts.readonly !== true && typeof services.deliverables === 'function') {
          Promise.resolve().then(() => services.deliverables()).then((actions) => {
            if (st.destroyed || st.currentId !== forStep) return;
            const list = arr(actions).map(obj).filter((action) => cleanText(action.label));
            deliver.innerHTML = list.map((action, at) => `<button type="button" class="fmdw-btn ${action.quiet ? 'ghost' : ''}" data-fmdw-deliver-run="${at}" data-fmdw-deliver="${esc(cleanText(action.id))}" ${action.disabled ? 'disabled' : ''} title="${esc(firstText(action.title, action.label))}" aria-label="${esc(action.label)}"><i class="fas ${esc(firstText(action.icon, 'fa-arrow-right'))}"></i><span class="fmdw-btn-label"> ${esc(action.label)}</span></button>`).join('');
            deliver.querySelectorAll('[data-fmdw-deliver-run]').forEach((button) => button.addEventListener('click', () => {
              try { list[Number(button.dataset.fmdwDeliverRun)].run?.(); } catch (e) { /* host action */ }
            }));
          }).catch(() => {});
        }
      }
    }

    /** The step a collapsible preview opens on: one with a `review` item, else the last. */
    function isReviewStep(step, steps){
      const items = stepItems(step);
      if (items.some((item) => cleanText(item.kind) === 'review') || cleanText(step.kind) === 'review') return true;
      return !steps.some((other) => stepItems(other).some((item) => cleanText(item.kind) === 'review')) && step === steps[steps.length - 1];
    }

    function validateCurrentStep(only){
      let firstError = null;
      st.itemHandles.forEach((entry) => {
        if (only && !only(entry)) return;
        let message = null;
        try { message = obj(entry.item).disabled !== true && entry.handle?.validate ? entry.handle.validate() : null; } catch (e) { message = null; }
        if (!message && entry.ctx && obj(entry.item).required && obj(entry.item).disabled !== true && isEmptyValue(entry.ctx.value())) {
          const kind = cleanText(entry.item.kind);
          if (!['review', 'signature', 'payment'].includes(kind)) message = 'This field is required.';
        }
        const errorEl = entry.el.querySelector('[data-fmdw-error]');
        if (errorEl) {
          errorEl.hidden = !message;
          errorEl.textContent = message || '';
        }
        entry.el.classList.toggle('invalid', !!message);
        if (message && !firstError) firstError = entry;
      });
      if (firstError) {
        if (st.stage) stage.reveal(firstError);
        else try { firstError.el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
        el.footNote.textContent = (globalThis.PlatformLanguage?.text("doc-workflow","m_252c511fd2c95b","Fill in the highlighted fields to continue.") ?? "Fill in the highlighted fields to continue.");
      } else {
        el.footNote.textContent = '';
      }
      return !firstError;
    }

    function goNext(){
      st.itemHandles.forEach((entry) => { try { entry.handle?.commit?.(); } catch (e) { /* the item keeps its own value */ } });
      if (st.stage && stage.next()) return;
      if (!validateCurrentStep()) return;
      let steps = visibleSteps();
      const index = currentIndex(steps);
      const step = steps[index];
      st.completed.add(cleanText(step.id));
      // Recompute: completing this step's writes may reveal `when` steps.
      steps = visibleSteps();
      let nextIndex = steps.findIndex((s) => cleanText(s.id) === cleanText(step.id)) + 1;
      if (nextIndex <= 0) nextIndex = index + 1;
      // Skip past auto_skip_when_complete steps that are already answered.
      const sc = scope();
      while (nextIndex < steps.length && stepAutoSkips(steps[nextIndex], sc)) {
        st.completed.add(cleanText(steps[nextIndex].id));
        nextIndex += 1;
      }
      if (nextIndex >= steps.length) {
        emitStepState();
        try { opts.onComplete?.({ params: clone(st.params), outputs: clone(st.outputs) }); } catch (e) { console.warn('FMDocWorkflow onComplete failed', e); }
        return;
      }
      st.currentId = cleanText(steps[nextIndex].id);
      emitStepState();
      renderStep();
    }
    function goBack(){
      if (st.stage && stage.back()) return;
      const steps = visibleSteps();
      const index = currentIndex(steps);
      if (index <= 0) { if (index === 0 && typeof opts.onBackFromFirst === 'function') opts.onBackFromFirst(); return; }
      st.currentId = cleanText(steps[index - 1].id);
      emitStepState();
      renderStep();
    }
    function goTo(stepId){
      const steps = visibleSteps();
      const target = steps.find((step) => cleanText(step.id) === cleanText(stepId));
      if (!target) return;
      const targetIndex = steps.indexOf(target);
      const lockedFrom = firstLockedIndex(steps);
      if (targetIndex >= lockedFrom && !st.completed.has(cleanText(target.id)) && audience === 'internal') return; // customer + field task links may jump directly
      st.currentId = cleanText(target.id);
      emitStepState();
      renderStep();
    }


    // --------------------------------------------------------------- stage
    // The other layouts (docs/architecture/flows.md, "Layouts"): the steps as cards on the shared stage
    // (libraries/flows/stage.js). `cards`: the step a person is on is live, the ones behind it read back with what was
    // answered and take them back when pressed, the ones ahead show what is coming. `long`: every step up to the next
    // open fork is live on one sheet. `focus`: one question at a time. The items, the writes and the footer's own buttons
    // are the stepper's: only where they stand is different.
    const WIDE_KINDS = ['measurements', 'line_items_review', 'line_item_editor', 'review', 'piece_select', 'piece_picker', 'payment_schedule', 'content_blocks', 'signature', 'payment', 'widget'];
    const stage = layout === 'pages' ? null : (() => {
      const long = layout === 'long', focus = layout === 'focus';
      const cards = new Map(); // step id → { el, shape } of the live ones
      const reads = new Map(); // step id → { el, html } of the ones that only read
      let deck = null, foot = null, groups = [], shownId = '', fromEnd = false, moved = false;
      const idOf = (step) => cleanText(obj(step).id);
      const titleOf = (step) => firstText(step.title, prettyKey(step.id));
      const big = (kind) => WIDE_KINDS.includes(cleanText(kind)) || cleanText(kind) === 'choice_group';
      /** A step's only question asked in the words of its title: they are said once. */
      const says = (step, item) => { const asked = answers(step); return asked.length === 1 && firstText(item.id, item.writes) === firstText(asked[0].id, asked[0].writes) && itemLabel(item).toLowerCase() === titleOf(step).toLowerCase(); };
      const answers = (step) => stepItems(step).filter((item) => !isShownKind(item.kind));
      const fine = () => !!root.matchMedia?.('(hover:hover) and (pointer:fine)').matches;
      const calm = () => !!root.matchMedia?.('(prefers-reduced-motion:reduce)').matches;

      /** Whether a step still waits for the answer that says where it goes: what comes after it is not known yet. */
      function undecided(step){
        if (st.completed.has(idOf(step))) return false;
        return routesOf(stepItems(step)).some((route) => isEmptyValue(getPath(scope(), cleanText(route.writes))));
      }
      /** The steps that are certain from here on: up to and with the next open fork. */
      function known(steps, from){
        const list = [];
        for (let i = from; i < steps.length; i += 1) { list.push(steps[i]); if (undecided(steps[i])) break; }
        return list;
      }
      const live = (steps) => long ? known(steps, 0) : steps.filter((step) => idOf(step) === st.currentId);
      /** Whether everything there is to fill in is on the sheet. */
      const whole = (steps) => { const list = known(steps, 0); return list.length === steps.length && !undecided(list[list.length - 1] || {}); };

      // A step as it reads: its words, its questions, and what was answered.
      function readHtml(step, done){
        const sc = scope(), lines = stepItems(step).map((item) => {
          const kind = cleanText(item.kind);
          if (kind === 'widget') return cleanText(item.label) ? `<div class="fms-q"><b>${esc(item.label)}</b></div>` : '';
          if (isShownKind(kind)) return shownHtml(item, services);
          // A review repeats the answers: before and after it is on, it needs no more than its step's title.
          if (kind === 'review' || !cleanText(item.writes)) return '';
          const value = getPath(sc, cleanText(item.writes)), empty = isEmptyValue(value), options = ['select', 'multi_select', 'choice_group'].includes(kind) ? resolveOptions(item, sc, services) : kind === 'boolean' ? [{ value: 'yes', label: L('yes', 'Yes') }, { value: 'no', label: L('no', 'No') }] : [];
          const label = itemLabel(item), same = says(step, item);
          if (options.length && plainOptions(options, services)) {
            const held = kind === 'boolean' ? [value === true ? 'yes' : value === false ? 'no' : ''] : (Array.isArray(value) ? value : [value]).map((entry) => cleanText(obj(entry).value ?? entry));
            if (done && !held.some(Boolean)) return '';
            return `<div class="fms-q">${same ? '' : `<b>${esc(label)}</b>`}<span class="fms-ways">${options.filter((opt) => !done || kind !== 'multi_select' || held.includes(opt.value)).map((opt) => `<span class="fms-way" data-chosen="${held.includes(opt.value)}">${esc(opt.label)}</span>`).join('')}</span></div>`;
          }
          if (empty) return done || !label || (same && big(kind)) ? '' : `<div class="fms-q">${same ? '' : `<b>${esc(label)}</b>`}${big(kind) ? '' : '<i></i>'}</div>`;
          const named = options.length ? (Array.isArray(value) ? value : [value]).map((entry) => { const raw = cleanText(obj(entry).value ?? entry); return options.find((opt) => opt.value === raw)?.label || prettyKey(raw); }).join(', ') : kind === 'percent' ? `${formatValue(item, value)}%` : formatValue(item, value);
          return label || named ? `<div class="fms-q">${label && !same ? `<b>${esc(label)}</b>` : ''}<span>${esc(named)}</span></div>` : '';
        }).filter(Boolean).join('');
        const title = titleOf(step);
        return `${title ? `<h3 class="fms-title">${esc(title)}</h3>` : ''}${lines ? `<div class="fms-lines">${lines}</div>` : ''}`;
      }
      function readCard(step, done){
        const html = readHtml(step, done);
        let entry = reads.get(idOf(step));
        if (!entry || entry.html !== html) { const node = document.createElement('div'); node.innerHTML = html; entry = { el: node, html }; reads.set(idOf(step), entry); }
        return entry.el;
      }
      function liveCard(step, options){
        const id = idOf(step), node = document.createElement('div'), sections = stepSections(step), items = sections.flatMap((section) => arr(section.items));
        node.className = `fmdw-card-step${items.some((item) => big(item.kind)) ? ' fmdw-card-wide' : ''}${items.some((item) => !isShownKind(item.kind) && says(step, item)) ? ' fmdw-card-same' : ''}`; node.dataset.fmdwCard = id;
        const about = cleanText(step.description);
        node.innerHTML = `<div class="fmdw-card-head"><h3 class="fms-title">${esc(titleOf(step))}</h3><div class="fmdw-step-actions" data-fmdw-step-actions></div>${reopenPreviewHtml}</div>${about ? `<p class="fmdw-card-about">${esc(about)}</p>` : ''}<div class="fmdw-card-items" data-fmdw-card-items></div>`;
        const into = node.querySelector('[data-fmdw-card-items]');
        mountSections(step, sections, items, into, node.querySelector('[data-fmdw-step-actions]'), { inPlace: true, ...options });
        if (long) node.addEventListener('focusin', () => stand(id));
        return node;
      }
      /** On one long page a person stands on the step they are filling in. */
      function stand(id){ if (st.currentId === id) return; st.currentId = id; shownId = id; emitStepState(); }

      function drop(id){
        const gone = st.itemHandles.filter((entry) => entry.step === id);
        gone.forEach((entry) => { try { entry.handle?.destroy?.(); } catch (e) {} });
        st.itemHandles = st.itemHandles.filter((entry) => entry.step !== id);
        cards.delete(id);
      }
      /** The live cards of these steps: one already there stays, unless it asks something else now or is to be drawn again. */
      function mountLive(steps, again){
        const wanted = live(steps), ids = new Set(wanted.map(idOf));
        for (const id of [...cards.keys()]) if (!ids.has(id)) drop(id);
        for (const step of wanted) {
          const id = idOf(step), shape = shapeOf(step), entry = cards.get(id);
          if (entry && !again && entry.shape === shape) continue;
          if (entry) drop(id);
          cards.set(id, { shape, el: liveCard(step) });
        }
      }
      function place(steps, options = {}){
        const index = currentIndex(steps), on = long ? known(steps, 0) : null;
        const locked = firstLockedIndex(steps);
        const list = (long ? on : [...steps.slice(0, index), ...known(steps, index)]).map((step, i) => {
          const id = idOf(step), entry = cards.get(id), done = st.completed.has(id) || (!long && i < index);
          if (entry) return { id, title: titleOf(step), state: id === st.currentId ? 'now' : done ? 'done' : 'next', el: entry.el, n: i + 1 };
          return { id, title: titleOf(step), state: done ? 'done' : 'next', el: readCard(step, done), n: i + 1, pick: i < index || i < locked || i === index + 1 };
        });
        for (const id of [...reads.keys()]) if (!list.some((card) => card.id === id && !cards.has(id))) reads.delete(id);
        deck.set(list, { now: st.currentId, still: options.still === true, from: fromEnd ? 'end' : '' });
        return list;
      }
      function footer(steps){
        const index = currentIndex(steps), last = long ? whole(steps) : index >= steps.length - 1 && !undecided(steps[index]);
        drawFooter(steps, steps[index], last && (!focus || st.ask >= groups.length - 1), long || (index === 0 && (!focus || st.ask === 0)));
        if (!ownFooter && !hostFooter) dock(steps);
      }
      /** Where the bar's buttons stand: on the card, or under everything while an open preview takes half a small screen. */
      function dock(steps = visibleSteps()){
        if (ownFooter || hostFooter || !deck) return;
        const under = pinnedPreview && el.root.classList.contains('narrow') && !el.root.classList.contains('preview-folded'), buttons = [el.back, el.footNote, el.previewToggle, el.deliver, el.cont];
        el.root.classList.toggle('fmdw-foot-under', under);
        const bar = el.root.querySelector('.fmdw-foot');
        if (under) { foot?.remove(); for (const node of buttons) if (node && node.parentNode !== bar) bar.append(node); }
        else {
          foot ||= Object.assign(document.createElement('div'), { className: 'fms-foot fmdw-stage-foot' });
          // The bar's own buttons stand on the card a person is on (at the end of the sheet on one long page).
          for (const node of buttons) if (node && node.parentNode !== foot) foot.append(node);
          const at = cards.get(long ? idOf(known(steps, 0).slice(-1)[0]) : st.currentId)?.el;
          if (at && foot.parentNode !== at) at.append(foot);
        }
      }

      // One question at a time: what is shown before a question comes with it.
      function group(){
        groups = [];
        let current = [];
        const entries = st.itemHandles.filter((entry) => entry.step === st.currentId && !entry.el.hidden);
        for (const entry of entries) { current.push(entry); if (!isShownKind(entry.item.kind)) { groups.push(current); current = []; } }
        if (current.length) groups.push(current);
        st.ask = Math.min(fromEnd ? Math.max(0, groups.length - 1) : st.ask, Math.max(0, groups.length - 1));
        paintGroup();
      }
      function paintGroup(){
        groups.forEach((entries, index) => entries.forEach((entry) => entry.el.toggleAttribute('data-later', index !== st.ask)));
        const body = cards.get(st.currentId)?.el;
        body?.querySelectorAll('.fmdw-section').forEach((section) => section.toggleAttribute('data-later', !section.querySelector('.fmdw-item:not([data-later]):not([hidden])')));
        // The card is as wide as the question on it.
        body?.classList.toggle('fmdw-card-wide', (groups[st.ask] || []).some((entry) => big(entry.item.kind)));
      }
      function turn(way){
        st.ask += way; paintGroup(); el.footNote.textContent = ''; footer(visibleSteps()); bar();
        const body = cards.get(st.currentId)?.el;
        if (!calm()) body?.querySelector('[data-fmdw-card-items]')?.animate?.([{ opacity: 0, transform: `translateX(${way * 34}px)` }, { opacity: 1, transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
        deck.go(st.currentId, { still: true }); type();
      }
      /** The bar on top fills as the questions of a step are answered, not only when the step is done. */
      function bar(){
        if (!focus) return;
        const on = deck.root.querySelector('.fms-bar i[data-on]:last-of-type') || [...deck.root.querySelectorAll('.fms-bar i[data-on]')].pop();
        deck.root.querySelectorAll('.fms-bar i').forEach((node) => node.style.removeProperty('background'));
        if (on && groups.length > 1) { const part = Math.round((st.ask + 1) / groups.length * 100); on.style.background = `linear-gradient(to right,var(--primary) ${part}%,var(--fm-border,#e4e7ec) ${part}%)`; }
      }
      function type(){
        if (!moved || !fine()) return;
        const near = (focus ? groups[st.ask] || [] : st.itemHandles.filter((entry) => entry.step === st.currentId)).find((entry) => !isShownKind(entry.item.kind));
        // Only a first question that is typed into takes the cursor: one asked with buttons is not skipped over.
        if (near && !WIDE_KINDS.includes(cleanText(near.item.kind))) near.el.querySelector('.fmdw-field :is(input:not([type=checkbox],[type=radio],[type=file]),textarea):not([disabled])')?.focus({ preventScroll: true });
      }

      /** One long page has the review under the questions it repeats: it follows them, a moment after each answer. */
      let checking = 0;
      function recheck(){
        clearTimeout(checking);
        checking = setTimeout(() => {
          if (st.destroyed || !deck) return;
          const steps = visibleSteps(), due = live(steps).filter((step) => stepItems(step).some((item) => cleanText(item.kind) === 'review') && !cards.get(idOf(step))?.el.contains(container.ownerDocument.activeElement));
          if (!due.length) return;
          due.forEach((step) => drop(idOf(step)));
          mountLive(steps, false); place(steps, { still: true }); footer(steps);
        }, 350);
      }

      return {
        live, whole, dock,
        draw(options){
          if (!root.FirstMateStage) return;
          const steps = visibleSteps(), index = currentIndex(steps);
          el.root.classList.toggle('fmdw-stage', steps.length > 0);
          el.root.classList.toggle('single-step', steps.length > 0);
          st.stage = steps.length > 0;
          if (!st.stage) { deck?.destroy(); deck = null; cards.clear(); shownId = ''; return; }
          st.currentId = idOf(steps[index]);
          if (!deck) { el.items.innerHTML = ''; deck = root.FirstMateStage.deck(el.items, { layout, kind: 'workflow', count: () => long ? 0 : steps.length, onPick: (id) => {
            const now = visibleSteps(), at = now.findIndex((step) => idOf(step) === id), here = currentIndex(now);
            moved = true;
            if (at === here + 1 && !st.completed.has(id)) goNext(); else goTo(id);
          } }); }
          const inPlace = options.inPlace === true, changed = shownId !== st.currentId;
          if (changed && !inPlace && !fromEnd) st.ask = 0;
          el.footNote.textContent = '';
          // A redraw where it stands keeps every other card; anything else draws the live ones again from the answers.
          if (inPlace && long) mountLive(steps, false); else mountLive(steps, true);
          if (focus) group();
          footer(steps);
          if (hostTitle) { try { opts.onStepTitle({ id: st.currentId, title: titleOf(steps[index]), index, count: steps.length }); } catch (e) { /* host bar */ } }
          if (collapsiblePreview && !inPlace && !long && isReviewStep(steps[index], steps)) st.previewOpen = null;
          place(steps, { still: !changed || !moved });
          bar();
          if (collapsiblePreview) applyPreviewLayout();
          if (changed && !inPlace) type();
          shownId = st.currentId; fromEnd = false; moved = true;
        },
        /** An answer changed: what the other cards read, and what is ahead, follows. */
        around(steps){ if (deck && steps.length) { place(steps, { still: true }); footer(steps); bar(); if (long) recheck(); } },
        /** Next, where the layout moves within what is on screen; false leaves it to the stepper. */
        next(){
          const steps = visibleSteps();
          moved = true;
          if (focus && st.ask < groups.length - 1) {
            const here = new Set(groups[st.ask]);
            if (validateCurrentStep((entry) => here.has(entry))) turn(1);
            return true;
          }
          if (!long) return false;
          if (!validateCurrentStep()) return true;
          const list = known(steps, 0);
          list.forEach((step) => st.completed.add(idOf(step)));
          const now = visibleSteps(), at = now.findIndex((step) => !st.completed.has(idOf(step)));
          if (at < 0) {
            emitStepState();
            updateRail();
            try { opts.onComplete?.({ params: clone(st.params), outputs: clone(st.outputs) }); } catch (e) { console.warn('FMDocWorkflow onComplete failed', e); }
            return true;
          }
          st.currentId = idOf(now[at]); emitStepState(); this.draw({ inPlace: true });
          return true;
        },
        back(){
          moved = true;
          // One long page has nothing before it but what the host has.
          if (long) { opts.onBackFromFirst?.(); return true; }
          if (focus && st.ask > 0) { turn(-1); return true; }
          fromEnd = focus && currentIndex(visibleSteps()) > 0;
          return false;
        },
        /** A question whose answer is one press: it moves on by itself when it is the only thing asked. */
        picked(step, item){
          const id = idOf(step), value = cleanText(item.writes);
          if (long || opts.readonly === true || isEmptyValue(getPath(scope(), value))) return;
          const asked = answers(step), sole = asked.length === 1 && routesOf([item]).length > 0;
          const alone = focus && st.ask < groups.length - 1;
          if (!sole && !alone) return;
          const ask = st.ask;
          setTimeout(() => { if (!st.destroyed && st.currentId === id && st.ask === ask && !isEmptyValue(getPath(scope(), value))) goNext(); }, 240);
        },
        reveal(entry){
          if (focus) { const at = groups.findIndex((list) => list.includes(entry)); if (at >= 0 && at !== st.ask) { st.ask = at; paintGroup(); footer(visibleSteps()); bar(); } }
          deck?.reveal(entry.el);
          if (fine()) entry.el.querySelector('input,textarea,select,button')?.focus({ preventScroll: true });
        },
        destroy(){ clearTimeout(checking); deck?.destroy(); deck = null; }
      };
    })();

    el.back?.addEventListener('click', goBack);
    el.cont?.addEventListener('click', goNext);

    // -------------------------------------------------------------- preview
    function schedulePreview(){
      if (!preview || st.destroyed) return;
      clearTimeout(st.previewTimer);
      st.previewTimer = setTimeout(() => refreshPreview(), 450);
      // A host that can draw typed answers in the browser (preview.local) shows them at once, the next frame; the
      // server's resolve above follows and is what stays (GP-168).
      if (typeof preview.local === 'function' && !st.localFrame) {
        st.localFrame = requestAnimationFrame(() => {
          st.localFrame = 0;
          if (st.destroyed || el.root.classList.contains('preview-hidden') || el.root.classList.contains('preview-folded')) return;
          let quick = null;
          try { quick = preview.local(); } catch (e) { quick = null; }
          if (quick && typeof quick === 'object') renderPreview(obj(quick), { local: true });
        });
      }
    }
    async function refreshPreview(){
      if (!preview || st.destroyed) return;
      if (st.previewBusy) { st.previewStale = true; return; }
      st.previewBusy = true;
      el.preview?.classList.add('loading');
      try {
        // The host reads totals off this resolve, so it runs even while the
        // pane is hidden; only the page render is skipped.
        const resolved = obj(await preview.resolve());
        if (st.destroyed) return;
        if (el.root.classList.contains('preview-hidden') || el.root.classList.contains('preview-folded')) { st.lastResolved = resolved; return; }
        // Typed on while this resolved: it is already behind the words, so the page keeps them (drawn locally on it).
        const quick = st.previewStale && typeof preview.local === 'function' ? (() => { try { return preview.local(); } catch (e) { return null; } })() : null;
        if (quick && typeof quick === 'object') { st.lastResolved = resolved; renderPreview(obj(quick), { local: true }); return; }
        renderPreview(resolved);
        noteOfflineView(resolved);
      } catch (error) {
        if (!st.destroyed) { console.warn('FMDocWorkflow preview could not be resolved', error); renderPreviewUnavailable(); }
      } finally {
        st.previewBusy = false;
        el.preview?.classList.remove('loading');
        if (st.previewStale && !st.destroyed) { st.previewStale = false; schedulePreview(); }
      }
    }
    /**
     * A view made without a connection (docs/architecture/offline.md, "Documents"): the last calculated document
     * with the person's changes. Says so above the page; the figures that wait are marked by the renderer.
     */
    function noteOfflineView(resolved){
      el.preview?.querySelector('[data-fmdw-offline-note]')?.remove();
      const offline = obj(obj(resolved).offline);
      if (offline.pending !== true || !el.previewStage) return;
      const english = offline.made === true
        ? 'This document was made without a connection. Lines, totals and account figures appear when you reconnect.'
        : 'You are seeing this document as it was last calculated, with your changes. Figures with a dotted underline update when you reconnect.';
      const note = document.createElement('div');
      note.setAttribute('data-fmdw-offline-note', '');
      note.setAttribute('role', 'status');
      note.style.cssText = 'box-sizing:border-box;margin:8px 12px 0;padding:8px 10px;border-radius:8px;background:#fffbeb;color:#92400e;border:1px solid #fcd34d;font:500 12px/1.4 system-ui,sans-serif';
      note.textContent = globalThis.PlatformLanguage?.text?.('shared', offline.made === true ? 'offline_document_made_note' : 'offline_document_view_note', english) ?? english;
      el.previewStage.before(note);
    }
    function renderPreviewUnavailable(){
      if (!el.previewStage) return;
      dropPendingPreview();
      try { st.previewHandle?.destroy?.(); } catch (e) {}
      st.previewHandle = null;
      el.previewStage.innerHTML = `<div class="fmdw-preview-empty"><i class="fas fa-eye-slash"></i><span>${(globalThis.PlatformLanguage?.htmlText("doc-workflow","m_4478f7b14b3b0c","Preview unavailable right now.") ?? "Preview unavailable right now.")}</span></div>`;
    }
    function previewFitScale(definition){
      const dims = root.FMDocModel?.paperDimensions?.(definition) || { w_pt: 612 };
      // Stage padding is 14px a side; leave a little slack so a fitted page
      // never triggers a horizontal scrollbar.
      const available = Math.max(240, (el.previewStage?.clientWidth || 266) - 32);
      return Math.min(1, available / (dims.w_pt * (96 / 72)));
    }
    function previewScale(definition){
      return st.previewZoom > 0 ? st.previewZoom : previewFitScale(definition);
    }
    function syncZoomLabel(scale){
      const label = el.preview?.querySelector('[data-fmdw-zoom-pct]');
      if (label) label.textContent = st.previewZoom > 0 ? `${Math.round(scale * 100)}%` : 'Fit';
    }
    /**
     * Pictures already loaded in the preview, by address, so a redraw (a layout or display change, a word typed) puts
     * the same loaded picture back instead of fetching and decoding it again (GP-168).
     */
    function loadedPictures(){
      const kept = new Map();
      el.previewStage?.querySelectorAll('img').forEach((img) => { const src = img.getAttribute('src'); if (src && img.complete && img.naturalWidth && !kept.has(src)) kept.set(src, img); });
      return kept;
    }
    function reusePictures(kept, within = el.previewStage){
      if (!kept.size || !within) return;
      within.querySelectorAll('img').forEach((img) => {
        const old = kept.get(img.getAttribute('src'));
        if (!old || old === img) return;
        kept.delete(img.getAttribute('src'));
        [...old.attributes].forEach((attr) => { if (attr.name !== 'src') old.removeAttribute(attr.name); });
        [...img.attributes].forEach((attr) => { if (attr.name !== 'src') old.setAttribute(attr.name, attr.value); });
        img.replaceWith(old);
      });
    }
    function renderPreview(resolved, options = {}){
      if (!el.previewStage) return;
      // A local draw stands in until the server's resolve; zoom re-renders from the server's.
      if (!options.local) st.lastResolved = resolved; // zoom changes retransform without re-resolving
      if (typeof preview.mount === 'function') {
        try { preview.mount(el.previewStage, resolved); return; } catch (e) { /* fall through */ }
      }
      const renderer = root.FMDocRenderer;
      const definition = obj(resolved.resolved_definition || resolved.definition);
      if (!renderer?.render || (!arr(definition.pages).length && !definition.root)) { renderPreviewUnavailable(); return; }
      // A redraw is drawn out of sight and takes the page's place once it is ready (GP-168), so the page never goes
      // blank or shows a picture still loading between two draws. A draw not yet shown when the next comes is dropped.
      dropPendingPreview();
      const kept = loadedPictures();
      const shown = st.previewHandle && el.previewStage.childNodes.length ? st.previewHandle : null;
      if (!shown) { try { st.previewHandle?.destroy?.(); } catch (e) {} st.previewHandle = null; el.previewStage.innerHTML = ''; }
      const buffer = document.createElement('div');
      buffer.setAttribute('data-fmdw-preview-draw', '');
      if (shown) {
        if (getComputedStyle(el.previewStage).position === 'static') el.previewStage.style.position = 'relative';
        buffer.style.cssText = `position:absolute;left:14px;top:14px;width:${Math.max(0, el.previewStage.clientWidth - 28)}px;visibility:hidden;pointer-events:none;display:flex;flex-direction:column;align-items:center;gap:12px`;
      } else buffer.style.cssText = 'display:contents';
      el.previewStage.append(buffer);
      try {
        const scale = previewScale(definition);
        const handle = renderer.render(buffer, {
          document: definition,
          theme: resolved.theme || null,
          // Server-resolved theme_vars carry org branding the client can't
          // see — pass them as overrides so preview colors match the PDF.
          themeContext: { ...obj(resolved.theme_context || resolved.themeContext), overrides: { ...obj(obj(resolved.theme_context || resolved.themeContext).overrides), ...obj(resolved.theme_vars) } },
          mode: 'static',
          widgetData: obj(resolved.widget_data || resolved.widgetData),
          mediaUrl: (media, variant) => {
            const id = firstText(obj(media).media_id);
            const lib = obj(services.media);
            if (!id) return '';
            try { return cleanText(typeof lib.fileUrl === 'function' ? lib.fileUrl(id, variant) : (typeof lib.url === 'function' ? lib.url(id) : '')); } catch (e) { return ''; }
          },
          scale
        });
        reusePictures(kept, buffer);
        syncZoomLabel(scale);
        if (!shown) {
          st.previewHandle = handle;
          // Widgets and pictures drawn a moment later (the renderer finishes asynchronously) get theirs too.
          Promise.resolve(handle?.ready?.()).catch(() => null).then(() => { if (st.previewHandle === handle) reusePictures(kept, buffer); });
          return;
        }
        st.previewNext = { handle, buffer };
        Promise.resolve(handle?.ready?.()).catch(() => null).then(() => {
          if (st.destroyed || st.previewNext?.handle !== handle) return;
          st.previewNext = null;
          reusePictures(kept, buffer);
          const keepTop = el.previewStage.scrollTop, keepLeft = el.previewStage.scrollLeft;
          try { shown.destroy?.(); } catch (e) {}
          [...el.previewStage.childNodes].forEach((node) => { if (node !== buffer) node.remove(); });
          buffer.style.cssText = 'display:contents';
          st.previewHandle = handle;
          // Zoomed while it was drawn: the page takes the zoom shown now.
          const now = previewScale(definition);
          if (now !== scale && handle?.setScale) { try { handle.setScale(now); } catch (e) {} }
          el.previewStage.scrollTop = keepTop; el.previewStage.scrollLeft = keepLeft;
        });
      } catch (error) {
        renderPreviewUnavailable();
      }
    }
    function dropPendingPreview(){
      const next = st.previewNext;
      st.previewNext = null;
      if (!next) return;
      try { next.handle?.destroy?.(); } catch (e) {}
      next.buffer?.remove();
    }
    /** Zoom without re-resolving: retransform the live handle (renderer fast
     *  path) or re-render the cached payload. */
    function applyPreviewZoom(){
      const resolved = obj(st.lastResolved);
      const definition = obj(resolved.resolved_definition || resolved.definition);
      const scale = previewScale(definition);
      if (st.previewHandle?.setScale) {
        try { st.previewHandle.setScale(scale); syncZoomLabel(scale); return; } catch (e) { /* re-render below */ }
      }
      if (st.lastResolved) renderPreview(st.lastResolved);
    }
    el.preview?.querySelector('[data-fmdw-preview-refresh]')?.addEventListener('click', () => refreshPreview());
    el.preview?.querySelector('[data-fmdw-zoom-in]')?.addEventListener('click', () => {
      const current = st.previewZoom > 0 ? st.previewZoom : previewFitScale(obj(obj(st.lastResolved).resolved_definition));
      st.previewZoom = Math.min(2, Math.round((current + 0.15) * 100) / 100);
      applyPreviewZoom();
    });
    el.preview?.querySelector('[data-fmdw-zoom-out]')?.addEventListener('click', () => {
      const current = st.previewZoom > 0 ? st.previewZoom : previewFitScale(obj(obj(st.lastResolved).resolved_definition));
      st.previewZoom = Math.max(0.25, Math.round((current - 0.15) * 100) / 100);
      applyPreviewZoom();
    });
    el.preview?.querySelector('[data-fmdw-zoom-fit]')?.addEventListener('click', () => {
      st.previewZoom = 0;
      applyPreviewZoom();
    });

    // ------------------------------------------------- preview pane layout
    // The preview can be hidden and its width dragged; both choices persist
    // per browser. Below NARROW_PX the pane cannot fit beside the form, so it
    // hides until the window is wider.
    // A pinned preview remembers its dragged width apart, so a width chosen for the ordinary preview never replaces
    // the pinned default (an equal split).
    const PREVIEW_PREF_KEY = pinnedPreview ? 'fmdw:preview-pinned' : 'fmdw:preview';
    const NARROW_PX = 780;
    const COMPACT_RAIL_PX = 980;
    const previewPref = (() => {
      try { return obj(JSON.parse(root.localStorage?.getItem(PREVIEW_PREF_KEY) || '{}')); } catch (e) { return {}; }
    })();
    function savePreviewPref(){
      try { root.localStorage?.setItem(PREVIEW_PREF_KEY, JSON.stringify(previewPref)); } catch (e) { /* storage unavailable */ }
    }
    function previewVisible(){
      return pinnedPreview || (!!preview && previewPref.hidden !== true && !el.root.classList.contains('narrow'));
    }
    /** A collapsible preview folds to its bar while stacked, unless opened (by the person, or the review step). */
    function previewFolded(){
      if (!collapsiblePreview || !el.root.classList.contains('narrow')) return false;
      if (st.previewOpen !== null) return !st.previewOpen;
      if (st.stage && layout === 'long') return true;
      const steps = visibleSteps();
      const step = steps[currentIndex(steps)];
      return !step || !isReviewStep(step, steps);
    }
    function applyPreviewLayout(){
      if (!preview || st.destroyed) return;
      const wasVisible = !el.root.classList.contains('preview-hidden') && !el.root.classList.contains('preview-folded');
      const width = el.root.clientWidth || 0;
      el.root.classList.toggle('narrow', width > 0 && width < NARROW_PX);
      el.root.classList.toggle('compact-rail', width > 0 && width < COMPACT_RAIL_PX);
      const folded = previewFolded();
      el.root.classList.toggle('preview-folded', folded);
      const fold = el.root.querySelector('[data-fmdw-preview-fold]');
      if (fold) fold.setAttribute('aria-expanded', String(!folded));
      const visible = previewVisible() && !folded;
      el.root.classList.toggle('preview-hidden', !previewVisible());
      el.root.classList.toggle('preview-closed', !!preview && !pinnedPreview && previewPref.hidden === true && !el.root.classList.contains('narrow'));
      // A pinned preview splits the space after the step list equally until the person drags it (`preview-sized`).
      el.root.classList.toggle('preview-sized', Number(previewPref.width) > 0);
      if (Number(previewPref.width) > 0) {
        const max = Math.max(280, width - (el.root.querySelector('.fmdw-rail')?.offsetWidth || 0) - 340);
        el.root.style.setProperty('--fmdw-preview-w', `${Math.round(Math.min(Math.max(280, Number(previewPref.width)), max))}px`);
      }
      const toggle = el.previewToggle;
      if (toggle) {
        toggle.classList.toggle('active', visible);
        toggle.disabled = el.root.classList.contains('narrow');
        toggle.title = toggle.disabled ? 'Widen this window to show the live preview' : (visible ? 'Hide the live preview' : 'Show the live preview');
      }
      // Coming back into view: the document may have changed while hidden.
      if (visible && !wasVisible) { if (st.lastResolved) renderPreview(st.lastResolved); else refreshPreview(); }
      else if (visible && !(st.previewZoom > 0)) applyPreviewZoom();
      if (st.stage) stage.dock();
    }
    el.previewToggle?.addEventListener('click', () => {
      previewPref.hidden = previewPref.hidden !== true;
      savePreviewPref();
      applyPreviewLayout();
    });
    // A collapsible preview opens and closes from anywhere on its bar but the zoom buttons.
    el.root.querySelector('[data-fmdw-preview-head]')?.addEventListener('click', (event) => {
      if (!collapsiblePreview || !el.root.classList.contains('narrow')) return;
      if (event.target.closest('.fmdw-preview-zoom')) return;
      st.previewOpen = el.root.classList.contains('preview-folded');
      applyPreviewLayout();
    });
    el.root.querySelector('[data-fmdw-preview-full]')?.addEventListener('click', () => { try { services.openFullPreview(); } catch (e) { /* host preview */ } });
    el.root.querySelector('[data-fmdw-preview-hide]')?.addEventListener('click', () => {
      previewPref.hidden = true;
      savePreviewPref();
      applyPreviewLayout();
    });
    // The step head is redrawn on every step, so its reopen button is caught here.
    (stage ? el.root : el.stepHead).addEventListener('click', (event) => {
      if (!event.target.closest('[data-fmdw-preview-reopen]')) return;
      previewPref.hidden = false;
      savePreviewPref();
      applyPreviewLayout();
    });
    const resizer = el.root.querySelector('[data-fmdw-resizer]');
    resizer?.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = el.preview.offsetWidth;
      resizer.setPointerCapture?.(event.pointerId);
      el.root.classList.add('resizing');
      const move = (moveEvent) => {
        previewPref.width = startWidth + (startX - moveEvent.clientX);
        applyPreviewLayout();
      };
      const stop = () => {
        resizer.removeEventListener('pointermove', move);
        resizer.removeEventListener('pointerup', stop);
        resizer.removeEventListener('pointercancel', stop);
        el.root.classList.remove('resizing');
        savePreviewPref();
        applyPreviewLayout();
      };
      resizer.addEventListener('pointermove', move);
      resizer.addEventListener('pointerup', stop);
      resizer.addEventListener('pointercancel', stop);
    });
    resizer?.addEventListener('dblclick', () => {
      delete previewPref.width;
      el.root.style.removeProperty('--fmdw-preview-w');
      savePreviewPref();
      applyPreviewLayout();
    });
    let layoutObserver = null;
    if (typeof root.ResizeObserver === 'function') {
      layoutObserver = new root.ResizeObserver(() => applyPreviewLayout());
      layoutObserver.observe(el.root);
    }

    // ----------------------------------------------------------------- boot
    // The stage's files, and the reading of a page that was drawn freely, come when a workflow needs them; everything
    // else is drawn at once, as ever. Without them the steps still play, as pages.
    const waits = [
      ...(stage && !root.FirstMateStage ? [loadBeside('../flows/stage.js', () => !!root.FirstMateStage)] : []),
      ...(arr(workflow.steps).some((step) => cleanText(obj(obj(step).design).kind) === 'view') && !root.FMWorkflowLines ? [loadBeside('./workflow-lines.js', () => !!root.FMWorkflowLines)] : [])
    ];
    const boot = () => {
      st.waiting = false;
      if (root.FMWorkflowLines) { workflow = obj(root.FMWorkflowLines.playable(workflow)); played = null; }
      st.stage = !!stage && !!root.FirstMateStage;
      renderStep();
    };
    if (waits.length) {
      st.waiting = true;
      el.items.innerHTML = '<div class="fmdw-empty fmdw-loading"><i class="fas fa-circle-notch fa-spin"></i></div>';
      Promise.all(waits).then(() => { if (!st.destroyed) { boot(); applyPreviewLayout(); } });
    } else boot();
    applyPreviewLayout();
    if (preview) refreshPreview();
    // Announce the opened workflow in its own frame, with the document the host says it fills (`document: { id, type }`),
    // so guided experiences can play the first time a kind of document is built (trigger `workflow_opened`).
    try {
      const view = container.ownerDocument?.defaultView || root;
      const documentInfo = obj(opts.document);
      view.dispatchEvent?.(new view.CustomEvent('fm:doc-workflow:opened', { detail: { document_type: cleanText(documentInfo.type), document_id: cleanText(documentInfo.id), workflow_id: cleanText(workflow.id), audience, root: el.root } }));
    } catch (e) { /* announcing is optional */ }

    const handle = {
      destroy(){
        if (st.destroyed) return;
        st.destroyed = true;
        clearTimeout(st.previewTimer);
        if (st.localFrame) cancelAnimationFrame(st.localFrame);
        try { layoutObserver?.disconnect(); } catch (e) {}
        destroyItemHandles();
        stage?.destroy();
        dropPendingPreview();
        try { st.previewHandle?.destroy?.(); } catch (e) {}
        container.innerHTML = '';
        if (hostFooter) hostFooter.innerHTML = '';
      },
      goTo,
      next: goNext,
      back: goBack,
      /** Check the step as Next would (each item commits what is typed first): true when it may be finished. */
      validate(){
        if (st.destroyed) return false;
        st.itemHandles.forEach((entry) => { try { entry.handle?.commit?.(); } catch (e) { /* the item keeps its own value */ } });
        return validateCurrentStep();
      },
      /** Where the person is: { index, count } of the steps they see (a host keeps one back entry per step behind). */
      /** The decoded flow this stepper plays (flows phase 4), or null: the switch is off, or the plan has not loaded yet. */
      flow(){ return playedFlow()?.flow || null; },
      position(){
        const steps = visibleSteps();
        return { index: steps.length ? currentIndex(steps) : 0, count: steps.length };
      },
      refresh(nextState){
        const next = obj(nextState);
        if (next.params) st.params = obj(clone(next.params));
        if (next.outputs) st.outputs = obj(clone(next.outputs));
        if (next.completed_steps) st.completed = new Set(arr(next.completed_steps).map(cleanText).filter(Boolean));
        if (cleanText(next.current_step)) st.currentId = cleanText(next.current_step);
        renderStep();
        schedulePreview();
      },
      state(){
        return { params: clone(st.params), outputs: clone(st.outputs), current_step: st.currentId, completed_steps: [...st.completed] };
      },
      /** Force a preview re-resolve now (hosts call this after out-of-band
       *  document changes: theme switch, Data-panel saves, etc.). */
      /** Show or hide the docked live preview. Returns false when it cannot be docked (no preview, or the window is too narrow). */
      togglePreview(){
        if (!preview || pinnedPreview || st.destroyed || el.root.classList.contains('narrow')) return false;
        previewPref.hidden = previewPref.hidden !== true;
        savePreviewPref();
        applyPreviewLayout();
        return true;
      },
      previewVisible: () => previewVisible(),
      deliverablesReady: () => deliverablesReady(),
      refreshPreview(){
        if (preview && !st.destroyed) refreshPreview();
      }
    };
    return handle;
  }

  // =============================================================== styles
  const CSS = `
/* FMDocWorkflow runtime (self-injected). Visual language mirrors
   documents.css / customer_portal.css: neutral grays, --primary accents. */
.fmdw,.fmdw-vars{--fmdw-primary:var(--cp-primary,var(--fm-primary,var(--primary,#2563EB)));--fmdw-on-primary:var(--cp-on-primary,var(--fmdx-on-primary,#fff));--fmdw-primary-text:var(--cp-primary,var(--primary-readable,var(--fmdw-primary)));--fmdw-ink:var(--fm-text,#111827);--fmdw-muted:var(--fm-text-3,#667085);--fmdw-line:var(--fm-border,#e4e7ec);--fmdw-bg:var(--fm-surface-2,#f8fafc);--fmdw-card:var(--fm-surface,#fff)}
.fmdw{display:flex;align-items:stretch;width:100%;max-width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;background:var(--fmdw-bg);color:var(--fmdw-ink);font-family:inherit}
.fmdw,.fmdw *,.fmdw *::before,.fmdw *::after{box-sizing:border-box}
/* rail */
.fmdw-rail{flex:none;width:230px;min-width:0;border-right:1px solid var(--fmdw-line);background:var(--fm-surface,#fff);display:flex;flex-direction:column;overflow:auto}
.fmdw-rail-head{padding:16px 16px 10px;display:flex;flex-direction:column;gap:3px;border-bottom:1px solid var(--fmdw-line)}
.fmdw-rail-head.titleless{padding-top:12px}
.fmdw-rail-head strong{font-size:13.5px;font-weight:1000;line-height:1.3}
.fmdw-rail-head span{font-size:10.5px;font-weight:850;color:var(--fmdw-muted)}
.fmdw-steps{display:flex;flex-direction:column;width:100%;max-width:100%;min-width:0;padding:10px 8px;gap:2px}
.fmdw-step{display:flex;align-items:center;gap:10px;border:0;background:transparent;border-radius:11px;padding:9px 10px;font:inherit;font-size:12px;font-weight:900;color:var(--fm-text-2,#475467);cursor:pointer;text-align:left;min-width:0;transition:background .12s ease,color .12s ease}
.fmdw-step:hover{background:var(--fm-surface-2,#f4f6fa)}
.fmdw-step.current{background:color-mix(in srgb,var(--fmdw-primary) 9%,var(--fm-surface,#fff));color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-step.done{color:var(--fm-success,#137a45)}
.fmdw-step.locked{color:var(--fm-text-4,#98a2b3);cursor:not-allowed}
.fmdw-step-dot{flex:none;width:24px;height:24px;border-radius:99px;display:grid;place-items:center;font-size:10.5px;font-weight:1000;background:var(--fm-surface-3,#eef0f5);color:var(--fm-text-2,#5a6382)}
.fmdw-step.current .fmdw-step-dot{background:var(--fmdw-primary);color:var(--fmdw-on-primary)}
.fmdw-step.done .fmdw-step-dot{background:var(--fm-success-soft,#d7f5e3);color:var(--fm-success,#0c5f36)}
.fmdw-step.locked .fmdw-step-dot{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-4,#98a2b3);font-size:9px}
.fmdw-step-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* main — equal flex basis with the preview so the two panes split the space
   after the (thin) rail ~50/50 on wide screens. */
.fmdw-main{flex:1 1 0;width:100%;max-width:100%;min-width:0;overflow:hidden;display:flex;flex-direction:column}
.fmdw-step-head{flex:none;padding:18px 22px 4px;display:flex;align-items:flex-start;gap:12px}
.fmdw-step-heading{flex:1;min-width:0}
.fmdw-step-info{position:relative;border:0;background:none;padding:2px 4px;margin-left:2px;color:var(--fm-text-4,#98a2b3);font-size:13px;cursor:help;vertical-align:middle}
.fmdw-step-info:hover,.fmdw-step-info:focus-visible{color:var(--fmdw-primary-text,var(--fmdw-primary));outline:0}
/* GP-531: hidden, the bubble is not drawn at all: a hidden one beside a right-hand field widened its scroller (a stray
   horizontal scrollbar under the form). It fades in when shown. */
.fmdw-step-info::after{content:attr(data-fmdw-tip);display:none;position:absolute;left:-6px;top:calc(100% + 6px);z-index:30;width:min(360px,72vw);padding:10px 12px;border-radius:10px;background:var(--fm-text,#111827);color:var(--fm-surface,#fff);font-size:12px;font-weight:700;line-height:1.45;text-align:left;white-space:normal;box-shadow:0 12px 30px rgba(16,24,40,.25);pointer-events:none}
.fmdw-step-info:hover::after,.fmdw-step-info:focus::after{display:block;animation:fmdw-tip-in .12s ease both}
.fmdw-step-info[data-fm-tooltip]::after{content:none}
@keyframes fmdw-tip-in{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:none}}
.fmdw-item-tip{padding:0 3px;margin-left:3px;font-size:11px;line-height:1;text-transform:none;letter-spacing:0;vertical-align:baseline}
.fmdw-item-tip::after{width:min(260px,70vw);font-size:11.5px}
.fmdw-item-tip.end::after{left:auto;right:-6px}
.fmdw-section-cols{container-type:inline-size}
.fmdw-section-items.fmdw-cols-3{grid-template-columns:repeat(3,minmax(0,1fr))}
@container (max-width:460px){.fmdw-section-items.fmdw-cols-3{grid-template-columns:repeat(2,minmax(0,1fr))}}
@container (max-width:300px){.fmdw-section-items.fmdw-cols-2,.fmdw-section-items.fmdw-cols-3{grid-template-columns:minmax(0,1fr)}}
.fmdw-section-dense{padding:14px;gap:10px}
.fmdw-section-dense>.fmdw-section-items{gap:12px}
.fmdw-section-dense .fmdw-field{gap:5px}
.fmdw-section-dense .fmdw-field input,.fmdw-section-dense .fmdw-field select{padding:8px 10px}
.fmdw-section-dense .fmdw-field textarea{min-height:58px;padding:8px 10px}
/* A switch reads like the fields beside it: its label above, the switch where their input is. */
.fmdw-section-dense .fmdw-toggle-row{flex-direction:column;align-items:flex-start;gap:5px;border:0;border-radius:0;background:none;padding:0}
.fmdw-section-dense .fmdw-toggle-copy{order:-1}
.fmdw-section-dense .fmdw-toggle-copy strong{font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em;color:var(--fmdw-muted);white-space:nowrap}
.fmdw-section-dense .fmdw-toggle{margin:6px 0}
.fmdw-section-dense .fmdw-choice-card{padding:10px 12px;gap:4px}
.fmdw-section-dense .fmdw-card:has(>.fmdw-row-actions){display:flex;flex-direction:row;flex-wrap:wrap;align-items:center;gap:8px;padding:10px}
.fmdw-section-dense .fmdw-card>.fmdw-li-list{flex:1 1 100%}
.fmdw-section-dense .fmdw-card>.fmdw-li-list:has(>.fmdw-hint:only-child){flex:1 1 0;order:1}
.fmdw-section-dense .fmdw-card>.fmdw-li-list>.fmdw-hint{margin:0}
.fmdw-section-dense .fmdw-card>.fmdw-li-total{flex:1 1 100%}
.fmdw-step-actions{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.fmdw-step-actions:empty{display:none}
.fmdw-step-actions .fmdw-btn{min-height:34px;padding:0 12px}
.fmdw-step-head h2{margin:0;font-size:18px;font-weight:1000;line-height:1.25}
.fmdw-step-head p{margin:6px 0 0;font-size:12.5px;font-weight:800;color:var(--fmdw-muted);line-height:1.5}
.fmdw-items{flex:1;min-height:0;overflow:auto;padding:14px 22px 18px;display:flex;flex-direction:column;gap:14px}
.fmdw-section{border:1px solid var(--fmdw-line);border-radius:14px;background:var(--fm-surface,#fff);padding:16px;display:flex;flex-direction:column;gap:12px;transform-origin:top center}
.fmdw-section>h3{margin:0;font-size:14px;font-weight:1000}.fmdw-section>p{margin:-6px 0 0;color:var(--fmdw-muted);font-size:11.5px;font-weight:750}.fmdw-section-items{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:15px}.fmdw-section-items>.fmdw-item:only-child,.fmdw-section-items>.fmdw-item-wide{grid-column:1/-1}
.fmdw-enter-fade{animation:fmdw-enter-fade var(--fmdw-enter-ms,180ms) ease both}.fmdw-enter-grow{animation:fmdw-enter-grow var(--fmdw-enter-ms,220ms) ease both}.fmdw-enter-slide{animation:fmdw-enter-slide var(--fmdw-enter-ms,220ms) ease both}
@keyframes fmdw-enter-fade{from{opacity:0}to{opacity:1}}@keyframes fmdw-enter-grow{from{opacity:0;transform:scaleY(.04)}to{opacity:1;transform:scaleY(1)}}@keyframes fmdw-enter-slide{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}
.fmdw-item.invalid .fmdw-card,.fmdw-item.invalid input,.fmdw-item.invalid select,.fmdw-item.invalid textarea{border-color:var(--fm-danger,#e5484d)}
.fmdw-capability-disabled{position:relative;filter:grayscale(.8);opacity:.52;cursor:not-allowed}
.fmdw-capability-disabled::after{content:attr(data-disabled-reason);display:block;margin-top:7px;padding:6px 9px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-3,#667085);font-size:9.5px;font-weight:900;line-height:1.35}
.fmdw-capability-disabled :is(button,input,select,textarea,[role="switch"]){pointer-events:none}
.fmdw-foot{flex:none;display:flex;align-items:center;gap:10px;padding:12px 22px;border-top:1px solid var(--fmdw-line);background:var(--fm-surface,#fff)}
.fmdw-foot [data-fmdw-continue]{margin-left:auto}
.fmdw-foot-note{font-size:11px;font-weight:900;color:var(--fm-danger,#b42318)}
/* fields */
.fmdw-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.fmdw-field-label{font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em;color:var(--fmdw-muted)}
.fmdw-field-desc{font-size:11.5px;font-weight:800;color:var(--fmdw-muted);text-transform:none;letter-spacing:0;line-height:1.45}
.fmdw-req{color:var(--fm-danger,#e5484d);font-style:normal;margin-left:2px}
.fmdw-field input,.fmdw-field select,.fmdw-field textarea{width:100%;max-width:460px;border:1px solid var(--fm-border-strong,#d4d9e6);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fmdw-ink);padding:10px 12px;font:inherit;font-size:13px;font-weight:800;outline:none;min-width:0}
.fmdw-field textarea{min-height:76px;resize:vertical;line-height:1.5}
.fmdw-field input:focus,.fmdw-field select:focus,.fmdw-field textarea:focus{border-color:var(--fmdw-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--fmdw-primary) 12%,transparent)}
.fmdw-field input:disabled,.fmdw-field select:disabled,.fmdw-field textarea:disabled{background:var(--fm-surface-2,#f5f7fb);color:var(--fm-text-4,#98a2b3);cursor:not-allowed}
.fmdw-field-error{font-size:11px;font-weight:900;color:var(--fm-danger,#b42318);text-transform:none;letter-spacing:0}
.fmdw-money{position:relative;display:block;max-width:460px}
.fmdw-money::before{content:'$';position:absolute;left:12px;top:50%;transform:translateY(-50%);font-size:12.5px;font-weight:900;color:var(--fm-text-4,#98a2b3);pointer-events:none}
.fmdw-money input{padding-left:26px}
.fmdw-percent{position:relative;display:block;max-width:460px}
.fmdw-percent::after{content:'%';position:absolute;right:12px;top:50%;transform:translateY(-50%);font-size:12.5px;font-weight:900;color:var(--fm-text-4,#98a2b3);pointer-events:none}
.fmdw-percent input{padding-right:28px}
.fmdw-foot-deliver{display:inline-flex;flex-wrap:nowrap;justify-content:flex-end;gap:8px;margin-left:auto}
.fmdw-foot-deliver:not(:empty)+[data-fmdw-continue]{margin-left:0}
.fmdw-foot .fmdw-btn{white-space:nowrap}
.fmdw-foot-deliver:empty{display:none}
/* The footer keeps every action on screen at any column width: the hand-over actions (Send, Present) and then
   Previous fold to their icons (the label stays as the title and accessible name), and a very narrow column gives
   the primary button its own row. Anything still too wide wraps; nothing is clipped. */
.fmdw-foot{flex-wrap:wrap;row-gap:8px;container:fmdw-foot / inline-size}
.fmdw-foot-note{min-width:0;overflow-wrap:anywhere}
/* Icons only while a preview sits beside the questions; stacked (narrow) layouts keep their labelled, wrapping footer. */
@container fmdw-foot (max-width:640px){.fmdw.has-preview:not(.narrow):not(.preview-hidden) .fmdw-foot-deliver .fmdw-btn{width:38px;padding:0}.fmdw.has-preview:not(.narrow):not(.preview-hidden) .fmdw-foot-deliver .fmdw-btn-label{display:none}}
@container fmdw-foot (max-width:400px){.fmdw.has-preview:not(.narrow):not(.preview-hidden) .fmdw-foot [data-fmdw-back]{width:38px;padding:0}.fmdw.has-preview:not(.narrow):not(.preview-hidden) .fmdw-foot [data-fmdw-back] .fmdw-btn-label{display:none}}
@container fmdw-foot (max-width:330px){.fmdw-foot [data-fmdw-continue]{flex:1 1 100%;order:5}}
.fmdw-hint{margin:0;font-size:11.5px;font-weight:800;color:var(--fmdw-muted);line-height:1.5;text-transform:none;letter-spacing:0}
.fmdw-hint i{margin-right:5px}
.fmdw-card{border:1px solid var(--fmdw-line);border-radius:14px;background:var(--fmdw-card);padding:14px;display:flex;flex-direction:column;gap:11px}
.fmdw-empty{flex:1;min-height:120px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:var(--fmdw-muted);font-size:12.5px;font-weight:850}
.fmdw-empty i{font-size:24px;color:var(--fm-text-4,#98a2b3)}
/* buttons */
.fmdw-btn{min-height:36px;border:1px solid var(--fmdw-line);border-radius:11px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);padding:0 14px;display:inline-flex;align-items:center;justify-content:center;gap:8px;font:inherit;font-size:12px;font-weight:1000;cursor:pointer;white-space:nowrap;transition:border-color .12s ease,color .12s ease,background .12s ease}
.fmdw-btn:hover{border-color:var(--fmdw-primary);color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-btn.primary{background:var(--fmdw-primary);border-color:var(--fmdw-primary);color:var(--fmdw-on-primary)}
.fmdw-btn.primary:hover{filter:brightness(1.07);color:var(--fmdw-on-primary)}
.fmdw-btn.ghost{border-color:transparent;background:transparent;color:var(--fmdw-muted)}
.fmdw-btn.ghost:hover{color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-btn:disabled{opacity:.5;cursor:not-allowed;pointer-events:none}
.fmdw-icon-btn{width:30px;height:30px;flex:none;border:1px solid var(--fmdw-line);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fmdw-muted);display:inline-grid;place-items:center;cursor:pointer;font-size:11px}
.fmdw-icon-btn:hover{border-color:var(--fmdw-primary);color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-icon-btn.danger:hover{border-color:var(--fm-danger,#e5484d);color:var(--fm-danger,#e5484d)}
.fmdw-row-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
/* toggle */
.fmdw-toggle-row{display:flex;align-items:center;gap:12px;border:1px solid var(--fmdw-line);border-radius:14px;background:var(--fm-surface,#fff);padding:13px 14px;cursor:pointer;max-width:460px}
.fmdw-toggle{flex:none;width:40px;height:23px;border-radius:99px;background:var(--fm-border-strong,#d6dbe7);position:relative;transition:background .15s ease;cursor:pointer}
.fmdw-toggle i{position:absolute;top:2.5px;left:3px;width:18px;height:18px;border-radius:99px;background:#fff;transition:left .15s ease;box-shadow:0 1px 3px rgba(15,23,42,.25)}
.fmdw-toggle.on{background:var(--fmdw-primary)}
.fmdw-toggle.on i{left:19px}
.fmdw-toggle-copy{display:flex;flex-direction:column;gap:2px;min-width:0}
.fmdw-toggle-copy strong{font-size:12.5px;font-weight:1000}
.fmdw-toggle-copy small{font-size:11px;font-weight:800;color:var(--fmdw-muted)}
/* checkboxes */
.fmdw-check-list{display:flex;flex-direction:column;gap:7px;max-width:460px}
.fmdw-check{display:flex;align-items:center;gap:9px;border:1px solid var(--fmdw-line);border-radius:11px;background:var(--fm-surface,#fff);padding:10px 12px;font-size:12.5px;font-weight:850;cursor:pointer;text-transform:none;letter-spacing:0;color:var(--fmdw-ink)}
.fmdw-check input{width:auto;max-width:none;accent-color:var(--fmdw-primary);margin:0}
/* choice cards */
.fmdw-choice-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px}
.fmdw-choice-card{position:relative;border:1.5px solid var(--fmdw-line);border-radius:14px;background:var(--fm-surface,#fff);padding:13px;display:flex;flex-direction:column;align-items:flex-start;gap:6px;cursor:pointer;font:inherit;text-align:left;color:var(--fmdw-ink);min-width:0;transition:border-color .12s ease,box-shadow .12s ease}
.fmdw-choice-card:hover{border-color:color-mix(in srgb,var(--fmdw-primary) 45%,var(--fmdw-line))}
.fmdw-choice-card.active{border-color:var(--fmdw-primary);background:color-mix(in srgb,var(--fmdw-primary) 5%,var(--fm-surface,#fff));box-shadow:0 0 0 3px color-mix(in srgb,var(--fmdw-primary) 14%,transparent)}
.fmdw-choice-card:disabled{opacity:.6;cursor:default}
.fmdw-choice-img{width:100%;aspect-ratio:4/3;border-radius:9px;overflow:hidden;background:var(--fm-surface-3,#eef1f6)}
.fmdw-choice-img img{width:100%;height:100%;object-fit:cover;display:block}
.fmdw-choice-icon{width:32px;height:32px;border-radius:9px;background:color-mix(in srgb,var(--fmdw-primary) 10%,var(--fm-surface,#fff));color:var(--fmdw-primary-text,var(--fmdw-primary));display:grid;place-items:center;font-size:14px}
.fmdw-choice-card strong{font-size:12.5px;font-weight:1000;line-height:1.3}
.fmdw-choice-card small{font-size:10.5px;font-weight:800;color:var(--fmdw-muted);line-height:1.4}
.fmdw-choice-card .fmdw-choice-includes{font-size:11px;font-weight:900;line-height:1.55}
.fmdw-choice-price{font-size:11px;font-weight:1000;color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-choice-tick{position:absolute;top:9px;right:9px;width:20px;height:20px;border-radius:99px;background:var(--fmdw-primary);color:var(--fmdw-on-primary);display:none;place-items:center;font-size:9px}
.fmdw-choice-card.active .fmdw-choice-tick{display:grid}
/* measurements: the step is its sections (each structure, then the total), with no wrapper
   around them; each section lays its rows out by its own width, up to three columns */
.fmdw-section:has(>.fmdw-section-items>.fmdw-item-sole.fmdw-meas-step){border:0;background:transparent;padding:0;box-shadow:none}
.fmdw-meas-step{display:flex;flex-direction:column;gap:8px;min-width:0}
.fmdw-ms{container-type:inline-size;display:flex;flex-direction:column;gap:6px;min-width:0;border:1px solid var(--fmdw-line);border-radius:12px;background:var(--fm-surface,#fff);padding:8px 12px 10px}
.fmdw-ms.off{background:var(--fm-surface-2,#f8fafc)}
.fmdw-ms.manual{border-color:#e9d7fe}
.fmdw-ms.form{border-style:dashed;border-color:#d6bbfb;background:var(--fm-surface,#fcfaff);gap:8px}
.fmdw-ms-head{display:flex;align-items:center;gap:8px;min-width:0;min-height:26px;flex-wrap:wrap}
.fmdw-ms-title{font-size:12.5px;font-weight:1000}
.fmdw-ms-off{font-size:11px;font-weight:800;color:var(--fmdw-muted)}
.fmdw-ms-note{margin:0;font-size:11px;font-weight:800;color:var(--fmdw-muted);line-height:1.45}
.fmdw-meas-grid{display:grid;grid-template-columns:minmax(0,1fr);column-gap:16px}
@container (min-width:360px){.fmdw-meas-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@container (min-width:540px){.fmdw-meas-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
.fmdw-meas-field{display:flex;align-items:center;gap:6px;min-width:0;min-height:30px;border-bottom:1px solid var(--fm-border,#f0f2f7)}
.fmdw-meas-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;font-weight:800;color:var(--fm-text-2,#475467)}
.fmdw-meas-label em{font-style:normal;font-size:10px;font-weight:900;color:var(--fm-warning,#b58a00)}
.fmdw-meas-label em.manual{color:#6941c6}
.fmdw-meas-input{display:flex;align-items:center;gap:4px;flex:none}
.fmdw-meas-input input{width:58px;height:26px;border:1px solid var(--fm-border-strong,#d4d9e6);border-radius:7px;background:var(--fm-surface,#fff);color:var(--fmdw-ink);padding:0 6px;font:inherit;font-size:12.5px;font-weight:900;text-align:right;outline:none;min-width:0}
.fmdw-meas-input input:focus{border-color:var(--fmdw-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--fmdw-primary) 12%,transparent)}
.fmdw-meas-input input:disabled{background:var(--fm-surface-2,#f5f7fb);color:var(--fm-text-3,#667085);cursor:not-allowed}
.fmdw-meas-input b{font-size:12.5px;font-weight:900;font-variant-numeric:tabular-nums}
.fmdw-meas-input i{flex:none;font-style:normal;font-size:10.5px;font-weight:900;color:var(--fmdw-muted);min-width:18px;text-transform:none}
.fmdw-meas-field.needed input{border-color:var(--fm-warning-line,#e8b93c);background:var(--fm-surface,#fffdf4)}
.fmdw-meas-field.edited input{border-color:var(--fm-warning-line,#e8b93c)}
.fmdw-meas-field.manual input{border-color:#d6bbfb;background:var(--fm-surface,#faf8ff)}
.fmdw-meas-field.derived input{background:var(--fm-surface-3,#f2f4f7)}
.fmdw-meas-note{margin:0;font-size:11px;font-weight:900;color:var(--fm-warning,#b58a00)}
.fmdw-meas-source{margin:0}
.fmdw-meas-order{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px}.fmdw-meas-order .fmdw-meas-source{flex:1 1 220px}.fmdw-meas-order .fmdw-btn{flex:none}
.fmdw-meas-extra summary{cursor:pointer;font-size:11px;font-weight:900;color:var(--fmdw-muted)}
.fmdw-meas-extra .fmdw-stat-grid{margin-top:8px}
.fmdw-meas-step>.fmdw-row-actions .fmdw-btn{min-height:30px;padding:0 8px}
.fmdw-struct-toggle{position:relative;display:inline-flex;flex:none;cursor:pointer}
.fmdw-struct-toggle input{position:absolute;opacity:0;width:1px;height:1px}
.fmdw-struct-switch{width:32px;height:18px;border-radius:999px;background:var(--fm-border-strong,#d0d5dd);position:relative;transition:background .15s}
.fmdw-struct-switch::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.2);transition:transform .15s}
.fmdw-struct-toggle input:checked + .fmdw-struct-switch{background:var(--fmdw-primary)}
.fmdw-struct-toggle input:checked + .fmdw-struct-switch::after{transform:translateX(14px)}
.fmdw-struct-toggle input:focus-visible + .fmdw-struct-switch{outline:2px solid var(--fmdw-primary);outline-offset:2px}
.fmdw-struct-name{font:inherit;font-size:12.5px;font-weight:1000;color:var(--fmdw-ink);border:1px solid transparent;border-radius:6px;padding:2px 6px;margin-left:-4px;background:transparent;flex:0 1 auto;width:160px;field-sizing:content;min-width:60px;max-width:240px;outline:none}
.fmdw-struct-name:hover,.fmdw-struct-name:focus{border-color:var(--fm-border-strong,#d4d9e6);background:var(--fm-surface,#fff)}
.fmdw-struct-origin{display:inline-flex;align-items:center;gap:4px;font-size:10.5px;font-weight:900;color:var(--fm-success,#067647);background:var(--fm-success-soft,#ecfdf3);border-radius:999px;padding:2px 8px}
.fmdw-struct-origin.manual{color:#6941c6;background:#f4ebff}
.fmdw-struct-origin small{font-weight:700;font-size:10px}
.fmdw-struct-actions{display:flex;gap:2px;flex:none;margin-left:auto}
.fmdw-struct-actions .fmdw-btn{min-height:26px;padding:0 7px}
.fmdw-struct-form-name{display:flex;align-items:center;gap:8px;max-width:340px}
.fmdw-struct-form-name span{flex:none;font-size:11.5px;font-weight:800;color:var(--fm-text-2,#475467)}
.fmdw-struct-form-name input{flex:1;min-width:0;height:28px;border:1px solid var(--fm-border-strong,#d4d9e6);border-radius:7px;background:var(--fm-surface,#fff);color:var(--fmdw-ink);padding:0 8px;font:inherit;font-size:12.5px;font-weight:900;outline:none}
.fmdw-struct-form-name input:focus{border-color:var(--fmdw-primary)}
.fmdw-struct-pricing{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:12px;font-weight:800;padding-top:2px}
.fmdw-struct-pricing label{display:inline-flex;align-items:center;gap:6px;cursor:pointer}
.fmdw-struct-pricing input{width:auto;padding:0;margin:0;flex:none;accent-color:var(--fmdw-primary)}
/* line items review */
/* the lines are the content: no card around the whole list */
.fmdw-section:has(>.fmdw-section-items>.fmdw-item>.fmdw-lir-field){border:0;background:transparent;padding:0;box-shadow:none}
.fmdw-lir{container-type:inline-size;display:flex;flex-direction:column;gap:10px;min-width:0}
.fmdw-lir-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.fmdw-lir-stale{margin:0;border:1px solid var(--fm-warning-line,#f0d58a);background:var(--fm-warning-soft,#fffbea);color:var(--fm-warning,#7a5b00);border-radius:10px;padding:9px 11px;font-size:11.5px;font-weight:850;line-height:1.45}
.fmdw-lir-list,.fmdw-lir-group{display:flex;flex-direction:column;gap:6px;min-width:0}
.fmdw-lir-children{display:flex;flex-direction:column;gap:6px;margin-left:22px;min-width:0}
/* folding: the lines under an item slide away; the chevron and a count say so */
.fmdw-lir-fold-body{display:grid;grid-template-rows:1fr;transition:grid-template-rows .2s cubic-bezier(.3,.8,.3,1),opacity .16s ease}
.fmdw-lir-fold-body>.fmdw-lir-children{min-height:0;overflow:hidden}
.fmdw-lir-fold-body.folded{grid-template-rows:0fr;opacity:0}
.fmdw-lir-fold{flex:none;width:20px;height:20px;margin-left:-4px;border:0;border-radius:6px;background:transparent;color:var(--fm-text-3,#667085);font-size:9px;cursor:pointer;display:grid;place-items:center;padding:0;transition:transform .16s ease,background .12s ease}
.fmdw-lir-fold:hover{background:var(--fm-surface-3,#eef1f6);color:var(--fm-text,#111827)}
.fmdw-lir-fold.folded{transform:rotate(-90deg)}
.fmdw-lir-fold-count{font-size:10px;font-weight:900;color:var(--fm-text-3,#667085);background:var(--fm-surface-3,#eef1f6);border-radius:999px;padding:2px 8px;white-space:nowrap}
.fmdw-lir-fold-count[hidden]{display:none}
/* renaming: the name block opens into two fields */
[data-fmdw-rename]{cursor:text}
/* the pen after a name or description: shown on hover or keyboard focus, always on touch */
.fmdw-lir-pen{display:inline-grid;place-items:center;vertical-align:middle;width:20px;height:20px;margin:-3px 0 -3px 3px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--fm-text-3,#667085);font-size:10px;cursor:pointer;opacity:0;transition:opacity .12s ease,background .12s ease,color .12s ease}
.fmdw-lir-pen:hover{background:var(--fm-surface-3,#eef1f6);color:var(--fm-text,#111827)}
.fmdw-lir-pen:focus-visible{opacity:1;outline:2px solid var(--fmdw-primary);outline-offset:1px}
.fmdw-lir-row:hover .fmdw-lir-pen,.fmdw-lir-col:hover .fmdw-lir-pen,.fmdw-lir-row:focus-within .fmdw-lir-pen,.fmdw-lir-col:focus-within .fmdw-lir-pen{opacity:1}
@media (hover:none){.fmdw-lir-pen{opacity:1}}
.fmdw-lir-desc .fmdw-lir-pen{width:16px;height:16px;margin:-2px 0 -2px 2px;font-size:9px;flex:none}
.fmdw-lir-name.editing>.fmdw-lir-name-line>strong,.fmdw-lir-name.editing>.fmdw-lir-desc,.fmdw-lir-name.editing>strong{display:none}
.fmdw-lir-name.editing .fmdw-lir-name-line{transform:none}
.fmdw-lir-edit{display:grid;grid-template-rows:0fr;opacity:0;transition:grid-template-rows .2s cubic-bezier(.3,.8,.3,1),opacity .16s ease;min-width:0;width:100%}
.fmdw-lir-edit.open{grid-template-rows:1fr;opacity:1}
.fmdw-lir-edit>*{min-height:0}
.fmdw-lir-edit{row-gap:0}
.fmdw-lir-edit.open{row-gap:5px;padding:2px 0 3px}
.fmdw-lir-edit input,.fmdw-lir-edit textarea{width:100%;min-width:0;box-sizing:border-box;border:1px solid var(--fm-border-strong,#d4d9e6);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text,#111827);font:inherit;font-size:12.5px;font-weight:800;padding:6px 9px;outline:none;overflow:hidden}
.fmdw-lir-edit textarea{font-size:11px;font-weight:700;line-height:1.4;resize:vertical;min-height:0}
.fmdw-lir-edit.open textarea{min-height:42px;overflow:auto}
.fmdw-lir-edit input:focus,.fmdw-lir-edit textarea:focus{border-color:var(--fmdw-primary)}
.fmdw-lir-edit-actions{display:flex;align-items:center;justify-content:flex-end;gap:6px;overflow:hidden}
.fmdw-lir-edit-actions small{margin-right:auto;font-size:10px;font-weight:800;color:var(--fmdw-muted)}
.fmdw-lir-edit-actions .done{background:var(--fmdw-primary);border-color:var(--fmdw-primary);color:#fff}
/* a choice group side by side */
.fmdw-lir-view{margin-left:auto;display:inline-flex;border:1px solid var(--fmdw-line);border-radius:8px;overflow:hidden;background:var(--fm-surface,#fff)}
.fmdw-lir-view button{border:0;background:transparent;color:var(--fm-text-3,#667085);font:inherit;font-size:10.5px;font-weight:900;padding:4px 9px;cursor:pointer;display:inline-flex;align-items:center;gap:5px}
.fmdw-lir-view button.on{background:var(--fm-text,#111827);color:var(--fm-surface,#fff)}
.fmdw-lir-choice-head .fmdw-lir-add-option{margin-left:0}
.fmdw-lir-compare{display:grid;grid-template-columns:var(--fmdw-cmp-cols,repeat(var(--fmdw-cols,3),minmax(0,1fr)));gap:8px;margin-left:22px;transition:grid-template-columns .24s cubic-bezier(.3,.8,.3,1)}
.fmdw-lir-col{cursor:pointer;display:flex;flex-direction:column;gap:8px;min-width:0;border:1.5px solid var(--fmdw-line);border-radius:12px;background:var(--fm-surface,#fff);padding:10px 11px;transition:border-color .14s ease,box-shadow .14s ease}
.fmdw-lir-col.on{border-color:var(--fmdw-primary);box-shadow:0 0 0 1px var(--fmdw-primary)}
.fmdw-lir-col-head{display:flex;align-items:flex-start;gap:8px;cursor:pointer;min-width:0}
.fmdw-lir-compare .fmdw-lir-col .fmdw-lir-col-head input[type=radio]{flex:0 0 16px;width:16px;height:16px;min-width:0;margin:2px 0 0;padding:0;accent-color:var(--fmdw-primary)}
.fmdw-lir-col-head .fmdw-lir-name{flex:1 1 auto;min-width:0}
.fmdw-lir-col-head .fmdw-lir-name{min-height:0}
.fmdw-lir-col-head strong{font-size:13px;font-weight:1000}
.fmdw-lir-col .fmdw-lir-desc{height:auto;opacity:1;white-space:normal}
.fmdw-lir-col .fmdw-lir-name-line,.fmdw-lir-col .fmdw-lir-name:has(>.fmdw-lir-desc) .fmdw-lir-name-line{transform:none}
.fmdw-lir-col-total{font-size:17px;font-weight:1000;font-variant-numeric:tabular-nums}
.fmdw-lir-col:not(.on) .fmdw-lir-col-total{color:var(--fm-text-3,#667085)}
.fmdw-lir-col-lines{list-style:none;margin:0;padding:8px 0 0;border-top:1px solid var(--fm-border,#f0f2f7);display:flex;flex-direction:column;gap:5px}
.fmdw-lir-col-lines li{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:11px;font-weight:800;color:var(--fm-text-2,#344054)}
.fmdw-lir-col-lines li span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmdw-lir-col-lines li b{font-weight:900;font-variant-numeric:tabular-nums;white-space:nowrap}
.fmdw-lir-col-lines li.off{color:var(--fm-text-4,#98a2b3);text-decoration:line-through}
.fmdw-lir-col-empty{margin:0;font-size:11px;font-weight:800;color:var(--fmdw-muted)}
.fmdw-lir-col:not(.on):hover{border-color:var(--fm-border-strong,#cdd3e0);box-shadow:0 2px 10px rgba(16,24,40,.06)}
/* the same line in every column, marked while one of them is hovered */
.fmdw-lir-col-lines li{margin:0 -6px;padding:1px 6px;border-radius:6px;transition:background .1s ease}
.fmdw-lir-col-lines li.hover{background:var(--fm-surface-3,#eef1f6)}
.fmdw-lir-col.on .fmdw-lir-col-lines li.hover{background:color-mix(in srgb,var(--fmdw-primary) 7%,transparent)}
/* the chosen column is edited in place: name, price, take off, add */
.fmdw-lir-col-lines li.edit{display:grid;grid-template-columns:minmax(0,1fr) auto 18px;align-items:center;gap:4px;padding-right:0}
.fmdw-lir-compare input.fmdw-cmp-name,.fmdw-lir-compare .fmdw-cmp-price input{max-width:none;min-width:0;box-shadow:none;box-sizing:border-box;border:1px solid transparent;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:11px;font-weight:800;height:19px;line-height:15px;padding:1px 5px;margin:-2px 0 -2px -5px;outline:none;transition:border-color .12s ease,background .12s ease}
.fmdw-lir-compare input.fmdw-cmp-name{width:calc(100% + 5px);text-overflow:ellipsis}
.fmdw-cmp-price{display:inline-flex;align-items:center;justify-content:flex-end;font-weight:900;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:text}
.fmdw-cmp-price i{font-style:normal}
.fmdw-lir-compare .fmdw-cmp-price input{width:10ch;margin:-2px -5px -2px -3px;padding-left:2px;text-align:right;font-weight:900;font-variant-numeric:tabular-nums}
.fmdw-lir-compare li.edit:hover input.fmdw-cmp-name,.fmdw-lir-compare li.edit:hover .fmdw-cmp-price input,.fmdw-lir-compare .fmdw-cmp-add input.fmdw-cmp-name,.fmdw-lir-compare .fmdw-cmp-add .fmdw-cmp-price input{border-color:var(--fm-border-strong,#d4d9e6);background:var(--fm-surface,#fff)}
.fmdw-lir-compare input.fmdw-cmp-name:focus,.fmdw-lir-compare .fmdw-cmp-price input:focus{border-color:var(--fmdw-primary)!important;background:var(--fm-surface,#fff);box-shadow:none}
.fmdw-lir-col-lines li.off .fmdw-cmp-name,.fmdw-lir-col-lines li.off .fmdw-cmp-price{text-decoration:line-through}
.fmdw-cmp-remove{width:18px;height:17px;margin:-1px 0;padding:0;border:0;border-radius:5px;background:transparent;color:var(--fm-text-4,#98a2b3);font-size:10px;cursor:pointer;display:grid;place-items:center;opacity:0;transition:opacity .12s ease,background .12s ease}
.fmdw-cmp-remove:hover{background:var(--fm-danger-soft,#fdecea);color:var(--fm-danger,#b42318)}
.fmdw-lir-col-lines li.edit:hover .fmdw-cmp-remove,.fmdw-lir-col-lines li.edit:focus-within .fmdw-cmp-remove,.fmdw-cmp-add .fmdw-cmp-remove,.fmdw-cmp-remove:focus-visible{opacity:1}
@media (hover:none){.fmdw-cmp-remove{opacity:1}}
.fmdw-cmp-add{position:relative;margin-top:auto;padding-top:6px;border-top:1px dashed var(--fm-border,#e4e7ec)}
.fmdw-cmp-add-open{display:inline-flex;align-items:center;gap:6px;border:0;border-radius:7px;background:transparent;color:var(--fmdw-primary-text,var(--fmdw-primary));font:inherit;font-size:11px;font-weight:900;padding:4px 6px;margin-left:-6px;cursor:pointer}
.fmdw-cmp-add-open:hover{background:color-mix(in srgb,var(--fmdw-primary) 8%,transparent)}
.fmdw-cmp-add-row{display:grid;grid-template-columns:minmax(0,1fr) auto 18px;align-items:center;gap:4px;font-size:11px;font-weight:800;color:var(--fm-text-2,#344054)}
.fmdw-lir-compare .fmdw-cmp-add input.fmdw-cmp-name,.fmdw-lir-compare .fmdw-cmp-add .fmdw-cmp-price input{margin-top:0;margin-bottom:0;height:26px;padding-top:4px;padding-bottom:4px}
.fmdw-lir-compare .fmdw-cmp-add input.fmdw-cmp-name{margin-left:0;width:100%}
.fmdw-lir-compare .fmdw-cmp-add .fmdw-cmp-price input{margin-right:0;min-width:7ch}
@supports (field-sizing:content){.fmdw-lir-compare .fmdw-cmp-price input{field-sizing:content;width:auto;min-width:4ch}.fmdw-lir-compare .fmdw-cmp-add .fmdw-cmp-price input{min-width:7ch}}
.fmdw-cmp-add-hint{display:block;margin-top:4px;font-size:10px;font-weight:800;color:var(--fmdw-muted)}
.fmdw-cmp-suggest{position:absolute;left:0;right:0;top:calc(100% - 16px);z-index:5;display:flex;flex-direction:column;gap:2px;padding:4px;border:1px solid var(--fmdw-line);border-radius:10px;background:var(--fm-surface,#fff);box-shadow:0 12px 28px rgba(16,24,40,.16)}
.fmdw-cmp-suggest[hidden]{display:none}
.fmdw-cmp-suggest-row{display:flex;align-items:baseline;justify-content:space-between;gap:10px;border:0;border-radius:7px;background:transparent;font:inherit;font-size:11.5px;font-weight:800;color:var(--fm-text,#111827);text-align:left;padding:6px 8px;cursor:pointer}
.fmdw-cmp-suggest-row span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmdw-cmp-suggest-row b{flex:none;font-weight:900;font-variant-numeric:tabular-nums}
.fmdw-cmp-suggest-row b i{font-style:normal;font-weight:800;color:var(--fm-text-4,#98a2b3)}
.fmdw-cmp-suggest-row:hover,.fmdw-cmp-suggest-row.active{background:var(--fm-surface-3,#f2f4f8)}
@container (max-width:560px){.fmdw-lir-compare{grid-template-columns:1fr}}
@media (prefers-reduced-motion:reduce){.fmdw-lir-fold-body,.fmdw-lir-edit,.fmdw-lir-fold,.fmdw-lir-compare{transition:none}}
.fmdw-lir-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:2px 10px;padding:7px 9px 7px 12px;border:1px solid var(--fmdw-line);border-radius:11px;background:var(--fm-surface,#fff);min-width:0;transition:border-color .12s ease,box-shadow .12s ease}
.fmdw-lir-row:hover,.fmdw-lir-row:focus-within{border-color:var(--fm-border-strong,#cdd3e0);box-shadow:0 2px 10px rgba(16,24,40,.06)}
.fmdw-lir-row.pick{grid-template-columns:auto minmax(0,1fr) auto auto}
.fmdw-lir-group-head{background:var(--fm-surface-2,#f4f6fa);padding-top:9px;padding-bottom:9px}
.fmdw-lir-group-head .fmdw-lir-name strong{font-size:13.5px}
.fmdw-lir-group-head .fmdw-lir-amount{font-size:14px}
.fmdw-lir-row.off{background:var(--fm-surface-2,#fafbfc)}
.fmdw-lir-row.off .fmdw-lir-name strong,.fmdw-lir-row.off .fmdw-lir-amount{color:var(--fm-text-4,#98a2b3)}
.fmdw-lir-row.off .fmdw-lir-amount{text-decoration:line-through}
.fmdw-lir-pick{display:grid;place-items:center}
.fmdw-lir-pick input{width:16px;height:16px;margin:0;accent-color:var(--fmdw-primary);cursor:pointer}
.fmdw-lir-name{min-width:0;flex:1;display:flex;flex-direction:column;justify-content:center;min-height:30px}
.fmdw-lir-name-line{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}
.fmdw-lir-name strong{font-size:12.5px;font-weight:1000;line-height:1.3;overflow-wrap:anywhere}
/* Descriptions stay out of the way until the line is hovered or focused.
   The name block already has room for one description line (min-height
   above), so revealing it re-centres the text without changing the row's
   height: nothing below moves. */
.fmdw-lir-name strong{line-height:15px}
.fmdw-lir-desc{height:14px;opacity:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:10.5px;font-weight:800;color:var(--fmdw-muted);line-height:14px;transition:opacity .14s ease}
/* one line in a row: the text ellipsizes and its pen stays in view after it */
.fmdw-lir-row .fmdw-lir-desc{display:flex;align-items:center;min-width:0}
.fmdw-lir-row .fmdw-lir-desc-text{min-width:0;overflow:hidden;text-overflow:ellipsis}
.fmdw-lir-name:has(>.fmdw-lir-desc) .fmdw-lir-name-line{transform:translateY(7px);transition:transform .14s ease}
.fmdw-lir-row:hover .fmdw-lir-desc,.fmdw-lir-row:focus-within .fmdw-lir-desc{opacity:1}
.fmdw-lir-row:hover .fmdw-lir-name-line,.fmdw-lir-row:focus-within .fmdw-lir-name-line{transform:none}
.fmdw-lir-mod{--fmdw-mod:#e8a317;flex:none;width:16px;height:16px;border-radius:50%;display:inline-grid;place-items:center;font-size:8.5px;font-weight:1000;font-style:normal;line-height:1;background:color-mix(in srgb,var(--fmdw-mod) 16%,var(--fm-surface,#fff));color:color-mix(in srgb,var(--fmdw-mod) 72%,#000);border:1px solid color-mix(in srgb,var(--fmdw-mod) 45%,var(--fm-surface,#fff));cursor:help}
.fmdw-lir-mod.off{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-4,#98a2b3);border-color:var(--fm-border,#e4e7ec);text-decoration:line-through}
.fmdw-lir-mod.none{background:transparent;border:1.5px dashed #98a2b3}
.fmdw-lir-mod.big{width:30px;height:30px;font-size:13px;border-width:1.5px}
/* a line's modifier badges sit in a pill; hovering the line draws its dotted outline (a lone dotted circle when it has none) */
.fmdw-lir-mods{display:inline-flex;align-items:center;gap:3px;flex:none;padding:1px;border:1px dashed transparent;border-radius:999px;background:transparent;font:inherit;line-height:0;transition:border-color .12s ease,opacity .12s ease,background .12s ease}
button.fmdw-lir-mods{cursor:pointer}
button.fmdw-lir-mods .fmdw-lir-mod{cursor:pointer}
.fmdw-lir-row:hover button.fmdw-lir-mods:not(.empty),.fmdw-lir-row:focus-within button.fmdw-lir-mods:not(.empty){border-color:var(--fm-border-strong,#b4bccb)}
button.fmdw-lir-mods:hover,button.fmdw-lir-mods:focus-visible{background:var(--fm-surface-3,#f2f4f7);border-color:var(--fmdw-primary) !important;outline:0}
button.fmdw-lir-mods.empty{opacity:0;border:0;padding:2px}
.fmdw-lir-row:hover button.fmdw-lir-mods.empty,.fmdw-lir-row:focus-within button.fmdw-lir-mods.empty,button.fmdw-lir-mods.empty:focus-visible{opacity:1}
button.fmdw-lir-mods.empty:hover .fmdw-lir-mod.none{border-color:var(--fmdw-primary)}
@media (hover:none){button.fmdw-lir-mods.empty{opacity:.6}}
.fmdw-lir-nums{display:flex;align-items:center;gap:6px;min-width:0}
.fmdw-lir-num{display:flex;align-items:center;gap:4px;border:1px solid var(--fmdw-line);border-radius:8px;background:var(--fm-surface,#fff);padding:0 7px;height:30px}
.fmdw-lir-num:focus-within{border-color:var(--fmdw-primary)}
.fmdw-lir-num input{width:46px;border:0 !important;outline:0;background:transparent;padding:0 !important;font:inherit;font-size:12px;font-weight:900;text-align:right;box-shadow:none !important;-moz-appearance:textfield}
.fmdw-lir-num.price input{width:58px}
.fmdw-lir-num input::-webkit-outer-spin-button,.fmdw-lir-num input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
.fmdw-lir-num i{font-style:normal;font-size:10.5px;font-weight:900;color:var(--fmdw-muted)}
.fmdw-lir-x{font-size:11px;color:var(--fm-text-4,#98a2b3)}
.fmdw-lir-amount{min-width:78px;text-align:right;font-size:12.5px;font-weight:1000;font-variant-numeric:tabular-nums}
.fmdw-lir-actions{display:flex;align-items:center;gap:5px}
.fmdw-lir-choice{display:flex;flex-direction:column;gap:6px}
/* a choice group is a thin grouping line; its options indent beneath it */
.fmdw-lir-choice-head{display:flex;align-items:center;gap:8px;min-height:30px;padding:3px 9px 3px 12px;border:1px solid var(--fmdw-line);border-radius:11px;background:var(--fm-surface-2,#f4f6fa)}
.fmdw-lir-choice-head strong{font-size:12.5px;font-weight:1000}
.fmdw-lir-choice-head .fmdw-li-flag{cursor:help}
.fmdw-lir-add-option{margin-left:auto;border:0;background:transparent;color:var(--fmdw-muted);font:inherit;font-size:11px;font-weight:900;cursor:pointer;padding:4px 6px;border-radius:7px}
.fmdw-lir-add-option:hover{color:var(--fmdw-primary-text,var(--fmdw-primary));background:var(--fm-surface,#fff)}
/* colors and options of one line */
.fmdw-lir-variant-chip{display:inline-flex;align-items:center;gap:5px;max-width:100%;border:1px solid var(--fmdw-line);border-radius:999px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467);font:inherit;font-size:10.5px;font-weight:900;padding:2px 8px 2px 4px;cursor:pointer}
.fmdw-lir-variant-chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:150px}
.fmdw-lir-variant-chip>.fas{font-size:8px;transition:transform .12s ease}
.fmdw-lir-variant-chip.open>.fas{transform:rotate(180deg)}
.fmdw-lir-variant-chip:hover,.fmdw-lir-variant-chip.open{border-color:var(--fmdw-primary);color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-var-sw{flex:none;width:14px;height:14px;border-radius:50%;border:1px solid rgba(16,24,40,.18)}
.fmdw-lir-variants-wrap{grid-column:1 / -1;display:grid;grid-template-rows:0fr;opacity:0;transition:grid-template-rows .22s cubic-bezier(.3,.8,.3,1),opacity .18s ease}
.fmdw-lir-variants-wrap.open{grid-template-rows:1fr;opacity:1}
.fmdw-lir-variants-clip{min-height:0;overflow:hidden}
.fmdw-lir-variants{display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px 26px;border-top:1px solid var(--fm-border,#f0f2f7);margin-top:7px;padding:11px 6px 6px}
.fmdw-var-dim{flex:0 1 auto;min-width:0;max-width:100%;display:flex;flex-direction:column;gap:7px}
.fmdw-var-head{display:flex;align-items:center;gap:7px;white-space:nowrap}
.fmdw-var-head strong{font-size:10.5px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em;color:var(--fm-text-2,#475467)}
.fmdw-var-head small{font-size:10px;font-weight:800;color:var(--fmdw-muted);min-width:0;overflow:hidden;text-overflow:ellipsis}
.fmdw-var-all{border:0;background:transparent;color:var(--fmdw-muted);font:inherit;font-size:10px;font-weight:900;cursor:pointer;padding:0;text-decoration:underline;text-underline-offset:2px}
.fmdw-var-all:hover{color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-var-include{position:relative;display:inline-flex;align-items:center;gap:6px;cursor:pointer}
/* Kept inside its label: an absolutely placed input with no positioned parent sits far away, and focusing it scrolls the whole window to reach it. */
.fmdw-var-include input{position:absolute;left:0;top:0;width:13px;height:13px;margin:0;opacity:0;pointer-events:none}
.fmdw-var-include i{width:13px;height:13px;border-radius:4px;border:1.5px solid var(--fm-border-strong,#c0c6d2);background:var(--fm-surface,#fff);color:transparent;font-size:7px;display:grid;place-items:center;transition:background .12s ease,border-color .12s ease}
.fmdw-var-include input:checked+i{background:var(--fmdw-primary);border-color:var(--fmdw-primary);color:#fff}
.fmdw-var-include input:focus-visible+i{outline:2px solid var(--fmdw-primary);outline-offset:2px}
.fmdw-var-dim.omitted .fmdw-var-head strong{color:var(--fm-text-4,#98a2b3)}
.fmdw-var-tiles{display:flex;flex-wrap:wrap;gap:7px 6px}
.fmdw-var-dim.omitted .fmdw-var-tiles{opacity:.35;filter:grayscale(1)}
.fmdw-var-tile{position:relative;display:flex;flex-direction:column;gap:3px;width:64px;min-width:0}
.fmdw-var-face{position:relative;height:34px;border:1px solid rgba(16,24,40,.14);border-radius:9px;cursor:pointer;font:inherit;display:grid;place-items:center;padding:0;overflow:hidden;transition:transform .12s ease,box-shadow .12s ease,filter .15s ease}
.fmdw-var-face b{position:relative;z-index:1;font-size:10.5px;font-weight:1000;font-variant-numeric:tabular-nums}
.fmdw-var-face:hover:not(:disabled){transform:translateY(-1px);box-shadow:0 4px 10px rgba(16,24,40,.16)}
.fmdw-var-face:focus-visible{outline:2px solid var(--fmdw-primary);outline-offset:2px}
.fmdw-var-tile>span{font-size:9.5px;font-weight:800;line-height:1.2;text-align:center;color:var(--fm-text-2,#344054);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmdw-var-tile.default .fmdw-var-face{box-shadow:0 0 0 2px var(--fm-surface,#fff),0 0 0 4px var(--fmdw-primary)}
.fmdw-var-star{position:absolute;top:-5px;right:-4px;z-index:2;width:17px;height:17px;border:1px solid var(--fmdw-line);border-radius:50%;background:var(--fm-surface,#fff);color:var(--fm-text-4,#c0c6d2);font-size:8px;cursor:pointer;display:grid;place-items:center;padding:0;opacity:0;transition:opacity .12s ease}
.fmdw-var-tile:hover .fmdw-var-star,.fmdw-var-star:focus-visible,.fmdw-var-tile.default .fmdw-var-star{opacity:1}
.fmdw-var-star:hover{color:var(--fmdw-primary-text,var(--fmdw-primary));border-color:var(--fmdw-primary)}
.fmdw-var-tile.default .fmdw-var-star{background:var(--fmdw-primary);border-color:var(--fmdw-primary);color:#fff}
/* not offered, or ruled out by another option: hatched and washed out */
.fmdw-var-tile.off .fmdw-var-face{filter:grayscale(.85) opacity(.55)}
.fmdw-var-tile.off .fmdw-var-face::after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(135deg,transparent 0 5px,rgba(255,255,255,.75) 5px 7px)}
.fmdw-var-tile.off>span{color:var(--fm-text-4,#98a2b3);text-decoration:line-through}
.fmdw-var-tile.excluded .fmdw-var-face{cursor:not-allowed}
@media (prefers-reduced-motion:reduce){.fmdw-lir-variants-wrap{transition:none}}
/* add-an-option search */
.fmdw-opt-list{display:flex;flex-direction:column;gap:4px;max-height:260px;overflow:auto}
.fmdw-opt-row{display:flex;align-items:center;justify-content:space-between;gap:10px;border:1px solid transparent;border-radius:9px;background:transparent;font:inherit;text-align:left;padding:7px 8px;cursor:pointer;color:var(--fm-text,#111827)}
.fmdw-opt-row:hover{border-color:var(--fmdw-line);background:var(--fm-surface-2,#f6f7fb)}
.fmdw-opt-row span{min-width:0;display:flex;flex-direction:column;gap:1px}
.fmdw-opt-row strong{font-size:12px;font-weight:1000}
.fmdw-opt-row small{font-size:10.5px;font-weight:800;color:var(--fm-text-3,#667085)}
.fmdw-opt-row b{flex:none;font-size:12px;font-weight:1000;font-variant-numeric:tabular-nums}
.fmdw-opt-row b i{font-style:normal;font-weight:800;color:var(--fm-text-4,#98a2b3)}
.fmdw-lir-total{display:flex;align-items:center;justify-content:flex-end;gap:12px;padding:4px 12px;font-size:12px;font-weight:900;color:var(--fmdw-muted)}
.fmdw-lir-total b{font-size:17px;font-weight:1000;color:var(--fmdw-ink);font-variant-numeric:tabular-nums}
@container (max-width:500px){
  .fmdw-lir-children{margin-left:12px}
  .fmdw-lir-row{grid-template-columns:minmax(0,1fr) auto}
  .fmdw-lir-row.pick{grid-template-columns:auto minmax(0,1fr) auto}
  .fmdw-lir-row:not(.fmdw-lir-group-head) .fmdw-lir-nums{grid-row:2;grid-column:1 / -1;justify-content:flex-end}
  .fmdw-lir-row.pick .fmdw-lir-nums{grid-column:2 / -1}
  .fmdw-lir-row:not(.fmdw-lir-group-head) .fmdw-lir-actions{grid-row:1;grid-column:-2}
}
/* modifiers panel */
.fmdw-mod-info{margin:0 0 0 4px !important;color:var(--fm-text-4,#98a2b3);cursor:help;font-size:11px}
.fmdw-mod-row{display:flex;align-items:center;gap:10px;border-top:1px solid var(--fm-border,#f0f2f7);padding-top:9px}
.fmdw-mod-row.first{border-top:0;padding-top:0}
.fmdw-mod-row input[type=checkbox]{width:16px;height:16px;margin:0;flex:none;accent-color:var(--fmdw-primary);cursor:pointer}
.fmdw-mod-copy{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;cursor:pointer}
.fmdw-mod-badge-btn{flex:none;border:0;background:transparent;padding:0;display:grid;place-items:center;cursor:pointer;border-radius:50%}
.fmdw-mod-badge-btn .fmdw-lir-mod{cursor:pointer;width:20px;height:20px;font-size:10px}
.fmdw-mod-badge-btn .fmdw-lir-mod.big{width:30px;height:30px;font-size:13px}
.fmdw-mod-badge-btn:hover .fmdw-lir-mod,.fmdw-mod-badge-btn:focus-visible .fmdw-lir-mod{box-shadow:0 0 0 2px var(--fm-surface,#fff),0 0 0 3.5px var(--fmdw-mod)}
.fmdw-mod-pen{width:26px;height:26px;font-size:10px;opacity:0;transition:opacity .12s ease}
.fmdw-mod-row:hover .fmdw-mod-pen,.fmdw-mod-pen:focus-visible{opacity:1}
@media (hover:none){.fmdw-mod-pen{opacity:1}}
.fmdw-mod-add{align-self:flex-start;border:1px dashed var(--fm-border-strong,#cfd5e2);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467);padding:6px 10px;font:inherit;font-size:11.5px;font-weight:900;cursor:pointer}
.fmdw-mod-add i{margin-right:5px}
.fmdw-mod-add:hover{border-color:var(--fmdw-primary);color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-mod-note{margin:0;font-size:10.5px}
.fmdw-mod-edit{display:flex;flex-direction:column;gap:9px}
.fmdw-mod-edit-top{display:flex;align-items:center;gap:9px}
.fmdw-mod-look{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.fmdw-mod-look[hidden]{display:none}
.fmdw-mod-letter{display:flex;align-items:center;gap:6px;font-size:10.5px;font-weight:900;color:var(--fm-text-3,#667085)}
.fmdw-attach-pop .fmdw-mod-letter input[type=text]{width:44px;text-align:center;text-transform:uppercase;padding:6px}
.fmdw-mod-swatches{display:flex;flex-wrap:wrap;gap:5px}
.fmdw-mod-swatch{width:18px;height:18px;border-radius:50%;border:0;padding:0;background:var(--fmdw-mod);cursor:pointer}
.fmdw-mod-swatch.on{box-shadow:0 0 0 2px var(--fm-surface,#fff),0 0 0 3.5px var(--fmdw-mod)}
.fmdw-mod-ops{display:grid;grid-template-columns:repeat(3,1fr);border:1px solid var(--fmdw-line);border-radius:9px;overflow:hidden}
.fmdw-mod-ops button{border:0;border-left:1px solid var(--fmdw-line);background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467);padding:7px 4px;font:inherit;font-size:11.5px;font-weight:900;cursor:pointer}
.fmdw-mod-ops button:first-child{border-left:0}
.fmdw-mod-ops button b{font-weight:1000;margin-right:2px}
.fmdw-mod-ops button.on{background:color-mix(in srgb,var(--fmdw-primary) 10%,var(--fm-surface,#fff));color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-mod-value-row{display:flex;align-items:center;gap:10px}
.fmdw-mod-value-row .fmdw-lir-num input{width:64px}
.fmdw-mod-example{font-size:10.5px;font-weight:800;color:var(--fm-text-3,#667085)}
.fmdw-mod-pop .fmdw-btn{min-height:32px;padding:0 12px}
.fmdw-mod-pop .fmdw-btn.danger{color:var(--fm-danger,#b42318)}
.fmdw-mod-copy strong{font-size:12.5px;font-weight:1000}
.fmdw-mod-copy small{font-size:10.5px;font-weight:800;color:var(--fm-text-3,#667085);line-height:1.35}
/* settings: modifiers on the left, what the list shows on the right; stacked when narrow */
.fmdw-lir-settings-btn{width:36px;padding:0}
.fmdw-set-cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,230px);gap:16px}
.fmdw-set-col{display:flex;flex-direction:column;gap:10px;min-width:0}
.fmdw-set-show{border-left:1px solid var(--fm-border,#f0f2f7);padding-left:16px;gap:4px}
.fmdw-set-col h4{margin:0 0 2px;font-size:11px;font-weight:1000;color:var(--fm-text-2,#344054);display:flex;align-items:center}
.fmdw-set-switch{display:flex;align-items:center;gap:10px;width:100%;border:0;border-radius:9px;background:transparent;padding:7px 6px;font:inherit;text-align:left;color:inherit;cursor:pointer}
.fmdw-set-switch:hover,.fmdw-set-switch:focus-visible{background:var(--fm-surface-2,#f6f7fb);outline:0}
.fmdw-set-switch:disabled{cursor:default;opacity:.45;background:transparent}
.fmdw-set-switch .fmdw-toggle{width:32px;height:19px}
.fmdw-set-switch .fmdw-toggle i{width:14px;height:14px;top:2.5px;left:3px}
.fmdw-set-switch .fmdw-toggle.on i{left:15px}
/* each switch's note is its tooltip (GP-229), not a subtitle */
.fmdw-set-copy{display:flex;align-items:center;min-width:0}
.fmdw-set-copy strong{font-size:12px;font-weight:1000}
.fmdw-set-sub{display:flex;flex-direction:column;gap:2px;margin-left:16px;padding-left:8px;border-left:2px solid var(--fm-border,#f0f2f7)}
@media (max-width:600px){.fmdw-set-cols{grid-template-columns:minmax(0,1fr)}.fmdw-set-show{border-left:0;padding-left:0;border-top:1px solid var(--fm-border,#f0f2f7);padding-top:10px}}
/* costs: a subline under a line, its group and the total; never on the document */
.fmdw-lir-cost{grid-column:1 / -1;display:flex;justify-content:flex-end;align-items:baseline;flex-wrap:wrap;gap:4px 14px;margin-top:4px;padding-top:5px;border-top:1px dashed var(--fm-border,#eaecf0);font-size:10.5px;font-weight:800;color:var(--fmdw-muted);font-variant-numeric:tabular-nums}
.fmdw-lir-cost b{font-weight:1000;color:var(--fm-text-2,#344054)}
.fmdw-lir-cost em{font-style:normal;font-weight:1000}
.fmdw-lir-margin b,.fmdw-lir-margin em{color:var(--fm-success,#067647)}
.fmdw-lir-margin.loss b,.fmdw-lir-margin.loss em{color:var(--fm-danger,#b42318)}
.fmdw-lir-cost-none{color:var(--fm-text-4,#98a2b3);font-style:italic}
.fmdw-lir-row.off .fmdw-lir-cost{opacity:.6}
.fmdw-lir-col .fmdw-lir-cost{justify-content:flex-start;border-top:0;margin-top:0;padding-top:0}
.fmdw-lir-cost.total{border-top:0;margin-top:0;padding:0 12px 4px;font-size:11.5px}
/* payment schedule */
.fmdw-sched{container-type:inline-size}
.fmdw-sched-row{position:relative;display:grid;grid-template-columns:auto minmax(0,1.3fr) auto minmax(0,1fr) auto auto;align-items:center;gap:8px;min-width:0}
.fmdw-sched-row:has(>[data-fmdw-sched-date]){grid-template-columns:auto minmax(0,1.3fr) auto minmax(0,1fr) auto auto auto}
.fmdw-sched-grip{border:0;background:transparent;color:var(--fm-text-4,#b3bac7);width:18px;height:34px;padding:0;cursor:grab;display:grid;place-items:center;font-size:12px;border-radius:6px;touch-action:none}
.fmdw-sched-grip:hover,.fmdw-sched-grip:focus-visible{color:var(--fmdw-primary-text,var(--fmdw-primary));background:var(--fm-surface-3,#f2f4f7);outline:none}
.fmdw-sched-grip:active{cursor:grabbing}
.fmdw-sched-row.dragging{opacity:.45}
.fmdw-sched-row.drop-before::before,.fmdw-sched-row.drop-after::after{content:"";position:absolute;left:0;right:0;height:2px;border-radius:2px;background:var(--fmdw-primary)}
.fmdw-sched-row.drop-before::before{top:-5px}
.fmdw-sched-row.drop-after::after{bottom:-5px}
.fmdw-sched-presets{display:inline-flex;flex-wrap:wrap;gap:6px;margin-left:auto}
.fmdw-sched-pill{border:1px solid var(--fmdw-line);background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);border-radius:999px;height:30px;padding:0 13px;font:inherit;font-size:11.5px;font-weight:900;font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap;transition:border-color .12s ease,color .12s ease,background .12s ease}
.fmdw-sched-pill:hover,.fmdw-sched-pill:focus-visible{border-color:var(--fmdw-primary);color:var(--fmdw-primary-text,var(--fmdw-primary));background:color-mix(in srgb,var(--fmdw-primary) 7%,var(--fm-surface,#fff));outline:none}
.fmdw-sched-gap{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.fmdw-sched-gap span{flex:1 1 200px}
.fmdw-sched-gap .fmdw-btn{min-height:30px;padding:0 11px;font-size:11px}
.fmdw-sched-row input,.fmdw-sched-row select{min-width:0;height:34px;padding:0 9px;font-size:12px;border-radius:9px}
.fmdw-sched-amount{display:flex;align-items:center;gap:4px}
.fmdw-sched-amount select{width:52px}
.fmdw-sched-amount input{width:84px;text-align:right}
.fmdw-sched-cents{min-width:88px;text-align:right;font-size:12.5px;font-weight:1000;font-variant-numeric:tabular-nums}
.fmdw-sched-summary{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:11.5px;font-weight:850;color:var(--fmdw-muted)}
.fmdw-sched-summary b{color:var(--fmdw-ink);font-weight:1000;font-variant-numeric:tabular-nums}
.fmdw-sched-pay{display:flex;align-items:center;gap:8px;margin:0 0 2px;padding:6px 6px 6px 10px;border-radius:10px;font-size:11.5px;font-weight:800;line-height:1.35;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467)}
.fmdw-sched-pay span{flex:1;min-width:0}
.fmdw-sched-pay.ready{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}
.fmdw-sched-pay.setup{background:var(--fm-warning-soft,#fff8e6);color:var(--fm-warning,#7a5b00)}
.fmdw-setup-pill{flex:none;border:1px solid currentColor;background:var(--fm-surface,#fff);color:inherit;border-radius:999px;height:24px;padding:0 10px;font:inherit;font-size:11px;font-weight:900;cursor:pointer}
.fmdw-setup-pill:hover,.fmdw-setup-pill:focus-visible{background:var(--fmdw-primary);border-color:var(--fmdw-primary);color:var(--fmdw-on-primary);outline:none}
.fmdw-pay-callout{display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding:16px;border-radius:14px;border:1px solid color-mix(in srgb,var(--fmdw-primary) 30%,var(--fm-surface,#fff));background:color-mix(in srgb,var(--fmdw-primary) 6%,var(--fm-surface,#fff))}
.fmdw-pay-callout-icon{flex:none;width:44px;height:44px;border-radius:12px;display:grid;place-items:center;font-size:17px;background:var(--fmdw-primary);color:var(--fmdw-on-primary)}
.fmdw-pay-callout-copy{flex:1 1 260px;min-width:0}
.fmdw-pay-callout-copy strong{display:block;font-size:16px;font-weight:1000;color:var(--fmdw-ink)}
.fmdw-pay-callout-copy .fmdw-step-info{font-size:14px;font-weight:400}
.fmdw-pay-callout-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
@container (max-width:560px){
  .fmdw-sched-row,.fmdw-sched-row:has(>[data-fmdw-sched-date]){grid-template-columns:auto minmax(0,1fr) auto auto;padding-bottom:8px;border-bottom:1px solid var(--fm-border,#f0f2f7)}
  .fmdw-sched-label{grid-column:2 / -2}
  .fmdw-sched-due{grid-column:1 / 3}
}
/* review */
.fmdw-review-total{flex-direction:row;align-items:baseline;justify-content:space-between;gap:12px}
.fmdw-review-total span{font-size:11px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em;color:var(--fmdw-muted)}
.fmdw-review-total b{font-size:22px;font-weight:1000;font-variant-numeric:tabular-nums}
.fmdw-review-checks{gap:8px;border-color:var(--fm-warning-line,#f0d58a);background:var(--fm-warning-soft,#fffbea)}
.fmdw-review-checks p{margin:0;font-size:11.5px;font-weight:850;line-height:1.45;color:var(--fm-warning,#7a5b00)}
.fmdw-pay-note{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 14px;border-radius:14px;border:1px solid}
.fmdw-pay-note>i{flex:none;font-size:16px}
.fmdw-pay-note .fmdw-piece-copy{flex:1 1 240px}
.fmdw-pay-note small{font-size:11.5px;font-weight:750;line-height:1.45}
.fmdw-pay-note.ready{border-color:var(--fm-success-line,#abefc6);background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}
.fmdw-pay-note.off{border-color:var(--fm-warning-line,#f0d58a);background:var(--fm-warning-soft,#fffbea);color:var(--fm-warning,#7a5b00)}
.fmdw-pay-note .fmdw-btn.ghost{color:inherit;min-height:30px;padding:0 10px;font-size:11px}
.fmdw-pay-note .fmdw-btn.ghost:hover{color:var(--fmdw-primary-text,var(--fmdw-primary));background:var(--fm-surface,#fff)}
.fmdw-stat-grid{display:flex;flex-wrap:wrap;gap:7px}
.fmdw-stat{display:inline-flex;flex-direction:column;gap:1px;border:1px solid var(--fmdw-line);border-radius:9px;padding:6px 9px;background:var(--fm-surface-2,#fafbfe)}
.fmdw-stat i{font-style:normal;font-size:9px;font-weight:1000;text-transform:uppercase;letter-spacing:.04em;color:var(--fmdw-muted)}
.fmdw-stat b{font-size:11.5px;font-weight:1000}
/* photos */
.fmdw-photo-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px}
.fmdw-photo{position:relative;border:2px solid transparent;border-radius:11px;overflow:hidden;background:var(--fm-surface-3,#eef1f6);padding:0;cursor:pointer;aspect-ratio:1/1}
.fmdw-photo img{width:100%;height:100%;object-fit:cover;display:block}
.fmdw-photo.active{border-color:var(--fmdw-primary)}
.fmdw-photo.active i{position:absolute;right:6px;top:6px;color:var(--fmdw-primary-text,var(--fmdw-primary));background:var(--fm-surface,#fff);border-radius:99px;font-size:14px}
/* line items */
.fmdw-li-list{display:flex;flex-direction:column;gap:6px}
.fmdw-li-row{display:flex;align-items:center;gap:8px;border:1px solid var(--fmdw-line);border-radius:11px;background:var(--fm-surface,#fff);padding:8px 10px;min-width:0}
.fmdw-li-row.child{margin-left:22px}
.fmdw-li-name{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.fmdw-li-name strong{font-size:12.5px;font-weight:1000;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmdw-li-name small{font-size:10.5px;font-weight:800;color:var(--fmdw-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmdw-li-name input{max-width:none;padding:6px 9px;font-size:12px;border-radius:8px}
.fmdw-li-qty{width:74px !important;flex:none;padding:6px 8px !important;font-size:12px !important;border-radius:8px !important;text-align:right}
.fmdw-li-price{width:96px !important;flex:none;padding:6px 8px !important;font-size:12px !important;border-radius:8px !important;text-align:right}
.fmdw-li-unit{flex:none;font-size:10.5px;font-weight:900;color:var(--fmdw-muted);min-width:22px}
.fmdw-li-total{display:flex;align-items:center;justify-content:flex-end;gap:10px;font-size:12px;font-weight:900;color:var(--fmdw-muted)}
.fmdw-li-total b{font-size:14px;font-weight:1000;color:var(--fmdw-ink)}
/* piece select (native "What are we doing?" type cards) */
.fmdw-piece-grid{grid-template-columns:repeat(auto-fill,minmax(200px,1fr))}
.fmdw-piece-type{--fmdw-piece-color:var(--fmdw-primary);gap:8px;padding:15px 14px}
.fmdw-piece-type-icon{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;font-size:16px;background:color-mix(in srgb,var(--fmdw-piece-color) 11%,var(--fm-surface,#fff));color:var(--fmdw-piece-color)}
.fmdw-piece-type.active{border-color:var(--fmdw-primary)}
/* line-item review flags */
.fmdw-li-name-line{display:flex;align-items:center;gap:7px;min-width:0;flex-wrap:wrap}
.fmdw-li-name-line strong{font-size:12.5px;font-weight:1000;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmdw-li-flag{flex:none;display:inline-flex;align-items:center;border-radius:999px;padding:2px 8px;font-size:9px;font-weight:1000;letter-spacing:.04em;text-transform:uppercase;white-space:nowrap}
.fmdw-li-flag.optional{background:var(--fm-warning-soft,#fff3dc);color:var(--fm-warning,#b58a00)}
.fmdw-li-flag.choice{background:var(--fm-info-soft,#e8efff);color:var(--fm-info,#1d4ed8)}
.fmdw-li-flag.included{background:var(--fm-surface-3,#eef0f5);color:var(--fm-text-2,#5a6382)}
/* line-item media attach */
.fmdw-li-thumb{flex:none;width:26px;height:20px;border-radius:6px;overflow:hidden;background:var(--fm-surface-3,#eef1f6);border:1px solid var(--fmdw-line);display:inline-grid;place-items:center}
.fmdw-li-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.fmdw-li-thumb.video{background:var(--fm-text,#111827);color:var(--fm-surface,#fff);font-size:10px}
.fmdw-icon-btn.has-media{border-color:color-mix(in srgb,var(--fmdw-primary) 55%,var(--fmdw-line));color:var(--fmdw-primary-text,var(--fmdw-primary));background:color-mix(in srgb,var(--fmdw-primary) 7%,var(--fm-surface,#fff))}
.fmdw-attach-pop{--fmdw-primary:var(--cp-primary,var(--fm-primary,var(--primary,#2563EB)));--fmdw-on-primary:var(--cp-on-primary,var(--fmdx-on-primary,#fff));--fmdw-primary-text:var(--cp-primary,var(--primary-readable,var(--fmdw-primary)));--fmdw-line:var(--fm-border,#e4e7ec);--fmdw-muted:var(--fm-text-3,#667085);--fmdw-ink:var(--fm-text,#111827);
  position:fixed;z-index:2147483400;box-sizing:border-box;border:1px solid var(--fmdw-line);border-radius:14px;background:var(--fm-surface,#fff);box-shadow:0 18px 48px rgba(16,24,40,.22);padding:12px;display:flex;flex-direction:column;gap:10px;max-height:min(520px,calc(100vh - 16px));overflow:auto;font-size:12px;color:var(--fm-text,#111827)}
.fmdw-attach-pop *{box-sizing:border-box}
.fmdw-attach-error{margin:0;border:1px solid var(--fm-danger-line,#fecdca);border-radius:9px;background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318);padding:7px 9px;font-size:11.5px;font-weight:800;line-height:1.4}
.fmdw-attach-head{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em;color:var(--fm-text-3,#667085)}
.fmdw-attach-head i{margin-right:5px}
.fmdw-attach-x{border:0;background:transparent;color:var(--fm-text-4,#98a2b3);width:24px;height:24px;border-radius:7px;cursor:pointer;display:grid;place-items:center;font-size:12px}
.fmdw-attach-x i{margin:0}
.fmdw-attach-x:hover{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}
.fmdw-attach-body{display:flex;align-items:stretch;gap:10px}
.fmdw-attach-thumb{position:relative;flex:none;width:104px;min-height:78px;border:1px dashed var(--fm-border-strong,#cfd5e2);border-radius:11px;background:var(--fm-surface-2,#f6f7fb);color:var(--fm-text-4,#98a2b3);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;font:inherit;font-size:10px;font-weight:900;overflow:hidden;padding:0}
.fmdw-attach-thumb.pick{cursor:pointer}
.fmdw-attach-thumb.pick:hover{border-color:var(--fmdw-primary);color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-attach-thumb i{font-size:17px}
.fmdw-attach-thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.fmdw-attach-thumb img~i,.fmdw-attach-thumb img~span{display:none}
.fmdw-attach-fields{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px}
.fmdw-attach-link{display:flex;align-items:center;gap:6px}
.fmdw-attach-pop input[type=text],.fmdw-attach-pop select{width:100%;min-width:0;border:1px solid var(--fm-border-strong,#d4d9e6);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text,#111827);padding:8px 10px;font:inherit;font-size:12px;font-weight:800;outline:none}
.fmdw-attach-pop input[type=text]:focus,.fmdw-attach-pop select:focus{border-color:var(--fmdw-primary)}
.fmdw-attach-more summary{cursor:pointer;font-size:10.5px;font-weight:900;color:var(--fm-text-3,#667085)}
.fmdw-attach-more select{margin-top:7px}
.fmdw-attach-actions{display:flex;align-items:center;justify-content:space-between;gap:8px}
.fmdw-attach-actions [data-fmdw-attach-save]{margin-left:auto;min-width:92px}
.fmdw-attach-placeholder{display:none}
.fmdw-attach-pop.library .fmdw-attach-title{flex:1}
.fmdw-attach-library{max-height:min(480px,calc(100vh - 110px));min-height:160px;overflow:auto;text-transform:none;letter-spacing:0}
/* content blocks */
.fmdw-cb-list{display:flex;flex-direction:column;gap:10px}
.fmdw-cb-card{border:1px solid var(--fmdw-line);border-radius:14px;background:var(--fm-surface,#fff);padding:12px;display:flex;flex-direction:column;gap:9px}
.fmdw-cb-head{display:flex;align-items:center;gap:8px}
.fmdw-cb-index{flex:none;width:24px;height:24px;border-radius:99px;display:grid;place-items:center;font-size:10.5px;font-weight:1000;background:color-mix(in srgb,var(--fmdw-primary) 10%,var(--fm-surface,#fff));color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-cb-title{flex:1;min-width:0;max-width:none !important}
.fmdw-cb-body{min-height:64px;max-width:none !important}
.fmdw-cb-main{display:flex;align-items:stretch;gap:10px;min-width:0}
.fmdw-cb-main .fmdw-cb-body{flex:1;min-width:0;min-height:84px}
.fmdw-cb-rich{display:flex;flex-direction:column;min-width:0;border:1px solid var(--fm-border-strong,#d4d9e6);border-radius:10px;background:var(--fm-surface,#fff);padding:6px 10px}
.fmdw-cb-rich:focus-within{border-color:var(--fmdw-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--fmdw-primary) 12%,transparent)}
.fmdw-cb-rich>.fm-ch-formatbar{display:flex;align-items:center;gap:2px;flex-wrap:wrap;margin:0 0 4px;padding:0 0 4px;border-bottom:1px solid var(--fm-border,#eaecf0)}
.fmdw-cb-rich>.fm-ch-formatbar button{border:0;background:transparent;min-width:28px;height:28px;padding:4px;border-radius:6px;color:var(--fm-text-3,#667085);cursor:pointer;font:inherit;font-size:13px}
.fmdw-cb-rich>.fm-ch-formatbar button:hover,.fmdw-cb-rich>.fm-ch-formatbar button[aria-pressed="true"]{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}
.fmdw-cb-rich .fmdw-rich-editor{min-height:72px;max-height:320px;overflow:auto;outline:none;font-size:13px;line-height:1.5;color:var(--fmdw-ink);padding:2px 0;white-space:pre-wrap;overflow-wrap:anywhere}
.fmdw-cb-rich .fmdw-rich-editor:empty::before{content:attr(data-placeholder);color:var(--fm-text-4,#98a2b3);pointer-events:none}
.fmdw-cb-rich>textarea{border:0 !important;box-shadow:none !important;padding:2px 0 !important;min-height:72px;max-width:none !important}
.fmdw-cb-gif:empty{display:none}
.fmdw-cb-thumb{position:relative;flex:none;width:118px;min-height:84px;border-radius:11px;overflow:hidden;background:var(--fm-surface-2,#f6f7fb);border:1px dashed var(--fm-border-strong,#cfd5e2);color:var(--fm-text-4,#98a2b3);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;font:inherit;font-size:10px;font-weight:900;cursor:pointer;padding:0;transition:border-color .12s ease,color .12s ease}
.fmdw-cb-thumb:not(.empty){border-style:solid;border-color:var(--fmdw-line)}
.fmdw-cb-thumb:hover:not(:disabled){border-color:var(--fmdw-primary);color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-cb-thumb:disabled{cursor:default}
.fmdw-cb-thumb i{font-size:18px}
.fmdw-cb-thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.fmdw-cb-thumb img~span{position:absolute;left:6px;bottom:6px;background:rgba(17,20,28,.72);color:#fff;border-radius:999px;padding:3px 8px;opacity:0;transition:opacity .12s ease}
.fmdw-cb-thumb:hover img~span,.fmdw-cb-thumb:focus-visible img~span{opacity:1}
.fmdw-cb-settings{display:flex;gap:10px;flex-wrap:wrap}
.fmdw-cb-settings label{flex:1 1 160px;min-width:0;display:flex;flex-direction:column;gap:3px;font-size:9.5px;font-weight:1000;text-transform:uppercase;letter-spacing:.04em;color:var(--fm-text-4,#8a94a6)}
.fmdw-cb-settings select{max-width:none !important;padding:7px 9px !important;font-size:12px !important;border-radius:9px !important}
/* piece picker / status cards */
.fmdw-piece-card,.fmdw-status-card{flex-direction:row;align-items:center;gap:13px}
.fmdw-piece-icon,.fmdw-status-icon{flex:none;width:40px;height:40px;border-radius:12px;display:grid;place-items:center;font-size:15px;background:color-mix(in srgb,var(--fmdw-primary) 10%,var(--fm-surface,#fff));color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-status-card.done .fmdw-status-icon{background:var(--fm-success-soft,#d7f5e3);color:var(--fm-success,#0c5f36)}
.fmdw-piece-copy{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.fmdw-piece-copy strong{font-size:12.5px;font-weight:1000}
.fmdw-piece-copy small{font-size:11px;font-weight:800;color:var(--fmdw-muted)}
/* piece picker — embedded scope builder */
.fmdw-piece-embed{padding:0;overflow:hidden;gap:0}
.fmdw-piece-embed-head{display:flex;align-items:center;gap:13px;padding:12px 14px;border-bottom:1px solid var(--fmdw-line);background:var(--fm-surface-2,#fafbfe)}
.fmdw-piece-embed-host{min-height:340px;display:flex;flex-direction:column;background:var(--fm-surface,#fff)}
.fmdw-piece-embed-host>*{flex:1;min-height:0}
/* review */
.fmdw-gen-doc{display:flex;align-items:center;gap:11px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface-2,#fbfcfe);padding:11px 13px;min-width:0}
.fmdw-gen-doc i{font-size:16px;color:var(--fm-text-4,#98a2b3);flex:none}
.fmdw-gen-doc.done{border-color:var(--fm-success-line,#b5e3c8);background:var(--fm-success-soft,#f2fbf6)}
.fmdw-gen-doc.done i{color:var(--fm-success,#12b76a)}
.fmdw-gen-doc-copy{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.fmdw-gen-doc-copy strong{font-size:12.5px;font-weight:950;color:var(--fm-text,#101828);text-transform:none;letter-spacing:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmdw-gen-doc-copy small{font-size:10.5px;font-weight:800;color:var(--fm-text-4,#8a92ab);text-transform:none;letter-spacing:0}
.fmdw-gen-doc-open{flex:none;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:11.5px;font-weight:900;padding:7px 12px;cursor:pointer}
.fmdw-gen-doc-open:hover{border-color:var(--fmdw-primary,#2563EB);color:var(--fmdw-primary,#2563EB)}
.fmdw-review{gap:0;padding:4px 14px}
.fmdw-review-row{display:flex;align-items:baseline;justify-content:space-between;gap:14px;padding:9px 0;border-bottom:1px solid var(--fm-border,#f0f2f7);font-size:12px;font-weight:850}
.fmdw-review-row:last-child{border-bottom:0}
.fmdw-review-row span{color:var(--fmdw-muted);text-transform:none;letter-spacing:0}
.fmdw-review-row span em{font-style:normal;font-size:10px;color:var(--fm-text-4,#98a2b3)}
.fmdw-review-row b{font-weight:1000;text-align:right;min-width:0;overflow-wrap:anywhere}
.fmdw-review-row.muted{opacity:.65}
/* In a narrow column each answer stacks under its question instead of both wrapping side by side. */
.fmdw-review{container-type:inline-size}
.fmdw-review-row span{flex:1 1 auto;min-width:0}
.fmdw-review-row b{flex:0 1 auto;max-width:60%}
@container (max-width:440px){.fmdw-review-row{flex-direction:column;align-items:stretch;gap:1px;padding:7px 0}.fmdw-review-row span{font-size:11px}.fmdw-review-row b{max-width:none;text-align:left}}
/* widgets */
.fmdw-widget-host{min-height:60px}
/* preview pane — same flex basis as the step content (~50/50 after the rail) */
.fmdw-preview{flex:0 0 var(--fmdw-preview-w,44%);min-width:0;background:var(--fm-surface-3,#eef1f5);display:flex;flex-direction:column}
.fmdw-resizer{flex:none;width:7px;margin:0 -3px;z-index:2;cursor:col-resize;position:relative;touch-action:none}
.fmdw-resizer::after{content:'';position:absolute;top:0;bottom:0;left:3px;width:1px;background:var(--fmdw-line)}
.fmdw-resizer:hover::after,.fmdw.resizing .fmdw-resizer::after{left:2px;width:3px;background:var(--fmdw-primary)}
.fmdw.resizing{user-select:none;cursor:col-resize}
.fmdw.resizing .fmdw-preview-stage{pointer-events:none}
.fmdw.preview-hidden .fmdw-preview,.fmdw.preview-hidden .fmdw-resizer{display:none}
.fmdw-preview-toggle.active{border-color:var(--fmdw-primary);color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-preview-reopen{display:none}
.fmdw-step-head .fmdw-preview-reopen{flex:none;min-height:34px;padding:0 12px}
.fmdw.preview-closed .fmdw-preview-reopen{display:inline-flex}
/* pinned preview: half the width beside the steps; stacked below them when narrow, never hidden */
.fmdw.preview-pinned .fmdw-preview{flex:1 1 0}
.fmdw.preview-pinned.preview-sized .fmdw-preview{flex:0 0 var(--fmdw-preview-w,50%)}
.fmdw.preview-pinned.narrow .fmdw-resizer{display:none}
.fmdw.preview-pinned.narrow{display:grid;grid-template-columns:auto minmax(0,1fr);grid-template-rows:minmax(0,1fr) minmax(0,1fr)}
.fmdw.preview-pinned.narrow .fmdw-preview{grid-column:1/-1;border-left:0;border-top:1px solid var(--fmdw-line)}
/* compact rail: numbered dots only, titles on hover */
.fmdw.compact-rail .fmdw-rail{width:58px}
.fmdw.compact-rail .fmdw-rail-head{display:none}
.fmdw.compact-rail .fmdw-step{justify-content:center;padding:9px 0}
.fmdw.compact-rail .fmdw-step-title{display:none}
.fmdw.compact-rail .fmdw-step-head{padding:14px 14px 2px}
.fmdw.compact-rail .fmdw-items{padding:12px 14px 16px}
.fmdw.compact-rail .fmdw-foot{padding:10px 14px}
.fmdw.narrow .fmdw-preview-toggle span{display:none}
.fmdw-preview-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;border-bottom:1px solid var(--fmdw-line);background:var(--fm-surface,#fff)}
/* collapsible pinned preview: stacked, it folds to its bar, which opens and closes it */
.fmdw-preview-fold{display:none}
.fmdw.preview-collapsible.narrow .fmdw-preview-fold{display:inline-grid}
.fmdw.preview-collapsible.narrow .fmdw-preview-head{cursor:pointer;-webkit-tap-highlight-color:transparent}
.fmdw.preview-collapsible.narrow .fmdw-preview-zoom{margin-left:auto}
.fmdw-preview-fold i{transition:transform .2s ease}
.fmdw.preview-folded .fmdw-preview-fold i{transform:rotate(180deg)}
.fmdw.preview-folded .fmdw-preview-zoom,.fmdw.preview-folded .fmdw-preview-stage,.fmdw.preview-folded [data-fmdw-offline-note]{display:none}
.fmdw.preview-folded .fmdw-preview-head{border-bottom:0}
.fmdw.preview-pinned.narrow.preview-folded{grid-template-rows:minmax(0,1fr) auto}
.fmdw-preview-zoom{display:flex;align-items:center;gap:5px}
.fmdw-scg-group{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.fmdw-zoom-pct{min-width:44px;height:28px;border:1px solid var(--fmdw-line);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:11px;font-weight:800;cursor:pointer;padding:0 6px}
.fmdw-zoom-pct:hover{border-color:var(--fmdw-primary);color:var(--fmdw-primary-text,var(--fmdw-primary))}
.fmdw-preview-head strong{font-size:11.5px;font-weight:1000;color:var(--fmdw-muted);text-transform:uppercase;letter-spacing:.05em}
.fmdw-preview-head strong i{margin-right:6px}
.fmdw-preview.loading .fmdw-preview-head strong i{animation:fmdw-spin .8s linear infinite}
.fmdw-preview-stage{flex:1;min-height:0;overflow:auto;padding:14px;display:flex;flex-direction:column;align-items:center;gap:12px}
.fmdw-preview-stage .fmdoc-page{box-shadow:0 10px 28px rgba(16,24,40,.14);border-radius:4px;overflow:hidden;background:var(--fm-surface,#fff)}
.fmdw-preview-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;color:var(--fm-text-4,#98a2b3);font-size:12px;font-weight:850;text-align:center;padding:22px}
.fmdw-preview-empty i{font-size:26px}
@keyframes fmdw-spin{to{transform:rotate(360deg)}}
.fmdw-btn[hidden]{display:none}
/* portal theme */
.fmdw.fmdw-portal{--fmdw-bg:#f6f8fb}
.fmdw.fmdw-portal .fmdw-rail-head strong{color:var(--fmdw-primary-text,var(--fmdw-primary))}
/* full-screen overlay chrome (used by portal + any host needing a takeover) */
.fmdw-overlay{position:fixed;inset:0;z-index:2147483540;background:var(--fm-surface-2,#f6f8fb);display:flex;flex-direction:column}
.fmdw-overlay-head{flex:none;display:flex;align-items:center;gap:12px;padding:12px 18px;background:var(--fm-surface,#fff);border-bottom:1px solid var(--fm-border,#e4e7ec)}
.fmdw-overlay-head strong{font-size:14px;font-weight:1000;color:var(--fm-text,#101828);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmdw-overlay-head .fmdw-overlay-close{margin-left:auto}
.fmdw-overlay-close{width:36px;height:36px;border:1px solid var(--fm-border,#e4e7ec);border-radius:11px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#5a6382);display:grid;place-items:center;cursor:pointer;font-size:13px}
.fmdw-overlay-close:hover{border-color:var(--fm-danger,#b42318);color:var(--fm-danger,#b42318)}
.fmdw-overlay-body{flex:1;min-height:0;display:flex}
.fmdw-overlay-body>*{flex:1;min-width:0}
/* the host's own buttons (footer:false) */
.fmdw.fmdw-host-foot .fmdw-foot{display:none}
/* responsive */
@media(max-width:760px){
  .fmdw{flex-direction:column}
  .fmdw-rail,.fmdw.compact-rail .fmdw-rail{width:100%;max-width:100%;min-width:0;max-height:none;overflow:hidden;border-right:0;border-bottom:1px solid var(--fmdw-line)}
  .fmdw.compact-rail .fmdw-step{padding:9px 10px}
  .fmdw-steps{flex-direction:row;overflow-x:auto;overflow-y:hidden;padding:8px;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch}
  .fmdw-step{flex:none}
  .fmdw-step-title{max-width:120px}
  .fmdw-section-items{grid-template-columns:1fr}
  .fmdw.preview-pinned.narrow{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr) minmax(0,1fr)}
  .fmdw.preview-pinned.narrow.preview-folded{grid-template-rows:auto minmax(0,1fr) auto}
  /* The host shows the step's title in its own bar (onStepTitle): only the step's actions stay here. */
  .fmdw.fmdw-host-title .fmdw-step-heading{display:none}
  .fmdw.fmdw-host-title .fmdw-step-head{padding:10px 14px 0;justify-content:flex-end}
  .fmdw.fmdw-host-title .fmdw-step-head:not(:has(>.fmdw-step-actions:not(:empty))){display:none}
  .fmdw.fmdw-host-title .fmdw-item-sole>.fmdw-field>.fmdw-field-label{display:none}
  /* phoneSteps 'bottom': the step numbers in one row at the bottom, under the questions and the preview. */
  .fmdw.fmdw-steps-bottom .fmdw-rail{order:9;border-bottom:0;border-top:1px solid var(--fmdw-line)}
  .fmdw.fmdw-steps-bottom .fmdw-rail-head,.fmdw.fmdw-steps-bottom .fmdw-step-title{display:none}
  .fmdw.fmdw-steps-bottom .fmdw-steps{gap:0;padding:6px 8px calc(6px + env(safe-area-inset-bottom,0px))}
  .fmdw.fmdw-steps-bottom .fmdw-step,.fmdw.fmdw-steps-bottom.compact-rail .fmdw-step{flex:1 0 44px;justify-content:center;padding:6px 0}
  .fmdw.fmdw-steps-bottom .fmdw-step-dot{width:28px;height:28px;font-size:11.5px}
  .fmdw.preview-pinned.narrow.fmdw-steps-bottom{grid-template-rows:minmax(0,1fr) minmax(0,1fr) auto}
  .fmdw.preview-pinned.narrow.fmdw-steps-bottom.preview-folded{grid-template-rows:minmax(0,1fr) auto auto}
}
/* one step (GP-104): no step list; stacked, the questions and the preview share the height */
.fmdw.single-step .fmdw-rail{display:none}
.fmdw.single-step.preview-pinned.narrow{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr) minmax(0,1fr)}
.fmdw.single-step.preview-pinned.narrow.preview-folded{grid-template-rows:minmax(0,1fr) auto}
/* lines that are only shown */
.fms:not([data-layout=focus]) .fmdw-card-same .fmdw-item>.fmdw-field>.fmdw-field-label,.fms[data-layout=focus] .fmdw-card-same>.fmdw-card-head>.fms-title{display:none}
.fmdw-say{margin:0;font-size:14px;font-weight:600;line-height:1.55;color:var(--fm-text-2,#344054);white-space:pre-wrap;overflow-wrap:anywhere}
.fmdw-h{margin:0;font-size:15.5px;font-weight:900;line-height:1.35;color:var(--fmdw-ink);overflow-wrap:anywhere}
.fmdw-h+.fmdw-say,.fmdw-img+.fmdw-say{margin-top:6px}
.fmdw-img{display:block;max-width:100%;max-height:360px;border-radius:12px;object-fit:cover}
.fmdw-h+.fmdw-img{margin-top:9px}
.fmdw-hr{height:1px;border:0;margin:2px 0;background:var(--fmdw-line)}
.fmdw-note{margin:0;display:flex;gap:9px;align-items:flex-start;padding:10px 13px;border-radius:12px;background:var(--fm-surface-2,#f8fafc);font-size:12.5px;font-weight:700;line-height:1.5;color:var(--fmdw-muted);white-space:pre-wrap;overflow-wrap:anywhere}
.fmdw-note>i{margin-top:3px;color:var(--fm-text-4,#98a2b3)}
.fmdw-section-items>.fmdw-item-shown{grid-column:1/-1}
.fmdw-section-items>[hidden]{display:none}
/* lines that say how wide they are */
.fmdw-section-items.fmdw-lines{grid-template-columns:repeat(6,minmax(0,1fr))}
.fmdw-section-items.fmdw-lines>.fmdw-item{grid-column:1/-1}
.fmdw-section-items.fmdw-lines>.fmdw-item[data-width=half]{grid-column:span 3}
.fmdw-section-items.fmdw-lines>.fmdw-item[data-width=third]{grid-column:span 2}
.fmdw-loading{min-height:160px;display:grid;place-items:center}
/* the stage: the steps as cards (flows/stage.js); the questions on them are the stepper's, set like the stage's own */
.fmdw.fmdw-stage .fmdw-step-head,.fmdw.fmdw-stage:not(.fmdw-foot-under) .fmdw-foot{display:none}
.fmdw.fmdw-stage .fmdw-main .fmdw-items,.fmdw.fmdw-stage.compact-rail .fmdw-main .fmdw-items{display:block;padding:0;overflow:hidden}
.fmdw-stage .fms{--primary:var(--fmdw-primary);--on-primary:var(--fmdw-on-primary);--fms-ground:var(--fmdw-bg);font-family:inherit}
.fmdw-stage .fms[data-layout=focus]{--fms-ground:var(--fm-surface,#fff)}
.fms-card:has(>.fms-body>.fmdw-card-wide){--fms-card:980px}
.fms[data-layout=long]:has(>.fms-view>.fms-track>.fms-card>.fms-body>.fmdw-card-wide) .fms-card{--fms-card:920px}
.fmdw-card-head{display:flex;align-items:flex-start;gap:12px;margin:0 0 14px}
.fmdw-card-head>.fms-title{flex:1;min-width:0;margin:0}
.fmdw-card-about{margin:-6px 0 16px;font-size:14.5px;font-weight:600;line-height:1.5;color:var(--fmdw-muted);white-space:pre-wrap}
.fmdw-card-items{display:flex;flex-direction:column;gap:20px;min-width:0}
.fmdw-stage .fms-card .fmdw-section{border:0;border-radius:0;background:none;padding:0;box-shadow:none;gap:12px}
.fmdw-stage .fms-card .fmdw-section>h3{font-size:16.5px;font-weight:850;line-height:1.35}
.fmdw-stage .fms-card .fmdw-section>p{margin:-5px 0 0;font-size:13.5px;font-weight:600}
.fmdw-stage .fms-card .fmdw-section-items:not(.fmdw-lines,.fmdw-cols-2,.fmdw-cols-3){grid-template-columns:minmax(0,1fr)}
.fmdw-stage .fms-card .fmdw-section-items{gap:18px 14px}
.fms-card .fms-lines .fmdw-say,.fmdw-stage .fmdw-say{font-size:16px;font-weight:500}
.fmdw-stage .fmdw-h{font-size:16.5px;font-weight:850}
.fmdw-stage .fmdw-note{font-size:13.5px;font-weight:600}
.fmdw-card-step .fmdw-item>.fmdw-field{gap:8px}
.fmdw-card-step .fmdw-item>.fmdw-field>.fmdw-field-label{font-size:14px;font-weight:800;line-height:1.35;text-transform:none;letter-spacing:0;color:var(--fm-text-2,#344054)}
.fmdw-card-step .fmdw-item>.fmdw-field>.fmdw-field-desc{margin-top:-3px;font-size:13.5px;font-weight:600}
.fmdw-card-step .fmdw-item>.fmdw-field>:is(input,select,textarea),.fmdw-card-step .fmdw-item>.fmdw-field>:is(.fmdw-money,.fmdw-percent)>input{max-width:none;min-height:46px;padding:10px 13px;border-width:1.5px;border-radius:12px;font-size:15px;font-weight:600}
.fmdw-card-step .fmdw-item>.fmdw-field>.fmdw-money>input{padding-left:28px}
.fmdw-card-step .fmdw-item>.fmdw-field>.fmdw-percent>input{padding-right:32px}
.fmdw-card-step .fmdw-item>.fmdw-field>:is(.fmdw-money,.fmdw-percent){max-width:none}
.fmdw-card-step .fmdw-item:not([data-width])>.fmdw-field>:is(.fmdw-money,.fmdw-percent,input[type=number],input[type=date]){max-width:280px}
.fmdw-card-step .fmdw-item>.fmdw-field>.fmdw-field-error{font-size:13px;font-weight:700}
.fmdw-card-step .fmdw-req{margin-left:4px}
.fmdw-ways{display:flex;flex-wrap:wrap;gap:9px}
.fmdw-item.invalid .fms-way{border-color:var(--fm-danger,#e5484d)}
.fms-way[disabled]{opacity:.55;cursor:default}
.fmdw-card-step .fmdw-choice-card{border-width:1.5px;border-radius:14px}
.fmdw-stage-foot .fmdw-btn{min-height:44px;padding:0 18px;border-width:1.5px;border-radius:12px;font-size:14.5px;font-weight:800}
.fmdw-stage-foot [data-fmdw-back]{border-color:transparent;background:transparent;padding:0 12px 0 6px}
.fmdw-stage-foot [data-fmdw-continue]{margin-left:auto}
.fmdw-stage-foot .fmdw-foot-deliver:not(:empty)+[data-fmdw-continue]{margin-left:0}
.fmdw-stage-foot .fmdw-foot-deliver:empty{display:none}
.fmdw-stage-foot .fmdw-foot-note{flex:1 1 100%;order:-1;font-size:13.5px;font-weight:750;line-height:1.4}
.fmdw-stage-foot .fmdw-foot-note:empty{display:none}
.fmdw.fmdw-stage :is(.fms-way,.fms-return,.fmdw-stage-foot .fmdw-btn):focus-visible{outline:3px solid color-mix(in srgb,var(--fmdw-primary) 34%,transparent);outline-offset:2px}
.fms[data-layout=focus] .fmdw-card-head>.fms-title{margin:0}
.fms[data-layout=focus] .fmdw-say{font-size:23px;line-height:1.42;font-weight:650;color:var(--fmdw-ink)}
.fms[data-layout=focus] .fmdw-item>.fmdw-field{gap:13px}
.fms[data-layout=focus] .fmdw-item>.fmdw-field>.fmdw-field-label{font-size:21px;font-weight:800;color:var(--fmdw-ink)}
.fms[data-layout=focus] .fmdw-item>.fmdw-field>.fmdw-field-desc{margin-top:-7px;font-size:15px}
.fms[data-layout=focus] .fmdw-item>.fmdw-field>:is(input,select,textarea),.fms[data-layout=focus] .fmdw-item .fms-way{min-height:52px;font-size:16px}
.fmdw.fmdw-host-title .fms[data-layout=focus] .fmdw-card-head:not(:has(>.fmdw-step-actions:not(:empty))){display:none}
@container fms (max-width:640px){
  .fms[data-layout=cards] .fmdw-card-head>.fms-title{padding-left:36px}
  .fmdw-stage .fmdw-section-items.fmdw-lines>.fmdw-item[data-width]{grid-column:1/-1}
  .fmdw-stage .fms-card .fmdw-section-items:is(.fmdw-cols-2,.fmdw-cols-3){grid-template-columns:minmax(0,1fr)}
  .fmdw-stage-foot [data-fmdw-continue]{flex:1 1 auto}
  .fmdw-stage-foot .fmdw-foot-deliver{flex:1 1 100%;margin:0;order:-1}
  .fms[data-layout=focus] .fmdw-say{font-size:20px}
  .fms[data-layout=focus] .fmdw-item>.fmdw-field>.fmdw-field-label{font-size:19px}
}
@media(max-width:760px){
  .fmdw-section-items.fmdw-lines{grid-template-columns:minmax(0,1fr)}
  .fmdw-section-items.fmdw-lines>.fmdw-item[data-width]{grid-column:1/-1}
  .fmdw.fmdw-stage.preview-pinned.narrow.fmdw-steps-bottom,.fmdw.fmdw-stage.preview-pinned.narrow{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1.35fr) minmax(0,1fr)}
  .fmdw.fmdw-stage.preview-pinned.narrow.fmdw-steps-bottom.preview-folded,.fmdw.fmdw-stage.preview-pinned.narrow.preview-folded{grid-template-rows:minmax(0,1fr) auto}
}`;

  function ensureStyles(){
    bindTipTaps();
    if (typeof document === 'undefined' || document.getElementById('fmdw-styles')) return;
    const style = document.createElement('style');
    style.id = 'fmdw-styles';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  // ================================================================ export
  root.FMDocWorkflow = {
    version: 1,
    mount,
    registerKind,
    kinds(){ return [...kindRegistry.keys()]; },
    /** A kind's renderer, `(el, ctx) -> { validate?, destroy? }`: the flow block adapter (libraries/flows/blocks/documents.js) draws with it. */
    renderer(kind){ return kindRegistry.get(cleanText(kind)) || null; },
    ensureStyles,
    /** Line-item media/video attach popover — shared with the documents app's
     *  scope editor. openMediaAttach({ anchor, item, services:{media},
     *  onSave(patch) }) where patch = { media:[{media_id|url,caption?}],
     *  video:{url,caption?}|null, display:"inline"|"popup" }. */
    openMediaAttach,
    // exposed for hosts/tests
    helpers: { evalExpr, whenPasses, path: workflowPath, resolveOptions, formatValue, stepVisibleFor, itemVisibleFor, normalizeScopeItem, scopeItemsTotal, normalizeContentBlock },
    /** Measurement structures: pure helpers the documents host and tests share. */
    structures: { fromDataset: structuresFromDataset, combine: combineStructures, label: structuresLabel, mergeReport: mergeReportStructures, rebase: rebaseMeasurements, pricesPerStructure, pricingMeasurements: structurePricingMeasurements, fieldsFromSchemas: structureFieldsFromSchemas, manualStructure, manualStructureError, tagScope: tagStructureScope }
  };
})();
