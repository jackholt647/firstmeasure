/* libraries/flows/blocks/check.js
 * Renderer for `check` (server: v1/flows/blocks/check.ts): one check of a published checks read, read on the server as
 * the person when the step is shown. Status, why, the rows behind it and what is missing. It warns and never blocks:
 * it has no value and never stops Next.
 *
 * `display: card` (default) is a card; `display: banner` is closeout's look: a tinted status banner, the rows as a table,
 * "Not published yet" and the block's advice under it, each part a box of its own in the step (`parts` picks them). A
 * banner's `goto` button goes to another step of the flow (free navigation styles).
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerBlock) return;
  const ICONS = { ok: 'fa-circle-check', warning: 'fa-triangle-exclamation', unavailable: 'fa-circle-minus', info: 'fa-circle-info' };
  const BANNER_ICONS = { ok: 'fa-circle-check', warning: 'fa-triangle-exclamation', closed: 'fa-lock' };
  const ROW_ICONS = { ok: 'fa-circle-check', warning: 'fa-triangle-exclamation', info: 'fa-circle-info' };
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
.fmf-check .fmf-check-missing{color:#b54708}
.fmf-cb-banner{display:flex;align-items:flex-start;gap:9px;padding:10px 12px;border-radius:10px;font-size:12px;font-weight:600;line-height:1.45}
.fmf-cb-banner[data-status=ok]{background:#ecfdf3;color:#067647}.fmf-cb-banner[data-status=warning]{background:#fffaeb;color:#93370d}.fmf-cb-banner[data-status=unavailable]{background:#f2f4f7;color:#475467}.fmf-cb-banner[data-status=closed]{background:#ecfdf3;color:#067647;border:1px solid #abefc6}
.fmf-cb-banner i{margin-top:2px}
.fmf-cb-goto{height:34px;padding:0 14px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#344054;font:inherit;font-size:12px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:7px;white-space:nowrap}
.fmf-cb-goto:hover:not(:disabled){background:#f2f4f7}
.fmf-cb-rows{border:1px solid #eaecf0;border-radius:10px;overflow:hidden}
.fmf-cb-row{display:grid;grid-template-columns:18px minmax(0,1fr) auto;align-items:center;gap:9px;padding:9px 12px;border-top:1px solid #f0f2f5;font-size:12px}
.fmf-cb-row:first-child{border-top:0}.fmf-cb-row strong{font-weight:650;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fmf-cb-row span{color:#475467;text-align:right;font-variant-numeric:tabular-nums}
.fmf-cb-row i{font-size:12px}.fmf-cb-row[data-status=ok] i{color:#079455}.fmf-cb-row[data-status=warning] i{color:#dc6803}.fmf-cb-row[data-status=info] i{color:#98a2b3}
.fmf-cb-note{margin:0;font-size:11px;color:#667085;line-height:1.5}.fmf-cb-note strong{color:#475467}`,
    mount(el, ctx){
      const { block, esc, L } = ctx;
      const check = block.result && typeof block.result === 'object' ? block.result
        : { status: 'unavailable', title: '', summary: ctx.preview ? L('check_preview', 'Shows this check for the run\'s project.') : '', rows: [], missing: [] };
      const known = ['ok', 'warning', 'unavailable', 'closed'];
      const status = known.includes(check.status) ? check.status : 'warning';
      const fixed = { valid: () => true, hint: () => status === 'warning' ? check.summary : '', summary: () => check.summary || '', value: () => undefined, destroy(){} };
      if (block.display === 'banner') {
        const parts = Array.isArray(block.parts) && block.parts.length ? block.parts : ['banner', 'rows', 'missing', 'advice'];
        const html = parts.map((part) => {
          if (part === 'banner') {
            const goto = block.goto ? `<button type="button" class="fmf-cb-goto" data-goto="${esc(block.goto.step)}">${esc(String(block.goto.label || '').replace('{letter}', String(ctx.marker?.(block.goto.step) || '').toUpperCase()))}</button>` : '';
            return `<div class="fmf-cb-banner" data-block="${esc(block.id)}" data-status="${status}" role="status"><i class="fas ${esc(block.icon || BANNER_ICONS[status] || 'fa-circle-info')}" aria-hidden="true"></i><span>${esc(check.summary)}</span>${goto}</div>`;
          }
          if (part === 'rows') return (check.rows || []).length ? `<div class="fmf-cb-rows">${check.rows.map((row) => `<div class="fmf-cb-row" data-status="${esc(row.status)}"><i class="fas ${ROW_ICONS[row.status] || ROW_ICONS.info}" aria-hidden="true"></i><strong title="${esc(row.label)}">${esc(row.label)}</strong><span>${esc(row.detail)}</span></div>`).join('')}</div>` : '';
          if (part === 'missing') return (check.missing || []).length ? `<p class="fmf-cb-note"><strong>${esc(L('check_not_published', 'Not published yet:'))}</strong> ${check.missing.map(esc).join(' ')}</p>` : '';
          if (part === 'advice') return block.advice && status !== 'ok' ? `<p class="fmf-cb-note">${esc(block.advice)}</p>` : '';
          return '';
        }).join('');
        el.innerHTML = html;
        el.querySelector('[data-goto]')?.addEventListener('click', (event) => ctx.jump?.(event.currentTarget.dataset.goto));
        return fixed;
      }
      el.innerHTML = `<div class="fmf-check" data-block="${esc(block.id)}" data-status="${status}" role="status"><i class="fas ${ICONS[status] || ICONS.info}" aria-hidden="true"></i>
        <strong>${esc(block.label || check.title || L('check', 'Check'))}</strong>
        ${check.summary ? `<p>${esc(check.summary)}</p>` : ''}
        ${(check.rows || []).length ? `<ul>${check.rows.map((row) => `<li data-status="${esc(row.status || 'info')}"><i class="fas ${ICONS[row.status] || ICONS.info}" aria-hidden="true"></i><span><b>${esc(row.label)}</b>${row.detail ? ` · ${esc(row.detail)}` : ''}</span></li>`).join('')}</ul>` : ''}
        ${(check.missing || []).length ? `<p class="fmf-check-missing">${esc(L('check_missing', 'Missing: {list}', { list: check.missing.join(', ') }).replace('{list}', check.missing.join(', ')))}</p>` : ''}</div>`;
      return fixed;
    }
  });
})();
