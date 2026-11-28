/* libraries/flows/blocks/documents.js
 * The document block kinds (flows phase 4; v1/flows/blocks/documents.ts): measurements, media, piece_select,
 * line_items_review, line_item_editor, content_blocks, payment_schedule, review, signature, payment. Decision 18: the
 * renderers stay unchanged in doc-workflow/firstmate-doc-workflow.js until phase 5; this is the adapter that gives
 * them to the flow player under the block contract. Each block is drawn from the stored item it was decoded from
 * (`block.doc`) by that item kind's renderer, with the context the stepper gives it; `validate` becomes `valid`.
 *
 * The host gives a block what the stepper gives an item: `ctx.audience`, `ctx.readonly`, `ctx.workflow`,
 * `ctx.services`, `ctx.scope()` (params, outputs, contract), `ctx.write(value)` / `ctx.writePath(path, value)`,
 * `ctx.requestPreview()`, `ctx.next()`. The document stepper itself (styles/document-stepper.js) draws its items
 * with the same renderers directly.
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerBlock) return;
  const STORED = { media: 'media_picker' };
  const KINDS = ['measurements', 'media', 'piece_select', 'line_items_review', 'line_item_editor', 'content_blocks', 'payment_schedule', 'review', 'signature', 'payment'];
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const clean = (value) => String(value ?? '').trim();
  const here = (() => { try { return document.currentScript?.src ? new URL(document.currentScript.src) : null; } catch (e) { return null; } })();
  let loading = null;
  /** The stepper's renderers, loaded once when a page that has not loaded them draws a document block. */
  function renderers(){
    if (window.FMDocWorkflow) return Promise.resolve(window.FMDocWorkflow);
    return loading ||= new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = here ? new URL('../../doc-workflow/firstmate-doc-workflow.js', here).href : '/libraries/doc-workflow/firstmate-doc-workflow.js';
      tag.onload = () => resolve(window.FMDocWorkflow); tag.onerror = () => reject(new Error('This step could not be drawn.'));
      document.head.appendChild(tag);
    });
  }
  const getPath = (source, path) => clean(path).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean).reduce((value, key) => value == null ? undefined : value[key], source);

  function mount(el, ctx){
    const block = obj(ctx.block), item = { ...obj(block.doc) };
    if (!item.kind) item.kind = STORED[block.kind] || block.kind;
    if (!item.writes && block.fills) item.writes = block.fills;
    const holder = document.createElement('div');
    holder.className = 'fmdw-item';
    holder.dataset.block = clean(block.id);
    el.appendChild(holder);
    let handle = {}, destroyed = false;
    const scope = () => obj(typeof ctx.scope === 'function' ? ctx.scope() : ctx.scope);
    const write = (value) => { if (typeof ctx.write === 'function') ctx.write(value); else ctx.change?.(value); };
    renderers().then((stepper) => {
      if (destroyed) return;
      stepper.ensureStyles?.();
      const render = stepper.renderer?.(item.kind);
      if (!render) { holder.innerHTML = ''; return; }
      handle = obj(render(holder, {
        item, step: obj(ctx.step), audience: clean(ctx.audience) || 'internal', readonly: ctx.readonly === true, disabled: item.disabled === true,
        workflow: obj(ctx.workflow), services: obj(ctx.services), hasPreview: ctx.hasPreview === true, stepActions: null, scope,
        value: () => getPath(scope(), item.writes), write, writePath: ctx.writePath || ((path, value) => clean(path) === clean(item.writes) && write(value)),
        options: () => [], requestPreview: () => ctx.requestPreview?.(), next: () => ctx.next?.(), helpers: obj(stepper.helpers)
      }));
    }).catch((error) => { if (!destroyed) holder.textContent = error.message; });
    return {
      // The stepper's `validate` returns a reason, or nothing when the answer is fine.
      valid: () => !handle.validate?.(),
      hint: () => handle.validate?.() || '',
      value: () => getPath(scope(), item.writes),
      destroy(){ destroyed = true; try { handle.destroy?.(); } catch (e) { /* the renderer's own */ } }
    };
  }
  for (const kind of KINDS) F.registerBlock(kind, { mount });
})();
