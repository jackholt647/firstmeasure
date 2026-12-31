/* public/libraries/guided-experiences/guided-experiences.js
 * Guided experiences in the browser (docs/architecture/guided-experiences.md): the runtime that plays in-app
 * setups, overlay tutorials, agentic tutorials (a tour told in the open conversation, GP-326) and the assistant's
 * suggested questions, all defined as data on the server.
 *
 *   window.FirstMateGuides
 *     refresh()                     reload what this person may play for the current page
 *     preload(projectId)            read once what may play on a project's tabs, so a tab's tour starts at once
 *     play(id, { replay, over })    play one now (a tutorial replay, a setup from a button); `over` plays a tour over
 *                                   the setup playing in this frame rather than after it; `container` (an element of
 *                                   this frame) draws a setup's sheet inside it rather than over the page, only for the
 *                                   caller that asks (a setup started from a settings pane, GP-78), and `signal`
 *                                   aborting ends it there
 *     preview(id)                   play one as if seen for the first time, recording nothing (trying an announcement)
 *     test(resolved)                development: play one the server resolved for a test (dev console Setup tests)
 *     require(stepId)               ask a setup step (and what it requires) only if the data says it is unanswered
 *     faqs(tab)                     the assistant's suggested questions for a project tab
 *     attachAssistant(drawer, api)  draws those questions above an assistant composer (platform-assistant.js)
 *     overlay                       the overlay tutorial engine, run(steps, options)
 *     registerKind(kind, player)    a player for a kind of experience (guided-setup.js registers modal and agentic)
 *     registerChat(tab, open)       the conversation a tab's agentic tutorial is told in (GP-326): `open()` shows it and
 *                                   returns its assistant surface; returns the unregister
 *     holdPage(cover)               while a player's cover is up, the page does not scroll and the cover is the visible
 *                                   screen (--gx-vh): one scroller on a phone, even with its keyboard open; returns release
 *
 * Triggers are data: `before_action` holds a click on a matching button, plays the experience and then lets the
 * click through; `tab_opened` plays when a project or portal tab opens (with `skip: 'later'`, a skip there only puts it
 * off: its other triggers wait out the session it was skipped in, FM-553); `after_experience` follows another experience;
 * `app_loaded` plays once when the portal loads, for announcements; `workflow_opened` plays when a document workflow
 * opens for a kind of document (`document_type`); `panel_opened` and `panel_closed` play when a project window panel
 * that is not a tab (the details tray, `project.details`) opens or the person closes it; `surface_opened` plays when the
 * page shows a surface inside a tab (the report order, `project.report_order`): every tour belongs to one surface, and
 * one that finds itself on another pauses at its step and carries on there later (GP-204, "Surfaces" below). While such a panel covers the
 * page (the tray on a phone), or a window covers it (a project window over a portal tab, GP-255), a tab's tour waits,
 * and plays when it closes. Where the panel is a column beside the tab
 * (the tray on a desktop), a tour of it still to play (`covering: false`) goes first and the tab's tour follows it
 * (GP-88). A tab's tour closed before it was used
 * counts as dismissed only once the person then does something on the tab; left without that, it plays again on the
 * next visit (holdSkip, GP-36). What
 * someone has seen is kept on the server (progress), never in this page. The overlay and every popover are left out
 * of session replays (data-fmr-ignore).
 *
 * Launch points (docs/architecture/flows.md, "Launch points", GP-324): a setup that names a `launch_point` is one of
 * that point's candidates (`{ id: 'guided', kind: 'guided_setup', experience_id, label }`). Before it plays, the runtime
 * asks the point (FirstMateFlowLaunch.choose, libraries/flows/launch.js, loaded beside this file). Picked, or the only
 * candidate, it plays as always; another pick opens instead (FirstMateFlowLaunch.open: the point's opener, else the
 * flow itself) and nothing plays: the setup stays to do and a held click is dropped (as `resume: false`), so the
 * action does not run on top of what opened. The person closing the selector drops the click too. A replay, a preview
 * and a test play the setup itself.
 */
