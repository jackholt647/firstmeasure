/* Send a materials list or a work order (GP-399, GP-407): the quick Send sheet on a phone, the Send dialog on a desktop.
 *
 * Both open straight into the drafted email to one person with the list's PDF attached: To (prefilled, with the
 * suggestions as chips), Subject, the message and the attachment, and one primary Send. Both share one draft (what is
 * picked, the email, sending, the PDF); only the chrome differs.
 * - openSendSheet: the window manager's phone sheet (FirstMateWindows.attach with mobileSheet, window-manager/README.md).
 *   Beside Send: Pick items (leave some out; the host composes the email again), PDF, Checklist and Share (the phone's
 *   own share sheet with the PDF). Dragging it down, tapping the page above it and its X close it; Escape and the
 *   phone's back control (Portal.navigation.steps) close it too, and from Pick items they return to the email first.
 * - openSendDialog: the desktop dialog, laid out like the material order dialog (materials/project.js
 *   renderOrderDialog): the lists to send on the left (each with its items), a divider to resize, and tabs in the header
 *   beside the X: Email (Copy, Send), the PDF (Download) and Checklist (Open checklist).
 * Drawn once and updated in place. The Ops tab passes in a small host object (see openSendSheet); nothing here sends,
 * renders a PDF or makes a checklist itself. */
const base = new URL('./', import.meta.url);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (value) => String(value ?? '').trim();
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const addresses = (value) => clean(value).split(/[,;]+/).map(clean).filter(Boolean);
// Checklists off, or offered and not started yet (GP-416): its button stays in place but cannot be used.
const CHECKLISTS_OFF = 'Turn on Checklists to make a checklist from this';
function checklistUsable(host, button) {
  if (host.canChecklist !== false || !button) return;
  button.disabled = true;
  button.title = CHECKLISTS_OFF;
  button.setAttribute('aria-disabled', 'true');
}
const quantity = (item) => [item.quantity ?? item.qty, item.unit].map(clean).filter(Boolean).join(' ');

