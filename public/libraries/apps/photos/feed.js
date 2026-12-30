/* public/libraries/apps/photos/feed.js
 * Photos helpers other apps call (Portal.PhotoFeed): the media picker, thumbnails and video posters, photos waiting on this
 * device, moving photos to the trash and back, and the organization's trash. The photos themselves are drawn by
 * libraries/view-kinds (docs/architecture/feed-views.md).
 */
(function(){
  if (!window.Portal) return;
  const { escapeHtml, injectCSS } = window.Portal.util;
  const { showToast } = window.Portal.ui;
  const APP = window.Portal.cfg || window.__APP || {};
  const PROJECT_CONFIG_MODULE_ID = 'project_configuration';
  const state = { projects:[], loaded:false, thumbnailStatus:new Map() };
  let branchProjectConfig = { title_mode: 'all_contacts' };
  const markupThumbnailRevisions = new Map();
  const markupPresence = new Map();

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
  function documentUrl(doc = {}){
    const mediaId = firstText(doc.media_id, doc.mediaId);
    if (mediaId && window.PlatformAPI?.media?.fileUrl) return window.PlatformAPI.media.fileUrl(orgId(), mediaId, 'original');
    return firstText(doc.url, doc.href, doc.src);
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
  function userActivityEnabled(){
    const appFlags = window.Portal?.appFlags;
    const value = appFlags?.value?.('platform', 'user_activity', undefined);
    if (typeof value === 'boolean') return value;
    return !!appFlags?.has?.('platform', 'user_activity');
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
  function itemTags(item = {}){
    const meta = item.photo?.metadata && typeof item.photo.metadata === 'object' ? item.photo.metadata : {};
    return [...new Set([...(Array.isArray(item.photo?.tags) ? item.photo.tags : []), ...(Array.isArray(meta.tags) ? meta.tags : [])].map(cleanText).filter(Boolean))];
  }
  // GP-267: what a vision model saw in each photo (platform/media_descriptions.ts), by media id. The Feed's catalog
  // carries it on each media record; the project gallery reads its project's records once (loadAiDescriptions).
  const aiDescriptions = new Map();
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
  // GP-519: a tile (Mosaic, Small and Large tiles) is mostly picture, with a short caption beneath: who and when, then
  // the customer and the address. No sentence ("... uploaded a photo"): the picture or the card says what happened.
  const feedNoDash = (value) => cleanText(value).replace(/\s*\u2014\s*/g, ' \u00b7 ');
  // titled: a file with no picture shows its title under the icon (the badge already names its type).
  function documentPreviewHtml(doc = {}, titled = false){
    const url = documentUrl(doc);
    const image = cleanText(doc.content_type || doc.mime_type).startsWith('image/') || /\.(png|jpe?g|webp|gif)(?:$|[?#])/i.test(firstText(doc.file_name, url));
    const thumbnail = doc.media_id && window.PlatformAPI?.media?.thumbnailUrl ? window.PlatformAPI.media.thumbnailUrl(orgId(), doc.media_id, 480) : url;
    if (image && thumbnail) return `<img loading="lazy" src="${escapeHtml(thumbnail)}" alt="${escapeHtml(doc.title || (globalThis.PlatformLanguage?.text("photos","m_9c9b98b1f4e8c9","Document") ?? "Document"))}">`;
    const title = titled ? feedNoDash(doc.title) : '';
    return `<span class="pf-document-icon" style="--feed-doc-color:${escapeHtml(doc.color || '#64748b')}"><i class="fas ${escapeHtml(doc.icon || 'fa-file-lines')}"></i>${title ? `<strong class="pf-document-name">${escapeHtml(title)}</strong>` : `<small>${escapeHtml(doc.type_label || 'Document')}</small>`}</span>`;
  }
  async function saveProjectPhotos(project, photos, metadata = {}){
    const oid = orgId();
    const projectId = cleanText(project?.id);
    if (!oid || !projectId) throw new Error('Project is missing.');
    const library = photoLibrary();
    if (library?.savePhotos) return library.savePhotos(oid, projectId, project, photos, metadata);
    return window.PlatformAPI?.projects?.save?.(oid, projectId, { ...(project || {}), photos, updated_at: new Date().toISOString() }, metadata);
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
    window.dispatchEvent(new CustomEvent('fm:photos:changed', { detail: { action, ids: items.map((item) => offlineMediaId(item.photo)).filter(Boolean), count: affectedPhotos, bytes: affectedBytes } }));
    return { count: affectedPhotos, bytes: affectedBytes };
  }
  // Asks before a trash or a permanent delete (restore needs no question).
  async function confirmPhotoMutation(action, count, empty = false){
    if (action === 'trash') return !!(await (window.PlatformUI?.confirm?.(((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_25d73fd9f0ab17",`Move ${v0} media item${v1} to trash? They will still count toward storage until the trash is emptied.`,{v0,v1}) ?? `Move ${v0} media item${v1} to trash? They will still count toward storage until the trash is emptied.`)(count,count === 1 ? '' : 's'), {
      title: (globalThis.PlatformLanguage?.text("photos","m_f46cc145599314","Delete Media") ?? "Delete Media"), okLabel: 'Move to Trash', cancelLabel: 'Cancel', danger: true
    }) || Promise.resolve(confirm(((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_816965d2c9412c",`Move ${v0} media item${v1} to trash?`,{v0,v1}) ?? `Move ${v0} media item${v1} to trash?`)(count,count === 1 ? '' : 's')))));
    if (action === 'hard_delete') return !!(await (window.PlatformUI?.confirm?.(((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_9b90c1a8e966ac",`Permanently delete ${v0} media item${v1}? This cannot be undone.`,{v0,v1}) ?? `Permanently delete ${v0} media item${v1}? This cannot be undone.`)(count,count === 1 ? '' : 's'), {
      title: empty ? (globalThis.PlatformLanguage?.text("photos","m_b46b81caf87da4","Empty Trash") ?? "Empty Trash") : (globalThis.PlatformLanguage?.text("feed_views","photos_delete_forever","Delete forever") ?? "Delete forever"), okLabel: 'Delete Forever', cancelLabel: 'Cancel', danger: true
    }) || Promise.resolve(confirm(((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_f2c5d6c4baea41",`Permanently delete ${v0} media item${v1}?`,{v0,v1}) ?? `Permanently delete ${v0} media item${v1}?`)(count,count === 1 ? '' : 's')))));
    return true;
  }
  function photoMutationToast(action, count){
    const s = count === 1 ? '' : 's';
    if (action === 'trash') showToast?.((globalThis.PlatformLanguage?.text("photos","m_e6ced0d83aa8e5","Moved to trash") ?? "Moved to trash"), ((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_43d21e107c88ec",`${v0} media item${v1} moved.`,{v0,v1}) ?? `${v0} media item${v1} moved.`)(count,s), true);
    if (action === 'restore') showToast?.((globalThis.PlatformLanguage?.text("photos","m_098dff4e70719e","Restored") ?? "Restored"), ((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_32b7225187968f",`${v0} media item${v1} restored.`,{v0,v1}) ?? `${v0} media item${v1} restored.`)(count,s), true);
    if (action === 'hard_delete') showToast?.((globalThis.PlatformLanguage?.text("photos","m_3f67e34639ad71","Deleted forever") ?? "Deleted forever"), ((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_11aab462b7e7b1",`${v0} media item${v1} removed.`,{v0,v1}) ?? `${v0} media item${v1} removed.`)(count,s), true);
  }
  async function hardDeleteItems(items = [], options = {}){
    if (!items.length) return { count: 0, bytes: 0 };
    if (!(await confirmPhotoMutation('hard_delete', items.length, options.empty))) return { count: 0, bytes: 0 };
    const result = await mutatePhotoItems(items, 'hard_delete', options);
    photoMutationToast('hard_delete', result.count);
    return result;
  }
  window.addEventListener('fm:project-config:updated', (event) => {
    branchProjectConfig = normalizeProjectConfig(event?.detail || {});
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
  loadBranchProjectConfig().catch(() => null);
  window.PlatformOffline?.on?.('discarded', (entry) => {
    if (entry?.write !== 'media.update') (entry?.records || []).forEach((record) => offlineWaiting.delete(cleanText(record)));
    // A rename or a tag made on a photo whose upload was thrown away has nothing left to change.
    if (entry?.contract === 'media' && entry.write === 'media.upload') {
      (entry.records || []).forEach((record) => {
        Promise.resolve(window.PlatformOffline?.pending?.({ record })).then((entries) => (entries || []).filter((other) => other.write === 'media.update').forEach((other) => window.PlatformOffline.discard(other.id))).catch(() => {});
      });
    }
  });
  function injectStyles(){
    injectCSS('photos_feed', `
      .pf-action{height:34px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;padding:0 11px;font-size:12px;font-weight:900;cursor:pointer}
      .pf-action.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .pf-action.danger{border-color:#fecdca;color:#b42318;background:#fff5f5}
      .pf-action.danger:hover{background:#fee4e2}
      .pf-grid{display:grid;gap:6px;padding:8px}
      .pf-document-icon{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:9px;background:color-mix(in srgb,var(--feed-doc-color) 7%,#fff);color:var(--feed-doc-color)}
      .pf-document-icon i{font-size:36px}
      .pf-document-icon small{font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em}
      .pf-thumb{position:relative;aspect-ratio:1;border:2px solid transparent;border-radius:7px;overflow:hidden;background:#f2f4f7;padding:0;cursor:pointer;transition:transform .16s ease,border-color .16s ease,box-shadow .16s ease;user-select:none;-webkit-user-drag:none}
      .pf-thumb::before{content:'';position:absolute;left:50%;top:50%;z-index:1;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:999px;border:3px solid rgba(148,163,184,.32);border-top-color:var(--primary,#d93025);animation:pfSpin .8s linear infinite}
      .pf-thumb.loaded::before,.pf-thumb.error::before,.pf-thumb.video-placeholder::before{display:none}
      .pf-thumb.error::after{content:'\\f03e';font-family:'Font Awesome 6 Free';font-weight:900;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);color:#98a2b3;font-size:22px}
      .pf-thumb img{width:100%;height:100%;object-fit:cover;display:block;opacity:0;transition:opacity .18s ease,transform .18s ease;user-select:none;-webkit-user-drag:none;pointer-events:none}
      .pf-thumb.loaded img{opacity:1}
      .pf-thumb:hover img{transform:scale(1.04)}
      .pf-video-placeholder{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:linear-gradient(110deg,#eef0f3 30%,#f8f9fb 50%,#eef0f3 70%) 0 0/250% 100%;color:#98a2b3;font-size:20px;animation:pfVideoShimmer 1.4s ease-in-out infinite}
      .pf-video-placeholder i{opacity:0;transition:opacity .18s ease}
      .pf-thumb.video-placeholder .pf-video-placeholder{animation:none;background:#eef0f3}
      .pf-thumb.video-placeholder .pf-video-placeholder i{opacity:1}
      @keyframes pfVideoShimmer{from{background-position:100% 0}to{background-position:-150% 0}}
      .pf-video-badge{position:absolute;right:8px;bottom:8px;z-index:2;width:30px;height:30px;border-radius:999px;background:rgba(15,23,42,.78);color:#fff;display:flex;align-items:center;justify-content:center;font-size:11px;box-shadow:0 8px 16px rgba(15,23,42,.16);pointer-events:none}
      .pf-thumb.selected{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.18)}
      .pf-thumb.selected img{transform:scale(.95)}
      .pf-select{position:absolute;top:7px;left:7px;z-index:3;width:24px;height:24px;border-radius:8px;border:1px solid rgba(255,255,255,.76);background:rgba(15,23,42,.56);color:#fff;display:flex;align-items:center;justify-content:center;opacity:0;cursor:pointer;backdrop-filter:blur(10px)}
      .pf-thumb:hover .pf-select{opacity:1}
      .pf-select i{font-size:12px;opacity:0}
      .pf-thumb.selected .pf-select{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .pf-thumb.selected .pf-select i{opacity:1}
      .pf-thumb-meta{position:absolute;left:0;right:0;bottom:0;padding:18px 7px 7px;background:linear-gradient(transparent,rgba(0,0,0,.68));color:#fff;font-size:11px;text-align:left;opacity:0;transition:.16s ease}
      .pf-thumb:hover .pf-thumb-meta{opacity:1}
      @keyframes pfSpin{to{transform:rotate(360deg)}}
      .pf-thumb video{width:100%;height:100%;object-fit:cover;display:block;opacity:0;transition:opacity .18s ease,transform .18s ease;user-select:none;-webkit-user-drag:none;pointer-events:none}
      .pf-thumb.loaded video{opacity:1}
      .pf-thumb:hover video{transform:scale(1.04)}
      .pf-thumb.selected video{transform:scale(.95)}
      .pf-thumb.uploading::after{content:'Uploading';position:absolute;left:8px;top:8px;z-index:3;border-radius:999px;background:rgba(15,23,42,.72);color:#fff;padding:5px 8px;font-size:10px;font-weight:1000}
      .pf-thumb{-webkit-tap-highlight-color:transparent}
      .pf-thumb:active{transform:scale(.95)}
      .pf-thumb.uploading img,.pf-thumb.uploading .pf-video-placeholder{filter:saturate(.7) brightness(.82)}
      .pf-thumb.uploading::after{animation:pfUploadPulse 1.3s ease-in-out infinite}
      @keyframes pfUploadPulse{50%{opacity:.55}}
      .pf-thumb.pf-enter{animation:pfTileIn .28s cubic-bezier(.2,.8,.2,1) both}
      @keyframes pfTileIn{from{opacity:0;transform:scale(.84)}}
      .pf-thumb.pf-just-done::after{content:'\\f00c';font-family:'Font Awesome 6 Free';font-weight:900;position:absolute;left:50%;top:50%;z-index:4;width:38px;height:38px;margin:-19px 0 0 -19px;border-radius:999px;background:rgba(22,163,74,.92);color:#fff;display:flex;align-items:center;justify-content:center;font-size:16px;box-shadow:0 6px 16px rgba(15,23,42,.2);pointer-events:none;animation:pfDoneTick 1.5s ease forwards}
      @keyframes pfDoneTick{0%{opacity:0;transform:scale(.5)}16%{opacity:1;transform:scale(1.1)}28%{transform:scale(1)}72%{opacity:1}100%{opacity:0;transform:scale(.92)}}
      .pf-action:active{transform:scale(.94)}
      @media(prefers-reduced-motion:reduce){.pf-thumb.pf-enter,.pf-thumb.uploading::after,.pf-video-placeholder{animation:none!important}.pf-thumb.pf-just-done::after{display:none}.pf-thumb:active{transform:none}}
      .pf-empty{margin:56px auto;max-width:420px;text-align:center;color:#667085}
      .pf-empty i{font-size:34px;color:#98a2b3;margin-bottom:12px}
      .pf-empty strong{display:block;color:#344054;margin-bottom:5px}
      .pf-picker-modal{position:fixed;inset:0;background:rgba(15,23,42,.42);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:24px}
      .pf-picker-shell{width:min(820px,94vw);max-height:min(760px,90vh);background:#fff;border:1px solid rgba(15,23,42,.08);border-radius:18px;box-shadow:0 28px 80px rgba(15,23,42,.28);display:flex;flex-direction:column;overflow:hidden}
      .pf-picker-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:16px 18px;border-bottom:1px solid #eaecf0;background:#fff}
      .pf-picker-head strong{font-size:18px;font-weight:1000;color:#101828}
      .pf-picker-head span{display:block;margin-top:3px;color:#667085;font-size:12px;font-weight:850}
      .pf-picker-close{width:36px;height:36px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#344054;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
      .pf-picker-body{min-height:0;flex:1;overflow:auto;padding:14px;background:#fff}
      .pf-picker-grid{grid-template-columns:repeat(auto-fill,minmax(124px,1fr));padding:0}
      .pf-picker-foot{display:flex;align-items:center;gap:10px;padding:13px 18px;border-top:1px solid #eaecf0;background:#f8fafc}
      .pf-picker-foot .pf-action:disabled{opacity:.5;cursor:default}
      .pf-picker-shell.pf-picker-inline{width:100%;max-height:none;border-radius:12px;box-shadow:none}
      .pf-picker-inline .pf-picker-body{max-height:420px}
      .pf-picker-inline .pf-picker-head{padding:12px 14px}
      .pf-picker-inline .pf-picker-head strong{font-size:14px}
      .pf-picker-inline .pf-picker-foot{padding:10px 14px}
      .pf-picker-error{margin:0 18px 12px;border:1px solid #fed7aa;border-radius:12px;background:#fff7ed;color:#9a3412;padding:9px 11px;font-size:12px;font-weight:900}
      .pf-trash-modal{position:fixed;inset:0;z-index:1000000;display:grid;place-items:center;padding:28px;background:var(--fm-scrim,rgba(15,23,42,.42));animation:pfTrashIn .18s ease-out}
      .pf-trash-shell{position:relative;width:min(1180px,100%);height:min(860px,100%);overflow:hidden;border-radius:16px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:var(--fm-shadow-lg,0 24px 70px rgba(15,23,42,.24))}
      .pf-trash-body{height:100%}
      .pf-trash-body .vkg-head{padding-right:62px}
      .pf-trash-close{position:absolute;right:14px;top:10px;z-index:7;width:36px;height:36px;border:0;border-radius:9px;background:none;color:var(--fm-text-2,#475467);font-size:15px;cursor:pointer}
      .pf-trash-close:hover{background:var(--fm-hover,#f2f4f7)}
      @keyframes pfTrashIn{from{opacity:0}}
      @media (max-width:700px){.pf-trash-modal{padding:0}.pf-trash-shell{height:100%;border-radius:0;padding-top:env(safe-area-inset-top,0px)}}
      @media (prefers-reduced-motion:reduce){.pf-trash-modal{animation:none}}
    `);
  }
  // ---- The trash: every project's trashed photos -----------------------------------------------------------------------------
  let reading = null;
  /** Every project with its photos: which are in the trash is kept in the projects' own lists. */
  function load(){
    return reading ||= (async () => {
      const oid = orgId();
      if (!oid || !window.ChannelsAPI?.feed?.catalog) return;
      await loadBranchProjectConfig();
      const catalog = await window.ChannelsAPI.feed.catalog(oid, '');
      const projects = (Array.isArray(catalog?.projects) ? catalog.projects : []).filter((doc) => doc && typeof doc === 'object').map(hydrateProject)
        .filter((project) => project && (project.id || project.address || project.title || Array.isArray(project.photos)));
      state.projects = attachOwnedMedia(projects, Array.isArray(catalog?.media) ? catalog.media : []);
      state.loaded = true;
    })().finally(() => { reading = null; });
  }
  async function ensureLoaded(){
    if (!state.loaded) await load();
    return state.loaded;
  }
  function replaceStateProject(project, photos){
    const projectId = cleanText(project?.id);
    state.projects = state.projects.map((entry) => cleanText(entry.id) === projectId ? { ...entry, photos } : entry);
    return { ...(project || {}), photos };
  }
  async function trashStats(){
    await ensureLoaded();
    return trashStatsFromItems(allTrashItems());
  }
  async function emptyTrash(){
    await ensureLoaded();
    return hardDeleteItems(allTrashItems(), { empty: true });
  }
  async function openTrash(){
    injectStyles();
    document.getElementById('pfTrashModal')?.remove();
    const label = globalThis.PlatformLanguage?.text("photos","m_2d388bb64c08d8","Trash") ?? "Trash", close = globalThis.PlatformLanguage?.text("photos","m_bef1bdc6b4d7cc","Close trash") ?? "Close trash";
    const modal = document.createElement('div');
    modal.id = 'pfTrashModal';
    modal.className = 'pf-trash-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', label);
    modal.innerHTML = `<div class="pf-trash-shell"><div class="pf-trash-body"></div><button type="button" class="pf-trash-close" aria-label="${escapeHtml(close)}"><i class="fas fa-times" aria-hidden="true"></i></button></div>`;
    document.body.append(modal);
    const spot = modal.querySelector('.pf-trash-body');
    let gallery = null, handle = null;
    const shut = () => { handle?.unregister?.(); handle = null; window.removeEventListener('fm:photos:changed', redraw); gallery?.destroy(); gallery = null; modal.remove(); };
    const titled = () => { const stats = trashStatsFromItems(allTrashItems()); return stats.count ? `${label} · ${formatBytes(stats.bytes)}` : label; };
    const redraw = () => gallery?.set(null, { projects:state.projects, title:titled() });
    modal.querySelector('.pf-trash-close').addEventListener('click', shut);
    handle = window.Portal?.modals?.register?.(modal, { id:'photo-trash', closeOnEscape:true, closeOnBackdrop:true, onClose:shut });
    try {
      if (!window.FirstMatePhotoGallery) await window.FirstMateEmbeddableApps?.ensureFiles?.(['/libraries/view-kinds/view-kinds.js', '/libraries/view-kinds/photos.js', '/libraries/view-kinds/photo-gallery.js']);
      await ensureLoaded();
      if (!modal.isConnected) return;
      gallery = window.FirstMatePhotoGallery.mount(spot, {
        orgId:orgId(), projects:state.projects, trash:true, title:titled(), empty:{ icon:'fa-trash', title:globalThis.PlatformLanguage?.text("feed_views","photos_trash_empty","The trash is empty") ?? "The trash is empty" },
        tools:() => allTrashItems().length ? [{ id:'empty_trash', label:globalThis.PlatformLanguage?.text("photos","m_b46b81caf87da4","Empty Trash") ?? "Empty Trash", icon:'fa-trash-can', run:async () => { await emptyTrash(); redraw(); } }] : []
      });
      window.addEventListener('fm:photos:changed', redraw);
    } catch (error) {
      console.warn('The trash could not be read', error);
      shut();
      showToast?.(label, globalThis.PlatformLanguage?.text("feed_views","photos_unread","The photos could not be loaded") ?? "The photos could not be loaded", false);
    }
  }

  /** Someone's photos: the Photos app on them (libraries/apps/photos/app.js), for whoever has that app. */
  async function openPerson(user = {}){
    const person = cleanText(user.id);
    if (!person) return;
    // From a project's window it is the page around it that has the app.
    let page = window;
    try { if (window.top !== window && window.top.Portal) page = window.top; } catch { /* another site around us */ }
    if (!page.FirstMatePhotosApp) await page.FirstMateEmbeddableApps?.prepare?.('portal.photos_feed');
    page.FirstMatePhotosApp?.open?.({ kind:'photos', person });
  }

  window.Portal.PhotoFeed = {
    openPerson,
    openTrash,
    trashStats,
    emptyTrash,
    trackActivity,
    userActivityEnabled,
    bindThumbLoading,
    mediaThumbHtml,
    saveVideoPoster,
    isReceiptMedia,
    normalizePickerItems,
    openProjectMediaPicker,
    mountProjectMediaPicker,
    // Photos waiting on this device (offline): the project tab marks its own uploads and asks about them here.
    photoTakenAt,
    isWaitingMedia,
    markWaitingMedia: (id) => { if (cleanText(id)) offlineWaiting.add(cleanText(id)); },
    isDiscardingMedia: (id) => discardingHere.has(cleanText(id)),
    discardWaitingMedia,
    // The writers behind view-kinds/photo-actions.js.
    mutatePhotoItems,
    confirmPhotoMutation,
    photoMutationToast
  };
})();
