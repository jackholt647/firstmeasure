/* public/libraries/doc-widgets/widget-previews.js
 *
 * What the platform's own widgets (doc.*) look like with sample data, and what their settings tray offers
 * (docs/architecture/document-widgets.md). Data only: the template editor draws with it, and the server uses it when the
 * assistant looks at a template. Nothing that resolves, sends, prints or signs a real document loads this file.
 * Library widgets (fm.*) and an organization's own (org.*) carry the same things in their definitions.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FMDocWidgetPreviews = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const PHOTO_BASE = '/portal/samples/full-exterior/';
  const photo = (file, caption) => ({ url: `${PHOTO_BASE}${file}.jpg`, caption });
  const PHOTOS = [photo('front', 'Front of the house'), photo('front-right', 'Garage and driveway side'), photo('back', 'Back yard'), photo('other-1', 'Chimney and valley'), photo('other-2', 'Sunroom'), photo('other-3', 'Deck and pavilion')];

  // A signature drawn by hand, for the sample that shows one.
  const DRAWN = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="90" viewBox="0 0 300 90"><path d="M18 62c14-30 30-52 34-44 5 10-22 54-12 55 9 1 18-34 27-33 8 1-6 27 3 28 8 0 13-21 21-20 6 1-3 17 4 18 9 1 14-40 25-46 8-4 4 20-4 40m-6-20c16-4 28-6 40-6m8-14c-8 18-16 40-8 41 8 0 16-22 22-21 5 1-5 19 3 20 9 1 14-20 22-19 6 1-4 17 4 18 12 1 30-16 60-22" fill="none" stroke="#1d2b4f" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>');
  const AUDIO = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

  const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const item = (id, name, quantity, unit, dollars, description, extra) => Object.assign({ id, name, display_name: name, quantity, unit, amount_cents: Math.round(dollars * 100), unit_price_cents: quantity ? Math.round(dollars * 100 / quantity) : 0, description: description || '', depth: 0, variant: '', show_amount: true, selected: true }, extra);
  /** The job every sample of a template is about, so the lines, the total and the payments agree: $16,755. */
  const ITEMS = [
    item('a', 'Tear off and haul away', 28, 'sq', 3360, 'Remove the existing roof down to the deck and dispose of it.'),
    item('b', 'Architectural shingles', 31, 'sq', 9145, 'GAF Timberline HDZ, Charcoal. Lifetime limited warranty.'),
    item('c', 'Synthetic underlayment', 28, 'sq', 1260),
    item('d', 'Ice and water shield', 6, 'sq', 870, 'Eaves, valleys and around every penetration.'),
    item('e', 'Drip edge and flashing', 240, 'ft', 1080),
    item('f', 'Ridge vent', 46, 'ft', 690),
    item('g', 'Final cleanup and magnetic sweep', 1, 'job', 350)
  ];
  const TOTAL = 1675500;
  /** What a change order adds to that job: $1,850, for the rot its reason speaks of. */
  const CHANGED = [
    item('a', 'Replace rotted decking', 12, 'sheets', 1140, 'Half-inch plywood, fastened to the rafters.'),
    item('b', 'New drip edge at the eaves', 60, 'ft', 450),
    item('c', 'Haul away the old decking', 1, 'job', 260)
  ];
  const totals = (rows) => { const sum = rows.reduce((total, row) => total + (row.depth ? 0 : row.amount_cents), 0); return { subtotal_cents: sum, tax_cents: 0, total_cents: sum, currency: 'USD' }; };
  const lines = (rows) => ({ rows, totals: totals(rows) });
  const pay = (label, cents, due, status) => ({ id: label.toLowerCase().replace(/\W+/g, '_'), label, amount_cents: cents, due_label: due, status: status || 'open' });
  const SCHEDULE = [
    { id: 'deposit', label: 'Deposit', kind: 'percent', payment_kind: 'deposit', percent: 30, amount_cents: 502650, due_rule: 'on_signature', due_label: 'When you sign', status: 'due' },
    { id: 'final', label: 'Final payment', kind: 'percent', payment_kind: 'final', percent: 70, amount_cents: 1172850, due_rule: 'project_completion', due_label: 'On completion', status: 'open' }
  ];
  const MEASUREMENTS = { facets: [{ name: 'Front slope', squares: 9.2, pitch: '6/12' }, { name: 'Back slope', squares: 9.2, pitch: '6/12' }, { name: 'Garage', squares: 5.8, pitch: '4/12' }, { name: 'Sunroom', squares: 3.8, pitch: '8/12' }], totals: { squares: 28 }, predominant_pitch: '6/12' };
  const FIT = [{ value: 'cover', label: 'Fill the frame' }, { value: 'contain', label: 'Show the whole photo' }];

  // ---- each widget ---------------------------------------------------------------------------------------------
  // samples: situations to look at. data is what the server would resolve; config and output apply to the preview only.
  // settings: what the tray offers, in plain words; advanced ones are under More settings. The keys are the widget's own
  // config keys (tests/document-widgets.test.ts checks them). Without any, the tray shows the widget's own settings
  // (slide-widgets.js), which are in plain words already.

  const WIDGETS = {
    'doc.line_items': {
      explain: ['The lines come from the document’s list of work.', 'Our pricing adds them up, with any tax.'],
      samples: [
        { id: 'full_roof', title: 'A full re-roof', data: lines(ITEMS) },
        { id: 'short', title: 'A small repair', data: lines([item('a', 'Replace damaged shingles', 2, 'sq', 640, 'Match the existing shingle as closely as possible.'), item('b', 'Reseal pipe boots', 3, 'each', 225)]) },
        { id: 'options', title: 'With options to choose', data: lines([item('a', 'Roof replacement', 31, 'sq', 14200, 'Architectural shingles.'), item('b', 'Impact-resistant upgrade', 31, 'sq', 2480, 'Class 4 shingles.', { optional: true }), item('c', 'Two skylights', 2, 'each', 2190, '', { optional: true })]) }
      ],
      looks: [{ id: 'table', title: 'Table', settings: { compact: false } }, { id: 'written', title: 'Written out', settings: { compact: true } }],
      preview: [{ key: 'count', kind: 'range', label: 'Number of lines', input: 'rows', min: 1, max: 40 }],
      settings: [
        { key: 'show_prices', label: 'Prices', kind: 'toggle' },
        { key: 'show_included', label: 'Items included at no charge', kind: 'toggle' },
        { key: 'selectable', label: 'The customer can choose options', kind: 'toggle' },
        { key: 'show_media', label: 'Photos', kind: 'toggle' },
        { key: 'columns', label: 'Columns', kind: 'list', advanced: true },
        { key: 'depth', label: 'How many levels to show', kind: 'number', min: 0, max: 6, advanced: true },
        { key: 'group_by', label: 'Group lines', kind: 'toggle', advanced: true },
        { key: 'source', label: 'Where the lines come from', kind: 'binding', advanced: true }
      ]
    },
    'doc.payment_schedule': {
      document: 'payment_schedule',
      explain: ['The payments come from the document. Each percent is worked out from its total by our pricing.'],
      samples: [
        { id: 'deposit_final', title: 'Deposit and a final payment', data: { currency: 'USD', rows: [pay('Deposit', 502650, 'When you sign', 'due'), pay('Final payment', 1172850, 'On completion')] } },
        { id: 'milestones', title: 'Several milestones', data: { currency: 'USD', rows: [pay('Deposit', 856000, 'When you sign', 'paid'), pay('Materials delivered', 1284000, 'On delivery', 'due'), pay('Siding complete', 1284000, 'On invoice'), pay('Final walk-through', 856000, 'On completion')] } },
        { id: 'single', title: 'One payment', data: { currency: 'USD', rows: [pay('Payment in full', 86500, 'On completion')] } }
      ],
      settings: [{ key: 'title', label: 'Heading', kind: 'text' }, { key: 'show_status', label: 'Whether each payment is paid', kind: 'toggle' }]
    },
    'doc.pay_now': {
      title: 'Amount due',
      explain: ['Shows the payment due now and takes it online: the deposit while one is owed, then the next payment.', 'Printed, it carries a code to scan. Card and bank details are entered in our secure payment form, never in the document.'],
      samples: [
        { id: 'deposit', title: 'Deposit due', data: { amount_due_cents: 502650, label: 'Deposit', currency: 'USD', portal_url: 'https://1m8.ai/sample' } },
        { id: 'full', title: 'The whole amount', data: { amount_due_cents: TOTAL, label: 'Payment in full', currency: 'USD', portal_url: 'https://1m8.ai/sample' } },
        { id: 'paid', title: 'Already paid', data: { amount_due_cents: 0, currency: 'USD' }, output: { payment_method: 'card', amount_cents: 502650, recorded_at: day(-1) } }
      ],
      looks: [{ id: 'card', title: 'Card', settings: { look: '' } }, { id: 'plain', title: 'Plain', settings: { look: 'plain' } }, { id: 'bold', title: 'Bold', settings: { look: 'bold' } }],
      settings: [
        { key: 'amount_label', label: 'Words above the amount', kind: 'text', placeholder: 'Amount due' },
        { key: 'note', label: 'Note under the amount', kind: 'text' },
        { key: 'button_label', label: 'Button', kind: 'text', placeholder: 'Pay', advanced: true },
        { key: 'label', label: 'Name in the payment window', kind: 'text', advanced: true },
        { key: 'amount_cents', label: 'Fixed amount, in cents', help: 'Used only when the document has nothing due.', kind: 'number', min: 0, advanced: true },
        { key: 'output_key', label: 'Payment recorded as', kind: 'text', advanced: true }
      ]
    },
    'doc.signature': {
      explain: ['Where the person signs. Signing happens in our own window, with the consent and the record the law asks for; a look never changes that.'],
      samples: [
        { id: 'unsigned', title: 'Not signed yet', data: null },
        { id: 'typed', title: 'Signed by typing', data: { type: 'typed', text: 'Jordan Ellis', signer_name: 'Jordan Ellis', style: 'script', signed_at: `${day(-2)}T16:20:00.000Z` } },
        { id: 'drawn', title: 'Signed by hand', data: { type: 'drawn', image_data: DRAWN, signer_name: 'Jordan Ellis', style: 'drawn', signed_at: `${day(-2)}T16:20:00.000Z` } }
      ],
      looks: [{ id: 'line', title: 'Line', settings: { look: '' } }, { id: 'box', title: 'Box', settings: { look: 'box' } }],
      settings: [
        { key: 'label', label: 'Words under the line', kind: 'text' },
        { key: 'signer', label: 'Who signs', kind: 'select', record: true, options: [{ value: 'customer', label: 'The customer' }, { value: 'internal', label: 'Someone at your company' }] },
        { key: 'required', label: 'Must be signed', kind: 'toggle', record: 'only' },
        { key: 'output_key', label: 'Signature recorded as', kind: 'text', advanced: true },
        { key: 'signer_id', label: 'Signer role', kind: 'text', advanced: true },
        { key: 'output_keys', label: 'Several signatures in one place', help: 'Each one’s record, separated by commas.', kind: 'text', advanced: true },
        { key: 'signer_ids', label: 'Their signer roles, in the same order', kind: 'text', advanced: true }
      ]
    },
    'doc.photo': {
      explain: ['A photo you choose here, or one from the project when the document is made.'],
      samples: [{ id: 'house', title: 'The house', data: { media: PHOTOS[0] } }, { id: 'detail', title: 'A close detail', data: { media: PHOTOS[3] } }],
      settings: [{ key: 'media', label: 'Photo', kind: 'media' }, { key: 'caption', label: 'Caption', kind: 'text' }, { key: 'fit', label: 'Fit', kind: 'select', options: FIT }]
    },
    'doc.photo_grid': {
      explain: ['Photos you choose here, or the project’s when the document is made.'],
      samples: [{ id: 'six', title: 'Six photos', data: { media: PHOTOS } }, { id: 'two', title: 'Two photos', data: { media: PHOTOS.slice(0, 2) } }],
      preview: [{ key: 'count', kind: 'range', label: 'Number of photos', input: 'media', min: 1, max: 12 }]
    },
    'doc.photo_carousel': {
      explain: ['One photo at a time on a screen; printed, it shows the first.'],
      samples: [{ id: 'five', title: 'Five photos', data: { media: PHOTOS.slice(0, 5) } }, { id: 'two', title: 'Two photos', data: { media: PHOTOS.slice(1, 3) } }]
    },
    'doc.video': {
      explain: ['Plays on a screen. Printed, it shows its picture.'],
      samples: [{ id: 'walkthrough', title: 'A walk-around', data: { url: 'https://www.youtube.com/watch?v=sample', poster: { url: `${PHOTO_BASE}walkaround-poster.jpg` } } }, { id: 'project', title: 'A project video', data: { url: 'https://www.youtube.com/watch?v=sample', poster: PHOTOS[2] } }]
    },
    'doc.media_popup': {
      explain: ['A small picture that opens larger when it is clicked.'],
      samples: [{ id: 'photo', title: 'A photo', data: { media: PHOTOS[3] } }, { id: 'wide', title: 'The whole house', data: { media: PHOTOS[0] } }]
    },
    'doc.audio': {
      explain: ['A recording played from the page.'],
      samples: [{ id: 'note', title: 'A voice note', data: { media: { url: AUDIO } } }, { id: 'titled', title: 'With a title', config: { title: 'A note from your estimator' }, data: { media: { url: AUDIO } } }]
    },
    'doc.qr': {
      explain: ['Opens the document’s own page unless you give an address.'],
      samples: [{ id: 'portal', title: 'The document’s page', data: { url: 'https://1m8.ai/d/sample-document' } }, { id: 'reviews', title: 'A review page', data: { url: 'https://1m8.ai/review/sample' } }],
      settings: [{ key: 'caption', label: 'Caption', kind: 'text' }, { key: 'url', label: 'Web address', kind: 'text', placeholder: 'The document’s own page' }, { key: 'color', label: 'Colour', kind: 'color' }]
    },
    'doc.financing': {
      explain: ['Leads the customer to financing: all your financing options on one page, or straight to one kind of financing. Each lender’s required words print beside it.', 'Printed or downloaded, it is a QR code; viewed online, a button. It shows only while Customer Financing is on.'],
      samples: [
        { id: 'offers', title: 'Your financing', data: { by_offer: {
          '': { url: 'https://1m8.ai/v1/financing/sample', headline: 'Financing available', body: 'See financing options for your project in a few minutes.', cta: 'See financing options', scan_hint: 'Scan to see financing options', disclosures: ['Financing is provided by independent lenders. Not all applicants qualify. Terms depend on credit.'] },
          home_equity_line: { url: 'https://1m8.ai/v1/financing/sample/go/home_equity_line', headline: 'Home equity line of credit', body: 'See if you qualify in minutes.', cta: 'Continue to the lender', scan_hint: 'Scan to see financing options', disclosures: ['The lender’s licence and equal-housing line print here.'] },
          personal_loan: { url: 'https://1m8.ai/v1/financing/sample/go/personal_loan', headline: 'Personal loan', body: 'Check your rate in minutes.', cta: 'Continue to the lender', scan_hint: 'Scan to see financing options', disclosures: ['The lender’s required disclosure prints here.'] }
        } } }
      ],
      settings: [{ key: 'offer', label: 'Goes to', kind: 'select', default: '', options: [{ value: '', label: 'All financing options' }, { value: 'home_equity_line', label: 'Home equity line of credit' }, { value: 'personal_loan', label: 'Personal loan' }] }]
    },
    'doc.measurement_report': {
      explain: ['The job’s measurements, from its FirstMeasure report or typed in.'],
      samples: [{ id: 'roof', title: 'A whole roof', data: MEASUREMENTS }, { id: 'simple', title: 'Two slopes', data: { facets: [{ name: 'Front slope', squares: 8, pitch: '4/12' }, { name: 'Back slope', squares: 8, pitch: '4/12' }], totals: { squares: 16 }, predominant_pitch: '4/12' } }],
      settings: [{ key: 'title', label: 'Heading', kind: 'text' }, { key: 'source', label: 'Where the measurements come from', kind: 'binding', advanced: true }]
    },
    'doc.layers_diagram': {
      explain: ['What goes on the roof, layer by layer.'],
      samples: [
        { id: 'system', title: 'A full roof system', data: null },
        { id: 'three', title: 'Three layers', data: null, config: { layers: [{ name: 'Architectural shingles', blurb: 'Rated for high wind.', color: '#374151' }, { name: 'Synthetic underlayment', blurb: 'A second barrier against water.', color: '#94a3b8' }, { name: 'Roof decking', blurb: 'Checked during tear-off and replaced where it is damaged.', color: '#c08a4b' }] } }
      ],
      settings: [{ key: 'title', label: 'Heading', kind: 'text' }, { key: 'layers', label: 'Layers', kind: 'list', advanced: true }]
    },
    'doc.money_metrics': {
      explain: ['The project’s figures from its Money tab.'],
      samples: [
        { id: 'profit', title: 'On track', data: { currency: 'USD', margin_bps: 3120, metrics: [{ key: 'contract', label: 'Contract', amount_cents: TOTAL }, { key: 'collected', label: 'Collected', amount_cents: 502650 }, { key: 'cost', label: 'Costs so far', amount_cents: 684200 }, { key: 'forecast_profit', label: 'Forecast profit', amount_cents: 522700 }] } },
        { id: 'loss', title: 'Over budget', data: { currency: 'USD', margin_bps: -640, metrics: [{ key: 'contract', label: 'Contract', amount_cents: TOTAL }, { key: 'collected', label: 'Collected', amount_cents: TOTAL }, { key: 'cost', label: 'Costs so far', amount_cents: 1782700 }, { key: 'forecast_profit', label: 'Forecast profit', amount_cents: -107200 }] } }
      ],
      settings: [{ key: 'keys', label: 'Which figures', kind: 'list' }]
    },
    'doc.expense_breakdown': {
      explain: ['What the project was expected to cost and what it did, from its Money tab.'],
      samples: [
        { id: 'usual', title: 'A usual job', data: { currency: 'USD', rows: [{ title: 'Shingles and accessories', resource_type: 'Material', projected_cents: 512000, actual_cents: 498400, variance_cents: -13600 }, { title: 'Roofing labor', resource_type: 'Labor', projected_cents: 428000, actual_cents: 441000, variance_cents: 13000 }, { title: 'Dumpster', resource_type: 'Other', projected_cents: 62000, actual_cents: null, variance_cents: 0 }], totals: { projected_cents: 1002000, current_cents: 1001400, actual_cents: 939400 } } },
        { id: 'one', title: 'One cost', data: { currency: 'USD', rows: [{ title: 'Repair labor', resource_type: 'Labor', projected_cents: 32000, actual_cents: 32000, variance_cents: 0 }], totals: { projected_cents: 32000, current_cents: 32000, actual_cents: 32000 } } }
      ],
      settings: [{ key: 'include_system', label: 'Commissions and payroll', kind: 'toggle' }]
    },
    'doc.payment_history': {
      explain: ['The payments recorded on the project.'],
      samples: [
        { id: 'usual', title: 'Money in and out', data: { currency: 'USD', rows: [{ received_at: day(-30), kind: 'deposit', method: 'Card', amount_cents: 502650, cleared_at: day(-28) }, { received_at: day(-12), kind: 'supplier', method: 'Check', direction: 'outbound', amount_cents: 498400, cleared_at: day(-9) }, { received_at: day(-2), kind: 'final payment', method: 'Bank', amount_cents: 1172850, cleared_at: '' }], totals: { inbound_cents: TOTAL, outbound_cents: 498400, net_cents: 1177100 } } },
        { id: 'one', title: 'One payment', data: { currency: 'USD', rows: [{ received_at: day(-2), kind: 'payment', method: 'Card', amount_cents: 86500, cleared_at: day(-1) }], totals: { inbound_cents: 86500, outbound_cents: 0, net_cents: 86500 } } }
      ],
      settings: [{ key: 'include_outbound', label: 'Payments you made', kind: 'toggle' }]
    },
    'doc.report_table': {
      explain: ['The rows of the report or work order this document is made for.'],
      samples: [
        { id: 'work_order', title: 'A work order', data: { columns: [{ key: 'name', label: 'Work' }, { key: 'quantity', label: 'Quantity' }, { key: 'rate', label: 'Rate' }, { key: 'amount', label: 'Pay' }], rows: [{ name: 'Tear off', quantity: '28 sq', rate: '$35.00', amount: '$980.00' }, { name: 'Install shingles', quantity: '31 sq', rate: '$85.00', amount: '$2,635.00' }, { name: 'Ridge vent', quantity: '46 ft', rate: '$2.00', amount: '$92.00' }] } },
        { id: 'payroll', title: 'A payroll report', data: { columns: [{ key: 'person', label: 'Person' }, { key: 'hours', label: 'Hours' }, { key: 'gross', label: 'Gross pay' }], rows: [{ person: 'Sam Rivera', hours: '40.0', gross: '$1,280.00' }, { person: 'Alex Chen', hours: '38.5', gross: '$1,155.00' }, { person: 'Morgan Lee', hours: '42.0', gross: '$1,419.00' }] } }
      ],
      settings: []
    },
    'doc.form_field': {
      explain: ['Filled in by the person the document is sent to.'],
      samples: [{ id: 'empty', title: 'Not filled in', data: null }, { id: 'filled', title: 'Filled in', data: { value: 'Charcoal' } }],
      settings: [{ key: 'label', label: 'Label', kind: 'text' }, { key: 'kind', label: 'What they give', kind: 'select' }, { key: 'placeholder', label: 'Hint', kind: 'text' }, { key: 'required', label: 'Must be filled in', kind: 'toggle' }, { key: 'options', label: 'Choices', kind: 'list' }, { key: 'key', label: 'Recorded as', kind: 'text', advanced: true }, { key: 'output_key', label: 'Recorded in', kind: 'text', advanced: true }]
    },
    'doc.workflow_field': {
      explain: ['A question in the steps your team follows. It never shows on a document.'],
      samples: [{ id: 'empty', title: 'Not filled in', data: null }, { id: 'filled', title: 'Filled in', data: { value: 'Charcoal' } }],
      settings: [{ key: 'label', label: 'Question', kind: 'text' }, { key: 'description', label: 'More about it', kind: 'textarea' }, { key: 'kind', label: 'What they give', kind: 'select' }, { key: 'required', label: 'Must be answered', kind: 'toggle' }, { key: 'options', label: 'Choices', kind: 'list' }, { key: 'placeholder', label: 'Hint', kind: 'text', advanced: true }, { key: 'writes', label: 'Saved as', kind: 'text', advanced: true }, { key: 'choice_style', label: 'How choices look', kind: 'select', advanced: true }, { key: 'when', label: 'Shown when', kind: 'text', advanced: true }, { key: 'transition', label: 'How it appears', kind: 'select', advanced: true }]
    },
    'doc.choice_group': {
      explain: ['The customer picks one.'],
      samples: [
        { id: 'colors', title: 'Shingle colours', data: { options: [{ id: 'charcoal', label: 'Charcoal' }, { id: 'weathered', label: 'Weathered wood' }, { id: 'pewter', label: 'Pewter gray' }], selected: 'charcoal' } },
        { id: 'packages', title: 'Good, better, best', data: { options: [{ id: 'good', label: 'Good', description: 'Architectural shingles, 30 year', price_cents: 1420000 }, { id: 'better', label: 'Better', description: 'Lifetime shingles and full ice barrier', price_cents: TOTAL }, { id: 'best', label: 'Best', description: 'Impact-resistant shingles, lifetime labor', price_cents: 2110000 }], selected: 'better' } }
      ],
      settings: [{ key: 'title', label: 'Question', kind: 'text' }, { key: 'options', label: 'Choices', kind: 'list' }, { key: 'output_key', label: 'Recorded as', kind: 'text', advanced: true }]
    },
    'doc.page_number': {
      explain: ['Counts the pages when the document is made.'],
      samples: [{ id: 'usual', title: 'This page', data: null }, { id: 'short', title: 'Number only', data: null, config: { format: '{page}' } }],
      settings: [{ key: 'format', label: 'Words', kind: 'text', help: '{page} is the page, {pages} how many there are.' }]
    }
  };

  // Situations for a template's own list of lines, where it draws them itself instead of using a widget.
  const group = (id, name, dollars) => item(id, name, 1, 'job', dollars, '', { variant: 'group' });
  const child = (id, name, quantity, unit) => item(id, name, quantity, unit, 0, '', { depth: 1, variant: 'child', show_amount: false });
  const LIST_SAMPLES = {
    scope: [
      { id: 'full_roof', title: 'A full re-roof', rows: ITEMS },
      { id: 'short', title: 'A small repair', rows: [item('a', 'Replace damaged shingles', 2, 'sq', 640, 'Match the existing shingle as closely as possible.'), item('b', 'Reseal pipe boots', 3, 'each', 225)] },
      { id: 'packages', title: 'Packages with lines inside', rows: [group('p1', 'Roof replacement', 15840), child('p1a', 'Tear off and haul away', 28, 'sq'), child('p1b', 'Architectural shingles, Charcoal', 31, 'sq'), child('p1c', 'Ridge vent and flashing', 286, 'ft'), group('p2', 'Seamless gutters', 2460), child('p2a', '5 inch aluminum gutters, White', 164, 'ft'), child('p2b', 'Downspouts', 6, 'each')] },
      { id: 'long', title: 'Long descriptions', rows: [item('a', 'Siding replacement', 2140, 'sq ft', 21400, 'Remove the existing siding on all four elevations, inspect the sheathing and replace up to two damaged sheets at no charge. Install a weather-resistant barrier with taped seams, then fiber cement lap siding.'), item('b', 'Trim, soffit and fascia', 380, 'ft', 5320, 'Aluminum-wrapped fascia with vented soffit. Corner boards and window trim in a smooth composite, painted to match.')] }
    ]
  };
  const LISTS = { scope_items: 'scope', scope_rows: 'scope', line_items: 'scope', line_rows: 'scope' };
  const listSamples = (name) => (LIST_SAMPLES[LISTS[name]] || []).map(({ id, title }) => ({ id, title }));
  const listSample = (name, id) => { const found = (LIST_SAMPLES[LISTS[name]] || []).find((entry) => entry.id === id); return found ? copy(found.rows) : null; };

  /** A template's own default payments with the sample job's total behind them. */
  function paymentRows(defaults, whole) {
    const TOTAL_NOW = Number(whole) || TOTAL;
    const words = { on_receipt: 'On receipt', on_signature: 'When you sign', project_completion: 'On completion', on_completion: 'On completion', on_invoice: 'When we send the invoice', on_date: 'On the date we agree' };
    let left = TOTAL_NOW;
    return defaults.map((row, at) => {
      const percent = Number(row.percent === undefined ? (Number(row.percent_bps) || 0) / 100 : row.percent) || 0;
      const cents = Number(row.amount_cents) > 0 && !percent ? Number(row.amount_cents) : at === defaults.length - 1 && defaults.reduce((sum, entry) => sum + (Number(entry.percent) || 0), 0) === 100 ? left : Math.round(TOTAL_NOW * percent / 100);
      left -= cents;
      return Object.assign(pay(row.label || row.name || 'Payment', cents, words[row.due_rule || row.due] || row.due_label || ''), { percent, due_rule: row.due_rule || row.due || '' });
    });
  }

  const get = (ref) => WIDGETS[String(ref || '').split('@')[0]] || null;
  const copy = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));
  const isSet = (value) => value !== undefined && value !== null && value !== '';

  // More of a house's work, for when more lines are asked for than a sample has: each one different.
  const MORE_LINES = [
    ['Replace pipe boots', 4, 'each', 260], ['Chimney flashing', 1, 'each', 480], ['Starter strip', 230, 'ft', 345], ['Hip and ridge shingles', 78, 'ft', 585], ['Valley metal', 42, 'ft', 378], ['Step flashing at walls', 36, 'ft', 432],
    ['Replace damaged decking', 4, 'sheets', 360], ['Skylight reflashing', 2, 'each', 640], ['Seamless gutters', 164, 'ft', 1640], ['Downspouts', 6, 'each', 540], ['Gutter guards', 164, 'ft', 1230], ['Fascia boards', 48, 'ft', 528],
    ['Soffit vents', 8, 'each', 320], ['Attic baffles', 24, 'each', 288], ['Satellite dish removal', 1, 'each', 95], ['Bathroom vent hood', 2, 'each', 170], ['Kitchen vent hood', 1, 'each', 110], ['Paint exposed metal', 1, 'job', 180],
    ['Protect plants and siding', 1, 'job', 240], ['Dumpster and dump fees', 1, 'job', 575], ['Building permit', 1, 'each', 225], ['Second layer removal', 6, 'sq', 420], ['Low slope membrane', 2, 'sq', 980], ['Counter flashing', 18, 'ft', 306],
    ['Snow guards', 20, 'each', 500], ['Solar attic fan', 1, 'each', 690], ['Replace corner trim', 32, 'ft', 384], ['Seal exposed fasteners', 1, 'job', 120], ['Garage roof edge metal', 44, 'ft', 198], ['Porch roof shingles', 3, 'sq', 885],
    ['Rake trim', 90, 'ft', 630], ['Gutter apron', 140, 'ft', 350], ['Lightning rod reset', 2, 'each', 190], ['Window well covers', 2, 'each', 160], ['Wood shim and level', 1, 'job', 210], ['Final inspection', 1, 'job', 150],
    ['Photo report', 1, 'each', 75], ['Leftover shingle bundle', 2, 'each', 90], ['Splash blocks', 6, 'each', 84], ['Ladder and scaffold setup', 1, 'job', 310]
  ];
  const isLine = (row) => row && typeof row === 'object' && typeof row.name === 'string' && typeof row.amount_cents === 'number';

  /** A list with the number of rows asked for, every row's id its own. Lines of work get more work; anything else repeats. */
  function countRows(rows, wanted) {
    if (!Array.isArray(rows) || !rows.length || !Number.isFinite(wanted)) return rows;
    const lines = rows.every(isLine), used = new Set(rows.map((row) => row && row.name)), spare = lines ? MORE_LINES.filter(([name]) => !used.has(name)) : [];
    return Array.from({ length: Math.max(1, Math.round(wanted)) }, (_, at) => {
      const row = rows[at % rows.length], more = at >= rows.length ? spare[at - rows.length] : null;
      if (more) return item(`more_${at + 1}`, ...more);
      return Object.assign({}, row, row && row.id && at >= rows.length ? { id: `${row.id}_${at + 1}` } : {});
    });
  }

  /** A widget's sample as it should be drawn: its data, with the preview controls (how many rows) applied. */
  function sample(ref, choice) {
    const entry = get(ref);
    if (!entry) return null;
    const asked = choice || {};
    const controls = asked.controls || {};
    const picked = entry.samples.find((option) => option.id === asked.sample) || entry.samples[0];
    const data = copy(picked.data);
    for (const control of entry.preview || []) {
      if (!data || !isSet(controls[control.key])) continue;
      data[control.input] = countRows(data[control.input], Math.min(control.max, Math.max(control.min, Number(controls[control.key]))));
      if (data.totals && control.input === 'rows') data.totals = totals(data.rows);
    }
    return { id: picked.id, data, config: copy(picked.config || {}), output: picked.output ? copy(picked.output) : null };
  }

  // ---- what a click widget looks like in the picker (FMPicker): a filled-in one, never what is placed ----
  // `whole`: what it is shows in its shape, not in its words.
  const TILES = {
    'doc.hotspots': { config: { media: PHOTOS[0], points: [{ x: .3, y: .3, title: 'Ridge vent' }, { x: .55, y: .5, title: 'Gutters' }, { x: .8, y: .68, title: 'Siding' }] } },
    'doc.before_after': { config: { before: photo('left'), after: photo('right') } },
    'doc.steps': { whole: true, config: { items: [{ title: 'Inspection', icon: 'info' }, { title: 'Agreement', icon: 'check' }, { title: 'Installation', icon: 'tool' }, { title: 'Walk around', icon: 'home' }] } },
    'doc.video_swipe': { config: { url: `${PHOTO_BASE}walkaround.mp4`, poster: photo('walkaround-poster') } },
    'doc.photo_360': { config: { media: PHOTOS[2] } },
    'doc.compare_table': { whole: true, config: { columns: [{ title: 'Good' }, { title: 'Better', best: true }, { title: 'Best' }], rows: [{ label: 'Wind rating', a: '110 mph', b: '130 mph', c: '140 mph' }, { label: 'Impact rated', a: 'no', b: 'yes', c: 'yes' }, { label: 'Colors', a: '12', b: '18', c: '9' }] } },
    'doc.calculator': {}, 'doc.quiz': {},
    'doc.reviews': { data: { average_rating: 4.8, rating_count: 37, reviews: [{ author: 'Jordan E.', rating: 5, comment: 'On time, tidy, and they explained every step.' }, { author: 'Sam R.', rating: 5, comment: 'The crew was done in a day.' }, { author: 'Alex M.', rating: 4, comment: 'Good work and a fair price.' }] } },
    'doc.nearby_jobs': { whole: true, data: { center: { lat: 41.6, lng: -93.7 }, jobs: [[.02, .03, 'Roof replacement', 'front'], [-.03, .05, 'Gutters', 'left'], [.05, -.04, 'Siding', 'right']].map(([lat, lng, label, name], index) => ({ id: `job_${index + 1}`, lat: 41.6 + lat, lng: -93.7 + lng, label, distance_miles: 2 + index, thumbnail_url: photo(name).url })) } },
    'doc.number': { config: { value: '25', label: 'years in business' } },
    'doc.countdown': { whole: true, config: { to: new Date(Date.now() + 9.3e8).toISOString() } }
  };
  /** { config, data, whole } for a tile, or null: then its icon says what it is. */
  function tile(ref) { const entry = TILES[String(ref || '').split('@')[0]]; return entry ? copy({ config: entry.config || {}, data: entry.data || null, whole: !!entry.whole }) : sample(ref); }

  // ---- the document itself ----------------------------------------------------------------------------------------

  const PROJECT = { id: 'proj_sample', name: 'Ellis Residence roof', title: 'Ellis Residence roof', customer_name: 'Jordan Ellis', address: '1204 Maple Street, Springfield', status: 'sold', photos: PHOTOS };
  const CUSTOMER = { id: 'cust_sample', name: 'Jordan Ellis', first_name: 'Jordan', last_name: 'Ellis', email: 'jordan@example.com', phone: '(555) 010-1234', address: '1204 Maple Street, Springfield' };
  const LIST = [
    { id: 'l1', name: 'Architectural shingles', details: 'GAF Timberline HDZ, Charcoal', quantity: 93, unit: 'bundles', sku: 'HDZ-CHAR', unit_price_cents: 3850, total_cents: 358050, kind: 'item', supplier: 'ABC Supply', checked: false },
    { id: 'l2', name: 'Synthetic underlayment', details: '10 square roll', quantity: 3, unit: 'rolls', sku: 'FELT-BUSTER', unit_price_cents: 9800, total_cents: 29400, kind: 'item', supplier: 'ABC Supply', checked: true, done_by: 'Sam' },
    { id: 'l3', name: 'Ridge vent', details: '4 foot sections', quantity: 12, unit: 'each', sku: 'COBRA-4', unit_price_cents: 1450, total_cents: 17400, kind: 'item', supplier: 'ABC Supply', checked: false }
  ];
  /** Sample values by name, for what templates commonly ask for. Anything else goes by its type. */
  const PARAMS = () => ({
    structure: 'Main house', project: PROJECT, customer: CUSTOMER, scope_items: ITEMS, scope_rows: ITEMS, line_items: ITEMS, line_rows: ITEMS,
    scope_packages: [
      { id: 'good', name: 'Good', price_cents: 1420000, highlights: ['Architectural shingles', '30 year warranty'], selected: false },
      { id: 'better', name: 'Better', price_cents: TOTAL, highlights: ['Lifetime shingles', 'Full ice and water barrier'], selected: true },
      { id: 'best', name: 'Best', price_cents: 2110000, highlights: ['Impact-resistant shingles', 'Lifetime labor warranty'], selected: false }
    ],
    payment_schedule: SCHEDULE, measurements: MEASUREMENTS, show_line_prices: true, tax_percent: 0, customer_choice_count: 0, deposit_at_signing: true,
    content_blocks: [
      { id: 'one', title: 'What we found', body: 'The shingles on the south side have lost most of their granules, and the flashing around the chimney has lifted. Both let water in.', media: PHOTOS[0], variant: 'media_left', layout: 'media_left' },
      { id: 'two', title: 'What we will do', body: 'Replace the whole roof, with new flashing at the chimney and every wall, and a full ice barrier in the valleys.', media: PHOTOS[3], variant: 'media_right', layout: 'media_right' }
    ],
    hero_photo: PHOTOS[0], pricing_adjustments: [], pricing_rows: [], color: 'Charcoal', roof_squares: 28, waste_percent: 10, rate_cents: 59800, package_cents: TOTAL, deposit_cents: 502650,
    account: { has_contract: true, contract_title: 'Roof replacement', contract_cents: TOTAL, change_orders_cents: 185000, total_cents: 1860500, paid_cents: 502650, balance_cents: 1357850 },
    change_cents: 185000, new_total_cents: 1860500, due_now_cents: 185000, change_date: day(0), reason: 'Replace rotted decking found during tear-off.',
    invoice_number: 'INV-1042', status: 'Due', issue_date: day(0), due_date: day(14), amount_due_cents: 1357850, bill: 'balance',
    billing: { lines: [{ id: 'b1', label: 'Roof replacement', detail: 'Signed agreement', amount_cents: TOTAL }, { id: 'b3', label: 'Change order 1', detail: 'Approved by you', amount_cents: 185000 }, { id: 'b2', label: 'Deposit paid', detail: 'Card', amount_cents: -502650 }] },
    receipt_number: 'R-2087', payment_date: day(0), amount_cents: 502650, payment_method: 'Card ending 4242',
    po_number: 'PO-318', order_date: day(0), delivery_label: 'Roof-top delivery, Tuesday morning', supplier: { name: 'ABC Supply', details: '88 Industrial Way, Springfield' }, ship_to: { name: 'Ellis Residence', details: '1204 Maple Street, Springfield' }, buyer: { name: 'Sam Rivera', details: '(555) 010-2200' },
    lines: LIST, rows: LIST, subtotal_cents: 404850, delivery_cents: 9500, total_cents: 414350, prices_complete: true,
    title: 'Job list', list_date: day(0), assignee: 'Sam Rivera', assignee_name: 'Sam Rivera', signer_name: 'Jordan Ellis', signed_on: day(0), signature_required: true,
    work_order_title: 'Roof replacement', scheduled_date: day(7), total_label: '$3,707.00', crew_notes: 'Park on the street. Gate code 2204.',
    report_title: 'Project report', period_from: day(-30), period_to: day(0), coverage_label: 'This pay period', generated_at: day(0), columns: [{ key: 'name', label: 'Work' }, { key: 'quantity', label: 'Quantity' }],
    completed_at: day(0), warranty_start: day(0), punch_list: 'Nothing left to do.', customer_name: 'Jordan Ellis', property_address: '1204 Maple Street, Springfield', contract_date: day(0), shingle_selection: 'Architectural, Charcoal',
    service_category: 'Roof repair', diagnosis: 'The boot around the plumbing vent has cracked and is letting water in.', notes: 'Thank you for choosing us.'
  });

  /** A change order's amounts follow its lines: what it adds, what the job comes to with it, and what is due now. */
  function followLines(definition, params) {
    const asks = (definition && definition.params) || {}, account = params.account;
    if (!asks.change_cents || !account || !Array.isArray(params.scope_items)) return params;
    params.change_cents = totals(params.scope_items).total_cents;
    params.new_total_cents = account.contract_cents + account.change_orders_cents + params.change_cents;
    params.due_now_cents = params.change_cents;
    return params;
  }

  function byType(def, key) {
    const words = String(def.label || key).replace(/_/g, ' ');
    const label = words.charAt(0).toUpperCase() + words.slice(1);
    switch (String(def.type || '').toLowerCase()) {
      case 'currency': return 250000;
      case 'number': return 24;
      case 'percent': return 7.5;
      case 'boolean': return true;
      case 'date': return day(0);
      case 'datetime': return new Date().toISOString();
      case 'email': return CUSTOMER.email;
      case 'phone': return CUSTOMER.phone;
      case 'address': return { line1: '1204 Maple Street', city: 'Springfield', state: 'OH', postal_code: '45501' };
      case 'entity': return copy(String(def.entity || '').toLowerCase() === 'project' ? PROJECT : CUSTOMER);
      case 'measurements': return copy(MEASUREMENTS);
      case 'payment_schedule': return copy(SCHEDULE);
      case 'pricebook_line': return copy(ITEMS);
      case 'media': return copy(PHOTOS[0]);
      case 'list': return String(((def.items || {}).type) || '').toLowerCase() === 'pricebook_line' ? copy(ITEMS) : [];
      case 'multi_select': return [];
      case 'object': return {};
      case 'text': return `${label}, written when the document is made.`;
      default: { const first = Array.isArray(def.options) ? def.options[0] : null; return first ? String(first.label || first.value || first) : label; }
    }
  }
  const empty = (value) => !isSet(value) || (typeof value === 'object' && !Object.keys(value).length);

  /** Values for everything a template reads, so its words and lists show as they would on a real job. */
  function scope(definition, org) {
    const known = PARAMS();
    const params = {};
    if (definition && definition.params && definition.params.change_cents) {
      for (const key of ['scope_items', 'scope_rows', 'line_items', 'line_rows']) known[key] = CHANGED;
      // One change was approved before this one.
      Object.assign(known.account, { change_orders_cents: 64000, total_cents: TOTAL + 64000, balance_cents: TOTAL + 64000 - known.account.paid_cents });
    }
    for (const key of ['scope_rows', 'line_rows', 'scope_packages', 'scope_items', 'pricing_rows']) params[key] = copy(known[key]);
    for (const [key, raw] of Object.entries((definition && definition.params) || {})) {
      const def = raw && typeof raw === 'object' ? raw : {};
      const own = !empty(def.default) && !Array.isArray(def.default);
      params[key] = own ? copy(def.default) : known[key] !== undefined ? copy(known[key]) : !empty(def.default) ? copy(def.default) : byType(def, key);
    }
    return { params: followLines(definition, params), outputs: {}, project: Object.assign(copy(PROJECT), around(definition), ownFields(definition, 'project')), customer: Object.assign(copy(CUSTOMER), ownFields(definition, 'customer')),
      org: Object.assign({ name: 'Your Company', phone: '(555) 010-9000', email: 'hello@example.com', address: '40 Commerce Street, Springfield', website: 'example.com' }, ownFields(definition, 'org'), org || {}), doc: { title: '', number: '1042' } };
  }

  // Who else is on the sample job, and its other documents, for a template that prints something of theirs
  // (docs/architecture/document-variables.md). Only those it names, so no other template changes.
  const PEOPLE = [['Morgan Reyes', '(555) 010-4410'], ['Casey Lin', '(555) 010-4420'], ['Taylor Brooks', '(555) 010-4430'], ['Alex Moreno', '(555) 010-4440']];
  function people(roles) {
    return [Object.assign(copy(CUSTOMER), { primary: true })].concat(roles.map((role, index) => {
      const [name, phone] = PEOPLE[index % PEOPLE.length], [first, last] = name.split(' ');
      return { id: `contact_${index}`, name, first_name: first, last_name: last, phone, email: `${first.toLowerCase()}@example.com`, address: '310 Oak Avenue, Springfield', company: 'Reyes & Lin', role, primary: false };
    }));
  }
  function jobDocuments(types) {
    const title = (type) => ({ contract: 'Roof replacement', proposal: 'Roof replacement' })[type] || `${type.charAt(0).toUpperCase()}${type.slice(1).replace(/_/g, ' ')}`;
    return types.flatMap((type) => [{ type, title: title(type), signed: true, signed_at: day(-20), sent_at: day(-22), created_at: day(-24), total_cents: TOTAL }]);
  }
  function around(definition) {
    const text = JSON.stringify(definition || {}), all = (pattern) => [...new Set([...text.matchAll(pattern)].map((match) => match[1]))], out = {};
    if (text.includes('project.contacts')) out.contacts = people(all(/project\.contacts\s*,\s*\\?['"]role\\?['"]\s*,\s*\\?['"]([^'"\\]+)/g));
    if (text.includes('project.job_documents')) out.job_documents = jobDocuments(all(/project\.job_documents\s*,\s*\\?['"]type\\?['"]\s*,\s*\\?['"]([a-z0-9_-]+)/gi));
    return out;
  }
  /** Values for the company's own fields a template prints, by how it prints them. */
  function ownFields(definition, root) {
    const out = {};
    for (const [, key, format] of JSON.stringify(definition || {}).matchAll(new RegExp(`\\b${root}\\.custom_field_values\\.([A-Za-z0-9_.]+)\\s*(?:\\|\\s*([a-z_]+))?`, 'g'))) {
      const words = key.split('.').pop().replace(/_/g, ' ');
      out[key] = { dollars: 1250, money: 125000, date: day(0), number: 24, percent: 10, yes_no: true, phone: '(555) 010-4455' }[format] ?? words.charAt(0).toUpperCase() + words.slice(1);
    }
    const nested = {};
    for (const [key, value] of Object.entries(out)) key.split('.').reduce((at, part, index, parts) => at[part] = index === parts.length - 1 ? value : at[part] || {}, nested);
    return Object.keys(out).length ? { custom_field_values: nested } : {};
  }

  return { get, sample, tile, scope, followLines, people, jobDocuments, countRows, listSample, listSamples, paymentRows, TOTAL, WIDGETS, PHOTOS, ids: () => Object.keys(WIDGETS) };
});
