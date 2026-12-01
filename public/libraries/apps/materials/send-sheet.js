/* The quick Send sheet for a materials list or a work order, on a phone (GP-399, GP-407).
 *
 * It opens straight into the drafted email to one person with the list's PDF attached: To (prefilled, with the
 * suggestions as chips), Subject, the message and the attachment, and one primary Send. Beside it: Pick items (leave
 * some out; the host composes the email again), PDF, Checklist and Share (the phone's own share sheet with the PDF).
 * The sheet is the window manager's phone sheet (FirstMateWindows.attach with mobileSheet, window-manager/README.md):
 * dragging it down, tapping the page above it and its X close it; Escape and the phone's back control
 * (Portal.navigation.steps) close it too, and Back from Pick items returns to the email first. Drawn once and updated
 * in place. The Ops tab passes in a small host object (see openSendSheet); the sheet sends nothing itself. */
const base = new URL('./', import.meta.url);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (value) => String(value ?? '').trim();
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const addresses = (value) => clean(value).split(/[,;]+/).map(clean).filter(Boolean);
const quantity = (item) => [item.quantity ?? item.qty, item.unit].map(clean).filter(Boolean).join(' ');

function styles(doc) {
  if (doc.getElementById('fmss-styles')) return;
  const el = doc.createElement('style'); el.id = 'fmss-styles';
  el.textContent = `
  .fmss{color:#101828;background:#fff}
  .fmss .fmss-head{gap:10px;min-height:52px;padding:12px 10px 8px 16px;border-bottom:1px solid #eaecf0}
  .fmss .fmss-title{flex:1;min-width:0;margin:0;font-size:16px;font-weight:700;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .fmss .fm-window-controls button{width:40px;height:40px;font-size:16px;border-radius:10px}
  .fmss[data-window-mobile=false] .fm-window-controls button:not([data-window-action=close]){display:none!important}
  .fmss-main{flex:1;min-height:0;display:flex;flex-direction:column}
  .fmss-scroll{flex:1;min-height:0;display:flex;flex-direction:column;overflow-y:auto;overscroll-behavior:contain}
  .fmss-compose{flex:1 0 auto;display:flex;flex-direction:column}
  .fmss-row{display:flex;align-items:center;gap:10px;min-height:48px;padding:4px 16px;border-bottom:1px solid #f2f4f7;font-size:14px}
  .fmss-label{flex:none;width:58px;font-size:13px;color:#667085}
  .fmss-row input{flex:1;min-width:0;height:40px;border:0;outline:0;background:transparent;color:#101828;font:inherit;font-size:15px;padding:0}
  .fmss-row input.is-invalid{color:#b42318}
  .fmss-chips{display:flex;gap:6px;overflow-x:auto;padding:8px 16px;border-bottom:1px solid #f2f4f7;scrollbar-width:none}.fmss-chips::-webkit-scrollbar{display:none}
  .fmss-chip{flex:none;display:inline-flex;align-items:center;gap:6px;height:36px;max-width:220px;padding:0 13px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#344054;font:inherit;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .fmss-chip[aria-pressed=true]{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary-readable,var(--primary,#d93025))}
  .fmss-file{flex:0 1 auto;min-width:0;display:inline-flex;align-items:center;gap:7px;height:36px;padding:0 13px;border:1px solid #e4e7ec;border-radius:999px;background:#f9fafb;color:#344054;font:inherit;font-size:13px;font-weight:600;cursor:pointer}
  .fmss-file span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fmss-file i{color:#d92d20}
  .fmss-message{display:block;flex:1 0 auto;width:100%;min-height:180px;box-sizing:border-box;border:0;outline:0;resize:none;padding:14px 16px;font:inherit;font-size:15px;line-height:1.45;color:#101828;background:#fff}
  .fmss [hidden]{display:none!important}
  .fmss-pick-top{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:10px;min-height:48px;padding:4px 8px 4px 16px;background:#fff;border-bottom:1px solid #eaecf0;font-size:13px;color:#475467}
  .fmss-pick-top strong{flex:1;color:#101828;font-size:14px}
  .fmss-link{height:40px;padding:0 12px;border:0;border-radius:10px;background:transparent;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:14px;font-weight:700;cursor:pointer}
  .fmss-check{display:flex;align-items:center;gap:12px;min-height:48px;padding:4px 16px;border-bottom:1px solid #f2f4f7;font-size:14px;cursor:pointer}
  .fmss-check input{flex:none;width:20px;height:20px;margin:0;accent-color:var(--primary,#d93025)}
  .fmss-check span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .fmss-check em{flex:none;font-style:normal;color:#475467;font-variant-numeric:tabular-nums}
  .fmss-check.is-list{background:#f9fafb;font-weight:700}
  .fmss-check.is-item{padding-left:24px}
  .fmss-pick-empty{padding:24px 16px;color:#667085;font-size:14px;text-align:center}
  .fmss-foot{flex:none;display:grid;gap:10px;padding:12px 16px calc(12px + env(safe-area-inset-bottom,0px));border-top:1px solid #eaecf0;background:#fff}
  .fmss-send{display:flex;align-items:center;justify-content:center;gap:9px;height:44px;border:1px solid var(--primary,#d93025);border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-size:15px;font-weight:700;cursor:pointer}
  .fmss-send:disabled{opacity:.5;cursor:not-allowed}
  .fmss-tag{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;background:rgba(255,255,255,.22);font-size:11px;font-weight:700;letter-spacing:.02em}
  .fmss-more{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
  .fmss-act{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;height:52px;padding:0 4px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;font:inherit;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}
  .fmss-act i{font-size:15px}.fmss-act span{max-width:100%;overflow:hidden;text-overflow:ellipsis}
  .fmss-act[aria-pressed=true]{border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.06)}
  .fmss-act:disabled{opacity:.5;cursor:not-allowed}
  .fmss [aria-busy=true]{cursor:progress}
  @media (hover:hover){.fmss-act:hover:not(:disabled),.fmss-chip:hover{background:#f2f4f7}.fmss-send:hover:not(:disabled){filter:brightness(.94)}}`;
  doc.head.append(el);
}

