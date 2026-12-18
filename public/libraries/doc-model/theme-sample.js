/* libraries/doc-model/theme-sample.js
 * The sample proposal a document theme is shown on: a cover, a scope page with a table, a pricing page and a signature
 * page, one per page design (the default page draws the scope). The theme widgets draw it in the browser and the
 * assistant's document_theme_view_pages draws it on the server, so both look at the same pages.
 *
 *   FMThemeSample.document(label?) -> document     label(key, fallback) gives the page names in the person's language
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
  function page(role, name, children){
    // The body region is placed by the theme (FMDocModel.applyThemeLayout); its frame here is only a starting point.
    return { id: nid('pg'), role, name, children: [{
      id: nid('nd'), type: 'frame', name: 'Body', frame: { x: 72, y: 72, w: 468, h: 648, rotation: 0, z: 0, layout: 'flow', constraints: { h: 'stretch', v: 'top' } },
      style: {}, visible: true, props: { flow: { direction: 'column', gap: 9, padding: [0, 0, 0, 0], align: 'stretch', wrap: false }, overflow: 'hidden', page_region: 'body' }, children
    }] };
  }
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
  const pageFor = (design) => !design || design === 'default' || design === '*' ? 'body' : String(design);
  return { document, pageFor };
});
