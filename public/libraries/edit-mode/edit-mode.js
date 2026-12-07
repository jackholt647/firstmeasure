/* public/libraries/edit-mode/edit-mode.js
 *
 * Edit mode (docs/architecture/edit-mode.md): one visual editor for slots (rows of buttons that are data) and flow
 * presentation. Loaded by registry.js only after GET /v1/edit-mode/organizations/:orgId/access allows it, so
 * production never loads it. It reads editables through the registry (this page and same-origin frames), keeps the
 * editor's draft on the server (PUT .../draft, 500 ms after a change), hands each editable its draft through
 * FirstMateEditables.draftFor, and publishes the whole draft as one changeset.
 *
 * Everything it draws lives in one overlay layer (a manual popover on <html>, data-fmr-ignore). Slot buttons stop
 * working while it is on (a capture listener swallows their clicks); the rest of the page works. It never reloads a
 * page, and it opens no stream of its own: other editors' publishes arrive as the `ui_overlays.changed` platform event.
 */
import * as ops from './ops.js?v=20261127-1';

const VERSION = '20261129-2';
const NS = 'edit-mode';
const STORE = 'fm-edit-mode';
const SAVE_MS = 500, HOVER_MS = 150, HOVER_GRACE_MS = 300, DRAG_PX = 4, LONG_PRESS_MS = 300, NARROW_PX = 420, PHONE_PX = 640, LABEL_MAX = 40, TOOLTIP_MAX = 200;
const ICONS = ['fa-plus', 'fa-circle-plus', 'fa-pen', 'fa-trash', 'fa-box', 'fa-boxes-stacked', 'fa-truck', 'fa-flag-checkered', 'fa-check',
  'fa-clipboard-check', 'fa-list-check', 'fa-file-lines', 'fa-file-signature', 'fa-file-invoice-dollar', 'fa-dollar-sign', 'fa-calendar',
  'fa-calendar-plus', 'fa-clock', 'fa-phone', 'fa-envelope', 'fa-message', 'fa-comments', 'fa-user', 'fa-user-plus', 'fa-users',
  'fa-hammer', 'fa-screwdriver-wrench', 'fa-helmet-safety', 'fa-house', 'fa-building', 'fa-map-location-dot', 'fa-camera', 'fa-image',
  'fa-paperclip', 'fa-link', 'fa-arrow-up-right-from-square', 'fa-share', 'fa-print', 'fa-download', 'fa-upload', 'fa-gear', 'fa-sliders',
  'fa-star', 'fa-bolt', 'fa-flag', 'fa-bell', 'fa-archive', 'fa-box-archive', 'fa-rotate', 'fa-diagram-project', 'fa-phone-volume',
  'fa-wand-magic-sparkles', 'fa-route', 'fa-magnifying-glass', 'fa-filter', 'fa-chart-line', 'fa-tag', 'fa-receipt', 'fa-ruler'];

const T = (key, fallback) => window.PlatformLanguage?.text?.(NS, key, fallback) ?? fallback;
const F = (key, fallback, vars = {}) => T(key, fallback).replace(/\{(\w+)\}/g, (_m, name) => String(vars[name] ?? ''));
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** A label's own catalog: `ns.key` is namespace ns, `flows_*` the flow library's, anything else edit mode's. A label a
 *  style or a slot declares is read where it was declared, never as one of edit mode's keys. */
const keyNamespace = (key) => (String(key).includes('.') ? [String(key).slice(0, String(key).indexOf('.')), String(key).slice(String(key).indexOf('.') + 1)] : /^flows_/.test(key) ? ['flows', key] : [NS, key]);
const labelText = (key, fallback) => { const [ns, k] = keyNamespace(key); return window.PlatformLanguage?.text?.(ns, k, fallback) ?? fallback; };
const labelOf = (label, fallback = '') => Array.isArray(label) ? labelText(label[0], label[1]) : (label && typeof label === 'object' ? (label.key ? labelText(label.key, label.fallback || '') : (label.fallback || label.text || '')) : String(label ?? fallback));
const rid = (prefix = 'op') => prefix + '_' + Math.random().toString(36).slice(2, 10);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isPhone = () => window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth < PHONE_PX;
const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const isEl = (node) => !!node && node.nodeType === 1;

let S = null;

// ── Server ───────────────────────────────────────────────────────────────────────────────────────────────────────

function csrf() {
  const name = String(window.__APP?.platformSessionCookieName || 'fm_platform_session');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(name)) return '';
  const prefix = encodeURIComponent(name + '_csrf') + '=';
  let jar = ''; try { jar = document.cookie; } catch (_) {}
  const cookie = jar.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  try { return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : ''; } catch (_) { return ''; }
}
async function api(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') { const token = csrf(); if (token) headers['X-Platform-CSRF'] = token; }
  const response = await fetch(location.origin + path, { method, headers, credentials: 'include', cache: 'no-store', body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  const text = await response.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch (_) {}
  if (!response.ok || data?.ok === false) {
    const error = new Error(String(data?.message || data?.error || `Request failed (${response.status})`));
    Object.assign(error, { status: response.status, code: String(data?.error || ''), details: data?.details ?? null });
    throw error;
  }
  return data || {};
}
const orgPath = (rest = '') => `/v1/edit-mode/organizations/${encodeURIComponent(S.orgId)}${rest}`;

// ── Editables: this page and same-origin frames ──────────────────────────────────────────────────────────────────

/** Every registry the editor drives, with the offset of its frame in the top page. */
function registries() {
  const out = [{ win: window, registry: S.registry, frame: null }];
  const walk = (doc, depth) => {
    if (depth > 3) return;
    for (const frame of doc.querySelectorAll('iframe')) {
      let win = null;
      try { win = frame.contentWindow; if (!win?.document) continue; } catch (_) { continue; } // App Studio: opaque origin, not editable
      const registry = (() => { try { return win.FirstMateEditables?.version ? win.FirstMateEditables : null; } catch (_) { return null; } })();
      if (registry) out.push({ win, registry, frame });
      try { walk(win.document, depth + 1); } catch (_) {}
    }
  };
  walk(document, 0);
  return out;
}
function frameOffset(frame) {
  let x = 0, y = 0, el = frame;
  while (el) {
    const rect = el.getBoundingClientRect();
    x += rect.left + (el.clientLeft || 0); y += rect.top + (el.clientTop || 0);
    try { el = el.ownerDocument.defaultView.frameElement; } catch (_) { el = null; }
  }
  return { x, y };
}
/** Editables in page order with their frame offsets (cached for one frame: pointer moves ask often). */
let editablesCache = null;
function editables() {
  const now = performance.now();
  if (editablesCache && now - editablesCache.at < 50) return editablesCache.list;
  const list = [];
  for (const source of registries()) {
    const offset = source.frame ? frameOffset(source.frame) : { x: 0, y: 0 };
    for (const entry of source.registry.list()) {
      if (!entry.el.isConnected) continue;
      list.push({ ...entry, win: source.win, registry: source.registry, offset, frame: source.frame });
    }
  }
  editablesCache = { at: now, list };
  return list;
}
function rectOf(el, offset) {
  const r = el.getBoundingClientRect();
  return { left: r.left + offset.x, top: r.top + offset.y, width: r.width, height: r.height, right: r.right + offset.x, bottom: r.bottom + offset.y };
}
/** Whether the page shows `el` at (x, y) in top-page pixels: nothing stacked above it (a modal, its backdrop, a frame
 *  over it). Edit mode's own layer never counts. */
function onTop(entry, el, x, y) {
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
  const first = (doc, px, py) => { try { return doc.elementsFromPoint(px, py).find((node) => !S.layer.contains(node)) || null; } catch (_) { return null; } };
  if (entry.frame) {
    const top = first(document, x, y);
    if (!top || (top !== entry.frame && !entry.frame.contains(top) && !top.contains(entry.frame))) return false;
  }
  const hit = first(el.ownerDocument, x - entry.offset.x, y - entry.offset.y);
  return !!hit && el.contains(hit);
}
/** The organization's primary colour and a text colour that reads on it (black or white, by contrast). */
function applyAccent() {
  const raw = (getComputedStyle(document.documentElement).getPropertyValue('--primary') || getComputedStyle(document.body).getPropertyValue('--primary') || '').trim() || '#2563eb';
  // Kept on this session's layer: a new layer (edit mode on again without a reload) gets the colour too.
  if (S.layer.dataset.emAccent === raw) return;
  S.layer.dataset.emAccent = raw;
  const probe = document.createElement('span');
  probe.style.color = raw; probe.style.display = 'none';
  document.documentElement.append(probe);
  const [r, g, b] = (getComputedStyle(probe).color.match(/[\d.]+/g) || [37, 99, 235]).map(Number);
  probe.remove();
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const onWhite = 1.05 / (lum + 0.05), onBlack = (lum + 0.05) / 0.05;
  S.layer.style.setProperty('--em-accent', `rgb(${r}, ${g}, ${b})`);
  S.layer.style.setProperty('--em-accent-soft', `rgba(${r}, ${g}, ${b}, .10)`);
  S.layer.style.setProperty('--em-accent-mid', `rgba(${r}, ${g}, ${b}, .6)`);
  S.layer.style.setProperty('--em-on-accent', onWhite >= onBlack ? '#fff' : '#0f172a');
}
function describe(entry) {
  try { return entry.def.describe() || {}; } catch (error) { console.warn('[edit-mode] describe failed', entry.target, error); return {}; }
}
const itemIdOf = (el) => el?.getAttribute?.('data-fm-slot-item') || el?.getAttribute?.('data-slot-item') || '';
const itemEls = (entry) => [...entry.el.querySelectorAll('[data-fm-slot-item],[data-slot-item]')].filter((el) => el.closest('[data-fm-editable]') === entry.el);
function itemEl(entry, id) { return itemEls(entry).find((el) => itemIdOf(el) === id) || null; }
function findEntry(target) { return editables().find((entry) => entry.target === target) || null; }

// ── Draft ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The draft value of a target: what is published now with the draft's operations applied. */
function draftValue(target) {
  if (!S.draft.ops.some((op) => op.target === target)) return null;
  return ops.applyOps(S.published.get(target)?.value ?? null, S.draft.ops, target);
}
/** The value as the editor sees it: draft when there is one, else published. */
function currentValue(target) { return draftValue(target) ?? S.published.get(target)?.value ?? null; }
function drafts() {
  const map = new Map();
  for (const target of ops.targetsOf(S.draft.ops)) map.set(target, draftValue(target));
  return map;
}
function pushState() {
  const map = drafts();
  for (const source of registries()) {
    try { source.registry._setState({ active: !!S && !S.stopping, previewing: !!S?.preview, drafts: map }); } catch (_) {}
  }
}

async function ensurePublished(targets) {
  const missing = targets.filter((target) => !S.published.has(target) && !S.unavailable.has(target));
  if (!missing.length) return;
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50);
    try {
      const answer = await api(orgPath(`/targets?target=${encodeURIComponent(batch.join(','))}${S.draft.destination === 'library' ? '&destination=library' : ''}`));
      for (const [target, read] of Object.entries(answer.targets || {})) S.published.set(target, read);
      for (const target of answer.unavailable || []) S.unavailable.add(target);
    } catch (error) { batch.forEach((target) => S.unavailable.add(target)); console.warn('[edit-mode]', error); }
  }
}

/** Adds one operation (or replaces the previous one when it set the same path a moment ago, as typing does). */
async function change(target, path, value, options = {}) {
  if (!S) return;
  await ensurePublished([target]);
  if (S.unavailable.has(target)) { notice(T('em_target_unavailable', 'This part cannot be edited here yet.'), 'warn'); return; }
  if (!S.draft.bases[target]) {
    const published = S.published.get(target) || { revision: 0, value: null };
    S.draft.bases[target] = { revision: published.revision, value: published.value };
  }
  const op = value === undefined ? { id: rid(), target, op: 'unset', path } : { id: rid(), target, op: 'set', path, value };
  const last = S.draft.ops[S.draft.ops.length - 1];
  if (options.coalesce && last && last.target === target && same(last.path, path) && S.lastCoalesce === options.coalesce && Date.now() - S.lastAt < 4000) S.draft.ops[S.draft.ops.length - 1] = { ...op, id: last.id };
  else S.draft.ops.push(op);
  S.lastCoalesce = options.coalesce || ''; S.lastAt = Date.now();
  S.redo = [];
  afterChange([target]);
}
function changeMany(list) {
  for (const [target, path, value] of list) {
    if (!S.draft.bases[target]) { const p = S.published.get(target) || { revision: 0, value: null }; S.draft.bases[target] = { revision: p.revision, value: p.value }; }
    S.draft.ops.push(value === undefined ? { id: rid(), target, op: 'unset', path } : { id: rid(), target, op: 'set', path, value });
  }
  S.redo = []; S.lastCoalesce = '';
  afterChange([...new Set(list.map(([target]) => target))]);
}

function afterChange(targets) {
  pushState();
  previewTargets(targets);
  scheduleSave();
  render();
}
function previewTargets(targets) {
  const set = new Set(targets);
  for (const entry of editables()) {
    if (entry.kind === 'slot' && set.has(entry.target)) { try { entry.def.preview(entry.registry.draftFor(entry.target)); } catch (error) { console.warn('[edit-mode] preview', error); } }
    if (entry.kind === 'flow') {
      const d = flowInfo(entry);
      if (set.has(entry.target) || set.has(`flows:${d.flow_kind}`) || set.has(flowFor(d))) previewFlow(entry);
    }
  }
  scheduleLayout();
}

function undo() {
  if (!S || !S.draft.ops.length) return;
  const op = S.draft.ops.pop();
  S.redo.push(op); S.lastCoalesce = '';
  afterChange([op.target]);
  announce(T('em_undone', 'Undone'));
}
function redo() {
  if (!S || !S.redo.length) return;
  const op = S.redo.pop();
  S.draft.ops.push(op); S.lastCoalesce = '';
  afterChange([op.target]);
  announce(T('em_redone', 'Redone'));
}
async function discard() {
  if (!S || !S.draft.ops.length) return;
  const targets = ops.targetsOf(S.draft.ops);
  S.draft.ops = []; S.draft.bases = {}; S.redo = []; S.conflicts = []; S.errors = [];
  afterChange(targets);
  await saveNow();
  announce(T('em_discarded', 'Draft discarded'));
}

function scheduleSave() {
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(() => { saveNow().catch(() => {}); }, SAVE_MS);
}
async function saveNow() {
  const s = S;
  if (!s) return;
  clearTimeout(s.saveTimer);
  if (s.saving) { await s.saving.catch(() => {}); }
  const targets = new Set(ops.targetsOf(s.draft.ops));
  const bases = Object.fromEntries(Object.entries(s.draft.bases).filter(([target]) => targets.has(target)));
  s.draft.bases = bases;
  const body = { expected_revision: s.draft.revision, destination: s.draft.destination, ops: s.draft.ops, bases };
  s.saving = api(`/v1/edit-mode/organizations/${encodeURIComponent(s.orgId)}/draft`, { method: 'PUT', body }).then((answer) => {
    s.draft.revision = answer.draft.revision; s.saveError = '';
    if (S === s) render();
  }, async (error) => {
    if (S !== s) return;
    if (error.code === 'edit_mode_draft_conflict') { await loadDraft(); notice(T('em_draft_other_tab', 'Your draft was changed in another tab; it has been loaded again.'), 'warn'); }
    else { s.saveError = error.message; render(); }
  }).finally(() => { s.saving = null; });
  return s.saving;
}
async function loadDraft() {
  const answer = await api(orgPath('/draft'));
  const before = ops.targetsOf(S.draft.ops);
  S.draft = { revision: answer.draft.revision, destination: answer.draft.destination, ops: answer.draft.ops || [], bases: answer.draft.bases || {} };
  for (const [target, read] of Object.entries(answer.published || {})) S.published.set(target, read);
  for (const target of answer.unavailable || []) S.unavailable.add(target);
  S.redo = [];
  afterChange([...new Set([...before, ...ops.targetsOf(S.draft.ops)])]);
}

// ── Publish, conflicts, history ──────────────────────────────────────────────────────────────────────────────────

async function publish(note = '') {
  if (!S || !S.draft.ops.length || S.publishing) return;
  S.publishing = true; S.errors = []; S.pendingNote = note; render();
  try {
    await saveNow();
    const answer = await api(orgPath('/publish'), { method: 'POST', body: { draft_revision: S.draft.revision, note } });
    const count = S.draft.ops.length;
    const targets = ops.targetsOf(S.draft.ops);
    if (answer.changeset) {
      S.mine.add(answer.changeset.id);
      for (const t of answer.changeset.targets) S.published.set(t.target, { value: t.after, revision: t.revision_after, label: t.label });
    }
    S.draft = { revision: answer.draft.revision, destination: answer.draft.destination, ops: [], bases: {} };
    S.redo = []; S.conflicts = []; S.panel = '';
    afterChange(targets);
    announce(F('em_published', '{n} changes published', { n: count }));
    notice(F('em_published', '{n} changes published', { n: count }), 'ok');
  } catch (error) {
    if (error.code === 'edit_mode_conflict') {
      S.conflicts = (error.details?.conflicts || []).map((c) => ({ ...c, current: error.details?.current?.[c.target] || null }));
      if (!S.conflicts.length) notice(error.message, 'warn');
      S.panel = S.conflicts.length ? 'conflicts' : S.panel;
    } else if (error.code === 'edit_mode_invalid') {
      S.errors = error.details?.errors || [{ target: '', message: error.message }];
      S.panel = 'errors';
    } else notice(error.message, 'error');
  } finally { S.publishing = false; render(); }
}

