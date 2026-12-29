/*
 * What a decoded document flow shows (flows phase 4, `document_stepper`): for one audience and the document's data,
 * the steps that play and, on each, its sections and the stored items in them. It reads a flow decoded by
 * `document_workflow@1` (public/v1/flows/decode/document-workflow-v1.ts) and decides exactly as the document stepper
 * (doc-workflow/firstmate-doc-workflow.js: visibleSteps, stepItems, stepSections) always has, with the same document
 * model evaluator (FMDocModel). The goldens (tests/document-workflow-decoder.test.ts) compare the two over every
 * library workflow, audience and data state.
 *
 *   FirstMateDocumentPlan.steps(flow, { audience, scope })          -> [decoded step]
 *   FirstMateDocumentPlan.sections(flow, step, { audience, scope }) -> [{ ...stored section, items: [stored item] }]
 *   FirstMateDocumentPlan.items(flow, step, { audience, scope })    -> [stored item]
 *
 * Loads in a page (window.FirstMateDocumentPlan) and in node (module.exports), with no dependency but FMDocModel.
 */
(function(){
  const root = typeof window !== 'undefined' ? window : globalThis;
  const cleanText = (value) => String(value ?? '').trim();
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const arr = (value) => Array.isArray(value) ? value : [];
  // In node the caller sets `FirstMateDocumentPlan.FMDocModel` (or a global FMDocModel).
  const model = () => root.FMDocModel || plan.FMDocModel || null;

  // The stepper's expression rules: a missing model shows everything; empty or undefined is false.
  function evalExpr(raw, scope){
    const docModel = model();
    if (raw === null || raw === undefined) return undefined;
    if (typeof raw !== 'string') return raw;
    const text = raw.trim();
    if (!text || !docModel) return undefined;
    try {
      if (typeof docModel.hasInterpolation === 'function' && docModel.hasInterpolation(text) && typeof docModel.interpolate === 'function') return docModel.interpolate(text, scope || {});
      if (typeof docModel.evaluateSafe === 'function') return docModel.evaluateSafe(text, scope || {}, undefined);
    } catch (e) { /* never crash the stepper */ }
    return undefined;
  }
  function whenPasses(when, scope){
    const text = cleanText(when);
    if (!text) return true;
    if (!model()) return true;
    const value = evalExpr(text, scope);
    if (value === undefined || value === '') return false;
    return !!value;
  }
  // Audiences as stored: internal, field, customer (a decoded step keeps the stored step in presentation.step).
  const storedStep = (step) => obj(obj(step.presentation).step);
  const storedId = (step) => cleanText(storedStep(step).id || step.id);
  const stepAudiences = (step) => { const list = arr(storedStep(step).audience).map(cleanText).filter(Boolean); return list.length ? list : ['internal']; };
  const listedFor = (value, audience) => { const list = arr(obj(value).audience).map(cleanText).filter(Boolean); return !list.length || list.includes(audience); };
  const audiencesOf = (flow) => obj(obj(obj(flow).style).params).audiences;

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

  function steps(flow, { audience = 'internal', scope = {} } = {}){
    const hidden = arr(obj(obj(audiencesOf(flow))[audience]).hide_steps).map(cleanText);
    const entries = arr(obj(flow).steps).map(obj).filter((step) => cleanText(step.id)).map((step) => {
      const passes = whenPasses(step.when_expr, scope), shown = passes && stepAudiences(step).includes(audience) && !hidden.includes(storedId(step));
      return { step, id: storedId(step), next: storedStep(step).next, passes, shown, routes: routesOf(arr(step.blocks).map(obj).flatMap((block) => block.kind === 'group' ? arr(block.blocks).map(obj).map(storedItem) : [storedItem(block)])) };
    });
    return pathOf(entries, obj(obj(obj(flow).metadata).stored).start, scope).map((entry) => entry.step);
  }
  const groups = (step) => arr(step.blocks).map(obj).filter((block) => block.kind === 'group');
  const own = (step) => arr(step.blocks).map(obj).filter((block) => block.kind !== 'group');
  const shownGroups = (step, audience, scope) => groups(step).filter((group) => listedFor(group.doc, audience)).filter((group) => whenPasses(group.when_expr, scope));
  const storedItem = (block) => obj(block.doc);
  const visibleItem = (audience, scope) => (item) => listedFor(item, audience) && whenPasses(item.when, scope);

  function items(flow, step, { audience = 'internal', scope = {} } = {}){
    const sectionItems = shownGroups(step, audience, scope).flatMap((group) => arr(group.blocks).map(obj).map(storedItem));
    const list = sectionItems.length ? sectionItems : own(step).map(storedItem);
    return list.filter(visibleItem(audience, scope));
  }
  function sections(flow, step, { audience = 'internal', scope = {} } = {}){
    const shown = shownGroups(step, audience, scope);
    if (shown.length) return shown.map((group) => ({ ...obj(group.doc), items: arr(group.blocks).map(obj).map(storedItem).filter(visibleItem(audience, scope)) }));
    return [{ id: `${storedId(step)}_default`, title: '', items: items(flow, step, { audience, scope }), legacy: true }];
  }

  // ── The stored definition, rebuilt from the decoded flow ──
  // Lossless (tests/document-workflow-decoder.test.ts): the stepper plays a decoded flow with exactly the step,
  // section and item objects it always had.
  const clone = (value) => value === undefined ? value : JSON.parse(JSON.stringify(value));
  function storedStepOf(step){
    const presentation = obj(step.presentation), lists = arr(presentation.lists);
    const out = clone(storedStep(step));
    if (lists.includes('items')) out.items = presentation.sugar ? [] : own(step).map((block) => clone(storedItem(block)));
    if (lists.includes('sections')) out.sections = groups(step).map((group) => ({ ...clone(obj(group.doc)), items: arr(group.blocks).map(obj).map((block) => clone(storedItem(block))) }));
    return out;
  }
  function stored(flow){
    return { ...clone(obj(obj(obj(flow).metadata).stored)), steps: arr(obj(flow).steps).map(obj).map(storedStepOf) };
  }
  /** The decoded step a stored step id plays as. */
  const stepFor = (flow, id) => arr(obj(flow).steps).map(obj).find((step) => storedId(step) === cleanText(id)) || null;

  // ── The decoder, as public/v1/flows/decode/document-workflow-v1.ts (document_workflow@1, decoder 1) ──
  // The same decoding in the page, so the stepper needs no request to play a decoded flow; the goldens check that
  // both give the same flow for every stored definition. A change here is a change there, and a new decoder version.
  const KIND_TO_BLOCK = { text: 'ask', currency: 'ask', number: 'ask', percent: 'ask', select: 'ask', multi_select: 'ask', boolean: 'ask', date: 'ask',
    choice_group: 'choice', generate_document: 'action', piece_picker: 'piece_select', media_picker: 'media',
    say: 'say', heading: 'say', image: 'say', divider: 'say', block: 'say', note: 'note', widget: 'widget',
    measurements: 'measurements', piece_select: 'piece_select', line_items_review: 'line_items_review', line_item_editor: 'line_item_editor',
    content_blocks: 'content_blocks', payment_schedule: 'payment_schedule', review: 'review', signature: 'signature', payment: 'payment' };
  const ASK_INPUT = { text: 'text', currency: 'money', number: 'number', percent: 'percent', select: 'select', multi_select: 'multi', boolean: 'yes_no', date: 'date' };
  const ID = /^[A-Za-z0-9_.:-]+$/;
  const safeId = (value, fallback) => { const cleaned = value.replace(/[^A-Za-z0-9_.:-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80); return cleaned && ID.test(cleaned) ? cleaned : fallback; };
  const without = (value, keys) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
  function playAudience(list){
    const out = [];
    for (const entry of list) { const mapped = entry === 'customer' ? 'customer' : entry === 'internal' || entry === 'field' ? 'staff' : null; if (mapped && !out.includes(mapped)) out.push(mapped); }
    return out.length ? out : ['staff'];
  }
  function itemBlock(item, at, used){
    const storedKind = cleanText(item.kind).toLowerCase();
    const kind = KIND_TO_BLOCK[storedKind] || storedKind;
    const writes = cleanText(item.writes);
    let blockId = safeId(cleanText(item.id) || at, at);
    for (let n = 2; used.has(blockId); n += 1) blockId = `${safeId(cleanText(item.id) || at, at).slice(0, 76)}_${n}`;
    used.add(blockId);
    const key = writes ? safeId(writes.replace(/^(params|outputs)\./, '').replace(/\[(\d+)\]/g, '.$1').split('.').join('__'), blockId) : '';
    const block = { id: blockId, kind, label: cleanText(item.label).slice(0, 300) };
    if (cleanText(item.description)) block.description = cleanText(item.description).slice(0, 1000);
    if (cleanText(item.when)) block.when_expr = cleanText(item.when).slice(0, 2000);
    if (writes) block.fills = writes;
    if (kind === 'ask') {
      Object.assign(block, { key: key || blockId, input: ASK_INPUT[storedKind] || 'text', required: item.required === true, placeholder: cleanText(item.placeholder).slice(0, 200) });
      if (typeof item.options_from === 'string' && cleanText(item.options_from)) block.options_from = cleanText(item.options_from).slice(0, 500);
    } else if (kind === 'choice') {
      Object.assign(block, { key: key || blockId, required: item.required === true, display: 'cards' });
      if (typeof item.options_from === 'string' && cleanText(item.options_from)) block.options_from = cleanText(item.options_from).slice(0, 500);
      if (!block.options_from) block.options_from = 'doc.options';
    } else if (kind === 'action') {
      Object.assign(block, { via: 'action', action: 'documents.generate', target: 'project', input: clone(obj(item.config)) });
    } else if (kind === 'say') {
      const image = cleanText(storedKind === 'image' ? item.url : item.image).slice(0, 2000), heading = cleanText(storedKind === 'heading' ? item.text : item.heading).slice(0, 300);
      Object.assign(block, { text: storedKind === 'say' ? cleanText(item.text).slice(0, 4000) : '', ...(heading ? { heading } : {}), ...(image ? { image } : {}) });
    } else if (kind === 'note') {
      block.text = cleanText(item.text).slice(0, 4000);
    } else if (kind !== 'review') {
      if (kind === 'widget') Object.assign(block, { widget: cleanText(item.widget), version: cleanText(item.version) || '1', config: clone(obj(item.config)) });
      if (key) block.key = key;
      if (item.required === true) block.required = true;
    }
    block.doc = clone(item);
    return block;
  }
  /** How a page's lines are read (doc-workflow/workflow-lines.js, loaded beside this; in node, required). */
  const pageLines = () => root.FMWorkflowLines || (typeof module !== 'undefined' && module.exports && typeof require === 'function' ? require('../doc-workflow/workflow-lines.js') : null);
  /** A page that was only drawn, its words kept nowhere else, as its lines; every other page as it is stored. */
  function readStep(step){
    const items = [...arr(step.items), ...arr(step.sections).flatMap((section) => arr(obj(section).items))];
    const lines = !items.length && !cleanText(step.kind) && step.design ? pageLines() : null;
    return lines && lines.isDrawn(step) ? lines.page(step) : step;
  }
  function decode(storedDefinition, options = {}){
    const definition = obj(storedDefinition);
    const list = arr(definition.steps).map(obj).filter((step) => cleanText(step.id)).map(readStep);
    const contract = obj(definition.contract);
    const audiences = clone(obj(definition.audiences));
    const decodedSteps = list.map((step, index) => {
      const stepId = cleanText(step.id);
      const used = new Set();
      const blocks = [];
      arr(step.sections).map(obj).forEach((section, s) => {
        const sectionId = cleanText(section.id) || `section_${s + 1}`;
        const group = { id: safeId(`section.${sectionId}`, `section_${s + 1}`), kind: 'group', title: cleanText(section.title).slice(0, 200), layout: 'stack',
          blocks: arr(section.items).map(obj).map((item, i) => itemBlock(item, `${sectionId}.${i + 1}`, used)),
          doc: clone(without(section, ['items'])) };
        used.add(String(group.id));
        if (cleanText(section.when)) group.when_expr = cleanText(section.when).slice(0, 2000);
        blocks.push(group);
      });
      const stepItemsList = arr(step.items).map(obj);
      const sugar = !stepItemsList.length && Boolean(cleanText(step.kind));
      if (stepItemsList.length) stepItemsList.forEach((item, i) => blocks.push(itemBlock(item, `item.${i + 1}`, used)));
      else if (sugar) blocks.push(itemBlock({ kind: step.kind, ...obj(step.item) }, 'item.1', used));
      const listed = arr(step.audience).map(cleanText).filter(Boolean);
      const presentation = { step: clone(without(step, ['items', 'sections'])), lists: ['items', 'sections'].filter((key) => Array.isArray(step[key])), ...(sugar ? { sugar: true } : {}) };
      return {
        id: safeId(stepId, `step_${index + 1}`),
        title: (cleanText(step.title) || stepId).slice(0, 200),
        audience: playAudience(listed.length ? listed : ['internal']),
        ...(cleanText(step.when) ? { when_expr: cleanText(step.when).slice(0, 2000) } : {}),
        presentation,
        blocks,
        next: list[index + 1] ? safeId(cleanText(obj(list[index + 1]).id), `step_${index + 2}`) : null
      };
    });
    const playsTo = decodedSteps.flatMap((step) => step.audience);
    return {
      schema_version: 2,
      name: (cleanText(definition.name) || 'Document workflow').slice(0, 120),
      description: cleanText(definition.description).slice(0, 1000),
      icon: 'fa-file-signature',
      kind: 'workflow',
      audience: playsTo.includes('staff') ? 'staff' : 'customer',
      style: { id: 'document_stepper', params: { audiences } },
      start: decodedSteps[0]?.id || 'step_1',
      steps: decodedSteps,
      outcomes: [],
      produces: clone(options.produces || { module: { id: 'document' } }),
      contract: { inputs: clone(obj(contract.params)), outputs: clone(obj(contract.outputs)) },
      entry: {},
      metadata: {
        decoded_from: { key: 'document_workflow', version: 1, decoder: 1 },
        ...(options.id ? { workflow: options.id } : {}),
        stored: clone(without(definition, ['steps']))
      }
    };
  }

  const plan = { steps, items, sections, stored, storedStepOf, stepFor, decode, whenPasses, evalExpr, FMDocModel: null };
  root.FirstMateDocumentPlan = plan;
  if (typeof module !== 'undefined' && module.exports) module.exports = plan;
})();
