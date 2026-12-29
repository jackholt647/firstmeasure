/* libraries/flows/blocks/actions.js
 * Renderer for `action` (server: v1/flows/blocks/actions.ts).
 *
 * - Run on leaving the step (default): what will be done when the person continues, with the words of a text or an
 *   email as they will be sent. The run does it; the block only shows it.
 * - `run: button`: a button the person presses; the run does it on the server and the step stays. Placed `footer`, the
 *   button goes in the style's footer beside Back and Next; otherwise (a row of `each`) it sits in a bar with the
 *   block's words. `rows_from` counts the ready rows of another answer for its label ("Finalize 2 work orders"); a
 *   `reason` is asked in the style's own dialog first.
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerBlock) return;
  const ACTION_ICONS = { 'communications.sendSms.v1': 'fa-comment-sms', 'communications.sendEmail.v1': 'fa-envelope', 'work.createTodo.v1': 'fa-list-check', 'scopes.activateTemplate.v1': 'fa-table-columns', 'sales.markLost.v1': 'fa-circle-xmark' };
  /** A row's answer is ready when given and, if it says, complete or partial (the server's rule, runs.ts). */
  const ready = (value) => {
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) return false;
    if (typeof value !== 'object' || Array.isArray(value)) return true;
    return Object.keys(value).length > 0 && (!('complete' in value || 'partial' in value) || value.complete === true || value.partial === true);
  };
  const counted = (text, n) => String(text || '').replace(/\{n\}/g, String(n)).replace(/\{s\}/g, n === 1 ? '' : 's');

  F.registerBlock('action', {
    css: `.fmf-action{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;padding:12px 14px;border:1px dashed #c7d7fe;border-radius:12px;background:#f5f8ff}
.fmf-action>i{grid-row:span 2;color:#3538cd;margin-top:2px}
.fmf-action strong{font-size:13px;font-weight:850}
.fmf-action .fmf-copy{grid-column:2;margin:0;padding:10px 12px;background:#fff;border:1px solid #e0eaff;border-radius:10px;white-space:pre-wrap;font-size:13px;line-height:1.5;color:#344054}
.fmf-action .fmf-explain{grid-column:2;color:#667085;font-size:12px;font-weight:650}
.fmf-action-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:-2px 0 10px;padding:8px 10px;border-radius:9px;background:#f0f9ff;color:#026aa2;font-size:11px;font-weight:650}
.fmf-action-bar i{margin-right:6px}
.fmf-action-bar button{height:28px;padding:0 14px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#344054;font:inherit;font-size:11px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:7px;white-space:nowrap}
.fmf-action-bar button:hover:not(:disabled){background:#f2f4f7}.fmf-action-bar button:disabled{opacity:.45;cursor:not-allowed}`,
    mount(el, ctx){
      const { block, esc, L } = ctx;
      if (block.run !== 'button') {
        el.innerHTML = `<div class="fmf-action" data-block="${esc(block.id)}"><i class="fas ${ACTION_ICONS[block.automation] || 'fa-bolt'}" aria-hidden="true"></i><strong>${esc(block.label || L('action', 'When you continue'))}</strong>${block.preview ? `<p class="fmf-copy">${esc(block.preview)}</p>` : block.automation === 'communications.sendSms.v1' ? `<span class="fmf-explain" data-no-words>${esc(L('se_text_none', 'No text is written yet, so none is sent.'))}</span>` : ''}${block.explainer ? `<span class="fmf-explain">${esc(block.explainer)}</span>` : ''}</div>`;
        return { valid: () => true, hint: () => '', summary: () => block.label || '', value: () => undefined, destroy(){} };
      }
      const button = block.button || {};
      /** The rows of `rows_from` that are ready now, and whether any of them pays out only part. */
      const rows = () => {
        if (!block.rows_from) return null;
        const values = Object.values(ctx.live()[block.rows_from] || {}).filter(ready);
        return { n: values.length, partial: values.some((value) => value && typeof value === 'object' && 'complete' in value && value.complete !== true) };
      };
      const label = () => {
        const count = rows();
        if (!count) return button.label || block.label || L('action', 'Do it');
        if (!count.n) return button.label || '';
        return counted(count.partial && button.label_partial ? button.label_partial : button.label_some || button.label, count.n);
      };
      const enabled = () => block.enabled !== false && !ctx.preview && (!block.rows_from || rows().n > 0);
      const press = async () => {
        if (!enabled() || ctx.busy?.()) return;
        let reason = '';
        if (button.reason) { reason = await ctx.prompt(button.reason); if (!reason) return; }
        await ctx.run(block, { reason, ...(ctx.row !== undefined ? { row: ctx.row } : {}) });
      };
      if (block.place === 'footer' || (ctx.row === undefined && !block.label)) {
        ctx.footerAction({ id: block.id, label, icon: button.icon || '', tone: button.tone || 'secondary', enabled, press });
        return { valid: () => true, hint: () => '', summary: () => '', value: () => undefined, destroy(){} };
      }
      el.innerHTML = `<div class="fmf-action-bar" data-block="${esc(block.id)}"${ctx.row !== undefined ? ` data-row="${esc(ctx.row)}"` : ''}><span>${button.note_icon ? `<i class="fas ${esc(button.note_icon)}" aria-hidden="true"></i>` : ''}${esc(block.label || '')}</span><button type="button" data-action-press ${enabled() ? '' : 'disabled'}>${button.icon ? `<i class="fas ${esc(button.icon)}" aria-hidden="true"></i>` : ''}${esc(label())}</button></div>`;
      el.querySelector('[data-action-press]').addEventListener('click', press);
      return { valid: () => true, hint: () => '', summary: () => '', value: () => undefined, destroy(){} };
    }
  });
})();