/** Resolves one conflict: keep mine (my value wins) or keep theirs (drop my change to that property). */
function resolveConflict(index, keep) {
  const conflict = S.conflicts[index];
  if (!conflict) return;
  const current = conflict.current || S.published.get(conflict.target) || { revision: 0, value: null };
  if (keep === 'theirs') {
    const overlaps = (a, b) => a.slice(0, Math.min(a.length, b.length)).every((s, i) => s === b[i]);
    S.draft.ops = S.draft.ops.filter((op) => !(op.target === conflict.target && overlaps(op.path, conflict.path)));
  }
  S.published.set(conflict.target, { ...(S.published.get(conflict.target) || {}), value: current.value, revision: current.revision });
  S.conflicts.splice(index, 1);
  // Every conflict of this target answered: the draft's base moves to what is published now.
  if (!S.conflicts.some((c) => c.target === conflict.target)) S.draft.bases[conflict.target] = { revision: current.revision, value: current.value };
  afterChange([conflict.target]);
  if (!S.conflicts.length) { S.panel = ''; publish(S.pendingNote || ''); }
}

async function loadHistory(target = '') {
  const answer = await api(orgPath(`/changesets${target ? `?target=${encodeURIComponent(target)}` : ''}`));
  return answer.changesets || [];
}
async function revert(id) {
  try {
    const answer = await api(orgPath(`/changesets/${encodeURIComponent(id)}/revert`), { method: 'POST', body: {} });
    S.mine.add(answer.changeset.id);
    for (const t of answer.changeset.targets) S.published.set(t.target, { value: t.after, revision: t.revision_after, label: t.label });
    afterChange(answer.changeset.targets.map((t) => t.target));
    notice(T('em_reverted', 'Reverted as a new change'), 'ok');
    return true;
  } catch (error) { notice(error.message, 'error'); return false; }
}

/** Another editor published: take the new value, rebase the view on it, and warn about clashes before Publish. */
async function onPublished(event) {
  const payload = event?.payload || event || {};
  if (!S || S.mine.has(payload.changeset_id)) return;
  if ((payload.destination || 'organization') !== S.draft.destination) return;
  const tracked = (payload.targets || []).filter((t) => S.published.has(t.target));
  for (const t of tracked) S.published.delete(t.target);
  await ensurePublished(tracked.map((t) => t.target));
  const clashes = [];
  for (const t of tracked) {
    const base = S.draft.bases[t.target];
    if (base) clashes.push(...ops.findConflicts(t.target, base.value, S.published.get(t.target)?.value, S.draft.ops).map((c) => ({ ...c, current: S.published.get(t.target) })));
  }
  if (clashes.length) { S.conflicts = clashes; S.panel = 'conflicts'; }
  const labels = (payload.targets || []).map((t) => t.label || t.target).join(', ');
  notice(F('em_other_published', '{by} published {what}', { by: payload.by || T('em_someone', 'Someone'), what: labels }), clashes.length ? 'warn' : 'info');
  afterChange(tracked.map((t) => t.target));
}

// ── Slot editing ─────────────────────────────────────────────────────────────────────────────────────────────────

function slotInfo(entry) { return describe(entry); }
function itemInfo(entry, id) { return (slotInfo(entry).items || []).find((item) => item.id === id) || null; }
/** Whether an item is one the organization added (edited in `added`) rather than built in (edited in `changes`). */
function isAdded(target, id) {
  const value = currentValue(target);
  return Array.isArray(value?.added) && value.added.some((item) => item?.id === id);
}
function itemPath(target, id, prop) { return isAdded(target, id) ? ['added', '@' + id, prop] : ['changes', id, prop]; }
function setItem(target, id, prop, value, coalesce) { return change(target, itemPath(target, id, prop), value, coalesce ? { coalesce } : {}); }

/** Always in the slot's More (⋯) menu: the slot library's `presentation` with `below` the widest a slot gets. */
const IN_MORE_MENU = [{ below: 4000, show: 'overflow' }];
const inMoreMenu = (presentation) => Array.isArray(presentation) && presentation.some((rule) => rule?.show === 'overflow' && rule.below >= 4000);
/** Into the More menu, or back into the row (an added button drops the field; a built-in one keeps it out explicitly). */
function setInMoreMenu(entry, id, inMore) {
  return setItem(entry.target, id, 'presentation', inMore ? IN_MORE_MENU.map((rule) => ({ ...rule })) : isAdded(entry.target, id) ? undefined : []);
}

function setHidden(entry, id, hidden) {
  const target = entry.target;
  if (hidden) return setItem(target, id, 'hidden', true);
  const published = S.published.get(target)?.value;
  const orgHid = isAdded(target, id) ? published?.added?.find?.((i) => i.id === id)?.hidden === true : published?.changes?.[id]?.hidden === true;
  const draftHid = S.draft.ops.some((op) => op.target === target && same(op.path, itemPath(target, id, 'hidden')) && op.value === true);
  // Hidden only by my draft or by this organization: drop that; hidden by the library or code: show it explicitly.
  return setItem(target, id, 'hidden', orgHid || draftHid ? undefined : false);
}

/**
 * Reorders by priority within a group: the midpoint between the new neighbours, renumbering the group when there is no
 * room. `toIndex` counts the slot's other items in order; the button joins the group of the item it lands before (or,
 * at the end, after), since groups are drawn in the style's order and priority only orders inside one.
 */
function moveItem(entry, id, toIndex) {
  const info = slotInfo(entry);
  const items = (info.items || []).filter((item) => item.group !== 'settings');
  const moving = items.find((item) => item.id === id);
  if (!moving) return;
  const rest = items.filter((item) => item.id !== id);
  const index = Math.max(0, Math.min(rest.length, toIndex));
  const anchor = rest[index] || rest[index - 1] || moving;
  const group = anchor.group || moving.group;
  const inGroup = rest.filter((item) => item.group === group);
  const at = rest[index]?.group === group ? inGroup.indexOf(rest[index]) : inGroup.length;
  const pri = (item, i) => Number.isFinite(item?.priority) ? item.priority : (i + 1) * 100;
  const prev = inGroup[at - 1], next = inGroup[at];
  const p = prev ? pri(prev, at - 1) : null, n = next ? pri(next, at) : null;
  let priority = null;
  if (p === null && n === null) priority = 500;
  else if (p === null) priority = n >= 2 ? Math.floor(n / 2) : null;
  else if (n === null) priority = p <= 898 ? Math.min(999, p + 100) : (p < 999 ? p + 1 : null);
  else if (n - p >= 2) priority = Math.floor((p + n) / 2);
  const list = [];
  if (priority === null) {
    const order = [...inGroup.slice(0, at), moving, ...inGroup.slice(at)];
    order.forEach((item, i) => list.push([entry.target, itemPath(entry.target, item.id, 'priority'), Math.min(999, (i + 1) * Math.floor(900 / (order.length + 1)))]));
  } else list.push([entry.target, itemPath(entry.target, id, 'priority'), priority]);
  if (group && moving.group !== group) list.push([entry.target, itemPath(entry.target, id, 'group'), group]);
  changeMany(list);
  const position = rest.indexOf(rest[index]) >= 0 ? index + 1 : rest.length + 1;
  announce(F('em_moved', '{label} moved to position {pos} of {count}', { label: labelOf(moving.label, id), pos: position, count: items.length }));
}
function addItem(entry, copyOf = null) {
  const id = 'org:' + rid('b').slice(2); // the slot library keeps an organization's buttons as org:<id>
  const info = slotInfo(entry);
  const last = (info.items || []).filter((item) => item.group !== 'settings').pop();
  const item = { id, kind: 'button', label: copyOf ? labelOf(copyOf.label) : T('em_new_button', 'New button'), icon: copyOf?.icon || 'fa-circle-plus', group: copyOf?.group || 'actions', priority: Math.min(999, Number.isFinite(last?.priority) ? last.priority + 1 : 900) };
  if (copyOf?.emphasis) item.emphasis = copyOf.emphasis;
  if (copyOf?.action) item.action = copyOf.action;
  change(entry.target, ['added', '@' + id], item).then(() => {
    select(entry.target, id, { open: copyOf ? '' : 'action' });
    announce(F('em_added', '{label} added', { label: item.label }));
  });
  return id;
}
function resetItem(entry, id) {
  if (isAdded(entry.target, id)) return change(entry.target, ['added', '@' + id], undefined).then(() => { S.selected = null; render(); });
  return change(entry.target, ['changes', id], undefined);
}
/** Move to another slot: an added button leaves this slot; a built-in one is hidden here and copied there. */
function moveToSlot(entry, id, toTarget) {
  const item = itemInfo(entry, id);
  if (!item) return;
  const copy = { id: 'org:' + rid('b').slice(2), kind: 'button', label: labelOf(item.label), icon: item.icon, group: 'actions', priority: 900, ...(item.emphasis ? { emphasis: item.emphasis } : {}), ...(item.action ? { action: item.action } : {}) };
  changeMany([
    isAdded(entry.target, id) ? [entry.target, ['added', '@' + id], undefined] : [entry.target, ['changes', id, 'hidden'], true],
    [toTarget, ['added', '@' + copy.id], copy]
  ]);
  S.selected = null;
}

/** Try on a button that starts a flow: its latest version played in preview, in a dialog; nothing is saved. */
async function tryFlow(flowId, label) {
  if (!window.FirstMateFlows?.preview) { notice(T('em_no_flow_player', 'The flow player is not on this page.'), 'warn'); return; }
  let definition;
  try { const answer = await api(`/v1/flows/organizations/${encodeURIComponent(S.orgId)}/flows/${encodeURIComponent(flowId)}?latest=1`); definition = answer.flow?.definition; }
  catch (error) { notice(error.message, 'error'); return; }
  const dialog = document.createElement('dialog');
  dialog.className = 'fm-em-try';
  dialog.setAttribute('data-fmr-ignore', ''); // a tool of edit mode's: edit mode pauses under it
  dialog.innerHTML = `<div class="fm-em-try-head"><strong>${esc(F('em_trying', 'Trying {label}: nothing is saved', { label }))}</strong><button type="button" class="fm-em-ibtn" data-em-try-close aria-label="${esc(T('em_close', 'Close'))}">✕</button></div><div class="fm-em-try-body"></div>`;
  document.documentElement.append(dialog);
  let player = null;
  const close = () => { try { player?.destroy?.(); } catch (_) {} dialog.close(); dialog.remove(); };
  dialog.querySelector('[data-em-try-close]').addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  dialog.showModal();
  player = window.FirstMateFlows.preview(dialog.querySelector('.fm-em-try-body'), { ...(definition || {}), id: flowId });
}
function tryItem(entry, id) {
  const item = itemInfo(entry, id);
  const action = currentValue(entry.target)?.added?.find?.((i) => i.id === id)?.action || item?.action;
  if (action?.type === 'flow') { tryFlow(action.flow_id, labelOf(item?.label, id)); return; }
  if (typeof entry.def.try !== 'function') { notice(T('em_try_unavailable', 'This slot cannot try a button yet.'), 'warn'); return; }
  if (item?.action?.type === 'action' && !window.confirm(F('em_try_action', 'Run {label} now? It does what the button does.', { label: labelOf(item.label) }))) return;
  S.trying = true;
  try { entry.def.try(id); } finally { setTimeout(() => { if (S) S.trying = false; }, 0); }
}

// ── New flow from a button ───────────────────────────────────────────────────────────────────────────────────────

function blankFlow(kind, name) {
  return { name, description: '', icon: kind === 'call' ? 'fa-phone-volume' : 'fa-diagram-project', color: '#2563eb', kind, audience: 'staff', start: 'step_1',
    steps: [{ id: 'step_1', title: T('em_first_step', 'First step'), blocks: [{ id: 'say_1', kind: 'say', label: '', text: '' }], next: null }], outcomes: [], entry: {}, metadata: { created_from: 'edit_mode' } };
}
// The flow editors wait until one opens (docs/architecture/lazy-apps.md): load both; one that cannot load is left out.
function flowEditors() {
  const need = (name) => Promise.resolve(window[name] || window.FirstMateEmbeddableApps?.need?.(name)).catch(() => null);
  return Promise.all([need('FirstMateFlowEditor'), need('FirstMateFlowScriptEditor')]).then(([map, script]) => ({ map, script }));
}
async function createFlowForItem(entry, id, name, starter) {
  const kind = starter === 'call' ? 'call' : 'workflow';
  const editors = await flowEditors();
  // The flow editor's own blank flow when it is on the page (it follows the current schema), else ours.
  const blank = editors.map?.blankFlow?.(kind);
  let definition = blank ? { ...blank, name, metadata: { ...(blank.metadata || {}), created_from: 'edit_mode' } } : blankFlow(kind, name);
  if (starter && starter.startsWith('template:')) {
    const template = (S.templates || []).find((t) => t.id === starter.slice(9));
    if (template?.data?.definition) definition = { ...template.data.definition, name, metadata: { ...(template.data.definition.metadata || {}), template_id: template.id, created_from: 'edit_mode' } };
  }
  const answer = await api(`/v1/flows/organizations/${encodeURIComponent(S.orgId)}/flows`, { method: 'POST', body: { definition } });
  const flow = answer.flow || {};
  const flowId = flow.id || flow.flow_id;
  S.newFlows.add(flowId);
  const target = entry.target;
  changeMany([
    [target, itemPath(target, id, 'action'), { type: 'flow', flow_id: flowId }],
    [target, itemPath(target, id, 'label'), String(name).slice(0, LABEL_MAX)],
    [target, itemPath(target, id, 'icon'), flow.icon || definition.icon]
  ]);
  if (starter === 'describe') window.FirstMateAssistant?.ask?.(F('em_describe_prompt', 'Draft the flow {id}: {text}', { id: flowId, text: S.describeText || name }), { conversation: `flow:${flowId}` });
  const editor = editors.script?.open || editors.map?.open;
  if (editor) { try { editor(flowId, { onClose: () => select(target, id) }); } catch (error) { console.warn('[edit-mode]', error); } }
  return flowId;
}
async function publishFlow(flowId) {
  const base = `/v1/flows/organizations/${encodeURIComponent(S.orgId)}/flows/${encodeURIComponent(flowId)}`;
  const answer = await api(`${base}?latest=1`);
  const flow = answer.flow || {};
  await api(base, { method: 'PUT', body: { definition: flow.definition || flow, publish: true, ...(Number.isFinite(flow.version) ? { expected_version: flow.version } : {}) } });
}
async function flowChoices() {
  if (S.flows) return S.flows;
  try { S.flows = (await api(`/v1/flows/organizations/${encodeURIComponent(S.orgId)}/flows`)).flows || []; } catch (_) { S.flows = []; }
  try { S.templates = (await api('/v1/config-library/read/flow_template')).entries || []; } catch (_) { S.templates = []; }
  return S.flows;
}

// ── Flow presentation ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A flow's description. describe() may answer later (the flow player's is async): the last answer is kept here and
 * read again after every change, so the bar shows what the flow resolves now, draft included.
 */
