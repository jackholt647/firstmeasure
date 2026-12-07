/* public/libraries/apps/money/project-a.js
 * Version A of the project Financials tab (GP-607 split test, GP-608), picked in More apps by the development tools
 * audience (docs/architecture/dev-console.md, "App versions"); the Original is money/project.js. One page, no sub-tabs:
 * - the header carries the payment schedule as one indicator (a segment per payment, filled as it is paid; the next
 *   payment or what is overdue beside it) that opens the schedule, autopay and the ways to bill or collect;
 * - one money band: revenue, collected, costs and profit, and a bar of what the contract is made of;
 * - a slim ledger (one line an entry, grouped by month, filter chips with counts, search) beside a side column with
 *   the receipts still to review (Review steps through them, applying one opens the next) and the project's labor
 *   from payroll and the time clock, read only (time, labor pay, commissions, what is projected, the next payout).
 * Everything else opens as a dialog over the tab (a tray on a phone), the Original's flows under this file's own
 * names (mna- classes, data-mna- attributes), so both files can be on one page.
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
  // Modals holding a form are not redrawn by a background refresh, so what someone is typing survives it.
  const FORM_MODALS = new Set(['take_payment', 'add_payment', 'add_expense', 'invoice', 'settings', 'autopay']);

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
    // Version A: the New menu under its button, and the project's labor from payroll (null until read).
    menuOpen: false,
    labor: null,
    laborAt: 0,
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
    return `data-mna-busy ${moneyMutationBusy() ? 'disabled' : ''}`;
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
    return `<div class="mna-app" data-mna-root><div class="mna-shell" data-mna-shell><div class="mna-state" role="status" aria-live="polite"><i class="fas fa-circle-notch fa-spin"></i><span>${escapeHtml(loadingText())}</span></div></div><div data-mna-modal-layer></div></div>`;
  }

  function css(){
    return `
      .mna-app{height:100%;min-height:0;position:relative;container-type:inline-size;container-name:moneya;color:var(--fm-text,#101828)}
      .mna-app *{box-sizing:border-box}
      .mna-app [hidden]{display:none!important}
      .mna-shell{height:100%;min-height:0;display:flex;flex-direction:column;gap:12px;padding:16px 18px;background:var(--fm-surface-2,#f8fafc)}
      .mna-app[data-mna-inactive] .fa-spin{animation-play-state:paused}
      .mna-state{flex:1;min-height:120px;display:flex;align-items:center;justify-content:center;gap:8px;color:var(--fm-text-3,#667085);font-size:13px;font-weight:700}
      /* Header: the title, the payment schedule as one indicator, and the actions. */
      .mna-head{display:flex;align-items:center;gap:12px;flex:none;min-width:0}
      .mna-title{display:flex;align-items:center;gap:11px;min-width:0;flex:none}
      .mna-title>i{width:36px;height:36px;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);display:flex;align-items:center;justify-content:center;flex:none}
      .mna-title strong{font-size:18px;line-height:1.15;white-space:nowrap}
      .mna-sched{display:flex;align-items:center;gap:10px;height:38px;min-width:0;max-width:460px;padding:0 12px 0 10px;border:1px solid var(--fm-border,#e4e7ec);border-radius:999px;background:var(--fm-surface,#fff);color:inherit;font:inherit;text-align:left;cursor:pointer;transition:border-color .15s ease}
      .mna-sched:hover{border-color:rgba(var(--primary-rgb,217,48,37),.4)}
      .mna-sched:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .mna-sched>i{color:var(--fm-text-4,#98a2b3);font-size:12px;flex:none}
      .mna-segs{display:flex;gap:3px;width:clamp(72px,12cqi,150px);height:8px;flex:none}
      .mna-seg{flex:var(--w,1) 1 0;min-width:6px;border-radius:99px;background:var(--fm-surface-3,#f2f4f7);overflow:hidden}
      .mna-seg>b{display:block;height:100%;width:var(--p,0%);background:var(--primary,#d93025);border-radius:inherit}
      .mna-seg.due{background:var(--fm-warning-soft,#fef0c7)}.mna-seg.due>b{background:var(--fm-warning,#dc6803)}
      .mna-seg.overdue{background:repeating-linear-gradient(135deg,var(--fm-danger-soft,#fee4e2) 0 3px,var(--fm-danger-line,#fda29b) 3px 5px)}.mna-seg.overdue>b{background:var(--fm-danger,#d92d20)}
      .mna-sched-copy{display:flex;align-items:baseline;gap:8px;min-width:0;white-space:nowrap}
      .mna-sched-copy strong{font-size:12px;font-weight:800}
      .mna-sched-copy span{font-size:12px;font-weight:600;color:var(--fm-text-3,#667085);overflow:hidden;text-overflow:ellipsis}
      .mna-sched-copy .late{color:var(--fm-danger,#b42318);font-weight:700}
      .mna-actions{margin-left:auto;display:flex;align-items:center;gap:8px;flex:none}
      .mna-btn{height:38px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);padding:0 12px;font:inherit;font-size:12px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;white-space:nowrap;text-decoration:none;flex:none;transition:border-color .15s ease,color .15s ease,background-color .15s ease}
      .mna-btn:hover:not(:disabled){border-color:rgba(var(--primary-rgb,217,48,37),.4);color:var(--primary-readable,var(--primary,#d93025))}
      .mna-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .mna-btn.primary:hover:not(:disabled){background:var(--primary-dark,var(--primary,#d93025));border-color:var(--primary-dark,var(--primary,#d93025));color:var(--on-primary,#fff)}
      .mna-btn.icon{width:38px;padding:0}
      .mna-btn.small{height:32px;border-radius:9px;padding:0 10px}
      .mna-btn.small.icon{width:32px;padding:0}
      .mna-btn.ghost{border-color:transparent;background:transparent}
      .mna-btn.danger{color:var(--fm-danger,#b42318);border-color:var(--fm-danger-line,#fecdca)}
      .mna-btn.danger:hover:not(:disabled){color:var(--fm-danger,#b42318);border-color:var(--fm-danger,#f97066);background:var(--fm-danger-soft,#fef3f2)}
      .mna-btn:disabled{opacity:.5;cursor:not-allowed}
      .mna-btn.mna-has-setup{position:relative}
      .mna-setup-pill{display:inline-block;border:1px solid var(--fm-warning-line,#f2ca72);border-radius:20px;background:var(--fm-warning-soft,#fff0cb);color:var(--fm-warning,#794c00);padding:0 5px;font-size:9px;font-weight:700;line-height:14px;white-space:nowrap;box-shadow:0 1px 2px rgba(16,24,40,.12);cursor:pointer}
      .mna-btn .mna-setup-pill{position:absolute;top:-9px;right:-8px}
      .mna-add-item strong .mna-setup-pill{margin-left:6px;vertical-align:2px}
      .mna-btn .mna-setup-alert{position:absolute;top:-6px;right:-6px;width:20px;height:20px;border-radius:50%;background:var(--fm-surface,#fff);box-shadow:0 1px 3px rgba(16,24,40,.28);display:grid;place-items:center;color:var(--fm-warning,#f79009);font-size:11px;line-height:1;pointer-events:none}
      .mna-phone-only{display:none!important}
      /* The New menu: a small list under its button on a desktop, a tray on a phone. */
      .mna-menu-wrap{position:relative;flex:none}
      .mna-menu{position:absolute;z-index:70;top:calc(100% + 6px);right:0;width:300px;padding:6px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-elevated,#fff);box-shadow:var(--fm-shadow-lg,0 16px 40px rgba(16,24,40,.18))}
      .mna-add-list{display:flex;flex-direction:column;gap:2px}
      .mna-add-item{display:grid;grid-template-columns:34px minmax(0,1fr);align-items:center;gap:10px;min-height:46px;padding:6px 8px;border:0;border-radius:9px;background:none;font:inherit;color:var(--fm-text,#101828);text-align:left;cursor:pointer;width:100%}
      .mna-add-item:hover:not(:disabled),.mna-add-item:focus-visible{background:var(--fm-hover,rgba(16,24,40,.04));outline:none}
      .mna-add-item:disabled{opacity:.5;cursor:not-allowed}
      .mna-add-item>i{width:34px;height:34px;border-radius:9px;display:grid;place-items:center;background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.1));color:var(--primary-readable,var(--primary,#d93025));font-size:14px}
      .mna-add-item>span{min-width:0}
      .mna-add-item strong{display:block;font-size:13px;font-weight:700}
      .mna-add-item small{display:block;margin-top:1px;font-size:11px;color:var(--fm-text-3,#667085);line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-add-sep{height:1px;margin:4px 6px;background:var(--fm-border,#e4e7ec)}
      /* The money band: four figures and what the contract is made of. */
      .mna-band{flex:none;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;padding:12px 0 12px;min-width:0}
      .mna-fig{display:flex;flex-direction:column;gap:2px;min-width:0;padding:0 16px;border:0;border-left:1px solid var(--fm-border,#e4e7ec);background:none;font:inherit;color:inherit;text-align:left}
      .mna-fig:first-child{border-left:0}
      button.mna-fig{cursor:pointer}
      button.mna-fig:hover strong{color:var(--primary-readable,var(--primary,#d93025))}
      .mna-fig:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px;border-radius:6px}
      .mna-fig>span{font-size:11px;font-weight:700;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-fig>strong{font-size:20px;line-height:1.2;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;transition:color .15s ease}
      .mna-fig>small{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px;font-weight:600;color:var(--fm-text-4,#98a2b3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-fig.bad>strong{color:var(--fm-danger,#b42318)}
      .mna-fig.good>small b{color:var(--fm-success,#067647)}
      .mna-fig.bad>small b{color:var(--fm-danger,#b42318)}
      .mna-meter{flex:1 1 auto;max-width:90px;height:4px;border-radius:99px;background:var(--fm-surface-3,#f2f4f7);overflow:hidden}
      .mna-meter>b{display:block;height:100%;width:var(--p,0%);background:var(--primary,#d93025);border-radius:inherit}
      .mna-mix{grid-column:1/-1;display:flex;height:6px;margin:12px 16px 0;border-radius:99px;overflow:hidden;background:var(--fm-surface-3,#f2f4f7);gap:2px}
      .mna-mix>i{display:block;height:100%;flex:var(--w,0) 1 0;min-width:0}
      .mna-mix .spent{background:var(--fm-text-3,#667085)}
      .mna-mix .coming{background:var(--fm-border-strong,#d0d5dd)}
      .mna-mix .labor{background:repeating-linear-gradient(135deg,var(--fm-text-4,#98a2b3) 0 3px,var(--fm-border-strong,#d0d5dd) 3px 6px)}
      .mna-mix .profit{background:var(--primary,#d93025)}
      .mna-mix .loss{background:var(--fm-danger,#d92d20)}
      /* Ledger beside the side column. */
      .mna-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:12px}
      .mna-body.solo{grid-template-columns:minmax(0,1fr)!important}
      .mna-ledger{min-height:0;min-width:0;display:flex;flex-direction:column;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;overflow:hidden}
      .mna-side{min-height:0;min-width:0;overflow:auto;display:flex;flex-direction:column;gap:12px;scrollbar-width:thin}
      .mna-lbar{display:flex;align-items:center;gap:8px;padding:8px 10px 8px 8px;border-bottom:1px solid var(--fm-border,#e4e7ec);flex:none;min-width:0}
      .mna-chips{display:flex;align-items:center;gap:2px;min-width:0;flex:0 1 auto;overflow-x:auto;scrollbar-width:none}
      .mna-chips::-webkit-scrollbar{display:none}
      .mna-chip{height:30px;padding:0 10px;border:0;border-radius:999px;background:transparent;color:var(--fm-text-2,#344054);font:inherit;font-size:12px;font-weight:700;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;cursor:pointer;flex:none}
      .mna-chip:hover{background:var(--fm-hover,rgba(16,24,40,.04))}
      .mna-chip:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px}
      .mna-chip>small{font-size:10px;font-weight:800;color:var(--fm-text-4,#98a2b3);font-variant-numeric:tabular-nums}
      .mna-chip[aria-pressed="true"]{background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.1));color:var(--primary-readable,var(--primary,#d93025))}
      .mna-chip[aria-pressed="true"]>small{color:inherit;opacity:.7}
      .mna-chip>em{min-width:16px;height:16px;padding:0 4px;border-radius:99px;background:var(--fm-warning-soft,#fef0c7);color:var(--fm-warning,#b54708);font-size:10px;font-style:normal;font-weight:800;display:inline-grid;place-items:center}
      .mna-cat-select{height:30px;max-width:160px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);padding:0 8px;font:inherit;font-size:12px;font-weight:700;flex:none}
      .mna-find{position:relative;flex:1 1 140px;min-width:110px;max-width:240px;margin-left:auto}
      .mna-find i{position:absolute;left:10px;top:50%;transform:translateY(-50%);color:var(--fm-text-4,#98a2b3);font-size:11px;pointer-events:none}
      .mna-find input{width:100%;height:30px;border:1px solid var(--fm-border,#e4e7ec);border-radius:999px;padding:0 10px 0 28px;font:inherit;font-size:12px;outline:none;background:var(--fm-surface-2,#f8fafc);color:var(--fm-text,#101828)}
      .mna-find input:focus{border-color:var(--primary,#d93025);background:var(--fm-surface,#fff)}
      .mna-sort{width:30px;height:30px;border:0;border-radius:999px;background:transparent;color:var(--fm-text-3,#667085);cursor:pointer;flex:none}
      .mna-sort:hover{background:var(--fm-hover,rgba(16,24,40,.04));color:var(--fm-text,#101828)}
      .mna-rows{flex:1;min-height:0;overflow:auto;scrollbar-width:thin}
      .mna-month{position:sticky;top:0;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:8px;height:26px;padding:0 14px;background:var(--fm-surface-2,#f8fafc);border-bottom:1px solid var(--fm-border,#e4e7ec);font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--fm-text-3,#667085)}
      .mna-month>span:last-child{font-variant-numeric:tabular-nums;letter-spacing:0}
      .mna-row{display:grid;grid-template-columns:30px minmax(0,1fr) auto auto;align-items:center;gap:10px;width:100%;min-height:46px;padding:7px 14px;border:0;border-bottom:1px solid var(--fm-surface-3,#f2f4f7);background:none;font:inherit;color:inherit;text-align:left;cursor:pointer}
      .mna-row:hover{background:var(--fm-surface-2,#f8fafc)}
      .mna-row:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:-2px}
      .mna-ico{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467);font-size:11px;overflow:hidden;flex:none}
      .mna-ico.in{background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.1));color:var(--primary-readable,var(--primary,#d93025))}
      .mna-ico.rec{color:var(--fm-text-4,#98a2b3)}
      .mna-ico.img{border-radius:7px}
      .mna-row-flag{display:none}
      .mna-ico img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
      .mna-row-main{min-width:0}
      .mna-row-main strong{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-row-main strong i{color:var(--fm-text-4,#98a2b3);font-size:10px}
      .mna-row-main small{display:block;margin-top:1px;font-size:11px;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-amt{font-size:13px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right;min-width:72px}
      .mna-amt.out{color:var(--fm-text-2,#475467);font-weight:600}
      .mna-amt.rec{color:var(--fm-text-4,#98a2b3);font-weight:600}
      .mna-tag{display:inline-flex;align-items:center;gap:4px;max-width:110px;height:20px;padding:0 7px;border-radius:999px;font-size:10px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-transform:capitalize;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467)}
      .mna-tag.warn{background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708)}
      .mna-tag.bad{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
      .mna-empty{padding:34px 16px;text-align:center;color:var(--fm-text-4,#98a2b3);font-size:13px;font-weight:600}
      .mna-empty i{display:block;font-size:22px;margin-bottom:8px;color:var(--fm-border-strong,#d0d5dd)}
      /* Side cards: receipts to review, labor. */
      .mna-card{flex:none;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;padding:12px;min-width:0}
      .mna-card-head{display:flex;align-items:center;gap:8px;min-width:0}
      .mna-card-head>i{width:28px;height:28px;border-radius:8px;display:grid;place-items:center;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467);font-size:12px;flex:none}
      .mna-card-head>strong{font-size:13px;font-weight:800;white-space:nowrap}
      .mna-card-head>small{margin-left:auto;font-size:11px;font-weight:700;color:var(--fm-text-3,#667085);white-space:nowrap;font-variant-numeric:tabular-nums}
      .mna-card-head .mna-ok{color:var(--fm-success,#067647)}
      .mna-card-head .mna-todo{color:var(--fm-warning,#b54708)}
      .mna-rq{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-top:10px}
      .mna-rq>button{position:relative;aspect-ratio:3/4;border:1px solid var(--fm-border,#e4e7ec);border-radius:8px;overflow:hidden;background:var(--fm-surface-3,#f2f4f7);padding:0;cursor:zoom-in;color:var(--fm-text-4,#98a2b3);font:inherit;font-size:16px}
      .mna-rq>button img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:top center}
      .mna-rq>button>b{position:absolute;left:0;right:0;bottom:0;padding:10px 4px 3px;background:linear-gradient(transparent,rgba(16,24,40,.72));color:#fff;font-size:10px;font-weight:800;font-variant-numeric:tabular-nums;text-align:center}
      .mna-rq>button.more{display:grid;place-items:center;font-size:13px;font-weight:800;color:var(--fm-text-2,#344054);cursor:pointer}
      .mna-rq>button:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:1px}
      .mna-card-actions{display:flex;gap:6px;margin-top:10px}
      .mna-card-actions .mna-btn{flex:1 1 0;height:34px;border-radius:9px}
      .mna-drop{display:flex;align-items:center;justify-content:center;gap:8px;height:34px;margin-top:10px;border:1px dashed var(--fm-border-strong,#d0d5dd);border-radius:9px;background:none;color:var(--fm-text-3,#667085);font:inherit;font-size:12px;font-weight:700;cursor:pointer;width:100%}
      .mna-card-actions .mna-drop{margin-top:0;flex:1 1 0}
      .mna-drop:hover:not(:disabled),.mna-drop.over{border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025));background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.06))}
      .mna-drop:disabled{opacity:.5;cursor:not-allowed}
      .mna-lab-figs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 12px;margin-top:12px}
      .mna-lab-figs>div{min-width:0}
      .mna-lab-figs span{display:block;font-size:11px;font-weight:700;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-lab-figs strong{display:block;margin-top:1px;font-size:15px;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-lab-figs strong small{font-size:11px;font-weight:600;color:var(--fm-text-4,#98a2b3)}
      .mna-payout{display:flex;align-items:center;gap:8px;margin-top:12px;padding:8px 10px;border-radius:10px;background:var(--fm-surface-2,#f8fafc);font-size:12px;font-weight:600;color:var(--fm-text-2,#344054);min-width:0}
      .mna-payout>i{color:var(--fm-text-4,#98a2b3);flex:none}
      .mna-payout>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .mna-payout>b{margin-left:auto;font-variant-numeric:tabular-nums;white-space:nowrap}
      .mna-people{display:flex;flex-direction:column;gap:8px;margin-top:12px}
      .mna-person{display:grid;grid-template-columns:24px minmax(0,1fr) auto;align-items:center;gap:8px;font-size:12px;min-width:0}
      .mna-person>i{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467);font-size:9px;font-style:normal;font-weight:800}
      .mna-person>span{min-width:0}
      .mna-person>span>strong{display:block;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-person>span>small{display:block;height:3px;margin-top:4px;border-radius:99px;background:var(--fm-surface-3,#f2f4f7);overflow:hidden}
      .mna-person>span>small>b{display:block;height:100%;width:var(--p,0%);background:var(--fm-text-4,#98a2b3);border-radius:inherit}
      .mna-person>b{font-weight:700;font-variant-numeric:tabular-nums;color:var(--fm-text-2,#344054);white-space:nowrap}
      .mna-live{display:inline-flex;align-items:center;gap:5px;color:var(--fm-success,#067647)!important}
      .mna-live::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
      .mna-card-note{margin:10px 0 0;font-size:12px;font-weight:600;color:var(--fm-text-4,#98a2b3)}
      /* Schedule and profit dialogs. */
      .mna-plan{display:flex;flex-direction:column;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;overflow:hidden}
      .mna-plan-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 12px;align-items:center;padding:10px 12px;border-bottom:1px solid var(--fm-surface-3,#f2f4f7)}
      .mna-plan-row:last-child{border-bottom:0}
      .mna-plan-row strong{display:flex;align-items:center;gap:6px;min-width:0;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-plan-row strong i{color:var(--fm-text-4,#98a2b3);font-size:10px}
      .mna-plan-row>b{font-size:13px;font-variant-numeric:tabular-nums;text-align:right}
      .mna-plan-row>small{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--fm-text-3,#667085);min-width:0}
      .mna-plan-row>small:last-child{justify-content:flex-end;font-variant-numeric:tabular-nums}
      .mna-plan-row .mna-meter{max-width:none;flex:1 1 auto}
      .mna-plan-row.paid{opacity:.6}
      .mna-pl{display:flex;flex-direction:column;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;overflow:hidden}
      .mna-pl>div{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;font-size:13px;border-bottom:1px solid var(--fm-surface-3,#f2f4f7)}
      .mna-pl>div:last-child{border-bottom:0}
      .mna-pl>div>span{display:flex;align-items:center;gap:8px;min-width:0;color:var(--fm-text-2,#344054)}
      .mna-pl>div>span>i{width:10px;height:10px;border-radius:3px;flex:none;background:var(--dot,var(--fm-text-4,#98a2b3))}
      .mna-pl>div>b{font-variant-numeric:tabular-nums;white-space:nowrap}
      .mna-pl>div.sub{padding-left:30px;font-size:12px}
      .mna-pl>div.sub>b{font-weight:600;color:var(--fm-text-2,#475467)}
      .mna-pl>div.total{background:var(--fm-surface-2,#f8fafc);font-weight:800}
      .mna-pl>div.total.bad>b{color:var(--fm-danger,#b42318)}
      .mna-thumb{width:34px;height:34px;border-radius:8px;flex:none;display:grid;place-items:center;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467);overflow:hidden;border:0;padding:0;font-size:13px}
      .mna-thumb img{width:100%;height:100%;object-fit:cover;object-position:top center;display:block}
      button.mna-thumb{cursor:zoom-in}
      .mna-cat{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:3px 8px;border-radius:999px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054);font-size:11px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-status{display:inline-flex;align-items:center;max-width:100%;border-radius:999px;padding:3px 8px;font-size:11px;font-weight:700;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-transform:capitalize}
      .mna-status.due,.mna-status.open,.mna-status.partially_paid,.mna-status.pending,.mna-status.needs_review,.mna-status.ready,.mna-status.issued,.mna-status.sent{background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708)}
      .mna-status.overdue,.mna-status.failed,.mna-status.refunded,.mna-status.void,.mna-status.voided,.mna-status.paused{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
      .mna-amount{text-align:right;font-variant-numeric:tabular-nums;font-weight:700;white-space:nowrap}
      .mna-amount.out{color:var(--fm-text-2,#475467);font-weight:600}
      .mna-amount.doc{color:var(--fm-text-4,#98a2b3);font-weight:600}
      .mna-input,.mna-select{width:100%;height:38px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);padding:0 10px;font:inherit;font-size:13px;color:var(--fm-text,#101828);outline:none}
      .mna-input:focus,.mna-select:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.12)}
      .mna-review-progress{height:3px;background:var(--fm-surface-3,#f2f4f7);flex:none}
      .mna-review-progress>b{display:block;height:100%;width:var(--p,0%);background:var(--primary,#d93025);transition:width .25s ease}
      /* Tab-local modals keep their own dimming: the window manager's backdrop pass skips them (data-fm-window-backdrop="off"). */
      .mna-modal-shade{position:absolute;inset:0;z-index:80;background:var(--fm-scrim,rgba(16,24,40,.42));display:flex;align-items:center;justify-content:center;padding:18px}
      .mna-modal-shade.top{z-index:90}
      .mna-modal{position:relative;width:min(520px,100%);max-height:100%;display:flex;flex-direction:column;background:var(--fm-surface,#fff);border-radius:14px;box-shadow:0 24px 70px rgba(15,23,42,.28);overflow:hidden}
      .mna-modal.wide{width:min(760px,100%)}
      .mna-modal.xwide{width:min(980px,100%)}
      .mna-modal-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px;border-bottom:1px solid var(--fm-border,#eaecf0);flex:none}
      .mna-modal-head>div{display:flex;align-items:center;gap:10px;min-width:0}
      .mna-modal-head strong{font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-modal-body{padding:16px;overflow:auto;min-height:0;display:flex;flex-direction:column;gap:14px}
      .mna-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--fm-border,#eaecf0);background:var(--fm-surface-2,#fcfcfd);flex:none;flex-wrap:wrap}
      .mna-modal-foot .mna-spacer{margin-right:auto}
      .mna-intake-modal{width:min(940px,100%);padding:18px;overflow:auto}
      .mna-intake-modal>.mna-btn.icon{position:absolute;right:14px;top:14px;z-index:2}
      /* Leading to payment setup, the close is a guided setup's (.gxs-close, GP-156). */
      .mna-intake-modal:has(>:where([data-mna-payment-intake])>*>:where(.fmpi-modal)>.fmpi-setup-head)>.mna-btn.icon{width:36px;height:36px;top:12px;right:12px;border-color:transparent;border-radius:10px;background:rgba(255,255,255,.9);color:var(--fm-text-2,#475467);font-size:16px}
      .mna-intake-modal:has(>:where([data-mna-payment-intake])>*>:where(.fmpi-modal)>.fmpi-setup-head)>.mna-btn.icon:hover{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text,#101828)}
      .mna-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
      .mna-form label{display:flex;flex-direction:column;gap:5px;font-size:12px;font-weight:700;color:var(--fm-text-2,#344054);min-width:0}
      .mna-form .wide{grid-column:1/-1}
      .mna-form .fm-select-list-menu{font-weight:500}
      .mna-form label.mna-check{flex-direction:row;align-items:flex-start;gap:8px;font-weight:600}
      .mna-form label.mna-check input{margin-top:2px}
      .mna-form-actions{grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
      .mna-input,.mna-select{width:100%;height:38px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);padding:0 10px;font:inherit;font-size:13px;color:var(--fm-text,#101828);outline:none}
      textarea.mna-input{height:auto;min-height:64px;padding:8px 10px;resize:vertical}
      .mna-input[readonly]{background:var(--fm-surface-2,#f9fafb);color:var(--fm-text-2,#475467)}
      .mna-help{display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;color:var(--fm-text-4,#98a2b3);font-size:11px;cursor:help}
      .mna-facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px}
      .mna-facts div{min-width:0}
      .mna-facts span{display:block;font-size:11px;font-weight:700;color:var(--fm-text-3,#667085)}
      .mna-facts strong{display:block;margin-top:2px;font-size:13px;overflow-wrap:anywhere}
      .mna-note{margin:0;padding:10px 12px;border-radius:10px;background:var(--fm-surface-2,#f9fafb);color:var(--fm-text-2,#475467);font-size:13px}
      .mna-amount-hero{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
      .mna-amount-hero strong{font-size:26px;font-variant-numeric:tabular-nums}
      .mna-receipt-strip{display:flex;gap:8px;flex-wrap:wrap}
      .mna-receipt-strip .mna-thumb{width:52px;height:52px;border-radius:10px}
      .mna-lines{display:flex;flex-direction:column;border:1px solid var(--fm-border,#eaecf0);border-radius:10px;overflow:hidden}
      .mna-lines div{display:flex;justify-content:space-between;gap:10px;padding:8px 10px;font-size:13px;border-bottom:1px solid var(--fm-surface-3,#f2f4f7)}
      .mna-lines div:last-child{border-bottom:0}
      .mna-sub-panel{border:1px solid var(--fm-border,#eaecf0);border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:10px}
      .mna-sub-panel>strong{font-size:13px}
      .mna-alloc-row{display:grid;grid-template-columns:minmax(0,1fr) 120px;gap:8px;align-items:end}
      .mna-alert{display:flex;align-items:flex-start;gap:8px;border-radius:10px;padding:10px 12px;font-size:12px;font-weight:600;background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#93370d)}
      .mna-invoice-setup{flex-wrap:wrap;align-items:center;border:1px solid var(--fm-warning-line,#f2ca72)}.mna-invoice-setup>span{flex:1 1 150px;min-width:0;line-height:1.4}
      .mna-alert.error{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
      .mna-list{display:flex;flex-direction:column;border:1px solid var(--fm-border,#eaecf0);border-radius:12px;overflow:hidden}
      .mna-list-row{display:flex;align-items:center;gap:10px;padding:9px 12px;border-bottom:1px solid var(--fm-surface-3,#f2f4f7);min-width:0}
      .mna-list-row:last-child{border-bottom:0}
      .mna-list-row>div{flex:1;min-width:0}
      .mna-list-row strong{display:block;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-list-row small{display:block;font-size:11px;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-list-row .mna-amount{flex:none}
      .mna-list-row .mna-input{height:32px}
      .mna-dot{width:10px;height:10px;border-radius:50%;flex:none;background:var(--dot,#98a2b3)}
      .mna-section-label{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:800;color:var(--fm-text-2,#344054)}
      .mna-switch{position:relative;display:inline-flex;align-items:center;flex:none;cursor:pointer}
      .mna-switch input{position:absolute;width:1px;height:1px;opacity:0}
      .mna-switch span{width:36px;height:20px;padding:2px;border-radius:999px;background:var(--fm-border-strong,#d0d5dd);transition:background .16s ease}
      .mna-switch span::after{content:"";display:block;width:16px;height:16px;border-radius:50%;background:var(--fm-surface,#fff);box-shadow:0 1px 3px rgba(16,24,40,.3);transition:transform .16s ease}
      .mna-switch input:checked+span{background:var(--primary,#d93025)}
      .mna-switch input:checked+span::after{transform:translateX(16px)}
      .mna-switch input:focus-visible+span{box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.14)}
      .mna-switch-field{display:flex!important;flex-direction:row!important;align-items:center;justify-content:space-between;gap:10px;height:38px}
      .mna-sr{position:absolute!important;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
      /* Generate invoice (GP-104): the invoice document's own workflow, one step with its live preview beside it, as in Docs. */
      .mna-modal.mna-invoice-modal{width:min(1180px,100%);height:min(860px,100%)}
      .mna-invoice-modal .mna-modal-body{flex:1 1 auto;padding:0;gap:0;overflow:hidden}
      .mna-invoice-setup{flex:none;margin:12px 16px 0}
      .mna-invoice-flow{flex:1 1 auto;min-height:0;display:flex}
      .mna-invoice-flow>.fmdw{flex:1 1 auto}
      .mna-invoice-flow .fmdw-step-head{display:none}
      .mna-invoice-state{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:40px 16px;text-align:center;color:var(--fm-text-3,#667085);font-size:13px;font-weight:600}
      .mna-invoice-state i{font-size:22px;color:var(--fm-text-4,#98a2b3)}
      .mna-invoice-state.error i{color:var(--fm-danger,#b42318)}
      .mna-invoice-foot-total{display:flex;align-items:baseline;gap:10px;margin-right:auto;font-size:13px;font-weight:700;color:var(--fm-text-2,#475467)}
      .mna-invoice-foot-total strong{font-size:18px;font-weight:800;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums}
      .mna-modal.mna-receipt-screen{width:min(1180px,100%);height:min(820px,100%)}
      .mna-receipt-screen .mna-modal-head>div:first-child{flex:1}
      .mna-receipt-nav{display:flex;align-items:center;gap:6px;flex:none}
      .mna-receipt-nav>span{min-width:46px;text-align:center;font-size:12px;font-weight:700;color:var(--fm-text-3,#667085);font-variant-numeric:tabular-nums}
      .mna-receipt-badge{display:inline-flex;align-items:center;gap:5px;flex:none;border-radius:999px;padding:4px 9px;font-size:11px;font-weight:800;white-space:nowrap}
      .mna-receipt-badge.done{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}
      .mna-receipt-badge.todo{background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708)}
      .mna-receipt-screen-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1.15fr) minmax(340px,.85fr)}
      .mna-receipt-preview{position:relative;min-width:0;min-height:0;background:#101828;display:flex;align-items:center;justify-content:center;overflow:hidden}
      .mna-receipt-preview>img{max-width:100%;max-height:100%;object-fit:contain;display:block}
      .mna-receipt-preview>iframe{width:100%;height:100%;border:0;background:var(--fm-surface,#fff)}
      .mna-receipt-file{display:flex;flex-direction:column;align-items:center;gap:10px;padding:20px;text-align:center;color:#d0d5dd;font-size:12px;font-weight:600}
      .mna-receipt-file>i{font-size:48px}
      .mna-receipt-file strong{color:#fff;font-size:13px;overflow-wrap:anywhere}
      .mna-receipt-file a{margin-top:6px;border:1px solid #667085;border-radius:9px;padding:8px 12px;color:#fff;text-decoration:none;font-weight:800}
      .mna-receipt-panel{min-width:0;min-height:0;overflow:auto;padding:16px;display:flex;flex-direction:column;gap:12px;border-left:1px solid var(--fm-border,#eaecf0)}
      .mna-receipt-done{display:flex;align-items:flex-start;gap:10px;border-radius:10px;padding:10px 12px;background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647);font-size:12px;font-weight:700}
      .mna-receipt-done i{font-size:16px;margin-top:1px}
      .mna-receipt-done small{display:block;margin-top:2px;font-weight:600;color:var(--fm-success,#027a48)}
      .mna-receipt-targets{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
      .mna-receipt-targets>.mna-section-label,.mna-receipt-targets>.mna-empty{grid-column:1/-1}
      .mna-optional{font-weight:500;color:var(--fm-text-4,#98a2b3)}
      .mna-setting-row strong{white-space:normal!important}
      /* GP-481: which details recording a payment requires, a row of toggles per kind. */
      .mna-record-req{align-items:flex-start;flex-wrap:wrap}.mna-list-row.mna-record-req>strong{flex:0 0 108px;padding-top:5px}.mna-req-chips{display:flex;flex-wrap:wrap;gap:6px;flex:1 1 220px;min-width:0}
      .mna-req-chip{border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:var(--fm-surface,#fff);padding:5px 10px;font:inherit;font-size:12px;font-weight:700;color:var(--fm-text-2,#475467);cursor:pointer}.mna-req-chip[aria-pressed="true"]{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary,#d93025)}.mna-req-chip:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .mna-setting-row small{display:block;margin-top:2px;font-size:11px;color:var(--fm-text-3,#667085);white-space:normal!important;overflow:visible!important}
      .mna-receipt-target-choice{min-width:0;display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:9px;border:1px solid var(--fm-border,#eaecf0);border-radius:10px;padding:9px 10px;cursor:pointer}
      .mna-receipt-target-choice:has(>input:checked){border-color:rgba(var(--primary-rgb,217,48,37),.4);background:rgba(var(--primary-rgb,217,48,37),.05)}
      .mna-receipt-target-choice input{accent-color:var(--primary,#d93025)}
      .mna-receipt-target-choice>span{min-width:0}
      .mna-receipt-target-choice>span>strong,.mna-receipt-target-choice>span>span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-receipt-target-choice strong{font-size:12px}
      .mna-receipt-target-choice span span{font-size:11px;color:var(--fm-text-3,#667085)}
      .mna-receipt-loading{min-height:260px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;color:var(--fm-text-2,#475467);font-weight:700;padding:20px;text-align:center}
      .mna-receipt-loading i{font-size:26px;color:var(--primary,#d93025)}
      .mna-receipt-lines summary{font-size:12px;font-weight:700;cursor:pointer;color:var(--fm-text-2,#475467)}
      .mna-receipt-lines div{display:flex;justify-content:space-between;gap:8px;padding-top:5px;font-size:12px;color:var(--fm-text-3,#667085)}
      .mna-batch-summary{display:flex;align-items:center;gap:8px;color:var(--fm-text-2,#475467);font-size:12px;font-weight:700}
      .mna-batch-item{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:11px;border:1px solid var(--fm-border,#eaecf0);border-radius:10px;padding:10px}
      .mna-batch-icon{width:34px;height:34px;border-radius:9px;display:grid;place-items:center;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-3,#667085)}
      .mna-batch-item.ready .mna-batch-icon{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
      .mna-batch-item.error .mna-batch-icon{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
      .mna-batch-copy{min-width:0}
      .mna-batch-copy strong,.mna-batch-copy span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mna-batch-copy strong{font-size:13px}
      .mna-batch-copy span{margin-top:2px;color:var(--fm-text-3,#667085);font-size:11px}
      .mna-batch-match{color:var(--primary-readable,var(--primary,#d93025))!important}
      .mna-muted{color:var(--fm-text-3,#667085);font-size:12px;font-weight:600}
      .mna-spin{animation:mna-spin .9s linear infinite}
      @keyframes mna-spin{to{transform:rotate(360deg)}}
      @container moneya (max-width:1180px){.mna-actions .mna-btn.collapse span{display:none}.mna-actions .mna-btn.collapse{width:38px;padding:0}.mna-fig>strong{font-size:18px}}
      @container moneya (max-width:1000px){.mna-sched-copy span:not(.late){display:none}.mna-body{grid-template-columns:minmax(0,1fr) 260px}}
      @container moneya (max-width:820px){
        .mna-receipt-screen-body{grid-template-columns:1fr;grid-template-rows:minmax(220px,40%) auto;overflow:auto}
        .mna-receipt-panel{border-left:0;border-top:1px solid var(--fm-border,#eaecf0);overflow:visible}
        .mna-receipt-badge span{display:none}
        .mna-shell{overflow:auto}
        .mna-body{flex:none;grid-template-columns:minmax(0,1fr);display:flex;flex-direction:column}
        .mna-side{order:-1;overflow:visible;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}
        .mna-ledger{flex:none;min-height:420px;overflow:visible}
        .mna-rows{overflow:visible}
        .mna-band{grid-template-columns:repeat(2,minmax(0,1fr));row-gap:12px}
        .mna-fig:nth-child(3){border-left:0}
      }
      @container moneya (max-width:640px){
        .mna-shell{padding:10px;gap:10px}
        .mna-head{flex-wrap:wrap;gap:10px}
        .mna-title strong{font-size:16px}
        .mna-sched{order:3;flex:1 1 100%;max-width:none;height:40px}
        .mna-segs{flex:1 1 auto;width:auto;max-width:none}
        .mna-sched-copy span{display:inline}
        .mna-sched-copy span.wide{display:none}
        .mna-actions .mna-btn.mna-desk-only{display:none}
        .mna-actions .mna-btn.icon{width:42px;height:42px;border-radius:12px;font-size:16px}
        .mna-phone-only{display:inline-flex!important}
        .mna-menu{display:none}
        .mna-band{padding:10px 0}
        .mna-fig{padding:0 12px}
        .mna-fig>strong{font-size:17px}
        .mna-mix{margin:10px 12px 0}
        .mna-side{grid-template-columns:minmax(0,1fr)}
        .mna-lbar{flex-wrap:wrap;padding:6px}
        .mna-chips{flex:1 1 100%;order:2}
        .mna-find{flex:1 1 auto;max-width:none}
        .mna-row{grid-template-columns:30px minmax(0,1fr) auto;padding:8px 12px;min-height:52px}
        .mna-row .mna-tag{display:none}
        .mna-row[data-mna-flag]>.mna-ico{position:relative;overflow:visible}
        .mna-row[data-mna-flag]>.mna-ico::after{content:"";position:absolute;top:-2px;right:-2px;width:9px;height:9px;border-radius:50%;border:2px solid var(--fm-surface,#fff);background:var(--fm-warning,#f79009)}
        .mna-row[data-mna-flag="bad"]>.mna-ico::after{background:var(--fm-danger,#d92d20)}
        .mna-row[data-mna-flag]>.mna-ico.img img{border-radius:7px}
        .mna-form,.mna-facts{grid-template-columns:1fr}
        .mna-facts.pair{grid-template-columns:repeat(2,minmax(0,1fr))}
        /* Phone: every money dialog is a tray rising from the bottom (GP-4); bindTray drags it away. */
        .mna-modal-shade{padding:0;align-items:flex-end;backdrop-filter:none}
        .mna-modal,.mna-modal.wide,.mna-modal.xwide,.mna-modal.mna-invoice-modal{width:100%;max-height:calc(100% - 28px);border-radius:18px 18px 0 0;box-shadow:0 -9px 28px rgba(15,23,42,.3)}
        .mna-modal.mna-tray-in{animation:mna-tray-up .3s cubic-bezier(.2,.8,.2,1)}
        .mna-modal[data-mna-tray-drag]{padding-top:10px}
        .mna-modal[data-mna-tray-drag]::before{content:"";position:absolute;top:6px;left:50%;width:38px;height:4px;margin-left:-19px;border-radius:2px;background:var(--fm-border-strong,#d0d5dd);pointer-events:none}
        .mna-modal[data-mna-tray-drag]>.mna-modal-head{touch-action:none;padding-top:8px}
        .mna-intake-modal[data-mna-tray-drag]{padding-top:24px}
        .mna-modal-foot .mna-btn{height:44px;font-size:13px}
        .mna-modal.mna-add-modal .mna-modal-body{padding:6px 8px 14px}
        .mna-add-modal .mna-add-item{min-height:58px}
        .mna-add-modal .mna-add-item>i{width:40px;height:40px;font-size:16px}
        .mna-add-modal .mna-add-item small{white-space:normal}
        .mna-modal.mna-invoice-modal{height:calc(100% - 28px)}
        .mna-invoice-modal .mna-modal-foot{padding:10px 16px 14px}
        .mna-invoice-modal .mna-modal-foot .mna-invoice-cancel{display:none}
        .mna-invoice-modal .mna-modal-foot [data-mna-invoice-submit]{flex:1 1 150px}
        .mna-invoice-foot-total{width:100%;justify-content:space-between;margin-right:0}
        .mna-invoice-foot-total strong{font-size:20px}
      }
      @keyframes mna-tray-up{from{transform:translateY(100%)}to{transform:none}}
      @media (prefers-reduced-motion:reduce){.mna-modal.mna-tray-in{animation:none}.mna-review-progress>b{transition:none}}
    `;
  }

  function injectCSS(){
    let style = document.getElementById('money-tab-a-css');
    if (!style) {
      style = document.createElement('style');
      style.id = 'money-tab-a-css';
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
    if (!state.labor || Date.now() - (state.laborAt || 0) > 60000) void loadLabor().catch(() => { state.labor = { hidden:true }; });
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
  // One page: a header (the title, the payment schedule as one indicator, the actions), the money band (four figures
  // and what the contract is made of) and, below, the ledger beside a side column holding receipts to review and the
  // project's labor. Clicks are delegated to the app's root once, so a redraw is a patch of what changed
  // (PlatformUI.patchChildren) and never rebinds or loses the search box, scroll or focus.

  function rootNode(){
    if (!state.panelRoot) return null;
    let root = state.panelRoot.matches?.('[data-mna-root]') ? state.panelRoot : state.panelRoot.querySelector('[data-mna-root]');
    if (!root) {
      state.panelRoot.innerHTML = panelHtml();
      root = state.panelRoot.querySelector('[data-mna-root]');
    }
    if (!root.querySelector('[data-mna-shell]')) root.insertAdjacentHTML('afterbegin', '<div class="mna-shell" data-mna-shell></div>');
    if (!root.querySelector('[data-mna-modal-layer]')) root.insertAdjacentHTML('beforeend', '<div data-mna-modal-layer></div>');
    if (!root.dataset.mnaBound) {
      root.dataset.mnaBound = '1';
      root.addEventListener('click', onShellClick);
      root.addEventListener('input', onShellInput);
      root.addEventListener('change', onShellChange);
      root.addEventListener('dragover', onShellDrag);
      root.addEventListener('dragleave', onShellDrag);
      root.addEventListener('drop', onShellDrop);
    }
    return root;
  }

  function isPhone(){
    return (rootNode()?.clientWidth || rootWindow.innerWidth) <= 640;
  }

  // ---- Payment schedule: one indicator in the header ------------------------------------------------------------

  function obligationState(item){
    const amount = cents(item.amount_cents);
    const paid = Math.min(amount, cents(item.allocated_cents));
    const status = statusClass(item.status || 'scheduled');
    const remaining = Math.max(0, amount - paid);
    const due = cleanText(item.due_at).slice(0, 10);
    const settled = ['paid', 'void'].includes(status) || (amount > 0 && remaining === 0);
    const overdue = !settled && (status === 'overdue' || (!!due && due < todayKey()));
    const tone = settled ? 'paid' : overdue ? 'overdue' : status === 'due' || (!!due && due <= todayKey()) ? 'due' : 'scheduled';
    return { amount, paid, remaining, due, settled, overdue, tone, share:amount > 0 ? Math.round((paid / amount) * 100) : 0 };
  }

  function scheduleStats(){
    const rows = filteredObligations().filter((item) => statusClass(item.status) !== 'void');
    const states = rows.map((item) => ({ item, ...obligationState(item) }));
    const open = states.filter((entry) => !entry.settled).sort((left, right) => (left.due || '9999').localeCompare(right.due || '9999'));
    return {
      rows:states,
      total:states.reduce((sum, entry) => sum + entry.amount, 0),
      paid:states.reduce((sum, entry) => sum + entry.paid, 0),
      settledCount:states.filter((entry) => entry.settled).length,
      overdue:states.filter((entry) => entry.overdue),
      next:open[0] || null
    };
  }

  function scheduleIndicatorHtml(){
    const stats = scheduleStats();
    if (!stats.rows.length) return '';
    const largest = Math.max(...stats.rows.map((entry) => entry.amount), 1);
    const segments = stats.rows.map((entry) => `<span class="mna-seg ${entry.tone}" style="--w:${Math.max(.35, entry.amount / largest).toFixed(2)};--p:${entry.share}%"><b></b></span>`).join('');
    const remaining = Math.max(0, stats.total - stats.paid);
    const next = stats.next;
    const late = stats.overdue.length;
    const nextText = next ? `${(globalThis.PlatformLanguage?.text("money","mna_next","Next") ?? "Next")} ${money(next.remaining)}${next.due ? ` · ${shortDate(next.due).replace(/,? \d{4}$/, '')}` : ''}` : (globalThis.PlatformLanguage?.text("money","mna_paid_in_full","Paid in full") ?? "Paid in full");
    const autopay = state.autopay && cleanText(state.autopay.status) !== 'paused';
    const tip = [`${money(stats.paid)} of ${money(stats.total)} collected`, remaining ? `${money(remaining)} to go` : '', late ? `${late} overdue` : '', autopay ? 'Autopay on' : ''].filter(Boolean).join(' · ');
    return `<button type="button" class="mna-sched" data-mna-open-modal="schedule" data-mna-key="sched" aria-label="${escapeHtml(`${term('payment_schedule')}: ${tip}`)}" data-fm-tooltip="${escapeHtml(tip)}">
      <span class="mna-segs" aria-hidden="true">${segments}</span>
      <span class="mna-sched-copy"><strong>${stats.settledCount}/${stats.rows.length} ${escapeHtml((globalThis.PlatformLanguage?.text("money","mna_paid","paid") ?? "paid"))}</strong>${late ? `<span class="late">${escapeHtml(((v0) => globalThis.PlatformLanguage?.text("money","mna_overdue_count",`${v0} overdue`,{v0}) ?? `${v0} overdue`)(late))}</span>` : `<span>${escapeHtml(nextText)}</span>`}</span>
      ${autopay ? '<i class="fas fa-arrows-rotate" aria-hidden="true"></i>' : '<i class="fas fa-chevron-down" aria-hidden="true"></i>'}
    </button>`;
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

  // Autopay is offered under the schedule when the organization resolves a payment provider and the customer has
  // saved methods (or an enrollment already exists); it opens its own dialog.
  function autopayRowHtml(){
    if (!canManageMoney()) return '';
    const providerReady = !!state.paymentIntakeConfig?.config?.provider;
    const autopay = state.autopay;
    if (!providerReady || (!autopay && !autopaySavedMethods().length)) return '';
    const paused = cleanText(autopay?.status) === 'paused';
    const status = !autopay ? 'Off' : paused ? 'Paused' : 'Active';
    return `<button type="button" class="mna-list-row" data-mna-autopay data-mna-open-modal="autopay" style="border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer;width:100%">
      <span class="mna-thumb" aria-hidden="true"><i class="fas fa-arrows-rotate"></i></span><div><strong>${(globalThis.PlatformLanguage?.htmlText("money","m_adb80fcef9bf78","Autopay") ?? "Autopay")}</strong><small>${escapeHtml(autopay ? cleanText(autopay.method_label, 'Saved payment method') : 'Charge a saved payment method when payments come due.')}</small></div>
      <span class="mna-status ${!autopay ? '' : paused ? 'paused' : 'active'}" data-mna-autopay-status>${escapeHtml(status)}</span>
    </button>`;
  }

  function scheduleModalHtml(){
    const schedules = state.summary?.schedules || [];
    const stats = scheduleStats();
    const select = schedules.length > 1
      ? `<select class="mna-select" data-mna-schedule aria-label="${escapeHtml(term('payment_schedule'))}"><option value="all"${state.activeScheduleId === 'all' ? ' selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("money","m_61df468d92e238","All") ?? "All")}</option>${schedules.map((schedule, index) => `<option value="${escapeHtml(schedule.id)}"${state.activeScheduleId === cleanText(schedule.id) ? ' selected' : ''}>${escapeHtml(schedule.title || ((v0) => globalThis.PlatformLanguage?.text("money","m_02d86b107dab82",`Proposal ${v0}`,{v0}) ?? `Proposal ${v0}`)(index + 1))}</option>`).join('')}</select>`
      : '';
    const rows = stats.rows.map(({ item, amount, paid, remaining, due, settled, overdue, share }) => {
      const recurring = cleanText(item.due_rule) === 'recurring' || item.metadata?.recurring === true;
      const status = overdue ? 'overdue' : statusClass(item.status || 'scheduled');
      return `<div class="mna-plan-row ${settled ? 'paid' : ''}">
        <strong>${recurring ? '<i class="fas fa-repeat" aria-hidden="true"></i>' : ''}${escapeHtml(item.label || 'Payment')}</strong><b>${escapeHtml(money(amount))}</b>
        <small><span class="mna-status ${escapeHtml(status)}">${escapeHtml(titleText(status))}</span><span class="mna-meter" style="--p:${share}%"><b></b></span></small>
        <small>${escapeHtml(settled ? `${money(paid)} paid` : `${money(remaining)} · ${due ? shortDate(due) : 'Not due yet'}`)}</small>
      </div>`;
    }).join('');
    const body = `${select}<div class="mna-facts pair">${fact(term('collected'), money(stats.paid))}${fact(term('remaining'), money(Math.max(0, stats.total - stats.paid)))}</div>
      ${rows ? `<div class="mna-plan">${rows}</div>` : `<div class="mna-empty">${(globalThis.PlatformLanguage?.htmlText("money","m_54006129c09b01","No scheduled payments.") ?? "No scheduled payments.")}</div>`}
      ${autopayRowHtml()}`;
    const manage = canManageMoney();
    const foot = manage ? `<button type="button" class="mna-btn mna-spacer" data-mna-open-modal="invoice" ${busyAttr()}><i class="fas fa-file-invoice-dollar"></i>${escapeHtml(term('generate_invoice'))}</button><button type="button" class="mna-btn primary" data-mna-take-payment ${busyAttr()}><i class="fas fa-credit-card"></i>${escapeHtml(term('take_collected_payment'))}</button>` : '';
    return modalFrame({ title:term('payment_schedule'), icon:'fa-calendar-days', body, foot });
  }

  // ---- Labor: payroll and the time clock, read only ----------------------------------------------------------------
  // The payroll ledger's accrued earnings tagged to the project (labor and commissions) are already in the cost
  // forecast (payments/expenses.ts adds them as system expense lists). What is not: commissions still projected, and
  // time on the clock that hourly pay has not tagged to the project, valued at each person's own hourly earnings.

  const LABOR_KINDS = ['hourly', 'salary', 'piece_rate'];
  function isCommission(entry){
    return cleanText(entry.kind) === 'commission' || cleanText(entry.subgroup) === 'commission';
  }

  function laborStartDate(){
    const today = new Date();
    const floor = new Date(today.getTime() - 365 * 86400000);
    const created = new Date(cleanText(state.project?.created_at, state.project?.createdAt));
    const start = Number.isNaN(created.getTime()) ? new Date(today.getTime() - 180 * 86400000) : created < floor ? floor : created;
    return `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
  }

  async function loadLabor(){
    const api = rootWindow.PayrollAPI;
    const requestedOrgId = orgId();
    const requestedProjectId = projectId();
    if (!api?.ledger?.list || !requestedOrgId || !requestedProjectId) { state.labor = { hidden:true }; return; }
    const sequence = ++state.laborSequence;
    state.laborAt = Date.now();
    const from = laborStartDate();
    const through = todayKey();
    const quiet = (promise) => Promise.resolve(promise).then((value) => ({ value }), (error) => ({ error }));
    const [ledger, sheets] = await Promise.all([
      quiet(api.ledger.list(requestedOrgId, { project_id:requestedProjectId, limit:1000 })),
      quiet(api.timesheets?.list ? api.timesheets.list(requestedOrgId, { from, through, limit:1000 }) : Promise.reject(new Error('unavailable')))
    ]);
    if (sequence !== state.laborSequence || requestedProjectId !== projectId() || requestedOrgId !== orgId()) return;
    // Payroll is read only by those who may see it: refused or unavailable, the card is simply not there.
    if (ledger.error && sheets.error) { state.labor = { hidden:true }; renderMainIfActive(); return; }
    const entries = (ledger.value?.entries || []).filter((entry) => cleanText(entry.project_id) === requestedProjectId && cleanText(entry.state) !== 'void' && !cleanText(entry.voided_at));
    const allShifts = Array.isArray(sheets.value?.timesheets) ? sheets.value.timesheets : [];
    const shifts = allShifts.filter((shift) => cleanText(shift.project?.id, shift.project_id) === requestedProjectId);
    const labor = { loaded:true, entries, shifts, ledgerRead:!ledger.error, sheetsRead:!sheets.error, truncated:allShifts.length >= 1000, rates:new Map(), from, through };
    state.labor = labor;
    renderMainIfActive();
    // What an hour is worth, per person: their hourly earnings over the same days divided by their approved hours.
    const hourlyTagged = entries.some((entry) => cleanText(entry.kind) === 'hourly' && cleanText(entry.state) === 'accrued');
    const userIds = [...new Set(shifts.map((shift) => cleanText(shift.user_id, shift.user?.id)).filter(Boolean))];
    if (hourlyTagged || !userIds.length || !api.timesheets?.pay) return;
    const pay = await quiet(api.timesheets.pay(requestedOrgId, { from, through, userIds }));
    if (sequence !== state.laborSequence || pay.error) return;
    const people = pay.value?.people || pay.value?.value?.people || [];
    people.forEach((person) => {
      const id = cleanText(person.user_id);
      const approvedSeconds = allShifts.filter((shift) => cleanText(shift.user_id, shift.user?.id) === id && cleanText(shift.approval_status) === 'approved')
        .reduce((sum, shift) => sum + Math.max(0, Number(shift.worked_seconds || 0)), 0);
      if (person.worked_out !== false && cents(person.earned_cents) > 0 && approvedSeconds > 0) labor.rates.set(id, cents(person.earned_cents) / (approvedSeconds / 3600));
    });
    renderMainIfActive();
  }

  function laborSummary(){
    const labor = state.labor;
    if (!labor?.loaded) return null;
    const sum = (list, field = 'amount_cents') => list.reduce((total, entry) => total + cents(entry[field]), 0);
    const accrued = labor.entries.filter((entry) => cleanText(entry.state) === 'accrued');
    const projected = labor.entries.filter((entry) => cleanText(entry.state) === 'projected');
    const people = new Map();
    let seconds = 0;
    let onClock = 0;
    labor.shifts.forEach((shift) => {
      const id = cleanText(shift.user_id, shift.user?.id);
      const worked = Math.max(0, Number(shift.worked_seconds || 0));
      if (cleanText(shift.status) === 'active') onClock += 1;
      seconds += worked;
      const person = people.get(id) || { id, name:cleanText(shift.user?.name, id), seconds:0, active:false };
      person.seconds += worked;
      if (cleanText(shift.status) === 'active') person.active = true;
      people.set(id, person);
    });
    let timeValue = 0;
    let timeValued = 0;
    people.forEach((person) => {
      const rate = labor.rates.get(person.id);
      if (!rate) return;
      person.cost = Math.round(rate * (person.seconds / 3600));
      timeValue += person.cost;
      timeValued += person.seconds;
    });
    const unpaid = [...accrued, ...projected].filter((entry) => cents(entry.remaining_cents ?? entry.amount_cents) > 0 && cleanText(entry.eligible_at));
    const nextDate = unpaid.map((entry) => cleanText(entry.eligible_at).slice(0, 10)).sort()[0] || '';
    const nextAmount = unpaid.filter((entry) => cleanText(entry.eligible_at).slice(0, 10) === nextDate).reduce((total, entry) => total + cents(entry.remaining_cents ?? entry.amount_cents), 0);
    const projectedCommission = sum(projected.filter(isCommission));
    return {
      laborAccrued:sum(accrued.filter((entry) => !isCommission(entry) && (LABOR_KINDS.includes(cleanText(entry.kind)) || LABOR_KINDS.includes(cleanText(entry.subgroup))))),
      commissionAccrued:sum(accrued.filter(isCommission)),
      projected:sum(projected),
      projectedCommission,
      owed:sum(accrued, 'remaining_cents'),
      nextDate,
      nextAmount,
      hours:seconds / 3600,
      onClock,
      people:[...people.values()].sort((left, right) => right.seconds - left.seconds),
      timeValue,
      timeValued:timeValued / 3600,
      // Not in the cost forecast yet: projected commissions, and clock time no hourly earning tagged to the project.
      extra:projectedCommission + timeValue,
      any:labor.entries.length > 0 || labor.shifts.length > 0
    };
  }

  function hoursText(hours){
    const value = Number(hours) || 0;
    return `${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10} h`;
  }

  function initials(name){
    return cleanText(name).split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?';
  }

  function laborCardHtml(){
    const labor = state.labor;
    if (labor?.hidden) return '';
    const head = (extra = '') => `<div class="mna-card-head"><i class="fas fa-helmet-safety" aria-hidden="true"></i><strong>${escapeHtml((globalThis.PlatformLanguage?.text("money","mna_labor","Labor") ?? "Labor"))}</strong>${extra}</div>`;
    if (!labor?.loaded) return `<section class="mna-card" data-mna-key="labor" aria-busy="true">${head(`<small><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></small>`)}</section>`;
    const summary = laborSummary();
    if (!summary.any) return `<section class="mna-card" data-mna-key="labor">${head()}<p class="mna-card-note">${escapeHtml((globalThis.PlatformLanguage?.text("money","mna_no_labor","No time or pay on this project yet.") ?? "No time or pay on this project yet."))}</p></section>`;
    const live = summary.onClock ? `<small class="mna-live" data-fm-tooltip="${escapeHtml('On the clock on this project now')}">${escapeHtml(((v0) => globalThis.PlatformLanguage?.text("money","mna_on_clock",`${v0} on the clock`,{v0}) ?? `${v0} on the clock`)(summary.onClock))}</small>` : '';
    const fig = (label, value, tip, small = '') => `<div data-fm-tooltip="${escapeHtml(tip)}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}${small ? ` <small>${escapeHtml(small)}</small>` : ''}</strong></div>`;
    const figs = [
      state.labor.sheetsRead ? fig('Time', hoursText(summary.hours), 'Hours clocked on this project', summary.timeValue ? `≈ ${money(summary.timeValue)}` : '') : '',
      fig('Labor pay', money(summary.laborAccrued), 'Labor earnings accrued in payroll for this project (in the costs)'),
      fig('Commissions', money(summary.commissionAccrued), 'Commissions accrued for this project (in the costs)'),
      fig('Projected', money(summary.projected), 'Earnings projected from work not done or not sold yet')
    ].filter(Boolean).join('');
    const payout = summary.nextDate
      ? `<div class="mna-payout" data-fm-tooltip="${escapeHtml(`Earliest date unpaid earnings on this project can be paid. Payroll is run for everyone at once, not from here. ${money(summary.owed)} accrued and unpaid.`)}"><i class="fas fa-calendar-check" aria-hidden="true"></i><span>${escapeHtml(summary.nextDate <= todayKey() ? 'Next pay run' : `Payout ${shortDate(summary.nextDate).replace(/,? \d{4}$/, '')}`)}</span><b>${escapeHtml(money(summary.nextAmount))}</b></div>`
      : '';
    const top = summary.people.slice(0, 4);
    const most = Math.max(1, ...top.map((person) => person.seconds));
    const people = top.length ? `<div class="mna-people">${top.map((person) => `<div class="mna-person" data-fm-tooltip="${escapeHtml([person.name, hoursText(person.seconds / 3600), person.cost ? `≈ ${money(person.cost)}` : '', person.active ? 'on the clock now' : ''].filter(Boolean).join(' · '))}"><i aria-hidden="true">${escapeHtml(initials(person.name))}</i><span><strong>${escapeHtml(person.name)}</strong><small><b style="--p:${Math.round((person.seconds / most) * 100)}%"></b></small></span><b>${escapeHtml(hoursText(person.seconds / 3600))}</b></div>`).join('')}${summary.people.length > top.length ? `<p class="mna-card-note" style="margin:0">+${summary.people.length - top.length}</p>` : ''}</div>` : '';
    return `<section class="mna-card" data-mna-key="labor">${head(live)}<div class="mna-lab-figs">${figs}</div>${payout}${people}</section>`;
  }

  // ---- Receipts to review ----------------------------------------------------------------------------------------

  function receiptQueue(){
    return receipts().filter((receipt) => !receiptApplied(receipt))
      .sort((left, right) => (Date.parse(cleanText(right.uploaded_at, right.created_at)) || 0) - (Date.parse(cleanText(left.uploaded_at, left.created_at)) || 0));
  }

  function receiptsCardHtml(){
    const manage = canManageMoney();
    const all = receipts();
    const queue = receiptQueue();
    if (!manage && !all.length) return '';
    const uploadBusy = moneyMutationBusy() || state.receiptUploadInFlight;
    const status = queue.length
      ? `<small class="mna-todo">${escapeHtml(((v0) => globalThis.PlatformLanguage?.text("money","mna_to_review",`${v0} to review`,{v0}) ?? `${v0} to review`)(queue.length))}</small>`
      : all.length ? `<small class="mna-ok"><i class="fas fa-circle-check" aria-hidden="true"></i> ${escapeHtml((globalThis.PlatformLanguage?.text("money","mna_all_reviewed","All reviewed") ?? "All reviewed"))}</small>` : '';
    const shown = queue.slice(0, queue.length > 4 ? 3 : 4);
    const thumbs = queue.length ? `<div class="mna-rq">${shown.map((receipt) => {
      const image = receiptImageUrl(receipt);
      const total = receiptTotal(receipt);
      return `<button type="button" data-mna-open-receipt="${escapeHtml(receipt.id)}" data-mna-queue aria-label="${escapeHtml(`Review ${receiptTitle(receipt)}`)}" data-fm-tooltip="${escapeHtml(`${receiptTitle(receipt)}${total ? ` · ${money(total)}` : ''}`)}">${image ? `<img loading="lazy" src="${escapeHtml(image)}" alt="">` : '<i class="fas fa-receipt" aria-hidden="true"></i>'}${total ? `<b>${escapeHtml(money(total))}</b>` : ''}</button>`;
    }).join('')}${queue.length > 4 ? `<button type="button" class="more" data-mna-review aria-label="${escapeHtml(`Review all ${queue.length}`)}">+${queue.length - 3}</button>` : ''}</div>` : '';
    const upload = manage ? `<button type="button" class="mna-drop" data-mna-upload-receipt data-mna-busy ${uploadBusy ? 'disabled' : ''} data-fm-tooltip="${escapeHtml('Drop files here or choose them; totals are read for you')}"><i class="fas ${state.receiptUploadInFlight ? 'fa-circle-notch fa-spin' : 'fa-file-arrow-up'}" aria-hidden="true"></i>${escapeHtml((globalThis.PlatformLanguage?.text("money","mna_upload","Upload") ?? "Upload"))}</button>` : '';
    const actions = queue.length && manage
      ? `<div class="mna-card-actions"><button type="button" class="mna-btn primary" data-mna-review data-mna-busy ${moneyMutationBusy() ? 'disabled' : ''}><i class="fas fa-bolt" aria-hidden="true"></i>${escapeHtml((globalThis.PlatformLanguage?.text("money","mna_review","Review") ?? "Review"))}</button>${upload}</div>`
      : upload;
    const tip = all.length ? `${all.length} ${term('receipts').toLowerCase()} · ${money(all.reduce((sum, receipt) => sum + receiptTotal(receipt), 0))}` : '';
    return `<section class="mna-card" data-mna-key="receipts" data-mna-dropzone>
      <div class="mna-card-head"${tip ? ` data-fm-tooltip="${escapeHtml(tip)}"` : ''}><i class="fas fa-receipt" aria-hidden="true"></i><strong>${escapeHtml(term('receipts'))}</strong>${status}</div>
      ${thumbs}${actions}
    </section>`;
  }

  // ---- The money band ----------------------------------------------------------------------------------------------

  function payrollTargetsCents(){
    const targets = [...(expenseData().targets || []), ...(expenseData().groups || []).flatMap((group) => Array.isArray(group?.targets) ? group.targets : [])];
    const seen = new Set();
    let laborCents = 0;
    let commissionCents = 0;
    targets.forEach((target) => {
      const key = cleanText(target?.target_key);
      if (!key || seen.has(key)) return;
      seen.add(key);
      if (target.source_type === 'payroll_labor') laborCents += cents(target.current_cents ?? target.actual_cents);
      if (target.source_type === 'payroll_commission') commissionCents += cents(target.current_cents ?? target.actual_cents);
    });
    return { laborCents, commissionCents };
  }

  function figures(){
    const summary = state.summary || {};
    const revenue = cents(summary.projected_revenue_cents ?? summary.project_total_cents);
    const collected = cents(summary.total_collected_cents);
    const costForecast = cents(summary.forecast_expenses_cents ?? summary.projected_expenses_cents);
    const actualCosts = cents(summary.actual_expenses_cents ?? summary.expenses_to_date_cents);
    const forecastProfit = cents(summary.forecast_profit_cents ?? summary.projected_profit_cents ?? revenue - costForecast);
    const profitToDate = cents(summary.profit_to_date_cents ?? collected - actualCosts);
    const labor = laborSummary();
    const extra = labor?.extra || 0;
    const costs = costForecast + extra;
    const profit = forecastProfit - extra;
    return { revenue, collected, costForecast, actualCosts, forecastProfit, profitToDate, labor, extra, costs, profit, margin:revenue > 0 ? Math.round((profit / revenue) * 100) : null };
  }

  function bandHtml(){
    const fig = figures();
    const share = (part, whole) => whole > 0 ? Math.max(0, Math.min(100, Math.round((part / whole) * 100))) : 0;
    const collectedShare = share(fig.collected, fig.revenue);
    const spentShare = share(fig.actualCosts, fig.costs);
    const tile = ({ key, label, value, tip, tone = '', small = '', action = '', filter = '' }) => {
      const tag = action || filter ? 'button' : 'div';
      const attrs = action ? `type="button" data-mna-open-modal="${action}"` : filter ? `type="button" data-mna-filter="${filter}"` : 'tabindex="0"';
      return `<${tag} ${attrs} class="mna-fig ${tone}" data-mna-fig="${key}" data-fm-tooltip="${escapeHtml(tip)}" aria-label="${escapeHtml(`${label}: ${money(value)}. ${tip}`)}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(money(value))}</strong><small>${small}</small></${tag}>`;
    };
    const payments = scheduleStats().rows.length;
    const laborNote = fig.extra ? ` Includes ${money(fig.extra)} of labor not in payroll's costs yet.` : '';
    // What the contract is made of: costs already spent, costs still to come, labor not yet booked, and the profit.
    const base = Math.max(fig.revenue, fig.costs, 1);
    const coming = Math.max(0, fig.costForecast - fig.actualCosts);
    const parts = [
      ['spent', Math.min(fig.actualCosts, fig.costForecast)],
      ['coming', coming],
      ['labor', fig.extra],
      [fig.profit >= 0 ? 'profit' : 'loss', Math.abs(fig.profit)]
    ].filter(([, value]) => value > 0);
    const mix = fig.revenue > 0 || fig.costs > 0
      ? `<div class="mna-mix" role="img" aria-label="${escapeHtml(`Spent ${money(fig.actualCosts)}, to come ${money(coming + fig.extra)}, profit ${money(fig.profit)}`)}">${parts.map(([kind, value]) => `<i class="${kind}" style="--w:${(value / base).toFixed(4)}"></i>`).join('')}</div>`
      : '';
    return `<div class="mna-band" data-mna-key="band">
      ${tile({ key:'revenue', label:term('revenue'), value:fig.revenue, tip:'Customer revenue scheduled from signed proposals and project payment obligations.', small:escapeHtml(payments ? ((v0) => globalThis.PlatformLanguage?.text("money","mna_payment_count",`${v0} payments`,{v0}) ?? `${v0} payments`)(payments) : ''), action:payments ? 'schedule' : '' })}
      ${tile({ key:'collected', label:term('collected'), value:fig.collected, tip:`Customer payments received (${collectedShare}% of revenue).`, small:`<span class="mna-meter" style="--p:${collectedShare}%"><b></b></span>${collectedShare}%`, filter:'in' })}
      ${tile({ key:'costs', label:(globalThis.PlatformLanguage?.text("money","mna_costs","Costs") ?? "Costs"), value:fig.costs, tip:`Expected costs: ${money(fig.actualCosts)} spent so far.${laborNote}`, small:`<span class="mna-meter" style="--p:${spentShare}%"><b></b></span>${escapeHtml(money(fig.actualCosts))} ${escapeHtml((globalThis.PlatformLanguage?.text("money","mna_spent","spent") ?? "spent"))}`, action:'expense_lists' })}
      ${tile({ key:'profit', label:(globalThis.PlatformLanguage?.text("money","mna_profit","Profit") ?? "Profit"), value:fig.profit, tip:`Revenue minus every expected cost. ${money(fig.profitToDate)} so far (collected minus spent).`, tone:fig.profit < 0 ? 'bad' : 'good', small:fig.margin == null ? '' : `<b>${fig.margin}%</b> ${escapeHtml((globalThis.PlatformLanguage?.text("money","mna_margin","margin") ?? "margin"))}`, action:'profit' })}
      ${mix}
    </div>`;
  }

  function profitModalHtml(){
    const fig = figures();
    const payroll = payrollTargetsCents();
    const others = Math.max(0, fig.costForecast - payroll.laborCents - payroll.commissionCents);
    const line = (label, value, { dot = '', sub = false, total = false, sign = '−' } = {}) => `<div class="${sub ? 'sub' : ''}${total ? `total${value < 0 ? ' bad' : ''}` : ''}"><span>${dot ? `<i style="--dot:${dot}"></i>` : ''}${escapeHtml(label)}</span><b>${total ? (value < 0 ? '−' : '') : sign}${escapeHtml(money(Math.abs(value)))}</b></div>`;
    const labor = fig.labor;
    const rows = [
      line(term('revenue'), fig.revenue, { sign:'' }),
      line((globalThis.PlatformLanguage?.text("money","mna_expenses_materials","Expenses and materials") ?? "Expenses and materials"), others, { dot:'var(--fm-text-3,#667085)' }),
      payroll.laborCents ? line((globalThis.PlatformLanguage?.text("money","mna_labor_pay","Labor pay") ?? "Labor pay"), payroll.laborCents, { dot:'var(--fm-text-3,#667085)' }) : '',
      payroll.commissionCents ? line((globalThis.PlatformLanguage?.text("money","mna_commissions","Commissions") ?? "Commissions"), payroll.commissionCents, { dot:'var(--fm-text-3,#667085)' }) : '',
      labor?.projectedCommission ? line((globalThis.PlatformLanguage?.text("money","mna_commissions_to_come","Commissions to come") ?? "Commissions to come"), labor.projectedCommission, { dot:'var(--fm-text-4,#98a2b3)' }) : '',
      labor?.timeValue ? line(((v0) => globalThis.PlatformLanguage?.text("money","mna_clock_time",`Clock time, ${v0} (estimate)`,{v0}) ?? `Clock time, ${v0} (estimate)`)(hoursText(labor.timeValued)), labor.timeValue, { dot:'var(--fm-text-4,#98a2b3)' }) : '',
      line((globalThis.PlatformLanguage?.text("money","mna_profit","Profit") ?? "Profit") + (fig.margin == null ? '' : ` · ${fig.margin}%`), fig.profit, { total:true })
    ].filter(Boolean).join('');
    const body = `<div class="mna-pl">${rows}</div><div class="mna-facts pair">${fact(term('profit_to_date'), money(fig.profitToDate))}${fact((globalThis.PlatformLanguage?.text("money","mna_spent_so_far","Spent so far") ?? "Spent so far"), money(fig.actualCosts))}</div>`;
    const foot = `<button type="button" class="mna-btn" data-mna-open-modal="expense_lists"><i class="fas fa-list-check"></i>${escapeHtml(term('cost_forecast'))}</button>`;
    return modalFrame({ title:(globalThis.PlatformLanguage?.text("money","mna_profitability","Profitability") ?? "Profitability"), icon:'fa-chart-pie', body, foot });
  }

  // ---- Header ------------------------------------------------------------------------------------------------------

  function addMenuListHtml(){
    const manage = canManageMoney();
    const busy = moneyMutationBusy();
    const phone = isPhone();
    const item = (action, icon, label, hint, disabled = false, pill = '') => `<button type="button" class="mna-add-item" data-mna-add-action="${action}" ${disabled ? 'disabled' : ''}><i class="fas ${icon}" aria-hidden="true"></i><span><strong>${escapeHtml(label)}${pill}</strong><small>${escapeHtml(hint)}</small></span></button>`;
    const setupPending = manage && paymentsSetupPending();
    return `<div class="mna-add-list" role="menu">
      ${manage && phone ? item('take_payment', 'fa-credit-card', term('take_collected_payment'), setupPending ? setUpPaymentsText() : 'Charge a card or bank account now', busy, setupPending ? paymentsSetupPillHtml() : '') : ''}
      ${manage ? item('add_payment', 'fa-money-bill-wave', 'Record a Payment', 'Cash, a check or a payment taken elsewhere', busy) : ''}
      ${manage ? item('add_expense', 'fa-arrow-up', term('add_expense'), 'A bill, a purchase or a cost to come', busy) : ''}
      ${manage ? item('upload_receipts', 'fa-file-arrow-up', `Upload ${term('receipts').toLowerCase()}`, 'Receipts and bills; totals are read for you', busy || state.receiptUploadInFlight) : ''}
      ${manage ? item('invoice', 'fa-file-invoice-dollar', term('generate_invoice'), 'Bill scheduled payments or custom items', busy) : ''}
      ${manage ? '<div class="mna-add-sep" role="separator"></div>' : ''}
      ${item('reports', 'fa-chart-column', 'Generate report', manage ? 'From a template, or open a past one' : 'Open reports made for this project')}
    </div>`;
  }

  function headHtml(){
    const manage = canManageMoney();
    const setupPending = manage && paymentsSetupPending();
    const menu = state.menuOpen && !isPhone() ? `<div class="mna-menu" data-mna-menu>${addMenuListHtml()}</div>` : '';
    return `<div class="mna-head" data-mna-key="head">
      <div class="mna-title"><i class="fas fa-dollar-sign" aria-hidden="true"></i><strong>${escapeHtml(term('workspace'))}</strong></div>
      ${scheduleIndicatorHtml()}
      <div class="mna-actions">
        ${manage ? `<button type="button" class="mna-btn primary collapse mna-desk-only${setupPending ? ' mna-has-setup' : ''}" data-mna-take-payment ${busyAttr()} aria-label="${escapeHtml(term('take_collected_payment'))}" data-fm-tooltip="${escapeHtml(setupPending ? setUpPaymentsText() : 'Charge a card or bank account now')}"><i class="fas fa-credit-card"></i><span>${escapeHtml(term('take_collected_payment'))}</span>${setupPending ? paymentsSetupPillHtml() : ''}</button>` : ''}
        <div class="mna-menu-wrap"><button type="button" class="mna-btn icon${setupPending ? ' mna-has-setup' : ''}" data-mna-menu-toggle aria-haspopup="menu" aria-expanded="${state.menuOpen ? 'true' : 'false'}" aria-label="${escapeHtml('New')}" data-fm-tooltip="${escapeHtml('New')}"><i class="fas fa-plus"></i>${setupPending ? `<span class="mna-phone-only">${paymentsSetupAlertHtml()}</span>` : ''}</button>${menu}</div>
        <button type="button" class="mna-btn icon mna-desk-only" data-mna-open-modal="reports" aria-label="${escapeHtml(term('reports'))}" data-fm-tooltip="${escapeHtml(term('reports'))}"><i class="fas fa-chart-column"></i></button>
        ${manage ? `<button type="button" class="mna-btn icon" data-mna-open-modal="settings" aria-label="${escapeHtml('Settings')}" data-fm-tooltip="${escapeHtml('Settings')}"><i class="fas fa-gear"></i></button>` : ''}
        ${manage ? `<input type="file" data-mna-receipt-input multiple accept="image/*,.pdf,.doc,.docx,.dot,.odt,.rtf,.pages,.xls,.xlsx,.csv,.tsv,.iif,.ppt,.pptx,.txt,.md,.json,.xml,.html,.htm,.eml,.mht,.tif,.tiff,.avif,.bmp,.heic,.heif" hidden>` : ''}
      </div>
    </div>`;
  }

  function setMenu(open){
    const next = !!open;
    if (state.menuOpen === next) return;
    state.menuOpen = next;
    const doc = rootNode()?.ownerDocument || document;
    if (next) doc.addEventListener('pointerdown', onOutsideMenu, true);
    else doc.removeEventListener('pointerdown', onOutsideMenu, true);
    renderMain();
    if (next) rootNode()?.querySelector('[data-mna-menu] .mna-add-item:not(:disabled)')?.focus?.({ preventScroll:true });
  }

  function onOutsideMenu(event){
    if (event.target?.closest?.('.mna-menu-wrap')) return;
    setMenu(false);
  }

  // ---- Ledger ------------------------------------------------------------------------------------------------------

  const QUIET_STATUSES = new Set(['settled', 'paid', 'applied', 'active', 'cleared', 'succeeded', 'completed', 'scheduled']);
  function rowTag(row){
    if (row.kind === 'receipt') return receiptApplied(row.source) ? '' : `<span class="mna-tag warn">${escapeHtml((globalThis.PlatformLanguage?.text("money","mna_to_review_tag","To review") ?? "To review"))}</span>`;
    const status = statusClass(row.status);
    if (!status || QUIET_STATUSES.has(status) || row.kind === 'refund') return '';
    const tone = ['overdue', 'failed', 'void', 'voided', 'paused', 'refunded'].includes(status) ? 'bad' : ['due', 'open', 'partially_paid', 'pending', 'issued', 'sent'].includes(status) ? 'warn' : '';
    return `<span class="mna-tag ${tone}">${escapeHtml(titleText(row.status))}</span>`;
  }

  function rowIconHtml(row){
    const receipt = row.receipts?.[0];
    const image = receipt ? receiptImageUrl(receipt) : '';
    if (image) return `<span class="mna-ico img" aria-hidden="true"><img loading="lazy" src="${escapeHtml(image)}" alt=""></span>`;
    const tone = row.type === 'in' && row.kind !== 'refund' ? 'in' : row.type === 'record' ? 'rec' : '';
    return `<span class="mna-ico ${tone}" aria-hidden="true"><i class="fas ${row.kind === 'receipt' ? 'fa-receipt' : row.kind === 'invoice' ? 'fa-file-invoice-dollar' : row.icon}"></i></span>`;
  }

  function rowAmountHtml(row){
    if (row.type === 'record') return `<span class="mna-amt rec">${row.amount ? escapeHtml(money(row.amount)) : '—'}</span>`;
    return `<span class="mna-amt ${row.signed < 0 ? 'out' : 'in'}">${row.signed < 0 ? '−' : '+'}${escapeHtml(money(Math.abs(row.signed)))}</span>`;
  }

  function rowHtml(row){
    const meta = [row.kind === 'receipt' || row.kind === 'invoice' ? '' : row.categoryLabel, shortDate(row.at), row.detail].filter(Boolean).join(' · ');
    const tag = rowTag(row);
    const flag = tag ? (tag.includes('mna-tag bad') ? 'bad' : tag.includes('mna-tag warn') ? 'warn' : '') : '';
    return `<button type="button" class="mna-row" data-mna-key="row:${escapeHtml(row.key)}" data-mna-entry="${escapeHtml(row.key)}"${flag ? ` data-mna-flag="${flag}"` : ''}>
      ${rowIconHtml(row)}
      <span class="mna-row-main"><strong>${row.recurring ? `<i class="fas fa-repeat" aria-label="${escapeHtml(term('recurring'))}"></i>` : ''}${escapeHtml(row.title)}</strong><small>${escapeHtml(meta)}</small></span>
      ${tag}
      ${rowAmountHtml(row)}
    </button>`;
  }

  function monthKey(row){
    const date = new Date(cleanText(row.at).length === 10 ? `${row.at}T12:00:00` : row.at);
    return Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  }

  function monthLabel(key){
    if (!key) return (globalThis.PlatformLanguage?.text("money","mna_no_date","No date") ?? "No date");
    const [year, month] = key.split('-').map(Number);
    return new Date(year, month - 1, 1).toLocaleDateString(globalThis.PlatformLanguage?.formatLocale?.() || undefined, { month:'long', year:'numeric' });
  }

  function rowsHtml(){
    const rows = visibleLedgerRows();
    if (!rows.length) {
      const anything = ledgerEntries().length > 0;
      return `<div class="mna-empty" data-mna-key="empty"><i class="fas ${anything ? 'fa-magnifying-glass' : 'fa-book-open'}" aria-hidden="true"></i>${escapeHtml(anything ? 'Nothing matches.' : 'No entries yet.')}</div>`;
    }
    if (state.ledgerSort.key !== 'date') return rows.map(rowHtml).join('');
    const groups = [];
    rows.forEach((row) => {
      const key = monthKey(row);
      if (!groups.length || groups[groups.length - 1].key !== key) groups.push({ key, rows:[] });
      groups[groups.length - 1].rows.push(row);
    });
    return groups.map((group) => {
      const net = group.rows.reduce((sum, row) => sum + (row.type === 'record' ? 0 : row.signed), 0);
      return `<div class="mna-month" data-mna-key="month:${escapeHtml(group.key)}"><span>${escapeHtml(monthLabel(group.key))}</span><span>${net ? `${net < 0 ? '−' : '+'}${escapeHtml(money(Math.abs(net)))}` : ''}</span></div>${group.rows.map(rowHtml).join('')}`;
    }).join('');
  }

  function categorySelectHtml(){
    const filter = state.ledgerFilter;
    if (!(filter === 'out' || filter === 'recurring' || filter.startsWith('cat:'))) return '';
    const entries = ledgerEntries();
    const inUse = new Set(entries.flatMap((row) => row.kind === 'expense' ? [row.category] : row.kind === 'receipt' ? (row.categories || []) : []));
    const categories = moneyCategories().filter((category) => !category.hidden || inUse.has(category.id));
    inUse.forEach((id) => { if (!categories.some((category) => category.id === id)) categories.push({ id, label:categoryLabel(id) }); });
    const option = (value, label) => `<option value="${escapeHtml(value)}"${filter === value ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    const recurring = entries.some((row) => row.recurring) || filter === 'recurring';
    return `<select class="mna-cat-select" data-mna-cat-select aria-label="${escapeHtml('Category')}">${option('out', `All ${term('expenses').toLowerCase()}`)}${categories.map((category) => option(`cat:${category.id}`, category.label)).join('')}${recurring ? option('recurring', term('recurring')) : ''}</select>`;
  }

  function ledgerHtml(){
    const entries = ledgerEntries();
    const count = (filter) => entries.filter((row) => entryMatchesFilter(row, filter)).length;
    const active = state.ledgerFilter;
    const pressed = (filter) => active === filter || (filter === 'out' && (active === 'recurring' || active.startsWith('cat:')));
    const toReview = receiptQueue().length;
    const chip = (filter, label, extra = '') => `<button type="button" class="mna-chip" data-mna-filter="${filter}" aria-pressed="${pressed(filter) ? 'true' : 'false'}">${escapeHtml(label)}<small>${count(filter)}</small>${extra}</button>`;
    const sortIcon = state.ledgerSort.key === 'amount' ? 'fa-arrow-down-wide-short' : state.ledgerSort.direction === 'asc' ? 'fa-arrow-up-short-wide' : 'fa-arrow-down-short-wide';
    const sortTip = state.ledgerSort.key === 'amount' ? 'Largest first' : state.ledgerSort.direction === 'asc' ? 'Oldest first' : 'Newest first';
    return `<section class="mna-ledger" data-mna-key="ledger" aria-label="${escapeHtml(term('ledger'))}">
      <div class="mna-lbar">
        <div class="mna-chips" role="group" aria-label="${escapeHtml('Show')}">
          ${chip('all', 'All')}${chip('in', term('payments'))}${chip('out', term('expenses'))}${chip('invoices', term('invoices'))}${chip('receipts', term('receipts'), toReview ? `<em data-fm-tooltip="${escapeHtml(`${toReview} to review`)}">${toReview}</em>` : '')}
        </div>
        ${categorySelectHtml()}
        <label class="mna-find"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-mna-ledger-search value="${escapeHtml(state.ledgerSearch)}" placeholder="${escapeHtml('Search')}" aria-label="${escapeHtml(`Search ${term('ledger').toLowerCase()}`)}"></label>
        <button type="button" class="mna-sort" data-mna-sort aria-label="${escapeHtml(sortTip)}" data-fm-tooltip="${escapeHtml(sortTip)}"><i class="fas ${sortIcon}"></i></button>
      </div>
      <div class="mna-rows" data-mna-rows>${rowsHtml()}</div>
    </section>`;
  }

  // ---- Drawing ------------------------------------------------------------------------------------------------------

  const patchKey = (node) => node.getAttribute?.('data-mna-key') ?? null;

  function renderMain(){
    const root = rootNode();
    if (!root) return;
    const shell = root.querySelector('[data-mna-shell]');
    if (state.loading && !state.summary) {
      shell.innerHTML = `<div class="mna-state" role="status" aria-live="polite"><i class="fas fa-circle-notch fa-spin"></i><span>${escapeHtml(loadingText())}</span></div>`;
      return;
    }
    if (state.error && !state.summary) {
      shell.innerHTML = `<div class="mna-state"><i class="fas fa-triangle-exclamation"></i><span>${escapeHtml(state.error)}</span></div>`;
      return;
    }
    const side = `${receiptsCardHtml()}${laborCardHtml()}`;
    const html = `${headHtml()}${bandHtml()}<div class="mna-body${side ? '' : ' solo'}" data-mna-key="body">${ledgerHtml()}${side ? `<aside class="mna-side" data-mna-key="side">${side}</aside>` : ''}</div>`;
    const patch = rootWindow.PlatformUI?.patchChildren;
    if (patch && shell.querySelector('[data-mna-key="head"]')) patch(shell, html, { key:patchKey });
    else shell.innerHTML = html;
  }

  function renderMainIfActive(){
    if (state.active && state.summary) renderMain();
  }

  function setLedgerFilter(filter, options = {}){
    state.ledgerFilter = filter;
    if (options.route !== false && !rootWindow.Portal?.navigation?.applying) {
      rootWindow.Portal?.navigation?.replace?.({ moneyView:viewForFilter(filter) }, { source:'project-money-a-filter', ownedKeys:['moneyView'] });
    }
    renderMain();
    const rows = rootNode()?.querySelector('[data-mna-rows]');
    if (rows && options.route !== false) rows.scrollTop = 0;
  }

  // The route's moneyView names what the ledger shows (the Original's views: payments, expenses, invoices, receipts,
  // recurring; anything else is the whole ledger).
  function filterForView(view){
    return ({ payments:'in', expenses:'out', invoices:'invoices', new_invoice:'invoices', receipts:'receipts', recurring:'recurring' })[cleanText(view)] || 'all';
  }

  function viewForFilter(filter){
    if (filter === 'in') return 'payments';
    if (filter === 'out' || filter.startsWith('cat:')) return 'expenses';
    if (['invoices', 'receipts', 'recurring'].includes(filter)) return filter;
    return 'overview';
  }

  function cycleSort(){
    const { key, direction } = state.ledgerSort;
    state.ledgerSort = key === 'date' && direction === 'desc' ? { key:'date', direction:'asc' } : key === 'date' ? { key:'amount', direction:'desc' } : { key:'date', direction:'desc' };
    renderMain();
  }

  function syncBusy(){
    const root = rootNode();
    root?.querySelectorAll('[data-mna-busy]').forEach((button) => { button.disabled = moneyMutationBusy(); });
    syncInvoiceButtons();
  }

  function takePayment(event){
    if (!canManageMoney() || moneyMutationBusy()) return;
    if (event?.target?.closest?.('[data-mna-payments-setup]') && canSetUpPayments()) { startPaymentSetup(); return; }
    openModal({ type:'take_payment' });
  }
  function openModalFromButton(button){
    const type = cleanText(button.dataset.mnaOpenModal);
    if (type === 'autopay') { state.autopayError = ''; }
    openModal({ type });
  }
  function chooseReceipts(){
    if (canManageMoney() && !moneyMutationBusy() && !state.receiptUploadInFlight) rootNode()?.querySelector('[data-mna-receipt-input]')?.click();
  }

  // Quick receipt review: the receipts not applied yet, one after another; applying one moves on to the next.
  function startReceiptReview(firstId = ''){
    const queue = receiptQueue();
    if (!queue.length) return;
    const first = cleanText(firstId) || cleanText(queue[0].id);
    openReceiptViewer(first, { queue:true });
  }

  function onShellClick(event){
    const target = event.target;
    if (!target?.closest || target.closest('[data-mna-modal-layer]')) return;
    const pick = (selector) => target.closest(selector);
    let node;
    if ((node = pick('[data-mna-menu-toggle]'))) {
      if (isPhone()) { setMenu(false); openModal({ type:'add_menu' }); } else setMenu(!state.menuOpen);
      return;
    }
    if ((node = pick('[data-mna-add-action]'))) { setMenu(false); runAddAction(cleanText(node.dataset.mnaAddAction)); return; }
    if ((node = pick('[data-mna-take-payment]'))) { takePayment(event); return; }
    if ((node = pick('[data-mna-open-modal]'))) { setMenu(false); openModalFromButton(node); return; }
    if ((node = pick('[data-mna-upload-receipt]'))) { chooseReceipts(); return; }
    if ((node = pick('[data-mna-review]'))) { startReceiptReview(); return; }
    if ((node = pick('[data-mna-open-receipt]'))) {
      if (node.hasAttribute('data-mna-queue')) startReceiptReview(node.dataset.mnaOpenReceipt);
      else openReceiptViewer(node.dataset.mnaOpenReceipt);
      return;
    }
    if ((node = pick('[data-mna-filter]'))) {
      const filter = cleanText(node.dataset.mnaFilter) || 'all';
      setLedgerFilter(filter === 'out' && (state.ledgerFilter.startsWith('cat:') || state.ledgerFilter === 'recurring') ? state.ledgerFilter : filter);
      return;
    }
    if ((node = pick('[data-mna-sort]'))) { cycleSort(); return; }
    if ((node = pick('[data-mna-entry]'))) {
      const key = cleanText(node.dataset.mnaEntry);
      if (key.startsWith('receipt:')) {
        const receipt = receipts().find((item) => cleanText(item.id) === key.slice(8));
        if (receipt && !receiptApplied(receipt)) startReceiptReview(key.slice(8)); else openReceiptViewer(key.slice(8));
      } else openModal({ type:'item', key });
    }
  }

  function onShellInput(event){
    const search = event.target?.closest?.('[data-mna-ledger-search]');
    if (!search || event.target.closest('[data-mna-modal-layer]')) return;
    state.ledgerSearch = search.value;
    renderMain();
  }

  function onShellChange(event){
    const target = event.target;
    if (!target?.closest || target.closest('[data-mna-modal-layer]')) return;
    if (target.matches('[data-mna-receipt-input]')) {
      const files = Array.from(target.files || []);
      target.value = '';
      if (files.length && canManageMoney() && !moneyMutationBusy() && !state.receiptUploadInFlight) void uploadReceipts(files);
      return;
    }
    if (target.matches('[data-mna-cat-select]')) setLedgerFilter(cleanText(target.value) || 'out');
  }

  // Receipts dropped on the receipts card upload as if chosen.
  function onShellDrag(event){
    const zone = event.target?.closest?.('[data-mna-dropzone]');
    if (!zone || !canManageMoney() || ![...(event.dataTransfer?.types || [])].includes('Files')) return;
    event.preventDefault();
    if (event.type === 'dragover') zone.querySelector('.mna-drop')?.classList.add('over');
    else if (!zone.contains(event.relatedTarget)) zone.querySelector('.mna-drop')?.classList.remove('over');
  }

  function onShellDrop(event){
    const zone = event.target?.closest?.('[data-mna-dropzone]');
    if (!zone) return;
    event.preventDefault();
    zone.querySelector('.mna-drop')?.classList.remove('over');
    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length && canManageMoney() && !moneyMutationBusy() && !state.receiptUploadInFlight) void uploadReceipts(files);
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
    return `<div data-fm-window-backdrop="off" class="mna-modal-shade" data-mna-modal-shade><div class="mna-modal ${size}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}" ${attrs}>
      <div class="mna-modal-head"><div>${icon ? `<span class="mna-thumb" aria-hidden="true"><i class="fas ${icon}"></i></span>` : ''}<strong>${escapeHtml(title)}</strong></div><button type="button" class="mna-btn small icon" data-mna-modal-close aria-label="${escapeHtml('Close')}"><i class="fas fa-xmark"></i></button></div>
      <div class="mna-modal-body">${body}</div>
      ${foot ? `<div class="mna-modal-foot">${foot}</div>` : ''}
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
    const layer = root?.querySelector('[data-mna-modal-layer]');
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
      item:itemModalHtml,
      schedule:scheduleModalHtml,
      profit:profitModalHtml
    }[modal.type];
    if (!html) { state.modal = null; layer.innerHTML = ''; return; }
    const markup = html(modal);
    if (!markup) { state.modal = null; layer.innerHTML = ''; return; }
    layer.innerHTML = markup;
    bindModal(layer, opening);
  }

  function takePaymentModalHtml(){
    return `<div data-fm-window-backdrop="off" class="mna-modal-shade" data-mna-modal-shade><div class="mna-modal mna-intake-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(term('take_collected_payment'))}"><button type="button" class="mna-btn small icon" data-mna-modal-close aria-label="${escapeHtml('Close')}"><i class="fas fa-xmark"></i></button><div data-mna-payment-intake></div></div></div>`;
  }

  // The phone's + menu (GP-2): what the toolbar offers on a desktop, as a tray of plain choices that say what
  // each one does. Reports are there for everyone; the rest only for those who manage money. Taking and recording
  // a payment are two choices (GP-129): Take a Payment goes straight into payment setup while that is pending.
  function addMenuModalHtml(){
    return modalFrame({ title:term('workspace'), icon:'fa-plus', body:addMenuListHtml(), size:'mna-add-modal' });
  }

  function runAddAction(action){
    closeModal();
    if (action === 'upload_receipts') {
      if (canManageMoney() && !moneyMutationBusy() && !state.receiptUploadInFlight) rootNode()?.querySelector('[data-mna-receipt-input]')?.click();
      return;
    }
    if (action === 'take_payment' && paymentsSetupPending() && canSetUpPayments()) {
      if (canManageMoney() && !moneyMutationBusy()) startPaymentSetup();
      return;
    }
    if (action === 'reports' || !moneyMutationBusy()) openModal({ type:action });
  }

  function addPaymentModalHtml(){
    const body = `<form class="mna-form" data-mna-payment-form id="mnaPaymentForm">
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2b8c3448fa87a1","Amount") ?? "Amount")}</span><input class="mna-input" name="amount" type="number" min="0" step="0.01" inputmode="decimal" required autofocus></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_023c7d7ca8a301","Received") ?? "Received")}</span><input class="mna-input" name="received_at" type="date" value="${todayKey()}"></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_6952fe71f8dc85","Method") ?? "Method")}</span><select class="mna-select" name="method"><option value="check">${(globalThis.PlatformLanguage?.htmlText("money","m_cc74e4e6c905ec","Check") ?? "Check")}</option><option value="cash">${(globalThis.PlatformLanguage?.htmlText("money","m_f758b041cf8d5c","Cash") ?? "Cash")}</option><option value="card">${(globalThis.PlatformLanguage?.htmlText("money","m_dd2dde7989cd96","Card") ?? "Card")}</option><option value="ach">${(globalThis.PlatformLanguage?.htmlText("money","m_97ab16559ee9ee","ACH") ?? "ACH")}</option><option value="manual">${(globalThis.PlatformLanguage?.htmlText("money","m_4a04382820d2e1","Other") ?? "Other")}</option></select></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_171e062837e2d5","Action ") ?? "Action ")}<i class="fas fa-circle-info mna-help" tabindex="0" data-fm-tooltip="${escapeHtml('Record a payment already received, or create a request the customer still has to pay.')}"></i></span><select class="mna-select" name="mode"><option value="settled">${(globalThis.PlatformLanguage?.htmlText("money","m_ff35a2977f67a8","Record settled payment") ?? "Record settled payment")}</option><option value="intent">${(globalThis.PlatformLanguage?.htmlText("money","m_a67f5c30bef342","Create payment request") ?? "Create payment request")}</option></select></label>
      <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_de7d6168ae1ad6","Notes") ?? "Notes")}</span><input class="mna-input" name="notes" type="text"></label>
    </form>`;
    const foot = `<button type="button" class="mna-btn" data-mna-modal-close>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" form="mnaPaymentForm" class="mna-btn primary" ${busyAttr()}><i class="fas fa-check"></i>${escapeHtml(term('save_collected_payment'))}</button>`;
    return modalFrame({ title:term('add_collected_payment'), icon:'fa-arrow-down', body, foot });
  }

  function addExpenseModalHtml(){
    const categories = moneyCategories().filter((category) => !category.hidden);
    const targets = (expenseData().targets || []).filter((target) => target?.receipt_attribution_enabled !== false);
    const body = `<form class="mna-form" data-mna-payable-form id="mnaExpenseForm">
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2b8c3448fa87a1","Amount") ?? "Amount")}</span><input class="mna-input" name="amount" type="number" min="0" step="0.01" inputmode="decimal" required autofocus></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2a0b11100c22a4","Date") ?? "Date")}</span><input class="mna-input" name="due_at" type="date" value="${todayKey()}"></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_c478c1907a4d4f","Category") ?? "Category")}</span><select class="mna-select" name="kind">${categories.map((category) => `<option value="${escapeHtml(category.id)}">${escapeHtml(category.label)}</option>`).join('')}</select></label>
      <label><span>${escapeHtml(term('recipient'))}</span><input class="mna-input" name="vendor" type="text" placeholder="${(globalThis.PlatformLanguage?.htmlText("money","m_a96780e95d7346","Vendor or person") ?? "Vendor or person")}"></label>
      ${targets.length ? `<label class="wide"><span>${escapeHtml(term('expense_list'))} <i class="fas fa-circle-info mna-help" tabindex="0" data-fm-tooltip="${escapeHtml(`Count this against one of the project's projected ${term('expense_lists').toLowerCase()}.`)}"></i></span><select class="mna-select" name="expense_target_key"><option value="">${(globalThis.PlatformLanguage?.htmlText("money","m_2d4ff8a83b1b5c","None") ?? "None")}</option>${targets.map((target) => `<option value="${escapeHtml(target.target_key)}">${escapeHtml(target.title || term('expense_list'))} · ${escapeHtml(money(target.projected_cents))}</option>`).join('')}</select></label>` : ''}
      <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_aa136ecb65672f","Description") ?? "Description")}</span><input class="mna-input" name="notes" type="text" placeholder="${(globalThis.PlatformLanguage?.htmlText("money","m_160eeb4f3db485","What was this for?") ?? "What was this for?")}"></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_db77f54f075418","Repeats ") ?? "Repeats ")}<i class="fas fa-circle-info mna-help" tabindex="0" data-fm-tooltip="${escapeHtml(`A repeating expense is added once for each date through the end date (up to ${RECURRING_LIMIT}). Each one can be paid or removed on its own.`)}"></i></span><select class="mna-select" name="repeat" data-mna-repeat><option value="">${(globalThis.PlatformLanguage?.htmlText("money","m_ba3e276efa7ed8","Does not repeat") ?? "Does not repeat")}</option><option value="weekly:1">${(globalThis.PlatformLanguage?.htmlText("money","m_093d55e6272fc0","Weekly") ?? "Weekly")}</option><option value="weekly:2">${(globalThis.PlatformLanguage?.htmlText("money","m_2ee94fb768b2fa","Every 2 weeks") ?? "Every 2 weeks")}</option><option value="monthly:1">${(globalThis.PlatformLanguage?.htmlText("money","m_d7014f792d2583","Monthly") ?? "Monthly")}</option><option value="monthly:3">${(globalThis.PlatformLanguage?.htmlText("money","m_03e59d03617275","Quarterly") ?? "Quarterly")}</option><option value="yearly:1">${(globalThis.PlatformLanguage?.htmlText("money","m_ef289ba5429ef5","Yearly") ?? "Yearly")}</option></select></label>
      <label data-mna-repeat-until hidden><span>${(globalThis.PlatformLanguage?.htmlText("money","m_7a571a426468ff","Until") ?? "Until")}</span><input class="mna-input" name="repeat_until" type="date"></label>
    </form>`;
    const foot = `<button type="button" class="mna-btn" data-mna-modal-close>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" form="mnaExpenseForm" class="mna-btn primary" ${busyAttr()}><i class="fas fa-check"></i>${escapeHtml(term('add_expense'))}</button>`;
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
      ? `<div class="mna-alert mna-invoice-setup"><i class="fas fa-credit-card" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_67f39fd217c909","Customers can't pay this invoice online until payments are set up.") ?? "Customers can't pay this invoice online until payments are set up.")}</span><button type="button" class="mna-btn small primary" data-mna-invoice-setup>${escapeHtml(setUpPaymentsText())}</button></div>`
      : '';
    const body = `${setup}<div class="mna-invoice-flow" data-mna-invoice-flow></div>`;
    const foot = `<div class="mna-invoice-foot-total"><span>${escapeHtml(term('invoice_total'))}</span><strong data-mna-invoice-foot-total>${money(state.invoiceFlow?.totalCents || 0)}</strong></div><button type="button" class="mna-btn mna-invoice-cancel" data-mna-modal-close>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="button" class="mna-btn" data-mna-invoice-submit data-mna-invoice-download ${ready ? '' : 'disabled'}><i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_92e593a70bd06d","Generate & Download") ?? "Generate & Download")}</button><button type="button" class="mna-btn primary" data-mna-invoice-submit data-mna-invoice-email-review ${ready ? '' : 'disabled'}><i class="fas fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_61ede0befce19b","Generate an Email") ?? "Generate an Email")}</button>`;
    return modalFrame({ title:term('generate_invoice'), icon:'fa-file-invoice-dollar', body, foot, size:'mna-invoice-modal' });
  }

  function reportsModalHtml(){
    const docsApi = rootWindow.DocumentsAPI;
    if (!docsApi) return modalFrame({ title:term('reports'), icon:'fa-chart-column', body:`<div class="mna-alert error">Reports are unavailable. Refresh the portal to load them.</div>` });
    const rows = Array.isArray(state.reports) ? state.reports : null;
    const templates = Array.isArray(state.reportTemplates) ? state.reportTemplates : [];
    const generate = canManageMoney()
      ? `<form class="mna-form" data-mna-report-form>
          <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_587d96db750df7","Template") ?? "Template")}</span><select class="mna-select" name="template_id">${templates.length
            ? templates.map((template) => `<option value="${escapeHtml(template.id)}">${escapeHtml(template.name || template.id)}</option>`).join('')
            : `<option value="">${(globalThis.PlatformLanguage?.htmlText("money","m_393f42326e2feb","Job Cost Report") ?? "Job Cost Report")}</option>`}</select></label>
          <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_c313c42d1f7a10","From") ?? "From")}</span><input class="mna-input" name="period_from" type="date"></label>
          <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_6089f8623b0f11","Through") ?? "Through")}</span><input class="mna-input" name="period_to" type="date"></label>
          <div class="mna-form-actions"><button type="submit" class="mna-btn primary" ${busyAttr()} ${state.reportGenerating ? 'disabled' : ''}><i class="fas ${state.reportGenerating ? 'fa-circle-notch fa-spin' : 'fa-file-circle-plus'}"></i>${state.reportGenerating ? 'Generating…' : 'Generate'}</button></div>
        </form>`
      : '';
    const list = rows === null
      ? `<div class="mna-state"><i class="fas fa-circle-notch fa-spin"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_d2da77452877dd","Loading…") ?? "Loading…")}</span></div>`
      : rows.length
        ? `<div class="mna-list">${rows.map((report) => `<div class="mna-list-row"><span class="mna-thumb" aria-hidden="true"><i class="fas fa-file-pdf"></i></span><div><strong>${escapeHtml(report.title || (globalThis.PlatformLanguage?.text("money","m_393f42326e2feb","Job Cost Report") ?? "Job Cost Report"))}</strong><small>${escapeHtml(dateTime(report.created_at) || '')}</small></div><a class="mna-btn small icon" aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_4944e59816b60a","Download PDF") ?? "Download PDF")}" data-fm-tooltip="Download PDF" href="${escapeHtml(docsApi.documents.pdfUrl(orgId(), cleanText(report.id)))}" target="_blank" rel="noopener"><i class="fas fa-download"></i></a></div>`).join('')}</div>`
        : `<div class="mna-empty"><i class="fas fa-chart-column" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_205b9549fb94da","No reports yet.") ?? "No reports yet.")}</div>`;
    const body = `${generate}<div class="mna-section-label"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_9981230aa8e5d7","Generated ") ?? "Generated ")}<i class="fas fa-circle-info mna-help" tabindex="0" data-fm-tooltip="${escapeHtml("A report snapshots this project's financials (figures, expenses and payment history) as a PDF.")}"></i></span></div>${list}`;
    return modalFrame({ title:term('reports'), icon:'fa-chart-column', body });
  }

  function settingsModalHtml(modal){
    const draft = Array.isArray(modal.draft) ? modal.draft : moneyCategories();
    const rows = draft.map((category, index) => `<div class="mna-list-row" data-mna-category-row="${index}">
      <input class="mna-input" data-mna-category-label value="${escapeHtml(category.label)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_bf56e73c5af69f","Category name") ?? "Category name")}" maxlength="60">
      <label class="mna-switch" data-fm-tooltip="${escapeHtml(category.hidden ? 'Hidden from new expenses' : 'Offered for new expenses')}"><input type="checkbox" data-mna-category-visible ${category.hidden ? '' : 'checked'} aria-label="${escapeHtml(`Offer ${category.label}`)}"><span aria-hidden="true"></span></label>
      ${category.builtIn ? '<span class="mna-btn small icon" aria-hidden="true" style="visibility:hidden"></span>' : `<button type="button" class="mna-btn small icon danger" data-mna-category-remove="${index}" aria-label="${escapeHtml(`Remove ${category.label}`)}" data-fm-tooltip="Remove"><i class="fas fa-trash"></i></button>`}
    </div>`).join('');
    const body = `<div class="mna-section-label"><span>${((v0) => globalThis.PlatformLanguage?.htmlText("money","m_2c563831005360",`${v0} categories `,{v0}) ?? `${v0} categories `)(escapeHtml(term('expense')))}<i class="fas fa-circle-info mna-help" tabindex="0" data-fm-tooltip="${escapeHtml('Categories sort and filter the ledger. Rename any, hide the ones you do not use, or add your own. Entries keep their category.')}"></i></span><button type="button" class="mna-btn small" data-mna-category-add><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_c807a71e1c06f5","Add") ?? "Add")}</button></div>
      <div class="mna-list" data-mna-category-list>${rows}</div>
      <div class="mna-section-label"><span>${escapeHtml(term('receipts'))}</span></div>
      <div class="mna-list" data-mna-receipt-settings>${receiptSettingRows(modal.receipts || receiptSettings())}</div>
      ${recordRequiredRowsHtml(modal.recordRequired || recordPaymentRequired())}`;
    const foot = `<button type="button" class="mna-btn" data-mna-modal-close>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="button" class="mna-btn primary" data-mna-settings-save ${busyAttr()}><i class="fas fa-check"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_5bab3e72de1ebf","Save") ?? "Save")}</button>`;
    return modalFrame({ title:(globalThis.PlatformLanguage?.text("money","m_7d461dc7d355cc","Settings") ?? "Settings"), icon:'fa-gear', body, foot });
  }

  // GP-109: what a receipt needs before it can be applied, and whether expense lists are suggested for it. The
  // server enforces the same settings (payments/receipts.ts).
  function receiptSettingRows(settings){
    const row = (key, title, detail) => `<div class="mna-list-row mna-setting-row"><div><strong>${escapeHtml(title)}</strong><small>${escapeHtml(detail)}</small></div><label class="mna-switch"><input type="checkbox" data-mna-receipt-setting="${key}" ${settings[key] ? 'checked' : ''} aria-label="${escapeHtml(title)}"><span aria-hidden="true"></span></label></div>`;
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
      const chips = intake.recordFields.filter((field) => !field.kinds || field.kinds.includes(kind.id)).map((field) => `<button type="button" class="mna-req-chip" data-mna-record-required="${escapeHtml(`${kind.id}:${field.id}`)}" aria-pressed="${list.includes(field.id) ? 'true' : 'false'}">${escapeHtml(field.label)}</button>`).join('');
      return `<div class="mna-list-row mna-record-req"><strong>${escapeHtml(kind.label)}</strong><div class="mna-req-chips" role="group" aria-label="${escapeHtml(`Required for ${kind.label}`)}">${chips}</div></div>`;
    }).join('');
    return `<div class="mna-section-label"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_d996f05b319bfc","Recording payments ") ?? "Recording payments ")}<i class="fas fa-circle-info mna-help" tabindex="0" data-fm-tooltip="${escapeHtml('When someone records a payment taken outside FirstMate (Take a Payment, Record existing payment), the details turned on here must be filled in for that kind of payment. Everything else is optional.')}"></i></span></div>
      <div class="mna-list" data-mna-record-settings>${rows}</div>`;
  }

  function autopayModalHtml(){
    const autopay = state.autopay;
    const methods = autopaySavedMethods();
    const busy = state.autopayBusy ? 'disabled' : '';
    const failNote = state.autopayError ? `<div class="mna-alert error">${escapeHtml(state.autopayError)}</div>` : '';
    if (!autopay) {
      const body = `<div class="mna-form">
          <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_3d033c5dae7c96","Payment method") ?? "Payment method")}</span><select class="mna-select" data-mna-autopay-method aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_03749d6c9f558b","Saved payment method") ?? "Saved payment method")}">${methods.map((method) => `<option value="${escapeHtml(method.id)}">${escapeHtml(cleanText(method.label, `${method.brand || 'Card'} ending in ${method.last4 || '????'}`))}</option>`).join('')}</select></label>
          <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_dff87227ac01ef","Max charge ") ?? "Max charge ")}<i class="fas fa-circle-info mna-help" tabindex="0" data-fm-tooltip="Optional. A payment above this is not charged automatically."></i></span><input class="mna-input" type="text" inputmode="decimal" placeholder="$" data-mna-autopay-max aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_2403460d906098","Maximum autopay amount") ?? "Maximum autopay amount")}"></label>
          <label class="wide mna-check"><input type="checkbox" data-mna-autopay-consent><span>${(globalThis.PlatformLanguage?.htmlText("money","m_31dbd26f2b6bc4","The customer agreed to have this payment method charged automatically when each scheduled payment comes due.") ?? "The customer agreed to have this payment method charged automatically when each scheduled payment comes due.")}</span></label>
        </div>${failNote}`;
      const foot = `<button type="button" class="mna-btn" data-mna-modal-close data-mna-autopay-cancel>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="button" class="mna-btn primary" data-mna-autopay-enroll ${busy}><i class="fas fa-check"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_53343f73dc0cb9","Enroll") ?? "Enroll")}</button>`;
      return modalFrame({ title:(globalThis.PlatformLanguage?.text("money","m_adb80fcef9bf78","Autopay") ?? "Autopay"), icon:'fa-arrows-rotate', body, foot, attrs:'data-mna-autopay' });
    }
    const paused = cleanText(autopay.status) === 'paused';
    const failures = Array.isArray(autopay.failures) ? autopay.failures : [];
    const lastFailure = failures.length ? failures[failures.length - 1] : null;
    const nextDue = autopayNextDueLabel();
    const body = `<div class="mna-facts">
        <div><span>${(globalThis.PlatformLanguage?.htmlText("money","m_1352cafa75b8da","Status") ?? "Status")}</span><strong><span class="mna-status ${paused ? 'paused' : 'active'}" data-mna-autopay-status>${paused ? 'Paused' : 'Active'}</span></strong></div>
        <div><span>${(globalThis.PlatformLanguage?.htmlText("money","m_3d033c5dae7c96","Payment method") ?? "Payment method")}</span><strong>${escapeHtml(cleanText(autopay.method_label, 'Saved payment method'))}</strong></div>
        <div><span>${(globalThis.PlatformLanguage?.htmlText("money","m_79fd1a7781df79","Max charge") ?? "Max charge")}</span><strong>${autopay.max_amount_cents ? escapeHtml(money(autopay.max_amount_cents)) : 'None'}</strong></div>
        <div><span>${(globalThis.PlatformLanguage?.htmlText("money","m_5e03a7c216f500","Next") ?? "Next")}</span><strong>${escapeHtml(paused ? '—' : nextDue || 'Nothing due')}</strong></div>
      </div>
      ${paused && lastFailure ? `<div class="mna-alert error" data-mna-autopay-failure><i class="fas fa-triangle-exclamation"></i>${escapeHtml(cleanText(lastFailure.message, titleText(cleanText(lastFailure.decline_category, 'Charge failed'))))}</div>` : ''}
      ${failNote}`;
    const foot = `<button type="button" class="mna-btn danger mna-spacer" data-mna-autopay-remove ${busy}><i class="fas fa-xmark"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_9174f0f0b06dda","Turn off") ?? "Turn off")}</button>${paused
      ? `<button type="button" class="mna-btn primary" data-mna-autopay-resume ${busy}><i class="fas fa-play"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_6e04458d1b875e","Resume") ?? "Resume")}</button>`
      : `<button type="button" class="mna-btn" data-mna-autopay-pause ${busy}><i class="fas fa-pause"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_d7bcc3630f9499","Pause") ?? "Pause")}</button>`}`;
    return modalFrame({ title:(globalThis.PlatformLanguage?.text("money","m_adb80fcef9bf78","Autopay") ?? "Autopay"), icon:'fa-arrows-rotate', body, foot, attrs:'data-mna-autopay' });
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
    const body = `<div class="mna-facts">
        <div><span>${escapeHtml(term('current_forecast'))}</span><strong>${escapeHtml(money(totals.current_cents || 0))}</strong></div>
        <div><span>${escapeHtml(term('projected'))}</span><strong>${escapeHtml(money(totals.projected_cents || 0))}</strong></div>
        <div><span>${escapeHtml(term('tracked_actual'))}</span><strong>${escapeHtml(money(totals.actual_cents || 0))}</strong></div>
        <div><span>${escapeHtml(term('variance'))}</span><strong${variance > 0 ? ' style="color:#b42318"' : ''}>${variance > 0 ? '+' : variance < 0 ? '−' : ''}${escapeHtml(money(Math.abs(variance)))}</strong></div>
      </div>
      ${groups.length ? `<div class="mna-list">${groups.flatMap((group) => (Array.isArray(group?.targets) ? group.targets : []).map((target) => expenseTargetRowHtml(target, group))).join('')}</div>` : `<div class="mna-empty"><i class="fas fa-list-check" aria-hidden="true"></i>${((v0) => globalThis.PlatformLanguage?.htmlText("money","m_2076b6166d76ad",`No ${v0} yet.`,{v0}) ?? `No ${v0} yet.`)(escapeHtml(term('expense_lists').toLowerCase()))}</div>`}`;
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
    return `<div class="mna-list-row" style="--dot:${escapeHtml(target?.color || '#98a2b3')}"><span class="mna-dot" aria-hidden="true"></span><div><strong>${escapeHtml(targetTitle(target))}</strong><small>${target?.source_type === 'expense_category' ? (globalThis.PlatformLanguage?.htmlText("money","m_c478c1907a4d4f","Category") ?? "Category") : escapeHtml(titleText(target?.resource_type || 'other'))}${group?.grouped ? ` · ${escapeHtml(group.title || '')}` : ''}</small></div><span class="mna-amount" data-fm-tooltip="${escapeHtml(tip)}">${escapeHtml(money(shown))}</span>${canSetActual ? `<button type="button" class="mna-btn small icon" data-mna-set-actual="${escapeHtml(target?.target_key)}" data-current-actual="${manualActual == null ? '' : escapeHtml(manualActual)}" data-projected="${escapeHtml(target?.projected_cents || 0)}" data-actual-revision="${escapeHtml(actualRevision || '')}" ${busyAttr()} aria-label="${escapeHtml(manualActual == null ? 'Set actual' : 'Edit actual')}" data-fm-tooltip="${escapeHtml(manualActual == null ? 'Set actual' : 'Edit actual')}"><i class="fas fa-pen"></i></button>` : '<span class="mna-btn small icon" aria-hidden="true" style="visibility:hidden"></span>'}</div>`;
  }

  function fact(label, value){
    return `<div><span>${escapeHtml(label)}</span><strong>${escapeHtml(cleanText(value) || '—')}</strong></div>`;
  }

  function itemModalHtml(modal){
    const row = findEntry(modal.key);
    if (!row) return '';
    const manage = canManageMoney();
    const source = row.source || {};
    const hero = `<div class="mna-amount-hero"><span class="mna-cat">${escapeHtml(row.categoryLabel)}</span><strong>${row.type === 'record' ? escapeHtml(money(row.amount)) : `${row.signed < 0 ? '−' : '+'}${escapeHtml(money(Math.abs(row.signed)))}`}</strong></div>`;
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
      if (files.length) extra = `<div class="mna-section-label">${(globalThis.PlatformLanguage?.htmlText("money","m_ba22eddea7d225","Receipt or invoice") ?? "Receipt or invoice")}</div><div class="mna-list">${files.map((file) => `<a class="mna-list-row" href="${escapeHtml(rootWindow.PaymentsAPI?.payments?.attachmentUrl?.(orgId(), row.id, file.media_id) || '#')}" target="_blank" rel="noopener"><span class="mna-thumb" aria-hidden="true"><i class="fas ${/pdf/i.test(cleanText(file.content_type)) ? 'fa-file-pdf' : 'fa-file-image'}"></i></span><div><strong>${escapeHtml(cleanText(file.file_name) || 'Receipt')}</strong></div></a>`).join('')}</div>`;
      if (manage && modal.action === 'refund') extra += refundFormHtml(row, refundable);
      else if (manage && modal.action === 'reallocate') extra += reallocateFormHtml(row);
      else if (manage) foot = `<button type="button" class="mna-btn mna-spacer" data-mna-print-receipt="${escapeHtml(row.id)}"><i class="fas fa-print"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_ab3df34a8730df","Receipt") ?? "Receipt")}</button>
        ${reconcilable ? (clearedAt
          ? `<button type="button" class="mna-btn" data-mna-unclear-payment="${escapeHtml(row.id)}" ${busyAttr()} data-fm-tooltip="Reopen bank reconciliation"><i class="fas fa-ban"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_7e8ea8edb916d5","Unmark cleared") ?? "Unmark cleared")}</button>`
          : `<button type="button" class="mna-btn" data-mna-clear-payment="${escapeHtml(row.id)}" ${busyAttr()} data-fm-tooltip="Confirmed against the bank"><i class="fas fa-check-double"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_9f00a7e6f0e015","Mark cleared") ?? "Mark cleared")}</button>`) : ''}
        <button type="button" class="mna-btn" data-mna-item-action="reallocate" ${busyAttr()}><i class="fas fa-diagram-project"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_0005067130883e","Reallocate") ?? "Reallocate")}</button>
        ${refundable ? `<button type="button" class="mna-btn danger" data-mna-item-action="refund" ${busyAttr()}><i class="fas fa-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_aeef17228560b9","Refund") ?? "Refund")}</button>` : ''}`;
    } else if (row.kind === 'refund') {
      facts = [fact('Date', shortDate(row.at)), fact('Reason', row.detail)];
    } else if (row.kind === 'expense') {
      const targetNames = (source.expense_target_keys || []).map(expenseTargetTitle).filter(Boolean);
      const open = Math.max(0, cents(source.amount_cents) - cents(source.paid_cents));
      const canRemove = cents(source.paid_cents) === 0 && !['paid', 'void'].includes(cleanText(row.status));
      const later = row.recurring && cleanText(source.metadata?.recurrence_group_id) ? laterRecurringExpenses(source) : [];
      facts = [fact('Date', shortDate(row.at)), fact(term('recipient'), cleanText(source.payee_ref?.name, source.vendor_ref?.name)), fact('Status', titleText(row.status)), fact('Paid', money(source.paid_cents || 0)), fact(term('expense_list'), targetNames.join(', ')), row.recurring ? fact(term('recurring'), recurrenceLabel(source)) : ''];
      extra = row.receipts.length ? `<div class="mna-section-label">${escapeHtml(term('receipts'))}</div><div class="mna-receipt-strip">${row.receipts.map((receipt) => `<button type="button" class="mna-thumb" data-mna-open-receipt="${escapeHtml(receipt.id)}" aria-label="${escapeHtml(receiptTitle(receipt))}" data-fm-tooltip="${escapeHtml(`${receiptTitle(receipt)} · ${money(receiptTotal(receipt))}`)}">${receiptImageUrl(receipt) ? `<img loading="lazy" src="${escapeHtml(receiptImageUrl(receipt))}" alt="">` : '<i class="fas fa-receipt"></i>'}</button>`).join('')}</div>` : '';
      if (manage && modal.action === 'pay') extra += payExpenseFormHtml(row, open);
      else if (manage) foot = `${canRemove ? `<button type="button" class="mna-btn danger mna-spacer" data-mna-delete-expense="${escapeHtml(row.id)}" ${busyAttr()}><i class="fas fa-trash"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_f643f568915438","Remove") ?? "Remove")}</button>` : ''}
        ${canRemove && later.length ? `<button type="button" class="mna-btn danger" data-mna-delete-recurring="${escapeHtml(row.id)}" ${busyAttr()} data-fm-tooltip="${escapeHtml(`Also removes ${later.length} later unpaid ${later.length === 1 ? 'one' : 'ones'}`)}"><i class="fas fa-repeat"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_7dcf0ac7ea70a7","Remove this and later") ?? "Remove this and later")}</button>` : ''}
        ${open ? `<button type="button" class="mna-btn primary" data-mna-item-action="pay" ${busyAttr()}><i class="fas fa-paper-plane"></i>${((v1) => globalThis.PlatformLanguage?.htmlText("money","m_e1a3489698dc61",`Pay ${v1}`,{v1}) ?? `Pay ${v1}`)(escapeHtml(money(open)))}</button>` : ''}`;
    } else if (row.kind === 'invoice') {
      const status = statusClass(source.status || 'draft');
      facts = [fact('Issued', shortDate(source.issue_date)), fact('Due', shortDate(source.due_date)), fact('Status', titleText(row.status)), fact('Balance due', money(source.balance_due_cents ?? source.total_cents)), source.render_paid_in_full === true ? fact('PDF', 'Paid in full') : ''];
      extra = (source.line_items || []).length ? `<div class="mna-lines">${(source.line_items || []).map((item) => `<div><span>${escapeHtml(item.description || 'Item')}</span><strong>${escapeHtml(money(item.amount_cents || 0))}</strong></div>`).join('')}</div>` : '';
      foot = `<a class="mna-btn mna-spacer" href="${escapeHtml(rootWindow.PaymentsAPI?.invoices?.pdfUrl?.(orgId(), row.id) || '#')}"><i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_2440c46d7ac5f3","PDF") ?? "PDF")}</a>
        ${manage ? `<button type="button" class="mna-btn" data-mna-invoice-email-existing="${escapeHtml(row.id)}" ${busyAttr()}><i class="fas fa-envelope"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_5d2b9327181e33","Email") ?? "Email")}</button>` : ''}
        ${manage && !['paid', 'due', 'overdue'].includes(status) ? `<button type="button" class="mna-btn primary" data-mna-invoice-due="${escapeHtml(row.id)}" ${busyAttr()} data-fm-tooltip="Publish to the customer portal for payment"><i class="fas fa-calendar-check"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_4ab97a813f8f30","Mark Due") ?? "Mark Due")}</button>` : ''}`;
    }
    const notes = cleanText(source.notes) ? `<p class="mna-note">${escapeHtml(source.notes)}</p>` : '';
    const body = `${hero}<div class="mna-facts">${facts.filter(Boolean).join('')}</div>${notes}${extra}`;
    return modalFrame({ title:row.title, icon:row.icon, body, foot, size:row.kind === 'invoice' ? 'wide' : '' });
  }

  function refundFormHtml(row, available){
    return `<form class="mna-sub-panel" data-mna-refund-form data-payment-id="${escapeHtml(row.id)}"><strong>${(globalThis.PlatformLanguage?.htmlText("money","m_aeef17228560b9","Refund") ?? "Refund")}</strong><div class="mna-form">
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2b8c3448fa87a1","Amount") ?? "Amount")}</span><input class="mna-input" name="amount" type="number" min="0" step="0.01" value="${escapeHtml((available / 100).toFixed(2))}" required></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_6480ed19528b5a","Reason") ?? "Reason")}</span><input class="mna-input" name="reason" type="text" value="Customer refund"></label>
      <div class="mna-form-actions"><button type="button" class="mna-btn" data-mna-item-action="">${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" class="mna-btn danger" ${busyAttr()}><i class="fas fa-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_5142397f39ed11","Record Refund") ?? "Record Refund")}</button></div>
    </div></form>`;
  }

  function reallocateFormHtml(row){
    return `<form class="mna-sub-panel" data-mna-reallocate-form data-payment-id="${escapeHtml(row.id)}"><strong>${(globalThis.PlatformLanguage?.htmlText("money","m_f9a5679a38ff8e","Reallocate ") ?? "Reallocate ")}<i class="fas fa-circle-info mna-help" tabindex="0" data-fm-tooltip="Enter the amount to apply to each scheduled payment. Blank rows are ignored."></i></strong>
      ${obligations().map((item) => `<div class="mna-alloc-row"><label class="mna-form"><span style="font-size:12px;font-weight:700">${escapeHtml(item.label || 'Payment')} · ${escapeHtml(money(item.amount_cents || 0))}</span><input class="mna-input" name="alloc:${escapeHtml(item.id)}" type="number" min="0" step="0.01" placeholder="0.00"></label><span class="mna-status ${statusClass(item.status || 'scheduled')}">${escapeHtml(titleText(item.status || 'scheduled'))}</span></div>`).join('') || `<div class="mna-empty">${(globalThis.PlatformLanguage?.htmlText("money","m_54006129c09b01","No scheduled payments.") ?? "No scheduled payments.")}</div>`}
      <div class="mna-form-actions"><button type="button" class="mna-btn" data-mna-item-action="">${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" class="mna-btn primary" ${busyAttr()}><i class="fas fa-diagram-project"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_265446118d78a1","Save Allocation") ?? "Save Allocation")}</button></div>
    </form>`;
  }

  function payExpenseFormHtml(row, open){
    return `<form class="mna-sub-panel" data-mna-disbursement-form data-payable-id="${escapeHtml(row.id)}"><strong>${(globalThis.PlatformLanguage?.htmlText("money","m_f4f42f8c853a8d","Pay") ?? "Pay")}</strong><div class="mna-form">
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2b8c3448fa87a1","Amount") ?? "Amount")}</span><input class="mna-input" name="amount" type="number" min="0" step="0.01" value="${escapeHtml((open / 100).toFixed(2))}" required></label>
      <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_6952fe71f8dc85","Method") ?? "Method")}</span><select class="mna-select" name="method"><option value="check">${(globalThis.PlatformLanguage?.htmlText("money","m_cc74e4e6c905ec","Check") ?? "Check")}</option><option value="cash">${(globalThis.PlatformLanguage?.htmlText("money","m_f758b041cf8d5c","Cash") ?? "Cash")}</option><option value="ach">${(globalThis.PlatformLanguage?.htmlText("money","m_97ab16559ee9ee","ACH") ?? "ACH")}</option><option value="card">${(globalThis.PlatformLanguage?.htmlText("money","m_dd2dde7989cd96","Card") ?? "Card")}</option><option value="manual">${(globalThis.PlatformLanguage?.htmlText("money","m_4a04382820d2e1","Other") ?? "Other")}</option></select></label>
      <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_de7d6168ae1ad6","Notes") ?? "Notes")}</span><input class="mna-input" name="notes" type="text"></label>
      <div class="mna-form-actions"><button type="button" class="mna-btn" data-mna-item-action="">${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" class="mna-btn primary" ${busyAttr()}><i class="fas fa-paper-plane"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_1a47eb522f1195","Record Payment Out") ?? "Record Payment Out")}</button></div>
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
    if (review.phase === 'uploading') return modalFrame({ title:(globalThis.PlatformLanguage?.text("money","m_c1767dcd832c57","Reading purchase document") ?? "Reading purchase document"), icon:'fa-receipt', body:`<div class="mna-receipt-loading"><i class="fas fa-circle-notch fa-spin"></i><div>Pulling totals and purchase details…</div><span class="mna-muted">${escapeHtml(review.fileName || term('receipt'))}</span></div>`, attrs:'data-mna-receipt-modal' });
    if (review.phase === 'error') return modalFrame({ title:(globalThis.PlatformLanguage?.text("money","m_c9b0194ff9817b","Receipt upload needs attention") ?? "Receipt upload needs attention"), icon:'fa-triangle-exclamation', body:`<div class="mna-receipt-loading"><div>${escapeHtml(review.error || 'Could not process this file.')}</div></div>`, foot:'<button type="button" class="mna-btn" data-mna-receipt-close>Close</button>', attrs:'data-mna-receipt-modal' });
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
    const left = receipts().filter((item) => order.includes(cleanText(item.id)) && !receiptApplied(item) && !(review.done || []).includes(cleanText(item.id))).length;
    const progress = review.queue && order.length > 1 ? `<div class="mna-review-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${order.length}" aria-valuenow="${order.length - left}" aria-label="${escapeHtml(((v0, v1) => globalThis.PlatformLanguage?.text("money","mna_reviewed_of",`${v0} of ${v1} reviewed`,{v0,v1}) ?? `${v0} of ${v1} reviewed`)(order.length - left, order.length))}"><b style="--p:${Math.round(((order.length - left) / order.length) * 100)}%"></b></div>` : '';
    const appliedTo = attributed.map(expenseTargetTitle).filter(Boolean);
    const optional = (required) => required ? '' : ` <span class="mna-optional">${(globalThis.PlatformLanguage?.htmlText("money","m_82710819dd8da8","(optional)") ?? "(optional)")}</span>`;
    const originalUrl = rootWindow.PaymentsAPI?.receipts?.fileUrl?.(orgId(), receipt.id) || receipt.file_url || '';
    const nav = order.length > 1 ? `<button type="button" class="mna-btn small icon" data-mna-receipt-move="-1" aria-label="${escapeHtml((globalThis.PlatformLanguage?.text("money","m_77c08e212dd0d0","Previous receipt") ?? "Previous receipt"))}" data-fm-tooltip="${escapeHtml((globalThis.PlatformLanguage?.text("money","m_277dbeb30b6e26","Previous (←)") ?? "Previous (←)"))}"><i class="fas fa-chevron-left"></i></button><span data-fm-tooltip="${escapeHtml(left ? ((v0) => globalThis.PlatformLanguage?.text("money","m_c2c8ded82609ff",`${v0} still to apply`,{v0}) ?? `${v0} still to apply`)(left) : (globalThis.PlatformLanguage?.text("money","m_052261419f39c5","All applied") ?? "All applied"))}">${position + 1} / ${order.length}</span><button type="button" class="mna-btn small icon" data-mna-receipt-move="1" aria-label="${escapeHtml((globalThis.PlatformLanguage?.text("money","m_b4f6c3430f3ec3","Next receipt") ?? "Next receipt"))}" data-fm-tooltip="${escapeHtml((globalThis.PlatformLanguage?.text("money","m_f9183b5949f35f","Next (→)") ?? "Next (→)"))}"><i class="fas fa-chevron-right"></i></button>` : '';
    const badge = done
      ? `<span class="mna-receipt-badge done" data-mna-receipt-state="applied"><i class="fas fa-circle-check"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_8ff232d529b55f","Applied") ?? "Applied")}</span></span>`
      : `<span class="mna-receipt-badge todo" data-mna-receipt-state="open"><i class="fas fa-circle-exclamation"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_e56705d557914c","Not applied") ?? "Not applied")}</span></span>`;
    return `<div data-fm-window-backdrop="off" class="mna-modal-shade" data-mna-modal-shade><form class="mna-modal mna-receipt-screen" data-mna-receipt-apply data-receipt-id="${escapeHtml(receipt.id)}" role="dialog" aria-modal="true" aria-label="${escapeHtml(receiptTitle(receipt))}" novalidate>
      <div class="mna-modal-head"><div><span class="mna-thumb" aria-hidden="true"><i class="fas fa-receipt"></i></span><strong>${escapeHtml(receiptTitle(receipt))}</strong>${badge}</div><div class="mna-receipt-nav">${nav}<button type="button" class="mna-btn small icon" data-mna-receipt-close aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_3742924668fb10","Close") ?? "Close")}" ${state.saving ? 'disabled' : ''}><i class="fas fa-xmark"></i></button></div></div>
      ${progress}<div class="mna-receipt-screen-body"><div class="mna-receipt-preview" data-mna-receipt-preview>${receiptPreviewHtml(receipt)}</div><div class="mna-receipt-panel">
        ${done ? `<div class="mna-receipt-done"><i class="fas fa-circle-check"></i><div>${escapeHtml(appliedTo.length ? ((v0) => globalThis.PlatformLanguage?.text("money","m_515c966dfe8109",`Applied to ${v0}`,{v0}) ?? `Applied to ${v0}`)(appliedTo.join(', ')) : (globalThis.PlatformLanguage?.text("money","m_8ff232d529b55f","Applied") ?? "Applied"))}<small>${escapeHtml(receipt.applied_at ? `${dateTime(receipt.applied_at)} · ` : '')}${escapeHtml((globalThis.PlatformLanguage?.text("money","m_3c338fa271d5a5","Change anything below and save.") ?? "Change anything below and save."))}</small></div></div>` : ''}
        ${receipt.duplicate_of_receipt_id && !done ? `<label class="mna-alert"><input type="checkbox" name="confirm_duplicate" value="yes" ${draft?.confirm_duplicate ? 'checked' : ''} ${reviewDisabled}>${(globalThis.PlatformLanguage?.htmlText("money","m_4ff2334846d39b","This file matches an existing receipt. Confirm it is a separate expense before applying.") ?? "This file matches an existing receipt. Confirm it is a separate expense before applying.")}</label>` : ''}
        ${warnings.length ? `<div class="mna-alert">${escapeHtml(warnings.join(' '))}</div>` : ''}
        <div class="mna-form">
          <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_9403c7637d4905","Total") ?? "Total")}</span><input class="mna-input" name="total" type="number" min="0" step="0.01" inputmode="decimal" value="${draft ? value('total') : escapeHtml(receipt.total_cents ? (receipt.total_cents / 100).toFixed(2) : '')}" required ${reviewDisabled}></label>
          <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_f3cb225c1c3e0a","Purchase Date") ?? "Purchase Date")}${optional(settings.require_date)}</span><input class="mna-input" name="purchase_date" type="date" data-picker-near value="${value('purchase_date', receipt.purchase_date)}" ${settings.require_date ? 'required' : ''} ${reviewDisabled}></label>
          <label><span>${(globalThis.PlatformLanguage?.htmlText("money","m_2d11bf79588d5e","Purchase Time") ?? "Purchase Time")}${optional(settings.require_time)}</span><input class="mna-input" name="purchase_time" type="time" step="60" data-picker-near value="${value('purchase_time', cleanText(receipt.purchase_time).slice(0, 5))}" ${settings.require_time ? 'required' : ''} ${reviewDisabled}></label>
          <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_8b8d7106c3c872","Reimburse to ") ?? "Reimburse to ")}<i class="fas fa-circle-info mna-help" tabindex="0" data-fm-tooltip="Optional: someone who paid out of pocket. A reimbursement is added to the ledger."></i></span>
            <select class="mna-select" name="reimburse_user" data-mna-reimburse-select ${reviewDisabled}>
              <option value="">${(globalThis.PlatformLanguage?.htmlText("money","m_79d4145b0d2889","No reimbursement") ?? "No reimbursement")}</option>
              ${(state.orgUsers || []).map((user) => `<option value="${escapeHtml(user.id)}" ${reimburseId === user.id ? 'selected' : ''}>${escapeHtml(user.name)}</option>`).join('')}
              <option value="__other__" ${reimburseId === '__other__' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("money","m_b0d2b8a6eddf50","Other person…") ?? "Other person…")}</option>
            </select></label>
          <label class="wide" data-mna-reimburse-other ${reimburseId === '__other__' ? '' : 'hidden'}><span>${(globalThis.PlatformLanguage?.htmlText("money","m_5875991c412359","Person to pay back") ?? "Person to pay back")}</span><input class="mna-input" name="reimburse_other_name" type="text" value="${value('reimburse_other_name', '')}" placeholder="${(globalThis.PlatformLanguage?.htmlText("money","m_8cf345002184e5","Name") ?? "Name")}" ${reviewDisabled}></label>
        </div>
        ${lines.length ? `<details class="mna-receipt-lines"><summary>${((v0,v1) => globalThis.PlatformLanguage?.htmlText("money","m_c2957dd4e77e96",`${v0} extracted line item${v1}`,{v0,v1}) ?? `${v0} extracted line item${v1}`)(lines.length,lines.length === 1 ? '' : 's')}</summary>${lines.slice(0, 30).map((line) => `<div><span>${escapeHtml(line.description || 'Line item')}</span><strong>${money(line.total_cents || 0)}</strong></div>`).join('')}</details>` : ''}
        <div class="mna-receipt-targets"><div class="mna-section-label"><span>${((v17) => globalThis.PlatformLanguage?.htmlText("money","m_3c334ae999e449",`Apply to ${v17} `,{v17}) ?? `Apply to ${v17} `)(escapeHtml(term('expense_lists').toLowerCase()))}<i class="fas fa-circle-info mna-help" tabindex="0" data-fm-tooltip="${escapeHtml(settings.auto_categorize ? (globalThis.PlatformLanguage?.text("money","m_2fc0291fcdab0c","Suggested from the total. Select every list this document covers.") ?? "Suggested from the total. Select every list this document covers.") : (globalThis.PlatformLanguage?.text("money","m_ea60a46b85d56e","Select every list this document covers.") ?? "Select every list this document covers."))}"></i></span></div>
        ${targets.map((target) => { const category = target.source_type === 'expense_category'; return `<label class="mna-receipt-target-choice"${category ? ' data-mna-receipt-category' : ''}><input type="checkbox" name="target_key" value="${escapeHtml(target.target_key)}" ${selected.has(target.target_key) ? 'checked' : ''} ${reviewDisabled}><span><strong>${escapeHtml(targetTitle(target))}</strong><span>${category ? (globalThis.PlatformLanguage?.htmlText("money","m_c478c1907a4d4f","Category") ?? "Category") : escapeHtml(titleText(target.resource_type || 'other'))}</span></span>${category ? '' : `<strong>${money(target.projected_cents || 0)}</strong>`}</label>`; }).join('') || `<div class="mna-empty">${((v0) => globalThis.PlatformLanguage?.htmlText("money","m_2076b6166d76ad",`No ${v0} yet.`,{v0}) ?? `No ${v0} yet.`)(escapeHtml(term('expense_lists').toLowerCase()))}</div>`}
        </div>
      </div></div>
      <div class="mna-modal-foot">${manage ? `<button type="button" class="mna-btn danger" data-mna-void-receipt="${escapeHtml(receipt.id)}" ${busyAttr()}><i class="fas fa-ban"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_ce16922c5208b8","Void") ?? "Void")}</button>` : ''}<a class="mna-btn mna-spacer" href="${escapeHtml(originalUrl || '#')}" target="_blank" rel="noopener"><i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_7211fc5d40302a","Original") ?? "Original")}</a>${manage ? `<button type="submit" class="mna-btn primary" data-mna-receipt-submit ${moneyMutationBusy() || !targets.length ? 'disabled' : ''}><i class="fas fa-check"></i>${done ? escapeHtml((globalThis.PlatformLanguage?.text("money","m_1d368860f0287e","Save changes") ?? "Save changes")) : (globalThis.PlatformLanguage?.htmlText("money","m_f1a988cdd500c6","Apply Receipt") ?? "Apply Receipt")}</button>` : ''}</div>
    </form></div>`;
  }

  // The file beside the form: an image as is, a PDF in a frame once fetched (the receipt file route answers with
  // a download), anything else as an icon with the original to open.
  function receiptPreviewHtml(receipt){
    const type = receiptContentType(receipt);
    const name = cleanText(receipt?.file?.file_name);
    const inline = cleanText(rootWindow.PaymentsAPI?.receipts?.fileUrl?.(orgId(), receipt.id, { inline:true }));
    if (type.startsWith('image/') && inline) return `<img src="${escapeHtml(inline)}" alt="${escapeHtml(receiptTitle(receipt))}">`;
    if ((type.includes('pdf') || name.toLowerCase().endsWith('.pdf')) && inline) return `<div class="mna-receipt-file" data-mna-receipt-pdf="${escapeHtml(inline)}"><i class="fas fa-circle-notch fa-spin"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_1d41c6e4a787b2","Loading PDF…") ?? "Loading PDF…")}</span></div>`;
    return `<div class="mna-receipt-file"><i class="fas fa-file-lines"></i><strong>${escapeHtml(name || receiptTitle(receipt))}</strong><span>${(globalThis.PlatformLanguage?.htmlText("money","m_86f098a8f511a9","No preview for this file type.") ?? "No preview for this file type.")}</span>${inline ? `<a href="${escapeHtml(inline)}" target="_blank" rel="noopener">${(globalThis.PlatformLanguage?.htmlText("money","m_4ba7f2cffb9394","Open file") ?? "Open file")}</a>` : ''}</div>`;
  }

  let receiptPdfUrl = '';
  function releaseReceiptPdf(){
    if (receiptPdfUrl) URL.revokeObjectURL(receiptPdfUrl);
    receiptPdfUrl = '';
  }
  async function loadReceiptPdf(layer){
    releaseReceiptPdf();
    const holder = layer.querySelector('[data-mna-receipt-pdf]');
    if (!holder) return;
    const url = cleanText(holder.dataset.mnaReceiptPdf);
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
      return `<div class="mna-batch-item ${escapeHtml(status)}"><span class="mna-batch-icon"><i class="fas ${icon}"></i></span><div class="mna-batch-copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(detail)}</span>${match ? `<span class="mna-batch-match"><i class="fas fa-wand-magic-sparkles"></i> ${escapeHtml(match)}</span>` : ''}</div>${status === 'ready' ? `<button type="button" class="mna-btn small" data-mna-batch-review="${escapeHtml(receipt.id)}"><i class="fas fa-code-compare"></i>${(globalThis.PlatformLanguage?.htmlText("money","m_e3fbd46ed1ed15","Match") ?? "Match")}</button>` : ''}</div>`;
    }).join('');
    const body = `<div class="mna-batch-summary"><i class="fas ${working ? 'fa-circle-notch fa-spin' : 'fa-layer-group'}"></i><span>${((v1,v2,v3) => globalThis.PlatformLanguage?.htmlText("money","m_68ffed54b5366b",`${v1} ready · ${v2} processing${v3}`,{v1,v2,v3}) ?? `${v1} ready · ${v2} processing${v3}`)(ready,working,failed ? ` · ${failed} failed` : '')}</span></div>${rows}`;
    return `<div data-fm-window-backdrop="off" class="mna-modal-shade" data-mna-modal-shade><div class="mna-modal wide" role="dialog" aria-modal="true" aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_5377fab7a5079b","Match uploaded receipts") ?? "Match uploaded receipts")}"><div class="mna-modal-head"><div><span class="mna-thumb" aria-hidden="true"><i class="fas fa-receipt"></i></span><strong>${(globalThis.PlatformLanguage?.htmlText("money","m_5377fab7a5079b","Match uploaded receipts") ?? "Match uploaded receipts")}</strong></div><button type="button" class="mna-btn small icon" data-mna-batch-close aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_8f1a129fd1f30c","Close batch") ?? "Close batch")}"><i class="fas fa-xmark"></i></button></div><div class="mna-modal-body">${body}</div>${!working && ready ? `<div class="mna-modal-foot"><button type="button" class="mna-btn primary" data-mna-batch-review-all><i class="fas fa-bolt"></i>${escapeHtml(((v0) => globalThis.PlatformLanguage?.text("money","mna_review_count",`Review ${v0}`,{v0}) ?? `Review ${v0}`)(receiptQueue().length || ready))}</button></div>` : ''}</div></div>`;
  }

  /**
   * Money dialogs on a phone (the tab no wider than 640 px) are trays rising from the bottom (GP-4), like the
   * platform's phone sheets: tapping the page above one or dragging its top down puts it away, and its close
   * buttons slide it down. Elsewhere they open and close in place. dismissible() says whether a tap outside or a
   * drag may close it; dismiss() is for its own close buttons and always closes.
   */
  function bindTray(shade, close, options = {}){
    const sheet = shade?.querySelector('.mna-modal');
    if (!sheet) return { dismiss:close };
    const dismissible = options.dismissible || (() => true);
    const tray = () => (rootNode()?.clientWidth || innerWidth) <= 640;
    const still = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || typeof sheet.animate !== 'function';
    if (options.opening) sheet.classList.add('mna-tray-in');
    sheet.toggleAttribute('data-mna-tray-drag', dismissible());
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
    const tray = bindTray(layer.querySelector('[data-mna-modal-shade]'), closeModal, {
      opening,
      dismissible:() => !state.receiptBatch && !state.receiptReview && !(state.modal?.type === 'take_payment' && moneyMutationBusy())
    });
    layer.querySelectorAll('[data-mna-modal-close]').forEach((button) => button.addEventListener('click', () => {
      if (button.hasAttribute('data-mna-autopay-cancel')) state.autopayError = '';
      tray.dismiss();
    }));
    layer.querySelectorAll('[data-mna-add-action]').forEach((button) => button.addEventListener('click', () => runAddAction(cleanText(button.dataset.mnaAddAction))));
    layer.querySelector('[data-mna-invoice-setup]')?.addEventListener('click', () => { if (canSetUpPayments() && !moneyMutationBusy()) startPaymentSetup(); });
    layer.querySelectorAll('[data-mna-item-action]').forEach((button) => button.addEventListener('click', () => {
      if (!state.modal) return;
      state.modal = { ...state.modal, action:cleanText(button.dataset.mnaItemAction) };
      renderModal({ force:true });
    }));
    layer.querySelectorAll('[data-mna-open-receipt]').forEach((button) => button.addEventListener('click', () => openReceiptViewer(button.dataset.mnaOpenReceipt)));
    layer.querySelectorAll('[data-mna-open-modal]').forEach((button) => button.addEventListener('click', () => openModalFromButton(button)));
    layer.querySelectorAll('[data-mna-take-payment]').forEach((button) => button.addEventListener('click', (event) => takePayment(event)));
    layer.querySelector('[data-mna-schedule]')?.addEventListener('change', (event) => {
      state.activeScheduleId = cleanText(event.target.value) || 'all';
      renderModal({ force:true });
      renderMain();
    });
    layer.querySelector('[data-mna-batch-review-all]')?.addEventListener('click', () => {
      state.receiptBatch = null;
      startReceiptReview();
      if (!state.receiptReview) renderModal({ force:true });
    });
    layer.querySelectorAll('[data-mna-print-receipt]').forEach((button) => button.addEventListener('click', () => printReceipt({ id:button.dataset.mnaPrintReceipt })));
    layer.querySelector('[data-mna-batch-close]')?.addEventListener('click', () => {
      state.receiptBatch = null;
      renderModal({ force:true });
    });
    layer.querySelectorAll('[data-mna-batch-review]').forEach((button) => button.addEventListener('click', () => {
      const receipt = state.receiptBatch?.items?.find((item) => cleanText(item.receipt?.id) === cleanText(button.dataset.mnaBatchReview))?.receipt;
      if (!receipt) return;
      state.receiptBatch = null;
      if (receiptApplied(receipt)) openReceiptReview(receipt); else openReceiptViewer(receipt.id, { receipt, queue:true });
    }));
    layer.querySelectorAll('[data-mna-receipt-close]').forEach((button) => button.addEventListener('click', () => closeReceiptReview()));
    layer.querySelectorAll('[data-mna-receipt-move]').forEach((button) => button.addEventListener('click', () => {
      moveReceipt(Number(button.dataset.mnaReceiptMove), `[data-mna-receipt-move="${button.dataset.mnaReceiptMove}"]`);
    }));
    const receiptForm = layer.querySelector('[data-mna-receipt-apply]');
    if (receiptForm) {
      const markDirty = () => { receiptForm.dataset.dirty = '1'; };
      receiptForm.addEventListener('input', markDirty);
      receiptForm.addEventListener('change', markDirty);
      if (state.receiptDrafts[cleanText(receiptForm.dataset.receiptId)]) markDirty();
      void loadReceiptPdf(layer);
    }
    layer.querySelector('[data-mna-report-form]')?.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!manage || moneyMutationBusy()) return;
      const data = new FormData(event.currentTarget);
      void generateMoneyReport({ template_id:cleanText(data.get('template_id')), period_from:cleanText(data.get('period_from')), period_to:cleanText(data.get('period_to')) });
    });
    if (!manage) return;
    layer.querySelector('[data-mna-payment-form]')?.addEventListener('submit', submitPayment);
    const expenseForm = layer.querySelector('[data-mna-payable-form]');
    expenseForm?.addEventListener('submit', submitPayable);
    expenseForm?.querySelector('[data-mna-repeat]')?.addEventListener('change', (event) => {
      const until = expenseForm.querySelector('[data-mna-repeat-until]');
      if (until) until.hidden = !cleanText(event.target.value);
      const input = until?.querySelector('input');
      if (input) input.required = !!cleanText(event.target.value);
    });
    layer.querySelector('[data-mna-refund-form]')?.addEventListener('submit', submitRefund);
    layer.querySelector('[data-mna-reallocate-form]')?.addEventListener('submit', submitReallocate);
    layer.querySelector('[data-mna-disbursement-form]')?.addEventListener('submit', submitDisbursement);
    layer.querySelectorAll('[data-mna-delete-expense]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void removeExpense(button.dataset.mnaDeleteExpense); }));
    layer.querySelectorAll('[data-mna-delete-recurring]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void removeExpense(button.dataset.mnaDeleteRecurring, { later:true }); }));
    layer.querySelectorAll('[data-mna-clear-payment]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void clearPaymentAction(button.dataset.mnaClearPayment); }));
    layer.querySelectorAll('[data-mna-unclear-payment]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void unclearPaymentAction(button.dataset.mnaUnclearPayment); }));
    layer.querySelectorAll('[data-mna-invoice-due]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void markInvoiceDueNow(button.dataset.mnaInvoiceDue); }));
    layer.querySelectorAll('[data-mna-void-receipt]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void voidReceipt(button.dataset.mnaVoidReceipt); }));
    layer.querySelectorAll('[data-mna-set-actual]').forEach((button) => button.addEventListener('click', () => { if (!moneyMutationBusy()) void editExpenseActual(button); }));
    layer.querySelectorAll('[data-mna-invoice-email-existing]').forEach((button) => button.addEventListener('click', () => openInvoiceEmailModal(layer, { invoiceId:button.dataset.mnaInvoiceEmailExisting })));
    if (layer.querySelector('[data-mna-invoice-flow]')) {
      attachInvoiceFlow(layer);
      layer.querySelector('[data-mna-invoice-download]')?.addEventListener('click', () => { void generateInvoice(); });
      layer.querySelector('[data-mna-invoice-email-review]')?.addEventListener('click', () => {
        if (state.invoiceFlow?.handle?.validate?.()) openInvoiceEmailModal(layer, { invoiceFlow:true });
      });
    }
    layer.querySelector('[data-mna-receipt-apply]')?.addEventListener('submit', submitReceiptApply);
    const reimburseSelect = layer.querySelector('[data-mna-reimburse-select]');
    if (reimburseSelect) {
      if (state.orgUsers === null) void loadOrgUsers();
      reimburseSelect.addEventListener('change', () => {
        const other = layer.querySelector('[data-mna-reimburse-other]');
        if (other) other.hidden = reimburseSelect.value !== '__other__';
      });
      enhanceReimburseSelect(reimburseSelect);
    }
    bindSettingsModal(layer);
    bindAutopayModal(layer);
    mountPaymentIntake(layer);
  }

  function bindSettingsModal(layer){
    const list = layer.querySelector('[data-mna-category-list]');
    if (!list || state.modal?.type !== 'settings') return;
    layer.querySelectorAll('[data-mna-receipt-setting]').forEach((input) => input.addEventListener('change', () => {
      state.modal.receipts = { ...(state.modal.receipts || receiptSettings()), [input.dataset.mnaReceiptSetting]:input.checked };
    }));
    layer.querySelectorAll('[data-mna-record-required]').forEach((button) => button.addEventListener('click', () => {
      const [kind, field] = cleanText(button.dataset.mnaRecordRequired).split(':');
      const required = { ...(state.modal.recordRequired || recordPaymentRequired()) };
      const list = new Set(Array.isArray(required[kind]) ? required[kind] : []);
      if (list.has(field)) list.delete(field); else list.add(field);
      required[kind] = [...list];
      state.modal.recordRequired = required;
      button.setAttribute('aria-pressed', list.has(field) ? 'true' : 'false');
    }));
    const readDraft = () => {
      list.querySelectorAll('[data-mna-category-row]').forEach((rowNode) => {
        const entry = state.modal.draft[Number(rowNode.dataset.mnaCategoryRow)];
        if (!entry) return;
        entry.label = cleanText(rowNode.querySelector('[data-mna-category-label]')?.value) || entry.label;
        entry.hidden = !rowNode.querySelector('[data-mna-category-visible]')?.checked;
      });
    };
    layer.querySelector('[data-mna-category-add]')?.addEventListener('click', () => {
      readDraft();
      state.modal.draft.push({ id:'', label:'', hidden:false, builtIn:false });
      renderModal({ force:true });
      const inputs = rootNode()?.querySelectorAll('[data-mna-category-label]');
      inputs?.[inputs.length - 1]?.focus();
    });
    list.querySelectorAll('[data-mna-category-remove]').forEach((button) => button.addEventListener('click', () => {
      readDraft();
      state.modal.draft.splice(Number(button.dataset.mnaCategoryRemove), 1);
      renderModal({ force:true });
    }));
    layer.querySelector('[data-mna-settings-save]')?.addEventListener('click', () => {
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
    layer.querySelector('[data-mna-autopay-enroll]')?.addEventListener('click', () => {
      const methodId = cleanText(layer.querySelector('[data-mna-autopay-method]')?.value);
      const maxRaw = cleanText(layer.querySelector('[data-mna-autopay-max]')?.value);
      const maxCents = maxRaw ? centsFromDollars(maxRaw) : 0;
      if (!methodId) return;
      if (!layer.querySelector('[data-mna-autopay-consent]')?.checked) {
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
    layer.querySelector('[data-mna-autopay-pause]')?.addEventListener('click', () => {
      void autopayMutate(() => rootWindow.PaymentsAPI.autopay.update(orgId(), projectId(), { status: 'paused' }));
    });
    layer.querySelector('[data-mna-autopay-resume]')?.addEventListener('click', () => {
      void autopayMutate(() => rootWindow.PaymentsAPI.autopay.update(orgId(), projectId(), { status: 'active' }));
    });
    layer.querySelector('[data-mna-autopay-remove]')?.addEventListener('click', () => {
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

  function receiptSequence(receiptId){
    const listed = visibleLedgerRows().filter((row) => row.kind === 'receipt').map((row) => cleanText(row.id));
    const order = listed.includes(receiptId) ? listed : ledgerEntries().filter((row) => row.kind === 'receipt').sort((left, right) => (Date.parse(right.at) || 0) - (Date.parse(left.at) || 0)).map((row) => cleanText(row.id));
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
    const queue = options.queue ? receiptQueue().map((item) => cleanText(item.id)) : null;
    state.receiptReview = queue
      ? { phase:'ready', receipt, order:queue.includes(id) ? queue : [id, ...queue], queue:true, done:[] }
      : { phase:'ready', receipt, order:receiptSequence(id) };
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
    const form = rootNode()?.querySelector('[data-mna-receipt-apply]');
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
      const layer = rootNode()?.querySelector('[data-mna-modal-layer]');
      (focusSelector && layer?.querySelector(focusSelector) || layer?.querySelector('[data-mna-receipt-apply]'))?.focus?.({ preventScroll:true });
      return;
    }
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
      <div data-fm-window-backdrop="off" class="mna-modal-shade top" data-mna-invoice-email-modal>
        <form class="mna-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(invoiceId ? `Email ${invoice.invoice_number || 'Invoice'}` : 'Generate and Email Invoice')}" data-mna-invoice-email-modal-form data-invoice-id="${String(escapeHtml(invoiceId))}">
          <div class="mna-modal-head"><div><span class="mna-thumb" aria-hidden="true"><i class="fas fa-envelope"></i></span><strong>${String(invoiceId ? `Email ${escapeHtml(invoice.invoice_number || 'Invoice')}` : 'Generate and Email Invoice')}</strong></div><button type="button" class="mna-btn small icon" aria-label="${(globalThis.PlatformLanguage?.htmlText("money","m_9fec01010b24a1","Close email invoice") ?? "Close email invoice")}" data-mna-invoice-email-close><i class="fas fa-xmark"></i></button></div>
          <div class="mna-modal-body"><div class="mna-form">
            <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_14b1c9a789a757","Email To") ?? "Email To")}</span><input class="mna-input" name="recipient" type="email" value="${escapeHtml(recipient)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("money","m_2780de7b9bd16a","customer@example.com") ?? "customer@example.com")}" required></label>
            <label class="wide"><span>${(globalThis.PlatformLanguage?.htmlText("money","m_a16cfd85cfd122","Message") ?? "Message")}</span><textarea class="mna-input" name="message" rows="3" placeholder="${(globalThis.PlatformLanguage?.htmlText("money","m_7321fe3378912c","Your invoice is attached.") ?? "Your invoice is attached.")}"></textarea></label>
            <label class="wide mna-check"><input type="checkbox" name="include_portal_link" ${String(paidPresentation ? '' : 'checked')}><span>${((v4) => globalThis.PlatformLanguage?.htmlText("money","m_ef10c2a3c0ee95",`Include the customer portal link${v4}`,{v4}) ?? `Include the customer portal link${v4}`)(paidPresentation ? '' : ' to pay')}</span></label>
          </div></div>
          <div class="mna-modal-foot"><button type="button" class="mna-btn" data-mna-invoice-email-close>${(globalThis.PlatformLanguage?.htmlText("money","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button><button type="submit" class="mna-btn primary" ${busyAttr()}><i class="fas fa-paper-plane"></i> ${String(invoiceId ? 'Send Invoice' : 'Generate & Send')}</button></div>
        </form>
      </div>
    `;
  }

  function openInvoiceEmailModal(layer, options = {}){
    const invoiceId = cleanText(options.invoiceId);
    const paidPresentation = invoiceId
      ? findInvoice(invoiceId)?.render_paid_in_full === true
      : state.invoiceFlow?.handle?.state?.().params?.render_paid_in_full === true;
    layer.querySelector('[data-mna-invoice-email-modal]')?.remove();
    layer.insertAdjacentHTML('beforeend', invoiceEmailModal(invoiceId, paidPresentation));
    const shade = layer.querySelector('[data-mna-invoice-email-modal]');
    const tray = bindTray(shade, () => shade?.remove(), { opening:true });
    shade?.querySelectorAll('[data-mna-invoice-email-close]').forEach((button) => button.addEventListener('click', tray.dismiss));
    shade?.querySelector('[data-mna-invoice-email-modal-form]')?.addEventListener('submit', (event) => {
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
      // The screen stays on this receipt, now marked applied; the arrows go on to the next one.
      const applied = { ...receipt, ...(result?.receipt || {}), status:'applied', attributed_target_keys:targetKeys };
      if (cleanText(state.receiptReview?.receipt?.id) === receiptId) state.receiptReview = { ...state.receiptReview, receipt:applied };
      if (state.receiptReview?.queue && cleanText(state.receiptReview?.receipt?.id) === receiptId) {
        state.saving = false;
        advanceReceiptQueue(receiptId, result);
        syncBusy();
        await loadData();
        return;
      }
      showToast(result.reimbursement_payable
        ? `Receipt applied. Reimbursement owed to ${result.reimbursement_payable.payee_ref?.name || 'the payee'} was added.`
        : wasApplied ? (globalThis.PlatformLanguage?.text("money","m_45d786a380f16d","Receipt updated.") ?? "Receipt updated.") : 'Receipt applied to project expenses.', (globalThis.PlatformLanguage?.text("money","m_b4e54589824dc5","success") ?? "success"));
      state.saving = false;
      renderModal({ force:true });
      rootNode()?.querySelector('[data-mna-receipt-move="1"],[data-mna-receipt-close]')?.focus?.({ preventScroll:true });
      await loadData();
      const fresh = receipts().find((item) => cleanText(item.id) === receiptId);
      const open = rootNode()?.querySelector('[data-mna-receipt-apply]');
      if (fresh && cleanText(state.receiptReview?.receipt?.id) === receiptId && !open?.dataset.dirty) {
        state.receiptReview = { ...state.receiptReview, receipt:fresh };
        renderModal({ force:true });
        rootNode()?.querySelector('[data-mna-receipt-move="1"],[data-mna-receipt-close]')?.focus?.({ preventScroll:true });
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

  // Quick review (version A): after one is applied, the next receipt in the queue not applied yet, or done.
  function advanceReceiptQueue(appliedId, result = {}){
    const review = state.receiptReview;
    const done = [...new Set([...(review.done || []), cleanText(appliedId)])];
    const order = review.order || [];
    const at = Math.max(0, order.indexOf(cleanText(appliedId)));
    const next = [...order.slice(at + 1), ...order.slice(0, at)]
      .filter((id) => !done.includes(id))
      .map((id) => receipts().find((item) => cleanText(item.id) === id))
      .find((item) => item && !receiptApplied(item));
    if (result.reimbursement_payable) showToast(`Reimbursement owed to ${result.reimbursement_payable.payee_ref?.name || 'the payee'} was added.`, (globalThis.PlatformLanguage?.text("money","m_b4e54589824dc5","success") ?? "success"));
    if (!next) {
      closeReceiptReview({ force:true });
      showToast(((v0) => globalThis.PlatformLanguage?.text("money","mna_reviewed_all",`All receipts reviewed (${v0}).`,{v0}) ?? `All receipts reviewed (${v0}).`)(done.length), (globalThis.PlatformLanguage?.text("money","m_b4e54589824dc5","success") ?? "success"));
      return;
    }
    state.receiptOperationSequence += 1;
    state.receiptReview = { ...review, receipt:next, done };
    renderModal({ force:true });
    routeReceipt(next.id, 'replace');
    rootNode()?.querySelector('[data-mna-receipt-apply] input[name="total"]')?.focus?.({ preventScroll:true });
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
        target_key:button.dataset.mnaSetActual,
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
    rootNode()?.querySelectorAll('[data-mna-invoice-submit]').forEach((button) => { button.disabled = !ready; });
  }

  /** Puts the dialog's workflow in place: the one already running (a redraw of the dialog keeps it), else a new one. */
  function attachInvoiceFlow(layer){
    const slot = layer.querySelector('[data-mna-invoice-flow]');
    if (!slot) return;
    const current = state.invoiceFlow;
    const flow = current && current.key === invoiceFlowKey() ? current : startInvoiceFlow();
    slot.replaceWith(flow.host);
    syncInvoiceButtons();
  }

  function startInvoiceFlow(){
    discardInvoiceFlow();
    const host = document.createElement('div');
    host.className = 'mna-invoice-flow';
    host.setAttribute('data-mna-invoice-flow', '');
    host.innerHTML = `<div class="mna-invoice-state"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("money","m_5f33627052a81a","Starting the invoice…") ?? "Starting the invoice…")}</span></div>`;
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
      flow.host.innerHTML = `<div class="mna-invoice-state error"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${escapeHtml(error?.message || (globalThis.PlatformLanguage?.text("money","m_d7e505333f5522","The invoice could not be started.") ?? "The invoice could not be started."))}</span></div>`;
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
    rootNode()?.querySelectorAll('[data-mna-invoice-foot-total]').forEach((node) => { node.textContent = money(flow.totalCents); });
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
    if (sent) form.closest('[data-mna-invoice-email-modal]')?.remove();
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
    return `<span class="mna-setup-pill" data-mna-payments-setup>${(globalThis.PlatformLanguage?.htmlText("money","m_b06faf127e1505","Setup") ?? "Setup")}</span>`;
  }

  // GP-40: the same reminder on the phone's + button, as a small warning triangle (there is no room for the pill).
  function paymentsSetupAlertHtml(){
    return `<span class="mna-setup-alert" data-mna-setup-alert role="img" aria-label="${escapeHtml(setUpPaymentsText())}"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i></span>`;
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
    const mount = layer.querySelector('[data-mna-payment-intake]');
    if (!canManageMoney() || !mount || !rootWindow.FirstMatePaymentIntake?.mount) {
      if (mount) mount.innerHTML = `<div class="mna-alert error">${escapeHtml('Payments are unavailable. Refresh the portal to load them.')}</div>`;
      return;
    }
    state.paymentIntakeHandle?.close?.();
    state.paymentIntakeHandle = null;
    if (state.paymentIntakeConfig?.key === `${orgId()}:${projectId()}`) {
      state.paymentIntakeHandle = rootWindow.FirstMatePaymentIntake.mount(mount, paymentIntakeOptions());
      return;
    }
    mount.innerHTML = `<div class="mna-state"><i class="fas fa-circle-notch fa-spin"></i></div>`;
    const setupBefore = rootNode()?.querySelector('[data-mna-take-payment] [data-mna-payments-setup]') != null;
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
    if (state.menuOpen) { event.preventDefault(); event.stopImmediatePropagation(); setMenu(false); rootNode()?.querySelector('[data-mna-menu-toggle]')?.focus?.(); return; }
    const layer = rootNode()?.querySelector('[data-mna-modal-layer]');
    const handled = () => { event.preventDefault(); event.stopImmediatePropagation(); };
    if (!layer?.firstElementChild) return;
    // An open select list (GP-107) or date picker (GP-109) closes itself on this Escape.
    if (layer.querySelector('.fm-select-list-trigger[aria-expanded="true"]') || document.querySelector('fm-date-time-picker[popover]')) return;
    handled();
    const emailModal = layer.querySelector('[data-mna-invoice-email-modal]');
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
  function pauseWhenHidden(){ rootNode()?.toggleAttribute('data-mna-inactive', !state.active); }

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
    state.autopay = null;
    state.autopayBusy = false;
    state.autopayError = '';
    state.ledgerFilter = 'all';
    state.ledgerSearch = '';
    state.ledgerSort = { key:'date', direction:'desc' };
    state.modal = null;
    state.labor = null;
    state.laborAt = 0;
    state.laborSequence += 1;
    discardInvoiceFlow();
    state.receiptReview = null;
    state.receiptBatch = null;
    state.loading = false;
    state.saving = false;
    const layer = state.panelRoot?.querySelector?.('[data-mna-modal-layer]');
    if (layer) { layer.innerHTML = ''; layer.dataset.modalKey = ''; }
  }

  function unmount(){
    state.active = false;
    setMenu(false);
    reset();
    // Not mounted, nothing of this version answers a route, a key or an event (the Original's file is on the page too).
    state.panelRoot = null;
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
  // A payroll change made on this page (an earning posted, a timesheet approved) reads the labor again.
  rootWindow.addEventListener('fm:payroll:updated', () => { if (state.active && state.summary) void loadLabor().catch(() => {}); });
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

  Portal.modules = Portal.modules || {};
  Portal.modules.moneyTabA = api;

  function applyMoneyRoute(route = rootWindow.Portal?.navigation?.read?.() || {}){
    if (!route.project || route.projectTab !== 'money' || !state.panelRoot || !state.active || !state.summary) return;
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
  rootWindow.Portal?.navigation?.registerHandler?.('project-money-a-route', { priority:600, apply:applyMoneyRoute });

  // The control's name, place, switch and access come with the version (VARIANT_INHERITED in the app runtime).
  runtime?.registerApp?.({
    id: 'project.money',
    variant: 'a',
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
