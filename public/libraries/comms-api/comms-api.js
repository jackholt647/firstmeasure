/* public/libraries/comms-api/comms-api.js
 * Browser client for the Project Comms v1 API: the unified per-project
 * communications hub (email, SMS, portal chat, search, AI agent).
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
    if (APP.commsApiBase) return clean(APP.commsApiBase).replace(/\/+$/, '');
    if (APP.platformApiBase) return clean(APP.platformApiBase).replace(/\/v1\/platform\/?$/i, '/v1/comms').replace(/\/+$/, '');
    const host = clean(location.hostname).toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost') return `${location.origin}/v1/comms`;
    return `${location.origin}/v1/comms`;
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

  function csrfToken(){
    const sessionName = String(window.__APP?.platformSessionCookieName || 'fm_platform_session').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionName)) return '';
    const prefix = sessionName + '_csrf=';
    const value = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(prefix));
    try { return value ? decodeURIComponent(value.slice(prefix.length)) : ''; }
    catch { return ''; }
  }

  /**
   * What a person is told when the server cannot be reached (docs/architecture/offline.md): a read is not on the
   * device, a message was not sent (sending is never queued), any other change was not made.
   */
  function noConnectionText(method, path){
    const words = (key, english) => root.PlatformLanguage?.text?.('shared', key, english) ?? english;
    if (['GET', 'HEAD'].includes(method)) return words('offline_not_on_device', 'This is not saved on this device. Connect to the internet to see it.');
    if (method === 'POST' && /\/(reply|send|messages|private-replies)$/.test(clean(path).split('?')[0])) return words('offline_send_needs_connection', 'Sending needs a connection. Your message is still here; send it when you are back online.');
    return words('offline_change_needs_connection', 'This needs a connection. Nothing was saved.');
  }
  /** True for a failure that is "no connection": no answer at all, or the offline worker's refusal of a change it cannot keep. */
  const unreachable = (error) => !Number(error?.status || 0) || clean(error?.code || error?.data?.error) === 'offline_unavailable';

  async function request(path, options = {}){
    const method = clean(options.method || 'GET').toUpperCase();
    const headers = { Accept:'application/json', ...state.defaultHeaders, ...object(options.headers) };
    let body = options.body;
    if (body !== undefined && typeof body !== 'string') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    if (method !== 'GET') {
      const token = csrfToken();
      if (token) headers['X-Platform-CSRF'] = token;
    }
    const { apiBase, ...fetchOptions } = options;
    let response;
    try {
      response = await (globalThis.PlatformAPI?.fetch || fetch)(`${apiBase || baseUrl()}/${clean(path).replace(/^\/+/, '')}`, {
        ...fetchOptions,
        method,
        body,
        cache:options.cache || 'no-store',
        credentials:options.credentials || 'include',
        headers
      });
    } catch (failure) {
      // No answer at all: words a person can act on instead of "Failed to fetch". No status, which is how unreachable() knows it.
      if (failure?.name === 'AbortError') throw failure;
      const error = new Error(noConnectionText(method, path));
      error.offline = true;
      error.cause = failure;
      throw error;
    }
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) {}
    if (!response.ok || data?.ok === false) {
      const offline = clean(data?.error) === 'offline_unavailable';
      const error = new Error((offline ? noConnectionText(method, path) : clean(data?.message || data?.error)) || `Comms API request failed (${response.status})`);
      if (offline) error.offline = true;
      error.status = response.status;
      error.code = clean(data?.error);
      error.data = data;
      throw error;
    }
    return data;
  }

  function query(params){
    const usable = Object.entries(object(params)).filter(([, value]) => clean(value));
    if (!usable.length) return '';
    return `?${usable.map(([key, value]) => `${enc(key)}=${enc(value)}`).join('&')}`;
  }

  function projectPath(orgId, projectId, suffix = ''){
    return `organizations/${enc(orgId)}/projects/${enc(projectId)}${suffix}`;
  }

  function messagingBase(){ return clean(window.__APP?.messagingApiBase) || baseUrl().replace(/\/comms$/i, '/messaging'); }
  function groupRequest(orgId, suffix, options={}){
    const { params, ...rest } = options;
    return request(`organizations/${enc(orgId)}/sms/groups${suffix}${query(params)}`, { ...rest, apiBase:messagingBase() });
  }

  const api = {
    version:1,
    configure,
    baseUrl,
    unreachable,
    customer(orgId, path, body, method){
      return request(`organizations/${enc(orgId)}/${path}`, { method:method || (body === undefined ? 'GET' : 'POST'), ...(body === undefined ? {} : { body }) });
    },
    customerUrl(orgId, path){ return `${baseUrl()}/organizations/${enc(orgId)}/${path}`; },
    overview(orgId, projectId){ return request(projectPath(orgId, projectId, '/overview')); },
    feed(orgId, projectId, params){ return request(projectPath(orgId, projectId, '/feed') + query(params)); },
    // Org-wide (the global communications center)
    inbox(orgId, params){ return request(`organizations/${enc(orgId)}/inbox${query(params)}`); },
    upcoming(orgId){ return request(`organizations/${enc(orgId)}/upcoming`); },
    orgFeed(orgId, params){ return request(`organizations/${enc(orgId)}/feed${query(params)}`); },
    conversation(orgId, conversationId){ return request(`organizations/${enc(orgId)}/conversations/${enc(conversationId)}`); },
    reply(orgId, conversationId, body){ return request(`organizations/${enc(orgId)}/conversations/${enc(conversationId)}/reply`, { method:'POST', body:object(body) }); },
    email:{
      threads(orgId, projectId){ return request(projectPath(orgId, projectId, '/email/threads')); },
      thread(orgId, projectId, conversationId){ return request(projectPath(orgId, projectId, `/email/threads/${enc(conversationId)}`)); },
      send(orgId, projectId, body){ return request(projectPath(orgId, projectId, '/email/send'), { method:'POST', body:object(body) }); }
    },
    sms:{
      createPrivate(orgId, participant){return request(`organizations/${enc(orgId)}/conversations`,{apiBase:messagingBase(),method:'POST',body:{channel_strategy:'sms',subject:`Text with ${participant.name||participant.address}`,participants:[participant]}});},
      groups:{
        list(orgId, params){ return groupRequest(orgId, '', { params }); },
        get(orgId, id){ return groupRequest(orgId, `/${enc(id)}`); },
        messages(orgId, id, params){ return groupRequest(orgId, `/${enc(id)}/messages`, { params }); },
        send(orgId, id, body){ return groupRequest(orgId, `/${enc(id)}/messages`, { method:'POST', body }); },
        replyPrivately(orgId, id, body){ return groupRequest(orgId, `/${enc(id)}/private-replies`, { method:'POST', body }); },
        create(orgId, participants, number){
          return request(`organizations/${enc(orgId)}/conversations`, { apiBase:messagingBase(), method:'POST', body:{ sms_mode:'group_mms', channel_strategy:'sms', subject:'Group MMS', participants, sender:{address:number} } });
        }
      },
      conversation(orgId, projectId, conversationId){
        return request(projectPath(orgId, projectId, '/sms') + query({ conversation_id:conversationId }));
      },
      /** Someone who opted out: what a person confirms before they get texts again, and the confirmation (apps/comms/resubscribe.js draws it). */
      resubscribe:{
        read(orgId, numbers){ return request(`organizations/${enc(orgId)}/sms/resubscribe${query({ phone_numbers:[].concat(numbers).join(',') })}`, { apiBase:messagingBase() }); },
        confirm(orgId, body){ return request(`organizations/${enc(orgId)}/sms/resubscribe`, { apiBase:messagingBase(), method:'POST', body:object(body) }); }
      },
      /** Records that these people told the business it may text them. A number that texted STOP is refused. */
async agreed(orgId, numbers, evidence = {}){
        const answer = await this.status(orgId, numbers), missing = (answer?.numbers || []).filter((number) => number?.sms_status?.state === 'no_consent').map((number) => number.phone_number);
        await Promise.all(missing.map((phone_number) => request(`organizations/${enc(orgId)}/sms/consents`, { apiBase:messagingBase(), method:'POST', body:{ phone_number, status:'opted_in', source:'verbal', consent_id:`verbal_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, disclosure_version:'recorded-by-staff-1', purposes:['customer_care'], evidence:{ recorded_in:'communications', ...object(evidence) } } })));
        return this.status(orgId, numbers);
      },
      /** What texting these numbers would do: opted out, no consent, and the line added to a first text (docs/architecture/sms-compliance.md). */
      status(orgId, numbers){ return request(`organizations/${enc(orgId)}/sms/status${query({ phone_numbers:[].concat(numbers).join(',') })}`, { apiBase:messagingBase() }); },
      send(orgId, projectId, body){ return request(projectPath(orgId, projectId, '/sms/send'), { method:'POST', body:object(body) }); }
    },
    chat:{
      conversations(orgId, projectId){ return request(projectPath(orgId, projectId, '/chat')); },
      send(orgId, projectId, conversationId, body){
        return request(projectPath(orgId, projectId, `/chat/${enc(conversationId)}/messages`), { method:'POST', body:object(body) });
      }
    },
    search(orgId, params){ return request(`organizations/${enc(orgId)}/search${query(params)}`); },
    settings:{
      load(orgId){ return request(`organizations/${enc(orgId)}/settings`); },
      save(orgId, settings){ return request(`organizations/${enc(orgId)}/settings`, { method:'PUT', body:{ settings:object(settings) } }); },
      loadProject(orgId, projectId){ return request(projectPath(orgId, projectId, '/settings')); },
      saveProject(orgId, projectId, overrides){ return request(projectPath(orgId, projectId, '/settings'), { method:'PUT', body:{ overrides:object(overrides) } }); }
    },
    templates:{
      list(orgId, params){ return request(`organizations/${enc(orgId)}/templates${query(params)}`); },
      create(orgId, body){ return request(`organizations/${enc(orgId)}/templates`, { method:'POST', body:object(body) }); },
      update(orgId, templateId, body){ return request(`organizations/${enc(orgId)}/templates/${enc(templateId)}`, { method:'PUT', body:object(body) }); },
      remove(orgId, templateId){ return request(`organizations/${enc(orgId)}/templates/${enc(templateId)}`, { method:'DELETE' }); }
    },
    agent:{
      threads(orgId, projectId){ return request(projectPath(orgId, projectId, '/agent/threads')); },
      createThread(orgId, projectId){ return request(projectPath(orgId, projectId, '/agent/threads'), { method:'POST', body:{} }); },
      thread(orgId, projectId, threadId){ return request(projectPath(orgId, projectId, `/agent/threads/${enc(threadId)}`)); },
      send(orgId, projectId, threadId, body, options = {}){
        return request(projectPath(orgId, projectId, `/agent/threads/${enc(threadId)}/messages`), { method:'POST', body:object(body), signal:options.signal });
      }
    },
    autoReplies:{
      list(orgId, projectId, params){ return request(projectPath(orgId, projectId, '/auto-replies') + query(params)); },
      send(orgId, projectId, autoReplyId){ return request(projectPath(orgId, projectId, `/auto-replies/${enc(autoReplyId)}/send`), { method:'POST', body:{} }); },
      dismiss(orgId, projectId, autoReplyId){ return request(projectPath(orgId, projectId, `/auto-replies/${enc(autoReplyId)}/dismiss`), { method:'POST', body:{} }); }
    },
    simulateInbound(orgId, projectId, body){ return request(projectPath(orgId, projectId, '/simulate-inbound'), { method:'POST', body:object(body) }); }
  };

  configure({ baseUrl:APP.commsApiBase || '' });
  root.CommsAPI = api;
})();