function flowInfo(entry) {
  let info = S.flowInfo.get(entry.el);
  if (!info) {
    info = { flow_id: entry.target.slice(entry.target.indexOf(':') + 1), flow_kind: '', parameters: [], presentation: {}, ready: false };
    S.flowInfo.set(entry.el, info);
    refreshFlow(entry);
  }
  return info;
}
function refreshFlow(entry) {
  let answer;
  try { answer = entry.def.describe(); } catch (error) { console.warn('[edit-mode] describe failed', entry.target, error); return; }
  Promise.resolve(answer).then((d) => {
    const info = S?.flowInfo.get(entry.el);
    if (!info || !d) return;
    const first = !info.ready;
    Object.assign(info, d, { ready: true });
    if (first && d.flow_kind) ensurePublished([entry.target, `flows:${d.flow_kind}`]).then(() => scheduleLayout());
    scheduleLayout();
  }).catch((error) => console.warn('[edit-mode] describe failed', entry.target, error));
}
function flowFor(d) { return S.flowFor.get(d.flow_id) || `flow:${d.flow_id}`; }
/** The presentation the flow draws now, as it describes it (the player resolves the drafts itself). */
function flowPresentation(d) { return d.presentation || {}; }
/** A flow player redraws from FirstMateEditables.draftFor('flows:<kind>') and ('flow:<id>'); preview(null) asks it to now. */
function previewFlow(entry) {
  try { entry.def.preview(null); } catch (error) { console.warn('[edit-mode] flow preview', error); }
  setTimeout(() => { if (S) refreshFlow(entry); }, 0);
}
/** A presentation override is `{ id, params, surfaces? }` (flows.md): the style is `id`, the rest are `params`. */
const presentationPath = (key) => (key === 'style' ? ['id'] : ['params', key]);
function setPresentation(entry, key, value) {
  const d = flowInfo(entry);
  return change(flowFor(d), presentationPath(key), value, { coalesce: `pres:${key}` });
}
function resetPresentation(entry) {
  const d = flowInfo(entry);
  const target = flowFor(d);
  const keys = Object.keys(currentValue(target) || {});
  if (keys.length) changeMany(keys.map((key) => [target, [key], undefined]));
}
/** Where the values come from now, for the bar's "from All workflows". */
function presentationSource(d) {
  const has = (target) => Object.keys(currentValue(target) || {}).length > 0;
  if (has(`flow:${d.flow_id}`)) return T('em_from_this_flow', 'this flow');
  if (d.flow_kind && has(`flows:${d.flow_kind}`)) return d.flow_kind === 'call' ? T('em_from_all_calls', 'All call scripts') : T('em_from_all_workflows', 'All workflows');
  return T('em_from_style', 'the style');
}
const HOT_DIR = 'libraries/hot-edits/';
function hotEditing(d) {
  const id = d.hot_edit_id || d.flow_id;
  const file = HOT_DIR + String(id).replace(/[^A-Za-z0-9._-]/g, '_') + '.json';
  let sha = '';
  try { sha = window.FirstMateLiveAssets?.files?.()?.[file] || ''; } catch (_) {}
  if (!sha) return false;
  const cached = S.hot.get(file);
  if (cached?.sha === sha) return cached.working;
  S.hot.set(file, { sha, working: false });
  fetch('/' + file + '?hot=' + sha.slice(0, 12), { cache: 'no-store', credentials: 'same-origin' }).then((r) => r.ok ? r.json() : null).then((signal) => {
    if (!S) return;
    S.hot.set(file, { sha, working: !!signal && signal.state === 'working' && Date.now() - Date.parse(signal.at || 0) < 15 * 60 * 1000 });
    render();
  }).catch(() => {});
  return false;
}

// ── The overlay layer ────────────────────────────────────────────────────────────────────────────────────────────

function loadCss() {
  if (document.querySelector('link[data-fm-edit-mode]')) return;
  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = `/libraries/edit-mode/edit-mode.css?v=${VERSION}`; css.setAttribute('data-fm-edit-mode', '');
  document.head.append(css);
}
function buildLayer() {
  const layer = document.createElement('div');
  layer.className = 'fm-em';
  layer.setAttribute('data-fmr-ignore', '');
  layer.setAttribute('popover', 'manual');
  layer.innerHTML = `<div class="fm-em-outlines" aria-hidden="true"></div><div class="fm-em-bars"></div><div class="fm-em-popup" role="dialog" hidden></div>
    <div class="fm-em-drag" hidden aria-hidden="true"><div class="fm-em-ghost"></div><div class="fm-em-insert"></div></div>
    <div class="fm-em-bar" role="toolbar"></div><div class="fm-em-live" aria-live="polite"></div>`;
  document.documentElement.append(layer);
  try { layer.showPopover(); } catch (_) { layer.classList.add('fm-em-nopopover'); }
  S.layer = layer;
  S.outlines = layer.querySelector('.fm-em-outlines');
  S.bars = layer.querySelector('.fm-em-bars');
  S.popup = layer.querySelector('.fm-em-popup');
  S.bar = layer.querySelector('.fm-em-bar');
  S.live = layer.querySelector('.fm-em-live');
  S.dragEl = layer.querySelector('.fm-em-drag');
  layer.addEventListener('keydown', onLayerKey);
}
function raise() {
  if (!S?.layer?.isConnected) return;
  try { S.layer.hidePopover(); S.layer.showPopover(); } catch (_) {}
}
function announce(text) {
  if (!S) return;
  S.live.textContent = '';
  setTimeout(() => { if (S) S.live.textContent = text; }, 30);
}
function notice(text, tone = 'info') {
  if (!S) return;
  S.notice = { text, tone, at: Date.now() };
  clearTimeout(S.noticeTimer);
  S.noticeTimer = setTimeout(() => { if (S && S.notice?.text === text) { S.notice = null; render(); } }, tone === 'error' ? 9000 : 5000);
  render();
}

let layoutFrame = 0;
function scheduleLayout() { editablesCache = null; if (!layoutFrame) layoutFrame = requestAnimationFrame(() => { layoutFrame = 0; layout(); }); }

/** Outlines, chips, ghost +, change dots, the popup and the flow parameter bars, measured from the page. */
function layout() {
  if (!S) return;
  const phone = isPhone();
  S.layer.classList.toggle('fm-em-phone', phone);
  if (S.lastPhone !== phone) { S.lastPhone = phone; if (S.bar) render(); } // the bar is a handle on a phone, a row elsewhere
  S.layer.classList.toggle('fm-em-previewing', !!S.preview);
  S.layer.classList.toggle('fm-em-paused', !!S.paused);
  for (const win of [window, ...S.installed.keys()]) { try { win.document.documentElement.classList.toggle('fm-em-editing', !S.preview && !S.paused); } catch (_) {} }
  if (S.preview || S.paused) { S.outlines.innerHTML = ''; S.outlines.__html = ''; S.bars.innerHTML = ''; S.popup.hidden = true; return; }
  S.lastLayoutAt = performance.now();
  applyAccent();
  const parts = [];
  const list = editables();
  S.covered = new Set();
  for (const entry of list) {
    if (entry.kind !== 'slot') continue;
    if (!entry.el.getClientRects().length) continue;
    const r = rectOf(entry.el, entry.offset);
    const info = slotInfo(entry);
    const hovered = S.hover?.target === entry.target || S.selected?.target === entry.target || (S.hoverGrace?.target === entry.target && performance.now() < S.hoverGrace.until);
    const dropTarget = S.drag?.lifted && S.drag.dropTargets.includes(entry.target);
    const label = labelOf(entry.label, info.slot_id || entry.target);
    // Only what the page shows: a slot under a modal (or its backdrop) draws nothing; the topmost surface's slots do.
    const inView = itemEls(entry).map((el) => ({ el, r: rectOf(el, entry.offset) })).filter(({ r: ir }) => (ir.width || ir.height)
      && ir.left + ir.width / 2 >= 0 && ir.top + ir.height / 2 >= 0 && ir.left + ir.width / 2 < window.innerWidth && ir.top + ir.height / 2 < window.innerHeight);
    const shown = inView.filter(({ el, r: ir }) => onTop(entry, el, ir.left + ir.width / 2, ir.top + ir.height / 2));
    if (!shown.length) {
      if (inView.length) { S.covered.add(entry.target); continue; } // its buttons are under something
      if (itemEls(entry).some((el) => el.getClientRects().length)) continue; // scrolled out of view
      // An empty slot: one compact, labelled drop zone at the end the slot fills from, not a big empty box.
      if (info.locked) continue;
      const style = getComputedStyle(entry.el);
      const fromEnd = /end|right/.test(style.justifyContent) || style.flexDirection === 'row-reverse' || style.direction === 'rtl';
      const x = fromEnd ? r.right : r.left, y = r.top + r.height / 2;
      if (!onTop(entry, entry.el.parentElement || entry.el, Math.min(window.innerWidth - 1, Math.max(0, fromEnd ? x - 4 : x + 4)), y)) { S.covered.add(entry.target); continue; }
      parts.push(`<button type="button" class="fm-em-empty${hovered ? ' fm-em-hot' : ''}${dropTarget ? ' fm-em-drop' : ''}" data-em-add="${esc(entry.target)}" style="${fromEnd ? `right:${Math.max(0, document.documentElement.clientWidth - r.right)}px` : `left:${r.left}px`};top:${y - 12}px" aria-label="${esc(F('em_add_to', 'Add a button to {slot}', { slot: label }))}" title="${esc(F('em_empty_slot', '{slot}: empty. Add a button, or drop one here.', { slot: label }))}"><i class="fas fa-plus" aria-hidden="true"></i><span>${esc(label)}</span></button>`);
      continue;
    }
    parts.push(`<div class="fm-em-slot${hovered ? ' fm-em-hot' : ''}${dropTarget ? ' fm-em-drop' : ''}${info.locked ? ' fm-em-locked' : ''}" style="left:${r.left - 3}px;top:${r.top - 3}px;width:${r.width + 6}px;height:${r.height + 6}px"></div>`);
    if (hovered || phone) {
      parts.push(`<button type="button" class="fm-em-chip" data-em-slot="${esc(entry.target)}" style="left:${r.left - 3}px;top:${Math.max(0, r.top - 21)}px">${esc(label)}${info.locked ? ` · ${esc(T('em_locked', 'built in'))}` : ''}</button>`);
      if (!info.locked) {
        // At the slot's end: just after its last button (a row's box is often wider than its buttons), centred on it.
        const vertical = info.layout === 'menu';
        const end = shown[shown.length - 1].r;
        const size = phone ? 28 : 22;
        const gx = vertical ? end.left + end.width / 2 - size / 2 : end.right + 6, gy = vertical ? end.bottom + 4 : end.top + end.height / 2 - size / 2;
        parts.push(`<button type="button" class="fm-em-add" data-em-add="${esc(entry.target)}" style="left:${Math.round(gx)}px;top:${Math.round(gy)}px" aria-label="${esc(F('em_add_to', 'Add a button to {slot}', { slot: label }))}" title="${esc(T('em_add', 'Add a button'))}"><i class="fas fa-plus" aria-hidden="true"></i></button>`);
      }
    }
    for (const { el, r: ir } of shown) {
      const id = itemIdOf(el);
      const isHover = S.hover?.target === entry.target && S.hover?.id === id;
      const isSel = S.selected?.target === entry.target && S.selected?.id === id;
      if (isHover || isSel) parts.push(`<div class="fm-em-item${isHover ? ' fm-em-hover' : ''}${isSel ? ' fm-em-sel' : ''}" style="left:${ir.left - 2}px;top:${ir.top - 2}px;width:${ir.width + 4}px;height:${ir.height + 4}px"></div>`);
    }
  }
  // Rewritten only when it changes: a re-measure between pointerdown and click must not replace the + under the pointer.
  const outlineHtml = parts.join('');
  if (S.outlines.__html !== outlineHtml) { S.outlines.__html = outlineHtml; S.outlines.innerHTML = outlineHtml; }
  placeHandle();
  layoutBars(list);
  layoutPopup();
}

