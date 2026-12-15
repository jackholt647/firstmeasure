/* libraries/canvassing-api/canvassing-api.js
 * Browser client for /v1/canvassing (docs/architecture/canvassing.md, "Routes").
 *
 * window.CanvassingAPI is the one way browser code talks to the canvassing routes. Every call names the
 * organization; the branch is `branch_id` (query for reads, body for writes), default "default". Requests go
 * through PlatformAPI.fetch when the page has it (shared reads: identical GETs in flight are one request).
 * The server owns project_id, knock_count, outcome_*, created_by and revision: nothing here sends them.
 */
(function(){
  const root = window;
  const APP = root.__APP || {};
  const state = { baseUrl: '' };

  const cleanText = (value) => String(value ?? '').trim();
  const enc = (value) => encodeURIComponent(cleanText(value));

  function baseUrl(){
    if (!state.baseUrl) state.baseUrl = cleanText(APP.canvassingApiBase || `${location.origin}/v1/canvassing`).replace(/\/+$/, '');
    return state.baseUrl;
  }

  function configure(options = {}){
    if (options.baseUrl) state.baseUrl = cleanText(options.baseUrl).replace(/\/+$/, '');
    return api;
  }

  function cookieValue(name){
    const target = `${encodeURIComponent(name)}=`;
    return document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(target))?.slice(target.length) || '';
  }

  function csrfToken(){
    const sessionName = cleanText(APP.platformSessionCookieName || 'fm_platform_session');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionName)) return '';
    try { return decodeURIComponent(cookieValue(`${sessionName}_csrf`) || ''); } catch { return ''; }
  }

  function query(params = {}){
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value == null || value === '' || value === false) continue;
      search.set(key, value === true ? '1' : String(value));
    }
    const text = search.toString();
    return text ? `?${text}` : '';
  }

  async function request(path, options = {}){
    const method = cleanText(options.method || 'GET').toUpperCase();
    const hasBody = options.body != null;
    const headers = { Accept: 'application/json', ...(hasBody ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
    const csrf = csrfToken();
    if (csrf && !['GET', 'HEAD'].includes(method)) headers['X-Platform-CSRF'] = csrf;
    const doFetch = root.PlatformAPI?.fetch || root.fetch.bind(root);
    const res = await doFetch(`${baseUrl()}${path}`, {
      method,
      headers,
      body: hasBody ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
      credentials: 'include',
      signal: options.signal
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok || data?.ok === false) {
      const error = new Error(cleanText(data?.message || data?.error) || `Canvassing request failed (${res.status})`);
      error.status = res.status;
      error.code = cleanText(data?.error || data?.code);
      error.data = data;
      throw error;
    }
    return data || {};
  }

  const org = (orgId, suffix = '') => `/organizations/${enc(orgId)}${suffix}`;
  const branchOf = (options) => cleanText(options?.branchId || options?.branch_id) || 'default';
  const withBranch = (body, options) => ({ ...(body || {}), branch_id: branchOf(options) });

  /** A key made on the device, so a knock sent twice (a retry, an offline replay) is one knock. */
  function idempotencyKey(){
    if (root.crypto?.randomUUID) return `knock_${root.crypto.randomUUID()}`;
    return `knock_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }

  const config = {
    get(orgId, options = {}){ return request(org(orgId, `/config${query({ branch_id: branchOf(options) })}`), options); },
    /** { outcomes?, enabled? } → the branch module. Needs manage_company_settings. */
    save(orgId, patch = {}, options = {}){ return request(org(orgId, '/config'), { method: 'PUT', body: withBranch(patch, options) }); }
  };

  const doors = {
    /** bbox [south, west, north, east]; filters { outcome, user, territory_id, since, due, include_archived }. */
    list(orgId, bbox, filters = {}, options = {}){
      const box = Array.isArray(bbox) ? bbox.map((n) => Number(n).toFixed(6)).join(',') : cleanText(bbox);
      return request(org(orgId, `/doors${query({ bbox: box, branch_id: branchOf(options), ...filters })}`), options);
    },
    get(orgId, doorId, options = {}){ return request(org(orgId, `/doors/${enc(doorId)}${query({ branch_id: branchOf(options) })}`), options); },
    patch(orgId, doorId, patch = {}, options = {}){ return request(org(orgId, `/doors/${enc(doorId)}`), { method: 'PATCH', body: withBranch(patch, options) }); },
    archive(orgId, doorId, options = {}){ return request(org(orgId, `/doors/${enc(doorId)}${query({ branch_id: branchOf(options) })}`), { method: 'DELETE' }); },
    promote(orgId, doorId, lead = {}, options = {}){ return request(org(orgId, `/doors/${enc(doorId)}/promote`), { method: 'POST', body: withBranch(lead, options) }); }
  };

  const knocks = {
    /**
     * { door_id? | door: { lat, lng, address, place_id }, outcome_id, note?, contact?, device?, at?, list_id? } → { door, knock, duplicate }.
     * `list_id` names the door-knocking list the rep is working; the server ticks the door off every open list it waits on either way.
     */
    create(orgId, knock = {}, options = {}){
      const { list_id: listId, ...rest } = knock || {};
      const body = withBranch({ ...rest, ...(cleanText(listId) ? { list_id: cleanText(listId) } : {}), idempotency_key: cleanText(rest.idempotency_key) || idempotencyKey() }, options);
      return request(org(orgId, '/knocks'), { method: 'POST', body });
    }
  };

  /** Door-knocking lists (canvassing/lists.ts): leads to knock, in walking order, given to a person or a group. */
  const doorLists = {
    /** { mine, branchId, status } → { lists: [{ id, name, assignee_refs, scheduled_on, status, revision, progress: { total, knocked, skipped, remaining } }] }. */
    list(orgId, options = {}){ return request(org(orgId, `/door-lists${query({ branch_id: branchOf(options), mine: options.mine ? '1' : '', status: options.status })}`), options); },
    /** → { list, entries: [{ door_id, position, label, state, ..., door }], outcomes }, entries in walking order. */
    read(orgId, listId, options = {}){ return request(org(orgId, `/door-lists/${enc(listId)}${query({ branch_id: branchOf(options) })}`), options); },
    /** → { assignees: [{ key, kind, name, ... }] }: the people and groups a list can be given to (names for list rows). */
    assignees(orgId, options = {}){ return request(org(orgId, `/door-lists/assignees${query({ branch_id: branchOf(options) })}`), options); },
    /** state "skipped" (pass a door over) or "pending" (put it back); a knocked door stays knocked. Answers as read(). */
    setEntry(orgId, listId, doorId, state, options = {}){
      return request(org(orgId, `/door-lists/${enc(listId)}/entries/${enc(doorId)}`), { method: 'PATCH', body: withBranch({ state: cleanText(state) }, options) });
    }
  };

  const territories = {
    list(orgId, options = {}){ return request(org(orgId, `/territories${query({ branch_id: branchOf(options), status: options.status })}`), options); },
    create(orgId, territory = {}, options = {}){ return request(org(orgId, '/territories'), { method: 'POST', body: withBranch(territory, options) }); },
    patch(orgId, territoryId, patch = {}, options = {}){ return request(org(orgId, `/territories/${enc(territoryId)}`), { method: 'PATCH', body: withBranch(patch, options) }); },
    archive(orgId, territoryId, options = {}){ return request(org(orgId, `/territories/${enc(territoryId)}${query({ branch_id: branchOf(options) })}`), { method: 'DELETE' }); }
  };

  const team = {
    /** { branchId, since } → { since, people: [{ user_id, name, knocks, doors, conversations, appointments, last_knock_at }] } (since: an ISO time; default today). */
    list(orgId, options = {}){ return request(org(orgId, `/team${query({ branch_id: branchOf(options), since: options.since })}`), options); }
  };

  const api = { configure, baseUrl, request, idempotencyKey, config, doors, knocks, territories, team, doorLists };
  root.CanvassingAPI = api;
})();
