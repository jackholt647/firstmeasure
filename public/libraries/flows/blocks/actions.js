/* libraries/flows/blocks/actions.js
 * Renderer for `action` (server: v1/flows/blocks/actions.ts): what will be done when the person continues, with the
 * words of a text or an email as they will be sent. The run does it; the block only shows it.
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerBlock) return;
  const ACTION_ICONS = { 'communications.sendSms.v1': 'fa-comment-sms', 'communications.sendEmail.v1': 'fa-envelope', 'work.createTodo.v1': 'fa-list-check', 'scopes.activateTemplate.v1': 'fa-table-columns', 'sales.markLost.v1': 'fa-circle-xmark' };
  F.registerBlock('action', {
    css: `.fmf-action{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;padding:12px 14px;border:1px dashed #c7d7fe;border-radius:12px;background:#f5f8ff}
.fmf-action>i{grid-row:span 2;color:#3538cd;margin-top:2px}
.fmf-action strong{font-size:13px;font-weight:850}
.fmf-action .fmf-copy{grid-column:2;margin:0;padding:10px 12px;background:#fff;border:1px solid #e0eaff;border-radius:10px;white-space:pre-wrap;font-size:13px;line-height:1.5;color:#344054}
.fmf-action .fmf-explain{grid-column:2;color:#667085;font-size:12px;font-weight:650}`,
    mount(el, ctx){
      const { block, esc, L } = ctx;
      el.innerHTML = `<div class="fmf-action" data-block="${esc(block.id)}"><i class="fas ${ACTION_ICONS[block.automation] || 'fa-bolt'}" aria-hidden="true"></i><strong>${esc(block.label || L('action', 'When you continue'))}</strong>${block.preview ? `<p class="fmf-copy">${esc(block.preview)}</p>` : ''}${block.explainer ? `<span class="fmf-explain">${esc(block.explainer)}</span>` : ''}</div>`;
      return { valid: () => true, hint: () => '', summary: () => block.label || '', value: () => undefined, destroy(){} };
    }
  });
})();