function layoutBars(list) {
  const flows = list.filter((entry) => entry.kind === 'flow');
  const seen = new Set();
  for (const entry of flows) {
    const surface = entry.el.matches('[data-fm-flow-surface]') ? entry.el : entry.el.querySelector('[data-fm-flow-surface]') || entry.el;
    const r = rectOf(surface, entry.offset);
    if (!r.width || !r.height) continue;
    seen.add(entry.target);
    let bar = S.bars.querySelector(`[data-em-flow="${CSS.escape(entry.target)}"]`);
    const d = flowInfo(entry);
    if (!d.ready) continue;
    const narrow = r.width < NARROW_PX || isPhone();
    const signature = JSON.stringify([d.parameters, d.flow_kind, narrow, S.openSheet === entry.target, S.moreOpen?.startsWith(entry.target + '|') ? S.moreOpen : '', flowPresentation(d), flowFor(d), currentValue(flowFor(d)), hotEditing(d), S.draft.destination]);
    if (!bar) { bar = document.createElement('div'); bar.className = 'fm-em-flowbar'; bar.setAttribute('data-em-flow', entry.target); bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', T('em_flow_bar', 'Flow presentation')); S.bars.append(bar); }
    if (bar.dataset.sig !== signature) {
      // A redraw keeps the focused control focused, so arrow keys keep stepping through the styles.
      const focused = bar.contains(document.activeElement) ? [...document.activeElement.attributes].filter((a) => a.name.startsWith('data-em-')).map((a) => a.value ? `[${a.name}="${CSS.escape(a.value)}"]` : `[${a.name}]`).join('') : '';
      // A size box being typed in keeps its text: a save of the box beside it redraws the bar meanwhile.
      const typing = document.activeElement?.matches?.('[data-em-size-part]') && bar.contains(document.activeElement) ? document.activeElement : null;
      const typed = typing && { value: typing.value, start: typing.selectionStart, end: typing.selectionEnd };
      bar.dataset.sig = signature; bar.innerHTML = flowBarHtml(entry, d, narrow);
      const again = focused ? bar.querySelector(focused) : null;
      again?.focus();
      if (typed && again?.matches('[data-em-size-part]') && again.value !== typed.value) { again.value = typed.value; again.setAttribute('data-em-dirty', ''); try { again.setSelectionRange(typed.start, typed.end); } catch (_) {} }
    }
    bar._entry = entry;
    // A floating pill centred on the surface: 8 px above its top edge when there is room, else 8 px inside it, over the
    // header's middle. As wide as its controls, never past the window.
    const H = 36, GAP = 8;
    const outside = r.top - H - GAP >= 4;
    bar.classList.toggle('fm-em-narrow', narrow);
    bar.classList.toggle('fm-em-inside', !outside);
    bar.style.width = 'auto'; bar.style.maxWidth = `${window.innerWidth - 8}px`; bar.style.minWidth = '';
    // On a phone the pill (and its sheet, which opens from the bottom) sits just above the edit bar, clear of the title.
    const dock = isPhone() && S.bar.offsetHeight ? S.bar.getBoundingClientRect() : null;
    bar.classList.toggle('fm-em-docked', !!dock);
    bar.style.top = `${Math.round(dock ? dock.top - H - GAP : outside ? r.top - H - GAP : Math.max(4, r.top) + GAP)}px`;
    const centre = dock ? dock.left + dock.width / 2 : r.left + r.width / 2;
    bar.style.left = `${Math.round(Math.max(4, Math.min(centre - bar.offsetWidth / 2, window.innerWidth - bar.offsetWidth - 4)))}px`;
    placeMenu(bar);
  }
  for (const bar of [...S.bars.children]) if (!seen.has(bar.getAttribute('data-em-flow'))) bar.remove();
  S.layer.classList.toggle('fm-em-flowsheet-open', !!S.openSheet && seen.has(S.openSheet));
}

/** Whether a control of the page (any same-origin frame) is at (x, y) in top-page pixels. Edit mode's layer is not the page. */
const CONTROL = 'button, a[href], input, select, textarea, label, summary, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [onclick], [tabindex]:not([tabindex="-1"])';
function controlAt(x, y) {
  let doc = document, px = x, py = y;
  for (let depth = 0; depth < 4; depth += 1) {
    let hit = null;
    try { hit = doc.elementsFromPoint(px, py).find((node) => !S.layer.contains(node)) || null; } catch (_) { return false; }
    if (!hit) return false;
    if (hit.tagName === 'IFRAME') {
      let inner = null; try { inner = hit.contentDocument; } catch (_) {}
      if (!inner) return true; // an opaque frame: treat as content to keep clear of
      const r = hit.getBoundingClientRect();
      doc = inner; px -= r.left + (hit.clientLeft || 0); py -= r.top + (hit.clientTop || 0);
      continue;
    }
    return !!hit.closest(CONTROL) || getComputedStyle(hit).cursor === 'pointer';
  }
  return false;
}
/**
 * The phone handle sits on the right edge where none of the page's controls is under it: where it is now when that is
 * still clear, else the nearest clear place from about two thirds down (a full-width card or a footer button is never
 * covered). Nothing clear: it keeps its place.
 */
function placeHandle() {
  if (!S.bar.classList.contains('fm-em-handlebar') || !S.layer.classList.contains('fm-em-phone')) { S.bar.style.top = ''; return; }
  const h = S.bar.offsetHeight || 48, w = S.bar.offsetWidth || 40, vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const clear = (top) => [[0.5, 0.5], [0.15, 0.15], [0.15, 0.85], [0.85, 0.15], [0.85, 0.85], [0.5, 0.05], [0.5, 0.95]].every(([fx, fy]) => !controlAt(vw - w + w * fx, top + h * fy));
  const now = S.bar.getBoundingClientRect().top;
  if (S.handleTop != null && Math.abs(now - S.handleTop) < 2 && clear(S.handleTop)) return;
  const start = Math.round(vh * 0.62), step = 12, min = 56, max = vh - h - 72;
  for (let i = 0; i < 60; i += 1) {
    for (const top of [start + i * step, start - i * step]) {
      if (top < min || top > max || !clear(top)) continue;
      S.handleTop = top; S.bar.style.top = `${top}px`; return;
    }
  }
}
/** An open group menu sits directly under its trigger, left-aligned with it, and inside the window. */
function placeMenu(bar) {
  const menu = bar.querySelector('.fm-em-more');
  const trigger = menu && bar.querySelector(`[data-em-more="${CSS.escape(menu.getAttribute('data-em-menu-of'))}"]`);
  if (!menu || !trigger) return;
  const b = bar.getBoundingClientRect(), t = trigger.getBoundingClientRect();
  menu.style.maxWidth = `${window.innerWidth - 8}px`;
  const width = menu.offsetWidth, height = menu.offsetHeight;
  const left = Math.max(4, Math.min(t.left, window.innerWidth - width - 4));
  const below = t.bottom + 6, above = t.top - 6 - height;
  const top = below + height <= window.innerHeight - 4 || above < 4 ? below : above;
  menu.style.left = `${Math.round(left - b.left - bar.clientLeft)}px`; // from inside the bar's border
  menu.style.top = `${Math.round(top - b.top - bar.clientTop)}px`;
  menu.style.maxHeight = `${Math.max(120, window.innerHeight - top - 8)}px`;
}
function paramControl(param, value, disabled) {
  const key = esc(param.key), label = esc(labelOf(param.label, param.key));
  const dis = disabled ? ' disabled' : '';
  if (param.type === 'choice' && (param.options || []).length === 1) {
    // One choice (a host that plays only its own style): named, not a picker that changes nothing.
    return `<span class="fm-em-field fm-em-fixed"><span class="fm-em-flabel">${label}</span><span class="fm-em-fixedval" data-em-param="${key}">${esc(labelOf(param.options[0].label, param.options[0].value))}</span></span>`;
  }
  if (param.type === 'choice' && (param.options || []).length <= SEGMENTED_MAX) {
    // A small fixed set: every option in view, one click (one segmented look everywhere).
    const presetTip = esc(T('em_preset_sets_all', 'Sets every step and window control to this preset'));
    const buttons = (param.options || []).map((o) => {
      const on = String(o.value) === String(value);
      const data = param.sets ? `data-em-preset="${esc(o.value)}" title="${presetTip}"` : `data-em-param="${key}" data-em-value="${esc(JSON.stringify(o.value))}"`;
      return `<button type="button" class="fm-em-seg${on ? ' fm-em-on' : ''}" role="radio" aria-checked="${on}" ${data}${dis}>${esc(labelOf(o.label, o.value))}</button>`;
    }).join('');
    const edited = param.edited ? `<span class="fm-em-edited" title="${esc(T('em_preset_edited_tip', 'Some controls differ from this preset. Pick it again to set them all back.'))}">${esc(T('em_preset_edited', 'edited'))}</span>` : '';
    return `<span class="fm-em-field" role="radiogroup" aria-label="${label}"><span class="fm-em-flabel">${label}</span><span class="fm-em-segs">${buttons}${edited}</span></span>`;
  }
  if (param.type === 'choice') {
    const options = (param.options || []).map((o) => `<option value="${esc(o.value)}"${String(o.value) === String(value) ? ' selected' : ''}>${esc(labelOf(o.label, o.value))}</option>`).join('');
    return `<label class="fm-em-field"><span class="fm-em-flabel">${label}</span><select data-em-param="${key}" data-em-type="choice"${dis}>${options}</select></label>`;
  }
  if (param.type === 'size') return sizeControl(param, value, dis, key, label);
  if (param.type === 'boolean') return `<label class="fm-em-field"><input type="checkbox" data-em-param="${key}" data-em-type="boolean"${value ? ' checked' : ''}${dis}><span>${label}</span></label>`;
  if (param.type === 'number') return `<label class="fm-em-field"><span class="fm-em-flabel">${label}</span><input type="number" data-em-param="${key}" data-em-type="number" value="${esc(value ?? '')}"${Number.isFinite(param.min) ? ` min="${param.min}"` : ''}${Number.isFinite(param.max) ? ` max="${param.max}"` : ''}${dis}></label>`;
  if (param.type === 'color') return `<label class="fm-em-field"><span class="fm-em-flabel">${label}</span><input type="color" data-em-param="${key}" data-em-type="color" value="${esc(/^#[0-9a-f]{6}$/i.test(String(value)) ? value : '#2563eb')}"${dis}></label>`;
  return '';
}
/**
 * The bar's parameters by what they change: the steps (markers, list, status, "Step x of y", moving between them) and
 * the window (frame, header, footer, size). Style and preset stay in the bar; anything a style declares that is in
 * neither group goes in More. Each group is one named menu, so no single control looks special outside it.
 */
const SEGMENTED_MAX = 8;
const PARAM_GROUPS = [
  { id: 'steps', icon: 'fa-list-ol', label: ['em_group_steps', 'Steps'], match: /step|list|marker|status|eyebrow|navigation|progress|back/ },
  { id: 'window', icon: 'fa-window-maximize', label: ['em_group_window', 'Window'], match: /frame|window|head|foot|size|width|density/ }
];
const INLINE_KEYS = ['style', 'preset'];
/** A parameter's group: the one it declares (`group`), else what its key names, so whatever a style adds lands in place. */
const groupOf = (p) => (PARAM_GROUPS.some((g) => g.id === p.group) ? p.group : (PARAM_GROUPS.find((g) => g.match.test(p.key))?.id || 'more'));
function paramGroups(params) {
  const inline = params.filter((p) => INLINE_KEYS.includes(p.key) && !(p.key === 'style' && (p.options || []).length <= 1));
  const rest = params.filter((p) => !INLINE_KEYS.includes(p.key));
  const groups = [...PARAM_GROUPS, { id: 'more', icon: 'fa-ellipsis', label: ['em_group_more', 'More'] }]
    .map((g) => ({ ...g, params: rest.filter((p) => groupOf(p) === g.id) })).filter((g) => g.params.length);
  return { inline, groups };
}
/**
 * Every control shows a concrete value: the flow's own, or the one its preset gives. The preset is not one more value
 * of each control: picking one (again, to go back to it) sets them all (applyPreset).
 */
/**
 * A `size` parameter (GP-332): its options, or Custom: a width and height in px or % of the window, and under Min and
 * max the limits it keeps to. Each box saves on change; a bare number is pixels.
 */
const SIZE_FIELDS = [['width', 'em_size_width', 'Width'], ['height', 'em_size_height', 'Height']];
const SIZE_LIMITS = [['min_width', 'em_size_min_width', 'Min width'], ['max_width', 'em_size_max_width', 'Max width'], ['min_height', 'em_size_min_height', 'Min height'], ['max_height', 'em_size_max_height', 'Max height']];
const SIZE_LENGTH = /^(\d{1,4}(?:\.\d{1,2})?)(px|%)$/;
function sizeLength(raw) {
  const text = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!text) return '';
  const value = /^\d+(\.\d+)?$/.test(text) ? `${text}px` : text;
  const m = SIZE_LENGTH.exec(value);
  return m && (m[2] === '%' ? m[1] >= 5 && m[1] <= 100 : m[1] >= 120 && m[1] <= 4000) ? value : null;
}
function sizeControl(param, value, dis, key, label) {
  const custom = value && typeof value === 'object' ? value : null;
  const segs = (param.options || []).filter((o) => o.value !== 'preset').map((o) => {
    const on = !custom && String(o.value) === String(value);
    return `<button type="button" class="fm-em-seg${on ? ' fm-em-on' : ''}" role="radio" aria-checked="${on}" data-em-param="${key}" data-em-value="${esc(JSON.stringify(o.value))}"${dis}>${esc(labelOf(o.label, o.value))}</button>`;
  }).join('') + `<button type="button" class="fm-em-seg${custom ? ' fm-em-on' : ''}" role="radio" aria-checked="${!!custom}" data-em-size-custom="${key}"${dis}>${esc(T('em_size_custom', 'Custom'))}</button>`;
  const tip = esc(T('em_size_tip', 'Pixels (960px) or a percentage of the window (80%)'));
  const box = ([part, k, english]) => `<label class="fm-em-size-box"><span>${esc(T(k, english))}</span><input type="text" inputmode="decimal" spellcheck="false" data-em-param="${key}" data-em-type="size" data-em-size-part="${part}" value="${esc(custom?.[part] || '')}" placeholder="${esc(T('em_size_auto', 'auto'))}" title="${tip}"${dis}></label>`;
  const limited = SIZE_LIMITS.some(([part]) => custom?.[part]);
  const more = custom ? `<span class="fm-em-size-custom">${SIZE_FIELDS.map(box).join('')}<details class="fm-em-size-adv"${S.sizeAdvanced || limited ? ' open' : ''}><summary data-em-size-adv>${esc(T('em_size_limits', 'Min and max'))}</summary><span class="fm-em-size-grid">${SIZE_LIMITS.map(box).join('')}</span></details></span>` : '';
  return `<span class="fm-em-field" role="radiogroup" aria-label="${label}"><span class="fm-em-flabel">${label}</span><span class="fm-em-size" data-em-size="${key}"><span class="fm-em-segs">${segs}</span>${more}</span></span>`;
}
/** Custom from a chosen size: its width ("wide_1180" is 1180px), so the window does not jump. */
function startCustomSize(entry, key) {
  const current = presetView(flowInfo(entry)).resolved(key);
  const width = /(\d{3,4})/.exec(String(current || ''))?.[1] || '1080';
  setPresentation(entry, key, { width: `${width}px` });
}
function saveCustomSize(entry, control) {
  const field = control.closest('[data-em-size]');
  const next = {};
  for (const input of field.querySelectorAll('[data-em-size-part]')) {
    const length = sizeLength(input.value);
    if (length === null) { input.setAttribute('aria-invalid', 'true'); notice(T('em_size_invalid', 'Type pixels from 120 to 4000 (960px) or a percentage from 5 to 100 (80%).'), 'error'); return; }
    input.removeAttribute('aria-invalid');
    if (length) next[input.getAttribute('data-em-size-part')] = length;
  }
  setPresentation(entry, field.getAttribute('data-em-size'), Object.keys(next).length ? next : 'preset');
}
function presetView(d) {
  const presets = d.presets && typeof d.presets === 'object' ? d.presets : null;
  const raw = flowPresentation(d);
  const presetId = presets ? (presets[raw.preset] ? raw.preset : Object.keys(presets)[0]) : '';
  const values = presets ? presets[presetId] || {} : {};
  const own = (key) => raw[key] !== undefined && raw[key] !== null && raw[key] !== 'preset';
  // The player's own concrete values when it gives them (`describe().resolved`), else worked out the same way.
  const resolved = (key) => (d.resolved && typeof d.resolved === 'object' && key in d.resolved ? d.resolved[key] : presets && !own(key) && key in values ? values[key] : raw[key]);
  const edited = !!presets && Object.keys(values).some((key) => own(key) && String(raw[key]) !== String(values[key]));
  const shape = (p) => {
    if (!presets) return p;
    if (p.key === 'preset') return { ...p, sets: true, edited };
    return p.type === 'choice' || p.type === 'size' ? { ...p, options: (p.options || []).filter((o) => o.value !== 'preset') } : p;
  };
  return { presets, presetId, resolved, shape };
}
/** Picking a preset: the preset, and this flow's own value of everything it sets dropped, so each follows it again
 *  (what is stored means what it always meant; a flow nobody edited stores nothing). */
