/* public/libraries/apps/documents/company.js
 * The company Documents app (portal.documents, GP-69): every document of the company, on any project or none, in the
 * gallery the project window's Docs tab uses (GP-112: its cards, densities, Tags and Shown menu, from
 * Portal.ProjectDocsTab.mountDocumentGallery), each document opening in the document viewer (libraries/doc-viewer: the
 * project Documents viewer in a modal, with what can be done with the document in the column on the right). Uploaded
 * expense receipts are there too, as the Receipts category of the Shown menu, opened in the shared file viewer. It is
 * in More apps and not pinned to the left column by default. A document written from an invoice opens in the
 * Invoices app, which shows it in the same viewer with the invoice's actions.
 * The open document is the route's `doc` (global search opens documents here with it).
 * Its views Proposals, Reports, Receipts and Invoices (GP-511, the manifest's `subviews`, pinnable to the left column)
 * are the route's `documentsKind`: the gallery of that one category, with its icon and title, no Shown menu and a
 * Filter menu of its own (KIND_FILTERS). Invoices read their Money invoice for whether they are paid.
 * New (GP-512) starts a document in its agentic flow, as New in a project's Docs tab does, but with no project yet: in
 * Documents it asks which type (NEW_FLOWS: only the types that have a flow), in a view its one type starts at once. The
 * flow opens over the page and asks which project first (the project picker, a search, or a new project, flows/agentic.ts
 * "Ensuring a project"). An invoice or a measurement report is about the project and goes on there; a proposal, change
 * order or completion certificate is a draft: the document engine is mounted for the picked project, makes the draft and
 * opens its flow on it, the conversation going on (embed API startDocumentFlow).
 */