function styles(doc) {
  if (doc.getElementById('fmss-styles')) return;
  const el = doc.createElement('style'); el.id = 'fmss-styles';
  el.textContent = `
  .fmss{color:#101828;background:#fff}
  .fmss [hidden],.ms-modal [hidden]{display:none!important}
  .fmss [aria-busy=true],.ms-modal [aria-busy=true]{cursor:progress}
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
  @media (hover:hover){.fmss-act:hover:not(:disabled),.fmss-chip:hover{background:#f2f4f7}.fmss-send:hover:not(:disabled){filter:brightness(.94)}}
  /* The desktop dialog: the material order dialog's look (materials/project.js .mt-modal, .mt-order-*). */
  dialog.ms-modal{position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:transparent;overflow:hidden;color:#101828}
  dialog.ms-modal[open]{display:grid;place-items:center}
  dialog.ms-modal::backdrop{background:rgba(15,23,42,.48);backdrop-filter:blur(5px)}
  .ms-backdrop-hit{position:absolute;inset:0;z-index:0}
  .ms-shell{position:relative;z-index:1;width:min(1120px,calc(100vw - 48px));height:min(760px,calc(100vh - 48px));display:grid;grid-template-rows:auto minmax(0,1fr);background:#fff;border:1px solid rgba(15,23,42,.1);border-radius:16px;box-shadow:0 30px 90px rgba(15,23,42,.3);overflow:hidden}
  .ms-head{display:flex;align-items:center;gap:12px;padding:14px 18px;border-bottom:1px solid #eaecf0}
  .ms-head h2{flex:1;min-width:0;margin:0;font-size:20px;font-weight:700;color:#101828;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ms-head h2:focus{outline:none}
  .ms-tabs{flex:none;display:flex;gap:6px}
  .ms-tabs button{display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 14px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#475467;font:inherit;font-size:12px;font-weight:600;cursor:pointer}
  .ms-tabs button:hover{border-color:#98a2b3}
  .ms-tabs button[aria-selected=true]{color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 1px 2px rgba(16,24,40,.12),inset 0 0 0 1px rgba(var(--primary-rgb,217,48,37),.35)}
  .ms-close{flex:none;width:34px;height:34px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#475467;cursor:pointer}
  .ms-content{min-height:0;display:grid;grid-template-columns:var(--ms-left,340px) 14px minmax(0,1fr);padding:16px;gap:0}
  .ms-left{min-width:0;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:10px;padding-right:2px}
  .ms-left-top{display:flex;align-items:center;gap:8px;font-size:12px;color:#475467}.ms-left-top strong{flex:1;font-size:13px;color:#101828}
  .ms-left .fmss-link{height:30px;padding:0 8px;font-size:12px}
  .ms-tile{border:1px solid #e4e7ec;border-radius:10px;background:#fff;overflow:hidden}
  .ms-tile.is-picked{border-color:color-mix(in srgb,var(--primary,#d93025) 45%,#d0d5dd);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--primary,#d93025) 14%,transparent)}
  .ms-left .fmss-check{min-height:36px;padding:4px 10px;gap:9px;font-size:13px}
  .ms-left .fmss-check:last-child{border-bottom:0}
  .ms-left .fmss-check input{width:16px;height:16px}
  .ms-left .fmss-check.is-list{background:#f9fafb;border-bottom:1px solid #eaecf0}
  .ms-left .fmss-check.is-item{padding-left:20px}
  .ms-divider{position:relative;align-self:stretch;padding:0;border:0;background:transparent;cursor:col-resize;touch-action:none}
  .ms-divider::after{content:'';position:absolute;top:6px;bottom:6px;left:6px;width:2px;border-radius:2px;background:#e4e7ec;transition:background .12s}
  .ms-divider:hover::after,.ms-divider:focus-visible::after,.ms-divider.is-dragging::after{background:var(--primary,#d93025)}
  .ms-right{min-width:0;min-height:0;display:flex;flex-direction:column;gap:10px}
  .ms-panel{flex:1 1 0;min-height:0;display:flex;flex-direction:column}
  .ms-modal .fmss-compose{flex:1 1 0;min-height:0;border:1px solid #e4e7ec;border-radius:11px;overflow:hidden}
  .ms-modal .fmss-row{min-height:40px;padding:4px 12px;font-size:13px}
  .ms-modal .fmss-label{width:64px;font-size:12px}
  .ms-modal .fmss-row input{height:30px;font-size:13px}
  .ms-modal .fmss-row input[data-fmss-to]{flex:0 1 280px;border:1px solid #d0d5dd;border-radius:7px;padding:0 9px}
  .ms-modal .fmss-row input[data-fmss-to]:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.12)}
  .ms-modal .fmss-row input[data-fmss-subject]{font-weight:600}
  .ms-modal .fmss-chips{flex:none;padding:0 12px 8px 86px;margin-top:-4px}
  .ms-modal .fmss-row:has(+ .fmss-chips:not([hidden])){border-bottom:0}
  .ms-modal .fmss-chip,.ms-modal .fmss-file{height:28px;padding:0 10px;font-size:12px}
  .ms-modal .fmss-message{flex:1 1 auto;min-height:0;padding:18px 20px;font-size:13px;line-height:1.6;color:#344054}
  .ms-preview{flex:1 1 0;min-height:0;border:1px solid #d0d5dd;border-radius:11px;background:#eaecf0;overflow:hidden;display:grid}
  .ms-preview iframe{width:100%;height:100%;border:0;background:#fff}
  .ms-note{margin:auto;padding:24px;color:#667085;font-size:13px;text-align:center}
  .ms-checklist{flex:1 1 0;min-height:0;overflow:auto;border:1px solid #e4e7ec;border-radius:11px;background:#fff;padding:6px 0}
  .ms-checklist h3{margin:10px 14px 4px;font-size:12px;font-weight:700;color:#475467;text-transform:uppercase;letter-spacing:.03em}
  .ms-checklist p{display:flex;align-items:center;gap:10px;margin:0;min-height:36px;padding:4px 14px;border-bottom:1px solid #f2f4f7;font-size:13px}
  .ms-checklist p i{color:#98a2b3}.ms-checklist p span{flex:1;min-width:0}.ms-checklist p em{font-style:normal;color:#475467}
  .ms-foot{flex:none;display:flex;justify-content:flex-end;align-items:center;gap:8px}
  .ms-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:34px;padding:0 14px;border:1px solid rgba(15,23,42,.12);border-radius:8px;background:#fff;color:#344054;font:inherit;font-size:12px;font-weight:900;cursor:pointer;transition:.16s ease}
  .ms-btn:hover:not(:disabled){border-color:rgba(var(--primary-rgb,217,48,37),.28);color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 6px 16px rgba(15,23,42,.08)}
  .ms-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
  .ms-btn.primary:hover:not(:disabled){color:var(--on-primary,#fff);filter:brightness(.94)}
  .ms-btn:disabled{opacity:.55;cursor:not-allowed}
  .ms-setup-wrap{position:relative;display:inline-flex}
  .ms-setup-pill{position:absolute;top:-9px;right:-8px;z-index:1;border:1px solid #f2ca72;border-radius:20px;background:#fff0cb;color:#794c00;padding:0 5px;font:inherit;font-size:9px;font-weight:700;line-height:14px;white-space:nowrap;box-shadow:0 1px 2px rgba(16,24,40,.12);cursor:pointer}
  .ms-setup-pill:hover{background:#ffe6a8}`;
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

// ---- what both views share: the host's lists and suggestions, made safe to draw
function model(host) {
  const lists = (Array.isArray(host.lists) ? host.lists : []).map((list) => ({ id: clean(list.id), title: clean(list.title), items: (Array.isArray(list.items) ? list.items : []).filter((item) => clean(item?.id)) }));
  const recipients = (Array.isArray(host.recipients) ? host.recipients : []).filter((entry) => clean(entry?.email));
  const labor = host.kind === 'labor';
  return {
    lists, recipients, labor,
    noun: labor ? 'work order' : 'materials list',
    document: labor ? 'Work order' : 'Materials list',
    title: clean(host.title) || (labor ? 'Send work order' : 'Send materials list')
  };
}
// The email's fields, the same in both views (data-fmss-*; draft() binds them).
function emailFields(m) {
  return `<label class="fmss-row"><span class="fmss-label">To</span><input type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" data-fmss-to placeholder="Email address" aria-label="Send to"></label>
    <div class="fmss-chips" data-fmss-chips role="group" aria-label="Suggested">${m.recipients.map((entry, index) => `<button type="button" class="fmss-chip" data-fmss-recipient="${index}" aria-pressed="false" title="${esc(entry.email)}">${esc(clean(entry.name) || entry.email)}</button>`).join('')}</div>
    <label class="fmss-row"><span class="fmss-label">Subject</span><input type="text" data-fmss-subject aria-label="Subject"></label>
    <div class="fmss-row"><span class="fmss-label">Attached</span><button type="button" class="fmss-file" data-fmss-file><i class="fas fa-file-pdf" aria-hidden="true"></i><span data-fmss-file-name></span></button></div>
    <textarea class="fmss-message" data-fmss-text rows="8" aria-label="Message"></textarea>`;
}
// The lists and their items to tick. The phone shows a list's own row only when there are several (or it is empty);
// the desktop always does, one tile per list.
function pickRows(m, tiles) {
  if (!m.lists.length) return `<p class="fmss-pick-empty">Nothing on this ${esc(m.noun)} yet.</p>`;
  return m.lists.map((list, listIndex) => {
    const head = tiles || m.lists.length > 1 || !list.items.length ? `<label class="fmss-check is-list"><input type="checkbox" data-fmss-list="${listIndex}"><span>${esc(list.title || m.document)}</span><em data-fmss-list-count="${listIndex}"></em></label>` : '';
    const items = list.items.map((item, itemIndex) => `<label class="fmss-check${tiles || m.lists.length > 1 ? ' is-item' : ''}"><input type="checkbox" data-fmss-item="${listIndex}:${itemIndex}"><span>${esc(clean(item.name) || 'Item')}</span><em>${esc(quantity(item))}</em></label>`).join('');
    return tiles ? `<section class="ms-tile" data-fmss-tile="${listIndex}">${head}${items}</section>` : `${head}${items}`;
  }).join('');
}

/**
 * The draft behind either view: what is picked (every item to begin with; an empty list counts as picked until it is
 * unticked), the email (prefilled from the host, then the person's own; picking composes again only what they left
 * alone), Send, and the PDF. Binds the shared data-fmss-* controls in `root`; `view` gives it the chrome's hooks.
 */
function draft(host, m, root, view) {
  const $ = (selector) => root.querySelector(selector);
  const toast = (heading, message, ok) => { try { host.toast?.(heading, message, ok); } catch (_) {} };
  const errorText = (error) => clean(error?.message) || 'Something went wrong. Try again.';
  const { lists, recipients } = m;
  const itemKey = (list, item) => `${list.id}\u0000${clean(item.id)}`;
  const picked = new Set(lists.flatMap((list) => list.items.map((item) => itemKey(list, item))));
  const emptyPicked = new Set(lists.filter((list) => !list.items.length).map((list) => list.id));
  const total = lists.reduce((sum, list) => sum + list.items.length, 0);
  const listPicked = (list) => list.items.length ? list.items.filter((item) => picked.has(itemKey(list, item))).length : (emptyPicked.has(list.id) ? 1 : 0);
  const pickedItems = () => lists.map((list) => ({ list, items: list.items.filter((item) => picked.has(itemKey(list, item))) })).filter((entry) => listPicked(entry.list) > 0);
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
    return `${chosen.length === 1 && chosen[0].title ? chosen[0].title : m.document}.pdf`;
  };

  const to = $('[data-fmss-to]'), subject = $('[data-fmss-subject]'), text = $('[data-fmss-text]'), send = $('[data-fmss-send]');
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
      if (turn !== composing || view.closed() || !next) return;
      if (!edited.subject && next.subject != null) subject.value = clean(next.subject);
      if (!edited.text && next.text != null) text.value = String(next.text);
    } catch (error) { toast('Could not update the email', errorText(error), false); }
  }
  if (!host.subject && !host.text) void recompose();
  subject.addEventListener('input', () => { edited.subject = true; });
  text.addEventListener('input', () => { edited.text = true; });
  function syncRecipients() {
    const current = addresses(to.value).map((value) => value.toLowerCase());
    root.querySelectorAll('[data-fmss-recipient]').forEach((chip) => {
      const pressed = String(current.includes(clean(recipients[Number(chip.dataset.fmssRecipient)]?.email).toLowerCase()));
      if (chip.getAttribute('aria-pressed') !== pressed) chip.setAttribute('aria-pressed', pressed);
    });
    $('[data-fmss-chips]').hidden = !recipients.length;
    to.classList.remove('is-invalid');
  }
  to.addEventListener('input', syncRecipients);
  root.querySelectorAll('[data-fmss-recipient]').forEach((chip) => chip.addEventListener('click', () => {
    to.value = clean(recipients[Number(chip.dataset.fmssRecipient)]?.email);
    syncRecipients();
  }));

  // ---- picking
  function syncPick() {
    const count = lists.reduce((sum, list) => sum + list.items.filter((item) => picked.has(itemKey(list, item))).length, 0);
    lists.forEach((list, listIndex) => {
      const on = listPicked(list);
      const box = root.querySelector(`[data-fmss-list="${listIndex}"]`);
      if (box) {
        box.checked = list.items.length ? on === list.items.length : on > 0;
        box.indeterminate = !!list.items.length && on > 0 && on < list.items.length;
        const label = root.querySelector(`[data-fmss-list-count="${listIndex}"]`);
        if (label) label.textContent = list.items.length ? `${on}/${list.items.length}` : '';
      }
      root.querySelector(`[data-fmss-tile="${listIndex}"]`)?.classList.toggle('is-picked', on > 0);
      list.items.forEach((item, itemIndex) => {
        const input = root.querySelector(`[data-fmss-item="${listIndex}:${itemIndex}"]`);
        if (input) input.checked = picked.has(itemKey(list, item));
      });
    });
    const all = total ? count === total : emptyPicked.size === lists.length;
    const counted = $('[data-fmss-pick-count]');
    if (counted) counted.textContent = total ? `${count} of ${total} items` : `${selection().listIds.length} of ${lists.length} lists`;
    const allButton = $('[data-fmss-pick-all]');
    if (allButton) { allButton.textContent = all ? 'None' : 'All'; allButton.dataset.fmssPickAll = all ? 'none' : 'all'; }
    $('[data-fmss-file-name]').textContent = fileName();
    view.picked?.({ count, total });
    syncSend();
  }
  function pickChanged() { syncPick(); void recompose(); view.pickChanged?.(); }
  root.querySelectorAll('[data-fmss-item]').forEach((input) => input.addEventListener('change', () => {
    const [listIndex, itemIndex] = input.dataset.fmssItem.split(':').map(Number);
    const key = itemKey(lists[listIndex], lists[listIndex].items[itemIndex]);
    if (input.checked) picked.add(key); else picked.delete(key);
    pickChanged();
  }));
  root.querySelectorAll('[data-fmss-list]').forEach((input) => input.addEventListener('change', () => {
    const list = lists[Number(input.dataset.fmssList)];
    if (!list.items.length) { if (input.checked) emptyPicked.add(list.id); else emptyPicked.delete(list.id); }
    list.items.forEach((item) => { if (input.checked) picked.add(itemKey(list, item)); else picked.delete(itemKey(list, item)); });
    pickChanged();
  }));
  $('[data-fmss-pick-all]')?.addEventListener('click', (event) => {
    const all = event.currentTarget.dataset.fmssPickAll === 'all';
    lists.forEach((list) => {
      if (!list.items.length) { if (all) emptyPicked.add(list.id); else emptyPicked.delete(list.id); }
      list.items.forEach((item) => { if (all) picked.add(itemKey(list, item)); else picked.delete(itemKey(list, item)); });
    });
    pickChanged();
  });

  // ---- the actions: busy while they run, errors to the host's toast
  async function busy(button, run) {
    if (!button || button.getAttribute('aria-busy') === 'true') return;
    const icon = button.querySelector('i'), was = icon?.className;
    button.setAttribute('aria-busy', 'true');
    button.disabled = true;
    if (icon) icon.className = 'fas fa-spinner fa-spin';
    try { await run(); } finally {
      if (!view.closed()) {
        button.removeAttribute('aria-busy');
        if (icon) icon.className = was;
        if (button !== send) button.disabled = false;
        syncSend();
      }
    }
  }
  function syncSend() {
    const empty = nothingPicked();
    send.disabled = empty || send.getAttribute('aria-busy') === 'true';
    send.title = empty ? 'Pick at least one item to send' : (host.canEmail === false ? 'Set up email to send from FirstMate' : '');
    root.querySelectorAll('[data-fmss-setup]').forEach((tag) => { tag.hidden = host.canEmail !== false; });
  }
  async function setupEmail() {
    try { await host.setupEmail?.(); } catch (error) { toast('Email is not set up', errorText(error), false); }
    if (!view.closed()) syncSend();
  }
  send.addEventListener('click', () => busy(send, async () => {
    if (host.canEmail === false) { await setupEmail(); return; }
    const sendTo = addresses(to.value);
    if (!sendTo.length || sendTo.some((value) => !EMAIL.test(value))) {
      to.classList.add('is-invalid');
      view.showEmail?.();
      to.focus();
      toast('Who should get it?', sendTo.length ? 'Check the email address in To.' : 'Add an email address in To.', false);
      return;
    }
    try {
      await host.sendEmail({ to: sendTo.join(', '), subject: clean(subject.value), text: text.value, selection: selection() });
      toast('Sent', `The ${m.noun} went to ${sendTo.join(', ')}.`, true);
      view.close();
    } catch (error) { toast('Could not send', errorText(error), false); }
  }));
  root.querySelectorAll('button[data-fmss-setup]').forEach((pill) => pill.addEventListener('click', (event) => { event.stopPropagation(); void busy(send, setupEmail); }));

  // The PDF, kept per selection: the desktop preview and Download, and a second tap on Share shares at once.
  let pdfCache = null;
  function pdf() {
    const current = selection(), key = JSON.stringify(current);
    if (pdfCache?.key !== key) {
      const entry = { key, promise: Promise.resolve().then(() => host.pdf(current)) };
      entry.promise.catch(() => { if (pdfCache === entry) pdfCache = null; });
      pdfCache = entry;
    }
    return pdfCache.promise;
  }
  const win = root.ownerDocument.defaultView;
  // Inside the FirstMate app (PhoneFeatures lives in the top page) there is no Web Share and a blob link is ignored
  // in a frame: the app hands the file to the phone's own share sheet (GP-415).
  function phone() {
    let features = null;
    try { features = win.top?.PhoneFeatures || null; } catch (_) {}
    features = features || win.PhoneFeatures || null;
    try { return features?.isNative?.() ? features : null; } catch (_) { return null; }
  }
  const pdfBlob = (blob) => (blob.type === 'application/pdf' ? blob : new win.Blob([blob], { type: 'application/pdf' }));
  function download(blob, name) {
    const native = phone();
    if (native) return native.saveFile(pdfBlob(blob), name);
    const url = win.URL.createObjectURL(blob);
    const link = root.ownerDocument.createElement('a');
    link.href = url; link.download = name; link.rel = 'noopener';
    root.ownerDocument.body.append(link); link.click(); link.remove();
    win.setTimeout(() => win.URL.revokeObjectURL(url), 30000);
  }
  async function share() {
    const result = await pdf();
    const name = clean(result?.fileName) || fileName();
    const native = phone();
    if (native) {
      if (!result?.blob) throw Error('The PDF could not be made.');
      await native.saveFile(pdfBlob(result.blob), name);
      return;
    }
    const nav = win.navigator;
    const file = result?.blob ? new win.File([result.blob], name, { type: 'application/pdf' }) : null;
    const title = clean(subject.value) || m.title;
    try {
      if (file && nav.canShare?.({ files: [file] })) { await nav.share({ files: [file], title }); return; }
      if (typeof nav.share === 'function') { await nav.share({ title, text: text.value || title }); return; }
    } catch (error) {
      if (error?.name === 'AbortError') return;
      if (error?.name === 'NotAllowedError') { toast('The PDF is ready', 'Tap Share again to share it.', true); return; }
      throw error;
    }
    if (result?.blob) download(result.blob, name);
    else throw Error('The PDF could not be made.');
  }
  async function copy() {
    const body = `${clean(subject.value)}\n\n${text.value}`.trim();
    await win.navigator.clipboard.writeText(body);
    toast('Copied', 'Paste it into your own email.', true);
  }
  const guarded = (button, heading, run) => {
    if (nothingPicked()) { toast('Nothing picked', 'Pick at least one item first.', false); return; }
    void busy(button, async () => { try { await run(); } catch (error) { toast(heading, errorText(error), false); } });
  };

  syncRecipients();
  syncPick();
  return {
    selection, fileName, nothingPicked, pickedItems, pdf, download, share, copy, guarded,
    close() { composing += 1; }
  };
}

