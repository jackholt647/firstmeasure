/* public/libraries/crew-api/crew-api.js
 * Browser client for the assigned-work Crew facade under /v1/workforce.
 */
(function(){
  const root = window;
  const APP = root.__APP || {};
  const state = { baseUrl:'', defaultHeaders:{} };

  const clean = (value) => String(value ?? '').trim();
  const enc = (value) => encodeURIComponent(clean(value));
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

  function defaultBaseUrl(){
    if (APP.workforceApiBase) return clean(APP.workforceApiBase).replace(/\/+$/, '');
    if (APP.platformApiBase) return clean(APP.platformApiBase).replace(/\/v1\/platform\/?$/i, '/v1/workforce').replace(/\/+$/, '');
    const host = clean(location.hostname).toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost') return `${location.origin}/v1/workforce`;
    return `${location.origin}/v1/workforce`;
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

  function url(path = ''){
    const raw = clean(path);
    if (/^https?:\/\//i.test(raw)) return raw;
    return `${baseUrl()}/${raw.replace(/^\/+/, '')}`;
  }

  function cookieValue(name){
    const target = `${encodeURIComponent(name)}=`;
    return document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(target))?.slice(target.length) || '';
  }

  function csrfToken(){
    const sessionName = String(window.__APP?.platformSessionCookieName || 'fm_platform_session').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionName)) return '';
    const prefix = sessionName + '_csrf=';
    const value = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(prefix));
    try { return value ? decodeURIComponent(value.slice(prefix.length)) : ''; }
    catch { return ''; }
  }

  function requestHeaders(options, body){
    const method = clean(options.method || 'GET').toUpperCase();
    const headers = {
      Accept:'application/json',
      ...state.defaultHeaders,
      ...(body != null && !(body instanceof FormData) ? { 'Content-Type':'application/json' } : {}),
      ...object(options.headers)
    };
    const csrf = csrfToken();
    if (csrf && !['GET','HEAD','OPTIONS'].includes(method) && !headers['X-Platform-CSRF']) headers['X-Platform-CSRF'] = csrf;
    return headers;
  }

  async function request(path, options = {}){
    const inputBody = options.body;
    const body = inputBody == null || inputBody instanceof FormData || typeof inputBody === 'string'
      ? inputBody
      : JSON.stringify(inputBody);
    const method = clean(options.method || 'GET').toUpperCase();
    let response;
    try {
      response = await fetch(url(path), {
        ...options,
        body,
        cache:options.cache || 'no-store',
        credentials:options.credentials || 'include',
        headers:requestHeaders(options, inputBody)
      });
    } catch (cause) {
      if (cause?.name === 'AbortError') throw cause;
      throw offlineError(method, 0, null, cause);
    }
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) {}
    // The service worker's answer for what it cannot do without a connection (docs/architecture/offline.md):
    // a change it cannot queue, or a read that was never saved on this device. Plain words, not a code.
    if (response.status === 503 && data?.error === 'offline_unavailable') throw offlineError(method, 503, data);
    if (!response.ok || data?.ok === false) {
      const error = new Error(clean(data?.message || data?.error) || `Crew API request failed (${response.status})`);
      error.status = response.status;
      error.data = data;
      error.responseText = text;
      throw error;
    }
    return data;
  }

  /** "Needs a connection" in the person's words: a change was not saved, or a read is not on this device. */
  function offlineError(method, status, data, cause){
    const read = method === 'GET' || method === 'HEAD';
    const words = read
      ? (root.PlatformLanguage?.text?.('shared', 'offline_not_on_device', 'This is not saved on this device. Connect to the internet to see it.') ?? 'This is not saved on this device. Connect to the internet to see it.')
      : (root.PlatformLanguage?.text?.('shared', 'offline_change_needs_connection', 'This needs a connection. Nothing was saved.') ?? 'This needs a connection. Nothing was saved.');
    const error = new Error(words);
    error.status = status;
    error.offline = true;
    error.data = { ...(data || { ok:false, error:'offline_unavailable' }), message:words };
    if (cause) error.cause = cause;
    return error;
  }

  const evidenceIds = new WeakMap();
  function evidenceMediaId(file, target){
    const made = () => {
      const bytes = new Uint8Array(8);
      if (window.crypto?.getRandomValues) window.crypto.getRandomValues(bytes); else bytes.forEach((_, index) => { bytes[index] = Math.floor(Math.random() * 256); });
      return `media_${[...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
    };
    if (!file || typeof file !== 'object') return made();
    if (!evidenceIds.has(file)) evidenceIds.set(file, new Map());
    const byTarget = evidenceIds.get(file);
    if (!byTarget.has(target)) byTarget.set(target, made());
    return byTarget.get(target);
  }

  function orgPath(orgId, suffix = ''){
    return `/organizations/${enc(orgId)}${suffix}`;
  }

  function queryString(values = {}){
    const params = new URLSearchParams();
    Object.entries(values).forEach(([key, value]) => {
      if (value === undefined || value === null || value === '') return;
      if (Array.isArray(value)) value.forEach((item) => params.append(key, clean(item)));
      else params.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : clean(value));
    });
    const query = params.toString();
    return query ? `?${query}` : '';
  }

  const access = {
    catalog(orgId){ return request(orgPath(orgId, '/access/catalog')); },
    me(orgId){ return request(orgPath(orgId, '/access/me')); },
    user(orgId, userId){ return request(orgPath(orgId, `/access/users/${enc(userId)}`)); },
    roles(orgId, options = {}){ return request(orgPath(orgId, `/access/roles${queryString({ include_archived:options.includeArchived })}`)); },
    createRole(orgId, role = {}){ return request(orgPath(orgId, '/access/roles'), { method:'POST', body:role }); },
    updateRole(orgId, roleId, patch = {}){ return request(orgPath(orgId, `/access/roles/${enc(roleId)}`), { method:'PATCH', body:patch }); },
    archiveRole(orgId, roleId, expectedRevision = 0){
      return request(orgPath(orgId, `/access/roles/${enc(roleId)}${queryString({ expected_revision:expectedRevision })}`), { method:'DELETE' });
    }
  };

  const me = {
    dashboard(orgId, date){
      return request(orgPath(orgId, `/crew/me/dashboard${queryString({ date })}`)).then((result) => { const clock = object(result?.time_clock); if ('ask_stop_at' in clock) stopAsk.at = clean(clock.ask_stop_at); return result; });
    },
    projects(orgId, options = {}){
      return request(orgPath(orgId, `/crew/me/projects${queryString({
        search:options.search,
        range:options.range,
         status:options.status,
         from:options.from,
         to:options.to,
         date:options.date,
         limit:options.limit
       })}`));
    },
    payouts(orgId, options = {}){ return request(orgPath(orgId, `/crew/me/payouts${queryString(options)}`)); },
    todos(orgId, options = {}){ return request(orgPath(orgId, `/crew/me/todos${queryString(options)}`)); },
    completeTodo(orgId, nodeId, input = {}){
      return request(orgPath(orgId, `/crew/me/todos/${enc(nodeId)}/complete`), { method:'POST', body:input });
    },
    timeClock(orgId){
      return request(orgPath(orgId, '/crew/me/time-clock')).then((result) => { const clock = object(result?.time_clock); stopAsk.at = clean(clock.ask_stop_at); stopAsk.shiftId = clean(object(clock.current_shift).id); return result; });
    },
    /** Says when the work stopped on a shift of theirs the clock already closed (docs/architecture/time-clock-edge-cases.md). */
    stoppedAt(orgId, shiftId, payload = {}){
      return request(orgPath(orgId, `/crew/me/time-clock/shifts/${enc(shiftId)}/stopped-at`), { method:'POST', body:payload });
    },
    timeAction(orgId, action, payload = {}){
      return request(orgPath(orgId, '/crew/me/time-clock/actions'), { method:'POST', body:{ action, ...payload } });
    },
    /**
     * One time clock action as everything that clocks does it (Today's card, the New button's time clock, GP-565):
     * where the person is when they clock in or out, their time zone and the page, then `fm:crew:time-updated` with
     * the answer so every view of the clock follows.
     */
    async clock(orgId, action, options = {}){
      // When the button was pressed, on this device: a tap made without a connection waits in the offline queue and
      // is recorded at this time when it is sent (docs/architecture/offline.md, "Time clock"). Taken before the
      // location, which can take seconds.
      const tappedAt = new Date().toISOString();
      // A long shift: did they stop earlier? (docs/architecture/time-clock-edge-cases.md). Cancelling clocks nothing.
      let stop = options.stoppedAt ? { stopped_at:clean(options.stoppedAt), note:clean(options.stopNote) } : null;
      if (action === 'clock_out' && !stop && options.askStop !== false && stopAsk.at && Date.now() >= Date.parse(stopAsk.at)) {
        const answer = await askStopTime({ since:clean(options.clockedInAt) || '', tappedAt });
        if (!answer) return { ok:false, cancelled:true };
        if (answer !== 'now') stop = answer;
      }
      const location = action === 'clock_in' || action === 'clock_out' ? await clockLocationEvidence() : null;
      const projectId = clean(options.projectId);
      let result;
      try {
        result = await me.timeAction(orgId, action, {
        metadata:{
          device_occurred_at:tappedAt,
          ...(stop ? { stopped_at:stop.stopped_at, ...(stop.note ? { stop_note:stop.note } : {}) } : {}),
          ...(location ? { location } : {}),
          ...(projectId ? { project_id:projectId } : {}),
          timezone:Intl.DateTimeFormat(root.PlatformLanguage?.formatLocale?.()).resolvedOptions().timeZone,
          client_path:root.location.pathname
        }
        });
      } catch (error) {
        // Still clocked in from before (another day, or another phone): ask when that shift stopped, close it, clock in.
        const open = object(object(error?.data?.details).open_shift);
        if (action !== 'clock_in' || error?.data?.error !== 'time_clock_already_active' || !clean(open.id) || options.retried) throw error;
        const answer = await askStopTime({ since:clean(open.clocked_in_at), tappedAt, stillIn:true });
        if (!answer) throw error;
        await me.clock(orgId, 'clock_out', { ...options, askStop:false, ...(answer !== 'now' ? { stoppedAt:answer.stopped_at, stopNote:answer.note } : {}) });
        return me.clock(orgId, 'clock_in', { ...options, retried:true });
      }
      if (action !== 'clock_in') stopAsk.at = '';
      root.dispatchEvent(new CustomEvent('fm:crew:time-updated', { detail:{ ...object(result), source:clean(options.source) } }));
      return result;
    }
  };

  /** From when a Clock out tap asks whether the work stopped earlier: the server's `ask_stop_at` from the last read. */
  const stopAsk = { at:'', shiftId:'' };
  const words = (key, fallback, values) => { const filled = String(fallback).replace(/\{(\w+)\}/g, (match, name) => values && values[name] != null ? String(values[name]) : match); return root.PlatformLanguage?.text?.('crew', key, filled, values) ?? filled; };
  const localInput = (value) => { const date = new Date(value); if (!Number.isFinite(date.getTime())) return ''; const pad = (n) => String(n).padStart(2, '0'); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`; };
  const whenText = (value) => { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString(root.PlatformLanguage?.formatLocale?.() || [], { weekday:'short', hour:'numeric', minute:'2-digit' }) : ''; };
  const escText = (value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[match]));

  /**
   * "Did you forget to clock out?": resolves 'now' (clock out at the tap), { stopped_at, note } (the time they stopped),
   * or null (cancelled). `stillIn` is the clock-in case: they are still on an earlier shift. `shift` asks about a
   * shift already closed, so there is no "now".
   */
  function askStopTime({ since = '', tappedAt = new Date().toISOString(), stillIn = false, closed = false, recordedOut = '' } = {}){
    return new Promise((resolve) => {
      document.querySelector('.fm-stop-ask')?.remove();
      const host = document.createElement('div');
      host.className = 'fm-stop-ask';
      host.setAttribute('role', 'dialog');
      host.setAttribute('aria-modal', 'true');
      const title = closed ? words('cst_closed_title', 'When did you stop working?') : stillIn ? words('cst_still_in_title', 'You are still clocked in') : words('cst_title', 'Did you forget to clock out?');
      const lead = closed
        ? words('cst_closed_text', 'This shift was clocked out at {time}. If you stopped earlier, say when.', { time:whenText(recordedOut) })
        : stillIn ? words('cst_still_in_text', 'You clocked in {time} and never clocked out. When did you stop?', { time:whenText(since) })
          : words('cst_text', 'You have been on the clock a long time. If you stopped earlier, say when.');
      const max = localInput(closed && recordedOut ? recordedOut : tappedAt);
      host.innerHTML = `<style>.fm-stop-ask{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:end center;background:rgba(15,23,42,.45);padding:12px}
        @media (min-width:600px){.fm-stop-ask{place-items:center}}
        .fm-stop-ask form{width:min(420px,100%);background:var(--crew-surface,#fff);color:var(--crew-text,inherit);border-radius:16px;padding:18px;display:grid;gap:12px;box-shadow:0 20px 50px rgba(0,0,0,.25)}
        .fm-stop-ask h2{margin:0;font-size:18px}.fm-stop-ask p{margin:0;color:var(--crew-muted,#64748b);font-size:14px}
        .fm-stop-ask label{display:grid;gap:4px;font-size:13px;font-weight:600}.fm-stop-ask input{font:inherit;padding:10px;border-radius:10px;border:1px solid var(--crew-border,#cbd5e1);background:transparent;color:inherit;min-width:0}
        .fm-stop-ask .fm-stop-row{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}.fm-stop-ask .fm-stop-row button{flex:1 1 auto}</style>
        <form><h2>${escText(title)}</h2><p>${escText(lead)}</p>
        <label>${escText(words('cst_stopped_at', 'I stopped at'))}<input type="datetime-local" name="at" required value="${escText(max)}" ${since ? `min="${escText(localInput(since))}"` : ''} max="${escText(max)}"></label>
        <label>${escText(words('cst_note', 'Note for your manager (optional)'))}<input type="text" name="note" maxlength="300"></label>
        <div class="fm-stop-row"><button type="button" class="crew-btn ghost" data-stop="cancel">${escText(words('cst_cancel', 'Cancel'))}</button>${closed ? '' : `<button type="button" class="crew-btn" data-stop="now">${escText(stillIn ? words('cst_now_still', 'I am still working') : words('cst_now', 'Clock out now'))}</button>`}<button type="submit" class="crew-btn primary">${escText(words('cst_use_time', 'Use this time'))}</button></div></form>`;
      const done = (value) => { host.remove(); resolve(value); };
      host.addEventListener('click', (event) => { const choice = event.target.closest('[data-stop]')?.dataset.stop; if (choice === 'cancel' || event.target === host) done(null); if (choice === 'now') done('now'); });
      host.querySelector('form').addEventListener('submit', (event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const at = new Date(clean(form.get('at')));
        if (!Number.isFinite(at.getTime())) return;
        done({ stopped_at:at.toISOString(), note:clean(form.get('note')) });
      });
      document.body.appendChild(host);
      host.querySelector('input[name="at"]')?.focus();
    });
  }
  me.askStopTime = askStopTime;

  function clockLocationEvidence(){
    const capturedAt = new Date().toISOString();
    if (!root.isSecureContext) return Promise.resolve({ status:'unavailable', reason:'secure_context_required', captured_at:capturedAt });
    if (!navigator.geolocation?.getCurrentPosition) return Promise.resolve({ status:'unavailable', reason:'geolocation_unsupported', captured_at:capturedAt });
    return new Promise((resolve) => navigator.geolocation.getCurrentPosition(
      (position) => resolve({
        status:'captured',
        latitude:Number(position.coords.latitude),
        longitude:Number(position.coords.longitude),
        accuracy_meters:Number(position.coords.accuracy || 0),
        altitude_meters:Number.isFinite(Number(position.coords.altitude)) ? Number(position.coords.altitude) : null,
        captured_at:new Date(position.timestamp || Date.now()).toISOString()
      }),
      (error) => resolve({
        status:error?.code === 1 ? 'denied' : 'unavailable',
        reason:error?.code === 1 ? 'permission_denied' : error?.code === 3 ? 'timed_out' : 'position_unavailable',
        captured_at:new Date().toISOString()
      }),
      { enableHighAccuracy:true, timeout:8000, maximumAge:30000 }
    ));
  }

  function projectPath(orgId, projectId, suffix = ''){
    return orgPath(orgId, `/crew/projects/${enc(projectId)}${suffix}`);
  }

  const projects = {
      get(orgId, projectId){ return request(projectPath(orgId, projectId)); },
      visit(orgId, projectId, eventId = ''){ return request(projectPath(orgId, projectId, `/visit${queryString({ event_id:eventId })}`)); },
      // The crew job view's layout for this job (platform/overview/crew-job.ts) and the drive time into it.
      jobLayout(orgId, projectId, eventId = ''){ return request(projectPath(orgId, projectId, `/job-layout${queryString({ event_id:eventId })}`)); },
      visitAction(orgId, projectId, stepId, body = {}){
        return request(projectPath(orgId, projectId, `/visit/steps/${enc(stepId)}/actions`), { method:'POST', body });
      },
      workflows(orgId, projectId){ return request(projectPath(orgId, projectId, '/workflows')); },
      addWorkflowScope(orgId, projectId, templateId, body = {}){
        return request(projectPath(orgId, projectId, `/workflows/scopes/${enc(templateId)}`), { method:'POST', body });
      },
      signatures(orgId, projectId){ return request(projectPath(orgId, projectId, '/signatures')); },
    signatureDocument(orgId, projectId, documentId){ return request(projectPath(orgId, projectId, `/signatures/${enc(documentId)}`)); },
    updateSignatureParams(orgId, projectId, documentId, params = {}){
      return request(projectPath(orgId, projectId, `/signatures/${enc(documentId)}/params`), { method:'PATCH', body:{ params } });
    },
    updateSignatureWorkflow(orgId, projectId, documentId, body = {}){
      return request(projectPath(orgId, projectId, `/signatures/${enc(documentId)}/workflow`), { method:'PATCH', body });
    },
    recordSignature(orgId, projectId, documentId, key, body = {}){
      return request(projectPath(orgId, projectId, `/signatures/${enc(documentId)}/outputs/${enc(key)}`), { method:'POST', body });
    },
      paySignatureDocument(orgId, projectId, documentId, key, body = {}){
        return request(projectPath(orgId, projectId, `/signatures/${enc(documentId)}/payments/${enc(key)}`), { method:'POST', body });
      },
      // Opens a processor checkout for a field payment ({ method, document_id?,
      // output_key?, amount_cents? }); Forward's element pays its client secret.
      paymentCheckout(orgId, projectId, body = {}){
        return request(projectPath(orgId, projectId, '/payment-checkouts'), { method:'POST', body });
      },
      sendSignatureDocumentToPortal(orgId, projectId, documentId){
        return request(projectPath(orgId, projectId, `/signatures/${enc(documentId)}/portal`), { method:'POST', body:{} });
      },
      voidSignatureDocument(orgId, projectId, documentId, body = {}){
        return request(projectPath(orgId, projectId, `/signatures/${enc(documentId)}/void`), { method:'POST', body });
      },
    materials(orgId, projectId){ return request(projectPath(orgId, projectId, '/materials')); },
    addMaterialItem(orgId, projectId, input = {}){
      return request(projectPath(orgId, projectId, '/materials/items'), { method:'POST', body:input });
    },
    addMaterialsFromReceipt(orgId, projectId, input = {}){
      return request(projectPath(orgId, projectId, '/materials/from-receipt'), { method:'POST', body:input });
    },
    payouts(orgId, projectId){ return request(projectPath(orgId, projectId, '/payouts')); },
    payments(orgId, projectId){ return request(projectPath(orgId, projectId, '/payments')); },
    takePayment(orgId, projectId, input = {}){
      return request(projectPath(orgId, projectId, '/payments'), { method:'POST', body:input });
    },
    changeOrders(orgId, projectId){ return request(projectPath(orgId, projectId, '/change-orders')); },
    createChangeOrder(orgId, projectId, input = {}){
      return request(projectPath(orgId, projectId, '/change-orders'), { method:'POST', body:input });
    },
    sendChangeOrder(orgId, projectId, changeOrderId, input = {}){
      return request(orgPath(orgId, `/crew/change-orders/${enc(changeOrderId)}/send`), { method:'POST', body:{ project_id:projectId, ...input } });
    },
    todos(orgId, projectId){ return request(projectPath(orgId, projectId, '/todos')); },
    completeTodo(orgId, projectId, nodeId, input = {}){
      return request(projectPath(orgId, projectId, `/todos/${enc(nodeId)}/complete`), { method:'POST', body:input });
    },
    checklists(orgId, projectId){ return request(projectPath(orgId, projectId, '/checklists')); },
    createChecklist(orgId, projectId, input = {}){
      return request(projectPath(orgId, projectId, '/checklists'), { method:'POST', body:input });
    },
    voiceChecklistUrl(orgId, projectId){
      return url(projectPath(orgId, projectId, '/checklists/voice'));
    },
    applyChecklistVoice(orgId, projectId, form){
      return request(projectPath(orgId, projectId, '/checklists/voice'), { method:'POST', body:form });
    },
    updateChecklist(orgId, projectId, checklistId, patch = {}){
      return request(projectPath(orgId, projectId, `/checklists/${enc(checklistId)}`), { method:'PATCH', body:patch });
    },
    removeChecklist(orgId, projectId, checklistId){
      return request(projectPath(orgId, projectId, `/checklists/${enc(checklistId)}`), { method:'DELETE' });
    },
    addItemToChecklist(orgId, projectId, checklistId, input = {}){
      return request(projectPath(orgId, projectId, `/checklists/${enc(checklistId)}/items`), { method:'POST', body:input });
    },
    updateItemInChecklist(orgId, projectId, checklistId, itemId, patch = {}){
      return request(projectPath(orgId, projectId, `/checklists/${enc(checklistId)}/items/${enc(itemId)}`), { method:'PATCH', body:patch });
    },
    attachChecklistEvidence(orgId, projectId, checklistId, itemId, file, requirementId = ''){
      const form = new FormData();
      form.append('file', file, file.name || 'checklist-evidence');
      if (requirementId) form.append('requirement_id', requirementId);
      // The media is named here, so evidence added without a connection is kept and shown until it is uploaded
      // (docs/architecture/offline.md, "Uploads of other apps"). The same file sent again to the same item
      // carries the same id.
      form.append('media_id', evidenceMediaId(file, `${projectId}|${checklistId}|${itemId}|${requirementId}`));
      return request(projectPath(orgId, projectId, `/checklists/${enc(checklistId)}/items/${enc(itemId)}/attachments`), { method:'POST', body:form });
    },
    sendChecklistToCrew(orgId, projectId, checklistId, assignees = []){
      return request(projectPath(orgId, projectId, `/checklists/${enc(checklistId)}/send`), { method:'POST', body:{ assignees } });
    },
    checklistDocument(orgId, projectId, checklistId){
      return request(projectPath(orgId, projectId, `/checklists/${enc(checklistId)}/document`), { method:'POST', body:{} });
    },
    signChecklist(orgId, projectId, checklistId, signature = {}){
      return request(projectPath(orgId, projectId, `/checklists/${enc(checklistId)}/signature`), { method:'POST', body:{ signature } });
    },
    removeItemFromChecklist(orgId, projectId, checklistId, itemId){
      return request(projectPath(orgId, projectId, `/checklists/${enc(checklistId)}/items/${enc(itemId)}`), { method:'DELETE' });
    },
    checklist(orgId, projectId){ return request(projectPath(orgId, projectId, '/checklist')); },
    addChecklistItem(orgId, projectId, input = {}){
      return request(projectPath(orgId, projectId, '/checklist/items'), { method:'POST', body:input });
    },
    updateChecklistItem(orgId, projectId, itemId, patch = {}){
      return request(projectPath(orgId, projectId, `/checklist/items/${enc(itemId)}`), { method:'PATCH', body:patch });
    },
    removeChecklistItem(orgId, projectId, itemId, options = {}){
      return request(projectPath(orgId, projectId, `/checklist/items/${enc(itemId)}${queryString({ expected_revision:options.expectedRevision })}`), { method:'DELETE' });
    }
  };

  const api = { configure, baseUrl, url, request, access, me, projects };
  configure({ baseUrl:APP.workforceApiBase || '' });
  root.CrewAPI = api;
})();