(function(root){
  'use strict';
  if (root.FirstMateGuides) return;
  const document = root.document;
  const SCRIPT_SRC = String(document?.currentScript?.src || '');
  const NS = 'guided-experiences';
  const clean = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  /** Copy from a definition ({ key, text }) or a library string, through PlatformLanguage. */
  // A definition's English is the config library's (edited on dev), so in English it is shown as it comes, over any
  // catalog English for its key; this library's own strings take the library's English from `copy_overrides`.
  // Other languages keep their translation.
  const overrides = {};
  const english = () => { const locale = clean(root.PlatformLanguage?.locale?.() || root.document?.documentElement?.lang || 'en').toLowerCase(); return !locale || locale.startsWith('en'); };
  const L = (copy, fallback) => {
    const key = copy && typeof copy === 'object' ? copy.key : copy;
    if (key && overrides[key] !== undefined && english()) return overrides[key];
    if (copy && typeof copy === 'object' && english() && typeof copy.text === 'string') return copy.text;
    if (copy && typeof copy === 'object') return root.PlatformLanguage?.text?.(NS, copy.key, copy.text) ?? copy.text;
    return root.PlatformLanguage?.text?.(NS, copy, fallback) ?? fallback;
  };
  /** Copy as HTML: escaped text, marked with its key so a development editor can change it in place. */
  const H = (copy, fallback) => {
    const key = copy && typeof copy === 'object' ? copy.key : copy;
    const value = esc(L(copy, fallback));
    return devState.editor && key ? `<span class="gx-copy" data-gx-copy="${esc(key)}">${value}</span>` : value;
  };
  const devState = { editor: false };
  // Settled once the first list answers (or fails): whether this person is in the development tools audience, so the
  // dev console asks its own endpoint only for them and an assignee's page load makes no request that answers 403.
  let devKnown = null;
  const devAccess = new Promise((resolve) => { devKnown = resolve; });
  const reducedMotion = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

  // ── API ────────────────────────────────────────────────────────────────
  const APP = () => root.__APP || {};
  function baseUrl(){
    const configured = clean(APP().guidedExperiencesApiBase);
    if (configured) return configured.replace(/\/+$/, '');
    const platform = clean(APP().platformApiBase);
    if (platform) return platform.replace(/\/v1\/platform\/?$/i, '/v1/guided-experiences').replace(/\/+$/, '');
    return `${root.location.origin}/v1/guided-experiences`;
  }
  function csrf(){
    const name = clean(APP().platformSessionCookieName || 'fm_platform_session');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(name)) return '';
    const prefix = `${encodeURIComponent(name + '_csrf')}=`;
    let jar = ''; try { jar = document.cookie; } catch (_) {}
    const cookie = jar.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
    try { return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : ''; } catch (_) { return ''; }
  }
  async function request(path, options = {}){
    const method = (options.method || 'GET').toUpperCase();
    const headers = { Accept:'application/json' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') { const token = csrf(); if (token) headers['X-Platform-CSRF'] = token; }
    const response = await (globalThis.PlatformAPI?.fetch || fetch)(`${baseUrl()}${path}`, { method, headers, credentials:'include', cache:'no-store', body: options.body === undefined ? undefined : JSON.stringify(options.body) });
    const text = await response.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch (_) {}
    if (!response.ok || data?.ok === false) { const error = new Error(clean(data?.message || data?.error) || `Guided experiences request failed (${response.status})`); error.status = response.status; error.code = clean(data?.error); throw error; }
    return data || {};
  }
  const orgId = () => clean(APP().userOrgId || root.Portal?.currentUser?.orgId);
  const orgPath = (suffix) => `/organizations/${encodeURIComponent(orgId())}${suffix}`;
  const api = {
    list: (tab, projectId) => request(orgPath(`/experiences?tab=${encodeURIComponent(tab || '')}&project_id=${encodeURIComponent(projectId || '')}`)),
    event: (id, body) => request(orgPath(`/experiences/${encodeURIComponent(id)}/events`), { method:'POST', body }),
    complete: (id, body) => request(orgPath(`/experiences/${encodeURIComponent(id)}/complete`), { method:'POST', body }),
    conversation: (id, body) => request(orgPath(`/experiences/${encodeURIComponent(id)}/conversation`), { method:'POST', body }),
    preview: (id, tab, projectId) => request(orgPath(`/experiences/${encodeURIComponent(id)}/preview?tab=${encodeURIComponent(tab || '')}&project_id=${encodeURIComponent(projectId || '')}`)),
    billboardUrl: (id) => `${baseUrl()}/billboards/${encodeURIComponent(id)}`
  };

  // ── Where the person is ────────────────────────────────────────────────
  /** The open project and project tab, from the route (portal core.js): `project` and `projectTab`. */
  function where(){
    const route = object(root.Portal?.navigation?.read?.());
    const portalTab = clean(route.tab);
    if (portalTab && portalTab !== 'viewer') return { projectId: '', tab: portalTab.includes('.') ? portalTab : `portal.${portalTab}` };
    const projectTab = clean(route.projectTab);
    const project = clean(route.project) || lastProject;
    return { projectId: project, tab: projectTab ? (projectTab.includes('.') ? projectTab : `project.${projectTab}`) : '' };
  }
  let lastProject = '';
  // As soon as the project window knows its project, what may play on its tabs is read once (preload).
  root.addEventListener?.('fm:project-modal:hydrated', (event) => { lastProject = clean(event?.detail?.projectId) || lastProject; if (lastProject) preload(lastProject); });

  // ── State ──────────────────────────────────────────────────────────────
  // `visit`: the project tab this frame shows now (see onTabOpened); `current`: the experience playing in this frame.
  const state = { reveals: null, experiences: new Map(), faqs: new Map(), loaded: '', loading: null, playing: null, bypass: new WeakSet(), tabTimers: new Set(), windowTourHold: null, columnless: false, showing: false,
    visit: { key: '', tab: '', projectId: '', generation: 0, armed: false, isActive: null }, current: null, skipped: null, paused: [] };
  const kinds = new Map();

  /*
   * Preload: the last list the server returned for a project, kept in memory (never browser storage) per organization,
   * person and project. The list holds every experience the server says this person may see, wherever its tab is,
   * with their progress, steps (step eligibility already applied) and copy, so when a tab opens the runtime knows at
   * once whether a tour is still to play there. It only decides what to draw first: the server confirms every start.
   */
  const snapshots = new Map();
  const userId = () => clean(APP().userId || root.Portal?.currentUser?.id);
  const snapshotKey = (projectId) => `${orgId()}|${userId()}|${clean(projectId)}`;
  /** Reads the project's list once if this frame has none for it yet; resolves the snapshot, or null. */
  async function preload(projectId){
    for (let attempt = 0; attempt < 2; attempt++) {
      const snapshot = snapshots.get(snapshotKey(projectId));
      if (snapshot) return snapshot;
      // The list is read for the page's own project; another project's tabs are not showing here.
      if (where().projectId !== clean(projectId)) return null;
      if (!(await refresh())) return null;
    }
    return snapshots.get(snapshotKey(projectId)) || null;
  }

  async function refresh(force = false){
    if (!orgId() || !root.fetch) return null;
    const here = where();
    // A project window frame with no project yet (the warm spare, a window before its project arrives) shows nothing
    // to guide, and its list (~500 KB, every experience) would be read again for the project (GP-448). A new project
    // has no id either, but its window announced a tab or a panel: it is showing, and its tours play (GP-467).
    if (!force && !here.projectId && root.FirstMateProjectDocument?.frame && !state.showing) return null;
    const key = `${here.tab}|${here.projectId}`;
    if (!force && state.loaded === key) return state;
    if (state.loading && !force) return state.loading;
    state.loading = api.list(here.tab, here.projectId).then(async (result) => {
      state.experiences = new Map(array(result.experiences).map((entry) => [entry.id, entry]));
      snapshots.set(snapshotKey(here.projectId), { experiences: state.experiences, at: Date.now() });
      Object.keys(overrides).forEach((key) => { delete overrides[key]; });
      Object.assign(overrides, object(result.copy_overrides));
      warmLaunch();
      state.devExperiences = array(result.dev?.experiences);
      if (result.dev?.editor && !devState.editor) { devState.editor = true; installDev(document); }
      devKnown({ editor: devState.editor });
      const reveals = array(result.reveals);
      if (JSON.stringify(reveals) !== JSON.stringify(state.reveals)) {
        const first = state.reveals === null;
        state.reveals = reveals;
        // The project window redraws its tabs (project-request/app.js); nothing to redraw on the first load.
        if (!first || reveals.length) root.dispatchEvent?.(new CustomEvent('fm:guides:tabs-changed', { detail: { reveals } }));
      }
      if (result.faqs?.tab) await keepFaqs(result.faqs.tab, result.faqs);
      else if (here.tab) state.faqs.set(here.tab, { tab: here.tab, questions: [] });
      state.loaded = key;
      root.dispatchEvent?.(new CustomEvent('fm:guides:updated', { detail: { tab: here.tab } }));
      return state;
    }).catch((error) => { console.warn('Guided experiences could not load.', error); devKnown({ editor: devState.editor, failed: true }); return null; }).finally(() => { state.loading = null; });
    return state.loading;
  }

  /** Records an event and mirrors it to the existing analytics (Statsig) without opening any stream. */
  function track(experience, type, extra = {}){
    const here = where();
    const body = { type, tab: here.tab, project_id: here.projectId, ...extra };
    // Where a setup is inside a step (`place`, GP-203) is progress, not something that happened.
    if (type !== 'place') root.FirstMateStatsig?.track?.('guided_experience', { experience: experience.id, version: experience.version, variant: experience.variant?.id, bucket: experience.variant?.bucket, type, step: extra.step_id || '' });
    // Sent in order in the background: nothing on screen waits for the server.
    const sent = eventChain.then(() => api.event(experience.id, body)).catch((error) => { console.warn('Guided experience event not saved.', error); return null; });
    eventChain = sent;
    return sent;
  }
  let eventChain = Promise.resolve();
  /**
   * The order a person went through setups in (GP-173): every play is a run, and every event it records names it; a
   * setup opened from another one's step also names that run, setup and step, so the event log chains one to the other.
   */
  const runId = () => { try { return root.crypto.randomUUID(); } catch (_) { return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`; } };
  const inRun = (send, link) => (type, extra = {}) => send(type, { ...extra, properties: { ...object(extra.properties), ...link } });

  // ── Playing ────────────────────────────────────────────────────────────
  /**
   * One experience at a time for the whole page. The portal and every project window (an iframe of the portal) each
   * load this library, so the lock and the queue live on the top window: whichever frame asks second waits its turn.
   */
  const shared = (() => {
    let host = root;
    try { if (root.top && root.top !== root && root.top.document) host = root.top; } catch (_) { host = root; }
    return host.__fmGuidedLock || (host.__fmGuidedLock = { active: null, queue: [] });
  })();
  /**
   * While the agent navigator drives the screen (docs/architecture/agent-navigation.md) what a trigger would start
   * waits: FirstMateGuides.defer() holds it for the whole page (every frame), as a covering panel holds a tab's tour.
   * Shared on the top window like the lock: `count` holders, `frames` (each frame's suspend and arm hooks) and `quiet`,
   * the tab visits the navigator arrived on, which do not arm until the person goes somewhere themselves.
   */
  const deferral = (() => {
    let host = root;
    try { if (root.top && root.top !== root && root.top.document) host = root.top; } catch (_) { host = root; }
    return host.__fmGuidedDefer || (host.__fmGuidedDefer = { count: 0, frames: new Set(), quiet: new Set() });
  })();
  const deferred = () => deferral.count > 0;
  /**
   * A frame that went away while it held the lock or waited in the queue (a project window closed in the middle of its
   * tour: its frame is removed, so its play never finishes) lets go of both. Otherwise every later tour in the page
   * would wait behind it for good (GP-36).
   */
  const gone = (win) => { try { return !win || win.closed || !win.document; } catch (_) { return true; } };
  function releaseGone(){
    if (shared.active && shared.active.frame !== root && gone(shared.active.frame)) shared.active = null;
    for (let i = shared.queue.length - 1; i >= 0; i--) if (gone(shared.queue[i].frame)) shared.queue.splice(i, 1);
  }
  root.addEventListener?.('pagehide', () => {
    if (shared.active?.frame === root) shared.active = null;
    for (let i = shared.queue.length - 1; i >= 0; i--) if (shared.queue[i].frame === root) shared.queue.splice(i, 1);
    try { nextInQueue(); } catch (_) {}
  });
  function nextInQueue(){
    releaseGone();
    while (!shared.active && shared.queue.length) {
      const request = shared.queue.shift();
      try { request.run(); return; } catch (_) { /* that frame is gone */ }
    }
  }
  /**
   * Whether what a play was asked for is no longer on screen (GP-209): its caller's `signal` aborted (More apps closed)
   * or its `showing()` says so (a workflow covered or gone). Asked at every wait before anything is drawn (the queue,
   * an app welcome, the server's answer), so a tour never draws over something the person already closed.
   */
  function offScreen(options){
    if (options?.signal?.aborted) return true;
    if (typeof options?.showing !== 'function') return false;
    try { return !options.showing(); } catch (_) { return true; }
  }
  /** `signal` aborting ends the experience playing under `control` (the overlay's control.end): nothing is recorded. */
  const enders = new WeakMap();
  function endWith(signal, control){
    if (!signal?.addEventListener) return;
    const stop = () => {
      if (!control.end || control.status) return;
      try { console.info('Guided tour stopped: what it explains went away. It plays again the next time it is asked for.'); } catch (_) {}
      control.end();
    };
    enders.set(signal, stop);
    signal.addEventListener('abort', stop, { once: true });
  }
  function stopEnding(signal){
    const stop = signal && enders.get(signal);
    if (!stop) return;
    enders.delete(signal);
    signal.removeEventListener?.('abort', stop);
  }
  /**
   * Plays one experience, then what its completion says to do next whatever started it: let a held click through
   * (`options.held`, `options.selector`) and play the next experience.
   */
  async function play(id, options = {}){
    // `over`: a tour of something inside the setup playing in this frame (the document workflow it embeds) plays over
    // that setup now, as its sub-guide, instead of waiting for the setup to end.
    // `signal`: whoever started it can end it (the script editor ends its tour when it goes away: Back, a closed window).
    if (options.over && shared.active?.frame === root && state.current && !isTour(state.current.experience?.kind)) return playChild(id, { replay: false, ...(options.signal ? { signal: options.signal } : {}), ...(options.showing ? { showing: options.showing } : {}) });
    let ran = null;
    const outcome = await playOne(id, options, (experience) => { ran = experience; });
    if (ran || options.held) await follow(ran || { completion: {} }, outcome || {}, options.held, options.selector);
    return outcome;
  }
  async function playOne(id, options, started){
    // A trigger's play while the navigator drives is dropped; the trigger arms again on a visit of the person's own.
    if (deferred() && (options.trigger || options.bound || options.held || options.appLoaded)) return { status: 'deferred' };
    // The same experience asked for again (a second trigger, a double click) is ignored, never stacked.
    releaseGone();
    if (shared.active?.id === id || shared.queue.some((entry) => entry.id === id)) return { status: 'busy' };
    // What it was asked for is already gone (a menu closed during its caller's delay): nothing to explain (GP-209).
    if (offScreen(options)) return { status: 'dropped' };
    if (shared.active) {
      // A play bound to a tab visit (`options.bound`) is taken off the queue when this frame leaves that tab (leave()),
      // and one tied to something on screen (`options.signal`) when that goes (GP-209).
      return new Promise((resolve) => {
        const entry = { id, frame: root, bound: !!options.bound, drop: () => resolve({ status: 'dropped' }), run: () => { stopWaiting(); playOne(id, options, started).then(resolve, () => resolve({ status: 'failed' })); } };
        const onAbort = () => { const at = shared.queue.indexOf(entry); if (at >= 0) { shared.queue.splice(at, 1); entry.drop(); } };
        const stopWaiting = () => options.signal?.removeEventListener?.('abort', onAbort);
        options.signal?.addEventListener?.('abort', onAbort, { once: true });
        shared.queue.push(entry);
      });
    }
    const token = { id, frame: root };
    shared.active = token;
    let experience = null, outcome = null;
    try {
      // Get Started on an app's welcome: the advertisement covers the panel until the real app shows (app-welcome.js).
      // The tour starts after that, over the app it explains; a tab change meanwhile drops it as usual.
      if (welcomePending()) {
        await welcomeSettled();
        if (options.bound && options.bound.generation !== state.visit.generation) return { status: 'dropped' };
        if (offScreen(options)) return { status: 'dropped' };
      }
      // A tab's tour from the preload draws at once; the server confirms it in the background (playInstant).
      const preloaded = options.instant ? instantCandidate(id, options.bound) : null;
      if (options.instant && !preloaded) return { status: 'dropped' };
      if (preloaded && elsewhere(preloaded, options)) { holdForSurface(preloaded, options); return { status: 'paused' }; }
      if (preloaded) { experience = preloaded; outcome = await playInstant(preloaded, options, started); return outcome; }
      // Always from the server: another frame or tab may have finished it a moment ago.
      await refresh(true);
      experience = state.experiences.get(id);
      if (!experience) return { status: 'unavailable' };
      // Every setup step it requires is answered and it has none of its own: there is nothing to ask.
      if (!array(experience.steps).length) { experience = null; return { status: 'satisfied' }; }
      if (experience.progress && experience.progress.status !== 'started' && !options.replay && !options.force) return { status: 'done' };
      // Asked again after the server answered: the person may have changed tab while the delay ran or this loaded.
      if (!onItsTab(experience, options.bound)) return { status: 'dropped' };
      // A play tied to something on screen (a workflow that opened, More apps) is dropped once that is gone: asked
      // again here, after the server's answer, since the person may have closed it while this waited (GP-209).
      if (offScreen(options)) return { status: 'dropped' };
      // A tour its trigger started while another surface shows (the report order over the window it explains) waits
      // for its own surface (GP-204).
      if (elsewhere(experience, options)) { holdForSurface(experience, options); experience = null; return { status: 'paused' }; }
      const player = kinds.get(experience.kind);
      if (!player) return { status: 'unavailable' };
      // A candidate at a launch point asks it first; another pick opened instead, or the selector was closed (GP-324).
      const launched = await launchInstead(experience, options);
      if (launched) { experience = null; return launched; }
      state.playing = experience.id;
      // A player that can stop quietly sets control.end (the overlay); leave() calls it when the tab changes, and so
      // does `signal` aborting: what the tour explains went away while it plays (More apps closed, GP-209).
      const control = {};
      endWith(options.signal, control);
      const run = runId();
      state.current = { experience, control, run, bound: options.bound || null, options, surface: currentSurface() };
      started(experience);
      root.dispatchEvent?.(new CustomEvent('fm:guides:playing', { detail: { id: experience.id } }));
      const record = inRun((type, extra) => track(experience, type, extra), { run });
      record(options.replay ? 'replay' : 'exposure');
      if (!options.replay) record('start');
      // Started by a tab trigger that puts a skip off for later: a skip is recorded as `defer`, not `dismiss`, and the
      // experience stays to do for its other triggers once this session is over (service.ts deferral).
      const later = !options.replay && options.trigger?.kind === 'tab_opened' && options.trigger?.skip === 'later';
      const send = (type, extra) => record(later && type === 'dismiss' ? 'defer' : type, extra);
      outcome = await player({ experience, api, track: send, where, L, esc, reducedMotion, options, control, playChild });
      if (later && outcome?.status === 'dismissed') outcome = { ...outcome, status: 'deferred' };
      return outcome || { status: 'ended' };
    } finally {
      state.playing = null;
      state.current = null;
      stopEnding(options.signal);
      // Finished here: the preload says so at once, so a quick return to the tab does not start it again.
      if (experience && ['completed', 'dismissed'].includes(outcome?.status) && !options.replay) markFinished(experience.id, outcome.status);
      // Put off: nothing but a manual play starts it again from this page before the server's list says otherwise.
      if (experience && outcome?.status === 'deferred') markDeferred(experience.id);
      if (experience && outcome?.status === 'skipped') holdSkip(experience, outcome.commit);
      // Paused at a step (GP-204): the preload says where, so its next start here carries on from that step.
      if (experience && outcome?.status === 'paused' && outcome.last) markPaused(experience.id, outcome.last);
      if (shared.active === token) shared.active = null;
      if (experience) root.dispatchEvent?.(new CustomEvent('fm:guides:ended', { detail: { id: experience.id } }));
      refresh(true).finally(nextInQueue);
    }
  }

  // ── Launch points (GP-324) ───────────────────────────────────────────────
  const LAUNCH_VERSION = '20261207-demo';
  let launchLoading = null;
  /** libraries/flows/launch.js, beside this file, once; null when it cannot load (the setup then plays as always). */
  function launchLibrary(){
    if (root.FirstMateFlowLaunch?.choose) return Promise.resolve(root.FirstMateFlowLaunch);
    if (!launchLoading) launchLoading = new Promise((resolve) => {
      const tag = document.createElement('script');
      try { tag.src = new URL(`../flows/launch.js?v=${LAUNCH_VERSION}`, SCRIPT_SRC || `${location.origin}/libraries/guided-experiences/guided-experiences.js`).href; } catch (_) { tag.src = `/libraries/flows/launch.js?v=${LAUNCH_VERSION}`; }
      tag.async = true;
      tag.onload = () => resolve(root.FirstMateFlowLaunch?.choose ? root.FirstMateFlowLaunch : null);
      tag.onerror = () => { launchLoading = null; resolve(null); };
      document.head.appendChild(tag);
    });
    return launchLoading;
  }
  /** Reads ahead which launch points have other candidates, once the list names a setup that is one. */
  function warmLaunch(){
    if (![...state.experiences.values()].some((entry) => clean(entry.launch_point))) return;
    launchLibrary().then((launch) => launch?.warm?.(orgId())).catch(() => null);
  }
  /**
   * Before a setup that names a launch point plays: asks the point, offering the setup. Null: play it (picked, alone,
   * or the launch library is not there). Otherwise the outcome: `launched` (another pick opened) or `closed` (the
   * person closed the selector); both with `resume: false`, so a held click is dropped. A replay is this setup again and
   * asks nothing, unless an app's own "Set up" button plays it so (`launch: true`, GP-676).
   */
  async function launchInstead(experience, options){
    const point = clean(experience.launch_point);
    if (!point || (options.replay && !options.launch) || options.preview || options.test) return null;
    const launch = await launchLibrary();
    if (!launch?.choose || !launch.open) return null;
    const title = L(experience.title, experience.id);
    const guided = { id: 'guided', kind: 'guided_setup', experience_id: experience.id, label: title, icon: 'fa-list-check', steps: array(experience.steps).length,
      ...(experience.description ? { description: L(experience.description, '') } : {}) };
    let pick = null;
    try { pick = await launch.choose(point, { orgId: orgId(), candidates: [guided], context: { title } }); }
    catch (error) { console.warn('[guides] the launch point could not be asked; playing the setup', error); return null; }
    if (!pick) return { status: 'closed', resume: false };
    if (clean(pick.id) === guided.id) return null;
    const here = where();
    const context = { orgId: orgId(), ...(here.projectId ? { projectId: here.projectId } : {}), point, experience_id: experience.id,
      trigger: options.trigger || null, held: options.held || null, selector: clean(options.selector) };
    let opened = false;
    try { opened = !!(await launch.open(point, pick, context)); } catch (error) { console.warn('[guides] the launch pick could not open; playing the setup', error); }
    return opened ? { status: 'launched', launched: clean(pick.id), resume: false } : null;
  }

  /**
   * Plays an experience as this person would see it the first time, for trying an announcement or tour: whatever they
   * have seen, and whether its introduction was asked for. Nothing is recorded, so the real one still plays when its
   * trigger comes. From the console: FirstMateGuides.preview('exteriors.introduction').
   */
  async function preview(id){
    releaseGone();
    if (shared.active) return { status: 'busy' };
    const here = where();
    const experience = object((await api.preview(clean(id), here.tab, here.projectId)).experience);
    const player = kinds.get(experience.kind);
    if (!player) return { status: 'unavailable' };
    const token = { id: experience.id, frame: root };
    shared.active = token;
    try {
      const outcome = await player({ experience, api, track: async () => null, where, L, esc, reducedMotion, options: { preview: true }, control: {}, playChild: async () => ({ status: 'unavailable' }) }) || { status: 'ended' };
      // An announcement whose billboard is not published shows nothing; say so rather than appear broken.
      if (outcome.status === 'ended' && experience.kind === 'announcement') console.warn(`Preview ${experience.id}: nothing was shown. Its billboard is not published or did not load.`);
      return outcome;
    } finally {
      if (shared.active === token) shared.active = null;
      nextInQueue();
    }
  }

  /**
   * Development: plays an experience the server already resolved for a test (the dev console's Setup tests play a
   * setup step even when it is answered, in their own frame). Its events and saves are the real ones; it does not wait
   * for, or hold, the page's one-at-a-time lock, since it plays in a frame of its own.
   */
  async function test(resolved){
    const experience = object(resolved);
    const player = kinds.get(experience.kind);
    if (!player) return { status: 'unavailable' };
    track(experience, 'start');
    return await player({ experience, api, track: (type, extra) => track(experience, type, extra), where, L, esc, reducedMotion, options: { replay: true, test: true }, control: {}, playChild: async () => ({ status: 'unavailable' }) }) || { status: 'ended' };
  }

  // A setup may open another existing guide and return to its checklist. The page's lock
  // stays with the parent: unrelated tab triggers cannot interrupt either experience.
  /** The windows whose app welcome may still be covering a panel: this frame and the portal around it. */
  function welcomeWindows(){
    const wins = [root];
    try { if (root.top && root.top !== root && root.top.FirstMateAppWelcome) wins.push(root.top); } catch (_) {}
    return wins.filter((win) => { try { return !!win.FirstMateAppWelcome; } catch (_) { return false; } });
  }
  function welcomePending(){ return welcomeWindows().some((win) => { try { return win.FirstMateAppWelcome.pending(); } catch (_) { return false; } }); }
  function welcomeSettled(){ return Promise.all(welcomeWindows().map((win) => { try { return win.FirstMateAppWelcome.settled(); } catch (_) { return null; } })).catch(() => null); }

  async function playChild(id,childOptions={}){
    if (!shared.active || shared.active.frame !== root || !state.current) return { status:'unavailable' };
    const parent = state.current, parentPlaying = state.playing;
    await refresh(true);
    // What it explains went while the list was read (GP-209).
    if (offScreen({ showing: childOptions.showing })) return { status:'dropped' };
    const experience = state.experiences.get(clean(id));
    if (!experience || experience.id === parent.experience.id) return { status:'unavailable' };
    const replay=!!experience.progress && experience.progress.status !== 'started';
    if (replay && (!experience.replayable || childOptions.replay===false)) return { status:'done' };
    const player = kinds.get(experience.kind);
    if (!player) return { status:'unavailable' };
    // The parent step can take it back (`signal`, e.g. its page closed while the tour starts): it ends, neither done
    // nor dismissed, so it is still to do (FM-606).
    const signal = childOptions.signal;
    if (signal?.aborted) return { status:'ended' };
    const control = {}, stop = () => control.end?.();
    signal?.addEventListener?.('abort', stop, { once:true });
    const run = runId(), record = inRun((type, extra) => track(experience, type, extra), { run, ...(parent.run ? { parent_run: parent.run } : {}), parent_experience: parent.experience.id, ...(childOptions.from ? { parent_step: clean(childOptions.from) } : {}) });
    state.current = { experience, control, run }; state.playing = experience.id;
    // A setup sheet carries on in the parent's place (`continues`, GP-173); anything else (a tour) has the parent's
    // sheet go now, as it plays over the page.
    const continues = childOptions.continues && typeof childOptions.continues === 'object' ? childOptions.continues : null;
    const carries = !!continues && (experience.kind === 'modal' || experience.kind === 'agentic');
    if (continues && !carries) { try { continues.take?.(); } catch (_) {} }
    try {
      record(replay?'replay':'exposure'); if(!replay)record('start');
      const outcome = await player({ experience, api, track:record, where, L, esc, reducedMotion, options:{ nested:true,replay,...(childOptions.selections?{selections:childOptions.selections}:{}),...(childOptions.start?{start:childOptions.start}:{}),...(childOptions.container?{container:childOptions.container,signal:childOptions.signal}:{}),...(carries?{continues}:{}) }, control, playChild });
      if (['completed','dismissed'].includes(outcome?.status)) markFinished(experience.id,outcome.status);
      return outcome || { status:'ended' };
    } finally {
      signal?.removeEventListener?.('abort', stop);
      state.current = parent; state.playing = parentPlaying;
      await refresh(true);
    }
  }

  /** The preloaded tour for an instant start: an overlay still to play, on the visit it was armed in. */
  function instantCandidate(id, bound){
    const experience = snapshots.get(snapshotKey(bound?.projectId ?? where().projectId))?.experiences.get(id);
    if (!experience || experience.kind !== 'overlay' || !kinds.has('overlay')) return null;
    if (experience.progress && experience.progress.status !== 'started') return null;
    return startsHere(experience, bound) ? experience : null;
  }
  function markDeferred(id){
    for (const map of new Set([state.experiences, ...[...snapshots.values()].map((snapshot) => snapshot.experiences)])) {
      const entry = map.get(id);
      if (entry) entry.triggers = array(entry.triggers).filter((trigger) => trigger.kind === 'manual');
    }
  }
  function markPaused(id, step){
    for (const map of new Set([state.experiences, ...[...snapshots.values()].map((snapshot) => snapshot.experiences)])) {
      const entry = map.get(id);
      if (entry && (!entry.progress || entry.progress.status === 'started')) entry.progress = { ...object(entry.progress), status: 'started', place: { step, paused: true } };
    }
  }
  function markFinished(id, status){
    for (const map of new Set([state.experiences, ...[...snapshots.values()].map((snapshot) => snapshot.experiences)])) {
      const entry = map.get(id);
      if (entry) entry.progress = { ...object(entry.progress), status };
    }
  }
  /**
   * Instant start of a preloaded tab tour: the scrim and first step go up now, and the server is asked in the
   * background (progress read again, then `exposure` and `start`). Every event the tour sends waits for that answer
   * and keeps its order. If the server says it is no longer to play (finished in another tab, no longer offered) or
   * the route by then names another tab, the tour fades away and nothing is recorded. A tour the tab change ended
   * before the answer records nothing either; one the person closed or finished first records its outcome once the
   * server confirms. A failed read leaves it playing, as a failed read always has.
   */
  async function playInstant(experience, options, started){
    const control = {};
    if (offScreen(options)) return { status: 'dropped' };
    endWith(options.signal, control);
    state.playing = experience.id;
    state.current = { experience, control, bound: options.bound || null, options, surface: currentSurface() };
    started(experience);
    root.dispatchEvent?.(new CustomEvent('fm:guides:playing', { detail: { id: experience.id } }));
    let release;
    const confirmed = new Promise((resolve) => { release = resolve; });
    const record = async (type, extra) => (await confirmed) ? track(experience, type, extra) : null;
    refresh(true).then((loaded) => {
      // Paused before the answer (its surface went, GP-204) is as quiet: it carries on later and records then.
      const quiet = control.status === 'ended' || control.status === 'withdrawn' || control.status === 'paused';
      if (!loaded) { if (!quiet) { track(experience, 'exposure'); track(experience, 'start'); } release(!quiet); return; }
      const fresh = state.experiences.get(experience.id);
      const pending = !!fresh && (!fresh.progress || fresh.progress.status === 'started');
      if (!pending) { if (!control.status) { takenOff(experience, 'the server says it is not to play now'); control.withdraw?.(); } release(false); return; }
      if (quiet) { release(false); return; }
      // Still showing: the route, written by now, must agree. Closed or finished already: that outcome is recorded.
      if (!control.status && !onItsTab(fresh, options.bound)) { takenOff(experience, `its tab is no longer showing (${JSON.stringify(where())})`); control.withdraw?.(); release(false); return; }
      track(experience, 'exposure');
      track(experience, 'start');
      release(true);
    }, () => release(false));
    const outcome = await kinds.get('overlay')({ experience, api, track: record, where, L, esc, reducedMotion, options, control });
    if (outcome?.status === 'withdrawn') return { status: 'done' };
    return outcome || { status: 'ended' };
  }
  /**
   * Whether a preloaded tour may be drawn at the moment its tab is announced: the same visit, the host still shows the
   * tab and it is the tour's tab. The route is written just after the announcement, so it is checked when the server
   * answers (onItsTab), not here.
   */
  function startsHere(experience, bound){
    if (!bound || bound.generation !== state.visit.generation) return false;
    try { if (bound.isActive && !bound.isActive()) return false; } catch (_) { return false; }
    const tab = clean(experience?.tab);
    if (tab && state.visit.tab !== tab) return false;
    return where().projectId === clean(bound.projectId);
  }

  /**
   * After an experience: hand off, let a held click through, then play what follows. An outcome that asks to
   * generate (the price book setup's "Start generating materials") presses the tab's own Generate when no click was held.
   * A `play` with `held` follows only when a click was (true) or was not (false) held: the Scheduling tour that points at
   * New Appointment follows the setup its tab started, not the one New Appointment's own click started (FM-553).
   * An outcome with `resume: false` lets no held click through: the document setup that ended on a proposal it opened
   * does not open New document over it (FM-614).
   */
  async function follow(experience, outcome, held, selector = ''){
    let resumed = false;
    const wasHeld = !!held;
    if (outcome.resume === false) held = null;
    if (outcome.generate && !held) { held = document.querySelector('[data-mt-generate-materials]'); selector = '[data-mt-generate-materials]'; }
    for (const step of array(experience.completion?.then)) {
      if (step.resume && held && !resumed) { resumed = true; letThrough(held, selector); }
      if (step.play && outcome.status === 'completed' && (typeof step.held !== 'boolean' || step.held === wasHeld)) {
        // Bound to the tab showing now: if the person moves on while this waits, the next one is left for its own trigger.
        const bound = { generation: state.visit.generation, isActive: state.visit.isActive, projectId: where().projectId };
        // Wait for the held action's own screen to settle before the next experience looks for its targets.
        await new Promise((resolve) => setTimeout(resolve, 900));
        await play(step.play, { bound });
      }
    }
    if (!resumed && held) letThrough(held, selector);
  }
  function letThrough(element, selector = ''){
    // The page may have drawn its buttons again while the experience played: press the trigger's button anew.
    if (!element?.isConnected) {
      try { element = selector ? document.querySelector(selector) : null; } catch (_) { element = null; }
      if (!element) return;
    }
    state.bypass.add(element);
    element.click();
  }

  // before_action: hold the click, play, then let it through.
  document?.addEventListener('click', (event) => {
    releaseGone();
    if (shared.active || event.defaultPrevented || deferred()) return;
    const target = event.target?.closest?.('button,[role=button],a,[data-mt-generate-materials],[data-mt-generate-column]');
    if (!target || state.bypass.has(target)) { if (target) state.bypass.delete(target); return; }
    for (const experience of state.experiences.values()) {
      const trigger = array(experience.triggers).find((entry) => entry.kind === 'before_action' && safeMatches(target, entry.selector));
      if (!trigger || (experience.progress && experience.progress.status !== 'started')) continue;
      event.preventDefault();
      event.stopImmediatePropagation();
      (async () => {
        await play(experience.id, { trigger, held: target, selector: trigger.selector });
      })();
      return;
    }
  }, true);
  function safeMatches(element, selector){ try { return !!element.closest(selector); } catch (_) { return false; } }

  /*
   * tab_opened: the project window says which tab became active (tab-guides.js `opened`), in the frame that shows it.
   * A visit is one stretch on one tab of one project, from its announcement until another tab or project is announced
   * or the host's isActive() says the tab is no longer showing. A trigger belongs to the visit it was armed in, and
   * leaving that visit cancels it everywhere it could still start: the delay's timer, a play queued behind another
   * experience (in any frame's shared queue) and a play still reading progress (onItsTab after the server answers).
   * A tab's tour that is playing ends quietly, recorded as neither done nor dismissed, so the next real visit of its
   * tab plays it again. A setup (modal or agentic) covers the whole page and its write is the organization's, not the
   * tab's, so it carries on; only the tour that would follow it is held to the tab.
   */
  const activatedTabs = new Set();
  root.addEventListener('fm:app-offer:starting', event => { if (event.detail?.appId) activatedTabs.add(event.detail.appId); });
  function onTabOpened(event){
    const tab = clean(event?.detail?.appId);
    if (!tab) return;
    state.showing = true;
    settleSurfaces();
    const projectId = where().projectId, key = `${projectId}|${tab}`;
    const isActive = typeof event.detail?.isActive === 'function' ? event.detail.isActive : null;
    if (state.visit.key !== key) {
      // The person went somewhere themselves: the tabs the navigator arrived on may play again.
      if (!deferred()) deferral.quiet.clear();
      leave(tab, projectId); Object.assign(state.visit, { key, tab, projectId, isActive });
    }
    else if (isActive) state.visit.isActive = isActive;
    armVisit();
  }
  /** Arms this frame's visit once, unless a panel covers the page: then it waits for the panel to close (panelClosed). */
  function armVisit(){
    // The host announces the same tab again when it redraws: one arming per visit.
    if (!state.visit.key || state.visit.armed || covered() || deferral.quiet.has(state.visit.key)) return;
    state.visit.armed = true;
    const { tab, projectId, isActive } = state.visit;
    const bound = { generation: state.visit.generation, isActive, projectId, activated: activatedTabs.delete(tab) };
    // From the preload when this frame has it (synchronously), else once the project's list has been read.
    const snapshot = snapshots.get(snapshotKey(projectId));
    if (snapshot) { if (!arm(snapshot, tab, bound)) refresh(); }
    else preload(projectId).then((loaded) => { if (loaded) arm(loaded, tab, bound); else refresh(); });
  }
  /**
   * Starts what the tab's `tab_opened` trigger names, if it is still to play. A tour (overlay) starts now, with no
   * delay and no network wait: its first step is drawn at once (a step with a target waits only for that target to
   * be laid out) and the server confirms it in the background. A setup covers the page and writes for the
   * organization, so it never draws before the server has confirmed it: it keeps its `delay_ms` and the progress
   * read, and only skips the list read the preload already made. Returns whether a tour was started.
   */
  function arm(snapshot, tab, bound){
    if (bound.generation !== state.visit.generation) return false;
    for (const experience of snapshot.experiences.values()) {
      const trigger = array(experience.triggers).find((entry) => entry.kind === 'tab_opened' && entry.tab === tab);
      if (!trigger || (experience.progress && experience.progress.status !== 'started')) continue;
      // Closed on this visit and still waiting (a panel covered the tab meanwhile): not again until the next visit.
      if (state.skipped?.id === experience.id && state.skipped.key === state.visit.key) continue;
      if (experience.kind === 'overlay' && kinds.has('overlay')) {
        if (!startsHere(experience, bound)) return false;
        if (windowTourAhead(snapshot)) holdForWindowTour(experience.id, bound);
        else play(experience.id, { bound, instant: true });
        return true;
      }
      const timer = setTimeout(() => { state.tabTimers.delete(timer); if (onItsTab(experience, bound)) play(experience.id, { bound, trigger }); }, bound.activated ? 0 : Number(trigger.delay_ms || 700));
      state.tabTimers.add(timer);
      break;
    }
    return false;
  }
  /**
   * A tour of the window's column (the details tray beside the tab on a desktop: a `panel_opened` trigger with
   * `covering: false`) still to play goes before the tab's tour (GP-88): the window opens with its first tab, then the
   * column, so the tab's tour waits for the panel's announcement and queues behind the panel's tour. It waits at most
   * WINDOW_TOUR_WAIT_MS, so a window whose column never opens still plays the tab's tour. A panel tour already playing
   * or queued needs no wait: the tab's tour queues behind it. A frame whose panel covers the page (a phone) or that
   * waited once for nothing has no column: it does not wait again (`columnless`).
   */
  const WINDOW_TOUR_WAIT_MS = 1000;
  function windowTourAhead(snapshot){
    if (state.columnless) return false;
    let ahead = false;
    for (const experience of snapshot.experiences.values()) {
      if (experience.progress && experience.progress.status !== 'started') continue;
      if (!array(experience.triggers).some((entry) => entry.kind === 'panel_opened' && entry.covering === false)) continue;
      if (shared.active?.id === experience.id || shared.queue.some((entry) => entry.id === experience.id)) return false;
      ahead = true;
    }
    return ahead;
  }
  function holdForWindowTour(id, bound){
    const hold = {};
    hold.release = () => {
      if (state.windowTourHold !== hold) return;
      state.windowTourHold = null;
      clearTimeout(hold.timer);
      state.tabTimers.delete(hold.timer);
      play(id, { bound, instant: true });
    };
    hold.timer = setTimeout(() => { state.columnless = true; hold.release(); }, WINDOW_TOUR_WAIT_MS);
    state.tabTimers.add(hold.timer);
    state.windowTourHold = hold;
  }
  /**
   * Ends this frame's visit: pending triggers are cancelled, queued tab plays dropped and a tab's tour ends quietly.
   * With the next visit named (`nextTab`, `nextProject`), a tour already on that tab of that project (a replay started
   * before the host's first announcement) is where it belongs and carries on.
   */
  function leave(nextTab = '', nextProject = '', reason = ''){
    const previous = state.visit;
    // A close still waiting for the person to do something on the tab: they left without doing anything (holdSkip).
    state.skipped = null;
    state.visit = { key: '', tab: '', projectId: '', generation: state.visit.generation + 1, armed: false, isActive: null };
    state.tabTimers.forEach((timer) => clearTimeout(timer));
    state.tabTimers.clear();
    state.windowTourHold = null;
    for (let i = shared.queue.length - 1; i >= 0; i--) {
      const entry = shared.queue[i];
      if (entry.frame === root && entry.bound) { shared.queue.splice(i, 1); try { entry.drop?.(); } catch (_) {} }
    }
    // Tours paused for a surface (GP-204) that belong to the tab just left are over for this visit: progress keeps their
    // step for the tab's next visit. A window's tours (no tab) stay unless the window now shows another project.
    state.paused = state.paused.filter((entry) => !entry.visitKey && (!entry.projectId || !nextProject || entry.projectId === nextProject));
    const playingTab = clean(state.current?.experience?.tab);
    const stays = !!nextTab && playingTab === nextTab && (!previous.projectId || previous.projectId === nextProject);
    // Still on its tab (the same tab announced again for the project it now knows, GP-194): the tour belongs to the
    // new visit, so the server's answer it may still be waiting for (playInstant) finds it on its tab, not withdrawn.
    if (stays && state.current.bound) Object.assign(state.current.bound, { generation: state.visit.generation, projectId: nextProject });
    if (playingTab && !stays && !state.current.control?.status) { takenOff(state.current.experience, reason || (nextTab ? `${nextTab} opened` : 'its tab is no longer showing')); state.current.control?.end?.(); }
  }
  /** Says in the console why a tab's tour went away without the person closing it: nothing is recorded for it. */
  function takenOff(experience, reason){ try { console.info(`Guided tour ${clean(experience?.id)} stopped: ${reason}. It plays again on the tab's next visit.`); } catch (_) {} }
  /**
   * Whether a play bound to a visit (`bound`: its generation, the host's isActive and the project) may start now: the
   * same visit, the host still shows the tab, it is the experience's tab, and the route, when it names a project tab,
   * agrees. A draft has no route, so the announced tab stands for it. Unbound plays (a replay, a held click) always may.
   */
  function onItsTab(experience, bound){
    if (!bound) return true;
    if (bound.generation !== state.visit.generation) return false;
    try { if (bound.isActive && !bound.isActive()) return false; } catch (_) { return false; }
    const tab = clean(experience?.tab), here = where();
    if (tab && state.visit.tab && state.visit.tab !== tab) return false;
    if (tab && here.tab && here.tab !== tab) return false;
    return here.projectId === clean(bound.projectId);
  }
  root.addEventListener?.('fm:project-tab:opened', onTabOpened);

  /*
   * A tab's tour closed before it was used (GP-36): the person may have tapped it away by accident. It counts as
   * dismissed only once they then do something on the tab: a tap or a key in this frame (not on a guide) that does not
   * take them off it. A tap that does (another tab, closing the project window) ends the visit first (leave()), and so
   * does closing the page; then nothing is recorded, progress stays to do, and the tab's next visit plays it again.
   */
  const SKIP_SETTLE_MS = 800;
  function holdSkip(experience, commit){
    if (typeof commit !== 'function') return;
    if (!state.visit.key) { commit(); markFinished(experience.id, 'dismissed'); return; }
    state.skipped = { id: experience.id, key: state.visit.key, commit, timer: 0 };
  }
  function onSkipInteraction(event){
    const skipped = state.skipped;
    if (!skipped || skipped.timer || event.isTrusted === false || event.target?.closest?.('[data-gx-overlay]')) return;
    // Wait for what the tap does: a tab change or a closed window ends the visit (leave clears state.skipped).
    skipped.timer = setTimeout(() => {
      if (state.skipped !== skipped) return;
      if (state.visit.key !== skipped.key) { state.skipped = null; return; }
      state.skipped = null;
      skipped.commit();
      markFinished(skipped.id, 'dismissed');
    }, SKIP_SETTLE_MS);
  }
  document?.addEventListener('pointerdown', onSkipInteraction, true);
  document?.addEventListener('keydown', onSkipInteraction, true);

  /*
   * panel_opened / panel_closed: a project window panel that is not a tab (the details tray, `project.details`) opened,
   * or the person closed it, in this frame. The host announces `fm:project-panel:opened` and `fm:project-panel:closed`
   * with { panel, covers, user, isOpen(), covering() }: `covers` says whether it covers the page (the tray is a sheet
   * over everything on a phone; on a close, whether it did while open). A trigger with `covering` plays only when that
   * agrees. While a panel covers the page, the tab under it is not what the person sees, so its tour waits: a visit
   * announced meanwhile is not armed, and one already armed is suspended (its timers and queued play cancelled, its
   * tour ended quietly) and armed again when the panel closes. What the close plays (its own `panel_closed`
   * experience) is asked for first, so the tab's tour follows it in the queue. The host may also name the panel's
   * `element`, its `closeControl()` and `close()`: a tour step whose target the panel covers holds on that control
   * until the person closes it (GP-34, `overlay.run`).
   */
  const panels = new Map();
  function covered(){
    if (deferred()) return true;
    // A surface inside the tab (GP-204) stands in for it as a covering panel does: the tab's tour waits for it to close.
    if (currentSurface()) return true;
    for (const panel of panels.values()) { try { if (panel.covering?.()) return true; } catch (_) {} }
    // A window over the page (a project window over the portal's Contacts tab, GP-255) covers it the same way. Only the
    // windows this frame opened count: a project window's own tabs, in its frame, keep their tours.
    try { if (root.FirstMateWindows?.covering?.()) return true; } catch (_) {}
    return false;
  }
  function suspendVisit(reason = 'a panel covers its tab'){
    if (!state.visit.key || !state.visit.armed) return;
    const { key, tab, projectId, isActive } = state.visit, skipped = state.skipped, paused = state.paused;
    leave('', '', reason);
    // A panel over the tab does not end the visit: a close waiting on it still waits (and the panel was opened by
    // something the person did), and a tour paused for a surface still carries on when it closes.
    Object.assign(state.visit, { key, tab, projectId, isActive });
    state.skipped = skipped;
    state.paused = paused;
  }
  const frameHooks = {
    window: root,
    // An agentic tutorial is the assistant's own tour: its pointing (a spotlight) is part of it, so it plays on; a tab
    // the navigator then opens ends it as any tab change does (GP-326).
    suspend: () => { if (state.current?.experience?.kind !== 'agentic_tutorial') suspendVisit('the navigator is driving'); },
    arrived: (quiet) => { if (quiet && state.visit.key) deferral.quiet.add(state.visit.key); armVisit(); }
  };
  deferral.frames.add(frameHooks);
  root.addEventListener?.('pagehide', () => deferral.frames.delete(frameHooks));
  /**
   * Holds what triggers would start until release(): a tab's tour on screen ends quietly (it plays again on a later
   * visit), and tab, panel, surface, app and before_action triggers do not play meanwhile. release({ quiet }) (quiet
   * by default) leaves the tabs shown at that moment unarmed until the person goes to another tab themselves, so a
   * tour does not cover what the navigator just pointed at.
   */
  function defer(){
    deferral.count += 1;
    const each = (fn) => { for (const hooks of [...deferral.frames]) { try { if (hooks.window.closed) { deferral.frames.delete(hooks); continue; } fn(hooks); } catch (_) { deferral.frames.delete(hooks); } } };
    each((hooks) => hooks.suspend());
    let released = false;
    return {
      release({ quiet = true } = {}){
        if (released) return;
        released = true;
        deferral.count = Math.max(0, deferral.count - 1);
        if (!deferral.count) each((hooks) => hooks.arrived(quiet));
      }
    };
  }
  function playPanelTrigger(kind, detail, showing){
    const start = () => {
      for (const experience of state.experiences.values()) {
        const trigger = array(experience.triggers).find((entry) => entry.kind === kind && entry.panel === detail.panel && (entry.covering === undefined || entry.covering === !!detail.covers));
        if (!trigger || (experience.progress && experience.progress.status !== 'started')) continue;
        play(experience.id, { trigger, showing });
        return true;
      }
      return false;
    };
    // A tab's tour held for this panel's tour (holdForWindowTour) is asked for once the panel's is: it queues behind it.
    const go = () => { const started = start(); if (kind === 'panel_opened') state.windowTourHold?.release(); return started; };
    if (state.loaded) return go();
    refresh().then((loaded) => { if (loaded) go(); else if (kind === 'panel_opened') state.windowTourHold?.release(); });
    return false;
  }
  root.addEventListener?.('fm:project-panel:opened', (event) => {
    const detail = object(event?.detail), panel = clean(detail.panel);
    if (!panel) return;
    state.showing = true;
    const isOpen = typeof detail.isOpen === 'function' ? detail.isOpen : () => true;
    const covering = typeof detail.covering === 'function' ? detail.covering : () => !!detail.covers && isOpen();
    const fn = (value) => (typeof value === 'function' ? value : null);
    panels.set(panel, { isOpen, covering, element: detail.element || null, closeControl: fn(detail.closeControl), close: fn(detail.close) });
    if (detail.covers) state.columnless = true;
    if (covered()) suspendVisit(); else armVisit();
    playPanelTrigger('panel_opened', { ...detail, panel }, () => { try { return !!isOpen(); } catch (_) { return false; } });
  });
  // A window opened over the page suspends its tab's tour (ended quietly, or held before it starts); the last one closing
  // or leaving it (minimized, docked) arms the tab again (GP-255).
  root.addEventListener?.('fm:windows:covering', () => { if (covered()) suspendVisit('a window covers its tab'); else armVisit(); });
  root.addEventListener?.('fm:project-panel:closed', (event) => {
    const detail = object(event?.detail), panel = clean(detail.panel);
    if (!panel) return;
    const known = panels.get(panel);
    panels.delete(panel);
    if (detail.user) playPanelTrigger('panel_closed', { ...detail, panel }, () => { try { return !known?.isOpen?.(); } catch (_) { return true; } });
    armVisit();
  });
  // The route only refreshes what is offered (questions for the tab); it never starts anything. When the host says
  // the announced tab is no longer showing (another tab, the project window closed), that visit is over.
  root.addEventListener?.('fm:route-state:updated', () => {
    if (state.visit.key && state.visit.isActive) { let showing = true; try { showing = !!state.visit.isActive(); } catch (_) { showing = false; } if (!showing) leave('', '', 'the host says its tab is no longer showing'); }
    refresh();
  });

  /*
   * Surfaces (GP-204): what the page shows inside a tab or window, when that is not the tab itself. A click can turn the
   * project's Overview into the report order without any tab, project or panel changing, and a tour of what was there
   * before then explains a page that is gone. The host names what it shows: `fm:surface:opened` with { surface,
   * isOpen() } when it shows one (the report order, `project.report_order`) and `fm:surface:closed` with { surface }
   * when it goes; with none open the frame shows its tab or window itself (surface '').
   *
   * Every tour belongs to one surface: a `surface_opened` trigger's surface, else the tab or window itself. A tour that
   * plays where its surface is not showing is out of context:
   *   - one playing when another surface opens, or when its own surface closes, pauses at its step (`pause`, kept in
   *     progress as `place: { step, paused }`) and carries on from that step when its surface shows again, in this page
   *     (state.paused) or, with the page gone, the next time its trigger plays it;
   *   - the opened surface's own tour, if there is one still to play (`surface_opened`), plays in its place: the hand-off;
   *   - with none, nothing plays there: the default, so a surface nobody wrote a tour for simply ends the tour on screen
   *     until the person is back.
   * A tour its trigger starts while another surface shows (the window's column tour on a window that opens straight
   * into the report order) waits the same way. While a surface shows, the tab's own triggers wait as they do under a
   * covering panel. Replays and tours played by name follow the person wherever they are started. A host that names no
   * surfaces still gets the fallback in the overlay itself: an off-script click that takes the step's targets away
   * pauses the tour (overlay.run, `lost`).
   */
  const surfaces = [];
  const surfaceOpen = (entry) => { try { return entry.isOpen ? !!entry.isOpen() : true; } catch (_) { return false; } };
  /** The surface this frame shows now ('' for its tab or window itself): the last one opened that is still open. */
  function currentSurface(){
    for (let i = surfaces.length - 1; i >= 0; i--) if (surfaceOpen(surfaces[i])) return surfaces[i].key;
    return '';
  }
  /**
   * A surface its host says is gone (isOpen) is closed now, before what the same change announces next: a tab opened
   * by leaving the report order is announced before the order's close, and the window's paused tour goes first.
   */
  function settleSurfaces(){
    for (const entry of surfaces.slice().reverse()) if (!surfaceOpen(entry)) closeSurface(entry.key);
  }
  /** The surface a tour explains: its `surface_opened` trigger's, else '' (its tab or window). */
  function tourSurface(experience){
    return clean(array(experience?.triggers).find((entry) => entry.kind === 'surface_opened')?.surface);
  }
  /** A tour a trigger started (not a replay or a play by name) whose surface is not the one showing. */
  function elsewhere(experience, options){
    if (experience?.kind !== 'overlay' || options.replay || options.preview || options.nested || options.resumed) return false;
    if (!options.trigger && !options.bound) return false;
    return tourSurface(experience) !== currentSurface();
  }
  /** Keeps a tour to carry on (from `step`, or its start) when its surface shows again in this frame. */
  function holdForSurface(experience, options, step = ''){
    const id = clean(experience?.id);
    if (!id || state.paused.some((entry) => entry.id === id)) return;
    const { instant: _instant, start: _start, surface: _surface, resumed: _resumed, ...rest } = object(options);
    state.paused.push({ id, step: clean(step), surface: options.surface ?? tourSurface(experience), visitKey: options.bound ? state.visit.key : '', projectId: where().projectId || state.visit.projectId, options: rest });
  }
  /** The tour playing in this frame pauses at its step when `next` is not its surface. */
  function interrupt(next, reason){
    const current = state.current;
    if (!current || current.experience?.kind !== 'overlay' || !current.control?.pause || current.control.status) return;
    if ((current.surface ?? '') === next) return;
    const step = current.control.step?.() || '';
    holdForSurface(current.experience, { ...object(current.options), surface: current.surface ?? '', bound: current.bound || current.options?.bound || null }, step);
    try { console.info(`Guided tour ${current.experience.id} paused at ${step || 'its start'}: ${reason}. It carries on when its surface shows again.`); } catch (_) {}
    current.control.pause();
  }
  /** Carries on the tours paused for `surface`, each from its step; returns their ids. */
  function resumePaused(surface){
    const ids = new Set();
    for (const entry of state.paused.filter((item) => item.surface === surface)) {
      state.paused.splice(state.paused.indexOf(entry), 1);
      // A tab's tour carries on only on the visit it was paused in; a window's only on the same project.
      if (entry.visitKey && entry.visitKey !== state.visit.key) continue;
      if (entry.projectId && where().projectId && entry.projectId !== where().projectId) continue;
      if (entry.options.showing && !entry.options.showing()) continue;
      ids.add(entry.id);
      const options = { ...entry.options, resumed: true, ...(entry.step ? { start: entry.step } : {}) };
      if (entry.visitKey) options.bound = { generation: state.visit.generation, isActive: state.visit.isActive, projectId: state.visit.projectId };
      play(entry.id, options);
    }
    return ids;
  }
  /** Plays the opened surface's own tour, if one is still to play there (`surface_opened`), unless it already carried on. */
  function playSurfaceTrigger(surface, skip){
    const start = () => {
      if (currentSurface() !== surface) return;
      for (const experience of state.experiences.values()) {
        const trigger = array(experience.triggers).find((entry) => entry.kind === 'surface_opened' && entry.surface === surface);
        if (!trigger || skip.has(experience.id) || (experience.progress && experience.progress.status !== 'started')) continue;
        const showing = () => currentSurface() === surface;
        setTimeout(() => { if (showing()) play(experience.id, { trigger, showing }); }, Number(trigger.delay_ms ?? 400));
        return;
      }
    };
    if (state.loaded) start(); else refresh().then((loaded) => { if (loaded) start(); });
  }
  root.addEventListener?.('fm:surface:opened', (event) => {
    const detail = object(event?.detail), surface = clean(detail.surface);
    if (!surface) return;
    const at = surfaces.findIndex((entry) => entry.key === surface);
    if (at >= 0) surfaces.splice(at, 1);
    surfaces.push({ key: surface, isOpen: typeof detail.isOpen === 'function' ? detail.isOpen : null });
    interrupt(surface, `${surface} opened`);
    suspendVisit(`${surface} opened over its tab`);
    playSurfaceTrigger(surface, resumePaused(surface));
  });
  function closeSurface(surface){
    const at = surfaces.findIndex((entry) => entry.key === surface);
    if (at < 0) return;
    surfaces.splice(at, 1);
    const now = currentSurface();
    interrupt(now, `${surface} closed`);
    const resumed = resumePaused(now);
    if (now) playSurfaceTrigger(now, resumed); else armVisit();
  }
  root.addEventListener?.('fm:surface:closed', (event) => closeSurface(clean(object(event?.detail).surface)));

  /*
   * app_loaded: once per page load, in the top window only (project windows are frames of the portal), after the first
   * list. The queue holds it behind anything already playing and the play reads progress again first. Staff acting as
   * a customer do not use up what is meant for the customer.
   */
  let appLoadedArmed = false;
  function armAppLoaded(){
    if (appLoadedArmed) return;
    appLoadedArmed = true;
    let top = true;
    try { top = root.top === root; } catch (_) { top = false; }
    if (!top) return;
    for (const experience of state.experiences.values()) {
      const trigger = array(experience.triggers).find((entry) => entry.kind === 'app_loaded');
      if (!trigger || (experience.progress && experience.progress.status !== 'started')) continue;
      setTimeout(() => { if (!document.getElementById('impersonationBanner')) play(experience.id, { appLoaded: true }); }, Number(trigger.delay_ms ?? 800));
    }
  }
  root.addEventListener?.('fm:guides:updated', armAppLoaded);

  /*
   * workflow_opened: a document workflow (FMDocWorkflow) opened in this frame for a kind of document; the host names the
   * document (`document: { type }`) and the runtime announces `fm:doc-workflow:opened`. An experience whose trigger
   * names that `document_type` plays once the workflow is on screen and nothing covers it (a dialog closing over it,
   * a hidden host), and is dropped if the workflow goes away first. Progress is the server's, as for every trigger.
   */
  function workflowShowing(element){
    if (!element?.isConnected || !element.getClientRects().length) return false;
    const box = element.getBoundingClientRect();
    if (box.width < 40 || box.height < 40) return false;
    let hit = null;
    try { hit = document.elementFromPoint(box.left + box.width / 2, box.top + Math.min(box.height / 2, 120)); } catch (_) { hit = null; }
    return !!hit && element.contains(hit);
  }
  function onWorkflowOpened(event){
    const detail = object(event?.detail), type = clean(detail.document_type), element = detail.root || null;
    if (!type || !element) return;
    const start = () => {
      for (const experience of state.experiences.values()) {
        const trigger = array(experience.triggers).find((entry) => entry.kind === 'workflow_opened' && entry.document_type === type);
        if (!trigger || (experience.progress && experience.progress.status !== 'started')) continue;
        // Wait for the workflow to be uncovered (the New dialog fading out), at most a few seconds.
        const began = Date.now(), wait = Number(trigger.delay_ms ?? 400);
        const attempt = () => {
          if (!element.isConnected) return;
          if (Date.now() - began >= wait && workflowShowing(element)) { play(experience.id, { trigger, showing: () => workflowShowing(element) }); return; }
          if (Date.now() - began < wait + 8000) setTimeout(attempt, 250);
        };
        setTimeout(attempt, Math.min(wait, 250));
        return;
      }
    };
    if (state.loaded) start(); else refresh().then((loaded) => { if (loaded) start(); });
  }
  root.addEventListener?.('fm:doc-workflow:opened', onWorkflowOpened);

  // ── Overlay tutorials ──────────────────────────────────────────────────
  const overlayCss = `
    .gx-ov{position:fixed;inset:0;z-index:2147483300;pointer-events:none}
    .gx-ov svg{position:absolute;inset:0;width:100%;height:100%}
    .gx-ov-dim{fill:rgba(16,24,40,.62);fill-rule:evenodd;pointer-events:auto;transition:opacity .3s ease}
    .gx-ov-ring{position:fixed;border-radius:12px;box-shadow:0 0 0 3px var(--primary,#d93025);pointer-events:none;transition:all .45s cubic-bezier(.22,1,.36,1)}
    /* The ring's pulse is two halos just outside it fading into each other: opacity runs on the compositor, where an
       animated box-shadow redrew the page every frame for as long as a guide showed (GP-451). Shared by .gx-at-ring. */
    .gx-ov-ring::before,.gx-ov-ring::after{content:'';position:absolute;inset:-3px;border-radius:15px;pointer-events:none;box-shadow:0 0 0 5px rgba(var(--primary-rgb,217,48,37),.22);animation:gxHalo 1.8s ease-in-out infinite}
    .gx-ov-ring::after{box-shadow:0 0 0 11px rgba(var(--primary-rgb,217,48,37),.06);animation-name:gxHaloOut}
    @keyframes gxHalo{0%,100%{opacity:1}50%{opacity:0}}
    @keyframes gxHaloOut{0%,100%{opacity:0}50%{opacity:1}}
    .gx-pop{position:fixed;z-index:2147483400;width:min(340px,calc(100vw - 24px));background:#fff;color:#101828;border-radius:16px;box-shadow:0 24px 60px rgba(16,24,40,.35);padding:18px 18px 14px;font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;pointer-events:auto;transition:left .45s cubic-bezier(.22,1,.36,1),top .45s cubic-bezier(.22,1,.36,1),opacity .25s;outline:none}
    .gx-pop.gx-enter{animation:gxPopIn .35s cubic-bezier(.22,1,.36,1)}
    @keyframes gxPopIn{from{opacity:0;transform:translateY(8px) scale(.97)}to{opacity:1;transform:none}}
    .gx-pop h3{margin:0 26px 6px 0;font-size:16px;font-weight:750;letter-spacing:-.01em}
    .gx-pop p{margin:0;color:#475467}
    .gx-pop .gx-x{position:absolute;top:10px;right:10px;width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:#98a2b3;cursor:pointer;font-size:16px}
    .gx-pop .gx-x:hover{background:#f2f4f7;color:#344054}
    .gx-pop footer{display:flex;align-items:center;gap:8px;margin-top:14px}
    .gx-dots{display:flex;gap:5px;margin-right:auto}
    .gx-dots i{width:6px;height:6px;border-radius:3px;background:#d0d5dd;transition:width .3s,background .3s}
    .gx-dots i.on{width:18px;background:var(--primary,#d93025)}
    .gx-pop button.gx-b{height:32px;padding:0 12px;border-radius:9px;border:1px solid #d0d5dd;background:#fff;color:#344054;font:inherit;font-size:13px;font-weight:650;cursor:pointer;white-space:nowrap}
    /* A step with an action button (Set up payments) needs the room for Back, Skip step and its label on one line. */
    .gx-pop.gx-acts{width:min(400px,calc(100vw - 24px))}
    .gx-pop button.gx-b.gx-primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
    .gx-pop button.gx-b.gx-link{border-color:transparent;color:#667085;padding:0 6px}
    .gx-pop button:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .gx-pop .gx-arrow{position:absolute;width:14px;height:14px;background:#fff;transform:rotate(45deg)}
    .gx-pop.gx-center{left:50%!important;top:50%!important;transform:translate(-50%,-50%)}
    .gx-pop.gx-center.gx-enter{animation:gxCenterIn .4s cubic-bezier(.22,1,.36,1)}
    @keyframes gxCenterIn{from{opacity:0;transform:translate(-50%,-46%) scale(.96)}to{opacity:1;transform:translate(-50%,-50%)}}
    @media(max-width:640px){.gx-pop:not(.gx-center){left:12px!important;right:12px;top:auto!important;bottom:12px;width:auto}.gx-pop:not(.gx-center) .gx-arrow{display:none}.gx-pop.gx-sheet-top:not(.gx-center){top:12px!important;bottom:auto}}
    @media(prefers-reduced-motion:reduce){.gx-ov-ring,.gx-pop,.gx-ov-dim,.gx-ov-ring::before,.gx-ov-ring::after{transition:none!important;animation:none!important}.gx-ov-ring::before{box-shadow:0 0 0 6px rgba(var(--primary-rgb,217,48,37),.22)}.gx-ov-ring::after{display:none}}
  `;
  /** Styles go into the document that shows the element: the project tray's assistant lives in a project window frame. */
  function injectCss(id, css, doc = document){
    if (!doc?.head || doc.getElementById(id)) return;
    const style = doc.createElement('style'); style.id = id; style.textContent = css; doc.head.appendChild(style);
  }
  /**
   * One scroller while a guide covers the page (a setup sheet, an announcement). The page under it does not scroll,
   * and the cover is the screen the person actually sees: the visual viewport, which a phone's keyboard shrinks while
   * the page keeps its height. Without this a phone has two scrollers, the page panning behind the keyboard and the
   * step, and a drag that lands on the one already at its end moves nothing. The cover's CSS sizes itself from
   * `--gx-vh` (the visible height) and makes its panes `overscroll-behavior: contain`, so a pane at its end never hands
   * the drag on. A pinch-zoomed page is left to the browser. Returns the release; covers can overlap.
   */
  const pageHolds = new Set();
  let pageStyles = null;
  function holdPage(cover){
    const html = document.documentElement, body = document.body;
    if (!pageHolds.size) {
      pageStyles = [html, body].map((el) => [el, el.style.overflow, el.style.overscrollBehavior, el.style.scrollbarGutter]);
      // The page keeps its width: a scrollbar it had leaves its gutter rather than letting the page jump sideways.
      if (root.innerWidth - html.clientWidth > 0) html.style.scrollbarGutter = 'stable';
      [html, body].forEach((el) => { el.style.overflow = 'hidden'; el.style.overscrollBehavior = 'none'; });
    }
    const viewport = root.visualViewport;
    const follow = () => {
      if (!cover.isConnected) return release();
      if (!viewport || Math.abs(viewport.scale - 1) > 0.01) { cover.style.removeProperty('top'); cover.style.removeProperty('height'); cover.style.removeProperty('--gx-vh'); return; }
      cover.style.top = `${viewport.offsetTop}px`;
      cover.style.height = `${viewport.height}px`;
      cover.style.setProperty('--gx-vh', `${viewport.height}px`);
    };
    function release(){
      if (!pageHolds.delete(release)) return;
      viewport?.removeEventListener('resize', follow);
      viewport?.removeEventListener('scroll', follow);
      if (pageHolds.size || !pageStyles) return;
      pageStyles.forEach(([el, overflow, overscroll, gutter]) => { el.style.overflow = overflow; el.style.overscrollBehavior = overscroll; el.style.scrollbarGutter = gutter; });
      pageStyles = null;
    }
    pageHolds.add(release);
    viewport?.addEventListener('resize', follow);
    viewport?.addEventListener('scroll', follow);
    follow();
    return release;
  }
  // A fixed element (a menu or sheet a page opened for the step: My Contacts' type filter, GP-283) has no offsetParent
  // even when it shows, so only its box says whether it is there.
  const visible = (selector) => { try { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (el.offsetParent !== null || getComputedStyle(el).position === 'fixed') ? el : null; } catch (_) { return null; } };
  /**
   * The panel covering the page over a tour's target, if one does (GP-34): a covering panel whose element does not
   * hold the target. A host that names no element is asked by hit test: the target's centre shows something else.
   */
  function coveringOver(target){
    if (!target || !panels.size) return null;
    for (const panel of panels.values()) {
      let covers = false;
      try { covers = !!panel.covering?.(); } catch (_) {}
      if (!covers) continue;
      if (panel.element) { if (!panel.element.contains(target)) return panel; continue; }
      const r = target.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      const hit = (document.elementsFromPoint?.(x, y) || []).find((el) => !el.closest?.('[data-gx-overlay]'));
      if (hit && hit !== target && !target.contains(hit)) return panel;
    }
    return null;
  }
  /**
   * Follows what a guide points at without a frame loop (GP-451): the ring, spotlight and card move only when something
   * can have moved their target. A target's size (ResizeObserver), a scroll anywhere in the page, the window or the
   * visible viewport changing, a transition or animation starting or ending, a drag, the page drawing something
   * (a MutationObserver on the document while the guide shows) or a panel opening or closing starts a short burst of
   * frames in which `check(now)` measures and moves what it must; it returns true while the target is still moving
   * (or it is still looking for it), and a few quiet frames end the burst. With nothing moving no frame is asked for.
   * `watch(elements)` names the targets to observe for size; `kick()` starts a burst; `slowly(on)` checks once a
   * second meanwhile (a covering panel that may close by itself). `stop()` ends it.
   */
  const followers = new Set();
  const kickFollowers = () => { for (const follower of followers) follower.kick(); };
  function follower(check){
    const QUIET_FRAMES = 6;
    let frame = 0, quiet = 0, stopped = false, slow = null;
    const tick = (now) => {
      frame = 0;
      if (stopped) return;
      let moving = false;
      try { moving = !!check(now); } catch (error) { console.warn('[guides] following the target failed', error); }
      quiet = moving ? 0 : quiet + 1;
      if (quiet < QUIET_FRAMES) frame = requestAnimationFrame(tick);
    };
    const kick = () => { if (stopped) return; quiet = 0; if (!frame) frame = requestAnimationFrame(tick); };
    // The guide's own ring, dim and card move, animate and redraw too: none of that is the page moving.
    const ours = (node) => { const el = node?.nodeType === 1 ? node : node?.parentElement; return !!el?.closest?.('[data-gx-overlay]'); };
    const onEvent = (event) => { if (!ours(event.target)) kick(); };
    const onDrag = (event) => { if (event.buttons) kick(); };
    const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(kick) : null;
    const drawn = typeof MutationObserver === 'function' ? new MutationObserver((records) => { for (const record of records) if (!ours(record.target)) return kick(); }) : null;
    drawn?.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
    const viewport = root.visualViewport;
    const pageEvents = ['transitionrun', 'transitionstart', 'transitionend', 'transitioncancel', 'animationstart', 'animationend', 'animationcancel', 'pointerup', 'pointercancel'];
    root.addEventListener('scroll', onEvent, { capture: true, passive: true });
    root.addEventListener('resize', kick);
    root.addEventListener('pointermove', onDrag, { capture: true, passive: true });
    for (const name of pageEvents) document.addEventListener(name, onEvent, { capture: true, passive: true });
    viewport?.addEventListener('resize', kick);
    viewport?.addEventListener('scroll', kick);
    const self = {
      kick,
      watch(elements){ if (!sizes) return; sizes.disconnect(); for (const el of array(elements)) { try { sizes.observe(el); } catch (_) {} } },
      slowly(on){
        if (!on) { slow?.stop(); slow = null; return; }
        if (slow || stopped) return;
        const attention = root.PlatformAttention;
        if (attention?.every) { slow = attention.every(1000, kick); return; }
        let timer = 0; const next = () => { timer = setTimeout(() => { kick(); next(); }, 1000); };
        next(); slow = { stop: () => clearTimeout(timer) };
      },
      stop(){
        if (stopped) return;
        stopped = true; followers.delete(self);
        cancelAnimationFrame(frame); frame = 0;
        self.slowly(false); sizes?.disconnect(); drawn?.disconnect();
        root.removeEventListener('scroll', onEvent, true);
        root.removeEventListener('resize', kick);
        root.removeEventListener('pointermove', onDrag, true);
        for (const name of pageEvents) document.removeEventListener(name, onEvent, true);
        viewport?.removeEventListener('resize', kick);
        viewport?.removeEventListener('scroll', kick);
      }
    };
    followers.add(self);
    return self;
  }
  for (const name of ['fm:project-panel:opened', 'fm:project-panel:closed', 'fm:windows:covering', 'fm:surface:opened', 'fm:surface:closed']) root.addEventListener?.(name, kickFollowers);
  const waitFor = (selectors, timeout) => new Promise((resolve) => {
    const started = Date.now();
    const poll = () => { for (const s of selectors) { const el = visible(s); if (el) return resolve(el); } if (Date.now() - started >= timeout) return resolve(null); setTimeout(poll, 100); };
    poll();
  });

  /**
   * The window whose portal can run an app's setup (`Portal.appSetup`, by capability key): the outermost one that has
   * it, since a project window's frame plays its tours inside the portal that holds it (GP-40). Null where it cannot.
   */
  function setupHost(key){
    let found = null, frame = root;
    try {
      for (let guard = 0; guard < 8; guard++) {
        if (frame.Portal?.appSetup?.has?.(key)) found = frame;
        if (!frame.parent || frame.parent === frame) break;
        frame = frame.parent;
      }
    } catch (_) { /* a foreign parent */ }
    return found;
  }

  const overlay = {
    /**
     * Plays overlay steps: { id, title, body, targets[], placement, advance, wait_ms, action }. Every target found is left
     * undimmed; the first is highlighted with the popover beside it. A step whose targets never appear is skipped.
     * Resolves { status: 'completed' | 'dismissed' | 'ended' | 'paused', shown, last }; 'ended' is
     * `options.control.end()`, the runtime stopping it (the tab changed), which is neither done nor dismissed. A step
     * with an `action` offers it in place of Next where the page can run it (an app's setup): pressing it completes the
     * tour, then starts the setup. `options.start` (a step id) starts there, carrying on a paused tour (GP-204).
     *
     * 'paused' is the tour losing its context (GP-204): `options.control.pause()` (the runtime: another surface opened)
     * or, with no host to say so, a click of the person's that was not the step's (it can only land in a lit target)
     * after which the step's targets are gone from the page (Order measurement report inside the column tour's
     * Measurements step). `last` is the step it was on, to carry on from; `lost` says the tour saw it itself.
     */
    run(steps, options = {}){
      injectCss('gx-overlay-css', overlayCss);
      const list = array(steps);
      return new Promise((resolve) => {
        const host = document.createElement('div'); host.className = 'gx-ov'; host.setAttribute('data-fmr-ignore', ''); host.setAttribute('data-gx-overlay', '');
        host.innerHTML = '<svg aria-hidden="true"><path class="gx-ov-dim"></path></svg><div class="gx-ov-ring" hidden></div>';
        const pop = document.createElement('div'); pop.className = 'gx-pop'; pop.setAttribute('data-gx-overlay', ''); pop.dataset.gxExperience = clean(options.experienceId); pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-modal', 'false'); pop.setAttribute('data-fmr-ignore', ''); pop.tabIndex = -1;
        // The card stays out of sight until its first step is drawn (the scrim is up at once).
        pop.hidden = true;
        document.body.append(host, pop);
        const path = host.querySelector('path'), ring = host.querySelector('.gx-ov-ring');
        let index = -1, shown = 0, ended = false, current = null, targets = [], holes = [], animation = 0, clickTarget = null, waitedForPage = false, lostTimer = 0, lost = false;
        // end(): the runtime stops it at once (the tab changed). withdraw(): the server said it is not to play; it fades.
        // pause(): its context went (another surface opened); it goes at once and carries on later from `step()`.
        if (options.control) { options.control.end = () => finish('ended'); options.control.withdraw = () => finish('withdrawn', true); options.control.pause = () => finish('paused'); options.control.step = () => clean(list[index]?.id); }
        /**
         * Tells the page which step is about to show and what it points at (`fm:guides:step`), before its targets are
         * looked for: a page can open what a step points at (My Contacts opens its type filter for a step that targets
         * `[data-contact-type-menu]`, GP-256) and put it away on the next step, or when the tour ends (`step: ''`).
         */
        const announce = (step, targets) => {
          try { root.dispatchEvent?.(new CustomEvent('fm:guides:step', { detail: { experienceId: clean(options.experienceId), step: clean(step), targets: array(targets).map(String) } })); } catch (_) {}
        };
        const finish = (status, fade = false) => {
          if (ended) return; ended = true;
          announce('', []);
          if (options.control) options.control.status = status;
          cancelAnimationFrame(animation); tracker?.stop(); root.removeEventListener('resize', redraw); document.removeEventListener('keydown', key, true);
          document.removeEventListener('click', offScript, true); clearTimeout(lostTimer);
          clickTarget?.removeEventListener('click', onTargetClick, true);
          if (fade && !reducedMotion()) {
            path.style.pointerEvents = 'none'; pop.style.pointerEvents = 'none';
            host.style.transition = pop.style.transition = 'opacity .24s ease'; host.style.opacity = '0'; pop.style.opacity = '0';
            setTimeout(() => { host.remove(); pop.remove(); }, 260);
          } else { host.remove(); pop.remove(); }
          resolve({ status, shown, last: list[index]?.id || '', ...(lost ? { lost: true } : {}) });
        };
        /**
         * The spotlight and ring around a target: 6px out from it, kept inside the page by the ring's 3px so none of it
         * is cut off. A target flush with an edge (the project window's details tray, GP-171) is a panel against the
         * window: its ring hugs it on every side rather than running off one edge and standing 6px away on the other.
         */
        const rectOf = (el) => {
          const { r, shape } = content(el), W = root.innerWidth, H = root.innerHeight, inset = 3;
          const flush = r.left < inset || r.top < inset || r.right > W - inset || r.bottom > H - inset, pad = flush ? 0 : 6;
          const out = (room) => Math.max(0, Math.min(pad, room));
          const x = Math.max(inset, r.left - out(r.left - inset)), y = Math.max(inset, r.top - out(r.top - inset));
          const right = Math.min(W - inset, r.right + out(W - inset - r.right)), bottom = Math.min(H - inset, r.bottom + out(H - inset - r.bottom));
          return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y), r: Math.min(14, parseFloat(getComputedStyle(shape).borderTopLeftRadius || '0') + 4) };
        };
        /**
         * What a target shows. A strip that scrolls sideways and has no box of its own (no background, no border: the
         * Comms tab's channel chips on a phone, GP-225) is its items: its padding and the empty end of the strip are not
         * part of it, so the ring goes round the visible items instead of running from one edge of the page to the other.
         */
        const content = (el) => {
          const r = el.getBoundingClientRect(), style = getComputedStyle(el);
          const bare = /auto|scroll/.test(style.overflowX) && style.backgroundImage === 'none' && /^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor)
            && ['Top', 'Right', 'Bottom', 'Left'].every((side) => !parseFloat(style[`border${side}Width`]));
          if (!bare) return { r, shape: el };
          const items = [...el.children].map((child) => [child, child.getBoundingClientRect()])
            .filter(([, c]) => c.width > 0 && c.height > 0 && c.right > r.left && c.left < r.right && c.bottom > r.top && c.top < r.bottom);
          if (!items.length) return { r, shape: el };
          const edge = (pick, side) => pick(...items.map(([, c]) => c[side]));
          return { r: { left: Math.max(r.left, edge(Math.min, 'left')), top: Math.max(r.top, edge(Math.min, 'top')), right: Math.min(r.right, edge(Math.max, 'right')), bottom: Math.min(r.bottom, edge(Math.max, 'bottom')) }, shape: items[0][0] };
        };
        const rr = (h) => { const r = Math.max(0, Math.min(h.r, h.w / 2, h.h / 2)); return `M${h.x + r},${h.y}h${h.w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${h.h - 2 * r}a${r},${r} 0 0 1 -${r},${r}h-${h.w - 2 * r}a${r},${r} 0 0 1 -${r},-${r}v-${h.h - 2 * r}a${r},${r} 0 0 1 ${r},-${r}z`; };
        // One hole per target, except a target inside another found target: the dim is drawn even-odd, so a hole
        // inside a hole would be dimmed again (the inner target dark, the rest of the outer one lit).
        const holesOf = (list) => list.filter((el) => !list.some((other) => other !== el && other.contains(el))).map(rectOf);
        // Each element once: fallback selectors often find the same element, and two equal holes cancel out (FM-452).
        const found = (selectors) => [...new Set(array(selectors).map(visible).filter(Boolean))];
        const draw = (list) => { path.setAttribute('d', `M0,0H${root.innerWidth}V${root.innerHeight}H0Z` + list.map(rr).join('')); };
        // The hole slides from the last target to the next one.
        const animateTo = (next) => {
          cancelAnimationFrame(animation);
          const from = holes.length ? holes : next.map((h) => ({ x: h.x + h.w / 2, y: h.y + h.h / 2, w: 0, h: 0, r: h.r }));
          if (reducedMotion() || !next.length) { holes = next; draw(holes); return; }
          const start = performance.now(), duration = 420;
          const tick = (now) => {
            const t = Math.max(0, Math.min(1, (now - start) / duration)), e = 1 - Math.pow(1 - t, 3); // the first frame can be stamped before `start`
            const mid = next.map((h, i) => { const f = from[Math.min(i, from.length - 1)] || h; return { x: f.x + (h.x - f.x) * e, y: f.y + (h.y - f.y) * e, w: f.w + (h.w - f.w) * e, h: f.h + (h.h - f.h) * e, r: h.r }; });
            draw(mid);
            if (t < 1) animation = requestAnimationFrame(tick); else holes = next;
          };
          animation = requestAnimationFrame(tick);
        };
        function place(){
          const step = list[index];
          const main = targets[0];
          // A step with nothing to point at is a centred card with no arrow.
          pop.classList.toggle('gx-center', !main || step.placement === 'center');
          const arrow = pop.querySelector('.gx-arrow');
          if (!main || step.placement === 'center') { arrow?.remove(); ring.hidden = !main; if (!main) return; }
          if (!main) { ring.hidden = true; return; }
          const r = main.getBoundingClientRect(), p = pop.getBoundingClientRect(), gap = 16, W = root.innerWidth, H = root.innerHeight;
          // On a phone the card is a sheet along the bottom edge; it goes to the top when the target is in the lower half
          // (the project window's bottom buttons), so it never covers what it points at.
          pop.classList.toggle('gx-sheet-top', W <= 640 && r.top + r.height / 2 > H / 2);
          const box = rectOf(main);
          ring.hidden = false; Object.assign(ring.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
          let placement = step.placement && step.placement !== 'auto' ? step.placement : (H - r.bottom > p.height + gap ? 'bottom' : r.top > p.height + gap ? 'top' : W - r.right > p.width + gap ? 'right' : 'left');
          let left, top;
          if (placement === 'bottom') { left = r.left + r.width / 2 - p.width / 2; top = r.bottom + gap; }
          else if (placement === 'top') { left = r.left + r.width / 2 - p.width / 2; top = r.top - p.height - gap; }
          else if (placement === 'right') { left = r.right + gap; top = r.top + r.height / 2 - p.height / 2; }
          else { left = r.left - p.width - gap; top = r.top + r.height / 2 - p.height / 2; }
          left = Math.max(12, Math.min(left, W - p.width - 12)); top = Math.max(12, Math.min(top, H - p.height - 12));
          pop.style.left = `${left}px`; pop.style.top = `${top}px`;
          if (arrow) {
            const ax = Math.max(14, Math.min(p.width - 28, r.left + r.width / 2 - left - 7)), ay = Math.max(14, Math.min(p.height - 28, r.top + r.height / 2 - top - 7));
            Object.assign(arrow.style, placement === 'bottom' ? { left: `${ax}px`, top: '-7px' } : placement === 'top' ? { left: `${ax}px`, top: `${p.height - 7}px` } : placement === 'right' ? { left: '-7px', top: `${ay}px` } : { left: `${p.width - 7}px`, top: `${ay}px` });
          }
        }
        function redraw(){ if (ended) return; holes = holesOf(targets); draw(holes); place(); }
        /**
         * Follows the target while a step shows: what the person does can move it (a bar appearing above it, a list
         * growing), so whenever something may have moved it (`follower`, GP-451) its box is compared and the spotlight,
         * ring and popover follow it. A target that goes away is looked for again by its selectors; when nothing
         * matches, the step stays as a centred card rather than pointing at whatever took its place.
         */
        let tracker = null, trackedKey = '', lastSearch = 0;
        /**
         * A panel covering the page over the step's target (the phone's details tray, reopened from the window tour's
         * first step, GP-34): the tour does not go on under it. The card points at the panel's close control and asks
         * for it to be closed; when the person closes it the tour carries on with the next step, and Next closes it
         * for them first. `held` is that panel while it holds the step.
         */
        let held = null;
        const closeControlOf = (panel) => { try { const el = panel.closeControl?.(); return el?.isConnected && el.getClientRects().length ? el : null; } catch (_) { return null; } };
        function hold(panel){
          held = panel;
          clickTarget?.removeEventListener('click', onTargetClick, true); clickTarget = null;
          const control = closeControlOf(panel);
          targets = control ? [control] : []; trackedKey = '';
          renderHeld();
          animateTo(holesOf(targets));
          requestAnimationFrame(place);
          // A panel can close without saying so: while it holds the step it is asked once a second as well.
          tracker?.watch(targets); tracker?.slowly(true); tracker?.kick();
        }
        function renderHeld(){
          const total = list.length;
          pop.innerHTML = `<button type="button" class="gx-x" data-gx="close" aria-label="${esc(L('gx_ui_skip_tutorial', 'Skip tutorial'))}" title="${esc(L('gx_ui_skip_tutorial', 'Skip tutorial'))}">&times;</button>
            <h3>${H('gx_ui_held_title', 'Close this to carry on')}</h3><p>${H('gx_ui_held_body', 'The tour carries on once it is closed. Tap Next to close it now.')}</p>
            <footer><span class="gx-dots" aria-label="${esc(L('gx_ui_step_of', 'Step') + ' ' + (index + 1) + ' / ' + total)}">${list.map((_, i) => `<i class="${i === index ? 'on' : ''}"></i>`).join('')}</span>
              <button type="button" class="gx-b gx-primary" data-gx="next">${H('gx_ui_next', 'Next')}</button></footer>
            ${targets.length ? '<span class="gx-arrow" aria-hidden="true"></span>' : ''}`;
          pop.hidden = false; pop.classList.remove('gx-acts');
          pop.setAttribute('aria-label', L('gx_ui_held_title', 'Close this to carry on')); pop.dataset.gxStep = current?.id || ''; pop.dataset.gxHeld = '';
          pop.classList.remove('gx-enter'); void pop.offsetWidth; pop.classList.add('gx-enter');
        }
        // Closed (by the person, or by Next): the step under it was seen, so the tour goes on from the next one.
        function carryOn(){
          if (!held) return;
          held = null; delete pop.dataset.gxHeld; tracker?.slowly(false);
          go(index + 1, 1);
        }
        const boxKey = () => targets.map((el) => { const r = el.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`; }).join('|');
        // One pass of following (`follower`): true while the target is still moving or being looked for.
        function follow(now){
          if (ended) return false;
          if (held) {
            let still = false;
            try { still = !!held.covering?.(); } catch (_) {}
            if (!still) { carryOn(); return true; }
            // The close control may only be laid out once the panel has slid in.
            if (!targets.length) { const control = closeControlOf(held); if (control) { targets = [control]; trackedKey = ''; tracker.watch(targets); renderHeld(); animateTo(holesOf(targets)); return true; } }
          }
          if (!current || !targets.length) return false;
          if (!held) { const panel = coveringOver(targets[0]); if (panel) { hold(panel); return true; } }
          if (!held && targets.some((el) => !el.isConnected || !el.getClientRects().length)) {
            if (now - lastSearch < 150) return true;
            lastSearch = now;
            const again = found(current.targets);
            clickTarget?.removeEventListener('click', onTargetClick, true); clickTarget = null;
            targets = again; tracker.watch(targets);
            if (current.advance === 'click' && targets[0]) { clickTarget = targets[0]; clickTarget.addEventListener('click', onTargetClick, true); }
            if (!targets.length) { cancelAnimationFrame(animation); holes = []; draw(holes); render(current); place(); trackedKey = ''; return false; }
            // Found again (the page drew it anew: Scheduling reloads when its browser tab comes back, GP-174): the
            // spotlight, ring and card go to it now. They were last placed on the one that went, which measures as an
            // empty box in the page's top left corner, and an unchanged box is never drawn again.
            if (current.placement !== 'center' && !pop.querySelector('.gx-arrow')) render(current);
            cancelAnimationFrame(animation); ring.style.transition = 'none'; pop.style.transition = 'none'; redraw();
            requestAnimationFrame(() => { ring.style.transition = ''; pop.style.transition = ''; });
            trackedKey = boxKey();
            return true;
          }
          const key = boxKey();
          if (key === trackedKey) return false;
          // Following is immediate: the ring and popover jump with the target instead of easing after it.
          if (trackedKey) { cancelAnimationFrame(animation); ring.style.transition = 'none'; pop.style.transition = 'none'; redraw(); requestAnimationFrame(() => { ring.style.transition = ''; pop.style.transition = ''; }); }
          trackedKey = key;
          return true;
        }
        function onTargetClick(){ setTimeout(() => go(index + 1, 1), 60); }
        /**
         * A click of the person's that is not the step's (GP-204): everything but the lit targets is under the scrim, so
         * it pressed something inside them (Order measurement report inside the Measurements step). If that took the
         * step's targets off the page and nothing brought them back once the page settled, the tour no longer
         * describes what is on screen: it pauses at this step rather than stay as a card over a page it does not
         * explain. A host that names its surfaces says so at once (fm:surface:opened); this is the fallback.
         */
        const LOST_SETTLE_MS = 1500;
        function stepSelectors(step){ const cases = array(step?.cases); return cases.length ? cases.flatMap((entry) => array(entry.targets)) : array(step?.targets); }
        function offScript(event){
          if (ended || held || event.isTrusted === false || !targets.length || event.target?.closest?.('[data-gx-overlay]')) return;
          if (clickTarget && (clickTarget === event.target || clickTarget.contains?.(event.target))) return;
          const at = index, mine = move;
          clearTimeout(lostTimer);
          lostTimer = setTimeout(() => {
            if (ended || held || index !== at || mine !== move) return;
            if (found(stepSelectors(list[index])).length) return;
            lost = true;
            finish('paused');
          }, LOST_SETTLE_MS);
        }
        function render(step){
          const total = list.length, position = index + 1, last = position >= total;
          // A step that waits for a click on its target has no Next, so it always offers Skip step, even last (FM-445).
          const waitsForClick = step.advance === 'click' && targets.length > 0;
          // A step that starts a setup offers it in place of Next, and Skip step to go on without it.
          const acts = !waitsForClick && !!step.action?.setup && !!setupHost(step.action.setup);
          // An event action is a way out of the tour (Skip the script for now): a link beside Next, which stays.
          const aside = !waitsForClick && !!step.action?.event && (!step.action.needs || !!document.querySelector(step.action.needs));
          pop.innerHTML = `<button type="button" class="gx-x" data-gx="close" aria-label="${esc(L('gx_ui_skip_tutorial', 'Skip tutorial'))}" title="${esc(L('gx_ui_skip_tutorial', 'Skip tutorial'))}">&times;</button>
            <h3>${H(step.title)}</h3><p>${H(step.body)}</p>
            <footer><span class="gx-dots" aria-label="${esc(L('gx_ui_step_of', 'Step') + ' ' + position + ' / ' + total)}">${list.map((_, i) => `<i class="${i === index ? 'on' : ''}"></i>`).join('')}</span>
              ${position > 1 ? `<button type="button" class="gx-b gx-link" data-gx="back">${H('gx_ui_back', 'Back')}</button>` : ''}
              ${aside ? `<button type="button" class="gx-b gx-link" data-gx="action">${H(step.action.label)}</button>` : (!last || waitsForClick || acts) ? `<button type="button" class="gx-b gx-link" data-gx="skip">${H('gx_ui_skip_step', 'Skip step')}</button>` : ''}
              ${waitsForClick ? '' : acts ? `<button type="button" class="gx-b gx-primary" data-gx="action">${H(step.action.label)}</button>` : `<button type="button" class="gx-b gx-primary" data-gx="next">${last ? H('gx_ui_done', 'Done') : H('gx_ui_next', 'Next')}</button>`}</footer>
            ${targets.length && step.placement !== 'center' ? '<span class="gx-arrow" aria-hidden="true"></span>' : ''}`;
          pop.hidden = false; pop.classList.toggle('gx-acts', acts);
          pop.setAttribute('aria-label', L(step.title)); pop.dataset.gxStep = step.id;
          pop.classList.remove('gx-enter'); void pop.offsetWidth; pop.classList.add('gx-enter');
          setTimeout(() => pop.querySelector('[data-gx=next],[data-gx=action]')?.focus?.({ preventScroll: true }), 30);
        }
        /**
         * Moves to the next step that can show. Only the first step with a target waits for it to appear (the tab
         * may still be drawing: a tour starts the moment its tab opens, often on a centred intro); after that a
         * missing target is skipped at once, so Next and Back answer immediately. A newer move cancels an older one
         * that is still looking, so fast clicks never pile up.
         */
        let move = 0;
        async function go(to, direction){
          if (ended) return;
          const mine = ++move;
          held = null; delete pop.dataset.gxHeld; tracker?.slowly(false);
          clickTarget?.removeEventListener('click', onTargetClick, true); clickTarget = null;
          for (let i = to; i >= 0 && i < list.length; i += direction) {
            let step = list[i];
            // A step with cases points at, and says, whichever case is on the page: the first one found.
            const cases = array(step.cases);
            const selectors = cases.length ? cases.flatMap((entry) => array(entry.targets)) : array(step.targets);
            announce(step.id, selectors);
            let lit = [];
            if (selectors.length) {
              const wait = !waitedForPage && direction > 0 ? Number(step.wait_ms ?? 1500) : 0;
              waitedForPage = true;
              const first = await waitFor(selectors, wait);
              if (ended || mine !== move) return;
              if (!first) { options.onStep?.({ type: 'step_skip', step: step.id, missing: true }); continue; }
              const chosen = cases.find((entry) => array(entry.targets).some(visible));
              if (chosen) step = { ...step, ...(chosen.title ? { title: chosen.title } : {}), ...(chosen.body ? { body: chosen.body } : {}), targets: array(chosen.targets) };
              lit = found(step.targets);
              lit.sort((a, b) => (a === first ? -1 : b === first ? 1 : 0));
              first.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
            }
            if (mine !== move) return;
            index = i; current = step; targets = lit; shown += 1; trackedKey = '';
            render(step);
            animateTo(holesOf(targets));
            requestAnimationFrame(place);
            tracker.watch(targets); tracker.kick();
            if (step.advance === 'click' && targets[0]) { clickTarget = targets[0]; clickTarget.addEventListener('click', onTargetClick, true); }
            options.onStep?.({ type: 'step_view', step: step.id, index: i });
            return;
          }
          if (direction > 0 && mine === move) finish('completed');
        }
        function key(event){
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); options.onStep?.({ type: 'dismiss', step: current?.id }); finish('dismissed'); }
          else if (event.key === 'ArrowRight' && document.activeElement?.closest?.('.gx-pop')) { event.preventDefault(); go(index + 1, 1); }
          else if (event.key === 'ArrowLeft' && document.activeElement?.closest?.('.gx-pop') && index > 0) { event.preventDefault(); go(index - 1, -1); }
        }
        pop.addEventListener('click', (event) => {
          const action = event.target.closest?.('[data-gx]')?.dataset.gx;
          if (action === 'next' && held) {
            // Next while a panel covers the page closes it first, so the tour carries on over what it explains.
            const panel = held, control = closeControlOf(panel);
            options.onStep?.({ type: 'step_done', step: current?.id });
            try { if (panel.close) panel.close(); else control?.click(); } catch (_) {}
            carryOn();
          }
          else if (action === 'next') { options.onStep?.({ type: 'step_done', step: current?.id }); go(index + 1, 1); }
          else if (action === 'action') {
            // The tour is done once the person takes it up; the setup opens over the page it leaves.
            const key = clean(current?.action?.setup), host = key ? setupHost(key) : null, event = clean(current?.action?.event);
            options.onStep?.({ type: 'step_done', step: current?.id });
            finish('completed');
            // An event action: the page that offered it does the rest (the leads setup skips its script).
            if (event) root.dispatchEvent?.(new CustomEvent('fm:guide-action', { detail: { event, experienceId: clean(options.experienceId), step: clean(current?.id) } }));
            if (host) Promise.resolve().then(() => host.Portal.appSetup.run(key, { source: 'guided_experience', experienceId: clean(options.experienceId) })).catch(() => {});
          }
          else if (action === 'skip') { options.onStep?.({ type: 'step_skip', step: current?.id }); go(index + 1, 1); }
          else if (action === 'back') { options.onStep?.({ type: 'back', step: current?.id }); go(index - 1, -1); }
          else if (action === 'close') { options.onStep?.({ type: 'dismiss', step: current?.id }); finish('dismissed'); }
        });
        root.addEventListener('resize', redraw); document.addEventListener('keydown', key, true);
        document.addEventListener('click', offScript, true);
        tracker = follower(follow);
        draw([]);
        const from = options.start ? list.findIndex((step) => step.id === options.start) : -1;
        go(Math.max(0, from), 1);
      });
    }
  };

  kinds.set('overlay', async ({ experience, track: record, control, options = {} }) => {
    // Whether the person used the tour (Next, Back, skipping a step) before closing it. A step skipped because its
    // target is not on the page is not theirs.
    let engaged = false;
    // Carried on where it was paused (GP-204): the runtime names the step, or progress kept it from an earlier page.
    const start = clean(options.start) || pausedStep(experience, options);
    const result = await overlay.run(experience.steps, { experienceId: experience.id, control, ...(start ? { start } : {}), onStep: ({ type, step, missing }) => {
      if (['step_done', 'step_skip', 'back'].includes(type) && !missing) engaged = true;
      if (type !== 'dismiss') record(type, { step_id: step });
    } });
    // Stopped because the tab changed, or withdrawn because the server said it is not to play: nothing is recorded,
    // and progress stays as it was, so the tab's next visit plays it again when it is still to play.
    if (result.status === 'ended' || result.status === 'withdrawn') return result;
    // Paused at a step (GP-204): progress keeps the step, so it carries on from there, here or on a later visit.
    if (result.status === 'paused') { if (result.last) record('pause', { step_id: result.last, properties: { reason: result.lost ? 'lost' : 'surface' } }); return result; }
    if (result.status === 'completed') await record('complete', { step_id: result.last, properties: { shown: result.shown } });
    else if (!engaged && heldSkip(experience, options)) {
      // A tab's tour closed before it was used (GP-36) is not done yet: the close counts once the person does something
      // on the tab (holdSkip). Left without doing anything, nothing is recorded and the next visit plays it again.
      return { ...result, status: 'skipped', commit: () => record('dismiss', { step_id: result.last, properties: { shown: result.shown, after_skip: true } }) };
    }
    else await record('dismiss', { step_id: result.last, properties: { shown: result.shown } });
    return result;
  });
  /** The step a tour paused at on an earlier page (progress `place`, GP-204), to carry on from; '' for a replay. */
  function pausedStep(experience, options){
    const place = object(experience?.progress?.place);
    if (options.replay || options.preview || experience?.progress?.status !== 'started' || !place.paused) return '';
    const step = clean(place.step);
    return array(experience.steps).some((entry) => entry.id === step) ? step : '';
  }
  /** A tour its tab's visit started (not a replay, not a skip its trigger puts off for later), so its close may wait. */
  function heldSkip(experience, options){
    return !options.replay && !options.preview && !options.nested && !!options.bound && !!clean(experience.tab) && options.trigger?.skip !== 'later';
  }

  // ── Agentic tutorial (GP-326) ──────────────────────────────────────────
  // A tour told by the assistant in the conversation already open beside what it explains. A page with a conversation
  // registers it for its tab (registerChat); each step is then a scripted assistant line there (just the step's text:
  // copy, never a model call) with Next and End tour under it, and the step's target is ringed with nothing dimmed.
  // It is still the whole assistant: the person may type at any time and the real assistant answers, with the tour in
  // its context (ui_context.tutorial: the steps, what each points at, the step on screen). It points at anything on
  // screen (platform_navigate focus; the step's ring makes way for its spotlight), and moves the tour with tutorial_go
  // (back, ahead, again); the buttons move under its reply. A message sent on the last step is the person trying it
  // out: the tour is done. The conversation's opening lines wait until the tour ends (holdIntro). Where no conversation
  // is registered, or it cannot open (the assistant is off), the same steps play as the overlay.
  const chats = new Map();
  /** `open()` shows the tab's conversation and returns its assistant surface (say, post, offerChoices, ...), or null. */
  function registerChat(tab, open){
    const key = clean(tab);
    if (!key || typeof open !== 'function') return () => {};
    const entry = { open };
    chats.set(key, entry);
    return () => { if (chats.get(key) === entry) chats.delete(key); };
  }
  async function openChat(experience){
    const entry = chats.get(clean(experience?.tab));
    if (!entry) return null;
    try {
      const chat = await entry.open();
      return chat && typeof chat.say === 'function' && typeof chat.post === 'function' ? chat : null;
    } catch (error) { console.warn('[guides] the conversation for the tutorial could not open; playing the tour', error); return null; }
  }
  const tutorialCss = `
    .gx-at-ring{position:fixed;z-index:2147483300;border-radius:12px;pointer-events:none;box-shadow:0 0 0 3px var(--primary,#d93025);transition:left .35s cubic-bezier(.22,1,.36,1),top .35s cubic-bezier(.22,1,.36,1),width .35s cubic-bezier(.22,1,.36,1),height .35s cubic-bezier(.22,1,.36,1),opacity .2s}
    /* The pulse as the overlay ring's (GP-451): two halos fading into each other on the compositor. */
    .gx-at-ring::before,.gx-at-ring::after{content:'';position:absolute;inset:-3px;border-radius:15px;pointer-events:none;box-shadow:0 0 0 5px rgba(var(--primary-rgb,217,48,37),.22);animation:gxHalo 1.8s ease-in-out infinite}
    .gx-at-ring::after{box-shadow:0 0 0 11px rgba(var(--primary-rgb,217,48,37),.06);animation-name:gxHaloOut}
    .gx-at-ring[hidden]{display:none}
    @media(prefers-reduced-motion:reduce){.gx-at-ring{transition:none}.gx-at-ring::before,.gx-at-ring::after{animation:none}.gx-at-ring::before{box-shadow:0 0 0 6px rgba(var(--primary-rgb,217,48,37),.22)}.gx-at-ring::after{display:none}}
  `;
  const tutorialCopy = {
    next: () => L('gx_at_next', 'Next'),
    done: () => L('gx_at_done', 'Got it'),
    end: () => L('gx_at_end', 'End tour')
  };
  /** A step's words as the page shows them now: the case on the page (its body), else the step's. */
  const stepCase = (step) => array(step?.cases).find((entry) => array(entry.targets).some(visible)) || null;
  const stepText = (step) => L(stepCase(step)?.body || step?.body, '');
  const stepSelectors = (step) => { const cases = array(step?.cases); return cases.length ? cases.flatMap((entry) => array(entry.targets)) : array(step?.targets); };
  async function runTutorial(chat, { experience, track: record, control }){
    injectCss('gx-overlay-css', overlayCss);
    injectCss('gx-tutorial-css', tutorialCss);
    const list = array(experience.steps);
    const run = Math.random().toString(36).slice(2, 8);
    const ring = document.createElement('div');
    ring.className = 'gx-at-ring'; ring.hidden = true;
    ring.setAttribute('data-gx-overlay', ''); ring.setAttribute('data-fmr-ignore', ''); ring.setAttribute('aria-hidden', 'true');
    document.body.append(ring);
    // The conversation's own opening lines (its greeting question) wait until the tour ends (GP-351).
    const releaseIntro = typeof chat.holdIntro === 'function' ? chat.holdIntro() : () => {};
    let ended = false, shown = 0, index = -1, target = null, tracker = null, drawnKey = '', offered = '', answer = null, clickTarget = null, spotted = false;
    const announce = (step, targets) => {
      try { root.dispatchEvent?.(new CustomEvent('fm:guides:step', { detail: { experienceId: experience.id, step: clean(step), targets: array(targets).map(String) } })); } catch (_) {}
    };
    // The ring follows its target (the page scrolls, the divider is dragged, a row redraws) until the step changes,
    // whenever something may have moved it (`follower`, GP-451); it is written only when its box changed. It makes
    // way while the assistant points at something else (the navigator's spotlight).
    const follow = () => {
      if (ended) return false;
      const r = !spotted && target?.isConnected ? target.getBoundingClientRect() : null;
      let key = 'hidden', box = null;
      if (r && r.width && r.height) {
        // Kept on screen: a target that runs to the page's edge (a whole dashboard) is ringed just inside it (GP-351).
        const edge = 12, w = document.documentElement.clientWidth || root.innerWidth, h = document.documentElement.clientHeight || root.innerHeight;
        const left = Math.max(edge, r.left - 5), top = Math.max(edge, r.top - 5), right = Math.min(w - edge, r.right + 5), bottom = Math.min(h - edge, r.bottom + 5);
        box = { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top), hidden: right - left < 8 || bottom - top < 8 };
        key = `${Math.round(left)},${Math.round(top)},${Math.round(box.width)},${Math.round(box.height)},${box.hidden}`;
      }
      if (key === drawnKey) return false;
      drawnKey = key;
      if (!box) { ring.hidden = true; return true; }
      ring.hidden = box.hidden;
      Object.assign(ring.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
      return true;
    };
    const onSpotlight = () => { spotted = true; tracker?.kick(); };
    const top = (() => { try { return root.top?.addEventListener ? root.top : root; } catch (_) { return root; } })();
    top.addEventListener('fm:navigator:spotlight', onSpotlight);
    const onTargetClick = () => answer?.('next');
    const point = (el, step) => {
      clickTarget?.removeEventListener('click', onTargetClick, true); clickTarget = null;
      target = el; spotted = false;
      tracker?.watch(el ? [el] : []); tracker?.kick();
      if (!el) { ring.hidden = true; drawnKey = 'hidden'; return; }
      try { el.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }); } catch (_) {}
      if (step.advance === 'click') { clickTarget = el; el.addEventListener('click', onTargetClick, true); }
    };
    // The tour as the assistant sees it with every message the person sends here (ui_context.tutorial).
    const unprovide = typeof chat.provideContext === 'function' ? chat.provideContext('tutorial', () => ended || index < 0 ? undefined : {
      id: experience.id, title: L(experience.title, experience.id), step: clean(list[index]?.id),
      steps: list.map((step) => ({ id: step.id, text: stepText(step).slice(0, 300), ...(stepSelectors(step)[0] ? { target: stepSelectors(step)[0] } : {}) }))
    }) : () => {};
    const choicesFor = (at) => at === list.length - 1 ? [{ id: 'next', label: tutorialCopy.done() }] : [{ id: 'next', label: tutorialCopy.next() }, { id: 'end', label: tutorialCopy.end() }];
    const unwatch = typeof chat.watchTurns === 'function' ? chat.watchTurns((phase, message) => {
      if (ended) return;
      // The conversation went (another view's opened in its place): the tour stops, to play again on a later visit.
      if (phase === 'closed') { finish('ended'); return; }
      if (index < 0) return;
      if (phase === 'sent') {
        record('question', { step_id: list[index]?.id || '' });
        // Trying it out on the last step is what it asks for.
        if (index === list.length - 1) answer?.('next');
        return;
      }
      if (phase !== 'done' || !answer) return;
      const data = object(message?.data);
      // The assistant moved the tour (tutorial_go): that step is shown next.
      const go = array(data.renders).find((render) => render?.type === 'tutorial_go');
      const to = go ? list.findIndex((step) => step.id === clean(go.step_id)) : -1;
      if (to >= 0) { answer({ goto: to }); return; }
      // Otherwise the buttons move under its answer, where the person is reading.
      if (clean(message?.role) === 'assistant' && typeof chat.offerChoices === 'function' && chat.offerChoices(message.id, choicesFor(index), (picked) => answer?.(picked))) {
        if (offered && offered !== clean(message.id)) chat.dropChoices?.(offered);
        offered = clean(message.id);
      }
    }) : () => {};
    // One line at a time carries the tour's buttons: the newest. Typed like the assistant's other scripted lines.
    let lines = 0;
    const offer = async (content, at, data = {}) => {
      if (offered) chat.dropChoices?.(offered);
      const id = `script_gx_${run}_${++lines}`;
      offered = id;
      await chat.say([{ id, content, data: { source: 'guided_experience', choices: choicesFor(at), ...data }, onChoice: (picked) => answer?.(picked) }]);
      if (ended || offered !== id) chat.dropChoices?.(id);
    };
    const finish = (status) => {
      if (ended) return;
      ended = true;
      control.status = status;
      tracker?.stop();
      clickTarget?.removeEventListener('click', onTargetClick, true);
      top.removeEventListener('fm:navigator:spotlight', onSpotlight);
      ring.remove(); unwatch(); unprovide(); announce('', []); releaseIntro();
      if (offered) chat.dropChoices?.(offered);
      const settle = answer; answer = null; settle?.('ended');
    };
    control.end = () => finish('ended');
    control.withdraw = () => finish('withdrawn');
    control.pause = () => finish('ended');
    control.step = () => clean(list[index]?.id);
    tracker = follower(follow);
    let status = 'completed', forward = 1;
    try {
      for (index = 0; index >= 0 && index < list.length && !ended; index++) {
        const step = list[index];
        const selectors = stepSelectors(step);
        announce(step.id, selectors);
        let el = null;
        if (selectors.length) {
          el = await waitFor(selectors, Number(step.wait_ms ?? 1500));
          if (ended) break;
          // A step whose target is not on the page is passed, as the overlay passes it (back past it, going back).
          if (!el) { record('step_skip', { step_id: step.id, properties: { missing: true } }); if (forward < 0 && index > 0) index -= 2; else forward = 1; continue; }
        }
        point(el, step);
        record('step_view', { step_id: step.id });
        shown++;
        const choice = new Promise((resolve) => { answer = (id) => { answer = null; resolve(id); }; });
        await offer(stepText(step), index, { copy_key: clean((stepCase(step)?.body || step.body)?.key), line_key: `${experience.id}:${run}:${lines + 1}:${step.id}` });
        const picked = await choice;
        if (ended || picked === 'ended') break;
        if (picked === 'end') { status = 'dismissed'; record('step_done', { step_id: step.id }); break; }
        if (picked && typeof picked === 'object' && Number.isInteger(picked.goto)) { forward = picked.goto > index ? 1 : -1; if (picked.goto < index) record('back', { step_id: step.id }); index = picked.goto - 1; continue; }
        forward = 1;
        record('step_done', { step_id: step.id });
      }
    } finally {
      const last = clean(list[Math.max(0, Math.min(index, list.length - 1))]?.id);
      const stopped = ended;
      finish(stopped ? control.status : status);
      if (stopped) return { status: control.status === 'withdrawn' ? 'withdrawn' : 'ended', shown, last };
      if (status === 'completed') await record('complete', { step_id: last, properties: { shown, agentic: true } });
      else await record('dismiss', { step_id: last, properties: { shown, agentic: true } });
      return { status, shown, last };
    }
  }
  kinds.set('agentic_tutorial', async (context) => {
    const chat = await openChat(context.experience);
    if (context.control.status) return { status: 'ended' };
    if (!chat) return kinds.get('overlay')(context);
    return runTutorial(chat, context);
  });
  const isTour = (kind) => kind === 'overlay' || kind === 'agentic_tutorial';

  // ── Assistant suggestions (FAQs) ───────────────────────────────────────
  const faqCss = `
    .gx-faqs-wrap{padding:0 2px 5px}
    .gx-faqs-wrap[hidden]{display:none}
    .gx-faqs{display:flex;flex-wrap:wrap;align-items:stretch;gap:4px;overflow:hidden;transition:height .28s cubic-bezier(.22,1,.36,1)}
    .gx-faq{flex:1 1 100%;min-width:0;display:flex;align-items:center;gap:6px;min-height:26px;padding:4px 11px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:12px;line-height:1.25;font-weight:600;text-align:left;cursor:pointer;white-space:normal;box-sizing:border-box;transition:background .15s,border-color .15s,transform .15s;animation:gxChip .35s cubic-bezier(.22,1,.36,1) both}
    .gx-faq[hidden]{display:none}
    .gx-faq-text{min-width:0;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow-wrap:anywhere}
    /* One question per row, read in full (FM-443); the row before More shares it with More. */
    .gx-faqs[data-collapsed=true] .gx-faq:nth-child(3),.gx-faqs[data-collapsed=false] .gx-faq:has(+ .gx-faq-more){flex:1 1 0}
    .gx-faq-more{flex:none;min-height:26px;padding:3px 10px;border:1px dashed var(--fm-border-strong,#d0d5dd);border-radius:14px;background:var(--fm-surface-2,#f9fafb);color:var(--fm-text-2,#475467);font:inherit;font-size:12px;font-weight:650;cursor:pointer}
    .gx-faq-more:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
    @media(prefers-reduced-motion:reduce){.gx-faqs{transition:none}}
    .gx-faq:hover{background:var(--fm-surface-2,#f9fafb);border-color:var(--fm-border-strong,#98a2b3);transform:translateY(-1px)}
    .gx-faq i{color:var(--primary,#d93025);font-size:11px}
    .gx-faq:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
    @keyframes gxChip{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
    @media(prefers-reduced-motion:reduce){.gx-faq{animation:none;transition:none}}
  `;
  /*
   * A question may depend on what is open (GP-748): its `when` is the one condition contract over what the assistant is
   * told is on the screen, flat (screenOf). Read by libraries/conditions/conditions.js, which the portal page has; a
   * document without it loads it before the first set that needs it is shown.
   */
  const CONDITIONS_VERSION = '20261127-slots';
  let conditionsLoading = null;
  function conditionLibrary(){
    if (root.FirstMateConditions) return Promise.resolve(root.FirstMateConditions);
    return conditionsLoading ||= new Promise((resolve) => {
      const tag = document.createElement('script');
      tag.src = new URL(`../conditions/conditions.js?v=${CONDITIONS_VERSION}`, SCRIPT_SRC || `${location.origin}/libraries/guided-experiences/guided-experiences.js`).href;
      tag.onload = () => resolve(root.FirstMateConditions || null);
      tag.onerror = () => { conditionsLoading = null; tag.remove(); resolve(null); };
      document.head.appendChild(tag);
    });
  }
  async function keepFaqs(tab, entry){
    if (array(entry.questions).some((question) => question.when !== undefined)) await conditionLibrary();
    state.faqs.set(tab, entry);
  }
  /** What a question's `when` reads: the open app's own values (Portal.assistantContext's `detail`), beside where that is. */
  function screenOf(context){
    const { surface, app, tab, subtab, detail } = object(context);
    return { ...object(detail), surface: clean(surface), app: clean(app), tab: clean(tab), subtab: clean(subtab || object(detail).subtab) };
  }
  /** How many questions are up at once at most (contracts.ts FAQS_SHOWN). */
  const FAQS_SHOWN = 8;
  /** Loads one tab's questions (the tray's tab, which may differ from this frame's route). */
  const faqLoads = new Map();
  function loadFaqs(tab){
    if (!faqLoads.has(tab)) faqLoads.set(tab, api.list(tab, where().projectId).then(async (result) => {
      await keepFaqs(tab, result.faqs?.tab ? result.faqs : { tab, questions: [] });
      for (const entry of array(result.experiences)) if (!state.experiences.has(entry.id)) state.experiences.set(entry.id, entry);
    }).catch(() => { faqLoads.delete(tab); }));
    return faqLoads.get(tab);
  }
  /**
   * The suggested questions for a tab, without those this person cannot play and those that do not fit what is open.
   * `context` is the assistant's (getContext()); a question whose condition cannot be read is left out.
   */
  function faqs(tab, context = {}){
    const entry = state.faqs.get(clean(tab));
    if (!entry) return [];
    const screen = screenOf(context);
    return array(entry.questions).filter((question) => question.when === undefined || !!root.FirstMateConditions?.evaluate(question.when, screen)).slice(0, FAQS_SHOWN);
  }
  /**
   * The tab ids whose questions fit where an assistant is, most specific first (GP-513): a sub-tab or sub-view
   * (`portal.financials.cashflow`, `portal.documents.invoices`) before its app (`portal.financials`). `context` is
   * the assistant's: a project window's ({ surface: 'project', tab }), a contact window's ({ surface: 'contact' }) or
   * the portal's (Portal.assistantContext: { app, tab, subtab, route }). An app may also say what state it shows with
   * one word, `suggest`, in what it adds to that context (a pay run still a draft): `portal.payroll.upcoming.draft`,
   * before the sub-tab's own questions.
   */
  function faqTabs(context, doc){
    const surface = clean(context.surface), tab = clean(context.tab), route = object(context.route);
    const out = [];
    const add = (id) => { for (let next = clean(id); next && !out.includes(next); next = next.split('.').length > 2 ? next.replace(/\.[^.]+$/, '') : '') out.push(next); };
    if (surface === 'project' || (!surface && tab)) { if (tab) add(tab.includes('.') ? tab : `project.${tab}`); return out; }
    if (surface === 'contact') { add('contact'); add('portal.contacts'); return out; }
    // An app's own assistant (Stats, a form or flow editor) has its own introduction: no tab's questions.
    if (surface && surface !== 'global') return out;
    // The portal with a project window open over it: the window's tab.
    if (clean(route.project) && clean(route.projectTab)) add(clean(route.projectTab).includes('.') ? clean(route.projectTab) : `project.${clean(route.projectTab)}`);
    const app = clean(context.app) || (tab ? (tab.includes('.') ? tab : `portal.${tab}`) : '');
    const subtab = clean(context.subtab || object(context.detail).subtab).toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
    const view = app && subtab && /^[a-z]/.test(subtab) ? `${app}.${subtab}` : app;
    const suggest = clean(object(context.detail).suggest);
    if (view && /^[a-z][a-z0-9_]{0,39}$/.test(suggest)) add(`${view}.${suggest}`);
    add(view);
    add(app);
    if (!out.length) add((doc?.defaultView?.FirstMateGuides?.where?.() || where()).tab);
    return out;
  }
  /**
   * Draws the current tab's suggested questions above an assistant composer. `ask(text)` sends a question in that
   * conversation; `getContext()` names the project and tab the assistant is showing (the project tray's context).
   * `onQuestions(tab, questions)` hears every change of what is shown (the docked agent's greeting offers the same
   * questions as its replies, GP-513); `answer(id)` answers one of them as a click on it would.
   */
  function attachAssistant(drawer, assistant = {}){
    if (!drawer || drawer.querySelector('.gx-faqs-wrap')) return null;
    const doc = drawer.ownerDocument || document;
    injectCss('gx-faq-css', faqCss, doc);
    // A frame with its own copy of this library edits its own document; installing there too would save every edit twice.
    const ownGuides = (() => { try { return doc.defaultView?.FirstMateGuides; } catch (_) { return null; } })();
    if (devState.editor && (!ownGuides || ownGuides === root.FirstMateGuides)) installDev(doc);
    const composer = drawer.querySelector('[data-fma="composer"]');
    const shell = composer?.querySelector('.fma-compose-shell');
    if (!composer || !shell) return null;
    // The first three questions at once, one per row; the rest behind a More chip at the end of the third row.
    const wrap = doc.createElement('div'); wrap.className = 'gx-faqs-wrap'; wrap.hidden = true;
    const VISIBLE = 3;
    const strip = doc.createElement('div'); strip.className = 'gx-faqs'; strip.dataset.collapsed = 'true'; strip.setAttribute('role', 'list'); strip.setAttribute('aria-label', L('gx_ui_suggested', 'Suggested questions'));
    wrap.append(strip);
    composer.insertBefore(wrap, shell);
    let shownTab = '', shownIds = '', heard = null;
    // The most specific tab (sub-tab, then app) the assistant is showing that has questions; those not read yet are
    // read, and drawn when they arrive.
    const tabNow = () => {
      const context = object(assistant.getContext?.()), tabs = faqTabs(context, doc);
      for (const tab of tabs) {
        if (!state.faqs.has(tab)) { loadFaqs(tab).then(() => { if (state.faqs.has(tab)) render(); }); return tab; }
        if (faqs(tab, context).length) return tab;
      }
      return tabs[0] || '';
    };
    const questionsOf = (tab) => faqs(tab, object(assistant.getContext?.()));
    const tell = (tab, questions) => {
      const key = `${tab}|${questions.map((question) => question.id).join(',')}`;
      if (heard === key) return;
      heard = key;
      try { assistant.onQuestions?.(tab, questions); } catch (error) { console.warn('[guides] assistant questions hook failed', error); }
    };
    // The questions of one app stay up while those of its new state are read, so the strip does not blink.
    const sameApp = (a, b) => a.split('.').slice(0, 2).join('.') === b.split('.').slice(0, 2).join('.');
    const render = () => {
      const tab = tabNow();
      if (!state.faqs.has(tab) && !wrap.hidden && sameApp(tab, shownTab)) return;
      const questions = questionsOf(tab), ids = questions.map((question) => question.id).join(',');
      tell(tab, questions);
      if (!questions.length) { wrap.hidden = true; strip.innerHTML = ''; shownTab = tab; shownIds = ''; return; }
      if (tab === shownTab && ids === shownIds && !wrap.hidden) return;
      shownTab = tab; shownIds = ids;
      // A replay ("Show me the tutorial again") leads, so it is never behind "More".
      strip.innerHTML = [...questions].sort((a, b) => Number(b.action === 'play') - Number(a.action === 'play')).map((question, i) => `<button type="button" class="gx-faq" role="listitem" data-gx-faq="${esc(question.id)}" title="${esc(L(question.text))}" style="animation-delay:${i * 40}ms"${i >= VISIBLE ? ' hidden data-gx-extra' : ''}>${question.action === 'play' ? '<i class="fas fa-circle-play" aria-hidden="true"></i>' : '<i class="fas fa-sparkles" aria-hidden="true"></i>'}<span class="gx-faq-text">${H(question.text)}</span></button>`).join('')
        + (questions.length > VISIBLE ? `<button type="button" class="gx-faq-more" data-gx-more aria-expanded="false">${H('gx_ui_more_questions', 'More')}</button>` : '');
      wrap.hidden = false;
      strip.dataset.collapsed = 'true';
      strip.style.height = '';
    };
    /** Shows or hides the rest, animating the strip's height from where it is to where it ends up. */
    function toggleMore(){
      const collapsed = strip.dataset.collapsed === 'true';
      const from = strip.getBoundingClientRect().height;
      strip.dataset.collapsed = String(!collapsed);
      strip.querySelectorAll('[data-gx-extra]').forEach((chip) => { chip.hidden = !collapsed; });
      const more = strip.querySelector('[data-gx-more]');
      more.innerHTML = collapsed ? H('gx_ui_fewer_questions', 'Less') : H('gx_ui_more_questions', 'More');
      more.setAttribute('aria-expanded', String(collapsed));
      strip.style.height = 'auto';
      const to = strip.getBoundingClientRect().height;
      if (reducedMotion()) { strip.style.height = ''; return; }
      strip.style.height = `${from}px`;
      void strip.offsetHeight;
      strip.style.height = `${to}px`;
      setTimeout(() => { strip.style.height = ''; }, 320);
    }
    strip.addEventListener('click', (event) => {
      if (event.target.closest?.('[data-gx-more]')) { toggleMore(); return; }
      answer(event.target.closest?.('[data-gx-faq]')?.dataset.gxFaq);
    });
    function answer(id){
      // Whatever is up can be answered, even if what is open changed since it was drawn.
      const question = [tabNow(), shownTab].flatMap((tab) => array(state.faqs.get(tab)?.questions)).find((entry) => entry.id === id);
      if (!question) return false;
      const experience = question.experience && state.experiences.get(question.experience);
      root.FirstMateStatsig?.track?.('guided_faq', { question: question.id, tab: tabNow() });
      if (experience) api.event(experience.id, { type: 'faq', tab: tabNow(), project_id: where().projectId, properties: { question: question.id } }).catch(() => null);
      // A tour plays in the frame that shows the tab it points at, where the tray is.
      if (question.action === 'play') (doc.defaultView?.FirstMateGuides?.play || play)(question.experience, { replay: true });
      else assistant.ask?.(L(question.prompt || question.text));
      return true;
    }
    const onChange = () => render();
    // The tray may sit in a project window frame: follow its tab changes there as well as here.
    const windows = [...new Set([root, doc.defaultView].filter(Boolean))];
    // `fm:assistant-context:updated`: an app's state changed in place (its `suggest` word), without a route change.
    const names = ['fm:guides:updated', 'fm:route-state:updated', 'fm:assistant-context:updated', 'fm:project-window:placement', 'fm:project-tab:opened'];
    windows.forEach((win) => names.forEach((name) => win.addEventListener(name, onChange)));
    render();
    return { render, answer, current: () => { const tab = tabNow(); return { tab, questions: questionsOf(tab) }; }, destroy(){ windows.forEach((win) => names.forEach((name) => win.removeEventListener(name, onChange))); wrap.remove(); } };
  }

  // ── Revealing tabs (onboarding sequencing) ─────────────────────────────
  /**
   * Facts about a project that a reveal rule can name. `has_report`: a measurement report has been delivered for it
   * (a report link or file, or a completed report). Ordered but not delivered does not count: Materials would have
   * nothing to work from yet. A report held for its release window is not delivered either (FM-383).
   */
  function projectFacts(project){
    const p = object(project), m = object(p.measurement_project || p.measurement), raw = object(m.raw), manifest = object(p.manifest || raw.manifest);
    const rows = [p, m, raw, manifest];
    const held = rows.some((row) => {
      const hold = object(row.delivery_release_hold || object(row.delivery).release_hold);
      const scheduled = Date.parse(clean(row.delivery_hold_scheduled_release_at || hold.scheduled_release_at));
      return clean(row.delivery_hold_status || hold.status).toLowerCase() === 'holding' && scheduled > Date.now();
    });
    const delivered = !held && rows.some((row) => row.has_report === true || !!clean(row.report_url) || !!clean(row.pdf_url) || !!clean(row.summary_url) || !!clean(row.xml_url) || ['completed', 'complete', 'delivered'].includes(clean(row.workflow_state || row.status).toLowerCase()));
    return { has_report: delivered, is_draft: !clean(p.platform_project_id || p.id) };
  }
  /** Map-form equality (`{ "project.has_report": true }`), the part of the condition contract a reveal may use. */
  function factsMatch(when, facts){
    return Object.entries(object(when)).every(([field, expected]) => {
      const actual = field.startsWith('project.') ? facts[field.slice(8)] : undefined;
      return Array.isArray(expected) ? expected.map(String).includes(String(actual)) : String(actual) === String(expected);
    });
  }
  /**
   * The project tabs this person sees now: a tab held back by an unfinished reveal shows only on projects that match
   * its rule. Never a permission check, and the given order is kept.
   */
  function filterProjectTabs(apps, project){
    const rules = array(state.reveals);
    if (!rules.length) return apps;
    const facts = projectFacts(project);
    return array(apps).filter((app) => rules.every((rule) => clean(rule.tab) !== clean(app?.appId || app?.id) || factsMatch(rule.when, facts)));
  }

  // ── Development: edit copy in place, reset and replay ──────────────────
  /*
   * Only for a development editor (the server says so: development data environment, platform administrator or the
   * development tools audience). Every piece of copy rendered with H() carries its key; while "Editing copy" is on
   * it is plain-text contenteditable and saves (debounced) to the platform copy overrides. Shown on top of the code's
   * English for everyone in development on their next load.
   */
  const devCss = `
    html.gx-editing [data-gx-copy]{outline:1px dashed rgba(217,48,37,.55);outline-offset:2px;border-radius:3px;cursor:text;-webkit-user-select:text;user-select:text}
    html.gx-editing [data-gx-copy]:hover{background:rgba(217,48,37,.06)}
    html.gx-editing [data-gx-copy]:focus{outline:2px solid var(--primary,#d93025);background:rgba(255,236,153,.35)}
    .gx-dev-tools{font-size:12.5px;color:#101828}
    .gx-dev-switch{display:flex;align-items:center;gap:10px;padding:4px 2px 8px;font-weight:650}
    .gx-dev-switch span{flex:1}
    .gx-dev-status{display:block;min-height:1.4em;color:#667085;font-size:12px;padding:0 2px 6px}
    .gx-dev-panel h4{margin:12px 2px 6px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#667085}
    .gx-dev-row{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:7px 2px;border-top:1px solid #f2f4f7}
    .gx-dev-row span{flex:1 1 100%;min-width:0;overflow-wrap:anywhere}
    .gx-dev-row button{border:1px solid #d0d5dd;border-radius:7px;background:#fff;font:inherit;font-size:11.5px;font-weight:650;padding:4px 9px;cursor:pointer;color:#344054;white-space:nowrap}
    .gx-dev-row button:hover{background:#f9fafb}
    .gx-dev-history small{display:block;color:#667085}
    .gx-dev-empty{color:#667085;padding:6px 2px}
    .gx-dev-head{display:flex;align-items:center;gap:8px;margin:12px 2px 6px}
    .gx-dev-panel .gx-dev-head h4{flex:1;margin:0}
    .gx-dev-head button{border:1px solid #d0d5dd;border-radius:7px;background:#fff;font:inherit;font-size:11.5px;font-weight:650;padding:4px 9px;cursor:pointer;color:#344054;white-space:nowrap}
    .gx-dev-head button:hover:not(:disabled){background:#f9fafb}
    .gx-dev-head button:disabled{opacity:.5;cursor:default}
    .gx-dev-state{display:inline-block;margin-right:6px;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:650;white-space:nowrap;vertical-align:1px}
    .gx-dev-state.gx-dev-not_started{color:#667085;border:1px solid #eaecf0}
    .gx-dev-state.gx-dev-started{background:#fef0c7;color:#93370d}
    .gx-dev-state.gx-dev-done{background:#ecfdf3;color:#067647}
    .gx-dev-state.gx-dev-skipped{background:#f2f4f7;color:#475467}
  `;
  const EDIT_KEY = 'fm-gx-edit-copy';
  // Copy editing is off until a development editor turns it on (the dev console's switch), in each browser.
  const editing = () => { try { return root.localStorage?.getItem(EDIT_KEY) === 'on'; } catch (_) { return false; } };
  const devApi = {
    save: (body) => request('/dev/copy', { method:'PUT', body }),
    history: (key) => request(`/dev/copy/history?key=${encodeURIComponent(key)}`),
    revert: (key, revision) => request('/dev/copy/revert', { method:'POST', body:{ key, revision } }),
    reset: (experience_id, scope) => request(orgPath('/dev/reset'), { method:'POST', body:{ experience_id, scope } })
  };
  const devDocs = new Set(), devObservers = new WeakMap();
  let lastKey = '', devStatus = '';
  function setEditable(el){
    if (!el?.matches?.('[data-gx-copy]')) return;
    if (editing()) { el.setAttribute('contenteditable', 'plaintext-only'); if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true'); el.spellcheck = true; }
    else el.removeAttribute('contenteditable');
  }
  function syncEditing(doc){
    doc.documentElement.classList.toggle('gx-editing', editing());
    const observer = devObservers.get(doc);
    if (observer) { observer.disconnect(); if (editing()) observer.observe(doc.body || doc.documentElement, { childList: true, subtree: true }); }
    doc.querySelectorAll('[data-gx-copy]').forEach(setEditable);
    doc.querySelectorAll('.gx-dev-tools [data-gxd-edit]').forEach((input) => { input.checked = editing(); });
  }
  function status(text){
    devStatus = text;
    const docs = new Set(devDocs);
    try { if (root.top !== root && root.top.document) docs.add(root.top.document); } catch (_) {}
    docs.forEach((doc) => doc.querySelectorAll('.gx-dev-status').forEach((el) => { el.textContent = text; }));
  }
  const pending = new Map();
  function copyPlace(el){
    const host = el.closest('[data-gx-setup],[data-gx-overlay]');
    return { experience_id: clean(host?.dataset.gxSetup || host?.dataset.gxExperience), step_id: clean(el.closest('[data-gx-step]')?.dataset.gxStep), field: clean(el.closest('h2,h3') ? 'title' : el.closest('p') ? 'body' : el.closest('button') ? 'button' : 'text') };
  }
  function save(el, now = false){
    const key = el.dataset.gxCopy, text = clean(el.textContent).replace(/\s+/g, ' ');
    clearTimeout(pending.get(key));
    if (!text || text === clean(el.dataset.gxOriginal ?? '').replace(/\s+/g, ' ') && !pending.has(key)) return;
    const run = () => {
      pending.delete(key);
      status(L('gx_dev_saving', 'Saving…'));
      devApi.save({ key, text, ...copyPlace(el) }).then(() => {
        overrides[key] = text;
        // Every other place showing this copy, in every frame, shows the new text.
        devDocs.forEach((doc) => doc.querySelectorAll(`[data-gx-copy="${CSS.escape(key)}"]`).forEach((other) => { if (other !== el && other !== doc.activeElement) other.textContent = text; }));
        status(L('gx_dev_saved', 'Saved'));
      }).catch((error) => status(clean(error?.message) || L('gx_dev_failed', 'Not saved')));
    };
    if (now) run(); else pending.set(key, setTimeout(run, 700));
  }
  root.addEventListener?.('storage', (event) => { if (event.key === EDIT_KEY) devDocs.forEach(syncEditing); });
  function installDev(doc){
    if (!doc?.documentElement || devDocs.has(doc)) return;
    devDocs.add(doc);
    injectCss('gx-dev-css', devCss, doc);
    const inEditable = (event) => editing() && event.target?.closest?.('[data-gx-copy]');
    // Editing a label inside a button must not press the button.
    doc.addEventListener('click', (event) => { if (inEditable(event)) { event.preventDefault(); event.stopImmediatePropagation(); event.target.closest('[data-gx-copy]').focus(); } }, true);
    doc.addEventListener('keydown', (event) => {
      const el = inEditable(event);
      if (!el) return;
      event.stopImmediatePropagation();
      if (event.key === 'Enter') { event.preventDefault(); el.blur(); }
      if (event.key === 'Escape') { event.preventDefault(); el.textContent = el.dataset.gxOriginal ?? el.textContent; el.blur(); }
    }, true);
    doc.addEventListener('keyup', (event) => { if (inEditable(event)) { event.stopImmediatePropagation(); event.preventDefault(); } }, true);
    doc.addEventListener('focusin', (event) => { const el = inEditable(event); if (el) { el.dataset.gxOriginal = el.textContent; lastKey = el.dataset.gxCopy; try { root.top.__gxLastCopyKey = lastKey; } catch (_) {} } });
    doc.addEventListener('input', (event) => { const el = inEditable(event); if (el) save(el); }, true);
    doc.addEventListener('focusout', (event) => { const el = inEditable(event); if (el && el.textContent !== el.dataset.gxOriginal) save(el, true); });
    // Only while copy editing is on (syncEditing): the rest of the time it would run on every DOM change (GP-441).
    devObservers.set(doc, new (doc.defaultView?.MutationObserver || MutationObserver)((records) => {
      if (!editing()) return;
      for (const record of records) for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        setEditable(node);
        node.querySelectorAll?.('[data-gx-copy]').forEach(setEditable);
      }
    }));
    syncEditing(doc);
  }
  /** Turns copy editing on or off in this browser, here and in the open project frame. */
  function setEditing(on){
    try { root.localStorage?.setItem(EDIT_KEY, on ? 'on' : 'off'); } catch (_) {}
    devDocs.forEach(syncEditing);
    projectFrameGuides()?.syncDevEditing?.();
  }
  /**
   * The guided experiences section of the dev console (libraries/dev-console): "Editing copy" on or off, the last
   * edited field's history, and reset or replay for each experience. It acts on the open project frame.
   */
  function devPanel(container){
    container.classList.add('gx-dev-tools');
    container.setAttribute('data-fmr-ignore', '');
    container.innerHTML = `<label class="gx-dev-switch"><span>${esc(L('gx_dev_editing', 'Editing copy'))}</span><input type="checkbox" class="fm-dc-switch" role="switch" data-gxd-edit ${editing() ? 'checked' : ''}></label><span class="gx-dev-status" role="status">${esc(devStatus)}</span><div class="gx-dev-panel"></div>`;
    const panel = container.querySelector('.gx-dev-panel');
    container.querySelector('[data-gxd-edit]').addEventListener('change', (event) => setEditing(event.target.checked));
    container.addEventListener('click', (event) => { const action = event.target.closest?.('[data-gxd]'); if (action) devAction(action.dataset, () => renderDevPanel(panel)); });
    const render = async () => { container.querySelector('[data-gxd-edit]').checked = editing(); await refresh(true).catch(() => null); return renderDevPanel(panel); };
    render();
    return { shown: render };
  }
  async function devAction(data, rerender){
    const kind = data.gxd, id = data.gxdId;
    try {
      if (kind === 'reset-all') { await resetAll(rerender); return; }
      if (kind === 'revert') { await devApi.revert(data.gxdKey, Number(data.gxdRevision)); status(L('gx_dev_reverted', 'Reverted')); await refresh(true); rerender?.(); return; }
      if (kind === 'reset-me' || kind === 'reset-org') {
        const result = await devApi.reset(id, kind === 'reset-org' ? 'organization' : 'me');
        status(L('gx_dev_reset', 'Reset') + ` (${result.progress})`);
        await refresh(true); rerender?.();
        return;
      }
      if (kind === 'restart' || kind === 'replay') {
        // Plays where the tab is: a project window frame when one is open.
        const target = projectFrameGuides() || root.FirstMateGuides;
        if (kind === 'restart') { await devApi.reset(id, 'me'); }
        await target.refresh();
        target.play(id, { replay: true, force: true });
      }
    } catch (error) { status(clean(error?.message) || L('gx_dev_failed', 'Not saved')); }
  }
  /**
   * Reset all: resets, for this person, each experience they have opened, one after the other, as "Reset me" would
   * (an organization-wide experience's progress is the organization's, so it is reset too).
   */
  let resettingAll = false;
  async function resetAll(rerender){
    if (resettingAll) return;
    const ids = array(state.devExperiences).filter((entry) => entry.status && entry.status !== 'not_started').map((entry) => entry.id);
    if (!ids.length) { status(L('gx_dev_reset_all_nothing', 'Nothing to reset.')); return; }
    resettingAll = true; rerender?.();
    let done = 0;
    try {
      for (const id of ids) {
        status(`${L('gx_dev_resetting', 'Resetting')} ${done + 1}/${ids.length}…`);
        await devApi.reset(id, 'me');
        done++;
      }
      status(`${L('gx_dev_reset_all_done', 'Reset')} ${done}/${ids.length}`);
    } finally {
      resettingAll = false;
      await refresh(true).catch(() => null);
      projectFrameGuides()?.refresh?.();
      rerender?.();
    }
  }
  /** What the dev console shows for where this person is in an experience (the Setup section's words). */
  const DEV_STATES = {
    not_started: ['gx_dev_not_started', 'Not started'],
    started: ['gx_dev_in_progress', 'In progress'],
    done: ['gx_dev_finished', 'Finished'],
    skipped: ['gx_dev_skipped', 'Skipped']
  };
  const progressBadge = (entry) => {
    const status = DEV_STATES[entry.status] ? entry.status : 'not_started';
    return `<b class="gx-dev-state gx-dev-${status}">${esc(L(...DEV_STATES[status]))}</b>`;
  };
  function projectFrameGuides(){
    for (const frame of document.querySelectorAll('iframe')) {
      try { const guides = frame.contentWindow?.FirstMateGuides; if (guides && frame.getClientRects().length && frame.contentWindow.FirstMateGuides !== root.FirstMateGuides) return guides; } catch (_) { /* another origin */ }
    }
    return null;
  }
  async function renderDevPanel(panel){
    const list = array(state.devExperiences);
    let history = [];
    try { if (root.__gxLastCopyKey) lastKey = root.__gxLastCopyKey; } catch (_) {}
    if (lastKey) history = array((await devApi.history(lastKey).catch(() => ({}))).history);
    panel.innerHTML = `<h4>${esc(L('gx_dev_field', 'Last edited copy'))}</h4>${lastKey ? `<div class="gx-dev-history">${history.map((entry) => `<div class="gx-dev-row"><span>${esc(entry.text || L('gx_dev_builtin_text', '(built-in text)'))}<small>${esc(entry.author)} · ${esc(new Date(entry.created_at).toLocaleString())} · r${entry.revision}</small></span><button type="button" data-gxd="revert" data-gxd-key="${esc(lastKey)}" data-gxd-revision="${entry.revision}">${esc(L('gx_dev_use', 'Use'))}</button></div>`).join('')}<div class="gx-dev-row"><span>${esc(lastKey)}</span><button type="button" data-gxd="revert" data-gxd-key="${esc(lastKey)}" data-gxd-revision="0">${esc(L('gx_dev_first_text', 'Use the first text'))}</button></div></div>` : `<div class="gx-dev-empty">${esc(L('gx_dev_no_field', 'Edit any copy to see its history here.'))}</div>`}
      <div class="gx-dev-head"><h4>${esc(L('gx_dev_experiences', 'Experiences'))}</h4>${list.length ? `<button type="button" data-gxd="reset-all"${resettingAll || !list.some((entry) => entry.status && entry.status !== 'not_started') ? ' disabled' : ''}>${esc(L('gx_dev_reset_all', 'Reset all'))}</button>` : ''}</div>${list.map((entry) => `<div class="gx-dev-row"><span title="${esc(entry.id)}">${progressBadge(entry)}${esc(L(entry.title))}</span>${isTour(entry.kind) ? `<button type="button" data-gxd="replay" data-gxd-id="${esc(entry.id)}">${esc(L('gx_dev_replay', 'Replay'))}</button>` : `<button type="button" data-gxd="restart" data-gxd-id="${esc(entry.id)}">${esc(L('gx_dev_restart', 'Restart'))}</button>`}<button type="button" data-gxd="reset-me" data-gxd-id="${esc(entry.id)}">${esc(L('gx_dev_reset_me', 'Reset me'))}</button><button type="button" data-gxd="reset-org" data-gxd-id="${esc(entry.id)}">${esc(L('gx_dev_reset_org', 'Reset org'))}</button></div>`).join('') || `<div class="gx-dev-empty">${esc(L('gx_dev_none', 'No experiences.'))}</div>`}`;
  }
  root.FirstMateGuides = {
    /** Development: re-reads the editing switch (the dev console on the page above calls it on project frames). */
    syncDevEditing: () => devDocs.forEach(syncEditing),
    copyHtml: H, copyText: (copy) => L(copy), installDev, isDevEditor: () => devState.editor,
    /** Resolves `{ editor, failed? }` once the first list has answered whether this person is a development editor. */
    devAccess: () => devAccess,
    /** Development: draws the guided experiences tools into a dev console section (development editors only). */
    devPanel: (container) => devState.editor ? devPanel(container) : null,
    filterProjectTabs, projectFacts,
    refresh: () => refresh(true), play, preview, test, faqs, faqTabs, attachAssistant, overlay, where, follow,
    /** The agent navigator's hold on triggered experiences while it drives the screen; returns { release({ quiet }) }. */
    defer, isDeferred: deferred,
    /**
     * Makes sure a setup step is answered (docs/architecture/setup-steps.md): asks it, and the steps it requires, in
     * the standard setup frame when the data says it is not answered yet; does nothing when it is. Resolves
     * { status: 'satisfied' | 'completed' | 'dismissed' | 'unavailable' | 'busy' }. A signup or main setup flow
     * calls this, or names the step in its definition's `requires`.
     */
    require: (stepId) => play(`setup_step.${clean(stepId)}`, { force: true }),
    /** Reads what may play on a project's tabs once (in memory); resolves when this frame knows it. */
    preload: (projectId) => preload(clean(projectId) || where().projectId),
    registerKind(kind, player){ kinds.set(kind, player); },
    registerChat,
    experience: (id) => state.experiences.get(id) || null,
    experiences: () => [...state.experiences.values()],
    /**
     * The experience's definition as the server has it now (its steps, copy and order are config library data), for
     * a setup redrawing itself after a live edit (guided-setup.js): this tab's list, else its preview.
     */
    async reloadExperience(id){
      id = clean(id);
      await refresh(true);
      const listed = state.experiences.get(id);
      if (listed?.steps) return listed;
      const here = where();
      return object((await api.preview(id, here.tab, here.projectId).catch(() => ({}))).experience) || null;
    },
    isPlaying: () => { releaseGone(); return !!shared.active; },
    L, esc, api, injectCss, holdPage, reducedMotion
  };
  /**
   * GP-253: a page someone comes back to from a payment (Stripe Checkout's return) reopens the setup they paid from,
   * where it was: `?setup_return=<experience id>` (platform-billing.js review's `returnSetup`), taken off the address
   * at once. The setup's own module reads the rest of the return (FirstMatePlatformBilling.returned). Top page only.
   */
  function setupReturnedTo(){
    let id = '';
    try {
      if (root.top !== root) return '';
      const url = new URL(root.location.href);
      id = clean(url.searchParams.get('setup_return'));
      if (!id) return '';
      url.searchParams.delete('setup_return');
      root.history.replaceState(root.history.state, '', url.href);
    } catch (_) { return ''; }
    return /^[a-z0-9_.-]{1,80}$/i.test(id) ? id : '';
  }
  const boot = () => { const id = setupReturnedTo(); void refresh().then(() => id ? play(id, { force: true }) : null).catch(() => null); };
  if (document?.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else setTimeout(boot, 0);
})(window);
