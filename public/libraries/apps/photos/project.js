/* public/libraries/apps/photos/project.js
 * Project modal Photos tab lifecycle.
 *
 * The request modal owns the shell and transitions. This module owns the
 * Photos tab mount point, gallery rendering, upload flow, and media helpers.
 */
(function(){
  if (!window.Portal) return;

  const Portal = window.Portal;
  const SCRIPT_URL = document.currentScript?.src || '';
  const runtime = window.FirstMateEmbeddableApps;
  const util = Portal.util || {};
  const $ = util.$ || ((sel, root = document) => root.querySelector(sel));
  const cfg = Portal.cfg || window.__APP || {};
  const fmUrl = util.fmUrl || ((path) => String(path || ''));
  const showToast = (Portal.ui && typeof Portal.ui.showToast === 'function') ? Portal.ui.showToast : (() => {});
  const escapeHtml = util.escapeHtml || ((value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[match])));

  const PHOTO_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif,video/mp4,video/quicktime,video/webm,video/x-m4v,video/ogg';

  const state = {
    mounted: false,
    cameraPlaceholders: new Map(),
    galleryDirty: false,
    active: false,
    host: null,
    model: null,
    context: null,
    panelRoot: null,
    overlayRoot: null,
    activeViewer: null,
    mediaHydrationToken: 0,
    mediaHydrationProjectId: '',
    mediaHydrationPromise: null,
    mediaHydrationRetryTimer: null
  };

  function callHost(name, ...args){
    const fn = state.host && state.host[name];
    return typeof fn === 'function' ? fn(...args) : undefined;
  }
  function isReceiptPhoto(photo = {}){
    if (window.Portal?.PhotoFeed?.isReceiptMedia) return window.Portal.PhotoFeed.isReceiptMedia(photo);
    const owner = photo.owner && typeof photo.owner === 'object' ? photo.owner : {};
    const metadata = photo.metadata && typeof photo.metadata === 'object' ? photo.metadata : {};
    return !!photo.receipt
      || String(owner.slot || photo.owner_slot || '').trim().toLowerCase() === 'receipts'
      || String(photo.document_type || photo.type || metadata.document_type || '').trim().toLowerCase() === 'receipt'
      || String(photo.source || metadata.source || '').trim().toLowerCase() === 'expense_receipt_upload'
      || !!String(photo.receipt_id || metadata.receipt_id || '').trim();
  }

  function projectPhotosList(){
    const hosted = callHost('getPhotos');
    const listed = Array.isArray(hosted) ? hosted
      : Array.isArray(state.model?.state?.projectPhotos) ? state.model.state.projectPhotos
        : Array.isArray(window.projectPhotos) ? window.projectPhotos : [];
    return listed.filter((photo) => !isReceiptPhoto(photo) && !isStrayUploadPlaceholder(photo));
  }

  // The tiles this page shows while their files upload, by placeholder id: `done` settles with the uploaded photo's
  // media id ('' when the upload failed), so a viewer still holding the tile saves to the real record (GP-463).
  const uploadPlaceholders = new Map();
  // A placeholder another page (or an earlier one) saved into the list: its file is not here and it has no media
  // record, so it is not a photo.
  function isStrayUploadPlaceholder(photo){
    const id = String(photo?.id || '').trim();
    return !!photo?.uploading && id.startsWith('uploading_') && !String(photo.media_id || '').trim() && !uploadPlaceholders.get(id)?.uploading;
  }
  async function uploadedMediaId(id){
    const placeholder = uploadPlaceholders.get(id);
    return placeholder ? placeholder.done : id;
  }

  function setProjectPhotosList(photos){
    const next = Array.isArray(photos) ? photos : [];
    if (typeof state.host?.setPhotos === 'function') return state.host.setPhotos(next);
    if (state.model?.state) state.model.state.projectPhotos = next;
    window.projectPhotos = next;
    return next;
  }

  function currentPhotosPanelRoot(){
    return document.querySelector('#rOverlay .r-preview-panel[data-panel="photos"]');
  }

  function resolveGalleryRoot(root = null){
    let candidate = root && root.isConnected !== false ? root : null;
    if (!candidate || candidate === state.panelRoot) {
      candidate = currentPhotosPanelRoot() || candidate || (state.panelRoot?.isConnected ? state.panelRoot : null);
    }
    if (candidate?.id === 'rPhotoGallery') return candidate.isConnected ? candidate : null;
    if (candidate && !candidate.querySelector?.('#rPhotoGallery')) candidate.innerHTML = panelHtml();
    return candidate?.querySelector?.('#rPhotoGallery') || null;
  }

  function mount(context = {}){
    if (Portal.ExteriorOrder?.active()) { Portal.ExteriorOrder.renderPhotos?.(); return api; }
    state.context = context;
    state.model = context.projectModel || context.model || state.model || window.FirstMateAppContext?.modelFromContext?.(context) || null;
    if (state.model && window.FirstMateAppContext?.installProjectContextAccessors) {
      window.FirstMateAppContext.installProjectContextAccessors(state.model, { overwrite: false });
    }
    state.host = context.host || (state.model && window.FirstMateAppContext?.createProjectHost?.(state.model)) || state.host || null;
    state.overlayRoot = context.overlayRoot || state.overlayRoot || $('#rOverlay');
    state.panelRoot = resolveGalleryRoot(context.panelRoot || context.roots?.main) || state.panelRoot;
    state.mounted = !!state.panelRoot;
    return api;
  }

  function ensureMounted(context = {}){
    if (context.force || context.panelRoot || !state.mounted || !resolveGalleryRoot()) mount(context);
    return state.mounted;
  }

  function setActive(active, context = {}){
    if (Portal.ExteriorOrder?.active()) { if(active)Portal.ExteriorOrder.renderPhotos?.(); return; }
    state.active = !!active;
    if (!state.active) {
      state.mediaHydrationToken += 1;
      state.mediaHydrationProjectId = '';
      state.mediaHydrationPromise = null;
      clearTimeout(state.mediaHydrationRetryTimer);
      state.mediaHydrationRetryTimer = null;
      closeActiveViewer();
      closePinnedMenu();
      setProjectPhotoFocus(false);
      if (state.camera?.isOpen?.()) state.camera.close();
    }
    else {
      ensureMounted(context);
      // Coming back to the tab keeps the gallery as it was left (scroll, search, density, selection); the media read
      // below redraws it only when the project's photos changed while it was away. Opened for the camera, the gallery
      // waits until the camera is on screen (GP-444).
      if (!galleryShown()) { if (cameraExpected() || state.camera?.isOpen?.()) galleryAfterPreview(); else renderPhotoGallery(); }
      hydrateOwnedProjectMedia();
      ensureSavedSatellite();
      loadPinnedFields();
    }
  }

  // The gallery is drawn for this project. Its own changes (uploads, tags, trash) keep it up to date as they happen.
  function galleryShown(){
    return state.galleryProjectId === activeProjectId() && !!resolveGalleryRoot()?.querySelector('#rPhotoFeedMount')?.childElementCount;
  }
  function photosKey(photos){
    return JSON.stringify((photos || []).map(serializablePhoto));
  }

  // The satellite image is saved into the library as an ordinary photo the first time a saved project needs it
  // (server side, once per project); until then the generated image stands in for the cover.
  async function ensureSavedSatellite(){
    const library = projectPhotoLibrary();
    const project = activeProject();
    const projectId = activeProjectId(project);
    const orgId = firstMeasurePhotoOptions().orgId;
    if (!state.active || !project || !projectId || !orgId || typeof library?.ensureSatelliteMedia !== 'function') return null;
    if (library.savedSatellitePhoto?.(projectPhotosList())) return null;
    const result = await library.ensureSatelliteMedia(orgId, projectId).catch(() => null);
    if (!result || activeProjectId() !== projectId) return result;
    const before = photosKey(projectPhotosList());
    applySatelliteResult(result);
    if (state.active && (!galleryShown() || photosKey(projectPhotosList()) !== before)) renderPhotoGallery();
    return result;
  }

  function applySatelliteResult(result){
    const library = projectPhotoLibrary();
    const project = activeProject();
    if (!project || !result) return;
    const next = library?.withSavedSatellite ? library.withSavedSatellite(projectPhotosList(), result) : projectPhotosList();
    setProjectPhotosList(next);
    project.photos = next.filter((photo) => !photo?.uploading).map(serializablePhoto);
    if (result.satellite_media) project.satellite_media = result.satellite_media;
    // The server may have filled an empty field with the saved photo (the cover, when none was chosen).
    const current = projectFieldValues(project);
    Object.entries(result.custom_field_values || {}).forEach(([path, value]) => {
      const refs = (Array.isArray(value) ? value : [value]).filter((ref) => ref?.media_id);
      const existing = current[path];
      if (!refs.length || (existing != null && existing !== '' && !(Array.isArray(existing) && !existing.length))) return;
      const ids = refs.map((ref) => String(ref.media_id));
      updateLocalPhotoField(path, value, next.filter((entry) => ids.includes(projectPhotoId(entry))));
    });
  }

  // The project window's one first-write hook (host.ensureProject) saves a new project; older hosts only start a draft.
  function ensureProjectForWrite(){
    const ensure = state.host?.ensureProject || window.ensureActiveProject;
    return Promise.resolve(typeof ensure === 'function' ? ensure() : window.ensureDraftBaseProject?.({ allowEmpty:true }));
  }

  function activeProject(){
    return callHost('getProject') || state.model?.state?.activeBaseProject || window.activeBaseProject || null;
  }

  function activeProjectId(project = activeProject()){
    return String(
      Portal.routeState?.projectId?.(project)
      || project?.platform_project_id
      || project?.base_project_id
      || project?.project_id
      || project?.id
      || ''
    ).trim();
  }

  function ownedMediaProjectId(item = {}){
    const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    const owner = item.owner && typeof item.owner === 'object'
      ? item.owner
      : (metadata.owner && typeof metadata.owner === 'object' ? metadata.owner : {});
    const ownerType = String(owner.type || item.owner_type || item.ownerType || metadata.owner_type || metadata.ownerType || '').trim().toLowerCase();
    const collection = String(owner.collection || item.collection || metadata.collection || '').trim().toLowerCase();
    const slot = String(owner.slot || item.slot || metadata.slot || '').trim().toLowerCase();
    const projectOwned = ownerType === 'project' || collection === 'projects' || (slot === 'photos' && ownerType !== 'organization');
    return projectOwned
      ? String(owner.id || item.owner_id || item.ownerId || metadata.owner_id || metadata.ownerId || '').trim()
      : '';
  }

  function ownedMediaReference(item = {}){
    const mediaId = String(item.media_id || item.mediaId || item.id || '').trim();
    if (!mediaId) return null;
    const tags = Array.isArray(item.tags) ? item.tags : (Array.isArray(item.metadata?.tags) ? item.metadata.tags : []);
    if (window.PlatformAPI?.media?.referenceFromUpload) {
      return window.PlatformAPI.media.referenceFromUpload(item, { field: 'photos', variant: 'original', tags });
    }
    return {
      kind: 'media_reference',
      id: mediaId,
      media_id: mediaId,
      field: 'photos',
      variant: 'original',
      metadata: item.metadata && typeof item.metadata === 'object' ? item.metadata : {},
      tags,
      owner: item.owner && typeof item.owner === 'object' ? item.owner : {}
    };
  }

  function isVisualMediaRecord(item = {}){
    const kind = String(item.kind || item.media_type || item.mediaType || '').trim().toLowerCase();
    const contentType = String(item.content_type || item.contentType || item.mime_type || item.mimeType || '').trim().toLowerCase();
    return kind === 'image' || kind === 'video' || contentType.startsWith('image/') || contentType.startsWith('video/');
  }

  function retryOwnedProjectMedia(projectId, attempt){
    if (!state.active || attempt > 2 || state.mediaHydrationRetryTimer) return;
    state.mediaHydrationRetryTimer = setTimeout(() => {
      state.mediaHydrationRetryTimer = null;
      if (state.active && activeProjectId() === projectId) hydrateOwnedProjectMedia(attempt);
    }, 350);
  }

  async function hydrateOwnedProjectMedia(attempt = 0){
    const project = activeProject();
    const projectId = activeProjectId(project);
    const orgId = firstMeasurePhotoOptions().orgId;
    const list = window.PlatformAPI?.media?.list;
    if (!state.active || !projectId || !orgId || typeof list !== 'function') {
      if (state.active && projectId) retryOwnedProjectMedia(projectId, attempt + 1);
      return projectPhotosList();
    }

    if (state.mediaHydrationProjectId !== projectId) {
      state.mediaHydrationToken += 1;
      state.mediaHydrationProjectId = projectId;
      state.mediaHydrationPromise = null;
      clearTimeout(state.mediaHydrationRetryTimer);
      state.mediaHydrationRetryTimer = null;
    }
    if (state.mediaHydrationPromise) return state.mediaHydrationPromise;

    const token = state.mediaHydrationToken;
    const request = (async () => {
      const result = await list.call(window.PlatformAPI.media, orgId).catch(() => null);
      if (!state.active || token !== state.mediaHydrationToken || activeProjectId() !== projectId) return projectPhotosList();

      const owned = (Array.isArray(result?.media) ? result.media : [])
        .filter((item) => ownedMediaProjectId(item) === projectId && isVisualMediaRecord(item))
        .map(ownedMediaReference)
        .filter(Boolean);
      if (!owned.length) {
        retryOwnedProjectMedia(projectId, attempt + 1);
        return projectPhotosList();
      }

      const before = photosKey(projectPhotosList());
      const photos = [];
      const mediaIds = new Set();
      const ownedById = new Map(owned.map((photo) => [projectPhotoId(photo), photo]));
      [...projectPhotosList(), ...owned].forEach((photo) => {
        const id = projectPhotoId(photo);
        if (id && mediaIds.has(id)) return;
        if (id) mediaIds.add(id);
        const authoritative = id ? ownedById.get(id) : null;
        photos.push(authoritative ? {
          ...photo,
          ...authoritative,
          metadata: { ...(photo.metadata || {}), ...(authoritative.metadata || {}) },
          tags: authoritative.tags || authoritative.metadata?.tags || photo.tags || photo.metadata?.tags || []
        } : photo);
      });
      setProjectPhotosList(photos);
      project.photos = photos.map(serializablePhoto);
      if (!galleryShown() || photosKey(photos) !== before) renderPhotoGallery();
      return photos;
    })();
    state.mediaHydrationPromise = request;
    try {
      return await request;
    } finally {
      if (state.mediaHydrationPromise === request) state.mediaHydrationPromise = null;
    }
  }

  function projectPhotoLibrary(){
    return window.PlatformAPI?.projectMedia || null;
  }

  function firstMeasurePhotoOptions(){
    return {
      orgId: window.projectOrgId?.() || String(cfg.userOrgId || cfg.orgId || window.__APP?.userOrgId || '').trim(),
      firstMeasureUrlBuilder: (path) => fmUrl(path),
      googleMapsApiKey: Portal.util?.googleMapsApiKey?.() || '',
      width: 640
    };
  }

  function normalizeProjectPhotoList(project){
    const library = projectPhotoLibrary();
    if (library?.hydrateProjectPhotos) return library.hydrateProjectPhotos(project || {}, firstMeasurePhotoOptions()).photos || [];
    return ((project?.photos || [])).map(normalizePhoto).filter((photo) => photo.src);
  }

  function projectPhotoId(photo, fallback = ''){
    return String(photo?.id || photo?.photo_id || photo?.media_id || photo?.src || photo?.thumb || fallback || '').trim();
  }

  function projectMediaKind(item = {}, file = null){
    const meta = item?.metadata && typeof item.metadata === 'object' ? item.metadata : {};
    const explicit = String(item.media_type || item.mediaType || item.type || meta.media_type || meta.mediaType || meta.type || '').trim().toLowerCase();
    if (explicit.startsWith('video')) return 'video';
    if (explicit.startsWith('image')) return 'image';
    const mime = String(file?.type || item.mime_type || item.mimeType || item.content_type || item.contentType || meta.mime_type || meta.mimeType || meta.content_type || meta.contentType || '').trim().toLowerCase();
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('image/')) return 'image';
    const name = String(file?.name || item.name || item.label || item.src || item.url || '').trim().toLowerCase();
    return /\.(mp4|mov|m4v|webm|avi|mkv|ogv)(?:[?#].*)?$/.test(name) ? 'video' : 'image';
  }

  function isVideoMedia(item = {}){ return projectMediaKind(item) === 'video'; }
  function isImageMedia(item = {}){ return projectMediaKind(item) !== 'video'; }

  function isAcceptedProjectMediaFile(file){
    if (!file) return false;
    const type = String(file.type || '').toLowerCase();
    if (type.startsWith('image/') || type.startsWith('video/')) return true;
    return PHOTO_ACCEPT.split(',').includes(type);
  }

  function serializablePhoto(photo){
    if (!photo || typeof photo !== 'object') return photo;
    const { file, ...rest } = photo;
    return rest;
  }

  function projectThumbnailPhoto(){
    const photos = projectPhotosList();
    const project = callHost('getProject') || state.model?.state?.activeBaseProject || window.activeBaseProject || {};
    const library = projectPhotoLibrary();
    if (library?.primaryPhoto) return library.primaryPhoto({...project, photos}, firstMeasurePhotoOptions());
    if (library?.thumbnailPhoto) return library.thumbnailPhoto(photos, project.thumbnail_photo_id || project.thumbnailPhotoId || project.thumbnail_id);
    return photos.find((photo) => photo.is_thumbnail || photo.is_default_thumbnail) || photos[0] || null;
  }

  // The photo the project shows when no cover is chosen (its satellite image); the cover field shows it as its value.
  function projectCoverDefault(){
    const project = activeProject() || {};
    const library = projectPhotoLibrary();
    if (!library?.primaryPhoto) return null;
    const values = { ...(project.custom_field_values || project.custom_fields || {}), cover_photo:null };
    const photo = library.primaryPhoto({ ...project, photos:projectPhotosList(), custom_field_values:values, custom_fields:values }, firstMeasurePhotoOptions());
    if (!photo) return null;
    return library.isSatelliteMedia?.(photo) ? photo : { ...photo, fallback_srcs:coverFallbackSources(project, photo) };
  }

  // A measurement's satellite image can be missing (not fetched yet, or stored under another
  // source); like the My Projects tile, fall back to the artifact, then Google's static map.
  function coverFallbackSources(project, photo){
    const library = projectPhotoLibrary();
    const shown = String(photo?.thumb || photo?.src || '').trim();
    const staticMap = photo?.is_top_down_thumbnail && photo.source !== 'google_static_map'
      ? library?.googleStaticMapPhoto?.(project, firstMeasurePhotoOptions())
      : null;
    return [...new Set([photo?.src, staticMap?.thumb || staticMap?.src].map((url) => String(url || '').trim()))]
      .filter((url) => url && url !== shown);
  }

  function syncProjectPhotosFromLibrary({ persist = false } = {}){
    const project = callHost('getProject') || state.model?.state?.activeBaseProject || window.activeBaseProject;
    if (!project) return projectPhotosList();
    const hydrated = projectPhotoLibrary()?.hydrateProjectPhotos?.({
      ...project,
      address: ($('#rAddress')?.value || project.address || '').trim(),
      lat: ($('#rLat')?.value || project.lat || '').trim(),
      lng: ($('#rLng')?.value || project.lng || '').trim(),
      pins: window.getMarkersData?.() || [],
      photos: projectPhotosList()
    }, firstMeasurePhotoOptions());
    if (!hydrated) return projectPhotosList();
    setProjectPhotosList(hydrated.photos || []);
    project.photos = projectPhotosList().map(serializablePhoto);
    project.thumbnail_photo_id = hydrated.thumbnail_photo_id || projectPhotoId(projectThumbnailPhoto());
    project.thumbnail_photo = serializablePhoto(hydrated.thumbnail_photo || projectThumbnailPhoto());
    if (persist) (callHost('persistProject') || window.persistActiveBaseProject?.());
    return projectPhotosList();
  }

  function proposalPhotoById(id){
    const key = String(id || '').trim();
    return projectPhotosList().find((photo) => projectPhotoId(photo) === key || photo.src === key || photo.thumb === key) || null;
  }

  function normalizePhoto(photo, index = 0){
    if (typeof File !== 'undefined' && photo instanceof File) {
      const src = URL.createObjectURL(photo);
      const mediaType = projectMediaKind({}, photo);
      return {
        id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        media_type: mediaType,
        mime_type: photo.type || '',
        src,
        thumb: src,
        alt: photo.name || `${mediaType === 'video' ? 'Video' : 'Photo'} ${index + 1}`,
        label: photo.name || `${mediaType === 'video' ? 'Video' : 'Photo'} ${index + 1}`,
        file: photo,
      };
    }
    const library = projectPhotoLibrary();
    if (library?.normalizePhoto) return library.normalizePhoto(photo, { ...firstMeasurePhotoOptions(), index });
    if (typeof photo === 'string') {
      return { src: photo, thumb: photo, alt: `Photo ${index + 1}`, label: ((v0) => globalThis.PlatformLanguage?.text("photos","m_7b2459374254fa",`Photo ${v0}`,{v0}) ?? `Photo ${v0}`)(index + 1) };
    }
    return {
      ...photo,
      src: photo?.src || photo?.url || '',
      thumb: photo?.thumb || photo?.thumbnail || photo?.src || photo?.url || '',
      media_type: projectMediaKind(photo),
      alt: photo?.alt || photo?.label || `${projectMediaKind(photo) === 'video' ? 'Video' : 'Photo'} ${index + 1}`,
      label: photo?.label || `${projectMediaKind(photo) === 'video' ? 'Video' : 'Photo'} ${index + 1}`,
    };
  }

  function uploadPlaceholderPhoto(file, index){
    const src = URL.createObjectURL(file);
    const mediaType = projectMediaKind({}, file);
    const id = `uploading_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 8)}`;
    let settle = null;
    uploadPlaceholders.set(id, { uploading: true, done: new Promise((resolve) => { settle = resolve; }), settle });
    return {
      id,
      media_type: mediaType,
      mime_type: file.type || '',
      src,
      thumb: mediaType === 'image' ? src : '',
      alt: file.name || `${mediaType === 'video' ? 'Video' : 'Photo'} uploading`,
      label: file.name || `${mediaType === 'video' ? 'Video' : 'Photo'} uploading`,
      uploaded_at: new Date().toISOString(),
      uploading: true
    };
  }

  function replaceUploadPlaceholder(placeholderId, photo){
    const nextPhoto = photo && typeof photo === 'object' ? { ...photo, uploading: false } : null;
    if (!nextPhoto) return;
    const placeholder = uploadPlaceholders.get(placeholderId);
    if (placeholder) { placeholder.uploading = false; placeholder.settle(projectPhotoId(nextPhoto)); }
    setProjectPhotosList(projectPhotosList().map((entry) => entry?.id === placeholderId ? nextPhoto : entry));
    window.dispatchEvent(new CustomEvent('fm:project-media-upload-resolved', {
      detail: {
        projectId: activeProjectId(),
        placeholderId,
        mediaId: projectPhotoId(nextPhoto),
        photo: nextPhoto
      }
    }));
  }

  function removeUploadPlaceholder(placeholderId){
    uploadPlaceholders.get(placeholderId)?.settle('');
    uploadPlaceholders.delete(placeholderId);
    setProjectPhotosList(projectPhotosList().filter((entry) => entry?.id !== placeholderId));
  }

  function projectMediaThumbHtml(photo, alt = ''){
    const safeAlt = escapeHtml(alt || photo?.alt || photo?.label || '');
    const src = escapeHtml(photo?.thumb || photo?.src || '');
    if (isVideoMedia(photo)) {
      const videoSrc = escapeHtml(photo?.src || photo?.thumb || '');
      return `${src ? `<img src="${src}" alt="${safeAlt}">` : (videoSrc ? `<video src="${videoSrc}" muted preload="metadata"></video>` : '<div class="r-photo-video-placeholder"><i class="fas fa-video"></i></div>')}<span class="r-photo-video-badge"><i class="fas fa-play"></i></span>`;
    }
    return `<img src="${src}" alt="${safeAlt}">`;
  }

  function projectMediaViewerHtml(photo){
    const safeAlt = escapeHtml(photo?.alt || photo?.label || '');
    const src = escapeHtml(photo?.src || photo?.thumb || '');
    if (isVideoMedia(photo)) return `<video id="rPhotoMain" src="${src}" controls autoplay playsinline preload="metadata"></video>`;
    return `<img id="rPhotoMain" src="${src}" alt="${safeAlt}">`;
  }

  function setProjectPhotoFocus(active, viewer = null){
    const win = (state.overlayRoot || $('#rOverlay'))?.querySelector?.('.r-win');
    if (!win) return;
    win.classList.toggle('photo-focus', !!active);
    callHost(active ? 'onFocus' : 'onBlur', viewer);
    if (!active || !viewer) return;
    const refresh = () => {
      viewer.updateBounds?.();
      viewer.updateMarkupLayerBounds?.();
    };
    requestAnimationFrame(refresh);
    [90, 180, 300, 500, 560].forEach((delay) => setTimeout(refresh, delay));
  }

  function setActiveViewer(viewer = null){
    state.activeViewer = viewer && typeof viewer.close === 'function' ? viewer : null;
    return state.activeViewer;
  }

  function closeActiveViewer(){
    const viewer = state.activeViewer;
    state.activeViewer = null;
    viewer?.close?.();
  }

  // GP-281: Share and Remove sit in the dock's More menu with their labels; a bare link icon was unclear.
  function portalSelectionActions(){
    if (!window.customerPortalMediaEnabled?.()) return [topPinSelectionAction()];
    return [
      topPinSelectionAction(),
      {
        id: 'share_customer_portal',
        label: (globalThis.PlatformLanguage?.text("photos","m_a39840b5c977a8","Share to Portal") ?? "Share to Portal"),
        icon: 'fa-link',
        className: 'primary',
        menu: 'more',
        onClick: async (items, helpers = {}) => {
          const ids = items.map((item) => projectPhotoId(item.photo || item)).filter(Boolean);
          const oid = window.projectOrgId?.();
          const projectId = window.customerPortalProjectId?.();
          if (!ids.length || !oid || !projectId) return;
          const result = await window.PlatformAPI?.customerPortals?.shareMedia?.(oid, projectId, ids);
          window.customerPortalState = { ...window.customerPortalState, portal: result?.portal || window.customerPortalState?.portal, error: '' };
          helpers.clearSelection?.();
          helpers.render?.();
          showToast((globalThis.PlatformLanguage?.text("photos","m_0d9562fa27881c","Shared with portal") ?? "Shared with portal"), ((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_53c9bc811953f4",`${v0} item${v1} shared.`,{v0,v1}) ?? `${v0} item${v1} shared.`)(ids.length,ids.length === 1 ? '' : 's'), true);
        }
      },
      {
        id: 'unshare_customer_portal',
        label: (globalThis.PlatformLanguage?.text("photos","m_9f74ba121a3c17","Remove from Portal") ?? "Remove from Portal"),
        icon: 'fa-link-slash',
        menu: 'more',
        onClick: async (items, helpers = {}) => {
          const ids = items.map((item) => projectPhotoId(item.photo || item)).filter(Boolean);
          const oid = window.projectOrgId?.();
          const projectId = window.customerPortalProjectId?.();
          if (!ids.length || !oid || !projectId) return;
          const result = await window.PlatformAPI?.customerPortals?.unshareMedia?.(oid, projectId, ids);
          window.customerPortalState = { ...window.customerPortalState, portal: result?.portal || window.customerPortalState?.portal, error: '' };
          helpers.clearSelection?.();
          helpers.render?.();
          showToast((globalThis.PlatformLanguage?.text("photos","m_0e8d18a3200123","Removed from portal") ?? "Removed from portal"), ((v0,v1) => globalThis.PlatformLanguage?.text("photos","m_e95c22e05588b5",`${v0} item${v1} updated.`,{v0,v1}) ?? `${v0} item${v1} updated.`)(ids.length,ids.length === 1 ? '' : 's'), true);
        }
      }
    ];
  }

  function portalSharedMediaIds(){
    const items = Array.isArray(window.customerPortalState?.portal?.shared_items)
      ? window.customerPortalState.portal.shared_items
      : [];
    return new Set(items
      .filter((item) => String(item?.type || 'media') === 'media')
      .map((item) => String(item?.item_id || item?.media_id || item?.id || '').trim())
      .filter(Boolean));
  }

  async function updateFocusedPortalSharing(photo, shared, viewer){
    const mediaId = projectPhotoId(photo);
    const oid = window.projectOrgId?.();
    const projectId = window.customerPortalProjectId?.();
    if (!mediaId || !oid || !projectId) return;
    try {
      const portalModule = window.Portal?.modules?.customerPortalProject;
      if (typeof portalModule?.updateSharing === 'function') {
        const updated = await portalModule.updateSharing([mediaId], shared);
        if (updated === false) return;
        viewer?.refreshActions?.();
        viewer?.refreshIndicators?.({ pulseId: shared ? 'customer_portal_shared' : '' });
        return;
      }
      const result = shared
        ? await window.PlatformAPI?.customerPortals?.shareMedia?.(oid, projectId, [mediaId])
        : await window.PlatformAPI?.customerPortals?.unshareMedia?.(oid, projectId, [mediaId]);
      window.customerPortalState = { ...window.customerPortalState, portal: result?.portal || window.customerPortalState?.portal, error: '' };
      viewer?.refreshActions?.();
      viewer?.refreshIndicators?.({ pulseId: shared ? 'customer_portal_shared' : '' });
      showToast(shared ? 'Shared with portal' : 'Removed from portal', shared ? 'This item is now visible to the customer.' : 'This item is no longer visible to the customer.', true);
    } catch (error) {
      showToast((globalThis.PlatformLanguage?.text("photos","m_0834090fafcc24","Portal update failed") ?? "Portal update failed"), error?.message || 'Could not update this item.', false);
    }
  }

  async function ensurePortalSharingLoaded(viewer){
    if (window.customerPortalState?.portal || window.customerPortalState?.loading) return;
    await window.Portal?.modules?.customerPortalProject?.load?.({ silent: true });
    viewer?.refreshActions?.();
    viewer?.refreshIndicators?.();
  }

  // ---- Pinned photos ----
  // Every photo-type custom field on the project is a pinned photo. Each field other than the cover is a tile in the
  // row at the top of the gallery, labelled with the field's name, and the viewer offers "Pin as <field>" for each.
  // The cover (`cover_photo`) has no tile there: it is set from the viewer ("Set as cover photo") and the only sign of
  // it in the tab is a "Cover" pill on its gallery tile (the saved satellite photo's when none is chosen). The value is the field's ordinary media reference ({media_id}, or a list for
  // cardinality many), written by writePhotoField through the field's revision-checked writer. Everything else
  // that reads a field (project tiles, map pins, the portal, documents) reads the same value.
  const pinned = { projectId:'', fields:null, loading:null, menu:null, menuCleanup:null };

  function pinText(key, fallback, vars){
    return (vars ? globalThis.PlatformLanguage?.text('photos', key, fallback, vars) : globalThis.PlatformLanguage?.text('photos', key, fallback)) ?? fallback;
  }

  function projectFieldValues(project = activeProject() || {}){
    return project.custom_field_values || project.custom_fields || {};
  }

  function fieldPathValue(values, path){
    const cf = window.FirstMateCustomFields;
    if (typeof cf?.valueAtPath === 'function') return cf.valueAtPath(values, path);
    return String(path || '').split('.').reduce((current, segment) => (
      current && typeof current === 'object' && !Array.isArray(current) ? current[segment] : undefined
    ), values);
  }

  function withFieldPathValue(values, path, value){
    const cf = window.FirstMateCustomFields;
    if (typeof cf?.setValueAtPath === 'function') return cf.setValueAtPath(values, path, value);
    const result = JSON.parse(JSON.stringify(values || {}));
    const segments = String(path || '').split('.');
    let cursor = result;
    segments.slice(0, -1).forEach((segment) => {
      if (!cursor[segment] || typeof cursor[segment] !== 'object' || Array.isArray(cursor[segment])) cursor[segment] = {};
      cursor = cursor[segment];
    });
    cursor[segments[segments.length - 1]] = value;
    return result;
  }

  // The media ids a field holds, in order.
  function pinnedIds(field, project){
    const value = fieldPathValue(projectFieldValues(project), field?.path);
    return (Array.isArray(value) ? value : [value]).map((ref) => String(ref?.media_id || '').trim()).filter(Boolean);
  }

  // Only a library image can be pinned (the value is a media reference to an image).
  function pinEligible(photo){
    const id = projectPhotoId(photo);
    return !!id && !photo?.uploading && !id.startsWith('local_') && String(photo?.content_type || photo?.mime_type || photo?.mime || '').startsWith('image/');
  }

  function isTrashedPhoto(photo = {}){
    const meta = photo.metadata || {};
    return !!(photo.in_trash || photo.trashed_at || photo.deleted_at || meta.in_trash || meta.trashed_at || meta.deleted_at);
  }

  const isPhotoDefinition = (def) => !!def && String(def.type || '') === 'photo' && def.enabled !== false && def.background_only !== true && def.retired !== true;

  // The project's photo field definitions as the browser knows them (the cover is built in; others come from
  // the organization's custom field settings once loaded). Used until the server's contract says which apply.
  function clientPhotoDefinitions(project = activeProject() || {}){
    const cf = window.FirstMateCustomFields;
    if (typeof cf?.fieldsFor !== 'function') return [];
    try { return cf.fieldsFor('project', project, { location:'all', orgId:firstMeasurePhotoOptions().orgId }).filter(isPhotoDefinition); } catch (_) { return []; }
  }

  function pinField(def, writable){
    return { path:String(def.path || def.key || ''), label:String(def.label || def.path || ''), many:def.cardinality === 'many', writable };
  }

  // The photo fields of the active project: the server's contract once read (which fields apply, and whether this
  // person may write each), until then the browser's definitions.
  function pinnedFields(){
    const project = activeProject() || {};
    const projectId = activeProjectId(project);
    if (pinned.fields && pinned.projectId === projectId) return pinned.fields;
    return clientPhotoDefinitions(project).map((def) => pinField(def, def.read_only ? false : null)).filter((field) => field.path);
  }

  async function readFieldContract(orgId, projectId){
    const response = await window.PlatformAPI.publication.read(orgId, { provider:'custom-fields-project', export:'contract', target:{ scope:'project', organizationId:orgId, projectId } });
    const contract = response?.result || response;
    if (contract?.status !== 'ready') throw new Error(contract?.message || pinText('pinned_fields_unavailable', 'This project\'s photo fields are not available.'));
    return contract.value || {};
  }

  async function loadPinnedFields(){
    const project = activeProject();
    const projectId = activeProjectId(project);
    const orgId = firstMeasurePhotoOptions().orgId;
    if (!projectId || !orgId || typeof window.PlatformAPI?.publication?.read !== 'function') return null;
    if (pinned.loading?.projectId === projectId) return pinned.loading.promise;
    const promise = (async () => {
      const contract = await readFieldContract(orgId, projectId).catch(() => null);
      if (!contract || activeProjectId() !== projectId) return null;
      const known = new Map(clientPhotoDefinitions(project).map((def) => [def.path, def]));
      pinned.projectId = projectId;
      pinned.fields = (Array.isArray(contract.fields) ? contract.fields : [])
        .map((field) => ({ ...(known.get(field.path) || {}), ...field, type:field.type || known.get(field.path)?.type }))
        .filter(isPhotoDefinition)
        .map((field) => pinField(field, field.writable === true))
        .filter((field) => field.path);
      syncPinViewerActions();
      refreshPinnedSurfaces();
      return pinned.fields;
    })();
    pinned.loading = { projectId, promise };
    try { return await promise; }
    finally { if (pinned.loading?.promise === promise) pinned.loading = null; }
  }

  const COVER_PATH = 'cover_photo';
  const isCoverField = (field) => field?.path === COVER_PATH;
  // The fields with a tile in the pinned row: every photo field but the cover.
  function pinnedRowFields(){
    return activeProjectId() ? pinnedFields().filter((field) => !isCoverField(field)) : [];
  }

  // The photo the project shows as its cover: the chosen one, else the saved satellite photo.
  function effectiveCoverId(){
    const chosen = pinnedIds({ path:COVER_PATH })[0];
    if (chosen) return chosen;
    return projectPhotoId(projectPhotoLibrary()?.savedSatellitePhoto?.(projectPhotosList()) || {}) || '';
  }

  // Removing the cover falls back to the saved satellite photo, so the satellite photo itself has nothing to remove.
  function coverRemovable(photo){
    const id = projectPhotoId(photo);
    return !!id && pinnedIds({ path:COVER_PATH }).includes(id) && !projectPhotoLibrary()?.isSatelliteMedia?.(photo);
  }

  function pinnedLabelsFor(photoId){
    const id = String(photoId || '').trim();
    if (!id) return [];
    return pinnedFields().filter((field) => pinnedIds(field).includes(id)).map((field) => field.label);
  }

  // Writes one photo field through the custom field's own writer, with the same permission as editing the field.
  async function writePhotoField(path, value, photos = [], viewer = null){
    const project = activeProject(), projectId = activeProjectId(project), orgId = firstMeasurePhotoOptions().orgId;
    if (!projectId || !orgId) throw new Error(pinText('pinned_save_first', 'Save the project before pinning photos.'));
    const target = { scope:'project', organizationId:orgId, projectId };
    const contract = await readFieldContract(orgId, projectId);
    const field = (contract.fields || []).find((entry) => entry.path === path);
    if (!field?.writable) throw new Error(pinText('pinned_not_writable', 'You cannot change this photo.'));
    const written = await window.PlatformAPI.publication.invoke(orgId, 'custom-fields.project.write', target, { values:{ [path]:value }, expectedRevision:contract.recordRevision }, { idempotencyKey:crypto.randomUUID() });
    const result = written?.result || written;
    if (result?.status && result.status !== 'succeeded') throw new Error(result.message || pinText('pinned_not_saved', 'The photo could not be saved.'));
    // Synchronize mounted controls so a later autosave cannot restore the old selection.
    updateLocalPhotoField(path, value, photos);
    viewer?.refreshActions?.();
    viewer?.refreshIndicators?.({ pulseId:'pinned_fields' });
  }

  function updateLocalPhotoField(path, value, photos = []){
    const project = activeProject();
    if (!project) return;
    const values = withFieldPathValue(projectFieldValues(project), path, value);
    project.custom_field_values = values;
    project.custom_fields = values;
    const hydrated = projectPhotoLibrary()?.hydrateProjectPhotos?.(project, firstMeasurePhotoOptions());
    if (hydrated) {
      project.thumbnail_photo_id = hydrated.thumbnail_photo_id;
      project.thumbnail_photo = hydrated.thumbnail_photo;
    }
    window.Portal?.ProjectStore?.cache?.(project);
    window.dispatchEvent(new CustomEvent('fm:projects:optimistic-update', { detail:{ project } }));
    const choices = photos.filter(Boolean).map((photo) => ({ media_id:projectPhotoId(photo), label:photo.file_name || photo.label, content_type:photo.content_type || photo.mime_type }));
    document.querySelectorAll('[data-fm-cf-input]').forEach((input) => {
      if (input.dataset.fmCfInput === path) window.FirstMateCustomFields?.setMediaValue?.(input, value, choices);
    });
    refreshPinnedSurfaces();
  }

  // Reads the photo fields' stored values again (after media is trashed the server may have cleared one).
  async function refreshPinnedValues(){
    const project = activeProject(), projectId = activeProjectId(project), orgId = firstMeasurePhotoOptions().orgId;
    if (!projectId || !orgId || typeof window.PlatformAPI?.publication?.read !== 'function') return;
    const response = await window.PlatformAPI.publication.read(orgId, { provider:'custom-fields-project', export:'values', target:{ scope:'project', organizationId:orgId, projectId } }).catch(() => null);
    const result = response?.result || response;
    if (result?.status !== 'ready' || activeProjectId() !== projectId) return;
    pinnedFields().forEach((field) => {
      const next = fieldPathValue(result.value || {}, field.path) ?? null;
      if (JSON.stringify(next) !== JSON.stringify(fieldPathValue(projectFieldValues(project), field.path) ?? null)) updateLocalPhotoField(field.path, next);
    });
  }

  function pinNotChanged(error){
    showToast(pinText('pinned_not_changed', 'Pinned photo not changed'), error?.message || '', false);
  }

  async function pinPhoto(field, photo, viewer){
    const id = projectPhotoId(photo);
    const value = field.many ? [...new Set([...pinnedIds(field), id])].map((media_id) => ({ media_id })) : { media_id:id };
    try {
      await writePhotoField(field.path, value, [photo], viewer);
      showToast(field.label, isCoverField(field) ? pinText('cover_set_toast', 'Cover photo updated.') : pinText('pinned_saved', 'Photo pinned.'), true);
    } catch (error) { pinNotChanged(error); }
  }

  async function unpinPhoto(field, photoId, viewer){
    const kept = photoId ? pinnedIds(field).filter((id) => id !== photoId) : [];
    const value = field.many ? kept.map((media_id) => ({ media_id })) : null;
    try {
      await writePhotoField(field.path, value, [], viewer);
      showToast(field.label, isCoverField(field) ? pinText('cover_removed_toast', 'Cover photo removed.') : pinText('pinned_removed', 'Photo unpinned.'), true);
    } catch (error) { pinNotChanged(error); }
  }

  // "Pin as <field>" and "Unpin from <field>" for each photo field ("Set as cover photo" and "Remove cover photo" for
  // the cover). They live in the viewer's action list, which
  // the viewer keeps by reference, so syncPinViewerActions can swap them in place once the fields are known.
  function pinViewerActions(){
    return [...topPinViewerActions(), ...pinnedFields().flatMap((field) => isCoverField(field) ? [
      {
        id:`pin_field:${field.path}`,
        pinField:true,
        label:pinText('cover_set_photo_action', 'Set as cover photo'),
        icon:'image',
        visible:({ photo }) => field.writable !== false && pinEligible(photo) && effectiveCoverId() !== projectPhotoId(photo),
        onClick:({ photo, viewer }) => pinPhoto(field, photo, viewer)
      },
      {
        id:`unpin_field:${field.path}`,
        pinField:true,
        label:pinText('cover_remove_photo_action', 'Remove cover photo'),
        icon:'xmark',
        visible:({ photo }) => field.writable !== false && coverRemovable(photo),
        onClick:({ photo, viewer }) => unpinPhoto(field, projectPhotoId(photo), viewer)
      }
    ] : [
      {
        id:`pin_field:${field.path}`,
        pinField:true,
        label:pinText('pinned_pin_as', `Pin as ${field.label}`, { v0:field.label }),
        icon:'thumbtack',
        visible:({ photo }) => field.writable !== false && pinEligible(photo) && !pinnedIds(field).includes(projectPhotoId(photo)),
        onClick:({ photo, viewer }) => pinPhoto(field, photo, viewer)
      },
      {
        id:`unpin_field:${field.path}`,
        pinField:true,
        label:pinText('pinned_unpin_from', `Unpin from ${field.label}`, { v0:field.label }),
        icon:'xmark',
        visible:({ photo }) => field.writable !== false && pinnedIds(field).includes(projectPhotoId(photo)),
        onClick:({ photo, viewer }) => unpinPhoto(field, projectPhotoId(photo), viewer)
      }
    ])];
  }

  function syncPinViewerActions(){
    [state.viewerActionList, state.fallbackViewerActionList].forEach((list) => {
      if (!Array.isArray(list)) return;
      for (let index = list.length - 1; index >= 0; index -= 1) if (list[index]?.pinField) list.splice(index, 1);
      list.unshift(...pinViewerActions());
    });
    state.activeViewer?.refreshActions?.();
    state.activeViewer?.refreshIndicators?.();
  }

  function pinnedIndicator(){
    return {
      id:'pinned_fields',
      label:({ photo }) => pinnedLabelsFor(projectPhotoId(photo)).join(', '),
      detail:pinText('pinned_indicator_detail', 'Pinned photo'),
      icon:'thumbtack',
      tone:'info',
      visible:({ photo }) => pinnedLabelsFor(projectPhotoId(photo)).length > 0
    };
  }

  // ---- Pinned to the top ----
  // Any photo or video in the library can be pinned to the top of the tab: the gallery shows pinned items first, in
  // one "Pinned" group, the latest pinned first (feed.js, options.pinnedAt). The pin is on the media record
  // (metadata.pinned and pinned_at, PATCH .../media/:id {pinned}), so everyone sees the same order. `changed` keeps
  // this session's pins by media id for the gallery's and the viewer's own copies of the photos.
  const topPins = { projectId:'', changed:new Map() };

  function topPinId(photo){
    return String(photo?.media_id || photo?.mediaId || '').trim();
  }

  function topPinEligible(photo){
    const id = topPinId(photo);
    return !!id && !photo?.uploading && !id.startsWith('local_') && !isTrashedPhoto(photo);
  }

  function topPinnedAt(photo){
    const id = topPinId(photo);
    if (!id) return '';
    if (topPins.projectId === activeProjectId() && topPins.changed.has(id)) return topPins.changed.get(id);
    const meta = photo?.metadata || {};
    return meta.pinned === true ? String(meta.pinned_at || '0') : '';
  }

  async function setTopPinned(photos, pin, viewer = null){
    const orgId = firstMeasurePhotoOptions().orgId;
    const projectId = activeProjectId();
    const ids = [...new Set(photos.filter((photo) => topPinEligible(photo) && !!topPinnedAt(photo) !== pin).map(topPinId))];
    if (!ids.length || !orgId || !projectId) return;
    const title = pin ? pinText('top_pinned_title', 'Pinned to the top') : pinText('top_unpinned_title', 'Unpinned');
    try {
      if (typeof window.PlatformAPI?.media?.setPinned !== 'function') throw new Error(pinText('top_pin_unavailable', 'Pinning is not available.'));
      const results = await Promise.allSettled(ids.map((id) => window.PlatformAPI.media.setPinned(orgId, id, pin)));
      if (topPins.projectId !== projectId) { topPins.projectId = projectId; topPins.changed.clear(); }
      const saved = new Map();
      results.forEach((result, index) => {
        if (result.status !== 'fulfilled') return;
        const meta = result.value?.media?.metadata || {};
        saved.set(ids[index], meta.pinned === true ? String(meta.pinned_at || '0') : '');
      });
      saved.forEach((at, id) => topPins.changed.set(id, at));
      if (saved.size) {
        const next = projectPhotosList().map((entry) => {
          const id = topPinId(entry);
          if (!saved.has(id)) return entry;
          const { pinned_at: _at, ...metadata } = entry.metadata || {};
          return { ...entry, metadata: saved.get(id) ? { ...metadata, pinned:true, pinned_at:saved.get(id) } : { ...metadata, pinned:false } };
        });
        setProjectPhotosList(next);
        const project = activeProject();
        if (project) project.photos = next.filter((photo) => !photo?.uploading).map(serializablePhoto);
        callHost('persistProject') || window.persistActiveBaseProject?.();
        state.gallery?.refresh?.();
        (viewer || state.activeViewer)?.refreshActions?.();
        (viewer || state.activeViewer)?.refreshIndicators?.({ pulseId:'pinned_top' });
      }
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
      showToast(title, saved.size === 1 ? '' : pinText('top_pin_count', `${saved.size} items`, { v0:saved.size }), true);
    } catch (error) {
      showToast(pinText('top_pin_not_changed', 'Pin not changed'), error?.message || '', false);
    }
  }

  function topPinViewerActions(){
    return [
      {
        id:'pin_top',
        pinField:true,
        label:pinText('top_pin_action', 'Pin to top'),
        icon:'thumbtack',
        visible:({ photo }) => topPinEligible(photo) && !topPinnedAt(photo),
        onClick:({ photo, viewer }) => setTopPinned([photo], true, viewer)
      },
      {
        id:'unpin_top',
        pinField:true,
        label:pinText('top_unpin_action', 'Unpin from top'),
        icon:'xmark',
        visible:({ photo }) => topPinEligible(photo) && !!topPinnedAt(photo),
        onClick:({ photo, viewer }) => setTopPinned([photo], false, viewer)
      }
    ];
  }

  function topPinIndicator(){
    return {
      id:'pinned_top',
      label:pinText('top_pinned_title', 'Pinned to the top'),
      detail:pinText('top_pinned_detail', 'Shown first in Photos'),
      icon:'thumbtack',
      tone:'info',
      visible:({ photo }) => !!topPinnedAt(photo)
    };
  }

  // The selection toolbar's pin: unpins when every selected item is pinned, else pins them all.
  function topPinSelectionAction(){
    const allPinned = (items) => items.length > 0 && items.every((item) => topPinnedAt(item.photo || item));
    return {
      id:'pin_top',
      label:(items = []) => allPinned(items) ? pinText('top_unpin_action', 'Unpin from top') : pinText('top_pin_action', 'Pin to top'),
      icon:'fa-thumbtack',
      onClick:async (items, helpers = {}) => {
        await setTopPinned(items.map((item) => item.photo || item), !allPinned(items));
        helpers.clearSelection?.();
        helpers.render?.();
      }
    };
  }

  // The gallery tile of a pinned photo carries a small pill in its top-right corner: "Cover" on the cover, else the
  // field's name. Every image tile has the (hidden) pill so a pin can be shown or cleared in place, without
  // rebuilding the gallery.
  function pinnedChipHtml(photoId){
    const id = String(photoId || '').trim();
    if (!id) return '';
    const cover = id === effectiveCoverId();
    const labels = [...(cover ? [pinText('cover_pill', 'Cover')] : []), ...pinnedFields().filter((field) => !isCoverField(field) && pinnedIds(field).includes(id)).map((field) => field.label)];
    if (!labels.length) return `<span class="r-photo-pin-chip" data-pinned-chip="${escapeHtml(id)}" hidden></span>`;
    const more = labels.length > 1 ? ` +${labels.length - 1}` : '';
    return `<span class="r-photo-pin-chip${cover ? ' is-cover' : ''}" data-pinned-chip="${escapeHtml(id)}"${cover ? ' data-project-cover-current' : ''} title="${escapeHtml(labels.join(', '))}"><i class="fas fa-${cover ? 'image' : 'thumbtack'}" aria-hidden="true"></i><span>${escapeHtml(labels[0])}${escapeHtml(more)}</span></span>`;
  }

  function renderPinnedTileBadge(item){
    const photo = item?.photo || {};
    return pinEligible(photo) ? pinnedChipHtml(projectPhotoId(photo)) : '';
  }

  function pinnedPhotoFor(id){
    return projectPhotosList().find((photo) => projectPhotoId(photo) === id && !isTrashedPhoto(photo)) || null;
  }

  function pinnedThumbSrc(id){
    const photo = pinnedPhotoFor(id);
    const src = String(photo?.thumb || photo?.thumbnail || photo?.src || '').trim();
    if (src) return src;
    try { return String(window.PlatformAPI?.media?.thumbnailUrl?.(firstMeasurePhotoOptions().orgId, id, 320) || ''); } catch (_) { return ''; }
  }

  function pinnedTileHtml(field){
    const ids = pinnedIds(field);
    const shown = ids.find((id) => pinnedPhotoFor(id)) || '';
    const path = escapeHtml(field.path);
    const label = escapeHtml(field.label);
    const canWrite = field.writable !== false;
    const src = shown ? pinnedThumbSrc(shown) : '';
    const count = ids.filter((id) => pinnedPhotoFor(id)).length;
    const face = shown
      ? `<button type="button" class="r-pinned-face" data-pinned-open="${path}" aria-label="${escapeHtml(pinText('pinned_open', `Open ${field.label}`, { v0:field.label }))}">${src ? `<img src="${escapeHtml(src)}" alt="" loading="lazy" draggable="false">` : '<i class="fas fa-image" aria-hidden="true"></i>'}${count > 1 ? `<span class="r-pinned-count">${count}</span>` : ''}</button>`
      : canWrite
        ? `<button type="button" class="r-pinned-face is-empty" data-pinned-choose="${path}"><i class="fas fa-image" aria-hidden="true"></i><span>${escapeHtml(pinText('pinned_choose', 'Choose photo'))}</span></button>`
        : `<span class="r-pinned-face is-empty"><i class="fas fa-image" aria-hidden="true"></i><span>${escapeHtml(pinText('pinned_none', 'No photo'))}</span></span>`;
    const more = shown && canWrite
      ? `<button type="button" class="r-pinned-more" data-pinned-menu="${path}" aria-haspopup="menu" aria-label="${escapeHtml(pinText('pinned_options', `${field.label} options`, { v0:field.label }))}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button>`
      : '';
    return `<div class="r-pinned-tile${shown ? '' : ' is-empty'}" data-pinned-field="${path}" role="listitem">${face}<div class="r-pinned-foot"><span class="r-pinned-label" title="${label}">${label}</span>${more}</div></div>`;
  }

  // The pinned tiles; nothing when the project has no photo fields but the cover. The gallery pins them into the
  // top-left corner of its first day (above the gallery when it has none, and on a phone).
  function pinnedRowHtml(){
    const fields = pinnedRowFields();
    if (!fields.length) return '<div data-pinned-photos data-notch-columns="1" hidden></div>';
    return `<section class="r-pinned" data-pinned-photos data-notch-columns="${fields.length}" aria-label="${escapeHtml(pinText('pinned_row_label', 'Pinned photos'))}"><div class="r-pinned-strip" role="list">${fields.map(pinnedTileHtml).join('')}</div></section>`;
  }

  function pinnedGalleryTiles(){
    const fields = pinnedRowFields();
    return fields.length ? { html:pinnedRowHtml(), columns:fields.length } : null;
  }

  // Repaints the pinned row and the tile pills in place after a field or its value changes.
  function refreshPinnedSurfaces(){
    const root = state.panelRoot;
    if (!root?.isConnected) return;
    const row = root.querySelector('[data-pinned-photos]');
    // The gallery places the pinned tiles by how many there are: a different number lays it out again.
    const shown = row && !row.hidden ? Number(row.dataset.notchColumns) || 0 : 0;
    if (shown !== pinnedRowFields().length && root.querySelector('#rPhotoFeedMount .pf-wrap')) { renderPhotoGallery(); return; }
    if (row) row.outerHTML = pinnedRowHtml();
    root.querySelectorAll('[data-pinned-chip]').forEach((chip) => { chip.outerHTML = pinnedChipHtml(chip.dataset.pinnedChip); });
    state.activeViewer?.refreshActions?.();
    state.activeViewer?.refreshIndicators?.();
  }

  // Opens a pinned photo in the gallery's own viewer (same actions, routing and indicators); the gallery tile may
  // be hidden by a search, so fall back to a viewer over the pinned photos.
  function openPinnedPhoto(field){
    const root = state.panelRoot;
    const photos = pinnedIds(field).map(pinnedPhotoFor).filter(Boolean);
    if (!photos.length) return;
    const tile = [...(root?.querySelectorAll?.('[data-photo-feed-id]') || [])].find((node) => String(node.dataset.photoFeedId || '').endsWith(`::${projectPhotoId(photos[0])}`));
    if (tile && !tile.closest('.selection-mode')) { tile.click(); return; }
    if (!window.FirstMateMarkup?.openPhotoViewer) return;
    const actions = state.fallbackViewerActionList = portalViewerActions();
    const viewer = window.FirstMateMarkup.openPhotoViewer({
      photos,
      index:0,
      project:activeProject() || {},
      boundsTarget:root,
      projectLinkEnabled:false,
      actions,
      indicators:portalViewerIndicators(),
      onClose:() => {
        setActiveViewer(null);
        setProjectPhotoFocus(false);
      }
    });
    setActiveViewer(viewer);
    setProjectPhotoFocus(true, viewer);
  }

  function choosePinnedPhoto(field){
    const feed = Portal.PhotoFeed;
    if (typeof feed?.openProjectMediaPicker !== 'function') return null;
    closePinnedMenu();
    return feed.openProjectMediaPicker({
      id:'pinned-photo-picker',
      projectId:activeProjectId(),
      title:field.label,
      subtitle:pinText('pinned_picker_subtitle', 'Choose from this project’s photos.'),
      photos:projectPhotosList().filter((photo) => pinEligible(photo) && !isTrashedPhoto(photo)),
      selectedIds:pinnedIds(field),
      multiple:field.many,
      imageOnly:true,
      accept:'image/*',
      onUpload:async (files) => {
        const added = (await addPhotoFiles(files)) || [];
        return { photos:added, selectedIds:added.map((photo) => projectPhotoId(photo)).filter(Boolean) };
      },
      onConfirm:(chosen) => {
        const picked = (chosen || []).filter(pinEligible);
        // An upload still in progress has no library id yet; keep the picker open until it does.
        if (!picked.length) return false;
        const value = field.many ? picked.map((photo) => ({ media_id:projectPhotoId(photo) })) : { media_id:projectPhotoId(picked[0]) };
        writePhotoField(field.path, value, picked)
          .then(() => showToast(field.label, pinText('pinned_saved', 'Photo pinned.'), true))
          .catch(pinNotChanged);
      }
    });
  }

  function closePinnedMenu(){
    pinned.menu?.remove();
    pinned.menu = null;
    pinned.menuCleanup?.();
    pinned.menuCleanup = null;
  }

  // The tile's ⋯ menu: change or remove. A small custom menu, placed beside the button.
  function openPinnedMenu(field, button){
    closePinnedMenu();
    const menu = document.createElement('div');
    menu.className = 'r-pinned-menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `
      <button type="button" role="menuitem" data-pinned-menu-change><i class="fas fa-images" aria-hidden="true"></i>${escapeHtml(field.many ? pinText('pinned_change_many', 'Change photos') : pinText('pinned_change', 'Change photo'))}</button>
      <button type="button" role="menuitem" class="danger" data-pinned-menu-remove><i class="fas fa-xmark" aria-hidden="true"></i>${escapeHtml(field.many ? pinText('pinned_remove_many', 'Remove all') : pinText('pinned_remove', 'Remove'))}</button>`;
    document.body.appendChild(menu);
    const rect = button.getBoundingClientRect();
    const width = menu.offsetWidth, height = menu.offsetHeight;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const below = rect.bottom + 6;
    menu.style.left = `${left}px`;
    menu.style.top = `${below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : below}px`;
    menu.querySelector('[data-pinned-menu-change]').addEventListener('click', () => choosePinnedPhoto(field));
    menu.querySelector('[data-pinned-menu-remove]').addEventListener('click', () => { closePinnedMenu(); unpinPhoto(field, '', state.activeViewer); });
    const outside = (event) => { if (!menu.contains(event.target) && event.target !== button && !button.contains(event.target)) closePinnedMenu(); };
    const key = (event) => { if (event.key === 'Escape') { event.stopPropagation(); closePinnedMenu(); button.focus(); } };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('resize', closePinnedMenu);
    pinned.menu = menu;
    pinned.menuCleanup = () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', closePinnedMenu);
    };
    menu.querySelector('button')?.focus();
  }

  function bindPinnedControls(root){
    if (!root || root.__fmPinnedBound) return;
    root.__fmPinnedBound = true;
    root.addEventListener('click', (event) => {
      const control = event.target?.closest?.('[data-pinned-open],[data-pinned-choose],[data-pinned-menu]');
      if (!control || !root.contains(control)) return;
      event.preventDefault();
      event.stopPropagation();
      const path = control.dataset.pinnedOpen || control.dataset.pinnedChoose || control.dataset.pinnedMenu;
      const field = pinnedFields().find((entry) => entry.path === path);
      if (!field) return;
      if (control.dataset.pinnedOpen) openPinnedPhoto(field);
      else if (control.dataset.pinnedChoose) choosePinnedPhoto(field);
      else if (pinned.menu) closePinnedMenu();
      else openPinnedMenu(field, control);
    });
  }

  // A photo's tags, saved on its media record and kept on the project's photo list.
  async function saveProjectPhotoTags(photoId, tags){
    const mediaId = await uploadedMediaId(photoId);
    if (photoId && !mediaId) throw new Error(globalThis.PlatformLanguage?.text("photos","camera_not_uploaded","This photo was not uploaded.") ?? "This photo was not uploaded.");
    if (!mediaId || typeof window.PlatformAPI?.media?.updateTags !== 'function') throw new Error('Media tagging is not available.');
    const result = await window.PlatformAPI.media.updateTags(firstMeasurePhotoOptions().orgId, mediaId, tags);
    const next = projectPhotosList().map((entry) => projectPhotoId(entry) === mediaId ? {
      ...entry,
      tags,
      metadata: { ...(entry.metadata || {}), tags }
    } : entry);
    setProjectPhotosList(next);
    const project = activeProject();
    if (project) project.photos = next.map(serializablePhoto);
    callHost('persistProject') || window.persistActiveBaseProject?.();
    return result;
  }

  // Every tag already on this project's photos, most used first: the camera offers them first (GP-259).
  function projectPhotoTags(){
    const counts = new Map();
    projectPhotosList().forEach((photo) => {
      const tags = [...(Array.isArray(photo?.tags) ? photo.tags : []), ...(Array.isArray(photo?.metadata?.tags) ? photo.metadata.tags : [])];
      new Set(tags.map((tag) => String(tag || '').trim()).filter(Boolean)).forEach((tag) => counts.set(tag, (counts.get(tag) || 0) + 1));
    });
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
  }

  // The camera is open (GP-259): the project window goes dark and gives the camera its bottom bar.
  function announceCamera(open){
    window.dispatchEvent(new CustomEvent('fm:project-camera', { detail: { open: !!open, projectId: activeProjectId() } }));
  }

  // Walkthrough (GP-265): a dictated transcript with the photos taken during it in place, saved as one project note
  // tagged Walkthrough. Its photos are uploaded as that note's attachments, which the server also files in this
  // project's Photos (owner project, slot photos), so they show here once (fm:project-note-media-uploaded).
  const walkText = (key, fallback) => globalThis.PlatformLanguage?.text('photos', key, fallback) ?? fallback;
  const walkNotes = () => {
    const notes = window.Portal?.ProjectNotes;
    return notes && typeof notes.add === 'function' && typeof notes.prepareUpload === 'function' ? notes : null;
  };
  function canWalkthrough(){
    return !!walkNotes() && typeof window.FirstMateAudioNotes?.transcribe === 'function' && !!firstMeasurePhotoOptions().orgId;
  }
  async function uploadWalkthroughPhoto(file){
    const notes = walkNotes();
    if (!notes) throw new Error(walkText('walk_unavailable', 'Walkthroughs cannot be saved here.'));
    await ensureProjectForWrite();
    const prepared = await notes.prepareUpload(activeProject(), file);
    if (!prepared?.attachment?.media_id) throw new Error(walkText('camera_not_uploaded', 'This photo was not uploaded.'));
    return { ...prepared, media_id: prepared.attachment.media_id };
  }
  // The walkthrough is written down and saved as a note by the camera library, the same way from every camera
  // (GP-287); this tab only names the project.
  function saveWalkthrough(walk){
    const project = activeProject();
    if (!project) throw new Error(walkText('walk_unavailable', 'Walkthroughs cannot be saved here.'));
    return window.FirstMateCamera.saveWalkthroughNote(project, walk);
  }

  // GP-273: with the document scanner (documents.scanner) and somewhere to put a scan, the camera's Scan makes a
  // document, as Scan in Docs' New does: the pages are reviewed (cropped, straightened, cleaned up) and saved as one
  // PDF through the paper intake (documents.ingestion) or into Project Docs. Without it, a scan is a photo tagged
  // Document, as before.
  function scanFlag(key){
    return window.Portal?.capabilities?.current?.()?.effective_by_key?.[key] === true;
  }
  function scansMakeDocuments(){
    return scanFlag('documents.scanner') && (scanFlag('documents.ingestion') || scanFlag('platform.project_docs'));
  }
  // The scanner's review is loaded when the camera is mounted, so it is there by the time Done is tapped.
  function ensureDocumentScanner(){
    if (typeof window.FirstMateDocumentScanner?.review === 'function') return Promise.resolve(true);
    state.scannerLoading ||= new Promise((resolve) => {
      const script = document.createElement('script');
      let src = '/libraries/document-scanner/document-scanner.js?v=20261125-gp273-review';
      try { src = new URL('../../document-scanner/document-scanner.js?v=20261125-gp273-review', SCRIPT_URL || window.location.href).toString(); } catch (_) { /* keep the absolute path */ }
      script.src = src;
      script.async = true;
      script.onload = () => resolve(typeof window.FirstMateDocumentScanner?.review === 'function');
      script.onerror = () => { state.scannerLoading = null; resolve(false); };
      document.head.appendChild(script);
    });
    return state.scannerLoading;
  }
  function pdfBase64(file){
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || '').split(',').pop() || '');
      reader.onerror = () => reject(reader.error || new Error('Could not read the file.'));
      reader.readAsDataURL(file);
    });
  }
  async function saveScannedDocument(file){
    const orgId = firstMeasurePhotoOptions().orgId;
    const projectId = activeProjectId();
    if (!orgId || !projectId) throw new Error(globalThis.PlatformLanguage?.text("photos","scan_no_project","Save the project before scanning documents into it.") ?? "Save the project before scanning documents into it.");
    let saved;
    if (scanFlag('documents.ingestion') && window.DocumentsAPI?.ingestion?.upload) {
      saved = (await window.DocumentsAPI.ingestion.upload(orgId, { file_name: file.name, content_type: 'application/pdf', data_base64: await pdfBase64(file), project_id: projectId }))?.document;
    } else if (window.PlatformAPI?.projectDocuments?.upload) {
      saved = (await window.PlatformAPI.projectDocuments.upload(orgId, projectId, file, { title: file.name, document_type: 'document' }))?.document;
    } else {
      throw new Error(globalThis.PlatformLanguage?.text("photos","scan_nowhere","Scanned documents cannot be saved here.") ?? "Scanned documents cannot be saved here.");
    }
    try { window.dispatchEvent(new CustomEvent('fm:documents:refresh', { detail: { project_id: projectId, document_id: String(saved?.id || '') } })); } catch (_) {}
    showToast(globalThis.PlatformLanguage?.text("photos","scan_saved_title","Document scanned") ?? "Document scanned", globalThis.PlatformLanguage?.text("photos","scan_saved","It is in Docs.") ?? "It is in Docs.", true);
    return saved || file;
  }
  // One review per scan: its crops, look and name last until it is saved or discarded.
  async function reviewScans(scans, step){
    if (!(await ensureDocumentScanner())) {
      showToast(globalThis.PlatformLanguage?.text("photos","scan_unavailable_title","Scan") ?? "Scan", globalThis.PlatformLanguage?.text("photos","scan_unavailable","The document scanner could not be loaded. Check the connection and tap Done again.") ?? "The document scanner could not be loaded. Check the connection and tap Done again.", false);
      return false;
    }
    state.scanReview ||= window.FirstMateDocumentScanner.review({ save: saveScannedDocument });
    const result = await state.scanReview(scans, step);
    if (result !== false) state.scanReview = null;
    return result;
  }

  // The phone camera (FirstMateCamera) lives beside the gallery, not in it, so gallery re-renders (one per
  // finished upload) never stop the camera. Photos go through addPhotoFiles, the tab's upload pipeline.
  function mountProjectCamera(galleryRoot){
    const host = galleryRoot?.parentElement;
    if (!host || !window.FirstMateCamera?.mount) return;
    if (state.camera?.bar?.isConnected && state.camera.bar.parentElement === host) return;
    if (state.camera?.isOpen?.()) announceCamera(false);
    state.camera?.destroy?.();
    const scanDocuments = scansMakeDocuments();
    state.camera = window.FirstMateCamera.mount(host, {
      label: globalThis.PlatformLanguage?.text("photos","camera_bar","Take photos") ?? "Take photos",
      headless: true,
      modes: ['photo', 'video', 'scan', ...(canWalkthrough() ? ['walkthrough'] : [])],
      knownTags: projectPhotoTags,
      // GP-259: a photo is in the gallery the moment it is taken, shown from the file on this device; its upload
      // (one at a time, behind the camera) then fills in the same tile.
      onCapture: (entry) => { if (!entry.walkthrough && !(scanDocuments && entry.kind === 'scan')) addCameraPlaceholder(entry); },
      ...(scanDocuments ? { scanReview: reviewScans } : {}),
      upload: async (file, entry) => {
        const placeholder = entry ? state.cameraPlaceholders.get(entry.id) : null;
        try {
          const [photo] = await addPhotoFiles([file], { rethrow: true, placeholders: placeholder ? [placeholder] : [], mediaMetadata: { capture: 'camera', ...(entry?.kind ? { capture_mode: entry.kind } : {}) } });
          if (!photo) throw new Error(globalThis.PlatformLanguage?.text("photos","camera_not_uploaded","This photo was not uploaded.") ?? "This photo was not uploaded.");
          return photo;
        } catch (error) {
          if (placeholder) { removeUploadPlaceholder(placeholder.id); renderPhotoGallery(); }
          throw error;
        } finally {
          if (entry) state.cameraPlaceholders.delete(entry.id);
        }
      },
      // A walkthrough photo reached Photos through its note, not this tab's list: its tags go on the media record
      // and the list reads them back, rather than saving a list that may not have the photo yet.
      saveTags: async (entry, tags, mediaId) => {
        if (!entry.walkthrough) { await saveProjectPhotoTags(mediaId, tags); if (state.active) renderPhotoGallery(); return; }
        await window.PlatformAPI?.media?.updateTags?.(firstMeasurePhotoOptions().orgId, mediaId, tags);
        state.mediaHydrationPromise = null;
        if (state.active) hydrateOwnedProjectMedia();
      },
      uploadWalkthroughPhoto,
      orgId: firstMeasurePhotoOptions().orgId,
      saveWalkthrough,
      saveMarkup: (entry, items, mediaId) => window.FirstMateMarkup?.saveMarkup?.(firstMeasurePhotoOptions().orgId, mediaId, items),
      onOpen: () => announceCamera(true),
      // The camera is on screen (or could not start): now the gallery behind it and the scanner's review (GP-444).
      onStarted: () => afterCameraStarted(scanDocuments),
      onClose: () => {
        state.cameraStarted = false;
        announceCamera(false);
        // The gallery is not drawn behind the open camera (each photo would redraw it while the shutter is busy);
        // it is drawn once, now, with every photo just taken.
        if (state.galleryDirty || (state.active && !galleryShown())) { state.galleryDirty = false; renderPhotoGallery(); }
      }
    });
    state.cameraMounted?.();
  }

  function addCameraPlaceholder(entry){
    if (!entry?.file || state.cameraPlaceholders.has(entry.id) || !isAcceptedProjectMediaFile(entry.file)) return;
    const placeholder = uploadPlaceholderPhoto(entry.file, projectPhotosList().length);
    state.cameraPlaceholders.set(entry.id, placeholder);
    setProjectPhotosList([...projectPhotosList(), placeholder]);
    window.dispatchEvent(new CustomEvent('fm:project-media-upload-started', { detail: { projectId: activeProjectId(), photos: [placeholder] } }));
    renderPhotoGallery();
  }

  function afterCameraStarted(scanDocuments){
    if (scanDocuments) void ensureDocumentScanner();
    state.cameraStarted = true;
    galleryAfterPreview();
  }
  // The gallery behind the camera is drawn once the preview is on screen, a frame later so the preview paints first.
  function galleryAfterPreview(){
    if (state.camera?.isOpen?.() ? !state.cameraStarted : cameraExpected()) {
      // Until then; a camera that never opens leaves the gallery to be drawn a moment later.
      clearTimeout(state.galleryTimer);
      state.galleryTimer = setTimeout(() => { if (state.active && !galleryShown() && !state.camera?.isOpen?.()) renderPhotoGallery(); }, 3000);
      return;
    }
    requestAnimationFrame(() => setTimeout(() => { if (state.active && !galleryShown()) renderPhotoGallery(); }, 0));
  }

  // GP-444: the project window is about to open the camera (its camera button): the tab, activated for it, leaves its
  // gallery until the camera is on screen.
  function expectCamera(){ state.cameraExpectedAt = Date.now(); }
  function cameraExpected(){ return !!state.cameraExpectedAt && Date.now() - state.cameraExpectedAt < 3000; }

  // Straight into the camera (the camera button in the project's phone bottom bar, GP-259). The camera is mounted
  // beside the gallery's place without drawing the gallery (GP-444); only when that place is not there yet does it
  // wait for the gallery, for at most two seconds, without polling.
  async function openCamera(){
    state.cameraExpectedAt = 0;
    if (!state.camera?.bar?.isConnected) {
      ensureMounted();
      const root = resolveGalleryRoot();
      if (root && Portal.PhotoFeed?.mountProjectGallery && !Portal.ExteriorOrder?.active()) mountProjectCamera(root);
      else if (!galleryShown()) renderPhotoGallery();
    }
    if (!state.camera?.bar?.isConnected) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => { state.cameraMounted = null; resolve(); }, 2000);
        state.cameraMounted = () => { clearTimeout(timer); state.cameraMounted = null; resolve(); };
        setTimeout(() => { if (state.active && !state.camera?.bar?.isConnected && !galleryShown()) renderPhotoGallery(); }, 250);
      });
    }
    if (!state.camera?.bar?.isConnected) return false;
    if (!state.camera.isOpen()) state.camera.open();
    return true;
  }
  function closeCamera(){ if (state.camera?.isOpen?.()) state.camera.close(); }

  function injectPinnedCss(){
    const css = `
      .r-pinned{margin:0 0 18px}
      .pf-notch .r-pinned{margin:0;height:100%}
      .pf-notch .r-pinned-strip{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:6px;height:100%;flex-wrap:nowrap}
      .pf-notch .r-pinned-tile{width:auto;height:100%;display:flex;flex-direction:column}
      .pf-notch .r-pinned-face{flex:1 1 auto;height:auto;min-height:72px;border-radius:8px}
      .pf-notch .r-pinned-foot{margin-top:3px;height:24px}
      .pf-notch-stacked .pf-notch .r-pinned-strip{display:flex;flex-wrap:wrap}
      .pf-notch-stacked .pf-notch .r-pinned-tile{width:132px;height:auto}
      .pf-notch-stacked .pf-notch .r-pinned-face{height:92px;flex:none}
      .r-pinned-strip{display:flex;flex-wrap:wrap;gap:12px}
      .r-pinned-tile{position:relative;flex:0 0 auto;width:132px;min-width:0}
      .r-pinned-face{position:relative;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:6px;width:100%;height:92px;margin:0;padding:0;border:1px solid #eaecf0;border-radius:10px;background:#f2f4f7;overflow:hidden;cursor:pointer;font:inherit;color:#667085;box-shadow:0 1px 2px rgba(16,24,40,.05)}
      .r-pinned-face img{display:block;width:100%;height:100%;object-fit:cover;transition:transform .2s ease}
      .r-pinned-face:hover img{transform:scale(1.03)}
      .r-pinned-face:focus-visible,.r-pinned-more:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .r-pinned-face.is-empty{border:1.5px dashed color-mix(in srgb,var(--primary,#d93025) 38%,#d0d5dd);background:color-mix(in srgb,var(--primary,#d93025) 5%,#fff);color:var(--primary-readable,var(--primary,#d93025));box-shadow:none;font-size:12px;font-weight:700}
      .r-pinned-face.is-empty i{font-size:18px;opacity:.75}
      span.r-pinned-face.is-empty{cursor:default;border-color:#d0d5dd;background:#f9fafb;color:#98a2b3}
      button.r-pinned-face.is-empty:hover{background:color-mix(in srgb,var(--primary,#d93025) 10%,#fff)}
      .r-pinned-count{position:absolute;right:6px;bottom:6px;min-width:22px;height:20px;padding:0 6px;border-radius:999px;background:rgba(15,23,42,.62);color:#fff;font-size:11px;font-weight:800;line-height:20px;text-align:center;backdrop-filter:blur(8px)}
      .r-pinned-foot{display:flex;align-items:center;gap:4px;min-width:0;height:26px;margin-top:4px}
      .r-pinned-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;font-weight:700;color:#344054}
      .r-pinned-more{flex:none;width:24px;height:24px;border:0;border-radius:7px;background:transparent;color:#667085;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;font-size:13px}
      .r-pinned-more:hover{background:#f2f4f7;color:#101828}
      .r-pinned-menu{position:fixed;z-index:2147483600;min-width:168px;padding:5px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;box-shadow:0 12px 32px rgba(16,24,40,.16),0 2px 6px rgba(16,24,40,.06);display:flex;flex-direction:column;gap:2px}
      .r-pinned-menu button{display:flex;align-items:center;gap:9px;height:34px;padding:0 10px;border:0;border-radius:7px;background:transparent;color:#101828;font:inherit;font-size:13px;font-weight:600;text-align:left;cursor:pointer;white-space:nowrap}
      .r-pinned-menu button i{width:14px;color:#667085;text-align:center}
      .r-pinned-menu button:hover,.r-pinned-menu button:focus-visible{background:#f2f4f7;outline:none}
      .r-pinned-menu button.danger,.r-pinned-menu button.danger i{color:#b42318}
      .r-pinned-menu button.danger:hover{background:#fef3f2}
      .r-photo-pin-chip{position:absolute;top:7px;right:7px;z-index:3;display:inline-flex;align-items:center;gap:5px;max-width:calc(100% - 44px);height:24px;padding:0 9px;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 6px 14px rgba(15,23,42,.16);pointer-events:none;animation:rPinnedIn .28s ease}
      .r-photo-pin-chip[hidden]{display:none}
      .r-photo-pin-chip>span{overflow:hidden;text-overflow:ellipsis}
      .r-photo-pin-chip i{font-size:9px}
      @keyframes rPinnedIn{from{opacity:0;transform:scale(.96)}to{opacity:1;transform:none}}
      @media(prefers-reduced-motion:reduce){.r-photo-pin-chip{animation:none}.r-pinned-face img{transition:none}}
      @media(max-width:760px){
        #rPhotoGallery.r-photo-wrap{padding:0;background:#fff}
        .fmc-host>#rPhotoGallery .pf-scroll{padding-bottom:68px}
        .fm-project-content:has(~ * > [data-tray-camera]) .fmc-host>.fmc-bar{display:none}
        .fm-project-content:has(~ * > [data-tray-camera]) .fmc-host>#rPhotoGallery .pf-scroll{padding-bottom:12px}
        .fmc-host.fmc-host-desktop>#rPhotoGallery .pf-scroll{padding-bottom:12px}
        .fmc-host:is(:has(> :where(#rPhotoGallery) > .pf-has-seldock),:has(> :where(#rPhotoGallery) > :where(.pf-gallery-host) > :where(.pf-wrap) > :where(.pf-toolbar).pf-menu-open))>.fmc-bar{transform:translateY(calc(100% + 24px));opacity:0;pointer-events:none}
        .r-pinned{margin:0;padding:10px 0 4px;border-bottom:1px solid #f2f4f7}
        .r-pinned-strip{flex-wrap:nowrap;gap:8px;overflow-x:auto;padding:0 12px;scroll-snap-type:x proximity;scrollbar-width:none;-webkit-overflow-scrolling:touch}
        .r-pinned-strip::-webkit-scrollbar{display:none}
        .r-pinned-tile{width:104px;scroll-snap-align:start}
        .r-pinned-face{height:72px;border-radius:9px}
        .r-pinned-foot{height:24px;margin-top:2px}
        .r-pinned-label{font-size:11px}
        .r-pinned-more{width:26px;height:26px}
        .pf-wrap[data-mobile-grid=dense] .r-photo-pin-chip{top:5px;right:5px;height:20px;padding:0 7px;gap:4px;font-size:9px}
      }
    `;
    if (typeof util.injectCSS === 'function') util.injectCSS('project-photos-pinned', css);
    else if (!document.getElementById('project-photos-pinned')) {
      const style = document.createElement('style');
      style.id = 'project-photos-pinned';
      style.textContent = css;
      document.head.appendChild(style);
    }
  }

  function portalViewerIndicators(){
    const indicators = [{
      id:'project_note_conversation',
      label:(globalThis.PlatformLanguage?.text("photos","m_aad5e273abd212","Project note") ?? "Project note"),
      detail:'This media has a Notes conversation',
      icon:'comments',
      tone:'info',
      visible:({ photo }) => String(photo?.metadata?.source || '').toLowerCase() === 'project_notes'
    }];
    indicators.push(topPinIndicator(), pinnedIndicator());
    if (!window.customerPortalMediaEnabled?.()) return indicators;
    indicators.push({
      id: 'customer_portal_shared',
      label: (globalThis.PlatformLanguage?.text("photos","m_58f4d4dde98ff6","Shared with customer") ?? "Shared with customer"),
      detail: 'Visible in Customer Portal',
      icon: 'check',
      tone: 'success',
      visible: ({ photo }) => portalSharedMediaIds().has(projectPhotoId(photo))
    });
    return indicators;
  }

  function portalViewerActions(){
    const conversationAction = {
      id:'open_project_note_conversation',
      label:(globalThis.PlatformLanguage?.text("photos","m_0b4fd28e57de4f","Open Note Conversation") ?? "Open Note Conversation"),
      icon:'comments',
      visible:({ photo }) => String(photo?.metadata?.source || '').toLowerCase() === 'project_notes',
      onClick:async ({ photo }) => {
        const oid = firstMeasurePhotoOptions().orgId;
        const projectId = activeProjectId();
        const mediaId = projectPhotoId(photo);
        const ensured = await window.ChannelsAPI?.channels?.ensureProject?.(oid, projectId);
        const channelId = ensured?.channel?.id;
        if (!channelId) return;
        const result = await window.ChannelsAPI?.resources?.list?.(oid, channelId, { type:'media' });
        const ref = (result?.resources || []).find((item) => String(item.resource_id) === mediaId && item.source_message_id);
        window.dispatchEvent(new CustomEvent('fm:open-channel-message', {
          detail:{ channel_id:channelId, message_id:ref?.source_message_id || '' }
        }));
      }
    };
    if (!window.customerPortalMediaEnabled?.()) return [...pinViewerActions(),conversationAction];
    const available = ({ photo }) => !!projectPhotoId(photo) && !!window.customerPortalProjectId?.();
    return [
      ...pinViewerActions(),
      conversationAction,
      {
        id: 'share_customer_portal',
        label: (globalThis.PlatformLanguage?.text("photos","m_a39840b5c977a8","Share to Portal") ?? "Share to Portal"),
        pendingLabel: 'Sharing…',
        icon: 'link',
        visible: (context) => available(context) && !portalSharedMediaIds().has(projectPhotoId(context.photo)),
        onClick: ({ photo, viewer }) => updateFocusedPortalSharing(photo, true, viewer)
      },
      {
        id: 'unshare_customer_portal',
        label: (globalThis.PlatformLanguage?.text("photos","m_9f74ba121a3c17","Remove from Portal") ?? "Remove from Portal"),
        pendingLabel: 'Removing…',
        icon: 'link-slash',
        className: 'danger',
        visible: (context) => available(context) && portalSharedMediaIds().has(projectPhotoId(context.photo)),
        onClick: ({ photo, viewer }) => updateFocusedPortalSharing(photo, false, viewer)
      }
    ];
  }

  function renderPhotoGallery(){
    if (Portal.ExteriorOrder?.active()) { Portal.ExteriorOrder.renderPhotos?.(); return; }
    if (state.camera?.isOpen?.() && galleryShown()) { state.galleryDirty = true; return; }
    ensureMounted();
    const root = resolveGalleryRoot();
    if (!root) return;
    state.panelRoot = root;
    const photos = projectPhotosList();
    if (Portal.PhotoFeed?.mountProjectGallery) {
      const project = callHost('getProject') || state.model?.state?.activeBaseProject || window.activeBaseProject || {};
      // Drawn again for the same project (photos added, changed or removed): the gallery stays where it was scrolled.
      const scrollTop = state.galleryProjectId === activeProjectId(project) ? root.querySelector('.pf-scroll')?.scrollTop || 0 : 0;
      state.galleryProjectId = activeProjectId(project);
      root.innerHTML = `
        <div id="rPhotoFeedMount" style="height:100%;min-height:0"></div>
        <input type="file" id="rPhotoInput" accept="${PHOTO_ACCEPT}" multiple style="display:none">
      `;
      const input = root.querySelector('#rPhotoInput');
      input?.addEventListener('change', async () => {
        await addPhotoFiles(input.files);
        input.value = '';
      });
      injectPinnedCss();
      bindPinnedControls(root);
      closePinnedMenu();
      const viewerActions = state.viewerActionList = portalViewerActions();
      if (topPins.projectId !== state.galleryProjectId) { topPins.projectId = state.galleryProjectId; topPins.changed.clear(); }
      state.gallery = Portal.PhotoFeed.mountProjectGallery(root.querySelector('#rPhotoFeedMount'), {
        project,
        photos,
        title: '',
        uploadLabel: 'Upload',
        mobileGrid: 'dense',
        enableProjectLinks: false,
        projectLinkEnabled: false,
        boundsTarget: root,
        routeScope: 'project',
        initialPhotoId: window.pendingRoutePhotoId,
        selectionActions: portalSelectionActions(),
        pinnedTiles: pinnedGalleryTiles,
        pinnedAt: (item) => topPinnedAt(item?.photo),
        renderTileBadge: renderPinnedTileBadge,
        viewerActions,
        viewerIndicators: portalViewerIndicators(),
        onProjectPhotosChanged: (photos) => {
          setProjectPhotosList(photos);
          const project = activeProject();
          if(project) project.photos = photos;
          // A pinned photo that was trashed or removed: the server decides what its field keeps, so read it again.
          const available = new Set(photos.filter((photo) => !isTrashedPhoto(photo)).map((photo) => projectPhotoId(photo)));
          if (pinnedFields().some((field) => pinnedIds(field).some((id) => !available.has(id)))) refreshPinnedValues();
          refreshPinnedSurfaces();
        },
        onTagsChange: ({ photo, tags }) => saveProjectPhotoTags(projectPhotoId(photo), tags),
        onViewerOpen: (viewer) => {
          setActiveViewer(viewer);
          setProjectPhotoFocus(true, viewer);
          ensurePortalSharingLoaded(viewer);
        },
        onViewerClose: () => {
          setActiveViewer(null);
          window.pendingRoutePhotoId = '';
          setProjectPhotoFocus(false);
        },
        onUpload: () => input?.click()
      });
      if (scrollTop) { const scroller = root.querySelector('.pf-scroll'); if (scroller) scroller.scrollTop = scrollTop; }
      mountProjectCamera(root);
      return;
    }

    if (!photos.length) {
      root.innerHTML = `
        <div class="r-photo-empty" id="rPhotoDropZone">
          <strong>${(globalThis.PlatformLanguage?.htmlText("photos","m_72c4eca00405ce","No media uploaded yet") ?? "No media uploaded yet")}</strong>
          <div>${(globalThis.PlatformLanguage?.htmlText("photos","m_a5e1cd4c41f31c","This project does not have any photos or videos yet.") ?? "This project does not have any photos or videos yet.")}</div>
          <div class="r-photo-empty-tile" id="rPhotoUploadEmpty">
            <div class="r-photo-empty-plus">+</div>
          </div>
        </div>
        <input type="file" id="rPhotoInput" accept="${String(PHOTO_ACCEPT)}" multiple style="display:none">
      `;
      bindPhotoUploadUI();
      return;
    }

    window.activePhotoIndex = Math.max(0, Math.min(Number(window.activePhotoIndex || 0), photos.length - 1));
    const active = photos[window.activePhotoIndex];

    if (!window.photoViewerOpen) {
      root.innerHTML = `
        <div class="r-photo-gallery is-grid">
          <div class="r-photo-gallery-head">
            <strong>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("photos","m_7aeb1a825e7d39",`${v0} media item${v1}`,{v0,v1}) ?? `${v0} media item${v1}`)(photos.length,photos.length === 1 ? '' : 's')}</strong>
            <button type="button" class="r-photo-upload" id="rPhotoUploadBtn"><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("photos","m_9ca9dace4f122f"," Upload") ?? " Upload")}</button>
          </div>
          <div class="r-photo-grid-only" id="rPhotoGridOnly">
            ${String(photos.map((photo, index) => `
              <button type="button" class="r-photo-thumb" data-photo-index="${index}">
                ${projectMediaThumbHtml(photo)}
              </button>
            `).join(''))}
          </div>
        </div>
        <input type="file" id="rPhotoInput" accept="${String(PHOTO_ACCEPT)}" multiple style="display:none">
      `;
      root.querySelectorAll('.r-photo-thumb').forEach((btn) => {
        btn.addEventListener('click', () => {
          window.activePhotoIndex = Number(btn.dataset.photoIndex || 0);
          if (window.FirstMateMarkup?.openPhotoViewer) {
            const viewer = window.FirstMateMarkup.openPhotoViewer({
              photos,
              index: window.activePhotoIndex,
              project: window.activeBaseProject || {},
              boundsTarget: root,
              projectLinkEnabled: false,
              actions: (state.fallbackViewerActionList = portalViewerActions()),
              indicators: portalViewerIndicators(),
              onClose: () => {
                setActiveViewer(null);
                setProjectPhotoFocus(false);
              }
            });
            setActiveViewer(viewer);
            setProjectPhotoFocus(true, viewer);
            ensurePortalSharingLoaded(viewer);
          } else {
            window.photoViewerOpen = true;
            renderPhotoGallery();
          }
        });
      });
      bindPhotoUploadUI();
      return;
    }

    root.innerHTML = `
      <div class="r-photo-gallery viewer">
        <div class="r-photo-viewer-head">
          <button type="button" class="r-photo-upload" id="rPhotoBack"><i class="fas fa-arrow-left"></i>${(globalThis.PlatformLanguage?.htmlText("photos","m_1dcaeaad30c689"," All Photos") ?? " All Photos")}</button>
          <div class="r-photo-viewer-title">${String(escapeHtml(active.label))}</div>
          <div style="width:96px"></div>
        </div>
        <div class="r-photo-stage">
          <button type="button" class="r-photo-nav prev" id="rPhotoPrev" aria-label="${(globalThis.PlatformLanguage?.htmlText("photos","m_ff93a3105bd290","Previous photo") ?? "Previous photo")}"><i class="fas fa-chevron-left"></i></button>
          ${String(projectMediaViewerHtml(active))}
          <button type="button" class="r-photo-nav next" id="rPhotoNext" aria-label="${(globalThis.PlatformLanguage?.htmlText("photos","m_289ae0bcddeebf","Next photo") ?? "Next photo")}"><i class="fas fa-chevron-right"></i></button>
          <div class="r-photo-count">${String(window.activePhotoIndex + 1)} / ${String(photos.length)}</div>
        </div>
        <div class="r-photo-strip" id="rPhotoStrip">
          ${String(photos.map((photo, index) => `
            <button type="button" class="r-photo-thumb${index === window.activePhotoIndex ? ' active' : ''}" data-photo-index="${index}">
              ${projectMediaThumbHtml(photo)}
            </button>
          `).join(''))}
        </div>
      </div>
      <input type="file" id="rPhotoInput" accept="${String(PHOTO_ACCEPT)}" multiple style="display:none">
    `;

    root.querySelector('#rPhotoPrev')?.addEventListener('click', () => showRelativePhoto(-1));
    root.querySelector('#rPhotoNext')?.addEventListener('click', () => showRelativePhoto(1));
    root.querySelector('#rPhotoBack')?.addEventListener('click', () => {
      window.photoViewerOpen = false;
      renderPhotoGallery();
    });
    root.querySelectorAll('.r-photo-thumb').forEach((btn) => {
      btn.addEventListener('click', () => {
        window.activePhotoIndex = Number(btn.dataset.photoIndex || 0);
        window.photoViewerOpen = true;
        renderPhotoGallery();
      });
    });
    bindPhotoUploadUI();
  }

  function bindPhotoUploadUI(){
    const root = resolveGalleryRoot();
    const input = root?.querySelector('#rPhotoInput') || $('#rPhotoInput');
    const emptyBtn = root?.querySelector('#rPhotoUploadEmpty') || $('#rPhotoUploadEmpty');
    const uploadBtn = root?.querySelector('#rPhotoUploadBtn') || $('#rPhotoUploadBtn');
    const dropTargets = [
      root?.querySelector('#rPhotoDropZone') || $('#rPhotoDropZone'),
      root?.querySelector('.r-photo-stage'),
      root?.querySelector('#rPhotoStrip')
    ].filter(Boolean);

    if (emptyBtn) emptyBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      input?.click();
    });
    if (uploadBtn) uploadBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      input?.click();
    });
    if (input) {
      input.addEventListener('change', async () => {
        await addPhotoFiles(input.files);
        input.value = '';
      });
    }

    dropTargets.forEach((target) => {
      ['dragenter', 'dragover'].forEach((eventName) => {
        target.addEventListener(eventName, (e) => {
          e.preventDefault();
          target.classList.add('dragover');
        });
      });
      ['dragleave', 'drop'].forEach((eventName) => {
        target.addEventListener(eventName, async (e) => {
          e.preventDefault();
          if (eventName === 'drop') await addPhotoFiles(e.dataTransfer?.files);
          target.classList.remove('dragover');
        });
      });
      if (target.id === 'rPhotoDropZone') {
        target.addEventListener('click', (e) => {
          e.preventDefault();
          input?.click();
        });
      }
    });
  }

  // GP-218: the storage plan picker of Settings › Billing › Storage, drawn by the portal that holds this window.
  function openStorageCheckoutModal(){
    const orgId = window.projectOrgId?.();
    const billing = [window, window.parent, window.top].map((host) => { try { return host?.FirstMatePlatformBilling; } catch (_) { return null; } }).find((api) => api?.choose);
    const fail = (message) => window.PlatformUI?.alert?.(message, { title: (globalThis.PlatformLanguage?.text("photos","m_b23b8e8dca2a84","Get more storage") ?? "Get more storage"), okLabel: 'OK' }) || alert(message);
    if (!billing || !orgId || billing.isEnabled?.() === false) return fail((globalThis.PlatformLanguage?.text("photos","m_ee80681fe02186","Ask a billing administrator to add storage in Settings › Billing › Storage.") ?? "Ask a billing administrator to add storage in Settings › Billing › Storage."));
    billing.choose({ orgId, productId: 'storage', title: (globalThis.PlatformLanguage?.text("photos","m_b23b8e8dca2a84","Get more storage") ?? "Get more storage"), icon: 'fa-hard-drive' }).catch((error) => fail(error?.message || (globalThis.PlatformLanguage?.text("photos","m_d7b96319be99d8","Could not load storage plans.") ?? "Could not load storage plans.")));
  }

  async function showStorageLimitModal({ usedBytes = 0, limitBytes = 0, addingBytes = 0 } = {}){
    const formatBytes = window.formatStorageBytes || ((bytes) => `${Math.round(Number(bytes || 0) / (1024 * 1024))} MB`);
    const message = `This upload would put this company over its media storage limit. Current usage is ${formatBytes(usedBytes)} of ${formatBytes(limitBytes)}. Selected files add about ${formatBytes(addingBytes)}. Manage storage to empty trash or get more storage.`;
    if (!window.purchasableStorageEnabled?.()) {
      await (window.PlatformUI?.alert?.(message, { title: (globalThis.PlatformLanguage?.text("photos","m_424ce81c07dac7","Storage limit reached") ?? "Storage limit reached"), okLabel: 'OK' }) || Promise.resolve(alert(message)));
      return;
    }
    const ok = await (window.PlatformUI?.confirm?.(message, {
      title: (globalThis.PlatformLanguage?.text("photos","m_424ce81c07dac7","Storage limit reached") ?? "Storage limit reached"),
      okLabel: 'Manage Storage',
      cancelLabel: 'Cancel'
    }) || Promise.resolve(confirm(message)));
    if (ok) window.openStorageSettings?.() || openStorageCheckoutModal();
  }

  async function ensurePhotoStorageCapacity(files = []){
    if (!window.storageLimitsEnabled?.() || !window.PlatformAPI?.mediaStorage) return true;
    const orgId = window.projectOrgId?.();
    if (!orgId) return true;
    const addingBytes = files.reduce((sum, file) => sum + Number(file?.size || 0), 0);
    if (!addingBytes) return true;
    const usage = await window.PlatformAPI.mediaStorage.get(orgId).catch(() => window.PlatformAPI.mediaStorage.current(orgId));
    const usedBytes = Number(usage?.used_bytes || 0);
    const limitBytes = window.storageLimitBytes?.() || 0;
    // The server takes uploads into the extra storage past the allowance (GP-526); only past that is it full.
    const graceBytes = Math.max(0, Number(window.storageGraceMB?.() ?? 100) || 0) * 1048576;
    if (!limitBytes || usedBytes + addingBytes <= limitBytes + graceBytes) return true;
    await showStorageLimitModal({ usedBytes, limitBytes, addingBytes });
    return false;
  }

  // Why a photo was not added, in words a person can act on (the device is out of space, or the server refused it).
  function uploadFailureToast(error, file){
    const full = error?.code === 'offline_storage_full';
    showToast(
      full
        ? (globalThis.PlatformLanguage?.text("photos","offline_device_full_title","This device is out of space") ?? "This device is out of space")
        : (globalThis.PlatformLanguage?.text("photos","upload_failed_title","Photo not added") ?? "Photo not added"),
      [file?.name, error?.message || (globalThis.PlatformLanguage?.text("photos","upload_failed_body","It could not be uploaded. Try again.") ?? "It could not be uploaded. Try again.")].filter(Boolean).join(': '),
      false
    );
  }

  // Without a connection a photo waits on this device (the offline queue) and is in the gallery at once, marked as
  // waiting; it uploads by itself later. options.rethrow: a refused upload is removed and thrown (the camera shows
  // Retry); otherwise the person is told why it was not added. Nothing is kept as a preview that never uploads.
  async function addPhotoFiles(fileList, options = {}){
    const files = [...(fileList || [])].filter(isAcceptedProjectMediaFile);
    if (!files.length) return [];
    if (!(await ensurePhotoStorageCapacity(files))) {
      if (options.rethrow) throw new Error(globalThis.PlatformLanguage?.text("photos","camera_storage_full","There is no storage space left for photos.") ?? "There is no storage space left for photos.");
      return [];
    }
    // A new project is saved before its first photo uploads, so the photo has a project to belong to (FM-374).
    try { await ensureProjectForWrite(); }
    catch (error) {
      if (options.rethrow) throw error;
      console.warn('Project could not be saved before uploading photos.', error);
    }
    const hadPhotos = projectPhotosList().length > 0;
    let added = [];
    // A photo the camera already put in the gallery keeps its tile (GP-259); any other file gets one now.
    const given = Array.isArray(options.placeholders) ? options.placeholders : [];
    const placeholders = files.map((file, index) => (given[index] && projectPhotosList().some((photo) => photo?.id === given[index].id))
      ? given[index] : uploadPlaceholderPhoto(file, projectPhotosList().length + index));
    const fresh = placeholders.filter((placeholder, index) => placeholder !== given[index]);
    if (fresh.length) {
      setProjectPhotosList([...projectPhotosList(), ...fresh]);
      window.dispatchEvent(new CustomEvent('fm:project-media-upload-started', {
        detail: { projectId: activeProjectId(), photos: fresh }
      }));
      renderPhotoGallery();
    }
    const orgId = window.projectOrgId?.();
    const uploadProject = activeProject() || {};
    const projectId = String(uploadProject.id || '').trim();
    const library = projectPhotoLibrary();
    if (orgId && projectId && (library?.uploadMedia || library?.uploadPhoto)) {
      for (const [index, file] of files.entries()) {
        const placeholder = placeholders[index];
        try {
          const upload = library.uploadMedia || library.uploadPhoto;
          const persistedPhotos = projectPhotosList().filter((entry) => !entry?.uploading).map(serializablePhoto);
          const result = await upload.call(library, orgId, projectId, { ...(activeProject() || uploadProject), photos: persistedPhotos }, file, {
            thumbnails: true,
            compression: isVideoMedia({ mime_type: file.type }) ? undefined : { quality: 0.88, max_width: 2400, max_height: 2400 },
            ...(options.mediaMetadata ? { mediaMetadata: options.mediaMetadata } : {})
          });
          const photo = result?.photo;
          if (photo) {
            const normalizedPhoto = library.normalizePhotos([photo], firstMeasurePhotoOptions())[0] || photo;
            if (result.queued) Portal.PhotoFeed?.markWaitingMedia?.(projectPhotoId(normalizedPhoto));
            replaceUploadPlaceholder(placeholder.id, normalizedPhoto);
            const current = projectPhotosList();
            const pending = current.filter((entry) => entry?.uploading);
            const completed = current.filter((entry) => !entry?.uploading);
            const serverPhotos = library.normalizePhotos(result?.document?.data?.photos || [], firstMeasurePhotoOptions());
            if (serverPhotos.length) {
              const merged = [];
              const mediaIds = new Set();
              [...serverPhotos, ...completed, ...pending].forEach((entry) => {
                const id = projectPhotoId(entry);
                if (id && mediaIds.has(id)) return;
                if (id) mediaIds.add(id);
                merged.push(entry);
              });
              setProjectPhotosList(merged);
            }
            added.push(normalizedPhoto);
            window.trackRequestActivity?.({
              type: 'photo_uploaded',
              summary: options.mediaMetadata?.capture === 'camera'
                ? (projectMediaKind(normalizedPhoto, file) === 'video' ? 'Recorded a video' : 'Took a photo')
                : `${projectMediaKind(normalizedPhoto, file) === 'video' ? 'Uploaded a video' : 'Uploaded a photo'}`,
              target: {
                media_id: normalizedPhoto.media_id || normalizedPhoto.id || photo.media_id || photo.id || '',
                media_type: projectMediaKind(normalizedPhoto, file)
              },
              metadata: {
                file_name: file.name || normalizedPhoto.file_name || '',
                size_bytes: Number(file.size || normalizedPhoto.size_bytes || 0)
              }
            });
            renderPhotoGallery();
          }
        } catch (error) {
          if (options.rethrow) {
            removeUploadPlaceholder(placeholder.id);
            renderPhotoGallery();
            throw error;
          }
          console.warn('Project photo upload failed.', error);
          removeUploadPlaceholder(placeholder.id);
          renderPhotoGallery();
          uploadFailureToast(error, file);
        }
      }
    } else {
      added = files.map((file, index) => normalizePhoto(file, projectPhotosList().length + index));
      placeholders.forEach((placeholder, index) => replaceUploadPlaceholder(placeholder.id, added[index]));
    }
    placeholders.forEach((placeholder) => {
      if (projectPhotosList().some((photo) => photo?.id === placeholder.id && photo.uploading)) removeUploadPlaceholder(placeholder.id);
    });
    syncProjectPhotosFromLibrary();
    if (projectPhotosList().length && window.activePhotoIndex >= projectPhotosList().length) window.activePhotoIndex = projectPhotosList().length - 1;
    window.photoViewerOpen = hadPhotos ? window.photoViewerOpen : false;
    renderPhotoGallery();
    // Photos that wait on this device have their list save in the queue already. The whole-project save that
    // follows an upload needs the server, so it is left for the next change made with a connection.
    const allWaiting = added.length > 0 && added.every((photo) => Portal.PhotoFeed?.isWaitingMedia?.(photo) === true);
    if (!allWaiting) {
      window.queueAutosaveNotice?.();
      window.persistActiveBaseProject?.();
    }
    return added;
  }

  // ---- Photos that waited on this device (docs/architecture/offline.md, "Photos and files") ----
  // The photo is already in the gallery under its own id, shown from the file the device holds. When its upload
  // arrives the record takes the server's values; the tile keeps its picture, so nothing flashes or doubles.
  function tileSource(photo){
    const variants = photo?.variants;
    const hasThumb = !variants || (Array.isArray(variants) ? variants.includes('thumb_320') : Object.prototype.hasOwnProperty.call(variants, 'thumb_320'));
    return hasThumb ? 'thumb_320' : 'original';
  }
  function applyUploadedMedia(mediaRecord){
    const id = String(mediaRecord?.id || '').trim();
    const photos = projectPhotosList();
    const current = photos.find((photo) => projectPhotoId(photo) === id);
    if (!id || !current) return;
    const next = {
      ...current,
      variants: Object.keys(mediaRecord.variants || {}),
      size_bytes: Number(mediaRecord.size_bytes || current.size_bytes || 0),
      updated_at: mediaRecord.updated_at || current.updated_at,
      metadata: { ...(current.metadata || {}), ...(mediaRecord.metadata || {}), ...(mediaRecord.variants?.thumb_320 ? { thumbnail_variant:'thumb_320' } : {}) }
    };
    if (!mediaRecord.variants?.thumb_320) delete next.metadata.thumbnail_variant;
    setProjectPhotosList(photos.map((photo) => photo === current ? next : photo));
    const project = activeProject();
    if (project) project.photos = projectPhotosList().filter((photo) => !photo?.uploading).map(serializablePhoto);
    // Drawn again only when the tile would ask for a different file (a small picture has no thumbnails).
    if (state.active && tileSource(next) !== tileSource(current)) renderPhotoGallery();
  }
  // A waiting upload was thrown away (from the sync list): the photo leaves the gallery and the project's list.
  async function dropDiscardedMedia(id){
    const photos = projectPhotosList();
    if (!id || Portal.PhotoFeed?.isDiscardingMedia?.(id) || !photos.some((photo) => projectPhotoId(photo) === id)) return;
    const project = activeProject();
    const projectId = activeProjectId(project);
    const orgId = firstMeasurePhotoOptions().orgId;
    const before = { ...(project || {}), photos: photos.filter((photo) => !photo?.uploading).map(serializablePhoto) };
    setProjectPhotosList(photos.filter((photo) => projectPhotoId(photo) !== id));
    if (project) project.photos = projectPhotosList().filter((photo) => !photo?.uploading).map(serializablePhoto);
    if (state.active) renderPhotoGallery();
    await Portal.PhotoFeed?.discardWaitingMedia?.(id);
    if (orgId && projectId) await projectPhotoLibrary()?.removePhoto?.(orgId, projectId, before, id, { source:'photo_upload_discarded' }).catch((error) => console.warn('The discarded photo could not be taken out of the project list.', error));
  }
  window.PlatformOffline?.on?.('synced', (entry) => {
    if (entry?.contract !== 'media') return;
    if (entry.write === 'media.upload' && entry.response?.media) applyUploadedMedia(entry.response.media);
    // The list as the server now has it is what later whole-project saves start from.
    if (entry.write === 'photos.save' && Array.isArray(entry.response?.photos) && entry.response.project_id === activeProjectId()) {
      window.PlatformAPI?.projects?.advanceBaseline?.(entry.response.project_id, { photos:entry.response.photos, thumbnail_photo_id:entry.response.thumbnail_photo_id, thumbnail_photo:entry.response.thumbnail_photo });
    }
  });
  window.PlatformOffline?.on?.('discarded', (entry) => {
    if (entry?.contract === 'media' && entry.write === 'media.upload') dropDiscardedMedia(String((entry.records || [])[0] || '').trim());
  });

  async function loadOwnedProjectMedia(){
    const project = activeProject();
    const projectId = activeProjectId(project);
    const orgId = firstMeasurePhotoOptions().orgId;
    const list = window.PlatformAPI?.media?.list;
    if (!project || !projectId || !orgId || typeof list !== 'function') return projectPhotosList();
    const result = await list.call(window.PlatformAPI.media, orgId).catch(() => null);
    if (activeProjectId() !== projectId) return projectPhotosList();
    const owned = (Array.isArray(result?.media) ? result.media : [])
      .filter((item) => ownedMediaProjectId(item) === projectId && isVisualMediaRecord(item))
      .map(ownedMediaReference)
      .filter(Boolean);
    const photos = [];
    const mediaIds = new Set();
    [...projectPhotosList(), ...owned].forEach((photo) => {
      const id = projectPhotoId(photo);
      if (id && mediaIds.has(id)) return;
      if (id) mediaIds.add(id);
      photos.push(photo);
    });
    setProjectPhotosList(photos);
    project.photos = photos.filter((photo) => !photo?.uploading).map(serializablePhoto);
    return photos;
  }

  function showRelativePhoto(delta){
    const photos = projectPhotosList();
    if (!photos.length) return;
    window.photoViewerOpen = true;
    window.activePhotoIndex = (Number(window.activePhotoIndex || 0) + delta + photos.length) % photos.length;
    renderPhotoGallery();
  }

  function handleGalleryKeydown(e){
    if (window.activePreviewTab !== 'photos' || !projectPhotosList().length) return;
    if (e.target?.closest?.('.fm-photo-markup-text,[contenteditable="true"],textarea,input,select,.fm-photo-modal')) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      showRelativePhoto(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      showRelativePhoto(-1);
    }
  }

  function reset(){
    state.active = false;
    state.mediaHydrationToken += 1;
    state.mediaHydrationProjectId = '';
    state.mediaHydrationPromise = null;
    clearTimeout(state.mediaHydrationRetryTimer);
    state.mediaHydrationRetryTimer = null;
    closeActiveViewer();
    setProjectPhotoFocus(false);
  }

  function unmount(){
    reset();
    state.mounted = false;
    state.host = null;
    state.panelRoot = null;
    state.overlayRoot = null;
  }

  function context(){
    return {
      mounted: state.mounted,
      active: state.active,
      panelRoot: state.panelRoot,
      overlayRoot: state.overlayRoot,
      activeViewer: state.activeViewer
    };
  }

  function panelHtml(){
    return '<div class="r-photo-wrap" id="rPhotoGallery"></div>';
  }

  const projectPhotosApi = {
    projectPhotoLibrary,
    firstMeasurePhotoOptions,
    normalizeProjectPhotoList,
    projectPhotoId,
    projectMediaKind,
    isVideoMedia,
    isImageMedia,
    isAcceptedProjectMediaFile,
    serializablePhoto,
    projectThumbnailPhoto,
    projectCoverDefault,
    ensureSavedSatellite,
    syncProjectPhotosFromLibrary,
    proposalPhotoById,
    normalizePhoto,
    uploadPlaceholderPhoto,
    replaceUploadPlaceholder,
    removeUploadPlaceholder,
    projectMediaThumbHtml,
    projectMediaViewerHtml,
    setProjectPhotoFocus,
    renderPhotoGallery,
    bindPhotoUploadUI,
    openStorageCheckoutModal,
    showStorageLimitModal,
    ensurePhotoStorageCapacity,
    addPhotoFiles,
    loadOwnedProjectMedia,
    showRelativePhoto,
    handleGalleryKeydown
  };

  function invoke(name, args = []){
    const fn = projectPhotosApi[name];
    if (typeof fn !== 'function') return undefined;
    return fn(...(Array.isArray(args) ? args : []));
  }

  function functionNames(){
    return Object.keys(projectPhotosApi);
  }

  const api = {
    invoke,
    functionNames,
    mount,
    ensureMounted,
    setActive,
    activate: (context = {}) => setActive(true, context),
    deactivate: (context = {}) => setActive(false, context),
    render: renderPhotoGallery,
    openCamera,
    expectCamera,
    closeCamera,
    cameraOpen: () => !!state.camera?.isOpen?.(),
    reset,
    unmount,
    context
  };

  // Field settings loaded or saved elsewhere: show the new photo fields, and ask the server again after a save.
  window.addEventListener('fm:custom-fields:definitions-loaded', () => {
    if (!state.active) return;
    syncPinViewerActions();
    refreshPinnedSurfaces();
  });
  window.addEventListener('fm:custom-fields:definitions-updated', () => {
    if (state.active) loadPinnedFields();
  });

  window.addEventListener('fm:media-renamed', (event) => {
    const mediaId = String(event?.detail?.mediaId || '').trim();
    const name = String(event?.detail?.name || '').trim();
    if (!mediaId || !name) return;
    const photos = projectPhotosList();
    if (!photos.some((photo) => projectPhotoId(photo) === mediaId)) return;
    setProjectPhotosList(photos.map((photo) => projectPhotoId(photo) === mediaId
      ? { ...photo, label: name, alt: name, file_name: String(event.detail.fileName || photo.file_name || '') }
      : photo));
    const project = activeProject();
    if (project) project.photos = projectPhotosList().map(serializablePhoto);
    callHost('persistProject') || window.persistActiveBaseProject?.();
    if (state.active) renderPhotoGallery();
  });

  window.addEventListener('fm:media-video-saved', (event) => {
    if (!state.active) return;
    const projectId = String(event?.detail?.projectId || '').trim();
    if (projectId && projectId !== activeProjectId()) return;
    state.mediaHydrationPromise = null;
    hydrateOwnedProjectMedia();
  });

  // Photos uploaded for this project from outside the tab (a note, or the quick camera over its window, FM-559).
  const projectMediaUploaded = (event) => {
    const projectId = String(event?.detail?.projectId || '').trim();
    if (!projectId || projectId !== activeProjectId()) return;
    state.mediaHydrationPromise = null;
    if (state.active) hydrateOwnedProjectMedia();
  };
  window.addEventListener('fm:project-note-media-uploaded', projectMediaUploaded);
  window.addEventListener('fm:project-photos-uploaded', projectMediaUploaded);
  window.addEventListener('fm:media-photo-edited', projectMediaUploaded);

  Portal.modules = Portal.modules || {};
  Portal.modules.projectPhotosTab = api;
  Portal.ProjectPhotosTab = api;
  // The project window waits on this, not a poll, when its camera button is tapped before the tab has loaded (GP-444).
  window.dispatchEvent(new CustomEvent('fm:project-photos-tab:ready'));

  runtime?.registerApp?.({
    id: 'project.photos',
    kind: 'project_modal_app',
    title: (globalThis.PlatformLanguage?.text("photos","m_eae44a163f8a5a","Project Photos") ?? "Project Photos"),
    label: (globalThis.PlatformLanguage?.text("photos","m_be4cfb58b9c4d7","Photos") ?? "Photos"),
    icon: 'fa-images',
    order: 20,
    visible: true,
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    enabled: (context = {}) => context.projectPhotosEnabled !== false,
    panelHtml,
    mount: (context = {}) => mount(context)
  });
})();
