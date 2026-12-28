/* libraries/platform-widgets/theme-widgets.js
 * The document theme widgets: the page preview and the settings, and the two side by side (the editor pair).
 *
 * They are registered platform widgets (catalog.json: documents.theme_preview, documents.theme_settings,
 * documents.theme_editor), so the assistant opens them beside any conversation (document_theme_show), and the same
 * widgets are the Template Studio's theme workspace (the agentic flow theme_edit, studio.js), with the agent beside
 * them. Every widget open on a theme shares one store per page: a change made in the settings shows in the preview at
 * once, is saved as the theme's draft (documents/theme-drafts.ts) a moment later, and every other page that has the
 * theme open follows it through the realtime topic documents.theme.<id>, as do changes the assistant makes with its
 * document_theme_change tool. A refresh patches what changed; it never redraws a group someone is using.
 *
 *   FirstMateThemeWidgets.mountEditor(el, { orgId, themeId, groups?, open?, design?, settings?, bar? })
 *     -> { focus({ view?, groups?, open?, design? }), store, destroy() }
 *   FirstMateThemeWidgets.mountPreview(el, { orgId, themeId, design? }) -> { store, destroy() }
 *   FirstMateThemeWidgets.mountSettings(el, { orgId, themeId, groups?, open?, onClose?, bar? }) -> { focus(), store, destroy() }
 *   FirstMateThemeWidgets.store(orgId, themeId) -> the shared store (subscribe(fn), change(mutate), publish(), release())
 *
 * groups: which settings groups show (GROUPS below: designs, layout, colors, fonts, text); open: which start expanded.
 * bar: false leaves out the settings' own save state and Publish (the studio has them in its header).
 */
