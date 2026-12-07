/* public/libraries/apps/docs/project.js
 * Project modal Docs tab.
 */
(function(){
  if (!window.Portal) return;

  const Portal = window.Portal;
  const runtime = window.FirstMateEmbeddableApps;
  const util = Portal.util || {};
  const $ = util.$ || ((sel, root = document) => root.querySelector(sel));
  const showToast = Portal.ui?.showToast || (() => {});
  const escapeHtml = util.escapeHtml || ((value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[match])));

  const ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.rtf,.png,.jpg,.jpeg,.webp,image/*,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/plain,text/csv';
  const SETTINGS_MODULE_ID = 'document_settings';
  // Menu order is the order shown in "Items shown" (GP-38). Proposals and reports read the
  // organization's terms when the menu is drawn, so a renamed "Proposals" shows its own word.
  const docsTerm = (key, fallback) => globalThis.PlatformTerminology?.get?.(key, fallback) || fallback;
  const DOCUMENT_CATEGORIES = [
    { id:'proposal', get label(){ return docsTerm('proposals.proposals', 'Proposals'); }, icon:'fa-file-signature' },
    { id:'report', get label(){ return docsTerm('reports.reports', 'Reports'); }, icon:'fa-file-lines' },
    { id:'receipt', label:(globalThis.PlatformLanguage?.text("docs","m_fc54001a0cc000","Receipts") ?? "Receipts"), icon:'fa-receipt' },
    { id:'invoice', label:(globalThis.PlatformLanguage?.text("docs","m_74b68c454b06a0","Invoices") ?? "Invoices"), icon:'fa-file-invoice-dollar' },
    { id:'other', label:(globalThis.PlatformLanguage?.text("docs","m_4a04382820d2e1","Other") ?? "Other"), icon:'fa-folder-open' }
  ];

  const TYPE_META = {
    roof_report_xml: { label: (globalThis.PlatformLanguage?.text('docs','roof_report_xml','Roof Report XML') ?? 'Roof Report XML'), icon: 'fa-ruler-combined', badgeIcon:'fa-code', reportFamily:true, color: 'var(--primary,#d93025)' },
    proposal: { label: (globalThis.PlatformLanguage?.text("docs","m_1d8655e967c464","Proposal") ?? "Proposal"), icon: 'fa-file-signature', color: '#2563eb' },
    change_order: { label: (globalThis.PlatformLanguage?.text("docs","m_4c17910c74a05e","Change Order") ?? "Change Order"), icon: 'fa-file-contract', color: '#7c3aed' },
    roof_report: { label: (globalThis.PlatformLanguage?.text("docs","m_51ac44c5f2e0fc","Roof Report") ?? "Roof Report"), icon: 'fa-ruler-combined', reportFamily:true, color: 'var(--primary,#d93025)' },
    customer_report: { label: (globalThis.PlatformLanguage?.text("docs","m_d7e9bec617183b","Customer Report") ?? "Customer Report"), icon: 'fa-ruler-combined', badgeIcon:'fa-user', reportFamily:true, color: 'var(--primary,#d93025)' },
    instant_report: { label: (globalThis.PlatformLanguage?.text("docs","m_f8f58e81f3e5f9","Instant Report") ?? "Instant Report"), icon: 'fa-bolt', color: '#ca8a04' },
    weather_report: { label: (globalThis.PlatformLanguage?.text("docs","m_e2f688300156b9","Weather Report") ?? "Weather Report"), icon: 'fa-cloud-sun-rain', color: '#0d9488' },
    invoice: { label: (globalThis.PlatformLanguage?.text("docs","m_1d5ea39cc421fc","Invoice") ?? "Invoice"), icon: 'fa-file-invoice-dollar', color: '#175cd3' },
    receipt: { label: (globalThis.PlatformLanguage?.text("docs","m_ab3df34a8730df","Receipt") ?? "Receipt"), icon: 'fa-receipt', color: '#b54708' },
    required: { label: (globalThis.PlatformLanguage?.text("docs","m_db97f048cd99aa","Required") ?? "Required"), icon: 'fa-clipboard-check', color: '#dc2626' },
    contract: { label: (globalThis.PlatformLanguage?.text("docs","m_06c8cfa66b1dbc","Contract") ?? "Contract"), icon: 'fa-file-pen', color: '#0f766e' },
    work_order: { label: (globalThis.PlatformLanguage?.text("docs","m_338a7c0bfabed0","Work Order") ?? "Work Order"), icon: 'fa-clipboard-list', color: '#b45309' },
    completion_certificate: { label: (globalThis.PlatformLanguage?.text("docs","m_a8e9d925687a1e","Completion Certificate") ?? "Completion Certificate"), icon: 'fa-award', color: '#16a34a' },
    report: { label: (globalThis.PlatformLanguage?.text("docs","m_c47c2ce6bb05c0","Report") ?? "Report"), icon: 'fa-file-lines', color: '#0891b2' },
    generic: { label: (globalThis.PlatformLanguage?.text("docs","m_9c9b98b1f4e8c9","Document") ?? "Document"), icon: 'fa-file-lines', color: '#64748b' },
    document: { label: (globalThis.PlatformLanguage?.text("docs","m_9c9b98b1f4e8c9","Document") ?? "Document"), icon: 'fa-file-lines', color: '#64748b' }
  };

  const state = {
    mounted: false,
    active: false,
    host: null,
    model: null,
    context: null,
    panelRoot: null,
    docs: [],
    uploadedDocs: [],
    invoices: [],
    requiredDocs: [],
    loading: false,
    visibleDocumentCategories: new Set(DOCUMENT_CATEGORIES.map((category) => category.id)),
    categoryMenuOpen: false,
    viewMode: 'tiles',
    galleryDensity: 'loose',
    tileSize: 128,
    viewerOpen: false,
    viewerIndex: 0,
    activeViewer: null,
    loadedForProjectId: '',
    loadPromise: null,
    // Embedded document engine (project.documents mounted hidden): the create
    // wizard + SmartDoc editor live there; this tab lists everything.
    engineHost: null,
    engineHandle: null,
    engineApi: null,
    enginePromise: null,
    engineProjectId: '',
    engineDenied: false,
    engineEntries: [],
    receiptsById: new Map(),
    measurements: null,
    reportAssets: null,
    // Inline create surface (doc-first flows): the wizard rendered into the
    // right panel instead of a floating modal.
    createHost: null
  };

  function cleanText(value){ return String(value ?? '').trim(); }
  function firstText(...values){
    for (const value of values) {
      const text = cleanText(value);
      if (text) return text;
    }
    return '';
  }
  // Phone: the platform's window breakpoint (window-manager mobileFullscreen,
  // 760px on the top window). The documents surfaces read the html attribute,
  // so nothing here changes on a desktop, however narrow a docked pane is.
  function isPhone(){
    try { return window.top.matchMedia('(max-width: 760px)').matches; }
    catch (error) { return window.matchMedia('(max-width: 760px)').matches; }
  }
  function syncPhoneFlag(){ document.documentElement.toggleAttribute('data-fm-doc-phone', isPhone()); }
  syncPhoneFlag();
  window.addEventListener('resize', syncPhoneFlag);
  try { if (window.top !== window) window.top.addEventListener('resize', syncPhoneFlag); } catch (error) { /* another origin */ }
  function callHost(name, ...args){
    const fn = state.host && state.host[name];
    return typeof fn === 'function' ? fn(...args) : undefined;
  }
  function orgId(){
    return firstText(callHost('projectOrgId'), state.context?.orgId, window.projectOrgId?.(), Portal.cfg?.userOrgId, window.__APP?.userOrgId, Portal.cfg?.orgId, window.__APP?.orgId);
  }
  function project(){
    return callHost('getProject') || state.context?.project || state.model?.state?.activeBaseProject || window.activeBaseProject || {};
  }
  function projectId(){
    return firstText(project()?.id, project()?.platform_project_id, project()?.base_project_id, state.context?.projectId);
  }
  function branchId(){
    return firstText(state.context?.branchId, window.Portal?.branchModules?.currentBranchId?.(), window.__APP?.userBranchId, project()?.branch_id, 'default') || 'default';
  }
  function densityPreferenceKey(organization = orgId()){
    return `firstmate.documents.density.${organization}.${firstText(Portal.cfg?.userId,window.__APP?.userId)}`;
  }
  function projectDocsEnabled(context = state.context || {}){
    if (context.projectDocsEnabled === false) return false;
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    if (!flags?.current?.()) return false;
    const current = flags.current?.() || {};
    // Consolidated tab: on when either the legacy project-docs flag or the
    // document engine (platform.documents) is on.
    return ['project_docs', 'documents'].some((flag) => (
      current.raw?.platform?.[flag] === true
      || current.effective?.platform?.[flag] === true
      || flags.value?.('platform', flag, undefined) === true
    ));
  }
  function typeMeta(type){
    return TYPE_META[cleanText(type).toLowerCase().replace(/[\s-]+/g, '_')] || TYPE_META.document;
  }
  function docId(doc = {}, fallback = ''){
    return firstText(doc.id, doc.document_id, doc.media_id, doc.mediaId, doc.url, doc.href, fallback);
  }
  function fileUrl(doc = {}){
    const mediaId = firstText(doc.media_id, doc.mediaId);
    if (mediaId && window.PlatformAPI?.media?.fileUrl) return window.PlatformAPI.media.fileUrl(orgId(), mediaId, 'original');
    return firstText(doc.url, doc.href, doc.src);
  }
  function isPdfDoc(doc = {}, url = fileUrl(doc)){
    const contentType = firstText(doc.content_type, doc.contentType, doc.mime_type, doc.mimeType).toLowerCase();
    const name = firstText(doc.file_name, doc.fileName, doc.title, url).toLowerCase();
    return contentType.includes('pdf') || /\.pdf(?:$|[?#])/i.test(name) || /\.pdf(?:$|[?#])/i.test(url);
  }
  function docType(doc = {}){
    return cleanText(doc.document_type || doc.type || 'document').toLowerCase().replace(/[\s-]+/g, '_') || 'document';
  }
  function relatedActionLabel(doc = {}){
    const type = docType(doc);
    const supplied = firstText(doc.related?.label);
    if (supplied && !/^more details$/i.test(supplied) && !/^details$/i.test(supplied)) return supplied;
    if (type === 'proposal') return 'View Proposal';
    if (type === 'change_order') return 'View Change Order';
    if (type === 'roof_report' || type === 'measurement_report') return 'View Roof Report';
    if (type === 'customer_report') return 'View Customer Report';
    if (type === 'instant_report') return 'View Instant Report';
    if (type === 'weather_report') return 'View Weather Report';
    if (type.includes('report')) return 'View Report';
    return 'View Document';
  }
  function normalizeDoc(doc = {}, index = 0){
    const type = docType(doc);
    const meta = typeMeta(type);
    return {
      ...doc,
      id: docId(doc, `doc_${index + 1}`),
      document_type: type,
      type,
      type_label: firstText(doc.type_label, meta.label),
      icon: meta.reportFamily ? meta.icon : firstText(doc.icon, meta.icon),
      color: meta.reportFamily ? meta.color : firstText(doc.color, meta.color),
      title: firstText(doc.title, doc.label, doc.file_name, doc.name, meta.label),
      label: firstText(doc.label, doc.title, doc.file_name, doc.name, meta.label),
      url: fileUrl(doc),
      media_id: firstText(doc.media_id, doc.mediaId),
      size_bytes: Number(doc.size_bytes || doc.sizeBytes || 0) || 0,
      special: !!doc.special,
      required: !!doc.required,
      markup: doc.markup && typeof doc.markup === 'object' ? doc.markup : {},
      interactive: doc.interactive !== false
    };
  }
  function isReceiptDoc(doc = {}){
    const metadata = doc.metadata && typeof doc.metadata === 'object' ? doc.metadata : {};
    return docType(doc) === 'receipt'
      || cleanText(doc.source || metadata.source).toLowerCase() === 'expense_receipt_upload'
      || !!firstText(doc.receipt_id, metadata.receipt_id);
  }
  function documentCategory(doc = {}){
    const type = docType(doc);
    if (isReceiptDoc(doc)) return 'receipt';
    if (type === 'invoice' || firstText(doc.invoice_id, doc.metadata?.invoice_id)) return 'invoice';
    if (type === 'proposal' || type === 'change_order') return 'proposal';
    if (type.includes('report')) return 'report';
    return 'other';
  }
  // ------------------------------------------------- folders (GP-272)
  // Folders only organize this tab: where a document sits is kept beside it (projects/document-folders.ts), keyed by
  // the gallery's own id for the entry, so an invoice in a folder is the same invoice in Finance and everywhere else,
  // and a move writes no document revision. The organization flag documents.project_folders turns the whole thing
  // off: then the tab is flat, as before, and the folders stay stored for when it is on again.
  const folders = { projectId:'', loaded:false, list:[], placements:{}, current:'', drag:null, menu:null };
  function foldersFlagOn(){
    const caps = (window.Portal?.capabilities || window.PlatformAPI?.capabilities)?.current?.();
    return caps?.effective_by_key?.['documents.project_folders'] === true;
  }
  function foldersApi(){ return window.PlatformAPI?.projectDocumentFolders || null; }
  function foldersEnabled(){ return foldersFlagOn() && !!foldersApi() && !!projectId(); }
  /** Folders show once they are read for this project; until then (and with the flag off) the tab is flat. */
  function foldersActive(){ return foldersEnabled() && folders.loaded && folders.projectId === projectId(); }
  function folderById(id){ return folders.list.find((folder) => folder.id === id) || null; }
  function adoptFolders(result = {}){
    folders.list = Array.isArray(result.folders) ? result.folders : [];
    folders.placements = result.placements && typeof result.placements === 'object' ? result.placements : {};
    folders.projectId = projectId();
    folders.loaded = true;
    if (folders.current && !folderById(folders.current)) folders.current = '';
  }
  function clearFolders(){
    Object.assign(folders, { projectId:'', loaded:false, list:[], placements:{}, current:'', drag:null });
    closeFolderMenu();
  }
  async function loadFolders(){
    if (!foldersEnabled()) { if (folders.loaded) clearFolders(); return; }
    if (folders.projectId && folders.projectId !== projectId()) clearFolders();
    try { adoptFolders(await foldersApi().list(orgId(), projectId())); }
    catch (error) {
      // A folder read that fails leaves the tab flat; it never hides a document.
      console.warn('Document folders could not be read', error);
      folders.loaded = false;
    }
  }
  /** The folder an entry sits in ('' for the top). A place in a folder that is gone is the top. */
  function placementOf(doc){
    const at = folders.placements[docId(doc)] || '';
    return at && folderById(at) ? at : '';
  }
  function inCurrentFolder(doc){ return !foldersActive() || placementOf(doc) === folders.current; }
  function childFolders(parentId = ''){
    return folders.list.filter((folder) => (folder.parent_id || '') === parentId)
      .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric:true, sensitivity:'base' }));
  }
  function folderPath(id){
    const path = [];
    for (let at = folderById(id); at && path.length < 20; at = folderById(at.parent_id || '')) path.unshift(at);
    return path;
  }
  function folderInside(id, ancestorId){
    return folderPath(id).some((folder) => folder.id === ancestorId);
  }
  function topLabel(){ return docsText('docs_folders_top', 'Documents'); }
  function folderCount(id){
    const docs = galleryEntries().filter((doc) => placementOf(doc) === id).length;
    return docs + childFolders(id).length;
  }
  /** Into a folder (or '' for the top): a step in history, so Back comes out again. */
  function openFolder(id = '', options = {}){
    const next = id && folderById(id) ? id : '';
    closeFolderMenu();
    if (next === folders.current && !options.force) return;
    folders.current = next;
    if (!options.fromRoute && !window.Portal?.navigation?.applying) {
      window.Portal?.navigation?.push?.({ documentFolder:next || null }, { source:'document-folder', ownedKeys:['documentFolder'] });
    }
    render();
  }
  function folderError(title, error){
    const code = String(error?.code || error?.error || error?.payload?.error || '');
    const message = code === 'folder_name_taken'
      ? docsText('docs_folder_name_taken', 'A folder with that name is already here.')
      : (error?.message || docsText('docs_folder_failed', 'That did not work. Try again.'));
    showToast(title, message, false);
  }
  function uniqueFolderName(base, parentId){
    const taken = new Set(childFolders(parentId).map((folder) => String(folder.name).toLocaleLowerCase()));
    if (!taken.has(base.toLocaleLowerCase())) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base} (${n})`.toLocaleLowerCase())) return `${base} (${n})`;
  }
  function askText(message, value, options){
    const ask = window.PlatformUI?.prompt ? window.PlatformUI.prompt(message, value, options) : Promise.resolve(window.prompt(message, value));
    return Promise.resolve(ask).then((answer) => (answer === null || answer === undefined || answer === false ? null : String(answer).trim()));
  }
  async function createFolder(){
    if (!projectId()) await Promise.resolve(callHost('ensureProject') ?? window.ensureActiveProject?.()).catch(() => null);
    if (!foldersEnabled()) return;
    if (!folders.loaded) await loadFolders();
    const title = docsText('docs_folder_new', 'New folder');
    const name = await askText(docsText('docs_folder_name_prompt', 'Folder name'), uniqueFolderName(title, folders.current), { title, okLabel:docsText('docs_folder_create', 'Create') });
    if (!name) return;
    try {
      const result = await foldersApi().create(orgId(), projectId(), name, folders.current || null);
      adoptFolders(result);
      render();
    } catch (error) { folderError(title, error); }
  }
  async function renameFolder(id){
    const folder = folderById(id);
    if (!folder) return;
    const title = docsText('docs_folder_rename', 'Rename folder');
    const name = await askText(docsText('docs_folder_name_prompt', 'Folder name'), folder.name, { title, okLabel:docsText('docs_folder_rename_ok', 'Rename') });
    if (!name || name === folder.name) return;
    try {
      adoptFolders(await foldersApi().rename(orgId(), projectId(), id, name));
      render();
    } catch (error) { folderError(title, error); }
  }
  async function deleteFolder(id){
    const folder = folderById(id);
    if (!folder) return;
    const title = docsText('docs_folder_delete', 'Delete folder');
    const parent = folderById(folder.parent_id || '');
    const count = folderCount(id);
    const message = [
      docsText('docs_folder_delete_confirm', 'Delete the folder “{name}”?', { name:folder.name }),
      count ? docsText('docs_folder_delete_keeps', 'Nothing in it is deleted: its documents move to {place}.', { place:parent ? parent.name : topLabel() }) : ''
    ].filter(Boolean).join(' ');
    const ok = await (window.PlatformUI?.confirm
      ? window.PlatformUI.confirm(message, { title, okLabel:docsText('docs_folder_delete_ok', 'Delete'), cancelLabel:docsText('docs_trash_cancel', 'Cancel'), danger:true })
      : Promise.resolve(window.confirm(message)));
    if (!ok) return;
    try {
      const result = await foldersApi().remove(orgId(), projectId(), id);
      const inside = folders.current === id || folderInside(folders.current, id);
      adoptFolders(result);
      if (inside) openFolder(folder.parent_id || '');
      else render();
    } catch (error) { folderError(title, error); }
  }
  /** Moves documents (gallery ids) and folders into a folder ('' for the top). Returns true when it moved. */
  async function moveIntoFolder({ items = [], folderIds = [] } = {}, to = ''){
    const target = to && folderById(to) ? to : '';
    const docs = [...new Set(items.filter(Boolean))].filter((key) => (folders.placements[key] || '') !== target);
    const moving = [...new Set(folderIds.filter(Boolean))].filter((id) => id !== target && !folderInside(target, id) && (folderById(id)?.parent_id || '') !== target);
    if (!docs.length && !moving.length) return false;
    const title = docsText('docs_folder_move', 'Move');
    try {
      adoptFolders(await foldersApi().move(orgId(), projectId(), { items:docs, folders:moving, to:target || null }));
      render();
      const count = docs.length + moving.length;
      const place = target ? folderById(target)?.name || '' : topLabel();
      showToast(docsText('docs_folder_moved_title', 'Moved'), count === 1
        ? docsText('docs_folder_moved_one', 'Moved to {place}.', { place })
        : docsText('docs_folder_moved_many', '{count} items moved to {place}.', { count, place }), true);
      return true;
    } catch (error) {
      folderError(title, error);
      return false;
    }
  }
  /** Move…: where to, from the folders of this project (a folder being moved is not a place it can go). */
  async function chooseFolder(options = {}){
    const skip = new Set(options.skip || []);
    const entries = [{ id:'', label:topLabel() }];
    const walk = (parentId, depth) => childFolders(parentId).forEach((folder) => {
      if (skip.has(folder.id)) return;
      entries.push({ id:folder.id, label:`${'   '.repeat(depth)}${folder.name}` });
      walk(folder.id, depth + 1);
    });
    walk('', 1);
    const choices = entries.filter((entry) => entry.id !== options.from).map((entry) => ({ label:entry.label, value:entry.id || '__top__' }));
    if (!choices.length) return null;
    const title = docsText('docs_folder_move_to', 'Move to');
    const picked = window.PlatformUI?.choose
      ? await window.PlatformUI.choose(docsText('docs_folder_move_where', 'Choose a folder.'), [...choices, { label:docsText('docs_trash_cancel', 'Cancel'), value:null }], { title })
      : null;
    if (picked === null || picked === undefined) return null;
    return picked === '__top__' ? '' : String(picked);
  }
  async function moveSelected(items = [], selection = {}){
    const keys = items.map(documentFromItem).map((doc) => docId(doc)).filter(Boolean);
    if (!keys.length) return;
    if (!childFolders('').length && !folders.current) {
      showToast(docsText('docs_folder_move', 'Move'), docsText('docs_folder_none', 'Make a folder first: New › Folder.'), false);
      return;
    }
    const to = await chooseFolder({ from:folders.current });
    if (to === null) return;
    if (await moveIntoFolder({ items:keys }, to)) selection.clearSelection?.();
    render();
  }
  async function moveFolderTo(id){
    const folder = folderById(id);
    if (!folder) return;
    const to = await chooseFolder({ from:folder.parent_id || '', skip:[id] });
    if (to === null) return;
    await moveIntoFolder({ folderIds:[id] }, to);
  }
  function closeFolderMenu(){
    folders.menu?.remove?.();
    folders.menu = null;
  }
  /** A small menu under a button: [{ id, label, icon, danger, run }]. */
  function openMenu(anchor, entries){
    closeFolderMenu();
    const root = resolveRoot();
    if (!root || !anchor) return;
    const menu = document.createElement('div');
    menu.className = 'fm-doc-menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = entries.map((entry, index) => `<button type="button" role="menuitem" class="fm-doc-menu-item${entry.danger ? ' danger' : ''}" data-doc-menu-item="${index}"><i class="fas ${escapeHtml(entry.icon)}"></i><span>${escapeHtml(entry.label)}</span></button>`).join('');
    root.appendChild(menu);
    const box = root.getBoundingClientRect(), at = anchor.getBoundingClientRect();
    const width = menu.offsetWidth || 180;
    const left = Math.max(8, Math.min(at.right - box.left - width, box.width - width - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${at.bottom - box.top + 6}px`;
    folders.menu = menu;
    menu.querySelectorAll('[data-doc-menu-item]').forEach((button) => button.addEventListener('click', (event) => {
      event.stopPropagation();
      const entry = entries[Number(button.dataset.docMenuItem)];
      closeFolderMenu();
      entry?.run?.();
    }));
    menu.querySelector('button')?.focus?.({ preventScroll:true });
    const away = (event) => {
      if (!folders.menu || folders.menu !== menu) return cleanup();
      if (event.type === 'keydown') {
        if (event.key !== 'Escape') return;
        // Escape closes the menu, not the project window around it.
        event.preventDefault();
        event.stopPropagation();
      } else if (menu.contains(event.target) || anchor.contains(event.target)) return;
      closeFolderMenu();
      cleanup();
    };
    const cleanup = () => {
      document.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', away, true);
    };
    setTimeout(() => {
      document.addEventListener('pointerdown', away, true);
      window.addEventListener('keydown', away, true);
    }, 0);
  }
  function folderMenu(id, anchor){
    openMenu(anchor, [
      { label:docsText('docs_folder_open', 'Open'), icon:'fa-folder-open', run:() => openFolder(id) },
      { label:docsText('docs_folder_rename_ok', 'Rename'), icon:'fa-pen', run:() => renameFolder(id) },
      { label:docsText('docs_folder_move_to_menu', 'Move to…'), icon:'fa-arrow-right-to-bracket', run:() => moveFolderTo(id) },
      { label:docsText('docs_folder_delete_ok', 'Delete'), icon:'fa-trash', danger:true, run:() => deleteFolder(id) }
    ]);
  }
  /** Above the gallery: where you are (Documents › Permits) with Back, and this folder's folders. */
  function foldersIntroHtml(){
    if (!foldersActive()) return '';
    const here = folderById(folders.current);
    const path = here ? folderPath(here.id) : [];
    const crumbs = here ? `<nav class="fm-doc-crumbs" aria-label="${escapeHtml(docsText('docs_folders_where', 'Folder'))}">
      <button type="button" class="fm-doc-crumb-back" data-doc-folder-open="${escapeHtml(here.parent_id || '')}" data-doc-drop="${escapeHtml(here.parent_id || '')}" aria-label="${escapeHtml(docsText('docs_folder_back', 'Back'))}" data-fm-tooltip="${escapeHtml(docsText('docs_folder_back', 'Back'))}"><i class="fas fa-arrow-left"></i></button>
      <ol>
        <li><button type="button" class="fm-doc-crumb" data-doc-folder-open="" data-doc-drop=""><i class="fas fa-folder-tree"></i><span>${escapeHtml(topLabel())}</span></button></li>
        ${path.map((folder, index) => index === path.length - 1
          ? `<li aria-current="page"><span class="fm-doc-crumb current"><i class="fas fa-folder-open"></i><span>${escapeHtml(folder.name)}</span></span><button type="button" class="fm-doc-crumb-more" data-doc-folder-menu="${escapeHtml(folder.id)}" aria-label="${escapeHtml(docsText('docs_folder_options', 'Folder options'))}"><i class="fas fa-ellipsis"></i></button></li>`
          : `<li><button type="button" class="fm-doc-crumb" data-doc-folder-open="${escapeHtml(folder.id)}" data-doc-drop="${escapeHtml(folder.id)}"><i class="fas fa-folder"></i><span>${escapeHtml(folder.name)}</span></button></li>`).join('')}
      </ol>
    </nav>` : '';
    const children = childFolders(folders.current);
    const fine = finePointer();
    const cards = children.length ? `<div class="fm-doc-folder-grid">${children.map((folder) => {
      const count = folderCount(folder.id);
      return `<div class="fm-doc-folder" role="button" tabindex="0" data-doc-folder-open="${escapeHtml(folder.id)}" data-doc-drop="${escapeHtml(folder.id)}" data-doc-folder="${escapeHtml(folder.id)}"${fine ? ' draggable="true"' : ''}>
        <i class="fas fa-folder fm-doc-folder-icon" aria-hidden="true"></i>
        <span class="fm-doc-folder-text"><strong>${escapeHtml(folder.name)}</strong><small>${escapeHtml(count === 1 ? docsText('docs_folder_count_one', '1 item') : docsText('docs_folder_count_many', '{count} items', { count }))}</small></span>
        <button type="button" class="fm-doc-folder-more" data-doc-folder-menu="${escapeHtml(folder.id)}" aria-label="${escapeHtml(docsText('docs_folder_options', 'Folder options'))}"><i class="fas fa-ellipsis-vertical"></i></button>
      </div>`;
    }).join('')}</div>` : '';
    return crumbs || cards ? `<div class="fm-doc-folders" data-doc-folders>${crumbs}${cards}</div>` : '';
  }
  function finePointer(){
    try { return window.matchMedia('(pointer:fine)').matches; } catch (error) { return true; }
  }
  /** Clicks, keys and drops on the folders above the gallery, bound once on each gallery drawn. */
  function bindFolders(gallery){
    if (!gallery || gallery.__fmDocFolders) return;
    gallery.__fmDocFolders = true;
    gallery.addEventListener('click', (event) => {
      const more = event.target.closest('[data-doc-folder-menu]');
      if (more && gallery.contains(more)) {
        event.preventDefault();
        event.stopPropagation();
        folderMenu(more.dataset.docFolderMenu, more);
        return;
      }
      const open = event.target.closest('[data-doc-folder-open]');
      if (open && gallery.contains(open)) {
        event.preventDefault();
        openFolder(open.dataset.docFolderOpen || '');
      }
    });
    gallery.addEventListener('keydown', (event) => {
      const card = event.target.closest?.('.fm-doc-folder[data-doc-folder]');
      if (!card || event.target !== card) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openFolder(card.dataset.docFolder); }
      else if (event.key === 'F2') { event.preventDefault(); renameFolder(card.dataset.docFolder); }
      else if (event.key === 'Delete') { event.preventDefault(); deleteFolder(card.dataset.docFolder); }
    });
    // A right click on a folder is its menu, as on a desktop.
    gallery.addEventListener('contextmenu', (event) => {
      const card = event.target.closest('.fm-doc-folder[data-doc-folder]');
      if (!card || !finePointer()) return;
      event.preventDefault();
      folderMenu(card.dataset.docFolder, card.querySelector('[data-doc-folder-menu]') || card);
    });
    gallery.addEventListener('dragstart', (event) => {
      const card = event.target.closest?.('.fm-doc-folder[data-doc-folder]');
      if (!card) return;
      folders.drag = { items:[], folderIds:[card.dataset.docFolder] };
      try { event.dataTransfer.setData('text/plain', card.querySelector('strong')?.textContent || ''); event.dataTransfer.effectAllowed = 'move'; } catch (error) { /* older browsers */ }
      card.classList.add('dragging');
    });
    const dropTarget = (event) => {
      const target = event.target.closest?.('[data-doc-drop]');
      if (!target || !gallery.contains(target) || !folders.drag) return null;
      const to = target.dataset.docDrop || '';
      // Never a folder into itself or a folder inside it.
      if (folders.drag.folderIds.some((id) => id === to || folderInside(to, id))) return null;
      return target;
    };
    const clearOver = () => gallery.querySelectorAll('.drop-over').forEach((el) => el.classList.remove('drop-over'));
    gallery.addEventListener('dragover', (event) => {
      const target = dropTarget(event);
      if (!target) return;
      event.preventDefault();
      try { event.dataTransfer.dropEffect = 'move'; } catch (error) { /* read-only in some browsers */ }
      if (!target.classList.contains('drop-over')) { clearOver(); target.classList.add('drop-over'); }
    });
    gallery.addEventListener('dragleave', (event) => {
      const target = event.target.closest?.('[data-doc-drop]');
      if (target && !target.contains(event.relatedTarget)) target.classList.remove('drop-over');
    });
    gallery.addEventListener('drop', (event) => {
      const target = dropTarget(event);
      clearOver();
      if (!target) return;
      event.preventDefault();
      const drag = folders.drag;
      folders.drag = null;
      moveIntoFolder(drag, target.dataset.docDrop || '');
    });
    gallery.addEventListener('dragend', () => {
      folders.drag = null;
      clearOver();
      gallery.querySelectorAll('.fm-doc-folder.dragging').forEach((el) => el.classList.remove('dragging'));
    });
  }
  /** A document tile picked up (a mouse; touch selects and uses Move): the ticked ones go with it when it is one of them. */
  function startDocumentDrag({ item, event, selectedItems = [] }){
    const own = docId(documentFromItem(item));
    if (!own) { event.preventDefault(); return; }
    const ids = selectedItems.some((entry) => entry.id === item.id)
      ? selectedItems.map((entry) => docId(documentFromItem(entry))).filter(Boolean)
      : [own];
    folders.drag = { items:ids, folderIds:[] };
    try {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', ids.length === 1 ? firstText(documentFromItem(item).title, own) : `${ids.length}`);
    } catch (error) { /* older browsers */ }
  }
  /** Something made here while a folder is open goes into that folder (New document, Upload, a scan). */
  function placeNew(keys = [], folderId = folders.current){
    const list = keys.filter(Boolean);
    if (!list.length || !folderId || !foldersActive() || !folderById(folderId)) return;
    foldersApi().move(orgId(), projectId(), { items:list, to:folderId })
      .then((result) => { adoptFolders(result); renderIfChanged(); })
      .catch((error) => console.warn('A new document could not be put in its folder', error));
  }
  // ------------------------------------------------- embedded document engine
  // The document engine (SmartDocs — apps/documents/project.js) is mounted
  // hidden inside this tab's panel. It supplies the engine document list, the
  // "New document" create wizard, and the full editor screen; this tab stays
  // the single browsing surface. When the platform.documents capability is off
  // the mount is denied and the tab silently behaves as the legacy Docs tab.
  function engineStatusLabel(status){
    const key = cleanText(status).toLowerCase();
    if (!key) return '';
    return key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
  /** Signed, Paid, Completed (both), else the delivery status: the same rule
   *  the document screen uses (FMDocModel.documentProgress). */
  function engineProgress(record = {}){
    return cleanText(window.FMDocModel?.documentProgress?.(record) || record.status).toLowerCase();
  }
  // ------------------------------------------------ what a tile says
  // A tile shows what a document amounts to in one shape, whatever its kind:
  //   { status, amountCents, facts: [] }
  // Each kind declares how to read that shape from its own record. To give a
  // new kind of document a status or a value on its tile, add an entry here;
  // the tile itself never special-cases a type. ctx is what the gallery knows
  // beside the documents: this tab's state, or another surface's (mountDocumentGallery).
  const TILE_STATUS_LABELS = { in_progress:'In progress', needs_review:'Needs review', partially_paid:'Partly paid', pending_review:'To review' };
  const TILE_STATUS_TONES = {
    draft:'muted', issued:'info', sent:'info', open:'info', viewed:'warn', in_progress:'warn', partially_paid:'warn', needs_review:'warn', pending_review:'warn',
    signed:'good', paid:'good', completed:'good', applied:'good', declined:'bad', expired:'bad', void:'bad', overdue:'bad'
  };
  // GP-294: a work order made from the measurements drives the Operations lists (metadata.drives, set by
  // operations.measurements.ensure). Its tile says which: "Drives: Materials, Labor, Equipment".
  function drivesText(record = {}){
    const drives = Array.isArray(record?.metadata?.drives) ? record.metadata.drives : [];
    const order = ['material', 'labor', 'equipment'], T = (key, text, vars) => globalThis.PlatformLanguage?.text("docs", key, text, vars) ?? text;
    const names = { material: T('m_691187e28aba8e', 'Materials'), labor: T('m_7acfa5ed3b7739', 'Labor'), equipment: T('m_2813f320a63b94', 'Equipment') };
    const kinds = [...new Set(drives.map((entry) => entry?.kind === 'material_set' ? 'material' : cleanText(entry?.resource_type) || 'material'))]
      .sort((a, b) => (order.indexOf(a) + 1 || 9) - (order.indexOf(b) + 1 || 9));
    if (!kinds.length) return '';
    const lists = kinds.map((kind) => names[kind] || cleanText(drives.find((entry) => cleanText(entry?.resource_type) === kind)?.title) || kind).join(', ');
    return T('m_2ad63b8358bed2', `Drives: ${lists}`, { lists });
  }
  function agenticInProgress(record){
    const agentic = record?.agentic;
    return !!(agentic && typeof agentic === 'object' && agentic.done === false && cleanText(agentic.flow_id));
  }
  const TILE_SUMMARIES = [
    {
      // Documents from the document engine: proposals, contracts, change
      // orders, invoices and anything else built from a template. The server
      // attaches summary (status, total, paid, dates) to each one.
      kind: 'document',
      matches: (doc) => doc.engine_document === true,
      read: (doc, ctx) => {
        // An invoice's document says what the invoice in Money says now (paid, partly paid, due), not what it was
        // when it was issued; its Money entry is not shown beside it (galleryEntries).
        const invoice = moneyInvoiceFor(doc, ctx);
        if (invoice) {
          const total = Number(invoice.total_cents || 0), due = Number(invoice.balance_due_cents || 0);
          return { status: cleanText(invoice.status).toLowerCase(), amountCents: total || null, facts: [due > 0 ? `${moneyText(due)} due` : (total > 0 ? 'Paid in full' : '')] };
        }
        const summary = doc.__engineDoc && typeof doc.__engineDoc.summary === 'object' && doc.__engineDoc.summary ? doc.__engineDoc.summary : {};
        const status = cleanText(summary.status || doc.status).toLowerCase();
        const milestone = summary.signed_at ? ['Signed', summary.signed_at]
          : summary.first_viewed_at ? ['Viewed', summary.first_viewed_at]
          : summary.sent_at ? ['Sent', summary.sent_at] : null;
        return {
          status,
          // An agentic flow (Generate proposal, GP-331) still at work on it: the tile says "In progress" with a
          // spinner until the flow's work is done (the server's documentAgenticFlow, GP-372). Opening it opens the flow.
          agentic: agenticInProgress(doc.__engineDoc),
          amountCents: summary.total_cents,
          facts: [
            milestone ? `${milestone[0]} ${shortDate(milestone[1])}` : '',
            Number(summary.paid_cents) > 0 ? `Paid ${moneyText(summary.paid_cents)}` : '',
            drivesText(doc.__engineDoc)
          ]
        };
      }
    },
    {
      // Invoices from Money.
      kind: 'invoice',
      matches: (doc) => cleanText(doc.metadata?.source) === 'payments_invoice',
      read: (doc) => {
        const meta = doc.metadata || {};
        const total = Number(meta.total_cents || 0);
        const due = Number(meta.balance_due_cents || 0);
        return {
          status: cleanText(meta.status).toLowerCase(),
          amountCents: total || null,
          facts: [due > 0 ? `${moneyText(due)} due` : (total > 0 ? 'Paid in full' : '')]
        };
      }
    },
    {
      // Measurement reports lead with what they measured: the project's
      // published measurements (FirstMeasure report or an import).
      kind: 'report',
      matches: (doc) => /report/.test(docType(doc)) && docType(doc) !== 'weather_report',
      read: (doc, ctx) => {
        const measured = ctx.measurements || {};
        const squares = Number(measured.roofSquares);
        const area = Number(measured.roofArea);
        const date = tileDate(doc);
        if (!(squares > 0) && !(area > 0)) return date ? { facts: [date] } : null;
        const round = (value) => (Math.round(value * 10) / 10).toLocaleString();
        return {
          primary: squares > 0 ? `${round(squares)} squares` : `${Math.round(area).toLocaleString()} sq ft`,
          facts: [date]
        };
      }
    },
    {
      // Expense receipts: the amount and date read from the receipt.
      kind: 'receipt',
      matches: (doc) => isReceiptDoc(doc),
      read: (doc, ctx) => {
        const receipt = ctx.receiptsById?.get?.(firstText(doc.receipt_id, doc.metadata?.receipt_id));
        if (!receipt) return null;
        const total = Number(receipt.total_cents ?? receipt.effective?.total_cents);
        const date = firstText(receipt.purchase_date, receipt.effective?.purchase_date);
        return {
          status: cleanText(receipt.status).toLowerCase(),
          amountCents: Number.isFinite(total) && total > 0 ? total : null,
          facts: [date ? shortDate(date) : '']
        };
      }
    }
  ];
  /** The Money invoice an engine document was made from (payments' `doc_invoice_<id>`), when it is loaded. */
  function moneyInvoiceFor(doc = {}, ctx = state){
    const id = cleanText(doc.__engineDoc?.metadata?.source_invoice_id);
    return id ? (Array.isArray(ctx?.invoices) ? ctx.invoices : []).find((invoice) => cleanText(invoice?.id) === id) || null : null;
  }
  function tileSummary(doc = {}, ctx = state){
    const spec = TILE_SUMMARIES.find((entry) => entry.matches(doc));
    if (!spec) return null;
    let read = null;
    try { read = spec.read(doc, ctx); } catch (error) { read = null; }
    if (!read) return null;
    const status = cleanText(read.status).toLowerCase();
    const cents = Number(read.amountCents);
    const primary = cleanText(read.primary);
    const agentic = read.agentic === true;
    return {
      kind: spec.kind,
      status,
      agentic,
      statusLabel: agentic ? docsText('docs_agentic_in_progress', 'In progress') : status ? (TILE_STATUS_LABELS[status] || engineStatusLabel(status)) : '',
      tone: TILE_STATUS_TONES[status] || 'muted',
      amount: primary || (read.amountCents !== null && read.amountCents !== undefined && Number.isFinite(cents) ? moneyText(cents) : ''),
      facts: (Array.isArray(read.facts) ? read.facts : []).map(cleanText).filter(Boolean)
    };
  }
  function moneyText(cents){
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format((Number(cents) || 0) / 100);
  }
  function shortDate(value){
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return cleanText(value);
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
  }
  /** The date a tile shows: when the document was made, uploaded or produced. */
  function tileDate(doc = {}){
    const value = firstText(doc.uploaded_at, doc.created_at, doc.metadata?.uploaded_at, doc.metadata?.created_at, doc.updated_at);
    return value ? shortDate(value) : '';
  }

  function engineDocEntry(record = {}, index = 0){
    const type = docType(record);
    const meta = typeMeta(type);
    const status = engineProgress(record);
    const uploaded = cleanText(record.source).toLowerCase() === 'uploaded';
    return normalizeDoc({
      id: `engine:${firstText(record.id, index + 1)}`,
      engine_document: true,
      engine_open: (uploaded || type === 'receipt') ? 'preview' : 'editor',
      document_type: type,
      title: firstText(record.title, meta.label),
      label: firstText(record.title, meta.label),
      status,
      status_label: TILE_STATUS_LABELS[status] || engineStatusLabel(status),
      special: true,
      interactive: true,
      created_at: firstText(record.created_at),
      updated_at: firstText(record.updated_at, record.created_at),
      uploaded_at: firstText(record.updated_at, record.created_at),
      metadata: { source: 'document_engine', engine_status: status },
      __engineDoc: record
    }, index);
  }
  function syncEngineEntries(records){
    state.engineEntries = (Array.isArray(records) ? records : [])
      .map((record) => (record && typeof record === 'object' ? record : null))
      .filter(Boolean)
      .filter((record) => cleanText(record.status).toLowerCase() !== 'void')
      .map(engineDocEntry);
  }
  function openEngineDoc(entry = {}){
    const api = state.engineApi;
    const record = entry.__engineDoc;
    if (!api || !record) return;
    if (entry.engine_open === 'preview') api.openPreview(record);
    else api.openDocument(record);
  }
  function engineHostVisible(visible){
    const host = state.engineHost;
    if (!host) return;
    host.hidden = !visible;
    host.style.display = visible ? 'block' : 'none';
  }
  function removeCreateHost(){
    state.createHost?.remove();
    state.createHost = null;
  }
  // New shows wherever documents can be made, before the engine is mounted
  // too: a new project has no engine until it is saved (FM-580).
  function canCreateDocuments(){
    if (state.engineApi) return true;
    if (state.engineDenied || !runtime?.mount) return false;
    const caps = (window.Portal?.capabilities || window.PlatformAPI?.capabilities)?.current?.();
    return caps?.effective_by_key?.['platform.documents'] === true;
  }
  /** New: a new project is saved first, like the first upload (FM-374), then the engine's create dialog opens. */
  async function startNewDocument(options = {}){
    if (!projectId()) await Promise.resolve(callHost('ensureProject') ?? window.ensureActiveProject?.()).catch((error) => console.warn('Project could not be saved before creating a document.', error));
    if (!projectId()) {
      showToast((globalThis.PlatformLanguage?.text("docs","m_4e93753901b18e","New document") ?? "New document"), (globalThis.PlatformLanguage?.text("docs","m_ccbdf9fdec6e32","Save the project before creating a document.") ?? "Save the project before creating a document."), false);
      return;
    }
    // A new project gets its id only here (ensureProject), so the tab drew without its folders: read them now, so
    // the sheet offers Folder the first time too (GP-291).
    if (foldersEnabled() && !foldersActive()) {
      await loadFolders();
      if (foldersActive() && !state.viewerOpen) renderIfChanged();
    }
    if (foldersActive()) options = { ...options, onCreateFolder:() => createFolder() };
    try { await ensureEngine(); } catch (error) { /* denied or unavailable */ }
    if (!state.engineApi) {
      showToast((globalThis.PlatformLanguage?.text("docs","m_4e93753901b18e","New document") ?? "New document"), (globalThis.PlatformLanguage?.text("docs","m_cb90160bd8fd49","Documents could not be opened. Try again.") ?? "Documents could not be opened. Try again."), false);
      return;
    }
    state.engineApi.openCreateModal({}, options);
  }
  function destroyEngine(){
    try { state.engineHandle?.destroy?.(); } catch (error) { console.warn('Docs engine destroy failed', error); }
    removeCreateHost();
    state.engineHost?.remove();
    state.engineHost = null;
    state.engineHandle = null;
    state.engineApi = null;
    state.enginePromise = null;
    state.engineProjectId = '';
    state.engineEntries = [];
  }
  function ensureEngine(options = {}){
    if (!runtime?.mount || state.engineDenied) return state.enginePromise;
    const pid = projectId();
    // Standalone mode (doc-first flows): mount the engine with no project so
    // documents can be created org-scoped and attached to a project later.
    // Only hosts that explicitly ask get it — a plain new-project Docs tab
    // keeps its legacy no-engine behavior until the project exists.
    const standalone = !pid && options.standalone === true;
    if ((!pid && !standalone) || !orgId()) return null;
    const engineKey = pid || '__standalone__';
    if (state.engineProjectId && state.engineProjectId !== engineKey) destroyEngine();
    if (state.enginePromise) return state.enginePromise;
    const wrap = resolveRoot();
    if (!wrap) return null;
    const host = document.createElement('div');
    host.dataset.docsEngineHost = '';
    host.hidden = true;
    host.style.cssText = 'position:absolute;inset:0;z-index:40;background:#fff;display:none;overflow:hidden;';
    wrap.appendChild(host);
    state.engineHost = host;
    state.engineProjectId = engineKey;
    state.enginePromise = runtime.mount(host, 'project.documents', {
      surface: 'project_modal',
      chrome: 'project_modal',
      orgId: orgId(),
      // Standalone: an empty project object satisfies requiresContext while
      // keeping projectId blank so the engine creates org-scoped documents.
      project: pid ? project() : {},
      projectId: pid,
      // The project window's host: what the engine asks of the project (its report order; ordering measurements, GP-19).
      host: pid ? state.host || undefined : undefined,
      active: state.active,
      params: {
        embed: {
          enabled: true,
          onReady: (api) => { state.engineApi = api; render(); },
          onDocsChanged: (docs) => {
            syncEngineEntries(docs);
            if (!state.viewerOpen) renderIfChanged();
          },
          // A document New makes while a folder is open goes into it (GP-272).
          onDocumentCreated: (doc) => { if (doc?.id) placeNew([`engine:${doc.id}`]); },
          onDocScreen: () => engineHostVisible(true),
          onListView: () => engineHostVisible(false)
        }
      }
    }).then((handle) => {
      if (handle?.denied) {
        // Only latch the denial once capability state has actually resolved —
        // capability-gated mounts fail closed during startup, and we retry on
        // the next activation / fm:app-flags:updated otherwise.
        const capsLoaded = !!(window.Portal?.capabilities?.current?.()?.definitions_by_key);
        if (capsLoaded && (handle.reasons || []).includes('capability')) state.engineDenied = true;
        destroyEngine();
        return null;
      }
      state.engineHandle = handle;
      return handle;
    }).catch((error) => {
      console.warn('Docs tab could not mount the document engine', error);
      destroyEngine();
      return null;
    });
    return state.enginePromise;
  }

  function invoiceDocument(invoice = {}, index = 0){
    const id = firstText(invoice.id, `invoice_${index + 1}`);
    const pdfUrl = window.PaymentsAPI?.invoices?.pdfUrl?.(orgId(), id) || '';
    return normalizeDoc({
      id:`invoice:${id}`,
      invoice_id:id,
      title:firstText(invoice.invoice_number, invoice.title, `Invoice ${index + 1}`),
      label:firstText(invoice.invoice_number, invoice.title, 'Invoice'),
      document_type:'invoice',
      type_label:'Invoice',
      icon:'fa-file-invoice-dollar',
      color:'#175cd3',
      url:pdfUrl,
      content_type:'application/pdf',
      file_name:`${firstText(invoice.invoice_number, 'invoice')}.pdf`,
      created_at:firstText(invoice.created_at, invoice.issue_date),
      updated_at:firstText(invoice.updated_at, invoice.created_at, invoice.issue_date),
      special:true,
      interactive:!!pdfUrl,
      can_markup:false,
      metadata:{
        source:'payments_invoice',
        invoice_id:id,
        status:firstText(invoice.status),
        total_cents:Number(invoice.total_cents || 0),
        balance_due_cents:Number(invoice.balance_due_cents || 0)
      }
    }, index);
  }
  function mergeInvoiceDocuments(documents = [], invoices = []){
    const known = new Set((Array.isArray(documents) ? documents : []).map((doc) => firstText(doc.invoice_id, doc.metadata?.invoice_id, docType(doc) === 'invoice' ? docId(doc) : '')).filter(Boolean));
    return normalizeList([
      ...(Array.isArray(documents) ? documents : []),
      ...(Array.isArray(invoices) ? invoices : []).filter((invoice) => !known.has(firstText(invoice.id))).map(invoiceDocument)
    ]);
  }
  function normalizeList(list = []){
    const seen = new Set();
    return (Array.isArray(list) ? list : [])
      .map(normalizeDoc)
      .filter((doc) => {
        const id = docId(doc);
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
  }
  function uploadedProjectDocs(){
    return normalizeList(project()?.documents || []);
  }
  function requiredPlaceholders(){
    const existingTypes = new Set(state.docs.map((doc) => cleanText(doc.required_key || doc.document_type || doc.type).toLowerCase()));
    return (Array.isArray(state.requiredDocs) ? state.requiredDocs : [])
      .filter((entry) => entry?.enabled !== false)
      .filter((entry) => !existingTypes.has(cleanText(entry.key || entry.id || entry.document_type).toLowerCase()))
      .map((entry, index) => normalizeDoc({
        id: `required_${firstText(entry.key, entry.id, index + 1)}`,
        title: firstText(entry.label, entry.name, 'Required Document'),
        document_type: firstText(entry.document_type, entry.type, 'required'),
        required_key: firstText(entry.key, entry.id),
        required: true,
        interactive: false,
        special: true,
        metadata: { source: 'document_settings' }
      }));
  }
  function setProjectUploadedDocs(uploaded){
    const p = project();
    if (!p) return;
    p.documents = normalizeList(uploaded);
    callHost('setProject', p);
  }
  async function loadRequiredDocs(){
    if (!window.PlatformAPI?.branchModules?.get || !orgId()) return [];
    try {
      const result = await window.PlatformAPI.branchModules.get(orgId(), branchId(), SETTINGS_MODULE_ID);
      const data = result?.module?.data || result?.data || {};
      state.requiredDocs = Array.isArray(data.required_documents) ? data.required_documents : [];
    } catch (error) {
      if (Number(error?.status || 0) !== 404) console.warn('Unable to load document settings', error);
      state.requiredDocs = [];
    }
    return state.requiredDocs;
  }
  async function loadDocs(options = {}){
    if (!state.active && options.force !== true) return;
    if (state.loadPromise && options.force !== true) return state.loadPromise;
    state.loadPromise = loadDocsOnce(options);
    try { return await state.loadPromise; }
    finally { state.loadPromise = null; }
  }
  async function loadDocsOnce(options = {}){
    const oid = orgId();
    const pid = projectId();
    if (state.loadedForProjectId && state.loadedForProjectId !== pid) {
      state.visibleDocumentCategories = new Set(DOCUMENT_CATEGORIES.map((category) => category.id));
      state.categoryMenuOpen = false;
      state.reportAssets = null;
    }
    state.loading = true;
    render();
    ensureEngine();
    await Promise.all([loadRequiredDocs(), loadFolders()]);
    try {
      if (!oid || !pid || !window.PlatformAPI?.projectDocuments?.list) throw new Error('Project documents API is unavailable.');
      const [result, invoiceResult, receiptResult] = await Promise.all([
        // Legacy uploaded documents have their own access gate. A failure here
        // must not discard independently authorized reports, invoices or receipts.
        window.PlatformAPI.projectDocuments.list(oid, pid).catch((error) => {
          if (options.quiet !== true) console.warn('Unable to load legacy project documents', error);
          return { documents:uploadedProjectDocs(), uploaded_documents:uploadedProjectDocs() };
        }),
        window.PaymentsAPI?.invoices?.list
          ? window.PaymentsAPI.invoices.list(oid, pid).catch((error) => {
            console.warn('Unable to load project invoices for Docs', error);
            return { invoices:[] };
          })
          : Promise.resolve({ invoices:[] }),
        // Receipt tiles show the receipt's amount and date.
        window.PaymentsAPI?.receipts?.list
          ? window.PaymentsAPI.receipts.list(oid, pid).catch(() => ({ receipts:[] }))
          : Promise.resolve({ receipts:[] }),
        // Report tiles show the project's measurements.
        window.PlatformAPI?.publication?.measurements
          ? window.PlatformAPI.publication.measurements(oid, pid).catch(() => null)
          : Promise.resolve(null),
        Promise.resolve(callHost('loadReportDocumentAssets')).catch((error) => {
          console.warn('Unable to load report documents',error);
          return {};
        })
      ]).then((results) => {
        const measured = {};
        Object.entries(Object(Object(results[3]?.value).measurements)).forEach(([key, entry]) => {
          const value = Number(entry && typeof entry === 'object' ? entry.value : entry);
          if (Number.isFinite(value)) measured[key] = value;
        });
        state.measurements = measured;
        state.reportAssets = results[4] || null;
        return results;
      });
      state.receiptsById = new Map((Array.isArray(receiptResult?.receipts) ? receiptResult.receipts : []).map((receipt) => [cleanText(receipt.id), receipt]));
      state.uploadedDocs = normalizeList(result.uploaded_documents || []);
      state.invoices = Array.isArray(invoiceResult?.invoices) ? invoiceResult.invoices : [];
      setProjectUploadedDocs(state.uploadedDocs);
      state.docs = mergeInvoiceDocuments(result.documents || [], state.invoices);
      state.loadedForProjectId = pid;
    } catch (error) {
      if (options.quiet !== true) console.warn('Unable to load project documents', error);
      state.uploadedDocs = uploadedProjectDocs();
      state.invoices = [];
      state.docs = normalizeList([...state.uploadedDocs]);
    } finally {
      state.docs = normalizeList([...state.docs, ...requiredPlaceholders()]);
      state.loading = false;
      applyDocumentRoute();
      render();
    }
  }

  function injectStyles(){
    util.injectCSS?.('project_docs_tab', `
      .fm-docs-wrap{position:relative;height:100%;min-height:0;background:#f8fafc;border-radius:0;padding:18px;box-sizing:border-box;display:flex;flex-direction:column;color:#111827;overflow:hidden}
      .fm-docs-wrap.shared-media{padding:18px;background:#f8fafc}
      .fm-docs-gallery{flex:1 1 auto;min-height:0}.fm-docs-gallery>.pf-wrap{height:100%;min-height:0}
      .fm-docs-gallery [data-photo-feed-dynamic]{min-height:0;flex:1;display:flex;flex-direction:column}
      .fm-docs-gallery .pf-wrap{max-width:none}
      .fm-doc-requirements{flex:0 0 auto;margin:0 0 12px;padding:11px 12px;border:1px solid #fecaca;border-radius:8px;background:#fff7f7;display:flex;align-items:center;gap:10px;overflow-x:auto}
      .fm-doc-requirements>i{color:#b42318}.fm-doc-requirements>strong{font-size:11px;white-space:nowrap}.fm-doc-requirement{border:1px solid #fecaca;border-radius:999px;background:#fff;color:#991b1b;padding:5px 8px;font-size:10px;font-weight:1000;white-space:nowrap}
      .fm-doc-filter-menu{position:absolute;z-index:30;right:18px;top:66px;width:min(430px,calc(100% - 36px));max-height:min(620px,calc(100% - 84px));overflow:auto;border:1px solid #e4e7ec;border-radius:16px;background:#fff;box-shadow:0 24px 70px rgba(15,23,42,.22);padding:8px}
      .fm-doc-filter-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 10px 12px}.fm-doc-filter-head strong{display:block;font-size:15px;color:#101828}.fm-doc-filter-head span{display:block;margin-top:2px;color:#667085;font-size:12px}.fm-doc-filter-head button{width:32px;height:32px;border:0;border-radius:9px;background:#f2f4f7;color:#475467;cursor:pointer}
      .fm-doc-filter-section{padding:12px 10px;border-top:1px solid #f2f4f7}.fm-doc-filter-section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:9px}.fm-doc-filter-section-head>span{display:flex;align-items:center;gap:7px;color:#344054}.fm-doc-filter-section-head>span>i{width:20px;color:#667085;text-align:center}.fm-doc-filter-section-head strong{font-size:12px}.fm-doc-filter-section-head em{font-size:10px;color:#98a2b3;font-style:normal;font-weight:900}.fm-doc-filter-section-head button{border:0;background:transparent;color:var(--primary-readable,var(--primary,#d93025));font-size:11px;font-weight:1000;cursor:pointer;padding:4px}
      .fm-doc-filter-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}.fm-doc-filter-option{min-width:0;height:38px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;color:#475467;padding:0 9px;display:grid;grid-template-columns:18px 18px minmax(0,1fr) auto;align-items:center;gap:7px;text-align:left;font:inherit;font-size:11px;font-weight:900;cursor:pointer}.fm-doc-filter-option:hover{background:#f8fafc}.fm-doc-filter-option.active{border-color:rgba(var(--primary-rgb,217,48,37),.28);background:rgba(var(--primary-rgb,217,48,37),.06);color:#101828}.fm-doc-filter-check{width:16px;height:16px;border:1px solid #d0d5dd;border-radius:5px;background:#fff;display:flex;align-items:center;justify-content:center}.fm-doc-filter-check i{font-size:8px;opacity:0;color:#fff}.fm-doc-filter-option.active .fm-doc-filter-check{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}.fm-doc-filter-option.active .fm-doc-filter-check i{opacity:1}.fm-doc-filter-count{color:#98a2b3;font-size:9px}.fm-doc-filter-option.active .fm-doc-filter-count{color:inherit}
      @media(max-width:700px){.fm-doc-filter-menu{left:12px;right:12px;top:62px;width:auto;max-height:calc(100% - 74px)}.fm-doc-filter-options{grid-template-columns:1fr}}
      .fm-docs-gallery [data-gallery-toolbar-action="new_document"]{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fm-docs-gallery [data-gallery-toolbar-action="new_document"]:hover{filter:brightness(.95)}
      .pf-thumb.fm-document-tile{background:#eef2f6}
      .pf-thumb.fm-document-tile.loaded::before{display:none}
      /* Document tiles: one card for every kind. Each tile is a size container,
         so the card rearranges with the tile's own width in every density. */
      .fm-docs-gallery .pf-thumb{container-type:inline-size;isolation:isolate}
      .fm-doc-card{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:flex-end;overflow:hidden;padding:36px 12px 11px;background:linear-gradient(165deg,#fff 0%,color-mix(in srgb,var(--doc-color,#64748b) 8%,#f8fafc) 100%);text-align:left}
      .fm-doc-card-mark{position:absolute;right:9%;top:20%;font-size:clamp(30px,34cqw,96px);color:var(--doc-color,#64748b);opacity:1;pointer-events:none}
      .pf-thumb:hover .fm-doc-card-mark{opacity:1}
      .fm-doc-symbol{position:relative;display:inline-block;line-height:1}
      .fm-doc-symbol-badge{position:absolute;right:-.3em;top:-.2em;font-size:.36em;background:#f8fafc;border-radius:50%;padding:.2em;box-shadow:0 0 0 .08em #f8fafc}
      .fm-doc-card-body{position:relative;display:flex;flex-direction:column;gap:2px;min-width:0}
      .fm-doc-card-title{overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;color:#101828;font-size:clamp(11px,6.4cqw,14px);font-weight:800;line-height:1.28}
      .fm-doc-card-primary{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:#101828;font-size:clamp(14px,10cqw,23px);font-weight:900;letter-spacing:-.015em;line-height:1.15}
      .fm-doc-card-facts{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:#667085;font-size:clamp(9.5px,5.2cqw,11.5px);font-weight:700;line-height:1.35}
      .fm-doc-badges{position:absolute;left:7px;right:7px;top:7px;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:5px;pointer-events:none}
      .fm-doc-type-badge,.fm-doc-status-badge{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:999px;padding:4px 7px;font-size:9.5px;font-weight:1000;line-height:1.1}
      .fm-doc-type-badge{flex:0 1 auto;background:rgba(255,255,255,.94);color:var(--doc-color,#475467);border:1px solid color-mix(in srgb,var(--doc-color,#64748b) 24%,transparent)}
      .fm-doc-status-badge{flex:0 0 auto;margin-left:auto;background:#eef0f5;color:#5a6382;letter-spacing:.03em;text-transform:uppercase;box-shadow:0 1px 2px rgba(16,24,40,.08)}
      .fm-doc-status-badge.tone-info{background:#eef4ff;color:#3538cd}
      .fm-doc-status-badge.tone-warn{background:#fdf3d7;color:#8a6400}
      .fm-doc-status-badge.tone-good{background:#d7f5e3;color:#0c5f36}
      .fm-doc-status-badge.tone-bad{background:#fee4e2;color:#b42318}
      .fm-doc-amount-pill{position:absolute;left:7px;bottom:7px;z-index:2;border-radius:999px;padding:4px 8px;background:rgba(16,24,40,.78);color:#fff;font-size:11px;font-weight:900}
      /* The card already says what the hover caption would. */
      .fm-docs-gallery .pf-wrap:not([data-density="list"]) .pf-thumb:has(>.fm-doc-card) .pf-thumb-meta{display:none}
      /* Narrow tiles (compact): the status speaks for the type, details drop. */
      @container (max-width: 170px){
        .fm-doc-badges .fm-doc-status-badge ~ *,.fm-doc-badges:has(>.fm-doc-status-badge) .fm-doc-type-badge{display:none}
        .fm-doc-card{padding:30px 9px 9px}
        .fm-doc-card-title{-webkit-line-clamp:2}
      }
      @container (max-width: 130px){
        .fm-doc-badges{left:5px;right:5px;top:5px}
        .fm-doc-type-badge,.fm-doc-status-badge{padding:3px 5px;font-size:8px}
        .fm-doc-card{padding:24px 7px 7px}
        .fm-doc-card-facts{display:none}
        .fm-doc-card-primary{font-size:13px}
        .fm-doc-card-title{font-size:10.5px;line-height:1.22}
        .fm-doc-card-mark{top:auto;bottom:34%;right:50%;transform:translateX(50%);font-size:34px}
      }
      /* List: a row with the icon on the left, text beside it, status on the right. */
      .fm-docs-gallery .pf-wrap[data-density="list"] .pf-grid{grid-template-columns:1fr!important}
      .fm-docs-gallery .pf-wrap[data-density="list"] .pf-thumb{height:68px;aspect-ratio:auto}
      .fm-docs-gallery .pf-wrap[data-density="list"] .pf-thumb>img{width:68px;height:68px;object-fit:cover}
      .fm-docs-gallery .pf-wrap[data-density="list"] .fm-doc-card{right:auto;width:68px;padding:0;align-items:center;justify-content:center;background:color-mix(in srgb,var(--doc-color,#64748b) 9%,#f8fafc)}
      .fm-docs-gallery .pf-wrap[data-density="list"] .fm-doc-card-body{display:none}
      .fm-docs-gallery .pf-wrap[data-density="list"] .fm-doc-card-mark{position:static;transform:none;font-size:24px;opacity:1}
      .fm-docs-gallery .pf-wrap[data-density="list"] .fm-doc-badges{left:78px;right:10px;top:9px}
      .fm-docs-gallery .pf-wrap[data-density="list"] .fm-doc-amount-pill{display:none}
      .fm-docs-gallery .pf-wrap[data-density="list"] .pf-thumb-meta{left:68px;top:0;bottom:0;padding:30px 10px 6px;background:#fff;color:#344054;opacity:1}
      .fm-docs-gallery .pf-wrap[data-density="loose"] .pf-grid{grid-template-columns:repeat(auto-fill,minmax(185px,1fr))}
      .fm-docs-gallery .fm-doc-card{padding:0;background:#fff;justify-content:flex-start}
      .fm-doc-preview{position:relative;display:block;flex:1;min-height:0;overflow:hidden;background:#edf0f4;pointer-events:none}
      .fm-doc-preview>img,.fm-doc-preview>canvas{position:absolute;top:0;left:0;width:100%;height:auto;min-height:100%;object-fit:cover;object-position:top center;background:#fff}
      .fm-docs-gallery .fm-doc-card-mark{top:50%;left:50%;right:auto;bottom:auto;transform:translate(-50%,-50%);font-size:clamp(28px,30cqw,70px);opacity:1}
      .fm-docs-gallery .fm-doc-card-body{flex:none;height:54px;box-sizing:border-box;padding:8px 9px;background:#fff;border-top:1px solid #e4e7ec;display:grid;grid-template-columns:20px minmax(0,1fr);grid-template-rows:18px 14px;gap:3px 8px;align-content:center}
      .fm-doc-badges .fm-doc-type-badge{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fm-doc-badges .fm-doc-status-badge{background:#667085;border-color:#667085;color:#fff}
      /* An agentic flow still at work on the document (GP-372): the organization's colour and a turning ring. */
      .fm-doc-badges .fm-doc-status-badge.fm-doc-agentic-badge{display:inline-flex;align-items:center;gap:5px;background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fm-doc-agentic-spin{flex:none;width:.95em;height:.95em;box-sizing:border-box;border-radius:50%;border:2px solid rgba(var(--on-primary-rgb,255,255,255),.38);border-top-color:var(--on-primary,#fff);animation:fm-doc-agentic-spin .9s linear infinite}
      @keyframes fm-doc-agentic-spin{to{transform:rotate(360deg)}}
      @media (prefers-reduced-motion: reduce){.fm-doc-agentic-spin{animation:none;border-top-color:rgba(var(--on-primary-rgb,255,255,255),.38);border-right-color:var(--on-primary,#fff)}}
      .fm-doc-detail-pills{position:absolute;bottom:61px;left:6px;right:6px;display:flex;flex-wrap:wrap;gap:4px;pointer-events:none;max-height:48px;overflow:hidden}
      .fm-doc-detail-pills>span{border-radius:999px;padding:3px 7px;background:#667085;border:1px solid #667085;color:#fff;font-size:10px;font-weight:800;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
      .fm-docs-gallery .pf-wrap[data-density="list"] .fm-doc-detail-pills{display:none}
      .fm-doc-card-heading{display:contents}
      .fm-doc-title-icon{flex:none;color:var(--doc-color,#64748b);font-size:15px;width:20px;text-align:center;grid-column:1;grid-row:1 / 3;align-self:center}
      .fm-doc-card-heading .fm-doc-card-title{display:block;grid-column:2;grid-row:1;min-width:0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fm-docs-gallery .fm-doc-card-primary{font-size:14px;margin-left:28px}
      .fm-docs-gallery .fm-doc-card-facts{margin-left:0;font-size:10px;grid-column:2;grid-row:2;display:block}
      .fm-docs-gallery .fm-doc-badges{top:5px;left:5px;right:5px}
      .fm-doc-page-stage{position:absolute;top:0;left:0;pointer-events:none;background:#fff;overflow:hidden}
      .fm-doc-preview.has-preview>.fm-doc-card-mark{display:none}
      .fm-docs-gallery .pf-wrap[data-density="list"] .fm-doc-preview{width:68px;height:68px;flex:none}
      .fm-docs-gallery .pf-wrap[data-density="list"] .fm-doc-card-mark{position:absolute;transform:translate(-50%,-50%);font-size:24px}
      /* Toolbar: the search narrows first, then labels give way to icons, and
         only on a phone-width panel does it take its own row. */
      .fm-docs-gallery{container:fm-docs / inline-size}
      .fm-docs-gallery .pf-toolbar{flex-wrap:nowrap;gap:12px}
      .fm-docs-gallery .pf-title{flex:none;min-width:0}
      .fm-docs-gallery .pf-title strong{white-space:nowrap}
      .fm-docs-gallery .pf-tools{flex:1 1 auto;min-width:0;display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:nowrap}
      .fm-docs-gallery .pf-search{flex:1 1 220px;width:auto;min-width:120px;max-width:380px}
      .fm-docs-gallery .pf-toolbar-action,.fm-docs-gallery .pf-upload{flex:none;white-space:nowrap}
      @container fm-docs (max-width: 1060px){
        .fm-docs-gallery .pf-toolbar-action:not([data-gallery-toolbar-action="new_document"]) span{display:none}
        .fm-docs-gallery .pf-toolbar-action:not([data-gallery-toolbar-action="new_document"]){padding:0 11px}
        .fm-docs-gallery .pf-upload{font-size:0;gap:0;padding:0 12px}
        .fm-docs-gallery .pf-upload i{font-size:13px}
      }
      @container fm-docs (max-width: 640px){
        .fm-docs-gallery .pf-toolbar{flex-wrap:wrap}
        .fm-docs-gallery .pf-tools{flex:1 1 100%;flex-wrap:wrap;justify-content:flex-start}
        .fm-docs-gallery .pf-search{flex:1 1 100%;max-width:none;order:-1}
      }
      .fm-docs-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}
      .fm-docs-title{min-width:0;display:flex;flex-direction:column;gap:2px}
      .fm-docs-title strong{font-size:16px;font-weight:1000}
      .fm-docs-title span{font-size:11px;font-weight:850;color:#667085}
      .fm-docs-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
      .fm-docs-controls button,.fm-doc-upload{height:36px;border:1px solid rgba(15,23,42,.12);border-radius:11px;background:#fff;color:#344054;padding:0 11px;display:inline-flex;align-items:center;justify-content:center;gap:8px;font-size:12px;font-weight:1000;text-decoration:none;cursor:pointer}
      .fm-docs-controls button.active{background:#111827;border-color:#111827;color:#fff}
      .fm-doc-upload{position:relative;background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fm-doc-upload input{position:absolute;inset:0;opacity:0;cursor:pointer}
      .fm-doc-size{height:36px;border:1px solid rgba(15,23,42,.12);border-radius:11px;background:#fff;display:inline-flex;align-items:center;gap:8px;padding:0 10px;color:#667085}
      .fm-doc-size input{width:84px;accent-color:var(--primary,#d93025)}
      .fm-doc-special-row{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(118px,144px);gap:10px;overflow-x:auto;padding:2px 0 12px;margin-bottom:2px;flex:0 0 auto}
      .fm-doc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(var(--doc-tile,128px),1fr));grid-auto-rows:minmax(118px,auto);gap:10px;overflow:auto;padding:2px 4px 4px 0;min-height:0}
      .fm-doc-tile{position:relative;min-width:0;border:1px solid rgba(15,23,42,.09);border-top:4px solid var(--doc-color,#64748b);border-radius:8px;background:#fff;padding:12px 10px 10px;text-align:left;display:flex;flex-direction:column;gap:7px;cursor:pointer;box-shadow:0 12px 26px rgba(15,23,42,.055);transition:.14s ease;overflow:hidden}
      .fm-doc-tile:hover{transform:translateY(-1px);box-shadow:0 16px 30px rgba(15,23,42,.09)}
      .fm-doc-tile[aria-disabled="true"]{cursor:default;opacity:.72}
      .fm-doc-icon{width:34px;height:34px;border-radius:8px;background:color-mix(in srgb,var(--doc-color,#64748b) 13%,#fff);color:var(--doc-color,#64748b);display:inline-flex;align-items:center;justify-content:center;font-size:15px;flex:0 0 auto}
      .fm-doc-title{font-size:12px;line-height:1.25;font-weight:1000;color:#111827;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
      .fm-doc-meta{font-size:10px;line-height:1.25;font-weight:850;color:#667085;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
      .fm-doc-required{position:absolute;right:8px;top:8px;border-radius:999px;background:#fee2e2;color:#991b1b;padding:3px 6px;font-size:9px;font-weight:1000}
      .fm-doc-remove{position:absolute;right:8px;bottom:8px;width:26px;height:26px;border-radius:8px;background:#fff;color:#b42318;border:1px solid rgba(180,35,24,.18);display:flex;align-items:center;justify-content:center;opacity:0;transition:.14s ease}
      .fm-doc-tile:hover .fm-doc-remove{opacity:1}
      .fm-doc-list{display:flex;flex-direction:column;gap:8px;overflow:auto;min-height:0;padding-right:4px}
      .fm-doc-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px;align-items:center;border:1px solid rgba(15,23,42,.08);border-left:4px solid var(--doc-color,#64748b);border-radius:8px;background:#fff;padding:8px}
      .fm-doc-row-main{border:0;background:transparent;display:flex;align-items:center;gap:10px;min-width:0;text-align:left;cursor:pointer}
      .fm-doc-row-main strong{display:block;font-size:13px;font-weight:1000;color:#111827;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fm-doc-row-main em{display:block;font-style:normal;font-size:11px;font-weight:850;color:#667085;margin-top:2px}
      .fm-doc-row-action{height:32px;border:1px solid rgba(15,23,42,.12);border-radius:9px;background:#fff;color:#344054;font-size:11px;font-weight:1000;padding:0 10px;cursor:pointer}
      .fm-doc-row-action.danger{color:#b42318}
      .fm-doc-empty{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;border:1px dashed rgba(15,23,42,.16);border-radius:18px;background:#fff;color:#667085;text-align:center;font-weight:850}
      .fm-doc-empty i{font-size:26px;color:#98a2b3}
      .fm-doc-empty strong{color:#111827}
      @media(max-width:760px){.fm-docs-toolbar{display:flex;align-items:stretch;flex-direction:column}.fm-docs-controls{justify-content:flex-start}.fm-doc-special-row{grid-auto-columns:minmax(112px,132px)}}
      @media(max-width:720px){.fm-docs-wrap,.fm-docs-wrap.shared-media{padding:20px}}
      /* Phone (html[data-fm-doc-phone]): the header is one row like Photos —
         the tab icon, a flexible search that opens over the row, Tags, Shown
         and one New (its dialog holds Upload). */
      html[data-fm-doc-phone] .fm-docs-wrap,html[data-fm-doc-phone] .fm-docs-wrap.shared-media{padding:0 12px 12px}
      html[data-fm-doc-phone] .fm-docs-gallery .pf-toolbar{flex-wrap:nowrap;gap:8px;margin:0 -12px 12px;padding:10px 12px}
      html[data-fm-doc-phone] .fm-docs-gallery .pf-title{flex:0 0 32px}
      html[data-fm-doc-phone] .fm-docs-gallery .pf-title>div{display:none}
      html[data-fm-doc-phone] .fm-docs-gallery .pf-title i{width:32px;height:32px}
      html[data-fm-doc-phone] .fm-docs-gallery .pf-tools{position:static;flex:1 1 auto;flex-wrap:nowrap;justify-content:flex-end;gap:6px;min-width:0}
      html[data-fm-doc-phone] .fm-docs-gallery .pf-density,html[data-fm-doc-phone] .fm-docs-gallery .pf-tools:has(>[data-gallery-toolbar-action="new_document"]) .pf-upload{display:none}
      /* Search sizing and expansion are shared with Photos in photos/feed.js. */
      html[data-fm-doc-phone] .fm-docs-gallery .pf-toolbar-action{height:36px;min-width:36px;padding:0 10px;justify-content:center}
      html[data-fm-doc-phone] .fm-docs-gallery .pf-toolbar-action:not([data-gallery-toolbar-action="new_document"]) span{display:none}
      html[data-fm-doc-phone] .fm-docs-gallery [data-gallery-toolbar-action="new_document"]{padding:0 14px;gap:6px}
      html[data-fm-doc-phone] .fm-docs-gallery [data-gallery-toolbar-action="new_document"] span{display:inline}
      html[data-fm-doc-phone] .fm-docs-gallery .pf-upload{height:36px;font-size:0;gap:0;padding:0 11px}
      html[data-fm-doc-phone] .fm-docs-gallery .pf-upload i{font-size:13px}
      /* Phone covers use the same tile structure as desktop; never squeeze the
         preview into the former 118px full-width document row. */
      html[data-fm-doc-phone] .fm-docs-gallery .pf-group-head .pf-uploaders{display:none}
      html[data-fm-doc-phone] .fm-docs-gallery .pf-wrap:not([data-density="list"]) .pf-grid:has(>.fm-document-tile){grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:10px;padding:8px}
      html[data-fm-doc-phone] .fm-docs-gallery .pf-wrap:not([data-density="list"]) .pf-thumb.fm-document-tile{width:100%;height:auto;aspect-ratio:1;border-radius:12px}
      html[data-fm-doc-phone] .fm-docs-gallery .fm-doc-card{padding:0}
      html[data-fm-doc-phone] .fm-docs-gallery .fm-doc-card-body{padding:7px 8px;grid-template-columns:18px minmax(0,1fr);column-gap:6px}
      html[data-fm-doc-phone] .fm-docs-gallery .fm-doc-card-title{font-size:12px}
      html[data-fm-doc-phone] .fm-docs-gallery .fm-doc-card-facts{font-size:10px}
      html[data-fm-doc-phone] .fm-docs-gallery .fm-doc-card-mark{left:50%;right:auto;top:50%;transform:translate(-50%,-50%);font-size:42px}
      html[data-fm-doc-phone] .fm-docs-gallery .fm-doc-title-icon{font-size:15px;width:18px}
      html[data-fm-doc-phone] .fm-docs-gallery .fm-doc-badges{top:6px;left:6px;right:6px;flex-wrap:wrap;gap:3px}
      html[data-fm-doc-phone] .fm-docs-gallery :is(.fm-doc-type-badge,.fm-doc-status-badge){font-size:9px;padding:4px 6px}
      html[data-fm-doc-phone] .fm-docs-gallery .fm-doc-detail-pills{bottom:60px;max-height:22px}
      html[data-fm-doc-phone] .fm-docs-gallery .fm-doc-detail-pills>span{font-size:9px;padding:3px 6px}
      /* Selecting (GP-21): the tick box floats in the tile's bottom-right corner, over the end of the title, shown on
         hover and on every tile once anything is ticked. */
      .fm-docs-gallery .pf-thumb.fm-document-tile .pf-select{top:auto;left:auto;right:9px;bottom:15px;box-sizing:border-box;width:24px;height:24px;border-radius:7px;border:1.5px solid #98a2b3;background:#fff;color:#fff;backdrop-filter:none;box-shadow:-10px 0 8px 2px #fff;transition:opacity .12s ease}
      .fm-docs-gallery .pf-thumb.fm-document-tile .pf-select:hover{border-color:var(--primary,#d93025)}
      .fm-docs-gallery .pf-thumb.fm-document-tile:focus-visible .pf-select{opacity:1}
      .fm-docs-gallery .pf-thumb.fm-document-tile.selected .pf-select{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fm-docs-gallery .pf-wrap[data-density="list"] .pf-thumb.fm-document-tile .pf-select{right:10px;bottom:10px}
      /* Folders (GP-272): where you are, then this folder's folders as small cards above its documents. */
      .fm-doc-folders{display:flex;flex-direction:column;gap:12px;margin:0 0 14px}
      .fm-doc-crumbs{display:flex;align-items:center;gap:8px;min-width:0;padding:6px 8px 6px 6px;border:1px solid #e4e7ec;border-radius:12px;background:#fff}
      .fm-doc-crumbs ol{display:flex;align-items:center;gap:2px;min-width:0;margin:0;padding:0;list-style:none;overflow-x:auto;scrollbar-width:none}
      .fm-doc-crumbs li{display:flex;align-items:center;flex:none;min-width:0}
      .fm-doc-crumbs li+li::before{content:'›';color:#98a2b3;font-size:16px;padding:0 4px}
      .fm-doc-crumb-back{flex:none;width:34px;height:34px;border:1px solid #e4e7ec;border-radius:9px;background:#f8fafc;color:#344054;cursor:pointer}
      .fm-doc-crumb-back:hover{background:#f2f4f7}
      .fm-doc-crumb{display:inline-flex;align-items:center;gap:7px;max-width:220px;height:32px;padding:0 9px;border:1px solid transparent;border-radius:8px;background:transparent;color:#475467;font:inherit;font-size:13px;font-weight:700;cursor:pointer;white-space:nowrap}
      .fm-doc-crumb span{overflow:hidden;text-overflow:ellipsis}
      button.fm-doc-crumb:hover{background:#f2f4f7;color:#101828}
      .fm-doc-crumb.current{color:#101828;font-weight:900;cursor:default}
      .fm-doc-crumb>i{color:#d4a017}
      .fm-doc-crumb-more{flex:none;width:30px;height:30px;border:0;border-radius:8px;background:transparent;color:#667085;cursor:pointer}
      .fm-doc-crumb-more:hover{background:#f2f4f7;color:#101828}
      .fm-doc-folder-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px}
      .fm-doc-folder{position:relative;display:flex;align-items:center;gap:11px;min-width:0;height:58px;padding:0 8px 0 14px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;color:#101828;cursor:pointer;user-select:none;-webkit-user-select:none;transition:border-color .12s,box-shadow .12s,background .12s}
      .fm-doc-folder:hover{border-color:#d0d5dd;box-shadow:0 2px 8px rgba(16,24,40,.06)}
      .fm-doc-folder:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .fm-doc-folder.dragging{opacity:.45}
      .fm-doc-folder-icon{flex:none;font-size:24px;color:#e8b021}
      .fm-doc-folder-text{display:flex;flex-direction:column;min-width:0;flex:1}
      .fm-doc-folder-text strong{font-size:13px;font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fm-doc-folder-text small{font-size:11px;color:#667085}
      .fm-doc-folder-more{flex:none;width:32px;height:32px;border:0;border-radius:8px;background:transparent;color:#667085;cursor:pointer}
      .fm-doc-folder-more:hover{background:#f2f4f7;color:#101828}
      :is(.fm-doc-folder,.fm-doc-crumb,.fm-doc-crumb-back).drop-over{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.08);box-shadow:0 0 0 2px rgba(var(--primary-rgb,217,48,37),.25)}
      .fm-docs-gallery .pf-scroll:has(>.fm-doc-folders>.fm-doc-folder-grid)>.pf-empty{display:none}
      .fm-doc-menu{position:absolute;z-index:45;min-width:180px;padding:6px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;box-shadow:0 18px 50px rgba(15,23,42,.2)}
      .fm-doc-menu-item{display:flex;align-items:center;gap:10px;width:100%;height:38px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:#344054;font:inherit;font-size:13px;font-weight:700;text-align:left;cursor:pointer}
      .fm-doc-menu-item i{width:18px;text-align:center;color:#667085}
      .fm-doc-menu-item:hover,.fm-doc-menu-item:focus-visible{background:#f2f4f7;outline:0}
      .fm-doc-menu-item.danger,.fm-doc-menu-item.danger i{color:#b42318}
      html[data-fm-doc-phone] .fm-doc-folders{margin:0 0 10px;gap:10px}
      html[data-fm-doc-phone] .fm-doc-folder-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
      html[data-fm-doc-phone] .fm-doc-folder{height:54px;padding:0 4px 0 11px;gap:9px}
      html[data-fm-doc-phone] .fm-doc-folder-icon{font-size:21px}
      html[data-fm-doc-phone] .fm-doc-crumb{max-width:150px;padding:0 6px}
      html[data-fm-doc-phone] .fm-doc-menu-item{height:44px;font-size:14px}

    `);
  }

  function panelHtml(){
    return '<div class="fm-docs-wrap" data-docs-root></div>';
  }
  function resolveRoot(root = null){
    const candidate = root || state.panelRoot || document.querySelector('#rOverlay .r-preview-panel[data-panel="docs"]');
    if (!candidate) return null;
    if (!candidate.querySelector('[data-docs-root]')) candidate.innerHTML = panelHtml();
    return candidate.querySelector('[data-docs-root]');
  }
  function adoptContext(context = {}){
    state.context = context;
    state.model = context.projectModel || context.model || state.model || window.FirstMateAppContext?.modelFromContext?.(context) || null;
    if (state.model && window.FirstMateAppContext?.installProjectContextAccessors) {
      window.FirstMateAppContext.installProjectContextAccessors(state.model, { overwrite: false });
    }
    state.host = context.host || (state.model && window.FirstMateAppContext?.createProjectHost?.(state.model)) || state.host || null;
  }
  function mount(context = {}){
    injectStyles();
    adoptContext(context);
    state.panelRoot = context.panelRoot || context.roots?.main || state.panelRoot;
    state.mounted = !!resolveRoot(state.panelRoot);
    state.active = context.active === true;
    try {
      const density = localStorage.getItem(densityPreferenceKey());
      if (['loose','comfortable','compact','list'].includes(density)) {
        state.galleryDensity = density;
        state.viewMode = density === 'list' ? 'list' : 'tiles';
      }
    } catch {}
    const routedView = window.Portal?.navigation?.read?.().documentView;
    if (['tiles','list'].includes(routedView)) state.viewMode = routedView;
    render();
    if (state.active) loadDocs({ quiet: true });
    return api;
  }
  function setActive(active, context = {}){
    state.active = !!active;
    // The project window hands the same panel back on every visit: only a new panel (or none yet) is a fresh mount.
    const panelRoot = context.panelRoot || context.roots?.main;
    if (!state.mounted || (panelRoot && panelRoot !== state.panelRoot)) mount({ ...context, active: state.active });
    else if (Object.keys(context).length) adoptContext(context);
    // Forward tab activation to the embedded engine so it can release its
    // fullscreen/editor focus treatment when the user leaves this tab.
    try { state.engineHandle?.setActive?.(state.active); } catch (error) { /* engine optional */ }
    if (!state.active) closeViewer(false, { fromRoute:true });
    else if (state.loadedForProjectId !== projectId()) loadDocs({ quiet: true });
    else {
      // Coming back keeps the gallery as it was left (scroll, previews); the engine's quiet read redraws it only when
      // the documents changed.
      ensureEngine();
      renderIfChanged();
    }
  }
  function setDocumentViewerFocus(active, viewer = null){
    const win = (state.context?.overlayRoot || $('#rOverlay'))?.querySelector?.('.r-win');
    win?.classList.toggle('photo-focus', !!active);
    callHost(active ? 'onFocus' : 'onBlur', viewer);
    if (!active || !viewer) return;
    const refresh = () => {
      viewer.updateBounds?.();
      viewer.updateMarkupLayerBounds?.();
    };
    requestAnimationFrame(refresh);
    [90, 180, 300, 500, 560].forEach((delay) => setTimeout(refresh, delay));
  }
  function closeViewer(renderAfter = true, options = {}){
    const viewer = state.activeViewer;
    state.activeViewer = null;
    state.viewerOpen = false;
    viewer?.close?.();
    setDocumentViewerFocus(false);
    if (!options.fromRoute && !window.Portal?.navigation?.applying) window.Portal?.navigation?.backOrClose?.(['document'], { document:null }, { source:'document-close' });
    if (renderAfter) render();
  }
  function openViewer(index, options = {}){
    const docs = viewableDocs();
    if (!docs.length) return;
    if (state.activeViewer) closeViewer(false, { fromRoute:true });
    state.viewerIndex = Math.max(0, Math.min(index, docs.length - 1));
    state.viewerOpen = true;
    if (!options.fromRoute) window.Portal?.navigation?.push?.({ document:docId(docs[state.viewerIndex]), documentView:state.viewMode }, { source:'document-open', ownedKeys:['document'] });
    const factory = window.FirstMateMarkup?.openMediaViewer || window.FirstMateMarkup?.openPhotoViewer;
    if (!factory) {
      state.viewerOpen = false;
      showToast((globalThis.PlatformLanguage?.text("docs","m_2d5ffa19f00fcf","Viewer unavailable") ?? "Viewer unavailable"), (globalThis.PlatformLanguage?.text("docs","m_028ddfd4209b60","The shared file viewer is not loaded.") ?? "The shared file viewer is not loaded."), false);
      return null;
    }
    // Every document here is in the project, so every one can be discussed (GP-68): a media file in its
    // photo discussion, anything else (an invoice, a delivered report) by the project and its document id.
    const pid = projectId();
    const media = docs.map((doc) => {
      const item = documentPhoto(doc);
      return item.media_id || !pid ? item : { ...item, comment_document:{ project_id:pid, document_id:docId(doc), title:doc.title } };
    });
    let viewer = null;
    viewer = factory({
      photos: media,
      index: state.viewerIndex,
      project: project(),
      boundsTarget: resolveRoot(),
      projectLinkEnabled: false,
      itemNoun: 'document',
      collectionNoun: 'documents',
      actions: [{
        id:'open_original',
        label:(globalThis.PlatformLanguage?.text("docs","m_237716bb3d8498","Open Original") ?? "Open Original"),
        icon:'up-right-from-square',
        visible:({ photo }) => !!fileUrl(photo.__document || photo),
        onClick:({ photo }) => window.open(fileUrl(photo.__document || photo), '_blank', 'noopener')
      }, {
        id:'document_details',
        label:({ photo }) => relatedActionLabel(photo.__document || photo),
        icon:'arrow-up-right-from-square',
        visible:({ photo }) => !!(photo.__document || photo).related,
        onClick:({ photo }) => openRelated(photo.__document || photo)
      }],
      canDelete: ({ photo }) => {
        const doc = photo.__document || photo;
        return !doc.special && !!doc.media_id;
      },
      onDeletePhoto: async (photo) => removeDoc(photo.__document || photo, { keepViewer:true }),
      onChange: ({ photo }) => {
        const nextIndex = docs.findIndex((doc) => docId(doc) === docId(photo.__document || photo));
        if (nextIndex < 0) return;
        state.viewerIndex = nextIndex;
        const requested = docId(docs[nextIndex]);
        if (!window.Portal?.navigation?.applying && firstText(window.Portal?.navigation?.read?.().document) !== requested) {
          window.Portal?.navigation?.replace?.({ document:requested }, { source:'document-page', ownedKeys:['document'] });
        }
      },
      onClose: () => {
        if (state.activeViewer !== viewer) return;
        state.activeViewer = null;
        state.viewerOpen = false;
        setDocumentViewerFocus(false);
        if (!window.Portal?.navigation?.applying) window.Portal?.navigation?.backOrClose?.(['document'], { document:null }, { source:'document-close' });
        render();
      }
    });
    state.activeViewer = viewer;
    setDocumentViewerFocus(true, viewer);
    return viewer;
  }
  function viewableDocs(){
    return allViewableDocs().filter((doc) => state.visibleDocumentCategories.has(documentCategory(doc)) && inCurrentFolder(doc));
  }
  function allViewableDocs(){
    return reportDocuments(state.docs).filter((doc) => doc.interactive !== false && (doc.url || doc.media_id));
  }
  // These are references to the delivered report, not copies in the document
  // engine. Reuse Reports' resolution of manifest URLs and release holds.
  function reportDocuments(docs){
    const assets = state.reportAssets;
    if (!assets) return docs;
    const measured = project().measurement_project || project().measurement || {};
    const producedAt = firstText(measured.completed_at, measured.raw?.completed_at);
    const reports = [
      ['roof_report_pdf','roof_report','roof_measurements_report','Roof Measurement Report','reportUrl','application/pdf','roof-measurements.pdf'],
      ['customer_report_pdf','customer_report','customer_roof_report','Customer Roof Report','summaryUrl','application/pdf','customer-roof-report.pdf'],
      ['roof_report_xml','roof_report_xml','roof_report_xml','Roof Report XML','xmlUrl','application/xml','roof-report.xml']
    ];
    const ids = new Set(reports.map(row => row[0]));
    return normalizeList([...docs.filter(doc => !ids.has(docId(doc))), ...reports.flatMap(([id,type,key,title,asset,contentType,fileName]) => {
      const url = cleanText(assets[asset]);
      if (!url) return [];
      const stored = docs.find(doc => docId(doc) === id) || {};
      return [{...stored,id,document_type:type,title:globalThis.PlatformLanguage?.text('docs',key,title) ?? title,
        url,content_type:contentType,file_name:fileName,special:true,source:'report',
        uploaded_at:firstText(producedAt,stored.uploaded_at),related:{tab:'measurements',label:relatedActionLabel({document_type:type})}}];
    })]);
  }
  // Everything the gallery shows: engine documents (opened through the engine
  // editor/preview, never the media viewer) + viewable media references.
  function galleryEntries(){
    // An invoice is one tile: its document when it has one, else its Money entry.
    const documented = new Set(state.engineEntries.map((entry) => cleanText(entry.__engineDoc?.metadata?.source_invoice_id)).filter(Boolean));
    return [...state.engineEntries, ...allViewableDocs().filter((doc) => !(cleanText(doc.metadata?.source) === 'payments_invoice' && documented.has(cleanText(doc.metadata?.invoice_id))))];
  }
  function visibleGalleryEntries(){
    return galleryEntries().filter((doc) => state.visibleDocumentCategories.has(documentCategory(doc)) && inCurrentFolder(doc));
  }
  function openRelated(doc){
    const related = doc.related && typeof doc.related === 'object' ? doc.related : {};
    const tab = firstText(related.tab, doc.document_type === 'proposal' || doc.document_type === 'change_order' ? 'proposal' : '');
    if (!tab) return;
    closeViewer(false, { fromRoute:true });
    callHost('setActivePreviewTab', tab, { history:'push', source:'document-related' });
  }
  /** Upload files into the project; { saved } is true when every one arrived (the document scanner waits on it). */
  async function addFiles(files){
    const oid = orgId();
    // The first upload on a new project saves it through the project window (FM-374).
    if (!projectId()) await Promise.resolve(callHost('ensureProject') ?? window.ensureActiveProject?.()).catch((error) => console.warn('Project could not be saved before uploading documents.', error));
    const pid = projectId();
    if (!oid || !pid || !window.PlatformAPI?.projectDocuments?.upload) {
      showToast((globalThis.PlatformLanguage?.text("docs","m_920aa9d1b0216a","Upload unavailable") ?? "Upload unavailable"), (globalThis.PlatformLanguage?.text("docs","m_546d652f15f847","Save the project before uploading documents.") ?? "Save the project before uploading documents."), false);
      return { saved: false };
    }
    const list = [...(files || [])].filter(Boolean);
    if (!list.length) return { saved: false };
    let failed = 0;
    // Files added while a folder is open go into it (GP-272).
    const into = foldersActive() ? folders.current : '';
    const added = [];
    for (const file of list) {
      try {
        const result = await window.PlatformAPI.projectDocuments.upload(oid, pid, file, {
          title: file.name,
          document_type: 'document'
        });
        if (result?.document) added.push(docId(normalizeDoc(result.document)));
        state.uploadedDocs = normalizeList(result.uploaded_documents || [...state.uploadedDocs, result.document]);
        setProjectUploadedDocs(state.uploadedDocs);
        state.docs = normalizeList(result.documents || [...state.docs, result.document]);
      } catch (error) {
        failed += 1;
        showToast((globalThis.PlatformLanguage?.text("docs","m_eba695c553b0b3","Upload failed") ?? "Upload failed"), error?.message || `Could not upload ${file.name || 'document'}.`, false);
      }
    }
    callHost('persistProject');
    placeNew(added, into);
    await window.PlatformAPI?.mediaStorage?.usage?.(oid).catch(() => null);
    await loadDocs({ quiet: true });
    return { saved: !failed };
  }
  async function removeDoc(doc, options = {}){
    if (!doc?.media_id || doc.special) return { count:0 };
    if (!window.confirm(((v0) => globalThis.PlatformLanguage?.text("docs","m_bd3178edcda733",`Remove ${v0} from the project?`,{v0}) ?? `Remove ${v0} from the project?`)(doc.title || 'this document'))) return { count:0 };
    try {
      const result = await window.PlatformAPI.projectDocuments.remove(orgId(), projectId(), docId(doc));
      state.uploadedDocs = normalizeList(result.uploaded_documents || []);
      state.docs = normalizeList(result.documents || []);
      setProjectUploadedDocs(state.uploadedDocs);
      callHost('persistProject');
      if (!options.keepViewer && state.viewerOpen) closeViewer(false);
      render();
      return { count:1 };
    } catch (error) {
      showToast((globalThis.PlatformLanguage?.text("docs","m_16f422ba4271fa","Remove failed") ?? "Remove failed"), error?.message || 'Could not remove this document.', false);
      return { count:0 };
    }
  }
  // Move to trash (GP-21): the documents ticked in the gallery. A document made here is voided, as the editor's own
  // Move to trash does, so its customer links stop working; an uploaded file leaves the project. Invoices, delivered
  // reports and receipts belong to other apps and stay.
  function docsText(key, fallback, vars = {}){
    const text = globalThis.PlatformLanguage?.text?.('docs', key, fallback, vars) ?? fallback;
    return String(text).replace(/\{(\w+)\}/g, (match, name) => (Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match));
  }
  function trashableDoc(doc = {}){
    if (isReceiptDoc(doc)) return false;
    if (doc.engine_document === true) return !!firstText(doc.__engineDoc?.id);
    return !doc.special && !!doc.media_id;
  }
  async function trashSelectedDocs(items = [], selection = {}){
    const docs = items.map(documentFromItem).filter((doc) => docId(doc));
    const trashable = docs.filter(trashableDoc);
    const title = docsText('docs_trash_action', 'Move to trash');
    if (!trashable.length) {
      showToast(title, docsText('docs_trash_none', 'Invoices, reports and receipts can’t be moved to trash here.'), false);
      return;
    }
    const sent = trashable.some((doc) => doc.engine_document === true && cleanText(doc.__engineDoc?.status).toLowerCase() !== 'draft');
    const message = [
      trashable.length === 1
        ? docsText('docs_trash_confirm_one', 'Move “{title}” to trash?', { title: firstText(trashable[0].title, 'this document') })
        : docsText('docs_trash_confirm_many', 'Move {count} documents to trash?', { count: trashable.length }),
      sent ? docsText('docs_trash_confirm_sent', 'Customers will no longer be able to open the ones you sent.') : '',
      trashable.length < docs.length ? docsText('docs_trash_confirm_kept', 'Invoices, reports and receipts stay.') : ''
    ].filter(Boolean).join(' ');
    const ok = await (window.PlatformUI?.confirm
      ? window.PlatformUI.confirm(message, { title, okLabel: title, cancelLabel: docsText('docs_trash_cancel', 'Cancel'), danger: true })
      : Promise.resolve(window.confirm(message)));
    if (!ok) return;
    const moved = new Set();
    let files = null;
    for (const doc of trashable) {
      try {
        if (doc.engine_document === true) {
          if (!window.DocumentsAPI?.documents?.archive) throw new Error('Documents are not available.');
          await window.DocumentsAPI.documents.archive(orgId(), doc.__engineDoc.id);
        } else {
          files = await window.PlatformAPI.projectDocuments.remove(orgId(), projectId(), docId(doc));
        }
        moved.add(docId(doc));
      } catch (error) {
        console.warn('Document could not be moved to trash', error);
      }
    }
    if (files) {
      state.uploadedDocs = normalizeList(files.uploaded_documents || []);
      state.docs = normalizeList([...mergeInvoiceDocuments(files.documents || [], state.invoices), ...requiredPlaceholders()]);
      setProjectUploadedDocs(state.uploadedDocs);
      callHost('persistProject');
    }
    state.engineEntries = state.engineEntries.filter((entry) => !moved.has(docId(entry)));
    selection.clearSelection?.();
    render();
    if (trashable.some((doc) => doc.engine_document === true && moved.has(docId(doc)))) Promise.resolve(state.engineApi?.refresh?.()).catch(() => {});
    const failed = trashable.length - moved.size;
    if (moved.size) {
      showToast(docsText('docs_trash_done_title', 'Moved to trash'), moved.size === 1
        ? docsText('docs_trash_done_one', 'Document moved to trash.')
        : docsText('docs_trash_done_many', '{count} documents moved to trash.', { count: moved.size }), true);
    }
    if (failed) showToast(title, docsText('docs_trash_failed', 'Could not move {count} of them to trash. Try again.', { count: failed }), false);
  }
  function formatBytes(bytes){
    const n = Number(bytes || 0);
    if (!n) return '';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  }
  function documentPhoto(doc = {}){
    const meta = typeMeta(doc.document_type);
    const url = fileUrl(doc);
    // Engine documents carry no media; a synthetic src keeps them in the
    // shared gallery pipeline (normalizePhotos drops src-less entries). Tiles
    // render through documentThumbnailHtml and opens are intercepted before
    // the media viewer, so the marker URL is never fetched.
    const src = url || (doc.engine_document ? `fm-doc://${docId(doc)}` : '');
    return {
      ...doc,
      id: docId(doc),
      media_id: firstText(doc.media_id, doc.mediaId),
      src,
      url,
      media_type: isPdfDoc(doc, url) ? 'pdf' : (isImageDoc(doc, url) ? 'image' : (/^video\//i.test(firstText(doc.content_type, doc.contentType, doc.mime_type, doc.mimeType)) || /\.(?:mp4|mov|m4v|webm|ogv)(?:$|[?#])/i.test(firstText(doc.file_name, doc.fileName, doc.title, url)) ? 'video' : 'document')),
      label: doc.title,
      alt: doc.title,
      uploaded_at: firstText(doc.uploaded_at, doc.created_at, doc.updated_at, doc.metadata?.uploaded_at, doc.metadata?.created_at, project()?.updated_at, project()?.created_at, new Date().toISOString()),
      tags: [doc.type_label || meta.label, doc.document_type].filter(Boolean),
      __document: doc
    };
  }
  function documentFromItem(item = {}){
    return item.photo?.__document
      || galleryEntries().find((doc) => docId(doc) === docId(item.photo))
      || state.docs.find((doc) => docId(doc) === docId(item.photo))
      || {};
  }
  function isImageDoc(doc = {}, url = fileUrl(doc)){
    const contentType = firstText(doc.content_type, doc.contentType, doc.mime_type, doc.mimeType).toLowerCase();
    const name = firstText(doc.file_name, doc.fileName, doc.title, url).toLowerCase();
    return contentType.startsWith('image/') || /\.(?:png|jpe?g|gif|webp|avif|heic)(?:$|[?#])/i.test(name);
  }
  function documentIconHtml(doc, className = ''){
    const meta = typeMeta(doc.document_type);
    const icon = meta.reportFamily ? meta.icon : (doc.icon || meta.icon);
    return `<span class="${escapeHtml(className)}" style="color:${escapeHtml(doc.color || meta.color)}" aria-hidden="true"><span class="fm-doc-symbol"><i class="fas ${escapeHtml(icon)}"></i>${meta.badgeIcon ? `<i class="fas ${escapeHtml(meta.badgeIcon)} fm-doc-symbol-badge"></i>` : ''}</span></span>`;
  }
  // ctx.showProject: the gallery holds documents of many projects (the company Documents app), so a tile says whose.
  function documentProjectLabel(doc = {}){
    const where = doc.project && typeof doc.project === 'object' ? doc.project : {};
    return firstText(where.title, where.address);
  }
  function documentThumbnailHtml(item = {}, ctx = state){
    const doc = documentFromItem(item);
    const meta = typeMeta(doc.document_type);
    const url = fileUrl(doc);
    const thumb = doc.media_id && window.PlatformAPI?.media?.thumbnailUrl
      ? window.PlatformAPI.media.thumbnailUrl(orgId(), doc.media_id, 320)
      : url;
    const summary = tileSummary(doc, ctx);
    const color = escapeHtml(doc.color || meta.color);
    const dated = tileDate(doc);
    const facts = [...(summary?.facts?.length ? summary.facts : (dated ? [dated] : [])), ctx.showProject ? documentProjectLabel(doc) : ''];
    const badges = `<span class="fm-doc-badges"><span class="fm-doc-type-badge" style="--doc-color:${color}">${escapeHtml(doc.type_label || meta.label)}</span>${summary?.statusLabel ? `<span class="fm-doc-status-badge ${summary.agentic ? 'fm-doc-agentic-badge' : `tone-${summary.tone}`}">${summary.agentic ? '<span class="fm-doc-agentic-spin" aria-hidden="true"></span>' : ''}${escapeHtml(summary.statusLabel)}</span>` : ''}</span>`;
    return `<span class="fm-doc-card" style="--doc-color:${color}">
        <span class="fm-doc-preview" data-doc-preview-id="${escapeHtml(docId(doc))}" data-doc-cover="${escapeHtml(coverRevision(doc))}">
          ${documentIconHtml(doc,'fm-doc-card-mark')}
          ${isImageDoc(doc, url) && thumb ? `<img loading="lazy" draggable="false" src="${escapeHtml(thumb)}" alt="">` : ''}
        </span>
        <span class="fm-doc-card-body">
          <span class="fm-doc-card-heading">${documentIconHtml(doc,'fm-doc-title-icon')}<span class="fm-doc-card-title" title="${escapeHtml(doc.title || meta.label)}">${escapeHtml(doc.title || meta.label)}</span></span>
          <span class="fm-doc-card-facts">${escapeHtml(dated || doc.type_label || meta.label)}</span>
        </span>
      </span>
      ${badges}
      <span class="fm-doc-detail-pills">${[summary?.amount,...facts.filter(fact=>fact!==dated)].filter(Boolean).map(fact=>`<span>${escapeHtml(fact)}</span>`).join('')}</span>`;
  }

  let previewCleanup = () => {};
  let pdfPreviewLibrary;
  // Markup saved on this page, by document id and media id, so a cover redrawn right after a save shows it
  // even before the saved copy can be read back.
  const savedCoverMarkup = new Map();
  function loadPdfPreviewLibrary(){
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    return pdfPreviewLibrary ||= new Promise((resolve,reject) => {
      const script=document.createElement('script');
      script.src='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
      script.onload=()=>{ window.pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; resolve(window.pdfjsLib); };
      script.onerror=()=>{pdfPreviewLibrary=null;script.remove();reject(new Error('PDF preview unavailable'));};
      document.head.appendChild(script);
    });
  }
  // Only visible covers are loaded, two at a time. The viewer remains the authority
  // for opening documents; covers never generate PDFs or save document records.
  // options.gallery/options.lookup: another surface's gallery and its documents (mountFileGallery); it keeps its own cleanup.
  function mountDocumentPreviews(root, options = {}){
    const own = !options.gallery;
    if (own) previewCleanup();
    const gallery=options.gallery || root.querySelector('[data-doc-gallery]');
    if (!gallery) return () => {};
    const lookup=typeof options.lookup==='function' ? options.lookup : (id)=>galleryEntries().find(entry=>docId(entry)===id);
    const organization=options.orgId || orgId(), seen=new WeakSet(), queue=[], cleanups=new Map();
    let disposed=false, running=0;
    const coverProject=(doc)=>options.project || (doc.project && typeof doc.project==='object' ? doc.project : null) || (own ? project() : null);
    // A PDF's cover shows the markup drawn on its first page in the viewer (GP-214). The page as drawn is kept
    // so the markup can be drawn again over it when it changes.
    const paintCoverMarkup=async(node,doc,canvas,pages=null)=>{
      const lib=window.FirstMateMarkup;
      if(!lib?.drawMarkupItems || !lib?.loadDocumentMarkupPages)return;
      const mediaId=firstText(doc.media_id,doc.mediaId);
      const all=pages || savedCoverMarkup.get(docId(doc)) || (mediaId && savedCoverMarkup.get(`media:${mediaId}`))
        || await lib.loadDocumentMarkupPages(documentPhoto(doc),{ project:coverProject(doc), orgId:organization });
      if(disposed || !node.isConnected || !canvas.isConnected)return;
      const items=Array.isArray(all?.['1']) ? all['1'] : [];
      if(!items.length && !canvas.__fmCoverBase)return;
      if(!canvas.__fmCoverBase){
        const base=document.createElement('canvas');base.width=canvas.width;base.height=canvas.height;
        base.getContext('2d').drawImage(canvas,0,0);canvas.__fmCoverBase=base;
      }
      if(items.length)await lib.markupFontsReady?.();
      if(disposed || !canvas.isConnected)return;
      const ctx=canvas.getContext('2d');
      ctx.clearRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(canvas.__fmCoverBase,0,0);
      lib.drawMarkupItems(ctx,items,canvas.width,canvas.height,{ refWidth:1000 });
    };
    const onMarkupSaved=(event)=>{
      const detail=event.detail || {};
      if(detail.id)savedCoverMarkup.set(detail.id,detail.pages || {});
      if(detail.mediaId)savedCoverMarkup.set(`media:${detail.mediaId}`,detail.pages || {});
      gallery.querySelectorAll('[data-doc-preview-id]').forEach((node)=>{
        const doc=lookup(node.dataset.docPreviewId);
        const canvas=node.querySelector(':scope>canvas');
        if(!doc || !canvas)return;
        const mediaId=firstText(doc.media_id,doc.mediaId);
        if(![detail.id,detail.documentId].includes(docId(doc)) && !(detail.mediaId && detail.mediaId===mediaId))return;
        paintCoverMarkup(node,doc,canvas,detail.pages || {}).catch(()=>{});
      });
    };
    window.addEventListener('fm:document-markup-saved',onMarkupSaved);
    const release=(node)=>{try{cleanups.get(node)?.();}catch{}cleanups.delete(node);};
    const renderCover=async(node)=>{
      if(disposed || !node.isConnected)return;
      const doc=lookup(node.dataset.docPreviewId);
      if(!doc)return;
      const image=node.querySelector('img');
      if(image){image.addEventListener('error',()=>image.remove(),{once:true});if(image.complete && !image.naturalWidth)image.remove();return;}
      const record=doc.__engineDoc;
      const pdfMedia=record?.pdf?.latest_media_id;
      const documents=window.DocumentsAPI?.documents;
      const url=pdfMedia ? documents?.pdfUrl(organization,record.id,{media_id:pdfMedia}) : fileUrl(doc);
      if(url && (pdfMedia || isPdfDoc(doc,url))){
        const lib=await loadPdfPreviewLibrary();
        if(disposed || !node.isConnected)return;
        const task=lib.getDocument({url,withCredentials:true,isEvalSupported:false});
        cleanups.set(node,()=>task.destroy());
        try {
          const pdf=await task.promise, page=await pdf.getPage(1), natural=page.getViewport({scale:1});
          const viewport=page.getViewport({scale:Math.min(640/natural.width,640/natural.height)});
          const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
          await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
          if(!disposed && node.isConnected){node.appendChild(canvas);node.classList.add('has-preview');}
          if(!pdfMedia)await paintCoverMarkup(node,doc,canvas).catch(()=>{});
        } finally {release(node);}
        return;
      }
      if(!record || !documents?.resolve || !window.FMDocRenderer?.render)return;
      const resolved=await documents.resolve(organization,record.id);
      if(disposed || !node.isConnected)return;
      const definition=resolved?.resolved_definition;
      if(!Array.isArray(definition?.pages) || !definition.pages.length)return;
      const cover={...definition,pages:definition.pages.slice(0,1)};
      const paper=window.FMDocModel?.paperDimensions(cover) || {w_pt:612,h_pt:792};
      const stage=document.createElement('span');stage.className='fm-doc-page-stage';node.appendChild(stage);
      const handle=window.FMDocRenderer.render(stage,{document:cover,mode:'static',widgetData:resolved.widget_data || {},widgetContext:{preview:true},theme:resolved.theme,
        themeContext:{branding:window.__APP?.orgBranding || window.Portal?.cfg?.branding || {},overrides:resolved.theme_vars || {}},
        mediaUrl:(ref,variant)=>window.PlatformAPI?.media?.fileUrl?.(organization,typeof ref==='string'?ref:ref?.media_id,variant || 'original'),scale:.2});
      const fit=()=>{const scale=node.clientWidth/(paper.w_pt*4/3);handle.setScale?.(Math.max(.02,scale));stage.style.left=Math.max(0,(node.clientWidth-paper.w_pt*4/3*scale)/2)+'px';};
      const resize=new ResizeObserver(fit);resize.observe(node);
      cleanups.set(node,()=>{resize.disconnect();handle.destroy?.();});
      await handle.ready?.();
      if(!disposed && node.isConnected){fit();node.classList.add('has-preview');}
    };
    const pump=()=>{
      while(!disposed && running<2 && queue.length){const node=queue.shift();running++;renderCover(node).catch(()=>{release(node);node.querySelector('.fm-doc-page-stage')?.remove();}).finally(()=>{running--;pump();});}
    };
    const visible=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){visible.unobserve(entry.target);queue.push(entry.target);}pump();},{root:gallery,rootMargin:'120px'});
    const scan=()=>{
      for(const node of cleanups.keys())if(!node.isConnected)release(node);
      gallery.querySelectorAll('[data-doc-preview-id]').forEach(node=>{if(!seen.has(node)){seen.add(node);visible.observe(node);}});
    };
    const mutations=new MutationObserver(scan);mutations.observe(gallery,{childList:true,subtree:true});scan();
    const dispose=()=>{disposed=true;queue.length=0;visible.disconnect();mutations.disconnect();window.removeEventListener('fm:document-markup-saved',onMarkupSaved);for(const node of cleanups.keys())release(node);};
    if (own) previewCleanup=dispose;
    return dispose;
  }
  // What a document's cover is drawn from: a changed one is a changed tile, so its cover is drawn again (GP-408).
  function coverRevision(doc = {}){
    const record = doc.__engineDoc && typeof doc.__engineDoc === 'object' ? doc.__engineDoc : {};
    return firstText(record.pdf?.latest_media_id, record.updated_at);
  }
  // What a document's tile draws (GP-408): its markup with URL signatures left out, its category (the Shown menu) and
  // what search finds it by. Background reads compare these, never the raw records: a fresh signed URL or a read time
  // is not a change. docs/architecture/incremental-refresh.md
  function unsignedMarkup(html){
    return String(html || '').replace(/((?:src|href)=")([^"?]*)\?[^"]*"/g, '$1$2"');
  }
  function drawnDocumentKey(doc = {}, ctx = state){
    const item = { photo: documentPhoto(doc) };
    return [docId(doc), documentCategory(doc), cleanText(doc.title), documentProjectLabel(doc), cleanText(doc.project?.address),
      firstText(doc.uploaded_at, doc.created_at, doc.updated_at, doc.metadata?.uploaded_at, doc.metadata?.created_at),
      fileUrl(doc).split('?')[0], unsignedMarkup(documentThumbnailHtml(item, ctx)), unsignedMarkup(documentTileMeta(item, ctx))].join('\n');
  }
  function documentTileMeta(item = {}, ctx = state){
    const doc = documentFromItem(item);
    const date = firstText(doc.uploaded_at, doc.created_at, doc.updated_at);
    const summary = tileSummary(doc, ctx);
    const detail = [
      ctx.showProject ? documentProjectLabel(doc) : '',
      summary?.statusLabel || '',
      summary?.amount || '',
      ...(summary?.facts || []),
      doc.size_bytes ? formatBytes(doc.size_bytes) : '',
      !summary && date ? (window.FirstMateMarkup?.formatDateTime?.(date) || '') : ''
    ].filter(Boolean).join(' · ');
    return `${documentIconHtml(doc,'fm-doc-title-icon')} ${escapeHtml(doc.title || (globalThis.PlatformLanguage?.text("docs","m_9c9b98b1f4e8c9","Document") ?? "Document"))}${detail ? `<br>${escapeHtml(detail)}` : ''}`;
  }
  // Another window's own files (a contact's Docs tab, FM-547) in the gallery the project Docs tab uses: the same
  // cards and covers, search, tile and list views and viewer. Only files: the document engine (New) needs a project.
  // options: docs (media records), onUpload, emptyMessage, boundsTarget. Returns { destroy }.
  function mountFileGallery(panel, options = {}){
    if (!panel) return null;
    injectStyles();
    panel.__fmDocPreviews?.();
    panel.classList.add('fm-docs-wrap', 'shared-media');
    let gallery = panel.querySelector(':scope>[data-doc-gallery]');
    if (!gallery) {
      panel.innerHTML = '<div class="fm-docs-gallery" data-doc-gallery></div>';
      gallery = panel.firstElementChild;
    }
    const docs = (Array.isArray(options.docs) ? options.docs : []).map((doc, index) => normalizeDoc({ ...doc, title:firstText(doc.title, doc.file_name, doc.label) }, index));
    const photos = docs.map(documentPhoto);
    const lookup = (id) => docs.find((doc) => docId(doc) === id);
    if (!Portal.PhotoFeed?.mountProjectGallery) {
      gallery.innerHTML = `<div class="fm-doc-empty"><i class="fas fa-folder-open"></i><strong>${(globalThis.PlatformLanguage?.htmlText("docs","m_78c1804ef2f854","Document browser unavailable") ?? "Document browser unavailable")}</strong></div>`;
      return null;
    }
    let density = 'loose';
    try { const saved = localStorage.getItem(densityPreferenceKey()); if (['loose','comfortable','compact','list'].includes(saved)) density = saved; } catch {}
    const openViewer = (doc) => {
      const factory = window.FirstMateMarkup?.openMediaViewer || window.FirstMateMarkup?.openPhotoViewer;
      const index = docs.findIndex((entry) => docId(entry) === docId(doc));
      if (!factory || index < 0) return null;
      return factory({
        photos,
        index,
        project: options.project || {},
        boundsTarget: options.boundsTarget || panel,
        projectLinkEnabled: false,
        itemNoun: 'document',
        collectionNoun: 'documents',
        actions: [{
          id:'open_original',
          label:(globalThis.PlatformLanguage?.text("docs","m_237716bb3d8498","Open Original") ?? "Open Original"),
          icon:'up-right-from-square',
          visible:({ photo }) => !!fileUrl(photo.__document || photo),
          onClick:({ photo }) => window.open(fileUrl(photo.__document || photo), '_blank', 'noopener')
        }],
        canDelete: () => false
      });
    };
    Portal.PhotoFeed.mountProjectGallery(gallery, {
      project:{ ...(options.project || {}), photos },
      photos,
      title:'',
      icon:'fa-folder-open',
      itemNoun:'document',
      uploadLabel:typeof options.onUpload === 'function' ? 'Upload' : '',
      initialDensity:density,
      extraDensityModes:[{ id:'list', label:(globalThis.PlatformLanguage?.text("docs","m_db473980ea71b2","List") ?? "List"), icon:'list' }],
      groupByDay:(mode) => mode === 'list',
      searchPlaceholder:'Search documents, types, or dates',
      emptyIcon:'fa-file-medical',
      emptyTitle:'No documents yet',
      emptyMessage:options.emptyMessage || 'Upload PDFs or files here.',
      enableProjectLinks:false,
      projectLinkEnabled:false,
      selectionEnabled:false,
      tileClass:'fm-document-tile loaded',
      renderThumbnail:documentThumbnailHtml,
      renderTileMeta:documentTileMeta,
      renderGroupUploaders:(group) => `<i class="fas fa-folder-open"></i> ${group.items.length} document${group.items.length === 1 ? '' : 's'}`,
      itemIdentity:(item) => docId(documentFromItem(item)),
      onOpenItem:({ item }) => openViewer(documentFromItem(item)),
      onUpload:options.onUpload,
      onDensityChange:(mode) => { try { localStorage.setItem(densityPreferenceKey(), mode); } catch {} }
    });
    const destroy = mountDocumentPreviews(panel, { gallery, lookup, project: options.project || null });
    panel.__fmDocPreviews = destroy;
    return { destroy };
  }
  // Documents from anywhere in the gallery this tab uses (the company Documents app, GP-112): the same cards and
  // covers, densities, Tags and the Shown menu of document categories, each tile naming its project. options:
  //   orgId; documents: document engine records, opened by onOpenDocument(record); files: other entries with a url
  //   (expense receipts), opened in the shared file viewer; receiptsById: receipts by id, for receipt tiles' amount and
  //   date; invoices: Money invoices, for what an invoice's tile says; title, icon, menuDescription (HTML),
  //   searchPlaceholder, emptyMessage; visibleCategories (ids) and
  //   onCategoriesChange(ids), to keep what the person chose to show; toolbarActions: more buttons before Shown (`placement: 'end'`: after it);
  //   categories (ids): the only categories it has, the rest left out of it and its Shown menu (GP-532: the company
  //   Documents app has no receipts or invoices).
  // A gallery of one category (GP-511: Documents' Proposals, Reports, Receipts and Invoices views) passes `category`:
  // only that category, its title and icon unless given, and no Shown menu; `filters` then fill a Filter menu, each
  // { id, label, icon, options:[{ id, label, icon }] (listed even when none match), labelOf(value), valueOf(entry) } where
  // valueOf reads a gallery entry (an engine document's record is `entry.__engineDoc`, a file is as passed) and
  // returns its option id; one option per filter is chosen. filterValues and onFiltersChange(values) keep the choice.
  // update(options) draws again only when what it shows changed, so scroll and search stay. Returns { update, destroy }.
  function mountDocumentGallery(panel, options = {}){
    if (!panel) return null;
    injectStyles();
    let current = { ...options };
    const categories = Array.isArray(options.categories) ? DOCUMENT_CATEGORIES.filter((category) => options.categories.includes(category.id)) : DOCUMENT_CATEGORIES;
    const categoryIds = categories.map((category) => category.id);
    const fixed = categories.find((category) => category.id === cleanText(options.category)) || null;
    const filterSpecs = () => (fixed && Array.isArray(current.filters) ? current.filters : []).filter((filter) => filter && cleanText(filter.id) && typeof filter.valueOf === 'function');
    const savedFilters = options.filterValues && typeof options.filterValues === 'object' ? options.filterValues : {};
    const local = {
      visible: fixed ? new Set([fixed.id]) : new Set(Array.isArray(options.visibleCategories) ? options.visibleCategories.filter((id) => categoryIds.includes(id)) : categoryIds),
      filterValues: Object.fromEntries(filterSpecs().map((filter) => [filter.id, cleanText(savedFilters[filter.id])]).filter(([, value]) => value)),
      menuOpen: false,
      density: 'loose',
      entries: [],
      key: '',
      gallery: null,
      context: null,
      viewer: null,
      disposePreviews: () => {}
    };
    const organization = () => firstText(current.orgId, orgId());
    try { const saved = localStorage.getItem(densityPreferenceKey(organization())); if (['loose','comfortable','compact','list'].includes(saved)) local.density = saved; } catch {}
    panel.classList.add('fm-docs-wrap', 'shared-media');
    const buildEntries = () => normalizeList([
      ...(Array.isArray(current.documents) ? current.documents : [])
        .filter((record) => record && typeof record === 'object' && cleanText(record.status).toLowerCase() !== 'void')
        .map((record, index) => ({ ...engineDocEntry(record, index), project: record.project })),
      ...(Array.isArray(current.files) ? current.files : [])
    ]).filter((doc) => categoryIds.includes(documentCategory(doc)));
    const tileContext = () => ({ measurements: null, receiptsById: current.receiptsById instanceof Map ? current.receiptsById : new Map(), invoices: Array.isArray(current.invoices) ? current.invoices : [], showProject: true });
    // The documents as drawn, not the raw records (signed URLs, read times): GP-408.
    const contentKey = (entries) => entries.map((doc) => drawnDocumentKey(doc, local.context)).join('\u0000');
    // The newest record for a tile: a background read that drew nothing new still hands over fresh records to open.
    const latest = (doc) => local.entries.find((entry) => docId(entry) === docId(doc)) || doc;
    const filterValue = (filter, doc) => { try { return cleanText(filter.valueOf(doc)); } catch { return ''; } };
    const filtered = () => filterSpecs().some((filter) => local.filterValues[filter.id]);
    const view = () => {
      const all = local.entries;
      const counts = Object.fromEntries(categoryIds.map((id) => [id, all.filter((doc) => documentCategory(doc) === id).length]));
      const inCategory = all.filter((doc) => local.visible.has(documentCategory(doc)));
      // Each filter's counts are of the category's documents; what is shown passes every chosen filter.
      const filterCounts = Object.fromEntries(filterSpecs().map((filter) => {
        const tally = {};
        inCategory.forEach((doc) => { const value = filterValue(filter, doc); if (value) tally[value] = (tally[value] || 0) + 1; });
        return [filter.id, tally];
      }));
      const shown = inCategory.filter((doc) => filterSpecs().every((filter) => !local.filterValues[filter.id] || filterValue(filter, doc) === local.filterValues[filter.id]));
      // A document's project is searchable with it.
      const photos = shown.map((doc) => {
        const photo = documentPhoto(doc);
        return { ...photo, alt: [photo.alt, documentProjectLabel(doc), doc.project?.address].map(cleanText).filter(Boolean).join(' · ') };
      });
      const copy = fixed
        ? {
          emptyTitle:inCategory.length ? 'No matching documents' : 'No documents yet',
          emptyMessage:inCategory.length ? docsText('docs_filter_choose_another', 'Choose another filter.') : firstText(current.emptyMessage)
        }
        : {
          emptyTitle:all.length ? 'No matching documents' : 'No documents yet',
          emptyMessage:all.length ? 'Choose another document category from the Shown menu.' : firstText(current.emptyMessage)
        };
      return { all, counts, filterCounts, shown, photos, copy };
    };
    const openFile = (doc, shown) => {
      const factory = window.FirstMateMarkup?.openMediaViewer || window.FirstMateMarkup?.openPhotoViewer;
      const files = shown.filter((entry) => !entry.engine_document && entry.url);
      const index = files.findIndex((entry) => docId(entry) === docId(doc));
      if (!factory || index < 0) return null;
      local.viewer?.close?.();
      local.viewer = factory({
        photos: files.map(documentPhoto),
        index,
        project: {},
        boundsTarget: current.boundsTarget || panel,
        projectLinkEnabled: false,
        itemNoun: 'document',
        collectionNoun: 'documents',
        actions: [{
          id:'open_original',
          label:(globalThis.PlatformLanguage?.text("docs","m_237716bb3d8498","Open Original") ?? "Open Original"),
          icon:'up-right-from-square',
          visible:({ photo }) => !!fileUrl(photo.__document || photo),
          onClick:({ photo }) => window.open(fileUrl(photo.__document || photo), '_blank', 'noopener')
        }],
        canDelete: () => false,
        onClose: () => { local.viewer = null; }
      });
      return local.viewer;
    };
    const menuHtml = (counts, filterCounts) => {
      if (!local.menuOpen) return '';
      if (fixed) return filterSpecs().length ? filterMenuHtml(filterSpecs(), local.filterValues, filterCounts) : '';
      return categoryMenuHtml(local.visible, counts, current.menuDescription || '', categories);
    };
    // The toolbar: the host's buttons, then Shown, or in a one-category gallery its Filter menu when it has filters, then
    // the host's buttons with `placement: 'end'` (GP-512: New at the right end, as in a project's Docs tab).
    const toolbarActions = () => {
      const given = (Array.isArray(current.toolbarActions) ? current.toolbarActions : []).filter(Boolean);
      const actions = given.filter((action) => action.placement !== 'end'), atEnd = given.filter((action) => action.placement === 'end');
      if (!fixed) actions.push({
        id:'shown',
        label:(globalThis.PlatformLanguage?.text("docs","m_092ad4c2ce9c6b","Shown") ?? "Shown"),
        icon:'fa-sliders',
        tooltip:(globalThis.PlatformLanguage?.text("docs","m_13e4411a7a8b4f","Choose documents shown") ?? "Choose documents shown"),
        showLabel:true,
        active:local.menuOpen || local.visible.size < categoryIds.length,
        onClick:() => { local.menuOpen = !local.menuOpen; render(); }
      });
      else if (filterSpecs().length) actions.push({
        id:'filter',
        label:docsText('docs_filter', 'Filter'),
        icon:'fa-filter',
        tooltip:docsText('docs_filter_tooltip', 'Filter these documents'),
        showLabel:true,
        active:local.menuOpen || filtered(),
        onClick:() => { local.menuOpen = !local.menuOpen; render(); }
      });
      return [...actions, ...atEnd];
    };
    const render = () => {
      local.disposePreviews();
      const { counts, filterCounts, photos, copy } = view();
      panel.innerHTML = `<div class="fm-docs-gallery" data-doc-gallery></div>${menuHtml(counts, filterCounts)}`;
      const gallery = panel.querySelector('[data-doc-gallery]');
      local.gallery = null;
      if (!Portal.PhotoFeed?.mountProjectGallery) {
        gallery.innerHTML = `<div class="fm-doc-empty"><i class="fas fa-folder-open"></i><strong>${(globalThis.PlatformLanguage?.htmlText("docs","m_78c1804ef2f854","Document browser unavailable") ?? "Document browser unavailable")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("docs","m_353ae41f38fb1a","The shared media gallery is not loaded.") ?? "The shared media gallery is not loaded.")}</span></div>`;
        return;
      }
      local.gallery = Portal.PhotoFeed.mountProjectGallery(gallery, {
        project:{ id:'documents', title:firstText(current.title, fixed?.label, 'Documents'), photos },
        photos,
        title:firstText(current.title, fixed?.label),
        icon:firstText(current.icon, fixed?.icon, 'fa-folder-open'),
        itemNoun:'document',
        uploadLabel:'',
        initialDensity:local.density,
        extraDensityModes:[{ id:'list', label:(globalThis.PlatformLanguage?.text("docs","m_db473980ea71b2","List") ?? "List"), icon:'list' }],
        groupByDay:(mode) => mode === 'list',
        searchPlaceholder:firstText(current.searchPlaceholder, 'Search documents, types, or dates'),
        emptyIcon:'fa-file-medical',
        ...copy,
        enableProjectLinks:false,
        projectLinkEnabled:false,
        // Receipts are a category of the Shown menu here, already left out when it is off.
        includeReceipts:true,
        selectionEnabled:false,
        tileClass:'fm-document-tile loaded',
        renderThumbnail:(item) => documentThumbnailHtml(item, local.context),
        renderTileMeta:(item) => documentTileMeta(item, local.context),
        renderGroupUploaders:(group) => `<i class="fas fa-folder-open"></i> ${group.items.length} document${group.items.length === 1 ? '' : 's'}`,
        itemIdentity:(item) => docId(documentFromItem(item)),
        onOpenItem:({ item }) => {
          const doc = latest(documentFromItem(item));
          if (doc.engine_document) return current.onOpenDocument?.(doc.__engineDoc, doc) ?? null;
          return openFile(doc, view().shown);
        },
        toolbarActions:toolbarActions(),
        onDensityChange:(mode) => {
          local.density = mode;
          try { localStorage.setItem(densityPreferenceKey(organization()), mode); } catch {}
        }
      });
      const chosen = () => {
        current.onCategoriesChange?.([...local.visible]);
        render();
      };
      panel.querySelectorAll('[data-doc-category-toggle]').forEach((button) => button.addEventListener('click', () => {
        const id = button.dataset.docCategoryToggle || '';
        if (!categoryIds.includes(id)) return;
        if (local.visible.has(id)) local.visible.delete(id);
        else local.visible.add(id);
        chosen();
      }));
      panel.querySelector('[data-doc-category-all]')?.addEventListener('click', (event) => {
        local.visible = event.currentTarget.dataset.docCategoryAction === 'none' ? new Set() : new Set(categoryIds);
        chosen();
      });
      panel.querySelector('[data-doc-category-close]')?.addEventListener('click', () => { local.menuOpen = false; render(); });
      // Filter menu: one option per filter; choosing the chosen one again, or All, clears it.
      panel.querySelectorAll('[data-doc-filter-value]').forEach((button) => button.addEventListener('click', () => {
        const id = button.dataset.docFilter || '';
        if (!filterSpecs().some((filter) => filter.id === id)) return;
        const value = button.dataset.docFilterValue || '';
        if (!value || local.filterValues[id] === value) delete local.filterValues[id];
        else local.filterValues[id] = value;
        current.onFiltersChange?.({ ...local.filterValues });
        render();
      }));
      local.disposePreviews = mountDocumentPreviews(panel, { gallery, orgId:organization(), lookup:(id) => local.entries.find((entry) => docId(entry) === id) });
    };
    // A read that changed nothing drawn does no DOM work; one that did patches: the gallery swaps only the tiles that
    // changed (setItems) and the Shown menu's counts are rewritten, so search, scroll, density and covers stay (GP-408).
    const patch = () => {
      const { counts, filterCounts, photos, copy } = view();
      local.gallery.setItems(photos, copy);
      panel.querySelectorAll('[data-doc-category-toggle]').forEach((button) => {
        const count = button.querySelector('.fm-doc-filter-count');
        const text = String(counts[button.dataset.docCategoryToggle] || 0);
        if (count && count.textContent !== text) count.textContent = text;
      });
      panel.querySelectorAll('[data-doc-filter-value]').forEach((button) => {
        const count = button.querySelector('.fm-doc-filter-count');
        const tally = filterCounts[button.dataset.docFilter] || {};
        const value = button.dataset.docFilterValue || '';
        const text = String(value ? (tally[value] || 0) : Object.values(tally).reduce((sum, n) => sum + n, 0));
        if (count && count.textContent !== text) count.textContent = text;
      });
    };
    const update = (next = {}) => {
      current = { ...current, ...next };
      local.context = tileContext();
      local.entries = buildEntries();
      const key = contentKey(local.entries);
      const drawn = panel.querySelector('[data-doc-gallery]');
      if (key === local.key && drawn) return;
      local.key = key;
      if (drawn && local.gallery?.setItems) patch();
      else render();
    };
    update();
    return {
      update,
      destroy(){
        local.disposePreviews();
        local.viewer?.close?.();
        local.viewer = null;
        panel.classList.remove('fm-docs-wrap', 'shared-media');
        panel.innerHTML = '';
      }
    };
  }
  function setDocumentView(view, options = {}){
    const nextView = view === 'list' ? 'list' : 'tiles';
    const changed = state.viewMode !== nextView;
    state.viewMode = nextView;
    if (changed && !window.Portal?.navigation?.applying) window.Portal?.navigation?.replace?.({ documentView:state.viewMode }, { source:'document-view', ownedKeys:['documentView'] });
    if (options.render !== false) render();
  }
  function tileHtml(doc, index){
    const meta = typeMeta(doc.document_type);
    const viewIndex = viewableDocs().findIndex((item) => docId(item) === docId(doc));
    const disabled = doc.interactive === false || (!doc.url && !doc.media_id);
    return `
      <button type="button" class="fm-doc-tile ${doc.special ? 'special' : ''} ${doc.required ? 'required' : ''}" data-doc-index="${index}" ${disabled ? 'aria-disabled="true"' : ''} style="--doc-color:${escapeHtml(doc.color || meta.color)}">
        ${documentIconHtml(doc,'fm-doc-icon')}
        <span class="fm-doc-title">${escapeHtml(doc.title)}</span>
        <span class="fm-doc-meta">${escapeHtml(doc.type_label || meta.label)}${doc.size_bytes ? ` · ${escapeHtml(formatBytes(doc.size_bytes))}` : ''}</span>
        ${doc.required && disabled ? `<span class="fm-doc-required">${(globalThis.PlatformLanguage?.htmlText("docs","m_a9849df346c95d","Needed") ?? "Needed")}</span>` : ''}
        ${!doc.special && doc.media_id ? `<span class="fm-doc-remove" data-doc-remove="${String(escapeHtml(docId(doc)))}" aria-label="${(globalThis.PlatformLanguage?.htmlText("docs","m_f643f568915438","Remove") ?? "Remove")}"><i class="fas fa-trash"></i></span>` : ''}
        <span hidden data-doc-view-index="${viewIndex}"></span>
      </button>`;
  }
  function listRowHtml(doc, index){
    const meta = typeMeta(doc.document_type);
    const relatedLabel = relatedActionLabel(doc);
    return `
      <div class="fm-doc-row" data-doc-index="${index}" style="--doc-color:${escapeHtml(doc.color || meta.color)}">
        <button type="button" class="fm-doc-row-main">
          ${documentIconHtml(doc,'fm-doc-icon')}
          <span><strong>${escapeHtml(doc.title)}</strong><em>${escapeHtml(doc.type_label || meta.label)}${doc.size_bytes ? ` · ${escapeHtml(formatBytes(doc.size_bytes))}` : ''}</em></span>
        </button>
        ${doc.related ? `<button type="button" class="fm-doc-row-action" data-doc-related>${escapeHtml(relatedLabel)}</button>` : ''}
        ${!doc.special && doc.media_id ? `<button type="button" class="fm-doc-row-action danger" data-doc-remove="${escapeHtml(docId(doc))}"><i class="fas fa-trash"></i></button>` : ''}
      </div>`;
  }
  // The Shown menu: which document categories the gallery shows. description (HTML) says of what: this project, or
  // the company (mountDocumentGallery).
  function categoryMenuHtml(visible, counts, description, categories = DOCUMENT_CATEGORIES){
    const allShown = categories.every((category) => visible.has(category.id));
    return `<div class="fm-doc-filter-menu" data-doc-filter-menu><div class="fm-doc-filter-head"><div><strong>${(globalThis.PlatformLanguage?.htmlText("docs","m_80fdf3a3a8501b","Items shown") ?? "Items shown")}</strong><span>${description}</span></div><button type="button" data-doc-category-close aria-label="${(globalThis.PlatformLanguage?.htmlText("docs","m_05f07e7d7b5c38","Close filters") ?? "Close filters")}"><i class="fas fa-xmark"></i></button></div><section class="fm-doc-filter-section"><div class="fm-doc-filter-section-head"><span><i class="fas fa-folder-open"></i><strong>${(globalThis.PlatformLanguage?.htmlText("docs","m_5d7c7ad6033624","Documents") ?? "Documents")}</strong><em>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("docs","m_1e1c07222eea9e",`${v0} of ${v1}`,{v0,v1}) ?? `${v0} of ${v1}`)(visible.size,categories.length)}</em></span><button type="button" data-doc-category-all data-doc-category-action="${String(allShown ? 'none' : 'all')}">${String(allShown ? 'Hide all' : 'Show all')}</button></div><div class="fm-doc-filter-options">${String(categories.map((category) => `<button type="button" class="fm-doc-filter-option${visible.has(category.id) ? ' active' : ''}" data-doc-category-toggle="${category.id}" aria-pressed="${visible.has(category.id) ? 'true' : 'false'}"><span class="fm-doc-filter-check"><i class="fas fa-check"></i></span><i class="fas ${category.icon}"></i><span>${escapeHtml(category.label)}</span><small class="fm-doc-filter-count">${counts[category.id] || 0}</small></button>`).join(''))}</div></section></div>`;
  }
  // A one-category gallery's Filter menu (GP-511): a section per filter, All and its options, each with its count.
  function filterMenuHtml(filters, values, counts){
    const sections = filters.map((filter) => {
      const tally = counts[filter.id] || {};
      const listed = (Array.isArray(filter.options) ? filter.options : []).map((option) => ({ id:cleanText(option?.id), label:firstText(option?.label, option?.id), icon:cleanText(option?.icon) })).filter((option) => option.id);
      const seen = new Set(listed.map((option) => option.id));
      Object.keys(tally).filter((id) => !seen.has(id)).sort((a, b) => tally[b] - tally[a]).forEach((id) => listed.push({ id, label:firstText(filter.labelOf?.(id), id) }));
      const chosen = cleanText(values[filter.id]);
      const total = Object.values(tally).reduce((sum, n) => sum + n, 0);
      const option = (id, label, count, icon = '') => `<button type="button" class="fm-doc-filter-option${chosen === id ? ' active' : ''}" data-doc-filter="${escapeHtml(filter.id)}" data-doc-filter-value="${escapeHtml(id)}" aria-pressed="${chosen === id ? 'true' : 'false'}"><span class="fm-doc-filter-check"><i class="fas fa-check"></i></span><i class="fas ${escapeHtml(icon)}" aria-hidden="true"></i><span>${escapeHtml(label)}</span><small class="fm-doc-filter-count">${count}</small></button>`;
      const chosenLabel = listed.find((entry) => entry.id === chosen)?.label || docsText('docs_filter_all', 'All');
      return `<section class="fm-doc-filter-section"><div class="fm-doc-filter-section-head"><span><i class="fas ${escapeHtml(cleanText(filter.icon) || 'fa-filter')}"></i><strong>${escapeHtml(firstText(filter.label, filter.id))}</strong><em>${escapeHtml(chosenLabel)}</em></span>${chosen ? `<button type="button" data-doc-filter="${escapeHtml(filter.id)}" data-doc-filter-value="">${escapeHtml(docsText('docs_filter_clear', 'Clear'))}</button>` : ''}</div><div class="fm-doc-filter-options">${option('', docsText('docs_filter_all', 'All'), total)}${listed.map((entry) => option(entry.id, entry.label, tally[entry.id] || 0, entry.icon)).join('')}</div></section>`;
    }).join('');
    return `<div class="fm-doc-filter-menu" data-doc-filter-menu><div class="fm-doc-filter-head"><div><strong>${escapeHtml(docsText('docs_filters', 'Filters'))}</strong></div><button type="button" data-doc-category-close aria-label="${(globalThis.PlatformLanguage?.htmlText("docs","m_05f07e7d7b5c38","Close filters") ?? "Close filters")}"><i class="fas fa-xmark"></i></button></div>${sections}</div>`;
  }
  function galleryEmptyCopy(availableDocs, inFolder){
    return {
      emptyTitle:inFolder ? docsText('docs_folder_empty', 'This folder is empty') : (availableDocs.length ? 'No matching documents' : 'No documents yet'),
      emptyMessage:inFolder
        ? docsText('docs_folder_empty_hint', 'Drag documents here, or Move them in. New makes a document in this folder.')
        : availableDocs.length
          ? 'Choose another document category from the Shown menu.'
          : (canCreateDocuments() ? 'Create a proposal, invoice, or contract — or upload existing files.' : 'Upload PDFs or project files here.')
    };
  }
  function renderGrid(root){
    const required = state.docs.filter((doc) => doc.required && doc.interactive === false);
    const availableDocs = galleryEntries();
    const categoryCounts = Object.fromEntries(DOCUMENT_CATEGORIES.map((category) => [category.id, availableDocs.filter((doc) => documentCategory(doc) === category.id).length]));
    const galleryDocs = visibleGalleryEntries();
    const withFolders = foldersActive();
    const inFolder = withFolders && !!folders.current;
    closeFolderMenu();
    // The embedded engine's editor + inline-create surfaces live inside this
    // wrapper — detach them before rewriting the gallery markup and re-attach
    // afterwards.
    [state.engineHost, state.createHost].forEach((el) => { if (el && root.contains(el)) el.remove(); });
    const reattachHosts = () => {
      if (state.createHost) root.appendChild(state.createHost);
      if (state.engineHost) root.appendChild(state.engineHost);
    };
    state.gallery = null;
    state.galleryEl = null;
    if (state.loading) {
      root.classList.remove('shared-media');
      root.innerHTML = `<div class="fm-doc-empty"><i class="fas fa-circle-notch fa-spin"></i><strong>${(globalThis.PlatformLanguage?.htmlText("docs","m_34768a8382fa48","Loading documents") ?? "Loading documents")}</strong></div>`;
      reattachHosts();
      return;
    }
    root.classList.add('shared-media');
    root.innerHTML = `${required.length ? `<div class="fm-doc-requirements"><i class="fas fa-circle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("docs","m_aaf584b78a6e0d","Required documents") ?? "Required documents")}</strong>${String(required.map((doc) => `<span class="fm-doc-requirement">${escapeHtml(doc.title)}</span>`).join(''))}</div>` : ''}<div class="fm-docs-gallery" data-doc-gallery></div><input type="file" data-doc-upload-input multiple accept="${escapeHtml(ACCEPT)}" hidden>${state.categoryMenuOpen ? categoryMenuHtml(state.visibleDocumentCategories, categoryCounts, `${(globalThis.PlatformLanguage?.htmlText("docs","m_db1efbf4b2ef87","Choose the document categories in this project.") ?? "Choose the document categories in this project.")}`) : ''}`;
    reattachHosts();
    const gallery = root.querySelector('[data-doc-gallery]');
    const input = root.querySelector('[data-doc-upload-input]');
    if (!Portal.PhotoFeed?.mountProjectGallery) {
      gallery.innerHTML = `<div class="fm-doc-empty"><i class="fas fa-folder-open"></i><strong>${(globalThis.PlatformLanguage?.htmlText("docs","m_78c1804ef2f854","Document browser unavailable") ?? "Document browser unavailable")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("docs","m_353ae41f38fb1a","The shared media gallery is not loaded.") ?? "The shared media gallery is not loaded.")}</span></div>`;
      return;
    }
    state.galleryEl = gallery;
    state.gallery = Portal.PhotoFeed.mountProjectGallery(gallery, {
      project:{ ...project(), photos:galleryDocs.map(documentPhoto) },
      photos:galleryDocs.map(documentPhoto),
      title:'',
      icon:'fa-folder-open',
      itemNoun:'document',
      uploadLabel:'Upload',
      initialDensity:state.viewMode === 'list' ? 'list' : (state.galleryDensity === 'list' ? 'loose' : state.galleryDensity),
      extraDensityModes:[{ id:'list', label:(globalThis.PlatformLanguage?.text("docs","m_db473980ea71b2","List") ?? "List"), icon:'list' }],
      // Documents are few: tiles sit together with their dates on them; only
      // the list view splits them into days.
      groupByDay:(density) => density === 'list',
      searchPlaceholder:'Search documents, types, or dates',
      emptyIcon:inFolder ? 'fa-folder-open' : 'fa-file-medical',
      ...galleryEmptyCopy(availableDocs, inFolder),
      // Folders (GP-272): where you are, and this folder's folders, above its documents.
      introHtml:foldersIntroHtml,
      ...(withFolders && finePointer() ? { onItemDragStart:startDocumentDrag } : {}),
      enableProjectLinks:false,
      projectLinkEnabled:false,
      includeReceipts:state.visibleDocumentCategories.has('receipt'),
      // Tick documents (on hover, or a long press on a phone) to act on several at once (GP-21).
      downloadEnabled:false,
      deleteEnabled:false,
      selectionActions:[
        ...(withFolders ? [{ id:'move', label:docsText('docs_folder_move', 'Move'), icon:'fa-folder-open', showLabel:true, onClick:(items, selection) => moveSelected(items, selection) }] : []),
        { id:'trash', label:docsText('docs_trash_action', 'Move to trash'), icon:'fa-trash', className:'danger', showLabel:true, onClick:(items, selection) => trashSelectedDocs(items, selection) }
      ],
      tileClass:'fm-document-tile loaded',
      renderThumbnail:documentThumbnailHtml,
      renderTileMeta:documentTileMeta,
      renderGroupUploaders:(group) => `<i class="fas fa-folder-open"></i> ${group.items.length} document${group.items.length === 1 ? '' : 's'}`,
      itemIdentity:(item) => docId(documentFromItem(item)),
      initialItemId:state.viewerOpen ? firstText(window.Portal?.navigation?.read?.().document) : '',
      onOpenItem:({ item, fromRoute }) => {
        const doc = documentFromItem(item);
        // SmartDoc instances open through the embedded engine (editor for live
        // documents, rendered preview for uploads/receipts) — never the media
        // viewer. Media references keep the existing markup viewer.
        if (doc.engine_document) return openEngineDoc(doc);
        const index = viewableDocs().findIndex((entry) => docId(entry) === docId(doc));
        if (index >= 0) return openViewer(index, { fromRoute });
        return null;
      },
      onUpload:() => input?.click(),
      toolbarActions:[{
        id:'shown',
        label:(globalThis.PlatformLanguage?.text("docs","m_092ad4c2ce9c6b","Shown") ?? "Shown"),
        icon:'fa-sliders',
        tooltip:(globalThis.PlatformLanguage?.text("docs","m_13e4411a7a8b4f","Choose documents shown") ?? "Choose documents shown"),
        showLabel:true,
        active:state.categoryMenuOpen || state.visibleDocumentCategories.size < DOCUMENT_CATEGORIES.length,
        onClick:() => { state.categoryMenuOpen = !state.categoryMenuOpen; render(); }
      }, ...(canCreateDocuments() ? [{
        id:'new_document',
        label:(globalThis.PlatformLanguage?.text("docs","m_96834d2fc9c9a5","New") ?? "New"),
        icon:'fa-plus',
        tooltip:withFolders ? docsText('docs_new_tooltip', 'New document or folder') : (globalThis.PlatformLanguage?.text("docs","m_4e93753901b18e","New document") ?? "New document"),
        showLabel:true,
        // On a phone this is the only New/Upload button: the New dialog
        // offers Upload beside Scan (the desktop keeps its own Upload).
        // With folders on, Folder is in the same dialog, no menu first (GP-277); startNewDocument adds it.
        onClick:() => startNewDocument({
          onUploadFiles:() => input?.click(),
          onAddFiles:(files) => addFiles(files)
        })
      }] : (withFolders ? [{
        id:'new_folder',
        label:docsText('docs_new_folder', 'Folder'),
        icon:'fa-folder-plus',
        tooltip:docsText('docs_folder_new', 'New folder'),
        showLabel:true,
        onClick:() => createFolder()
      }] : []))],
      onDensityChange:(density) => {
        state.galleryDensity = density;
        try { localStorage.setItem(densityPreferenceKey(),density); } catch {}
        setDocumentView(density === 'list' ? 'list' : 'tiles', { render:false });
      }
    });
    if (withFolders) bindFolders(gallery);
  }
  function bind(root){
    root.querySelector('[data-doc-refresh]')?.addEventListener('click', () => loadDocs());
    root.querySelector('.fm-doc-upload input')?.addEventListener('change', (event) => {
      addFiles(event.target.files);
      event.target.value = '';
    });
    root.querySelector('[data-doc-upload-input]')?.addEventListener('change', (event) => {
      addFiles(event.target.files);
      event.target.value = '';
    });
    root.querySelectorAll('[data-doc-category-toggle]').forEach((button) => button.addEventListener('click', () => {
      const category = button.dataset.docCategoryToggle || '';
      if (!DOCUMENT_CATEGORIES.some((entry) => entry.id === category)) return;
      if (state.visibleDocumentCategories.has(category)) state.visibleDocumentCategories.delete(category);
      else state.visibleDocumentCategories.add(category);
      render();
    }));
    root.querySelector('[data-doc-category-all]')?.addEventListener('click', () => {
      state.visibleDocumentCategories = root.querySelector('[data-doc-category-all]')?.dataset.docCategoryAction === 'none'
        ? new Set()
        : new Set(DOCUMENT_CATEGORIES.map((category) => category.id));
      render();
    });
    root.querySelector('[data-doc-category-close]')?.addEventListener('click', () => {
      state.categoryMenuOpen = false;
      render();
    });
    root.querySelector('.fm-doc-size input')?.addEventListener('input', (event) => {
      state.tileSize = Number(event.target.value || 128) || 128;
      render();
    });
    root.querySelectorAll('[data-doc-view]').forEach((button) => {
      button.addEventListener('click', () => setDocumentView(button.dataset.docView));
    });
    root.querySelectorAll('[data-doc-index]').forEach((el) => {
      el.addEventListener('click', (event) => {
        const remove = event.target.closest('[data-doc-remove]');
        if (remove) return removeDoc(state.docs.find((doc) => docId(doc) === remove.dataset.docRemove));
        const doc = state.docs[Number(el.dataset.docIndex || 0)];
        if (event.target.closest('[data-doc-related]')) return openRelated(doc);
        const index = viewableDocs().findIndex((item) => docId(item) === docId(doc));
        if (index >= 0) openViewer(index);
      });
    });
  }
  function render(){
    if (!state.active && !state.viewerOpen && !state.loading) return;
    const root = resolveRoot();
    if (!root) return;
    if (state.activeViewer) return;
    renderGrid(root);
    bind(root);
    mountDocumentPreviews(root);
    state.renderedFrame = galleryFrameKey();
    state.renderedKey = galleryKey();
  }
  // What frames the gallery: everything it is drawn from except the documents themselves.
  function galleryFrameKey(){
    try { return JSON.stringify([projectId(), state.loading, state.viewMode, state.galleryDensity, state.categoryMenuOpen, [...state.visibleDocumentCategories], state.docs.filter((doc) => doc.required && doc.interactive === false).map((doc) => cleanText(doc.title)), canCreateDocuments(), foldersActive() ? [folders.current, folders.list, folders.placements] : null]); }
    catch { return ''; }
  }
  // Everything the gallery is drawn from, the documents as drawn (drawnDocumentKey): a read that brings back fresh
  // signed URLs or read times is no change (GP-408).
  function galleryKey(){
    return `${galleryFrameKey()}\u0000${galleryEntries().map((doc) => drawnDocumentKey(doc, state)).join('\u0000')}`;
  }
  // A read that changed nothing leaves the gallery alone. One that changed only documents patches the gallery in place
  // (setItems swaps the tiles that changed), so its scroll, search, previews and selection stay; anything else that
  // frames it (view, Shown, folders, required documents) draws it again. docs/architecture/incremental-refresh.md
  function renderIfChanged(){
    const root = resolveRoot();
    const gallery = root?.querySelector('[data-doc-gallery]');
    const key = galleryKey();
    if (state.renderedKey && state.renderedKey === key && gallery) return;
    if (gallery && gallery === state.galleryEl && state.gallery?.setItems && state.renderedFrame === galleryFrameKey() && (state.active || state.viewerOpen) && !state.activeViewer) {
      patchGallery(root);
      state.renderedKey = key;
      return;
    }
    render();
  }
  function patchGallery(root){
    const availableDocs = galleryEntries();
    const counts = Object.fromEntries(DOCUMENT_CATEGORIES.map((category) => [category.id, availableDocs.filter((doc) => documentCategory(doc) === category.id).length]));
    state.gallery.setItems(visibleGalleryEntries().map(documentPhoto), {
      includeReceipts:state.visibleDocumentCategories.has('receipt'),
      ...galleryEmptyCopy(availableDocs, foldersActive() && !!folders.current)
    });
    root.querySelectorAll('[data-doc-category-toggle]').forEach((button) => {
      const count = button.querySelector('.fm-doc-filter-count');
      const text = String(counts[button.dataset.docCategoryToggle] || 0);
      if (count && count.textContent !== text) count.textContent = text;
    });
  }
  function reset(){
    closeViewer(false, { fromRoute:true });
    destroyEngine();
    state.docs = [];
    state.reportAssets = null;
    state.uploadedDocs = [];
    state.invoices = [];
    state.visibleDocumentCategories = new Set(DOCUMENT_CATEGORIES.map((category) => category.id));
    state.categoryMenuOpen = false;
    state.loadedForProjectId = '';
    clearFolders();
    render();
  }
  function unmount(){
    previewCleanup();
    closeViewer(false, { fromRoute:true });
    destroyEngine();
    state.mounted = false;
    state.panelRoot = null;
  }
  function context(){
    return { ...state, docs: [...state.docs] };
  }

  function applyDocumentRoute(route = window.Portal?.navigation?.read?.() || {}){
    if (!route.project || route.projectTab !== 'docs' || !state.mounted) return;
    state.viewMode = route.documentView === 'list' ? 'list' : 'tiles';
    const requested = firstText(route.document);
    if (foldersActive()) {
      // Back and forward walk the folders; a linked document opens in its own folder.
      const linked = requested ? allViewableDocs().find((doc) => docId(doc) === requested) : null;
      const folder = linked ? placementOf(linked) : firstText(route.documentFolder);
      folders.current = folderById(folder) ? folder : '';
    }
    if (!requested) {
      if (state.viewerOpen) closeViewer(false, { fromRoute:true });
    } else {
      const index = viewableDocs().findIndex((doc) => docId(doc) === requested);
      if (index >= 0 && (!state.viewerOpen || state.viewerIndex !== index)) openViewer(index, { fromRoute:true });
    }
    render();
  }

  // Doc-first workflows (global New button → "New Proposal"/"New Invoice"/…):
  // mount the embedded engine if needed, then open its create wizard with the
  // requested prefill ({ document_type }). options.standalone allows mounting
  // with no project (org-scoped documents attached to a project later).
  // Returns false when the engine is unavailable (capability off).
  // options.onFinish(doc|null) takes the person back to the host that asked once they are done with the document
  // (they leave it, or close Send's Done), or close the wizard without starting one; not to this tab's list.
  async function openNewDocument(prefill = {}, options = {}){
    try { await ensureEngine({ standalone: options.standalone === true }); } catch (error) { /* denied or unavailable */ }
    if (!state.engineApi) return false;
    state.engineApi.openCreateModal(prefill && typeof prefill === 'object' ? prefill : {}, typeof options.onFinish === 'function' ? { onFinish: options.onFinish } : {});
    return true;
  }

  /** Doc-first flows: render the create wizard INLINE into the right panel
   *  (over the gallery) instead of a floating modal. Typed prefills land on
   *  the params step; generic opens the type selector. */
  async function openNewDocumentInline(prefill = {}, options = {}){
    try { await ensureEngine({ standalone: options.standalone === true }); } catch (error) { /* denied or unavailable */ }
    if (!state.engineApi?.openCreateInline) return openNewDocument(prefill, options);
    const wrap = resolveRoot();
    if (!wrap) return false;
    removeCreateHost();
    const host = document.createElement('div');
    host.dataset.docsCreateHost = '';
    host.style.cssText = 'position:absolute;inset:0;z-index:30;background:#fff;overflow:hidden;';
    wrap.appendChild(host);
    state.createHost = host;
    state.engineApi.openCreateInline(host, prefill && typeof prefill === 'object' ? prefill : {}, {
      onClose: () => {
        if (state.createHost === host) state.createHost = null;
        host.remove();
        if (!state.viewerOpen) render();
      }
    });
    return true;
  }

  /** The engine document currently open in the embedded editor (or null). */
  function currentEngineDoc(){
    return state.engineApi?.getCurrentDoc?.() || null;
  }

  /** Documents created this session that have no project yet (standalone
   *  doc-first mode) — the set adoptProject() attaches when a project lands. */
  function standaloneEngineDocs(){
    return (state.engineApi?.getDocs?.() || []).filter((doc) => doc && doc.id && !firstText(doc.project_id));
  }

  /** Open a specific engine document in the embedded editor. options.standalone
   *  mounts the engine with no project (draft resume flows); options.onFinish
   *  as openNewDocument's, once the person leaves the document. */
  async function openEngineDocument(record, options = {}){
    if (!record || typeof record !== 'object') return false;
    try { await ensureEngine({ standalone: options.standalone === true }); } catch (error) { /* denied or unavailable */ }
    if (!state.engineApi) return false;
    state.engineApi.openDocument(record, typeof options.onFinish === 'function' ? { onFinish: options.onFinish } : {});
    return true;
  }

  /** Opens the documents' own send dialog (email with a portal link and the PDF) for an engine document. */
  async function sendEngineDocument(record){
    if (!record || typeof record !== 'object' || !record.id) return false;
    try { await ensureEngine(); } catch (error) { /* denied or unavailable */ }
    if (!state.engineApi?.openSendModal) return false;
    state.engineApi.openSendModal(record);
    return true;
  }

  /** Doc-first handoff: the tab's project just got established (picked or
   *  created). Remount the engine under the project, attach the standalone
   *  document that was being worked on (options.document overrides the live
   *  capture for flows that reopen the whole modal), and reopen it in the
   *  editor. Returns the adopted document, or null when there was none. */
  async function adoptProject(options = {}){
    const current = (options.document && typeof options.document === 'object' ? options.document : null) || currentEngineDoc();
    // Every standalone doc from this session attaches — not only the one open
    // in the editor (the user may have backed out to the list first).
    const captured = Array.isArray(options.documents) ? options.documents.filter((doc) => doc && doc.id) : [];
    const adoptList = [...(captured.length ? captured : standaloneEngineDocs())];
    if (current?.id && !adoptList.some((doc) => cleanText(doc.id) === cleanText(current.id))) adoptList.push(current);
    const pid = projectId();
    if (!pid) return null;
    if (state.engineProjectId !== pid || !state.engineApi) {
      destroyEngine();
      try { await ensureEngine(); } catch (error) { /* denied or unavailable */ }
    }
    if (!state.engineApi) return null;
    for (const doc of adoptList) {
      if (firstText(doc.project_id)) continue;
      try {
        await window.DocumentsAPI?.documents?.patch?.(orgId(), doc.id, { project_id: pid });
        doc.project_id = pid;
      } catch (error) {
        console.warn('Could not attach the document to the project', error);
      }
    }
    state.engineApi.refresh?.();
    const reopen = (current?.id ? current : adoptList[adoptList.length - 1]) || null;
    if (reopen?.id) state.engineApi.openDocument({ ...reopen, project_id: pid });
    return reopen?.id ? reopen : null;
  }

  const api = {
    mount,
    setActive,
    activate: (context = {}) => setActive(true, context),
    deactivate: (context = {}) => setActive(false, context),
    render,
    reset,
    unmount,
    context,
    loadDocs,
    openNewDocument,
    openNewDocumentInline,
    currentEngineDoc,
    standaloneEngineDocs,
    openEngineDocument,
    sendEngineDocument,
    adoptProject,
    panelHtml,
    mountFileGallery,
    mountDocumentGallery,
    // Document covers in another surface's own tiles (the Customer portal tab's documents, GP-242).
    mountDocumentPreviews
  };

  Portal.modules = Portal.modules || {};
  Portal.modules.projectDocsTab = api;
  Portal.ProjectDocsTab = api;
  window.Portal?.navigation?.registerHandler?.('project-documents-route', { priority:600, apply:applyDocumentRoute });

  let registered = false;

  function registerDocsApp(){
    if (registered || !runtime?.registerApp || !projectDocsEnabled()) return;
    runtime.registerApp({
      id: 'project.docs',
      kind: 'project_modal_app',
      title: (globalThis.PlatformLanguage?.text("docs","m_87d1844aa0e8e0","Project Docs") ?? "Project Docs"),
      label: (globalThis.PlatformLanguage?.text("docs","m_e1f126038d5b27","Docs") ?? "Docs"),
      icon: 'fa-folder-open',
      order: 25,
      visible: true,
      surfaces: ['project_modal'],
      regions: ['main'],
      requiresContext: ['project'],
      enabled: projectDocsEnabled,
      panelHtml,
      mount: (context = {}) => mount(context)
    });
    registered = true;
  }

  function syncRegistration(){
    // Capability flips can re-enable the embedded engine mount; retry it for
    // an already-active tab (the first attempt may have failed closed while
    // capability state was still loading).
    state.engineDenied = false;
    if (projectDocsEnabled()) {
      registerDocsApp();
      if (state.mounted && state.active && !state.engineApi) {
        const pending = ensureEngine();
        if (pending?.then) pending.then(() => { if (!state.viewerOpen) render(); });
      }
      return;
    }
    if (!registered) return;
    runtime?.unregisterApp?.('project.docs');
    registered = false;
    state.active = false;
    closeViewer(false, { fromRoute:true });
  }

  syncRegistration();
  window.addEventListener('fm:app-flags:updated', syncRegistration);
  // Folders follow their flag (documents.project_folders) without reopening the window.
  window.addEventListener('fm:app-flags:updated', () => {
    if (!state.mounted || !state.active || foldersEnabled() === foldersActive()) return;
    loadFolders().then(() => { if (!state.viewerOpen) renderIfChanged(); });
  });
  // Another app wrote a document for this project (a work order from the Project tab): the embedded engine reads its
  // list again, so the new document is in the gallery without reopening the window.
  window.addEventListener('fm:documents:refresh', (event) => {
    const pid = firstText(event?.detail?.project_id);
    if (pid && pid !== projectId()) return;
    try { state.engineApi?.refresh?.(); } catch (_) { /* engine optional */ }
  });
})();
