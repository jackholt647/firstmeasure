/* public/libraries/apps/photos/feed.js
 * Organization-wide media, document, and activity feed.
 */
(function(){
  if (!window.Portal) return;
  const { escapeHtml, injectCSS } = window.Portal.util;
  const { showToast } = window.Portal.ui;
  const APP = window.Portal.cfg || window.__APP || {};
  const TAB_ID = 'photos_feed';
  const PROJECT_CONFIG_MODULE_ID = 'project_configuration';
  const feedTerm = (key, fallback) => window.PlatformTerminology?.get?.(key,fallback) || window.Portal?.terminology?.get?.(key,fallback) || fallback;
  function feedFilterLabel(item, group){
    if (group === 'activity') {
      if (item.id === 'documents') return feedTerm('documents.documents','Documents');
      if (item.id === 'project') return `${feedTerm('projects.projects','Projects')} & ${feedTerm('scope.scope','Scope')}`;
      if (item.id === 'field') return feedTerm('crew.assigned_work','Field work');
    }
    if (group === 'documents') {
      if (item.id === 'receipt') return feedTerm('receipts.receipts','Receipts');
      if (item.id === 'invoice') return feedTerm('money.invoices','Invoices');
      if (item.id === 'proposal_report') return `${feedTerm('proposals.proposals','Proposals')} & reports`;
      if (item.id === 'contract') return feedTerm('documents.documents','Documents');
    }
    return item.label;
  }
  const PAGE_SIZE = 14;
  // GP-519: the views in the order their buttons show; Mosaic is first and the default (and the fallback for a view this
  // person may not use). The server's catalog says which views someone may use, not their order.
  const FEED_VIEW_ORDER = ['mosaic','list','small','large','posts'];
  // Feed page on a phone (the portal's mobile top bar width): the top bar carries the
  // title, and the views are List and Tiles (large tiles). A saved dense, mosaic or
  // posts choice shows as Tiles and is kept for wider screens. An organization whose
  // feed has neither keeps what it has.
  const FEED_MOBILE_QUERY = '(max-width: 820px)';
  function feedIsMobile(){ try { return !!window.matchMedia?.(FEED_MOBILE_QUERY).matches; } catch (error) { return false; } }
  function feedDeviceViews(){
    if (!feedIsMobile()) return state.views;
    const views = [
      ...(state.views.includes('list') ? ['list'] : []),
      ...(state.views.some((view) => ['small','large','mosaic'].includes(view)) ? ['large'] : [])
    ];
    return views.length ? views : state.views;
  }
  // Anything that sets state.density (route, click, load, mount) is the person's choice;
  // the page then shows the nearest view this device offers.
  function syncFeedDeviceDensity(){
    if (state.density !== state.deviceDensity || !state.densityChoice) state.densityChoice = state.density;
    const views = feedDeviceViews();
    const shown = views.includes(state.densityChoice) ? state.densityChoice : (views.includes('large') ? 'large' : views[0]);
    state.density = state.deviceDensity = shown;
  }
  if (window.matchMedia) {
    // Crossing the phone width re-renders the views, unless someone is writing in the feed
    // (an open post composer or a focused comment); the next render catches up.
    try { window.matchMedia(FEED_MOBILE_QUERY).addEventListener('change', () => {
      if (!state.root?.isConnected || state.composerOpen) return;
      const active = document.activeElement;
      if (active && state.root.contains(active) && active.matches('input,textarea,select,[contenteditable],[contenteditable] *')) return;
      render();
    }); } catch (error) {}
  }
  const DEFAULT_MEDIA_FILTERS = ['photo', 'video'];
  // 'media' is the photos and videos themselves (and their upload events); 'uploads' is every other file.
  const DEFAULT_ACTIVITY_FILTERS = ['payments', 'documents', 'engagement', 'calls', 'messages', 'media', 'uploads', 'project', 'scheduling', 'field'];
  const DOCUMENT_FILTERS = [
    { id:'receipt', label:(globalThis.PlatformLanguage?.text("photos","m_fc54001a0cc000","Receipts") ?? "Receipts"), icon:'fa-receipt' },
    { id:'invoice', label:(globalThis.PlatformLanguage?.text("photos","m_74b68c454b06a0","Invoices") ?? "Invoices"), icon:'fa-file-invoice-dollar' },
    { id:'proposal_report', label:(globalThis.PlatformLanguage?.text("photos","m_0eb5d8d48694f0","Proposals & reports") ?? "Proposals & reports"), icon:'fa-file-signature' },
    { id:'contract', label:(globalThis.PlatformLanguage?.text("photos","m_dcdcac34171224","Contracts & change orders") ?? "Contracts & change orders"), icon:'fa-file-contract' },
    { id:'other', label:(globalThis.PlatformLanguage?.text("photos","m_10222af7bca8a8","Other documents") ?? "Other documents"), icon:'fa-folder-open' }
  ];
  const ACTIVITY_FILTERS = [
    { id:'payments', label:(globalThis.PlatformLanguage?.text("photos","m_1a9ae672c03c56","Payments & expenses") ?? "Payments & expenses"), icon:'fa-dollar-sign' },
    { id:'documents', label:(globalThis.PlatformLanguage?.text("photos","m_408c208343964e","Proposals & documents") ?? "Proposals & documents"), icon:'fa-file-signature' },
    { id:'engagement', label:(globalThis.PlatformLanguage?.text("photos","m_3f573261ee80e3","Views & signatures") ?? "Views & signatures"), icon:'fa-signature' },
    { id:'calls', label:(globalThis.PlatformLanguage?.text("photos","m_e830f5588df87c","Calls") ?? "Calls"), icon:'fa-phone' },
    { id:'messages', label:(globalThis.PlatformLanguage?.text("photos","m_09d530e429d079","Messages & feedback") ?? "Messages & feedback"), icon:'fa-message' },
    { id:'media', label:(globalThis.PlatformLanguage?.text("photos","m_49e775f365e4e6","Media") ?? "Media"), icon:'fa-photo-film' },
    { id:'uploads', label:(globalThis.PlatformLanguage?.text("photos","m_5f42004754205c","Uploads") ?? "Uploads"), icon:'fa-cloud-arrow-up' },
    { id:'project', label:(globalThis.PlatformLanguage?.text("photos","m_ca88698f97c379","Project updates") ?? "Project updates"), icon:'fa-briefcase' },
    { id:'scheduling', label:(globalThis.PlatformLanguage?.text("photos","m_4249990706c50e","Scheduling") ?? "Scheduling"), icon:'fa-calendar-check' },
    { id:'field', label:(globalThis.PlatformLanguage?.text("photos","m_ab8a6ac7c744e8","Field work") ?? "Field work"), icon:'fa-helmet-safety' }
  ];
  let registered = false;
  let branchProjectConfig = { title_mode: 'all_contacts' };
  const markupThumbnailRevisions = new Map();
  const markupPresence = new Map();
  let state = {
    root: null,
    projects: [],
    items: [],
    groups: [],
    documents: [],
    activity: [],
    notes: [],
    users: [],
    manualPosts: [],
    departments: [],
    userDepartments: {},
    memberDepartmentIds: [],
    activityOptions: [],
    postSettings: {company_activity_types:null,department_activity_types:{},revision:0},
    canPost: false,
    canManagePostSettings: false,
    canManageFeed: false,
    canViewAllDepartments: false,
    postDepartments: [],
    feedHidden: new Set(),
    audienceQuery: '',
    composerOpen: false,
    composerText: '',
    composerDepartment: '',
    composerMentions: new Set(),
    composerMentionApi: null,
    composerFiles: [],
    composerGif: null,
    composerAudioFile: null,
    composerAudioNote: null,
    composerAudioAttachment: null,
    composerPreviewUrls: new Map(),
    composerPreviewIndex: -1,
    thumbnailStatus: new Map(),
    composerOperationId: '',
    composerBusy: false,
    query: '',
    density: 'mosaic',
    listOrganize: 'time',
    views:FEED_VIEW_ORDER.slice(),
    authorizedSources:new Map(),
    posts:new Map(),
    canComment:true,
    canReact:true,
    shownMenuOpen: false,
    presetEditing: '',
    visibleMedia: new Set(DEFAULT_MEDIA_FILTERS),
    visibleTags: new Set(),
    visibleDocuments: new Set(DOCUMENT_FILTERS.map(d=>d.id)),
    visibleActivity: new Set(DEFAULT_ACTIVITY_FILTERS),
    documentsLoading: false,
    documentsLoaded: false,
    visible: PAGE_SIZE,
    loading: false,
    loaded: false,
    observer: null,
    selected: new Set(),
    selectionMode: false,
    selectionAnchorId: '',
    dragSelecting: false,
    dragStartId: '',
    dragStartX: 0,
    dragStartY: 0,
    dragMode: 'add',
    dragMoved: false,
    dragLeftStartTile: false,
    dragPreview: new Set(),
    suppressClickId: '',
    downloadMenuOpen: false,
    pointerUpBound: false,
    title: (globalThis.PlatformLanguage?.text("photos","m_3eea4dfd8e947d","Feed") ?? "Feed"),
    subtitle: '',
    icon: 'fa-layer-group',
    uploadLabel: '',
    onUpload: null,
    enableProjectLinks: true,
    trashMode: false,
    routeRestoreKey: '',
    activeFeedViewer: null,
    closingFeedViewerFromRoute: false,
    openingProjectFromFeedViewer: false,
    noteObserver: null,
    mediaResizeObserver: null,
    activeUserModal: null,
    // Photos with no project (catalog.unassigned_media) and the phone camera that takes them.
    unassigned: [],
    unassignedAll: false,
    canAssignMedia: false,
    camera: null,
    cameraNext: false,
    cameraBatches: new Map(),
    cameraChoices: new Map(),
    reloadAfterLoad: false
  };

  function cleanText(value){ return String(value ?? '').trim(); }
  function firstText(...values){
    for (const value of values) {
      if (value && typeof value === 'object') continue;
      const text = cleanText(value);
      if (text) return text;
    }
    return '';
  }
  function orgId(){ return cleanText(APP.userOrgId || APP.orgId || window.__APP?.userOrgId || window.__APP?.orgId); }
  // Search by what is in a photo (v1/media-search): once typing pauses, the server answers which photos of the
  // organization (or of one project) show the words; they match alongside the text match. Where photo search
  // cannot run the answer is empty and only the text match is used.
  function photoContentSearch(holder, query, projectId, onChange){
    const text = cleanText(query).toLowerCase();
    holder.contentMatch ||= { query:'', ids:new Map() };
    clearTimeout(holder.contentMatchTimer);
    if (text.length < 2 || typeof window.PlatformAPI?.search?.photos !== 'function' || !orgId()) {
      if (holder.contentMatch.ids.size) { holder.contentMatch = { query:'', ids:new Map() }; onChange(); }
      return;
    }
    if (holder.contentMatch.query === text) return;
    holder.contentMatchTimer = setTimeout(async () => {
      const answer = await window.PlatformAPI.search.photos(orgId(), { query:text, projectId, limit:100 }).catch(() => null);
      if (cleanText(holder.query).toLowerCase() !== text) return;
      holder.contentMatch = { query:text, ids:new Map((answer?.available ? answer.results : []).map((result) => [cleanText(result.media_id), result.score])) };
      if (holder.contentMatch.ids.size) onChange();
    }, 350);
  }
  function photoContentMatches(holder, query, item){
    const match = holder.contentMatch;
    if (!match?.ids.size || match.query !== query) return false;
    return match.ids.has(cleanText(item.photo?.media_id)) || match.ids.has(mediaRouteId(item.photo));
  }
  function photoIdentity(photo = {}){
    return cleanText(photo.media_id || photo.id || photo.src || photo.thumb);
  }
  function isReceiptMedia(photo = {}){
    const owner = photo.owner && typeof photo.owner === 'object' ? photo.owner : {};
    const metadata = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    return !!photo.receipt
      || cleanText(owner.slot || photo.owner_slot).toLowerCase() === 'receipts'
      || cleanText(photo.document_type || photo.type || metadata.document_type).toLowerCase() === 'receipt'
      || cleanText(photo.source || metadata.source).toLowerCase() === 'expense_receipt_upload'
      || !!cleanText(photo.receipt_id || metadata.receipt_id);
  }
  function mediaRouteId(photo = {}){
    return window.Portal?.routeState?.mediaId?.(photo) || photoIdentity(photo);
  }
  function projectRouteId(project = {}){
    return window.Portal?.routeState?.projectId?.(project) || cleanText(project?.id);
  }
  function projectIdFromGroupKey(key = ''){
    const tail = cleanText(key).split('::').pop() || '';
    return /^project_/i.test(tail) || /^base_/i.test(tail) ? tail : '';
  }
  function sameProjectId(project = {}, id = ''){
    const key = cleanText(id);
    if (!key) return false;
    return [
      project?.id,
      project?.platform_project_id,
      project?.base_project_id
    ].some((value) => cleanText(value) === key);
  }
  function mergeProjectDetails(primary = {}, fallback = {}){
    const left = primary && typeof primary === 'object' ? primary : {};
    const right = fallback && typeof fallback === 'object' ? fallback : {};
    const merged = { ...right, ...left };
    const keepText = (key) => {
      const value = firstText(left[key]);
      const backup = firstText(right[key]);
      if (value) merged[key] = value;
      else if (backup) merged[key] = backup;
    };
    const keepArray = (key) => {
      const value = Array.isArray(left[key]) ? left[key] : [];
      const backup = Array.isArray(right[key]) ? right[key] : [];
      if (value.length) merged[key] = value;
      else if (backup.length) merged[key] = backup;
    };
    [
      'id',
      'platform_project_id',
      'base_project_id',
      'title',
      'project_title',
      'project_name',
      'projectName',
      'customer_name',
      'customerName',
      'primary_contact_name',
      'customer_email',
      'primary_contact_email',
      'customer_phone',
      'primary_contact_phone',
      'address',
      'project_type',
      'status',
      'workflow_state'
    ].forEach(keepText);
    ['contacts', 'proposals', 'events'].forEach(keepArray);
    const mergedPhotos = [];
    const photoIds = new Set();
    [...(Array.isArray(right.photos) ? right.photos : []), ...(Array.isArray(left.photos) ? left.photos : [])].forEach((photo) => {
      if (!photo || typeof photo !== 'object') return;
      const id = photoIdentity(photo);
      if (id && photoIds.has(id)) return;
      if (id) photoIds.add(id);
      mergedPhotos.push(photo);
    });
    if (mergedPhotos.length || Object.prototype.hasOwnProperty.call(left, 'photos') || Object.prototype.hasOwnProperty.call(right, 'photos')) {
      merged.photos = mergedPhotos;
    }
    const id = firstText(merged.platform_project_id, merged.base_project_id, merged.id);
    if (id) {
      merged.id = firstText(merged.id, id);
      merged.platform_project_id = firstText(merged.platform_project_id, id);
      merged.base_project_id = firstText(merged.base_project_id, id);
    }
    const contact = primaryProjectContact(merged);
    if ((!Array.isArray(merged.contacts) || !merged.contacts.length) && firstText(contact.name, contact.email, contact.phone)) {
      merged.contacts = [{ ...contact, primary: true }];
    }
    return withProjectDisplayAliases(merged);
  }
  function updatePhotoRoute(item = {}, scope = 'feed', options = {}){
    const photo = item.photo || item;
    const project = item.project || photo.__project || {};
    const photoId = mediaRouteId(photo);
    if (!photoId) return;
    const patch = { photo: photoId, photoScope: scope };
    const projectId = projectRouteId(project);
    if (scope === 'project') {
      patch.projectTab = 'photos';
      if (projectId) patch.project = projectId;
    } else {
      patch.tab = TAB_ID;
      // The global feed viewer is not inside a project modal, so it must not
      // leave `project` in the URL: on reload that reopens project chrome the
      // feed never dismisses. closePhotoRoute() already clears it this way.
      patch.project = null;
    }
    window.Portal?.navigation?.write?.(patch, { history:options.history || 'replace', source:options.source || 'photo-viewer', ownedKeys:['photo','photoScope'] });
  }
  function clearPhotoRoute(scope = ''){
    const route = window.Portal?.routeState?.get?.() || {};
    if (scope && route.photoScope && route.photoScope !== scope) return;
    const patch = { photo: null, photoScope: null };
    window.Portal?.navigation?.replace?.(patch, { source:'photo-clear', ownedKeys:['photo','photoScope'] });
  }
  function closePhotoRoute(scope = 'feed'){
    const route = window.Portal?.navigation?.read?.() || {};
    if (scope && route.photoScope && route.photoScope !== scope) return;
    window.Portal?.navigation?.backOrClose?.(['photo'], { photo:null, photoScope:null, ...(scope === 'feed' ? { project:null } : {}) }, { source:'photo-close' });
  }
  function photoSizeBytes(photo = {}){
    const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    return Math.max(0, Number(photo.size_bytes || photo.sizeBytes || meta.size_bytes || meta.original_size_bytes || meta.bytes || 0));
  }
  function isVideoMedia(photo = {}){
    const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    const explicit = cleanText(photo.media_type || photo.mediaType || photo.type || meta.media_type || meta.mediaType || meta.type).toLowerCase();
    if (explicit.startsWith('video')) return true;
    if (explicit.startsWith('image')) return false;
    const mime = cleanText(photo.mime_type || photo.mimeType || photo.content_type || photo.contentType || meta.mime_type || meta.mimeType || meta.content_type || meta.contentType).toLowerCase();
    if (mime.startsWith('video/')) return true;
    const url = cleanText(photo.src || photo.url || photo.thumb || photo.label || '').toLowerCase();
    return /\.(mp4|mov|m4v|webm|avi|mkv|ogv)(?:[?#].*)?$/.test(url);
  }
  function objectValue(value){
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }
  function documentId(doc = {}, fallback = ''){
    return firstText(doc.id, doc.document_id, doc.media_id, doc.mediaId, doc.url, doc.href, fallback);
  }
  function documentType(doc = {}){
    return cleanText(doc.document_type || doc.type || 'document').toLowerCase().replace(/[\s-]+/g, '_') || 'document';
  }
  function documentCategory(doc = {}){
    const type = documentType(doc);
    const metadata = objectValue(doc.metadata);
    const source = cleanText(doc.source || metadata.source).toLowerCase();
    if (type === 'receipt' || source === 'expense_receipt_upload' || firstText(doc.receipt_id, metadata.receipt_id)) return 'receipt';
    if (type === 'invoice' || firstText(doc.invoice_id, metadata.invoice_id)) return 'invoice';
    if (type === 'contract' || type === 'change_order' || type.includes('contract')) return 'contract';
    if (type === 'proposal' || type.includes('report')) return 'proposal_report';
    return 'other';
  }
  function documentMeta(doc = {}){
    const category = documentCategory(doc);
    return ({
      receipt:{ label:(globalThis.PlatformLanguage?.text("photos","m_ab3df34a8730df","Receipt") ?? "Receipt"), icon:'fa-receipt', color:'#b54708' },
      invoice:{ label:(globalThis.PlatformLanguage?.text("photos","m_1d5ea39cc421fc","Invoice") ?? "Invoice"), icon:'fa-file-invoice-dollar', color:'#175cd3' },
      proposal_report:{ label:documentType(doc).includes('report') ? 'Report' : 'Proposal', icon:documentType(doc).includes('report') ? 'fa-file-lines' : 'fa-file-signature', color:'#2563eb' },
      contract:{ label:documentType(doc) === 'change_order' ? 'Change order' : 'Contract', icon:'fa-file-contract', color:'#7c3aed' },
      other:{ label:(globalThis.PlatformLanguage?.text("photos","m_9c9b98b1f4e8c9","Document") ?? "Document"), icon:'fa-file-lines', color:'#64748b' }
    })[category];
  }
  function documentUrl(doc = {}){
    const mediaId = firstText(doc.media_id, doc.mediaId);
    if (mediaId && window.PlatformAPI?.media?.fileUrl) return window.PlatformAPI.media.fileUrl(orgId(), mediaId, 'original');
    return firstText(doc.url, doc.href, doc.src);
  }
  function documentTimestamp(doc = {}){
    return firstText(doc.uploaded_at, doc.created_at, doc.issued_at, doc.updated_at, doc.issue_date);
  }
  function normalizeFeedDocument(doc = {}, project = {}, index = 0){
    const meta = documentMeta(doc);
    const id = documentId(doc, `document_${index + 1}`);
    return {
      ...doc,
      id,
      document_type:documentType(doc),
      title:firstText(doc.title, doc.label, doc.file_name, doc.name, meta.label),
      type_label:cleanText(doc.type_label) === 'Document' && meta.label !== 'Document' ? meta.label : firstText(doc.type_label, meta.label),
      icon:cleanText(doc.type_label) === 'Document' && meta.label !== 'Document' ? meta.icon : firstText(doc.icon, meta.icon),
      color:cleanText(doc.type_label) === 'Document' && meta.label !== 'Document' ? meta.color : firstText(doc.color, meta.color),
      url:documentUrl(doc),
      project,
      project_id:firstText(doc.project_id, project.id, project.platform_project_id, project.base_project_id),
      timestamp:documentTimestamp(doc),
      category:documentCategory(doc)
    };
  }
  function normalizeInvoiceDocument(invoice = {}, project = {}, index = 0){
    const id = firstText(invoice.id, `invoice_${index + 1}`);
    return normalizeFeedDocument({
      ...invoice,
      id:`invoice:${id}`,
      invoice_id:id,
      title:firstText(invoice.invoice_number, invoice.title, `Invoice ${index + 1}`),
      document_type:'invoice',
      type_label:'Invoice',
      content_type:'application/pdf',
      file_name:`${firstText(invoice.invoice_number, 'invoice')}.pdf`,
      url:window.PaymentsAPI?.invoices?.pdfUrl?.(orgId(), id) || '',
      created_at:firstText(invoice.created_at, invoice.issue_date),
      updated_at:firstText(invoice.updated_at, invoice.created_at, invoice.issue_date)
    }, project, index);
  }
  function normalizeReceiptDocument(receipt = {}, project = {}, index = 0){
    const id = firstText(receipt.id, receipt.receipt_id, `receipt_${index + 1}`);
    const file = objectValue(receipt.file);
    const extraction = objectValue(receipt.extraction);
    return normalizeFeedDocument({
      ...receipt,
      id:`receipt:${id}`,
      receipt_id:id,
      title:firstText(receipt.title, extraction.vendor_name, extraction.vendor, file.file_name, `Receipt ${index + 1}`),
      document_type:'receipt',
      type_label:'Receipt',
      content_type:firstText(receipt.content_type, file.content_type),
      file_name:firstText(receipt.file_name, file.file_name),
      url:window.PaymentsAPI?.receipts?.fileUrl?.(orgId(), id, { inline:true }) || '',
      uploaded_at:firstText(receipt.uploaded_at, receipt.created_at)
    }, project, index);
  }
  function activityPayload(event = {}){
    return objectValue(event.payload);
  }
  function activityContext(event = {}){
    return objectValue(event.context);
  }
  // A photo or video added (or shared): the Media filter. A document or other file stays an upload.
  function feedEventIsPhotoOrVideo(event = {}){
    const type = cleanText(event.type).toLowerCase();
    if (!/^(media\.(uploaded|shared)|customer\.upload\.added)$/.test(type)) return false;
    const payload = activityPayload(event);
    const kind = firstText(payload.kind, payload.media_kind).toLowerCase();
    const contentType = cleanText(payload.content_type).toLowerCase();
    if (kind) return /^(photo|image|video)$/.test(kind);
    if (contentType) return /^(image|video)\//.test(contentType);
    return type.startsWith('media.');
  }
  // GP-550: every card the Feed draws belongs to one or more kinds of activity in Shown and shows only while one of them
  // is on, so turning every kind off empties the Feed. Something that is two things at once (an invoice is a document
  // and a payment) shows while either is on. The first kind is the one the card opens to.
  function feedActivityKinds(event = {}){
    const type = cleanText(event.type).toLowerCase();
    if (feedEventIsPhotoOrVideo(event)) return ['media'];
    // The event's own kind wins over its notification group where the group is broader than Shown's boxes.
    if (type.startsWith('call.')) return ['calls'];
    if (type === 'portal.visited' || /^(proposal|document|contract)\.(viewed|opened|signed|declined)$/.test(type)) return ['engagement'];
    if (/^invoice\./.test(type) || type === 'receipt.uploaded') return ['payments', 'documents'];
    if (type === 'document.ingested') return ['documents', 'uploads'];
    const group = event.feed_presentation?.group;
    const categories = {payments:'payments',expenses:'payments',payroll:'payments',signatures:'engagement',portal:'engagement',documents:'documents',files:'uploads',messages:'messages',feedback:'messages',mentions:'messages',scheduling:'scheduling',scopes:'project',tasks:'project',projects:'project',leads:'project',notes:'project',organization:'project',materials:'field',field_work:'field',checklists:'field',measurements:'field'};
    if (group && categories[group]) return [categories[group]];
    if (/^(payment|expense|payroll)\./.test(type)) return ['payments'];
    if (/^(proposal|document|contract)\./.test(type)) return /\.completed$/.test(type) ? ['engagement'] : ['documents'];
    if (/^(communication|sms|email|feedback|chat)\./.test(type)) return ['messages'];
    if (type.startsWith('project.event') || type.startsWith('recurrence.')) return ['scheduling'];
    if (/^(material|crew|measurement|labor|punch_list)\./.test(type)) return ['field'];
    return ['project'];
  }
  function feedActivityCategory(event = {}){
    return feedActivityKinds(event)[0];
  }
  // Invoices and receipts are documents and also Payments & expenses; every other document is Documents.
  function feedDocumentKinds(doc = {}){
    return ['invoice', 'receipt'].includes(doc.category) ? ['documents', 'payments'] : ['documents'];
  }
  // A photo or video is Media; a document kept with the project's photos is Documents; any other file is Uploads.
  function feedMediaKind(photo = {}){
    if (cleanText(photo.resource_type) === 'document') return 'documents';
    if (isVideoMedia(photo)) return 'media';
    const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    // A project photo's kind is "media_reference". Classify the file it points at.
    const type = firstText(photo.mime_type, photo.content_type, meta.mime_type, meta.content_type,
      photo.media_type, meta.media_type, photo.kind === 'media_reference' ? '' : photo.kind, meta.kind).toLowerCase();
    return type && !/^(image|photo|video)/.test(type) ? 'uploads' : 'media';
  }
  function feedKindsShown(kinds = []){
    return kinds.some((kind) => state.visibleActivity.has(kind));
  }
  // A media card: its kind is on, and a photo or video also passes the photo/video choice.
  function feedMediaItemShown(item = {}){
    const kind = feedMediaKind(item.photo);
    return state.visibleActivity.has(kind) && (kind !== 'media' || state.visibleMedia.has(isVideoMedia(item.photo) ? 'video' : 'photo'));
  }
  function feedActivityIcon(event = {}){
    const type = cleanText(event.type);
    if (type === 'payment.received' || type === 'proposal.payment.received' || type === 'document.payment.received') return 'fa-circle-dollar-to-slot';
    if (type === 'receipt.uploaded' || type === 'media.uploaded' || type === 'document.ingested') return 'fa-cloud-arrow-up';
    if (type.includes('signed')) return 'fa-signature';
    if (type.includes('viewed') || type.includes('opened') || type === 'portal.visited') return 'fa-eye';
    if (type.includes('sent')) return 'fa-paper-plane';
    if (type.startsWith('communication') || type.startsWith('call')) return 'fa-phone';
    if (type.startsWith('project.event') || type.startsWith('recurrence')) return 'fa-calendar-check';
    if (type.startsWith('material')) return 'fa-truck-ramp-box';
    if (type.startsWith('crew')) return 'fa-helmet-safety';
    if (type.startsWith('invoice')) return 'fa-file-invoice-dollar';
    if (type.startsWith('proposal') || type.startsWith('document')) return 'fa-file-signature';
    return 'fa-bolt';
  }
  function feedActor(event = {}){
    const payload = activityPayload(event);
    const context = activityContext(event);
    const actorId = firstText(event.actor_user_id, context.actor_user_id, payload.actor_user_id);
    const user = state.users.find((entry) => [entry.id, entry.user_id, entry.email].map(cleanText).includes(actorId));
    return firstText(user?.name, user?.display_name, payload.actor_name, context.actor_name, context.actor_email, user?.email, actorId && actorId !== 'system' ? 'A team member' : 'System');
  }
  function activityObjectLabel(event = {}){
    const payload = activityPayload(event);
    if (['project.event_scheduled','project.event.started','project.event.completed'].includes(cleanText(event.type))) return firstText(payload.event?.title, payload.title);
    return firstText(payload.title, payload.document_title, payload.proposal_title, payload.invoice_number, payload.file_name, payload.contact_name);
  }
  // What happened, in plain words, for a Feed entry. Copy is keyed (feed_act_*) so it can be translated and edited.
  // An event with no person behind it (an automation, a sample) reads in the passive voice rather than "System …".
  // The project's own title or address is not repeated after the action: the entry shows the project on its own line.
  const FEED_AREA_WORDS = { payments:['feed_area_payments','Payment update'], expenses:['feed_area_expenses','Expense update'], payroll:['feed_area_payroll','Pay update'], signatures:['feed_area_signatures','Signature update'], documents:['feed_area_documents','Document update'], files:['feed_area_files','File update'], messages:['feed_area_messages','Message update'], feedback:['feed_area_feedback','Feedback update'], scheduling:['feed_area_scheduling','Schedule update'], scopes:['feed_area_scopes','Work update'], tasks:['feed_area_tasks','Work update'], materials:['feed_area_materials','Materials update'], field_work:['feed_area_field_work','Field work update'], measurements:['feed_area_measurements','Measurements update'], checklists:['feed_area_checklists','Checklist update'], leads:['feed_area_leads','Lead update'], projects:['feed_area_projects','Project update'], notes:['feed_area_notes','Note update'], portal:['feed_area_portal','Customer portal update'], organization:['feed_area_organization','Company update'], websites:['feed_area_websites','Website update'], mentions:['feed_area_mentions','Mention'] };
  function feedActorKnown(event = {}){
    const name = feedActor(event);
    return !!name && name !== 'System';
  }
  function feedActivitySummary(event = {}){
    const actor = feedActor(event);
    const known = feedActorKnown(event);
    const type = cleanText(event.type);
    const payload = activityPayload(event);
    const noun = (key, fallback) => window.PlatformTerminology?.get?.(key, fallback) || window.Portal?.terminology?.get?.(key, fallback) || fallback;
    // Mid-sentence nouns from the terminology system are capitalized there ("Project"); a sentence reads an ordinary
    // capitalized word in lower case. Anything else (an acronym, a brand) is kept as the organization wrote it.
    const word = (key, fallback) => {
      const plain = cleanText(noun(key, fallback));
      return /^[A-Z][a-z]+(?: [a-z]+)*$/.test(plain) ? plain.toLowerCase() : plain || fallback;
    };
    const article = (text) => `${/^[aeiou]/i.test(text) ? 'an' : 'a'} ${text}`;
    const project = findActivityProject(event);
    const rawObject = activityObjectLabel(event);
    const sameAsProject = (text) => {
      const value = cleanText(text).toLowerCase();
      if (!value) return false;
      const names = [project ? projectTitle(project) : '', project ? savedProjectTitle(project) : '', project ? projectAddress(project) : '', cleanText(payload.address), activityProjectLabel(event)].map((entry) => cleanText(entry).toLowerCase()).filter(Boolean);
      return names.includes(value);
    };
    const object = sameAsProject(rawObject) ? '' : rawObject;
    const withObject = (text, value = object) => value ? `${text}: ${value}` : text;
    // say(key, active, passive, vars): the active line names the person; the passive one is for events with none.
    const say = (key, active, passive, vars = {}) => known
      ? feedText(key, active, { actor, ...vars })
      : feedText(`${key}_auto`, passive, vars);
    const payloadType = cleanText(payload.document_type);
    const documentType = firstText(payload.document_type_label, payloadType === 'proposal' ? word('proposals.proposal','proposal') : payloadType ? word('documents.document','document') : '');
    const presentation = event.feed_presentation || {};
    const scope = firstText(presentation.scope_title, payload.scope_title, noun('scope.scope','Scope'));
    const task = firstText(presentation.node_title, payload.node_title, payload.title, '');
    const customer = word('contacts.customer','customer');
    const Customer = customer.charAt(0).toUpperCase() + customer.slice(1);
    if (type === 'work.plan.started') return `${scope} started`;
    if (type === 'work.plan.completed') return `${scope} completed`;
    if (type === 'work.node.completed') {
      if (!task) return say('feed_act_step_done', '{actor} finished a step in {scope}', 'A step in {scope} is done', { scope });
      return presentation.scope_title
        ? say('feed_act_step_done_in', '{actor} finished “{task}” in {scope}', '“{task}” is done in {scope}', { task, scope })
        : say('feed_act_step_done_task', '{actor} finished “{task}”', '“{task}” is done', { task });
    }
    if (type === 'project.created') {
      const project = word('projects.project','project');
      return withObject(say('feed_act_project_created', '{actor} created {a_project}', 'New {project} created', { project, a_project:article(project) }));
    }
    if (type === 'document.created') {
      const document = documentType || word('documents.document','document');
      return withObject(say('feed_act_document_created', '{actor} started {a_document}', 'New {document} started', { document, a_document:article(document) }));
    }
    if (type === 'material.lines.created') {
      const count = Number(payload.line_count) || 0;
      const title = cleanText(payload.title);
      return withObject(count
        ? say('feed_act_materials_listed', '{actor} listed {count} materials', '{count} materials listed', { count })
        : say('feed_act_materials_started', '{actor} started a material list', 'Material list started'), title);
    }
    if (type === 'contact.created') return withObject(say('feed_act_contact_added', '{actor} added a contact', 'New contact added'), cleanText(payload.contact_name || payload.name));
    if (type === 'lead.received') return withObject(feedText('feed_act_lead_received', 'New lead received'), object);
    if (type === 'opportunity.won') return say('feed_act_sale_won', '{actor} marked the sale won', 'Sale won');
    if (type === 'opportunity.lost') return say('feed_act_sale_lost', '{actor} marked the sale lost', 'Sale lost');
    if (type === 'measurement.report.ordered') return say('feed_act_measurements_ordered', '{actor} ordered a measurement report', 'Measurement report ordered');
    if (type === 'measurement.report.completed') return feedText('feed_act_measurements_ready', 'Measurement report ready');
    if (type === 'media.uploaded') {
      const contentType = cleanText(payload.content_type);
      const isDocument = contentType && !/^(image|video)\//.test(contentType);
      const isVideo = /^video\//.test(contentType) || cleanText(payload.kind) === 'video';
      if (isDocument) return withObject(say('feed_act_file_added', '{actor} uploaded a file', 'File added'), cleanText(payload.file_name));
      return isVideo ? say('feed_act_video_added', '{actor} added a video', 'Video added') : say('feed_act_photo_added', '{actor} added a photo', 'Photo added');
    }
    if (['proposal.viewed','document.viewed','document.opened','contract.opened','contract.viewed'].includes(type)) {
      const what = type.startsWith('proposal') ? word('proposals.proposal','proposal') : documentType || word('documents.document','document');
      return withObject(feedText('feed_act_customer_opened', '{Customer} opened {a_document}', { Customer, a_document:article(what) }));
    }
    if (['proposal.signed','document.signed','contract.signed'].includes(type)) {
      const what = type.startsWith('proposal') ? word('proposals.proposal','proposal') : documentType || word('documents.document','document');
      return withObject(feedText('feed_act_customer_signed', '{Customer} signed {a_document}', { Customer, a_document:article(what) }));
    }
    if (type === 'document.declined') return withObject(feedText('feed_act_customer_declined', '{Customer} declined {a_document}', { Customer, a_document:article(documentType || word('documents.document','document')) }));
    if (type === 'portal.visited') return feedText('feed_act_customer_portal', '{Customer} opened their portal', { Customer });
    if (type === 'communication.received') return feedText('feed_act_customer_message', '{Customer} sent a message', { Customer });
    if (type === 'lead.conversation') {
      // A call or message through a lead provider (Google Local Services Ads); the text and recording stay on the project.
      const minutes = Number(payload.duration_seconds) > 0 ? ` (${Math.floor(Number(payload.duration_seconds) / 60)}:${String(Number(payload.duration_seconds) % 60).padStart(2, '0')})` : '';
      const quoted = cleanText(payload.text) ? `: “${cleanText(payload.text).slice(0, 140)}${cleanText(payload.text).length > 140 ? '…' : ''}”` : '';
      if (cleanText(payload.participant) === 'ADVERTISER') return `${feedText('feed_act_lead_provider_reply', 'Your team replied through Google')}${quoted}`;
      if (cleanText(payload.channel) === 'PHONE_CALL') return `${feedText('feed_act_lead_provider_call', '{Customer} called through Google', { Customer })}${minutes}`;
      return `${feedText('feed_act_lead_provider_message', '{Customer} sent a message through Google', { Customer })}${quoted}`;
    }
    if (type === 'project.event.started' || type === 'project.event.completed') {
      if (type === 'project.event.completed' && payload.event?.completed_emitted_at && !firstText(event.actor_user_id,activityContext(event).actor_user_id)) return `Scheduled event ended${object ? `: ${object}` : ''}`;
      const eventType = firstText(payload.event_type_label,payload.event?.type_label);
      const verb = type === 'project.event.started' ? 'started' : 'completed';
      const eventLabel = eventType === 'project work' ? eventType : eventType && eventType !== 'custom' ? `${/^[aeiou]/i.test(eventType) ? 'an' : 'a'} ${eventType}` : 'an event';
      return `${actor} ${verb} ${eventLabel}${object ? `: ${object}` : ''}`;
    }
    if (type === 'work.plan.stage_manually_set') {
      const stage = firstText(payload.to_stage_title, payload.stage_title);
      return `${actor} moved the ${word('projects.project','project')} to ${stage || noun('projects.stage','Stage')}${presentation.scope_title ? ` · ${scope}` : ''}`;
    }
    if (documentType && type === 'document.sent') return `${actor} sent ${article(documentType)} to the ${customer}${object ? `: ${object}` : ''}`;
    const scheduledType=firstText(payload.event_type_label,payload.event?.type_label,payload.event_type_default_id,payload.event_kind,payload.event?.event_type_default_id,payload.event?.kind).replace(/_/g,' ');
    const action = ({
      'payment.received':'took a payment',
      'proposal.payment.received':'took a proposal payment',
      'document.payment.received':'took a document payment',
      'payment.refunded':'refunded a payment',
      'invoice.created':'created an invoice',
      'invoice.sent':'sent an invoice to the customer',
      'receipt.uploaded':'uploaded a receipt',
      'expense.recorded':'recorded an expense',
      'proposal.created':'created a proposal',
      'proposal.sent':'sent a proposal to the customer',
      'document.sent':'sent a document to the customer',
      'document.completed':'completed a document',
      'document.ingested':'uploaded a document',
      'call.completed':'made a call',
      'communication.sent':'sent a message',
      'communication.auto_replied':'sent an automatic reply',
      'media.shared':'shared media with the customer',
      'project.contact.attached':'attached a contact',
      'project.event_scheduled':`scheduled ${scheduledType && scheduledType!=='custom' ? `${/^[aeiou]/i.test(scheduledType)?'an':'a'} ${scheduledType}` : 'an event'}`,
      'material.delivery.completed':'completed a material delivery',
      'material.order.placed':'placed a material order',
      'crew.clock.in':'clocked in',
      'crew.clock.out':'clocked out',
      'crew.checklist.completed':'completed a checklist',
      'note.created':'added a note',
      'feedback.request.sent':'sent a feedback request'
    })[type];
    // An event with no wording of its own says which part of the work changed, never the event's internal description.
    if (!action) {
      const area = FEED_AREA_WORDS[cleanText(presentation.group)] || ['feed_area_other','Update'];
      return withObject(feedText(area[0], area[1]));
    }
    const names = {project:['projects.project','project'],proposal:['proposals.proposal','proposal'],document:['documents.document','document'],contract:['documents.document','document'],customer:['contacts.customer','customer'],invoice:['money.invoice','invoice'],receipt:['receipts.receipt','receipt'],material:['materials.material','material']};
    const wording = action.replace(/\b(?:(a|an) )?(project|proposal|document|contract|customer|invoice|receipt|material)\b/g, (match, a, entry) => { const value = word(...names[entry]); return a ? article(value) : value; });
    return `${actor} ${wording}${object ? `: ${object}` : ''}`;
  }
  function isPhotoTrashed(photo = {}){
    const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    return !!(photo.trashed_at || photo.deleted_at || meta.trashed_at || meta.deleted_at || meta.in_trash || photo.in_trash);
  }
  function withTrashState(photo = {}, trashed = true){
    const now = new Date().toISOString();
    const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    const nextMeta = { ...meta };
    if (trashed) {
      nextMeta.trashed_at = nextMeta.trashed_at || now;
      nextMeta.deleted_at = nextMeta.deleted_at || now;
      nextMeta.in_trash = true;
      return { ...photo, trashed_at: photo.trashed_at || now, deleted_at: photo.deleted_at || now, in_trash: true, metadata: nextMeta };
    }
    delete nextMeta.trashed_at;
    delete nextMeta.deleted_at;
    delete nextMeta.in_trash;
    const next = { ...photo, in_trash: false, metadata: nextMeta };
    delete next.trashed_at;
    delete next.deleted_at;
    return next;
  }
  function featureEnabled(){
    return !!window.Portal?.appFlags?.has?.('platform', 'photos_feed');
  }
  function photoLibrary(){ return window.PlatformAPI?.projectMedia || null; }
  function firstMeasurePhotoOptions(){
    return {
      orgId: orgId(),
      width: 640,
      firstMeasureBaseUrl: cleanText(APP.firstMeasureApiBase || APP.firstmeasureApiBase || ''),
      firstMeasureUrlBuilder: window.Portal?.firstMeasureUrl || null
    };
  }
  function normalizeProjectConfig(config){
    const mode = cleanText(config?.title_mode || config?.project_title_mode || 'all_contacts');
    return {
      ...(config && typeof config === 'object' ? config : {}),
      title_mode: ['all_contacts', 'customer_name', 'address', 'manual'].includes(mode) ? mode : 'all_contacts'
    };
  }
  async function loadBranchProjectConfig(){
    if (!window.Portal?.branchModules?.get) return branchProjectConfig;
    try {
      const doc = await window.Portal.branchModules.get(PROJECT_CONFIG_MODULE_ID);
      branchProjectConfig = normalizeProjectConfig(doc?.data || doc || {});
    } catch (error) {
      branchProjectConfig = normalizeProjectConfig(null);
      if (Number(error?.status || 0) !== 404) console.warn('Unable to load Photo Feed project configuration', error);
    }
    return branchProjectConfig;
  }
  function primaryProjectContact(project = {}){
    const contacts = Array.isArray(project.contacts) ? project.contacts : [];
    const contact = contacts.find((entry) => firstText(entry?.name, entry?.email, entry?.phone)) || {};
    const resident = project.resident && typeof project.resident === 'object' && !Array.isArray(project.resident) ? project.resident : {};
    const customer = project.customer && typeof project.customer === 'object' && !Array.isArray(project.customer) ? project.customer : {};
    return {
      name: firstText(contact.name, typeof project.resident === 'string' ? project.resident : '', project.resident_name, project.residentName, project.customer_name, project.primary_contact_name, resident.name, customer.name),
      email: firstText(contact.email, project.resident_email, project.residentEmail, project.customer_email, project.primary_contact_email, resident.email, customer.email),
      phone: firstText(contact.phone, project.resident_phone, project.residentPhone, project.customer_phone, project.primary_contact_phone, resident.phone, customer.phone)
    };
  }
  function withProjectDisplayAliases(project = {}){
    const contact = primaryProjectContact(project);
    return {
      ...project,
      customer_name: firstText(project.customer_name, project.customerName, contact.name),
      primary_contact_name: firstText(project.primary_contact_name, contact.name),
      customer_email: firstText(project.customer_email, contact.email),
      primary_contact_email: firstText(project.primary_contact_email, contact.email),
      customer_phone: firstText(project.customer_phone, contact.phone),
      primary_contact_phone: firstText(project.primary_contact_phone, contact.phone)
    };
  }
  function savedProjectTitle(project = {}){
    const title = firstText(project.title, project.project_title, project.project_name, project.projectName, project.name);
    const address = projectAddress(project);
    return title && title.toLowerCase() !== address.toLowerCase() ? title : '';
  }
  function projectTitle(project = {}){
    const savedTitle = savedProjectTitle(project);
    if (savedTitle && branchProjectConfig?.title_mode === 'manual') return savedTitle;
    const mode = branchProjectConfig?.title_mode || 'all_contacts';
    const contact = {...primaryProjectContact(project)};
    if(mode === 'all_contacts') contact.name = window.Portal?.modules?.request?.formatProjectContactNames?.(project.contacts) || contact.name;
    const address = projectAddress(project);
    if (mode === 'manual') return firstText(contact.name, address, 'Untitled project');
    if (mode === 'address') return firstText(address, contact.name, 'Untitled project');
    return firstText(contact.name, address, 'Untitled project');
  }
  function projectAddress(project = {}){
    return firstText(project.address, project.project_address, project.property_address, project.formatted_address);
  }
  function projectSubtitle(project = {}){
    const title = projectTitle(project);
    const address = projectAddress(project);
    if (address && address.toLowerCase() !== title.toLowerCase()) return address;
    const contact = primaryProjectContact(project);
    if (contact.name && contact.name.toLowerCase() !== title.toLowerCase()) return contact.name;
    return '';
  }
  function parseDate(value){
    const date = value instanceof Date ? value : new Date(value || '');
    return Number.isFinite(date.getTime()) ? date : null;
  }
  function dateKey(value){
    const date = parseDate(value);
    if (!date) return "undated";
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  function dateLabel(key){
    if (key === "undated") return "Unknown date";
    const today = dateKey(new Date());
    const yesterdayDate = new Date();
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    if (key === today) return 'Today';
    if (key === dateKey(yesterdayDate)) return 'Yesterday';
    const date = parseDate(`${key}T12:00:00`);
    return date ? date.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : key;
  }
  // When the photo was added: the app's send time (metadata.uploaded_at), so a photo that waited on the device without a
  // connection is listed when it was added, not when it arrived; else when the server got it. Lists sort and group by
  // this, never by the file's own date: pictures from a computer carry dates from years ago (GP-499).
  function photoUploadedAt(photo = {}){
    const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    return cleanText(photo.uploaded_at || meta.uploaded_at || photo.created_at || meta.created_at || photo.updated_at || meta.updated_at || new Date(0).toISOString());
  }
  // When the photo was taken (metadata.taken_at, sent with the upload: camera time or the file's own date); the upload
  // time for older photos. Shown in a photo's details, never used to order a list.
  function photoTakenAt(photo = {}){
    const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    return cleanText(photo.taken_at || meta.taken_at) || photoUploadedAt(photo);
  }
  function uploader(photo = {}){
    return window.FirstMateMarkup?.uploader?.(photo) || { name: '', email: '', at: photoUploadedAt(photo), takenAt: photoTakenAt(photo) };
  }
  // ── Photos waiting on this device (docs/architecture/offline.md, "Photos and files") ──
  // A photo taken without a connection is in the grid at once, from the file the device holds. Its tile carries a
  // slot for the offline UI's mark (PlatformOfflineUI.waitingBadge shows itself only while that record waits).
  const offlineWaiting = new Set();
  function offlineMediaId(photo = {}){
    return cleanText(photo?.media_id || photo?.id);
  }
  function isWaitingMedia(photoOrId){
    const id = typeof photoOrId === 'string' ? cleanText(photoOrId) : offlineMediaId(photoOrId);
    return !!id && (window.PlatformOffline?.isPending?.(id) === true || offlineWaiting.has(id));
  }
  function offlineWaitSlotHtml(photo){
    const id = offlineMediaId(photo);
    return id && isWaitingMedia(id) ? `<span class="pf-offline-wait" data-offline-wait="${escapeHtml(id)}"></span>` : '';
  }
  // Where the offline UI is not loaded, a plain mark so a waiting photo is never shown as if it were uploaded.
  function plainWaitingBadge(id){
    const badge = document.createElement('span');
    const label = feedText('offline_waiting_upload','Waiting to upload');
    badge.className = 'pf-offline-wait-chip';
    badge.title = label;
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', label);
    badge.innerHTML = '<i class="fas fa-cloud-arrow-up" aria-hidden="true"></i>';
    const sync = () => { badge.hidden = !isWaitingMedia(id); };
    const stop = window.PlatformOffline?.on?.('state', () => { if (!badge.isConnected) { stop?.(); return; } sync(); });
    sync();
    return badge;
  }
  function fillOfflineWaits(root){
    // A slot is filled once; one that got the plain mark before the offline UI had loaded gets the UI's own later.
    root?.querySelectorAll?.('[data-offline-wait]:empty, [data-offline-wait][data-offline-wait-plain]').forEach((slot) => {
      const id = slot.dataset.offlineWait;
      let badge = null;
      try { badge = window.PlatformOfflineUI?.waitingBadge?.({ record:id }) || null; } catch (_) { badge = null; }
      if (badge instanceof Node) { slot.removeAttribute('data-offline-wait-plain'); slot.replaceChildren(badge); return; }
      if (slot.firstChild) return;
      slot.setAttribute('data-offline-wait-plain', '');
      slot.append(plainWaitingBadge(id));
      // The offline UI loads after the page's own apps: look again once it has had time to.
      [1000, 4000].forEach((delay) => setTimeout(() => { if (slot.isConnected && window.PlatformOfflineUI?.waitingBadge) fillOfflineWaits(slot.parentElement); }, delay));
    });
  }
  const offlineWaitRoots = new WeakSet();
  // Galleries draw themselves again often; the slots of each new drawing are filled as they appear.
  function watchOfflineWaits(root){
    if (!root || offlineWaitRoots.has(root) || typeof MutationObserver !== 'function') { fillOfflineWaits(root); return; }
    offlineWaitRoots.add(root);
    let queued = false;
    new MutationObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; fillOfflineWaits(root); });
    }).observe(root, { childList:true, subtree:true });
    fillOfflineWaits(root);
  }
  // The waiting changes that exist only for this photo: its upload, and the list save that added it.
  const discardingHere = new Set();
  async function discardWaitingMedia(mediaId){
    const offline = window.PlatformOffline;
    const id = cleanText(mediaId);
    offlineWaiting.delete(id);
    if (!id || typeof offline?.pending !== 'function') return 0;
    // The page that takes a photo back updates its own gallery; it does not also react to the queue's event.
    discardingHere.add(id);
    setTimeout(() => discardingHere.delete(id), 10000);
    const entries = (await offline.pending({ record:id }).catch(() => [])) || [];
    let discarded = 0;
    for (const entry of entries) {
      if (!(entry.records || []).every((record) => cleanText(record) === id)) continue;
      if (await offline.discard(entry.id).catch(() => false)) discarded += 1;
    }
    return discarded;
  }
  // The photos among `ids` whose upload itself still waits on this device. A photo the server has, with only a
  // rename or a tag waiting, is not one: deleting it goes to the trash like any other.
  async function uploadsWaiting(ids = []){
    const out = new Set();
    for (const value of ids) {
      const id = cleanText(value);
      if (!id || !isWaitingMedia(id)) continue;
      if (offlineWaiting.has(id)) { out.add(id); continue; }
      const entries = (await Promise.resolve(window.PlatformOffline?.pending?.({ record:id })).catch(() => [])) || [];
      if (entries.some((entry) => entry.kind === 'upload')) out.add(id);
    }
    return out;
  }
  window.PlatformOffline?.on?.('synced', (entry) => { if (entry?.write !== 'media.update') (entry?.records || []).forEach((record) => offlineWaiting.delete(cleanText(record))); });
  window.PlatformOffline?.on?.('discarded', (entry) => {
    if (entry?.write !== 'media.update') (entry?.records || []).forEach((record) => offlineWaiting.delete(cleanText(record)));
    // A rename or a tag made on a photo whose upload was thrown away has nothing left to change.
    if (entry?.contract === 'media' && entry.write === 'media.upload') {
      (entry.records || []).forEach((record) => {
        Promise.resolve(window.PlatformOffline?.pending?.({ record })).then((entries) => (entries || []).filter((other) => other.write === 'media.update').forEach((other) => window.PlatformOffline.discard(other.id))).catch(() => {});
      });
    }
    // A photo with no project that was thrown away from the sync list leaves the Unassigned group.
    if (entry?.contract === 'media' && entry.write === 'media.upload' && state.loaded && state.root?.isConnected && (state.unassigned || []).some((item) => (entry.records || []).includes(item.mediaId))) {
      state.unassigned = state.unassigned.filter((item) => !(entry.records || []).includes(item.mediaId));
      render();
    }
  });
  function userModalsEnabled(){
    const appFlags = window.Portal?.appFlags;
    const current = window.Portal?.appFlags?.current?.();
    if (!current) return true;
    if (current?.missing === true) return true;
    const value = appFlags?.value?.('platform', 'user_modals', undefined);
    if (typeof value === 'boolean') return value;
    return appFlags?.has?.('platform', 'user_modals') || true;
  }
  function userActivityEnabled(){
    const appFlags = window.Portal?.appFlags;
    const value = appFlags?.value?.('platform', 'user_activity', undefined);
    if (typeof value === 'boolean') return value;
    return !!appFlags?.has?.('platform', 'user_activity');
  }
  function activityIcon(type = ''){
    if (type === 'photo_uploaded' || type === 'media_uploaded') return 'fa-upload';
    if (type === 'photo_commented') return 'fa-comment';
    if (type === 'roof_report_ordered') return 'fa-ruler-combined';
    if (type === 'proposal_started') return 'fa-file-signature';
    return 'fa-bolt';
  }
  function activityLabel(type = ''){
    return ({
      photo_uploaded: 'Uploaded media',
      media_uploaded: 'Uploaded media',
      photo_commented: 'Commented on media',
      roof_report_ordered: 'Ordered a roof report',
      proposal_started: 'Started a proposal'
    }[type] || 'Activity');
  }
  function activityTime(value){
    return window.FirstMateMarkup?.formatDateTime?.(value) || cleanText(value);
  }
  function feedListTime(value){
    const date = parseDate(value);
    if (!date) return cleanText(value);
    const time = date.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });
    return dateKey(date) === dateKey(new Date())
      ? `Today, ${time}`
      : `${date.toLocaleDateString([], { month:'short', day:'numeric', year:'numeric' })} · ${time}`;
  }
  function feedDayTime(value){
    const date = parseDate(value);
    return date ? date.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' }).toLowerCase() : cleanText(value);
  }
  function activityTarget(event = {}){
    return event.target && typeof event.target === 'object' ? event.target : {};
  }
  function activityProjectId(event = {}){
    const target = activityTarget(event);
    const payload = activityPayload(event);
    const context = activityContext(event);
    return cleanText(target.project_id || target.projectId || event.project_id || event.projectId || payload.project_id || payload.projectId || context.project_id || context.projectId);
  }
  function activityMediaId(event = {}){
    const target = activityTarget(event);
    const payload = activityPayload(event);
    return cleanText(target.media_id || target.mediaId || target.photo_id || target.photoId || event.media_id || event.photo_id || payload.media_id || payload.mediaId || payload.photo_id || payload.photoId);
  }
  function activityProjectLabel(event = {}){
    const target = activityTarget(event);
    const payload = activityPayload(event);
    const supplied = cleanText(target.project_title || target.project_name || target.project_address || event.project_title || event.project_address || payload.project_title || payload.project_name || payload.project_address);
    if (supplied) return supplied;
    const projectId = activityProjectId(event);
    const project = state.projects.find((entry) => sameProjectId(entry, projectId));
    return project ? projectTitle(project) : '';
  }
  function activityLinkHtml(event = {}, index = 0){
    const projectId = activityProjectId(event);
    const mediaId = activityMediaId(event);
    const links = [];
    if (mediaId) {
      links.push(`<button type="button" class="pf-activity-link" data-activity-photo-open="${String(index)}"><i class="fas fa-image"></i>${(globalThis.PlatformLanguage?.htmlText("photos","m_e44133b3423b5f"," Open media") ?? " Open media")}</button>`);
    }
    if (projectId || activityProjectLabel(event)) {
      links.push(`<button type="button" class="pf-activity-link" data-activity-project-open="${String(index)}"><i class="fas fa-folder-open"></i>${(globalThis.PlatformLanguage?.htmlText("photos","m_53787840db7d1c"," Open project") ?? " Open project")}</button>`);
    }
    return links.length ? `<div class="pf-activity-links">${links.join('')}</div>` : '';
  }
  function renderActivityList(events = []){
    if (!events.length) {
      return `<div class="pf-user-empty"><i class="fas fa-clock-rotate-left"></i><strong>${(globalThis.PlatformLanguage?.htmlText("photos","m_a545b858debe95","No activity yet") ?? "No activity yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("photos","m_987dfddd540a5b","Tracked uploads, comments, and report orders will appear here.") ?? "Tracked uploads, comments, and report orders will appear here.")}</span></div>`;
    }
    const days = new Map();
    events.forEach((event, index) => {
      const key = dateKey(event.occurred_at || event.created_at);
      if (!days.has(key)) days.set(key, []);
      days.get(key).push({ event, index });
    });
    return [...days.entries()].map(([key, list]) => `
      <section class="pf-activity-day">
        <h3>${escapeHtml(dateLabel(key))}</h3>
        ${list.map(({ event, index }) => {
          const project = activityProjectLabel(event);
          return `
            <article class="pf-activity-item">
              <span class="pf-activity-icon"><i class="fas ${activityIcon(event.type)}"></i></span>
              <div>
                <strong>${escapeHtml(event.summary || activityLabel(event.type))}</strong>
                <span>${escapeHtml([project, activityTime(event.occurred_at || event.created_at)].filter(Boolean).join(' - '))}</span>
                ${activityLinkHtml(event, index)}
              </div>
            </article>
          `;
        }).join('')}
      </section>
    `).join('');
  }
  function findActivityProject(event = {}){
    const projectId = activityProjectId(event);
    const label = activityProjectLabel(event).toLowerCase();
    return (state.projects || []).find((project) => (
      (projectId && cleanText(project.id) === projectId)
      || (label && [projectTitle(project), projectAddress(project)].map((value) => value.toLowerCase()).includes(label))
    )) || null;
  }
  function findActivityItem(event = {}){
    const mediaId = activityMediaId(event);
    const projectId = activityProjectId(event);
    if (!mediaId) return null;
    return (state.items || []).find((item) => {
      const ids = [photoIdentity(item.photo), mediaRouteId(item.photo), item.photo?.media_id, item.photo?.id, item.photo?.photo_id].map(cleanText);
      const projectMatches = !projectId || cleanText(item.projectId || item.project?.id) === projectId;
      return projectMatches && ids.includes(mediaId);
    }) || null;
  }
  async function ensureActivityDataLoaded(){
    if (!state.loaded && !state.loading) await load().catch(() => null);
  }
  async function openActivityProject(event = {}){
    await ensureActivityDataLoaded();
    const projectId = activityProjectId(event);
    const project = findActivityProject(event)
      || (projectId ? await window.Portal?.routeState?.resolveProject?.(projectId).catch(() => null) : null);
    if (project) {
      openProject(project);
      return;
    }
    showToast?.((globalThis.PlatformLanguage?.text("photos","m_f4965c0ef7b141","Project not found") ?? "Project not found"), (globalThis.PlatformLanguage?.text("photos","m_3b64514c752a06","Could not find the project for that activity yet.") ?? "Could not find the project for that activity yet."), false);
  }
  async function openActivityPhoto(event = {}, options = {}){
    await ensureActivityDataLoaded();
    const item = findActivityItem(event);
    if (!item) {
      await openActivityProject(event);
      return;
    }
    const items = state.items.filter((entry) => !isPhotoTrashed(entry.photo));
    const index = items.findIndex((entry) => entry.id === item.id);
    if (index >= 0) {
      updatePhotoRoute(item, 'feed', { history:'push', source:'photo-open' });
      window.FirstMateMarkup?.openPhotoViewer?.({
        photos: items.map((entry) => ({ ...entry.photo, __project: entry.project })),
        index,
        project: item.project || {},
        onOpenProject: openProject,
        boundsTarget: options.boundsTarget || null,
        onChange: ({ photo, project }) => updatePhotoRoute({ photo, project: project || photo?.__project || item.project }, 'feed'),
        onClose: () => closePhotoRoute('feed')
      });
    } else {
      await openActivityProject(event);
    }
  }
  function bindActivityLinks(root, events = []){
    root?.querySelectorAll?.('[data-activity-project-open]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        const index = Number(btn.dataset.activityProjectOpen || -1);
        openActivityProject(events[index] || {}).catch(() => null);
      });
    });
    root?.querySelectorAll?.('[data-activity-photo-open]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        const index = Number(btn.dataset.activityPhotoOpen || -1);
        openActivityPhoto(events[index] || {}, {
          boundsTarget: root.closest?.('.pf-user-shell') || root.closest?.('.pf-user-modal') || null
        }).catch(() => null);
      });
    });
  }
  async function trackActivity(event = {}, metadata = {}){
    const oid = orgId();
    if (!oid || !window.PlatformAPI?.userActivity?.track) return null;
    return window.PlatformAPI.userActivity.track(oid, {
      actor_user_id: cleanText(event.actor_user_id || APP.userId || window.__APP?.userId || ''),
      actor_name: cleanText(event.actor_name || APP.userName || window.__APP?.userName || ''),
      actor_email: cleanText(event.actor_email || APP.userEmail || window.__APP?.userEmail || ''),
      occurred_at: new Date().toISOString(),
      ...event
    }, metadata).catch((error) => {
      console.warn('Could not track user activity', error);
      return null;
    });
  }
  // Media a writer made, with no person behind it (the saved satellite image, projects/satellite-media.ts).
  function isSystemMedia(photo = {}){
    const up = uploader(photo);
    const meta = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    return !up.name && !up.email && !up.id && !!cleanText(photo.source || meta.source);
  }
  function uploaderLabel(photo = {}){
    const up = uploader(photo);
    if (up.name || up.email) return up.name || up.email;
    return isSystemMedia(photo)
      ? (globalThis.PlatformLanguage?.text("photos","pf_uploader_system","System") ?? "System")
      : (globalThis.PlatformLanguage?.text("photos","pf_uploader_unknown","Unknown") ?? "Unknown");
  }
  function userKey(user = {}){
    return cleanText(user.id || user.email || user.name).toLowerCase();
  }
  function uploaderUsers(items = []){
    const users = new Map();
    items.forEach((item) => {
      const up = uploader(item.photo);
      const key = userKey(up);
      if (!key) return;
      users.set(key, {
        id: cleanText(up.id),
        name: cleanText(up.name || up.email || 'Unknown user'),
        email: cleanText(up.email),
        avatar: cleanText(up.avatar),
        key
      });
    });
    return [...users.values()];
  }
  function userListLabel(items = []){
    const names = uploaderUsers(items).map((user) => user.name || user.email).filter(Boolean);
    if (!names.length) return 'Unknown uploader';
    if (names.length <= 2) return names.join(', ');
    return `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
  }
  function userListHtml(items = []){
    const users = uploaderUsers(items);
    if (!users.length && items.length && items.every((item) => isSystemMedia(item.photo))) return `<span>${(globalThis.PlatformLanguage?.htmlText("photos","pf_uploader_system","System") ?? "System")}</span>`;
    if (!users.length) return `<span>${(globalThis.PlatformLanguage?.htmlText("photos","m_d891abd029c243","Unknown uploader") ?? "Unknown uploader")}</span>`;
    if (!userModalsEnabled()) return escapeHtml(userListLabel(items));
    return users.map((user) => `<button type="button" class="pf-user-link" data-photo-user-open="${escapeHtml(user.key)}">${escapeHtml(user.name || user.email || 'User')}</button>`).join('<span class="pf-user-sep">,</span> ');
  }
  function itemTags(item = {}){
    const meta = item.photo?.metadata && typeof item.photo.metadata === 'object' ? item.photo.metadata : {};
    return [...new Set([...(Array.isArray(item.photo?.tags) ? item.photo.tags : []), ...(Array.isArray(meta.tags) ? meta.tags : [])].map(cleanText).filter(Boolean))];
  }
  // GP-267: what a vision model saw in each photo (platform/media_descriptions.ts), by media id. The Feed's catalog
  // carries it on each media record; the project gallery reads its project's records once (loadAiDescriptions).
  const aiDescriptions = new Map();
  const aiDescriptionLoads = new Map();
  function rememberAiDescription(media = {}){
    const meta = media?.metadata && typeof media.metadata === 'object' ? media.metadata : {};
    const id = cleanText(media?.media_id || media?.id);
    const text = [meta.ai_description, ...(Array.isArray(meta.ai_keywords) ? meta.ai_keywords : [])].map(cleanText).filter(Boolean).join(' ');
    if (!id || !text || aiDescriptions.get(id) === text) return false;
    aiDescriptions.set(id, text);
    return true;
  }
  function photoAiText(photo = {}){
    rememberAiDescription(photo);
    return aiDescriptions.get(photoIdentity(photo)) || '';
  }
  // Reads a project's media records for their descriptions, at most every 30 s per project (listing them also
  // asks the server to describe photos that have none yet). Resolves true when a description was added.
  function loadAiDescriptions(projectId = ''){
    const id = cleanText(projectId);
    if (!id || !orgId() || typeof window.PlatformAPI?.request !== 'function') return Promise.resolve(false);
    const last = aiDescriptionLoads.get(id);
    if (last && Date.now() - last.at < 30000) return last.promise;
    const promise = window.PlatformAPI.request(`/organizations/${encodeURIComponent(orgId())}/media?project_id=${encodeURIComponent(id)}`)
      .then((result) => (Array.isArray(result?.media) ? result.media : []).map(rememberAiDescription).some(Boolean))
      .catch(() => false);
    aiDescriptionLoads.set(id, { at: Date.now(), promise });
    return promise;
  }
  function searchableText(item = {}){
    const up = uploader(item.photo);
    return [
      photoAiText(item.photo),
      item.projectTitle,
      item.projectAddress,
      item.photo?.label,
      item.photo?.alt,
      up.name,
      up.email,
      photoUploadedAt(item.photo),
      dateLabel(dateKey(photoUploadedAt(item.photo))),
      ...itemTags(item).map((tag) => `#${tag}`)
    ].join(' ').toLowerCase();
  }
  function fallbackProjectPhotos(data = {}){
    const source = data && typeof data === 'object' ? data : {};
    const candidates = [
      source.photos,
      source.media,
      source.project_media,
      source.projectMedia,
      source.media_items,
      source.mediaItems,
      source.gallery
    ];
    for (const candidate of candidates) {
      if (Array.isArray(candidate) && candidate.length) return candidate;
    }
    const mediaFields = window.PlatformAPI?.mediaFields;
    if (mediaFields?.list) {
      for (const field of ['photos', 'media', 'project_media', 'media_items', 'gallery']) {
        const list = mediaFields.list(source, field);
        if (list.length) return list;
      }
    }
    return [];
  }
  function hydrateProject(doc = {}){
    const source = doc && typeof doc === 'object' ? doc : {};
    const data = source.data && typeof source.data === 'object' ? source.data : source;
    const documentId = source.data && typeof source.data === 'object' ? cleanText(source.id) : '';
    const dataId = cleanText(data.id);
    const platformId = cleanText(data.platform_project_id || data.base_project_id || documentId);
    const title = firstText(data.title, data.project_title, data.project_name, data.projectName, data.name);
    const project = withProjectDisplayAliases({
      ...data,
      id: platformId || dataId || documentId,
      platform_project_id: cleanText(data.platform_project_id || platformId),
      base_project_id: cleanText(data.base_project_id || platformId),
      photos: Array.isArray(data.photos) && data.photos.length ? data.photos : fallbackProjectPhotos(data),
      title: title || cleanText(data.title),
      project_title: cleanText(data.project_title || title)
    });
    const library = photoLibrary();
    return library?.hydrateProjectPhotos
      ? withProjectDisplayAliases(library.hydrateProjectPhotos(project, firstMeasurePhotoOptions()))
      : project;
  }
  function normalizePhotos(project = {}){
    const library = photoLibrary();
    const safeProject = project && typeof project === 'object' ? project : {};
    const rawPhotos=Array.isArray(safeProject.photos)?safeProject.photos:[];
    const documents=rawPhotos.filter(photo=>photo?.resource_type==='document' && photo.id);
    const media=rawPhotos.filter(photo=>photo?.resource_type!=='document');
    const photos = library?.normalizePhotos ? library.normalizePhotos(media, firstMeasurePhotoOptions()) : media;
    return [...photos,...documents]
      .filter((photo) => photo && (photo.media_id || photo.src || photo.thumb || (photo.resource_type==='document' && photo.id)))
      .filter((photo) => !photo.is_top_down_thumbnail && cleanText(photo.designator) !== 'top_down_thumbnail');
  }
  function projectPhotosRaw(project = {}){
    const source = project && typeof project === 'object' ? project : {};
    return Array.isArray(source.photos) ? source.photos : [];
  }
  function mediaOwnerProjectId(item = {}){
    const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    const owner = item.owner && typeof item.owner === 'object'
      ? item.owner
      : (metadata.owner && typeof metadata.owner === 'object' ? metadata.owner : {});
    const ownerType = cleanText(owner.type || item.owner_type || item.ownerType || metadata.owner_type || metadata.ownerType).toLowerCase();
    const collection = cleanText(owner.collection || item.collection || metadata.collection).toLowerCase();
    const slot = cleanText(owner.slot || item.slot || metadata.slot).toLowerCase();
    const looksProjectOwned = ownerType === 'project' || collection === 'projects' || (slot === 'photos' && ownerType !== 'organization');
    return looksProjectOwned ? firstText(owner.id, item.owner_id, item.ownerId, metadata.owner_id, metadata.ownerId) : '';
  }
  function mediaReferenceFromItem(item = {}){
    if (!item || typeof item !== 'object') return null;
    const mediaId = firstText(item.media_id, item.mediaId, item.id);
    if (!mediaId) return null;
    if (window.PlatformAPI?.media?.referenceFromUpload) {
      const reference = window.PlatformAPI.media.referenceFromUpload(item, { field: 'photos', variant: 'original' });
      return { ...reference, uploaded_at:firstText(item.metadata?.uploaded_at,reference.uploaded_at) };
    }
    return {
      kind: 'media_reference',
      media_id: mediaId,
      id: mediaId,
      field: 'photos',
      variant: 'original',
      file_name: firstText(item.file_name, item.fileName),
      content_type: firstText(item.content_type, item.contentType),
      size_bytes: Number(item.size_bytes || item.sizeBytes || 0),
      uploaded_at: firstText(item.metadata?.uploaded_at, item.uploaded_at, item.created_at, item.updated_at),
      updated_at: firstText(item.updated_at, item.created_at),
      metadata: item.metadata && typeof item.metadata === 'object' ? item.metadata : {},
      owner: item.owner && typeof item.owner === 'object' ? item.owner : {}
    };
  }
  function attachOwnedMedia(projects = [], mediaItems = []){
    const byId = new Map();
    const order = [];
    const ensureProject = (id) => {
      const key = cleanText(id);
      if (!key) return null;
      if (!byId.has(key)) {
        byId.set(key, withProjectDisplayAliases({ id: key, platform_project_id: key, base_project_id: key, photos: [] }));
        order.push(key);
      }
      return byId.get(key);
    };
    projects.forEach((project) => {
      const id = cleanText(project?.id || project?.platform_project_id || project?.base_project_id);
      if (!id) return;
      byId.set(id, { ...(project || {}), photos: Array.isArray(project?.photos) ? [...project.photos] : [] });
      order.push(id);
    });
    (Array.isArray(mediaItems) ? mediaItems : []).forEach((item) => {
      const owner = objectValue(item.owner);
      const metadata = objectValue(item.metadata);
      const slot = firstText(owner.slot, item.slot, metadata.field, metadata.slot).toLowerCase();
      const mime = firstText(item.content_type, item.mime_type, metadata.content_type).toLowerCase();
      if (slot === 'documents' || slot === 'receipts' || (mime && !/^(image|video)\//.test(mime))) return;
      const projectId = mediaOwnerProjectId(item);
      const project = ensureProject(projectId);
      const reference = mediaReferenceFromItem(item);
      if (!project || !reference) return;
      const id = firstText(reference.media_id, reference.id);
      const photos = Array.isArray(project.photos) ? project.photos : [];
      const index = photos.findIndex((photo) => firstText(photo?.media_id, photo?.mediaId, photo?.id) === id);
      if (index < 0) project.photos = [...photos, reference];
      else {
        project.photos = photos.map((photo, photoIndex) => photoIndex === index ? {
          ...photo,
          ...reference,
          metadata: { ...(photo.metadata || {}), ...(reference.metadata || {}) },
          tags: reference.tags || reference.metadata?.tags || photo.tags || photo.metadata?.tags || []
        } : photo);
      }
    });
    return order.map((id) => byId.get(id)).filter(Boolean);
  }
  function buildItems(projects = [], options = {}){
    return projects.flatMap((project) => normalizePhotos(project)
      .filter((photo) => options.includeReceipts === true || !isReceiptMedia(photo))
      .map((photo, index) => {
      const uploadedAt = photoUploadedAt(photo);
      return {
        id: `${project.id || 'project'}::${photo.media_id || photo.id || photo.src || index}`,
        project,
        projectId: project.id || '',
        projectTitle: projectTitle(project),
        projectAddress: projectAddress(project),
        projectSubtitle: projectSubtitle(project),
        photo,
        uploadedAt,
        dateKey: dateKey(uploadedAt),
        search: ''
      };
    })).map((item) => ({ ...item, search: searchableText(item) }))
      .sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
  }
  function buildGroups(items = [], options = {}){
    const groups = new Map();
    items.forEach((item) => {
      // options.byDay === false: one group per project, newest first, no day split.
      const key = options.byDay === false ? `all::${item.projectId || item.projectTitle}` : `${item.dateKey}::${item.projectId || item.projectTitle}`;
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          dateKey: item.dateKey,
          projectId: item.projectId,
          project: item.project,
          projectTitle: item.projectTitle,
          projectAddress: item.projectAddress,
          projectSubtitle: item.projectSubtitle,
          items: [],
          latestAt: item.uploadedAt
        });
      }
      const group = groups.get(key);
      group.items.push(item);
      if (String(item.uploadedAt).localeCompare(String(group.latestAt)) > 0) group.latestAt = item.uploadedAt;
    });
    return [...groups.values()].sort((a, b) => String(b.latestAt).localeCompare(String(a.latestAt)));
  }
  function normalizeMediaTags(value){
    const values = Array.isArray(value) ? value : String(value || '').split(',');
    return [...new Set(values.map((tag) => cleanText(tag)
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/\s+/g, '_')
      .replace(/[^a-z0-9_-]/g, '')
      .replace(/^[_-]+|[_-]+$/g, '')
      .slice(0, 64)).filter(Boolean))].slice(0, 50);
  }
  function mediaTagOptions(items = state.items, selected = new Set()){
    const counts = new Map();
    items.forEach((item) => itemTags(item).forEach((tag) => {
      const key = normalizeMediaTags([tag])[0];
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    }));
    selected.forEach((tag) => {
      const key = normalizeMediaTags([tag])[0];
      if (key && !counts.has(key)) counts.set(key, 0);
    });
    return [...counts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .map(([id, count]) => ({ id, label:`#${id}`, icon:'fa-tag', count }));
  }
  async function saveMediaTags(photo = {}, tagsValue = []){
    const mediaId = cleanText(photo.media_id || photo.mediaId || photo.id);
    const tags = normalizeMediaTags(tagsValue);
    if (!mediaId || typeof window.PlatformAPI?.media?.updateTags !== 'function') throw new Error('Media tagging is not available.');
    const result = await window.PlatformAPI.media.updateTags(orgId(), mediaId, tags);
    const apply = (target) => {
      if (!target || photoIdentity(target) !== mediaId) return target;
      target.tags = tags;
      target.metadata = { ...(target.metadata && typeof target.metadata === 'object' ? target.metadata : {}), tags };
      return target;
    };
    state.items.forEach((item) => {
      if (photoIdentity(item.photo) !== mediaId) return;
      apply(item.photo);
      item.search = searchableText(item);
    });
    render();
    return result;
  }
  function projectForId(id = ''){
    return state.projects.find((project) => sameProjectId(project, id)) || {};
  }
  function projectDocumentsFromProjects(projects = []){
    const seen = new Set();
    return projects.flatMap((project) => (Array.isArray(project.documents) ? project.documents : []).map((doc, index) => normalizeFeedDocument(doc, project, index)))
      .filter((doc) => {
        const key = `${doc.project_id}:${doc.id}`;
        if (!doc.id || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }
  async function mapWithConcurrency(items = [], limit = 4, mapper = async () => null){
    const source = [...items];
    const results = new Array(source.length);
    let cursor = 0;
    const workers = Array.from({ length:Math.min(limit, source.length) }, async () => {
      while (cursor < source.length) {
        const index = cursor++;
        results[index] = await mapper(source[index], index);
      }
    });
    await Promise.all(workers);
    return results;
  }
  // The project file list (GET projects/:id/documents) is the Project Docs app and refuses an organization that has it
  // off. Without it the Feed keeps the documents the catalog already sent for each project instead of asking for each
  // project's list and being refused once per project.
  function projectDocsListEnabled(){
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    const current = flags?.current?.();
    if (!current) return true;
    return current.raw?.platform?.project_docs === true || current.effective?.platform?.project_docs === true || flags.value?.('platform', 'project_docs', undefined) === true;
  }
  async function loadFeedDocuments(){
    if (state.documentsLoading || state.documentsLoaded) return;
    if (!window.PlatformAPI?.projectDocuments?.list) {
      state.documentsLoaded = true;
      return;
    }
    state.documentsLoading = true;
    render();
    const oid = orgId();
    const docsList = projectDocsListEnabled();
    const results = await mapWithConcurrency(state.projects, 4, async (project) => {
      const pid = projectRouteId(project);
      if (!pid) return [];
      const catalogDocuments = { documents:Array.isArray(project.documents) ? project.documents : [] };
      const [docsResult, invoiceResult, receiptResult] = await Promise.all([
        docsList ? window.PlatformAPI.projectDocuments.list(oid, pid).catch(() => catalogDocuments) : Promise.resolve(catalogDocuments),
        window.PaymentsAPI?.invoices?.list
          ? window.PaymentsAPI.invoices.list(oid, pid).catch(() => ({ invoices:[] }))
          : Promise.resolve({ invoices:[] }),
        window.PaymentsAPI?.receipts?.list
          ? window.PaymentsAPI.receipts.list(oid, pid).catch(() => ({ receipts:[] }))
          : Promise.resolve({ receipts:[] })
      ]);
      const documents = (Array.isArray(docsResult?.documents) ? docsResult.documents : [])
        .map((doc, index) => normalizeFeedDocument(doc, project, index));
      const knownInvoices = new Set(documents.map((doc) => firstText(doc.invoice_id, objectValue(doc.metadata).invoice_id)).filter(Boolean));
      const invoices = (Array.isArray(invoiceResult?.invoices) ? invoiceResult.invoices : [])
        .filter((invoice) => !knownInvoices.has(firstText(invoice.id)))
        .map((invoice, index) => normalizeInvoiceDocument(invoice, project, index));
      const knownReceipts = new Set(documents.map((doc) => firstText(doc.receipt_id, objectValue(doc.metadata).receipt_id)).filter(Boolean));
      const receipts = (Array.isArray(receiptResult?.receipts) ? receiptResult.receipts : [])
        .filter((receipt) => !knownReceipts.has(firstText(receipt.id, receipt.receipt_id)))
        .map((receipt, index) => normalizeReceiptDocument(receipt, project, index));
      return [...documents, ...invoices, ...receipts];
    });
    const seen = new Set();
    state.documents = results.flat().filter((doc) => {
      const key = `${doc.project_id}:${doc.id}`;
      if (!doc.id || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    await authorizeFeedEntries();
    state.documentsLoading = false;
    state.documentsLoaded = true;
    render();
  }
  function eventTimestamp(event = {}){
    return firstText(event.occurred_at, event.created_at, event.available_at, event.updated_at);
  }
  function eventAssetIds(event = {}){
    const payload = activityPayload(event);
    const target = activityTarget(event);
    return [
      activityMediaId(event),
      payload.document_id,
      payload.receipt_id,
      payload.invoice_id,
      payload.proposal_id,
      target.document_id,
      target.receipt_id
    ].map(cleanText).filter(Boolean);
  }
  function assetEventMatch(asset = {}, event = {}){
    if (asset.projectId && activityProjectId(event) && asset.projectId !== activityProjectId(event)) return false;
    const eventIds = eventAssetIds(event);
    const assetIds = asset.kind === 'media'
      ? [photoIdentity(asset.media), asset.media?.media_id, asset.media?.id]
      : [asset.document?.id, asset.document?.media_id, asset.document?.receipt_id, asset.document?.invoice_id];
    if (eventIds.length && assetIds.map(cleanText).some((id) => id && eventIds.includes(id))) return true;
    const type = cleanText(event.type);
    const compatible = asset.kind === 'media'
      ? type === 'media.uploaded'
      : (asset.document?.category === 'receipt' ? type === 'receipt.uploaded' : type === 'document.ingested');
    if (!compatible) return false;
    const assetTime = Date.parse(asset.timestamp || '');
    const activityAt = Date.parse(eventTimestamp(event) || '');
    return Number.isFinite(assetTime) && Number.isFinite(activityAt) && Math.abs(assetTime - activityAt) <= 5 * 60 * 1000;
  }
  function feedEntryActorId(entry = {}){
    if (entry.kind === 'media') return firstText(uploader(entry.media).id,entry.media?.uploaded_by_user_id,entry.media?.metadata?.uploaded_by_user_id);
    if (entry.kind === 'document') return firstText(entry.document?.uploaded_by_user_id,entry.document?.created_by_user_id,entry.document?.metadata?.uploaded_by_user_id);
    if (entry.kind === 'activity') return firstText(entry.event?.actor_user_id,activityContext(entry.event).actor_user_id);
    if (entry.kind === 'note') return firstText(entry.note?.author?.id,entry.note?.author_id);
    return '';
  }
  function feedEntryDepartments(entry = {}){
    if (entry.kind === 'manual') return cleanText(entry.manual?.metadata?.feed_department_id) ? [cleanText(entry.manual.metadata.feed_department_id)] : [];
    return entry.media?.department_ids || entry.document?.department_ids || entry.event?.department_ids || entry.note?.metadata?.department_ids || state.userDepartments[feedEntryActorId(entry)] || [];
  }
  // GP-233: whose activity the feed shows, from the Filter menu's "Activity from" boxes: company-wide
  // activity and each department the person can see, all on by default. Only the boxes turned off are
  // kept, per organization (and department feed) on this device.
  const FEED_AUDIENCE_SEARCH_AT = 8;
  function feedKnownDepartments(entry = {}){
    return feedEntryDepartments(entry).filter(id=>(state.departments || []).some(department=>department.id===id));
  }
  function feedEntryInScope(entry = {}){
    if (!state.feedHidden.size) return true;
    const departments=feedKnownDepartments(entry);
    if (!departments.length) return !state.feedHidden.has('company');
    return departments.some(id=>!state.feedHidden.has(id));
  }
  function feedAudienceKey(){ return `fm_feed_hidden_v1:${orgId()}:${state.departmentId || ''}`; }
  function readFeedHidden(){
    try {
      const saved=JSON.parse(localStorage.getItem(feedAudienceKey()) || '[]');
      return new Set((Array.isArray(saved) ? saved : []).map(cleanText).filter(id=>id === 'company' || state.departments.some(department=>department.id===id)));
    } catch (error) { return new Set(); }
  }
  function writeFeedHidden(){ try { localStorage.setItem(feedAudienceKey(), JSON.stringify([...state.feedHidden])); } catch (error) {} }
  function feedFiltersNarrowed(){ return state.visibleActivity.size < DEFAULT_ACTIVITY_FILTERS.length || state.feedHidden.size > 0; }
  // GP-519: presets along the top of the Shown menu (Everything, Photos & videos, Sales...): one tap shows only the kinds
  // of activity a preset names. The presets are config library data (feed_view_preset); what each one shows is the
  // person's own (Customize), kept in their preferences (feed_presets) over the library's default, on every device.
  const feedLibraryBase = () => {
    const platform = cleanText(window.__APP?.platformApiBase);
    return platform ? platform.replace(/\/v1\/platform\/?$/i, '/v1/config-library').replace(/\/+$/, '') : '/v1/config-library';
  };
  let feedPresetDefaults = [];
  const feedPresetsReady = (typeof window.fetch === 'function' ? window.fetch(`${feedLibraryBase()}/read/feed_view_preset`, { credentials:'same-origin' }) : Promise.reject(new Error('no fetch')))
    .then((response) => response.ok ? response.json() : { entries:[] })
    .then((result) => {
      feedPresetDefaults = (Array.isArray(result?.entries) ? result.entries : [])
        .map((entry) => ({ ...(entry.data || {}), id:cleanText(entry.id) }))
        .filter((preset) => preset.id && Array.isArray(preset.activity))
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
      if (state.shownMenuOpen && state.root?.isConnected) render();
    })
    .catch(() => {});
  function feedPresetOverrides(){
    const saved = window.Portal?.currentUser?.identity?.preferences?.feed_presets;
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  }
  // A preset's kinds of activity in the menu's order; one the Feed no longer has is left out.
  function feedPresetActivity(ids){
    const wanted = new Set((Array.isArray(ids) ? ids : []).map(cleanText));
    return ACTIVITY_FILTERS.map((item) => item.id).filter((id) => wanted.has(id));
  }
  function feedPresets(){
    const overrides = feedPresetOverrides();
    return feedPresetDefaults.map((preset) => {
      const custom = Array.isArray(overrides[preset.id]) ? feedPresetActivity(overrides[preset.id]) : null;
      const label = preset.label && typeof preset.label === 'object' ? feedText(preset.label.key, preset.label.text) : cleanText(preset.label);
      return { id:preset.id, label, icon:cleanText(preset.icon) || 'fa-filter', activity:custom && custom.length ? custom : feedPresetActivity(preset.activity), defaultActivity:feedPresetActivity(preset.activity), customized:!!(custom && custom.length) };
    }).filter((preset) => preset.activity.length);
  }
  // The preset the Feed is showing: the one whose kinds of activity are exactly the ones turned on.
  function feedActivePresetId(){
    const on = feedPresetActivity([...state.visibleActivity]).join(',');
    return feedPresets().find((preset) => preset.activity.join(',') === on)?.id || '';
  }
  let feedPresetSave = Promise.resolve();
  // Saves what a preset shows (null: back to the library's default) in the person's preferences.
  function saveFeedPreset(id, activity){
    const identity = window.Portal?.currentUser?.identity;
    const next = { ...feedPresetOverrides() };
    if (activity) next[id] = activity; else delete next[id];
    if (identity) identity.preferences = { ...(identity.preferences || {}), feed_presets:next };
    const api = window.PlatformAPI?.preferences;
    if (!api?.patch) return;
    feedPresetSave = feedPresetSave.catch(() => {}).then(() => api.patch({ feed_presets:{ [id]:activity || null } })).catch((error) => {
      console.warn('Could not save the Feed preset', error);
      showToast?.(feedText('feed_preset_save_failed_title','Preset not saved'), feedText('feed_preset_save_failed','Your change shows here but was not saved. Try again.'), false);
    });
  }
  function feedPresetsHtml(){
    const presets = feedPresets();
    if (!presets.length) return '';
    const editing = presets.find((preset) => preset.id === state.presetEditing) || null;
    const active = editing ? editing.id : feedActivePresetId();
    const customize = feedText('feed_preset_customize','Customize');
    return `
      <section class="pf-presets${editing ? ' pf-presets-editing' : ''}" data-feed-presets>
        ${editing ? '' : `<div class="pf-preset-head"><span>${escapeHtml(feedText('feed_presets_label','Presets'))}</span><button type="button" class="pf-preset-customize" data-feed-preset-customize data-fm-tooltip="${escapeHtml(feedText('feed_preset_customize_tip','Choose what each preset shows'))}"><i class="fas fa-pen" aria-hidden="true"></i><span>${escapeHtml(customize)}</span></button></div>`}
        <div class="pf-preset-row" role="group" aria-label="${escapeHtml(feedText('feed_presets_label','Presets'))}">
          ${presets.map((preset) => `<button type="button" class="pf-preset${preset.id === active ? ' active' : ''}" data-feed-preset="${escapeHtml(preset.id)}" aria-pressed="${preset.id === active}"><i class="fas ${escapeHtml(preset.icon)}" aria-hidden="true"></i><span>${escapeHtml(preset.label)}</span></button>`).join('')}
        </div>
        ${editing ? `<div class="pf-preset-edit"><span><i class="fas fa-pen" aria-hidden="true"></i>${escapeHtml(feedText('feed_preset_editing','Choose what {preset} shows', { preset:editing.label }))}</span><span class="pf-preset-edit-actions">${editing.customized ? `<button type="button" data-feed-preset-reset>${escapeHtml(feedText('feed_preset_reset','Reset'))}</button>` : ''}<button type="button" class="pf-preset-done" data-feed-preset-done>${escapeHtml(feedText('feed_filters_done','Done'))}</button></span></div>` : ''}
      </section>`;
  }
  const DEFAULT_POST_ACTIVITY_TYPES = new Set(['media.uploaded','note.created','project.created','project.event_scheduled','crew.checklist.completed','payment.received']);
  function automaticPostType(entry = {}){
    return entry.kind === 'activity' ? cleanText(entry.event?.type) : entry.kind === 'media' ? 'media.uploaded' : entry.kind === 'note' ? 'note.created' : entry.kind === 'document' ? firstText(entry.pairedEvent?.type,'document.ingested') : '';
  }
  function automaticPostEnabled(entry = {}){
    if (state.density !== 'posts') return true;
    const type=automaticPostType(entry),settings=state.postSettings || {};
    const allowed=(scope)=>{
      const selected=scope === 'company' ? settings.company_activity_types : objectValue(settings.department_activity_types)[scope];
      if (!Array.isArray(selected)) return DEFAULT_POST_ACTIVITY_TYPES.has(type);
      if (selected.includes(type)) return true;
      // Legacy signature preferences select canonical document events by classification.
      if (type !== 'document.signed') return false;
      const payload = activityPayload(entry.event || entry.pairedEvent || {});
      const kinds = [payload.document_type,...(Array.isArray(payload.document_tags) ? payload.document_tags : [])].map(cleanText);
      if (payload.document_source === 'proposals') kinds.push('proposal');
      return kinds.some(kind => ['proposal','contract'].includes(kind) && selected.includes(`${kind}.signed`));
    };
    const hidden=state.feedHidden || new Set();
    const departments=feedEntryDepartments(entry).filter(id=>(state.departments || []).some(department=>department.id===id));
    return (!hidden.has('company') && allowed('company')) || departments.some(id=>!hidden.has(id) && allowed(id));
  }
  function feedEntries(options = {}){
    const mediaEntries = state.items
      .filter((item) => !isPhotoTrashed(item.photo))
      .filter(feedMediaItemShown)
      .filter((item) => !state.visibleTags.size || itemTags(item).some((tag) => state.visibleTags.has(normalizeMediaTags([tag])[0])))
      .map((item) => ({
        id:`media:${item.id}`,
        kind:'media',
        media:item.photo,
        mediaItem:item,
        project:item.project,
        projectId:cleanText(item.projectId),
        timestamp:item.uploadedAt,
        dateKey:item.dateKey,
        search:item.search
      }));
    const documentEntries = state.documents
      .filter((doc) => state.visibleDocuments.has(doc.category))
      .filter((doc) => feedKindsShown(feedDocumentKinds(doc)))
      .map((doc) => {
        const project = doc.project || projectForId(doc.project_id);
        const search = [doc.title, doc.type_label, projectTitle(project), projectAddress(project), documentTimestamp(doc)].join(' ').toLowerCase();
        return {
          id:`document:${doc.project_id}:${doc.id}`,
          kind:'document',
          document:doc,
          project,
          projectId:cleanText(doc.project_id),
          timestamp:doc.timestamp || documentTimestamp(doc),
          dateKey:dateKey(doc.timestamp || documentTimestamp(doc)),
          search
        };
      });
    // An unpaired photo's upload is shown by the Unassigned group, not again as an activity with no project.
    const unassignedIds = new Set((state.unassigned || []).map((item) => item.mediaId));
    const activityEntries = state.activity
      .filter((event) => !(unassignedIds.size && unassignedIds.has(activityMediaId(event)) && !activityProjectId(event)))
      .filter((event) => !(cleanText(event.type) === 'note.created' && activityPayload(event).synthetic && !activityPayload(event).message_id))
      .filter((event) => !(cleanText(event.type) === 'document.signed' && activityPayload(event).synthetic && !firstText(activityPayload(event).document_id, activityPayload(event).id)))
      .filter((event) => feedKindsShown(feedActivityKinds(event)))
      .map((event) => ({
        id:`activity:${firstText(event.id, event.idempotency_key, event.type)}:${eventTimestamp(event)}`,
        kind:'activity',
        event,
        project:projectForId(activityProjectId(event)),
        projectId:activityProjectId(event),
        timestamp:eventTimestamp(event),
        dateKey:dateKey(eventTimestamp(event)),
        search:[feedActivitySummary(event), activityProjectLabel(event), cleanText(event.type)].join(' ').toLowerCase()
      }));
    const noteEntries = state.visibleActivity.has('project') ? state.notes.map((note) => {
      const project = projectForId(note.projectId);
      return { id:`note:${note.id}`, kind:'note', note, project, projectId:note.projectId,
        timestamp:note.created_at, dateKey:dateKey(note.created_at),
        search:[note.text,note.author?.name,projectTitle(project),projectAddress(project)].join(' ').toLowerCase() };
    }) : [];
    // People's own posts are Messages; project notes (above) are Projects.
    const manualEntries = state.density === 'posts' && state.visibleActivity.has('messages') ? state.manualPosts.map((manual)=>({
      id:`manual:${manual.id}`,kind:'manual',manual,project:{},projectId:'',
      timestamp:manual.created_at,dateKey:dateKey(manual.created_at),
      search:[manual.text,manual.author?.name,...(manual.mention_users || []).map(person=>person.name)].join(' ').toLowerCase()
    })) : [];
    const unpaired = new Set(activityEntries.map((entry) => entry.id));
    [...mediaEntries, ...documentEntries].forEach((asset) => {
      const match = activityEntries.find((entry) => unpaired.has(entry.id) && assetEventMatch(asset, entry.event));
      if (!match) return;
      asset.pairedEvent = match.event;
      asset.timestamp = asset.kind === 'media' ? asset.timestamp : ([asset.timestamp, match.timestamp].sort().reverse()[0] || asset.timestamp);
      asset.dateKey = dateKey(asset.timestamp);
      asset.search += ` ${match.search}`;
      unpaired.delete(match.id);
    });
    const query = cleanText(state.query).toLowerCase();
    const entries = state.visibleTags.size
      ? [...manualEntries,...mediaEntries]
      : [...manualEntries,...mediaEntries, ...documentEntries, ...activityEntries.filter((entry) => unpaired.has(entry.id)), ...noteEntries];
    return entries
      .filter((entry) => entry.kind === 'manual' || entry.kind === 'note' || options.unverified || state.authorizedSources.has(feedRefKey(entryRef(entry))))
      .filter(feedEntryInScope)
      .filter((entry) => state.density !== 'posts' || entry.kind === 'manual' || automaticPostEnabled(entry))
      .filter((entry) => !query || entry.search.includes(query))
      .sort((left, right) => String(right.timestamp).localeCompare(String(left.timestamp)));
  }
  function groupedFeedEntries(entries = feedEntries()){
    const days = new Map();
    entries.forEach((entry) => {
      if (!days.has(entry.dateKey)) days.set(entry.dateKey, []);
      days.get(entry.dateKey).push(entry);
    });
    return [...days.entries()];
  }
  async function loadFeedNotes(oid, projects = []){
    if (!window.ChannelsAPI?.channels?.list || !window.ChannelsAPI?.messages?.list) return [];
    try {
      const available = new Set(projects.map((project) => cleanText(project.id)));
      const result = await window.ChannelsAPI.channels.list(oid);
      const channels = (result.channels || []).filter((channel) => channel.type === 'project' && available.has(cleanText(channel.project_id)));
      const pages = await Promise.all(channels.map(async (channel) => {
        try {
          const page = await window.ChannelsAPI.messages.list(oid, channel.id, { view:'notes', limit:200 });
          return (page.messages || []).filter((message) => message.metadata?.project_note === true && !message.deleted_at)
            .map((message) => ({ ...message, projectId:cleanText(channel.project_id) }));
        } catch (error) {
          console.warn('Could not load project notes for Feed', error);
          return [];
        }
      }));
      return pages.flat().filter(note=>{const context=state.departmentContext||{},ids=note.metadata?.department_ids||state.userDepartments[note.author?.id || note.author_id]||[];if(!ids.length)return true;if(state.departmentId&&state.departmentId!=='all')return ids.includes(state.departmentId);return !context.enabled||context.organization_wide||ids.some(id=>(context.department_ids||[]).includes(id));});
    } catch (error) {
      console.warn('Could not list project notes for Feed', error);
      return [];
    }
  }
  function feedMediaShown(){
    return state.visibleActivity.has('media');
  }
  // Media is written only when hidden ('m:none'): a list saved before the Media filter existed has no
  // media token and still shows photos and videos.
  function serializeFeedShown(){
    const activity = [...state.visibleActivity].filter((id) => id !== 'media').sort().map((id) => `a:${id}`);
    return [...(activity.length ? activity : ['a:none']), ...(feedMediaShown() ? [] : ['m:none'])].join(',');
  }
  function applyFeedRoute(route = window.Portal?.navigation?.read?.() || {}){
    if (route.feedDensity) state.density = ({loose:'large',comfortable:'small',compact:'mosaic'})[route.feedDensity] || (FEED_VIEW_ORDER.includes(route.feedDensity) ? route.feedDensity : 'mosaic');
    if (route.feedListOrganize) state.listOrganize = route.feedListOrganize === 'project' ? 'project' : 'time';
    if(state.loaded && !state.views.includes(state.density))state.density=state.views[0];
    if (!route.feedShown) return;
    const tokens = cleanText(route.feedShown).split(',').map(cleanText).filter(Boolean);
    state.visibleMedia = new Set(DEFAULT_MEDIA_FILTERS);
    state.visibleActivity = new Set(tokens.filter((token) => token.startsWith('a:')).map((token) => token.slice(2)).filter((id) => id !== 'media' && DEFAULT_ACTIVITY_FILTERS.includes(id)));
    if (!tokens.includes('m:none')) state.visibleActivity.add('media');
    state.visibleDocuments = new Set(DOCUMENT_FILTERS.map(entry=>entry.id));
    state.visibleTags = new Set();
    if (state.loaded && state.visibleDocuments.size && !state.documentsLoaded) void loadFeedDocuments();
  }
  function writeFeedPreferences(){
    if (window.Portal?.navigation?.applying) return;
    window.Portal?.navigation?.replace?.({
      feedDensity:state.densityChoice || state.density,
      feedListOrganize:state.listOrganize,
      feedShown:serializeFeedShown()
    }, { source:'feed-preferences', ownedKeys:['feedDensity','feedListOrganize','feedShown'] });
  }
  function filteredItems(){
    const query = cleanText(state.query).toLowerCase();
    const modeItems = state.items
      .filter((item) => state.trashMode ? isPhotoTrashed(item.photo) : !isPhotoTrashed(item.photo))
      .filter((item) => state.trashMode || feedMediaItemShown(item))
      .filter((item) => state.trashMode || !state.visibleTags.size || itemTags(item).some((tag) => state.visibleTags.has(normalizeMediaTags([tag])[0])));
    // Unpaired photos lead the list (their group is at the top), so selection and the viewer reach them too.
    const unassigned = visibleUnassigned();
    if (!query) return [...unassigned, ...modeItems];
    return [...unassigned, ...modeItems.filter((item) => item.search.includes(query) || itemTags(item).some((tag) => tag.toLowerCase().includes(query.replace(/^#/, ''))) || photoContentMatches(state, query, item))];
  }
  function selectedItems(){
    const selected = state.selected || new Set();
    return filteredItems().filter((item) => selected.has(item.id));
  }
  function allTrashItems(projects = state.projects){
    return buildItems(projects || []).filter((item) => isPhotoTrashed(item.photo));
  }
  function trashStatsFromItems(items = []){
    const count = items.length;
    const bytes = items.reduce((sum, item) => sum + photoSizeBytes(item.photo), 0);
    return { count, bytes };
  }
  function formatBytes(bytes){
    return window.PlatformAPI?.mediaStorage?.formatBytes?.(bytes) || `${Math.round(Number(bytes || 0) / (1024 * 1024))} MB`;
  }
  function setSelectionMode(active){
    state.selectionMode = !!active;
    if (!state.selectionMode) {
      state.selected.clear();
      state.selectionAnchorId = '';
      state.dragSelecting = false;
      state.dragStartId = '';
      state.dragStartX = 0;
      state.dragStartY = 0;
      state.dragMode = 'add';
      state.dragMoved = false;
      state.dragLeftStartTile = false;
      state.dragPreview.clear();
      state.suppressClickId = '';
      state.downloadMenuOpen = false;
    }
  }
  function toggleSelection(itemId, event = {}){
    const items = filteredItems();
    const ids = items.map((item) => item.id);
    if (!itemId || !ids.includes(itemId)) return;
    state.selectionMode = true;
    if (event.shiftKey && state.selectionAnchorId && ids.includes(state.selectionAnchorId)) {
      const a = ids.indexOf(state.selectionAnchorId);
      const b = ids.indexOf(itemId);
      const [start, end] = a < b ? [a, b] : [b, a];
      // A shift range adds to what is already picked; it never drops earlier picks outside the range (GP-240).
      ids.slice(start, end + 1).forEach((id) => state.selected.add(id));
    } else {
      if (state.selected.has(itemId)) state.selected.delete(itemId);
      else state.selected.add(itemId);
      state.selectionAnchorId = itemId;
    }
    if (!state.selected.size) setSelectionMode(false);
  }
  function applySelection(itemId, event = {}){
    const items = filteredItems();
    const ids = items.map((item) => item.id);
    if (!itemId || !ids.includes(itemId)) return;
    state.selectionMode = true;
    if (event.shiftKey && state.selectionAnchorId && ids.includes(state.selectionAnchorId)) {
      const a = ids.indexOf(state.selectionAnchorId);
      const b = ids.indexOf(itemId);
      const [start, end] = a < b ? [a, b] : [b, a];
      // A shift range adds to what is already picked; it never drops earlier picks outside the range (GP-240).
      ids.slice(start, end + 1).forEach((id) => state.selected.add(id));
    } else if (event.ctrlKey || event.metaKey) {
      if (state.selected.has(itemId)) state.selected.delete(itemId);
      else state.selected.add(itemId);
      state.selectionAnchorId = itemId;
    } else if (event.dragSelect) {
      state.selected.add(itemId);
      state.selectionAnchorId ||= itemId;
    } else {
      if (state.selected.has(itemId) && state.selected.size === 1) state.selected.clear();
      else {
        state.selected.clear();
        state.selected.add(itemId);
      }
      state.selectionAnchorId = itemId;
    }
    if (!state.selected.size) setSelectionMode(false);
  }
  function setTilePreview(id, active){
    const tile = state.root?.querySelector?.(`[data-photo-feed-id="${CSS.escape(id)}"]`);
    tile?.classList.toggle('selected', !!active);
    tile?.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  // GP-127: a tile shows the smallest rendition that fills it at the screen's pixel density, so a photo filling a
  // whole column is never a stretched 320 px thumbnail. Measured once the tile is laid out (a ResizeObserver reports
  // before a lazy image starts loading), again when it grows, and again when the photo has loaded and its shape is
  // known: the tile crops the photo to cover it, which needs more than the tile's longest side (until then the photo
  // is taken as 4:3, turned like the tile). Density counts up to 2x: a 3x phone shows no difference. Which rendition
  // is photoSourceFor's choice. A loaded image is only ever traded for a larger one. The choice is kept per photo
  // (thumbChoices) and written into the next render, which would otherwise fetch it again while it is still loading.
  const thumbPhotos = new Map();
  const thumbChoices = new Map();
  const observedThumbs = new Set();
  let thumbSizer = null;
  function fitThumbSource(img, box = img.getBoundingClientRect()){
    const photo = thumbPhotos.get(img.dataset.thumbMediaId || '');
    if (!photo || !box.width || !box.height || img.dataset.fallbackStarted === 'true') return;
    const cover = (ratio) => { const width = Math.max(box.width, box.height * ratio); return Math.max(width, width / ratio); };
    const loaded = img.complete && img.naturalWidth && img.naturalHeight;
    const longest = cover(loaded ? img.naturalWidth / img.naturalHeight : (box.width >= box.height ? 4 / 3 : 3 / 4));
    const next = photoSourceFor({ photo }, Math.ceil(longest * Math.min(Math.max(window.devicePixelRatio || 1, 1), 2)));
    if (!next.src || next.src === img.getAttribute('src')) return;
    if (img.complete && next.px <= (Number(img.dataset.thumbPx) || Infinity)) return;
    img.dataset.thumbPx = String(next.px);
    img.src = next.src;
    thumbChoices.set(img.dataset.thumbMediaId, { ...next, base:photoThumb({ photo }) });
  }
  function observeThumbSize(img){
    if (!img.dataset.thumbMediaId) return;
    if (typeof ResizeObserver !== 'function') { fitThumbSource(img); return; }
    thumbSizer ||= new ResizeObserver((entries) => entries.forEach((entry) => fitThumbSource(entry.target, entry.contentRect)));
    observedThumbs.forEach((seen) => { if (!seen.isConnected) { thumbSizer.unobserve(seen); observedThumbs.delete(seen); } });
    observedThumbs.add(img);
    thumbSizer.observe(img);
  }
  function bindThumbLoading(root = document){
    root.querySelectorAll?.('.pf-thumb img').forEach((img) => {
      const tile = img.closest('.pf-thumb');
      if (!tile) return;
      const baseSrc = img.dataset.baseSrc || img.currentSrc || img.src || '';
      img.dataset.baseSrc = baseSrc;
      const cached = state.thumbnailStatus.get(baseSrc);
      if (cached?.src && cached.src !== baseSrc) { img.dataset.fallbackStarted='true'; img.src=cached.src; }
      observeThumbSize(img);
      if (cached === 'loaded' || cached?.src) tile.classList.add('loaded');
      if (cached === 'error') { tile.classList.add('error'); return; }
      const retry = () => {
        if (img.complete && img.naturalWidth > 0) return;
        const originalSrc = img.dataset.originalSrc || '';
        if(img.dataset.fallbackStarted==='true' && !img.complete)return;
        // GP-262: a video without its thumbnail yet: a placeholder and loader while its first frame is captured.
        if (img.dataset.mediaKind === 'video') {
          if (img.dataset.videoPosterMediaId) videoThumbMissing.add(cleanText(img.dataset.videoPosterMediaId));
          const slot = videoTilePlaceholder(img);
          if (originalSrc) fillVideoTile(slot, originalSrc, cleanText(img.dataset.videoPosterMediaId));
          else tile.classList.add('loaded', 'video-placeholder');
          return;
        }
        if (originalSrc && originalSrc !== baseSrc && img.src !== originalSrc) {
          img.dataset.fallbackStarted='true';
          tile.classList.remove('error');
          img.src = originalSrc;
          return;
        }
        tile.classList.add('error');
        state.thumbnailStatus.set(baseSrc, 'error');
      };
      const markLoaded = () => {
        tile.classList.add('loaded');
        tile.classList.remove('error');
        state.thumbnailStatus.set(baseSrc, {src:img.currentSrc || img.src});
        if (img.dataset.thumbMediaId && img.isConnected) fitThumbSource(img);
      };
      const markError = () => {
        window.setTimeout(retry, 450);
      };
      if (img.complete && img.naturalWidth > 0) markLoaded();
      else if (img.complete) window.setTimeout(retry, 450);
      // A slow image is still loading. Replacing its URL here aborts that
      // request and can make a busy tile flash indefinitely.
      img.addEventListener('load', markLoaded, { once: true });
      img.addEventListener('error', markError);
    });
    decorateTiles(root);
    root.querySelectorAll?.('.pf-thumb .pf-video-placeholder[data-video-poster-src]').forEach((slot) => {
      if (slot.dataset.videoPosterStarted) return;
      slot.dataset.videoPosterStarted = 'true';
      fillVideoTile(slot, slot.dataset.videoPosterSrc, cleanText(slot.dataset.videoPosterMediaId));
    });
    root.querySelectorAll?.('.pf-thumb video').forEach((video) => {
      const tile = video.closest('.pf-thumb');
      if (!tile) return;
      const markLoaded = () => {
        tile.classList.add('loaded');
        tile.classList.remove('error');
      };
      if (video.readyState >= 2) markLoaded();
      else video.addEventListener('loadeddata', markLoaded, { once: true });
      video.addEventListener('error', () => tile.classList.add('error'), { once: true });
    });
  }
  // GP-262: tiles that appear (an upload, a restore, a filter showing more) grow in; the first render of a gallery
  // does not animate. A tile whose upload just finished here shows a tick.
  const seenTiles = new Set();
  function decorateTiles(root){
    const tiles = [...(root.querySelectorAll?.('.pf-thumb[data-photo-feed-id]') || [])];
    if (!tiles.length) return;
    const fresh = tiles.filter((tile) => !seenTiles.has(tile.dataset.photoFeedId));
    const animate = fresh.length < tiles.length && !prefersReducedMotion();
    tiles.forEach((tile) => seenTiles.add(tile.dataset.photoFeedId));
    const now = Date.now();
    tiles.forEach((tile) => {
      const mediaId = cleanText(tile.dataset.photoFeedId.split('::').pop());
      const done = justUploaded.get(mediaId);
      if (done && now - done < 1600) { tile.classList.add('pf-just-done'); return; }
      if (done) justUploaded.delete(mediaId);
    });
    if (animate) fresh.forEach((tile, index) => {
      if (tile.classList.contains('pf-just-done')) return;
      tile.style.animationDelay = `${Math.min(index, 8) * 24}ms`;
      tile.classList.add('pf-enter');
      tile.addEventListener('animationend', () => { tile.classList.remove('pf-enter'); tile.style.animationDelay = ''; }, { once:true });
    });
  }
  function prefersReducedMotion(){ try { return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true; } catch (_) { return false; } }
  // iOS paints :active (the pressed look) only when the page listens for touches.
  document.addEventListener('touchstart', () => {}, { passive:true });
  function dragRangeIds(endId){
    const ids = filteredItems().map((item) => item.id);
    const a = ids.indexOf(state.dragStartId);
    const b = ids.indexOf(endId);
    if (a < 0 || b < 0) return [];
    const [start, end] = a < b ? [a, b] : [b, a];
    return ids.slice(start, end + 1);
  }
  function previewDragRange(endId){
    const nextPreview = new Set(dragRangeIds(endId));
    state.dragPreview.forEach((id) => {
      if (!nextPreview.has(id)) setTilePreview(id, state.selected.has(id));
    });
    nextPreview.forEach((id) => setTilePreview(id, state.dragMode !== 'remove'));
    state.dragPreview = nextPreview;
  }
  function commitDragSelection(){
    if (!state.dragPreview.size) return false;
    if (state.dragMode === 'remove') state.dragPreview.forEach((id) => state.selected.delete(id));
    else state.dragPreview.forEach((id) => state.selected.add(id));
    state.selectionAnchorId = [...state.dragPreview].at(-1) || state.selectionAnchorId;
    state.dragPreview.clear();
    if (!state.selected.size) setSelectionMode(false);
    else state.selectionMode = true;
    return true;
  }
  function startDragSelectionCandidate(itemId, event = {}){
    if (!itemId || event.button > 0) return;
    state.dragSelecting = true;
    state.dragStartId = itemId;
    state.dragStartX = event.clientX || 0;
    state.dragStartY = event.clientY || 0;
    state.dragMode = state.selected.has(state.dragStartId) ? 'remove' : 'add';
    state.dragMoved = false;
    state.dragLeftStartTile = false;
    state.dragPreview.clear();
  }
  function feedTileAtPoint(event){
    return document.elementFromPoint(event.clientX, event.clientY)?.closest?.('[data-photo-feed-id]') || null;
  }
  function isSelectionControlAtPoint(event){
    return !!document.elementFromPoint(event.clientX, event.clientY)?.closest?.('[data-photo-select]');
  }
  function handleTileClickLike(itemId, event = {}){
    if (!itemId) return;
    if (state.selectionMode || state.trashMode) {
      toggleSelection(itemId, event);
      render();
      return;
    }
    const items = filteredItems();
    const index = Math.max(0, items.findIndex((item) => item.id === itemId));
    openFeedViewerAt(index);
  }
  async function resolveProjectForOpen(project = {}, groupKey = ''){
    const id = projectRouteId(project) || projectIdFromGroupKey(groupKey);
    let resolved = project && typeof project === 'object' ? project : {};
    if (id && !sameProjectId(resolved, id)) {
      resolved = mergeProjectDetails({ id, platform_project_id: id, base_project_id: id }, resolved);
    }
    const local = id ? (state.projects || []).find((entry) => sameProjectId(entry, id)) : null;
    if (local) resolved = mergeProjectDetails(local, resolved);
    if (id && window.Portal?.routeState?.resolveProject) {
      const routed = await window.Portal.routeState.resolveProject(id).catch(() => null);
      if (routed) resolved = mergeProjectDetails(routed, resolved);
    }
    if (id && window.PlatformAPI?.projects?.get) {
      const oid = orgId();
      const remote = oid ? await window.PlatformAPI.projects.get(oid, id).catch(() => null) : null;
      const hydrated = remote?.document ? hydrateProject(remote.document) : null;
      if (hydrated) resolved = mergeProjectDetails(hydrated, resolved);
    }
    return withProjectDisplayAliases(resolved);
  }
  async function openProject(project = {}, options = {}){
    const resolved = await resolveProjectForOpen(project, options.groupKey || '');
    if (!resolved || !Object.keys(resolved).length) return;
    const id = projectRouteId(resolved);
    if (!id && !firstText(resolved.address, resolved.customer_name, resolved.primary_contact_name)) return;
    await window.Portal?.modules?.request?.openProject?.(resolved, {
      tab: options.tab || 'photos',
      ...(options.photo ? { photo:options.photo } : {}),
      routePatch: options.fromFeedViewer ? { photo:null, photoScope:null } : null
    });
  }
  function filteredGroups(){
    return buildGroups(filteredItems());
  }
  function injectStyles(){
    injectCSS('photos_feed', `
      .pf-wrap{height:100%;display:flex;flex-direction:column;background:transparent;color:#101828;max-width:1500px;margin:0 auto;width:100%;min-height:0}
      .pf-toolbar{position:sticky;top:0;z-index:4;background:transparent;border:0;padding:0 0 14px;display:flex;align-items:center;justify-content:space-between;gap:14px}
      .pf-title{display:flex;align-items:center;gap:11px;min-width:0}.pf-title i{width:36px;height:36px;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);display:flex;align-items:center;justify-content:center}.pf-title strong{font-size:18px;line-height:1.15}.pf-title span{display:block;color:#667085;font-size:12px;margin-top:2px}
      .pf-tools{display:flex;align-items:center;gap:10px;min-width:0}.pf-search{position:relative;width:min(360px,34vw)}.pf-search i{position:absolute;left:12px;top:50%;transform:translateY(-50%);color:#98a2b3}.pf-search input{width:100%;height:38px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;padding:0 12px 0 36px;font:inherit;font-size:13px;outline:none}.pf-search input:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.12)}
      /* The gallery's toolbar and dock as slots: their parts shrink as they did in the app's own row (the slot library's
         zero-specificity flex:none is for its own items; any class rule here still wins). */
      :where(app-slot.pf-tools)>:is(label,div,button,span,a),:where(app-slot.pf-seldock)>:is(div,span,button){flex:0 1 auto}
      .pf-density{display:flex;border:1px solid #d0d5dd;border-radius:10px;overflow:hidden;background:#fff}.pf-density button{width:38px;height:36px;border:0;background:#fff;color:#667085;cursor:pointer}.pf-density button.active{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary,#d93025)}
      .pf-refresh,.pf-toolbar-action{height:38px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;padding:0 12px;font-size:12px;font-weight:900;cursor:pointer}.pf-toolbar-action{display:flex;align-items:center;gap:8px}.pf-refresh.active,.pf-toolbar-action.active{border-color:rgba(var(--primary-rgb,217,48,37),.28);background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
      .pf-shown-wrap{position:relative}.pf-shown-menu{position:absolute;right:0;top:46px;z-index:30;width:min(520px,calc(100vw - 32px));max-height:min(720px,calc(100vh - 130px));overflow:auto;border:1px solid #e4e7ec;border-radius:16px;background:#fff;box-shadow:0 24px 70px rgba(15,23,42,.22);padding:8px}.pf-shown-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 10px 12px}.pf-shown-head strong{display:block;font-size:15px;color:#101828}.pf-shown-head span{display:block;margin-top:2px;color:#667085;font-size:12px}.pf-shown-head button{width:32px;height:32px;border:0;border-radius:9px;background:#f2f4f7;color:#475467;cursor:pointer}.pf-shown-section{padding:12px 10px;border-top:1px solid #f2f4f7}.pf-shown-section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:9px}.pf-shown-section-head>span{display:flex;align-items:center;gap:7px;color:#344054}.pf-shown-section-head>span>i{width:20px;color:#667085;text-align:center}.pf-shown-section-head strong{font-size:12px}.pf-shown-section-head em{font-size:10px;color:#98a2b3;font-style:normal;font-weight:900}.pf-shown-section-head button{border:0;background:transparent;color:var(--primary-readable,var(--primary,#d93025));font-size:11px;font-weight:1000;cursor:pointer;padding:4px}.pf-shown-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}.pf-shown-options>button{min-width:0;height:38px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;color:#475467;padding:0 9px;display:grid;grid-template-columns:18px 18px minmax(0,1fr);align-items:center;gap:7px;text-align:left;font:inherit;font-size:11px;font-weight:900;cursor:pointer}.pf-shown-options>button:hover{background:#f8fafc}.pf-shown-options>button.active{border-color:rgba(var(--primary-rgb,217,48,37),.28);background:rgba(var(--primary-rgb,217,48,37),.06);color:#101828}.pf-shown-check{width:16px;height:16px;border:1px solid #d0d5dd;border-radius:5px;background:#fff;display:flex;align-items:center;justify-content:center}.pf-shown-check i{font-size:8px;opacity:0;color:#fff}.pf-shown-options>button.active .pf-shown-check{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}.pf-shown-options>button.active .pf-shown-check i{opacity:1}
      .pf-upload{height:38px;border:1px dashed #d0d5dd;border-radius:10px;background:#fff;color:#344054;padding:0 12px;font-size:12px;font-weight:900;cursor:pointer;display:flex;align-items:center;gap:8px}.pf-upload:hover{border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.04)}
      .pf-selectionbar{position:sticky;top:52px;z-index:3;margin:0 0 12px;border:1px solid #e4e7ec;border-radius:14px;background:rgba(255,255,255,.96);backdrop-filter:blur(14px);padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:12px}
      .pf-selectionbar strong{font-size:13px}.pf-selection-actions{display:flex;align-items:center;gap:8px}.pf-action{height:34px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;padding:0 11px;font-size:12px;font-weight:900;cursor:pointer}.pf-action.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}.pf-action.danger{border-color:#fecdca;color:#b42318;background:#fff5f5}.pf-action.danger:hover{background:#fee4e2}.pf-download-wrap{position:relative}.pf-download-menu{position:absolute;right:0;top:40px;z-index:6;width:190px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;box-shadow:0 18px 44px rgba(15,23,42,.16);padding:6px;display:none}.pf-download-menu.visible{display:block}.pf-download-menu button{width:100%;border:0;background:transparent;border-radius:9px;padding:10px;text-align:left;font-size:12px;font-weight:900;color:#344054;cursor:pointer}.pf-download-menu button:hover{background:#f2f4f7}
      .pf-gallery-host{position:relative}.pf-seldock{position:absolute;left:50%;bottom:16px;z-index:25;display:flex;align-items:center;gap:6px;max-width:calc(100% - 24px);box-sizing:border-box;padding:6px;border:1px solid #e4e7ec;border-radius:14px;background:rgba(255,255,255,.97);backdrop-filter:blur(14px);box-shadow:0 12px 32px rgba(16,24,40,.16),0 2px 6px rgba(16,24,40,.06);color:#101828;opacity:0;transform:translate(-50%,14px) scale(.98);pointer-events:none;transition:opacity .16s ease,transform .2s cubic-bezier(.2,.8,.2,1)}.pf-seldock.open{opacity:1;transform:translate(-50%,0) scale(1);pointer-events:auto}.pf-seldock-count{display:flex;align-items:center;gap:2px;white-space:nowrap}.pf-seldock-count strong{font-size:13px;font-weight:800;padding:0 6px 0 2px;font-variant-numeric:tabular-nums}.pf-seldock-link{height:30px;border:0;border-radius:8px;background:transparent;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:12px;font-weight:800;padding:0 8px;cursor:pointer;white-space:nowrap}.pf-seldock-link:hover{background:#f2f4f7}.pf-seldock-sep{width:1px;height:22px;background:#e4e7ec;flex:none;margin:0 2px}.pf-seldock-group{display:flex;align-items:center;gap:2px}.pf-seldock-icon{width:34px;height:34px;border:0;border-radius:9px;background:transparent;color:#475467;display:inline-flex;align-items:center;justify-content:center;font-size:14px;cursor:pointer;flex:none}.pf-seldock-icon:hover{background:#f2f4f7;color:#101828}.pf-seldock-icon.danger:hover{background:#fef3f2;color:#b42318}.pf-seldock-primary{height:34px;border:0;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-size:12px;font-weight:800;padding:0 12px;display:inline-flex;align-items:center;gap:7px;cursor:pointer;white-space:nowrap}.pf-seldock-primary:hover{filter:brightness(.94)}.pf-seldock-primary.danger{background:#fef3f2;color:#b42318;box-shadow:inset 0 0 0 1px #fecdca}.pf-seldock-primary.danger:hover{filter:none;background:#fee4e2}.pf-seldock-caret{font-size:9px;opacity:.85}.pf-seldock .pf-download-menu{top:auto;bottom:44px;right:0}.pf-seldock-more .pf-download-menu{width:auto;min-width:190px}.pf-seldock-more .pf-download-menu button{display:flex;align-items:center;gap:10px;white-space:nowrap}.pf-seldock-more .pf-download-menu button i{width:16px;text-align:center;color:#667085}.pf-seldock-more .pf-download-menu button.danger{color:#b42318}.pf-seldock button:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}.pf-gallery-host.pf-has-seldock .pf-scroll{padding-bottom:84px}.pf-seldock-link i{display:none}.pf-seldock.compact{bottom:10px;gap:3px}.pf-seldock.compact .pf-seldock-primary span,.pf-seldock.compact .pf-seldock-link span{display:none}.pf-seldock.compact .pf-seldock-link i{display:inline}.pf-seldock.compact .pf-seldock-link{width:34px;height:34px;padding:0}.pf-seldock.compact .pf-seldock-primary{padding:0 10px}@media(prefers-reduced-motion:reduce){.pf-seldock{transition:none}}
      .pf-scroll{overflow:auto;flex:1;padding:0 2px 16px;min-height:0}.pf-day{margin-bottom:26px}.pf-wrap .pf-day-title{font-size:13px;font-weight:700;line-height:1.4;color:#344054;text-transform:none;letter-spacing:0;margin:0 0 16px}.pf-day-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px}.pf-wrap .pf-day-heading .pf-day-title{margin:0}.pf-day-summary{font-size:12px;font-weight:400;color:#667085;display:flex;gap:14px;flex-wrap:wrap}
      .pf-group{background:#fff;border:1px solid #eaecf0;border-radius:8px;margin-bottom:14px;overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.04)}
      .pf-group-head{padding:13px 14px;border-bottom:1px solid #f2f4f7;display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.pf-group-head strong{font-size:14px}.pf-group-head span{display:block;color:#667085;font-size:12px;margin-top:3px}.pf-project-link{border:0;background:transparent;color:#101828;padding:0;font:inherit;font-size:14px;font-weight:1000;cursor:pointer;text-align:left}.pf-project-link:hover{color:var(--primary-readable,var(--primary,#d93025));text-decoration:underline}.pf-uploaders{font-size:12px;color:#475467;text-align:right;max-width:320px}.pf-user-link{border:0;background:transparent;color:#475467;padding:0;font:inherit;font-size:12px;font-weight:900;cursor:pointer}.pf-user-link:hover{color:var(--primary-readable,var(--primary,#d93025));text-decoration:underline}.pf-user-sep{color:#98a2b3}
      .pf-day-compact{margin-bottom:14px}.pf-group-head.pf-group-bar{flex-direction:row;align-items:center;justify-content:flex-start;gap:6px;padding:7px 14px 0;border-bottom:0;font-size:12px;line-height:18px;color:#667085}.pf-group-head.pf-group-bar strong{font-size:12px;font-weight:800;color:#344054}.pf-group-head.pf-group-bar span{display:inline;margin:0;font-size:12px}.pf-bar-dot{color:#98a2b3}
      .pf-day-pinned .pf-group-head.pf-group-bar strong::before{content:"\\f08d";font-family:"Font Awesome 6 Free";font-weight:900;margin-right:6px;color:var(--primary-readable,var(--primary,#d93025))}.pf-day-pinned .pf-day-title i{color:var(--primary-readable,var(--primary,#d93025));margin-right:4px}
      .pf-group-notched{position:relative;background:transparent;border:0;box-shadow:none;overflow:visible}.pf-notch-frame{position:absolute;left:0;top:0;z-index:0;overflow:visible;pointer-events:none;filter:drop-shadow(0 1px 1px rgba(16,24,40,.05))}.pf-notch-frame path{fill:#fff;stroke:#eaecf0;stroke-width:1}.pf-group-notched>.pf-grid{position:relative;z-index:1}.pf-group-notched .pf-group-head.pf-group-bar{border-bottom:0;padding:5px 6px 1px}.pf-notch{min-width:0;margin:0 4px 4px 0}.pf-group-notched.pf-notch-stacked .pf-notch{margin:0}.pf-pinned-intro{margin:0 0 14px}
      .pf-grid{display:grid;gap:6px;padding:8px}.pf-wrap[data-density="loose"] .pf-grid{grid-template-columns:repeat(auto-fill,minmax(210px,1fr))}.pf-wrap[data-density="comfortable"] .pf-grid{grid-template-columns:repeat(auto-fill,minmax(154px,1fr))}.pf-wrap[data-density="compact"] .pf-grid{grid-template-columns:repeat(auto-fill,minmax(112px,1fr))}
      .pf-feed-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px}.pf-wrap[data-density="loose"] .pf-feed-grid{grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px}.pf-wrap[data-density="compact"] .pf-feed-grid{grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px}.pf-wrap[data-density="list"] .pf-feed-grid{grid-template-columns:1fr;gap:8px;max-width:1050px}
      .pf-feed-card{min-width:0;border:1px solid #eaecf0;border-radius:13px;background:#fff;overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.04)}.pf-feed-card .pf-thumb,.pf-document-preview{display:block;width:100%;aspect-ratio:16/11;border:0;border-bottom:1px solid #f2f4f7;border-radius:0;background:#f2f4f7;position:relative;overflow:hidden;cursor:pointer}.pf-feed-card .pf-thumb img,.pf-feed-card .pf-thumb video,.pf-document-preview>img{width:100%;height:100%;object-fit:cover;display:block}.pf-feed-card-body{padding:11px 12px 13px;min-width:0}.pf-feed-card-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px}.pf-kind{display:flex;align-items:center;gap:6px;color:#475467;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.045em}.pf-feed-card-heading time{color:#98a2b3;font-size:10px;white-space:nowrap}.pf-feed-project{display:block;max-width:100%;border:0;background:transparent;color:#101828;padding:0;font:inherit;font-size:13px;font-weight:1000;cursor:pointer;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pf-feed-project:hover{color:var(--primary-readable,var(--primary,#d93025));text-decoration:underline}.pf-feed-subtitle{display:block;color:#667085;font-size:11px;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pf-document-preview{color:#475467}.pf-document-icon{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:9px;background:color-mix(in srgb,var(--feed-doc-color) 7%,#fff);color:var(--feed-doc-color)}.pf-document-icon i{font-size:36px}.pf-document-icon small{font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em}.pf-document-badge{position:absolute;left:9px;bottom:9px;border-radius:999px;background:var(--feed-doc-color);color:#fff;padding:5px 8px;font-size:9px;font-weight:1000;text-transform:uppercase;letter-spacing:.04em}.pf-document-title{display:block;color:#101828;font-size:13px;margin-bottom:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .pf-feed-activity{grid-column:1/-1;display:grid;grid-template-columns:42px minmax(0,1fr) auto;align-items:center;gap:11px;border:1px solid #eaecf0;border-radius:13px;background:#fff;padding:11px 12px;box-shadow:0 1px 2px rgba(16,24,40,.03)}.pf-feed-activity-icon{width:42px;height:42px;border-radius:12px;background:rgba(var(--primary-rgb,217,48,37),.09);color:var(--primary-readable,var(--primary,#d93025));display:flex;align-items:center;justify-content:center}.pf-feed-activity-copy{min-width:0}.pf-feed-activity-copy strong{display:block;color:#101828;font-size:12px}.pf-feed-activity-copy>span{display:block;color:#667085;font-size:11px;margin-top:3px}.pf-feed-notice{margin:0 0 12px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;color:#667085;padding:9px 11px;font-size:11px;font-weight:900}.pf-feed-notice i{margin-right:6px}
      .pf-wrap[data-density="compact"] .pf-feed-card-body{padding:8px 9px 10px}.pf-wrap[data-density="list"] .pf-feed-card{display:grid;grid-template-columns:132px minmax(0,1fr);min-height:98px}.pf-wrap[data-density="list"] .pf-feed-card .pf-thumb,.pf-wrap[data-density="list"] .pf-document-preview{height:100%;min-height:98px;aspect-ratio:auto;border:0;border-right:1px solid #f2f4f7}.pf-wrap[data-density="list"] .pf-feed-card-body{display:flex;flex-direction:column;justify-content:center}.pf-wrap[data-density="list"] .pf-feed-card-heading{margin-bottom:5px}
      .pf-offline-wait{position:absolute;left:6px;bottom:6px;z-index:3;display:flex;pointer-events:none}.pf-offline-wait:empty{display:none}
      .pf-offline-wait-chip{display:grid;place-items:center;width:24px;height:24px;border-radius:50%;background:rgba(16,24,40,.72);color:#fff;font-size:11px;box-shadow:0 2px 6px rgba(16,24,40,.25)}.pf-offline-wait-chip[hidden]{display:none}
      .pf-thumb{position:relative;aspect-ratio:1;border:2px solid transparent;border-radius:7px;overflow:hidden;background:#f2f4f7;padding:0;cursor:pointer;transition:transform .16s ease,border-color .16s ease,box-shadow .16s ease;user-select:none;-webkit-user-drag:none}.pf-thumb::before{content:'';position:absolute;left:50%;top:50%;z-index:1;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:999px;border:3px solid rgba(148,163,184,.32);border-top-color:var(--primary,#d93025);animation:pfSpin .8s linear infinite}.pf-thumb.loaded::before,.pf-thumb.error::before,.pf-thumb.video-placeholder::before{display:none}.pf-thumb.error::after{content:'\\f03e';font-family:'Font Awesome 6 Free';font-weight:900;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);color:#98a2b3;font-size:22px}.pf-thumb img{width:100%;height:100%;object-fit:cover;display:block;opacity:0;transition:opacity .18s ease,transform .18s ease;user-select:none;-webkit-user-drag:none;pointer-events:none}.pf-thumb.loaded img{opacity:1}.pf-thumb:hover img{transform:scale(1.04)}.pf-video-placeholder{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:linear-gradient(110deg,#eef0f3 30%,#f8f9fb 50%,#eef0f3 70%) 0 0/250% 100%;color:#98a2b3;font-size:20px;animation:pfVideoShimmer 1.4s ease-in-out infinite}.pf-video-placeholder i{opacity:0;transition:opacity .18s ease}.pf-thumb.video-placeholder .pf-video-placeholder{animation:none;background:#eef0f3}.pf-thumb.video-placeholder .pf-video-placeholder i{opacity:1}@keyframes pfVideoShimmer{from{background-position:100% 0}to{background-position:-150% 0}}.pf-video-badge{position:absolute;right:8px;bottom:8px;z-index:2;width:30px;height:30px;border-radius:999px;background:rgba(15,23,42,.78);color:#fff;display:flex;align-items:center;justify-content:center;font-size:11px;box-shadow:0 8px 16px rgba(15,23,42,.16);pointer-events:none}.pf-wrap.selection-mode .pf-thumb{transform:scale(.96)}.pf-wrap.selection-mode .pf-thumb:hover img{transform:scale(1)}.pf-thumb.selected{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.18)}.pf-thumb.selected img{transform:scale(.95)}.pf-select{position:absolute;top:7px;left:7px;z-index:3;width:24px;height:24px;border-radius:8px;border:1px solid rgba(255,255,255,.76);background:rgba(15,23,42,.56);color:#fff;display:flex;align-items:center;justify-content:center;opacity:0;cursor:pointer;backdrop-filter:blur(10px)}.pf-thumb:hover .pf-select,.pf-wrap.selection-mode .pf-select{opacity:1}.pf-select i{font-size:12px;opacity:0}.pf-thumb.selected .pf-select{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}.pf-thumb.selected .pf-select i{opacity:1}.pf-thumb-meta{position:absolute;left:0;right:0;bottom:0;padding:18px 7px 7px;background:linear-gradient(transparent,rgba(0,0,0,.68));color:#fff;font-size:11px;text-align:left;opacity:0;transition:.16s ease}.pf-thumb:hover .pf-thumb-meta{opacity:1}@keyframes pfSpin{to{transform:rotate(360deg)}}
      .pf-thumb video{width:100%;height:100%;object-fit:cover;display:block;opacity:0;transition:opacity .18s ease,transform .18s ease;user-select:none;-webkit-user-drag:none;pointer-events:none}.pf-thumb.loaded video{opacity:1}.pf-thumb:hover video{transform:scale(1.04)}.pf-wrap.selection-mode .pf-thumb:hover video{transform:scale(1)}.pf-thumb.selected video{transform:scale(.95)}.pf-thumb.uploading::after{content:'Uploading';position:absolute;left:8px;top:8px;z-index:3;border-radius:999px;background:rgba(15,23,42,.72);color:#fff;padding:5px 8px;font-size:10px;font-weight:1000}
      .pf-thumb{-webkit-tap-highlight-color:transparent}.pf-thumb:active{transform:scale(.95)}.pf-wrap.selection-mode .pf-thumb:active{transform:scale(.92)}.pf-thumb.uploading img,.pf-thumb.uploading .pf-video-placeholder{filter:saturate(.7) brightness(.82)}.pf-thumb.uploading::after{animation:pfUploadPulse 1.3s ease-in-out infinite}@keyframes pfUploadPulse{50%{opacity:.55}}.pf-thumb.pf-enter{animation:pfTileIn .28s cubic-bezier(.2,.8,.2,1) both}@keyframes pfTileIn{from{opacity:0;transform:scale(.84)}}.pf-thumb.pf-leaving{animation:pfTileOut .19s ease forwards;pointer-events:none}@keyframes pfTileOut{to{opacity:0;transform:scale(.78)}}.pf-thumb.pf-pop .pf-select{animation:pfTickPop .28s cubic-bezier(.3,1.6,.5,1)}@keyframes pfTickPop{from{transform:scale(.55)}}.pf-thumb.pf-just-done::after{content:'\\f00c';font-family:'Font Awesome 6 Free';font-weight:900;position:absolute;left:50%;top:50%;z-index:4;width:38px;height:38px;margin:-19px 0 0 -19px;border-radius:999px;background:rgba(22,163,74,.92);color:#fff;display:flex;align-items:center;justify-content:center;font-size:16px;box-shadow:0 6px 16px rgba(15,23,42,.2);pointer-events:none;animation:pfDoneTick 1.5s ease forwards}@keyframes pfDoneTick{0%{opacity:0;transform:scale(.5)}16%{opacity:1;transform:scale(1.1)}28%{transform:scale(1)}72%{opacity:1}100%{opacity:0;transform:scale(.92)}}
      .pf-toolbar-action:active,.pf-upload:active,.pf-density button:active,.pf-seldock button:active,.pf-shown-menu button:active,.pf-action:active,.pf-search:active{transform:scale(.94)}.pf-wrap button{-webkit-tap-highlight-color:transparent}.pf-seldock .busy{pointer-events:none;opacity:.78}.pf-shown-menu.pf-closing{animation:pfMenuOut .17s ease forwards}@keyframes pfMenuOut{to{opacity:0;transform:translateY(-6px) scale(.98)}}.pf-wrap[data-mobile-grid=dense] .pf-shown-menu.pf-closing{animation:pfSheetOut .17s ease-in forwards}@keyframes pfSheetOut{to{transform:translateY(100%);box-shadow:0 0 0 100vmax rgba(15,23,42,0),0 -12px 40px rgba(16,24,40,0)}}.pf-scroll.pf-regrid .pf-thumb{animation:pfRegrid .22s ease}@keyframes pfRegrid{from{opacity:.25;transform:scale(.94)}}.pf-empty.pf-appear{animation:pfEmptyIn .26s cubic-bezier(.2,.8,.2,1) both}@keyframes pfEmptyIn{from{opacity:0;transform:translateY(8px)}}
      @media(prefers-reduced-motion:reduce){.pf-thumb.pf-enter,.pf-thumb.pf-leaving,.pf-thumb.pf-pop .pf-select,.pf-thumb.uploading::after,.pf-scroll.pf-regrid .pf-thumb,.pf-empty.pf-appear,.pf-shown-menu.pf-closing,.pf-video-placeholder{animation:none!important}.pf-thumb.pf-just-done::after{display:none}.pf-thumb:active,.pf-wrap.selection-mode .pf-thumb:active{transform:none}}
      .pf-empty{margin:56px auto;max-width:420px;text-align:center;color:#667085}.pf-empty i{font-size:34px;color:#98a2b3;margin-bottom:12px}.pf-empty strong{display:block;color:#344054;margin-bottom:5px}
      .pf-sentinel{height:36px}.pf-feed-end{padding:24px 12px;text-align:center;color:#667085;font-size:12px}.pf-loading{padding:18px;text-align:center;color:#667085}
      .pf-user-modal{position:fixed;inset:0;z-index:2147483200;background:rgba(15,23,42,.42);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:24px}
      .pf-user-shell{width:min(1120px,96vw);height:min(820px,92vh);background:#fff;border:1px solid rgba(15,23,42,.08);border-radius:18px;box-shadow:0 28px 80px rgba(15,23,42,.28);display:grid;grid-template-columns:280px minmax(0,1fr);overflow:hidden}
      .pf-user-side{padding:22px;border-right:1px solid #eaecf0;background:#f8fafc;min-width:0}.pf-user-close{width:36px;height:36px;flex:0 0 auto;border:1px solid rgba(15,23,42,.1);border-radius:999px;background:#fff;color:#344054;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
      .pf-user-avatar{width:82px;height:82px;border-radius:24px;background:var(--primary,#d93025);color:var(--on-primary,#fff);display:flex;align-items:center;justify-content:center;overflow:hidden;font-size:28px;font-weight:1000;margin-bottom:14px}.pf-user-avatar img{width:100%;height:100%;object-fit:cover}
      .pf-user-name{font-size:20px;font-weight:1000;color:#101828;line-height:1.15}.pf-user-contact{margin-top:10px;display:flex;flex-direction:column;gap:8px;color:#475467;font-size:12px;font-weight:800;overflow:hidden}.pf-user-contact span{overflow:hidden;text-overflow:ellipsis}
      .pf-user-main{min-width:0;min-height:0;padding:0;background:#fff;display:flex;flex-direction:column;overflow:hidden}.pf-user-main-head{padding:16px 18px 10px;border-bottom:1px solid #eaecf0;background:#fff;display:flex;align-items:center;justify-content:space-between;gap:12px}.pf-user-main-title{font-size:13px;font-weight:1000;color:#344054}.pf-user-head-actions{display:flex;align-items:center;justify-content:flex-end;gap:10px;min-width:0}.pf-user-tabs{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;min-width:0}.pf-user-tab{border:1px solid transparent;background:transparent;color:#667085;border-radius:999px;padding:8px 12px;font-size:12px;font-weight:1000;cursor:pointer}.pf-user-tab.active{border-color:rgba(var(--primary-rgb,217,48,37),.22);background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary-readable,var(--primary,#d93025))}.pf-user-panel{min-height:0;flex:1;padding:18px;display:flex;flex-direction:column;overflow:hidden}
      .pf-user-main .pf-toolbar{position:relative;top:auto;background:transparent}.pf-user-main [data-user-photos],.pf-user-main [data-user-activity]{height:100%;min-height:0;flex:1;overflow:hidden}.pf-user-main .pf-wrap{height:100%;min-height:0;max-width:none}.pf-user-main [data-photo-feed-dynamic]{min-height:0;flex:1;display:flex;flex-direction:column}.pf-user-main [data-photo-feed-dynamic]>.pf-scroll{min-height:0;flex:1}
      .pf-user-activity{height:100%;min-height:0;overflow:auto;padding:2px 4px 18px}.pf-user-empty{min-height:280px;border:1px dashed #d0d5dd;border-radius:14px;color:#667085;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;text-align:center}.pf-user-empty i{font-size:28px;color:#98a2b3}.pf-user-empty strong{color:#344054}.pf-user-empty span{font-size:12px}.pf-activity-day{margin-bottom:22px}.pf-activity-day h3{margin:0 0 10px;color:#344054;font-size:12px;font-weight:1000;text-transform:uppercase;letter-spacing:.06em}.pf-activity-item{display:grid;grid-template-columns:38px minmax(0,1fr);gap:11px;padding:12px 0;border-bottom:1px solid #f2f4f7}.pf-activity-item .pf-activity-icon{width:38px;height:38px;border-radius:12px;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));display:flex;align-items:center;justify-content:center;margin-top:0}.pf-activity-item strong{display:block;color:#101828;font-size:13px}.pf-activity-item span{display:block;color:#667085;font-size:12px;margin-top:3px}.pf-activity-links{display:flex;flex-wrap:wrap;gap:7px;margin-top:8px}.pf-activity-link{height:28px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#344054;padding:0 10px;font-size:11px;font-weight:1000;cursor:pointer;display:inline-flex;align-items:center;gap:6px}.pf-activity-link:hover{border-color:rgba(var(--primary-rgb,217,48,37),.28);background:rgba(var(--primary-rgb,217,48,37),.06);color:var(--primary-readable,var(--primary,#d93025))}
      .pf-trash-modal{position:fixed;inset:0;z-index:2147483200;background:rgba(15,23,42,.42);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:24px}
      .pf-trash-shell{width:min(1220px,96vw);height:min(850px,92vh);background:#fff;border:1px solid rgba(15,23,42,.08);border-radius:18px;box-shadow:0 28px 80px rgba(15,23,42,.28);display:flex;flex-direction:column;overflow:hidden}
      .pf-trash-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:16px 18px;border-bottom:1px solid #eaecf0;background:#fff}.pf-trash-head strong{font-size:18px;font-weight:1000;color:#101828}.pf-trash-head span{display:block;margin-top:3px;color:#667085;font-size:12px;font-weight:850}.pf-trash-close{width:36px;height:36px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#344054;cursor:pointer}.pf-trash-body{min-height:0;flex:1;padding:18px;background:#fff}.pf-trash-body .pf-toolbar{position:relative;top:auto}
      .pf-picker-modal{position:fixed;inset:0;background:rgba(15,23,42,.42);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:24px}
      .pf-picker-shell{width:min(820px,94vw);max-height:min(760px,90vh);background:#fff;border:1px solid rgba(15,23,42,.08);border-radius:18px;box-shadow:0 28px 80px rgba(15,23,42,.28);display:flex;flex-direction:column;overflow:hidden}
      .pf-picker-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:16px 18px;border-bottom:1px solid #eaecf0;background:#fff}.pf-picker-head strong{font-size:18px;font-weight:1000;color:#101828}.pf-picker-head span{display:block;margin-top:3px;color:#667085;font-size:12px;font-weight:850}.pf-picker-close{width:36px;height:36px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#344054;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
      .pf-picker-body{min-height:0;flex:1;overflow:auto;padding:14px;background:#fff}.pf-picker-grid{grid-template-columns:repeat(auto-fill,minmax(124px,1fr));padding:0}.pf-picker-foot{display:flex;align-items:center;gap:10px;padding:13px 18px;border-top:1px solid #eaecf0;background:#f8fafc}.pf-picker-foot .pf-action:disabled{opacity:.5;cursor:default}
      .pf-picker-shell.pf-picker-inline{width:100%;max-height:none;border-radius:12px;box-shadow:none}.pf-picker-inline .pf-picker-body{max-height:420px}.pf-picker-inline .pf-picker-head{padding:12px 14px}.pf-picker-inline .pf-picker-head strong{font-size:14px}.pf-picker-inline .pf-picker-foot{padding:10px 14px}
      .pf-picker-error{margin:0 18px 12px;border:1px solid #fed7aa;border-radius:12px;background:#fff7ed;color:#9a3412;padding:9px 11px;font-size:12px;font-weight:900}
      @media(max-width:760px){.pf-user-shell{grid-template-columns:1fr;height:94vh}.pf-user-side{border-right:0;border-bottom:1px solid #eaecf0}.pf-user-main{min-height:420px}}
      @media(max-width:760px){.main-panels:has(>#tab_photos_feed.active){padding-top:0}.pf-toolbar{align-items:center;flex-direction:row;gap:10px;padding:10px 12px;margin:0 -12px 18px;background:#f8fafc;border-bottom:1px solid rgba(15,23,42,.10);z-index:20}.pf-title{flex:0 0 30px;min-width:0;max-width:none;gap:0}.pf-title>div{display:none}.pf-title i{width:30px;height:30px;border-radius:9px;font-size:14px;flex:0 0 auto}.pf-tools{flex:1 1 auto;width:auto;min-width:0;gap:8px}.pf-search{width:100%;min-width:0;flex:1 1 auto}.pf-search input{height:34px;border-radius:9px;font-size:12px;padding-left:32px}.pf-search i{left:11px}.pf-density,.pf-refresh{display:none}.pf-toolbar-action span{display:none}.pf-shown-menu{position:fixed;left:12px;right:12px;top:74px;width:auto;max-height:calc(100vh - 94px)}.pf-shown-options{grid-template-columns:1fr}.pf-wrap .pf-grid{grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:6px}.pf-feed-grid,.pf-wrap[data-density] .pf-feed-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.pf-feed-activity{grid-template-columns:38px minmax(0,1fr);padding:10px}.pf-feed-activity .pf-activity-link{display:none}.pf-feed-card-body{padding:9px}.pf-feed-card-heading time,.pf-paired-activity{display:none}.pf-group-head{flex-direction:column}.pf-uploaders{text-align:left}}
      /* Feed layouts deliberately change structure, rather than just gutters. */
      .pf-wrap[data-density="small"] .pf-feed-grid{grid-template-columns:repeat(8,minmax(0,1fr));gap:7px}
      .pf-wrap[data-density="large"] .pf-feed-grid{grid-template-columns:repeat(4,minmax(0,1fr));gap:9px}
      .pf-wrap[data-density="small"] .pf-feed-activity,.pf-wrap[data-density="large"] .pf-feed-activity{grid-column:auto;display:flex;flex-direction:column;align-items:stretch;min-height:95px;gap:7px}
      .pf-wrap[data-density="small"] .pf-feed-activity-icon,.pf-wrap[data-density="large"] .pf-feed-activity-icon{width:21px;height:21px;border-radius:6px;font-size:8px}
      .pf-wrap[data-density="list"] .pf-feed-grid{max-width:none}
      .pf-feed-list-row{display:grid;grid-template-columns:52px minmax(0,1fr) auto;align-items:center;gap:13px;min-height:72px;padding:11px 15px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;box-shadow:0 1px 2px #10182808}.pf-feed-list-copy{min-width:0;display:grid;gap:5px}.pf-feed-list-copy strong{color:#182230;font-size:13px;line-height:1.35}.pf-feed-list-project{display:flex;align-items:center;gap:7px;min-width:0;color:#667085;font-size:11px}.pf-feed-list-project button{border:0;background:none;padding:0;color:#475467;font:inherit;font-weight:850;cursor:pointer;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pf-feed-list-project button:hover{text-decoration:underline;color:var(--primary-readable,var(--primary,#d93025))}.pf-feed-list-project .pf-feed-list-address{font-weight:650}.pf-feed-list-project .pf-feed-list-separator{color:#98a2b3}.pf-feed-list-time{color:#667085;font-size:11px;font-weight:750;white-space:nowrap;text-align:right}
      .pf-actor-avatar{width:46px;height:46px;flex:0 0 46px;display:grid;place-items:center;position:relative;border-radius:50%;background:#e9eef4;color:#475467;font-size:16px;font-weight:850}.pf-actor-avatar>img{width:100%;height:100%;border-radius:50%;object-fit:cover}.pf-actor-badge{position:absolute;right:-3px;bottom:-3px;width:21px;height:21px;display:grid;place-items:center;border:2px solid #fff;border-radius:50%;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:9px;box-shadow:0 1px 3px #10182820}.pf-post-head .pf-actor-avatar{width:44px;height:44px;flex-basis:44px}
      .pf-wrap[data-density="mosaic"] .pf-feed-grid{display:block;columns:4;column-gap:12px}
      .pf-wrap[data-density="mosaic"] .pf-feed-grid>article{width:100%;box-sizing:border-box;break-inside:avoid;margin:0 0 12px;border-radius:12px;overflow:hidden}
      .pf-wrap[data-density="mosaic"] .pf-feed-activity{grid-column:auto;display:flex;flex-direction:column;align-items:stretch;gap:15px;padding:22px 16px}
      .pf-wrap[data-density="posts"] .pf-feed-grid{display:flex;flex-direction:column;max-width:700px;gap:20px;margin:auto}
      .pf-wrap[data-density="posts"] .pf-day-title{max-width:700px;margin:0 auto 12px}
      .pf-wrap[data-density="posts"] .pf-scroll{background:#f3f5f7;padding:18px}
      .pf-post{border:1px solid #e1e5ea;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 5px #10182806;min-width:0}
      .pf-post button{cursor:pointer}.pf-post-head{display:flex;align-items:center;gap:11px;padding:16px 18px}.pf-post-head>div{flex:1;min-width:0}.pf-post-head strong{font-size:14px;color:#182230}.pf-post-head>div>span{display:block;color:#798393;font-size:12px;margin-top:4px}.pf-post-head button{border:0;background:transparent;padding:0;color:inherit;font:inherit}.pf-post-head>i{color:#98a2b3}.pf-post-avatar{width:40px;height:40px;flex:0 0 40px;border-radius:50%;object-fit:cover;background:#e9eef4;color:#475467;display:flex;align-items:center;justify-content:center;font-weight:700}
      .pf-post-head>.pf-actor-avatar{display:grid;margin-top:0;color:#475467}.pf-post-head>.pf-actor-avatar>.pf-actor-badge{display:grid;margin-top:0;color:#fff}
      .pf-actor-avatar[data-fm-summary-type]{cursor:help}
      .pf-post-caption{margin:0;padding:0 18px 14px;font-size:14px;color:#344054}
      .pf-post-collage{display:grid;grid-template-columns:2fr 1fr;grid-template-rows:repeat(3,1fr);gap:3px;height:350px;background:#eef1f4}.pf-post-collage .pf-thumb{height:100%;width:100%;aspect-ratio:auto;border-radius:0;border:0;position:relative}.pf-post-collage .pf-thumb:first-child{grid-row:1/-1}.pf-post-collage.count-1{display:block;height:390px}.pf-post-collage.count-2{grid-template-rows:1fr}.pf-post-collage.count-3{grid-template-rows:repeat(2,1fr)}.pf-post-collage img,.pf-post-collage video{object-fit:cover;width:100%;height:100%}.pf-post-overflow{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#10182888;color:#fff;font-size:32px;font-weight:650}
      .pf-post-document{margin:0 18px 18px;padding:24px;background:#f6f4fc;border:1px solid #e4def3;border-radius:8px;display:flex;align-items:flex-start;gap:18px}.pf-post-document-icon{font-size:34px;color:#7c3aed}.pf-post-document small{display:block;color:#667085;margin-bottom:5px}.pf-post-document strong{display:block;font-size:18px;color:#182230}.pf-post-document .pf-action{margin-top:14px}.pf-post-value{display:block;font-size:30px;color:#182230;margin-top:10px;letter-spacing:-.5px}.pf-post-event{padding:10px 22px 26px;line-height:1.6;font-size:16px}.pf-post-event>i{color:var(--primary,#475467);font-size:26px}.pf-post-event p{margin:10px 0 0}
      .pf-post-stats{padding:12px 18px;display:flex;justify-content:space-between;gap:10px;font-size:12px;color:#667085}.pf-post-stats button{border:0;background:none;color:inherit}.pf-post-actions{display:flex;align-items:center;margin:0 14px;border-top:1px solid #eaecf0;padding:5px 0;gap:6px}.pf-post-actions>button{flex:1;border:0;background:none;color:#667085;border-radius:7px;padding:10px;font-size:13px}.pf-post-actions>button:hover{background:#f2f4f7}.pf-post-actions>button[aria-pressed="true"]{color:#2563eb;background:#eff6ff}.pf-post-react{position:relative}.pf-post-react summary{padding:10px;cursor:pointer;list-style:none}.pf-post-react>div{position:absolute;right:0;bottom:100%;display:flex;background:#fff;border:1px solid #e4e7ec;box-shadow:0 4px 20px #10182820;padding:6px;border-radius:20px;z-index:5}.pf-post-react button{border:0;background:none;font-size:22px;padding:5px}
      .pf-comments{padding:14px 18px;border-top:1px solid #eaecf0;background:#fcfcfd}.pf-comment{display:flex;gap:9px;margin-bottom:14px}.pf-comment>.pf-post-avatar{width:30px;height:30px;flex-basis:30px;font-size:12px}.pf-comment-body{flex:1;min-width:0}.pf-comment-head{display:flex;justify-content:space-between;gap:8px;font-size:12px}.pf-comment-head time{font-size:11px;color:#98a2b3}.pf-comment [data-comment-content]{padding:8px 12px;margin-top:5px;border-radius:4px 14px 14px;background:#eef1f4;font-size:13px;overflow-wrap:anywhere}.pf-comment-actions{display:flex;gap:9px;margin-top:5px;flex-wrap:wrap}.pf-comment-actions button{border:0;background:none;color:#667085;font-size:11px;padding:0}.pf-comment-label{display:block;font-size:11px;color:#667085}.pf-comment-label textarea{display:block;width:100%;box-sizing:border-box;resize:vertical;min-height:62px;margin-top:5px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;padding:11px;font:inherit;font-size:13px}.pf-comment-tools{display:flex;align-items:center;gap:10px;margin-top:8px;flex-wrap:wrap}.pf-comment-tools>button[type="submit"]{margin-left:auto}.pf-comment-tools details{position:relative;font-size:12px;cursor:pointer}.pf-comment-tools details>div{position:absolute;bottom:100%;display:flex;z-index:5;background:#fff;border:1px solid #e4e7ec}.pf-comment-tools details button{border:0;background:none;padding:6px;font-size:20px}.pf-comment-tools [data-comment-attachments]{font-size:11px;max-width:180px;overflow-wrap:anywhere}
      @media(max-width:1050px){.pf-wrap[data-density="small"] .pf-feed-grid{grid-template-columns:repeat(6,minmax(0,1fr))}.pf-wrap[data-density="mosaic"] .pf-feed-grid{columns:3}}
      @media(max-width:760px){.pf-wrap[data-feed-grid] .pf-toolbar{flex-wrap:wrap}.pf-wrap[data-feed-grid] .pf-density{display:flex}.pf-wrap[data-feed-grid] .pf-tools{flex-wrap:wrap}.pf-wrap[data-feed-grid] .pf-search{flex-basis:100%}.pf-wrap[data-density="small"] .pf-feed-grid{grid-template-columns:repeat(4,minmax(0,1fr))}.pf-wrap[data-density="large"] .pf-feed-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.pf-wrap[data-density="list"] .pf-feed-grid{grid-template-columns:1fr}.pf-wrap[data-density="mosaic"] .pf-feed-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.pf-post-collage{height:270px}.pf-post-collage.count-1{height:300px}.pf-wrap[data-density="posts"] .pf-scroll{padding:8px}.pf-post-head{padding:14px}.pf-wrap[data-density="list"] .pf-feed-card{grid-template-columns:90px minmax(0,1fr)}}
      @media(max-width:760px){.pf-feed-list-row{grid-template-columns:46px minmax(0,1fr);gap:10px;padding:11px}.pf-feed-list-time{grid-column:2;text-align:left;margin-top:-2px}.pf-feed-list-project{flex-wrap:wrap;gap:3px 7px}.pf-feed-list-project button{white-space:normal;text-align:left}}
      .pf-project-identity{display:inline-flex;align-items:baseline;flex-wrap:wrap;gap:0 7px;max-width:100%;text-align:left;line-height:1.4}.pf-project-identity span{overflow-wrap:anywhere}.pf-project-identity .pf-feed-list-address{font-weight:650}.pf-project-identity:hover span{text-decoration:underline}.pf-feed-list-project .pf-project-identity{white-space:normal;overflow:visible}
      .pf-note{min-width:0}.pf-note-toggle{display:flex;align-items:flex-start;gap:8px;width:100%;padding:2px 0;border:0;background:none;color:#475467;font:inherit;font-size:12px;line-height:1.45;text-align:left;cursor:pointer}.pf-note-toggle:hover{color:var(--primary-readable,var(--primary,#d93025))}.pf-note-toggle .pf-note-preview{flex:1;min-width:0;overflow:hidden;max-height:4.5em;transition:max-height .24s ease,opacity .24s ease}.pf-note-toggle i{margin:3px 0 0 auto;flex:none;transition:transform .28s ease}.pf-note.expanded .pf-note-toggle i{transform:rotate(180deg)}.pf-note.expanded .pf-note-preview{max-height:0;opacity:0}.pf-note-expanded{display:grid;grid-template-rows:0fr;opacity:0;transition:grid-template-rows .32s ease,opacity .32s ease}.pf-note.expanded .pf-note-expanded{grid-template-rows:1fr;opacity:1}.pf-note-expanded>div{min-height:0;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.55;color:#344054}.pf-post-note-body{padding:0 18px 16px}
      .pf-feed-activity>.pf-actor-avatar{margin-top:0}.pf-feed-activity>time{color:#667085;font-size:10px;white-space:nowrap}.pf-feed-activity-copy .pf-feed-list-project{margin-top:5px}.pf-feed-note-card .pf-note{margin-top:5px}
      .pf-wrap[data-density="small"] .pf-feed-activity>time,.pf-wrap[data-density="large"] .pf-feed-activity>time,.pf-wrap[data-density="mosaic"] .pf-feed-activity>time{white-space:normal}
      .pf-wrap>.pf-toolbar{position:relative;top:auto;flex:none;background:transparent;z-index:1}.pf-wrap>[data-photo-feed-dynamic]{display:flex;flex:1;flex-direction:column;min-height:0;overflow:hidden}.pf-wrap>[data-photo-feed-dynamic]>.pf-scroll{flex:1;min-height:0}
      .pf-note-toggle{display:block}.pf-note-toggle .pf-note-preview{display:inline;max-height:none}.pf-note-toggle .pf-note-preview i,.pf-note-toggle .pf-note-expanded i{display:inline-block;margin-left:6px;font-size:10px;vertical-align:baseline;transition:transform .28s ease}.pf-note.expanded .pf-note-preview{display:none}.pf-note.expanded .pf-note-expanded i{transform:rotate(180deg)}.pf-note-expanded>span{min-height:0;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:1.55;color:#344054}
      .pf-note{position:relative}.pf-note-plain,.pf-note-measure{display:block;color:#475467;font-size:12px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere}.pf-note-measure{position:absolute;top:0;left:0;width:100%;visibility:hidden;pointer-events:none}.pf-note .pf-note-toggle{display:none}.pf-note.expandable .pf-note-plain{display:none}.pf-note.expandable .pf-note-toggle{display:block}.pf-note-toggle .pf-note-preview{display:inline-flex;align-items:baseline;max-width:100%;min-width:0;vertical-align:top}.pf-note-toggle .pf-note-preview-text{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pf-note-toggle .pf-note-preview i{flex:none;margin-left:6px}
      .pf-wrap[data-density="list"] .pf-feed-grid{display:block;max-width:none;overflow:hidden;gap:0;border:1px solid #e4e7ec;border-radius:12px;background:#fff;box-shadow:0 1px 2px #10182808}
      .pf-wrap[data-density="list"] .pf-feed-list-row{grid-template-columns:46px minmax(0,1fr) minmax(240px,34%);align-items:start;border:0;border-radius:0;box-shadow:none;background:transparent}.pf-wrap[data-density="list"] .pf-feed-list-row+.pf-feed-list-row{border-top:1px solid #eaecf0}
      .pf-feed-list-head{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:10px;min-width:0;line-height:1.35}.pf-feed-list-head strong{min-width:0}.pf-feed-list-when{white-space:nowrap;color:#667085;font-size:12px;font-weight:750;text-align:right}.pf-wrap[data-density="list"] .pf-feed-list-project{grid-column:3;grid-row:1;width:100%;max-width:none;min-width:0;align-self:stretch;box-sizing:border-box;padding-left:14px;border-left:1px solid #e9edf2}.pf-wrap[data-density="list"] .pf-project-card{display:grid;grid-template-columns:96px minmax(0,1fr);align-items:center;gap:10px;width:100%;max-width:100%;padding:6px 8px;border:0;border-radius:8px;background:transparent;text-align:left;white-space:normal;overflow:visible;box-sizing:border-box;line-height:1.35}.pf-wrap[data-density="list"] .pf-feed-list-project:hover .pf-project-card,.pf-wrap[data-density="list"] .pf-project-card:focus-visible{background:#f2f6fb;box-shadow:inset 0 0 0 1px #d3deea;text-decoration:none}.pf-project-card-cover{position:relative;width:96px;height:80px;border-radius:6px;background:#e6eaf0;color:#667085;display:grid;place-items:center;overflow:hidden;font-size:17px}.pf-project-card-cover img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.pf-project-card-details{display:flex;flex-direction:column;gap:2px;min-width:0}.pf-project-card-name{color:#182230;font-size:12px;font-weight:850}.pf-project-card-address{color:#667085;font-size:11px;font-weight:550}.pf-wrap[data-density="list"] .pf-project-card:hover span{text-decoration:none}
      .pf-feed-list-document-thumb{display:block;position:relative;width:72px;height:72px;overflow:hidden;border:1px solid #e4e7ec;border-radius:8px;background:#f4f6f9;padding:0;cursor:pointer}.pf-feed-list-document-thumb img{display:block;width:100%;height:100%;object-fit:cover}.pf-feed-list-document-thumb .pf-document-icon{position:absolute;inset:0;gap:4px}.pf-feed-list-document-thumb .pf-document-icon i{font-size:20px}.pf-feed-list-document-thumb .pf-document-icon small{font-size:8px;text-align:center;padding:0 4px}.pf-feed-list-document-thumb:hover{border-color:var(--primary-readable,var(--primary,#d93025))}
      @media(max-width:760px){.pf-wrap[data-density="list"] .pf-feed-list-row{grid-template-columns:42px minmax(0,1fr) minmax(190px,38%);gap:10px;padding:11px}.pf-wrap[data-density="list"] .pf-feed-list-project{padding-left:10px}.pf-wrap[data-density="list"] .pf-project-card{grid-template-columns:72px minmax(0,1fr)}.pf-project-card-cover{width:72px;height:60px}}
      @media(max-width:560px){.pf-wrap[data-density="list"] .pf-feed-list-row{grid-template-columns:42px minmax(0,1fr)}.pf-wrap[data-density="list"] .pf-feed-list-project{grid-column:2;grid-row:2;border-left:0;padding-left:0}.pf-wrap[data-density="list"] .pf-project-card{max-width:100%;grid-template-columns:96px minmax(0,1fr)}.pf-project-card-cover{width:96px;height:80px}}
      .pf-note-list .pf-note-toggle{width:100%}.pf-note-list .pf-note-toggle:hover{color:#475467}.pf-note-list .pf-note-preview{display:flex;align-items:baseline;width:100%;max-width:100%;min-width:0;white-space:nowrap}.pf-note-list .pf-note-preview-text{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pf-note-list .pf-note-more{flex:none;margin-left:8px;color:var(--primary-readable,var(--primary,#d93025));font-weight:850;white-space:nowrap}.pf-note-list .pf-note-less{display:block;margin-top:6px;color:var(--primary-readable,var(--primary,#d93025));font-weight:850}.pf-note-list .pf-note-expanded>span{display:block}
      .pf-feed-list-media{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;margin:5px 0 2px}.pf-feed-list-media .pf-thumb{width:52px;height:52px;flex:0 0 52px;aspect-ratio:auto;border:0;border-radius:7px}.pf-feed-list-media .pf-thumb:nth-of-type(n+7){display:none}.pf-feed-list-media .pf-video-badge{width:19px;height:19px;right:3px;bottom:3px;font-size:8px}.pf-feed-list-more{flex:none;border:0;background:none;padding:5px 3px;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:11px;font-weight:850;cursor:pointer;white-space:nowrap}.pf-feed-list-more:hover{text-decoration:underline}.pf-feed-list-more.mobile{display:none}
      @media(max-width:760px){.pf-feed-list-media .pf-thumb{width:43px;height:43px;flex-basis:43px}.pf-feed-list-media .pf-thumb:nth-of-type(n+5){display:none}.pf-feed-list-more.desktop{display:none}.pf-feed-list-more.mobile{display:inline-block}}
      .pf-list-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.pf-list-controls select{height:35px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#344054;padding:0 10px;font:inherit;font-size:12px;font-weight:750;cursor:pointer}.pf-list-controls label{display:flex;align-items:center;gap:6px;color:#475467;font-size:12px;font-weight:700}.pf-list-controls select:hover{border-color:#98a2b3;background:#f8fafc}
      .pf-activity-options{padding:4px 10px 10px}.pf-shown-head{align-items:center}
      @media(max-width:760px){.pf-wrap[data-feed-grid] .pf-shown-wrap .pf-toolbar-action span{display:inline}.pf-list-controls{width:100%;order:5}.pf-list-controls select{height:32px}}
      .pf-wrap[data-density="list"] .pf-feed-list-media .pf-thumb{display:block}.pf-wrap[data-density="list"] .pf-feed-list-media .pf-thumb[hidden],.pf-wrap[data-density="list"] .pf-feed-list-more[hidden]{display:none}.pf-feed-list-more{font-size:12px}.pf-feed-list-media{width:100%;box-sizing:border-box;white-space:nowrap}
      .pf-note-list .pf-note-preview{display:block;white-space:normal}.pf-note-list .pf-note-preview-text{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;white-space:normal;overflow:hidden;line-height:1.45;max-height:2.9em}.pf-note-list .pf-note-more{display:block;margin:3px 0 0;font-size:12px}.pf-note-list .pf-note-plain{max-width:100%}
      .pf-wrap[data-density="list"] .pf-project-group{display:grid;grid-template-columns:minmax(0,1fr) minmax(240px,34%);gap:0;align-items:start}.pf-wrap[data-density="list"] .pf-project-group+.pf-project-group{border-top:1px solid #e4e7ec}.pf-project-group-events{min-width:0;position:relative}.pf-project-group-events .pf-feed-list-row{position:relative;grid-template-columns:46px minmax(0,1fr);padding-right:14px}.pf-project-group-events .pf-feed-list-row:not(:last-child)::after{content:"";position:absolute;left:37px;top:55px;bottom:-18px;border-left:1px solid #d8e1eb}.pf-wrap[data-density="list"] .pf-project-group-project{grid-column:2;grid-row:1;position:sticky;top:12px;min-height:100%;padding:11px 14px;border-left:1px solid #e9edf2}.pf-project-group-project .pf-project-card{max-width:100%}
      .pf-wrap[data-density="list"] .pf-project-group-events .pf-feed-list-row{grid-template-columns:46px minmax(0,1fr)}.pf-wrap[data-density="list"] .pf-project-group-project{align-items:flex-start;box-sizing:border-box}
      .pf-wrap[data-density="list"] .pf-project-group-events .pf-feed-list-row+.pf-feed-list-row{border-top:0}
      @media(max-width:760px){.pf-wrap[data-density="list"] .pf-project-group{grid-template-columns:minmax(0,1fr) minmax(190px,38%)}.pf-project-group-events .pf-feed-list-row{grid-template-columns:42px minmax(0,1fr)}}
      @media(max-width:560px){.pf-wrap[data-density="list"] .pf-project-group{grid-template-columns:minmax(0,1fr) minmax(120px,34%)}.pf-wrap[data-density="list"] .pf-project-group-events .pf-feed-list-row{grid-template-columns:32px minmax(0,1fr);padding:8px}.pf-wrap[data-density="list"] .pf-project-group-project{grid-column:2;grid-row:1;padding:8px;border-left:1px solid #e9edf2}.pf-project-group-project .pf-project-card{grid-template-columns:1fr}.pf-project-group-project .pf-project-card-cover{width:100%;height:70px}}
      .pf-wrap[data-density="list"] .pf-feed-list-row{min-height:50px}.pf-wrap[data-density="list"] .pf-list-time-row{grid-template-columns:46px minmax(0,1fr) auto;align-items:start}.pf-list-time-row .pf-feed-list-copy{grid-template-columns:minmax(0,1fr)}.pf-list-time-row .pf-feed-list-head{display:block}.pf-feed-list-title{color:#182230;font-size:13px;line-height:1.35;font-weight:400}.pf-feed-list-title strong{font-weight:850}.pf-wrap[data-density="list"] .pf-list-time-row .pf-feed-list-project{grid-column:auto;grid-row:auto;align-self:auto;width:auto;max-width:100%;padding:0;border:0;font-size:12px}.pf-list-time-row .pf-project-identity{color:#667085;font-size:12px;font-weight:500}.pf-list-time-row .pf-feed-list-time{grid-column:3;grid-row:1;align-self:start;padding-top:1px}.pf-feed-list-preview{min-width:0}.pf-project-group-events .pf-feed-list-row.pf-no-preview{align-items:center}.pf-project-group-events .pf-feed-list-row.pf-no-preview .pf-feed-list-head{align-items:center}
      @media(max-width:760px){.pf-wrap[data-density="list"] .pf-list-time-row{grid-template-columns:42px minmax(0,1fr) auto}.pf-list-time-row .pf-feed-list-time{grid-column:3;grid-row:1;text-align:right;margin:0}}
      .pf-create-post{white-space:nowrap}
      /* GP-233: Activity from (company and departments) in the Filter menu. */
      .pf-feed-audience-actions{display:flex;align-items:center;gap:2px;flex:none}.pf-feed-audience .pf-shown-options>button[hidden]{display:none}.pf-feed-audience-search{display:flex;align-items:center;gap:8px;margin:0 0 8px;padding:0 10px;border:1px solid #d0d5dd;border-radius:10px;color:#667085}.pf-feed-audience-search:focus-within{border-color:var(--primary,#d93025)}.pf-feed-audience-search input{width:100%;min-width:0;height:36px;border:0;outline:0;background:transparent;font:inherit;font-size:12px}
      @media(max-width:560px){.pf-wrap[data-density="list"] .pf-list-time-row{grid-template-columns:42px minmax(0,1fr) auto;gap:10px}.pf-list-time-row .pf-feed-list-time{grid-column:3;grid-row:1}.pf-wrap[data-density="list"] .pf-list-time-row .pf-feed-list-project{grid-column:auto;grid-row:auto;padding:0;border:0}}
      .pf-overlay{position:fixed;inset:0;z-index:10000;display:grid;place-items:center;padding:20px;background:#1018288c}.fm-ch-modal-backdrop{z-index:10020!important}.fm-ch-popover{z-index:10021!important}.fm-picker-popover{z-index:10021!important}.pf-emoji-widget{position:fixed;z-index:10021;width:300px;max-width:calc(100vw - 16px);max-height:340px;overflow:auto;border:1px solid #d0d5dd;border-radius:10px;background:#fff;box-shadow:0 8px 28px #10182829}.pf-dialog{width:min(590px,100%);max-height:min(90vh,850px);overflow:auto;box-sizing:border-box;border:1px solid #e4e7ec;border-radius:16px;background:#fff;box-shadow:0 24px 70px #1018283d;padding:20px;display:grid;gap:16px;color:#344054}.pf-dialog header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;border-bottom:1px solid #eaecf0;padding-bottom:14px}.pf-dialog header strong{display:block;font-size:20px;color:#182230}.pf-dialog header span{display:block;margin-top:4px;font-size:12px;color:#667085}.pf-dialog header button{border:0;background:none;font-size:26px;line-height:1;color:#667085;cursor:pointer}.pf-dialog-field{display:grid;gap:7px;font-size:12px;font-weight:750}.pf-dialog-field select,.pf-dialog-field textarea{width:100%;box-sizing:border-box;padding:11px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#182230;font:inherit;font-size:14px}.pf-dialog-field textarea{resize:vertical;line-height:1.5}.pf-dialog footer{display:flex;justify-content:flex-end;gap:10px;border-top:1px solid #eaecf0;padding-top:14px}.pf-dialog footer>button:not(.pf-action){border:1px solid #d0d5dd;border-radius:8px;background:#fff;padding:9px 14px;color:#344054;font-weight:700;cursor:pointer}.pf-tag-picker{min-width:0;border:1px solid #eaecf0;border-radius:10px;padding:10px}.pf-tag-picker legend{font-size:12px;font-weight:750}.pf-tag-picker>div{display:flex;flex-wrap:wrap;gap:7px;max-height:128px;overflow:auto}.pf-tag-picker label{display:flex;align-items:center;gap:5px;border-radius:20px;background:#f2f4f7;padding:5px 9px;font-size:12px;cursor:pointer}.pf-dialog-upload{display:inline-flex;align-items:center;gap:7px;justify-self:start;padding:9px 12px;border:1px solid #d0d5dd;border-radius:8px;font-size:12px;font-weight:750;cursor:pointer}.pf-dialog-files{display:flex;flex-wrap:wrap;gap:6px}.pf-dialog-files span,.pf-manual-mentions span{padding:5px 8px;border-radius:15px;background:#eef4ff;color:#2456a8;font-size:11px}.pf-settings-dialog{width:min(640px,100%)}.pf-settings-actions{display:flex;gap:8px}.pf-settings-actions button{border:0;background:none;color:#2456a8;font-size:12px;font-weight:750;cursor:pointer}.pf-settings-types{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;max-height:350px;overflow:auto}.pf-settings-types label{display:flex;align-items:center;gap:8px;padding:7px;border-radius:7px;font-size:12px}.pf-settings-types label:hover{background:#f2f4f7}
      .pf-manual-text{padding:12px 0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;line-height:1.55;color:#344054}.pf-post>.pf-manual-text{padding:4px 18px 14px}.pf-manual-mentions{display:flex;flex-wrap:wrap;gap:5px;margin:0 18px 12px}.pf-manual-images{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;padding:0 18px 16px}.pf-manual-images a{display:block;aspect-ratio:1/1;overflow:hidden;border-radius:7px;background:#f2f4f7}.pf-manual-images img{width:100%;height:100%;object-fit:cover}.pf-manual-images:not(.expanded) [data-feed-extra-image]{display:none}.pf-manual-images button{grid-column:1/-1;justify-self:start;border:0;background:transparent;color:var(--primary-readable,var(--primary,#d93025));padding:5px 0;font:inherit;font-size:12px;font-weight:700;cursor:pointer}.pf-manual-tile .pf-manual-text,.pf-manual-row .pf-manual-text{padding:5px 0}.pf-manual-tile .pf-manual-mentions,.pf-manual-row .pf-manual-mentions{margin:0 0 8px}.pf-manual-tile .pf-manual-images,.pf-manual-row .pf-manual-images{padding:0;grid-template-columns:repeat(3,minmax(0,90px))}.pf-post-scope{display:inline-flex;gap:5px;align-items:center}.pf-post-scope i{font-size:11px}
      .pf-comments{padding:16px 18px 18px;background:#f8fafc}.pf-comments-title{display:flex;align-items:center;gap:7px;margin:0 0 16px;color:#344054;font-size:13px}.pf-comments-title span{padding:2px 7px;border-radius:12px;background:#e9eef5;color:#667085;font-size:11px}.pf-comment{gap:10px;margin:0 0 18px}.pf-comment>.pf-post-avatar{width:34px;height:34px;flex-basis:34px}.pf-comment-head{align-items:baseline}.pf-comment-head strong{color:#182230}.pf-comment [data-comment-content]{display:inline-block;max-width:100%;box-sizing:border-box;padding:10px 13px;margin-top:6px;border-radius:5px 13px 13px 13px;background:#fff;border:1px solid #e4e7ec;line-height:1.5;color:#344054;box-shadow:0 1px 2px #10182808}.pf-comment-actions{gap:12px;margin-top:7px;padding-left:2px}.pf-comment-actions button{font-weight:700}.pf-comment-actions button:hover{text-decoration:underline;color:#2456a8}.pf-comment-compose{display:flex;align-items:flex-start;gap:10px;padding-top:14px;border-top:1px solid #e4e7ec}.pf-comment-compose>.pf-post-avatar{width:34px;height:34px;flex-basis:34px}.pf-comment-compose-body{flex:1;min-width:0}.pf-comment-label textarea{margin:0;min-height:70px;border-radius:11px;line-height:1.45;box-shadow:0 1px 2px #10182808}.pf-comment-label textarea:focus{outline:2px solid #bfd7ff;border-color:#5792e4}.pf-comment-tools{gap:12px}.pf-comment-tools details summary{list-style:none;cursor:pointer}.pf-comment-tools details summary:hover,.pf-comment-attach:hover{color:#2456a8}.pf-comment-attach{font-size:12px;font-weight:700;cursor:pointer}.pf-comment-reply-target{display:flex;justify-content:space-between;align-items:center;margin-bottom:7px;padding:6px 9px;border-radius:7px;background:#eaf1ff;color:#2456a8;font-size:11px;font-weight:700}.pf-comment-reply-target button{border:0;background:none;color:inherit;font-size:16px;cursor:pointer}.pf-post-actions .pf-post-react{flex:1;text-align:center}.pf-post-actions .pf-post-react summary{border-radius:7px;color:#667085;font-size:13px}.pf-post-actions .pf-post-react summary:hover{background:#f2f4f7}.pf-post-actions .pf-post-react summary span{margin-left:5px}.pf-post-stats button:hover{text-decoration:underline}.pf-post-stats [data-post-comments]{display:inline-flex;align-items:center;gap:7px;flex-wrap:wrap;justify-content:flex-end}.pf-comment-people{display:inline-flex;gap:3px}.pf-comment-people .pf-post-avatar{width:24px;height:24px;min-width:24px;flex-basis:24px;border-radius:6px;font-size:10px}
      .pf-post-react>div{visibility:hidden;opacity:0;pointer-events:none;transition:opacity .12s ease}.pf-post-react:hover>div,.pf-post-react:focus-within>div,.pf-post-react.open>div{visibility:visible;opacity:1;pointer-events:auto}.pf-reaction-count{display:inline-flex;margin-right:8px;padding:2px 5px;border-radius:99px;cursor:help}.pf-reaction-count:hover{background:#eef4ff}.pf-comment.pf-comment-reply{margin-left:30px}.pf-comment [data-comment-content].pf-comment-editing{display:block;padding:0;border:0;background:transparent;box-shadow:none;overflow-wrap:normal}.pf-comment-edit-actions button{white-space:nowrap}.pf-comment-edit-actions{display:inline-flex;align-items:center;gap:6px;flex:none;margin-left:auto}.pf-comment-input .pf-comment-edit-actions button{height:26px;border:1px solid #d0d5dd;border-radius:7px;background:#fff;color:#344054;padding:0 10px;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer}.pf-comment-input .pf-comment-edit-actions button[type="submit"]{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}.pf-comment-input .pf-comment-edit-actions button:disabled{opacity:.5;cursor:default}.pf-comment-attachment{display:inline-flex;align-items:center;gap:2px;max-width:180px;margin-right:4px;padding:1px 2px 1px 8px;border-radius:99px;background:#f2f4f7;color:#344054;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:middle}.pf-comment-attachment button{flex:none;width:18px;height:18px;border:0;border-radius:99px;background:transparent;color:#667085;cursor:pointer;padding:0;line-height:1}.pf-comment-attachment button:hover{background:#e4e7ec}.pf-comment-head em{font-style:normal;color:#667085;font-size:11px;font-weight:500}
      .pf-post-react>button{width:100%;border:0;background:none;border-radius:7px;color:#667085;font-size:13px;padding:10px;cursor:pointer}.pf-post-react>button:hover{background:#f2f4f7}.pf-post-react>button span{margin-left:5px}
      .pf-comment-tools>button:not([type="submit"]){border:0;background:none;color:#475467;font-size:12px;font-weight:700;cursor:pointer;padding:5px}.pf-comment-tools>button:not([type="submit"]):hover{color:var(--primary,#d93025)}[data-comment-emoji-picker]:not([hidden]){display:block;max-height:230px;overflow:auto;border:1px solid #e4e7ec;border-radius:10px;background:#fff;padding:8px;box-shadow:0 8px 30px #1018281a}[data-comment-emoji-picker] input{width:100%;box-sizing:border-box;padding:7px;border:1px solid #d0d5dd;border-radius:6px}[data-comment-emoji-picker] .pf-emoji-grid{display:grid;grid-template-columns:repeat(9,1fr);gap:2px}[data-comment-emoji-picker] button{border:0;background:none;font-size:21px;cursor:pointer;padding:4px}.pf-gif-dialog{width:min(580px,92vw)}.pf-gif-grid{height:280px;overflow:auto;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.pf-gif-grid button{border:2px solid transparent;background:#f2f4f7;border-radius:8px;overflow:hidden;padding:0;cursor:pointer}.pf-gif-grid button.selected{border-color:var(--primary,#d93025)}.pf-gif-grid img{display:block;width:100%;height:125px;object-fit:cover}.pf-gif-dialog footer{align-items:center}.pf-gif-dialog footer a{margin-right:auto;font-size:11px;color:#667085}
      .pf-compose-audience{display:flex;align-items:center;gap:4px;font-size:13px;color:#475467}.pf-compose-audience select{appearance:none;border:0;background:transparent;color:#182230;font:inherit;font-weight:750;max-width:260px;cursor:pointer}.pf-compose-audience i{font-size:10px;pointer-events:none}.pf-compose-message{position:relative}.pf-compose-message textarea{display:block;width:100%;box-sizing:border-box;resize:vertical;min-height:150px;padding:12px;border:1px solid #d0d5dd;border-radius:10px;font:inherit;font-size:14px}.pf-mention-menu{position:absolute;left:0;right:0;top:100%;z-index:8;max-height:190px;overflow:auto;border:1px solid #d0d5dd;border-radius:8px;background:#fff;box-shadow:0 12px 30px #1018281f}.pf-mention-menu[hidden]{display:none}.pf-mention-menu button{display:block;width:100%;padding:9px 12px;border:0;background:#fff;text-align:left;cursor:pointer}.pf-mention-menu button:hover{background:#f2f4f7}.pf-dialog-files{gap:10px}.pf-image-preview{position:relative;width:84px;height:84px}.pf-image-preview>button:first-child{width:100%;height:100%;padding:0;border:0;border-radius:8px;overflow:hidden;cursor:zoom-in}.pf-image-preview img{width:100%;height:100%;object-fit:cover}.pf-image-preview>button:last-child{position:absolute;right:-6px;top:-6px;width:22px;height:22px;border:0;border-radius:50%;background:#344054;color:#fff;cursor:pointer}.pf-image-lightbox{position:fixed;inset:0;z-index:10010;display:grid;place-items:center;background:#101828e6;padding:30px}.pf-image-lightbox img{max-width:90vw;max-height:85vh;object-fit:contain}.pf-image-lightbox button{position:absolute;right:25px;top:18px;border:0;background:transparent;color:#fff;font-size:30px;cursor:pointer}
      @media(max-width:760px){.pf-dialog{padding:15px}.pf-settings-types{grid-template-columns:1fr}.pf-comment-tools{gap:8px}.pf-comment-tools>button[type="submit"]{width:100%}}
      @media(max-width:760px){.pf-wrap[data-density="mosaic"] .pf-feed-grid{columns:2}}
      .pf-comment-children{margin:2px 0 13px 42px;padding-left:12px;border-left:2px solid #e4e7ec}.pf-comment-children[hidden]{display:none}.pf-comment-children .pf-comment{margin-left:0}.pf-comment-replies-toggle{margin:0 0 9px 43px;border:0;background:none;color:#2456a8;font-size:11px;font-weight:750;cursor:pointer;padding:2px 0}.pf-comment-replies-toggle:hover{text-decoration:underline}
      .pf-emoji-picker:not([hidden]){display:block;max-height:230px;overflow:auto;border:1px solid #e4e7ec;border-radius:10px;background:#fff;padding:8px;box-shadow:0 8px 30px #1018281a}.pf-emoji-picker input{width:100%;box-sizing:border-box;padding:7px;border:1px solid #d0d5dd;border-radius:6px}.pf-emoji-picker .pf-emoji-grid{display:grid;grid-template-columns:repeat(9,1fr);gap:2px}.pf-emoji-picker button{border:0;background:none;font-size:21px;cursor:pointer;padding:4px}.pf-file-preview{display:flex;align-items:center;gap:7px;border:1px solid #e4e7ec;border-radius:8px;padding:6px 8px;font-size:11px;max-width:100%}.pf-file-preview span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pf-file-preview button{border:0;background:none;cursor:pointer;font-size:16px}
      .pf-manual-gif,.pf-manual-files{padding:0 18px 14px}.pf-manual-files{display:grid;gap:8px}.pf-manual-files a{color:#2456a8;font-size:12px}.pf-manual-tile .pf-manual-gif,.pf-manual-row .pf-manual-gif,.pf-manual-tile .pf-manual-files,.pf-manual-row .pf-manual-files{padding:0 0 9px}
      .pf-comment-tools .pf-compose-tool,.pf-post-compose-tools .pf-compose-tool{width:30px;height:30px;display:inline-flex;align-items:center;justify-content:center;flex:none;border:0;border-radius:8px;background:transparent;color:#667085;font-size:12.5px;cursor:pointer;padding:0}.pf-comment-tools .pf-compose-tool:hover,.pf-post-compose-tools .pf-compose-tool:hover{background:#f2f4f7;color:var(--primary-readable,var(--primary,#d93025))}.pf-gif-icon{font-size:10px;font-weight:800;border:1.5px solid currentColor;border-radius:3px;padding:1px}.pf-post-compose-tools{display:flex;align-items:center;gap:8px}.pf-comment-tools{gap:7px}.pf-comment-input .fm-widget-gif-draft{margin:4px 12px}.pf-composer-gif{position:relative;justify-self:start}
      .pf-wrap[data-density="posts"] .pf-tools{margin-left:auto}
      .pf-comment-input{border:1px solid #d0d5dd;border-radius:15px;background:#fff;overflow:hidden}.pf-comment-input:focus-within{border-color:#5792e4;box-shadow:0 0 0 2px #bfd7ff}.pf-comment-input .pf-comment-label textarea{min-height:102px;border:0;border-radius:0;background:transparent;box-shadow:none;resize:vertical;padding:12px 13px 4px}.pf-comment-input .pf-comment-label textarea:focus{outline:0;border:0}.pf-comment-input .pf-comment-tools{margin:0;padding:2px 7px 7px;flex-wrap:nowrap}.pf-comment-input .pf-comment-tools [data-comment-attachments]{min-width:0;flex:1}.pf-comment-input .pf-comment-send{display:inline-flex;align-items:center;justify-content:center;width:29px;height:29px;flex:none;margin-left:auto;border:0;border-radius:8px;background:transparent;color:var(--primary-readable,var(--primary,#d93025));cursor:pointer}.pf-comment-input .pf-comment-send:disabled{opacity:.4}.pf-comment-input .pf-comment-send:hover:not(:disabled){background:#fff}
      .pf-comment-input{padding:5px 7px 3px}.pf-comment-input>.fm-ch-formatbar{border-bottom:0;padding:0;margin:0 0 2px;flex-wrap:nowrap}
      .pf-comment-input .fm-ch-rich-editor,.pf-comment-input .pf-comment-label textarea{box-sizing:border-box;min-height:44px;max-height:220px;line-height:20px;font-size:13px;padding:2px 0;margin:0;border:0}
      .pf-comment-input .pf-comment-tools{padding:0;margin-top:4px;gap:3px;min-height:26px}.pf-comment-input .pf-comment-tools .pf-compose-tool,.pf-comment-input .pf-comment-send,.pf-comment-input .fm-ch-more-actions{width:26px;height:26px;padding:3px}
      .pf-comment-input .pf-comment-tools>[hidden],.pf-post-compose-tools>[hidden]{display:none!important}
      .pf-comment-input .fm-ch-more-actions,.pf-post-compose-tools .fm-ch-more-actions{border:0;background:transparent;color:#667085;cursor:pointer}
      .pf-comment-input>.fm-ch-formatbar{font-size:13px;line-height:1.45;color:#667085}.pf-comment-input>.fm-ch-formatbar button{border:0;background:transparent;box-shadow:none;color:#667085}.pf-compose-message .pf-post-formatbar{flex-wrap:nowrap;padding:6px 0;margin:0 9px;border-bottom:1px solid #eaecf0}.pf-compose-message .pf-post-formatbar>button{min-width:28px;height:28px;font:inherit;font-size:13px;border:0;border-radius:6px;background:transparent;color:#667085}

      .pf-post-list-line{padding-left:15px}.pf-manual-text blockquote{display:inline-block;margin:2px 0;padding:1px 0 1px 10px;border-left:3px solid #cbd5e1;color:#667085}.pf-manual-text a{color:#2456a8;text-decoration:underline}
      .pf-list-controls{flex-wrap:nowrap;color:#667085;font-size:12px}.pf-list-segment{display:flex;align-items:center;padding:3px;border:1px solid #d0d5dd;border-radius:10px;background:#fff}.pf-list-segment button{border:0;border-radius:7px;background:transparent;color:#344054;padding:7px 12px;font:inherit;font-size:12px;cursor:pointer}.pf-list-segment button.active{background:#eaecf0;color:#101828;font-weight:850}[data-feed-open-photo],[data-feed-open-entry]{cursor:pointer}.pf-wrap[data-density="list"] .pf-feed-list-row:is([data-feed-open-photo],[data-feed-open-entry]):hover{background:#f9fafb}
      .pf-compose-author{display:flex;align-items:center;gap:10px}.pf-compose-author .pf-post-avatar{width:40px;height:40px;flex:0 0 40px;border-radius:50%;object-fit:cover}.pf-compose-message{border:1px solid #d0d5dd;border-radius:12px;overflow:visible;background:#fff}.pf-compose-message:focus-within{border-color:#5792e4;box-shadow:0 0 0 2px #bfd7ff}.pf-post-formatbar{display:flex;align-items:center;gap:3px;flex-wrap:wrap;margin:0 9px;padding:6px 0;border-bottom:1px solid #eaecf0}.pf-post-formatbar button{min-width:28px;height:28px;border:0;border-radius:6px;background:transparent;color:#667085;font:inherit;font-size:13px;cursor:pointer}.pf-post-formatbar button:hover{background:#f2f4f7;color:#344054}.pf-compose-message [data-feed-compose-text]{min-height:300px;max-height:55vh;overflow-y:auto;margin:0;width:100%;box-sizing:border-box;padding:12px;border:0;border-radius:0;outline:0;resize:vertical;white-space:pre-wrap;overflow-wrap:anywhere}.pf-compose-message [data-feed-compose-text]:empty:before{content:attr(data-placeholder);color:#98a2b3;pointer-events:none}.pf-post-compose-bottom{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px 10px}.pf-post-compose-bottom .pf-action{min-width:64px}.pf-image-lightbox{background:#101828ba;backdrop-filter:blur(4px)}.pf-image-lightbox-panel{width:min(900px,94vw);max-height:92vh;display:flex;flex-direction:column;overflow:hidden;border-radius:15px;background:#fff;box-shadow:0 25px 65px #10182855}.pf-image-lightbox-panel header{display:flex;align-items:center;justify-content:space-between;gap:15px;padding:10px 15px;border-bottom:1px solid #e4e7ec}.pf-image-lightbox-panel header strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#344054;font-size:13px}.pf-image-lightbox-panel header button{position:static;width:34px;height:34px;flex:none;border-radius:8px;color:#344054;font-size:24px}.pf-image-lightbox-panel img{display:block;max-width:100%;max-height:calc(92vh - 57px);margin:auto;padding:12px;box-sizing:border-box;object-fit:contain}
      .pf-compose-audience{display:inline-flex;justify-self:start;max-width:100%}.pf-compose-audience-picker{display:inline-flex;align-items:center;gap:6px;position:relative;max-width:100%;color:#182230;font-weight:750}.pf-compose-audience-picker select{position:absolute;inset:0;width:100%;height:100%;max-width:none;opacity:0;cursor:pointer}.pf-compose-audience-picker i{font-size:10px;pointer-events:none}
      .pf-comment-reactions{display:flex;gap:5px;flex-wrap:wrap;margin-top:7px}.pf-comment-reactions button{border:1px solid #dce5f0;border-radius:999px;background:#fff;padding:2px 7px;color:#344054;font-size:11px;cursor:pointer}.pf-comment-reactions button:hover{background:#eef4ff;border-color:#b8c8ed}.pf-comment-actions .pf-comment-react{position:relative;display:inline-flex;align-items:center}.pf-comment-react>div{position:absolute;left:0;bottom:100%;z-index:12;display:flex;gap:2px;padding:6px;border:1px solid #e4e7ec;border-radius:20px;background:#fff;box-shadow:0 4px 20px #10182820;visibility:hidden;opacity:0;pointer-events:none;transition:opacity .12s ease}.pf-comment-react:hover>div,.pf-comment-react:focus-within>div,.pf-comment-react.open>div{visibility:visible;opacity:1;pointer-events:auto}.pf-comment-actions .pf-comment-react>div button{font-size:20px;padding:3px 5px}
      .pf-compose-author-copy{display:grid;gap:3px;min-width:0}.pf-compose-author-copy>strong{color:#182230;font-size:13px}.pf-dialog [data-feed-compose-dictation-mount]:empty,.pf-dialog [data-feed-compose-audio-mount]:empty,.pf-dialog-files:empty{display:none}
      .pf-image-lightbox{background:#101828ba;backdrop-filter:blur(4px)}.pf-image-lightbox-panel header button{position:static;width:34px;height:34px;flex:none;border-radius:8px;color:#344054;font-size:24px}
      .pf-post-image-viewer{z-index:10015}.pf-post-image-stage{display:flex;align-items:center;justify-content:center;min-height:160px;min-width:0}.pf-post-image-stage img{max-width:calc(100% - 96px);max-height:calc(92vh - 70px)}.pf-post-image-stage button{position:static;flex:0 0 48px;height:64px;border:0;background:transparent;color:#344054;font-size:42px;cursor:pointer}.pf-post-image-stage button:hover{background:#f2f4f7}.pf-post-image-stage button[hidden]{visibility:hidden}
      @media(max-width:760px){.pf-wrap[data-density="posts"] .pf-toolbar{flex-wrap:wrap}.pf-wrap[data-density="posts"] .pf-tools{flex:1 1 100%;justify-content:flex-end;flex-wrap:wrap}.pf-list-controls{width:auto;order:0}.pf-list-segment button{padding:6px 9px}}
      @media(max-width:760px){
        .pf-wrap[data-mobile-grid=dense]>.pf-toolbar{margin:0!important;padding:8px 10px!important;gap:8px;background:#fff;border-bottom:1px solid #eaecf0}
        .pf-wrap[data-mobile-grid=dense] .pf-title{display:none}
        .pf-wrap[data-mobile-grid=dense] .pf-tools{gap:6px}
        .pf-wrap[data-mobile-grid=dense] .pf-search input{height:36px;font-size:13px;background:#f8fafc}
        .pf-wrap[data-mobile-grid=dense] .pf-toolbar-action{height:36px;width:38px;padding:0;justify-content:center;flex:none}
        .pf-wrap[data-mobile-grid=dense] .pf-upload{flex:none;width:38px;height:36px;padding:0;justify-content:center;font-size:0;border:0;background:var(--primary,#d93025);color:var(--on-primary,#fff)}.pf-wrap[data-mobile-grid=dense] .pf-upload{gap:0}.pf-wrap[data-mobile-grid=dense] .pf-upload i{font-size:15px}
        .pf-wrap[data-mobile-grid=dense] .pf-scroll{padding:0 0 16px}
        .pf-wrap[data-mobile-grid=dense] .pf-day{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;margin:0}
        .pf-wrap[data-mobile-grid=dense] .pf-day-heading{grid-column:1;position:sticky;top:0;z-index:3;align-self:stretch;margin:0;padding:9px 12px 7px;background:rgba(255,255,255,.96)}
        .pf-wrap[data-mobile-grid=dense] .pf-day-title{font-size:12px!important;font-weight:800!important;color:#101828!important}
        .pf-wrap[data-mobile-grid=dense] .pf-day-summary{display:none}
        .pf-wrap[data-mobile-grid=dense] .pf-day>.pf-group{display:contents}
        .pf-wrap[data-mobile-grid=dense] .pf-group-head{grid-column:1 / -1;flex-direction:row!important;align-items:center;justify-content:flex-end;gap:5px;min-width:0;padding:7px 12px;border:0;background:rgba(255,255,255,.96);color:#98a2b3;font-size:11px;white-space:nowrap}
        .pf-wrap[data-mobile-grid=dense] .pf-day-heading+.pf-group>.pf-group-head{grid-column:2;position:sticky;top:0;z-index:3;align-self:stretch;padding-left:0}
        .pf-wrap[data-mobile-grid=dense] .pf-group-head>div:first-child{display:flex;flex:0 1 auto;min-width:0;overflow:hidden}
        .pf-wrap[data-mobile-grid=dense] .pf-group-head :is(.pf-project-link,strong){display:none}
        .pf-wrap[data-mobile-grid=dense] .pf-group-head>div:first-child>span{min-width:0;margin:0;overflow:hidden;text-overflow:ellipsis;font-size:11px;color:#667085}
        .pf-wrap[data-mobile-grid=dense] .pf-uploaders{flex:0 1 auto;min-width:0;max-width:none;overflow:hidden;text-overflow:ellipsis;font-size:11px;color:#98a2b3;text-align:right}
        .pf-wrap[data-mobile-grid=dense] .pf-uploaders::before{content:'·';margin-right:5px}.pf-wrap[data-mobile-grid=dense] .pf-uploaders>i{display:none}
        .pf-wrap[data-mobile-grid=dense] .pf-uploaders .pf-user-link{font-size:11px;font-weight:600;color:#98a2b3}
        .pf-wrap[data-mobile-grid=dense] .pf-uploaders :is(span,button){display:inline;margin:0;font-size:11px;line-height:1.3}
        .pf-wrap[data-mobile-grid=dense] .pf-grid{grid-column:1 / -1;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:2px!important;padding:0!important;margin-bottom:2px}
        .pf-wrap[data-mobile-grid=dense] .pf-thumb{border:0;border-radius:0;-webkit-tap-highlight-color:transparent;-webkit-touch-callout:none}
        .pf-wrap[data-mobile-grid=dense] .pf-thumb:hover img,.pf-wrap[data-mobile-grid=dense] .pf-thumb:hover video{transform:none}
        .pf-wrap[data-mobile-grid=dense] .pf-thumb:active{filter:brightness(.92)}
        .pf-wrap[data-mobile-grid=dense] .pf-thumb.selected{outline:3px solid var(--primary,#d93025);outline-offset:-3px;box-shadow:none}
        .pf-wrap[data-mobile-grid=dense] .pf-select{top:6px;left:6px;width:22px;height:22px;border-radius:999px}
        .pf-wrap[data-mobile-grid=dense] .pf-thumb-meta{display:none}
        .pf-wrap[data-mobile-grid=dense] .pf-video-badge{right:5px;bottom:5px;width:24px;height:24px;font-size:9px}
        .pf-wrap[data-mobile-grid=dense] .pf-empty{margin:40px auto;padding:0 24px}
        .pf-wrap[data-mobile-grid=dense] .pf-shown-menu{position:fixed!important;left:0!important;right:0!important;top:auto!important;bottom:0!important;width:auto!important;max-height:72vh!important;border:0;border-radius:18px 18px 0 0!important;padding:6px 6px calc(10px + env(safe-area-inset-bottom,0px))!important;box-shadow:0 0 0 100vmax rgba(15,23,42,.32),0 -12px 40px rgba(16,24,40,.2)!important;animation:pfSheetUp .24s cubic-bezier(.2,.8,.2,1)}
        .pf-wrap[data-mobile-grid=dense]>.pf-toolbar.pf-menu-open{z-index:50}
        .pf-wrap[data-mobile-grid=dense] .pf-shown-menu::before{content:'';display:block;width:36px;height:4px;margin:4px auto 2px;border-radius:2px;background:#d0d5dd}
        .pf-gallery-host:has(>.pf-wrap[data-mobile-grid=dense]) .pf-seldock{bottom:calc(10px + env(safe-area-inset-bottom,0px))}
      }
      /* Shared project gallery header: Photos and Docs use one search surface. */
      @media(max-width:760px){
        .pf-gallery-host .pf-toolbar .pf-upload{gap:0;flex:none;width:38px;height:36px;padding:0;justify-content:center;font-size:0}.pf-gallery-host .pf-toolbar .pf-upload i{font-size:15px}
        .pf-gallery-host .pf-toolbar .pf-title{display:flex;flex:0 0 32px;min-width:32px;gap:0}
        .pf-gallery-host .pf-toolbar .pf-title>div{display:none}
        .pf-gallery-host .pf-toolbar .pf-title>i{width:32px;height:32px;border-radius:9px;font-size:14px;flex:none}
        .pf-gallery-host .pf-toolbar .pf-tools{position:relative!important;flex:1 1 auto;min-width:0;flex-wrap:nowrap;gap:6px}
        .pf-gallery-host .pf-toolbar .pf-search{order:0;flex:1 1 0;width:auto;min-width:36px;max-width:none;margin-right:auto}
        .pf-gallery-host .pf-toolbar .pf-search input{box-sizing:border-box;height:36px;border:1px solid #d0d5dd;border-radius:10px;padding:0 12px 0 34px;background:#f8fafc;color:#101828;font-size:16px;cursor:text}
        .pf-gallery-host .pf-toolbar .pf-search input::placeholder{color:#98a2b3}
        .pf-gallery-host .pf-toolbar .pf-search i{left:11px;pointer-events:none}
        .pf-gallery-host .pf-toolbar .pf-search:focus-within{position:absolute;left:0;right:0;top:50%;z-index:5;width:auto;transform:translateY(-50%);animation:pf-gallery-search-open .24s cubic-bezier(.2,.8,.2,1)}
        .pf-gallery-host .pf-toolbar .pf-search:focus-within input{background:#fff;box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.12),0 8px 22px rgba(16,24,40,.12)}
      }
      @keyframes pf-gallery-search-open{from{opacity:.7}to{opacity:1}}
      @media(prefers-reduced-motion:reduce){.pf-gallery-host .pf-search:focus-within{animation:none}}
      @media(min-width:560px) and (max-width:760px){.pf-wrap[data-mobile-grid=dense] .pf-grid{grid-template-columns:repeat(4,minmax(0,1fr))!important}}
      @keyframes pfSheetUp{from{opacity:0;transform:translateY(28px)}}
      @media(prefers-reduced-motion:reduce){.pf-wrap[data-mobile-grid=dense] .pf-shown-menu{animation:none}}
      @media(prefers-reduced-motion:reduce){.pf-note-toggle .pf-note-preview,.pf-note-toggle i,.pf-note-expanded{transition:none}}
    `);
    // Feed page on a phone only (data-pf-page="feed" is never set on the project gallery).
    injectCSS('photos_feed_page_mobile', `
      @media(max-width:820px){
        .pf-wrap[data-pf-page="feed"][data-density] .pf-title{display:none}
        .pf-wrap[data-pf-page="feed"][data-density]>.pf-toolbar{flex-direction:row;flex-wrap:nowrap;align-items:center;gap:8px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-tools{flex:1 1 auto;width:auto;min-width:0;flex-wrap:nowrap;justify-content:flex-end;gap:8px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-density{display:flex;flex:0 0 auto;height:40px;border-radius:12px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-density button{width:44px;height:100%;font-size:14px;transition:background-color .18s ease,color .18s ease}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-wrap{flex:0 0 auto}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-wrap .pf-toolbar-action{width:40px;height:40px;padding:0;justify-content:center;border-radius:12px;font-size:14px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-wrap .pf-toolbar-action span{display:none}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-create-post{min-height:40px;border-radius:12px;flex:0 0 auto}
        /* Phones: a thin "Write a post" field fills the toolbar left of the view and shown buttons (the Posts view is not offered). */
        .pf-wrap[data-pf-page="feed"] .pf-mobile-post{display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;height:40px;margin:0 auto 0 0;padding:0 12px 0 5px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:12px;background:#fff;color:#667085;font:inherit;font-size:14px;text-align:left;cursor:text;-webkit-tap-highlight-color:transparent}
        .pf-wrap[data-pf-page="feed"] .pf-mobile-post:active{background:#f9fafb}
        .pf-wrap[data-pf-page="feed"] .pf-mobile-post .pf-post-avatar{width:28px;height:28px;flex:0 0 28px;font-size:12px}
        .pf-wrap[data-pf-page="feed"] .pf-mobile-post>span:not(.pf-post-avatar){flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        /* The post composer on a phone opens where the field is and grows downward over a dimmed feed. */
        .pf-wrap[data-pf-page="feed"] .pf-overlay:has(>[data-feed-compose]){padding:var(--pf-compose-top,0px) 8px 0;place-items:start stretch;align-content:start}
        .pf-wrap[data-pf-page="feed"] .pf-overlay.pf-compose-enter:has(>[data-feed-compose]){animation:pfFeedComposeDim .2s ease}
        .pf-wrap[data-pf-page="feed"] .pf-overlay.pf-compose-enter>.pf-dialog[data-feed-compose]{animation:pfFeedComposeDown .26s cubic-bezier(.2,.8,.2,1)}
        .pf-wrap[data-pf-page="feed"] .pf-dialog[data-feed-compose]{width:100%;max-height:calc(100dvh - var(--pf-compose-top,0px) - 8px);border:0;border-radius:14px;box-shadow:0 18px 50px rgba(16,24,40,.28);padding:0 12px 12px;gap:10px;align-content:start}
        .pf-wrap[data-pf-page="feed"] .pf-dialog[data-feed-compose] header{position:sticky;top:0;z-index:2;align-items:center;margin:0 -12px;padding:4px 4px 4px 14px;background:#fff}
        .pf-wrap[data-pf-page="feed"] .pf-dialog[data-feed-compose] header strong{font-size:16px}
        .pf-wrap[data-pf-page="feed"] .pf-dialog[data-feed-compose] header button{width:40px;height:40px;border-radius:999px;background:#f2f4f7;font-size:22px;color:#344054}
        .pf-wrap[data-pf-page="feed"] .pf-dialog[data-feed-compose] .pf-compose-message{display:flex;flex-direction:column;min-height:0}
        .pf-wrap[data-pf-page="feed"] .pf-dialog[data-feed-compose] [data-feed-compose-editor-mount]{flex:1 1 auto;min-height:120px}
        .pf-wrap[data-pf-page="feed"] .pf-dialog[data-feed-compose] [data-feed-compose-editor-mount]>*{min-height:120px;max-height:40dvh;font-size:16px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-menu.pf-sheet-enter{animation:pfFeedSheetUp .26s cubic-bezier(.2,.8,.2,1)}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-menu{position:fixed;left:0;right:0;bottom:0;top:auto;width:auto;max-width:none;max-height:78vh;overflow:auto;overscroll-behavior:contain;box-sizing:border-box;z-index:2147483000;border:0;border-radius:20px 20px 0 0;padding:6px 10px calc(14px + env(safe-area-inset-bottom,0px));background:#fff;box-shadow:0 0 0 100vmax rgba(15,23,42,.34),0 -14px 40px rgba(16,24,40,.22)}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-menu::before{content:'';display:block;width:38px;height:4px;margin:4px auto 8px;border-radius:2px;background:#d0d5dd}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-menu{display:flex;flex-direction:column;padding-bottom:0}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-head{padding:4px 6px 8px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-head strong{font-size:17px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-head button{width:40px;height:40px;border-radius:999px}
        /* What is shown, on a phone: a plain list (icon, name, a round check on the right), no tinted or bordered rows. */
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-options{grid-template-columns:1fr;gap:0;padding:0 2px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-options>button{position:relative;height:52px;grid-template-columns:22px minmax(0,1fr) 24px;gap:14px;font-size:15px;font-weight:600;color:#344054;border:0;border-radius:10px;background:transparent;padding:0 8px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-options>button+button::before{content:'';position:absolute;top:0;left:44px;right:8px;height:1px;background:#f2f4f7}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-options>button>i{color:#667085;font-size:15px;text-align:center}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-options>button.active{border:0;background:transparent;color:#101828}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-options>button:active{background:#f9fafb}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-options .pf-shown-check{order:3;width:22px;height:22px;border:1.5px solid #d0d5dd;border-radius:50%;justify-self:end}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-options .pf-shown-check i{font-size:10px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-options>button.active .pf-shown-check{border-color:#344054;background:#344054}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-foot{position:sticky;bottom:0;display:grid;grid-template-columns:1fr 2fr;gap:10px;margin:8px -10px 0;padding:10px 12px calc(12px + env(safe-area-inset-bottom,0px));background:#fff;border-top:1px solid #f2f4f7}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-foot button{height:46px;border-radius:12px;font:inherit;font-size:15px;font-weight:700;cursor:pointer}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-reset{border:1px solid #d0d5dd;background:#fff;color:#344054}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-reset:disabled{color:#98a2b3;cursor:default}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-done{border:0;background:var(--primary,#d93025);color:var(--on-primary,#fff)}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-sort{padding:2px 10px 10px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-sort .pf-list-segment{display:grid;grid-template-columns:1fr 1fr;gap:4px;border-radius:12px}
        .pf-wrap[data-pf-page="feed"][data-density] .pf-shown-sort .pf-list-segment button{min-height:40px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:14px;border-radius:9px;transition:background-color .18s ease,color .18s ease}
        /* Mobile Tiles: every entry occupies one of two columns, including text and odd photo counts. */
        .pf-wrap[data-pf-page="feed"][data-density="large"] .pf-feed-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
        .pf-wrap[data-pf-page="feed"][data-density="large"] .pf-feed-activity{grid-column:auto;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto 1fr auto;align-items:start;gap:10px;min-height:180px;padding:12px;border-radius:12px}
        .pf-wrap[data-pf-page="feed"][data-density="large"] .pf-feed-activity>.pf-actor-avatar{grid-row:auto;width:36px;height:36px;flex-basis:36px;font-size:14px}
        .pf-wrap[data-pf-page="feed"][data-density="large"] .pf-feed-activity .pf-actor-badge{width:17px;height:17px;font-size:8px;right:-4px;bottom:-4px}
        .pf-wrap[data-pf-page="feed"][data-density="large"] .pf-feed-activity-copy{display:grid;gap:2px;min-width:0}
        .pf-wrap[data-pf-page="feed"][data-density="large"] .pf-feed-activity-copy>strong{font-size:13px;line-height:1.4;font-weight:650;color:#101828;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
        .pf-wrap[data-pf-page="feed"][data-density="large"] .pf-feed-activity>time{grid-column:1;font-size:11px;color:#667085;white-space:normal}
        .pf-wrap[data-pf-page="feed"][data-density="large"] .pf-feed-note-card .pf-note,.pf-wrap[data-pf-page="feed"][data-density="large"] .pf-manual-tile .pf-manual-text{font-size:13.5px}
        .pf-wrap[data-pf-page="feed"][data-density="large"] .pf-manual-tile .pf-manual-images{grid-template-columns:repeat(3,minmax(0,1fr))}
        .pf-wrap[data-pf-page="feed"][data-density="list"] .pf-list-time-row .pf-project-identity{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}
      }
      /* GP-519: a tile (Mosaic, Small and Large tiles) is mostly picture with a short caption: who and when, then the
         customer and the address, like a My Projects tile without its pills. An entry with no picture is a plain card:
         its icon and what happened on top, the same caption pinned to the bottom (no empty picture slot). */
      .pf-wrap .pf-feed-grid>.pf-tile{display:flex;flex-direction:column;min-width:0;padding:0;gap:0;border:1px solid #eaecf0;border-radius:12px;background:#fff;overflow:hidden;box-shadow:0 1px 2px rgba(16,24,40,.04);transition:transform .2s ease,box-shadow .2s ease}
      .pf-wrap .pf-feed-grid>.pf-tile:hover{transform:translateY(-2px);box-shadow:0 12px 28px rgba(16,24,40,.10)}
      .pf-wrap .pf-feed-grid>.pf-tile>.pf-thumb,.pf-wrap .pf-feed-grid>.pf-tile>.pf-document-preview{display:block;flex:none;width:100%;aspect-ratio:4/3;max-height:none;margin:0;border:0;border-radius:0;transform:none}
      .pf-tile-head{display:flex;align-items:flex-start;gap:10px;min-width:0;padding:12px 12px 2px}
      .pf-tile-head>.pf-tile-what{flex:1;padding-top:5px}
      .pf-wrap .pf-feed-grid>.pf-tile:is(.pf-tile-event,.pf-tile-note)>.pf-tile-caption{margin-top:auto;padding-top:10px}
      .pf-tile-icon{flex:none;width:30px;height:30px;display:grid;place-items:center;border-radius:9px;background:rgba(var(--primary-rgb,217,48,37),.09);color:var(--primary-readable,var(--primary,#d93025));font-size:13px}
      .pf-tile-note .pf-tile-icon{background:#fef0c7;color:#b54708}
      .pf-tile-what{margin:0;min-width:0;max-width:100%;color:#182230;font-size:13px;font-weight:650;line-height:1.38;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
      .pf-tile-note .pf-tile-what{font-weight:500;color:#344054;white-space:pre-wrap;-webkit-line-clamp:4}
      .pf-tile .pf-document-icon{gap:8px;padding:12px;box-sizing:border-box}
      .pf-tile .pf-document-icon i{font-size:30px}
      .pf-tile .pf-document-name{max-width:100%;color:#344054;font-size:12px;font-weight:650;line-height:1.3;text-align:center;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
      .pf-tile-caption{display:flex;flex-direction:column;gap:4px;min-width:0;padding:8px 10px 10px}
      .pf-tile .pf-tile-actor{display:flex;align-items:center;gap:6px;min-width:0;margin:0;color:#667085;font-size:11.5px;line-height:1.3}
      .pf-tile .pf-tile-actor .pf-actor-avatar{width:18px;height:18px;flex:0 0 18px;font-size:9px;margin:0}
      .pf-tile .pf-tile-actor .pf-actor-avatar.pf-actor-system{font-size:8px}
      .pf-tile .pf-tile-actor .pf-actor-badge{display:none}
      .pf-tile .pf-tile-actor strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#344054;font-weight:650}
      .pf-tile .pf-tile-actor time{display:block;flex:none;margin-left:auto;white-space:nowrap;color:#98a2b3}
      .pf-tile-where{display:flex;flex-direction:column;gap:1px;width:100%;min-width:0;margin:0;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left}
      button.pf-tile-where{cursor:pointer}
      .pf-tile-customer{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#101828;font-size:13px;font-weight:800;line-height:1.3}
      .pf-tile-address{display:flex;align-items:center;gap:5px;min-width:0;color:#667085;font-size:11.5px;line-height:1.3}
      .pf-tile-address i{flex:none;width:10px;color:#98a2b3;font-size:10px;text-align:center}
      .pf-tile-address span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      button.pf-tile-where:hover .pf-tile-customer,button.pf-tile-where:focus-visible .pf-tile-customer{color:var(--primary-readable,var(--primary,#d93025))}
      .pf-wrap[data-density="small"] .pf-feed-grid>.pf-tile>:is(.pf-thumb,.pf-document-preview){aspect-ratio:1/1}
      .pf-wrap[data-density="small"] .pf-tile-head{flex-direction:column;gap:7px;padding:9px 9px 2px}
      .pf-wrap[data-density="small"] .pf-tile-head>.pf-tile-what{padding-top:0}
      .pf-wrap[data-density="small"] .pf-tile-icon{width:24px;height:24px;border-radius:7px;font-size:11px}
      .pf-wrap[data-density="small"] .pf-tile-what{font-size:11.5px;-webkit-line-clamp:4}
      .pf-wrap[data-density="small"] .pf-tile-caption{gap:3px;padding:6px 8px 8px}
      .pf-wrap[data-density="small"] .pf-tile .pf-tile-actor{gap:5px;font-size:10.5px}
      .pf-wrap[data-density="small"] .pf-tile .pf-tile-actor .pf-actor-avatar{width:15px;height:15px;flex-basis:15px;font-size:8px}
      .pf-wrap[data-density="small"] .pf-tile-customer{font-size:11.5px}
      .pf-wrap[data-density="small"] .pf-tile-address{gap:4px;font-size:10.5px}
      .pf-wrap[data-density="small"] .pf-tile-address i{width:8px;font-size:9px}
      .pf-wrap[data-density="small"] .pf-tile .pf-document-icon i{font-size:22px}
      .pf-wrap[data-density="small"] .pf-tile .pf-document-name{font-size:11px}
      .pf-wrap[data-density="large"] .pf-tile-caption{padding:10px 12px 12px}
      .pf-wrap[data-density="large"] .pf-tile-head{padding:14px 14px 2px;gap:12px}
      .pf-wrap[data-density="large"] .pf-tile-icon{width:34px;height:34px;font-size:14px}
      .pf-wrap[data-density="large"] .pf-tile-head>.pf-tile-what{font-size:14px;padding-top:6px}
      .pf-wrap[data-density="large"] .pf-tile-customer{font-size:14px}
      .pf-wrap[data-density="large"] .pf-tile-address,.pf-wrap[data-density="large"] .pf-tile .pf-tile-actor{font-size:12px}
      .pf-wrap[data-density="large"] .pf-tile .pf-tile-actor .pf-actor-avatar{width:20px;height:20px;flex-basis:20px}
      .pf-wrap[data-density="mosaic"] .pf-feed-grid>.pf-tile:hover{transform:none}
      .pf-wrap[data-density="mosaic"] .pf-feed-grid>.pf-tile:is(.pf-tile-event,.pf-tile-note)>.pf-tile-caption{padding-top:6px}
      .pf-wrap[data-density="mosaic"] .pf-feed-grid>.pf-feed-media-card>.pf-thumb{aspect-ratio:4/5}
      .pf-wrap[data-density="mosaic"] .pf-feed-grid>.pf-feed-media-card:nth-child(3n+2)>.pf-thumb{aspect-ratio:4/3}
      .pf-wrap[data-density="mosaic"] .pf-feed-grid>.pf-feed-media-card:nth-child(5n+3)>.pf-thumb{aspect-ratio:1/1}
      @media(max-width:820px){.pf-wrap .pf-feed-grid>.pf-tile:hover{transform:none;box-shadow:0 1px 2px rgba(16,24,40,.04)}.pf-wrap .pf-tile-caption{padding:8px 9px 9px}.pf-wrap .pf-tile-customer{font-size:13px}.pf-wrap .pf-tile-head,.pf-wrap[data-density] .pf-tile-head{flex-direction:column;gap:8px;padding:10px 10px 2px}.pf-wrap .pf-tile-head>.pf-tile-what,.pf-wrap[data-density] .pf-tile-head>.pf-tile-what{padding-top:0;font-size:13px;-webkit-line-clamp:4}.pf-wrap[data-density] .pf-tile-icon{width:28px;height:28px;font-size:12px}}
      /* GP-519: presets along the top of the Shown menu, then Customize; while customizing, a bar says which preset the boxes set. */
      .pf-presets{display:grid;gap:8px;padding:0 10px 12px;margin:0 0 10px;border-bottom:1px solid #f2f4f7}
      .pf-preset-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
      .pf-preset{display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 13px;border:1px solid #e4e7ec;border-radius:999px;background:#fff;color:#344054;font:inherit;font-size:12.5px;font-weight:650;white-space:nowrap;cursor:pointer;transition:background-color .16s ease,border-color .16s ease,color .16s ease}
      .pf-preset i{font-size:12px;color:#98a2b3;transition:color .16s ease}
      .pf-preset:hover{border-color:#d0d5dd;background:#f9fafb}
      .pf-preset.active{border-color:rgba(var(--primary-rgb,217,48,37),.45);background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary-readable,var(--primary,#d93025))}
      .pf-preset.active i{color:inherit}
      .pf-presets-editing .pf-preset.active{box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.14)}
      .pf-preset-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px;padding-left:2px;color:#667085;font-size:11.5px;font-weight:700}
      .pf-preset-customize{display:inline-flex;align-items:center;gap:6px;height:28px;margin-right:-4px;padding:0 8px;border:0;border-radius:9px;background:transparent;color:#667085;font:inherit;font-size:12px;font-weight:650;white-space:nowrap;cursor:pointer}
      .pf-preset-customize i{font-size:10px}
      .pf-preset-customize:hover{background:#f2f4f7;color:#344054}
      .pf-preset-edit{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:36px;padding:4px 4px 4px 12px;border-radius:10px;background:rgba(var(--primary-rgb,217,48,37),.07);color:#344054;font-size:12px;font-weight:650}
      .pf-preset-edit>span:first-child{display:inline-flex;align-items:center;gap:7px;min-width:0}
      .pf-preset-edit>span:first-child i{font-size:10px;color:var(--primary-readable,var(--primary,#d93025))}
      .pf-preset-edit-actions{display:inline-flex;align-items:center;gap:4px;flex:none}
      .pf-preset-edit-actions button{height:28px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:#475467;font:inherit;font-size:12px;font-weight:700;cursor:pointer}
      .pf-preset-edit-actions button:hover{background:rgba(255,255,255,.7)}
      .pf-preset-edit-actions .pf-preset-done{background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .pf-preset-edit-actions .pf-preset-done:hover{background:var(--primary,#d93025);filter:brightness(.95)}
      @media(max-width:820px){.pf-presets{padding:0 4px 12px}.pf-preset-row{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;margin:0 -4px;padding:2px 4px}.pf-preset-row::-webkit-scrollbar{display:none}.pf-preset{height:38px;font-size:14px}.pf-preset-head{font-size:13px}.pf-preset-customize{height:34px;font-size:13px}.pf-preset-edit{font-size:13px}.pf-preset-edit-actions button{height:32px;font-size:13px}}
      .pf-actor-avatar.pf-actor-system{background:#eef2f6;color:#475467}
      @keyframes pfFeedSheetUp{from{opacity:0;transform:translateY(32px)}}
      @keyframes pfFeedComposeDown{from{clip-path:inset(0 0 calc(100% - 40px) 0 round 12px)}to{clip-path:inset(0 0 0 0 round 14px)}}@keyframes pfFeedComposeDim{from{background:transparent}}
      @media(prefers-reduced-motion:reduce){.pf-wrap[data-pf-page="feed"][data-density] .pf-shown-menu{animation:none!important}}
    `);
  }
  async function load(options = {}){
    if (state.loading) return;
    const oid = orgId();
    if (!oid || !window.PlatformAPI?.projects?.list) return;
    const previousVisible=state.loaded ? state.visible : PAGE_SIZE;
    state.loading = true;
    render();
    try {
      await loadBranchProjectConfig();
      const catalog = await window.ChannelsAPI.feed.catalog(oid,state.departmentId||'');
      state.departmentContext=catalog.department_context||{};
      state.views = FEED_VIEW_ORDER.filter((view) => (catalog.views || []).includes(view));
      state.canComment = catalog.can_comment;
      state.canReact = catalog.can_react;
      state.canPost = catalog.can_post === true;
      state.canManagePostSettings = catalog.can_manage_post_settings === true;
      state.canManageFeed = catalog.can_manage_feed === true;
      state.canViewAllDepartments = catalog.can_view_all_departments === true;
      state.postDepartments = Array.isArray(catalog.post_departments) ? catalog.post_departments : (catalog.departments || []);
      state.manualPosts = Array.isArray(catalog.manual_posts) ? catalog.manual_posts : [];
      state.departments = Array.isArray(catalog.departments) ? catalog.departments : [];
      state.userDepartments = objectValue(catalog.user_departments);
      state.memberDepartmentIds = Array.isArray(catalog.member_department_ids) ? catalog.member_department_ids : [];
      state.postSettings = objectValue(catalog.post_settings);
      state.activityOptions = Array.isArray(catalog.activity_options) ? catalog.activity_options : [];
      state.feedHidden = readFeedHidden();
      for (const manual of state.manualPosts) {
        const current=postState(`manual:${manual.id}`);
        current.root=manual;
      }
      if (!state.views.includes(state.density)) state.density = state.views[0];
      // Signed picture URLs the catalog sent with the records it allowed (PlatformAPI.media.imageUrl reads them).
      window.PlatformAPI?.media?.noteDirect?.(oid, catalog.media);
      window.PlatformAPI?.media?.noteDirect?.(oid, catalog.unassigned_media);
      const result={documents:catalog.projects},mediaResult={media:catalog.media},activityResult={events:catalog.events},userResult={documents:catalog.users};
      const projects = (Array.isArray(result?.documents) ? result.documents : [])
        .filter((doc) => doc && typeof doc === 'object')
        .map(hydrateProject)
        .filter((project) => project && (project.id || project.address || project.title || Array.isArray(project.photos)));
      state.projects = attachOwnedMedia(projects, Array.isArray(mediaResult?.media) ? mediaResult.media : []);
      state.items = buildItems(state.projects);
      state.groups = buildGroups(state.items);
      state.canAssignMedia = catalog.can_assign_media === true;
      state.unassigned = buildUnassignedItems(Array.isArray(catalog.unassigned_media) ? catalog.unassigned_media : []);
      state.activity = Array.isArray(activityResult?.events) ? activityResult.events : [];
      const directoryUsers = (Array.isArray(userResult?.documents) ? userResult.documents : []).map((entry) => objectValue(entry.data && typeof entry.data === 'object' ? { ...entry.data, id:firstText(entry.data.id, entry.id) } : entry));
      const memberResult = window.PlatformAPI?.users?.list ? await window.PlatformAPI.users.list(oid).catch(() => null) : null;
      const members = (memberResult?.documents || []).map((entry) => ({ ...objectValue(entry.data), id:firstText(entry.id,entry.data?.id) }));
      const byId = new Map(directoryUsers.map((user) => [cleanText(user.id), user]));
      members.forEach((member) => byId.set(cleanText(member.id), { ...(byId.get(cleanText(member.id)) || {}), ...member }));
      state.users = [...byId.values()];
      state.notes = await loadFeedNotes(oid, state.projects);
      state.documents = projectDocumentsFromProjects(state.projects);
      if (state.visibleDocuments.size) await loadFeedDocuments();
      await authorizeFeedEntries();
      state.loaded = true;
      state.visible = previousVisible;
      if (options.toast) showToast?.((globalThis.PlatformLanguage?.text("photos","m_1d3d11d1bf93d5","Feed refreshed") ?? "Feed refreshed"));
    } catch (error) {
      console.warn('Could not load feed', error);
      showToast?.((globalThis.PlatformLanguage?.text("photos","m_ee3e1a26fec39e","Feed issue") ?? "Feed issue"), error?.message || 'Could not load feed items.', false);
    } finally {
      state.loading = false;
      render();
      restoreFeedPhotoRoute();
      restoreUserRoute();
      if (state.reloadAfterLoad) { state.reloadAfterLoad = false; void load(); }
    }
  }
  function rebuildProjectDisplayLabels(){
    if (!state.projects.length) return;
    state.items = buildItems(state.projects);
    state.groups = buildGroups(state.items);
    render();
  }
  function groupedByDay(groups = []){
    const days = new Map();
    groups.forEach((group) => {
      if (!days.has(group.dateKey)) days.set(group.dateKey, []);
      days.get(group.dateKey).push(group);
    });
    return [...days.entries()];
  }
  // The variant names a photo lists (`thumb_320`, `display_2400`, ...), or null when it lists none.
  function photoVariantNames(photo){
    const variants = photo?.variants;
    if (!variants || typeof variants !== 'object') return null;
    return Array.isArray(variants) ? variants.map(String) : Object.keys(variants);
  }
  // GP-259: a photo whose markup the server drew into its thumbnails (`thumb_<size>_markup`) shows them, so the markup
  // reads as part of the picture in every gallery, not only right after it was saved on this page.
  function storedMarkupRevision(photo){
    if (!photo?.media_id || isVideoMedia(photo)) return '';
    const names = photoVariantNames(photo) || [];
    const revision = cleanText(photo.markup_thumbnail?.revision);
    if (!revision && !names.some((name) => /^thumb_\d+_markup$/.test(name))) return '';
    return revision || cleanText(photo.updated_at) || '1';
  }
  function hasMarkupThumb(photo){
    if (!photo?.media_id) return false;
    if (!markupThumbnailRevisions.has(photo.media_id)) {
      const revision = storedMarkupRevision(photo);
      if (revision) markupThumbnailRevisions.set(photo.media_id, revision);
    }
    return markupThumbnailRevisions.has(photo.media_id);
  }
  // Thumbnail sizes (longest side) the server rendered for a photo. Thumbnails are only made for large images;
  // a photo that lists none has none. Without a list, the media settings' default sizes (a size an image lacks is
  // served from its original); a video without a list only ever had the 320 one asked for.
  function photoThumbSizes(photo){
    const names = photoVariantNames(photo);
    if (!names) return isVideoMedia(photo) ? [320] : [160, 320, 640];
    return names.map((name) => Number(name.match(/^thumb_(\d+)$/)?.[1])).filter(Boolean).sort((a, b) => a - b);
  }
  // The smallest thumbnail at least `size` px on its longest side (the largest there is when none is).
  function photoThumb(item, size = 320){
    const sizes = photoThumbSizes(item.photo);
    const width = sizes.find((entry) => entry >= size) || sizes[sizes.length - 1] || 320;
    if (item.photo?.media_id && !isVideoMedia(item.photo) && hasMarkupThumb(item.photo) && window.PlatformAPI?.media?.markupThumbnailUrl) {
      return window.PlatformAPI.media.markupThumbnailUrl(orgId(), item.photo.media_id, width, markupThumbnailRevisions.get(item.photo.media_id) || '');
    }
    if (photoVariantNames(item.photo) && !sizes.length) return photoOriginal(item);
    // imageUrl: straight from storage when the catalog gave this page a signed URL, else the file route.
    if (item.photo?.media_id && window.PlatformAPI?.media?.imageUrl) return window.PlatformAPI.media.imageUrl(orgId(), item.photo.media_id, `thumb_${width}`);
    if (item.photo?.media_id && window.PlatformAPI?.media?.thumbnailUrl) return window.PlatformAPI.media.thumbnailUrl(orgId(), item.photo.media_id, width);
    return item.photo?.thumb || item.photo?.src || '';
  }
  // GP-127: what fills a tile `needed` device pixels on its longest side, and the size it was picked for: the
  // smallest thumbnail within 15% of it; else the largest thumbnail when within 25%, because the next rendition
  // (the screen-sized `display_*` copy, else the original) is many times the bytes; else that rendition. A
  // marked-up photo, a video, a photo that lists no variants and a device offline (which saved the thumbnails, not
  // the rest) stay on their largest thumbnail.
  function photoSourceFor(item, needed){
    const photo = item.photo || {};
    const sizes = photoThumbSizes(photo);
    const largest = sizes[sizes.length - 1] || 0;
    const fits = sizes.find((size) => size >= needed * 0.85) || (largest >= needed * 0.75 ? largest : 0);
    const names = photoVariantNames(photo);
    if (fits || !sizes.length || !names || isVideoMedia(photo) || hasMarkupThumb(photo) || navigator.onLine === false) {
      return { src:photoThumb(item, fits || needed), px:fits || largest || Infinity };
    }
    const display = names.find((name) => /^display_\d+$/.test(name));
    if (display && photo.media_id && window.PlatformAPI?.media?.variantUrl) return { src:(window.PlatformAPI.media.imageUrl || window.PlatformAPI.media.variantUrl)(orgId(), photo.media_id, display), px:Infinity };
    return { src:photoOriginal(item), px:Infinity };
  }
  function photoOriginal(item){
    const photo = item?.photo || item || {};
    if (photo.media_id && window.PlatformAPI?.media?.fileUrl) return window.PlatformAPI.media.fileUrl(orgId(), photo.media_id, 'original');
    return photo.src || photo.url || photo.thumb || '';
  }
  // GP-262: video tiles. The server cannot decode video, so a video has a thumbnail only once a browser has sent it
  // a still of the first frame (PUT /media/:id/poster; media_variants.ts). A tile asks for that thumbnail; while a
  // video has none it shows a placeholder with a loader, captures the first frame here (from the file itself while
  // it uploads, else from the stored video), shows it and sends it once. A tile never shows a bare <video>: without
  // a poster, Android's WebView paints its own huge play-icon artwork over the whole tile.
  const videoPosters = new Map();        // media id or video URL -> data URL of its first frame
  const videoPosterFailed = new Set();   // media ids and URLs whose frame could not be read here
  const videoPosterJobs = new Map();     // video URL -> Promise<data URL or ''>
  const videoPosterSent = new Set();
  const videoThumbMissing = new Set();   // media ids whose thumbnail the server does not have (yet)
  const videoUploadSources = new Map();  // upload placeholder id, then media id -> the uploading file's blob URL
  const imageUploadSources = new Map();  // the same for photos: a just-uploaded photo keeps showing its file
  const justUploaded = new Map();        // media id -> when its upload finished here (the tile's "done" tick)
  const videoPosterQueue = [];
  let videoPosterActive = 0;
  function videoPosterKey(item){ return cleanText(item?.photo?.media_id); }
  function videoThumbHtml(item, { loading, alt, original }){
    const photo = item.photo || {};
    const mediaId = videoPosterKey(item);
    const local = videoUploadSources.get(mediaId) || (photo.uploading ? cleanText(photo.src) : '');
    if (photo.uploading && local) videoUploadSources.set(cleanText(photo.id), local);
    const poster = videoPosters.get(mediaId) || videoPosters.get(local) || videoPosters.get(original);
    if (poster) return `<img ${loading} draggable="false" data-media-kind="video" src="${escapeHtml(poster)}" alt="${alt}">`;
    const failed = videoPosterFailed.has(mediaId) || (!mediaId && videoPosterFailed.has(local || original));
    const placeholder = (source) => `<span class="pf-video-placeholder" aria-hidden="true"${source && !failed ? ` data-video-poster-src="${escapeHtml(source)}"${mediaId ? ` data-video-poster-media-id="${escapeHtml(mediaId)}"` : ''}` : ''}><i class="fas fa-film"></i></span>`;
    // Uploading, or just uploaded here: the frame comes from the file on this device, not a download.
    if (local) return placeholder(local);
    if (mediaId && !failed && !videoThumbMissing.has(mediaId) && window.PlatformAPI?.media?.thumbnailUrl) {
      const listed = (photoVariantNames(photo) || []).some((name) => /^thumb_\d+$/.test(name));
      const src = listed ? photoThumb(item) : window.PlatformAPI.media.thumbnailUrl(orgId(), mediaId, 640);
      return `<img ${loading} draggable="false" data-media-kind="video" data-video-poster-media-id="${escapeHtml(mediaId)}" src="${escapeHtml(src)}" alt="${alt}"${original ? ` data-original-src="${escapeHtml(original)}"` : ''}>`;
    }
    return placeholder(failed ? '' : (original || cleanText(photo.thumb)));
  }
  function captureVideoFrame(src){
    if (!src) return Promise.resolve('');
    if (videoPosters.has(src)) return Promise.resolve(videoPosters.get(src));
    if (videoPosterJobs.has(src)) return videoPosterJobs.get(src);
    const job = new Promise((resolve) => { videoPosterQueue.push({ src, resolve }); pumpVideoPosters(); }).then((poster) => {
      videoPosterJobs.delete(src);
      if (poster) videoPosters.set(src, poster); else videoPosterFailed.add(src);
      return poster;
    });
    videoPosterJobs.set(src, job);
    return job;
  }
  function pumpVideoPosters(){
    // Two at a time: each one reads the start of a video.
    while (videoPosterActive < 2 && videoPosterQueue.length) {
      const { src, resolve } = videoPosterQueue.shift();
      videoPosterActive += 1;
      grabFirstFrame(src).catch(() => '').then((poster) => { videoPosterActive -= 1; resolve(poster || ''); pumpVideoPosters(); });
    }
  }
  function grabFirstFrame(src){
    return new Promise((resolve) => {
      const video = document.createElement('video');
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(nudge);
        try { video.pause(); video.removeAttribute('src'); video.load(); } catch (_) {}
        resolve(value || '');
      };
      const draw = () => {
        if (done || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false;
        try {
          const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
          canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
          finish(canvas.toDataURL('image/jpeg', 0.82));
        } catch (_) { finish(''); }
        return true;
      };
      const timer = setTimeout(() => finish(''), 20000);
      // iOS Safari decodes nothing until a video plays: play it, muted, and take the first frame it paints.
      const nudge = setTimeout(() => {
        if (done) return;
        video.addEventListener('timeupdate', draw);
        try { video.play()?.catch?.(() => {}); } catch (_) {}
      }, 1500);
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.setAttribute('muted', '');
      video.setAttribute('playsinline', '');
      video.preload = 'auto';
      try { if (!/^(blob|data):/.test(src) && new URL(src, location.href).origin !== location.origin) video.crossOrigin = 'use-credentials'; } catch (_) {}
      video.addEventListener('error', () => finish(''), { once:true });
      // The very first frame is often black (a fade in): a tenth of a second in.
      video.addEventListener('loadedmetadata', () => { try { video.currentTime = Math.min(0.1, (Number(video.duration) || 0) / 2); } catch (_) {} }, { once:true });
      video.addEventListener('seeked', () => { if (!draw()) video.addEventListener('loadeddata', draw, { once:true }); }, { once:true });
      video.src = src;
      try { video.load(); } catch (_) {}
    });
  }
  function sendVideoPoster(mediaId, poster){
    const oid = orgId();
    if (!mediaId || !poster || !oid || videoPosterSent.has(mediaId) || navigator.onLine === false || typeof window.PlatformAPI?.request !== 'function') return;
    videoPosterSent.add(mediaId);
    window.PlatformAPI.request(`/organizations/${encodeURIComponent(oid)}/media/${encodeURIComponent(mediaId)}/poster`, { method:'PUT', body:{ image:poster } })
      .catch(() => videoPosterSent.delete(mediaId));
  }
  // Captures a tile's first frame, swaps it in with a fade and sends it as the video's thumbnail.
  function fillVideoTile(slot, src, mediaId){
    const tile = slot.closest('.pf-thumb');
    tile?.classList.remove('loaded', 'error', 'video-placeholder');
    captureVideoFrame(src).then((poster) => {
      if (mediaId) {
        if (poster) { videoPosters.set(mediaId, poster); sendVideoPoster(mediaId, poster); }
        else videoPosterFailed.add(mediaId);
      }
      if (!slot.isConnected) return;
      if (!poster) {
        slot.removeAttribute('data-video-poster-src');
        tile?.classList.add('loaded', 'video-placeholder');
        return;
      }
      const img = document.createElement('img');
      img.draggable = false;
      img.dataset.mediaKind = 'video';
      img.alt = slot.getAttribute('alt') || '';
      img.src = poster;
      slot.replaceWith(img);
      requestAnimationFrame(() => tile?.classList.add('loaded'));
    });
  }
  function videoTilePlaceholder(img){
    const span = document.createElement('span');
    span.className = 'pf-video-placeholder';
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = '<i class="fas fa-film"></i>';
    img.replaceWith(span);
    return span;
  }
  // The uploading file's blob URL stays with the uploaded video, so its frame is taken from the device.
  window.addEventListener('fm:project-media-upload-resolved', (event) => {
    const detail = event?.detail || {};
    const mediaId = cleanText(detail.mediaId || detail.photo?.media_id);
    if (mediaId) justUploaded.set(mediaId, Date.now());
    const image = imageUploadSources.get(cleanText(detail.placeholderId));
    if (image && mediaId) { imageUploadSources.delete(cleanText(detail.placeholderId)); imageUploadSources.set(mediaId, image); }
    const local = videoUploadSources.get(cleanText(detail.placeholderId));
    if (!local || !mediaId) return;
    videoUploadSources.delete(cleanText(detail.placeholderId));
    videoUploadSources.set(mediaId, local);
    captureVideoFrame(local).then((poster) => {
      if (poster) { videoPosters.set(mediaId, poster); sendVideoPoster(mediaId, poster); }
      // A blob URL lasts as long as the page; the poster is all that is needed from it now.
      videoUploadSources.delete(mediaId);
    });
  });
  // For any uploader (the camera, a picker): its video's thumbnail from the file it just uploaded.
  function saveVideoPoster(mediaId, source){
    const id = cleanText(mediaId);
    if (!id || !source) return Promise.resolve('');
    const isBlob = typeof Blob !== 'undefined' && source instanceof Blob;
    const src = isBlob ? URL.createObjectURL(source) : cleanText(source);
    return captureVideoFrame(src).then((poster) => {
      if (isBlob) { URL.revokeObjectURL(src); videoPosters.delete(src); }
      if (poster) { videoPosters.set(id, poster); sendVideoPoster(id, poster); }
      return poster;
    });
  }
  function galleryMediaType(photo = {}){
    const mime=cleanText(photo.content_type || photo.mime_type).toLowerCase();
    if(mime.startsWith('video/') || isVideoMedia(photo)) return 'video';
    if(mime.startsWith('audio/')) return 'audio';
    if(mime && !mime.startsWith('image/')) return 'document';
    return 'photo';
  }
  // options.eager: a small thumbnail in a List row. A lazy image there was fetched but left unpainted until the row
  // had been on screen a while (a blank grey square on phones), and each page of rows renders them again.
  function mediaThumbHtml(item, options = {}){
    const kind=galleryMediaType(item.photo);
    const loading = options.eager ? 'loading="eager" decoding="sync"' : 'loading="lazy"';
    if(kind==='document' || kind==='audio') return documentPreviewHtml({...item.photo,url:photoOriginal(item),title:item.photo.label,type_label:kind==='audio'?'Audio':'File',icon:kind==='audio'?'fa-headphones':'fa-file-lines'});
    const thumb = photoThumb(item);
    const original = photoOriginal(item);
    const isVideo = isVideoMedia(item.photo);
    const alt = escapeHtml(item.photo?.alt || item.projectTitle || (isVideo ? 'Video' : 'Photo'));
    const originalAttr = original ? ` data-original-src="${escapeHtml(original)}"` : '';
    const mediaId = cleanText(item.photo?.media_id);
    // GP-127: bindThumbLoading swaps in the size the laid-out tile needs (fitThumbSource). A lazy tile starts from
    // the size chosen for the photo last time; an eager one (List rows) loads at once, so it starts small.
    const sized = !!(mediaId && thumb && !item.photo?.uploading);
    if (sized) thumbPhotos.set(mediaId, item.photo);
    const sizes = photoThumbSizes(item.photo);
    const chosen = sized && !options.eager && thumbChoices.get(mediaId)?.base === thumb ? thumbChoices.get(mediaId) : null;
    const thumbPx = chosen?.px || sizes.find((size) => size >= 320) || sizes[sizes.length - 1] || Infinity;
    const sizeAttr = sized ? ` data-thumb-media-id="${escapeHtml(mediaId)}" data-thumb-px="${thumbPx}"` : '';
    const src = chosen?.src || thumb;
    if (isVideo) return `${videoThumbHtml(item, { loading, alt, original })}<span class="pf-video-badge"><i class="fas fa-play"></i></span>`;
    // GP-262: an uploading photo shows its own file, and keeps showing it once uploaded (no grey flash while the
    // server's thumbnail loads).
    if (item.photo?.uploading && /^blob:/.test(cleanText(item.photo.src))) imageUploadSources.set(cleanText(item.photo.id), cleanText(item.photo.src));
    const uploadedHere = imageUploadSources.get(mediaId);
    if (uploadedHere && !markupThumbnailRevisions.has(mediaId)) return `<img draggable="false" data-markup-thumbnail-media-id="${escapeHtml(mediaId)}" src="${escapeHtml(uploadedHere)}" alt="${alt}"${originalAttr}>`;
    return `<img ${loading} draggable="false"${mediaId ? ` data-markup-thumbnail-media-id="${escapeHtml(mediaId)}"` : ''}${sizeAttr} src="${escapeHtml(src)}" alt="${alt}"${originalAttr}>`;
  }
  // Library records carry their media id as `id` and no URL; project photo
  // references carry `media_id`. Without this every library tile was blank.
  function libraryRecordPhoto(photo){
    if (!photo || typeof photo !== 'object' || photo.media_id || photo.src || photo.url || photo.thumb || !photo.id) return photo;
    if (!photo.variants && !photo.content_type && !photo.file_name) return photo;
    return { ...photo, media_id: photo.id, label: photo.label || photo.file_name || '' };
  }
  function mediaPickerItem(photo = {}, index = 0){
    photo = libraryRecordPhoto(photo);
    const normalized = window.PlatformAPI?.projectMedia?.normalizePhoto
      ? window.PlatformAPI.projectMedia.normalizePhoto(photo, { orgId: orgId(), index })
      : {
        ...(photo && typeof photo === 'object' ? photo : {}),
        id: photo?.id || photo?.photo_id || photo?.media_id || photo?.src || photo?.url || `media_${index}`,
        src: photo?.src || photo?.url || photo?.thumb || '',
        thumb: photo?.thumb || photo?.thumbnail || photo?.src || photo?.url || '',
        label: photo?.label || photo?.alt || `Media ${index + 1}`,
      };
    const id = cleanText(normalized.id || normalized.photo_id || normalized.media_id || normalized.src || normalized.thumb || `media_${index}`);
    return {
      id,
      projectId: '',
      projectTitle: '',
      projectAddress: '',
      uploadedAt: photoUploadedAt(normalized),
      photo: {
        ...normalized,
        id,
      },
    };
  }
  function normalizePickerItems(photos = [], options = {}){
    return (Array.isArray(photos) ? photos : [])
      .map((photo, index) => mediaPickerItem(photo, index))
      .filter((item) => item.id && item.photo && (!options.imageOnly || !isVideoMedia(item.photo)));
  }
  function closeProjectMediaPicker(overlay, handle, onClose){
    overlay?.__projectMediaPickerCleanup?.();
    handle?.unregister?.();
    overlay?.remove?.();
    onClose?.();
  }
  // One picker implementation, mounted by the modal below and by the media.picker platform widget.
  // hooks: inline (no dialog chrome; stays mounted after confirm), onRequestClose, onSelectionChange(ids), maxSelected.
  function mountProjectMediaPicker(host, options = {}, hooks = {}){
    injectStyles();
    const overlay = host;
    const inline = hooks.inline === true;
    const maxSelected = Number(hooks.maxSelected) > 0 ? Number(hooks.maxSelected) : Infinity;
    const requestClose = () => hooks.onRequestClose?.();
    let notifiedKey = null;
    let confirmedKey = null;
    const multiple = options.multiple !== false;
    const imageOnly = options.imageOnly !== false;
    const uploadAccept = options.accept || (imageOnly ? 'image/*' : 'image/*,video/*');
    const pickerProjectId = cleanText(options.projectId);
    const mergePickerPhotos = (...groups) => {
      const merged = [];
      const ids = new Set();
      groups.flatMap((group) => Array.isArray(group) ? group : []).forEach((photo, index) => {
        const id = pickerIdForPhoto(photo, index);
        if (id && ids.has(id)) return;
        if (id) ids.add(id);
        merged.push(photo);
      });
      return merged;
    };
    const currentPhotos = () => {
      if (typeof options.getPhotos === 'function') {
        const next = options.getPhotos();
        if (Array.isArray(next)) return next;
      }
      return Array.isArray(options.photos) ? options.photos : [];
    };
    const pickerIdForPhoto = (photo, index = 0) => mediaPickerItem(photo, index).id;
    let pickerPhotos = mergePickerPhotos(currentPhotos(), options.photos);
    let items = normalizePickerItems(pickerPhotos, { imageOnly });
    let selected = new Set(Array.isArray(options.selectedIds) ? options.selectedIds.map(cleanText).filter(Boolean) : []);
    let pickerError = '';
    const title = cleanText(options.title || (imageOnly ? 'Select Photos' : 'Select Media'));
    const subtitle = cleanText(options.subtitle || 'Choose media from this project.');
    const refreshItems = () => {
      pickerPhotos = mergePickerPhotos(currentPhotos(), pickerPhotos);
      options.photos = pickerPhotos;
      items = normalizePickerItems(pickerPhotos, { imageOnly });
    };
    const itemMatchesSelectedId = (item, id) => {
      const key = cleanText(id);
      if (!key) return false;
      const photo = item?.photo || {};
      return [item?.id, photo.id, photo.photo_id, photo.media_id, photo.src, photo.thumb, photo.url, photo.thumbnail]
        .some((value) => cleanText(value) === key);
    };
    const confirmLabel = () => {
      const count = selected.size;
      if (options.confirmLabel) return options.confirmLabel(count);
      if (!count) return multiple ? (imageOnly ? 'Select photos' : 'Select media') : (imageOnly ? 'Select photo' : 'Select media');
      return multiple ? `Select ${count} ${imageOnly ? `photo${count === 1 ? '' : 's'}` : `media item${count === 1 ? '' : 's'}`}` : (imageOnly ? 'Select photo' : 'Select media');
    };
    const render = () => {
      const selectedKey = [...selected].join('\n');
      const confirmed = inline && confirmedKey === selectedKey;
      overlay.innerHTML = `
        <div class="pf-picker-shell${inline ? ' pf-picker-inline' : ''}" ${inline ? 'role="group"' : 'role="dialog" aria-modal="true"'} aria-label="${String(escapeHtml(title))}">
          <div class="pf-picker-head">
            <div><strong>${String(escapeHtml(title))}</strong>${String(subtitle ? `<span>${escapeHtml(subtitle)}</span>` : '')}</div>
            ${inline ? '' : `<button type="button" class="pf-picker-close" data-picker-close aria-label="${(globalThis.PlatformLanguage?.htmlText("photos","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-times"></i></button>`}
          </div>
          <div class="pf-picker-body">
            ${String(items.length ? `
              <div class="pf-grid pf-picker-grid">
                ${items.map((item) => {
                  const selectedClass = selected.has(item.id) ? ' selected' : '';
                  return `<button type="button" class="pf-thumb${selectedClass}${item.photo?.uploading ? ' uploading' : ''}${['audio','document'].includes(galleryMediaType(item.photo)) || (isVideoMedia(item.photo) && !photoThumb(item) && !photoOriginal(item)) ? ' loaded video-placeholder' : ''}" data-picker-media-id="${escapeHtml(item.id)}" aria-pressed="${selected.has(item.id) ? 'true' : 'false'}"><span class="pf-select"><i class="fas fa-check"></i></span>${mediaThumbHtml(item)}<span class="pf-thumb-meta">${escapeHtml(item.photo?.label || item.photo?.alt || 'Project media')}</span></button>`;
                }).join('')}
              </div>
            ` : `
              <div class="pf-empty">
                <i class="fas fa-images"></i>
                <strong>${imageOnly ? 'No photos available' : 'No media available'}</strong>
                <span>${imageOnly ? 'Upload an image to use it here.' : 'Upload a photo or video to use it here.'}</span>
              </div>
            `)}
          </div>
          ${String(pickerError ? `<div class="pf-picker-error">${escapeHtml(pickerError)}</div>` : '')}
          <div class="pf-picker-foot">
            ${inline && typeof options.onUpload !== 'function' ? '' : `<button type="button" class="pf-action" data-picker-upload><i class="fas fa-upload"></i>${(globalThis.PlatformLanguage?.htmlText("photos","m_9ca9dace4f122f"," Upload") ?? " Upload")}</button>
            <input type="file" data-picker-file accept="${String(escapeHtml(uploadAccept))}" ${String(multiple ? 'multiple' : '')} hidden>`}
            <div style="flex:1"></div>
            <button type="button" class="pf-action" data-picker-clear ${String(selected.size ? '' : 'disabled')}>${(globalThis.PlatformLanguage?.htmlText("photos","m_506191e24dd383","Clear") ?? "Clear")}</button>
            <button type="button" class="pf-action primary" data-picker-confirm ${String(selected.size && !confirmed ? '' : 'disabled')}>${String(confirmed ? '<i class="fas fa-check"></i> Selected' : escapeHtml(confirmLabel()))}</button>
          </div>
        </div>
      `;
      overlay.querySelector('[data-picker-close]')?.addEventListener('click', requestClose);
      overlay.querySelector('[data-picker-clear]')?.addEventListener('click', () => {
        selected = new Set();
        render();
      });
      overlay.querySelectorAll('[data-picker-media-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = cleanText(btn.dataset.pickerMediaId || '');
          if (!id) return;
          if (multiple) {
            if (selected.has(id)) selected.delete(id);
            else if (selected.size < maxSelected) selected.add(id);
            else {
              pickerError = `Choose up to ${maxSelected}.`;
              render();
              return;
            }
          } else {
            selected = selected.has(id) ? new Set() : new Set([id]);
          }
          pickerError = '';
          render();
        });
      });
      overlay.querySelector('[data-picker-confirm]')?.addEventListener('click', () => {
        refreshItems();
        const selectedIds = [...selected];
        const chosen = items
          .filter((item) => selectedIds.some((id) => itemMatchesSelectedId(item, id)))
          .map((item) => item.photo);
        const result = options.onConfirm?.(chosen, selectedIds);
        if (result === false) {
          pickerError = `Could not apply that ${imageOnly ? 'image' : 'media'} yet. Please wait a moment and try again.`;
          render();
          return;
        }
        if (inline) {
          confirmedKey = [...selected].join('\n');
          render();
          return;
        }
        requestClose();
      });
      const fileInput = overlay.querySelector('[data-picker-file]');
      overlay.querySelector('[data-picker-upload]')?.addEventListener('click', () => fileInput?.click());
      fileInput?.addEventListener('change', async () => {
        const beforeIds = new Set(items.map((item) => item.id));
        let uploadResult;
        try {
          uploadResult = await options.onUpload?.(fileInput.files);
        } catch (error) {
          fileInput.value = '';
          pickerError = cleanText(error?.data?.message || error?.message) || 'The upload did not finish. Please try again.';
          render();
          return;
        }
        const added = Array.isArray(uploadResult?.photos)
          ? uploadResult.photos
          : (Array.isArray(uploadResult) ? uploadResult : []);
        const explicitIds = Array.isArray(uploadResult?.selectedIds) ? uploadResult.selectedIds.map(cleanText).filter(Boolean) : [];
        if (added.length || explicitIds.length) {
          // An upload can complete before the owning project model has propagated
          // its refreshed photo list. Keep the returned media in this picker so
          // the newly uploaded image is visible and selectable immediately.
          const freshPhotos = currentPhotos();
          pickerPhotos = mergePickerPhotos(freshPhotos, pickerPhotos, added);
          options.photos = pickerPhotos;
          items = normalizePickerItems(pickerPhotos, { imageOnly });
          const itemIds = new Set(items.map((item) => item.id));
          const addedIds = [
            ...explicitIds,
            ...added.map((photo, index) => cleanText(pickerIdForPhoto(photo, index))),
            ...added.map((photo) => cleanText(photo?.id || photo?.photo_id || photo?.media_id || photo?.src || photo?.thumb))
          ].filter(Boolean);
          const matchedIds = [...new Set(addedIds)].filter((id) => itemIds.has(id));
          const newItemIds = items.map((item) => item.id).filter((id) => !beforeIds.has(id));
          const idsToSelect = matchedIds.length ? matchedIds : (newItemIds.length ? newItemIds : addedIds);
          if (!multiple && idsToSelect.length) selected = new Set();
          idsToSelect.forEach((id) => selected.add(id));
          pickerError = '';
        }
        fileInput.value = '';
        render();
      });
      bindThumbLoading(overlay);
      if (selectedKey !== notifiedKey) {
        const initial = notifiedKey === null;
        notifiedKey = selectedKey;
        if (!initial || selectedKey) hooks.onSelectionChange?.([...selected]);
      }
    };
    const eventMatchesPicker = (event) => {
      const eventProjectId = cleanText(event?.detail?.projectId);
      return !pickerProjectId || !eventProjectId || pickerProjectId === eventProjectId;
    };
    const onUploadStarted = (event) => {
      if (!eventMatchesPicker(event)) return;
      const photos = Array.isArray(event?.detail?.photos) ? event.detail.photos : [];
      if (!photos.length) return;
      pickerPhotos = mergePickerPhotos(pickerPhotos, photos);
      options.photos = pickerPhotos;
      items = normalizePickerItems(pickerPhotos, { imageOnly });
      render();
    };
    const onUploadResolved = (event) => {
      if (!eventMatchesPicker(event)) return;
      const placeholderId = cleanText(event?.detail?.placeholderId);
      const photo = event?.detail?.photo;
      if (!placeholderId || !photo) return;
      const wasSelected = selected.delete(placeholderId);
      pickerPhotos = mergePickerPhotos(
        pickerPhotos.filter((entry, index) => pickerIdForPhoto(entry, index) !== placeholderId),
        [photo]
      );
      const mediaId = pickerIdForPhoto(photo);
      if (wasSelected && mediaId) selected.add(mediaId);
      options.photos = pickerPhotos;
      items = normalizePickerItems(pickerPhotos, { imageOnly });
      render();
    };
    window.addEventListener('fm:project-media-upload-started', onUploadStarted);
    window.addEventListener('fm:project-media-upload-resolved', onUploadResolved);
    render();
    return {
      selectedIds: () => [...selected],
      destroy(){
        window.removeEventListener('fm:project-media-upload-started', onUploadStarted);
        window.removeEventListener('fm:project-media-upload-resolved', onUploadResolved);
      },
      refresh(nextPhotos = options.photos || []){
        pickerPhotos = mergePickerPhotos(nextPhotos, pickerPhotos.filter((photo) => photo?.uploading));
        options.photos = pickerPhotos;
        items = normalizePickerItems(pickerPhotos, { imageOnly });
        render();
      },
    };
  }
  function openProjectMediaPicker(options = {}){
    const overlay = document.createElement('div');
    overlay.className = 'pf-picker-modal';
    overlay.style.zIndex = String(options.zIndex || 2147483500);
    let handle = null;
    const close = () => closeProjectMediaPicker(overlay, handle, options.onClose);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close();
    });
    document.body.appendChild(overlay);
    handle = window.Portal?.modals?.register?.(overlay, { id: options.id || 'project-media-picker', onClose: () => closeProjectMediaPicker(overlay, null, options.onClose) });
    const picker = mountProjectMediaPicker(overlay, options, { onRequestClose: close });
    overlay.__projectMediaPickerCleanup = () => {
      picker.destroy();
      overlay.__projectMediaPickerCleanup = null;
    };
    return { close, refresh: picker.refresh };
  }
  // Places a notched group's pinned tiles in its top-left corner and draws its outline around them: an L when the
  // group's tiles run under the pinned tiles, else a box beside them. With too few columns the pinned tiles take the
  // first row and the outline is a plain box.
  function drawNotchFrame(group){
    const grid = group?.querySelector?.(':scope>.pf-grid');
    const notch = grid?.querySelector?.(':scope>[data-pf-notch]');
    const head = grid?.querySelector?.(':scope>.pf-group-head');
    const svg = group?.querySelector?.(':scope>.pf-notch-frame');
    const path = svg?.querySelector?.('path');
    if (!grid || !notch || !path) return;
    const columns = Math.max(1, Number(notch.querySelector('[data-notch-columns]')?.dataset.notchColumns) || 1);
    const tracks = cleanText(getComputedStyle(grid).gridTemplateColumns).split(/\s+/).filter(Boolean).length;
    const fits = tracks > columns;
    group.classList.toggle('pf-notch-stacked', !fits);
    notch.style.gridColumn = fits ? `1 / span ${columns}` : '1 / -1';
    notch.style.gridRow = fits ? '1 / span 2' : 'auto';
    if (head) { head.style.gridColumn = fits ? `${columns + 1} / -1` : '1 / -1'; head.style.gridRow = fits ? '1' : 'auto'; }
    const box = group.getBoundingClientRect();
    const width = Math.round(box.width), height = Math.round(box.height);
    if (!width || !height) return;
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const r = 10, a = 0.5, right = width - a, bottom = height - a;
    if (!fits) {
      path.setAttribute('d', `M${a + r} ${a}H${right - r}A${r} ${r} 0 0 1 ${right} ${a + r}V${bottom - r}A${r} ${r} 0 0 1 ${right - r} ${bottom}H${a + r}A${r} ${r} 0 0 1 ${a} ${bottom - r}V${a + r}A${r} ${r} 0 0 1 ${a + r} ${a}Z`);
      return;
    }
    const pin = notch.getBoundingClientRect();
    const nx = Math.round(pin.right - box.left) + 5.5, ny = Math.round(pin.bottom - box.top) + 5.5;
    // Only a box beside the pinned tiles when nothing of the group sits under them.
    if (bottom - ny < r * 2) {
      path.setAttribute('d', `M${nx + r} ${a}H${right - r}A${r} ${r} 0 0 1 ${right} ${a + r}V${bottom - r}A${r} ${r} 0 0 1 ${right - r} ${bottom}H${nx + r}A${r} ${r} 0 0 1 ${nx} ${bottom - r}V${a + r}A${r} ${r} 0 0 1 ${nx + r} ${a}Z`);
      return;
    }
    path.setAttribute('d', `M${nx + r} ${a}H${right - r}A${r} ${r} 0 0 1 ${right} ${a + r}V${bottom - r}A${r} ${r} 0 0 1 ${right - r} ${bottom}H${a + r}A${r} ${r} 0 0 1 ${a} ${bottom - r}V${ny + r}A${r} ${r} 0 0 1 ${a + r} ${ny}H${nx - r}A${r} ${r} 0 0 0 ${nx} ${ny - r}V${a + r}A${r} ${r} 0 0 1 ${nx + r} ${a}Z`);
  }
  function renderGroup(group, options = {}){
    const enableProjectLinks = options.enableProjectLinks ?? state.enableProjectLinks;
    const selectedSet = options.selected || state.selected;
    const selectionEnabled = options.selectionEnabled !== false;
    const projectKey = group.key || `${group.dateKey}::${group.projectId || group.projectTitle}`;
    const projectButton = enableProjectLinks === false
      ? `<strong>${escapeHtml(group.projectTitle)}</strong>`
      : `<button type="button" class="pf-project-link" data-photo-project-open="${escapeHtml(projectKey)}">${escapeHtml(group.projectTitle)}</button>`;
    const itemNoun = cleanText(options.itemNoun || 'media item');
    const fallbackSubtitle = `${group.items.length} ${itemNoun}${group.items.length === 1 ? '' : 's'}`;
    // options.singleProject: every group is the same project (a project's own gallery), so the head never repeats its
    // address; it says how many.
    const subtitle = options.singleProject ? '' : cleanText(group.projectSubtitle || group.projectAddress);
    const groupUploaders = typeof options.renderGroupUploaders === 'function'
      ? options.renderGroupUploaders(group)
      : `<i class="fas fa-user"></i> ${userListHtml(group.items)}`;
    // options.compact: the gallery is one project's, so the group says only when and how many (a thin bar); who
    // uploaded each item is on the tile. options.notch: tiles pinned into the group's top-left corner (the cover).
    const head = options.compact
      ? `<div class="pf-group-head pf-group-bar">${options.dayLabel ? `<strong>${escapeHtml(options.dayLabel)}</strong><span class="pf-bar-dot" aria-hidden="true">·</span>` : ''}<span>${escapeHtml(fallbackSubtitle)}</span></div>`
      : `<div class="pf-group-head">
          <div>${projectButton}<span>${escapeHtml(subtitle && subtitle.toLowerCase() !== cleanText(group.projectTitle).toLowerCase() ? subtitle : fallbackSubtitle)}</span></div>
          <div class="pf-uploaders">${groupUploaders}</div>
        </div>`;
    const notch = options.notch && options.notch.html ? options.notch : null;
    const notchColumns = Math.max(1, Number(notch?.columns) || 1);
    return `
      <section class="pf-group${options.compact ? ' pf-group-compact' : ''}${notch ? ' pf-group-notched' : ''}"${notch ? ' data-pf-notched' : ''}>
        ${notch ? `<svg class="pf-notch-frame" aria-hidden="true" focusable="false"><path data-pf-notch-path></path></svg>` : head}
        <div class="pf-grid">
          ${notch ? `<div class="pf-notch" data-pf-notch style="grid-column:1 / span ${notchColumns};grid-row:1 / span 2">${notch.html}</div>${head.replace('class="pf-group-head pf-group-bar"', `class="pf-group-head pf-group-bar" style="grid-column:${notchColumns + 1} / -1;grid-row:1"`)}` : ''}
          ${group.items.map((item) => {
            const up = uploader(item.photo);
            const selected = selectedSet.has(item.id);
            const thumbnail = typeof options.renderThumbnail === 'function' ? options.renderThumbnail(item) : mediaThumbHtml(item);
            const meta = typeof options.renderTileMeta === 'function'
              ? options.renderTileMeta(item)
              : `${escapeHtml(up.name || up.email || uploaderLabel(item.photo))}<br>${escapeHtml(item.photo?.uploading ? 'Uploading...' : (window.FirstMateMarkup?.formatDateTime?.(item.uploadedAt) || ''))}`;
            const extraClass = cleanText(typeof options.tileClass === 'function' ? options.tileClass(item) : options.tileClass);
            // options.renderTileBadge(item): extra markup on the tile (e.g. the project's cover badge).
            const badge = typeof options.renderTileBadge === 'function' ? (options.renderTileBadge(item) || '') : '';
            return `<button type="button" class="pf-thumb${extraClass ? ` ${escapeHtml(extraClass)}` : ''}${selected ? ' selected' : ''}${item.photo?.uploading ? ' uploading' : ''}${['audio','document'].includes(galleryMediaType(item.photo)) || (isVideoMedia(item.photo) && !photoThumb(item) && !photoOriginal(item)) ? ' loaded video-placeholder' : ''}" data-photo-feed-id="${escapeHtml(item.id)}"${selectionEnabled ? ` aria-pressed="${selected ? 'true' : 'false'}"` : ''}>${selectionEnabled ? `<span class="pf-select" data-photo-select="${escapeHtml(item.id)}"><i class="fas fa-check"></i></span>` : ''}${thumbnail}${badge}${offlineWaitSlotHtml(item.photo)}<span class="pf-thumb-meta">${meta}</span></button>`;
          }).join('')}
        </div>
      </section>
    `;
  }
  // GP-519: a tile (Mosaic, Small and Large tiles) is mostly picture, with a short caption beneath: who and when, then
  // the customer and the address. No sentence ("... uploaded a photo"): the picture or the card says what happened.
  const feedNoDash = (value) => cleanText(value).replace(/\s*\u2014\s*/g, ' \u00b7 ');
  function feedTileCustomer(project = {}){
    return feedNoDash(firstText(primaryProjectContact(project).name, savedProjectTitle(project)));
  }
  // The street and town; the country is left off ("..., OH 45240, USA" reads "..., OH 45240").
  function feedTileAddress(project = {}){
    const parts = projectAddress(project).split(',').map(cleanText).filter(Boolean);
    if (parts.length > 3 && /^[A-Za-z .]+$/.test(parts[parts.length - 1])) parts.pop();
    return parts.join(', ');
  }
  // What happened, without the person the caption already names: "Sam Rivera created a project" reads "Created a project".
  function feedTileAction(text = '', names = []){
    const value = feedNoDash(text);
    const name = names.map(cleanText).find((candidate) => candidate && value.startsWith(`${candidate} `));
    if (!name) return value;
    const rest = value.slice(name.length + 1);
    return rest.charAt(0).toUpperCase() + rest.slice(1);
  }
  function feedTileCaptionHtml(entry = {}, author = {}, icon = 'fa-bolt', options = {}){
    const project = entry.project || {};
    const customer = feedTileCustomer(project);
    const address = feedTileAddress(project);
    const fullAddress = projectAddress(project);
    const who = author.system ? cleanText(options.systemName) : cleanText(author.name);
    const whoHtml = `<div class="pf-tile-actor">${actorAvatarHtml(author, icon)}${who ? `<strong title="${escapeHtml(who)}">${escapeHtml(who)}</strong>` : ''}<time datetime="${escapeHtml(entry.timestamp)}" title="${escapeHtml(feedListTime(entry.timestamp))}">${escapeHtml(feedDayTime(entry.timestamp))}</time></div>`;
    const showAddress = address && address.toLowerCase() !== customer.toLowerCase();
    const lines = `${customer ? `<span class="pf-tile-customer">${escapeHtml(customer)}</span>` : ''}${showAddress ? `<span class="pf-tile-address" title="${escapeHtml(fullAddress)}"><i class="fas fa-location-dot" aria-hidden="true"></i><span>${escapeHtml(address)}</span></span>` : ''}`;
    if (!lines) return `<div class="pf-tile-caption">${whoHtml}</div>`;
    const projectId = cleanText(entry.projectId);
    const label = [customer, fullAddress].filter(Boolean).join(' · ');
    const where = projectId
      ? `<button type="button" class="pf-tile-where" data-feed-project-id="${escapeHtml(projectId)}"${options.projectTab ? ` data-feed-project-tab="${escapeHtml(options.projectTab)}"` : ''} data-fm-summary-type="summary.project" data-fm-summary-project="${escapeHtml(projectId)}" aria-label="Open project: ${escapeHtml(label)}">${lines}</button>`
      : `<span class="pf-tile-where">${lines}</span>`;
    return `<div class="pf-tile-caption">${whoHtml}${where}</div>`;
  }
  function feedMediaEntryHtml(entry = {}){
    const item = entry.mediaItem;
    const up = uploader(item.photo);
    const author = postAuthor({ kind:'media', media:item.photo, source:{ author:firstText(item.photo?.uploaded_by_user_id,item.photo?.metadata?.uploaded_by_user_id,up.id) } });
    const selected = state.selected.has(item.id);
    return `
      <article class="pf-feed-card pf-feed-media-card pf-tile" data-feed-open-photo="${escapeHtml(item.id)}">
        <button type="button" class="pf-thumb${selected ? ' selected' : ''}${item.photo?.uploading ? ' uploading' : ''}${['audio','document'].includes(galleryMediaType(item.photo)) || (isVideoMedia(item.photo) && !photoThumb(item) && !photoOriginal(item)) ? ' loaded video-placeholder' : ''}" data-photo-feed-id="${escapeHtml(item.id)}" aria-pressed="${selected ? 'true' : 'false'}">
          <span class="pf-select" data-photo-select="${escapeHtml(item.id)}"><i class="fas fa-check"></i></span>
          ${mediaThumbHtml(item)}
        </button>
        ${feedTileCaptionHtml(entry, author, isVideoMedia(item.photo) ? 'fa-video' : 'fa-image', { systemName:mediaAddedText([entry]), projectTab:'photos' })}
      </article>`;
  }
  // titled: a file with no picture shows its title under the icon (the badge already names its type).
  function documentPreviewHtml(doc = {}, titled = false){
    const url = documentUrl(doc);
    const image = cleanText(doc.content_type || doc.mime_type).startsWith('image/') || /\.(png|jpe?g|webp|gif)(?:$|[?#])/i.test(firstText(doc.file_name, url));
    const thumbnail = doc.media_id && window.PlatformAPI?.media?.thumbnailUrl ? window.PlatformAPI.media.thumbnailUrl(orgId(), doc.media_id, 480) : url;
    if (image && thumbnail) return `<img loading="lazy" src="${escapeHtml(thumbnail)}" alt="${escapeHtml(doc.title || (globalThis.PlatformLanguage?.text("photos","m_9c9b98b1f4e8c9","Document") ?? "Document"))}">`;
    const title = titled ? feedNoDash(doc.title) : '';
    return `<span class="pf-document-icon" style="--feed-doc-color:${escapeHtml(doc.color || '#64748b')}"><i class="fas ${escapeHtml(doc.icon || 'fa-file-lines')}"></i>${title ? `<strong class="pf-document-name">${escapeHtml(title)}</strong>` : `<small>${escapeHtml(doc.type_label || 'Document')}</small>`}</span>`;
  }
  function feedDocumentEntryHtml(entry = {}){
    const doc = entry.document;
    const author = postAuthor({ kind:'document', document:doc, source:{ author:firstText(doc.uploaded_by_user_id,doc.created_by,doc.uploaded_by) } });
    return `
      <article class="pf-feed-card pf-feed-document-card pf-tile" data-feed-open-entry="${escapeHtml(entry.id)}">
        <button type="button" class="pf-document-preview" data-feed-document-id="${escapeHtml(entry.id)}"${doc.url ? '' : ' aria-disabled="true"'} title="${escapeHtml(feedNoDash(doc.title || doc.type_label || 'Document'))}">
          ${documentPreviewHtml(doc, true)}
          <span class="pf-document-badge" style="--feed-doc-color:${escapeHtml(doc.color || '#64748b')}">${escapeHtml(doc.type_label || 'Document')}</span>
        </button>
        ${feedTileCaptionHtml(entry, author, doc.icon || 'fa-file-lines', { projectTab:'docs' })}
      </article>`;
  }
  // An entry with no picture is a plain card, not a picture slot: its icon and what happened on top, the same caption
  // beneath (pinned to the bottom, so captions line up across a row of tiles). Mosaic lets it be as short as its text.
  function feedActivityEntryHtml(entry = {}){
    const event = entry.event;
    const author = postAuthor({ kind:'activity', event, source:{ author:cleanText(event.actor_user_id) } });
    const icon = feedActivityIcon(event);
    return `
      <article class="pf-tile pf-tile-event"${feedOpenEntryAttr(entry)}>
        <div class="pf-tile-head"><span class="pf-tile-icon" aria-hidden="true"><i class="fas ${escapeHtml(icon)}"></i></span><strong class="pf-tile-what">${escapeHtml(feedTileAction(feedActivitySummary(event), [author.system ? '' : author.name, feedActor(event)]))}</strong></div>
        ${feedTileCaptionHtml(entry, author, icon)}
      </article>`;
  }
  function feedNoteEntryHtml(entry = {}){
    const author = postAuthor({kind:'note',note:entry.note,source:{author:entry.note?.author?.id}});
    return `<article class="pf-tile pf-tile-note pf-feed-note-card"${feedOpenEntryAttr(entry)}><div class="pf-tile-head"><span class="pf-tile-icon" aria-hidden="true"><i class="fas fa-note-sticky"></i></span><p class="pf-tile-what">${escapeHtml(cleanText(entry.note?.text))}</p></div>${feedTileCaptionHtml(entry, author, 'fa-note-sticky')}</article>`;
  }
  function startFeedPolling(){
    clearInterval(state.feedTimer);
    state.feedTimer=setInterval(async()=>{
      if(state.density!=='posts' || document.hidden || !state.root?.isConnected)return;
      const changedPosts=[];
      for(const post of groupedPosts(feedEntries()).slice(0,state.visible)){
        if (post.kind === 'note') continue;
        const current=postState(post.id);if(!current.root || current.busy || current.checking)continue;
        try{await fetchPost(post);if(postDrawnKey(current)!==current.drawnKey)changedPosts.push(post);}
        catch(error){if([403,404].includes(error.status)){if(post.kind==='manual')state.manualPosts=state.manualPosts.filter(message=>message.id!==post.manual.id);else post.entries.forEach(entry=>state.authorizedSources.delete(feedRefKey(entryRef(entry))));current.root=null;current.replies=[];changedPosts.push(post);}}
      }
      for(const post of changedPosts){
        const card=[...state.root.querySelectorAll('[data-feed-post]')].find(node=>node.dataset.feedPost===post.id);
        if(!card)continue;
        if(!currentPostStillVisible(post)){card.remove();continue;}
        // GP-410: a card being used waits; its drawn key still differs, so the next tick patches it.
        if(feedPostInUse(card))continue;
        patchFeedPostCard(card,post);
      }
    },15000);
  }
  // GP-410: what a post card draws from its thread. The posts poll compares this with what the card last drew
  // (current.drawnKey) and patches only a card whose key changed; avatar and GIF URLs are compared without signatures.
  const feedKeyText=value=>JSON.stringify(value ?? null,(key,item)=>typeof item==='string' && /^https?:\/\//.test(item) ? item.split('?')[0] : item);
  const feedReactionsKey=reactions=>(reactions || []).map(r=>[r.emoji,Number(r.count) || 0,!!r.reacted,(r.users || []).map(user=>user.name)]);
  function feedReplyKey(message){
    const author=message.author || {};
    return feedKeyText([message.id,message.text,message.edited_at,message.deleted_at,message.created_at,author.name,author.avatar,author.profile_photo_url,message.metadata?.feed_reply_to?.id,
      message.mention_users,(message.attachments || []).map(a=>[a.media_id,a.content_type,a.file_name]),message.metadata?.giphy,message.metadata?.audio_note,
      feedReactionsKey(message.reactions),!!message.can_restore,!!message.can_edit,!!message.can_delete]);
  }
  function postDrawnKey(current){
    const root=current.root;
    return feedKeyText([feedReactionsKey(root?.reactions),root?.reply_count || 0,(root?.reply_participants || []).slice(0,4).map(person=>[person.name,person.avatar,person.profile_photo_url]),(current.replies || []).map(feedReplyKey)]);
  }
  const feedCardPainters=new WeakMap();
  function feedPostInUse(card){
    const active=document.activeElement;
    return !!card.querySelector('.pf-post-react.open,.pf-comment-react.open') || !!(active && card.contains(active) && active.closest('[data-comment-form],.pf-comment-edit'));
  }
  function placeFeedNodes(parent,nodes){
    let cursor=parent.firstChild;
    for(const node of nodes){if(node===cursor)cursor=cursor.nextSibling;else parent.insertBefore(node,cursor);}
    while(cursor){const next=cursor.nextSibling;cursor.remove();cursor=next;}
  }
  // GP-410: a background read patches a post card in place (reaction counts, Like, comment count and comments); the
  // card, its composer, its listeners and its menus stay the same nodes.
  function patchFeedPostCard(card,post){
    const current=postState(post.id),fresh=document.createElement('div');fresh.innerHTML=feedPostHtml(post);
    const next=fresh.firstElementChild;if(!next)return;
    const same=(selector,apply)=>{const from=card.querySelector(selector),to=next.querySelector(selector);if(from&&to)apply(from,to);};
    const html=(from,to)=>{if(from.innerHTML!==to.innerHTML)from.innerHTML=to.innerHTML;};
    same('.pf-post-stats>span',html);
    same('.pf-post-stats>[data-post-comments]',html);
    same('[data-post-like]',(from,to)=>{from.setAttribute('aria-pressed',to.getAttribute('aria-pressed'));from.disabled=to.disabled;const icon=from.querySelector('i'),nextIcon=to.querySelector('i');if(icon&&nextIcon&&icon.className!==nextIcon.className)icon.className=nextIcon.className;});
    same('.pf-comments-title>span',(from,to)=>{if(from.textContent!==to.textContent)from.textContent=to.textContent;});
    feedCardPainters.get(card)?.();
    current.drawnKey=postDrawnKey(current);
  }
  function currentPostStillVisible(post){return post.kind!=='manual' || state.manualPosts.some(message=>message.id===post.manual.id);}
  function entryRef(entry){
    return {kind:entry.kind,id:String(entry.kind==='media' ? photoIdentity(entry.media) : entry.kind==='document' ? entry.document.id : entry.event.id),project_id:String(entry.projectId || '')};
  }
  function feedRefKey(ref){ return JSON.stringify([ref.kind,ref.id,ref.project_id || '']); }
  async function authorizeFeedEntries(){
    const refs=[...state.items.map(item=>({kind:'media',id:photoIdentity(item.photo),project_id:cleanText(item.projectId)})),...state.documents.map(doc=>({kind:'document',id:cleanText(doc.id),project_id:cleanText(doc.project_id)})),...state.activity.map(event=>({kind:'activity',id:cleanText(event.id),project_id:activityProjectId(event)}))].filter(ref=>ref.id);
    const sources=new Map();
    for(let i=0;i<refs.length;i+=200){
      const result=await window.ChannelsAPI.feed.authorize(orgId(),refs.slice(i,i+200),state.departmentId||'');
      for(const source of result.sources || []) sources.set(feedRefKey(source.ref),source);
    }
    state.authorizedSources=sources;
  }
  function groupedPosts(entries){
    const groups=new Map();
    for(const entry of entries){
      const source=entry.kind === 'manual'
        ? { key:entry.id, author:entry.manual?.author?.id }
        : entry.kind === 'note'
        ? { key:`note:${entry.note.id}`, author:cleanText(entry.note.author?.id) }
        : state.authorizedSources.get(feedRefKey(entryRef(entry)));
      if(!source)continue;
      let group=groups.get(source.key);
      if(!group){group={...entry,id:source.key,source,entries:[]};groups.set(source.key,group);}
      group.entries.push(entry);
    }
    return [...groups.values()];
  }
  function postState(key){
    if(!state.posts.has(key))state.posts.set(key,{loaded:false,open:false,root:null,replies:[],draft:'',busy:false});
    return state.posts.get(key);
  }
  function postAuthor(post){
    if (post.kind === 'manual') return {id:cleanText(post.manual?.author?.id),name:firstText(post.manual?.author?.name,'Employee'),avatar:firstText(post.manual?.author?.profile_photo_url,post.manual?.author?.avatar)};
    const documentUploader=post.kind==='document' ? firstText(post.document?.uploaded_by_user_id,post.document?.created_by_user_id,objectValue(post.document?.metadata).uploaded_by_user_id,post.pairedEvent?.actor_user_id) : '';
    const person=state.users.find(u=>cleanText(u.id || u.user_id)===cleanText(post.source?.author))
      || (documentUploader ? state.users.find(u=>cleanText(u.id || u.user_id)===documentUploader) : null);
    const up=post.kind==='media'?uploader(post.media):{};
    const profile=person?.profile && typeof person.profile==='object' ? person.profile : {};
    const name=firstText(person?.name,person?.display_name,post.note?.author?.name,up.name,up.email,post.kind==='activity'&&feedActorKnown(post.event)?feedActor(post.event):'');
    // No person behind it (a satellite image, an automation): titles read in the passive and the avatar is an icon.
    return {system:!name,id:firstText(person?.id,person?.user_id,post.note?.author?.id,documentUploader,post.source?.author,post.event?.actor_user_id),name:name || 'System activity',
      avatar:firstText(person?.profile_photo_url,person?.profile_photo,profile.profile_photo,profile.profile_photo_url,person?.avatar_url,person?.avatar,post.note?.author?.avatar,up.avatar)};
  }
  function postIcon(post){
    return post.kind==='manual' ? 'fa-pen-to-square' : post.kind==='media' ? 'fa-images' : post.kind==='document' ? 'fa-file-contract' : post.kind==='note' ? 'fa-note-sticky' : feedActivityIcon(post.event);
  }
  function isSatelliteMedia(photo = {}){
    return /satellite/i.test(firstText(photo.source, objectValue(photo.metadata).source, photo.label, photo.alt));
  }
  // Media with no person behind it says what was added, not who: "Satellite image added", "2 photos added".
  function mediaAddedText(entries = []){
    if (entries.length === 1 && isSatelliteMedia(entries[0].media || entries[0].mediaItem?.photo)) return feedText('feed_media_satellite_added','Satellite image added');
    return feedText('feed_media_added_auto','{media} added',{media:uploadCountLabel(entries)}).replace(/^./,(c)=>c.toUpperCase());
  }
  // GP-259: photos taken with the app's camera were taken, not uploaded.
  function takenWithCamera(entries = []){
    return entries.length > 0 && entries.every((entry) => objectValue(objectValue(entry.media || entry.mediaItem?.photo).metadata).capture === 'camera');
  }
  function uploadCountLabel(entries){
    const videos=entries.filter((entry)=>isVideoMedia(entry.media)).length;
    const photos=entries.length-videos;
    return [photos ? `${photos} ${photos===1?'photo':'photos'}` : '',videos ? `${videos} ${videos===1?'video':'videos'}` : ''].filter(Boolean).join(' and ');
  }
  function actorAvatarHtml(author, icon){
    const avatar=cleanText(author.avatar);
    if(author.system)return `<span class="pf-actor-avatar pf-actor-system" aria-hidden="true"><i class="fas ${escapeHtml(icon)}"></i></span>`;
    const image=/^(https?:\/\/|\/)/.test(avatar)
      ? `<img src="${escapeHtml(avatar)}" alt="${escapeHtml(author.name)}">`
      : `<span aria-hidden="true">${escapeHtml(author.name.slice(0,1).toUpperCase())}</span>`;
    const userId=cleanText(author.id);
    const preview=userId ? ` data-fm-summary-type="summary.user" data-fm-summary-target="${escapeHtml(JSON.stringify({scope:'organization',organizationId:orgId(),id:userId}))}" tabindex="0" aria-label="Preview user: ${escapeHtml(author.name)}"` : '';
    return `<span class="pf-actor-avatar"${preview}>${image}<span class="pf-actor-badge" aria-hidden="true"><i class="fas ${escapeHtml(icon)}"></i></span></span>`;
  }
  function feedProjectLinkHtml(project = {}, projectId = '', listCard = false, nameOnly = false){
    const title = savedProjectTitle(project) || projectTitle(project);
    const address = nameOnly ? '' : projectAddress(project);
    const label = [title, address && address.toLowerCase() !== title.toLowerCase() ? address : ''].filter(Boolean).join(' · ');
    if (listCard && projectId) {
      const cover = normalizePhotos(project).find((photo) => galleryMediaType(photo) === 'photo');
      const coverUrl = cover ? photoThumb({photo:cover}) : '';
      return `<button type="button" class="pf-project-identity pf-project-card" data-feed-project-id="${escapeHtml(projectId)}" data-fm-summary-type="summary.project" data-fm-summary-project="${escapeHtml(projectId)}" aria-label="Open project: ${escapeHtml(label)}"><span class="pf-project-card-cover" aria-hidden="true"><i class="fas fa-image"></i>${coverUrl ? `<img loading="lazy" src="${escapeHtml(coverUrl)}" alt="">` : ''}</span><span class="pf-project-card-details"><span class="pf-project-card-name">${escapeHtml(title)}</span>${address && address.toLowerCase() !== title.toLowerCase() ? `<span class="pf-project-card-address">${escapeHtml(address)}</span>` : ''}</span></button>`;
    }
    // An entry with no project (a contact added on its own) shows no project line rather than "Untitled project".
    if (!projectId && !savedProjectTitle(project) && !projectAddress(project)) return '';
    return projectId
      ? `<button type="button" class="pf-project-identity" data-feed-project-id=""${escapeHtml(projectId)}" data-fm-summary-type="summary.project" data-fm-summary-project="${escapeHtml(projectId)}" aria-label="Open project: ${escapeHtml(label)}"><span>${escapeHtml(title)}</span>${address && address.toLowerCase() !== title.toLowerCase() ? `<span class="pf-feed-list-separator" aria-hidden="true">·</span><span class="pf-feed-list-address">${escapeHtml(address)}</span>` : ''}</button>`
      : `<span>${escapeHtml(label)}</span>`;
  }
  function feedNoteHtml(note = {}, listNote = false){
    const body = cleanText(note.text);
    if (listNote) return `<div class="pf-note pf-note-list"><span class="pf-note-measure" aria-hidden="true">${escapeHtml(body)}</span><span class="pf-note-plain">${escapeHtml(body)}</span><button type="button" class="pf-note-toggle" data-feed-note-toggle aria-expanded="false" aria-label="Expand note"><span class="pf-note-preview"><span class="pf-note-preview-text">${escapeHtml(body)}</span><span class="pf-note-more">Show more</span></span><span class="pf-note-expanded"><span>${escapeHtml(body)}<span class="pf-note-less">Show less</span></span></span></button></div>`;
    return `<div class="pf-note"><span class="pf-note-measure" aria-hidden="true">${escapeHtml(body)}</span><span class="pf-note-plain">${escapeHtml(body)}</span><button type="button" class="pf-note-toggle" data-feed-note-toggle aria-expanded="false" aria-label="Expand note"><span class="pf-note-preview"><span class="pf-note-preview-text">${escapeHtml(body)}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></span><span class="pf-note-expanded"><span>${escapeHtml(body)}<i class="fas fa-chevron-down" aria-hidden="true"></i></span></span></button></div>`;
  }
  function feedListMediaHtml(photos = [], projectId = ''){
    if (!photos.length) return '';
    const thumbnails = photos.map((entry,index) => `<button type="button" class="pf-thumb" data-photo-feed-id="${escapeHtml(entry.mediaItem.id)}" aria-label="Open ${isVideoMedia(entry.media) ? 'video' : 'photo'} ${index+1} in gallery">${mediaThumbHtml(entry.mediaItem,{eager:index<6})}</button>`).join('');
    const more = projectId ? `<button type="button" class="pf-feed-list-more" data-feed-more-project-id="${escapeHtml(projectId)}" aria-label="See all ${photos.length} uploads in project Photos" hidden>Show more</button>` : '';
    return `<div class="pf-feed-list-media" aria-label="Uploaded media previews">${thumbnails}${more}</div>`;
  }
  function feedListDocumentHtml(doc = {}, entryId = ''){
    if (!entryId) return '';
    return `<button type="button" class="pf-feed-list-document-thumb" data-feed-document-id="${escapeHtml(entryId)}" aria-label="Open document: ${escapeHtml(doc.title || doc.type_label || 'Document')}">${documentPreviewHtml(doc)}</button>`;
  }
  function feedListTitleHtml(timestamp, action, actor, withTime = true){
    const name=cleanText(actor);
    const actorPrefix=name && (action===name || action.startsWith(`${name} `)) ? name : '';
    const title=actorPrefix ? `<strong>${escapeHtml(actorPrefix)}</strong>${escapeHtml(action.slice(actorPrefix.length))}` : escapeHtml(action);
    return `<div class="pf-feed-list-head"><span class="pf-feed-list-title">${title}</span>${withTime?`<span class="pf-feed-list-when"><time datetime="${escapeHtml(timestamp)}">${escapeHtml(feedDayTime(timestamp))}</time></span>`:''}</div>`;
  }
  function manualPostScope(message = {}){
    const id=cleanText(message.metadata?.feed_department_id);
    return id ? firstText(state.departments.find(department=>department.id===id)?.label,'Department') : 'Company';
  }
  function feedPostTextHtml(value,mentionUsers=[]){
    if(window.FirstMateChannels?.composerWidgets?.renderBody)return window.FirstMateChannels.composerWidgets.renderBody({text:String(value),mention_users:mentionUsers});
    const inline=line=>escapeHtml(line)
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,(_match,label,url)=>`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)
      .replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>')
      .replace(/~~([^~\n]+)~~/g,'<s>$1</s>')
      .replace(/\*([^*\n]+)\*/g,'<em>$1</em>');
    return String(value).split('\n').map(line=>{
      if(/^> /.test(line))return `<blockquote>${inline(line.slice(2))}</blockquote>`;
      if(/^(-|\d+\.) /.test(line))return `<div class="pf-post-list-line">${inline(line)}</div>`;
      return inline(line);
    }).join('<br>');
  }
  function manualPostBodyHtml(message = {}){
    const attachments=message.attachments || [],images=attachments.filter(attachment=>cleanText(attachment.content_type).startsWith('image/'));
    const other=attachments.filter(attachment=>!cleanText(attachment.content_type).startsWith('image/'));
    const gif=message.metadata?.giphy;
    const gifHtml=window.FirstMateGifWidgets?.renderCard(gif) || '';
    return `${message.text?`<div class="pf-manual-text">${feedPostTextHtml(message.text,message.mention_users)}</div>`:''}${(message.mention_users || []).length ? `<div class="pf-manual-mentions" aria-label="Tagged people">${message.mention_users.map(person=>`<span>@${escapeHtml(person.name || 'Employee')}</span>`).join('')}</div>` : ''}${gifHtml ? `<div class="pf-manual-gif">${gifHtml}</div>` : ''}${images.length ? `<div class="pf-manual-images">${images.map((attachment,index)=>`<a ${index>=6?'data-feed-extra-image ':''}href="${escapeHtml(window.ChannelsAPI.mediaFileUrl(orgId(),attachment.media_id))}" data-post-image-index="${index}" aria-label="Open post image ${index+1}"><img loading="lazy" src="${escapeHtml(window.ChannelsAPI.mediaFileUrl(orgId(),attachment.media_id,'thumb_640'))}" alt="${escapeHtml(attachment.file_name || `Post image ${index+1}`)}"></a>`).join('')}${images.length>6?`<button type="button" data-feed-more-images="${images.length-6}" aria-expanded="false">Show ${images.length-6} more images</button>`:''}</div>` : ''}${other.length?`<div class="pf-manual-files">${other.map(attachment=>cleanText(attachment.content_type).startsWith('audio/')&&message.metadata?.audio_note&&window.FirstMateAudioNotes?.playerHtml?window.FirstMateAudioNotes.playerHtml({url:window.ChannelsAPI.mediaFileUrl(orgId(),attachment.media_id),duration:Number(message.metadata.audio_note.duration_seconds)||0,peaks:message.metadata.audio_note.peaks||[]}):`<a href="${escapeHtml(window.ChannelsAPI.mediaFileUrl(orgId(),attachment.media_id))}" target="_blank" rel="noopener"><i class="fas fa-paperclip"></i> ${escapeHtml(attachment.file_name || 'Open attachment')}</a>`).join('')}</div>`:''}`;
  }
  function feedManualEntryHtml(entry = {}){
    const author=postAuthor(entry),message=entry.manual;
    return `<article class="pf-feed-activity pf-manual-tile">${actorAvatarHtml(author,'fa-pen-to-square')}<div class="pf-feed-activity-copy"><strong>${escapeHtml(author.name)} posted to ${escapeHtml(manualPostScope(message))}</strong>${manualPostBodyHtml(message)}</div><time>${escapeHtml(feedListTime(entry.timestamp))}</time></article>`;
  }
  function feedListEntryHtml(post, showProject = true){
    if(post.kind==='manual'){
      const author=postAuthor(post);
      return `<article class="pf-feed-list-row pf-manual-row" data-feed-entry="${escapeHtml(post.id)}">${actorAvatarHtml(author,'fa-pen-to-square')}<div class="pf-feed-list-copy">${feedListTitleHtml(post.timestamp,`${author.name} posted to ${manualPostScope(post.manual)}`,author.name)}${manualPostBodyHtml(post.manual)}</div></article>`;
    }
    const author=postAuthor(post),photos=post.entries.filter((entry)=>entry.kind==='media');
    const action=photos.length
      ? (author.system ? mediaAddedText(photos) : `${author.name} ${takenWithCamera(photos) ? 'took' : 'uploaded'} ${uploadCountLabel(photos)}`)
      : post.kind==='note' ? `${author.name} added a note:`
      : post.kind==='activity' ? feedActivitySummary(post.event)
      : post.pairedEvent && !['media.uploaded','document.ingested','receipt.uploaded'].includes(cleanText(post.pairedEvent.type)) ? feedActivitySummary(post.pairedEvent)
      : `${author.name} uploaded ${post.document?.type_label || 'a document'}${post.document?.title ? `: ${post.document.title}` : ''}`;
    const documentEntry=post.entries.find((entry)=>entry.kind==='document');
    const fallback=`${post.kind==='note' ? feedNoteHtml(post.note,true) : ''}${feedListMediaHtml(photos,post.projectId)}${post.kind==='document' ? feedListDocumentHtml(post.document,documentEntry?.id) : ''}`;
    const actionActor=post.kind==='activity' ? feedActor(post.event) : post.pairedEvent && action.startsWith(feedActor(post.pairedEvent)) ? feedActor(post.pairedEvent) : author.name;
    const photoOpen=photos.length ? ` data-feed-open-photo="${escapeHtml(photos[0].mediaItem.id)}"` : feedOpenEntryAttr(documentEntry || post.entries[0]);
    const projectLink=feedProjectLinkHtml(post.project,post.projectId,false,true);
    return `<article class="pf-feed-list-row${showProject?' pf-list-time-row':''}${fallback?'':' pf-no-preview'}" data-feed-entry="${escapeHtml(post.id)}"${photoOpen}>${actorAvatarHtml(author,postIcon(post))}<div class="pf-feed-list-copy">${feedListTitleHtml(post.timestamp,action,actionActor,!showProject)}${showProject?`<div class="pf-feed-list-project">${photos.length?projectLink.replace('data-feed-project-id=','data-feed-project-tab="photos" data-feed-project-id='):projectLink}</div>`:''}${fallback?`<div class="pf-feed-list-preview">${fallback}</div>`:''}</div>${showProject?`<time class="pf-feed-list-time" datetime="${escapeHtml(post.timestamp)}">${escapeHtml(feedDayTime(post.timestamp))}</time>`:''}</article>`;
  }
  function feedProjectGroupsHtml(entries){
    const projects=new Map();
    entries.forEach(entry=>{
      const id=cleanText(entry.projectId) || 'unassigned';
      if(!projects.has(id))projects.set(id,[]);
      projects.get(id).push(entry);
    });
    return [...projects.values()].map(group=>{
      const first=group[0];
      return `<section class="pf-project-group"><div class="pf-project-group-events">${group.map(entry=>feedListEntryHtml(entry,false)).join('')}</div><div class="pf-feed-list-project pf-project-group-project">${feedProjectLinkHtml(first.project,first.projectId,true)}</div></section>`;
    }).join('');
  }
  function avatarHtml(author){
    const avatar=cleanText(author.avatar);
    return /^(https?:\/\/|\/)/.test(avatar)?`<img class="pf-post-avatar" src="${escapeHtml(avatar)}" alt="${escapeHtml(author.name)}">`:`<span class="pf-post-avatar">${escapeHtml(author.name.slice(0,1).toUpperCase())}</span>`;
  }
  function commentParticipantsHtml(root){
    const people = (root?.reply_participants || []).slice(0, 4);
    return people.length ? `<span class="pf-comment-people" aria-hidden="true">${people.map(person => `<span title="${escapeHtml(person.name || 'Unknown')}">${avatarHtml({...person,name:person.name || 'Unknown'})}</span>`).join('')}</span>` : '';
  }
  function feedComposerToolsHtml(prefix){
    const voiceIcon=mode=>`<span class="fm-voice-icon" aria-hidden="true" style="display:inline-block;width:1em;height:1em;flex:none;vertical-align:-.125em;background:currentColor;mask:url(/libraries/voice-icons/${mode}.svg) center/contain no-repeat;-webkit-mask:url(/libraries/voice-icons/${mode}.svg) center/contain no-repeat"></span>`;
    return `<button type="button" class="fm-ch-icon-btn pf-compose-tool" data-${prefix}-emoji-open title="Insert emoji" aria-label="Insert emoji"><i class="fas fa-face-smile" aria-hidden="true"></i></button><button type="button" class="fm-ch-icon-btn pf-compose-tool" data-${prefix}-gif title="Send a GIF" aria-label="Send a GIF"><span class="pf-gif-icon">GIF</span></button><label class="fm-ch-icon-btn pf-compose-tool" title="Attach a file" aria-label="Attach a file"><i class="fas fa-paperclip" aria-hidden="true"></i><input type="file" data-${prefix==='comment'?'comment-file':'feed-compose-files'} hidden multiple></label><button type="button" class="fm-ch-icon-btn pf-compose-tool" data-${prefix}-audio title="Record an audio note" aria-label="Record an audio note">${voiceIcon('record')}</button><button type="button" class="fm-ch-icon-btn pf-compose-tool" data-${prefix}-dictate title="Dictate message" aria-label="Dictate message">${voiceIcon('dictation')}</button>`;
  }
  // GP-543: a new comment and an edited one use the same box (format bar, emoji, GIF, files, audio, dictation, mentions,
  // polish); only the button on the right differs.
  function feedCommentInputHtml(label,draft,submitHtml){
    return `<div class="pf-comment-input"><label class="pf-comment-label"><span class="sr-only">${escapeHtml(label)}</span><textarea rows="3" maxlength="250000" aria-label="${escapeHtml(label)}" placeholder="${escapeHtml(label)}…">${escapeHtml(draft)}</textarea></label><div class="pf-comment-tools">${feedComposerToolsHtml('comment')}<span data-comment-attachments></span>${submitHtml}</div></div><div class="pf-emoji-picker" data-comment-emoji-picker hidden></div><div data-comment-dictation-mount></div><div data-comment-audio-mount></div>`;
  }
  // Binds one comment box. `draft` holds what it is writing: draft (text), attachments, audioNote, audioAttachmentId, gif.
  function bindFeedCommentComposer(form,draft,options){
    const {post,current,error}=options;
    const widgets=window.FirstMateChannels?.composerWidgets,tools=form.querySelector('.pf-comment-tools');
    let input=form.querySelector('textarea');
    if(input && widgets?.createEditor){const editor=widgets.createEditor(input.placeholder);editor.setAttribute('aria-label',input.getAttribute('aria-label'));editor.dataset.commentEditor='';editor.value=draft.draft || '';input.replaceWith(editor);input=editor;form.querySelector('.pf-comment-label').before(widgets.formatBar(editor));}
    widgets?.moreActions?.(tools,[form.querySelector('[data-comment-audio]')]);
    let mentionApi=null;
    if(input && window.FirstMateTags?.attachMentionTextarea){
      const department=post.manual?.metadata?.feed_department_id || '';
      const memberIds=()=>state.users.filter(user=>Object.prototype.hasOwnProperty.call(state.userDepartments,user.id) && (!department || (state.userDepartments[user.id] || []).includes(department))).map(user=>user.id);
      mentionApi=window.FirstMateTags.attachMentionTextarea(input,{orgId:orgId(),source:'feed',memberIds});
      input._mentionApi=mentionApi;
      const mentionButton=widgets?.mentionButton?.(input,form,{mount:tools,onSelect:()=>{draft.draft=input.value;},onError:error});
      if(mentionButton){mentionButton.classList.add('fm-ch-icon-btn','pf-compose-tool');form.querySelector('[data-comment-attachments]')?.before(mentionButton);}
    }
    input?.addEventListener('input',()=>{draft.draft=input.value;});
    const polish=input && window.ChannelsAPI?.feed?.polish && widgets?.polishButton?.(input,tools,{
      lockRoot:form,identity:options.identity,isCurrent:options.isCurrent,
      isBusy:()=>current.busy || input.dataset.voiceCapturing==='true',onError:error,
      closeMenus:()=>feedEmojiClose?.(),
      request:(text,requestOptions)=>window.ChannelsAPI.feed.polish(orgId(),{...text,kind:'comment',...(current.root?.id || post.manual?.id ? {post_id:current.root?.id || post.manual.id} : {refs:post.entries.slice(0,200).map(entryRef)}),...(options.replyTo ? {reply_to:options.replyTo} : {})},requestOptions)
    });polish?.button.classList.add('pf-compose-tool');
    form.querySelector('[data-comment-emoji-open]')?.addEventListener('click',event=>openFeedEmojiWidget(event.currentTarget,emoji=>{const start=input.selectionStart,end=input.selectionEnd;input.setRangeText(emoji,start,end,'end');draft.draft=input.value;input.focus();}));
    const gifPreview=document.createElement('div');
    tools?.before(gifPreview);
    const paintGif=()=>{
      const preview=window.FirstMateGifWidgets?.renderDraft(gifPreview,draft.gif,()=>{if(current.busy)return;draft.gif=null;paintGif();});preview?.classList.add('pf-composer-gif');
    };
    paintGif();
    form.querySelector('[data-comment-gif]')?.addEventListener('click',event=>window.FirstMateChannels?.createGifPickerButton({anchor:event.currentTarget,orgId:orgId(),dialogTitle:'Choose a GIF',onSelect:selected=>{
      if(current.busy)throw new Error('Please wait for the current comment to finish.');
      draft.gif=selected;paintGif();
    },onError:error}).click());
    const removeAudio=()=>{if(draft.audioNote){draft.attachments=(draft.attachments || []).filter(attachment=>attachment.id!==draft.audioAttachmentId);draft.audioNote=null;draft.audioAttachmentId='';}const button=form.querySelector('[data-comment-audio]');if(button)button.disabled=false;};
    mountFeedPreparedAudio(form.querySelector('[data-comment-audio-mount]'),draft.attachments?.find(attachment=>attachment.id===draft.audioAttachmentId),draft.audioNote,removeAudio);
    bindFeedVoiceControls(form,'comment',{
      beforeStart:()=>fetchPost(post,true),
      upload:file=>window.ChannelsAPI.feed.upload(orgId(),current.root.id,file).then(result=>result.attachment),
      onRemove:removeAudio,
      hasPendingAudio:()=>!!draft.audioNote,
      onPrepared:(mode,prepared)=>{
        if(mode==='dictate'){draft.draft=[draft.draft,prepared.text].filter(Boolean).join(' ');input.value=draft.draft;input.focus();}
        else{draft.attachments ||= [];draft.attachments.push(prepared.attachment);draft.audioAttachmentId=prepared.attachment.id;draft.audioNote=prepared.metadata;}
      },
      onError:error
    });
    // Each file is a chip with its own remove button, so an edit can take one off.
    const attachments=form.querySelector('[data-comment-attachments]');
    const paintAttachments=()=>{
      if(!attachments)return;
      attachments.replaceChildren(...(draft.attachments || []).filter(attachment=>attachment.id!==draft.audioAttachmentId).map(attachment=>{
        const chip=document.createElement('span');chip.className='pf-comment-attachment';const name=attachment.file_name || 'Attachment';chip.textContent=name;
        const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.setAttribute('aria-label',`Remove ${name}`);remove.title=remove.getAttribute('aria-label');
        remove.onclick=()=>{if(current.busy)return;draft.attachments=(draft.attachments || []).filter(item=>item!==attachment);paintAttachments();};
        chip.append(remove);return chip;
      }));
    };
    paintAttachments();
    form.querySelector('[data-comment-file]')?.addEventListener('change',event=>options.act(async()=>{
      await fetchPost(post,true);
      for(const file of event.target.files || []){const result=await window.ChannelsAPI.feed.upload(orgId(),current.root.id,file);(draft.attachments ||= []).push(result.attachment);}
    }));
    form.addEventListener('submit',event=>{event.preventDefault();if(!input?._polishApi?.polishing && (String(draft.draft || '').trim() || draft.attachments?.length || draft.gif))options.act(options.submit);});
    return {input,mentionApi};
  }
  function bindFeedVoiceControls(rootEl,prefix,options){
    const buttons={audio:rootEl.querySelector(`[data-${prefix}-audio]`),dictate:rootEl.querySelector(`[data-${prefix}-dictate]`)};
    if(buttons.audio)buttons.audio.disabled=!!options.hasPendingAudio?.();
    let capturing=false,captureMode='',recorderControl=null;
    const labels={audio:['Record an audio note','Finish recording'],dictate:['Dictate message','Finish dictation']};
    const update=(mode,control)=>{
      recorderControl=control;
      const button=buttons[mode];
      button?.classList.toggle('voice-active',!!control);
      button?.setAttribute('aria-pressed',String(!!control));
      if(button){button.disabled=!control;button.title=labels[mode][control?1:0];button.setAttribute('aria-label',button.title);}
    };
    for(const mode of ['dictate','audio'])buttons[mode]?.addEventListener('click',async()=>{
      if(capturing){if(captureMode===mode)recorderControl?.stop();return;}
      if(mode==='audio' && options.hasPendingAudio?.())return;
      capturing=true;captureMode=mode;
      const voiceEditor=rootEl.querySelector(prefix==='comment'?'[data-comment-editor]':'[data-feed-compose-text]');if(voiceEditor){voiceEditor.dataset.voiceCapturing='true';voiceEditor._polishApi?.refresh();}
      buttons.audio.disabled=buttons.dictate.disabled=true;
      try{
        if(!window.FirstMateAudioNotes?.prepareInline)throw new Error('Audio tools are unavailable.');
        await options.beforeStart?.();
        const mount=rootEl.querySelector(mode==='dictate'?`[data-${prefix}-dictation-mount]`:`[data-${prefix}-audio-mount]`);
        const prepared=await window.FirstMateAudioNotes.prepareInline(orgId(),null,{mount,mode:mode==='dictate'?'dictation':'record',upload:options.upload,onRemove:options.onRemove,onRecordingState:control=>update(mode,control)});
        if(mount?.isConnected)options.onPrepared(mode,prepared);
      }catch(error){if(!String(error?.message || '').toLowerCase().includes('cancelled'))options.onError(error);}
      finally{
        capturing=false;recorderControl=null;if(voiceEditor){delete voiceEditor.dataset.voiceCapturing;voiceEditor._polishApi?.refresh();}
        for(const kind of ['audio','dictate']){const button=buttons[kind];button.classList.remove('voice-active');button.setAttribute('aria-pressed','false');button.title=labels[kind][0];button.setAttribute('aria-label',button.title);button.disabled=kind==='audio' && !!options.hasPendingAudio?.();}
      }
    });
  }
  function clearComposerAudio(){
    if(state.composerAudioAttachment?.url?.startsWith('blob:'))URL.revokeObjectURL(state.composerAudioAttachment.url);
    state.composerAudioFile=null;state.composerAudioNote=null;state.composerAudioAttachment=null;
  }
  function mountFeedPreparedAudio(mount,attachment,metadata,onRemove){
    if(!mount || !attachment || !metadata)return;
    window.FirstMateAudioNotes?.mountPrepared?.(mount,{
      url:attachment.url || attachment.public_url || window.ChannelsAPI?.mediaFileUrl?.(orgId(),attachment.media_id),
      duration:metadata.duration_seconds,peaks:metadata.peaks,onRemove
    });
  }
  let feedEmojiClose=null,feedEmojiAnchor=null;
  function openFeedEmojiWidget(anchor,onPick){
    if(feedEmojiClose && feedEmojiAnchor===anchor){feedEmojiClose();return;}
    feedEmojiClose?.();anchor.setAttribute('aria-expanded','true');
    const popover=document.createElement('div');popover.className='pf-emoji-widget';document.body.append(popover);
    const picker=window.FirstMateChannels.mountEmojiPicker(popover,emoji=>{close();onPick(emoji);});
    const position=()=>{const rect=anchor.getBoundingClientRect(),bounds=popover.getBoundingClientRect();
    popover.style.left=`${Math.max(8,Math.min(rect.left,innerWidth-bounds.width-8))}px`;
    popover.style.top=`${rect.bottom+bounds.height+8>innerHeight?Math.max(8,rect.top-bounds.height-6):rect.bottom+6}px`;};
    const sizeObserver=new ResizeObserver(position);sizeObserver.observe(popover);position();
    window.addEventListener('resize',position);document.addEventListener('scroll',position,true);
    feedEmojiClose=close;feedEmojiAnchor=anchor;
    function close(){sizeObserver.disconnect();window.removeEventListener('resize',position);document.removeEventListener('scroll',position,true);if(feedEmojiClose===close){feedEmojiClose=null;feedEmojiAnchor=null;}anchor.setAttribute('aria-expanded','false');document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',onKeydown);picker.destroy();popover.remove();}
    function outside(event){if(!popover.contains(event.target)&&!anchor.contains(event.target))close();}
    function onKeydown(event){if(event.key==='Escape')close();}
    setTimeout(()=>document.addEventListener('pointerdown',outside,true),0);
    document.addEventListener('keydown',onKeydown);
    picker.focus();
  }
  function feedPostHtml(post){
    if (post.kind === 'note') {
      const author=postAuthor(post);
      return `<article class="pf-post pf-note-post" data-feed-entry="${escapeHtml(post.id)}"><header class="pf-post-head">${actorAvatarHtml(author,'fa-note-sticky')}<div><strong>${escapeHtml(author.name)} added a note:</strong><span><time>${escapeHtml(feedListTime(post.timestamp))}</time></span><div class="pf-feed-list-project">${feedProjectLinkHtml(post.project,post.projectId,false,true)}</div></div></header><div class="pf-post-note-body">${feedNoteHtml(post.note,true)}</div></article>`;
    }
    const current=postState(post.id),author=postAuthor(post),photos=post.entries.filter(e=>e.kind==='media'),doc=post.document;
    const amount=doc ? firstText(doc.total_formatted,doc.amount_formatted,doc.contract_value,doc.total,doc.amount) : firstText(activityPayload(post.event || {}).amount_formatted,activityPayload(post.event || {}).amount);
    const amountCents=Number(doc?.total_cents ?? doc?.amount_cents ?? activityPayload(post.event || {}).amount_cents);
    const money=Number.isFinite(amountCents)?new Intl.NumberFormat(undefined,{style:'currency',currency:doc?.currency || activityPayload(post.event || {}).currency || 'USD'}).format(amountCents/100):amount;
    const body=post.kind==='manual' ? manualPostBodyHtml(post.manual) : photos.length ? `<p class="pf-post-caption">${takenWithCamera(photos) ? 'Took' : 'Uploaded'} ${uploadCountLabel(photos)}</p><div class="pf-post-collage count-${Math.min(photos.length,4)}">${photos.slice(0,4).map((entry,i)=>`<button type="button" class="pf-thumb" data-photo-feed-id="${escapeHtml(entry.mediaItem.id)}" aria-label="Open ${isVideoMedia(entry.media)?'video':'photo'} ${i+1}">${mediaThumbHtml(entry.mediaItem)}${i===3&&photos.length>4?`<span class="pf-post-overflow">+${photos.length-4}</span>`:''}</button>`).join('')}</div>` : post.kind==='document' ? `<div class="pf-post-document"><span class="pf-post-document-icon"><i class="fas ${escapeHtml(doc.icon || 'fa-file-contract')}"></i></span><div><small>${escapeHtml(doc.type_label || 'Document')}</small><strong>${escapeHtml(doc.title || 'Document')}</strong>${money?`<b class="pf-post-value">${escapeHtml(money)}</b>`:''}<button type="button" class="pf-action" data-feed-document-id="${escapeHtml(post.entries.find(entry=>entry.kind==='document')?.id || doc.id)}">Open document</button></div></div>` : `<div class="pf-post-event"><i class="fas ${escapeHtml(feedActivityIcon(post.event))}"></i><p>${escapeHtml(feedActivitySummary(post.event))}</p>${money?`<b class="pf-post-value">${escapeHtml(money)}</b>`:''}</div>`;
    const reactions=current.root?.reactions || [],liked=reactions.find(r=>r.emoji==='👍');
    const location=post.kind==='manual' ? `<span class="pf-post-scope"><i class="fas ${post.manual?.metadata?.feed_department_id?'fa-people-group':'fa-building'}"></i>${escapeHtml(manualPostScope(post.manual))}</span>` : feedProjectLinkHtml(post.project,post.projectId,false,true);
    return `<article class="pf-post" data-feed-post="${escapeHtml(post.id)}">
      <header class="pf-post-head">${actorAvatarHtml(author,postIcon(post))}<div><strong>${escapeHtml(author.name)}</strong><span><time>${escapeHtml(activityTime(post.timestamp))}</time> · ${location}</span></div></header>
      ${body}
      <div class="pf-post-stats"><span>${reactions.length ? reactions.map(r=>`<span class="pf-reaction-count" title="${escapeHtml((r.users || []).map(user=>user.name).join(', ') || 'Someone')} reacted with ${escapeHtml(r.emoji)}">${escapeHtml(r.emoji)} ${r.count}</span>`).join('') : 'Be the first to react'}</span><button type="button" data-post-comments aria-expanded="${current.open}">${current.root?.reply_count > 0 ? commentParticipantsHtml(current.root) : ''}<span>${current.root?.reply_count || 0} ${current.root?.reply_count===1?'comment':'comments'}</span></button></div>
      <div class="pf-post-actions">${state.canReact?`<button type="button" data-post-like aria-pressed="${liked?.reacted || false}" ${current.busy?'disabled':''}><i class="${liked?.reacted?'fas':'far'} fa-thumbs-up"></i> Like</button><div class="pf-post-react"><button type="button" aria-label="More reactions"><i class="far fa-face-smile"></i><span>React</span></button><div>${['❤️','😂','🎉','😮','😢'].map(emoji=>`<button type="button" data-post-emoji="${emoji}" aria-label="React ${emoji}">${emoji}</button>`).join('')}</div></div>`:''}<button type="button" data-post-comments aria-expanded="${current.open}"><i class="far fa-comment"></i> Comments</button></div>
      ${current.open?`<section class="pf-comments" aria-label="Comments"><div class="pf-comments-title"><strong>Comments</strong><span>${current.root?.reply_count || 0}</span></div><div data-comment-list></div>${state.canComment?`<form data-comment-form><div class="pf-comment-compose">${avatarHtml({name:firstText(state.users.find(user=>user.id===APP.userId)?.name,'You'),avatar:state.users.find(user=>user.id===APP.userId)?.profile_photo_url})}<div class="pf-comment-compose-body">${current.replyToName?`<div class="pf-comment-reply-target">Replying to ${escapeHtml(current.replyToName)} <button type="button" data-comment-cancel-reply aria-label="Cancel reply">×</button></div>`:''}${feedCommentInputHtml('Write a comment',current.draft,`<button class="pf-comment-send" type="submit" aria-label="Post comment" title="Post comment" ${current.busy?'disabled':''}><i class="fas fa-paper-plane" aria-hidden="true"></i></button>`)}</div></div></form>`:''}</section>`:''}</article>`;
  }
  async function fetchPost(post,create=false){
    const current=postState(post.id);
    const result=post.kind === 'manual' ? await window.ChannelsAPI.feed.thread(orgId(),post.manual.id) : create ? await window.ChannelsAPI.feed.resolve(orgId(),post.entries.slice(0,200).map(entryRef)) : current.root ? await window.ChannelsAPI.feed.thread(orgId(),current.root.id) : await window.ChannelsAPI.feed.lookup(orgId(),post.entries.slice(0,200).map(entryRef));
    current.root=result.root;current.replies=result.replies || [];current.loaded=true;
    return current;
  }
  function renderFeedCommentContent(message,container){
    if(message.deleted_at){container.textContent='Comment removed';return;}
    if(message.text){const body=document.createElement('div');body.style.whiteSpace='pre-wrap';body.innerHTML=feedPostTextHtml(message.text,message.mention_users);container.append(body);}
    const gif=message.metadata?.giphy;
    const gifCard=window.FirstMateGifWidgets?.createCard(gif);if(gifCard)container.append(gifCard);
    for(const attachment of message.attachments || []){
      const url=window.ChannelsAPI.mediaFileUrl(orgId(),attachment.media_id),type=cleanText(attachment.content_type);
      if(type.startsWith('audio/') && message.metadata?.audio_note && window.FirstMateAudioNotes?.createPlayer){container.append(window.FirstMateAudioNotes.createPlayer({url,duration:Number(message.metadata.audio_note.duration_seconds)||0,peaks:message.metadata.audio_note.peaks || []}));continue;}
      if(type.startsWith('image/')){const link=document.createElement('a');link.href=url;link.target='_blank';link.rel='noopener noreferrer';const img=document.createElement('img');img.src=window.ChannelsAPI.mediaFileUrl(orgId(),attachment.media_id,'thumb_640');img.alt=attachment.file_name || 'Comment image';img.loading='lazy';img.style.cssText='display:block;max-width:min(100%,320px);max-height:240px;margin-top:7px;border-radius:8px';link.append(img);container.append(link);continue;}
      const link=document.createElement('a');link.href=url;link.target='_blank';link.rel='noopener noreferrer';link.textContent=attachment.file_name || 'Open attachment';container.append(link);
    }
  }
  function openPostImageViewer(images,index=0){
    if(!images.length)return;
    const previousFocus=document.activeElement;
    const overlay=document.createElement('div');overlay.className='pf-image-lightbox pf-post-image-viewer';
    overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');overlay.setAttribute('aria-label','Post image preview');
    overlay.innerHTML='<div class="pf-image-lightbox-panel"><header><strong data-image-title></strong><button type="button" data-image-close aria-label="Close image preview">×</button></header><div class="pf-post-image-stage"><button type="button" data-image-previous aria-label="Previous image">‹</button><img alt=""><button type="button" data-image-next aria-label="Next image">›</button></div></div>';
    document.body.append(overlay);
    const image=overlay.querySelector('img'),title=overlay.querySelector('[data-image-title]');
    const paint=()=>{const selected=images[index];image.src=selected.url;image.alt=selected.alt||`Post image ${index+1}`;title.textContent=`${image.alt} · ${index+1} of ${images.length}`;overlay.querySelector('[data-image-previous]').hidden=images.length<2;overlay.querySelector('[data-image-next]').hidden=images.length<2;};
    const close=()=>{document.removeEventListener('keydown',onKeydown);overlay.remove();previousFocus?.focus?.();};
    const move=step=>{index=(index+step+images.length)%images.length;paint();};
    const onKeydown=event=>{if(event.key==='Escape'){event.preventDefault();close();}else if(event.key==='ArrowLeft'){event.preventDefault();move(-1);}else if(event.key==='ArrowRight'){event.preventDefault();move(1);}};
    overlay.querySelector('[data-image-close]').onclick=close;
    overlay.querySelector('[data-image-previous]').onclick=()=>move(-1);
    overlay.querySelector('[data-image-next]').onclick=()=>move(1);
    overlay.addEventListener('click',event=>{if(event.target===overlay)close();});
    document.addEventListener('keydown',onKeydown);paint();overlay.querySelector('[data-image-close]').focus();
  }
  function bindFeedPosts(root,onlyCard=null){
    if(state.density!=='posts')return;
    const posts=new Map(groupedPosts(feedEntries()).map(p=>[p.id,p]));
    (onlyCard?[onlyCard]:root.querySelectorAll('[data-feed-post]')).forEach(card=>{
      const post=posts.get(card.dataset.feedPost);if(!post)return;
      if(post.kind==='note')return;
      const postImages=[...card.querySelectorAll('.pf-manual-images [data-post-image-index]')];
      postImages.forEach(anchor=>anchor.addEventListener('click',event=>{event.preventDefault();openPostImageViewer(postImages.map(item=>({url:item.href,alt:item.querySelector('img')?.alt})),Number(anchor.dataset.postImageIndex));}));
      card.querySelector('[data-feed-more-images]')?.addEventListener('click',event=>{
        const button=event.currentTarget,grid=button.closest('.pf-manual-images');
        const expanded=grid.classList.toggle('expanded');
        button.setAttribute('aria-expanded',String(expanded));
        button.textContent=expanded?'Show fewer images':`Show ${button.dataset.feedMoreImages} more images`;
      });
      const current=postState(post.id);
      current.mentionApi?.destroy?.();current.mentionApi=null;
      const error=e=>showToast?.('Feed',e?.message || 'Unable to update this post.',false);
      const rerender=()=>{if(!state.root?.contains(card))return;const replacement=document.createElement('div');replacement.innerHTML=feedPostHtml(post);const next=replacement.firstElementChild;card.replaceWith(next);bindFeedPosts(state.root,next);if(current.editing)next.querySelector('.pf-comment-edit [data-comment-editor],.pf-comment-edit textarea')?.focus();else if(current.replyTo)next.querySelector('[data-comment-form] [data-comment-editor],[data-comment-form] textarea')?.focus();};
      const act=async callback=>{if(current.busy)return;current.busy=true;try{await callback();}catch(e){error(e);}finally{current.busy=false;rerender();}};
      if(!current.loaded && !current.checking){
        current.checking=true;
        fetchPost(post).then(()=>{if(state.root?.contains(card))patchFeedPostCard(card,post);}).catch(error).finally(()=>{current.checking=false;});
      }
      card.querySelectorAll('[data-post-comments]').forEach(btn=>btn.addEventListener('click',()=>act(async()=>{current.open=!current.open;if(current.open)await fetchPost(post);})));
      const react=(emoji)=>act(async()=>{await fetchPost(post,true);const reaction=current.root.reactions?.find(r=>r.emoji===emoji);await window.ChannelsAPI.feed.react(orgId(),current.root.id,emoji,!reaction?.reacted);await fetchPost(post);});
      card.querySelector('[data-post-like]')?.addEventListener('click',()=>react('👍'));
      card.querySelector('.pf-post-react>button')?.addEventListener('click',event=>{event.currentTarget.parentElement.classList.toggle('open');});
      card.querySelectorAll('[data-post-emoji]').forEach(btn=>btn.addEventListener('click',()=>react(btn.dataset.postEmoji)));
      const comments=card.querySelector('[data-comment-list]');
      // GP-410: comment rows are kept by id and rebuilt only when what they draw changes, so the posts poll patches the
      // list in place (feedCardPainters) and the composer below it is never touched.
      const commentRows=new Map();
      const commentRow=message=>{
        const row=document.createElement('article');row.className=`pf-comment${message.metadata?.feed_reply_to?' pf-comment-reply':''}`;
        row.innerHTML=`${avatarHtml(message.author || {name:'Someone'})}<div class="pf-comment-body"><div class="pf-comment-head"><strong>${escapeHtml(message.author?.name || 'Someone')}</strong>${message.edited_at?'<em>(edited)</em>':''}<time>${escapeHtml(activityTime(message.created_at))}</time></div><div data-comment-content></div><div class="pf-comment-actions"></div></div>`;
        const content=row.querySelector('[data-comment-content]');
        if(current.editing?.id===message.id){
          const editing=current.editing,edit=document.createElement('form');edit.className='pf-comment-edit';
          edit.innerHTML=feedCommentInputHtml('Edit comment',editing.draft,`<span class="pf-comment-edit-actions"><button type="button" data-comment-edit-cancel>Cancel</button><button type="submit" data-comment-edit-save ${current.busy?'disabled':''}>Save edit</button></span>`);
          content.classList.add('pf-comment-editing');content.append(edit);
          current.editMentionApi?.destroy?.();
          current.editMentionApi=bindFeedCommentComposer(edit,editing,{post,current,error,act,identity:()=>post.id+':edit:'+message.id,isCurrent:()=>!!state.root?.contains(card) && current.editing===editing,
            submit:async()=>{
              const added=current.editMentionApi?.selectedMentions?.() || [],mentions=[...(message.mention_users || []),...added].filter((user,index,list)=>list.findIndex(other=>cleanText(other.id || other.user_id)===cleanText(user.id || user.user_id))===index);
              await window.ChannelsAPI.feed.edit(orgId(),message.id,{text:String(editing.draft || '').trim(),...(added.length?{mention_users:mentions}:{}),attachment_ids:(editing.attachments || []).map(attachment=>attachment.id),metadata:{giphy:editing.gif || null,audio_note:editing.audioNote || null}});
              if(current.editing===editing)current.editing=null;await fetchPost(post);
            }}).mentionApi;
          edit.querySelector('[data-comment-edit-cancel]').addEventListener('click',()=>{current.editing=null;rerender();});
        }else renderFeedCommentContent(message,content);
        const actions=row.querySelector('.pf-comment-actions');
        const button=(label,action)=>{const btn=document.createElement('button');btn.type='button';btn.textContent=label;btn.onclick=()=>act(action);actions.append(btn);};
        if(state.canReact&&!message.deleted_at){
          const reactComment=async emoji=>{const reaction=message.reactions?.find(item=>item.emoji===emoji);await window.ChannelsAPI.feed.react(orgId(),message.id,emoji,!reaction?.reacted);await fetchPost(post);};
          const reactions=(message.reactions || []).filter(reaction=>Number(reaction.count)>0);
          if(reactions.length){
            const summary=document.createElement('div');summary.className='pf-comment-reactions';summary.setAttribute('aria-label','Comment reactions');
            for(const reaction of reactions){
              const count=Number(reaction.count),names=(reaction.users || []).map(user=>user.name).filter(Boolean);
              const chip=document.createElement('button');chip.type='button';chip.textContent=`${reaction.emoji} ${count}`;
              chip.title=`${count} ${count===1?'person':'people'} reacted with ${reaction.emoji}${names.length?`: ${names.join(', ')}`:''}`;
              chip.setAttribute('aria-label',chip.title);chip.setAttribute('aria-pressed',String(!!reaction.reacted));
              chip.onclick=()=>act(()=>reactComment(reaction.emoji));summary.append(chip);
            }
            content.after(summary);
          }
          const picker=document.createElement('div');picker.className='pf-comment-react';
          const trigger=document.createElement('button');trigger.type='button';trigger.textContent='React';trigger.setAttribute('aria-label','React to comment');trigger.onclick=()=>picker.classList.toggle('open');
          const choices=document.createElement('div');choices.setAttribute('aria-label','Comment reaction options');
          for(const emoji of ['👍','❤️','😂','🎉','😮','😢']){const choice=document.createElement('button');choice.type='button';choice.textContent=emoji;choice.setAttribute('aria-label',`React ${emoji}`);choice.onclick=()=>act(()=>reactComment(emoji));choices.append(choice);}
          picker.onmouseleave=()=>picker.classList.remove('open');picker.append(trigger,choices);actions.append(picker);
        }
        if(state.canComment&&!message.deleted_at)button('Reply',async()=>{current.replyTo=message.id;current.replyToName=message.author?.name || 'Someone';});
        if(message.can_restore && (state.canComment || state.canManageFeed))button('Restore',async()=>{await window.ChannelsAPI.feed.restore(orgId(),message.id);await fetchPost(post);});
        if(message.can_edit && state.canComment && current.editing?.id!==message.id)button('Edit',async()=>{
          // The edit starts from everything the comment holds: its GIF, audio note and files (GP-543).
          const attachments=[...(message.attachments || [])],audio=message.metadata?.audio_note ? attachments.find(attachment=>cleanText(attachment.content_type).startsWith('audio/')) : null;
          current.editing={id:message.id,draft:message.text || '',attachments,gif:message.metadata?.giphy || null,audioNote:audio?message.metadata.audio_note:null,audioAttachmentId:audio?.id || ''};
        });
        if(message.can_delete && (state.canComment || state.canManageFeed))button('Delete',async()=>{await window.ChannelsAPI.feed.remove(orgId(),message.id);await fetchPost(post);});
        return row;
      };
      const paintComments=()=>{
        if(!comments)return;
        const commentThreads=new Map();
        for(const message of current.replies){
          const key=JSON.stringify([feedReplyKey(message),current.editing?.id===message.id]);
          let cached=commentRows.get(message.id);
          if(!cached){const thread=document.createElement('div');thread.className='pf-comment-thread';cached={thread,row:null,key:''};commentRows.set(message.id,cached);}
          if(cached.key!==key){const row=commentRow(message);if(cached.row)cached.row.replaceWith(row);else cached.thread.prepend(row);cached.row=row;cached.key=key;}
          commentThreads.set(message.id,{thread:cached.thread,message,children:[]});
        }
        for(const id of [...commentRows.keys()])if(!commentThreads.has(id))commentRows.delete(id);
        const top=[];
        for(const item of commentThreads.values()){
          const parent=commentThreads.get(item.message.metadata?.feed_reply_to?.id);
          if(parent && parent!==item)parent.children.push(item);
          else top.push(item.thread);
        }
        const descendantCount=(item,seen=new Set())=>{
          if(seen.has(item))return 0;
          seen.add(item);
          return item.children.reduce((count,child)=>count+1+descendantCount(child,seen),0);
        };
        for(const [id,item] of commentThreads){
          let toggle=item.thread.querySelector(':scope>.pf-comment-replies-toggle'),children=item.thread.querySelector(':scope>.pf-comment-children');
          if(!item.children.length){toggle?.remove();children?.remove();continue;}
          if(!toggle){toggle=document.createElement('button');toggle.type='button';toggle.className='pf-comment-replies-toggle';children=document.createElement('div');children.className='pf-comment-children';item.thread.append(toggle,children);}
          const collapsed=current.collapsedReplies?.has(id)===true;
          const count=descendantCount(item),label=`${collapsed?'Show':'Hide'} ${count} ${count===1?'reply':'replies'}`;
          toggle.setAttribute('aria-expanded',String(!collapsed));if(toggle.textContent!==label)toggle.textContent=label;
          toggle.onclick=()=>{current.collapsedReplies ||= new Set();if(collapsed)current.collapsedReplies.delete(id);else current.collapsedReplies.add(id);rerender();};
          children.hidden=collapsed;placeFeedNodes(children,item.children.map(child=>child.thread));
        }
        placeFeedNodes(comments,top);
        if(!current.replies.length&&current.checking)comments.textContent='Loading comments…';
      };
      paintComments();feedCardPainters.set(card,paintComments);current.drawnKey=postDrawnKey(current);
      const form=card.querySelector('[data-comment-form]');
      card.querySelector('[data-comment-cancel-reply]')?.addEventListener('click',()=>{current.replyTo='';current.replyToName='';rerender();});
      const send=async(metadata={},text=current.draft,clientId)=>{const mentions=current.mentionApi?.selectedMentions?.() || [];await fetchPost(post,true);await window.ChannelsAPI.feed.comment(orgId(),current.root.id,{text,mention_users:mentions,parent_id:current.replyTo || undefined,client_msg_id:clientId || current.operationId || (current.operationId=globalThis.crypto?.randomUUID?.() || `feed_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`),attachment_ids:(current.attachments || []).map(a=>a.id),metadata:{...(current.audioNote?{audio_note:current.audioNote}:{}),...(current.gif?{giphy:current.gif}:{}),...metadata}});current.draft='';current.attachments=[];current.audioNote=null;current.gif=null;current.operationId='';current.replyTo='';current.replyToName='';await fetchPost(post);};
      if(form)current.mentionApi=bindFeedCommentComposer(form,current,{post,current,error,act,replyTo:current.replyTo,submit:()=>send(),
        identity:()=>post.id+':'+current.replyTo,isCurrent:()=>!!state.root?.contains(card) && current.open}).mentionApi;
    });
  }
  function dynamicHtml(options = {}){
    const entries = ['posts','list'].includes(state.density) ? groupedPosts(feedEntries()) : feedEntries();
    const visibleEntries = entries.slice(0, state.visible);
    const dayGroups = groupedFeedEntries(visibleEntries);
    const selectedCount = state.selected.size;
    // Selected unpaired photos can be added to a project; Delete is for project photos only.
    const selectedUnassigned = state.trashMode ? [] : visibleUnassigned().filter((item) => state.selected.has(item.id));
    const assignAction = selectedUnassigned.length && state.canAssignMedia
      ? `<button type="button" class="pf-action primary" data-selection-assign><i class="fas fa-folder-plus" aria-hidden="true"></i> ${escapeHtml(selectedUnassigned.length === selectedCount ? feedText('feed_unassigned_add','Add to project') : feedText('feed_selection_assign_some','Add {count} to a project',{count:selectedUnassigned.length}))}</button>`
      : '';
    const selectionActions = state.trashMode
      ? `<button type="button" class="pf-action" data-selection-restore><i class="fas fa-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("photos","m_d55efd8791e299"," Restore") ?? " Restore")}</button><button type="button" class="pf-action danger" data-selection-hard-delete><i class="fas fa-trash"></i>${(globalThis.PlatformLanguage?.htmlText("photos","m_4e4c97a39c03c8"," Delete Forever") ?? " Delete Forever")}</button>`
      : `${assignAction}${selectedUnassigned.length === selectedCount ? '' : `<button type="button" class="pf-action danger" data-selection-delete><i class="fas fa-trash"></i>${(globalThis.PlatformLanguage?.htmlText("photos","m_90e27d705bee80"," Delete") ?? " Delete")}</button>`}<div class="pf-download-wrap">
          <button type="button" class="pf-action primary" data-selection-download><i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("photos","m_f3ad10eaad3ccf"," Download") ?? " Download")}</button>
          <div class="pf-download-menu${String(state.downloadMenuOpen ? ' visible' : '')}" data-selection-download-menu>
            <button type="button" data-download-selected-plain>${(globalThis.PlatformLanguage?.htmlText("photos","m_c94e82190b64cc","Without markup") ?? "Without markup")}</button>
            <button type="button" data-download-selected-markup>${(globalThis.PlatformLanguage?.htmlText("photos","m_42e3382f311f77","With markup") ?? "With markup")}</button>
          </div>
        </div>`;
    return `
      ${state.selectionMode ? `<div class="pf-selectionbar">
        <strong>${((v0) => globalThis.PlatformLanguage?.htmlText("photos","m_4b740d0b3ec319",`${v0} selected`,{v0}) ?? `${v0} selected`)(selectedCount)}</strong>
        <div class="pf-selection-actions">
          <button type="button" class="pf-action" data-selection-clear>${(globalThis.PlatformLanguage?.htmlText("photos","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
          ${String(selectionActions)}
        </div>
      </div>` : ''}
      <div class="pf-scroll" data-feed-scroll data-feed-view="${escapeHtml(feedScrollViewKey())}">
        ${state.loading && !state.loaded ? `<div class="pf-loading">${(globalThis.PlatformLanguage?.htmlText("photos","m_d9f4b62b1c74a0","Loading your feed...") ?? "Loading your feed...")}</div>` : ''}
        ${unassignedGroupHtml()}
        ${!state.loading && state.loaded && !entries.length && !visibleUnassigned().length ? `<div class="pf-empty"><i class="fas fa-filter-circle-xmark"></i><strong>${(globalThis.PlatformLanguage?.htmlText("photos","m_1a6a017a3c3609","Nothing matches what is shown") ?? "Nothing matches what is shown")}</strong><div>${(globalThis.PlatformLanguage?.htmlText("photos","m_e66cd5073679a3","Adjust the Shown menu or search to bring more items into your feed.") ?? "Adjust the Shown menu or search to bring more items into your feed.")}</div></div>` : ''}
        ${dayGroups.map(([key, list]) => `<div class="pf-day"><h2 class="pf-day-title">${escapeHtml(dateLabel(key))}</h2><div class="pf-feed-grid">${state.density==='list' && state.listOrganize==='project' ? feedProjectGroupsHtml(list) : state.density === 'posts' ? list.map(feedPostHtml).join('') : state.density === 'list' ? list.map((entry) => feedListEntryHtml(entry)).join('') : feedTileEntriesHtml(list)}</div></div>`).join('')}
        ${entries.length > state.visible ? '<div class="pf-sentinel" data-feed-sentinel></div>' : state.loaded && !state.loading && !state.documentsLoading && entries.length ? '<div class="pf-feed-end" data-feed-end role="status">You’ve reached the end of the available activity.</div>' : ''}
      </div>`;
  }
  // A phone has no Posts view (List and Tiles only), so the toolbar starts with a thin "Write a post" field, left of the
  // view and shown buttons (GP-288); the composer opens from it and grows downward.
  function feedMobilePostHtml(){
    if (!feedIsMobile() || state.density === 'posts' || !state.canPost || !state.views.includes('posts') || state.trashMode) return '';
    const me = state.users.find((user) => user.id === APP.userId) || {};
    return `<button type="button" class="pf-mobile-post" data-feed-compose-open>${avatarHtml({ name:firstText(me.name,'You'), avatar:me.profile_photo_url })}<span>${escapeHtml(feedText('feed_post_prompt','Write a post…'))}</span></button>`;
  }
  // One card per entry; the responsive grid keeps all mobile tiles in two columns.
  function feedTileEntriesHtml(list = []){
    return list.map((entry) => entry.kind === 'manual' ? feedManualEntryHtml(entry) : entry.kind === 'media' ? feedMediaEntryHtml(entry) : entry.kind === 'document' ? feedDocumentEntryHtml(entry) : entry.kind === 'note' ? feedNoteEntryHtml(entry) : feedActivityEntryHtml(entry)).join('');
  }
  // Every Feed entry but a post opens when tapped (GP-116): a document, invoice or receipt in the shared file
  // viewer (never as a download in a new tab), an activity or a note in its project on the tab it is about.
  const FEED_ACTIVITY_PROJECT_TABS = { payments:'money', documents:'docs', engagement:'docs', uploads:'docs', messages:'comms', calls:'comms', scheduling:'schedule', media:'photos' };
  function feedOpenEntryAttr(entry){
    if (!entry || !['document','activity','note'].includes(entry.kind)) return '';
    if (entry.kind !== 'document' && !cleanText(entry.projectId)) return '';
    return ` data-feed-open-entry="${escapeHtml(entry.id)}"`;
  }
  function feedDocumentViewerItem(entry = {}){
    const doc = entry.document || {};
    const url = documentUrl(doc);
    const contentType = firstText(doc.content_type, doc.mime_type).toLowerCase();
    const name = firstText(doc.file_name, doc.title, url);
    const mediaType = contentType.includes('pdf') || /\.pdf(?:$|[?#])/i.test(name) ? 'pdf'
      : contentType.startsWith('image/') || /\.(?:png|jpe?g|gif|webp|avif|heic)(?:$|[?#])/i.test(name) ? 'image'
      : contentType.startsWith('video/') ? 'video' : 'document';
    const item = {
      ...doc,
      id:doc.id,
      media_id:firstText(doc.media_id, doc.mediaId),
      src:url,
      url,
      media_type:mediaType,
      label:doc.title,
      alt:doc.title,
      uploaded_at:firstText(doc.uploaded_at, doc.created_at, doc.updated_at, entry.timestamp),
      tags:[doc.type_label].filter(Boolean),
      __project:entry.project || {},
      __document:doc
    };
    // A file with no media of its own is discussed by its project and document id, as in the project's Docs (GP-68).
    return item.media_id || !entry.projectId ? item : { ...item, comment_document:{ project_id:entry.projectId, document_id:doc.id, title:doc.title } };
  }
  function openFeedDocument(entry = {}){
    const factory = window.FirstMateMarkup?.openMediaViewer || window.FirstMateMarkup?.openPhotoViewer;
    // A document with no file (one made in the document engine) opens in its project's Docs.
    if (!documentUrl(entry.document) || !factory) {
      openProject(entry.project, { groupKey:entry.projectId, tab:'docs' }).catch((error) => {
        console.warn('Could not open document project from Feed', error);
        showToast?.((globalThis.PlatformLanguage?.text("photos","m_3d2585ab4e8b80","Project issue") ?? "Project issue"), error?.message || 'Could not open that project.', false);
      });
      return null;
    }
    const pool = feedEntries().filter((item) => item.kind === 'document' && documentUrl(item.document));
    const index = Math.max(0, pool.findIndex((item) => item.id === entry.id));
    state.activeFeedDocumentViewer?.close?.();
    const viewer = factory({
      photos:pool.map(feedDocumentViewerItem),
      index,
      project:entry.project || {},
      itemNoun:'document',
      collectionNoun:'documents',
      canDelete:() => false,
      onOpenProject:(project) => openProject(project, { tab:'docs' }).catch((error) => console.warn('Could not open document project', error)),
      onClose:() => { if (state.activeFeedDocumentViewer === viewer) state.activeFeedDocumentViewer = null; }
    });
    state.activeFeedDocumentViewer = viewer;
    return viewer;
  }
  function openFeedEntry(entry){
    if (!entry) return null;
    if (entry.kind === 'document') return openFeedDocument(entry);
    if (!['activity','note'].includes(entry.kind) || !cleanText(entry.projectId)) return null;
    const tab = entry.kind === 'activity' ? FEED_ACTIVITY_PROJECT_TABS[feedActivityCategory(entry.event)] || 'map' : 'map';
    openProject(entry.project, { groupKey:entry.projectId, tab }).catch((error) => {
      console.warn('Could not open project from Feed', error);
      showToast?.((globalThis.PlatformLanguage?.text("photos","m_3d2585ab4e8b80","Project issue") ?? "Project issue"), error?.message || 'Could not open that project.', false);
    });
    return null;
  }
  async function openFeedViewerAt(index, options = {}){
    const items = filteredItems();
    const safeIndex = Math.max(0, Math.min(Number(index || 0), Math.max(0, items.length - 1)));
    const item = items[safeIndex];
    if (!item) return null;
    if (projectRouteId(item.project)) {
      state.openingProjectFromFeedViewer = true;
      try {
        state.activeFeedViewer?.close?.();
        await openProject(item.project, { tab:'photos', photo:mediaRouteId(item.photo), fromFeedViewer:true });
      } catch (error) {
        console.warn('Could not open photo project', error);
        showToast?.((globalThis.PlatformLanguage?.text("photos","m_6c0b3254cc1aac","Project unavailable") ?? "Project unavailable"), error?.message || 'Could not open this project.', false);
      } finally {
        state.openingProjectFromFeedViewer = false;
      }
      return null;
    }
    if (!options.fromRoute) updatePhotoRoute(item, 'feed', { history:'push', source:'photo-open' });
    if (state.activeFeedViewer) {
      state.closingFeedViewerFromRoute = true;
      state.activeFeedViewer.close?.();
    }
    // An unpaired photo opens among the other unpaired photos, with "Add to project" and no Delete.
    const pool = items.filter((entry) => !!entry.unassigned === !!item.unassigned);
    state.activeFeedViewer = window.FirstMateMarkup?.openPhotoViewer?.({
      photos: pool.map((entry) => ({ ...entry.photo, __project: entry.project })),
      index: Math.max(0, pool.indexOf(item)),
      ...(item.unassigned ? unassignedViewerOptions() : {}),
      project: item.project || {},
      onOpenProject: async (project) => {
        state.openingProjectFromFeedViewer = true;
        try {
          await openProject(project, { fromFeedViewer:true });
        } catch (error) {
          console.warn('Could not open photo project', error);
          showToast?.((globalThis.PlatformLanguage?.text("photos","m_6c0b3254cc1aac","Project unavailable") ?? "Project unavailable"), error?.message || 'Could not open this project.', false);
        } finally {
          state.openingProjectFromFeedViewer = false;
        }
      },
      onChange: ({ photo, project }) => updatePhotoRoute({ photo, project: project || photo?.__project || item.project }, 'feed'),
      onTagsChange: ({ photo, tags }) => saveMediaTags(photo, tags),
      onClose: () => {
        state.routeRestoreKey = '';
        state.activeFeedViewer = null;
        if (!state.closingFeedViewerFromRoute && !state.openingProjectFromFeedViewer) closePhotoRoute('feed');
        state.closingFeedViewerFromRoute = false;
      },
      onDeletePhoto: async (photo) => {
        const currentItems = filteredItems();
        const currentItem = currentItems.find((entry) => photoIdentity(entry.photo) === photoIdentity(photo)) || currentItems[safeIndex];
        if (!currentItem) return { count: 0, bytes: 0 };
        const result = await trashItems([currentItem]);
        setSelectionMode(false);
        render();
        return result;
      }
    });
    return state.activeFeedViewer;
  }
  function restoreFeedPhotoRoute(){
    const route = window.Portal?.routeState?.get?.() || {};
    if (!route.photo || route.photoScope !== 'feed') {
      if (state.activeFeedViewer) {
        state.closingFeedViewerFromRoute = true;
        state.activeFeedViewer.close?.();
      }
      state.routeRestoreKey = '';
      return;
    }
    if (route.tab && route.tab !== TAB_ID) return;
    const key = `${route.photoScope}:${route.photo}`;
    if (state.routeRestoreKey === key) return;
    const items = filteredItems();
    const index = items.findIndex((item) => mediaRouteId(item.photo) === route.photo || item.id.endsWith(`::${route.photo}`));
    if (index < 0) return;
    state.routeRestoreKey = key;
    window.setTimeout(() => openFeedViewerAt(index, { fromRoute: true }), 0);
  }
  function feedScrollViewKey(){
    return JSON.stringify([state.density,state.listOrganize,[...state.feedHidden].sort().join(','),state.departmentId || '',state.query,[...state.visibleActivity].sort(),[...state.visibleMedia].sort(),[...state.visibleDocuments].sort(),[...state.visibleTags].sort()]);
  }
  function captureFeedScroll(){
    const scroll=state.root?.querySelector('[data-feed-scroll]');
    if(!scroll || scroll.dataset.feedView!==feedScrollViewKey())return null;
    const top=scroll.getBoundingClientRect().top;
    const rows=[...scroll.querySelectorAll('[data-feed-entry],[data-feed-post]')];
    const anchor=rows.find(row=>row.getBoundingClientRect().bottom>top+1);
    return {top:scroll.scrollTop,left:scroll.scrollLeft,key:anchor?.dataset.feedEntry || anchor?.dataset.feedPost,offset:anchor?anchor.getBoundingClientRect().top-top:0,
      expanded:rows.filter(row=>row.querySelector('.pf-note.expanded')).map(row=>row.dataset.feedEntry || row.dataset.feedPost)};
  }
  function restoreFeedScroll(snapshot){
    if(!snapshot)return;
    const scroll=state.root?.querySelector('[data-feed-scroll]');if(!scroll)return;
    const rows=[...scroll.querySelectorAll('[data-feed-entry],[data-feed-post]')];
    for(const row of rows){
      if(!snapshot.expanded.includes(row.dataset.feedEntry || row.dataset.feedPost))continue;
      const note=row.querySelector('.pf-note.expandable');note?.classList.add('expanded');
      const toggle=note?.querySelector('[data-feed-note-toggle]');toggle?.setAttribute('aria-expanded','true');toggle?.setAttribute('aria-label','Collapse note');
    }
    scroll.scrollTop=snapshot.top;scroll.scrollLeft=snapshot.left;
    const anchor=rows.find(row=>(row.dataset.feedEntry || row.dataset.feedPost)===snapshot.key);
    if(anchor)scroll.scrollTop+=anchor.getBoundingClientRect().top-scroll.getBoundingClientRect().top-snapshot.offset;
  }
  function renderDynamic(options = {}){
    const dynamic = state.root?.querySelector?.('[data-photo-feed-dynamic]');
    if (!dynamic) return render();
    const snapshot=captureFeedScroll(),scroll=dynamic.querySelector('[data-feed-scroll]');
    const next=document.createElement('div');next.innerHTML=dynamicHtml(options);
    if(snapshot && scroll){
      const replacement=next.querySelector('[data-feed-scroll]');
      scroll.replaceChildren(...replacement.childNodes);replacement.replaceWith(scroll);
    }
    for(const current of state.posts.values()){current.mentionApi?.destroy?.();current.mentionApi=null;}
    dynamic.replaceChildren(...next.childNodes);
    bindDynamic(options);
    restoreFeedScroll(snapshot);
    syncFeedState();
  }
  /* What the feed's rules need to know about its own markup, as an attribute and a class set here rather than
   * `.pf-wrap:has(.pf-feed-grid)` or `:has(.pf-overlay)`, which slow every style recalculation in the page (GP-440):
   * whether any day's grid is drawn, and whether a menu, the composer or the selection bar covers the camera bar. */
  function syncFeedState(){
    const root = state.root;
    if (!root) return;
    const wrap = root.querySelector('.pf-wrap[data-pf-page="feed"]');
    wrap?.toggleAttribute('data-feed-grid', !!wrap.querySelector('.pf-feed-grid'));
    root.classList.toggle('pf-feed-covered', !!root.querySelector('.pf-shown-menu,.pf-overlay,.pf-selectionbar'));
  }
  function shownGroupHtml(group, title, icon, items = [], selected = new Set()){
    const allSelected = items.length > 0 && items.every((item) => selected.has(item.id));
    const count = items.filter((item) => selected.has(item.id)).length;
    return `
      <section class="pf-shown-section">
        <div class="pf-shown-section-head">
          <span><i class="fas ${String(icon)}"></i><strong>${String(escapeHtml(title))}</strong><em>${((v2,v3) => globalThis.PlatformLanguage?.htmlText("photos","m_f624acebda7242",`${v2} of ${v3}`,{v2,v3}) ?? `${v2} of ${v3}`)(count,items.length)}</em></span>
          <button type="button" data-feed-filter-group="${String(escapeHtml(group))}" data-filter-group-action="${String(allSelected ? 'none' : 'all')}">${String(allSelected ? 'Hide all' : 'Show all')}</button>
        </div>
        <div class="pf-shown-options">
          ${String(items.map((item) => `<button type="button" class="${selected.has(item.id) ? 'active' : ''}" data-feed-filter-group="${escapeHtml(group)}" data-feed-filter-id="${escapeHtml(item.id)}" aria-pressed="${selected.has(item.id) ? 'true' : 'false'}"><span class="pf-shown-check"><i class="fas fa-check"></i></span><i class="fas ${escapeHtml(item.icon)}"></i><span>${escapeHtml(feedFilterLabel(item,group))}</span></button>`).join(''))}
        </div>
      </section>`;
  }
  function shownMenuHtml(){
    if (!state.shownMenuOpen) { state.shownMenuEntered = false; return ''; }
    // The sheet slides in when it opens, not again on each re-render while it is open.
    const enter = !state.shownMenuEntered;
    state.shownMenuEntered = true;
    return `
      <div class="pf-shown-menu${enter ? ' pf-sheet-enter' : ''}" data-feed-shown-menu>
        <div class="pf-shown-head"><div><strong>${escapeHtml(feedText('feed_shown_title','Shown in the feed'))}</strong><span>${escapeHtml(feedText('feed_shown_hint','Checked items show; unchecked ones are hidden.'))}</span></div><button type="button" data-feed-shown-close aria-label="Close"><i class="fas fa-xmark"></i></button></div>
        ${state.density==='list'&&feedIsMobile()?`<div class="pf-shown-sort"><div class="pf-list-segment" role="group" aria-label="Sort feed by"><button type="button" data-feed-list-organize="time" aria-pressed="${state.listOrganize==='time'}" class="${state.listOrganize==='time'?'active':''}"><i class="fas fa-clock" aria-hidden="true"></i>Time</button><button type="button" data-feed-list-organize="project" aria-pressed="${state.listOrganize==='project'}" class="${state.listOrganize==='project'?'active':''}"><i class="fas fa-folder" aria-hidden="true"></i>Project</button></div></div>`:''}
        ${feedPresetsHtml()}
        <div class="pf-shown-options pf-activity-options">${ACTIVITY_FILTERS.map(item=>`<button type="button" class="${state.visibleActivity.has(item.id)?'active':''}" data-feed-filter-group="activity" data-feed-filter-id="${escapeHtml(item.id)}" aria-pressed="${state.visibleActivity.has(item.id)}"><span class="pf-shown-check"><i class="fas fa-check"></i></span><i class="fas ${escapeHtml(item.icon)}"></i><span>${escapeHtml(feedFilterLabel(item,'activity'))}</span></button>`).join('')}</div>
        ${feedAudienceHtml()}
        ${feedIsMobile()&&!state.presetEditing?`<div class="pf-shown-foot"><button type="button" class="pf-shown-reset" data-feed-shown-reset${!state.feedHidden.size&&state.visibleActivity.size===DEFAULT_ACTIVITY_FILTERS.length&&DEFAULT_ACTIVITY_FILTERS.every(id=>state.visibleActivity.has(id))?' disabled':''}>${escapeHtml(feedText('feed_filters_reset','Reset'))}</button><button type="button" class="pf-shown-done" data-feed-shown-done>${escapeHtml(feedText('feed_filters_done','Done'))}</button></div>`:''}
      </div>`;
  }
  // GP-233: "Activity from" is a list of boxes, all on by default: company-wide activity, then each department.
  // Most companies have a few departments; a search shows above the list only when there are more than fit.
  function feedAudienceHtml(){
    const departments=state.departments || [];
    if (!departments.length) return '';
    const items=[{id:'company',label:feedText('feed_audience_company','Company activity'),icon:'fa-building'},...departments.map(department=>({id:department.id,label:department.label,icon:'fa-users',department:true}))];
    const on=items.filter(item=>!state.feedHidden.has(item.id)).length;
    const mine=departments.filter(department=>state.memberDepartmentIds.includes(department.id)).map(department=>department.id);
    const onlyMine=mine.length>0&&items.every(item=>mine.includes(item.id)!==state.feedHidden.has(item.id));
    const search=departments.length>FEED_AUDIENCE_SEARCH_AT;
    const query=search?cleanText(state.audienceQuery).toLowerCase():'';
    return `
      <section class="pf-shown-section pf-feed-audience" data-feed-audience-section>
        <div class="pf-shown-section-head">
          <span><i class="fas fa-people-group"></i><strong>${escapeHtml(feedText('feed_audience_title','Activity from'))}</strong><em>${((v2,v3) => globalThis.PlatformLanguage?.htmlText("photos","m_f624acebda7242",`${v2} of ${v3}`,{v2,v3}) ?? `${v2} of ${v3}`)(on,items.length)}</em></span>
          <div class="pf-feed-audience-actions">${mine.length&&!onlyMine?`<button type="button" data-feed-audience-action="mine">${escapeHtml(feedText('feed_audience_mine','Only my departments'))}</button>`:''}<button type="button" data-feed-audience-action="${on===items.length?'none':'all'}">${on===items.length?'Hide all':'Show all'}</button></div>
        </div>
        ${search?`<label class="pf-feed-audience-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-feed-audience-search value="${escapeHtml(state.audienceQuery)}" placeholder="${escapeHtml(feedText('feed_audience_find','Find a department'))}" aria-label="${escapeHtml(feedText('feed_audience_find','Find a department'))}"></label>`:''}
        <div class="pf-shown-options pf-feed-audience-options">
          ${items.map(item=>`<button type="button" class="${state.feedHidden.has(item.id)?'':'active'}" data-feed-audience="${escapeHtml(item.id)}" aria-pressed="${!state.feedHidden.has(item.id)}"${item.department&&query&&!item.label.toLowerCase().includes(query)?' hidden':''}><span class="pf-shown-check"><i class="fas fa-check"></i></span><i class="fas ${item.icon}"></i><span>${escapeHtml(item.label)}</span></button>`).join('')}
        </div>
      </section>`;
  }
  function feedPostFormatBarHtml(){
    return '<div data-feed-format-mount></div>';
  }
  function feedComposerHtml(){
    if(!state.composerOpen){state.composerEntered=false;return '';}
    const previews=state.composerFiles.map((file,index)=>file.type.startsWith('image/')
      ? `<div class="pf-image-preview"><button type="button" data-feed-compose-preview="${index}" aria-label="Preview ${escapeHtml(file.name)}"><img src="${escapeHtml(state.composerPreviewUrls.get(file) || '')}" alt="${escapeHtml(file.name)}"></button><button type="button" data-feed-compose-remove="${index}" aria-label="Remove ${escapeHtml(file.name)}">×</button></div>`
      : `<div class="pf-file-preview"><i class="fas fa-paperclip"></i><span>${escapeHtml(file.name)}</span><button type="button" data-feed-compose-remove="${index}" aria-label="Remove ${escapeHtml(file.name)}">×</button></div>`).join('');
    const enlarged=state.composerFiles[state.composerPreviewIndex];
    // On a phone it grows down from the "Write a post" field when it opens, not again on each re-render while open.
    const top=feedIsMobile()&&Number.isFinite(state.composerTop)?` style="--pf-compose-top:${state.composerTop}px"`:'';
    const enter=!state.composerEntered;
    state.composerEntered=true;
    return `<div class="pf-overlay${enter?' pf-compose-enter':''}"${top}><form class="pf-dialog" data-feed-compose role="dialog" aria-modal="true" aria-label="Create a post">
      <header><strong>Create a post</strong><button type="button" data-feed-compose-close aria-label="Close">×</button></header>
      <div class="pf-compose-author">${avatarHtml({name:firstText(state.users.find(user=>user.id===APP.userId)?.name,'You'),avatar:state.users.find(user=>user.id===APP.userId)?.profile_photo_url})}<div class="pf-compose-author-copy"><strong>${escapeHtml(firstText(state.users.find(user=>user.id===APP.userId)?.name,'You'))}</strong><label class="pf-compose-audience">Post to <span class="pf-compose-audience-picker"><span>${escapeHtml(state.composerDepartment ? `${state.departments.find(department=>department.id===state.composerDepartment)?.label || 'Department'} department` : 'everyone in the company')}</span><i class="fas fa-chevron-down" aria-hidden="true"></i><select data-feed-compose-scope aria-label="Post audience"><option value="" ${!state.composerDepartment?'selected':''}>everyone in the company</option>${state.postDepartments.map(department=>`<option value="${escapeHtml(department.id)}" ${state.composerDepartment===department.id?'selected':''}>${escapeHtml(department.label)} department</option>`).join('')}</select></span></label></div></div>
      <div class="pf-compose-message">${feedPostFormatBarHtml()}<div data-feed-compose-editor-mount></div><div class="pf-post-compose-bottom"><div class="pf-post-compose-tools">${feedComposerToolsHtml('feed-compose')}</div><button type="submit" class="pf-action primary" ${state.composerBusy?'disabled':''}>${state.composerBusy?'Posting…':'Post'}</button></div><div class="pf-mention-menu" data-feed-compose-mention-menu hidden></div></div><div data-feed-compose-dictation-mount></div><div data-feed-compose-audio-mount></div>
      <div data-feed-compose-gif-preview ${state.composerGif ? '' : 'hidden'}>${window.FirstMateGifWidgets?.renderDraftHtml(state.composerGif) || ''}</div>
      ${previews?`<div class="pf-dialog-files">${previews}</div>`:''}
    </form>${enlarged?.type.startsWith('image/')?`<div class="pf-image-lightbox" data-feed-image-lightbox role="dialog" aria-modal="true" aria-label="Image preview"><div class="pf-image-lightbox-panel"><header><strong>${escapeHtml(enlarged.name)}</strong><button type="button" data-feed-preview-close aria-label="Close image preview">×</button></header><img src="${escapeHtml(state.composerPreviewUrls.get(enlarged) || '')}" alt="${escapeHtml(enlarged.name)}"></div></div>`:''}</div>`;
  }
  // ── Photos with no project: the Unassigned group, pairing, and the phone camera (Feed page only) ──
  // Unpaired photos are organization media in the photos slot (catalog.unassigned_media). They show in one group at
  // the top of the Feed on every device, open and select like any Feed photo, and are paired with a project by
  // POST media/assign (projects/media-assignment.ts); the catalog is then fetched again so they join the project.
  // On a phone the Feed has the shared camera bar (FirstMateCamera), full screen and with every mode the project
  // camera has (GP-287); its photos and videos upload unpaired, one batch per camera session, and the step after Done
  // asks for a project. A walkthrough is saved as a note on the project picked there.
  const ASSIGN_BATCH_LIMIT = 100;
  const UNASSIGNED_BATCHES_SHOWN = 5;
  // A catalogued message gets `vars`; an uncatalogued key returns its fallback as given, so it is filled in first.
  function feedText(key, fallback, vars){
    const english = vars ? String(fallback).replace(/\{(\w+)\}/g, (match, name) => String(vars[name] ?? match)) : String(fallback);
    const text = globalThis.PlatformLanguage?.text?.('photos', key, english, vars);
    return text != null ? String(text) : english;
  }
  function photoCountText(count){
    return Number(count) === 1 ? feedText('feed_photo_count_one','1 photo') : feedText('feed_photo_count','{count} photos',{count});
  }
  function unassignedBatchKey(photo = {}){
    const meta = objectValue(photo.metadata);
    const author = firstText(meta.uploaded_by_user_id, photo.uploaded_by_user_id, 'someone');
    const batch = firstText(meta.upload_batch_id, meta.batch_id, photo.upload_batch_id);
    if (batch) return `${author}:${batch}`;
    const at = Date.parse(photoUploadedAt(photo));
    return `${author}:${Number.isFinite(at) ? Math.floor(at / 300000) : photoIdentity(photo)}`;
  }
  function buildUnassignedItems(media = []){
    const departments = new Map();
    const references = media.map((entry) => {
      const reference = mediaReferenceFromItem(entry);
      if (reference) departments.set(firstText(reference.media_id, reference.id), Array.isArray(entry.department_ids) ? entry.department_ids.map(cleanText).filter(Boolean) : []);
      return reference;
    }).filter(Boolean);
    return normalizePhotos({ photos:references })
      .filter((photo) => !isPhotoTrashed(photo))
      .map((photo) => {
        const mediaId = firstText(photo.media_id, photo.id);
        const uploadedAt = photoUploadedAt(photo);
        const item = { id:`unassigned::${mediaId}`, unassigned:true, mediaId, project:{}, projectId:'', projectTitle:feedText('feed_unassigned_title','Unassigned'), projectAddress:'', projectSubtitle:'', photo, uploadedAt, dateKey:dateKey(uploadedAt), batchKey:unassignedBatchKey(photo), departmentIds:departments.get(mediaId) || [], search:'' };
        return { ...item, search:searchableText(item) };
      })
      .filter((item) => item.mediaId)
      .sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
  }
  function visibleUnassigned(){
    if (state.trashMode || !Array.isArray(state.unassigned)) return [];
    const query = cleanText(state.query).toLowerCase();
    return state.unassigned
      .filter(feedMediaItemShown)
      .filter((item) => feedEntryInScope({ kind:'media', media:item.departmentIds.length ? { ...item.photo, department_ids:item.departmentIds } : item.photo }))
      .filter((item) => !query || item.search.includes(query));
  }
  function unassignedTileHtml(item, index){
    const selected = state.selected.has(item.id);
    return `<button type="button" class="pf-thumb${selected ? ' selected' : ''}" data-photo-feed-id="${escapeHtml(item.id)}" aria-pressed="${selected ? 'true' : 'false'}" aria-label="${escapeHtml(feedText('feed_unassigned_open','Open unassigned photo {number}',{number:index + 1}))}"><span class="pf-select" data-photo-select="${escapeHtml(item.id)}"><i class="fas fa-check"></i></span>${mediaThumbHtml(item)}${offlineWaitSlotHtml(item.photo)}</button>`;
  }
  function unassignedGroupHtml(){
    const items = visibleUnassigned();
    if (!items.length) return '';
    const batches = new Map();
    items.forEach((item) => {
      if (!batches.has(item.batchKey)) batches.set(item.batchKey, []);
      batches.get(item.batchKey).push(item);
    });
    const all = [...batches.entries()];
    const shown = state.unassignedAll ? all : all.slice(0, UNASSIGNED_BATCHES_SHOWN);
    let index = 0;
    // Each batch is its own card, marked by a small Unassigned flag that is also its Add to project (GP-62).
    const flagLabel = escapeHtml(feedText('feed_unassigned_title','Unassigned'));
    return `<section class="pf-unassigned" data-feed-unassigned aria-labelledby="pfUnassignedTitle">
      <h2 class="pf-unassigned-title" id="pfUnassignedTitle">${flagLabel}: ${escapeHtml(feedText('feed_unassigned_count','{photos} not in a project yet',{photos:photoCountText(items.length)}))}</h2>
      ${shown.map(([key, list]) => {
        const first = list[0];
        const author = postAuthor({ kind:'media', media:first.photo, source:{ author:firstText(first.photo?.metadata?.uploaded_by_user_id, first.photo?.uploaded_by_user_id, uploader(first.photo).id) } });
        return `<article class="pf-unassigned-batch" data-feed-unassigned-batch="${escapeHtml(key)}" data-count="${list.length > 2 ? 'many' : list.length}">
          <div class="pf-unassigned-batch-head">${actorAvatarHtml(author,'fa-camera')}<div class="pf-unassigned-batch-copy"><strong>${escapeHtml(feedText('feed_unassigned_batch','{name} took {photos}',{name:author.name, photos:photoCountText(list.length)}))}</strong><time datetime="${escapeHtml(first.uploadedAt)}">${escapeHtml(feedListTime(first.uploadedAt))}</time></div>${state.canAssignMedia
            ? `<button type="button" class="pf-unassigned-flag" data-feed-unassigned-assign="${escapeHtml(key)}" aria-label="${flagLabel}. ${escapeHtml(feedText('feed_unassigned_add','Add to project'))}" title="${escapeHtml(feedText('feed_unassigned_add','Add to project'))}"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${flagLabel}</span><i class="fas fa-folder-plus pf-unassigned-flag-add" aria-hidden="true"></i></button>`
            : `<span class="pf-unassigned-flag"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${flagLabel}</span></span>`}</div>
          <div class="pf-unassigned-strip">${list.map((item) => unassignedTileHtml(item, index++)).join('')}</div>
        </article>`;
      }).join('')}
      ${all.length > UNASSIGNED_BATCHES_SHOWN ? `<button type="button" class="pf-unassigned-all" data-feed-unassigned-all aria-expanded="${state.unassignedAll}">${escapeHtml(state.unassignedAll ? feedText('feed_unassigned_fewer','Show fewer') : feedText('feed_unassigned_all','Show all {count} uploads',{count:all.length}))}</button>` : ''}
    </section>`;
  }
  function unassignedItemForPhoto(photo = {}){
    const id = photoIdentity(photo);
    return (state.unassigned || []).find((item) => item.mediaId === id || photoIdentity(item.photo) === id) || null;
  }
  function unassignedViewerOptions(){
    return {
      canDelete: false,
      actions: [{
        id: 'feed_add_to_project',
        label: feedText('feed_unassigned_add','Add to project'),
        icon: 'folder-plus',
        visible: ({ photo }) => state.canAssignMedia && !!unassignedItemForPhoto(photo),
        onClick: async ({ photo, viewer }) => {
          const item = unassignedItemForPhoto(photo);
          if (!item) return;
          (viewer || state.activeFeedViewer)?.close?.();
          await openAssignSheet([item]);
        }
      }]
    };
  }

  // The project picker: the person's recent and nearby projects, a search, and one tap to pair.
  const RECENT_PROJECTS_KEY = () => `fm:recent-projects:${orgId()}:${window.Portal?.cfg?.userId || APP.userId || window.__APP?.userId || 'session'}`;
  function recentProjectIds(){
    try { return JSON.parse(sessionStorage.getItem(RECENT_PROJECTS_KEY()) || '[]').map(cleanText).filter(Boolean); } catch (error) { return []; }
  }
  function rememberRecentProject(id){
    // The same list the shared project selector keeps, so a project picked here is offered there too.
    try { sessionStorage.setItem(RECENT_PROJECTS_KEY(), JSON.stringify([id, ...recentProjectIds().filter((entry) => entry !== id)].slice(0, 6))); } catch (error) {}
  }
  function projectCoords(project = {}){
    const location = objectValue(project.location), geo = objectValue(project.geo);
    const lat = Number(project.lat ?? project.latitude ?? location.lat ?? location.latitude ?? geo.lat);
    const lng = Number(project.lng ?? project.longitude ?? project.lon ?? location.lng ?? location.longitude ?? geo.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
  }
  function projectChoice(project = {}){
    const id = cleanText(project.id || project.platform_project_id || project.base_project_id);
    const cover = normalizePhotos(project).find((photo) => galleryMediaType(photo) === 'photo' && !isPhotoTrashed(photo));
    return { id, title:projectTitle(project) || id, subtitle:projectSubtitle(project), cover:cover ? photoThumb({ photo:cover }) : '', coords:projectCoords(project) };
  }
  function localProjectChoice(id){
    const project = (state.projects || []).find((entry) => sameProjectId(entry, id));
    return project ? projectChoice(project) : null;
  }
  function searchProjectChoices(result = {}){
    return (Array.isArray(result?.results) ? result.results : [])
      .filter((row) => !row.type || row.type === 'project')
      .map((row) => {
        const id = cleanText(row.project_id || row.id);
        const local = localProjectChoice(id);
        return local ? { ...local, title:local.title || cleanText(row.title) } : { id, title:firstText(row.title, id), subtitle:cleanText(row.subtitle), cover:'', coords:null };
      })
      .filter((row) => row.id);
  }
  function uniqueChoices(rows = []){
    const seen = new Set();
    return rows.filter((row) => row && row.id && !seen.has(row.id) && seen.add(row.id));
  }
  function distanceBetween(a, b){
    const rad = (value) => value * Math.PI / 180;
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }
  function distanceText(meters){
    const imperial = /^en-(US|LR|MM)$/i.test(navigator.language || 'en-US');
    if (imperial) {
      const miles = meters / 1609.344;
      return miles < 0.1 ? feedText('feed_assign_here','Here') : feedText('feed_assign_miles','{distance} mi',{distance:miles < 10 ? miles.toFixed(1) : Math.round(miles)});
    }
    const km = meters / 1000;
    return km < 0.15 ? feedText('feed_assign_here','Here') : feedText('feed_assign_km','{distance} km',{distance:km < 10 ? km.toFixed(1) : Math.round(km)});
  }
  async function currentPosition(ask){
    if (!navigator.geolocation) return null;
    if (!ask) {
      const permission = await navigator.permissions?.query?.({ name:'geolocation' }).catch(() => null);
      if (permission?.state !== 'granted') return null;
    }
    return new Promise((resolve) => navigator.geolocation.getCurrentPosition(
      (position) => resolve({ lat:position.coords.latitude, lng:position.coords.longitude }),
      (error) => resolve(ask ? { error } : null),
      { enableHighAccuracy:false, timeout:8000, maximumAge:300000 }
    ));
  }
  function assignMediaRequest(projectId, mediaIds){
    if (!window.PlatformAPI?.request) return Promise.reject(new Error(feedText('feed_assign_unavailable','Adding photos to a project is not available here.')));
    return window.PlatformAPI.request(`/organizations/${encodeURIComponent(orgId())}/media/assign`, { method:'POST', body:{ project_id:projectId, media_ids:mediaIds } });
  }
  async function stillUnassignedIds(ids = []){
    const result = await window.PlatformAPI.request(`/organizations/${encodeURIComponent(orgId())}/media?unassigned=true`);
    const open = new Set((Array.isArray(result?.media) ? result.media : []).map((item) => cleanText(item.id || item.media_id)));
    return ids.filter((id) => open.has(id));
  }
  function assignErrorText(code, error, project = {}){
    if (code === 'project_manage_denied') return feedText('feed_assign_error_denied','You can’t add photos to {project}. Pick another project, or ask someone who manages it.',{project:project.title || ''});
    if (code === 'project_not_found') return feedText('feed_assign_error_project','That project isn’t available any more. Pick another one.');
    if (code === 'media_write_denied') return feedText('feed_assign_error_write','You can’t move one of these photos.');
    if (code === 'media_assigned_elsewhere') return feedText('feed_assign_error_elsewhere','One of these photos is already in another project.');
    if (code === 'media_not_found') return feedText('feed_assign_error_missing','One of these photos is no longer available.');
    if (!error?.status) return feedText('feed_assign_error_network','Couldn’t reach FirstMate. Check your connection and try again.');
    return feedText('feed_assign_error','The photos weren’t added. {reason}',{reason:cleanText(error?.message) || feedText('feed_assign_try_again','Try again.')});
  }
  /*
   * Renders the picker into `host` and resolves { kind:'assigned', project, ids } once photos are paired, or
   * { kind:'left' } when the person keeps them unassigned. config: mediaIds(say) → ids to pair (may wait for
   * uploads), thumbnails, describe() → the summary line, hint, leaveLabel, leaveIcon, warning() → a standing note,
   * allowEmpty → a project may be picked with no photos (a camera session that only took a walkthrough).
   */
  function mountAssignPicker(host, config = {}){
    let ids = Array.isArray(config.ids) ? config.ids.slice() : null;
    let query = '', searchRows = null, searchFailed = false, recentRows = null, position = null, locating = false;
    let busy = false, settled = false, ticket = 0, timer = 0, rows = new Map();
    const dropped = new Set();
    const thumbs = (config.thumbnails || []).filter(Boolean).slice(0, 4);
    host.innerHTML = `<div class="pf-assign" data-feed-assign>
      <div class="pf-assign-summary">${thumbs.length ? `<span class="pf-assign-thumbs" aria-hidden="true">${thumbs.map((src) => `<img src="${escapeHtml(src)}" alt="">`).join('')}</span>` : ''}<div><strong data-assign-count></strong><span>${escapeHtml(config.hint || feedText('feed_assign_hint','Pick the project these belong to.'))}</span></div></div>
      <label class="pf-assign-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-assign-search placeholder="${escapeHtml(feedText('feed_assign_search','Search projects'))}" aria-label="${escapeHtml(feedText('feed_assign_search','Search projects'))}" autocomplete="off" enterkeyhint="search"></label>
      <div class="pf-assign-status" data-assign-status aria-live="polite"></div>
      <div class="pf-assign-list" data-assign-list></div>
      <div class="pf-assign-foot"><button type="button" class="pf-assign-leave" data-assign-leave><i class="fas ${escapeHtml(config.leaveIcon || 'fa-inbox')}" aria-hidden="true"></i><span>${escapeHtml(config.leaveLabel || feedText('feed_assign_leave','Leave unassigned'))}</span></button></div>
    </div>`;
    const list = host.querySelector('[data-assign-list]'), status = host.querySelector('[data-assign-status]');
    const input = host.querySelector('[data-assign-search]'), leave = host.querySelector('[data-assign-leave]'), count = host.querySelector('[data-assign-count]');
    let resolveOutcome;
    const outcome = new Promise((resolve) => { resolveOutcome = resolve; });
    const summary = () => { count.textContent = config.describe?.(ids) || photoCountText(ids?.length || 0); };
    const summaryTimer = typeof config.describe === 'function' ? setInterval(() => { if (!host.isConnected) clearInterval(summaryTimer); else summary(); }, 400) : 0;
    summary();
    function finish(value){
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(summaryTimer);
      resolveOutcome(value);
    }
    function say(text, tone = ''){
      status.className = `pf-assign-status${tone ? ` ${tone}` : ''}`;
      status.setAttribute('aria-live', tone === 'error' ? 'assertive' : 'polite');
      status.innerHTML = text ? `${tone === 'busy' ? '<span class="pf-assign-spin" aria-hidden="true"></span>' : tone ? `<i class="fas ${tone === 'error' ? 'fa-circle-exclamation' : 'fa-triangle-exclamation'}" aria-hidden="true"></i>` : ''}<span>${escapeHtml(text)}</span>` : '';
    }
    const standing = () => { const note = config.warning?.(); if (note) say(note, 'warn'); else if (!busy) say(''); };
    const section = (title, items, extra = '') => `<div class="pf-assign-section"><span>${escapeHtml(title)}</span>${extra}</div>${items.map(rowHtml).join('')}`;
    function rowHtml(row){
      rows.set(row.id, row);
      const distance = position && !position.error && row.coords ? distanceText(distanceBetween(position, row.coords)) : '';
      const subtitle = [distance, row.subtitle].filter(Boolean).join(' · ');
      return `<button type="button" class="pf-assign-row" data-assign-project="${escapeHtml(row.id)}"${busy ? ' disabled' : ''}><span class="pf-assign-cover" aria-hidden="true">${row.cover ? `<img loading="lazy" src="${escapeHtml(row.cover)}" alt="">` : '<i class="fas fa-house"></i>'}</span><span class="pf-assign-copy"><strong>${escapeHtml(row.title)}</strong>${subtitle ? `<small>${escapeHtml(subtitle)}</small>` : ''}</span><span class="pf-assign-go" aria-hidden="true"><i class="fas fa-chevron-right"></i></span></button>`;
    }
    function nearbyRows(){
      if (!position || position.error) return [];
      return (state.projects || []).map((project) => ({ project, coords:projectCoords(project) })).filter((entry) => entry.coords)
        .map((entry) => ({ ...entry, meters:distanceBetween(position, entry.coords) }))
        .filter((entry) => entry.meters <= 3200)
        .sort((a, b) => a.meters - b.meters).slice(0, 3).map((entry) => projectChoice(entry.project)).filter((row) => row.id);
    }
    function renderList(){
      rows = new Map();
      const empty = (text) => `<div class="pf-assign-empty">${escapeHtml(text)}</div>`;
      if (query) {
        if (searchRows === null) { list.innerHTML = `<div class="pf-assign-empty"><span class="pf-assign-spin" aria-hidden="true"></span> ${escapeHtml(feedText('feed_assign_searching','Searching…'))}</div>`; return; }
        if (searchFailed) { list.innerHTML = empty(feedText('feed_assign_search_failed','Search isn’t working right now. Try again in a moment.')); return; }
        list.innerHTML = searchRows.length ? section(feedText('feed_assign_results','Projects'), searchRows) : empty(feedText('feed_assign_no_match','No projects match “{query}”.',{query}));
        return;
      }
      const nearby = nearbyRows();
      const canLocate = !!navigator.geolocation && !position && (state.projects || []).some((project) => projectCoords(project));
      const locate = canLocate ? `<button type="button" data-assign-locate${locating ? ' disabled' : ''}><i class="fas fa-location-crosshairs" aria-hidden="true"></i> ${escapeHtml(locating ? feedText('feed_assign_locating','Finding you…') : feedText('feed_assign_nearby_button','Show nearby'))}</button>` : '';
      const recent = (recentRows || []).filter((row) => !nearby.some((entry) => entry.id === row.id));
      list.innerHTML = `${nearby.length ? section(feedText('feed_assign_nearby','Nearby'), nearby) : ''}${recentRows === null
        ? `<div class="pf-assign-section"><span>${escapeHtml(feedText('feed_assign_recent','Recent projects'))}</span>${locate}</div><div class="pf-assign-empty"><span class="pf-assign-spin" aria-hidden="true"></span> ${escapeHtml(feedText('feed_assign_loading','Loading projects…'))}</div>`
        : recent.length ? section(feedText('feed_assign_recent','Recent projects'), recent, locate) : `<div class="pf-assign-section"><span>${escapeHtml(feedText('feed_assign_recent','Recent projects'))}</span>${locate}</div>${empty(feedText('feed_assign_no_recent','No recent projects. Search for one above.'))}`}`;
    }
    async function loadRecent(){
      const mine = cleanText(APP.userId || window.__APP?.userId);
      const uploadedTo = (state.items || []).filter((item) => mine && firstText(item.photo?.metadata?.uploaded_by_user_id, item.photo?.uploaded_by_user_id, uploader(item.photo).id) === mine).map((item) => item.projectId);
      const local = uniqueChoices([...recentProjectIds(), ...uploadedTo].map(localProjectChoice));
      let server = [];
      try {
        if (window.PlatformAPI?.search?.projectsAndContacts) server = searchProjectChoices(await window.PlatformAPI.search.projectsAndContacts(orgId(), { types:'projects', limit:15 }));
      } catch (error) { console.warn('Feed project picker: recent projects', error); }
      if (!server.length) server = [...(state.projects || [])].sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || ''))).slice(0, 15).map(projectChoice);
      recentRows = uniqueChoices([...local, ...server]).slice(0, 15);
      if (!query && !settled) renderList();
    }
    async function runSearch(){
      const mine = ++ticket;
      const text = query;
      try {
        const result = window.PlatformAPI?.search?.projectsAndContacts
          ? searchProjectChoices(await window.PlatformAPI.search.projectsAndContacts(orgId(), { query:text, types:'projects', limit:20 }))
          : (state.projects || []).filter((project) => [projectTitle(project), projectAddress(project)].join(' ').toLowerCase().includes(text.toLowerCase())).map(projectChoice);
        if (mine !== ticket || settled) return;
        searchRows = result; searchFailed = false;
      } catch (error) {
        if (mine !== ticket || settled) return;
        console.warn('Feed project picker: search', error);
        searchRows = []; searchFailed = true;
      }
      renderList();
    }
    async function locate(ask){
      locating = true; renderList();
      const found = await currentPosition(ask);
      locating = false;
      if (settled) return;
      if (found?.error) say(feedText('feed_assign_location_off','Location is off for this site, so nearby projects can’t be shown.'), 'warn');
      position = found?.error ? null : found;
      if (!query) renderList();
    }
    function setBusy(button){
      busy = !!button;
      list.querySelectorAll('[data-assign-project],[data-assign-locate]').forEach((node) => { node.disabled = busy; });
      leave.disabled = busy;
      input.readOnly = busy;
      list.querySelectorAll('.pf-assign-row.busy').forEach((node) => { node.classList.remove('busy'); node.querySelector('.pf-assign-go').innerHTML = '<i class="fas fa-chevron-right"></i>'; });
      if (button) { button.classList.add('busy'); button.querySelector('.pf-assign-go').innerHTML = '<span class="pf-assign-spin"></span>'; }
    }
    async function assign(row, button){
      if (busy || settled || !row) return;
      setBusy(button);
      try {
        if (!ids) ids = await config.mediaIds((text) => say(text, 'busy'));
        if (!ids.length && config.allowEmpty) { rememberRecentProject(row.id); finish({ kind:'assigned', project:row, ids:[], dropped:[...dropped], results:[] }); return; }
        if (!ids.length) {
          setBusy(null);
          say(feedText('feed_assign_nothing','None of these photos uploaded, so there is nothing to add yet.'), 'error');
          ids = null;
          return;
        }
        say(feedText('feed_assign_progress','Adding {photos} to {project}…',{photos:photoCountText(ids.length), project:row.title}), 'busy');
        const results = [];
        for (let index = 0; index < ids.length; index += ASSIGN_BATCH_LIMIT) results.push(await assignMediaRequest(row.id, ids.slice(index, index + ASSIGN_BATCH_LIMIT)));
        rememberRecentProject(row.id);
        finish({ kind:'assigned', project:row, ids:ids.slice(), dropped:[...dropped], results });
      } catch (error) {
        setBusy(null);
        const code = cleanText(error?.data?.error || error?.data?.code || error?.code);
        if ((code === 'media_assigned_elsewhere' || code === 'media_not_found') && ids?.length) {
          const still = await stillUnassignedIds(ids).catch(() => null);
          if (still) {
            const gone = ids.length - still.length;
            ids.filter((id) => !still.includes(id)).forEach((id) => dropped.add(id));
            ids = still;
            summary();
            if (!still.length) {
              say(feedText('feed_assign_all_gone','These photos were already added to a project, so there is nothing left to add.'), 'error');
              leave.querySelector('span').textContent = feedText('feed_assign_close','Close');
              return;
            }
            if (gone) {
              say(gone === 1
                ? feedText('feed_assign_gone_one','1 of these photos is already in another project. Pick a project for the remaining {photos}.',{photos:photoCountText(still.length)})
                : feedText('feed_assign_gone_many','{gone} of these photos are already in another project. Pick a project for the remaining {photos}.',{gone, photos:photoCountText(still.length)}), 'warn');
              return;
            }
          }
        }
        say(assignErrorText(code, error, row), 'error');
      }
    }
    list.addEventListener('click', (event) => {
      const project = event.target.closest('[data-assign-project]');
      if (project) { void assign(rows.get(project.dataset.assignProject), project); return; }
      if (event.target.closest('[data-assign-locate]') && !locating) void locate(true);
    });
    input.addEventListener('input', () => {
      if (busy) return;
      query = cleanText(input.value);
      clearTimeout(timer);
      searchRows = null;
      if (!query) { ++ticket; renderList(); return; }
      renderList();
      timer = setTimeout(runSearch, 220);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      list.querySelector('[data-assign-project]')?.click();
    });
    leave.addEventListener('click', () => { if (!busy) finish({ kind:'left' }); });
    renderList();
    standing();
    void loadRecent();
    void locate(false);
    return Object.assign(outcome, { cancel:() => finish({ kind:'cancelled' }), say });
  }
  // The same picker as a sheet over the Feed (bottom sheet on a phone, a dialog on a desktop).
  async function openAssignSheet(items = []){
    const chosen = items.filter((item) => item?.unassigned && item.mediaId);
    if (!chosen.length || !state.canAssignMedia || document.querySelector('[data-feed-assign-sheet]')) return null;
    injectUnassignedStyles();
    const opener = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = 'pf-assign-overlay';
    overlay.dataset.feedAssignSheet = '';
    overlay.innerHTML = `<div class="pf-assign-sheet" role="dialog" aria-modal="true" aria-labelledby="pfAssignSheetTitle"><header class="pf-assign-sheet-head"><strong id="pfAssignSheetTitle">${escapeHtml(feedText('feed_assign_title','Add to a project'))}</strong><button type="button" data-assign-close aria-label="${escapeHtml(feedText('feed_assign_close','Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></header><div class="pf-assign-sheet-body"></div></div>`;
    document.body.append(overlay);
    const picker = mountAssignPicker(overlay.querySelector('.pf-assign-sheet-body'), {
      ids: chosen.map((item) => item.mediaId),
      thumbnails: chosen.map((item) => photoThumb(item)),
      leaveLabel: feedText('feed_assign_keep','Keep unassigned'),
      leaveIcon: 'fa-inbox'
    });
    const close = () => picker.cancel();
    overlay.querySelector('[data-assign-close]').onclick = close;
    overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
    const onKey = (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    // A desktop starts in the search; a phone keeps its keyboard down so the list stays in reach.
    if (!feedIsMobile()) overlay.querySelector('[data-assign-search]')?.focus({ preventScroll:true });
    else overlay.querySelector('[data-assign-close]')?.focus({ preventScroll:true });
    const outcome = await picker;
    window.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (opener?.isConnected) opener.focus?.({ preventScroll:true });
    if (outcome?.kind === 'assigned') afterAssigned(outcome);
    return outcome;
  }
  function refreshFeed(){
    if (state.loading) { state.reloadAfterLoad = true; return; }
    void load();
  }
  function afterAssigned(outcome = {}){
    const ids = new Set(outcome.ids || []);
    // Photos found to be in another project while picking leave the group too (the refetch confirms it).
    const gone = new Set([...ids, ...(outcome.dropped || [])]);
    state.unassigned = (state.unassigned || []).filter((item) => !gone.has(item.mediaId));
    for (const id of [...state.selected]) if (id.startsWith('unassigned::') && gone.has(id.slice('unassigned::'.length))) state.selected.delete(id);
    if (!state.selected.size) setSelectionMode(false);
    showToast?.(feedText('feed_assign_done_title','Added to project'), feedText('feed_assign_done','{photos} added to {project}.',{photos:photoCountText(ids.size), project:outcome.project?.title || ''}), true);
    if (state.root?.isConnected) render();
    refreshFeed();
  }

  // The phone camera: a bar along the bottom of the Feed (hidden on a desktop by the camera library's own CSS).
  function newFeedBatchId(){
    const random = (globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)).replace(/-/g, '').slice(0, 12);
    return `feed_${Date.now().toString(36)}_${random}`;
  }
  async function uploadFeedCameraPhoto(file, entry){
    const media = window.PlatformAPI?.media;
    if (!media?.upload) throw new Error(feedText('feed_camera_upload_unavailable','Uploading is not available here.'));
    // An unpaired photo: owned by the organization, in the photos slot, naming no project. The server records who
    // took it and their branch. One batch id per camera session makes the burst one Feed post, also for the photos
    // that upload after the camera closed (FM-473).
    const session = cleanText(entry?.session);
    if (!state.cameraBatches.has(session)) state.cameraBatches.set(session, newFeedBatchId());
    const batchId = state.cameraBatches.get(session);
    const video = cleanText(file.type).startsWith('video/');
    const result = await media.upload(orgId(), file, {
      ownerType:'organization', slot:'photos', replaceSlot:false, thumbnails:true, resize:true,
      ...(video ? {} : { compression:{ quality:0.88, max_width:2400, max_height:2400 } }),
      metadata:{ field:'photos', source:'feed_camera_capture', capture:'camera', ...(entry?.kind ? { capture_mode:entry.kind } : {}), media_type:video ? 'video' : 'image', mime_type:file.type || 'image/jpeg', upload_batch_id:batchId, uploaded_at:new Date().toISOString() }
    });
    const item = result?.media || result;
    if (!cleanText(item?.id)) throw new Error(feedText('feed_camera_not_uploaded','This photo was not uploaded.'));
    // Without a connection the photo waits on this device; it is already listed under Unassigned.
    if (result?.queued) offlineWaiting.add(cleanText(item.id));
    return item;
  }
  async function cameraMediaIds(entries, say){
    const open = () => entries.filter((entry) => entry.status === 'pending' || entry.status === 'uploading').length;
    for (let left = open(); left; left = open()) {
      say(feedText('feed_camera_finishing','Finishing uploads ({done} of {total})…',{done:entries.length - left, total:entries.length}));
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    // A photo that waits on the device (no connection) has its id already; pairing it waits behind its upload.
    return entries.filter((entry) => entry.status === 'done' || entry.status === 'waiting').map((entry) => cleanText(entry.result?.id || entry.result?.media_id)).filter(Boolean);
  }
  // The project a camera session's walkthroughs are saved to: settled by its "Add to a project?" step (null when the
  // photos were left unassigned).
  function cameraChoice(session){
    const key = cleanText(session);
    if (!state.cameraChoices.has(key)) {
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      state.cameraChoices.set(key, { promise, resolve });
    }
    return state.cameraChoices.get(key);
  }
  async function feedWalkthroughProject(walk){
    const project = await cameraChoice(walk.session).promise;
    if (project?.id) return { id:project.id };
    showToast?.(feedText('feed_walk_not_kept_title','Walkthrough not kept'), feedText('feed_walk_not_kept','A walkthrough is saved as a note on a project, and none was picked.'), false);
    return null;
  }
  function feedCameraNextStep(entries, step){
    step.setTitle(feedText('feed_camera_step_title','Add to a project?'));
    const failed = () => entries.filter((entry) => entry.status === 'failed').length;
    const walks = Number(step.walkthroughs) || 0;
    const outcome = mountAssignPicker(step.body, {
      thumbnails: entries.map((entry) => entry.thumbnail),
      hint: walks
        ? feedText('feed_camera_step_hint_walk','Pick the project this belongs to. The walkthrough is saved in its Notes.')
        : feedText('feed_camera_step_hint','Pick a project, or leave them unassigned and add them later from the Feed.'),
      describe: () => {
        const uploading = entries.filter((entry) => entry.status === 'pending' || entry.status === 'uploading').length;
        return [walks ? feedText('feed_camera_walkthrough','Walkthrough') : '', entries.length || !walks ? photoCountText(entries.length) : '', uploading ? feedText('feed_camera_uploading','{count} uploading',{count:uploading}) : '', failed() ? feedText('feed_camera_failed_count','{count} not uploaded',{count:failed()}) : ''].filter(Boolean).join(' · ');
      },
      warning: () => failed() ? feedText('feed_camera_failed','{photos} didn’t upload. Go back to the camera and tap it to retry.',{photos:photoCountText(failed())})
        : walks ? feedText('feed_camera_walk_warning','Left unassigned, the walkthrough is not kept: it is saved as a note on a project.') : '',
      allowEmpty: walks > 0,
      leaveLabel: feedText('feed_assign_leave','Leave unassigned'),
      leaveIcon: 'fa-inbox',
      mediaIds: (say) => cameraMediaIds(entries, say)
    });
    outcome.then((value) => {
      if (value?.kind) cameraChoice(step.session).resolve(value.kind === 'assigned' ? value.project : null);
    });
    return outcome;
  }
  // The camera closes at once (FM-473); photos still uploading are only called saved once they are.
  async function feedCameraDone(entries = [], outcome){
    if (!entries.length) { if (outcome?.kind === 'assigned') refreshFeed(); return; }
    if (outcome?.kind === 'assigned') { afterAssigned(outcome); return; }
    await Promise.all(entries.map((entry) => entry.settled));
    const saved = entries.filter((entry) => entry.status === 'done' || entry.status === 'waiting').length;
    if (saved && !entries.some((entry) => entry.status === 'failed')) showToast?.(feedText('feed_camera_saved_title','Saved to Unassigned'), feedText('feed_camera_saved','{photos} saved. Add them to a project from the Unassigned group.',{photos:photoCountText(saved)}), true);
    refreshFeed();
  }
  // Every tag on the photos the Feed shows, most used first: the camera offers them first.
  function feedPhotoTags(){
    const counts = new Map();
    [...(state.items || []), ...(state.unassigned || [])].forEach((item) => {
      const photo = item?.photo || {};
      const tags = [...(Array.isArray(photo.tags) ? photo.tags : []), ...(Array.isArray(photo.metadata?.tags) ? photo.metadata.tags : [])];
      new Set(tags.map(cleanText).filter(Boolean)).forEach((tag) => counts.set(tag, (counts.get(tag) || 0) + 1));
    });
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
  }
  // The bar is there from the first render, so it never appears late over a loaded list. Until the catalog says
  // whether the person may pair photos it has no "Add to a project?" step; it is mounted again with one if so.
  function ensureFeedCamera(){
    const host = state.root;
    if (!host?.isConnected || !window.FirstMateCamera?.mount) return;
    const next = state.loaded && state.canAssignMedia === true;
    if (state.camera?.bar?.parentElement === host && state.cameraNext === next) return;
    if (state.camera?.isOpen?.()) return;
    // Mounted again (the step changed): the new bar takes the old one's place without fading in a second time.
    if (state.camera) host.classList.add('pf-feed-camera-again');
    state.camera?.destroy?.();
    host.classList.add('pf-feed-camera-host');
    state.cameraNext = next;
    // The same camera as a project's Photos (GP-287): full screen over the Feed's header, every mode, tags and
    // markup saved on the photo. Scans are photos tagged Document here: there is no project to make a document in.
    state.camera = window.FirstMateCamera.mount(host, {
      label: feedText('feed_camera_bar','Take photos'),
      cover: true,
      orgId: orgId(),
      knownTags: feedPhotoTags,
      upload: uploadFeedCameraPhoto,
      ...(next ? { next:feedCameraNextStep, walkthroughProject:feedWalkthroughProject } : {}),
      onDone: feedCameraDone
    });
  }
  // render() rewrites the page but leaves the camera's own nodes in place, so a re-render never stops the camera.
  function setFeedRootHtml(html){
    const keep = [state.camera?.bar, state.camera?.element].filter((node) => node && node.parentElement === state.root);
    if (!keep.length) { state.root.innerHTML = html; return; }
    [...state.root.childNodes].forEach((node) => { if (!keep.includes(node)) node.remove(); });
    state.root.insertAdjacentHTML('afterbegin', html);
  }
  function injectUnassignedStyles(){
    injectCSS('photos_feed_unassigned', `
      .pf-unassigned{display:grid;gap:12px;margin:0 0 22px}
      .pf-wrap[data-density="posts"] .pf-unassigned{max-width:700px;margin:0 auto 18px}
      .pf-unassigned-title{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
      .pf-unassigned-batch{border:1px solid #e4e7ec;border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.04);overflow:hidden}
      .pf-unassigned-batch-head{display:flex;align-items:center;gap:10px;min-width:0;padding:10px 12px}
      .pf-unassigned-batch-head .pf-actor-avatar{width:36px;height:36px;flex:0 0 36px;font-size:14px}
      .pf-unassigned-batch-copy{flex:1;min-width:0;display:flex;flex-direction:column}
      .pf-unassigned-batch-copy strong{font-size:13px;font-weight:700;color:#101828;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .pf-unassigned-batch-copy time{font-size:12px;color:#667085}
      .pf-unassigned-flag{flex:none;display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border:1px solid #fedf89;border-radius:999px;background:#fffaeb;color:#b54708;font:inherit;font-size:12px;font-weight:700;line-height:1;white-space:nowrap;-webkit-tap-highlight-color:transparent}
      .pf-unassigned-flag>i{font-size:12px}
      button.pf-unassigned-flag{cursor:pointer;position:relative}
      button.pf-unassigned-flag::before{content:'';position:absolute;inset:-7px -4px}
      button.pf-unassigned-flag:hover{background:#fef0c7}
      button.pf-unassigned-flag:active{transform:scale(.96)}
      .pf-unassigned-flag-add{padding-left:7px;border-left:1px solid #fedf89}
      .pf-unassigned-strip{display:flex;gap:3px}
      .pf-unassigned-strip .pf-thumb{border:0;border-radius:0}
      .pf-unassigned-strip .pf-thumb.selected{outline:3px solid var(--primary,#d93025);outline-offset:-3px}
      .pf-unassigned-batch[data-count="1"] .pf-thumb{flex:1 1 auto;width:100%;aspect-ratio:4/3;max-height:440px}
      .pf-unassigned-batch[data-count="2"] .pf-thumb{flex:1 1 0;min-width:0;aspect-ratio:1;max-height:340px}
      .pf-unassigned-batch[data-count="many"] .pf-unassigned-strip{gap:6px;overflow-x:auto;padding:0 12px 12px;scroll-snap-type:x proximity;scroll-padding:0 12px;scrollbar-width:none;overscroll-behavior-x:contain}
      .pf-unassigned-batch[data-count="many"] .pf-unassigned-strip::-webkit-scrollbar{display:none}
      .pf-unassigned-batch[data-count="many"] .pf-thumb{width:160px;height:160px;flex:0 0 160px;aspect-ratio:auto;border-radius:10px;scroll-snap-align:start}
      @media(min-width:761px){.pf-unassigned-batch:is([data-count="1"],[data-count="2"]) .pf-unassigned-strip{gap:6px;padding:0 12px 12px}.pf-unassigned-batch:is([data-count="1"],[data-count="2"]) .pf-thumb{flex:0 1 auto;width:auto;height:300px;max-height:none;border-radius:10px}}
      .pf-unassigned-all{display:block;width:100%;min-height:40px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;color:var(--primary,#d93025);font:inherit;font-size:13px;font-weight:700;cursor:pointer}
      .pf-unassigned .pf-select{border-radius:999px;border:2px solid #fff;background:rgba(16,24,40,.28);box-shadow:0 1px 3px rgba(0,0,0,.3)}
      @media(hover:none){.pf-unassigned .pf-select{opacity:1}}
      .pf-wrap[data-pf-page="feed"]>[data-photo-feed-dynamic]>.pf-selectionbar{top:0;flex:none}
      @media(max-width:760px){
        .pf-unassigned{gap:10px;margin:0 0 16px}
        .pf-unassigned-batch{border-radius:12px}
        .pf-unassigned-batch-copy strong{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;line-height:1.3}
        .pf-unassigned-batch[data-count="many"] .pf-thumb{width:128px;height:128px;flex:0 0 128px}
        .pf-wrap[data-pf-page="feed"]>[data-photo-feed-dynamic]>.pf-selectionbar{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;padding:9px 10px}
        .pf-wrap[data-pf-page="feed"] .pf-selection-actions{gap:6px;min-width:0}
        .pf-wrap[data-pf-page="feed"] .pf-selection-actions .pf-action{height:40px;padding:0 12px;white-space:nowrap}
        .pf-wrap[data-pf-page="feed"] .pf-selection-actions [data-selection-assign]{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
        .pf-wrap[data-pf-page="feed"] .pf-selection-actions:has(>[data-selection-assign]) [data-selection-download]{width:44px;padding:0;font-size:0}
        .pf-wrap[data-pf-page="feed"] .pf-selection-actions:has(>[data-selection-assign]) [data-selection-download] i{font-size:15px}
        .main-panels:has(>.pf-feed-camera-host.active){padding-bottom:0}
        .pf-feed-camera-host{--fm-safe-bottom:var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px))}
        .pf-feed-camera-host>.fmc-bar{left:0;right:0;bottom:max(12px,var(--fm-safe-bottom))}
        .pf-feed-camera-host.fmc-host .pf-wrap>[data-photo-feed-dynamic]>.pf-scroll{padding-bottom:calc(76px + var(--fm-safe-bottom))}
        .pf-feed-camera-host:not(.pf-feed-camera-again)>.fmc-bar{animation:pfFeedBarIn .28s ease both}
        .pf-feed-camera-host.pf-feed-covered>.fmc-bar{transform:translateY(calc(100% + 24px));opacity:0;pointer-events:none}
      }
      .pf-assign{display:flex;flex-direction:column;gap:10px;min-height:100%;color:#101828;font-size:14px}
      .pf-assign-summary{display:flex;align-items:center;gap:11px;min-width:0}
      .pf-assign-summary>div{min-width:0}
      .pf-assign-thumbs{display:flex;flex:none}
      .pf-assign-thumbs img{width:42px;height:42px;border-radius:10px;object-fit:cover;border:2px solid #fff;box-shadow:0 1px 3px rgba(16,24,40,.2);background:#f2f4f7}
      .pf-assign-thumbs img+img{margin-left:-18px}
      .pf-assign-summary strong{display:block;font-size:14px;font-weight:700}
      .pf-assign-summary>div>span{display:block;font-size:12px;line-height:1.35;color:#667085}
      .pf-assign-search{position:relative;display:block}
      .pf-assign-search i{position:absolute;left:14px;top:50%;transform:translateY(-50%);color:#98a2b3;font-size:14px;pointer-events:none}
      .pf-assign-search input{box-sizing:border-box;width:100%;height:46px;padding:0 12px 0 40px;border:1px solid #d0d5dd;border-radius:12px;background:#fff;color:#101828;font:inherit;font-size:16px}
      .pf-assign-search input:focus{outline:none;border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(16,24,40,.08)}
      .pf-assign-status{display:flex;align-items:flex-start;gap:8px;padding:9px 12px;border-radius:10px;background:#f2f4f7;color:#344054;font-size:13px;line-height:1.4}
      .pf-assign-status:empty{display:none}
      .pf-assign-status>i{margin-top:2px}
      .pf-assign-status.error{background:#fef3f2;color:#b42318}
      .pf-assign-status.warn{background:#fffaeb;color:#b54708}
      .pf-assign-list{flex:1;display:flex;flex-direction:column;gap:2px;min-height:96px}
      .pf-assign-section{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:32px;padding:4px 4px 2px;font-size:12px;font-weight:700;color:#667085}
      .pf-assign-section button{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:0 6px;border:0;border-radius:8px;background:none;color:var(--primary,#d93025);font:inherit;font-weight:700;cursor:pointer}
      .pf-assign-section button:disabled{color:#98a2b3;cursor:default}
      .pf-assign-row{display:flex;align-items:center;gap:12px;width:100%;min-height:62px;padding:8px 8px;border:0;border-radius:12px;background:#fff;color:inherit;font:inherit;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent}
      .pf-assign-row:hover,.pf-assign-row:focus-visible{background:#f2f4f7;outline:none}
      .pf-assign-row:active{background:#eaecf0}
      .pf-assign-row:disabled{cursor:default;opacity:.5}
      .pf-assign-row.busy{opacity:1;background:#f2f4f7}
      .pf-assign-cover{width:46px;height:46px;flex:0 0 46px;display:grid;place-items:center;overflow:hidden;border-radius:10px;background:#eef2f6;color:#667085;font-size:16px}
      .pf-assign-cover img{width:100%;height:100%;object-fit:cover;display:block}
      .pf-assign-copy{flex:1;min-width:0}
      .pf-assign-copy strong{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:15px;font-weight:650;line-height:1.3;overflow-wrap:anywhere}
      .pf-assign-copy small{display:block;margin-top:2px;font-size:12px;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .pf-assign-go{flex:none;width:20px;display:grid;place-items:center;color:#98a2b3;font-size:13px}
      .pf-assign-empty{display:flex;align-items:center;justify-content:center;gap:8px;padding:18px 8px;color:#667085;font-size:13px;text-align:center}
      .pf-assign-foot{position:sticky;bottom:0;margin:0 -12px -12px;padding:12px 12px calc(12px + env(safe-area-inset-bottom,0px));background:linear-gradient(rgba(255,255,255,0),#fff 12px)}
      .pf-assign-leave{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:50px;border:1px solid #d0d5dd;border-radius:12px;background:#fff;color:#344054;font:inherit;font-size:15px;font-weight:700;cursor:pointer;-webkit-tap-highlight-color:transparent}
      .pf-assign-leave:active{background:#f2f4f7}
      .pf-assign-leave:disabled{opacity:.5;cursor:default}
      .pf-assign-spin{display:inline-block;flex:none;width:16px;height:16px;border:2px solid #d0d5dd;border-top-color:var(--primary,#d93025);border-radius:50%;animation:pfAssignSpin .8s linear infinite}
      .pf-assign-overlay{position:fixed;inset:0;z-index:10000;display:grid;place-items:center;padding:20px;background:rgba(16,24,40,.55);animation:pfAssignFade .18s ease}
      .pf-assign-sheet{display:flex;flex-direction:column;width:min(480px,100%);height:min(640px,calc(100vh - 40px));overflow:hidden;border-radius:16px;background:#fff;box-shadow:0 24px 60px rgba(16,24,40,.28)}
      .pf-assign-sheet-head{display:flex;align-items:center;gap:8px;min-height:56px;padding:6px 8px 6px 16px;border-bottom:1px solid #eaecf0}
      .pf-assign-sheet-head strong{flex:1;font-size:16px}
      .pf-assign-sheet-head button{width:40px;height:40px;border:0;border-radius:50%;background:#f2f4f7;color:#344054;font-size:16px;cursor:pointer}
      .pf-assign-sheet-body{flex:1;min-height:0;overflow:auto;padding:12px}
      @media(max-width:760px){
        .pf-assign-overlay{place-items:end stretch;padding:0}
        .pf-assign-sheet{width:100%;height:min(88vh,calc(100dvh - 32px));border-radius:18px 18px 0 0;animation:pfAssignUp .26s cubic-bezier(.2,.8,.2,1)}
      }
      @keyframes pfAssignSpin{to{transform:rotate(360deg)}}
      @keyframes pfFeedBarIn{from{opacity:0}}
      @keyframes pfAssignFade{from{opacity:0}}
      @keyframes pfAssignUp{from{transform:translateY(40px);opacity:.4}}
      @media(prefers-reduced-motion:reduce){.pf-assign-overlay,.pf-assign-sheet,.pf-feed-camera-host>.fmc-bar{animation:none}}
    `);
  }
  function render(){
    if (!state.root) return;
    const scrollSnapshot=captureFeedScroll();
    state.composerMentionApi?.destroy?.();
    state.composerMentionApi=null;
    for(const current of state.posts.values()){current.mentionApi?.destroy?.();current.mentionApi=null;}
    syncFeedDeviceDensity();
    const mobile=feedIsMobile();
    const visibleCount = ['posts','list'].includes(state.density) ? groupedPosts(feedEntries()).length : feedEntries().length;
    setFeedRootHtml(`
      <div class="pf-wrap${String(state.selectionMode ? ' selection-mode' : '')}" data-pf-page="feed" data-density="${String(escapeHtml(state.density))}">
        <div class="pf-toolbar" data-app-header>
          <div class="pf-title"><i class="fas ${String(escapeHtml(state.icon || 'fa-layer-group'))}"></i><div><strong>${String(escapeHtml(state.title || (globalThis.PlatformLanguage?.text("photos","m_3eea4dfd8e947d","Feed") ?? "Feed")))}</strong><span>${String(escapeHtml(state.subtitle || `${visibleCount} item${visibleCount === 1 ? '' : 's'} shown`))}</span></div></div>
          <div class="pf-tools">
            ${state.density==='posts'&&state.canPost?'<button type="button" class="pf-action primary pf-create-post" data-feed-compose-open><i class="fas fa-pen-to-square"></i> Post</button>':''}
            ${feedMobilePostHtml()}
            ${state.density==='list'&&!mobile?`<div class="pf-list-controls"><span>Sort by</span><div class="pf-list-segment" role="group" aria-label="Sort feed by"><button type="button" data-feed-list-organize="time" aria-pressed="${state.listOrganize==='time'}" class="${state.listOrganize==='time'?'active':''}">Time</button><button type="button" data-feed-list-organize="project" aria-pressed="${state.listOrganize==='project'}" class="${state.listOrganize==='project'?'active':''}">Project</button></div></div>`:''}
            <div class="pf-density">
              ${String([
                {id:'mosaic',label:'Mosaic',icon:'shapes'},
                {id:'list',label:'List',icon:'list'},
                {id:'small',label:'Small tiles',icon:'table-cells'},
                {id:'large',label:'Large tiles',icon:'border-all'},
                {id:'posts',label:'Posts',icon:'newspaper'}
              ].filter(mode=>feedDeviceViews().includes(mode.id)).map((mode)=>mobile&&mode.id==='large'?{...mode,label:'Tiles'}:mode).map((mode) => `<button type="button" class="${state.density === mode.id ? 'active' : ''}" data-density="${mode.id}" aria-label="${mode.label}" aria-pressed="${state.density === mode.id}" data-fm-tooltip="${mode.label}"><i class="fas fa-${mode.icon}"></i></button>`).join(''))}
            </div>
            <div class="pf-shown-wrap">
              <button type="button" class="pf-toolbar-action${String(state.shownMenuOpen || feedFiltersNarrowed() ? ' active' : '')}" data-feed-shown aria-label="${escapeHtml(feedText('feed_shown_title','Shown in the feed'))}" aria-expanded="${String(state.shownMenuOpen ? 'true' : 'false')}"><i class="fas fa-sliders"></i><span>${escapeHtml(feedText('feed_shown_button','Shown'))}</span></button>
              ${String(shownMenuHtml())}
            </div>
            ${String(state.uploadLabel ? `<button type="button" class="pf-upload" data-photo-feed-upload aria-label="Upload photos"><i class="fas fa-arrow-up-from-bracket"></i> ${escapeHtml(state.uploadLabel)}</button>` : '')}
            ${state.canManageFeed ? `<button type="button" class="pf-toolbar-action" data-feed-settings aria-haspopup="dialog" aria-label="${escapeHtml(feedText('feed_settings','Settings'))}" title="${escapeHtml(feedText('feed_settings','Settings'))}"><i class="fas fa-gear" aria-hidden="true"></i></button>` : ''}
          </div>
        </div>
        <div data-photo-feed-dynamic>${String(dynamicHtml())}</div>
        ${feedComposerHtml()}
      </div>`);
    bind();
    restoreFeedScroll(scrollSnapshot);
    ensureFeedCamera();
    syncFeedState();
  }
  function bind(){
    const rootEl = state.root;
    if(!state.dismissHandlersBound){
      state.dismissHandlersBound=true;
      document.addEventListener('pointerdown',event=>{
        if(state.shownMenuOpen && !state.root?.querySelector('.pf-shown-wrap')?.contains(event.target)){
          state.shownMenuOpen=false;
          state.presetEditing='';
          state.root?.querySelector('[data-feed-shown-menu]')?.remove();
          syncFeedState();
          const trigger=state.root?.querySelector('[data-feed-shown]');
          trigger?.setAttribute('aria-expanded','false');
          trigger?.classList.toggle('active',feedFiltersNarrowed());
        }
      });
      document.addEventListener('keydown',event=>{
        if(event.key!=='Escape')return;
        if(state.composerPreviewIndex>=0){state.composerPreviewIndex=-1;render();return;}
        if(state.shownMenuOpen){state.shownMenuOpen=false;state.presetEditing='';state.root?.querySelector('[data-feed-shown-menu]')?.remove();syncFeedState();const trigger=state.root?.querySelector('[data-feed-shown]');trigger?.setAttribute('aria-expanded','false');trigger?.classList.toggle('active',feedFiltersNarrowed());}
      });
    }
    const audienceChanged=()=>{state.visible=PAGE_SIZE;writeFeedHidden();render();};
    rootEl.querySelectorAll('[data-feed-audience]').forEach(button=>button.addEventListener('click',()=>{const id=button.dataset.feedAudience;if(state.feedHidden.has(id))state.feedHidden.delete(id);else state.feedHidden.add(id);audienceChanged();}));
    rootEl.querySelectorAll('[data-feed-audience-action]').forEach(button=>button.addEventListener('click',()=>{
      const action=button.dataset.feedAudienceAction,ids=['company',...state.departments.map(department=>department.id)];
      state.feedHidden=new Set(action==='none'?ids:action==='mine'?ids.filter(id=>!state.memberDepartmentIds.includes(id)):[]);
      audienceChanged();
    }));
    rootEl.querySelector('[data-feed-audience-search]')?.addEventListener('input',event=>{state.audienceQuery=event.target.value;const query=event.target.value.trim().toLowerCase();rootEl.querySelectorAll('[data-feed-audience]').forEach(button=>{if(button.dataset.feedAudience!=='company')button.hidden=!!query&&!button.textContent.toLowerCase().includes(query);});});
    rootEl.querySelectorAll('[data-feed-list-organize]').forEach(button=>button.addEventListener('click',()=>{state.listOrganize=button.dataset.feedListOrganize==='project'?'project':'time';writeFeedPreferences();render();}));
    rootEl.querySelector('.pf-create-post[data-feed-compose-open]')?.addEventListener('click',()=>{state.composerOpen=true;render();rootEl.querySelector('[data-feed-compose-text]')?.focus();});
    rootEl.querySelectorAll('[data-feed-compose-close]').forEach(button=>button.addEventListener('click',()=>{if(!state.composerBusy){state.composerOpen=false;render();}}));
    const composerWidgets=window.FirstMateChannels?.composerWidgets;
    const editorMount=rootEl.querySelector('[data-feed-compose-editor-mount]');
    const composeText=editorMount&&composerWidgets?.createEditor?.('Write a post… Use @ to mention someone.');
    if(composeText){
      composeText.dataset.feedComposeText='';composeText.setAttribute('aria-label','Post message');composeText.value=state.composerText;
      editorMount.append(composeText);
      const bar=composerWidgets.formatBar(composeText);bar.classList.add('pf-post-formatbar');bar.setAttribute('aria-label','Post formatting');
      rootEl.querySelector('[data-feed-format-mount]')?.append(bar);
    }
    const mentionMenu=rootEl.querySelector('[data-feed-compose-mention-menu]');
    const eligibleMentions=()=>state.users.filter(user=>Object.prototype.hasOwnProperty.call(state.userDepartments,user.id) && (!state.composerDepartment || (state.userDepartments[user.id] || []).includes(state.composerDepartment)));
    if(composeText && window.FirstMateTags?.attachMentionTextarea){
      state.composerMentionApi=window.FirstMateTags.attachMentionTextarea(composeText,{
        orgId:orgId(),source:'feed',memberIds:()=>eligibleMentions().map(user=>user.id),
        onSelect:user=>state.composerMentions.add(user.id)
      });
      state.composerMentionApi.setSelectedMentions?.(eligibleMentions().filter(user=>state.composerMentions.has(user.id)).map(user=>({id:user.id,name:firstText(user.name,user.display_name,user.email),email:user.email})));
      composeText._mentionApi=state.composerMentionApi;
    }
    if(composeText){const tagButton=composerWidgets?.mentionButton?.(composeText,rootEl.querySelector('.pf-post-compose-tools'),{mount:rootEl.querySelector('.pf-post-compose-tools'),
      candidates:()=>eligibleMentions(),onSelect:user=>{state.composerMentions.add(user.id);state.composerText=composeText.value;},
      onError:error=>showToast?.('Mention',error?.message || 'Could not tag a teammate.',false)
    });tagButton?.classList.add('fm-ch-icon-btn','pf-compose-tool');}
    const updateMentionMenu=()=>{
      if(state.composerMentionApi)return;
      if(!composeText || !mentionMenu)return;
      const before=composeText.value,match=before.match(/(?:^|\s)@([^@\n]{0,40})$/);
      if(!match){mentionMenu.hidden=true;return;}
      const query=match[1].toLowerCase();const people=eligibleMentions().filter(user=>firstText(user.name,user.display_name,user.email).toLowerCase().includes(query)).slice(0,8);
      mentionMenu.replaceChildren();mentionMenu.hidden=!people.length;
      for(const user of people){const button=document.createElement('button');button.type='button';button.textContent=firstText(user.name,user.display_name,user.email,'Employee');button.onmousedown=event=>event.preventDefault();button.onclick=()=>{const name=firstText(user.name,user.display_name,user.email,'Employee');composeText.insertText?.(`@${name} `);state.composerText=composeText.value;state.composerMentions.add(user.id);mentionMenu.hidden=true;};mentionMenu.append(button);}
    };
    composeText?.addEventListener('input',event=>{state.composerText=event.target.value;updateMentionMenu();});
    composeText?.addEventListener('click',updateMentionMenu);
    rootEl.querySelector('[data-feed-compose-emoji-open]')?.addEventListener('mousedown',()=>composeText?.saveSelection());
    rootEl.querySelector('[data-feed-compose-emoji-open]')?.addEventListener('click',event=>openFeedEmojiWidget(event.currentTarget,emoji=>{composeText.insertText(emoji);state.composerText=composeText.value;updateMentionMenu();}));
    rootEl.querySelector('[data-feed-compose-gif]')?.addEventListener('click',event=>window.FirstMateChannels?.createGifPickerButton({anchor:event.currentTarget,orgId:orgId(),dialogTitle:'Choose a GIF',actionLabel:'Add GIF',onSelect:selected=>{state.composerGif=selected;render();},onError:error=>showToast?.('GIF',error?.message || 'Could not add GIF.',false)}).click());
    const gifRemove=rootEl.querySelector('[data-feed-compose-gif-preview] [data-gif-remove]');if(gifRemove){gifRemove.dataset.feedComposeRemoveGif='';gifRemove.closest('.fm-widget-gif-draft').classList.add('pf-composer-gif');}
    rootEl.querySelector('[data-feed-compose-gif-preview] [data-gif-remove]')?.addEventListener('click',()=>{state.composerGif=null;render();});
    const removeComposerAudio=()=>{clearComposerAudio();const button=rootEl.querySelector('[data-feed-compose-audio]');if(button)button.disabled=false;};
    mountFeedPreparedAudio(rootEl.querySelector('[data-feed-compose-audio-mount]'),state.composerAudioAttachment,state.composerAudioNote,removeComposerAudio);
    composerWidgets?.moreActions?.(rootEl.querySelector('.pf-post-compose-tools'),[rootEl.querySelector('[data-feed-compose-audio]')]);
    const polish=window.ChannelsAPI?.feed?.polish && composerWidgets?.polishButton?.(composeText,rootEl.querySelector('.pf-post-compose-tools'),{
      lockRoot:rootEl.querySelector('[data-feed-compose]'),identity:()=>state.composerDepartment,isCurrent:()=>state.composerOpen && !!state.root?.contains(composeText),
      isBusy:()=>state.composerBusy || composeText.dataset.voiceCapturing==='true',closeMenus:()=>feedEmojiClose?.(),
      onError:error=>showToast?.('Polish text',error?.message || 'Could not polish this draft.',false),
      request:(draft,options)=>window.ChannelsAPI.feed.polish(orgId(),{...draft,kind:'post'},options)
    });polish?.button.classList.add('pf-compose-tool');

    bindFeedVoiceControls(rootEl,'feed-compose',{
      upload:async file=>{state.composerAudioFile=file;state.composerAudioAttachment={id:'pending',url:URL.createObjectURL(file)};return state.composerAudioAttachment;},
      onRemove:removeComposerAudio,
      hasPendingAudio:()=>!!state.composerAudioNote,
      onPrepared:(mode,prepared)=>{
        if(mode==='dictate'){state.composerText=[state.composerText,prepared.text].filter(Boolean).join(' ');composeText.value=state.composerText;composeText.focus();}
        else{state.composerAudioNote=prepared.metadata;state.composerAudioAttachment=prepared.attachment;}
      },
      onError:error=>showToast?.('Audio note',error?.message || 'Could not record audio.',false)
    });
    rootEl.querySelector('[data-feed-compose-scope]')?.addEventListener('change',event=>{
      state.composerDepartment=event.target.value;
      state.composerMentions.clear();render();
    });
    rootEl.querySelectorAll('[data-feed-compose-preview]').forEach(button=>button.addEventListener('click',()=>{state.composerPreviewIndex=Number(button.dataset.feedComposePreview);render();}));
    rootEl.querySelector('[data-feed-preview-close]')?.addEventListener('click',()=>{state.composerPreviewIndex=-1;render();});
    rootEl.querySelector('[data-feed-image-lightbox]')?.addEventListener('click',event=>{if(event.target===event.currentTarget){state.composerPreviewIndex=-1;render();}});
    rootEl.querySelectorAll('[data-feed-compose-remove]').forEach(button=>button.addEventListener('click',()=>{const index=Number(button.dataset.feedComposeRemove),file=state.composerFiles[index];if(file){URL.revokeObjectURL(state.composerPreviewUrls.get(file));state.composerPreviewUrls.delete(file);state.composerFiles.splice(index,1);}state.composerPreviewIndex=-1;render();}));
    rootEl.querySelector('[data-feed-compose-files]')?.addEventListener('change',event=>{
      const chosen=[...event.target.files];
      if(chosen.length+state.composerFiles.length>50 || chosen.some(file=>file.size>(file.type.startsWith('image/')?10:25)*1024*1024)){
        showToast?.('Post attachments','Choose up to 50 files. Images must be 10 MB or smaller; other files must be 25 MB or smaller.',false);return;
      }
      chosen.filter(file=>file.type.startsWith('image/')).forEach(file=>state.composerPreviewUrls.set(file,URL.createObjectURL(file)));
      state.composerFiles.push(...chosen);render();
    });
    rootEl.querySelector('[data-feed-compose]')?.addEventListener('submit',async event=>{
      event.preventDefault();if(composeText?._polishApi?.polishing || state.composerBusy||!(state.composerText.trim()||state.composerFiles.length||state.composerGif||state.composerAudioFile))return;
      if(state.composerText.length>5000){showToast?.('Post is too long','Keep the post under 5,000 characters.',false);return;}
      const eligible=eligibleMentions();
      const tagged=state.composerMentionApi?.selectedMentions?.() || [];
      const mentionIds=eligible.filter(user=>tagged.some(person=>person.id===user.id) || state.composerMentions.has(user.id) || state.composerText.toLowerCase().includes(`@${firstText(user.name,user.display_name,user.email).toLowerCase()}`)).map(user=>user.id);
      state.composerBusy=true;render();
      try{
        state.composerOperationId ||= globalThis.crypto?.randomUUID?.() || `manual_${Date.now()}`;
        const response=await window.ChannelsAPI.feed.createPost(orgId(),{text:state.composerText.trim(),department_id:state.composerDepartment,mention_user_ids:mentionIds,client_msg_id:state.composerOperationId,has_uploads:!!(state.composerFiles.length||state.composerAudioFile),...(state.composerGif?{giphy:state.composerGif}:{}),...(state.composerAudioNote?{audio_note:state.composerAudioNote}:{})});
        const postId=response.post.id;
        for(const file of [...state.composerFiles]){
          await window.ChannelsAPI.feed.upload(orgId(),postId,file);
          state.composerFiles.shift();URL.revokeObjectURL(state.composerPreviewUrls.get(file));state.composerPreviewUrls.delete(file);
        }
        if(state.composerAudioFile){await window.ChannelsAPI.feed.upload(orgId(),postId,state.composerAudioFile);clearComposerAudio();}
        state.composerOpen=false;state.composerText='';state.composerDepartment='';state.composerMentions.clear();state.composerPreviewIndex=-1;state.composerOperationId='';state.composerGif=null;state.composerAudioNote=null;
        await load({toast:true});
      }catch(error){showToast?.('Could not post',error?.message || 'Try again.',false);}
      finally{state.composerBusy=false;render();}
    });
    rootEl.querySelector('.pf-search input[type="search"]')?.addEventListener('input', (event) => {
      state.query = event.target.value || '';
      state.visible = PAGE_SIZE;
      renderDynamic();
      photoContentSearch(state, state.query, '', renderDynamic);
    });
    rootEl.querySelector('[data-photo-feed-upload]')?.addEventListener('click', () => {
      if (typeof state.onUpload === 'function') state.onUpload();
    });
    rootEl.querySelectorAll('.pf-density [data-density]').forEach((btn) => btn.addEventListener('click', () => {
      state.density = state.densityChoice = btn.dataset.density || 'comfortable';
      writeFeedPreferences();
      render();
    }));
    rootEl.querySelector('[data-feed-settings]')?.addEventListener('click', () => { window.FirstMateAppSettings.open('feed', '', { orgId:orgId() }).catch((error) => showToast(feedText('feed_settings','Settings'), error?.message, false)); });
    rootEl.querySelector('[data-feed-shown]')?.addEventListener('click', () => {
      state.shownMenuOpen = !state.shownMenuOpen;
      render();
    });
    rootEl.querySelectorAll('[data-feed-shown-close],[data-feed-shown-done]').forEach((button) => button.addEventListener('click', () => {
      state.shownMenuOpen = false;
      state.presetEditing = '';
      render();
    }));
    const showActivity = (ids) => {
      state.visibleActivity = new Set(ids);
      state.visible = PAGE_SIZE;
      writeFeedPreferences();
      render();
    };
    rootEl.querySelectorAll('[data-feed-preset]').forEach((button) => button.addEventListener('click', () => {
      const preset = feedPresets().find((item) => item.id === button.dataset.feedPreset);
      if (!preset) return;
      if (state.presetEditing) state.presetEditing = preset.id;
      showActivity(preset.activity);
    }));
    // Customize: the boxes below now set what the preset shows (the one showing, else the first), saved as they change.
    rootEl.querySelector('[data-feed-preset-customize]')?.addEventListener('click', () => {
      const presets = feedPresets();
      const preset = presets.find((item) => item.id === feedActivePresetId()) || presets[0];
      if (!preset) return;
      state.presetEditing = preset.id;
      showActivity(preset.activity);
    });
    rootEl.querySelector('[data-feed-preset-done]')?.addEventListener('click', () => { state.presetEditing = ''; render(); });
    rootEl.querySelector('[data-feed-preset-reset]')?.addEventListener('click', () => {
      const preset = feedPresets().find((item) => item.id === state.presetEditing);
      if (!preset) return;
      saveFeedPreset(preset.id, null);
      showActivity(preset.defaultActivity);
    });
    // Reset shows every kind of activity again (the default) and keeps the sheet open.
    rootEl.querySelector('[data-feed-shown-reset]')?.addEventListener('click', () => {
      state.presetEditing = '';
      state.visibleActivity = new Set(DEFAULT_ACTIVITY_FILTERS);
      state.feedHidden = new Set();
      writeFeedHidden();
      state.visible = PAGE_SIZE;
      writeFeedPreferences();
      render();
    });
    rootEl.querySelectorAll('[data-feed-filter-id]').forEach((button) => button.addEventListener('click', () => {
      const group = button.dataset.feedFilterGroup || '';
      const id = button.dataset.feedFilterId || '';
      const selected = group === 'media' ? state.visibleMedia : (group === 'activity' ? state.visibleActivity : (group === 'tags' ? state.visibleTags : state.visibleDocuments));
      const editing = group === 'activity' && state.presetEditing;
      // A preset shows at least one kind of activity.
      if (editing && selected.has(id) && selected.size === 1) return;
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
      if (editing) {
        const activity = feedPresetActivity([...selected]);
        const preset = feedPresets().find((item) => item.id === state.presetEditing);
        saveFeedPreset(state.presetEditing, preset && activity.join(',') === preset.defaultActivity.join(',') ? null : activity);
      }
      state.visible = PAGE_SIZE;
      writeFeedPreferences();
      if (group === 'documents' && selected.has(id) && !state.documentsLoaded) void loadFeedDocuments();
      render();
    }));
    rootEl.querySelectorAll('[data-filter-group-action]').forEach((button) => button.addEventListener('click', () => {
      const group = button.dataset.feedFilterGroup || '';
      const ids = group === 'media' ? DEFAULT_MEDIA_FILTERS : (group === 'activity' ? DEFAULT_ACTIVITY_FILTERS : (group === 'tags' ? mediaTagOptions(state.items, state.visibleTags).map((entry) => entry.id) : DOCUMENT_FILTERS.map((entry) => entry.id)));
      const selected = group === 'media' ? state.visibleMedia : (group === 'activity' ? state.visibleActivity : (group === 'tags' ? state.visibleTags : state.visibleDocuments));
      selected.clear();
      if (button.dataset.filterGroupAction === 'all') ids.forEach((id) => selected.add(id));
      state.visible = PAGE_SIZE;
      writeFeedPreferences();
      if (group === 'documents' && selected.size && !state.documentsLoaded) void loadFeedDocuments();
      render();
    }));
    bindDynamic();
  }
  function bindDynamic(options = {}){
    const rootEl = state.root;
    if (!rootEl) return;
    bindFeedPosts(rootEl);
    window.FirstMateAudioNotes?.hydrate?.(rootEl);
    state.mosaicObserver?.disconnect();
    state.noteObserver?.disconnect();
    state.mediaResizeObserver?.disconnect();
    const notes=[...rootEl.querySelectorAll('.pf-note')];
    const measureNote=(note)=>{
      const measure=note.querySelector('.pf-note-measure');
      if (!measure) return;
      const lineHeight=parseFloat(getComputedStyle(measure).lineHeight) || 17;
      const expandable=measure.scrollHeight > lineHeight * (note.classList.contains('pf-note-list') ? 2.25 : 1.5);
      note.classList.toggle('expandable',expandable);
      if (!expandable) {
        note.classList.remove('expanded');
        const button=note.querySelector('[data-feed-note-toggle]');
        button?.setAttribute('aria-expanded','false');
        button?.setAttribute('aria-label','Expand note');
      }
    };
    notes.forEach(measureNote);
    if(notes.length && typeof ResizeObserver === 'function'){
      state.noteObserver=new ResizeObserver(entries=>entries.forEach(({target})=>measureNote(target.parentElement)));
      notes.forEach(note=>{const measure=note.querySelector('.pf-note-measure');if(measure)state.noteObserver.observe(measure);});
    }
    const mediaRows=[...rootEl.querySelectorAll('.pf-feed-list-media')];
    const fitMedia=media=>{
      const thumbs=[...media.querySelectorAll('.pf-thumb')],more=media.querySelector('.pf-feed-list-more');
      if(!thumbs.length)return;
      thumbs.forEach(thumb=>{thumb.hidden=false;});
      if(more)more.hidden=true;
      const width=media.clientWidth,gap=parseFloat(getComputedStyle(media).columnGap)||6;
      const thumbWidth=thumbs[0].getBoundingClientRect().width;
      if(!width || !thumbWidth)return;
      let count=Math.min(thumbs.length,Math.max(1,Math.floor((width+gap)/(thumbWidth+gap))));
      if(count<thumbs.length && more){
        more.hidden=false;
        const moreWidth=more.getBoundingClientRect().width;
        count=Math.max(1,Math.min(count,Math.floor((width-moreWidth)/(thumbWidth+gap))));
      }
      thumbs.forEach((thumb,index)=>{thumb.hidden=index>=count;});
      if(more)more.hidden=count>=thumbs.length;
    };
    mediaRows.forEach(fitMedia);
    if(mediaRows.length && typeof ResizeObserver==='function'){
      state.mediaResizeObserver=new ResizeObserver(entries=>entries.forEach(({target})=>fitMedia(target)));
      mediaRows.forEach(media=>state.mediaResizeObserver.observe(media));
    }
    if(state.mosaicResizeHandler){window.removeEventListener('resize',state.mosaicResizeHandler);state.mosaicResizeHandler=null;}
    rootEl.querySelector('[data-selection-clear]')?.addEventListener('click', () => {
      setSelectionMode(false);
      render();
    });
    const selectionDownload = rootEl.querySelector('[data-selection-download]');
    selectionDownload?.addEventListener('pointerenter', () => { selectionHasMarkup(selectedItems()); });
    selectionDownload?.addEventListener('click', () => {
      if (state.downloadMenuOpen) { state.downloadMenuOpen = false; render(); return; }
      selectionDownloadClick(selectionDownload, selectedItems(), () => { state.downloadMenuOpen = true; render(); }, downloadSelected);
    });
    rootEl.querySelector('[data-selection-delete]')?.addEventListener('click', async () => {
      await trashItems(selectedItems().filter((item) => !item.unassigned));
      setSelectionMode(false);
      render();
    });
    rootEl.querySelector('[data-selection-assign]')?.addEventListener('click', () => {
      void openAssignSheet(visibleUnassigned().filter((item) => state.selected.has(item.id)));
    });
    rootEl.querySelectorAll('[data-feed-unassigned-assign]').forEach((button) => button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void openAssignSheet(visibleUnassigned().filter((item) => item.batchKey === button.dataset.feedUnassignedAssign));
    }));
    rootEl.querySelector('[data-feed-unassigned-all]')?.addEventListener('click', () => {
      state.unassignedAll = !state.unassignedAll;
      renderDynamic();
    });
    rootEl.querySelector('[data-selection-restore]')?.addEventListener('click', async () => {
      await restoreItems(selectedItems());
      setSelectionMode(false);
      render();
    });
    rootEl.querySelector('[data-selection-hard-delete]')?.addEventListener('click', async () => {
      await hardDeleteItems(selectedItems());
      setSelectionMode(false);
      render();
    });
    rootEl.querySelector('[data-download-selected-plain]')?.addEventListener('click', () => downloadSelected(false));
    rootEl.querySelector('[data-download-selected-markup]')?.addEventListener('click', () => downloadSelected(true));
    rootEl.querySelectorAll('[data-photo-select]').forEach((box) => box.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (state.suppressClickId === box.dataset.photoSelect) {
        state.suppressClickId = '';
        return;
      }
      toggleSelection(box.dataset.photoSelect, event);
      render();
    }));
    rootEl.querySelectorAll('[data-photo-feed-id]').forEach((btn) => {
      btn.addEventListener('pointerdown', (event) => {
        startDragSelectionCandidate(btn.dataset.photoFeedId || '', event);
      });
      btn.addEventListener('dragstart', (event) => event.preventDefault());
      btn.addEventListener('pointerenter', () => {
        return;
      });
      btn.addEventListener('click', (event) => {
        if (state.suppressClickId === btn.dataset.photoFeedId) {
          state.suppressClickId = '';
          event.preventDefault();
          return;
        }
        if (state.selectionMode) {
          event.preventDefault();
          toggleSelection(btn.dataset.photoFeedId, event);
          render();
          return;
        }
        if (state.trashMode) {
          event.preventDefault();
          toggleSelection(btn.dataset.photoFeedId, event);
          render();
          return;
        }
        const items = filteredItems();
        const index = Math.max(0, items.findIndex((item) => item.id === btn.dataset.photoFeedId));
        openFeedViewerAt(index);
      });
    });
    rootEl.querySelector('.pf-mobile-post')?.addEventListener('click',event=>{state.composerTop=Math.max(0,Math.round(event.currentTarget.getBoundingClientRect().top));state.composerOpen=true;render();state.root?.querySelector('[data-feed-compose-text]')?.focus();});
    // Tapping a photo entry anywhere but its own controls opens the photo, not the project.
    rootEl.querySelectorAll('[data-feed-open-photo]').forEach((row) => row.addEventListener('click', (event) => {
      if (state.selectionMode || state.trashMode) return;
      if (event.target.closest('button,a,input,select,textarea,[role="button"],[data-fm-summary-type],.pf-note')) return;
      const items = filteredItems();
      const index = items.findIndex((item) => item.id === row.dataset.feedOpenPhoto);
      if (index >= 0) openFeedViewerAt(index);
    }));
    rootEl.querySelectorAll('[data-feed-more-project-id]').forEach((btn) => btn.addEventListener('click', () => {
      const id=cleanText(btn.dataset.feedMoreProjectId);
      openProject(projectForId(id),{groupKey:id,tab:'photos'}).catch((error)=>{
        console.warn('Could not open project photos from Feed',error);
        showToast?.('Project issue',error?.message || 'Could not open that project.',false);
      });
    }));
    rootEl.querySelectorAll('[data-feed-project-id]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const id = cleanText(btn.dataset.feedProjectId);
        const project = projectForId(id);
        openProject(project, { groupKey:id, tab:cleanText(btn.dataset.feedProjectTab) || (state.density==='list'?'map':'photos') }).catch((error) => {
          console.warn('Could not open project from Feed', error);
          showToast?.((globalThis.PlatformLanguage?.text("photos","m_3d2585ab4e8b80","Project issue") ?? "Project issue"), error?.message || 'Could not open that project.', false);
        });
      });
    });
    rootEl.querySelectorAll('[data-feed-note-toggle]').forEach((button) => {
      button.addEventListener('click', () => {
        const note = button.closest('.pf-note');
        const expanded = note?.classList.toggle('expanded') || false;
        button.setAttribute('aria-expanded', String(expanded));
        button.setAttribute('aria-label', expanded ? 'Collapse note' : 'Expand note');
      });
    });
    rootEl.querySelectorAll('[data-feed-document-id]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const id = cleanText(btn.dataset.feedDocumentId);
        openFeedEntry(feedEntries().find((item) => item.id === id) || feedEntries().find((item) => item.document?.id === id));
      });
    });
    // Tapping an entry anywhere but its own controls opens it (GP-116); posts keep their own controls.
    rootEl.querySelectorAll('[data-feed-open-entry]').forEach((row) => row.addEventListener('click', (event) => {
      if (state.selectionMode || state.trashMode) return;
      if (event.target.closest('button,a,input,select,textarea,[role="button"],[data-fm-summary-type],.pf-note')) return;
      const id = cleanText(row.dataset.feedOpenEntry);
      openFeedEntry(feedEntries().find((item) => item.id === id));
    }));
    rootEl.querySelectorAll('[data-photo-project-open]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const key = btn.dataset.photoProjectOpen || '';
        const group = filteredGroups().find((entry) => entry.key === key || (entry.projectId || entry.projectTitle) === key);
        openProject(group?.project || {}, { groupKey: key }).catch((error) => {
          console.warn('Could not open project from Photo Feed', error);
          showToast?.((globalThis.PlatformLanguage?.text("photos","m_3d2585ab4e8b80","Project issue") ?? "Project issue"), error?.message || 'Could not open that project.', false);
        });
      });
    });
    bindThumbLoading(rootEl);
    rootEl.querySelectorAll('[data-photo-user-open]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!userModalsEnabled()) return;
        const key = btn.dataset.photoUserOpen || '';
        const items = filteredItems().filter((item) => uploaderUsers([item]).some((user) => user.key === key));
        const user = uploaderUsers(items)[0] || { key, name: btn.textContent || (globalThis.PlatformLanguage?.text("photos","m_dfd6687ea85fad","User") ?? "User") };
        openUserModal(user, items);
      });
    });
    if (!state.pointerUpBound) {
      state.pointerUpBound = true;
      window.addEventListener('pointermove', (event) => {
        if (!state.dragSelecting) return;
        const distance = Math.hypot(event.clientX - state.dragStartX, event.clientY - state.dragStartY);
        if (!state.dragMoved && distance < 5) return;
        const thumb = feedTileAtPoint(event);
        const id = thumb?.dataset?.photoFeedId || '';
        if (!id || id !== state.dragStartId) state.dragLeftStartTile = true;
        if (!state.dragMoved) {
          state.dragMoved = true;
          state.selectionMode = true;
          state.suppressClickId = state.dragStartId;
          state.root?.querySelector?.('.pf-wrap')?.classList.add('selection-mode');
          previewDragRange(state.dragStartId);
        }
        event.preventDefault();
        if (!id) return;
        previewDragRange(id);
      });
      window.addEventListener('pointerup', (event) => {
        const moved = state.dragMoved;
        const releasedTile = moved ? feedTileAtPoint(event) : null;
        const releasedId = releasedTile?.dataset?.photoFeedId || '';
        const jitterClick = moved
          && !state.dragLeftStartTile
          && releasedId === state.dragStartId
          && !isSelectionControlAtPoint(event);
        const startId = state.dragStartId;
        const committed = moved && !jitterClick ? commitDragSelection() : false;
        if (!moved) state.dragPreview.clear();
        if (jitterClick) {
          state.dragPreview.forEach((id) => setTilePreview(id, state.selected.has(id)));
          state.dragPreview.clear();
          state.selectionMode = state.selected.size > 0;
        }
        const shouldRender = committed || moved;
        state.dragSelecting = false;
        state.dragStartId = '';
        state.dragStartX = 0;
        state.dragStartY = 0;
        state.dragMode = 'add';
        state.dragMoved = false;
        state.dragLeftStartTile = false;
        if (jitterClick) {
          state.suppressClickId = startId;
          render();
          handleTileClickLike(startId, event);
        } else if (shouldRender) render();
        if (moved) setTimeout(() => { state.suppressClickId = ''; }, 120);
        else state.suppressClickId = '';
      });
      // A touch that turns into a scroll is cancelled: it must not leave a drag selection waiting for the next tap.
      window.addEventListener('pointercancel', () => {
        if (!state.dragSelecting) return;
        state.dragPreview.forEach((id) => setTilePreview(id, state.selected.has(id)));
        state.dragPreview.clear();
        state.dragSelecting = false;
        state.dragStartId = '';
        state.dragMoved = false;
        state.dragLeftStartTile = false;
        state.suppressClickId = '';
        state.selectionMode = state.selected.size > 0;
        state.root?.querySelector?.('.pf-wrap')?.classList.toggle('selection-mode', state.selectionMode);
      });
    }
    const sentinel = rootEl.querySelector('[data-feed-sentinel]');
    state.observer?.disconnect?.();
    if (sentinel && typeof sentinel.nodeType === 'number') {
      state.observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          if(!sentinel.isConnected || sentinel!==state.root?.querySelector('[data-feed-sentinel]'))return;
          state.visible += PAGE_SIZE;
          renderDynamic();
        }
      }, { root: rootEl.querySelector('[data-feed-scroll]'), rootMargin:`0px 0px ${Math.max(400,Math.min(900,rootEl.querySelector('[data-feed-scroll]')?.clientHeight || 600))}px 0px`, threshold: 0.1 });
      state.observer.observe(sentinel);
    }
  }
  // Whether a photo has markup, fetched once per media and kept current by fm:media-markup-saved. The Download
  // menus offer "with" and "without markup" only when something selected has markup; otherwise Download downloads.
  function photoHasMarkup(photo = {}){
    const mediaId = cleanText(photo.media_id);
    const load = window.FirstMateMarkup?.loadMarkup;
    if (!mediaId || galleryMediaType(photo) !== 'photo' || typeof load !== 'function') return Promise.resolve(false);
    if (!markupPresence.has(mediaId)) {
      const pending = Promise.resolve(load(orgId(), mediaId)).then((items) => Array.isArray(items) && items.length > 0, () => false);
      markupPresence.set(mediaId, pending);
      pending.then((value) => { if (markupPresence.get(mediaId) === pending) markupPresence.set(mediaId, value); });
    }
    return Promise.resolve(markupPresence.get(mediaId));
  }
  async function selectionHasMarkup(items = []){
    const photos = items.map((item) => item?.photo).filter(Boolean);
    let found = false;
    let next = 0;
    const worker = async () => {
      while (!found && next < photos.length) {
        if (await photoHasMarkup(photos[next++])) found = true;
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, photos.length) }, worker));
    return found;
  }
  // The Download button: opens the markup menu when a selected photo has markup, otherwise downloads at once.
  async function selectionDownloadClick(button, items, openMenu, download){
    if (!items.length || button.getAttribute('aria-busy') === 'true') return;
    button.setAttribute('aria-busy', 'true');
    const icon = button.querySelector('.fa-download');
    icon?.classList.replace('fa-download', 'fa-spinner');
    icon?.classList.add('fa-spin');
    const marked = await selectionHasMarkup(items);
    button.removeAttribute('aria-busy');
    icon?.classList.remove('fa-spin');
    icon?.classList.replace('fa-spinner', 'fa-download');
    if (marked) openMenu();
    else download(false);
  }
  async function downloadSelected(withMarkup){
    const items = selectedItems();
    if (!items.length) return;
    state.downloadMenuOpen = false;
    render();
    try {
      if (!window.FirstMateMarkup?.downloadPhotoZip) throw new Error('Photo download tools are not available.');
      await window.FirstMateMarkup?.downloadPhotoZip?.(items.map((item) => ({ ...item.photo, __project: item.project })), { withMarkup });
      showToast?.((globalThis.PlatformLanguage?.text("photos","m_de25a6a2b4b2ce","Media downloaded") ?? "Media downloaded"), ((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_75fdc317b24fbd",`${v0} item${v1} prepared.`,{v0,v1}) ?? `${v0} item${v1} prepared.`)(items.length,items.length === 1 ? '' : 's'), true);
    } catch (error) {
      console.warn('Photo download failed', error);
      showToast?.((globalThis.PlatformLanguage?.text("photos","m_01bd3117125ba8","Download failed") ?? "Download failed"), error?.message || 'Could not download selected media.', false);
    }
  }
  async function ensureLoaded(){
    if (!state.loaded && !state.loading) await load();
    return state.loaded;
  }
  async function trashStats(){
    await ensureLoaded();
    return trashStatsFromItems(allTrashItems());
  }
  async function saveProjectPhotos(project, photos, metadata = {}){
    const oid = orgId();
    const projectId = cleanText(project?.id);
    if (!oid || !projectId) throw new Error('Project is missing.');
    const library = photoLibrary();
    if (library?.savePhotos) return library.savePhotos(oid, projectId, project, photos, metadata);
    return window.PlatformAPI?.projects?.save?.(oid, projectId, { ...(project || {}), photos, updated_at: new Date().toISOString() }, metadata);
  }
  function replaceStateProject(project, photos){
    const projectId = cleanText(project?.id);
    const nextProject = { ...(project || {}), photos };
    state.projects = state.projects.map((entry) => cleanText(entry.id) === projectId ? { ...entry, photos } : entry);
    state.items = buildItems(state.projects);
    state.groups = buildGroups(state.items);
    return nextProject;
  }
  async function mutatePhotoItems(items = [], action = 'trash', options = {}){
    const byProject = new Map();
    items.forEach((item) => {
      const key = cleanText(item.projectId || item.project?.id);
      if (!key) return;
      if (!byProject.has(key)) byProject.set(key, { project: item.project || {}, items: [] });
      byProject.get(key).items.push(item);
    });
    let affectedPhotos = 0;
    let affectedBytes = 0;
    const updated = [];
    for (const { project, items: projectItems } of byProject.values()) {
      const targets = new Set(projectItems.map((item) => photoIdentity(item.photo)).filter(Boolean));
      const sourcePhotos = projectPhotosRaw(project).length ? projectPhotosRaw(project) : normalizePhotos(project);
      // A photo that never left this device: deleting it takes back its upload. Nothing goes to the trash.
      const uploading = action === 'restore' ? new Set() : await uploadsWaiting(sourcePhotos.filter((photo) => targets.has(photoIdentity(photo))).map(offlineMediaId));
      const waiting = new Set(sourcePhotos.filter((photo) => targets.has(photoIdentity(photo)) && uploading.has(offlineMediaId(photo))).map((photo) => photoIdentity(photo)));
      const nextPhotos = [];
      sourcePhotos.forEach((photo) => {
        const isTarget = targets.has(photoIdentity(photo));
        if (!isTarget) {
          nextPhotos.push(photo);
          return;
        }
        affectedPhotos += 1;
        if (waiting.has(photoIdentity(photo))) return;
        affectedBytes += photoSizeBytes(photo);
        if (action === 'hard_delete') return;
        nextPhotos.push(withTrashState(photo, action === 'trash'));
      });
      for (const id of waiting) await discardWaitingMedia(offlineMediaId(sourcePhotos.find((entry) => photoIdentity(entry) === id)));
      // The list is saved without it too, in case the list save that added it had already reached the server.
      await saveProjectPhotos(project, nextPhotos, { source: `photo_${action}` });
      updated.push(replaceStateProject(project, nextPhotos));
      if (typeof options.onProjectPhotosChanged === 'function') options.onProjectPhotosChanged(nextPhotos, updated.at(-1));
    }
    if (action === 'hard_delete' && affectedBytes > 0) {
      await window.PlatformAPI?.mediaStorage?.increment?.(orgId(), -affectedBytes, { source: 'photo_trash_empty' }).catch(() => null);
    }
    window.dispatchEvent(new CustomEvent('fm:photos:changed', { detail: { action, count: affectedPhotos, bytes: affectedBytes } }));
    return { count: affectedPhotos, bytes: affectedBytes };
  }
  // Asks before a trash or a permanent delete (restore needs no question).
  async function confirmPhotoMutation(action, count){
    if (action === 'trash') return !!(await (window.PlatformUI?.confirm?.(((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_25d73fd9f0ab17",`Move ${v0} media item${v1} to trash? They will still count toward storage until the trash is emptied.`,{v0,v1}) ?? `Move ${v0} media item${v1} to trash? They will still count toward storage until the trash is emptied.`)(count,count === 1 ? '' : 's'), {
      title: (globalThis.PlatformLanguage?.text("photos","m_f46cc145599314","Delete Media") ?? "Delete Media"), okLabel: 'Move to Trash', cancelLabel: 'Cancel', danger: true
    }) || Promise.resolve(confirm(((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_816965d2c9412c",`Move ${v0} media item${v1} to trash?`,{v0,v1}) ?? `Move ${v0} media item${v1} to trash?`)(count,count === 1 ? '' : 's')))));
    if (action === 'hard_delete') return !!(await (window.PlatformUI?.confirm?.(((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_9b90c1a8e966ac",`Permanently delete ${v0} media item${v1}? This cannot be undone.`,{v0,v1}) ?? `Permanently delete ${v0} media item${v1}? This cannot be undone.`)(count,count === 1 ? '' : 's'), {
      title: (globalThis.PlatformLanguage?.text("photos","m_b46b81caf87da4","Empty Trash") ?? "Empty Trash"), okLabel: 'Delete Forever', cancelLabel: 'Cancel', danger: true
    }) || Promise.resolve(confirm(((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_f2c5d6c4baea41",`Permanently delete ${v0} media item${v1}?`,{v0,v1}) ?? `Permanently delete ${v0} media item${v1}?`)(count,count === 1 ? '' : 's')))));
    return true;
  }
  function photoMutationToast(action, count){
    const s = count === 1 ? '' : 's';
    if (action === 'trash') showToast?.((globalThis.PlatformLanguage?.text("photos","m_e6ced0d83aa8e5","Moved to trash") ?? "Moved to trash"), ((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_43d21e107c88ec",`${v0} media item${v1} moved.`,{v0,v1}) ?? `${v0} media item${v1} moved.`)(count,s), true);
    if (action === 'restore') showToast?.((globalThis.PlatformLanguage?.text("photos","m_098dff4e70719e","Restored") ?? "Restored"), ((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_32b7225187968f",`${v0} media item${v1} restored.`,{v0,v1}) ?? `${v0} media item${v1} restored.`)(count,s), true);
    if (action === 'hard_delete') showToast?.((globalThis.PlatformLanguage?.text("photos","m_3f67e34639ad71","Deleted forever") ?? "Deleted forever"), ((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_11aab462b7e7b1",`${v0} media item${v1} removed.`,{v0,v1}) ?? `${v0} media item${v1} removed.`)(count,s), true);
  }
  async function trashItems(items = [], options = {}){
    if (!items.length) return { count: 0, bytes: 0 };
    if (!(await confirmPhotoMutation('trash', items.length))) return { count: 0, bytes: 0 };
    const result = await mutatePhotoItems(items, 'trash', options);
    photoMutationToast('trash', result.count);
    return result;
  }
  async function restoreItems(items = [], options = {}){
    const result = await mutatePhotoItems(items, 'restore', options);
    photoMutationToast('restore', result.count);
    return result;
  }
  async function hardDeleteItems(items = [], options = {}){
    if (!items.length) return { count: 0, bytes: 0 };
    if (!(await confirmPhotoMutation('hard_delete', items.length))) return { count: 0, bytes: 0 };
    const result = await mutatePhotoItems(items, 'hard_delete', options);
    photoMutationToast('hard_delete', result.count);
    return result;
  }
  async function emptyTrash(){
    await ensureLoaded();
    const items = allTrashItems();
    if (!items.length) return { count: 0, bytes: 0 };
    return hardDeleteItems(items);
  }
  async function openTrash(){
    injectStyles();
    await ensureLoaded();
    document.getElementById('pfTrashModal')?.remove();
    const modal = document.createElement('div');
    modal.id = 'pfTrashModal';
    modal.className = 'pf-trash-modal';
    const currentStats = trashStatsFromItems(allTrashItems());
    modal.innerHTML = `
      <div class="pf-trash-shell">
        <div class="pf-trash-head">
          <div><strong><i class="fas fa-trash"></i>${(globalThis.PlatformLanguage?.htmlText("photos","m_89e3b5685a73e8"," Trash") ?? " Trash")}</strong><span data-trash-summary>${((v0,v1,v2) => globalThis.PlatformLanguage?.htmlText("photos","m_bb5db1f723b03a",`${v0} media item${v1} | ${v2}`,{v0,v1,v2}) ?? `${v0} media item${v1} | ${v2}`)(escapeHtml(currentStats.count),currentStats.count === 1 ? '' : 's',escapeHtml(formatBytes(currentStats.bytes)))}</span></div>
          <div class="pf-selection-actions">
            <button type="button" class="pf-action danger" data-trash-empty><i class="fas fa-trash"></i>${(globalThis.PlatformLanguage?.htmlText("photos","m_fe9f87c79c5388"," Empty Trash") ?? " Empty Trash")}</button>
            <button type="button" class="pf-trash-close" data-trash-close aria-label="${(globalThis.PlatformLanguage?.htmlText("photos","m_bef1bdc6b4d7cc","Close trash") ?? "Close trash")}"><i class="fas fa-times"></i></button>
          </div>
        </div>
        <div class="pf-trash-body"><div data-trash-feed style="height:100%;min-height:0"></div></div>
      </div>`;
    document.body.appendChild(modal);
    let modalHandle = null;
    const close = () => {
      modalHandle?.unregister?.();
      modalHandle = null;
      modal.remove();
    };
    const updateSummary = () => {
      const stats = trashStatsFromItems(allTrashItems());
      const summary = modal.querySelector('[data-trash-summary]');
      if (summary) summary.textContent = ((v0,v1,v2) => globalThis.PlatformLanguage?.text("photos","m_bb5db1f723b03a",`${v0} media item${v1} | ${v2}`,{v0,v1,v2}) ?? `${v0} media item${v1} | ${v2}`)(stats.count,stats.count === 1 ? '' : 's',formatBytes(stats.bytes));
    };
    const remount = () => {
      mountProjectGallery(modal.querySelector('[data-trash-feed]'), {
        projects: state.projects,
        title: (globalThis.PlatformLanguage?.text("photos","m_2d388bb64c08d8","Trash") ?? "Trash"),
        icon: 'fa-trash',
        trashMode: true,
        uploadLabel: '',
        enableProjectLinks: true,
        onProjectPhotosChanged: () => updateSummary()
      });
      updateSummary();
    };
    modal.querySelector('[data-trash-close]')?.addEventListener('click', close);
    modalHandle = window.Portal?.modals?.register?.(modal, {
      id: 'photo-trash',
      closeOnEscape: true,
      closeOnBackdrop: true,
      onClose: close
    });
    modal.querySelector('[data-trash-empty]')?.addEventListener('click', async () => {
      await emptyTrash();
      remount();
    });
    const onChange = () => { if (document.body.contains(modal)) remount(); };
    window.addEventListener('fm:photos:changed', onChange);
    const originalRemove = modal.remove.bind(modal);
    modal.remove = () => {
      modalHandle?.unregister?.();
      modalHandle = null;
      window.removeEventListener('fm:photos:changed', onChange);
      originalRemove();
    };
    remount();
  }
  function userMatchesUploader(user = {}, item = {}){
    const up = uploader(item.photo);
    const keys = [up.id, up.email, up.name].map(cleanText).filter(Boolean).map((value) => value.toLowerCase());
    return [user.id, user.email, user.name, user.key].map(cleanText).filter(Boolean).map((value) => value.toLowerCase()).some((value) => keys.includes(value));
  }
  async function enrichUser(user = {}){
    const fallback = { ...(user || {}) };
    const users = await window.FirstMateTags?.listUsers?.(orgId()).catch(() => []) || [];
    const key = userKey(fallback);
    const found = users.find((candidate) => (
      (candidate.id && cleanText(candidate.id).toLowerCase() === key)
      || (candidate.email && cleanText(candidate.email).toLowerCase() === key)
      || (candidate.name && cleanText(candidate.name).toLowerCase() === key)
      || (candidate.id && fallback.id && cleanText(candidate.id).toLowerCase() === cleanText(fallback.id).toLowerCase())
      || (candidate.email && fallback.email && cleanText(candidate.email).toLowerCase() === cleanText(fallback.email).toLowerCase())
    ));
    return found ? { ...fallback, ...found, avatar: cleanText(found.avatar || fallback.avatar) } : fallback;
  }
  function projectsFromUserItems(items = []){
    const map = new Map();
    items.forEach((item) => {
      const key = item.projectId || item.projectTitle || 'project';
      if (!map.has(key)) map.set(key, { ...(item.project || {}), id: item.projectId, photos: [] });
      map.get(key).photos.push(item.photo);
    });
    return [...map.values()];
  }
  async function openUserModal(user = {}, items = [], options = {}){
    if (!userModalsEnabled()) return;
    injectStyles();
    state.activeUserModal?.close?.({ fromRoute:true });
    document.getElementById('pfUserModal')?.remove();
    const enriched = await enrichUser(user);
    if (!items.length && !state.loaded && !state.loading) await load().catch(() => null);
    const name = cleanText(enriched.name || enriched.label || enriched.email || 'User');
    const email = cleanText(enriched.email || '');
    const avatar = cleanText(enriched.avatar || enriched.avatar_url || enriched.photo_url || enriched.profile_photo_url || enriched.raw?.avatar || enriched.raw?.avatar_url);
    const initial = (name || email || '?').slice(0, 1).toUpperCase();
    const showActivity = userActivityEnabled();
    const userRouteKey = cleanText(enriched.id || enriched.email || enriched.name);
    const modal = document.createElement('div');
    modal.id = 'pfUserModal';
    modal.className = 'pf-user-modal';
    modal.innerHTML = `
      <div class="pf-user-shell">
        <aside class="pf-user-side">
          <div class="pf-user-avatar">${String(avatar ? `<img src="${escapeHtml(avatar)}" alt="">` : escapeHtml(initial))}</div>
          <div class="pf-user-name">${String(escapeHtml(name))}</div>
          <div class="pf-user-contact">
            ${String(email ? `<span><i class="fas fa-envelope"></i> ${escapeHtml(email)}</span>` : '')}
            ${String(enriched.id ? `<span><i class="fas fa-id-card"></i> ${escapeHtml(enriched.id)}</span>` : '')}
          </div>
        </aside>
        <main class="pf-user-main">
          <div class="pf-user-main-head">
            <div class="pf-user-main-title">${(globalThis.PlatformLanguage?.htmlText("photos","m_6f5dea53bf13f4","Profile") ?? "Profile")}</div>
            <div class="pf-user-head-actions">
              <div class="pf-user-tabs">
                <button type="button" class="pf-user-tab active" data-user-tab="photos">${String(escapeHtml(window.Portal?.terminology?.get?.('photos.photos_view', 'Photos') || 'Photos'))}</button>
                ${String(showActivity ? `<button type="button" class="pf-user-tab" data-user-tab="activity">${escapeHtml(window.Portal?.terminology?.get?.('photos.activity_view', 'Activity') || 'Activity')}</button>` : '')}
              </div>
              <button type="button" class="pf-user-close" data-user-close aria-label="${(globalThis.PlatformLanguage?.htmlText("photos","m_f7d93ca06bc15a","Close user") ?? "Close user")}"><i class="fas fa-times"></i></button>
            </div>
          </div>
          <div class="pf-user-panel" data-user-panel></div>
        </main>
      </div>`;
    document.body.appendChild(modal);
    let modalHandle = null;
    const close = (closeOptions = {}) => {
      modalHandle?.unregister?.();
      modalHandle = null;
      modal.remove();
      if (state.activeUserModal?.element === modal) state.activeUserModal = null;
      if (!closeOptions.fromRoute && !window.Portal?.navigation?.applying) {
        window.Portal?.navigation?.backOrClose?.(['user'], { user:null, userTab:null }, { source:'user-profile-close' });
      }
    };
    modal.querySelector('[data-user-close]')?.addEventListener('click', close);
    modalHandle = window.Portal?.modals?.register?.(modal, {
      id: 'user-profile',
      closeOnEscape: true,
      closeOnBackdrop: true,
      onClose: close
    });
    const originalRemove = modal.remove.bind(modal);
    modal.remove = () => {
      modalHandle?.unregister?.();
      modalHandle = null;
      originalRemove();
    };
    const userItems = items.length ? items : state.items.filter((item) => userMatchesUploader(enriched, item));
    const panel = modal.querySelector('[data-user-panel]');
    const setActive = (tab) => {
      modal.querySelectorAll('[data-user-tab]').forEach((btn) => btn.classList.toggle('active', btn.dataset.userTab === tab));
    };
    const showPhotos = (tabOptions = {}) => {
      setActive('photos');
      if (tabOptions.updateRoute !== false && !window.Portal?.navigation?.applying) window.Portal?.navigation?.push?.({ userTab:'photos' }, { source:'user-profile-tab', ownedKeys:['userTab'] });
      panel.innerHTML = '<div data-user-photos style="height:100%;min-height:0"></div>';
      mountProjectGallery(panel.querySelector('[data-user-photos]'), {
        projects: projectsFromUserItems(userItems),
        title: (globalThis.PlatformLanguage?.text("photos","m_2c66a61e57fe2c","Uploaded Media") ?? "Uploaded Media"),
        uploadLabel: '',
        enableProjectLinks: true
      });
    };
    const showActivityTab = async (tabOptions = {}) => {
      setActive('activity');
      if (tabOptions.updateRoute !== false && !window.Portal?.navigation?.applying) window.Portal?.navigation?.push?.({ userTab:'activity' }, { source:'user-profile-tab', ownedKeys:['userTab'] });
      panel.innerHTML = `<div class="pf-user-activity"><div class="pf-loading">${(globalThis.PlatformLanguage?.htmlText("photos","m_a74d3976fbbe47","Loading activity...") ?? "Loading activity...")}</div></div>`;
      const root = panel.querySelector('.pf-user-activity');
      const result = await window.PlatformAPI?.userActivity?.listForUser?.(orgId(), enriched, { limit: 200 }).catch((error) => ({ error }));
      if (result?.error) {
        root.innerHTML = `<div class="pf-user-empty"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("photos","m_1fc5d851a4ed4e","Could not load activity") ?? "Could not load activity")}</strong><span>${String(escapeHtml(result.error?.message || 'Try again in a moment.'))}</span></div>`;
        return;
      }
      const events = result?.events || [];
      root.innerHTML = renderActivityList(events);
      bindActivityLinks(root, events);
    };
    modal.querySelector('[data-user-tab="photos"]')?.addEventListener('click', showPhotos);
    modal.querySelector('[data-user-tab="activity"]')?.addEventListener('click', showActivityTab);
    state.activeUserModal = {
      element:modal,
      key:userRouteKey,
      close,
      setTab:(tab) => tab === 'activity' && showActivity ? showActivityTab({ updateRoute:false }) : showPhotos({ updateRoute:false })
    };
    if (!options.fromRoute && userRouteKey) window.Portal?.navigation?.push?.({ user:userRouteKey, userTab:'photos' }, { source:'user-profile-open', ownedKeys:['user','userTab'] });
    state.activeUserModal.setTab(options.tab || window.Portal?.navigation?.read?.().userTab || 'photos');
  }
  function mount(panel){
    injectStyles();
    injectUnassignedStyles();
    state.observer?.disconnect?.();
    state.root = panel;
    watchOfflineWaits(panel);
    state.unassigned = [];
    state.unassignedAll = false;
    state.canAssignMedia = false;
    state.projects = [];
    state.items = [];
    state.groups = [];
    state.documents = [];
    state.activity = [];
    state.notes = [];
    state.users = [];
    state.query = '';
    state.density = FEED_VIEW_ORDER[0];
    state.authorizedSources=new Map();
    state.posts=new Map();
    state.shownMenuOpen = false;
    state.visibleMedia = new Set(DEFAULT_MEDIA_FILTERS);
    state.visibleTags = new Set();
    state.visibleDocuments = new Set(DOCUMENT_FILTERS.map(d=>d.id));
    state.visibleActivity = new Set(DEFAULT_ACTIVITY_FILTERS);
    state.documentsLoading = false;
    state.documentsLoaded = false;
    state.visible = PAGE_SIZE;
    state.loaded = false;
    state.loading = false;
    state.selected = new Set();
    state.selectionMode = false;
    state.title = (globalThis.PlatformLanguage?.text("photos","m_3eea4dfd8e947d","Feed") ?? "Feed");
    state.subtitle = '';
    state.icon = 'fa-layer-group';
    state.uploadLabel = '';
    state.onUpload = null;
    state.enableProjectLinks = true;
    state.trashMode = false;
    state.routeRestoreKey = '';
    applyFeedRoute();
    render();
    load();
    startFeedPolling();
  }
  // ---- The shared gallery's toolbar and selection dock as slots (docs/architecture/slots.md) -------------------------
  // `photos.gallery.toolbar` (points P30, P34, C13, C15) and `photos.gallery.dock` (P31, C14) draw from their defaults
  // plus the organization's overlay. renderLocal's template still draws each row and the slot takes it over part by
  // part, so the markup, the phone rules, tests and tours are unchanged. The host's `toolbarActions` and
  // `selectionActions` are runtime sources: the gallery passes them in its slot context as data (the clicks stay the
  // host's onClick). Every gallery on a page (a project's Docs and Photos tabs are both drawn) keeps its own parts,
  // keyed by its panel, so one gallery's row never draws another's markup.
  const GALLERY_TOOLBAR = 'photos.gallery.toolbar';
  const GALLERY_DOCK = 'photos.gallery.dock';
  const galleryRows = new Map();   // gallery key -> { panel, parts: Map(slot id -> Map(item id -> element)), api }
  let gallerySeq = 0;
  const galleryEntry = (ctx) => galleryRows.get(String(ctx?.gallery?.key || '')) || null;
  const galleryPart = (ctx, slotId, itemId) => galleryEntry(ctx)?.parts.get(slotId)?.get(itemId)?.cloneNode(true) || null;
  const SLOT_ITEM_ID = /^[a-z0-9_.:-]{1,80}$/;
  /** The gallery's entry for `panel` (one per panel, kept across remounts); entries of panels gone from the page go. */
  function galleryKeyFor(panel, api){
    for (const [key, entry] of galleryRows) if (entry.panel !== panel && !entry.panel.isConnected) galleryRows.delete(key);
    const key = panel.__pfGalleryKey || (panel.__pfGalleryKey = `g${++gallerySeq}`);
    galleryRows.set(key, { panel, parts: galleryRows.get(key)?.parts || new Map(), api });
    return key;
  }
  /** Handler hooks that draw a built-in (or host) item as this gallery's adopted markup (AppSlots.legacy, per gallery). */
  function galleryLegacy(slotId){
    const part = (ctx, item) => galleryPart(ctx, slotId, item.id);
    const text = (value) => window.AppSlots?.text?.(value) ?? String(value ?? '');
    return {
      state: (ctx, item) => (part(ctx, item) ? {} : { hidden: true }),
      attributes: (ctx, item) => {
        const element = part(ctx, item);
        if (!element) return {};
        const attributes = { class: element.getAttribute('class') || false };
        for (const attribute of element.attributes) attributes[attribute.name] = attribute.value === '' ? true : attribute.value;
        if (item.changed?.includes('label')) attributes['aria-label'] = text(item.label);
        return attributes;
      },
      content: (ctx, item) => {
        const element = part(ctx, item);
        if (!element) return '';
        if (item.changed?.includes('label')) { const label = [...element.querySelectorAll('span')].filter((span) => !span.children.length).pop(); if (label) label.textContent = text(item.label); }
        if (item.changed?.includes('icon') && item.icon) { const icon = element.querySelector('i'); if (icon) icon.className = icon.className.replace(/\bfa-(?!spin\b|fw\b|chevron-up\b)[a-z0-9-]+/, item.icon); }
        return element.innerHTML;
      },
      // The slot names every button; a part the template drew without a name keeps none (the same markup as before).
      mounted: (element, ctx, item) => {
        const own = part(ctx, item);
        const button = element.matches('button') ? element : element.querySelector('button');
        if (own && button && !own.hasAttribute('aria-label') && !item.changed?.includes('label')) button.removeAttribute('aria-label');
      }
    };
  }
  /** Mounts `slotId` over `row` (a row the template just drew): each child is one item's markup, named by `part`. */
  function adoptGalleryRow(row, slotId, key, part, context = {}){
    const entry = galleryRows.get(key);
    if (!row?.parentNode || !entry || !window.AppSlots?.has?.(slotId)) return null;
    registerGallerySlots();
    const parts = new Map();
    for (const element of [...row.children]) {
      const id = String(part(element) || '');
      if (id) parts.set(id, element.cloneNode(true));
    }
    entry.parts.set(slotId, parts);
    const host = document.createElement('app-slot');
    row.replaceWith(host);
    return window.AppSlots.mount(host, slotId, { context: { ...context, gallery: { ...(context.gallery || {}), key } } });
  }
  /** A host's actions as slot items: data only (id, label, icon, tooltip); the click stays the host's onClick. */
  const hostItems = (actions, handlerId, first, extra = () => ({})) => (Array.isArray(actions) ? actions : [])
    .filter((action) => SLOT_ITEM_ID.test(cleanText(action?.id)))
    .map((action, index) => ({
      id: cleanText(action.id), kind: 'button', group: 'actions', priority: first + index,
      label: cleanText(action.label || action.id), ...(cleanText(action.icon) ? { icon: cleanText(action.icon) } : {}),
      ...(cleanText(action.tooltip) ? { tooltip: cleanText(action.tooltip) } : {}),
      action: { type: 'handler', id: handlerId }, ...extra(action)
    }));
  /** The dock's parts by item id: a separator is named by what follows it. The host group's own element is the slot's
   *  group wrapper (legacy.group_wrappers), so its children are parts: the host's actions and More. */
  const dockPart = (element) => {
    if (element.matches('.pf-seldock-count')) return 'selection';
    if (element.matches('.pf-seldock-more')) return 'more';
    if (element.matches('[data-selection-extra]')) return cleanText(element.dataset.selectionExtra);
    if (element.matches('.pf-download-wrap')) return 'download';
    if (element.matches('[data-selection-restore]')) return 'restore';
    if (element.matches('[data-selection-delete]')) return 'delete';
    if (element.matches('[data-selection-hard-delete]')) return 'delete_forever';
    if (element.matches('.pf-seldock-sep')) {
      const next = element.nextElementSibling;
      return next?.matches('.pf-seldock-group') ? 'actions_separator' : next?.matches('[data-selection-delete],[data-selection-hard-delete]') ? 'delete_separator' : 'primary_separator';
    }
    return '';
  };
  function registerGallerySlots(){
    const slots = window.AppSlots;
    if (!slots || registerGallerySlots.done) return;
    registerGallerySlots.done = true;
    const api = (ctx) => galleryEntry(ctx)?.api || {};
    // Parts of a row that are not plain buttons (the search, the density switch, Tags with its menu, the dock's
    // count, separators and menus): drawn as the template drew them and bound by the gallery, as before.
    slots.control('photos.gallery_part', { render: (ctx, item) => galleryPart(ctx, ctx.slot?.id, item.id), update(){} });
    const toolbar = galleryLegacy(GALLERY_TOOLBAR);
    slots.handler('photos.gallery_upload', { ...toolbar, run: (ctx) => api(ctx).upload?.() });
    slots.handler('photos.gallery_toolbar_action', { ...toolbar, run: (ctx, item) => api(ctx).toolbarAction?.(item.id) });
    // The selection dock: Restore, Delete and Delete forever are buttons; the count, the separators, Download with its
    // menu and More with its menu are the gallery's parts. The host's selectionActions are items of the `host` group,
    // drawn in its own element as before; `menu: 'more'` is `overflow_priority: 0` (first into overflow), and those are
    // listed in the dock's own More menu.
    const dock = galleryLegacy(GALLERY_DOCK);
    slots.handler('photos.gallery_restore', { ...dock, run: (ctx) => api(ctx).mutate?.('restore') });
    slots.handler('photos.gallery_delete', { ...dock, run: (ctx) => api(ctx).mutate?.('trash') });
    slots.handler('photos.gallery_delete_forever', { ...dock, run: (ctx) => api(ctx).mutate?.('hard_delete') });
    slots.handler('photos.gallery_selection_action', { ...dock, run: (ctx, item, event) => api(ctx).selectionAction?.(event?.target?.closest?.('button'), item.id) });
    slots.source('photos.gallery.selection_actions', (ctx) => hostItems(ctx.gallery?.selection_actions, 'photos.gallery_selection_action', 100,
      (action) => ({ group: 'host', ...(action.menu === 'more' ? { overflow_priority: 0 } : {}) })));
    // The host's toolbarActions (Docs' Shown, New, Folder), between Tags and Upload as before. Each item's tooltip is
    // what the template shows (the action's tooltip, else its label).
    slots.source('photos.gallery.toolbar_actions', (ctx) => hostItems(ctx.gallery?.toolbar_actions, 'photos.gallery_toolbar_action', 400,
      (action) => ({ tooltip: cleanText(action.tooltip || action.label || action.id) })));
  }
  function mountProjectGallery(panel, options = {}){
    if (!panel) return;
    injectStyles();
    watchOfflineWaits(panel);
    const project = options.project && typeof options.project === 'object' ? options.project : {};
    const photos = Array.isArray(options.photos) ? options.photos : (Array.isArray(project.photos) ? project.photos : []);
    const scopedProject = { ...project, photos };
    const sourceProjects = Array.isArray(options.projects) && options.projects.length ? options.projects : [scopedProject];
    const local = {
      root: panel,
      items: buildItems(sourceProjects, { includeReceipts:options.includeReceipts === true }),
      query: '',
      visibleTypes:new Set(['photo','video','audio','document']),
      density: cleanText(options.initialDensity || 'comfortable'),
      selected: new Set(),
      selectionMode: false,
      selectionAnchorId: '',
      dragSelecting: false,
      dragStartId: '',
      dragStartX: 0,
      dragStartY: 0,
      dragMode: 'add',
      dragMoved: false,
      dragLeftStartTile: false,
      dragPreview: new Set(),
      suppressClickId: '',
      downloadMenuOpen: false,
      moreMenuOpen: false,
      pointerUpBound: false,
      routeRestoreKey: '',
      tagMenuOpen: false,
      visibleTags: new Set(cleanText(options.routeScope) === 'project'
        ? cleanText(window.Portal?.navigation?.read?.().mediaTags).split(',').map((tag) => normalizeMediaTags([tag])[0]).filter(Boolean)
        : [])
    };
    // options.pinnedAt(item): when the item was pinned to the top of the gallery, '' when it is not (the project's
    // Photos tab). Pinned items leave their day and come first, in one "Pinned" group, the latest pinned first; the
    // viewer, select all and drag ranges follow the same order.
    const pinnedAt = (item) => (!options.trashMode && typeof options.pinnedAt === 'function' ? cleanText(options.pinnedAt(item)) : '');
    const pinnedFirst = (items) => {
      if (options.trashMode || typeof options.pinnedAt !== 'function') return items;
      const stamps = new Map(items.map((item) => [item.id, pinnedAt(item)]));
      const pinned = items.filter((item) => stamps.get(item.id)).sort((a, b) => stamps.get(b.id).localeCompare(stamps.get(a.id)));
      return pinned.length ? [...pinned, ...items.filter((item) => !stamps.get(item.id))] : items;
    };
    const filtered = () => {
      const query = cleanText(local.query).toLowerCase();
      const modeItems = local.items
        .filter(item => !options.typeFilters || local.visibleTypes.has(galleryMediaType(item.photo)))
        .filter((item) => options.trashMode ? isPhotoTrashed(item.photo) : !isPhotoTrashed(item.photo))
        .filter((item) => !local.visibleTags.size || itemTags(item).some((tag) => local.visibleTags.has(normalizeMediaTags([tag])[0])));
      if (!query) return pinnedFirst(modeItems);
      return pinnedFirst(modeItems.filter((item) => item.search.includes(query) || itemTags(item).some((tag) => tag.toLowerCase().includes(query.replace(/^#/, ''))) || photoContentMatches(local, query, item)));
    };
    // options.groupByDay: true (default) splits the gallery into day sections;
    // false, or a function of the density returning false, shows one section.
    const groupByDay = () => (typeof options.groupByDay === 'function' ? options.groupByDay(local.density) : options.groupByDay) !== false;
    const localGroups = () => buildGroups(filtered().filter((item) => !pinnedAt(item)), { byDay: groupByDay() });
    const PINNED_DAY = 'pinned';
    const pinnedGroup = () => {
      const items = filtered().filter((item) => pinnedAt(item));
      if (!items.length) return null;
      const first = items[0];
      return { key: PINNED_DAY, dateKey: PINNED_DAY, projectId: first.projectId, project: first.project, projectTitle: first.projectTitle, projectAddress: first.projectAddress, projectSubtitle: first.projectSubtitle, items, latestAt: pinnedAt(first) };
    };
    const writeLocalTagRoute = () => {
      if (cleanText(options.routeScope) !== 'project' || window.Portal?.navigation?.applying) return;
      window.Portal?.navigation?.replace?.({
        mediaTags:[...local.visibleTags].sort().join(',') || null
      }, { source:'project-media-tags', ownedKeys:['mediaTags'] });
    };
    const localTagMenuHtml = () => {
      if (!local.tagMenuOpen) return '';
      const items = mediaTagOptions(local.items, local.visibleTags);
      return `<div class="pf-shown-menu" data-local-tag-menu>
        <div class="pf-shown-head"><div><strong>${(globalThis.PlatformLanguage?.htmlText("photos","m_7a18799062167c","Filter by tags") ?? "Filter by tags")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("photos","m_947598ffa6c0ff","Show media matching any selected tag.") ?? "Show media matching any selected tag.")}</span></div><button type="button" data-local-tags-close aria-label="${(globalThis.PlatformLanguage?.htmlText("photos","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-xmark"></i></button></div>
        ${options.typeFilters ? shownGroupHtml('local-types','File types','fa-filter',[{id:'photo',label:'Photos',icon:'fa-image'},{id:'video',label:'Videos',icon:'fa-video'},{id:'audio',label:'Audio',icon:'fa-headphones'},{id:'document',label:'Documents & files',icon:'fa-file-lines'}],local.visibleTypes) : ''}
        ${String(shownGroupHtml('local-tags', 'Media tags', 'fa-tags', items, local.visibleTags))}
      </div>`;
    };
    const setLocalTile = (id, active) => {
      const tile = panel.querySelector?.(`[data-photo-feed-id="${CSS.escape(id)}"]`);
      tile?.classList.toggle('selected', !!active);
      tile?.setAttribute('aria-pressed', active ? 'true' : 'false');
    };
    const clearLocalSelection = () => {
      local.selected.clear();
      local.selectionMode = false;
      local.selectionAnchorId = '';
      local.dragSelecting = false;
      local.dragPreview.clear();
      local.dragLeftStartTile = false;
      local.downloadMenuOpen = false;
      local.moreMenuOpen = false;
    };
    const dragRange = (endId) => {
      const ids = filtered().map((item) => item.id);
      const a = ids.indexOf(local.dragStartId);
      const b = ids.indexOf(endId);
      if (a < 0 || b < 0) return [];
      const [start, end] = a < b ? [a, b] : [b, a];
      return ids.slice(start, end + 1);
    };
    const previewRange = (endId) => {
      const next = new Set(dragRange(endId));
      local.dragPreview.forEach((id) => {
        if (!next.has(id)) setLocalTile(id, local.selected.has(id));
      });
      next.forEach((id) => setLocalTile(id, local.dragMode !== 'remove'));
      local.dragPreview = next;
    };
    const commitRange = () => {
      if (!local.dragPreview.size) return false;
      if (local.dragMode === 'remove') local.dragPreview.forEach((id) => local.selected.delete(id));
      else local.dragPreview.forEach((id) => local.selected.add(id));
      local.selectionAnchorId = [...local.dragPreview].at(-1) || local.selectionAnchorId;
      local.dragPreview.clear();
      local.selectionMode = local.selected.size > 0;
      return true;
    };
    const localTileAtPoint = (event) => document.elementFromPoint(event.clientX, event.clientY)?.closest?.('[data-photo-feed-id]') || null;
    const localSelectionControlAtPoint = (event) => !!document.elementFromPoint(event.clientX, event.clientY)?.closest?.('[data-photo-select]');
    const toggle = (itemId, event = {}) => {
      const ids = filtered().map((item) => item.id);
      if (!ids.includes(itemId)) return;
      local.selectionMode = true;
      if (event.shiftKey && local.selectionAnchorId && ids.includes(local.selectionAnchorId)) {
        const a = ids.indexOf(local.selectionAnchorId);
        const b = ids.indexOf(itemId);
        const [start, end] = a < b ? [a, b] : [b, a];
        // Adds to the selection, like toggleSelection (GP-240).
        ids.slice(start, end + 1).forEach((id) => local.selected.add(id));
      } else {
        if (local.selected.has(itemId)) local.selected.delete(itemId);
        else local.selected.add(itemId);
        local.selectionAnchorId = itemId;
      }
      if (!local.selected.size) clearLocalSelection();
    };
    // The selection toolbar floats over the bottom of the gallery (syncDock), so selecting never moves the grid.
    const T = (key, fallback, vars) => globalThis.PlatformLanguage?.text("photos", key, fallback, vars) ?? fallback;
    const dockTip = (text) => `data-fm-tooltip="${escapeHtml(text)}" aria-label="${escapeHtml(text)}"`;
    const dockHtml = (compact = false) => {
      const count = local.selected.size;
      const total = filtered().length;
      // The host's own actions (the project tab's portal sharing) sit together as one group of icon buttons.
      // deleteEnabled:false (a contact's media, which has no trash) leaves Delete out.
      const hostActions = options.trashMode || !Array.isArray(options.selectionActions) ? [] : options.selectionActions.filter((action) => cleanText(action?.id));
      // menu:'more' puts an action in the dock's More (⋯) menu with its label, instead of a bare icon (GP-281).
      let moreActions = hostActions.filter((action) => action.menu === 'more');
      const dockActions = hostActions.filter((action) => action.menu !== 'more');
      // In the slot, More lists what the slot resolves there (an organization may hide or rename those entries).
      const resolvedMore = dockSlotsOn() ? new Map(window.AppSlots.items(GALLERY_DOCK, { gallery: dockContext() }).filter((item) => item.overflow_priority === 0).map((item) => [item.id, item])) : null;
      if (resolvedMore) moreActions = moreActions.filter((action) => resolvedMore.has(cleanText(action.id))).map((action) => {
        const item = resolvedMore.get(cleanText(action.id));
        return item.changed?.includes('label') ? { ...action, label: window.AppSlots.text(item.label) } : action;
      });
      const actionText = (action) => ({
        id: escapeHtml(cleanText(action.id)),
        // A label or icon may be a function of the selected items (Pin to top / Unpin).
        label: cleanText((typeof action.label === 'function' ? action.label(selectedLocalItems()) : action.label) || action.id),
        icon: cleanText(typeof action.icon === 'function' ? action.icon(selectedLocalItems()) : action.icon),
        danger: cleanText(action.className).split(/\s+/).includes('danger') ? ' danger' : ''
      });
      const moreMenu = moreActions.length ? `<div class="pf-download-wrap pf-seldock-more"><button type="button" class="pf-seldock-icon" data-selection-more aria-haspopup="menu" aria-expanded="${local.moreMenuOpen ? 'true' : 'false'}" ${dockTip(T('pf_dock_more', 'More'))}><i class="fas fa-ellipsis"></i></button><div class="pf-download-menu${local.moreMenuOpen ? ' visible' : ''}" data-selection-more-menu role="menu">${moreActions.map((action) => {
        const { id, label, icon, danger } = actionText(action);
        return `<button type="button" role="menuitem" class="${danger.trim()}" data-selection-extra="${id}">${icon ? `<i class="fas ${escapeHtml(icon)}"></i>` : ''}<span>${escapeHtml(label)}</span></button>`;
      }).join('')}</div></div>` : '';
      const hostGroup = hostActions.length ? `<span class="pf-seldock-sep"></span><div class="pf-seldock-group" role="group">${dockActions.map((action) => {
        const { id, label, icon, danger } = actionText(action);
        // showLabel: the action says what it does beside its icon (a narrow tab keeps the icon and a tooltip).
        if (action.showLabel === true) return `<button type="button" class="pf-seldock-primary${danger}" data-selection-extra="${id}" ${compact ? dockTip(label) : `aria-label="${escapeHtml(label)}"`}>${icon ? `<i class="fas ${escapeHtml(icon)}"></i>` : ''}<span>${escapeHtml(label)}</span></button>`;
        return icon
          ? `<button type="button" class="pf-seldock-icon${danger}" data-selection-extra="${id}" ${dockTip(label)}><i class="fas ${escapeHtml(icon)}"></i></button>`
          : `<button type="button" class="pf-seldock-link" data-selection-extra="${id}">${escapeHtml(label)}</button>`;
      }).join('')}${moreMenu}</div>` : '';
      // downloadEnabled:false (a project's documents, most of which are not files) leaves Download out.
      const primary = options.downloadEnabled === false && !options.trashMode ? '' : options.trashMode
        ? `<button type="button" class="pf-seldock-primary" data-selection-restore><i class="fas fa-rotate-left"></i><span>${escapeHtml(T('pf_dock_restore', 'Restore'))}</span></button>`
        : `<div class="pf-download-wrap"><button type="button" class="pf-seldock-primary${local.downloading ? ' busy' : ''}" data-selection-download aria-haspopup="menu" aria-expanded="${local.downloadMenuOpen ? 'true' : 'false'}"${local.downloading ? ' aria-busy="true"' : ''}><i class="fas ${local.downloading ? 'fa-circle-notch fa-spin' : 'fa-download'}"></i><span>${escapeHtml(T('pf_dock_download', 'Download'))}</span><i class="fas fa-chevron-up pf-seldock-caret"></i></button><div class="pf-download-menu${local.downloadMenuOpen ? ' visible' : ''}" data-selection-download-menu role="menu"><button type="button" role="menuitem" data-download-selected-plain>${escapeHtml(T('m_c94e82190b64cc', 'Without markup'))}</button><button type="button" role="menuitem" data-download-selected-markup>${escapeHtml(T('m_42e3382f311f77', 'With markup'))}</button></div></div>`;
      const destroy = options.trashMode
        ? `<button type="button" class="pf-seldock-icon danger" data-selection-hard-delete ${dockTip(T('pf_dock_delete_forever', 'Delete forever'))}><i class="fas fa-trash"></i></button>`
        : `<button type="button" class="pf-seldock-icon danger" data-selection-delete ${dockTip(T('pf_dock_delete', 'Delete'))}><i class="fas fa-trash"></i></button>`;
      return `<div class="pf-seldock-count"><button type="button" class="pf-seldock-icon" data-selection-clear ${dockTip(T('pf_dock_clear', 'Clear selection'))}><i class="fas fa-xmark"></i></button><strong data-selection-count>${escapeHtml(T('m_4b740d0b3ec319', `${count} selected`, { v0: count }))}</strong>${count < total ? `<button type="button" class="pf-seldock-link" data-selection-all${compact ? ` ${dockTip(T('pf_dock_select_all', `Select all ${total}`, { v0: total }))}` : ''}><i class="fas fa-check-double"></i><span>${escapeHtml(T('pf_dock_select_all', `Select all ${total}`, { v0: total }))}</span></button>` : ''}</div>${hostGroup}${primary ? `<span class="pf-seldock-sep"></span>${primary}` : ''}${options.deleteEnabled === false && !options.trashMode ? '' : `<span class="pf-seldock-sep"></span>${destroy}`}`;
    };
    const dock = { el: null, timer: 0 };
    const dockSlotsOn = () => !!window.AppSlots?.has?.(GALLERY_DOCK);
    // The dock's slot context: the gallery's key and its host's selectionActions as data (labels for the selection).
    const dockContext = () => {
      const items = selectedLocalItems();
      return {
        key: panel.__pfGalleryKey || '',
        selection_actions: (options.trashMode || !Array.isArray(options.selectionActions) ? [] : options.selectionActions).filter((action) => cleanText(action?.id)).map((action) => ({
          id: cleanText(action.id), label: cleanText((typeof action.label === 'function' ? action.label(items) : action.label) || action.id),
          icon: cleanText(typeof action.icon === 'function' ? action.icon(items) : action.icon), menu: action.menu === 'more' ? 'more' : ''
        }))
      };
    };
    const reducedMotion = () => { try { return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true; } catch (error) { return false; } };
    const bindDock = (el) => {
      el.querySelector('[data-selection-clear]')?.addEventListener('click', () => { clearLocalSelection(); renderLocal(); });
      el.querySelector('[data-selection-all]')?.addEventListener('click', () => {
        filtered().forEach((item) => local.selected.add(item.id));
        local.selectionMode = local.selected.size > 0;
        renderLocal();
      });
      const selectionDownload = el.querySelector('[data-selection-download]');
      selectionDownload?.addEventListener('pointerenter', () => { selectionHasMarkup(selectedLocalItems()); });
      selectionDownload?.addEventListener('click', () => {
        if (local.downloadMenuOpen) { local.downloadMenuOpen = false; syncDock(); return; }
        selectionDownloadClick(selectionDownload, selectedLocalItems(), () => { local.downloadMenuOpen = true; local.moreMenuOpen = false; syncDock(); }, downloadLocal);
      });
      // More (⋯) opens and closes like Download's menu; one of the two is open at a time.
      el.querySelector('[data-selection-more]')?.addEventListener('click', () => {
        local.moreMenuOpen = !local.moreMenuOpen;
        if (local.moreMenuOpen) local.downloadMenuOpen = false;
        syncDock();
      });
      el.querySelector('[data-download-selected-plain]')?.addEventListener('click', () => downloadLocal(false));
      el.querySelector('[data-download-selected-markup]')?.addEventListener('click', () => downloadLocal(true));
      // In the slot, Restore, Delete, Delete forever and the host's row actions are the slot's (registerGallerySlots).
      el.querySelector('[data-selection-delete]:not([data-slot-item])')?.addEventListener('click', () => mutateLocal('trash'));
      el.querySelector('[data-selection-restore]:not([data-slot-item])')?.addEventListener('click', () => mutateLocal('restore'));
      el.querySelector('[data-selection-hard-delete]:not([data-slot-item])')?.addEventListener('click', () => mutateLocal('hard_delete'));
      el.querySelectorAll('[data-selection-extra]:not([data-slot-item])').forEach((target) => target.addEventListener('click', () => runSelectionExtra(el, target)));
    };
    // A host action from the dock (its row or its More menu): GP-262's busy state, then the host's onClick.
    const runSelectionExtra = async (el, target) => {
      if (!el || !target) return;
      let btn = target;
      const id = btn.dataset.selectionExtra || '';
      const items = selectedLocalItems();
      const action = (Array.isArray(options.selectionActions) ? options.selectionActions : []).find((entry) => cleanText(entry?.id) === id);
      if (!items.length || typeof action?.onClick !== 'function' || btn.classList.contains('busy')) return;
      // An item chosen in the More menu closes it, and the More button carries the busy spinner.
      const more = btn.closest('[data-selection-more-menu]') ? el.querySelector('[data-selection-more]') : null;
      if (more) {
        local.moreMenuOpen = false;
        btn.closest('[data-selection-more-menu]').classList.remove('visible');
        more.setAttribute('aria-expanded', 'false');
        if (more.classList.contains('busy')) return;
        btn = more;
      }
      // GP-262: the button answers at once; the host's action (a pin, portal sharing) may wait on the server.
      const icon = btn.querySelector('i');
      const iconClass = icon?.className || '';
      btn.classList.add('busy');
      btn.setAttribute('aria-busy', 'true');
      if (icon) icon.className = 'fas fa-circle-notch fa-spin';
      try { await action.onClick(items, { clearSelection: clearLocalSelection, render: renderLocal }); }
      finally {
        btn.classList.remove('busy');
        btn.removeAttribute('aria-busy');
        if (icon?.isConnected) icon.className = iconClass;
      }
    };
    // One toolbar element lives across renders: it slides in when the first item is ticked, updates in place, and
    // slides out when the selection is cleared (no motion under prefers-reduced-motion).
    function syncDock(){
      panel.classList.add('pf-gallery-host');
      const active = options.selectionEnabled !== false && local.selectionMode && local.selected.size > 0;
      panel.classList.toggle('pf-has-seldock', active);
      let el = dock.el;
      window.clearTimeout(dock.timer);
      if (!active) {
        if (!el) return;
        if (!el.isConnected) panel.appendChild(el);
        if (el.classList.contains('open')) { void el.offsetWidth; el.classList.remove('open'); }
        el.inert = true;
        el.setAttribute('aria-hidden', 'true');
        dock.timer = window.setTimeout(() => { el.remove(); if (dock.el === el) dock.el = null; }, reducedMotion() ? 0 : 220);
        return;
      }
      // The dock is the slot's own element when the slots are here (an older dock drawn before they came is replaced).
      const slotted = dockSlotsOn();
      if (el && slotted !== (el.tagName === 'APP-SLOT')) { el.remove(); el = dock.el = null; }
      if (!el) {
        el = dock.el = document.createElement(slotted ? 'app-slot' : 'div');
        el.className = 'pf-seldock';
        el.setAttribute('role', 'toolbar');
        el.setAttribute('aria-label', T('pf_dock_label', 'Selected media'));
        el.dataset.selectionDock = '';
      }
      el.inert = false;
      el.removeAttribute('aria-hidden');
      // A narrow tab (a phone, a small project window) gets icons with tooltips instead of labels.
      const compact = panel.clientWidth > 0 && panel.clientWidth < 560;
      el.classList.toggle('compact', compact);
      if (slotted) {
        // The template draws the dock's parts and the slot draws them, keeping the dock's role and name.
        const scratch = document.createElement('div');
        scratch.innerHTML = dockHtml(compact);
        const key = galleryKeyFor(panel, galleryApi);
        registerGallerySlots();
        const parts = [...scratch.children].flatMap((element) => (element.matches('.pf-seldock-group') ? [...element.children] : [element]));
        galleryRows.get(key).parts.set(GALLERY_DOCK, new Map(parts.map((element) => [dockPart(element), element]).filter(([id]) => id)));
        el.replaceChildren();
        window.AppSlots.mount(el, GALLERY_DOCK, { context: { gallery: dockContext() } });
        el.setAttribute('role', 'toolbar');
        el.setAttribute('aria-label', T('pf_dock_label', 'Selected media'));
      } else el.innerHTML = dockHtml(compact);
      bindDock(el);
      if (!el.isConnected) panel.appendChild(el);
      if (!el.classList.contains('open')) { void el.offsetWidth; el.classList.add('open'); }
    }
    // A gallery of one project (a project's Photos tab) does not repeat the project's address on every group, and a
    // day is one thin bar ("Today · 3 media items"). A phone keeps its own compact layout.
    const phoneLayout = () => options.mobileGrid === 'dense' && window.matchMedia?.('(max-width:760px)')?.matches === true;
    const singleProject = () => new Set(local.items.map((item) => item.projectId || item.projectTitle)).size <= 1;
    const compactGroups = () => !phoneLayout() && singleProject();
    // options.pinnedTiles(): { html, columns } tiles pinned into the top-left corner of the first group (the project's
    // cover), and above the gallery when there is no group to hold them.
    const pinnedTiles = () => {
      const pinned = typeof options.pinnedTiles === 'function' ? options.pinnedTiles() : null;
      return pinned && cleanText(pinned.html) ? pinned : null;
    };
    const bodyHtml = () => {
      const groups = localGroups();
      const pinnedItems = pinnedGroup();
      const compact = compactGroups();
      const pinned = pinnedTiles();
      const notched = !!(pinned && compact && (groups.length || pinnedItems));
      const groupOptions = { enableProjectLinks: options.enableProjectLinks !== false, selected: local.selected, selectionEnabled:options.selectionEnabled, itemNoun:options.itemNoun, renderThumbnail:options.renderThumbnail, renderTileMeta:options.renderTileMeta, renderGroupUploaders:options.renderGroupUploaders, tileClass:options.tileClass, renderTileBadge:options.renderTileBadge, compact, singleProject: singleProject() };
      let first = true;
      const groupHtml = (group, dayLabel = '') => {
        const html = renderGroup(group, { ...groupOptions, dayLabel, notch: first && notched ? pinned : null });
        first = false;
        return html;
      };
      return `
        <div class="pf-scroll" data-feed-scroll>
          ${typeof options.introHtml === 'function' ? (options.introHtml() || '') : ''}
          ${pinned && !notched ? `<div class="pf-pinned-intro">${pinned.html}</div>` : ''}
          ${!groups.length && !pinnedItems ? `<div class="pf-empty"><i class="fas ${escapeHtml(options.emptyIcon || 'fa-images')}"></i><strong>${escapeHtml(options.emptyTitle || 'No media found')}</strong><div>${escapeHtml(options.emptyMessage || 'Upload project media or adjust the search.')}</div></div>` : ''}
          ${[...(pinnedItems ? [[PINNED_DAY, [pinnedItems]]] : []), ...(groupByDay() ? groupedByDay(groups) : [['', groups]])].map(([key, list]) => {
            const isPinned = !!pinnedItems && list[0] === pinnedItems;
            const title = isPinned ? T('pf_pinned_group', 'Pinned') : (key ? dateLabel(key) : '');
            const pinnedClass = isPinned ? ' pf-day-pinned' : '';
            const pinnedAttr = isPinned ? ' data-pf-pinned-day' : '';
            return compact
              ? `<div class="pf-day pf-day-compact${pinnedClass}"${pinnedAttr}>${list.map((group) => groupHtml(group, title)).join('')}</div>`
              : `<div class="pf-day${pinnedClass}"${pinnedAttr}>${title ? `<div class="pf-day-heading"><h2 class="pf-day-title">${isPinned ? '<i class="fas fa-thumbtack" aria-hidden="true"></i> ' : ''}${escapeHtml(title)}</h2>${!isPinned && typeof options.renderDaySummary==='function'?`<div class="pf-day-summary">${options.renderDaySummary({key,groups:list})}</div>`:''}</div>` : ''}${list.map((group) => groupHtml(group)).join('')}</div>`;
          }).join('')}
        </div>`;
    };
    // The notched group's frame: one outline that runs around the pinned tiles, drawn again whenever the group or
    // the pinned tiles change size (and when the host repaints the pinned tiles in place).
    const notchWatch = { resize: null, mutation: null, phone: null };
    const syncNotch = () => {
      notchWatch.resize?.disconnect();
      notchWatch.mutation?.disconnect();
      const group = panel.querySelector('[data-pf-notched]');
      if (!group) return;
      const draw = () => drawNotchFrame(group);
      draw();
      if (typeof ResizeObserver === 'function') {
        notchWatch.resize = new ResizeObserver(draw);
        notchWatch.resize.observe(group);
      }
      const notch = group.querySelector('[data-pf-notch]');
      if (notch && typeof MutationObserver === 'function') {
        notchWatch.mutation = new MutationObserver(draw);
        notchWatch.mutation.observe(notch, { childList:true, subtree:true });
      }
    };
    // Crossing the phone width switches layouts.
    if (options.mobileGrid === 'dense' && window.matchMedia) {
      const query = window.matchMedia('(max-width:760px)');
      notchWatch.phone = () => { if (panel.isConnected) renderBody(); else query.removeEventListener?.('change', notchWatch.phone); };
      query.addEventListener?.('change', notchWatch.phone);
    }
    const renderBody = () => {
      const body = panel.querySelector('[data-photo-feed-dynamic]');
      if (!body) return renderLocal();
      const scrollTop = panel.querySelector('[data-feed-scroll]')?.scrollTop || 0;
      body.innerHTML = local.renderedBody = bodyHtml();
      restoreScroll(scrollTop);
      bindBody();
      bindThumbLoading(panel);
      syncDock();
      syncNotch();
    };
    // A re-render keeps the gallery where it was: ticking a photo must not scroll it back to the top.
    const restoreScroll = (scrollTop) => {
      const scroller = panel.querySelector('[data-feed-scroll]');
      if (scroller && scrollTop) scroller.scrollTop = scrollTop;
    };
    const downloadLocal = async (withMarkup) => {
      const items = filtered().filter((item) => local.selected.has(item.id));
      if (!items.length) return;
      local.downloadMenuOpen = false;
      local.downloading = true;
      renderBody();
      try {
        if (!window.FirstMateMarkup?.downloadPhotoZip) throw new Error('Photo download tools are not available.');
        await window.FirstMateMarkup.downloadPhotoZip(items.map((item) => ({ ...item.photo, __project: item.project })), { withMarkup });
        showToast?.((globalThis.PlatformLanguage?.text("photos","m_de25a6a2b4b2ce","Media downloaded") ?? "Media downloaded"), ((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_75fdc317b24fbd",`${v0} item${v1} prepared.`,{v0,v1}) ?? `${v0} item${v1} prepared.`)(items.length,items.length === 1 ? '' : 's'), true);
      } catch (error) {
        showToast?.((globalThis.PlatformLanguage?.text("photos","m_01bd3117125ba8","Download failed") ?? "Download failed"), error?.message || 'Could not download selected media.', false);
      } finally {
        local.downloading = false;
        if (panel.isConnected) syncDock();
      }
    };
    const selectedLocalItems = () => filtered().filter((item) => local.selected.has(item.id));
    const refreshLocalAfterMutation = (items, action, waiting = new Set()) => {
      const ids = new Set(items.map((item) => item.id));
      // A waiting photo that was deleted is gone, not in the trash.
      if (waiting.size) local.items = local.items.filter((item) => !waiting.has(item.id));
      if (action === 'hard_delete') local.items = local.items.filter((item) => !ids.has(item.id));
      else {
        local.items = local.items.map((item) => ids.has(item.id)
          ? { ...item, photo: withTrashState(item.photo, action === 'trash'), search: searchableText({ ...item, photo: withTrashState(item.photo, action === 'trash') }) }
          : item);
      }
      clearLocalSelection();
    };
    // GP-262: what the person did shows at once. The tiles shrink away and the rest slide into place while the
    // change is saved; if the save fails they come back and a toast says so.
    const animateTilesOut = (ids) => new Promise((resolve) => {
      const tiles = ids.map((id) => panel.querySelector(`[data-photo-feed-id="${CSS.escape(id)}"]`)).filter(Boolean);
      if (!tiles.length || reducedMotion()) { resolve(); return; }
      tiles.forEach((tile) => tile.classList.add('pf-leaving'));
      window.setTimeout(resolve, 190);
    });
    const flipRender = (render) => {
      if (reducedMotion() || typeof Element.prototype.animate !== 'function') { render(); return; }
      const before = new Map([...panel.querySelectorAll('[data-photo-feed-id]')].map((tile) => [tile.dataset.photoFeedId, tile.getBoundingClientRect()]));
      render();
      panel.querySelectorAll('[data-photo-feed-id]').forEach((tile) => {
        const was = before.get(tile.dataset.photoFeedId);
        if (!was) return;
        const now = tile.getBoundingClientRect();
        const dx = was.left - now.left, dy = was.top - now.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        tile.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
      });
    };
    const mutateLocal = async (action) => {
      const items = selectedLocalItems();
      if (!items.length) return;
      if (!(await confirmPhotoMutation(action, items.length))) return;
      const mutationOptions = { onProjectPhotosChanged: options.onProjectPhotosChanged };
      // Which of them never left this device (mutatePhotoItems asks again before saving): never held up for long,
      // since either way they leave this view at once.
      const uploading = action === 'restore' ? new Set() : await Promise.race([
        uploadsWaiting(items.map((item) => offlineMediaId(item.photo))),
        new Promise((resolve) => window.setTimeout(() => resolve(new Set()), 150))
      ]);
      const waiting = new Set(items.filter((item) => uploading.has(offlineMediaId(item.photo))).map((item) => item.id));
      const before = local.items;
      await animateTilesOut(items.map((item) => item.id));
      flipRender(() => { refreshLocalAfterMutation(items, action, waiting); renderLocal(); });
      try {
        const result = await mutatePhotoItems(items, action, mutationOptions);
        photoMutationToast(action, result.count);
      } catch (error) {
        console.warn('Photo change failed', error);
        if (panel.isConnected) flipRender(() => { local.items = before; renderLocal(); });
        showToast?.(T('pf_change_failed', 'Not saved'), error?.message || T('pf_change_failed_body', 'The change could not be saved. Your media is back where it was.'), false);
      }
    };
    const openLocalViewerAt = (index, routeOptions = {}) => {
      const items = filtered();
      const safeIndex = Math.max(0, Math.min(Number(index || 0), Math.max(0, items.length - 1)));
      const item = items[safeIndex];
      if (!item) return null;
      // GP-262: the tapped tile and the picture it already shows, so the viewer can open from it at once.
      const origin = routeOptions.origin || null;
      const shown = origin?.querySelector?.('img');
      const thumb = shown && shown.complete && shown.naturalWidth > 0 ? (shown.currentSrc || shown.src) : '';
      if (typeof options.onOpenItem === 'function') {
        const viewer = options.onOpenItem({ items, index:safeIndex, item, project:item.project || scopedProject, fromRoute:routeOptions.fromRoute === true, origin, thumb });
        if (viewer && typeof options.onViewerOpen === 'function') options.onViewerOpen(viewer);
        return viewer;
      }
      const routeScope = cleanText(options.routeScope);
      if (routeScope && !routeOptions.fromRoute) updatePhotoRoute({ photo: item.photo, project: item.project || scopedProject }, routeScope);
      const viewer = window.FirstMateMarkup?.openPhotoViewer?.({
        photos: items.map((entry, entryIndex) => ({ ...entry.photo, __project: entry.project, ...(entryIndex === safeIndex && thumb ? { __thumb: thumb } : {}) })),
        index: safeIndex,
        ...(origin ? { origin } : {}),
        project: item.project || scopedProject,
        actions: Array.isArray(options.viewerActions) ? options.viewerActions : [],
        indicators: Array.isArray(options.viewerIndicators) ? options.viewerIndicators : [],
        onOpenProject: openProject,
        boundsTarget: options.boundsTarget || panel.closest?.('.r-win') || panel.closest?.('.pf-user-shell') || panel,
        projectLinkEnabled: options.projectLinkEnabled !== false && options.enableProjectLinks !== false,
        onChange: ({ photo, project }) => {
          if (routeScope) updatePhotoRoute({ photo, project: project || photo?.__project || item.project || scopedProject }, routeScope);
        },
        onTagsChange: async ({ photo, tags, viewer }) => {
          const normalized = normalizeMediaTags(tags);
          const result = typeof options.onTagsChange === 'function'
            ? await options.onTagsChange({ photo, tags:normalized, viewer })
            : await window.PlatformAPI?.media?.updateTags?.(orgId(), cleanText(photo.media_id || photo.mediaId || photo.id), normalized);
          const mediaId = photoIdentity(photo);
          local.items.forEach((entry) => {
            if (photoIdentity(entry.photo) !== mediaId) return;
            entry.photo.tags = normalized;
            entry.photo.metadata = { ...(entry.photo.metadata || {}), tags:normalized };
            entry.search = searchableText(entry);
          });
          renderLocal();
          return result;
        },
        onDeletePhoto: options.deleteEnabled===false ? undefined : async (photo) => {
          const currentItems = filtered();
          const currentItem = currentItems.find((entry) => photoIdentity(entry.photo) === photoIdentity(photo)) || items[safeIndex];
          if (!currentItem) return { count: 0, bytes: 0 };
          const result = await trashItems([currentItem], { onProjectPhotosChanged: options.onProjectPhotosChanged });
          if (result.count) {
            refreshLocalAfterMutation([currentItem], 'trash');
            renderLocal();
          }
          return result;
        },
        onClose: () => {
          local.routeRestoreKey = '';
          if (routeScope) clearPhotoRoute(routeScope);
          if (typeof options.onViewerClose === 'function') options.onViewerClose();
        }
      });
      if (viewer && typeof options.onViewerOpen === 'function') options.onViewerOpen(viewer);
      return viewer;
    };
    const restoreLocalPhotoRoute = () => {
      const initialPhotoId = cleanText(options.initialItemId || options.initialPhotoId);
      if (!initialPhotoId) return;
      const key = `${cleanText(options.routeScope)}:${initialPhotoId}`;
      if (local.routeRestoreKey === key) return;
      const items = filtered();
      const index = items.findIndex((item) => (
        (typeof options.itemIdentity === 'function' && cleanText(options.itemIdentity(item)) === initialPhotoId)
        || mediaRouteId(item.photo) === initialPhotoId
        || item.id.endsWith(`::${initialPhotoId}`)
      ));
      if (index < 0) return;
      local.routeRestoreKey = key;
      window.setTimeout(() => openLocalViewerAt(index, { fromRoute: true }), 0);
    };
    // The tick on the tile just selected or cleared springs (the others are redrawn as they were).
    const popTile = (id) => {
      if (reducedMotion()) return;
      panel.querySelector(`[data-photo-feed-id="${CSS.escape(id)}"]`)?.classList.add('pf-pop');
    };
    // Each control is bound once: setItems moves kept tiles into place and binds only the ones it put in (GP-408).
    const bound = new WeakSet();
    const unbound = (selector) => [...panel.querySelectorAll(selector)].filter((node) => !bound.has(node) && bound.add(node));
    const bindBody = () => {
      const empty = panel.querySelector('.pf-empty');
      if (empty && !local.emptyShown && !reducedMotion()) empty.classList.add('pf-appear');
      local.emptyShown = !!empty;
      unbound('[data-photo-select]').forEach((box) => box.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (local.suppressClickId === box.dataset.photoSelect) {
          local.suppressClickId = '';
          return;
        }
        toggle(box.dataset.photoSelect, event);
        renderLocal();
        popTile(box.dataset.photoSelect);
      }));
      unbound('[data-photo-feed-id]').forEach((btn) => {
        btn.addEventListener('pointerdown', (event) => {
          if (options.selectionEnabled === false) return;
          if (!btn.dataset.photoFeedId || event.button > 0) return;
          // Touch scrolls the grid, so it never drag-selects; a long press starts (or extends) the selection instead.
          if (event.pointerType === 'touch') {
            const id = btn.dataset.photoFeedId, x = event.clientX, y = event.clientY;
            const cancel = () => { window.clearTimeout(timer); btn.removeEventListener('pointermove', moved); btn.removeEventListener('pointerup', cancel); btn.removeEventListener('pointercancel', cancel); };
            const moved = (move) => { if (Math.hypot(move.clientX - x, move.clientY - y) > 8) cancel(); };
            const timer = window.setTimeout(() => {
              cancel();
              local.suppressClickId = id;
              window.setTimeout(() => { if (local.suppressClickId === id) local.suppressClickId = ''; }, 700);
              if (!local.selected.has(id)) toggle(id, {});
              navigator.vibrate?.(12);
              renderLocal();
              popTile(id);
            }, 450);
            btn.addEventListener('pointermove', moved);
            btn.addEventListener('pointerup', cancel);
            btn.addEventListener('pointercancel', cancel);
            return;
          }
          local.dragSelecting = true;
          local.dragStartId = btn.dataset.photoFeedId;
          local.dragStartX = event.clientX || 0;
          local.dragStartY = event.clientY || 0;
          local.dragMode = local.selected.has(local.dragStartId) ? 'remove' : 'add';
          local.dragMoved = false;
          local.dragLeftStartTile = false;
          local.dragPreview.clear();
        });
        // A long press on a phone selects; it must not also open the browser's image menu.
        btn.addEventListener('contextmenu', (event) => { if (window.matchMedia?.('(pointer:coarse)')?.matches) event.preventDefault(); });
        btn.draggable = typeof options.onItemDragStart === 'function';
        if (btn.draggable) btn.style.webkitUserDrag = 'element';
        // options.onItemDragStart({ item, event, selectedItems }): the tile is dragged out (onto a Docs folder, GP-272).
        // A drag is not a drag-select: the range it began previewing is put back.
        btn.addEventListener('dragstart', (event) => {
          const item = local.items.find(item => item.id === btn.dataset.photoFeedId);
          if (!item || typeof options.onItemDragStart !== 'function') { event.preventDefault(); return; }
          local.dragPreview.forEach((id) => setLocalTile(id, local.selected.has(id)));
          local.dragPreview.clear();
          local.dragSelecting = false;
          local.dragMoved = false;
          local.dragStartId = '';
          local.selectionMode = local.selected.size > 0;
          local.suppressClickId = '';
          options.onItemDragStart({ item, event, selectedItems:local.items.filter((entry) => local.selected.has(entry.id)) });
        });
        btn.addEventListener('click', (event) => {
          if (local.suppressClickId === btn.dataset.photoFeedId) {
            local.suppressClickId = '';
            event.preventDefault();
            return;
          }
          if (local.selectionMode || options.trashMode) {
            event.preventDefault();
            const id = btn.dataset.photoFeedId;
            toggle(id, event);
            renderLocal();
            popTile(id);
            return;
          }
          const items = filtered();
          const index = Math.max(0, items.findIndex((item) => item.id === btn.dataset.photoFeedId));
          openLocalViewerAt(index, { origin: btn });
        });
      });
      unbound('[data-photo-project-open]').forEach((btn) => btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const key = btn.dataset.photoProjectOpen || '';
        const group = localGroups().find((entry) => entry.key === key || (entry.projectId || entry.projectTitle) === key);
        if (typeof options.onOpenProject === 'function') {
          options.onOpenProject(group?.project || scopedProject, { groupKey:key });
          return;
        }
        openProject(group?.project || scopedProject, { groupKey: key }).catch((error) => {
          console.warn('Could not open project from project photos', error);
          showToast?.((globalThis.PlatformLanguage?.text("photos","m_3d2585ab4e8b80","Project issue") ?? "Project issue"), error?.message || 'Could not open that project.', false);
        });
      }));
      unbound('[data-photo-user-open]').forEach((btn) => btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!userModalsEnabled()) return;
        const key = btn.dataset.photoUserOpen || '';
        const items = filtered().filter((item) => uploaderUsers([item]).some((user) => user.key === key));
        const user = uploaderUsers(items)[0] || { key, name: btn.textContent || (globalThis.PlatformLanguage?.text("photos","m_dfd6687ea85fad","User") ?? "User") };
        openUserModal(user, items);
      }));
      if (options.selectionEnabled !== false && !local.pointerUpBound) {
        local.pointerUpBound = true;
        window.addEventListener('pointermove', (event) => {
          if (!local.dragSelecting) return;
          const distance = Math.hypot(event.clientX - local.dragStartX, event.clientY - local.dragStartY);
          if (!local.dragMoved && distance < 5) return;
          const thumb = localTileAtPoint(event);
          const id = thumb?.dataset?.photoFeedId || '';
          if (!id || id !== local.dragStartId || !panel.contains(thumb)) local.dragLeftStartTile = true;
          if (!local.dragMoved) {
            local.dragMoved = true;
            local.selectionMode = true;
            local.suppressClickId = local.dragStartId;
            panel.querySelector('.pf-wrap')?.classList.add('selection-mode');
            previewRange(local.dragStartId);
          }
          event.preventDefault();
          if (id && panel.contains(thumb)) previewRange(id);
        });
        window.addEventListener('pointerup', (event) => {
          // Touch never drag-selects (a long press selects), so its release must not clear the long press's click guard.
          if (event.pointerType === 'touch' && !local.dragSelecting) return;
          const moved = local.dragMoved;
          const releasedTile = moved ? localTileAtPoint(event) : null;
          const releasedId = releasedTile?.dataset?.photoFeedId || '';
          const jitterClick = moved
            && !local.dragLeftStartTile
            && releasedId === local.dragStartId
            && panel.contains(releasedTile)
            && !localSelectionControlAtPoint(event);
          const startId = local.dragStartId;
          const committed = moved && !jitterClick ? commitRange() : false;
          if (!moved) local.dragPreview.clear();
          if (jitterClick) {
            local.dragPreview.forEach((id) => setLocalTile(id, local.selected.has(id)));
            local.dragPreview.clear();
            local.selectionMode = local.selected.size > 0;
          }
          local.dragSelecting = false;
          local.dragStartId = '';
          local.dragMode = 'add';
          local.dragMoved = false;
          local.dragLeftStartTile = false;
          if (jitterClick) {
            local.suppressClickId = startId;
            renderLocal();
            if (local.selectionMode || options.trashMode) {
              toggle(startId, event);
              renderLocal();
            } else {
              const items = filtered();
              const index = Math.max(0, items.findIndex((item) => item.id === startId));
              openLocalViewerAt(index);
            }
          } else if (committed || moved) renderLocal();
          if (moved) setTimeout(() => { local.suppressClickId = ''; }, 120);
          else local.suppressClickId = '';
        });
      }
    };
    // What the gallery's slot items do (registerGallerySlots calls these by the gallery's key).
    const toolbarPart = (element) => element.matches('.pf-search') ? 'search' : element.matches('.pf-density') ? 'density'
      : element.matches('.pf-shown-wrap') ? 'tags' : element.matches('[data-photo-feed-upload]') ? 'upload'
      : cleanText(element.dataset.galleryToolbarAction);
    const galleryApi = {
      mutate: (action) => mutateLocal(action),
      selectionAction: (button, id) => runSelectionExtra(dock.el, button || dock.el?.querySelector(`[data-selection-extra="${CSS.escape(id)}"]`)),
      upload: () => { if (typeof options.onUpload === 'function') options.onUpload(); },
      toolbarAction: (id) => {
        const action = (Array.isArray(options.toolbarActions) ? options.toolbarActions : []).find((entry) => cleanText(entry?.id) === id);
        if (typeof action?.onClick === 'function') action.onClick({ render:renderLocal, items:filtered() });
      }
    };
    const itemCountLabel = () => {
      const itemNoun = cleanText(options.itemNoun || 'media item');
      return `${local.items.length} ${itemNoun}${local.items.length === 1 ? '' : 's'}`;
    };
    function renderLocal(){
      const countLabel = itemCountLabel();
      const titleLabel = options.title === '' ? countLabel : (options.title || (globalThis.PlatformLanguage?.text("photos","m_eae44a163f8a5a","Project Photos") ?? "Project Photos"));
      const subtitleLabel = options.title === '' ? '' : countLabel;
      const icon = options.icon || 'fa-images';
      const customToolbarActions = Array.isArray(options.toolbarActions) ? options.toolbarActions : [];
      const toolbarActions = customToolbarActions.map((action) => {
        const id = cleanText(action?.id);
        if (!id) return '';
        const label = cleanText(action.label || id);
        const iconName = cleanText(action.icon);
        return `<button type="button" class="pf-toolbar-action${action.active ? ' active' : ''}" data-gallery-toolbar-action="${escapeHtml(id)}" data-fm-tooltip="${escapeHtml(action.tooltip || label)}">${iconName ? `<i class="fas ${escapeHtml(iconName)}"></i>` : ''}${action.showLabel ? ` <span>${escapeHtml(label)}</span>` : ''}</button>`;
      }).join('');
      const scrollTop = panel.querySelector('[data-feed-scroll]')?.scrollTop || 0;
      const bodyMarkup = local.renderedBody = bodyHtml();
      panel.innerHTML = `
        <div class="pf-wrap${String(local.selectionMode ? ' selection-mode' : '')}" data-density="${String(escapeHtml(local.density))}"${options.mobileGrid === 'dense' ? ' data-mobile-grid="dense"' : ''}>
          <div class="pf-toolbar${String(local.tagMenuOpen ? ' pf-menu-open' : '')}" data-app-header>
            <div class="pf-title"><i class="fas ${String(escapeHtml(icon))}"></i><div><strong>${String(escapeHtml(titleLabel))}</strong>${String(subtitleLabel ? `<span>${escapeHtml(subtitleLabel)}</span>` : '')}</div></div>
            <div class="pf-tools">
              <label class="pf-search"><i class="fas fa-search"></i><input type="search" value="${String(escapeHtml(local.query))}" placeholder="${String(escapeHtml(options.searchPlaceholder || 'Search anything: what\'s in a photo, tags, dates'))}"></label>
              <div class="pf-density">${String([
                { id: 'loose', label: (globalThis.PlatformLanguage?.htmlText("photos","m_0c94f4868222d9","Loose") ?? "Loose"), icon: 'border-all' },
                { id: 'comfortable', label: (globalThis.PlatformLanguage?.htmlText("photos","m_1aa394ac627daa","Comfortable") ?? "Comfortable"), icon: 'grip' },
                { id: 'compact', label: (globalThis.PlatformLanguage?.htmlText("photos","m_e5eb6280bafc65","Compact") ?? "Compact"), icon: 'table-cells' },
                ...(Array.isArray(options.extraDensityModes) ? options.extraDensityModes : [])
              ].map((mode) => `<button type="button" class="${local.density === mode.id ? 'active' : ''}" data-density="${mode.id}" data-fm-tooltip="${mode.label}"><i class="fas fa-${mode.icon}"></i></button>`).join(''))}</div>
              <div class="pf-shown-wrap">
                <button type="button" class="pf-toolbar-action${String(local.tagMenuOpen || local.visibleTags.size ? ' active' : '')}" data-local-tags aria-expanded="${String(local.tagMenuOpen ? 'true' : 'false')}"><i class="fas fa-tags"></i><span>${(options.typeFilters ? 'Filter' : (globalThis.PlatformLanguage?.htmlText("photos","m_562d2cd3a48b8f","Tags") ?? "Tags"))}</span></button>
                ${String(localTagMenuHtml())}
              </div>
              ${String(toolbarActions)}
              ${String(options.uploadLabel ? `<button type="button" class="pf-upload" data-photo-feed-upload aria-label="Upload photos"><i class="fas fa-arrow-up-from-bracket"></i> ${escapeHtml(options.uploadLabel)}</button>` : '')}
            </div>
          </div>
          ${String(options.layoutAsideHtml ? `<div class="pf-content-layout">
            ${String(typeof options.layoutTabsHtml === 'function' ? options.layoutTabsHtml() : options.layoutTabsHtml || '')}
            <div data-photo-feed-dynamic>${String(bodyMarkup)}</div>
            <aside class="pf-content-aside">${String(typeof options.layoutAsideHtml === 'function' ? options.layoutAsideHtml() : options.layoutAsideHtml)}</aside>
          </div>` : `<div data-photo-feed-dynamic>${String(bodyMarkup)}</div>`)}
        </div>`;
      // The toolbar's tools as the slot (before the binders below, which then bind the parts the slot drew).
      const galleryKey = galleryKeyFor(panel, galleryApi);
      const toolsRow = panel.querySelector('.pf-toolbar > .pf-tools');
      if (toolsRow) adoptGalleryRow(toolsRow, GALLERY_TOOLBAR, galleryKey, toolbarPart, {
        gallery: { toolbar_actions: customToolbarActions.map((action) => ({ id: cleanText(action?.id), label: cleanText(action?.label), icon: cleanText(action?.icon), tooltip: cleanText(action?.tooltip) })) }
      });
      panel.querySelector('input[type="search"]')?.addEventListener('input', (event) => {
        local.query = event.target.value || '';
        renderBody();
        // A project's Photos tab (routeScope 'project') also finds its photos by what is in them.
        if (cleanText(options.routeScope) === 'project' && cleanText(project.id)) photoContentSearch(local, local.query, cleanText(project.id), renderBody);
      });
      panel.querySelectorAll('.pf-density [data-density]').forEach((btn) => btn.addEventListener('click', () => {
        local.density = btn.dataset.density || 'comfortable';
        if (typeof options.onDensityChange === 'function') options.onDensityChange(local.density);
        renderLocal();
        if (!reducedMotion()) panel.querySelector('[data-feed-scroll]')?.classList.add('pf-regrid');
      }));
      // In the slot, Upload and the host's actions are the slot's (registerGallerySlots); these bind the fallback.
      panel.querySelector('[data-photo-feed-upload]:not([data-slot-item])')?.addEventListener('click', () => galleryApi.upload());
      // GP-262: the tag menu (a bottom sheet on a phone) slides away before it is removed.
      const closeTagMenu = () => {
        const menu = panel.querySelector('[data-local-tag-menu]');
        if (!menu || reducedMotion()) { local.tagMenuOpen = false; renderLocal(); return; }
        if (menu.classList.contains('pf-closing')) return;
        menu.classList.add('pf-closing');
        window.setTimeout(() => { local.tagMenuOpen = false; if (panel.isConnected) renderLocal(); }, 170);
      };
      panel.querySelector('[data-local-tags]')?.addEventListener('click', () => {
        if (local.tagMenuOpen) { closeTagMenu(); return; }
        local.tagMenuOpen = true;
        renderLocal();
      });
      panel.querySelector('[data-local-tags-close]')?.addEventListener('click', closeTagMenu);
      // On a phone the tag filter is a bottom sheet: tapping outside it closes it.
      if (local.tagMenuOpen && options.mobileGrid === 'dense' && window.matchMedia?.('(max-width:760px)')?.matches) {
        const sheet = panel.querySelector('[data-local-tag-menu]'), trigger = panel.querySelector('[data-local-tags]');
        const outside = (event) => {
          if (!sheet?.isConnected) { document.removeEventListener('pointerdown', outside, true); return; }
          if (sheet.contains(event.target) || trigger?.contains(event.target)) return;
          event.preventDefault(); event.stopPropagation();
          document.removeEventListener('pointerdown', outside, true);
          closeTagMenu();
        };
        document.addEventListener('pointerdown', outside, true);
      }
      panel.querySelectorAll('[data-feed-filter-group="local-types"][data-feed-filter-id]').forEach(button=>button.addEventListener('click',()=>{
        const id=button.dataset.feedFilterId;if(local.visibleTypes.has(id))local.visibleTypes.delete(id);else local.visibleTypes.add(id);renderLocal();
      }));
      panel.querySelector('[data-feed-filter-group="local-types"][data-filter-group-action]')?.addEventListener('click',event=>{
        local.visibleTypes=event.currentTarget.dataset.filterGroupAction==='all'?new Set(['photo','video','audio','document']):new Set();renderLocal();
      });
      panel.querySelectorAll('[data-feed-filter-group="local-tags"][data-feed-filter-id]').forEach((button) => button.addEventListener('click', () => {
        const id = button.dataset.feedFilterId || '';
        if (local.visibleTags.has(id)) local.visibleTags.delete(id);
        else local.visibleTags.add(id);
        writeLocalTagRoute();
        renderLocal();
      }));
      panel.querySelector('[data-feed-filter-group="local-tags"][data-filter-group-action]')?.addEventListener('click', (event) => {
        const items = mediaTagOptions(local.items, local.visibleTags);
        local.visibleTags.clear();
        if (event.currentTarget.dataset.filterGroupAction === 'all') items.forEach((item) => local.visibleTags.add(item.id));
        writeLocalTagRoute();
        renderLocal();
      });
      panel.querySelectorAll('[data-gallery-toolbar-action]:not([data-slot-item])').forEach((button) => button.addEventListener('click', () => galleryApi.toolbarAction(button.dataset.galleryToolbarAction)));
      restoreScroll(scrollTop);
      bindBody();
      bindThumbLoading(panel);
      syncDock();
      syncNotch();
      restoreLocalPhotoRoute();
    }
    renderLocal();
    // GP-267: search by what is in a photo. The project's descriptions arrive after the first paint.
    loadAiDescriptions(project.id || project.platform_project_id || project.base_project_id).then((added) => {
      if (!added || !panel.isConnected) return;
      local.items.forEach((item) => { item.search = searchableText(item); });
      if (cleanText(local.query)) renderBody();
    });
    // GP-408: a host that read its items again in the background hands them over here instead of mounting the
    // gallery again (docs/architecture/incremental-refresh.md). When no tile would draw differently nothing on screen
    // changes; a tile that draws differently is swapped alone; added or removed tiles rebuild only the day and group
    // frames around the tiles kept, which are moved, not drawn again. Search, scroll, density, selection, loaded
    // thumbnails and anything the host drew into a tile (document covers) stay. next: the options the host's read
    // changed (emptyTitle, emptyMessage, includeReceipts). Returns the tiles put in.
    const setItems = (photos = [], next = {}) => {
      if (!panel.isConnected) return [];
      Object.assign(options, next);
      scopedProject.photos = Array.isArray(photos) ? photos : [];
      local.items = buildItems(sourceProjects, { includeReceipts:options.includeReceipts === true });
      const ids = new Set(local.items.map((item) => item.id));
      local.selected.forEach((id) => { if (!ids.has(id)) local.selected.delete(id); });
      if (local.selectionMode && !local.selected.size) clearLocalSelection();
      const html = bodyHtml();
      const scroller = panel.querySelector('[data-photo-feed-dynamic] > [data-feed-scroll]');
      const heading = panel.querySelector('.pf-toolbar .pf-title');
      const count = options.title === '' ? heading?.querySelector('strong') : heading?.querySelector('span');
      if (count && count.textContent !== itemCountLabel()) count.textContent = itemCountLabel();
      panel.querySelector('.pf-wrap')?.classList.toggle('selection-mode', local.selectionMode);
      if (scroller && html === local.renderedBody) return [];
      const parse = (markup) => { const template = document.createElement('template'); template.innerHTML = markup || ''; return template.content.querySelector('[data-feed-scroll]'); };
      const tiles = (root) => [...(root?.querySelectorAll('[data-photo-feed-id]') || [])];
      // A tile whose markup differs only by a URL's signature (a fresh signed thumbnail) is not drawn again.
      const markup = (tile) => tile.outerHTML.replace(/((?:src|href)=")([^"?]*)\?[^"]*"/g, '$1$2"');
      const before = parse(local.renderedBody);
      const after = parse(html);
      const nextTiles = tiles(after);
      const live = new Map(tiles(scroller).map((tile) => [tile.dataset.photoFeedId, tile]));
      const frame = (root) => { const copy = root.cloneNode(true); tiles(copy).forEach((tile) => tile.replaceWith(document.createComment(tile.dataset.photoFeedId))); return copy.innerHTML; };
      const sameFrame = !!(before && after) && frame(before) === frame(after);
      if (!scroller || !before || !after || new Set(nextTiles.map((tile) => tile.dataset.photoFeedId)).size !== nextTiles.length
        || (sameFrame && nextTiles.some((tile) => !live.has(tile.dataset.photoFeedId)))) {
        renderBody();
        return tiles(panel);
      }
      local.renderedBody = html;
      const drawn = new Map(tiles(before).map((tile) => [tile.dataset.photoFeedId, markup(tile)]));
      const put = [];
      if (sameFrame) {
        nextTiles.forEach((tile) => {
          const id = tile.dataset.photoFeedId;
          if (drawn.get(id) === markup(tile)) return;
          live.get(id).replaceWith(tile);
          put.push(tile);
        });
        if (!put.length) return put;
      } else {
        nextTiles.forEach((tile) => {
          const kept = live.get(tile.dataset.photoFeedId);
          if (kept && drawn.get(tile.dataset.photoFeedId) === markup(tile)) tile.replaceWith(kept);
          else put.push(tile);
        });
        const scrollTop = scroller.scrollTop;
        scroller.replaceChildren(...after.childNodes);
        restoreScroll(scrollTop);
        syncNotch();
      }
      bindBody();
      put.forEach((tile) => bindThumbLoading(tile));
      syncDock();
      return put;
    };
    // The host redraws the gallery in place after it changes what options read (a pin), keeping scroll and selection.
    return { refresh: () => { if (panel.isConnected) renderBody(); }, setItems };
  }
  function register(){
    if (registered || !featureEnabled() || !window.Portal?.apps?.registerPortalApp) return;
    registered = true;
    window.Portal.apps.registerPortalApp({
      id: 'portal.photos_feed',
      tabId: TAB_ID,
      title: (globalThis.PlatformLanguage?.text("photos","m_3eea4dfd8e947d","Feed") ?? "Feed"),
      icon: 'fa-layer-group',
      order: 12,
      mount,
      onShow: () => {
        if (!state.loaded) load();
        startFeedPolling();
      },
      onHide:()=>{if(state.camera?.isOpen?.()){state.camera.destroy();state.camera=null;refreshFeed();}clearInterval(state.feedTimer);state.mosaicObserver?.disconnect();state.noteObserver?.disconnect();state.mediaResizeObserver?.disconnect();if(state.mosaicResizeHandler)window.removeEventListener('resize',state.mosaicResizeHandler);}
    });
    window.Portal.tabs.renderTabs?.();
    if (window.Portal?.routeState?.get?.().tab === TAB_ID) {
      window.setTimeout(() => window.Portal.tabs.activateTab?.(TAB_ID), 0);
    }
  }
  function unregister(){
    if (!registered) return;
    registered = false;
    state.observer?.disconnect?.();
    state.observer = null;
    window.Portal.apps.unregisterPortalApp?.(TAB_ID);
  }
  function refreshRegistration(){
    if (featureEnabled()) register();
    else unregister();
  }
  window.addEventListener('fm:app-flags:updated', refreshRegistration);
  window.addEventListener('fm:auth:session', refreshRegistration);
  window.addEventListener('fm:project-config:updated', (event) => {
    branchProjectConfig = normalizeProjectConfig(event?.detail || {});
    rebuildProjectDisplayLabels();
  });
  window.addEventListener('fm:media-video-saved', () => {
    if (state.loaded && !state.loading) void load();
  });
  window.addEventListener('fm:media-photo-edited', () => {
    if (state.loaded && !state.loading) void load();
  });
  window.addEventListener('fm:media-renamed', (event) => {
    const mediaId = cleanText(event?.detail?.mediaId);
    const name = cleanText(event?.detail?.name);
    if (!mediaId || !name || !state.loaded) return;
    state.items.forEach((item) => {
      if (cleanText(item.photo?.media_id) !== mediaId) return;
      item.photo.label = name;
      item.photo.alt = name;
      if (event.detail.fileName) item.photo.file_name = event.detail.fileName;
    });
    render();
  });
  window.addEventListener('fm:media-markup-saved', (event) => {
    const mediaId = cleanText(event?.detail?.mediaId);
    if (mediaId && typeof event.detail.hasMarkup === 'boolean') markupPresence.set(mediaId, event.detail.hasMarkup);
    else if (mediaId) markupPresence.delete(mediaId);
    if (!mediaId || !window.PlatformAPI?.media?.markupThumbnailUrl) return;
    const revision = cleanText(event?.detail?.revision || event?.detail?.updatedAt || Date.now());
    markupThumbnailRevisions.set(mediaId, revision);
    const src = window.PlatformAPI.media.markupThumbnailUrl(orgId(), mediaId, 320, revision);
    document.querySelectorAll('img[data-markup-thumbnail-media-id]').forEach((img) => {
      if (cleanText(img.dataset.markupThumbnailMediaId) !== mediaId) return;
      img.dataset.baseSrc = src;
      img.dataset.thumbRetries = '0';
      img.closest('.pf-thumb')?.classList.remove('error');
      img.src = src;
      if (img.dataset.thumbMediaId) { img.dataset.thumbPx = '320'; fitThumbSource(img); }
    });
  });
  window.Portal?.navigation?.registerHandler?.('photo-feed-viewer', {
    priority:500,
    apply:(route) => {
      if (route.photoScope === 'feed' && route.photo && route.tab === TAB_ID) restoreFeedPhotoRoute();
      else if (state.activeFeedViewer) restoreFeedPhotoRoute();
    }
  });
  window.Portal?.navigation?.registerHandler?.('feed-preferences', {
    priority:490,
    match:(route) => route.tab === TAB_ID,
    apply:(route) => {
      applyFeedRoute(route);
      if (state.root) render();
    }
  });
  function restoreUserRoute(route = window.Portal?.navigation?.read?.() || {}){
    if (!route.user) {
      state.activeUserModal?.close?.({ fromRoute:true });
      return;
    }
    if (state.activeUserModal?.key === route.user) {
      state.activeUserModal.setTab?.(route.userTab || 'photos');
      return;
    }
    const item = state.items.find((entry) => {
      const person = uploader(entry.photo);
      return [person.id, person.email, person.name].map(cleanText).includes(route.user);
    });
    if (!item) return;
    const person = uploader(item.photo);
    const items = state.items.filter((entry) => userMatchesUploader(person, entry));
    void openUserModal(person, items, { fromRoute:true, tab:route.userTab || 'photos' });
  }
  window.Portal?.navigation?.registerHandler?.('photo-user-profile', { priority:510, apply:restoreUserRoute });
  // Standalone search uses the Feed mosaic and thumbnail pipeline without changing the active Feed.
  function openPhotoSearch({ query, search, open }){
    injectStyles();
    injectCSS('pf-photo-search', `
      .pf-photo-search{--pad:20px;--panel-width:1120px;--limit:min(90dvh,calc(var(--fm-visual-vh,100dvh) - 28px));box-sizing:border-box;width:min(var(--panel-width),95vw);max-width:none;max-height:var(--limit);padding:0;border:1px solid var(--fm-border,#e4e7ec);border-radius:18px;overflow:hidden;background:var(--fm-elevated,#fff);color:var(--fm-text,#101828);box-shadow:var(--fm-shadow-lg)}
      .pf-photo-search[data-size="compact"]{--panel-width:620px}
      .pf-photo-search[data-size="pair"]{--panel-width:820px}
      .pf-photo-search::backdrop{background:var(--fm-scrim,rgba(15,23,42,.42));backdrop-filter:blur(5px)}
      .pf-photo-search .pf-wrap{height:auto;max-height:calc(var(--limit) - 2px);color:inherit}
      .pf-photo-search header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:var(--pad) var(--pad) 14px}
      .pf-photo-search .pf-title{flex:auto;gap:11px}
      .pf-photo-search .pf-title>div{display:block}
      .pf-photo-search .pf-title strong{font-weight:750;letter-spacing:-.02em}
      .pf-photo-search .pf-title span{color:var(--fm-text-3,#667085);font-weight:500}
      .pf-photo-search .pf-dismiss{display:grid;place-items:center;flex:none;width:34px;height:34px;border:0;border-radius:10px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054);cursor:pointer;font-size:16px}
      .pf-photo-search .pf-dismiss:hover{background:var(--fm-pressed,rgba(16,24,40,.08))}
      .pf-photo-search .pf-refine{display:grid;grid-template-columns:minmax(0,1fr) minmax(152px,22%) minmax(146px,18%);gap:10px;padding:0 var(--pad) 16px}
      .pf-photo-search .pf-refine label{display:flex;align-items:center;position:relative;min-width:0;width:100%}
      .pf-photo-search .pf-refine i{position:absolute;left:12px;color:var(--fm-text-3,#667085);font-size:13px;pointer-events:none}
      .pf-photo-search .pf-refine i:last-child{left:auto;right:11px;font-size:10px}
      .pf-photo-search .pf-refine :is(input,select){appearance:none;box-sizing:border-box;width:100%;min-width:0;height:38px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:13px;padding:0 12px 0 35px;outline:none}
      .pf-photo-search .pf-refine select{cursor:pointer;padding:0 26px 0 32px;text-overflow:ellipsis;font-size:12px;font-weight:600}
      .pf-photo-search .pf-refine select:has(option:checked:not([value=""])){background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.1));color:var(--primary-readable,#b42318);border-color:rgba(var(--primary-rgb,217,48,37),.35)}
      .pf-photo-search option{background:var(--fm-elevated,#fff);color:var(--fm-text,#101828)}
      .pf-photo-search .pf-refine :is(input,select):focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.1))}
      .pf-photo-search .pf-refine label:focus-within i{color:var(--primary-readable,#b42318)}
      .pf-photo-search input::-webkit-search-cancel-button{cursor:pointer;filter:grayscale(1)}
      .pf-photo-search .pf-matches{overflow:auto;min-height:0;padding:16px var(--pad);overscroll-behavior:contain;background:var(--fm-surface-2,#f8fafc);border-top:1px solid var(--fm-border,#e4e7ec)}
      .pf-photo-search .pf-wrap .pf-feed-grid[data-count="1"]{columns:1}
      .pf-photo-search .pf-wrap .pf-feed-grid[data-count="1"] .pf-match-label{padding:13px 15px;font-size:14px}
      .pf-photo-search .pf-wrap .pf-feed-grid[data-count="1"] .pf-match-label small{font-size:12px;white-space:normal}
      .pf-photo-search .pf-feed-grid[inert]{opacity:.5}
      .pf-photo-search .pf-wrap .pf-feed-grid[data-count="2"]{columns:2}
      .pf-photo-search .pf-wrap .pf-feed-grid[data-count="3"]{columns:3}
      .pf-photo-search .pf-wrap .pf-feed-grid>.pf-tile{background:var(--fm-surface,#fff);color:inherit;border:1px solid var(--fm-border,#e4e7ec);box-shadow:var(--fm-shadow-sm);cursor:pointer}
      .pf-photo-search .pf-feed-grid>.pf-tile:is(:hover,:focus-within){border-color:var(--primary,#d93025);box-shadow:var(--fm-shadow)}
      .pf-photo-search .pf-feed-grid[data-count="1"]>.pf-tile{margin:0}
      .pf-photo-search .pf-wrap .pf-feed-grid[data-count="1"]>.pf-feed-media-card>.pf-thumb{aspect-ratio:4/3;max-height:54dvh;background:var(--fm-surface-3,#f2f4f7)}
      .pf-photo-search .pf-feed-grid[data-count="1"] .pf-thumb img{object-fit:contain}
      .pf-photo-search .pf-match-label{display:flex;gap:10px;align-items:center;padding:11px 12px;font-size:12px;line-height:1.4}
      .pf-photo-search .pf-match-label div{min-width:0;flex:1}
      .pf-photo-search .pf-match-label :is(strong,small){display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .pf-photo-search .pf-match-label small{font-size:11px;margin-top:2px;color:var(--fm-text-3,#667085)}
      .pf-photo-search .pf-match-label i{color:var(--fm-text-3,#667085);font-size:11px}
      .pf-photo-search .pf-match-label i:first-child{color:var(--primary-readable,#b42318);font-size:14px}
      .pf-photo-search .pf-match-message{display:grid;justify-items:center;gap:8px;text-align:center;padding:36px 0;font-size:13px;color:var(--fm-text-3,#667085)}
      .pf-photo-search .pf-match-message i{font-size:24px;color:var(--fm-text-4,#98a2b3)}
      .pf-photo-search .pf-match-message strong{color:var(--fm-text,#101828);font-size:15px}
      @media(max-width:700px){
        .pf-photo-search{--pad:14px;--limit:calc(var(--fm-visual-vh,100dvh) - 20px);width:calc(100vw - 20px)}
        .pf-photo-search .pf-refine{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding-bottom:12px}
        .pf-photo-search .pf-refine .pf-search{grid-column:1/-1}
        .pf-photo-search .pf-refine input{font-size:16px}
        .pf-photo-search .pf-refine select{padding-left:28px;padding-right:22px;font-size:11px}
        .pf-photo-search .pf-refine i{left:9px}
        .pf-photo-search .pf-wrap .pf-feed-grid[data-count="3"]{columns:2}
        .pf-photo-search .pf-match-label{padding:8px}
        .pf-photo-search .pf-feed-grid:not([data-count="1"]) .pf-match-label i{display:none}
      }
      @media(prefers-reduced-motion:no-preference){
        .pf-photo-search[open]{animation:pfSearchAppear .16s ease-out}
        .pf-photo-search .pf-feed-grid{animation:pfSearchAppear .2s ease-out}
        @keyframes pfSearchAppear{from{opacity:0;transform:translateY(5px)}}
      }
    `);
    const dialog = document.createElement('dialog');
    dialog.className = 'pf-photo-search';
    dialog.dataset.size = 'compact';
    dialog.setAttribute('aria-label','Photo search');
    dialog.innerHTML = `<div class="pf-wrap" data-density="mosaic" data-feed-grid>
      <header>
        <div class="pf-title"><i class="fas fa-images" aria-hidden="true"></i>
          <div><strong>Photo search</strong><span role="status"></span></div>
        </div>
        <button type="button" class="pf-dismiss" aria-label="Close photo search"><i class="fas fa-xmark" aria-hidden="true"></i></button>
      </header>
      <div class="pf-refine">
        <label class="pf-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i>
          <input type="search" autofocus aria-label="Search photos" placeholder="Describe a photo">
        </label>
        <label><i class="fas fa-folder" aria-hidden="true"></i>
          <select aria-label="Project"><option value="">All projects</option></select>
          <i class="fas fa-chevron-down" aria-hidden="true"></i></label>
        <label><i class="fas fa-calendar-days" aria-hidden="true"></i>
          <select aria-label="Uploaded"><option value="">Any date</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="365">Last year</option></select>
          <i class="fas fa-chevron-down" aria-hidden="true"></i></label>
      </div>
      <div class="pf-matches"><div class="pf-feed-grid"></div></div>
    </div>`;
    const input = dialog.querySelector('input');
    const [project, days] = dialog.querySelectorAll('select');
    const status = dialog.querySelector('[role=status]');
    const grid = dialog.querySelector('.pf-feed-grid');
    let rows = [], timer, request;
    const projectKey = row => row.raw.project_id || '__unpaired';
    function message(title, hint, icon = 'fa-images'){
      grid.inert = false;
      status.textContent = title;
      grid.dataset.count = '1';
      grid.innerHTML = `<div class="pf-match-message"><i class="fas ${icon}" aria-hidden="true"></i><strong>${escapeHtml(hint)}</strong></div>`;
    }
    function renderMatches(){
      const cutoff = Date.now() - Number(days.value) * 86400000;
      const matches = rows.filter(row => (!project.value || projectKey(row) === project.value)
        && (!days.value || Date.parse(row.raw.uploaded_at) >= cutoff));
      if (!rows.length) return message('No matching photos', 'Try another description.');
      if (!matches.length) return message('No photos match these filters', 'Choose another project or date.');
      const count = matches.length;
      dialog.dataset.size = count === 1 ? 'compact' : count === 2 ? 'pair' : 'full';
      status.textContent = count !== rows.length ? `${count} of ${rows.length} photos`
        : count === 100 ? 'Top 100 matches' : count === 1 ? '1 photo' : `${count} photos`;
      grid.inert = false;
      grid.dataset.count = String(count);
      grid.innerHTML = matches.map((row, index) => {
        const label = row.subtitle || row.title;
        const address = row.raw.project_address;
        const date = parseDate(row.raw.uploaded_at);
        const uploaded = date?.toLocaleDateString([], { month:'short', day:'numeric', year:'numeric' });
        const details = [uploaded, address !== label && address].filter(Boolean).join(' \u00b7 ');
        const item = { id:row.id, photo:{ media_id:row.id, thumb:row.raw.thumb_url, alt:row.title } };
        return `<article class="pf-feed-card pf-feed-media-card pf-tile">
          <button type="button" class="pf-thumb" aria-label="${escapeHtml([row.title,row.subtitle].filter(Boolean).join(' / '))}" data-match="${index}">${mediaThumbHtml(item)}</button>
          <div class="pf-match-label"><i class="fas ${row.raw.project_id ? 'fa-folder' : 'fa-image'}" aria-hidden="true"></i>
            <div><strong>${escapeHtml(label)}</strong>${details ? `<small>${escapeHtml(details)}</small>` : ''}</div>
            <i class="fas fa-chevron-right" aria-hidden="true"></i></div></article>`;
      }).join('');
      grid.parentElement.scrollTop = 0;
      bindThumbLoading(grid);
      grid.onclick = event => {
        const button = event.target.closest('.pf-tile')?.querySelector('[data-match]');
        if (!button) return;
        dialog.close();
        open(matches[button.dataset.match]);
      };
    }
    async function refresh(){
      clearTimeout(timer);
      request?.abort();
      const text = input.value.trim();
      project.length = 1;
      project.disabled = days.disabled = true;
      if (text.length < 2) return message('Search by description', 'Type at least two characters.', 'fa-magnifying-glass');
      if (grid.querySelector('[data-match]')) {
        status.textContent = 'Searching photos...';
        grid.inert = true;
      } else message('Searching photos...', 'Finding matches', 'fa-spinner fa-spin');
      request = new AbortController();
      const { signal } = request;
      try {
        const results = await search(text, { limit:100, signal });
        if (signal.aborted) return;
        rows = results;
        if (!rows.length) dialog.dataset.size = 'compact';
        const projects = new Map(rows.map(row => [projectKey(row), row.raw.project_id ? row.subtitle || row.raw.project_id : 'No project']));
        for (const [id, label] of projects) project.add(new Option(label, id));
        project.disabled = days.disabled = !rows.length;
        renderMatches();
      } catch {
        if (!signal.aborted) message('Photo search unavailable', 'Try again in a moment.', 'fa-circle-exclamation');
      }
    }
    input.value = query;
    input.oninput = () => {
      request?.abort();
      clearTimeout(timer);
      timer = setTimeout(refresh, 250);
    };
    project.onchange = days.onchange = renderMatches;
    dialog.querySelector('.pf-dismiss').onclick = () => dialog.close();
    dialog.onclose = () => { clearTimeout(timer); request?.abort(); dialog.remove(); };
    document.body.append(dialog);
    dialog.showModal();
    refresh();
  }

  window.Portal.PhotoFeed = {
    openPhotoSearch,
    openUserModal,
    openTrash,
    trashStats,
    emptyTrash,
    trackActivity,
    userModalsEnabled,
    userActivityEnabled,
    bindThumbLoading,
    mediaThumbHtml,
    saveVideoPoster,
    isReceiptMedia,
    normalizePickerItems,
    openProjectMediaPicker,
    mountProjectMediaPicker,
    mountProjectGallery,
    refreshProjectGallery: mountProjectGallery,
    // Photos waiting on this device (offline): the project tab marks its own uploads and asks about them here.
    photoTakenAt,
    isWaitingMedia,
    markWaitingMedia: (id) => { if (cleanText(id)) offlineWaiting.add(cleanText(id)); },
    isDiscardingMedia: (id) => discardingHere.has(cleanText(id)),
    discardWaitingMedia
  };
  loadBranchProjectConfig().then(rebuildProjectDisplayLabels).catch(() => null);
  window.Portal?.appFlags?.load?.().then(refreshRegistration).catch(refreshRegistration);
  setTimeout(refreshRegistration, 800);
  window.addEventListener('firstmate:feed-settings-saved', event => {
    if (String(event.detail?.orgId) !== String(orgId())) return;
    state.postSettings = objectValue(event.detail.settings);
    if (state.root?.isConnected && state.loaded) render();
  });
  window.addEventListener('fm:terminology:updated', () => {
    if (state.root?.isConnected && state.loaded) render();
  });
})();
