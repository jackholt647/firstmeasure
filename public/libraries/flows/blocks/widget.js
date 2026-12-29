/* libraries/flows/blocks/widget.js
 * Renderer for `widget` (server: v1/flows/blocks/widget.ts): a platform catalog widget (`work.completion`,
 * `project.photos.review`, ...) mounted with `FirstMateWidgets.mount` on the run's project, exactly as widgets are
 * mounted anywhere else (the widget runtime authorizes its sources as the person). What the person selects in it is
 * the block's answer. The widget runtime, the catalog entry and the completion widgets load on demand, as the closeout
 * dialog loads them. Repeated by `each`, each row's instance is mounted with that row's settings and answers on its own.
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerBlock) return;
  const here = (() => { try { return new URL('./', document.currentScript?.src || `${location.origin}/libraries/flows/blocks/`); } catch { return new URL('/libraries/flows/blocks/', location.href); } })();
  const VERSION = '20261019-partial-payouts';
  /** Widgets whose renderers live in their own file (not in the runtime). */
  const RENDERERS = { 'work.completion': 'completion-widgets.js', 'project.photos.review': 'completion-widgets.js', 'appointment.type': '../appointment-booking/widgets.js', 'appointment.slots': '../appointment-booking/widgets.js' };
  /** The global each renderer file defines, so it is loaded only once. */
  const LOADED = { 'completion-widgets.js': 'FirstMateCompletionWidgets', '../appointment-booking/widgets.js': 'FirstMateAppointmentWidgets' };
  const rendererLoaded = (id) => !RENDERERS[id] || !!window[LOADED[RENDERERS[id]]];
  const loaded = new Map();
  const loadScript = (url) => {
    if (!loaded.has(url)) loaded.set(url, new Promise((resolve, reject) => { const tag = document.createElement('script'); tag.src = url; tag.onload = resolve; tag.onerror = () => { loaded.delete(url); reject(Error('A widget could not load.')); }; document.head.append(tag); }));
    return loaded.get(url);
  };
  const url = (file) => new URL(`../../platform-widgets/${file}?v=${VERSION}`, here).href;
  let catalog = null;
  const clean = (value) => String(value ?? '').trim();
  /** The runtime, the widget's definition (from a fresh catalog when the page cached an older one) and its renderer. */
  async function ensureWidget(id, version){
    if (!window.FirstMateWidgets) await loadScript(url('runtime.js'));
    const W = window.FirstMateWidgets;
    await W.ready;
    if (!(await W.describe(id, version))) {
      catalog ||= fetch(url('catalog.json'), { credentials: 'same-origin' }).then((response) => response.json()).catch(() => []);
      const def = (await catalog).find((row) => row.id === id && String(row.version) === String(version));
      if (def && !(await W.describe(def.id, def.version))) W.register(def);
    }
    if (!rendererLoaded(id)) await loadScript(url(RENDERERS[id]));
    return W;
  }

  /** A platform widget's name in the catalog. */
  const titleOf = (id) => (catalog ||= fetch(url('catalog.json'), { credentials: 'same-origin' }).then((response) => response.json()).catch(() => [])).then((list) => (Array.isArray(list) ? list : []).find((row) => row.id === id)?.title || '');
  F.registerBlock('widget', {
    css: `.fmf-widget{display:flex;flex-direction:column;gap:6px;min-width:0}
.fmf-widget>.fmf-label{font-weight:800;font-size:13px;color:#344054}
.fmf-widget-host{min-width:0;min-height:60px}
.fmf-widget-missing{margin:0;color:#667085;font-size:12.5px;font-weight:650;padding:10px 12px;border:1px dashed #d0d5dd;border-radius:10px}`,
    mount(el, ctx){
      const { block, esc, L } = ctx;
      const ref = block.widget_ref || { id: block.widget, version: block.version || '1', config: block.config || {} };
      const project = ctx.context?.project?.id || '';
      el.innerHTML = `<div class="fmf-widget" data-block="${esc(block.id)}" data-widget="${esc(ref.id)}"${ctx.row !== undefined ? ` data-row="${esc(ctx.row)}"` : ''}>${block.label ? `<span class="fmf-label">${esc(block.label)}</span>` : ''}<div class="fmf-widget-host"></div></div>`;
      const host = el.querySelector('.fmf-widget-host');
      // A widget draws itself fresh (it cannot be handed a selection back), so its answer starts empty on every draw.
      let selection, handle = null, alive = true;
      const missing = (text) => { host.innerHTML = `<p class="fmf-widget-missing">${esc(text)}</p>`; };
      if (ctx.preview) {
        // An editor's preview has no project to read: it says which widget stands here, by its name in the catalog.
        const words = (name) => missing(L('widget_preview', '{widget} shows here for the run\'s project.', { widget: name }).replace('{widget}', name));
        words(clean(block.label) || clean(ref.id).split('.').pop().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()));
        titleOf(ref.id).then((title) => { if (alive && title) words(title); });
      }
      else if (!project) missing(L('widget_no_project', 'This needs the run\'s project.'));
      else {
        const draw = (W) => {
          if (!alive) return;
          const target = { scope: 'project', organizationId: ctx.orgId, projectId: project };
          handle = W.mount(host, { id: ref.id, version: ref.version || '1', target, config: ref.config || {} },
            { surface: 'project', target, onSelect: (value) => { selection = value ?? undefined; ctx.change(); } });
        };
        const W = window.FirstMateWidgets;
        // Mounted at once when everything it needs is on the page (or the host supplied its own runtime); else loaded first.
        if (W?.mount && (typeof W.describe !== 'function' || rendererLoaded(ref.id))) {
          try { draw(W); } catch { missing(L('widget_unavailable', 'This widget is not available here.')); }
        } else ensureWidget(ref.id, ref.version || '1').then(draw).catch(() => { if (alive) missing(L('widget_unavailable', 'This widget is not available here.')); });
      }
      return {
        valid: () => !block.required || selection !== undefined, hint: () => '', summary: () => '',
        value: () => block.key || ctx.row !== undefined ? selection : undefined,
        destroy(){ alive = false; try { handle?.destroy?.(); } catch {} }
      };
    }
  });
})();
