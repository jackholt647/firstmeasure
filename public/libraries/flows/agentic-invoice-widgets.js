/* libraries/flows/agentic-invoice-widgets.js
 * Generate Invoice as an agentic flow (GP-390; docs/architecture/flows.md, "Generate Invoice"): the widget source `invoice`
 * for the agentic player (agentic.js loads this file before the conversation draws), over the project's saved invoice draft
 * (POST /v1/payments/.../projects/:projectId/invoices/draft { flow: true }, documents/invoice-assistant.ts). `config.section`:
 *
 *   settings  the invoice form itself: the invoice document's workflow (wfl_invoice) drawn by the document workflow runtime,
 *             as Finances › Generate invoice draws it (GP-104), in the conversation (desktop and phone alike: `inline`).
 *             Each change is saved to the draft (the agent reads and changes the same one); "These look right" says so,
 *             and the flow shows the invoice.
 *   preview   the invoice as the customer gets it, on the other side (a phone's pane), drawn again after every change.
 *   send      sending or downloading it. Send makes the Finances invoice from the draft and emails it; Download makes it and
 *             saves its PDF. Either then says so as the person ("I sent the invoice."), and the flow says what is next.
 *
 * Every widget of a project reads one draft, kept here per project (`drafts`), so a change in the form redraws the invoice.
 */
