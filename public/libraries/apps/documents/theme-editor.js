/* public/libraries/apps/documents/theme-editor.js
 * The Template Studio theme editor (agent first). Three columns under the
 * theme's title bar:
 *   - left: the documents agent ("docs", FMDocAgentPanel, mode "theme"): people
 *     change a theme mainly by talking to it; its tools set every setting;
 *   - middle: whole sample pages drawn small and fit to the panel, with zoom;
 *     the sample is several pages (cover, scope with a table, pricing,
 *     signature) so layout problems show;
 *   - right: compact settings for fine adjustment, fitting without scrolling.
 *
 * A theme is its tokens (colors, fonts, spacing), text styles and page
 * designs (`page_masters`): one default design (match.role "*") and optional
 * variants for cover, pricing and signature pages that can be switched on and
 * off (`enabled`). Each design sets its page layout: margins (content_inset),
 * orientation, and whether content keeps clear of its artwork
 * (layout.clear_artwork, layout.artwork_gap_pt). The preview is drawn by
 * FMDocRenderer, which lays pages out with FMDocModel.applyThemeLayout, the
 * same layout the editor and the PDF use.
 *
 *   const editor = FirstMateThemeEditor.mount(el, {
 *     orgId, theme, definition, fonts, agent: true,
 *     onBack(), onRename(name), onSave(definition, publish) -> Promise<theme>
 *   });
 *   editor.destroy();
 */