(function(){
  'use strict';

  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  const clean = (...values) => {
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text) return text;
    }
    return '';
  };
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
  const money = (cents) => new Intl.NumberFormat((globalThis.PlatformLanguage?.formatLocale?.('en-US') || 'en-US'), { style:'currency', currency:'USD' }).format((Number(cents) || 0) / 100);
  function shortDate(value){
    const date = new Date(clean(value));
    if (Number.isNaN(date.getTime())) return '';
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString([], sameYear ? { month:'short', day:'numeric' } : { month:'short', day:'numeric', year:'numeric' });
  }

  const css = `
    .fmdc{position:relative;box-sizing:border-box;height:100%;min-height:0;display:flex;flex-direction:column;color:#101828}
    .fmdc-engine{position:absolute;inset:0;z-index:40;background:#fff;overflow:hidden}
    .fmdc-engine[hidden]{display:none}
    .fmdc *{box-sizing:border-box}
    .fmdc-gallery{position:relative;flex:1;min-height:0}
    .fmdc-state{margin:18px;border:1px dashed #d0d5dd;border-radius:13px;background:#fff;padding:44px 20px;text-align:center;color:#667085;font-size:13px;font-weight:700}
    .fmdc-state i{display:block;font-size:28px;margin-bottom:10px;color:#98a2b3}
    .fmdc-btn{display:inline-flex;align-items:center;gap:7px;margin-top:12px;min-height:36px;padding:7px 13px;border:1px solid #d0d5dd;border-radius:9px;background:#fff;color:#344054;font:inherit;font-size:12px;font-weight:900;cursor:pointer}
  `;

  const COPY = {
    loadFailed:{ message:(globalThis.PlatformLanguage?.text("documents","m_7c79938321b681","Documents could not load.") ?? "Documents could not load.") }, unavailable:{ message:(globalThis.PlatformLanguage?.text("documents","m_0fa485082c90f8","Documents are not available here.") ?? "Documents are not available here.") },
    title:{ label:(globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents") }, searchPlaceholder:{ placeholder:(globalThis.PlatformLanguage?.text("documents","m_e34dbef94952ed","Search documents") ?? "Search documents") },
    noneYet:{ message:(globalThis.PlatformLanguage?.text("documents","m_6009e8cc8c2f4e","Proposals, contracts, invoices and every other document your company makes will be listed here.") ?? "Proposals, contracts, invoices and every other document your company makes will be listed here.") }
  };
  const SHOWN_DESCRIPTION = 'Choose the document categories shown, on every project.';
  const T = (key, text) => globalThis.PlatformLanguage?.text("documents", key, text) ?? text;
  const KINDS = ['proposal', 'report', 'receipt', 'invoice'];
  // New's document types (GP-512): each one's agentic flow, the view it starts from on its own, and whether it is a draft
  // the document engine makes (a document flow) or work about the project (the flow goes on about it).
  const NEW_FLOWS = [
    { id:'proposal_generate', kind:'proposal', draft:true, label:() => T('docs_new_proposal', 'Proposal') },
    { id:'invoice_generate', kind:'invoice', label:() => T('docs_new_invoice', 'Invoice') },
    { id:'measurement_order', kind:'report', label:() => T('docs_new_report', 'Measurement report') },
    { id:'change_order_generate', draft:true, label:() => T('docs_new_change_order', 'Change order') },
    { id:'completion_certificate_generate', draft:true, label:() => T('docs_new_completion_certificate', 'Completion certificate') }
  ];
  // The agentic flow player (libraries/flows/agentic.js), at least the version with onProjectPicked.
  const FLOWS_VERSION = '20261204-gp512';
  function loadFlowPlayer(){
    if (window.FirstMateAgenticFlow?.open) return Promise.resolve(true);
    return new Promise((resolve) => {
      const tag = document.createElement('script');
      tag.src = `/libraries/flows/agentic.js?v=${FLOWS_VERSION}`;
      tag.onload = () => resolve(!!window.FirstMateAgenticFlow?.open);
      tag.onerror = () => { tag.remove(); resolve(false); };
      document.head.appendChild(tag);
    });
  }
  /** The assistant plays the flows: with it off there is nothing for New to start (flags not read yet count as on). */
  function assistantOn(){
    try {
      const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
      return !flags?.current?.() || flags.has?.('apps', 'assistant') === true || flags.value?.('apps', 'assistant', false) === true;
    } catch (error) { return true; }
  }

  // Each view's filters (mountDocumentGallery `filters`): valueOf(entry, ctx) reads a gallery entry, an engine
  // document's record being entry.__engineDoc and a receipt's its receipt; labels of values found in the data
  // (statuses, report types) are kept as they are read.
  function kindFilters(kind, ctx){
    const seen = new Map();
    const remember = (filterId, value, label) => { if (value && label) seen.set(`${filterId}:${value}`, label); return value; };
    const labelOf = (filterId) => (value) => seen.get(`${filterId}:${value}`) || value;
    const record = (entry) => object(entry.__engineDoc);
    if (kind === 'invoice') return [{
      id:'payment', label:T('docs_kind_filter_payment', 'Payment'), icon:'fa-dollar-sign',
      options:[
        { id:'unpaid', label:T('docs_kind_unpaid', 'Unpaid') }, { id:'overdue', label:T('docs_kind_overdue', 'Overdue') },
        { id:'partly_paid', label:T('docs_kind_partly_paid', 'Partly paid') }, { id:'paid', label:T('docs_kind_paid', 'Paid') },
        { id:'draft', label:T('docs_kind_draft', 'Draft') }
      ],
      valueOf(entry){
        const doc = record(entry);
        const invoice = ctx.invoiceFor(doc);
        const summary = object(doc.summary);
        const status = clean(invoice?.status, ctx.describe(doc).statusKey).toLowerCase();
        const total = Number(invoice ? invoice.total_cents : summary.total_cents) || 0;
        const due = invoice ? Number(invoice.balance_due_cents) || 0 : Math.max(0, total - (Number(summary.paid_cents) || 0));
        if (status === 'draft') return 'draft';
        if (status === 'paid' || status === 'completed' || (total > 0 && due <= 0)) return 'paid';
        if (status === 'overdue') return 'overdue';
        return due > 0 && due < total ? 'partly_paid' : 'unpaid';
      }
    }];
    if (kind === 'receipt') return [
      {
        id:'image', label:T('docs_kind_filter_image', 'Image'), icon:'fa-image',
        options:[{ id:'photo', label:T('docs_kind_photo', 'Photo'), icon:'fa-camera' }, { id:'pdf', label:T('docs_kind_pdf', 'PDF'), icon:'fa-file-pdf' }, { id:'none', label:T('docs_kind_no_image', 'No image'), icon:'fa-ban' }],
        valueOf(entry){
          const type = clean(entry.content_type, object(ctx.receiptFor(entry)?.file).content_type, record(entry).content_type).toLowerCase();
          if (!clean(entry.url, entry.media_id) && !type) return 'none';
          if (type.startsWith('image/')) return 'photo';
          return type === 'application/pdf' || /\.pdf$/i.test(clean(entry.file_name)) ? 'pdf' : (type ? 'photo' : 'none');
        }
      },
      {
        id:'paired', label:T('docs_kind_filter_paired', 'Paired'), icon:'fa-link',
        options:[{ id:'paired', label:T('docs_kind_paired', 'Paired with a project') }, { id:'unpaired', label:T('docs_kind_unpaired', 'Not paired') }],
        valueOf:(entry) => clean(ctx.receiptFor(entry)?.project_id, object(entry.project).id, record(entry).project_id) ? 'paired' : 'unpaired'
      },
      {
        id:'status', label:T('docs_kind_filter_status', 'Status'), icon:'fa-circle-check', labelOf:labelOf('status'),
        options:[{ id:'needs_review', label:T('docs_kind_needs_review', 'Needs review') }, { id:'ready', label:T('docs_kind_ready', 'Ready') }, { id:'applied', label:T('docs_kind_applied', 'Applied') }],
        valueOf:(entry) => clean(ctx.receiptFor(entry)?.status, record(entry).status).toLowerCase()
      }
    ];
    if (kind === 'report') return [{
      id:'type', label:T('docs_kind_filter_type', 'Type'), icon:'fa-tags', labelOf:labelOf('type'),
      valueOf:(entry) => remember('type', clean(entry.document_type).toLowerCase(), clean(entry.type_label))
    }];
    if (kind === 'proposal') return [
      {
        id:'status', label:T('docs_kind_filter_status', 'Status'), icon:'fa-circle-check', labelOf:labelOf('status'),
        valueOf(entry){
          const described = ctx.describe(record(entry));
          return remember('status', clean(described.statusKey).toLowerCase(), clean(described.statusLabel));
        }
      },
      {
        id:'type', label:T('docs_kind_filter_type', 'Type'), icon:'fa-tags', labelOf:labelOf('type'),
        valueOf:(entry) => remember('type', clean(entry.document_type).toLowerCase(), clean(entry.type_label))
      }
    ];
    return [];
  }

  function mount(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return { destroy(){} };
    (window.Portal?.util?.injectCSS || ((id, text) => {
      let style = document.getElementById(`css_${id}`);
      if (!style) { style = document.createElement('style'); style.id = `css_${id}`; document.head.appendChild(style); }
      style.textContent = text;
    }))('documents_company', css);

    const navigation = window.Portal?.navigation;
    const route = navigation?.read?.() || {};
    const state = {
      orgId:clean(context.orgId, context.currentUser?.organization_id, window.Portal?.cfg?.userOrgId, window.__APP?.userOrgId, window.__APP?.orgId),
      docs:[], receipts:[], projects:new Map(), loading:true, error:'', loadedAt:0, loadToken:0, destroyed:false, active:context.active !== false,
      openDocId:clean(route.tab) === 'documents' ? clean(route.doc) : '',
      kind:clean(route.tab) === 'documents' ? routeKind(route) : '',
      invoices:[], viewer:null, viewerDocId:'', gallery:null, galleryKind:'',
      // New (GP-512): the flow open over the page, and the document engine mounted for the project it picked.
      newFlow:null, engine:null
    };

    function routeKind(value){
      const kind = clean(value?.documentsKind).toLowerCase();
      return KINDS.includes(kind) ? kind : '';
    }
    const describe = (doc) => window.FMDocViewer?.describe?.(doc) || { type:clean(doc.document_type) || 'document', typeLabel:clean(doc.document_type) || 'Document', icon:'fa-file-lines', color:'#64748b', statusKey:clean(doc.status), statusLabel:clean(doc.status), tone:'muted', totalCents:0, invoiceId:'' };
    // What the person chose to show (the Shown menu) is kept for them in this company, on this device.
    const shownKey = () => `firstmate.documents.company.shown.${state.orgId}.${clean(window.Portal?.cfg?.userId, window.__APP?.userId)}`;
    function savedShown(){
      try { const saved = JSON.parse(localStorage.getItem(shownKey()) || 'null'); return Array.isArray(saved) ? saved : undefined; } catch { return undefined; }
    }
    // Each view's chosen filters, kept the same way.
    const filtersKey = (kind) => `firstmate.documents.company.filters.${kind}.${state.orgId}.${clean(window.Portal?.cfg?.userId, window.__APP?.userId)}`;
    function savedFilters(kind){
      try { const saved = JSON.parse(localStorage.getItem(filtersKey(kind)) || 'null'); return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}; } catch { return {}; }
    }
    // Shown on its own from its left-column pin (GP-474), the view has no way back to all documents; opened from
    // More apps, it has one.
    const standalone = () => !!window.FirstMateLeftColumnPins?.standalone?.('portal.documents', navigation?.read?.());
    const filterContext = {
      describe,
      invoiceFor:(doc) => {
        const id = clean(object(doc.metadata).source_invoice_id, window.FMDocViewer?.invoiceIdOf?.(doc));
        return id ? state.invoices.find((invoice) => clean(invoice.id) === id) || null : null;
      },
      receiptFor:(entry) => state.receipts.find((receipt) => clean(receipt.id) === clean(entry.receipt_id, object(entry.metadata).receipt_id)) || null
    };

    function routePatch(patch, history = 'replace'){
      navigation?.[history === 'push' ? 'push' : 'replace']?.(patch, { source:'documents-company', ownedKeys:Object.keys(patch) });
    }

    // Receipts name their project by id only: the documents' own projects name most of them, the project list the rest.
    async function loadReceiptProjects(receipts){
      state.docs.forEach((doc) => { const project = object(doc.project); if (clean(project.id)) state.projects.set(clean(project.id), project); });
      if (!receipts.some((receipt) => clean(receipt.project_id) && !state.projects.has(clean(receipt.project_id)))) return;
      const result = await window.PlatformAPI?.projects?.list?.(state.orgId).catch(() => null);
      array(result?.documents).map(object).forEach((record) => {
        const data = object(record.data && typeof record.data === 'object' ? record.data : record);
        const id = clean(record.id, data.id);
        if (id) state.projects.set(id, { id, title:clean(data.title, data.name, data.address), address:clean(data.address, data.formatted_address) });
      });
    }

    async function load(options = {}){
      const token = ++state.loadToken;
      if (!options.silent) { state.loading = true; render(); }
      try {
        const api = window.DocumentsAPI?.documents;
        if (!api?.listOrganization) throw new Error(clean(COPY.unavailable.message));
        const [result, receiptResult, invoiceResult] = await Promise.all([
          api.listOrganization(state.orgId),
          // Every receipt of the company for people who see every project, else the person's own; none without access.
          window.PaymentsAPI?.receipts?.listFor
            ? window.PaymentsAPI.receipts.listFor(state.orgId, { kind:'organization', id:state.orgId }).catch(() => ({ receipts:[] }))
            : Promise.resolve({ receipts:[] }),
          // The Invoices view says what Money says of each invoice (paid, partly paid, overdue); none without access.
          state.kind === 'invoice' && window.PaymentsAPI?.invoices?.listAll
            ? window.PaymentsAPI.invoices.listAll(state.orgId).catch(() => ({ invoices:[] }))
            : Promise.resolve(null)
        ]);
        if (token !== state.loadToken || state.destroyed) return;
        if (invoiceResult) state.invoices = array(invoiceResult?.invoices).map(object);
        state.docs = array(result?.documents).map(object).filter((doc) => clean(doc.status).toLowerCase() !== 'void');
        const receipts = array(receiptResult?.receipts).map(object).filter((receipt) => clean(receipt.id) && clean(receipt.status).toLowerCase() !== 'void');
        await loadReceiptProjects(receipts);
        if (token !== state.loadToken || state.destroyed) return;
        state.receipts = receipts;
        state.error = '';
      } catch (error) {
        if (token !== state.loadToken || state.destroyed) return;
        state.error = clean(error?.message, COPY.loadFailed.message);
      }
      state.loading = false;
      state.loadedAt = Date.now();
      render();
      if (state.openDocId && !state.viewer) openDoc(state.openDocId, { fromRoute:true });
    }

    // An uploaded receipt as a document of the gallery: its file, through the receipt (who may see it is the receipt's rule).
    function receiptEntry(receipt){
      const file = object(receipt.file);
      const project = state.projects.get(clean(receipt.project_id));
      const id = clean(receipt.id);
      return {
        id:`receipt:${id}`,
        receipt_id:id,
        document_type:'receipt',
        source:'expense_receipt_upload',
        title:clean(receipt.title, receipt.effective?.title, receipt.extraction?.title, file.file_name, 'Receipt'),
        url:window.PaymentsAPI?.receipts?.fileUrl?.(state.orgId, id, { inline:true }) || clean(receipt.file_url),
        content_type:clean(file.content_type),
        file_name:clean(file.file_name),
        size_bytes:Number(file.size_bytes || 0) || 0,
        uploaded_at:clean(receipt.uploaded_at, receipt.created_at),
        created_at:clean(receipt.created_at, receipt.uploaded_at),
        updated_at:clean(receipt.updated_at, receipt.created_at),
        special:true,
        ...(project ? { project } : {}),
        metadata:{ receipt_id:id, source:'expense_receipt_upload' }
      };
    }

    function render(){
      if (state.destroyed) return;
      let message = '';
      if (state.loading && !state.docs.length && !state.receipts.length) message = `<div class="fmdc-state"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_475a1617189b85","Loading documents…") ?? "Loading documents…")}</div>`;
      else if (state.error && !state.docs.length) message = `<div class="fmdc-state"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${esc(state.error)}<div><button type="button" class="fmdc-btn" data-fmdc-retry><i class="fas fa-rotate" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_ef39ad5e614a24","Try again") ?? "Try again")}</button></div></div>`;
      else if (!window.Portal?.ProjectDocsTab?.mountDocumentGallery) message = `<div class="fmdc-state"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${esc(COPY.unavailable.message)}</div>`;
      if (message) {
        state.gallery?.destroy?.();
        state.gallery = null;
        root.innerHTML = `<div class="fmdc" data-fm-documents-company>${message}</div>`;
        root.querySelector('[data-fmdc-retry]')?.addEventListener('click', () => load());
        keepEngineHost();
        return;
      }
      const options = {
        orgId:state.orgId,
        documents:state.docs,
        files:state.receipts.map(receiptEntry),
        receiptsById:new Map(state.receipts.map((receipt) => [clean(receipt.id), receipt])),
        invoices:state.invoices,
        boundsTarget:root
      };
      let holder = root.querySelector('[data-fmdc-gallery]');
      if (state.gallery && holder && state.galleryKind === state.kind) { state.gallery.update(options); return; }
      state.gallery?.destroy?.();
      root.innerHTML = '<div class="fmdc" data-fm-documents-company><div class="fmdc-gallery" data-fmdc-gallery></div></div>';
      keepEngineHost();
      holder = root.querySelector('[data-fmdc-gallery]');
      const kind = state.kind;
      state.galleryKind = kind;
      state.gallery = window.Portal.ProjectDocsTab.mountDocumentGallery(holder, {
        ...options,
        ...(kind ? {
          // One category: the gallery takes its title and icon.
          category:kind,
          filters:kindFilters(kind, filterContext),
          filterValues:savedFilters(kind),
          onFiltersChange:(values) => { try { localStorage.setItem(filtersKey(kind), JSON.stringify(values)); } catch {} },
          toolbarActions:[...(standalone() ? [] : [{
            id:'all_documents', label:T('docs_kind_all_documents', 'All documents'), icon:'fa-layer-group', showLabel:true,
            tooltip:T('docs_kind_all_documents', 'All documents'),
            onClick:() => routePatch({ documentsKind:null }, 'push')
          }]), newAction(kind)].filter(Boolean)
        } : {
          title:COPY.title.label,
          icon:'fa-file-signature',
          menuDescription:esc(SHOWN_DESCRIPTION),
          visibleCategories:savedShown(),
          onCategoriesChange:(ids) => { try { localStorage.setItem(shownKey(), JSON.stringify(ids)); } catch {} },
          toolbarActions:[newAction('')].filter(Boolean)
        }),
        searchPlaceholder:'Search documents, projects, or dates',
        emptyMessage:COPY.noneYet.message,
        onOpenDocument:(record) => { openDoc(clean(record?.id)); return null; }
      });
    }

    // ---- New (GP-512)
    const flowsFor = (kind) => kind ? NEW_FLOWS.filter((flow) => flow.kind === kind) : NEW_FLOWS;
    /** New at the right end of the toolbar, as in a project's Docs tab; none in a view without a flow (Receipts). */
    function newAction(kind){
      if (!flowsFor(kind).length || !assistantOn()) return null;
      return { id:'new_document', label:T('docs_new', 'New'), icon:'fa-plus', showLabel:true, placement:'end',
        tooltip:T('docs_new_tooltip', 'New document'), onClick:() => { void startNew(kind); } };
    }
    const toast = (message) => window.Portal?.ui?.showToast?.(T('docs_new_title', 'New document'), message, false);
    async function startNew(kind){
      if (state.newFlow || state.destroyed) return;
      const flows = flowsFor(kind);
      let flow = kind && flows.length === 1 ? flows[0] : null;
      if (!flow) {
        const choose = window.PlatformUI?.choose || window.Portal?.ui?.choose;
        if (typeof choose !== 'function') return;
        const picked = await choose(T('docs_new_which', 'What document type do you want to create?'),
          [...flows.map((entry) => ({ label:entry.label(), value:entry.id })), { label:T('docs_new_cancel', 'Cancel'), value:null }],
          { title:T('docs_new_title', 'New document') });
        flow = flows.find((entry) => entry.id === picked) || null;
      }
      if (!flow || state.destroyed || state.newFlow) return;
      if (!await loadFlowPlayer() || state.destroyed) { toast(T('docs_new_failed', 'This could not be opened. Try again.')); return; }
      let handedOn = false;
      try {
        state.newFlow = window.FirstMateAgenticFlow.open(null, {
          orgId:state.orgId,
          flowId:flow.id,
          // No project yet: the flow asks which one first.
          subject:{},
          ...(flow.draft ? { onProjectPicked:async ({ projectId, thread }) => {
            const started = await startDraft(flow, projectId, thread);
            if (started) handedOn = true;
            return started || null;
          } } : {}),
          files:[{ label:'Documents app (New)', path:'public/libraries/apps/documents/company.js' }, { label:'Agentic flows (server)', path:'public/v1/flows/agentic.ts' }],
          onClose:() => { state.newFlow = null; if (!handedOn) load({ silent:true }); }
        });
      } catch (error) {
        state.newFlow = null;
        console.warn('New document could not open its flow', error);
        toast(T('docs_new_failed', 'This could not be opened. Try again.'));
      }
    }
    /** A document flow's project was picked: the engine makes its draft there and opens the flow on it, the conversation going on. */
    async function startDraft(flow, projectId, thread){
      const engine = await mountEngine(projectId);
      if (!engine?.api?.startDocumentFlow) { toast(T('docs_new_engine_failed', 'Documents could not be opened for that project.')); return false; }
      const started = await Promise.resolve(engine.api.startDocumentFlow(flow.id, { thread })).catch((error) => { console.warn('The draft could not be made', error); return false; });
      if (state.engine !== engine) return false;
      if (started !== true) { destroyEngine(); toast(T('docs_new_draft_failed', 'The document could not be made on that project.')); return false; }
      // From now on the engine going back to no document (the flow closed) ends it; the engine's own list reads before
      // this (mounting, making the draft) do not.
      engine.started = true;
      return true;
    }
    /** The engine's host stays in the app through a redraw (it shows only while a document is open in it). */
    function keepEngineHost(){
      const host = state.engine?.host;
      if (host && !root.contains(host)) root.querySelector('[data-fm-documents-company]')?.appendChild(host);
    }
    function destroyEngine(){
      const engine = state.engine;
      state.engine = null;
      try { engine?.handle?.destroy?.(); } catch (error) { console.warn('The document engine could not be closed', error); }
      engine?.host?.remove();
    }
    /** The document engine (apps/documents/project.js) for one project, as the document viewer mounts it. */
    async function mountEngine(projectId){
      destroyEngine();
      if (!runtime?.mount || !projectId) return null;
      const record = await window.PlatformAPI?.projects?.get?.(state.orgId, projectId)?.catch?.(() => null);
      const project = { ...object(object(record?.document).data), id:projectId, organization_id:state.orgId };
      const host = document.createElement('div');
      host.className = 'fmdc-engine';
      host.hidden = true;
      const engine = { host, api:null, handle:null, projectId, started:false };
      state.engine = engine;
      keepEngineHost();
      try {
        const handle = await runtime.mount(host, 'project.documents', {
          surface:'project_modal', chrome:'project_modal', orgId:state.orgId, project, projectId, active:true,
          params:{ embed:{
            enabled:true,
            // The flow opens in a window over the page; a document opened from it (its steps, the editor) fills the app.
            focus:false,
            onReady:(api) => { engine.api = api; },
            onDocScreen:() => { host.hidden = !engine.api?.isDocScreenOpen?.(); },
            // Back to no document after the flow: the engine goes, and the list shows what was made.
            onListView:() => {
              if (!engine.started || state.engine !== engine) return;
              setTimeout(() => { if (state.engine === engine) { destroyEngine(); load({ silent:true }); } }, 0);
            }
          } }
        });
        if (state.engine !== engine) { try { handle?.destroy?.(); } catch (_) {} return null; }
        if (!handle || handle.denied || !engine.api) { destroyEngine(); return null; }
        engine.handle = handle;
        return engine;
      } catch (error) {
        console.warn('The document engine could not be mounted', error);
        if (state.engine === engine) destroyEngine();
        return null;
      }
    }

    function closeViewer(){
      const viewer = state.viewer;
      state.viewer = null;
      state.viewerDocId = '';
      viewer?.close?.();
    }

    function openDoc(docId, { fromRoute = false } = {}){
      const id = clean(docId);
      if (!id) return;
      if (state.viewer && state.viewerDocId === id) return;
      const doc = state.docs.find((entry) => clean(entry.id) === id) || null;
      if (!doc && state.loading) { state.openDocId = id; return; }
      const invoiceId = doc ? describe(doc).invoiceId : '';
      // An invoice is shown by the Invoices app (the same viewer, with the invoice's actions), when the person has it.
      if (invoiceId && window.Portal?.currentUser?.hasApp?.('portal.invoices') !== false && navigation?.navigate) {
        navigation.navigate({ tab:'invoices', invoice:invoiceId }, { source:'documents-company-invoice', ownedKeys:['tab', 'invoice', 'doc'] });
        return;
      }
      if (!window.FMDocViewer?.open) return;
      closeViewer();
      state.openDocId = id;
      if (!fromRoute) routePatch({ doc:id }, 'push');
      const project = object(doc?.project);
      state.viewerDocId = id;
      state.viewer = window.FMDocViewer.open({
        orgId:state.orgId,
        document:doc || { id },
        subtitle:[clean(project.title), clean(project.address)].filter(Boolean).join(' · '),
        // Without the record in the list (opened from a link), read it first.
        load:doc ? undefined : async () => {
          const result = await window.DocumentsAPI.documents.get(state.orgId, id);
          return { document:object(result?.document || result?.doc) };
        },
        facts:doc ? facts(doc) : [],
        onChange:() => load({ silent:true }),
        onClose:(reason) => {
          if (state.viewerDocId === id) { state.viewer = null; state.viewerDocId = ''; }
          state.openDocId = '';
          // Only the person closing it walks the route back; a host close or "Open project" leaves history alone.
          if (reason === 'person' && clean(navigation?.read?.()?.doc) === id) navigation?.backOrClose?.(['doc'], { doc:null }, { source:'documents-company-close' });
        }
      });
    }

    function facts(doc){
      const described = describe(doc);
      const project = object(doc.project);
      return [
        { label:(globalThis.PlatformLanguage?.text("documents","m_2e88df13ca7101","Type") ?? "Type"), value:described.typeLabel },
        { label:(globalThis.PlatformLanguage?.text("documents","m_aaebd7ccba0b30","Project") ?? "Project"), value:clean(project.title, project.address) },
        { label:(globalThis.PlatformLanguage?.text("documents","m_2b8c3448fa87a1","Amount") ?? "Amount"), value:described.totalCents ? money(described.totalCents) : '' },
        { label:(globalThis.PlatformLanguage?.text("documents","m_dc002b01a36e6f","Created") ?? "Created"), value:shortDate(doc.created_at) },
        { label:(globalThis.PlatformLanguage?.text("documents","m_6a171239c315c1","Updated") ?? "Updated"), value:shortDate(doc.updated_at) }
      ];
    }

    const unregisterRoute = navigation?.registerHandler?.(`documents-company-route:${context.instanceId || 'main'}`, {
      priority:415,
      immediate:true,
      apply(nextRoute){
        if (nextRoute.tab !== 'documents') return;
        // Another view (a pin, More apps, All documents): the gallery is drawn for it; invoices are read for Invoices.
        const nextKind = routeKind(nextRoute);
        if (nextKind !== state.kind) {
          state.kind = nextKind;
          if (nextKind === 'invoice' && !state.invoices.length) load({ silent:true });
          render();
        }
        const nextDoc = clean(nextRoute.doc);
        if (!nextDoc && state.viewer) { state.openDocId = ''; closeViewer(); }
        if (nextDoc && nextDoc !== state.viewerDocId) { state.openDocId = nextDoc; if (!state.loading) openDoc(nextDoc, { fromRoute:true }); }
      }
    });

    const refreshEvents = ['fm:documents:changed', 'fm:money:updated', 'fm:projects:refresh'];
    const scheduleRefresh = () => { if (state.active && !state.loading) load({ silent:true }); };
    refreshEvents.forEach((name) => window.addEventListener(name, scheduleRefresh));
    load();

    return {
      setActive(active){
        state.active = !!active;
        if (!active) closeViewer();
        if (active && Date.now() - state.loadedAt > 60000 && !state.loading) load({ silent:!!state.docs.length });
      },
      update(next = {}){
        const nextOrg = clean(next.orgId);
        if (!nextOrg || nextOrg === state.orgId) return;
        state.orgId = nextOrg;
        state.docs = [];
        state.receipts = [];
        state.projects = new Map();
        state.gallery?.destroy?.();
        state.gallery = null;
        load();
      },
      refresh(){ return load(); },
      destroy(){
        state.destroyed = true;
        state.loadToken += 1;
        closeViewer();
        try { state.newFlow?.close?.({ quiet:true }); } catch (_) {}
        destroyEngine();
        state.gallery?.destroy?.();
        state.gallery = null;
        unregisterRoute?.();
        refreshEvents.forEach((name) => window.removeEventListener(name, scheduleRefresh));
        root.innerHTML = '';
      }
    };
  }

  runtime.registerApp({
    id:'portal.documents', package:'documents', kind:'portal_tab',
    title:(globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), label:(globalThis.PlatformLanguage?.text("documents","m_5d7c7ad6033624","Documents") ?? "Documents"), icon:'fa-file-signature', order:41,
    surfaces:['portal_tab'], regions:['main'], visible:true, fullBleed:true,
    mount
  });
})();
