/* public/libraries/platform-offline/contracts/canvassing.js
 *
 * Canvassing offline (docs/architecture/offline.md, "What works offline"; docs/architecture/canvassing.md, "Offline").
 *
 * Knocking a door works without a connection. The page makes each knock's `idempotency_key`, and the server answers
 * a knock sent again with the same key with the one it has (`duplicate: true`), so a queued knock arrives once. Knocks
 * go in one scope and are sent in the order they were made. A door the device saw has its id; a door first knocked
 * without a connection has none yet: the knock carries the place (`door: { lat, lng, address }`) and the server
 * finds or makes the door when it arrives. Until then the door is `door_local_<key>` on this device, and a second
 * knock on it sends that id with the same place (the server ignores a `door_local_` id and uses the place).
 *
 * Reads: the outcome list (`/config`), the territories and every area of doors (`/doors?bbox=`) the map read are
 * saved like any read and answered from the device; a knock waiting here shows in them and in the door's own read.
 * The page marks a waiting door or knock with `PlatformOfflineUI.waitingBadge({ record: <door id or knock key> })`.
 *
 * Door-knocking lists: the person's lists (`GET /door-lists?mine=1`) and each list the page opened
 * (`GET /door-lists/:id`, its doors in walking order) are saved reads like the others, so a list opened with a
 * connection works without one. A knock waiting here ticks its door off in them as the server will when it arrives
 * (every open list the door waits on), and moves their progress. Skipping a door or putting it back needs a connection.
 *
 * Promoting a door, setting an appointment (the booking dialog), editing or archiving a door and territories need
 * a connection.
 */