/** The window manager in the page the sheet opens in; loaded there when that page has none yet. */
function windowManager(view) {
  if (view.FirstMateWindows) return Promise.resolve(view.FirstMateWindows);
  const doc = view.document;
  return new Promise((resolve, reject) => {
    const script = doc.createElement('script');
    script.src = new URL('../../window-manager/window-manager.js', base).href;
    script.onload = () => view.FirstMateWindows ? resolve(view.FirstMateWindows) : reject(Error('The sheet could not load.'));
    script.onerror = () => reject(Error('The sheet could not load.'));
    doc.head.append(script);
  });
}

/**
 * Opens the Send sheet and returns { close() }.
 * host = {
 *   kind: 'material' | 'labor', title,
 *   lists: [{ id, title, items: [{ id, name, quantity, unit }] }],   // all items start selected
 *   recipients: [{ name, email }],                                   // the first is the default To
 *   subject, text, compose(selection) -> { subject, text },         // selection = { listIds, itemIds }
 *   canEmail, setupEmail(), sendEmail({ to, subject, text, selection }) -> Promise,
 *   pdf(selection) -> Promise<{ blob, fileName }>, openPdf(selection), openChecklist(selection),
 *   toast(title, message, ok), container, fileName?: string | (selection) => string, onClose?()
 * }
 */
