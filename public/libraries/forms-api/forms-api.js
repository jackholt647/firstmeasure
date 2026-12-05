/* libraries/forms-api/forms-api.js
 * Authenticated browser client for /v1/forms: the forms library, the form
 * editor's draft preview transport, publishing and submissions.
 *
 * The public embed (libraries/forms-embed) talks to /v1/forms/public/* on its
 * own and never loads this file.
 */
(function(){
  const root = window;
  const APP = root.__APP || {};
  const state = { baseUrl: '' };

  function cleanText(value){ return String(value ?? '').trim(); }

  function baseUrl(){
    if (!state.baseUrl) state.baseUrl = cleanText(APP.formsApiBase || `${location.origin}/v1/forms`).replace(/\/+$/, '');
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
    try {
      return decodeURIComponent(cookieValue(sessionName + '_csrf') || '');
    } catch {
      return '';
    }
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * A 502/503/504 means the request never reached an application server (a node is
   * restarting behind the load balancer), so it is safe to send again. Calls that
   * create something pass `retry: false`.
   */
  async function request(path, options = {}){
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await send(path, options);
      } catch (error) {
        if (![502, 503, 504].includes(error.status) || options.retry === false || attempt >= 3) throw error;
        await wait(900 * (attempt + 1));
      }
    }
  }

  async function send(path, options = {}){
    const method = cleanText(options.method || 'GET').toUpperCase();
    const headers = { Accept: 'application/json', ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}) };
    const csrf = csrfToken();
    if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method)) headers['X-Platform-CSRF'] = csrf;
    const res = await (globalThis.PlatformAPI?.fetch || fetch)(`${baseUrl()}/${cleanText(path).replace(/^\/+/, '')}`, {
      method,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: 'no-store',
      credentials: 'include',
      headers
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch(e) {}
    if (!res.ok || data?.ok === false) {
      const error = new Error(cleanText(data?.message || data?.error) || ([502, 503, 504].includes(res.status) ? 'The server is restarting. Please try again in a moment.' : `Forms request failed (${res.status})`));
      error.status = res.status;
      error.code = cleanText(data?.error);
      error.data = data;
      error.issues = Array.isArray(data?.details?.issues) ? data.details.issues : [];
      throw error;
    }
    return data;
  }

  const enc = (value) => encodeURIComponent(cleanText(value));
  const org = (orgId) => `organizations/${enc(orgId)}`;

  const api = {
    configure,
    baseUrl,
    request,
    context: (orgId) => request(`${org(orgId)}/context`),
    list: (orgId) => request(`${org(orgId)}/forms`).then((data) => data.forms || []),
    get: (orgId, formId) => request(`${org(orgId)}/forms/${enc(formId)}`).then((data) => data.form),
    create: (orgId, input = {}) => request(`${org(orgId)}/forms`, { method: 'POST', body: input, retry: false }).then((data) => data.form),
    update: (orgId, formId, patch = {}) => request(`${org(orgId)}/forms/${enc(formId)}`, { method: 'PATCH', body: patch }).then((data) => data.form),
    publish: (orgId, formId, expectedRevision) => request(`${org(orgId)}/forms/${enc(formId)}/publish`, { method: 'POST', body: expectedRevision ? { expected_revision: expectedRevision } : {} }).then((data) => data.form),
    duplicate: (orgId, formId) => request(`${org(orgId)}/forms/${enc(formId)}/duplicate`, { method: 'POST', body: {}, retry: false }).then((data) => data.form),
    remove: (orgId, formId) => request(`${org(orgId)}/forms/${enc(formId)}`, { method: 'DELETE' }),
    rotateKey: (orgId, formId) => request(`${org(orgId)}/forms/${enc(formId)}/rotate-key`, { method: 'POST', body: {} }).then((data) => data.form),
    submissions: (orgId, formId) => request(`${org(orgId)}/forms/${enc(formId)}/submissions`).then((data) => data.submissions || []),
    insights: (orgId, formId) => request(`${org(orgId)}/forms/${enc(formId)}/insights`),
    /** The private assistant conversation about one form (the editor's AI tab). */
    conversation: (orgId, formId) => request(`${org(orgId)}/forms/${enc(formId)}/conversation`, { method: 'POST', body: {} }),
    /** Staff entry: published forms offered in the New menu, filled in by a signed-in person. */
    staff: {
      list: (orgId) => request(`${org(orgId)}/staff-forms`).then((data) => data.forms || []),
      get: (orgId, formId) => request(`${org(orgId)}/staff-forms/${enc(formId)}`).then((data) => data.form),
      availability: (orgId, formId, query = {}) => request(`${org(orgId)}/staff-forms/${enc(formId)}/availability?${new URLSearchParams(query)}`),
      measurement: (orgId, formId, input) => request(`${org(orgId)}/staff-forms/${enc(formId)}/measurement`, { method: 'POST', body: input }),
      // The submission id makes a resend land on the same lead, so a retry is safe.
      submit: (orgId, formId, input) => request(`${org(orgId)}/staff-forms/${enc(formId)}/submit`, { method: 'POST', body: input })
    },
    /** Transport the embed uses to run an unsaved draft inside the editor. */
    preview: {
      measurement: (orgId, input) => request(`${org(orgId)}/preview/measurement`, { method: 'POST', body: input }),
      availability: (orgId, input) => request(`${org(orgId)}/preview/availability`, { method: 'POST', body: input }),
      submit: (orgId, input) => request(`${org(orgId)}/preview/submit`, { method: 'POST', body: input })
    }
  };

  root.FormsAPI = api;
})();
