/* public/libraries/dev-console/quick-tray.js
 *
 * The dev tray (docs/architecture/dev-console.md, "Quick tray"): on a phone, a shake opens a tray over the bottom half
 * of the page whose job is filing Tracker issues fast. A small header (target workspace, the full dev menu), a box for
 * the next issue with Go (straight to Ready in General platform work unless switched; it shows in Queued at once and the
 * tray stays open), an open issue's reply box (more words and pictures: added to a queued issue, a reply to a running one), a
 * screenshots of the page as it looks without the tray (as many as are taken) and pictures chosen from the device, and the
 * workspace's issues. Mounted by dev-console.js for the
 * dev console's audience only, so production never loads it. Everything it draws is data-fmr-ignore. Its 20-second
 * refresh reads quietly and patches only the issues that changed: an open workspace select and an expanded issue's
 * description stay as they are (GP-398, docs/architecture/incremental-refresh.md).
 */
const NS = 'dev-console';
const T = (key, fallback) => window.PlatformLanguage?.text?.(NS, key, fallback) ?? fallback;
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
import { trackerClient, composeIssue, groupIssues, isQueued, DEFAULT_WORKSPACE, TRACKER } from './tracker-client.js?v=20261221-reopen';
import { watchShake, requestMotionPermission } from './shake.js?v=20261201-gp441';

const VERSION = '20261221-reopen';
const DRAFT = 'fm-dev-tray-draft';
const REFRESH_MS = 20000;
const tracker = trackerClient();
const state = { open: false, workspaces: [], workspace: null, view: 'open', issues: [], expanded: '', shots: [], reply: { key: '', shots: [], busy: false, error: '' }, detail: null, busy: false, error: '', loading: false, loadedAt: 0 };
let root, backdrop, layer = null, timer = 0, ctx = {};

const draft = { get() { try { return localStorage.getItem(DRAFT) || ''; } catch (_) { return ''; } }, set(v) { try { v ? localStorage.setItem(DRAFT, v) : localStorage.removeItem(DRAFT); } catch (_) {} } };