(function(){
  'use strict';

  const NS = 'documents';
  const L = (key, fallback, vars) => globalThis.PlatformLanguage?.text(NS, key, fallback, vars) ?? fallback;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
  const clean = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const list = (value) => Array.isArray(value) ? value : [];
  const clone = (value) => { try { return structuredClone(value); } catch (e) { return JSON.parse(JSON.stringify(value ?? null)); } };
  const num = (value, fallback) => { const n = Number(value); return Number.isFinite(n) ? n : fallback; };
  const SIDES = ['top', 'right', 'bottom', 'left'];
  const VARIANTS = [
    { role: 'cover', label: () => L('theme_editor_variant_cover', 'Cover') },
    { role: 'pricing', label: () => L('theme_editor_variant_pricing', 'Pricing') },
    { role: 'signature', label: () => L('theme_editor_variant_signature', 'Signature') }
  ];
  const STYLE_ROWS = [
    { key: 'h1', label: () => L('theme_editor_style_h1', 'Heading 1') },
    { key: 'h2', label: () => L('theme_editor_style_h2', 'Heading 2') },
    { key: 'body', label: () => L('theme_editor_style_body', 'Body') },
    { key: 'caption', label: () => L('theme_editor_style_caption', 'Caption') },
    { key: 'legal', label: () => L('theme_editor_style_legal', 'Legal') }
  ];
  const COLOR_TOKENS = [
    { key: 'primary', label: () => L('theme_editor_color_primary', 'Primary'), fallback: '#2563eb' },
    { key: 'accent', label: () => L('theme_editor_color_accent', 'Accent'), fallback: '#bfdbfe' },
    { key: 'text', label: () => L('theme_editor_color_text', 'Text'), fallback: '#111827' },
    { key: 'muted', label: () => L('theme_editor_color_muted', 'Muted'), fallback: '#667085' }
  ];
  const STYLE_COLORS = ['var(--fm-text)', 'var(--fm-primary)', 'var(--fm-accent)', 'var(--fm-color-muted)'];

  // ------------------------------------------------------------ theme model
  const roleOf = (master) => clean(object(object(master).match).role) || '*';
  function defaultMaster(def) {
    return list(def.page_masters).find((master) => roleOf(master) === '*') || null;
  }
  function variantMaster(def, role) {
    return list(def.page_masters).find((master) => roleOf(master) === role) || null;
  }
  /** Every theme has a default design; one is added when a theme has none. */
  function ensureDefault(def) {
    def.page_masters = list(def.page_masters);
    let master = defaultMaster(def);
    if (!master) {
      master = { id: 'm_default', name: L('theme_editor_default_page', 'Default page'), match: { role: '*' }, chrome: [], content_inset: { top: 72, right: 72, bottom: 72, left: 72 } };
      def.page_masters.push(master);
    }
    return master;
  }
  /** Turn a variant design on, made from the default design the first time. */
  function enableVariant(def, role) {
    let master = variantMaster(def, role);
    if (master) { master.enabled = true; return master; }
    const base = clone(ensureDefault(def));
    master = Object.assign(base, { id: `m_${role}_${Math.random().toString(36).slice(2, 7)}`, name: VARIANTS.find((v) => v.role === role)?.label() || role, match: { role }, enabled: true });
    def.page_masters.push(master);
    return master;
  }
  function textColor(value, fallback) {
    const raw = typeof value === 'object' && value ? clean(value.fallback) : clean(value);
    return /^#[0-9a-f]{6}$/i.test(raw) ? raw : fallback;
  }
  /** A color set here is this theme's own value (it stops following the company brand color). */
  function setColor(colors, key, hex) {
    colors[key] = hex;
  }
  function styleOf(def, key) {
    def.type_styles = object(def.type_styles);
    const style = def.type_styles[key] = object(def.type_styles[key]);
    return Object.keys(object(style.font)).length ? style.font : style;
  }

  // ----------------------------------------------------------- sample pages
  let seq = 0;
  const nid = (prefix) => `${prefix}_tes${(seq += 1).toString(36)}`;
  const flowFrame = (h) => ({ x: 0, y: 0, w: 0, h: h ?? 'auto', rotation: 0, z: 0, layout: 'flow', constraints: { h: 'left', v: 'top' } });
  function text(style, value, extra = {}) {
    return { id: nid('nd'), type: 'text', name: '', frame: flowFrame(), style: extra.style || {}, visible: true, anchor: 'flow',
      props: { blocks: [{ id: nid('blk'), type: 'paragraph', align: extra.align || 'left', style_ref: style, runs: [{ text: value }] }], valign: 'top', line_height: 1.4 } };
  }
  function spacer(h) {
    return { id: nid('nd'), type: 'frame', name: 'Spacer', frame: flowFrame(h), style: {}, visible: true, anchor: 'flow', children: [],
      props: { flow: { direction: 'column', gap: 0, padding: [0, 0, 0, 0], align: 'stretch', wrap: false }, overflow: 'visible' } };
  }
  function table(columns, rows, extra = {}) {
    return { id: nid('nd'), type: 'table', name: 'Table', frame: flowFrame(), style: { font: { family: 'var(--fm-body-font)', size_pt: 9.5, color: 'var(--fm-text)' } }, visible: true, anchor: 'flow',
      props: { columns, header: true, row_stripe: !!extra.stripe, border_color: '#d7dce3', cell_padding_pt: 5,
        rows: rows.map((cells, index) => ({ cells: cells.map((value) => ({ text: value, fill: index === 0 ? 'color-mix(in srgb, var(--fm-primary) 12%, white)' : undefined })) })) } };
  }
  function signatureLine(label) {
    return { id: nid('nd'), type: 'frame', name: label, frame: flowFrame(), visible: true, anchor: 'flow',
      style: { stroke: { color: 'var(--fm-text)', width_pt: 0.75, sides: ['top'] } },
      props: { flow: { direction: 'column', gap: 2, padding: [36, 0, 0, 0], align: 'stretch', wrap: false }, overflow: 'visible' },
      children: [text('caption', label, { style: { font: { color: 'var(--fm-color-muted)' } } })] };
  }
  function page(role, name, children) {
    return { id: nid('pg'), role, name, children: [{
      id: nid('nd'), type: 'frame', name: 'Body', frame: { x: 72, y: 72, w: 468, h: 648, rotation: 0, z: 0, layout: 'flow', constraints: { h: 'stretch', v: 'top' } },
      style: {}, visible: true, props: { flow: { direction: 'column', gap: 9, padding: [0, 0, 0, 0], align: 'stretch', wrap: false }, overflow: 'hidden', page_region: 'body' }, children
    }] };
  }
  /** Realistic multi-page sample content: a cover, a scope page with a table, a pricing page, a signature page. */
  function sampleDocument() {
    seq = 0;
    const lines = [
      [L('theme_editor_sample_item', 'Item'), L('theme_editor_sample_qty', 'Qty'), L('theme_editor_sample_unit', 'Unit'), L('theme_editor_sample_amount', 'Amount')],
      ['Tear off existing roof (2 layers)', '28 sq', '$95.00', '$2,660.00'],
      ['Synthetic underlayment', '28 sq', '$38.00', '$1,064.00'],
      ['Architectural shingles, Charcoal', '30 sq', '$165.00', '$4,950.00'],
      ['Ridge vent', '42 lf', '$9.50', '$399.00'],
      ['Drip edge and flashing', '1 job', '$740.00', '$740.00'],
      ['Gutter guards', '120 lf', '$7.25', '$870.00']
    ];
    const cols = [{ width_frac: 0.52 }, { width_frac: 0.14, align: 'right' }, { width_frac: 0.15, align: 'right' }, { width_frac: 0.19, align: 'right' }];
    return {
      schema_version: 1, kind: 'document',
      settings: { paper: { size: 'letter', orientation: 'portrait' }, locale: 'en-US', base_font_pt: 11 },
      params: {}, computed: {}, outputs: {}, metadata: { theme_sample: true }, chains: {},
      pages: [
        page('cover', L('theme_editor_variant_cover', 'Cover'), [
          text('caption', 'PROJECT PROPOSAL', { style: { font: { weight: 800, color: 'var(--fm-primary)' } } }),
          text('h1', 'Roof replacement'),
          text('h2', 'Prepared for Jordan Customer · 123 Main Street, Springfield'),
          spacer(12),
          text('body', 'Thank you for the opportunity to look at your home. This proposal covers a complete tear-off and replacement of the main roof, new ventilation and flashing, and gutter guards on the front elevation.'),
          text('body', 'Every page of this document follows the theme: its margins, its orientation, its fonts and colors, and the space its artwork claims.'),
          spacer(18),
          text('caption', 'Prepared by Alex Estimator · December 18, 2026', { style: { font: { color: 'var(--fm-color-muted)' } } })
        ]),
        page('body', L('theme_editor_sample_scope', 'Scope'), [
          text('h1', 'Scope of work'),
          text('body', 'We remove both existing layers down to the deck, replace any soft decking at the unit price below, and install synthetic underlayment over the whole roof with ice and water shield in the valleys and along the eaves.'),
          text('h2', 'Materials'),
          table([{ width_frac: 0.4 }, { width_frac: 0.6 }], [
            ['Component', 'Specification'],
            ['Shingles', 'Architectural, lifetime limited warranty, Charcoal'],
            ['Underlayment', 'Synthetic, 10 sq rolls'],
            ['Ventilation', 'Shingle-over ridge vent, 42 lf'],
            ['Flashing', 'Pre-finished aluminum drip edge, step flashing']
          ], { stripe: true }),
          text('h2', 'Schedule'),
          text('body', 'Work takes two days once materials are delivered. We protect landscaping with tarps, run a magnetic sweep of the yard each evening, and haul away all debris.'),
          text('legal', 'Decking replacement beyond the first two sheets is billed at $85 per sheet and only with your approval.')
        ]),
        page('pricing', L('theme_editor_variant_pricing', 'Pricing'), [
          text('h1', 'Investment'),
          table(cols, lines.concat([['Subtotal', '', '', '$10,683.00'], ['Tax (6%)', '', '', '$640.98'], ['Total', '', '', '$11,323.98']]), { stripe: true }),
          text('body', 'A 30% deposit schedules the work. The balance is due when the job is complete and you have walked it with us.'),
          text('caption', 'Prices are valid for 30 days.', { style: { font: { color: 'var(--fm-color-muted)' } } })
        ]),
        page('signature', L('theme_editor_variant_signature', 'Signature'), [
          text('h1', 'Acceptance'),
          text('body', 'By signing below you accept this proposal and its terms, and authorize us to order materials and schedule the work.'),
          spacer(20),
          signatureLine('Customer signature'),
          signatureLine('Date'),
          spacer(12),
          signatureLine('Company representative'),
          text('legal', 'You may cancel this agreement within three business days of signing by written notice.')
        ])
      ]
    };
  }

  // ------------------------------------------------------------------ styles
  function ensureCss() {
    if (document.getElementById('fm-theme-editor-css')) return;
    const style = document.createElement('style');
    style.id = 'fm-theme-editor-css';
    style.textContent = `
.fmte{position:absolute;inset:0;display:flex;flex-direction:column;background:#f4f6fa;color:#1d2939;font-size:12.5px;container:fmte/size}
.fmte-top{display:flex;align-items:center;gap:8px;padding:8px 12px;background:#fff;border-bottom:1px solid #e6e9f0;flex:0 0 auto;min-width:0}
.fmte-top .fmte-title{font-size:16px;font-weight:800;border:1px solid transparent;border-radius:8px;padding:4px 8px;min-width:120px;max-width:420px;flex:0 1 auto;background:transparent;color:#101828}
.fmte-top .fmte-title:hover,.fmte-top .fmte-title:focus{border-color:#d0d5dd;outline:none;background:#fff}
.fmte-chip{font-size:11px;font-weight:700;border-radius:999px;padding:2px 8px;background:#eef2f7;color:#475467;white-space:nowrap}
.fmte-chip.active{background:#e7f6ec;color:#067647}
.fmte-state{font-size:11.5px;color:#667085;white-space:nowrap}
.fmte-state.dirty{color:#b54708}
.fmte-actions{margin-left:auto;display:flex;gap:6px}
.fmte-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 11px;border-radius:8px;border:1px solid #d0d5dd;background:#fff;color:#344054;font-weight:700;font-size:12px;cursor:pointer;white-space:nowrap}
.fmte-btn:hover{border-color:#98a2b3}
.fmte-btn.primary{background:var(--primary,#175cd3);border-color:var(--primary,#175cd3);color:var(--fmdx-on-primary,#fff)}
.fmte-btn:disabled{opacity:.6;cursor:default}
.fmte-icon{width:30px;height:30px;border-radius:8px;border:1px solid #e4e7ec;background:#fff;color:#475467;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:0 0 auto}
.fmte-icon:hover{border-color:#98a2b3;color:#101828}
.fmte-icon.on{background:#eef4ff;border-color:var(--primary,#175cd3);color:var(--primary,#175cd3)}
.fmte-main{flex:1;min-height:0;display:grid;grid-template-columns:minmax(260px,320px) minmax(0,1fr) minmax(260px,300px)}
.fmte-agent{border-right:1px solid #e6e9f0;background:#fff;min-height:0;display:flex;flex-direction:column}
.fmte-agent-off{padding:14px;color:#667085}
.fmte-stage{min-width:0;min-height:0;display:flex;flex-direction:column}
.fmte-stagebar{display:flex;align-items:center;gap:6px;padding:7px 10px;flex:0 0 auto}
.fmte-stagebar .fmte-zoom{font-variant-numeric:tabular-nums;min-width:44px;text-align:center;color:#475467;font-weight:700}
.fmte-stagebar .fmte-hint{margin-left:auto;color:#667085;font-size:11.5px}
.fmte-pages{flex:1;min-height:0;overflow:auto;padding:4px 14px 18px;display:flex;flex-wrap:wrap;align-content:flex-start;justify-content:center;gap:14px}
.fmte-page{display:flex;flex-direction:column;align-items:center;gap:4px}
.fmte-page-sheet{box-shadow:0 1px 3px rgba(16,24,40,.12),0 0 0 1px rgba(16,24,40,.06);background:#fff;overflow:hidden;position:relative}
.fmte-page-sheet.focus{box-shadow:0 0 0 2px var(--primary-readable,var(--primary,#175cd3)),0 2px 8px rgba(16,24,40,.18)}
.fmte-page-sheet .fmte-margin-guide{position:absolute;border:1px dashed rgba(23,92,211,.55);pointer-events:none;z-index:5}
.fmte-page-label{font-size:11px;color:#667085;font-weight:700}
.fmte-settings{border-left:1px solid #e6e9f0;background:#fff;min-height:0;overflow:auto;padding:8px 10px;display:flex;flex-direction:column;gap:9px}
.fmte-sec{display:flex;flex-direction:column;gap:5px}
.fmte-sec>h4{margin:0;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:#667085;font-weight:800;display:flex;align-items:center;gap:6px}
.fmte-row{display:flex;align-items:center;gap:6px;min-width:0}
.fmte-row>label{color:#475467;font-weight:650;white-space:nowrap}
.fmte-seg{display:flex;flex-wrap:wrap;gap:4px}
.fmte-seg button{height:26px;padding:0 9px;border-radius:7px;border:1px solid #e4e7ec;background:#fff;color:#475467;font-weight:700;font-size:11.5px;cursor:pointer;display:inline-flex;align-items:center;gap:5px}
.fmte-seg button.sel{border-color:var(--primary,#175cd3);background:#eef4ff;color:var(--primary,#175cd3)}
.fmte-seg button.off{color:#98a2b3;border-style:dashed}
.fmte-seg button .dot{width:7px;height:7px;border-radius:50%;background:#12b76a}
.fmte-seg button.off .dot{background:#d0d5dd}
.fmte-switch{display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:#344054;font-weight:650}
.fmte-switch input{margin:0}
.fmte-margins{display:grid;grid-template-columns:repeat(4,1fr);gap:4px}
.fmte-margins label{display:flex;flex-direction:column;gap:1px;font-size:10px;color:#667085;font-weight:700}
.fmte-num{width:100%;height:26px;border:1px solid #d0d5dd;border-radius:6px;padding:0 5px;font:inherit;font-size:12px;color:#101828;background:#fff;box-sizing:border-box;font-variant-numeric:tabular-nums}
.fmte-num.small{width:58px}
.fmte-claims{font-size:11px;color:#667085}
.fmte-swatches{display:grid;grid-template-columns:repeat(4,1fr);gap:5px}
.fmte-swatch{display:flex;flex-direction:column;gap:2px;font-size:10px;font-weight:700;color:#667085}
.fmte-swatch input{width:100%;height:24px;padding:0;border:1px solid #d0d5dd;border-radius:6px;background:#fff;cursor:pointer}
.fmte-select{height:26px;border:1px solid #d0d5dd;border-radius:6px;padding:0 15px 0 5px;font:inherit;font-size:12px;color:#101828;min-width:0;width:100%;box-sizing:border-box;-webkit-appearance:none;appearance:none;background:#fff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='5'%3E%3Cpath d='M0 0l4 5 4-5z' fill='%23667085'/%3E%3C/svg%3E") no-repeat right 5px center;text-overflow:ellipsis}
.fmte-fonts{display:grid;grid-template-columns:1fr 1fr;gap:5px}
.fmte-fonts label{display:flex;flex-direction:column;gap:1px;font-size:10px;font-weight:700;color:#667085;min-width:0}
.fmte-styles{display:grid;grid-template-columns:minmax(52px,1fr) 66px 48px 50px 20px;gap:3px 4px;align-items:center}
.fmte-styles .hd{font-size:10px;font-weight:700;color:#98a2b3}
.fmte-styles .nm{font-weight:700;color:#344054;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fmte-styles .sw{width:20px;height:20px;border-radius:5px;border:1px solid #d0d5dd;cursor:pointer;padding:0}
@container fmte (max-width: 1100px){
  .fmte-main{grid-template-columns:minmax(240px,280px) minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
  .fmte-settings{grid-column:1 / -1;grid-row:2;border-left:0;border-top:1px solid #e6e9f0;max-height:42cqh;display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));align-items:start}
}
@container fmte (max-width: 760px){
  .fmte-main{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(260px,1fr) auto minmax(220px,36cqh);overflow:auto}
  .fmte-stage{grid-row:1}
  .fmte-settings{grid-row:2;max-height:none}
  .fmte-agent{grid-row:3;border-right:0;border-top:1px solid #e6e9f0}
  .fmte-top .fmte-state,.fmte-top .fmte-chip.ver{display:none}
  .fmte-stagebar .fmte-hint{display:none}
}
@container fmte (max-width: 520px){
  .fmte-top{gap:6px;padding:8px}
  .fmte-top .fmte-title{min-width:0;flex:1 1 auto}
  .fmte-top .fmte-chip{display:none}
  .fmte-btn-label{display:none}
}`;
    document.head.appendChild(style);
  }

  // ------------------------------------------------------------------ mount
  function mount(root, options = {}) {
    if (!root) throw new Error('FirstMateThemeEditor.mount: an element is required');
    ensureCss();
    const M = window.FMDocModel;
    const state = {
      theme: object(options.theme),
      def: clone(object(options.definition)),
      design: '*',            // the page design being adjusted: '*' (default) or a variant role
      zoom: 0,                // 0 = fit the panel
      dirty: false,
      handles: [],
      agent: null,
      timer: 0,
      destroyed: false
    };
    ensureDefault(state.def);
    state.def.tokens = object(state.def.tokens);
    const fonts = list(options.fonts).length ? list(options.fonts) : ['Montserrat', 'Inter', 'Roboto', 'Open Sans', 'Lato', 'Georgia', 'Merriweather', 'Playfair Display'];

    root.innerHTML = `
      <div class="fmte" data-theme-editor>
        <header class="fmte-top">
          <button type="button" class="fmte-icon" data-te-back title="${esc(L('theme_editor_back', 'Back to themes'))}" aria-label="${esc(L('theme_editor_back', 'Back to themes'))}"><i class="fas fa-arrow-left"></i></button>
          <input class="fmte-title" data-te-name value="${esc(clean(state.theme.name) || L('theme_editor_untitled', 'Untitled theme'))}" spellcheck="false" aria-label="${esc(L('theme_editor_name', 'Theme name'))}">
          <span class="fmte-chip ${clean(state.theme.status).toLowerCase() === 'active' ? 'active' : ''}">${esc(clean(state.theme.status) || 'draft')}</span>
          <span class="fmte-chip ver" data-te-version>v${esc(Number(state.theme.current_version || 0))}</span>
          <span class="fmte-state" data-te-state></span>
          <div class="fmte-actions">
            <button type="button" class="fmte-btn" data-te-save title="${esc(L('theme_editor_save', 'Save draft'))}"><i class="fas fa-floppy-disk"></i><span class="fmte-btn-label">${esc(L('theme_editor_save', 'Save draft'))}</span></button>
            <button type="button" class="fmte-btn primary" data-te-publish title="${esc(L('theme_editor_publish', 'Publish'))}"><i class="fas fa-rocket"></i><span class="fmte-btn-label">${esc(L('theme_editor_publish', 'Publish'))}</span></button>
          </div>
        </header>
        <div class="fmte-main">
          <aside class="fmte-agent" data-te-agent></aside>
          <section class="fmte-stage">
            <div class="fmte-stagebar">
              <button type="button" class="fmte-icon" data-te-zoom="-1" title="${esc(L('theme_editor_zoom_out', 'Smaller pages'))}"><i class="fas fa-minus"></i></button>
              <span class="fmte-zoom" data-te-zoom-label></span>
              <button type="button" class="fmte-icon" data-te-zoom="1" title="${esc(L('theme_editor_zoom_in', 'Larger pages'))}"><i class="fas fa-plus"></i></button>
              <button type="button" class="fmte-icon" data-te-zoom="0" title="${esc(L('theme_editor_zoom_fit', 'Fit pages to the panel'))}"><i class="fas fa-expand"></i></button>
              <button type="button" class="fmte-icon on" data-te-guides title="${esc(L('theme_editor_guides', 'Show the margins'))}"><i class="fas fa-border-none"></i></button>
              <span class="fmte-hint">${esc(L('theme_editor_sample_hint', 'Sample proposal: cover, scope, pricing and signature pages'))}</span>
            </div>
            <div class="fmte-pages" data-te-pages></div>
          </section>
          <aside class="fmte-settings" data-te-settings></aside>
        </div>
      </div>`;
    const $ = (sel) => root.querySelector(sel);
    let guides = true;

    function setState(text, kind) {
      const el = $('[data-te-state]');
      if (el) { el.textContent = text || ''; el.className = `fmte-state ${kind || ''}`; }
    }
    function changed(options2 = {}) {
      state.dirty = true;
      setState(L('theme_editor_unsaved', 'Unsaved changes'), 'dirty');
      if (options2.settings !== false) renderSettings();
      schedulePreview();
    }

    // ------------------------------------------------------------ settings
    function designMaster() {
      return state.design === '*' ? ensureDefault(state.def) : variantMaster(state.def, state.design);
    }
    function renderSettings() {
      const host = $('[data-te-settings]');
      if (!host) return;
      const def = state.def;
      const tokens = def.tokens = object(def.tokens);
      const colors = tokens.colors = object(tokens.colors);
      const fontTokens = tokens.fonts = object(tokens.fonts);
      const spacing = tokens.spacing = object(tokens.spacing);
      const master = designMaster();
      const usingDefault = state.design !== '*' && (!master || master.enabled === false);
      const shown = usingDefault ? ensureDefault(def) : master;
      const layout = M?.themePageLayout ? M.themePageLayout(def, { role: state.design === '*' ? 'body' : state.design }, null) : null;
      const inset = object(shown.content_inset);
      const margin = (side) => num(inset[side], num(spacing[`page_margin_${side}_pt`], num(spacing.page_margin_pt, 72)));
      const orientation = clean(shown.orientation) || 'portrait';
      const clear = object(shown.layout).clear_artwork !== false;
      const gap = num(object(shown.layout).artwork_gap_pt, 18);
      const claimed = layout ? SIDES.filter((side) => layout.margins[side] > margin(side) + 0.5) : [];
      const fontSelect = (key, value) => `<select class="fmte-select" data-te-font="${key}">${fonts.map((font) => `<option value="${esc(font)}" ${clean(value).startsWith(`"${font}"`) || clean(value) === font ? 'selected' : ''}>${esc(font)}</option>`).join('')}${fonts.some((font) => clean(value).startsWith(`"${font}"`) || clean(value) === font) || !clean(value) ? '' : `<option value="${esc(value)}" selected>${esc(clean(value).split(',')[0].replace(/"/g, ''))}</option>`}</select>`;
      host.innerHTML = `
        <div class="fmte-sec">
          <h4 title="${esc(L('theme_editor_pages_tip', 'One default page design for every page; cover, pricing and signature pages can have their own design. Switch a variant off to use the default design for those pages.'))}"><i class="fas fa-file"></i>${esc(L('theme_editor_pages', 'Page designs'))}</h4>
          <div class="fmte-seg" role="tablist">
            <button type="button" data-te-design="*" class="${state.design === '*' ? 'sel' : ''}"><span class="dot"></span>${esc(L('theme_editor_default_page', 'Default page'))}</button>
            ${VARIANTS.map((variant) => {
              const vm = variantMaster(def, variant.role);
              const on = !!vm && vm.enabled !== false;
              return `<button type="button" data-te-design="${variant.role}" class="${state.design === variant.role ? 'sel' : ''} ${on ? '' : 'off'}" title="${esc(on ? L('theme_editor_variant_on', 'Has its own design') : L('theme_editor_variant_off', 'Uses the default design'))}"><span class="dot"></span>${esc(variant.label())}</button>`;
            }).join('')}
          </div>
          ${state.design === '*' ? '' : `<label class="fmte-switch"><input type="checkbox" data-te-variant-on ${usingDefault ? '' : 'checked'}>${esc(L('theme_editor_variant_toggle', 'Own design for these pages'))}</label>`}
        </div>
        <div class="fmte-sec" ${usingDefault ? 'style="opacity:.55;pointer-events:none"' : ''}>
          <h4><i class="fas fa-ruler-combined"></i>${esc(L('theme_editor_layout', 'Layout'))}</h4>
          <div class="fmte-row">
            <label>${esc(L('theme_editor_orientation', 'Orientation'))}</label>
            <button type="button" class="fmte-icon ${orientation === 'portrait' ? 'on' : ''}" data-te-orient="portrait" title="${esc(L('theme_editor_portrait', 'Portrait'))}" aria-label="${esc(L('theme_editor_portrait', 'Portrait'))}"><i class="far fa-file"></i></button>
            <button type="button" class="fmte-icon ${orientation === 'landscape' ? 'on' : ''}" data-te-orient="landscape" title="${esc(L('theme_editor_landscape', 'Landscape'))}" aria-label="${esc(L('theme_editor_landscape', 'Landscape'))}"><i class="far fa-file fa-rotate-90"></i></button>
          </div>
          <div class="fmte-margins" title="${esc(L('theme_editor_margins_tip', 'Page margins in points (72 pt = 1 inch). Content always stays inside them.'))}">
            ${SIDES.map((side) => `<label>${esc({ top: L('theme_editor_top', 'Top'), right: L('theme_editor_right', 'Right'), bottom: L('theme_editor_bottom', 'Bottom'), left: L('theme_editor_left', 'Left') }[side])}<input class="fmte-num" type="number" min="0" max="400" step="1" data-te-margin="${side}" value="${esc(margin(side))}"></label>`).join('')}
          </div>
          <div class="fmte-row">
            <label class="fmte-switch" title="${esc(L('theme_editor_clear_tip', 'Artwork along a page edge widens that margin so content never sits on it.'))}"><input type="checkbox" data-te-clear ${clear ? 'checked' : ''}>${esc(L('theme_editor_clear', 'Keep content clear of artwork'))}</label>
          </div>
          <div class="fmte-row">
            <label>${esc(L('theme_editor_gap', 'Gap from artwork'))}</label><input class="fmte-num small" type="number" min="0" max="200" step="1" data-te-gap value="${esc(gap)}" ${clear ? '' : 'disabled'}>
            <span class="fmte-claims">${claimed.length ? esc(L('theme_editor_claimed', 'Artwork widens: {sides}', { sides: claimed.join(', ') }).replace('{sides}', claimed.join(', '))) : ''}</span>
          </div>
        </div>
        <div class="fmte-sec">
          <h4 title="${esc(L('theme_editor_colors_tip', 'New themes start with the company colors; these belong to this theme.'))}"><i class="fas fa-droplet"></i>${esc(L('theme_editor_colors', 'Colors'))}</h4>
          <div class="fmte-swatches">${COLOR_TOKENS.map((token) => `<label class="fmte-swatch">${esc(token.label())}<input type="color" data-te-color="${token.key}" value="${esc(textColor(colors[token.key], token.fallback))}"></label>`).join('')}</div>
        </div>
        <div class="fmte-sec">
          <h4><i class="fas fa-font"></i>${esc(L('theme_editor_fonts', 'Fonts'))}</h4>
          <div class="fmte-fonts">
            <label>${esc(L('theme_editor_font_display', 'Headings'))}${fontSelect('display', fontTokens.display)}</label>
            <label>${esc(L('theme_editor_font_body', 'Body'))}${fontSelect('body', fontTokens.body)}</label>
          </div>
        </div>
        <div class="fmte-sec">
          <h4><i class="fas fa-paragraph"></i>${esc(L('theme_editor_text_styles', 'Text styles'))}</h4>
          <div class="fmte-styles">
            <span class="hd"></span><span class="hd">${esc(L('theme_editor_font', 'Font'))}</span><span class="hd">${esc(L('theme_editor_size', 'Size'))}</span><span class="hd">${esc(L('theme_editor_weight', 'Weight'))}</span><span class="hd"></span>
            ${STYLE_ROWS.filter((row) => object(def.type_styles)[row.key] || ['h1', 'h2', 'body'].includes(row.key)).map((row) => {
              const style = styleOf(def, row.key);
              const family = clean(style.family) || 'var(--fm-body-font)';
              const color = clean(style.color) || 'var(--fm-text)';
              return `<span class="nm">${esc(row.label())}</span>
                <select class="fmte-select" data-te-style="${row.key}" data-prop="family"><option value="var(--fm-display-font)" ${family.includes('display') ? 'selected' : ''}>${esc(L('theme_editor_font_display', 'Headings'))}</option><option value="var(--fm-body-font)" ${family.includes('display') ? '' : 'selected'}>${esc(L('theme_editor_font_body', 'Body'))}</option></select>
                <input class="fmte-num" type="number" min="5" max="96" step="0.5" data-te-style="${row.key}" data-prop="size_pt" value="${esc(num(style.size_pt, 11))}">
                <select class="fmte-select" data-te-style="${row.key}" data-prop="weight">${[300, 400, 500, 600, 700, 800, 900].map((w) => `<option value="${w}" ${num(style.weight, 400) === w ? 'selected' : ''}>${w}</option>`).join('')}</select>
                <button type="button" class="sw" data-te-style-color="${row.key}" style="background:${esc(color)}" title="${esc(L('theme_editor_style_color', 'Color: click to cycle text, primary, accent, muted'))}"></button>`;
            }).join('')}
          </div>
          <div class="fmte-row"><label>${esc(L('theme_editor_spacing', 'Space between blocks'))}</label><input class="fmte-num small" type="number" min="0" max="80" step="1" data-te-spacing value="${esc(num(spacing.gap_pt, 12))}"></div>
        </div>`;
      host.querySelectorAll('[data-te-design]').forEach((button) => button.addEventListener('click', () => {
        state.design = button.dataset.teDesign;
        renderSettings();
        focusPreview();
      }));
      host.querySelector('[data-te-variant-on]')?.addEventListener('change', (event) => {
        if (event.target.checked) enableVariant(def, state.design);
        else { const vm = variantMaster(def, state.design); if (vm) vm.enabled = false; }
        changed();
      });
      const target = () => designMaster() || ensureDefault(def);
      host.querySelectorAll('[data-te-orient]').forEach((button) => button.addEventListener('click', () => {
        target().orientation = button.dataset.teOrient;
        changed();
      }));
      host.querySelectorAll('[data-te-margin]').forEach((input) => input.addEventListener('change', () => {
        const m = target();
        m.content_inset = Object.assign({ top: margin('top'), right: margin('right'), bottom: margin('bottom'), left: margin('left') }, object(m.content_inset));
        m.content_inset[input.dataset.teMargin] = Math.max(0, Math.min(400, num(input.value, 0)));
        changed();
      }));
      host.querySelector('[data-te-clear]')?.addEventListener('change', (event) => {
        const m = target();
        m.layout = Object.assign({}, object(m.layout), { clear_artwork: event.target.checked });
        changed();
      });
      host.querySelector('[data-te-gap]')?.addEventListener('change', (event) => {
        const m = target();
        m.layout = Object.assign({}, object(m.layout), { artwork_gap_pt: Math.max(0, Math.min(200, num(event.target.value, 18))) });
        changed();
      });
      host.querySelectorAll('[data-te-color]').forEach((input) => input.addEventListener('input', () => {
        setColor(colors, input.dataset.teColor, input.value);
        changed({ settings: false });
      }));
      host.querySelectorAll('[data-te-font]').forEach((select) => select.addEventListener('change', () => {
        const family = select.value;
        fontTokens[select.dataset.teFont] = family.includes(',') ? family : `"${family}", "Helvetica Neue", Helvetica, Arial, sans-serif`;
        changed();
      }));
      host.querySelectorAll('[data-te-style]').forEach((input) => input.addEventListener('change', () => {
        const style = styleOf(def, input.dataset.teStyle);
        const prop = input.dataset.prop;
        style[prop] = prop === 'family' ? input.value : num(input.value, prop === 'weight' ? 400 : 11);
        if (!style.family) style.family = 'var(--fm-body-font)';
        changed();
      }));
      host.querySelectorAll('[data-te-style-color]').forEach((button) => button.addEventListener('click', () => {
        const style = styleOf(def, button.dataset.teStyleColor);
        const at = STYLE_COLORS.indexOf(clean(style.color));
        style.color = STYLE_COLORS[(at + 1) % STYLE_COLORS.length];
        changed();
      }));
      host.querySelector('[data-te-spacing]')?.addEventListener('change', (event) => {
        spacing.gap_pt = Math.max(0, num(event.target.value, 12));
        changed();
      });
    }

    // ------------------------------------------------------------- preview
    const sample = sampleDocument();
    function schedulePreview(delay = 180) {
      clearTimeout(state.timer);
      state.timer = setTimeout(renderPreview, delay);
    }
    function destroyPreview() {
      for (const handle of state.handles) { try { handle.destroy(); } catch (e) {} }
      state.handles = [];
    }
    function pageSizes() {
      const laid = M?.applyThemeLayout ? M.applyThemeLayout(sample, state.def) : sample;
      return { laid, sizes: list(laid.pages).map((page) => (M?.pagePaper ? M.pagePaper(laid, page) : { w_pt: 612, h_pt: 792 })) };
    }
    /** Fit: every page visible at once in the panel (we look at layout, not text). */
    function fitScale(sizes) {
      const host = $('[data-te-pages]');
      const width = Math.max(200, (host?.clientWidth || 800) - 28);
      const height = Math.max(200, (host?.clientHeight || 600) - 30);
      const pxW = sizes.map((s) => s.w_pt * 96 / 72);
      const pxH = Math.max(...sizes.map((s) => s.h_pt * 96 / 72));
      let best = 0.2;
      for (let cols = 1; cols <= sizes.length; cols += 1) {
        const rows = Math.ceil(sizes.length / cols);
        const rowWidth = Math.max(...Array.from({ length: rows }, (_, r) => pxW.slice(r * cols, r * cols + cols).reduce((a, b) => a + b, 0) + 14 * (cols - 1)));
        const scale = Math.min(width / rowWidth, (height - rows * 22 - 14 * (rows - 1)) / (rows * pxH));
        if (scale > best) best = scale;
      }
      return Math.max(0.12, Math.min(1.2, best));
    }
    function renderPreview() {
      const host = $('[data-te-pages]');
      if (!host || state.destroyed) return;
      destroyPreview();
      if (!window.FMDocRenderer?.render) {
        host.innerHTML = `<p class="fmte-agent-off">${esc(L('theme_editor_no_renderer', 'The document renderer is not loaded.'))}</p>`;
        return;
      }
      const { laid, sizes } = pageSizes();
      const scale = state.zoom > 0 ? state.zoom : fitScale(sizes);
      const label = $('[data-te-zoom-label]');
      if (label) label.textContent = `${Math.round(scale * 100)}%`;
      host.innerHTML = '';
      sample.pages.forEach((page, index) => {
        const size = sizes[index] || { w_pt: 612, h_pt: 792 };
        const wrap = document.createElement('div');
        wrap.className = 'fmte-page';
        wrap.dataset.role = page.role;
        const sheet = document.createElement('div');
        sheet.className = 'fmte-page-sheet';
        sheet.style.width = `${size.w_pt * 96 / 72 * scale}px`;
        sheet.style.height = `${size.h_pt * 96 / 72 * scale}px`;
        const inner = document.createElement('div');
        sheet.appendChild(inner);
        const caption = document.createElement('span');
        caption.className = 'fmte-page-label';
        const design = M?.pageMasterForPage ? M.pageMasterForPage(state.def, page) : null;
        // The design is named by its page kind (Cover, Pricing, Signature), as in the settings column.
        const variant = design && roleOf(design) !== '*' ? VARIANTS.find((entry) => entry.role === roleOf(design)) : null;
        caption.textContent = `${page.name} · ${design && roleOf(design) !== '*' ? (variant ? L('theme_editor_variant_design', '{name} design').replace('{name}', variant.label()) : (clean(design.name) || roleOf(design))) : L('theme_editor_default_page', 'Default page')}`;
        wrap.append(sheet, caption);
        host.appendChild(wrap);
        try {
          const one = Object.assign({}, sample, { pages: [page] });
          state.handles.push(window.FMDocRenderer.render(inner, { document: one, theme: clone(state.def), themeContext: object(options.themeContext), mode: 'static', widgetData: {}, scale }));
        } catch (error) {
          inner.textContent = String(error?.message || error);
        }
        const laidPage = list(laid.pages)[index];
        const margins = object(object(laidPage?.layout).margins_pt);
        if (guides && Object.keys(margins).length) {
          const guide = document.createElement('div');
          guide.className = 'fmte-margin-guide';
          const k = 96 / 72 * scale;
          Object.assign(guide.style, { left: `${margins.left * k}px`, top: `${margins.top * k}px`, right: `${margins.right * k}px`, bottom: `${margins.bottom * k}px` });
          sheet.appendChild(guide);
        }
      });
      focusPreview();
    }
    function focusPreview() {
      root.querySelectorAll('.fmte-page').forEach((wrap) => {
        const page = sample.pages.find((p) => p.role === wrap.dataset.role);
        const design = M?.pageMasterForPage ? M.pageMasterForPage(state.def, page) : null;
        const role = design ? roleOf(design) : '*';
        // Ring the pages a variant design draws; the default design draws the rest, so it rings nothing.
        wrap.querySelector('.fmte-page-sheet')?.classList.toggle('focus', state.design !== '*' && role === state.design);
      });
    }
    root.querySelectorAll('[data-te-zoom]').forEach((button) => button.addEventListener('click', () => {
      const step = Number(button.dataset.teZoom);
      const { sizes } = pageSizes();
      const current = state.zoom > 0 ? state.zoom : fitScale(sizes);
      state.zoom = step === 0 ? 0 : Math.max(0.12, Math.min(1.5, current * (step > 0 ? 1.25 : 0.8)));
      renderPreview();
    }));
    $('[data-te-guides]')?.addEventListener('click', (event) => {
      guides = !guides;
      event.currentTarget.classList.toggle('on', guides);
      renderPreview();
    });
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (!state.zoom) schedulePreview(120); }) : null;
    resize?.observe($('[data-te-pages]'));

    // --------------------------------------------------------------- agent
    function mountAgent() {
      const host = $('[data-te-agent]');
      if (!host) return;
      if (!options.agent || !window.FMDocAgentPanel?.create) {
        host.innerHTML = `<p class="fmte-agent-off">${esc(options.agent ? L('theme_editor_agent_missing', 'The design assistant is not loaded.') : L('theme_editor_agent_off', 'The design assistant is not available for this organization. Use the settings on the right.'))}</p>`;
        return;
      }
      state.agent = window.FMDocAgentPanel.create(host, {
        orgId: options.orgId,
        subjectId: clean(state.theme.id),
        title: L('theme_editor_agent_title', 'Theme assistant'),
        placeholder: L('theme_editor_agent_placeholder', 'Describe how documents should look…'),
        welcome: L('theme_editor_agent_welcome', 'Tell me how this theme should look: colors, fonts, margins, landscape pages, a different cover. I change the theme and you see every page update.'),
        suggestions: [
          L('theme_editor_agent_s1', 'Give the cover its own design with more room at the top'),
          L('theme_editor_agent_s2', 'Make pricing pages landscape'),
          L('theme_editor_agent_s3', 'Use a serif font for headings and widen the margins to one inch')
        ],
        getInput: () => ({
          mode: 'theme',
          subject: { id: clean(state.theme.id), name: clean(state.theme.name), current_version: Number(state.theme.current_version || 0) },
          definition: clone(state.def),
          sample: clone(sample)
        }),
        onAction: (action) => {
          if (clean(object(action).type) !== 'theme.set_definition') return;
          const next = clone(object(object(action).definition));
          if (!Object.keys(next).length) return;
          state.def = next;
          ensureDefault(state.def);
          if (state.design !== '*' && !variantMaster(state.def, state.design)) state.design = '*';
          state.dirty = true;
          setState(L('theme_editor_agent_staged', 'Assistant changes staged: save or publish'), 'dirty');
          renderSettings();
          schedulePreview(0);
        }
      });
    }

    // ------------------------------------------------------- top bar wiring
    $('[data-te-back]')?.addEventListener('click', () => {
      if (state.dirty && !window.confirm(L('theme_editor_leave', 'Leave without saving your changes to this theme?'))) return;
      options.onBack?.();
    });
    $('[data-te-name]')?.addEventListener('change', (event) => {
      const name = clean(event.target.value) || L('theme_editor_untitled', 'Untitled theme');
      state.theme = Object.assign({}, state.theme, { name });
      options.onRename?.(name);
    });
    async function save(button, publish) {
      if (!options.onSave) return;
      const original = button.innerHTML;
      button.disabled = true;
      button.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i>';
      try {
        const updated = await options.onSave(clone(state.def), publish);
        if (updated) state.theme = Object.assign({}, state.theme, object(updated));
        state.dirty = false;
        setState(publish ? L('theme_editor_published', 'Published v{v}', { v: state.theme.current_version }).replace('{v}', String(state.theme.current_version || '')) : L('theme_editor_saved', 'Saved'), '');
        const version = $('[data-te-version]');
        if (version) version.textContent = `v${Number(state.theme.current_version || 0)}`;
      } catch (error) {
        setState(L('theme_editor_save_failed', 'Not saved'), 'dirty');
      } finally {
        button.disabled = false;
        button.innerHTML = original;
      }
    }
    $('[data-te-save]')?.addEventListener('click', (event) => save(event.currentTarget, false));
    $('[data-te-publish]')?.addEventListener('click', (event) => save(event.currentTarget, true));

    renderSettings();
    mountAgent();
    requestAnimationFrame(() => renderPreview());

    return {
      getDefinition: () => clone(state.def),
      isDirty: () => state.dirty,
      setDefinition(definition) { state.def = clone(object(definition)); ensureDefault(state.def); renderSettings(); schedulePreview(0); },
      destroy() {
        state.destroyed = true;
        clearTimeout(state.timer);
        resize?.disconnect();
        destroyPreview();
        try { state.agent?.destroy?.(); } catch (e) {}
        root.innerHTML = '';
      }
    };
  }

  window.FirstMateThemeEditor = { mount, sampleDocument };
})();
