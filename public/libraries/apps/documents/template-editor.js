/* public/libraries/apps/documents/template-editor.js
 * A document template being edited (docs/architecture/document-templates.md): the document in the document editor's
 * open layout (FMDocEditor `shell: 'open'`), filled with a sample job, and one settings tray beside it, opened by
 * clicking an item (doc-editor/widget-tray.js). The same pieces
 * are the Template Studio's template page and the assistant's template widgets (platform-widgets/template-widgets.js).
 *
 *   FirstMateTemplateEditor.store(orgId, templateId)   one per template and page, counted; release() when done
 *   .forgetCatalog(orgId)   its themes changed: read again by the next editor
 *   .mountEditor(root, { orgId, templateId, panel, start })  the document, with its settings tray unless panel:false
 *   .mountPanel(root, { orgId, templateId })                 the template's own settings alone
 *   .mountHeader(root, store, { start, compact })                       name, save state, Save draft, Publish
 *
 * Everything open on one template shares its store, so an edit in the document and one in the panel are one draft. The
 * draft is saved a moment after the last change (documents/template-drafts.ts) and on Save draft; documents use what
 * was published. A change made elsewhere (another page, the assistant) arrives on `documents.template.<id>`.
 */
(function(){
  'use strict';
  if (window.FirstMateTemplateEditor) return;
  const SCRIPT_URL = (document.currentScript && document.currentScript.src) || '';
  function documentModuleUrl(file){
    const source = new URL(SCRIPT_URL || '/libraries/apps/documents/template-editor.js', window.location.href);
    const url = new URL(file, source);
    url.search = source.search;
    return url.href;
  }
  const lt = (key, fallback, vars) => {
    let value = globalThis.PlatformLanguage?.text('documents', key, fallback, vars) ?? fallback;
    for (const [name, replacement] of Object.entries(vars || {})) value = String(value).replace(`{${name}}`, String(replacement));
    return value;
  };
  function cleanText(value){ return String(value ?? '').trim(); }
  function firstText(...values){
    for (const value of values) {
      const text = cleanText(value);
      if (text) return text;
    }
    return '';
  }
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[m]));
  function clone(value){
    try { return structuredClone(value); } catch (e) { return JSON.parse(JSON.stringify(value ?? null)); }
  }
  function objectValue(value){ return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  function arrayValue(value){ return Array.isArray(value) ? value : []; }
  function showToast(title, message, ok = true){ (window.Portal?.ui?.showToast || (() => {}))(title, message, ok); }
  function errorMessage(error, fallback){
    return firstText(error?.data?.message, error?.data?.error, error?.message, fallback, 'Something went wrong.');
  }
  const studioTitle = () => globalThis.PlatformLanguage?.text("documents","templates_app_title","Templates") ?? "Templates";
  const api = () => window.DocumentsAPI;
  async function transcribeDocumentDictation(organizationId, documentName){
    const audio = window.FirstMateAudioNotes;
    if (!audio?.record || !audio?.transcribe) throw new Error('Document dictation is unavailable.');
    const recording = await audio.record({ title:(globalThis.PlatformLanguage?.text("documents","m_939ec72e8123ba","Dictate into document") ?? "Dictate into document"), maxSeconds:600 });
    const transcription = await audio.transcribe(organizationId, recording.file, {
      prompt:`Construction business document dictation${cleanText(documentName) ? ` for ${cleanText(documentName)}` : ''}. Preserve names, measurements, product terms, and punctuation.`
    });
    return cleanText(transcription?.text);
  }
  function editorActor(){
    const actor = objectValue(window.Portal?.util?.currentActor?.());
    return {
      id: firstText(actor.id, actor.user_id, actor.email, 'unknown'),
      name: firstText(actor.name, actor.display_name, actor.email, 'Unknown user'),
      email: firstText(actor.email)
    };
  }
  function mediaReference(item){
    const media = objectValue(item);
    return {
      media_id: firstText(media.media_id, media.id),
      variant: firstText(media.variant, 'original'),
      content_type: firstText(media.content_type, media.mime_type, media.type),
      name: firstText(media.name, media.filename, media.original_name, media.label),
      url: firstText(media.url, media.src, media.original_url)
    };
  }
  async function pickDocumentMedia({ organizationId, ownerType, ownerId } = {}){
    if (!window.PlatformAPI?.media?.list) throw new Error('The media library is unavailable.');
    const response = await window.PlatformAPI.media.list(organizationId);
    const media = arrayValue(objectValue(response).media || objectValue(response).items).map(objectValue);
    const openPicker = window.Portal?.PhotoFeed?.openProjectMediaPicker;
    if (typeof openPicker !== 'function') throw new Error('The media tray is unavailable.');
    return new Promise((resolve) => {
      let complete = false;
      const finish = (value) => {
        if (complete) return;
        complete = true;
        resolve(value || null);
      };
      openPicker({
        id: 'document-media-picker',
        title: (globalThis.PlatformLanguage?.text("documents","m_a02452f60b6418","Add Media") ?? "Add Media"),
        subtitle: (globalThis.PlatformLanguage?.text("documents","m_9dd0cc66d2569b","Choose an image or video from your media library.") ?? "Choose an image or video from your media library."),
        photos: media,
        getPhotos: () => media,
        multiple: false,
        imageOnly: false,
        accept: 'image/*,video/*',
        onConfirm: (chosen) => {
          const selected = objectValue(arrayValue(chosen)[0]);
          if (!firstText(selected.id, selected.media_id, selected.url, selected.src)) return false;
          finish(mediaReference(selected));
          return true;
        },
        onUpload: async (files) => {
          const uploaded = [];
          for (const file of Array.from(files || [])) {
            const result = await window.PlatformAPI.media.upload(organizationId, file, {
              ownerType: firstText(ownerType, 'document'),
              ownerId: firstText(ownerId, 'document'),
              collection: 'documents'
            });
            const item = objectValue(objectValue(result).media || result);
            if (Object.keys(item).length) {
              media.unshift(item);
              uploaded.push(item);
            }
          }
          return { photos: uploaded, selectedIds: uploaded.map((item) => firstText(item.id, item.media_id)).filter(Boolean) };
        },
        onClose: () => finish(null)
      });
    });
  }
  function timeAgo(value){
    const time = new Date(value || 0).getTime();
    if (!time) return '';
    const diff = Date.now() - time;
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return `${Math.round(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.round(diff / 3600000)}h ago`;
    return new Date(time).toLocaleDateString((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function openModal(contentHtml, options = {}){
    const back = document.createElement('div');
    back.className = 'fmdx-modal-back';
    back.innerHTML = `<div class="fmdx-modal ${String(esc(options.className || ''))}" role="dialog" aria-modal="true">${String(contentHtml)}<button type="button" class="fmdx-modal-close" aria-label="${(globalThis.PlatformLanguage?.htmlText("documents","m_3742924668fb10","Close") ?? "Close")}"><i class="fas fa-xmark"></i></button></div>`;
    const close = () => { back.remove(); options.onClose?.(); };
    back.querySelector('.fmdx-modal-close').addEventListener('click', close);
    back.addEventListener('mousedown', (event) => { if (event.target === back) close(); });
    document.body.appendChild(back);
    return { el: back, body: back.querySelector('.fmdx-modal'), close };
  }
  const PARAM_TYPES = () => arrayValue(window.FMDocModel?.PARAM_TYPES).length
    ? window.FMDocModel.PARAM_TYPES
    : ['string', 'text', 'number', 'currency', 'percent', 'date', 'datetime', 'boolean', 'email', 'phone', 'address', 'select', 'multi_select', 'media', 'list', 'object', 'entity', 'pricebook_line', 'measurements', 'payment_schedule'];
  const OUTPUT_TYPES = () => arrayValue(window.FMDocModel?.OUTPUT_TYPES).length
    ? window.FMDocModel.OUTPUT_TYPES
    : ['signature', 'payment', 'select', 'form_values', 'value'];
  // Fallback DocModel skeleton when FMDocModel isn't loaded (never expected —
  // the manifest bundles it — but a blank screen is never acceptable).
  function blankDefinition(documentType){
    if (window.FMDocModel?.createBlankDocument || window.FMDocModel?.createDocument) {
      const create = window.FMDocModel.createBlankDocument || window.FMDocModel.createDocument;
      const doc = create({ first_page_role: 'body', metadata: { document_type: cleanText(documentType) || 'generic' } });
      return doc;
    }
    return {
      schema_version: 1,
      kind: 'document',
      settings: { paper: { size: 'letter', orientation: 'portrait' }, locale: 'en-US', base_font_pt: 11 },
      theme_ref: null,
      params: {},
      computed: {},
      outputs: {},
      assets: [],
      edit_policy: { base_profile: 'document', max_profile: 'designer', features: {}, unlock: { allowed: true } },
      metadata: { document_type: cleanText(documentType) || 'generic' },
      pages: [{ id: 'pg_1', role: 'cover', name: '', master_ref: null, repeat: null, children: [] }]
    };
  }

  // Edit-policy rails carried by the template definition (spec §9.3).
  const PROFILE_OPTIONS = ['inline', 'fill', 'document', 'designer'];
  function normalizeEditPolicy(policy){
    const p = objectValue(policy);
    const features = objectValue(p.features);
    const unlock = objectValue(p.unlock);
    return {
      base_profile: PROFILE_OPTIONS.includes(cleanText(p.base_profile)) ? cleanText(p.base_profile) : 'document',
      max_profile: PROFILE_OPTIONS.includes(cleanText(p.max_profile)) ? cleanText(p.max_profile) : 'designer',
      features: {
        page_manage: features.page_manage === true,
        widget_insert: arrayValue(features.widget_insert).map(cleanText).filter(Boolean)
      },
      unlock: {
        allowed: unlock.allowed !== false,
        permission: firstText(unlock.permission)
      }
    };
  }
  function editPolicyForDefinition(policy){
    const normalized = normalizeEditPolicy(policy);
    const features = { page_manage: normalized.features.page_manage };
    if (normalized.features.widget_insert.length) features.widget_insert = normalized.features.widget_insert;
    return {
      base_profile: normalized.base_profile,
      max_profile: normalized.max_profile,
      features,
      unlock: {
        allowed: normalized.unlock.allowed,
        ...(normalized.unlock.permission ? { permission: normalized.unlock.permission } : {})
      }
    };
  }
  function schemaRowsFromDefs(defs){
    return Object.entries(objectValue(defs)).map(([key, def]) => ({
      key,
      type: firstText(objectValue(def).type, 'string'),
      label: cleanText(objectValue(def).label),
      required: objectValue(def).required === true,
      extra: (() => { const { type, label, required, ...rest } = objectValue(def); return rest; })()
    }));
  }
  function defsFromSchemaRows(rows){
    const defs = {};
    rows.forEach((row) => {
      const key = cleanText(row.key).replace(/[^a-zA-Z0-9_]/g, '_');
      if (!key) return;
      defs[key] = { ...objectValue(row.extra), type: row.type, ...(row.label ? { label: row.label } : {}), ...(row.required ? { required: true } : {}) };
    });
    return defs;
  }
  // A template's or workflow's own tags, a field in its settings (the editor's Setup tray).
  function mountAssetTagField(host, orgId, asset, kind){
    if (!host || !asset) return;
    host.innerHTML = `<p class="fmdx-section-label">${esc(globalThis.PlatformLanguage?.text("documents", "tags_title", "Tags") ?? "Tags")}</p><p class="fmdx-data-hint">${esc(globalThis.PlatformLanguage?.text("documents", "tags_asset_hint", "Every document made from this copies its tags. Automations and notifications can match on them when the document is signed.") ?? "Every document made from this copies its tags. Automations and notifications can match on them when the document is signed.")}</p><div data-tag-field></div>`;
    const fieldHost = host.querySelector('[data-tag-field]');
    import(documentModuleUrl('./tag-manager.js')).then(({ mountTagField }) => {
      if (!fieldHost.isConnected) return;
      mountTagField(fieldHost, orgId, { tags:arrayValue(asset.tags), save:async (tags) => {
        const result = await api()[kind].patch(orgId, asset.id, { tags, expected_revision:asset.revision });
        asset.tags = tags;
        const saved = result?.[kind === 'templates' ? 'template' : 'workflow'];
        if (saved?.revision) asset.revision = saved.revision;
      } });
    }).catch((error) => { fieldHost.textContent = errorMessage(error, 'Tags could not load.'); });
  }

  /** A job to show bindings with, for the older document builder pages (studio.js). */
  function sampleScope(){
    const org = { id: cleanText(window.__APP?.userOrgId), name: firstText(window.__APP?.orgName, window.Portal?.cfg?.orgName, 'Your Company') };
    return window.FMDocWidgetPreviews ? window.FMDocWidgetPreviews.scope({}, org) : { params: {}, outputs: {}, project: {}, customer: {}, org };
  }

  // ------------------------------------------------------------------ store
  const SAVE_AFTER_MS = 2500;
  const CATALOGS = new Map();
  function catalogFor(orgId){
    if (!CATALOGS.has(orgId)) CATALOGS.set(orgId, Promise.resolve(api().catalog.get(orgId)).then((res) => {
      const data = Object.keys(objectValue(res?.catalog)).length ? res.catalog : objectValue(res);
      return {
        widgets: arrayValue(data.widgets), types: arrayValue(data.types), themes: arrayValue(data.themes), fonts: arrayValue(data.fonts),
        itemKinds: arrayValue(data.item_kinds), sources: arrayValue(data.sources), capabilities: objectValue(data.capabilities)
      };
    }).catch((error) => { CATALOGS.delete(orgId); throw error; }));
    return CATALOGS.get(orgId);
  }

  const STORES = new Map();
  /** The template being edited, shared by everything open on it. Listeners hear why: loaded, remote (the whole
   *  definition was replaced), fields (the details it asks for), status (saving, saved, published). */
  function store(orgId, templateId){
    const key = `${orgId}:${templateId}`;
    const known = STORES.get(key);
    if (known) { known.refs += 1; return known; }
    const listeners = new Set();
    const editors = new Map();      // editor -> what it has not reported yet (settle)
    let timer = 0, busy = null, missed = false, unsubscribe = () => {};
    const s = {
      refs: 1, orgId, templateId,
      template: { id: templateId }, catalog: null, departmentContext: null,
      paramRows: [], outputRows: [], editPolicy: null,
      definition: null, hasDraft: false, revision: 0,
      status: 'loading',            // loading | saved | unsaved | saving | conflict | error | published | unavailable
      error: '',
      dirty: false,
      changedHere: false,           // something was edited on this page since it opened (an embedding host publishes it)
      ready: null,
      subscribe(fn){ listeners.add(fn); return () => listeners.delete(fn); },
      emit(reason, from){ for (const fn of [...listeners]) { try { fn(reason, from); } catch (error) { console.warn('[template-editor]', error); } } },
      can(capability){
        const caps = window.Portal?.capabilities?.current?.() || null;
        if (caps?.effective_by_key && Object.prototype.hasOwnProperty.call(caps.effective_by_key, capability)) return caps.effective_by_key[capability] === true;
        return objectValue(s.catalog?.capabilities)[capability] === true;
      },
      /** The type's own params with the template's over them: what an item's data can come from. */
      paramDefs(){
        const type = arrayValue(s.catalog?.types).find((entry) => firstText(entry.id, entry.type) === cleanText(s.template.document_type)) || {};
        return { ...objectValue(type.param_schema), ...defsFromSchemaRows(s.paramRows) };
      },
      addEditor(editor, settle){ editors.set(editor, settle); return () => { if (editors.delete(editor) && s.definition) s.definition = editor.getDocument(); }; },
      /** The template as it stands on this page: the open document with the panel's params, outputs and policy. */
      current(){
        const editor = [...editors.keys()].at(-1);
        const definition = clone(editor?.getDocument?.() || s.definition || blankDefinition(s.template.document_type));
        definition.params = defsFromSchemaRows(s.paramRows);
        definition.outputs = defsFromSchemaRows(s.outputRows);
        if (s.editPolicy) definition.edit_policy = editPolicyForDefinition(s.editPolicy);
        definition.metadata = { ...objectValue(definition.metadata), document_type: cleanText(s.template.document_type) || 'generic' };
        return definition;
      },
      /** Something changed on this page: saved as the draft a moment after the last change. */
      touch(){
        s.dirty = true; s.changedHere = true;
        if (s.status === 'conflict') return;
        s.status = 'unsaved';
        s.emit('status');
        clearTimeout(timer);
        timer = setTimeout(() => void save(), SAVE_AFTER_MS);
      },
      /** The document edited in one editor: the others open on it follow, and it is the one that is saved. */
      edited(editor, doc){
        s.definition = doc;
        for (const other of editors.keys()) if (other !== editor) other.setDocument(clone(doc));
        const settle = editors.get(editor);
        if (editors.delete(editor)) editors.set(editor, settle);
        s.touch();
      },
      /** A whole other definition (an older version, the copilot's answer, a changed program), as an edit of this page. */
      replace(definition, from){
        adopt(objectValue(definition));
        s.emit('remote', from);
        s.touch();
      },
      save: () => save(),
      flush(){
        for (const settle of [...editors.values()]) settle?.();
        return s.dirty && s.status !== 'conflict' ? save() : busy || Promise.resolve();
      },
      async publish(){
        await s.flush();
        if (s.dirty) return false;
        s.status = 'saving'; s.emit('status');
        busy = (async () => {
          try {
            const result = await api().templates.publish(orgId, templateId, { definition: s.current(), expected_version: Number(s.template.current_version || 0) });
            takeRow(result?.template);
            s.hasDraft = false; s.status = 'published'; s.error = '';
            return true;
          } catch (error) {
            s.status = 'error';
            s.error = Number(error?.status) === 409 ? lt('template_editor_publish_conflict', 'Someone published a newer version. Reopen the template to continue.') : errorMessage(error, lt('template_editor_publish_failed', 'Could not publish the template.'));
            return false;
          } finally { busy = null; s.emit('status'); caughtUp(); }
        })();
        return await busy;
      },
      async discard(){
        clearTimeout(timer); s.dirty = false;
        take(await api().templates.discardDraft(orgId, templateId));
        s.status = 'saved'; s.changedHere = false;
        s.emit('remote');
      },
      async rename(name){
        const result = await api().templates.patch(orgId, templateId, { name });
        takeRow(result?.template);
        s.emit('status');
      },
      /** Both this page and someone else changed the template: keep one. */
      async settle(mine){
        if (mine) { s.revision = 0; s.status = 'unsaved'; return save(); }
        s.dirty = false; s.status = 'saved';
        await follow(true);
      },
      release(){
        s.refs -= 1;
        if (s.refs > 0) return;
        STORES.delete(key);
        clearTimeout(timer);
        unsubscribe();
        if (s.dirty && s.status !== 'conflict') void save();
      }
    };
    // The same object for the store's life: the tag field keeps hold of it.
    function takeRow(row){
      const next = objectValue(row);
      if (!next.id) return;
      const { definition, draft, ...rest } = next;
      Object.assign(s.template, rest);
      s.revision = Number(next.revision || s.revision);
    }
    function adopt(definition){
      const next = Object.keys(definition).length ? clone(definition) : blankDefinition(s.template.document_type);
      s.definition = next;
      s.paramRows.splice(0, s.paramRows.length, ...schemaRowsFromDefs(next.params));
      s.outputRows.splice(0, s.outputRows.length, ...schemaRowsFromDefs(next.outputs));
      s.editPolicy = normalizeEditPolicy(next.edit_policy);
    }
    function take(result){
      takeRow(result?.template);
      s.hasDraft = !!result?.has_draft;
      s.defaultThemeId = firstText(result?.default_theme_id, s.defaultThemeId);
      s.revision = Number(result?.revision || s.revision);
      if (result?.department_context) s.departmentContext = objectValue(result.department_context);
      adopt(objectValue(result?.definition));
    }
    function save(){
      clearTimeout(timer); timer = 0;
      if (busy) return busy.then(() => s.dirty ? save() : undefined);
      const definition = s.current();
      s.dirty = false; s.status = 'saving'; s.emit('status');
      busy = (async () => {
        try {
          const revision = Math.max(s.revision, Number(s.template.revision || 0));
          const result = await api().templates.saveDraft(orgId, templateId, {
            definition,
            ...(Array.isArray(s.template.department_ids) ? { department_ids: s.template.department_ids } : {}),
            ...(s.template.department_access ? { department_access: s.template.department_access } : {}),
            ...(s.revision && revision ? { expected_revision: revision } : {})
          });
          const row = objectValue(result?.template);
          // What was chosen meanwhile in the panel is not overwritten by the answer to an earlier save.
          takeRow(s.dirty ? { ...row, department_ids: s.template.department_ids, department_access: s.template.department_access } : row);
          s.revision = Number(result?.revision || s.revision);
          s.hasDraft = true; s.error = '';
          s.status = s.dirty ? 'unsaved' : 'saved';
        } catch (error) {
          s.dirty = true;
          const conflict = Number(error?.status) === 409;
          s.status = conflict ? 'conflict' : 'error';
          s.error = conflict ? lt('template_editor_changed_elsewhere', 'Changed somewhere else') : errorMessage(error, lt('template_editor_save_failed', 'Could not save the draft.'));
        } finally { busy = null; s.emit('status'); caughtUp(); }
      })();
      return busy;
    }
    const caughtUp = () => { if (missed) { missed = false; void follow(); } };
    /** Changed elsewhere: read it, unless this page has changes of its own (its next save finds the conflict). */
    async function follow(force){
      if (busy) { missed = true; return; }
      if (s.dirty) return;
      try {
        const result = await api().templates.editing(orgId, templateId);
        if (busy) { missed = true; return; }
        if (s.dirty) return;
        if (!force && Number(result?.revision || 0) === s.revision) return;
        const before = s.readAs;
        s.readAs = JSON.stringify(objectValue(result?.definition));
        // A rename or a tag changes the record, not the document, which is then left as it is.
        if (!force && (s.readAs === before || s.readAs === JSON.stringify(s.current()))) {
          takeRow(result?.template); s.hasDraft = !!result?.has_draft; s.status = 'saved'; s.emit('status');
          return;
        }
        take(result);
        s.status = 'saved';
        s.emit('remote');
      } catch (error) { /* the next event reads it again */ }
    }
    s.ready = (async () => {
      if (!api()?.templates?.editing) throw new Error(lt('template_editor_unavailable', 'Templates are not available here.'));
      const [catalog, result] = await Promise.all([
        catalogFor(orgId).catch((error) => { console.warn('Documents catalog unavailable', error); return { widgets: [], types: [], themes: [], fonts: [], itemKinds: [], sources: [], capabilities: {} }; }),
        api().templates.editing(orgId, templateId)
      ]);
      s.catalog = catalog;
      take(result);
      s.readAs = JSON.stringify(objectValue(result?.definition));
      s.status = 'saved';
      s.emit('loaded');
      if (window.PlatformRealtime?.subscribe) unsubscribe = window.PlatformRealtime.subscribe(orgId, `documents.template.${templateId}`, () => void follow(), { onResync: () => void follow() });
    })();
    s.ready.catch((error) => { s.status = 'unavailable'; s.error = errorMessage(error, lt('template_editor_load_failed', 'The template could not be opened.')); s.emit('status'); STORES.delete(key); });
    STORES.set(key, s);
    return s;
  }

  // ------------------------------------------------------------------ settings
  const REMOVE = () => (globalThis.PlatformLanguage?.htmlText("documents","m_f643f568915438","Remove") ?? "Remove");
  const DUE_OPTIONS = () => [
    { value: 'on_receipt', label: lt('tray_pay_on_receipt', 'On receipt') },
    { value: 'on_signature', label: (globalThis.PlatformLanguage?.text("documents","m_59188fee8a4092","On signature") ?? "On signature") },
    { value: 'project_completion', label: (globalThis.PlatformLanguage?.text("documents","m_840d3d973229d1","On completion") ?? "On completion") },
    { value: 'on_invoice', label: (globalThis.PlatformLanguage?.text("documents","m_7e182460eb9a7a","When invoiced") ?? "When invoiced") },
    { value: 'on_date', label: (globalThis.PlatformLanguage?.text("documents","m_b05e5c3ce8a9f2","Specific date") ?? "Specific date") }
  ];
  const scheduleRow = (state) => state.paramRows.find((row) => cleanText(row.key) === 'payment_schedule' || cleanText(row.type) === 'payment_schedule') || null;
  function defaultPayments(state){
    return arrayValue(objectValue(scheduleRow(state)?.extra).default).map((entry, index) => {
      const source = objectValue(entry);
      const label = firstText(source.label, source.name, index === 0 ? 'Deposit' : 'Payment');
      return {
        id: firstText(source.id, `template_schedule_${index + 1}`),
        label,
        kind: 'percent',
        percent: Math.max(0, Number(source.percent ?? (Number(source.percent_bps || 0) / 100)) || 0),
        payment_kind: firstText(source.payment_kind, /deposit/i.test(label) ? 'deposit' : (/final|balance/i.test(label) ? 'final' : 'progress')),
        due_rule: firstText(source.due_rule, source.due, index === 0 ? 'on_signature' : 'project_completion')
      };
    });
  }
  function setDefaultPayments(state, rows){
    let param = scheduleRow(state);
    if (!param) {
      param = { key: 'payment_schedule', type: 'payment_schedule', label: (globalThis.PlatformLanguage?.text("documents","m_efee8a08306ce6","Payment schedule") ?? "Payment schedule"), required: true, extra: {} };
      state.paramRows.push(param);
    }
    param.key = 'payment_schedule';
    param.type = 'payment_schedule';
    param.extra = { ...objectValue(param.extra), default: clone(rows) };
    state.touch();
    state.emit('fields');
  }

  /** The payments a document made from this template starts with: part of the payment schedule's own tray. */
  function mountDefaultPayments(host, state){
    const draw = () => {
      const rows = defaultPayments(state);
      const total = rows.reduce((sum, row) => sum + Number(row.percent || 0), 0);
      host.innerHTML = `
        <div class="fmte-pays">${rows.map((row, index) => `<div class="fmte-pay" data-pay="${index}">
          <input type="text" data-pay-label value="${esc(row.label)}" aria-label="${esc(lt('tray_pay_name', 'Payment name'))}">
          <span class="fmte-pct"><input type="number" data-pay-percent min="0" max="100" step="0.5" value="${esc(row.percent)}" aria-label="${esc(lt('tray_pay_percent', 'Percent'))}">%</span>
          <button type="button" class="fmte-x" data-pay-remove title="${REMOVE()}" aria-label="${REMOVE()}"><i class="fas fa-xmark"></i></button>
          <select data-pay-due aria-label="${esc(lt('tray_pay_due', 'When it is due'))}">${DUE_OPTIONS().map((option) => `<option value="${option.value}" ${row.due_rule === option.value ? 'selected' : ''}>${esc(option.label)}</option>`).join('')}</select>
        </div>`).join('')}</div>
        ${rows.length && Math.abs(total - 100) > 0.001 ? `<p class="fmte-warn">${esc(lt('tray_pay_total', 'These add up to {total}%. They should add up to 100%.', { total: Math.round(total * 100) / 100 }))}</p>` : ''}
        <div class="fmte-row">
          <button type="button" class="fmde-tray-btn" data-pay-add><i class="fas fa-plus"></i>${esc(lt('tray_pay_add', 'Add a payment'))}</button>
          ${rows.length ? '' : `<button type="button" class="fmde-tray-btn" data-pay-preset>${esc(lt('tray_pay_preset', '30% deposit, 70% at the end'))}</button>`}
        </div>`;
      const commit = () => { setDefaultPayments(state, rows); draw(); };
      host.querySelectorAll('[data-pay]').forEach((row) => {
        const at = Number(row.dataset.pay);
        row.querySelector('[data-pay-label]').addEventListener('change', (event) => {
          rows[at].label = cleanText(event.target.value) || rows[at].label;
          rows[at].payment_kind = /deposit/i.test(rows[at].label) ? 'deposit' : (/final|balance/i.test(rows[at].label) ? 'final' : 'progress');
          commit();
        });
        row.querySelector('[data-pay-percent]').addEventListener('change', (event) => { rows[at].percent = Math.max(0, Number(event.target.value) || 0); commit(); });
        row.querySelector('[data-pay-due]').addEventListener('change', (event) => { rows[at].due_rule = cleanText(event.target.value); commit(); });
        row.querySelector('[data-pay-remove]').addEventListener('click', () => { rows.splice(at, 1); commit(); });
      });
      host.querySelector('[data-pay-add]').addEventListener('click', () => {
        rows.push({ id: `template_schedule_${Date.now().toString(36)}`, label: rows.length ? lt('tray_pay_payment', 'Payment') : lt('tray_pay_deposit', 'Deposit'), kind: 'percent', percent: Math.max(0, 100 - total), payment_kind: rows.length ? 'progress' : 'deposit', due_rule: rows.length ? 'project_completion' : 'on_signature' });
        commit();
      });
      host.querySelector('[data-pay-preset]')?.addEventListener('click', () => {
        rows.push({ id: 'deposit', label: (globalThis.PlatformLanguage?.text("documents","m_894309a0cbf8a4","Deposit") ?? "Deposit"), kind: 'percent', percent: 30, payment_kind: 'deposit', due_rule: 'on_signature' },
          { id: 'final', label: (globalThis.PlatformLanguage?.text("documents","m_eb3b751277fbeb","Final payment") ?? "Final payment"), kind: 'percent', percent: 70, payment_kind: 'final', due_rule: 'project_completion' });
        commit();
      });
    };
    draw();
  }

  const TYPE_WORDS = () => ({
    string: lt('field_type_string', 'Short text'), text: lt('field_type_text', 'Long text'), number: lt('field_type_number', 'Number'), currency: lt('field_type_currency', 'Money'), percent: lt('field_type_percent', 'Percent'),
    date: lt('field_type_date', 'Date'), datetime: lt('field_type_datetime', 'Date and time'), boolean: lt('field_type_boolean', 'Yes or no'), email: lt('field_type_email', 'Email'), phone: lt('field_type_phone', 'Phone'), address: lt('field_type_address', 'Address'),
    select: lt('field_type_select', 'One choice'), multi_select: lt('field_type_multi_select', 'Several choices'), media: lt('field_type_media', 'Photo'), list: lt('field_type_list', 'List'), object: lt('field_type_object', 'Group of details'), entity: lt('field_type_entity', 'Project or customer'),
    pricebook_line: lt('field_type_pricebook_line', 'Price book lines'), measurements: lt('field_type_measurements', 'Measurements'), payment_schedule: lt('field_type_payment_schedule', 'Payments'),
    signature: lt('field_type_signature', 'Signature'), payment: lt('field_type_payment', 'Payment'), form_values: lt('field_type_form_values', 'Form answers'), value: lt('field_type_value', 'Value')
  });
  function freeKey(rows, label){
    const base = cleanText(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, '_$1') || 'detail';
    let key = base, at = 2;
    while (rows.some((row) => row.key === key)) key = `${base}_${at++}`;
    return key;
  }

  /** The settings of the template itself: tags, departments, who may change what, and the details a document asks for.
   *  What an item needs is in the item's own tray. openPage shows the template's calculations as a page of their own. */
  function mountSettings(side, state, { openPage } = {}){
    let destroyed = false;
    if (!state.editPolicy) state.editPolicy = normalizeEditPolicy(null);
    const open = new Set();
    const PROFILES = () => ({ inline: lt('policy_inline', 'Nothing'), fill: lt('policy_fill', 'Only fill in the blanks'), document: lt('policy_document', 'The words and items'), designer: lt('policy_designer', 'Everything, with the layout') });

    function fieldsHtml(rows, kind){
      const words = TYPE_WORDS(), types = kind === 'outputs' ? OUTPUT_TYPES() : PARAM_TYPES();
      const off = (type) => (type === 'signature' && !state.can('documents.esign')) || ((type === 'payment' || type === 'payment_schedule') && !state.can('documents.payments'));
      return `<div class="fmte-fields">${rows.map((row, index) => `<div class="fmte-fieldrow" data-field-row="${index}">
          <input type="text" data-field-label value="${esc(row.label)}" placeholder="${esc(row.key.replace(/_cents$/, '').replace(/_/g, ' ') || lt('field_name', 'Name'))}" aria-label="${esc(lt('field_name', 'Name'))}">
          <select data-field-type aria-label="${esc(lt('field_kind', 'Kind'))}">${types.map((type) => `<option value="${esc(type)}" ${row.type === type ? 'selected' : ''} ${off(type) ? 'disabled' : ''}>${esc(words[type] || type)}</option>`).join('')}</select>
          <button type="button" class="fmte-x" data-field-remove title="${REMOVE()}" aria-label="${REMOVE()}"><i class="fas fa-xmark"></i></button>
          <label class="fmte-key"><span>${esc(lt('field_key', 'Used as'))}</span><input type="text" data-field-key value="${esc(row.key)}" spellcheck="false"></label>
          <label class="fmte-need"><input type="checkbox" data-field-required ${row.required ? 'checked' : ''}>${esc(lt('field_required', 'Required'))}</label>
        </div>`).join('')}</div>
        <button type="button" class="fmde-tray-btn" data-field-add><i class="fas fa-plus"></i>${esc(kind === 'outputs' ? lt('field_add_output', 'Add something it collects') : lt('field_add', 'Add a detail'))}</button>`;
    }
    function bindFields(holder, rows, kind){
      const draw = () => {
        holder.innerHTML = fieldsHtml(rows, kind);
        const changed = () => { state.touch(); state.emit('fields'); };
        holder.querySelectorAll('[data-field-row]').forEach((row) => {
          const at = Number(row.dataset.fieldRow);
          row.querySelector('[data-field-label]').addEventListener('change', (event) => {
            rows[at].label = cleanText(event.target.value);
            if (!rows[at].key) { rows[at].key = freeKey(rows, rows[at].label); row.querySelector('[data-field-key]').value = rows[at].key; }
            changed();
          });
          row.querySelector('[data-field-key]').addEventListener('change', (event) => { rows[at].key = cleanText(event.target.value).replace(/[^a-zA-Z0-9_]/g, '_'); changed(); });
          row.querySelector('[data-field-type]').addEventListener('change', (event) => { rows[at].type = event.target.value; changed(); });
          row.querySelector('[data-field-required]').addEventListener('change', (event) => { rows[at].required = event.target.checked; changed(); });
          row.querySelector('[data-field-remove]').addEventListener('click', () => { rows.splice(at, 1); draw(); changed(); });
        });
        holder.querySelector('[data-field-add]').addEventListener('click', () => {
          rows.push({ key: '', type: kind === 'outputs' ? (state.can('documents.esign') ? 'signature' : 'value') : 'string', label: '', required: false, extra: {} });
          draw();
          holder.querySelector('[data-field-row]:last-child [data-field-label]')?.focus();
        });
      };
      draw();
    }

    function draw(){
      if (destroyed) return;
      const policy = state.editPolicy, context = state.departmentContext, widgets = [...arrayValue(WIDGETS.get(state.orgId)?.list), ...arrayValue(state.catalog?.widgets)], words = PROFILES();
      const department = arrayValue(state.template.department_ids).map(String);
      const options = (selected) => PROFILE_OPTIONS.map((id) => `<option value="${id}" ${selected === id ? 'selected' : ''}>${esc(words[id])}</option>`).join('');
      const info = (words) => window.FMDocWidgetTray?.tipHtml(words) || '';
      const more = (id, title, inside, about) => `<details class="fmde-tray-more" data-more="${id}" ${open.has(id) ? 'open' : ''}><summary><i class="fas fa-chevron-right"></i>${esc(title)}${info(about)}</summary><div class="fmde-tray-fields">${inside}</div></details>`;
      side.classList.add('fmte-settings');
      side.innerHTML = `
        <section data-schema-tags></section>
        ${context?.show_selector ? `<section><h4 class="fmde-tray-h"><span>${esc(context.departments_label || lt('settings_departments', 'Departments'))}</span>${info(lt('settings_departments_note', 'Where this template is suggested. Leave all unchecked to share it.'))}</h4>
          ${arrayValue(context.departments).map((entry) => `<label class="fmdx-check"><input type="checkbox" data-template-department-id="${esc(entry.id)}" ${department.includes(String(entry.id)) ? 'checked' : ''}>${esc(entry.name || entry.label || entry.id)}</label>`).join('')}
          <label class="fmdx-check"><input type="checkbox" data-template-department-restricted ${state.template.department_access === 'restricted' ? 'checked' : ''}>${esc(lt('settings_departments_only', 'Only these can use it'))}</label></section>` : ''}
        <section><h4 class="fmde-tray-h">${esc(lt('settings_who', 'What people may change in a document'))}</h4>
          <div class="fmde-tray-fields"><label class="fmte-line"><span>${esc(lt('settings_base', 'Normally'))}</span><select data-policy-base>${options(policy.base_profile)}</select></label>
          <label class="fmdx-check"><input type="checkbox" data-policy-unlock ${policy.unlock.allowed ? 'checked' : ''}>${esc(lt('settings_unlock', 'They can unlock more'))}</label>
          ${policy.unlock.allowed ? `<label class="fmte-line"><span>${esc(lt('settings_max', 'Up to'))}</span><select data-policy-max>${options(policy.max_profile)}</select></label>` : ''}
          <label class="fmdx-check"><input type="checkbox" data-policy-pages ${policy.features.page_manage ? 'checked' : ''}>${esc(lt('settings_pages', 'Add and remove pages'))}</label></div></section>
        ${more('items', lt('settings_items', 'Items they may add'), `<div class="fmte-checks">${widgets.map((widget) => { const id = firstText(widget.id, widget.widget_id); return `<label class="fmdx-check"><input type="checkbox" data-policy-widget="${esc(id)}" ${policy.features.widget_insert.includes(id) ? 'checked' : ''}>${esc(firstText(widget.title, id))}</label>`; }).join('')}</div>`)}
        ${more('asks', lt('settings_asks', 'Details a document asks for'), `<div data-fields="params"></div>`, lt('settings_asks_note', 'Items add what they need. Change them here to rename one or add your own.'))}
        ${more('collects', lt('settings_collects', 'What a document collects'), `<div data-fields="outputs"></div>`, lt('settings_collects_note', 'Signatures, payments and answers it keeps.'))}
        ${openPage ? `<section><h4 class="fmde-tray-h"><span>${esc(lt('settings_calculations', 'Calculations and materials'))}</span>${info(lt('settings_calculations_tip', 'What the template works out, and the material lists it makes when signed.'))}</h4><button type="button" class="fmde-tray-btn wide" data-open-program><i class="fas fa-up-right-and-down-left-from-center"></i>${esc(lt('settings_calculations_open', 'Open calculations'))}</button></section>` : ''}`;
      mountAssetTagField(side.querySelector('[data-schema-tags]'), state.orgId, state.template, 'templates');
      bindFields(side.querySelector('[data-fields="params"]'), state.paramRows, 'params');
      bindFields(side.querySelector('[data-fields="outputs"]'), state.outputRows, 'outputs');
      side.querySelectorAll('[data-more]').forEach((part) => part.addEventListener('toggle', () => { if (part.open) open.add(part.dataset.more); else open.delete(part.dataset.more); }));
      side.querySelector('[data-open-program]')?.addEventListener('click', () => openPage({ title: lt('settings_calculations', 'Calculations and materials'), render: (host) => mountProgram(host, state) }));
      const on = (selector, fn) => side.querySelectorAll(selector).forEach((input) => input.addEventListener('change', () => { fn(input); state.touch(); }));
      on('[data-policy-base]', (input) => { policy.base_profile = input.value; });
      on('[data-policy-max]', (input) => { policy.max_profile = input.value; });
      on('[data-policy-unlock]', (input) => { policy.unlock.allowed = input.checked; draw(); });
      on('[data-policy-pages]', (input) => { policy.features.page_manage = input.checked; });
      on('[data-policy-widget]', () => { policy.features.widget_insert = [...side.querySelectorAll('[data-policy-widget]:checked')].map((input) => input.dataset.policyWidget); });
      on('[data-template-department-id],[data-template-department-restricted]', () => {
        state.template.department_ids = [...side.querySelectorAll('[data-template-department-id]:checked')].map((input) => input.dataset.templateDepartmentId);
        state.template.department_access = side.querySelector('[data-template-department-restricted]')?.checked ? 'restricted' : 'shared';
      });
    }
    draw();
    const off = state.subscribe((reason) => {
      if (reason !== 'remote' || destroyed) return;
      // Someone is typing here: their field stays; it is drawn again when they leave it.
      const active = document.activeElement;
      if (active && side.contains(active) && active.matches('input:not([type=checkbox]),select,textarea')) active.addEventListener('blur', () => setTimeout(draw, 0), { once: true });
      else draw();
    });
    return () => { destroyed = true; off(); };
  }

  // ------------------------------------------------------------------ widgets
  const WIDGETS = new Map();
  /** The widgets this company can put in a template: the library's and its own, by id and version. */
  function widgetsFor(orgId, again){
    if (again || !WIDGETS.has(orgId)) {
      const before = WIDGETS.get(orgId);
      const entry = { known: before?.known || new Map(), list: before?.list || [], organization: before?.organization || {} };
      entry.ready = Promise.resolve(api()?.widgets?.list?.(orgId)).then((result) => {
        entry.list = arrayValue(result?.widgets);
        entry.organization = objectValue(result?.organization);
        for (const widget of entry.list) entry.known.set(`${widget.id}@${widget.version}`, widget);
        return entry;
      }).catch((error) => { console.warn('[template-editor] widgets unavailable', error); WIDGETS.delete(orgId); return entry; });
      WIDGETS.set(orgId, entry);
    }
    return WIDGETS.get(orgId);
  }

  /** A marketing design (docs/architecture/marketing-suite.md) is shown with the company as it is and somebody made up. */
  const isMarketing = (s) => cleanText(s.template?.document_type) === 'marketing';
  async function readMarketing(s){
    const result = await api()?.marketing?.designData(s.orgId, s.templateId);
    s.marketing = { org: objectValue(result?.org), params: objectValue(result?.params) };
  }
  /** The design's own pictures as they are now, changed ones included. */
  function pictureDefaults(s){
    const out = {};
    for (const [key, def] of Object.entries(defsFromSchemaRows(s.paramRows))) {
      const media = objectValue(def).type === 'media' ? objectValue(objectValue(def).default) : {};
      if (media.media_id) out[key] = { ...media, url: window.PlatformAPI?.media?.fileUrl?.(s.orgId, media.media_id, 'original') || '' };
    }
    return out;
  }

  /** The template with a realistic job in it (doc-editor/sample-previews.js). */
  function samplesFor(s, widgets){
    if (!window.FMDocSamplePreviews || !window.FMDocWidgetPreviews || !window.FMDocModel) return null;
    const branding = objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding);
    return window.FMDocSamplePreviews.createController({
      M: window.FMDocModel, previews: window.FMDocWidgetPreviews, remember: s.templateId,
      ownTitle: lt('tray_own_payments', 'This template’s payments'),
      org: { id: s.orgId, name: firstText(widgets.organization.name, window.__APP?.orgName, window.Portal?.cfg?.orgName, 'Your Company'), logo_url: cleanText(widgets.organization.logo_url), color: firstText(objectValue(branding.colors).primary, branding.primary) },
      params: () => defsFromSchemaRows(s.paramRows),
      financing: () => objectValue(widgets.organization.financing),
      ...(s.marketing ? { exact: () => ({ org: s.marketing.org, params: { ...s.marketing.params, ...pictureDefaults(s) } }) } : {}),
      definitionFor: (id, version) => {
        const exact = widgets.known.get(`${id}@${version}`), latest = widgets.list.find((widget) => widget.id === id);
        return exact ? { ...exact, versions: latest?.versions || [version] } : null;
      },
      fetchViews: async (items) => {
        const result = await api().widgets.previews(s.orgId, items);
        for (const [ref, definition] of Object.entries(objectValue(result?.definitions))) {
          if (widgets.known.has(ref)) continue;
          const [id, version] = ref.split('@');
          widgets.known.set(ref, { id, version: Number(version), definition, custom: true });
        }
        return result;
      }
    });
  }

  /** What the template works out and the material lists it makes: its program (program-panel.js), in a full view. */
  function mountProgram(side, state){
    let destroyed = false, drawn = '';
    const draw = async () => {
      const { mountProgramPanel } = await import(documentModuleUrl('./program-panel.js'));
      if (destroyed || !side.isConnected) return;
      drawn = JSON.stringify(objectValue(state.current().program));
      await mountProgramPanel(side, { organizationId: state.orgId, getProgram: () => state.current().program, onChange(program){
        const definition = state.current();
        definition.program = program;
        drawn = JSON.stringify(objectValue(program));
        state.replace(definition, side);
      } });
    };
    void draw().catch((error) => { if (!destroyed) side.textContent = errorMessage(error, ''); });
    const off = state.subscribe((reason, from) => { if (reason === 'remote' && from !== side && JSON.stringify(objectValue(state.definition?.program)) !== drawn) void draw().catch(() => {}); });
    return () => { destroyed = true; off(); };
  }

  async function openVersionHistory(state){
    const template = state.template || {};
    const modal = openModal(`<h2><i class="fas fa-clock-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_b5edeb48c05298"," Version history") ?? " Version history")}</h2><div class="fmdx-state" style="margin:0" data-template-versions><div class="fmdx-spinner"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_905104b843270d","Loading published versions") ?? "Loading published versions")}</strong></div>`);
    const host = modal.el.querySelector('[data-template-versions]');
    try {
      const result = await api().templates.versions(state.orgId, template.id);
      const versions = arrayValue(result.versions || result.items).map(objectValue)
        .sort((a, b) => Number(b.version || 0) - Number(a.version || 0));
      if (!host?.isConnected) return;
      host.className = '';
      host.innerHTML = versions.length ? versions.map((version) => `
        <div class="fmdx-list-row">
          <div><strong>${((v0) => globalThis.PlatformLanguage?.htmlText("documents","m_1fc6063a32f556",`Version ${v0}`,{v0}) ?? `Version ${v0}`)(Number(version.version || 0))}</strong><small>${String(esc([version.published_at ? timeAgo(version.published_at) : '', firstText(version.published_by_name, version.published_by_user_id)].filter(Boolean).join(' · ') || 'Published'))}</small></div>
          <button type="button" class="fmdx-btn" data-template-version="${String(Number(version.version || 0))}"><i class="fas fa-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_d13b90e9d4a614"," Restore draft") ?? " Restore draft")}</button>
        </div>`).join('') : `<div class="fmdx-state" style="margin:0"><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_3367c266935d72","No published versions yet") ?? "No published versions yet")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_91d2192179ff34","Publish the template to create its first version.") ?? "Publish the template to create its first version.")}</span></div>`;
      host.querySelectorAll('[data-template-version]').forEach((button) => button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          const result = await api().templates.version(state.orgId, template.id, Number(button.dataset.templateVersion));
          const record = objectValue(result.version || result.template_version || result);
          const definition = objectValue(record.definition);
          if (!definition.pages && !definition.root) throw new Error('That version has no document definition.');
          state.replace(definition);
          modal.close();
        } catch (error) {
          button.disabled = false;
          showToast((globalThis.PlatformLanguage?.text("documents","templates_app_title","Templates") ?? "Templates"), errorMessage(error, 'Could not restore that version.'), false);
        }
      }));
    } catch (error) {
      if (host) host.innerHTML = `<div class="fmdx-state" style="margin:0"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_6d6adea169cb64","History unavailable") ?? "History unavailable")}</strong><span>${String(esc(errorMessage(error, 'Could not load template versions.')))}</span></div>`;
    }
  }

  // ------------------------------------------------------------------ styles
  function styles(){
    if (!document.getElementById('fmdx-documents-css')) {
      const link = document.createElement('link');
      link.id = 'fmdx-documents-css';
      link.rel = 'stylesheet';
      link.href = documentModuleUrl('./documents.css');
      document.head.append(link);
    }
    if (document.getElementById('fmTemplateEditorCss')) return;
    const style = document.createElement('style');
    style.id = 'fmTemplateEditorCss';
    style.textContent = `
.fmte,.fmte *{box-sizing:border-box}
.fmte{height:100%;min-height:0;position:relative;display:flex;flex-direction:column;color:var(--fm-text,#101828);font-size:12.5px}
.fmte-editor{flex:1;min-height:0;display:flex;flex-direction:column;position:relative}
.fmte-editor>*{flex:1;min-height:0}
.fmte.is-padded{padding:10px 12px 4px}.fmaf.is-phone .fmte{padding:4px 8px 0}
.fmte-state{margin:auto;padding:24px;text-align:center;color:var(--fm-text-3,#667085);flex:none}
.fmte-state strong{display:block;margin:10px 0 4px;color:var(--fm-text,#101828)}
/* The whole row is the container (the editor's top row, or the panel's header), so the name and the toolbar share it. */
.fmte .fmde-open-top,.fmte>[data-fmte-head]{container:fmte-head/inline-size}
.fmte-headwrap{box-sizing:border-box;min-width:0;width:100%;padding-left:var(--fmaf-lead-room,0px)}
/* Beside an agent (flows/agentic.js, ownHead) only what is under the row makes room for it: at once, and the
   document glides there (the editor's own motion, so its size and place move as one). */
.fmte .fmde-shell-open>.fmde-body{margin-left:var(--fmaf-chat-room,0px)}
.fma-ws-resizing .fmte .fmde-full-body{transition:none}
/* An item's full view is the same shape: its row starts after the way back, the rest is clear of the agent. */
.fmte .fmde-full>.fmde-full-top{padding-left:var(--fmaf-lead-room,0px)}
.fmte .fmde-full>.fmde-full-body{margin-left:var(--fmaf-chat-room,0px);transition:margin-left .28s cubic-bezier(.2,.8,.25,1)}
@media(prefers-reduced-motion:reduce){.fmte .fmde-full-body{transition:none}}
/* One size control, the toolbar's, in every mode. */
.fmte :is([data-ch-zoom-fit],[data-ch-zoom],[data-ch-zoom-readout]){display:none!important}
.fmde-open-trail .fmte-actions{margin:0;gap:6px}.fmde-open-trail .fmte-btn{height:32px}
/* A phone (GP-686): Publish is its rocket alone in the toolbar; its name stays its label and tooltip. */
@media (max-width:900px){.fmde-open-trail .fmte-btn[data-tpl-publish]{width:34px;padding:0;justify-content:center}.fmde-open-trail .fmte-btn[data-tpl-publish] span{display:none}}
.fmte-theme{height:32px;display:inline-flex;align-items:center;gap:6px;padding:0 9px;border:0;border-radius:9px;background:none;color:var(--fm-text-2,#344054);font:inherit;font-size:12.5px;font-weight:650;white-space:nowrap;cursor:pointer}
.fmte-theme:is(:hover,[aria-expanded=true]){background:var(--fm-hover,#f2f4f7)}.fmte-theme:focus-visible{outline:2px solid var(--primary-readable,#b42318);outline-offset:1px}
.fmte-theme-list{position:fixed;z-index:10050;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 12px 36px rgba(16,24,40,.2);font-size:13px}
.fmte-theme-list [role=listbox]{overflow:auto;padding:6px;min-height:0}
.fmte-theme-row{box-sizing:border-box;display:grid;grid-template-columns:38px 1fr auto;align-items:center;gap:4px 10px;padding:6px 10px 6px 6px;border-radius:10px;cursor:pointer;outline:none}
.fmte-theme-row:focus{background:var(--fm-hover,#f2f4f7)}.fmte-theme-list.touch .fmte-theme-row.on{background:var(--fm-hover,#f2f4f7)}.fmte-theme-list.touch .fmte-theme-row:focus:not(.on){background:none}
.fmte-theme-pic.fmte-theme-pic{position:relative;width:38px;height:49px;min-height:0;border-radius:4px;overflow:hidden;background:#fff;box-shadow:0 0 0 1px var(--fm-border,#e4e7ec)}.fmte-theme-pic.fmte-theme-pic{padding:0;border:0;display:block}.fmte-theme-pic.fmte-theme-pic:empty::before{display:none}.fmte-theme-pic.fmte-theme-pic img{max-width:none;border-radius:0;box-shadow:none;position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:top}
.fmte-theme-name{min-width:0}.fmte-theme-name>*{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fmte-theme-name b{font-weight:650}.fmte-theme-name small{font-size:11.5px;color:var(--fm-text-3,#667085)}
.fmte-theme-row>i{visibility:hidden;color:var(--primary-readable,#b42318)}.fmte-theme-row[aria-selected=true]>i{visibility:visible}
.fmte-theme-row>.fmte-btn{display:none}.fmte-theme-list.touch .fmte-theme-row.on:not([aria-selected=true])>.fmte-btn{display:inline-flex;grid-column:2/-1;justify-self:start}
.fmte-theme-edit{flex:none;border:0;border-top:1px solid var(--fm-border,#e4e7ec);background:none;padding:10px 14px;text-align:left;font:inherit;font-size:12.5px;color:var(--fm-text-3,#667085);cursor:pointer}.fmte-theme-edit:hover{color:var(--fm-text,#101828);text-decoration:underline}
.fmte-head{display:flex;align-items:center;gap:8px;min-width:0;min-height:44px}
.fmte-start{display:flex;align-items:center;gap:8px;flex:none;min-width:0}
.fmte-start:empty{display:none}
.fmte-name{flex:0 1 auto;width:auto;field-sizing:content;min-width:60px;max-width:100%;font:inherit;font-size:15px;font-weight:750;line-height:1.25;color:var(--fm-text,#101828);border:1px solid transparent;border-radius:9px;padding:6px 8px;background:transparent;text-overflow:ellipsis}
.fmte-name:hover,.fmte-name:focus{border-color:var(--fm-border,#d0d5dd);background:var(--fm-surface,#fff);outline:none}
.fmte-status{flex:0 0 auto;min-width:150px;max-width:100%;display:inline-flex;align-items:center;gap:6px;font-size:11.5px;font-weight:600;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden}
.fmte-status:is([data-state=error],[data-state=conflict]){flex-shrink:20}.fmte-status .t{overflow:hidden;text-overflow:ellipsis}.fmte-status .s{display:none}
.fmte-status .dot{width:7px;height:7px;border-radius:50%;background:#12b76a;flex:none}
.fmte-status[data-state=draft] .dot{background:#f79009}
.fmte-status[data-state=unsaved] .dot,.fmte-status[data-state=saving] .dot{background:#98a2b3}
.fmte-status[data-state=error],.fmte-status[data-state=conflict]{color:var(--fm-danger,#d92d20)}
.fmte-status[data-state=error] .dot,.fmte-status[data-state=conflict] .dot{background:currentColor}
.fmte-status button{appearance:none;border:0;background:transparent;padding:2px 4px;font:inherit;font-weight:700;color:var(--primary-readable,#1570ef);text-decoration:underline;cursor:pointer}
.fmte-actions{margin-left:auto;display:flex;align-items:center;gap:8px;flex:none}
.fmte-btn{appearance:none;height:34px;padding:0 13px;border-radius:10px;border:1px solid var(--fm-border,#d0d5dd);background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:12.5px;font-weight:700;line-height:1;display:inline-flex;align-items:center;gap:7px;cursor:pointer;white-space:nowrap}
.fmte-btn:hover:not([disabled]){background:var(--fm-hover,#f9fafb)}
.fmte-btn.primary{border-color:transparent;background:var(--primary,#1570ef);color:var(--on-primary,#fff)}
.fmte-btn.primary:hover:not([disabled]){background:var(--primary,#1570ef);filter:brightness(.94)}
.fmte-btn[disabled]{opacity:.5;cursor:default}
/* A phone (GP-685): the name and a short version ("V6") in the workspace's title row; the version's colour is its state,
   a tap on it says the state in full. */
.fmaf-titles.fmte-titled{display:flex;align-items:center}.fmaf-titles.fmte-titled>h2{display:none}
.fmte-head.is-compact{min-height:0;gap:2px;flex:1}
.fmte-head.is-compact .fmte-name{min-width:40px;font-size:16px;font-weight:700;padding:4px 6px}
.fmte-head.is-compact .fmte-status{min-width:0;flex:none;overflow:visible}
.fmte-status .fmte-ver{appearance:none;border:0;height:24px;padding:0 9px;text-decoration:none;border-radius:999px;font:inherit;font-size:12px;font-weight:750;line-height:24px;background:#ecfdf3;color:#067647;cursor:pointer;-webkit-tap-highlight-color:transparent}
.fmte-status .fmte-ver[hidden]{display:none}.fmte-ver:focus-visible{outline:2px solid var(--primary-readable,#1570ef);outline-offset:1px}
.fmte-status[data-state=draft] .fmte-ver{background:#fffaeb;color:#b54708}
.fmte-status:is([data-state=unsaved],[data-state=saving]) .fmte-ver{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-3,#667085)}
.fmte-status:is([data-state=error],[data-state=conflict]) .fmte-ver{background:#fef3f2;color:#b42318}
.fmte-ver-pop{position:fixed;z-index:10050;box-sizing:border-box;max-width:min(300px,calc(100vw - 24px));display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;padding:9px 12px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 12px 30px rgba(16,24,40,.18);font-size:13px;font-weight:600;white-space:normal}
.fmte-ver-pop[hidden]{display:none}.fmte-ver-pop .dot{width:8px;height:8px}
@container fmte-head (max-width:1560px){.fmte-status{min-width:104px}.fmte-status [data-long]{display:none}.fmte-status .s{display:inline}.fmte-btn[data-tpl-save] span{display:none}.fmte-btn[data-tpl-save]{width:34px;padding:0;justify-content:center}}
@container fmte-head (max-width:560px){.fmte-status{min-width:0}}
@container fmte-head (max-width:360px){.fmte-status:not([data-state=error],[data-state=conflict]) .t{display:none}}
/* Neither button works during a conflict, and its question needs the room: the name stays. */
@container fmte-head (max-width:1000px){.fmte-head:has(>.fmte-status[data-state=conflict])>.fmte-actions{display:none}}
.fmte-panel{flex:1;min-height:0;display:flex;flex-direction:column;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;overflow:hidden}
.fmte-pane{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column}
.fmte-pane.fmde-tray-body{gap:18px;padding:18px}
.fmte-back{align-self:flex-start;margin:12px 12px 0}
.fmte-settings section>.fmdx-section-label{margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:0;text-transform:none;color:inherit}
.fmte-settings .fmdx-check{min-height:30px;font-size:12.5px;font-weight:500}
.fmte-settings input[type=text],.fmte-settings select,.fmte-pays input,.fmte-pays select{height:34px;min-width:0;width:100%;padding:0 9px;border:1px solid var(--fm-border,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:12.5px}
.fmte-settings .fmdx-data-hint{margin:0 0 8px;font-size:12px;font-weight:400;color:var(--fm-text-3,#667085)}
.fmte-line{display:grid;grid-template-columns:76px 1fr;gap:10px;align-items:center;font-size:12.5px}
.fmte-checks{display:flex;flex-direction:column;max-height:240px;overflow:auto}
.fmte-fields,.fmte-pays{display:flex;flex-direction:column;gap:10px;margin-bottom:10px}
.fmte-fieldrow{display:grid;grid-template-columns:1fr 122px 28px;gap:6px;padding-bottom:10px;border-bottom:1px solid var(--fm-border,#eaecf0)}
.fmte-key{display:flex;align-items:center;gap:8px;font-size:11.5px;color:var(--fm-text-3,#667085)}.fmte-key span{flex:none}.fmte-settings .fmte-key input{height:28px;font-family:ui-monospace,Consolas,monospace;font-size:11px}
.fmte-need{display:flex;align-items:center;gap:6px;grid-column:2/-1;font-size:11.5px;color:var(--fm-text-3,#667085)}
.fmte-pay{display:grid;grid-template-columns:1fr 78px 28px;gap:6px;align-items:center}.fmte-pay select{grid-column:1/3}
.fmte-pct{display:flex;align-items:center;gap:4px;font-size:12px}
.fmte-x{display:grid;place-items:center;width:28px;height:34px;border:0;border-radius:8px;background:transparent;color:var(--fm-text-3,#667085);cursor:pointer}.fmte-x:hover{color:var(--fm-danger,#d92d20)}
.fmte-row{display:flex;flex-wrap:wrap;gap:8px}
.fmte-warn{margin:0 0 10px;font-size:12px;color:var(--fm-danger,#b42318)}
`;
    document.head.append(style);
  }

  function statusOf(s){
    if (s.status === 'loading') return ['loading', ''];
    if (s.status === 'saving') return ['saving', lt('template_editor_saving', 'Saving…')];
    if (s.status === 'unsaved') return ['unsaved', lt('template_editor_unsaved', 'Unsaved changes')];
    if (s.status === 'conflict' || s.status === 'error' || s.status === 'unavailable') return [s.status === 'conflict' ? 'conflict' : 'error', s.error];
    const version = Number(s.template.current_version || 0);
    if (s.hasDraft && version) return ['draft', lt('template_editor_draft_saved', 'Draft saved, not published'), lt('template_editor_draft_saved_short', 'Draft')];
    return version ? ['published', lt('template_editor_published', 'Published v{v}', { v: version })] : ['draft', lt('template_editor_never_published', 'Draft, never published')];
  }

  // The width at which the studio opens a template as a phone's workspace (studio.js renderTemplateEditor).
  const isPhone = () => !!window.matchMedia?.('(max-width: 900px)').matches;
  /** On a phone Publish is a lone icon, so a tap asks first (GP-686). */
  async function confirmPublish(){
    if (!isPhone()) return true;
    const ask = window.Portal?.confirm || window.PlatformUI?.confirm;
    const message = lt('template_editor_publish_confirm_body', 'New documents will start from this version of the template. Documents already made keep theirs.');
    if (!ask) return window.confirm(message);
    return !!(await ask(message, {
      title: lt('template_editor_publish_confirm_title', 'Publish this template?'),
      okLabel: lt('template_editor_publish_confirm_yes', 'Publish'),
      cancelLabel: lt('template_editor_publish_confirm_no', 'Not yet')
    }));
  }
  async function publish(s){
    if (!(await confirmPublish()) || !mayPublish(s)) return false;
    const ok = await s.publish();
    showToast(studioTitle(), ok ? ((v0) => globalThis.PlatformLanguage?.text("documents","m_d5de6f28071537",`Template published as v${v0}.`,{v0}) ?? `Template published as v${v0}.`)(s.template.current_version) : s.error, ok);
    return ok;
  }
  const mayPublish = (s) => !['loading', 'saving', 'conflict', 'unavailable'].includes(s.status) && (s.dirty || s.hasDraft || !Number(s.template.current_version || 0));

  /** The template's name, save state, Save draft and Publish: the left of the open layout's top row. */
  function mountHeader(host, s, options = {}){
    styles();
    // With options.trail (the editor's toolbar) Save and Publish are its last buttons instead. options.compact (a phone's
    // title row, GP-685): the state is a short version ("V6") coloured by it, and a tap on it says the state in full.
    const compact = options.compact === true;
    host.innerHTML = `<div class="fmte-headwrap"><div class="fmte-head${compact ? ' is-compact' : ''}"><div class="fmte-start" data-fmte-start></div>
      <input class="fmte-name" data-tpl-name spellcheck="false" maxlength="160" aria-label="${esc(lt('template_editor_name', 'Template name'))}">
      <span class="fmte-status" data-tpl-save-state${compact ? '><button type="button" class="fmte-ver" data-fmte-ver aria-expanded="false" hidden></button><span class="fmte-ver-pop" data-fmte-ver-pop role="status" hidden></span>' : ' role="status">'}</span>
      <div class="fmte-actions"><button type="button" class="fmte-btn" data-tpl-save title="${esc(lt('template_editor_save_tip', 'Save the draft now. Documents keep using the published version.'))}"><i class="fas fa-floppy-disk"></i><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_c723e1998b1b0a"," Save draft") ?? " Save draft")}</span></button>
      <button type="button" class="fmte-btn primary" data-tpl-publish title="${esc(lt('template_editor_publish_tip', 'New documents start from what you publish'))}"><i class="fas fa-rocket"></i><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_920f7e99dda4ea"," Publish") ?? " Publish")}</span></button></div></div></div>`;
    const name = host.querySelector('[data-tpl-name]');
    const status = host.querySelector('[data-tpl-save-state]');
    const saveButton = host.querySelector('[data-tpl-save]');
    const publishButton = host.querySelector('[data-tpl-publish]');
    const start = host.querySelector('[data-fmte-start]'), actions = host.querySelector('.fmte-actions');
    options.trail?.append(actions);
    if (options.start) start.append(options.start);
    const ver = host.querySelector('[data-fmte-ver]'), pop = host.querySelector('[data-fmte-ver-pop]');
    const settleHtml = (state) => state === 'conflict' ? `<button type="button" data-fmte-settle="theirs">${esc(lt('template_editor_use_theirs', 'Load theirs'))}</button><button type="button" data-fmte-settle="mine">${esc(lt('template_editor_keep_mine', 'Keep mine'))}</button>` : '';
    // The full state under the short version, kept on screen and clear of its edges.
    const place = () => {
      const at = ver.getBoundingClientRect();
      pop.style.top = `${Math.round(at.bottom + 6)}px`;
      pop.style.left = `${Math.round(Math.max(12, Math.min(at.left, window.innerWidth - pop.offsetWidth - 12)))}px`;
    };
    const showPop = (open) => {
      if (!pop || open === !pop.hidden) return;
      pop.hidden = !open;
      ver.setAttribute('aria-expanded', String(open));
      if (open) place();
    };
    const away = (event) => { if (pop && !pop.hidden && !status.contains(event.target)) showPop(false); };
    const escape = (event) => { if (event.key === 'Escape' && pop && !pop.hidden) showPop(false); };
    if (compact) { document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', escape); window.addEventListener('resize', away); }
    let drawnState = '';
    const draw = () => {
      if (document.activeElement !== name) name.value = firstText(s.template.name, s.status === 'loading' ? '' : lt('template_editor_untitled', 'Untitled template'));
      name.title = name.value;
      const [state, text, short] = statusOf(s);
      status.dataset.state = state;
      status.title = text;
      if (compact) {
        const version = Number(s.template.current_version || 0);
        ver.hidden = !text;
        ver.textContent = version ? lt('template_editor_version_short', 'V{v}', { v: version }) : lt('template_editor_draft_saved_short', 'Draft');
        ver.setAttribute('aria-label', text);
        pop.innerHTML = text ? `<i class="dot"></i><span>${esc(text)}</span>${settleHtml(state)}` : '';
        // A conflict needs an answer: its question opens by itself.
        if (!text) showPop(false); else if (state === 'conflict' && drawnState !== 'conflict') showPop(true); else if (!pop.hidden) place();
        drawnState = state;
      } else status.innerHTML = text ? `<i class="dot"></i><span class="t"${short ? ' data-long' : ''}>${esc(text)}</span>${short ? `<span class="t s">${esc(short)}</span>` : ''}${settleHtml(state)}` : '';
      saveButton.disabled = !s.dirty || s.status === 'saving' || s.status === 'conflict';
      publishButton.disabled = !mayPublish(s);
    };
    status.addEventListener('click', (event) => {
      if (ver && event.target.closest('[data-fmte-ver]')) { showPop(pop.hidden); return; }
      const button = event.target.closest('[data-fmte-settle]');
      if (button) { showPop(false); void s.settle(button.dataset.fmteSettle === 'mine'); }
    });
    name.addEventListener('change', async () => {
      try { await s.rename(cleanText(name.value) || lt('template_editor_untitled', 'Untitled template')); }
      catch (error) { showToast(studioTitle(), errorMessage(error, lt('template_editor_rename_failed', 'Could not rename the template.')), false); }
    });
    name.addEventListener('keydown', (event) => { if (event.key === 'Enter') name.blur(); });
    saveButton.addEventListener('click', () => void s.save());
    publishButton.setAttribute('aria-label', lt('template_editor_menu_publish', 'Publish'));
    publishButton.addEventListener('click', () => void publish(s));
    const off = s.subscribe(draw);
    draw();
    return { destroy(){
      off();
      if (compact) { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', escape); window.removeEventListener('resize', away); }
      actions.remove(); host.innerHTML = '';
    } };
  }

  // ------------------------------------------------------------------ theme
  const PREVIEW_AFTER_MS = 80;
  /**
   * The theme button and its list. Pointing at a theme (or the arrow keys) draws the open document in it and nothing
   * else: no edit, no save, no undo step. Leaving draws the document's own again; choosing is one edit. On a touch
   * screen the first tap shows it and "Use this theme" chooses. options: editor(), button, editTheme(theme).
   */
  function themeMenu(s, options){
    const button = options.button;
    button.type = 'button';
    button.className = 'fmte-theme';
    button.innerHTML = `<i class="fas fa-palette" aria-hidden="true"></i><span>${esc(lt('template_theme', 'Theme'))}</span>`;
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    const idOf = (theme) => firstText(theme?.id, theme?.theme_id), themes = () => arrayValue(s.catalog?.themes).filter((theme) => idOf(theme) && theme.definition && cleanText(theme.status) !== 'archived');
    const byId = (id) => themes().find((theme) => idOf(theme) === id), fallback = () => byId(s.defaultThemeId) || themes()[0];
    const chosen = () => cleanText(objectValue(options.editor()?.getDocument().theme_ref).theme_id);
    const nameOf = (id) => firstText((id ? byId(id) : fallback())?.name, id);
    let list = null, timer = 0, shown, asked = 0;
    const draw = () => { const id = chosen(), name = nameOf(id); button.title = id ? lt('template_theme_tip', 'Theme: {name}', { name }) : lt('template_theme_tip_default', 'Theme: company default ({name})', { name }); };
    const show = (id) => {
      clearTimeout(timer);
      if (shown === id) return;
      shown = id;
      const theme = id === undefined || id === chosen() ? null : id ? byId(id) : fallback();
      options.editor()?.showTheme(theme?.definition || null);
      if (list) for (const row of list.querySelectorAll('[data-theme]')) row.classList.toggle('on', row.dataset.theme === id);
    };
    const later = (id) => { clearTimeout(timer); timer = setTimeout(() => show(id), PREVIEW_AFTER_MS); };
    function close(focus){
      if (!list) return;
      show(undefined);
      list.remove(); list = null;
      button.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', close);
      if (focus) button.focus({ preventScroll: true });
    }
    const outside = (event) => { if (!list.contains(event.target) && !button.contains(event.target)) close(); };
    function choose(id){
      clearTimeout(timer);
      shown = undefined;
      options.editor()?.chooseTheme(id ? { theme_id: id } : null);
      close(true); draw();
    }
    function rows(){
      if (!list) return;
      const now = chosen(), held = list.contains(document.activeElement) ? document.activeElement.dataset.theme : undefined, first = fallback();
      const row = (id, theme, name, note) => {
        const item = document.createElement('div');
        item.className = `fmte-theme-row${shown === id ? ' on' : ''}`;
        item.dataset.theme = id;
        item.setAttribute('role', 'option'); item.tabIndex = -1;
        item.setAttribute('aria-selected', String(now === id));
        item.innerHTML = `<span class="fmte-theme-pic" aria-hidden="true"></span><span class="fmte-theme-name"><b>${esc(name)}</b>${note ? `<small>${esc(note)}</small>` : ''}</span><i class="fas fa-check" aria-hidden="true"></i><button type="button" class="fmte-btn primary" tabindex="-1" data-use>${esc(lt('template_theme_use', 'Use this theme'))}</button>`;
        if (theme?.thumbnail) api().thumbnails?.paint(item.firstElementChild, s.orgId, 'theme', theme);
        return item;
      };
      list.querySelector('[role=listbox]').replaceChildren(...(first ? [row('', first, lt('template_theme_default', 'Company default'), firstText(first.name))] : []), ...themes().map((theme) => row(idOf(theme), theme, firstText(theme.name, idOf(theme)))));
      if (held !== undefined) item(held)?.focus({ preventScroll: true });
    }
    const item = (id) => list && [...list.querySelectorAll('[data-theme]')].find((row) => row.dataset.theme === id);
    function place(){
      const at = (button.offsetParent ? button : options.editor()?.menuButton?.() || button).getBoundingClientRect(), width = Math.min(288, innerWidth - 16);
      Object.assign(list.style, { width: `${width}px`, left: `${Math.max(8, Math.min(at.left, innerWidth - width - 8))}px`, top: `${at.bottom + 6}px`, maxHeight: `${Math.max(200, innerHeight - at.bottom - 18)}px` });
    }
    /** Opens the list; `id` shows that theme at once (the assistant's "show me this in Triangles"). */
    function open(id){
      if (!list) {
        list = document.createElement('div');
        list.className = 'fmte-theme-list';
        list.innerHTML = `<div role="listbox" aria-label="${esc(lt('template_theme', 'Theme'))}"></div>${options.editTheme && s.can('documents.theme_authoring') ? `<button type="button" class="fmte-theme-edit">${esc(lt('template_theme_edit', 'Edit theme'))}</button>` : ''}`;
        document.body.append(list);
        button.setAttribute('aria-expanded', 'true');
        document.addEventListener('pointerdown', outside, true); window.addEventListener('resize', close);
        shown = undefined;
        rows(); place();
        const box = list.querySelector('[role=listbox]'), rowAt = (event) => event.target.closest?.('[data-theme]');
        box.addEventListener('pointerover', (event) => { const row = event.pointerType !== 'touch' && rowAt(event); if (row) { list.classList.remove('touch'); row.focus({ preventScroll: true }); later(row.dataset.theme); } });
        box.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') later(undefined); });
        let touched = false;
        box.addEventListener('pointerdown', (event) => { touched = event.pointerType === 'touch' || event.pointerType === 'pen'; });
        box.addEventListener('click', (event) => {
          const row = rowAt(event);
          if (!row) return;
          if (touched && !event.target.closest('[data-use]')) { list.classList.add('touch'); show(row.dataset.theme); return; }
          choose(row.dataset.theme);
        });
        list.addEventListener('keydown', (event) => {
          const all = [...box.querySelectorAll('[data-theme]')], index = all.indexOf(document.activeElement);
          const next = { ArrowDown: index + 1, ArrowUp: index < 0 ? all.length - 1 : index - 1, Home: 0, End: all.length - 1 }[event.key];
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
          else if (event.key === 'Tab') close();
          else if ((event.key === 'Enter' || event.key === ' ') && index !== -1) { event.preventDefault(); choose(all[index].dataset.theme); }
          else if (next !== undefined) { event.preventDefault(); const row = all[Math.max(0, Math.min(all.length - 1, next))]; row?.focus(); if (row) later(row.dataset.theme); }
        });
        list.querySelector('.fmte-theme-edit')?.addEventListener('click', () => { const theme = byId(chosen()) || fallback(); close(); if (theme) options.editTheme(theme); });
        // Read when the list opens, so a theme published meanwhile is here too.
        const mine = ++asked;
        Promise.resolve(api().themes.list(s.orgId)).then((found) => {
          if (mine !== asked || !arrayValue(found?.themes).length) return;
          s.catalog.themes = arrayValue(found.themes);
          options.editor()?.setThemes(s.catalog.themes, fallback()?.definition || null);
          rows(); draw();
        }, (error) => console.warn('[template-editor] themes', error));
      }
      const row = item(id === undefined ? chosen() : id) || item('');
      row?.focus({ preventScroll: true }); row?.scrollIntoView({ block: 'nearest' });
      if (id !== undefined && row) { list.classList.add('touch'); show(row.dataset.theme); }
    }
    button.addEventListener('click', () => list ? close(true) : open());
    const off = s.subscribe(draw);
    draw();
    return { open, close, draw, showing: () => list && shown !== undefined ? { id: shown, name: nameOf(shown) } : null, destroy(){ off(); close(); } };
  }

  const loadingHtml = () => `<div class="fmte-state"><div class="fmdx-spinner" style="margin:0 auto"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_dbcfeaabac54d0","Opening template") ?? "Opening template")}</strong></div>`;
  const failedHtml = (message) => `<div class="fmte-state"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_61445ee660b4e6","Editor failed to start") ?? "Editor failed to start")}</strong><span>${esc(message)}</span></div>`;

  // ------------------------------------------------------------------ editor
  /**
   * The template in the document editor's open layout. options: orgId, templateId (or store), panel (false: the document
   * alone), start (an element at the left of the header: a way back), agent ({ ask(task) }:
   * the agent beside the document, for the menu's agent items), editTheme(theme) (the theme list's "Edit theme"), at
   * (a place() from an earlier editor: opened there again), onHead(height) (the header row's, with its gap), padded (a widget in someone else's frame),
   * title (a phone, GP-685: the workspace's title, which the name and a short version take over; Save and Publish stay
   * in the toolbar).
   */
  function mountEditor(root, options = {}){
    styles();
    const s = options.store || store(options.orgId, options.templateId);
    const owns = !options.store;
    let destroyed = false, editor = null, removeEditor = null, header = null, theme = null, headWatch = null, baseline = '', wanted = null, awaited = null, samples = null, widgets = null;
    root.innerHTML = `<div class="fmte${options.padded ? ' is-padded' : ''}"><div class="fmte-editor" data-fmte-editor data-tpl-canvas>${loadingHtml()}</div></div>`;
    const host = root.querySelector('[data-fmte-editor]');
    const titleSlot = options.title instanceof Element ? document.createElement('div') : null;
    if (titleSlot) { titleSlot.className = 'fmte-titleslot'; titleSlot.style.cssText = 'flex:1;min-width:0;display:flex'; }
    const menu = () => [
      ...(theme && editor?.toolsInMenu() ? [{ label: lt('template_theme', 'Theme'), icon: 'fa-palette', onClick: () => theme.open() }] : []),
      { label: lt('template_editor_menu_save', 'Save draft'), icon: 'fa-floppy-disk', disabled: !s.dirty, onClick: () => void s.save() },
      { label: lt('template_editor_menu_publish', 'Publish'), icon: 'fa-rocket', disabled: !mayPublish(s), onClick: () => void publish(s) },
      ...(s.hasDraft && Number(s.template.current_version || 0) ? [{ label: lt('template_editor_menu_discard', 'Discard draft…'), icon: 'fa-rotate-left', onClick: () => discard(s) }] : [])
    ];
    // Reported by the editor a moment after typing stops; asked for before a save, so nothing typed is left behind.
    function settle(doc = editor.getDocument()){
      const text = JSON.stringify(doc);
      if (text === baseline) return;
      const params = objectValue(objectValue(JSON.parse(baseline || '{}')).params);
      baseline = text;
      // What a changed value asks for is part of the same edit of the document, and is undone with it.
      for (const key of new Set([...Object.keys(params), ...Object.keys(objectValue(doc.params))])) {
        const now = objectValue(doc.params)[key];
        if (JSON.stringify(params[key]) === JSON.stringify(now)) continue;
        const at = s.paramRows.findIndex((row) => cleanText(row.key) === key), rows = now ? schemaRowsFromDefs({ [key]: now }) : [];
        if (at === -1) s.paramRows.push(...rows); else s.paramRows.splice(at, 1, ...rows);
        s.emit('fields');
      }
      s.edited(editor, doc);
    }
    function mount(){
      if (destroyed) return;
      const open = window.FMVisualEditor?.mount || window.FMDocEditor?.mount;
      if (!open) { host.innerHTML = failedHtml(lt('template_editor_library_missing', 'The document editor could not be loaded. Reload the page to try again.')); return; }
      host.innerHTML = '';
      const designer = s.can('documents.designer_profile'), trail = document.createElement('div');
      const platform = arrayValue(s.catalog?.widgets), mine = arrayValue(widgets?.list);
      editor = open(host, {
        ...(window.FMVisualEditor?.mount ? { chrome: { contentKind: 'document', orgId: s.orgId, upload: { ownerType: 'document_template', ownerId: s.templateId, collection: 'documents' } } } : {}),
        shell: { layout: 'open', trail: (element) => element.append(trail), lead: (lead) => {
          // Until the document is here the workspace's own title stays.
          if (titleSlot) { header = mountHeader(titleSlot, s, { start: options.start, trail, compact: true }); options.title.append(titleSlot); options.title.classList.add('fmte-titled'); return; }
          header = mountHeader(lead, s, { start: options.start, trail });
          if (options.onHead) { headWatch = new ResizeObserver(() => options.onHead(lead.parentElement.offsetHeight + 12)); headWatch.observe(lead.parentElement); }
        },
        // Marketing has no theme to choose: a design's looks are its own variants (docs/architecture/marketing-suite.md).
        ...(isMarketing(s) ? {} : { tools: (element) => {
          const button = document.createElement('button');
          element.append(button);
          theme = themeMenu(s, { button, editor: () => editor, editTheme: options.editTheme });
        } }), menu },
        document: clone(s.definition),
        // What is drawn while no theme is chosen: the one its documents get (v1/documents/template-theme.ts).
        theme: (arrayValue(s.catalog?.themes).find((entry) => firstText(entry.id, entry.theme_id) === s.defaultThemeId) || arrayValue(s.catalog?.themes)[0])?.definition || null,
        defaultThemeId: s.defaultThemeId,
        themeContext: { branding: objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding) },
        profile: designer ? 'designer' : 'document',
        // Templates are document definitions, so start on the word-processor surface; a printed piece is designed.
        mode: isMarketing(s) ? 'visual' : 'doc',
        // A phone has no room for Preview (GP-686): Doc and Visual, or Doc alone without the designer.
        allowedModes: isPhone() ? (designer ? ['doc', 'visual'] : ['doc']) : designer ? ['doc', 'visual', 'preview'] : ['doc', 'preview'],
        // The menu's agent items go to the agent beside the document; without one there are none.
        agentEnabled: !!options.agent && s.can('documents.agent'),
        editPolicy: { features: {
          widget_insert: [...platform, ...mine].map((widget) => firstText(widget.id, widget.widget_id)).filter(Boolean),
          ...(s.can('documents.advanced_definition_editing') ? {} : { bind_edit: false })
        } },
        catalog: { ...s.catalog, widgets: [...mine, ...platform] },
        capabilities: objectValue(s.catalog?.capabilities),
        ...(samples ? { samplePreviews: samples } : { resolveScope: sampleScope() }),
        ...(samples && options.panel !== false ? { settingsTray: trayHost() } : {}),
        ...(isMarketing(s) ? { pickPicture: (path) => void changePicture(path) } : {}),
        collaboration: { actor: editorActor() },
        documentActions: { versions: () => openVersionHistory(s), ...(options.agent ? { agent: ({ task } = {}) => options.agent.ask(cleanText(task)) } : {}) },
        onDictate: () => transcribeDocumentDictation(s.orgId, s.template.name),
        media: {
          pick: () => pickDocumentMedia({ organizationId: s.orgId, ownerType: 'document_template', ownerId: s.templateId }),
          url(mediaRef, variant){
            const ref = typeof mediaRef === 'string' ? { media_id: mediaRef } : objectValue(mediaRef);
            if (ref.url) return ref.url;
            return window.PlatformAPI?.media?.fileUrl ? window.PlatformAPI.media.fileUrl(s.orgId, firstText(ref.media_id, ref.id), variant || ref.variant || 'original') : '';
          }
        },
        // Opening a template, or drawing a change from elsewhere, is not an edit of this page.
        onChange: (doc) => settle(doc)
      });
      removeEditor = s.addEditor(editor, () => settle());
      baseline = JSON.stringify(editor.getDocument());
      theme?.draw();
      if (options.at) reopen(options.at);
      if (wanted) { const next = wanted; wanted = null; focus(next); }
    }
    /** A marketing design's own photo, kept as its field's default: what it shows until a piece has its own. */
    async function changePicture(path){
      const row = s.paramRows.find((entry) => cleanText(entry.key) === path.slice('params.'.length));
      const media = row && await pickDocumentMedia({ organizationId: s.orgId, ownerType: 'document_template', ownerId: s.templateId }).catch((error) => { showToast(studioTitle(), errorMessage(error, ''), false); return null; });
      if (!media || destroyed) return;
      row.extra = { ...objectValue(row.extra), default: { media_id: firstText(media.media_id, media.id) } };
      s.touch(); s.emit('fields');
    }
    const off = s.subscribe((reason) => {
      if (!editor) return;
      if (reason === 'fields') samples?.changed();
      if (reason === 'remote') void follow();
    });
    let following = 0;
    /** The template was changed elsewhere (the assistant, another page): new items are drawn before it shows. */
    async function follow(){
      const mark = ++following;
      const definition = clone(s.definition), unknown = samples && window.FMDocModel.widgetRefs(definition).some((ref) => samples.isCustom(ref.id) && !samples.definition(ref.id, ref.version));
      if (unknown) { widgets = widgetsFor(s.orgId, true); await widgets.ready; editor?.setCatalogWidgets?.([...widgets.list, ...arrayValue(s.catalog?.widgets)]); }
      try { await samples?.prefetch(definition, 4000); } catch (error) { /* drawn when it arrives */ }
      if (destroyed || !editor || mark !== following) return;
      // A theme the assistant chose: the list it was shown from has done its part.
      if (JSON.stringify(s.definition.theme_ref || null) !== JSON.stringify(editor.getDocument().theme_ref || null)) theme?.close();
      editor.setDocument(clone(s.definition), { source: 'agent' });
      theme?.draw();
      baseline = JSON.stringify(editor.getDocument());
      if (awaited) focus(awaited);
    }
    async function prepare(){
      widgets = widgetsFor(s.orgId);
      await widgets.ready;
      if (isMarketing(s)) await readMarketing(s).catch((error) => console.warn('[template-editor] marketing', error));
      // Read through `widgets`, so a widget made while this is open is known too.
      samples = samplesFor(s, { get known(){ return widgets.known; }, get list(){ return widgets.list; }, organization: widgets.organization });
      try { await samples?.prefetch(s.definition, 5000); } catch (error) { console.warn('[template-editor] samples', error); }
    }
    /** What the settings tray needs from the template: its own settings, its details, and the payments it starts with. */
    function trayHost(){
      const basics = isMarketing(s) ? [['org.name', 'Company name', 'string'], ['org.phone', 'Company phone', 'string'], ['org.website', 'Company website', 'string'], ['org.logo_url', 'Company logo', 'media']] : [['customer.name', 'Customer name', 'string'], ['project.name', 'Project name', 'string'], ['project.address', 'Project address', 'string'], ['project.photos', 'Project photos', 'list'], ['org.name', 'Company name', 'string'], ['org.logo_url', 'Company logo', 'media']];
      const plain = (key) => { const words = key.replace(/_cents$/, '').replace(/_/g, ' '); return words.charAt(0).toUpperCase() + words.slice(1); };
      return {
        hasLogo: !!cleanText(widgets.organization.logo_url),
        template: { title: lt('template_settings', 'Template settings'), render: (body, { openPage }) => mountSettings(body, s, { openPage }) },
        variables: () => ({ orgId: s.orgId, templateId: s.templateId, documentType: cleanText(s.template.document_type) }),
        fields: (doc) => [
          ...Object.entries(s.paramDefs()).map(([key, def]) => ({ path: `params.${key}`, label: firstText(objectValue(def).label, plain(key)), type: firstText(objectValue(def).type, 'string') })),
          ...Object.keys(objectValue(doc.computed)).map((key) => ({ path: `computed.${key}`, label: plain(key), type: /cents$|total|tax|deposit|amount/.test(key) ? 'currency' : 'number' })),
          ...basics.map(([path, label, type]) => ({ path, label: lt(`field_${path.replace('.', '_')}`, label), type }))
        ],
        addField(input, name){
          const type = { rows: 'list', money: 'currency', number: 'number', date: 'date', boolean: 'boolean', image: 'media', object: 'object' }[input.type] || 'string';
          const key = freeKey(s.paramRows, name);
          s.paramRows.push({ key, type, label: cleanText(input.label) || name, required: false, extra: {} });
          s.touch(); s.emit('fields');
          return `params.${key}`;
        },
        // A signature's own record on the document is what signing goes by, not the widget's settings.
        record: {
          keys(node){
            const config = objectValue(objectValue(node.props).config);
            const many = Array.isArray(config.output_keys) ? config.output_keys : cleanText(config.output_keys).split(',');
            const keys = many.map(cleanText).filter(Boolean);
            return keys.length ? keys : [firstText(config.output, config.output_key, 'sig_customer')];
          },
          read(node){
            const rows = this.keys(node).map((key) => s.outputRows.find((row) => row.key === key)).filter(Boolean);
            return { required: rows.length > 0 && rows.every((row) => row.required === true), signer: firstText(rows[0]?.extra?.signer, 'customer') };
          },
          write(node, values){
            for (const key of this.keys(node)) {
              let row = s.outputRows.find((item) => item.key === key);
              if (!row) { row = { key, type: 'signature', label: '', required: false, extra: {} }; s.outputRows.push(row); }
              if ('required' in values) row.required = values.required === true;
              if ('signer' in values) row.extra = { ...objectValue(row.extra), signer: values.signer };
            }
            s.touch(); s.emit('fields');
          }
        },
        priceBookLines: (asked) => api().widgets.priceBookLines(s.orgId, asked),
        // The price book opens over the editor at that item; the template and the full view stay as they are under it.
        ...(window.FirstMatePricebook?.open ? { editPriceBookRule: (line, done) => (window.FirstMatePricebook.configure?.({ currentOrganizationId: () => s.orgId }), window.FirstMatePricebook).open({
          itemId: line.item_id, quantityRule: true, title: lt('price_book', 'Price book'), subtitle: line.name,
          onClose: () => void window.FirstMatePricebook.flush().then(done)
        }) } : {}),
        sections(part, { node, about, heading }){
          const inputs = objectValue(objectValue(node.props).inputs);
          const pays = about.ref?.id === 'doc.payment_schedule' || Object.entries(objectValue(about.inputs)).some(([key, input]) => cleanText(objectValue(inputs[key] || input.source).path) === 'params.payment_schedule');
          if (!pays) return;
          const box = document.createElement('div');
          part.append(heading(lt('tray_default_payments', 'Default payments'), '', lt('tray_default_payments_note', 'A new document starts with these. They can be changed on each one.')), box);
          mountDefaultPayments(box, s);
        }
      };
    }
    s.ready.then(prepare).then(() => { if (destroyed) return; try { mount(); } catch (error) { console.warn('FMDocEditor mount failed', error); host.innerHTML = failedHtml(errorMessage(error, '')); } },
      () => { if (!destroyed) host.innerHTML = failedHtml(s.error); });
    /** What the assistant points at: one item (its settings or its full view), the template's settings, or the document alone. */
    function focus({ view, node, sample, count, theme: themed } = {}){
      if (!editor) { wanted = { view, node, sample, count, theme: themed }; return; }
      // "Show me this in Triangles": drawn in it, with the list open to use it or go back.
      if (cleanText(themed)) { theme?.open(themed === 'default' ? '' : cleanText(themed)); return; }
      theme?.close();
      const tray = editor.tray?.();
      if (!tray) return;
      const item = cleanText(node) ? window.FMDocModel.findNode(editor.getDocument(), cleanText(node))?.node : null;
      // About an item the assistant just added: it is pointed at once the change is here.
      awaited = cleanText(node) && !item ? { view, node, sample, count } : null;
      if (awaited) return;
      if (item && samples && (cleanText(sample) || count > 0)) samples.point(item, { sample: cleanText(sample), count: Number(count) || 0 });
      if (item) {
        tray.showNode(cleanText(node));
        editor.reveal(cleanText(node));
        if (view === 'full') tray.openFull(cleanText(node)); else tray.closeFull();
      } else if (view === 'template_settings') { tray.closeFull(); if (tray.subject()?.kind !== 'template' || !tray.isOpen()) tray.showTemplate(); }
      else if (view === 'document') { tray.closeFull(); tray.close(); }
    }
    /** Where someone is in the document, to come back to after something else (the theme editor). */
    function place(){
      if (!editor) return null;
      const canvas = host.querySelector('.fmde-canvas');
      return { mode: editor.getMode(), top: canvas?.scrollTop || 0, left: canvas?.scrollLeft || 0 };
    }
    function reopen(at){
      if (editor.getMode() !== at.mode) editor.setMode(at.mode);
      const canvas = host.querySelector('.fmde-canvas');
      const go = () => { if (canvas) { canvas.scrollTop = at.top; canvas.scrollLeft = at.left; } };
      // Its pages are only as long as that once they are laid out.
      editor.prepareExplicitScroll(); go();
      const stop = editor.on('render', () => { go(); if (!canvas || Math.abs(canvas.scrollTop - at.top) < 2) stop?.(); });
      setTimeout(() => stop?.(), 3000);
    }
    /** What is on screen beside the document, for the assistant that is asked about it. */
    function showing(){
      const tray = editor?.tray?.(), subject = tray?.isOpen() ? tray.subject() : null;
      const full = tray?.fullView() || '', item = full || (subject?.kind === 'node' ? subject.id : '');
      const themed = theme?.showing();
      return { ...(item ? { template_item: item } : {}), ...(themed ? { theme_shown: themed.name } : {}), template_view: full ? 'full' : subject?.kind === 'template' ? 'template_settings' : subject ? 'settings' : 'document' };
    }
    return {
      store: s, ready: s.ready, focus, showing, place,
      get editor(){ return editor; },
      destroy(){
        destroyed = true; off(); theme?.destroy();
        // The document as it was being typed stays with the store, which saves it.
        try { editor?.destroy?.(); if (editor) settle(); } catch (e) {}
        try { removeEditor?.(); } catch (e) {}
        headWatch?.disconnect();
        header?.destroy();
        if (titleSlot) { titleSlot.remove(); options.title.classList.remove('fmte-titled'); }
        root.innerHTML = '';
        if (owns) s.release();
      }
    };
  }

  function discard(s){
    const modal = openModal(`<h2>${esc(lt('template_editor_discard_title', 'Discard this draft?'))}</h2><p class="fmdx-data-hint" style="font-size:12.5px">${esc(lt('template_editor_discard_body', 'Everything changed since the last published version is thrown away. This cannot be undone.'))}</p><div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px"><button type="button" class="fmte-btn" data-no>${esc(lt('template_editor_discard_keep', 'Keep it'))}</button><button type="button" class="fmte-btn primary" data-yes>${esc(lt('template_editor_discard_yes', 'Discard draft'))}</button></div>`);
    modal.el.querySelector('[data-no]').addEventListener('click', modal.close);
    modal.el.querySelector('[data-yes]').addEventListener('click', async (event) => {
      event.currentTarget.disabled = true;
      try { await s.discard(); } catch (error) { showToast(studioTitle(), errorMessage(error, ''), false); }
      modal.close();
    });
  }

  // ------------------------------------------------------------------- settings alone
  /** The template's own settings without the document, for a conversation about them. */
  function mountPanel(root, options = {}){
    styles();
    const s = options.store || store(options.orgId, options.templateId);
    const owns = !options.store;
    let destroyed = false, cleanup = null;
    root.innerHTML = `<div class="fmte${options.padded ? ' is-padded' : ''}"><div data-fmte-head></div><div class="fmte-panel" data-fmte-panel>${loadingHtml()}</div></div>`;
    const card = root.querySelector('[data-fmte-panel]');
    const header = mountHeader(root.querySelector('[data-fmte-head]'), s);
    const show = (page) => {
      cleanup?.();
      card.innerHTML = '';
      const pane = document.createElement('div');
      pane.className = page ? 'fmte-pane' : 'fmte-pane fmde-tray-body';
      if (page) {
        const back = document.createElement('button');
        back.type = 'button'; back.className = 'fmte-btn fmte-back'; back.innerHTML = `<i class="fas fa-arrow-left"></i>${esc(lt('template_settings', 'Template settings'))}`;
        back.addEventListener('click', () => show());
        card.append(back);
      }
      card.append(pane);
      cleanup = page ? page.render(pane) : mountSettings(pane, s, { openPage: show });
    };
    s.ready.then(() => { if (!destroyed) { window.FMDocWidgetTray?.styles(); show(); } }, () => { if (!destroyed) card.innerHTML = failedHtml(s.error); });
    return {
      store: s, ready: s.ready, focus(){},
      destroy(){ destroyed = true; cleanup?.(); header.destroy(); root.innerHTML = ''; if (owns) s.release(); }
    };
  }

  window.FirstMateTemplateEditor = {
    store, mountEditor, mountPanel, mountHeader, styles, forgetCatalog: (orgId) => { CATALOGS.delete(orgId); },
    // Shared with the rest of the Template Studio (studio.js).
    blankDefinition, openModal, pickDocumentMedia, transcribeDocumentDictation, editorActor, sampleScope, mountAssetTagField
  };
})();