/** ctx: { openConsole() } — opens the full dev menu. */
export function mountQuickTray(options = {}) {
  if (root) return api;
  ctx = options;
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.setAttribute('data-fm-qt', ''); css.href = `/libraries/dev-console/quick-tray.css?v=${VERSION}`; document.head.append(css);
  backdrop = document.createElement('div');
  backdrop.className = 'fm-qt-backdrop'; backdrop.hidden = true; backdrop.setAttribute('data-fmr-ignore', '');
  backdrop.onclick = () => close();
  root = document.createElement('section');
  root.className = 'fm-qt'; root.hidden = true;
  root.setAttribute('data-fmr-ignore', ''); root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'false');
  root.setAttribute('aria-label', T('dc_tray_title', 'Dev tray'));
  root.innerHTML = `<div class="fm-qt-grab" aria-hidden="true"></div>
    <header class="fm-qt-head">
      <span class="fm-qt-name"><i class="fas fa-bug" aria-hidden="true"></i>${esc(T('dc_tray_title', 'Dev tray'))}</span>
      <span class="fm-qt-who"></span>
      <button type="button" class="fm-qt-icon fm-qt-close" aria-label="${esc(T('dc_tray_close', 'Close the dev tray'))}" title="${esc(T('dc_tray_close', 'Close the dev tray'))}"><i class="fas fa-chevron-down" aria-hidden="true"></i></button>
      <button type="button" class="fm-qt-icon fm-qt-edit" aria-label="${esc(T('dc_tray_edit_mode', 'Edit mode'))}" title="${esc(T('dc_tray_edit_mode', 'Edit mode'))}"><i class="fas fa-pen-ruler" aria-hidden="true"></i></button>
      <button type="button" class="fm-qt-icon fm-qt-menu" aria-label="${esc(T('dc_tray_full_menu', 'Open the full dev menu'))}" title="${esc(T('dc_tray_full_menu', 'Open the full dev menu'))}"><i class="fas fa-sliders" aria-hidden="true"></i></button>
    </header>
    <form class="fm-qt-compose" novalidate>
      <div class="fm-qt-box">
        <textarea class="fm-qt-text" rows="3" enterkeyhint="send" aria-label="${esc(T('dc_tray_issue_label', 'Next issue'))}" placeholder="${esc(T('dc_tray_issue_placeholder', 'What should change?'))}"></textarea>
        <button type="submit" class="fm-qt-go">${esc(T('dc_tray_go', 'Go'))}</button>
      </div>
      <div class="fm-qt-opts">
        <span class="fm-qt-thumbs"></span>
        <button type="button" class="fm-qt-chip fm-qt-pic fm-qt-shot" aria-label="${esc(T('dc_tray_take_screenshot', 'Take a screenshot'))}" title="${esc(T('dc_tray_take_screenshot', 'Take a screenshot'))}"><i class="fas fa-camera" aria-hidden="true"></i></button>
        <label class="fm-qt-chip fm-qt-pic fm-qt-add" title="${esc(T('dc_tray_add_pictures', 'Add pictures'))}"><i class="fas fa-image" aria-hidden="true"></i><input type="file" accept="image/*" multiple aria-label="${esc(T('dc_tray_add_pictures', 'Add pictures'))}"></label>
        <label class="fm-qt-chip fm-qt-target"><i class="fas fa-arrow-right" aria-hidden="true"></i><select aria-label="${esc(T('dc_tray_workspace', 'Workspace'))}"></select></label>
      </div>
      <p class="fm-qt-error" role="alert" hidden></p>
    </form>
    <div class="fm-qt-list" aria-live="polite"></div>`;
  // The tray lives in the browser's top layer (a modal <dialog> of its own), so it opens over everything, a setup's
  // or booking's modal dialog included: those sit in the top layer too and make the rest of the page inert, so a tray
  // drawn with z-index alone was hidden and could not be tapped (2026-11-23).
  if (typeof HTMLDialogElement === 'function' && typeof HTMLDialogElement.prototype.showModal === 'function') {
    layer = document.createElement('dialog');
    layer.className = 'fm-qt-layer'; layer.setAttribute('data-fmr-ignore', '');
    layer.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
    // Closed by something other than the tray (the page closing its dialogs on the phone's back): the tray is closed
    // too, so the next shake opens it. A tray that still thought it was open ignored every shake until a reload.
    layer.addEventListener('close', () => { if (state.open) close(); });
    layer.append(backdrop, root);
    document.documentElement.append(layer);
  } else document.documentElement.append(backdrop, root);
  root.style.fontFamily = getComputedStyle(document.body).fontFamily;
  const $ = (s) => root.querySelector(s);
  const text = $('.fm-qt-text');
  text.value = draft.get();
  text.addEventListener('input', () => draft.set(text.value));
  text.addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submit(); } });
  $('.fm-qt-compose').addEventListener('submit', (event) => { event.preventDefault(); submit(); });
  $('.fm-qt-close').onclick = () => close();
  $('.fm-qt-menu').onclick = () => { close(); ctx.openConsole?.(); };
  // Edit mode (docs/architecture/edit-mode.md): the phone's way in, beside the console button.
  $('.fm-qt-edit').onclick = () => { close(); window.FirstMateEditables?.toggle?.(); };
  $('.fm-qt-shot').onclick = () => takeShot();
  $('.fm-qt-thumbs').addEventListener('click', (event) => { const remove = event.target.closest('.fm-qt-unshot'); if (remove) removeShot(Number(remove.dataset.qtShot)); });
  $('.fm-qt-add input').onchange = (event) => { for (const file of event.target.files || []) if (/^image\//.test(file.type)) addShot(file); event.target.value = ''; };
  $('.fm-qt-target select').onchange = (event) => { state.workspace = state.workspaces.find((w) => w.id === event.target.value) || state.workspace; state.issues = []; render(); refresh(); };
  swipeToClose($('.fm-qt-grab'), $('.fm-qt-head'));
  document.addEventListener('keydown', (event) => { if (state.open && event.key === 'Escape') close(); });
  watchShake(() => (state.open && showing() ? null : open()));
  // The phone's back (the app goes back in the page's history) closes the tray first.
  window.addEventListener('popstate', () => { if (state.open) close(); });
  // An on-screen keyboard that overlays the page (iOS) would hide the tray: lift it above the keyboard.
  const vv = window.visualViewport;
  if (vv) { const lift = () => root.style.setProperty('--qt-kb', `${Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))}px`); vv.addEventListener('resize', lift); vv.addEventListener('scroll', lift); }
  return api;
}

const api = { open: () => open(), close: () => close(), isOpen: () => state.open, tracker };

/** Whether the tray is on screen: open, and its top-layer dialog (when it has one) still showing. */
const showing = () => !!root && !root.hidden && (!layer || layer.open);
async function open() {
  if (!root || (state.open && showing())) return;
  // iOS Safari reports motion only after a tap asks; opening from a tap is the chance to ask.
  requestMotionPermission().catch(() => {});
  state.open = true; state.error = '';
  root.hidden = false; backdrop.hidden = false;
  if (layer) {
    // Shown after any dialog already open, so it is the top one (a later modal dialog stays above it until it closes).
    if (layer.open) layer.close();
    try { layer.showModal(); } catch (_) { layer.setAttribute('open', ''); }
  }
  requestAnimationFrame(() => root.classList.add('fm-qt-in'));
  render();
  clearInterval(timer); timer = setInterval(() => { if (!document.hidden) refresh({ quiet: true }); }, REFRESH_MS);
  await refresh();
}
function close() {
  if (!state.open) return;
  state.open = false; clearInterval(timer);
  root.classList.remove('fm-qt-in');
  root.querySelector('.fm-qt-text')?.blur();
  backdrop.hidden = true;
  setTimeout(() => { if (!state.open) { root.hidden = true; if (layer?.open) layer.close(); } }, 200);
}

/** The setup open on this page and the step it shows (guided-setup.js marks them), for the agent that takes the issue. */
function openSetup() {
  // The player knows the page inside the step (ctx.place); the page markup is the fallback.
  try { const here = window.FirstMateGuidedSetup?.where?.(); if (here?.experience) return { id: here.experience, step: here.step || '', page: here.page || '' }; } catch (_) {}
  const host = [...document.querySelectorAll('.gxs[data-gx-setup]')].filter((el) => !el.hidden).pop();
  if (!host) return null;
  const step = [...host.querySelectorAll('.gxs-step[data-gx-step]')].filter((el) => el.getAttribute('aria-hidden') !== 'true').pop();
  return { id: host.getAttribute('data-gx-setup') || '', step: step?.getAttribute('data-gx-step') || '' };
}

/** quiet: the timer's background read, with no loading state and no redraw when nothing drawn changed. */
async function refresh({ quiet = false } = {}) {
  if (!tracker.signedIn) { if (!quiet) render(); return; }
  const before = quiet ? drawnKey() : null;
  if (!quiet) { state.loading = true; render(); }
  try {
    if (!state.workspaces.length) {
      state.workspaces = await tracker.workspaces();
      state.workspace = state.workspaces.find((w) => w.name === DEFAULT_WORKSPACE) || state.workspaces[0] || null;
    }
    // Rows still being filed stay on top of what Tracker returns.
    if (state.workspace) { const fetched = await tracker.issues(state.workspace.id, state.view); state.issues = [...state.issues.filter((i) => i.pending), ...fetched]; }
    state.error = ''; state.loadedAt = Date.now();
  } catch (error) { state.error = error.message; }
  state.loading = false;
  if (!quiet || drawnKey() !== before) render();
}
/** What the tray draws from a read, without the "x ago" labels that change on every read. */
const drawnKey = () => JSON.stringify([state.error, state.workspaces.map((w) => [w.id, w.name]), state.workspace?.id || '',
  state.issues.map((i) => [i.key, i.title, i.status?.name, i.status?.color, i.needs_input, !!i.agent?.live, i.updated_at])]);

async function submit() {
  const text = root.querySelector('.fm-qt-text');
  const body = text.value.trim();
  if (!body) { text.focus(); return; }
  if (!tracker.signedIn) { state.error = T('dc_tray_sign_in_first', 'Sign in to Tracker below first.'); render(); return; }
  if (!state.workspace) { state.error = T('dc_tray_no_workspace', 'No Tracker workspace to file into.'); render(); return; }
  // The issue shows in Queued at once, while its pictures upload and Tracker files it; the box is free for the next.
  const shots = state.shots, local = `local-${Date.now()}`;
  const pending = { key: local, pending: true, title: '', description: body, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  state.shots = []; text.value = ''; draft.set('');
  state.issues = [pending, ...state.issues]; state.error = ''; render();
  try {
    const screenshotUrls = [];
    for (const shot of shots) { const url = (await tracker.upload(shot.blob))?.url; if (url) screenshotUrls.push(url); }
    const info = window.PhoneFeatures?.info?.();
    const issue = await tracker.create(composeIssue(body, {
      workspaceId: state.workspace.id, screenshotUrls,
      page: location.pathname + location.search + location.hash,
      viewport: `${window.innerWidth}×${window.innerHeight}`,
      setup: openSetup(),
      editMode: (() => { try { return window.FirstMateEditMode?.where?.() || null; } catch (_) { return null; } })(),
      app: info ? `FirstMate ${info.platform} ${info.version}` : navigator.userAgent.slice(0, 160)
    }));
    for (const shot of shots) URL.revokeObjectURL(shot.url);
    window.PhoneFeatures?.haptic?.().catch?.(() => {});
    state.issues = [{ ...issue, created_at: issue?.created_at || pending.created_at }, ...state.issues.filter((i) => i.key !== local && i.id !== issue?.id)];
    render();
  } catch (error) {
    // Not filed: the row goes and what was typed and taken comes back to the box.
    state.issues = state.issues.filter((i) => i.key !== local);
    if (!text.value.trim()) { text.value = body; draft.set(body); }
    state.shots = [...shots, ...state.shots]; state.error = error.message; render();
  }
}

// ---------------------------------------------------------------- screenshot

/** The page as it looks with the tray closed: the app captures its web view; a browser renders the page. */
async function takeShot(button = root.querySelector('.fm-qt-shot'), list = state.shots) {
  button.disabled = true;
  try { addShot(await capture(), list); }
  catch (error) { state.error = error.message || T('dc_tray_screenshot_failed', 'The screenshot could not be taken.'); render(); }
  finally { button.disabled = false; }
}
async function capture() {
  const phone = window.PhoneFeatures;
  if (phone?.supports?.('screenshot')) {
    document.documentElement.classList.add('fm-qt-capturing');
    try {
      await frames(2); await new Promise((r) => setTimeout(r, 60));
      return await phone.screenshot();
    } finally { document.documentElement.classList.remove('fm-qt-capturing'); }
  }
  // A browser: draw the page (not the tray, which is outside <body>) into a canvas. Frames from other origins and
  // some effects do not draw; the app's capture has neither limit. html2canvas copies the page and reloads every
  // iframe's URL in the copy, so an open project window (a same-origin iframe) would come out as a fresh page, or
  // blank: the page is drawn without its windows, and each one shown is painted over it from its own document.
  const draw = await html2canvas();
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const windows = [...document.querySelectorAll('.fm-project-window-layer')];
  const canvas = await draw(document.body, {
    backgroundColor: getComputedStyle(document.body).backgroundColor || '#fff', logging: false, useCORS: true,
    x: window.scrollX, y: window.scrollY, width: window.innerWidth, height: window.innerHeight, windowWidth: window.innerWidth, windowHeight: window.innerHeight,
    scale, ignoreElements: (el) => windows.includes(el) || (el.hasAttribute?.('data-fmr-ignore') && el.classList?.contains('fm-qt'))
  });
  const g = canvas.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0); // html2canvas leaves its scale on the context; boxes below are scaled by hand
  for (const layer of windows.filter(shown)) {
    paint(g, layer, scale);
    for (const panel of layer.querySelectorAll('.fm-project-frame')) if (shown(panel)) paint(g, panel, scale);
    for (const frame of layer.querySelectorAll('iframe')) {
      const doc = shown(frame) && sameOrigin(frame);
      if (!doc?.body) continue;
      const box = frame.getBoundingClientRect(), view = doc.defaultView;
      try {
        const inner = await draw(doc.body, {
          backgroundColor: view.getComputedStyle(doc.body).backgroundColor || '#fff', logging: false, useCORS: true,
          x: view.scrollX, y: view.scrollY, width: box.width, height: box.height, windowWidth: box.width, windowHeight: box.height, scale
        });
        g.drawImage(inner, box.left * scale, box.top * scale, box.width * scale, box.height * scale);
      } catch (_) { /* the window's panel stays as painted */ }
    }
  }
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(T('dc_tray_screenshot_failed', 'The screenshot could not be taken.')))), 'image/jpeg', 0.85));
}
/** html2canvas-pro: html2canvas 1.4 throws on CSS color(), which Chrome reports for every color-mix(). Loaded once,
 * without replacing a page's own window.html2canvas. */