export function openSendSheet(host = {}) {
  const container = host.container || document.body;
  const doc = container.ownerDocument || document;
  const view = doc.defaultView || window;
  const lists = (Array.isArray(host.lists) ? host.lists : []).map((list) => ({ id: clean(list.id), title: clean(list.title), items: (Array.isArray(list.items) ? list.items : []).filter((item) => clean(item?.id)) }));
  const recipients = (Array.isArray(host.recipients) ? host.recipients : []).filter((entry) => clean(entry?.email));
  const kindNoun = host.kind === 'labor' ? 'work order' : 'materials list';
  const title = clean(host.title) || (host.kind === 'labor' ? 'Send work order' : 'Send materials list');
  const toast = (heading, message, ok) => { try { host.toast?.(heading, message, ok); } catch (_) {} };
  const errorText = (error) => clean(error?.message) || 'Something went wrong. Try again.';

  // What is picked: every item to begin with; an empty list counts as picked until it is unticked.
  const itemKey = (list, item) => `${list.id}\u0000${clean(item.id)}`;
  const picked = new Set(lists.flatMap((list) => list.items.map((item) => itemKey(list, item))));
  const emptyPicked = new Set(lists.filter((list) => !list.items.length).map((list) => list.id));
  const total = lists.reduce((sum, list) => sum + list.items.length, 0);
  const listPicked = (list) => list.items.length ? list.items.filter((item) => picked.has(itemKey(list, item))).length : (emptyPicked.has(list.id) ? 1 : 0);
  function selection() {
    const listIds = lists.filter((list) => listPicked(list) > 0).map((list) => list.id);
    const itemIds = [...new Set(lists.flatMap((list) => list.items.filter((item) => picked.has(itemKey(list, item))).map((item) => clean(item.id))))];
    return { listIds, itemIds };
  }
  const nothingPicked = () => !selection().listIds.length;
  const fileName = () => {
    const named = typeof host.fileName === 'function' ? host.fileName(selection()) : host.fileName;
    if (clean(named)) return clean(named);
    const chosen = lists.filter((list) => listPicked(list) > 0);
    const stem = chosen.length === 1 && chosen[0].title ? chosen[0].title : (host.kind === 'labor' ? 'Work order' : 'Materials list');
    return `${stem}.pdf`;
  };

  let closed = false, win = null;
  styles(doc);
  const element = doc.createElement('aside');
  element.className = 'fmss';
  element.dataset.fmss = host.kind === 'labor' ? 'labor' : 'material';
  element.hidden = true;
  const actions = [
    ['pick', 'fa-list-check', 'Pick items'],
    ['pdf', 'fa-file-pdf', 'PDF'],
    ['checklist', 'fa-square-check', 'Checklist'],
    ['share', 'fa-share-nodes', 'Share']
  ];
  element.innerHTML = `<header class="fmss-head"><h2 class="fmss-title">${esc(title)}</h2></header>
    <div class="fmss-main">
      <div class="fmss-scroll">
        <section class="fmss-compose" data-fmss-compose>
          <label class="fmss-row"><span class="fmss-label">To</span><input type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" data-fmss-to placeholder="Email address" aria-label="Send to"></label>
          <div class="fmss-chips" data-fmss-chips role="group" aria-label="Suggested">${recipients.map((entry, index) => `<button type="button" class="fmss-chip" data-fmss-recipient="${index}" aria-pressed="false" title="${esc(entry.email)}">${esc(clean(entry.name) || entry.email)}</button>`).join('')}</div>
          <label class="fmss-row"><span class="fmss-label">Subject</span><input type="text" data-fmss-subject aria-label="Subject"></label>
          <div class="fmss-row"><span class="fmss-label">Attached</span><button type="button" class="fmss-file" data-fmss-file title="Open the PDF"><i class="fas fa-file-pdf" aria-hidden="true"></i><span data-fmss-file-name></span></button></div>
          <textarea class="fmss-message" data-fmss-text rows="8" aria-label="Message"></textarea>
        </section>
        <section class="fmss-pick" data-fmss-pick hidden>
          <div class="fmss-pick-top"><strong data-fmss-pick-count></strong><button type="button" class="fmss-link" data-fmss-pick-all></button><button type="button" class="fmss-link" data-fmss-pick-done>Done</button></div>
          ${lists.length ? lists.map((list, listIndex) => `${lists.length > 1 || !list.items.length ? `<label class="fmss-check is-list"><input type="checkbox" data-fmss-list="${listIndex}"><span>${esc(list.title || kindNoun)}</span><em data-fmss-list-count="${listIndex}"></em></label>` : ''}${list.items.map((item, itemIndex) => `<label class="fmss-check${lists.length > 1 ? ' is-item' : ''}"><input type="checkbox" data-fmss-item="${listIndex}:${itemIndex}"><span>${esc(clean(item.name) || 'Item')}</span><em>${esc(quantity(item))}</em></label>`).join('')}`).join('') : `<p class="fmss-pick-empty">Nothing on this ${esc(kindNoun)} yet.</p>`}
        </section>
      </div>
      <footer class="fmss-foot">
        <button type="button" class="fmss-send" data-fmss-send><i class="fas fa-paper-plane" aria-hidden="true"></i><span>Send</span><span class="fmss-tag" data-fmss-setup hidden>Set up</span></button>
        <div class="fmss-more">${actions.map(([action, icon, label]) => `<button type="button" class="fmss-act" data-fmss-action="${action}"${action === 'pick' ? ' aria-pressed="false"' : ''}><i class="fas ${icon}" aria-hidden="true"></i><span>${label}</span></button>`).join('')}</div>
      </footer>
    </div>`;
  container.append(element);
  const $ = (selector) => element.querySelector(selector);
  const to = $('[data-fmss-to]'), subject = $('[data-fmss-subject]'), text = $('[data-fmss-text]');
  const send = $('[data-fmss-send]'), compose = $('[data-fmss-compose]'), pick = $('[data-fmss-pick]');
  const pickButton = element.querySelector('[data-fmss-action="pick"]');

  // ---- the email: prefilled from the host, then the person's own; Pick items composes again what they left alone
  const edited = { subject: false, text: false };
  to.value = clean(recipients[0]?.email);
  subject.value = clean(host.subject);
  text.value = String(host.text ?? '');
  let composing = 0;
  async function recompose() {
    if (typeof host.compose !== 'function') return;
    const turn = ++composing;
    try {
      const next = await host.compose(selection());
      if (turn !== composing || closed || !next) return;
      if (!edited.subject && next.subject != null) subject.value = clean(next.subject);
      if (!edited.text && next.text != null) text.value = String(next.text);
    } catch (error) { toast('Could not update the email', errorText(error), false); }
  }
  if (!host.subject && !host.text) void recompose();
  subject.addEventListener('input', () => { edited.subject = true; });
  text.addEventListener('input', () => { edited.text = true; });
  function syncRecipients() {
    const current = addresses(to.value).map((value) => value.toLowerCase());
    element.querySelectorAll('[data-fmss-recipient]').forEach((chip) => {
      const pressed = String(current.includes(clean(recipients[Number(chip.dataset.fmssRecipient)]?.email).toLowerCase()));
      if (chip.getAttribute('aria-pressed') !== pressed) chip.setAttribute('aria-pressed', pressed);
    });
    $('[data-fmss-chips]').hidden = !recipients.length;
    to.classList.remove('is-invalid');
  }
  to.addEventListener('input', syncRecipients);
  element.querySelectorAll('[data-fmss-recipient]').forEach((chip) => chip.addEventListener('click', () => {
    to.value = clean(recipients[Number(chip.dataset.fmssRecipient)]?.email);
    syncRecipients();
  }));

  // ---- Pick items
  function syncPick() {
    const count = lists.reduce((sum, list) => sum + list.items.filter((item) => picked.has(itemKey(list, item))).length, 0);
    lists.forEach((list, listIndex) => {
      const box = element.querySelector(`[data-fmss-list="${listIndex}"]`);
      const on = listPicked(list);
      if (box) {
        box.checked = list.items.length ? on === list.items.length : on > 0;
        box.indeterminate = !!list.items.length && on > 0 && on < list.items.length;
        const label = element.querySelector(`[data-fmss-list-count="${listIndex}"]`);
        if (label) label.textContent = list.items.length ? `${on}/${list.items.length}` : '';
      }
      list.items.forEach((item, itemIndex) => {
        const input = element.querySelector(`[data-fmss-item="${listIndex}:${itemIndex}"]`);
        if (input) input.checked = picked.has(itemKey(list, item));
      });
    });
    $('[data-fmss-pick-count]').textContent = total ? `${count} of ${total} items` : `${selection().listIds.length} of ${lists.length} lists`;
    const all = total ? count === total : emptyPicked.size === lists.length;
    $('[data-fmss-pick-all]').textContent = all ? 'None' : 'All';
    pickButton.querySelector('span').textContent = total && count < total ? `${count} of ${total}` : 'Pick items';
    $('[data-fmss-file-name]').textContent = fileName();
    syncSend();
  }
  function pickChanged() { syncPick(); void recompose(); }
  element.querySelectorAll('[data-fmss-item]').forEach((input) => input.addEventListener('change', () => {
    const [listIndex, itemIndex] = input.dataset.fmssItem.split(':').map(Number);
    const key = itemKey(lists[listIndex], lists[listIndex].items[itemIndex]);
    if (input.checked) picked.add(key); else picked.delete(key);
    pickChanged();
  }));
  element.querySelectorAll('[data-fmss-list]').forEach((input) => input.addEventListener('change', () => {
    const list = lists[Number(input.dataset.fmssList)];
    if (!list.items.length) { if (input.checked) emptyPicked.add(list.id); else emptyPicked.delete(list.id); }
    list.items.forEach((item) => { if (input.checked) picked.add(itemKey(list, item)); else picked.delete(itemKey(list, item)); });
    pickChanged();
  }));
  $('[data-fmss-pick-all]').addEventListener('click', () => {
    const all = $('[data-fmss-pick-all]').textContent === 'All';
    lists.forEach((list) => {
      if (!list.items.length) { if (all) emptyPicked.add(list.id); else emptyPicked.delete(list.id); }
      list.items.forEach((item) => { if (all) picked.add(itemKey(list, item)); else picked.delete(itemKey(list, item)); });
    });
    pickChanged();
  });
  let picking = false;
  function setPicking(on) {
    picking = on;
    compose.hidden = on;
    pick.hidden = !on;
    pickButton.setAttribute('aria-pressed', String(on));
    $('.fmss-scroll').scrollTop = 0;
    back?.depth(on ? 2 : 1);
  }
  $('[data-fmss-pick-done]').addEventListener('click', () => setPicking(false));

  // ---- the actions: busy while they run, errors to the host's toast
  async function busy(button, run) {
    if (button.getAttribute('aria-busy') === 'true') return;
    const icon = button.querySelector('i'), was = icon?.className;
    button.setAttribute('aria-busy', 'true');
    button.disabled = true;
    if (icon) icon.className = 'fas fa-spinner fa-spin';
    try { await run(); } finally {
      if (!closed) {
        button.removeAttribute('aria-busy');
        if (icon) icon.className = was;
        syncSend();
        if (button !== send) button.disabled = false;
      }
    }
  }
  function syncSend() {
    const empty = nothingPicked();
    send.disabled = empty || send.getAttribute('aria-busy') === 'true';
    send.title = empty ? 'Pick at least one item to send' : (host.canEmail === false ? 'Set up email to send from FirstMate' : '');
    $('[data-fmss-setup]').hidden = host.canEmail !== false;
  }
  send.addEventListener('click', () => busy(send, async () => {
    if (host.canEmail === false) {
      try { await host.setupEmail?.(); } catch (error) { toast('Email is not set up', errorText(error), false); }
      return;
    }
    const recipientsTo = addresses(to.value);
    if (!recipientsTo.length || recipientsTo.some((value) => !EMAIL.test(value))) {
      to.classList.add('is-invalid');
      if (picking) setPicking(false);
      to.focus();
      toast('Who should get it?', recipientsTo.length ? 'Check the email address in To.' : 'Add an email address in To.', false);
      return;
    }
    try {
      await host.sendEmail({ to: recipientsTo.join(', '), subject: clean(subject.value), text: text.value, selection: selection() });
      toast('Sent', `The ${kindNoun} went to ${recipientsTo.join(', ')}.`, true);
      close();
    } catch (error) { toast('Could not send', errorText(error), false); }
  }));

  // The PDF for Share, kept per selection so a second tap shares at once (the share sheet needs a fresh tap).
  let pdfCache = null;
  function pdfFor(current) {
    const key = JSON.stringify(current);
    if (pdfCache?.key !== key) pdfCache = { key, promise: Promise.resolve().then(() => host.pdf(current)) };
    pdfCache.promise.catch(() => { if (pdfCache?.key === key) pdfCache = null; });
    return pdfCache.promise;
  }
  function download(blob, name) {
    const url = view.URL.createObjectURL(blob);
    const link = doc.createElement('a');
    link.href = url; link.download = name; link.rel = 'noopener';
    doc.body.append(link); link.click(); link.remove();
    view.setTimeout(() => view.URL.revokeObjectURL(url), 30000);
  }
  async function share() {
    const current = selection();
    const result = await pdfFor(current);
    const name = clean(result?.fileName) || fileName();
    const nav = view.navigator;
    const file = result?.blob ? new view.File([result.blob], name, { type: 'application/pdf' }) : null;
    const shareTitle = clean(subject.value) || title;
    try {
      if (file && nav.canShare?.({ files: [file] })) { await nav.share({ files: [file], title: shareTitle }); return; }
      if (typeof nav.share === 'function') { await nav.share({ title: shareTitle, text: text.value || shareTitle }); return; }
    } catch (error) {
      if (error?.name === 'AbortError') return;
      if (error?.name === 'NotAllowedError') { toast('The PDF is ready', 'Tap Share again to share it.', true); return; }
      throw error;
    }
    if (result?.blob) download(result.blob, name);
    else throw Error('The PDF could not be made.');
  }
  const run = {
    pick: () => setPicking(!picking),
    pdf: (button) => busy(button, async () => { try { await host.openPdf?.(selection()); } catch (error) { toast('Could not open the PDF', errorText(error), false); } }),
    checklist: (button) => busy(button, async () => { try { await host.openChecklist?.(selection()); } catch (error) { toast('Could not open the checklist', errorText(error), false); } }),
    share: (button) => busy(button, async () => { try { await share(); } catch (error) { toast('Could not share', errorText(error), false); } })
  };
  element.querySelectorAll('[data-fmss-action]').forEach((button) => button.addEventListener('click', () => {
    if (button.dataset.fmssAction !== 'pick' && nothingPicked()) { toast('Nothing picked', 'Pick at least one item first.', false); return; }
    void run[button.dataset.fmssAction](button);
  }));
  $('[data-fmss-file]').addEventListener('click', (event) => run.pdf(event.currentTarget));

  syncRecipients();
  syncPick();

  // ---- the sheet: the window manager's phone sheet; Escape and the phone's back control close it too
  const back = view.Portal?.navigation?.steps?.({ onBack: (count) => {
    for (let n = 0; n < count && !closed; n += 1) { if (picking) setPicking(false); else close(); }
  } }) || null;
  back?.depth(1);
  const onKey = (event) => {
    if (event.key !== 'Escape' || closed || !element.isConnected) return;
    // Caught on the window before the page's modal stack, which would otherwise close the project window (GP-22).
    event.preventDefault();
    event.stopImmediatePropagation();
    if (picking) setPicking(false); else close();
  };
  view.addEventListener('keydown', onKey, true);
  function close() {
    if (closed) return;
    closed = true;
    composing += 1;
    view.removeEventListener('keydown', onKey, true);
    void back?.release();
    try { win?.setVisible(false); win?.destroy(); } catch (_) {}
    element.remove();
    try { host.onClose?.(); } catch (_) {}
  }
  windowManager(view).then((windows) => {
    if (closed) return;
    win = windows.attach({
      element,
      header: $('.fmss-head'),
      title: $('.fmss-title'),
      body: $('.fmss-main'),
      host: container,
      name: 'send-sheet',
      label: title,
      mode: 'floating',
      width: 420,
      height: 640,
      minWidth: 320,
      minHeight: 420,
      mobileSheet: true,
      titleMenu: false,
      allowFullscreen: false,
      // Dragged down, the page above it tapped or its X: the sheet goes.
      onClose: close
    });
    win.setVisible(true);
    win.focus?.();
  }).catch((error) => { toast('Could not open Send', errorText(error), false); close(); });

  return { close };
}
