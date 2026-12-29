/* public/libraries/financials-api/financials-api.js
 * Browser client for the FirstMate Financials v1 API (docs/architecture/financials-app.md).
 */
(function(){
  'use strict';

  const root = window;
  const APP = root.__APP || {};
  const state = { baseUrl:'', defaultHeaders:{} };
  const clean = (value) => String(value ?? '').trim();
  const enc = (value) => encodeURIComponent(clean(value));
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

  function defaultBaseUrl(){
    if (APP.financialsApiBase) return clean(APP.financialsApiBase).replace(/\/+$/, '');
    if (APP.platformApiBase) return clean(APP.platformApiBase).replace(/\/v1\/platform\/?$/i, '/v1/financials').replace(/\/+$/, '');
    const host = clean(location.hostname).toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost') return `${location.origin}/v1/financials`;
    return `${location.origin}/v1/financials`;
  }

  function configure(options = {}){
    if (options.baseUrl) state.baseUrl = clean(options.baseUrl).replace(/\/+$/, '');
    if (object(options.headers)) state.defaultHeaders = { ...state.defaultHeaders, ...options.headers };
    return api;
  }

  function baseUrl(){
    if (!state.baseUrl) state.baseUrl = defaultBaseUrl();
    return state.baseUrl;
  }

  function queryString(values = {}){
    const params = new URLSearchParams();
    Object.entries(object(values)).forEach(([key, value]) => {
      if (value === undefined || value === null || value === '') return;
      params.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : clean(value));
    });
    const query = params.toString();
    return query ? `?${query}` : '';
  }

  /** The session's token a write is sent with. */
  function csrfHeaders(){
    const name = `${clean(APP.platformSessionCookieName || 'fm_platform_session')}_csrf=`, found = document.cookie.split(/;\s*/).find((entry) => entry.startsWith(name));
    try { return found ? { 'X-Platform-CSRF':decodeURIComponent(found.slice(name.length)) } : {}; } catch (_) { return {}; }
  }

  async function request(path, options = {}){
    const response = await fetch(`${baseUrl()}/${clean(path).replace(/^\/+/, '')}`, {
      ...options,
      cache:options.cache || 'no-store',
      credentials:options.credentials || 'include',
      headers:{ Accept:'application/json', ...state.defaultHeaders, ...object(options.headers) }
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) {}
    if (!response.ok || data?.ok === false) {
      const error = new Error(clean(data?.message || data?.error) || (window.PlatformLanguage?.text?.('shared', 'server_no_answer', 'FirstMate did not answer. Try again in a moment.') ?? 'FirstMate did not answer. Try again in a moment.'));
      error.status = response.status;
      error.code = clean(data?.error);
      error.data = data;
      throw error;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(data?.today)) state.ahead = days(data.today) - days(localDay());
    return data;
  }

  const days = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86400000);
  const localDay = () => { const now = new Date(); return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-'); };
  /** The company's day, YYYY-MM-DD: this device's, moved by what the server last said the day is where the company works. */
  const today = () => new Date((days(localDay()) + (state.ahead || 0)) * 86400000).toISOString().slice(0, 10);

  const write = (path, changes, method = 'PATCH') => request(path, { method, body:JSON.stringify(changes), headers:{ 'Content-Type':'application/json', ...csrfHeaders() } });
  function orgPath(orgId, suffix){ return `organizations/${enc(orgId)}${suffix}`; }

  const api = {
    version:2,
    configure,
    baseUrl,
    today,
    overview(orgId, options = {}){ return request(`${orgPath(orgId, '/overview')}${queryString(options)}`); },
    projects(orgId, options = {}){ return request(`${orgPath(orgId, '/projects')}${queryString(options)}`); },
    cashFlow(orgId, options = {}){ return request(`${orgPath(orgId, '/cash-flow')}${queryString(options)}`); },
    /** One page of records: { records, next_cursor, count, totals, counts }. */
    records(orgId, options = {}){ return request(`${orgPath(orgId, '/records')}${queryString(options)}`); },
    record(orgId, id){ return request(orgPath(orgId, `/records/${enc(id)}`)); },
    summary(orgId, options = {}){ return request(`${orgPath(orgId, '/summary')}${queryString(options)}`); },
    attention(orgId, options = {}){ return request(`${orgPath(orgId, '/attention')}${queryString(options)}`); },
    jobs(orgId, options = {}){ return request(`${orgPath(orgId, '/jobs')}${queryString(options)}`); },
    /** The address of the same question as a CSV file: name is 'records' or 'jobs'. */
    csvUrl(orgId, name, options = {}){ return `${baseUrl()}/${orgPath(orgId, `/${name}`)}${queryString({ ...options, format:'csv' })}`; },
    /** One report over a period: kind is profit, invoices, payments, costs, tax or statement. */
    report(orgId, kind, options = {}){ return request(`${orgPath(orgId, `/reports/${enc(kind)}`)}${queryString(options)}`); },
    /** The same report as a file: format is 'csv' or 'pdf'. */
    reportUrl(orgId, kind, format, options = {}){ return `${baseUrl()}/${orgPath(orgId, `/reports/${enc(kind)}`)}${queryString({ ...options, format })}`; },
    /** The company's money settings ({ invoices, retainage, categories, receipts, record_payment }); a save sends only what changed and answers with all of them. */
    settings(orgId, options = {}){ return request(`${orgPath(orgId, '/company-settings')}${queryString(options)}`); },
    saveSettings(orgId, changes, options = {}){ return write(`${orgPath(orgId, '/company-settings')}${queryString(options)}`, changes); },
    /** Puts a received payment on the project it was for; it pays what is due next there. */
    movePayment(orgId, paymentId, projectId){ return write(orgPath(orgId, `/payments/${enc(paymentId)}/move`), { project_id:clean(projectId) }, 'POST'); }
  };

  configure({ baseUrl:APP.financialsApiBase || '' });
  root.FinancialsAPI = api;
})();
