/* public/libraries/apps/crew/receipts.js
 * The crew Receipts tab (portal.crew_receipts), phone first: one big Take photo action, the few details asked in a
 * sheet after the capture while FirstMate reads the receipt, and the person's recent receipts as a list with a detail
 * sheet. crew/app.js registers the tab and calls window.FirstMateCrewReceipts.mount.
 *
 * Server behaviour is the receipts API's (payments-api.js): every file is uploaded and read on its own, and with
 * can_request_reimbursement each receipt gets a reimbursement request saying how it was paid, its project and a note.
 *
 * Without a connection a receipt waits on the device (docs/architecture/offline.md, "Receipt photos"): the upload
 * then waits for the details and carries them, the crew offline contract queues it, and Recent shows it as Waiting
 * to upload with the offline mark until the server's receipt replaces it. Recent itself needs a connection.
 *
 * Colours come from the crew theme tokens (--crew-ink, --crew-muted, --crew-line, --crew-soft, --crew-surface) so the
 * portal's dark mode applies; the brand colour is --primary.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  const Portal = window.Portal;
  if (!runtime || !Portal) return;

  const clean = (value) => String(value ?? '').trim();
  const arr = (value) => Array.isArray(value) ? value : [];
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const esc = (value) => runtime.escapeHtml ? runtime.escapeHtml(value) : clean(value).replace(/[&<>"']/g, '');
  const first = (...values) => values.find((value) => clean(value)) ?? '';
  const t = (key, fallback, params) => globalThis.PlatformLanguage?.text?.('crew', key, fallback, params) ?? fallback;
  const h = (key, fallback, params) => esc(t(key, fallback, params));
  const orgId = (context = {}) => clean(context.orgId || window.__APP?.userOrgId || window.__APP?.orgId);
  const userId = (context = {}) => clean(context.currentUser?.id || context.user?.id || Portal.currentUser?.id || window.__APP?.userId || window.__APP?.user_id);
  const localDateKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const currency = (cents) => (Number(cents) / 100).toLocaleString((globalThis.PlatformLanguage?.formatLocale?.('en-US') || 'en-US'), { style:'currency', currency:'USD' });
  const dateValue = (value) => {
    const text = clean(value);
    const parts = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const date = parts ? new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])) : new Date(text);
    return text && Number.isFinite(date.getTime()) ? date : null;
  };
  const shortDate = (value) => {
    const date = dateValue(value);
    if (!date) return '';
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString([], sameYear ? { month:'short', day:'numeric' } : { month:'short', day:'numeric', year:'numeric' });
  };
  // A receipt's purchase time is "HH:MM[:SS]" as printed; show it the way the person's locale writes times.
  const timeText = (value) => {
    const parts = clean(value).match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!parts) return clean(value);
    return new Date(2000, 0, 1, Number(parts[1]), Number(parts[2])).toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });
  };
  const statusError = (error, fallback) => clean(error?.data?.message || error?.message || fallback);
  const responseRows = (result, ...keys) => {
    for (const key of keys) {
      const value = result?.[key] ?? result?.data?.[key];
      if (Array.isArray(value)) return value;
    }
    return Array.isArray(result) ? result : [];
  };
  const RECEIPT_ACCEPT = 'image/*,.pdf,.doc,.docx,.dot,.odt,.rtf,.pages,.xls,.xlsx,.csv,.tsv,.iif,.ppt,.pptx,.txt,.md,.json,.xml,.html,.htm,.eml,.mht,.tif,.tiff,.avif,.bmp,.heic,.heif';
  const PREVIEWABLE = /^image\/(jpe?g|png|webp|gif|avif|bmp)$/i;

  const css = `
    .crr-shell,.crr-back{--crr-ink:var(--crew-ink,var(--fm-text,#101828));--crr-muted:var(--crew-muted,var(--fm-text-3,#667085));--crr-line:var(--crew-line,var(--fm-border,#e4e7ec));--crr-soft:var(--crew-soft,var(--fm-surface-2,#f2f4f7));--crr-surface:var(--crew-surface,var(--fm-surface,#fff));--crr-brand:var(--primary,#d93025);--crr-good:#12b76a;--crr-warn:#f79009;--crr-bad:#f04438}
    .crr-shell{padding:16px 16px calc(28px + env(safe-area-inset-bottom))}
    .crr{width:min(560px,100%);margin:0 auto;display:grid;gap:20px;color:var(--crr-ink)}
    .crr button,.crr-back button{font:inherit;color:inherit;-webkit-tap-highlight-color:transparent}
    .crr-capture{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:stretch}
    .crr-snap{width:100%;min-height:64px;border:0;border-radius:18px;background:var(--crr-brand);color:var(--on-primary,#fff)!important;display:flex;align-items:center;justify-content:center;gap:12px;font-size:17px!important;font-weight:900;letter-spacing:-.01em;cursor:pointer;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--on-primary,#fff) 14%,transparent),0 10px 24px rgba(var(--primary-rgb,217,48,37),.22)}
    .crr-snap i{font-size:20px}.crr-snap:active{transform:scale(.985)}
    .crr-pick{min-height:64px;min-width:76px;border:1px solid var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff);padding:6px 12px;color:var(--crr-muted)!important;font-size:12px!important;font-weight:800;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;cursor:pointer;border-radius:18px}
    .crr-pick i{font-size:17px}
    .crr-pick:hover{color:var(--crr-ink)!important}
    .crr-head{display:flex;align-items:baseline;justify-content:space-between;margin:0 2px 8px}
    .crr-head h2{margin:0;font-size:15px;font-weight:900;letter-spacing:-.01em}.crr-head span{color:var(--crr-muted);font-size:13px;font-weight:800}
    .crr-list{display:grid;border:1px solid var(--crr-line);border-radius:16px;background:var(--crr-surface);overflow:hidden}
    .crr-row{width:100%;min-height:68px;border:0;border-top:1px solid var(--crr-line);background:transparent;padding:10px 14px 10px 10px;display:grid;grid-template-columns:48px minmax(0,1fr) auto;align-items:center;gap:12px;text-align:left;cursor:pointer}
    .crr-row:first-child{border-top:0}.crr-row:active{background:var(--crr-soft)}
    .crr-thumb{width:48px;height:48px;border-radius:11px;background:var(--crr-soft);display:grid;place-items:center;overflow:hidden;color:var(--crr-muted);font-size:18px;flex:none}
    .crr-thumb img{width:100%;height:100%;object-fit:cover;display:block}
    .crr-main{min-width:0;display:grid;gap:3px}
    .crr-main strong{font-size:15px;font-weight:850;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .crr-main span{color:var(--crr-muted);font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .crr-side{display:grid;justify-items:end;gap:5px}
    .crr-side b{font-size:15px;font-weight:900;font-variant-numeric:tabular-nums}
    .crr-status{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:850;white-space:nowrap;color:var(--crr-muted)}
    .crr-status::before{content:'';width:7px;height:7px;border-radius:99px;background:currentColor}
    .crr-status.good{color:color-mix(in srgb,var(--crr-good) 78%,var(--crr-ink))}
    .crr-status.warn{color:color-mix(in srgb,var(--crr-warn) 80%,var(--crr-ink))}
    .crr-status.bad{color:color-mix(in srgb,var(--crr-bad) 82%,var(--crr-ink))}
    .crr-status.busy::before{animation:crr-pulse 1s ease-in-out infinite}
    .crr-status.wait::before{background:transparent;box-shadow:inset 0 0 0 1.5px currentColor}
    .crr-side [data-offline-record]{display:contents}
    @keyframes crr-pulse{50%{opacity:.25}}
    .crr-skel{pointer-events:none}.crr-skel .crr-thumb,.crr-skel i{background:var(--crr-soft);border-radius:8px;display:block;animation:crr-pulse 1.4s ease-in-out infinite}
    .crr-skel i{height:12px}.crr-skel .crr-main i:first-child{width:62%;height:14px}.crr-skel .crr-main i:last-child{width:38%}.crr-skel .crr-side i{width:54px;height:14px}
    .crr-empty{border:1.5px dashed var(--crr-line);border-radius:16px;padding:28px 20px;display:grid;justify-items:center;gap:6px;text-align:center}
    .crr-empty>i{width:52px;height:52px;border-radius:16px;background:var(--crr-soft);display:grid;place-items:center;font-size:22px;color:var(--crr-muted);margin-bottom:6px}
    .crr-empty strong{font-size:16px;font-weight:900}.crr-empty span{color:var(--crr-muted);font-size:14px;font-weight:700;max-width:30ch}
    .crr-empty.error>i{color:var(--crr-bad)}
    .crr-ghost{box-sizing:border-box;min-height:44px;border:1px solid var(--crr-line);border-radius:12px;background:var(--crr-surface);padding:0 16px;font-size:14px!important;font-weight:850;display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;margin-top:8px;text-decoration:none;color:var(--crr-ink)!important}
    .crr-back{position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.42);display:flex;align-items:flex-end;justify-content:center;animation:crr-fade .16s ease-out}
    .crr-sheet{width:min(560px,100%);max-height:calc(100dvh - 24px);overflow:auto;overscroll-behavior:contain;box-sizing:border-box;background:var(--crr-surface);color:var(--crr-ink);border-radius:22px 22px 0 0;padding:8px 18px calc(18px + env(safe-area-inset-bottom));box-shadow:0 -12px 40px rgba(15,23,42,.2);animation:crr-up .22s cubic-bezier(.2,.8,.2,1)}
    .crr-grab{width:40px;height:5px;border-radius:99px;background:var(--crr-line);margin:0 auto 10px}
    .crr-sheet-head{display:flex;align-items:center;gap:12px;margin-bottom:14px}
    .crr-sheet-head h3{flex:1;margin:0;font-size:18px;font-weight:900;letter-spacing:-.01em;min-width:0}
    .crr-x{width:44px;height:44px;border:0;border-radius:12px;background:var(--crr-soft);display:grid;place-items:center;cursor:pointer;font-size:16px;flex:none}
    .crr-strip{display:flex;gap:8px;overflow-x:auto;margin:-2px 0 16px}
    .crr-strip .crr-thumb{width:56px;height:56px;position:relative}
    .crr-strip .crr-thumb::after{content:'';position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(255,255,255,.35),transparent);animation:crr-sweep 1.2s linear infinite}
    .crr-strip .crr-thumb.done::after{display:none}
    .crr-label{display:block;margin:0 0 8px;color:var(--crr-muted);font-size:13px;font-weight:850}
    .crr-pay{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:18px}
    .crr-pay button{min-height:64px;border:1.5px solid var(--crr-line);border-radius:14px;background:var(--crr-surface);padding:10px 12px;display:grid;gap:2px;text-align:left;cursor:pointer}
    .crr-pay button strong{font-size:14px;font-weight:900;display:flex;align-items:center;gap:7px;white-space:nowrap}
    .crr-pay button span{color:var(--crr-muted);font-size:12px;font-weight:750}
    .crr-pay button[aria-pressed=true]{border-color:var(--crr-brand);background:color-mix(in srgb,var(--crr-brand) 9%,var(--crr-surface))}
    .crr-pay button[aria-pressed=true] strong{color:var(--primary-readable,var(--crr-brand))}
    .crr-input{width:100%;min-height:48px;box-sizing:border-box;border:1px solid var(--crr-line);border-radius:12px;background:var(--crr-surface);color:var(--crr-ink);padding:0 14px;font:inherit;font-size:16px;font-weight:700;margin-bottom:18px;outline:none;appearance:none}
    select.crr-input{background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 20px) 50%,calc(100% - 15px) 50%;background-size:5px 5px;background-repeat:no-repeat;padding-right:36px}
    .crr-input:focus{border-color:var(--crr-brand);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.14)}
    .crr-done{width:100%;min-height:52px;border:0;border-radius:14px;background:var(--crr-brand);color:var(--on-primary,#fff)!important;font-size:16px!important;font-weight:900;cursor:pointer}
    .crr-preview{border-radius:16px;background:var(--crr-soft);overflow:hidden;display:grid;place-items:center;min-height:120px;margin-bottom:16px}
    .crr-preview img{width:100%;max-height:42dvh;object-fit:contain;display:block}
    .crr-preview>i{font-size:34px;color:var(--crr-muted);padding:28px}
    .crr-amount{font-size:32px;font-weight:950;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.1}
    .crr-amount-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}
    .crr-facts{display:grid;border-top:1px solid var(--crr-line);margin:0}
    .crr-facts>div{display:flex;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:1px solid var(--crr-line);font-size:14px}
    .crr-facts dt{color:var(--crr-muted);font-weight:800}.crr-facts dd{margin:0;font-weight:800;text-align:right;min-width:0;overflow-wrap:anywhere}
    .crr-items{margin:14px 0 0;padding:0;list-style:none;display:grid;gap:6px;font-size:14px}
    .crr-items li{display:flex;justify-content:space-between;gap:12px}.crr-items li span{color:var(--crr-muted);font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.crr-items li b{font-variant-numeric:tabular-nums}
    .crr-note{margin:14px 0 0;padding:12px 14px;border-radius:12px;background:var(--crr-soft);font-size:14px;font-weight:700;color:var(--crr-ink)}
    .crr-sheet .crr-ghost{width:100%;margin-top:16px}
    @keyframes crr-up{from{transform:translateY(40px);opacity:.4}}@keyframes crr-fade{from{opacity:0}}@keyframes crr-sweep{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
    @media(min-width:640px){.crr-shell{padding:28px 24px 40px}.crr-back{align-items:center;padding:24px}.crr-sheet{border-radius:22px;max-height:calc(100dvh - 48px);padding-top:18px}.crr-grab{display:none}}
    @media(prefers-reduced-motion:reduce){.crr-back,.crr-sheet,.crr-status.busy::before,.crr-skel *,.crr-strip .crr-thumb::after{animation:none}}
  `;
  Portal.util?.injectCSS?.('crew_receipts', css);

  // ---- How a receipt reads in the list ----
  function receiptTotal(receipt){
    const effective = obj(receipt.effective);
    const extraction = obj(receipt.extraction);
    return Number(first(receipt.total_cents, effective.total_cents, extraction.total_cents)) || 0;
  }
  function receiptTitle(receipt){
    const effective = obj(receipt.effective);
    const extraction = obj(receipt.extraction);
    return clean(first(receipt.title, effective.title, extraction.vendor_name, extraction.vendor, obj(receipt.file).file_name, t('crr_receipt', 'Receipt')));
  }
  function receiptDate(receipt){
    const effective = obj(receipt.effective);
    return first(receipt.purchase_date, effective.purchase_date, obj(receipt.extraction).purchase_date, receipt.uploaded_at, receipt.created_at);
  }
  // Reading, categorized or needs attention; a reimbursement that needs the person outranks the reading.
  function receiptStatus(receipt){
    const status = clean(receipt.status);
    const reimbursement = clean(obj(receipt.reimbursement_request).status);
    if (receipt.local_error) return { tone:'bad', label:t('crr_status_attention', 'Needs attention') };
    if (receipt.offline_waiting) return { tone:'wait', label:t('crr_status_waiting_upload', 'Waiting to upload') };
    if (['processing', 'reading'].includes(status) || !status) return { tone:'busy', label:t('crr_status_reading', 'Reading…') };
    if (status === 'void') return { tone:'', label:t('crr_status_void', 'Voided') };
    if (['needs_clarification', 'rejected'].includes(reimbursement) || status === 'needs_review') return { tone:'warn', label:t('crr_status_attention', 'Needs attention') };
    return { tone:'good', label:t('crr_status_categorized', 'Categorized') };
  }
  function reimbursementText(receipt){
    const request = obj(receipt.reimbursement_request);
    const status = clean(request.status);
    if (!status) return '';
    if (request.funding_source === 'company_card' || status === 'not_required') return t('crr_paid_company', 'Company card');
    return ({
      submitted:t('crr_reimb_submitted', 'Reimbursement requested'),
      approved:t('crr_reimb_approved', 'Reimbursement approved'),
      paid:t('crr_reimb_paid', 'Reimbursed'),
      needs_clarification:t('crr_reimb_question', 'Office has a question'),
      rejected:t('crr_reimb_declined', 'Reimbursement declined'),
      canceled:t('crr_reimb_canceled', 'Reimbursement canceled')
    })[status] || t('crr_paid_personal', 'Own money');
  }
  // The list's second line: only an own-money receipt says where its payback stands; the detail sheet has the rest.
  function paybackText(receipt){
    const request = obj(receipt.reimbursement_request);
    if (request.funding_source !== 'personal') return '';
    return ({
      submitted:t('crr_short_requested', 'Payback requested'),
      approved:t('crr_short_approved', 'Payback approved'),
      paid:t('crr_short_paid', 'Paid back'),
      needs_clarification:t('crr_short_question', 'Office has a question'),
      rejected:t('crr_short_declined', 'Payback declined')
    })[clean(request.status)] || '';
  }
  function dayText(value){
    const date = dateValue(value);
    if (!date) return '';
    const key = localDateKey(date);
    const today = new Date();
    if (key === localDateKey(today)) return t('crr_today', 'Today');
    today.setDate(today.getDate() - 1);
    if (key === localDateKey(today)) return t('crr_yesterday', 'Yesterday');
    return shortDate(value);
  }
  function thumbUrl(context, receipt){
    const file = obj(receipt.file);
    if (receipt.local_url) return receipt.local_url;
    if (!receipt.id || !PREVIEWABLE.test(clean(file.content_type)) || obj(file.support).safe_inline_preview !== true) return '';
    return window.PaymentsAPI?.receipts?.fileUrl?.(orgId(context), receipt.id, { inline:true }) || '';
  }
  function fileIcon(receipt){
    const type = clean(obj(receipt.file).content_type || receipt.local_type);
    if (/pdf/i.test(type)) return 'fa-file-pdf';
    if (/image/i.test(type)) return 'fa-image';
    if (/sheet|excel|csv/i.test(type)) return 'fa-file-excel';
    return 'fa-receipt';
  }
  function thumbHtml(context, receipt, extraClass = ''){
    const src = thumbUrl(context, receipt);
    return `<span class="crr-thumb ${extraClass}">${src ? `<img src="${esc(src)}" alt="" loading="lazy" data-crr-img data-icon="${esc(fileIcon(receipt))}">` : `<i class="fas ${esc(fileIcon(receipt))}"></i>`}</span>`;
  }
  function rowHtml(context, receipt){
    const status = receiptStatus(receipt);
    const total = receiptTotal(receipt);
    const reading = status.tone === 'busy';
    const meta = receipt.local_error
      ? (receipt.queue_id ? t('crr_waiting_failed', 'Not uploaded · tap to see why') : t('crr_upload_failed', 'Upload failed · tap to retry'))
      : receipt.offline_waiting
        ? t('crr_waiting_meta', 'Saved on this phone · uploads when you’re back online')
      : reading
        ? t('crr_reading_meta', 'Reading the total')
        : [dayText(receiptDate(receipt)), paybackText(receipt)].filter(Boolean).join(' · ');
    return `<button type="button" class="crr-row" data-crr-open="${esc(receipt.id || receipt.local_id)}">${thumbHtml(context, receipt)}<span class="crr-main"><strong>${esc(receipt.local_id ? t('crr_new_receipt', 'New receipt') : receiptTitle(receipt))}</strong><span>${esc(meta)}</span></span><span class="crr-side"><b>${esc(total ? currency(total) : (reading ? '' : '—'))}</b><span class="crr-status ${esc(status.tone)}">${esc(status.label)}</span>${receipt.offline_waiting ? `<span data-offline-record="${esc(receipt.local_id)}"></span>` : ''}</span></button>`;
  }
  const skeletonHtml = () => `<div class="crr-list" aria-busy="true" aria-label="${h('crr_loading', 'Loading receipts')}">${Array.from({ length:3 }, () => `<div class="crr-row crr-skel"><span class="crr-thumb"></span><span class="crr-main"><i></i><i></i></span><span class="crr-side"><i></i></span></div>`).join('')}</div>`;

  function mount(root, context = {}){
    let destroyed = false;
    let receipts = [];
    // Uploads in flight, failed or waiting on the device: { local_id, file, file_name, local_url, local_type, status,
    // local_error, batch }; one waiting on the device also has offline_waiting and, once known, queue_id.
    let pending = [];
    let projects = []; // { id, title, today }
    let loadState = 'loading';
    let loadError = '';
    let sheet = null;
    const canUpload = context.params?.can_upload === true;
    const canRequest = context.params?.can_request_reimbursement === true;
    const objectUrls = new Set();

    root.innerHTML = `<div class="crew-shell crr-shell"><div class="crr">${canUpload ? `<div class="crr-capture"><button type="button" class="crr-snap" data-camera><i class="fas fa-camera"></i>${h('crr_take_photo', 'Take photo')}</button><button type="button" class="crr-pick" data-file><i class="fas fa-paperclip"></i>${h('crr_upload_short', 'Upload')}</button><input hidden type="file" accept="image/*" capture="environment" data-camera-input><input hidden type="file" multiple accept="${RECEIPT_ACCEPT}" data-file-input></div>` : ''}<section><div class="crr-head"><h2>${h('crr_recent', 'Recent')}</h2><span data-crr-count></span></div><div data-crr-list>${skeletonHtml()}</div></section></div></div>`;
    const listRoot = root.querySelector('[data-crr-list]');
    const countRoot = root.querySelector('[data-crr-count]');

    const projectName = (id) => projects.find((project) => project.id === clean(id))?.title || '';
    const all = () => [...pending, ...receipts];
    const findAny = (id) => all().find((receipt) => clean(receipt.id || receipt.local_id) === clean(id));
    // A receipt kept on the device carries the offline UI's mark (docs/architecture/offline.md).
    const markWaiting = (scope) => scope.querySelectorAll('[data-offline-record]:not([data-offline-marked])').forEach((node) => {
      node.setAttribute('data-offline-marked', '');
      let badge = null;
      try { badge = window.PlatformOfflineUI?.waitingBadge?.({ record:node.dataset.offlineRecord, compact:true }) || null; } catch (_) { badge = null; }
      if (badge) node.append(badge);
    });
    const wireImages = (scope) => scope.querySelectorAll('img[data-crr-img]').forEach((img) => img.addEventListener('error', () => {
      img.parentElement.innerHTML = `<i class="fas ${esc(img.dataset.icon || 'fa-receipt')}"></i>`;
    }, { once:true }));

    const render = () => {
      if (destroyed) return;
      const rows = all();
      countRoot.textContent = rows.length ? String(rows.length) : '';
      if (loadState === 'loading' && !rows.length) { listRoot.innerHTML = skeletonHtml(); return; }
      if (loadState === 'error' && !rows.length) {
        listRoot.innerHTML = `<div class="crr-empty error"><i class="fas fa-triangle-exclamation"></i><strong>${h('crr_load_failed', 'Couldn’t load your receipts')}</strong><span>${esc(loadError)}</span><button type="button" class="crr-ghost" data-crr-retry-load><i class="fas fa-rotate-right"></i>${h('crr_try_again', 'Try again')}</button></div>`;
        return;
      }
      if (!rows.length) {
        listRoot.innerHTML = `<div class="crr-empty"><i class="fas fa-receipt"></i><strong>${h('crr_empty_title', 'No receipts yet')}</strong><span>${canUpload ? h('crr_empty_body', 'Snap a photo after each supply run. FirstMate reads the total for you.') : h('crr_empty_body_view', 'Receipts you upload show here.')}</span></div>`;
        return;
      }
      listRoot.innerHTML = `<div class="crr-list">${rows.map((receipt) => rowHtml(context, receipt)).join('')}</div>`;
      wireImages(listRoot);
      markWaiting(listRoot);
    };
    // One row changed in the background (a waiting receipt sent or refused): that row only, never the whole list.
    const patchRow = (oldId, receipt) => {
      if (destroyed) return;
      const row = Array.from(listRoot.querySelectorAll('[data-crr-open]')).find((node) => node.dataset.crrOpen === clean(oldId));
      if (!row || !receipt) { render(); return; }
      const holder = document.createElement('div');
      holder.innerHTML = rowHtml(context, receipt);
      const next = holder.firstElementChild;
      row.replaceWith(next);
      wireImages(next);
      markWaiting(next);
      countRoot.textContent = String(all().length || '');
    };

    const loadProjects = async () => {
      if (!canRequest || !window.CrewAPI?.me) return;
      const [dashboard, mine] = await Promise.all([
        window.CrewAPI.me.dashboard?.(orgId(context), localDateKey()).catch(() => null),
        window.CrewAPI.me.projects?.(orgId(context), { limit:200 }).catch(() => null)
      ]);
      const toProject = (rowValue, today) => {
        const row = obj(rowValue);
        const project = obj(row.project || row.project_data || row.data);
        const source = { ...row, ...project };
        const id = clean(first(row.project_id, project.id, source.id));
        return id ? { id, title:clean(first(source.title, source.project_title, source.project_name, source.customer_name, source.address, t('crr_project', 'Project'))), today } : null;
      };
      const seen = new Set();
      const todayRows = Array.isArray(dashboard?.today) ? dashboard.today : responseRows(dashboard, 'projects', 'assignments', 'items').filter((row) => !(row?.overdue === true || clean(row?.bucket) === 'overdue'));
      projects = [...todayRows.map((row) => toProject(row, true)), ...responseRows(mine, 'projects', 'assignments', 'items').map((row) => toProject(row, false))]
        .filter((project) => project && !seen.has(project.id) && seen.add(project.id));
      if (!destroyed) render();
    };

    const load = async () => {
      loadState = 'loading';
      render();
      try {
        const result = await window.PaymentsAPI?.receipts?.listFor?.(orgId(context), { kind:'organization_user', id:userId(context) });
        receipts = responseRows(result, 'receipts', 'items')
          .sort((a, b) => clean(b.uploaded_at || b.created_at).localeCompare(clean(a.uploaded_at || a.created_at)));
        loadState = 'ready';
      } catch (error) {
        loadState = 'error';
        loadError = statusError(error, t('crr_load_failed_body', 'Check your connection and try again.'));
      }
      render();
    };

    // ---- Sheets ----
    const closeSheet = () => {
      const current = sheet;
      sheet = null;
      current?.back.remove();
      current?.onClose?.();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (event) => { if (event.key === 'Escape') closeSheet(); };
    const openSheet = (html, onClose) => {
      if (sheet) closeSheet();
      const back = document.createElement('div');
      back.className = 'crr-back';
      back.innerHTML = `<div class="crr-sheet" role="dialog" aria-modal="true">${html}</div>`;
      back.addEventListener('click', (event) => { if (event.target === back || event.target.closest('[data-crr-close]')) closeSheet(); });
      root.querySelector('.crew-shell').appendChild(back);
      sheet = { back, onClose };
      document.addEventListener('keydown', onKey);
      wireImages(back);
      return back.querySelector('.crr-sheet');
    };

    // After a capture: how it was paid, the project (today's job first) and a note. The upload is already running.
    const askDetails = (batch) => new Promise((resolve) => {
      const today = projects.find((project) => project.today);
      const details = { funding_source:'company_card', project_id:today?.id || '', note:'' };
      const options = (list) => list.map((project) => `<option value="${esc(project.id)}" ${project.id === details.project_id ? 'selected' : ''}>${esc(project.title)}</option>`).join('');
      const todays = projects.filter((project) => project.today);
      const others = projects.filter((project) => !project.today);
      const count = batch.items.length;
      const panel = openSheet(`<div class="crr-grab"></div><div class="crr-sheet-head"><h3>${count === 1 ? h('crr_details_title', 'Receipt details') : h('crr_details_title_many', `${count} receipts`, { count })}</h3><button type="button" class="crr-x" data-crr-close aria-label="${h('crr_close', 'Close')}"><i class="fas fa-xmark"></i></button></div><div class="crr-strip" data-crr-strip></div><span class="crr-label">${h('crr_how_paid', 'How did you pay?')}</span><div class="crr-pay" role="group"><button type="button" data-crr-fund="company_card" aria-pressed="true"><strong><i class="fas fa-credit-card"></i>${h('crr_company_card', 'Company card')}</strong><span>${h('crr_company_card_hint', 'Nothing to pay back')}</span></button><button type="button" data-crr-fund="personal" aria-pressed="false"><strong><i class="fas fa-wallet"></i>${h('crr_own_money', 'My own money')}</strong><span>${h('crr_own_money_hint', 'Get paid back')}</span></button></div><label class="crr-label" for="crr-project">${h('crr_project_label', 'Project')}</label><select id="crr-project" class="crr-input" data-crr-project><option value="">${h('crr_no_project', 'No project')}</option>${todays.length ? `<optgroup label="${h('crr_today', 'Today')}">${options(todays)}</optgroup>` : ''}${others.length ? (todays.length ? `<optgroup label="${h('crr_other_projects', 'Other projects')}">${options(others)}</optgroup>` : options(others)) : ''}</select><label class="crr-label" for="crr-note">${h('crr_note_label', 'Note')}</label><input id="crr-note" class="crr-input" data-crr-note autocomplete="off" enterkeyhint="done" placeholder="${h('crr_note_placeholder', 'What was it for? (optional)')}"><button type="button" class="crr-done" data-crr-close>${h('crr_done', 'Done')}</button>`, () => {
        details.project_id = clean(panel.querySelector('[data-crr-project]')?.value);
        details.note = clean(panel.querySelector('[data-crr-note]')?.value);
        batch.renderStrip = null;
        resolve(details);
      });
      panel.querySelectorAll('[data-crr-fund]').forEach((button) => button.addEventListener('click', () => {
        details.funding_source = button.dataset.crrFund;
        panel.querySelectorAll('[data-crr-fund]').forEach((other) => other.setAttribute('aria-pressed', String(other === button)));
      }));
      panel.querySelector('[data-crr-note]')?.addEventListener('keydown', (event) => { if (event.key === 'Enter') closeSheet(); });
      batch.renderStrip = () => {
        const strip = panel.querySelector('[data-crr-strip]');
        if (strip) { strip.innerHTML = batch.items.map((item) => thumbHtml(context, item, item.status === 'reading' ? '' : 'done')).join(''); wireImages(strip); }
      };
      batch.renderStrip();
    });

    const openDetail = (id) => {
      const receipt = findAny(id);
      if (!receipt) return;
      if (receipt.offline_waiting || receipt.queue_id) { window.PlatformOfflineUI?.open?.(); return; }
      if (receipt.local_error) { void retry(receipt); return; }
      const status = receiptStatus(receipt);
      const total = receiptTotal(receipt);
      const extraction = obj(receipt.extraction);
      const request = obj(receipt.reimbursement_request);
      const lines = arr(extraction.line_items || receipt.line_items).slice(0, 8);
      const src = thumbUrl(context, receipt);
      const fileHref = receipt.id ? window.PaymentsAPI?.receipts?.fileUrl?.(orgId(context), receipt.id, { inline:true }) : '';
      const facts = [
        [t('crr_fact_date', 'Date'), shortDate(receiptDate(receipt))],
        [t('crr_fact_time', 'Time'), timeText(first(receipt.purchase_time, extraction.purchase_time))],
        [t('crr_fact_paid', 'Paid with'), request.funding_source === 'personal' ? t('crr_own_money', 'My own money') : (clean(request.status) ? t('crr_paid_company', 'Company card') : '')],
        [t('crr_fact_payback', 'Payback'), request.funding_source === 'personal' ? reimbursementText(receipt) : ''],
        [t('crr_project_label', 'Project'), projectName(request.project_id || receipt.project_id)]
      ].filter(([, value]) => value);
      openSheet(`<div class="crr-grab"></div><div class="crr-sheet-head"><h3>${esc(receiptTitle(receipt))}</h3><button type="button" class="crr-x" data-crr-close aria-label="${h('crr_close', 'Close')}"><i class="fas fa-xmark"></i></button></div><div class="crr-preview">${src ? `<img src="${esc(src)}" alt="" data-crr-img data-icon="${esc(fileIcon(receipt))}">` : `<i class="fas ${esc(fileIcon(receipt))}"></i>`}</div><div class="crr-amount-row"><span class="crr-amount">${esc(total ? currency(total) : '—')}</span><span class="crr-status ${esc(status.tone)}">${esc(status.label)}</span></div>${status.tone === 'warn' && !total ? `<p class="crr-note">${h('crr_attention_total', 'FirstMate couldn’t read the total. The office will check it.')}</p>` : ''}${facts.length ? `<dl class="crr-facts">${facts.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>` : ''}${lines.length ? `<ul class="crr-items">${lines.map((line) => `<li><span>${esc(first(line.description, line.name, line.title, t('crr_item', 'Item')))}</span><b>${esc(Number(line.total_cents || line.amount_cents) ? currency(Number(line.total_cents || line.amount_cents)) : '')}</b></li>`).join('')}</ul>` : ''}${clean(request.note) ? `<p class="crr-note">${esc(request.note)}</p>` : ''}${clean(request.status_note || request.clarification || request.office_note) ? `<p class="crr-note"><strong>${h('crr_office_says', 'Office:')}</strong> ${esc(first(request.status_note, request.clarification, request.office_note))}</p>` : ''}${fileHref ? `<a class="crr-ghost" href="${esc(fileHref)}" target="_blank" rel="noopener"><i class="fas fa-up-right-from-square"></i>${h('crr_open_file', 'Open file')}</a>` : ''}`);
    };

    // ---- Uploading ----
    const submitDetails = async (receipt, details) => {
      if (!canRequest || !window.PaymentsAPI?.reimbursements?.submit || !receipt?.id) return;
      try {
        const response = await window.PaymentsAPI.reimbursements.submit(orgId(context), receipt.id, { funding_source:details.funding_source, project_id:details.project_id, note:details.note, amount_cents:receiptTotal(receipt) });
        Object.assign(receipt, response?.receipt || {});
      } catch (error) {
        // A personal receipt whose total could not be read cannot be reimbursed yet; the office settles it. Others
        // in the batch still go through.
        receipt.reimbursement_error = statusError(error, '');
        if (details.funding_source === 'personal' && !receipt.reimbursement_request?.status) receipt.status = 'needs_review';
      }
    };

    // No connection now: the upload then waits for the details and carries them, so the device can keep it whole.
    const offlineNow = () => window.PlatformOffline?.state?.()?.online === false || navigator.onLine === false;
    const detailsBody = (details) => (canRequest && clean(details?.funding_source)
      ? { funding_source:details.funding_source, project_id:clean(details.project_id), note:clean(details.note) }
      : {});

    const runUpload = async (batch, items, options = {}) => {
      const files = items.map((item) => item.file);
      items.forEach((item) => { item.status = 'reading'; item.local_error = ''; });
      render();
      batch.renderStrip?.();
      // Online the upload starts while the person answers; offline (or sent again after the connection went) it
      // waits for the answers and carries them.
      const carry = options.carry === true || offlineNow();
      const sent = carry ? await batch.details : null;
      if (destroyed) return;
      const offlineAgain = [];
      let result = null;
      try {
        result = await window.PaymentsAPI.receipts.uploadBatchFor(orgId(context), files, {
          concurrency:4,
          owner:{ kind:'organization_user', id:userId(context) },
          associations:[{ kind:'organization_user', id:userId(context) }],
          idempotency_key:`crew-${userId(context)}-${Date.now()}`,
          metadata:{ source:'crew_receipts_app' },
          ...(carry ? { reimbursement:detailsBody(sent) } : {}),
          onUpdate:(update) => {
            const item = items[update.index];
            if (!item || update.status !== 'error') return;
            // The connection went before it was sent: sent again with its details, which the device keeps.
            if (update.offline && !carry) { offlineAgain.push(item); return; }
            item.status = 'error';
            item.local_error = clean(update.error) || t('crr_upload_failed_short', 'Upload failed');
            render();
            batch.renderStrip?.();
          }
        });
      } catch (error) {
        items.forEach((item) => { item.status = 'error'; item.local_error = statusError(error, t('crr_upload_failed_short', 'Upload failed')); });
        render();
        return;
      }
      const details = carry ? sent : await batch.details;
      for (const entry of result.items || []) {
        const item = items[entry.index];
        if (!item || entry.status !== 'ready' || !entry.receipt) continue;
        if (entry.receipt.offline_waiting) {
          // Kept on the device: Recent shows it waiting until the server's receipt replaces it.
          Object.assign(item, { status:'waiting', offline_waiting:true, local_id:clean(entry.receipt.id), uploaded_at:entry.receipt.uploaded_at, reimbursement_request:entry.receipt.reimbursement_request });
          continue;
        }
        if (carry) {
          const answer = obj(entry.result);
          if (answer.reimbursement_error) {
            entry.receipt.reimbursement_error = clean(answer.reimbursement_error.message);
            if (clean(details?.funding_source) === 'personal' && !entry.receipt.reimbursement_request?.status) entry.receipt.status = 'needs_review';
          }
        } else await submitDetails(entry.receipt, details);
        pending = pending.filter((other) => other !== item);
        receipts = [entry.receipt, ...receipts.filter((other) => other.id !== entry.receipt.id)];
        if (item.local_url) { URL.revokeObjectURL(item.local_url); objectUrls.delete(item.local_url); }
      }
      if (destroyed) return;
      render();
      if (offlineAgain.length) { await runUpload(batch, offlineAgain, { carry:true }); return; }
      const failed = items.filter((item) => item.status === 'error').length;
      if (failed) Portal.ui?.showToast?.(t('crr_toast_failed_title', 'Some receipts didn’t upload'), t('crr_toast_failed_body', 'Tap a receipt marked Needs attention to try again.'), false);
    };

    // ---- Receipts waiting on the device ----
    const isReceiptChange = (entry) => entry?.contract === 'crew' && entry?.write === 'crew.receipt.upload';
    const waitingFor = (entry) => pending.find((item) => (item.queue_id && item.queue_id === entry.id) || (item.offline_waiting && arr(entry.records).map(String).includes(clean(item.local_id))));
    // Waiting from before this page (the photo stays with the queued upload, so these show the file's icon).
    const loadWaiting = async () => {
      const entries = await window.PlatformOffline?.pending?.().catch(() => null);
      if (destroyed || !Array.isArray(entries)) return;
      let added = false;
      for (const entry of entries.filter(isReceiptChange)) {
        const known = waitingFor(entry);
        if (known) { known.queue_id = entry.id; continue; }
        const failed = ['failed', 'parked', 'conflict'].includes(entry.state);
        pending.push({ local_id:clean(arr(entry.records)[0]) || entry.id, queue_id:entry.id, offline_waiting:!failed, status:'waiting', file_name:clean(entry.label?.detail), uploaded_at:new Date(entry.createdAt || Date.now()).toISOString(), local_error:failed ? t('crr_status_attention', 'Needs attention') : '' });
        added = true;
      }
      if (added) render();
    };
    const offlineEvents = [];
    const onQueueChange = (type) => (entry) => {
      if (destroyed || !isReceiptChange(entry)) return;
      const item = waitingFor(entry);
      if (!item) return;
      const oldId = clean(item.local_id);
      item.queue_id = entry.id;
      if (type === 'synced') {
        const receipt = obj(obj(entry.response).receipt);
        pending = pending.filter((other) => other !== item);
        if (item.local_url) { URL.revokeObjectURL(item.local_url); objectUrls.delete(item.local_url); }
        if (receipt.id) { receipts = [receipt, ...receipts.filter((other) => other.id !== receipt.id)]; patchRow(oldId, receipt); }
        else patchRow(oldId, null);
      } else if (type === 'discarded') {
        pending = pending.filter((other) => other !== item);
        patchRow(oldId, null);
      } else {
        Object.assign(item, { offline_waiting:false, local_error:t('crr_status_attention', 'Needs attention') });
        patchRow(oldId, item);
      }
    };
    for (const type of ['synced', 'failed', 'conflict', 'discarded']) {
      const stop = window.PlatformOffline?.on?.(type, onQueueChange(type));
      if (typeof stop === 'function') offlineEvents.push(stop);
    }

    const handleFiles = (filesValue) => {
      const files = Array.from(filesValue || []).filter(Boolean);
      if (!files.length || !window.PaymentsAPI?.receipts?.uploadBatchFor) return;
      const stamp = Date.now();
      const items = files.map((file, index) => {
        const local_url = /^image\/(jpe?g|png|webp|gif|avif|bmp)$/i.test(file.type) ? URL.createObjectURL(file) : '';
        if (local_url) objectUrls.add(local_url);
        return { local_id:`local-${stamp}-${index}`, file, file_name:clean(file.name), local_url, local_type:file.type, status:'reading' };
      });
      const batch = { items, renderStrip:null, details:null };
      items.forEach((item) => { item.batch = batch; });
      pending = [...items, ...pending];
      batch.details = canRequest ? askDetails(batch) : Promise.resolve({});
      void runUpload(batch, items);
    };

    const retry = async (item) => {
      if (item.status === 'reading' || !item.file) return;
      await runUpload(item.batch, [item], { carry:offlineNow() });
    };

    // ---- Events ----
    const cameraInput = root.querySelector('[data-camera-input]');
    const fileInput = root.querySelector('[data-file-input]');
    const onClick = (event) => {
      if (event.target.closest('[data-camera]')) cameraInput?.click();
      else if (event.target.closest('[data-file]')) fileInput?.click();
      else if (event.target.closest('[data-crr-retry-load]')) void load();
      else {
        const row = event.target.closest('[data-crr-open]');
        if (row && listRoot.contains(row)) openDetail(row.dataset.crrOpen);
      }
    };
    root.addEventListener('click', onClick);
    const takeFiles = (input) => () => { const files = Array.from(input.files || []); input.value = ''; handleFiles(files); };
    cameraInput?.addEventListener('change', takeFiles(cameraInput));
    fileInput?.addEventListener('change', takeFiles(fileInput));

    void load();
    void loadProjects();
    void loadWaiting();
    return {
      destroy(){
        destroyed = true;
        offlineEvents.forEach((stop) => stop());
        closeSheet();
        root.removeEventListener('click', onClick);
        objectUrls.forEach((url) => URL.revokeObjectURL(url));
        root.innerHTML = '';
      }
    };
  }

  window.FirstMateCrewReceipts = { mount, RECEIPT_ACCEPT };
})();
