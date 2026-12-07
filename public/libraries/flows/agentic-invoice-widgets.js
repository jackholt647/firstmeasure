/* libraries/flows/agentic-invoice-widgets.js
 * Generate Invoice as an agentic flow (GP-390; docs/architecture/flows.md, "Generate Invoice"): the widget source `invoice`
 * for the agentic player (agentic.js loads this file before the conversation draws), over the project's saved invoice draft
 * (POST /v1/payments/.../projects/:projectId/invoices/draft { flow: true }, documents/invoice-assistant.ts). `config.section`:
 *
 *   settings  the invoice itself, on the other side (GP-531: it stands alone; the agent is there to change it): the invoice
 *             document's workflow (wfl_invoice) drawn by the document workflow runtime, as Finances › Generate invoice
 *             draws it (GP-104), with the total, Preview, Download and Send under it. Each change is saved to the draft
 *             (the agent reads and changes the same one). Send (or Download) opens the send section's form under it; a
 *             render's `set.mode` (send, download) opens it too.
 *   preview   the invoice as the customer gets it, drawn again after every change.
 *   send      sending or downloading it. Send makes the Finances invoice from the draft and emails it; Download makes it and
 *             saves its PDF. Either then says so as the person ("I sent the invoice."), and the flow says what is next.
 *
 * Every widget of a project reads one draft, kept here per project (`drafts`), so a change in the form redraws the invoice.
 */