/** This flow's own values in one group (Steps, Window): what that group's "Reset to preset" drops. */
function groupOwnKeys(entry, groupId) {
  const d = flowInfo(entry);
  const own = currentValue(flowFor(d))?.params || {};
  return (d.parameters || []).filter((p) => !INLINE_KEYS.includes(p.key) && groupOf(p) === groupId && p.key in own).map((p) => p.key);
}
function resetGroup(entry, groupId) {
  const d = flowInfo(entry);
  const keys = groupOwnKeys(entry, groupId);
  if (keys.length) changeMany(keys.map((key) => [flowFor(d), presentationPath(key), undefined]));
}
function groupResetHtml(entry, g, hot) {
  const none = !groupOwnKeys(entry, g.id).length;
  return `<button type="button" class="fm-em-groupreset" data-em-group-reset="${esc(g.id)}"${none || hot ? ' disabled' : ''} title="${esc(F('em_group_reset_tip', 'Set {group} back to the current preset', { group: labelOf(g.label) }))}"><i class="fas fa-rotate-left" aria-hidden="true"></i> ${esc(T('em_reset_to_preset', 'Reset to preset'))}</button>`;
}
function applyPreset(entry, presetId) {
  const d = flowInfo(entry);
  const target = flowFor(d);
  const keys = Object.keys(d.presets?.[presetId] || {});
  const own = currentValue(target)?.params || {};
  changeMany([[target, presentationPath('preset'), presetId], ...keys.filter((key) => key in own).map((key) => [target, presentationPath(key), undefined])]);
  announce(F('em_preset_applied', '{preset}: every control set from the preset', { preset: presetId }));
}
function flowBarHtml(entry, d, narrow) {
  const presentation = flowPresentation(d);
  const params = d.parameters || [];
  const hot = hotEditing(d);
  const forValue = flowFor(d);
  const forOptions = [[`flow:${d.flow_id}`, T('em_for_this_flow', 'This flow')], [`flows:${d.flow_kind}`, d.flow_kind === 'call' ? T('em_for_all_calls', 'All call scripts') : T('em_for_all_workflows', 'All workflows')]];
  const { inline, groups } = paramGroups(params);
  const view = presetView(d);
  const controls = (list) => list.map((p) => paramControl(view.shape(p), p.key === 'preset' && view.presets ? view.presetId : view.resolved(p.key), hot)).join('');
  const from = F('em_from', 'from {source}', { source: presentationSource(d) });
  const resetTip = `${T('em_reset_presentation', 'Back to what this flow would have without its own change')} (${from})`;
  const editTip = d.editable?.flow === false ? T('em_view_flow', 'View flow ↗') : T('em_edit_flow', 'Edit flow ↗');
  const tail = `<span class="fm-em-sep" aria-hidden="true"></span><label class="fm-em-field"><span class="fm-em-flabel">${esc(T('em_for', 'For'))}</span><select data-em-for${hot ? ' disabled' : ''} title="${esc(from)}">${forOptions.map(([v, l]) => `<option value="${esc(v)}"${v === forValue ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
    <button type="button" class="fm-em-ibtn" data-em-reset${hot ? ' disabled' : ''} title="${esc(resetTip)}" aria-label="${esc(resetTip)}"><i class="fas fa-rotate-left" aria-hidden="true"></i></button>
    <button type="button" class="fm-em-ibtn" data-em-edit-flow title="${esc(editTip)}" aria-label="${esc(editTip)}"><i class="fas ${d.editable?.flow === false ? 'fa-eye' : 'fa-pen-to-square'}" aria-hidden="true"></i></button>`;
  const hotLine = hot ? `<span class="fm-em-hot-edit"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${esc(T('em_agent_changing', 'An agent is changing this'))}</span>` : '';
  const badge = `<span class="fm-em-flowtag" aria-hidden="true"><i class="fas fa-wand-magic-sparkles"></i></span>`;
  if (narrow && S.openSheet !== entry.target) {
    if (isPhone()) return '';
    return `${badge}<button type="button" class="fm-em-chipbtn" data-em-sheet>${esc(T('em_style', 'Style'))} ▾</button>${hotLine}`;
  }
  if (narrow) {
    // The phone sheet: the same groups, each under its heading.
    const sections = groups.map((g) => `<div class="fm-em-sheet-group"><i class="fas ${g.icon}" aria-hidden="true"></i> ${esc(labelOf(g.label))}</div>${controls(g.params)}${view.presets ? groupResetHtml(entry, g, hot) : ''}`).join('');
    return `<div class="fm-em-flowsheet"><div class="fm-em-sheet-head"><strong>${esc(T('em_presentation', 'Presentation'))}</strong><button type="button" class="fm-em-ibtn" data-em-sheet aria-label="${esc(T('em_close', 'Close'))}">✕</button></div>${hotLine}${controls(inline)}${sections}${tail}</div>`;
  }
  const openId = S.moreOpen?.startsWith(entry.target + '|') ? S.moreOpen.slice(entry.target.length + 1) : '';
  const menus = groups.map((g) => {
    const open = openId === g.id;
    return `<button type="button" class="fm-em-ibtn fm-em-menubtn${open ? ' fm-em-on' : ''}" data-em-more="${g.id}" aria-haspopup="true" aria-expanded="${open}"><i class="fas ${g.icon}" aria-hidden="true"></i><span>${esc(labelOf(g.label))}</span><i class="fas fa-chevron-down fm-em-caret" aria-hidden="true"></i></button>`;
  }).join('');
  const openGroup = groups.find((g) => g.id === openId);
  const panel = openGroup ? `<div class="fm-em-more" role="group" aria-label="${esc(labelOf(openGroup.label))}" data-em-menu-of="${openGroup.id}">${controls(openGroup.params)}${view.presets ? groupResetHtml(entry, openGroup, hot) : ''}</div>` : '';
  return `${badge}${controls(inline)}${menus}${panel}${tail}${hotLine}`;
}

function onBarEvent(event) {
  const bar = event.target.closest?.('.fm-em-flowbar');
  if (!bar || !S) return;
  const entry = bar._entry;
  const d = flowInfo(entry);
  if (event.type === 'click' && event.target.closest('[data-em-size-adv]')) { S.sizeAdvanced = !event.target.closest('details')?.open; return; }
  const control = event.target.closest('[data-em-group-reset],[data-em-preset],[data-em-param],[data-em-for],[data-em-reset],[data-em-edit-flow],[data-em-more],[data-em-sheet],[data-em-size-custom]');
  if (!control) return;
  if (event.type === 'click') {
    if (control.hasAttribute('data-em-sheet')) { S.openSheet = S.openSheet === entry.target ? '' : entry.target; scheduleLayout(); return; }
    if (control.hasAttribute('data-em-more')) { const key = `${entry.target}|${control.getAttribute('data-em-more')}`; S.moreOpen = S.moreOpen === key ? '' : key; scheduleLayout(); return; }
    if (control.hasAttribute('data-em-size-custom')) { startCustomSize(entry, control.getAttribute('data-em-size-custom')); return; }
    if (control.hasAttribute('data-em-reset')) { resetPresentation(entry); return; }
    if (control.hasAttribute('data-em-edit-flow')) { openFlowEditor(d); return; }
    if (control.hasAttribute('data-em-group-reset')) { resetGroup(entry, control.getAttribute('data-em-group-reset')); return; }
    if (control.hasAttribute('data-em-preset')) { applyPreset(entry, control.getAttribute('data-em-preset')); return; }
    if (control.hasAttribute('data-em-value')) { setPresentation(entry, control.getAttribute('data-em-param'), JSON.parse(control.getAttribute('data-em-value'))); return; }
  }
  if (event.type === 'change' || event.type === 'input') {
    if (control.hasAttribute('data-em-for')) { S.flowFor.set(d.flow_id, control.value); scheduleLayout(); return; }
    const key = control.getAttribute('data-em-param'), type = control.getAttribute('data-em-type');
    if (!key || !type) return;
    if (type === 'size') { if (event.type === 'change') saveCustomSize(entry, control); return; }
    if (type === 'boolean') setPresentation(entry, key, !!control.checked);
    else if (type === 'number') { const n = Number(control.value); if (Number.isFinite(n)) setPresentation(entry, key, n); }
    else if (type === 'choice') { const p = (d.parameters || []).find((x) => x.key === key); const o = (p?.options || []).find((x) => String(x.value) === control.value); setPresentation(entry, key, o ? o.value : control.value); }
    else setPresentation(entry, key, control.value);
  }
}
function onBarKey(event) {
  // A size box saves on Enter (also after a redraw put its text back, when the browser would send no change).
  if (event.key === 'Enter' && event.target.matches?.('.fm-em-flowbar [data-em-size-part]')) { event.preventDefault(); const bar = event.target.closest('.fm-em-flowbar'); if (bar?._entry) saveCustomSize(bar._entry, event.target); return; }
  // Arrow keys on a focused choice step through it (styles: a second per style), segmented or a dropdown.
  const seg = event.target.closest?.('.fm-em-flowbar .fm-em-seg');
  if (seg && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault();
    const all = [...seg.parentElement.querySelectorAll('.fm-em-seg')];
    const next = all[all.indexOf(seg) + (event.key === 'ArrowRight' ? 1 : -1)];
    if (!next) return;
    const attrs = [...next.attributes].filter((a) => a.name.startsWith('data-em-')).map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
    next.click();
    // The bar redraws; focus follows the choice made.
    requestAnimationFrame(() => requestAnimationFrame(() => S?.bars.querySelector(`.fm-em-seg${attrs}`)?.focus()));
    return;
  }
  const select = event.target.closest?.('.fm-em-flowbar select[data-em-type="choice"]');
  if (!select || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const next = select.selectedIndex + (event.key === 'ArrowRight' ? 1 : -1);
  if (next < 0 || next >= select.options.length) return;
  select.selectedIndex = next;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}
async function openFlowEditor(d) {
  // FirstMateFlowEditor.edit picks the editor that can show this flow and redraws the flow on the page when it is saved.
  const { map, script } = await flowEditors();
  const editor = map?.edit || script?.open || map?.open;
  if (!editor) { notice(T('em_no_flow_editor', 'The flow editor is not on this page.'), 'warn'); return; }
  if (!d.flow_id || d.flow_id === 'preview') { notice(T('em_flow_unsaved', 'This flow is a preview and has not been saved yet.'), 'warn'); return; }
  const onSave = () => { if (!map?.edit) window.FirstMateFlows?.reloadFlow?.(d.flow_id); };
  try { Promise.resolve(editor(d.flow_id, { readOnly: d.editable?.flow === false, onSave })).catch((error) => notice(error.message, 'error')); } catch (error) { notice(error.message, 'error'); }
}

// ── Item popup (desktop) and bottom sheet (phone) ────────────────────────────────────────────────────────────────

function select(target, id, options = {}) {
  if (!S) return;
  S.selected = id ? { target, id, open: options.open ?? '' } : null;
  S.pinned = !!id;
  if (id && options.open === 'action') flowChoices().then(() => render());
  render();
}
function popupHtml(entry, item, info) {
  const target = entry.target, id = item.id;
  const open = S.selected?.open || '';
  const added = isAdded(target, id);
  const value = currentValue(target);
  const patch = added ? value?.added?.find?.((i) => i.id === id) || {} : value?.changes?.[id] || {};
  const label = patch.label ?? labelOf(item.label);
  const hidden = patch.hidden ?? item.hidden;
  const inMore = inMoreMenu(patch.presentation ?? item.presentation);
  const emphasis = patch.emphasis ?? item.emphasis ?? 'default';
  const icon = patch.icon ?? item.icon ?? '';
  const locked = !!info.locked;
  const origin = added ? T('em_origin_org', 'Added by this organization') : item.origin === 'library' ? T('em_origin_library', 'Library default') : T('em_origin_code', 'Built in');
  const phone = isPhone();
  const tooltip = patch.tooltip ?? labelOf(item.tooltip ?? '');
  const changed = added || Object.keys(patch).length > 0;
  // Desktop: one compact row of icon buttons, each named by its tooltip. Phone: the sheet keeps the words.
  const tip = (text) => phone ? '' : ` title="${esc(text)}" aria-label="${esc(text)}"`;
  const words = (text) => phone ? `<span>${esc(text)}</span>` : '';
  const btn = (key, text, icn) => `<button type="button" class="fm-em-pbtn${open === key ? ' fm-em-on' : ''}" data-em-open="${key}" aria-expanded="${open === key}"${tip(text)}>${icn ? `<i class="fas ${icn}" aria-hidden="true"></i>` : ''}${words(text)}</button>`;
  const rowOne = `<div class="fm-em-prow">
    ${phone ? '' : `<button type="button" class="fm-em-pbtn fm-em-handle" data-em-drag${tip(T('em_drag', 'Drag to move'))}><i class="fas fa-grip-vertical" aria-hidden="true"></i></button><span class="fm-em-sep" aria-hidden="true"></span>`}
    ${btn('label', T('em_label', 'Label'), 'fa-font')}${btn('icon', T('em_icon', 'Icon'), /^fa-[a-z0-9-]+$/.test(icon) ? icon : 'fa-icons')}${btn('tooltip', T('em_tooltip', 'Tooltip'), 'fa-message')}${btn('emphasis', T('em_emphasis', 'Emphasis'), 'fa-circle-half-stroke')}${btn('action', T('em_action', 'Action'), 'fa-bolt')}
    <button type="button" class="fm-em-pbtn${hidden ? ' fm-em-on' : ''}" data-em-hide aria-pressed="${!!hidden}"${tip(hidden ? T('em_show', 'Show') : T('em_hide', 'Hide'))}><i class="fas ${hidden ? 'fa-eye' : 'fa-eye-slash'}" aria-hidden="true"></i>${words(hidden ? T('em_show', 'Show') : T('em_hide', 'Hide'))}</button>
    ${item.kind === 'button' && !item.restyle_only ? `<button type="button" class="fm-em-pbtn${inMore ? ' fm-em-on' : ''}" data-em-in-more aria-pressed="${inMore}"${tip(inMore ? T('em_out_of_more', 'Show in the row') : T('em_into_more', 'Put in the ⋯ menu'))}><i class="fas fa-ellipsis" aria-hidden="true"></i>${words(inMore ? T('em_out_of_more', 'Show in the row') : T('em_into_more', 'Put in the ⋯ menu'))}</button>` : ''}
    ${phone ? btn('move', T('em_move', 'Move'), 'fa-arrows-left-right') : ''}
    ${changed && !phone ? `<span class="fm-em-sep" aria-hidden="true"></span><button type="button" class="fm-em-pbtn fm-em-changed" data-em-reset-item${tip(added ? T('em_delete_added', 'Added by this organization: delete') : T('em_reset_changed', 'Changed by this organization: reset to the default'))}><i class="fas ${added ? 'fa-trash' : 'fa-rotate-left'}" aria-hidden="true"></i></button>` : ''}
    ${btn('more', T('em_more', 'More'), 'fa-ellipsis')}
  </div>`;
  let rowTwo = '';
  if (open === 'label') rowTwo = `<label class="fm-em-prow2"><span>${esc(T('em_label', 'Label'))}</span><input type="text" data-em-label maxlength="${LABEL_MAX}" value="${esc(label)}" placeholder="${esc(T('em_icon_only', 'Icon only'))}"></label>`;
  if (open === 'tooltip') rowTwo = `<label class="fm-em-prow2"><span>${esc(T('em_tooltip', 'Tooltip'))}</span><input type="text" data-em-tooltip maxlength="${TOOLTIP_MAX}" value="${esc(tooltip)}" placeholder="${esc(T('em_tooltip_none', 'No tooltip'))}"></label>`;
  if (open === 'icon') {
    const used = new Set([...ICONS, ...(info.items || []).map((i) => i.icon).filter(Boolean)]);
    const query = S.iconQuery || '';
    const list = [...used].filter((name) => /^fa-[a-z0-9-]+$/.test(name) && name.includes(query)).slice(0, 48);
    rowTwo = `<div class="fm-em-prow2"><input type="search" data-em-icon-search value="${esc(query)}" placeholder="${esc(T('em_icon_search', 'Search icons'))}" aria-label="${esc(T('em_icon_search', 'Search icons'))}"><div class="fm-em-icons">${list.map((name) => `<button type="button" class="fm-em-icon${name === icon ? ' fm-em-on' : ''}" data-em-icon="${esc(name)}" title="${esc(name)}" aria-label="${esc(name)}"><i class="fas ${esc(name)}" aria-hidden="true"></i></button>`).join('')}</div></div>`;
  }
  if (open === 'emphasis') {
    const choices = info.accepts?.emphasis || ['default', 'primary', 'quiet'];
    rowTwo = `<div class="fm-em-prow2" role="radiogroup" aria-label="${esc(T('em_emphasis', 'Emphasis'))}">${choices.map((e) => `<button type="button" class="fm-em-emph fm-em-emph-${esc(e)}${e === emphasis ? ' fm-em-on' : ''}" role="radio" aria-checked="${e === emphasis}" data-em-emphasis="${esc(e)}">${esc(T('em_emphasis_' + e, e[0].toUpperCase() + e.slice(1)))}</button>`).join('')}</div>`;
  }
  if (open === 'action') rowTwo = actionHtml(entry, item, added, patch.action ?? item.action, info);
  if (open === 'move') rowTwo = `<div class="fm-em-prow2"><button type="button" class="fm-em-pbtn" data-em-step="-1">← ${esc(T('em_earlier', 'Earlier'))}</button><button type="button" class="fm-em-pbtn" data-em-step="1">${esc(T('em_later', 'Later'))} →</button>${moveTargets(info).map((t) => `<button type="button" class="fm-em-pbtn" data-em-move-to="${esc(t)}">${esc(F('em_move_to_slot', 'To {slot}', { slot: slotLabel(t) }))}</button>`).join('')}</div>`;
  if (open === 'more') {
    rowTwo = `<div class="fm-em-prow2 fm-em-menu">
      ${moveTargets(info).map((t) => `<button type="button" class="fm-em-pbtn" data-em-move-to="${esc(t)}">${esc(F('em_move_to_slot', 'Move to {slot}', { slot: slotLabel(t) }))}</button>`).join('')}
      <button type="button" class="fm-em-pbtn" data-em-duplicate>${esc(T('em_duplicate', 'Duplicate'))}</button>
      <button type="button" class="fm-em-pbtn" data-em-try${typeof entry.def.try === 'function' ? '' : ' disabled'}>${esc(T('em_try', 'Try'))}</button>
      <button type="button" class="fm-em-pbtn" data-em-reset-item>${esc(added ? T('em_delete', 'Delete') : T('em_reset', 'Reset'))}</button>
      <button type="button" class="fm-em-pbtn" data-em-history>${esc(T('em_history', 'History'))}</button>
      <span class="fm-em-origin">${esc(origin)}</span>
      ${S.itemHistory ? `<ul class="fm-em-hist">${S.itemHistory.map((c) => `<li>${esc(c.author_name)} · ${esc(new Date(c.created_at).toLocaleString())}${c.note ? ` · ${esc(c.note)}` : ''}</li>`).join('') || `<li>${esc(T('em_no_history', 'No changes published yet.'))}</li>`}</ul>` : ''}
    </div>`;
  }
  const head = phone ? `<div class="fm-em-sheet-head"><strong>${esc(label || icon)}</strong><span class="fm-em-origin">${esc(slotLabel(target))}</span><button type="button" class="fm-em-ibtn" data-em-close aria-label="${esc(T('em_close', 'Close'))}">✕</button></div>` : '';
  return `${head}${locked ? `<p class="fm-em-note">${esc(T('em_slot_locked', 'This row is built in and cannot be changed.'))}</p>` : rowOne + rowTwo}`;
}
function slotLabel(target) {
  const entry = findEntry(target);
  return entry ? labelOf(entry.label, target) : (S.published.get(target)?.label || target);
}
function moveTargets(info) {
  const here = `slot:${info.slot_id}`;
  return editables().filter((e) => e.kind === 'slot' && e.target !== here && (describe(e).accepts?.moves_from || []).includes(here)).map((e) => e.target);
}
function actionHtml(entry, item, added, action, info) {
  if (!added) {
    return `<div class="fm-em-prow2"><span class="fm-em-note">${esc(T('em_builtin_action', 'A built-in button keeps what it does. Duplicate it to make one that does something else.'))}</span></div>`;
  }
  const accepted = info.accepts?.actions || ['flow', 'action', 'route', 'url'];
  const type = S.actionType || action?.type || 'flow';
  const tabs = [['flow', T('em_start_flow', 'Start a flow')], ['action', T('em_run_action', 'Run an action')], ['route', T('em_open_page', 'Open a page')]].filter(([t]) => accepted.includes(t) || (t === 'route' && accepted.includes('url')));
  let body = '';
  if (type === 'flow') {
    const name = S.newFlowName ?? labelOf(item.label);
    const flows = (S.flows || []).filter((f) => !S.flowQuery || String(f.name || '').toLowerCase().includes(S.flowQuery.toLowerCase())).slice(0, 30);
    const starter = S.starter || 'workflow';
    const starters = [['workflow', T('em_blank_workflow', 'Blank workflow')], ['call', T('em_blank_call', 'Blank call script')], ...(S.templates || []).map((t) => [`template:${t.id}`, t.title || t.id]), ['describe', T('em_describe_it', 'Describe it')]];
    body = `<div class="fm-em-newflow"><strong>${esc(T('em_new_flow', '+ New flow'))}</strong>
        <input type="text" data-em-newflow-name value="${esc(name)}" maxlength="80" aria-label="${esc(T('em_flow_name', 'Flow name'))}" placeholder="${esc(T('em_flow_name', 'Flow name'))}">
        <div class="fm-em-chips">${starters.map(([v, l]) => `<button type="button" class="fm-em-chipbtn${v === starter ? ' fm-em-on' : ''}" data-em-starter="${esc(v)}">${esc(l)}</button>`).join('')}</div>
        ${starter === 'describe' ? `<input type="text" data-em-describe value="${esc(S.describeText || '')}" placeholder="${esc(T('em_describe_placeholder', 'One sentence: what should it do?'))}" aria-label="${esc(T('em_describe_it', 'Describe it'))}">` : ''}
        <button type="button" class="fm-em-primary" data-em-create-flow${S.creating ? ' disabled' : ''}>${esc(S.creating ? T('em_creating', 'Creating…') : T('em_create', 'Create'))}</button></div>
      <input type="search" data-em-flow-search value="${esc(S.flowQuery || '')}" placeholder="${esc(T('em_search_flows', 'Search flows'))}" aria-label="${esc(T('em_search_flows', 'Search flows'))}">
      <ul class="fm-em-flowlist">${flows.map((f) => `<li><button type="button" class="fm-em-pbtn${action?.flow_id === f.id ? ' fm-em-on' : ''}" data-em-flow-pick="${esc(f.id)}"><i class="fas ${esc(/^fa-[a-z0-9-]+$/.test(f.icon || '') ? f.icon : 'fa-diagram-project')}" aria-hidden="true"></i><span>${esc(f.name || f.id)}</span><small>${esc(f.kind || '')}${f.status && f.status !== 'published' ? ' · ' + esc(f.status) : ''}</small></button></li>`).join('')}</ul>`;
  } else if (type === 'action') {
    body = `<label>${esc(T('em_action_id', 'Published action'))} <input type="text" data-em-action-id value="${esc(action?.type === 'action' ? action.action_id : '')}" placeholder="projects.archive"></label><small>${esc(T('em_action_context', 'Inputs come from where the button is (the project), never typed.'))}</small>`;
  } else {
    const url = action?.type === 'route' ? (action.route?.url || action.route?.tab || '') : '';
    body = `<label>${esc(T('em_page_or_link', 'Page or https:// link'))} <input type="text" data-em-route value="${esc(url)}" placeholder="project.materials"></label>${/^https:\/\//.test(url) ? `<small>${esc(T('em_opens_outside', 'Opens outside FirstMate'))}</small>` : ''}`;
  }
  return `<div class="fm-em-prow2 fm-em-action"><div class="fm-em-tabs" role="tablist">${tabs.map(([t, l]) => `<button type="button" role="tab" aria-selected="${t === type}" class="fm-em-tab${t === type ? ' fm-em-on' : ''}" data-em-action-type="${t}">${esc(l)}</button>`).join('')}</div>${body}</div>`;
}

function layoutPopup() {
  const sel = S.selected || (S.hover?.id && S.hoverReady ? S.hover : null);
  if (!sel?.id || S.covered?.has(sel.target)) { S.popup.hidden = true; S.popup.dataset.key = ''; S.layer.classList.remove('fm-em-sheet-open'); return; }
  const entry = findEntry(sel.target);
  const el = entry && itemEl(entry, sel.id);
  const info = entry ? slotInfo(entry) : null;
  const item = info ? (info.items || []).find((i) => i.id === sel.id) || { id: sel.id, label: el?.textContent?.trim() || sel.id } : null;
  if (!entry || !el || !item) { S.popup.hidden = true; return; }
  const key = JSON.stringify([sel.target, sel.id, S.selected?.open || '', currentValue(sel.target), S.flows?.length, S.templates?.length, S.iconQuery, S.actionType, S.starter, S.creating, S.flowQuery, !!S.itemHistory, isPhone()]);
  // Typing in the popup's own field (a label, a search) is never redrawn under the cursor.
  const typing = S.popup.contains(document.activeElement) && document.activeElement.matches('input:not([type="checkbox"]), textarea, select');
  if (S.popup.dataset.key !== key && !typing) {
    const focused = S.popup.contains(document.activeElement) ? [...document.activeElement.attributes].filter((a) => a.name.startsWith('data-em-')).map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('') : '';
    S.popup.dataset.key = key;
    S.popup.innerHTML = popupHtml(entry, item, info);
    S.popup.setAttribute('aria-label', F('em_popup_label', '{item} in {slot}', { item: labelOf(item.label, item.id), slot: labelOf(entry.label, entry.target) }));
    if (focused) S.popup.querySelector(focused)?.focus();
  }
  S.popup.hidden = false;
  S.popup.classList.toggle('fm-em-sheet', isPhone());
  S.layer.classList.toggle('fm-em-sheet-open', isPhone());
  if (isPhone()) { S.popup.style.left = ''; S.popup.style.top = ''; return; }
  const r = rectOf(el, entry.offset);
  const height = S.popup.offsetHeight || 40, width = S.popup.offsetWidth || 320;
  // Above the slot's label chip, never over it.
  const above = Math.min(r.top, rectOf(entry.el, entry.offset).top - 24) - height - 6;
  S.popup.style.top = `${above >= 4 ? above : r.bottom + 8}px`;
  S.popup.style.left = `${Math.max(4, Math.min(window.innerWidth - width - 4, r.left))}px`;
}

function onPopupEvent(event) {
  if (!S?.selected && !S?.hover) return;
  const sel = S.selected || S.hover;
  const entry = findEntry(sel.target);
  if (!entry) return;
  const t = event.target;
  const id = sel.id, target = sel.target;
  if (event.type === 'click') {
    const open = t.closest('[data-em-open]');
    if (open) { const key = open.getAttribute('data-em-open'); if (!S.selected) S.selected = { target, id, open: '' }; S.pinned = true; S.selected.open = S.selected.open === key ? '' : key; S.itemHistory = null; if (key === 'action') flowChoices().then(render); render(); return; }
    if (t.closest('[data-em-close]')) { select(null, null); return; }
    if (t.closest('[data-em-hide]')) { const info = itemInfo(entry, id); const v = currentValue(target); const patch = isAdded(target, id) ? v?.added?.find?.((i) => i.id === id) : v?.changes?.[id]; const hidden = patch?.hidden ?? info?.hidden; setHidden(entry, id, !hidden); announce(hidden ? T('em_shown', 'Shown') : T('em_hidden', 'Hidden')); return; }
    if (t.closest('[data-em-in-more]')) { const info = itemInfo(entry, id); const v = currentValue(target); const patch = isAdded(target, id) ? v?.added?.find?.((i) => i.id === id) : v?.changes?.[id]; const inMore = inMoreMenu(patch?.presentation ?? info?.presentation); setInMoreMenu(entry, id, !inMore); announce(inMore ? T('em_in_row', 'In the row') : T('em_in_more', 'In the ⋯ menu')); return; }
    const icon = t.closest('[data-em-icon]'); if (icon) { setItem(target, id, 'icon', icon.getAttribute('data-em-icon')); return; }
    const emph = t.closest('[data-em-emphasis]'); if (emph) { setItem(target, id, 'emphasis', emph.getAttribute('data-em-emphasis')); return; }
    const type = t.closest('[data-em-action-type]'); if (type) { S.actionType = type.getAttribute('data-em-action-type'); render(); return; }
    const starter = t.closest('[data-em-starter]'); if (starter) { S.starter = starter.getAttribute('data-em-starter'); render(); return; }
    const pick = t.closest('[data-em-flow-pick]');
    if (pick) { const flow = (S.flows || []).find((f) => f.id === pick.getAttribute('data-em-flow-pick')); setItem(target, id, 'action', { type: 'flow', flow_id: flow.id }); return; }
    if (t.closest('[data-em-create-flow]')) {
      const name = String(S.popup.querySelector('[data-em-newflow-name]')?.value || '').trim() || T('em_new_flow_name', 'New flow');
      S.creating = true; render();
      createFlowForItem(entry, id, name, S.starter || 'workflow').then(() => { S.creating = false; S.newFlowName = null; if (S.selected) S.selected.open = ''; render(); announce(F('em_flow_created', '{name} created', { name })); }, (error) => { S.creating = false; notice(error.message, 'error'); });
      return;
    }
    const step = t.closest('[data-em-step]'); if (step) { stepItem(entry, id, Number(step.getAttribute('data-em-step'))); return; }
    const to = t.closest('[data-em-move-to]'); if (to) { moveToSlot(entry, id, to.getAttribute('data-em-move-to')); return; }
    if (t.closest('[data-em-duplicate]')) { addItem(entry, itemInfo(entry, id)); return; }
    if (t.closest('[data-em-try]')) { tryItem(entry, id); return; }
    if (t.closest('[data-em-reset-item]')) { resetItem(entry, id); return; }
    if (t.closest('[data-em-history]')) { loadHistory(target).then((list) => { S.itemHistory = list.slice(0, 10); render(); }); return; }
  }
  if (event.type === 'input') {
    if (t.matches('[data-em-label]')) {
      const value = String(t.value).replace(/[<>]/g, '').slice(0, LABEL_MAX);
      setItem(target, id, 'label', value, `label:${target}:${id}`);
      return;
    }
    if (t.matches('[data-em-tooltip]')) {
      const value = String(t.value).replace(/[<>]/g, '').slice(0, TOOLTIP_MAX).trim();
      setItem(target, id, 'tooltip', value || undefined, `tooltip:${target}:${id}`);
      return;
    }
    if (t.matches('[data-em-icon-search]')) { S.iconQuery = t.value.trim().toLowerCase(); S.popup.dataset.key = ''; layoutPopupKeepFocus(t); return; }
    if (t.matches('[data-em-flow-search]')) { S.flowQuery = t.value; layoutPopupKeepFocus(t); return; }
    if (t.matches('[data-em-newflow-name]')) { S.newFlowName = t.value; return; }
    if (t.matches('[data-em-describe]')) { S.describeText = t.value; return; }
  }
  if (event.type === 'change') {
    if (t.matches('[data-em-action-id]')) { const v = t.value.trim(); if (v) setItem(target, id, 'action', { type: 'action', action_id: v }); return; }
    if (t.matches('[data-em-route]')) {
      const v = t.value.trim();
      if (!v) return;
      // The slot library's route action (slots.md): a portal tab, or an https: (or same-site) link.
      if (/^https:\/\//i.test(v) || /^\/(?!\/)/.test(v)) setItem(target, id, 'action', { type: 'route', route: { url: v } });
      else if (/^[a-z][a-z0-9_.-]*$/i.test(v)) setItem(target, id, 'action', { type: 'route', route: { tab: v } });
      else notice(T('em_bad_link', 'A link must start with https://, or be a page name.'), 'warn');
    }
  }
  if (event.type === 'pointerdown' && t.closest('[data-em-drag]')) { const el = itemEl(entry, id); if (el) beginPress(event, entry, el, true); }
  if (event.type === 'keydown' && t.matches('[data-em-newflow-name]') && event.key === 'Enter') { event.preventDefault(); S.popup.querySelector('[data-em-create-flow]')?.click(); }
}
function layoutPopupKeepFocus(input) {
  const pos = input.selectionStart, attr = [...input.attributes].find((a) => a.name.startsWith('data-em-'))?.name;
  S.popup.dataset.key = '';
  input.blur();
  layoutPopup();
  const again = attr && S.popup.querySelector(`[${attr}]`);
  if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (_) {} }
}
function stepItem(entry, id, delta) {
  const items = (slotInfo(entry).items || []).filter((item) => item.group !== 'settings');
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) return;
  const to = index + delta;
  if (to < 0 || to >= items.length) return;
  moveItem(entry, id, to);
}

