/* libraries/platform-widgets/theme-widgets.js
 * The document theme widgets: a real page you click to change, the settings of what you clicked beside it, and the two
 * together (the theme editor).
 *
 * They are registered platform widgets (catalog.json: documents.theme_preview, documents.theme_settings,
 * documents.theme_editor), so the assistant opens them beside any conversation (document_theme_show), and the same
 * widgets are Template Studio's theme editor (the agentic flow theme_edit, studio.js), with the assistant beside them.
 * Every widget open on a theme shares one store per page: a change shows at once, is one step of undo, is saved as the
 * theme's draft (documents/theme-drafts.ts) a moment later, and every other page that has the theme open follows it
 * through the realtime topic documents.theme.<id>, as this page follows changes the assistant makes with
 * document_theme_change: each comes into view, glows once where the page changed, and is one step of undo.
 *
 *   FirstMateThemeWidgets.mountEditor(el, { orgId, themeId, groups?, open?, design?, settings?, bar? })
 *     -> { focus({ view?, groups?, open?, design? }), tools(host), store, destroy() }
 *   FirstMateThemeWidgets.mountPreview(el, { orgId, themeId, design? }) -> { store, destroy() }
 *   FirstMateThemeWidgets.mountSettings(el, { orgId, themeId, groups?, open?, bar? }) -> { focus(), store, destroy() }
 *   FirstMateThemeWidgets.head(store, { onPublished? }) -> { source, actions, tools } for FirstMateEditorFrame.head
 *   FirstMateThemeWidgets.store(orgId, themeId) -> the shared store
 *
 * What can be clicked is data (TARGETS: an icon, a name and its settings), and so are the pages (PAGES) and the list of
 * everything a theme sets (GROUPS, the names document_theme_show uses). bar: false leaves out the name, save state and
 * Publish (the studio has them in its header).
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
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const num = (value, fallback) => { const n = Number(value); return value !== '' && value !== null && Number.isFinite(n) ? n : fallback; };
  const words = (value) => (Array.isArray(value) ? value : clean(value).split(',')).map(clean).filter(Boolean);
  const reduced = () => global.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const editorFrame = () => Promise.resolve(global.FirstMateEditorFrame || global.FirstMateEmbeddableApps?.need('FirstMateEditorFrame')).then((value) => value || global.FirstMateEditorFrame || null, () => null);
  const EASE = 'cubic-bezier(.2,.8,.25,1)';
  const SIDES = ['top', 'right', 'bottom', 'left'];
  const PX = 96 / 72;
  const roleOf = (master) => clean(object(object(master).match).role) || '*';

  // ------------------------------------------------------------ what there is
  const DESIGNS = [
    { id: 'default', role: '*', label: () => L('theme_editor_default_page', 'Default page') },
    { id: 'cover', role: 'cover', label: () => L('theme_editor_variant_cover', 'Cover') },
    { id: 'pricing', role: 'pricing', label: () => L('theme_editor_variant_pricing', 'Pricing') },
    { id: 'signature', role: 'signature', label: () => L('theme_editor_variant_signature', 'Signature') }
  ];
  const designOf = (id) => DESIGNS.find((design) => design.id === id || design.role === id) || DESIGNS[0];
  /** The pages of the strip: a proposal (one per page design), an invoice and the top of a website. */
  const PAGES = [
    { id: 'cover', sample: 'document', design: 'cover', icon: 'fa-file-image', label: () => L('theme_editor_variant_cover', 'Cover') },
    { id: 'default', sample: 'document', design: 'default', icon: 'fa-file-lines', label: () => L('theme_widgets_page', 'Page') },
    { id: 'pricing', sample: 'document', design: 'pricing', icon: 'fa-file-invoice-dollar', label: () => L('theme_editor_variant_pricing', 'Pricing') },
    { id: 'signature', sample: 'document', design: 'signature', icon: 'fa-file-signature', label: () => L('theme_editor_variant_signature', 'Signature') },
    { id: 'invoice', sample: 'invoice', design: 'default', icon: 'fa-receipt', apart: true, label: () => L('theme_editor_sample_invoice', 'Invoice') },
    { id: 'website', sample: 'website', design: '', icon: 'fa-globe', apart: true, label: () => L('theme_editor_sample_website', 'Website') }
  ];
  const pageOf = (id) => PAGES.find((page) => page.id === id) || PAGES[1];
  const COLOR_TOKENS = [
    { key: 'primary', css: 'var(--fm-primary)', brand: 'primary', label: () => L('theme_editor_color_primary', 'Primary'), fallback: '#2563eb' },
    { key: 'accent', css: 'var(--fm-accent)', brand: 'secondary', label: () => L('theme_editor_color_accent', 'Accent'), fallback: '#bfdbfe' },
    { key: 'text', css: 'var(--fm-text)', label: () => L('theme_editor_color_text', 'Text'), fallback: '#111827' },
    { key: 'muted', css: 'var(--fm-color-muted)', label: () => L('theme_editor_color_muted', 'Muted'), fallback: '#667085' }
  ];
  const FONTS = ['Montserrat', 'Inter', 'Roboto', 'Open Sans', 'Lato', 'Poppins', 'Source Sans 3', 'Georgia', 'Merriweather', 'Playfair Display', 'Lora'];
  const FONT_ROLES = [
    { key: 'display', css: 'var(--fm-display-font)', label: () => L('theme_editor_font_display', 'Headings') },
    { key: 'body', css: 'var(--fm-body-font)', label: () => L('theme_editor_font_body', 'Body') }
  ];
  const WEIGHTS = [[300, 'light', 'Light'], [400, 'regular', 'Regular'], [500, 'medium', 'Medium'], [600, 'semibold', 'Semibold'], [700, 'bold', 'Bold'], [800, 'extrabold', 'Extra bold'], [900, 'black', 'Black']];
  const SIDE_WORDS = { top: () => L('theme_editor_top', 'Top'), right: () => L('theme_editor_right', 'Right'), bottom: () => L('theme_editor_bottom', 'Bottom'), left: () => L('theme_editor_left', 'Left') };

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
  /** The design a page is drawn in, which is what changing that page changes. */
  const designUsed = (def, role) => ownDesign(def, role) || ensureDefault(def);
  function enableVariant(def, role){
    let master = variantMaster(def, role);
    if (master) { master.enabled = true; return master; }
    master = Object.assign(clone(ensureDefault(def)), { id: `m_${role}_${Math.random().toString(36).slice(2, 7)}`, name: designOf(role).label(), match: { role }, enabled: true });
    def.page_masters.push(master);
    return master;
  }
  const fontName = (value) => clean(value).split(',')[0].replace(/["']/g, '').trim();
  const fontStack = (name) => `"${name}", "Helvetica Neue", Helvetica, Arial, sans-serif`;
  /** What a style looks like before the theme says anything about it. */
  const STYLE_DEFAULTS = { total: { family: 'var(--fm-display-font)', size_pt: 14, weight: 800, color: 'var(--fm-text)' }, h1: { family: 'var(--fm-display-font)', size_pt: 24, weight: 800 }, h2: { family: 'var(--fm-display-font)', size_pt: 16, weight: 700 } };
  const styleFont = (style) => Object.keys(object(object(style).font)).length ? style.font : object(style);
  const readStyle = (def, key) => ({ family: 'var(--fm-body-font)', size_pt: 11, weight: 400, color: 'var(--fm-text)', ...object(STYLE_DEFAULTS[key]), ...styleFont(object(def.type_styles)[key]) });
  function writeStyle(def, key, change){
    def.type_styles = object(def.type_styles);
    const style = def.type_styles[key] = object(def.type_styles[key]);
    if (!Object.keys(styleFont(style)).length) Object.assign(style, readStyle(def, key));
    Object.assign(styleFont(style), change);
  }
  const roleFont = (family) => FONT_ROLES.find((role) => clean(family) === role.css) || null;
  const tokensOf = (def, kind) => object(object(def.tokens)[kind]);
  function writeToken(def, kind, key, value){
    def.tokens = object(def.tokens);
    const next = { ...object(def.tokens[kind]) };
    if (value === null) delete next[key]; else next[key] = value;
    def.tokens[kind] = next;
  }
  const inches = (pt) => Math.round(num(pt, 0) / 72 * 100) / 100;
  const inchWords = (pt) => L('theme_widgets_inches', '{n} in', { n: inches(pt) });
  /** The margins and artwork a page of a role gets (FMDocModel.themePageLayout), and the design they come from. */
  function layoutFor(def, role){
    const copy = clone(def), master = designUsed(copy, role), inset = object(master.content_inset);
    const laid = global.FMDocModel?.themePageLayout ? global.FMDocModel.themePageLayout(def, { role: role === '*' ? 'body' : role }, null) : null;
    return { master, own: Object.fromEntries(SIDES.map((side) => [side, num(inset[side], 72)])), margins: laid?.margins || inset, claims: laid?.claims || {}, chrome: list(laid?.chrome), orientation: clean(master.orientation) || clean(laid?.orientation) || 'portrait' };
  }
  const artworkOf = (master) => list(object(master).chrome).filter((node) => node && node.type);
  const pieceColor = (node) => clean(object(object(node.style).fill).color || object(object(node.style).stroke).color);
  /** Which edges of its page a piece of artwork sits on. */
  const pieceAt = (node, side) => { const frame = object(node.frame), y = num(frame.y, 0), h = num(frame.h, 0); return side === 'top' ? y <= 1 && h < 700 : y + h >= 791 && h < 700; };

  // ------------------------------------------------------------------ store
  const STORES = new Map();
  function api(){ return global.DocumentsAPI?.themes; }
  const HISTORY = 100;

  /** One store per organization and theme on this page, shared by every widget open on it. */
  function store(orgId, themeId){
    const key = `${orgId}:${themeId}`;
    let entry = STORES.get(key);
    if (entry) { entry.refs += 1; return entry; }
    const listeners = new Set();
    let timer = 0;
    let saving = null;
    let missed = false;
    let unsubscribe = () => {};
    // Not reached: it tries again by itself (libraries/editor-frame). A refusal waits for a change.
    let again = null;
    let past = [], future = [], last = { key: '', at: 0 };
    const snapshot = () => ({ def: entry.def, brand: entry.brand?.value ? { primary: entry.brand.value.primary, secondary: entry.brand.value.secondary } : null });
    function remember(step = snapshot()){ past.push(step); if (past.length > HISTORY) past.shift(); future = []; }
    /** A change made elsewhere: one step of undo, and all the assistant saves for one request is one. */
    function rememberOther(step){
      const turn = global.FirstMateEditorFrame?.turn?.() || '';
      if (!turn || last.key !== turn) remember(step);
      last = { key: turn, at: 0 };
    }
    entry = {
      refs: 1, orgId, themeId,
      theme: null, def: null, published: null, hasDraft: false,
      brand: null,                // the company's own colors and logo (libraries/brand-kit), which themes and websites follow
      status: 'loading',          // loading | saved | unsaved | saving | retrying | error | published
      error: '',
      ui: { page: 'default', design: 'default' },  // the page on show, and the page design it is drawn in
      ready: null,
      subscribe(fn){ listeners.add(fn); return () => listeners.delete(fn); },
      emit(reason, detail){ for (const fn of [...listeners]) { try { fn(reason, detail); } catch (error) { console.warn('[theme-widgets]', error); } } },
      /** A change from this page: applied at once, one step of undo, saved as the draft a moment later. The same `key` again soon after (a drag, a color being picked) is the same step. */
      change(mutate, { key = '', gesture = false } = {}){
        if (!entry.def) return;
        const next = clone(entry.def);
        mutate(next);
        ensureDefault(next);
        if (same(next, entry.def)) return;
        const now = Date.now();
        if (!key || last.key !== key || (!gesture && now - last.at > 1500)) remember();
        last = { key, at: now };
        put(next, 'local');
      },
      /** A change to the company's own colors, from the website page: the same undo. */
      changeBrand(patch, { key = '' } = {}){
        if (!entry.brand?.value) return;
        const now = Date.now();
        if (last.key !== key || now - last.at > 1500) remember();
        last = { key, at: now };
        entry.brand.change(patch);
      },
      canUndo: () => past.length > 0,
      canRedo: () => future.length > 0,
      undo(){ step(past, future); },
      redo(){ step(future, past); },
      setPage(id){
        const page = pageOf(id);
        if (page.id === entry.ui.page) return;
        entry.ui.page = page.id;
        entry.ui.design = page.design || 'default';
        entry.emit('page');
      },
      setDesign(id){ entry.setPage(designOf(id).id); },
      retry(){ if (saving) return saving; clearTimeout(timer); return save(); },
      flush(){ if (!timer) return saving || Promise.resolve(); clearTimeout(timer); return save(); },
      async publish(){
        await entry.flush();
        entry.status = 'saving';
        entry.emit('status');
        try {
          const res = await api().publishDraft(orgId, themeId);
          apply(res);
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
        remember();
        apply(res);
        entry.status = 'saved';
        entry.emit('remote');
      },
      release(){
        entry.refs -= 1;
        if (entry.refs > 0) return;
        STORES.delete(key);
        unsubscribe();
        entry.brand?.release();
        const unsaved = timer || entry.status === 'retrying';
        clearTimeout(timer);
        again?.destroy();
        if (unsaved) save();
      }
    };
    function put(next, reason, detail){
      entry.def = next;
      entry.status = 'unsaved';
      entry.emit(reason, detail);
      clearTimeout(timer);
      timer = setTimeout(save, 600);
    }
    function step(from, to){
      if (!from.length || !entry.def) return;
      const was = snapshot(), next = from.pop();
      to.push(was);
      last = { key: '', at: 0 };
      const { primary, secondary } = object(next.brand);
      const brand = primary && (primary !== was.brand?.primary || secondary !== was.brand?.secondary);
      if (brand) { entry.setPage('website'); entry.brand.change({ primary, secondary }); }
      if (!same(next.def, was.def)) put(next.def, 'remote', { before: was.def });
      else entry.emit('status');
    }
    function apply(res){
      const body = object(res);
      entry.theme = object(body.theme);
      entry.hasDraft = !!body.has_draft;
      entry.published = body.published || null;
      entry.def = clone(object(body.definition));
      ensureDefault(entry.def);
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
          entry.hasDraft = true;
          entry.theme = object(object(res).theme);
          entry.error = '';
          again?.ok();
          // Newer local changes stay; only the status says what was saved.
          entry.status = timer || JSON.stringify(entry.def) !== text ? 'unsaved' : 'saved';
        } catch (error) {
          again ||= (await editorFrame())?.retrier(() => entry.retry()) || null;
          entry.status = again?.failed(error) ? 'retrying' : 'error';
          const problems = list(object(error?.data).details?.errors || object(error?.data).errors);
          entry.error = problems[0] || clean(error?.message) || L('theme_editor_save_failed', 'Not saved');
        } finally {
          saving = null;
          entry.emit('status');
          if (missed && !timer) { missed = false; void follow(); }
        }
      })();
      return saving;
    }
    /** Someone else changed the theme (another page, the assistant): one step of undo here, shown where it changed. */
    async function follow(){
      if (timer || saving) { missed = true; return; }
      try {
        const res = await api().editing(orgId, themeId);
        if (timer || saving) { missed = true; return; }
        const next = clone(object(object(res).definition));
        ensureDefault(next);
        entry.theme = object(object(res).theme);
        entry.hasDraft = !!object(res).has_draft;
        entry.published = object(res).published || null;
        if (!same(entry.def, next)) {
          const before = entry.def;
          rememberOther();
          entry.def = next;
          entry.status = 'saved';
          entry.emit('remote', { before });
        } else entry.emit('status');
      } catch (error) { /* the next event reads it again */ }
    }
    entry.ready = (async () => {
      if (!api()?.editing) throw new Error(L('theme_widgets_unavailable', 'Themes are not available here.'));
      const res = await api().editing(orgId, themeId), kit = global.PlatformBrandKit;
      apply(res);
      // Themes take the company's colors from its brand: without them the page would be drawn in stock colors.
      entry.brand = kit?.model?.(orgId, clean(global.Portal?.cfg?.userBranchId || global.__APP?.userBranchId) || 'default') || null;
      await entry.brand?.ready.catch(() => {});
      if (entry.refs < 1) { entry.brand?.release(); return; }
      let wore = snapshot().brand;
      entry.brand?.subscribe((reason) => {
        if (reason === 'status' || reason === 'logos') return;
        // Changed by the assistant or on another page: one step of undo here too.
        const now = snapshot().brand;
        if (reason === 'remote' && !same(now, wore)) rememberOther({ def: entry.def, brand: wore });
        wore = now;
        entry.emit('brand');
      });
      entry.status = 'saved';
      entry.emit('loaded');
      if (global.PlatformRealtime?.subscribe) unsubscribe = global.PlatformRealtime.subscribe(orgId, `documents.theme.${themeId}`, () => follow(), { onResync: () => follow() });
    })();
    entry.ready.catch((error) => { entry.status = 'error'; entry.error = clean(error?.message) || L('theme_widgets_load_failed', 'The theme could not be loaded.'); entry.emit('status'); });
    STORES.set(key, entry);
    return entry;
  }
  const contextOf = (s, options) => ({ ...object(options?.themeContext), branding: object(options?.themeContext).branding || s.brand?.branding || {} });

  /** What differs between two definitions, as the settings a person knows (TARGETS), and the page design it is on. */
  function changesBetween(before, after){
    const out = [];
    const add = (target, design = '') => { if (!out.some((change) => change.target === target && change.design === design)) out.push({ target, design }); };
    const keys = (a, b) => [...new Set([...Object.keys(object(a)), ...Object.keys(object(b))])].filter((name) => !same(object(a)[name], object(b)[name]));
    for (const name of keys(before.type_styles, after.type_styles)) if (TARGETS[name]) add(name);
    for (const name of keys(tokensOf(before, 'colors'), tokensOf(after, 'colors'))) add(/^table_/.test(name) ? 'table' : 'colors');
    if (keys(tokensOf(before, 'fonts'), tokensOf(after, 'fonts')).length) add('fonts');
    if (keys(tokensOf(before, 'spacing'), tokensOf(after, 'spacing')).length) add('body');
    for (const design of DESIGNS) {
      const a = object(ownDesign(before, design.role)), b = object(ownDesign(after, design.role));
      if (same(a, b)) continue;
      if (!a.id !== !b.id || !same(a.orientation, b.orientation)) add('page', design.id);
      if (!same(a.content_inset, b.content_inset) || !same(a.layout, b.layout)) add('margins', design.id);
      if (!same(a.chrome, b.chrome) || !same(a.header, b.header) || !same(a.footer, b.footer)) add('artwork', design.id);
    }
    return out;
  }

  // --------------------------------------------------------------- controls
  // Every control writes through one name (data-set), so the page's drags, the tray and undo share the same setters.
  const icon = (name) => `<i class="fas ${name}" aria-hidden="true"></i>`;
  const row = (label, control, extra = '') => `<div class="ftw-row"${extra}><span class="ftw-lab">${esc(label)}</span>${control}</div>`;
  const stepper = (set, value, { min, max, step, unit = '', label }) => `<span class="ftw-step"><button type="button" data-step="-1" aria-label="${esc(L('theme_widgets_less', 'Less'))}">${icon('fa-minus')}</button><input type="number" inputmode="decimal" data-set="${set}" min="${min}" max="${max}" step="${step}" value="${esc(value)}" aria-label="${esc(label)}">${unit ? `<em>${esc(unit)}</em>` : ''}<button type="button" data-step="1" aria-label="${esc(L('theme_widgets_more', 'More'))}">${icon('fa-plus')}</button></span>`;
  const select = (set, options, value, label) => `<select class="ftw-select" data-set="${set}" aria-label="${esc(label)}">${options.map(([id, text, style]) => `<option value="${esc(id)}"${String(id) === String(value) ? ' selected' : ''}${style ? ` style="${esc(style)}"` : ''}>${esc(text)}</option>`).join('')}</select>`;
  const segments = (set, options, value, label) => `<span class="ftw-seg" role="radiogroup" aria-label="${esc(label)}">${options.map(([id, text, look]) => `<button type="button" role="radio" data-set="${set}" data-value="${esc(id)}" aria-checked="${String(id === value)}">${look ? icon(look) : ''}<span>${esc(text)}</span></button>`).join('')}</span>`;
  const toggle = (set, on, label) => `<label class="ftw-switch"><span>${esc(label)}</span><input type="checkbox" role="switch" data-set="${set}"${on ? ' checked' : ''}><i aria-hidden="true"></i></label>`;
  const fontOptions = (current) => (FONTS.includes(current) || !current ? FONTS : [current, ...FONTS]).map((name) => [name, name, `font-family:'${name}'`]);
  let pixel = null;
  /** Any CSS color as #rrggbb, for a color field. */
  function toHex(css, fallback = '#111827'){
    const text = clean(css);
    if (/^#[0-9a-f]{6}$/i.test(text)) return text;
    if (!text) return fallback;
    pixel ||= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    if (!pixel) return fallback;
    pixel.clearRect(0, 0, 1, 1); pixel.fillStyle = fallback; pixel.fillStyle = text; pixel.fillRect(0, 0, 1, 1);
    return `#${[...pixel.getImageData(0, 0, 1, 1).data].slice(0, 3).map((part) => part.toString(16).padStart(2, '0')).join('')}`;
  }
  /** The theme's values as a page draws them, and any color written in them as #rrggbb. */
  function paint(def, context){
    const vars = global.FMDocModel?.resolveThemeTokens?.(def, context) || {};
    const flat = (value, depth = 0) => depth > 4 ? value : clean(value).replace(/var\((--[a-z0-9-]+)\)/gi, (_, name) => flat(vars[name] || '', depth + 1));
    return { vars, hex: (value, fallback) => toHex(flat(value), fallback) };
  }
  const customColor = (set, value, label, on = false) => `<label class="ftw-dot is-custom${on ? ' is-on' : ''}" title="${esc(label)}" style="--c:${esc(value)}"><input type="color" data-set="${set}" value="${esc(value)}" aria-label="${esc(label)}">${icon('fa-eye-dropper')}</label>`;
  /** The theme's own colors, then any other. first: choices before them ([value, name, css or '']). */
  function swatches(set, value, look, { first = [], fallback } = {}){
    const now = clean(value), known = [...first.map(([id]) => id), ...COLOR_TOKENS.map((token) => token.css)];
    const dot = (id, name, css, glyph = '') => `<button type="button" class="ftw-dot${now === id ? ' is-on' : ''}${css ? '' : ' is-none'}" data-set="${set}" data-value="${esc(id)}" aria-pressed="${now === id}" title="${esc(name)}" aria-label="${esc(name)}" style="--c:${esc(css || 'transparent')}">${glyph}</button>`;
    return `<span class="ftw-dots">${first.map(([id, name, css, glyph]) => dot(id, name, css, glyph ? icon(glyph) : '')).join('')}${COLOR_TOKENS.map((token) => dot(token.css, token.label(), look.hex(token.css, token.fallback))).join('')}${customColor(set, look.hex(now, fallback || '#111827'), L('theme_widgets_color_other', 'Another color'), !known.includes(now))}</span>`;
  }

  /** What each control changes: name -> (definition, value, argument, page design role). */
  const SETTERS = {
    'color': (def, value, key) => {
      if (value === 'brand') { const token = COLOR_TOKENS.find((one) => one.key === key); writeToken(def, 'colors', key, { from: `org.branding.colors.${token.brand}`, fallback: token.fallback }); }
      else writeToken(def, 'colors', key, value || null);
    },
    'font': (def, value, key) => writeToken(def, 'fonts', key, fontStack(value)),
    // A style drawn in the theme's heading or body font changes that font, so everything in it stays alike.
    'stylefont': (def, value, key) => { const role = roleFont(readStyle(def, key).family); if (role) writeToken(def, 'fonts', role.key, fontStack(value)); else writeStyle(def, key, { family: fontStack(value) }); },
    'family': (def, value, key) => writeStyle(def, key, { family: value }),
    'size': (def, value, key) => writeStyle(def, key, { size_pt: Math.max(5, Math.min(96, num(value, 11))) }),
    'weight': (def, value, key) => writeStyle(def, key, { weight: num(value, 400) }),
    'ink': (def, value, key) => writeStyle(def, key, { color: value }),
    'spacing': (def, value) => writeToken(def, 'spacing', 'gap_pt', Math.max(0, Math.min(80, num(value, 12)))),
    'margin': (def, value, side, role) => { const master = designUsed(def, role); master.content_inset = { ...Object.fromEntries(SIDES.map((one) => [one, num(object(master.content_inset)[one], 72)])), [side]: Math.max(0, Math.min(400, Math.round(num(value, 1) * 720) / 10)) }; },
    'clear': (def, value, _key, role) => { const master = designUsed(def, role); master.layout = { ...object(master.layout), clear_artwork: !!value }; },
    'gap': (def, value, _key, role) => { const master = designUsed(def, role); master.layout = { ...object(master.layout), artwork_gap_pt: Math.max(0, Math.min(200, Math.round(num(value, 0.25) * 72))) }; },
    'orientation': (def, value, _key, role) => { designUsed(def, role).orientation = value; },
    'own': (def, value, key) => { if (value) enableVariant(def, key); else { const master = variantMaster(def, key); if (master) master.enabled = false; } },
    'piece': (def, value, id, role) => { const node = artworkOf(designUsed(def, role)).find((one) => one.id === id); if (node) node.style = { ...object(node.style), fill: { type: 'solid', color: value } }; },
    'shown': (def, value, id, role) => { const node = artworkOf(designUsed(def, role)).find((one) => one.id === id); if (node) node.visible = !!value; }
  };

  const marginStep = (side, layout) => stepper(`margin:${side}`, inches(layout.own[side]), { min: 0, max: 5.5, step: 0.05, unit: L('theme_widgets_inch', 'in'), label: SIDE_WORDS[side]() });
  const marginRow = (side, layout) => row(SIDE_WORDS[side](), marginStep(side, layout));
  const clearRows = (layout) => {
    if (!artworkOf(layout.master).length) return '';
    const on = object(layout.master.layout).clear_artwork !== false;
    return toggle('clear', on, L('theme_editor_clear', 'Keep content clear of artwork')) + (on ? row(L('theme_editor_gap', 'Gap from artwork'), stepper('gap', inches(num(object(layout.master.layout).artwork_gap_pt, 18)), { min: 0, max: 2.75, step: 0.05, unit: L('theme_widgets_inch', 'in'), label: L('theme_editor_gap', 'Gap from artwork') })) : '');
  };
  function pieces(layout, look, at, picked){
    const found = artworkOf(layout.master).filter((node) => !at || pieceAt(node, at));
    return found.map((node, index) => `<div class="ftw-piece${picked === node.id ? ' is-on' : ''}"><div class="ftw-row"><span class="ftw-lab">${esc(clean(node.name) || L('theme_widgets_shape', 'Shape {n}', { n: index + 1 }))}</span><label class="ftw-eye" title="${esc(node.visible === false ? L('theme_widgets_show', 'Show') : L('theme_widgets_hide', 'Hide'))}"><input type="checkbox" data-set="shown:${esc(node.id)}"${node.visible === false ? '' : ' checked'} aria-label="${esc(L('theme_widgets_show', 'Show'))}">${icon(node.visible === false ? 'fa-eye-slash' : 'fa-eye')}</label></div>${node.type === 'shape' && node.visible !== false ? swatches(`piece:${node.id}`, pieceColor(node), look) : ''}</div>`).join('');
  }
  const styleTarget = (name, look, label) => ({
    icon: look, label, group: 'text',
    summary: (def) => { const style = readStyle(def, name); return `${num(style.size_pt, 11)}`; },
    body: (def, view) => {
      const style = readStyle(def, name), role = roleFont(style.family), current = fontName(role ? view.look.vars[role.key === 'display' ? '--fm-font-display' : '--fm-font-body'] : style.family);
      return row(L('theme_editor_font', 'Font'), select(`stylefont:${name}`, fontOptions(current), current, L('theme_editor_font', 'Font')))
        + segments(`family:${name}`, FONT_ROLES.map((one) => [one.css, one.label()]), role?.css, L('theme_editor_font', 'Font'))
        + row(L('theme_editor_size', 'Size'), stepper(`size:${name}`, num(style.size_pt, 11), { min: 5, max: 96, step: 0.5, unit: 'pt', label: L('theme_editor_size', 'Size') }))
        + row(L('theme_editor_weight', 'Weight'), select(`weight:${name}`, WEIGHTS.map(([value, id, text]) => [value, L(`theme_widgets_weight_${id}`, text)]), num(style.weight, 400), L('theme_editor_weight', 'Weight')))
        + row(L('theme_widgets_color', 'Color'), swatches(`ink:${name}`, style.color, view.look))
        + (name === 'body' ? row(L('theme_editor_spacing', 'Space between blocks'), stepper('spacing', num(tokensOf(def, 'spacing').gap_pt, 12), { min: 0, max: 80, step: 1, unit: 'pt', label: L('theme_editor_spacing', 'Space between blocks') })) : '');
    }
  });

  /**
   * What a person can click on a page, and what it opens: its settings, drawn from the theme (`view`: the page design's
   * role and layout, the colors as drawn, what exactly was clicked).
   */
  const TARGETS = {
    h1: styleTarget('h1', 'fa-heading', () => L('theme_editor_style_h1', 'Heading 1')),
    h2: styleTarget('h2', 'fa-heading', () => L('theme_editor_style_h2', 'Heading 2')),
    body: styleTarget('body', 'fa-paragraph', () => L('theme_editor_style_body', 'Body')),
    caption: styleTarget('caption', 'fa-closed-captioning', () => L('theme_editor_style_caption', 'Caption')),
    legal: styleTarget('legal', 'fa-scale-balanced', () => L('theme_editor_style_legal', 'Legal')),
    total: styleTarget('total', 'fa-calculator', () => L('theme_editor_sample_total', 'Total')),
    table: {
      icon: 'fa-table', group: 'table', label: () => L('theme_widgets_table', 'Tables'),
      swatch: (def, view) => view.look.vars['--fm-color-table-header'] ? view.look.hex('var(--fm-color-table-header)') : '',
      body: (def, view) => {
        const colors = tokensOf(def, 'colors'), fill = clean(colors.table_header);
        return row(L('theme_widgets_table_header', 'Header'), swatches('color:table_header', fill, view.look, { first: [['', L('theme_widgets_as_template', 'As in the template'), '', 'fa-ban']], fallback: view.look.hex('var(--fm-primary)') }))
          + (fill ? row(L('theme_widgets_table_words', 'Header words'), swatches('color:table_header_text', clean(colors.table_header_text), view.look, { first: [['', L('theme_widgets_auto', 'Automatic'), '', 'fa-wand-magic-sparkles'], ['#ffffff', L('theme_widgets_white', 'White'), '#ffffff']], fallback: view.look.vars['--fm-color-table-header-text'] })) : '');
      }
    },
    page: {
      icon: 'fa-file', group: 'layout', label: () => L('theme_widgets_page', 'Page'),
      summary: (def, view) => view.layout.orientation === 'landscape' ? L('theme_editor_landscape', 'Landscape') : L('theme_editor_portrait', 'Portrait'),
      body: (def, view) => (view.role === '*' ? '' : toggle(`own:${view.role}`, !!ownDesign(def, view.role), L('theme_widgets_own_design', 'Its own design')))
        + segments('orientation', [['portrait', L('theme_editor_portrait', 'Portrait'), 'fa-file'], ['landscape', L('theme_editor_landscape', 'Landscape'), 'fa-image']], view.layout.orientation, L('theme_editor_orientation', 'Orientation'))
    },
    margins: {
      icon: 'fa-ruler-combined', group: 'layout', label: () => L('theme_widgets_margins', 'Margins'),
      summary: (def, view) => { const sides = SIDES.map((side) => inches(view.layout.own[side])); return sides.every((side) => side === sides[0]) ? inchWords(view.layout.own.top) : ''; },
      body: (def, view) => SIDES.map((side) => marginRow(side, view.layout)).join('') + clearRows(view.layout)
    },
    header: { icon: 'fa-window-maximize', label: () => L('theme_widgets_header', 'Header'), body: (def, view) => row(L('theme_widgets_margin', 'Margin'), marginStep('top', view.layout)) + pieces(view.layout, view.look, 'top') },
    footer: { icon: 'fa-window-minimize', label: () => L('theme_widgets_footer', 'Footer'), body: (def, view) => row(L('theme_widgets_margin', 'Margin'), marginStep('bottom', view.layout)) + pieces(view.layout, view.look, 'bottom') },
    artwork: {
      icon: 'fa-shapes', group: 'layout', label: () => L('theme_widgets_artwork', 'Artwork'),
      when: (def, view) => artworkOf(view.layout.master).length > 0,
      body: (def, view) => pieces(view.layout, view.look, '', view.at) + clearRows(view.layout)
    },
    colors: {
      icon: 'fa-droplet', group: 'colors', label: () => L('theme_editor_colors', 'Colors'),
      dots: (def, view) => COLOR_TOKENS.map((token) => view.look.hex(token.css, token.fallback)),
      body: (def, view) => COLOR_TOKENS.map((token) => {
        const value = tokensOf(def, 'colors')[token.key], follows = !!object(value).from, now = view.look.hex(token.css, token.fallback);
        return `<div class="ftw-row"><label class="ftw-color">${customColor(`color:${token.key}`, now, token.label())}<span>${esc(token.label())}</span></label>${token.brand ? `<button type="button" class="ftw-link" data-set="color:${token.key}" data-value="${follows ? esc(now) : 'brand'}" aria-pressed="${follows}" title="${esc(L('theme_widgets_follow_brand', 'Follow the brand'))}">${icon('fa-link')}<span>${esc(L('theme_widgets_brand', 'Brand'))}</span></button>` : ''}</div>`;
      }).join('')
    },
    fonts: {
      icon: 'fa-font', group: 'fonts', label: () => L('theme_editor_fonts', 'Fonts'),
      summary: (def) => [...new Set(FONT_ROLES.map((role) => fontName(tokensOf(def, 'fonts')[role.key])).filter(Boolean))].join(' · '),
      body: (def) => FONT_ROLES.map((role) => { const current = fontName(tokensOf(def, 'fonts')[role.key]); return row(role.label(), select(`font:${role.key}`, fontOptions(current), current, role.label())); }).join('')
    },
    // Websites follow the company's brand and no theme, so what is clicked there is the brand itself.
    brand: {
      icon: 'fa-swatchbook', label: () => L('theme_widgets_brand', 'Brand'),
      body: (def, view) => ['primary', 'secondary'].map((name, index) => `<div class="ftw-row"><label class="ftw-color">${customColor(`brand:${name}`, clean(view.brand?.[name]) || '#111827', index ? L('theme_editor_color_secondary', 'Secondary') : L('theme_editor_color_primary', 'Primary'))}<span>${esc(index ? L('theme_editor_color_secondary', 'Secondary') : L('theme_editor_color_primary', 'Primary'))}</span></label></div>`).join('')
    }
  };
  /** Everything a theme sets, as the list the tray opens on (and the names document_theme_show asks for). */
  const GROUPS = [
    { id: 'designs', targets: [] },
    { id: 'layout', targets: ['page', 'margins', 'artwork'] },
    { id: 'colors', targets: ['colors'] },
    { id: 'fonts', targets: ['fonts'] },
    { id: 'text', targets: ['h1', 'h2', 'body', 'caption', 'legal', 'total'] },
    { id: 'table', targets: ['table'] }
  ];
  const GROUP_IDS = GROUPS.map((group) => group.id);

  /** Whether a page draws something, read from the sample itself. */
  const shown = new Map();
  function pageShows(pageId, target){
    if (!shown.has(pageId)) {
      const page = pageOf(pageId), found = new Set(), sample = global.FMThemeSample?.[page.sample]?.();
      const walk = (node) => {
        if (/^(header|footer)/.test(clean(object(node.props).page_region))) return;
        if (node.type === 'table') found.add('table');
        for (const block of list(object(node.props).blocks)) if (block.style_ref) found.add(block.style_ref);
        list(node.children).forEach(walk);
      };
      const one = page.sample === 'document' ? list(sample?.pages).find((entry) => entry.role === global.FMThemeSample.pageFor(page.design)) : list(sample?.pages)[0];
      if (one && page.design) { walk(one); found.delete(''); shown.set(pageId, found); } else shown.set(pageId, new Set());
    }
    const page = pageOf(pageId);
    if (target === 'brand') return page.id === 'website';
    if (!page.design) return false;
    return ['page', 'margins', 'header', 'footer', 'artwork', 'colors', 'fonts'].includes(target) || shown.get(pageId).has(target);
  }
  /** The page to show a change on: the one in front when it is there, else the first that has it. */
  function pageFor(s, changes){
    const fits = (page) => changes.some((change) => pageShows(page.id, change.target) && (!change.design || page.design === change.design || (change.design === 'default' && page.design && !ownDesign(s.def, designOf(page.design).role))));
    const now = pageOf(s.ui.page);
    return fits(now) ? now : [PAGES[1], ...PAGES].find(fits) || now;
  }

  // ----------------------------------------------------------------- styles
  function styles(){
    if (document.getElementById('fmThemeWidgetsCss')) return;
    const style = document.createElement('style');
    style.id = 'fmThemeWidgetsCss';
    style.textContent = `
.ftw,.ftw *{box-sizing:border-box}
.ftw{height:100%;min-height:0;min-width:0;color:var(--fm-text,#101828);font-size:13px;display:flex;flex-direction:column}
.ftw :is(button,select,input,label):focus-visible,.ftw label:focus-within:has(>:focus-visible){outline:2px solid var(--primary-readable,#1570ef);outline-offset:1px}
/* The room is measured on the wrapper: a container query cannot restyle the container itself. */
.ftw-editwrap{flex:1;height:100%;min-height:0;container:ftw-editor/inline-size}
.ftw-editor{height:100%;min-height:0;display:flex;overflow:clip;overflow-clip-margin:24px}
.ftw-main{flex:1 1 0;min-width:0;min-height:0;display:flex;flex-direction:column;gap:8px}
.ftw-side{flex:none;width:336px;margin-left:12px;min-height:0;transition:margin-right .28s ${EASE},opacity .2s ease,visibility 0s}
.ftw-editor[data-settings=closed]>.ftw-side{margin-right:-348px;opacity:0;visibility:hidden;transition:margin-right .28s ${EASE},opacity .2s ease,visibility 0s .28s}
@container ftw-editor (max-width:820px){.ftw-side{width:276px}.ftw-editor[data-settings=closed]>.ftw-side{margin-right:-288px}}
/* A phone, or beside a conversation: the settings come up under the page, which moves up to what was clicked. */
@container ftw-editor (max-width:580px){
.ftw-editor{flex-direction:column}
.ftw-side{width:auto;margin-left:0;display:grid;grid-template-rows:1fr;transition:grid-template-rows .28s ${EASE},opacity .2s ease,visibility 0s}
.ftw-side>*{min-height:0}.ftw-side .ftw-settings{height:auto;max-height:290px;margin-top:8px}
.ftw-editor[data-settings=closed]>.ftw-side{grid-template-rows:0fr;margin-right:0;transition:grid-template-rows .28s ${EASE},opacity .2s ease,visibility 0s .28s}
}
/* the page: no panel of its own, it floats on whatever is behind it */
.ftw-stage{position:relative;flex:1 1 0;min-height:0;overflow:auto;display:grid;place-items:safe center;padding:8px;scrollbar-width:thin;overscroll-behavior:contain}
.ftw-stage[data-fit=all]{overflow:hidden}
.ftw-sheetwrap{grid-area:1/1;transition:opacity .26s ease,transform .28s ${EASE}}
.ftw-sheetwrap.enter-from-right{opacity:0;transform:translateX(28px)}.ftw-sheetwrap.enter-from-left{opacity:0;transform:translateX(-28px)}
.ftw-sheetwrap.leave-to-left{opacity:0;transform:translateX(-28px);pointer-events:none}.ftw-sheetwrap.leave-to-right{opacity:0;transform:translateX(28px);pointer-events:none}
.ftw-sheet{position:relative;background:#fff;box-shadow:0 0 0 1px rgba(16,24,40,.06),0 1px 2px rgba(16,24,40,.06),0 6px 20px rgba(16,24,40,.10);border-radius:2px}
.ftw-sheet.is-easing,.ftw-sheet.is-easing>.ftw-paper{transition:width .28s ${EASE},height .28s ${EASE},transform .28s ${EASE}}
.ftw-paper{position:absolute;left:0;top:0;transform-origin:0 0;transform:scale(var(--k,1))}
.ftw-render{-webkit-text-size-adjust:100%;text-size-adjust:100%;position:absolute;inset:0;overflow:hidden;pointer-events:none}
.ftw-over{position:absolute;inset:0}
.ftw-hot{appearance:none;position:absolute;padding:0;margin:0;border:0;background:transparent;border-radius:calc(3px/var(--k,1));cursor:pointer;touch-action:manipulation;transition:box-shadow .15s ease,background .15s ease}
.ftw .ftw-hot:focus-visible{outline-width:calc(2px/var(--k,1))}
.ftw-hot::after{content:attr(data-name);position:absolute;left:0;bottom:100%;margin-bottom:calc(3px/var(--k,1));padding:calc(3px/var(--k,1)) calc(7px/var(--k,1));border-radius:calc(6px/var(--k,1));background:#175cd3;color:#fff;font:700 calc(11px/var(--k,1))/1.2 system-ui,Segoe UI,sans-serif;white-space:nowrap;opacity:0;transform:translateY(calc(3px/var(--k,1)));transition:opacity .14s ease,transform .14s ease;pointer-events:none;z-index:3}
.ftw-hot[data-rightward]::after{left:auto;right:0}
.ftw-hot[data-inside]::after{bottom:auto;top:0;margin:calc(4px/var(--k,1))}
@media(hover:hover){.ftw-hot:hover{box-shadow:0 0 0 calc(1.5px/var(--k,1)) #2e90fa}.ftw-hot:hover::after{opacity:1;transform:none}.ftw-hot[data-area]:not([data-ftw-target=page]):hover{background:rgba(46,144,250,.07)}}
.ftw-hot.is-on{box-shadow:0 0 0 calc(1px/var(--k,1)) rgba(46,144,250,.55)}.ftw-hot.is-at{box-shadow:0 0 0 calc(2px/var(--k,1)) #2e90fa}
.ftw-hot[data-area]:not([data-ftw-target=page]).is-at{background:rgba(46,144,250,.07)}
.ftw-glow{position:absolute;border-radius:calc(4px/var(--k,1));pointer-events:none;z-index:10}
/* margins: a line on the page to take hold of */
.ftw-edge{appearance:none;position:absolute;z-index:12;padding:0;border:0;background:transparent;touch-action:none;--w:calc(14px/var(--k,1))}
.ftw-edge::before{content:"";position:absolute;background:transparent;border:0 dashed rgba(46,144,250,.6);transition:border-color .15s}
.ftw-edge[data-edge=left]{--gx:-85%}.ftw-edge[data-edge=right]{--gx:-15%}.ftw-edge[data-edge=top]{--gy:-85%}.ftw-edge[data-edge=bottom]{--gy:-15%}
.ftw-edge::after{content:"";position:absolute;left:50%;top:50%;border-radius:99px;background:#2e90fa;box-shadow:0 0 0 calc(2px/var(--k,1)) #fff;opacity:0;transform:translate(var(--gx,-50%),var(--gy,-50%)) scale(.6);transition:opacity .15s ease,transform .15s ease}
.ftw-edge:is([data-edge=top],[data-edge=bottom]){height:var(--w);cursor:ns-resize;transform:translateY(-50%)}.ftw-edge:is([data-edge=left],[data-edge=right]){width:var(--w);cursor:ew-resize;transform:translateX(-50%)}
.ftw-edge:is([data-edge=top],[data-edge=bottom])::before{left:0;right:0;top:50%;border-top-width:calc(1px/var(--k,1))}.ftw-edge:is([data-edge=left],[data-edge=right])::before{top:0;bottom:0;left:50%;border-left-width:calc(1px/var(--k,1))}
.ftw-edge:is([data-edge=top],[data-edge=bottom])::after{width:calc(30px/var(--k,1));height:calc(6px/var(--k,1))}.ftw-edge:is([data-edge=left],[data-edge=right])::after{width:calc(6px/var(--k,1));height:calc(30px/var(--k,1))}
.ftw-edge:is(:hover,:focus-visible,.is-moving)::after,.ftw-over.is-margins .ftw-edge::after{opacity:1;transform:translate(var(--gx,-50%),var(--gy,-50%))}
.ftw-edge.is-moving::before{border-style:solid;border-color:#2e90fa}
.ftw .ftw-edge:focus-visible{outline:0}
.ftw-edge>span{position:absolute;left:50%;top:50%;transform:translate(-50%,calc(-50% - 22px/var(--k,1)));padding:calc(4px/var(--k,1)) calc(8px/var(--k,1));border-radius:calc(7px/var(--k,1));background:#101828;color:#fff;font:700 calc(12px/var(--k,1))/1.1 system-ui,Segoe UI,sans-serif;white-space:nowrap;opacity:0;transition:opacity .15s;pointer-events:none}
.ftw-edge:is(.is-moving,:focus-visible)>span{opacity:1}
@media(hover:none){.ftw-edge{--w:calc(26px/var(--k,1))}}
.ftw-state{grid-area:1/1;padding:24px;color:var(--fm-text-3,#667085);text-align:center}
.ftw-spin{grid-area:1/1;width:26px;height:26px;border-radius:50%;border:3px solid var(--fm-border,#e4e7ec);border-top-color:var(--primary,#1570ef);animation:ftw-spin .8s linear infinite}@keyframes ftw-spin{to{transform:rotate(1turn)}}
/* the page strip */
.ftw-strip{flex:none;align-self:center;display:flex;align-items:center;gap:2px;max-width:100%;padding:5px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);box-shadow:0 1px 2px rgba(16,24,40,.06),0 6px 20px rgba(16,24,40,.08);container:ftw-strip/normal}
.ftw-pagebtn{appearance:none;border:0;height:32px;min-width:34px;padding:0 11px;border-radius:10px;background:transparent;color:var(--fm-text-2,#475467);font:inherit;font-size:12.5px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;gap:7px;white-space:nowrap;cursor:pointer;transition:background .18s,color .18s}
.ftw-pagebtn:hover{background:var(--fm-hover,#f2f4f7)}.ftw-pagebtn[aria-selected=true]{background:color-mix(in srgb,var(--primary,#1570ef) 14%,transparent);color:var(--primary-readable,#1570ef)}
.ftw-pagebtn.is-apart,.ftw-strip>.ftw-zoom{position:relative;margin-left:9px}.ftw-pagebtn.is-apart::before,.ftw-strip>.ftw-zoom::before{content:"";position:absolute;left:-6px;top:6px;bottom:6px;width:1px;background:var(--fm-border,#e4e7ec)}
.ftw-stagewrap{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;gap:8px;container:ftw-preview/inline-size}
@container ftw-preview (max-width:680px){.ftw-pagebtn:not([aria-selected=true]) span{display:none}.ftw-pagebtn{padding:0 9px}}
@container ftw-preview (max-width:380px){.ftw-pagebtn span{display:none}}
/* the tray: the one documents use */
.ftw-settings{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.06),0 6px 20px rgba(16,24,40,.08)}
.ftw-shead{display:flex;align-items:center;gap:10px;padding:12px 12px 8px 14px;flex:none}
.ftw-shead b{flex:1;min-width:0;font-size:15px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ftw-tile{width:30px;height:30px;flex:none;border-radius:9px;display:grid;place-items:center;font-size:13px;background:color-mix(in srgb,var(--primary,#1570ef) 12%,transparent);color:var(--primary-readable,#1570ef)}
.ftw-icon{appearance:none;border:0;background:transparent;color:var(--fm-text-2,#475467);width:32px;height:32px;flex:none;border-radius:10px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;font-size:13px;transition:background .15s,color .15s,opacity .15s}
.ftw-icon:hover:not([disabled]){background:var(--fm-hover,#f2f4f7)}.ftw-icon[aria-pressed=true]{background:color-mix(in srgb,var(--primary,#1570ef) 14%,transparent);color:var(--primary-readable,#1570ef)}.ftw-icon[disabled]{opacity:.35;cursor:default}.ftw-icon[hidden]{display:none}
.ftw-groups{position:relative;flex:1 1 auto;min-height:0;overflow:auto;overflow-x:hidden;scrollbar-width:thin}
.ftw-pane{padding:8px 16px 16px;display:flex;flex-direction:column;gap:14px}
.ftw-pane.is-list{padding:4px 8px 10px;gap:1px}
.ftw-pane.from-right{animation:ftw-right .26s ${EASE} both}.ftw-pane.from-left{animation:ftw-left .26s ${EASE} both}
@keyframes ftw-right{from{opacity:0;transform:translateX(22px)}}@keyframes ftw-left{from{opacity:0;transform:translateX(-22px)}}
.ftw-pane section{display:flex;flex-direction:column;gap:12px}.ftw-pane section+section{border-top:1px solid var(--fm-border,#eef0f3);padding-top:14px}.ftw-pane h4{margin:0;font-size:12.5px;font-weight:700}
.ftw-item{appearance:none;border:0;background:transparent;width:100%;min-height:40px;display:flex;align-items:center;gap:11px;padding:0 10px;border-radius:10px;color:inherit;font:inherit;font-weight:600;text-align:left;cursor:pointer;transition:background .15s}
.ftw-item:hover{background:var(--fm-hover,#f2f4f7)}.ftw-item>i:first-child{width:16px;text-align:center;font-size:12.5px;color:var(--fm-text-3,#667085)}.ftw-item>.fa-chevron-right{font-size:10px;color:var(--fm-text-3,#98a2b3)}
.ftw-item b{flex:1;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ftw-item em{font-style:normal;font-weight:500;color:var(--fm-text-3,#667085);max-width:46%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ftw-item u{display:flex;gap:4px;text-decoration:none}.ftw-item s{width:14px;height:14px;border-radius:50%;background:var(--c);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--fm-text,#101828) 22%,transparent)}
.ftw-row{display:flex;align-items:center;gap:10px;min-width:0;min-height:34px;flex-wrap:wrap}.ftw-row:not(:has(>.ftw-dots)){flex-wrap:nowrap}
.ftw-lab{flex:1 1 auto;min-width:0;color:var(--fm-text-2,#475467);font-weight:600}
.ftw-select{appearance:none;-webkit-appearance:none;height:34px;max-width:190px;min-width:0;flex:0 1 auto;padding:0 28px 0 11px;border:1px solid var(--fm-border,#d0d5dd);border-radius:10px;background-color:var(--fm-surface,#fff);color:inherit;font:inherit;font-weight:600;cursor:pointer;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 15px) 15px,calc(100% - 11px) 15px;background-size:4px 4px;background-repeat:no-repeat}
.ftw-select option{background:var(--fm-surface,#fff);color:var(--fm-text,#101828)}
.ftw-step{display:inline-flex;align-items:center;height:34px;border:1px solid var(--fm-border,#d0d5dd);border-radius:10px;overflow:hidden}
.ftw-step button{appearance:none;border:0;background:transparent;color:var(--fm-text-3,#667085);width:30px;height:100%;font-size:10px;cursor:pointer;transition:background .15s}.ftw .ftw-step button:focus-visible{outline-offset:-2px;border-radius:9px}.ftw-step button:hover{background:var(--fm-hover,#f2f4f7)}
.ftw-step input{appearance:textfield;-moz-appearance:textfield;width:42px;height:100%;border:0;background:transparent;color:inherit;font:inherit;font-weight:700;text-align:center;padding:0;outline:0}.ftw-step input::-webkit-inner-spin-button{appearance:none;margin:0}
.ftw-step em{font-style:normal;font-size:11.5px;color:var(--fm-text-3,#667085);padding-right:4px}
.ftw-seg{display:flex;padding:2px;gap:2px;border-radius:10px;background:var(--fm-surface-3,#f2f4f7)}
.ftw-seg button{appearance:none;flex:1 1 0;min-width:0;height:30px;border:0;border-radius:8px;background:transparent;color:var(--fm-text-2,#475467);font:inherit;font-size:12.5px;font-weight:650;display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:pointer;transition:background .18s,color .18s,box-shadow .18s}
.ftw-seg button[aria-checked=true]{background:var(--fm-surface,#fff);color:var(--primary-readable,#1570ef);box-shadow:0 1px 2px rgba(16,24,40,.14)}
.ftw-switch{display:flex;align-items:center;gap:10px;min-height:34px;font-weight:600;color:var(--fm-text-2,#475467);cursor:pointer;position:relative}.ftw-switch span{flex:1}
.ftw-switch input,.ftw-eye input{position:absolute;opacity:0;width:1px;height:1px}
.ftw-switch i{width:36px;height:21px;border-radius:99px;background:var(--fm-border,#d0d5dd);position:relative;transition:background .18s;flex:none}.ftw-switch i::after{content:"";position:absolute;left:2px;top:2px;width:17px;height:17px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.3);transition:transform .2s ${EASE}}
.ftw-switch input:checked~i{background:var(--primary,#1570ef)}.ftw-switch input:checked~i::after{transform:translateX(15px)}
.ftw-dots{display:flex;flex-wrap:wrap;gap:8px}
.ftw-dot{appearance:none;position:relative;width:28px;height:28px;flex:none;padding:0;border:0;border-radius:50%;background:var(--c);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--fm-text,#101828) 22%,transparent);display:grid;place-items:center;font-size:11px;color:var(--fm-text-3,#667085);cursor:pointer;transition:transform .15s,box-shadow .15s}
.ftw-dot:hover{transform:scale(1.08)}.ftw-dot.is-on{box-shadow:inset 0 0 0 1px rgba(16,24,40,.16),0 0 0 2px var(--fm-surface,#fff),0 0 0 4px var(--primary-readable,#1570ef)}
.ftw-dot.is-none{box-shadow:inset 0 0 0 1px var(--fm-border,#d0d5dd)}.ftw-dot.is-none.is-on{box-shadow:inset 0 0 0 1px var(--fm-border,#d0d5dd),0 0 0 2px var(--fm-surface,#fff),0 0 0 4px var(--primary-readable,#1570ef)}
.ftw-dot.is-custom{color:#fff}.ftw-dot.is-custom i{text-shadow:0 0 3px rgba(0,0,0,.6)}.ftw-dot input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.ftw-color{display:flex;align-items:center;gap:11px;flex:1;font-weight:600;cursor:pointer}
.ftw-link{appearance:none;height:28px;padding:0 10px;border:0;border-radius:99px;background:transparent;color:var(--fm-text-3,#667085);font:inherit;font-size:12px;font-weight:650;display:inline-flex;align-items:center;gap:6px;cursor:pointer;transition:background .15s,color .15s}
.ftw-link:hover{background:var(--fm-hover,#f2f4f7)}.ftw-link[aria-pressed=true]{background:color-mix(in srgb,var(--primary,#1570ef) 12%,transparent);color:var(--primary-readable,#1570ef)}
.ftw-piece{display:flex;flex-direction:column;gap:4px;border-radius:12px}.ftw-piece.is-on .ftw-lab{color:var(--primary-readable,#1570ef)}
.ftw-eye{position:relative;width:32px;height:32px;border-radius:10px;display:grid;place-items:center;color:var(--fm-text-3,#667085);cursor:pointer}.ftw-eye:hover{background:var(--fm-hover,#f2f4f7)}
.ftw-bar{flex:none;margin-bottom:10px;container:efr/inline-size}
@media(prefers-reduced-motion:reduce){.ftw *,.ftw *::before,.ftw *::after{animation:none!important;transition:none!important}}
`;
    document.head.appendChild(style);
  }

  // ------------------------------------------------------------------- page
  /**
   * The page on show and the strip that switches it. A change to it is drawn in place and glows where it shows; another
   * page slides in. onPick({ target, at }) hears what was clicked (none: the page is only looked at).
   */
  function mountStage(root, { store: s, options = {}, onPick = null }){
    styles();
    root.innerHTML = `<div class="ftw-stagewrap"><div class="ftw-stage" data-ftw-stage><div class="ftw-spin" role="status"></div></div>
      <div class="ftw-strip" role="tablist" aria-label="${esc(L('theme_widgets_pages', 'Pages'))}">${PAGES.map((page) => `<button type="button" role="tab" class="ftw-pagebtn${page.apart ? ' is-apart' : ''}" data-ftw-page="${page.id}" title="${esc(page.label())}" aria-label="${esc(page.label())}">${icon(page.icon)}<span>${esc(page.label())}</span></button>`).join('')}<button type="button" class="ftw-icon ftw-zoom" data-ftw-zoom aria-pressed="false" title="${esc(L('theme_editor_zoom_in', 'Larger pages'))}" aria-label="${esc(L('theme_editor_zoom_in', 'Larger pages'))}">${icon('fa-magnifying-glass-plus')}</button></div></div>`;
    const stage = root.querySelector('[data-ftw-stage]');
    const strip = root.querySelector('.ftw-strip');
    let destroyed = false, frame = 0, large = false, view = null, picked = null, samples = {}, settle = 0, turn = 0;
    const sampleOf = (page) => {
      const S = global.FMThemeSample;
      if (page.sample !== 'website') return samples[page.sample] ||= S[page.sample](L);
      const brand = { name: clean(global.__APP?.orgName), logo: s.brand?.value?.logo || '' };
      if (!same(samples.brand, brand)) { samples.brand = brand; samples.website = S.website(brand); }
      return samples.website;
    };
    /** The look a page is drawn in: a document's is the theme's, a website's the company's brand. */
    function lookOf(page, def){
      if (page.design) return def;
      const brand = object(s.brand?.value), M = global.FMDocModel, primary = toHex(brand.primary, '#2563eb'), secondary = toHex(brand.secondary, '#111827');
      return { tokens: { colors: { primary, secondary, accent: primary, on_primary: M.readableOn(primary), on_secondary: M.readableOn(secondary) }, fonts: { body: fontStack('Montserrat'), display: fontStack('Montserrat') } }, type_styles: {}, page_masters: [] };
    }
    function drawStrip(){
      const page = pageOf(s.ui.page);
      for (const button of strip.querySelectorAll('[data-ftw-page]')) {
        const on = button.dataset.ftwPage === page.id;
        button.setAttribute('aria-selected', String(on));
        button.tabIndex = on ? 0 : -1;
      }
    }

    // ---- what is on the page
    /** Every place on the drawn page that can be clicked, where it is and how it looks (to know when that changed). */
    function collect(page, inner, size, laid){
      const spots = [], home = inner.getBoundingClientRect(), k = home.width / (size.w_pt * PX) || 1;
      const rect = (el) => { const box = el.getBoundingClientRect(); const x = Math.max(0, (box.left - home.left) / k), y = Math.max(0, (box.top - home.top) / k); return { x, y, w: Math.min(size.w_pt * PX, (box.right - home.left) / k) - x, h: Math.min(size.h_pt * PX, (box.bottom - home.top) / k) - y }; };
      const css = (el, names) => { const now = getComputedStyle(el); return names.map((name) => now[name]).join('|'); };
      const TEXT = ['fontFamily', 'fontSize', 'fontWeight', 'color'];
      if (!page.design) {
        inner.querySelectorAll('.fmdoc-page-content > .fmdoc-node').forEach((el, index) => {
          const ink = el.querySelector('.fmdoc-block'), fill = el.querySelector('rect');
          spots.push({ key: `brand#${index}`, target: 'brand', z: 1 + index, rect: rect(el), sig: ink ? css(ink, ['color']) : fill ? css(fill, ['fill']) : '' });
        });
        return spots;
      }
      const m = laid.margins_pt, W = size.w_pt * PX, H = size.h_pt * PX, px = Object.fromEntries(SIDES.map((side) => [side, num(m[side], 72) * PX]));
      const area = (key, target, x, y, w, h) => spots.push({ key, target, z: 1, area: true, rect: { x, y, w, h }, sig: '' });
      spots.push({ key: 'page', target: 'page', z: 0, area: true, rect: { x: 0, y: 0, w: W, h: H }, sig: `${W}x${H}` });
      area('header', 'header', 0, 0, W, px.top); area('footer', 'footer', 0, H - px.bottom, W, px.bottom);
      area('left', 'margins', 0, px.top, px.left, H - px.top - px.bottom); area('right', 'margins', W - px.right, px.top, px.right, H - px.top - px.bottom);
      spots.push({ key: 'margins', target: 'margins', z: 0, still: true, rect: { x: px.left, y: px.top, w: W - px.left - px.right, h: H - px.top - px.bottom }, sig: SIDES.map((side) => Math.round(px[side])).join() });
      inner.querySelectorAll('.fmdoc-chrome > .fmdoc-node').forEach((el) => {
        const shape = el.querySelector('rect,polygon,path,ellipse,line');
        spots.push({ key: `art#${el.dataset.nodeId}`, target: 'artwork', at: el.dataset.nodeId, z: 2, rect: rect(el), sig: shape ? css(shape, ['fill', 'stroke']) : 'on' });
      });
      inner.querySelectorAll('.fmdoc-table').forEach((el, index) => {
        if (el.parentElement.closest('.fmdoc-table')) return;
        spots.push({ key: `table#${index}`, target: 'table', z: 3, rect: rect(el), sig: '' });
        const head = el.querySelector('thead tr'), cell = head?.querySelector('th');
        if (cell) spots.push({ key: `head#${index}`, target: 'table', still: true, z: 3, rect: rect(head), sig: css(cell, ['backgroundColor', 'color']) });
      });
      const seen = {};
      inner.querySelectorAll('.fmdoc-block[data-style-ref]').forEach((el) => {
        const ref = el.dataset.styleRef;
        if (!TARGETS[ref] || el.closest('[data-page-region^=header],[data-page-region^=footer]')) return;
        spots.push({ key: `${ref}#${seen[ref] = (seen[ref] || 0) + 1}`, target: ref, z: 4, rect: rect(el), sig: css(el.querySelector('.fmdoc-run') || el, TEXT) });
      });
      return spots;
    }
    const at = (el, box) => Object.assign(el.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${Math.max(1, box.w)}px`, height: `${Math.max(1, box.h)}px` });
    /** The clickable places over the page, kept across draws so a drag, focus and the glow go on. */
    function place(spots, laid){
      const wanted = new Map(spots.filter((spot) => !spot.still).map((spot) => [spot.key, spot]));
      for (const [key, el] of view.hots) if (!wanted.has(key)) { el.remove(); view.hots.delete(key); }
      if (onPick) for (const [key, spot] of wanted) {
        let el = view.hots.get(key);
        if (!el) {
          el = document.createElement('button');
          el.type = 'button'; el.className = 'ftw-hot'; el.dataset.ftwTarget = spot.target; el.dataset.key = key;
          if (spot.area) el.dataset.area = '';
          if (spot.area || spot.target === 'brand') el.tabIndex = -1;
          el.style.zIndex = spot.z;
          el.dataset.name = TARGETS[spot.target].label();
          el.setAttribute('aria-label', el.dataset.name);
          el.addEventListener('click', () => onPick({ target: spot.target, at: view?.spots.get(key)?.at || '' , key }));
          view.over.append(el); view.hots.set(key, el);
        }
        at(el, spot.rect);
        el.toggleAttribute('data-inside', spot.rect.y < 26 || !!spot.area);
        el.toggleAttribute('data-rightward', spot.rect.x > view.size.w_pt * PX / 2);
      }
      if (onPick && laid) for (const side of SIDES) placeEdge(side, laid.margins_pt);
      mark();
    }
    function mark(){
      if (!view) return;
      for (const [key, el] of view.hots) {
        el.classList.toggle('is-on', !!picked && picked.key !== key && el.dataset.ftwTarget === picked.target && !('area' in el.dataset) && picked.target !== 'brand');
        el.classList.toggle('is-at', !!picked && (picked.key ? picked.key === key : false));
      }
      view.over.classList.toggle('is-margins', ['margins', 'header', 'footer'].includes(picked?.target));
    }
    function glow(spot){
      const now = view.glows.get(spot.key);
      if (now) { at(now, spot.rect); return; }
      const el = document.createElement('div'), calm = reduced(), wide = 6 / view.k;
      el.className = 'ftw-glow';
      at(el, spot.rect);
      view.over.append(el);
      const ring = 'color-mix(in srgb, #2e90fa 45%, transparent)', glows = view.glows;
      glows.set(spot.key, el);
      const played = el.animate([{ boxShadow: `0 0 0 ${wide}px transparent` }, { boxShadow: `0 0 0 ${wide}px ${ring}`, offset: .25 }, { boxShadow: `0 0 0 ${wide}px transparent` }], { duration: calm ? 900 : 1400, easing: 'ease' });
      played.onfinish = played.oncancel = () => { el.remove(); glows.delete(spot.key); };
    }

    // ---- margins, dragged on the page
    const sideways = (side) => side === 'left' || side === 'right';
    const roleNow = () => designOf(pageOf(s.ui.page).design).role;
    function setMargin(side, pt, gesture){ s.change((def) => SETTERS.margin(def, Math.max(0, Math.min(396, pt)) / 72, side, roleNow()), { key: gesture, gesture: true }); }
    function placeEdge(side, margins){
      let el = view.edges[side];
      if (!el) {
        el = view.edges[side] = document.createElement('button');
        el.type = 'button'; el.className = 'ftw-edge'; el.dataset.edge = side;
        el.setAttribute('role', 'slider');
        el.setAttribute('aria-label', `${L('theme_widgets_margin', 'Margin')}: ${SIDE_WORDS[side]()}`);
        el.setAttribute('aria-orientation', sideways(side) ? 'horizontal' : 'vertical');
        el.setAttribute('aria-valuemin', '0'); el.setAttribute('aria-valuemax', '5.5');
        el.append(document.createElement('span'));
        const inward = side === 'left' || side === 'top' ? 1 : -1;
        el.addEventListener('pointerdown', (event) => {
          if (event.button) return;
          event.preventDefault();
          el.focus({ preventScroll: true });
          const from = sideways(side) ? event.clientX : event.clientY, start = num(view.laid.margins_pt[side], 72), gesture = `drag:${side}:${Date.now()}`;
          let moved = false;
          try { el.setPointerCapture(event.pointerId); } catch (_) { /* a pointer that is already up */ }
          const move = (next) => {
            const by = ((sideways(side) ? next.clientX : next.clientY) - from) / view.k / PX * inward;
            if (!moved && Math.abs(by * view.k) < 2) return;
            if (!moved) { moved = true; el.classList.add('is-moving'); }
            // Whole twentieths of an inch, the step the field has.
            setMargin(side, Math.round((start + by) / 3.6) * 3.6, gesture);
          };
          const end = () => {
            el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', end); el.removeEventListener('pointercancel', end);
            el.classList.remove('is-moving');
            if (!moved) onPick({ target: 'margins', at: side, key: '' });
          };
          el.addEventListener('pointermove', move); el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
        });
        el.addEventListener('keydown', (event) => {
          const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPick({ target: 'margins', at: side, key: '' }); return; }
          if (!by) return;
          event.preventDefault();
          setMargin(side, num(view.laid.margins_pt[side], 72) + by * inward * 3.6, `key:${side}:${Math.floor(Date.now() / 2000)}`);
        });
        view.over.append(el);
      }
      const px = Object.fromEntries(SIDES.map((one) => [one, num(margins[one], 72) * PX])), W = view.size.w_pt * PX, H = view.size.h_pt * PX;
      Object.assign(el.style, sideways(side)
        ? { left: `${side === 'left' ? px.left : W - px.right}px`, top: `${px.top}px`, height: `${H - px.top - px.bottom}px` }
        : { top: `${side === 'top' ? px.top : H - px.bottom}px`, left: `${px.left}px`, width: `${W - px.left - px.right}px` });
      el.setAttribute('aria-valuenow', String(inches(margins[side])));
      el.setAttribute('aria-valuetext', inchWords(margins[side]));
      el.lastElementChild.textContent = inchWords(margins[side]);
    }

    // ---- drawing
    function fit(easing = false){
      if (!view) return;
      const width = Math.max(80, stage.clientWidth - 16), height = Math.max(80, stage.clientHeight - 16), W = view.size.w_pt * PX, H = view.size.h_pt * PX;
      const all = Math.min(width / W, height / H, 1.5), across = Math.min(width / W, 1.5);
      // Under a phone's settings a whole page would be a stamp: it fills the width and scrolls to what was clicked.
      const tight = !large && all < across * .72 && width < 560 && !!root.closest('[data-settings=open]');
      const k = large ? Math.max(all * 1.6, Math.min(across, 1.25)) : tight ? across : all;
      stage.dataset.fit = large || tight ? 'more' : 'all';
      view.k = k;
      view.sheet.classList.toggle('is-easing', easing && !reduced());
      if (easing) setTimeout(() => view?.sheet.classList.remove('is-easing'), 320);
      view.sheet.style.width = `${W * k}px`; view.sheet.style.height = `${H * k}px`;
      view.paper.style.setProperty('--k', k);
    }
    /** def and quiet: the page as it was, for a change that is on another page (it is shown there, then changed). */
    async function draw({ def = s.def, quiet = false } = {}){
      cancelAnimationFrame(frame); frame = 0;
      if (destroyed || !s.def) return;
      const M = global.FMDocModel, R = global.FMDocRenderer, page = pageOf(s.ui.page);
      if (!M?.applyThemeLayout || !R?.render || !global.FMThemeSample) { stage.innerHTML = `<div class="ftw-state">${esc(L('theme_editor_no_renderer', 'The document renderer is not loaded.'))}</div>`; return; }
      drawStrip();
      const sample = sampleOf(page), theme = lookOf(page, def), role = page.sample === 'document' ? global.FMThemeSample.pageFor(page.design) : '';
      const index = role ? Math.max(0, sample.pages.findIndex((one) => one.role === role)) : 0;
      const doc = M.applyThemeLayout(sample, theme), laidPage = doc.pages[index], size = M.pagePaper(doc, laidPage), old = view;
      const fresh = !old || old.page !== page.id;
      if (fresh) {
        const wrap = document.createElement('div');
        wrap.className = 'ftw-sheetwrap';
        wrap.innerHTML = '<div class="ftw-sheet"><div class="ftw-paper"><div class="ftw-over"></div></div></div>';
        view = { page: page.id, wrap, sheet: wrap.firstElementChild, paper: wrap.querySelector('.ftw-paper'), over: wrap.querySelector('.ftw-over'), hots: new Map(), spots: new Map(), glows: new Map(), edges: {}, handle: null, inner: null, k: 1 };
        if (picked && !pageShows(page.id, picked.target)) picked = null; else if (picked) picked = { ...picked, key: '' };
      }
      const turned = !fresh && (view.size.w_pt !== size.w_pt || view.size.h_pt !== size.h_pt);
      view.size = size; view.laid = laidPage?.layout || null;
      view.paper.style.width = `${size.w_pt * PX}px`; view.paper.style.height = `${size.h_pt * PX}px`;
      const inner = document.createElement('div');
      inner.className = 'ftw-render';
      inner.inert = true;
      inner.style.visibility = 'hidden';
      const here = view, mine = ++turn;
      here.paper.insertBefore(inner, here.over);
      if (fresh) {
        const moving = old && !reduced(), order = (id) => PAGES.findIndex((one) => one.id === id), forward = old && order(page.id) > order(old.page);
        stage.querySelectorAll(':scope > :is(.ftw-spin,.ftw-state)').forEach((el) => el.remove());
        // A page still sliding out goes at once: the one to replace is the one in place.
        stage.querySelectorAll('.ftw-sheetwrap:is(.leave-to-left,.leave-to-right)').forEach((el) => el.remove());
        if (moving) view.wrap.classList.add(forward ? 'enter-from-right' : 'enter-from-left');
        stage.append(view.wrap);
        const end = () => { try { old?.handle?.destroy?.(); } catch (_) { /* gone */ } old?.wrap.remove(); };
        if (moving) {
          old.wrap.classList.add(forward ? 'leave-to-left' : 'leave-to-right');
          setTimeout(end, 280);
          const wrap = view.wrap;
          requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.remove('enter-from-right', 'enter-from-left')));
        } else end();
        stage.scrollTop = 0;
      }
      fit(turned);
      let handle = null;
      try {
        handle = R.render(inner, { document: { ...sample, pages: [sample.pages[index]] }, theme: clone(theme), themeContext: contextOf(s, options), mode: 'static', widgetData: {}, scale: 1 });
        // The renderer fits its pages after it returns; what was there stays until the new page is whole.
        await handle.ready?.();
      } catch (error) { inner.textContent = String(error?.message || error); }
      if (destroyed || mine !== turn) { try { handle?.destroy?.(); } catch (_) { /* gone */ } inner.remove(); return; }
      inner.style.visibility = '';
      try { here.handle?.destroy?.(); } catch (_) { /* gone */ }
      here.inner?.remove();
      here.handle = handle; here.inner = inner;
      const spots = collect(page, inner, size, here.laid || { margins_pt: {} }), known = here.spots;
      here.spots = new Map(spots.map((spot) => [spot.key, spot]));
      place(spots, here.laid);
      if (!quiet) for (const spot of spots) { const last = known.get(spot.key); if (last && last.sig !== spot.sig) glow(spot); }
    }
    const redraw = () => { if (!frame) frame = requestAnimationFrame(() => draw()); };
    /** A change made elsewhere (the assistant, another page, undo): shown on the page that has it, then it glows there. */
    async function reveal(before){
      const changes = changesBetween(before, s.def), page = changes.length ? pageFor(s, changes) : pageOf(s.ui.page);
      if (page.id !== s.ui.page) {
        clearTimeout(settle);
        s.ui.page = page.id; s.ui.design = page.design || 'default';
        s.emit('shown');
        await draw({ def: before, quiet: true });
        await new Promise((done) => { settle = setTimeout(done, reduced() ? 60 : 340); });
      }
      await draw();
      const spot = [...(view?.spots.values() || [])].find((one) => !one.area && changes.some((change) => change.target === one.target));
      if (spot) seek(spot);
    }
    function seek(spot, smooth = true){
      if (stage.dataset.fit === 'all') return;
      const top = (spot.rect.y + spot.rect.h / 2) * view.k - stage.clientHeight / 2;
      stage.scrollTo({ top: Math.max(0, top), left: Math.max(0, (spot.rect.x + spot.rect.w / 2) * view.k - stage.clientWidth / 2), behavior: smooth && !reduced() ? 'smooth' : 'auto' });
    }

    strip.addEventListener('click', (event) => {
      const button = event.target.closest('[data-ftw-page]');
      if (button) { s.setPage(button.dataset.ftwPage); return; }
      const zoom = event.target.closest('[data-ftw-zoom]');
      if (!zoom) return;
      large = !large;
      const label = large ? L('theme_editor_zoom_fit', 'Whole page') : L('theme_editor_zoom_in', 'Larger pages');
      zoom.setAttribute('aria-pressed', String(large)); zoom.title = label; zoom.setAttribute('aria-label', label);
      zoom.firstElementChild.className = `fas ${large ? 'fa-magnifying-glass-minus' : 'fa-magnifying-glass-plus'}`;
      fit(true);
    });
    strip.addEventListener('keydown', (event) => {
      const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!by) return;
      const next = PAGES[(PAGES.findIndex((page) => page.id === s.ui.page) + by + PAGES.length) % PAGES.length];
      event.preventDefault(); s.setPage(next.id);
      strip.querySelector(`[data-ftw-page="${next.id}"]`)?.focus();
    });
    const off = s.subscribe((reason, detail) => {
      if (destroyed || !s.def || reason === 'status' || reason === 'shown') return;
      if (reason === 'remote' && detail?.before) reveal(detail.before);
      else if (reason === 'page') { clearTimeout(settle); draw(); }
      else redraw();
    });
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fit()) : null;
    resize?.observe(stage);
    s.ready.then(() => { if (!destroyed && !view) draw(); }, () => { if (!destroyed) stage.innerHTML = `<div class="ftw-state">${esc(s.error || L('theme_widgets_load_failed', 'The theme could not be loaded.'))}</div>`; });
    return {
      /** What the settings show: outlined on the page, and in view. */
      pick(next){
        picked = next;
        fit(); mark();
        if (!picked || !view) return;
        const spot = view.spots.get(picked.key) || [...view.spots.values()].find((one) => one.target === picked.target);
        if (spot) setTimeout(() => { if (!destroyed && picked) { fit(); seek(spot); } }, reduced() ? 0 : 300);
      },
      destroy(){
        destroyed = true;
        cancelAnimationFrame(frame); clearTimeout(settle);
        off(); resize?.disconnect();
        try { view?.handle?.destroy?.(); } catch (_) { /* gone */ }
        root.innerHTML = '';
      }
    };
  }

  // ------------------------------------------------------------------- tray
  /** Makes `from` read as `to` without replacing what is being used: same shape, new words, values and marks. */
  function patch(from, to, active){
    if (from.children.length !== to.children.length || from.tagName !== to.tagName) return false;
    for (let index = 0; index < from.children.length; index += 1) if (from.children[index].tagName !== to.children[index].tagName) return false;
    if (from.tagName === 'SELECT' && from.innerHTML !== to.innerHTML) { if (from !== active) from.innerHTML = to.innerHTML; }
    else for (let index = 0; index < from.children.length; index += 1) if (!patch(from.children[index], to.children[index], active)) from.children[index].replaceWith(to.children[index].cloneNode(true));
    for (const { name, value } of [...to.attributes]) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
    for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name);
    if (!from.children.length && from.textContent !== to.textContent) from.textContent = to.textContent;
    if (from !== active) { if (from.type === 'checkbox') from.checked = to.checked; else if (from.tagName === 'INPUT') from.value = to.getAttribute('value') ?? ''; else if (from.tagName === 'SELECT') from.value = to.value; }
    return true;
  }
  /**
   * The settings: everything a theme sets as a list, or just what was clicked. A refresh patches what differs and never
   * touches a field in use.
   */
  function mountTray(root, { store: s, options = {}, onClose = null, onShow = null }){
    styles();
    let shownGroups = words(options.groups).filter((id) => GROUP_IDS.includes(id));
    let view = { list: true, targets: [], at: '' };
    let destroyed = false;
    root.innerHTML = `<div class="ftw-settings"><div class="ftw-shead"><button type="button" class="ftw-icon" data-ftw-back title="${esc(L('theme_widgets_all', 'All settings'))}" aria-label="${esc(L('theme_widgets_all', 'All settings'))}" hidden>${icon('fa-arrow-left')}</button><span class="ftw-tile"><i class="fas" aria-hidden="true"></i></span><b data-ftw-title></b>${onClose ? `<button type="button" class="ftw-icon" data-ftw-close title="${esc(L('theme_widgets_close', 'Close'))}" aria-label="${esc(L('theme_widgets_close', 'Close'))}">${icon('fa-xmark')}</button>` : ''}</div><div class="ftw-groups" data-ftw-groups><div class="ftw-spin" style="margin:24px auto" role="status"></div></div></div>`;
    const $ = (sel) => root.querySelector(sel);
    const host = $('[data-ftw-groups]');
    const context = () => { const design = designOf(pageOf(s.ui.page).design || 'default'); return { role: design.role, layout: layoutFor(s.def, design.role), look: paint(s.def, contextOf(s, options)), brand: s.brand?.value, at: view.at }; };
    /** The rows of the list: page designs first (they are pages, so a row goes to one), then every setting. */
    const rows = (now) => GROUPS.filter((group) => !shownGroups.length || shownGroups.includes(group.id)).flatMap((group) => group.id === 'designs'
      ? (shownGroups.length ? DESIGNS.map((design) => `<button type="button" class="ftw-item" data-ftw-design="${design.id}">${icon(pageOf(design.id).icon)}<b>${esc(design.label())}</b><em>${esc(design.role === '*' || ownDesign(s.def, design.role) ? '' : L('theme_editor_variant_off', 'Uses the default design'))}</em>${icon('fa-chevron-right')}</button>`) : [])
      : group.targets.filter((id) => !TARGETS[id].when || TARGETS[id].when(s.def, now)).map((id) => {
        const target = TARGETS[id], swatch = target.swatch?.(s.def, now), dots = target.dots?.(s.def, now) || (swatch ? [swatch] : []);
        return `<button type="button" class="ftw-item" data-ftw-open="${id}">${icon(target.icon)}<b>${esc(target.label())}</b>${dots.length ? `<u>${dots.map((color) => `<s style="--c:${esc(color)}"></s>`).join('')}</u>` : `<em>${esc(target.summary?.(s.def, now) || '')}</em>`}${icon('fa-chevron-right')}</button>`;
      })).join('');
    const sections = (now) => view.targets.map((id) => `<section data-ftw-section="${id}">${view.targets.length > 1 ? `<h4>${esc(TARGETS[id].label())}</h4>` : ''}${TARGETS[id].body(s.def, now)}</section>`).join('');
    /** move: 'right' going into a setting, 'left' coming back; nothing patches what is there. */
    function draw(move = ''){
      if (destroyed || !s.def) return;
      const now = context(), pane = document.createElement('div'), one = !view.list && view.targets.length === 1 ? TARGETS[view.targets[0]] : null;
      pane.className = `ftw-pane${view.list ? ' is-list' : ''}`;
      pane.innerHTML = view.list ? rows(now) : sections(now);
      const old = host.querySelector('.ftw-pane');
      $('.ftw-tile i').className = `fas ${one?.icon || 'fa-palette'}`;
      $('[data-ftw-title]').textContent = one ? one.label() : L('theme_widgets_tab', 'Theme');
      $('[data-ftw-back]').hidden = view.list;
      if (old && !move) {
        old.className = pane.className;
        if (patch(old, pane, host.contains(document.activeElement) && document.activeElement.matches('input:not([type=checkbox])') ? document.activeElement : null)) return;
      }
      if (move && old) pane.classList.add(`from-${move}`);
      host.replaceChildren(pane);
      host.scrollTop = 0;
      pane.querySelector('.ftw-piece.is-on')?.scrollIntoView?.({ block: 'nearest' });
    }
    function show(next, move){
      const changed = !same({ ...view, at: '' }, { ...next, at: '' });
      view = next;
      draw(changed ? move : '');
      onShow?.(view);
    }
    const api = {
      get view() { return view; },
      open: (id, at = '') => { if (TARGETS[id]) show({ list: false, targets: [id], at }, 'right'); },
      list: () => show({ list: true, targets: [], at: '' }, 'left'),
      /** What the assistant asked for: some groups ("just the colors"), or one opened. */
      focus({ groups, open } = {}){
        const asked = words(groups).filter((id) => GROUP_IDS.includes(id)), opened = words(open).filter((id) => GROUP_IDS.includes(id));
        if (groups !== undefined) shownGroups = asked;
        const ids = opened.length ? opened : asked, targets = ids.flatMap((id) => GROUPS.find((group) => group.id === id).targets).filter((id) => !TARGETS[id].when || !s.def || TARGETS[id].when(s.def, context()));
        if (!ids.length || ids.includes('text') || ids.includes('designs')) { if (!opened.length || !shownGroups.length) shownGroups = ids; show({ list: true, targets: [], at: '' }, 'left'); }
        else show({ list: false, targets, at: '' }, 'right');
      },
      destroy(){ destroyed = true; off(); root.innerHTML = ''; }
    };
    function write(control, value){
      const [name, ...rest] = control.dataset.set.split(':'), key = rest.join(':');
      if (name === 'brand') { s.changeBrand({ [key]: value }, { key: control.dataset.set }); return; }
      const role = designOf(pageOf(s.ui.page).design || 'default').role;
      s.change((def) => SETTERS[name](def, value, key, role), { key: control.dataset.set });
    }
    host.addEventListener('click', (event) => {
      const step = event.target.closest('[data-step]');
      if (step) {
        const input = step.parentElement.querySelector('input'), size = Number(input.step) || 1, next = Math.round((num(input.value, 0) + size * Number(step.dataset.step)) / size) * size;
        input.value = String(Math.round(Math.max(Number(input.min), Math.min(Number(input.max), next)) * 100) / 100);
        write(input, input.value);
        return;
      }
      const choice = event.target.closest('button[data-set]');
      if (choice) { write(choice, choice.dataset.value); return; }
      const row = event.target.closest('[data-ftw-open]');
      if (row) { const id = row.dataset.ftwOpen; if (!pageShows(s.ui.page, id)) s.setPage(pageFor(s, [{ target: id, design: '' }]).id); api.open(id); return; }
      const design = event.target.closest('[data-ftw-design]');
      if (design) { s.setDesign(design.dataset.ftwDesign); api.open('page'); }
    });
    host.addEventListener('input', (event) => { if (event.target.matches('input[type=color][data-set]')) write(event.target, event.target.value); });
    host.addEventListener('change', (event) => {
      const control = event.target;
      if (!control.matches('[data-set]') || control.type === 'color') return;
      write(control, control.type === 'checkbox' ? control.checked : control.value);
      if (control.type === 'number') draw();
    });
    host.addEventListener('focusout', () => setTimeout(() => draw(), 0));
    $('[data-ftw-back]').addEventListener('click', () => { shownGroups = []; api.list(); });
    $('[data-ftw-close]')?.addEventListener('click', () => onClose());
    const off = s.subscribe((reason) => { if (reason !== 'status') draw(); });
    s.ready.then(() => { if (destroyed) return; if (options.groups?.length || options.open?.length) api.focus({ groups: options.groups, open: options.open }); else draw(); },
      () => { if (!destroyed) host.innerHTML = `<div class="ftw-state">${esc(s.error || L('theme_widgets_load_failed', 'The theme could not be loaded.'))}</div>`; });
    return api;
  }

  // --------------------------------------------------------- name and publish
  /** The theme for FirstMateEditorFrame.head: its name and state, undo and redo, and Publish, the same wherever it is open. */
  function head(s, { onPublished } = {}){
    const words = () => {
      const changes = s.def ? [...new Set(changesBetween(object(s.published), s.def).map((change) => TARGETS[change.target].label()))] : [];
      const what = changes.length ? `${changes.slice(0, 5).join(', ')}${changes.length > 5 ? '…' : ''}. ` : '';
      return what + L('theme_widgets_publish_tip', 'New documents use it. Documents already sent stay as they are.');
    };
    return {
      source: {
        get name(){ return clean(s.theme?.name); },
        async rename(name){ await api().patch(s.orgId, s.themeId, { name }); s.theme = { ...object(s.theme), name }; s.emit('status'); },
        state(){
          const version = Number(s.theme?.current_version || 0);
          if (['loading', 'saving', 'unsaved', 'retrying', 'conflict', 'error'].includes(s.status)) return { id: s.status, text: s.error, version };
          return { id: s.hasDraft || !version ? 'draft' : 'published', version };
        },
        subscribe: (fn) => s.subscribe(fn),
        retry: () => s.retry()
      },
      actions: () => [{ id: 'publish', label: L('theme_editor_publish', 'Publish'), icon: 'fa-rocket', tip: words(), primary: true, disabled: s.status === 'saving' || !(s.hasDraft || s.status === 'unsaved'),
        run: async () => { await s.publish(); if (s.status === 'published') onPublished?.(s); } }]
    };
  }
  /** Undo, redo and the settings button, put in the row of buttons over the page. */
  function drawTools(host, s, { onSettings } = {}){
    const make = (look, label, run, extra = '') => { const el = document.createElement('button'); el.type = 'button'; el.className = 'ftw-icon'; el.title = label; el.setAttribute('aria-label', label); el.innerHTML = icon(look); el.dataset.ftwTool = extra; el.addEventListener('click', run); host.append(el); return el; };
    const undo = make('fa-rotate-left', L('theme_widgets_undo', 'Undo'), () => s.undo(), 'undo'), redo = make('fa-rotate-right', L('theme_widgets_redo', 'Redo'), () => s.redo(), 'redo');
    const settings = onSettings ? make('fa-sliders', L('theme_widgets_settings', 'Settings'), onSettings, 'settings') : null;
    const sync = () => { undo.disabled = !s.canUndo(); redo.disabled = !s.canRedo(); };
    sync();
    return { off: s.subscribe(sync), open: (on) => settings?.setAttribute('aria-pressed', String(on)) };
  }
  /** Ctrl+Z and Ctrl+Shift+Z (or Y) while the editor is in front and nobody is typing somewhere else. */
  function keys(root, s, onEscape){
    const listen = (event) => {
      if (!root.isConnected || !root.offsetParent || event.defaultPrevented) return;
      const typing = event.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false])'), here = root.contains(event.target);
      if (event.key === 'Escape') { if (here && onEscape()) { event.preventDefault(); event.stopPropagation(); } return; }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || (typing && !here)) return;
      const key = event.key.toLowerCase(), redo = key === 'y' || (key === 'z' && event.shiftKey);
      if (key !== 'z' && !redo) return;
      event.preventDefault();
      if (here && typing) typing.blur();
      redo ? s.redo() : s.undo();
    };
    document.addEventListener('keydown', listen, true);
    return () => document.removeEventListener('keydown', listen, true);
  }
  /** The row over a widget that stands alone (beside a conversation, on a dashboard): the editor's own header. */
  async function mountBar(host, s, tools){
    const frame = await editorFrame();
    if (!frame?.head || !host.isConnected) return () => {};
    const parts = head(s), bar = frame.head({ ...parts, kind: 'theme', icon: 'fa-palette', untitled: L('theme_editor_untitled', 'Untitled theme') });
    bar.row(host, { tools });
    return () => bar.destroy();
  }

  // ---------------------------------------------------------------- widgets
  /** The editor: click a part of the page and its settings open beside it. */
  function mountEditor(root, options = {}){
    styles();
    const s = store(options.orgId, options.themeId), offs = [];
    if (options.design) s.setDesign(options.design);
    root.innerHTML = `<div class="ftw">${options.bar === false ? '' : '<div class="ftw-bar" data-ftw-bar></div>'}<div class="ftw-editwrap"><div class="ftw-editor" data-settings="closed"><div class="ftw-main" data-ftw-main></div><div class="ftw-side" data-ftw-side inert></div></div></div></div>`;
    const frame = root.querySelector('.ftw-editor'), side = root.querySelector('[data-ftw-side]'), sync = [];
    const isOpen = () => frame.dataset.settings === 'open';
    let picked = null;
    const setOpen = (open) => {
      frame.dataset.settings = open ? 'open' : 'closed';
      side.inert = !open;
      sync.forEach((fn) => fn(open));
      if (!open) { picked = null; stage.pick(null); }
    };
    const stage = mountStage(root.querySelector('[data-ftw-main]'), { store: s, options, onPick(next){ picked = next; setOpen(true); tray.open(next.target, next.at); } });
    const tray = mountTray(side, { store: s, options, onClose: () => setOpen(false),
      onShow(view){ const target = view.list ? '' : view.targets[0]; if (!isOpen()) return; if (picked?.target !== target) picked = target ? { target, key: '' } : null; stage.pick(picked); } });
    const tools = (host) => { const drawn = drawTools(host, s, { onSettings: () => { if (isOpen() && tray.view.list) setOpen(false); else { setOpen(true); tray.list(); } } }); sync.push(drawn.open); drawn.open(isOpen()); offs.push(drawn.off); };
    offs.push(keys(root, s, () => { if (!isOpen()) return false; setOpen(false); return true; }));
    if (options.bar !== false) void mountBar(root.querySelector('[data-ftw-bar]'), s, tools).then((off) => offs.push(off));
    if (words(options.groups).length || words(options.open).length || options.settings === true) setOpen(true);
    // The website page has only the brand to set, and a document page has it not.
    offs.push(s.subscribe((reason) => { if (reason !== 'page' && reason !== 'shown') return; const now = tray.view; if (!now.list && now.targets.some((id) => !pageShows(s.ui.page, id)) && isOpen()) { if (pageOf(s.ui.page).design) tray.list(); else tray.open('brand'); } }));
    return {
      store: s, ready: s.ready, tools,
      /** What the assistant asked for: a view (editor, preview, settings), groups to show or open, a page design. */
      focus({ view, groups, open, design } = {}){
        if (design) s.setDesign(design);
        if (view === 'preview') { setOpen(false); return; }
        if (groups === undefined && open === undefined) { if (view === 'settings') { setOpen(true); tray.list(); } return; }
        setOpen(true);
        tray.focus({ groups, open });
      },
      /** What is open, for the assistant ("make this bigger"): the sample page, and the part of it whose settings show. */
      showing(){
        const page = pageOf(s.ui.page), part = isOpen() && !tray.view.list ? tray.view.targets[0] : '';
        return { theme_page: String(page.design || page.id), ...(part ? { selected_id: part, selected_kind: 'theme part', selected_name: TARGETS[part].label() } : {}) };
      },
      destroy(){ offs.forEach((off) => off?.()); stage.destroy(); tray.destroy(); root.innerHTML = ''; s.release(); }
    };
  }
  /** One page to look at, with its strip. */
  function mountPreview(root, options = {}){
    styles();
    const s = options.store || store(options.orgId, options.themeId);
    if (options.design) s.setDesign(options.design);
    root.innerHTML = '<div class="ftw" data-ftw-main></div>';
    const stage = mountStage(root.firstElementChild, { store: s, options });
    return { store: s, ready: s.ready, setDesign: (id) => s.setDesign(id), destroy(){ stage.destroy(); root.innerHTML = ''; if (!options.store) s.release(); } };
  }
  /** The settings alone. */
  function mountSettings(root, options = {}){
    styles();
    const s = options.store || store(options.orgId, options.themeId), offs = [];
    root.innerHTML = `<div class="ftw">${options.bar === false ? '' : '<div class="ftw-bar" data-ftw-bar></div>'}<div style="flex:1;min-height:0" data-ftw-side></div></div>`;
    const tray = mountTray(root.querySelector('[data-ftw-side]'), { store: s, options, onClose: options.onClose });
    if (options.bar !== false) void mountBar(root.querySelector('[data-ftw-bar]'), s, (host) => offs.push(drawTools(host, s).off)).then((off) => offs.push(off));
    offs.push(keys(root, s, () => false));
    return { store: s, ready: s.ready, focus: tray.focus, destroy(){ offs.forEach((off) => off?.()); tray.destroy(); root.innerHTML = ''; if (!options.store) s.release(); } };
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
      root.innerHTML = `<div class="ftw"><div class="ftw-groups"><div class="ftw-pane is-list">${themes.length ? themes.map((theme) => `<button type="button" class="ftw-item" data-ftw-theme="${esc(theme.id)}">${icon('fa-palette')}<b>${esc(theme.name)}</b><em>${esc(theme.has_draft ? L('theme_widgets_unpublished', 'Unpublished changes') : '')}</em>${icon('fa-chevron-right')}</button>`).join('') : `<div class="ftw-state">${esc(L('theme_widgets_none', 'There are no themes yet.'))}</div>`}</div></div></div>`;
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

  global.FirstMateThemeWidgets = { mountEditor, mountPreview, mountSettings, head, store, GROUPS: GROUP_IDS, TARGETS: Object.keys(TARGETS), PAGES: PAGES.map((page) => page.id), DESIGNS: DESIGNS.map((design) => design.id) };
})(window);
