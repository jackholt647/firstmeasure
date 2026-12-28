/* libraries/doc-model/theme-sample.js
 * The sample pages a company's look is shown on. The proposal has a cover, a scope page with a table, a pricing page
 * and a signature page, one per page design (the default page draws the scope): the theme widgets draw it in the
 * browser and the assistant's document_theme_view_pages draws it on the server, so both look at the same pages. The
 * invoice is one page of the default design. The website section follows the company's colors, as websites do.
 *
 *   FMThemeSample.document(label?) -> document     label(key, fallback) gives the page names in the person's language
 *   FMThemeSample.invoice(label?) -> document
 *   FMThemeSample.website(brand?) -> document      brand { name, logo }
 *   FMThemeSample.pageFor(design) -> page role     "default" | "*" -> "body", else the design's own role
 */
(function(root, factory){
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FMThemeSample = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function(){
  'use strict';
  let seq = 0;
  const nid = (prefix) => `${prefix}_tes${(seq += 1).toString(36)}`;
  const flowFrame = (h) => ({ x: 0, y: 0, w: 0, h: h ?? 'auto', rotation: 0, z: 0, layout: 'flow', constraints: { h: 'left', v: 'top' } });
  function text(style, value, extra = {}){
    return { id: nid('nd'), type: 'text', name: '', frame: flowFrame(), style: extra.style || {}, visible: true, anchor: 'flow',
      props: { blocks: [{ id: nid('blk'), type: 'paragraph', align: extra.align || 'left', style_ref: style, runs: [{ text: value }] }], valign: 'top', line_height: 1.4 } };
  }
  function spacer(h){
    return { id: nid('nd'), type: 'frame', name: 'Spacer', frame: flowFrame(h), style: {}, visible: true, anchor: 'flow', children: [],
      props: { flow: { direction: 'column', gap: 0, padding: [0, 0, 0, 0], align: 'stretch', wrap: false }, overflow: 'visible' } };
  }
  function table(columns, rows, extra = {}){
    return { id: nid('nd'), type: 'table', name: 'Table', frame: flowFrame(), style: { font: { family: 'var(--fm-body-font)', size_pt: 9.5, color: 'var(--fm-text)' } }, visible: true, anchor: 'flow',
      props: { columns, header: true, row_stripe: !!extra.stripe, border_color: '#d7dce3', cell_padding_pt: 5,
        rows: rows.map((cells, index) => ({ cells: cells.map((value) => ({ text: value, fill: index === 0 ? 'color-mix(in srgb, var(--fm-primary) 12%, white)' : undefined })) })) } };
  }
  function signatureLine(label){
    return { id: nid('nd'), type: 'frame', name: label, frame: flowFrame(), visible: true, anchor: 'flow',
      style: { stroke: { color: 'var(--fm-text)', width_pt: 0.75, sides: ['top'] } },
      props: { flow: { direction: 'column', gap: 2, padding: [36, 0, 0, 0], align: 'stretch', wrap: false }, overflow: 'visible' },
      children: [text('caption', label, { style: { font: { color: 'var(--fm-color-muted)' } } })] };
  }
  /** One line at the edge of a page: a page region the theme places in that margin (FMDocModel.pageRegionBox). */
  function edge(region, value, align){
    return { id: nid('nd'), type: 'frame', name: region === 'header' ? 'Header' : 'Footer', frame: { x: 72, y: region === 'header' ? 24 : 738, w: 468, h: 30, rotation: 0, z: 0, layout: 'flow', constraints: { h: 'stretch', v: region === 'header' ? 'top' : 'bottom' } },
      style: {}, visible: true, props: { flow: { direction: 'column', gap: 0, padding: [0, 0, 0, 0], align: 'stretch', wrap: false }, overflow: 'visible', page_region: region }, children: [text('caption', value, { align })] };
  }
  /** What is owed, set apart from the rows above it: the theme's total style draws the amount. */
  function total(label, amount){
    return { id: nid('nd'), type: 'frame', name: 'Total', frame: flowFrame(), visible: true, anchor: 'flow', style: {},
      props: { flow: { direction: 'column', gap: 0, padding: [2, 5, 6, 0], align: 'stretch', wrap: false }, overflow: 'visible' },
      children: [text('total', `${label}   ${amount}`, { align: 'right', style: { font: { family: 'var(--fm-display-font)', size_pt: 14, weight: 800, color: 'var(--fm-text)' } } })] };
  }
  function page(role, name, children, edges = []){
    // The body region is placed by the theme (FMDocModel.applyThemeLayout); its frame here is only a starting point.
    return { id: nid('pg'), role, name, children: [{
      id: nid('nd'), type: 'frame', name: 'Body', frame: { x: 72, y: 72, w: 468, h: 648, rotation: 0, z: 0, layout: 'flow', constraints: { h: 'stretch', v: 'top' } },
      style: {}, visible: true, props: { flow: { direction: 'column', gap: 9, padding: [0, 0, 0, 0], align: 'stretch', wrap: false }, overflow: 'hidden', page_region: 'body' }, children
    }, ...edges] };
  }
  const edges = (words, foot) => [edge('header', words, 'right'), edge('footer', foot, 'left')];
  const COMPANY = 'Summit Roofing';
  const CONTACT = 'Summit Roofing · (555) 010-0199 · summitroofing.example';
  function document(label){
    const L = typeof label === 'function' ? label : (_key, fallback) => fallback;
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
        ], edges('Roof replacement', CONTACT)),
        page('pricing', L('theme_editor_variant_pricing', 'Pricing'), [
          text('h1', 'Investment'),
          table(cols, lines.concat([['Subtotal', '', '', '$10,683.00'], ['Tax (6%)', '', '', '$640.98']]), { stripe: true }),
          total(L('theme_editor_sample_total', 'Total'), '$11,323.98'),
          text('body', 'A 30% deposit schedules the work. The balance is due when the job is complete and you have walked it with us.'),
          text('caption', 'Prices are valid for 30 days.', { style: { font: { color: 'var(--fm-color-muted)' } } })
        ], edges('Roof replacement', CONTACT)),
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
  function invoice(label){
    const L = typeof label === 'function' ? label : (_key, fallback) => fallback;
    seq = 5000;
    const cols = [{ width_frac: 0.52 }, { width_frac: 0.14, align: 'right' }, { width_frac: 0.15, align: 'right' }, { width_frac: 0.19, align: 'right' }];
    return {
      schema_version: 1, kind: 'document',
      settings: { paper: { size: 'letter', orientation: 'portrait' }, locale: 'en-US', base_font_pt: 11 },
      params: {}, computed: {}, outputs: {}, metadata: { theme_sample: true }, chains: {},
      pages: [page('body', L('theme_editor_sample_invoice', 'Invoice'), [
        text('h1', 'Invoice'),
        text('caption', 'No. 1042 · Issued December 18, 2026 · Due January 17, 2027', { style: { font: { color: 'var(--fm-color-muted)' } } }),
        text('h2', 'Bill to'),
        text('body', 'Jordan Customer\n123 Main Street, Springfield'),
        spacer(6),
        table(cols, [
          [L('theme_editor_sample_item', 'Item'), L('theme_editor_sample_qty', 'Qty'), L('theme_editor_sample_unit', 'Unit'), L('theme_editor_sample_amount', 'Amount')],
          ['Architectural shingles, Charcoal', '30 sq', '$165.00', '$4,950.00'],
          ['Synthetic underlayment', '28 sq', '$38.00', '$1,064.00'],
          ['Labor', '1 job', '$3,120.00', '$3,120.00'],
          ['Tax (6%)', '', '', '$548.04']
        ], { stripe: true }),
        total(L('theme_editor_sample_due', 'Amount due'), '$9,682.04'),
        text('body', 'Thank you for your business.'),
        text('legal', 'Please include the invoice number with your payment. Balances past due may be charged interest.')
      ], edges(COMPANY, CONTACT))]
    };
  }
  /** The top of a home page, 1000 points wide, in the colors every website of the company uses. */
  function website(brand = {}){
    seq = 9000;
    const at = (x, y, w, h, z = 0) => ({ x, y, w, h, rotation: 0, z, layout: 'absolute', constraints: { h: 'left', v: 'top' } });
    const words = (frame, value, font, align = 'left') => ({ id: nid('nd'), type: 'text', name: '', frame, visible: true, style: { font: { family: 'var(--fm-body-font)', ...font } },
      props: { blocks: [{ id: nid('blk'), type: 'paragraph', align, runs: [{ text: value }] }], valign: 'middle', line_height: 1.25 } });
    const box = (frame, color, radius) => ({ id: nid('nd'), type: 'shape', name: '', frame, visible: true, style: { fill: { type: 'solid', color } }, props: { shape: 'rect', corner_radius: radius || 0 } });
    const cards = [['Free inspection', 'A roof report with photos in two days.'], ['Clear pricing', 'One number, every line explained.'], ['Ten-year workmanship', 'We come back if anything moves.']];
    return {
      schema_version: 1, kind: 'document', settings: { paper: { size: { w_pt: 1000, h_pt: 620 } }, locale: 'en-US', base_font_pt: 13 },
      params: {}, computed: {}, outputs: {}, metadata: { theme_sample: true, theme_disabled: true }, chains: {},
      pages: [{ id: nid('pg'), role: 'website', name: 'Website', children: [
        brand.logo
          ? { id: nid('nd'), type: 'image', name: 'Logo', frame: at(48, 18, 150, 44), visible: true, style: {}, props: { media: { url: brand.logo }, fit: 'contain', position: { x: 0, y: 0.5 } } }
          : words(at(48, 18, 260, 44), brand.name || COMPANY, { size_pt: 19, weight: 800, color: 'var(--fm-color-secondary)' }),
        words(at(540, 18, 280, 44), 'Services     Projects     Contact', { size_pt: 13, weight: 600, color: 'var(--fm-color-secondary)' }, 'right'),
        box(at(846, 20, 106, 40), 'var(--fm-color-primary)', 8),
        words(at(846, 20, 106, 40, 1), 'Get a quote', { size_pt: 12.5, weight: 700, color: 'var(--fm-color-on-primary)' }, 'center'),
        box(at(0, 80, 1000, 340), 'var(--fm-color-secondary)'),
        box(at(48, 128, 64, 6, 1), 'var(--fm-color-accent)', 3),
        words(at(48, 146, 560, 104, 1), 'A new roof, done right in two days', { size_pt: 38, weight: 800, color: 'var(--fm-color-on-secondary)' }),
        words(at(48, 262, 500, 56, 1), 'Local crews, clear pricing and a clean yard when we leave.', { size_pt: 16, weight: 400, color: 'var(--fm-color-on-secondary)' }),
        box(at(48, 340, 170, 46, 1), 'var(--fm-color-primary)', 8),
        words(at(48, 340, 170, 46, 2), 'Book a visit', { size_pt: 14, weight: 700, color: 'var(--fm-color-on-primary)' }, 'center'),
        ...cards.flatMap(([title, line], index) => [
          box(at(48 + index * 308, 456, 288, 4), 'var(--fm-color-primary)', 2),
          words(at(48 + index * 308, 474, 288, 32), title, { size_pt: 17, weight: 800, color: 'var(--fm-color-secondary)' }),
          words(at(48 + index * 308, 508, 288, 50), line, { size_pt: 13, weight: 400, color: '#475467' })
        ])
      ] }]
    };
  }
  const pageFor = (design) => !design || design === 'default' || design === '*' ? 'body' : String(design);
  return { document, invoice, website, pageFor };
});