let drawing = null;
function html2canvas() {
  drawing ||= (async () => {
    const before = window.html2canvas, beforeExports = window.html2canvasExports;
    await script(`/libraries/vendor/html2canvas-pro-2.6.4/html2canvas-pro.min.js?v=${VERSION}`);
    const draw = window.html2canvas;
    window.html2canvas = before; window.html2canvasExports = beforeExports;
    if (before === undefined) delete window.html2canvas;
    if (beforeExports === undefined) delete window.html2canvasExports;
    if (typeof draw !== 'function') throw new Error(T('dc_tray_screenshot_failed', 'The screenshot could not be taken.'));
    return draw;
  })().catch((error) => { drawing = null; throw error; });
  return drawing;
}
function shown(el) {
  const style = getComputedStyle(el), box = el.getBoundingClientRect();
  return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0 && box.width > 0 && box.height > 0;
}
function sameOrigin(frame) { try { return frame.contentDocument; } catch (_) { return null; } }
/** An element's background, as a plain box: a project window's backdrop and its panel. */
function paint(g, el, scale) {
  const color = getComputedStyle(el).backgroundColor, box = el.getBoundingClientRect();
  if (!color || color === 'transparent' || color === 'rgba(0, 0, 0, 0)') return;
  g.fillStyle = color;
  g.fillRect(box.left * scale, box.top * scale, box.width * scale, box.height * scale);
}
const frames = (n) => new Promise((resolve) => { const step = () => (--n <= 0 ? resolve() : requestAnimationFrame(step)); requestAnimationFrame(step); });
function script(src) {
  return new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = src; s.onload = resolve; s.onerror = () => reject(new Error(T('dc_tray_screenshot_failed', 'The screenshot could not be taken.'))); document.head.append(s); });
}
/** The pictures the next issue carries, in the order taken or chosen: screenshots and uploads alike. */
function addShot(blob, list = state.shots) { list.push({ blob, url: URL.createObjectURL(blob) }); list === state.shots ? render() : drawReplyShots(); }
function removeShot(index) { const [gone] = state.shots.splice(index, 1); if (gone) URL.revokeObjectURL(gone.url); render(); }
function clearShots() { for (const shot of state.shots) URL.revokeObjectURL(shot.url); state.shots = []; }