// The phone's back control (Portal.navigation.steps) and Escape, caught on the window before the page's modal stack,
// which would otherwise close the project window (GP-22). back(): true when something went back, else close.
function backControl(win, back, close) {
  const steps = win.Portal?.navigation?.steps?.({ onBack: (count) => { for (let n = 0; n < count; n += 1) if (!back()) { close(); break; } } }) || null;
  const onKey = (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!back()) close();
  };
  win.addEventListener('keydown', onKey, true);
  return {
    depth: (count) => steps?.depth(count),
    release() { win.removeEventListener('keydown', onKey, true); void steps?.release(); }
  };
}

/**
 * Opens the phone Send sheet and returns { close() }.
 * host = {
 *   kind: 'material' | 'labor', title,
 *   lists: [{ id, title, items: [{ id, name, quantity, unit }] }],   // all items start selected
 *   recipients: [{ name, email }],                                   // the first is the default To
 *   subject, text, compose(selection) -> { subject, text },         // selection = { listIds, itemIds }
 *   canEmail, setupEmail(), sendEmail({ to, subject, text, selection }) -> Promise,
 *   pdf(selection) -> Promise<{ blob, fileName }>, openPdf(selection), openChecklist(selection),
 *   canChecklist,                                                     // false: Checklists is off or not started (GP-416)
 *   toast(title, message, ok), container, fileName?: string | (selection) => string, onClose?()
 * }
 * After setupEmail() the host sets host.canEmail = true; the sheet reads it again. The sheet toasts "Sent" itself.
 */