(function(root){
  'use strict';
  if (root.FirstMateAgenticInvoiceWidgets) return;
  const VERSION = '20261205-gp531';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const clone = (value) => JSON.parse(JSON.stringify(value ?? null));
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return root.PlatformLanguage?.text?.('flows', key, value, values) ?? value; };
  // What the widgets say as the person (documents/invoice-assistant.ts answers them without the model).
  const SENT = 'I sent the invoice.', DOWNLOADED = 'I downloaded the invoice.', ANOTHER = 'Make another invoice';
  const money = (cents) => (Number(cents || 0) / 100).toLocaleString(root.PlatformLanguage?.formatLocale?.('en-US') || 'en-US', { style:'currency', currency:'USD' });

  // ---- What the page needs: the payments API, the workflow runtime and the document renderer (the portal has them;
  // a frame that does not loads them).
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
  const payments = async () => fromFrames('PaymentsAPI') || (await script('/libraries/payments-api/payments-api.js', () => !!root.PaymentsAPI) ? root.PaymentsAPI : null);
  const runtime = async () => {
    await script('/libraries/doc-model/firstmate-doc-model.js', () => !!root.FMDocModel);
    return await script('/libraries/doc-workflow/firstmate-doc-workflow.js', () => !!root.FMDocWorkflow?.mount) ? root.FMDocWorkflow : null;
  };
  const renderer = async () => {
    await script('/libraries/doc-model/firstmate-doc-model.js', () => !!root.FMDocModel);
    return await script('/libraries/doc-renderer/firstmate-doc-renderer.js', () => !!root.FMDocRenderer?.render) ? root.FMDocRenderer : null;
  };

  // ---- The draft, one per organization and project, shared by every widget showing it.
  const drafts = new Map();
  function draftOf(orgId, projectId){
    const key = `${orgId}:${projectId}`;
    if (!drafts.has(key)) drafts.set(key, { orgId, projectId, answer:null, params:null, loading:null, saving:null, timer:0, listeners:new Set(), version:0 });
    return drafts.get(key);
  }
  async function call(draft, body){
    const api = await payments();
    if (!api?.request) throw new Error(t('agentic_invoice_unavailable', 'Invoices are not available here. Reload the page and try again.'));
    return api.request(`/organizations/${encodeURIComponent(draft.orgId)}/projects/${encodeURIComponent(draft.projectId)}/invoices/draft`, { method:'POST', body:{ flow:true, ...body } });
  }
  function settle(draft, answer){
    draft.answer = answer || draft.answer;
    if (!draft.params || !draft.timer) draft.params = clone(object(answer?.params));
    draft.version += 1;
    for (const listener of draft.listeners) { try { listener(draft); } catch (error) { console.warn('[agentic-invoice] listener failed', error); } }
  }
  /** The saved draft (read once, then kept; `again` reads it again: the agent changed it). */
  function load(draft, again = false){
    if (draft.answer && !again) return Promise.resolve(draft);
    if (draft.loading && !again) return draft.loading;
    draft.loading = call(draft, {}).then((answer) => { if (!draft.timer) { draft.params = null; settle(draft, answer); } return draft; }).finally(() => { draft.loading = null; });
    return draft.loading;
  }
  /** A change in the form: kept at once, saved a moment later (one save at a time), then every widget draws again. */
  function write(draft, path, value){
    const target = text(path);
    if (!target.startsWith('params.') || !draft.params) return;
    const parts = target.slice('params.'.length).split('.');
    let cursor = draft.params;
    parts.slice(0, -1).forEach((part) => { cursor[part] = cursor[part] && typeof cursor[part] === 'object' ? cursor[part] : {}; cursor = cursor[part]; });
    cursor[parts[parts.length - 1]] = clone(value);
    clearTimeout(draft.timer);
    draft.timer = setTimeout(() => { void save(draft); }, 450);
  }
  async function save(draft){
    if (draft.saving) { await draft.saving.catch(() => null); }
    draft.timer = 0;
    const params = clone(draft.params);
    draft.saving = call(draft, { params }).then((answer) => { if (!draft.timer) settle(draft, answer); return answer; })
      .catch((error) => { console.warn('[agentic-invoice] the draft could not be saved', error); throw error; })
      .finally(() => { draft.saving = null; });
    return draft.saving;
  }
  /** Saved and resolved as it stands (before the invoice is made from it). */
  async function current(draft){
    if (draft.timer) { clearTimeout(draft.timer); await save(draft); }
    else if (draft.saving) await draft.saving.catch(() => null);
    return load(draft, true).then(() => draft.answer);
  }

  const CSS = `
    .fmai-state{padding:18px;color:var(--text-secondary,#667085);font-size:13px;text-align:center}
    .fmai-state.is-error{color:var(--danger,#d92d20)}
    .fmai-editor{height:100%;min-height:0;display:flex;flex-direction:column;box-sizing:border-box;border-radius:16px;background:#fff;box-shadow:inset 0 0 0 1px rgba(16,24,40,.08);overflow:hidden}
    .fmai-editor-body{flex:1 1 auto;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden}
    .fmai-editor-body>[data-fmai-form]{flex:1 1 auto;min-height:0;min-width:0;display:flex;flex-direction:column}
    .fmai-editor .fmdw{background:none}
    .fmai-editor.is-inline{height:auto}
    .fmai-editor.is-inline .fmai-editor-body,.fmai-editor.is-inline .fmai-editor-body>[data-fmai-form]{display:block;overflow:visible}
    .fmai-editor.is-inline .fmdw{height:auto}
    .fmai-editor.is-inline .fmdw-main,.fmai-editor.is-inline .fmdw-items{overflow:visible}
    .fmai-editor-foot{flex:none;border-top:1px solid #eaecf0;background:#fff}
    .fmai-editor-send{max-height:min(60vh,420px);overflow:auto;border-bottom:1px solid #eaecf0}
    .fmai-editor-send .fmai-send{max-width:none;padding:16px 18px}
    .fmai-bar{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px 10px;padding:12px 16px}
    .fmai-bar-actions{display:inline-flex;align-items:center;flex-wrap:wrap;justify-content:flex-end;gap:8px}
    .fmai-made{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:#067647;font-weight:600}
    .fmai-total{margin-right:auto;font-size:13px;color:var(--text-secondary,#475467)}
    .fmai-total strong{color:var(--text-primary,#101828);font-weight:700}
    .fmai-btn{display:inline-flex;align-items:center;gap:7px;border:0;border-radius:9px;padding:9px 16px;font:inherit;font-size:13px;font-weight:650;cursor:pointer;background:var(--primary,#1570ef);color:var(--on-primary,#fff);white-space:nowrap}
    .fmai-btn.is-second{background:var(--surface,#fff);color:var(--text-primary,#344054);box-shadow:inset 0 0 0 1px var(--border,#d0d5dd)}
    .fmai-btn:disabled{opacity:.55;cursor:default}
    .fmai-cancel{margin-left:auto}
    .fmai-preview{height:100%;min-height:0;overflow:auto;box-sizing:border-box;padding:18px 12px 40px;display:flex;flex-direction:column;align-items:center;gap:12px;background:#f2f4f7}
    .fmai-preview [data-fmai-page]{display:flex;flex-direction:column;align-items:center;gap:12px}
    .fmai-send{max-width:560px;margin:0 auto;padding:20px 22px;display:grid;gap:14px}
    .fmai-send h3{margin:0;font-size:17px;color:var(--text-primary,#101828)}
    .fmai-send label{display:grid;gap:6px;font-size:12.5px;font-weight:650;color:#344054}
    .fmai-send input[type=email],.fmai-send textarea{box-sizing:border-box;width:100%;padding:10px 12px;border:0;border-radius:10px;box-shadow:inset 0 0 0 1px rgba(16,24,40,.14);font:inherit;font-size:14px;color:#101828;background:#fff}
    .fmai-send textarea{min-height:96px;resize:vertical}
    .fmai-send .fmai-check{display:flex;align-items:center;gap:8px;font-weight:500}
    .fmai-send .fmai-facts{display:flex;justify-content:space-between;gap:12px;padding:12px 14px;background:#f9fafb;border-radius:12px;font-size:13px;color:#344054}
    .fmai-send .fmai-facts strong{color:#101828}
    .fmai-send .fmai-actions{display:flex;gap:10px;flex-wrap:wrap}
    .fmai-note{font-size:12.5px;color:var(--text-secondary,#667085)}
    .fmai-note.is-error{color:var(--danger,#d92d20)}
    .fmaf-live .fmai-send{padding:4px 0}
  `;
  function injectStyles(){
    if (document.getElementById('fmai-styles')) return;
    const style = document.createElement('style');
    style.id = 'fmai-styles';
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  const sectionOf = (ref) => text(object(ref?.config).section) || 'settings';
  const projectOf = (ctx) => text(ctx?.subject?.project_id);
  const orgOf = (ctx) => text(ctx?.orgId) || text(root.__APP?.userOrgId);

  // ---- settings: the invoice itself, on the other side (GP-531: a widget that stands alone; the agent is there to change
  // it, never needed). The invoice form (wfl_invoice) scrolls; under it the total, Preview, Download and Send. Send opens
  // the email under the form (the send section's own form); either makes the Finances invoice from the draft.
  function mountEditor(element, ctx){
    injectStyles();
    const projectId = projectOf(ctx);
    if (!projectId) { element.innerHTML = `<div class="fmai-state">${esc(t('agentic_invoice_no_project', 'Pick the project first.'))}</div>`; return { refresh(){}, destroy(){} }; }
    const draft = draftOf(orgOf(ctx), projectId);
    // In the conversation (a phone told to draw it there) it takes the form's height; on its side it fills it.
    element.innerHTML = `<div class="fmai-editor${ctx?.inline ? ' is-inline' : ''}" data-fmai-editor>
      <div class="fmai-editor-body"><div data-fmai-form><div class="fmai-state">${esc(t('agentic_invoice_opening', 'Opening the invoice details…'))}</div></div></div>
      <div class="fmai-editor-foot">
        <div class="fmai-editor-send" data-fmai-send hidden></div>
        <div class="fmai-bar" data-fmai-bar>
          <span class="fmai-total">${esc(t('agentic_invoice_total', 'Total'))} <strong data-fmai-total>${money(0)}</strong></span>
          <span class="fmai-bar-actions" data-fmai-actions></span>
        </div>
      </div>
    </div>`;
    const formHost = element.querySelector('[data-fmai-form]');
    const sendHost = element.querySelector('[data-fmai-send]');
    let handle = null, send = null, gone = false, seen = -1;
    const resolvedParams = () => object(object(object(draft.answer?.resolved).scope).params);
    const drawBar = () => {
      if (gone) return;
      element.querySelector('[data-fmai-total]').textContent = money(object(resolvedParams().billing).total_cents);
      const made = draft.answer?.made;
      const actions = element.querySelector('[data-fmai-actions]');
      actions.innerHTML = made
        ? `<span class="fmai-made"><i class="fas fa-circle-check" aria-hidden="true"></i>${esc(t('agentic_invoice_made_line', 'Invoice {number} is made.', { number:text(made.invoice_number) || text(made.id) }))}</span><button type="button" class="fmai-btn" data-fmai-another>${esc(t('agentic_invoice_another', 'Start another invoice'))}</button>`
        : `<button type="button" class="fmai-btn is-second" data-fmai-preview><i class="fas fa-eye" aria-hidden="true"></i>${esc(t('agentic_invoice_preview', 'Preview'))}</button><button type="button" class="fmai-btn is-second" data-fmai-open="download"><i class="fas fa-download" aria-hidden="true"></i>${esc(t('agentic_invoice_download', 'Download'))}</button><button type="button" class="fmai-btn" data-fmai-open="send"><i class="fas fa-paper-plane" aria-hidden="true"></i>${esc(t('agentic_invoice_send', 'Send'))}</button>`;
    };
    const closeSend = () => { try { send?.destroy?.(); } catch (_) {} send = null; sendHost.hidden = true; sendHost.innerHTML = ''; };
    const openSend = (mode) => {
      if (draft.answer?.made) return;
      if (send) { send.refresh({ set:{ mode } }); }
      else {
        sendHost.hidden = false;
        send = mountSend(sendHost, { ...ctx, render:{ set:{ mode } } }, { onCancel:closeSend, onMade:() => { closeSend(); drawBar(); } });
      }
      requestAnimationFrame(() => sendHost.querySelector('input[type=email], button[type=submit]')?.focus?.({ preventScroll:true }));
    };
    element.querySelector('[data-fmai-bar]').addEventListener('click', (event) => {
      if (event.target.closest('[data-fmai-preview]')) { ctx?.open?.('invoice_preview'); return; }
      const opener = event.target.closest('[data-fmai-open]');
      if (opener) { if (handle?.validate && !handle.validate()) return; openSend(opener.dataset.fmaiOpen); return; }
      if (event.target.closest('[data-fmai-another]')) ctx?.say?.(ANOTHER);
    });
    const mountForm = async () => {
      try {
        const [W] = await Promise.all([runtime(), load(draft)]);
        if (gone) return;
        const workflow = object(draft.answer?.workflow);
        if (!W || !Array.isArray(workflow.steps) || !workflow.steps.length) throw new Error(t('agentic_invoice_no_form', 'The invoice form could not be loaded. Reload the page and try again.'));
        formHost.innerHTML = '';
        seen = draft.version;
        handle = W.mount(formHost, {
          workflow,
          audience:'internal',
          contract:workflow.contract || {},
          state:{ params:clone(draft.params || {}) },
          scope:{ project:{} },
          document:{ id:'', type:'invoice' },
          showWorkflowTitle:false,
          footer:false,
          onWrite:(path, value) => write(draft, path, value)
        });
        drawBar();
      } catch (error) {
        if (!gone) formHost.innerHTML = `<div class="fmai-state is-error">${esc(text(error?.message) || t('agentic_invoice_unavailable', 'Invoices are not available here. Reload the page and try again.'))}</div>`;
      }
    };
    // The agent changed it (a reply's render) or it was made: the form takes the saved values, the bar the total.
    const listener = () => {
      drawBar();
      if (!handle || draft.timer || draft.saving || draft.version === seen) return;
      seen = draft.version;
      try { handle.refresh?.({ params:clone(draft.params || {}) }); } catch (_) {}
    };
    draft.listeners.add(listener);
    drawBar();
    void mountForm();
    const pending = text(ctx?.render?.set?.mode);
    if (pending === 'send' || pending === 'download') void load(draft).then(() => { if (!gone) openSend(pending); });
    return {
      // Shown again by a reply: the agent may have changed it, or asks to send or download it (`set.mode`).
      refresh(render){
        const mode = text(render?.set?.mode);
        void load(draft, true).then(() => { if (!gone && (mode === 'send' || mode === 'download')) openSend(mode); });
      },
      destroy(){ gone = true; draft.listeners.delete(listener); closeSend(); try { handle?.destroy?.(); } catch (_) {} }
    };
  }

  // ---- preview: the invoice as the customer gets it.
  function mountPreview(element, ctx){
    injectStyles();
    const projectId = projectOf(ctx);
    if (!projectId) { element.innerHTML = `<div class="fmai-state">${esc(t('agentic_invoice_no_project', 'Pick the project first.'))}</div>`; return { refresh(){}, destroy(){} }; }
    const draft = draftOf(orgOf(ctx), projectId);
    element.innerHTML = `<div class="fmai-preview"><div class="fmai-state">${esc(t('agentic_invoice_preview_loading', 'Drawing the invoice…'))}</div></div>`;
    const stage = element.querySelector('.fmai-preview');
    let handle = null, gone = false, drawn = -1;
    const draw = async () => {
      const R = await renderer();
      if (gone || drawn === draft.version) return;
      drawn = draft.version;
      const resolved = object(draft.answer?.resolved), definition = object(resolved.resolved_definition);
      try { handle?.destroy?.(); } catch (_) {}
      handle = null;
      if (!R || (!Array.isArray(definition.pages) && !definition.root)) { stage.innerHTML = `<div class="fmai-state">${esc(t('agentic_invoice_preview_unavailable', 'The invoice cannot be shown right now.'))}</div>`; return; }
      stage.innerHTML = '<div data-fmai-page></div>';
      const page = stage.querySelector('[data-fmai-page]');
      const width = Math.max(240, stage.clientWidth - 24);
      const paper = root.FMDocModel?.paperDimensions?.(definition) || { w_pt:612 };
      handle = R.render(page, {
        document:definition,
        theme:resolved.theme || null,
        themeContext:{ ...object(resolved.theme_context), overrides:{ ...object(object(resolved.theme_context).overrides), ...object(resolved.theme_vars) } },
        mode:'static',
        widgetData:object(resolved.widget_data),
        mediaUrl:() => '',
        scale:Math.min(1, width / (paper.w_pt * (96 / 72)))
      });
    };
    const listener = () => { void draw(); };
    draft.listeners.add(listener);
    load(draft, true).then(draw, (error) => { if (!gone) stage.innerHTML = `<div class="fmai-state is-error">${esc(text(error?.message) || t('agentic_invoice_preview_unavailable', 'The invoice cannot be shown right now.'))}</div>`; });
    return {
      // Shown again by a reply: the agent may have changed it.
      refresh(){ void load(draft, true); },
      destroy(){ gone = true; draft.listeners.delete(listener); try { handle?.destroy?.(); } catch (_) {} }
    };
  }

  // ---- send: email it, or download it; either makes the Finances invoice from the draft.
  // In the invoice's own widget (GP-531) it sits under the form: `onCancel` adds Cancel, `onMade` hears it was made.
  function mountSend(element, ctx, options = {}){
    injectStyles();
    const projectId = projectOf(ctx);
    if (!projectId) { element.innerHTML = `<div class="fmai-state">${esc(t('agentic_invoice_no_project', 'Pick the project first.'))}</div>`; return { refresh(){}, destroy(){} }; }
    const draft = draftOf(orgOf(ctx), projectId);
    let mode = text(ctx?.render?.set?.mode) === 'download' ? 'download' : 'send', gone = false, busy = false;
    const draw = () => {
      if (gone) return;
      const params = object(object(object(draft.answer?.resolved).scope).params);
      const email = text(element.querySelector('[name=recipient]')?.value) || text(object(params.customer).email);
      const message = element.querySelector('[name=message]')?.value ?? '';
      const made = draft.answer?.made;
      const paid = draft.params?.render_paid_in_full === true;
      element.innerHTML = `<form class="fmai-send" novalidate>
        <h3>${esc(mode === 'download' ? t('agentic_invoice_download_title', 'Download the invoice') : t('agentic_invoice_send_title', 'Email the invoice'))}</h3>
        <div class="fmai-facts"><span>${esc(t('agentic_invoice_total', 'Total'))}</span><strong>${money(object(params.billing).total_cents)}</strong></div>
        ${mode === 'send' ? `<label>${esc(t('agentic_invoice_to', 'To'))}<input type="email" name="recipient" value="${esc(email)}" placeholder="customer@example.com" autocomplete="email"></label>
        <label>${esc(t('agentic_invoice_message', 'Message'))}<textarea name="message" placeholder="${esc(t('agentic_invoice_message_placeholder', 'Thank you for your business.'))}">${esc(message)}</textarea></label>
        <label class="fmai-check"><input type="checkbox" name="include_portal_link" ${paid ? '' : 'checked'}><span>${esc(paid ? t('agentic_invoice_portal_link', 'Include the customer portal link') : t('agentic_invoice_portal_link_pay', 'Include the customer portal link to pay'))}</span></label>` : `<p class="fmai-note">${esc(t('agentic_invoice_download_note', 'Download makes the invoice in Finances and saves its PDF. You can email it from Finances any time.'))}</p>`}
        ${made ? `<p class="fmai-note">${esc(t('agentic_invoice_already_made', 'This invoice is made ({number}). Ask for another to start the next one.', { number:text(made.invoice_number) || text(made.id) }))}</p>` : ''}
        <div class="fmai-actions">${mode === 'send'
          ? `<button type="submit" class="fmai-btn" ${made ? 'disabled' : ''}><i class="fas fa-paper-plane" aria-hidden="true"></i>${esc(t('agentic_invoice_send', 'Send'))}</button><button type="button" class="fmai-btn is-second" data-fmai-mode="download">${esc(t('agentic_invoice_download_instead', 'Download instead'))}</button>`
          : `<button type="submit" class="fmai-btn" ${made ? 'disabled' : ''}><i class="fas fa-download" aria-hidden="true"></i>${esc(t('agentic_invoice_download', 'Download'))}</button><button type="button" class="fmai-btn is-second" data-fmai-mode="send">${esc(t('agentic_invoice_email_instead', 'Email it instead'))}</button>`}${options.onCancel ? `<button type="button" class="fmai-btn is-second fmai-cancel" data-fmai-cancel>${esc(t('agentic_invoice_cancel', 'Cancel'))}</button>` : ''}</div>
        <p class="fmai-note" data-fmai-note hidden></p>
      </form>`;
      element.querySelector('[data-fmai-mode]')?.addEventListener('click', (event) => { mode = event.currentTarget.dataset.fmaiMode; draw(); });
      element.querySelector('[data-fmai-cancel]')?.addEventListener('click', () => options.onCancel?.());
      element.querySelector('form').addEventListener('submit', (event) => { event.preventDefault(); void make(); });
    };
    const note = (message, error = false) => { const node = element.querySelector('[data-fmai-note]'); if (!node) return; node.hidden = !message; node.textContent = message || ''; node.classList.toggle('is-error', error); };
    async function make(){
      if (busy) return;
      const form = element.querySelector('form');
      const recipient = text(form?.querySelector('[name=recipient]')?.value);
      if (mode === 'send' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) { note(t('agentic_invoice_email_needed', 'Enter the customer email first.'), true); return; }
      busy = true;
      form?.querySelectorAll('button').forEach((button) => { button.disabled = true; });
      note(mode === 'send' ? t('agentic_invoice_sending', 'Making the invoice and emailing it…') : t('agentic_invoice_making', 'Making the invoice…'));
      try {
        const api = await payments();
        const answer = await current(draft);
        if (answer?.made) throw new Error(t('agentic_invoice_already_made', 'This invoice is made ({number}). Ask for another to start the next one.', { number:text(answer.made.invoice_number) || text(answer.made.id) }));
        const input = object(answer?.invoice);
        if (!Array.isArray(input.line_items) || !input.line_items.length) throw new Error(t('agentic_invoice_empty', 'Choose what to bill, or add a charge, first.'));
        const created = await api.invoices.create(draft.orgId, draft.projectId, input);
        const invoice = object(created?.invoice);
        if (!text(invoice.id)) throw new Error(t('agentic_invoice_not_made', 'The invoice could not be made.'));
        // Recorded on the draft first: the flow's work is done, whatever happens to the email.
        await call(draft, { made:{ id:text(invoice.id), ...(text(invoice.invoice_number) ? { invoice_number:text(invoice.invoice_number) } : {}) } }).then((made) => settle(draft, made)).catch(() => null);
        root.dispatchEvent(new CustomEvent('fm:money:invoice-made', { detail:{ orgId:draft.orgId, projectId:draft.projectId, invoiceId:text(invoice.id) } }));
        if (mode === 'send') {
          await api.invoices.email(draft.orgId, text(invoice.id), { recipient, include_portal_link:!!form?.querySelector('[name=include_portal_link]')?.checked, message:text(form?.querySelector('[name=message]')?.value) });
          ctx?.say?.(SENT);
        } else {
          const link = document.createElement('a');
          link.href = api.invoices.pdfUrl(draft.orgId, text(invoice.id));
          link.download = `${text(invoice.invoice_number || 'invoice').toLowerCase()}.pdf`;
          document.body.appendChild(link); link.click(); link.remove();
          ctx?.say?.(DOWNLOADED);
        }
        draw();
        options.onMade?.();
      } catch (error) {
        note(text(error?.message) || t('agentic_invoice_not_made', 'The invoice could not be made.'), true);
        form?.querySelectorAll('button').forEach((button) => { button.disabled = false; });
      } finally { busy = false; }
    }
    draw();
    load(draft, true).then(draw, () => draw());
    const listener = () => { if (!busy) draw(); };
    draft.listeners.add(listener);
    return {
      refresh(render){ if (text(render?.set?.mode)) mode = text(render.set.mode) === 'download' ? 'download' : 'send'; void load(draft, true).then(draw); },
      destroy(){ gone = true; draft.listeners.delete(listener); }
    };
  }

  const SOURCES = {
    invoice:{
      mount(element, ctx){
        const section = sectionOf(ctx?.widget);
        if (section === 'preview') return mountPreview(element, ctx);
        if (section === 'send') return mountSend(element, ctx);
        return mountEditor(element, ctx);
      },
      // On a phone the invoice and its preview are the full-screen pane; sending on its own sits in the conversation.
      phone:(ref) => (sectionOf(ref) === 'send' ? 'inline' : 'pane'),
      // The agent changed the draft (invoice_flow_set): every widget reads it again.
      apply(render, ctx){ const projectId = projectOf(ctx); if (projectId) void load(draftOf(orgOf(ctx), projectId), true); }
    }
  };

  const A = root.FirstMateAgenticFlow;
  if (typeof A?.registerSource === 'function') for (const [name, definition] of Object.entries(SOURCES)) A.registerSource(name, definition);
  else { const queue = root.__fmAgenticSources = root.__fmAgenticSources || []; for (const entry of Object.entries(SOURCES)) queue.push(entry); }
  root.FirstMateAgenticInvoiceWidgets = { version:VERSION, sources:SOURCES };
})(window);