// ---------------------------------------------------------------- drawing

function render() {
  if (!root) return;
  const $ = (s) => root.querySelector(s);
  const who = $('.fm-qt-who');
  who.textContent = tracker.signedIn ? (tracker.user?.name || '') : '';
  const select = $('.fm-qt-target select');
  const options = state.workspaces.length ? state.workspaces : [{ id: '', name: DEFAULT_WORKSPACE }];
  // Rebuilt only when the workspaces change: setting a select's options closes it while it is open.
  const choices = options.map((w) => `<option value="${esc(w.id)}"${w.id === state.workspace?.id ? ' selected' : ''}>${esc(w.name)}</option>`).join('');
  if (select.fmQtOptions !== choices) { select.innerHTML = choices; select.fmQtOptions = choices; }
  select.disabled = !state.workspaces.length;
  const go = $('.fm-qt-go');
  go.disabled = false; go.textContent = T('dc_tray_go', 'Go');
  const thumbs = $('.fm-qt-thumbs');
  const drawn = state.shots.map((shot) => shot.url).join(' ');
  if (thumbs.fmQtShots !== drawn) {
    thumbs.fmQtShots = drawn;
    thumbs.innerHTML = state.shots.map((shot, index) => `<span class="fm-qt-thumb"><img src="${esc(shot.url)}" alt="${esc(T('dc_tray_screenshot_alt', 'Screenshot to attach'))}"><button type="button" class="fm-qt-unshot" data-qt-shot="${index}" aria-label="${esc(T('dc_tray_screenshot_remove', 'Remove the screenshot'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></span>`).join('');
  }
  const error = $('.fm-qt-error');
  error.hidden = !state.error; error.textContent = state.error;
  renderList($('.fm-qt-list'));
}