// ── Pointer: hover, select, drag ─────────────────────────────────────────────────────────────────────────────────

function locate(event, win) {
  const t = event.target;
  if (!isEl(t) || S.layer.contains(t)) return null;
  const host = t.closest('[data-fm-editable]');
  if (!host) return null;
  const entry = editables().find((e) => e.el === host);
  if (!entry || entry.kind !== 'slot') return null;
  const item = t.closest('[data-fm-slot-item],[data-slot-item]');
  return { entry, item: item && item.closest('[data-fm-editable]') === host ? item : null, win };
}
function makeInterceptor(win) {
  return (event) => {
    if (!S || S.preview || S.paused || S.trying) return;
    if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
    const hit = locate(event, win);
    if (!hit) return;
    event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation();
    if (event.type === 'pointerdown' && hit.item && event.button === 0) beginPress(event, hit.entry, hit.item, false);
    if (event.type === 'click' || event.type === 'keydown') {
      if (S.suppressClick) { S.suppressClick = false; return; }
      if (hit.item) select(hit.entry.target, itemIdOf(hit.item));
      else select(null, null);
    }
  };
}
function makeHover(win) {
  return (event) => {
    if (!S || S.preview || S.paused || S.drag) return;
    if (isEl(event.target) && S.layer.contains(event.target)) return;
    const hit = locate(event, win);
    // The page's own tooltips stay quiet while editing: a native title is set aside until edit mode ends.
    if (hit) for (let node = event.target; node && node !== hit.entry.el.parentElement; node = node.parentElement) {
      if (node.hasAttribute?.('title')) { node.setAttribute('data-fm-em-title', node.getAttribute('title')); node.removeAttribute('title'); S.titled.add(node); }
    }
    const next = hit ? { target: hit.entry.target, id: hit.item ? itemIdOf(hit.item) : '' } : null;
    // What covers what changes without telling anyone (a modal closing): the pointer moving re-reads it, 4 times a second.
    if (same(next, S.hover)) { if (performance.now() - (S.lastLayoutAt || 0) > 250) scheduleLayout(); return; }
    // Leaving a slot keeps its + (and outline) for 300 ms, so the pointer can cross the gap to the + and click it; the
    // + itself is on edit mode's layer, so reaching it (or coming back) keeps the slot hovered.
    if (S.hover?.target && S.hover.target !== next?.target) { S.hoverGrace = { target: S.hover.target, until: performance.now() + HOVER_GRACE_MS }; setTimeout(() => scheduleLayout(), HOVER_GRACE_MS + 20); }
    if (next?.target) S.hoverGrace = null;
    S.hover = next; S.hoverReady = false;
    clearTimeout(S.hoverTimer);
    if (next?.id) S.hoverTimer = setTimeout(() => { if (S && same(S.hover, next)) { S.hoverReady = true; scheduleLayout(); } }, HOVER_MS);
    scheduleLayout();
  };
}
/** A press outside an open menu closes it: a flow bar's group menu (Steps, Window), and the edit bar's ⋯ menu,
 * History and Publish. A press on the menu's own trigger is left to the trigger's click, which toggles it. Presses
 * inside the bar that owns the menu keep it open (a preset shows its values in the open menu), and redrawing on
 * pointerdown would replace the control pressed. */
function closeMenusOutside(event) {
  if (!S || !isEl(event.target)) return;
  const t = event.target;
  if (S.moreOpen && !t.closest('.fm-em-flowbar')) { S.moreOpen = ''; scheduleLayout(); }
  if (['menu', 'history', 'publish'].includes(S.panel) && !S.bar.contains(t)) { S.panel = ''; render(); }
}
const INTERCEPTED = ['click', 'pointerdown', 'mousedown', 'auxclick', 'keydown'];
function installOn(win) {
  if (S.installed.has(win)) return;
  let doc; try { doc = win.document; } catch (_) { return; }
  const intercept = makeInterceptor(win), hover = makeHover(win), relayout = () => scheduleLayout();
  // Before the interceptor, which swallows presses on editables: a press anywhere (a flow in a frame too) closes menus.
  doc.addEventListener('pointerdown', closeMenusOutside, true);
  for (const type of INTERCEPTED) doc.addEventListener(type, intercept, true);
  doc.addEventListener('pointermove', hover, true);
  win.addEventListener('scroll', relayout, true);
  win.addEventListener('resize', relayout);
  // The page's tooltips stay quiet in frames too (the top page has edit-mode.css).
  const quiet = win === window ? null : doc.createElement('style');
  if (quiet) { quiet.setAttribute('data-fm-edit-mode', ''); quiet.textContent = 'html.fm-em-editing .fm-tooltip { display: none !important; }'; doc.head?.append(quiet); }
  doc.documentElement.classList.toggle('fm-em-editing', !S.preview && !S.paused);
  // Slots mount, unmount and hide as the page changes (a tab switch hides one pane and shows another): any change to
  // the page's tree, classes, styles or hidden flags re-measures, once per frame. Edit mode's own layer is not the page.
  const watcher = new MutationObserver((records) => {
    if (!S) return;
    if (S.mutationTimer || records.every((r) => S.layer.contains(r.target))) return;
    // At most every 60 ms: a page that animates (a progress chip) must not re-measure every frame.
    S.mutationTimer = setTimeout(() => { if (!S) return; S.mutationTimer = 0; editablesCache = null; scheduleLayout(); }, 60);
  });
  watcher.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-hidden'] });
  S.installed.set(win, () => {
    watcher.disconnect();
    quiet?.remove();
    doc.documentElement.classList.remove('fm-em-editing');
    for (const type of INTERCEPTED) doc.removeEventListener(type, intercept, true);
    doc.removeEventListener('pointermove', hover, true);
    win.removeEventListener('scroll', relayout, true);
    win.removeEventListener('resize', relayout);
  });
}

