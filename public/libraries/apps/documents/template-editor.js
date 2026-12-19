/* public/libraries/apps/documents/template-editor.js
 * A document template being edited (docs/architecture/document-templates.md): the document in the document editor's
 * open layout (FMDocEditor `shell: 'open'`) and its panel (Setup, Data & behavior, Agent) beside it. The same pieces
 * are the Template Studio's template page and the assistant's template widgets (platform-widgets/template-widgets.js).
 *
 *   FirstMateTemplateEditor.store(orgId, templateId)   one per template and page, counted; release() when done
 *   .mountEditor(root, { orgId, templateId, panel, tabs, tab, start })  the document, with its panel unless panel:false
 *   .mountPanel(root, { orgId, templateId, tabs, tab })                 the panel's tabs alone
 *   .mountHeader(root, store, { start })                                name, save state, Save draft, Publish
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
  const studioTitle = () => globalThis.PlatformLanguage?.text("documents","studio_title","Template Studio") ?? "Template Studio";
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

  // ------------------------------------------------------- sample data kit
  // Realistic stand-in entities so designers preview bindings the way a real
  // issued document will resolve them (contract §5: sample-data panel).
  const SAMPLE_PROJECT = { id: 'proj_sample', name: 'Jordan Residence Re-roof', customer_name: 'Jordan Customer', address: '123 Main Street, Springfield', status: 'sold' };
  const SAMPLE_CUSTOMER = { id: 'cust_sample', name: 'Jordan Customer', first_name: 'Jordan', last_name: 'Customer', email: 'jordan@example.com', phone: '(555) 010-1234' };
  const SAMPLE_SCOPE_ITEMS = [
    { id: 'li_1', name: 'Tear-off & disposal', description: (globalThis.PlatformLanguage?.text("documents","m_dff268d8985ff8","Remove existing roofing to the deck") ?? "Remove existing roofing to the deck"), quantity: 24, unit: 'sq', unit_price_cents: 9500, amount_cents: 228000, included: false, optional: false, selected: true, depth: 0 },
    { id: 'li_2', name: 'Architectural shingles', description: (globalThis.PlatformLanguage?.text("documents","m_436965508556bc","GAF Timberline HDZ, weathered wood") ?? "GAF Timberline HDZ, weathered wood"), quantity: 24, unit: 'sq', unit_price_cents: 32500, amount_cents: 780000, included: false, optional: false, selected: true, depth: 0 },
    { id: 'li_3', name: 'Ice & water shield', description: (globalThis.PlatformLanguage?.text("documents","m_01cc25c626b9d1","Eaves and valleys") ?? "Eaves and valleys"), quantity: 1, unit: 'ea', unit_price_cents: 0, amount_cents: 0, included: true, optional: false, selected: true, depth: 1 },
    { id: 'li_4', name: 'Ridge vent upgrade', description: '', quantity: 1, unit: 'ea', unit_price_cents: 45000, amount_cents: 45000, included: false, optional: true, selected: true, depth: 0 }
  ];

  function sampleParamsForDefs(defs){
    const out = {};
    Object.entries(objectValue(defs)).forEach(([key, rawDef]) => {
      const def = objectValue(rawDef);
      const type = cleanText(def.type).toLowerCase();
      if (def.default !== undefined) { out[key] = clone(def.default); return; }
      if (key === 'scope_items' || type === 'pricebook_line' || (type === 'list' && cleanText(objectValue(def.items).type).toLowerCase() === 'pricebook_line')) {
        out[key] = clone(SAMPLE_SCOPE_ITEMS);
        return;
      }
      switch (type) {
        case 'currency': out[key] = 1053000; break;
        case 'number': out[key] = 24; break;
        case 'percent': out[key] = 7.5; break;
        case 'boolean': out[key] = true; break;
        case 'date': out[key] = new Date().toISOString().slice(0, 10); break;
        case 'datetime': out[key] = new Date().toISOString(); break;
        case 'email': out[key] = 'jordan@example.com'; break;
        case 'phone': out[key] = '(555) 010-1234'; break;
        case 'address': out[key] = { line1: '123 Main Street', city: 'Springfield', state: 'OH', postal_code: '45501' }; break;
        case 'entity': out[key] = cleanText(def.entity).toLowerCase() === 'project' ? clone(SAMPLE_PROJECT) : clone(SAMPLE_CUSTOMER); break;
        case 'measurements': out[key] = { totalSquares: 24, ridgeLf: 86, valleyLf: 42, eaveLf: 130 }; break;
        case 'payment_schedule': out[key] = [
          { label: (globalThis.PlatformLanguage?.text("documents","m_894309a0cbf8a4","Deposit") ?? "Deposit"), amount_cents: 250000, due: 'on_acceptance' },
          { label: (globalThis.PlatformLanguage?.text("documents","m_4c3d3abe22cc64","Balance") ?? "Balance"), amount_cents: 803000, due: 'on_completion' }
        ]; break;
        case 'media': out[key] = null; break;
        case 'list': case 'multi_select': out[key] = []; break;
        case 'object': out[key] = {}; break;
        case 'text': out[key] = 'Sample paragraph text so bound copy previews realistically.'; break;
        default: out[key] = 'Sample text'; break;
      }
    });
    return out;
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

  function sampleScope(params){
    return {
      params: objectValue(params),
      outputs: {},
      project: clone(SAMPLE_PROJECT),
      customer: clone(SAMPLE_CUSTOMER),
      org: { id: cleanText(window.__APP?.userOrgId), name: firstText(window.__APP?.orgName, window.Portal?.cfg?.orgName, 'Your Company') }
    };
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
   *  definition was replaced), sample (the sample data), status (saving, saved, published). */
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
      paramRows: [], outputRows: [], editPolicy: null, sampleParams: null,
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
      /** The type's own params with the template's over them: what the sample data is made from. */
      paramDefs(){
        const type = arrayValue(s.catalog?.types).find((entry) => firstText(entry.id, entry.type) === cleanText(s.template.document_type)) || {};
        return { ...objectValue(type.param_schema), ...defsFromSchemaRows(s.paramRows) };
      },
      scope(){ const scope = sampleScope(s.sampleParams); scope.org.id = orgId; return scope; },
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
      s.sampleParams = { ...sampleParamsForDefs(s.paramDefs()), ...objectValue(s.sampleParams) };
    }
    function take(result){
      takeRow(result?.template);
      s.hasDraft = !!result?.has_draft;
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

  // ------------------------------------------------------------------ panels
  /** The Setup tab: tags, params, departments, payment schedule, outputs, edit policy, sample data. */
  function mountSetup(side, state){
    let destroyed = false;
    const TEMPLATE_SCHEDULE_DUE_OPTIONS = [
      { value: 'on_signature', label: (globalThis.PlatformLanguage?.text("documents","m_59188fee8a4092","On signature") ?? "On signature") },
      { value: 'project_completion', label: (globalThis.PlatformLanguage?.text("documents","m_840d3d973229d1","On completion") ?? "On completion") },
      { value: 'on_invoice', label: (globalThis.PlatformLanguage?.text("documents","m_7e182460eb9a7a","When invoiced") ?? "When invoiced") },
      { value: 'on_date', label: (globalThis.PlatformLanguage?.text("documents","m_b05e5c3ce8a9f2","Specific date") ?? "Specific date") }
    ];

    function templateScheduleParamRow(){
      return state.paramRows.find((row) => cleanText(row.key) === 'payment_schedule' || cleanText(row.type) === 'payment_schedule') || null;
    }

    function normalizedTemplateScheduleDefaults(){
      const row = templateScheduleParamRow();
      return arrayValue(objectValue(row?.extra).default).map((entry, index) => {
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

    function setTemplateScheduleDefaults(rows){
      let param = templateScheduleParamRow();
      if (!param) {
        param = { key: 'payment_schedule', type: 'payment_schedule', label: (globalThis.PlatformLanguage?.text("documents","m_efee8a08306ce6","Payment schedule") ?? "Payment schedule"), required: true, extra: {} };
        state.paramRows.push(param);
      }
      param.key = 'payment_schedule';
      param.type = 'payment_schedule';
      param.extra = { ...objectValue(param.extra), default: clone(rows) };
      state.sampleParams = { ...objectValue(state.sampleParams), payment_schedule: clone(rows) };
      state.touch();
    }

    function templateScheduleDefaultsHtml(){
      const param = templateScheduleParamRow();
      const rows = normalizedTemplateScheduleDefaults();
      const percentTotal = rows.reduce((sum, row) => sum + Number(row.percent || 0), 0);
      return `
        <p class="fmdx-section-label">${(globalThis.PlatformLanguage?.htmlText("documents","m_99e59c09f40339","Payment schedule defaults") ?? "Payment schedule defaults")}</p>
        <p class="fmdx-data-hint">${(globalThis.PlatformLanguage?.htmlText("documents","m_09f013bfbb44c0","These percentage milestones are copied into every document created from this template and resolved against that document's contract total.") ?? "These percentage milestones are copied into every document created from this template and resolved against that document's contract total.")}</p>
        <div class="fmdx-rich-card" data-template-schedule>
          ${String(rows.length ? `<div class="fmdx-sched-rows">
            ${rows.map((row, index) => `<div class="fmdx-sched-row" data-template-schedule-row="${index}">
              <input type="text" data-template-schedule-label value="${esc(row.label)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("documents","m_35f2a632435630","Milestone") ?? "Milestone")}">
              <span style="display:flex;align-items:center;gap:4px"><input type="number" data-template-schedule-percent min="0" max="100" step="0.5" value="${esc(row.percent)}"><b>%</b></span>
              <select data-template-schedule-due>${TEMPLATE_SCHEDULE_DUE_OPTIONS.map((option) => `<option value="${esc(option.value)}" ${row.due_rule === option.value ? 'selected' : ''}>${esc(option.label)}</option>`).join('')}</select>
              <button type="button" class="fmdx-icon-btn" data-template-schedule-remove title="${(globalThis.PlatformLanguage?.htmlText("documents","m_f643f568915438","Remove") ?? "Remove")}"><i class="fas fa-trash"></i></button>
            </div>`).join('')}
          </div>
          <p class="fmdx-data-hint" style="${Math.abs(percentTotal - 100) > 0.001 ? 'color:#b42318' : ''}">${((v2,v3) => globalThis.PlatformLanguage?.htmlText("documents","m_5fefe65ff8c93c",`${v2}% scheduled${v3}`,{v2,v3}) ?? `${v2}% scheduled${v3}`)(percentTotal,Math.abs(percentTotal - 100) > 0.001 ? ' — percentages should total 100%' : ' — ready')}</p>`
          : `<p class="fmdx-data-hint">${param ? 'No default schedule is defined, so new documents receive an empty schedule.' : 'This template has no payment schedule param yet.'}</p>`)}
          <div class="fmdx-rich-actions">
            <button type="button" class="fmdx-btn ghost tiny" data-template-schedule-add><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_00a6dac3bb30c9"," Add milestone") ?? " Add milestone")}</button>
            <button type="button" class="fmdx-btn ghost tiny" data-template-schedule-preset><i class="fas fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_e718d425696681"," 30% deposit / 70% completion") ?? " 30% deposit / 70% completion")}</button>
          </div>
        </div>`;
    }

    function bindTemplateScheduleDefaults(side){
      const rows = normalizedTemplateScheduleDefaults();
      side.querySelectorAll('[data-template-schedule-row]').forEach((rowEl) => {
        const index = Number(rowEl.dataset.templateScheduleRow);
        const commit = () => { setTemplateScheduleDefaults(rows); renderSchemaPanel(); };
        rowEl.querySelector('[data-template-schedule-label]')?.addEventListener('change', (event) => {
          rows[index].label = cleanText(event.target.value) || rows[index].label;
          rows[index].payment_kind = /deposit/i.test(rows[index].label) ? 'deposit' : (/final|balance/i.test(rows[index].label) ? 'final' : 'progress');
          commit();
        });
        rowEl.querySelector('[data-template-schedule-percent]')?.addEventListener('change', (event) => { rows[index].percent = Math.max(0, Number(event.target.value) || 0); commit(); });
        rowEl.querySelector('[data-template-schedule-due]')?.addEventListener('change', (event) => { rows[index].due_rule = cleanText(event.target.value); commit(); });
        rowEl.querySelector('[data-template-schedule-remove]')?.addEventListener('click', () => { rows.splice(index, 1); commit(); });
      });
      side.querySelector('[data-template-schedule-add]')?.addEventListener('click', () => {
        rows.push({ id: `template_schedule_${rows.length + 1}`, label: rows.length ? 'Payment' : 'Deposit', kind: 'percent', percent: 0, payment_kind: rows.length ? 'progress' : 'deposit', due_rule: rows.length ? 'project_completion' : 'on_signature' });
        setTemplateScheduleDefaults(rows);
        renderSchemaPanel();
      });
      side.querySelector('[data-template-schedule-preset]')?.addEventListener('click', () => {
        setTemplateScheduleDefaults([
          { id: 'deposit', label: (globalThis.PlatformLanguage?.text("documents","m_894309a0cbf8a4","Deposit") ?? "Deposit"), kind: 'percent', percent: 30, payment_kind: 'deposit', due_rule: 'on_signature' },
          { id: 'final', label: (globalThis.PlatformLanguage?.text("documents","m_eb3b751277fbeb","Final payment") ?? "Final payment"), kind: 'percent', percent: 70, payment_kind: 'final', due_rule: 'project_completion' }
        ]);
        renderSchemaPanel();
      });
    }
    function schemaTableHtml(rows, kind){
      const types = kind === 'outputs' ? OUTPUT_TYPES() : PARAM_TYPES();
      const typeDisabled = (type) => (type === 'signature' && !state.can('documents.esign')) || ((type === 'payment' || type === 'payment_schedule') && !state.can('documents.payments'));
      return `
        <table class="fmdx-schema-table">
          <thead><tr><th>${(globalThis.PlatformLanguage?.htmlText("documents","m_76608e0c91e510","Key") ?? "Key")}</th><th>${(globalThis.PlatformLanguage?.htmlText("documents","m_2e88df13ca7101","Type") ?? "Type")}</th><th>${(globalThis.PlatformLanguage?.htmlText("documents","m_9fd79f4276d659","Label") ?? "Label")}</th><th title="${(globalThis.PlatformLanguage?.htmlText("documents","m_db97f048cd99aa","Required") ?? "Required")}">${(globalThis.PlatformLanguage?.htmlText("documents","m_3bea324566aaf7","Req") ?? "Req")}</th><th></th></tr></thead>
          <tbody>
            ${String(rows.map((row, index) => `
              <tr data-schema-row="${index}">
                <td style="width:30%"><input type="text" data-schema-key value="${esc(row.key)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("documents","m_6d35930a509b39","key") ?? "key")}"></td>
                <td style="width:26%"><select data-schema-type>${types.map((t) => `<option value="${esc(t)}" ${row.type === t ? 'selected' : ''} ${typeDisabled(t) ? 'disabled' : ''}>${esc(t)}${typeDisabled(t) ? ' (disabled)' : ''}</option>`).join('')}</select></td>
                <td><input type="text" data-schema-label value="${esc(row.label)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("documents","m_9fd79f4276d659","Label") ?? "Label")}"></td>
                <td style="width:34px;text-align:center"><input type="checkbox" data-schema-required ${row.required ? 'checked' : ''}></td>
                <td style="width:30px"><button type="button" class="fmdx-icon-btn danger" data-schema-remove title="${(globalThis.PlatformLanguage?.htmlText("documents","m_f643f568915438","Remove") ?? "Remove")}" style="width:24px;height:24px;font-size:9px"><i class="fas fa-xmark"></i></button></td>
              </tr>`).join(''))}
            ${String(rows.length ? '' : `<tr><td colspan="5" style="text-align:center;color:#98a2b3;font-weight:850;padding:12px">${((v0) => globalThis.PlatformLanguage?.htmlText("documents","m_2916afbfb15e22",`No ${v0} defined`,{v0}) ?? `No ${v0} defined`)(kind)}</td></tr>`)}
          </tbody>
        </table>
        <button type="button" class="fmdx-btn" data-schema-add style="align-self:flex-start;min-height:30px;font-size:10.5px"><i class="fas fa-plus"></i>${((v2) => globalThis.PlatformLanguage?.htmlText("documents","m_1c6236376deabc",` Add ${v2}`,{v2}) ?? ` Add ${v2}`)(kind === 'outputs' ? 'output' : 'param')}</button>`;
    }

    function renderSchemaPanel(){
      if (destroyed) return;
      if (!state.editPolicy) state.editPolicy = normalizeEditPolicy(null);
      const policy = state.editPolicy;
      const widgets = arrayValue(state.catalog?.widgets);
      const profileOptions = (selected) => PROFILE_OPTIONS.map((p) => `<option value="${esc(p)}" ${selected === p ? 'selected' : ''}>${esc(p)}</option>`).join('');
      side.innerHTML = `
        <div class="fmdx-data-head">
          <strong><i class="fas fa-sliders"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_0dd25c7f3e2f90"," Template setup") ?? " Template setup")}</strong>
        </div>
        <div class="fmdx-data-body">
          <div data-schema-tags></div>
          <p class="fmdx-data-hint">${(globalThis.PlatformLanguage?.htmlText("documents","m_40cc89e053e04d","Params are the data a document asks for when it’s issued — they drive bound text and widgets. Outputs are what it produces: signatures, payments, form values.") ?? "Params are the data a document asks for when it’s issued — they drive bound text and widgets. Outputs are what it produces: signatures, payments, form values.")}</p>
          <p class="fmdx-section-label">${(globalThis.PlatformLanguage?.htmlText("documents","m_c1ae131a4dce26","Params") ?? "Params")}</p>
          <div data-schema-params style="display:flex;flex-direction:column;gap:8px"></div>
          ${state.departmentContext?.show_selector ? `<p class="fmdx-section-label">${esc(state.departmentContext.departments_label || 'Departments')}</p><p class="fmdx-data-hint">Choose where this template is suggested. Leave all unchecked for shared use.</p>${arrayValue(state.departmentContext.departments).map(d => `<label class="fmdx-check"><input type="checkbox" data-template-department-id="${esc(d.id)}" ${arrayValue(state.template?.department_ids).includes(d.id) ? 'checked' : ''}> ${esc(d.label)}</label>`).join('')}<label class="fmdx-check"><input type="checkbox" data-template-department-restricted ${state.template?.department_access === 'restricted' ? 'checked' : ''}> Restrict access to these ${esc((state.departmentContext.departments_label || 'departments').toLowerCase())}</label>` : ''}

          ${String(templateScheduleDefaultsHtml())}
          <p class="fmdx-section-label">${(globalThis.PlatformLanguage?.htmlText("documents","m_2fba86d9405c0d","Outputs") ?? "Outputs")}</p>
          <div data-schema-outputs style="display:flex;flex-direction:column;gap:8px"></div>

          <p class="fmdx-section-label">${(globalThis.PlatformLanguage?.htmlText("documents","m_a1006c93fe3cbe","Edit policy") ?? "Edit policy")}</p>
          <p class="fmdx-data-hint">${(globalThis.PlatformLanguage?.htmlText("documents","m_7d6bfc0f2725e2","What downstream editors may touch when a document is issued from this template. The policy travels with the template.") ?? "What downstream editors may touch when a document is issued from this template. The policy travels with the template.")}</p>
          <div class="fmdx-form-grid" style="grid-template-columns:1fr 1fr">
            <label class="fmdx-field"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_dbc7ded34a0363","Base profile") ?? "Base profile")}</span><select data-policy-base>${String(profileOptions(policy.base_profile))}</select></label>
            <label class="fmdx-field"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_97b8ded915cbaa","Max profile (unlock)") ?? "Max profile (unlock)")}</span><select data-policy-max>${String(profileOptions(policy.max_profile))}</select></label>
          </div>
          <label class="fmdx-check"><input type="checkbox" data-policy-unlock ${String(policy.unlock.allowed ? 'checked' : '')}>${(globalThis.PlatformLanguage?.htmlText("documents","m_c5050a2ff26fd7"," Allow unlocking up to the max profile") ?? " Allow unlocking up to the max profile")}</label>
          <label class="fmdx-check"><input type="checkbox" data-policy-pages ${String(policy.features.page_manage ? 'checked' : '')}>${(globalThis.PlatformLanguage?.htmlText("documents","m_f88ecce01514b2"," Allow adding / removing pages") ?? " Allow adding / removing pages")}</label>
          <div>
            <p class="fmdx-data-hint" style="margin-bottom:6px">${(globalThis.PlatformLanguage?.htmlText("documents","m_e87692862927f0","Insertable widgets (none checked = all allowed):") ?? "Insertable widgets (none checked = all allowed):")}</p>
            <div style="display:flex;flex-direction:column;gap:4px;max-height:150px;overflow:auto;border:1px solid #eef0f6;border-radius:10px;padding:8px">
              ${String(widgets.length ? widgets.map((widget) => {
                const id = firstText(widget.id, widget.widget_id);
                return `<label class="fmdx-check" style="min-height:0"><input type="checkbox" data-policy-widget="${esc(id)}" ${policy.features.widget_insert.includes(id) ? 'checked' : ''}> ${esc(firstText(widget.title, id))}</label>`;
              }).join('') : `<span class="fmdx-data-hint">${(globalThis.PlatformLanguage?.htmlText("documents","m_be16c4e5e5045b","Widget catalog unavailable.") ?? "Widget catalog unavailable.")}</span>`)}
            </div>
          </div>

          <p class="fmdx-section-label">${(globalThis.PlatformLanguage?.htmlText("documents","m_456f2a38f6360b","Sample data") ?? "Sample data")}</p>
          <p class="fmdx-data-hint">${(globalThis.PlatformLanguage?.htmlText("documents","m_36ffd77f66c8b6","Feeds the canvas’ binding previews (") ?? "Feeds the canvas’ binding previews (")}<code>${(globalThis.PlatformLanguage?.htmlText("documents","m_5cf416ec8739f9","params.*") ?? "params.*")}</code>, <code>${(globalThis.PlatformLanguage?.htmlText("documents","m_f9efec060a8721","customer.*") ?? "customer.*")}</code>${(globalThis.PlatformLanguage?.htmlText("documents","m_46cf5e3f679f8c",") so the design reads like a real issued document.") ?? ") so the design reads like a real issued document.")}</p>
          <textarea data-sample-json spellcheck="false" style="width:100%;min-height:140px;border:1px solid #d4d9e6;border-radius:10px;padding:9px 11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;font-weight:600;line-height:1.5;color:#111827;background:#fbfcfe">${String(esc(JSON.stringify(objectValue(state.sampleParams), null, 2)))}</textarea>
          <div style="display:flex;gap:7px;flex-wrap:wrap">
            <button type="button" class="fmdx-btn" data-sample-regen style="min-height:30px;font-size:10.5px"><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_8f6f92ef00448a"," Regenerate from schema") ?? " Regenerate from schema")}</button>
            <button type="button" class="fmdx-btn" data-sample-apply style="min-height:30px;font-size:10.5px"><i class="fas fa-eye"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_d8c6b198f1978f"," Apply to preview") ?? " Apply to preview")}</button>
          </div>
        </div>
        <div class="fmdx-data-foot">
          <button type="button" class="fmdx-btn primary" data-schema-apply><i class="fas fa-check"></i>${(globalThis.PlatformLanguage?.htmlText("documents","m_068dadf3cb9dc7"," Apply to draft") ?? " Apply to draft")}</button>
        </div>`;
      mountAssetTagField(side.querySelector('[data-schema-tags]'), state.orgId, state.template, 'templates');
      side.querySelector('[data-schema-apply]')?.addEventListener('click', () => {
        state.touch();
        showToast((globalThis.PlatformLanguage?.text("documents","studio_title","Template Studio") ?? "Template Studio"), (globalThis.PlatformLanguage?.text("documents","m_7e6c5a0aac03f9","Schema and policy staged. Save the draft to persist them.") ?? "Schema and policy staged. Save the draft to persist them."), true);
      });
      // Edit-policy wiring — mutate state.editPolicy live; written into the
      // definition by currentTemplateDefinition() on save/publish.
      const markPolicyDirty = () => { state.touch(); };
      side.querySelector('[data-policy-base]')?.addEventListener('change', (e) => { state.editPolicy.base_profile = e.target.value; markPolicyDirty(); });
      side.querySelectorAll('[data-template-department-id], [data-template-department-restricted]').forEach(input => input.addEventListener('change', () => {
        state.template.department_ids = [...side.querySelectorAll('[data-template-department-id]:checked')].map(el => el.dataset.templateDepartmentId);
        state.template.department_access = side.querySelector('[data-template-department-restricted]')?.checked ? 'restricted' : 'shared';
        markPolicyDirty();
      }));
      side.querySelector('[data-policy-max]')?.addEventListener('change', (e) => { state.editPolicy.max_profile = e.target.value; markPolicyDirty(); });
      side.querySelector('[data-policy-unlock]')?.addEventListener('change', (e) => { state.editPolicy.unlock.allowed = e.target.checked; markPolicyDirty(); });
      side.querySelector('[data-policy-pages]')?.addEventListener('change', (e) => { state.editPolicy.features.page_manage = e.target.checked; markPolicyDirty(); });
      side.querySelectorAll('[data-policy-widget]').forEach((input) => input.addEventListener('change', () => {
        state.editPolicy.features.widget_insert = [...side.querySelectorAll('[data-policy-widget]')]
          .filter((el) => el.checked)
          .map((el) => el.dataset.policyWidget);
        markPolicyDirty();
      }));
      // Sample-data wiring.
      side.querySelector('[data-sample-regen]')?.addEventListener('click', () => {
        state.sampleParams = sampleParamsForDefs(state.paramDefs());
        const textarea = side.querySelector('[data-sample-json]');
        if (textarea) textarea.value = JSON.stringify(state.sampleParams, null, 2);
      });
      side.querySelector('[data-sample-apply]')?.addEventListener('click', () => {
        const textarea = side.querySelector('[data-sample-json]');
        try {
          state.sampleParams = objectValue(JSON.parse(textarea?.value || '{}'));
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("documents","studio_title","Template Studio") ?? "Template Studio"), (globalThis.PlatformLanguage?.text("documents","m_0bb82cab8bc2af","Sample data is not valid JSON.") ?? "Sample data is not valid JSON."), false);
          return;
        }
        state.emit('sample');
        showToast((globalThis.PlatformLanguage?.text("documents","studio_title","Template Studio") ?? "Template Studio"), (globalThis.PlatformLanguage?.text("documents","m_0c14de7824f7ed","Preview refreshed with your sample data.") ?? "Preview refreshed with your sample data."), true);
      });
      mountSchemaTable(side.querySelector('[data-schema-params]'), state.paramRows, 'params');
      mountSchemaTable(side.querySelector('[data-schema-outputs]'), state.outputRows, 'outputs');
      bindTemplateScheduleDefaults(side);
    }

    function mountSchemaTable(holder, rows, kind){
      if (!holder) return;
      function draw(){
        holder.innerHTML = schemaTableHtml(rows, kind);
        holder.querySelectorAll('[data-schema-row]').forEach((tr) => {
          const index = Number(tr.dataset.schemaRow);
          tr.querySelector('[data-schema-key]')?.addEventListener('change', (e) => { rows[index].key = e.target.value; });
          tr.querySelector('[data-schema-type]')?.addEventListener('change', (e) => {
            rows[index].type = e.target.value;
            if (kind === 'params') renderSchemaPanel();
          });
          tr.querySelector('[data-schema-label]')?.addEventListener('change', (e) => { rows[index].label = e.target.value; });
          tr.querySelector('[data-schema-required]')?.addEventListener('change', (e) => { rows[index].required = e.target.checked; });
          tr.querySelector('[data-schema-remove]')?.addEventListener('click', () => { rows.splice(index, 1); draw(); });
        });
        holder.querySelector('[data-schema-add]')?.addEventListener('click', () => {
          const outputDefault = state.can('documents.esign') ? 'signature' : state.can('documents.payments') ? 'payment' : 'value';
          rows.push({ key: '', type: kind === 'outputs' ? outputDefault : 'string', label: '', required: false, extra: {} });
          draw();
        });
      }
      draw();
    }
    renderSchemaPanel();
    const off = state.subscribe((reason) => {
      if (reason !== 'remote' || destroyed) return;
      // Someone is typing here: their field stays; it is drawn again when they leave it.
      const active = document.activeElement;
      if (active && side.contains(active) && active.matches('input:not([type=checkbox]),select,textarea')) active.addEventListener('blur', () => setTimeout(renderSchemaPanel, 0), { once: true });
      else renderSchemaPanel();
    });
    return () => { destroyed = true; off(); };
  }

  /** The Data & behavior tab: the template's program (program-panel.js). */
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

  /** The Agent tab: the design copilot over this template (the workspace's own agent is beside it). */
  function mountTemplateAgent(host, state, brief){
    if (!window.FMDocAgentPanel?.create) {
      host.innerHTML = `<div class="fmdx-state" style="margin:14px"><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_85a6a9fb425b48","The design copilot library is not loaded.") ?? "The design copilot library is not loaded.")}</span></div>`;
      return null;
    }
    return window.FMDocAgentPanel.create(host, {
      orgId: state.orgId,
      subjectId: firstText(state.template?.id),
      title: (globalThis.PlatformLanguage?.text("documents","m_e787439f610290","Design copilot") ?? "Design copilot"),
      initialMessage: firstText(brief),
      placeholder: (globalThis.PlatformLanguage?.text("documents","m_f40a4b677e19ea","Describe the design change…") ?? "Describe the design change…"),
      welcome: 'Tell me what this template should look like — layout, copy, params — and I’ll edit the canvas in real time.',
      suggestions: [
        'Add a signature block on the last page',
        'Tighten the cover page copy and make the headline bolder',
        'Add a deposit_cents param and bind it under the total'
      ],
      getInput: () => ({
        mode: 'template',
        subject: {
          id: firstText(state.template?.id),
          name: firstText(state.template?.name),
          document_type: cleanText(state.template?.document_type) || 'generic',
          current_version: Number(state.template?.current_version || 0)
        },
        definition: objectValue(state.current())
      }),
      onAction: (action) => {
        if (cleanText(objectValue(action).type) !== 'document.set_definition') return;
        const doc = clone(objectValue(objectValue(action).document));
        if (!arrayValue(doc.pages).length && !doc.root) return;
        state.replace(doc);
      }
    });
  }

  const TAB_IDS = ['setup', 'data', 'agent'];
  /** The panel's tabs by the names widgets and the assistant use; the editor calls Data & behavior "program". */
  function panelTabs(state, names, brief){
    const all = [
      { id: 'setup', label: (globalThis.PlatformLanguage?.text("documents","m_b06faf127e1505","Setup") ?? "Setup"), mount: (host) => mountSetup(host, state) },
      { id: 'data', label: (globalThis.PlatformLanguage?.text("documents","m_f8e3874860785b","Data & behavior") ?? "Data & behavior"), mount: (host) => mountProgram(host, state) },
      ...(state.can('documents.agent') ? [{ id: 'agent', label: (globalThis.PlatformLanguage?.text("documents","m_b8071e017821d8","Agent") ?? "Agent"), mount: (host) => { const handle = mountTemplateAgent(host, state, brief?.()); return () => { try { handle?.destroy?.(); } catch (e) {} }; } }] : [])
    ];
    const wanted = arrayValue(names).map(cleanText).filter((name) => TAB_IDS.includes(name));
    const shown = wanted.length ? all.filter((tab) => wanted.includes(tab.id)) : all;
    return shown.length ? shown : all;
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
          showToast((globalThis.PlatformLanguage?.text("documents","studio_title","Template Studio") ?? "Template Studio"), errorMessage(error, 'Could not restore that version.'), false);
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
.fmte-headwrap{container:fmte-head/inline-size;min-width:0;width:100%}
.fmte-head{display:flex;align-items:center;gap:8px;min-width:0;min-height:44px}
.fmte-start{display:flex;align-items:center;gap:8px;flex:none;min-width:0}
.fmte-start:empty{display:none}
.fmte-name{flex:0 1 auto;width:auto;field-sizing:content;min-width:60px;max-width:280px;font:inherit;font-size:15px;font-weight:750;line-height:1.25;color:var(--fm-text,#101828);border:1px solid transparent;border-radius:9px;padding:6px 8px;background:transparent;text-overflow:ellipsis}
.fmte-name:hover,.fmte-name:focus{border-color:var(--fm-border,#d0d5dd);background:var(--fm-surface,#fff);outline:none}
.fmte-status{flex:0 0 auto;max-width:100%;min-width:0;display:inline-flex;align-items:center;gap:6px;font-size:11.5px;font-weight:600;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden}
.fmte-status .t{overflow:hidden;text-overflow:ellipsis}.fmte-status .s{display:none}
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
@container fmte-head (max-width:520px){.fmte-status [data-long]{display:none}.fmte-status .s{display:inline}.fmte-btn[data-tpl-save] span{display:none}.fmte-btn[data-tpl-save]{width:34px;padding:0;justify-content:center}.fmte-name{max-width:170px}}
@container fmte-head (max-width:360px){.fmte-status:not([data-state=error],[data-state=conflict]) .t{display:none}}
@container fmte-head (max-width:620px){.fmte-head:has(>.fmte-status[data-state=conflict])>.fmte-name{display:none}}
.fmte-panel{flex:1;min-height:0;display:flex;flex-direction:column;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;overflow:hidden}
.fmte-tabs{display:flex;gap:2px;padding:8px 8px 0;border-bottom:1px solid var(--fm-border,#e4e7ec);overflow-x:auto;scrollbar-width:none;flex:none}
.fmte-tabs::-webkit-scrollbar{display:none}
.fmte-tab{appearance:none;border:0;border-bottom:2px solid transparent;background:transparent;padding:9px 10px;font:inherit;font-size:12px;font-weight:700;line-height:1;color:var(--fm-text-3,#667085);cursor:pointer;white-space:nowrap}
.fmte-tab[aria-selected=true]{color:var(--primary-readable,#1570ef);border-bottom-color:currentColor}
.fmte-pane{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column}
.fmte-pane[hidden]{display:none}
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

  async function publish(s){
    const ok = await s.publish();
    showToast(studioTitle(), ok ? ((v0) => globalThis.PlatformLanguage?.text("documents","m_d5de6f28071537",`Template published as v${v0}.`,{v0}) ?? `Template published as v${v0}.`)(s.template.current_version) : s.error, ok);
    return ok;
  }
  const mayPublish = (s) => !['loading', 'saving', 'conflict', 'unavailable'].includes(s.status) && (s.dirty || s.hasDraft || !Number(s.template.current_version || 0));

  /** The template's name, save state, Save draft and Publish: the left of the open layout's top row. */
  function mountHeader(host, s, options = {}){
    styles();
    host.innerHTML = `<div class="fmte-headwrap"><div class="fmte-head"><div class="fmte-start" data-fmte-start></div>
      <input class="fmte-name" data-tpl-name spellcheck="false" maxlength="160" aria-label="${esc(lt('template_editor_name', 'Template name'))}">
      <span class="fmte-status" data-tpl-save-state role="status"></span>
      <div class="fmte-actions"><button type="button" class="fmte-btn" data-tpl-save title="${esc(lt('template_editor_save_tip', 'Save the draft now. Documents keep using the published version.'))}"><i class="fas fa-floppy-disk"></i><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_c723e1998b1b0a"," Save draft") ?? " Save draft")}</span></button>
      <button type="button" class="fmte-btn primary" data-tpl-publish title="${esc(lt('template_editor_publish_tip', 'New documents start from what you publish'))}"><i class="fas fa-rocket"></i><span>${(globalThis.PlatformLanguage?.htmlText("documents","m_920f7e99dda4ea"," Publish") ?? " Publish")}</span></button></div></div></div>`;
    const name = host.querySelector('[data-tpl-name]');
    const status = host.querySelector('[data-tpl-save-state]');
    const saveButton = host.querySelector('[data-tpl-save]');
    const publishButton = host.querySelector('[data-tpl-publish]');
    const start = host.querySelector('[data-fmte-start]');
    if (options.start) start.append(options.start);
    const draw = () => {
      if (document.activeElement !== name) name.value = firstText(s.template.name, s.status === 'loading' ? '' : lt('template_editor_untitled', 'Untitled template'));
      name.title = name.value;
      const [state, text, short] = statusOf(s);
      status.dataset.state = state;
      status.title = text;
      status.innerHTML = text ? `<i class="dot"></i><span class="t"${short ? ' data-long' : ''}>${esc(text)}</span>${short ? `<span class="t s">${esc(short)}</span>` : ''}${state === 'conflict' ? `<button type="button" data-fmte-settle="theirs">${esc(lt('template_editor_use_theirs', 'Load theirs'))}</button><button type="button" data-fmte-settle="mine">${esc(lt('template_editor_keep_mine', 'Keep mine'))}</button>` : ''}` : '';
      saveButton.disabled = !s.dirty || s.status === 'saving' || s.status === 'conflict';
      publishButton.disabled = !mayPublish(s);
    };
    status.addEventListener('click', (event) => {
      const button = event.target.closest('[data-fmte-settle]');
      if (button) void s.settle(button.dataset.fmteSettle === 'mine');
    });
    name.addEventListener('change', async () => {
      try { await s.rename(cleanText(name.value) || lt('template_editor_untitled', 'Untitled template')); }
      catch (error) { showToast(studioTitle(), errorMessage(error, lt('template_editor_rename_failed', 'Could not rename the template.')), false); }
    });
    name.addEventListener('keydown', (event) => { if (event.key === 'Enter') name.blur(); });
    saveButton.addEventListener('click', () => void s.save());
    publishButton.addEventListener('click', () => void publish(s));
    const off = s.subscribe(draw);
    draw();
    return { start, destroy(){ off(); host.innerHTML = ''; } };
  }

  const loadingHtml = () => `<div class="fmte-state"><div class="fmdx-spinner" style="margin:0 auto"></div><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_dbcfeaabac54d0","Opening template") ?? "Opening template")}</strong></div>`;
  const failedHtml = (message) => `<div class="fmte-state"><i class="fas fa-triangle-exclamation"></i><strong>${(globalThis.PlatformLanguage?.htmlText("documents","m_61445ee660b4e6","Editor failed to start") ?? "Editor failed to start")}</strong><span>${esc(message)}</span></div>`;

  // ------------------------------------------------------------------ editor
  /**
   * The template in the document editor's open layout. options: orgId, templateId (or store), panel (false: the document
   * alone), tabs, tab (the panel's), start (an element at the left of the header: a way back), brief (what to tell the
   * Agent tab first), padded (a widget in someone else's frame).
   */
  function mountEditor(root, options = {}){
    styles();
    const s = options.store || store(options.orgId, options.templateId);
    const owns = !options.store;
    let destroyed = false, editor = null, removeEditor = null, header = null, baseline = '', wanted = null;
    const cleanups = new Map();
    root.innerHTML = `<div class="fmte${options.padded ? ' is-padded' : ''}"><div class="fmte-editor" data-fmte-editor data-tpl-canvas>${loadingHtml()}</div></div>`;
    const host = root.querySelector('[data-fmte-editor]');
    const editorTab = (id) => id === 'data' ? 'program' : id;
    let brief = cleanText(options.brief);
    const menu = () => [
      { label: lt('template_editor_menu_save', 'Save draft'), icon: 'fa-floppy-disk', disabled: !s.dirty, onClick: () => void s.save() },
      { label: lt('template_editor_menu_publish', 'Publish'), icon: 'fa-rocket', disabled: !mayPublish(s), onClick: () => void publish(s) },
      ...(s.hasDraft && Number(s.template.current_version || 0) ? [{ label: lt('template_editor_menu_discard', 'Discard draft…'), icon: 'fa-rotate-left', onClick: () => discard(s) }] : [])
    ];
    // Reported by the editor a moment after typing stops; asked for before a save, so nothing typed is left behind.
    function settle(doc = editor.getDocument()){
      const text = JSON.stringify(doc);
      if (text === baseline) return;
      baseline = text;
      s.edited(editor, doc);
    }
    function mount(){
      if (destroyed) return;
      const open = window.FMVisualEditor?.mount || window.FMDocEditor?.mount;
      if (!open) { host.innerHTML = failedHtml(lt('template_editor_library_missing', 'The document editor could not be loaded. Reload the page to try again.')); return; }
      host.innerHTML = '';
      const designer = s.can('documents.designer_profile');
      const tabs = options.panel === false ? [] : panelTabs(s, options.tabs, () => { const text = brief; brief = ''; return text; });
      editor = open(host, {
        ...(window.FMVisualEditor?.mount ? { chrome: { contentKind: 'document', orgId: s.orgId, upload: { ownerType: 'document_template', ownerId: s.templateId, collection: 'documents' } } } : {}),
        shell: { layout: 'open', lead: (lead) => { header = mountHeader(lead, s, { start: options.start }); }, menu },
        document: clone(s.definition),
        theme: arrayValue(s.catalog?.themes)[0]?.definition || null,
        themeContext: { branding: objectValue(window.__APP?.orgBranding || window.Portal?.cfg?.branding) },
        profile: designer ? 'designer' : 'document',
        // Templates are document definitions, so start on the word-processor surface.
        mode: 'doc',
        allowedModes: designer ? ['doc', 'visual', 'preview'] : ['doc', 'preview'],
        agentEnabled: s.can('documents.agent'),
        editPolicy: { features: {
          widget_insert: arrayValue(s.catalog?.widgets).map((widget) => firstText(widget.id, widget.widget_id)).filter(Boolean),
          ...(s.can('documents.advanced_definition_editing') ? {} : { bind_edit: false })
        } },
        catalog: s.catalog,
        capabilities: objectValue(s.catalog?.capabilities),
        resolveScope: s.scope(),
        collaboration: { actor: editorActor() },
        documentActions: { versions: () => openVersionHistory(s) },
        sidePanels: tabs.map((tab) => ({ id: editorTab(tab.id), label: tab.label, render: (panelHost) => { cleanups.get(tab.id)?.(); cleanups.set(tab.id, tab.mount(panelHost)); } })),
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
      if (wanted) { const next = wanted; wanted = null; focus(next); }
      else if (options.tab) focus({ tab: options.tab });
    }
    const off = s.subscribe((reason) => {
      if (!editor) return;
      if (reason === 'sample' || reason === 'remote') editor.setResolveScope?.(s.scope(), reason === 'remote');
      if (reason === 'remote') { editor.setDocument(clone(s.definition), { source: 'agent' }); baseline = JSON.stringify(editor.getDocument()); }
    });
    s.ready.then(() => { try { mount(); } catch (error) { console.warn('FMDocEditor mount failed', error); host.innerHTML = failedHtml(errorMessage(error, '')); } },
      () => { if (!destroyed) host.innerHTML = failedHtml(s.error); });
    /** What the assistant points at: a tab of the panel, or the document alone. */
    function focus({ view, tab } = {}){
      if (!editor) { wanted = { view, tab }; return; }
      if (TAB_IDS.includes(cleanText(tab))) editor.openSidePanel?.(editorTab(cleanText(tab)));
      else if (view === 'document') editor.closeSidePanel?.();
      else if (view === 'panel') editor.openSidePanel?.(editorTab(panelTabs(s, options.tabs)[0].id));
    }
    return {
      store: s, ready: s.ready, focus,
      get editor(){ return editor; },
      /** The header's left end (the workspace's way back goes there while the agent is away). */
      get start(){ return header?.start || null; },
      destroy(){
        destroyed = true; off();
        for (const cleanup of cleanups.values()) { try { cleanup?.(); } catch (e) {} }
        // The document as it was being typed stays with the store, which saves it.
        try { editor?.destroy?.(); if (editor) settle(); } catch (e) {}
        try { removeEditor?.(); } catch (e) {}
        header?.destroy();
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

  // ------------------------------------------------------------------- panel
  /** The panel's tabs without the document, for a conversation about one of them ("show me the setup"). */
  function mountPanel(root, options = {}){
    styles();
    const s = options.store || store(options.orgId, options.templateId);
    const owns = !options.store;
    let destroyed = false, tabs = [], current = '', wanted = cleanText(options.tab);
    const panes = new Map();
    root.innerHTML = `<div class="fmte${options.padded ? ' is-padded' : ''}"><div data-fmte-head></div><div class="fmte-panel" data-fmte-panel>${loadingHtml()}</div></div>`;
    const card = root.querySelector('[data-fmte-panel]');
    const header = mountHeader(root.querySelector('[data-fmte-head]'), s);
    function show(id){
      const tab = tabs.find((entry) => entry.id === id) || tabs[0];
      if (!tab) return;
      current = tab.id;
      if (!panes.has(tab.id)) {
        const pane = document.createElement('div');
        pane.className = 'fmte-pane';
        card.append(pane);
        panes.set(tab.id, { pane, cleanup: tab.mount(pane) });
      }
      for (const [key, entry] of panes) entry.pane.hidden = key !== current;
      card.querySelectorAll('[data-fmte-tab]').forEach((button) => button.setAttribute('aria-selected', String(button.dataset.fmteTab === current)));
    }
    s.ready.then(() => {
      if (destroyed) return;
      tabs = panelTabs(s, options.tabs);
      card.innerHTML = tabs.length > 1 ? `<div class="fmte-tabs" role="tablist">${tabs.map((tab) => `<button type="button" class="fmte-tab" role="tab" data-fmte-tab="${tab.id}">${esc(tab.label)}</button>`).join('')}</div>` : '';
      card.querySelector('.fmte-tabs')?.addEventListener('click', (event) => { const button = event.target.closest('[data-fmte-tab]'); if (button) show(button.dataset.fmteTab); });
      show(wanted);
    }, () => { if (!destroyed) card.innerHTML = failedHtml(s.error); });
    return {
      store: s, ready: s.ready,
      focus({ tab } = {}){ wanted = cleanText(tab); if (wanted && tabs.length) show(wanted); },
      destroy(){
        destroyed = true;
        for (const entry of panes.values()) { try { entry.cleanup?.(); } catch (e) {} }
        header.destroy();
        root.innerHTML = '';
        if (owns) s.release();
      }
    };
  }

  window.FirstMateTemplateEditor = {
    store, mountEditor, mountPanel, mountHeader, TABS: TAB_IDS, styles,
    // Shared with the rest of the Template Studio (studio.js).
    blankDefinition, openModal, pickDocumentMedia, transcribeDocumentDictation, editorActor, sampleScope, mountAssetTagField
  };
})();