function renderList(list) {
  // Signed out: the sign-in form, kept across redraws so a wrong password does not clear what was typed.
  if (!tracker.signedIn) { if (!list.querySelector('.fm-qt-signin')) { list.innerHTML = signInForm(); wireSignIn(list); } return; }
  const tabs = `<div class="fm-qt-tabs" role="tablist">
      ${['open', 'done'].map((v) => `<button type="button" role="tab" data-qt-view="${v}" aria-selected="${state.view === v}">${esc(v === 'open' ? T('dc_tray_view_open', 'Open') : T('dc_tray_view_done', 'Done this week'))}</button>`).join('')}
      <span class="fm-qt-spacer"></span>
      <a class="fm-qt-tracker" href="${esc(state.workspace ? `${TRACKER}/project/${state.workspace.id}` : TRACKER)}" target="_blank" rel="noopener">${esc(T('dc_tray_open_tracker', 'Tracker'))}<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>
      <button type="button" class="fm-qt-icon fm-qt-refresh${state.loading ? ' fm-qt-spin' : ''}" aria-label="${esc(T('dc_tray_refresh', 'Refresh'))}" title="${esc(T('dc_tray_refresh', 'Refresh'))}"><i class="fas fa-rotate" aria-hidden="true"></i></button>
    </div>`;
  const groups = groupIssues(state.issues);
  const body = groups.length ? groups.map((g) => `<section class="fm-qt-group"><h3><span class="fm-qt-dot" style="--c:${esc(g.color || '#98a2b3')}"></span>${esc(g.name)}<small>${g.issues.length}</small></h3>
      <ul>${g.issues.map(row).join('')}</ul></section>`).join('')
    : `<p class="fm-qt-empty">${esc(state.loading ? T('dc_tray_loading', 'Loading issues…') : state.view === 'open' ? T('dc_tray_none_open', 'No open issues here.') : T('dc_tray_none_done', 'Nothing finished this week.'))}</p>`;
  const signedOut = `<p class="fm-qt-foot">${esc(T('dc_tray_signed_in_as', 'Tracker: {name}').replace('{name}', tracker.user?.email || tracker.user?.name || ''))} · <button type="button" class="fm-qt-link fm-qt-signout">${esc(T('dc_tray_sign_out', 'Sign out'))}</button></p>`;
  // Patched, not replaced (GP-398): rows are matched by issue key and an expanded issue's loaded detail is kept.
  const patchChildren = window.PlatformUI?.patchChildren;
  if (typeof patchChildren === 'function') patchChildren(list, tabs + body + signedOut, { key: (node) => node.dataset?.qtKey ?? null });
  else list.innerHTML = tabs + body + signedOut;
  // Handlers are properties, so setting them again on kept nodes binds nothing twice.
  list.querySelectorAll('[data-qt-view]').forEach((b) => { b.onclick = () => { state.view = b.dataset.qtView; state.issues = []; render(); refresh(); }; });
  list.querySelector('.fm-qt-refresh').onclick = () => refresh();
  list.querySelector('.fm-qt-signout').onclick = async () => { await tracker.signOut(); Object.assign(state, { workspaces: [], workspace: null, issues: [] }); render(); };
  list.querySelectorAll('[data-qt-issue]').forEach((b) => { b.onclick = () => toggle(b.dataset.qtIssue); });
  const open = state.expanded && list.querySelector(`[data-qt-issue="${CSS.escape(state.expanded)}"]`)?.parentElement?.querySelector('.fm-qt-detail');
  if (open && !open.childElementCount && !open.dataset.qtLoading) loadDetail(state.expanded);
}