function beginPress(event, entry, el, fromHandle) {
  const id = itemIdOf(el);
  const info = slotInfo(entry);
  if (info.locked) return;
  const start = { x: event.clientX + (fromHandle ? 0 : entry.offset.x), y: event.clientY + (fromHandle ? 0 : entry.offset.y) };
  const touch = event.pointerType === 'touch';
  S.drag = { entry, id, el, start, lifted: false, index: -1, dropTargets: [], toTarget: '', vertical: info.layout === 'menu', touch };
  const doc = fromHandle ? document : el.ownerDocument;
  const win = doc.defaultView || window;
  const offset = fromHandle ? { x: 0, y: 0 } : entry.offset;
  // The pointer stays with the button until it is let go, whatever the page draws over it meanwhile.
  try { if (!fromHandle && event.pointerId !== undefined) el.setPointerCapture(event.pointerId); } catch (_) {}
  let timer = 0;
  if (touch) timer = setTimeout(() => { if (S?.drag && !S.drag.lifted) { lift(); try { navigator.vibrate?.(10); window.PhoneFeatures?.haptic?.('light'); } catch (_) {} } }, LONG_PRESS_MS);
  const move = (e) => {
    if (!S?.drag) return;
    const x = e.clientX + offset.x, y = e.clientY + offset.y;
    if (!S.drag.lifted) {
      if (touch) { if (Math.hypot(x - start.x, y - start.y) > 10) cancel(); return; }
      if (Math.hypot(x - start.x, y - start.y) < DRAG_PX) return;
      lift();
    }
    e.preventDefault();
    dragTo(x, y);
  };
  const up = () => { clearTimeout(timer); cleanup(); if (S?.drag?.lifted) { S.suppressClick = true; drop(); } else if (S) S.drag = null; };
  const key = (e) => { if (e.key === 'Escape' && S?.drag) { e.preventDefault(); e.stopPropagation(); cancel(); } };
  function cancel() { clearTimeout(timer); cleanup(); if (S?.drag?.lifted) announce(T('em_drag_cancelled', 'Move cancelled')); if (S) { S.drag = null; S.dragEl.hidden = true; scheduleLayout(); } }
  function cleanup() { win.removeEventListener('pointermove', move, true); win.removeEventListener('pointerup', up, true); win.removeEventListener('pointercancel', cancel, true); document.removeEventListener('keydown', key, true); try { el.releasePointerCapture?.(event.pointerId); } catch (_) {} }
  win.addEventListener('pointermove', move, true);
  win.addEventListener('pointerup', up, true);
  win.addEventListener('pointercancel', cancel, true);
  document.addEventListener('keydown', key, true);
}
function lift() {
  const drag = S.drag;
  drag.lifted = true;
  const here = drag.entry.target;
  drag.dropTargets = [here, ...editables().filter((e) => e.kind === 'slot' && e.target !== here && (describe(e).accepts?.moves_from || []).includes(here)).map((e) => e.target)];
  const r = rectOf(drag.el, drag.entry.offset);
  const ghost = S.dragEl.querySelector('.fm-em-ghost');
  ghost.textContent = drag.el.textContent.trim() || drag.id;
  ghost.style.width = `${r.width}px`; ghost.style.height = `${r.height}px`;
  drag.grab = { x: drag.start.x - r.left, y: drag.start.y - r.top };
  S.dragEl.hidden = false;
  S.dragEl.classList.toggle('fm-em-still', reduced());
  // A slot that overflows into its own menu opens it as a drop target (the slot library's ⋯ button).
  scheduleLayout();
}
function dragTo(x, y) {
  const drag = S.drag;
  const ghost = S.dragEl.querySelector('.fm-em-ghost'), line = S.dragEl.querySelector('.fm-em-insert');
  ghost.style.left = `${x - drag.grab.x}px`; ghost.style.top = `${y - drag.grab.y}px`;
  const over = editables().find((e) => drag.dropTargets.includes(e.target) && (() => { const r = rectOf(e.el, e.offset); return x >= r.left - 16 && x <= r.right + 16 && y >= r.top - 16 && y <= r.bottom + 16; })());
  if (!over) { line.hidden = true; drag.toTarget = ''; return; }
  drag.toTarget = over.target;
  if (over.target !== drag.entry.target) {
    const r = rectOf(over.el, over.offset);
    line.hidden = false; Object.assign(line.style, { left: `${r.left}px`, top: `${r.top - 2}px`, width: `${r.width}px`, height: '2px' });
    return;
  }
  const items = itemEls(over).filter((el) => itemIdOf(el) !== drag.id && (describe(over).items || []).find((i) => i.id === itemIdOf(el))?.group !== 'settings');
  let index = items.length;
  for (let i = 0; i < items.length; i += 1) {
    const r = rectOf(items[i], over.offset);
    if (drag.vertical ? y < r.top + r.height / 2 : x < r.left + r.width / 2) { index = i; break; }
  }
  drag.index = index;
  const ref = items[index] || items[index - 1];
  if (!ref) { line.hidden = true; return; }
  const r = rectOf(ref, over.offset), after = !items[index];
  line.hidden = false;
  if (drag.vertical) Object.assign(line.style, { left: `${r.left}px`, top: `${(after ? r.bottom : r.top) - 1}px`, width: `${r.width}px`, height: '2px' });
  else Object.assign(line.style, { left: `${(after ? r.right + 2 : r.left - 3)}px`, top: `${r.top}px`, width: '2px', height: `${r.height}px` });
}
function drop() {
  const drag = S.drag;
  S.drag = null; S.dragEl.hidden = true;
  if (!drag.toTarget) { scheduleLayout(); return; }
  if (drag.toTarget !== drag.entry.target) { moveToSlot(drag.entry, drag.id, drag.toTarget); return; }
  // The index counts the other items in DOM order; map it to the slot's resolved order.
  const order = (describe(drag.entry).items || []).filter((i) => i.group !== 'settings' && i.id !== drag.id).map((i) => i.id);
  const domOthers = itemEls(drag.entry).map(itemIdOf).filter((id) => id !== drag.id && order.includes(id));
  const beforeId = domOthers[drag.index];
  moveItem(drag.entry, drag.id, beforeId ? order.indexOf(beforeId) : order.length);
}

// ── Keyboard ─────────────────────────────────────────────────────────────────────────────────────────────────────

function onKey(event) {
  if (!S) return;
  if (S.paused || S.drag) return; // while dragging, Esc belongs to the drag (it puts the button back)
  const inField = isEl(event.target) && (event.target.matches('input, textarea, select, [contenteditable="true"]'));
  const mod = event.ctrlKey || event.metaKey;
  if (mod && !event.altKey && String(event.key).toLowerCase() === 'z' && !inField) { event.preventDefault(); if (event.shiftKey) redo(); else undo(); return; }
  if (mod && !event.altKey && String(event.key).toLowerCase() === 'y' && !inField) { event.preventDefault(); redo(); return; }
  if (event.key === 'Escape') {
    if (S.preview) { event.preventDefault(); setPreview(false); return; }
    if (S.moreOpen) { event.preventDefault(); const trigger = S.moreOpen.slice(S.moreOpen.lastIndexOf('|') + 1); S.moreOpen = ''; layout(); S.bars.querySelector(`[data-em-more="${CSS.escape(trigger)}"]`)?.focus(); return; }
    if (S.panel) { S.panel = ''; render(); return; }
    if (S.selected) { event.preventDefault(); select(null, null); return; }
    if (!inField) { event.preventDefault(); stop(); }
    return;
  }
  if (event.key === 'F6') { event.preventDefault(); focusLayer(); return; }
  if (event.altKey && S.selected && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
    const entry = findEntry(S.selected.target);
    if (!entry) return;
    event.preventDefault();
    stepItem(entry, S.selected.id, event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1);
  }
}
/** F6: each slot is a focusable chip in page order; arrows walk its buttons; Enter opens the popup. */
function focusLayer() {
  S.keyboard = true;
  const slots = editables().filter((e) => e.kind === 'slot');
  if (!slots.length) { S.bar.querySelector('button')?.focus(); return; }
  S.hover = { target: slots[0].target, id: '' };
  layout();
  S.outlines.parentElement.querySelector(`.fm-em-chip[data-em-slot="${CSS.escape(slots[0].target)}"]`)?.focus();
}
function onLayerKey(event) {
  const chip = event.target.closest?.('.fm-em-chip');
  if (!chip) return;
  const slots = editables().filter((e) => e.kind === 'slot');
  const index = slots.findIndex((e) => e.target === chip.getAttribute('data-em-slot'));
  const entry = slots[index];
  if (!entry) return;
  const focusChip = (target) => { S.hover = { target, id: '' }; layout(); S.layer.querySelector(`.fm-em-chip[data-em-slot="${CSS.escape(target)}"]`)?.focus(); };
  if (event.key === 'Tab') { const next = slots[index + (event.shiftKey ? -1 : 1)]; if (next) { event.preventDefault(); focusChip(next.target); } return; }
  const ids = (slotInfo(entry).items || []).map((i) => i.id);
  if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key) && !event.altKey) {
    event.preventDefault();
    const at = S.selected?.target === entry.target ? ids.indexOf(S.selected.id) : -1;
    const next = ids[Math.max(0, Math.min(ids.length - 1, at + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1)))];
    if (next) { S.selected = { target: entry.target, id: next, open: '' }; render(); announce(labelOf(itemInfo(entry, next)?.label, next)); }
    return;
  }
  if (event.key === 'Enter' && S.selected?.target === entry.target) { event.preventDefault(); S.selected.open = 'label'; render(); setTimeout(() => S?.popup.querySelector('input,button')?.focus(), 0); }
}

// ── The edit bar ─────────────────────────────────────────────────────────────────────────────────────────────────

function setPreview(on) {
  S.preview = !!on;
  if (on) { S.selected = null; S.hover = null; }
  pushState();
  for (const entry of editables()) if (entry.kind === 'slot') { try { entry.def.preview(entry.registry.draftFor(entry.target)); } catch (_) {} }
  render();
  announce(on ? T('em_previewing', 'Previewing: buttons work, with your draft') : T('em_editing', 'Editing'));
}
async function setDestination(destination) {
  if (destination === S.draft.destination) return;
  if (S.draft.ops.length && !window.confirm(T('em_switch_destination', 'Switching where changes go drops your draft. Continue?'))) { render(); return; }
  const targets = ops.targetsOf(S.draft.ops);
  S.draft.ops = []; S.draft.bases = {}; S.redo = []; S.published.clear(); S.unavailable.clear();
  S.draft.destination = destination;
  await ensurePublished(editableTargets());
  afterChange([...targets, ...editables().map((e) => e.target)]);
}
// GP-405: render() runs for the person's own clicks and for background news alike (another editor's publish over
// realtime, a notice timing out). The bar's controls are delegated (onBarClick and the bar's change and input
// listeners), so the bar is patched, not replaced: markup that did not change is not touched, and an open select,
// the note being typed and focus survive. docs/architecture/incremental-refresh.md
function drawBar(html) {
  if (S.barHtml === html && S.bar.childNodes.length) return;
  S.barHtml = html;
  const patch = window.PlatformUI?.patchChildren;
  if (patch) patch(S.bar, html);
  else S.bar.innerHTML = html;
}
function render() {
  if (!S) return;
  const count = S.draft.ops.length;
  const phone = isPhone();
  const org = S.access.organization?.name || S.orgName || T('em_this_org', 'this organization');
  const admin = (S.access.destinations || []).includes('library');
  const dest = S.draft.destination;
  const where = dest === 'library' ? T('em_library_defaults', 'Library defaults') : org;
  const panel = S.panel;
  const noticeHtml = S.notice ? `<div class="fm-em-notice fm-em-${esc(S.notice.tone)}" role="status">${esc(S.notice.text)}</div>` : '';
  const destHtml = admin ? `<label class="fm-em-field"><span class="fm-em-sr">${esc(T('em_destination', 'Publish to'))}</span><select data-em-dest><option value="organization"${dest === 'organization' ? ' selected' : ''}>${esc(T('em_this_organization', 'This organization'))}</option><option value="library"${dest === 'library' ? ' selected' : ''}>${esc(T('em_library_defaults', 'Library defaults'))}</option></select></label>` : '';
  let panelHtml = '';
  if (panel === 'publish') panelHtml = `<div class="fm-em-panel"><label>${esc(T('em_note', 'Note (optional)'))} <input type="text" data-em-note maxlength="200" value="${esc(S.pendingNote || '')}"></label><button type="button" class="fm-em-primary" data-em-confirm-publish${S.publishing ? ' disabled' : ''}>${esc(F('em_publish_n', 'Publish {n} changes to {where}', { n: count, where }))}</button></div>`;
  if (panel === 'conflicts') panelHtml = `<div class="fm-em-panel" role="alert"><strong>${esc(T('em_conflicts', 'Someone else changed the same thing'))}</strong><ul>${S.conflicts.map((c, i) => `<li>${esc(F('em_conflict_line', '{target} · {path}: they set {theirs}, yours is {mine}', { target: slotLabel(c.target), path: c.path.filter((p) => !['changes', 'added', 'params'].includes(p)).map((p) => p.replace(/^@/, '')).join(' › '), theirs: JSON.stringify(c.theirs ?? T('em_nothing', 'nothing')), mine: JSON.stringify(c.mine ?? T('em_nothing', 'nothing')) }))} <button type="button" class="fm-em-pbtn" data-em-keep="mine" data-em-i="${i}">${esc(T('em_keep_mine', 'Keep mine'))}</button><button type="button" class="fm-em-pbtn" data-em-keep="theirs" data-em-i="${i}">${esc(T('em_keep_theirs', 'Keep theirs'))}</button></li>`).join('')}</ul></div>`;
  if (panel === 'errors') panelHtml = `<div class="fm-em-panel" role="alert"><strong>${esc(T('em_not_published', 'Not published'))}</strong><ul>${S.errors.map((e) => { const flow = [...S.newFlows].find((id) => String(e.message).includes(id)); return `<li>${esc(e.message)}${flow && /not published/i.test(e.message) ? ` <button type="button" class="fm-em-pbtn" data-em-publish-flow="${esc(flow)}">${esc(T('em_publish_flow_too', 'Publish the flow too'))}</button>` : ''}</li>`; }).join('')}</ul></div>`;
  if (panel === 'history') panelHtml = `<div class="fm-em-panel"><strong>${esc(T('em_history', 'History'))}</strong>${S.history ? `<ul class="fm-em-hist">${S.history.map((c) => `<li><span><strong>${esc(c.note || c.targets.map((t) => t.label || t.target).join(', '))}</strong><small>${esc(c.author_name)} · ${esc(new Date(c.created_at).toLocaleString())}${c.destination === 'library' ? ' · ' + esc(T('em_library_defaults', 'Library defaults')) : ''}${c.reverts ? ' · ' + esc(T('em_a_revert', 'revert')) : ''}</small></span><button type="button" class="fm-em-pbtn" data-em-revert="${esc(c.id)}">${esc(T('em_revert', 'Revert'))}</button></li>`).join('') || `<li>${esc(T('em_no_history', 'No changes published yet.'))}</li>`}</ul>` : `<p>${esc(T('em_loading', 'Loading…'))}</p>`}</div>`;
  if (panel === 'menu') panelHtml = `<div class="fm-em-panel fm-em-menu">${destHtml}<button type="button" class="fm-em-pbtn" data-em-history-open>${esc(T('em_history', 'History'))}</button><button type="button" class="fm-em-pbtn" data-em-redo${S.redo.length ? '' : ' disabled'}>${esc(T('em_redo', 'Redo'))}</button><button type="button" class="fm-em-pbtn" data-em-discard${count ? '' : ' disabled'}>${esc(T('em_discard', 'Discard draft'))}</button></div>`;
  const focusedNote = document.activeElement?.matches?.('.fm-em-bar [data-em-note]');
  // On a phone edit mode never covers the page's own controls (a flow's Next, a header's buttons): it is one small
  // handle on the right edge, with the change count, until tapped. Open, it is a bottom sheet the person closes again.
  // Something that needs an answer (a panel, a warning) opens it by itself.
  const collapsed = phone && !S.phoneBarOpen && !panel && !(S.notice && S.notice.tone !== 'info' && S.notice.tone !== 'ok');
  S.bar.classList.toggle('fm-em-handlebar', collapsed);
  S.bar.classList.toggle('fm-em-phonebar', phone && !collapsed);
  if (collapsed) {
    const label = F('em_handle', 'Edit mode, {n} changes: open', { n: count });
    drawBar(`<button type="button" class="fm-em-handle-btn" data-em-expand aria-expanded="false" aria-label="${esc(label)}" title="${esc(label)}"><i class="fas fa-pen-ruler" aria-hidden="true"></i>${count ? `<span class="fm-em-badge">${count}</span>` : ''}</button>`);
    S.bar.setAttribute('aria-label', T('em_bar', 'Edit mode'));
    scheduleLayout();
    S.sectionRender?.();
    return;
  }
  const flowOnPage = phone && editables().some((entry) => entry.kind === 'flow' && flowInfo(entry).ready);
  const phoneHead = phone ? `<div class="fm-em-sheet-head"><strong><i class="fas fa-pen-ruler" aria-hidden="true"></i> ${esc(T('em_editing', 'Editing'))} · ${esc(where)}</strong><button type="button" class="fm-em-ibtn" data-em-collapse aria-label="${esc(T('em_collapse', 'Close'))}"><i class="fas fa-chevron-down" aria-hidden="true"></i></button></div>${flowOnPage ? `<button type="button" class="fm-em-pbtn fm-em-presentation" data-em-presentation><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i><span>${esc(T('em_presentation', 'Presentation'))}</span></button>` : ''}` : '';
  drawBar(`${phoneHead}${noticeHtml}${panelHtml}<div class="fm-em-barrow">
    ${phone ? '' : `<span class="fm-em-title"><i class="fas fa-pen-ruler" aria-hidden="true"></i> ${esc(T('em_editing', 'Editing'))} · ${esc(where)}</span>`}
    <span class="fm-em-count" aria-live="off">${esc(count === 1 ? T('em_one_change', '1 change') : F('em_n_changes', '{n} changes', { n: count }))}${S.saveError ? ' · ' + esc(T('em_not_saved', 'not saved')) : ''}</span>
    <button type="button" class="fm-em-bbtn" data-em-undo${count ? '' : ' disabled'} title="Ctrl+Z">${esc(T('em_undo', 'Undo'))}</button>
    ${phone ? '' : `<button type="button" class="fm-em-bbtn" data-em-preview aria-pressed="${!!S.preview}">${esc(S.preview ? T('em_back_to_editing', 'Back to editing') : T('em_preview', 'Preview'))}</button>`}
    <button type="button" class="fm-em-bbtn fm-em-primary" data-em-publish${count && !S.publishing ? '' : ' disabled'}>${esc(S.publishing ? T('em_publishing', 'Publishing…') : T('em_publish', 'Publish'))}</button>
    <button type="button" class="fm-em-bbtn" data-em-menu aria-expanded="${panel === 'menu'}" aria-label="${esc(T('em_more', 'More'))}">⋯</button>
    <button type="button" class="fm-em-bbtn" data-em-exit aria-label="${esc(T('em_exit', 'Leave edit mode'))}" title="${esc(T('em_exit', 'Leave edit mode'))}">✕</button>
  </div>`);
  if (focusedNote) { const note = S.bar.querySelector('[data-em-note]'); if (note && document.activeElement !== note) { note.focus(); try { note.setSelectionRange(note.value.length, note.value.length); } catch (_) {} } }
  S.bar.setAttribute('aria-label', T('em_bar', 'Edit mode'));
  scheduleLayout();
  S.sectionRender?.();
}
function onBarClick(event) {
  const t = event.target;
  if (!isEl(t) || !S) return;
  if (t.closest('[data-em-expand]')) { S.phoneBarOpen = true; return render(); }
  if (t.closest('[data-em-collapse]')) { S.phoneBarOpen = false; S.panel = ''; return render(); }
  if (t.closest('[data-em-presentation]')) {
    // The flow's presentation sheet, from the bar: on a phone there is no pill over the flow.
    const flow = editables().find((entry) => entry.kind === 'flow' && flowInfo(entry).ready);
    if (flow) { S.openSheet = flow.target; S.phoneBarOpen = false; render(); scheduleLayout(); }
    return;
  }
  if (t.closest('[data-em-undo]')) return undo();
  if (t.closest('[data-em-redo]')) return redo();
  if (t.closest('[data-em-preview]')) return setPreview(!S.preview);
  if (t.closest('[data-em-exit]')) return stop();
  if (t.closest('[data-em-menu]')) { S.panel = S.panel === 'menu' ? '' : 'menu'; return render(); }
  if (t.closest('[data-em-publish]')) { S.panel = S.panel === 'publish' ? '' : 'publish'; render(); setTimeout(() => S?.bar.querySelector('[data-em-note]')?.focus(), 0); return; }
  if (t.closest('[data-em-confirm-publish]')) { S.pendingNote = S.bar.querySelector('[data-em-note]')?.value || ''; return publish(S.pendingNote); }
  if (t.closest('[data-em-discard]')) { if (window.confirm(T('em_discard_confirm', 'Drop every change in your draft?'))) discard(); return; }
  if (t.closest('[data-em-history-open]')) { S.panel = 'history'; S.history = null; render(); loadHistory().then((list) => { if (S) { S.history = list; render(); } }); return; }
  const keep = t.closest('[data-em-keep]'); if (keep) return resolveConflict(Number(keep.getAttribute('data-em-i')), keep.getAttribute('data-em-keep'));
  const rev = t.closest('[data-em-revert]'); if (rev) { rev.disabled = true; S.barHtml = null; revert(rev.getAttribute('data-em-revert')).then(() => loadHistory()).then((list) => { if (S) { S.history = list; render(); } }); return; }
  const pf = t.closest('[data-em-publish-flow]'); if (pf) { pf.disabled = true; publishFlow(pf.getAttribute('data-em-publish-flow')).then(() => publish(S.pendingNote || ''), (error) => notice(error.message, 'error')); }
}

