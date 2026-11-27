/* libraries/flows/blocks/check.js
 * Renderer for `check` (server: v1/flows/blocks/check.ts): one check of a published checks read, read on the server as
 * the person when the step is shown. Status, why, the rows behind it and what is missing. It warns and never blocks:
 * it has no value and never stops Next.
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerBlock) return;
  const ICONS = { ok: 'fa-circle-check', warning: 'fa-triangle-exclamation', unavailable: 'fa-circle-minus', info: 'fa-circle-info' };
  F.registerBlock('check', {
    css: `.fmf-check{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;padding:12px 14px;border:1px solid #e4e7ec;border-radius:12px;background:#fff}
.fmf-check>i{grid-row:span 2;margin-top:2px}
.fmf-check[data-status="ok"]>i{color:#079455}
.fmf-check[data-status="warning"]>i{color:#dc6803}
.fmf-check[data-status="unavailable"]>i{color:#98a2b3}
.fmf-check strong{font-size:13px;font-weight:850}
.fmf-check p{grid-column:2;margin:0;color:#475467;font-size:12.5px;font-weight:650;line-height:1.45}
.fmf-check ul{grid-column:2;margin:4px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px}
.fmf-check li{display:flex;gap:8px;align-items:baseline;font-size:12.5px;color:#344054}
.fmf-check li i{font-size:11px}
.fmf-check li[data-status="ok"] i{color:#079455}.fmf-check li[data-status="warning"] i{color:#dc6803}.fmf-check li[data-status="info"] i{color:#667085}
.fmf-check .fmf-check-missing{color:#b54708}`,
    mount(el, ctx){
      const { block, esc, L } = ctx;
      const check = block.result && typeof block.result === 'object' ? block.result
        : { status: 'unavailable', title: '', summary: ctx.preview ? L('check_preview', 'Shows this check for the run\'s project.') : '', rows: [], missing: [] };
      const status = ['ok', 'warning', 'unavailable'].includes(check.status) ? check.status : 'warning';
      el.innerHTML = `<div class="fmf-check" data-block="${esc(block.id)}" data-status="${status}" role="status"><i class="fas ${ICONS[status]}" aria-hidden="true"></i>
        <strong>${esc(block.label || check.title || L('check', 'Check'))}</strong>
        ${check.summary ? `<p>${esc(check.summary)}</p>` : ''}
        ${(check.rows || []).length ? `<ul>${check.rows.map((row) => `<li data-status="${esc(row.status || 'info')}"><i class="fas ${ICONS[row.status] || ICONS.info}" aria-hidden="true"></i><span><b>${esc(row.label)}</b>${row.detail ? ` · ${esc(row.detail)}` : ''}</span></li>`).join('')}</ul>` : ''}
        ${(check.missing || []).length ? `<p class="fmf-check-missing">${esc(L('check_missing', 'Missing: {list}', { list: check.missing.join(', ') }).replace('{list}', check.missing.join(', ')))}</p>` : ''}</div>`;
      return { valid: () => true, hint: () => status === 'warning' ? check.summary : '', summary: () => check.summary || '', value: () => undefined, destroy(){} };
    }
  });
})();