function row(issue) {
  const agent = issue.agent?.live ? `<span class="fm-qt-agent" title="${esc(T('dc_tray_agent_working', 'An agent is working on it'))}"><i class="fas fa-robot" aria-hidden="true"></i></span>` : '';
  const needs = issue.needs_input ? `<span class="fm-qt-badge">${esc(T('dc_tray_needs_input', 'Needs input'))}</span>` : '';
  if (issue.pending) return `<li data-qt-key="${esc(issue.key)}" class="fm-qt-pending"><div class="fm-qt-row"><span class="fm-qt-key"><i class="fas fa-circle-notch fa-spin" aria-label="${esc(T('dc_tray_filing', 'Filing…'))}"></i></span><span class="fm-qt-ttl"><em>${esc(firstLine(issue.description))}</em></span></div></li>`;
  return `<li data-qt-key="${esc(issue.key)}"${state.expanded === issue.key ? ' class="fm-qt-open"' : ''}><button type="button" class="fm-qt-row" data-qt-issue="${esc(issue.key)}" aria-expanded="${state.expanded === issue.key}">
      <span class="fm-qt-key">${esc(issue.key)}</span>
      <span class="fm-qt-ttl">${issue.title ? esc(issue.title) : `<em>${esc(firstLine(issue.description) || T('dc_tray_titling', 'Titling…'))}</em>`}</span>
      ${needs}${agent}<time datetime="${esc(issue.updated_at || '')}">${esc(ago(issue.updated_at))}</time>
    </button>${state.expanded === issue.key ? '<div class="fm-qt-detail" data-patch-opaque></div>' : ''}</li>`;
}

async function toggle(key) {
  state.expanded = state.expanded === key ? '' : key;
  render();
  if (state.expanded) await loadDetail(key);
}
/** The open issue: its description, latest comments and the reply box. A redraw that moves rows (a new one filed above)
 * can leave the detail empty; renderList then loads it again. */