// ── Living beside dialogs, the dev tray and frames ───────────────────────────────────────────────────────────────

/** An app dialog opening: raise the layer above it. A dev tool's (the dev tray, data-fmr-ignore): pause under it. */
/**
 * A modal app dialog (a flow's window opened with showModal) makes everything outside it inert, edit mode's layer
 * included: drawn on top, yet every click falls through to the dialog's backdrop. So the layer lives inside the topmost
 * open modal dialog while there is one (a popover keeps its own place in the top layer, so it is drawn the same), and
 * goes back to <html> when the dialog closes or is removed.
 */
function homeLayer() {
  if (!S) return;
  const modal = [...document.querySelectorAll('dialog[open]')].filter((d) => !S.layer.contains(d) && !d.hasAttribute('data-fmr-ignore') && (() => { try { return d.matches(':modal'); } catch (_) { return false; } })()).pop();
  const home = modal || document.documentElement;
  if (S.layer.parentNode === home && S.layer.isConnected) return;
  const focused = S.layer.contains(document.activeElement) ? document.activeElement : null;
  home.append(S.layer);
  try { if (!S.layer.matches(':popover-open')) S.layer.showPopover(); } catch (_) {}
  focused?.focus?.();
  scheduleLayout();
}
function watchDialogs() {
  const check = () => {
    if (!S) return;
    const open = [...document.querySelectorAll('dialog[open]')];
    const tool = open.some((dialog) => dialog.hasAttribute('data-fmr-ignore') && !S.layer.contains(dialog));
    if (tool !== !!S.paused) { S.paused = tool; if (tool) { S.selected = null; S.hover = null; } scheduleLayout(); }
    homeLayer();
    if (!tool && open.length) raise();
  };
  const dialogIn = (nodes) => [...nodes].some((n) => n.nodeName === 'DIALOG' || n === S?.layer || (isEl(n) && n.querySelector?.('dialog')));
  const observer = new MutationObserver((records) => { if (!S?.layer.isConnected || records.some((r) => r.target.nodeName === 'DIALOG' || dialogIn(r.addedNodes) || dialogIn(r.removedNodes))) check(); });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  return () => observer.disconnect();
}
function watchPage() {
  const resize = new ResizeObserver(() => scheduleLayout());
  const watched = new Set();
  const refresh = () => {
    for (const entry of editables()) if (!watched.has(entry.el)) { watched.add(entry.el); resize.observe(entry.el); }
    for (const source of registries()) installOn(source.win);
    pushState();
  };
  const offRegistry = new Set();
  const listen = (registry) => { if (offRegistry.has(registry)) return; offRegistry.add(registry); S.cleanups.push(registry.on('*', (detail) => onRegistry(detail))); };
  for (const source of registries()) listen(source.registry);
  const frameHello = () => setTimeout(() => { if (!S) return; for (const source of registries()) listen(source.registry); refresh(); }, 0);
  window.addEventListener('fm:editables-frame', frameHello);
  const timer = setInterval(() => { if (S && !document.hidden) { for (const source of registries()) listen(source.registry); refresh(); scheduleLayout(); } }, 2000);
  refresh();
  return () => { resize.disconnect(); window.removeEventListener('fm:editables-frame', frameHello); clearInterval(timer); };
}
/** Every target the page's editables read: a slot's own, a flow's own and its kind's. */
function editableTargets() {
  return [...new Set(editables().flatMap((entry) => entry.kind === 'flow' ? [entry.target, ...(flowInfo(entry).flow_kind ? [`flows:${flowInfo(entry).flow_kind}`] : [])] : [entry.target]))];
}
function onRegistry(detail) {
  if (!S) return;
  editablesCache = null; // something registered or redrew: read the page again
  if (detail.type === 'registered') {
    const entry = findEntry(detail.target);
    // A flow opening (a modal over the page) takes the stage: the selected button's popup closes rather than sit over it.
    if (entry?.kind === 'flow' && (S.selected || S.hover)) { S.selected = null; S.hover = null; S.pinned = false; render(); }
    if (entry) {
      const kind = entry.kind === 'flow' ? flowInfo(entry).flow_kind : '';
      const targets = kind ? [entry.target, `flows:${kind}`] : [entry.target];
      ensurePublished(targets).then(() => { if (S && entry.kind === 'flow') previewFlow(entry); scheduleLayout(); });
    }
  }
  if (detail.type === 'registered' || detail.type === 'changed' || detail.type === 'unregistered') { pushState(); scheduleLayout(); }
}

/** For the dev tray's issue: the selected target and item, and the draft's size. */
function where() {
  if (!S) return null;
  return { target: S.selected?.target || S.hover?.target || '', item: S.selected?.id || '', changes: S.draft.ops.length };
}

// ── Start and stop ───────────────────────────────────────────────────────────────────────────────────────────────

export async function start({ registry, access, orgId }) {
  if (S) return window.FirstMateEditMode;
  S = {
    registry, access, orgId, orgName: window.Portal?.cfg?.orgName || window.__APP?.orgName || '',
    draft: { revision: 0, destination: 'organization', ops: [], bases: {} }, published: new Map(), unavailable: new Set(), redo: [],
    selected: null, hover: null, preview: false, paused: false, conflicts: [], errors: [], panel: '', notice: null, mine: new Set(),
    flowInfo: new WeakMap(), flowFor: new Map(), newFlows: new Set(), hot: new Map(), installed: new Map(), cleanups: [], lastAt: 0,
    titled: new Set(), covered: new Set()
  };
  document.documentElement.classList.add('fm-em-editing');
  try { sessionStorage.setItem(STORE, '1'); } catch (_) {}
  loadCss();
  buildLayer();
  S.bar.addEventListener('click', onBarClick);
  S.bar.addEventListener('change', (event) => { if (event.target.matches?.('[data-em-dest]')) setDestination(event.target.value); });
  // The note is kept as it is typed: a save landing meanwhile redraws the bar without losing it.
  S.bar.addEventListener('input', (event) => { if (event.target.matches?.('[data-em-note]')) S.pendingNote = event.target.value; });
  S.bars.addEventListener('click', onBarEvent);
  S.bars.addEventListener('change', onBarEvent);
  S.bars.addEventListener('input', (event) => { if (event.target.matches?.('input[type="color"],input[type="number"]')) onBarEvent(event); });
  S.bars.addEventListener('keydown', onBarKey);
  S.bars.addEventListener('focusout', (event) => { const t = event.target; if (t.matches?.('[data-em-size-part][data-em-dirty]') && t.isConnected) { const bar = t.closest('.fm-em-flowbar'); if (bar?._entry) saveCustomSize(bar._entry, t); } });
  for (const type of ['click', 'input', 'change', 'pointerdown', 'keydown']) S.popup.addEventListener(type, onPopupEvent);
  S.layer.addEventListener('click', (event) => {
    const add = event.target.closest?.('[data-em-add]');
    if (add) { const entry = findEntry(add.getAttribute('data-em-add')); if (entry) addItem(entry); return; }
    const chip = event.target.closest?.('[data-em-slot]');
    if (chip) { S.hover = { target: chip.getAttribute('data-em-slot'), id: '' }; scheduleLayout(); }
  });
  // A click outside the popup and the slots unpins the selection.
  const outside = (event) => { if (S?.selected && isEl(event.target) && !S.layer.contains(event.target) && !event.target.closest('[data-fm-editable],[data-fmr-ignore]')) { S.selected = null; render(); } };
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', onKey, true);
  S.cleanups.push(() => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', onKey, true); });
  S.cleanups.push(watchDialogs());
  S.cleanups.push(watchPage());
  const mine = S;
  try { await loadDraft(); } catch (error) { notice(error.message, 'error'); }
  if (S !== mine) return window.FirstMateEditMode; // stopped while starting
  await ensurePublished(editableTargets());
  if (S !== mine) return window.FirstMateEditMode;
  for (const entry of editables()) if (entry.kind === 'flow') previewFlow(entry);
  pushState();
  if (window.PlatformRealtime?.subscribe) S.cleanups.push(window.PlatformRealtime.subscribe(orgId, 'ui_overlays.changed', (event) => { onPublished(event).catch(() => {}); }));
  window.FirstMateEditMode = { stop, where, undo, redo, discard, publish, setPreview, state: () => S && { draft: S.draft, selected: S.selected, preview: S.preview, conflicts: S.conflicts }, select, version: VERSION };
  render();
  announce(T('em_on', 'Edit mode on'));
  return window.FirstMateEditMode;
}

export function stop() {
  if (!S) return;
  const leaving = S;
  leaving.stopping = true;
  saveNow().catch(() => {});
  try { sessionStorage.removeItem(STORE); } catch (_) {}
  for (const off of leaving.installed.values()) off();
  for (const off of leaving.cleanups) { try { off(); } catch (_) {} }
  for (const source of registries()) { try { source.registry._setState({ active: false, previewing: false, drafts: new Map() }); } catch (_) {} }
  // Everything redraws as published: slots resolve without a draft, flows with their published presentation.
  for (const entry of editables()) {
    try {
      if (entry.kind === 'slot') entry.def.preview(null);
      else entry.def.preview(null);
    } catch (_) {}
  }
  clearTimeout(leaving.mutationTimer);
  leaving.layer.remove();
  document.documentElement.classList.remove('fm-em-editing');
  for (const node of leaving.titled) { if (node.hasAttribute('data-fm-em-title')) { if (!node.hasAttribute('title')) node.setAttribute('title', node.getAttribute('data-fm-em-title')); node.removeAttribute('data-fm-em-title'); } }
  S = null;
  if (window.FirstMateEditMode?.stop === stop) delete window.FirstMateEditMode;
  leaving.sectionRender?.();
}

// ── The dev console's Edit mode section ──────────────────────────────────────────────────────────────────────────

export function mountSection(root, ctx, registry) {
  const draw = () => {
    if (!root.isConnected) return;
    const on = !!S;
    const count = S?.draft.ops.length || 0;
    // Drawn only when it changes: a redraw between pointerdown and pointerup replaces the button under the pointer and
    // the click never fires (turning off took two clicks whenever a button was selected: dropping the selection on
    // pointerdown redrew this section).
    const html = `<p class="fm-dc-intro">${esc(T('em_section_intro', 'Change buttons in headers and toolbars, and how flows look, right on the page. Changes stay in your draft until you publish them.'))}</p>
      <div class="fm-dc-row"><span><strong>${esc(T('em_section', 'Edit mode'))}</strong><small>Ctrl+Shift+E</small></span>
        <button type="button" class="fm-dc-btn" data-em-toggle aria-pressed="${on}">${esc(on ? T('em_turn_off', 'Turn off') : T('em_turn_on', 'Turn on'))}</button></div>
      ${on ? `<div class="fm-dc-row"><span>${esc(count === 1 ? T('em_one_change', '1 change') : F('em_n_changes', '{n} changes', { n: count }))}</span>
        <span><button type="button" class="fm-dc-btn" data-em-s-undo${count ? '' : ' disabled'}>${esc(T('em_undo', 'Undo'))}</button>
        <button type="button" class="fm-dc-btn" data-em-s-publish${count ? '' : ' disabled'}>${esc(T('em_publish', 'Publish'))}</button>
        <button type="button" class="fm-dc-btn" data-em-s-history>${esc(T('em_history', 'History'))}</button></span></div>` : ''}`;
    if (root.__emHtml === html) return;
    root.__emHtml = html;
    root.innerHTML = html;
  };
  root.addEventListener('click', (event) => {
    const t = event.target;
    if (t.closest('[data-em-toggle]')) { (S ? Promise.resolve(stop()) : registry.enter()).then(draw, draw); return; }
    if (t.closest('[data-em-s-undo]')) undo();
    if (t.closest('[data-em-s-publish]') && S) { S.panel = 'publish'; render(); }
    if (t.closest('[data-em-s-history]') && S) { S.bar.querySelector('[data-em-menu]')?.click(); S.bar.querySelector('[data-em-history-open]')?.click(); }
  });
  const previous = S?.sectionRender;
  const hook = () => { previous?.(); draw(); };
  if (S) S.sectionRender = hook;
  registry.on('change', () => { if (S && S.sectionRender !== hook) S.sectionRender = hook; draw(); });
  draw();
  return { shown: draw };
}
