/**
 * The document style picker (GP-335, for the agentic proposal, GP-317): THIS document's first page in each of the
 * library's styles (Triangles, Margin, Clean, Blank: the `document_theme` copies every organization has, in their order)
 * and a Custom tile, in a grid that fits its box without scrolling. The current style is marked; a click applies the
 * style the way the documents app's theme switch does (project.js openThemeMenu): `theme_ref` is patched and a
 * document drawn from its template has its page regions refitted to the style's margins (FMDocModel.pageSetupOverrides
 * added to its overrides). The agent's tool for the same is proposal_builder_style (v1/documents/style-assistant.ts).
 *
 *   const picker = FirstMateDocStylePicker.mount(el, {
 *     orgId, documentId,
 *     onPicked(themeId, label) {},   // after a style was applied: tell the agent ("I picked Clean")
 *     onCustom() {},                 // optional: the Custom tile; without it the tile says how to get one
 *   });
 *   picker.refresh();                // the document changed: draw the thumbnails again
 *   picker.destroy();
 *
 * Each style is resolved once (POST /documents/:id/resolve with that style's theme_ref and refitted overrides) and
 * drawn once, first page only; a resize only rescales. Custom: a theme the organization made shows there when the
 * document has it.
 */
(function () {
  'use strict';
  if (window.FirstMateDocStylePicker) return;

  const STYLE_ID = 'fmsp-styles';
  const GAP = 14, CAPTION = 30;
  const scripts = new Map();
  const clean = (value) => String(value ?? '').trim();
  const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const list = (value) => (Array.isArray(value) ? value : []);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const t = (key, fallback, vars) => globalThis.PlatformLanguage?.text?.('documents', `style_picker_${key}`, fallback, vars) ?? fallback;
  const message = (error, fallback) => clean(error?.message || error?.error?.message) || fallback;

  function loadScript(path) {
    if (!scripts.has(path)) scripts.set(path, new Promise((resolve, reject) => {
      const script = document.createElement('script'); script.src = path; script.onload = resolve;
      script.onerror = () => { script.remove(); scripts.delete(path); reject(new Error(t('load_failed', 'The styles could not be loaded.'))); };
      document.head.append(script);
    }));
    return scripts.get(path);
  }
  async function libraries() {
    if (!window.DocumentsAPI) await loadScript('/libraries/documents-api/documents-api.js');
    if (!window.FMDocModel) await loadScript('/libraries/doc-model/firstmate-doc-model.js');
    // Signatures, payment and other widgets draw as they do on the document, not as placeholders.
    if (!window.FMDocWidgets) await loadScript('/libraries/doc-widgets/firstmate-doc-widgets.js').catch(() => null);
    if (!window.FMDocRenderer) await loadScript('/libraries/doc-renderer/firstmate-doc-renderer.js');
  }

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
.fmsp { position: relative; box-sizing: border-box; width: 100%; height: 100%; min-height: 240px; padding: 16px; display: flex; flex-direction: column; overflow: hidden; font: inherit; color: inherit; }
.fmsp-grid { flex: 1 1 auto; min-height: 0; display: grid; gap: ${GAP}px; justify-content: center; align-content: center; }
.fmsp-tile { all: unset; box-sizing: border-box; display: flex; flex-direction: column; align-items: stretch; gap: 6px; cursor: pointer; border-radius: 10px; }
.fmsp-tile:focus-visible .fmsp-page { outline: 2px solid var(--primary, #d93025); outline-offset: 3px; }
.fmsp-page { position: relative; overflow: hidden; background: #fff; border-radius: 6px; box-shadow: 0 1px 3px rgba(15, 23, 42, .18), 0 0 0 1px rgba(15, 23, 42, .08); transition: box-shadow .15s, transform .15s; }
.fmsp-tile:hover .fmsp-page { box-shadow: 0 6px 18px rgba(15, 23, 42, .18), 0 0 0 1px rgba(15, 23, 42, .12); transform: translateY(-1px); }
.fmsp-tile[aria-pressed="true"] .fmsp-page { box-shadow: 0 0 0 3px var(--primary, #d93025), 0 6px 18px rgba(15, 23, 42, .16); }
.fmsp-doc { position: absolute; left: 0; top: 0; pointer-events: none; }
.fmsp-state { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; text-align: center; padding: 10px; font-size: 12px; color: #6b7280; }
.fmsp-spin { width: 22px; height: 22px; border-radius: 50%; border: 2px solid rgba(107, 114, 128, .25); border-top-color: var(--primary, #d93025); animation: fmsp-spin .8s linear infinite; }
@keyframes fmsp-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .fmsp-spin { animation-duration: 2.4s; } .fmsp-page { transition: none; } }
.fmsp-name { display: flex; align-items: center; justify-content: center; gap: 6px; min-height: ${CAPTION - 6}px; font-size: 13px; font-weight: 600; line-height: 1.2; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fmsp-name i { color: var(--primary, #d93025); }
.fmsp-tile[aria-busy="true"] .fmsp-page::after { content: ""; position: absolute; inset: 0; background: rgba(255, 255, 255, .6); }
.fmsp-custom .fmsp-page { background: repeating-linear-gradient(135deg, #f8fafc 0 10px, #f1f5f9 10px 20px); }
.fmsp-custom .fmsp-state { flex-direction: column; gap: 8px; color: #374151; font-size: 13px; }
.fmsp-custom .fmsp-state i { font-size: 22px; color: var(--primary, #d93025); }
.fmsp-note { flex: 0 0 auto; margin: 12px auto 0; max-width: 560px; font-size: 13px; line-height: 1.4; text-align: center; color: #4b5563; }
.fmsp-note:empty { display: none; }
.fmsp-note[data-tone="error"] { color: #b42318; }
.fmsp-note button { all: unset; cursor: pointer; margin-left: 6px; font-weight: 600; color: var(--primary, #d93025); text-decoration: underline; }
`;
    document.head.append(style);
  }

  /** The project.js collapseOps rule: consecutive sets of the same target keep the last. */
  function sameTarget(a, b) {
    if (!a || !b || a.op !== b.op) return false;
    if (a.op === 'node.set') return a.node_id === b.node_id && a.prop === b.prop;
    if (a.op === 'page.set') return a.page_id === b.page_id && a.prop === b.prop;
    if (a.op === 'doc.set') return a.prop === b.prop;
    return false;
  }
  function collapse(ops) {
    const out = [];
    for (const op of ops) { if (out.length && sameTarget(out[out.length - 1], op)) out[out.length - 1] = op; else out.push(op); }
    return out;
  }
  /**
   * The overrides that put the document in a style, or null when its page does not move (as openThemeMenu): its
   * template with its own overrides (the working definition), refitted to the style's margins.
   */
  function refitOverrides(doc, template, themeDefinition) {
    if (!template || !window.FMDocModel?.pageSetupOverrides || !window.FMDocModel?.applyOverrides) return null;
    const working = window.FMDocModel.applyOverrides(template, list(doc.overrides)).document;
    const ops = window.FMDocModel.pageSetupOverrides(working, object(themeDefinition));
    return ops.length ? collapse([...list(doc.overrides), ...ops]) : null;
  }
  /** The grid's columns and tile width: the largest tiles that fit the box, every one visible. */
  function fit(count, width, height, ratio) {
    let best = { cols: count, tile: 0 };
    for (let cols = 1; cols <= count; cols += 1) {
      const rows = Math.ceil(count / cols);
      const byWidth = (width - GAP * (cols - 1)) / cols;
      const byHeight = ((height - GAP * (rows - 1)) / rows - CAPTION) * ratio;
      const tile = Math.floor(Math.min(byWidth, byHeight));
      if (tile > best.tile) best = { cols, tile };
    }
    return { cols: best.cols, tile: Math.max(60, best.tile) };
  }
  function portal() {
    try { return window.Portal || window.parent?.Portal || null; } catch (_) { return window.Portal || null; }
  }
  function themeEditorAvailable() {
    const tabs = portal()?.tabs?.list?.();
    return list(tabs).some((tab) => clean(tab?.id || tab) === 'documents_studio') && !!portal()?.navigation?.push;
  }

  function mount(el, options = {}) {
    if (!el) throw new Error('FirstMateDocStylePicker.mount: an element is required');
    const orgId = clean(options.orgId || window.__APP?.orgId);
    const documentId = clean(options.documentId);
    injectStyles();
    el.innerHTML = `<div class="fmsp" role="group" aria-label="${esc(t('label', 'Document styles'))}"><div class="fmsp-grid" data-grid></div><p class="fmsp-note" data-note aria-live="polite"></p></div>`;
    const root = el.firstElementChild, grid = root.querySelector('[data-grid]'), note = root.querySelector('[data-note]');
    let alive = true, generation = 0, tiles = [], doc = null, template = null, current = '', paperWidth = 816, ratio = 612 / 792, busy = false;
    const api = () => window.DocumentsAPI;
    const say = (text, tone = '') => { note.textContent = text; note.dataset.tone = tone; };

    function tileHtml(entry) {
      const custom = entry.custom;
      const inner = custom && !entry.theme
        ? `<span class="fmsp-state"><i class="fas fa-palette" aria-hidden="true"></i>${esc(t('custom_hint', 'Your own style'))}</span>`
        : '<span class="fmsp-state" data-state><span class="fmsp-spin" aria-hidden="true"></span></span>';
      return `<button type="button" class="fmsp-tile${custom ? ' fmsp-custom' : ''}" data-tile="${esc(entry.key)}" aria-pressed="false"><span class="fmsp-page"><span class="fmsp-doc" data-doc></span>${inner}</span><span class="fmsp-name"><span data-name>${esc(entry.name)}</span></span></button>`;
    }
    function mark() {
      for (const tile of tiles) {
        const on = tile.custom ? !!tile.theme && tile.theme.id === current : tile.theme.id === current;
        tile.el.setAttribute('aria-pressed', String(on));
        const name = tile.el.querySelector('.fmsp-name');
        name.querySelector('i')?.remove();
        if (on) name.insertAdjacentHTML('afterbegin', `<i class="fas fa-circle-check" aria-hidden="true"></i>`);
      }
    }
    function layout() {
      if (!alive || !tiles.length) return;
      const box = grid.getBoundingClientRect();
      const { cols, tile } = fit(tiles.length, Math.max(120, box.width), Math.max(160, box.height), ratio);
      grid.style.gridTemplateColumns = `repeat(${cols}, ${tile}px)`;
      const height = Math.round(tile / ratio), scale = tile / paperWidth;
      for (const entry of tiles) {
        const page = entry.el.querySelector('.fmsp-page');
        page.style.width = `${tile}px`; page.style.height = `${height}px`;
        if (entry.handle && entry.scale !== scale) { entry.scale = scale; try { entry.handle.setScale(scale); } catch (_) {} }
        entry.wantScale = scale;
      }
    }
    async function draw(entry, mine) {
      try {
        const overrides = refitOverrides(doc, template, entry.theme.definition);
        const body = { theme_ref: { theme_id: entry.theme.id }, ...(overrides ? { overrides } : {}) };
        const resolved = object(await api().documents.resolve(orgId, documentId, body));
        if (!alive || mine !== generation) return;
        const host = entry.el.querySelector('[data-doc]');
        host.innerHTML = '<div></div>';
        entry.scale = entry.wantScale || (180 / paperWidth);
        entry.handle = window.FMDocRenderer.render(host.firstElementChild, {
          document: resolved.resolved_definition,
          theme: resolved.theme,
          themeContext: { branding: object(window.__APP?.orgBranding || portal()?.cfg?.branding), overrides: object(resolved.theme_vars) },
          widgetData: object(resolved.widget_data),
          widgetContext: { outputs: object(doc?.outputs) },
          mode: 'static',
          scale: entry.scale,
          pageRange: [0, 0]
        });
        entry.el.querySelector('[data-state]')?.remove();
      } catch (error) {
        if (!alive || mine !== generation) return;
        const state = entry.el.querySelector('[data-state]');
        if (state) state.textContent = message(error, t('preview_failed', 'Preview unavailable'));
      }
    }
    function teardown() {
      for (const entry of tiles) { try { entry.handle?.destroy?.(); } catch (_) {} }
      tiles = [];
    }

    async function load() {
      const mine = ++generation;
      teardown();
      grid.innerHTML = `<div class="fmsp-state" style="position:static"><span class="fmsp-spin" aria-hidden="true"></span></div>`;
      say('');
      if (!orgId || !documentId) { grid.innerHTML = ''; say(t('no_document', 'There is no document to style yet.'), 'error'); return; }
      try {
        await libraries();
        const [docRes, catalogRes] = await Promise.all([api().documents.get(orgId, documentId), api().catalog.get(orgId)]);
        if (!alive || mine !== generation) return;
        doc = object(object(docRes).document || object(docRes).doc || docRes);
        const catalog = object(object(catalogRes).catalog).themes ? object(catalogRes).catalog : object(catalogRes);
        const themes = list(catalog.themes).map(object).filter((theme) => clean(theme.id || theme.theme_id) && clean(theme.status) !== 'archived');
        const typeDefault = clean(object(list(catalog.types).find((type) => clean(type?.id) === clean(doc.document_type))).default_theme_id) || 'thm_margin';
        current = clean(object(doc.theme_ref).theme_id) || typeDefault;
        // The library's styles: its copies, which the catalog lists first, each with its place in the library's order.
        const isLibrary = (theme) => typeof theme.order === 'number' && clean(object(theme.metadata).preset_id) === clean(theme.id);
        const library = themes.filter(isLibrary).map((theme) => ({ ...theme, id: clean(theme.id) }));
        const own = themes.find((theme) => !isLibrary(theme) && clean(theme.id || theme.theme_id) === current);
        // The template the page is refitted from (drafts follow its current version, as the server draws them).
        template = null;
        const ref = object(doc.template_ref);
        if (clean(ref.template_id) && window.FMDocModel?.applyOverrides) {
          try {
            let version = Number(ref.version || 0);
            const draft = !clean(doc.status) || clean(doc.status) === 'draft';
            if (draft || !version) {
              const detail = object(await api().templates.get(orgId, ref.template_id));
              version = Number(object(detail.template || detail).current_version || 0) || version;
            }
            if (version) {
              const res = object(await api().templates.version(orgId, ref.template_id, version));
              const definition = object(object(res.version || res.template_version || res).definition);
              if (definition.pages || definition.root) template = definition;
            }
          } catch (_) { template = null; }
        }
        if (!alive || mine !== generation) return;
        const paper = template || object(doc.definition);
        try { const dims = window.FMDocModel.paperDimensions(paper); if (dims?.w_pt && dims?.h_pt) { paperWidth = dims.w_pt * 96 / 72; ratio = dims.w_pt / dims.h_pt; } } catch (_) {}
        const entries = library.map((theme) => ({ key: theme.id, name: clean(theme.name) || theme.id, theme, custom: false }));
        entries.push({ key: 'custom', name: own ? clean(own.name) || t('custom', 'Custom') : t('custom', 'Custom'), theme: own ? { ...own, id: clean(own.id || own.theme_id) } : null, custom: true });
        if (!library.length) say(t('no_styles', 'There are no styles to choose from yet.'), 'error');
        grid.innerHTML = entries.map(tileHtml).join('');
        tiles = entries.map((entry) => ({ ...entry, el: grid.querySelector(`[data-tile="${CSS.escape(entry.key)}"]`), handle: null, scale: 0, wantScale: 0 }));
        mark();
        layout();
        // Every style at once: one resolve each, drawn once.
        await Promise.all(tiles.filter((entry) => entry.theme).map((entry) => draw(entry, mine)));
      } catch (error) {
        if (!alive || mine !== generation) return;
        grid.innerHTML = '';
        say(message(error, t('load_failed', 'The styles could not be loaded.')), 'error');
      }
    }

    async function pick(entry) {
      if (busy || !alive) return;
      if (entry.custom && !(entry.theme && entry.theme.id !== current)) {
        if (typeof options.onCustom === 'function') { options.onCustom(); return; }
        if (themeEditorAvailable()) {
          note.dataset.tone = '';
          note.innerHTML = `${esc(t('custom_editor_template_studio', 'Make your own style in Template Studio’s themes, or tell me what you’d like (your colors, fonts, a logo) and I’ll make it.'))}<button type="button" data-open-editor>${esc(t('open_editor', 'Open the theme editor'))}</button>`;
          note.querySelector('[data-open-editor]').addEventListener('click', () => portal()?.navigation?.push?.({ tab: 'documents_studio', studioSection: 'themes' }, { source: 'document-style-picker' }));
        } else {
          say(t('custom_ask', 'Tell me what you’d like (your colors, fonts, a logo, or a proposal you already send) and I’ll make a style for you.'));
        }
        return;
      }
      if (entry.theme.id === current) { say(t('already', 'This document already has this style.')); return; }
      busy = true;
      entry.el.setAttribute('aria-busy', 'true');
      say('');
      try {
        // The document as it is now, so overrides saved since the grid was drawn are kept.
        const freshRes = object(await api().documents.get(orgId, documentId));
        const fresh = object(freshRes.document || freshRes.doc);
        if (fresh.id) doc = fresh;
        const overrides = refitOverrides(doc, template, entry.theme.definition);
        const res = object(await api().documents.patch(orgId, documentId, { theme_ref: { theme_id: entry.theme.id }, ...(overrides ? { overrides } : {}) }));
        const updated = object(res.document || res.doc);
        if (updated.id) doc = { ...doc, ...updated };
        current = entry.theme.id;
        mark();
        if (!alive) return;
        try { options.onPicked?.(entry.theme.id, entry.name); } catch (error) { console.warn('Style picker onPicked failed', error); }
      } catch (error) {
        say(message(error, t('apply_failed', 'The style could not be changed.')), 'error');
      } finally {
        busy = false;
        entry.el.removeAttribute('aria-busy');
      }
    }

    grid.addEventListener('click', (event) => {
      const button = event.target.closest?.('[data-tile]');
      if (!button) return;
      const entry = tiles.find((tile) => tile.el === button);
      if (entry) pick(entry);
    });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => layout()) : null;
    observer?.observe(grid);
    load();

    return {
      refresh() { if (alive) return load(); },
      /** The style the document has now ({ id, name }). */
      current() { const entry = tiles.find((tile) => tile.theme && tile.theme.id === current); return { id: current, name: entry ? entry.name : current }; },
      destroy() { alive = false; generation += 1; observer?.disconnect(); teardown(); el.innerHTML = ''; }
    };
  }

  window.FirstMateDocStylePicker = { mount };
})();
