/* libraries/flows/blocks/widget.js
 * Renderer for `widget` (server: v1/flows/blocks/widget.ts): a platform catalog widget (`work.completion`,
 * `project.photos.review`, ...) mounted with `FirstMateWidgets.mount` on the run's project, exactly as widgets are
 * mounted anywhere else (the widget runtime authorizes its sources as the person). What the person selects in it is
 * the block's answer. Without the widget runtime, or without a project, it says so instead.
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerBlock) return;
  F.registerBlock('widget', {
    css: `.fmf-widget{display:flex;flex-direction:column;gap:6px;min-width:0}
.fmf-widget>.fmf-label{font-weight:800;font-size:13px;color:#344054}
.fmf-widget-host{min-width:0;min-height:60px}
.fmf-widget-missing{margin:0;color:#667085;font-size:12.5px;font-weight:650;padding:10px 12px;border:1px dashed #d0d5dd;border-radius:10px}`,
    mount(el, ctx){
      const { block, esc, L } = ctx;
      const ref = block.widget_ref || { id: block.widget, version: block.version || '1', config: block.config || {} };
      const project = ctx.context?.project?.id || '';
      el.innerHTML = `<div class="fmf-widget" data-block="${esc(block.id)}" data-widget="${esc(ref.id)}">${block.label ? `<span class="fmf-label">${esc(block.label)}</span>` : ''}<div class="fmf-widget-host"></div></div>`;
      const host = el.querySelector('.fmf-widget-host');
      let selection = ctx.value ?? undefined, handle = null;
      const missing = (text) => { host.innerHTML = `<p class="fmf-widget-missing">${esc(text)}</p>`; };
      if (ctx.preview) missing(L('widget_preview', `${block.title || ref.id} shows here for the run's project.`));
      else if (!project) missing(L('widget_no_project', 'This needs the run\'s project.'));
      else if (!window.FirstMateWidgets?.mount) missing(L('widget_unavailable', 'This widget is not available here.'));
      else {
        try {
          handle = window.FirstMateWidgets.mount(host, { ...ref, target: { scope: 'project', organizationId: ctx.orgId, projectId: project } },
            { surface: 'project', onSelect: (value) => { selection = value ?? undefined; ctx.change(); } });
        } catch { missing(L('widget_unavailable', 'This widget is not available here.')); }
      }
      return {
        valid: () => !block.required || selection !== undefined, hint: () => '', summary: () => '',
        value: () => block.key ? selection : undefined,
        destroy(){ try { handle?.destroy?.(); } catch {} }
      };
    }
  });
})();
