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
  // Audiences as stored: internal, field, customer (a decoded step keeps its list in presentation.audience).
  const stepAudiences = (step) => { const list = arr(obj(step.presentation).audience).map(cleanText).filter(Boolean); return list.length ? list : ['internal']; };
  const listedFor = (value, audience) => { const list = arr(obj(value).audience).map(cleanText).filter(Boolean); return !list.length || list.includes(audience); };
  const audiencesOf = (flow) => obj(obj(obj(flow).style).params).audiences;

  function steps(flow, { audience = 'internal', scope = {} } = {}){
    const hidden = arr(obj(obj(audiencesOf(flow))[audience]).hide_steps).map(cleanText);
    return arr(obj(flow).steps).map(obj).filter((step) => cleanText(step.id))
      .filter((step) => stepAudiences(step).includes(audience) && !hidden.includes(cleanText(step.id)))
      .filter((step) => whenPasses(step.when_expr, scope));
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
    return [{ id: `${cleanText(step.id)}_default`, title: '', items: items(flow, step, { audience, scope }), legacy: true }];
  }

  const plan = { steps, items, sections, whenPasses, evalExpr, FMDocModel: null };
  root.FirstMateDocumentPlan = plan;
  if (typeof module !== 'undefined' && module.exports) module.exports = plan;
})();
