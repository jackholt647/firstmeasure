/* public/libraries/payroll-api/payroll-api.js
 * Browser client for the FirstMate Payroll v1 API.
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
    if (APP.payrollApiBase) return clean(APP.payrollApiBase).replace(/\/+$/, '');
    if (APP.platformApiBase) return clean(APP.platformApiBase).replace(/\/v1\/platform\/?$/i, '/v1/payroll').replace(/\/+$/, '');
    const host = clean(location.hostname).toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost') return `${location.origin}/v1/payroll`;
    return `${location.origin}/v1/payroll`;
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

  function queryString(values = {}){
    const params = new URLSearchParams();
    Object.entries(object(values)).forEach(([key, value]) => {
      if (value === undefined || value === null || value === '') return;
      if (Array.isArray(value)) value.forEach((item) => params.append(key, clean(item)));
      else params.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : clean(value));
    });
    const query = params.toString();
    return query ? `?${query}` : '';
  }

  function requestHeaders(options, originalBody){
    const method = clean(options.method || 'GET').toUpperCase();
    const headers = {
      Accept:'application/json',
      ...state.defaultHeaders,
      ...(originalBody != null && !(originalBody instanceof FormData) ? { 'Content-Type':'application/json' } : {}),
      ...object(options.headers)
    };
    const csrf = csrfToken();
    if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method) && !headers['X-Platform-CSRF']) headers['X-Platform-CSRF'] = csrf;
    return headers;
  }

  async function request(path, options = {}){
    const publication=root.PlatformAPI?.publication;
    if(publication?.invoke && /^\/organizations\//.test(path))return publishedRequest(path,options);
    const originalBody = options.body;
    const body = originalBody == null || originalBody instanceof FormData || typeof originalBody === 'string'
      ? originalBody
      : JSON.stringify(originalBody);
    const response = await fetch(url(path), {
      ...options,
      body,
      cache:options.cache || 'no-store',
      credentials:options.credentials || 'include',
      headers:requestHeaders(options, originalBody)
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) {}
    if (!response.ok || data?.ok === false) {
      // The service worker's answer for what it cannot do without a connection (docs/architecture/offline.md).
      const offline = response.status === 503 && data?.error === 'offline_unavailable';
      const read = ['GET', 'HEAD'].includes(clean(options.method || 'GET').toUpperCase());
      const words = !offline ? '' : read
        ? (root.PlatformLanguage?.text?.('shared', 'offline_not_on_device', 'This is not saved on this device. Connect to the internet to see it.') ?? 'This is not saved on this device. Connect to the internet to see it.')
        : (root.PlatformLanguage?.text?.('shared', 'offline_change_needs_connection', 'This needs a connection. Nothing was saved.') ?? 'This needs a connection. Nothing was saved.');
      const error = new Error(words || clean(data?.message || data?.error) || `Payroll API request failed (${response.status})`);
      if (offline) error.offline = true;
      error.status = response.status;
      error.code = clean(data?.error);
      error.data = data;
      error.responseText = text;
      throw error;
    }
    return data;
  }

  // Keep the browser contract while using the same typed operations as agents/modules.
  async function publishedRequest(path,options){
    const parsed=new URL(path,'https://payroll.invalid'),parts=parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent),orgId=parts[1],p=parts.slice(2),method=(options.method||'GET').toUpperCase();
    const target={scope:'organization',organizationId:orgId};let action,input={...object(options.body)},wrap=value=>({ok:true,...value});
    const query={};for(const [key,value]of parsed.searchParams){if(key==='payee')continue;query[key]=['include_projected','include_archived','open_only'].includes(key)?['1','true'].includes(value):['limit','history_limit','entry_limit','payment_limit','expected_revision'].includes(key)?Number(value):value;}
    if(p[0]==='dashboard'){action='payroll.dashboard.read';input=query;}
    else if(p[0]==='upcoming'){action='payroll.upcoming.read';input=query;}
    else if(p[0]==='earnings'&&p[1]==='me'&&p[2]==='projected'){action='payroll.projectedEarnings.me';input={};wrap=value=>({ok:true,projected:value});}
    else if(p[0]==='earnings'){
      action=p[1]==='me'?'payroll.earnings.me':'payroll.earnings.read';input=query;
      if(p[1]==='payees')input.payees=[{type:p[2],id:p[3]}];
      else if(p[1]!=='me')input.payees=parsed.searchParams.getAll('payee').map(value=>{const at=value.indexOf(':');return {type:value.slice(0,at),id:value.slice(at+1)};});
      wrap=value=>({ok:true,...value,...(p[1]==='me'?{earnings:value.earnings[0]}:{})});
    }else if(p[0]==='schedules'){
      if(p[1])target.id=p[1];action=method==='POST'?'payroll.schedule.create':method==='PATCH'?'payroll.schedule.update':method==='DELETE'?'payroll.schedule.archive':p[1]?'payroll.schedule.read':'payroll.schedules.list';if(method==='GET'||method==='DELETE')input=query;
      wrap=value=>({ok:true,[p[1]||method==='POST'?'schedule':'schedules']:value});
    }else if(p[0]==='ledger'||p[0]==='projections'){
      if(p[1])target.id=p[1];action=p[2]==='reverse'?'payroll.ledger.reverse':p[2]==='accrue'?'payroll.projection.accrue':method==='POST'?'payroll.ledger.post':p[1]?'payroll.ledger.read':'payroll.ledger.list';
      if(method==='GET')input=query;else if(action==='payroll.ledger.post')input={entries:Array.isArray(input.entries)?input.entries:[{...input,...(p[0]==='projections'?{state:'projected'}:{})}]};
      wrap=value=>({ok:true,...(p[0]==='projections'&&!p[1]?{projection:value[0]}:Array.isArray(value)?{entries:value}:{entry:value})});
    }else if(p[0]==='batches'){
      if(p[1])target.id=p[1];action=p[2]==='items'?'payroll.batch.item.update':p[2]==='actions'?'payroll.batch.action':method==='POST'?'payroll.batch.create':p[1]?'payroll.batch.read':'payroll.batches.list';if(p[2]==='items')input.item_id=p[3];if(method==='GET')input=query;wrap=value=>({ok:true,...(method==='GET'?{[p[1]?'batch':'batches']:value}:value)});
    }else if(p[0]==='timesheets'&&p[1]==='me'){action='payroll.timesheets.me';input=query;wrap=value=>({ok:true,...value});
    }else if(p[0]==='timesheets'){
      if(p[1])target.id=p[1];action=p[2]==='approve'?'payroll.timesheet.approve':p[2]==='reject'?'payroll.timesheet.reject':p[2]==='clock-out-review'?'payroll.timesheet.clockOutDecide':method==='PATCH'?'payroll.timesheet.correct':'payroll.timesheets.list';if(method==='GET')input=query;wrap=value=>({ok:true,...(p[1]?{timesheet:value}:value)});
    }else if(p[0]==='exports'){action='payroll.exports.catalog';input={};wrap=value=>({ok:true,exports:value});}
    else if(p[0]==='artifacts'){action=method==='POST'?'payroll.artifact.generate':'payroll.artifacts.list';if(method==='GET')input=query;wrap=value=>({ok:true,[method==='POST'?'artifact':'artifacts']:value});}
    if(!action)throw Error('This payroll operation is unavailable.');
    let result;
    try{result=await root.PlatformAPI.publication.invoke(orgId,action,target,input,{...(method!=='GET'?{idempotencyKey:'payroll-'+root.crypto.randomUUID()}:{})});}
    catch(failure){
      // A read the device does not have, without a connection: say so as a read, not as a change that was lost.
      const refused=failure?.status===503&&failure?.data?.error==='offline_unavailable';
      if(method!=='GET'||!(refused||failure instanceof TypeError))throw failure;
      const error=new Error(root.PlatformLanguage?.text?.('shared','offline_not_on_device','This is not saved on this device. Connect to the internet to see it.')??'This is not saved on this device. Connect to the internet to see it.');
      error.offline=true;error.status=503;error.data=failure?.data||{error:'offline_unavailable'};error.cause=failure;
      throw error;
    }
    if(result.receipt&&result.receipt.status!=='succeeded')throw Error(result.message||'The payroll operation did not complete.');
    if(method!=='GET')root.dispatchEvent(new Event('fm:payroll:updated'));
    return wrap(result.value);
  }

  function orgPath(orgId, suffix = ''){
    return `/organizations/${enc(orgId)}${suffix}`;
  }

  const dashboard = (orgId, options = {}) => request(orgPath(orgId, `/dashboard${queryString(options)}`));
  const upcoming = (orgId, options = {}) => request(orgPath(orgId, `/upcoming${queryString(options)}`));

  const earnings = {
    me(orgId, options = {}){
      return request(orgPath(orgId, `/earnings/me${queryString(options)}`));
    },
    // What the signed-in user's pay rules project they will earn from work not done yet: by job, with expected dates.
    // Never posted. Refused (403) without permission to see one's own projections.
    projectedMine(orgId){
      return request(orgPath(orgId, '/earnings/me/projected'));
    },
    forPayee(orgId, payeeType, payeeId, options = {}){
      return request(orgPath(orgId, `/earnings/payees/${enc(payeeType)}/${enc(payeeId)}${queryString(options)}`));
    },
    list(orgId, payees = [], options = {}){
      const values = (Array.isArray(payees) ? payees : [payees]).map((payee) => {
        const source = object(payee);
        const type = clean(source.type || 'organization_user');
        const id = clean(source.id || payee);
        return type && id ? `${type}:${id}` : '';
      }).filter(Boolean);
      return request(orgPath(orgId, `/earnings${queryString({ ...options, payee:values })}`));
    }
  };

  const schedules = {
    list(orgId, options = {}){ return request(orgPath(orgId, `/schedules${queryString({ include_archived:options.includeArchived })}`)); },
    get(orgId, scheduleId){ return request(orgPath(orgId, `/schedules/${enc(scheduleId)}`)); },
    create(orgId, payload = {}){ return request(orgPath(orgId, '/schedules'), { method:'POST', body:payload }); },
    update(orgId, scheduleId, patch = {}){ return request(orgPath(orgId, `/schedules/${enc(scheduleId)}`), { method:'PATCH', body:patch }); },
    archive(orgId, scheduleId, expectedRevision){
      return request(orgPath(orgId, `/schedules/${enc(scheduleId)}${queryString({ expected_revision:expectedRevision })}`), { method:'DELETE' });
    }
  };

  // Pay rules, pay plans and each payee's pay setup. These exist only as published data and actions.
  const paySource = (orgId, exportName, id) => root.PlatformAPI.publication.read(orgId, { provider:'payroll', export:exportName, target:{ scope:'organization', organizationId:orgId, ...(id ? { id } : {}) } })
    .then((result) => { if (result.status !== 'ready') throw Object.assign(new Error(result.message || 'Pay rules are unavailable.'), { code:result.code }); return result.value; });
  const payAction = async (orgId, action, input = {}, id = '', write = true) => {
    const result = await root.PlatformAPI.publication.invoke(orgId, action, { scope:'organization', organizationId:orgId, ...(id ? { id } : {}) }, input, write ? { idempotencyKey:'payroll-' + root.crypto.randomUUID() } : {});
    if (result.receipt && result.receipt.status !== 'succeeded') throw Error(result.message || 'The payroll operation did not complete.');
    if (write) root.dispatchEvent(new Event('fm:payroll:updated'));
    return result.value;
  };
  const payeeId = (payee) => `${payee.type}:${payee.id}`;
  // What someone is paid and when they are paid are one thing: rules, plans, each payee's setup and the defaults under
  // it, with the pay schedule each layer chooses. A default's subject is { type, id }: organization, assignee_kind,
  // worker_classification, role, group_type or company_type.
  const pay = {
    rules(orgId){ return paySource(orgId, 'pay_rules'); },
    splitRules(orgId){ return paySource(orgId, 'pay_split_rules'); },
    plans(orgId){ return paySource(orgId, 'pay_plans'); },
    setups(orgId){ return paySource(orgId, 'pay_setups'); },
    defaults(orgId){ return paySource(orgId, 'pay_defaults'); },
    // One default with who it covers today; an empty one with revision 0 when nothing is saved yet.
    default(orgId, subject){ return paySource(orgId, 'pay_default', payeeId(subject)); },
    // The collections a rule can select from, and the condition operators, parameter types and kinds of earning an editor offers.
    ruleSources(orgId){ return paySource(orgId, 'pay_rule_sources'); },
    vocabulary(orgId){ return paySource(orgId, 'pay_rule_vocabulary'); },
    setup(orgId, payee){ return paySource(orgId, 'pay_setup', payeeId(payee)); },
    units(orgId, payee){ return paySource(orgId, 'pay_units', payeeId(payee)); },
    // Projected earnings for one payee, or projected totals for everyone whose pay comes from rules when payee is left out.
    projected(orgId, payee){ return paySource(orgId, 'projected_earnings', payee ? payeeId(payee) : ''); },
    unresolved(orgId){ return paySource(orgId, 'pay_unresolved'); },
    review(orgId){ return paySource(orgId, 'pay_review'); },
    saveRule(orgId, rule){ return payAction(orgId, 'payroll.payRule.save', rule); },
    // Previews take exactly what the matching save takes and change nothing: who it reaches and what each earning would come to.
    previewRule(orgId, rule){ return payAction(orgId, 'payroll.payRule.preview', rule, '', false); },
    previewPlan(orgId, plan){ return payAction(orgId, 'payroll.payPlan.preview', plan, '', false); },
    previewDefault(orgId, value){ return payAction(orgId, 'payroll.payDefault.preview', value, '', false); },
    // A split rule's preview also carries, per group, how its latest earnings would be divided (`samples`).
    previewSplitRule(orgId, rule){ return payAction(orgId, 'payroll.paySplitRule.preview', rule, '', false); },
    // Which schedule pays one kind of a payee's earnings on a day, and which layer chose it. Null when nothing is chosen.
    resolveSchedule(orgId, payee, earningKind, date){ return payAction(orgId, 'payroll.paySchedule.resolve', { payee:{ type:payee.type, id:payee.id }, ...(earningKind ? { earning_kind:earningKind } : {}), ...(date ? { date } : {}) }, '', false); },
    archiveRule(orgId, id, expectedRevision){ return payAction(orgId, 'payroll.payRule.archive', { id, ...(expectedRevision === undefined ? {} : { expected_revision:expectedRevision }) }); },
    saveSplitRule(orgId, rule){ return payAction(orgId, 'payroll.paySplitRule.save', rule); },
    archiveSplitRule(orgId, id, expectedRevision){ return payAction(orgId, 'payroll.paySplitRule.archive', { id, ...(expectedRevision === undefined ? {} : { expected_revision:expectedRevision }) }); },
    savePlan(orgId, plan){ return payAction(orgId, 'payroll.payPlan.save', plan); },
    archivePlan(orgId, id, expectedRevision){ return payAction(orgId, 'payroll.payPlan.archive', { id, ...(expectedRevision === undefined ? {} : { expected_revision:expectedRevision }) }); },
    previewSetup(orgId, setup){ return payAction(orgId, 'payroll.paySetup.preview', setup, '', false); },
    saveSetup(orgId, setup){ return payAction(orgId, 'payroll.paySetup.save', setup); },
    saveDefault(orgId, value){ return payAction(orgId, 'payroll.payDefault.save', value); },
    refreshEarnings(orgId, payees){ return payAction(orgId, 'payroll.earnings.refresh', payees && payees.length ? { payees } : {}); },
    declineCorrection(orgId, entryId, note = ''){ return payAction(orgId, 'payroll.correction.decline', note ? { note } : {}, entryId); }
  };

  const ledger = {
    list(orgId, options = {}){ return request(orgPath(orgId, `/ledger${queryString(options)}`)); },
    get(orgId, entryId){ return request(orgPath(orgId, `/ledger/${enc(entryId)}`)); },
    create(orgId, payload = {}){ return request(orgPath(orgId, '/ledger'), { method:'POST', body:payload }); },
    reverse(orgId, entryId, payload = {}){ return request(orgPath(orgId, `/ledger/${enc(entryId)}/reverse`), { method:'POST', body:payload }); },
    project(orgId, payload = {}){ return request(orgPath(orgId, '/projections'), { method:'POST', body:payload }); },
    accrueProjection(orgId, entryId){ return request(orgPath(orgId, `/projections/${enc(entryId)}/accrue`), { method:'POST', body:{} }); }
  };

  const batches = {
    list(orgId, options = {}){ return request(orgPath(orgId, `/batches${queryString(options)}`)); },
    get(orgId, batchId){ return request(orgPath(orgId, `/batches/${enc(batchId)}`)); },
    create(orgId, payload = {}){ return request(orgPath(orgId, '/batches'), { method:'POST', body:payload }); },
    updateItem(orgId, batchId, itemId, patch = {}){
      return request(orgPath(orgId, `/batches/${enc(batchId)}/items/${enc(itemId)}`), { method:'PATCH', body:patch });
    },
    action(orgId, batchId, action, options = {}){
      return request(orgPath(orgId, `/batches/${enc(batchId)}/actions`), {
        method:'POST',
        body:{ action, ...(options.payment_reference ? { payment_reference:options.payment_reference } : {}),
          ...(Array.isArray(options.approvers) ? { approvers:options.approvers } : {}), ...(options.note ? { note:options.note } : {}), metadata:object(options.metadata) }
      });
    }
  };

  const artifacts = {
    catalog(orgId){ return request(orgPath(orgId, '/exports/catalog')); },
    list(orgId, options = {}){ return request(orgPath(orgId, `/artifacts${queryString(options)}`)); },
    create(orgId, payload = {}){ return request(orgPath(orgId, '/artifacts'), { method:'POST', body:payload }); },
    downloadUrl(orgId, artifactId){ return url(orgPath(orgId, `/artifacts/${enc(artifactId)}/download`)); }
  };

  const timesheets = {
    list(orgId, options = {}){ return request(orgPath(orgId, `/timesheets${queryString(options)}`)); },
    // The signed-in user's own timesheets. Needs only the time clock permission.
    mine(orgId, options = {}){ return request(orgPath(orgId, `/timesheets/me${queryString(options)}`)); },
    update(orgId, shiftId, patch = {}){ return request(orgPath(orgId, `/timesheets/${enc(shiftId)}`), { method:'PATCH', body:patch }); },
    approve(orgId, shiftId, payload = {}){ return request(orgPath(orgId, `/timesheets/${enc(shiftId)}/approve`), { method:'POST', body:payload }); },
    reject(orgId, shiftId, payload = {}){ return request(orgPath(orgId, `/timesheets/${enc(shiftId)}/reject`), { method:'POST', body:payload }); },
    // A forgotten clock-out: { decision:'approve'|'reject', clocked_out_at?, note?, expected_revision } (docs/architecture/time-clock-edge-cases.md).
    decideClockOut(orgId, shiftId, payload = {}){ return request(orgPath(orgId, `/timesheets/${enc(shiftId)}/clock-out-review`), { method:'POST', body:payload }); },
    // What people's hours are worth from their pay rules (payroll/timesheets.ts timesheetPay): reads the ledger, works nothing out.
    pay(orgId, { from, through, userIds = [], branch_ids } = {}){ return published.read(orgId, 'timesheet_pay', { ...(from ? { from } : {}), ...(through ? { through } : {}), payees:userIds.slice(0, 100).map((id) => ({ type:'organization_user', id })), ...(branch_ids ? { branch_ids } : {}) }); }
  };

  // Published reads and actions with no HTTP shape of their own.
  const published = {
    read(orgId, exportName, args = {}, id = ''){
      return root.PlatformAPI.publication.read(orgId, { provider:'payroll', export:exportName, target:{ scope:'organization', organizationId:orgId, ...(id ? { id } : {}) }, ...(Object.keys(args).length ? { args } : {}) })
        .then((result) => { if (result.status !== 'ready') throw Object.assign(new Error(result.message || 'Payroll is unavailable.'), { code:result.code, status:result.status }); return result.value; });
    },
    invoke(orgId, action, input = {}, id = '', write = true){ return payAction(orgId, action, input, id, write); }
  };
  // Payments made outside a pay run. The next run that pays the payee takes them off, so nobody is paid twice.
  const offCycle = {
    list(orgId, options = {}){ return published.read(orgId, 'off_cycle_payments', options); },
    record(orgId, payment){ return published.invoke(orgId, 'payroll.offCycle.record', payment); },
    remove(orgId, entryId){ return published.invoke(orgId, 'payroll.offCycle.remove', {}, entryId); }
  };
  // Pay runs waiting for the signed-in user as a named approver, and their decision.
  const approvals = {
    mine(orgId){ return published.read(orgId, 'my_approvals'); },
    decide(orgId, batchId, decision, note = ''){ return published.invoke(orgId, 'payroll.batch.decide', { decision, ...(note ? { note } : {}) }, batchId); }
  };
  // Work orders finalized to be paid at closeout, with the earnings they produced.
  const finalizedWork = (orgId, options = {}) => published.read(orgId, 'finalized_work', options);

  const api = {
    version:1,
    published,
    offCycle,
    approvals,
    finalizedWork,
    configure,
    baseUrl,
    url,
    request,
    queryString,
    dashboard,
    upcoming,
    earnings,
    schedules,
    pay,
    ledger,
    batches,
    timesheets,
    artifacts
  };

  configure({ baseUrl:APP.payrollApiBase || '' });
  root.PayrollAPI = api;
})();