(function(root){
  'use strict';
  if (root.FirstMateAgenticInvoiceWidgets) return;
  const VERSION = '20261130-gp390';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const clone = (value) => JSON.parse(JSON.stringify(value ?? null));
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return root.PlatformLanguage?.text?.('flows', key, value, values) ?? value; };
  // What the widgets say as the person (documents/invoice-assistant.ts answers them without the model).
  const SETTINGS_DONE = 'These look right';
  const SENT = 'I sent the invoice.', DOWNLOADED = 'I downloaded the invoice.';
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
    .fmai{display:flex;flex-direction:column;gap:12px;box-sizing:border-box;width:100%}
    .fmai-state{padding:18px;color:var(--text-secondary,#667085);font-size:13px;text-align:center}
    .fmai-state.is-error{color:var(--danger,#d92d20)}
    .fmai-settings{border-radius:14px;background:#fff;box-shadow:inset 0 0 0 1px rgba(16,24,40,.08);padding:4px 2px 12px}
    .fmai-settings .fmdw{background:none}
    .fmai-foot{display:flex;align-items:center;justify-content:flex-end;gap:10px;padding:0 12px}
    .fmai-total{margin-right:auto;font-size:13px;color:var(--text-secondary,#475467)}
    .fmai-total strong{color:var(--text-primary,#101828);font-weight:700}
    .fmai-btn{display:inline-flex;align-items:center;gap:7px;border:0;border-radius:9px;padding:9px 16px;font:inherit;font-size:13px;font-weight:650;cursor:pointer;background:var(--primary,#1570ef);color:#fff}
    .fmai-btn.is-second{background:var(--surface,#fff);color:var(--text-primary,#344054);box-shadow:inset 0 0 0 1px var(--border,#d0d5dd)}
    .fmai-btn:disabled{opacity:.55;cursor:default}
    .fmai-folded{display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:12px;background:#f9fafb;color:#344054;font-size:13px;cursor:pointer;box-shadow:inset 0 0 0 1px rgba(16,24,40,.06)}
    .fmai-folded i{color:var(--primary,#1570ef)}
    .fma-wcard:has(>.fmai-card){width:min(560px,100%);padding:0;border:0;background:none;box-shadow:none;cursor:default;border-radius:0}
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

  // ---- settings: the invoice form in the conversation. Its card is a slot; the newest one holds the live form and the
  // earlier ones fold to a line (a tap scrolls to the live one).
  const live = new WeakMap();
  function settingsCard(render, ctx){
    const projectId = projectOf(ctx);
    if (!projectId) return '';
    injectStyles();
    watch(ctx);
    return `<div class="fmai fmai-card" data-fmai-settings data-fmai-project="${esc(projectId)}" data-fmai-org="${esc(orgOf(ctx))}"><div class="fmai-state">${esc(t('agentic_invoice_opening', 'Opening the invoice details…'))}</div></div>`;
  }
  /** The workspace's conversation, watched for settings slots the assistant draws (each redraw draws them again). */
  function watch(ctx){
    const workspace = ctx?.element;
    if (!workspace || live.has(workspace)) { if (workspace) live.get(workspace).ctx = ctx; return; }
    const entry = { ctx, handle:null, slot:null, off:null };
    live.set(workspace, entry);
    const place = () => {
      const slots = [...workspace.querySelectorAll('[data-fmai-settings]')];
      const newest = slots.at(-1) || null;
      slots.forEach((slot) => { if (slot !== newest && !slot.dataset.fmaiFolded) fold(slot, newest); });
      if (newest && newest !== entry.slot) void mountSettings(entry, newest);
    };
    const observer = new MutationObserver(() => requestAnimationFrame(place));
    observer.observe(workspace, { childList:true, subtree:true });
    requestAnimationFrame(place);
    entry.stop = () => { observer.disconnect(); try { entry.handle?.destroy?.(); } catch (_) {} entry.off?.(); };
  }
  function fold(slot, newest){
    slot.dataset.fmaiFolded = '1';
    slot.innerHTML = `<div class="fmai-folded" role="button" tabindex="0"><i class="fas fa-sliders" aria-hidden="true"></i><span>${esc(t('agentic_invoice_details_above', 'Invoice details'))}</span></div>`;
    slot.querySelector('.fmai-folded').addEventListener('click', () => newest?.scrollIntoView?.({ behavior:'smooth', block:'center' }));
  }
  async function mountSettings(entry, slot){
    try { entry.handle?.destroy?.(); } catch (_) {}
    entry.off?.();
    entry.handle = null; entry.slot = slot;
    const draft = draftOf(text(slot.dataset.fmaiOrg), text(slot.dataset.fmaiProject));
    try {
      const [W] = await Promise.all([runtime(), load(draft)]);
      if (entry.slot !== slot || !slot.isConnected) return;
      const workflow = object(draft.answer?.workflow);
      if (!W || !Array.isArray(workflow.steps) || !workflow.steps.length) throw new Error(t('agentic_invoice_no_form', 'The invoice form could not be loaded. Reload the page and try again.'));
      if (draft.answer?.made && !draft.timer) slot.dataset.fmaiMade = '1';
      slot.innerHTML = `<div class="fmai-settings"><div data-fmai-form></div><div class="fmai-foot"><span class="fmai-total">${esc(t('agentic_invoice_total', 'Total'))} <strong data-fmai-total>${money(object(object(object(draft.answer?.resolved).scope).params).billing?.total_cents)}</strong></span><button type="button" class="fmai-btn" data-fmai-done>${esc(t('agentic_invoice_done', SETTINGS_DONE))}</button></div></div>`;
      entry.handle = W.mount(slot.querySelector('[data-fmai-form]'), {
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
      const total = () => { const node = slot.querySelector('[data-fmai-total]'); if (node) node.textContent = money(object(object(object(draft.answer?.resolved).scope).params).billing?.total_cents); };
      // The agent changed it (a reply's render): the form takes the saved values.
      const seen = { version:draft.version };
      const listener = () => {
        total();
        if (draft.timer || draft.saving || draft.version === seen.version) return;
        seen.version = draft.version;
        try { entry.handle?.refresh?.({ params:clone(draft.params || {}) }); } catch (_) {}
      };
      draft.listeners.add(listener);
      entry.off = () => draft.listeners.delete(listener);
      slot.querySelector('[data-fmai-done]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        if (entry.handle?.validate && !entry.handle.validate()) return;
        button.disabled = true;
        try { await current(draft); entry.ctx?.say?.(SETTINGS_DONE); }
        catch (error) { button.disabled = false; (root.Portal?.ui?.showToast || console.warn)(text(error?.message) || t('agentic_invoice_save_failed', 'The invoice could not be saved.'), 'error'); }
      });
    } catch (error) {
      if (entry.slot === slot) slot.innerHTML = `<div class="fmai-state is-error">${esc(text(error?.message) || t('agentic_invoice_unavailable', 'Invoices are not available here. Reload the page and try again.'))}</div>`;
    }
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
  function mountSend(element, ctx){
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
          : `<button type="submit" class="fmai-btn" ${made ? 'disabled' : ''}><i class="fas fa-download" aria-hidden="true"></i>${esc(t('agentic_invoice_download', 'Download'))}</button><button type="button" class="fmai-btn is-second" data-fmai-mode="send">${esc(t('agentic_invoice_email_instead', 'Email it instead'))}</button>`}</div>
        <p class="fmai-note" data-fmai-note hidden></p>
      </form>`;
      element.querySelector('[data-fmai-mode]')?.addEventListener('click', (event) => { mode = event.currentTarget.dataset.fmaiMode; draw(); });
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
        // The form lives in the conversation (its card); shown on the other side, it says where it is.
        injectStyles();
        element.innerHTML = `<div class="fmai-state">${esc(t('agentic_invoice_details_in_chat', 'The invoice details are in the conversation.'))}</div>`;
        return { refresh(){}, destroy(){} };
      },
      // The invoice form is in the conversation, on a desktop as on a phone (Jack, GP-390).
      inline:(ref) => sectionOf(ref) === 'settings',
      // On a phone the invoice is the one full-screen pane; sending sits in the conversation.
      phone:(ref) => (sectionOf(ref) === 'preview' ? 'pane' : 'inline'),
      card(render, ctx){ return sectionOf(ctx?.widget) === 'settings' ? settingsCard(render, ctx) : ''; },
      // The agent changed the draft (invoice_flow_set): every widget reads it again.
      apply(render, ctx){ const projectId = projectOf(ctx); if (projectId) void load(draftOf(orgOf(ctx), projectId), true); }
    }
  };

  const A = root.FirstMateAgenticFlow;
  if (typeof A?.registerSource === 'function') for (const [name, definition] of Object.entries(SOURCES)) A.registerSource(name, definition);
  else { const queue = root.__fmAgenticSources = root.__fmAgenticSources || []; for (const entry of Object.entries(SOURCES)) queue.push(entry); }
  root.FirstMateAgenticInvoiceWidgets = { version:VERSION, sources:SOURCES };
})(window);