(function(global){
  'use strict';
  if (global.FirstMateThemeWidgets) return;

  const NS = 'documents';
  const L = (key, fallback, vars) => {
    let value = global.PlatformLanguage?.text(NS, key, fallback, vars) ?? fallback;
    for (const [name, replacement] of Object.entries(vars || {})) value = String(value).replace(`{${name}}`, String(replacement));
    return value;
  };
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
  const clean = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const list = (value) => Array.isArray(value) ? value : [];
  const clone = (value) => JSON.parse(JSON.stringify(value ?? null));
  const num = (value, fallback) => { const n = Number(value); return Number.isFinite(n) ? n : fallback; };
  const words = (value) => (Array.isArray(value) ? value : clean(value).split(',')).map(clean).filter(Boolean);
  const reduced = () => global.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const SIDES = ['top', 'right', 'bottom', 'left'];
  const roleOf = (master) => clean(object(object(master).match).role) || '*';

  const DESIGNS = [
    { id: 'default', role: '*', label: () => L('theme_editor_default_page', 'Default page'), short: () => L('theme_widgets_design_default', 'Default') },
    { id: 'cover', role: 'cover', label: () => L('theme_editor_variant_cover', 'Cover'), short: () => L('theme_editor_variant_cover', 'Cover') },
    { id: 'pricing', role: 'pricing', label: () => L('theme_editor_variant_pricing', 'Pricing'), short: () => L('theme_editor_variant_pricing', 'Pricing') },
    { id: 'signature', role: 'signature', label: () => L('theme_editor_variant_signature', 'Signature'), short: () => L('theme_editor_variant_signature', 'Signature') }
  ];
  const designOf = (id) => DESIGNS.find((design) => design.id === id || design.role === id) || DESIGNS[0];
  const COLOR_TOKENS = [
    { key: 'primary', label: () => L('theme_editor_color_primary', 'Primary'), fallback: '#2563eb' },
    { key: 'accent', label: () => L('theme_editor_color_accent', 'Accent'), fallback: '#bfdbfe' },
    { key: 'text', label: () => L('theme_editor_color_text', 'Text'), fallback: '#111827' },
    { key: 'muted', label: () => L('theme_editor_color_muted', 'Muted'), fallback: '#667085' }
  ];
  const STYLE_ROWS = [
    { key: 'h1', label: () => L('theme_editor_style_h1', 'Heading 1') },
    { key: 'h2', label: () => L('theme_editor_style_h2', 'Heading 2') },
    { key: 'body', label: () => L('theme_editor_style_body', 'Body') },
    { key: 'caption', label: () => L('theme_editor_style_caption', 'Caption') },
    { key: 'legal', label: () => L('theme_editor_style_legal', 'Legal') }
  ];
  const STYLE_COLORS = ['var(--fm-text)', 'var(--fm-primary)', 'var(--fm-accent)', 'var(--fm-color-muted)'];
  const FONTS = ['Montserrat', 'Inter', 'Roboto', 'Open Sans', 'Lato', 'Poppins', 'Source Sans 3', 'Georgia', 'Merriweather', 'Playfair Display', 'Lora'];

  // ------------------------------------------------------------ theme model
  const defaultMaster = (def) => list(def.page_masters).find((master) => roleOf(master) === '*') || null;
  const variantMaster = (def, role) => list(def.page_masters).find((master) => roleOf(master) === role) || null;
  function ensureDefault(def){
    def.page_masters = list(def.page_masters);
    let master = defaultMaster(def);
    if (!master) {
      master = { id: 'm_default', name: L('theme_editor_default_page', 'Default page'), match: { role: '*' }, chrome: [], content_inset: { top: 72, right: 72, bottom: 72, left: 72 } };
      def.page_masters.push(master);
    }
    return master;
  }
  /** A variant design that is on (its own design for those pages), else null: those pages use the default design. */
  const ownDesign = (def, role) => { const master = role === '*' ? defaultMaster(def) : variantMaster(def, role); return master && master.enabled !== false ? master : null; };
  function enableVariant(def, role){
    let master = variantMaster(def, role);
    if (master) { master.enabled = true; return master; }
    master = Object.assign(clone(ensureDefault(def)), { id: `m_${role}_${Math.random().toString(36).slice(2, 7)}`, name: designOf(role).label(), match: { role }, enabled: true });
    def.page_masters.push(master);
    return master;
  }
  const hex = (value, fallback) => { const raw = typeof value === 'object' && value ? clean(value.fallback) : clean(value); return /^#[0-9a-f]{6}$/i.test(raw) ? raw : fallback; };
  const fontName = (value) => clean(value).split(',')[0].replace(/["']/g, '').trim();
  function styleOf(def, key){
    def.type_styles = object(def.type_styles);
    const style = def.type_styles[key] = object(def.type_styles[key]);
    return Object.keys(object(style.font)).length ? style.font : style;
  }
  const inches = (pt) => `${String(Math.round(num(pt, 0) / 72 * 100) / 100).replace(/^0\./, '0.')}in`;
  function marginsSummary(m){
    const [t, r, b, l] = SIDES.map((side) => inches(m[side]));
    if (t === r && r === b && b === l) return t;
    if (t === b && l === r) return `${t} · ${r}`;
    return `${t} ${r} ${b} ${l}`;
  }
  /** The layout a design gives documents (FMDocModel.themePageLayout): orientation and margins after artwork. */
  function layoutFor(def, role){
    const M = global.FMDocModel;
    const master = ownDesign(def, role) || ensureDefault(def);
    const inset = object(master.content_inset);
    const margins = Object.fromEntries(SIDES.map((side) => [side, num(inset[side], 72)]));
    const laid = M?.themePageLayout ? M.themePageLayout(def, { role: role === '*' ? 'body' : role }, null) : null;
    return { master, margins, orientation: clean(master.orientation) || clean(laid?.orientation) || 'portrait', laid };
  }

  // ------------------------------------------------------------------ store
  const STORES = new Map();
  function api(){ return global.DocumentsAPI?.themes; }

  /** One store per organization and theme on this page, shared by every widget open on it. */
  function store(orgId, themeId){
    const key = `${orgId}:${themeId}`;
    let entry = STORES.get(key);
    if (entry) { entry.refs += 1; return entry; }
    const listeners = new Set();
    let timer = 0;
    let saving = null;
    let unsubscribe = () => {};
    // Not reached: it tries again by itself (libraries/editor-frame). A refusal waits for a change.
    let again = null;
    const frame = () => global.FirstMateEditorFrame || global.FirstMateEmbeddableApps?.need('FirstMateEditorFrame');
    entry = {
      refs: 1, orgId, themeId,
      theme: null, def: null, hasDraft: false,
      status: 'loading',          // loading | saved | unsaved | saving | retrying | error | published
      error: '',
      ui: { design: 'default' },  // the page design the preview shows and the layout settings change
      ready: null,
      subscribe(fn){ listeners.add(fn); return () => listeners.delete(fn); },
      emit(reason){ for (const fn of [...listeners]) { try { fn(reason); } catch (error) { console.warn('[theme-widgets]', error); } } },
      /** A change from this page: applied at once, saved as the draft a moment later. */
      change(mutate){
        if (!entry.def) return;
        const next = clone(entry.def);
        mutate(next);
        ensureDefault(next);
        entry.def = next;
        entry.status = 'unsaved';
        entry.emit('local');
        clearTimeout(timer);
        timer = setTimeout(save, 600);
      },
      setDesign(id){
        const design = designOf(id).id;
        if (design === entry.ui.design) return;
        entry.ui.design = design;
        entry.emit('design');
      },
      retry(){ if (saving) return saving; clearTimeout(timer); return save(); },
      flush(){ if (!timer) return saving || Promise.resolve(); clearTimeout(timer); return save(); },
      async publish(){
        await entry.flush();
        entry.status = 'saving';
        entry.emit('status');
        try {
          const res = await api().publishDraft(orgId, themeId);
          apply(res, 'published');
          entry.status = 'published';
        } catch (error) {
          entry.status = 'error';
          entry.error = clean(error?.message) || L('theme_editor_save_failed', 'Not saved');
        }
        entry.emit('status');
      },
      async discard(){
        clearTimeout(timer); timer = 0;
        const res = await api().discardDraft(orgId, themeId);
        apply(res, 'remote');
        entry.status = 'saved';
        entry.emit('remote');
      },
      release(){
        entry.refs -= 1;
        if (entry.refs > 0) return;
        STORES.delete(key);
        unsubscribe();
        const unsaved = timer || entry.status === 'retrying';
        clearTimeout(timer);
        again?.destroy();
        if (unsaved) save();
      }
    };
    function apply(res, reason){
      const body = object(res);
      entry.theme = object(body.theme);
      entry.hasDraft = !!body.has_draft;
      entry.def = clone(object(body.definition));
      ensureDefault(entry.def);
      if (reason) entry.lastSaved = JSON.stringify(entry.def);
    }
    async function save(){
      timer = 0;
      const sending = clone(entry.def);
      const text = JSON.stringify(sending);
      entry.status = 'saving';
      entry.emit('status');
      saving = (async () => {
        try {
          const res = await api().saveDraft(orgId, themeId, sending);
          entry.lastSaved = text;
          entry.hasDraft = true;
          entry.theme = object(object(res).theme);
          entry.error = '';
          again?.ok();
          // Newer local changes stay; only the status says what was saved.
          entry.status = timer || JSON.stringify(entry.def) !== text ? 'unsaved' : 'saved';
        } catch (error) {
          again ||= (await Promise.resolve(frame()).catch(() => null))?.retrier(() => entry.retry()) || null;
          entry.status = again?.failed(error) ? 'retrying' : 'error';
          const problems = list(object(error?.data).details?.errors || object(error?.data).errors);
          entry.error = problems[0] || clean(error?.message) || L('theme_editor_save_failed', 'Not saved');
        } finally {
          saving = null;
          entry.emit('status');
        }
      })();
      return saving;
    }
    /** Someone else changed the theme (another page, the assistant): read it and patch what differs. */
    async function follow(){
      if (timer || saving) return;
      try {
        const res = await api().editing(orgId, themeId);
        if (timer || saving) return;
        const next = clone(object(object(res).definition));
        ensureDefault(next);
        const text = JSON.stringify(next);
        entry.theme = object(object(res).theme);
        entry.hasDraft = !!object(res).has_draft;
        if (JSON.stringify(entry.def) !== text) {
          entry.def = next;
          entry.lastSaved = text;
          entry.status = 'saved';
          entry.emit('remote');
        } else entry.emit('status');
      } catch (error) { /* the next event reads it again */ }
    }
    entry.ready = (async () => {
      if (!api()?.editing) throw new Error(L('theme_widgets_unavailable', 'Themes are not available here.'));
      const res = await api().editing(orgId, themeId);
      apply(res, 'loaded');
      entry.status = 'saved';
      entry.emit('loaded');
      if (global.PlatformRealtime?.subscribe) unsubscribe = global.PlatformRealtime.subscribe(orgId, `documents.theme.${themeId}`, () => follow(), { onResync: () => follow() });
    })();
    entry.ready.catch((error) => { entry.status = 'error'; entry.error = clean(error?.message) || L('theme_widgets_load_failed', 'The theme could not be loaded.'); entry.emit('status'); });
    STORES.set(key, entry);
    return entry;
  }

  // ----------------------------------------------------------------- styles
  function styles(){
    if (document.getElementById('fmThemeWidgetsCss')) return;
    const style = document.createElement('style');
    style.id = 'fmThemeWidgetsCss';
    style.textContent = `
.ftw,.ftw *{box-sizing:border-box}
.ftw{height:100%;min-height:0;color:var(--fm-text,#101828);font-size:12.5px}
/* The pair's width is measured on its wrapper: a container query cannot restyle the container itself. */
.ftw-editwrap{height:100%;min-height:0;container:ftw-editor/inline-size}
.ftw-editor{height:100%;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(250px,320px);gap:20px;transition:grid-template-columns .28s ease}
.ftw-editor[data-settings=closed]{grid-template-columns:minmax(0,1fr) 0px;gap:0}
.ftw-editor[data-settings=closed]>.ftw-side{opacity:0;pointer-events:none}
.ftw-side{min-height:0;min-width:0;overflow:clip;overflow-clip-margin:24px;transition:opacity .2s ease}
@container ftw-editor (max-width:620px){.ftw-editor{display:flex;flex-direction:column;gap:14px}.ftw-editor>.ftw-main{flex:0 0 58%}.ftw-editor>.ftw-side{flex:1 1 auto}.ftw-editor[data-settings=closed]>.ftw-side{display:none}.ftw-editor[data-settings=closed]>.ftw-main{flex:1 1 auto}}
.ftw-main{min-height:0;min-width:0}
/* preview: no panel of its own, the page floats on whatever is behind it */
.ftw-preview{height:100%;min-height:0;display:flex;flex-direction:column;container:ftw-preview/inline-size}
@container ftw-preview (max-width:400px){.ftw-seg button{padding:6px 8px}.ftw-seg button .dot{display:none}}
.ftw-pbar{display:flex;align-items:center;gap:8px;padding:0 0 8px;flex:0 0 auto;flex-wrap:wrap}
.ftw-seg{display:inline-flex;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:10px;padding:2px;gap:2px;max-width:100%;overflow-x:auto;scrollbar-width:none}
.ftw-seg::-webkit-scrollbar{display:none}
.ftw-seg button{appearance:none;border:0;background:transparent;color:var(--fm-text-2,#475467);font:700 11.5px/1 inherit;padding:6px 10px;border-radius:8px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;flex:0 0 auto;transition:background .18s,color .18s}
.ftw-seg button:hover{background:var(--fm-hover,#f2f4f7)}
.ftw-seg button.sel{background:var(--primary,#1570ef);color:var(--on-primary,#fff)}
.ftw-seg button.off:not(.sel){color:var(--fm-text-3,#98a2b3)}
.ftw-seg button .dot{width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.7}
.ftw-seg button.off .dot{background:transparent;border:1px solid currentColor}
.ftw-tools{display:inline-flex;align-items:center;gap:8px;margin-left:auto}
.ftw-set{display:inline-flex;align-items:center;gap:2px;padding:2px;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:10px}
@container ftw-preview (max-width:560px){.ftw-tools{flex:1 1 100%;justify-content:space-between;margin-left:0}}
.ftw-icon{appearance:none;border:1px solid transparent;background:transparent;color:var(--fm-text-2,#475467);width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;font-size:12px;transition:background .15s,color .15s,border-color .15s}
.ftw-icon:hover{background:var(--fm-hover,#f2f4f7)}
.ftw-icon.on{background:var(--fm-surface-3,#f2f4f7);color:var(--primary-readable,#1570ef)}
.ftw-zoom{min-width:38px;text-align:center;font-size:11px;font-weight:700;color:var(--fm-text-3,#667085)}
.ftw-stage{position:relative;flex:1 1 auto;min-height:0;overflow:auto;display:grid;place-items:start center;padding:4px 12px 16px}
/* Fitted, the page ends where the settings card does and its shadow is not cut; zoomed in, the stage scrolls. */
.ftw-stage[data-fit=yes]{overflow:visible;padding:0}
.ftw-sheetwrap{grid-area:1/1;display:flex;flex-direction:column;align-items:center;gap:8px;transition:opacity .26s ease,transform .26s cubic-bezier(.2,.7,.2,1)}
.ftw-sheetwrap.enter-from-right{opacity:0;transform:translateX(28px)}
.ftw-sheetwrap.enter-from-left{opacity:0;transform:translateX(-28px)}
.ftw-sheetwrap.leave-to-left{opacity:0;transform:translateX(-28px)}
.ftw-sheetwrap.leave-to-right{opacity:0;transform:translateX(28px)}
.ftw-sheet{position:relative;background:#fff;box-shadow:0 0 0 1px rgba(16,24,40,.05),0 1px 2px rgba(16,24,40,.08),0 8px 24px rgba(16,24,40,.10);border-radius:2px;overflow:hidden;transition:width .25s ease,height .25s ease}
.ftw-sheet>.ftw-render{position:absolute;inset:0}
.ftw-guide{position:absolute;border:1px dashed color-mix(in srgb,var(--primary,#1570ef) 55%,transparent);pointer-events:none;border-radius:1px}
.ftw-caption{font-size:11px;font-weight:700;color:var(--fm-text-3,#667085)}
.ftw-state{padding:24px;color:var(--fm-text-3,#667085);text-align:center}
/* settings */
.ftw-settings{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.04),0 6px 18px rgba(16,24,40,.06)}
.ftw-orient{display:flex;flex-direction:column;gap:6px}
.ftw-orient .ftw-seg{display:flex}
.ftw-orient .ftw-seg button{flex:1 1 0}
.ftw-shead{display:flex;align-items:center;gap:8px;padding:10px 12px 8px;flex:0 0 auto}
.ftw-shead b{font-size:13px;font-weight:800;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ftw-status{font-size:11px;color:var(--fm-text-3,#667085);white-space:nowrap}
.ftw-status.unsaved,.ftw-status.saving{color:var(--fm-warning,#b54708)}
.ftw-status.error{color:var(--fm-danger,#d92d20)}
.ftw-publish{appearance:none;border:0;background:var(--primary,#1570ef);color:var(--on-primary,#fff);font:700 11.5px/1 inherit;border-radius:8px;padding:7px 10px;cursor:pointer}
.ftw-publish[disabled]{opacity:.5;cursor:default}
.ftw-groups{flex:1 1 auto;min-height:0;overflow:auto;padding:2px 8px 10px}
.ftw-group{border-radius:10px;transition:background .2s}
.ftw-group+.ftw-group{margin-top:2px}
.ftw-group.open{background:var(--fm-surface-2,#f8f9fb)}
.ftw-ghead{appearance:none;border:0;background:transparent;width:100%;display:flex;align-items:center;gap:10px;padding:10px 8px;cursor:pointer;color:inherit;font:inherit;text-align:left;border-radius:10px}
.ftw-ghead:hover{background:var(--fm-hover,#f2f4f7)}
.ftw-ghead>i.gi{width:16px;text-align:center;color:var(--primary-readable,#1570ef);font-size:12px}
.ftw-ghead .gl{font-weight:750;font-size:12.5px;flex:0 0 auto}
.ftw-ghead .gs{flex:1 1 auto;min-width:0;display:flex;align-items:center;justify-content:flex-end;gap:4px;color:var(--fm-text-3,#667085);font-size:11.5px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;transition:opacity .2s}
.ftw-group.open .gs{opacity:0}
.ftw-ghead .chev{color:var(--fm-text-3,#98a2b3);font-size:10px;transition:transform .25s ease}
.ftw-group.open .chev{transform:rotate(90deg)}
.ftw-cdot{width:12px;height:12px;border-radius:50%;border:1px solid rgba(16,24,40,.12);flex:0 0 auto}
.ftw-gbody{display:grid;grid-template-rows:0fr;transition:grid-template-rows .28s cubic-bezier(.2,.7,.2,1)}
.ftw-group.open>.ftw-gbody{grid-template-rows:1fr}
.ftw-gbody>div{min-height:0;overflow:hidden}
.ftw-gin{padding:2px 10px 14px 34px;display:flex;flex-direction:column;gap:12px}
.ftw-row{display:flex;align-items:center;gap:10px;min-width:0}
.ftw-row>label,.ftw-lab{font-size:11.5px;color:var(--fm-text-2,#475467);font-weight:600}
.ftw-row>label{flex:0 0 auto}
.ftw-grow{flex:1 1 auto}
.ftw-num,.ftw-select{appearance:none;-webkit-appearance:none;border:1px solid var(--fm-border,#d0d5dd);background:var(--fm-surface,#fff);color:inherit;border-radius:8px;height:30px;padding:0 8px;font:inherit;font-size:12px;min-width:0}
.ftw-select{padding-right:22px;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 11px) 13px,calc(100% - 7px) 13px;background-size:4px 4px;background-repeat:no-repeat}
.ftw-num{width:64px;text-align:right}
.ftw-margins{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.ftw-margins label{display:flex;flex-direction:column;gap:4px;font-size:10.5px;color:var(--fm-text-3,#667085);font-weight:600;white-space:nowrap}
.ftw-margins label i{font-size:9px;margin-left:2px;color:var(--primary-readable,#1570ef)}
.ftw-margins .ftw-num{width:100%}
.ftw-switch{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--fm-text,#101828);cursor:pointer}
.ftw-switch input{accent-color:var(--primary,#1570ef);width:15px;height:15px}
.ftw-design{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:10px;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);cursor:pointer;transition:border-color .15s}
.ftw-design.sel{border-color:var(--primary,#1570ef)}
.ftw-design .nm{font-weight:700;font-size:12px;flex:1 1 auto}
.ftw-design .sub{font-size:11px;color:var(--fm-text-3,#667085)}
.ftw-swatches{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.ftw-swatch{display:flex;align-items:center;gap:8px;font-size:12px;cursor:pointer}
.ftw-swatch input{appearance:none;-webkit-appearance:none;border:1px solid rgba(16,24,40,.15);width:26px;height:26px;border-radius:50%;padding:0;cursor:pointer;background:none}
.ftw-swatch input::-webkit-color-swatch-wrapper{padding:0}.ftw-swatch input::-webkit-color-swatch{border:0;border-radius:50%}.ftw-swatch input::-moz-color-swatch{border:0;border-radius:50%}
.ftw-styles{display:grid;grid-template-columns:minmax(58px,1fr) 78px 54px 58px 22px;gap:6px 6px;align-items:center}
.ftw-styles .nm{font-size:11.5px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ftw-styles .ftw-num{width:100%}
.ftw-styles .sw{width:18px;height:18px;border-radius:50%;border:1px solid rgba(16,24,40,.15);cursor:pointer;padding:0}
.ftw-note{font-size:11.5px;color:var(--fm-text-3,#667085)}
.ftw-closed{display:flex;align-items:center;justify-content:center;height:100%}
@media (prefers-reduced-motion: reduce){.ftw-gbody,.ftw-sheetwrap,.ftw-editor,.ftw-ghead .chev,.ftw-sheet{transition:none}}
`;
    document.head.appendChild(style);
  }

  // ---------------------------------------------------------------- preview
  function mountPreview(root, options = {}){
    styles();
    const s = options.store || store(options.orgId, options.themeId);
    const owns = !options.store;
    if (options.design) s.ui.design = designOf(options.design).id;
    let zoom = 0;
    let guides = true;
    let timer = 0;
    let handle = null;
    let shown = '';
    let destroyed = false;
    root.innerHTML = `<div class="ftw ftw-preview">
      <div class="ftw-pbar">
        <div class="ftw-seg" role="tablist" aria-label="${esc(L('theme_widgets_designs', 'Page designs'))}">${DESIGNS.map((design) => `<button type="button" role="tab" data-ftw-design="${design.id}">${design.id === 'default' ? '' : '<span class="dot"></span>'}${esc(design.short())}</button>`).join('')}</div>
        <div class="ftw-tools">
          <div class="ftw-set" role="group" aria-label="${esc(L('theme_widgets_orientation', 'Orientation'))}">
          <button type="button" class="ftw-icon" data-ftw-orient="portrait" title="${esc(L('theme_editor_portrait', 'Portrait'))}" aria-label="${esc(L('theme_editor_portrait', 'Portrait'))}"><i class="far fa-file"></i></button>
          <button type="button" class="ftw-icon" data-ftw-orient="landscape" title="${esc(L('theme_editor_landscape', 'Landscape'))}" aria-label="${esc(L('theme_editor_landscape', 'Landscape'))}"><i class="far fa-file fa-rotate-90"></i></button>
          </div>
          <div class="ftw-set" role="group" aria-label="${esc(L('theme_widgets_view', 'View'))}">
          <button type="button" class="ftw-icon" data-ftw-zoom="-1" title="${esc(L('theme_editor_zoom_out', 'Smaller pages'))}" aria-label="${esc(L('theme_editor_zoom_out', 'Smaller pages'))}"><i class="fas fa-minus"></i></button>
          <span class="ftw-zoom" data-ftw-zoom-label></span>
          <button type="button" class="ftw-icon" data-ftw-zoom="1" title="${esc(L('theme_editor_zoom_in', 'Larger pages'))}" aria-label="${esc(L('theme_editor_zoom_in', 'Larger pages'))}"><i class="fas fa-plus"></i></button>
          <button type="button" class="ftw-icon" data-ftw-zoom="0" title="${esc(L('theme_editor_zoom_fit', 'Fit pages to the panel'))}" aria-label="${esc(L('theme_editor_zoom_fit', 'Fit pages to the panel'))}"><i class="fas fa-expand"></i></button>
          <button type="button" class="ftw-icon on" data-ftw-guides title="${esc(L('theme_editor_guides', 'Show the margins'))}" aria-label="${esc(L('theme_editor_guides', 'Show the margins'))}"><i class="fas fa-border-none"></i></button>
          ${options.extraTools || ''}
          </div>
        </div>
      </div>
      <div class="ftw-stage" data-ftw-stage><div class="ftw-state">${esc(L('theme_widgets_loading', 'Loading the theme…'))}</div></div>
    </div>`;
    const $ = (sel) => root.querySelector(sel);
    const stage = $('[data-ftw-stage]');
    const sample = global.FMThemeSample?.document ? global.FMThemeSample.document(L) : null;

    function drawBar(){
      if (!s.def) return;
      for (const button of root.querySelectorAll('[data-ftw-design]')) {
        const design = designOf(button.dataset.ftwDesign);
        const own = design.role === '*' || !!ownDesign(s.def, design.role);
        button.classList.toggle('sel', s.ui.design === design.id);
        button.classList.toggle('off', !own);
        button.setAttribute('aria-selected', String(s.ui.design === design.id));
        button.title = design.role === '*' ? L('theme_widgets_default_tip', 'The design every page uses unless it has its own') : own ? L('theme_editor_variant_on', 'Has its own design') : L('theme_editor_variant_off', 'Uses the default design');
      }
      const orientation = layoutFor(s.def, designOf(s.ui.design).role).orientation;
      root.querySelectorAll('[data-ftw-orient]').forEach((button) => button.classList.toggle('on', button.dataset.ftwOrient === orientation));
    }
    function fitScale(size, captioned){
      const width = Math.max(120, stage.clientWidth - 8);
      const height = Math.max(120, stage.clientHeight - (captioned ? 24 : 0));
      return Math.max(0.15, Math.min(1.4, Math.min(width / (size.w_pt * 96 / 72), height / (size.h_pt * 96 / 72))));
    }
    /** Draws the page the chosen design draws; a new design slides in, a change to the same one swaps in place. */
    function draw(){
      timer = 0;
      if (destroyed || !s.def || !sample) { if (!sample && !destroyed) stage.innerHTML = `<div class="ftw-state">${esc(L('theme_editor_no_renderer', 'The document renderer is not loaded.'))}</div>`; return; }
      const M = global.FMDocModel;
      const R = global.FMDocRenderer;
      if (!M?.applyThemeLayout || !R?.render) { stage.innerHTML = `<div class="ftw-state">${esc(L('theme_editor_no_renderer', 'The document renderer is not loaded.'))}</div>`; return; }
      const design = designOf(s.ui.design);
      const role = global.FMThemeSample.pageFor(design.id);
      const index = Math.max(0, sample.pages.findIndex((page) => page.role === role));
      const laid = M.applyThemeLayout(sample, s.def);
      const laidPage = list(laid.pages)[index];
      const size = M.pagePaper ? M.pagePaper(laid, laidPage) : { w_pt: 612, h_pt: 792 };
      // The switcher names the page; a line under it only says when that page has no design of its own.
      const own = design.role === '*' || !!ownDesign(s.def, design.role);
      stage.dataset.fit = zoom > 0 ? 'no' : 'yes';
      const scale = zoom > 0 ? zoom : fitScale(size, !own);
      const label = $('[data-ftw-zoom-label]');
      if (label) label.textContent = `${Math.round(scale * 100)}%`;
      const wrap = document.createElement('div');
      wrap.className = 'ftw-sheetwrap';
      const sheet = document.createElement('div');
      sheet.className = 'ftw-sheet';
      sheet.style.width = `${size.w_pt * 96 / 72 * scale}px`;
      sheet.style.height = `${size.h_pt * 96 / 72 * scale}px`;
      const inner = document.createElement('div');
      inner.className = 'ftw-render';
      sheet.appendChild(inner);
      wrap.append(sheet);
      if (!own) {
        const caption = document.createElement('div');
        caption.className = 'ftw-caption';
        caption.textContent = L('theme_widgets_caption_uses_default', '{name} page · uses the default design', { name: design.label() });
        wrap.append(caption);
      }
      let next = null;
      try {
        next = R.render(inner, { document: Object.assign({}, sample, { pages: [sample.pages[index]] }), theme: clone(s.def), themeContext: object(options.themeContext), mode: 'static', widgetData: {}, scale });
      } catch (error) {
        inner.textContent = String(error?.message || error);
      }
      const margins = object(object(laidPage?.layout).margins_pt);
      if (guides && Object.keys(margins).length) {
        const guide = document.createElement('div');
        guide.className = 'ftw-guide';
        const k = 96 / 72 * scale;
        Object.assign(guide.style, { left: `${margins.left * k}px`, top: `${margins.top * k}px`, right: `${margins.right * k}px`, bottom: `${margins.bottom * k}px` });
        sheet.appendChild(guide);
      }
      // A page still sliding out goes at once (its timer ends its renderer): the one to replace is the one in place.
      stage.querySelectorAll('.ftw-sheetwrap:is(.leave-to-left,.leave-to-right)').forEach((leaving) => leaving.remove());
      const old = stage.querySelector('.ftw-sheetwrap');
      const oldHandle = handle;
      handle = next;
      const moving = shown && shown !== design.id && !reduced();
      const forward = DESIGNS.findIndex((d) => d.id === design.id) > DESIGNS.findIndex((d) => d.id === shown);
      stage.querySelector('.ftw-state')?.remove();
      if (moving) wrap.classList.add(forward ? 'enter-from-right' : 'enter-from-left');
      stage.appendChild(wrap);
      if (old) {
        if (moving) {
          old.classList.add(forward ? 'leave-to-left' : 'leave-to-right');
          setTimeout(() => { try { oldHandle?.destroy?.(); } catch (e) {} old.remove(); }, 280);
        } else { try { oldHandle?.destroy?.(); } catch (e) {} old.remove(); }
      }
      if (moving) requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.remove('enter-from-right', 'enter-from-left')));
      shown = design.id;
    }
    const schedule = (delay = 90) => { clearTimeout(timer); timer = setTimeout(draw, delay); };

    root.addEventListener('click', (event) => {
      const designButton = event.target.closest('[data-ftw-design]');
      if (designButton) { s.setDesign(designButton.dataset.ftwDesign); return; }
      const orient = event.target.closest('[data-ftw-orient]');
      if (orient && s.def) {
        const role = designOf(s.ui.design).role;
        s.change((def) => { const master = role === '*' ? ensureDefault(def) : (ownDesign(def, role) || enableVariant(def, role)); master.orientation = orient.dataset.ftwOrient; });
        return;
      }
      const zoomButton = event.target.closest('[data-ftw-zoom]');
      if (zoomButton && s.def) {
        const step = Number(zoomButton.dataset.ftwZoom);
        const current = Number(($('[data-ftw-zoom-label]')?.textContent || '100').replace('%', '')) / 100;
        zoom = step === 0 ? 0 : Math.max(0.15, Math.min(2, current * (step > 0 ? 1.2 : 1 / 1.2)));
        draw();
        return;
      }
      const guideButton = event.target.closest('[data-ftw-guides]');
      if (guideButton) { guides = !guides; guideButton.classList.toggle('on', guides); draw(); }
    });
    const off = s.subscribe((reason) => {
      if (reason === 'status') { drawBar(); return; }
      drawBar();
      schedule(reason === 'design' ? 0 : 90);
    });
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (!zoom && s.def) schedule(120); }) : null;
    resize?.observe(stage);
    s.ready.then(() => { if (!destroyed) { drawBar(); draw(); } }, () => { if (!destroyed) stage.innerHTML = `<div class="ftw-state">${esc(s.error || L('theme_widgets_load_failed', 'The theme could not be loaded.'))}</div>`; });
    return {
      store: s,
      ready: s.ready,
      setDesign: (id) => s.setDesign(id),
      destroy(){
        destroyed = true;
        clearTimeout(timer);
        off();
        resize?.disconnect();
        try { handle?.destroy?.(); } catch (e) {}
        root.innerHTML = '';
        if (owns) s.release();
      }
    };
  }

  // --------------------------------------------------------------- settings
  /**
   * The settings groups, as data: each has a summary for when it is closed and draws its own controls. `sig` is what it
   * shows, so a refresh redraws a group only when that changed and nobody is using it.
   */
  const GROUPS = [
    {
      id: 'designs', icon: 'fa-file', open: false,
      label: () => L('theme_editor_pages', 'Page designs'),
      tip: () => L('theme_editor_pages_tip', 'One default page design for every page; cover, pricing and signature pages can have their own design. Switch a variant off to use the default design for those pages.'),
      sig: (def, ui) => JSON.stringify([ui.design, DESIGNS.map((d) => !!ownDesign(def, d.role))]),
      summary: (def) => esc([DESIGNS[0].short(), ...DESIGNS.slice(1).filter((d) => ownDesign(def, d.role)).map((d) => d.short())].join(' · ')),
      render(def, ui){
        return DESIGNS.map((design) => {
          const own = design.role === '*' || !!ownDesign(def, design.role);
          return `<div class="ftw-design ${ui.design === design.id ? 'sel' : ''}" data-ftw-pick="${design.id}" title="${esc(design.role === '*' ? L('theme_widgets_default_tip', 'The design every page uses unless it has its own') : '')}">
            <div class="ftw-grow"><div class="nm">${esc(design.label())}</div><div class="sub">${esc(design.role === '*' ? L('theme_widgets_every_page', 'Every page') : own ? L('theme_editor_variant_on', 'Has its own design') : L('theme_editor_variant_off', 'Uses the default design'))}</div></div>
            ${design.role === '*' ? '' : `<label class="ftw-switch" title="${esc(L('theme_editor_variant_toggle', 'Own design for these pages'))}"><input type="checkbox" data-ftw-variant="${design.role}" ${own ? 'checked' : ''} aria-label="${esc(L('theme_editor_variant_toggle', 'Own design for these pages'))}"></label>`}
          </div>`;
        }).join('');
      },
      bind(body, s){
        body.querySelectorAll('[data-ftw-pick]').forEach((row) => row.addEventListener('click', (event) => { if (!event.target.closest('input,label')) s.setDesign(row.dataset.ftwPick); }));
        body.querySelectorAll('[data-ftw-variant]').forEach((input) => input.addEventListener('change', () => {
          const role = input.dataset.ftwVariant;
          s.change((def) => { if (input.checked) enableVariant(def, role); else { const master = variantMaster(def, role); if (master) master.enabled = false; } });
          s.setDesign(role);
        }));
      }
    },
    {
      id: 'layout', icon: 'fa-ruler-combined', open: true,
      label: () => L('theme_widgets_layout', 'Layout & margins'),
      tip: () => L('theme_editor_margins_tip', 'Page margins in points (72 pt = 1 inch). Content always stays inside them.'),
      sig: (def, ui) => { const role = designOf(ui.design).role; const own = ownDesign(def, role); return JSON.stringify([ui.design, !!own, own && { o: own.orientation, i: own.content_inset, l: own.layout }]); },
      summary: (def, ui) => { const layout = layoutFor(def, designOf(ui.design).role); return esc(`${layout.orientation === 'landscape' ? L('theme_editor_landscape', 'Landscape') : L('theme_editor_portrait', 'Portrait')} · ${marginsSummary(layout.margins)}`); },
      render(def, ui){
        const design = designOf(ui.design);
        const own = design.role === '*' || !!ownDesign(def, design.role);
        if (!own) {
          return `<p class="ftw-note">${esc(L('theme_widgets_uses_default', '{name} pages use the default page design.', { name: design.label() }))}</p>
            <button type="button" class="ftw-publish" data-ftw-own="${design.role}">${esc(L('theme_widgets_give_own', 'Give them their own design'))}</button>`;
        }
        const layout = layoutFor(def, design.role);
        const master = layout.master;
        const clear = object(master.layout).clear_artwork !== false;
        const gap = num(object(master.layout).artwork_gap_pt, 18);
        const claimed = layout.laid ? SIDES.filter((side) => num(layout.laid.margins?.[side], 0) > layout.margins[side] + 0.5) : [];
        const sideLabel = { top: L('theme_editor_top', 'Top'), right: L('theme_editor_right', 'Right'), bottom: L('theme_editor_bottom', 'Bottom'), left: L('theme_editor_left', 'Left') };
        return `<div class="ftw-lab">${esc(design.role === '*' ? L('theme_widgets_editing_default', 'Default page design') : L('theme_editor_variant_design', '{name} design', { name: design.label() }))}</div>
          <div class="ftw-orient"><span class="ftw-lab">${esc(L('theme_editor_orientation', 'Orientation'))}</span>
            <div class="ftw-seg"><button type="button" class="${layout.orientation === 'portrait' ? 'sel' : ''}" data-ftw-orient="portrait"><i class="far fa-file"></i>${esc(L('theme_editor_portrait', 'Portrait'))}</button><button type="button" class="${layout.orientation === 'landscape' ? 'sel' : ''}" data-ftw-orient="landscape"><i class="far fa-file fa-rotate-90"></i>${esc(L('theme_editor_landscape', 'Landscape'))}</button></div></div>
          <div class="ftw-margins" title="${esc(L('theme_widgets_margins_tip', 'Page margins in inches. Content always stays inside them.'))}">${SIDES.map((side) => `<label${claimed.includes(side) ? ` title="${esc(L('theme_widgets_claimed_tip', 'The artwork along this edge needs more room, so content starts further in.'))}"` : ''}><span>${esc(sideLabel[side])}${claimed.includes(side) ? '<i class="fas fa-circle-info"></i>' : ''}</span><input class="ftw-num" type="number" min="0" max="5.5" step="0.05" data-ftw-margin="${side}" value="${esc(Math.round(layout.margins[side] / 72 * 100) / 100)}"></label>`).join('')}</div>
          <label class="ftw-switch" title="${esc(L('theme_editor_clear_tip', 'Artwork along a page edge widens that margin so content never sits on it.'))}"><input type="checkbox" data-ftw-clear ${clear ? 'checked' : ''}>${esc(L('theme_editor_clear', 'Keep content clear of artwork'))}</label>
          ${clear ? `<div class="ftw-row" title="${esc(L('theme_widgets_gap_tip', 'Room left between the artwork and the content, in points.'))}"><label>${esc(L('theme_editor_gap', 'Gap from artwork'))}</label><span class="ftw-grow"></span><input class="ftw-num" type="number" min="0" max="200" step="1" data-ftw-gap value="${esc(gap)}"></div>` : ''}`;
      },
      bind(body, s){
        const role = () => designOf(s.ui.design).role;
        const target = (def) => role() === '*' ? ensureDefault(def) : (ownDesign(def, role()) || enableVariant(def, role()));
        body.querySelector('[data-ftw-own]')?.addEventListener('click', () => { const own = role(); s.change((def) => enableVariant(def, own)); });
        body.querySelectorAll('[data-ftw-orient]').forEach((button) => button.addEventListener('click', () => s.change((def) => { target(def).orientation = button.dataset.ftwOrient; })));
        body.querySelectorAll('[data-ftw-margin]').forEach((input) => input.addEventListener('change', () => s.change((def) => {
          const master = target(def);
          const inset = Object.fromEntries(SIDES.map((side) => [side, num(object(master.content_inset)[side], 72)]));
          inset[input.dataset.ftwMargin] = Math.max(0, Math.min(400, Math.round(num(input.value, 1) * 72 * 10) / 10));
          master.content_inset = inset;
        })));
        body.querySelector('[data-ftw-clear]')?.addEventListener('change', (event) => s.change((def) => { const master = target(def); master.layout = Object.assign({}, object(master.layout), { clear_artwork: event.target.checked }); }));
        body.querySelector('[data-ftw-gap]')?.addEventListener('change', (event) => s.change((def) => { const master = target(def); master.layout = Object.assign({}, object(master.layout), { artwork_gap_pt: Math.max(0, Math.min(200, num(event.target.value, 18))) }); }));
      }
    },
    {
      id: 'colors', icon: 'fa-droplet', open: true,
      label: () => L('theme_editor_colors', 'Colors'),
      tip: () => L('theme_editor_colors_tip', 'New themes start with the company colors; these belong to this theme.'),
      sig: (def) => JSON.stringify(object(object(def.tokens).colors)),
      summary: (def) => COLOR_TOKENS.map((token) => `<span class="ftw-cdot" style="background:${esc(hex(object(object(def.tokens).colors)[token.key], token.fallback))}" title="${esc(token.label())}"></span>`).join(''),
      render(def){
        const colors = object(object(def.tokens).colors);
        return `<div class="ftw-swatches">${COLOR_TOKENS.map((token) => `<label class="ftw-swatch"><input type="color" data-ftw-color="${token.key}" value="${esc(hex(colors[token.key], token.fallback))}">${esc(token.label())}</label>`).join('')}</div>`;
      },
      bind(body, s){
        body.querySelectorAll('[data-ftw-color]').forEach((input) => input.addEventListener('input', () => s.change((def) => {
          def.tokens = object(def.tokens);
          def.tokens.colors = Object.assign({}, object(def.tokens.colors), { [input.dataset.ftwColor]: input.value });
        })));
      }
    },
    {
      id: 'fonts', icon: 'fa-font', open: false,
      label: () => L('theme_editor_fonts', 'Fonts'),
      sig: (def) => JSON.stringify(object(object(def.tokens).fonts)),
      summary: (def) => { const fonts = object(object(def.tokens).fonts); return esc(`${fontName(fonts.display) || '—'} / ${fontName(fonts.body) || '—'}`); },
      render(def){
        const fonts = object(object(def.tokens).fonts);
        const select = (key) => {
          const current = fontName(fonts[key]);
          const names = FONTS.includes(current) || !current ? FONTS : [current, ...FONTS];
          return `<select class="ftw-select ftw-grow" data-ftw-font="${key}">${names.map((name) => `<option value="${esc(name)}" ${name === current ? 'selected' : ''} style="font-family:'${esc(name)}'">${esc(name)}</option>`).join('')}</select>`;
        };
        return `<div class="ftw-row"><label style="width:64px">${esc(L('theme_editor_font_display', 'Headings'))}</label>${select('display')}</div>
          <div class="ftw-row"><label style="width:64px">${esc(L('theme_editor_font_body', 'Body'))}</label>${select('body')}</div>`;
      },
      bind(body, s){
        body.querySelectorAll('[data-ftw-font]').forEach((select) => select.addEventListener('change', () => s.change((def) => {
          def.tokens = object(def.tokens);
          def.tokens.fonts = Object.assign({}, object(def.tokens.fonts), { [select.dataset.ftwFont]: `"${select.value}", "Helvetica Neue", Helvetica, Arial, sans-serif` });
        })));
      }
    },
    {
      id: 'text', icon: 'fa-paragraph', open: false,
      label: () => L('theme_editor_text_styles', 'Text styles'),
      sig: (def) => JSON.stringify([def.type_styles, object(object(def.tokens).spacing).gap_pt]),
      summary: (def) => { const h1 = styleOf(clone(def), 'h1'); const body = styleOf(clone(def), 'body'); return esc(`${L('theme_widgets_h1_short', 'H1')} ${num(h1.size_pt, 24)} · ${L('theme_widgets_body_short', 'Body')} ${num(body.size_pt, 11)}`); },
      render(def){
        const copy = clone(def);
        const rows = STYLE_ROWS.filter((row) => object(copy.type_styles)[row.key] || ['h1', 'h2', 'body'].includes(row.key));
        return `<div class="ftw-styles">${rows.map((row) => {
          const style = styleOf(copy, row.key);
          const family = clean(style.family) || 'var(--fm-body-font)';
          const color = clean(style.color) || 'var(--fm-text)';
          return `<span class="nm">${esc(row.label())}</span>
            <select class="ftw-select" data-ftw-style="${row.key}" data-prop="family" title="${esc(L('theme_editor_font', 'Font'))}"><option value="var(--fm-display-font)" ${family.includes('display') ? 'selected' : ''}>${esc(L('theme_editor_font_display', 'Headings'))}</option><option value="var(--fm-body-font)" ${family.includes('display') ? '' : 'selected'}>${esc(L('theme_editor_font_body', 'Body'))}</option></select>
            <input class="ftw-num" type="number" min="5" max="96" step="0.5" data-ftw-style="${row.key}" data-prop="size_pt" value="${esc(num(style.size_pt, 11))}" title="${esc(L('theme_editor_size', 'Size'))}">
            <select class="ftw-select" data-ftw-style="${row.key}" data-prop="weight" title="${esc(L('theme_editor_weight', 'Weight'))}">${[300, 400, 500, 600, 700, 800, 900].map((w) => `<option value="${w}" ${num(style.weight, 400) === w ? 'selected' : ''}>${w}</option>`).join('')}</select>
            <button type="button" class="sw" data-ftw-style-color="${row.key}" style="background:${esc(color)}" title="${esc(L('theme_editor_style_color', 'Color: click to cycle text, primary, accent, muted'))}"></button>`;
        }).join('')}</div>
        <div class="ftw-row" title="${esc(L('theme_widgets_spacing_tip', 'Space between paragraphs, tables and other blocks, in points.'))}"><label>${esc(L('theme_editor_spacing', 'Space between blocks'))}</label><span class="ftw-grow"></span><input class="ftw-num" type="number" min="0" max="80" step="1" data-ftw-spacing value="${esc(num(object(object(def.tokens).spacing).gap_pt, 12))}"></div>`;
      },
      bind(body, s){
        body.querySelectorAll('[data-ftw-style]').forEach((input) => input.addEventListener('change', () => s.change((def) => {
          const style = styleOf(def, input.dataset.ftwStyle);
          const prop = input.dataset.prop;
          style[prop] = prop === 'family' ? input.value : num(input.value, prop === 'weight' ? 400 : 11);
          if (!style.family) style.family = 'var(--fm-body-font)';
        })));
        body.querySelectorAll('[data-ftw-style-color]').forEach((button) => button.addEventListener('click', () => s.change((def) => {
          const style = styleOf(def, button.dataset.ftwStyleColor);
          style.color = STYLE_COLORS[(STYLE_COLORS.indexOf(clean(style.color)) + 1) % STYLE_COLORS.length];
        })));
        body.querySelector('[data-ftw-spacing]')?.addEventListener('change', (event) => s.change((def) => {
          def.tokens = object(def.tokens);
          def.tokens.spacing = Object.assign({}, object(def.tokens.spacing), { gap_pt: Math.max(0, num(event.target.value, 12)) });
        }));
      }
    }
  ];
  const GROUP_IDS = GROUPS.map((group) => group.id);

  function statusText(s){
    if (s.status === 'saving') return L('theme_widgets_saving', 'Saving…');
    if (s.status === 'unsaved') return L('theme_editor_unsaved', 'Unsaved changes');
    if (s.status === 'error') return s.error || L('theme_editor_save_failed', 'Not saved');
    if (s.status === 'published') return L('theme_editor_published', 'Published v{v}', { v: Number(s.theme?.current_version || 0) });
    if (s.status === 'loading') return '';
    return s.hasDraft ? L('theme_widgets_unpublished', 'Unpublished changes') : L('theme_widgets_up_to_date', 'Published');
  }

  function mountSettings(root, options = {}){
    styles();
    const s = options.store || store(options.orgId, options.themeId);
    const owns = !options.store;
    let shownGroups = words(options.groups).filter((id) => GROUP_IDS.includes(id));
    let openGroups = new Set(words(options.open).filter((id) => GROUP_IDS.includes(id)));
    const asked = shownGroups.length > 0;
    if (!openGroups.size) GROUPS.forEach((group) => { if (asked ? shownGroups.length === 1 || group.open : group.open) openGroups.add(group.id); });
    const sigs = new Map();
    let destroyed = false;
    const bar = options.bar !== false;
    root.innerHTML = `<div class="ftw ftw-settings">
      <div class="ftw-shead">
        <b data-ftw-name></b>
        ${bar ? '<span class="ftw-status" data-ftw-status></span>' : ''}
        ${bar ? `<button type="button" class="ftw-publish" data-ftw-publish hidden>${esc(L('theme_editor_publish', 'Publish'))}</button>` : ''}
        ${options.onClose ? `<button type="button" class="ftw-icon" data-ftw-close title="${esc(L('theme_widgets_close_settings', 'Close the settings'))}" aria-label="${esc(L('theme_widgets_close_settings', 'Close the settings'))}"><i class="fas fa-xmark"></i></button>` : ''}
      </div>
      <div class="ftw-groups" data-ftw-groups><div class="ftw-state">${esc(L('theme_widgets_loading', 'Loading the theme…'))}</div></div>
    </div>`;
    const $ = (sel) => root.querySelector(sel);
    const groupsHost = $('[data-ftw-groups]');
    const visible = () => GROUPS.filter((group) => !shownGroups.length || shownGroups.includes(group.id));

    function drawHead(){
      const name = $('[data-ftw-name]');
      // Where the opener shows the theme's name (the studio's bar), this is just the settings.
      if (name) name.textContent = bar ? clean(s.theme?.name) || L('theme_widgets_title', 'Theme settings') : L('theme_widgets_settings', 'Settings');
      const status = $('[data-ftw-status]');
      if (status) { status.textContent = statusText(s); status.className = `ftw-status ${s.status}`; status.title = s.status === 'error' ? s.error : ''; }
      const publish = $('[data-ftw-publish]');
      if (publish) { publish.hidden = !(s.hasDraft || s.status === 'unsaved'); publish.disabled = s.status === 'saving'; }
    }
    /** Builds the group list (when the groups shown change); each group's body is drawn by drawGroup. */
    function drawGroups(){
      sigs.clear();
      groupsHost.innerHTML = visible().map((group) => `<section class="ftw-group ${openGroups.has(group.id) ? 'open' : ''}" data-ftw-group="${group.id}">
        <button type="button" class="ftw-ghead" aria-expanded="${openGroups.has(group.id)}" ${group.tip ? `title="${esc(group.tip())}"` : ''}><i class="fas ${group.icon} gi"></i><span class="gl">${esc(group.label())}</span><span class="gs" data-ftw-summary></span><i class="fas fa-chevron-right chev"></i></button>
        <div class="ftw-gbody"><div><div class="ftw-gin" data-ftw-body></div></div></div>
      </section>`).join('');
      for (const group of visible()) drawGroup(group, true);
    }
    function drawGroup(group, force = false){
      const section = groupsHost.querySelector(`[data-ftw-group="${group.id}"]`);
      if (!section || !s.def) return;
      const summary = section.querySelector('[data-ftw-summary]');
      const nextSummary = group.summary(s.def, s.ui);
      if (summary && summary.innerHTML !== nextSummary) summary.innerHTML = nextSummary;
      const sig = group.sig(s.def, s.ui);
      if (!force && sigs.get(group.id) === sig) return;
      const body = section.querySelector('[data-ftw-body]');
      // Someone is typing or picking in this group (a field, a list, a color picker): leave it; it is drawn again once
      // they are done. A button they just pressed holds nothing back.
      const active = document.activeElement;
      if (!force && active && body.contains(active) && active.matches('input:not([type=checkbox]):not([type=radio]),select,textarea')) { body.dataset.stale = '1'; return; }
      sigs.set(group.id, sig);
      body.innerHTML = group.render(s.def, s.ui);
      delete body.dataset.stale;
      group.bind(body, s);
    }
    groupsHost.addEventListener('click', (event) => {
      const head = event.target.closest('.ftw-ghead');
      if (!head) return;
      const section = head.closest('[data-ftw-group]');
      const id = section.dataset.ftwGroup;
      const open = !openGroups.has(id);
      if (open) openGroups.add(id); else openGroups.delete(id);
      section.classList.toggle('open', open);
      head.setAttribute('aria-expanded', String(open));
    });
    groupsHost.addEventListener('focusout', () => setTimeout(() => {
      for (const body of groupsHost.querySelectorAll('[data-ftw-body][data-stale]')) {
        if (body.contains(document.activeElement)) continue;
        const group = GROUPS.find((g) => g.id === body.closest('[data-ftw-group]').dataset.ftwGroup);
        if (group) drawGroup(group, true);
      }
    }, 0));
    $('[data-ftw-publish]')?.addEventListener('click', () => s.publish());
    $('[data-ftw-close]')?.addEventListener('click', () => options.onClose?.());
    const off = s.subscribe((reason) => {
      drawHead();
      if (reason === 'status' || !s.def) return;
      for (const group of visible()) drawGroup(group);
    });
    s.ready.then(() => { if (!destroyed) { drawHead(); drawGroups(); } }, () => { if (!destroyed) { drawHead(); groupsHost.innerHTML = `<div class="ftw-state">${esc(s.error || L('theme_widgets_load_failed', 'The theme could not be loaded.'))}</div>`; } });
    return {
      store: s,
      ready: s.ready,
      /** Shows only some groups, or opens some (the assistant: "just the colors"). */
      focus({ groups, open } = {}){
        const nextShown = words(groups).filter((id) => GROUP_IDS.includes(id));
        const nextOpen = words(open).filter((id) => GROUP_IDS.includes(id));
        if (groups !== undefined) shownGroups = nextShown;
        if (nextOpen.length || nextShown.length) openGroups = new Set(nextOpen.length ? nextOpen : nextShown);
        if (s.def) drawGroups();
        const first = groupsHost.querySelector('.ftw-group.open');
        first?.scrollIntoView?.({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
      },
      destroy(){ destroyed = true; off(); root.innerHTML = ''; if (owns) s.release(); }
    };
  }

  // ------------------------------------------------------------ editor pair
  function mountEditor(root, options = {}){
    styles();
    const s = store(options.orgId, options.themeId);
    if (options.design) s.ui.design = designOf(options.design).id;
    root.innerHTML = `<div class="ftw-editwrap"><div class="ftw ftw-editor" data-settings="${options.settings === false ? 'closed' : 'open'}"><div class="ftw-main" data-ftw-main></div><div class="ftw-side" data-ftw-side></div></div></div>`;
    const frame = root.querySelector('.ftw-editor');
    const settingsButton = `<button type="button" class="ftw-icon" data-ftw-open-settings title="${esc(L('theme_widgets_open_settings', 'Settings'))}" aria-label="${esc(L('theme_widgets_open_settings', 'Settings'))}"><i class="fas fa-sliders"></i></button>`;
    const preview = mountPreview(root.querySelector('[data-ftw-main]'), { store: s, themeContext: options.themeContext, extraTools: settingsButton });
    const setOpen = (open) => {
      frame.dataset.settings = open ? 'open' : 'closed';
      root.querySelector('[data-ftw-open-settings]')?.classList.toggle('on', open);
    };
    const settings = mountSettings(root.querySelector('[data-ftw-side]'), { store: s, groups: options.groups, open: options.open, bar: options.bar, onClose: () => setOpen(false) });
    root.querySelector('[data-ftw-open-settings]')?.addEventListener('click', () => setOpen(frame.dataset.settings !== 'open'));
    setOpen(options.settings !== false);
    return {
      store: s,
      ready: s.ready,
      /** What the assistant asked for: a view (editor, preview, settings), groups to show or open, a page design. */
      focus({ view, groups, open, design } = {}){
        if (design) s.setDesign(design);
        if (view === 'preview') setOpen(false);
        else if (view || groups || open) setOpen(true);
        if (groups !== undefined || open !== undefined) settings.focus({ groups, open });
      },
      destroy(){ preview.destroy(); settings.destroy(); root.innerHTML = ''; s.release(); }
    };
  }

  // ------------------------------------------------------ platform widgets
  /** A widget opened without a theme (a dashboard): pick one of the company's themes. */
  function withTheme(root, data, config, reference, mountOne){
    styles();
    const orgId = reference?.target?.organizationId || global.__APP?.userOrgId;
    let current = null;
    const open = (themeId) => { current?.destroy(); current = mountOne(root, { orgId, themeId, ...config, theme_id: undefined }); };
    if (clean(config.theme_id)) open(clean(config.theme_id));
    else {
      const themes = list(data?.themes);
      root.innerHTML = `<div class="ftw"><div class="ftw-groups">${themes.length ? themes.map((theme) => `<button type="button" class="ftw-design" style="width:100%;margin-bottom:6px" data-ftw-theme="${esc(theme.id)}"><span class="nm">${esc(theme.name)}</span><span class="sub">${esc(theme.has_draft ? L('theme_widgets_unpublished', 'Unpublished changes') : '')}</span></button>`).join('') : `<div class="ftw-state">${esc(L('theme_widgets_none', 'There are no themes yet.'))}</div>`}</div></div>`;
      root.querySelectorAll('[data-ftw-theme]').forEach((button) => button.addEventListener('click', () => open(button.dataset.ftwTheme)));
    }
    return { destroy(){ current?.destroy(); root.innerHTML = ''; } };
  }
  function registerRenderers(){
    const widgets = global.FirstMateWidgets;
    if (!widgets?.attachRenderer) return false;
    widgets.attachRenderer('documents.theme_editor', '1', (root, { data, config, reference }) => withTheme(root, data, object(config), reference, (el, options) => mountEditor(el, options)));
    widgets.attachRenderer('documents.theme_preview', '1', (root, { data, config, reference }) => withTheme(root, data, object(config), reference, (el, options) => mountPreview(el, options)));
    widgets.attachRenderer('documents.theme_settings', '1', (root, { data, config, reference }) => withTheme(root, data, object(config), reference, (el, options) => mountSettings(el, options)));
    return true;
  }
  if (!registerRenderers()) global.addEventListener('load', registerRenderers, { once: true });

  global.FirstMateThemeWidgets = { mountEditor, mountPreview, mountSettings, store, GROUPS: GROUP_IDS, DESIGNS: DESIGNS.map((design) => design.id) };
})(window);
