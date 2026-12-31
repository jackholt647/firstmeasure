/**
 * Adding photos from the Photos view (docs/architecture/feed-views.md, "Photos"): files picked or dropped, and the phone's
 * camera. They are the company's own photos until a project is chosen. Each is on the screen at once, from the file
 * itself; without a connection it waits on the device (docs/architecture/offline.md) and says so.
 *
 *   into   { orgId, tags(), added(rows), settled(temporaryId, row | null), moved(ids, project) }   photos.js gives it
 */
(function(){
  'use strict';
  const V = window.FirstMateViewKinds;
  if (!V || window.FirstMatePhotoAdd) return;
  const { text, arr, el, esc, L } = V;
  const say = (title, body = '', good = true) => window.Portal?.ui?.showToast?.(title, body, good);
  const random = () => (globalThis.crypto?.randomUUID?.() || `${Math.random()}${Math.random()}`).replace(/[^a-z0-9]/gi, '').slice(0, 12);
  const batch = () => `feed_${Date.now().toString(36)}_${random()}`;
  const mine = () => text(window.__APP?.userId);
  const isVideo = (type) => /^video\//.test(text(type));
  /** The picture's shape, so it takes its own place in the mosaic from the start. */
  const shapeOf = (src, video) => new Promise((done) => {
    const late = setTimeout(done, 1500, {}), node = document.createElement(video ? 'video' : 'img'), end = (w, h) => { clearTimeout(late); done(w && h ? { width: w, height: h } : {}); };
    if (video) { node.preload = 'metadata'; node.muted = true; node.onloadedmetadata = () => end(node.videoWidth, node.videoHeight); } else node.onload = () => end(node.naturalWidth, node.naturalHeight);
    node.onerror = () => end(); node.src = src;
  });

  /** One photo to the company's own photos; a burst shares one batch, so it is one post in Activity. */
  async function send(orgId, file, { batchId, source, capture, kind } = {}){
    const video = isVideo(file.type);
    const result = await window.PlatformAPI.media.upload(orgId, file, {
      ownerType: 'organization', slot: 'photos', replaceSlot: false, thumbnails: true, resize: true, ...(video ? {} : { compression: { quality: .88, max_width: 2400, max_height: 2400 } }),
      metadata: { field: 'photos', source, ...(capture ? { capture } : {}), ...(kind ? { capture_mode: kind } : {}), media_type: video ? 'video' : 'image', mime_type: file.type || 'image/jpeg', upload_batch_id: batchId, uploaded_at: new Date().toISOString() }
    });
    const media = result?.media || result; if (!text(media?.id)) throw new Error(L('photos_upload_failed', 'Not uploaded'));
    if (video) void window.Portal?.PhotoFeed?.saveVideoPoster?.(media.id, file);
    return media;
  }
  /** What the view draws for a photo that is here before the server's page has it. */
  const rowOf = (media, was = {}) => ({ ...was, id: text(media.id), media_id: text(media.id), sending: false, width: Number(media.width) || was.width || 0, height: Number(media.height) || was.height || 0, title: text(media.metadata?.label) || text(media.file_name) || was.title });

  async function upload(into, files){
    const list = [...files].filter((file) => /^(image|video)\//.test(file.type) || /\.(heic|heif)$/i.test(file.name)); if (!list.length) return;
    const batchId = batch(), at = new Date().toISOString();
    const rows = await Promise.all(list.map(async (file, i) => { const local = URL.createObjectURL(file), video = isVideo(file.type); return { id: `adding_${random()}_${i}`, media_id: '', at, kind: video ? 'video' : 'photo', content_type: file.type, title: file.name, tags: [], project_id: '', on_project: false, person_id: mine(), person_name: text(window.__APP?.userName), local: video ? '' : local, sending: true, ...await shapeOf(local, video), file }; }));
    into.added(rows);
    const waiting = rows.slice(); let failed = 0;
    await Promise.all(Array.from({ length: Math.min(3, waiting.length) }, async () => {
      while (waiting.length) {
        const row = waiting.shift();
        try { const media = await send(into.orgId, row.file, { batchId, source: 'photos_view_upload' }); const { file, ...rest } = row; void file; into.settled(row.id, rowOf(media, rest)); }
        catch { failed++; into.settled(row.id, null); }
      }
    }));
    if (failed) say(L('photos_upload_failed', 'Not uploaded'), window.FirstMatePhotoActions?.count?.(failed) || String(failed), false);
  }
  function pick(into){
    const input = el('<input type="file" accept="image/*,video/*,.heic,.heif" multiple hidden>');
    input.addEventListener('change', () => { const files = [...input.files]; input.remove(); if (files.length) void upload(into, files); });
    input.addEventListener('cancel', () => input.remove());
    document.body.append(input); input.click();
  }

  // ---- The phone's camera: the one every place has (camera-capture.js) --------------------------------------------------
  function camera(host, into){
    if (!window.FirstMateCamera?.mount) return null;
    const batches = new Map(), chosen = new Map();
    const choice = (session) => { if (!chosen.has(session)) { let settle; const promise = new Promise((done) => { settle = done; }); chosen.set(session, { promise, settle }); } return chosen.get(session); };
    const done = (entries) => entries.filter((entry) => ['done', 'waiting'].includes(entry.status)).map((entry) => text(entry.result?.id || entry.result?.media_id)).filter(Boolean);
    const may = window.Portal?.util?.hasPerm?.('manage_projects') !== false;
    return window.FirstMateCamera.mount(host, {
      label: L('photos_take', 'Take photos'), cover: true, orgId: into.orgId, knownTags: into.tags,
      upload: (file, entry) => { const session = text(entry?.session); if (!batches.has(session)) batches.set(session, batch()); return send(into.orgId, file, { batchId: batches.get(session), source: 'feed_camera_capture', capture: 'camera', kind: entry?.kind }); },
      ...(may ? {
        /** Which project they are of; "Not now" leaves them the company's. */
        next: (entries, step) => {
          step.setTitle(L('photos_which_project', 'Add to a project?'));
          let settle; const outcome = new Promise((resolve) => { settle = resolve; }), body = el('<div class="vkpa-step"><div></div><button type="button" class="vkpa-later"></button></div>');
          const end = (project) => { choice(step.session).settle(project); settle({ project }); };
          body.lastChild.textContent = L('photos_not_now', 'Not now'); body.lastChild.addEventListener('click', () => end(null));
          step.body.append(body);
          void V.library('photo-actions').then((A) => A.projectList(body.firstChild, into.orgId, end));
          return Object.assign(outcome, { cancel: () => settle(false) });
        },
        walkthroughProject: async (walk) => { const project = await choice(text(walk.session)).promise; if (!project) say(L('photos_walk_lost', 'Walkthrough not kept'), L('photos_walk_why', 'It is saved as a note on a project.'), false); return project; }
      } : {}),
      onDone: async (entries = [], outcome) => {
        const at = new Date().toISOString();
        into.added(entries.filter((entry) => entry.status !== 'failed').map((entry) => ({ id: text(entry.result?.id) || `shot_${entry.id}`, media_id: text(entry.result?.id), at, kind: entry.kind === 'video' ? 'video' : 'photo', title: '', tags: arr(entry.tags), project_id: '', on_project: false, person_id: mine(), person_name: text(window.__APP?.userName), local: text(entry.thumbnail), sending: !['done', 'waiting'].includes(entry.status), width: Number(entry.result?.width) || 0, height: Number(entry.result?.height) || 0 })));
        for (const entry of entries) if (!entry.result?.id) void Promise.resolve(entry.settled).then(() => into.settled(`shot_${entry.id}`, entry.result?.id ? rowOf(entry.result, { at, kind: entry.kind === 'video' ? 'video' : 'photo', tags: arr(entry.tags), project_id: '', on_project: false, person_id: mine(), person_name: text(window.__APP?.userName), local: text(entry.thumbnail) }) : null));
        if (!outcome?.project) return;
        await Promise.all(entries.map((entry) => entry.settled));
        const ids = done(entries); if (!ids.length) return;
        const moved = await (await V.library('photo-actions')).sendTo(into.orgId, ids.map((id) => ({ media_id: id, id })), outcome.project);
        if (moved.count) into.moved(moved.ids, outcome.project);
      }
    });
  }

  /** The company's own photos that still wait on this device, for a view opened again without a connection. */
  async function waiting(orgId){
    const entries = arr(await window.PlatformOffline.pending().catch(() => [])).filter((entry) => entry.kind === 'upload' && entry.contract === 'media' && entry.write === 'media.upload' && /^user:/.test(text(entry.scope)));
    const rows = await Promise.all(entries.map(async (entry) => {
      const id = text(arr(entry.records)[0]), media = id && (await window.PlatformAPI.media.get(orgId, id).catch(() => null))?.media;
      return media && media.owner_type === 'organization' ? { ...rowOf(media), at: text(media.metadata?.taken_at || media.metadata?.uploaded_at) || new Date(entry.createdAt).toISOString(), kind: isVideo(media.content_type) ? 'video' : 'photo', tags: arr(media.tags), project_id: '', on_project: false, person_id: mine(), person_name: text(window.__APP?.userName) } : null;
    }));
    return rows.filter(Boolean);
  }

  V.addStyles('photo-add', `
.vkpa-step{display:grid;grid-template-rows:minmax(0,1fr) auto;gap:12px;height:100%}
.vkpa-step>div{min-height:0;overflow:auto}
.vkpa-later{height:46px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:12px;background:none;color:var(--fm-text,#101828);font:inherit;font-weight:700}
`);
  window.FirstMatePhotoAdd = { upload, pick, camera, waiting };
})();