export function openSendSheet(host = {}) {
  const container = host.container || document.body;
  const doc = container.ownerDocument || document;
  const win = doc.defaultView || window;
  const m = model(host);
  let closed = false, frame = null, picking = false;
  styles(doc);
  const element = doc.createElement('aside');
  element.className = 'fmss';
  element.dataset.fmss = m.labor ? 'labor' : 'material';
  element.hidden = true;
  const actions = [['pick', 'fa-list-check', 'Pick items'], ['pdf', 'fa-file-pdf', 'PDF'], ['checklist', 'fa-square-check', 'Checklist'], ['share', 'fa-share-nodes', 'Share']];
  element.innerHTML = `<header class="fmss-head"><h2 class="fmss-title">${esc(m.title)}</h2></header>
    <div class="fmss-main">
      <div class="fmss-scroll">
        <section class="fmss-compose" data-fmss-compose>${emailFields(m)}</section>
        <section class="fmss-pick" data-fmss-pick hidden>
          <div class="fmss-pick-top"><strong data-fmss-pick-count></strong><button type="button" class="fmss-link" data-fmss-pick-all></button><button type="button" class="fmss-link" data-fmss-pick-done>Done</button></div>
          ${pickRows(m, false)}
        </section>
      </div>
      <footer class="fmss-foot">
        <button type="button" class="fmss-send" data-fmss-send><i class="fas fa-paper-plane" aria-hidden="true"></i><span>Send</span><span class="fmss-tag" data-fmss-setup hidden>Set up</span></button>
        <div class="fmss-more">${actions.map(([action, icon, label]) => `<button type="button" class="fmss-act" data-fmss-action="${action}"${action === 'pick' ? ' aria-pressed="false"' : ''}><i class="fas ${icon}" aria-hidden="true"></i><span>${label}</span></button>`).join('')}</div>
      </footer>
    </div>`;
  container.append(element);
  const $ = (selector) => element.querySelector(selector);
  const pickButton = $('[data-fmss-action="pick"]');
  function setPicking(on) {
    picking = on;
    $('[data-fmss-compose]').hidden = on;
    $('[data-fmss-pick]').hidden = !on;
    pickButton.setAttribute('aria-pressed', String(on));
    $('.fmss-scroll').scrollTop = 0;
    back.depth(on ? 2 : 1);
  }
  function close() {
    if (closed) return;
    closed = true;
    sheetDraft.close();
    back.release();
    try { frame?.setVisible(false); frame?.destroy(); } catch (_) {}
    element.remove();
    try { host.onClose?.(); } catch (_) {}
  }
  const back = backControl(win, () => { if (closed) return true; if (!picking) return false; setPicking(false); return true; }, close);
  const sheetDraft = draft(host, m, element, {
    closed: () => closed,
    close,
    showEmail: () => { if (picking) setPicking(false); },
    picked: ({ count, total }) => { pickButton.querySelector('span').textContent = total && count < total ? `${count} of ${total}` : 'Pick items'; }
  });
  $('[data-fmss-pick-done]').addEventListener('click', () => setPicking(false));
  const run = {
    pick: () => setPicking(!picking),
    pdf: (button) => sheetDraft.guarded(button, 'Could not open the PDF', () => host.openPdf?.(sheetDraft.selection())),
    checklist: (button) => sheetDraft.guarded(button, 'Could not open the checklist', () => host.openChecklist?.(sheetDraft.selection())),
    share: (button) => sheetDraft.guarded(button, 'Could not share', () => sheetDraft.share())
  };
  element.querySelectorAll('[data-fmss-action]').forEach((button) => button.addEventListener('click', () => run[button.dataset.fmssAction](button)));
  checklistUsable(host, $('[data-fmss-action="checklist"]'));
  $('[data-fmss-file]').title = 'Open the PDF';
  $('[data-fmss-file]').addEventListener('click', (event) => run.pdf(event.currentTarget));
  back.depth(1);

  windowManager(win).then((windows) => {
    if (closed) return;
    frame = windows.attach({
      element, header: $('.fmss-head'), title: $('.fmss-title'), body: $('.fmss-main'), host: container,
      name: 'send-sheet', label: m.title, mode: 'floating', width: 420, height: 640, minWidth: 320, minHeight: 420,
      mobileSheet: true, titleMenu: false, allowFullscreen: false,
      // Dragged down, the page above it tapped or its X: the sheet goes.
      onClose: close
    });
    frame.setVisible(true);
  }).catch((error) => { try { host.toast?.('Could not open Send', clean(error?.message), false); } catch (_) {} close(); });

  return { close };
}

