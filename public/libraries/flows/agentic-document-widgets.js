/* libraries/flows/agentic-document-widgets.js
 * The widget source `document` for the agentic player (GP-395; docs/architecture/flows.md, "Switching between document
 * flows"): one step of the workflow of the document a flow is about (`subject.document_id`), drawn by the document workflow
 * runtime in the conversation, as Generate Invoice's form is (agentic-invoice-widgets.js). Generate Change Order asks with
 * wfl_change_order's steps, Generate Completion Certificate with wfl_roofing_completion_signoff's. agentic.js loads this
 * file before the conversation draws.
 *
 *   config.step   the workflow step it draws (its questions only: no step list, title or Previous / Next)
 *
 * Each change is saved on the draft (PATCH params, as the Docs workflow saves it) a moment after it is made, and
 * `fm:agentic-document:saved` { documentId } tells the page (the Docs host draws the document again). "These look right"
 * checks the step and says so as the person; documents/document-flows.ts answers with the next question or the document.
 * The agent's changes (document_flow_set) come as a render with `set`: the form reads the draft again.
 *
 * The host that has the document open may lend the runtime what it has (the price book picker, the project):
 * `window.__fmAgenticDocumentHosts.set(documentId, () => ({ services, scope }))`.
 */
(function(root){
  'use strict';
  if (root.FirstMateAgenticDocumentWidgets) return;
  const VERSION = '20261130-gp395';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const clone = (value) => JSON.parse(JSON.stringify(value ?? null));
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return root.PlatformLanguage?.text?.('flows', key, value, values) ?? value; };
  // What the form says as the person (documents/document-flows.ts STEP_DONE answers it without the model).
  const STEP_DONE = 'These look right';

  // ---- What the page needs: the documents API and the workflow runtime (the portal has them; a frame that does not loads them).
  const frames = () => { const found = [root]; try { if (root.parent && root.parent !== root) found.push(root.parent); } catch (_) {} try { if (root.top && !found.includes(root.top)) found.push(root.top); } catch (_) {} return found; };
  const fromFrames = (name) => { for (const frame of frames()) { try { if (frame[name]) return frame[name]; } catch (_) {} } return null; };
  const loading = new Map();
  const script = (src, ready) => {
    if (ready()) return Promise.resolve(true);
    if (!loading.has(src)) loading.set(src, new Promise((resolve) => {
      const tag = document.createElement('script');
      tag.src = src; tag.async = true;
      tag.onload = () => resolve(!!ready()); tag.onerror = () => { loading.delete(src); resolve(false); };
      document.head.appendChild(tag);
    }));
    return loading.get(src);
  };
  const documentsApi = async () => fromFrames('DocumentsAPI') || (await script('/libraries/documents-api/documents-api.js', () => !!root.DocumentsAPI) ? root.DocumentsAPI : null);
  const runtime = async () => {
    await script('/libraries/doc-model/firstmate-doc-model.js', () => !!root.FMDocModel);
    return await script('/libraries/doc-workflow/firstmate-doc-workflow.js', () => !!root.FMDocWorkflow?.mount) ? root.FMDocWorkflow : null;
  };
  const hostOf = (documentId) => { try { return object(fromFrames('__fmAgenticDocumentHosts')?.get?.(documentId)?.()); } catch (_) { return {}; } };

  // ---- The draft, one per organization and document, shared by every form showing it.
  const drafts = new Map();
  function draftOf(orgId, documentId){
    const key = `${orgId}:${documentId}`;
    if (!drafts.has(key)) drafts.set(key, { orgId, documentId, doc:null, workflow:null, params:null, dirty:new Set(), loading:null, saving:null, timer:0, listeners:new Set(), version:0 });
    return drafts.get(key);
  }
  function settle(draft, doc){
    draft.doc = object(doc).id ? doc : draft.doc;
    if (!draft.timer) draft.params = clone(object(draft.doc?.params));
    draft.version += 1;
    for (const listener of draft.listeners) { try { listener(draft); } catch (error) { console.warn('[agentic-document] listener failed', error); } }
  }
  /** The draft and its workflow (read once, then kept; `again` reads the draft again: the agent changed it). */
  function load(draft, again = false){
    if (draft.doc && draft.workflow && !again) return Promise.resolve(draft);
    if (draft.loading && !again) return draft.loading;
    draft.loading = (async () => {
      const api = await documentsApi();
      if (!api?.documents?.get) throw new Error(t('agentic_document_unavailable', 'This document cannot be opened here. Reload the page and try again.'));
      const res = object(await api.documents.get(draft.orgId, draft.documentId));
      const doc = object(res.document || res.doc || res);
      if (!draft.workflow) {
        const workflowId = text(object(doc.workflow_ref).workflow_id) || text(doc.workflow_id);
        const record = workflowId && api.workflows?.get ? object(await api.workflows.get(draft.orgId, workflowId).catch(() => null)) : {};
        draft.workflow = [record.workflow, record.definition, object(record.workflow).definition, record].map(object).find((entry) => Array.isArray(entry.steps) && entry.steps.length) || null;
      }
      settle(draft, doc);
      return draft;
    })().finally(() => { draft.loading = null; });
    return draft.loading;
  }
  /** A change in the form: kept at once, saved a moment later (one save at a time, only the params it touched). */
  function write(draft, path, value){
    const target = text(path);
    if (!target.startsWith('params.') || !draft.params) return;
    const parts = target.slice('params.'.length).split('.');
    let cursor = draft.params;
    parts.slice(0, -1).forEach((part) => { cursor[part] = cursor[part] && typeof cursor[part] === 'object' ? cursor[part] : {}; cursor = cursor[part]; });
    cursor[parts[parts.length - 1]] = clone(value);
    draft.dirty.add(parts[0]);
    clearTimeout(draft.timer);
    draft.timer = setTimeout(() => { void save(draft); }, 500);
  }
  async function save(draft){
    if (draft.saving) await draft.saving.catch(() => null);
    draft.timer = 0;
    const keys = [...draft.dirty];
    draft.dirty.clear();
    if (!keys.length) return draft.doc;
    const params = Object.fromEntries(keys.map((key) => [key, clone(draft.params?.[key] ?? null)]));
    draft.saving = (async () => {
      const api = await documentsApi();
      const res = object(await api.documents.patch(draft.orgId, draft.documentId, { params }));
      const doc = object(res.document || res.doc || res);
      if (!draft.timer) settle(draft, doc.id ? doc : { ...draft.doc, params:{ ...object(draft.doc?.params), ...params } });
      root.dispatchEvent(new CustomEvent('fm:agentic-document:saved', { detail:{ orgId:draft.orgId, documentId:draft.documentId } }));
      return doc;
    })().catch((error) => { keys.forEach((key) => draft.dirty.add(key)); console.warn('[agentic-document] the draft could not be saved', error); throw error; })
      .finally(() => { draft.saving = null; });
    return draft.saving;
  }
  /** Saved as it stands (before the step is said to be done). */
  async function flush(draft){
    if (draft.timer) { clearTimeout(draft.timer); await save(draft); }
    else if (draft.saving) await draft.saving;
  }

  const CSS = `
    .fmad{display:flex;flex-direction:column;gap:12px;box-sizing:border-box;width:100%}
    .fmad-state{padding:18px;color:var(--text-secondary,#667085);font-size:13px;text-align:center}
    .fmad-state.is-error{color:var(--danger,#d92d20)}
    .fmad-form{border-radius:14px;background:#fff;box-shadow:inset 0 0 0 1px rgba(16,24,40,.08);padding:4px 2px 12px}
    .fmad-form .fmdw{background:none}
    .fmad-foot{display:flex;align-items:center;justify-content:flex-end;gap:10px;padding:0 12px}
    .fmad-btn{display:inline-flex;align-items:center;gap:7px;border:0;border-radius:9px;padding:9px 16px;font:inherit;font-size:13px;font-weight:650;cursor:pointer;background:var(--primary,#1570ef);color:var(--on-primary,#fff)}
    .fmad-btn:disabled{opacity:.55;cursor:default}
    .fmad-folded{display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:12px;background:#f9fafb;color:#344054;font-size:13px;cursor:pointer;box-shadow:inset 0 0 0 1px rgba(16,24,40,.06)}
    .fmad-folded i{color:var(--primary,#1570ef)}
    .fma-wcard:has(>.fmad-card){width:min(620px,100%);padding:0;border:0;background:none;box-shadow:none;cursor:default;border-radius:0}
  `;
  function injectStyles(){
    if (document.getElementById('fmad-styles')) return;
    const style = document.createElement('style');
    style.id = 'fmad-styles';
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  const stepOf = (ref) => text(object(ref?.config).step);
  const documentOf = (ctx) => text(ctx?.subject?.document_id);
  const orgOf = (ctx) => text(ctx?.orgId) || text(root.__APP?.userOrgId);

  // ---- The form in the conversation. Its card is a slot; the newest one holds the live form and the earlier ones fold
  // to a line (a tap scrolls to the live one).
  const live = new WeakMap();
  function card(render, ctx){
    const documentId = documentOf(ctx), step = stepOf(ctx?.widget);
    if (!documentId || !step) return '';
    injectStyles();
    watch(ctx);
    return `<div class="fmad fmad-card" data-fmad-step="${esc(step)}" data-fmad-label="${esc(text(ctx?.widget?.label))}" data-fmad-icon="${esc(text(ctx?.widget?.icon))}" data-fmad-document="${esc(documentId)}" data-fmad-org="${esc(orgOf(ctx))}"><div class="fmad-state">${esc(t('agentic_document_opening', 'Opening the form…'))}</div></div>`;
  }
  /** The workspace's conversation, watched for form slots the assistant draws (each redraw draws them again). */
  function watch(ctx){
    const workspace = ctx?.element;
    if (!workspace) return;
    if (live.has(workspace)) { live.get(workspace).ctx = ctx; return; }
    const entry = { ctx, handle:null, slot:null, off:null };
    live.set(workspace, entry);
    const place = () => {
      const slots = [...workspace.querySelectorAll('[data-fmad-step]')];
      const newest = slots.at(-1) || null;
      slots.forEach((slot) => { if (slot !== newest && !slot.dataset.fmadFolded) fold(slot, newest); });
      if (newest && newest !== entry.slot) void mountForm(entry, newest);
    };
    const observer = new MutationObserver(() => requestAnimationFrame(place));
    observer.observe(workspace, { childList:true, subtree:true });
    requestAnimationFrame(place);
  }
  function fold(slot, newest){
    slot.dataset.fmadFolded = '1';
    const icon = /^fa-[a-z0-9-]+$/.test(text(slot.dataset.fmadIcon)) ? text(slot.dataset.fmadIcon) : 'fa-pen-to-square';
    slot.innerHTML = `<div class="fmad-folded" role="button" tabindex="0"><i class="fas ${esc(icon)}" aria-hidden="true"></i><span>${esc(text(slot.dataset.fmadLabel) || t('agentic_document_form', 'Details'))}</span></div>`;
    slot.querySelector('.fmad-folded').addEventListener('click', () => newest?.scrollIntoView?.({ behavior:'smooth', block:'center' }));
  }
  async function mountForm(entry, slot){
    try { entry.handle?.destroy?.(); } catch (_) {}
    entry.off?.();
    entry.handle = null; entry.slot = slot;
    const draft = draftOf(text(slot.dataset.fmadOrg), text(slot.dataset.fmadDocument));
    try {
      const [W] = await Promise.all([runtime(), load(draft)]);
      if (entry.slot !== slot || !slot.isConnected) return;
      const workflow = object(draft.workflow);
      const step = (Array.isArray(workflow.steps) ? workflow.steps : []).find((entry) => text(entry?.id) === text(slot.dataset.fmadStep));
      if (!W || !step) throw new Error(t('agentic_document_no_form', 'This form could not be loaded. Reload the page and try again.'));
      slot.innerHTML = `<div class="fmad-form"><div data-fmad-form></div><div class="fmad-foot"><button type="button" class="fmad-btn" data-fmad-done>${esc(t('agentic_document_done', STEP_DONE))}</button></div></div>`;
      const host = hostOf(draft.documentId);
      // One step of the document's own workflow: a workflow of one step is the step alone (no step list).
      entry.handle = W.mount(slot.querySelector('[data-fmad-form]'), {
        workflow:{ ...workflow, steps:[step] },
        audience:'internal',
        contract:workflow.contract || {},
        state:{ params:clone(draft.params || {}), outputs:clone(object(draft.doc?.outputs)) },
        scope:object(host.scope).project ? host.scope : { project:{} },
        document:{ id:draft.documentId, type:text(draft.doc?.document_type) },
        services:object(host.services),
        showWorkflowTitle:false,
        footer:false,
        onWrite:(path, value) => write(draft, path, value)
      });
      // The agent changed it (a reply's render): the form takes the saved values, unless the person is typing in it.
      const seen = { version:draft.version };
      const listener = () => {
        if (draft.timer || draft.saving || draft.version === seen.version || slot.contains(document.activeElement)) return;
        seen.version = draft.version;
        try { entry.handle?.refresh?.({ params:clone(draft.params || {}) }); } catch (_) {}
      };
      draft.listeners.add(listener);
      entry.off = () => draft.listeners.delete(listener);
      slot.querySelector('[data-fmad-done]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        if (entry.handle?.validate && !entry.handle.validate()) return;
        button.disabled = true;
        try { await flush(draft); entry.ctx?.say?.(STEP_DONE); }
        catch (error) { button.disabled = false; (root.Portal?.ui?.showToast || console.warn)(text(error?.message) || t('agentic_document_save_failed', 'The document could not be saved.'), 'error'); }
      });
    } catch (error) {
      if (entry.slot === slot) slot.innerHTML = `<div class="fmad-state is-error">${esc(text(error?.message) || t('agentic_document_unavailable', 'This document cannot be opened here. Reload the page and try again.'))}</div>`;
    }
  }

  const SOURCES = {
    document:{
      // The form lives in the conversation (its card); shown on the other side, it says where it is.
      mount(element){
        injectStyles();
        element.innerHTML = `<div class="fmad-state">${esc(t('agentic_document_in_chat', 'This form is in the conversation.'))}</div>`;
        return { refresh(){}, destroy(){} };
      },
      inline:() => true,
      phone:() => 'inline',
      card,
      // The agent changed the draft (document_flow_set): the form reads it again.
      apply(render, ctx){ const documentId = documentOf(ctx); if (documentId) void load(draftOf(orgOf(ctx), documentId), true).catch(() => null); }
    }
  };

  const A = root.FirstMateAgenticFlow;
  if (typeof A?.registerSource === 'function') for (const [name, definition] of Object.entries(SOURCES)) A.registerSource(name, definition);
  else { const queue = root.__fmAgenticSources = root.__fmAgenticSources || []; for (const entry of Object.entries(SOURCES)) queue.push(entry); }
  root.FirstMateAgenticDocumentWidgets = { version:VERSION, sources:SOURCES };
})(window);
