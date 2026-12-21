/* public/libraries/dev-console/tracker-client.js
 *
 * The dev tray's link to Tracker (tracker.1m8.ai), straight from the page (docs/architecture/dev-console.md, "Quick
 * tray"). Tracker's web session is a SameSite=Lax cookie on its own origin and its API answers any origin without
 * credentials, so the portal cannot use that session: the tray signs in once per device (POST /auth/login with
 * { token: true }, Tracker's app sign-in) and sends the app token as a bearer. The token is kept in this browser's
 * localStorage on the development origin only; Sign out forgets it. Nothing passes through FirstMate's servers.
 */
export const TRACKER = 'https://tracker.1m8.ai';
export const DEFAULT_WORKSPACE = 'General platform work';
const STORE = 'fm-dev-tray-tracker';

export class TrackerError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function read(storage) { try { return JSON.parse(storage?.getItem(STORE) || 'null'); } catch (_) { return null; } }
function write(storage, value) { try { value ? storage?.setItem(STORE, JSON.stringify(value)) : storage?.removeItem(STORE); } catch (_) {} }

/** { fetch, storage, base } are injectable for tests. */
export function trackerClient({ fetch: doFetch = (...a) => fetch(...a), storage = globalThis.localStorage, base = TRACKER } = {}) {
  let session = read(storage);
  async function call(method, path, { body, raw, type } = {}) {
    const headers = { Accept: 'application/json' };
    if (session?.token) headers.Authorization = `Bearer ${session.token}`;
    if (raw) headers['Content-Type'] = type || 'application/octet-stream';
    else if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await doFetch(`${base}/api/v1${path}`, { method, headers, credentials: 'omit', cache: 'no-store', body: raw || (body === undefined ? undefined : JSON.stringify(body)) });
    } catch (_) { throw new TrackerError(0, 'Tracker could not be reached. Check the connection.'); }
    const text = await response.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch (_) {}
    if (response.status === 401 && path !== '/auth/login') { session = null; write(storage, null); }
    if (!response.ok) throw new TrackerError(response.status, String(data?.error || data?.message || `Tracker answered ${response.status}`));
    return data;
  }
  return {
    get signedIn() { return !!session?.token; },
    get user() { return session?.user || null; },
    async signIn(email, password, label = 'FirstMate dev tray') {
      const data = await call('POST', '/auth/login', { body: { email, password, token: true, label } });
      if (!data?.token) throw new TrackerError(500, 'Tracker did not return a sign-in token.');
      session = { token: data.token, user: { id: data.user?.id, name: data.user?.name || email, email: data.user?.email || email } };
      write(storage, session);
      return session.user;
    },
    async signOut() {
      try { if (session?.token) await call('POST', '/auth/logout', { body: {} }); } catch (_) {}
      session = null; write(storage, null);
    },
    /** Workspaces (projects of kind workspace), General platform work first. */
    async workspaces() {
      const list = (await call('GET', '/projects')) || [];
      return list.filter((p) => p && p.kind === 'workspace' && !p.archived_at)
        .sort((a, b) => (b.name === DEFAULT_WORKSPACE) - (a.name === DEFAULT_WORKSPACE) || String(a.name).localeCompare(String(b.name)));
    },
    /** open: not completed or canceled. done: closed ones updated in the last `days` days. */
    async issues(workspaceId, which = 'open', { days = 7, now = Date.now() } = {}) {
      const q = new URLSearchParams({ project: workspaceId });
      if (which === 'done') { q.set('status', 'closed'); q.set('updated_since', new Date(now - days * 864e5).toISOString()); }
      else q.set('status', 'open');
      return (await call('GET', `/issues?${q}`)) || [];
    },
    issue: (key) => call('GET', `/issues/${encodeURIComponent(key)}`),
    comments: (key) => call('GET', `/issues/${encodeURIComponent(key)}/comments`),
    /** Uploads one image; X-Filename is not allowed cross-origin, so Tracker names it from the type. */
    upload: (blob) => call('POST', '/uploads', { raw: blob, type: blob.type || 'image/jpeg' }),
    create: (input) => call('POST', '/issues', { body: input }),
    /** Fields of an issue (a queued issue's description, before a worker has read it). */
    update: (key, fields) => call('PATCH', `/issues/${encodeURIComponent(key)}`, { body: fields }),
    /** What the main Tracker app's reply box sends: a comment its agent always sees (added to a live run, or the last
     * session continues with it). */
    reply: (key, body) => call('POST', `/issues/${encodeURIComponent(key)}/reply`, { body: { body } })
  };
}

/**
 * What Go sends. What is typed (often dictated) is always the description, never the title: the issue goes untitled
 * and Tracker's titler names it, as Tracker's own quick add does. The screenshot and where it was filed from follow.
 */
export function composeIssue(text, { workspaceId, screenshotUrl = '', screenshotUrls = [], page = '', viewport = '', app = '', setup = null, editMode = null } = {}) {
  const body = String(text || '').trim();
  const context = [page && `Page: ${page}`, viewport && `Screen: ${viewport}`, app && `App: ${app}`].filter(Boolean).join(' · ');
  // The setup on screen, in the form the Tracker router reads to show the working spinner in it at once
  // (docs/architecture/guided-experiences.md, "Editing a setup live").
  const setupLine = setup?.id ? `Setup: \`${setup.id}${setup.step ? `/${setup.step}` : ''}\`${setup.page ? ` (page \`${setup.page}\`)` : ''}` : '';
  // Edit mode on while filing (docs/architecture/edit-mode.md): what was selected and the size of the draft.
  const editLine = editMode ? `Edit mode: \`${[editMode.target, editMode.item].filter(Boolean).join('/') || 'nothing selected'}\`, draft: ${Number(editMode.changes) || 0} changes` : '';
  const parts = [body, setupLine, editLine, ...[screenshotUrl, ...screenshotUrls].filter(Boolean).map((url) => `![Screenshot](${url})`), context ? `_Filed from the dev tray. ${context}_` : ''].filter(Boolean);
  return { project: workspaceId, status: 'Ready', description: parts.join('\n\n') };
}

/** Issues filed and not yet picked up (Ready, or one the tray is still filing). */
export const isQueued = (issue) => !!issue?.pending || issue?.status?.category === 'unstarted';
export const QUEUED = 'Queued';
/**
 * Issues grouped by stage: Queued first (what was just filed, newest filed first, so the latest is on top), then
 * started, backlog, anything else, most recently changed first within one.
 */
export function groupIssues(issues) {
  const rank = (issue) => (isQueued(issue) ? 0 : ({ started: 1, backlog: 2 }[issue.status?.category] ?? 3));
  const groups = new Map();
  const order = (a, b) => rank(a) - rank(b)
    || (rank(a) === 0 ? String(b.created_at || b.updated_at || '').localeCompare(String(a.created_at || a.updated_at || '')) : String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  for (const issue of [...issues].sort(order)) {
    if (isQueued(issue)) {
      if (!groups.has(QUEUED)) groups.set(QUEUED, { name: QUEUED, color: '#2e90fa', issues: [] });
      groups.get(QUEUED).issues.push(issue); continue;
    }
    const name = issue.status?.name || 'No stage';
    if (!groups.has(name)) groups.set(name, { name, color: issue.status?.color || '', issues: [] });
    groups.get(name).issues.push(issue);
  }
  return [...groups.values()];
}
