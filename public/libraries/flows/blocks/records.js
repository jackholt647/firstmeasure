/* libraries/flows/blocks/records.js
 * Renderers for `contact` and `project` (server: v1/flows/blocks/records.ts). The run finds or makes the record when
 * the step is left; the block shows nothing, except in a preview, where it says what would happen.
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerBlock) return;
  const fixed = { valid: () => true, hint: () => '', summary: () => '', value: () => undefined, destroy(){} };
  const css = `.fmf-record{display:flex;gap:8px;align-items:center;color:#667085;font-size:12px;font-weight:700}`;
  F.registerBlock('contact', { css, mount(el, ctx){
    if (ctx.preview) el.innerHTML = `<p class="fmf-record"><i class="fas fa-address-book" aria-hidden="true"></i>${ctx.esc(ctx.L('record_contact', 'Finds or makes the contact when you continue.'))}</p>`;
    return fixed;
  } });
  F.registerBlock('project', { css, mount(el, ctx){
    if (ctx.preview) el.innerHTML = `<p class="fmf-record"><i class="fas fa-folder-plus" aria-hidden="true"></i>${ctx.esc(ctx.block.mode === 'create_project' ? ctx.L('record_project', 'Makes the project when you continue.') : ctx.L('record_lead', 'Makes the lead when you continue.'))}</p>`;
    return fixed;
  } });
})();