async function loadDetail(key) {
  const detail = root.querySelector(`[data-qt-issue="${CSS.escape(key)}"]`)?.parentElement?.querySelector('.fm-qt-detail');
  if (!detail) return;
  detail.dataset.qtLoading = '1';
  detail.innerHTML = `<p class="fm-qt-empty">${esc(T('dc_tray_loading_issue', 'Loading…'))}</p>`;
  try {
    const [issue, comments] = await Promise.all([tracker.issue(key), tracker.comments(key).catch(() => [])]);
    if (state.expanded !== key) return;
    const latest = (comments || []).slice(-3);
    state.detail = issue;
    if (state.reply.key !== key) { clearReply(); state.reply.key = key; }
    detail.innerHTML = `${markdown(issue.description) || `<p class="fm-qt-empty">${esc(T('dc_tray_no_description', 'No description.'))}</p>`}
      ${latest.length ? `<h4>${esc(T('dc_tray_latest', 'Latest'))}</h4>${latest.map((c) => `<div class="fm-qt-comment"><b>${esc(c.author?.name || c.user?.name || '')}</b> <time>${esc(ago(c.created_at))}</time>${markdown(c.body, 600)}</div>`).join('')}` : ''}
      ${replyForm(issue)}
      <a class="fm-qt-link" href="${esc(`${TRACKER}/issue/${issue.key}`)}" target="_blank" rel="noopener">${esc(T('dc_tray_open_in_tracker', 'Open {key} in Tracker').replace('{key}', issue.key))}</a>`;
    wireReply(detail, issue);
  } catch (error) { detail.innerHTML = `<p class="fm-qt-error">${esc(error.message)}</p>`; }
  finally { delete detail.dataset.qtLoading; }
}

// ---------------------------------------------------------------- changing an issue from the tray

/** The reply box under an open issue: what to change, more screenshots or pictures, and Send. Queued, it is added to the
 * issue's description (the worker has not read it yet); picked up, it goes to the agent as the main app's reply does. */
function replyForm(issue) {
  const queued = isQueued(issue);
  return `<form class="fm-qt-reply" novalidate>
      <div class="fm-qt-box">
        <textarea class="fm-qt-text fm-qt-reply-text" rows="2" aria-label="${esc(queued ? T('dc_tray_add_to_issue', 'Add to this issue') : T('dc_tray_reply_agent', 'Reply to the agent'))}" placeholder="${esc(queued ? T('dc_tray_add_to_issue', 'Add to this issue') : T('dc_tray_reply_agent', 'Reply to the agent'))}"></textarea>
        <button type="submit" class="fm-qt-go fm-qt-send" aria-label="${esc(T('dc_tray_send', 'Send'))}" title="${esc(T('dc_tray_send', 'Send'))}"><i class="fas fa-arrow-up" aria-hidden="true"></i></button>
      </div>
      <div class="fm-qt-opts">
        <span class="fm-qt-thumbs fm-qt-reply-thumbs"></span>
        <button type="button" class="fm-qt-chip fm-qt-pic fm-qt-reply-shot" aria-label="${esc(T('dc_tray_take_screenshot', 'Take a screenshot'))}" title="${esc(T('dc_tray_take_screenshot', 'Take a screenshot'))}"><i class="fas fa-camera" aria-hidden="true"></i></button>
        <label class="fm-qt-chip fm-qt-pic fm-qt-add" title="${esc(T('dc_tray_add_pictures', 'Add pictures'))}"><i class="fas fa-image" aria-hidden="true"></i><input type="file" class="fm-qt-reply-add" accept="image/*" multiple aria-label="${esc(T('dc_tray_add_pictures', 'Add pictures'))}"></label>
      </div>
      <p class="fm-qt-error" role="alert" hidden></p>
    </form>`;
}
function wireReply(detail, issue) {
  const form = detail.querySelector('.fm-qt-reply');
  if (!form) return;
  form.querySelector('.fm-qt-reply-shot').onclick = (event) => takeShot(event.currentTarget, state.reply.shots);
  form.querySelector('.fm-qt-reply-add').onchange = (event) => { for (const file of event.target.files || []) if (/^image\//.test(file.type)) addShot(file, state.reply.shots); event.target.value = ''; };
  form.querySelector('.fm-qt-reply-thumbs').addEventListener('click', (event) => {
    const remove = event.target.closest('.fm-qt-unshot');
    if (!remove) return;
    const [gone] = state.reply.shots.splice(Number(remove.dataset.qtShot), 1);
    if (gone) URL.revokeObjectURL(gone.url);
    drawReplyShots();
  });
  form.onsubmit = (event) => { event.preventDefault(); sendReply(form, issue); };
  form.querySelector('.fm-qt-reply-text').addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); sendReply(form, issue); } });
  drawReplyShots();
}
function drawReplyShots() {
  const box = root?.querySelector('.fm-qt-reply-thumbs');
  if (box) box.innerHTML = state.reply.shots.map((shot, index) => `<span class="fm-qt-thumb"><img src="${esc(shot.url)}" alt="${esc(T('dc_tray_screenshot_alt', 'Screenshot to attach'))}"><button type="button" class="fm-qt-unshot" data-qt-shot="${index}" aria-label="${esc(T('dc_tray_screenshot_remove', 'Remove the screenshot'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></span>`).join('');
}
function clearReply() { for (const shot of state.reply.shots) URL.revokeObjectURL(shot.url); state.reply = { key: '', shots: [], busy: false, error: '' }; }
async function sendReply(form, issue) {
  const text = form.querySelector('.fm-qt-reply-text'), send = form.querySelector('.fm-qt-send'), error = form.querySelector('.fm-qt-error');
  const words = text.value.trim();
  if (state.reply.busy || (!words && !state.reply.shots.length)) { text.focus(); return; }
  state.reply.busy = true; send.disabled = true; error.hidden = true;
  send.innerHTML = '<i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i>';
  try {
    const urls = [];
    for (const shot of state.reply.shots) { const url = (await tracker.upload(shot.blob))?.url; if (url) urls.push(url); }
    const body = [words, ...urls.map((url) => `![Screenshot](${url})`)].filter(Boolean).join('\n\n');
    // Read again first: a worker may have picked it up since it was opened.
    const now = await tracker.issue(issue.key).catch(() => issue);
    if (isQueued(now)) await tracker.update(issue.key, { description: [String(now.description || '').trim(), body].filter(Boolean).join('\n\n') });
    else await tracker.reply(issue.key, body);
    window.PhoneFeatures?.haptic?.().catch?.(() => {});
    clearReply();
    await loadDetail(issue.key);
    refresh({ quiet: true });
  } catch (failure) {
    state.reply.busy = false; send.disabled = false; send.innerHTML = '<i class="fas fa-arrow-up" aria-hidden="true"></i>';
    error.hidden = false; error.textContent = failure.message;
  }
}
const firstLine = (text) => String(text || '').split('\n').map((line) => line.trim()).find((line) => line && !/^!\[/.test(line)) || '';

/** Enough Markdown for a glance: paragraphs, Tracker's uploaded images as thumbnails, links as text. */
function markdown(source, max = 1500) {
  let text = String(source || '').trim();
  if (!text) return '';
  if (text.length > max) text = text.slice(0, max) + '…';
  return text.split(/\n{2,}/).map((block) => {
    const image = /^!\[[^\]]*\]\((https:\/\/tracker\.1m8\.ai\/uploads\/[\w.-]+)\)$/.exec(block.trim());
    if (image) return `<a href="${esc(image[1])}" target="_blank" rel="noopener"><img class="fm-qt-img" src="${esc(image[1])}" alt="" loading="lazy"></a>`;
    return `<p>${esc(block.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]{1,2}([^*_`]+)[*_`]{1,2}/g, '$1'))}</p>`;
  }).join('');
}

