/* public/libraries/product-requests/requests.js
 *
 * The one form people send FirstMate an idea, a problem or a question with (docs/architecture/product-requests.md).
 *   FirstMateRequests.mount(host, { place, type, text, title, media_ids, context, onSent, onChange, autofocus })
 *     draws it in `host`; returns { destroy(), value(), focus() }.
 *   FirstMateRequests.open({ anchor, place, type, text, title, context })
 *     the same form in a small panel at `anchor`, on a phone in the platform's sheet; resolves with the sent request, or
 *     null when it was closed. Asked again from the same anchor, it closes.
 * It loads when someone first reaches for it (FirstMateHelp.requests), never at page start. The kinds of request are data
 * (config library, request_type). What was typed and attached belongs to the draft, not to the form on screen, so
 * closing it loses nothing; a draft being sent keeps its idempotency key until what it says changes.
 */
(function (root) {
  'use strict';
  if (root.FirstMateRequests) return;
  const doc = root.document;
  const NS = 'product-requests';
  const MAX_FILES = 5, MAX_MB = 20, MAX_TEXT = 5000, LEAVE = 200, SENT = 1500;
  const SRC = doc.currentScript?.src || '';
  const ACCEPT = 'image/*,video/mp4,video/quicktime,video/webm,application/pdf,text/plain';
  const ALLOWED = /^(image\/(png|jpe?g|webp|gif|heic|heif)|video\/(mp4|quicktime|webm)|application\/pdf|text\/plain)$/;
  // A file the device gave no type for (a HEIC on Windows, a log), by its name.
  const BY_NAME = { heic: 'image/heic', heif: 'image/heif', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', pdf: 'application/pdf', txt: 'text/plain', log: 'text/plain' };

  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const t = (key, english, values = {}) => root.PlatformLanguage?.text?.(NS, `requests_form_${key}`, english, values) ?? english.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
  const reduced = () => root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  const phone = () => root.matchMedia?.('(max-width: 820px)')?.matches === true;
  const orgId = () => clean(root.__APP?.userOrgId || root.Portal?.cfg?.userOrgId || root.__APP?.orgId);
  const api = (path) => `${new URL(clean(root.PlatformAPI?.baseUrl?.()) || '/v1/platform', root.location.href).href.replace(/\/platform\/?$/, '')}${path}`;
  const newId = () => root.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

  // ---------------------------------------------------------------- the kinds of request
  let typesAsked = null, typesKnown = [];
  function loadTypes() {
    typesAsked = typesAsked || (root.PlatformAPI?.fetch || root.fetch.bind(root))(api('/config-library/read/request_type'))
      .then((response) => response.ok ? response.json() : Promise.reject(new Error(`request_type ${response.status}`)))
      .then((body) => {
        typesKnown = (body.entries || []).map((entry) => ({ id: entry.id, ...entry.data })).sort((a, b) => (a.order || 0) - (b.order || 0) || a.id.localeCompare(b.id));
        if (!typesKnown.length) throw new Error('No kinds of request.');
        return typesKnown;
      })
      .catch((error) => { typesAsked = null; throw error; });
    return typesAsked;
  }
  let styled = null;
  function styles() {
    if (styled) return styled;
    const href = SRC ? SRC.replace(/requests\.js(\?|$)/, 'requests.css$1') : '/libraries/product-requests/requests.css';
    const add = root.FirstMateEmbeddableApps?.stylesheet;
    styled = add ? add(href, { id: 'fmrq-css' }) : new Promise((resolve) => {
      const link = doc.createElement('link');
      link.id = 'fmrq-css'; link.rel = 'stylesheet'; link.href = href; link.onload = link.onerror = resolve;
      doc.head.append(link);
    });
    return styled;
  }

  // ---------------------------------------------------------------- where the person is
  /** Names of places and ids only: never what is on the screen, and never a customer. */
  function whereabouts(place, given = {}) {
    let here = {};
    try { here = root.Portal?.assistantContext?.read?.() || {}; } catch (_) { /* the request matters more */ }
    const route = here.route || {}, names = [here.app_label, here.subtab_label];
    if (here.tab === 'company_settings') {
      const section = (root.FirstMateSettingsSearch?.sections?.() || []).find((item) => item.id === route.sub);
      names.push(section?.title);
    }
    const query = new URLSearchParams(['tab', 'sub', 'settingsView', 'projectTab'].filter((key) => clean(route[key])).map((key) => [key, clean(route[key])]));
    const touch = root.matchMedia?.('(pointer: coarse)')?.matches === true, edge = Math.min(root.screen?.width || root.innerWidth, root.screen?.height || root.innerHeight);
    const system = clean(root.navigator.userAgentData?.platform) || (/iPhone|iPad|Android|Mac|Windows|CrOS|Linux/.exec(root.navigator.userAgent)?.[0] ?? '');
    const values = {
      app: here.app, tab: here.subtab || route.sub || here.tab, screen: [...new Set(names.map(clean).filter(Boolean))].join(' › '),
      path: `${root.location.pathname}${query.size ? `?${query}` : ''}`, project_id: here.projectId,
      device: [touch ? edge < 600 ? 'phone' : 'tablet' : 'desktop', system, `${root.innerWidth}x${root.innerHeight}`].filter(Boolean).join(', '),
      // The page has no release number; the version of the shell's own script names the release it came from.
      app_version: clean(/[?&]v=([\w.-]+)/.exec(doc.querySelector('script[src*="portal/scripts/core.js"],script[src*="scripts/core.js"]')?.src || '')?.[1]),
      ...given, place
    };
    return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, clean(value).slice(0, 200)]).filter(([, value]) => value));
  }

  // ---------------------------------------------------------------- drafts
  const drafts = new Map();
  const newDraft = (place) => ({ place, type: '', text: '', title: '', files: [], context: {}, attempt: null, busy: false, sent: null, note: null, view: null, onSent: null });
  function empty(draft) {
    draft.files.forEach(letGo);
    Object.assign(draft, { type: typesKnown[0]?.id || '', text: '', title: '', files: [], attempt: null, note: null, sent: null });
  }
  function fill(draft, options) {
    if (options.type) draft.type = clean(options.type);
    if (clean(options.text)) { draft.text = String(options.text).slice(0, MAX_TEXT); draft.title = clean(options.title).slice(0, 160); }
    draft.context = options.context && typeof options.context === 'object' ? options.context : {};
    for (const item of options.media_ids || []) {
      const file = typeof item === 'object' ? item : { media_id: item };
      if (file.media_id && draft.files.length < MAX_FILES && !draft.files.some((entry) => entry.media_id === file.media_id)) {
        draft.files.push({ id: newId(), name: clean(file.file_name) || t('file', 'File'), type: clean(file.content_type), url: root.PlatformAPI?.media?.imageUrl?.(orgId(), file.media_id, 'thumb_320') || '', guess: !file.content_type, media_id: file.media_id, state: 'ready' });
      }
    }
  }
  const valueOf = (draft) => ({ type: draft.type, text: draft.text, title: draft.title, media_ids: draft.files.map((file) => file.media_id).filter(Boolean) });
  const changed = (draft) => { draft.view?.update(); draft.view?.changed(); };
  const say = (draft, text, retry = null) => { draft.note = text ? { text, retry } : null; draft.view?.update(); };

  // ---------------------------------------------------------------- files
  function letGo(file) {
    file.gone = true;
    file.xhr?.abort();
    if (file.url.startsWith('blob:')) root.URL.revokeObjectURL(file.url);
  }
  function addFiles(draft, list) {
    if (draft.busy || draft.sent) return;
    let refused = '';
    for (const picked of list) {
      const type = clean(picked.type).split(';')[0].toLowerCase() || BY_NAME[picked.name?.split('.').pop()?.toLowerCase()] || '';
      if (!ALLOWED.test(type)) { refused = t('wrong_type', 'Add a photo, a video, a PDF or a text file.'); continue; }
      // A photo is made smaller first, so its size is checked then.
      if (picked.size > MAX_MB * 1048576 && !/^image\/(jpeg|png|webp)$/.test(type)) { refused = t('too_big', 'Each file can be up to {size} MB.', { size: MAX_MB }); continue; }
      if (draft.files.length >= MAX_FILES) { refused = t('too_many', 'You can add up to {count} files.', { count: MAX_FILES }); break; }
      const file = { id: newId(), file: picked.type === type ? picked : new File([picked], picked.name || 'file', { type }), name: picked.name || t('file', 'File'), type, url: type.startsWith('image/') ? root.URL.createObjectURL(picked) : '', state: 'new', progress: 0 };
      draft.files.push(file);
      void upload(draft, file);
    }
    say(draft, refused);
    changed(draft);
  }
  function removeFile(draft, file) {
    draft.files.splice(draft.files.indexOf(file), 1);
    letGo(file);
    if (draft.note?.retry === 'files' && !draft.files.some((entry) => entry.state === 'failed')) draft.note = null;
    changed(draft);
  }
  function upload(draft, file) {
    file.state = 'uploading'; file.progress = 0;
    file.done = (async () => {
      const sent = file.type.startsWith('image/') && root.PlatformAPI?.media?.resizedPhoto ? await root.PlatformAPI.media.resizedPhoto(file.file) : file.file;
      if (file.gone) return;
      if (sent.size > MAX_MB * 1048576) { removeFile(draft, file); say(draft, t('too_big', 'Each file can be up to {size} MB.', { size: MAX_MB })); return; }
      const body = new FormData();
      body.append('file', sent, file.name);
      const answer = await post(api(`/product-requests/organizations/${encodeURIComponent(orgId())}/attachments`), body, file, (part) => { file.progress = part; draft.view?.progress(file); });
      file.media_id = clean(answer.attachment?.media_id);
      if (!file.media_id) throw new Error('No file came back.');
      file.state = 'ready';
      changed(draft);
    })().catch((error) => {
      if (file.gone) return;
      file.state = 'failed';
      say(draft, plain(error) || t('upload_failed', 'A file did not upload.'), 'files');
    });
    return file.done;
  }
  /** fetch cannot say how much of a file has gone; this can. */
  function post(address, body, file, progress) {
    return new Promise((resolve, reject) => {
      const xhr = file.xhr = new XMLHttpRequest();
      const name = `${root.__APP?.platformSessionCookieName || 'fm_platform_session'}_csrf=`;
      const csrf = doc.cookie.split('; ').find((part) => part.startsWith(name))?.slice(name.length);
      xhr.open('POST', address);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Accept', 'application/json');
      if (csrf) xhr.setRequestHeader('X-Platform-CSRF', decodeURIComponent(csrf));
      xhr.upload.onprogress = (event) => { if (event.lengthComputable) progress(event.loaded / event.total); };
      xhr.onloadend = () => { file.xhr = null; };
      xhr.onerror = xhr.onabort = () => reject(Object.assign(new Error('network'), { status: 0 }));
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText) || {}; } catch (_) { /* a page, not an answer */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(Object.assign(new Error(clean(data.message)), { status: xhr.status, data }));
      };
      xhr.send(body);
    });
  }
  /** What the server said, when it said something a person can act on. */
  function plain(error) {
    if (error?.data?.error === 'offline_unavailable' || root.navigator.onLine === false) return t('offline', 'No connection.');
    return error?.status >= 400 && error.status < 500 && error.status !== 409 ? clean(error.message) : '';
  }

  // ---------------------------------------------------------------- sending
  async function send(draft) {
    if (draft.busy || draft.sent || !clean(draft.text) || !draft.type) return;
    draft.busy = true; draft.note = null;
    draft.view?.update();
    let result = null;
    try {
      for (const file of draft.files) if (file.state === 'failed') void upload(draft, file);
      await Promise.all(draft.files.map((file) => file.done));
      if (draft.files.some((file) => file.state !== 'ready')) return;
      draft.note = null;
      const says = { type: draft.type, text: clean(draft.text), ...(draft.title ? { title: draft.title } : {}), ...(draft.files.length ? { media_ids: draft.files.map((file) => file.media_id) } : {}) };
      const same = JSON.stringify(says);
      // One key for one request: a retry sends exactly what the first try did, where it was sent from included.
      if (draft.attempt?.same !== same) draft.attempt = { same, key: newId(), input: { ...says, context: whereabouts(draft.place, draft.context) } };
      const answer = await root.PlatformAPI.request(api(`/product-requests/organizations/${encodeURIComponent(orgId())}/requests`), {
        method: 'POST', body: { input: draft.attempt.input, idempotencyKey: draft.attempt.key }, ...(root.AbortSignal?.timeout ? { signal: root.AbortSignal.timeout(45000) } : {})
      });
      result = answer.value || answer;
    } catch (error) {
      // A release came between the two tries: the server cannot match this key any more, so the next try needs its own.
      if (error?.data?.code === 'action_idempotency_conflict') draft.attempt = null;
      say(draft, plain(error) || t('failed', 'It was not sent.'), 'send');
    } finally {
      draft.busy = false;
      if (!result) draft.view?.update();
    }
    if (!result) { if (!draft.view) root.PlatformUI?.showToast?.(t('failed', 'It was not sent.'), '', false); return; }
    const { view, onSent } = draft;
    empty(draft);
    if (view) { draft.sent = result; view.sent(result); }
    else root.PlatformUI?.showToast?.(t('sent', 'Sent'), '', true);
    try { onSent?.(result); } catch (error) { console.error('[requests]', error); }
  }

  // ---------------------------------------------------------------- the form
  const icon = (name) => `<i class="${esc(name)}" aria-hidden="true"></i>`;
  function draw(host, draft, options = {}) {
    let gone = false, timer = 0;
    draft.sent = null;
    const el = doc.createElement('form');
    el.className = 'fmrq'; el.noValidate = true;
    el.setAttribute('aria-label', t('title', 'Send a request'));
    el.setAttribute('data-settings-autosave', 'off');
    el.innerHTML = `
      <div class="fmrq-in">
        <div class="fmrq-types" role="radiogroup" aria-label="${esc(t('kind', 'Kind of request'))}"></div>
        <div class="fmrq-box">
          <div class="fmrq-grow"><textarea rows="3" maxlength="${MAX_TEXT}" enterkeyhint="enter"></textarea></div>
          <div class="fmrq-files"><div role="list"></div></div>
        </div>
        <div class="fmrq-note"><div role="alert"><span></span><button type="button" data-retry>${esc(t('try_again', 'Try again'))}</button></div></div>
        <div class="fmrq-foot">
          <button type="button" class="fmrq-attach" data-attach data-fm-tooltip="${esc(t('attach', 'Add photos or files'))}" aria-label="${esc(t('attach', 'Add photos or files'))}">${icon('fas fa-paperclip')}</button>
          <input type="file" multiple hidden accept="${ACCEPT}" data-files>
          <button type="submit" class="fmrq-send" aria-label="${esc(t('send', 'Send'))}"><span class="fmrq-send-icon">${icon('fas fa-paper-plane')}</span><span class="fmrq-send-word">${esc(t('send', 'Send'))}</span></button>
        </div>
      </div>
      <div class="fmrq-sent" role="status"></div>`;
    const $ = (selector) => el.querySelector(selector);
    const kinds = $('.fmrq-types'), text = $('textarea'), grow = $('.fmrq-grow'), files = $('.fmrq-files'), list = $('.fmrq-files>div'), note = $('.fmrq-note'), sendButton = $('.fmrq-send'), attach = $('[data-attach]'), picker = $('[data-files]');

    function drawKinds() {
      if (!typesKnown.some((type) => type.id === draft.type)) draft.type = typesKnown[0]?.id || '';
      kinds.style.setProperty('--n', typesKnown.length);
      kinds.innerHTML = `<span class="fmrq-thumb" aria-hidden="true"></span>${typesKnown.map((type) => `<button type="button" role="radio" data-type="${esc(type.id)}" aria-label="${esc(type.label)}">${icon(type.icon)}<span>${esc(type.label)}</span></button>`).join('')}`;
      update();
      // The highlight is already there when the form is; it moves from the first choice on.
      root.requestAnimationFrame(() => kinds.classList.add('is-live'));
    }
    function choose(id, focus) {
      if (draft.busy || draft.type === id) return;
      draft.type = id;
      changed(draft);
      if (focus) kinds.querySelector('[aria-checked="true"]')?.focus();
    }
    function drawFiles() {
      for (const tile of [...list.children]) {
        if (tile.dataset.leaving || draft.files.some((file) => file.id === tile.dataset.id)) continue;
        tile.dataset.leaving = '1';
        setTimeout(() => tile.remove(), reduced() ? 0 : LEAVE);
      }
      for (const file of draft.files) {
        let tile = [...list.children].find((node) => node.dataset.id === file.id);
        if (!tile) {
          tile = doc.createElement('div');
          tile.className = 'fmrq-file'; tile.dataset.id = file.id; tile.setAttribute('role', 'listitem');
          const glyph = icon(file.type.startsWith('video/') ? 'fas fa-film' : file.type === 'application/pdf' ? 'fas fa-file-pdf' : file.type.startsWith('image/') ? 'fas fa-image' : 'fas fa-file-lines');
          tile.innerHTML = `<span class="fmrq-thumbnail" data-fm-tooltip="${esc(file.name)}">${glyph}${file.url ? '<img alt="">' : ''}<span class="fmrq-bar"></span></span><button type="button" data-remove aria-label="${esc(t('remove', 'Remove {name}', { name: file.name }))}">${icon('fas fa-xmark')}</button>`;
          const image = tile.querySelector('img');
          // A picture this browser cannot draw (a HEIC) keeps its icon.
          if (image) { image.addEventListener('error', () => image.remove()); image.src = file.url; }
          list.append(tile);
        }
        tile.dataset.state = file.state;
        tile.setAttribute('aria-label', file.state === 'failed' ? `${file.name}, ${t('upload_failed', 'A file did not upload.')}` : file.name);
        progress(file);
      }
      files.classList.toggle('has-files', draft.files.length > 0);
    }
    function progress(file) {
      [...list.children].find((node) => node.dataset.id === file.id)?.style.setProperty('--at', file.state === 'ready' ? 1 : (file.progress || 0) * 0.95);
    }
    function update() {
      if (gone) return;
      const at = typesKnown.findIndex((type) => type.id === draft.type), type = typesKnown[at];
      kinds.style.setProperty('--at', Math.max(0, at));
      kinds.querySelectorAll('[role="radio"]').forEach((button) => {
        const on = button.dataset.type === draft.type;
        button.setAttribute('aria-checked', String(on)); button.tabIndex = on ? 0 : -1;
      });
      if (text.value !== draft.text) text.value = draft.text;
      grow.dataset.text = draft.text;
      text.placeholder = type?.placeholder || '';
      text.setAttribute('aria-label', type?.placeholder || t('title', 'Send a request'));
      text.readOnly = draft.busy;
      drawFiles();
      note.classList.toggle('is-on', !!draft.note);
      if (draft.note) { note.querySelector('span').textContent = draft.note.text; note.querySelector('button').hidden = !draft.note.retry; }
      note.querySelector('button').tabIndex = draft.note?.retry ? 0 : -1;
      el.classList.toggle('is-busy', draft.busy);
      el.setAttribute('aria-busy', String(draft.busy));
      sendButton.disabled = draft.busy || !clean(draft.text) || !type;
      attach.disabled = draft.busy;
    }
    /** The form gives way to a short "Sent", then closes (a panel), starts again (in place) or stays (the assistant). */
    function showSent(result) {
      const from = el.offsetHeight;
      $('.fmrq-sent').innerHTML = `<span class="fmrq-check" aria-hidden="true"></span>${esc(t('sent', 'Sent'))}`;
      // Focus must not fall out of the page when what held it goes (Send, turned off while it sent, already dropped it).
      if (el.contains(doc.activeElement) || doc.activeElement === doc.body) { el.tabIndex = -1; el.focus({ preventScroll: true }); }
      el.classList.add('is-sent');
      // In place it comes back in a moment: what is around it stays put.
      if (!options.sent) el.style.height = `${from}px`;
      $('.fmrq-in').inert = true;
      resize(from);
      if (options.sent === 'stay') return;
      timer = setTimeout(() => { if (options.sent) options.sent(result); else startAgain(); }, SENT);
    }
    function startAgain() {
      const from = el.offsetHeight;
      draft.sent = null;
      el.classList.remove('is-sent'); el.style.height = '';
      $('.fmrq-in').inert = false; $('.fmrq-sent').textContent = '';
      if (doc.activeElement === el) attach.focus({ preventScroll: true });
      el.removeAttribute('tabindex');
      update();
      resize(from);
    }
    function resize(from) {
      const to = el.offsetHeight;
      if (!reduced() && from !== to) el.animate?.([{ height: `${from}px` }, { height: `${to}px` }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
    function begin() {
      loadTypes().then(() => { if (!gone) { if (draft.note?.retry === 'types') draft.note = null; drawKinds(); } })
        .catch(() => { if (!gone) say(draft, t('load_failed', 'This did not load. Try again.'), 'types'); });
    }

    kinds.addEventListener('click', (event) => { const button = event.target.closest('[data-type]'); if (button) choose(button.dataset.type); });
    kinds.addEventListener('keydown', (event) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!step || !typesKnown.length) return;
      event.preventDefault();
      choose(typesKnown[(typesKnown.findIndex((type) => type.id === draft.type) + step + typesKnown.length) % typesKnown.length].id, true);
    });
    text.addEventListener('input', () => {
      draft.text = text.value;
      // The title named what was written before; words written afresh name themselves.
      if (!clean(draft.text)) draft.title = '';
      if (draft.note?.retry === 'send') draft.note = null;
      changed(draft);
    });
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) { event.preventDefault(); event.stopPropagation(); void send(draft); }
    });
    el.addEventListener('submit', (event) => { event.preventDefault(); event.stopPropagation(); void send(draft); });
    attach.addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => { addFiles(draft, [...picker.files]); picker.value = ''; });
    list.addEventListener('click', (event) => {
      const tile = event.target.closest('[data-remove]')?.closest('.fmrq-file'), file = tile && draft.files.find((entry) => entry.id === tile.dataset.id);
      if (!file || draft.busy) return;
      removeFile(draft, file);
      attach.focus({ preventScroll: true });
    });
    note.querySelector('button').addEventListener('click', () => {
      const retry = draft.note?.retry;
      if (retry === 'send') void send(draft);
      else if (retry === 'types') { say(draft, ''); begin(); }
      else if (retry === 'files') { say(draft, ''); draft.files.filter((file) => file.state === 'failed').forEach((file) => void upload(draft, file)); update(); }
    });
    text.addEventListener('paste', (event) => {
      const pasted = [...(event.clipboardData?.files || [])];
      if (!pasted.length || clean(event.clipboardData.getData('text/plain'))) return;
      event.preventDefault(); event.stopPropagation();
      addFiles(draft, pasted);
    });
    const carries = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
    for (const name of ['dragenter', 'dragover']) el.addEventListener(name, (event) => { if (carries(event)) { event.preventDefault(); event.stopPropagation(); el.classList.add('is-over'); } });
    el.addEventListener('dragleave', (event) => { if (!el.contains(event.relatedTarget)) el.classList.remove('is-over'); });
    el.addEventListener('drop', (event) => { if (!carries(event)) return; event.preventDefault(); event.stopPropagation(); el.classList.remove('is-over'); addFiles(draft, [...event.dataTransfer.files]); });
    // The keyboard came up: Send stays in view under what is being typed.
    const keyboard = () => { if (doc.activeElement === text) root.requestAnimationFrame(() => $('.fmrq-foot').scrollIntoView({ block: 'nearest' })); };
    root.visualViewport?.addEventListener('resize', keyboard);

    draft.view = { update, progress, sent: showSent, changed: () => { try { options.onChange?.(valueOf(draft)); } catch (error) { console.error('[requests]', error); } } };
    const mine = draft.view;
    // Its own width decides how it is laid out. Watched here, not with a container query: Chrome can leave a container's
    // contents without any height when it first shows in the phone's sheet.
    const room = root.ResizeObserver ? new root.ResizeObserver(([entry]) => { const wide = entry.contentRect.width; if (!wide) return; el.classList.toggle('is-narrow', wide <= 270); el.classList.toggle('is-tight', wide <= 200); }) : null;
    room?.observe(el);
    // Drawn once it is styled, so it never shows bare.
    el.style.visibility = 'hidden';
    host.append(el);
    const ready = styles().then(() => { if (!gone) { el.style.visibility = ''; el.classList.add('is-in'); } });
    if (typesKnown.length) drawKinds(); else { update(); begin(); }
    return {
      el, ready,
      focus: () => { text.focus({ preventScroll: true }); text.setSelectionRange(text.value.length, text.value.length); },
      destroy() {
        if (gone) return;
        gone = true;
        clearTimeout(timer);
        room?.disconnect();
        root.visualViewport?.removeEventListener('resize', keyboard);
        if (draft.view === mine) { draft.view = null; draft.sent = null; if (draft.note && draft.note.retry !== 'send' && draft.note.retry !== 'files') draft.note = null; }
        el.remove();
      }
    };
  }

  function mount(host, options = {}) {
    const place = ['settings', 'help', 'assistant'].includes(options.place) ? options.place : 'settings';
    // Each card in a conversation is its own request; Settings and Help keep what was typed there.
    const own = place === 'assistant', draft = own ? newDraft(place) : keep(place);
    fill(draft, options);
    draft.onSent = options.onSent || null;
    const form = draw(host, draft, { onChange: options.onChange, sent: own ? 'stay' : null });
    if (options.autofocus) form.ready.then(form.focus);
    return {
      focus: form.focus, value: () => valueOf(draft),
      destroy() { form.destroy(); if (own && !draft.busy) empty(draft); }
    };
  }
  function keep(place) {
    if (!drafts.has(place)) drafts.set(place, newDraft(place));
    return drafts.get(place);
  }

  // ---------------------------------------------------------------- the panel and the phone's sheet
  let current = null;
  function open(options = {}) {
    if (current) {
      const again = options.anchor && current.anchor === options.anchor;
      current.close();
      if (again) return Promise.resolve(null);
    }
    const place = ['settings', 'help', 'assistant'].includes(options.place) ? options.place : 'settings', draft = keep(place);
    fill(draft, options);
    return new Promise((resolve) => {
      const anchor = options.anchor?.isConnected ? options.anchor : null;
      const back = anchor || (doc.activeElement !== doc.body ? doc.activeElement : null);
      const shown = { anchor, sent: null, close: null };
      const frame = (phone() && sheet(shown)) || panel(shown);
      const form = draw(frame.body, draft, { sent: () => shown.close() });
      draft.onSent = (result) => { shown.sent = result; };
      const key = (event) => {
        if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); event.stopImmediatePropagation(); shown.close(); return; }
        if (event.key !== 'Tab') return;
        // Tab goes round inside it: it is drawn at the end of the page, far from the button it belongs to.
        const stops = [...frame.el.querySelectorAll('button,textarea')].filter((node) => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length && !node.closest('[inert]'));
        const first = stops[0], last = stops.at(-1), at = doc.activeElement;
        if (!first) return;
        if (!frame.el.contains(at) || (event.shiftKey ? at === first : at === last)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
      };
      shown.close = (away = false) => {
        if (current !== shown) return;
        current = null;
        root.removeEventListener('keydown', key, true);
        anchor?.setAttribute('aria-expanded', 'false');
        const held = frame.el.contains(doc.activeElement) || doc.activeElement === doc.body;
        draft.onSent = null;
        frame.close(() => form.destroy());
        if (held && !away && back?.isConnected) back.focus({ preventScroll: true });
        resolve(shown.sent);
      };
      current = shown;
      root.addEventListener('keydown', key, true);
      anchor?.setAttribute('aria-expanded', 'true');
      form.ready.then(() => { if (current === shown) { frame.show(); form.focus(); } });
    });
  }

  function panel(shown) {
    const el = doc.createElement('div'), anchor = shown.anchor;
    el.className = 'fmrq-panel';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', t('title', 'Send a request'));
    // The browser's top layer: above every window, and inside a modal dialog when its button is.
    (anchor?.closest('dialog[open]') || doc.body).append(el);
    el.popover = 'manual';
    const place = () => {
      const wide = root.innerWidth, high = root.innerHeight, width = Math.min(380, wide - 16);
      const at = anchor?.isConnected && anchor.getClientRects().length ? (anchor.firstElementChild || anchor).getBoundingClientRect() : null;
      const below = at ? high - at.bottom - 16 : 0, up = !!at && below < 260 && at.top > below;
      const left = Math.max(8, Math.min(at ? at.left : (wide - width) / 2, wide - width - 8));
      el.style.width = `${width}px`; el.style.left = `${left}px`;
      el.style.top = up ? 'auto' : `${at ? at.bottom + 8 : Math.round(high * 0.14)}px`;
      el.style.bottom = up ? `${high - at.top + 8}px` : 'auto';
      el.style.maxHeight = `${Math.max(180, up ? at.top - 16 : at ? below : high * 0.8)}px`;
      el.style.transformOrigin = `${at ? Math.max(0, at.left + 15 - left) : width / 2}px ${up ? '100%' : '0'}`;
    };
    let frame = 0;
    const moved = (event) => { if (event.type === 'scroll' && el.contains(event.target)) return; if (!frame) frame = root.requestAnimationFrame(() => { frame = 0; place(); }); };
    const outside = (event) => { if (!el.contains(event.target) && !anchor?.contains(event.target)) shown.close(true); };
    return {
      el, body: el,
      show() {
        if (el.showPopover) el.showPopover();
        place();
        void el.offsetWidth;
        el.classList.add('is-open');
        doc.addEventListener('pointerdown', outside, true);
        doc.addEventListener('scroll', moved, true); root.addEventListener('resize', moved);
      },
      close(done) {
        doc.removeEventListener('pointerdown', outside, true);
        doc.removeEventListener('scroll', moved, true); root.removeEventListener('resize', moved);
        el.classList.remove('is-open'); el.inert = true;
        setTimeout(() => { done(); el.remove(); }, reduced() ? 0 : LEAVE);
      }
    };
  }

  /** The platform's own sheet (Portal.topbar.phoneSheet), as tall as the form and standing on the keyboard. */
  let sheetNow = null;
  function sheet(shown) {
    const bar = doc.querySelector('.mobile-topbar');
    if (!bar?.getClientRects().length) return null;
    const made = root.Portal?.topbar?.phoneSheet?.({ id: 'fmRequestSheet', label: t('title', 'Send a request'), onClosing: () => sheetNow?.closing(), onClosed: () => sheetNow?.closed() });
    if (!made) return null;
    sheetNow?.closed();
    const body = doc.createElement('div');
    body.className = 'fmrq-sheet';
    made.body.append(body);
    const view = root.visualViewport;
    const stand = () => made.element.style.setProperty('--fmrq-keyboard', `${Math.max(0, Math.round(root.innerHeight - view.height - view.offsetTop))}px`);
    let finish = null;
    const mine = {
      closing() { view?.removeEventListener('resize', stand); if (current === shown) shown.close(); },
      closed() { finish?.(); finish = null; body.remove(); if (sheetNow === mine) sheetNow = null; }
    };
    sheetNow = mine;
    return {
      el: made.element, body,
      show() { made.open(); if (view) { view.addEventListener('resize', stand); stand(); } },
      close(done) { finish = done; if (made.isOpen()) made.close(); else mine.closed(); }
    };
  }

  root.FirstMateRequests = Object.freeze({ mount, open });
  void styles();
  loadTypes().catch(() => {});
})(window);
