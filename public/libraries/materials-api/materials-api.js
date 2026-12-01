/* libraries/materials-api/materials-api.js
 * Browser client for /v1/materials.
 */
(function(){
  const root = window;
  const APP = root.__APP || {};
  const state = { baseUrl: '', defaultHeaders: {} };

  function cleanText(value){ return String(value ?? '').trim(); }
  function enc(value){ return encodeURIComponent(cleanText(value)); }

  function defaultBaseUrl(){
    if (APP.materialsApiBase) return cleanText(APP.materialsApiBase).replace(/\/+$/, '');
    if (APP.platformApiBase) return cleanText(APP.platformApiBase).replace(/\/v1\/platform\/?$/i, '/v1/materials').replace(/\/+$/, '');
    const host = cleanText(location.hostname).toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost') return `${location.origin}/v1/materials`;
    return `${location.origin}/v1/materials`;
  }

  function configure(options = {}){
    if (options.baseUrl) state.baseUrl = cleanText(options.baseUrl).replace(/\/+$/, '');
    if (options.headers && typeof options.headers === 'object') state.defaultHeaders = { ...state.defaultHeaders, ...options.headers };
    return api;
  }

  function baseUrl(){
    if (!state.baseUrl) state.baseUrl = defaultBaseUrl();
    return state.baseUrl;
  }

  function url(path = ''){
    const raw = cleanText(path);
    if (/^https?:\/\//i.test(raw)) return raw;
    const base = baseUrl();
    if (!base) return '';
    return `${base}/${raw.replace(/^\/+/, '')}`;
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

  function jsonBody(body){
    if (body == null || body instanceof FormData || typeof body === 'string') return body;
    return JSON.stringify(body);
  }

  function requestHeaders(options, body){
    const method = cleanText(options.method || 'GET').toUpperCase();
    const headers = {
      Accept: 'application/json',
      ...state.defaultHeaders,
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    };
    const csrf = csrfToken();
    if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method) && !headers['X-Platform-CSRF']) headers['X-Platform-CSRF'] = csrf;
    return headers;
  }

  async function request(path, options = {}){
    const requestUrl = url(path);
    if (!requestUrl) {
      const error = new Error('Materials API is not configured for this frontend session.');
      error.status = 0;
      error.data = { ok: false, missing: true };
      throw error;
    }
    const body = jsonBody(options.body);
    const res = await fetch(requestUrl, {
      ...options,
      body,
      cache: options.cache || 'no-store',
      credentials: options.credentials || 'include',
      headers: requestHeaders(options, body)
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch(e) {}
    if (!res.ok || data?.ok === false) {
      const error = new Error(cleanText(data?.message || data?.error) || `Materials API request failed (${res.status})`);
      error.status = res.status;
      error.data = data;
      error.responseText = text;
      throw error;
    }
    return data;
  }

  function listPath(orgId, listId, suffix = ''){
    return `/organizations/${enc(orgId)}/material-lists/${enc(listId)}${suffix}`;
  }

  function orderPath(orgId, orderId, suffix = ''){
    return `/organizations/${enc(orgId)}/material-orders/${enc(orderId)}${suffix}`;
  }

  const resourceTypes={list:orgId=>request(`/organizations/${enc(orgId)}/resource-types`),create:(orgId,input)=>request(`/organizations/${enc(orgId)}/resource-types`,{method:'POST',body:input}),patch:(orgId,id,input)=>request(`/organizations/${enc(orgId)}/resource-types/${enc(id)}`,{method:'PATCH',body:input}),archive:(orgId,id,input={})=>request(`/organizations/${enc(orgId)}/resource-types/${enc(id)}`,{method:'DELETE',body:input})};
  const projects = {
    list(orgId, projectId){
      return request(`/organizations/${enc(orgId)}/projects/${enc(projectId)}/material-lists`);
    },
    initializeFromScope(orgId, projectId, options = {}){
      return request(`/organizations/${enc(orgId)}/projects/${enc(projectId)}/material-lists/initialize-from-scope`, {
        method: 'POST',
        body: options || {}
      });
    },
    create(orgId, projectId, materialList = {}){
      return request(`/organizations/${enc(orgId)}/projects/${enc(projectId)}/material-lists`, {
        method: 'POST',
        body: materialList || {}
      });
    }
  };

  const lists = {
    get(orgId, listId){ return request(listPath(orgId, listId)); },
    patch(orgId, listId, patch = {}){ return request(listPath(orgId, listId), { method: 'PATCH', body: patch || {} }); },
    archive(orgId, listId, options = {}){ return request(listPath(orgId, listId), { method: 'DELETE', body: options || {} }); },
    versions(orgId, listId){ return request(listPath(orgId, listId, '/versions')); },
    createVersion(orgId, listId, version = {}){ return request(listPath(orgId, listId, '/versions'), { method: 'POST', body: version || {} }); },
    orders(orgId, listId){ return request(listPath(orgId, listId, '/orders')); },
    createOrder(orgId, listId, order = {}){ return request(listPath(orgId, listId, '/orders'), { method: 'POST', body: order || {} }); },
    scheduleEvent(orgId, listId, options = {}){ return request(listPath(orgId, listId, '/schedule-event'), { method: 'POST', body: options || {} }); },
    events(orgId, listId){ return request(listPath(orgId, listId, '/events')); }
  };

  const orders = {
    get(orgId, orderId){ return request(orderPath(orgId, orderId)); },
    patch(orgId, orderId, patch = {}){ return request(orderPath(orgId, orderId), { method: 'PATCH', body: patch || {} }); },
    deliveries(orgId, orderId){ return request(orderPath(orgId, orderId, '/deliveries')); },
    recordDelivery(orgId, orderId, delivery = {}){ return request(orderPath(orgId, orderId, '/deliveries'), { method: 'POST', body: delivery || {} }); }
  };

  const deliveries = {
    patch(orgId, deliveryId, patch = {}){
      return request(`/organizations/${enc(orgId)}/material-deliveries/${enc(deliveryId)}`, { method: 'PATCH', body: patch || {} });
    }
  };

  const supplierPath=(orgId,id='')=>`/organizations/${enc(orgId)}/suppliers${id?`/${enc(id)}`:''}`;
  const suppliers={list:orgId=>request(supplierPath(orgId)),create:(orgId,input)=>request(supplierPath(orgId),{method:'POST',body:input}),save:(orgId,id,input)=>request(supplierPath(orgId,id),{method:'PATCH',body:input}),archive:(orgId,id,input={})=>request(supplierPath(orgId,id),{method:'DELETE',body:input}),
    createLocation:(orgId,id,input)=>request(`${supplierPath(orgId,id)}/locations`,{method:'POST',body:input}),saveLocation:(orgId,id,locationId,input)=>request(`${supplierPath(orgId,id)}/locations/${enc(locationId)}`,{method:'PATCH',body:input}),archiveLocation:(orgId,id,locationId,input={})=>request(`${supplierPath(orgId,id)}/locations/${enc(locationId)}`,{method:'DELETE',body:input}),
    // A price sheet read for review (GP-246): { file:{ name, content_type, data_base64 | text }, items:[{ id, name, code, unit, manufacturer }] } -> { sheet:{ rows, warnings } }. Saves nothing.
    readPriceSheet:(orgId,id,input)=>request(`${supplierPath(orgId,id)}/price-sheet`,{method:'POST',body:input})};
  // Labor lists come from their assignee's pay sheet: compare assignees, preview or generate the list, then commit it.
  const laborPath=(orgId,listId,rest)=>`/organizations/${enc(orgId)}/lists/${enc(listId)}/${rest}`;
  const labor={workOrders:(orgId,projectId)=>request(`/organizations/${enc(orgId)}/projects/${enc(projectId)}/work-orders`),generateWorkOrder:(orgId,projectId,input={})=>request(`/organizations/${enc(orgId)}/projects/${enc(projectId)}/work-orders`,{method:'POST',body:input}),compare:(orgId,listId,input={})=>request(laborPath(orgId,listId,'assignee-pay'),{method:'POST',body:input}),compareProject:(orgId,projectId,input={})=>request(`/organizations/${enc(orgId)}/projects/${enc(projectId)}/assignee-pay`,{method:'POST',body:input}),preview:(orgId,listId,input={})=>request(laborPath(orgId,listId,'generate/preview'),{method:'POST',body:input}),generate:(orgId,listId,input={})=>request(laborPath(orgId,listId,'generate'),{method:'POST',body:input}),commit:(orgId,listId,input={})=>request(laborPath(orgId,listId,'commit'),{method:'POST',body:input}),commitments:(orgId,projectId)=>request(`/organizations/${enc(orgId)}/projects/${enc(projectId)}/labor-commitments`),requirements:(orgId,projectId,input={})=>request(`/organizations/${enc(orgId)}/projects/${enc(projectId)}/requirements`,{method:'POST',body:input}),saveManualScope:(orgId,projectId,work)=>request(`/organizations/${enc(orgId)}/projects/${enc(projectId)}/scope/manual`,{method:'PUT',body:{work}})};
  // A file the server makes (a purchase order or shopping list PDF), as a blob with the name it gave it.
  async function download(path, options = {}){
    const body = jsonBody(options.body);
    const res = await fetch(url(path), { ...options, body, cache: 'no-store', credentials: 'include', headers: { ...requestHeaders(options, body), Accept: 'application/pdf,application/json' } });
    if (!res.ok) {
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch(e) {}
      const error = new Error(cleanText(data?.message || data?.error) || `Materials API request failed (${res.status})`);
      error.status = res.status;
      error.data = data;
      throw error;
    }
    const disposition = res.headers.get('Content-Disposition') || '';
    const fileName = (disposition.match(/filename="([^"]+)"/) || [])[1] || 'document.pdf';
    return { blob: await res.blob(), fileName, headers: res.headers };
  }
  // The order window's purchase orders, supplier emails and shopping lists (v1/materials/ordering.ts).
  const projectOrderPath=(orgId,projectId,rest)=>`/organizations/${enc(orgId)}/projects/${enc(projectId)}/${rest}`;
  const ordering={
    previewPurchaseOrder:(orgId,projectId,input)=>request(projectOrderPath(orgId,projectId,'purchase-orders/preview'),{method:'POST',body:input}),
    savePurchaseOrder:(orgId,projectId,input)=>request(projectOrderPath(orgId,projectId,'purchase-orders'),{method:'POST',body:input}),
    purchaseOrderWorkflow:(orgId)=>request(`/organizations/${enc(orgId)}/purchase-orders/workflow`),
    purchaseOrderPdf:(orgId,projectId,input)=>download(projectOrderPath(orgId,projectId,'purchase-orders/pdf'),{method:'POST',body:input}),
    sendSupplierEmail:(orgId,projectId,input)=>request(projectOrderPath(orgId,projectId,'supplier-emails'),{method:'POST',body:input}),
    createShoppingList:(orgId,projectId,input)=>request(projectOrderPath(orgId,projectId,'shopping-lists'),{method:'POST',body:input}),
    shoppingList:(orgId,projectId,id)=>request(projectOrderPath(orgId,projectId,`shopping-lists/${enc(id)}`)),
    shareShoppingList:(orgId,projectId,id,input)=>request(projectOrderPath(orgId,projectId,`shopping-lists/${enc(id)}/share`),{method:'POST',body:input}),
    shoppingListPdf:(orgId,projectId,id)=>download(projectOrderPath(orgId,projectId,`shopping-lists/${enc(id)}/pdf`)),
    // GP-399: material lists as a PDF (all of the project's when listIds is empty), nothing saved.
    shownMaterialListPdf:(orgId,projectId,input)=>download(projectOrderPath(orgId,projectId,'material-lists/pdf'),{method:'POST',body:input}),
    materialListPdf:(orgId,projectId,listIds=[])=>{const ids=(Array.isArray(listIds)?listIds:[listIds]).map(cleanText).filter(Boolean);return download(projectOrderPath(orgId,projectId,`material-lists/pdf${ids.length?`?list_ids=${enc(ids.join(','))}`:''}`));},
    // The project's work order: emailed ({ to: [emails], subject, text, html?, idempotency_key?, attach_pdf? }) or downloaded.
    sendWorkOrderEmail:(orgId,projectId,input)=>request(projectOrderPath(orgId,projectId,'work-order-emails'),{method:'POST',body:input}),
    workOrderPdf:(orgId,projectId)=>download(projectOrderPath(orgId,projectId,'work-order/pdf'))
  };
  const api = { configure, baseUrl, url, request, download, projects, resourceTypes, suppliers, labor, lists, orders, deliveries, ordering };
  configure({ baseUrl: APP.materialsApiBase || '' });
  root.MaterialsAPI = api;
})();
