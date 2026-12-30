/**
 * The one box a Team post, a comment and an edit are written in (docs/architecture/feed-views.md, "Team"), loaded with the
 * first press. The editor, mentions, emoji, GIFs and voice notes are the ones Channels has.
 *
 *   FirstMateTeamCompose.mount(node, { orgId, kind: 'post' | 'comment' | 'edit', key, message, project, placeholder, onSend(message), onClose() })
 *     -> { focus(), photos(anchor), empty(), destroy() }
 *
 * `message` is { text, mentions, project, media, files, gif, audio }: `media` are photos of the project, `files` came from
 * this device. `key` keeps what is being written (words in localStorage, files in IndexedDB) until it was sent, for the
 * person who wrote it. onSend gets the message; the caller shows it at once and sends it with FirstMateTeamCompose.send.
 */
(function(){
  'use strict';
  const V = window.FirstMateViewKinds; if (!V || window.FirstMateTeamCompose) return;
  const { esc, text, arr, el, L, reduced } = V;
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const MB = 1024 * 1024, MOST = 40;
  const files = (...list) => window.FirstMateEmbeddableApps?.ensureFiles?.(list) || Promise.resolve();
  const need = (ready, ...list) => ready() ? Promise.resolve() : files(...list);
  const newId = () => window.crypto?.randomUUID?.() || `t${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const coarse = () => !!window.matchMedia?.('(pointer:coarse)').matches;
  const isPhoto = (file) => /^(image|video)\//.test(text(file.type));
  const blank = () => ({ text:'', mentions:[], project:null, media:[], files:[], gif:null, audio:null });
  const isEmpty = (m) => !text(m.text) && !m.media.length && !m.files.length && !m.gif && !m.audio;

  // ---- What is being written, kept on this device -----------------------------------------------------------------------
  const spot = (key) => `fm-team-draft:${text(window.__APP?.userId)}:${key}`;
  let shelf = null;
  const open = () => (shelf ||= new Promise((resolve, reject) => {
    const ask = indexedDB.open('fm-team-drafts', 1);
    ask.onupgradeneeded = () => ask.result.createObjectStore('files');
    ask.onsuccess = () => resolve(ask.result); ask.onerror = () => { shelf = null; reject(ask.error); };
  }));
  const files_ = async (mode, run) => { const db = await open(); return new Promise((resolve, reject) => { const task = db.transaction('files', mode), ask = run(task.objectStore('files')); task.oncomplete = () => resolve(ask.result); task.onerror = task.onabort = () => reject(task.error); }); };
  const drafts = {
    /** The words, at once: for the closed box's line. */
    peek(key){ try { return JSON.parse(localStorage.getItem(spot(key)) || 'null'); } catch { return null; } },
    async read(key){
      const light = drafts.peek(key); if (!light) return null;
      const kept = light.held ? await files_('readonly', (store) => store.get(spot(key))).catch(() => null) : null;
      return { ...blank(), ...light, files:arr(kept?.files), audio:kept?.audio || null };
    },
    keep(key, message, { id = '', heavy = true } = {}){
      if (!key) return;
      if (isEmpty(message)) { drafts.clear(key); return; }
      const { files:own, audio, ...light } = message, held = !!(own.length || audio);
      try { localStorage.setItem(spot(key), JSON.stringify({ ...light, id, held })); } catch { /* full: it stays on the page */ }
      if (heavy) void files_('readwrite', (store) => held ? store.put({ files:own.map(({ key:k, name, type, blob }) => ({ key:k, name, type, blob })), audio }, spot(key)) : store.delete(spot(key))).catch(() => null);
    },
    /** `id`: only while it is still that message; what was begun since stays. */
    clear(key, id = ''){
      if (!key || (id && drafts.peek(key)?.id !== id)) return;
      try { localStorage.removeItem(spot(key)); } catch { /* nothing kept */ }
      void files_('readwrite', (store) => store.delete(spot(key))).catch(() => null);
    }
  };

  // ---- Sending -----------------------------------------------------------------------------------------------------------
  const feed = () => window.ChannelsAPI.feed;
  /** Everything that travels as a file, each sent once however often it is tried again. */
  async function sendFiles(orgId, postId, message){
    const all = [...message.files, ...(message.audio ? [message.audio] : [])];
    for (const file of all) {
      if (file.attachment) continue;
      let blob = file.blob instanceof File ? file.blob : new File([file.blob], file.name || 'file', { type:file.type });
      if (/^image\//.test(blob.type)) blob = await Promise.resolve(window.PlatformAPI?.media?.resizedPhoto?.(blob)).catch(() => null) || blob;
      file.attachment = (await feed().upload(orgId, postId, blob)).attachment;
    }
    return all.map((file) => file.attachment.id);
  }
  /** Sends a post. Asked again after a failure it goes on where it stopped. -> { row, untold } */
  async function sendPost(orgId, item){
    const { message } = item, uploads = message.files.length + (message.audio ? 1 : 0) > 0;
    if (!item.made) item.made = await feed().createPost(orgId, {
      text:message.text, client_msg_id:item.id, mention_user_ids:message.mentions.map((one) => one.id), media_ids:message.media.map((one) => one.id),
      ...(message.project ? { project_id:message.project.id } : {}), ...(uploads ? { has_uploads:true } : {}), ...(message.gif ? { giphy:message.gif } : {}), ...(message.audio ? { audio_note:message.audio.note } : {})
    });
    if (!uploads) return item.made;
    await sendFiles(orgId, item.made.row.id, message);
    return { ...item.made, ...(await feed().publish(orgId, item.made.row.id)) };
  }
  async function sendComment(orgId, postId, item){
    const { message } = item, ids = await sendFiles(orgId, postId, message);
    return feed().comment(orgId, postId, { text:message.text, client_msg_id:item.id, mention_users:message.mentions, attachment_ids:ids, metadata:{ ...(message.gif ? { giphy:message.gif } : {}), ...(message.audio ? { audio_note:message.audio.note } : {}) } });
  }

  // ---- The look ------------------------------------------------------------------------------------------------------------
  const STYLES = `
.vkc{min-width:0;container-type:inline-size;container-name:vkc}
.vkc-edit{min-width:0}
.vkc-edit>.vkc-words{display:block;width:100%;min-height:52px;max-height:min(46vh,420px);overflow:auto;overscroll-behavior:contain;margin:0;padding:8px 2px;border:0;outline:0;background:none;box-shadow:none;color:inherit;font:inherit;font-size:15px;line-height:1.5;overflow-wrap:anywhere;cursor:text}
.vkc-words:empty::before{content:attr(data-placeholder);color:var(--vk-muted);pointer-events:none}
.vkc-about,.vkc-tray,.vkc-strip{display:flex;gap:8px;min-width:0}
.vkc-about:empty,.vkc-tray:empty,.vkc-strip:empty,.vkc-gif:empty,.vkc-voice:empty{display:none}
.vkc-about{margin:2px 0 8px}
.vkc-chip{display:inline-flex;align-items:center;gap:7px;min-width:0;max-width:100%;height:30px;padding:0 4px 0 10px;border-radius:15px;background:var(--fm-surface-3,#f2f4f7);font-size:13px;font-weight:600}
.vkc-chip span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vkc-chip>i{font-size:11px;color:var(--vk-muted)}
.vkc-chip.is-fixed{padding-right:12px}
.vkc-x{display:grid;place-items:center;flex:none;width:22px;height:22px;padding:0;border:0;border-radius:50%;background:none;color:var(--vk-muted);font-size:11px;cursor:pointer}
.vkc-x:hover{background:var(--vk-hover);color:var(--vk-text)}
.vkc-tray{flex-wrap:wrap;margin:4px 0 8px}
.vkc-file{position:relative;width:76px;height:76px;flex:none;border-radius:10px;overflow:hidden;background:var(--fm-surface-3,#e4e7ec)}
.vkc-file>:is(img,video){width:100%;height:100%;object-fit:cover;display:block}
.vkc-file.is-doc{display:flex;align-items:center;gap:8px;width:auto;max-width:220px;height:40px;padding:0 30px 0 12px;font-size:13px}
.vkc-file.is-doc span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vkc-file>.vkc-x{position:absolute;top:4px;right:4px;background:rgba(16,24,40,.66);color:#fff}
.vkc-file.is-doc>.vkc-x{top:9px;background:none;color:var(--vk-muted)}
.vkc-file .vkc-play{position:absolute;left:7px;bottom:6px;color:#fff;font-size:12px;filter:drop-shadow(0 1px 2px rgba(0,0,0,.6))}
.vkc-strip{align-items:center;margin:4px 0 8px;padding:6px 4px 6px 6px;border-radius:14px;background:var(--fm-surface-3,#f2f4f7)}
.vkc-roll{display:flex;flex:1;gap:6px;min-width:0;overflow-x:auto;overscroll-behavior-x:contain;border-radius:10px;scrollbar-width:none}
.vkc-roll::-webkit-scrollbar{display:none}
.vkc-pick{position:relative;flex:none;width:76px;height:76px;padding:0;border:0;border-radius:10px;overflow:hidden;background:var(--fm-surface-3,#e4e7ec);cursor:pointer}
.vkc-pick img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .16s ease}
.vkc-pick i{position:absolute;right:5px;top:5px;display:grid;place-items:center;width:20px;height:20px;border-radius:50%;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:10px;transform:scale(0);transition:transform .16s cubic-bezier(.2,1.4,.4,1)}
.vkc-pick[aria-pressed=true] img{transform:scale(.88);border-radius:8px}
.vkc-pick[aria-pressed=true] i{transform:none}
.vkc-pick:focus-visible{outline:3px solid var(--primary,#d93025);outline-offset:-3px}
.vkc-strip p{margin:0;padding:6px;align-self:center;color:var(--vk-muted);font-size:13px}
.vkc-gif,.vkc-voice{margin:4px 0 8px}
.vkc-error{display:grid;grid-template-rows:0fr;transition:grid-template-rows .2s ease;color:var(--fm-danger,#b42318);font-size:13px}
.vkc-error>div{overflow:hidden;min-height:0}
.vkc-error.on{grid-template-rows:1fr}
.vkc-error.on>div{padding:2px 0 8px}
.vkc-tools{display:flex;align-items:center;gap:2px;min-width:0}
.vkc-tool{display:grid;place-items:center;flex:none;width:36px;height:36px;padding:0;border:0;border-radius:10px;background:none;color:var(--vk-muted);font-size:17px;cursor:pointer;transition:background .14s,color .14s}
.vkc-tool:hover,.vkc-tool[aria-expanded=true]{background:var(--vk-hover);color:var(--vk-text)}
.vkc-tool[aria-pressed=true]{color:var(--primary-readable,var(--primary,#d93025))}
.vkc-tool b{padding:1px 3px;border:1.6px solid currentColor;border-radius:4px;font-size:9.5px;line-height:1.2;font-weight:800}
.vkc-plus{display:none}
.vkc-send{margin-left:auto;height:36px;padding:0 18px;border:0;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-weight:700;cursor:pointer;transition:opacity .16s,transform .16s}
.vkc-send:disabled{opacity:.4;cursor:default}
.vkc-send:not(:disabled):active{transform:scale(.96)}
.vkc :is(.vkc-tool,.vkc-send,.vkc-x):focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.vkc-cancel{height:36px;margin-left:auto;padding:0 12px;border:0;border-radius:10px;background:none;color:var(--vk-muted);font:inherit;font-weight:600;cursor:pointer}
.vkc-cancel+.vkc-send{margin-left:0}
.vkc-cancel:hover{color:var(--vk-text)}
.vkc[data-kind=comment]{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:end;padding:3px;border-radius:19px;background:var(--fm-surface-3,#f2f4f7)}
.vkc[data-kind=comment]>.vkc-edit{grid-column:2;grid-row:9}
.vkc[data-kind=comment]>:is(.vkc-about,.vkc-strip,.vkc-tray,.vkc-gif,.vkc-voice,.vkc-error){grid-column:1/-1;padding-inline:9px}
.vkc[data-kind=comment] .vkc-tray{margin-top:8px}
.vkc[data-kind=comment] .vkc-words{min-height:32px;padding:5px 4px;font-size:14px}
.vkc[data-kind=comment]>.vkc-tools{display:contents}
.vkc[data-kind=comment] .vkc-tool:not(.vkc-plus){display:none}
.vkc[data-kind=comment] .vkc-plus{display:grid;grid-column:1;grid-row:9;width:32px;height:32px;border-radius:50%;font-size:14px}
.vkc[data-kind=comment] .vkc-send{grid-column:3;grid-row:9;display:grid;place-items:center;width:32px;height:32px;margin:0;padding:0;border-radius:50%;font-size:13px}
.vkc[data-kind=comment] .vkc-send:disabled{background:none;color:var(--vk-muted);opacity:.7}
.vkc.is-drop{outline:2px dashed var(--primary,#d93025);outline-offset:6px;border-radius:12px}
.vkc-emoji{width:min(340px,calc(100vw - 40px));min-height:300px}
@container vkc (max-width:330px){.vkc-tool:not(.vkc-plus){display:none}.vkc-plus{display:grid}}
@media (pointer:coarse){.vkc-tool,.vkc-send,.vkc-cancel{height:42px}.vkc-tool{width:42px}.vkc[data-kind=comment] :is(.vkc-plus,.vkc-send){width:38px;height:38px}.vkc[data-kind=comment]{border-radius:22px}.vkc[data-kind=comment] .vkc-words{min-height:38px;padding:8px 4px;font-size:16px}.vkc-words{font-size:16px!important}.vkc-x{width:26px;height:26px}}
`;

  /** A thing goes the way it came before the rest closes up. */
  const leave = (node, then) => { if (!node?.animate || reduced()) return then(); node.style.pointerEvents = 'none'; node.animate([{ opacity:1, transform:'none' }, { opacity:0, transform:'scale(.9)' }], { duration:120, easing:'ease-in', fill:'forwards' }).finished.then(then, then); };
  const arrive = (node) => { if (node?.animate && !reduced()) node.animate([{ opacity:0, transform:'scale(.92)' }, { opacity:1, transform:'none' }], { duration:170, easing:'cubic-bezier(.2,.8,.2,1)' }); };

  // ---- The box ---------------------------------------------------------------------------------------------------------------
  function mount(node, options){
    V.addStyles('team-compose', STYLES);
    const { orgId, kind = 'post', key = '' } = options, post = kind === 'post', edit = kind === 'edit';
    const message = Object.assign(blank(), options.message || {}), fixed = options.project || null;
    if (fixed) message.project = fixed;
    const urls = new Map();
    let dead = false, voicing = null, tags = null, strip = false, saving = 0;

    const tool = (id, icon, label) => `<button type="button" class="vkc-tool${id === 'plus' ? ' vkc-plus' : ''}" data-tool="${id}" title="${esc(label)}" aria-label="${esc(label)}">${icon}</button>`;
    const fa = (icon) => `<i class="fas ${icon}" aria-hidden="true"></i>`;
    const TOOLS = [
      { id:'photo', icon:'fa-image', label:L('team_photos', 'Photos or video'), run:photos },
      ...(post && !fixed ? [{ id:'project', icon:'fa-house', label:L('team_project', 'Project'), run:(anchor) => pickProject(anchor) }] : []),
      { id:'emoji', icon:'fa-face-smile', label:L('team_emoji', 'Emoji'), run:emoji },
      { id:'gif', icon:'fa-film', face:'<b>GIF</b>', label:L('team_gif', 'GIF'), run:gif },
      { id:'voice', icon:'fa-microphone', label:L('team_voice', 'Voice note'), run:voice }
    ];
    const words = L(post ? 'team_post' : edit ? 'team_save' : 'team_send', post ? 'Post' : edit ? 'Save' : 'Send');
    const box = el(`<div class="vkc" data-kind="${kind}"><div class="vkc-edit"></div><div class="vkc-about"></div><div class="vkc-strip"></div><div class="vkc-tray"></div><div class="vkc-gif"></div><div class="vkc-voice"></div><div class="vkc-error" role="alert"><div></div></div>
      <div class="vkc-tools">${edit ? '' : `${tool('plus', fa('fa-plus'), L('team_add', 'Add'))}${TOOLS.map((one) => tool(one.id, one.face || fa(one.icon), one.label)).join('')}`}${edit ? `<button type="button" class="vkc-cancel">${esc(L('team_cancel', 'Cancel'))}</button>` : ''}<button type="button" class="vkc-send" title="${esc(words)}" aria-label="${esc(words)}" disabled>${kind === 'comment' ? fa('fa-arrow-up') : esc(words)}</button></div>
      <input type="file" multiple hidden data-from="device"${post || kind === 'comment' ? '' : ' disabled'}><input type="file" accept="image/*" capture="environment" hidden data-from="camera"></div>`);
    node.replaceChildren(box);
    const $ = (selector) => box.querySelector(selector), send = $('.vkc-send');

    const place = options.placeholder || L('team_prompt', 'Share something with the team');
    const editor = window.FirstMateChannels.composerWidgets.createEditor(place);
    editor.classList.add('vkc-words'); editor.dataset.placeholder = place;
    $('.vkc-edit').append(editor);
    if (message.text) editor.value = message.text;

    // ---- Keeping it, and saying what is wrong
    function keep(heavy = true){ clearTimeout(saving); const now = () => { saving = 0; drafts.keep(key, message, { heavy }); }; if (heavy) now(); else saving = setTimeout(now, 200); }
    function sync(){ send.disabled = isEmpty(message) || !!voicing; options.onChange?.(message); }
    function fail(error){ const line = $('.vkc-error'); line.firstElementChild.textContent = text(error?.message || error); line.classList.toggle('on', !!error); }
    const mentions = () => { if (tags) message.mentions = tags.selectedMentions().filter((one) => !/:/.test(one.id)).map(({ id, name }) => ({ id, name })); };
    editor.addEventListener('input', () => { message.text = text(editor.value); mentions(); fail(''); sync(); keep(false); });

    need(() => window.FirstMateTags?.attachMentionTextarea, '/libraries/platform-tags/platform-tags.js').then(async () => {
      if (dead) return;
      let ids = [];
      tags = window.FirstMateTags.attachMentionTextarea(editor, { orgId, source:'feed', memberIds:() => ids });
      tags.setSelectedMentions(message.mentions);
      ids = arr(await window.FirstMateTags.listUsers(orgId).catch(() => [])).map((one) => one.id);
    }).catch(() => null);

    // ---- Files, photos of the project
    function add(list){
      for (const file of list) {
        const photo = isPhoto(file), size = Number(file.size) || 0;
        if (message.files.length + message.media.length >= MOST) { fail(L('team_most_files', 'A post can hold 40 files.')); break; }
        if (size > (/^image\//.test(file.type) ? 25 : 100) * MB) { fail(L('team_too_large', '{name} is too large. Photos can be 25 MB, other files 100 MB.', { name:file.name })); continue; }
        fail('');
        const one = { key:newId(), name:text(file.name) || 'file', type:text(file.type), blob:file };
        message.files.push(one); drawFile(one, photo, true);
      }
      sync(); keep();
    }
    const urlOf = (one) => { if (!urls.has(one.key)) urls.set(one.key, URL.createObjectURL(one.blob)); return urls.get(one.key); };
    function drawFile(one, photo = isPhoto(one), fresh = false){
      const x = `<button type="button" class="vkc-x" data-off="${esc(one.key || one.id)}" title="${esc(L('team_remove', 'Remove'))}" aria-label="${esc(L('team_remove', 'Remove'))}">${fa('fa-xmark')}</button>`;
      const src = one.id ? window.PlatformAPI.media.imageUrl(orgId, one.id, 'thumb_320') : photo ? urlOf(one) : '';
      const tile = el(one.id || photo ? `<div class="vkc-file" data-file="${esc(one.key || one.id)}">${/^video\//.test(one.type || '') && !one.id ? `<video src="${esc(src)}#t=0.1" muted playsinline preload="metadata"></video>` : `<img src="${esc(src)}" alt="">`}${/^video\//.test(one.type || '') ? `<i class="fas fa-play vkc-play" aria-hidden="true"></i>` : ''}${x}</div>`
        : `<div class="vkc-file is-doc" data-file="${esc(one.key)}" title="${esc(one.name)}">${fa('fa-file')}<span>${esc(one.name)}</span>${x}</div>`);
      $('.vkc-tray').append(tile); if (fresh) arrive(tile);
    }
    function off(id){
      const own = message.files.find((one) => one.key === id);
      message.files = message.files.filter((one) => one.key !== id); message.media = message.media.filter((one) => one.id !== id);
      leave($(`[data-file="${CSS.escape(id)}"]`), () => { $(`[data-file="${CSS.escape(id)}"]`)?.remove(); if (own && urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); } });
      $(`[data-pick="${CSS.escape(id)}"]`)?.setAttribute('aria-pressed', 'false');
      sync(); keep();
    }
    function photos(anchor){
      const device = $('[data-from=device]');
      const items = [
        { icon:'fa-photo-film', label:L('team_from_device', 'From this device'), run:() => device.click() },
        ...(coarse() ? [{ icon:'fa-camera', label:L('team_from_camera', 'Camera'), run:() => $('[data-from=camera]').click() }] : []),
        ...(post ? [{ icon:'fa-house', label:message.project ? L('team_from_named', 'From {project}', { project:message.project.title }) : L('team_from_project', 'From a project'), run:() => message.project ? showStrip() : pickProject(anchor, true) }] : [])
      ];
      if (items.length === 1) items[0].run(); else V.menu(anchor, items, { label:L('team_photos', 'Photos or video') });
    }
    async function pickProject(anchor, forPhotos = false){
      const { projectList } = await V.library('photo-actions').catch((error) => { fail(error); return {}; });
      if (dead || !projectList) return;
      V.popover(anchor.getClientRects().length ? anchor : $('.vkc-plus'), { label:L('team_project', 'Project'), className:'is-form', build(pop, close){
        void projectList(pop, orgId, (project) => {
          close(false); setProject(project); if (forPhotos) showStrip(); editor.focus({ preventScroll:true });
        }).then((picker) => { if (!pop.dataset.sheet) picker.input.focus({ preventScroll:true }); }, fail);
      } });
    }
    function setProject(project){
      if (message.project?.id !== project?.id) { for (const one of [...message.media]) off(one.id); hideStrip(); }
      message.project = project; drawAbout(true); sync(); keep();
    }
    function drawAbout(fresh = false){
      const about = $('.vkc-about'); about.replaceChildren();
      if (!post || !message.project || (fixed && options.surface === 'project')) return;
      const chip = el(`<span class="vkc-chip${fixed ? ' is-fixed' : ''}">${fa('fa-house')}<span>${esc(message.project.title)}</span>${fixed ? '' : `<button type="button" class="vkc-x" data-unproject title="${esc(L('team_remove', 'Remove'))}" aria-label="${esc(L('team_remove', 'Remove'))}">${fa('fa-xmark')}</button>`}</span>`);
      about.append(chip); if (fresh) arrive(chip);
    }
    function hideStrip(){ strip = false; $('.vkc-strip').replaceChildren(); }
    /** The project's own photos, newest first: the same read as the Photos view. */
    async function showStrip(){
      if (strip) { hideStrip(); return; }
      strip = true;
      $('.vkc-strip').replaceChildren(el('<div class="vkc-roll"></div>'), el(`<button type="button" class="vkc-x" data-unstrip title="${esc(L('team_close', 'Close'))}" aria-label="${esc(L('team_close', 'Close'))}">${fa('fa-xmark')}</button>`)); arrive($('.vkc-strip'));
      const row = $('.vkc-roll'), project = message.project.id; let cursor = '', busy = false;
      row.innerHTML = `<p><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></p>`;
      const more = async () => {
        if (busy) return; busy = true;
        try {
          const page = await V.api.query(orgId, 'photos', { definition:{ filter:{ match:'all', rules:[] }, sort:[] }, search:'', scope:{ project_id:project }, limit:24, ...(cursor ? { cursor } : {}) });
          if (dead || !strip || message.project?.id !== project) return;
          if (!cursor) row.replaceChildren();
          const list = arr(page.rows); window.PlatformAPI.media.noteDirect?.(orgId, list); cursor = text(page.next);
          for (const photo of list) row.append(el(`<button type="button" class="vkc-pick" data-pick="${esc(photo.id)}" data-type="${esc(photo.content_type || '')}" aria-pressed="${message.media.some((one) => one.id === photo.id)}" aria-label="${esc(photo.title || L('team_photo', 'Photo'))}"><img loading="lazy" alt="" src="${esc(window.PlatformAPI.media.imageUrl(orgId, photo.id, 'thumb_320'))}">${fa('fa-check')}</button>`));
          if (!row.childElementCount) row.innerHTML = `<p>${esc(L('team_no_photos', 'No photos on this project'))}</p>`;
        } catch (error) { if (!cursor) row.innerHTML = `<p>${esc(L('load_failed', 'This could not be loaded.'))}</p>`; }
        busy = false;
      };
      row.onscroll = () => { if (cursor && row.scrollLeft + row.clientWidth > row.scrollWidth - 300) void more(); };
      await more();
    }

    // ---- Emoji, GIF, voice
    function insert(value){ editor.focus({ preventScroll:true }); if (editor.insertText) editor.insertText(value); else editor.value += value; editor.dispatchEvent(new Event('input', { bubbles:true })); }
    function emoji(anchor){
      editor.saveSelection?.();
      V.popover(anchor, { label:L('team_emoji', 'Emoji'), className:'is-form', onClose:() => setTimeout(() => { if (!dead && document.activeElement === anchor) editor.focus({ preventScroll:true }); }), build(pop, close){ pop.style.width = 'auto'; const place = el('<div class="vkc-emoji"></div>'); pop.append(place); window.FirstMateChannels.mountEmojiPicker(place, (value) => { close(false); insert(typeof value === 'string' ? value : value?.native || value?.emoji || ''); }); } });
    }
    async function gif(anchor){
      await need(() => window.FirstMateGifWidgets, '/libraries/platform-widgets/gifs.js').catch(() => null);
      window.FirstMateChannels.createGifPickerButton({ anchor, orgId, dialogTitle:L('team_gif', 'GIF'), onSelect:(selected) => { message.gif = selected; drawGif(); sync(); keep(); }, onError:fail }).click();
    }
    function drawGif(){ const place = $('.vkc-gif'); place.replaceChildren(); if (message.gif) need(() => window.FirstMateGifWidgets, '/libraries/platform-widgets/gifs.js').then(() => { if (!dead && message.gif) window.FirstMateGifWidgets.renderDraft(place, message.gif, () => { message.gif = null; place.replaceChildren(); sync(); keep(); }); }); }
    async function voice(){
      if (voicing) { voicing.stop?.(); return; }
      if (message.audio) return;
      const place = $('.vkc-voice'), button = $('[data-tool=voice]'); let file = null;
      const gone = () => { message.audio = null; sync(); keep(); };
      voicing = {}; sync(); fail('');
      try {
        await need(() => window.FirstMateAudioNotes && window.FirstMateAudioPlayer, '/libraries/audio-player/audio-player.js', '/libraries/audio-notes/audio-notes.js');
        const made = await window.FirstMateAudioNotes.prepareInline(orgId, '', { mount:place, mode:'record', onRemove:gone, upload:async (blob) => { file = blob; return { url:URL.createObjectURL(blob) }; }, onRecordingState:(control) => { voicing = control || {}; button?.setAttribute('aria-pressed', String(!!control)); } });
        if (!dead && file) { message.audio = { key:newId(), name:file.name, type:file.type, blob:file, note:made.metadata }; keep(); }
      } catch (error) { if (!/cancel/i.test(text(error?.message))) fail(error); }
      voicing = null; button?.setAttribute('aria-pressed', 'false'); if (!dead) sync();
    }
    function drawVoice(){ if (message.audio) need(() => window.FirstMateAudioNotes && window.FirstMateAudioPlayer, '/libraries/audio-player/audio-player.js', '/libraries/audio-notes/audio-notes.js').then(() => { if (!dead && message.audio) window.FirstMateAudioNotes.mountPrepared($('.vkc-voice'), { url:URL.createObjectURL(message.audio.blob), duration:message.audio.note?.duration_seconds, peaks:message.audio.note?.peaks, onRemove:() => { message.audio = null; sync(); keep(); } }); }); }

    // ---- Pressing
    function go(){
      if (send.disabled) return;
      message.text = text(editor.value); mentions(); clearTimeout(saving); saving = 0;
      const id = newId(), out = { ...message, mentions:[...message.mentions], media:[...message.media], files:[...message.files] };
      drafts.keep(key, message, { id }); // Kept until it has arrived.
      options.onSend({ id, message:out, key });
    }
    box.addEventListener('click', (event) => {
      const hit = event.target.closest('button'); if (!hit || !box.contains(hit)) return;
      if (hit === send) return go();
      if (hit.classList.contains('vkc-cancel')) return options.onClose?.();
      if (hit.dataset.off) return off(hit.dataset.off);
      if (hit.dataset.unproject !== undefined) return setProject(null);
      if (hit.dataset.unstrip !== undefined) return hideStrip();
      if (hit.dataset.pick) {
        const id = hit.dataset.pick, on = message.media.some((one) => one.id === id);
        if (on) return off(id);
        const one = { id, type:hit.dataset.type }; message.media.push(one); hit.setAttribute('aria-pressed', 'true'); drawFile(one, true, true); sync(); return keep();
      }
      if (hit.dataset.tool === 'plus') return void V.menu(hit, TOOLS.map((one) => ({ icon:one.icon, label:one.label, run:() => setTimeout(() => one.run(hit)) })), { label:L('team_add', 'Add') });
      TOOLS.find((one) => one.id === hit.dataset.tool)?.run(hit);
    });
    // The caret stays where it was while a button is pressed.
    box.addEventListener('mousedown', (event) => { if (event.target.closest('.vkc-tool')) { editor.saveSelection?.(); event.preventDefault(); } });
    box.addEventListener('change', (event) => { if (event.target.type !== 'file') return; add([...event.target.files]); event.target.value = ''; });
    editor.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey || (kind === 'comment' && !event.shiftKey && !coarse()))) { event.preventDefault(); go(); }
      if (event.key === 'Escape') { event.stopPropagation(); options.onClose?.(); }
    });
    if (!edit) {
      editor.addEventListener('paste', (event) => { const own = [...(event.clipboardData?.files || [])]; if (own.length) { event.preventDefault(); event.stopImmediatePropagation(); add(own); } }, true);
      const dragged = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
      box.addEventListener('dragover', (event) => { if (dragged(event)) { event.preventDefault(); box.classList.add('is-drop'); } });
      box.addEventListener('dragleave', (event) => { if (!box.contains(event.relatedTarget)) box.classList.remove('is-drop'); });
      box.addEventListener('drop', (event) => { box.classList.remove('is-drop'); if (dragged(event)) { event.preventDefault(); add([...event.dataTransfer.files]); } });
    }
    drawAbout(); for (const one of message.media) drawFile(one, true); for (const one of message.files) drawFile(one); drawGif(); drawVoice(); sync();

    return {
      node:box, editor, message, empty:() => isEmpty(message), photos:() => photos($('[data-tool=photo]')?.getClientRects().length ? $('[data-tool=photo]') : $('.vkc-plus')), fail,
      focus(){ editor.focus({ preventScroll:true }); const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false); const caret = getSelection(); caret.removeAllRanges(); caret.addRange(range); },
      destroy(){ if (dead) return; dead = true; if (saving) { clearTimeout(saving); if (options.keepOnLeave !== false) drafts.keep(key, message, { heavy:false }); } voicing?.stop?.(); tags?.destroy(); box.remove(); }
    };
  }

  /** What mount() needs before it can be called. */
  const ready = () => need(() => window.ChannelsAPI?.feed && window.FirstMateChannels?.composerWidgets, '/libraries/channels-api/channels-api.js', '/libraries/channels-ui/channels-ui.js');
  window.FirstMateTeamCompose = { mount, ready, drafts, blank, isEmpty, sendPost, sendComment };
})();
