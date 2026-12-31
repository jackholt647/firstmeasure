/* libraries/platform-api/platform-api.js
 * Browser client for /v1/platform.
 *
 * Keep all frontend Platform API URL construction and JSON request handling here.
 * UI code should call PlatformAPI directly or use thin local wrappers that delegate here.
 */
(function(){
  const root = window;
  // Every platform surface shares the same picker, including dynamically mounted apps.
  if (typeof document !== 'undefined' && document.head && document.createElement && !root.FirstMateColorPicker && !document.querySelector('script[data-fm-color-picker]')) {
    const picker = document.createElement('script');
    const source = document.currentScript?.src || new URL('/libraries/platform-api/platform-api.js', location.href).href;
    picker.src = new URL('../color-picker/firstmate-color-picker.js?v=20261101-prod-sync', source).href;
    picker.dataset.fmColorPicker = 'true';
    document.head.appendChild(picker);
  }
  // Session replay: the loader asks whether it is on for this organization and only then loads the recorder (docs/architecture/session-replay.md).
  if (typeof document !== 'undefined' && document.head && document.createElement && !root.FMReplay && !document.querySelector('script[data-fm-session-replay]')) {
    const replay = document.createElement('script');
    const source = document.currentScript?.src || new URL('/libraries/platform-api/platform-api.js', location.href).href;
    replay.src = new URL('../session-replay/session-replay-loader.js?v=20261023-1', source).href;
    replay.async = true;
    replay.dataset.fmSessionReplay = 'true';
    document.head.appendChild(replay);
  }
  // Edit mode's registry (docs/architecture/edit-mode.md): slots and flows register with it on every page. Until the
  // small registry file loads, a stub keeps their handles and the registry adopts them.
  if (typeof document !== 'undefined' && document.head && document.createElement && !root.FirstMateEditables) {
    const pending = [], listeners = [];
    root.FirstMateEditables = {
      pending, listeners, active: false,
      register(el, def){ const early = { el, def, changed(){}, unregister(){ early.gone = true; } }; pending.push(early); return early; },
      list(){ return []; }, on(type, fn){ listeners.push([type, fn]); return () => {}; }, draftFor(){ return null; },
      enter(){ return Promise.resolve(false); }, exit(){}, toggle(){}
    };
    const editables = document.createElement('script');
    const source = document.currentScript?.src || new URL('/libraries/platform-api/platform-api.js', location.href).href;
    editables.src = new URL('../edit-mode/registry.js?v=20261129-1', source).href;
    editables.async = true;
    document.head.appendChild(editables);
  }
  // Whether anyone is looking at this document (GP-441). It is not when its tab is hidden, when the window that holds
  // it says so (the spare project frame, a minimized window, one behind another: the frame's data-fm-unseen, set by
  // window-manager/project-windows.js, or an unseen parent document), or when a project window covers all of it
  // (cover()). Every document shares the one main thread, so pollers run on every(): paused while unseen, and run once
  // when seen again if a tick was missed. `fm:attention` { seen } says when it changes.
  if (typeof document !== 'undefined' && !root.PlatformAttention) {
    const listeners = new Set(), covers = new Set();
    let embeddedUnseen = false;
    const readEmbedded = () => {
      try {
        if (root.parent === root) return false;
        if (root.frameElement?.dataset?.fmUnseen === 'true') return true;
        return root.parent.PlatformAttention?.embeddedUnseen === true;
      } catch (_) { return false; }
    };
    const isSeen = () => !document.hidden && !embeddedUnseen && !covers.size;
    let seen = false;
    const update = () => {
      const wasEmbedded = embeddedUnseen;
      embeddedUnseen = readEmbedded();
      const now = isSeen();
      // Frames inside this one (project panes) follow it; a cover over this page leaves them alone.
      if (wasEmbedded !== embeddedUnseen) {
        for (const frame of document.querySelectorAll('iframe')) { try { frame.contentWindow?.PlatformAttention?.update(); } catch (_) {} }
      }
      if (now === seen) return;
      seen = now;
      for (const listener of [...listeners]) { try { listener(now); } catch (error) { console.warn('[attention]', error); } }
      try { root.dispatchEvent(new CustomEvent('fm:attention', { detail: { seen: now } })); } catch (_) {}
    };
    const on = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
    const idle = (callback, timeout) => typeof root.requestIdleCallback === 'function' ? root.requestIdleCallback(callback, { timeout }) : setTimeout(callback, 50);
    // every(ms, fn, { unseen, onShow }): fn every ms while seen. While unseen it waits (or runs every `unseen` ms when
    // given); when seen again it runs once, soon after (idle, not in the same burst as every other poller), if a
    // tick was missed, or always with onShow. stop() ends it.
    const every = (ms, fn, options = {}) => {
      const period = Math.max(1000, Number(ms) || 0), slow = Math.max(0, Number(options.unseen) || 0);
      let timer = 0, catchUp = false, stopped = false, last = Date.now();
      const run = () => {
        last = Date.now();
        try { const result = fn(); if (result && typeof result.catch === 'function') result.catch(() => {}); } catch (error) { console.warn('[attention] poll failed', error); }
      };
      const plan = () => {
        clearTimeout(timer); timer = 0;
        if (stopped) return;
        const wait = seen ? period : slow;
        if (!wait) return;
        timer = setTimeout(() => { timer = 0; run(); plan(); }, Math.max(0, last + wait - Date.now()));
      };
      const off = on((now) => {
        if (stopped) return;
        if (now && !catchUp && (options.onShow || Date.now() - last >= period)) {
          catchUp = true;
          idle(() => { catchUp = false; if (!stopped && seen) { run(); plan(); } }, 1500);
        }
        plan();
      });
      plan();
      return { stop(){ stopped = true; clearTimeout(timer); off(); }, now(){ if (!stopped) { run(); plan(); } } };
    };
    root.PlatformAttention = {
      get seen(){ return seen; },
      get embeddedUnseen(){ return embeddedUnseen; },
      on, every, update,
      // cover(key, true) while something that is not this document (a project window) covers all of it.
      cover(key, value){ const had = covers.has(key); if (value) covers.add(key); else covers.delete(key); if (had !== !!value) update(); }
    };
    embeddedUnseen = readEmbedded();
    seen = isSeen();
    document.addEventListener('visibilitychange', update);
  }
  const APP = root.__APP || {};

  const state = {
    baseUrl: '',
    defaultHeaders: {}
  };

  function cleanText(value){
    return String(value ?? '').trim();
  }

  function defaultBaseUrl(){
    if (APP.platformApiBase) return cleanText(APP.platformApiBase).replace(/\/+$/, '');
    const host = cleanText(location.hostname).toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost') return '';
    if (host === '10.0.2.2') return `${location.origin}/v1/platform`;
    return `${location.origin}/v1/platform`;
  }

  function configure(options = {}){
    if (options.baseUrl) state.baseUrl = cleanText(options.baseUrl).replace(/\/+$/, '');
    if (options.headers && typeof options.headers === 'object') {
      state.defaultHeaders = { ...state.defaultHeaders, ...options.headers };
    }
    return api;
  }

  function baseUrl(){
    if (!state.baseUrl) state.baseUrl = defaultBaseUrl();
    return state.baseUrl;
  }

  function url(path = ''){
    const raw = cleanText(path);
    if (/^https?:\/\//i.test(raw)) return raw;
    const base = baseUrl();
    if (!base) return '';
    return `${base}/${raw.replace(/^\/+/, '')}`;
  }

  function jsonBody(body){
    if (body == null || body instanceof FormData || typeof body === 'string') return body;
    return JSON.stringify(body);
  }

  function requestHeaders(options, body){
    const headers = {
      Accept: 'application/json',
      ...state.defaultHeaders,
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    };
    const method = cleanText(options.method || 'GET').toUpperCase();
    const csrf = csrfToken();
    if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method) && !headers['X-Platform-CSRF']) {
      headers['X-Platform-CSRF'] = csrf;
    }
    return headers;
  }

  function cookieValue(name){
    const target = `${encodeURIComponent(name)}=`;
    return document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(target))?.slice(target.length) || '';
  }

  function csrfToken(){
    const sessionName = cleanText(APP.platformSessionCookieName || 'fm_platform_session');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionName)) return '';
    try {
      return decodeURIComponent(cookieValue(sessionName + '_csrf') || '');
    } catch {
      return '';
    }
  }

  // Over the organization's storage (GP-526): a dialog offers more storage (PlatformUI.storageLimit), and the toast a
  // caller shows with the same message is dropped.
  const STORAGE_LIMIT_CODES = new Set(['billing_storage_allowance', 'storage_grace_used']);
  function storageLimitReached(error, code){
    error.code = code;
    error.storageLimit = true;
    root.FirstMateStorageLimitNotice = { message: error.message, at: Date.now() };
    try { root.PlatformUI?.storageLimit?.({ code, message: error.message })?.catch?.(() => {}); } catch (_) {}
  }

  // ---------------------------------------------------------------------------------------------------------
  // Shared reads (docs/architecture/shared-reads.md)
  //
  // Identical GETs that are in the air at the same time are one request: same URL, same headers, same cache and
  // credentials mode. Each caller gets the answer as its own copy (the text is parsed once per caller). Nothing is
  // kept after the answer arrives: a read that starts later asks the server again. A read never shares a request
  // that was sent before a change this page made (any non-GET through this client), so a caller that saves and
  // then reads always gets the server's answer from after its save.
  //
  // A page start asks for many small facts at once, and a list asks for one card per row. `readTogether(paths)` asks
  // for them in one request; while it is in the air a read of one of those paths waits for it and takes its part,
  // and a part nobody waited for answers the next read of that path, once. A part that is missing or late, or a
  // read after a change, is simply read the ordinary way.
  // ---------------------------------------------------------------------------------------------------------
  const READ_INIT_KEYS = new Set(['method', 'headers', 'credentials', 'cache']);
  const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);
  // A file (a PDF, a picture) is shared as its bytes: read as text it would no longer be that file.
  const FILE_TYPE = /^(image|audio|video|font)\/|\/(pdf|zip|octet-stream)\b/i;
  const PRIMED_MS = 15000;          // a part nobody waited for is good for one read within this long
  const READS_WAIT_MS = 8000;       // readers stop waiting for a combined answer after this long
  const READS_MAX_PATHS = 40;
  const reads = { flying: new Map(), primed: new Map(), waves: new Set(), epoch: 0 };
  const readStats = { sent: 0, shared: 0, primed: 0, together: 0, parts: 0, unused: [] };

  function headerPairs(headers){
    const pairs = [];
    if (!headers) return pairs;
    if (typeof Headers !== 'undefined' && headers instanceof Headers) headers.forEach((value, name) => pairs.push([String(name).toLowerCase(), String(value)]));
    else if (Array.isArray(headers)) headers.forEach((pair) => pairs.push([String(pair[0]).toLowerCase(), String(pair[1])]));
    else Object.keys(headers).forEach((name) => pairs.push([name.toLowerCase(), String(headers[name])]));
    return pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  }

  function pageBase(){
    return cleanText(location.href) || cleanText(location.origin);
  }

  /** How to share a read, or null when this request is sent as it is (anything but a plain same-origin GET of /v1/). */
  function readPlan(input, init){
    if (typeof input !== 'string' && !(typeof URL !== 'undefined' && input instanceof URL)) return null;
    const options = init || {};
    for (const name of Object.keys(options)) if (!READ_INIT_KEYS.has(name) && options[name] !== undefined) return null;
    if (cleanText(options.method || 'GET').toUpperCase() !== 'GET') return null;
    if (options.credentials && options.credentials !== 'include' && options.credentials !== 'same-origin') return null;
    let target;
    try { target = new URL(String(input), pageBase()); } catch (_) { return null; }
    if (target.origin !== cleanText(location.origin) || !target.pathname.startsWith('/v1/')) return null;
    const pairs = headerPairs(options.headers);
    if (pairs.some(([name, value]) => name === 'range' || (name === 'accept' && /event-stream/i.test(value)))) return null;
    return {
      href: target.href,
      key: `${options.credentials || ''}|${options.cache || ''}|${target.href}|${JSON.stringify(pairs)}`,
      // A start-up part answers only a read that asks the way the start-up request did: no header but Accept.
      plain: pairs.every(([name, value]) => name === 'accept' && /json|\*\/\*/i.test(value))
    };
  }

  function takePrimed(href){
    const entry = reads.primed.get(href);
    if (!entry) return null;
    reads.primed.delete(href);
    readStats.unused = readStats.unused.filter((item) => item !== href);
    if (entry.epoch !== reads.epoch || Date.now() > entry.until) return null;
    readStats.primed++;
    return entry.answer;
  }

  function fly(input, init, plan){
    const flying = reads.flying.get(plan.key);
    if (flying && flying.epoch === reads.epoch) { readStats.shared++; return flying.promise; }
    const entry = { epoch: reads.epoch, promise: null };
    readStats.sent++;
    entry.promise = fetch(input, init).then(async (res) => {
      const headers = [];
      try { res.headers?.forEach?.((value, name) => headers.push([name, value])); } catch (_) {}
      const answer = { status: res.status, statusText: res.statusText || '', headers };
      if (FILE_TYPE.test(cleanText(res.headers?.get?.('content-type')))) return { ...answer, text: '', bytes: await res.arrayBuffer() };
      return { ...answer, text: await res.text() };
    });
    const done = () => { if (reads.flying.get(plan.key) === entry) reads.flying.delete(plan.key); };
    entry.promise.then(done, done);
    reads.flying.set(plan.key, entry);
    return entry.promise;
  }

  /** Resolves { status, statusText, headers, text } for a read `readPlan` accepted. */
  function sharedRead(input, init, plan){
    if (plan.plain) {
      const ready = takePrimed(plan.href);
      if (ready) return Promise.resolve(ready);
      const wave = reads.waves.size ? [...reads.waves].find((item) => item.epoch === reads.epoch && item.hrefs.has(plan.href)) : null;
      if (wave) {
        wave.waited.add(plan.href);
        return wave.promise.then(() => {
          const part = wave.parts.get(plan.href);
          if (part) { readStats.primed++; return part; }
          return fly(input, init, plan);
        });
      }
    }
    return fly(input, init, plan);
  }

  /** A change is being sent, or has just been answered: reads from here on never share an earlier request. */
  function noteWrite(){
    reads.epoch++;
  }

  /**
   * Asks for the answers to `paths` ('/v1/...' with their query, exactly as the page is about to ask for them) in
   * one request. Call it, then read the paths the ordinary way: each read takes its part. Resolves how many parts
   * arrived; never rejects. At most 40 paths; the server answers only the read routes it lists (platform/reads.ts).
   */
  function readTogether(paths){
    const endpoint = url('/reads');
    const list = [...new Set((Array.isArray(paths) ? paths : []).map((path) => cleanText(path)).filter((path) => path.startsWith('/v1/')))].slice(0, READS_MAX_PATHS);
    if (!endpoint || !list.length || typeof fetch !== 'function') return Promise.resolve(0);
    let origin;
    try { origin = new URL(endpoint, pageBase()); } catch (_) { return Promise.resolve(0); }
    if (origin.origin !== cleanText(location.origin)) return Promise.resolve(0);
    const hrefOf = (path) => { try { return new URL(path, origin).href; } catch (_) { return ''; } };
    const wave = { epoch: reads.epoch, hrefs: new Set(list.map(hrefOf).filter(Boolean)), parts: new Map(), waited: new Set(), promise: null };
    readStats.together++;
    const asked = fetch(`${endpoint}?paths=${encodeURIComponent(JSON.stringify(list))}`, { cache: 'no-store', credentials: 'include', headers: requestHeaders({}, null) })
      .then(async (res) => (res.ok ? JSON.parse(await res.text()) : null))
      .catch(() => null);
    let timer = null;
    const waited = new Promise((resolve) => { timer = setTimeout(() => resolve(null), READS_WAIT_MS); });
    wave.promise = Promise.race([asked, waited]).then((data) => {
      clearTimeout(timer);
      reads.waves.delete(wave);
      if (!data || data.ok !== true || !Array.isArray(data.parts)) return 0;
      const until = Date.now() + PRIMED_MS;
      for (const part of data.parts) {
        const href = hrefOf(cleanText(part?.path));
        const status = Number(part?.status || 0);
        if (!href || !wave.hrefs.has(href) || !status || wave.parts.has(href)) continue;
        const answer = {
          status, statusText: '',
          headers: [['content-type', cleanText(part.type) || 'application/json; charset=utf-8'], ...Object.entries(part.headers && typeof part.headers === 'object' ? part.headers : {}).map(([name, value]) => [name, String(value)])],
          text: typeof part.text === 'string' ? part.text : (part.body === undefined ? '' : JSON.stringify(part.body))
        };
        wave.parts.set(href, answer);
        readStats.parts++;
        // Nobody is waiting for this one: it answers the next read of the path, once, unless a change comes first.
        if (!wave.waited.has(href) && wave.epoch === reads.epoch) { reads.primed.set(href, { answer, epoch: wave.epoch, until }); readStats.unused.push(href); }
      }
      return wave.parts.size;
    });
    reads.waves.add(wave);
    return wave.promise;
  }


  function isWrite(method){
    return !['GET', 'HEAD', 'OPTIONS'].includes(cleanText(method || 'GET').toUpperCase());
  }

  /**
   * `fetch` for the platform's own API: a library that sends its requests itself calls this in place of `fetch`, so
   * its reads are shared and primed like this client's and its changes are seen by `noteWrite`. Anything `readPlan`
   * does not accept goes to `fetch` untouched.
   */
  function sharedFetch(input, init){
    const plan = readPlan(input, init);
    if (!plan) {
      const method = init?.method || (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET');
      if (!isWrite(method)) return fetch(input, init);
      noteWrite();
      const sent = fetch(input, init);
      sent.then(noteWrite, noteWrite);
      return sent;
    }
    return sharedRead(input, init, plan).then((answer) => new Response(NULL_BODY_STATUS.has(answer.status) ? null : answer.bytes || answer.text, {
      status: answer.status, statusText: answer.statusText, headers: answer.headers
    }));
  }

  const bootstrap = {
    /** The portal page's start-up facts in one request. */
    start(paths){ return readTogether(paths); },

    /** What every portal document asks for when it starts (measured with public/v1/scripts/measure-page-start.ts). */
    portalPaths(orgId, branchId){
      const org = enc(orgId);
      if (!org) return [];
      const branch = enc(branchId || 'default');
      const platform = `/v1/platform/organizations/${org}`;
      return [
        '/v1/platform/me',
        '/v1/platform/me/localization',
        '/v1/platform/me/preferences',
        '/v1/platform/statsig/bootstrap',
        `${platform}/capabilities`,
        `${platform}/app-flags`,
        `${platform}/app-groups`,
        `${platform}/slots`,
        `${platform}/credits`,
        `${platform}/attention`,
        `${platform}/branch/${branch}`,
        `${platform}/branch/${branch}/modules`,
        `${platform}/branch/${branch}/terminology`,
        '/v1/config-library/read/tab_promo',
        `/v1/forms/organizations/${org}/staff-forms`,
        `/v1/flows/organizations/${org}/flows/new-menu`
      ];
    },

    /** Counts for this document: requests sent, reads that shared one, reads answered by a start-up part. */
    stats(){ return { ...readStats, unused: readStats.unused.slice() }; }
  };

  /** The same request with how much of it has left (`onProgress(share)`), which fetch does not say. For uploads. */
  function sentWithProgress(address, init, options){
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(init.method || 'POST', address);
      xhr.withCredentials = init.credentials === 'include';
      new Headers(init.headers || {}).forEach((value, name) => xhr.setRequestHeader(name, value));
      xhr.upload.addEventListener('progress', (event) => { if (event.lengthComputable && event.total) options.onProgress(event.loaded / event.total); });
      xhr.addEventListener('load', () => resolve({ status: xhr.status, headers: { get: (name) => xhr.getResponseHeader(name) }, text: async () => xhr.responseText }));
      xhr.addEventListener('error', () => reject(new TypeError('Failed to fetch')));
      xhr.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')));
      if (options.signal?.aborted) { reject(new DOMException('Stopped', 'AbortError')); return; }
      options.signal?.addEventListener('abort', () => xhr.abort(), { once: true });
      xhr.send(init.body);
    });
  }

  async function request(path, options = {}){
    const requestUrl = url(path);
    if (!requestUrl) {
      const error = new Error('Platform API is not configured for this frontend session.');
      error.status = 0;
      error.data = { ok: false, missing: true };
      throw error;
    }
    const body = jsonBody(options.body);
    const init = {
      ...options,
      body,
      cache: options.cache || 'no-store',
      credentials: options.credentials || 'include',
      headers: requestHeaders(options, body)
    };
    // The same request as ever, described without the keys a caller left out, so `readPlan` can tell a plain read.
    const plan = body == null && typeof options.onResponse !== 'function'
      ? readPlan(requestUrl, Object.fromEntries(Object.entries(init).filter(([name, value]) => name !== 'body' && value !== undefined)))
      : null;
    let answer;
    if (plan) {
      answer = await sharedRead(requestUrl, init, plan);
    } else {
      const write = isWrite(options.method);
      if (write) noteWrite();
      let res;
      try { res = typeof options.onProgress === 'function' ? await sentWithProgress(requestUrl, init, options) : await fetch(requestUrl, init); } finally { if (write) noteWrite(); }
      if (typeof options.onResponse === 'function') { try { options.onResponse(res); } catch (_) {} }
      answer = { status: res.status, text: await res.text() };
    }
    const text = answer.text;
    const ok = answer.status >= 200 && answer.status <= 299;
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch(e) {}
    if (!ok || data?.ok === false) {
      // The service worker's answer for a change it cannot queue (docs/architecture/offline.md): plain words, not a code.
      const refusedOffline = answer.status === 503 && data?.error === 'offline_unavailable';
      const fallback = refusedOffline
        ? (window.PlatformLanguage?.text?.('shared', 'offline_change_needs_connection', 'This needs a connection. Nothing was saved.') ?? 'This needs a connection. Nothing was saved.')
        : cleanText(data?.message || data?.error) || `Platform API request failed (${answer.status})`;
      const error = new Error(window.PlatformLanguage?.error?.(data?.code || data?.error, fallback) || fallback);
      error.status = answer.status;
      error.data = data;
      error.responseText = text;
      if (STORAGE_LIMIT_CODES.has(cleanText(data?.error || data?.code))) storageLimitReached(error, cleanText(data?.error || data?.code));
      throw error;
    }
    return data;
  }

  const enc = (value) => encodeURIComponent(cleanText(value));
  const orgPath = (orgId, suffix = '') => `/organizations/${enc(orgId)}${suffix}`;
  const GB_BYTES = 1024 * 1024 * 1024;
  const collectionPath = (orgId, collection, id = '') => {
    const base = orgPath(orgId, `/${enc(collection)}`);
    return id ? `${base}/${enc(id)}` : base;
  };
  const CORE_COLLECTIONS = {
    project: 'projects',
    projects: 'projects',
    customer: 'customers',
    customers: 'customers',
    user: 'users',
    users: 'users',
    branch: 'branch',
    branches: 'branch',
    notification: 'notifications',
    notifications: 'notifications',
    action_item: 'action_items',
    action_items: 'action_items',
    activity: 'activity',
    activities: 'activity',
    user_activity: 'activity',
    customer_portal: 'customer_portals',
    customer_portals: 'customer_portals',
    calendar_event: 'calendar_events',
    calendar_events: 'calendar_events'
  };

  function normalizeCollection(collection){
    const key = cleanText(collection).toLowerCase();
    return CORE_COLLECTIONS[key] || key;
  }

  function ownerTypeForCollection(collection){
    const normalized = normalizeCollection(collection);
    if (normalized === 'projects') return 'project';
    if (normalized === 'customers') return 'customer';
    if (normalized === 'users') return 'user';
    if (normalized === 'branch') return 'branch';
    if (normalized === 'notifications') return 'notification';
    if (normalized === 'action_items') return 'action_item';
    if (normalized === 'activity') return 'activity';
    if (normalized === 'calendar_events') return 'calendar_event';
    return normalized.replace(/s$/, '') || 'document';
  }

  function nowIso(){
    return new Date().toISOString();
  }

  function isNotFound(error){
    return Number(error?.status || 0) === 404;
  }

  // Status 0 counts as "missing" only when this frontend has no Platform API
  // configured (request() marks that with data.missing). A network failure
  // (fetch TypeError, offline, dropped connection) is a real error: callers
  // must not treat a write that never reached the server as saved.
  function isMissingRecord(error){
    const message = cleanText(error?.message || error?.data?.message || error?.data?.error || error?.responseText).toLowerCase();
    return (Number(error?.status || 0) === 0 && error?.data?.missing === true)
      || isNotFound(error)
      || message.includes('requested platform record was not found')
      || message.includes('platform record was not found')
      || message.includes('record was not found');
  }

  function isMissingActionItemsEndpoint(error){
    const status = Number(error?.status || 0);
    const message = cleanText(error?.message || error?.data?.message || error?.data?.error || error?.data?.code || error?.responseText).toLowerCase();
    return isMissingRecord(error)
      || (status === 400 && (
        message.includes('invalid_collection')
        || message.includes('collection must be one of')
        || message.includes('action-items')
        || message.includes('action items')
      ));
  }

  function emptyCollectionResult(collection){
    return {
      ok: true,
      documents: [],
      [normalizeCollection(collection)]: []
    };
  }

  function localModule(moduleId, data = {}, metadata = {}){
    return {
      id: cleanText(moduleId),
      module_id: cleanText(moduleId),
      data: data && typeof data === 'object' ? data : {},
      metadata: metadata && typeof metadata === 'object' ? metadata : {},
      missing: true,
      local: true
    };
  }

  function localDocument(id, data = {}, metadata = {}){
    return {
      id: cleanText(id),
      data: data && typeof data === 'object' ? data : {},
      metadata: metadata && typeof metadata === 'object' ? metadata : {},
      missing: true,
      local: true
    };
  }

  function objectValue(value){
    return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
  }

  function splitFieldPath(field){
    return cleanText(field).split('.').map((part) => part.trim()).filter(Boolean);
  }

  function fieldPathIsNested(field){
    return splitFieldPath(field).length > 1;
  }

  function getByPath(source, field, fallback = undefined){
    const parts = splitFieldPath(field);
    let value = source;
    for (const part of parts) {
      if (!value || typeof value !== 'object') return fallback;
      value = value[part];
    }
    return value === undefined ? fallback : value;
  }

  function setByPath(source, field, value){
    const parts = splitFieldPath(field);
    if (!parts.length) return { ...(source || {}) };
    const rootObj = { ...(source || {}) };
    let target = rootObj;
    parts.slice(0, -1).forEach((part) => {
      target[part] = objectValue(target[part]);
      target = target[part];
    });
    target[parts[parts.length - 1]] = value;
    return rootObj;
  }

  function removeByPath(source, field){
    const parts = splitFieldPath(field);
    if (!parts.length) return { ...(source || {}) };
    const rootObj = { ...(source || {}) };
    let target = rootObj;
    parts.slice(0, -1).forEach((part) => {
      target[part] = objectValue(target[part]);
      target = target[part];
    });
    delete target[parts[parts.length - 1]];
    return rootObj;
  }

  const orgs = {
    create(payload){ return request('/organizations', { method: 'POST', body: payload }); },
    list(){ return request('/organizations'); },
    get(orgId){
      return request(orgPath(orgId)).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, organization: { id: cleanText(orgId), name: APP.userCompany || '', missing: true } };
        throw error;
      });
    },
    portalState(orgId){
      return request(orgPath(orgId, '/portal-state')).catch((error) => {
        if (isMissingRecord(error)) {
          return {
            ok: true,
            organization: { id: cleanText(orgId), name: APP.userCompany || '', missing: true },
            branch: localDocument(APP.userBranchId || 'default'),
            global: localDocument('global'),
            billing: {},
            missing: true
          };
        }
        throw error;
      });
    },
    patch(orgId, data){ return request(orgPath(orgId), { method: 'PATCH', body: data || {} }); },
    getGlobal(orgId){
      return request(orgPath(orgId, '/global')).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, document: localDocument('global'), global: localDocument('global'), missing: true };
        throw error;
      });
    },
    saveGlobal(orgId, data, metadata = {}){
      return request(orgPath(orgId, '/global'), { method: 'PUT', body: { data: data || {}, metadata: metadata || {} } }).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, document: localDocument('global', data || {}, metadata || {}), missing: true };
        throw error;
      });
    },
    patchGlobal(orgId, data){
      return request(orgPath(orgId, '/global'), { method: 'PATCH', body: { data } }).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, document: localDocument('global', data || {}), missing: true };
        throw error;
      });
    }
  };

  const identities = {
    get(identityId){ return request(`/identities/${enc(identityId)}`); },
    patch(identityId, data = {}){ return request(`/identities/${enc(identityId)}`, { method: 'PATCH', body: { data } }); }
  };

  const localization = { get: () => request("/me/localization") };
  const preferences = {
    get(){ return request('/me/preferences'); },
    patch(data = {}){ return request('/me/preferences', { method: 'PATCH', body: data }); }
  };

  // GP-448: the session answer is ~180 KB and several boot steps of one document ask for it (the session sync, the
  // credits read and its refresh). One read is shared while it is pending and for a few seconds after; signing in or
  // out, or `session({ fresh: true })`, reads again.
  const SESSION_REUSE_MS = 10000;
  let sessionRead = null;
  const auth = {
    login(payload = {}){ sessionRead = null; return request('/auth/login', { method: 'POST', body: payload }).finally(() => { sessionRead = null; }); },
    logout(){ sessionRead = null; return request('/auth/logout', { method: 'POST' }).finally(() => { sessionRead = null; }); },
    session(options = {}){
      const reuse = sessionRead && !options.fresh && (sessionRead.pending || Date.now() - sessionRead.at < SESSION_REUSE_MS);
      if (reuse) return sessionRead.promise;
      const entry = { at: Date.now(), pending: true };
      entry.promise = auth.readSession().then((result) => {
        entry.pending = false;
        entry.at = Date.now();
        return result;
      }, (error) => {
        if (sessionRead === entry) sessionRead = null;
        throw error;
      });
      sessionRead = entry;
      return entry.promise;
    },
    readSession(){
      return request('/auth/session').catch((error) => {
        if (isMissingRecord(error)) return { ok: false, authenticated: false, missing: true };
        // No answer at all (no connection): the session read is never kept on the device, but the person's
        // own profile is (GET /me carries the same fields). A page that runs from the device then shows the
        // apps and permissions they last had (docs/architecture/offline.md). Any HTTP answer is still final.
        if (!error?.status && window.PlatformOffline) {
          return request('/me').then((saved) => ({ ...saved, offline: true })).catch(() => { throw error; });
        }
        throw error;
      });
    },
    async me(options = {}){
      const result = await auth.session(options);
      const membership = result?.membership || result?.session?.membership || null;
      const user = result?.user || result?.session?.user || membership?.user || null;
      return {
        ...result,
        membership,
        user,
        identity: result?.identity || result?.session?.identity || null
      };
    },
    resolve(payload = {}){ return request('/auth/resolve', { method: 'POST', body: payload }); },
    register(payload = {}){ sessionRead = null; return request('/auth/register', { method: 'POST', body: payload }).finally(() => { sessionRead = null; }); },
    touchLogin(payload = {}){ sessionRead = null; return request('/auth/touch-login', { method: 'POST', body: payload }).finally(() => { sessionRead = null; }); }
  };

  const credits = {
    // The balance (ordering reports or managing billing).
    get(orgId){
      return request(orgPath(orgId, '/credits')).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, balance: 0, credits_balance: 0, missing: true };
        throw error;
      });
    },
    // The entries behind the balance (managing billing).
    ledger(orgId, options = {}){
      const params = new URLSearchParams();
      const limit = Number(options.limit);
      if (Number.isFinite(limit) && limit > 0) params.set('limit', String(Math.floor(limit)));
      const qs = params.toString();
      return request(orgPath(orgId, `/credits/ledger${qs ? `?${qs}` : ''}`)).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, balance: 0, ledger: [], ledger_count: 0, missing: true };
        throw error;
      });
    },
    charge(orgId, payload = {}){ return request(orgPath(orgId, '/credits/charge'), { method: 'POST', body: payload || {} }); },
    refund(orgId, payload = {}){ return request(orgPath(orgId, '/credits/refund'), { method: 'POST', body: payload || {} }); },
    adjust(orgId, payload = {}){ return request(orgPath(orgId, '/credits/adjust'), { method: 'POST', body: payload || {} }); }
  };

  function normalizeUserDocument(doc = {}){
    const data = doc?.data && typeof doc.data === 'object' ? doc.data : doc;
    const userData = { ...data };
    delete userData.user_type_ids;
    delete userData.user_types;
    delete userData.classification_ids;
    const workforceProfile = data?.workforce_profile && typeof data.workforce_profile === 'object' ? data.workforce_profile : {};
    const orgPermissions = data?.org_permissions && typeof data.org_permissions === 'object' ? data.org_permissions : {};
    const level = orgPermissions.level || data?.org_permission_level || data?.permission_level || data?.role || 'viewer';
    const items = orgPermissions.items || data?.permissions || {};
    const ids = (value) => [...new Set((Array.isArray(value) ? value : []).map((item) => cleanText(item?.id || item)).filter(Boolean))];
    const permissionOverrides = objectValue(data?.permission_overrides || workforceProfile.permission_overrides);
    const appAccessOverrides = objectValue(data?.app_access_overrides || workforceProfile.app_access_overrides);
    return {
      id: doc?.id || data?.id || '',
      ...userData,
      access_role_ids: ids(data?.access_role_ids || workforceProfile.access_role_ids),
      permission_overrides: permissionOverrides,
      app_access_overrides: appAccessOverrides,
      org_permissions: { level, items },
      org_permission_level: level,
      permissions: data?.permissions || {},
      disabled: data?.disabled === true || data?.status === 'disabled'
    };
  }

  const orgUsers = {
    async list(orgId){
      const result = await request(collectionPath(orgId, 'users')).catch((error) => {
        if (isMissingRecord(error)) return emptyCollectionResult('users');
        throw error;
      });
      return {
        ...result,
        users: (Array.isArray(result?.documents) ? result.documents : []).map(normalizeUserDocument)
      };
    },
    async get(orgId, userId){
      const result = await request(collectionPath(orgId, 'users', userId));
      return { ...result, user: normalizeUserDocument(result?.document || {}) };
    },
    create(orgId, user = {}){
      return request(collectionPath(orgId, 'users'), {
        method: 'POST',
        body: user?.data ? user : { data: user || {} }
      });
    },
    resendInvite(orgId, userId){
      return request(orgPath(orgId, `/users/${enc(userId)}/invite`), { method: 'POST', body: {} });
    },
    save(orgId, userId, user = {}, metadata = {}){
      return request(collectionPath(orgId, 'users', userId), {
        method: 'PUT',
        body: {
          data: user || {},
          metadata: { kind: 'organization_user', ...(metadata || {}) }
        }
      });
    },
    patch(orgId, userId, patch = {}, metadata = {}){
      return request(collectionPath(orgId, 'users', userId), {
        method: 'PATCH',
        body: { data: patch || {}, metadata: metadata || {} }
      });
    },
    setDisabled(orgId, userId, disabled){
      return orgUsers.patch(orgId, userId, { status: disabled ? 'disabled' : 'active' }, { source: 'org_users_set_disabled' });
    },
    setPermissions(orgId, userId, role, permissions = {}){
      const level = role || 'viewer';
      return orgUsers.patch(orgId, userId, {
        role: level,
        org_permissions: { level, items: permissions || {} },
        permissions: permissions || {}
      }, { source: 'org_users_set_permissions' });
    },
    // Removing a person archives them (kept for the record, unable to sign in, restorable); an optional reason is kept with them.
    remove(orgId, userId, options = {}){ const reason = String(options.reason || '').trim(); return request(`${collectionPath(orgId, 'users', userId)}${reason ? `?reason=${encodeURIComponent(reason)}` : ''}`, { method: 'DELETE' }); },
    normalize: normalizeUserDocument
  };

  const notifications = {
    initialize(orgId){ return request(orgPath(orgId, '/notification-configuration'), {method:'POST',body:{}}); },
    saveConfiguration(orgId, patch){ return request(orgPath(orgId, '/notification-configuration'), {method:'PATCH',body:patch}); },
    defaults(orgId){ return request(orgPath(orgId, '/notification-defaults')); },
    resetDefaults(orgId, revision){ return request(orgPath(orgId, '/notification-defaults/reset'), {method:'POST',body:{revision}}); },
    saveDefaults(orgId, revision){ return request(orgPath(orgId, '/notification-defaults'), {method:'PUT',body:{revision}}); },
    saveLock(orgId, patch){ return request(orgPath(orgId, '/notification-locks'), {method:'PATCH',body:patch}); },
    addRegistration(orgId, registration){ return request(orgPath(orgId, '/notification-registrations'), {method:'POST',body:registration}); },
    deleteRule(orgId, id, revision){ return request(orgPath(orgId, `/notification-rules/${enc(id)}`), {method:'DELETE',body:{revision}}); },
    removeRegistration(orgId, key){ return request(orgPath(orgId, '/notification-registrations/remove'), {method:'POST',body:{key}}); },
    rules(orgId){ return request(orgPath(orgId, '/notification-rules')); },
    saveRule(orgId, rule){ return request(orgPath(orgId, '/notification-rules'), {method:'PUT',body:rule}); },
    saveQuietHours(orgId, hours){ return request(orgPath(orgId, '/notification-quiet-hours'), {method:'PATCH',body:hours}); },
    acknowledge(orgId, id){ return request(orgPath(orgId, `/notification-deliveries/${enc(id)}/ack`), {method:'POST',body:{}}); },
    list(orgId, options = {}){
      const params = new URLSearchParams();
      if (options.branchId || options.branch_id) params.set('branch_id', options.branchId || options.branch_id);
      if (options.includeDismissed) params.set('include_dismissed', '1');
      const qs = params.toString();
      return request(orgPath(orgId, `/notifications${qs ? `?${qs}` : ''}`)).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, notifications: [], documents: [], unread_count: 0, missing: true };
        throw error;
      });
    },
    create(orgId, notification = {}){
      return request(orgPath(orgId, '/notifications'), { method: 'POST', body: notification || {} });
    },
    get(orgId, notificationId){
      return request(orgPath(orgId, `/notifications/${enc(notificationId)}`));
    },
    setUserState(orgId, notificationId, state = {}){
      return request(orgPath(orgId, `/notifications/${enc(notificationId)}/user-state`), { method: 'PATCH', body: state || {} });
    },
    markSeen(orgId, notificationId){ return notifications.setUserState(orgId, notificationId, { seen: true }); },
    dismiss(orgId, notificationId){ return notifications.setUserState(orgId, notificationId, { dismissed: true }); },
    restore(orgId, notificationId){ return notifications.setUserState(orgId, notificationId, { dismissed: false }); },
    complete(orgId, notificationId){ return notifications.setUserState(orgId, notificationId, { completed: true }); },
    preferences(orgId, branchId='default'){ return request(orgPath(orgId, '/notification-preferences')+'?branch_id='+encodeURIComponent(branchId)); },
    savePreferences(orgId, preferences, branchId='default'){ return request(orgPath(orgId, '/notification-preferences')+'?branch_id='+encodeURIComponent(branchId), { method: 'PATCH', body: preferences }); },
    registerDevice(orgId, device){ return request(orgPath(orgId, '/notification-devices'), { method: 'POST', body: device }); },
    unregisterDevice(orgId, deviceId){ return request(orgPath(orgId, `/notification-devices/${enc(deviceId)}`), { method: 'DELETE' }); },
  };

  const attention = {
    list(orgId, options = {}){
      const params = new URLSearchParams();
      if (options.branchId || options.branch_id) params.set('branch_id', options.branchId || options.branch_id);
      if (options.includeDismissed) params.set('include_dismissed', '1');
      if (options.demo) params.set('demo', '1');
      const qs = params.toString();
      return request(orgPath(orgId, `/attention${qs ? `?${qs}` : ''}`)).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, entries: [], active_count: 0, unseen_count: 0, missing: true };
        throw error;
      });
    },
    setUserState(orgId, entryId, state = {}){
      return request(orgPath(orgId, `/attention/${enc(entryId)}/user-state`), { method: 'PATCH', body: state || {} });
    },
    markSeen(orgId, entryId){ return attention.setUserState(orgId, entryId, { seen: true }); },
    dismiss(orgId, entryId){ return attention.setUserState(orgId, entryId, { dismissed: true }); },
    create(orgId, entry = {}){
      return request(orgPath(orgId, '/attention-banners'), { method: 'POST', body: entry || {} });
    },
    update(orgId, bannerId, patch = {}){
      return request(orgPath(orgId, `/attention-banners/${enc(bannerId)}`), { method: 'PATCH', body: patch || {} });
    },
    remove(orgId, bannerId){
      return request(orgPath(orgId, `/attention-banners/${enc(bannerId)}`), { method: 'DELETE' });
    },
  };

  const search = {
    projectsAndContacts(orgId, options = {}){
      const params = new URLSearchParams();
      const query = cleanText(options.q || options.query || options.search);
      const types = cleanText(options.types || 'projects,contacts');
      const limit = Number(options.limit || 40);
      if (query) params.set('q', query);
      if (types) params.set('types', types);
      if (Number.isFinite(limit) && limit > 0) params.set('limit', String(Math.floor(limit)));
      const qs = params.toString();
      return request(orgPath(orgId, `/search${qs ? `?${qs}` : ''}`), {
        ...(options.signal ? { signal: options.signal } : {})
      }).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, results: [], count: 0, missing: true };
        throw error;
      });
    },
    // Photos found by what is in them, across the organization or in one project (v1/media-search/routes.ts).
    // Answers { available:false } where photo search cannot run; callers then keep their text match.
    photos(orgId, options = {}){
      const params = new URLSearchParams();
      params.set('q', cleanText(options.q || options.query));
      const projectId = cleanText(options.projectId || options.project_id);
      if (projectId) params.set('project_id', projectId);
      const limit = Number(options.limit || 0);
      if (Number.isFinite(limit) && limit > 0) params.set('limit', String(Math.floor(limit)));
      return request(orgPath(orgId, `/media/search?${params.toString()}`), {
        ...(options.signal ? { signal: options.signal } : {})
      });
    },
    // The result types and sources the global search offers this person (platform/search/result-types.ts).
    types(orgId, options = {}){
      const branchId = cleanText(options.branchId || options.branch_id);
      return request(orgPath(orgId, `/search/types${branchId ? `?branch_id=${enc(branchId)}` : ''}`));
    }
  };

  function siblingApiBase(apiName){
    const platformBase = baseUrl();
    if (platformBase) return platformBase.replace(/\/v1\/platform\/?$/i, `/v1/${apiName}`).replace(/\/+$/, '');
    const host = cleanText(location.hostname).toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '10.0.2.2') return `${location.origin}/v1/${apiName}`;
    return `${location.origin}/v1/${apiName}`;
  }

  function siblingPath(apiName, path = ''){
    return `${siblingApiBase(apiName)}/${cleanText(path).replace(/^\/+/, '')}`;
  }

  function compatibleTodo(node = {}){
    const metadata = node?.metadata && typeof node.metadata === 'object' ? node.metadata : {};
    const projectId = cleanText(node.project_id);
    return {
      ...node,
      kind: cleanText(metadata.kind || node.kind || 'workflow_task'),
      type_tags: Array.isArray(metadata.type_tags) ? metadata.type_tags : [],
      body: cleanText(node.description || metadata.body),
      project_ids: projectId ? [projectId] : [],
      payload: { project_id: projectId, ...(metadata.payload || {}) },
      frontend_action: metadata.frontend_action || (projectId ? { kind:'open_project', project_id:projectId } : { kind:'manual' }),
      project_title: cleanText(node.project_title || metadata.project_title),
      project_address: cleanText(node.project_address || metadata.project_address),
      contact_refs: Array.isArray(metadata.contact_refs) ? metadata.contact_refs : [],
      workflow_status: cleanText(node.workflow_status || node.status),
      is_future: node.is_future === true || cleanText(node.status).toLowerCase() === 'blocked',
      issued_at: cleanText(node.created_at),
      user_state: node.user_state || {}
    };
  }

  const work = {
    plans(orgId, projectId, options = {}){
      const params = new URLSearchParams();
      if (options.includeTree || options.include_tree) params.set('include_tree', '1');
      const qs = params.toString();
      return request(siblingPath('work', `/organizations/${enc(orgId)}/projects/${enc(projectId)}/plans${qs ? `?${qs}` : ''}`));
    },
    plan(orgId, planId){ return request(siblingPath('work', `/organizations/${enc(orgId)}/plans/${enc(planId)}`)); },
    setManualStage(orgId, planId, stageId){
      return request(siblingPath('work', `/organizations/${enc(orgId)}/plans/${enc(planId)}/manual-stage`), {
        method:'PUT',
        body:{ stage_id:stageId }
      });
    },
    projection(orgId, projectId){ return request(siblingPath('work', `/organizations/${enc(orgId)}/projects/${enc(projectId)}/projection`)); },
    markProjectLost(orgId, projectId, options = {}){
      return request(siblingPath('work', `/organizations/${enc(orgId)}/projects/${enc(projectId)}/lost`), {
        method: 'POST',
        body: { reason: options.reason || 'lost' }
      });
    },
    boards(orgId, options = {}){
      const params = new URLSearchParams();
      if (options.includeCompleted || options.include_completed) params.set('include_completed', '1');
      const qs = params.toString();
      return request(siblingPath('work', `/organizations/${enc(orgId)}/boards${qs ? `?${qs}` : ''}`));
    },
    todos(orgId, options = {}){
      const params = new URLSearchParams();
      if (options.projectId || options.project_id) params.set('project_id', options.projectId || options.project_id);
      const projectIdList = options.projectIds || options.project_ids;
      const projectIdsValue = Array.isArray(projectIdList) ? projectIdList.map(cleanText).filter(Boolean).join(',') : cleanText(projectIdList);
      if (projectIdsValue) params.set('project_ids', projectIdsValue);
      if (options.contactId || options.contact_id) params.set('contact_id', options.contactId || options.contact_id);
      if (options.contactEmail || options.contact_email) params.set('contact_email', options.contactEmail || options.contact_email);
      if (options.contactPhone || options.contact_phone) params.set('contact_phone', options.contactPhone || options.contact_phone);
      if (options.branchId || options.branch_id) params.set('branch_id', options.branchId || options.branch_id);
      if (options.dueBefore || options.due_before) params.set('due_before', options.dueBefore || options.due_before);
      if (options.dueAfter || options.due_after) params.set('due_after', options.dueAfter || options.due_after);
      if (options.includeCompleted || options.include_completed) params.set('include_completed', '1');
      if (options.includeFuture || options.include_future) params.set('include_future', '1');
      if (options.includeUnassigned || options.include_unassigned || options.projectId || options.project_id) params.set('include_unassigned', '1');
      if (options.includeAll || options.all_users) params.set('all_users', '1');
      const qs = params.toString();
      return request(siblingPath('work', `/organizations/${enc(orgId)}/todos${qs ? `?${qs}` : ''}`)).then((result) => {
        const todos = (Array.isArray(result?.todos) ? result.todos : []).map(compatibleTodo);
        return { ...result, todos, action_items:todos, items:todos, active_count:todos.length, unread_count:0, overdue_count:todos.filter((item) => item.due_at && Date.parse(item.due_at) < Date.now()).length };
      });
    },
    createTodo(orgId, item = {}){
      return request(siblingPath('work', `/organizations/${enc(orgId)}/todos`), { method:'POST', body:item || {} }).then((result) => ({ ...result, todo:compatibleTodo(result?.todo || {}) }));
    },
    patchNode(orgId, nodeId, patch = {}){
      return request(siblingPath('work', `/organizations/${enc(orgId)}/nodes/${enc(nodeId)}`), { method:'PATCH', body:patch || {} });
    },
    transition(orgId, nodeId, status, payload = {}){
      return request(siblingPath('work', `/organizations/${enc(orgId)}/nodes/${enc(nodeId)}/transition`), { method:'POST', body:{ status, ...(payload || {}) } });
    },
    followUpOutcome(orgId, nodeId, outcome = {}){
      return request(siblingPath('work', `/organizations/${enc(orgId)}/follow-ups/${enc(nodeId)}/outcome`), { method:'POST', body:outcome || {} });
    },
    emit(orgId, event = {}){ return request(siblingPath('work', `/organizations/${enc(orgId)}/events/emit`), { method:'POST', body:event || {} }); },
    activity(orgId, options = {}){
      const params = new URLSearchParams();
      if (options.limit) params.set('limit', String(options.limit));
      if (options.before) params.set('before', options.before);
      if (options.type) params.set('type', options.type);
      if (options.projectId || options.project_id) params.set('project_id', options.projectId || options.project_id);
      if (options.typePrefix || options.type_prefix) params.set('type_prefix', options.typePrefix || options.type_prefix);
      const qs = params.toString();
      return request(siblingPath('work', `/organizations/${enc(orgId)}/activity${qs ? `?${qs}` : ''}`));
    },
    configuration(orgId, branchId = 'default'){
      return request(siblingPath('work', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/config`));
    },
    saveConfiguration(orgId, branchId = 'default', configuration = {}){
      return request(siblingPath('work', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/config`), { method:'PUT', body:configuration || {} });
    }
  };

  /* The CRM app (docs/architecture/crm.md): views, the query, results, sources, spend, the funnel, rescission. */
  /* List actions (docs/architecture/list-actions.md): the actions and menus of every surface, and their editing. */
  const listActions = {
    get(orgId){ return request(orgPath(orgId, '/list-actions')); },
    saveMenu(orgId, body = {}){ return request(orgPath(orgId, '/list-actions/menu'), { method:'PUT', body }); },
    saveAction(orgId, action = {}, expectedRevision = 0){ return request(orgPath(orgId, '/list-actions/actions'), { method:'PUT', body:{ action, expected_revision: expectedRevision } }); },
    deleteAction(orgId, actionId, expectedRevision = 0){ return request(orgPath(orgId, `/list-actions/actions/${enc(actionId)}?expected_revision=${enc(expectedRevision)}`), { method:'DELETE' }); }
  };
  const crm = {
    meta(orgId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/meta`)); },
    views(orgId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/views`)); },
    createView(orgId, view = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/views`), { method:'POST', body:view }); },
    saveView(orgId, viewId, view = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/views/${enc(viewId)}`), { method:'PUT', body:view }); },
    deleteView(orgId, viewId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/views/${enc(viewId)}`), { method:'DELETE' }); },
    /* What New view starts from (crm/suggestions.ts), and pinning one into the views menu. */
    viewSuggestions(orgId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/view-suggestions`)); },
    pinSuggestion(orgId, suggestionId, body = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/view-suggestions/${enc(suggestionId)}/pin`), { method:'PUT', body }); },
    setViewPreference(orgId, viewId, preference = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/views/${enc(viewId)}/preference`), { method:'PUT', body:preference }); },
    query(orgId, body = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/query`), { method:'POST', body }); },
    /* A page of a kind that draws itself where the Views app is not its host (view-kinds.js, crm/kinds/api.ts). */
    kindQuery(orgId, kind, body = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/kinds/${enc(kind)}/query`), { method:'POST', body }); },
    /* How many rows each saved view has (the views menu's numbers): one request, each collection built once. */
    counts(orgId, viewIds = []){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/counts`), { method:'POST', body:{ view_ids: viewIds } }); },
    /* The person's private assistant conversation behind the CRM tab's magic button (FM-551). */
    assistantConversation(orgId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/assistant/conversation`), { method:'POST', body:{} }); },
    recordResult(orgId, result = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/results`), { method:'POST', body:result }); },
    projectResults(orgId, projectId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/projects/${enc(projectId)}/results`)); },
    sources(orgId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/sources`)); },
    /* The Lead sources page: how many leads each brought, and one source changed at a time. Each answers { sources }. */
    sourcesWithLeads(orgId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/sources?leads=1`)); },
    saveSource(orgId, source = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/sources`), { method:'POST', body:source }); },
    mergeSource(orgId, sourceId, intoId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/sources/${enc(sourceId)}/merge`), { method:'POST', body:{ into_id:intoId } }); },
    removeSource(orgId, sourceId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/sources/${enc(sourceId)}`), { method:'DELETE' }); },
    spend(orgId, options = {}){ const p = new URLSearchParams(); if (options.from) p.set('from', options.from); if (options.to) p.set('to', options.to); return request(siblingPath('crm', `/organizations/${enc(orgId)}/spend${p.toString() ? `?${p}` : ''}`)); },
    saveSpend(orgId, spendId, spend = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/spend/${enc(spendId || 'new')}`), { method:'PUT', body:spend }); },
    deleteSpend(orgId, spendId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/spend/${enc(spendId)}`), { method:'DELETE' }); },
    funnel(orgId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/funnel`)); },
    saveFunnel(orgId, funnel = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/funnel`), { method:'PUT', body:funnel }); },
    /* What the insight widgets draw, and with `pick` the rows behind one number (crm/insights.ts). */
    insight(orgId, body = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/insights`), { method:'POST', body }); },
    rescission(orgId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/rescission`)); },
    saveRescission(orgId, rescission = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/rescission`), { method:'PUT', body:rescission }); },
    /* Who gets leads (crm/lead-routes.ts): the rows, everyone else, the limits and the lead score. */
    leadRoutes(orgId, branchId = 'default'){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/lead-routes?branch_id=${enc(branchId)}`)); },
    saveLeadRoutes(orgId, branchId = 'default', value = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/lead-routes?branch_id=${enc(branchId)}`), { method:'PUT', body:value }); },
    /* Which row a lead like this would take, and whose it would be: { source_id, kind, city, state }. */
    tryLead(orgId, branchId = 'default', lead = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/lead-routes/try?${new URLSearchParams({ ...lead, branch_id:branchId })}`)); },
    formRoutes(orgId, branchId = 'default', formIds = []){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/lead-routes/forms?${new URLSearchParams({ branch_id:branchId, ids:formIds.join(',') })}`)); },
    /* Contact automations: rules that start from a contact (created, changed, tagged, merged, or a date on it). */
    contactRules(orgId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/contact-rules`)); },
    saveContactRule(orgId, rule = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/contact-rules/rule`), { method:'POST', body:rule }); },
    removeContactRule(orgId, ruleId){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/contact-rules/${enc(ruleId)}`), { method:'DELETE' }); },
    /* The customer cancelled inside the cancellation window: the won sale becomes lost and production never starts. */
    /* Industry presets and the CRM features a team size starts with. */
    presets(orgId, employees = 0){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/presets${employees ? `?employees=${enc(employees)}` : ''}`)); },
    applyPreset(orgId, input = {}){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/presets/apply`), { method:'POST', body:input }); },
    cancelSale(orgId, projectId, reason = ''){ return request(siblingPath('crm', `/organizations/${enc(orgId)}/projects/${enc(projectId)}/cancel-sale`), { method:'POST', body:{ reason } }); }
  };

  /* Lists (docs/architecture/list-actions.md, "Lists"): call lists, worklists and flow lists, worked one entry at a time. */
  const lists = {
    list(orgId, options = {}){ const p = new URLSearchParams(); if (options.kinds) p.set('kinds', [].concat(options.kinds).join(',')); if (options.mine) p.set('mine', '1'); return request(siblingPath('lists', `/organizations/${enc(orgId)}/lists${p.toString() ? `?${p}` : ''}`)); },
    create(orgId, body = {}){ return request(siblingPath('lists', `/organizations/${enc(orgId)}/lists`), { method:'POST', body }); },
    get(orgId, listKey){ return request(siblingPath('lists', `/organizations/${enc(orgId)}/lists/${enc(listKey)}`)); },
    add(orgId, listKey, body = {}){ return request(siblingPath('lists', `/organizations/${enc(orgId)}/lists/${enc(listKey)}/entries`), { method:'POST', body }); },
    removeEntry(orgId, listKey, entryId){ return request(siblingPath('lists', `/organizations/${enc(orgId)}/lists/${enc(listKey)}/entries/${enc(entryId)}`), { method:'DELETE' }); },
    next(orgId, listKey, body = {}){ return request(siblingPath('lists', `/organizations/${enc(orgId)}/lists/${enc(listKey)}/next`), { method:'POST', body }); },
    release(orgId, listKey){ return request(siblingPath('lists', `/organizations/${enc(orgId)}/lists/${enc(listKey)}/release`), { method:'POST', body:{} }); },
    archive(orgId, listKey){ return request(siblingPath('lists', `/organizations/${enc(orgId)}/lists/${enc(listKey)}/archive`), { method:'POST', body:{} }); },
    setEntryState(orgId, entryId, body = {}){ return request(siblingPath('lists', `/organizations/${enc(orgId)}/list-entries/${enc(entryId)}/state`), { method:'POST', body }); }
  };

  const scopes = {
    artifacts(orgId, branchId, templateId){ return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/templates/${enc(templateId)}/artifacts`)); },
    saveArtifact(orgId, branchId, templateId, payload){ return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/templates/${enc(templateId)}/artifacts`), { method:'PATCH', body:payload }); },
    eventMap(orgId, branchId, templateId){ return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/templates/${enc(templateId)}/event-map`)); },
    list(orgId, branchId = 'default', options = {}){
      const params = new URLSearchParams();
      if (options.includeArchived || options.include_archived) params.set('include_archived', '1');
      if (options.includeDisabled || options.include_disabled) params.set('include_disabled', '1');
      const qs = params.toString();
      return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/templates${qs ? `?${qs}` : ''}`));
    },
    library(orgId, branchId = 'default'){
      return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/library`));
    },
    get(orgId, branchId, templateId){ return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/templates/${enc(templateId)}`)); },
    versions(orgId, branchId, templateId){ return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/templates/${enc(templateId)}/versions`)); },
    save(orgId, branchId, templateId, definition = {}){ return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/templates/${enc(templateId)}`), { method:'PUT', body:definition || {} }); },
    archive(orgId, branchId, templateId){ return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/templates/${enc(templateId)}`), { method:'DELETE' }); },
    setState(orgId, branchId, templateId, state = {}){ return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/templates/${enc(templateId)}/state`), { method:'PATCH', body:state || {} }); },
    resetDefaults(orgId, branchId = 'default', options = {}){ return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/templates/reset-defaults`), { method:'POST', body:{ force:options.force === true } }); },
    flags(orgId, branchId = 'default'){
      return request(siblingPath('scopes', `/organizations/${enc(orgId)}/scope-flags?branch_id=${enc(branchId || 'default')}`));
    },
    saveFlags(orgId, branchId = 'default', payload = {}){
      return request(siblingPath('scopes', `/organizations/${enc(orgId)}/scope-flags?branch_id=${enc(branchId || 'default')}`), { method:'PATCH', body:payload || {} });
    },
    routing(orgId, branchId = 'default'){
      return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/intake-routing`));
    },
    saveRouting(orgId, branchId = 'default', payload = {}){
      return request(siblingPath('scopes', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/intake-routing`), { method:'PUT', body:payload || {} });
    },
    /* Starts a scope on a project: a new lead's first scope, or another beside running ones. */
    startOnProject(orgId, projectId, templateId, options = {}){
      return request(siblingPath('scopes', `/organizations/${enc(orgId)}/projects/${enc(projectId)}/scopes`), { method:'POST', body:{ template_id:templateId, ...(options.instanceKey ? { instance_key:options.instanceKey } : {}) } });
    },
    /* Scope categories: the organization's labels for its scopes; `sales` and `intake` are built in. */
    categories(orgId){
      return request(siblingPath('scopes', `/organizations/${enc(orgId)}/scope-categories`));
    },
    saveCategories(orgId, payload = {}){
      return request(siblingPath('scopes', `/organizations/${enc(orgId)}/scope-categories`), { method:'PUT', body:payload || {} });
    }
  };

  /* Appointment confirmations: the customer-confirms-their-appointment flow.
   * Settings live on a branch module; the per-event calls back the schedule
   * popup's "mark confirmed" / "send now" controls. */
  const appointments = {
    catalog(orgId){return request(siblingPath('appointments', `/organizations/${enc(orgId)}/catalog`));},
    saveCatalog(orgId,payload){return request(siblingPath('appointments', `/organizations/${enc(orgId)}/catalog`),{method:'PUT',body:payload});},
    preview(orgId,payload){return request(siblingPath('appointments', `/organizations/${enc(orgId)}/preview`),{method:'POST',body:payload});},
    // Many dates in one request (GP-471): payload.requests is [{date, duration_days?}], the answer's days line up with it.
    previewDays(orgId,payload){return request(siblingPath('appointments', `/organizations/${enc(orgId)}/preview/days`),{method:'POST',body:payload});},
    book(orgId, payload){
      return request(siblingPath('appointments', `/organizations/${enc(orgId)}/book`), {method:'POST', body:payload});
    },
    availability(orgId, options = {}){
      const params = new URLSearchParams();
      Object.entries(options || {}).forEach(([key, value]) => {
        if (value === undefined || value === null || value === '') return;
        params.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
      });
      const query = params.toString();
      return request(siblingPath('appointments', `/organizations/${enc(orgId)}/availability${query ? `?${query}` : ''}`));
    },
    settings(orgId, branchId = 'default'){
      return request(siblingPath('appointments', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/confirmation-settings`));
    },
    saveSettings(orgId, branchId = 'default', settings = {}){
      return request(siblingPath('appointments', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/confirmation-settings`), { method:'PUT', body:settings || {} });
    },
    list(orgId, options = {}){
      const params = new URLSearchParams();
      if (options.status) params.set('status', Array.isArray(options.status) ? options.status.join(',') : String(options.status));
      const qs = params.toString();
      return request(siblingPath('appointments', `/organizations/${enc(orgId)}/confirmations${qs ? `?${qs}` : ''}`));
    },
    forProject(orgId, projectId){
      return request(siblingPath('appointments', `/organizations/${enc(orgId)}/projects/${enc(projectId)}/confirmations`));
    },
    setConfirmation(orgId, projectId, eventId, outcome = 'confirmed'){
      return request(siblingPath('appointments', `/organizations/${enc(orgId)}/projects/${enc(projectId)}/events/${enc(eventId)}/confirmation`), { method:'POST', body:{ outcome } });
    },
    sendConfirmation(orgId, projectId, eventId){
      return request(siblingPath('appointments', `/organizations/${enc(orgId)}/projects/${enc(projectId)}/events/${enc(eventId)}/confirmation/send`), { method:'POST', body:{} });
    },
    reviewReschedule(orgId, projectId, eventId, decision, note = ''){
      return request(siblingPath('appointments', `/organizations/${enc(orgId)}/projects/${enc(projectId)}/events/${enc(eventId)}/reschedule-review`), { method:'POST', body:{ decision, note } });
    }
  };

  const workforce = {
    departments(orgId){return request(siblingPath('workforce', `/organizations/${enc(orgId)}/departments`));},
    saveDepartments(orgId,payload){return request(siblingPath('workforce', `/organizations/${enc(orgId)}/departments`),{method:'PUT',body:payload});},
    saveDepartmentAssignment(orgId,payload){return request(siblingPath('workforce', `/organizations/${enc(orgId)}/departments/assignments`),{method:'PATCH',body:payload});},
    configuration(orgId, branchId = 'default'){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/configuration`));
    },
    saveConfiguration(orgId, branchId = 'default', configuration = {}){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/configuration`), { method:'PUT', body:configuration || {} });
    },
    users(orgId, branchId = 'default', options = {}){
      const params = new URLSearchParams();
      if (options.filterBranch === true || options.filter_branch === true) params.set('branch_id', branchId || 'default');
      if (options.includeDisabled !== false && options.include_disabled !== false) params.set('include_disabled', '1');
      if (options.branchIds || options.branch_ids) params.set('branch_ids', [].concat(options.branchIds || options.branch_ids).join(','));
      const qs = params.toString();
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/users${qs ? `?${qs}` : ''}`));
    },
    resourceGroups(orgId, branchId = 'default', options = {}){
      const params = new URLSearchParams();
      if (options.includeArchived || options.include_archived) params.set('include_archived', '1');
      // branch_ids (mine, region, all or ids) lists the groups of those branches instead of the route's branch.
      if (options.branchIds || options.branch_ids) params.set('branch_ids', [].concat(options.branchIds || options.branch_ids).join(','));
      const qs = params.toString();
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/resource-groups${qs ? `?${qs}` : ''}`));
    },
    createResourceGroup(orgId, branchId = 'default', group = {}){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/resource-groups`), { method:'POST', body:group || {} });
    },
    updateResourceGroup(orgId, branchId = 'default', groupId, patch = {}){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/resource-groups/${enc(groupId)}`), { method:'PATCH', body:patch || {} });
    },
    archiveResourceGroup(orgId, branchId = 'default', groupId, expectedRevision = 0){
      const query = Number(expectedRevision) > 0 ? `?expected_revision=${enc(expectedRevision)}` : '';
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/resource-groups/${enc(groupId)}${query}`), { method:'DELETE' });
    },
    assignableResources(orgId, branchId = 'default', options = {}){
      const params = new URLSearchParams();
      if (options.scopeTemplateId || options.scope_template_id) params.set('scope_template_id', options.scopeTemplateId || options.scope_template_id);
      const qs = params.toString();
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/assignable-resources${qs ? `?${qs}` : ''}`));
    },
    resolveAssignableSubjects(orgId, branchId = 'default', policy = {}, options = {}){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/branches/${enc(branchId || 'default')}/assignable-subjects/resolve`), {
        method:'POST',
        body:{ policy:policy || {}, options:options || {} }
      });
    },
    userProfile(orgId, userId){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/users/${enc(userId)}/profile`));
    },
    saveUserProfile(orgId, userId, profile = {}){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/users/${enc(userId)}/profile`), { method:'PATCH', body:profile || {} });
    },
    accessCatalog(orgId, options = {}){
      const params = new URLSearchParams();
      if (options.surface) params.set('surface', options.surface);
      const qs = params.toString();
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/access/catalog${qs ? `?${qs}` : ''}`));
    },
    accessMe(orgId){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/access/me`));
    },
    userAccess(orgId, userId){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/access/users/${enc(userId)}`));
    },
    accessRoles(orgId, options = {}){
      const params = new URLSearchParams();
      if (options.includeArchived || options.include_archived) params.set('include_archived', '1');
      const qs = params.toString();
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/access/roles${qs ? `?${qs}` : ''}`));
    },
    accessRole(orgId, roleId){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/access/roles/${enc(roleId)}`));
    },
    createAccessRole(orgId, role = {}){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/access/roles`), { method:'POST', body:role || {} });
    },
    updateAccessRole(orgId, roleId, patch = {}){
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/access/roles/${enc(roleId)}`), { method:'PATCH', body:patch || {} });
    },
    archiveAccessRole(orgId, roleId, expectedRevision = 0){
      const query = Number(expectedRevision) > 0 ? `?expected_revision=${enc(expectedRevision)}` : '';
      return request(siblingPath('workforce', `/organizations/${enc(orgId)}/access/roles/${enc(roleId)}${query}`), { method:'DELETE' });
    }
  };

  const connections = {
    list(orgId, options = {}){
      const params = new URLSearchParams();
      if (options.branchId || options.branch_id) params.set('branch_id', options.branchId || options.branch_id);
      if (options.branchIds || options.branch_ids) params.set('branch_ids', [].concat(options.branchIds || options.branch_ids).join(','));
      if (options.includeArchived || options.include_archived) params.set('include_archived', '1');
      const qs = params.toString();
      return request(siblingPath('connections', `/organizations/${enc(orgId)}/organization-connections${qs ? `?${qs}` : ''}`));
    },
    create(orgId, connection = {}, options = {}){
      const params = new URLSearchParams();
      if (options.branchId || options.branch_id) params.set('branch_id', options.branchId || options.branch_id);
      const qs = params.toString();
      return request(siblingPath('connections', `/organizations/${enc(orgId)}/organization-connections${qs ? `?${qs}` : ''}`), { method:'POST', body:connection || {} });
    },
    get(orgId, connectionId){
      return request(siblingPath('connections', `/organizations/${enc(orgId)}/organization-connections/${enc(connectionId)}`));
    },
    update(orgId, connectionId, patch = {}){
      return request(siblingPath('connections', `/organizations/${enc(orgId)}/organization-connections/${enc(connectionId)}`), { method:'PATCH', body:patch || {} });
    },
    archive(orgId, connectionId, expectedRevision = 0){
      const query = Number(expectedRevision) > 0 ? `?expected_revision=${enc(expectedRevision)}` : '';
      return request(siblingPath('connections', `/organizations/${enc(orgId)}/organization-connections/${enc(connectionId)}${query}`), { method:'DELETE' });
    }
  };

  const actionItems = {
    list(orgId, options = {}){ return work.todos(orgId, options); },
    create(orgId, item = {}){ return work.createTodo(orgId, item).then((result) => ({ ...result, action_item:result.todo })); },
    get(orgId, nodeId){ return request(siblingPath('work', `/organizations/${enc(orgId)}/nodes/${enc(nodeId)}`)).then((result) => ({ ...result, action_item:compatibleTodo(result?.node || {}) })); },
    patch(orgId, nodeId, patch = {}){ return work.patchNode(orgId, nodeId, patch).then((result) => ({ ...result, action_item:compatibleTodo(result?.node || {}) })); },
    claim(orgId, nodeId, payload = {}){ return work.transition(orgId, nodeId, 'active', payload).then((result) => ({ ...result, action_item:compatibleTodo(result?.node || {}) })); },
    complete(orgId, nodeId, payload = {}){ return work.transition(orgId, nodeId, 'completed', payload).then((result) => ({ ...result, action_item:compatibleTodo(result?.node || {}) })); },
    reopen(orgId, nodeId, status = 'ready', payload = {}){ return work.transition(orgId, nodeId, status || 'ready', { ...(payload || {}), allow_reopen:true }).then((result) => ({ ...result, action_item:compatibleTodo(result?.node || {}) })); },
    cancel(orgId, nodeId, payload = {}){ return work.transition(orgId, nodeId, 'canceled', payload).then((result) => ({ ...result, action_item:compatibleTodo(result?.node || {}) })); },
    followUpOutcome(orgId, nodeId, outcome = {}){ return work.followUpOutcome(orgId, nodeId, outcome); },
    setUserState(_orgId, _nodeId, state = {}){ return Promise.resolve({ ok:true, state }); },
    markSeen(orgId, nodeId){ return actionItems.setUserState(orgId, nodeId, { seen:true }); },
    hide(orgId, nodeId){ return actionItems.setUserState(orgId, nodeId, { hidden:true }); },
    dismiss(orgId, nodeId){ return actionItems.setUserState(orgId, nodeId, { dismissed:true }); },
    pin(orgId, nodeId, pinned = true){ return actionItems.setUserState(orgId, nodeId, { pinned }); },
    snooze(orgId, nodeId, snoozedUntil){ return work.patchNode(orgId, nodeId, { due_at:snoozedUntil || '' }); }
  };

  const userActivity = (() => {
    function eventData(doc = {}) {
      const data = doc?.data && typeof doc.data === 'object' ? doc.data : doc;
      return {
        id: doc?.id || data.id || '',
        ...data
      };
    }
    function actorMatches(event = {}, user = {}) {
      const keys = [user.id, user.email, user.name, user.key].map(cleanText).filter(Boolean).map((value) => value.toLowerCase());
      if (!keys.length) return true;
      return [event.actor_user_id, event.actor_email, event.actor_name, event.actor?.id, event.actor?.email, event.actor?.name]
        .map(cleanText)
        .filter(Boolean)
        .map((value) => value.toLowerCase())
        .some((value) => keys.includes(value));
    }
    function targetMatches(event = {}, target = {}) {
      const targetObj = event.target && typeof event.target === 'object' ? event.target : {};
      return Object.entries(target || {}).every(([key, value]) => {
        const expected = cleanText(value);
        if (!expected) return true;
        return cleanText(targetObj[key] || event[key]).toLowerCase() === expected.toLowerCase();
      });
    }
    function normalizeList(result = {}) {
      return (Array.isArray(result?.documents) ? result.documents : [])
        .map(eventData)
        .sort((a, b) => cleanText(b.occurred_at || b.created_at).localeCompare(cleanText(a.occurred_at || a.created_at)));
    }
    function normalizeEvent(event = {}) {
      const now = nowIso();
      const target = event.target && typeof event.target === 'object' ? event.target : {};
      return {
        type: cleanText(event.type || 'activity'),
        occurred_at: cleanText(event.occurred_at || event.created_at || now),
        actor_user_id: cleanText(event.actor_user_id || event.actorUserId || event.actor?.id),
        actor_name: cleanText(event.actor_name || event.actorName || event.actor?.name),
        actor_email: cleanText(event.actor_email || event.actorEmail || event.actor?.email),
        summary: cleanText(event.summary),
        target,
        metadata: event.metadata && typeof event.metadata === 'object' ? event.metadata : {},
        ...event
      };
    }
    return {
      async track(orgId, event = {}, metadata = {}) {
        const data = normalizeEvent(event);
        return request(collectionPath(orgId, 'activity'), {
          method: 'POST',
          body: {
            data,
            metadata: { kind: 'user_activity', source: 'platform_user_activity', ...(metadata || {}) }
          }
        }).catch((error) => {
          if (isMissingRecord(error)) return { ok: true, document: localDocument(data.id || '', data, metadata), missing: true };
          throw error;
        });
      },
      async list(orgId, options = {}) {
        const result = await request(collectionPath(orgId, 'activity')).catch((error) => {
          if (isMissingRecord(error)) return emptyCollectionResult('activity');
          throw error;
        });
        let events = normalizeList(result);
        if (options.user) events = events.filter((event) => actorMatches(event, options.user));
        if (options.target) events = events.filter((event) => targetMatches(event, options.target));
        if (options.types && Array.isArray(options.types) && options.types.length) {
          const types = new Set(options.types.map(cleanText).filter(Boolean));
          events = events.filter((event) => types.has(event.type));
        }
        const limit = Math.max(0, Math.round(Number(options.limit || 0)));
        return { ...result, events: limit ? events.slice(0, limit) : events };
      },
      listForUser(orgId, user = {}, options = {}) {
        return userActivity.list(orgId, { ...options, user });
      },
      listForProject(orgId, projectId, options = {}) {
        return userActivity.list(orgId, { ...options, target: { ...(options.target || {}), project_id: projectId } });
      },
      listForMedia(orgId, mediaId, options = {}) {
        return userActivity.list(orgId, { ...options, target: { ...(options.target || {}), media_id: mediaId } });
      }
    };
  })();

  const tagging = {
    mentionEvent(orgId, event = {}){
      return request(orgPath(orgId, '/tagging/mention-events'), {
        method: 'POST',
        body: event || {}
      });
    }
  };

  /*
   * Generic lead creation endpoint.
   *
   * Server: POST /v1/platform/organizations/:orgId/leads
   * Body fields are intentionally schema-light:
   *   branch_id, source_kind, address, title, summary, contacts[],
   *   provider, confidence, provider_fields, raw, lead_source, notification.
   * The API creates the Platform project/notification pair, stores contacts on
   * the project, and keeps
   * every source (email, canvassing, embedded forms, future API imports) on
   * the same data path.
   */
  const leads = {
    create(orgId, lead = {}){
      return request(orgPath(orgId, '/leads'), { method: 'POST', body: lead || {} });
    }
  };

  /*
   * Core document collections are intentionally schema-light during development.
   *
   * Server contract:
   *   GET    /organizations/:orgId/:collection/:documentId
   *          -> { ok, document: { id, collection, data, metadata, revision, ... } }
   *   PUT    /organizations/:orgId/:collection/:documentId
   *          body { data, metadata } replaces document.data and document.metadata.
   *   PATCH  /organizations/:orgId/:collection/:documentId
   *          body { data, metadata } shallow-merges top-level fields into the record.
   *
   * Accepted collections today: projects, users, branch, notifications, action_items. The server stores
   * unknown data keys as-is, so project.end_date or project.any_new_variable can be
   * added without a schema migration. Use documents.setField() for one-off fields and
   * documents.uploadFieldFile() when a field should point at a stored file/media item.
   */
  /* R2-EQ-5: per-page baseline of each project as this page first read it
   * from the server. Edit saves (Portal.ProjectStore.saveRemote) send only the
   * top-level fields that differ from the baseline, so a window opened before
   * another session's change never writes that change back. The first read
   * wins; saves advance only the fields they sent. */
  const projectBaselines = new Map();
  /* Baselines that came from a list card (projects.listPage with `card`): the card's measurement records are
   * shortened, so the first whole read of the project puts the whole records in their place. */
  const projectCardBaselines = new Set();
  const PROJECT_CARD_HOLDERS = ['measurement', 'measurement_project', 'work_projection'];
  const isProjectCardCopy = (value) => !!value && typeof value === 'object' && (value._same_as !== undefined || value.raw?._card_view === true || value._card_view === true);

  function rememberProjectBaseline(document, card = false){
    const id = cleanText(document?.id);
    const data = document?.data;
    if (!id || !data || typeof data !== 'object' || Array.isArray(data)) return;
    try {
      if (!projectBaselines.has(id)) {
        projectBaselines.set(id, { data: JSON.parse(JSON.stringify(data)), revision: Number(document.revision || 0) });
        if (card) projectCardBaselines.add(id);
      } else if (!card && projectCardBaselines.has(id)) {
        const entry = projectBaselines.get(id);
        PROJECT_CARD_HOLDERS.forEach((key) => {
          if (data[key] === undefined) delete entry.data[key];
          else entry.data[key] = JSON.parse(JSON.stringify(data[key]));
        });
        projectCardBaselines.delete(id);
      }
    } catch {}
  }
  /* A card names a measurement record that repeats the other instead of sending it twice. */
  function restoreProjectCard(document){
    const data = document?.data;
    if (!data || typeof data !== 'object') return;
    PROJECT_CARD_HOLDERS.forEach((key) => {
      const other = data[key]?._same_as;
      if (other && data[other] !== undefined && other !== key) data[key] = JSON.parse(JSON.stringify(data[other]));
    });
  }
  /* A change never carries a card's shortened measurement record: it is not the project's. */
  function withoutProjectCardCopies(data){
    const rest = { ...(data || {}) };
    PROJECT_CARD_HOLDERS.forEach((key) => { if (isProjectCardCopy(rest[key])) delete rest[key]; });
    return rest;
  }

  /* A project's contacts are written through `contacts.setProjectContacts`, never with the
   * project; these keys are the contact service's projection (docs/architecture/contacts.md). */
  const PROJECT_CONTACT_KEYS = ['contacts', 'contact_id', 'primary_contact_id', 'contact_ids', 'customer_name', 'primary_contact_name', 'customer_email', 'primary_contact_email', 'customer_phone', 'primary_contact_phone'];
  function withoutProjectContacts(data){
    const rest = { ...(data || {}) };
    PROJECT_CONTACT_KEYS.forEach((key) => { delete rest[key]; });
    return rest;
  }

  function collectionMethods(collection, metadataKind){
    const normalizedCollection = normalizeCollection(collection);
    const remember = normalizedCollection === 'projects' ? rememberProjectBaseline : () => {};
    const writable = normalizedCollection === 'projects' ? withoutProjectContacts : (data) => data || {};
    const changed = normalizedCollection === 'projects' ? (data) => withoutProjectCardCopies(withoutProjectContacts(data)) : writable;
    return {
      /* One page of the list (docs/architecture/paged-lists.md), filtered, ordered and cut by the server.
       * options: limit, page (numbered) or after (the `next` of the page before), search, count, hideDrafts,
       * card (projects: without what a card does not show), ids (only these). Answers
       * { paged, documents, next, total?, unfiltered? }; a server without paged lists answers every document and
       * no `paged`. */
      listPage(orgId, options = {}){
        const params = new URLSearchParams();
        params.set('limit', String(Math.max(1, Math.floor(Number(options.limit) || 100))));
        if (options.after) params.set('after', String(options.after));
        else if (Number(options.page) > 1) params.set('page', String(Math.floor(Number(options.page))));
        if (cleanText(options.search)) params.set('search', cleanText(options.search));
        if (options.count) params.set('count', '1');
        if (options.hideDrafts) params.set('hide_drafts', '1');
        if (options.card) params.set('view', 'card');
        if (Array.isArray(options.ids)) params.set('ids', options.ids.map(cleanText).filter(Boolean).join(','));
        return request(`${collectionPath(orgId, normalizedCollection)}?${params.toString()}`).then((result) => {
          const card = result?.view === 'card';
          (Array.isArray(result?.documents) ? result.documents : []).forEach((document) => {
            if (card && normalizedCollection === 'projects') restoreProjectCard(document);
            remember(document, card);
          });
          return result;
        }).catch((error) => {
          if (isMissingRecord(error)) return emptyCollectionResult(normalizedCollection);
          throw error;
        });
      },
      list(orgId){
        return request(collectionPath(orgId, normalizedCollection)).then((result) => {
          (Array.isArray(result?.documents) ? result.documents : []).forEach((document) => remember(document));
          return result;
        }).catch((error) => {
          if (isMissingRecord(error)) return emptyCollectionResult(normalizedCollection);
          throw error;
        });
      },
      listForContact(orgId, contact = {}, options = {}) {
        if (normalizedCollection !== 'projects') throw new Error('listForContact is only available for projects.');
        const params = new URLSearchParams();
        const contactData = contact && typeof contact === 'object' ? contact : {};
        const projectIds = [
          contactData.project_id,
          contactData.primary_project_id,
          ...(Array.isArray(contactData.project_ids) ? contactData.project_ids : []),
          ...(Array.isArray(options.projectIds) ? options.projectIds : []),
          ...(Array.isArray(options.project_ids) ? options.project_ids : [])
        ].map(cleanText).filter(Boolean);
        if (projectIds.length) params.set('project_ids', Array.from(new Set(projectIds)).join(','));
        const contactId = cleanText(contactData.id || contactData.contact_id || options.contactId || options.contact_id);
        if (contactId) params.set('contact_id', contactId);
        const email = cleanText(contactData.email || options.email);
        if (email) params.set('email', email);
        const phone = cleanText(contactData.phone || options.phone);
        if (phone) params.set('phone', phone);
        const name = cleanText(contactData.name || options.name);
        if (name) params.set('name', name);
        const qs = params.toString();
        return request(orgPath(orgId, `/projects/contact-projects${qs ? `?${qs}` : ''}`)).catch((error) => {
          if (isMissingRecord(error)) return { ok: true, documents: [], projects: [], missing: true };
          throw error;
        });
      },
      get(orgId, id){
        return request(collectionPath(orgId, normalizedCollection, id)).then((result) => {
          remember(result?.document);
          return result;
        }).catch((error) => {
          if (isMissingRecord(error)) return { ok: true, document: null, missing: true };
          throw error;
        });
      },
      // options.createOnly: the caller never read this record, so the save may
      // only create it; the server answers 409 project_exists instead of
      // replacing a stored project.
      save(orgId, id, data, metadata = {}, options = {}) {
        return request(collectionPath(orgId, normalizedCollection, id), {
          method: 'PUT',
          body: {
            data: writable(data),
            metadata: { kind: metadataKind || normalizedCollection, ...(metadata || {}) },
            ...(options?.createOnly ? { create_only: true } : {})
          }
        }).catch((error) => {
          if (cleanText(error?.data?.error || error?.data?.code) === 'project_exists') {
            error.code = 'project_exists';
            throw error;
          }
          if (isMissingRecord(error)) return { ok: true, document: localDocument(id, data || {}, { kind: metadataKind || normalizedCollection, ...(metadata || {}) }), missing: true };
          throw error;
        });
      },
      patch(orgId, id, data, metadata = {}) {
        return request(collectionPath(orgId, normalizedCollection, id), {
          method: 'PATCH',
          body: { data: changed(data), metadata: metadata || {} }
        }).catch((error) => {
          // R4-EQ-3: the server refuses to recreate a project deleted since it
          // was read; that is not a local-only record to fall back from.
          if (cleanText(error?.data?.error || error?.data?.code) === 'project_deleted') {
            error.code = 'project_deleted';
            error.deleted = true;
            throw error;
          }
          if (isMissingRecord(error)) return { ok: true, document: localDocument(id, data || {}, metadata || {}), missing: true };
          throw error;
        });
      },
      remove(orgId, id){
        return request(collectionPath(orgId, normalizedCollection, id), { method: 'DELETE' }).catch((error) => {
          if (isMissingRecord(error)) return { ok: true, deleted: false, missing: true };
          throw error;
        });
      },
      scheduleEvent(orgId, id, event, options = {}) {
        if (normalizedCollection !== 'projects') throw new Error('scheduleEvent is only available for projects.');
        return request(orgPath(orgId, `/projects/${enc(id)}/events`), {
          method: 'POST',
          body: {
            event: event || {},
            branch_id: options.branchId || options.branch_id || ''
          }
        }).catch((error) => {
          if (isMissingRecord(error)) return { ok: true, project: localDocument(id, { events: [event || {}] }), event: event || {}, missing: true };
          throw error;
        });
      },
      scheduleOverlapCheck(orgId, payload = {}) {
        if (normalizedCollection !== 'projects') throw new Error('scheduleOverlapCheck is only available for projects.');
        const projectId = cleanText(payload.project_id || payload.projectId);
        return request(orgPath(orgId, '/schedule/overlap-check'), {
          method: 'POST',
          body: { ...(projectId ? { project_id: projectId } : {}), event: payload.event || {} }
        });
      },
      removeEvent(orgId, id, eventId) {
        if (normalizedCollection !== 'projects') throw new Error('removeEvent is only available for projects.');
        return request(orgPath(orgId, `/projects/${enc(id)}/events/${enc(eventId)}`), { method: 'DELETE' });
      },
      recurrenceSeries(orgId, options = {}) {
        const params = new URLSearchParams();
        if (options.project_id || options.projectId) params.set('project_id', cleanText(options.project_id || options.projectId));
        if (options.include_cancelled || options.includeCancelled) params.set('include_cancelled', '1');
        const query = params.toString();
        return request(orgPath(orgId, `/recurrence-series${query ? `?${query}` : ''}`));
      },
      createRecurrenceSeries(orgId, payload = {}) {
        const projectId = cleanText(payload.project_id || payload.projectId);
        const path = projectId ? `/projects/${enc(projectId)}/recurrence-series` : '/recurrence-series';
        return request(orgPath(orgId, path), { method: 'POST', body: payload || {} });
      },
      updateRecurrenceSeries(orgId, seriesId, payload = {}) {
        return request(orgPath(orgId, `/recurrence-series/${enc(seriesId)}`), { method: 'PATCH', body: payload || {} });
      },
      cancelRecurrenceSeries(orgId, seriesId) {
        return request(orgPath(orgId, `/recurrence-series/${enc(seriesId)}`), { method: 'DELETE' });
      },
      recurrenceOccurrences(orgId, seriesId, options = {}) {
        const params = new URLSearchParams();
        if (options.from) params.set('from', cleanText(options.from));
        if (options.to) params.set('to', cleanText(options.to));
        const query = params.toString();
        return request(orgPath(orgId, `/recurrence-series/${enc(seriesId)}/occurrences${query ? `?${query}` : ''}`));
      },
      updateRecurrenceOccurrence(orgId, seriesId, occurrenceId, action) {
        return request(orgPath(orgId, `/recurrence-series/${enc(seriesId)}/occurrences/${enc(occurrenceId)}/${enc(action)}`), { method: 'POST', body: {} });
      },
      async getData(orgId, id){
        return (await request(collectionPath(orgId, normalizedCollection, id)))?.document?.data || null;
      },
      setField(orgId, id, field, value, metadata = {}) {
        return documents.setField(orgId, normalizedCollection, id, field, value, metadata);
      },
      patchFields(orgId, id, fields, metadata = {}) {
        return documents.patchFields(orgId, normalizedCollection, id, fields, metadata);
      },
      removeField(orgId, id, field, metadata = {}) {
        return documents.removeField(orgId, normalizedCollection, id, field, metadata);
      },
      uploadFieldFile(orgId, id, field, file, options = {}) {
        return documents.uploadFieldFile(orgId, normalizedCollection, id, field, file, options);
      }
    };
  }

  const branches = {
    list(orgId){
      return request(orgPath(orgId, '/branch')).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, documents: [], branches: [], missing: true };
        throw error;
      });
    },
    get(orgId, branchId){
      return request(orgPath(orgId, `/branch/${enc(branchId)}`)).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, document: localDocument(branchId || 'default'), data: {}, missing: true };
        throw error;
      });
    },
    save(orgId, branchId, data, metadata = {}) {
      return request(orgPath(orgId, `/branch/${enc(branchId)}`), {
        method: 'PUT',
        body: { data: data || {}, metadata: { kind: 'branch', ...(metadata || {}) } }
      }).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, document: localDocument(branchId || 'default', data || {}, { kind: 'branch', ...(metadata || {}) }), missing: true };
        throw error;
      });
    },
    patch(orgId, branchId, data, metadata = {}) {
      return request(orgPath(orgId, `/branch/${enc(branchId)}`), {
        method: 'PATCH',
        body: { data: data || {}, metadata: metadata || {} }
      }).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, document: localDocument(branchId || 'default', data || {}, metadata || {}), missing: true };
        throw error;
      });
    },
    modules: {
      get(orgId, branchId, moduleId){
        return request(orgPath(orgId, `/branch/${enc(branchId)}/modules/${enc(moduleId)}`)).catch((error) => {
          if (isMissingRecord(error)) {
            return { ok: true, module: localModule(moduleId) };
          }
          throw error;
        });
      },
      list(orgId, branchId){
        return request(orgPath(orgId, `/branch/${enc(branchId)}/modules`)).catch((error) => {
          if (isMissingRecord(error)) return { ok: true, modules: [], documents: [], missing: true };
          throw error;
        });
      },
      save(orgId, branchId, moduleId, data, metadata = {}) {
        return request(orgPath(orgId, `/branch/${enc(branchId)}/modules/${enc(moduleId)}`), {
          method: 'PUT',
          body: { data: data || {}, metadata: metadata || {} }
        }).catch((error) => {
          if (isMissingRecord(error)) return { ok: true, module: localModule(moduleId, data || {}, metadata || {}) };
          throw error;
        });
      },
      // Shallow-merges the given data keys into the module (server PATCH),
      // leaving every other key untouched.
      patch(orgId, branchId, moduleId, data, metadata = {}) {
        return request(orgPath(orgId, `/branch/${enc(branchId)}/modules/${enc(moduleId)}`), {
          method: 'PATCH',
          body: { data: data || {}, metadata: metadata || {} }
        }).catch((error) => {
          if (isMissingRecord(error)) return { ok: true, module: localModule(moduleId, data || {}, metadata || {}) };
          throw error;
        });
      }
    }
  };

  // ---- Photos that may wait on the device (docs/architecture/offline.md, "Photos and files") ----
  // An upload that does not replace a slot names its own record ("media_" + 16 hex, the server's format), so the
  // same file sent again to the same owner replaces the record instead of adding a second one, and a photo queued
  // without a connection is the same record in the grid, in the project's photo list and on the server.
  const uploadIds = new WeakMap();
  function newMediaId(){
    const bytes = new Uint8Array(8);
    if (root.crypto?.getRandomValues) root.crypto.getRandomValues(bytes); else bytes.forEach((_, index) => { bytes[index] = Math.floor(Math.random() * 256); });
    return `media_${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  }
  function uploadIdFor(file, owner){
    if (!file || typeof file !== 'object') return newMediaId();
    if (!uploadIds.has(file)) uploadIds.set(file, new Map());
    const ids = uploadIds.get(file);
    if (!ids.has(owner)) ids.set(owner, newMediaId());
    return ids.get(owner);
  }
  // When a photo was taken: what the caller knows (the camera's shot time), else the file's own time.
  function takenAtFor(file, given){
    const now = Date.now();
    const time = given != null && given !== '' ? new Date(given).getTime() : Number(file?.lastModified);
    return new Date(Number.isFinite(time) && time > 0 && time <= now + 86400000 ? time : now).toISOString();
  }
  // Signed picture URLs this page was given (media.noteDirect), and the file route each one stands in for.
  const directMedia = new Map();
  const directRoutes = new Map();
  // A direct URL that fails (it ran out while the page sat open, or the file is only on the route) is traded once
  // for its file route, before the app's own error handling sees a failure that is not one.
  if (root.document?.addEventListener) root.document.addEventListener('error', (event) => {
    const image = event.target;
    if (!image || image.tagName !== 'IMG') return;
    const known = directRoutes.get(image.getAttribute('src') || '');
    if (!known) return;
    directMedia.delete(known.key);
    directRoutes.delete(image.getAttribute('src'));
    event.stopImmediatePropagation();
    image.src = known.route;
  }, true);
  const OFFLINE_THUMBNAIL_EDGE = 640;
  const OFFLINE_THUMBNAIL_VARIANTS = ['thumb_320', 'thumb_640'];
  const SERVER_THUMBNAIL_MIN_EDGE = 1024;
  const OFFLINE_ORIGINAL_MAX_BYTES = 8 * 1024 * 1024;
  // A JPEG copy of a picture, at most `edge` pixels on its longer side, drawn the way the picture is shown (EXIF
  // orientation applied). Resolves { blob, width, height } with the picture's own size, or null when this browser
  // cannot decode the file.
  async function smallImageCopy(file, edge = OFFLINE_THUMBNAIL_EDGE){
    let source = null, release = () => {};
    try {
      if (typeof root.createImageBitmap === 'function') {
        try { source = await root.createImageBitmap(file, { imageOrientation: 'from-image' }); release = () => source.close?.(); } catch (_) { source = null; }
      }
      if (!source) {
        const objectUrl = URL.createObjectURL(file);
        release = () => URL.revokeObjectURL(objectUrl);
        source = await new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('undecodable')); image.src = objectUrl; });
      }
      const width = source.naturalWidth || source.width, height = source.naturalHeight || source.height;
      if (!width || !height) return null;
      const scale = Math.min(1, edge / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
      return blob ? { blob, width, height } : null;
    } catch (_) {
      return null;
    } finally {
      release();
    }
  }
  // Photos made smaller before upload (media.upload's `resize`; docs/architecture/media-direct.md#before-upload).
  const UPLOAD_RESIZE_DEFAULT = { enabled: true, maxEdge: 2560, quality: 0.85 };
  // The setting for one upload, or null when it is sent as it is. `option` is the caller's `resize`.
  function uploadResizeSetting(option){
    if (!option) return null;
    const page = APP.mediaUpload && typeof APP.mediaUpload === 'object' ? APP.mediaUpload : {};
    const own = typeof option === 'object' ? option : {};
    const pick = (...values) => values.find((value) => value !== undefined && value !== null && value !== '');
    if (pick(own.enabled, page.resize_photos, page.enabled, UPLOAD_RESIZE_DEFAULT.enabled) === false) return null;
    const edge = Number(pick(own.maxEdge, own.max_edge, page.max_edge, page.maxEdge, UPLOAD_RESIZE_DEFAULT.maxEdge));
    const quality = Number(pick(own.quality, page.quality, UPLOAD_RESIZE_DEFAULT.quality));
    return {
      maxEdge: Math.max(640, Math.min(8000, Math.round(Number.isFinite(edge) ? edge : UPLOAD_RESIZE_DEFAULT.maxEdge))),
      quality: Math.max(0.5, Math.min(1, Number.isFinite(quality) ? quality : UPLOAD_RESIZE_DEFAULT.quality))
    };
  }
  // The photo to send: the file itself unless it is a JPEG, PNG or WebP longer than `maxEdge` on a side, then a
  // copy scaled down to it, drawn upright (EXIF orientation applied; the copy carries no EXIF data) and encoded in
  // the same format. Anything else (a GIF, an SVG, a HEIC, a video, a document), a picture this browser cannot
  // decode and a copy that came out no smaller are sent as they are. Never rejects.
  async function resizedPhoto(file, setting){
    const type = cleanText(file?.type).toLowerCase();
    if (!setting || !/^image\/(jpeg|png|webp)$/.test(type) || typeof document === 'undefined') return file;
    let source = null, release = () => {};
    try {
      if (typeof root.createImageBitmap === 'function') {
        try { source = await root.createImageBitmap(file, { imageOrientation: 'from-image' }); release = () => source.close?.(); } catch (_) { source = null; }
      }
      if (!source) {
        const objectUrl = URL.createObjectURL(file);
        release = () => URL.revokeObjectURL(objectUrl);
        source = await new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('undecodable')); image.src = objectUrl; });
      }
      const width = source.naturalWidth || source.width, height = source.naturalHeight || source.height;
      if (!width || !height || Math.max(width, height) <= setting.maxEdge) return file;
      const scale = setting.maxEdge / Math.max(width, height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, setting.quality));
      // A browser that cannot encode the format answers with a PNG: keep the file rather than change its type.
      if (!blob || blob.type !== type || blob.size >= file.size) return file;
      return new File([blob], file.name || 'photo', { type, lastModified: file.lastModified || Date.now() });
    } catch (_) {
      return file;
    } finally {
      release();
    }
  }
  // A queued photo's original leaves the device once it is uploaded. This keeps a small copy under the thumbnail
  // URLs the grid and the feed ask for, so the picture stays on the device without being downloaded again. A
  // picture the server makes no thumbnails for (small, GIF, SVG) is shown from its original, so that is kept.
  async function keepOfflineCopy(orgId, record, file){
    const put = root.PlatformOffline?.media?.put;
    const id = cleanText(record?.id);
    const type = cleanText(file?.type).toLowerCase();
    if (typeof put !== 'function' || !id || !type.startsWith('image/')) return [];
    const target = (variant) => { const parsed = new URL(media.fileUrl(orgId, id, variant), location.href); return parsed.pathname + parsed.search; };
    const keepOriginal = () => (file.size <= OFFLINE_ORIGINAL_MAX_BYTES ? [put(target('original'), file, { fixed: false })] : []);
    try {
      let puts;
      if (type === 'image/svg+xml' || type === 'image/gif') puts = keepOriginal();
      else {
        const copy = await smallImageCopy(file);
        if (!copy) return [];
        puts = Math.max(copy.width, copy.height) >= SERVER_THUMBNAIL_MIN_EDGE
          ? OFFLINE_THUMBNAIL_VARIANTS.map((variant) => put(target(variant), copy.blob))
          : keepOriginal();
      }
      return await Promise.all(puts.map((pending) => Promise.resolve(pending).catch(() => false)));
    } catch (_) {
      return [];
    }
  }
  // What a person can do about an upload the device could not keep.
  function offlineUploadError(error){
    const code = cleanText(error?.data?.error || error?.data?.code);
    if (code === 'offline_storage_full') {
      error.code = code;
      error.message = root.PlatformLanguage?.text?.('platform-api', 'offline_storage_full', 'This device is out of space, so this was not saved. Connect to the internet so the photos that are waiting can upload, or lower the picture storage in the offline settings.')
        ?? 'This device is out of space, so this was not saved. Connect to the internet so the photos that are waiting can upload, or lower the picture storage in the offline settings.';
    } else if (code === 'offline_unavailable') {
      error.code = code;
      error.message = root.PlatformLanguage?.text?.('platform-api', 'offline_upload_unavailable', 'There is no connection, and this file cannot wait on this device. Try again when you are back online.')
        ?? 'There is no connection, and this file cannot wait on this device. Try again when you are back online.';
    }
    return error;
  }

  const media = {
    newId: newMediaId,
    smallImageCopy,
    list(orgId, options = {}){
      const params = new URLSearchParams();
      const projectId = options.projectId || options.project_id;
      const tags = Array.isArray(options.tags) ? options.tags.join(',') : options.tags;
      if (projectId) params.set('project_id', projectId);
      if (tags) params.set('tags', tags);
      if (options.tagMode || options.tag_mode) params.set('tag_mode', options.tagMode || options.tag_mode);
      const query = params.toString();
      return request(orgPath(orgId, `/media${query ? `?${query}` : ''}`)).then((result) => media.noteDirect(orgId, result));
    },
    get(orgId, mediaId){ return request(orgPath(orgId, `/media/${enc(mediaId)}`)).then((result) => media.noteDirect(orgId, result)); },
    updateTags(orgId, mediaId, tags){
      return request(orgPath(orgId, `/media/${enc(mediaId)}`), { method:'PATCH', body:{ tags:Array.isArray(tags) ? tags : [] } });
    },
    // Pins a photo to the top of its project's Photos tab (metadata.pinned, pinned_at), or unpins it.
    setPinned(orgId, mediaId, pinned){
      return request(orgPath(orgId, `/media/${enc(mediaId)}`), { method:'PATCH', body:{ pinned: pinned === true } });
    },
    // A photo with no project: `state` is trash, restore or delete. One on a project is trashed in the project's list.
    trash(orgId, mediaId, state){
      return request(orgPath(orgId, `/media/${enc(mediaId)}/trash`), { method:'POST', body:{ state } });
    },
    rename(orgId, mediaId, name){
      return request(orgPath(orgId, `/media/${enc(mediaId)}`), { method:'PATCH', body:{ name: cleanText(name) } });
    },
    /*
     * `options.resize`: make a photo smaller on the device before it is sent (resizedPhoto above). Off unless the
     * caller asks: `true` uses the setting (media.uploadResize, 2560 px and quality 0.85 unless the page's
     * `__APP.mediaUpload` says otherwise), an object overrides it for this upload. Only for photos people take or
     * pick to show. Never for an upload whose file is the record (a document, a signed file, a measurement
     * artifact, a logo, something the photo editor saved): those send the file as it is.
     */
    upload(orgId, file, options = {}){
      const setting = uploadResizeSetting(options.resize);
      if (!setting) return media.sendUpload(orgId, file, file, options);
      return resizedPhoto(file, setting).then((sent) => media.sendUpload(orgId, file, sent, options));
    },
    get uploadResize(){ return uploadResizeSetting(true); },
    resizedPhoto(file, options = true){ const setting = uploadResizeSetting(options); return setting ? resizedPhoto(file, setting) : Promise.resolve(file); },
    // `file` is what the person chose (it names the upload, so a retry is the same record); `sent` is what leaves.
    sendUpload(orgId, file, sent, options = {}){
      const fd = new FormData();
      fd.append(options.fileField || 'file', sent);
      const appendText = (key, value) => {
        if (value === undefined || value === null || value === '') return;
        fd.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
      };
      // A slot upload (a logo, an avatar) is named by its slot on the server; every other upload names itself.
      const replacesSlot = [true, 'true', 1, '1'].includes(options.replaceSlot ?? options.replace_slot);
      const owner = [options.ownerType || options.owner_type, options.ownerId || options.owner_id, options.slot].map(cleanText).join('|');
      const visual = /^(image|video)\//i.test(cleanText(file?.type));
      const metadata = !replacesSlot && visual
        ? { ...(options.metadata || {}), taken_at: cleanText(options.metadata?.taken_at) || takenAtFor(file, options.takenAt ?? options.taken_at) }
        : options.metadata;
      appendText('id', cleanText(options.id) || (replacesSlot ? '' : uploadIdFor(file, owner)));
      appendText('owner_type', options.ownerType || options.owner_type);
      appendText('owner_id', options.ownerId || options.owner_id);
      appendText('slot', options.slot);
      appendText('collection', options.collection);
      appendText('scope', options.scope);
      appendText('replace_slot', options.replaceSlot ?? options.replace_slot);
      appendText('thumbnails', options.thumbnails);
      appendText('compression', options.compression);
      appendText('markup', options.markup);
      appendText('metadata', metadata);
      appendText('processing', options.processing);
      // Without a connection the offline worker keeps a photo and answers as the server would; `queued` then
      // names the waiting change (PlatformOffline.pending, retry, discard).
      let queued = '';
      return request(orgPath(orgId, '/media'), { method: 'POST', body: fd, ...(options.signal ? { signal: options.signal } : {}), ...(typeof options.onProgress === 'function' ? { onProgress: options.onProgress } : {}), onResponse: (response) => { queued = cleanText(response.headers.get('X-FM-Offline-Queued')); } })
        .then((result) => {
          if (queued && result && typeof result === 'object') {
            result.queued = queued;
            // Resolves when the small copy is kept. Not enumerable: an upload answer may be copied or posted on.
            Object.defineProperty(result, 'offlineCopy', { value: keepOfflineCopy(orgId, result.media || result, file), enumerable: false });
          }
          return result;
        }, (error) => { throw offlineUploadError(error); });
    },
    /*
     * Build a storable document field reference from a media upload response.
     *
     * Field reference shape:
     *   {
     *     kind: 'media_reference',
     *     media_id,
     *     variant: 'original',
     *     field,
     *     owner: { collection, id, field },
     *     file_name,
     *     content_type,
     *     size_bytes,
     *     variants: ['original', 'thumb_320', ...],
     *     metadata,
     *     uploaded_at,
     *     updated_at
     *   }
     *
     * Store this object directly on any core document field for single files, or
     * inside an array for repeatable file fields. Use media.fileUrlFromReference()
     * to turn it back into a downloadable URL.
     */
    referenceFromUpload(uploadResult, extra = {}){
      const item = uploadResult?.media || uploadResult || {};
      const variants = item.variants && typeof item.variants === 'object' ? item.variants : {};
      return media.normalizeReference({
        kind: 'media_reference',
        media_id: item.id || item.media_id,
        variant: extra.variant || 'original',
        file_name: item.file_name || extra.file_name || '',
        content_type: item.content_type || extra.content_type || '',
        size_bytes: item.size_bytes || extra.size_bytes || 0,
        variants: Object.keys(variants),
        owner: item.owner || extra.owner || {},
        field: extra.field || item.owner?.slot || '',
        uploaded_at: item.created_at || nowIso(),
        updated_at: item.updated_at || nowIso(),
        tags: Array.isArray(item.tags) ? item.tags : (Array.isArray(item.metadata?.tags) ? item.metadata.tags : []),
        metadata: { ...(item.metadata || {}), ...(extra.metadata || {}) },
        ...extra
      });
    },
    fileUrl(orgId, mediaId, variant = 'original'){
      return url(orgPath(orgId, `/media/${enc(mediaId)}/file?variant=${enc(variant)}`));
    },
    fileUrlFromReference(orgId, reference, variant = null){
      const ref = media.normalizeReference(reference);
      return media.fileUrl(orgId, ref.media_id, variant || ref.variant || 'original');
    },
    fetchReference(orgId, reference, variant = null, options = {}){
      return fetch(media.fileUrlFromReference(orgId, reference, variant), {
        ...options,
        credentials: options.credentials || 'include',
        headers: { Accept: '*/*', ...(options.headers || {}) }
      });
    },
    /*
     * Pictures read straight from storage (docs/architecture/media-direct.md).
     *
     * A media record the server has just allowed this person to read may carry `direct_urls`: short-lived signed
     * URLs for its image variants (`thumb_160`, `thumb_320`, `thumb_640`, `display`, `original`). noteDirect()
     * remembers them for this page; imageUrl() gives the direct URL while it is still good, and the file route
     * otherwise. Only for an <img src> or a CSS image: the bucket answers no CORS headers, so anything that
     * reads the bytes (fetch, a canvas, <img crossorigin>, a download) uses fileUrl(). Never store what
     * imageUrl() returns: it stops working within hours.
     */
    noteDirect(orgId, records){
      const list = Array.isArray(records) ? records : (Array.isArray(records?.media) ? records.media : [records?.media || records]);
      list.forEach((record) => {
        const id = cleanText(record?.id || record?.media_id);
        const urls = record?.direct_urls;
        if (!id || !urls || typeof urls !== 'object') return;
        // A picture keeps the address this page already has while it is good for ten more minutes: a later read
        // (a background refresh after the signing window turned) must not change what is on screen.
        const key = `${cleanText(orgId)}|${id}`;
        const held = directMedia.get(key);
        if (held && held.until * 1000 - Date.now() > 600000) return;
        directMedia.set(key, { urls, until: Number(record.direct_urls_until) || 0 });
      });
      return records;
    },
    imageUrl(orgId, mediaId, variant = 'thumb_320'){
      const route = media.fileUrl(orgId, mediaId, variant);
      const entry = directMedia.get(`${cleanText(orgId)}|${cleanText(mediaId)}`);
      if (!entry || entry.until * 1000 - Date.now() < 60000 || root.navigator?.onLine === false || root.navigator?.serviceWorker?.controller) return route;
      const direct = cleanText(entry.urls[/^display_\d+$/.test(variant) ? 'display' : variant]);
      if (!direct) return route;
      directRoutes.set(direct, { route, key: `${cleanText(orgId)}|${cleanText(mediaId)}` });
      return direct;
    },
    originalUrl(orgId, mediaId){ return media.fileUrl(orgId, mediaId, 'original'); },
    variantUrl(orgId, mediaId, variant){ return media.fileUrl(orgId, mediaId, variant); },
    thumbnailUrl(orgId, mediaId, size = 320){
      return media.fileUrl(orgId, mediaId, `thumb_${parseInt(size, 10) || 320}`);
    },
    markupThumbnailUrl(orgId, mediaId, size = 320, revision = ''){
      const src = media.fileUrl(orgId, mediaId, `thumb_${parseInt(size, 10) || 320}_markup`);
      return cleanText(revision) ? `${src}&v=${enc(revision)}` : src;
    },
    markupLayerId(slot = 'default'){
      return `markup_${cleanText(slot || 'default').toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'default'}`;
    },
    emptyReference(mediaId, extra = {}){
      return {
        media_id: cleanText(mediaId),
        variant: 'original',
        markup: {},
        renditions: {},
        metadata: {},
        ...extra
      };
    },
    normalizeReference(reference = {}){
      const mediaId = cleanText(reference.media_id || reference.mediaId || reference.id);
      return media.emptyReference(mediaId, {
        ...reference,
        media_id: mediaId,
        markup: reference.markup && typeof reference.markup === 'object' ? reference.markup : {},
        renditions: reference.renditions && typeof reference.renditions === 'object' ? reference.renditions : {},
        metadata: reference.metadata && typeof reference.metadata === 'object' ? reference.metadata : {}
      });
    },
    getMarkup(orgId, mediaId, layerId = 'default'){
      return request(orgPath(orgId, `/media/${enc(mediaId)}/markup/${enc(media.markupLayerId(layerId))}`));
    },
    saveMarkup(orgId, mediaId, layerId = 'default', data = {}, metadata = {}){
      return request(orgPath(orgId, `/media/${enc(mediaId)}/markup/${enc(media.markupLayerId(layerId))}`), {
        method: 'PUT',
        body: { data: data || {}, metadata: metadata || {} }
      });
    }
  };

  function isBrandingMediaItem(item = {}){
    const owner = objectValue(item.owner);
    const meta = objectValue(item.metadata);
    const scope = cleanText(item.scope).toLowerCase();
    const collection = cleanText(item.collection).toLowerCase();
    const slot = cleanText(owner.slot || item.slot).toLowerCase();
    const purpose = cleanText(meta.purpose || meta.branding_purpose || meta.type).toLowerCase();
    return cleanText(owner.type).toLowerCase() === 'organization'
      && (
        scope === 'branding'
        || collection === 'branding'
        || slot.includes('logo')
        || slot.includes('brand')
        || purpose.includes('brand')
        || purpose.includes('logo')
      );
  }

  const brandingMedia = {
    async list(orgId, options = {}){
      const result = await media.list(orgId);
      const items = Array.isArray(result?.media) ? result.media : [];
      const imageOnly = options.imageOnly !== false;
      const filtered = items.filter((item) => {
        const kind = cleanText(item.kind || item.media_type || item.type).toLowerCase();
        const contentType = cleanText(item.content_type || item.mime_type).toLowerCase();
        return isBrandingMediaItem(item)
          && (!imageOnly || kind === 'image' || contentType.startsWith('image/'));
      });
      return { ok: true, media: filtered };
    },
    upload(orgId, file, options = {}){
      return media.upload(orgId, file, {
        ...options,
        ownerType: 'organization',
        ownerId: orgId,
        collection: 'branding',
        scope: 'branding',
        slot: options.slot || 'branding_media',
        thumbnails: options.thumbnails ?? true,
        compression: options.compression,
        metadata: {
          purpose: options.purpose || 'branding_asset',
          ...(options.metadata || {})
        }
      });
    },
    imageRef(orgId, item = {}, extra = {}){
      const ref = media.referenceFromUpload({ media: item }, extra);
      const variants = item.variants && typeof item.variants === 'object' ? item.variants : {};
      const label = cleanText(item.metadata?.label || item.file_name || extra.label || extra.alt || 'Branding image');
      return {
        ...ref,
        id: ref.media_id,
        media_id: ref.media_id,
        src: media.fileUrl(orgId, ref.media_id, 'original'),
        thumb: media.fileUrl(orgId, ref.media_id, variants.thumb_320 ? 'thumb_320' : 'original'),
        alt: label,
        label
      };
    }
  };

  const mediaStorage = (() => {
    const listeners = new Set();
    const cache = new Map();
    const fallbackKey = (orgId) => `fm_media_storage_usage_v1:${cleanText(orgId)}`;
    const toBytes = (value) => Math.max(0, Math.round(Number(value || 0)));
    const toSignedBytes = (value) => Math.round(Number(value || 0));
    function normalizeUsage(result = {}, orgId = ''){
      const source = result?.usage && typeof result.usage === 'object' ? result.usage : result;
      return {
        ok: result?.ok !== false,
        org_id: cleanText(source.org_id || source.orgId || orgId),
        used_bytes: toBytes(source.used_bytes || source.usedBytes || source.media_bytes || source.total_bytes || source.bytes),
        updated_at: cleanText(source.updated_at || source.updatedAt || nowIso()),
        source: cleanText(result?.source || source.source || '')
      };
    }
    function localUsage(orgId){
      let parsed = {};
      try { parsed = JSON.parse(root.localStorage?.getItem(fallbackKey(orgId)) || '{}') || {}; } catch (_) {}
      return normalizeUsage({ ...parsed, source: parsed.source || 'local' }, orgId);
    }
    function saveLocalUsage(orgId, usage){
      const normalized = normalizeUsage(usage, orgId);
      try { root.localStorage?.setItem(fallbackKey(orgId), JSON.stringify(normalized)); } catch (_) {}
      cache.set(cleanText(orgId), normalized);
      notify(normalized);
      return normalized;
    }
    function notify(usage){
      listeners.forEach((fn) => {
        try { fn(usage); } catch (_) {}
      });
      try { root.dispatchEvent(new CustomEvent('fm:media-storage:updated', { detail: usage })); } catch (_) {}
    }
    return {
      GB_BYTES,
      bytesFromGB(gb){ return Math.max(0, Number(gb || 0) * GB_BYTES); },
      formatBytes(bytes = 0){
        const value = Number(bytes || 0);
        if (value >= GB_BYTES) return `${(value / GB_BYTES).toFixed(value >= 10 * GB_BYTES ? 1 : 2).replace(/\.0+$/, '')} GB`;
        if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(value >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
        if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
        return `${Math.max(0, Math.round(value))} B`;
      },
      current(orgId){ return cache.get(cleanText(orgId)) || localUsage(orgId); },
      async get(orgId, options = {}){
        const oid = cleanText(orgId);
        if (!oid) return normalizeUsage({}, oid);
        if (cache.has(oid) && !options.refresh) return cache.get(oid);
        try {
          const result = await request(orgPath(oid, '/media/storage'));
          const usage = normalizeUsage(result, oid);
          cache.set(oid, usage);
          saveLocalUsage(oid, usage);
          return usage;
        } catch (error) {
          if (!isMissingRecord(error) && Number(error?.status || 0) !== 0) console.warn('Media storage usage unavailable; using local estimate.', error);
          const usage = localUsage(oid);
          cache.set(oid, usage);
          return usage;
        }
      },
      async increment(orgId, deltaBytes = 0, metadata = {}){
        const oid = cleanText(orgId);
        const delta = toSignedBytes(deltaBytes);
        if (!oid || !delta) return this.current(oid);
        try {
          const result = await request(orgPath(oid, '/media/storage'), {
            method: 'POST',
            body: { delta_bytes: delta, metadata: metadata || {} }
          });
          const usage = normalizeUsage(result, oid);
          saveLocalUsage(oid, usage);
          return usage;
        } catch (error) {
          if (!isMissingRecord(error) && Number(error?.status || 0) !== 0) console.warn('Media storage increment unavailable; using local estimate.', error);
          const current = localUsage(oid);
          return saveLocalUsage(oid, {
            ...current,
            used_bytes: Math.max(0, current.used_bytes + delta),
            updated_at: nowIso(),
            source: 'local_estimate'
          });
        }
      },
      onChange(fn){
        if (typeof fn !== 'function') return () => {};
        listeners.add(fn);
        return () => listeners.delete(fn);
      }
    };
  })();

  const appFlags = (() => {
    let cache = null;
    let cacheOrgId = '';
    let pending = null;
    let pendingOrgId = '';
    function normalizeEnabled(value){
      const enabled = {};
      const source = value && typeof value === 'object' ? value : {};
      Object.entries(source).forEach(([group, flags]) => {
        enabled[group] = Array.isArray(flags) ? flags.map(cleanText).filter(Boolean) : [];
      });
      return enabled;
    }
    function hasIn(enabled, group, flag){
      return (enabled?.[group] || []).includes(flag);
    }
    function normalizePlacements(value){
      const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
      const allowed = new Set(['sidebar', 'more', 'settings', 'hidden']);
      return Object.fromEntries(Object.entries(source).map(([id, placement]) => [cleanText(id).toLowerCase(), cleanText(placement).toLowerCase()]).filter(([id, placement]) => id && allowed.has(placement)));
    }
    // The order of the apps pinned to the left column; the first is the home app (GP-52).
    function normalizeAppOrder(value){
      return [...new Set((Array.isArray(value) ? value : []).map((id) => cleanText(id).toLowerCase()).filter(Boolean))];
    }
    // The organization's project tab order and pills (docs/architecture/project-tab-guides.md).
    function normalizeProjectTabs(value){
      const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
      const order = [...new Set((Array.isArray(source.order) ? source.order : []).map((id) => cleanText(id).toLowerCase()).filter(Boolean))];
      const pills = Object.fromEntries(Object.entries(source.pills && typeof source.pills === 'object' ? source.pills : {})
        .map(([id, pill]) => [cleanText(id).toLowerCase(), cleanText(pill).toLowerCase()])
        .filter(([id, pill]) => id && ['new', 'coming_soon'].includes(pill)));
      return { order, pills };
    }
    function stateFromResult(orgId, result = {}){
      return {
        org_id: orgId,
        enabled: normalizeEnabled(result?.enabled),
        raw: result?.raw && typeof result.raw === 'object' ? result.raw : {},
        available: result?.available && typeof result.available === 'object' ? result.available : {},
        raw_variants: result?.raw_variants && typeof result.raw_variants === 'object' ? result.raw_variants : {},
        effective: result?.effective && typeof result.effective === 'object' ? result.effective : {},
        effective_variants: result?.effective_variants && typeof result.effective_variants === 'object' ? result.effective_variants : {},
        app_placements: normalizePlacements(result?.app_placements),
        app_order: normalizeAppOrder(result?.app_order),
        project_tabs: normalizeProjectTabs(result?.project_tabs),
        definitions: Array.isArray(result?.definitions) ? result.definitions : [],
        variant_definitions: Array.isArray(result?.variant_definitions) ? result.variant_definitions : [],
        disabled_reasons: result?.disabled_reasons && typeof result.disabled_reasons === 'object' ? result.disabled_reasons : {},
        variant_disabled_reasons: result?.variant_disabled_reasons && typeof result.variant_disabled_reasons === 'object' ? result.variant_disabled_reasons : {},
        missing: result?.missing === true,
        test_admin: result?.test_admin === true,
        loaded_at: new Date().toISOString()
      };
    }
    function assertSubmittedFlagsAccepted(result = {}, submitted = {}) {
      const raw = result?.raw && typeof result.raw === 'object' ? result.raw : {};
      const effective = result?.effective && typeof result.effective === 'object' ? result.effective : {};
      const definitions = Array.isArray(result?.definitions) ? result.definitions : [];
      const knownKeys = new Set(definitions.map((definition) => cleanText(definition.key || `${definition.group}.${definition.flag}`)).filter(Boolean));
      const source = submitted && typeof submitted === 'object' ? submitted : {};
      const rejected = [];
      const valuesMatch = (expected, actual) => {
        if (typeof expected === 'number') return Number(actual) === expected;
        return String(actual ?? '') === String(expected ?? '');
      };
      Object.entries(source).forEach(([group, flags]) => {
        if (!flags || typeof flags !== 'object' || Array.isArray(flags)) return;
        Object.entries(flags).forEach(([flag, value]) => {
          const rawValue = raw?.[group]?.[flag];
          const effectiveValue = effective?.[group]?.[flag];
          if (typeof value === 'boolean') {
            if (value === true && rawValue !== true) rejected.push(`${group}.${flag}`);
            if (value === false && (rawValue === true || effectiveValue === true)) rejected.push(`${group}.${flag}`);
            return;
          }
          if (!valuesMatch(value, rawValue) && !valuesMatch(value, effectiveValue)) rejected.push(`${group}.${flag}`);
        });
      });
      if (rejected.length) {
        const missingDefinition = rejected.find((key) => !knownKeys.has(key));
        if (missingDefinition) {
          throw new Error(`The running API does not know the ${missingDefinition} feature flag yet. Restart the v1 API server so it loads the latest app flag registry, then reload Developer Settings and save again.`);
        }
        throw new Error(`Feature flag was not saved by the API: ${rejected[0]}. Reload Developer Settings and try again.`);
      }
    }
    return {
      current(){ return cache; },
      async load(orgId, options = {}){
        const normalizedOrgId = cleanText(orgId);
        if (!normalizedOrgId) return null;
        if (cache && cacheOrgId === normalizedOrgId && !options.refresh) return cache;
        if (pending && pendingOrgId === normalizedOrgId && !options.refresh) return pending;
        pendingOrgId = normalizedOrgId;
        pending = request(orgPath(normalizedOrgId, '/app-flags')).catch((error) => {
          if (isMissingRecord(error)) {
            return {
              ok: true,
              enabled: {
                platform: ['lead_import', 'website_embed_import', 'settings_forms', 'scheduling', 'project_photos', 'proposals', 'materials', 'top_bar', 'user_modals', 'storage_limits', 'customer_portal', 'customer_portal_media', 'purchasable_storage'],
                email: ['inbound_lead_import'],
                canvassing: ['app'],
                firstmeasure: ['bonus_upfront_match', 'gutter_reports', 'report_orders', 'report_cancellations', 'report_followup', 'instant_reports']
              },
              raw: {
                platform: {
                  storage_limits: true,
                  customer_portal: true,
                  customer_portal_media: true,
                  purchasable_storage: true,
                  free_storage_gb: 1
                }
              },
              missing: true
            };
          }
          throw error;
        }).then((result) => {
          cacheOrgId = normalizedOrgId;
          cache = stateFromResult(normalizedOrgId, result);
          return cache;
        }).finally(() => {
          pending = null;
          pendingOrgId = '';
        });
        return pending;
      },
      async update(orgId, flags = {}){
        const normalizedOrgId = cleanText(orgId);
        if (!normalizedOrgId) return null;
        const result = await request(orgPath(normalizedOrgId, '/app-flags'), {
          method: 'PUT',
          body: { app_flags: flags || {} }
        });
        assertSubmittedFlagsAccepted(result, flags);
        cacheOrgId = normalizedOrgId;
        cache = stateFromResult(normalizedOrgId, result);
        return cache;
      },
      // `order` (optional) is the pinned apps' order, saved with the placements.
      async updatePlacements(orgId, placements = {}, order){
        const normalizedOrgId = cleanText(orgId);
        if (!normalizedOrgId) return null;
        const result = await request(orgPath(normalizedOrgId, '/app-flags'), {
          method: 'PUT',
          body: { app_placements: normalizePlacements(placements), ...(Array.isArray(order) ? { app_order: normalizeAppOrder(order) } : {}) }
        });
        cacheOrgId = normalizedOrgId;
        cache = stateFromResult(normalizedOrgId, result);
        return cache;
      },
      // Shows placements before they are saved (the portal saves them right
      // after, and puts the confirmed ones back if that fails). Local only.
      applyPlacements(placements = {}, order){
        if (!cache) return null;
        cache = { ...cache, app_placements: normalizePlacements(placements), ...(Array.isArray(order) ? { app_order: normalizeAppOrder(order) } : {}) };
        return cache;
      },
      appOrder(){
        return cache?.app_order || [];
      },
      projectTabs(){
        return cache?.project_tabs || { order: [], pills: {} };
      },
      placement(appId, fallback = 'sidebar'){
        return cache?.app_placements?.[cleanText(appId).toLowerCase()] || fallback;
      },
      has(group, flag){
        const groupKey = cleanText(group);
        const flagKey = cleanText(flag);
        const effective = cache?.effective?.[groupKey]?.[flagKey];
        if (typeof effective === 'boolean') return effective;
        const raw = cache?.raw?.[groupKey]?.[flagKey];
        if (typeof raw === 'boolean') return raw;
        if (hasIn(cache?.enabled, groupKey, flagKey)) return true;
        return false;
      },
      value(group, flag, fallback = null){
        const groupKey = cleanText(group);
        const flagKey = cleanText(flag);
        const effective = cache?.effective?.[groupKey]?.[flagKey];
        if (effective !== undefined) return effective;
        const raw = cache?.raw?.[groupKey]?.[flagKey];
        return raw !== undefined ? raw : fallback;
      },
      reason(group, flag){
        return cache?.disabled_reasons?.[`${cleanText(group)}.${cleanText(flag)}`] || null;
      },
      variant(family, fallback = null){
        const key = cleanText(family);
        const effective = cache?.effective_variants?.[key];
        if (effective !== undefined && effective !== null && effective !== '') return effective;
        const raw = cache?.raw_variants?.[key];
        return raw !== undefined && raw !== null && raw !== '' ? raw : fallback;
      },
      variantReason(family){
        return cache?.variant_disabled_reasons?.[cleanText(family)] || null;
      },
      any(pairs = []){
        return pairs.some((pair) => Array.isArray(pair) && hasIn(cache?.enabled, cleanText(pair[0]), cleanText(pair[1])));
      }
    };
  })();

  const capabilities = (() => {
    let cache = null;
    let cacheOrgId = '';
    let pending = null;
    let pendingOrgId = '';
    function normalizeState(orgId, result){
      const definitions = Array.isArray(result?.definitions) ? result.definitions : [];
      const byKey = {};
      definitions.forEach((definition) => { if (definition?.key) byKey[definition.key] = definition; });
      return {
        org_id: orgId,
        definitions,
        definitions_by_key: byKey,
        raw: result?.raw && typeof result.raw === 'object' ? result.raw : {},
        effective: result?.effective && typeof result.effective === 'object' ? result.effective : {},
        effective_by_key: result?.effective_by_key && typeof result.effective_by_key === 'object' ? result.effective_by_key : {},
        reasons: result?.reasons && typeof result.reasons === 'object' ? result.reasons : {},
        presets: Array.isArray(result?.presets) ? result.presets : [],
        signup_preset_id: cleanText(result?.signup_preset_id),
        violations: Array.isArray(result?.violations) ? result.violations : [],
        test_admin: result?.test_admin === true,
        loaded_at: nowIso()
      };
    }
    /**
     * Client-side mirror of the server capability solver so the settings UI
     * can preview a draft value set without a round trip. Semantics match
     * resolveCapabilities() in public/v1/platform/capabilities.ts.
     */
    function resolveDraft(definitions, rawValues){
      const byKey = {};
      (definitions || []).forEach((definition) => { if (definition?.key) byKey[definition.key] = definition; });
      const effective = {};
      const reasons = {};
      const resolve = (key, stack) => {
        if (Object.prototype.hasOwnProperty.call(effective, key)) return effective[key] === true;
        const node = byKey[key];
        if (!node) { effective[key] = false; reasons[key] = 'unknown_flag'; return false; }
        if (stack.includes(key)) { effective[key] = false; reasons[key] = 'dependency_cycle'; return false; }
        const dependencies = [...(node.parent ? [node.parent] : []), ...(Array.isArray(node.requires) ? node.requires : [])];
        for (const dependency of dependencies) {
          if (!resolve(dependency, [...stack, key])) {
            effective[key] = false;
            reasons[key] = `requires ${dependency}`;
            return false;
          }
        }
        if (node.stores_value !== false && (node.type || 'boolean') === 'boolean') {
          const raw = Object.prototype.hasOwnProperty.call(rawValues || {}, key) ? rawValues[key] : node.default;
          if (raw === false) { effective[key] = false; reasons[key] = 'flag_disabled'; return false; }
        }
        effective[key] = true;
        reasons[key] = null;
        return true;
      };
      Object.keys(byKey).forEach((key) => resolve(key, []));
      return { effective_by_key: effective, reasons };
    }
    return {
      current(){ return cache; },
      resolveDraft,
      async load(orgId, options = {}){
        const normalizedOrgId = cleanText(orgId);
        if (!normalizedOrgId) return null;
        if (cache && cacheOrgId === normalizedOrgId && !options.refresh) return cache;
        if (pending && pendingOrgId === normalizedOrgId && !options.refresh) return pending;
        pendingOrgId = normalizedOrgId;
        pending = request(orgPath(normalizedOrgId, '/capabilities')).then((result) => {
          cacheOrgId = normalizedOrgId;
          cache = normalizeState(normalizedOrgId, result);
          return cache;
        }).finally(() => {
          pending = null;
          pendingOrgId = '';
        });
        return pending;
      },
      async update(orgId, values = {}){
        const normalizedOrgId = cleanText(orgId);
        if (!normalizedOrgId) return null;
        const result = await request(orgPath(normalizedOrgId, '/capabilities'), { method: 'PUT', body: { values } });
        cacheOrgId = normalizedOrgId;
        cache = normalizeState(normalizedOrgId, result);
        return cache;
      },
      async validate(orgId, values = {}){
        return request(orgPath(cleanText(orgId), '/capabilities/validate'), { method: 'POST', body: { values } });
      },
      async createPreset(orgId, payload = {}){
        return request(orgPath(cleanText(orgId), '/capabilities/presets'), { method: 'POST', body: payload });
      },
      async updatePreset(orgId, presetId, payload = {}){
        return request(orgPath(cleanText(orgId), `/capabilities/presets/${encodeURIComponent(cleanText(presetId))}`), { method: 'PATCH', body: payload });
      },
      async deletePreset(orgId, presetId){
        return request(orgPath(cleanText(orgId), `/capabilities/presets/${encodeURIComponent(cleanText(presetId))}`), { method: 'DELETE' });
      },
      async applyPreset(orgId, presetId){
        const normalizedOrgId = cleanText(orgId);
        const result = await request(orgPath(normalizedOrgId, `/capabilities/presets/${encodeURIComponent(cleanText(presetId))}/apply`), { method: 'POST', body: {} });
        cacheOrgId = normalizedOrgId;
        cache = normalizeState(normalizedOrgId, result);
        return cache;
      },
      async setSignupPreset(orgId, presetId){
        return request(orgPath(cleanText(orgId), '/capabilities/signup-preset'), { method: 'PUT', body: { preset_id: cleanText(presetId) } });
      },
      definition(key){
        return cache?.definitions_by_key?.[cleanText(key)] || null;
      },
      /**
       * Unified client gate. Org-level for app/feature/setting nodes; for
       * permission nodes it also checks the current user's effective
       * permissions (Portal.currentUser.permissions when available).
       */
      can(key, userPermissions = null){
        const node = cache?.definitions_by_key?.[cleanText(key)];
        if (!node) return false;
        if (cache?.effective_by_key?.[node.key] !== true) return false;
        if (node.kind !== 'permission') return true;
        const permissions = userPermissions
          || window.Portal?.currentUser?.permissions
          || {};
        if (permissions['*'] === true && permissions[node.permission_key] !== false) return true;
        return permissions[node.permission_key] === true;
      },
      value(key, fallback = null){
        const normalizedKey = cleanText(key);
        const effective = cache?.effective?.[normalizedKey];
        if (effective !== undefined) return effective;
        const raw = cache?.raw?.[normalizedKey];
        return raw !== undefined ? raw : fallback;
      },
      reason(key){
        return cache?.reasons?.[cleanText(key)] || null;
      }
    };
  })();

  const mediaFields = {
    list(doc, field = 'media'){
      const list = doc?.[field];
      return Array.isArray(list) ? list.map(media.normalizeReference).filter((item) => item.media_id) : [];
    },
    setList(doc, field, references){
      return {
        ...(doc || {}),
        [field]: (Array.isArray(references) ? references : []).map(media.normalizeReference).filter((item) => item.media_id),
        updated_at: new Date().toISOString()
      };
    },
    upsert(doc, field, reference){
      const next = media.normalizeReference(reference);
      const list = mediaFields.list(doc, field);
      const idx = list.findIndex((item) => item.media_id === next.media_id);
      if (idx >= 0) list[idx] = { ...list[idx], ...next };
      else list.push(next);
      return mediaFields.setList(doc, field, list);
    },
    remove(doc, field, mediaId){
      const id = cleanText(mediaId);
      return mediaFields.setList(doc, field, mediaFields.list(doc, field).filter((item) => item.media_id !== id));
    },
    setMarkup(doc, field, mediaId, layerId, markup){
      const id = cleanText(mediaId);
      const layer = media.markupLayerId(layerId);
      const list = mediaFields.list(doc, field).map((item) => {
        if (item.media_id !== id) return item;
        return {
          ...item,
          markup: {
            ...(item.markup || {}),
            [layer]: {
              layer_id: layer,
              data: markup || {},
              updated_at: new Date().toISOString()
            }
          }
        };
      });
      return mediaFields.setList(doc, field, list);
    }
  };

  const documents = {
    collectionName: normalizeCollection,
    ownerTypeForCollection,
    list(orgId, collection){
      return collectionMethods(normalizeCollection(collection)).list(orgId);
    },
    get(orgId, collection, id){
      return collectionMethods(normalizeCollection(collection)).get(orgId, id);
    },
    async getData(orgId, collection, id){
      return (await documents.get(orgId, collection, id))?.document?.data || null;
    },
    save(orgId, collection, id, data, metadata = {}) {
      return collectionMethods(normalizeCollection(collection)).save(orgId, id, data || {}, metadata || {});
    },
    patch(orgId, collection, id, data, metadata = {}) {
      return collectionMethods(normalizeCollection(collection)).patch(orgId, id, data || {}, metadata || {});
    },
    remove(orgId, collection, id){
      return collectionMethods(normalizeCollection(collection)).remove(orgId, id);
    },
    /*
     * Save arbitrary loose fields to a core document.
     *
     * Top-level fields use PATCH, so this is cheap:
     *   await PlatformAPI.documents.setField(orgId, 'projects', projectId, 'end_date', '2026-06-01')
     *
     * Dot paths are supported for convenience. Dot paths fetch the current document
     * and PUT the full data object because the server only shallow-merges PATCH.
     */
    async setField(orgId, collection, id, field, value, metadata = {}) {
      if (!fieldPathIsNested(field)) {
        return documents.patch(orgId, collection, id, { [cleanText(field)]: value }, metadata);
      }
      const current = await documents.getData(orgId, collection, id) || {};
      return documents.save(orgId, collection, id, setByPath(current, field, value), metadata);
    },
    async patchFields(orgId, collection, id, fields, metadata = {}) {
      const patch = objectValue(fields);
      const nestedKeys = Object.keys(patch).filter(fieldPathIsNested);
      if (!nestedKeys.length) return documents.patch(orgId, collection, id, patch, metadata);
      let current = await documents.getData(orgId, collection, id) || {};
      Object.entries(patch).forEach(([field, value]) => {
        current = setByPath(current, field, value);
      });
      return documents.save(orgId, collection, id, current, metadata);
    },
    async removeField(orgId, collection, id, field, metadata = {}) {
      const current = await documents.getData(orgId, collection, id) || {};
      return documents.save(orgId, collection, id, removeByPath(current, field), metadata);
    },
    getField(dataOrDocument, field, fallback = undefined) {
      const data = dataOrDocument?.data && typeof dataOrDocument.data === 'object' ? dataOrDocument.data : dataOrDocument;
      return getByPath(data, field, fallback);
    },
    fieldFileReference(dataOrDocument, field){
      const value = documents.getField(dataOrDocument, field, null);
      if (Array.isArray(value)) return value.map(media.normalizeReference).filter((item) => item.media_id);
      return value && typeof value === 'object' ? media.normalizeReference(value) : null;
    },
    fieldFileUrl(orgId, dataOrReference, fieldOrVariant = null, variant = null){
      const isDocumentLike = fieldOrVariant && typeof dataOrReference === 'object' && !dataOrReference.media_id;
      let reference = isDocumentLike ? documents.fieldFileReference(dataOrReference, fieldOrVariant) : dataOrReference;
      if (Array.isArray(reference)) reference = reference[0] || null;
      const selectedVariant = isDocumentLike ? variant : (fieldOrVariant || variant);
      return reference ? media.fileUrlFromReference(orgId, reference, selectedVariant) : '';
    },
    /*
     * Upload a file and save its media reference onto a document field.
     *
     * Server upload fields generated here:
     *   owner_type: singular collection name, e.g. project/user/branch
     *   owner_id: document id
     *   slot: the field name, e.g. supplier_materials_pdf
     *   collection: projects/users/branch
     *   replace_slot: true for single-file fields, false for append-list fields
     *
     * options.mode:
     *   'single'       -> field = reference
     *   'append'       -> field = [...existingReferences, reference]
     *   'replace_list' -> field = [reference]
     */
    async uploadFieldFile(orgId, collection, id, field, file, options = {}) {
      const normalizedCollection = normalizeCollection(collection);
      const mode = options.mode || (options.append || options.multiple ? 'append' : 'single');
      const owner = {
        collection: normalizedCollection,
        id,
        field: cleanText(field)
      };
      const upload = await media.upload(orgId, file, {
        ownerType: options.ownerType || ownerTypeForCollection(normalizedCollection),
        ownerId: id,
        slot: cleanText(field),
        collection: normalizedCollection,
        scope: options.scope || normalizedCollection,
        replaceSlot: options.replaceSlot ?? mode === 'single',
        thumbnails: options.thumbnails,
        compression: options.compression,
        markup: options.markup,
        metadata: {
          field: cleanText(field),
          document_collection: normalizedCollection,
          document_id: id,
          ...(options.mediaMetadata || options.metadata || {})
        },
        processing: options.processing,
        fileField: options.fileField
      });
      const reference = media.referenceFromUpload(upload, {
        owner,
        field: cleanText(field),
        metadata: options.referenceMetadata || {}
      });
      const current = await documents.getData(orgId, normalizedCollection, id) || {};
      let nextValue = reference;
      if (mode === 'append') {
        const currentValue = documents.getField(current, field, null);
        const currentList = Array.isArray(currentValue)
          ? currentValue.map(media.normalizeReference).filter((item) => item.media_id)
          : currentValue && typeof currentValue === 'object'
            ? [media.normalizeReference(currentValue)].filter((item) => item.media_id)
            : [];
        nextValue = [...currentList, reference];
      } else if (mode === 'replace_list') {
        nextValue = [reference];
      }
      const saved = await documents.setField(orgId, normalizedCollection, id, field, nextValue, {
        kind: `${ownerTypeForCollection(normalizedCollection)}_file_reference`,
        field: cleanText(field),
        ...(options.documentMetadata || {})
      });
      return { ok: true, upload, media: upload.media, reference, document: saved.document };
    }
  };

  async function readDocumentData(collectionApi, orgId, id){
    const result = await collectionApi.get(orgId, id);
    return result?.document?.data || null;
  }

  function firstText(...values){
    for (const value of values) {
      const text = cleanText(value);
      if (text) return text;
    }
    return '';
  }

  function measurementProjectId(project = {}){
    const measurement = project?.measurement_project && typeof project.measurement_project === 'object'
      ? project.measurement_project
      : (project?.measurement && typeof project.measurement === 'object' ? project.measurement : {});
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    return firstText(measurement.id, measurement.project_id, raw.id, raw.project_id, project.measurement_project_id, project.project_id, project.folder);
  }

  function firstMeasurePath(options, path){
    if (typeof options.firstMeasureUrlBuilder === 'function') return options.firstMeasureUrlBuilder(path);
    const base = cleanText(options.firstMeasureBaseUrl).replace(/\/+$/, '');
    return base ? `${base}/${String(path || '').replace(/^\/+/, '')}` : '';
  }

  function firstMeasureTopDownSource(project = {}){
    const measurement = project?.measurement_project && typeof project.measurement_project === 'object'
      ? project.measurement_project
      : (project?.measurement && typeof project.measurement === 'object' ? project.measurement : {});
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const artifacts = raw?.artifacts && typeof raw.artifacts === 'object' ? raw.artifacts : {};
    const assets = raw?.assets && typeof raw.assets === 'object' ? raw.assets : {};
    const direct = firstText(raw.thumbnail_source, raw.thumbnail_artifact_name, project.thumbnail_source, project.thumbnail_artifact_name);
    if (direct) return direct;
    if (artifacts.has_azure_image || assets.azure) return 'azure.png';
    if (artifacts.has_apple_image || assets.apple) return 'apple.png';
    if (artifacts.has_google_image || assets.google) return 'google.png';
    return 'google.png';
  }

  // A blank coordinate is none: Number('') is 0, and a map of 0,0 is open sea ("Sorry, we have no imagery here", FM-422).
  function finiteCoord(value, limit = 180){
    if (value == null || String(value).trim() === '') return null;
    const n = Number(value);
    return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
  }
  function usablePoint(lat, lng){
    return lat != null && lng != null && !(lat === 0 && lng === 0) ? { lat, lng } : null;
  }

  function projectThumbnailPoint(project = {}){
    const measurement = project?.measurement_project && typeof project.measurement_project === 'object'
      ? project.measurement_project
      : (project?.measurement && typeof project.measurement === 'object' ? project.measurement : {});
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    const candidates = [project, raw, measurement];
    for (const candidate of candidates) {
      const point = usablePoint(finiteCoord(candidate?.lat ?? candidate?.latitude, 90), finiteCoord(candidate?.lng ?? candidate?.longitude));
      if (point) return point;
    }
    const pinSources = [project.pins, raw.pins, measurement.pins];
    for (const pins of pinSources) {
      if (!Array.isArray(pins)) continue;
      for (const pin of pins) {
        const point = usablePoint(finiteCoord(pin?.lat ?? pin?.latitude, 90), finiteCoord(pin?.lng ?? pin?.longitude));
        if (point) return point;
      }
    }
    return null;
  }

  function projectThumbnailAddress(project = {}){
    const measurement = project?.measurement_project && typeof project.measurement_project === 'object'
      ? project.measurement_project
      : (project?.measurement && typeof project.measurement === 'object' ? project.measurement : {});
    const raw = measurement.raw && typeof measurement.raw === 'object' ? measurement.raw : {};
    return firstText(project.address, project.project_address, raw.address, raw.project_address, measurement.address);
  }

  function googleStaticMapUrl(project = {}, options = {}){
    const key = firstText(options.googleMapsApiKey, options.googleMapsKey);
    if (!key) return '';
    const point = projectThumbnailPoint(project);
    const address = projectThumbnailAddress(project);
    if (!point && !address) return '';
    const width = Math.max(160, Math.min(640, Number(options.staticMapWidth || options.width || 640) || 640));
    const height = Math.max(120, Math.min(640, Number(options.staticMapHeight || Math.round(width * 0.62)) || 400));
    const center = point ? `${point.lat},${point.lng}` : address;
    const marker = point ? `${point.lat},${point.lng}` : address;
    const params = new URLSearchParams({
      center,
      zoom: String(options.staticMapZoom || 20),
      size: `${Math.round(width)}x${Math.round(height)}`,
      scale: String(options.staticMapScale || 2),
      maptype: options.staticMapType || 'satellite',
      markers: `color:red|${marker}`,
      key
    });
    return `https://maps.googleapis.com/maps/api/staticmap?${params.toString()}`;
  }

  function photoIdentity(photo = {}, fallback = '') {
    const ref = photo && typeof photo === 'object' ? photo : {};
    return cleanText(ref.id, ref.photo_id, ref.media_id, ref.src, ref.url, fallback);
  }
  function mediaKind(ref = {}, file = null){
    const metadata = ref?.metadata && typeof ref.metadata === 'object' ? ref.metadata : {};
    const explicit = firstText(ref.media_type, ref.mediaType, ref.type, metadata.media_type, metadata.mediaType, metadata.type).toLowerCase();
    if (explicit.startsWith('video')) return 'video';
    if (explicit.startsWith('image')) return 'image';
    const mime = firstText(file?.type, ref.mime_type, ref.mimeType, ref.content_type, ref.contentType, metadata.mime_type, metadata.mimeType, metadata.content_type, metadata.contentType).toLowerCase();
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('image/')) return 'image';
    const name = firstText(file?.name, ref.name, ref.label, ref.src, ref.url, metadata.file_name, metadata.name).toLowerCase();
    if (/\.(mp4|mov|m4v|webm|avi|mkv|ogv)(?:[?#].*)?$/.test(name)) return 'video';
    return 'image';
  }

  const projectDocuments = {
    list(orgId, projectId){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/documents`));
    },
    upload(orgId, projectId, file, options = {}){
      const fd = new FormData();
      fd.append('file', file);
      fd.append('metadata', JSON.stringify({
        title: options.title || file?.name || '',
        label: options.label || options.title || file?.name || '',
        document_type: options.document_type || options.type || 'document',
        source: options.source || 'project_document_upload',
        ...(options.metadata || {})
      }));
      // The file's media id is made here (the same file sent again to the same project carries the same one), so
      // a file added without a connection is kept and listed until it is uploaded; `queued` then names the
      // waiting change (docs/architecture/offline.md, "Uploads of other apps").
      fd.append('id', cleanText(options.id) || uploadIdFor(file, `project-documents|${cleanText(projectId)}`));
      let queued = '';
      return request(orgPath(orgId, `/projects/${enc(projectId)}/documents`), {
        method: 'POST',
        body: fd,
        onResponse: (response) => { queued = cleanText(response.headers.get('X-FM-Offline-Queued')); }
      }).then((result) => {
        if (queued && result && typeof result === 'object') result.queued = queued;
        return result;
      }, (error) => { throw offlineUploadError(error); });
    },
    patch(orgId, projectId, documentId, patch = {}){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/documents/${enc(documentId)}`), {
        method: 'PATCH',
        body: patch || {}
      });
    },
    remove(orgId, projectId, documentId){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/documents/${enc(documentId)}`), {
        method: 'DELETE'
      });
    }
  };

  // Markup on a project document that is not a media file (a delivered report PDF), kept per project and
  // document key (`[a-z0-9_:.-]{1,100}`, lower-cased by the server). Media files keep theirs with media.getMarkup / saveMarkup.
  // Both resolve to { ok, layer }, layer being null or { doc_key, data, revision, updated_at, updated_by_name? };
  // data is { schema: 1, pages: { "1": [items], ... } }. Pass options.expected_revision (0 for a first save)
  // to be refused with 409 instead of overwriting a newer save.
  const projectDocumentMarkup = {
    get(orgId, projectId, docKey){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/document-markup/${enc(docKey)}`));
    },
    save(orgId, projectId, docKey, data = {}, options = {}){
      const body = { data: data || {} };
      if (Number.isInteger(options?.expected_revision)) body.expected_revision = options.expected_revision;
      return request(orgPath(orgId, `/projects/${enc(projectId)}/document-markup/${enc(docKey)}`), {
        method: 'PUT',
        body
      });
    }
  };

  // Folders in a project's Docs tab (GP-272, projects/document-folders.ts). Each call resolves to the project's whole
  // folder state { ok, folders: [{ id, name, parent_id }], placements: { <item key>: <folder id> }, revision }, so a
  // caller redraws from the answer. Item keys are the Docs tab's own entry ids; to: null is the top.
  const projectDocumentFolders = {
    list(orgId, projectId){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/document-folders`));
    },
    create(orgId, projectId, name, parentId = null){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/document-folders`), { method: 'POST', body: { name, parent_id: parentId || null } });
    },
    rename(orgId, projectId, folderId, name){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/document-folders/${enc(folderId)}`), { method: 'PATCH', body: { name } });
    },
    remove(orgId, projectId, folderId){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/document-folders/${enc(folderId)}`), { method: 'DELETE' });
    },
    move(orgId, projectId, { items = [], folders = [], to = null } = {}){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/document-folders/move`), { method: 'POST', body: { items, folders, to: to || null } });
    }
  };

  const projectMedia = {
    // Cloned manifests can contain absolute URLs from a different environment.
    // Rebase only our authenticated artifact route, never arbitrary external media.
    artifactUrl(value, options = {}) {
      if (!value) return value;
      try {
        const parsed = new URL(String(value), location.origin);
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return value;
        if (parsed.origin !== location.origin && !/^(app|dev|prerelease)\.1m8\.ai$/i.test(parsed.hostname)) return value;
        const match = parsed.pathname.match(/^\/v1\/firstmeasure\/(projects\/[^/]+\/artifacts\/.+)$/);
        if (!match) return value;
        const target = firstMeasurePath(options, match[1]);
        return target ? target + parsed.search + parsed.hash : value;
      } catch {
        return value;
      }
    },
    TOP_DOWN_THUMBNAIL_ID: 'top_down_thumbnail',
    TOP_DOWN_THUMBNAIL_DESIGNATOR: 'top_down_thumbnail',
    // The satellite image saved into the library as an ordinary photo (projects/satellite-media.ts on the server).
    SATELLITE_MEDIA_SOURCE: 'satellite_top_down',
    isSatelliteMedia(photo = {}){
      const ref = photo && typeof photo === 'object' ? photo : {};
      const metadata = ref.metadata && typeof ref.metadata === 'object' ? ref.metadata : {};
      return !!cleanText(ref.media_id) && firstText(ref.source, metadata.source) === projectMedia.SATELLITE_MEDIA_SOURCE;
    },
    savedSatellitePhoto(photos = []){
      return (Array.isArray(photos) ? photos : []).find((photo) => projectMedia.isSatelliteMedia(photo) && !photo.in_trash && !photo.trashed_at) || null;
    },
    // Saves the project's satellite image into its library once (server side) and returns what the project now holds:
    // { status, media_id, photos, custom_field_values, satellite_media }. One request per project per page.
    ensureSatelliteMedia(orgId, projectId){
      const key = `${cleanText(orgId)} ${cleanText(projectId)}`;
      if (!cleanText(orgId) || !cleanText(projectId)) return Promise.resolve(null);
      projectMedia._satelliteRequests ||= new Map();
      if (!projectMedia._satelliteRequests.has(key)) {
        const pending = request(orgPath(orgId, `/projects/${enc(projectId)}/satellite-media`), { method: 'POST', body: {} })
          .then((result) => {
            if (result && Array.isArray(result.photos)) {
              // Edit saves diff against the read they started from; the server added these fields since.
              api.projects.advanceBaseline?.(projectId, {
                photos: result.photos,
                custom_field_values: result.custom_field_values || {},
                custom_fields: result.custom_field_values || {},
                satellite_media: result.satellite_media || {}
              });
            }
            return result;
          })
          .catch((error) => { projectMedia._satelliteRequests.delete(key); throw error; });
        projectMedia._satelliteRequests.set(key, pending);
      }
      return projectMedia._satelliteRequests.get(key);
    },
    // A library list with the satellite photo from an ensureSatelliteMedia result added (once), and the generated
    // stand-in dropped once the saved photo is there.
    withSavedSatellite(photos = [], result = null){
      const list = Array.isArray(photos) ? photos.slice() : [];
      const saved = (Array.isArray(result?.photos) ? result.photos : []).filter((photo) => projectMedia.isSatelliteMedia(photo));
      const ids = new Set(list.map((photo) => cleanText(photo?.media_id || photo?.id)));
      saved.forEach((photo) => { if (!ids.has(cleanText(photo.media_id))) list.push(photo); });
      if (!projectMedia.savedSatellitePhoto(list)) return list;
      return list.filter((photo) => !(photo?.id === projectMedia.TOP_DOWN_THUMBNAIL_ID || ((photo?.is_top_down_thumbnail || photo?.designator === projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR) && !photo?.media_id)));
    },
    mediaKind,
    isVideo(reference = {}){ return mediaKind(reference) === 'video'; },
    isImage(reference = {}){ return mediaKind(reference) !== 'video'; },
    normalizePhoto(photo = {}, options = {}) {
      const index = Number.isFinite(options.index) ? options.index : 0;
      if (typeof File !== 'undefined' && photo instanceof File) {
        const src = URL.createObjectURL(photo);
        const kind = mediaKind({}, photo);
        return {
          id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          kind: 'local_file',
          media_type: kind,
          mime_type: photo.type || '',
          src,
          thumb: src,
          alt: photo.name || `${kind === 'video' ? 'Video' : 'Photo'} ${index + 1}`,
          label: photo.name || `${kind === 'video' ? 'Video' : 'Photo'} ${index + 1}`,
          file: photo,
          metadata: { source: 'local_file', media_type: kind, mime_type: photo.type || '' }
        };
      }
      if (typeof photo === 'string') {
        return {
          id: photo,
          kind: 'external_image',
          src: photo,
          thumb: photo,
          alt: `Photo ${index + 1}`,
          label: ((v0) => globalThis.PlatformLanguage?.text("platform-api","m_7b2459374254fa",`Photo ${v0}`,{v0}) ?? `Photo ${v0}`)(index + 1),
          metadata: {}
        };
      }
      const ref = photo && typeof photo === 'object' ? photo : {};
      const orgId = cleanText(options.orgId);
      const metadata = ref.metadata && typeof ref.metadata === 'object' ? ref.metadata : {};
      const mediaId = cleanText(ref.media_id || ref.mediaId);
      const type = mediaKind(ref);
      const src = firstText(ref.src, ref.url, mediaId && orgId ? media.fileUrl(orgId, mediaId, ref.variant || 'original') : '');
      const thumb = firstText(
        ref.thumb,
        ref.thumbnail,
        mediaId && orgId ? media.fileUrl(orgId, mediaId, metadata.thumbnail_variant || 'thumb_320') : '',
        src
      );
      const id = firstText(ref.id, ref.photo_id, mediaId, src, `photo_${index + 1}`);
      return {
        ...ref,
        id,
        photo_id: id,
        media_id: mediaId || ref.media_id,
        media_type: type,
        mime_type: firstText(ref.mime_type, ref.mimeType, ref.content_type, ref.contentType, metadata.mime_type, metadata.mimeType, metadata.content_type, metadata.contentType),
        kind: ref.kind || (mediaId ? 'media_reference' : 'external_image'),
        src,
        thumb,
        alt: firstText(ref.alt, ref.label, metadata.alt, metadata.label, `${type === 'video' ? 'Video' : 'Photo'} ${index + 1}`),
        label: firstText(ref.label, ref.alt, metadata.label, metadata.alt, `${type === 'video' ? 'Video' : 'Photo'} ${index + 1}`),
        designator: firstText(ref.designator, metadata.designator),
        role: firstText(ref.role, metadata.role),
        source: firstText(ref.source, metadata.source),
        is_thumbnail: !!(ref.is_thumbnail || ref.is_default_thumbnail || metadata.is_thumbnail || metadata.is_default_thumbnail),
        is_top_down_thumbnail: !!(ref.is_top_down_thumbnail || metadata.is_top_down_thumbnail || firstText(ref.designator, metadata.designator) === projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR),
        markup: ref.markup && typeof ref.markup === 'object' ? ref.markup : {},
        metadata: { ...metadata, media_type: firstText(metadata.media_type, type) }
      };
    },
    normalizePhotos(photos = [], options = {}) {
      return (Array.isArray(photos) ? photos : [])
        .map((photo, index) => projectMedia.normalizePhoto(photo, { ...options, index }))
        .filter((photo) => photo.src || photo.thumb || photo.media_id);
    },
    firstMeasureTopDownPhoto(project = {}, options = {}) {
      const firstMeasureId = measurementProjectId(project);
      if (!firstMeasureId) return null;
      const source = firstMeasureTopDownSource(project);
      const thumb = firstMeasurePath(options, `projects/${enc(firstMeasureId)}/thumbnail?w=${enc(options.width || 640)}&source=${enc(source)}`);
      const src = firstMeasurePath(options, `projects/${enc(firstMeasureId)}/artifacts/${enc(source)}`);
      if (!thumb && !src) return null;
      return projectMedia.normalizePhoto({
        id: projectMedia.TOP_DOWN_THUMBNAIL_ID,
        kind: 'external_image',
        source: 'firstmeasure',
        designator: projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR,
        role: 'thumbnail',
        is_thumbnail: true,
        is_default_thumbnail: true,
        is_top_down_thumbnail: true,
        firstmeasure_project_id: firstMeasureId,
        source_artifact: source,
        src: src || thumb,
        // The thumbnail endpoint serves whichever top-down image the measurement has (browser
        // thumbnail, Google, Azure, Apple, RGB); the artifact URL serves only the one file named.
        thumb: thumb || src,
        alt: 'Top-down satellite image',
        label: (globalThis.PlatformLanguage?.text("platform-api","m_ea408ba0d2f930","Top-down satellite") ?? "Top-down satellite"),
        metadata: {
          source: 'firstmeasure',
          designator: projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR,
          role: 'thumbnail',
          is_thumbnail: true,
          is_default_thumbnail: true,
          is_top_down_thumbnail: true,
          firstmeasure_project_id: firstMeasureId,
          source_artifact: source
        }
      }, options);
    },
    googleStaticMapPhoto(project = {}, options = {}) {
      const src = googleStaticMapUrl(project, options);
      if (!src) return null;
      return projectMedia.normalizePhoto({
        id: projectMedia.TOP_DOWN_THUMBNAIL_ID,
        kind: 'external_image',
        source: 'google_static_map',
        designator: projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR,
        role: 'thumbnail',
        is_thumbnail: true,
        is_default_thumbnail: true,
        is_top_down_thumbnail: true,
        src,
        thumb: src,
        alt: 'Property satellite image',
        label: (globalThis.PlatformLanguage?.text("platform-api","m_a98cf65ef489f0","Property satellite") ?? "Property satellite"),
        metadata: {
          source: 'google_static_map',
          designator: projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR,
          role: 'thumbnail',
          is_thumbnail: true,
          is_default_thumbnail: true,
          is_top_down_thumbnail: true
        }
      }, options);
    },
    withFirstMeasureTopDown(project = {}, options = {}) {
      const photos = projectMedia.normalizePhotos(project.photos || [], options);
      // Once the satellite image is a saved library photo, the generated stand-in is not shown beside it.
      if (projectMedia.savedSatellitePhoto(photos)) {
        return projectMedia.ensureThumbnail(photos.filter((photo) => !(
          photo.id === projectMedia.TOP_DOWN_THUMBNAIL_ID
          || (photo.designator === projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR && !photo.media_id)
        )), project.thumbnail_photo_id || project.thumbnailPhotoId || project.thumbnail_id);
      }
      const topDown = projectMedia.firstMeasureTopDownPhoto(project, options) || projectMedia.googleStaticMapPhoto(project, options);
      if (!topDown) {
        // A static map saved for a project with no location (before FM-422 a blank one was drawn at 0,0) is no picture of it.
        if (projectThumbnailPoint(project) || projectThumbnailAddress(project)) return photos;
        return photos.filter((photo) => !(photo.source === 'google_static_map' && !photo.media_id && (
          photo.id === projectMedia.TOP_DOWN_THUMBNAIL_ID || photo.designator === projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR
        )));
      }
      const existingIndex = photos.findIndex((photo) => (
        photo.is_top_down_thumbnail
        || photo.designator === projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR
        || photo.id === projectMedia.TOP_DOWN_THUMBNAIL_ID
      ));
      if (existingIndex >= 0) {
        photos[existingIndex] = { ...photos[existingIndex], ...topDown, is_top_down_thumbnail: true, designator: projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR };
      } else {
        photos.unshift(topDown);
      }
      return projectMedia.ensureThumbnail(photos, project.thumbnail_photo_id || project.thumbnailPhotoId || project.thumbnail_id);
    },
    ensureThumbnail(photos = [], thumbnailId = '') {
      const normalized = projectMedia.normalizePhotos(photos);
      if (!normalized.length) return normalized;
      const targetId = cleanText(thumbnailId)
        || photoIdentity(normalized.find((photo) => photo.is_thumbnail || photo.is_default_thumbnail), '')
        || photoIdentity(normalized.find((photo) => photo.is_top_down_thumbnail), '')
        || photoIdentity(normalized[0], '');
      return normalized.map((photo) => {
        const isTarget = photoIdentity(photo) === targetId;
        return { ...photo, is_thumbnail: isTarget, is_default_thumbnail: isTarget };
      });
    },
    thumbnailPhoto(photos = [], thumbnailId = '') {
      const normalized = projectMedia.ensureThumbnail(photos, thumbnailId);
      return normalized.find((photo) => photo.is_thumbnail || photo.is_default_thumbnail)
        || normalized.find((photo) => photo.is_top_down_thumbnail)
        || normalized[0]
        || null;
    },
    setThumbnail(photos = [], photoId = '') {
      return projectMedia.ensureThumbnail(photos, photoId);
    },
    // A cover is a single library reference. No cover means the satellite image (the saved photo once there is one);
    // thumbnail aliases are derived display state, never the selection authority.
    primaryPhoto(project = {}, options = {}) {
      const photos = projectMedia.withFirstMeasureTopDown(project, options);
      const coverId = cleanText((project.custom_field_values || project.custom_fields || {}).cover_photo?.media_id);
      if (coverId) {
        const existing = photos.find(photo => cleanText(photo.media_id || photo.id) === coverId);
        if (!existing || (!existing.in_trash && !existing.trashed_at && mediaKind(existing) !== 'video')) {
          return projectMedia.normalizePhoto({...existing, media_id: coverId}, options);
        }
      }
      // No cover chosen: the saved satellite photo, else the generated satellite image, else the first photo.
      return projectMedia.savedSatellitePhoto(photos)
        || photos.find(photo => photo.is_top_down_thumbnail || photo.designator === projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR)
        || photos.find(photo => !photo.in_trash && !photo.trashed_at && mediaKind(photo) !== 'video')
        || null;
    },
    // A tile shown while its file uploads (a blob URL, no media record): it lives only on the device that made it.
    isUploadPlaceholder(photo) {
      if (!photo || typeof photo !== 'object' || firstText(photo.media_id, photo.mediaId)) return false;
      return /^(local|uploading)_/.test(firstText(photo.id, photo.photo_id)) || cleanText(photo.src).startsWith('blob:');
    },
    hydrateProjectPhotos(project = {}, options = {}) {
      const thumbnail = projectMedia.primaryPhoto(project, options);
      const photos = projectMedia.ensureThumbnail(projectMedia.withFirstMeasureTopDown(project, options), photoIdentity(thumbnail));
      return {
        ...(project || {}),
        photos,
        thumbnail_photo_id: photoIdentity(thumbnail),
        thumbnail_photo: thumbnail || null
      };
    },
    async listPhotos(orgId, projectId){
      return projectMedia.normalizePhotos((await readDocumentData(api.projects, orgId, projectId))?.photos || [], { orgId });
    },
    // Writes only the photo list, in one conditional server write (never the whole project from this copy): the photos
    // this copy took out leave, its photos are stored, and photos another writer added since it was read are kept.
    // An upload's placeholder tile (GP-463) is never sent: one stored earlier is named in `remove` instead.
    async savePhotos(orgId, projectId, project, savedPhotos, metadata = {}){
      const photos = (Array.isArray(savedPhotos) ? savedPhotos : []).filter((photo) => !projectMedia.isUploadPlaceholder(photo));
      const thumbnail = projectMedia.primaryPhoto({...project, photos}, {orgId});
      const normalized = projectMedia.ensureThumbnail(photos, photoIdentity(thumbnail));
      const kept = new Set([...(Array.isArray(photos) ? photos : []), ...normalized].map((photo) => photoIdentity(photo)).filter(Boolean));
      const remove = [...new Set((Array.isArray(project?.photos) ? project.photos : []).map((photo) => photoIdentity(photo)).filter((id) => id && !kept.has(id)))];
      const result = await request(orgPath(orgId, `/projects/${enc(projectId)}/photos`), { method: 'POST', body: { photos: normalized, remove } }).catch((error) => {
        if (isMissingRecord(error)) return { ok: true, document: localDocument(projectId, { ...(project || {}), photos: normalized }, metadata || {}), missing: true };
        throw error;
      });
      if (result && !result.missing && Array.isArray(result.photos)) {
        // Edit saves diff against the read they started from; the server wrote these fields since.
        api.projects.advanceBaseline?.(projectId, { photos: result.photos, thumbnail_photo_id: result.thumbnail_photo_id, thumbnail_photo: result.thumbnail_photo });
      }
      return result;
    },
    async upsertPhoto(orgId, projectId, project, reference, metadata = {}){
      const current = projectMedia.normalizePhotos(project?.photos || [], { orgId });
      const next = projectMedia.normalizePhoto(reference, { orgId, index: current.length });
      const idx = current.findIndex((item) => photoIdentity(item) === photoIdentity(next));
      if (idx >= 0) current[idx] = { ...current[idx], ...next };
      else current.push(next);
      return projectMedia.savePhotos(orgId, projectId, project, current, metadata);
    },
    async uploadMedia(orgId, projectId, project, file, options = {}) {
      const type = mediaKind({}, file);
      const upload = await media.upload(orgId, file, {
        ownerType: 'project',
        ownerId: projectId,
        slot: 'photos',
        collection: 'projects',
        scope: 'projects',
        replaceSlot: false,
        thumbnails: options.thumbnails ?? true,
        // A project photo is made smaller on the device first (media.upload's `resize`); pass resize:false to keep the file.
        resize: options.resize ?? true,
        compression: type === 'video' ? undefined : options.compression,
        markup: options.markup,
        metadata: {
          field: 'photos',
          document_collection: 'projects',
          document_id: projectId,
          source: options.source || (type === 'video' ? 'project_video_upload' : 'project_photo_upload'),
          media_type: type,
          mime_type: file?.type || '',
          uploaded_by_name: cleanText(APP.userName || root.Portal?.cfg?.userName || ''),
          uploaded_by_email: cleanText(APP.userEmail || root.Portal?.cfg?.userEmail || ''),
          uploaded_by_user_id: cleanText(APP.userId || APP.user_id || root.Portal?.currentUser?.id || ''),
          uploaded_at: new Date().toISOString(),
          ...(options.mediaMetadata || options.metadata || {})
        },
        processing: options.processing,
        fileField: options.fileField,
        takenAt: options.takenAt
      });
      const reference = media.referenceFromUpload(upload, {
        owner: { collection: 'projects', id: projectId, field: 'photos' },
        field: 'photos',
        metadata: {
          source: options.source || (type === 'video' ? 'project_video_upload' : 'project_photo_upload'),
          media_type: type,
          mime_type: file?.type || '',
          uploaded_by_name: cleanText(APP.userName || root.Portal?.cfg?.userName || ''),
          uploaded_by_email: cleanText(APP.userEmail || root.Portal?.cfg?.userEmail || ''),
          uploaded_by_user_id: cleanText(APP.userId || APP.user_id || root.Portal?.currentUser?.id || ''),
          uploaded_at: new Date().toISOString(),
          // When it was taken, as the record has it: the project's list entry sorts and shows by it too.
          ...(cleanText(upload?.media?.metadata?.taken_at) ? { taken_at: cleanText(upload.media.metadata.taken_at) } : {}),
          ...(options.referenceMetadata || {})
        }
      });
      const storageBytes = Number(upload?.media?.size_bytes || upload?.size_bytes || file?.size || 0);
      if (storageBytes > 0 && options.trackStorage !== false) {
        await mediaStorage.increment(orgId, storageBytes, {
          source: options.source || (type === 'video' ? 'project_video_upload' : 'project_photo_upload'),
          project_id: projectId,
          media_id: upload?.media?.id || upload?.media?.media_id || upload?.id || '',
          file_name: file?.name || ''
        }).catch(() => null);
      }
      const photo = projectMedia.normalizePhoto({
        ...reference,
        id: reference.media_id,
        media_type: type,
        mime_type: file?.type || '',
        label: options.label || file?.name || (type === 'video' ? 'Project video' : 'Project photo'),
        alt: options.alt || file?.name || (type === 'video' ? 'Project video' : 'Project photo'),
      }, { orgId });
      const saved = await projectMedia.upsertPhoto(orgId, projectId, project, photo, {
        source: options.source || (type === 'video' ? 'project_video_upload' : 'project_photo_upload'),
        ...(options.documentMetadata || {})
      });
      // `queued`: the photo is on this device and uploads when there is a connection (the waiting change's id).
      return { ok: true, upload, media: upload.media, reference, photo, document: saved?.document, queued: upload.queued || '' };
    },
    async uploadPhoto(orgId, projectId, project, file, options = {}) {
      return projectMedia.uploadMedia(orgId, projectId, project, file, options);
    },
    async uploadVideo(orgId, projectId, project, file, options = {}) {
      const safeOptions = options && typeof options === 'object' ? options : {};
      return projectMedia.uploadMedia(orgId, projectId, project, file, { ...safeOptions, source: safeOptions.source || 'project_video_upload' });
    },
    listMedia(orgId, projectId){ return projectMedia.listPhotos(orgId, projectId); },
    saveMedia(orgId, projectId, project, mediaItems, metadata = {}){ return projectMedia.savePhotos(orgId, projectId, project, mediaItems, metadata); },
    upsertMedia(orgId, projectId, project, reference, metadata = {}){ return projectMedia.upsertPhoto(orgId, projectId, project, reference, metadata); },
    removeMedia(orgId, projectId, project, mediaId, metadata = {}){ return projectMedia.removePhoto(orgId, projectId, project, mediaId, metadata); },
    async removePhoto(orgId, projectId, project, mediaId, metadata = {}){
      const id = cleanText(mediaId);
      return projectMedia.savePhotos(orgId, projectId, project, projectMedia.normalizePhotos(project?.photos || [], { orgId }).filter((item) => photoIdentity(item) !== id && item.media_id !== id), metadata);
    },
    async savePhotoMarkup(orgId, projectId, project, mediaId, layerId, markup, metadata = {}){
      const id = cleanText(mediaId);
      const layer = media.markupLayerId(layerId);
      const photos = projectMedia.normalizePhotos(project?.photos || [], { orgId }).map((item) => {
        if (photoIdentity(item) !== id && item.media_id !== id) return item;
        return {
          ...item,
          markup: {
            ...(item.markup || {}),
            [layer]: {
              layer_id: layer,
              data: markup || {},
              updated_at: new Date().toISOString()
            }
          }
        };
      });
      return projectMedia.savePhotos(orgId, projectId, project, photos, metadata);
    }
  };

  // FM-374: the one rule for whether a project is real. A project with data of any kind in it is a real project wherever
  // projects are listed or counted; only a draft nothing was ever written to is left out. Things the platform makes by
  // itself are not data: the generated or saved satellite image, the work plan a new project's scope starts, scope
  // defaults. Every write through the project window marks the project (has_meaningful_activity), so data another
  // store keeps (notes, to-dos, custom field values) makes it real too. Add a new kind of data here, never per view.
  const projectContent = {
    // Workflow states that already mean someone did something with the project.
    ACTIVE_WORKFLOWS: ['proposal_only', 'document_only', 'drafting_proposal', 'proposal_sent', 'newly_sold', 'measurement_ordered'],
    // Lists on the project document whose entries are data someone added.
    DATA_LISTS: ['proposals', 'proposal_ids', 'documents', 'document_ids', 'uploaded_documents', 'material_lists', 'material_list_ids', 'todos', 'action_items', 'contact_ids', 'pins'],
    isGeneratedPhoto(photo = {}){
      const ref = photo && typeof photo === 'object' ? photo : {};
      const metadata = ref.metadata && typeof ref.metadata === 'object' ? ref.metadata : {};
      return projectMedia.isSatelliteMedia(ref)
        || firstText(ref.source, metadata.source) === projectMedia.SATELLITE_MEDIA_SOURCE
        || ref.id === projectMedia.TOP_DOWN_THUMBNAIL_ID
        || firstText(ref.designator, metadata.designator) === projectMedia.TOP_DOWN_THUMBNAIL_DESIGNATOR
        || ref.is_top_down_thumbnail === true || metadata.is_top_down_thumbnail === true;
    },
    hasContent(project = {}){
      const p = project && typeof project === 'object' ? project : {};
      if (p.has_meaningful_activity === true || p.meaningful_activity === true) return true;
      if (projectContent.ACTIVE_WORKFLOWS.includes(cleanText(p.workflow_state).toLowerCase())) return true;
      if (measurementProjectId(p) || cleanText(p.proposal_id, p.active_proposal_id)) return true;
      if (firstText(p.title, p.project_title, p.address, p.project_notes, p.notes, p.tech_notes,
        p.customer_name, p.customer_email, p.customer_phone, p.primary_contact_name, p.primary_contact_email, p.primary_contact_phone)) return true;
      if (projectContent.DATA_LISTS.some((key) => Array.isArray(p[key]) && p[key].length)) return true;
      if ((Array.isArray(p.contacts) ? p.contacts : []).some((contact) => firstText(contact?.name, contact?.email, contact?.phone, contact?.address, contact?.default_address))) return true;
      if ((Array.isArray(p.photos) ? p.photos : []).some((photo) => photo && !photo.uploading && !projectContent.isGeneratedPhoto(photo))) return true;
      if ((Array.isArray(p.events) ? p.events : []).some((event) => event && !['cancelled', 'canceled', 'deleted'].includes(firstText(event.status, event.state).toLowerCase()))) return true;
      const scope = p.scope && typeof p.scope === 'object' ? p.scope : {};
      return (Array.isArray(scope.root_items) && scope.root_items.length > 0) || (Array.isArray(scope.pieces) && scope.pieces.length > 0);
    },
    // A draft nothing was written to: the only kind of project a list leaves out.
    isEmptyDraft(project = {}){
      return !projectContent.hasContent(project);
    }
  };

  const dashboard = (() => {
    const MODULE_ID = 'dashboard';
    const DEFAULT_STATS = [
      { id: 'sales_made', label: (globalThis.PlatformLanguage?.text("platform-api","m_2680c31facb03d","Sales") ?? "Sales"), icon: 'fa-handshake' },
      { id: 'revenue', label: (globalThis.PlatformLanguage?.text("platform-api","m_86ad4a76e7e7ca","Revenue") ?? "Revenue"), icon: 'fa-dollar-sign' },
      { id: 'appointments', label: (globalThis.PlatformLanguage?.text("platform-api","m_17bb11ec04c41f","Appointments") ?? "Appointments"), icon: 'fa-calendar-check' },
      { id: 'close_percentage', label: (globalThis.PlatformLanguage?.text("platform-api","m_3742924668fb10","Close") ?? "Close"), icon: 'fa-chart-line' },
    ];
    const DEFAULT_GROUPS = [
      { id: 'tomorrow', label: (globalThis.PlatformLanguage?.text("platform-api","m_222d26f8c0e181","Tomorrow's Appointments") ?? "Tomorrow's Appointments"), preset: 'tomorrow', collapsed_by_default: false },
      { id: 'today', label: (globalThis.PlatformLanguage?.text("platform-api","m_3bf910f0c97215","Today's Appointments") ?? "Today's Appointments"), preset: 'today', collapsed_by_default: false },
    ];
    function toDate(value){
      const date = value instanceof Date ? value : new Date(value);
      return Number.isFinite(date.getTime()) ? date : null;
    }
    function startOfDay(date){
      const d = toDate(date) || new Date();
      d.setHours(0,0,0,0);
      return d;
    }
    function addDays(date, days){
      const d = startOfDay(date);
      d.setDate(d.getDate() + Number(days || 0));
      return d;
    }
    function localDayKey(date){
      const d = toDate(date);
      if (!d) return '';
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    function utcDayKey(date){
      const d = toDate(date);
      return d ? d.toISOString().slice(0, 10) : '';
    }
    function sameDay(a, b){
      const aLocal = localDayKey(a);
      const bLocal = localDayKey(b);
      if (aLocal && bLocal && aLocal === bLocal) return true;
      const aUtc = utcDayKey(a);
      const bUtc = utcDayKey(b);
      return !!(aUtc && bUtc && aUtc === bUtc);
    }
    function inRange(date, start, end){
      const d = toDate(date); const s = toDate(start); const e = toDate(end);
      return !!(d && s && e && d >= s && d < e);
    }
    function money(value){
      const n = Number(String(value ?? '').replace(/[^0-9.-]+/g, ''));
      return Number.isFinite(n) ? n : 0;
    }
    function labelFromConfig(config, namespace, id){
      const value = cleanText(config?.mappings?.labels?.[namespace]?.[id]);
      return value || cleanText(id).replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
    }
    function eventStart(event){ return toDate(event?.start_at || event?.start || event?.starts_at); }
    function eventEnd(event){
      const start = eventStart(event);
      if (!start) return null;
      return toDate(event?.end_at || event?.end) || new Date(start.getTime() + (Number(event?.duration_minutes || event?.duration || 60) * 60000));
    }
    function projectionInstance(project){
      const instances = Array.isArray(project?.work_projection?.instances) ? project.work_projection.instances : [];
      return instances.find((instance) => instance && instance.sales === true) || instances[0] || null;
    }
    function projectStage(project, config){
      const instance = projectionInstance(project);
      const id = cleanText(instance?.stage_id)
        || cleanText(project?.stage || project?.stage_id)
        || cleanText(project?.lifecycle?.status)
        || 'open';
      const label = cleanText(instance?.stage_title) || project?.mapped_stage?.label || labelFromConfig(config, 'stages', id);
      return { id, label };
    }
    function assignedLabel(event){
      const assigned = Array.isArray(event?.assigned_users) ? event.assigned_users : [];
      if (assigned.length) return assigned.map((user) => user.name || user.email || user.id).filter(Boolean).join(', ');
      const ids = Array.isArray(event?.assigned_user_ids) ? event.assigned_user_ids : [];
      return ids.length ? ids.join(', ') : 'Assign later';
    }
    function projectRevenue(project = {}){
      return money(project.revenue || project.sold_amount || project.contract_value || project.project_value || project.total || project.amount);
    }
    function soldDate(project = {}){
      return toDate(project.lifecycle?.sold_at || project.sold_at || project.closed_at || project.sale_date || project.completed_sale_at);
    }
    function isSold(project = {}){
      const status = cleanText(project.status || '').toLowerCase();
      return !!soldDate(project) || /sold|closed_won|won|job_sold/.test(status);
    }
    function appointmentRan(event, now = new Date()){
      const end = eventEnd(event);
      const status = cleanText(event?.status).toLowerCase();
      return ['completed','complete','done','ran','finished'].includes(status) || (end && end <= now);
    }
    function normalizeConfig(raw = {}){
      const data = objectValue(raw);
      const groups = Array.isArray(data.appointment_groups) && data.appointment_groups.length ? data.appointment_groups : DEFAULT_GROUPS;
      return {
        schema_version: 1,
        ...data,
        stats: Array.isArray(data.stats) && data.stats.length ? data.stats : DEFAULT_STATS,
        appointment_groups: groups.map(normalizeAppointmentGroup),
      };
    }
    function inferGroupPreset(group = {}){
      const key = cleanText(group.preset || group.id || group.label || group.title).toLowerCase().replace(/[^a-z0-9]+/g, "_");
      if (key.includes("tomorrow")) return "tomorrow";
      if (key.includes("today")) return "today";
      if (key.includes("future")) return "future";
      if (key.includes("past_due") || key.includes("pastdue")) return "past_due";
      return cleanText(group.preset);
    }
    function normalizeAppointmentGroup(group = {}){
      const preset = inferGroupPreset(group);
      return {
        ...group,
        id: cleanText(group.id || preset || group.label),
        label: cleanText(group.label || group.title || group.id || preset),
        preset,
        collapsed_by_default: group.collapsed_by_default === true,
      };
    }
    async function loadConfig(orgId, branchId = 'default', options = {}){
      let raw = null;
      let listedModules = false;
      if (options.ensureDefaults !== false && api.branchModules?.list) {
        try {
          const modules = await api.branchModules.list(orgId, branchId);
          listedModules = true;
          const listed = (Array.isArray(modules) ? modules : []).find((module) => cleanText(module?.module || module?.id) === MODULE_ID);
          raw = listed?.data || listed || null;
        } catch (error) {}
      }
      if (!raw && !listedModules) {
        try {
          const module = await api.branchModules.get(orgId, branchId, MODULE_ID);
          raw = module?.data || module || null;
        } catch (error) {}
      }
      // Reads never write: a missing dashboard module simply reads as the
      // defaults (normalizeConfig). Only an explicit persistDefaults caller
      // (a settings surface) stores them, and only when the module list
      // confirmed it is missing.
      const config = normalizeConfig(raw || {});
      if (!raw && listedModules && options.persistDefaults === true) {
        api.branchModules.save(orgId, branchId, MODULE_ID, config, { kind: 'branch_dashboard' }).catch(() => null);
      }
      return config;
    }
    function eventProject(event, projects){
      return (Array.isArray(projects) ? projects : []).find((project) => String(project.id) === String(event?.project_id)) || {};
    }
    function eventTile(event, projects, schedulingConfig = null){
      const project = eventProject(event, projects);
      const stage = projectStage(project, schedulingConfig);
      return { event, project, stage, salesperson: assignedLabel(event), start_at: eventStart(event)?.toISOString() || '' };
    }
    function groupEventsForPreset(events, preset, now = new Date()){
      if (preset === 'today') return events.filter((event) => sameDay(eventStart(event), now));
      if (preset === 'tomorrow') return events.filter((event) => sameDay(eventStart(event), addDays(now, 1)));
      if (preset === 'future') return events.filter((event) => (eventStart(event) || 0) >= addDays(now, 2));
      if (preset === 'past_due') return events.filter((event) => (eventEnd(event) || 0) < startOfDay(now) && !appointmentRan(event, now));
      return [];
    }
    function getDashboardProjectGroups({ projects = [], events = [], dashboardConfig = {}, schedulingConfig = {}, now = new Date() } = {}){
      const config = normalizeConfig(dashboardConfig);
      return config.appointment_groups.map((group) => {
        let groupEvents = [];
        if (group.preset) groupEvents = groupEventsForPreset(events, group.preset, now);
        else if (group.start_offset_days != null || group.end_offset_days != null) {
          const start = addDays(now, Number(group.start_offset_days || 0));
          const end = addDays(now, Number(group.end_offset_days ?? Number(group.start_offset_days || 0) + 1));
          groupEvents = events.filter((event) => inRange(eventStart(event), start, end));
        }
        groupEvents = groupEvents.sort((a, b) => (eventStart(a) || 0) - (eventStart(b) || 0));
        return {
          ...group,
          id: cleanText(group.id || group.preset || group.label),
          label: cleanText(group.label || group.title || group.id),
          collapsed_by_default: group.collapsed_by_default === true,
          items: groupEvents.map((event) => eventTile(event, projects, schedulingConfig)),
        };
      });
    }
    function statsForRange({ projects = [], events = [], start, end, now = new Date() } = {}){
      const rangeEvents = (Array.isArray(events) ? events : []).filter((event) => inRange(eventStart(event), start, end));
      const ranEvents = rangeEvents.filter((event) => appointmentRan(event, now));
      const soldProjects = (Array.isArray(projects) ? projects : []).filter((project) => {
        const date = soldDate(project);
        return isSold(project) && (!date || inRange(date, start, end));
      });
      const sales = soldProjects.length;
      const revenue = soldProjects.reduce((sum, project) => sum + projectRevenue(project), 0);
      const close = ranEvents.length ? Math.round((sales / ranEvents.length) * 100) : 0;
      return {
        sales_made: sales,
        revenue,
        appointments: { ran: ranEvents.length, total: rangeEvents.length },
        close_percentage: close,
      };
    }
    function formatStatValue(statId, value){
      if (statId === 'revenue') return `$${Math.round(Number(value || 0)).toLocaleString(globalThis.PlatformLanguage?.formatLocale?.())}`;
      if (statId === 'appointments') return `${Number(value?.ran || 0)}/${Number(value?.total || 0)}`;
      if (statId === 'close_percentage') return `${Number(value || 0)}%`;
      return String(value ?? 0);
    }
    return {
      defaultStats(){ return DEFAULT_STATS.map((item) => ({ ...item })); },
      defaultGroups(){ return DEFAULT_GROUPS.map((item) => ({ ...item })); },
      loadConfig,
      normalizeConfig,
      getDashboardProjectGroups,
      statsForRange,
      formatStatValue,
      appointmentRan,
    };
  })();

  const branchModuleListCache = new Map();
  const branchModuleListPending = new Map();
  const customerPortals = {
    get(orgId, projectId){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/customer-portal`));
    },
    ensure(orgId, projectId, data = {}){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/customer-portal`), {
        method: 'POST',
        body: data || {}
      });
    },
    update(orgId, projectId, data = {}){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/customer-portal`), {
        method: 'PATCH',
        body: data || {}
      });
    },
    shareMedia(orgId, projectId, mediaIds = [], options = {}){
      return customerPortals.update(orgId, projectId, {
        share_media_ids: Array.isArray(mediaIds) ? mediaIds : [mediaIds],
        // This is intentionally an API-only control. Portal UI callers omit it and share markup.
        include_markup: options.includeMarkup ?? options.include_markup ?? true
      });
    },
    unshareMedia(orgId, projectId, mediaIds = []){
      return customerPortals.update(orgId, projectId, { unshare_media_ids: Array.isArray(mediaIds) ? mediaIds : [mediaIds] });
    },
    // A document is in the portal only when sent or shared; hiding keeps even a sent one out (GP-242).
    shareDocuments(orgId, projectId, documentIds = []){
      return customerPortals.update(orgId, projectId, { share_document_ids: Array.isArray(documentIds) ? documentIds : [documentIds] });
    },
    unshareDocuments(orgId, projectId, documentIds = []){
      return customerPortals.update(orgId, projectId, { unshare_document_ids: Array.isArray(documentIds) ? documentIds : [documentIds] });
    },
    activity(orgId, projectId){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/customer-portal/activity`));
    },
    shares(orgId, projectId){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/customer-portal/shares`));
    },
    createShare(orgId, projectId, data = {}){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/customer-portal/shares`), { method:'POST', body:data || {} });
    },
    revokeShare(orgId, projectId, shareId){
      return request(orgPath(orgId, `/projects/${enc(projectId)}/customer-portal/shares/${enc(shareId)}`), { method:'DELETE' });
    },
    publicGet(portalUuid, options = {}){
      const preview = options.preview === true;
      const path = preview ? `/customer-portals/preview/${enc(portalUuid)}` : `/customer-portals/${enc(portalUuid)}`;
      return request(path, { credentials: preview ? 'include' : 'same-origin' });
    },
    publicAppointmentAvailability(portalUuid, eventId, options = {}){
      const params = new URLSearchParams();
      if (options.startDate || options.start_date) params.set('start_date', options.startDate || options.start_date);
      if (options.endDate || options.end_date) params.set('end_date', options.endDate || options.end_date);
      if (options.days) params.set('days', String(options.days));
      const query = params.toString();
      return request(`/customer-portals/${enc(portalUuid)}/appointments/${enc(eventId)}/availability${query ? `?${query}` : ''}`, { credentials:'same-origin' });
    },
    publicHoldAppointment(portalUuid, eventId, slot = {}){
      return request(`/customer-portals/${enc(portalUuid)}/appointments/${enc(eventId)}/holds`, { method:'POST', credentials:'same-origin', body:slot || {} });
    },
    publicCommitAppointment(portalUuid, eventId, holdId){
      return request(`/customer-portals/${enc(portalUuid)}/appointments/${enc(eventId)}/holds/${enc(holdId)}/commit`, { method:'POST', credentials:'same-origin', body:{} });
    },
    publicCancelAppointment(portalUuid, eventId){
      return request(`/customer-portals/${enc(portalUuid)}/appointments/${enc(eventId)}/cancel`, { method:'POST', credentials:'same-origin', body:{} });
    },
    publicCancelAppointmentRequest(portalUuid, eventId){
      return request(`/customer-portals/${enc(portalUuid)}/appointments/${enc(eventId)}/reschedule-request/cancel`, { method:'POST', credentials:'same-origin', body:{} });
    },
    publicShares(portalUuid){
      return request(`/customer-portals/${enc(portalUuid)}/shares`, { credentials:'same-origin' });
    },
    publicCreateShare(portalUuid, data = {}){
      return request(`/customer-portals/${enc(portalUuid)}/shares`, { method:'POST', credentials:'same-origin', body:data || {} });
    },
    publicRevokeShare(portalUuid, shareId){
      return request(`/customer-portals/${enc(portalUuid)}/shares/${enc(shareId)}`, { method:'DELETE', credentials:'same-origin' });
    },
    // The homeowner's financing (docs/architecture/financing.md): their loan came through, and being charged once it has.
    publicFinancingStep(portalUuid, body = {}){
      return request(`/customer-portals/${enc(portalUuid)}/financing`, { method:'POST', credentials:'same-origin', body });
    },
    publicFinancingMethodIntent(portalUuid, body = {}){
      return request(`/customer-portals/${enc(portalUuid)}/financing/payment-method-intent`, { method:'POST', credentials:'same-origin', body });
    },
    publicFinancingAutopay(portalUuid, body = {}){
      return request(`/customer-portals/${enc(portalUuid)}/financing/autopay`, { method:'PUT', credentials:'same-origin', body });
    },
    publicFinancingAutopayOff(portalUuid){
      return request(`/customer-portals/${enc(portalUuid)}/financing/autopay`, { method:'DELETE', credentials:'same-origin' });
    },
    publicTrack(portalUuid, event = {}){
      return request(`/customer-portals/${enc(portalUuid)}/events`, {
        method: 'POST',
        credentials: 'same-origin',
        body: event || {}
      });
    },
    publicUpdateChecklistItem(portalUuid, checklistId, itemId, patch = {}){
      return request(`/customer-portals/${enc(portalUuid)}/checklists/${enc(checklistId)}/items/${enc(itemId)}`, {
        method: 'PATCH',
        credentials: 'same-origin',
        body: patch || {}
      });
    },
    publicAddChecklistItem(portalUuid, checklistId, input = {}){
      return request(`/customer-portals/${enc(portalUuid)}/checklists/${enc(checklistId)}/items`, {
        method: 'POST',
        credentials: 'same-origin',
        body: input || {}
      });
    },
    publicRemoveChecklistItem(portalUuid, checklistId, itemId){
      return request(`/customer-portals/${enc(portalUuid)}/checklists/${enc(checklistId)}/items/${enc(itemId)}`, {
        method: 'DELETE',
        credentials: 'same-origin'
      });
    },
    publicAttachChecklistEvidence(portalUuid, checklistId, itemId, file, requirementId = ''){
      const form = new FormData();
      form.append('file', file, file?.name || 'customer-checklist-evidence');
      if (requirementId) form.append('requirement_id', requirementId);
      return request(`/customer-portals/${enc(portalUuid)}/checklists/${enc(checklistId)}/items/${enc(itemId)}/attachments`, {
        method: 'POST',
        credentials: 'same-origin',
        body: form
      });
    },
    // ── Punch list sign-offs (customer-portal-v2 spec §8.2) ────────────────
    // `signature` is null when the list does not require one; the server
    // decides whether that is acceptable, not the client.
    publicSubmitPunchList(portalUuid, checklistId, signature = null){
      return request(`/customer-portals/${enc(portalUuid)}/punch-lists/${enc(checklistId)}/submit`, {
        method: 'POST',
        credentials: 'same-origin',
        body: signature ? { signature } : {}
      });
    },
    publicAcceptPunchList(portalUuid, checklistId, signature = null){
      return request(`/customer-portals/${enc(portalUuid)}/punch-lists/${enc(checklistId)}/accept`, {
        method: 'POST',
        credentials: 'same-origin',
        body: signature ? { signature } : {}
      });
    },
    publicChecklistVoiceUrl(portalUuid, checklistId){
      return url(`/customer-portals/${enc(portalUuid)}/checklists/${enc(checklistId)}/voice`);
    },
    publicMediaUrl(portalUuid, mediaId, options = {}){
      const preview = options.preview === true;
      const variant = cleanText(options.variant || 'original') || 'original';
      const prefix = preview ? '/customer-portals/preview' : '/customer-portals';
      return url(`${prefix}/${enc(portalUuid)}/media/${enc(mediaId)}/file?variant=${enc(variant)}`);
    },
    // ── Customer-authored writes (customer-portal-v2 spec §5.2) ────────────
    // Multipart goes through fetch directly: request() JSON-encodes bodies and
    // would stringify the FormData into "[object FormData]".
    async publicUpload(portalUuid, file, options = {}){
      const form = new FormData();
      form.append('file', file);
      if (cleanText(options.caption)) form.append('caption', cleanText(options.caption));
      const response = await fetch(url(`/customer-portals/${enc(portalUuid)}/uploads`), {
        method: 'POST',
        credentials: 'same-origin',
        body: form
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(payload?.message || 'That file could not be uploaded.');
        error.code = payload?.error || 'portal_upload_failed';
        throw error;
      }
      return payload;
    },
    publicWithdrawUpload(portalUuid, mediaId){
      return request(`/customer-portals/${enc(portalUuid)}/uploads/${enc(mediaId)}`, {
        method: 'DELETE',
        credentials: 'same-origin'
      });
    },
    publicMediaComments(portalUuid, mediaId){
      return request(`/customer-portals/${enc(portalUuid)}/media/${enc(mediaId)}/comments`, { credentials: 'same-origin' });
    },
    publicAddMediaComment(portalUuid, mediaId, body){
      return request(`/customer-portals/${enc(portalUuid)}/media/${enc(mediaId)}/comments`, {
        method: 'POST',
        credentials: 'same-origin',
        body: { body }
      });
    },
    publicWithdrawMediaComment(portalUuid, mediaId, commentId){
      return request(`/customer-portals/${enc(portalUuid)}/media/${enc(mediaId)}/comments/${enc(commentId)}`, {
        method: 'DELETE',
        credentials: 'same-origin'
      });
    }
  };
  function branchModuleListKey(orgId, branchId){
    return `${cleanText(orgId)}::${cleanText(branchId || 'default')}`;
  }
  function normalizeBranchModuleList(result){
    return Array.isArray(result?.modules) ? result.modules : (Array.isArray(result?.documents) ? result.documents : []);
  }

  const labor = {
    async crews(orgId, branchId = 'default'){
      const [assignableResult, configurationResult, groupsResult] = await Promise.all([
        workforce.assignableResources(orgId, branchId),
        workforce.configuration(orgId, branchId).catch(() => ({ configuration:{} })),
        workforce.resourceGroups(orgId, branchId).catch(() => ({ resource_groups:[] }))
      ]);
      const crews = Array.isArray(assignableResult?.assignable_resources)
        ? assignableResult.assignable_resources
        : (Array.isArray(assignableResult?.resources) ? assignableResult.resources : []);
      const resourceGroups = Array.isArray(groupsResult?.resource_groups) ? groupsResult.resource_groups : (Array.isArray(groupsResult?.groups) ? groupsResult.groups : []);
      const configuration = configurationResult?.configuration || configurationResult?.settings || {};
      return {
        ok:true,
        ...assignableResult,
        settings:{ ...configuration, crews, resource_groups:resourceGroups },
        crews,
        resource_groups:resourceGroups
      };
    },
    async saveCrews(orgId, branchId = 'default', settings = {}){
      await workforce.saveConfiguration(orgId, branchId, {
        expected_revision: settings.expected_revision,
        terminology: settings.terminology || {},
        role_definitions: settings.role_definitions || settings.role_defaults || []
      });
      return labor.crews(orgId, branchId);
    },
    async upsertCrew(orgId, branchId = 'default', crew = {}){
      const id = cleanText(crew?.id);
      const group = {
        ...crew,
        members: (Array.isArray(crew?.members) ? crew.members : []).map((member) => ({
          user_id:cleanText(member?.user_id || member?.id),
          role_id:cleanText(member?.role_id || member?.role),
          is_lead:member?.is_lead === true || member?.is_foreman === true
        })).filter((member) => member.user_id),
        primary_member_user_id:cleanText(crew?.primary_member_user_id || crew?.foreman_user_id || crew?.foreman_member_id),
        capability_scope_ids:Array.isArray(crew?.capability_scope_ids) ? crew.capability_scope_ids : (Array.isArray(crew?.supported_scope_ids) ? crew.supported_scope_ids : (Array.isArray(crew?.project_types) ? crew.project_types : []))
      };
      if (id) await workforce.updateResourceGroup(orgId, branchId, id, group);
      else await workforce.createResourceGroup(orgId, branchId, group);
      return labor.crews(orgId, branchId);
    },
    async archiveCrew(orgId, branchId = 'default', crewId){
      await workforce.archiveResourceGroup(orgId, branchId, crewId);
      return labor.crews(orgId, branchId);
    }
  };

  const contacts = {
    settings(orgId){return request(orgPath(orgId,'/contacts/settings'));},
    saveSettings(orgId,settings){return request(orgPath(orgId,'/contacts/settings'),{method:'PUT',body:settings});},
    options(orgId,kind='either'){return request(orgPath(orgId,'/contacts/options')+'?kind='+enc(kind));},
    /* Contacts are records of their own (docs/architecture/contacts.md). A reference is a contact id or {contact_id}. */
    list(orgId,query={}){const params=new URLSearchParams();for(const key of ['q','kind','tag','after','limit'])if(query[key])params.set(key,String(query[key]));const qs=params.toString();return request(orgPath(orgId,'/contacts')+(qs?'?'+qs:''));},
    async listAll(orgId,query={}){const rows=[];let after='';do{const page=await contacts.list(orgId,{...query,limit:200,after});rows.push(...(page.contacts||[]));after=page.next||'';}while(after&&rows.length<20000);return rows;},
    get(orgId,reference){const id=typeof reference==='string'?reference:reference?.contact_id;return request(orgPath(orgId,'/contacts/'+enc(id)));},
    create(orgId,contact={}){return request(orgPath(orgId,'/contacts'),{method:'POST',body:contact||{}});},
    /* A contact's history (GP-533): its own events and its projects' activity, newest first; `before` pages older ones. */
    activity(orgId,contactId,options={}){const params=new URLSearchParams();if(options.limit)params.set('limit',String(options.limit));if(options.before)params.set('before',options.before);const qs=params.toString();return request(orgPath(orgId,'/contacts/'+enc(contactId)+'/activity')+(qs?'?'+qs:''));},
    update(orgId,contactId,changes={},expectedRevision){return request(orgPath(orgId,'/contacts/'+enc(contactId)),{method:'PATCH',body:{contact:changes||{},...(expectedRevision?{expected_revision:expectedRevision}:{})}});},
    match(orgId,points={}){return request(orgPath(orgId,'/contacts/match'),{method:'POST',body:points||{}});},
    merge(orgId,survivorId,mergedId,prefer={}){return request(orgPath(orgId,'/contacts/'+enc(survivorId)+'/merge'),{method:'POST',body:{merged_id:mergedId,prefer}});},
    duplicates(orgId,kind='contact'){return request(orgPath(orgId,'/contacts/duplicates')+'?kind='+enc(kind));},
    dismissDuplicate(orgId,kind,firstId,secondId){return request(orgPath(orgId,'/contacts/duplicates/dismiss'),{method:'POST',body:{kind,first_id:firstId,second_id:secondId}});},
    setProjectContacts(orgId,projectId,links=[]){return request(orgPath(orgId,'/projects/'+enc(projectId)+'/contacts'),{method:'PUT',body:{contacts:links}});},
    mergeProjects(orgId,survivorId,mergedId){return request(orgPath(orgId,'/projects/'+enc(survivorId)+'/merge'),{method:'POST',body:{merged_id:mergedId}});},
    media(orgId,reference){const id=typeof reference==='string'?reference:reference?.contact_id;return request(orgPath(orgId,'/media')+'?contact_id='+enc(id));}
  };
  const contactImports = {
    // file: a File/Blob from an <input type=file>; options.mapping overrides
    // CSV column mapping ({ columnIndexOrHeader: field }).
    preview(orgId, file, options = {}){
      const form = new FormData();
      form.append('file', file, (file && file.name) || 'contacts');
      if (file && file.name) form.append('filename', file.name);
      if (options.mapping && typeof options.mapping === 'object') form.append('mapping', JSON.stringify(options.mapping));
      if (options.sourceLabel || options.source_label) form.append('source_label', options.sourceLabel || options.source_label);
      return request(orgPath(orgId, '/contact-imports/preview'), { method:'POST', body:form });
    },
    previewContent(orgId, payload = {}){
      return request(orgPath(orgId, '/contact-imports/preview'), { method:'POST', body:payload || {} });
    },
    commit(orgId, importId, options = {}){
      return request(orgPath(orgId, `/contact-imports/${enc(importId)}/commit`), {
        method:'POST',
        body:{
          tags: Array.isArray(options.tags) ? options.tags : [],
          duplicate_action: options.duplicateAction || options.duplicate_action || 'skip',
          import_photos: options.import_photos === true || options.importPhotos === true,
          decisions: options.decisions && typeof options.decisions === 'object' ? options.decisions : {}
        }
      });
    },
    list(orgId){ return request(orgPath(orgId, '/contact-imports')); },
    get(orgId, importId){ return request(orgPath(orgId, `/contact-imports/${enc(importId)}`)); },
    discard(orgId, importId){ return request(orgPath(orgId, `/contact-imports/${enc(importId)}`), { method:'DELETE' }); },
    undo(orgId, importId){ return request(orgPath(orgId, `/contact-imports/${enc(importId)}/undo`), { method:'POST', body:{} }); }
  };

  // Shared discovery, data reads and actions for every app. Domain APIs remain
  // available while their UI calls migrate; tenant code never registers handlers.
  const publicationPath = (orgId, suffix) => new URL(
    `${baseUrl().replace(/\/platform\/?$/, '')}/publication/organizations/${enc(orgId)}${suffix}`,
    location.href
  ).href;
  const publication = {
    resolveWidget(orgId, input){return request(publicationPath(orgId, '/widgets/resolve'), {method:'POST',body:input});},
    measurements(orgId, projectId){ return request(publicationPath(orgId, `/projects/${enc(projectId)}/measurements`)); },
    catalog(orgId, options = {}){
      const query = new URLSearchParams();
      for (const name of ['scope', 'projectId', 'branchId']) if (options[name]) query.set(name, options[name]);
      return request(publicationPath(orgId, `/catalog?${query}`));
    },
    read(orgId, source){ return request(publicationPath(orgId, '/data/read'), { method: 'POST', body: source }); },
    list(orgId, source, page = {}){ return request(publicationPath(orgId, '/data/list'), { method: 'POST', body: { source, ...page } }); },
    invoke(orgId, action, target, input = {}, options = {}){
      return request(publicationPath(orgId, '/actions/invoke'), { method: 'POST', body: {
        action, target, input,
        ...(options.version ? { version: options.version } : {}),
        ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
        ...(options.expectedImplementation ? { expectedImplementation: options.expectedImplementation } : {})
      } });
    }
  };

  const api = {
    terminologyConfiguration(orgId,branchId='default'){return request(orgPath(orgId,`/branch/${enc(branchId)}/terminology`));},
    terminologyAssistant: {
      context(orgId){return request(orgPath(orgId,'/terminology-assistant'));},
      createThread(orgId,body={}){return request(orgPath(orgId,'/terminology-assistant/threads'),{method:'POST',body});},
      thread(orgId,id){return request(orgPath(orgId,`/terminology-assistant/threads/${enc(id)}`));},
      send(orgId,id,body,options={}){return request(orgPath(orgId,`/terminology-assistant/threads/${enc(id)}/messages`),{method:'POST',body,signal:options.signal});}
    },
    notificationAssistant: {
      context(orgId){return request(orgPath(orgId,'/notification-assistant'));},
      createThread(orgId,body={}){return request(orgPath(orgId,'/notification-assistant/threads'),{method:'POST',body});},
      thread(orgId,id){return request(orgPath(orgId,`/notification-assistant/threads/${enc(id)}`));},
      send(orgId,id,body,options={}){return request(orgPath(orgId,`/notification-assistant/threads/${enc(id)}/messages`),{method:'POST',body,signal:options.signal});}
    },
    publication,
    configure,
    baseUrl,
    url,
    request,
    fetch: sharedFetch,
    readTogether,
    bootstrap,
    auth,
    identities,
    preferences,
    localization,
    orgs,
    credits,
    leads,
    tagging,
    search,
    notifications,
    attention,
    actionItems,
    lists,
    work,
    scopes,
    crm,
    listActions,
    workforce,
    connections,
    userActivity,
    customerPortals,
    branches,
    documents,
    projects: collectionMethods('projects', 'platform_project'),
    customers: collectionMethods('customers', 'customer'),
    contactImports,
    contacts,
    users: {
      ...collectionMethods('users', 'organization_user'),
      ...orgUsers
    },
    notificationDocuments: collectionMethods('notifications', 'platform_notification'),
    actionItemDocuments: collectionMethods('action_items', 'platform_action_item'),
    activityDocuments: collectionMethods('activity', 'user_activity'),
    customerPortalDocuments: collectionMethods('customer_portals', 'customer_portal_access'),
    appointments,
    routing: {
      // Both only read: a plan is applied through the ordinary event writers.
      travel(orgId, date){
        return request(orgPath(orgId, `/routing/travel?date=${encodeURIComponent(date)}`));
      },
      preview(orgId, payload = {}){
        return request(orgPath(orgId, '/routing/preview'), { method:'POST', body:payload });
      }
    },
    calendarEvents: collectionMethods('calendar_events', 'calendar_event'),
    collection: collectionMethods,
    media,
    brandingMedia,
    mediaStorage,
    appFlags,
    capabilities,
    terminologyAgent: {
      async ask(orgId, payload = {}){
        const result = await request(orgPath(orgId, '/terminology-agent'), { method:'POST', body:payload });
        return result?.result || result;
      }
    },
    mediaFields,
    labor,
    dashboard,
    projectDocuments,
    projectDocumentMarkup,
    projectDocumentFolders,
    projectMedia,
    projectContent,
    branchModules: {
      async list(orgId, branchId){
        const key = branchModuleListKey(orgId, branchId);
        if (branchModuleListCache.has(key)) return branchModuleListCache.get(key);
        if (branchModuleListPending.has(key)) return branchModuleListPending.get(key);
        const pending = branches.modules.list(orgId, branchId).then((result) => {
          const modules = normalizeBranchModuleList(result);
          branchModuleListCache.set(key, modules);
          return modules;
        }).finally(() => {
          branchModuleListPending.delete(key);
        });
        branchModuleListPending.set(key, pending);
        return pending;
      },
      async get(orgId, branchId, moduleId, options = {}){
        if (api.branchModules?.list && options.refresh !== true) {
          try {
            const modules = await api.branchModules.list(orgId, branchId);
            const found = modules.find((module) => cleanText(module?.module || module?.id) === cleanText(moduleId));
            if (!found) return null;
            return found;
          } catch (error) {
            return null;
          }
        }
        const data = await branches.modules.get(orgId, branchId, moduleId);
        return data?.module || null;
      },
      async save(orgId, branchId, moduleId, data, metadata = {}){
        const result = await branches.modules.save(orgId, branchId, moduleId, data, metadata);
        const module = result?.module || null;
        const key = branchModuleListKey(orgId, branchId);
        if (module && branchModuleListCache.has(key)) {
          const modules = branchModuleListCache.get(key).filter((item) => cleanText(item?.module || item?.id) !== cleanText(moduleId));
          modules.push(module);
          branchModuleListCache.set(key, modules);
        } else {
          branchModuleListCache.delete(key);
        }
        return module;
      },
      async patch(orgId, branchId, moduleId, data, metadata = {}){
        const result = await branches.modules.patch(orgId, branchId, moduleId, data, metadata);
        const module = result?.module || null;
        const key = branchModuleListKey(orgId, branchId);
        if (module && branchModuleListCache.has(key)) {
          const modules = branchModuleListCache.get(key).filter((item) => cleanText(item?.module || item?.id) !== cleanText(moduleId));
          modules.push(module);
          branchModuleListCache.set(key, modules);
        } else {
          branchModuleListCache.delete(key);
        }
        return module;
      }
    }
  };

  api.projects.baseline = (id) => {
    const entry = projectBaselines.get(cleanText(id));
    return entry ? { data: JSON.parse(JSON.stringify(entry.data)), revision: entry.revision } : null;
  };
  api.projects.advanceBaseline = (id, fields = {}) => {
    const entry = projectBaselines.get(cleanText(id));
    if (!entry || !fields || typeof fields !== 'object') return;
    try { Object.assign(entry.data, JSON.parse(JSON.stringify(fields))); } catch {}
  };
  api.projects.forgetBaseline = (id) => { projectBaselines.delete(cleanText(id)); projectCardBaselines.delete(cleanText(id)); };
  // R4-EQ-1: the project window hydrates its form from a fresh server read;
  // that copy becomes the diff base, so values the form shows unchanged are
  // never sent as edits (even when an older read was remembered first).
  api.projects.rebaseline = (id, data, revision = 0) => {
    const key = cleanText(id);
    if (!key || !data || typeof data !== 'object' || Array.isArray(data)) return;
    try { projectBaselines.set(key, { data: JSON.parse(JSON.stringify(data)), revision: Number(revision || 0) }); projectCardBaselines.delete(key); } catch {}
  };

  configure({ baseUrl: APP.platformApiBase || '' });
  root.PlatformAPI = api;
  // The portal page asks for its start-up facts in one request (docs/architecture/shared-reads.md).
  if (APP.portalBootstrap === true) { try { bootstrap.start(bootstrap.portalPaths(APP.userOrgId || APP.orgId, APP.userBranchId)); } catch (_) {} }
})();
