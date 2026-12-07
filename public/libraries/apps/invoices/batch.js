/* public/libraries/apps/invoices/batch.js
 * Batch invoicing (docs/architecture/batch-invoicing.md): one sheet over the Invoices tab with three steps.
 * Choose: every project with something to bill, checked by default when something is due; filters; open a row to
 * pick its payments and how it is sent. Review: totals, one message for all, rows with problems first with their fix.
 * Send: rows go four at a time, each showing its own outcome; failed rows can be retried with the same batch id, which
 * the server makes idempotent per row.
 *
 * window.FirstMateInvoiceBatch.open({ orgId, host, api, canSetUpPayments, startPaymentsSetup, onShowBatch, onClose,
 *   preselect }) → { close(), isOpen() }. `api` is { candidates(orgId), sendItem(orgId, batchId, body), batches(orgId) }.
 * The sheet fills `host` and lays out by its own width (container queries), never the screen's.
 * Every string is in STRINGS, namespace `invoices-batch`.
 */
(function(){
  if (window.FirstMateInvoiceBatch) return;
  const NS = 'invoices-batch';
  const STRINGS = {
    title:'Batch invoice',
    step_choose:'Choose',
    step_review:'Review',
    step_send:'Send',
    close:'Close',
    past_batches:'Past batches',
    loading:'Finding what is ready to bill…',
    load_failed:'What is ready to bill could not load.',
    try_again:'Try again',
    empty_title:'Nothing to invoice',
    empty_body:'Every payment from a signed payment schedule already has an invoice.',
    search:'Search customers, projects, addresses',
    filter_all:'All',
    filter_due:'Due now',
    filter_overdue:'Overdue',
    filter_later:'Not due yet',
    filter_branch:'Branch',
    filter_branch_all:'All branches',
    filter_stage:'Stage',
    filter_stage_all:'All stages',
    filter_amount:'Amount',
    filter_amount_min:'At least',
    filter_amount_max:'At most',
    filter_amount_clear:'Clear',
    filter_amount_range:{ message:'{min} – {max}', format:'icu' },
    filter_amount_from:{ message:'{min} or more', format:'icu' },
    filter_amount_to:{ message:'Up to {max}', format:'icu' },
    filters_clear:'Clear filters',
    col_customer:'Customer · project',
    col_due:'What’s due',
    col_when:'Due',
    col_amount:'Amount',
    col_send:'Email',
    select_all:'Select every row shown',
    select_row:{ message:'Invoice {name}', format:'icu' },
    open_row:'Choose payments and sending',
    more_payments:{ message:'+{count}', format:'icu' },
    nothing_chosen:'No payments chosen',
    due_on:{ message:'Due {date}', format:'icu' },
    days_late:{ message:'{count, plural, one {# day late} other {# days late}}', format:'icu' },
    due_today:'Due today',
    not_due:'Later',
    no_date:'On a milestone',
    email_off:'Not emailed',
    no_email:'No email',
    invoiced_today:'Invoiced today',
    status_due:'Due',
    status_overdue:'Overdue',
    status_partially_paid:'Partly paid',
    status_scheduled:'Scheduled',
    detail_payments:'Payments to bill',
    detail_send:'Sending',
    detail_email:'Email this invoice',
    detail_to:'To',
    detail_portal:'Include the customer portal link to pay',
    detail_message:'Message',
    detail_message_same:'Same as the rest of the batch',
    detail_message_own:'Write one for this customer',
    detail_message_placeholder:'Only this customer gets this message.',
    no_rows_shown:'No rows match these filters.',
    selected:{ message:'{count, plural, one {# invoice} other {# invoices}}', format:'icu' },
    selected_of:{ message:'{count} of {total} selected', format:'icu' },
    hidden_selected:{ message:'{count, plural, one {# checked row is hidden by filters} other {# checked rows are hidden by filters}}', format:'icu' },
    review_button:{ message:'{count, plural, =0 {Review} one {Review # invoice} other {Review # invoices}}', format:'icu' },
    back:'Back',
    total_invoices:'Invoices',
    total_amount:'Total',
    total_emailed:'Emailed',
    total_attention:'Need attention',
    terms_receipt:'Due on receipt',
    terms_days:{ message:'{count, plural, one {Due # day after issue} other {Due # days after issue}}', format:'icu' },
    no_online_title:'Customers can’t pay online yet',
    no_online_body:'These invoices go out without a Pay button. Set up payments to add one.',
    set_up_payments:'Set up payments',
    message_label:'Message to every customer',
    message_hint:'Added to each invoice email, above the invoice. A customer with their own message gets that instead.',
    message_default:'Leave empty to say: Your invoice [number] for [amount] is attached.',
    sent_total:{ message:'{amount} invoiced', format:'icu' },
    retry_hint:'Retry sends only the rows that didn’t go out. Nothing is billed or emailed twice.',
    portal_all:'Include the customer portal link to pay',
    attention_title:{ message:'{count, plural, one {# needs attention} other {# need attention}}', format:'icu' },
    skip_all:{ message:'{count, plural, one {Skip it} other {Skip these #}}', format:'icu' },
    problem_no_email:'No email address',
    problem_bad_email:'That email address doesn’t look right',
    problem_nothing:'No payments chosen',
    problem_today:{ message:'Already invoiced today ({number})', format:'icu' },
    fix_email_placeholder:'customer@email.com',
    fix_email_save:'Use this address',
    fix_no_email:'Create without emailing',
    fix_choose:'Choose payments',
    fix_keep:'Invoice anyway',
    fix_skip:'Skip',
    ready_title:{ message:'Ready · {count}', format:'icu' },
    will_email:{ message:'Emails {email}', format:'icu' },
    will_create:'Created, not emailed',
    send_button:{ message:'{count, plural, one {Send # invoice · {amount}} other {Send # invoices · {amount}}}', format:'icu' },
    create_button:{ message:'{count, plural, one {Create # invoice · {amount}} other {Create # invoices · {amount}}}', format:'icu' },
    fix_first:{ message:'{count, plural, one {Fix or skip the row above to send} other {Fix or skip the # rows above to send}}', format:'icu' },
    nothing_to_send:'Nothing to send: every row was skipped.',
    sending:{ message:'Sending {done} of {total}…', format:'icu' },
    sent_all:{ message:'{count, plural, one {# invoice sent} other {# invoices sent}}', format:'icu' },
    sent_all_created:{ message:'{count, plural, one {# invoice created} other {# invoices created}}', format:'icu' },
    sent_some:{ message:'{ok} done · {failed} didn’t go out', format:'icu' },
    sent_none:{ message:'{count, plural, one {The invoice didn’t go out} other {None of the # invoices went out}}', format:'icu' },
    stopped:{ message:'Stopped · {ok} done, {left} not sent', format:'icu' },
    stopped_hint:'Rows not sent are still in Needs invoicing.',
    row_queued:'Waiting',
    row_working:'Sending…',
    row_sent:{ message:'Emailed to {email}', format:'icu' },
    row_already:{ message:'Already emailed to {email}', format:'icu' },
    row_created:'Created, not emailed',
    row_partial:'Invoice made, email didn’t go',
    row_failed:'Didn’t go out',
    retry:{ message:'{count, plural, one {Retry #} other {Retry #}}', format:'icu' },
    see_invoices:'See these invoices',
    done:'Done',
    stop_title:'Stop sending?',
    stop_body:'Invoices already started will finish. The rest won’t be sent and stay in Needs invoicing.',
    stop_keep:'Keep sending',
    stop_confirm:'Stop',
    leave_title:'Leave this batch?',
    leave_body:'Nothing has been sent. Your choices will be lost.',
    leave_keep:'Stay',
    leave_confirm:'Leave',
    past_title:'Past batches',
    past_empty:'No batches yet. Batches you send show up here.',
    past_row:{ message:'{count, plural, one {# invoice} other {# invoices}} · {amount}', format:'icu' },
    past_emailed:{ message:'{count} emailed', format:'icu' },
    past_by:{ message:'by {name}', format:'icu' },
    error_generic:'Something went wrong. Try again.',
    error_offline:'No connection. Try again when you are back online.',
    keys_hint:'↑↓ move · Space check · → open · Ctrl+Enter next',
    // Drawn by the Invoices tab itself (apps/invoices/app.js).
    header_button:'Batch invoice',
    needs_title:{ message:'{count} projects are ready to bill · {amount}', format:'icu' },
    needs_body:'Check the ones to invoice, review, and send them in one go.',
    needs_button:'Invoice them together',
    list_batch:'Batch',
    list_batch_count:{ message:'{count} invoices · {amount}', format:'icu' },
    list_batch_clear:'Show all invoices'
  };

  /* ---------- words ---------- */

  function format(message, values){
    const data = values || {};
    let out = '';
    for (let at = 0; at < message.length; at++) {
      const char = message[at];
      if (char !== '{') { out += char; continue; }
      let depth = 1, end = at + 1;
      while (end < message.length && depth) { if (message[end] === '{') depth++; else if (message[end] === '}') depth--; end++; }
      const inner = message.slice(at + 1, end - 1);
      at = end - 1;
      const plural = inner.match(/^\s*(\w+)\s*,\s*plural\s*,([\s\S]*)$/);
      if (!plural) { const name = inner.trim(); out += data[name] == null ? '' : String(data[name]); continue; }
      const count = Number(data[plural[1]]);
      const forms = {};
      const body = plural[2];
      for (let i = 0; i < body.length; i++) {
        const open = body.indexOf('{', i);
        if (open < 0) break;
        let level = 1, close = open + 1;
        while (close < body.length && level) { if (body[close] === '{') level++; else if (body[close] === '}') level--; close++; }
        forms[body.slice(i, open).trim()] = body.slice(open + 1, close - 1);
        i = close - 1;
      }
      const chosen = forms['=' + count] != null ? forms['=' + count] : (count === 1 && forms.one != null ? forms.one : forms.other || '');
      out += format(chosen.replace(/#/g, String(count)), data);
    }
    return out;
  }
  function T(key, values){
    const entry = STRINGS[key];
    const fallback = entry == null ? key : (typeof entry === 'object' ? entry.message : entry);
    const language = window.PlatformLanguage;
    try { if (language && typeof language.text === 'function') return String(language.text(NS, key, fallback, values || {})); } catch (_) { /* fall through */ }
    return format(fallback, values);
  }
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[match]));
  const H = (key, values) => esc(T(key, values));
  const clean = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const locale = () => { try { return window.PlatformLanguage?.formatLocale?.('en-US') || 'en-US'; } catch (_) { return 'en-US'; } };
  function money(cents){
    const value = Number(cents) || 0;
    return new Intl.NumberFormat(locale(), { style:'currency', currency:'USD', maximumFractionDigits:value % 100 === 0 ? 0 : 2 }).format(value / 100);
  }
  function shortDate(value){
    const text = clean(value);
    if (!text) return '';
    const date = new Date(text.length === 10 ? `${text}T12:00:00` : text);
    return Number.isNaN(date.getTime()) ? text : date.toLocaleDateString(locale(), { month:'short', day:'numeric' });
  }
  function dateTime(value){
    const date = new Date(clean(value));
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(locale(), { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' });
  }
  function daysLate(value){
    const text = clean(value).slice(0, 10);
    const due = Date.parse(`${text}T00:00:00`);
    if (!Number.isFinite(due)) return null;
    const now = new Date();
    const today = Date.parse(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}T00:00:00`);
    return Math.round((today - due) / 86400000);
  }
  const READY = ['due', 'overdue', 'partially_paid'];
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const coarse = () => !!window.matchMedia?.('(pointer: coarse)')?.matches;

  /* ---------- styles ---------- */

  function injectStyles(){
    if (document.getElementById('fm-invoice-batch-css')) return;
    const style = document.createElement('style');
    style.id = 'fm-invoice-batch-css';
    style.textContent = `
.ib-sheet{position:absolute;inset:0;z-index:40;display:flex;flex-direction:column;min-height:0;background:#f8fafc;color:#101828;container-type:inline-size;container-name:ib;font-size:13px;animation:ibIn .18s ease-out}
.ib-sheet *{box-sizing:border-box}
@keyframes ibIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce){.ib-sheet{animation:none}}
.ib-sheet button{font:inherit}
.ib-sheet em{font-style:normal}
.ib-head{flex:0 0 auto;display:flex;align-items:center;gap:12px;padding:14px 18px;background:#fff;border-bottom:1px solid #eaecf0}
.ib-x{flex:0 0 auto;width:36px;height:36px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.ib-x:hover{background:#f9fafb}
.ib-title{flex:1;min-width:0;display:flex;align-items:center;gap:18px}
.ib-title h2{margin:0;font-size:18px;font-weight:1000;letter-spacing:-.2px;white-space:nowrap}
.ib-steps{display:flex;align-items:center;gap:6px;margin:0;padding:0;list-style:none}
.ib-steps li{display:flex;align-items:center;gap:6px;color:#98a2b3;font-size:12px;font-weight:900;white-space:nowrap}
.ib-steps li+li::before{content:'';width:18px;height:1px;background:#d0d5dd;margin-right:2px}
.ib-steps b{width:20px;height:20px;border-radius:999px;border:1px solid #d0d5dd;display:inline-flex;align-items:center;justify-content:center;font-size:10.5px;font-weight:1000;background:#fff}
.ib-steps li.on{color:#101828}
.ib-steps li.on b{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.ib-steps li.was{color:#475467}
.ib-steps li.was b{background:#ecfdf3;border-color:#abefc6;color:#067647}
.ib-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:38px;padding:8px 14px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;font-size:12.5px;font-weight:900;cursor:pointer;white-space:nowrap}
.ib-btn:hover:not(:disabled){background:#f9fafb}
.ib-btn:disabled{opacity:.5;cursor:default}
.ib-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.ib-btn.primary:hover:not(:disabled){filter:brightness(.95);background:var(--primary,#d93025)}
.ib-btn.ghost{border-color:transparent;background:transparent}
.ib-btn.small{min-height:30px;padding:5px 10px;font-size:11.5px;border-radius:8px}
.ib-link{border:0;background:none;padding:0;color:var(--primary-readable,var(--primary,#d93025));font-size:12px;font-weight:900;cursor:pointer}
.ib-link:hover{text-decoration:underline}
.ib-sheet :focus-visible{outline:2px solid rgba(var(--primary-rgb,217,48,37),.55);outline-offset:2px}
.ib-tools{flex:0 0 auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:12px 18px 0}
.ib-search{flex:1 1 260px;min-width:200px;max-width:380px;display:flex;align-items:center;gap:8px;height:38px;padding:0 11px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#98a2b3}
.ib-search input{flex:1;min-width:0;border:0;outline:0;background:transparent;font:inherit;font-size:13px;color:#101828}
.ib-search input:focus-visible{outline:none}
.ib-search:focus-within{border-color:rgba(var(--primary-rgb,217,48,37),.55);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.12)}
.ib-scroll{flex:1 1 auto;display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
.ib-chips{display:flex;gap:6px}
.ib-chip{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 12px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#475467;font-size:12px;font-weight:900;cursor:pointer;white-space:nowrap}
.ib-chip:hover{border-color:rgba(var(--primary-rgb,217,48,37),.35);color:var(--primary-readable,var(--primary,#d93025))}
.ib-chip.on{border-color:rgba(var(--primary-rgb,217,48,37),.4);background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
.ib-chip em{font-style:normal;min-width:18px;padding:0 6px;border-radius:999px;background:#eef2f6;color:#344054;font-size:10.5px;line-height:17px;text-align:center}
.ib-chip.on em{background:rgba(var(--primary-rgb,217,48,37),.14);color:inherit}
.ib-select{height:34px;max-width:180px;padding:0 28px 0 11px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;color:#475467;font:inherit;font-size:12px;font-weight:900;cursor:pointer}
.ib-select.on{border-color:rgba(var(--primary-rgb,217,48,37),.4);background-color:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
.ib-amount{position:relative}
.ib-pop{position:absolute;top:40px;left:0;z-index:5;width:240px;padding:12px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;box-shadow:0 14px 40px rgba(15,23,42,.18);display:grid;gap:10px}
.ib-pop label{display:grid;gap:4px;color:#475467;font-size:11px;font-weight:900}
.ib-pop input{height:36px;border:1px solid #d0d5dd;border-radius:9px;padding:0 10px;font:inherit;font-size:13px}
.ib-pop footer{display:flex;justify-content:space-between;align-items:center}
.ib-body{flex:1;min-height:0;overflow:auto;padding:12px 18px 18px;overscroll-behavior:contain}
.ib-list{border:1px solid #e4e7ec;border-radius:14px;background:#fff;overflow:hidden}
.ib-row{display:grid;grid-template-columns:44px minmax(0,1.5fr) minmax(0,1.15fr) 118px 104px minmax(0,1fr) 40px;align-items:center;min-height:58px;border-top:1px solid #f2f4f7;cursor:default}
.ib-row:first-child{border-top:0}
.ib-row>*{min-width:0;padding:9px 8px}
.ib-headrow{min-height:40px;background:#f9fafb;color:#475467;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em;position:sticky;top:0;z-index:1}
.ib-row[data-row]:hover{background:#fcfcfd}
.ib-row[data-row]:focus{outline:none;box-shadow:inset 3px 0 0 var(--primary,#d93025);background:#fcfcfd}
.ib-row.checked{background:rgba(var(--primary-rgb,217,48,37),.035)}
.ib-row[data-row]:not(.checked) .ib-amt,.ib-row[data-row]:not(.checked) .ib-what{color:#98a2b3}
.ib-row.checked:hover{background:rgba(var(--primary-rgb,217,48,37),.06)}
.ib-check{display:flex;align-items:center;justify-content:center;align-self:stretch;cursor:pointer;padding:0}
.ib-check input{width:17px;height:17px;margin:0;accent-color:var(--primary,#d93025);cursor:pointer}
.ib-who strong{display:block;font-size:13px;font-weight:900;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ib-who span{display:block;margin-top:2px;color:#667085;font-size:11.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ib-what{display:flex;align-items:center;gap:6px;color:#344054;font-weight:800}
.ib-what span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ib-what em{flex:0 0 auto;font-style:normal;padding:1px 7px;border-radius:999px;background:#eef2f6;color:#475467;font-size:10.5px;font-weight:1000}
.ib-what.none{color:#98a2b3;font-weight:700}
.ib-when{display:flex;flex-direction:column;gap:2px;font-size:12px;font-weight:800;color:#475467}
.ib-late{color:#b42318;font-size:11px;font-weight:900}
.ib-soon{color:#98a2b3;font-size:11px;font-weight:800}
.ib-amt{text-align:right;font-size:14px;font-weight:1000;font-variant-numeric:tabular-nums}
.ib-amt.zero{color:#98a2b3}
.ib-headrow .ib-amt{font-size:10px}
.ib-mail{display:flex;align-items:center;gap:6px;color:#475467;font-size:12px;font-weight:700}
.ib-mail i{color:#98a2b3}
.ib-mail span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ib-flag{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:999px;font-size:10.5px;font-weight:1000;white-space:nowrap}
.ib-flag.warn{background:#fffaeb;color:#93370d}
.ib-flag.info{background:#eff8ff;color:#175cd3}
.ib-flag.off{background:#f2f4f7;color:#667085}
.ib-open{width:32px;height:32px;margin:0 auto;padding:0!important;border:1px solid transparent;border-radius:9px;background:transparent;color:#667085;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.ib-open:hover{background:#f2f4f7;color:#101828}
.ib-open i{transition:transform .15s}
.ib-open[aria-expanded="true"] i{transform:rotate(90deg)}
.ib-detail{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:18px;padding:4px 18px 16px 52px;border-top:1px dashed #eaecf0;background:#fcfcfd}
.ib-detail h4{margin:12px 0 8px;color:#667085;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.06em}
.ib-pay{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid #eaecf0;border-radius:10px;background:#fff;cursor:pointer}
.ib-pay+.ib-pay{margin-top:6px}
.ib-pay input{width:16px;height:16px;margin:0;accent-color:var(--primary,#d93025)}
.ib-pay span{flex:1;min-width:0;font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ib-pay small{color:#667085;font-size:11px;font-weight:800;white-space:nowrap}
.ib-pay b{font-variant-numeric:tabular-nums}
.ib-pill{display:inline-flex;padding:2px 8px;border-radius:999px;background:#f2f4f7;color:#475467;font-size:10px;font-weight:1000;white-space:nowrap}
.ib-pill.due,.ib-pill.partially_paid{background:#eff8ff;color:#175cd3}
.ib-pill.overdue{background:#fef3f2;color:#b42318}
.ib-toggle{display:flex;align-items:center;gap:9px;margin:4px 0;font-weight:800;color:#344054;cursor:pointer}
.ib-toggle input{width:16px;height:16px;margin:0;accent-color:var(--primary,#d93025)}
.ib-field{display:grid;gap:4px;margin:8px 0 0;color:#475467;font-size:11px;font-weight:900}
.ib-field input,.ib-field textarea,.ib-msg textarea,.ib-fix input{width:100%;border:1px solid #d0d5dd;border-radius:9px;padding:8px 10px;font:inherit;font-size:13px;color:#101828;background:#fff}
.ib-field textarea{min-height:64px;resize:vertical}
.ib-field input:disabled{background:#f9fafb;color:#98a2b3}
.ib-empty-list{padding:34px 16px;text-align:center;color:#667085;font-weight:800}
.ib-state{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:30px;text-align:center;color:#667085;font-weight:800}
.ib-state i{font-size:28px;color:#98a2b3}
.ib-state strong{color:#101828;font-size:16px}
.ib-foot{flex:0 0 auto;display:flex;align-items:center;gap:12px;padding:12px 18px calc(12px + env(safe-area-inset-bottom,0px));background:#fff;border-top:1px solid #eaecf0}
.ib-sum{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.ib-sum strong{font-size:14px;font-weight:1000}
.ib-sum span{color:#667085;font-size:11.5px;font-weight:800;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ib-sum span.warn{color:#93370d}
.ib-keys{color:#98a2b3;font-size:11px;font-weight:800;white-space:nowrap}
.ib-totals{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.ib-tile{border:1px solid #e4e7ec;border-radius:13px;background:#fff;padding:12px 14px}
.ib-tile span{display:block;color:#667085;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.06em}
.ib-tile strong{display:block;margin-top:5px;font-size:21px;font-weight:1000;font-variant-numeric:tabular-nums}
.ib-tile small{display:block;margin-top:2px;color:#667085;font-size:11px;font-weight:800}
.ib-tile.warn{border-color:#fedf89;background:#fffcf5}
.ib-tile.warn strong{color:#b54708}
.ib-notice{display:flex;align-items:center;gap:12px;margin-top:12px;padding:10px 12px 10px 14px;border:1px solid #f2ca72;border-radius:12px;background:#fffaeb;color:#794c00}
.ib-notice>i{font-size:15px}
.ib-notice div{flex:1;min-width:0;font-size:12px;font-weight:700;line-height:1.4}
.ib-notice strong{display:block;color:#101828;font-size:13px;font-weight:900}
.ib-card{margin-top:12px;padding:14px;border:1px solid #e4e7ec;border-radius:13px;background:#fff}
.ib-msg{display:grid;gap:6px}
.ib-msg>span{color:#344054;font-size:12px;font-weight:1000}
.ib-msg small{color:#667085;font-size:11.5px;font-weight:700}
.ib-msg textarea{min-height:72px;resize:vertical}
.ib-sec{margin-top:16px}
.ib-sec h3{display:flex;align-items:center;gap:10px;margin:0 0 8px;color:#344054;font-size:12px;font-weight:1000;text-transform:uppercase;letter-spacing:.05em}
.ib-sec h3 .ib-link{margin-left:auto;text-transform:none;letter-spacing:0}
.ib-sec.attn h3{color:#b54708}
.ib-rlist{border:1px solid #e4e7ec;border-radius:13px;background:#fff;overflow:hidden}
.ib-sec.attn .ib-rlist{border-color:#fedf89}
.ib-rrow{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1.3fr) 104px;gap:6px 14px;align-items:center;padding:11px 14px;border-top:1px solid #f2f4f7}
.ib-rrow:first-child{border-top:0}
.ib-rrow .ib-amt{grid-column:3}
.ib-rmeta{display:flex;align-items:center;gap:7px;color:#475467;font-size:12px;font-weight:700;min-width:0}
.ib-rmeta span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ib-problem{grid-column:1 / -1;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;border-radius:10px;background:#fffaeb}
.ib-problem>b{display:inline-flex;align-items:center;gap:6px;color:#93370d;font-size:12px;font-weight:900;margin-right:auto}
.ib-fix{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ib-fix input{width:220px;height:32px;padding:0 10px;font-size:12.5px}
.ib-fix input.bad{border-color:#fda29b}
.ib-progress{height:6px;border-radius:999px;background:#eaecf0;overflow:hidden}
.ib-progress i{display:block;height:100%;background:var(--primary,#d93025);border-radius:inherit;transition:width .25s ease}
.ib-progress.done i{background:#12b76a}
.ib-progress.mixed i{background:#f79009}
.ib-headline{display:flex;align-items:center;gap:12px;margin-bottom:12px}
.ib-headline>i{width:40px;height:40px;border-radius:12px;display:flex;align-items:center;justify-content:center;font-size:17px;background:#f2f4f7;color:#475467;flex:0 0 auto}
.ib-headline.ok>i{background:#ecfdf3;color:#067647}
.ib-headline.mixed>i{background:#fffaeb;color:#b54708}
.ib-headline.bad>i{background:#fef3f2;color:#b42318}
.ib-headline div{flex:1;min-width:0}
.ib-headline strong{display:block;font-size:17px;font-weight:1000}
.ib-headline span{display:block;margin-top:2px;color:#667085;font-size:12px;font-weight:700}
.ib-srow{display:grid;grid-template-columns:22px minmax(0,1.3fr) minmax(0,1.4fr) 104px;gap:10px;align-items:center;padding:10px 14px;border-top:1px solid #f2f4f7}
.ib-srow:first-child{border-top:0}
.ib-srow>i{text-align:center}
.ib-srow .ib-sstate{font-size:12px;font-weight:800;color:#475467;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ib-srow.sent>i,.ib-srow.created>i{color:#12b76a}
.ib-srow.failed>i,.ib-srow.partial>i{color:#d92d20}
.ib-srow.failed .ib-sstate,.ib-srow.partial .ib-sstate{color:#b42318;white-space:normal}
.ib-srow.queued>i{color:#d0d5dd}
.ib-srow.working>i{color:var(--primary,#d93025)}
.ib-srow a{color:inherit;font-weight:900}
.ib-confirm{position:absolute;inset:0;z-index:6;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(15,23,42,.35)}
.ib-confirm>div{width:min(380px,100%);padding:18px;border-radius:14px;background:#fff;box-shadow:0 24px 60px rgba(15,23,42,.35)}
.ib-confirm strong{display:block;font-size:15px;font-weight:1000}
.ib-confirm p{margin:6px 0 16px;color:#475467;font-size:12.5px;line-height:1.45}
.ib-confirm footer{display:flex;justify-content:flex-end;gap:8px}
.ib-past{display:grid;gap:8px}
.ib-prow{display:flex;align-items:center;gap:12px;width:100%;padding:12px 14px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;text-align:left;cursor:pointer;color:#101828}
.ib-prow:hover{border-color:rgba(var(--primary-rgb,217,48,37),.35);background:#fcfcfd}
.ib-prow>i{color:#98a2b3}
.ib-prow div{flex:1;min-width:0}
.ib-prow strong{display:block;font-weight:900}
.ib-prow span{display:block;margin-top:2px;color:#667085;font-size:11.5px;font-weight:700}
.ib-prow em{font-style:normal;color:#067647;font-size:11.5px;font-weight:900;white-space:nowrap}
.ib-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
@container ib (max-width: 980px){
  .ib-row{grid-template-columns:44px minmax(0,1.5fr) minmax(0,1.1fr) 104px 96px minmax(0,.9fr) 40px}
  .ib-keys{display:none}
}
@container ib (max-width: 760px){
  .ib-head{gap:10px;padding:10px 12px}
  .ib-title{flex-direction:column;align-items:flex-start;gap:4px}
  .ib-title h2{font-size:16px}
  .ib-steps li{font-size:11px}
  .ib-steps b{width:18px;height:18px;font-size:10px}
  .ib-head .ib-btn .ib-label{display:none}
  .ib-head .ib-btn{width:38px;padding:0}
  .ib-tools{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;padding:10px 12px 0;gap:6px}
  .ib-tools::-webkit-scrollbar{display:none}
  .ib-tools{flex-wrap:wrap}
  .ib-search{flex:1 1 100%;max-width:none}
  .ib-scroll{flex:0 0 auto;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;margin:0 -12px;padding:0 12px;width:calc(100% + 24px)}
  .ib-scroll::-webkit-scrollbar{display:none}
  .ib-chip,.ib-select{flex:0 0 auto}
  .ib-body{padding:10px 12px 14px}
  .ib-list{border:0;background:transparent;border-radius:0;overflow:visible;display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
  .ib-detail>div{min-width:0}
  .ib-pay{flex-wrap:wrap;row-gap:4px}
  .ib-pay span{flex:1 1 60%}
  .ib-pay small{order:3;flex:1 1 auto;padding-left:26px}
  .ib-pay em{order:4}
  .ib-pay b{margin-left:auto}
  .ib-headrow{display:flex;min-height:0;padding:0 2px;background:transparent;border:0;position:static;text-transform:none;letter-spacing:0;font-size:12px}
  .ib-headrow>:not(.ib-check){display:none}
  .ib-headrow .ib-check{gap:9px;padding:4px 2px}
  .ib-headrow .ib-check::after{content:attr(data-label);color:#475467;font-weight:900}
  .ib-row[data-row]{grid-template-columns:40px minmax(0,1fr) auto 36px;grid-template-areas:"check who amt open" ". when when when" ". mail mail mail";border:1px solid #e4e7ec;border-radius:13px;background:#fff;min-height:0;padding:4px 0}
  .ib-row[data-row].checked{border-color:rgba(var(--primary-rgb,217,48,37),.35)}
  .ib-row[data-row]>*{padding:5px 6px}
  .ib-row[data-row] .ib-check{grid-area:check;align-self:start;padding-top:12px}
  .ib-row[data-row] .ib-who{grid-area:who;padding-top:9px}
  .ib-row[data-row] .ib-amt{grid-area:amt;padding-top:9px}
  .ib-row[data-row] .ib-open{grid-area:open;align-self:start;margin-top:6px}
  .ib-row[data-row] .ib-what{display:none}
  .ib-row[data-row] .ib-when{grid-area:when;flex-direction:row;flex-wrap:wrap;align-items:center;gap:6px;padding-top:0}
  .ib-row[data-row] .ib-when::before{content:attr(data-what);color:#344054;font-weight:800;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .ib-row[data-row] .ib-mail{grid-area:mail;padding-top:0;padding-bottom:9px}
  .ib-detail{grid-template-columns:1fr;gap:0;padding:0 12px 12px;margin-top:-8px;border:1px solid #e4e7ec;border-top:0;border-radius:0 0 13px 13px;background:#fff}
  .ib-row[data-row][data-open]{border-radius:13px 13px 0 0;border-bottom-style:dashed}
  .ib-foot{padding:10px 12px calc(10px + env(safe-area-inset-bottom,0px));gap:10px}
  .ib-foot .ib-btn.primary{flex:0 1 auto;min-height:44px;padding:0 16px}
  .ib-foot .ib-back .ib-label{display:none}
  .ib-sum span,.ib-sum span.warn{white-space:normal;font-size:11px;line-height:1.3}
  .ib-tile{padding:10px 12px}
  .ib-notice{flex-wrap:wrap}
  .ib-notice .ib-btn{margin-left:27px}
  .ib-totals{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
  .ib-tile strong{font-size:18px}
  .ib-rrow{grid-template-columns:minmax(0,1fr) auto;padding:11px 12px}
  .ib-rrow .ib-amt{grid-column:2;grid-row:1}
  .ib-rrow .ib-rmeta{grid-column:1 / -1}
  .ib-fix{width:100%}
  .ib-fix input{flex:1 1 100%;width:auto}
  .ib-srow{grid-template-columns:22px minmax(0,1fr) auto;padding:10px 12px}
  .ib-srow .ib-sstate{grid-column:2 / -1;white-space:normal}
  .ib-pop{position:fixed;left:12px;right:12px;top:auto;bottom:80px;width:auto}
}
`;
    document.head.appendChild(style);
  }

  /* ---------- the sheet ---------- */

  function newBatchId(){
    const random = (window.crypto?.getRandomValues ? Array.from(window.crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('') : Math.random().toString(16).slice(2, 14));
    return `b_${Date.now().toString(36)}${random}`;
  }

  function rowFrom(project, preselect){
    const obligations = array(project.obligations).map(object);
    const defaults = array(project.default_obligation_ids).map(clean).filter(Boolean);
    const customer = object(project.customer);
    const id = clean(project.project_id);
    const ready = defaults.length > 0;
    return {
      id,
      title:clean(project.project_title) || 'Project',
      address:clean(project.project_address),
      customer:clean(customer.name),
      email:clean(customer.email),
      branchId:clean(project.branch_id),
      branchName:clean(project.branch_name),
      stage:clean(project.stage),
      obligations,
      defaults,
      today:project.invoiced_today ? object(project.invoiced_today) : null,
      checked:preselect ? preselect.has(id) : ready,
      // Nothing due yet: the row shows (unchecked) what it would bill, its first payment.
      chosen:new Set(defaults.length ? defaults : obligations.slice(0, 1).map((item) => clean(item.id))),
      send:true,
      recipient:clean(customer.email),
      portal:true,
      ownMessage:false,
      message:'',
      keepToday:false,
      skipped:false,
      open:false,
      status:'',
      result:null,
      error:''
    };
  }
  function chosenObligations(row){ return row.obligations.filter((item) => row.chosen.has(clean(item.id))); }
  function rowAmount(row){ return chosenObligations(row).reduce((sum, item) => sum + (Number(item.open_cents) || 0), 0); }
  function dueKind(row){
    const statuses = row.obligations.map((item) => clean(item.status));
    if (statuses.includes('overdue')) return 'overdue';
    if (statuses.some((status) => READY.includes(status))) return 'due';
    return 'later';
  }
  function earliest(row){
    const list = (row.chosen.size ? chosenObligations(row) : row.obligations).map((item) => clean(item.due_at)).filter(Boolean).sort();
    return list[0] || '';
  }
  function problems(row){
    const out = [];
    if (!row.chosen.size) out.push('nothing');
    if (row.send && !row.recipient) out.push('no_email');
    else if (row.send && !EMAIL.test(row.recipient)) out.push('bad_email');
    if (row.today && !row.keepToday) out.push('today');
    return out;
  }

  function open(options = {}){
    injectStyles();
    const host = options.host;
    if (!host) throw new Error('FirstMateInvoiceBatch.open needs a host element.');
    const api = options.api || {};
    const orgId = clean(options.orgId);
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    const preselect = Array.isArray(options.preselect) && options.preselect.length ? new Set(options.preselect.map(clean)) : null;
    const state = {
      step:'choose',
      loading:true,
      error:'',
      rows:[],
      onlinePayments:true,
      settings:{},
      branches:[],
      filters:{ due:'', branch:'', stage:'', min:'', max:'', q:'' },
      amountOpen:false,
      message:'',
      portal:true,
      batchId:newBatchId(),
      sending:false,
      stop:false,
      finished:false,
      started:false,
      past:null,
      pastOpen:false,
      confirm:null,
      focusId:'',
      closed:false
    };
    const sheet = document.createElement('div');
    sheet.className = 'ib-sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', T('title'));
    sheet.tabIndex = -1;
    host.appendChild(sheet);
    const previousFocus = document.activeElement;

    /* ---- reading ---- */

    async function load(){
      state.loading = true; state.error = ''; draw();
      try {
        const result = object(await api.candidates(orgId));
        if (state.closed) return;
        state.rows = array(result.projects).map((project) => rowFrom(project, preselect));
        state.onlinePayments = result.online_payments !== false;
        state.settings = object(result.settings);
        state.branches = array(result.branches);
      } catch (error) {
        state.error = failure(error, 'load_failed');
      }
      state.loading = false;
      draw();
      if (!coarse()) (sheet.querySelector('[data-ib-search]') || sheet).focus();
    }
    function failure(error, key = 'error_generic'){
      if (navigator.onLine === false) return T('error_offline');
      const message = clean(error?.message);
      return message && !/^(Failed to fetch|NetworkError)/i.test(message) ? message : T(key);
    }

    /* ---- what is shown ---- */

    function matches(row){
      const f = state.filters;
      if (f.due && dueKind(row) !== f.due && !(f.due === 'due' && dueKind(row) === 'overdue')) return false;
      if (f.branch && row.branchId !== f.branch) return false;
      if (f.stage && row.stage !== f.stage) return false;
      const amount = rowAmount(row) || row.obligations.reduce((sum, item) => sum + (Number(item.open_cents) || 0), 0);
      if (f.min !== '' && amount < Math.round(Number(f.min) * 100)) return false;
      if (f.max !== '' && amount > Math.round(Number(f.max) * 100)) return false;
      if (f.q) {
        const q = f.q.toLowerCase();
        if (![row.customer, row.title, row.address, row.email].some((text) => text.toLowerCase().includes(q))) return false;
      }
      return true;
    }
    const shown = () => state.rows.filter(matches);
    const checked = () => state.rows.filter((row) => row.checked);
    const sendable = () => checked().filter((row) => !row.skipped && !problems(row).length);
    const attention = () => checked().filter((row) => !row.skipped && problems(row).length);
    const totalOf = (rows) => rows.reduce((sum, row) => sum + rowAmount(row), 0);
    const filtersOn = () => Object.values(state.filters).some((value) => value !== '');

    /* ---- drawing ---- */

    function stepsHtml(){
      const order = ['choose', 'review', 'send'];
      const at = order.indexOf(state.step);
      return `<ol class="ib-steps" aria-label="${H('title')}">${order.map((step, index) => `<li class="${index === at ? 'on' : index < at ? 'was' : ''}"${index === at ? ' aria-current="step"' : ''}><b>${index < at ? '<i class="fas fa-check" aria-hidden="true"></i>' : index + 1}</b>${H(`step_${step}`)}</li>`).join('')}</ol>`;
    }
    function headHtml(){
      return `<header class="ib-head">
        <button type="button" class="ib-x" data-ib-close aria-label="${H('close')}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
        <div class="ib-title"><h2>${H('title')}</h2>${stepsHtml()}</div>
        ${state.step === 'choose' ? `<button type="button" class="ib-btn ghost" data-ib-past aria-label="${H('past_batches')}" aria-expanded="${state.pastOpen}"><i class="fas fa-clock-rotate-left" aria-hidden="true"></i><span class="ib-label">${H('past_batches')}</span></button>` : ''}
      </header>`;
    }
    function toolsHtml(){
      const f = state.filters;
      const count = (kind) => state.rows.filter((row) => kind === 'due' ? ['due', 'overdue'].includes(dueKind(row)) : dueKind(row) === kind).length;
      const chips = [['', 'filter_all', state.rows.length], ['due', 'filter_due', count('due')], ['overdue', 'filter_overdue', count('overdue')], ['later', 'filter_later', count('later')]]
        .filter(([key, , n]) => !key || n > 0);
      const stages = [...new Set(state.rows.map((row) => row.stage).filter(Boolean))].sort();
      const branches = state.branches.length > 1 ? state.branches : [];
      const amountLabel = f.min !== '' && f.max !== '' ? T('filter_amount_range', { min:money(Number(f.min) * 100), max:money(Number(f.max) * 100) })
        : f.min !== '' ? T('filter_amount_from', { min:money(Number(f.min) * 100) })
        : f.max !== '' ? T('filter_amount_to', { max:money(Number(f.max) * 100) }) : T('filter_amount');
      return `<div class="ib-tools">
        <label class="ib-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-ib-search value="${esc(f.q)}" placeholder="${H('search')}" aria-label="${H('search')}" autocomplete="off"></label>
        <div class="ib-scroll">
          <div class="ib-chips" role="group" aria-label="${H('col_when')}">${chips.map(([key, label, n]) => `<button type="button" class="ib-chip ${f.due === key ? 'on' : ''}" data-ib-due="${key}" aria-pressed="${f.due === key}">${H(label)}<em>${n}</em></button>`).join('')}</div>
          ${branches.length ? `<select class="ib-select ${f.branch ? 'on' : ''}" data-ib-filter="branch" aria-label="${H('filter_branch')}"><option value="">${H('filter_branch_all')}</option>${branches.map((branch) => `<option value="${esc(branch.id)}" ${f.branch === branch.id ? 'selected' : ''}>${esc(branch.name || branch.id)}</option>`).join('')}</select>` : ''}
          ${stages.length > 1 ? `<select class="ib-select ${f.stage ? 'on' : ''}" data-ib-filter="stage" aria-label="${H('filter_stage')}"><option value="">${H('filter_stage_all')}</option>${stages.map((stage) => `<option ${f.stage === stage ? 'selected' : ''}>${esc(stage)}</option>`).join('')}</select>` : ''}
          <span class="ib-amount"><button type="button" class="ib-chip ${f.min !== '' || f.max !== '' ? 'on' : ''}" data-ib-amount aria-expanded="${state.amountOpen}">${esc(amountLabel)} <i class="fas fa-chevron-down" aria-hidden="true" style="font-size:9px"></i></button>
            ${state.amountOpen ? `<div class="ib-pop" role="dialog" aria-label="${H('filter_amount')}">
              <label>${H('filter_amount_min')}<input type="number" min="0" step="1" inputmode="decimal" data-ib-min value="${esc(f.min)}" placeholder="$0"></label>
              <label>${H('filter_amount_max')}<input type="number" min="0" step="1" inputmode="decimal" data-ib-max value="${esc(f.max)}" placeholder="$"></label>
              <footer><button type="button" class="ib-link" data-ib-amount-clear>${H('filter_amount_clear')}</button><button type="button" class="ib-btn small primary" data-ib-amount-done>${H('done')}</button></footer>
            </div>` : ''}</span>
          ${filtersOn() ? `<button type="button" class="ib-btn ghost small" data-ib-clear>${H('filters_clear')}</button>` : ''}
        </div>
      </div>`;
    }
    function whatHtml(row){
      const chosen = chosenObligations(row);
      if (!chosen.length) return `<div class="ib-what none">${H('nothing_chosen')}</div>`;
      return `<div class="ib-what"><span>${esc(chosen.map((item) => clean(item.label) || 'Payment').join(', '))}</span>${chosen.length > 1 ? `<em>${chosen.length}</em>` : ''}</div>`;
    }
    function whenHtml(row){
      const when = earliest(row);
      const late = when ? daysLate(when) : null;
      const kind = chosenObligations(row).some((item) => clean(item.status) === 'overdue') ? 'overdue' : '';
      const what = chosenObligations(row).map((item) => clean(item.label) || 'Payment').join(', ') || T('nothing_chosen');
      let detail = '';
      if (!when) detail = `<span class="ib-soon">${H(row.chosen.size ? 'no_date' : 'not_due')}</span>`;
      else if (late > 0 && (kind || READY.includes(clean(chosenObligations(row)[0]?.status)))) detail = `<span>${esc(shortDate(when))}</span><span class="ib-late">${H('days_late', { count:late })}</span>`;
      else if (late === 0) detail = `<span>${H('due_today')}</span>`;
      else detail = `<span>${esc(shortDate(when))}</span>${dueKind(row) === 'later' ? `<span class="ib-soon">${H('filter_later')}</span>` : ''}`;
      return `<div class="ib-when" data-what="${esc(what)}">${detail}</div>`;
    }
    function mailHtml(row){
      const flags = [];
      if (!row.send) flags.push(`<span class="ib-flag off"><i class="fas fa-envelope-circle-check" aria-hidden="true"></i>${H('email_off')}</span>`);
      else if (!row.recipient) flags.push(`<span class="ib-flag warn"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${H('no_email')}</span>`);
      else flags.push(`<i class="fas fa-envelope" aria-hidden="true"></i><span>${esc(row.recipient)}</span>`);
      if (row.today) flags.push(`<span class="ib-flag info" title="${esc(clean(row.today.invoice_number))}">${H('invoiced_today')}</span>`);
      return `<div class="ib-mail">${flags.join('')}</div>`;
    }
    function detailHtml(row){
      const pays = row.obligations.map((item) => {
        const id = clean(item.id);
        const status = clean(item.status);
        const when = clean(item.due_at) ? T('due_on', { date:shortDate(item.due_at) }) : T('no_date');
        return `<label class="ib-pay"><input type="checkbox" data-ib-pay="${esc(id)}" ${row.chosen.has(id) ? 'checked' : ''}><span>${esc(clean(item.label) || 'Payment')}</span><small>${esc(when)}</small><em class="ib-pill ${esc(status)}">${H(`status_${status}`) || esc(status)}</em><b>${esc(money(item.open_cents))}</b></label>`;
      }).join('');
      return `<div class="ib-detail" data-ib-detail="${esc(row.id)}">
        <div><h4>${H('detail_payments')}</h4>${pays}</div>
        <div><h4>${H('detail_send')}</h4>
          <label class="ib-toggle"><input type="checkbox" data-ib-send ${row.send ? 'checked' : ''}>${H('detail_email')}</label>
          <label class="ib-field">${H('detail_to')}<input type="email" data-ib-recipient value="${esc(row.recipient)}" placeholder="${H('fix_email_placeholder')}" ${row.send ? '' : 'disabled'} autocomplete="off"></label>
          <label class="ib-toggle" style="margin-top:10px"><input type="checkbox" data-ib-portal ${row.portal ? 'checked' : ''} ${row.send ? '' : 'disabled'}>${H('detail_portal')}</label>
          ${row.ownMessage
            ? `<label class="ib-field">${H('detail_message')}<textarea data-ib-own-message placeholder="${H('detail_message_placeholder')}">${esc(row.message)}</textarea></label><button type="button" class="ib-link" data-ib-message-same>${H('detail_message_same')}</button>`
            : `<p style="margin:10px 0 0;color:#667085;font-size:12px;font-weight:700">${H('detail_message')}: ${H('detail_message_same')} · <button type="button" class="ib-link" data-ib-message-own>${H('detail_message_own')}</button></p>`}
        </div>
      </div>`;
    }
    function rowHtml(row){
      const amount = rowAmount(row);
      return `<div class="ib-row ${row.checked ? 'checked' : ''}" role="row" data-row="${esc(row.id)}" tabindex="${row.id === state.focusId ? 0 : -1}" aria-selected="${row.checked}" ${row.open ? 'data-open' : ''}>
        <label class="ib-check" role="gridcell"><input type="checkbox" data-ib-check ${row.checked ? 'checked' : ''} aria-label="${H('select_row', { name:row.customer || row.title })}" tabindex="-1"></label>
        <div class="ib-who" role="gridcell"><strong>${esc(row.customer || row.title)}</strong><span>${esc([row.customer ? row.title : '', row.address && row.address !== row.title ? row.address : '', state.branches.length > 1 ? row.branchName : ''].filter(Boolean).join(' · '))}</span></div>
        <div role="gridcell" style="display:contents">${whatHtml(row)}</div>
        <div role="gridcell" style="display:contents">${whenHtml(row)}</div>
        <div class="ib-amt ${amount ? '' : 'zero'}" role="gridcell">${esc(money(amount))}</div>
        <div role="gridcell" style="display:contents">${mailHtml(row)}</div>
        <button type="button" class="ib-open" data-ib-open aria-expanded="${row.open}" aria-label="${H('open_row')}" tabindex="-1"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>
      </div>${row.open ? detailHtml(row) : ''}`;
    }
    function chooseHtml(){
      if (!state.rows.length) {
        return `<div class="ib-state"><i class="fas fa-circle-check" aria-hidden="true"></i><strong>${H('empty_title')}</strong><span>${H('empty_body')}</span><button type="button" class="ib-btn" data-ib-past><i class="fas fa-clock-rotate-left" aria-hidden="true"></i>${H('past_batches')}</button></div>`;
      }
      const rows = shown();
      const all = rows.length > 0 && rows.every((row) => row.checked);
      const some = rows.some((row) => row.checked);
      return `${toolsHtml()}<div class="ib-body" data-ib-scroll>
        <div class="ib-list" role="grid" aria-multiselectable="true" aria-label="${H('title')}" aria-rowcount="${rows.length + 1}">
          <div class="ib-row ib-headrow" role="row">
            <label class="ib-check" role="columnheader" data-label="${H('select_all')}"><input type="checkbox" data-ib-all ${all ? 'checked' : ''} ${rows.length ? '' : 'disabled'} aria-label="${H('select_all')}" ${!all && some ? 'data-mixed' : ''}></label>
            <div role="columnheader">${H('col_customer')}</div><div role="columnheader">${H('col_due')}</div><div role="columnheader">${H('col_when')}</div><div class="ib-amt" role="columnheader">${H('col_amount')}</div><div role="columnheader">${H('col_send')}</div><div></div>
          </div>
          ${rows.length ? rows.map(rowHtml).join('') : `<div class="ib-empty-list">${H('no_rows_shown')}</div>`}
        </div>
      </div>
      ${chooseFootHtml()}`;
    }
    function chooseFootHtml(){
      const rows = checked();
      const hidden = rows.filter((row) => !matches(row)).length;
      return `<footer class="ib-foot">
        <div class="ib-sum" aria-live="polite"><strong>${H('selected_of', { count:rows.length, total:state.rows.length })} · ${esc(money(totalOf(rows)))}</strong>${hidden ? `<span class="warn">${H('hidden_selected', { count:hidden })}</span>` : `<span class="ib-keys">${H('keys_hint')}</span>`}</div>
        <button type="button" class="ib-btn primary" data-ib-next ${rows.length ? '' : 'disabled'}>${H('review_button', { count:rows.length })}<i class="fas fa-arrow-right" aria-hidden="true"></i></button>
      </footer>`;
    }
    function problemHtml(row){
      const list = problems(row);
      const first = list[0];
      let text = '';
      let fix = '';
      if (first === 'nothing') {
        text = T('problem_nothing');
        fix = `<button type="button" class="ib-btn small" data-ib-fix="choose">${H('fix_choose')}</button>`;
      } else if (first === 'no_email' || first === 'bad_email') {
        text = T(first === 'no_email' ? 'problem_no_email' : 'problem_bad_email');
        fix = `<input type="email" data-ib-fix-email value="${esc(row.recipient)}" placeholder="${H('fix_email_placeholder')}" aria-label="${H('detail_to')}" class="${first === 'bad_email' ? 'bad' : ''}"><button type="button" class="ib-btn small" data-ib-fix="email">${H('fix_email_save')}</button><button type="button" class="ib-btn small" data-ib-fix="no_email">${H('fix_no_email')}</button>`;
      } else if (first === 'today') {
        text = T('problem_today', { number:clean(row.today?.invoice_number) });
        fix = `<button type="button" class="ib-btn small" data-ib-fix="keep">${H('fix_keep')}</button>`;
      }
      return `<div class="ib-problem"><b><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${esc(text)}</b><span class="ib-fix">${fix}<button type="button" class="ib-btn small ghost" data-ib-fix="skip">${H('fix_skip')}</button></span></div>`;
    }
    function reviewRowHtml(row, withProblem){
      const chosen = chosenObligations(row);
      return `<div class="ib-rrow" data-review="${esc(row.id)}">
        <div class="ib-who"><strong>${esc(row.customer || row.title)}</strong><span>${esc([row.customer ? row.title : '', row.address].filter(Boolean).join(' · '))}</span></div>
        <div class="ib-rmeta"><span>${esc(chosen.map((item) => clean(item.label) || 'Payment').join(', ') || T('nothing_chosen'))}</span>${withProblem ? '' : `<span>·</span>${row.send ? `<i class="fas fa-envelope" aria-hidden="true" style="color:#98a2b3"></i><span>${H('will_email', { email:row.recipient })}</span>` : `<span class="ib-flag off">${H('will_create')}</span>`}`}</div>
        <div class="ib-amt">${esc(money(rowAmount(row)))}</div>
        ${withProblem ? problemHtml(row) : ''}
      </div>`;
    }
    function reviewHtml(){
      const ready = sendable();
      const attn = attention();
      const emailed = ready.filter((row) => row.send).length;
      const dueDays = Number(state.settings.default_due_days) || 0;
      const placeholder = T('message_default');
      return `<div class="ib-body" data-ib-scroll>
        <div class="ib-totals">
          <div class="ib-tile"><span>${H('total_invoices')}</span><strong>${ready.length}</strong></div>
          <div class="ib-tile"><span>${H('total_amount')}</span><strong>${esc(money(totalOf(ready)))}</strong><small>${esc(dueDays ? T('terms_days', { count:dueDays }) : T('terms_receipt'))}</small></div>
          <div class="ib-tile"><span>${H('total_emailed')}</span><strong>${emailed}</strong></div>
          <div class="ib-tile ${attn.length ? 'warn' : ''}"><span>${H('total_attention')}</span><strong>${attn.length}</strong></div>
        </div>
        ${state.onlinePayments ? '' : `<div class="ib-notice" role="status"><i class="fas fa-credit-card" aria-hidden="true"></i><div><strong>${H('no_online_title')}</strong>${H('no_online_body')}</div>${options.canSetUpPayments ? `<button type="button" class="ib-btn small" data-ib-setup>${H('set_up_payments')}</button>` : ''}</div>`}
        ${emailed ? `<div class="ib-card">
          <label class="ib-msg"><span>${H('message_label')}</span><textarea data-ib-message placeholder="${esc(placeholder)}">${esc(state.message)}</textarea><small>${H('message_hint')}</small></label>
          <label class="ib-toggle" style="margin-top:10px"><input type="checkbox" data-ib-portal-all ${state.portal ? 'checked' : ''}>${H('portal_all')}</label>
        </div>` : ''}
        ${attn.length ? `<section class="ib-sec attn" aria-label="${H('attention_title', { count:attn.length })}"><h3><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${H('attention_title', { count:attn.length })}<button type="button" class="ib-link" data-ib-skip-all>${H('skip_all', { count:attn.length })}</button></h3><div class="ib-rlist">${attn.map((row) => reviewRowHtml(row, true)).join('')}</div></section>` : ''}
        ${ready.length ? `<section class="ib-sec"><h3>${H('ready_title', { count:ready.length })}</h3><div class="ib-rlist">${ready.map((row) => reviewRowHtml(row, false)).join('')}</div></section>` : `<p class="ib-empty-list">${H('nothing_to_send')}</p>`}
      </div>
      <footer class="ib-foot">
        <button type="button" class="ib-btn ib-back" data-ib-back aria-label="${H('back')}"><i class="fas fa-arrow-left" aria-hidden="true"></i><span class="ib-label">${H('back')}</span></button>
        <div class="ib-sum">${attn.length ? `<span class="warn">${H('fix_first', { count:attn.length })}</span>` : ''}</div>
        <button type="button" class="ib-btn primary" data-ib-send-all ${ready.length && !attn.length ? '' : 'disabled'}><i class="fas fa-paper-plane" aria-hidden="true"></i>${H(emailed ? 'send_button' : 'create_button', { count:ready.length, amount:money(totalOf(ready)) })}</button>
      </footer>`;
    }
    function sendRowHtml(row){
      const result = object(row.result);
      const icons = { queued:'fa-circle', working:'fa-circle-notch fa-spin', sent:'fa-circle-check', created:'fa-circle-check', partial:'fa-circle-exclamation', failed:'fa-circle-xmark' };
      let words = '';
      if (row.status === 'queued') words = T('row_queued');
      else if (row.status === 'working') words = T('row_working');
      else if (row.status === 'sent') words = T(result.already_sent ? 'row_already' : 'row_sent', { email:clean(result.recipient) || row.recipient });
      else if (row.status === 'created') words = T('row_created');
      else if (row.status === 'partial') words = `${T('row_partial')}: ${row.error}`;
      else if (row.status === 'failed') words = `${T('row_failed')}: ${row.error}`;
      const number = clean(result.invoice_number);
      return `<div class="ib-srow ${esc(row.status)}" data-send-row="${esc(row.id)}">
        <i class="fas ${icons[row.status] || 'fa-circle'}" aria-hidden="true"></i>
        <div class="ib-who"><strong>${esc(row.customer || row.title)}</strong><span>${esc(number || row.title)}</span></div>
        <div class="ib-sstate" role="status">${esc(words)}</div>
        <div class="ib-amt">${esc(money(result.total_cents || rowAmount(row)))}</div>
      </div>`;
    }
    function sendHtml(){
      const rows = state.rows.filter((row) => row.status);
      const done = rows.filter((row) => ['sent', 'created', 'partial', 'failed'].includes(row.status));
      const ok = rows.filter((row) => ['sent', 'created'].includes(row.status));
      const bad = rows.filter((row) => ['partial', 'failed'].includes(row.status));
      const left = rows.filter((row) => row.status === 'queued');
      const pct = rows.length ? Math.round(done.length / rows.length * 100) : 0;
      let headline = '';
      let tone = '';
      let icon = 'fa-paper-plane';
      let sub = '';
      if (state.sending) { headline = T('sending', { done:done.length, total:rows.length }); }
      else if (state.stop && left.length) { headline = T('stopped', { ok:ok.length, left:left.length }); sub = T('stopped_hint'); tone = 'mixed'; icon = 'fa-circle-pause'; }
      else if (!bad.length) { const emailed = ok.some((row) => row.status === 'sent'); headline = T(emailed ? 'sent_all' : 'sent_all_created', { count:ok.length }); tone = 'ok'; icon = 'fa-circle-check'; }
      else if (ok.length) { headline = T('sent_some', { ok:ok.length, failed:bad.length }); sub = T('retry_hint'); tone = 'mixed'; icon = 'fa-triangle-exclamation'; }
      else { headline = T('sent_none', { count:bad.length }); sub = T('retry_hint'); tone = 'bad'; icon = 'fa-circle-xmark'; }
      const ordered = [...bad, ...rows.filter((row) => !bad.includes(row))];
      return `<div class="ib-body" data-ib-scroll>
        <div class="ib-headline ${tone}" aria-live="polite"><i class="fas ${icon}" aria-hidden="true"></i><div><strong>${esc(headline)}</strong>${sub ? `<span>${esc(sub)}</span>` : ''}</div></div>
        <div class="ib-progress ${!state.sending && bad.length ? 'mixed' : !state.sending ? 'done' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="${rows.length}" aria-valuenow="${done.length}"><i style="width:${pct}%"></i></div>
        <div class="ib-rlist" style="margin-top:14px">${(state.sending ? rows : ordered).map(sendRowHtml).join('')}</div>
      </div>
      <footer class="ib-foot">
        <div class="ib-sum"><strong>${H('sent_total', { amount:money(ok.reduce((sum, row) => sum + (Number(object(row.result).total_cents) || rowAmount(row)), 0)) })}</strong></div>
        ${state.sending
          ? `<button type="button" class="ib-btn" data-ib-stop>${H('stop_confirm')}</button>`
          : `${bad.length ? `<button type="button" class="ib-btn" data-ib-retry><i class="fas fa-rotate-right" aria-hidden="true"></i>${H('retry', { count:bad.length })}</button>` : ''}
             ${ok.length || bad.some((row) => row.status === 'partial') ? `<button type="button" class="ib-btn" data-ib-see>${H('see_invoices')}</button>` : ''}
             <button type="button" class="ib-btn primary" data-ib-done>${H('done')}</button>`}
      </footer>`;
    }
    function pastHtml(){
      const list = state.past;
      let inner = '';
      if (!list) inner = `<div class="ib-state"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></div>`;
      else if (list.error) inner = `<div class="ib-state"><span>${esc(list.error)}</span><button type="button" class="ib-btn" data-ib-past-reload>${H('try_again')}</button></div>`;
      else if (!list.length) inner = `<div class="ib-state"><i class="fas fa-layer-group" aria-hidden="true"></i><span>${H('past_empty')}</span></div>`;
      else inner = `<div class="ib-past">${list.map((batch) => `<button type="button" class="ib-prow" data-ib-batch="${esc(batch.id)}">
          <i class="fas fa-layer-group" aria-hidden="true"></i>
          <div><strong>${esc(dateTime(batch.created_at))}${clean(batch.created_by_name) ? ` · ${H('past_by', { name:clean(batch.created_by_name) })}` : ''}</strong><span>${H('past_row', { count:Number(batch.invoice_count) || 0, amount:money(batch.total_cents) })}</span></div>
          <em>${H('past_emailed', { count:Number(batch.emailed_count) || 0 })}</em><i class="fas fa-chevron-right" aria-hidden="true"></i>
        </button>`).join('')}</div>`;
      return `<div class="ib-body"><h3 style="margin:0 0 10px;font-size:14px;font-weight:1000">${H('past_title')}</h3>${inner}</div>`;
    }
    function confirmHtml(){
      if (!state.confirm) return '';
      const kind = state.confirm;
      return `<div class="ib-confirm" role="alertdialog" aria-modal="true" aria-labelledby="ib-confirm-title"><div>
        <strong id="ib-confirm-title">${H(`${kind}_title`)}</strong><p>${H(`${kind}_body`)}</p>
        <footer><button type="button" class="ib-btn" data-ib-confirm="no">${H(`${kind}_keep`)}</button><button type="button" class="ib-btn primary" data-ib-confirm="yes">${H(`${kind}_confirm`)}</button></footer>
      </div></div>`;
    }

    function draw(){
      if (state.closed) return;
      const scroller = sheet.querySelector('[data-ib-scroll]');
      const scrollTop = scroller ? scroller.scrollTop : 0;
      const active = document.activeElement;
      const focusKey = active && sheet.contains(active) ? focusSignature(active) : null;
      let body = '';
      if (state.loading) body = `<div class="ib-state"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i><span>${H('loading')}</span></div>`;
      else if (state.error) body = `<div class="ib-state"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${esc(state.error)}</span><button type="button" class="ib-btn" data-ib-reload><i class="fas fa-rotate" aria-hidden="true"></i>${H('try_again')}</button></div>`;
      else if (state.pastOpen) body = pastHtml();
      else if (state.step === 'choose') body = chooseHtml();
      else if (state.step === 'review') body = reviewHtml();
      else body = sendHtml();
      sheet.innerHTML = headHtml() + body + confirmHtml();
      const nextScroller = sheet.querySelector('[data-ib-scroll]');
      if (nextScroller && scrollTop) nextScroller.scrollTop = scrollTop;
      const mixed = sheet.querySelector('[data-ib-all][data-mixed]');
      if (mixed) mixed.indeterminate = true;
      if (focusKey) restoreFocus(focusKey);
    }
    function focusSignature(el){
      const attrs = ['data-ib-search', 'data-ib-min', 'data-ib-max', 'data-ib-recipient', 'data-ib-own-message', 'data-ib-message', 'data-ib-fix-email'];
      const attr = attrs.find((name) => el.hasAttribute(name));
      const row = el.closest('[data-row],[data-ib-detail],[data-review]');
      const rowId = row ? (row.dataset.row || row.dataset.ibDetail || row.dataset.review) : '';
      if (attr) return { attr, rowId, start:el.selectionStart, end:el.selectionEnd };
      if (el.matches('[data-row]')) return { row:el.dataset.row };
      const data = [...el.attributes].find((a) => a.name.startsWith('data-ib-'));
      return data ? { attr:data.name, value:data.value, rowId } : null;
    }
    function restoreFocus(key){
      let el = null;
      if (key.row) el = sheet.querySelector(`[data-row="${CSS.escape(key.row)}"]`);
      else if (key.attr) {
        const scope = key.rowId ? sheet.querySelector(`[data-ib-detail="${CSS.escape(key.rowId)}"],[data-review="${CSS.escape(key.rowId)}"],[data-row="${CSS.escape(key.rowId)}"]`) : sheet;
        el = (scope || sheet).querySelector(key.value != null ? `[${key.attr}="${CSS.escape(key.value)}"]` : `[${key.attr}]`) || sheet.querySelector(`[${key.attr}]`);
      }
      if (!el) return;
      el.focus({ preventScroll:true });
      if (key.start != null && typeof el.setSelectionRange === 'function') { try { el.setSelectionRange(key.start, key.end); } catch (_) { /* number inputs */ } }
    }

    /* ---- acting ---- */

    const rowById = (id) => state.rows.find((row) => row.id === id);
    function setFocusRow(id, focus = true){
      state.focusId = id;
      sheet.querySelectorAll('[data-row]').forEach((el) => { el.tabIndex = el.dataset.row === id ? 0 : -1; });
      if (focus) sheet.querySelector(`[data-row="${CSS.escape(id)}"]`)?.focus();
    }
    function toggle(row, value){
      row.checked = value == null ? !row.checked : !!value;
      if (row.checked && !row.chosen.size && row.obligations.length) {
        // A row with nothing due yet: checking it bills its first payment, and opens it so the choice is seen.
        row.chosen = new Set([clean(row.obligations[0].id)]);
        row.open = true;
      }
      row.skipped = false;
    }
    function close(result){
      if (state.closed) return;
      state.closed = true;
      document.removeEventListener('keydown', onDocKey, true);
      sheet.remove();
      try { previousFocus?.focus?.(); } catch (_) { /* gone */ }
      options.onClose?.(result || { batchId:state.batchId, started:state.started });
    }
    function requestClose(){
      if (state.sending) { state.confirm = 'stop'; draw(); return; }
      const changed = state.step === 'review' && !state.started;
      if (changed) { state.confirm = 'leave'; draw(); return; }
      close();
    }
    async function loadPast(){
      state.past = null; draw();
      try { state.past = array(object(await api.batches(orgId)).batches); }
      catch (error) { state.past = Object.assign([], { error:failure(error) }); }
      draw();
    }
    async function send(rows){
      state.step = 'send';
      state.sending = true;
      state.stop = false;
      state.started = true;
      rows.forEach((row) => { row.status = 'queued'; row.error = ''; });
      draw();
      const queue = [...rows];
      const work = async () => {
        while (queue.length && !state.stop && !state.closed) {
          const row = queue.shift();
          row.status = 'working'; draw();
          const message = row.ownMessage ? clean(row.message) : clean(state.message);
          try {
            const result = object(object(await api.sendItem(orgId, state.batchId, {
              project_id:row.id,
              obligation_ids:[...row.chosen],
              send:row.send,
              ...(row.send ? { recipient:row.recipient, include_portal_link:row.portal && state.portal } : {}),
              ...(row.send && message ? { message } : {})
            })).item);
            row.result = result;
            if (result.email_error) { row.status = 'partial'; row.error = clean(object(result.email_error).message) || T('error_generic'); }
            else row.status = result.sent ? 'sent' : 'created';
          } catch (error) {
            row.status = 'failed';
            row.error = failure(error);
          }
          draw();
        }
      };
      await Promise.all(Array.from({ length:Math.min(4, rows.length) }, work));
      state.sending = false;
      state.finished = true;
      draw();
      sheet.querySelector('[data-ib-retry],[data-ib-done]')?.focus();
      options.onSent?.({ batchId:state.batchId });
    }

    sheet.addEventListener('click', (event) => {
      const target = event.target.closest('button,input,label,[data-row]');
      if (!target || !sheet.contains(target)) {
        if (state.amountOpen && !event.target.closest('.ib-amount')) { state.amountOpen = false; draw(); }
        return;
      }
      const data = target.dataset;
      if (state.amountOpen && !target.closest('.ib-amount')) state.amountOpen = false;
      if ('ibClose' in data) return requestClose();
      if ('ibReload' in data) return load();
      if ('ibConfirm' in data) {
        const kind = state.confirm;
        state.confirm = null;
        if (data.ibConfirm === 'yes') {
          if (kind === 'stop') { state.stop = true; draw(); return; }
          return close();
        }
        return draw();
      }
      if ('ibPast' in data) { state.pastOpen = !state.pastOpen; if (state.pastOpen) loadPast(); else draw(); return; }
      if ('ibPastReload' in data) return loadPast();
      if ('ibBatch' in data) { const id = data.ibBatch; close({ batchId:id, show:true }); options.onShowBatch?.(id); return; }
      if ('ibDue' in data) { state.filters.due = data.ibDue; return draw(); }
      if ('ibAmount' in data) { state.amountOpen = !state.amountOpen; draw(); sheet.querySelector('[data-ib-min]')?.focus(); return; }
      if ('ibAmountClear' in data) { state.filters.min = ''; state.filters.max = ''; state.amountOpen = false; return draw(); }
      if ('ibAmountDone' in data) { state.amountOpen = false; return draw(); }
      if ('ibClear' in data) { state.filters = { due:'', branch:'', stage:'', min:'', max:'', q:'' }; return draw(); }
      if ('ibAll' in data && target.tagName === 'INPUT') {
        const rows = shown();
        const value = rows.some((row) => !row.checked);
        rows.forEach((row) => { row.checked = value; if (value && !row.chosen.size && row.obligations.length) row.chosen = new Set([clean(row.obligations[0].id)]); });
        return draw();
      }
      const rowEl = target.closest('[data-row]');
      if ('ibCheck' in data && target.tagName === 'INPUT' && rowEl) { const row = rowById(rowEl.dataset.row); toggle(row, target.checked); setFocusRow(row.id, false); return draw(); }
      if ('ibOpen' in data && rowEl) { const row = rowById(rowEl.dataset.row); row.open = !row.open; setFocusRow(row.id, false); draw(); return; }
      if (target.matches('[data-row]') && !event.target.closest('a,input,label,button')) {
        // Tapping a row's body checks it; its chevron opens it.
        const row = rowById(target.dataset.row); toggle(row); state.focusId = row.id; draw(); sheet.querySelector(`[data-row="${CSS.escape(row.id)}"]`)?.focus(); return;
      }
      const detail = target.closest('[data-ib-detail]');
      if (detail) {
        const row = rowById(detail.dataset.ibDetail);
        if ('ibPay' in data && target.tagName === 'INPUT') { if (target.checked) row.chosen.add(data.ibPay); else row.chosen.delete(data.ibPay); if (row.chosen.size) row.checked = true; return draw(); }
        if ('ibSend' in data && target.tagName === 'INPUT') { row.send = target.checked; return draw(); }
        if ('ibPortal' in data && target.tagName === 'INPUT') { row.portal = target.checked; return; }
        if ('ibMessageOwn' in data) { row.ownMessage = true; draw(); sheet.querySelector(`[data-ib-detail="${CSS.escape(row.id)}"] [data-ib-own-message]`)?.focus(); return; }
        if ('ibMessageSame' in data) { row.ownMessage = false; row.message = ''; return draw(); }
      }
      if ('ibNext' in data) return goReview();
      if ('ibBack' in data) { state.step = 'choose'; draw(); return; }
      if ('ibSetup' in data) { options.startPaymentsSetup?.(); return; }
      if ('ibPortalAll' in data && target.tagName === 'INPUT') { state.portal = target.checked; return; }
      if ('ibSkipAll' in data) { attention().forEach((row) => { row.skipped = true; }); return draw(); }
      const review = target.closest('[data-review]');
      if ('ibFix' in data && review) {
        const row = rowById(review.dataset.review);
        const kind = data.ibFix;
        if (kind === 'skip') row.skipped = true;
        if (kind === 'keep') row.keepToday = true;
        if (kind === 'no_email') row.send = false;
        if (kind === 'email') {
          const value = clean(review.querySelector('[data-ib-fix-email]')?.value);
          row.recipient = value;
          if (!EMAIL.test(value)) { draw(); sheet.querySelector(`[data-review="${CSS.escape(row.id)}"] [data-ib-fix-email]`)?.focus(); return; }
        }
        if (kind === 'choose') { state.step = 'choose'; row.open = true; state.filters = { due:'', branch:'', stage:'', min:'', max:'', q:'' }; draw(); setFocusRow(row.id); sheet.querySelector(`[data-row="${CSS.escape(row.id)}"]`)?.scrollIntoView({ block:'center' }); return; }
        draw();
        sheet.querySelector('[data-review] [data-ib-fix-email],[data-ib-send-all]:not(:disabled)')?.focus();
        return;
      }
      if ('ibSendAll' in data) { const rows = sendable(); if (rows.length && !attention().length) send(rows); return; }
      if ('ibRetry' in data) { const rows = state.rows.filter((row) => ['failed', 'partial'].includes(row.status)); if (rows.length) send(rows); return; }
      if ('ibStop' in data) { state.confirm = 'stop'; return draw(); }
      if ('ibSee' in data) { close({ batchId:state.batchId, show:true, started:true }); options.onShowBatch?.(state.batchId); return; }
      if ('ibDone' in data) return close({ batchId:state.batchId, started:true });
    });
    sheet.addEventListener('input', (event) => {
      const el = event.target;
      if (el.matches('[data-ib-search]')) { state.filters.q = el.value.trim(); draw(); return; }
      if (el.matches('[data-ib-min]')) { state.filters.min = el.value; draw(); return; }
      if (el.matches('[data-ib-max]')) { state.filters.max = el.value; draw(); return; }
      if (el.matches('[data-ib-message]')) { state.message = el.value; return; }
      const detail = el.closest('[data-ib-detail]');
      if (detail) {
        const row = rowById(detail.dataset.ibDetail);
        if (el.matches('[data-ib-recipient]')) { row.recipient = el.value.trim(); const mail = sheet.querySelector(`[data-row="${CSS.escape(row.id)}"] .ib-mail`); if (mail) mail.outerHTML = mailHtml(row); return; }
        if (el.matches('[data-ib-own-message]')) { row.message = el.value; return; }
      }
    });
    sheet.addEventListener('change', (event) => {
      const el = event.target;
      if (el.matches('[data-ib-filter]')) { state.filters[el.dataset.ibFilter] = el.value; draw(); }
    });
    function goReview(){
      if (!checked().length) return;
      state.step = 'review';
      state.amountOpen = false;
      draw();
      (sheet.querySelector('[data-review] [data-ib-fix-email]') || sheet.querySelector('[data-ib-send-all]:not(:disabled)') || sheet.querySelector('[data-ib-back]'))?.focus();
    }

    /* ---- keys ---- */

    function onDocKey(event){
      if (state.closed || !sheet.isConnected) return;
      const inSheet = sheet.contains(document.activeElement) || document.activeElement === document.body;
      if (!inSheet) return;
      const typing = event.target.matches?.('input[type=search],input[type=email],input[type=number],input[type=text],textarea,select');
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        if (state.confirm) { state.confirm = null; draw(); return; }
        if (state.amountOpen) { state.amountOpen = false; draw(); return; }
        if (state.pastOpen) { state.pastOpen = false; draw(); return; }
        const open = state.rows.find((row) => row.open && row.id === state.focusId) || (state.step === 'choose' ? state.rows.find((row) => row.open) : null);
        if (open && state.step === 'choose') { open.open = false; draw(); setFocusRow(open.id); return; }
        requestClose();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        if (state.step === 'choose' && !state.pastOpen) goReview();
        else if (state.step === 'review') sheet.querySelector('[data-ib-send-all]:not(:disabled)')?.click();
        return;
      }
      if (state.step !== 'choose' || state.pastOpen || state.loading) return;
      if (event.key === '/' && !typing) { event.preventDefault(); sheet.querySelector('[data-ib-search]')?.focus(); return; }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && !typing) {
        event.preventDefault();
        const rows = shown();
        const value = rows.some((row) => !row.checked);
        rows.forEach((row) => { row.checked = value; });
        draw(); setFocusRow(state.focusId || rows[0]?.id || '');
        return;
      }
      const rowEl = event.target.closest?.('[data-row]');
      const inSearch = event.target.matches?.('[data-ib-search]');
      if (!rowEl && !(inSearch && event.key === 'ArrowDown')) return;
      const rows = shown();
      const index = rowEl ? rows.findIndex((row) => row.id === rowEl.dataset.row) : -1;
      const row = rows[index];
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
        if (next) setFocusRow(next.id);
        if (index === 0 && event.key === 'ArrowUp') sheet.querySelector('[data-ib-search]')?.focus();
        return;
      }
      if (!row || event.target !== rowEl) return;
      if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); const next = event.key === 'Home' ? rows[0] : rows[rows.length - 1]; if (next) setFocusRow(next.id); return; }
      if (event.key === ' ') { event.preventDefault(); toggle(row); draw(); setFocusRow(row.id); return; }
      if (event.key === 'ArrowRight' || event.key === 'Enter') { event.preventDefault(); if (!row.open) { row.open = true; draw(); setFocusRow(row.id); } else sheet.querySelector(`[data-ib-detail="${CSS.escape(row.id)}"] input`)?.focus(); return; }
      if (event.key === 'ArrowLeft') { event.preventDefault(); if (row.open) { row.open = false; draw(); setFocusRow(row.id); } return; }
    }
    document.addEventListener('keydown', onDocKey, true);
    sheet.addEventListener('focusin', (event) => {
      const rowEl = event.target.closest?.('[data-row]');
      if (rowEl && event.target === rowEl && state.focusId !== rowEl.dataset.row) setFocusRow(rowEl.dataset.row, false);
    });

    if (options.view === 'past') { state.pastOpen = true; loadPast(); }
    try { Promise.resolve(window.PlatformLanguage?.ensure?.([NS])).then(() => { if (!state.closed && !state.loading) draw(); }, () => {}); } catch (_) { /* English */ }
    load();
    return { close:() => close(), isOpen:() => !state.closed, state };
  }

  window.FirstMateInvoiceBatch = Object.freeze({ open, strings:STRINGS, namespace:NS });
})();
