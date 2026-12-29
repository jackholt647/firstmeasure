/* customer_portal/sample.js: a made-up project for showing the customer portal before a customer sees it.
 *
 * Templates › Portal draws each built-in portal page from this payload through the real customer_portal.js
 * (preview.php?sample=1&tab=…), so its pictures are the portal itself, not a drawing of it. The payload has the
 * shape GET /v1/platform/customer-portals/preview/:uuid returns (platform/api.ts publicCustomerPortalPayload);
 * the two documents are small document-engine definitions drawn by FMDocRenderer in the company's colours.
 * The page that shows it sends the company's name, branding, portal style, settings and tabs (setOptions).
 */
(function(){
  const root = window;
  const day = 24 * 60 * 60 * 1000;
  const at = (days, hour = 9, minute = 0) => {
    const date = new Date(Date.now() + days * day);
    date.setHours(hour, minute, 0, 0);
    return date.toISOString();
  };
  const photo = (name) => `/portal/samples/full-exterior/${name}.jpg`;

  // ── The two documents: tiny document-engine definitions (FMDocModel schema 1) ──────────────────────────────────
  let nodeId = 0;
  const id = (prefix) => `${prefix}_sample_${++nodeId}`;
  const flowFrame = (w = 0, grow = 0) => ({ h: 'auto', w, x: 0, y: 0, z: 0, ...(grow ? { grow } : {}), layout: 'flow', rotation: 0, constraints: { h: 'left', v: 'top' } });
  function text(runs, font = {}, { w = 0, grow = 0, align = 'left' } = {}){
    return {
      id: id('nd'), bind: null, name: '', type: 'text', frame: flowFrame(w, grow), locks: {},
      props: { blocks: [{ id: id('blk'), runs: (Array.isArray(runs) ? runs : [{ text: runs }]), type: 'paragraph', align }], valign: 'top', auto_fit: false, line_height: 1.4, letter_spacing: 0 },
      style: { font: { family: 'var(--fm-body-font)', color: 'var(--fm-text)', size_pt: 10.5, ...font } }, anchor: 'flow', visible: true
    };
  }
  function row(children, { gap = 12, padding = [0, 0, 0, 0], align = 'start', fill = '' } = {}){
    return {
      id: id('nd'), bind: null, name: '', type: 'frame', frame: flowFrame(), locks: {},
      props: { clip: false, flow: { gap, wrap: false, align, padding, direction: 'row' }, overflow: 'visible', background: null },
      style: fill ? { fill: { type: 'solid', color: fill } } : {}, anchor: 'flow', visible: true, children
    };
  }
  const label = (word) => ({ text: `${word}\n`, font: { color: 'var(--fm-color-muted)', weight: 800, size_pt: 8, transform: 'uppercase' } });
  const money = (cents) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  function documentDefinition({ heading, number, lines, totalLabel, customer, project, address, issued }){
    const total = lines.reduce((sum, line) => sum + line.cents, 0);
    const body = {
      id: id('nd'), bind: null, name: 'Body', type: 'frame',
      frame: { h: 704, w: 532, x: 40, y: 48, z: 0, layout: 'flow', rotation: 0, constraints: { h: 'stretch', v: 'top' } }, locks: {},
      props: { clip: false, flow: { gap: 6, wrap: false, align: 'stretch', padding: [0, 0, 0, 0], direction: 'column' }, overflow: 'paginate', background: null, page_region: 'body' },
      style: {}, visible: true,
      children: [
        row([
          text(heading, { family: 'var(--fm-display-font)', weight: 800, size_pt: 22 }, { grow: 1 }),
          text([label('Number'), { text: number }], { weight: 700, size_pt: 11 }, { w: 150, align: 'right' })
        ], { align: 'end' }),
        row([
          text([label('Project'), { text: project }, { text: '\n' }, { text: address, font: { color: 'var(--fm-color-muted)', weight: 400, size_pt: 9.5 } }], { weight: 700, size_pt: 11 }, { grow: 1 }),
          text([label('Customer'), { text: customer }], { weight: 700, size_pt: 11 }, { grow: 1 }),
          text([label('Date'), { text: issued }], { weight: 700, size_pt: 11 }, { w: 90 })
        ], { gap: 20, padding: [10, 0, 14, 0] }),
        row([
          text('Description', { color: '#ffffff', weight: 800, size_pt: 8.5, transform: 'uppercase' }, { grow: 1 }),
          text('Amount', { color: '#ffffff', weight: 800, size_pt: 8.5, transform: 'uppercase' }, { w: 110, align: 'right' })
        ], { gap: 8, padding: [5, 8, 5, 8], align: 'center', fill: 'var(--fm-primary)' }),
        ...lines.map((line) => row([
          text([{ text: line.name, font: { weight: 700 } }, ...(line.detail ? [{ text: `\n${line.detail}`, font: { color: 'var(--fm-color-muted)', size_pt: 9 } }] : [])], {}, { grow: 1 }),
          text(money(line.cents), { weight: 600 }, { w: 110, align: 'right' })
        ], { gap: 8, padding: [7, 8, 7, 8] })),
        row([
          text(totalLabel, { family: 'var(--fm-display-font)', weight: 800, size_pt: 12.5 }, { grow: 1 }),
          text(money(total), { family: 'var(--fm-display-font)', weight: 800, size_pt: 12.5 }, { w: 110, align: 'right' })
        ], { gap: 8, padding: [9, 8, 9, 8], fill: 'color-mix(in srgb, var(--fm-primary) 7%, var(--fm-color-paper))' }),
        text('Thank you for choosing us. Questions about this document? Reply to the email it came with or call the office.', { color: 'var(--fm-color-muted)', size_pt: 9 }, { grow: 0 })
      ]
    };
    const stripe = {
      id: id('nd'), bind: null, name: '', type: 'shape', frame: { h: 10, w: 612, x: 0, y: 0, z: 0, layout: 'absolute', rotation: 0, constraints: { h: 'left', v: 'top' } }, locks: {},
      props: { d: null, shape: 'rect', points: null, corner_radius: 0 }, style: { fill: { type: 'solid', color: 'var(--fm-primary)' } }, visible: true
    };
    return {
      schema_version: 1, kind: 'document',
      settings: { paper: { size: 'letter', orientation: 'portrait' } },
      pages: [{ id: id('pg'), name: heading, role: 'body', repeat: null, children: [stripe, body] }],
      assets: {}, chains: {}, params: {}, styles: {}, outputs: {}, computed: {}, components: {}, metadata: {}
    };
  }

  // ── The project ───────────────────────────────────────────────────────────────────────────────────────────────
  const CUSTOMER = 'Jordan Rivera';
  const PROJECT = 'Rivera — Roof replacement';
  const ADDRESS = '1420 Maple Ridge Dr, Springfield, OH 45503';
  const PROPOSAL = 'sample_proposal_token';
  const INVOICE = 'sample_invoice_token';
  const issued = new Date(Date.now() - 9 * day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const proposalLines = [
    { name: 'Architectural shingle roof', detail: 'Tear-off, ice and water shield, synthetic underlayment, ridge vent', cents: 1684000 },
    { name: 'Seamless gutters and downspouts', detail: '6 in. aluminum, 180 ft', cents: 312500 },
    { name: 'Permit and haul-away', cents: 48500 }
  ];
  const snapshots = {
    [PROPOSAL]: { document_type: 'proposal', title: `Proposal — ${PROJECT}`, status: 'signed',
      resolved_definition: documentDefinition({ heading: 'Proposal', number: 'P-1042', lines: proposalLines, totalLabel: 'Total', customer: CUSTOMER, project: PROJECT, address: ADDRESS, issued }),
      widget_data: {}, output_defs: {}, outputs: {} },
    [INVOICE]: { document_type: 'invoice', title: 'INV-1042', status: 'sent',
      resolved_definition: documentDefinition({ heading: 'Invoice', number: 'INV-1042', lines: [{ name: 'Deposit', detail: 'Due before materials are ordered', cents: 613500 }], totalLabel: 'Amount due', customer: CUSTOMER, project: PROJECT, address: ADDRESS, issued }),
      widget_data: {}, output_defs: {}, outputs: {} }
  };
  const documentTab = { id: 'documents', label: 'Documents', icon: 'fa-file-lines', order: 60 };
  const documents = [
    { id: 'sample_invoice', document_type: 'invoice', title: 'INV-1042', status: 'sent',
      presentation: { mode: 'document', tab: documentTab, document_cta: 'Review document' },
      signature_requirement: { required: false, required_count: 0, pending_count: 0, required_keys: [], pending_keys: [] },
      customer_state: { signature: 'none', payment: 'due' }, has_workflow: false, public_token: INVOICE, payments: [],
      payment_due: { output_key: 'payment', label: 'Deposit', amount_cents: 613500 }, sent_at: at(-2), viewed_at: '', updated_at: at(-2) },
    { id: 'sample_proposal', document_type: 'proposal', title: `Proposal — ${PROJECT}`, status: 'signed',
      presentation: { mode: 'document', tab: documentTab, document_cta: 'Review document' },
      signature_requirement: { required: true, required_count: 1, pending_count: 0, required_keys: ['signature'], pending_keys: [] },
      customer_state: { signature: 'signed', payment: 'none' }, has_workflow: false, public_token: PROPOSAL,
      payments: [], sent_at: at(-9), viewed_at: at(-8), updated_at: at(-7) }
  ];
  const media = ['front', 'front-left', 'left', 'back', 'back-right', 'right', 'other-1', 'other-2'].map((name, index) => ({
    id: `sample_photo_${index + 1}`, media_id: `sample_photo_${index + 1}`, kind: 'image', media_type: 'image', src: photo(name), thumb: photo(name)
  }));
  const event = (key, title, category, start, end, extra = {}) => ({
    id: `sample_${key}`, title, category, status: 'scheduled', start_at: start, end_at: end, all_day: false, is_estimate: false,
    crew_name: '', customer_description: '', confirmation_status: 'not_required', confirmation_required: false, reschedule_request: null,
    customer_scheduling: { enabled: false, actions: [] }, ...extra
  });
  const scheduleEvents = [
    event('inspection', 'Roof inspection', 'appointment', at(-12, 10), at(-12, 11, 30), { status: 'completed' }),
    event('install', 'Roof replacement', 'work', at(5, 7), at(6, 17), { all_day: true, crew_name: 'Install crew', customer_description: 'Please keep the driveway clear both days.' }),
    event('walkthrough', 'Final walkthrough', 'appointment', at(8, 15), at(8, 15, 45))
  ];
  const checklistItem = (key, title, completed, description = '') => ({ id: `sample_item_${key}`, title, description, item_type: 'check', completed, completed_at: completed ? at(-1) : '', attachments: [], requirements: [] });
  const checklists = [{
    id: 'sample_checklist', title: 'Before install day', description: 'A few things that help the crew start on time.', kind: 'todo', icon: '',
    customer_access: { schema_version: 1, visible: true, can_complete: true, can_edit_items: false, voice_mode: 'off' },
    items: [
      checklistItem('cars', 'Move cars out of the driveway', true),
      checklistItem('attic', 'Cover belongings in the attic', false, 'Nails and dust can fall through the decking.'),
      checklistItem('pets', 'Keep pets inside while the crew works', false),
      checklistItem('decor', 'Take down hanging decorations near the roofline', false)
    ],
    total_items: 4, completed_items: 1, revision: 1
  }];

  const DEFAULT_TABS = [
    { id: 'summary', label: 'Summary' }, { id: 'schedule', label: 'Schedule' }, { id: 'photos', label: 'Photos' },
    { id: 'checklists', label: 'Checklists' }, { id: 'documents', label: 'Documents' }, { id: 'payments', label: 'Payments' }
  ];
  const SETTINGS = {
    uploads: { photos: false, documents: false, max_files: 50, max_bytes: 26214400, require_caption: false },
    comments: { photos: false, documents: false },
    punch_list: { enabled: false, customer_can_add: false, max_items: 10, require_photo: false, require_comment: false, require_signoff: false },
    upsells: { enabled: false, require_signature: false },
    completion: { signature_required: true, release_docs_on_signoff: false },
    messaging: { enabled: false, channel: 'auto' },
    sharing: { enabled: false, max_guests: 5, default_expires_days: 30 },
    social: { consent_requested: false },
    scheduling: { enabled: false, reschedule: false }
  };
  const merge = (base, over) => {
    const out = { ...base };
    Object.entries(over && typeof over === 'object' ? over : {}).forEach(([key, value]) => {
      out[key] = value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object' ? merge(base[key], value) : value;
    });
    return out;
  };

  /** The payload, for the company the showing page names. options: { organization, style, settings, tabs }. A tab of kind
   *  'page' is one of the company's own pages: only its tab is drawn, the page editor draws the page beneath it. */
  function payload(options = {}){
    const tabs = (Array.isArray(options.tabs) && options.tabs.length ? options.tabs : DEFAULT_TABS)
      .map((tab, index) => ({ id: String(tab.id), kind: tab.kind === 'page' ? 'page' : 'system', label: String(tab.label || tab.id), icon: String(tab.icon || ''), order: (index + 1) * 10,
        ...(tab.id === 'documents' ? { source: { type: 'document_group', group_id: 'documents' } } : {}) }));
    const settings = merge(SETTINGS, options.settings);
    const project = { id: 'sample_project', display_name: CUSTOMER, title: PROJECT, project_title: PROJECT, name: PROJECT, address: ADDRESS, summary: 'Roof replacement with new gutters' };
    const portal = { id: 'sample_portal', status: 'active', public_uuid: '', preview_uuid: 'sample', customer: { name: CUSTOMER, email: 'jordan.rivera@example.com', phone: '9375550142' }, active_project_id: project.id };
    const payments = [
      { id: 'sample_due_deposit', kind: 'obligation', label: 'Deposit', status: 'due', amount_cents: 613500, amount_remaining_cents: 613500, invoice_number: 'INV-1042', document_token: INVOICE },
      { id: 'sample_due_final', kind: 'obligation', label: 'Final payment', status: 'scheduled', amount_cents: 1431500, amount_remaining_cents: 1431500, due_at: at(9) },
      { id: 'sample_paid_inspection', kind: 'payment', label: 'Inspection fee', status: 'paid', amount_cents: 15000, paid_at: at(-12, 12) }
    ];
    const resources = { proposals: [], schedule_events: scheduleEvents, appointment: null, documents, checklists, punch_lists: [], payments, signatures: [] };
    const bundle = { portal, project, media, resources, settings, tabs, portal_pages: null, feedback: null, sharing: null, customer_uploads: [], media_comments: [] };
    return {
      ok: true, sample: true, preview: true, online_payments: true,
      access: { mode: 'staff_preview', read_only: true, can_pay: false, can_sign: false, can_write: false, can_share: false },
      sharing: null, portal, notifications: [], feedback: null, financing: null, portal_pages: null, tabs, chat: null, settings,
      style: options.style && typeof options.style === 'object' ? options.style : {},
      organization: { id: '', name: 'Your Company', branding: {}, contact: {}, ...(options.organization || {}) },
      project, media, resources, customer_uploads: [], media_comments: [],
      projects: [bundle], contact_portal: { contact_id: '', customer: portal.customer, active_project_id: project.id, projects: [bundle] }
    };
  }
  /** The document a sample token opens, as DocumentsAPI.public.get returns it. */
  function documentSnapshot(token){
    const snapshot = snapshots[token];
    return snapshot ? { ok: true, snapshot: JSON.parse(JSON.stringify(snapshot)), workflow: null } : null;
  }
  /** Which document a tab opens on: the proposal on Proposals, the invoice elsewhere. */
  function documentFor(tab){ return tab === 'proposals' ? PROPOSAL : INVOICE; }

  root.CustomerPortalSample = { payload, documentSnapshot, documentFor };
})();
