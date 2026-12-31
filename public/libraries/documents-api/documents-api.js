/* libraries/documents-api/documents-api.js
 * Browser client for /v1/documents — the document engine.
 *
 * Covers template + theme management, document instances, resolution for
 * live preview, snapshots/sending, PDFs, output recording, ingestion, and
 * the public (token) portal endpoints. See docs/document-engine-contracts.md.
 */
(function(){
  const root = window;
  const APP = root.__APP || {};
  const state = { baseUrl: '', defaultHeaders: {} };

  function cleanText(value){ return String(value ?? '').trim(); }
  function enc(value){ return encodeURIComponent(cleanText(value)); }

  function defaultBaseUrl(){
    if (APP.documentsApiBase) return cleanText(APP.documentsApiBase).replace(/\/+$/, '');
    if (APP.platformApiBase) return cleanText(APP.platformApiBase).replace(/\/v1\/platform\/?$/i, '/v1/documents').replace(/\/+$/, '');
    const host = cleanText(location.hostname).toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost') return `${location.origin}/v1/documents`;
    return `${location.origin}/v1/documents`;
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
    const sessionName = String(window.__APP?.platformSessionCookieName || 'fm_platform_session').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionName)) return '';
    const prefix = sessionName + '_csrf=';
    const value = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(prefix));
    try { return value ? decodeURIComponent(value.slice(prefix.length)) : ''; }
    catch { return ''; }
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
      const error = new Error('Documents API is not configured for this frontend session.');
      error.status = 0;
      error.data = { ok: false, missing: true };
      throw error;
    }
    const body = jsonBody(options.body);
    // Offline (docs/architecture/offline.md, "Documents"): a document that is on the device can be read, and a
    // draft can be made from a template that is on the device and edited. Everything else needs the server
    // (sending, signing, PDF, invoices and other documents the server makes, steps that do something there).
    // Say that in plain words, not "Failed to fetch".
    const needsConnection = (cause) => {
      const reading = ['GET', 'HEAD'].includes(cleanText(options.method || 'GET').toUpperCase()) || /\/resolve$/.test(String(path).split('?')[0]);
      const message = reading
        ? (window.PlatformLanguage?.text?.('shared', 'offline_document_not_saved', 'This document is not saved on this device. Connect to the internet to open it.') ?? 'This document is not saved on this device. Connect to the internet to open it.')
        : (window.PlatformLanguage?.text?.('shared', 'offline_document_step_needs_connection', OFFLINE_NEEDS_CONNECTION) ?? OFFLINE_NEEDS_CONNECTION);
      const error = new Error(message);
      error.status = 0;
      error.offline = true;
      error.cause = cause;
      return error;
    };
    let res;
    try {
      res = await fetch(requestUrl, {
        ...options,
        body,
        cache: options.cache || 'no-store',
        credentials: options.credentials || 'include',
        headers: requestHeaders(options, body)
      });
    } catch (cause) {
      if (cause?.name === 'AbortError') throw cause;
      throw needsConnection(cause);
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch(e) {}
    // The service worker's own answer for a change it cannot queue.
    if (res.status === 503 && data?.error === 'offline_unavailable') throw needsConnection(null);
    if (!res.ok || data?.ok === false) {
      const error = new Error(cleanText(data?.message || data?.error) || `Documents API request failed (${res.status})`);
      error.status = res.status;
      error.data = data;
      error.responseText = text;
      throw error;
    }
    return data;
  }

  const OFFLINE_NEEDS_CONNECTION = 'This needs a connection. Without one you can make a document from a template saved on this device and edit drafts. Sending, signing, PDFs, invoices, change orders and steps that act on the server wait until you reconnect.';

  /** A document id made here (the server's own format), so a document made without a connection is the same record when it is sent. */
  function newDocumentId(){
    const bytes = new Uint8Array(10);
    (root.crypto || root.msCrypto).getRandomValues(bytes);
    return 'doc_' + [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  function withDocumentId(body){
    return body && typeof body === 'object' && !(body instanceof FormData) && !cleanText(body.id) ? { id: newDocumentId(), ...body } : body;
  }

  function query(params = {}){
    const pairs = Object.entries(params)
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => `${enc(key)}=${enc(value)}`);
    return pairs.length ? `?${pairs.join('&')}` : '';
  }

  const templates = {
    list(orgId, filters = {}){ return request(`/organizations/${enc(orgId)}/templates${query(filters)}`); },
    create(orgId, template = {}){ return request(`/organizations/${enc(orgId)}/templates`, { method: 'POST', body: template }); },
    get(orgId, templateId){ return request(`/organizations/${enc(orgId)}/templates/${enc(templateId)}`); },
    patch(orgId, templateId, patch = {}){ return request(`/organizations/${enc(orgId)}/templates/${enc(templateId)}`, { method: 'PATCH', body: patch }); },
    archive(orgId, templateId){ return request(`/organizations/${enc(orgId)}/templates/${enc(templateId)}`, { method: 'DELETE' }); },
    /** `{ pictures: 1 }`: a page picture, when and who for each version, without the definitions (documents/thumbnails.ts). */
    versions(orgId, templateId, filters = {}){ return request(`/organizations/${enc(orgId)}/templates/${enc(templateId)}/versions${query(filters)}`); },
    versionPages(orgId, templateId, version){ return request(`/organizations/${enc(orgId)}/templates/${enc(templateId)}/versions/${enc(version)}/pages`); },
    version(orgId, templateId, version){ return request(`/organizations/${enc(orgId)}/templates/${enc(templateId)}/versions/${enc(version)}`); },
    /** What a template's values are, in plain words: what is 'describe', 'list' or 'change' (libraries/doc-fields). */
    variables(orgId, what, body){ return request(`/organizations/${enc(orgId)}/template-variables/${enc(what)}`, { method: 'POST', body }); },
    publish(orgId, templateId, body = {}){ return request(`/organizations/${enc(orgId)}/templates/${enc(templateId)}/publish`, { method: 'POST', body }); },
    // The template being edited (documents/template-drafts.ts): its draft, else the published definition; save, discard.
    editing(orgId, templateId){ return request(`/organizations/${enc(orgId)}/templates/${enc(templateId)}/editing`); },
    saveDraft(orgId, templateId, body = {}){ return request(`/organizations/${enc(orgId)}/templates/${enc(templateId)}/draft`, { method: 'PUT', body }); },
    discardDraft(orgId, templateId){ return request(`/organizations/${enc(orgId)}/templates/${enc(templateId)}/draft`, { method: 'DELETE' }); },
    // Vision template generation: { name?, document_type?, notes?, files:
    // [{file_name, content_type?, data_base64}] } → { template, notes }.
    fromExamples(orgId, body = {}){ return request(`/organizations/${enc(orgId)}/templates/from-examples`, { method: 'POST', body }); }
  };

  const themes = {
    list(orgId){ return request(`/organizations/${enc(orgId)}/themes`); },
    create(orgId, theme = {}){ return request(`/organizations/${enc(orgId)}/themes`, { method: 'POST', body: theme }); },
    get(orgId, themeId){ return request(`/organizations/${enc(orgId)}/themes/${enc(themeId)}`); },
    patch(orgId, themeId, patch = {}){ return request(`/organizations/${enc(orgId)}/themes/${enc(themeId)}`, { method: 'PATCH', body: patch }); },
    archive(orgId, themeId){ return request(`/organizations/${enc(orgId)}/themes/${enc(themeId)}`, { method: 'DELETE' }); },
    publish(orgId, themeId, body = {}){ return request(`/organizations/${enc(orgId)}/themes/${enc(themeId)}/publish`, { method: 'POST', body }); },
    versions(orgId, themeId, filters = {}){ return request(`/organizations/${enc(orgId)}/themes/${enc(themeId)}/versions${query(filters)}`); },
    version(orgId, themeId, version){ return request(`/organizations/${enc(orgId)}/themes/${enc(themeId)}/versions/${enc(version)}`); },
    // The theme being edited (documents/theme-drafts.ts): its draft, else the published definition; save, discard, publish.
    editing(orgId, themeId){ return request(`/organizations/${enc(orgId)}/themes/${enc(themeId)}/editing`); },
    saveDraft(orgId, themeId, definition){ return request(`/organizations/${enc(orgId)}/themes/${enc(themeId)}/draft`, { method: 'PUT', body: { definition } }); },
    discardDraft(orgId, themeId){ return request(`/organizations/${enc(orgId)}/themes/${enc(themeId)}/draft`, { method: 'DELETE' }); },
    publishDraft(orgId, themeId){ return request(`/organizations/${enc(orgId)}/themes/${enc(themeId)}/draft/publish`, { method: 'POST', body: {} }); }
  };

  function documentPath(orgId, documentId, suffix = ''){
    return `/organizations/${enc(orgId)}/documents/${enc(documentId)}${suffix}`;
  }

  const documents = {
    settings(orgId, branchId = "default"){ return request(`/organizations/${enc(orgId)}/settings${query({ branch_id: branchId })}`); },
    types(orgId){ return request(`/organizations/${enc(orgId)}/document-types`); },
    saveTypes(orgId, types, assignments){ return request(`/organizations/${enc(orgId)}/document-types`, { method: "PUT", body: { types, assignments } }); },
    pinTemplates(orgId, templateIds){ return request(`/organizations/${enc(orgId)}/settings/pinned-templates`, { method: "PUT", body: { template_ids: templateIds } }); },
    listForProject(orgId, projectId, filters = {}){ return request(`/organizations/${enc(orgId)}/projects/${enc(projectId)}/documents${query(filters)}`); },
    createForProject(orgId, projectId, body = {}){ return request(`/organizations/${enc(orgId)}/projects/${enc(projectId)}/documents`, { method: 'POST', body: withDocumentId(body) }); },
    // Standalone documents (doc-first flows): no project yet; attach later via
    // patch(orgId, documentId, { project_id }). listStandalone powers the
    // My Projects "Drafts" view.
    listStandalone(orgId){ return request(`/organizations/${enc(orgId)}/documents`); },
    // Every document the person may see, on any project or none, each naming its project (the company Documents app, GP-69).
    listOrganization(orgId){ return request(`/organizations/${enc(orgId)}/documents?scope=organization`); },
    createStandalone(orgId, body = {}){ return request(`/organizations/${enc(orgId)}/documents`, { method: 'POST', body: withDocumentId(body) }); },
    get(orgId, documentId){ return request(documentPath(orgId, documentId)); },
    patch(orgId, documentId, patch = {}){ return request(documentPath(orgId, documentId), { method: 'PATCH', body: patch }); },
    archive(orgId, documentId){ return request(documentPath(orgId, documentId), { method: 'DELETE' }); },
    resolve(orgId, documentId, body = {}){ return request(documentPath(orgId, documentId, '/resolve'), { method: 'POST', body }); },
    // Editing as sent: values typed into the rendered document
    // ({ writes: [{ path, text }] }) and/or one text override
    // ({ text: { node_id, blocks|null, base } }); returns the document and a
    // traced resolution.
    // Without a connection the edit waits on the device and its answer has no resolved view: the resolve read
    // gives the last resolved one with the edit applied (the offline documents contract).
    async editAsSent(orgId, documentId, body = {}){
      const saved = await request(documentPath(orgId, documentId, '/as-sent'), { method: 'POST', body });
      if (saved && !saved.resolved_definition) {
        const view = await request(documentPath(orgId, documentId, '/resolve'), { method: 'POST', body: { trace: true } });
        return { ...view, ...saved };
      }
      return saved;
    },
    issue(orgId, documentId, body = {}){ return request(documentPath(orgId, documentId, '/issue'), { method: 'POST', body }); },
    send(orgId, documentId, body = {}){ return request(documentPath(orgId, documentId, '/send'), { method: 'POST', body }); },
    snapshots(orgId, documentId){ return request(documentPath(orgId, documentId, '/snapshots')); },
    // Whether a newer version of the document's theme, or newer branding, exists than the ones it keeps; moving to
    // them is patch(orgId, documentId, { style_update: true }) (v1/documents/style-pins.ts).
    styleStatus(orgId, documentId){ return request(documentPath(orgId, documentId, '/style')); },
    createSnapshot(orgId, documentId, body = {}){ return request(documentPath(orgId, documentId, '/snapshots'), { method: 'POST', body }); },
    generatePdf(orgId, documentId, body = {}){ return request(documentPath(orgId, documentId, '/pdf'), { method: 'POST', body }); },
    pdfUrl(orgId, documentId, options = {}){
      const mediaId = cleanText(options.media_id || options.mediaId);
      return url(documentPath(orgId, documentId, `/pdf${mediaId ? `?media_id=${enc(mediaId)}` : ''}`));
    },
    recordOutput(orgId, documentId, key, body = {}){ return request(documentPath(orgId, documentId, `/outputs/${enc(key)}`), { method: 'POST', body }); },
    events(orgId, documentId){ return request(documentPath(orgId, documentId, '/events')); },
    // Workflow runtime (contract §8): the workflow attached to an instance and
    // its persisted step state. Routes are being built in parallel — callers
    // must treat failures as "no workflow" (see doc-workflow integration).
    workflow(orgId, documentId){ return request(documentPath(orgId, documentId, '/workflow')); },
    workflowState(orgId, documentId, body = {}){ return request(documentPath(orgId, documentId, '/workflow/state'), { method: 'POST', body }); }
  };

  // Workflow definitions (collection `document_workflows`, versioned like
  // templates — contract §8).
  const workflows = {
    list(orgId, filters = {}){ return request(`/organizations/${enc(orgId)}/workflows${query(filters)}`); },
    /** Document workflows, call scripts and staff workflows together: [{ id, name, kind: 'document'|'call_script'|'staff', status, tags, current_version, updated_at, has_draft, icon, flow }]. */
    async library(orgId, { archived = false, ...filters } = {}){ return (await request(`/organizations/${enc(orgId)}/workflows/library${query({ ...filters, ...(archived ? { archived: '1' } : {}) })}`)).workflows || []; },
    /** The ready-made call scripts to start one from: [{ id, name, description, definition }]. */
    async starts(orgId){ return (await request(`/organizations/${enc(orgId)}/workflows/library${query({ starts: '1' })}`)).starts || []; },
    create(orgId, workflow = {}){ return request(`/organizations/${enc(orgId)}/workflows`, { method: 'POST', body: workflow }); },
    get(orgId, workflowId){ return request(`/organizations/${enc(orgId)}/workflows/${enc(workflowId)}`); },
    patch(orgId, workflowId, patch = {}){ return request(`/organizations/${enc(orgId)}/workflows/${enc(workflowId)}`, { method: 'PATCH', body: patch }); },
    archive(orgId, workflowId){ return request(`/organizations/${enc(orgId)}/workflows/${enc(workflowId)}`, { method: 'DELETE' }); },
    versions(orgId, workflowId, filters = {}){ return request(`/organizations/${enc(orgId)}/workflows/${enc(workflowId)}/versions${query(filters)}`); },
    version(orgId, workflowId, version){ return request(`/organizations/${enc(orgId)}/workflows/${enc(workflowId)}/versions/${enc(version)}`); },
    publish(orgId, workflowId, body = {}){ return request(`/organizations/${enc(orgId)}/workflows/${enc(workflowId)}/publish`, { method: 'POST', body }); }
  };

  // Doc Studio folders (Marketing + custom tabs) and their items. Items are
  // unversioned: doc kinds autosave `definition` via patch { expected_revision }.
  const folders = {
    list(orgId, filters = {}){ return request(`/organizations/${enc(orgId)}/folders${query(filters)}`); },
    create(orgId, folder = {}){ return request(`/organizations/${enc(orgId)}/folders`, { method: 'POST', body: folder }); },
    patch(orgId, folderId, patch = {}){ return request(`/organizations/${enc(orgId)}/folders/${enc(folderId)}`, { method: 'PATCH', body: patch }); },
    archive(orgId, folderId){ return request(`/organizations/${enc(orgId)}/folders/${enc(folderId)}`, { method: 'DELETE' }); },
    items: {
      list(orgId, folderId, filters = {}){ return request(`/organizations/${enc(orgId)}/folders/${enc(folderId)}/items${query(filters)}`); },
      create(orgId, folderId, item = {}){ return request(`/organizations/${enc(orgId)}/folders/${enc(folderId)}/items`, { method: 'POST', body: item }); },
      get(orgId, folderId, itemId){ return request(`/organizations/${enc(orgId)}/folders/${enc(folderId)}/items/${enc(itemId)}`); },
      versions(orgId, folderId, itemId){ return request(`/organizations/${enc(orgId)}/folders/${enc(folderId)}/items/${enc(itemId)}/versions`); },
      patch(orgId, folderId, itemId, patch = {}){ return request(`/organizations/${enc(orgId)}/folders/${enc(folderId)}/items/${enc(itemId)}`, { method: 'PATCH', body: patch }); },
      archive(orgId, folderId, itemId){ return request(`/organizations/${enc(orgId)}/folders/${enc(folderId)}/items/${enc(itemId)}`, { method: 'DELETE' }); }
    },
    itemPdfUrl(orgId, folderId, itemId){ return url(`/organizations/${enc(orgId)}/folders/${enc(folderId)}/items/${enc(itemId)}/pdf`); }
  };

  // The widgets a template can use and how they look with sample data (docs/architecture/document-widgets.md).
  const widgets = {
    list(orgId){ return request(`/organizations/${enc(orgId)}/widgets`); },
    previews(orgId, items){ return request(`/organizations/${enc(orgId)}/widgets/previews`, { method: 'POST', body: { items } }); },
    priceBookLines(orgId, body = {}){ return request(`/organizations/${enc(orgId)}/widgets/price-book-lines`, { method: 'POST', body }); }
  };

  const catalog = {
    get(orgId, filters = {}){ return request(`/organizations/${enc(orgId)}/catalog${query(filters)}`); }
  };

  // Document history (docs/architecture/document-history.md). Revisions are
  // numbered; "current" stands for the live document in reads and diffs.
  const revisionsBase = (orgId, documentId) => `/organizations/${enc(orgId)}/documents/${enc(documentId)}/revisions`;
  const revisions = {
    list(orgId, documentId){ return request(revisionsBase(orgId, documentId)); },
    mark(orgId, documentId, body = {}){ return request(revisionsBase(orgId, documentId), { method: 'POST', body }); },
    get(orgId, documentId, seq){ return request(`${revisionsBase(orgId, documentId)}/${enc(seq)}`); },
    view(orgId, documentId, seq){ return request(`${revisionsBase(orgId, documentId)}/${enc(seq)}/view`); },
    diff(orgId, documentId, a, b){ return request(`${revisionsBase(orgId, documentId)}/${enc(a)}/diff/${enc(b)}`); },
    restore(orgId, documentId, seq){ return request(`${revisionsBase(orgId, documentId)}/${enc(seq)}/restore`, { method: 'POST', body: {} }); }
  };

  // Realtime collaboration: the serialized command log, with the live side
  // (hello, other people's commands, the roster) arriving on the platform
  // stream's "collab:<documentId>" channel. No connection of its own.
  // send() resolves the 409 stale envelope ({ok:false, stale, revision,
  // missed}) instead of throwing so callers can replay and retry.
  const collab = {
    connect(documentId, handlers = {}, orgId = ''){
      const realtime = window.PlatformRealtime;
      const org = cleanText(orgId || APP.userOrgId || APP.orgId);
      // The stream is replaced when what the page watches changes, and both
      // connections deliver for a moment: a batch is handed on once, and a
      // repeated hello only when it shows something was missed.
      let greeted = false;
      let seen = 0;
      const stop = realtime?.watchChannel && org ? realtime.watchChannel(org, `collab:${documentId}`, {
        onEvent(event, data){
          const revision = Number(data?.revision || 0);
          if (event === 'hello') {
            if (greeted && revision <= seen) return;
            greeted = true; seen = Math.max(seen, revision);
            handlers.onHello?.(data);
          } else if (event === 'commands') {
            if (revision && revision <= seen) return;
            if (revision) seen = revision;
            handlers.onCommands?.(data);
          } else if (event === 'presence') handlers.onPresence?.(data);
        },
        onDown(){ handlers.onError?.(); }
      }) : (setTimeout(() => handlers.onError?.(), 0), () => {});
      return {
        close(){ stop(); },
        send(base_revision, commands, actor_cursor){
          return request(`/${enc(documentId)}/collab/commands`, { method: 'POST', body: { base_revision, commands, ...(actor_cursor ? { actor_cursor } : {}) } })
            .catch((error) => { if (error?.status === 409 && error.data?.stale) return error.data; throw error; });
        },
        presence(body = {}){ return request(`/${enc(documentId)}/collab/presence`, { method: 'POST', body }).catch(() => null); }
      };
    }
  };

  const ingestion = {
    upload(orgId, formData){ return request(`/organizations/${enc(orgId)}/documents/ingest`, { method: 'POST', body: formData }); },
    // Paper-upload review: field-definition/value edits and the reviewer
    // confirm that re-records outputs through the standard machinery.
    updateFields(orgId, documentId, body = {}){ return request(`/organizations/${enc(orgId)}/documents/${enc(documentId)}/upload-fields`, { method: 'POST', body }); },
    confirm(orgId, documentId, body = {}){ return request(`/organizations/${enc(orgId)}/documents/${enc(documentId)}/confirm-upload`, { method: 'POST', body }); },
    draftTemplate(orgId, body = {}){ return request(`/organizations/${enc(orgId)}/templates/upload-intake/draft`, { method: 'POST', body }); },
    saveTemplateFromDocument(orgId, documentId, body = {}){ return request(`/organizations/${enc(orgId)}/templates/upload-intake/from-document/${enc(documentId)}`, { method: 'POST', body }); }
  };

  const pub = {
    get(token){ return request(`/public/${enc(token)}`, { credentials: 'omit' }); },
    view(token, body = {}){ return request(`/public/${enc(token)}/view`, { method: 'POST', body, credentials: 'omit' }); },
    recordOutput(token, key, body = {}){ return request(`/public/${enc(token)}/outputs/${enc(key)}`, { method: 'POST', body, credentials: 'omit' }); },
    // Authoritative conditional-pricing preview (spec §10.4): re-evaluates
    // the snapshot's rows/totals server-side for a checkout state, e.g.
    // pricing(token, { checkout: { payment_method: 'ach' } }).
    pricing(token, body = {}){ return request(`/public/${enc(token)}/pricing`, { method: 'POST', body, credentials: 'omit' }); },
    pdfUrl(token){ return url(`/public/${enc(token)}/pdf`); },
    // Provider payment intake over the document token. paymentIntakeConfig
    // answers provider:null when the org has no processor (legacy flow);
    // createPaymentMethodIntent tokenizes card/bank fields for the mock
    // provider (real providers tokenize in-browser through their SDK).
    paymentIntakeConfig(token){ return request(`/public/${enc(token)}/payments/intake-config`, { credentials: 'omit' }); },
    createPaymentMethodIntent(token, body = {}){ return request(`/public/${enc(token)}/payments/payment-method-intent`, { method: 'POST', body, credentials: 'omit' }); },
    // Opens a processor checkout for a payment output ({ output_key, method });
    // the server prices it from the document.
    paymentCheckout(token, body = {}){ return request(`/public/${enc(token)}/payments/checkout`, { method: 'POST', body, credentials: 'omit' }); },
    // Customer-audience workflow attached to the shared document (contract
    // §8). Callers must treat any failure as "no workflow".
    workflow(token){ return request(`/public/${enc(token)}/workflow`, { credentials: 'omit' }); }
  };

  // Presentations (documents/modules/presentation-api.ts), under the document modules' own address.
  const decksAt = (orgId, rest) => `${baseUrl().replace(/\/documents$/, '/document-modules')}/organizations/${enc(orgId)}/${rest}`;
  const presentations = {
    /** The organization's presentations as cards: name, slides, first slide's picture, the proposals that show each. */
    async list(orgId, options = {}){ const { modules } = await request(decksAt(orgId, `presentation-modules${query({ status: options.status })}`)); return { presentations: modules || [] }; },
    /** FirstMate's own, to start one from. */
    decks(orgId){ return request(decksAt(orgId, 'presentation-decks')); },
    async create(orgId, body = {}){ return { presentation: (await request(decksAt(orgId, 'presentation-modules'), { method: 'POST', body })).module }; },
    async duplicate(orgId, id, body = {}){ return { presentation: (await request(decksAt(orgId, `presentation-modules/${enc(id)}/duplicate`), { method: 'POST', body })).module }; },
    /** `{ name, status: 'active' | 'archived' }` */
    async patch(orgId, id, patch){ return { presentation: (await request(decksAt(orgId, `presentation-modules/${enc(id)}`), { method: 'PATCH', body: patch })).module }; },
    /** It, filled in with the company alone, to play from another one or on a showroom's screen. */
    play(orgId, id){ return request(decksAt(orgId, `presentation-modules/${enc(id)}/play`)); },
    /** Links that play it round and round on a showroom's screen: list { links }, create -> { link, url }, off. */
    showroom: {
      list(orgId, id){ return request(decksAt(orgId, `presentation-modules/${enc(id)}/showroom`)); },
      create(orgId, id, body = {}){ return request(decksAt(orgId, `presentation-modules/${enc(id)}/showroom`), { method: 'POST', body }); },
      off(orgId, id){ return request(decksAt(orgId, `presentation-modules/${enc(id)}/showroom`), { method: 'DELETE' }); }
    }
  };

  // The pictures of themes, templates, folder documents and presentations (documents/thumbnails.ts). A list gives each row
  // its `thumbnail` ({ key, fit, pending }); every surface that shows one draws it here, so they look and behave alike.
  const seen = new Set();
  /** A long list asks for the pictures near the screen only, so what is opened from it does not wait behind them. */
  const waiting = new WeakMap();
  let near = null;
  const nearScreen = (el, load) => {
    if (typeof IntersectionObserver === 'undefined') { load(); return; }
    near ||= new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      near.unobserve(entry.target);
      const start = waiting.get(entry.target);
      waiting.delete(entry.target);
      start?.();
    }), { rootMargin: '400px', scrollMargin: '400px' });
    waiting.set(el, load);
    near.unobserve(el);
    near.observe(el);
  };
  const thumbnails = {
    /** A picture's address: with the key its list gave, the browser keeps it. `draft`: an unpublished draft's. */
    url(orgId, kind, id, key = '', draft = false){ return url(`/organizations/${enc(orgId)}/thumbnails/${enc(kind)}/${enc(id)}${query({ v: key, draft: draft ? 1 : '' })}`); },
    /** A row's picture: its draft's once there is one, else the published one. */
    of(row){
      const draft = row?.draft_thumbnail, published = row?.thumbnail || null;
      return draft?.key ? { ...draft, draft: true } : published || draft || null;
    },
    /**
     * Shows a row's picture in an element (documents.css .fmdx-thumb). Run again on a live card, it changes only what
     * differs: a new picture loads behind the old one and replaces it once it can be seen.
     */
    paint(el, orgId, kind, row){
      const picture = thumbnails.of(row);
      el.classList.add('fmdx-thumb');
      el.classList.toggle('screen', picture?.fit === 'screen');
      el.classList.toggle('slide', kind === 'presentation');
      el.classList.toggle('pending', !!picture && !picture.key && picture.pending === true);
      const key = picture?.key || '';
      if (!key || el.dataset.key === key) return;
      el.dataset.key = key;
      const image = new Image();
      const known = seen.has(key);
      const show = () => {
        if (el.dataset.key !== key) return;
        seen.add(key);
        image.classList.toggle('wide', image.naturalWidth > image.naturalHeight);
        el.replaceChildren(image);
      };
      image.alt = '';
      image.decoding = known ? 'sync' : 'async';
      if (known) image.className = 'known';
      image.onload = show;
      image.onerror = () => { if (el.dataset.key === key) delete el.dataset.key; };
      const load = () => { if (el.dataset.key === key) image.src = thumbnails.url(orgId, kind, row.id, key, picture.draft === true); };
      if (known) load(); else nearScreen(el, load);
    },
    /**
     * A workflow is shown as an icon, not a picture (documents/workflows/icon.ts): a tinted panel the size of any other
     * card's picture, with the icon its list gave (`row.icon`) in the brand's colour. Run again, it changes only the icon.
     */
    icon(el, icon){
      const name = /^fa-[a-z0-9-]{1,60}$/.test(String(icon || '')) ? icon : 'fa-diagram-project';
      el.classList.add('fmdx-thumb', 'fmdx-thumb-icon');
      el.classList.remove('screen', 'pending');
      if (el.dataset.icon === name) return;
      el.dataset.icon = name;
      el.innerHTML = `<i class="fas ${name}" aria-hidden="true"></i>`;
    },
    /** Calls `on({ kind, id, draft, thumbnail })` for each picture drawn while the page is open, `on(null)` when some may have been missed. */
    follow(orgId, on){
      return root.PlatformRealtime?.subscribe?.(orgId, 'documents.thumbnails', (event) => { const drawn = event?.payload; if (drawn?.id && drawn.thumbnail) on(drawn); }, { onResync: () => on(null) }) || (() => {});
    }
  };

  /**
   * How an organization files its document templates, for every list that shows them (the project's New document, Template
   * Studio): `settings` is GET /settings, `filed` is GET /document-types, whose `types` are in the order they are shown.
   */
  const filing = {
    /** The type a template is filed under: where it was moved, else the first type of its kind. */
    typeOf(filed, template){
      const types = (filed?.types || []).filter((type) => type?.archived !== true);
      const moved = filed?.assignments?.[cleanText(template?.id)];
      return types.find((type) => type.id === cleanText(moved)) || types.find((type) => cleanText(type.kind) === cleanText(template?.document_type)) || null;
    },
    /**
     * The organization's pinned templates, in order. Until it pins its own, the everyday documents: a proposal, an
     * invoice, a change order and a completion certificate.
     */
    pins(settings, templates){
      const own = settings?.settings?.pinned_template_ids, idOf = (template) => cleanText(template.id);
      if (Array.isArray(own)) return own.map(cleanText).filter((id) => templates.some((template) => idOf(template) === id));
      const list = templates.filter((template) => cleanText(template.metadata?.intake) !== 'upload');
      const named = (settings?.settings?.default_pinned_template_ids || []).map(cleanText).filter((id) => list.some((template) => idOf(template) === id));
      if (named.length) return named;
      return ['proposal', 'invoice', 'change_order', 'completion_certificate']
        .map((type) => list.filter((template) => cleanText(template.document_type) === type))
        .map((group) => group.find((template) => template.metadata?.default === true) || group[0])
        .filter(Boolean).map(idOf);
    },
    PIN_LIMIT: 12
  };

  // Marketing designs and the pieces made from them (documents/marketing/api.ts).
  const market = (orgId, rest) => `/organizations/${enc(orgId)}/marketing/${rest}`;
  const marketing = {
    designs(orgId){ return request(market(orgId, 'designs')); },
    designData(orgId, templateId){ return request(market(orgId, `designs/${enc(templateId)}/data`)); },
    addPhone(orgId, phone){ return request(market(orgId, 'phone'), { method: 'POST', body: { phone } }); },
    jobs(orgId, search = ''){ return request(market(orgId, `jobs${query({ search })}`)); },
    people(orgId, search = ''){ return request(market(orgId, `people${query({ search })}`)); },
    preview(orgId, asked = {}){ return request(market(orgId, 'preview'), { method: 'POST', body: asked }); },
    create(orgId, asked = {}){ return request(market(orgId, 'pieces'), { method: 'POST', body: asked }); },
    piece(orgId, itemId){ return request(market(orgId, `pieces/${enc(itemId)}`)); },
    change(orgId, itemId, change = {}){ return request(market(orgId, `pieces/${enc(itemId)}`), { method: 'PATCH', body: change }); },
    check(orgId, itemId){ return request(market(orgId, `pieces/${enc(itemId)}/check`)); },
    pdfUrl(orgId, itemId, format = 'trim'){ return url(market(orgId, `pieces/${enc(itemId)}/pdf${query({ format })}`)); }
  };

  const api = {
    configure,
    baseUrl,
    url,
    request,
    templates,
    themes,
    documents,
    workflows,
    folders,
    catalog,
    widgets,
    revisions,
    collab,
    ingestion,
    presentations,
    thumbnails,
    filing,
    marketing,
    public: pub
  };

  root.DocumentsAPI = api;
})();