(function () {
  'use strict';

  const CANVASSING = '/v1/canvassing/organizations/:org';
  const LOCAL = 'door_local_';
  const enc = encodeURIComponent;
  const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const text = (value) => String(value == null ? '' : value).trim();
  const number = (value) => (value === '' || value == null ? NaN : Number(value));
  const base = (ctx) => `/v1/canvassing/organizations/${enc(ctx.org)}`;

  async function stableId(prefix, value) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
    let hex = '';
    for (const byte of digest) hex += byte.toString(16).padStart(2, '0');
    return prefix + '_' + hex.slice(0, 24);
  }
  const keyOf = (ctx) => text(ctx.body && ctx.body.idempotency_key);
  const branchOf = (ctx) => text((ctx.body && ctx.body.branch_id) || (ctx.query && ctx.query.branch_id)) || 'default';
  const placeOf = (body) => (isObject(body.door) && Number.isFinite(number(body.door.lat)) && Number.isFinite(number(body.door.lng)) ? body.door : null);
  const localDoorId = (key) => LOCAL + key.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);

  /**
   * A knock this device can keep: it names its key and outcome, and a door the server knows or a place. A door made
   * on this device is named by its place.
   */
  function plainKnock(ctx) {
    const body = ctx.body;
    if (!isObject(body) || !keyOf(ctx) || keyOf(ctx).length > 120 || !text(body.outcome_id)) return false;
    const door = text(body.door_id);
    if (door && !door.startsWith(LOCAL)) return true;
    return !!placeOf(body);
  }

  /** The door as the device last saw it: its own read, a waiting knock's answer, else whichever area holds it. */
  async function knownDoor(ctx, id) {
    if (!id) return null;
    const waiting = (await ctx.queued(id)).filter((entry) => entry.response && entry.response.door && entry.response.door.id === id);
    if (waiting.length) return waiting[waiting.length - 1].response.door;
    const own = await ctx.saved(`${base(ctx)}/doors/${enc(id)}`);
    if (own && own.door) return own.door;
    for (const found of await ctx.find('GET ' + CANVASSING + '/doors')) {
      const door = (Array.isArray(found.json && found.json.doors) ? found.json.doors : []).find((item) => item && item.id === id);
      if (door) return door;
    }
    for (const found of await ctx.find('GET ' + CANVASSING + '/door-lists/:list')) {
      const entry = (Array.isArray(found.json && found.json.entries) ? found.json.entries : []).find((item) => item && item.door_id === id && isObject(item.door));
      if (entry) return entry.door;
    }
    return null;
  }

  /** The outcome as the branch's list names it (any saved read of the config, or a door list's `outcomes`). */
  async function outcomeOf(ctx, id) {
    const lists = [await ctx.saved(`${base(ctx)}/config?branch_id=${enc(branchOf(ctx))}`), await ctx.saved(`${base(ctx)}/config`)];
    for (const found of await ctx.find('GET ' + CANVASSING + '/config')) lists.push(found.json);
    for (const found of await ctx.find('GET ' + CANVASSING + '/doors')) lists.push(found.json);
    for (const found of await ctx.find('GET ' + CANVASSING + '/door-lists/:list')) lists.push(found.json);
    for (const list of lists) {
      const outcome = (Array.isArray(list && list.outcomes) ? list.outcomes : []).find((item) => item && item.id === id);
      if (outcome) return outcome;
    }
    return { id, label: '', color: '' };
  }

  /** The knock and its door as the route answers them, as far as the device can know them. */
  async function madeKnock(ctx) {
    const body = ctx.body, key = keyOf(ctx), at = new Date(ctx.now).toISOString();
    const outcome = await outcomeOf(ctx, text(body.outcome_id));
    const given = text(body.door_id), place = placeOf(body) || {};
    const known = await knownDoor(ctx, given || localDoorId(key));
    const doorId = known ? known.id : given || localDoorId(key);
    const door = Object.assign({
      id: doorId, branch_id: branchOf(ctx), lat: number(place.lat), lng: number(place.lng), address: text(place.address), place_id: text(place.place_id),
      territory_id: '', outcome_id: '', outcome_at: '', knock_count: 0, last_knock_user_id: '', revisit_after: '', do_not_knock: false,
      contact_ids: [], project_id: '', department_ids: [], notes: '', created_by: ctx.user, created_at: at, updated_at: at, archived_at: '', revision: 0,
      outcome_label: '', outcome_color: ''
    }, known || {});
    const knockAt = text(body.at) && Number.isFinite(Date.parse(body.at)) ? new Date(Date.parse(body.at)).toISOString() : at;
    const latest = !door.outcome_at || knockAt >= door.outcome_at;
    const revisit = Number(outcome.revisit_days) > 0 ? new Date(Date.parse(knockAt) + Number(outcome.revisit_days) * 86400000).toISOString() : '';
    const next = Object.assign({}, door, { knock_count: (Number(door.knock_count) || 0) + 1, updated_at: at, revision: (Number(door.revision) || 0) + 1 },
      latest ? { outcome_id: outcome.id, outcome_at: knockAt, last_knock_user_id: ctx.user, revisit_after: revisit, do_not_knock: outcome.do_not_knock === true || door.do_not_knock === true, outcome_label: text(outcome.label), outcome_color: text(outcome.color) } : {});
    const device = isObject(body.device) && Number.isFinite(number(body.device.lat)) && Number.isFinite(number(body.device.lng))
      ? { lat: number(body.device.lat), lng: number(body.device.lng), accuracy_m: Number.isFinite(number(body.device.accuracy_m)) ? number(body.device.accuracy_m) : null } : null;
    // As the route: the lead the door already was, and the list the rep was working (else the first the door waits on).
    const waitingOn = [...(await listsWaitingOn(ctx, next.id))];
    const wanted = text(body.list_id);
    const knock = {
      id: await stableId('knock', `${ctx.org}:${key}`), door_id: next.id, branch_id: next.branch_id, user_id: ctx.user, at: knockAt, outcome_id: outcome.id,
      note: text(body.note).slice(0, 4000), contact_id: '', event_id: text(body.event_id), device, distance_m: null, created_at: at,
      list_id: waitingOn.includes(wanted) ? wanted : waitingOn[0] || '', lead_project_id: text(door.project_id)
    };
    return { ok: true, door: next, knock, duplicate: false };
  }

  /** A saved read of one door-knocking list with the door ticked off (a pending entry only, as the server does). */
  function tickedList(json, door, knock) {
    if (!json || !isObject(json.list) || !Array.isArray(json.entries) || json.list.status === 'archived') return json;
    if (!json.entries.some((entry) => entry && entry.door_id === door.id && entry.state === 'pending')) return json;
    const entries = json.entries.map((entry) => (entry && entry.door_id === door.id && entry.state === 'pending'
      ? Object.assign({}, entry, { state: 'knocked', knock_id: knock.id, outcome_id: knock.outcome_id, knocked_at: knock.at, knocked_by: knock.user_id, door: Object.assign({}, entry.door || {}, door) })
      : entry));
    const progress = { total: 0, knocked: 0, skipped: 0, remaining: 0 };
    for (const entry of entries) {
      if (!entry) continue;
      progress.total += 1;
      if (entry.state === 'knocked') progress.knocked += 1;
      else if (entry.state === 'skipped') progress.skipped += 1;
      else progress.remaining += 1;
    }
    return Object.assign({}, json, { list: Object.assign({}, json.list, { progress }), entries });
  }

  /** The ids of the open lists, as saved here, on which the door still waits to be knocked. */
  async function listsWaitingOn(ctx, doorId) {
    const ids = new Set();
    if (!doorId || doorId.startsWith(LOCAL)) return ids;
    for (const found of await ctx.find('GET ' + CANVASSING + '/door-lists/:list')) {
      const json = found.json;
      if (!json || !isObject(json.list) || json.list.status === 'archived' || !Array.isArray(json.entries)) continue;
      if (json.entries.some((entry) => entry && entry.door_id === doorId && entry.state === 'pending')) ids.add(text(json.list.id));
    }
    return ids;
  }

  /** Whether a door list asked with these filters shows the door. */
  function listShows(read, door) {
    const query = read.query || {};
    if (text(query.branch_id || 'default') !== text(door.branch_id || 'default')) return false;
    const ids = text(query.ids).split(',').map(text).filter(Boolean);
    if (ids.length) return ids.includes(door.id);
    if (text(query.territory_id)) return text(query.territory_id) === text(door.territory_id);
    const box = text(query.bbox).split(',').map(Number);
    if (box.length !== 4 || box.some((part) => !Number.isFinite(part))) return false;
    const [south, west, north, east] = box;
    const inLng = west <= east ? door.lng >= west && door.lng <= east : door.lng >= west || door.lng <= east;
    return door.lat >= south && door.lat <= north && inLng;
  }

  FMOffline.contracts.add({
    id: 'canvassing',
    writes: [
      {
        id: 'knock.record',
        match: 'POST ' + CANVASSING + '/knocks',
        when: plainKnock,
        // A knock the server refuses (a retired outcome) holds none of the others.
        kind: 'action',
        // In the order the rep knocked, every door in one line.
        scope: (ctx) => 'canvassing:' + branchOf(ctx),
        records: (ctx) => {
          const door = text(ctx.body.door_id) || localDoorId(keyOf(ctx));
          return [keyOf(ctx), door];
        },
        label: (ctx) => FMOffline.label('sync_canvassing_knock', 'Knock', text(placeOf(ctx.body) && ctx.body.door.address) || text(ctx.body.outcome_id)),
        respond: (ctx) => madeKnock(ctx),
        effects: async (ctx) => {
          const { door, knock } = ctx.response;
          const waitingOn = await listsWaitingOn(ctx, door.id);
          const listEffects = waitingOn.size ? [
            {
              match: 'GET ' + CANVASSING + '/door-lists/:list', when: (m) => waitingOn.has(m.list),
              apply: (json) => tickedList(json, door, knock)
            },
            {
              match: 'GET ' + CANVASSING + '/door-lists',
              apply: (json) => (json && Array.isArray(json.lists) ? Object.assign({}, json, {
                lists: json.lists.map((list) => {
                  if (!list || !waitingOn.has(text(list.id)) || !isObject(list.progress)) return list;
                  const progress = list.progress;
                  return Object.assign({}, list, { progress: Object.assign({}, progress, { knocked: (Number(progress.knocked) || 0) + 1, remaining: Math.max(0, (Number(progress.remaining) || 0) - 1) }) });
                })
              }) : json)
            }
          ] : [];
          return [
            ...listEffects,
            {
              match: 'GET ' + CANVASSING + '/doors/:door', when: (m) => m.door === door.id,
              seed: () => ({ ok: true, door, knocks: [knock] }),
              apply: (json) => (json && isObject(json.door) ? Object.assign({}, json, {
                door: Object.assign({}, json.door, door, { revision: Math.max(Number(json.door.revision) || 0, Number(door.revision) || 0) }),
                knocks: [knock, ...(Array.isArray(json.knocks) ? json.knocks.filter((item) => item && item.id !== knock.id) : [])]
              }) : json)
            },
            {
              match: 'GET ' + CANVASSING + '/doors', when: (m, read) => listShows(read, door),
              apply: (json) => {
                if (!json || !Array.isArray(json.doors)) return json;
                const others = json.doors.filter((item) => item && item.id !== door.id);
                const before = json.doors.find((item) => item && item.id === door.id);
                return Object.assign({}, json, { doors: [Object.assign({}, before || {}, door), ...others] });
              }
            }
          ];
        }
      }
    ]
  });
})();