/**
 * Opens the desktop Send dialog and returns { close() }. Same host as openSendSheet. Tabs beside the X: Email (Copy,
 * Send), the PDF of what is picked (Download) and Checklist (Open checklist: host.openChecklist).
 */
export function openSendDialog(host = {}) {
  const container = host.container || document.body;
  const doc = container.ownerDocument || document;
  const win = doc.defaultView || window;
  const m = model(host);
  let closed = false, tab = 'email', previewUrl = '', previewTurn = 0;
  styles(doc);
  const dialog = doc.createElement('dialog');
  dialog.className = 'ms-modal';
  dialog.dataset.fmsd = m.labor ? 'labor' : 'material';
  dialog.setAttribute('aria-label', m.title);
  const tabs = [['email', 'fa-envelope', 'Email'], ['pdf', 'fa-file-pdf', m.document], ['checklist', 'fa-square-check', 'Checklist']];
  dialog.innerHTML = `<div class="ms-backdrop-hit" data-ms-backdrop aria-hidden="true"></div>
    <form method="dialog" class="ms-shell">
      <div class="ms-head"><h2 tabindex="-1">${esc(m.title)}</h2>
        <div class="ms-tabs" role="tablist" aria-label="Send">${tabs.map(([id, icon, label]) => `<button type="button" role="tab" data-ms-tab="${id}" aria-selected="${id === tab}"><i class="fas ${icon}" aria-hidden="true"></i> ${esc(label)}</button>`).join('')}</div>
        <button type="button" class="ms-close" data-ms-close aria-label="Close"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>
      <div class="ms-content">
        <div class="ms-left" role="group" aria-label="What to send">
          <div class="ms-left-top"><strong data-fmss-pick-count></strong><button type="button" class="fmss-link" data-fmss-pick-all></button></div>
          ${pickRows(m, true)}
        </div>
        <button type="button" class="ms-divider" data-ms-divider role="separator" aria-orientation="vertical" aria-label="Resize the lists and the email" title="Drag to resize. Double-click to reset."></button>
        <div class="ms-right">
          <div class="ms-panel" data-ms-panel="email"><section class="fmss-compose" data-fmss-compose>${emailFields(m)}</section></div>
          <div class="ms-panel" data-ms-panel="pdf" hidden><div class="ms-preview" data-ms-preview><p class="ms-note"></p></div></div>
          <div class="ms-panel" data-ms-panel="checklist" hidden><div class="ms-checklist" data-ms-checklist></div></div>
          <div class="ms-foot" data-ms-foot="email"><button type="button" class="ms-btn" data-ms-copy title="Copy this email to paste into your own mail"><i class="fas fa-copy" aria-hidden="true"></i> Copy</button><span class="ms-setup-wrap"><button type="button" class="ms-btn primary" data-fmss-send><i class="fas fa-paper-plane" aria-hidden="true"></i> Send</button><button type="button" class="ms-setup-pill" data-fmss-setup title="Set up email so this can be sent from here" hidden>Setup</button></span></div>
          <div class="ms-foot" data-ms-foot="pdf" hidden><button type="button" class="ms-btn primary" data-ms-download><i class="fas fa-file-arrow-down" aria-hidden="true"></i> Download</button></div>
          <div class="ms-foot" data-ms-foot="checklist" hidden><button type="button" class="ms-btn primary" data-ms-open-checklist><i class="fas fa-square-check" aria-hidden="true"></i> Open checklist</button></div>
        </div>
      </div>
    </form>`;
  container.append(dialog);
  const $ = (selector) => dialog.querySelector(selector);

  // The PDF tab shows what is picked now; a newer pick replaces a preview still loading.
  async function showPreview() {
    const turn = ++previewTurn, box = $('[data-ms-preview]');
    const note = (message) => { box.innerHTML = `<p class="ms-note">${esc(message)}</p>`; };
    if (dialogDraft.nothingPicked()) { note('Pick at least one item.'); return; }
    note('Preparing the PDF…');
    try {
      const result = await dialogDraft.pdf();
      if (turn !== previewTurn || closed) return;
      if (!result?.blob) { note('The PDF could not be made.'); return; }
      if (previewUrl) win.URL.revokeObjectURL(previewUrl);
      previewUrl = win.URL.createObjectURL(result.blob);
      const frame = doc.createElement('iframe');
      frame.title = clean(result.fileName) || dialogDraft.fileName();
      frame.src = previewUrl;
      box.replaceChildren(frame);
    } catch (error) { if (turn === previewTurn && !closed) note(clean(error?.message) || 'The PDF could not be made.'); }
  }
  function showChecklist() {
    const entries = dialogDraft.pickedItems();
    $('[data-ms-checklist]').innerHTML = entries.length
      ? entries.map(({ list, items }) => `<h3>${esc(list.title || m.document)}</h3>${items.map((item) => `<p><i class="far fa-square" aria-hidden="true"></i><span>${esc(clean(item.name) || 'Item')}</span><em>${esc(quantity(item))}</em></p>`).join('')}`).join('')
      : '<p class="ms-note">Pick at least one item.</p>';
  }
  function setTab(next) {
    tab = next;
    dialog.querySelectorAll('[data-ms-tab]').forEach((button) => button.setAttribute('aria-selected', String(button.dataset.msTab === tab)));
    dialog.querySelectorAll('[data-ms-panel]').forEach((panel) => { panel.hidden = panel.dataset.msPanel !== tab; });
    dialog.querySelectorAll('[data-ms-foot]').forEach((foot) => { foot.hidden = foot.dataset.msFoot !== tab; });
    if (tab === 'pdf') void showPreview();
    if (tab === 'checklist') showChecklist();
  }
  function close() {
    if (closed) return;
    closed = true;
    previewTurn += 1;
    dialogDraft.close();
    back.release();
    if (previewUrl) win.URL.revokeObjectURL(previewUrl);
    try { if (dialog.open) dialog.close(); } catch (_) {}
    dialog.remove();
    try { host.onClose?.(); } catch (_) {}
  }
  const back = backControl(win, () => closed, close);
  const dialogDraft = draft(host, m, dialog, {
    closed: () => closed,
    close,
    showEmail: () => setTab('email'),
    pickChanged: () => { if (tab === 'pdf') void showPreview(); if (tab === 'checklist') showChecklist(); }
  });
  dialog.querySelectorAll('[data-ms-tab]').forEach((button) => button.addEventListener('click', () => setTab(button.dataset.msTab)));
  $('[data-fmss-file]').title = `Show the ${m.noun} PDF`;
  $('[data-fmss-file]').addEventListener('click', () => setTab('pdf'));
  $('[data-ms-copy]').addEventListener('click', (event) => dialogDraft.guarded(event.currentTarget, 'Could not copy', () => dialogDraft.copy()));
  $('[data-ms-download]').addEventListener('click', (event) => dialogDraft.guarded(event.currentTarget, 'Could not download', async () => {
    const result = await dialogDraft.pdf();
    if (!result?.blob) throw Error('The PDF could not be made.');
    await dialogDraft.download(result.blob, clean(result.fileName) || dialogDraft.fileName());
  }));
  $('[data-ms-open-checklist]').addEventListener('click', (event) => dialogDraft.guarded(event.currentTarget, 'Could not open the checklist', () => host.openChecklist?.(dialogDraft.selection())));
  checklistUsable(host, $('[data-ms-open-checklist]'));
  $('[data-ms-close]').addEventListener('click', close);
  $('[data-ms-backdrop]').addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });

  // The divider: drag to share the width between the lists and the email; double-click for the default.
  const divider = $('[data-ms-divider]'), content = $('.ms-content');
  divider.addEventListener('pointerdown', (event) => {
    if ((event.button || 0) !== 0) return;
    event.preventDefault();
    const box = content.getBoundingClientRect();
    divider.classList.add('is-dragging');
    try { divider.setPointerCapture(event.pointerId); } catch (_) {}
    const move = (next) => content.style.setProperty('--ms-left', `${Math.round(Math.max(240, Math.min(box.width - 420, next.clientX - box.left - 16 - 7)))}px`);
    const end = () => { divider.classList.remove('is-dragging'); divider.removeEventListener('pointermove', move); divider.removeEventListener('pointerup', end); divider.removeEventListener('pointercancel', end); };
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', end);
    divider.addEventListener('pointercancel', end);
  });
  divider.addEventListener('dblclick', () => content.style.removeProperty('--ms-left'));

  back.depth(1);
  dialog.showModal();
  $('.ms-head h2').focus({ preventScroll: true });
  return { close };
}