function ago(iso) {
  const t = Date.parse(iso || ''); if (!Number.isFinite(t)) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return T('dc_tray_now', 'now');
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function signInForm() {
  return `<form class="fm-qt-signin" autocomplete="off">
      <p>${esc(T('dc_tray_sign_in_intro', 'Sign in to Tracker once on this device to file and see issues.'))}</p>
      <input type="email" name="tracker-email" autocomplete="off" inputmode="email" required aria-label="${esc(T('dc_tray_email', 'Tracker email'))}" placeholder="${esc(T('dc_tray_email', 'Tracker email'))}">
      <input type="password" name="tracker-password" autocomplete="new-password" required aria-label="${esc(T('dc_tray_password', 'Tracker password'))}" placeholder="${esc(T('dc_tray_password', 'Tracker password'))}">
      <button type="submit" class="fm-qt-go">${esc(T('dc_tray_sign_in', 'Sign in'))}</button>
    </form>`;
}
function wireSignIn(list) {
  const form = list.querySelector('.fm-qt-signin');
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector('button'); button.disabled = true;
    try { await tracker.signIn(form['tracker-email'].value.trim(), form['tracker-password'].value); state.error = ''; await refresh(); }
    catch (error) { state.error = error.message; button.disabled = false; form['tracker-password'].value = ''; form['tracker-password'].focus(); render(); }
  };
}

/** Drag the grab bar or header down to close. */
function swipeToClose(...handles) {
  let startY = null, dy = 0;
  const move = (event) => { if (startY == null) return; dy = Math.max(0, event.clientY - startY); root.style.transform = dy ? `translateY(${dy}px)` : ''; };
  const end = () => { if (startY == null) return; startY = null; root.style.transform = ''; if (dy > 80) close(); dy = 0; };
  for (const handle of handles) {
    handle.addEventListener('pointerdown', (event) => { if (event.target.closest('button,select,a')) return; startY = event.clientY; dy = 0; try { handle.setPointerCapture(event.pointerId); } catch (_) {} });
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end);
  }
}
