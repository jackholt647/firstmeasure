/* public/libraries/apps/money/project-c.js
 * Version C of the project Financials tab (GP-607/GP-610), a split-test version of project.money that only the
 * development tools audience can pick in More apps (docs/architecture/dev-console.md, "App versions").
 * One surface, no sub-tabs. The header carries the payment schedule as one indicator (a bar per payment and the
 * next amount due; its list is a dialog). Beside the ledger, a rail answers "is this job making money": profit, and
 * revenue against every kind of cost as bars (solid what happened, pale what is still expected), Labor (time on the
 * clock and what payroll owes for this project, read only) and Receipts (how many wait, one tap into a review that
 * walks every receipt, those not applied first). The ledger is one line per entry, grouped by month, filtered by
 * chips. Everything the Original does (payments, expenses, invoices, refunds, reports, settings, entry details)
 * opens as the same dialogs, copied from money/project.js with an `mnc-` prefix.
 */
(function(){
  const rootWindow = window;
  const runtime = rootWindow.FirstMateEmbeddableApps;
  const Portal = rootWindow.Portal = rootWindow.Portal || {};
  const rawShowToast = Portal?.ui?.showToast || rootWindow.showToast || (() => {});

  function showToast(title, bodyOrStatus = '', okValue){
    const statusOnly = ['success', 'error'].includes(cleanText(bodyOrStatus).toLowerCase()) && okValue == null;
    const ok = statusOnly ? cleanText(bodyOrStatus).toLowerCase() === 'success' : !(okValue === false || cleanText(okValue).toLowerCase() === 'error');
    return rawShowToast(title, statusOnly ? '' : bodyOrStatus, ok);
  }

  // Expense categories are the payable `kind`. These four are the codes the platform has always written; an
  // organization renames or hides them and adds its own in Settings (branch module `money_settings`).
  const BUILT_IN_CATEGORIES = ['labor', 'material_order', 'reimbursement', 'other'];
  const RECURRING_LIMIT = 36;
  // Modals holding a form are not redrawn by a background refresh, so what someone is typing survives it. The
  // schedule and labor dialogs are not either; they redraw when their own data arrives.
  const FORM_MODALS = new Set(['take_payment', 'add_payment', 'add_expense', 'invoice', 'settings', 'autopay', 'schedule', 'labor']);

  const state = {
    context: null,
    host: null,
    panelRoot: null,
    project: null,
    active: false,
    loading: false,
    saving: false,
    error: '',
    summary: null,
    events: [],
    invoices: [],
    invoiceSettings: { sales_tax_enabled:true, default_sales_tax_percent:0 },
    reports: null,
    reportTemplates: [],
    reportGenerating: false,
    orgUsers: null,
    moneySettings: null,
    activeScheduleId: 'all',
    ledgerFilter: 'all',
    ledgerSearch: '',
    ledgerSort: { key:'date', direction:'desc' },
    modal: null,
    // Generate invoice's workflow over its draft invoice document (GP-104).
    invoiceFlow: null,
    paymentIntakeHandle: null,
    paymentIntakeConfig: null,
    autopay: null,
    autopayBusy: false,
    autopayError: '',
    receiptViewer: null,
    receiptDrafts: {},
    receiptReview: null,
    receiptBatch: null,
    loadSequence: 0,
    receiptOperationSequence: 0,
    receiptUploadToken: 0,
    receiptUploadInFlight: false,
    mutationToken: 0,
    // Payroll's ledger and timesheets for the project (loadLabor); null until read.
    labor: null,
    laborSequence: 0
  };

  function cleanText(...values){
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text) return text;
    }
    return '';
  }

  function escapeHtml(value){
    return String(value ?? '').replace(/[&<>"']/g, (match) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[match]));
  }

  function statusClass(value){
    return cleanText(value).toLowerCase().replace(/[^a-z0-9_-]/g, '_') || 'scheduled';
  }

  function titleText(value){
    return cleanText(value).replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
  }

  function cents(value){
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(number) : 0;
  }

  function centsFromDollars(value){
    const number = Number(String(value ?? '').replace(/[^0-9.-]/g, ''));
    return Number.isFinite(number) ? Math.round(number * 100) : 0;
  }

  function money(value){
    const amount = cents(value) / 100;
    const hasCents = Math.abs(amount % 1) > 0.001;
    return new Intl.NumberFormat((globalThis.PlatformLanguage?.formatLocale?.("en-US") || "en-US"), {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: hasCents ? 2 : 0,
      maximumFractionDigits: hasCents ? 2 : 0
    }).format(amount);
  }

  function shortDate(value){
    const text = cleanText(value);
    if (!text) return '';
    const dateOnly = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const date = dateOnly ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])) : new Date(text);
    if (Number.isNaN(date.getTime())) return text;
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function dateTime(value){
    const text = cleanText(value);
    if (!text) return '';
    const date = new Date(text);
    if (Number.isNaN(date.getTime())) return text;
    return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function todayKey(){
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function orgId(){
    return cleanText(state.context?.orgId, rootWindow.__APP?.orgId, rootWindow.__APP?.organizationId, rootWindow.__APP?.userOrgId);
  }

  function branchId(){
    return cleanText(state.context?.branchId, rootWindow.Portal?.branchModules?.currentBranchId?.(), rootWindow.__APP?.branchId, rootWindow.__APP?.userBranchId, 'default') || 'default';
  }

  function projectId(){
    return cleanText(state.project?.id, state.context?.projectId, state.context?.entityId);
  }

  // Money's words are config library terminology (namespace `money`), resolved with the organization's
  // overrides by PlatformTerminology; a key the library lacks reads as the key itself.
  function term(key, fallback = titleText(key)){
    return cleanText(rootWindow.PlatformTerminology?.get?.(`money.${key}`, fallback), fallback);
  }
  // Copy that names the tab itself ("Loading Finance...") takes the `workspace` term as {workspace}, so renaming it
  // in the library or an organization's terminology renames it everywhere (FM-603).
  function workspaceText(key, fallback){
    const workspace = term('workspace');
    const readable = fallback.replace('{workspace}', workspace);
    return cleanText(globalThis.PlatformLanguage?.text?.('money', key, readable, { workspace }), readable);
  }
  function loadingText(){
    return workspaceText('loading_workspace', 'Loading {workspace}...');
  }
  function moneyTerms(){
    return Object.fromEntries(Object.keys(rootWindow.PlatformTerminology?.DEFAULT_LABELS?.money || {}).map((key) => [key, term(key)]));
  }

  function canManageMoney(){
    const permissions = [
      state.context?.permissions,
      state.context?.user?.effective_permissions,
      state.context?.user?.permissions,
      Portal?.currentUser?.permissions,
      Portal?.permissions,
      rootWindow.__APP?.permissions
    ].find((candidate) => candidate && typeof candidate === 'object' && Object.keys(candidate).length);
    if (!permissions) return false;
    return permissions['*'] === true || permissions.manage_projects === true;
  }

  function moneyMutationBusy(){
    return state.saving || state.receiptUploadInFlight;
  }

  function busyAttr(){
    return `data-mnc-busy ${moneyMutationBusy() ? 'disabled' : ''}`;
  }

  function primaryContact(project = state.project){
    const contacts = Array.isArray(project?.contacts) ? project.contacts : [];
    return contacts.find((entry) => entry?.primary === true)
      || contacts.find((entry) => ['primary', 'customer'].includes(cleanText(entry?.role).toLowerCase()))
      || contacts.find((entry) => cleanText(entry?.name, entry?.email, entry?.phone))
      || null;
  }

  function customerEmail(project = state.project){
    const contacts = Array.isArray(project?.contacts) ? project.contacts : [];
    const primary = primaryContact(project);
    const customer = project?.customer && typeof project.customer === 'object' ? project.customer : {};
    const contactWithEmail = contacts.find((entry) => cleanText(entry?.email));
    return cleanText(
      primary?.email,
      customer?.email,
      project?.customer_email,
      project?.customerEmail,
      project?.primary_contact_email,
      project?.resident_email,
      project?.residentEmail,
      contactWithEmail?.email
    ).toLowerCase();
  }

  function apiReady(){
    return !!(rootWindow.PaymentsAPI?.projects && orgId() && projectId());
  }

  function panelHtml(){
    // The host paints this before mount: style it now so its loader is the tab's one loading message (GP-9).
    injectCSS();
    return `<div class="mnc-app" data-mnc-root><div class="mnc-shell" data-mnc-shell><div class="mnc-state" role="status" aria-live="polite"><i class="fas fa-circle-notch fa-spin"></i><span>${escapeHtml(loadingText())}</span></div></div><div data-mnc-modal-layer></div></div>`;
  }

  function css(){
    return `
      .mnc-app{height:100%;min-height:0;position:relative;container-type:inline-size;container-name:moneyc;color:var(--fm-text,#101828);background:var(--fm-surface,#fff)}
      .mnc-app *{box-sizing:border-box}
      .mnc-app [hidden]{display:none!important}
      .mnc-shell{height:100%;min-height:0;display:flex;flex-direction:column;gap:14px;padding:16px 20px 0}
      .mnc-app[data-mnc-inactive] .fa-spin{animation-play-state:paused}
      .mnc-state{flex:1;min-height:120px;display:flex;align-items:center;justify-content:center;gap:8px;color:var(--fm-text-3,#667085);font-size:13px;font-weight:700}
      .mnc-head{display:flex;align-items:center;gap:14px;flex:none;min-width:0}
      .mnc-title{display:flex;align-items:center;gap:10px;min-width:0;flex:none}
      .mnc-title>i{width:34px;height:34px;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);display:flex;align-items:center;justify-content:center;flex:none;font-size:14px}
      .mnc-title strong{font-size:18px;line-height:1.15;white-space:nowrap;font-weight:800;letter-spacing:-.01em}
      .mnc-tools{display:flex;align-items:center;gap:8px;min-width:0;margin-left:auto}
      .mnc-sched{display:inline-flex;align-items:center;gap:10px;height:36px;min-width:0;max-width:340px;padding:0 12px 0 12px;border:1px solid var(--fm-border,#e4e7ec);border-radius:18px;background:var(--fm-surface,#fff);color:inherit;font:inherit;cursor:pointer;transition:border-color .15s ease,background-color .15s ease}
      .mnc-sched:hover{border-color:var(--fm-border-strong,#d0d5dd);background:var(--fm-surface-2,#f8fafc)}
      .mnc-sched:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .mnc-sched-bar{display:flex;gap:2px;width:116px;height:8px;flex:0 1 116px;min-width:48px}
      .mnc-sched-bar i{position:relative;display:block;min-width:4px;border-radius:4px;background:var(--fm-surface-3,#f2f4f7);overflow:hidden}
      .mnc-sched-bar b{position:absolute;inset:0 auto 0 0;display:block;background:var(--primary,#d93025);border-radius:inherit}
      .mnc-sched-bar i.late{background:var(--fm-danger-soft,#fef3f2);box-shadow:inset 0 0 0 1px var(--fm-danger-line,#fecdca)}
      .mnc-sched-bar i.late b{background:var(--fm-danger,#d92d20)}
      .mnc-sched-copy{display:flex;align-items:baseline;gap:6px;min-width:0;white-space:nowrap}
      .mnc-sched-copy strong{font-size:13px;font-weight:800;font-variant-numeric:tabular-nums;display:inline-flex;align-items:center;gap:5px}
      .mnc-sched-copy small{font-size:12px;font-weight:600;color:var(--fm-text-3,#667085);overflow:hidden;text-overflow:ellipsis}
      .mnc-sched.late .mnc-sched-copy small{color:var(--fm-danger,#d92d20);font-weight:700}
      .mnc-sched.done .mnc-sched-copy strong{color:var(--fm-success,#079455)}
      .mnc-sched-auto{font-size:11px;color:var(--primary-readable,var(--primary,#d93025))}
      .mnc-body{flex:1;min-height:0;display:grid;grid-template-columns:316px minmax(0,1fr);gap:20px}
      .mnc-rail{min-height:0;overflow:auto;display:flex;flex-direction:column;gap:12px;padding-bottom:16px;scrollbar-width:thin}
      .mnc-rail-pair{display:flex;flex-direction:column;gap:12px}
      .mnc-card{display:block;width:100%;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;padding:14px;text-align:left;font:inherit;color:inherit;min-width:0}
      button.mnc-card{cursor:pointer;transition:border-color .15s ease,box-shadow .15s ease}
      button.mnc-card:hover{border-color:var(--fm-border-strong,#d0d5dd);box-shadow:var(--fm-shadow-sm,0 1px 2px rgba(16,24,40,.06))}
      button.mnc-card:focus-visible,.mnc-pl-row:focus-visible,.mnc-rcpt-go:focus-visible,.mnc-row:focus-visible,.mnc-chip:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
      .mnc-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:24px}
      .mnc-card-head>span{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--fm-text-3,#667085)}
      .mnc-card-head>span>i{color:var(--primary-readable,var(--primary,#d93025));font-size:12px}
      .mnc-card-head>i{color:var(--fm-text-4,#98a2b3);font-size:11px}
      .mnc-eyebrow{display:block;font-size:12px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--fm-text-3,#667085)}
      .mnc-pl-head{outline:none;padding:0 2px}
      .mnc-pl-big{display:flex;align-items:baseline;gap:8px;margin-top:4px}
      .mnc-pl-big strong{font-size:28px;line-height:1.1;font-weight:800;letter-spacing:-.02em;font-variant-numeric:tabular-nums;white-space:nowrap}
      .mnc-pl-big em{font-style:normal;font-size:12px;font-weight:800;padding:2px 8px;border-radius:999px;background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#079455)}
      .mnc-pl-big.bad strong{color:var(--fm-danger,#d92d20)}
      .mnc-pl-big.bad em{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#d92d20)}
      .mnc-pl-head>small{display:block;margin-top:3px;font-size:12px;font-weight:600;color:var(--fm-text-3,#667085);font-variant-numeric:tabular-nums}
      .mnc-pl-rows{display:flex;flex-direction:column;gap:1px;margin:12px -6px -6px}
      .mnc-pl-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;row-gap:6px;column-gap:10px;width:100%;padding:8px 8px 9px;border:0;border-radius:10px;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer}
      .mnc-pl-row:hover{background:var(--fm-hover,rgba(16,24,40,.04))}
      .mnc-pl-label{display:flex;align-items:center;gap:8px;min-width:0;font-size:13px;font-weight:650;color:var(--fm-text-2,#344054)}
      .mnc-pl-label>i{width:14px;text-align:center;font-size:11px;color:var(--fm-text-4,#98a2b3);flex:none}
      .mnc-pl-label>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-pl-label small{flex:none;font-size:11px;font-weight:700;color:var(--fm-text-4,#98a2b3);font-variant-numeric:tabular-nums}
      .mnc-pl-amt{font-size:13px;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap}
      .mnc-pl-bar{grid-column:1/-1;position:relative;height:6px;border-radius:3px;background:var(--fm-surface-3,#f2f4f7);overflow:hidden}
      .mnc-pl-bar i,.mnc-pl-bar b{position:absolute;inset:0 auto 0 0;display:block;border-radius:3px}
      .mnc-pl-bar i{background:var(--fm-border-strong,#d0d5dd)}
      .mnc-pl-bar b{background:var(--fm-text-2,#344054)}
      .mnc-pl-row.in .mnc-pl-bar i{background:color-mix(in srgb,var(--primary,#d93025) 26%,transparent)}
      .mnc-pl-row.in .mnc-pl-bar b{background:var(--primary,#d93025)}
      .mnc-pl-row.in .mnc-pl-amt{color:var(--fm-text,#101828)}
      .mnc-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:10px}
      .mnc-kpi{display:block;min-width:0}
      .mnc-kpi strong{display:block;font-size:16px;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-kpi small{display:block;margin-top:1px;font-size:11px;font-weight:600;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-labor.is-loading .mnc-kpi strong{color:var(--fm-text-4,#98a2b3)}
      .mnc-payout{display:flex;gap:2px;height:6px;margin-top:12px}
      .mnc-payout i{display:block;min-width:4px;border-radius:3px;background:var(--fm-border-strong,#d0d5dd)}
      .mnc-payout i.paid{background:var(--fm-text-2,#344054)}
      .mnc-payout i.due{background:var(--fm-warning,#dc6803)}
      .mnc-payout i.projected{background:repeating-linear-gradient(135deg,var(--fm-border-strong,#d0d5dd) 0 3px,var(--fm-surface-3,#f2f4f7) 3px 6px)}
      .mnc-live{font-style:normal;display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 7px;border-radius:9px;background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#079455);font-size:10px;letter-spacing:0}
      .mnc-live::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;animation:mnc-pulse 1.6s ease-in-out infinite}
      @keyframes mnc-pulse{50%{opacity:.3}}
      .mnc-rcpt .mnc-card-head .mnc-btn{margin:-4px -4px -4px 0}
      .mnc-rcpt.is-over{border-color:var(--primary,#d93025);background:var(--fm-brand-soft,rgba(217,48,37,.08));box-shadow:0 0 0 3px var(--fm-brand-soft,rgba(217,48,37,.08))}
      .mnc-rcpt-go{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:12px;width:100%;margin-top:10px;padding:8px 8px 8px 10px;border:0;border-radius:12px;background:var(--fm-surface-2,#f8fafc);font:inherit;color:inherit;text-align:left;cursor:pointer}
      .mnc-rcpt-go:hover{background:var(--fm-surface-3,#f2f4f7)}
      .mnc-rcpt-stack{display:flex;padding-left:12px}
      .mnc-rcpt-thumb{position:relative;width:32px;height:42px;margin-left:-12px;border-radius:6px;border:2px solid var(--fm-surface,#fff);background:var(--fm-surface-3,#f2f4f7);display:grid;place-items:center;overflow:hidden;color:var(--fm-text-4,#98a2b3);font-size:12px;box-shadow:0 1px 3px rgba(16,24,40,.14)}
      .mnc-rcpt-thumb img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
      .mnc-rcpt-copy{min-width:0}
      .mnc-rcpt-copy strong{display:block;font-size:14px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-rcpt-copy small{display:block;margin-top:1px;font-size:11px;font-weight:600;color:var(--fm-text-3,#667085);white-space:nowrap;font-variant-numeric:tabular-nums}
      .mnc-rcpt-cta{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:15px;font-size:12px;font-weight:800;color:var(--primary-readable,var(--primary,#d93025));white-space:nowrap}
      .mnc-rcpt-cta i{font-size:10px}
      .mnc-rcpt-go.todo .mnc-rcpt-cta{background:var(--primary,#d93025);color:var(--on-primary,#fff);padding:0 12px}
      .mnc-rcpt-go.todo .mnc-rcpt-copy strong{color:var(--fm-warning,#b54708)}
      .mnc-rcpt-empty{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:58px;margin-top:10px;border:1.5px dashed var(--fm-border-strong,#d0d5dd);border-radius:12px;background:none;font:inherit;font-size:12px;font-weight:700;color:var(--fm-text-3,#667085);cursor:pointer}
      .mnc-rcpt-empty:hover{border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025))}
      .mnc-ledger{min-height:0;display:flex;flex-direction:column;min-width:0}
      .mnc-ledger-bar{display:flex;align-items:center;gap:8px;flex:none;padding-bottom:10px;border-bottom:1px solid var(--fm-border,#e4e7ec);min-width:0}
      .mnc-chips{display:flex;align-items:center;gap:2px;min-width:0;flex:0 1 auto;overflow-x:auto;scrollbar-width:none}
      .mnc-chips::-webkit-scrollbar{display:none}
      .mnc-chip{flex:none;display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border:0;border-radius:15px;background:none;font:inherit;font-size:12.5px;font-weight:700;color:var(--fm-text-3,#667085);cursor:pointer;white-space:nowrap}
      .mnc-chip:hover{background:var(--fm-hover,rgba(16,24,40,.04));color:var(--fm-text,#101828)}
      .mnc-chip.on{background:var(--fm-brand-soft,rgba(217,48,37,.1));color:var(--primary-readable,var(--primary,#d93025))}
      .mnc-chip em{font-style:normal;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--fm-warning,#dc6803);color:#fff;font-size:10px;font-weight:800;display:inline-grid;place-items:center}
      .mnc-search{position:relative;flex:0 1 220px;min-width:110px;margin-left:auto}
      .mnc-search i{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:var(--fm-text-4,#98a2b3);font-size:11px;pointer-events:none}
      .mnc-search input{width:100%;height:32px;border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;padding:0 12px 0 30px;font:inherit;font-size:12.5px;outline:none;background:var(--fm-surface-2,#f8fafc);color:var(--fm-text,#101828)}
      .mnc-search input:focus{border-color:var(--primary,#d93025);background:var(--fm-surface,#fff);box-shadow:0 0 0 3px var(--fm-brand-soft,rgba(217,48,37,.1))}
      .mnc-mini-select{flex:none;height:32px;max-width:170px;border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;padding:0 10px;background:var(--fm-surface,#fff);font:inherit;font-size:12px;font-weight:700;color:var(--fm-text-2,#344054);outline:none;cursor:pointer}
      .mnc-mini-select:focus-visible{border-color:var(--primary,#d93025)}
      .mnc-ledger-body{flex:1;min-height:0;overflow:auto;padding-bottom:16px;scrollbar-width:thin}
      .mnc-month{position:sticky;top:0;z-index:1;display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding:14px 8px 6px;background:var(--fm-surface,#fff);font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--fm-text-3,#667085)}
      .mnc-month b{margin-left:10px;font-size:11.5px;font-weight:700;letter-spacing:0;text-transform:none;font-variant-numeric:tabular-nums;color:var(--fm-text-3,#667085)}
      .mnc-month b.in{color:var(--fm-success,#079455)}
      .mnc-row{display:grid;grid-template-columns:32px minmax(0,1fr) auto 64px 104px;align-items:center;gap:12px;min-height:50px;padding:7px 8px;border-radius:10px;cursor:pointer;position:relative}
      .mnc-row+.mnc-row::before{content:"";position:absolute;left:52px;right:8px;top:0;border-top:1px solid var(--fm-border,#e4e7ec);opacity:.7}
      .mnc-row:hover{background:var(--fm-hover,rgba(16,24,40,.04))}
      .mnc-row:hover::before,.mnc-row:hover+.mnc-row::before{opacity:0}
      .mnc-ico{width:32px;height:32px;border-radius:9px;display:grid;place-items:center;font-size:12px;flex:none;border:0;padding:0;overflow:hidden;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}
      .mnc-ico.in{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#079455)}
      .mnc-ico.doc{color:var(--fm-text-3,#667085)}
      .mnc-ico.pic{cursor:zoom-in;color:var(--fm-text-3,#667085)}
      .mnc-ico img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
      .mnc-row-main{min-width:0}
      .mnc-row-main strong{display:flex;align-items:center;gap:6px;font-size:13.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-row-main strong i{color:var(--fm-text-4,#98a2b3);font-size:10px}
      .mnc-row-main small{display:block;margin-top:1px;font-size:11.5px;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-flag{justify-self:end;display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:10px;font-size:10.5px;font-weight:800;white-space:nowrap;background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708)}
      .mnc-flag.overdue,.mnc-flag.failed,.mnc-flag.void,.mnc-flag.voided,.mnc-flag.refunded{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
      .mnc-flag.draft,.mnc-flag.scheduled{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}
      .mnc-row>.mnc-flag{grid-column:3}.mnc-row>.mnc-row-date{grid-column:4}
      .mnc-row-date{font-size:12px;color:var(--fm-text-3,#667085);text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
      .mnc-amt{text-align:right;font-size:13.5px;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap}
      .mnc-amt.in{color:var(--fm-success,#079455)}
      .mnc-amt.doc{color:var(--fm-text-4,#98a2b3);font-weight:600}
      .mnc-row>.mnc-amt{grid-column:5}
      /* Payment schedule dialog. */
      .mnc-modal.mnc-sched-modal{width:min(480px,100%)}
      .mnc-sched-sum{display:flex;align-items:flex-end;justify-content:space-between;gap:12px}
      .mnc-sched-sum strong{display:block;font-size:24px;font-weight:800;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
      .mnc-sched-sum span{font-size:12px;font-weight:600;color:var(--fm-text-3,#667085)}
      .mnc-sched-sum .mnc-select{width:auto;max-width:200px;height:32px}
      .mnc-sched-bar.big{width:100%;height:10px;flex:none}
      .mnc-slist{display:flex;flex-direction:column}
      .mnc-srow{display:grid;grid-template-columns:30px minmax(0,1fr) auto;align-items:center;gap:12px;padding:10px 2px;border:0;border-top:1px solid var(--fm-border,#e4e7ec);background:none;font:inherit;color:inherit;text-align:left;width:100%}
      .mnc-srow:first-child{border-top:0}
      .mnc-srow strong{display:flex;align-items:center;gap:6px;font-size:13.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-srow strong i{font-size:10px;color:var(--fm-text-4,#98a2b3)}
      .mnc-srow small{display:block;margin-top:1px;font-size:12px;color:var(--fm-text-3,#667085)}
      .mnc-srow.late small{color:var(--fm-danger,#d92d20);font-weight:700}
      .mnc-srow.paid strong,.mnc-srow.paid .mnc-amt{color:var(--fm-text-3,#667085)}
      .mnc-ring{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;font-size:10px;color:var(--on-primary,#fff);background:conic-gradient(var(--primary,#d93025) calc(var(--p,0)*1%),var(--fm-surface-3,#f2f4f7) 0)}
      .mnc-srow:not(.paid) .mnc-ring{-webkit-mask:radial-gradient(circle at center,transparent 7px,#000 7.5px);mask:radial-gradient(circle at center,transparent 7px,#000 7.5px)}
      .mnc-srow.late .mnc-ring{background:conic-gradient(var(--fm-danger,#d92d20) calc(var(--p,0)*1%),var(--fm-danger-soft,#fef3f2) 0)}
      .mnc-ring.auto{background:var(--fm-brand-soft,rgba(217,48,37,.1));color:var(--primary-readable,var(--primary,#d93025));-webkit-mask:none!important;mask:none!important}
      .mnc-autopay-row{cursor:pointer;border-radius:10px}
      .mnc-autopay-row:hover{background:var(--fm-hover,rgba(16,24,40,.04))}
      /* Labor dialog. */
      .mnc-labor-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px}
      .mnc-labor-facts>div{padding:10px 12px;border-radius:12px;background:var(--fm-surface-2,#f8fafc)}
      .mnc-labor-facts strong{display:block;font-size:18px;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-labor-facts span{display:block;margin-top:1px;font-size:11px;font-weight:700;color:var(--fm-text-3,#667085)}
      .mnc-payee,.mnc-shifts,.mnc-labor-facts,.mnc-slist,.mnc-film{flex:none}
      .mnc-payee{border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;overflow:hidden}
      .mnc-payee-head{display:grid;grid-template-columns:28px minmax(0,1fr) auto;align-items:center;gap:10px;padding:9px 12px;background:var(--fm-surface-2,#f8fafc)}
      .mnc-payee-head strong{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-earning,.mnc-shift{display:grid;grid-template-columns:minmax(0,1fr) auto 90px;align-items:center;gap:10px;padding:8px 12px;border-top:1px solid var(--fm-border,#e4e7ec);font-size:12.5px}
      .mnc-earning>span:first-child{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600}
      .mnc-earning small,.mnc-shift small{margin-left:6px;color:var(--fm-text-4,#98a2b3);font-weight:600}
      .mnc-shifts{border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;overflow:hidden}
      .mnc-shift{grid-template-columns:24px minmax(0,1fr) auto 60px}
      .mnc-shift:first-child{border-top:0}
      .mnc-shift>span:nth-child(2){min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-shift small{display:inline}
      .mnc-avatar{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:var(--fm-brand-soft,rgba(217,48,37,.1));color:var(--primary-readable,var(--primary,#d93025));font-size:10.5px;font-weight:800}
      .mnc-avatar.sm{width:24px;height:24px;font-size:9.5px}
      .mnc-pay-state{font-style:normal;justify-self:end;height:20px;padding:0 8px;border-radius:10px;display:inline-flex;align-items:center;font-size:10.5px;font-weight:800;white-space:nowrap;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}
      .mnc-pay-state.due{background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708)}
      .mnc-pay-state.projected{background:none;box-shadow:inset 0 0 0 1px var(--fm-border-strong,#d0d5dd);color:var(--fm-text-3,#667085)}
      .mnc-pay-state.live{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#079455)}
      .mnc-phone-only{display:none}
      /* Receipt review: every receipt as a strip above the file and its form, to jump to any of them. */
      .mnc-film{display:flex;gap:6px;flex:none;overflow-x:auto;padding:8px 16px;border-bottom:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface-2,#f8fafc);scrollbar-width:thin}
      .mnc-film-item{position:relative;flex:none;width:38px;height:50px;padding:0;border:2px solid transparent;border-radius:8px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-4,#98a2b3);display:grid;place-items:center;overflow:hidden;cursor:pointer}
      .mnc-film-item img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
      .mnc-film-item.done img,.mnc-film-item.done>i{opacity:.5}
      .mnc-film-item.on{border-color:var(--primary,#d93025)}
      .mnc-film-dot{position:absolute;right:2px;bottom:2px;width:12px;height:12px;border-radius:50%;border:2px solid var(--fm-surface,#fff);background:var(--fm-warning,#dc6803)}
      .mnc-film-item.done .mnc-film-dot{background:var(--fm-success,#079455)}
      .mnc-receipt-left{font-size:12px;font-weight:800;color:var(--fm-warning,#b54708);white-space:nowrap}
      .mnc-receipt-left.done{color:var(--fm-success,#079455)}

      .mnc-add-list{display:flex;flex-direction:column;gap:2px}
      .mnc-add-item{display:grid;grid-template-columns:42px minmax(0,1fr) auto;align-items:center;gap:12px;min-height:62px;padding:8px 10px;border:0;border-radius:12px;background:none;font:inherit;color:var(--fm-text,#101828);text-align:left;cursor:pointer}
      .mnc-add-item:hover:not(:disabled),.mnc-add-item:focus-visible{background:var(--fm-surface-2,#f9fafb)}
      .mnc-add-item:disabled{opacity:.5;cursor:not-allowed}
      .mnc-add-item>i:first-child{width:42px;height:42px;border-radius:11px;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));font-size:17px}
      .mnc-add-item>span{min-width:0}
      .mnc-add-item strong{display:block;font-size:15px;font-weight:700}
      .mnc-add-item small{display:block;margin-top:2px;font-size:12px;color:var(--fm-text-3,#667085);line-height:1.35}
      .mnc-add-item>i:last-child{color:var(--fm-text-4,#98a2b3);font-size:12px}
      /* Not set up yet (GP-17): the Operations tab's Setup badge, on Take a payment. */
      .mnc-btn.mnc-has-setup{position:relative}
      .mnc-input:focus,.mnc-select:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.12)}
      .mnc-setup-pill{display:inline-block;border:1px solid #f2ca72;border-radius:20px;background:#fff0cb;color:#794c00;padding:0 5px;font-size:9px;font-weight:700;line-height:14px;white-space:nowrap;box-shadow:0 1px 2px rgba(16,24,40,.12);cursor:pointer}
      .mnc-btn .mnc-setup-pill{position:absolute;top:-9px;right:-8px}
      .mnc-add-item strong .mnc-setup-pill{margin-left:6px;vertical-align:2px}
      /* Phone: the + button's small warning while payments are not set up (GP-40); its menu shows the Setup pill. */
      /* Over the phone rule that hides every label inside a toolbar button (.mnc-tools .mnc-btn span). */
      .mnc-btn{height:38px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);padding:0 12px;font:inherit;font-size:12px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;white-space:nowrap;text-decoration:none;flex:none;transition:border-color .15s ease,color .15s ease,background-color .15s ease}
      .mnc-btn:hover:not(:disabled){border-color:rgba(var(--primary-rgb,217,48,37),.4);color:var(--primary-readable,var(--primary,#d93025))}
      .mnc-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .mnc-btn.primary:hover:not(:disabled){background:var(--primary-dark,var(--primary,#d93025));border-color:var(--primary-dark,var(--primary,#d93025));color:var(--on-primary,#fff)}
      .mnc-btn.icon{width:38px;padding:0}
      .mnc-btn.small{height:32px;border-radius:9px;padding:0 10px}
      .mnc-btn.small.icon{width:32px;padding:0}
      .mnc-btn.danger{color:#b42318;border-color:#fecdca}
      .mnc-btn.danger:hover:not(:disabled){color:#b42318;border-color:#f97066;background:#fef3f2}
      .mnc-btn:disabled{opacity:.5;cursor:not-allowed}
      .mnc-thumb{width:34px;height:34px;border-radius:8px;flex:none;display:grid;place-items:center;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467);overflow:hidden;border:0;padding:0;font-size:13px}
      .mnc-thumb img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
      button.mnc-thumb{cursor:zoom-in}
      .mnc-thumb.in{background:#101828;color:#fff}
      .mnc-cat{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:3px 8px;border-radius:999px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054);font-size:11px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-status{display:inline-flex;align-items:center;max-width:100%;border-radius:999px;padding:3px 8px;font-size:11px;font-weight:700;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-transform:capitalize}
      .mnc-status.paid,.mnc-status.settled,.mnc-status.applied,.mnc-status.active,.mnc-status.cleared{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}
      .mnc-status.due,.mnc-status.open,.mnc-status.partially_paid,.mnc-status.pending,.mnc-status.needs_review,.mnc-status.ready,.mnc-status.issued,.mnc-status.sent{background:#fffaeb;color:#b54708}
      .mnc-status.overdue,.mnc-status.failed,.mnc-status.refunded,.mnc-status.void,.mnc-status.voided,.mnc-status.paused{background:#fef3f2;color:#b42318}
      .mnc-amount{text-align:right;font-variant-numeric:tabular-nums;font-weight:700;white-space:nowrap}
      .mnc-amount.out{color:var(--fm-text-2,#475467);font-weight:600}
      .mnc-amount.doc{color:var(--fm-text-4,#98a2b3);font-weight:600}
      .mnc-balance{text-align:right;font-variant-numeric:tabular-nums;color:var(--fm-text-3,#667085);white-space:nowrap}
      .mnc-empty{padding:34px 16px;text-align:center;color:var(--fm-text-4,#98a2b3);font-size:13px;font-weight:600}
      .mnc-empty i{display:block;font-size:22px;margin-bottom:8px;color:#d0d5dd}
      /* Tab-local modals keep their own dimming: the window manager's backdrop pass skips them (data-fm-window-backdrop="off"). */
      .mnc-modal-shade{position:absolute;inset:0;z-index:80;background:rgba(16,24,40,.42);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:18px}
      .mnc-modal-shade.top{z-index:90}
      .mnc-modal{position:relative;width:min(520px,100%);max-height:100%;display:flex;flex-direction:column;background:var(--fm-surface,#fff);border-radius:14px;box-shadow:0 24px 70px rgba(15,23,42,.28);overflow:hidden}
      .mnc-modal.wide{width:min(760px,100%)}
      .mnc-modal.xwide{width:min(980px,100%)}
      .mnc-modal-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px;border-bottom:1px solid var(--fm-border,#eaecf0);flex:none}
      .mnc-modal-head>div{display:flex;align-items:center;gap:10px;min-width:0}
      .mnc-modal-head strong{font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-modal-body{padding:16px;overflow:auto;min-height:0;display:flex;flex-direction:column;gap:14px}
      .mnc-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--fm-border,#eaecf0);background:var(--fm-surface-2,#fcfcfd);flex:none;flex-wrap:wrap}
      .mnc-modal-foot .mnc-spacer{margin-right:auto}
      .mnc-intake-modal{width:min(940px,100%);padding:18px;overflow:auto}
      .mnc-intake-modal>.mnc-btn.icon{position:absolute;right:14px;top:14px;z-index:2}
      /* Leading to payment setup, the close is a guided setup's (.gxs-close, GP-156). */
      .mnc-intake-modal:has(>:where([data-mnc-payment-intake])>*>:where(.fmpi-modal)>.fmpi-setup-head)>.mnc-btn.icon{width:36px;height:36px;top:12px;right:12px;border-color:transparent;border-radius:10px;background:rgba(255,255,255,.9);color:var(--fm-text-2,#475467);font-size:16px}
      .mnc-intake-modal:has(>:where([data-mnc-payment-intake])>*>:where(.fmpi-modal)>.fmpi-setup-head)>.mnc-btn.icon:hover{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text,#101828)}
      .mnc-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
      .mnc-form label{display:flex;flex-direction:column;gap:5px;font-size:12px;font-weight:700;color:var(--fm-text-2,#344054);min-width:0}
      .mnc-form .wide{grid-column:1/-1}
      .mnc-form .fm-select-list-menu{font-weight:500}
      .mnc-form label.mnc-check{flex-direction:row;align-items:flex-start;gap:8px;font-weight:600}
      .mnc-form label.mnc-check input{margin-top:2px}
      .mnc-form-actions{grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
      .mnc-input,.mnc-select{width:100%;height:38px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);padding:0 10px;font:inherit;font-size:13px;color:var(--fm-text,#101828);outline:none}
      textarea.mnc-input{height:auto;min-height:64px;padding:8px 10px;resize:vertical}
      .mnc-input[readonly]{background:var(--fm-surface-2,#f9fafb);color:var(--fm-text-2,#475467)}
      .mnc-help{display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;color:var(--fm-text-4,#98a2b3);font-size:11px;cursor:help}
      .mnc-facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px}
      .mnc-facts div{min-width:0}
      .mnc-facts span{display:block;font-size:11px;font-weight:700;color:var(--fm-text-3,#667085)}
      .mnc-facts strong{display:block;margin-top:2px;font-size:13px;overflow-wrap:anywhere}
      .mnc-note{margin:0;padding:10px 12px;border-radius:10px;background:var(--fm-surface-2,#f9fafb);color:var(--fm-text-2,#475467);font-size:13px}
      .mnc-amount-hero{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
      .mnc-amount-hero strong{font-size:26px;font-variant-numeric:tabular-nums}
      .mnc-receipt-strip{display:flex;gap:8px;flex-wrap:wrap}
      .mnc-receipt-strip .mnc-thumb{width:52px;height:52px;border-radius:10px}
      .mnc-lines{display:flex;flex-direction:column;border:1px solid var(--fm-border,#eaecf0);border-radius:10px;overflow:hidden}
      .mnc-lines div{display:flex;justify-content:space-between;gap:10px;padding:8px 10px;font-size:13px;border-bottom:1px solid var(--fm-border,#f2f4f7)}
      .mnc-lines div:last-child{border-bottom:0}
      .mnc-sub-panel{border:1px solid var(--fm-border,#eaecf0);border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:10px}
      .mnc-sub-panel>strong{font-size:13px}
      .mnc-alloc-row{display:grid;grid-template-columns:minmax(0,1fr) 120px;gap:8px;align-items:end}
      .mnc-alert{display:flex;align-items:flex-start;gap:8px;border-radius:10px;padding:10px 12px;font-size:12px;font-weight:600;background:#fffaeb;color:#93370d}
      .mnc-invoice-setup{flex-wrap:wrap;align-items:center;border:1px solid #f2ca72}.mnc-invoice-setup>span{flex:1 1 150px;min-width:0;line-height:1.4}
      .mnc-alert.error{background:#fef3f2;color:#b42318}
      .mnc-list{display:flex;flex-direction:column;border:1px solid var(--fm-border,#eaecf0);border-radius:12px;overflow:hidden}
      .mnc-list-row{display:flex;align-items:center;gap:10px;padding:9px 12px;border-bottom:1px solid var(--fm-border,#f2f4f7);min-width:0}
      .mnc-list-row:last-child{border-bottom:0}
      .mnc-list-row>div{flex:1;min-width:0}
      .mnc-list-row strong{display:block;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-list-row small{display:block;font-size:11px;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-list-row .mnc-amount{flex:none}
      .mnc-list-row .mnc-input{height:32px}
      .mnc-dot{width:10px;height:10px;border-radius:50%;flex:none;background:var(--dot,#98a2b3)}
      .mnc-section-label{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:800;color:var(--fm-text-2,#344054)}
      .mnc-switch{position:relative;display:inline-flex;align-items:center;flex:none;cursor:pointer}
      .mnc-switch input{position:absolute;width:1px;height:1px;opacity:0}
      .mnc-switch span{width:36px;height:20px;padding:2px;border-radius:999px;background:#d0d5dd;transition:background .16s ease}
      .mnc-switch span::after{content:"";display:block;width:16px;height:16px;border-radius:50%;background:var(--fm-surface,#fff);box-shadow:0 1px 3px rgba(16,24,40,.3);transition:transform .16s ease}
      .mnc-switch input:checked+span{background:var(--primary,#d93025)}
      .mnc-switch input:checked+span::after{transform:translateX(16px)}
      .mnc-switch input:focus-visible+span{box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.14)}
      .mnc-switch-field{display:flex!important;flex-direction:row!important;align-items:center;justify-content:space-between;gap:10px;height:38px}
      .mnc-sr{position:absolute!important;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
      /* Generate invoice (GP-104): the invoice document's own workflow, one step with its live preview beside it, as in Docs. */
      .mnc-modal.mnc-invoice-modal{width:min(1180px,100%);height:min(860px,100%)}
      .mnc-invoice-modal .mnc-modal-body{flex:1 1 auto;padding:0;gap:0;overflow:hidden}
      .mnc-invoice-setup{flex:none;margin:12px 16px 0}
      .mnc-invoice-flow{flex:1 1 auto;min-height:0;display:flex}
      .mnc-invoice-flow>.fmdw{flex:1 1 auto}
      .mnc-invoice-flow .fmdw-step-head{display:none}
      .mnc-invoice-state{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:40px 16px;text-align:center;color:var(--fm-text-3,#667085);font-size:13px;font-weight:600}
      .mnc-invoice-state i{font-size:22px;color:var(--fm-text-4,#98a2b3)}
      .mnc-invoice-state.error i{color:#b42318}
      .mnc-invoice-foot-total{display:flex;align-items:baseline;gap:10px;margin-right:auto;font-size:13px;font-weight:700;color:var(--fm-text-2,#475467)}
      .mnc-invoice-foot-total strong{font-size:18px;font-weight:800;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums}
      .mnc-modal.mnc-receipt-screen{width:min(1180px,100%);height:min(820px,100%)}
      .mnc-receipt-screen .mnc-modal-head>div:first-child{flex:1}
      .mnc-receipt-nav{display:flex;align-items:center;gap:6px;flex:none}
      .mnc-receipt-nav>span{min-width:46px;text-align:center;font-size:12px;font-weight:700;color:var(--fm-text-3,#667085);font-variant-numeric:tabular-nums}
      .mnc-receipt-badge{display:inline-flex;align-items:center;gap:5px;flex:none;border-radius:999px;padding:4px 9px;font-size:11px;font-weight:800;white-space:nowrap}
      .mnc-receipt-badge.done{background:#ecfdf3;color:#067647}
      .mnc-receipt-badge.todo{background:#fffaeb;color:#b54708}
      .mnc-receipt-screen-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1.15fr) minmax(340px,.85fr)}
      .mnc-receipt-preview{position:relative;min-width:0;min-height:0;background:#101828;display:flex;align-items:center;justify-content:center;overflow:hidden}
      .mnc-receipt-preview>img{max-width:100%;max-height:100%;object-fit:contain;display:block}
      .mnc-receipt-preview>iframe{width:100%;height:100%;border:0;background:#fff}
      .mnc-receipt-file{display:flex;flex-direction:column;align-items:center;gap:10px;padding:20px;text-align:center;color:#d0d5dd;font-size:12px;font-weight:600}
      .mnc-receipt-file>i{font-size:48px}
      .mnc-receipt-file strong{color:#fff;font-size:13px;overflow-wrap:anywhere}
      .mnc-receipt-file a{margin-top:6px;border:1px solid #667085;border-radius:9px;padding:8px 12px;color:#fff;text-decoration:none;font-weight:800}
      .mnc-receipt-panel{min-width:0;min-height:0;overflow:auto;padding:16px;display:flex;flex-direction:column;gap:12px;border-left:1px solid var(--fm-border,#eaecf0)}
      .mnc-receipt-done{display:flex;align-items:flex-start;gap:10px;border-radius:10px;padding:10px 12px;background:#ecfdf3;color:#067647;font-size:12px;font-weight:700}
      .mnc-receipt-done i{font-size:16px;margin-top:1px}
      .mnc-receipt-done small{display:block;margin-top:2px;font-weight:600;color:#027a48}
      .mnc-receipt-targets{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
      .mnc-receipt-targets>:not(.mnc-receipt-target-choice){grid-column:1/-1}
      .mnc-optional{font-weight:500;color:var(--fm-text-4,#98a2b3)}
      .mnc-setting-row strong{white-space:normal!important}
      /* GP-481: which details recording a payment requires, a row of toggles per kind. */
      .mnc-record-req{align-items:flex-start;flex-wrap:wrap}.mnc-list-row.mnc-record-req>strong{flex:0 0 108px;padding-top:5px}.mnc-req-chips{display:flex;flex-wrap:wrap;gap:6px;flex:1 1 220px;min-width:0}
      .mnc-req-chip{border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:var(--fm-surface,#fff);padding:5px 10px;font:inherit;font-size:12px;font-weight:700;color:var(--fm-text-2,#475467);cursor:pointer}.mnc-req-chip[aria-pressed="true"]{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary,#d93025)}.mnc-req-chip:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .mnc-setting-row small{display:block;margin-top:2px;font-size:11px;color:var(--fm-text-3,#667085);white-space:normal!important;overflow:visible!important}
      .mnc-receipt-target-choice{min-width:0;display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:9px;border:1px solid var(--fm-border,#eaecf0);border-radius:10px;padding:9px 10px;cursor:pointer}
      .mnc-receipt-target-choice:has(>input:checked){border-color:rgba(var(--primary-rgb,217,48,37),.4);background:rgba(var(--primary-rgb,217,48,37),.05)}
      .mnc-receipt-target-choice input{accent-color:var(--primary,#d93025)}
      .mnc-receipt-target-choice>span{min-width:0}
      .mnc-receipt-target-choice>span>strong,.mnc-receipt-target-choice>span>span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-receipt-target-choice strong{font-size:12px}
      .mnc-receipt-target-choice span span{font-size:11px;color:var(--fm-text-3,#667085)}
      .mnc-receipt-loading{min-height:260px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;color:var(--fm-text-2,#475467);font-weight:700;padding:20px;text-align:center}
      .mnc-receipt-loading i{font-size:26px;color:var(--primary,#d93025)}
      .mnc-receipt-lines summary{font-size:12px;font-weight:700;cursor:pointer;color:var(--fm-text-2,#475467)}
      .mnc-receipt-lines div{display:flex;justify-content:space-between;gap:8px;padding-top:5px;font-size:12px;color:var(--fm-text-3,#667085)}
      .mnc-batch-summary{display:flex;align-items:center;gap:8px;color:var(--fm-text-2,#475467);font-size:12px;font-weight:700}
      .mnc-batch-item{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:11px;border:1px solid var(--fm-border,#eaecf0);border-radius:10px;padding:10px}
      .mnc-batch-icon{width:34px;height:34px;border-radius:9px;display:grid;place-items:center;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-3,#667085)}
      .mnc-batch-item.ready .mnc-batch-icon{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
      .mnc-batch-item.error .mnc-batch-icon{background:#fef3f2;color:#b42318}
      .mnc-batch-copy{min-width:0}
      .mnc-batch-copy strong,.mnc-batch-copy span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mnc-batch-copy strong{font-size:13px}
      .mnc-batch-copy span{margin-top:2px;color:var(--fm-text-3,#667085);font-size:11px}
      .mnc-batch-match{color:var(--primary-readable,var(--primary,#d93025))!important}
      .mnc-muted{color:var(--fm-text-3,#667085);font-size:12px;font-weight:600}
      .mnc-spin{animation:mnc-spin .9s linear infinite}
      @keyframes mnc-spin{to{transform:rotate(360deg)}}
      @container moneyc (max-width:1180px){.mnc-search{flex:0 0 32px;min-width:32px;transition:flex-basis .18s ease}.mnc-search input{padding-right:0;cursor:pointer}.mnc-search input::placeholder{color:transparent}.mnc-search:focus-within,.mnc-search.has-value{flex:0 1 200px}.mnc-search:focus-within input,.mnc-search.has-value input{cursor:text;padding-right:12px}.mnc-search:focus-within input::placeholder{color:var(--fm-text-4,#98a2b3)}.mnc-tools .mnc-btn:not(.primary) span{display:none}.mnc-tools .mnc-btn:not(.primary){width:38px;padding:0}.mnc-body{grid-template-columns:284px minmax(0,1fr);gap:16px}}
      @container moneyc (max-width:980px){.mnc-row{grid-template-columns:32px minmax(0,1fr) auto 96px}.mnc-row-date{display:none}.mnc-row>.mnc-amt{grid-column:4}.mnc-sched-bar{width:80px;flex-basis:80px}}
      @container moneyc (max-width:860px){
        .mnc-shell{overflow:auto;padding-bottom:16px}
        .mnc-body{display:flex;flex-direction:column;flex:none;gap:14px}
        .mnc-rail{overflow:visible;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:start;padding-bottom:0}
        .mnc-ledger{flex:none}
        .mnc-ledger-body{overflow:visible;padding-bottom:0}
        .mnc-receipt-screen-body{grid-template-columns:1fr;grid-template-rows:minmax(220px,40%) auto;overflow:auto}.mnc-receipt-panel{border-left:0;border-top:1px solid var(--fm-border,#e4e7ec);overflow:visible}.mnc-receipt-badge span{display:none}
      }
      @container moneyc (max-width:640px){
        .mnc-shell{padding:12px 12px 20px;gap:12px}
        .mnc-head{flex-wrap:wrap;row-gap:10px;column-gap:10px}
        .mnc-title strong{font-size:17px}
        .mnc-sched{order:3;flex:1 1 100%;max-width:none;height:40px;border-radius:12px}
        .mnc-sched-bar{flex:1 1 auto;width:auto}
        .mnc-tools .mnc-btn{width:40px;padding:0;height:40px;border-radius:12px}
        .mnc-tools .mnc-btn span{display:none}
        .mnc-tools .mnc-btn.primary.mnc-has-setup{width:40px}
        .mnc-rail{display:flex;flex-direction:column;align-items:stretch}
        .mnc-pl-row{padding:6px 8px 8px}
        .mnc-labor-facts{grid-template-columns:repeat(3,minmax(0,1fr))}.mnc-labor-facts>div{padding:8px 10px}.mnc-labor-facts strong{font-size:15px}
        .mnc-receipt-left{display:none}
        .mnc-pl-big strong{font-size:26px}
        .mnc-ledger-bar{flex-wrap:wrap;border-bottom:0;padding-bottom:4px}
        .mnc-chips{flex:1 1 100%;margin:0 -12px;padding:0 12px}
        .mnc-search{flex:1 1 auto;margin-left:0}
        .mnc-search input,.mnc-mini-select{height:36px;border-radius:18px;font-size:13px}
        .mnc-month{top:-12px}
        .mnc-row{grid-template-columns:32px minmax(0,1fr) auto;grid-template-areas:"ico main amt" "ico main meta";row-gap:2px;column-gap:10px;min-height:56px;padding:8px 4px}
        .mnc-row>.mnc-ico{grid-area:ico}.mnc-row>.mnc-row-main{grid-area:main}.mnc-row>.mnc-amt{grid-area:amt;grid-column:auto}
        .mnc-row>.mnc-flag{grid-area:meta;grid-column:auto;height:18px;font-size:10px}
        .mnc-row>.mnc-row-date{display:block;grid-area:meta;grid-column:auto;font-size:11px}
        .mnc-row.has-flag .mnc-row-date{display:none}
        .mnc-row+.mnc-row::before{left:46px;right:4px}
        .mnc-phone-only{display:block}
        .mnc-modal.mnc-add-modal .mnc-modal-body{padding:6px 8px 14px}
        .mnc-form,.mnc-facts{grid-template-columns:1fr}
        .mnc-earning{grid-template-columns:minmax(0,1fr) auto 72px}
        .mnc-film{padding:8px 12px}
        /* Phone: every money dialog is a tray rising from the bottom (GP-4); bindTray drags it away. */
        .mnc-modal-shade{padding:0;align-items:flex-end;backdrop-filter:none}
        .mnc-modal,.mnc-modal.wide,.mnc-modal.xwide,.mnc-modal.mnc-invoice-modal,.mnc-modal.mnc-sched-modal{width:100%;max-height:calc(100% - 28px);border-radius:18px 18px 0 0;box-shadow:0 -9px 28px rgba(15,23,42,.3)}
        .mnc-modal.mnc-tray-in{animation:mnc-tray-up .3s cubic-bezier(.2,.8,.2,1)}
        .mnc-modal[data-mnc-tray-drag]{padding-top:10px}
        .mnc-modal[data-mnc-tray-drag]::before{content:"";position:absolute;top:6px;left:50%;width:38px;height:4px;margin-left:-19px;border-radius:2px;background:var(--fm-border-strong,#d0d5dd);pointer-events:none}
        .mnc-modal[data-mnc-tray-drag]>.mnc-modal-head{touch-action:none;padding-top:8px}
        .mnc-intake-modal[data-mnc-tray-drag]{padding-top:24px}
        .mnc-modal-foot .mnc-btn{height:44px;font-size:13px}
        .mnc-modal.mnc-invoice-modal{height:calc(100% - 28px)}
        .mnc-invoice-modal .mnc-modal-foot{padding:10px 16px 14px}
        .mnc-invoice-modal .mnc-modal-foot .mnc-invoice-cancel{display:none}
        .mnc-invoice-modal .mnc-modal-foot [data-mnc-invoice-submit]{flex:1 1 150px}
        .mnc-invoice-foot-total{width:100%;justify-content:space-between;margin-right:0}
        .mnc-invoice-foot-total strong{font-size:20px}
      }
      @keyframes mnc-tray-up{from{transform:translateY(100%)}to{transform:none}}
      @media (prefers-reduced-motion:reduce){.mnc-modal.mnc-tray-in{animation:none}.mnc-live::before{animation:none}}
    `;
  }

  function injectCSS(){
    let style = document.getElementById('money-tab-c-css');
    if (!style) {
      style = document.createElement('style');
      style.id = 'money-tab-c-css';
      document.head.appendChild(style);
    }
    const text = css();
    if (style.textContent !== text) style.textContent = text;
  }

  async function loadData(){
    if (!apiReady()) {
      state.summary = null;
      state.events = [];
      state.invoices = [];
      state.invoiceSettings = { sales_tax_enabled:true, default_sales_tax_percent:0 };
      state.error = 'Payments API is not available for this project.';
      renderAll();
      return;
    }
    const sequence = ++state.loadSequence;
    const requestedProjectId = projectId();
    const requestedOrgId = orgId();
    state.loading = true;
    state.error = '';
    if (!state.summary) renderAll();
    try {
      const [summaryResult, eventsResult, invoiceResult, , autopayResult] = await Promise.all([
        rootWindow.PaymentsAPI.projects.summary(requestedOrgId, requestedProjectId),
        rootWindow.PaymentsAPI.events?.list ? rootWindow.PaymentsAPI.events.list(requestedOrgId, { project_id: requestedProjectId }).catch(() => ({ events: [] })) : Promise.resolve({ events: [] }),
        rootWindow.PaymentsAPI.invoices?.list ? rootWindow.PaymentsAPI.invoices.list(requestedOrgId, requestedProjectId).catch(() => ({ invoices: [] })) : Promise.resolve({ invoices: [] }),
        Promise.resolve(rootWindow.PlatformTerminology?.ready?.()).catch(() => null),
        rootWindow.PaymentsAPI.autopay?.get ? rootWindow.PaymentsAPI.autopay.get(requestedOrgId, requestedProjectId).catch(() => ({ autopay: null })) : Promise.resolve({ autopay: null }),
        state.moneySettings ? Promise.resolve(null) : loadMoneySettings()
      ]);
      if (sequence !== state.loadSequence || requestedProjectId !== projectId() || requestedOrgId !== orgId()) return;
      const previousRevenue = cleanText(state.summary?.project?.id) === requestedProjectId ? state.summary.project_total_cents : undefined;
      state.summary = summaryResult.summary || null;
      // The header's Value pill reads the project value again when this project's scheduled revenue changed (GP-518).
      if (previousRevenue !== undefined && previousRevenue !== state.summary?.project_total_cents) rootWindow.dispatchEvent(new CustomEvent('fm:money:updated', { detail:{ projectId:requestedProjectId } }));
      state.events = eventsResult.events || [];
      state.invoices = invoiceResult.invoices || [];
      state.invoiceSettings = {
        sales_tax_enabled: invoiceResult.settings?.sales_tax_enabled !== false,
        default_sales_tax_percent: Math.min(100, Math.max(0, Number(invoiceResult.settings?.default_sales_tax_percent || 0)))
      };
      state.autopay = autopayResult?.autopay || null;
      // Provider + saved-method availability drives the autopay affordance.
      await refreshPaymentIntakeConfig().catch(() => null);
      const schedules = state.summary?.schedules || [];
      if (state.activeScheduleId !== 'all' && !schedules.some((schedule) => cleanText(schedule.id) === state.activeScheduleId)) state.activeScheduleId = 'all';
    } catch (error) {
      if (sequence !== state.loadSequence) return;
      state.error = error?.message || 'Could not load money.';
      state.summary = null;
      state.events = [];
      state.invoices = [];
      state.invoiceSettings = { sales_tax_enabled:true, default_sales_tax_percent:0 };
    } finally {
      if (sequence !== state.loadSequence) return;
      state.loading = false;
      renderAll();
      applyMoneyRoute();
      if (state.summary && state.active) void loadLabor();
    }
  }

  async function loadMoneySettings(){
    try {
      const module = await rootWindow.PlatformAPI?.branchModules?.get?.(orgId(), branchId(), 'money_settings');
      state.moneySettings = module?.data && typeof module.data === 'object' ? module.data : {};
    } catch (_) {
      state.moneySettings = {};
    }
  }

  function obligations(){
    return Array.isArray(state.summary?.obligations) ? state.summary.obligations : [];
  }

  function payments(){
    return Array.isArray(state.summary?.payments) ? state.summary.payments : [];
  }

  function payables(){
    return Array.isArray(state.summary?.payables) ? state.summary.payables : [];
  }

  function invoices(){
    return Array.isArray(state.invoices) ? state.invoices : [];
  }

  function expenseData(summary = state.summary || {}){
    return summary?.expense_summary || { targets:[], groups:[], receipts:[], totals:{} };
  }

  function receipts(){
    return (Array.isArray(expenseData().receipts) ? expenseData().receipts : []).filter((receipt) => !['void', 'voided', 'deleted'].includes(cleanText(receipt?.status).toLowerCase()));
  }

  function filteredObligations(){
    if (state.activeScheduleId === 'all') return obligations();
    return obligations().filter((item) => cleanText(item.schedule_id) === state.activeScheduleId);
  }

  // ---- Categories ---------------------------------------------------------------------------------------------

  function builtInCategoryLabel(id){
    const fallback = { labor:'Labor', material_order:'Materials', reimbursement:'Reimbursement', other:'Other', recurring_expense:'Recurring', commission:'Commission' }[id] || titleText(id);
    return cleanText(rootWindow.PlatformTerminology?.get?.(`money.category_${id}`, fallback), fallback);
  }

  // Every category the organization offers, in its order: the built-in four (renamed or hidden in Settings) and
  // its own. `hidden` ones are not offered for new expenses; entries already filed under them keep their label.
  function moneyCategories(settings = state.moneySettings){
    const saved = Array.isArray(settings?.expense_categories) ? settings.expense_categories : [];
    const byId = new Map(saved.map((entry) => [cleanText(entry?.id), entry]).filter(([id]) => id));
    const list = [];
    saved.forEach((entry) => {
      const id = cleanText(entry?.id);
      if (!id || list.some((item) => item.id === id)) return;
      list.push({ id, label:cleanText(entry.label, builtInCategoryLabel(id)), hidden:entry.hidden === true, builtIn:BUILT_IN_CATEGORIES.includes(id) });
    });
    BUILT_IN_CATEGORIES.forEach((id) => {
      if (!byId.has(id)) list.push({ id, label:builtInCategoryLabel(id), hidden:false, builtIn:true });
    });
    return list;
  }

  function categoryLabel(id){
    const key = cleanText(id) || 'other';
    return moneyCategories().find((item) => item.id === key)?.label || builtInCategoryLabel(key);
  }

  // A receipt can be filed under an expense category (`expense_category:<id>`, GP-108) as well as under the
  // project's projected expense lists; the server lists the categories in `category_targets`.
  function categoryTargets(){
    return Array.isArray(expenseData().category_targets) ? expenseData().category_targets : [];
  }

  function targetTitle(target){
    return target?.source_type === 'expense_category' ? categoryLabel(target.category_id) : cleanText(target?.title, term('expense_list'));
  }

  function expenseTargetTitle(key){
    const wanted = cleanText(key);
    const groupTargets = (expenseData().groups || []).flatMap((group) => Array.isArray(group?.targets) ? group.targets : []);
    const target = [...(expenseData().targets || []), ...categoryTargets(), ...groupTargets].find((item) => cleanText(item?.target_key) === wanted);
    return target ? targetTitle(target) : '';
  }

  function receiptCategoryIds(receipt){
    const prefix = 'expense_category:';
    return (receipt?.attributed_target_keys || []).map(cleanText).filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
  }

  // ---- Ledger entries -----------------------------------------------------------------------------------------

  function expenseReceipts(expense){
    const targetKeys = new Set((expense?.expense_target_keys || []).map(cleanText).filter(Boolean));
    return receipts().filter((receipt) => {
      const associations = Array.isArray(receipt?.associations) ? receipt.associations : [];
      const directlyLinked = associations.some((association) => {
        const kind = cleanText(association?.kind, association?.type).toLowerCase();
        return ['expense', 'payable', 'payment_payable'].includes(kind) && cleanText(association?.id) === cleanText(expense?.id);
      });
      return directlyLinked || (receipt.attributed_target_keys || []).some((key) => targetKeys.has(cleanText(key)));
    });
  }

  function receiptContentType(receipt){
    return cleanText(receipt?.file?.content_type, receipt?.content_type).toLowerCase();
  }

  function receiptIsImage(receipt){
    return receiptContentType(receipt).startsWith('image/');
  }

  function receiptImageUrl(receipt){
    if (!receipt?.id || !receiptIsImage(receipt)) return '';
    return cleanText(rootWindow.PaymentsAPI?.receipts?.fileUrl?.(orgId(), receipt.id, { inline:true }));
  }

  function receiptTotal(receipt){
    return cents(receipt?.total_cents ?? receipt?.effective?.total_cents ?? receipt?.extraction?.total_cents);
  }

  function receiptTitle(receipt){
    return cleanText(receipt?.title, receipt?.extraction?.vendor_name, receipt?.file?.file_name, term('receipt'));
  }

  function payableRecurring(payable){
    return !!(payable?.metadata?.recurring || cleanText(payable?.recurrence_series_id) || cleanText(payable?.metadata?.recurrence_group_id));
  }

  function ledgerEntries(){
    const moneyRows = [];
    payments().filter((payment) => cleanText(payment.direction) === 'inbound').forEach((payment) => {
      const method = cleanText(payment.method?.label, titleText(payment.method?.type), titleText(payment.kind));
      moneyRows.push({
        key:`payment:${cleanText(payment.id)}`, kind:'payment', type:'in', id:cleanText(payment.id), source:payment,
        at:cleanText(payment.received_at, payment.settled_at, payment.created_at), createdAt:cleanText(payment.created_at),
        title:method || term('collected_payment'), detail:cleanText(payment.notes),
        category:'payment', categoryLabel:term('collected_payment'), icon:'fa-arrow-down',
        status:cleanText(payment.status || 'settled'), amount:cents(payment.amount_cents), signed:cents(payment.amount_cents), receipts:[]
      });
    });
    (state.events || []).filter((event) => cleanText(event.type, event.event_type) === 'payment.refunded').forEach((event) => {
      const amount = Math.abs(cents(event.payload?.amount_cents));
      if (!amount) return;
      moneyRows.push({
        key:`refund:${cleanText(event.id)}`, kind:'refund', type:'in', id:cleanText(event.id), source:event,
        at:cleanText(event.created_at), createdAt:cleanText(event.created_at),
        title:(globalThis.PlatformLanguage?.text("money","m_aeef17228560b9","Refund") ?? "Refund"), detail:cleanText(event.payload?.reason, 'Customer refund'),
        category:'refund', categoryLabel:'Refund', icon:'fa-rotate-left',
        status:'refunded', amount, signed:-amount, receipts:[]
      });
    });
    payables().filter((expense) => cleanText(expense.status) !== 'void').forEach((expense) => {
      const payee = cleanText(expense.payee_ref?.name, expense.vendor_ref?.name);
      const kind = cleanText(expense.kind) || 'other';
      moneyRows.push({
        key:`expense:${cleanText(expense.id)}`, kind:'expense', type:'out', id:cleanText(expense.id), source:expense,
        at:cleanText(expense.due_at, expense.created_at), createdAt:cleanText(expense.created_at),
        title:payee || cleanText(expense.notes) || categoryLabel(kind), detail:[payee ? cleanText(expense.notes) : '', payableRecurring(expense) ? recurrenceLabel(expense) : ''].filter(Boolean).join(' · '),
        category:kind, categoryLabel:categoryLabel(kind), icon:'fa-arrow-up', recurring:payableRecurring(expense),
        status:cleanText(expense.status || 'open'), amount:Math.abs(cents(expense.amount_cents)), signed:-Math.abs(cents(expense.amount_cents)), receipts:expenseReceipts(expense)
      });
    });
    moneyRows.sort((left, right) => (Date.parse(left.at) || 0) - (Date.parse(right.at) || 0) || (Date.parse(left.createdAt) || 0) - (Date.parse(right.createdAt) || 0) || left.key.localeCompare(right.key));
    let balance = 0;
    moneyRows.forEach((row) => { balance += row.signed; row.balance = balance; });

    // Invoices and receipts are records: listed with their amounts, never counted in the balance.
    const records = [];
    invoices().forEach((invoice) => {
      const descriptions = (invoice.line_items || []).map((item) => item.description).filter(Boolean);
      records.push({
        key:`invoice:${cleanText(invoice.id)}`, kind:'invoice', type:'record', id:cleanText(invoice.id), source:invoice,
        at:cleanText(invoice.issue_date, invoice.created_at), createdAt:cleanText(invoice.created_at),
        title:cleanText(invoice.invoice_number, term('invoice')), detail:`${descriptions.slice(0, 2).join(', ')}${descriptions.length > 2 ? ` +${descriptions.length - 2}` : ''}`,
        category:'invoice', categoryLabel:term('invoice'), icon:'fa-file-invoice-dollar',
        status:cleanText(invoice.status || 'draft'), amount:cents(invoice.total_cents), signed:0, balance:null, receipts:[]
      });
    });
    receipts().forEach((receipt) => {
      const filedUnder = (receipt.attributed_target_keys || []).map(expenseTargetTitle).filter(Boolean);
      records.push({
        key:`receipt:${cleanText(receipt.id)}`, kind:'receipt', type:'record', id:cleanText(receipt.id), source:receipt,
        at:cleanText(receipt.purchase_date, receipt.effective?.purchase_date, receipt.uploaded_at, receipt.created_at), createdAt:cleanText(receipt.created_at),
        title:receiptTitle(receipt), detail:filedUnder.join(', ') || cleanText(receipt.file?.file_name), categories:receiptCategoryIds(receipt),
        category:'receipt', categoryLabel:term('receipt'), icon:'fa-receipt',
        status:cleanText(receipt.status || 'ready'), amount:receiptTotal(receipt), signed:0, balance:null, receipts:[receipt]
      });
    });
    return [...moneyRows, ...records];
  }

  function entryMatchesFilter(row, filter = state.ledgerFilter){
    if (filter === 'all') return true;
    if (filter === 'in') return row.type === 'in';
    if (filter === 'out') return row.kind === 'expense';
    if (filter === 'invoices') return row.kind === 'invoice';
    if (filter === 'receipts') return row.kind === 'receipt';
    if (filter === 'recurring') return row.recurring === true;
    if (filter.startsWith('cat:')) return (row.kind === 'expense' && row.category === filter.slice(4)) || (row.kind === 'receipt' && (row.categories || []).includes(filter.slice(4)));
    return true;
  }

  function entryMatchesSearch(row, search = state.ledgerSearch){
    const needle = cleanText(search).toLowerCase();
    if (!needle) return true;
    const haystack = [row.title, row.detail, row.categoryLabel, titleText(row.status), money(row.amount), String(row.amount / 100), shortDate(row.at), row.source?.notes, row.source?.invoice_number]
      .map((value) => cleanText(value).toLowerCase()).join(' ');
    return needle.split(/\s+/).every((word) => haystack.includes(word));
  }

  function ledgerSortValue(row, key){
    if (key === 'date') return Date.parse(row.at) || 0;
    if (key === 'item') return cleanText(row.title).toLocaleLowerCase();
    if (key === 'category') return cleanText(row.categoryLabel).toLocaleLowerCase();
    if (key === 'status') return cleanText(row.status).toLocaleLowerCase();
    if (key === 'amount') return row.type === 'record' ? row.amount : row.signed;
    if (key === 'size') return Math.abs(row.type === 'record' ? row.amount : row.signed);
    if (key === 'balance') return row.balance;
    return null;
  }

  function compareLedgerRows(left, right){
    const { key, direction } = state.ledgerSort;
    const leftValue = ledgerSortValue(left, key);
    const rightValue = ledgerSortValue(right, key);
    const leftMissing = leftValue == null || leftValue === '';
    const rightMissing = rightValue == null || rightValue === '';
    if (leftMissing !== rightMissing) return leftMissing ? 1 : -1;
    let comparison = 0;
    if (!leftMissing) comparison = typeof leftValue === 'number' && typeof rightValue === 'number'
      ? leftValue - rightValue
      : String(leftValue).localeCompare(String(rightValue), undefined, { numeric:true, sensitivity:'base' });
    if (comparison) return direction === 'asc' ? comparison : -comparison;
    return (Date.parse(right.at) || 0) - (Date.parse(left.at) || 0)
      || (Date.parse(right.createdAt) || 0) - (Date.parse(left.createdAt) || 0)
      || left.key.localeCompare(right.key);
  }

  function visibleLedgerRows(){
    return ledgerEntries().filter((row) => entryMatchesFilter(row) && entryMatchesSearch(row)).sort(compareLedgerRows);
  }

  function findEntry(key){
    return ledgerEntries().find((row) => row.key === key) || null;
  }

  // ---- Shell --------------------------------------------------------------------------------------------------
  // One click, key, input, change and drop listener on the tab's root, bound once. Every region is markup patched in
  // place (PlatformUI.patchChildren, docs/architecture/incremental-refresh.md), so a refresh never rebinds anything
  // and leaves focus, scroll and the search box alone.

  function rootNode(){
    if (!state.panelRoot) return null;
    let root = state.panelRoot.matches?.('[data-mnc-root]') ? state.panelRoot : state.panelRoot.querySelector('[data-mnc-root]');
    if (!root) {
      state.panelRoot.innerHTML = panelHtml();
      root = state.panelRoot.querySelector('[data-mnc-root]');
    }
    if (!root.querySelector('[data-mnc-shell]')) root.insertAdjacentHTML('afterbegin', '<div class="mnc-shell" data-mnc-shell></div>');
    if (!root.querySelector('[data-mnc-modal-layer]')) root.insertAdjacentHTML('beforeend', '<div data-mnc-modal-layer></div>');
    bindRoot(root);
    return root;
  }

  function paint(node, html){
    if (!node || node.mncHtml === html) return;
    const patch = rootWindow.PlatformUI?.patchChildren;
    if (patch && node.mncHtml !== undefined) patch(node, html, { key:(child) => child.dataset?.mncKey || null });
    else node.innerHTML = html;
    node.mncHtml = html;
  }

  function dayLabel(value){
    const text = cleanText(value);
    if (!text) return '';
    const dateOnly = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
    const date = dateOnly && text.length <= 10 ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])) : new Date(text);
    if (Number.isNaN(date.getTime())) return text;
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString(undefined, sameYear ? { month:'short', day:'numeric' } : { month:'short', day:'numeric', year:'numeric' });
  }

  // Whole dollars, for figures read at a glance (the dialogs show cents).
  function moneyRound(value){
    return money(Math.round(cents(value) / 100) * 100);
  }

  function hoursText(seconds){
    const hours = Math.max(0, Number(seconds) || 0) / 3600;
    return `${hours >= 100 ? Math.round(hours) : Math.round(hours * 10) / 10} h`;
  }

  function percent(part, whole){
    return whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0;
  }

  // The payment schedule as one indicator in the header: a bar with a segment per payment (as wide as its share
  // of the schedule, filled as far as it is paid) and the next amount due. The list is a dialog of its own.
  function scheduleStats(){
    const items = obligations().filter((item) => cleanText(item.status) !== 'void');
    const today = todayKey();
    const remaining = (item) => Math.max(0, cents(item.amount_cents) - cents(item.allocated_cents));
    const open = items.filter((item) => remaining(item) > 0)
      .sort((left, right) => (cleanText(left.due_at) || '9999').localeCompare(cleanText(right.due_at) || '9999'));
    const late = (item) => cleanText(item.status) === 'overdue' || (!!cleanText(item.due_at) && cleanText(item.due_at).slice(0, 10) < today);
    return {
      items,
      total:items.reduce((sum, item) => sum + Math.max(0, cents(item.amount_cents)), 0),
      paid:items.reduce((sum, item) => sum + Math.min(Math.max(0, cents(item.amount_cents)), Math.max(0, cents(item.allocated_cents))), 0),
      paidCount:items.length - open.length,
      next:open[0] || null,
      nextRemaining:open[0] ? remaining(open[0]) : 0,
      late:open.some(late),
      lateItem:late
    };
  }

  function scheduleChipHtml(){
    const stats = scheduleStats();
    const autopayOn = state.autopay && cleanText(state.autopay.status) !== 'paused';
    if (!stats.items.length) return '';
    const floor = stats.total * 0.06;
    const segments = stats.items.map((item) => {
      const amount = Math.max(0, cents(item.amount_cents));
      const share = percent(Math.min(amount, cents(item.allocated_cents)), amount);
      const tone = share >= 100 ? 'paid' : stats.lateItem(item) ? 'late' : '';
      return `<i class="${tone}" style="flex:${Math.max(amount, floor, 1)} 1 0"><b style="width:${share.toFixed(1)}%"></b></i>`;
    }).join('');
    const next = stats.next;
    const copy = next
      ? `<strong>${escapeHtml(money(stats.nextRemaining))}</strong><small>${escapeHtml(stats.late ? 'Overdue' : next.due_at ? dayLabel(next.due_at) : cleanText(next.label, 'Next'))}</small>`
      : `<strong><i class="fas fa-circle-check" aria-hidden="true"></i>${escapeHtml('Paid')}</strong>`;
    const tip = [`${stats.paidCount} of ${stats.items.length} paid`, `${money(stats.paid)} of ${money(stats.total)}`, next ? `Next: ${cleanText(next.label, 'Payment')}${next.due_at ? `, ${shortDate(next.due_at)}` : ''}` : '', autopayOn ? 'Autopay on' : ''].filter(Boolean).join(' · ');
    return `<button type="button" class="mnc-sched${stats.late ? ' late' : ''}${next ? '' : ' done'}" data-mnc-key="sched" data-mnc-act="schedule" aria-label="${escapeHtml(`${term('payment_schedule')}: ${tip}`)}" data-fm-tooltip="${escapeHtml(tip)}">
      <span class="mnc-sched-bar" aria-hidden="true">${segments}</span>
      <span class="mnc-sched-copy">${copy}</span>
      ${autopayOn ? '<i class="fas fa-arrows-rotate mnc-sched-auto" aria-hidden="true"></i>' : ''}
    </button>`;
  }

  function headHtml(){
    const manage = canManageMoney();
    const setupPending = manage && paymentsSetupPending();
    return `<div class="mnc-title" data-mnc-key="title"><i class="fas fa-dollar-sign" aria-hidden="true"></i><strong>${escapeHtml(term('workspace'))}</strong></div>
      ${scheduleChipHtml()}
      <div class="mnc-tools" data-mnc-key="tools">
        ${manage ? `<button type="button" class="mnc-btn primary${setupPending ? ' mnc-has-setup' : ''}" data-mnc-act="take_payment" ${busyAttr()} aria-label="${escapeHtml(term('take_collected_payment'))}" data-fm-tooltip="${escapeHtml(setupPending ? setUpPaymentsText() : 'Charge a card or bank account now')}"><i class="fas fa-credit-card"></i><span>${escapeHtml(term('take_collected_payment'))}</span>${setupPending ? paymentsSetupPillHtml() : ''}</button>
          <button type="button" class="mnc-btn" data-mnc-act="add_menu" aria-haspopup="dialog" aria-label="${escapeHtml('New')}" data-fm-tooltip="${escapeHtml('Record a payment, an expense, receipts or an invoice')}"><i class="fas fa-plus"></i><span>${escapeHtml('New')}</span></button>
          <input type="file" data-mnc-receipt-input multiple accept="image/*,.pdf,.doc,.docx,.dot,.odt,.rtf,.pages,.xls,.xlsx,.csv,.tsv,.iif,.ppt,.pptx,.txt,.md,.json,.xml,.html,.htm,.eml,.mht,.tif,.tiff,.avif,.bmp,.heic,.heif" hidden>` : ''}
        <button type="button" class="mnc-btn icon" data-mnc-act="reports" aria-label="${escapeHtml(term('reports'))}" data-fm-tooltip="${escapeHtml(term('reports'))}"><i class="fas fa-chart-column"></i></button>
        ${manage ? `<button type="button" class="mnc-btn icon" data-mnc-act="settings" aria-label="${escapeHtml('Settings')}" data-fm-tooltip="${escapeHtml('Settings')}"><i class="fas fa-gear"></i></button>` : ''}
      </div>`;
  }

  // ---- Profit: revenue, each kind of cost and what is left, one bar each ----------------------------------------
  // Solid is what has happened (collected, spent or earned), the pale part what is still expected.

  const COMMISSION_KINDS = ['commission'];
  const LABOR_KINDS = ['hourly', 'salary', 'piece_rate'];
  function payrollGroup(entry){
    const kind = cleanText(entry?.kind), subgroup = cleanText(entry?.subgroup);
    if (COMMISSION_KINDS.includes(kind) || subgroup === 'commission') return 'commission';
    if (LABOR_KINDS.includes(kind) || LABOR_KINDS.includes(subgroup)) return 'labor';
    return 'other';
  }

  function payoutTotals(entries){
    const totals = { earned:0, paid:0, due:0, projected:0, nextDue:'' };
    entries.forEach((entry) => {
      const amount = cents(entry.amount_cents);
      if (cleanText(entry.state) === 'projected') { totals.projected += amount; return; }
      totals.earned += amount;
      totals.paid += cents(entry.applied_cents);
      const left = cents(entry.remaining_cents ?? amount - cents(entry.applied_cents));
      if (left > 0) {
        totals.due += left;
        const at = cleanText(entry.eligible_at).slice(0, 10);
        if (at && (!totals.nextDue || at < totals.nextDue)) totals.nextDue = at;
      }
    });
    return totals;
  }

  function shiftSeconds(shift){
    const worked = Number(shift?.worked_seconds);
    if (Number.isFinite(worked) && worked > 0) return worked;
    if (cleanText(shift?.status) !== 'active') return 0;
    const started = Date.parse(cleanText(shift?.clocked_in_at));
    return Number.isFinite(started) ? Math.max(0, (Date.now() - started) / 1000 - Math.max(0, Number(shift?.break_seconds) || 0)) : 0;
  }

  function laborModel(){
    const labor = state.labor;
    if (!labor?.loaded || !labor.available) return null;
    const entries = (labor.entries || []).filter((entry) => cleanText(entry.state) !== 'void');
    const shifts = (labor.shifts || []).filter((shift) => cleanText(shift.approval_status) !== 'rejected');
    return {
      entries,
      shifts,
      payroll:labor.payroll,
      time:labor.time,
      all:payoutTotals(entries),
      labor:payoutTotals(entries.filter((entry) => payrollGroup(entry) === 'labor')),
      commission:payoutTotals(entries.filter((entry) => payrollGroup(entry) === 'commission')),
      seconds:shifts.reduce((sum, shift) => sum + shiftSeconds(shift), 0),
      onClock:shifts.filter((shift) => cleanText(shift.status) === 'active').length,
      people:new Set([...shifts.map((shift) => cleanText(shift.user_id)), ...entries.map((entry) => cleanText(entry.payee?.id))].filter(Boolean)).size
    };
  }

  function profitModel(){
    const summary = state.summary || {};
    const collected = cents(summary.total_collected_cents);
    // Nothing scheduled yet: what was collected is the revenue known so far.
    const revenue = Math.max(cents(summary.projected_revenue_cents ?? summary.project_total_cents), collected);
    const byResource = expenseData().by_resource || {};
    const rows = { material:{ forecast:0, actual:0 }, labor:{ forecast:0, actual:0 }, commission:{ forecast:0, actual:0 }, other:{ forecast:0, actual:0 } };
    const bucket = (type) => rows[type] ? type : 'other';
    ['material', 'labor', 'equipment', 'commission', 'other', 'shared'].forEach((type) => {
      const totals = byResource[type] || {};
      rows[bucket(type)].forecast += Math.max(0, cents(totals.current_cents));
      rows[bucket(type)].actual += Math.max(0, cents(totals.actual_cents));
    });
    payables().filter((payable) => cleanText(payable.status) !== 'void' && !(payable.expense_target_keys || []).length).forEach((payable) => {
      const kind = cleanText(payable.kind).toLowerCase();
      const row = rows[['labor', 'crew', 'payroll'].includes(kind) ? 'labor' : kind === 'material_order' ? 'material' : kind === 'commission' ? 'commission' : 'other'];
      row.forecast += Math.abs(cents(payable.amount_cents));
      row.actual += Math.max(0, cents(payable.paid_cents));
    });
    // The cost forecast is the server's; what the rows do not explain is Other, so the rows add up to it.
    const forecast = cents(summary.forecast_expenses_cents ?? summary.projected_expenses_cents);
    const listed = Object.values(rows).reduce((sum, row) => sum + row.forecast, 0);
    if (forecast > listed) rows.other.forecast += forecast - listed;
    Object.values(rows).forEach((row) => { row.forecast = Math.max(row.forecast, row.actual); });
    // Commissions payroll has projected but not yet earned are not in the cost forecast: they are here.
    const labor = laborModel();
    const projectedCommission = labor ? labor.commission.projected : 0;
    rows.commission.forecast += projectedCommission;
    const costs = Object.values(rows).reduce((sum, row) => sum + row.forecast, 0);
    const spent = cents(summary.expenses_to_date_cents ?? summary.actual_expenses_cents);
    const profit = revenue - costs;
    return {
      revenue, collected, rows, costs, spent, profit, projectedCommission, labor,
      margin:revenue > 0 ? Math.round((profit / revenue) * 100) : null,
      toDate:cents(summary.profit_to_date_cents ?? collected - spent)
    };
  }

  function plRowHtml({ key, act, icon, label, amount, solid, scale, tone = '', note = '', tip = '', sign = '−' }){
    const forecastWidth = percent(amount, scale);
    const solidWidth = Math.min(forecastWidth, percent(solid, scale));
    return `<button type="button" class="mnc-pl-row ${tone}" data-mnc-key="pl-${key}" data-mnc-act="${act}" data-fm-tooltip="${escapeHtml(tip)}" aria-label="${escapeHtml(`${label}: ${money(amount)}. ${tip}`)}">
      <span class="mnc-pl-label"><i class="fas ${icon}" aria-hidden="true"></i><span>${escapeHtml(label)}</span>${note ? `<small>${escapeHtml(note)}</small>` : ''}</span>
      <span class="mnc-pl-amt">${amount ? `${sign}${escapeHtml(money(amount))}` : '—'}</span>
      <span class="mnc-pl-bar" aria-hidden="true"><i style="width:${forecastWidth.toFixed(1)}%"></i><b style="width:${solidWidth.toFixed(1)}%"></b></span>
    </button>`;
  }

  function profitCardHtml(){
    const model = profitModel();
    const scale = Math.max(model.revenue, model.costs, 1);
    const { rows, labor } = model;
    const costRow = (key, icon, label, act, extra = {}) => {
      const row = rows[key];
      return plRowHtml({ key, act, icon, label, amount:row.forecast, solid:row.actual, scale, tip:`${money(row.actual)} so far of ${money(row.forecast)} expected`, ...extra });
    };
    const laborNote = labor?.time && labor.seconds > 0 ? hoursText(labor.seconds) : '';
    const commissionTip = model.projectedCommission ? `${money(rows.commission.actual)} earned · ${money(model.projectedCommission)} projected by payroll` : `${money(rows.commission.actual)} earned`;
    const bad = model.profit < 0;
    return `<section class="mnc-card mnc-pl" data-mnc-key="profit" aria-label="${escapeHtml(term('forecast_profit'))}">
      <div class="mnc-pl-head" data-fm-tooltip="${escapeHtml(`Revenue minus every cost expected. ${money(model.toDate)} so far: collected minus spent.`)}" tabindex="0">
        <span class="mnc-eyebrow">${escapeHtml(term('forecast_profit'))}</span>
        <div class="mnc-pl-big${bad ? ' bad' : ''}"><strong>${escapeHtml(money(model.profit))}</strong>${model.margin == null ? '' : `<em>${model.margin}%</em>`}</div>
        <small>${escapeHtml(`${money(model.toDate)} so far`)}</small>
      </div>
      <div class="mnc-pl-rows">
        ${plRowHtml({ key:'revenue', act:'schedule', icon:'fa-arrow-down', label:term('revenue'), amount:model.revenue, solid:model.collected, scale, tone:'in', sign:'', note:model.revenue ? `${Math.round(percent(model.collected, model.revenue))}%` : '', tip:`${money(model.collected)} ${term('collected').toLowerCase()} of ${money(model.revenue)}` })}
        ${costRow('material', 'fa-boxes-stacked', builtInCategoryLabel('material_order'), 'expense_lists')}
        ${costRow('labor', 'fa-helmet-safety', builtInCategoryLabel('labor'), labor ? 'labor' : 'expense_lists', { note:laborNote })}
        ${rows.commission.forecast ? costRow('commission', 'fa-handshake', builtInCategoryLabel('commission'), labor ? 'labor' : 'expense_lists', { tip:commissionTip }) : ''}
        ${rows.other.forecast ? costRow('other', 'fa-ellipsis', builtInCategoryLabel('other'), 'expense_lists') : ''}
      </div>
    </section>`;
  }

  // ---- Labor: time on the clock for this project and what payroll owes for it (read only) ------------------------

  function laborCardHtml(){
    const labor = state.labor;
    if (labor?.loaded && !labor.available) return '';
    const model = laborModel();
    const kpi = (value, label, tip = '') => `<span class="mnc-kpi"${tip ? ` data-fm-tooltip="${escapeHtml(tip)}"` : ''}><strong>${escapeHtml(value)}</strong><small>${escapeHtml(label)}</small></span>`;
    if (!model) {
      return `<div class="mnc-card mnc-labor is-loading" data-mnc-key="labor" aria-busy="true"><div class="mnc-card-head"><span><i class="fas fa-helmet-safety" aria-hidden="true"></i>${escapeHtml('Labor')}</span></div><span class="mnc-kpis">${kpi('…', 'Time')}${kpi('…', 'Earned')}${kpi('…', 'Due')}</span></div>`;
    }
    const all = model.all;
    const total = all.paid + all.due + all.projected;
    const segment = (value, tone) => value > 0 ? `<i class="${tone}" style="flex:${value} 1 0"></i>` : '';
    return `<button type="button" class="mnc-card mnc-labor" data-mnc-key="labor" data-mnc-act="labor" aria-label="${escapeHtml('Labor and payouts')}">
      <span class="mnc-card-head"><span><i class="fas fa-helmet-safety" aria-hidden="true"></i>${escapeHtml('Labor')}${model.onClock ? `<em class="mnc-live" data-fm-tooltip="${escapeHtml(`${model.onClock} on the clock now`)}">${model.onClock}</em>` : ''}</span><i class="fas fa-chevron-right" aria-hidden="true"></i></span>
      <span class="mnc-kpis">
        ${kpi(model.time ? hoursText(model.seconds) : '—', 'Time', model.time ? `${model.shifts.length} shift${model.shifts.length === 1 ? '' : 's'}` : 'Timesheets are not available to you')}
        ${kpi(model.payroll ? moneyRound(all.earned) : '—', 'Earned', 'Earned on this project: hourly, piece rate and commissions')}
        ${kpi(model.payroll ? moneyRound(all.due) : '—', all.nextDue ? `Due ${dayLabel(all.nextDue)}` : 'Due', 'Earned, not paid yet. Payroll pays it in its next run.')}
      </span>
      ${total > 0 ? `<span class="mnc-payout" aria-hidden="true">${segment(all.paid, 'paid')}${segment(all.due, 'due')}${segment(all.projected, 'projected')}</span>` : ''}
    </button>`;
  }

  // ---- Receipts: how many are waiting, and one tap into the review ----------------------------------------------

  function reviewOrder(){
    const newest = receipts().slice().sort((left, right) => (Date.parse(cleanText(right.uploaded_at, right.created_at)) || 0) - (Date.parse(cleanText(left.uploaded_at, left.created_at)) || 0));
    return [...newest.filter((receipt) => !receiptApplied(receipt)), ...newest.filter(receiptApplied)].map((receipt) => cleanText(receipt.id));
  }

  function receiptsCardHtml(){
    const manage = canManageMoney();
    const list = receipts();
    const todo = list.filter((receipt) => !receiptApplied(receipt));
    const shown = reviewOrder().slice(0, 4).map((id) => list.find((receipt) => cleanText(receipt.id) === id)).filter(Boolean);
    const upload = manage ? `<button type="button" class="mnc-btn small icon" data-mnc-act="upload" ${busyAttr()} aria-label="${escapeHtml(`Upload ${term('receipts').toLowerCase()}`)}" data-fm-tooltip="${escapeHtml(`Upload ${term('receipts').toLowerCase()}`)}"><i class="fas fa-arrow-up-from-bracket"></i></button>` : '';
    const head = `<div class="mnc-card-head"><span><i class="fas fa-receipt" aria-hidden="true"></i>${escapeHtml(term('receipts'))}</span>${upload}</div>`;
    if (!list.length) {
      return `<section class="mnc-card mnc-rcpt" data-mnc-key="receipts" ${manage ? 'data-mnc-drop' : ''}>${head}
        ${manage ? `<button type="button" class="mnc-rcpt-empty" data-mnc-act="upload" ${busyAttr()}><i class="fas fa-cloud-arrow-up" aria-hidden="true"></i><span>${escapeHtml('Drop or upload')}</span></button>` : `<div class="mnc-rcpt-empty"><span>${escapeHtml(`No ${term('receipts').toLowerCase()}`)}</span></div>`}
      </section>`;
    }
    const thumbs = shown.map((receipt) => {
      const image = receiptImageUrl(receipt);
      return `<span class="mnc-rcpt-thumb${receiptApplied(receipt) ? '' : ' todo'}">${image ? `<img loading="lazy" src="${escapeHtml(image)}" alt="">` : '<i class="fas fa-file-lines" aria-hidden="true"></i>'}</span>`;
    }).join('');
    const total = list.reduce((sum, receipt) => sum + receiptTotal(receipt), 0);
    return `<section class="mnc-card mnc-rcpt" data-mnc-key="receipts" ${manage ? 'data-mnc-drop' : ''}>${head}
      <button type="button" class="mnc-rcpt-go${todo.length ? ' todo' : ''}" data-mnc-act="review" aria-label="${escapeHtml(todo.length ? `Review ${todo.length} ${term('receipts').toLowerCase()}` : `Open ${term('receipts').toLowerCase()}`)}">
        <span class="mnc-rcpt-stack" aria-hidden="true">${thumbs}</span>
        <span class="mnc-rcpt-copy"><strong>${escapeHtml(todo.length ? `${todo.length} to review` : 'All reviewed')}</strong><small>${escapeHtml(`${list.length} · ${moneyRound(total)}`)}</small></span>
        <span class="mnc-rcpt-cta">${escapeHtml(todo.length ? 'Review' : 'Open')}<i class="fas fa-arrow-right" aria-hidden="true"></i></span>
      </button>
    </section>`;
  }

  function railHtml(){
    return `${profitCardHtml()}<div class="mnc-rail-pair" data-mnc-key="pair">${laborCardHtml()}${receiptsCardHtml()}</div>`;
  }

  // ---- Ledger: one line per entry, grouped by month, filtered by a row of chips ---------------------------------

  const LEDGER_SORTS = { newest:{ key:'date', direction:'desc' }, oldest:{ key:'date', direction:'asc' }, largest:{ key:'size', direction:'desc' } };
  function ledgerSortName(){
    return Object.keys(LEDGER_SORTS).find((name) => LEDGER_SORTS[name].key === state.ledgerSort.key && LEDGER_SORTS[name].direction === state.ledgerSort.direction) || 'newest';
  }

  function ledgerBarHtml(){
    const entries = ledgerEntries();
    const todo = receipts().filter((receipt) => !receiptApplied(receipt)).length;
    const filter = state.ledgerFilter;
    const chip = (value, label, badge = '') => `<button type="button" class="mnc-chip${filter === value || (value === 'out' && filter.startsWith('cat:')) ? ' on' : ''}" data-mnc-key="chip-${value}" data-mnc-filter="${value}" aria-pressed="${filter === value}">${escapeHtml(label)}${badge}</button>`;
    const categoriesInUse = new Set(entries.flatMap((row) => row.kind === 'expense' ? [row.category] : row.kind === 'receipt' ? (row.categories || []) : []));
    const categories = moneyCategories().filter((category) => categoriesInUse.has(category.id));
    categoriesInUse.forEach((id) => { if (!categories.some((category) => category.id === id)) categories.push({ id, label:categoryLabel(id) }); });
    const showCategories = (filter === 'out' || filter.startsWith('cat:')) && categories.length > 1;
    const option = (value, label, selected) => `<option value="${escapeHtml(value)}"${selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    return `<div class="mnc-chips" data-mnc-key="chips" role="group" aria-label="${escapeHtml('Show')}">
        ${chip('all', 'All')}${chip('in', term('payments'))}${chip('out', term('expenses'))}${chip('invoices', term('invoices'))}${chip('receipts', term('receipts'), todo ? `<em>${todo}</em>` : '')}${entries.some((row) => row.recurring) || filter === 'recurring' ? chip('recurring', term('recurring')) : ''}
      </div>
      ${showCategories ? `<select class="mnc-mini-select" data-mnc-key="cats" data-mnc-category aria-label="${escapeHtml('Category')}">${option('out', 'Every category', filter === 'out')}${categories.map((category) => option(`cat:${category.id}`, category.label, filter === `cat:${category.id}`)).join('')}</select>` : ''}
      <label class="mnc-search${cleanText(state.ledgerSearch) ? ' has-value' : ''}" data-mnc-key="search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-mnc-search value="${escapeHtml(state.ledgerSearch)}" placeholder="${escapeHtml('Search')}" aria-label="${escapeHtml(`Search ${term('ledger').toLowerCase()}`)}"></label>
      <select class="mnc-mini-select mnc-sort" data-mnc-key="sort" data-mnc-sort aria-label="${escapeHtml('Order')}">${option('newest', 'Newest', ledgerSortName() === 'newest')}${option('oldest', 'Oldest', ledgerSortName() === 'oldest')}${option('largest', 'Largest', ledgerSortName() === 'largest')}</select>`;
  }

  // Only what needs someone shows as a word on the line; paid, settled and applied say nothing.
  function attentionLabel(row){
    const status = cleanText(row.status).toLowerCase();
    if (row.kind === 'receipt') return receiptApplied(row.source) ? '' : 'To review';
    // An open bill says so only once it is past due.
    if (row.kind === 'expense' && ['open', 'scheduled', 'pending'].includes(status)) return (Date.parse(row.at) || Infinity) < Date.now() - 86400000 ? 'Unpaid' : '';
    if (['settled', 'paid', 'applied', 'cleared', 'completed', 'succeeded', 'active'].includes(status)) return '';
    if (row.kind === 'invoice' && ['issued', 'sent'].includes(status)) return '';
    return titleText(status);
  }

  function ledgerRowHtml(row){
    const receipt = row.receipts?.[0];
    const image = receipt ? receiptImageUrl(receipt) : '';
    const tone = row.type === 'in' ? 'in' : row.kind === 'expense' ? 'out' : 'doc';
    const icon = receipt
      ? `<button type="button" class="mnc-ico pic" data-mnc-open-receipt="${escapeHtml(receipt.id)}" aria-label="${escapeHtml(`Open ${receiptTitle(receipt)}`)}">${image ? `<img loading="lazy" src="${escapeHtml(image)}" alt="">` : '<i class="fas fa-receipt" aria-hidden="true"></i>'}</button>`
      : `<span class="mnc-ico ${tone}" aria-hidden="true"><i class="fas ${row.icon}"></i></span>`;
    const flag = attentionLabel(row);
    const amount = row.type === 'record'
      ? `<span class="mnc-amt doc">${row.amount ? escapeHtml(money(row.amount)) : '—'}</span>`
      : `<span class="mnc-amt ${row.signed < 0 ? 'out' : 'in'}">${row.signed < 0 ? '−' : '+'}${escapeHtml(money(Math.abs(row.signed)))}</span>`;
    const detail = [row.categoryLabel, row.detail].filter(Boolean).join(' · ');
    return `<div class="mnc-row${flag ? ' has-flag' : ''}" role="button" tabindex="0" data-mnc-key="${escapeHtml(row.key)}" data-mnc-entry="${escapeHtml(row.key)}">
      ${icon}
      <span class="mnc-row-main"><strong>${row.recurring ? `<i class="fas fa-repeat" aria-label="${escapeHtml(term('recurring'))}"></i>` : ''}${escapeHtml(row.title)}</strong><small>${escapeHtml(detail)}</small></span>
      ${flag ? `<span class="mnc-flag ${escapeHtml(statusClass(row.kind === 'receipt' ? 'needs_review' : flag === 'Unpaid' ? 'overdue' : row.status))}">${escapeHtml(flag)}</span>` : ''}
      <span class="mnc-row-date">${escapeHtml(dayLabel(row.at) || '—')}</span>
      ${amount}
    </div>`;
  }

  function ledgerBodyHtml(){
    const rows = visibleLedgerRows();
    if (!rows.length) {
      const anything = ledgerEntries().length > 0;
      return `<div class="mnc-empty" data-mnc-key="empty"><i class="fas ${anything ? 'fa-magnifying-glass' : 'fa-book-open'}" aria-hidden="true"></i>${escapeHtml(anything ? 'Nothing matches.' : 'No entries yet.')}</div>`;
    }
    if (state.ledgerSort.key !== 'date') return rows.map(ledgerRowHtml).join('');
    // By date, a month heads its entries with what came in and went out in it.
    const months = new Map();
    rows.forEach((row) => {
      const date = new Date(Date.parse(row.at) || 0);
      const key = Date.parse(row.at) ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}` : 'undated';
      if (!months.has(key)) months.set(key, { key, date, rows:[] });
      months.get(key).rows.push(row);
    });
    return [...months.values()].map((month) => {
      const inbound = month.rows.filter((row) => row.type === 'in' && row.signed > 0).reduce((sum, row) => sum + row.signed, 0);
      const outbound = month.rows.filter((row) => row.type !== 'record' && row.signed < 0).reduce((sum, row) => sum - row.signed, 0);
      const label = month.key === 'undated' ? 'No date' : month.date.toLocaleDateString(undefined, { month:'long', year:'numeric' });
      return `<div class="mnc-month" data-mnc-key="month-${month.key}"><span>${escapeHtml(label)}</span><span>${inbound ? `<b class="in">+${escapeHtml(money(inbound))}</b>` : ''}${outbound ? `<b>−${escapeHtml(money(outbound))}</b>` : ''}</span></div>${month.rows.map(ledgerRowHtml).join('')}`;
    }).join('');
  }

  function renderMain(){
    const root = rootNode();
    if (!root) return;
    const shell = root.querySelector('[data-mnc-shell]');
    if (state.loading && !state.summary) {
      shell.innerHTML = `<div class="mnc-state"><i class="fas fa-circle-notch fa-spin"></i><span>${escapeHtml(loadingText())}</span></div>`;
      return;
    }
    if (state.error && !state.summary) {
      shell.innerHTML = `<div class="mnc-state"><i class="fas fa-triangle-exclamation"></i><span>${escapeHtml(state.error)}</span></div>`;
      return;
    }
    if (!shell.querySelector('[data-mnc-region="head"]')) {
      shell.innerHTML = `<header class="mnc-head" data-mnc-region="head"></header>
        <div class="mnc-body">
          <aside class="mnc-rail" data-mnc-region="rail"></aside>
          <section class="mnc-ledger" aria-label="${escapeHtml(term('ledger'))}"><div class="mnc-ledger-bar" data-mnc-region="bar"></div><div class="mnc-ledger-body" data-mnc-ledger-body></div></section>
        </div>`;
    }
    paint(shell.querySelector('[data-mnc-region="head"]'), headHtml());
    paint(shell.querySelector('[data-mnc-region="rail"]'), railHtml());
    paint(shell.querySelector('[data-mnc-region="bar"]'), ledgerBarHtml());
    renderLedgerBody();
  }

  function renderLedgerBody(){
    paint(rootNode()?.querySelector('[data-mnc-ledger-body]'), ledgerBodyHtml());
  }

  function setLedgerFilter(filter, options = {}){
    state.ledgerFilter = filter;
    if (options.route !== false && !rootWindow.Portal?.navigation?.applying) {
      rootWindow.Portal?.navigation?.replace?.({ moneyView:viewForFilter(filter) }, { source:'project-money-c-filter', ownedKeys:['moneyView'] });
    }
    renderMain();
  }

  // The route's moneyView names what the ledger shows. Older views (Overview, the Expense lists, Recurring and
  // Receipts tabs, the phone's Ledger and Payments tabs) land on the ledger with the matching filter.
  function filterForView(view){
    return ({ payments:'in', expenses:'out', invoices:'invoices', new_invoice:'invoices', receipts:'receipts', recurring:'recurring' })[cleanText(view)] || 'all';
  }

  function viewForFilter(filter){
    if (filter === 'in') return 'payments';
    if (filter === 'out' || filter.startsWith('cat:')) return 'expenses';
    if (['invoices', 'receipts', 'recurring'].includes(filter)) return filter;
    return 'overview';
  }

  function syncBusy(){
    const root = rootNode();
    root?.querySelectorAll('[data-mnc-busy]').forEach((button) => { button.disabled = moneyMutationBusy(); });
    syncInvoiceButtons();
  }

  function takePayment(event){
    if (!canManageMoney() || moneyMutationBusy()) return;
    if (event?.target?.closest?.('[data-mnc-payments-setup]') && canSetUpPayments()) { startPaymentSetup(); return; }
    openModal({ type:'take_payment' });
  }
  function openModalFromButton(button){
    const type = cleanText(button.dataset.mncOpenModal);
    if (type === 'autopay') { state.autopayError = ''; }
    openModal({ type });
  }
  function chooseReceipts(){
    if (canManageMoney() && !moneyMutationBusy() && !state.receiptUploadInFlight) rootNode()?.querySelector('[data-mnc-receipt-input]')?.click();
  }

  function openEntry(key){
    if (key.startsWith('receipt:')) openReceiptViewer(key.slice(8));
    else openModal({ type:'item', key });
  }

  // Whole-tab review of receipts: those not applied first, newest first, then the applied ones.
  function openReviewQueue(){
    const order = reviewOrder();
    if (!order.length) { chooseReceipts(); return; }
    openReceiptViewer(order[0], { order });
  }

  function runAct(act, element, event){
    if (act === 'take_payment') return takePayment(event);
    if (act === 'upload') return chooseReceipts();
    if (act === 'review') return openReviewQueue();
    if (act === 'autopay') state.autopayError = '';
    if (['add_menu', 'reports', 'settings', 'expense_lists', 'schedule', 'labor', 'autopay', 'add_payment', 'add_expense', 'invoice'].includes(act)) {
      if (state.modal && ['schedule', 'add_menu'].includes(state.modal.type) && act !== state.modal.type) closeModal();
      openModal({ type:act });
    }
  }

  function bindRoot(root){
    if (root.mncBound) return;
    root.mncBound = true;
    root.addEventListener('click', (event) => {
      const target = event.target.closest?.('[data-mnc-act],[data-mnc-filter],[data-mnc-open-receipt],[data-mnc-entry]');
      if (!target || !root.contains(target)) return;
      if (target.dataset.mncAct) { runAct(cleanText(target.dataset.mncAct), target, event); return; }
      // The dialogs bind their own controls (bindModal); here only the tab's surface.
      if (!target.closest('[data-mnc-shell]')) return;
      if (target.dataset.mncFilter) { setLedgerFilter(cleanText(target.dataset.mncFilter) || 'all'); return; }
      if (target.dataset.mncOpenReceipt) { event.stopPropagation(); openReceiptViewer(target.dataset.mncOpenReceipt); return; }
      if (target.dataset.mncEntry) openEntry(cleanText(target.dataset.mncEntry));
    });
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const row = event.target.closest?.('[data-mnc-shell] .mnc-row[data-mnc-entry]');
      if (!row || event.target !== row) return;
      event.preventDefault();
      openEntry(cleanText(row.dataset.mncEntry));
    });
    root.addEventListener('input', (event) => {
      if (!event.target.matches?.('[data-mnc-search]')) return;
      state.ledgerSearch = event.target.value;
      renderLedgerBody();
    });
    root.addEventListener('change', (event) => {
      const target = event.target;
      if (target.matches?.('[data-mnc-category]')) setLedgerFilter(cleanText(target.value) || 'out');
      else if (target.matches?.('[data-mnc-sort]')) { state.ledgerSort = { ...(LEDGER_SORTS[cleanText(target.value)] || LEDGER_SORTS.newest) }; renderMain(); }
      else if (target.matches?.('[data-mnc-schedule-pick]')) { state.activeScheduleId = cleanText(target.value) || 'all'; renderModal({ force:true }); }
      else if (target.matches?.('[data-mnc-receipt-input]')) {
        const files = Array.from(target.files || []);
        target.value = '';
        if (files.length && canManageMoney() && !moneyMutationBusy() && !state.receiptUploadInFlight) void uploadReceipts(files);
      }
    });
    // Receipts dropped on the Receipts card upload like the button.
    const dropZone = (event) => event.target.closest?.('[data-mnc-drop]');
    const carriesFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
    root.addEventListener('dragover', (event) => {
      const zone = dropZone(event);
      if (!zone || !carriesFiles(event)) return;
      event.preventDefault();
      zone.classList.add('is-over');
    });
    root.addEventListener('dragleave', (event) => {
      const zone = dropZone(event);
      if (zone && !zone.contains(event.relatedTarget)) zone.classList.remove('is-over');
    });
    root.addEventListener('drop', (event) => {
      const zone = dropZone(event);
      if (!zone) return;
      event.preventDefault();
      zone.classList.remove('is-over');
      const files = Array.from(event.dataTransfer?.files || []);
      if (files.length && canManageMoney() && !moneyMutationBusy() && !state.receiptUploadInFlight) void uploadReceipts(files);
    });
  }

  function autopaySavedMethods(){
    const methods = state.paymentIntakeConfig?.config?.saved_methods;
    return Array.isArray(methods) ? methods : [];
  }

  function autopayNextDueLabel(){
    const open = obligations().find((item) => {
      const remaining = cents(item.amount_cents) - cents(item.allocated_cents);
      return remaining > 0 && !['void', 'paid'].includes(cleanText(item.status));
    });
    return open ? cleanText(open.label, 'Next payment') : '';
  }

  // ---- Modals -------------------------------------------------------------------------------------------------

  function openModal(modal){
    if (!modal?.type) return;
    // GP-481: recording a payment taken elsewhere is Take a Payment's "Record existing payment"; the old dialog stays
    // for a page without the payment intake.
    if (modal.type === 'add_payment' && rootWindow.FirstMatePaymentIntake?.mount) modal = { type:'take_payment', method:'record' };
    const manageOnly = ['take_payment', 'add_payment', 'add_expense', 'invoice', 'settings', 'autopay'];
    if (manageOnly.includes(modal.type) && !canManageMoney()) return;
    // Generate invoice is the agentic Generate Invoice (GP-390); the dialog stays for a company without the assistant.
    if (modal.type === 'invoice' && !modal.dialog && agenticInvoiceOffered()) { void openAgenticInvoice(); return; }
    // Not ready last time: setup may have moved on since, so ask again.
    if (modal.type === 'take_payment' && state.paymentIntakeConfig?.config?.ready !== true) state.paymentIntakeConfig = null;
    state.modal = modal;
    if (modal.type === 'reports' && state.reports === null) void loadReports();
    if (modal.type === 'labor') void loadLabor({ shifts:true });
    if (modal.type === 'settings') {
      state.modal.draft = moneyCategories().map((category) => ({ ...category }));
      state.modal.receipts = receiptSettings();
      state.modal.recordRequired = { ...recordPaymentRequired() };
    }
    renderModal({ force:true });
  }

  function closeModal(){
    if (state.modal?.type === 'take_payment') {
      state.paymentIntakeHandle?.close?.();
      state.paymentIntakeHandle = null;
      if (rootWindow.Portal?.navigation?.read?.()?.moneyView === 'take_payment') {
        rootWindow.Portal.navigation.replace?.({ moneyView:viewForFilter(state.ledgerFilter) }, { source:'project-money-take-payment-close', ownedKeys:['moneyView'] });
      }
    }
    if (state.modal?.type === 'invoice') clearNewInvoiceRoute();
    state.modal = null;
    renderModal({ force:true });
  }

  // The route's moneyView=new_invoice opened Generate invoice; closed, it is the ledger's view again (GP-531).
  function clearNewInvoiceRoute(){
    if (rootWindow.Portal?.navigation?.read?.()?.moneyView !== 'new_invoice') return;
    rootWindow.Portal.navigation.replace?.({ moneyView:viewForFilter(state.ledgerFilter) }, { source:'project-money-new-invoice-close', ownedKeys:['moneyView'] });
  }

  function modalFrame({ title, icon = '', body, foot = '', size = '', attrs = '' }){
    return `<div data-fm-window-backdrop="off" class="mnc-modal-shade" data-mnc-modal-shade><div class="mnc-modal ${size}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}" ${attrs}>
      <div class="mnc-modal-head"><div>${icon ? `<span class="mnc-thumb" aria-hidden="true"><i class="fas ${icon}"></i></span>` : ''}<strong>${escapeHtml(title)}</strong></div><button type="button" class="mnc-btn small icon" data-mnc-modal-close aria-label="${escapeHtml('Close')}"><i class="fas fa-xmark"></i></button></div>
      <div class="mnc-modal-body">${body}</div>
      ${foot ? `<div class="mnc-modal-foot">${foot}</div>` : ''}
    </div></div>`;
  }

  function modalKey(){
    if (state.receiptBatch) return 'receipt-batch';
    if (state.receiptReview) return `receipt-review:${state.receiptReview.phase}:${cleanText(state.receiptReview.receipt?.id)}`;
    if (!state.modal) return '';
    return `${state.modal.type}:${cleanText(state.modal.key)}:${cleanText(state.modal.action)}`;
  }

  function renderModal(options = {}){
    const root = rootNode();
    const layer = root?.querySelector('[data-mnc-modal-layer]');
    if (!layer) return;
    const key = modalKey();
    const opening = !layer.dataset.modalKey;
    if (!options.force && key && layer.dataset.modalKey === key && FORM_MODALS.has(state.modal?.type) && !state.receiptBatch && !state.receiptReview) {
      syncBusy();
      return;
    }
    // A refresh behind the receipt screen leaves what is being typed alone.
    if (!options.force && key && layer.dataset.modalKey === key && state.receiptReview?.phase === 'ready' && !state.receiptBatch) {
      syncBusy();
      return;
    }
    if (layer.dataset.modalKey === 'take_payment::' && key !== 'take_payment::') {
      state.paymentIntakeHandle?.close?.();
      state.paymentIntakeHandle = null;
    }
    layer.dataset.modalKey = key;
    if (state.invoiceFlow && (state.modal?.type !== 'invoice' || state.receiptBatch || state.receiptReview)) discardInvoiceFlow();
    if (state.receiptBatch) { layer.innerHTML = receiptBatchHtml(); bindModal(layer, opening); return; }
    if (state.receiptReview) { layer.innerHTML = receiptReviewHtml(); bindModal(layer, opening); return; }
    const modal = state.modal;
    if (!modal) { layer.innerHTML = ''; return; }
    const html = {
      take_payment:takePaymentModalHtml,
      add_payment:addPaymentModalHtml,
      add_expense:addExpenseModalHtml,
      invoice:invoiceModalHtml,
      reports:reportsModalHtml,
      add_menu:addMenuModalHtml,
      settings:settingsModalHtml,
      autopay:autopayModalHtml,
      expense_lists:expenseListsModalHtml,
      schedule:scheduleModalHtml,
      labor:laborModalHtml,
      item:itemModalHtml
    }[modal.type];
    if (!html) { state.modal = null; layer.innerHTML = ''; return; }
    const markup = html(modal);
    if (!markup) { state.modal = null; layer.innerHTML = ''; return; }
    layer.innerHTML = markup;
    bindModal(layer, opening);
  }

  function takePaymentModalHtml(){
    return `<div data-fm-window-backdrop="off" class="mnc-modal-shade" data-mnc-modal-shade><div class="mnc-modal mnc-intake-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(term('take_collected_payment'))}"><button type="button" class="mnc-btn small icon" data-mnc-modal-close aria-label="${escapeHtml('Close')}"><i class="fas fa-xmark"></i></button><div data-mnc-payment-intake></div></div></div>`;
  }

  // New: what is recorded by hand. Take a payment is the header's own button (and here on a phone, where the
  // header shows it as an icon only); reports and settings stay in the header.
  function addMenuModalHtml(){
    const manage = canManageMoney();
    if (!manage) return '';
    const busy = moneyMutationBusy();
    const item = (action, icon, label, hint, disabled = false, pill = '') => `<button type="button" class="mnc-add-item" data-mnc-add-action="${action}" ${disabled ? 'disabled' : ''}><i class="fas ${icon}" aria-hidden="true"></i><span><strong>${escapeHtml(label)}${pill}</strong><small>${escapeHtml(hint)}</small></span><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`;
    const setupPending = paymentsSetupPending();
    const body = `<div class="mnc-add-list">
      <div class="mnc-phone-only">${item('take_payment', 'fa-credit-card', term('take_collected_payment'), setupPending ? setUpPaymentsText() : 'Charge a card or bank account now', busy, setupPending ? paymentsSetupPillHtml() : '')}</div>
      ${item('add_payment', 'fa-money-bill-wave', 'Record a Payment', 'Cash, a check or a payment taken elsewhere', busy)}
      ${item('add_expense', 'fa-arrow-up', term('add_expense'), 'A bill, a purchase or a recurring cost', busy)}
      ${item('upload_receipts', 'fa-file-arrow-up', `Upload ${term('receipts').toLowerCase()}`, 'Totals are read for you', busy || state.receiptUploadInFlight)}
      ${item('invoice', 'fa-file-invoice-dollar', term('generate_invoice'), 'Bill scheduled payments or custom items', busy)}
    </div>`;
    return modalFrame({ title:'New', icon:'fa-plus', body, size:'mnc-add-modal' });
  }

  function runAddAction(action){
    closeModal();
    if (action === 'upload_receipts') { chooseReceipts(); return; }
    if (action === 'take_payment' && paymentsSetupPending() && canSetUpPayments()) {
      if (canManageMoney() && !moneyMutationBusy()) startPaymentSetup();
      return;
    }
    openModal({ type:action });
  }

  // The payment schedule's list, from the header's indicator: each payment, how much of it is paid and when it is
  // due, then autopay. A project with more than one schedule (one per signed proposal) chooses which.
  function scheduleModalHtml(){
    const manage = canManageMoney();
    const schedules = state.summary?.schedules || [];
    const rows = filteredObligations().filter((item) => cleanText(item.status) !== 'void');
    const today = todayKey();
    const pick = schedules.length > 1
      ? `<select class="mnc-select" data-mnc-schedule-pick aria-label="${escapeHtml(term('payment_schedule'))}"><option value="all"${state.activeScheduleId === 'all' ? ' selected' : ''}>${escapeHtml('All')}</option>${schedules.map((schedule, index) => `<option value="${escapeHtml(schedule.id)}"${state.activeScheduleId === cleanText(schedule.id) ? ' selected' : ''}>${escapeHtml(schedule.title || `Proposal ${index + 1}`)}</option>`).join('')}</select>`
      : '';
    const list = rows.map((item) => {
      const amount = Math.max(0, cents(item.amount_cents));
      const paid = Math.min(amount, Math.max(0, cents(item.allocated_cents)));
      const share = percent(paid, amount);
      const recurring = cleanText(item.due_rule) === 'recurring' || item.metadata?.recurring === true;
      const late = paid < amount && (cleanText(item.status) === 'overdue' || (!!cleanText(item.due_at) && cleanText(item.due_at).slice(0, 10) < today));
      const tone = paid >= amount && amount > 0 ? 'paid' : late ? 'late' : '';
      const when = paid >= amount && amount > 0 ? 'Paid' : late ? `Overdue · ${dayLabel(item.due_at)}` : item.due_at ? dayLabel(item.due_at) : titleText(cleanText(item.due_rule, 'Not due yet'));
      return `<div class="mnc-srow ${tone}" data-fm-tooltip="${escapeHtml(`${money(paid)} paid${amount > paid ? ` · ${money(amount - paid)} left` : ''}`)}">
        <span class="mnc-ring" style="--p:${share.toFixed(1)}" aria-hidden="true">${tone === 'paid' ? '<i class="fas fa-check"></i>' : ''}</span>
        <div><strong>${recurring ? '<i class="fas fa-repeat" aria-hidden="true"></i>' : ''}${escapeHtml(cleanText(item.label, 'Payment'))}</strong><small>${escapeHtml(when)}</small></div>
        <span class="mnc-amt">${escapeHtml(money(amount))}</span>
      </div>`;
    }).join('');
    const providerReady = !!state.paymentIntakeConfig?.config?.provider;
    const autopay = state.autopay;
    const offerAutopay = manage && providerReady && (autopay || autopaySavedMethods().length);
    const paused = cleanText(autopay?.status) === 'paused';
    const autopayRow = offerAutopay ? `<button type="button" class="mnc-srow mnc-autopay-row" data-mnc-act="autopay">
        <span class="mnc-ring auto" aria-hidden="true"><i class="fas fa-arrows-rotate"></i></span>
        <div><strong>${escapeHtml('Autopay')}</strong><small>${escapeHtml(!autopay ? 'Charge a saved method when payments come due' : cleanText(autopay.method_label, 'Saved payment method'))}</small></div>
        <span class="mnc-status ${!autopay ? '' : paused ? 'paused' : 'active'}" data-mnc-autopay-status>${escapeHtml(!autopay ? 'Off' : paused ? 'Paused' : 'On')}</span>
      </button>` : '';
    const stats = scheduleStats();
    const body = `<div class="mnc-sched-sum"><div><strong>${escapeHtml(money(stats.paid))}</strong><span>${escapeHtml(`of ${money(stats.total)} paid`)}</span></div>${pick}</div>
      <div class="mnc-sched-bar big" aria-hidden="true">${stats.items.map((item) => { const amount = Math.max(0, cents(item.amount_cents)); return `<i class="${percent(cents(item.allocated_cents), amount) >= 100 ? 'paid' : stats.lateItem(item) ? 'late' : ''}" style="flex:${Math.max(amount, stats.total * 0.06, 1)} 1 0"><b style="width:${percent(Math.min(amount, cents(item.allocated_cents)), amount).toFixed(1)}%"></b></i>`; }).join('')}</div>
      <div class="mnc-slist">${list || `<div class="mnc-empty">${escapeHtml('No payments scheduled.')}</div>`}${autopayRow}</div>`;
    const foot = manage ? `<button type="button" class="mnc-btn" data-mnc-act="invoice" ${busyAttr()}><i class="fas fa-file-invoice-dollar"></i>${escapeHtml(term('generate_invoice'))}</button><button type="button" class="mnc-btn primary" data-mnc-act="take_payment" ${busyAttr()}><i class="fas fa-credit-card"></i>${escapeHtml(term('take_collected_payment'))}</button>` : '';
    return modalFrame({ title:term('payment_schedule'), icon:'fa-calendar-days', body, foot, size:'mnc-sched-modal' });
  }

  // Labor and payouts for this project, read from payroll: the time on the clock and every earning, with whether
  // it is projected, waiting for a pay run or paid. Nothing here changes payroll, which pays everyone at once.
  function laborModalHtml(){
    const model = laborModel();
    if (!model) {
      const refused = state.labor?.loaded && !state.labor.available;
      return modalFrame({ title:'Labor', icon:'fa-helmet-safety', body:`<div class="mnc-empty"><i class="fas ${refused ? 'fa-lock' : 'fa-circle-notch fa-spin'}" aria-hidden="true"></i>${escapeHtml(refused ? 'Payroll is not available to you.' : 'Loading…')}</div>` });
    }
    const all = model.all;
    const fact = (value, label, tip = '') => `<div${tip ? ` data-fm-tooltip="${escapeHtml(tip)}"` : ''}><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div>`;
    const facts = `<div class="mnc-labor-facts">
      ${model.time ? fact(hoursText(model.seconds), 'Time', `${model.shifts.length} shift${model.shifts.length === 1 ? '' : 's'}${model.onClock ? ` · ${model.onClock} on the clock` : ''}`) : ''}
      ${model.payroll ? `${fact(moneyRound(all.earned), 'Earned')}${fact(moneyRound(all.paid), 'Paid')}${fact(moneyRound(all.due), all.nextDue ? `Due ${dayLabel(all.nextDue)}` : 'Due', 'Earned, waiting for a pay run')}${all.projected ? fact(moneyRound(all.projected), 'Projected', 'Expected when the work or sale is finished') : ''}` : ''}
    </div>`;
    const kindLabel = (entry) => cleanText(entry.description) || builtInCategoryLabel(payrollGroup(entry) === 'other' ? cleanText(entry.kind) : payrollGroup(entry)) || titleText(entry.kind);
    const stateOf = (entry) => {
      if (cleanText(entry.state) === 'projected') return { tone:'projected', text:'Projected' };
      const left = cents(entry.remaining_cents ?? cents(entry.amount_cents) - cents(entry.applied_cents));
      if (left <= 0) return { tone:'paid', text:'Paid' };
      return { tone:'due', text:entry.eligible_at ? `Due ${dayLabel(entry.eligible_at)}` : 'Due' };
    };
    const byPayee = new Map();
    model.entries.forEach((entry) => {
      const id = `${cleanText(entry.payee?.type)}:${cleanText(entry.payee?.id)}`;
      if (!byPayee.has(id)) byPayee.set(id, { name:cleanText(entry.payee?.name, entry.payee?.id, 'Payee'), entries:[] });
      byPayee.get(id).entries.push(entry);
    });
    const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]).join('').toUpperCase();
    const payouts = [...byPayee.values()].sort((left, right) => right.entries.reduce((sum, entry) => sum + cents(entry.amount_cents), 0) - left.entries.reduce((sum, entry) => sum + cents(entry.amount_cents), 0)).map((payee) => {
      const total = payee.entries.reduce((sum, entry) => sum + cents(entry.amount_cents), 0);
      return `<div class="mnc-payee"><div class="mnc-payee-head"><span class="mnc-avatar" aria-hidden="true">${escapeHtml(initials(payee.name))}</span><strong>${escapeHtml(payee.name)}</strong><span class="mnc-amt">${escapeHtml(money(total))}</span></div>
        ${payee.entries.slice(0, 40).map((entry) => { const status = stateOf(entry); return `<div class="mnc-earning"><span>${escapeHtml(kindLabel(entry))}${entry.worked_at ? `<small>${escapeHtml(dayLabel(entry.worked_at))}</small>` : ''}</span><em class="mnc-pay-state ${status.tone}">${escapeHtml(status.text)}</em><span class="mnc-amt">${escapeHtml(money(entry.amount_cents))}</span></div>`; }).join('')}
      </div>`;
    }).join('');
    const shifts = model.shifts.slice().sort((left, right) => cleanText(right.clocked_in_at).localeCompare(cleanText(left.clocked_in_at))).slice(0, 60).map((shift) => {
      const status = cleanText(shift.status) === 'active' ? 'On the clock' : cleanText(shift.approval_status) === 'approved' ? '' : titleText(cleanText(shift.approval_status, 'pending'));
      return `<div class="mnc-shift"><span class="mnc-avatar sm" aria-hidden="true">${escapeHtml(initials(cleanText(shift.user?.name, 'Person')))}</span><span><strong>${escapeHtml(cleanText(shift.user?.name, 'Person'))}</strong><small>${escapeHtml(dateTime(shift.clocked_in_at))}</small></span>${status ? `<em class="mnc-pay-state ${cleanText(shift.status) === 'active' ? 'live' : 'due'}">${escapeHtml(status)}</em>` : '<span></span>'}<span class="mnc-amt">${escapeHtml(hoursText(shiftSeconds(shift)))}</span></div>`;
    }).join('');
    const body = `${facts}
      ${model.payroll ? `<div class="mnc-section-label"><span>${escapeHtml('Payouts')}</span><i class="fas fa-circle-info mnc-help" tabindex="0" data-fm-tooltip="${escapeHtml('Payroll pays these in its pay runs, for everyone at once. Nothing here changes them.')}"></i></div>${payouts || `<div class="mnc-empty">${escapeHtml('No payouts yet.')}</div>`}` : ''}
      ${model.time ? `<div class="mnc-section-label"><span>${escapeHtml('Time')}</span></div>${shifts ? `<div class="mnc-shifts">${shifts}</div>` : `<div class="mnc-empty">${escapeHtml('No time on this project yet.')}</div>`}` : ''}`;
    return modalFrame({ title:'Labor', icon:'fa-helmet-safety', body, size:'wide mnc-labor-modal' });
  }

  // Payroll reads for the project: its ledger (needs payroll read) and the organization's timesheets for the
  // project's dates, kept to this project here (the timesheets read has no project filter). Either refused, it
  // is left out quietly; both refused, there is no Labor card.
  async function loadLabor(options = {}){
    const api = rootWindow.PayrollAPI;
    const requestedOrgId = orgId();
    const requestedProjectId = projectId();
    if (!api?.ledger?.list || !requestedOrgId || !requestedProjectId) { state.labor = { loaded:true, available:false }; return; }
    const sequence = ++state.laborSequence;
    const reuseShifts = !options.shifts && state.labor?.shiftsFor === requestedProjectId;
    const yearAgo = new Date(Date.now() - 366 * 86400000).toISOString().slice(0, 10);
    const created = cleanText(state.project?.created_at, state.summary?.project?.created_at).slice(0, 10);
    const from = created && created > yearAgo ? created : yearAgo;
    const [entries, shifts] = await Promise.all([
      api.ledger.list(requestedOrgId, { project_id:requestedProjectId, limit:2000 }).then((result) => Array.isArray(result?.entries) ? result.entries : [], () => null),
      reuseShifts ? Promise.resolve(state.labor.time ? state.labor.shifts : null)
        : api.timesheets?.list ? api.timesheets.list(requestedOrgId, { from, through:todayKey(), limit:1000 })
          .then((result) => (Array.isArray(result?.timesheets) ? result.timesheets : []).filter((shift) => cleanText(shift.project?.id, shift.project_id) === requestedProjectId), () => null)
          : Promise.resolve(null)
    ]);
    if (sequence !== state.laborSequence || requestedProjectId !== projectId() || requestedOrgId !== orgId()) return;
    state.labor = { loaded:true, available:entries !== null || shifts !== null, payroll:entries !== null, time:shifts !== null, entries:entries || [], shifts:shifts || [], shiftsFor:requestedProjectId };
    if (!state.active) return;
    renderMain();
    if (state.modal?.type === 'labor') renderModal({ force:true });
  }

  function addPaymentModalHtml(){
    const body = `<form class="mnc-form" data-mnc-payment-form id="mnPaymentForm">
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2b8c3448fa87a1","Amount") ?? "Amount")}</span><input class="mnc-input" name="amount" type="number" min="0" step="0.01" inputmode="decimal" required autofocus></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_023c7d7ca8a301","Received") ?? "Received")}</span><input class="mnc-input" name="received_at" type="date" value="${todayKey()}"></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_6952fe71f8dc85","Method") ?? "Method")}</span><select class="mnc-select" name="method"><option value="check">${(globalThis.PlatformLanguage?.htmlText("money","m_cc74e4e6c905ec","Check") ?? "Check")}</option><option value="cash">${(globalThis.PlatformLanguage?.htmlText("money","m_f758b041cf8d5c","Cash") ?? "Cash")}</option><option value="card">${(globalThis.PlatformLanguage?.htmlText("money","m_dd2dde7989cd96","Card") ?? "Card")}</option><option value="ach">${(globalThis.PlatformLanguage?.htmlText("money","m_97ab16559ee9ee","ACH") ?? "ACH")}</option><option value="manual">${(globalThis.PlatformLanguage?.htmlText("money","m_4a04382820d2e1","Other") ?? "Other")}</option></select></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_171e062837e2d5","Action ") ?? "Action ")}<i class="fas fa-circle-info mnc-help" tabindex="0" data-fm-tooltip="${escapeHtml('Record a payment already received, or create a request the customer still has to pay.')}"></i></span><select class="mnc-select" name="mode"><option value="settled">${(globalThis.PlatformLanguage?.htmlText("money","m_ff35a2977f67a8","Record settled payment") ?? "Record settled payment")}</option><option value="intent">${(globalThis.PlatformLanguage?.htmlText("money","m_a67f5c30bef342","Create payment request") ?? "Create payment request")}</option></select></label>
      <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_de7d6168ae1ad6","Notes") ?? "Notes")}</span><input class="mnc-input" name="notes" type="text"></label>
    </form>`;
    const foot = `<button type="button" class="mnc-btn" data-mnc-modal-close>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" form="mnPaymentForm" class="mnc-btn primary" ${busyAttr()}><i class="fas fa-check"></i>${escapeHtml(term('save_collected_payment'))}</button>`;
    return modalFrame({ title:term('add_collected_payment'), icon:'fa-arrow-down', body, foot });
  }

  function addExpenseModalHtml(){
    const categories = moneyCategories().filter((category) => !category.hidden);
    const targets = (expenseData().targets || []).filter((target) => target?.receipt_attribution_enabled !== false);
    const body = `<form class="mnc-form" data-mnc-payable-form id="mnExpenseForm">
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2b8c3448fa87a1","Amount") ?? "Amount")}</span><input class="mnc-input" name="amount" type="number" min="0" step="0.01" inputmode="decimal" required autofocus></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2a0b11100c22a4","Date") ?? "Date")}</span><input class="mnc-input" name="due_at" type="date" value="${todayKey()}"></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_c478c1907a4d4f","Category") ?? "Category")}</span><select class="mnc-select" name="kind">${categories.map((category) => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.label)}</option>`).join('')}</select></label>
      <label><span>${escapeHtml(term('recipient'))}</span><input class="mnc-input" name="vendor" type="text" placeholder="${(globalThis.PlatformLanguage?.htmlText("money","m_a96780e95d7346","Vendor or person") ?? "Vendor or person")}"></label>
      ${targets.length ? `<label class="wide"><span>${escapeHtml(term('expense_list'))} <i class="fas fa-circle-info mnc-help" tabindex="0" data-fm-tooltip="${escapeHtml(`Count this against one of the project's projected ${term('expense_lists').toLowerCase()}.`)}"></i></span><select class="mnc-select" name="expense_target_key"><option value="">${(globalThis.PlatformLanguage?.htmlText("money","m_2d4ff8a83b1b5c","None") ?? "None")}</option>${targets.map((target) => `<option value="${escapeHtml(target.target_key)}">${escapeHtml(target.title || term('expense_list'))} · ${escapeHtml(money(target.projected_cents))}</option>`).join('')}</select></label>` : ''}
      <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_aa136ecb65672f","Description") ?? "Description")}</span><input class="mnc-input" name="notes" type="text" placeholder="${(globalThis.PlatformLanguage?.htmlText("money","m_160eeb4f3db485","What was this for?") ?? "What was this for?")}"></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_db77f54f075418","Repeats ") ?? "Repeats ")}<i class="fas fa-circle-info mnc-help" tabindex="0" data-fm-tooltip="${escapeHtml(`A repeating expense is added once for each date through the end date (up to ${RECURRING_LIMIT}). Each one can be paid or removed on its own.`)}"></i></span><select class="mnc-select" name="repeat" data-mnc-repeat><option value="">${(globalThis.PlatformLanguage?.htmlText("money","m_ba3e276efa7ed8","Does not repeat") ?? "Does not repeat")}</option><option value="weekly:1">${(globalThis.PlatformLanguage?.htmlText("money","m_093d55e6272fc0","Weekly") ?? "Weekly")}</option><option value="weekly:2">${(globalThis.PlatformLanguage?.htmlText("money","m_2ee94fb768b2fa","Every 2 weeks") ?? "Every 2 weeks")}</option><option value="monthly:1">${(globalThis.PlatformLanguage?.htmlText("money","m_d7014f792d2583","Monthly") ?? "Monthly")}</option><option value="monthly:3">${(globalThis.PlatformLanguage?.htmlText("money","m_03e59d03617275","Quarterly") ?? "Quarterly")}</option><option value="yearly:1">${(globalThis.PlatformLanguage?.htmlText("money","m_ef289ba5429ef5","Yearly") ?? "Yearly")}</option></select></label>
      <label data-mnc-repeat-until hidden><span>${(globalThis.PlatformLanguage?.htmlText("money","m_7a571a426468ff","Until") ?? "Until")}</span><input class="mnc-input" name="repeat_until" type="date"></label>
    </form>`;
    const foot = `<button type="button" class="mnc-btn" data-mnc-modal-close>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" form="mnExpenseForm" class="mnc-btn primary" ${busyAttr()}><i class="fas fa-check"></i>${escapeHtml(term('add_expense'))}</button>`;
    return modalFrame({ title:term('add_expense'), icon:'fa-arrow-up', body, foot });
  }

  // Generate invoice as an agentic flow (GP-390, flows.md "Generate Invoice"): the agent asks a few questions with the
  // invoice form in its conversation, shows the invoice beside it, then sends or downloads it, making this tab's invoice
  // (libraries/flows/agentic-invoice-widgets.js, documents/invoice-assistant.ts). It opens over the page; the dialog
  // below opens instead when the assistant is off for the company or the flow player cannot load.
  const INVOICE_FLOW_ID = 'invoice_generate';
  const AGENTIC_FLOWS_VERSION = '20261205-gp531';
  function agenticInvoiceOffered(){
    // The assistant's switch as the player reads it (flows/agentic.js): flags not read yet count as on.
    try {
      const flags = rootWindow.Portal?.appFlags || rootWindow.PlatformAPI?.appFlags;
      if (flags?.current?.() && flags.has?.('apps', 'assistant') !== true && flags.value?.('apps', 'assistant', false) !== true) return false;
    } catch (_) { /* the flow; the player says when the assistant is off */ }
    return !!projectId();
  }
  let agenticInvoiceLoad = null;
  async function openAgenticInvoice(){
    if (state.agenticInvoice) return;
    state.agenticInvoice = { opening:true };
    agenticInvoiceLoad ||= rootWindow.FirstMateAgenticFlow?.open ? Promise.resolve(true) : new Promise((resolve) => {
      const tag = document.createElement('script');
      tag.src = `/libraries/flows/agentic.js?v=${AGENTIC_FLOWS_VERSION}`;
      tag.onload = () => resolve(!!rootWindow.FirstMateAgenticFlow?.open);
      tag.onerror = () => { agenticInvoiceLoad = null; resolve(false); };
      document.head.appendChild(tag);
    });
    try {
      if (!(await agenticInvoiceLoad)) throw new Error('The agentic flow player did not load.');
      state.agenticInvoice = rootWindow.FirstMateAgenticFlow.open(null, {
        orgId:orgId(),
        flowId:INVOICE_FLOW_ID,
        subject:{ project_id:projectId() },
        getContext:() => ({ projectId:projectId() }),
        // GP-531: closed, the route forgets new_invoice first, so the reload behind it never opens it again.
        onClose:() => { state.agenticInvoice = null; clearNewInvoiceRoute(); void loadData(); }
      });
    } catch (error) {
      console.warn('Generate Invoice could not open; opening the invoice dialog', error);
      state.agenticInvoice = null;
      openModal({ type:'invoice', dialog:true });
    }
  }
  // An invoice the flow made shows here at once.
  rootWindow.addEventListener('fm:money:invoice-made', (event) => { if (cleanText(event?.detail?.projectId) === projectId() && state.active) void loadData(); });

  // Generate invoice (GP-104) is the invoice document's own workflow (wfl_invoice over tpl_invoice_default): the same
  // single step, questions and live preview as an invoice made in Docs, over a draft the server resolves but never
  // saves (payments' invoices/draft). Generating makes this tab's invoice from what the draft says.
  function invoiceModalHtml(){
    const ready = state.invoiceFlow?.status === 'ready' && !moneyMutationBusy();
    const setup = paymentsSetupPending() && canSetUpPayments()
      ? `<div class="mnc-alert mnc-invoice-setup"><i class="fas fa-credit-card" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_67f39fd217c909","Customers can't pay this invoice online until payments are set up.") ?? "Customers can't pay this invoice online until payments are set up.")}</span><button type="button" class="mnc-btn small primary" data-mnc-invoice-setup>${escapeHtml(setUpPaymentsText())}</button></div>`
      : '';
    const body = `${setup}<div class="mnc-invoice-flow" data-mnc-invoice-flow></div>`;
    const foot = `<div class="mnc-invoice-foot-total"><span>${escapeHtml(term('invoice_total'))}</span><strong data-mnc-invoice-foot-total>${money(state.invoiceFlow?.totalCents || 0)}</strong></div><button type="button" class="mnc-btn mnc-invoice-cancel" data-mnc-modal-close>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="button" class="mnc-btn" data-mnc-invoice-submit data-mnc-invoice-download ${ready ? '' : 'disabled'}><i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_92e593a70bd06d","Generate & Download") ?? "Generate & Download")}</button><button type="button" class="mnc-btn primary" data-mnc-invoice-submit data-mnc-invoice-email-review ${ready ? '' : 'disabled'}><i class="fas fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_61ede0befce19b","Generate an Email") ?? "Generate an Email")}</button>`;
    return modalFrame({ title:term('generate_invoice'), icon:'fa-file-invoice-dollar', body, foot, size:'mnc-invoice-modal' });
  }

  function reportsModalHtml(){
    const docsApi = rootWindow.DocumentsAPI;
    if (!docsApi) return modalFrame({ title:term('reports'), icon:'fa-chart-column', body:`<div class="mnc-alert error">Reports are unavailable. Refresh the portal to load them.</div>` });
    const rows = Array.isArray(state.reports) ? state.reports : null;
    const templates = Array.isArray(state.reportTemplates) ? state.reportTemplates : [];
    const generate = canManageMoney()
      ? `<form class="mnc-form" data-mnc-report-form>
          <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_587d96db750df7","Template") ?? "Template")}</span><select class="mnc-select" name="template_id">${templates.length
            ? templates.map((template) => `<option value="${escapeHtml(template.id)}">${escapeHtml(template.name || template.id)}</option>`).join('')
            : `<option value="">${(globalThis.PlatformLanguage?.htmlText("money","m_393f42326e2feb","Job Cost Report") ?? "Job Cost Report")}</option>`}</select></label>
          <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_c313c42d1f7a10","From") ?? "From")}</span><input class="mnc-input" name="period_from" type="date"></label>
          <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_6089f8623b0f11","Through") ?? "Through")}</span><input class="mnc-input" name="period_to" type="date"></label>
          <div class="mnc-form-actions"><button type="submit" class="mnc-btn primary" ${busyAttr()} ${state.reportGenerating ? 'disabled' : ''}><i class="fas ${state.reportGenerating ? 'fa-circle-notch fa-spin' : 'fa-file-circle-plus'}"></i>${state.reportGenerating ? 'Generating…' : 'Generate'}</button></div>
        </form>`
      : '';
    const list = rows === null
      ? `<div class="mnc-state"><i class="fas fa-circle-notch fa-spin"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_d2da77452877dd","Loading…") ?? "Loading…")}</span></div>`
      : rows.length
        ? `<div class="mnc-list">${rows.map((report) => `<div class="mnc-list-row"><span class="mnc-thumb" aria-hidden="true"><i class="fas fa-file-pdf"></i></span><div><strong>${escapeHtml(report.title || (globalThis.PlatformLanguage?.text("money","m_393f42326e2feb","Job Cost Report") ?? "Job Cost Report"))}</strong><small>${escapeHtml(dateTime(report.created_at) || '')}</small></div><a class="mnc-btn small icon" aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_4944e59816b60a","Download PDF") ?? "Download PDF")}" data-fm-tooltip="Download PDF" href="${escapeHtml(docsApi.documents.pdfUrl(orgId(), cleanText(report.id)))}" target="_blank" rel="noopener"><i class="fas fa-download"></i></a></div>`).join('')}</div>`
        : `<div class="mnc-empty"><i class="fas fa-chart-column" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_205b9549fb94da","No reports yet.") ?? "No reports yet.")}</div>`;
    const body = `${generate}<div class="mnc-section-label"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_9981230aa8e5d7","Generated ") ?? "Generated ")}<i class="fas fa-circle-info mnc-help" tabindex="0" data-fm-tooltip="${escapeHtml("A report snapshots this project's financials (figures, expenses and payment history) as a PDF.")}"></i></span></div>${list}`;
    return modalFrame({ title:term('reports'), icon:'fa-chart-column', body });
  }

  function settingsModalHtml(modal){
    const draft = Array.isArray(modal.draft) ? modal.draft : moneyCategories();
    const rows = draft.map((category, index) => `<div class="mnc-list-row" data-mnc-category-row="${index}">
      <input class="mnc-input" data-mnc-category-label value="${escapeHtml(category.label)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_bf56e73c5af69f","Category name") ?? "Category name")}" maxlength="60">
      <label class="mnc-switch" data-fm-tooltip="${escapeHtml(category.hidden ? 'Hidden from new expenses' : 'Offered for new expenses')}"><input type="checkbox" data-mnc-category-visible ${category.hidden ? '' : 'checked'} aria-label="${escapeHtml(`Offer ${category.label}`)}"><span aria-hidden="true"></span></label>
      ${category.builtIn ? '<span class="mnc-btn small icon" aria-hidden="true" style="visibility:hidden"></span>' : `<button type="button" class="mnc-btn small icon danger" data-mnc-category-remove="${index}" aria-label="${escapeHtml(`Remove ${category.label}`)}" data-fm-tooltip="Remove"><i class="fas fa-trash"></i></button>`}
    </div>`).join('');
    const body = `<div class="mnc-section-label"><span>${((v0) => globalThis.PlatformLanguage?.htmlText("money","m_2c563831005360",`${v0} categories `,{v0}) ?? `${v0} categories `)(escapeHtml(term('expense')))}<i class="fas fa-circle-info mnc-help" tabindex="0" data-fm-tooltip="${escapeHtml('Categories sort and filter the ledger. Rename any, hide the ones you do not use, or add your own. Entries keep their category.')}"></i></span><button type="button" class="mnc-btn small" data-mnc-category-add><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_c807a71e1c06f5","Add") ?? "Add")}</button></div>
      <div class="mnc-list" data-mnc-category-list>${rows}</div>
      <div class="mnc-section-label"><span>${escapeHtml(term('receipts'))}</span></div>
      <div class="mnc-list" data-mnc-receipt-settings>${receiptSettingRows(modal.receipts || receiptSettings())}</div>
      ${recordRequiredRowsHtml(modal.recordRequired || recordPaymentRequired())}`;
    const foot = `<button type="button" class="mnc-btn" data-mnc-modal-close>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="button" class="mnc-btn primary" data-mnc-settings-save ${busyAttr()}><i class="fas fa-check"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_5bab3e72de1ebf","Save") ?? "Save")}</button>`;
    return modalFrame({ title:(globalThis.PlatformLanguage?.text("money","m_7d461dc7d355cc","Settings") ?? "Settings"), icon:'fa-gear', body, foot });
  }

  // GP-109: what a receipt needs before it can be applied, and whether expense lists are suggested for it. The
  // server enforces the same settings (payments/receipts.ts).
  function receiptSettingRows(settings){
    const row = (key, title, detail) => `<div class="mnc-list-row mnc-setting-row"><div><strong>${escapeHtml(title)}</strong><small>${escapeHtml(detail)}</small></div><label class="mnc-switch"><input type="checkbox" data-mnc-receipt-setting="${key}" ${settings[key] ? 'checked' : ''} aria-label="${escapeHtml(title)}"><span aria-hidden="true"></span></label></div>`;
    return [
      row('require_date', (globalThis.PlatformLanguage?.text("money","m_fc748c1dcbd91e","Require a purchase date") ?? "Require a purchase date"), (globalThis.PlatformLanguage?.text("money","m_33199629259384","A receipt without a purchase date cannot be applied.") ?? "A receipt without a purchase date cannot be applied.")),
      row('require_time', (globalThis.PlatformLanguage?.text("money","m_f28c8b20aa8156","Require a purchase time") ?? "Require a purchase time"), (globalThis.PlatformLanguage?.text("money","m_98318e06320f96","A receipt without a purchase time cannot be applied.") ?? "A receipt without a purchase time cannot be applied.")),
      row('auto_categorize', (globalThis.PlatformLanguage?.text("money","m_45d6040e90a537","Suggest expense lists automatically") ?? "Suggest expense lists automatically"), (globalThis.PlatformLanguage?.text("money","m_a524ed5f8b6e79","New receipts come with their expense lists picked from the total. Off: you choose every list yourself.") ?? "New receipts come with their expense lists picked from the total. Off: you choose every list yourself."))
    ].join('');
  }

  // Recording payments (GP-481): for each kind of payment, which details must be filled in. Kinds and details are the
  // payment intake's; anything not turned on here is optional.
  function recordRequiredRowsHtml(required){
    const intake = rootWindow.FirstMatePaymentIntake;
    if (!Array.isArray(intake?.recordKinds) || !Array.isArray(intake?.recordFields)) return '';
    const rows = intake.recordKinds.map((kind) => {
      const list = Array.isArray(required?.[kind.id]) ? required[kind.id] : [];
      const chips = intake.recordFields.filter((field) => !field.kinds || field.kinds.includes(kind.id)).map((field) => `<button type="button" class="mnc-req-chip" data-mnc-record-required="${escapeHtml(`${kind.id}:${field.id}`)}" aria-pressed="${list.includes(field.id) ? 'true' : 'false'}">${escapeHtml(field.label)}</button>`).join('');
      return `<div class="mnc-list-row mnc-record-req"><strong>${escapeHtml(kind.label)}</strong><div class="mnc-req-chips" role="group" aria-label="${escapeHtml(`Required for ${kind.label}`)}">${chips}</div></div>`;
    }).join('');
    return `<div class="mnc-section-label"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_d996f05b319bfc","Recording payments ") ?? "Recording payments ")}<i class="fas fa-circle-info mnc-help" tabindex="0" data-fm-tooltip="${escapeHtml('When someone records a payment taken outside FirstMate (Take a Payment, Record existing payment), the details turned on here must be filled in for that kind of payment. Everything else is optional.')}"></i></span></div>
      <div class="mnc-list" data-mnc-record-settings>${rows}</div>`;
  }

  function autopayModalHtml(){
    const autopay = state.autopay;
    const methods = autopaySavedMethods();
    const busy = state.autopayBusy ? 'disabled' : '';
    const failNote = state.autopayError ? `<div class="mnc-alert error">${escapeHtml(state.autopayError)}</div>` : '';
    if (!autopay) {
      const body = `<div class="mnc-form">
          <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_3d033c5dae7c96","Payment method") ?? "Payment method")}</span><select class="mnc-select" data-mnc-autopay-method aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_03749d6c9f558b","Saved payment method") ?? "Saved payment method")}">${methods.map((method) => `<option value="${escapeHtml(method.id)}">${escapeHtml(cleanText(method.label, `${method.brand || 'Card'} ending in ${method.last4 || '????'}`))}</option>`).join('')}</select></label>
          <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_dff87227ac01ef","Max charge ") ?? "Max charge ")}<i class="fas fa-circle-info mnc-help" tabindex="0" data-fm-tooltip="Optional. A payment above this is not charged automatically."></i></span><input class="mnc-input" type="text" inputmode="decimal" placeholder="$" data-mnc-autopay-max aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_2403460d906098","Maximum autopay amount") ?? "Maximum autopay amount")}"></label>
          <label class="wide mnc-check"><input type="checkbox" data-mnc-autopay-consent><span>${(globalThis.PlatformLanguage?.htmlText("money","m_31dbd26f2b6bc4","The customer agreed to have this payment method charged automatically when each scheduled payment comes due.") ?? "The customer agreed to have this payment method charged automatically when each scheduled payment comes due.")}</span></label>
        </div>${failNote}`;
      const foot = `<button type="button" class="mnc-btn" data-mnc-modal-close data-mnc-autopay-cancel>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="button" class="mnc-btn primary" data-mnc-autopay-enroll ${busy}><i class="fas fa-check"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_53343f73dc0cb9","Enroll") ?? "Enroll")}</button>`;
      return modalFrame({ title:(globalThis.PlatformLanguage?.text("money","m_adb80fcef9bf78","Autopay") ?? "Autopay"), icon:'fa-arrows-rotate', body, foot, attrs:'data-mnc-autopay' });
    }
    const paused = cleanText(autopay.status) === 'paused';
    const failures = Array.isArray(autopay.failures) ? autopay.failures : [];
    const lastFailure = failures.length ? failures[failures.length - 1] : null;
    const nextDue = autopayNextDueLabel();
    const body = `<div class="mnc-facts">
        <div><span>${(globalThis.PlatformLanguage?.htmlText("money","m_1352cafa75b8da","Status") ?? "Status")}</span><strong><span class="mnc-status ${paused ? 'paused' : 'active'}" data-mnc-autopay-status>${paused ? 'Paused' : 'Active'}</span></strong></div>
        <div><span>${(globalThis.PlatformLanguage?.htmlText("money","m_3d033c5dae7c96","Payment method") ?? "Payment method")}</span><strong>${escapeHtml(cleanText(autopay.method_label, 'Saved payment method'))}</strong></div>
        <div><span>${(globalThis.PlatformLanguage?.htmlText("money","m_79fd1a7781df79","Max charge") ?? "Max charge")}</span><strong>${autopay.max_amount_cents ? escapeHtml(money(autopay.max_amount_cents)) : 'None'}</strong></div>
        <div><span>${(globalThis.PlatformLanguage?.htmlText("money","m_5e03a7c216f500","Next") ?? "Next")}</span><strong>${escapeHtml(paused ? '—' : nextDue || 'Nothing due')}</strong></div>
      </div>
      ${paused && lastFailure ? `<div class="mnc-alert error" data-mnc-autopay-failure><i class="fas fa-triangle-exclamation"></i>${escapeHtml(cleanText(lastFailure.message, titleText(cleanText(lastFailure.decline_category, 'Charge failed'))))}</div>` : ''}
      ${failNote}`;
    const foot = `<button type="button" class="mnc-btn danger mnc-spacer" data-mnc-autopay-remove ${busy}><i class="fas fa-xmark"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_9174f0f0b06dda","Turn off") ?? "Turn off")}</button>${paused
      ? `<button type="button" class="mnc-btn primary" data-mnc-autopay-resume ${busy}><i class="fas fa-play"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_6e04458d1b875e","Resume") ?? "Resume")}</button>`
      : `<button type="button" class="mnc-btn" data-mnc-autopay-pause ${busy}><i class="fas fa-pause"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_d7bcc3630f9499","Pause") ?? "Pause")}</button>`}`;
    return modalFrame({ title:(globalThis.PlatformLanguage?.text("money","m_adb80fcef9bf78","Autopay") ?? "Autopay"), icon:'fa-arrows-rotate', body, foot, attrs:'data-mnc-autopay' });
  }

  function expenseListsModalHtml(){
    const expenses = expenseData();
    const totals = expenses.totals || {};
    const targetOrder = new Map([...(Array.isArray(expenses.targets) ? expenses.targets : []), ...categoryTargets()].map((target, index) => [cleanText(target?.target_key), index]));
    const groups = (Array.isArray(expenses.groups) ? [...expenses.groups] : []).sort((a, b) => {
      const displayOrder = (group) => {
        const positions = (Array.isArray(group?.targets) ? group.targets : []).map((target) => targetOrder.get(cleanText(target?.target_key))).filter((position) => Number.isInteger(position));
        return positions.length ? Math.min(...positions) : Number.MAX_SAFE_INTEGER;
      };
      return displayOrder(a) - displayOrder(b) || cleanText(a?.title).localeCompare(cleanText(b?.title));
    });
    const variance = cents(totals.variance_cents);
    const body = `<div class="mnc-facts">
        <div><span>${escapeHtml(term('current_forecast'))}</span><strong>${escapeHtml(money(totals.current_cents || 0))}</strong></div>
        <div><span>${escapeHtml(term('projected'))}</span><strong>${escapeHtml(money(totals.projected_cents || 0))}</strong></div>
        <div><span>${escapeHtml(term('tracked_actual'))}</span><strong>${escapeHtml(money(totals.actual_cents || 0))}</strong></div>
        <div><span>${escapeHtml(term('variance'))}</span><strong${variance > 0 ? ' style="color:#b42318"' : ''}>${variance > 0 ? '+' : variance < 0 ? '−' : ''}${escapeHtml(money(Math.abs(variance)))}</strong></div>
      </div>
      ${groups.length ? `<div class="mnc-list">${groups.flatMap((group) => (Array.isArray(group?.targets) ? group.targets : []).map((target) => expenseTargetRowHtml(target, group))).join('')}</div>` : `<div class="mnc-empty"><i class="fas fa-list-check" aria-hidden="true"></i>${((v0) => globalThis.PlatformLanguage?.htmlText("money","m_2076b6166d76ad",`No ${v0} yet.`,{v0}) ?? `No ${v0} yet.`)(escapeHtml(term('expense_lists').toLowerCase()))}</div>`}`;
    return modalFrame({ title:term('cost_forecast'), icon:'fa-list-check', body, size:'wide' });
  }

  function expenseTargetRowHtml(target, group){
    const manualActual = target?.actual_override_cents;
    const systemActual = target?.system_managed && target?.actual_cents != null ? cents(target.actual_cents) : null;
    const actualRevision = Number(target?.override?.revision || 0);
    const hasReceipts = Array.isArray(group?.receipts) && group.receipts.length > 0;
    const canSetActual = canManageMoney() && target?.actual_override_enabled !== false && !hasReceipts && systemActual == null;
    const shown = systemActual != null ? systemActual : manualActual != null ? manualActual : group?.actual_cents != null && (group.targets || []).length === 1 ? cents(group.actual_cents) : cents(target?.projected_cents);
    const tip = systemActual != null ? 'Accrued from the commission ledger' : manualActual != null ? `Actual entered by hand; projected ${money(target?.projected_cents || 0)}` : hasReceipts ? `From ${term('receipts').toLowerCase()}; projected ${money(group?.projected_cents || 0)}` : 'Projected';
    return `<div class="mnc-list-row" style="--dot:${escapeHtml(target?.color || '#98a2b3')}"><span class="mnc-dot" aria-hidden="true"></span><div><strong>${escapeHtml(targetTitle(target))}</strong><small>${target?.source_type === 'expense_category' ? (globalThis.PlatformLanguage?.htmlText("money","m_c478c1907a4d4f","Category") ?? "Category") : escapeHtml(titleText(target?.resource_type || 'other'))}${group?.grouped ? ` · ${escapeHtml(group.title || '')}` : ''}</small></div><span class="mnc-amount" data-fm-tooltip="${escapeHtml(tip)}">${escapeHtml(money(shown))}</span>${canSetActual ? `<button type="button" class="mnc-btn small icon" data-mnc-set-actual="${escapeHtml(target?.target_key)}" data-current-actual="${manualActual == null ? '' : escapeHtml(manualActual)}" data-projected="${escapeHtml(target?.projected_cents || 0)}" data-actual-revision="${escapeHtml(actualRevision || '')}" ${busyAttr()} aria-label="${escapeHtml(manualActual == null ? 'Set actual' : 'Edit actual')}" data-fm-tooltip="${escapeHtml(manualActual == null ? 'Set actual' : 'Edit actual')}"><i class="fas fa-pen"></i></button>` : '<span class="mnc-btn small icon" aria-hidden="true" style="visibility:hidden"></span>'}</div>`;
  }

  function fact(label, value){
    return `<div><span>${escapeHtml(label)}</span><strong>${escapeHtml(cleanText(value) || '—')}</strong></div>`;
  }

  function itemModalHtml(modal){
    const row = findEntry(modal.key);
    if (!row) return '';
    const manage = canManageMoney();
    const source = row.source || {};
    const hero = `<div class="mnc-amount-hero"><span class="mnc-cat">${escapeHtml(row.categoryLabel)}</span><strong>${row.type === 'record' ? escapeHtml(money(row.amount)) : `${row.signed < 0 ? '−' : '+'}${escapeHtml(money(Math.abs(row.signed)))}`}</strong></div>`;
    let facts = [];
    let extra = '';
    let foot = '';
    if (row.kind === 'payment') {
      const clearedAt = cleanText(source.cleared_at);
      const reconcilable = ['settled', 'partially_refunded', 'refunded'].includes(cleanText(source.status || 'settled'));
      const refundable = Math.max(0, cents(source.amount_cents) - cents(source.refunded_cents));
      const payer = cleanText(source.metadata?.payer);
      const checkNumber = cleanText(source.method?.check_number, source.metadata?.check_number);
      facts = [fact('Received', shortDate(row.at)), fact('Method', row.title), payer ? fact('Paid by', payer) : '', checkNumber ? fact('Check number', checkNumber) : '', fact('Status', titleText(row.status)), fact('Refunded', money(source.refunded_cents || 0)), fact('Cleared', clearedAt ? shortDate(clearedAt) : 'No'), fact('Reference', row.id)];
      const files = Array.isArray(source.attachments) ? source.attachments.filter((file) => cleanText(file?.media_id)) : [];
      if (files.length) extra = `<div class="mnc-section-label">${(globalThis.PlatformLanguage?.htmlText("money","m_ba22eddea7d225","Receipt or invoice") ?? "Receipt or invoice")}</div><div class="mnc-list">${files.map((file) => `<a class="mnc-list-row" href="${escapeHtml(rootWindow.PaymentsAPI?.payments?.attachmentUrl?.(orgId(), row.id, file.media_id) || '#')}" target="_blank" rel="noopener"><span class="mnc-thumb" aria-hidden="true"><i class="fas ${/pdf/i.test(cleanText(file.content_type)) ? 'fa-file-pdf' : 'fa-file-image'}"></i></span><div><strong>${escapeHtml(cleanText(file.file_name) || 'Receipt')}</strong></div></a>`).join('')}</div>`;
      if (manage && modal.action === 'refund') extra += refundFormHtml(row, refundable);
      else if (manage && modal.action === 'reallocate') extra += reallocateFormHtml(row);
      else if (manage) foot = `<button type="button" class="mnc-btn mnc-spacer" data-mnc-print-receipt="${escapeHtml(row.id)}"><i class="fas fa-print"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_ab3df34a8730df","Receipt") ?? "Receipt")}</button>
        ${reconcilable ? (clearedAt
          ? `<button type="button" class="mnc-btn" data-mnc-unclear-payment="${escapeHtml(row.id)}" ${busyAttr()} data-fm-tooltip="Reopen bank reconciliation"><i class="fas fa-ban"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_7e8ea8edb916d5","Unmark cleared") ?? "Unmark cleared")}</button>`
          : `<button type="button" class="mnc-btn" data-mnc-clear-payment="${escapeHtml(row.id)}" ${busyAttr()} data-fm-tooltip="Confirmed against the bank"><i class="fas fa-check-double"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_9f00a7e6f0e015","Mark cleared") ?? "Mark cleared")}</button>`) : ''}
        <button type="button" class="mnc-btn" data-mnc-item-action="reallocate" ${busyAttr()}><i class="fas fa-diagram-project"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_0005067130883e","Reallocate") ?? "Reallocate")}</button>
        ${refundable ? `<button type="button" class="mnc-btn danger" data-mnc-item-action="refund" ${busyAttr()}><i class="fas fa-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_aeef17228560b9","Refund") ?? "Refund")}</button>` : ''}`;
    } else if (row.kind === 'refund') {
      facts = [fact('Date', shortDate(row.at)), fact('Reason', row.detail)];
    } else if (row.kind === 'expense') {
      const targetNames = (source.expense_target_keys || []).map(expenseTargetTitle).filter(Boolean);
      const open = Math.max(0, cents(source.amount_cents) - cents(source.paid_cents));
      const canRemove = cents(source.paid_cents) === 0 && !['paid', 'void'].includes(cleanText(row.status));
      const later = row.recurring && cleanText(source.metadata?.recurrence_group_id) ? laterRecurringExpenses(source) : [];
      facts = [fact('Date', shortDate(row.at)), fact(term('recipient'), cleanText(source.payee_ref?.name, source.vendor_ref?.name)), fact('Status', titleText(row.status)), fact('Paid', money(source.paid_cents || 0)), fact(term('expense_list'), targetNames.join(', ')), row.recurring ? fact(term('recurring'), recurrenceLabel(source)) : ''];
      extra = row.receipts.length ? `<div class="mnc-section-label">${escapeHtml(term('receipts'))}</div><div class="mnc-receipt-strip">${row.receipts.map((receipt) => `<button type="button" class="mnc-thumb" data-mnc-open-receipt="${escapeHtml(receipt.id)}" aria-label="${escapeHtml(receiptTitle(receipt))}" data-fm-tooltip="${escapeHtml(`${receiptTitle(receipt)} · ${money(receiptTotal(receipt))}`)}">${receiptImageUrl(receipt) ? `<img loading="lazy" src="${escapeHtml(receiptImageUrl(receipt))}" alt="">` : '<i class="fas fa-receipt"></i>'}</button>`).join('')}</div>` : '';
      if (manage && modal.action === 'pay') extra += payExpenseFormHtml(row, open);
      else if (manage) foot = `${canRemove ? `<button type="button" class="mnc-btn danger mnc-spacer" data-mnc-delete-expense="${escapeHtml(row.id)}" ${busyAttr()}><i class="fas fa-trash"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_f643f568915438","Remove") ?? "Remove")}</button>` : ''}
        ${canRemove && later.length ? `<button type="button" class="mnc-btn danger" data-mnc-delete-recurring="${escapeHtml(row.id)}" ${busyAttr()} data-fm-tooltip="${escapeHtml(`Also removes ${later.length} later unpaid ${later.length === 1 ? 'one' : 'ones'}`)}"><i class="fas fa-repeat"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_7dcf0ac7ea70a7","Remove this and later") ?? "Remove this and later")}</button>` : ''}
        ${open ? `<button type="button" class="mnc-btn primary" data-mnc-item-action="pay" ${busyAttr()}><i class="fas fa-paper-plane"></i>${((v1) => globalThis.PlatformLanguage?.htmlText("money","m_e1a3489698dc61",`Pay ${v1}`,{v1}) ?? `Pay ${v1}`)(escapeHtml(money(open)))}</button>` : ''}`;
    } else if (row.kind === 'invoice') {
      const status = statusClass(source.status || 'draft');
      facts = [fact('Issued', shortDate(source.issue_date)), fact('Due', shortDate(source.due_date)), fact('Status', titleText(row.status)), fact('Balance due', money(source.balance_due_cents ?? source.total_cents)), source.render_paid_in_full === true ? fact('PDF', 'Paid in full') : ''];
      extra = (source.line_items || []).length ? `<div class="mnc-lines">${(source.line_items || []).map((item) => `<div><span>${escapeHtml(item.description || 'Item')}</span><strong>${escapeHtml(money(item.amount_cents || 0))}</strong></div>`).join('')}</div>` : '';
      foot = `<a class="mnc-btn mnc-spacer" href="${escapeHtml(rootWindow.PaymentsAPI?.invoices?.pdfUrl?.(orgId(), row.id) || '#')}"><i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_2440c46d7ac5f3","PDF") ?? "PDF")}</a>
        ${manage ? `<button type="button" class="mnc-btn" data-mnc-invoice-email-existing="${escapeHtml(row.id)}" ${busyAttr()}><i class="fas fa-envelope"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_5d2b9327181e33","Email") ?? "Email")}</button>` : ''}
        ${manage && !['paid', 'due', 'overdue'].includes(status) ? `<button type="button" class="mnc-btn primary" data-mnc-invoice-due="${escapeHtml(row.id)}" ${busyAttr()} data-fm-tooltip="Publish to the customer portal for payment"><i class="fas fa-calendar-check"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_4ab97a813f8f30","Mark Due") ?? "Mark Due")}</button>` : ''}`;
    }
    const notes = cleanText(source.notes) ? `<p class="mnc-note">${escapeHtml(source.notes)}</p>` : '';
    const body = `${hero}<div class="mnc-facts">${facts.filter(Boolean).join('')}</div>${notes}${extra}`;
    return modalFrame({ title:row.title, icon:row.icon, body, foot, size:row.kind === 'invoice' ? 'wide' : '' });
  }

  function refundFormHtml(row, available){
    return `<form class="mnc-sub-panel" data-mnc-refund-form data-payment-id="${escapeHtml(row.id)}"><strong>${(globalThis.PlatformLanguage?.htmlText("money","m_aeef17228560b9","Refund") ?? "Refund")}</strong><div class="mnc-form">
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2b8c3448fa87a1","Amount") ?? "Amount")}</span><input class="mnc-input" name="amount" type="number" min="0" step="0.01" value="${escapeHtml((available / 100).toFixed(2))}" required></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_6480ed19528b5a","Reason") ?? "Reason")}</span><input class="mnc-input" name="reason" type="text" value="Customer refund"></label>
      <div class="mnc-form-actions"><button type="button" class="mnc-btn" data-mnc-item-action="">${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" class="mnc-btn danger" ${busyAttr()}><i class="fas fa-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_5142397f39ed11","Record Refund") ?? "Record Refund")}</button></div>
    </div></form>`;
  }

  function reallocateFormHtml(row){
    return `<form class="mnc-sub-panel" data-mnc-reallocate-form data-payment-id="${escapeHtml(row.id)}"><strong>${(globalThis.PlatformLanguage?.htmlText("money","m_f9a5679a38ff8e","Reallocate ") ?? "Reallocate ")}<i class="fas fa-circle-info mnc-help" tabindex="0" data-fm-tooltip="Enter the amount to apply to each scheduled payment. Blank rows are ignored."></i></strong>
      ${obligations().map((item) => `<div class="mnc-alloc-row"><label class="mnc-form"><span style="font-size:12px;font-weight:700">${escapeHtml(item.label || 'Payment')} · ${escapeHtml(money(item.amount_cents || 0))}</span><input class="mnc-input" name="alloc:${escapeHtml(item.id)}" type="number" min="0" step="0.01" placeholder="0.00"></label><span class="mnc-status ${statusClass(item.status || 'scheduled')}">${escapeHtml(titleText(item.status || 'scheduled'))}</span></div>`).join('') || `<div class="mnc-empty">${(globalThis.PlatformLanguage?.htmlText("money","m_54006129c09b01","No scheduled payments.") ?? "No scheduled payments.")}</div>`}
      <div class="mnc-form-actions"><button type="button" class="mnc-btn" data-mnc-item-action="">${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" class="mnc-btn primary" ${busyAttr()}><i class="fas fa-diagram-project"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_265446118d78a1","Save Allocation") ?? "Save Allocation")}</button></div>
    </form>`;
  }

  function payExpenseFormHtml(row, open){
    return `<form class="mnc-sub-panel" data-mnc-disbursement-form data-payable-id="${escapeHtml(row.id)}"><strong>${(globalThis.PlatformLanguage?.htmlText("money","m_f4f42f8c853a8d","Pay") ?? "Pay")}</strong><div class="mnc-form">
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2b8c3448fa87a1","Amount") ?? "Amount")}</span><input class="mnc-input" name="amount" type="number" min="0" step="0.01" value="${escapeHtml((open / 100).toFixed(2))}" required></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_6952fe71f8dc85","Method") ?? "Method")}</span><select class="mnc-select" name="method"><option value="check">${(globalThis.PlatformLanguage?.htmlText("money","m_cc74e4e6c905ec","Check") ?? "Check")}</option><option value="cash">${(globalThis.PlatformLanguage?.htmlText("money","m_f758b041cf8d5c","Cash") ?? "Cash")}</option><option value="ach">${(globalThis.PlatformLanguage?.htmlText("money","m_97ab16559ee9ee","ACH") ?? "ACH")}</option><option value="card">${(globalThis.PlatformLanguage?.htmlText("money","m_dd2dde7989cd96","Card") ?? "Card")}</option><option value="manual">${(globalThis.PlatformLanguage?.htmlText("money","m_4a04382820d2e1","Other") ?? "Other")}</option></select></label>
      <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_de7d6168ae1ad6","Notes") ?? "Notes")}</span><input class="mnc-input" name="notes" type="text"></label>
      <div class="mnc-form-actions"><button type="button" class="mnc-btn" data-mnc-item-action="">${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" class="mnc-btn primary" ${busyAttr()}><i class="fas fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_1a47eb522f1195","Record Payment Out") ?? "Record Payment Out")}</button></div>
    </div></form>`;
  }

  function recurrenceLabel(payable){
    const rule = payable?.metadata?.recurrence || {};
    const frequency = cleanText(rule.frequency);
    if (!frequency) return 'Yes';
    const interval = Math.max(1, Number(rule.interval || 1));
    const unit = { weekly:'week', monthly:'month', yearly:'year' }[frequency] || frequency;
    return `${interval === 1 ? `Every ${unit}` : `Every ${interval} ${unit}s`}${rule.until ? ` until ${shortDate(rule.until)}` : ''}`;
  }

  function laterRecurringExpenses(payable){
    const group = cleanText(payable?.metadata?.recurrence_group_id);
    const from = Date.parse(cleanText(payable?.due_at)) || 0;
    return payables().filter((item) => item.id !== payable.id
      && cleanText(item.metadata?.recurrence_group_id) === group
      && (Date.parse(cleanText(item.due_at)) || 0) > from
      && cents(item.paid_cents) === 0
      && !['paid', 'void'].includes(cleanText(item.status)));
  }

  function receiptReviewHtml(){
    const review = state.receiptReview;
    if (review.phase === 'uploading') return modalFrame({ title:(globalThis.PlatformLanguage?.text("money","m_c1767dcd832c57","Reading purchase document") ?? "Reading purchase document"), icon:'fa-receipt', body:`<div class="mnc-receipt-loading"><i class="fas fa-circle-notch fa-spin"></i><div>Pulling totals and purchase details…</div><span class="mnc-muted">${escapeHtml(review.fileName || term('receipt'))}</span></div>`, attrs:'data-mnc-receipt-modal' });
    if (review.phase === 'error') return modalFrame({ title:(globalThis.PlatformLanguage?.text("money","m_c9b0194ff9817b","Receipt upload needs attention") ?? "Receipt upload needs attention"), icon:'fa-triangle-exclamation', body:`<div class="mnc-receipt-loading"><div>${escapeHtml(review.error || 'Could not process this file.')}</div></div>`, foot:'<button type="button" class="mnc-btn" data-mnc-receipt-close>Close</button>', attrs:'data-mnc-receipt-modal' });
    const receipt = review.receipt || {};
    const draft = state.receiptDrafts[cleanText(receipt.id)] || null;
    const settings = receiptSettings();
    const done = receiptApplied(receipt);
    const attributed = Array.isArray(receipt.attributed_target_keys) ? receipt.attributed_target_keys : [];
    const selected = new Set(draft ? draft.target_keys : attributed.length ? attributed : settings.auto_categorize ? (receipt.suggested_target_keys || []) : []);
    const targets = [
      ...(expenseData().targets || []).filter((target) => target?.receipt_attribution_enabled !== false),
      ...categoryTargets().filter((target) => !target?.hidden || selected.has(target.target_key))
    ];
    const lines = Array.isArray(receipt.extraction?.line_items) ? receipt.extraction.line_items : [];
    const warnings = done ? [] : (Array.isArray(receipt.extraction?.warnings) ? receipt.extraction.warnings : []);
    const manage = canManageMoney();
    const reviewDisabled = !manage || moneyMutationBusy() ? 'disabled' : '';
    const value = (key, fallback) => escapeHtml(draft ? cleanText(draft[key]) : cleanText(fallback));
    const reimburseId = draft ? cleanText(draft.reimburse_user) : cleanText(receipt.reimbursement?.payee_ref?.id);
    const order = Array.isArray(review.order) ? review.order : [];
    const position = order.indexOf(cleanText(receipt.id));
    const left = receipts().filter((item) => order.includes(cleanText(item.id)) && !receiptApplied(item)).length;
    const appliedTo = attributed.map(expenseTargetTitle).filter(Boolean);
    const nextTodo = done ? null : nextReceiptToApply(receipt.id, order);
    const optional = (required) => required ? '' : ` <span class="mnc-optional">${(globalThis.PlatformLanguage?.htmlText("money","m_82710819dd8da8","(optional)") ?? "(optional)")}</span>`;
    const originalUrl = rootWindow.PaymentsAPI?.receipts?.fileUrl?.(orgId(), receipt.id) || receipt.file_url || '';
    const nav = order.length > 1 ? `<button type="button" class="mnc-btn small icon" data-mnc-receipt-move="-1" aria-label="${escapeHtml((globalThis.PlatformLanguage?.text("money","m_77c08e212dd0d0","Previous receipt") ?? "Previous receipt"))}" data-fm-tooltip="${escapeHtml((globalThis.PlatformLanguage?.text("money","m_277dbeb30b6e26","Previous (←)") ?? "Previous (←)"))}"><i class="fas fa-chevron-left"></i></button><span data-fm-tooltip="${escapeHtml(left ? ((v0) => globalThis.PlatformLanguage?.text("money","m_c2c8ded82609ff",`${v0} still to apply`,{v0}) ?? `${v0} still to apply`)(left) : (globalThis.PlatformLanguage?.text("money","m_052261419f39c5","All applied") ?? "All applied"))}">${position + 1} / ${order.length}</span><button type="button" class="mnc-btn small icon" data-mnc-receipt-move="1" aria-label="${escapeHtml((globalThis.PlatformLanguage?.text("money","m_b4f6c3430f3ec3","Next receipt") ?? "Next receipt"))}" data-fm-tooltip="${escapeHtml((globalThis.PlatformLanguage?.text("money","m_f9183b5949f35f","Next (→)") ?? "Next (→)"))}"><i class="fas fa-chevron-right"></i></button>` : '';
    const badge = done
      ? `<span class="mnc-receipt-badge done" data-mnc-receipt-state="applied"><i class="fas fa-circle-check"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_8ff232d529b55f","Applied") ?? "Applied")}</span></span>`
      : `<span class="mnc-receipt-badge todo" data-mnc-receipt-state="open"><i class="fas fa-circle-exclamation"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_e56705d557914c","Not applied") ?? "Not applied")}</span></span>`;
    return `<div data-fm-window-backdrop="off" class="mnc-modal-shade" data-mnc-modal-shade><form class="mnc-modal mnc-receipt-screen" data-mnc-receipt-apply data-receipt-id="${escapeHtml(receipt.id)}" role="dialog" aria-modal="true" aria-label="${escapeHtml(receiptTitle(receipt))}" novalidate>
      <div class="mnc-modal-head"><div><span class="mnc-thumb" aria-hidden="true"><i class="fas fa-receipt"></i></span><strong>${escapeHtml(receiptTitle(receipt))}</strong>${badge}</div><div class="mnc-receipt-nav">${order.length > 1 ? `<span class="mnc-receipt-left${left ? '' : ' done'}">${escapeHtml(left ? `${left} to review` : 'All reviewed')}</span>` : ''}${nav}<button type="button" class="mnc-btn small icon" data-mnc-receipt-close aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_3742924668fb10","Close") ?? "Close")}" ${state.saving ? 'disabled' : ''}><i class="fas fa-xmark"></i></button></div></div>
      ${receiptFilmHtml(order, cleanText(receipt.id))}
      <div class="mnc-receipt-screen-body"><div class="mnc-receipt-preview" data-mnc-receipt-preview>${receiptPreviewHtml(receipt)}</div><div class="mnc-receipt-panel">
        ${done ? `<div class="mnc-receipt-done"><i class="fas fa-circle-check"></i><div>${escapeHtml(appliedTo.length ? ((v0) => globalThis.PlatformLanguage?.text("money","m_515c966dfe8109",`Applied to ${v0}`,{v0}) ?? `Applied to ${v0}`)(appliedTo.join(', ')) : (globalThis.PlatformLanguage?.text("money","m_8ff232d529b55f","Applied") ?? "Applied"))}<small>${escapeHtml(receipt.applied_at ? `${dateTime(receipt.applied_at)} · ` : '')}${escapeHtml((globalThis.PlatformLanguage?.text("money","m_3c338fa271d5a5","Change anything below and save.") ?? "Change anything below and save."))}</small></div></div>` : ''}
        ${receipt.duplicate_of_receipt_id && !done ? `<label class="mnc-alert"><input type="checkbox" name="confirm_duplicate" value="yes" ${draft?.confirm_duplicate ? 'checked' : ''} ${reviewDisabled}>${(globalThis.PlatformLanguage?.htmlText("money","m_4ff2334846d39b","This file matches an existing receipt. Confirm it is a separate expense before applying.") ?? "This file matches an existing receipt. Confirm it is a separate expense before applying.")}</label>` : ''}
        ${warnings.length ? `<div class="mnc-alert">${escapeHtml(warnings.join(' '))}</div>` : ''}
        <div class="mnc-form">
          <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_9403c7637d4905","Total") ?? "Total")}</span><input class="mnc-input" name="total" type="number" min="0" step="0.01" inputmode="decimal" value="${draft ? value('total') : escapeHtml(receipt.total_cents ? (receipt.total_cents / 100).toFixed(2) : '')}" required ${reviewDisabled}></label>
          <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_f3cb225c1c3e0a","Purchase Date") ?? "Purchase Date")}${optional(settings.require_date)}</span><input class="mnc-input" name="purchase_date" type="date" data-picker-near value="${value('purchase_date', receipt.purchase_date)}" ${settings.require_date ? 'required' : ''} ${reviewDisabled}></label>
          <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2d11bf79588d5e","Purchase Time") ?? "Purchase Time")}${optional(settings.require_time)}</span><input class="mnc-input" name="purchase_time" type="time" step="60" data-picker-near value="${value('purchase_time', cleanText(receipt.purchase_time).slice(0, 5))}" ${settings.require_time ? 'required' : ''} ${reviewDisabled}></label>
          <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_8b8d7106c3c872","Reimburse to ") ?? "Reimburse to ")}<i class="fas fa-circle-info mnc-help" tabindex="0" data-fm-tooltip="Optional: someone who paid out of pocket. A reimbursement is added to the ledger."></i></span>
            <select class="mnc-select" name="reimburse_user" data-mnc-reimburse-select ${reviewDisabled}>
              <option value="">${(globalThis.PlatformLanguage?.htmlText("money","m_79d4145b0d2889","No reimbursement") ?? "No reimbursement")}</option>
              ${(state.orgUsers || []).map((user) => `<option value="${escapeHtml(user.id)}" ${reimburseId === user.id ? 'selected' : ''}>${escapeHtml(user.name)}</option>`).join('')}
              <option value="__other__" ${reimburseId === '__other__' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("money","m_b0d2b8a6eddf50","Other person…") ?? "Other person…")}</option>
            </select></label>
          <label class="wide" data-mnc-reimburse-other ${reimburseId === '__other__' ? '' : 'hidden'}><span>${(globalThis.PlatformLanguage?.htmlText("money","m_5875991c412359","Person to pay back") ?? "Person to pay back")}</span><input class="mnc-input" name="reimburse_other_name" type="text" value="${value('reimburse_other_name', '')}" placeholder="${(globalThis.PlatformLanguage?.htmlText("money","m_8cf345002184e5","Name") ?? "Name")}" ${reviewDisabled}></label>
        </div>
        ${lines.length ? `<details class="mnc-receipt-lines"><summary>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("money","m_c2957dd4e77e96",`${v0} extracted line item${v1}`,{v0,v1}) ?? `${v0} extracted line item${v1}`)(lines.length,lines.length === 1 ? '' : 's')}</summary>${lines.slice(0, 30).map((line) => `<div><span>${escapeHtml(line.description || 'Line item')}</span><strong>${money(line.total_cents || 0)}</strong></div>`).join('')}</details>` : ''}
        <div class="mnc-receipt-targets"><div class="mnc-section-label"><span>${((v17) => globalThis.PlatformLanguage?.htmlText("money","m_3c334ae999e449",`Apply to ${v17} `,{v17}) ?? `Apply to ${v17} `)(escapeHtml(term('expense_lists').toLowerCase()))}<i class="fas fa-circle-info mnc-help" tabindex="0" data-fm-tooltip="${escapeHtml(settings.auto_categorize ? (globalThis.PlatformLanguage?.text("money","m_2fc0291fcdab0c","Suggested from the total. Select every list this document covers.") ?? "Suggested from the total. Select every list this document covers.") : (globalThis.PlatformLanguage?.text("money","m_ea60a46b85d56e","Select every list this document covers.") ?? "Select every list this document covers."))}"></i></span></div>
        ${targets.map((target) => { const category = target.source_type === 'expense_category'; return `<label class="mnc-receipt-target-choice"${category ? ' data-mnc-receipt-category' : ''}><input type="checkbox" name="target_key" value="${escapeHtml(target.target_key)}" ${selected.has(target.target_key) ? 'checked' : ''} ${reviewDisabled}><span><strong>${escapeHtml(targetTitle(target))}</strong><span>${category ? (globalThis.PlatformLanguage?.htmlText("money","m_c478c1907a4d4f","Category") ?? "Category") : escapeHtml(titleText(target.resource_type || 'other'))}</span></span>${category ? '' : `<strong>${money(target.projected_cents || 0)}</strong>`}</label>`; }).join('') || `<div class="mnc-empty">${((v0) => globalThis.PlatformLanguage?.htmlText("money","m_2076b6166d76ad",`No ${v0} yet.`,{v0}) ?? `No ${v0} yet.`)(escapeHtml(term('expense_lists').toLowerCase()))}</div>`}
        </div>
      </div></div>
      <div class="mnc-modal-foot">${manage ? `<button type="button" class="mnc-btn danger" data-mnc-void-receipt="${escapeHtml(receipt.id)}" ${busyAttr()}><i class="fas fa-ban"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_ce16922c5208b8","Void") ?? "Void")}</button>` : ''}<a class="mnc-btn mnc-spacer" href="${escapeHtml(originalUrl || '#')}" target="_blank" rel="noopener"><i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_7211fc5d40302a","Original") ?? "Original")}</a>${manage ? `<button type="submit" class="mnc-btn primary" data-mnc-receipt-submit ${moneyMutationBusy() || !targets.length ? 'disabled' : ''}><i class="fas fa-check"></i>${done ? escapeHtml((globalThis.PlatformLanguage?.text("money","m_1d368860f0287e","Save changes") ?? "Save changes")) : nextTodo ? escapeHtml('Apply & next') : (globalThis.PlatformLanguage?.htmlText("money","m_f1a988cdd500c6","Apply Receipt") ?? "Apply Receipt")}</button>` : ''}</div>
    </form></div>`;
  }

  // The file beside the form: an image as is, a PDF in a frame once fetched (the receipt file route answers with
  // a download), anything else as an icon with the original to open.
  function receiptPreviewHtml(receipt){
    const type = receiptContentType(receipt);
    const name = cleanText(receipt?.file?.file_name);
    const inline = cleanText(rootWindow.PaymentsAPI?.receipts?.fileUrl?.(orgId(), receipt.id, { inline:true }));
    if (type.startsWith('image/') && inline) return `<img src="${escapeHtml(inline)}" alt="${escapeHtml(receiptTitle(receipt))}">`;
    if ((type.includes('pdf') || name.toLowerCase().endsWith('.pdf')) && inline) return `<div class="mnc-receipt-file" data-mnc-receipt-pdf="${escapeHtml(inline)}"><i class="fas fa-circle-notch fa-spin"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_1d41c6e4a787b2","Loading PDF…") ?? "Loading PDF…")}</span></div>`;
    return `<div class="mnc-receipt-file"><i class="fas fa-file-lines"></i><strong>${escapeHtml(name || receiptTitle(receipt))}</strong><span>${(globalThis.PlatformLanguage?.htmlText("money","m_86f098a8f511a9","No preview for this file type.") ?? "No preview for this file type.")}</span>${inline ? `<a href="${escapeHtml(inline)}" target="_blank" rel="noopener">${(globalThis.PlatformLanguage?.htmlText("money","m_4ba7f2cffb9394","Open file") ?? "Open file")}</a>` : ''}</div>`;
  }

  let receiptPdfUrl = '';
  function releaseReceiptPdf(){
    if (receiptPdfUrl) URL.revokeObjectURL(receiptPdfUrl);
    receiptPdfUrl = '';
  }
  async function loadReceiptPdf(layer){
    releaseReceiptPdf();
    const holder = layer.querySelector('[data-mnc-receipt-pdf]');
    if (!holder) return;
    const url = cleanText(holder.dataset.mncReceiptPdf);
    try {
      const response = await fetch(url, { credentials:'include' });
      if (!response.ok) throw new Error(String(response.status));
      const blob = await response.blob();
      if (!holder.isConnected) return;
      receiptPdfUrl = URL.createObjectURL(blob.type === 'application/pdf' ? blob : new Blob([blob], { type:'application/pdf' }));
      const frame = document.createElement('iframe');
      frame.src = receiptPdfUrl;
      frame.title = (globalThis.PlatformLanguage?.text("money","m_8387f77c976f30","Receipt PDF") ?? "Receipt PDF");
      holder.replaceWith(frame);
    } catch (_) {
      if (holder.isConnected) holder.innerHTML = `<i class="fas fa-file-pdf"></i><strong>${(globalThis.PlatformLanguage?.htmlText("money","m_fd2d77217bda32","PDF preview could not be loaded.") ?? "PDF preview could not be loaded.")}</strong><a href="${escapeHtml(url)}" target="_blank" rel="noopener">${(globalThis.PlatformLanguage?.htmlText("money","m_4ba7f2cffb9394","Open file") ?? "Open file")}</a>`;
    }
  }

  function receiptBatchHtml(){
    const batch = state.receiptBatch;
    const targets = Array.isArray(expenseData().targets) ? expenseData().targets : [];
    const ready = batch.items.filter((item) => item.status === 'ready').length;
    const failed = batch.items.filter((item) => item.status === 'error').length;
    const working = batch.items.length - ready - failed;
    const rows = batch.items.map((item) => {
      const receipt = item.receipt || {};
      const suggested = new Set(receipt.suggested_target_keys || []);
      const matches = targets.filter((target) => suggested.has(target.target_key)).map((target) => target.title || term('expense_list'));
      const status = item.status || 'queued';
      const icon = status === 'ready' ? 'fa-check' : status === 'error' ? 'fa-triangle-exclamation' : status === 'uploading' ? 'fa-circle-notch fa-spin' : 'fa-clock';
      const title = cleanText(receipt.title, receipt.extraction?.vendor_name, item.file_name, 'Receipt');
      const detail = status === 'ready'
        ? `${receipt.total_cents ? money(receipt.total_cents) : 'Total needs review'}${receipt.purchase_date ? ` · ${shortDate(receipt.purchase_date)}` : ''}`
        : status === 'error' ? item.error : status === 'uploading' ? 'Reading this file…' : 'Waiting';
      const match = status === 'ready' ? (matches.length ? `Suggested match: ${matches.join(', ')}` : '') : '';
      return `<div class="mnc-batch-item ${escapeHtml(status)}"><span class="mnc-batch-icon"><i class="fas ${icon}"></i></span><div class="mnc-batch-copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(detail)}</span>${match ? `<span class="mnc-batch-match"><i class="fas fa-wand-magic-sparkles"></i> ${escapeHtml(match)}</span>` : ''}</div>${status === 'ready' ? `<button type="button" class="mnc-btn small" data-mnc-batch-review="${escapeHtml(receipt.id)}"><i class="fas fa-code-compare"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_e3fbd46ed1ed15","Match") ?? "Match")}</button>` : ''}</div>`;
    }).join('');
    const body = `<div class="mnc-batch-summary"><i class="fas ${working ? 'fa-circle-notch fa-spin' : 'fa-layer-group'}"></i><span>${((v1,v2,v3) => globalThis.PlatformLanguage?.htmlText("money","m_68ffed54b5366b",`${v1} ready · ${v2} processing${v3}`,{v1,v2,v3}) ?? `${v1} ready · ${v2} processing${v3}`)(ready,working,failed ? ` · ${failed} failed` : '')}</span></div>${rows}`;
    return `<div data-fm-window-backdrop="off" class="mnc-modal-shade" data-mnc-modal-shade><div class="mnc-modal wide" role="dialog" aria-modal="true" aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_5377fab7a5079b","Match uploaded receipts") ?? "Match uploaded receipts")}"><div class="mnc-modal-head"><div><span class="mnc-thumb" aria-hidden="true"><i class="fas fa-receipt"></i></span><strong>${(globalThis.PlatformLanguage?.htmlText("money","m_5377fab7a5079b","Match uploaded receipts") ?? "Match uploaded receipts")}</strong></div><button type="button" class="mnc-btn small icon" data-mnc-batch-close aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_8f1a129fd1f30c","Close batch") ?? "Close batch")}"><i class="fas fa-xmark"></i></button></div><div class="mnc-modal-body">${body}</div></div></div>`;
  }

  /**
   * Money dialogs on a phone (the tab no wider than 640 px) are trays rising from the bottom (GP-4), like the
   * platform's phone sheets: tapping the page above one or dragging its top down puts it away, and its close
   * buttons slide it down. Elsewhere they open and close in place. dismissible() says whether a tap outside or a
   * drag may close it; dismiss() is for its own close buttons and always closes.
   */
  function bindTray(shade, close, options = {}){
    const sheet = shade?.querySelector('.mnc-modal');
    if (!sheet) return { dismiss:close };
    const dismissible = options.dismissible || (() => true);
    const tray = () => (rootNode()?.clientWidth || innerWidth) <= 640;
    const still = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || typeof sheet.animate !== 'function';
    if (options.opening) sheet.classList.add('mnc-tray-in');
    sheet.toggleAttribute('data-mnc-tray-drag', dismissible());
    let leaving = false;
    function dismiss(){
      if (leaving) return;
      if (!tray() || still()) { close(); return; }
      leaving = true;
      const from = getComputedStyle(sheet).transform;
      sheet.animate([{ transform:from === 'none' ? 'translateY(0)' : from }, { transform:'translateY(100%)' }], { duration:220, easing:'cubic-bezier(.4,0,1,1)', fill:'forwards' });
      shade.animate([{ opacity:1 }, { opacity:0 }], { duration:220, fill:'forwards' }).onfinish = () => close();
    }
    shade.addEventListener('mousedown', (event) => {
      if (event.target === shade && dismissible()) dismiss();
    });
    sheet.addEventListener('pointerdown', (event) => {
      if (leaving || !tray() || !dismissible() || (event.button || 0) !== 0) return;
      if (event.target.closest('button,input,a,select,textarea,label,[tabindex]')) return;
      if (event.clientY - sheet.getBoundingClientRect().top > 72) return;
      const startY = event.clientY;
      let dy = 0, lastY = startY, lastAt = event.timeStamp, speed = 0;
      try { sheet.setPointerCapture(event.pointerId); } catch (e) {}
      const move = (next) => {
        dy = Math.max(0, next.clientY - startY);
        speed = (next.clientY - lastY) / Math.max(1, next.timeStamp - lastAt);
        lastY = next.clientY;
        lastAt = next.timeStamp;
        sheet.style.transform = dy ? `translateY(${dy}px)` : '';
        shade.style.backgroundColor = `rgba(16,24,40,${(.42 * Math.max(0, 1 - dy / Math.max(1, sheet.offsetHeight))).toFixed(3)})`;
      };
      const end = (next) => {
        sheet.removeEventListener('pointermove', move);
        sheet.removeEventListener('pointerup', end);
        sheet.removeEventListener('pointercancel', end);
        if (next.type === 'pointerup' && (dy > Math.min(140, sheet.offsetHeight * .25) || (speed > .5 && dy > 24))) { dismiss(); return; }
        shade.style.removeProperty('background-color');
        sheet.style.removeProperty('transform');
        if (dy && !still()) sheet.animate([{ transform:`translateY(${dy}px)` }, { transform:'none' }], { duration:200, easing:'cubic-bezier(.2,.8,.2,1)' });
      };
      sheet.addEventListener('pointermove', move);
      sheet.addEventListener('pointerup', end);
      sheet.addEventListener('pointercancel', end);
    });
    return { dismiss };
  }

  function bindModal(layer, opening = false){
    const manage = canManageMoney();
    const tray = bindTray(layer.querySelector('[data-mnc-modal-shade]'), closeModal, {
      opening,
      dismissible:() => !state.receiptBatch && !state.receiptReview && !(state.modal?.type === 'take_payment' && moneyMutationBusy())
    });
    layer.querySelectorAll('[data-mnc-modal-close]').forEach((button) => button.addEventListener('click', () => {
      if (button.hasAttribute('data-mnc-autopay-cancel')) state.autopayError = '';
      tray.dismiss();
    }));
    layer.querySelectorAll('[data-mnc-add-action]').forEach((button) => button.addEventListener('click', () => runAddAction(cleanText(button.dataset.mncAddAction))));
    layer.querySelector('[data-mnc-invoice-setup]')?.addEventListener('click', () => { if (canSetUpPayments() && !moneyMutationBusy()) startPaymentSetup(); });
    layer.querySelectorAll('[data-mnc-item-action]').forEach((button) => button.addEventListener('click', () => {
      if (!state.modal) return;
      state.modal = { ...state.modal, action:cleanText(button.dataset.mncItemAction) };
      renderModal({ force:true });
    }));
    layer.querySelectorAll('[data-mnc-open-receipt]').forEach((button) => button.addEventListener('click', () => openReceiptViewer(button.dataset.mncOpenReceipt)));
    layer.querySelectorAll('[data-mnc-print-receipt]').forEach((button) => button.addEventListener('click', () => printReceipt({ id:button.dataset.mncPrintReceipt })));
    layer.querySelector('[data-mnc-batch-close]')?.addEventListener('click', () => {
      state.receiptBatch = null;
      renderModal({ force:true });
    });
    layer.querySelectorAll('[data-mnc-batch-review]').forEach((button) => button.addEventListener('click', () => {
      const receipt = state.receiptBatch?.items?.find((item) => cleanText(item.receipt?.id) === cleanText(button.dataset.mncBatchReview))?.receipt;
      if (!receipt) return;
      state.receiptBatch = null;
      openReceiptReview(receipt);
    }));
    layer.querySelectorAll('[data-mnc-receipt-close]').forEach((button) => button.addEventListener('click', () => closeReceiptReview()));
    layer.querySelectorAll('[data-mnc-receipt-move]').forEach((button) => button.addEventListener('click', () => {
      moveReceipt(Number(button.dataset.mncReceiptMove), `[data-mnc-receipt-move="${button.dataset.mncReceiptMove}"]`);
    }));
    layer.querySelectorAll('[data-mnc-receipt-jump]').forEach((button) => button.addEventListener('click', () => jumpToReceipt(button.dataset.mncReceiptJump)));
    const film = layer.querySelector('[data-mnc-film]');
    const onFilm = film?.querySelector('.mnc-film-item.on');
    if (film && onFilm) film.scrollLeft = Math.max(0, onFilm.offsetLeft - (film.clientWidth - onFilm.offsetWidth) / 2);
    const receiptForm = layer.querySelector('[data-mnc-receipt-apply]');
    if (receiptForm) {
      const markDirty = () => { receiptForm.dataset.dirty = '1'; };
      receiptForm.addEventListener('input', markDirty);
      receiptForm.addEventListener('change', markDirty);
      if (state.receiptDrafts[cleanText(receiptForm.dataset.receiptId)]) markDirty();
      void loadReceiptPdf(layer);
    }
    layer.querySelector('[data-mnc-report-form]')?.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!manage || moneyMutationBusy()) return;
      const data = new FormData(event.currentTarget);
      void generateMoneyReport({ template_id:cleanText(data.get('template_id')), period_from:cleanText(data.get('period_from')), period_to:cleanText(data.get('period_to')) });
    });
    if (!manage) return;
    layer.querySelector('[data-mnc-payment-form]')?.addEventListener('submit', submitPayment);
    const expenseForm = layer.querySelector('[data-mnc-payable-form]');
    expenseForm?.addEventListener('submit', submitPayable);
    expenseForm?.querySelector('[data-mnc-repeat]')?.addEventListener('change', (event) => {
      const until = expenseForm.querySelector('[data-mnc-repeat-until]');
      if (until) until.hidden = !cleanText(event.target.value);
      const input = until?.querySelector('input');
      if (input) input.required = !!cleanText(event.target.value);
    });
    layer.querySelector('[data-mnc-refund-form]')?.addEventListener('submit', submitRefund);
    layer.querySelector('[data-mnc-reallocate-form]')?.addEventListener('submit', submitReallocate);
    layer.querySelector('[data-mnc-disbursement-form]')?.addEventListener('submit', submitDisbursement);
    layer.querySelectorAll('[data-mnc-delete-expense]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void removeExpense(button.dataset.mncDeleteExpense); }));
    layer.querySelectorAll('[data-mnc-delete-recurring]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void removeExpense(button.dataset.mncDeleteRecurring, { later:true }); }));
    layer.querySelectorAll('[data-mnc-clear-payment]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void clearPaymentAction(button.dataset.mncClearPayment); }));
    layer.querySelectorAll('[data-mnc-unclear-payment]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void unclearPaymentAction(button.dataset.mncUnclearPayment); }));
    layer.querySelectorAll('[data-mnc-invoice-due]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void markInvoiceDueNow(button.dataset.mncInvoiceDue); }));
    layer.querySelectorAll('[data-mnc-void-receipt]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void voidReceipt(button.dataset.mncVoidReceipt); }));
    layer.querySelectorAll('[data-mnc-set-actual]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void editExpenseActual(button); }));
    layer.querySelectorAll('[data-mnc-invoice-email-existing]').forEach((button) => button.addEventListener('click', () => openInvoiceEmailModal(layer, { invoiceId:button.dataset.mncInvoiceEmailExisting })));
    if (layer.querySelector('[data-mnc-invoice-flow]')) {
      attachInvoiceFlow(layer);
      layer.querySelector('[data-mnc-invoice-download]')?.addEventListener('click', () => { void generateInvoice(); });
      layer.querySelector('[data-mnc-invoice-email-review]')?.addEventListener('click', () => {
        if (state.invoiceFlow?.handle?.validate?.()) openInvoiceEmailModal(layer, { invoiceFlow:true });
      });
    }
    layer.querySelector('[data-mnc-receipt-apply]')?.addEventListener('submit', submitReceiptApply);
    const reimburseSelect = layer.querySelector('[data-mnc-reimburse-select]');
    if (reimburseSelect) {
      if (state.orgUsers === null) void loadOrgUsers();
      reimburseSelect.addEventListener('change', () => {
        const other = layer.querySelector('[data-mnc-reimburse-other]');
        if (other) other.hidden = reimburseSelect.value !== '__other__';
      });
      enhanceReimburseSelect(reimburseSelect);
    }
    bindSettingsModal(layer);
    bindAutopayModal(layer);
    mountPaymentIntake(layer);
  }

  function bindSettingsModal(layer){
    const list = layer.querySelector('[data-mnc-category-list]');
    if (!list || state.modal?.type !== 'settings') return;
    layer.querySelectorAll('[data-mnc-receipt-setting]').forEach((input) => input.addEventListener('change', () => {
      state.modal.receipts = { ...(state.modal.receipts || receiptSettings()), [input.dataset.mncReceiptSetting]:input.checked };
    }));
    layer.querySelectorAll('[data-mnc-record-required]').forEach((button) => button.addEventListener('click', () => {
      const [kind, field] = cleanText(button.dataset.mncRecordRequired).split(':');
      const required = { ...(state.modal.recordRequired || recordPaymentRequired()) };
      const list = new Set(Array.isArray(required[kind]) ? required[kind] : []);
      if (list.has(field)) list.delete(field); else list.add(field);
      required[kind] = [...list];
      state.modal.recordRequired = required;
      button.setAttribute('aria-pressed', list.has(field) ? 'true' : 'false');
    }));
    const readDraft = () => {
      list.querySelectorAll('[data-mnc-category-row]').forEach((rowNode) => {
        const entry = state.modal.draft[Number(rowNode.dataset.mncCategoryRow)];
        if (!entry) return;
        entry.label = cleanText(rowNode.querySelector('[data-mnc-category-label]')?.value) || entry.label;
        entry.hidden = !rowNode.querySelector('[data-mnc-category-visible]')?.checked;
      });
    };
    layer.querySelector('[data-mnc-category-add]')?.addEventListener('click', () => {
      readDraft();
      state.modal.draft.push({ id:'', label:'', hidden:false, builtIn:false });
      renderModal({ force:true });
      const inputs = rootNode()?.querySelectorAll('[data-mnc-category-label]');
      inputs?.[inputs.length - 1]?.focus();
    });
    list.querySelectorAll('[data-mnc-category-remove]').forEach((button) => button.addEventListener('click', () => {
      readDraft();
      state.modal.draft.splice(Number(button.dataset.mncCategoryRemove), 1);
      renderModal({ force:true });
    }));
    layer.querySelector('[data-mnc-settings-save]')?.addEventListener('click', () => {
      readDraft();
      void saveMoneySettings(state.modal.draft, state.modal.receipts, state.modal.recordRequired);
    });
  }

  function categoryId(label, taken){
    const base = `custom_${cleanText(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'category'}`;
    let id = base;
    for (let index = 2; taken.has(id); index += 1) id = `${base}_${index}`;
    taken.add(id);
    return id;
  }

  async function saveMoneySettings(draft, receiptDraft = receiptSettings(), recordRequired = recordPaymentRequired()){
    if (!canManageMoney() || moneyMutationBusy()) return;
    if (!rootWindow.PlatformAPI?.branchModules?.save) return showToast((globalThis.PlatformLanguage?.text("money","m_405553670d574e","Settings could not be saved.") ?? "Settings could not be saved."), (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
    const taken = new Set(draft.map((entry) => cleanText(entry.id)).filter(Boolean));
    const categories = draft
      .filter((entry) => cleanText(entry.id) || cleanText(entry.label))
      .map((entry) => ({ id:cleanText(entry.id) || categoryId(entry.label, taken), label:cleanText(entry.label, builtInCategoryLabel(entry.id)).slice(0, 60), ...(entry.hidden ? { hidden:true } : {}) }));
    const requestedOrgId = orgId();
    state.saving = true;
    syncBusy();
    try {
      const next = { ...(state.moneySettings || {}), expense_categories:categories, receipts:receiptSettings({ receipts:receiptDraft }), record_payment:{ ...(state.moneySettings?.record_payment || {}), required:recordRequired || {} } };
      const result = await rootWindow.PlatformAPI.branchModules.save(requestedOrgId, branchId(), 'money_settings', next, { kind:'branch_money_settings', source:'project_money_settings' });
      if (requestedOrgId !== orgId()) return;
      state.moneySettings = result?.data || result?.module?.data || next;
      showToast((globalThis.PlatformLanguage?.text("money","m_4c73b46df33b36","Settings saved.") ?? "Settings saved."), (globalThis.PlatformLanguage?.text("money","m_b4e54589824dc5","success") ?? "success"));
      state.modal = null;
      renderAll();
    } catch (error) {
      showToast(error?.message || 'Settings could not be saved.', (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
    } finally {
      state.saving = false;
      syncBusy();
    }
  }

  function bindAutopayModal(layer){
    if (state.modal?.type !== 'autopay') return;
    layer.querySelector('[data-mnc-autopay-enroll]')?.addEventListener('click', () => {
      const methodId = cleanText(layer.querySelector('[data-mnc-autopay-method]')?.value);
      const maxRaw = cleanText(layer.querySelector('[data-mnc-autopay-max]')?.value);
      const maxCents = maxRaw ? centsFromDollars(maxRaw) : 0;
      if (!methodId) return;
      if (!layer.querySelector('[data-mnc-autopay-consent]')?.checked) {
        state.autopayError = 'Confirm the customer agreed to automatic payments first.';
        renderModal({ force:true });
        return;
      }
      void autopayMutate(() => {
        const contact = primaryContact(state.project);
        return rootWindow.PaymentsAPI.autopay.enroll(orgId(), projectId(), {
          saved_method_id: methodId,
          status: 'active',
          customer_authorized: true,
          max_amount_cents: maxCents > 0 ? maxCents : null,
          ...(contact ? { contact_ref: contact } : {})
        });
      });
    });
    layer.querySelector('[data-mnc-autopay-pause]')?.addEventListener('click', () => {
      void autopayMutate(() => rootWindow.PaymentsAPI.autopay.update(orgId(), projectId(), { status: 'paused' }));
    });
    layer.querySelector('[data-mnc-autopay-resume]')?.addEventListener('click', () => {
      void autopayMutate(() => rootWindow.PaymentsAPI.autopay.update(orgId(), projectId(), { status: 'active' }));
    });
    layer.querySelector('[data-mnc-autopay-remove]')?.addEventListener('click', () => {
      void autopayMutate(async () => {
        await rootWindow.PaymentsAPI.autopay.remove(orgId(), projectId());
        return { autopay: null };
      });
    });
  }

  async function autopayMutate(work){
    if (!canManageMoney() || state.autopayBusy) return;
    state.autopayBusy = true;
    state.autopayError = '';
    renderModal({ force:true });
    try {
      const result = await work();
      state.autopay = result && Object.prototype.hasOwnProperty.call(result, 'autopay') ? result.autopay : null;
    } catch (error) {
      state.autopayError = error?.message || 'Autopay change failed.';
    } finally {
      state.autopayBusy = false;
      if (state.modal?.type === 'autopay') renderModal({ force:true });
      renderMain();
    }
  }

  function openReceiptReview(receipt){
    if (receipt?.id) openReceiptViewer(receipt.id, { receipt });
  }

  // GP-109: a receipt opens as one screen, the file beside its review form, from the ledger, an expense's receipts
  // or an upload batch; whether it is applied shows at a glance. ← / → (or the head's arrows) step through the
  // ledger's receipts as listed, keeping unsaved edits per receipt. The open receipt is the route's `receipt`.
  function receiptSettings(settings = state.moneySettings){
    const value = settings?.receipts && typeof settings.receipts === 'object' ? settings.receipts : {};
    return { require_date:value.require_date === true, require_time:value.require_time === true, auto_categorize:value.auto_categorize !== false };
  }

  function receiptApplied(receipt){
    return cleanText(receipt?.status).toLowerCase() === 'applied';
  }

  // Wherever a receipt is opened, the arrows walk the review's order: not applied first, newest first.
  function receiptSequence(receiptId){
    const order = reviewOrder();
    return order.includes(receiptId) ? order : [receiptId, ...order];
  }

  function routeReceipt(id, history){
    rootWindow.Portal?.navigation?.[history]?.({ receipt:id || null }, { source:`money-receipt-${history}`, ownedKeys:['receipt'] });
  }

  function openReceiptViewer(receiptId, options = {}){
    const id = cleanText(receiptId);
    const receipt = options.receipt || receipts().find((item) => cleanText(item.id) === id);
    if (!receipt) return false;
    state.receiptOperationSequence += 1;
    state.receiptBatch = null;
    state.receiptReview = { phase:'ready', receipt, order:Array.isArray(options.order) && options.order.includes(id) ? options.order : receiptSequence(id) };
    state.receiptViewer = { receiptId:() => cleanText(state.receiptReview?.receipt?.id), close:closeReceiptReview };
    renderModal({ force:true });
    // The screen is open before the route names it, so the route handler sees it and does not open another.
    if (!options.fromRoute) routeReceipt(id, 'push');
    return true;
  }

  function closeReceiptReview({ fromRoute = false, force = false } = {}){
    if (state.saving && !fromRoute && !force) return;
    state.receiptOperationSequence += 1;
    state.receiptReview = null;
    state.receiptViewer = null;
    state.receiptDrafts = {};
    releaseReceiptPdf();
    renderModal({ force:true });
    if (!fromRoute && cleanText(rootWindow.Portal?.navigation?.read?.()?.receipt)) {
      rootWindow.Portal.navigation.backOrClose?.(['receipt'], { receipt:null }, { source:'money-receipt-close' });
    }
  }

  function keepReceiptDraft(){
    const form = rootNode()?.querySelector('[data-mnc-receipt-apply]');
    const id = cleanText(form?.dataset.receiptId);
    if (!form || !id || !form.dataset.dirty) return;
    const data = new FormData(form);
    state.receiptDrafts[id] = {
      total:cleanText(data.get('total')),
      purchase_date:cleanText(data.get('purchase_date')),
      purchase_time:cleanText(data.get('purchase_time')),
      reimburse_user:cleanText(data.get('reimburse_user')),
      reimburse_other_name:cleanText(data.get('reimburse_other_name')),
      confirm_duplicate:data.get('confirm_duplicate') === 'yes',
      target_keys:data.getAll('target_key').map(cleanText).filter(Boolean)
    };
  }

  function moveReceipt(delta, focusSelector = ''){
    const review = state.receiptReview;
    if (review?.phase !== 'ready' || state.saving) return;
    const order = review.order || [];
    const from = order.indexOf(cleanText(review.receipt?.id));
    if (order.length < 2 || from < 0) return;
    keepReceiptDraft();
    for (let step = 1; step < order.length; step += 1) {
      const id = order[(((from + delta * step) % order.length) + order.length) % order.length];
      const receipt = receipts().find((item) => cleanText(item.id) === id);
      if (!receipt) continue;
      state.receiptOperationSequence += 1;
      state.receiptReview = { ...review, receipt };
      renderModal({ force:true });
      routeReceipt(id, 'replace');
      const layer = rootNode()?.querySelector('[data-mnc-modal-layer]');
      (focusSelector && layer?.querySelector(focusSelector) || layer?.querySelector('[data-mnc-receipt-apply]'))?.focus?.({ preventScroll:true });
      return;
    }
  }

  function jumpToReceipt(receiptId){
    const review = state.receiptReview;
    const id = cleanText(receiptId);
    if (review?.phase !== 'ready' || state.saving || id === cleanText(review.receipt?.id)) return;
    const receipt = receipts().find((item) => cleanText(item.id) === id);
    if (!receipt) return;
    keepReceiptDraft();
    state.receiptOperationSequence += 1;
    state.receiptReview = { ...review, receipt };
    renderModal({ force:true });
    routeReceipt(id, 'replace');
  }

  // The next receipt in the review's order still to apply, after `receiptId`; '' when every one is applied.
  function nextReceiptToApply(receiptId, order = state.receiptReview?.order || []){
    const from = order.indexOf(cleanText(receiptId));
    for (let step = 1; step < order.length; step += 1) {
      const id = order[(from + step) % order.length];
      const receipt = receipts().find((item) => cleanText(item.id) === id);
      if (receipt && !receiptApplied(receipt)) return receipt;
    }
    return null;
  }

  function receiptFilmHtml(order, currentId){
    if (order.length < 2) return '';
    return `<div class="mnc-film" data-mnc-film role="group" aria-label="${escapeHtml(term('receipts'))}">${order.map((id) => {
      const receipt = receipts().find((item) => cleanText(item.id) === id);
      if (!receipt) return '';
      const image = receiptImageUrl(receipt);
      const done = receiptApplied(receipt);
      return `<button type="button" class="mnc-film-item${id === currentId ? ' on' : ''}${done ? ' done' : ''}" data-mnc-receipt-jump="${escapeHtml(id)}" aria-current="${id === currentId}" aria-label="${escapeHtml(`${receiptTitle(receipt)}${done ? '' : ', to review'}`)}" data-fm-tooltip="${escapeHtml(`${receiptTitle(receipt)} · ${receiptTotal(receipt) ? money(receiptTotal(receipt)) : '—'}`)}">${image ? `<img loading="lazy" src="${escapeHtml(image)}" alt="">` : '<i class="fas fa-file-lines" aria-hidden="true"></i>'}<span class="mnc-film-dot" aria-hidden="true"></span></button>`;
    }).join('')}</div>`;
  }

  // Arrow keys move between receipts unless they belong to what has focus: a text, number, date or time field, a
  // select, an open select list or date picker.
  function receiptArrowKey(event){
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
    if (state.receiptReview?.phase !== 'ready' || state.receiptBatch) return false;
    const target = event.composedPath?.()[0] || event.target;
    if (target?.closest?.('input:not([type="checkbox"]):not([type="radio"]),textarea,select,[contenteditable="true"],[contenteditable=""],fm-date-time-picker,.fm-select-list-menu')) return false;
    if (target?.isContentEditable || document.querySelector('fm-date-time-picker[popover]')) return false;
    if (rootNode()?.querySelector('.fm-select-list-trigger[aria-expanded="true"]')) return false;
    return true;
  }

  // GP-107: the person picker is the shared select list with a search box, so a large organization is searchable;
  // the select stays in the form as the value. "No reimbursement" and "Other person…" stay listed while searching.
  let selectListLibrary = null;
  function loadSelectList(){
    if (rootWindow.FirstMateSelectList) return Promise.resolve(rootWindow.FirstMateSelectList);
    selectListLibrary ??= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/libraries/select-list/select-list.js?v=20261201-gp422';
      script.onload = () => rootWindow.FirstMateSelectList ? resolve(rootWindow.FirstMateSelectList) : reject(new Error('select-list did not initialize.'));
      script.onerror = () => reject(new Error('select-list could not be loaded.'));
      document.head.append(script);
    }).catch((error) => { selectListLibrary = null; throw error; });
    return selectListLibrary;
  }
  function enhanceReimburseSelect(select){
    loadSelectList().then((library) => {
      if (!select.isConnected || select.hidden) return;
      library.attach(select, {
        items:[...select.options].map((option) => ({ value:option.value, label:option.textContent, pinned:option.value === '' || option.value === '__other__' })),
        label:(globalThis.PlatformLanguage?.text("money","m_8b8d7106c3c872","Reimburse to ") ?? "Reimburse to ").trim(),
        floating:true,
        search:{
          placeholder:(globalThis.PlatformLanguage?.text("money","m_0b00bfad983f3f","Search people") ?? "Search people"),
          empty:(globalThis.PlatformLanguage?.text("money","m_e6261fd56b82c2","No matches") ?? "No matches")
        }
      });
    }).catch(() => {});
  }

  async function loadOrgUsers(){
    if (state.orgUsers !== null) return;
    state.orgUsers = [];
    try {
      const result = await rootWindow.PlatformAPI?.users?.list?.(orgId());
      state.orgUsers = (result?.users || [])
        .filter((user) => user.disabled !== true)
        .map((user) => ({ id:cleanText(user.id), name:cleanText(user.name || user.email || user.id) }))
        .filter((user) => user.id)
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      state.orgUsers = [];
    }
    if (state.receiptReview) renderModal({ force:true });
  }

  async function loadReports(){
    const docsApi = rootWindow.DocumentsAPI;
    if (!docsApi) return;
    try {
      const [result, templatesResult] = await Promise.all([
        docsApi.documents.listForProject(orgId(), projectId(), { document_type:'report' }),
        docsApi.templates.list(orgId(), { document_type:'report' }).catch(() => null)
      ]);
      state.reports = (result?.documents || result?.items || [])
        .filter((doc) => cleanText(doc.document_type) === 'report')
        .sort((a, b) => cleanText(b.created_at).localeCompare(cleanText(a.created_at)));
      state.reportTemplates = (templatesResult?.templates || templatesResult?.items || [])
        .filter((template) => cleanText(template.document_type) === 'report');
    } catch {
      state.reports = [];
    }
    if (state.modal?.type === 'reports') renderModal({ force:true });
  }

  async function generateMoneyReport(options = {}){
    const docsApi = rootWindow.DocumentsAPI;
    if (!docsApi || state.reportGenerating) return;
    state.reportGenerating = true;
    renderModal({ force:true });
    try {
      const templateId = cleanText(options.template_id);
      const templateName = cleanText((state.reportTemplates || []).find((template) => cleanText(template.id) === templateId)?.name) || 'Job Cost Report';
      const periodFrom = cleanText(options.period_from);
      const periodTo = cleanText(options.period_to);
      const periodLabel = periodFrom || periodTo ? ` (${periodFrom || 'start'} – ${periodTo || 'today'})` : '';
      const title = `${templateName}${periodLabel} — ${new Date().toLocaleDateString(globalThis.PlatformLanguage?.formatLocale?.())}`;
      const created = await docsApi.documents.createForProject(orgId(), projectId(), {
        document_type:'report',
        ...(templateId ? { template_id:templateId } : {}),
        title,
        params:{
          report_title:`${templateName}${periodLabel}`,
          ...(periodFrom ? { period_from:periodFrom } : {}),
          ...(periodTo ? { period_to:periodTo } : {})
        }
      });
      const documentId = cleanText(created?.document?.id);
      if (documentId) await docsApi.documents.issue(orgId(), documentId, {});
      showToast((globalThis.PlatformLanguage?.text("money","m_29988dc6646b5b","Report generated.") ?? "Report generated."), (globalThis.PlatformLanguage?.text("money","m_b4e54589824dc5","success") ?? "success"));
      if (documentId) rootWindow.open?.(docsApi.documents.pdfUrl(orgId(), documentId), '_blank', 'noopener');
    } catch (error) {
      showToast(cleanText(error?.message) || 'Report generation failed.', (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
    }
    state.reportGenerating = false;
    state.reports = null;
    renderModal({ force:true });
    void loadReports();
  }

  function findInvoice(id){
    return invoices().find((invoice) => cleanText(invoice.id) === cleanText(id));
  }

  function invoiceEmailModal(invoiceId, paidPresentation = false){
    const invoice = findInvoice(invoiceId) || {};
    const recipient = customerEmail() || cleanText(invoice?.customer?.email);
    return `
      <div data-fm-window-backdrop="off" class="mnc-modal-shade top" data-mnc-invoice-email-modal>
        <form class="mnc-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(invoiceId ? `Email ${invoice.invoice_number || 'Invoice'}` : 'Generate and Email Invoice')}" data-mnc-invoice-email-modal-form data-invoice-id="${String(escapeHtml(invoiceId))}">
          <div class="mnc-modal-head"><div><span class="mnc-thumb" aria-hidden="true"><i class="fas fa-envelope"></i></span><strong>${String(invoiceId ? `Email ${escapeHtml(invoice.invoice_number || 'Invoice')}` : 'Generate and Email Invoice')}</strong></div><button type="button" class="mnc-btn small icon" aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_9fec01010b24a1","Close email invoice") ?? "Close email invoice")}" data-mnc-invoice-email-close><i class="fas fa-xmark"></i></button></div>
          <div class="mnc-modal-body"><div class="mnc-form">
            <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_14b1c9a789a757","Email To") ?? "Email To")}</span><input class="mnc-input" name="recipient" type="email" value="${escapeHtml(recipient)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("money","m_2780de7b9bd16a","customer@example.com") ?? "customer@example.com")}" required></label>
            <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_a16cfd85cfd122","Message") ?? "Message")}</span><textarea class="mnc-input" name="message" rows="3" placeholder="${(globalThis.PlatformLanguage?.htmlText("money","m_7321fe3378912c","Your invoice is attached.") ?? "Your invoice is attached.")}"></textarea></label>
            <label class="wide mnc-check"><input type="checkbox" name="include_portal_link" ${String(paidPresentation ? '' : 'checked')}><span>${((v4) => globalThis.PlatformLanguage?.htmlText("money","m_ef10c2a3c0ee95",`Include the customer portal link${v4}`,{v4}) ?? `Include the customer portal link${v4}`)(paidPresentation ? '' : ' to pay')}</span></label>
          </div></div>
          <div class="mnc-modal-foot"><button type="button" class="mnc-btn" data-mnc-invoice-email-close>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" class="mnc-btn primary" ${busyAttr()}><i class="fas fa-paper-plane"></i> ${String(invoiceId ? 'Send Invoice' : 'Generate & Send')}</button></div>
        </form>
      </div>
    `;
  }

  function openInvoiceEmailModal(layer, options = {}){
    const invoiceId = cleanText(options.invoiceId);
    const paidPresentation = invoiceId
      ? findInvoice(invoiceId)?.render_paid_in_full === true
      : state.invoiceFlow?.handle?.state?.().params?.render_paid_in_full === true;
    layer.querySelector('[data-mnc-invoice-email-modal]')?.remove();
    layer.insertAdjacentHTML('beforeend', invoiceEmailModal(invoiceId, paidPresentation));
    const shade = layer.querySelector('[data-mnc-invoice-email-modal]');
    const tray = bindTray(shade, () => shade?.remove(), { opening:true });
    shade?.querySelectorAll('[data-mnc-invoice-email-close]').forEach((button) => button.addEventListener('click', tray.dismiss));
    shade?.querySelector('[data-mnc-invoice-email-modal-form]')?.addEventListener('submit', (event) => {
      if (invoiceId) void submitInvoiceEmail(event);
      else void submitGeneratedInvoiceEmail(event);
    });
    shade?.querySelector('input[name="recipient"]')?.focus();
  }

  async function uploadLocationContext(){
    const context = {
      client_timezone: Intl.DateTimeFormat(globalThis.PlatformLanguage?.formatLocale?.()).resolvedOptions().timeZone || '',
      timezone_offset_minutes: new Date().getTimezoneOffset(),
      surface: 'project_money',
      route: location.pathname
    };
    if (!navigator.permissions?.query || !navigator.geolocation?.getCurrentPosition) return { client:context };
    try {
      const permission = await navigator.permissions.query({ name:'geolocation' });
      if (permission.state !== 'granted') return { client:context };
      const position = await new Promise((resolve) => navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), {
        enableHighAccuracy:false,
        maximumAge:300000,
        timeout:1500
      }));
      if (position?.coords) context.device_coordinates = {
        latitude:position.coords.latitude,
        longitude:position.coords.longitude,
        accuracy_meters:position.coords.accuracy,
        captured_at:new Date(position.timestamp || Date.now()).toISOString(),
        source:'browser_geolocation_permission_granted'
      };
    } catch (_) {}
    return { client:context };
  }

  async function uploadReceipts(filesValue){
    const files = Array.from(filesValue || []).filter(Boolean);
    if (!rootWindow.PaymentsAPI?.receipts?.uploadBatch) return showToast((globalThis.PlatformLanguage?.text("money","m_5ddd55f5542f77","Receipt upload unavailable") ?? "Receipt upload unavailable"), (globalThis.PlatformLanguage?.text("money","m_13c311fc1f57d6","The batch receipt API is not loaded.") ?? "The batch receipt API is not loaded."), 'error');
    if (!files.length) return;
    if (!canManageMoney() || moneyMutationBusy()) return;
    const requestedOrgId = orgId();
    const requestedProjectId = projectId();
    const requestedBranchId = branchId();
    const uploadToken = ++state.receiptUploadToken;
    ++state.receiptOperationSequence;
    state.receiptUploadInFlight = true;
    const uploadOwnsLock = () => uploadToken === state.receiptUploadToken;
    const operationIsCurrent = () => uploadOwnsLock() && requestedOrgId === orgId() && requestedProjectId === projectId();
    const batchState = {
      token:uploadToken,
      items:files.map((file, index) => ({ id:`pending-${uploadToken}-${index}`, index, file_name:file.name || `Receipt ${index + 1}`, size_bytes:file.size || 0, content_type:file.type || '', status:'queued', receipt:null, error:'' }))
    };
    state.receiptReview = null;
    state.receiptViewer = null;
    state.receiptBatch = batchState;
    syncBusy();
    renderModal({ force:true });
    try {
      const uploadLocation = await uploadLocationContext();
      if (!operationIsCurrent()) return;
      const result = await rootWindow.PaymentsAPI.receipts.uploadBatch(requestedOrgId, requestedProjectId, files, {
        concurrency:4,
        upload_location:uploadLocation,
        idempotency_key:rootWindow.crypto?.randomUUID?.() || `receipt-batch-${Date.now()}`,
        metadata:{ source_surface:'project_money', project_id:requestedProjectId, branch_id:requestedBranchId },
        onUpdate:(_item, items) => {
          if (!operationIsCurrent()) return;
          if (state.receiptBatch?.token === uploadToken) {
            state.receiptBatch.items = items;
            const newestSummary = [...items].reverse().find((item) => item.result?.expense_summary)?.result?.expense_summary;
            if (newestSummary && state.summary) state.summary = { ...state.summary, expense_summary:newestSummary };
          }
          renderModal({ force:true });
        }
      });
      if (!operationIsCurrent()) return;
      showToast(((v0,v1) => globalThis.PlatformLanguage?.text("money","m_7a7a9eeff9ac00",`${v0} receipt${v1} ready to match.`,{v0,v1}) ?? `${v0} receipt${v1} ready to match.`)(result.succeeded,result.succeeded === 1 ? '' : 's'), result.failed ? `${result.failed} file${result.failed === 1 ? '' : 's'} need attention.` : '', result.failed === 0);
    } catch (error) {
      if (!operationIsCurrent()) return;
      showToast(error?.message || 'Could not upload these receipts.', (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
    } finally {
      if (uploadOwnsLock()) {
        state.receiptUploadInFlight = false;
        if (requestedOrgId === orgId() && requestedProjectId === projectId()) {
          syncBusy();
          renderMain();
        }
      }
    }
  }

  async function voidReceipt(receiptId){
    if (!receiptId || !canManageMoney() || moneyMutationBusy()) return;
    const requestedOrgId = orgId();
    const requestedProjectId = projectId();
    const confirmFn = rootWindow.PlatformUI?.confirm || rootWindow.confirm;
    const confirmed = await Promise.resolve(confirmFn('Void this receipt? Its original file stays stored, but it no longer counts toward expenses.'));
    if (!confirmed || !canManageMoney() || moneyMutationBusy() || requestedOrgId !== orgId() || requestedProjectId !== projectId()) return;
    await withSave(async () => {
      await rootWindow.PaymentsAPI.receipts.remove(requestedOrgId, receiptId);
      // The receipt screen moves on to the next receipt, or closes after the last one.
      const review = state.receiptReview;
      if (cleanText(review?.receipt?.id) !== cleanText(receiptId)) return;
      delete state.receiptDrafts[cleanText(receiptId)];
      const order = (review.order || []).filter((id) => id !== cleanText(receiptId));
      const at = Math.max(0, (review.order || []).indexOf(cleanText(receiptId)));
      const next = [...order.slice(at), ...order.slice(0, at)].map((id) => receipts().find((item) => cleanText(item.id) === id)).find(Boolean);
      if (!next) { closeReceiptReview({ force:true }); return; }
      state.receiptReview = { ...review, receipt:next, order };
      routeReceipt(next.id, 'replace');
    }, 'Receipt voided.', { keepModal:true });
  }

  async function submitReceiptApply(event){
    event.preventDefault();
    if (!canManageMoney() || moneyMutationBusy()) return;
    const form = event.currentTarget;
    const receipt = state.receiptReview?.receipt || {};
    const requestedOrgId = orgId();
    const requestedProjectId = projectId();
    const receiptId = cleanText(form.dataset.receiptId);
    const operationSequence = ++state.receiptOperationSequence;
    const operationIsCurrent = () => (
      operationSequence === state.receiptOperationSequence
      && requestedOrgId === orgId()
      && requestedProjectId === projectId()
    );
    const data = new FormData(form);
    const targetKeys = data.getAll('target_key').map(cleanText).filter(Boolean);
    const total = centsFromDollars(data.get('total'));
    const purchaseDate = cleanText(data.get('purchase_date'));
    const purchaseTime = cleanText(data.get('purchase_time'));
    const settings = receiptSettings();
    const fail = (message) => showToast(message, (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
    if (total <= 0) return fail((globalThis.PlatformLanguage?.text("money","m_4a53195eb31ba7","Enter the receipt total.") ?? "Enter the receipt total."));
    if (settings.require_date && !purchaseDate) return fail((globalThis.PlatformLanguage?.text("money","m_5c773ab6d5c406","Enter the purchase date.") ?? "Enter the purchase date."));
    if (settings.require_time && !purchaseTime) return fail((globalThis.PlatformLanguage?.text("money","m_ffe7faa9cf2581","Enter the purchase time.") ?? "Enter the purchase time."));
    if (!targetKeys.length) return fail((globalThis.PlatformLanguage?.text("money","m_226c50da93a695","Select at least one expense list.") ?? "Select at least one expense list."));
    if (receipt.duplicate_of_receipt_id && !receiptApplied(receipt) && data.get('confirm_duplicate') !== 'yes') return fail((globalThis.PlatformLanguage?.text("money","m_adaa9e9e5c1e78","Confirm that this duplicate file is a separate project expense before applying it.") ?? "Confirm that this duplicate file is a separate project expense before applying it."));
    const suggestions = new Set(receipt.suggested_target_keys || []);
    const acceptedSuggestion = settings.auto_categorize && suggestions.size === targetKeys.length && targetKeys.every((key) => suggestions.has(key));
    const wasApplied = receiptApplied(receipt);
    state.saving = true;
    syncBusy();
    try {
      const reimburseSelection = cleanText(data.get('reimburse_user'));
      const reimburseOtherName = cleanText(data.get('reimburse_other_name'));
      let reimbursementPayee = null;
      if (reimburseSelection === '__other__' && reimburseOtherName) {
        reimbursementPayee = {
          kind:'manual_payee',
          id:reimburseOtherName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'payee',
          name:reimburseOtherName
        };
      } else if (reimburseSelection && reimburseSelection !== '__other__') {
        const user = (state.orgUsers || []).find((entry) => entry.id === reimburseSelection);
        reimbursementPayee = { kind:'organization_user', id:reimburseSelection, name:user?.name || reimburseSelection };
      }
      const result = await rootWindow.PaymentsAPI.receipts.apply(requestedOrgId, receiptId, {
        ...(Number(receipt.revision || 0) > 0 ? { expected_revision:Number(receipt.revision) } : {}),
        total_cents:total,
        purchase_date:purchaseDate,
        purchase_time:purchaseTime,
        target_keys:targetKeys,
        accepted_suggestion:acceptedSuggestion,
        ...(reimbursementPayee ? { reimbursement:{ payee_ref:reimbursementPayee } } : {})
      });
      if (!operationIsCurrent()) return;
      if (result.expense_summary && state.summary) state.summary = { ...state.summary, expense_summary:result.expense_summary };
      delete state.receiptDrafts[receiptId];
      // A receipt applied for the first time moves the review on to the next one still to apply; the last one (or
      // a change to one already applied) stays, marked applied.
      const applied = { ...receipt, ...(result?.receipt || {}), status:'applied', attributed_target_keys:targetKeys };
      if (cleanText(state.receiptReview?.receipt?.id) === receiptId) {
        const next = wasApplied ? null : nextReceiptToApply(receiptId);
        state.receiptReview = { ...state.receiptReview, receipt:next || applied };
        if (next) routeReceipt(cleanText(next.id), 'replace');
      }
      showToast(result.reimbursement_payable
        ? `Receipt applied. Reimbursement owed to ${result.reimbursement_payable.payee_ref?.name || 'the payee'} was added.`
        : wasApplied ? (globalThis.PlatformLanguage?.text("money","m_45d786a380f16d","Receipt updated.") ?? "Receipt updated.") : 'Receipt applied to project expenses.', (globalThis.PlatformLanguage?.text("money","m_b4e54589824dc5","success") ?? "success"));
      state.saving = false;
      renderModal({ force:true });
      rootNode()?.querySelector('[data-mnc-receipt-move="1"],[data-mnc-receipt-close]')?.focus?.({ preventScroll:true });
      await loadData();
      const shownId = cleanText(state.receiptReview?.receipt?.id);
      const fresh = receipts().find((item) => cleanText(item.id) === shownId);
      const open = rootNode()?.querySelector('[data-mnc-receipt-apply]');
      if (fresh && shownId && !open?.dataset.dirty && !state.receiptDrafts[shownId]) {
        state.receiptReview = { ...state.receiptReview, receipt:fresh };
        renderModal({ force:true });
        rootNode()?.querySelector('[data-mnc-receipt-move="1"],[data-mnc-receipt-close]')?.focus?.({ preventScroll:true });
      }
    } catch (error) {
      if (!operationIsCurrent()) return;
      showToast(error?.message || 'Could not apply this receipt.', (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
    } finally {
      if (operationIsCurrent()) {
        state.saving = false;
        syncBusy();
      }
    }
  }

  async function editExpenseActual(button){
    if (!canManageMoney() || moneyMutationBusy()) return;
    const requestedOrgId = orgId();
    const requestedProjectId = projectId();
    const currentCents = cleanText(button.dataset.currentActual);
    const projectedCents = cents(button.dataset.projected);
    const initial = currentCents ? (cents(currentCents) / 100).toFixed(2) : (projectedCents / 100).toFixed(2);
    const promptFn = rootWindow.PlatformUI?.prompt || rootWindow.prompt;
    const value = await Promise.resolve(promptFn('Actual expense in dollars. Leave blank to use the projection.', initial));
    if (value == null || !canManageMoney() || moneyMutationBusy() || requestedOrgId !== orgId() || requestedProjectId !== projectId()) return;
    const actualCents = cleanText(value) ? centsFromDollars(value) : null;
    await withSave(async () => {
      await rootWindow.PaymentsAPI.expenses.setActual(requestedOrgId, requestedProjectId, {
        target_key:button.dataset.mncSetActual,
        actual_cents:actualCents,
        ...(Number(button.dataset.actualRevision || 0) > 0 ? { expected_revision:Number(button.dataset.actualRevision) } : {}),
        reason:'money_tab_manual_actual'
      });
    }, actualCents == null ? 'Actual override cleared.' : 'Actual expense updated.', { keepModal:true });
  }

  let invoiceRuntimePromise = null;

  function invoiceWorkflowRuntime(){
    const loaded = () => (rootWindow.FMDocWorkflow?.mount ? rootWindow.FMDocWorkflow : null);
    if (loaded()) return Promise.resolve(loaded());
    invoiceRuntimePromise = invoiceRuntimePromise || new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = '/libraries/doc-workflow/firstmate-doc-workflow.js';
      script.async = true;
      script.onload = () => resolve(loaded());
      script.onerror = () => { invoiceRuntimePromise = null; resolve(null); };
      document.head.appendChild(script);
    });
    return invoiceRuntimePromise;
  }

  function invoiceFlowKey(){
    return `${orgId()}:${projectId()}`;
  }

  function syncInvoiceButtons(){
    const ready = state.invoiceFlow?.status === 'ready' && !moneyMutationBusy();
    rootNode()?.querySelectorAll('[data-mnc-invoice-submit]').forEach((button) => { button.disabled = !ready; });
  }

  /** Puts the dialog's workflow in place: the one already running (a redraw of the dialog keeps it), else a new one. */
  function attachInvoiceFlow(layer){
    const slot = layer.querySelector('[data-mnc-invoice-flow]');
    if (!slot) return;
    const current = state.invoiceFlow;
    const flow = current && current.key === invoiceFlowKey() ? current : startInvoiceFlow();
    slot.replaceWith(flow.host);
    syncInvoiceButtons();
  }

  function startInvoiceFlow(){
    discardInvoiceFlow();
    const host = document.createElement('div');
    host.className = 'mnc-invoice-flow';
    host.setAttribute('data-mnc-invoice-flow', '');
    host.innerHTML = `<div class="mnc-invoice-state"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_5f33627052a81a","Starting the invoice…") ?? "Starting the invoice…")}</span></div>`;
    const flow = { key:invoiceFlowKey(), orgId:orgId(), projectId:projectId(), host, status:'loading', params:{}, started:null, handle:null, totalCents:0, closed:false };
    state.invoiceFlow = flow;
    void openInvoiceFlow(flow);
    return flow;
  }

  /** The invoice draft on the server (payments' invoices/draft): never saved, resolved as the invoice document would be. */
  function invoiceDraft(flow, body){
    return rootWindow.PaymentsAPI.request(`/organizations/${encodeURIComponent(flow.orgId)}/projects/${encodeURIComponent(flow.projectId)}/invoices/draft`, { method:'POST', body });
  }

  async function openInvoiceFlow(flow){
    try {
      const runtime = await invoiceWorkflowRuntime();
      if (!runtime || !rootWindow.PaymentsAPI?.request) throw new Error((globalThis.PlatformLanguage?.text("money","m_23a9ed6b914f78","The invoice workflow is not loaded. Refresh the portal and try again.") ?? "The invoice workflow is not loaded. Refresh the portal and try again."));
      const started = await invoiceDraft(flow, { start:true });
      if (flow.closed) return;
      const workflow = started?.workflow;
      if (!Array.isArray(workflow?.steps) || !workflow.steps.length) throw new Error((globalThis.PlatformLanguage?.text("money","m_d7e505333f5522","The invoice could not be started.") ?? "The invoice could not be started."));
      flow.params = JSON.parse(JSON.stringify(started.params || {}));
      // The first preview is the one the draft started with.
      flow.started = started.resolved || null;
      noteInvoiceTotal(flow, flow.started);
      flow.host.innerHTML = '';
      flow.handle = runtime.mount(flow.host, {
        workflow,
        audience:'internal',
        contract:workflow.contract || {},
        state:{ params:JSON.parse(JSON.stringify(flow.params)) },
        scope:{ project:state.project || {} },
        document:{ id:'', type:'invoice' },
        showWorkflowTitle:false,
        // The dialog's own buttons generate it.
        footer:false,
        onWrite:(path, value) => writeInvoiceParam(flow, path, value),
        preview:{ pinned:true, collapsible:true, resolve:() => resolveInvoiceFlow(flow) }
      });
      flow.status = 'ready';
    } catch (error) {
      if (flow.closed) return;
      flow.status = 'error';
      flow.host.innerHTML = `<div class="mnc-invoice-state error"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${escapeHtml(error?.message || (globalThis.PlatformLanguage?.text("money","m_d7e505333f5522","The invoice could not be started.") ?? "The invoice could not be started."))}</span></div>`;
    }
    syncInvoiceButtons();
  }

  function writeInvoiceParam(flow, path, value){
    const target = cleanText(path);
    if (!target.startsWith('params.')) return;
    const parts = target.slice('params.'.length).split('.');
    let cursor = flow.params;
    parts.slice(0, -1).forEach((part) => { cursor[part] = cursor[part] && typeof cursor[part] === 'object' ? cursor[part] : {}; cursor = cursor[part]; });
    cursor[parts[parts.length - 1]] = JSON.parse(JSON.stringify(value ?? null));
  }

  function noteInvoiceTotal(flow, resolved){
    const billing = resolved?.scope?.params?.billing;
    if (!billing || flow.closed) return;
    flow.totalCents = cents(billing.total_cents);
    rootNode()?.querySelectorAll('[data-mnc-invoice-foot-total]').forEach((node) => { node.textContent = money(flow.totalCents); });
  }

  /** The draft as it reads now: the live preview, and the total in the dialog's footer. */
  async function resolveInvoiceFlow(flow){
    if (flow.started) { const first = flow.started; flow.started = null; return first; }
    const result = await invoiceDraft(flow, { params:flow.params });
    noteInvoiceTotal(flow, result?.resolved);
    return result?.resolved || {};
  }

  /** The invoice the draft describes, as this tab makes it: the payments it bills, its other charges taxed as the document taxes them. */
  async function invoiceFromFlow(flow){
    const result = await invoiceDraft(flow, { params:flow.params });
    const params = result?.resolved?.scope?.params || {};
    const schedule = new Map((Array.isArray(params.account?.schedule) ? params.account.schedule : []).map((row) => [cleanText(row?.id), row]));
    const obligationIds = (Array.isArray(params.billing?.obligation_ids) ? params.billing.obligation_ids : []).map((id) => cleanText(id)).filter(Boolean);
    const lineCents = (line) => {
      const price = Number(line?.unit_price ?? line?.unitPrice);
      return Number.isFinite(price) ? Math.round((Number(line?.quantity ?? 1) || 0) * price * 100) : cents(line?.amount_cents);
    };
    const charges = (Array.isArray(params.line_items) ? params.line_items : [])
      .map((line) => ({ type:'manual', description:cleanText(line?.display_name, line?.name, line?.description, 'Charge'), amount_cents:lineCents(line) }))
      .filter((line) => line.amount_cents > 0);
    const lineItems = [
      ...obligationIds.map((id) => ({ type:'payment', obligation_id:id, description:cleanText(schedule.get(id)?.label, 'Project payment'), amount_cents:Math.max(1, cents(schedule.get(id)?.amount_cents)) })),
      ...charges
    ];
    if (!lineItems.length) throw new Error((globalThis.PlatformLanguage?.text("money","m_2799b0873b6af7","Choose what to bill, or add a charge.") ?? "Choose what to bill, or add a charge."));
    return {
      obligation_ids:obligationIds,
      line_items:lineItems,
      tax_enabled:params.sales_tax_available !== false && params.tax_enabled !== false,
      tax_percent:Math.min(100, Math.max(0, Number(params.tax_percent) || 0)),
      tax_base:'charges',
      issue_date:cleanText(params.issue_date),
      due_date:cleanText(params.due_date),
      render_paid_in_full:params.render_paid_in_full === true,
      notes:cleanText(params.notes)
    };
  }

  function discardInvoiceFlow(){
    const flow = state.invoiceFlow;
    if (!flow) return;
    state.invoiceFlow = null;
    flow.closed = true;
    try { flow.handle?.destroy?.(); } catch (_) { /* already gone */ }
    flow.host.remove();
  }

  async function generateInvoice(email = null){
    const flow = state.invoiceFlow;
    if (!flow?.handle || flow.status !== 'ready' || flow.key !== invoiceFlowKey()) return false;
    const recipient = cleanText(email?.recipient);
    if (email && !recipient) {
      showToast((globalThis.PlatformLanguage?.text("money","m_16feb9c0f8092f","Enter the customer email before generating.") ?? "Enter the customer email before generating."), (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
      return false;
    }
    if (!flow.handle.validate()) return false;
    return withSave(async () => {
      const generated = await rootWindow.PaymentsAPI.invoices.create(flow.orgId, flow.projectId, await invoiceFromFlow(flow));
      const invoice = generated.invoice || {};
      if (email) {
        await rootWindow.PaymentsAPI.invoices.email(flow.orgId, invoice.id, {
          recipient,
          include_portal_link:email.includePortalLink === true,
          message:cleanText(email.message)
        });
      } else {
        const link = document.createElement('a');
        link.href = rootWindow.PaymentsAPI.invoices.pdfUrl(flow.orgId, invoice.id);
        link.download = `${cleanText(invoice.invoice_number || 'invoice').toLowerCase()}.pdf`;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    }, email ? `Invoice generated and emailed to ${recipient}.` : 'Invoice generated and download started.');
  }

  async function submitGeneratedInvoiceEmail(event){
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    await generateInvoice({
      recipient:cleanText(data.get('recipient')),
      includePortalLink:data.get('include_portal_link') === 'on',
      message:cleanText(data.get('message'))
    });
  }

  async function clearPaymentAction(paymentId){
    const id = cleanText(paymentId);
    if (!id) return;
    await withSave(async () => {
      await rootWindow.PaymentsAPI.payments.clear(orgId(), id, {});
    }, 'Payment marked cleared.', { keepModal:true });
  }

  async function unclearPaymentAction(paymentId){
    const id = cleanText(paymentId);
    if (!id) return;
    await withSave(async () => {
      await rootWindow.PaymentsAPI.payments.unclear(orgId(), id);
    }, 'Payment reconciliation reopened.', { keepModal:true });
  }

  async function markInvoiceDueNow(invoiceId){
    const invoice = findInvoice(invoiceId);
    if (!invoice) return;
    const confirmFn = rootWindow.PlatformUI?.confirm || rootWindow.confirm || (() => true);
    const confirmed = await Promise.resolve(confirmFn(`Mark ${invoice.invoice_number || 'this invoice'} as due now? This publishes the payment to the customer portal.`));
    if (!confirmed) return;
    await withSave(async () => {
      await rootWindow.PaymentsAPI.invoices.markDue(orgId(), invoiceId, {});
    }, 'Invoice is due and available in the customer portal.', { keepModal:true });
  }

  async function submitInvoiceEmail(event){
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const recipient = cleanText(data.get('recipient'));
    if (!recipient) return showToast((globalThis.PlatformLanguage?.text("money","m_26a722f92451ba","Enter an email address.") ?? "Enter an email address."), (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
    const includePortalLink = data.get('include_portal_link') === 'on';
    const sent = await withSave(async () => {
      await rootWindow.PaymentsAPI.invoices.email(orgId(), form.dataset.invoiceId, {
        recipient,
        include_portal_link:includePortalLink,
        message:cleanText(data.get('message'))
      });
    }, `Invoice emailed to ${recipient}.`, { keepModal:true });
    if (sent) form.closest('[data-mnc-invoice-email-modal]')?.remove();
  }

  function paymentIntakeContactRef(){
    const contact = primaryContact(state.project || {}) || {};
    return cleanText(contact.id, contact.contact_id, String(contact.email || '').toLowerCase());
  }

  // Payment setup runs in the portal that holds this project window (its
  // Money setup turns on processing and opens Forward's application).
  function paymentsHostWindow(){
    let target = rootWindow;
    try { while (target.parent !== target && target.parent.Portal?.appSetup) target = target.parent; } catch (_) { /* foreign parent */ }
    return target;
  }

  function canSetUpPayments(){
    const host = paymentsHostWindow();
    return (host.Portal?.util?.hasPerm || rootWindow.Portal?.util?.hasPerm)?.('manage_company_settings') === true;
  }

  function openPaymentSettings(){
    closeModal();
    paymentsHostWindow().Portal?.navigation?.navigate?.(
      { tab:'company_settings', sub:'money', settingsView:'payments', settingsEntity:'' },
      { source:'project-money-payment-setup', ownedKeys:['tab', 'sub', 'settingsView', 'settingsEntity'] }
    );
    // Settings opens in the portal behind this project window: close it, as opening a contact from it does.
    try {
      const name = String(rootWindow.name || '');
      const windows = rootWindow.parent !== rootWindow ? rootWindow.parent.FirstMateProjectWindows : null;
      const token = name.startsWith('fm-project-window:') ? name.slice(18) : '';
      if (token && windows?.accepts?.(token, rootWindow)) windows.close(token);
    } catch (_) { /* not in a project window */ }
  }

  function startPaymentSetup(){
    const host = paymentsHostWindow();
    closeModal();
    const setup = host.Portal?.appSetup?.has?.('platform.money')
      ? host.Portal.appSetup.run('platform.money')
      : host.FirstMatePaymentsSetup?.open?.();
    if (!setup) { openPaymentSettings(); return; }
    Promise.resolve(setup).then(recheckPaymentsSetup, () => openPaymentSettings());
  }

  // Online payments are not set up yet (off, no merchant account, or the
  // application not approved), by the server's readiness answer loaded with
  // the tab. Paused processing or a provider outage is not setup, and unknown
  // (not asked, or the ask failed) is not "not set up": no pill for those.
  function paymentsSetupPending(){
    const entry = state.paymentIntakeConfig;
    const config = entry && entry.key === `${orgId()}:${projectId()}` ? entry.config : null;
    return !!config && config.ready !== true && ['online_processing_off', 'no_merchant_account', 'not_approved'].includes(cleanText(config.not_ready_reason));
  }

  function setUpPaymentsText(){
    return (globalThis.PlatformLanguage?.text("money","m_f36100a458bee9","Set up online payments") ?? "Set up online payments");
  }

  // GP-17: the Operations tab's labor/equipment "Setup" badge. Clicking it opens payment setup for those who can
  // set payments up; anyone else gets Take a payment's own explanation.
  function paymentsSetupPillHtml(){
    return `<span class="mnc-setup-pill" data-mnc-payments-setup>${(globalThis.PlatformLanguage?.htmlText("money","m_b06faf127e1505","Setup") ?? "Setup")}</span>`;
  }

  // GP-40: the same reminder on the phone's + button, as a small warning triangle (there is no room for the pill).
  function paymentsSetupAlertHtml(){
    return `<span class="mnc-setup-alert" data-mnc-setup-alert role="img" aria-label="${escapeHtml(setUpPaymentsText())}"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i></span>`;
  }

  // After the setup closes, ask again so the pill goes once payments are ready.
  function recheckPaymentsSetup(){
    const before = paymentsSetupPending();
    state.paymentIntakeConfig = null;
    void refreshPaymentIntakeConfig().then(() => {
      if (state.active && paymentsSetupPending() !== before) renderMain();
    });
  }

  // When payments are not ready, Take a Payment is a way into setup: whoever
  // can set payments up gets the setup (or its status once applied); anyone
  // else is told who can, and can still record a cash or check payment.
  function paymentNotReadyOptions(config){
    const reason = cleanText(config?.not_ready_reason);
    const record = { label: (globalThis.PlatformLanguage?.text("money","m_e28623b06e54fa","Record a cash or check payment") ?? "Record a cash or check payment"), onClick: () => {
      if (state.paymentIntakeHandle?.setMethod) { state.paymentIntakeHandle.setMethod('record'); return; }
      closeModal();
      openModal({ type:'add_payment' });
    } };
    const setUp = canSetUpPayments();
    // The tag a guided setup has at its top left, the same as payment setup's own (GP-156).
    const setupBadge = (globalThis.PlatformLanguage?.text("money","m_95c81d9a92d972","Set up payments") ?? "Set up payments");
    if (!config) {
      return {
        notReadyTitle: (globalThis.PlatformLanguage?.text("money","m_ee79dc11b89d27","Online payments could not be checked") ?? "Online payments could not be checked"),
        notReadyMessage: (globalThis.PlatformLanguage?.text("money","m_e1a5ebb81bdc45","Close this and try again in a moment.") ?? "Close this and try again in a moment."),
        notReadyActions: [record]
      };
    }
    if (['online_processing_off', 'no_merchant_account'].includes(reason)) {
      return {
        notReadyTitle: (globalThis.PlatformLanguage?.text("money","m_f36100a458bee9","Set up online payments") ?? "Set up online payments"),
        notReadyMessage: setUp
          ? (globalThis.PlatformLanguage?.text("money","m_a228986f574138","To take card and bank payments here, set up your payment account first. You only do this once.") ?? "To take card and bank payments here, set up your payment account first. You only do this once.")
          : (globalThis.PlatformLanguage?.text("money","m_ed20a1fba9e02d","Online payments are not set up yet. Ask an administrator to set them up in Settings, Payments.") ?? "Online payments are not set up yet. Ask an administrator to set them up in Settings, Payments."),
        notReadyActions: setUp ? [{ label: (globalThis.PlatformLanguage?.text("money","m_95c81d9a92d972","Set up payments") ?? "Set up payments"), primary: true, onClick: startPaymentSetup }, record] : [record],
        notReadyBadge: setUp ? setupBadge : ''
      };
    }
    if (['not_approved', 'processing_disabled'].includes(reason)) {
      return {
        notReadyTitle: reason === 'not_approved' ? (globalThis.PlatformLanguage?.text("money","m_bd23780eab3341","Payment setup is in review") ?? "Payment setup is in review") : (globalThis.PlatformLanguage?.text("money","m_e688d7fb796e90","Payments are paused") ?? "Payments are paused"),
        notReadyMessage: cleanText(config.message) || (globalThis.PlatformLanguage?.text("money","m_b752fc50bd294b","Online payments are not available yet.") ?? "Online payments are not available yet."),
        notReadyActions: setUp ? [{ label: (globalThis.PlatformLanguage?.text("money","m_6a00152380cdc8","View payment setup") ?? "View payment setup"), primary: true, onClick: openPaymentSettings }, record] : [record],
        notReadyBadge: setUp ? setupBadge : ''
      };
    }
    return {
      notReadyTitle: (globalThis.PlatformLanguage?.text("money","m_7a8078bb2d8ed0","Online payments are not available") ?? "Online payments are not available"),
      notReadyMessage: cleanText(config.message) || (globalThis.PlatformLanguage?.text("money","m_c2c26759407079","Online payments are not available right now.") ?? "Online payments are not available right now."),
      notReadyActions: [record]
    };
  }

  function paymentIntakeProviderOptions(){
    // The payment form offers card or bank entry only when the organization
    // can take payments (the server's readiness answer). Otherwise it says
    // why and leads to payment setup; nothing in it can record a payment.
    const entry = state.paymentIntakeConfig;
    const config = entry && entry.key === `${orgId()}:${projectId()}` ? entry.config : null;
    if (!config || config.ready !== true || !config.provider) {
      return {
        ...paymentNotReadyOptions(config),
        refundPolicy: cleanText(config?.refund_policy)
      };
    }
    const requestedOrgId = orgId();
    const rails = config.rails || {};
    const contact = primaryContact(state.project || {}) || {};
    return {
      savedMethods: Array.isArray(config.saved_methods) ? config.saved_methods : [],
      refundPolicy: cleanText(config.refund_policy),
      methods: [rails.card !== false ? 'card' : '', rails.bank !== false ? 'ach' : ''].filter(Boolean),
      tokenization: {
        mode: cleanText(config.tokenization?.mode) || 'mock',
        sdkUrl: cleanText(config.tokenization?.sdk_url),
        publicKey: cleanText(config.tokenization?.public_key),
        prepare: async ({ method, amountCents }) => (await rootWindow.PaymentsAPI.intake.checkout(requestedOrgId, {
          amount_cents: amountCents,
          method,
          project_id: projectId(),
          branch_id: branchId(),
          contact_ref: contact,
          apply_surcharge: config.surcharge?.enabled === true
        }))?.checkout,
        createPaymentMethod: (request) => rootWindow.PaymentsAPI.intake.createPaymentMethodIntent(requestedOrgId, request)
      },
      ...(config.surcharge?.enabled === true ? {
        surcharge: {
          enabled: true,
          mode: cleanText(config.surcharge.mode) || 'card_only',
          quote: async (amountCents, method) => (await rootWindow.PaymentsAPI.intake.surchargeQuote(requestedOrgId, { amount_cents: amountCents, method, branch_id: branchId() }))?.quote
        }
      } : {})
    };
  }

  async function refreshPaymentIntakeConfig(){
    const requestedKey = `${orgId()}:${projectId()}`;
    if (state.paymentIntakeConfig?.key === requestedKey) return state.paymentIntakeConfig.config;
    let config = null;
    try {
      if (rootWindow.PaymentsAPI?.intake?.config) {
        const result = await rootWindow.PaymentsAPI.intake.config(orgId(), {
          contact_ref: paymentIntakeContactRef(),
          branch_id: branchId()
        });
        config = result && typeof result.ready === 'boolean' ? result : null;
        // Cache only definitive answers; a failed/aborted fetch is asked again.
        state.paymentIntakeConfig = { key: requestedKey, config };
      }
    } catch (_) {
      config = null;
    }
    return config;
  }

  function paymentIntakeOptions(){
    const project = state.project || {};
    const contact = primaryContact(project);
    const primaryColor = rootWindow.getComputedStyle?.(document.documentElement).getPropertyValue('--primary').trim() || '#d93025';
    return {
      ...paymentIntakeProviderOptions(),
      title: term('take_collected_payment'),
      description: '',
      amountLabel: `${term('collected_payment')} amount`,
      amountCents: null,
      allowCustomAmount: true,
      methods: ['card', 'ach'],
      ...paymentIntakeProviderOptions(),
      contact,
      allowSavedMethods: !!contact,
      allowSavePaymentMethod: true,
      initialMethod: state.modal?.method === 'record' ? 'record' : '',
      recordExisting: {
        required: recordPaymentRequired(),
        submitLabel: 'Record payment',
        successTitle: 'Payment recorded',
        onSubmit: (payment) => recordExistingPayment(payment, contact)
      },
      primaryColor,
      submitLabel: term('save_collected_payment'),
      successTitle: `${term('collected_payment')} recorded`,
      details: [
        { label: (globalThis.PlatformLanguage?.text("money","m_aaebd7ccba0b30","Project") ?? "Project"), value: cleanText(project.title, project.address, projectId(), 'Current project') },
        { label: (globalThis.PlatformLanguage?.text("money","m_ae8e4953e07d70","Customer") ?? "Customer"), value: cleanText(contact?.name, contact?.email, contact?.phone, 'No contact selected') }
      ],
      successActions: [
        { label: (globalThis.PlatformLanguage?.text("money","m_1641c7d3dd9d7c","Print receipt") ?? "Print receipt"), onClick: (result) => printReceipt(result) },
        { label: workspaceText('back_to_workspace', 'Back to {workspace}'), primary: true, onClick: () => { closeModal(); void loadData(); } }
      ],
      onSubmit: async (payment) => {
        if (!canManageMoney() || moneyMutationBusy()) throw new Error('You do not have permission to record this payment, or another money change is still saving.');
        const requestedOrgId = orgId();
        const requestedProjectId = projectId();
        const requestedBranchId = branchId();
        const mutationToken = ++state.mutationToken;
        state.saving = true;
        syncBusy();
        const methodLabel = payment.savedPaymentMethod?.label || titleText(payment.method || 'payment');
        try {
          const tokenized = !!(payment.payment_method_id || payment.saved_method_id);
          // Card and bank payments are charged through the processor; this
          // form never records one as paid without a charge.
          if (!tokenized) throw new Error('Enter the payment details to continue.');
          const result = await rootWindow.PaymentsAPI.payments.create(requestedOrgId, {
            project_id: requestedProjectId,
            branch_id: requestedBranchId,
            amount_cents: payment.amountCents,
            kind: 'customer_payment',
            direction: 'inbound',
            status: 'settled',
            allocate: true,
            method: {
              type: payment.savedPaymentMethodId ? `saved_${payment.method}` : payment.method,
              label: methodLabel,
              ...(payment.brand ? { brand: payment.brand } : {}),
              ...(payment.last4 ? { last4: payment.last4 } : {})
            },
            contact_ref: contact || {},
            notes: payment.savedPaymentMethodId ? `Charged saved payment method ${methodLabel}.` : `Collected by ${titleText(payment.method)}.`,
            // Provider charge path: tokenized submissions carry the payment
            // method token; the server charges through the processor before
            // recording. Absent a token (or provider) nothing changes.
            ...(tokenized ? {
              payment_method_id: cleanText(payment.payment_method_id),
              saved_method_id: cleanText(payment.saved_method_id),
              checkout_id: cleanText(payment.checkout_id),
              save_payment_method: payment.save_method === true,
              method_label: methodLabel
            } : {})
          });
          if (tokenized) state.paymentIntakeConfig = null;
          showToast((globalThis.PlatformLanguage?.text("money","m_479951a836e19a","Payment saved.") ?? "Payment saved."), (globalThis.PlatformLanguage?.text("money","m_b4e54589824dc5","success") ?? "success"));
          return result?.payment || result || {};
        } finally {
          if (mutationToken === state.mutationToken && requestedOrgId === orgId() && requestedProjectId === projectId()) {
            state.saving = false;
            syncBusy();
          }
        }
      }
    };
  }

  // Take a Payment's "Record existing payment" (GP-481): a payment already received (a check, cash, a card run on
  // another terminal) is recorded as exactly that, the same write the record form always made; nothing is charged.
  // Its details go on the payment (check number and payer in the method and metadata, the description as its notes)
  // and a receipt or invoice is attached to it afterwards.
  async function recordExistingPayment(payment, contact){
    if (!canManageMoney() || moneyMutationBusy()) throw new Error('You do not have permission to record this payment, or another money change is still saving.');
    const record = payment.record || {};
    const kind = cleanText(record.kind) || 'other';
    const checkNumber = kind === 'check' ? cleanText(record.check_number) : '';
    const payer = cleanText(record.payer);
    // Stored as the record form always stored a method label: in English, like the method type beside it.
    const kindLabel = ({ check:'Check', cash:'Cash', card:'Card', ach:'Bank transfer' })[kind] || 'Other';
    const requestedOrgId = orgId();
    const requestedProjectId = projectId();
    const mutationToken = ++state.mutationToken;
    state.saving = true;
    syncBusy();
    try {
      const result = await rootWindow.PaymentsAPI.payments.create(requestedOrgId, {
        project_id: requestedProjectId,
        branch_id: branchId(),
        amount_cents: payment.amountCents,
        kind: 'customer_payment',
        direction: 'inbound',
        status: 'settled',
        allocate: true,
        method: { type: kind === 'other' ? 'manual' : kind, label: checkNumber ? `${kindLabel} #${checkNumber}` : kindLabel, recorded: true, ...(checkNumber ? { check_number: checkNumber } : {}) },
        contact_ref: contact || {},
        notes: cleanText(record.description),
        ...(cleanText(record.received_at) ? { received_at: cleanText(record.received_at) } : {}),
        metadata: { recorded_existing: true, source: 'take_payment_record', ...(payer ? { payer } : {}), ...(checkNumber ? { check_number: checkNumber } : {}) }
      });
      const saved = result?.payment || result || {};
      if (record.file && cleanText(saved.id)) {
        try {
          await rootWindow.PaymentsAPI.payments.attachFile(requestedOrgId, cleanText(saved.id), record.file);
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("money","m_d563323c718754","The payment was recorded, but the file could not be attached.") ?? "The payment was recorded, but the file could not be attached."), cleanText(error?.message) || 'Open the payment to try again.', false);
        }
      }
      showToast((globalThis.PlatformLanguage?.text("money","m_3bd14b937bc1c2","Payment recorded.") ?? "Payment recorded."), (globalThis.PlatformLanguage?.text("money","m_b4e54589824dc5","success") ?? "success"));
      return saved;
    } finally {
      if (mutationToken === state.mutationToken && requestedOrgId === orgId() && requestedProjectId === projectId()) {
        state.saving = false;
        syncBusy();
      }
    }
  }

  // Which details recording a payment requires, by kind (Money settings, `record_payment.required`; GP-481).
  function recordPaymentRequired(settings = state.moneySettings){
    const value = settings?.record_payment?.required;
    return value && typeof value === 'object' ? value : {};
  }

  function mountPaymentIntake(layer){
    const mount = layer.querySelector('[data-mnc-payment-intake]');
    if (!canManageMoney() || !mount || !rootWindow.FirstMatePaymentIntake?.mount) {
      if (mount) mount.innerHTML = `<div class="mnc-alert error">${escapeHtml('Payments are unavailable. Refresh the portal to load them.')}</div>`;
      return;
    }
    state.paymentIntakeHandle?.close?.();
    state.paymentIntakeHandle = null;
    if (state.paymentIntakeConfig?.key === `${orgId()}:${projectId()}`) {
      state.paymentIntakeHandle = rootWindow.FirstMatePaymentIntake.mount(mount, paymentIntakeOptions());
      return;
    }
    mount.innerHTML = `<div class="mnc-state"><i class="fas fa-circle-notch fa-spin"></i></div>`;
    const setupBefore = rootNode()?.querySelector('[data-mnc-take-payment] [data-mnc-payments-setup]') != null;
    // Resolve provider config once per org+project before mounting so the
    // form opens directly in the right mode.
    void refreshPaymentIntakeConfig().then(() => {
      if (state.active && state.paymentIntakeConfig && paymentsSetupPending() !== setupBefore) renderMain();
      if (!mount.isConnected || !canManageMoney()) return;
      state.paymentIntakeHandle?.close?.();
      state.paymentIntakeHandle = rootWindow.FirstMatePaymentIntake.mount(mount, paymentIntakeOptions());
    });
  }

  function printReceipt(result = {}){
    const paymentId = cleanText(result.id, result.payment_id);
    const url = rootWindow.PaymentsAPI?.payments?.receiptPdfUrl?.(orgId(), paymentId);
    if (!paymentId || !url) return showToast((globalThis.PlatformLanguage?.text("money","m_5bedad4ed70b66","Payment receipt is not available yet.") ?? "Payment receipt is not available yet."), (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
    const win = window.open(url, '_blank', 'noopener');
    if (!win) showToast((globalThis.PlatformLanguage?.text("money","m_a3f7efd048a5e3","Could not open receipt PDF.") ?? "Could not open receipt PDF."), (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
  }

  // Runs one money change. The open modal keeps what was typed if it fails; on success it closes (or, for an
  // entry's own actions, `keepModal` redraws the entry with the refreshed data).
  async function withSave(work, successMessage, options = {}){
    if (!canManageMoney() || moneyMutationBusy()) return false;
    const mutationToken = ++state.mutationToken;
    const mutationIsCurrent = () => mutationToken === state.mutationToken;
    state.saving = true;
    state.error = '';
    syncBusy();
    try {
      await work();
      if (!mutationIsCurrent()) return false;
      showToast(successMessage || 'Saved.', (globalThis.PlatformLanguage?.text("money","m_b4e54589824dc5","success") ?? "success"));
      if (options.keepModal && state.modal) state.modal = { ...state.modal, action:'' };
      else state.modal = null;
      state.saving = false;
      renderModal({ force:true });
      await loadData();
      return true;
    } catch (error) {
      if (!mutationIsCurrent()) return false;
      showToast(error?.message || 'Could not save money changes.', (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
      return false;
    } finally {
      if (mutationIsCurrent()) {
        state.saving = false;
        syncBusy();
      }
    }
  }

  async function submitPayment(event){
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const amount = centsFromDollars(data.get('amount'));
    if (amount <= 0) return;
    await withSave(async () => {
      const mode = cleanText(data.get('mode')) || 'settled';
      const method = cleanText(data.get('method')) || 'manual';
      const payload = {
        project_id: projectId(),
        branch_id: branchId(),
        amount_cents: amount,
        kind: 'customer_payment',
        method: { type: method, label: method === 'manual' ? 'Other' : method === 'ach' ? 'ACH' : titleText(method) },
        notes: cleanText(data.get('notes')),
        received_at: cleanText(data.get('received_at')),
        allocate: true
      };
      if (mode === 'intent') {
        await rootWindow.PaymentsAPI.intents.create(orgId(), { ...payload, provider: 'manual' });
      } else {
        await rootWindow.PaymentsAPI.payments.create(orgId(), { ...payload, direction: 'inbound', status: 'settled' });
      }
    }, 'Payment saved.');
  }

  async function submitRefund(event){
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const amount = centsFromDollars(data.get('amount'));
    if (amount <= 0) return;
    await withSave(async () => {
      await rootWindow.PaymentsAPI.payments.refund(orgId(), form.dataset.paymentId, {
        amount_cents: amount,
        reason: cleanText(data.get('reason')) || 'Customer refund'
      });
    }, 'Refund recorded.', { keepModal:true });
  }

  async function submitReallocate(event){
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const allocations = [];
    for (const [key, value] of data.entries()) {
      if (!key.startsWith('alloc:')) continue;
      const amount = centsFromDollars(value);
      if (amount > 0) allocations.push({ obligation_id: key.slice(6), amount_cents: amount });
    }
    if (!allocations.length) return;
    await withSave(async () => {
      await rootWindow.PaymentsAPI.payments.reallocate(orgId(), form.dataset.paymentId, {
        allocation_mode: 'manual',
        allocations
      });
    }, 'Payment allocation updated.', { keepModal:true });
  }

  // The dates of a repeating expense: the first date and every interval after it through `until`.
  function recurrenceDates(first, frequency, interval, until){
    const match = cleanText(first).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const end = cleanText(until);
    if (!match || !end) return [cleanText(first)];
    const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
    const dates = [];
    for (let index = 0; index < 1000; index += 1) {
      let date;
      if (frequency === 'weekly') date = new Date(Date.UTC(year, month, day + index * 7 * interval));
      else {
        const months = frequency === 'yearly' ? index * 12 * interval : index * interval;
        const target = new Date(Date.UTC(year, month + months, 1));
        const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
        date = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, lastDay)));
      }
      const key = date.toISOString().slice(0, 10);
      if (key > end) break;
      dates.push(key);
    }
    return dates;
  }

  async function submitPayable(event){
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const amount = centsFromDollars(data.get('amount'));
    if (amount <= 0) return;
    const firstDate = cleanText(data.get('due_at')) || todayKey();
    const [frequency, intervalText] = cleanText(data.get('repeat')).split(':');
    const until = cleanText(data.get('repeat_until'));
    const interval = Math.max(1, Number(intervalText || 1));
    const dates = frequency ? recurrenceDates(firstDate, frequency, interval, until) : [firstDate];
    if (frequency && until < firstDate) return showToast((globalThis.PlatformLanguage?.text("money","m_4fb5facd19c69c","The end date is before the first date.") ?? "The end date is before the first date."), (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
    if (dates.length > RECURRING_LIMIT) return showToast(((v0,v1) => globalThis.PlatformLanguage?.text("money","m_3f5d0170df8d22",`That repeats ${v0} times. Choose an end date with at most ${v1}.`,{v0,v1}) ?? `That repeats ${v0} times. Choose an end date with at most ${v1}.`)(dates.length,RECURRING_LIMIT), (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
    const groupId = frequency ? (rootWindow.crypto?.randomUUID?.() || `recurring-${Date.now()}`) : '';
    await withSave(async () => {
      const vendor = cleanText(data.get('vendor'));
      const expenseTargetKey = cleanText(data.get('expense_target_key'));
      for (const [index, dueAt] of dates.entries()) {
        await rootWindow.PaymentsAPI.payables.create(orgId(), {
          project_id: projectId(),
          branch_id: branchId(),
          amount_cents: amount,
          kind: cleanText(data.get('kind')) || 'other',
          due_at: dueAt,
          notes: cleanText(data.get('notes')),
          expense_target_keys:expenseTargetKey ? [expenseTargetKey] : [],
          payee_ref: vendor ? { kind:'manual_payee', name:vendor } : {},
          ...(groupId ? { metadata:{ recurring:true, recurrence_group_id:groupId, occurrence_index:index, recurrence:{ frequency, interval, until } } } : {})
        });
      }
    }, dates.length > 1 ? `${dates.length} expenses added.` : 'Expense added.');
  }

  async function removeExpense(expenseId, options = {}){
    if (!canManageMoney() || moneyMutationBusy() || !expenseId) return;
    const expense = payables().find((item) => cleanText(item.id) === cleanText(expenseId));
    if (!expense || cents(expense.paid_cents) > 0) return showToast((globalThis.PlatformLanguage?.text("money","m_be2e9e776e4eb5","Paid expenses cannot be removed.") ?? "Paid expenses cannot be removed."), (globalThis.PlatformLanguage?.text("money","m_7e784f9b5540ab","error") ?? "error"));
    const later = options.later ? laterRecurringExpenses(expense) : [];
    const question = later.length ? `Remove this expense and ${later.length} later unpaid ${later.length === 1 ? 'one' : 'ones'}?` : 'Remove this expense from the project ledger?';
    const confirmFn = rootWindow.PlatformUI?.confirm || rootWindow.Portal?.ui?.confirm || rootWindow.confirm;
    const approved = await Promise.resolve(confirmFn(question));
    if (!approved) return;
    await withSave(async () => {
      for (const item of [expense, ...later]) await rootWindow.PaymentsAPI.payables.remove(orgId(), item.id);
    }, later.length ? `${later.length + 1} expenses removed.` : 'Expense removed.');
  }

  async function submitDisbursement(event){
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const amount = centsFromDollars(data.get('amount'));
    if (amount <= 0) return;
    await withSave(async () => {
      const method = cleanText(data.get('method')) || 'manual';
      await rootWindow.PaymentsAPI.disbursements.create(orgId(), {
        project_id: projectId(),
        branch_id: branchId(),
        payable_ids: [form.dataset.payableId].filter(Boolean),
        amount_cents: amount,
        kind: 'disbursement',
        method: { type: method, label: method === 'manual' ? 'Other' : method === 'ach' ? 'ACH' : titleText(method) },
        notes: cleanText(data.get('notes'))
      });
    }, 'Payment out recorded.', { keepModal:true });
  }

  function renderAll(){
    if (!state.active) return;
    renderMain();
    renderModal();
  }

  // Escape closes the topmost Money layer only. It runs from window capture, ahead of the project window's own
  // Escape (which would close the whole window), and stops there when it closed something.
  function onKeydown(event){
    if (event.defaultPrevented || !state.active) return;
    if (receiptArrowKey(event)) {
      event.preventDefault();
      moveReceipt(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (event.key !== 'Escape') return;
    const layer = rootNode()?.querySelector('[data-mnc-modal-layer]');
    const handled = () => { event.preventDefault(); event.stopImmediatePropagation(); };
    if (!layer?.firstElementChild) return;
    // An open select list (GP-107) or date picker (GP-109) closes itself on this Escape.
    if (layer.querySelector('.fm-select-list-trigger[aria-expanded="true"]') || document.querySelector('fm-date-time-picker[popover]')) return;
    handled();
    const emailModal = layer.querySelector('[data-mnc-invoice-email-modal]');
    if (emailModal) { emailModal.remove(); return; }
    if (state.saving || state.receiptBatch) return;
    if (state.receiptReview) { closeReceiptReview(); return; }
    if (state.modal?.action) { state.modal = { ...state.modal, action:'' }; renderModal({ force:true }); return; }
    closeModal();
  }

  function mount(context = {}){
    injectCSS();
    const nextProject = context.project || context.activeProject || context.entity || null;
    const previousProjectId = projectId();
    const nextProjectId = cleanText(nextProject?.id, context.projectId, context.entityId);
    if (previousProjectId && nextProjectId && previousProjectId !== nextProjectId) reset();
    state.context = context;
    state.host = context.host || context.projectWorkspace || state.host;
    state.project = nextProject;
    state.panelRoot = context.panelRoot || context.roots?.main || context.root || state.panelRoot;
    state.active = context.active !== false;
    const route = rootWindow.Portal?.navigation?.read?.() || {};
    if (route.moneyView) state.ledgerFilter = filterForView(route.moneyView);
    pauseWhenHidden();
    if (state.active) loadData();
    return api;
  }

  // A tab mounted but not shown (Finance under Ops) keeps its loading spinner still: it would keep the project's
  // document producing frames for nothing (GP-441).
  function pauseWhenHidden(){ rootNode()?.toggleAttribute('data-mnc-inactive', !state.active); }

  function setActive(active, context = null){
    if (context) mount({ ...state.context, ...context, active });
    state.active = !!active;
    pauseWhenHidden();
    if (state.active) loadData();
    else {
      state.receiptViewer?.close?.({ fromRoute:true });
      state.receiptViewer = null;
    }
  }

  function reset(){
    state.loadSequence += 1;
    state.receiptOperationSequence += 1;
    state.receiptUploadToken += 1;
    state.mutationToken += 1;
    state.receiptUploadInFlight = false;
    state.receiptViewer?.close?.({ fromRoute:true });
    state.receiptViewer = null;
    state.paymentIntakeHandle?.close?.();
    state.paymentIntakeHandle = null;
    state.summary = null;
    state.events = [];
    state.invoices = [];
    state.invoiceSettings = { sales_tax_enabled:true, default_sales_tax_percent:0 };
    state.reports = null;
    state.error = '';
    state.activeScheduleId = 'all';
    state.labor = null;
    state.laborSequence += 1;
    state.autopay = null;
    state.autopayBusy = false;
    state.autopayError = '';
    state.ledgerFilter = 'all';
    state.ledgerSearch = '';
    state.ledgerSort = { key:'date', direction:'desc' };
    state.modal = null;
    discardInvoiceFlow();
    state.receiptReview = null;
    state.receiptBatch = null;
    state.loading = false;
    state.saving = false;
    const layer = state.panelRoot?.querySelector?.('[data-mnc-modal-layer]');
    if (layer) { layer.innerHTML = ''; layer.dataset.modalKey = ''; }
  }

  function unmount(){
    state.active = false;
    reset();
  }

  // A save of the organization's wording reloads it (PlatformTerminology announces the new words, and every
  // change of words, including the library terms arriving, repaints the tab).
  async function refreshMoneyTerminology(event){
    if (cleanText(event?.detail?.moduleId) !== 'variable_mappings' || !state.active || !orgId()) return;
    try { await rootWindow.PlatformTerminology?.refresh?.(orgId(), branchId()); } catch (_) {}
  }
  rootWindow.addEventListener('fm:branch-module:updated', refreshMoneyTerminology);
  rootWindow.addEventListener('fm:terminology:updated', () => { if (state.active && state.host) renderAll(); });
  rootWindow.addEventListener('keydown', onKeydown, true);
  // Payment setup closed, wherever it was started (the Finance tour's setup step, GP-40): ask again, so the Setup pill
  // and the + button's warning go once payments are ready.
  const onPaymentsSetupUpdated = () => { if (state.active && state.paymentIntakeConfig) recheckPaymentsSetup(); };
  for (const target of new Set([rootWindow, paymentsHostWindow()])) { try { target.addEventListener('fm:payments-setup-updated', onPaymentsSetupUpdated); } catch (_) { /* foreign window */ } }

  const api = {
    mount,
    setActive,
    activate: (context) => setActive(true, context),
    deactivate: () => setActive(false),
    reset,
    unmount,
    refresh: loadData,
    context: () => ({ mounted: !!state.panelRoot, active: state.active, projectId: projectId(), view: viewForFilter(state.ledgerFilter), filter: state.ledgerFilter, modal: state.modal?.type || '' })
  };

  // Version C's own handle: the Original keeps Portal.MoneyTab and Portal.modules.moneyTab.
  Portal.modules = Portal.modules || {};
  Portal.modules.moneyTabC = api;

  function applyMoneyRoute(route = rootWindow.Portal?.navigation?.read?.() || {}){
    if (!route.project || route.projectTab !== 'money' || !state.panelRoot || !state.summary || !state.active) return;
    const view = cleanText(route.moneyView);
    if (view === 'take_payment') {
      if (canManageMoney() && state.modal?.type !== 'take_payment') openModal({ type:'take_payment' });
    } else if (view === 'new_invoice') {
      // GP-60: the global Invoices tab's New invoice opens this project's Generate invoice dialog.
      // The agentic Generate Invoice leaves state.modal empty: it is open while state.agenticInvoice is (GP-531).
      if (canManageMoney() && state.modal?.type !== 'invoice' && !state.agenticInvoice && !moneyMutationBusy()) openModal({ type:'invoice' });
    } else if (viewForFilter(state.ledgerFilter) !== (view || 'overview') && !(view === 'ledger' && state.ledgerFilter === 'all')) {
      setLedgerFilter(filterForView(view), { route:false });
    }
    const receiptId = cleanText(route.receipt);
    if (!receiptId && state.receiptViewer) {
      state.receiptViewer.close?.({ fromRoute:true });
      state.receiptViewer = null;
    } else if (receiptId && cleanText(state.receiptViewer?.receiptId?.()) !== receiptId) {
      openReceiptViewer(receiptId, { fromRoute:true });
    }
  }
  rootWindow.Portal?.navigation?.registerHandler?.('project-money-c-route', { priority:600, apply:applyMoneyRoute });

  // The control's name, place, switch and access are inherited (GP-607); this is version C's own code.
  runtime?.registerApp?.({
    id: 'project.money',
    variant: 'c',
    kind: 'project_modal_app',
    terminologyKey: 'money.project_tab',
    icon: 'fa-dollar-sign',
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    panelHtml,
    mount: (context = {}) => mount(context)
  });
})();
