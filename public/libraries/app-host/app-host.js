/* libraries/app-host/app-host.js
 * Runs an organization's own apps inside the portal (docs/architecture/app-studio.md, "The frame" and "The host").
 *
 * A custom app is other people's code, so it never runs in this page. It runs in a frame that is sandboxed without
 * an origin (no session, no storage, no access to this page) under a policy that allows no network at all. The only
 * thing that frame has is one MessagePort to this file. Everything the app asks for arrives here as a message; this
 * file passes data requests to /v1/app-studio as the signed-in person, where the server decides, and does the few
 * things that belong to the page itself (toasts, dialogs, opening a project). The app id always comes from here,
 * never from the frame.
 *
 * The frame's document is the kit's shell.html. When the server names a content host (a separate site that serves
 * that file and nothing else) and the page is online, the frame loads it from there; otherwise, and whenever that
 * host does not answer, it is the page's own copy as `srcdoc`. The sandbox and the port are the same either way.
 *
 * shell.html is a guard: it runs no app code, and puts the kit and the app in a second sandboxed frame inside
 * itself, so that an app trying to load another address into its frame is refused by the guard's policy. The guard
 * passes this file's port straight to that inner frame; nothing here changes for it.
 */
(function () {
  'use strict';
  const root = window;
  if (root.FirstMateAppHost) return;
  const Portal = root.Portal = root.Portal || {};
  const clean = (value) => String(value ?? '').trim();
  const text = (key, fallback, values) => root.PlatformLanguage?.text?.('app-host', key, fallback, values) ?? fallback;
  const orgId = () => clean(Portal.cfg?.userOrgId || Portal.cfg?.orgId || root.__APP?.userOrgId || root.__APP?.orgId);
  const apiBase = () => new URL((clean(root.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/app-studio'), location.href).href.replace(/\/$/, '');
  const api = (path, options) => root.PlatformAPI.request(`${apiBase()}/organizations/${encodeURIComponent(orgId())}${path}`, options);
  const SANDBOX = 'allow-scripts';
  const START_TIMEOUT_MS = 20000;
  const MAX_IN_FLIGHT = 8, MAX_QUEUED = 200, MAX_ARGS_BYTES = 200000, MAX_QUERY_CHARS = 6000;
  const DEV_KEY = 'fm.appStudio.development';
  // The content host gets this long to load the shell, then this long after loading to answer on the port. A host that
  // missed either is left alone for a minute, so one outage costs one wait and not one per frame.
  const HOST_LOAD_MS = 6000, HOST_READY_MS = 2500, HOST_RETRY_MS = 60000;

  const style = document.createElement('style');
  style.textContent = `
    .fm-app-host{min-width:0;min-height:0}
    .fm-app-host-box{position:relative;display:flex;flex-direction:column;flex:1 1 auto;min-width:0;min-height:0;width:100%;height:100%;background:var(--bg,#f0f2f5)}
    .fm-app-host[data-surface="project_view"]>.fm-app-host-box,.fm-app-host[data-surface="contact_view"]>.fm-app-host-box,.fm-app-host[data-surface="tray"]>.fm-app-host-box{background:var(--panel,#fff)}
    .fm-app-host-box>iframe{flex:1 1 auto;display:block;width:100%;min-height:0;border:0;background:transparent}
    .fm-app-host-note{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center;color:#667085;font-size:13px;line-height:1.45;background:inherit}
    .fm-app-host-note[hidden]{display:none}
    .fm-app-host-note i.fm-app-host-spin{width:22px;height:22px;border-radius:50%;border:2px solid rgba(16,24,40,.14);border-top-color:var(--primary,#d93025);animation:fm-app-host-spin .8s linear infinite}
    .fm-app-host-note strong{color:#101828;font-size:15px}
    .fm-app-host-note button,.fm-app-host-bar button{min-height:32px;padding:6px 12px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#344054;font:inherit;font-size:12px;font-weight:600;cursor:pointer}
    .fm-app-host-note button:hover,.fm-app-host-bar button:hover{border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025))}
    .fm-app-host-note pre{max-width:min(720px,100%);max-height:40vh;overflow:auto;margin:0;padding:10px 12px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;color:#344054;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;text-align:left;white-space:pre-wrap}
    .fm-app-host-bar{flex:none;display:flex;align-items:center;gap:10px;padding:6px 12px;border-bottom:1px solid #fedf89;background:#fffaeb;color:#93370d;font-size:12px;font-weight:600}
    .fm-app-host-bar[hidden]{display:none}
    .fm-app-host-bar>span{flex:1 1 auto;min-width:0}
    .fm-app-host-bar i{margin-right:6px}
    .fm-app-host-update{position:absolute;right:14px;bottom:14px;z-index:2;display:flex;align-items:center;gap:8px;padding:7px 8px 7px 12px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;box-shadow:0 10px 30px rgba(0,0,0,.12);color:#344054;font-size:12px;font-weight:600}
    .fm-app-host-update[hidden]{display:none}
    .fm-app-host-update button{min-height:28px;padding:4px 11px;border:0;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-size:12px;font-weight:600;cursor:pointer}
    @keyframes fm-app-host-spin{to{transform:rotate(360deg)}}
    /* Custom apps look like apps, and say that they are the organization's own. */
    .fm-advanced-app-tile[data-advanced-app-tile^="custom."] .fm-advanced-app-icon{background:#fff;color:var(--fm-custom-app-color,var(--primary,#d93025));box-shadow:inset 0 0 0 1.5px currentColor}
    .fm-advanced-app-status-pill.is-custom{background:#eef4ff;color:#3538cd}
    .fm-link[data-tab^="custom_"] i:first-child{position:relative}
    .fm-link[data-tab^="custom_"] i:first-child::after{content:"";position:absolute;right:-5px;top:-3px;width:6px;height:6px;border-radius:50%;background:#6172f3;box-shadow:0 0 0 1.5px var(--panel,#fff)}
    .fm-custom-tray{display:flex;flex-direction:column;min-height:0;background:var(--panel,#fff);color:var(--text,#202124);border:1px solid var(--border,#dadce0);border-radius:var(--radius-lg,12px);box-shadow:var(--shadow,0 10px 30px #00000014);overflow:hidden}
    .fm-custom-tray[hidden]{display:none!important}
    .fm-custom-tray [data-window-action=minimize]{display:none!important}
    .fm-custom-tray-body{flex:1;min-height:0;display:flex;flex-direction:column}
    .fm-custom-tray-slot .ptb-bell{position:relative}
    .fm-custom-tray-count{position:absolute;top:2px;right:2px;min-width:16px;height:16px;padding:0 4px;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:10px;font-weight:700;line-height:16px;text-align:center}
    .fm-custom-tray-count[hidden]{display:none}
  `;
  document.head.append(style);

  // --- The kit: fetched once per version and reused for every frame.
  const kits = new Map();
  const fetchText = async (url) => { const response = await fetch(url, { credentials: 'omit', cache: 'default' }); if (!response.ok) throw new Error(`${url}: ${response.status}`); return response.text(); };
  const fetchBuffer = async (url) => { const response = await fetch(url, { credentials: 'omit', cache: 'default' }); if (!response.ok) throw new Error(`${url}: ${response.status}`); return response.arrayBuffer(); };
  function loadKit(version) {
    const id = /^[1-9][0-9]{0,2}$/.test(clean(version)) ? clean(version) : '1';
    if (!kits.has(id)) {
      const base = `${location.origin}/app-kit/v${id}/`;
      const loading = (async () => {
        const [shell, css, js, manifestText] = await Promise.all([fetchText(base + 'shell.html'), fetchText(base + 'kit.css'), fetchText(base + 'kit.js'), fetchText(base + 'kit.json')]);
        const manifest = JSON.parse(manifestText);
        // Fonts and icons make the app look right but are not needed to run it: a miss (first use while offline) falls back to system fonts.
        const fonts = (await Promise.all((manifest.fonts || []).map(async (font) => { try { return { family: font.family, weight: font.weight || 'normal', style: font.style || 'normal', buffer: await fetchBuffer(new URL(font.url, location.origin).href) }; } catch (_) { return null; } }))).filter(Boolean);
        let iconCss = '';
        // The kit's own icon stylesheet (its @font-face rules are dropped: the font arrives as bytes with the others).
        // A copy in the browser's cache that a script may not read is possible while an older kit.json still names an
        // outside address: the second try goes around the cache.
        const iconText = async (cache) => (await (async () => { const response = await fetch(manifest.iconCss, { credentials: 'omit', cache: cache || 'default' }); if (!response.ok) throw new Error(String(response.status)); return response.text(); })()).replace(/@font-face\s*\{[^}]*\}/g, '');
        try { iconCss = manifest.iconCss ? await iconText().catch(() => iconText('reload')) : ''; } catch (_) { iconCss = ''; }
        const complete = fonts.length === (manifest.fonts || []).length && (!manifest.iconCss || !!iconCss);
        return { id, shell, css, js, iconCss, fonts, complete };
      })();
      loading.catch(() => kits.delete(id));
      // A kit that missed a font or its icons serves the frames already waiting on it, and is fetched again for the next one.
      loading.then((kit) => { if (!kit.complete && kits.get(id) === loading) kits.delete(id); }).catch(() => {});
      kits.set(id, loading);
    }
    return kits.get(id);
  }

  // --- The content host (docs/architecture/app-studio.md, "The content host"). `origin` is the session's `frame_origin`.
  const hostDown = new Map();
  root.addEventListener('online', () => hostDown.clear());
  /** Where to load a kit version's shell from, or '' to use the page's own copy: the setting is off or not a bare origin of another site, the page is offline, or that host just failed. */
  function frameAddress(origin, kitId) {
    const value = clean(origin);
    if (!value || navigator.onLine === false) return '';
    let url;
    try { url = new URL(value); } catch (_) { return ''; }
    // Never this page's own site (the point is a separate one), and never plain http from a page that is not.
    if (url.origin !== value || url.origin === location.origin || !(url.protocol === 'https:' || (url.protocol === 'http:' && location.protocol === 'http:'))) return '';
    if ((hostDown.get(url.origin) || 0) > Date.now()) return '';
    return `${url.origin}/frame/v${kitId}/shell.html`;
  }

  // --- Development versions a builder opened in place (kept for the browser tab, so a project window's own page knows too).
  function developmentIds() { try { return JSON.parse(sessionStorage.getItem(DEV_KEY) || '[]').filter((id) => /^capp_[a-z0-9]{12}$/.test(id)); } catch (_) { return []; } }
  function setDevelopment(appId, on) {
    const ids = new Set(developmentIds());
    if (on) ids.add(appId); else ids.delete(appId);
    try { sessionStorage.setItem(DEV_KEY, JSON.stringify([...ids])); } catch (_) { /* private mode: the choice lasts for this page */ }
    void registerApps();
  }

  function themeNow() {
    const computed = getComputedStyle(document.documentElement);
    const read = (name) => clean(computed.getPropertyValue(name));
    return { primary: read('--primary'), primaryRgb: read('--primary-rgb'), primaryDark: read('--primary-dark'), primaryReadable: read('--primary-readable') || read('--primary'), onPrimary: read('--on-primary'), secondary: read('--secondary') };
  }
  const deviceNow = () => ({ type: root.matchMedia?.('(max-width: 820px)')?.matches ? 'mobile' : 'desktop' });
  const base64Url = (value) => { const bytes = new TextEncoder().encode(value); let binary = ''; for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000)); return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  function failure(error) {
    const data = error?.data || {};
    if (error?.status === 503 && data.error === 'offline_unavailable') return { code: 'offline', message: text('needs_connection', 'This needs a connection.'), status: 503 };
    if (!error?.status && (error instanceof TypeError || !navigator.onLine)) return { code: 'offline', message: text('needs_connection', 'This needs a connection.'), status: 0 };
    return { code: clean(data.error) || 'error', message: clean(data.message || error?.message) || text('request_failed', 'The request failed.'), status: error?.status || 0, details: data.details ?? null };
  }

  const READS = new Set(['data.read', 'data.list', 'data.select', 'storage.get', 'storage.list']);
  const WRITES = new Set(['actions.invoke', 'storage.set', 'storage.delete']);
  const mounted = new Set();

  /**
   * Run one place of an app in `container`.
   * options: { appId, surface: 'portal_tab'|'project_view'|'contact_view'|'tray', channel: 'published'|'development', projectId, contactId,
   *            params, banner, onLog(entry), onState(state), onBadge(count), onClose() }
   * Returns { destroy, reload, setActive, frame() }.
   */
  function mount(container, options = {}) {
    const appId = clean(options.appId), surface = clean(options.surface) || 'portal_tab';
    let channel = options.channel === 'development' ? 'development' : 'published';
    const state = { destroyed: false, frame: null, port: null, session: null, started: false, generation: 0, inFlight: 0, queue: [], timer: 0, hostTimer: 0, blobs: [], active: true, unsubscribe: null };
    container.classList.add('fm-app-host');
    container.dataset.surface = surface;
    const bar = document.createElement('div'); bar.className = 'fm-app-host-bar'; bar.hidden = true;
    const note = document.createElement('div'); note.className = 'fm-app-host-note';
    const update = document.createElement('div'); update.className = 'fm-app-host-update'; update.hidden = true;
    // The host never sets how the container itself is displayed (a portal tab panel is shown and hidden by the portal's
    // own rules, which a display set here would fight): everything lives in a box inside it.
    const box = document.createElement('div'); box.className = 'fm-app-host-box';
    box.replaceChildren(bar, note, update);
    container.replaceChildren(box);
    const setState = (value, detail) => { try { options.onState?.(value, detail); } catch (_) {} };

    function showNote(kind, title, body, action) {
      note.hidden = false;
      note.replaceChildren();
      if (kind === 'loading') { const spin = document.createElement('i'); spin.className = 'fm-app-host-spin'; note.append(spin); return; }
      const heading = document.createElement('strong'); heading.textContent = title; note.append(heading);
      if (body) { const block = document.createElement(body.includes('\n') ? 'pre' : 'span'); block.textContent = body; note.append(block); }
      if (action) { const button = document.createElement('button'); button.type = 'button'; button.textContent = action.label; button.addEventListener('click', action.run); note.append(button); }
    }
    function showBar() {
      if (channel !== 'development' || options.banner === false) { bar.hidden = true; return; }
      bar.hidden = false;
      bar.replaceChildren();
      const label = document.createElement('span');
      const icon = document.createElement('i'); icon.className = 'fas fa-code-branch'; icon.setAttribute('aria-hidden', 'true');
      label.append(icon, text('development_version', 'Development version. It updates as the app is changed, and only people who build apps can see it.'));
      const exit = document.createElement('button'); exit.type = 'button'; exit.textContent = text('show_published', 'Show the published version');
      exit.addEventListener('click', () => setDevelopment(appId, false));
      bar.append(label, exit);
    }
    function releaseFrame() {
      clearTimeout(state.timer);
      clearTimeout(state.hostTimer);
      state.generation += 1;
      try { state.port?.close(); } catch (_) {}
      state.port = null;
      state.frame?.remove();
      state.frame = null;
      state.started = false;
      state.queue.length = 0;
      state.blobs.length = 0;
    }
    function contextFor() {
      const session = state.session || {};
      return { surface, channel, app: { ...(session.app || {}), version: session.version || 0 }, viewer: session.viewer || {}, organization: session.organization || {},
        project: clean(options.projectId) ? { id: clean(options.projectId) } : null, contact: clean(options.contactId) ? { id: clean(options.contactId) } : null,
        device: deviceNow(), theme: themeNow(), locale: clean(document.documentElement.lang) || navigator.language || 'en', operations: session.operations || [], permissions: session.permissions || {},
        online: navigator.onLine, params: options.params || {} };
    }
    const send = (message, transfer) => { try { state.port?.postMessage(message, transfer || []); } catch (_) {} };
    const event = (name, detail) => send({ t: 'event', name, detail });

    async function request(op, args) {
      const size = JSON.stringify(args ?? null).length;
      if (size > MAX_ARGS_BYTES) throw { data: { error: 'request_too_large', message: 'That request is too large.' }, status: 413 };
      if (READS.has(op)) {
        const query = base64Url(JSON.stringify({ op, ...(args || {}) }));
        if (query.length > MAX_QUERY_CHARS) throw { data: { error: 'request_too_large', message: 'That read has too many conditions. Ask for less at once.' }, status: 413 };
        return (await api(`/runtime/${appId}/read?channel=${channel}&q=${query}`)).result;
      }
      if (WRITES.has(op)) return (await api(`/runtime/${appId}/write`, { method: 'POST', body: { channel, request: { op, ...(args || {}) } } })).result;
      return page(op, args || {});
    }
    // What belongs to this page rather than the server. Each takes plain values and never markup.
    async function page(op, args) {
      const UI = root.PlatformUI;
      if (op === 'ui.toast') { UI?.showToast?.(clean(args.title) || clean(state.session?.app?.title), clean(args.message).slice(0, 400), ['success', 'error', 'warning', 'info'].includes(args.tone) ? args.tone : 'info'); return true; }
      if (op === 'ui.alert') { await UI?.alert?.(clean(args.message).slice(0, 2000), { title: clean(args.title).slice(0, 120) || clean(state.session?.app?.title) }); return true; }
      if (op === 'ui.confirm') return !!(await UI?.confirm?.(clean(args.message).slice(0, 2000), { title: clean(args.title).slice(0, 120) || clean(state.session?.app?.title), ...(clean(args.okLabel) ? { okLabel: clean(args.okLabel).slice(0, 40) } : {}), danger: args.danger === true }));
      if (op === 'ui.prompt') return (await UI?.prompt?.(clean(args.message).slice(0, 2000), clean(args.value).slice(0, 2000), { title: clean(args.title).slice(0, 120) || clean(state.session?.app?.title) })) ?? null;
      if (op === 'ui.openProject') {
        const id = clean(args.projectId);
        if (!id || !Portal.modules?.request?.openProject) throw { data: { error: 'unavailable', message: 'Projects cannot be opened from here.' } };
        await Portal.modules.request.openProject({ id }, clean(args.tab) ? { tab: clean(args.tab) } : {});
        return true;
      }
      if (op === 'ui.openContact') {
        const id = clean(args.contactId);
        if (!id || !Portal.modules?.contacts?.open) throw { data: { error: 'unavailable', message: 'Contacts cannot be opened from here.' } };
        await Portal.modules.contacts.open({ id });
        return true;
      }
      if (op === 'ui.setBadge') { options.onBadge?.(Math.max(0, Math.min(999, Math.round(Number(args.count) || 0)))); return true; }
      if (op === 'ui.close') { options.onClose?.(); return true; }
      if (op === 'media.url') {
        if (!state.session?.media) throw { data: { error: 'app_media_undeclared', message: 'This app has not declared "media": true in app.json.' }, status: 403 };
        const id = clean(args.mediaId), variant = ['thumbnail', 'preview', 'original'].includes(args.variant) ? args.variant : 'thumbnail';
        if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(id)) throw { data: { error: 'bad_request', message: 'That picture id is not valid.' }, status: 400 };
        const response = await fetch(root.PlatformAPI.media.fileUrl(orgId(), id, variant), { credentials: 'include' });
        if (!response.ok) throw { data: { error: response.status === 403 ? 'denied' : 'not_found', message: 'That picture is not available.' }, status: response.status };
        const blob = await response.blob();
        if (!/^image\//.test(blob.type) || blob.size > 12000000) throw { data: { error: 'unsupported', message: 'Only pictures can be shown.' }, status: 415 };
        return { blob };
      }
      throw { data: { error: 'unknown_operation', message: `The app kit does not know "${op}".` }, status: 400 };
    }
    function pump(generation) {
      while (state.inFlight < MAX_IN_FLIGHT && state.queue.length) {
        const item = state.queue.shift();
        state.inFlight += 1;
        request(item.op, item.args).then((value) => { if (generation === state.generation) send({ t: 'result', id: item.id, ok: true, value }); },
          (error) => { if (generation === state.generation) send({ t: 'result', id: item.id, ok: false, error: failure(error) }); })
          .finally(() => { state.inFlight -= 1; pump(state.generation); });
      }
    }
    function onMessage(generation, message) {
      if (generation !== state.generation || state.destroyed) return;
      const data = message.data || {};
      if (data.t === 'call') {
        const op = clean(data.op);
        if (typeof data.id !== 'number' || !op) return;
        if (state.queue.length >= MAX_QUEUED) { send({ t: 'result', id: data.id, ok: false, error: { code: 'busy', message: 'This app is asking for too much at once.', status: 429 } }); return; }
        state.queue.push({ id: data.id, op, args: data.args });
        pump(generation);
      } else if (data.t === 'started') {
        clearTimeout(state.timer);
        state.started = true;
        note.hidden = true;
        setState(data.failed ? 'failed' : 'running', { session: state.session });
      } else if (data.t === 'fatal') {
        clearTimeout(state.timer);
        showNote('error', text('could_not_start', 'This app could not start.'), channel === 'development' ? clean(data.message) : '', { label: text('try_again', 'Try again'), run: () => void start() });
        setState('failed', { message: clean(data.message) });
      } else if (data.t === 'log') {
        const entry = { level: ['error', 'warning', 'info'].includes(data.level) ? data.level : 'info', message: clean(data.message).slice(0, 2000), stack: clean(data.stack).slice(0, 4000), line: Number(data.line) || 0, column: Number(data.column) || 0, at: Date.now(), surface };
        try { options.onLog?.(entry); } catch (_) {}
        if (channel === 'development') reportConsole(appId, entry);
      }
    }

    async function start() {
      if (state.destroyed) return;
      releaseFrame();
      const generation = state.generation;
      update.hidden = true;
      showBar();
      showNote('loading');
      setState('loading');
      try {
        const session = (await api(`/runtime/${appId}/session?channel=${channel}`)).session;
        if (generation !== state.generation) return;
        state.session = session;
        if (!session.built) {
          const lines = (session.diagnostics || []).filter((item) => item.severity === 'error').slice(0, 12).map((item) => `${item.file}${item.line ? ':' + item.line : ''}  ${item.message}`).join('\n');
          showNote('error', text('does_not_build', 'This app does not build yet.'), lines);
          setState('unbuilt', { diagnostics: session.diagnostics || [] });
          return;
        }
        const [{ bundle }, kit] = await Promise.all([api(`/runtime/${appId}/bundle?channel=${channel}&hash=${encodeURIComponent(session.bundle_hash)}`, { cache: 'default' }), loadKit(session.kit)]);
        if (generation !== state.generation) return;
        const entry = bundle.entries?.[surface];
        if (!entry) { showNote('error', text('not_here', 'This app has nothing to show here.'), ''); setState('failed'); return; }
        // One frame, from `address` on the content host or, with none, from the page's own copy of the shell.
        const open = (address) => {
          const frame = document.createElement('iframe');
          // No allow-same-origin: the frame has no origin, so no cookies, no storage and no reach into this page.
          // That holds wherever its document came from, so nothing here depends on the content host being a different site.
          frame.setAttribute('sandbox', SANDBOX);
          frame.setAttribute('referrerpolicy', 'no-referrer');
          frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; usb 'none'; clipboard-read 'none'; display-capture 'none'");
          // An accessible name, not a title: the portal turns titles into hover tooltips.
          frame.setAttribute('aria-label', clean(session.app?.title) || 'App');
          frame.dataset.fmApp = appId;
          frame.dataset.fmFrame = address ? 'host' : 'inline';
          let booted = false;
          // The content host did not answer with the shell (unreachable, blocked, an error page, a hung connection):
          // this app runs from the page's own copy instead, and so do the next ones for a while.
          const inline = () => {
            if (generation !== state.generation || state.frame !== frame || booted) return;
            hostDown.set(new URL(address).origin, Date.now() + HOST_RETRY_MS);
            try { state.port?.close(); } catch (_) {}
            state.port = null;
            frame.remove();
            open('');
          };
          frame.addEventListener('load', () => {
            if (generation !== state.generation || state.frame !== frame || state.port) return;
            const pipe = new MessageChannel();
            state.port = pipe.port1;
            pipe.port1.onmessage = (message) => {
              if (generation !== state.generation || state.frame !== frame) return;
              if (!booted) {
                if (message.data?.t !== 'ready') return;
                booted = true;
                clearTimeout(state.hostTimer);
                const fonts = kit.fonts.map((font) => ({ ...font, buffer: font.buffer.slice(0) }));
                send({ t: 'boot', kitCss: kit.css, kitJs: kit.js, iconCss: kit.iconCss, appCss: bundle.css, appJs: bundle.js, assets: bundle.assets || {}, entry, fonts, context: contextFor() }, fonts.map((font) => font.buffer));
                return;
              }
              onMessage(generation, message);
            };
            // A sandboxed frame has no origin to address, from either source, so this goes to whatever document the
            // frame holds: all it carries is one end of a new channel. Nothing is sent on that channel until the
            // shell answers `ready` on it, and nothing arriving any other way is ever read.
            frame.contentWindow.postMessage({ fm: 'init' }, '*', [pipe.port2]);
            if (address) { clearTimeout(state.hostTimer); state.hostTimer = setTimeout(inline, HOST_READY_MS); }
          }, { once: true });
          state.frame = frame;
          if (address) { frame.src = address; state.hostTimer = setTimeout(inline, HOST_LOAD_MS); } else frame.srcdoc = kit.shell;
          box.insertBefore(frame, note);
        };
        open(frameAddress(session.frame_origin, kit.id));
        state.timer = setTimeout(() => {
          if (generation !== state.generation || state.started) return;
          showNote('error', text('slow_start', 'This app is taking too long to start.'), '', { label: text('try_again', 'Try again'), run: () => void start() });
          setState('failed', { message: 'timeout' });
        }, START_TIMEOUT_MS);
      } catch (error) {
        if (generation !== state.generation) return;
        const problem = failure(error);
        const denied = problem.code === 'app_access_denied' || problem.code === 'app_not_published';
        showNote('error', problem.code === 'offline' ? text('offline_title', 'You are offline') : denied ? text('not_available', 'This app is not available.') : text('could_not_load', 'This app could not load.'),
          denied ? '' : problem.code === 'offline' ? text('offline_body', 'Open this app once while connected and it will be here next time.') : problem.message, { label: text('try_again', 'Try again'), run: () => void start() });
        setState('failed', problem);
      }
    }

    // Live refresh (docs/architecture/app-studio.md): a development frame follows the files; a published one offers the new version.
    let reloadTimer = 0;
    function onLive(message) {
      if (state.destroyed) return;
      const topic = clean(message?.topic);
      if (topic.endsWith('.head') && channel === 'development') { clearTimeout(reloadTimer); reloadTimer = setTimeout(() => void start(), 180); }
      if (topic.endsWith('.published') && channel === 'published') {
        const version = Number(message?.payload?.version) || 0;
        if (version && version !== state.session?.version) {
          update.hidden = false;
          update.replaceChildren();
          const label = document.createElement('span'); label.textContent = text('update_ready', 'A new version is ready');
          const button = document.createElement('button'); button.type = 'button'; button.textContent = text('refresh', 'Refresh'); button.addEventListener('click', () => void start());
          update.append(label, button);
        }
      }
    }
    try { state.unsubscribe = root.PlatformRealtime?.subscribe?.(orgId(), `app-studio.app.${appId}.`, onLive) || null; } catch (_) { state.unsubscribe = null; }
    const onTheme = () => event('context', { theme: themeNow() });
    const onOnline = () => event('context', { online: navigator.onLine });
    let lastDevice = deviceNow().type;
    const onResize = () => { const next = deviceNow(); if (next.type !== lastDevice) { lastDevice = next.type; event('context', { device: next }); } };
    root.addEventListener('fm:theme:updated', onTheme);
    root.addEventListener('online', onOnline);
    root.addEventListener('offline', onOnline);
    root.addEventListener('resize', onResize);

    const handle = {
      destroy() {
        if (state.destroyed) return;
        state.destroyed = true;
        clearTimeout(reloadTimer);
        releaseFrame();
        try { state.unsubscribe?.(); } catch (_) {}
        root.removeEventListener('fm:theme:updated', onTheme);
        root.removeEventListener('online', onOnline);
        root.removeEventListener('offline', onOnline);
        root.removeEventListener('resize', onResize);
        mounted.delete(handle);
        container.classList.remove('fm-app-host');
        container.replaceChildren();
      },
      reload: () => start(),
      setChannel(next) { const value = next === 'development' ? 'development' : 'published'; if (value !== channel) { channel = value; void start(); } },
      setActive(active) { state.active = active !== false; event('visible', { visible: state.active }); },
      frame: () => state.frame,
      get appId() { return appId; },
      get session() { return state.session; }
    };
    mounted.add(handle);
    void start();
    return handle;
  }

  // --- A development frame's errors go to the person building (and the assistant); a few at a time.
  const consoleQueue = new Map();
  let consoleTimer = 0;
  function reportConsole(appId, entry) {
    const list = consoleQueue.get(appId) || [];
    if (list.length < 20) list.push(entry);
    consoleQueue.set(appId, list);
    consoleTimer ||= setTimeout(() => {
      consoleTimer = 0;
      for (const [id, entries] of consoleQueue) api(`/apps/${id}/console`, { method: 'POST', body: { entries } }).catch(() => null);
      consoleQueue.clear();
    }, 600);
  }

  // --- Putting the organization's apps where its people find them: the apps menu and left column, project and contact windows, the top bar.
  const registered = new Map();
  const runtime = () => root.FirstMateEmbeddableApps;
  const visibleHere = (id) => runtime()?.appVisibleHere?.(id) !== false;

  function registerTab(app, surface) {
    const tabId = `custom_${app.id}`;
    const definition = {
      id: surface.id, package: 'custom-app', title: surface.title, label: surface.title, icon: surface.icon, order: 900, kind: 'portal_tab', portalTabId: tabId, surfaces: ['portal_tab'], regions: ['main'],
      placement: 'more', placementWithoutAppsMenu: 'sidebar', fullBleed: true, visible: true, access: { capability: 'apps.studio' },
      statusPills: [{ id: 'custom', label: text('custom_pill', 'Custom'), tone: 'custom' }],
      route: { parent: 'portal', params: { tab: { default: tabId, history: 'push' } } },
      mount(context = {}) {
        const panel = context.roots?.main || context.root;
        return mount(panel, { appId: app.id, surface: 'portal_tab', channel: app.channel, params: context.params || {} });
      }
    };
    runtime().registerManifest(definition);
    runtime().registerApp(definition);
    root.FirstMateAppsManifest?.apps?.push({ ...definition });
    return () => { try { Portal.apps?.unregisterPortalApp?.(tabId); } catch (_) {} runtime().unregisterApp?.(surface.id); };
  }
  function registerProjectView(app, surface) {
    const definition = {
      id: surface.id, package: 'custom-app', title: surface.title, label: surface.title, icon: surface.icon, order: 900, kind: 'project_modal_app', surfaces: ['project_modal'], requiresContext: ['project'],
      projectModalTabId: `custom_${app.id}`, visible: true, access: { capability: 'apps.studio' },
      mount(context = {}) {
        const panel = context.roots?.main || context.panelRoot || context.root;
        return mount(panel, { appId: app.id, surface: 'project_view', channel: app.channel, projectId: clean(context.projectId || context.project?.id || context.entityId) });
      }
    };
    runtime().registerManifest(definition);
    runtime().registerApp(definition);
    return () => runtime().unregisterApp?.(surface.id);
  }
  function registerContactView(app, surface) {
    const id = `custom_${app.id}`;
    const definition = { id, label: surface.title, icon: surface.icon, available: () => visibleHere(surface.id),
      mount: (node, context) => mount(node, { appId: app.id, surface: 'contact_view', channel: app.channel, contactId: clean(context?.contactId || context?.contact?.id) }) };
    if (Portal.modules?.contacts?.registerView) Portal.modules.contacts.registerView(definition);
    else (Portal.contactViewQueue = Portal.contactViewQueue || []).push(definition);
    return () => { Portal.modules?.contacts?.unregisterView?.(id); if (Portal.contactViewQueue) Portal.contactViewQueue = Portal.contactViewQueue.filter((entry) => entry.id !== id); };
  }
  function registerTray(app, surface) {
    const slotId = `fmCustomTraySlot_${app.id}`, moreId = `fmCustomTrayMore_${app.id}`, trayId = `fmCustomTray_${app.id}`;
    let shell = null, win = null, handle = null, visible = false, sheet = null, body = null, lastButton = null, count = 0;
    const allowed = () => !!orgId() && visibleHere(surface.id) && (Portal.topbar?.isEnabled || Portal.topbar?.isVisible)?.() !== false;
    const buttons = () => document.querySelectorAll(`#${slotId} button, #${moreId}`);
    const phone = () => typeof Portal.topbar?.phoneSheet === 'function' && Portal.topbar.isPhone?.() === true;
    function setVisible(value) {
      visible = value;
      win?.setVisible(value);
      buttons().forEach((button) => button.setAttribute('aria-expanded', String(value)));
      handle?.setActive(value);
    }
    function close() { if (sheet?.isOpen?.()) { sheet.close(); return; } setVisible(false); lastButton?.focus?.({ preventScroll: true }); }
    function paintCount() {
      document.querySelectorAll(`#${slotId} .fm-custom-tray-count, #${moreId} .ptb-more-count`).forEach((node) => { node.hidden = !count; node.textContent = count > 99 ? '99+' : String(count); });
    }
    function build() {
      if (shell) return true;
      if (!root.FirstMateWindows?.attach || !root.FirstMateWindowShell?.trayWindow) return false;
      const host = document.querySelector('main.main') || document.querySelector('.main') || document.body;
      shell = document.createElement('aside'); shell.id = trayId; shell.className = 'fm-custom-tray'; shell.setAttribute('aria-label', surface.title); shell.hidden = true;
      const header = document.createElement('header'), title = document.createElement('div');
      body = document.createElement('div'); body.className = 'fm-custom-tray-body';
      const icon = document.createElement('i'); icon.className = `fas ${surface.icon || 'fa-cube'}`; icon.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span'); label.textContent = surface.title;
      title.className = 'fm-window-minimized-identity'; title.tabIndex = 0; title.append(icon, label);
      header.append(title); shell.append(header, body); host.append(shell);
      const tray = root.FirstMateWindowShell.trayWindow({ element: shell, header, title, body, label: surface.title, tabs: [{ id: 'app', label: surface.title, element: body }] });
      const width = Math.max(280, Math.min(720, Number(surface.width) || 380));
      win = root.FirstMateWindows.attach({ element: shell, header, title, body: tray.body, host, contentTarget: host.querySelector(':scope > #mainPanels'), name: `custom-tray-${app.id}`, label: surface.title, mode: 'docked', resetOnHide: true,
        width, height: 600, minWidth: 280, minHeight: 300, dockWidth: width, mobileFullDock: true, topInset: () => document.getElementById('platformTopbar')?.offsetHeight || 0, onClose: close });
      handle = mount(body, { appId: app.id, surface: 'tray', channel: app.channel, onBadge: (value) => { count = value; paintCount(); }, onClose: close });
      return true;
    }
    function toggle(eventObject) {
      if (!allowed()) return;
      lastButton = eventObject?.currentTarget || null;
      document.getElementById('mobilePlatformMoreMenu')?.classList.remove('visible');
      if (visible) { close(); return; }
      if (!build()) return;
      if (phone()) {
        sheet ||= Portal.topbar.phoneSheet({ id: `fmCustomTraySheet_${app.id}`, label: surface.title, onClosing: () => { visible = false; buttons().forEach((button) => button.setAttribute('aria-expanded', 'false')); handle?.setActive(false); }, onClosed: () => { if (shell && body && body.parentNode !== shell) shell.append(body); } });
        if (sheet?.body) { sheet.body.append(body); visible = true; sheet.open(); handle?.setActive(true); return; }
      }
      if (win.state?.mode === 'minimized') win.restore();
      setVisible(true);
    }
    function install() {
      const anchor = document.getElementById('platformTodoSlot') || document.getElementById('platformPhoneSlot') || document.getElementById('platformAssistantSlot');
      if (!document.getElementById(slotId) && anchor) {
        const slot = document.createElement('div'); slot.id = slotId; slot.className = 'fm-custom-tray-slot'; slot.hidden = true;
        const button = document.createElement('button'); button.type = 'button'; button.className = 'ptb-bell'; button.dataset.fmTooltip = surface.title; button.setAttribute('aria-label', surface.title); button.setAttribute('aria-controls', trayId); button.setAttribute('aria-expanded', 'false');
        const icon = document.createElement('i'); icon.className = `fas ${surface.icon || 'fa-cube'}`; icon.setAttribute('aria-hidden', 'true');
        const badge = document.createElement('b'); badge.className = 'fm-custom-tray-count'; badge.hidden = true;
        button.append(icon, badge); button.addEventListener('click', toggle); slot.append(button); anchor.before(slot);
      }
      const more = document.getElementById('mobilePlatformMoreMenu');
      if (more && !document.getElementById(moreId)) {
        const button = document.createElement('button'); button.type = 'button'; button.id = moreId; button.className = 'ptb-more-item'; button.setAttribute('aria-controls', trayId); button.setAttribute('aria-expanded', 'false');
        const icon = document.createElement('i'); icon.className = `fas ${surface.icon || 'fa-cube'}`; icon.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span'); label.textContent = surface.title;
        const badge = document.createElement('b'); badge.className = 'ptb-more-count'; badge.hidden = true;
        button.append(icon, label, badge); button.addEventListener('click', toggle); more.prepend(button);
      }
      const on = allowed();
      const slot = document.getElementById(slotId), mobile = document.getElementById(moreId);
      if (slot) slot.hidden = !on;
      if (mobile) mobile.hidden = !on;
      if (!on && visible) setVisible(false);
    }
    const events = ['fm:capabilities:updated', 'fm:platform-topbar-visibility', 'fm:app-entitlements:updated'];
    events.forEach((name) => root.addEventListener(name, install));
    const onKey = (eventObject) => { if (eventObject.key === 'Escape' && visible) close(); };
    document.addEventListener('keydown', onKey);
    install();
    return () => {
      events.forEach((name) => root.removeEventListener(name, install));
      document.removeEventListener('keydown', onKey);
      handle?.destroy(); win?.destroy?.(); shell?.remove();
      document.getElementById(slotId)?.remove(); document.getElementById(moreId)?.remove();
    };
  }

  const REGISTER = { portal_tab: registerTab, project_view: registerProjectView, contact_view: registerContactView, tray: registerTray };
  let registering = null, registeredFor = '';
  const loadedAt = Date.now();
  let landedOn = (() => { try { const tab = new URLSearchParams(location.search).get('tab') || ''; return /^custom_capp_[a-z0-9]{12}$/.test(tab) ? tab : ''; } catch (_) { return ''; } })();
  /** Read the person's apps and add, replace or remove them here. Safe to call again whenever something may have changed. */
  function registerApps() {
    if (registering) return registering;
    // Cleared after the run settles, never inside it: a run that returns before its first await would otherwise
    // clear the slot before it is filled, and every later call would get that finished run back.
    const run = (async () => {
      try {
        if (!orgId() || !root.PlatformAPI?.request || !runtime()?.registerApp) return;
        if (Portal.can && Portal.can('apps.studio') !== true) { for (const entry of registered.values()) try { entry.off(); } catch (_) {} registered.clear(); return; }
        const development = developmentIds();
        const { apps } = await api(`/runtime/apps${development.length ? `?development=${development.join(',')}` : ''}`);
        if (registeredFor && registeredFor !== orgId()) { for (const entry of registered.values()) try { entry.off(); } catch (_) {} registered.clear(); }
        registeredFor = orgId();
        const wanted = new Map();
        for (const app of apps || []) for (const surface of app.surfaces || []) wanted.set(surface.id, { app, surface, key: `${surface.id}|${app.channel || 'published'}|${surface.title}|${surface.icon}|${surface.width || ''}` });
        for (const [id, entry] of [...registered]) if (wanted.get(id)?.key !== entry.key) { try { entry.off(); } catch (_) {} registered.delete(id); }
        let changed = false;
        for (const [id, { app, surface, key }] of wanted) {
          if (registered.has(id) || !REGISTER[surface.kind]) continue;
          try { registered.set(id, { off: REGISTER[surface.kind](app, surface), key }); changed = true; } catch (error) { console.warn(`Custom app ${id} could not be added.`, error); }
        }
        if (changed) { try { Portal.tabs?.renderTabs?.(); } catch (_) {} root.dispatchEvent(new CustomEvent('fm:custom-apps:updated', { detail: { ids: [...registered.keys()] } })); }
        // A link straight to a custom app (or a refresh on one) was read by the portal before the app was here, so it
        // fell back to the home app. Once, and only just after the page loads, go where the address asked.
        if (landedOn && Date.now() - loadedAt < 15000) {
          const wantedTab = landedOn; landedOn = '';
          const here = new URLSearchParams(location.search).get('tab');
          if (here !== wantedTab && [...wanted.values()].some(({ app, surface }) => surface.kind === 'portal_tab' && `custom_${app.id}` === wantedTab)) {
            try { if (Portal.navigation?.navigate) Portal.navigation.navigate({ tab: wantedTab }, { source: 'custom-app-link', ownedKeys: ['tab'] }); else Portal.tabs?.activateTab?.(wantedTab); } catch (_) {}
          }
        }
      } catch (_) {
        // Offline with nothing saved, or signed out: there is nothing to add.
      }
    })();
    registering = run;
    run.finally(() => { if (registering === run) registering = null; });
    return run;
  }

  let liveFor = '', stopLive = null;
  function watchPublished() {
    const org = orgId();
    if (!org || liveFor === org || !root.PlatformRealtime?.subscribe) return;
    try { stopLive?.(); } catch (_) {}
    liveFor = org;
    let timer = 0;
    // A publish or take-down changes who has what; the list is asked for again rather than trusted from the event.
    stopLive = root.PlatformRealtime.subscribe(org, 'app-studio.app.', (message) => { if (clean(message?.topic).endsWith('.published')) { clearTimeout(timer); timer = setTimeout(() => void registerApps(), 400); } });
  }
  function boot() { void registerApps(); watchPublished(); }
  ['fm:app-entitlements:updated', 'fm:capabilities:updated', 'fm:app-flags:updated', 'fm:platform-session:updated'].forEach((name) => root.addEventListener(name, boot));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

  root.FirstMateAppHost = { mount, registerApps, loadKit, setDevelopment, developmentIds, mounted: () => [...mounted] };
})();
