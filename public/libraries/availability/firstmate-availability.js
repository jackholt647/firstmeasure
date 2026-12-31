/*
 * FirstMateAvailability: the browser side of the one availability model (docs/architecture/assignee-base.md,
 * "Availability"; server: v1/assignees/availability.ts). Reads `assignee-availability.entries` / `.effective` and
 * writes with `assignees.availability.save` / `.remove`. Every screen that shows or changes when people work goes
 * through here: the scheduling resource rows, People's Availability section and the day view.
 *
 * After any write it dispatches `fm:availability:changed` on window ({ detail: { orgId } }).
 */
(function () {
  'use strict';
  if (window.FirstMateAvailability) return;
  const T = (key, fallback) => globalThis.PlatformLanguage?.text?.('availability', key, fallback) ?? fallback;
  const clean = (value) => String(value ?? '').trim();
  const target = (orgId) => ({ scope: 'organization', organizationId: orgId });
  const uid = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const unwrap = (response, fallback) => {
    const result = response?.result || response;
    if (result?.status && !['ready', 'succeeded'].includes(result.status)) throw new Error(result.message || result.error?.message || fallback);
    return result?.value;
  };

  const effectiveCache = new Map(); // `${orgId}|${args}` -> Promise
  const entriesCache = new Map(); // orgId -> Promise
  const settled = new Map(); // `${orgId}|date` -> value, for synchronous reads
  function forget(orgId) {
    for (const key of [...effectiveCache.keys()]) if (key.startsWith(`${orgId}|`)) effectiveCache.delete(key);
    for (const key of [...settled.keys()]) if (key.startsWith(`${orgId}|`)) settled.delete(key);
    entriesCache.delete(orgId);
  }
  function changed(orgId) {
    forget(orgId);
    window.dispatchEvent(new CustomEvent('fm:availability:changed', { detail: { orgId } }));
  }

  async function entries(orgId, { force = false } = {}) {
    if (force) entriesCache.delete(orgId);
    if (!entriesCache.has(orgId)) {
      const pending = window.PlatformAPI.publication.read(orgId, { provider: 'assignee-availability', export: 'entries', target: target(orgId) })
        .then((response) => (Array.isArray(unwrap(response, T('load_failed', 'Availability could not be loaded.'))) ? unwrap(response) : []));
      pending.catch(() => entriesCache.delete(orgId));
      entriesCache.set(orgId, pending);
    }
    return entriesCache.get(orgId);
  }
  /** Effective availability: `{ date }` for a local day or `{ from, until }`; optionally `assignees` or `target`. */
  async function effective(orgId, args = {}, { force = false } = {}) {
    const key = `${orgId}|${JSON.stringify(args)}`;
    if (force) effectiveCache.delete(key);
    if (!effectiveCache.has(key)) {
      const pending = window.PlatformAPI.publication.read(orgId, { provider: 'assignee-availability', export: 'effective', target: target(orgId), args })
        .then((response) => {
          const value = unwrap(response, T('load_failed', 'Availability could not be loaded.')) || { rows: [] };
          if (args.date && Object.keys(args).length === 1) settled.set(`${orgId}|${args.date}`, value);
          return value;
        });
      pending.catch(() => effectiveCache.delete(key));
      effectiveCache.set(key, pending);
    }
    return effectiveCache.get(key);
  }
  /**
   * Synchronous read for drawing: the effective row of an assignee (by key, or by bare id) on a local date, or
   * `undefined` while that date loads. The load is started and `onLoad` runs when it lands.
   */
  function rowOn(orgId, idOrKey, date, onLoad) {
    const value = settled.get(`${orgId}|${date}`);
    if (!value) {
      effective(orgId, { date }).then(() => onLoad?.()).catch(() => {});
      return undefined;
    }
    const wanted = clean(idOrKey);
    const rows = value.rows || [];
    if (wanted.includes(':')) return rows.find((row) => row.assignee_id === wanted) || null;
    // A bare id: a person first, then a group, then a company (the order the old scheduling settings resolved them).
    for (const kind of ['organization_user', 'resource_group', 'organization_connection']) {
      const row = rows.find((candidate) => candidate.assignee_id === `${kind}:${wanted}`);
      if (row) return row;
    }
    return null;
  }

  async function save(orgId, entry) {
    const response = await window.PlatformAPI.publication.invoke(orgId, 'assignees.availability.save', target(orgId), entry, { idempotencyKey: uid() });
    const value = unwrap(response, T('save_failed', 'Availability was not saved.'));
    changed(orgId);
    return value;
  }
  async function remove(orgId, id) {
    const response = await window.PlatformAPI.publication.invoke(orgId, 'assignees.availability.remove', target(orgId), { id }, { idempotencyKey: uid() });
    const value = unwrap(response, T('save_failed', 'Availability was not saved.'));
    changed(orgId);
    return value;
  }

  const blockCoversDay = (entry, date) => entry.kind === 'block' && entry.all_day && entry.start_date <= date && date <= (entry.end_date || entry.start_date);
  /**
   * Flip one assignee for one local day. Off because of a one-day block of their own: the block goes. Off for any
   * other reason (hours, a wider block): that day gets working hours of their own. On: a one-day block of their own.
   */
  async function toggleDay(orgId, key, date) {
    const row = rowOn(orgId, key, date) ?? (await effective(orgId, { date })).rows.find((candidate) => candidate.assignee_id === key);
    const own = (await entries(orgId)).filter((entry) => entry.target.kind === 'assignee' && entry.target.id === key);
    if (row && row.status === 'off') {
      const single = own.find((entry) => blockCoversDay(entry, date) && entry.start_date === date && (entry.end_date || entry.start_date) === date);
      if (single) return remove(orgId, single.id);
      const dayHours = own.find((entry) => entry.kind === 'day_hours' && entry.date === date);
      if (dayHours) return remove(orgId, dayHours.id);
      return save(orgId, { kind: 'day_hours', target: { kind: 'assignee', id: key }, date, ranges: [{ start: '00:00', end: '24:00' }] });
    }
    const dayHours = own.find((entry) => entry.kind === 'day_hours' && entry.date === date);
    if (dayHours) await remove(orgId, dayHours.id);
    return save(orgId, { kind: 'block', target: { kind: 'assignee', id: key }, all_day: true, start_date: date, end_date: date, category: 'day_off', reason: T('day_off', 'Day off') });
  }

  /** Makes one assignee's day off (`off`) or a working one, whatever it is now. */
  async function setDay(orgId, key, date, off) {
    // Two steps at most: a working day given over a weekend is taken away before the day is blocked.
    for (let step = 0; step < 2; step += 1) {
      const row = (await effective(orgId, { date })).rows.find((candidate) => candidate.assignee_id === key);
      if ((row?.status === 'off') === off) return;
      await toggleDay(orgId, key, date);
    }
  }
  /** Flips a day and puts it on the undo list; the answer says what the day is now, and takes it back with `undo`. */
  async function flipDay(orgId, key, date, { label = '' } = {}) {
    const row = (await effective(orgId, { date })).rows.find((candidate) => candidate.assignee_id === key), off = row?.status !== 'off';
    await setDay(orgId, key, date, off);
    const undo = () => setDay(orgId, key, date, !off), redo = () => setDay(orgId, key, date, off);
    window.PlatformUndo?.record?.({ label:label || T('day_off', 'Day off'), scope:'scheduling', undo, redo });
    return { off, undo:() => (window.PlatformUndo?.record ? window.PlatformUndo.undo() : undo()) };
  }

  // ---- One person's block on one day: all day, or part of it, in the company's time zone ----
  const pad = (n) => String(n).padStart(2, '0');
  const companyDate = (value) => new (window.FirstMateCompanyTime?.Date || Date)(value);
  const localKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const clockOf = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const nextDay = (date) => { const d = companyDate(`${date}T12:00:00`); d.setDate(d.getDate() + 1); return localKey(d); };
  /**
   * The assignee's own block of one local day, as the Block popover edits it: { entry, allDay, start, end } (start ''
   * from the start of the day, end '' to its end), or null. A wider block (several days, a group's) is not one.
   */
  async function dayBlock(orgId, key, date) {
    const own = (await entries(orgId)).filter((entry) => entry.kind === 'block' && entry.target.kind === 'assignee' && entry.target.id === key);
    for (const entry of own) {
      if (entry.all_day) { if (entry.start_date === date && (entry.end_date || entry.start_date) === date) return { entry, allDay: true, start: '', end: '' }; continue; }
      const from = companyDate(entry.from), until = companyDate(entry.until);
      if (localKey(from) !== date) continue;
      const endsAtMidnight = localKey(until) === nextDay(date) && clockOf(until) === '00:00';
      if (localKey(until) !== date && !endsAtMidnight) continue;
      return { entry, allDay: false, start: clockOf(from) === '00:00' ? '' : clockOf(from), end: endsAtMidnight ? '' : clockOf(until) };
    }
    return null;
  }
  /**
   * Blocks one assignee for one local day: all day, or from `start` (empty: the start of the day) to `end` (empty: its
   * end). Saved as one entry (the server stores part of a day as its exact interval); `id` and `revision` change one.
   */
  async function blockDay(orgId, key, date, { allDay = true, start = '', end = '', id = '', revision = 0 } = {}) {
    const own = (await entries(orgId)).filter((entry) => entry.kind === 'day_hours' && entry.target.kind === 'assignee' && entry.target.id === key && entry.date === date);
    for (const entry of own) await remove(orgId, entry.id);
    const whole = allDay || (!start && !end);
    return save(orgId, {
      ...(id ? { id, ...(revision ? { expected_revision: revision } : {}) } : {}),
      kind: 'block', target: { kind: 'assignee', id: key }, category: 'day_off', reason: T('day_off', 'Day off'),
      ...(whole ? { all_day: true, start_date: date, end_date: date } : { all_day: false, date, ...(start ? { start } : {}), ...(end ? { end } : {}) })
    });
  }

  const api = window.FirstMateAvailability = { entries, effective, rowOn, save, remove, toggleDay, setDay, flipDay, dayBlock, blockDay, forget, changed, T };
  window.dispatchEvent(new CustomEvent('fm:availability:ready'));
})();
