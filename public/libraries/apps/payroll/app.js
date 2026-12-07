/* public/libraries/apps/payroll/app.js
 *
 * Payroll: what is due and when it runs, who is paid how much and why, review of what needs a person, timesheets,
 * pay run history, reports and Payroll settings. Money is not moved here: a pay run is reviewed, approved, copied
 * out to Gusto, QuickBooks Payroll or similar, and marked done. Server contracts: docs/architecture/pay-rules.md.
 *
 * What each person sees comes from their permissions and the organization's app flags only (ACTIONS below). Every
 * control names the action it needs; one that is not allowed is not drawn.
 *
 * The tab shows five places (TABS): Pay runs, Timesheets, Reports, My pay and Settings. Pay runs has the sections
 * Upcoming (with Approvals and Review above the runs, only when they hold something), By person (Earnings) and Past
 * (History). Each view below is also its own widget (platform-widgets/payroll-widgets.js) for dashboards and agents.
 *
 *   Pay runs    upcoming pay dates, what each will pay and to whom; draft, approve, copy out, mark paid. Payees
 *               paid through payables are the pay run's Bills: billed when it is entered, paid when payables pays
 *               them (payroll/payables.ts). Copy out makes files from export templates (payroll/export-templates.ts):
 *               the built-in Gusto, QuickBooks and summary files, or the company's own, edited under Copy out
 *   Review      earnings that could not be worked out, held corrections, back pay asked for off-cycle, payments
 *               made outside a pay run, work orders finalized to be paid, reimbursements waiting to be paid
 *   Timesheets  everyone's shifts for payroll managers; your own for someone with only the time clock
 *   Earnings    per person: owed, next pay date, projected, and why
 *   History     past pay runs
 *   Reports     date-range reports and saved files
 *   Approvals   pay runs waiting for you as a named approver
 *   My pay      your own earnings, payments and, when allowed, what you are projected to earn
 *   Settings    Payroll settings (apps/settings/payroll.js), mounted here and nowhere else
 *
 * Built from the People kit (apps/people/people-kit.js, entity-modal.js) so it reads like People settings.
 */
(function(){
  'use strict';

  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  const clean = (value) => String(value ?? '').trim();
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const arr = (value) => Array.isArray(value) ? value : [];
  const num = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  const kit = () => window.FirstMatePeople?.kit;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[match]));
  const fill = (text, values) => String(text ?? '').replace(/\{(\w+)\}/g, (match, name) => (values && values[name] != null ? String(values[name]) : match));
  const t = (key, fallback, values) => { const readable = fill(fallback, values); return globalThis.PlatformLanguage?.text?.('payroll', key, readable, values) ?? readable; };
  const tip = (text) => (text ? ` data-fm-tooltip="${esc(text)}"` : '');
  const info = (text) => kit()?.info ? kit().info(text) : '';
  const pill = (label, tone = 'neutral', tooltip = '', icon = '') => kit()?.pill ? kit().pill({ label, tone, tooltip, icon }) : `<span>${esc(label)}</span>`;
  const toast = (title, message, ok = true) => { try { window.Portal?.ui?.showToast?.(title, message, ok); } catch (_) {} };

  // ---- Dates and money -------------------------------------------------------------------------------------

  function dayKey(value = new Date()){
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  function addDays(key, days){ const date = new Date(`${clean(key)}T12:00:00`); date.setDate(date.getDate() + Number(days || 0)); return dayKey(date); }
  /* Timesheets look at whole weeks from Monday, as the sample hourly rule pays them: last week and this week. */
  function mondayOf(key){ const date = new Date(`${clean(key)}T12:00:00`); return addDays(key, -((date.getDay() + 6) % 7)); }
  function twoWeeks(key){ const monday = mondayOf(key); return { from:addDays(monday, -7), through:addDays(monday, 6) }; }
  const locale = () => globalThis.PlatformLanguage?.formatLocale?.() || undefined;
  function dateLabel(value, options = {}){
    const raw = clean(value);
    if (!raw) return '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T12:00:00`) : new Date(raw);
    if (!Number.isFinite(date.getTime())) return raw;
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return new Intl.DateTimeFormat(locale(), { weekday:options.weekday ? 'short' : undefined, month:'short', day:'numeric', ...(sameYear && !options.year ? {} : { year:'numeric' }) }).format(date);
  }
  function timeLabel(value){
    const date = new Date(clean(value));
    return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(locale(), { hour:'numeric', minute:'2-digit' }).format(date) : '';
  }
  function dateTimeLabel(value){ const raw = clean(value); return raw ? `${dateLabel(raw)} ${timeLabel(raw)}` : ''; }
  function money(cents, currency = 'USD'){
    try { return new Intl.NumberFormat(locale(), { style:'currency', currency:clean(currency || 'USD').toUpperCase() }).format(num(cents) / 100); }
    catch (_) { return `${(num(cents) / 100).toFixed(2)} ${clean(currency || 'USD')}`; }
  }
  /** A deduction is shown with a minus sign and never as a negative check. */
  function minus(cents, currency){ return num(cents) ? `\u2212${money(Math.abs(num(cents)), currency)}` : money(0, currency); }
  function hours(seconds){ const total = Math.max(0, Math.round(num(seconds) / 60)); return `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, '0')}m`; }
  const localInput = (value) => { const date = new Date(clean(value)); if (!Number.isFinite(date.getTime())) return ''; const pad = (n) => String(n).padStart(2, '0'); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`; };
  const payeeKey = (payee) => `${clean(payee?.type)}:${clean(payee?.id)}`;
  // Timesheets extensions (docs/architecture/timesheets.md, "Extending"): another library adds buttons to each shift's
  // actions and views beside the shift list, without editing this file. `rowActions(shift, { all })` returns
  // [{ id, label, icon, tooltip, run(shift, { orgId, anchor, showView(viewId, params) }) }]; a view is
  // { id, label, icon, available({ all }), mount(host, data) } returning { update(data), destroy() }, where data is
  // { orgId, from, through, person, shifts, params } (params: what showView passed). `available` is optional and asked
  // on every redraw: false leaves the view out, and a selected view falls back to the list. The view's host element is
  // kept across redraws, so what it drew (a map) survives them; it gets update() instead. refresh() redraws an open
  // Timesheets view, for when something `available` reads has loaded.
  const timesheetExtensions = { rowActions:[], views:[] };
  window.FirstMatePayrollTimesheets = {
    extend(extension = {}){
      if (typeof extension.rowActions === 'function') timesheetExtensions.rowActions.push(extension.rowActions);
      for (const view of arr(extension.views)) if (clean(view?.id) && clean(view.id) !== 'shifts' && typeof view.mount === 'function' && !timesheetExtensions.views.some((known) => known.id === view.id)) timesheetExtensions.views.push(view);
      document.dispatchEvent(new CustomEvent('firstmate:payroll-timesheets-extended'));
    },
    refresh(){ document.dispatchEvent(new CustomEvent('firstmate:payroll-timesheets-extended')); }
  };
  const availableViews = (all) => timesheetExtensions.views.filter((view) => { try { return typeof view.available !== 'function' || view.available({ all }) !== false; } catch (_) { return false; } });
  const shiftExtensionActions = (shift, all) => timesheetExtensions.rowActions.flatMap((list) => { try { return arr(list(shift, { all })).filter((action) => clean(action?.id) && clean(action?.label)); } catch (_) { return []; } });

  // Names only, for people who cannot read the vocabulary (it is payroll management's): what kinds are offered always
  // comes from pay_rule_vocabulary.
  const KIND_FALLBACK = { hourly:'Hourly', salary:'Salary', piece_rate:'Piece rate', commission:'Commission', reimbursement:'Reimbursement', adjustment:'Adjustment', clawback:'Clawback', off_cycle:'Paid outside a pay run', other:'Other' };
  const PAYEE_TYPES = { organization_user:'Person', resource_group:'Group', organization_connection:'Company' };

  // ---- What this person may do -----------------------------------------------------------------------------

  /*
   * Permissions from the signed-in user (Portal.util.hasPerm, else the mount context); features from the
   * organization's capability state. A feature whose state has not loaded is not hidden: the server decides.
   */
  function perm(key, context){
    if (typeof window.Portal?.util?.hasPerm === 'function') return window.Portal.util.hasPerm(key) === true;
    const permissions = obj(context?.permissions || window.Portal?.currentUser?.permissions);
    if (permissions[key] === false) return false;
    return permissions['*'] === true || permissions[key] === true;
  }
  function feature(key){
    const state = (window.Portal?.capabilities || window.PlatformAPI?.capabilities)?.current?.();
    // As the app runtime does: until the organization's capability state has loaded, nothing is hidden for it.
    if (!state?.definitions_by_key || !state?.effective_by_key) return true;
    return state.effective_by_key[key] === true;
  }
  const approvalsSeen = new Map();
  function timeClockOption(){
    const entitlements = window.Portal?.currentUser?.appEntitlements;
    const today = Array.isArray(entitlements) ? entitlements.find((entry) => entry?.id === 'portal.crew_overview') : null;
    return today?.allowed === true && today.option_values?.time_clock === true;
  }
  const CAPABILITIES = {
    payroll_app:() => feature('apps.payroll'),
    // Timesheets are Payroll's or the Timesheets app's; pay is Payroll's or Timesheets' Pay for hours (v1/payroll/capability-gates.ts).
    timesheets_on:() => feature('apps.payroll') || feature('apps.timesheets'),
    pay_engine:() => feature('apps.payroll') || feature('timesheets.hours_pay'),
    // Timesheets marks hours paid only where Payroll's pay runs do not pay them.
    hours_paid_here:() => feature('timesheets.hours_pay') && !feature('payroll.pay_runs'),
    pay_runs:() => feature('payroll.pay_runs'),
    self_service:() => feature('payroll.self_service_earnings'),
    time_clock_feature:() => feature('crew.time_clock'),
    manage_payroll:(context) => perm('manage_payroll', context) || perm('manage_company_settings', context),
    // The time clock is Today's App experience option, not a permission (docs/architecture/app-experience.md).
    time_clock:() => timeClockOption(),
    own_projection:(context) => perm('payroll.view_own_projected_earnings', context),
    named_approver:() => num(approvalsSeen.get(orgOf())) > 0
  };
  /* Every control, the capabilities it needs (all of `all`, one of `any`) and what it calls on the server. */
  const ACTIONS = Object.freeze({
    'view.runs':{ all:['payroll_app', 'manage_payroll'], server:'payroll.dashboard (manage_payroll | manage_company_settings)' },
    'view.review':{ all:['payroll_app', 'manage_payroll'], server:'payroll.pay_review, pay_unresolved, off_cycle_payments, finalized_work' },
    'view.timesheets':{ all:['timesheets_on'], any:['manage_payroll', 'time_clock'], server:'payroll.timesheets | payroll.my_timesheets (Today time clock option)' },
    'view.payees':{ all:['payroll_app', 'manage_payroll'], server:'payroll.upcoming, payroll.projected_earnings' },
    'view.history':{ all:['payroll_app', 'manage_payroll'], server:'payroll.batches' },
    'view.reports':{ all:['payroll_app', 'manage_payroll'], server:'payroll.export_catalog, payroll.artifacts' },
    'view.approvals':{ all:['payroll_app', 'pay_runs'], any:['manage_payroll', 'named_approver'], server:'payroll.my_approvals (being named on a pay run)' },
    'view.mine':{ all:['self_service'], server:'payroll.my_earnings (payroll.self_service_earnings)' },
    'view.settings':{ all:['payroll_app', 'manage_payroll'], server:'payroll.configuration, pay rules and plans' },
    'runs.draft':{ all:['payroll_app', 'pay_runs', 'manage_payroll'], server:'payroll.batch.create' },
    'runs.approve':{ all:['payroll_app', 'pay_runs', 'manage_payroll'], server:'payroll.batch.action submit_approval, approve, finalize' },
    'runs.ask':{ all:['payroll_app', 'pay_runs', 'manage_payroll'], server:'payroll.batch.action submit_approval, payroll.directory' },
    'runs.decide':{ all:['payroll_app', 'pay_runs'], server:'payroll.batch.decide (named approver)' },
    'runs.reopen':{ all:['payroll_app', 'pay_runs', 'manage_payroll'], server:'payroll.batch.action reopen' },
    'runs.void':{ all:['payroll_app', 'pay_runs', 'manage_payroll'], server:'payroll.batch.action void' },
    'runs.done':{ all:['payroll_app', 'pay_runs', 'manage_payroll'], server:'payroll.batch.action finalize, run, paid; payroll.batch.item.update' },
    'runs.export':{ all:['payroll_app', 'manage_payroll'], server:'payroll.artifact.generate, payroll.export_templates' },
    'templates.edit':{ all:['payroll_app', 'manage_payroll'], server:'payroll.exportTemplate.save, archive, preview' },
    'bills.view':{ all:['payroll_app', 'manage_payroll'], server:'payroll.bills' },
    'bills.reconcile':{ all:['payroll_app', 'manage_payroll'], server:'payroll.bills.reconcile' },
    'earnings.refresh':{ all:['payroll_app', 'manage_payroll'], server:'payroll.earnings.refresh' },
    'earnings.why':{ all:['payroll_app', 'manage_payroll'], server:'payroll.pay_setup, pay_units, payroll.records, payroll.earnings' },
    'earnings.projected':{ all:['payroll_app', 'manage_payroll'], server:'payroll.projected_earnings' },
    'review.accept':{ all:['payroll_app', 'manage_payroll'], server:'payroll.projection.accrue' },
    'review.decline':{ all:['payroll_app', 'manage_payroll'], server:'payroll.correction.decline' },
    'offcycle.record':{ all:['payroll_app', 'manage_payroll'], server:'payroll.offCycle.record' },
    'offcycle.remove':{ all:['payroll_app', 'manage_payroll'], server:'payroll.offCycle.remove' },
    'timesheets.all':{ all:['timesheets_on', 'manage_payroll'], server:'payroll.timesheets' },
    'timesheets.approve':{ all:['timesheets_on', 'manage_payroll'], server:'payroll.timesheet.approve' },
    'timesheets.reject':{ all:['timesheets_on', 'manage_payroll'], server:'payroll.timesheet.reject' },
    'timesheets.correct':{ all:['timesheets_on', 'manage_payroll'], server:'payroll.timesheet.correct' },
    'timesheets.pay':{ all:['timesheets_on', 'pay_engine', 'manage_payroll'], server:'payroll.timesheet_pay (what approved hours are worth, from the ledger)' },
    'timesheets.refresh_pay':{ all:['pay_engine', 'manage_payroll'], server:'payroll.earnings.refresh' },
    'timesheets.mark_paid':{ all:['hours_paid_here', 'manage_payroll'], server:'payroll.earnings.refresh, payroll.offCycle.record (kind hourly)' },
    'timesheets.mine':{ all:['time_clock_feature', 'time_clock'], server:'payroll.timesheets.me (Today time clock option)' },
    'reports.generate':{ all:['payroll_app', 'manage_payroll'], server:'payroll.artifact.generate' },
    'mine.projected':{ all:['self_service', 'own_projection'], server:'payroll.projectedEarnings.me (payroll.view_own_projected_earnings)' }
  });
  function allows(id, context){
    const entry = ACTIONS[id];
    if (!entry) { (window.FirstMatePayroll.undeclared = window.FirstMatePayroll.undeclared || []).push(id); return false; }
    const holds = (key) => CAPABILITIES[key] ? CAPABILITIES[key](context) === true : false;
    return (entry.all || []).every(holds) && (!entry.any || entry.any.some(holds));
  }
  const orgOf = (context) => clean(context?.orgId || window.__APP?.userOrgId || window.__APP?.orgId);
  const meOf = () => clean(window.__APP?.userId || window.Portal?.currentUser?.id || window.__APP?.user?.id);

  const VIEWS = [
    ['upcoming', 'Pay runs', 'view.runs', 'What is due, when each pay run pays, who is in it and how much.'],
    ['review', 'Review', 'view.review', 'Everything that needs a person before people are paid.'],
    ['timesheets', 'Timesheets', 'view.timesheets', 'Clocked hours: correct, approve or reject them.'],
    ['payees', 'Earnings', 'view.payees', 'What each person is owed and projected to earn, and why.'],
    ['history', 'History', 'view.history', 'Pay runs already run or paid.'],
    ['exports', 'Reports', 'view.reports', 'Reports for a date range, and files prepared before.'],
    ['approvals', 'Approvals', 'view.approvals', 'Pay runs waiting for your approval.'],
    ['mine', 'My pay', 'view.mine', 'What you have earned, been paid and can expect.'],
    ['settings', 'Settings', 'view.settings', 'Pay schedules, when people are paid, pay plans and pay rules.']
  ];
  const viewNeeds = Object.fromEntries(VIEWS.map(([id, , needs]) => [id, needs]));
  /*
   * The Payroll tab's own tabs. Every view above is still its own widget (dashboards, agents), but the tab shows five
   * places: Pay runs holds upcoming runs, what to look at before paying (Review), runs waiting for your approval
   * (Approvals), each person's earnings (Earnings) and past runs (History). A route naming one of those opens Pay runs
   * at it.
   */
  const TABS = [
    ['upcoming', 'Pay runs', 'Upcoming and past pay runs, what to look at before paying and what each person earns.'],
    ['timesheets', 'Timesheets', 'Clocked hours: correct, approve or reject them.'],
    ['exports', 'Reports', 'Reports for a date range, and files prepared before.'],
    ['mine', 'My pay', 'What you have earned, been paid and can expect.'],
    ['settings', 'Settings', 'Pay schedules, when people are paid, pay plans and pay rules.']
  ];
  const RUN_SECTIONS = ['upcoming', 'payees', 'history', 'review', 'approvals'];
  const tabOf = (view) => RUN_SECTIONS.includes(clean(view)) ? 'upcoming' : clean(view);
  const tabAllowed = (id, context) => id === 'upcoming' ? allows('view.runs', context) || allows('view.approvals', context) : allows(viewNeeds[id], context);

  // ---- Styles ----------------------------------------------------------------------------------------------

  function injectCss(){
    if (document.getElementById('fmp_css')) return;
    const style = document.createElement('style');
    style.id = 'fmp_css';
    style.textContent = `
      .fmp{min-height:100%;background:var(--bg,#f5f6f8);container-type:inline-size}
      .fmp-wrap{display:grid;gap:16px;max-width:1240px;margin:0 auto;min-width:0;padding:18px 22px 40px}
      .pp-modal-panel{container-type:inline-size}
      .fmp-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
      .fmp-bar-fill{flex:1}
      .fmp-bar .pp-select{min-width:150px}
      .fmp-bar .pp-input{height:34px}
      .fmp-date{display:inline-flex;align-items:center;gap:6px;color:var(--pp-muted);font-size:12px;font-weight:600}
      .fmp-date input{width:142px}
      .fmp-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}
      .fmp-stat{display:grid;gap:3px;min-width:0;padding:13px 14px;border:1px solid var(--pp-line);border-radius:12px;background:var(--pp-panel)}
      .fmp-stat>span{color:var(--pp-muted);font-size:12px;font-weight:600}
      .fmp-stat>b{font-size:20px;font-weight:700;line-height:1.2;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmp-stat>small{color:var(--pp-muted);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmp-stat.warn>b{color:var(--pp-warn)}
      button.fmp-stat{text-align:left;font:inherit;color:inherit;cursor:pointer}
      button.fmp-stat:hover{border-color:var(--pp-accent)}
      .fmp-card{min-width:0;border:1px solid var(--pp-line);border-radius:12px;background:var(--pp-panel);overflow:hidden}
      .fmp-card>header{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-height:48px;padding:8px 10px 8px 16px;border-bottom:1px solid var(--pp-line-soft)}
      .fmp-card>header h2{margin:0;font-size:14px;font-weight:700;color:var(--pp-text)}
      .fmp-card>header .fmp-count{color:var(--pp-muted);font-size:12.5px;font-weight:600;font-variant-numeric:tabular-nums}
      .fmp-card>header .fmp-card-actions{display:flex;align-items:center;gap:6px;margin-left:auto;flex-wrap:wrap}
      .fmp-card>header .pp-btn{height:30px}
      .fmp-empty{padding:18px 16px;color:var(--pp-muted);font-size:12.5px}
      .fmp-note{padding:10px 16px;color:var(--pp-muted);font-size:12px;border-top:1px solid var(--pp-line-soft)}
      .fmp-table{width:100%;border-collapse:collapse;font-size:12.5px}
      .fmp-table th{padding:8px 12px;border-bottom:1px solid var(--pp-line);color:var(--pp-muted);font-size:11.5px;font-weight:650;text-align:left;white-space:nowrap;background:var(--pp-soft)}
      .fmp-table td{padding:9px 12px;border-bottom:1px solid var(--pp-line-soft);vertical-align:middle;color:var(--pp-strong)}
      .fmp-table tbody tr:last-child td{border-bottom:0}
      .fmp-table th:first-child,.fmp-table td:first-child{padding-left:16px}
      .fmp-table th:last-child,.fmp-table td:last-child{padding-right:14px}
      .fmp-table .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
      .fmp-table .neg{color:var(--pp-danger)}
      .fmp-table .act{text-align:right;white-space:nowrap;width:1%}
      .fmp-table .act .pp-btn{height:28px;padding:0 10px;font-size:12px}
      .fmp-table tr[data-open]{cursor:pointer}
      .fmp-table tr[data-open]:hover td{background:var(--pp-soft)}
      .fmp-table tr.fmp-sub td{background:var(--pp-soft);font-weight:700;color:var(--pp-text)}
      .fmp-table tr.fmp-section td{padding-top:12px;color:var(--pp-muted);font-size:11.5px;font-weight:700;background:var(--pp-panel)}
      .fmp-name{display:grid;gap:1px;min-width:0}
      .fmp-name>strong{font-weight:650;color:var(--pp-text);overflow:hidden;text-overflow:ellipsis}
      .fmp-name>small{color:var(--pp-muted);font-size:11.5px}
      .fmp-link{padding:0;border:0;background:none;color:var(--pp-text);font:inherit;font-weight:650;cursor:pointer;text-align:left;text-decoration:underline;text-decoration-color:var(--pp-line);text-underline-offset:3px}
      .fmp-link:hover{color:var(--pp-accent);text-decoration-color:currentColor}
      .fmp-steps{display:grid;gap:10px;padding:12px 14px;margin-bottom:14px;border:1px solid var(--pp-line);border-radius:12px;background:var(--pp-soft)}
      .fmp-steps>p{margin:0;color:var(--pp-strong);font-size:12.5px;line-height:1.45}
      .fmp-steps-actions{display:flex;flex-wrap:wrap;gap:8px}
      .fmp-files{display:grid;gap:8px}
      .fmp-file{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--pp-line);border-radius:10px;background:var(--pp-panel)}
      .fmp-file>i{color:var(--pp-faint)}
      .fmp-file>div{flex:1;min-width:0;display:grid;gap:2px}
      .fmp-file strong{font-size:12.5px}
      .fmp-file small{color:var(--pp-muted);font-size:11.5px}
      .fmp-file .pp-btn{height:30px}
      .fmp-modal-section{display:grid;gap:8px;margin-bottom:18px}
      .fmp-modal-section>h3{display:flex;align-items:center;gap:4px;margin:0;font-size:13px;font-weight:700}
      .fmp-modal-section .fmp-table{border:1px solid var(--pp-line);border-radius:10px;overflow:hidden;border-collapse:separate;border-spacing:0}
      .fmp-reason{color:var(--pp-danger);font-size:12px}
      .fmp-muted{color:var(--pp-muted)}
      .fmp-week{display:inline-flex;align-items:center;gap:2px}
      .fmp-steps.fmp-steps-inset{margin:12px 14px;align-items:center}
      .fmp-week .pp-btn{height:34px;padding:0 10px}
      .fmp-week .fmp-week-label{min-width:150px;font-weight:650;font-variant-numeric:tabular-nums}
      .fmp-ext-view{min-height:320px}.fmp-warn-text{color:var(--pp-warn);font-weight:650}
      .fmp-sub-line{display:block;color:var(--pp-muted);font-size:11px;font-weight:500}
      .fmp-table tr.fmp-selected td{background:var(--pp-soft);box-shadow:inset 0 -1px 0 var(--pp-line)}
      .fmp-table tr.fmp-selected td:first-child{box-shadow:inset 3px 0 0 var(--pp-accent)}
      .fmp-state{padding:48px 16px;text-align:center;color:var(--pp-muted)}
      .fmp-group{display:grid;gap:10px;min-width:0}
      .fmp-group-title{display:flex;align-items:center;gap:8px;margin:4px 0 0;font-size:13px;font-weight:700;color:var(--pp-text)}
      .fmp-group-title .fmp-count{display:inline-grid;place-items:center;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:var(--pp-warn-soft,#fef0c7);color:var(--pp-warn,#b54708);font-size:11.5px;font-weight:700}
      .fmp-sections .pp-seg{max-width:100%;overflow-x:auto}
      .fmp-sections .pp-seg button{white-space:nowrap}
      .fmp-state>strong{display:block;margin-bottom:6px;color:var(--pp-strong);font-size:14px}
      .fmp-busy{opacity:.6;pointer-events:none}
      .fmp a.pp-btn,.pp-modal a.pp-btn{text-decoration:none}
      .fmp-titled{display:inline-flex;align-items:center;gap:2px}
      .fmp-settings{min-width:0}
      .fmp-file .fmp-file-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end}
      .fmp-files-foot{display:flex;justify-content:flex-start;margin-top:4px}
      .fmp-bill{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
      .fmp-tpl{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;min-width:0}
      .fmp-tpl>*{min-width:0}
      .fmp-tpl .fmp-modal-section{grid-template-columns:minmax(0,1fr)}
      .fmp-tpl .fmp-modal-section>*{min-width:0}
      .fmp-tpl-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .fmp-tpl-top>.fmp-bar-fill{flex:1}
      .fmp-tpl-top>strong{font-size:14px}
      .fmp-tpl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px 12px}
      .fmp-tpl-grid .pp-field.wide{grid-column:1/-1}
      .fmp-cols{display:grid;gap:6px;margin:0;padding:0;list-style:none}
      .fmp-col{display:grid;grid-template-columns:22px minmax(120px,1fr) minmax(150px,1.2fr) minmax(110px,.8fr) auto;align-items:center;gap:6px;padding:6px 8px;border:1px solid var(--pp-line);border-radius:10px;background:var(--pp-panel)}
      .fmp-col>.fmp-col-n{color:var(--pp-faint);font-size:11.5px;font-weight:700;text-align:center;font-variant-numeric:tabular-nums}
      .fmp-col .pp-input{height:30px;font-size:12.5px}
      .fmp-col .pp-select{min-width:0}
      .fmp-col-extra{display:flex;gap:6px;min-width:0}
      .fmp-col-extra>*{flex:1 1 auto;min-width:0}
      .fmp-col-extra>.pp-select{display:flex}
      .fmp-col-extra>.pp-select>select{width:100%}
      .fmp-col-btns{display:flex;gap:2px}
      .fmp-preview{overflow:auto;max-height:280px;border:1px solid var(--pp-line);border-radius:10px;background:var(--pp-panel)}
      .fmp-preview table{border-collapse:collapse;font-size:12px;min-width:100%}
      .fmp-preview th,.fmp-preview td{padding:6px 10px;border-bottom:1px solid var(--pp-line-soft);text-align:left;white-space:nowrap;font-variant-numeric:tabular-nums}
      .fmp-preview th{position:sticky;top:0;background:var(--pp-soft);color:var(--pp-muted);font-size:11.5px;font-weight:650}
      .fmp-preview-note{color:var(--pp-muted);font-size:12px}
      @container (max-width:640px){
        .fmp-col{grid-template-columns:22px minmax(0,1fr) auto;grid-template-areas:"n header btns" "n source source" "n extra extra"}
        .fmp-col>.fmp-col-n{grid-area:n;align-self:start;padding-top:8px}
        .fmp-col>[data-col-header]{grid-area:header}
        .fmp-col>.pp-select{grid-area:source}
        .fmp-col>.fmp-col-extra{grid-area:extra}
        .fmp-col>.fmp-col-btns{grid-area:btns}
        .fmp-tpl-grid{grid-template-columns:minmax(0,1fr)}
        .fmp-file{flex-wrap:wrap}
        .fmp-file .fmp-file-actions{width:100%;justify-content:flex-start}
      }
      @container (max-width:640px){
        .fmp-wrap{padding:12px 12px 32px}
        .fmp-bar .pp-seg{max-width:100%;overflow-x:auto;scrollbar-width:none}
        .fmp-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
        .fmp-stat>b{font-size:17px}
        .fmp-bar .pp-select,.fmp-bar .pp-search{flex:1 1 140px;min-width:0}
        .fmp-date input{width:128px}
        .fmp-card>header .fmp-card-actions{width:100%;margin-left:0}
        .fmp-card>header .fmp-card-actions .pp-btn{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
        .fmp-table .hide-sm{display:none}
        .fmp-table.stack thead{display:none}
        .fmp-table.stack,.fmp-table.stack tbody{display:block;width:100%}
        .fmp-table.stack tr{display:flex;flex-wrap:wrap;align-items:flex-end;gap:6px 16px;padding:10px 14px;border-bottom:1px solid var(--pp-line-soft)}
        .fmp-table.stack tbody tr:last-child{border-bottom:0}
        .fmp-table.stack td{display:block;flex:1 1 26%;min-width:0;padding:0!important;border:0;text-align:left;background:none!important}
        .fmp-table.stack td.num{text-align:left;white-space:normal}
        .fmp-table.stack td[data-label]:not(.lead)::before{content:attr(data-label);display:block;margin-bottom:1px;color:var(--pp-faint);font-size:10.5px;font-weight:600}
        .fmp-table.stack td.lead{flex-basis:100%}
        .fmp-table.stack td.act{flex-basis:100%;text-align:left}
        .fmp-table.stack td.act:empty{display:none}
        .fmp-table.stack td.hide-sm{display:none}
        .fmp-table.stack tr.fmp-section{display:block;padding:10px 14px 2px;border:0}
        .fmp-table.stack tr.fmp-section td{min-width:0}
      }
    `;
    document.head.appendChild(style);
  }

  // ---- Small pieces ----------------------------------------------------------------------------------------

  function card({ id, title, tooltip, count, actions = '', body }){
    return `<section class="fmp-card" data-section="${esc(id)}"><header><h2${tip(tooltip)}>${esc(title)}</h2>${tooltip ? info(tooltip) : ''}${count === undefined || count === null ? '' : `<span class="fmp-count">${esc(count)}</span>`}<div class="fmp-card-actions">${actions}</div></header>${body}</section>`;
  }
  function table(columns, rows, options = {}){
    if (!rows.length) return `<div class="fmp-empty">${esc(options.empty || t('nothing_here', 'Nothing here.'))}</div>`;
    const head = columns.map((column) => `<th class="${esc(column.cls || '')}"${tip(column.tooltip)}>${esc(column.label)}</th>`).join('');
    // Wide tables become labeled blocks on a phone; two or three columns stay a table.
    return `<table class="fmp-table${columns.filter((column) => !String(column.cls || '').includes('hide-sm')).length > 3 ? ' stack' : ''}"${options.label ? ` aria-label="${esc(options.label)}"` : ''}><thead><tr>${head}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
  }
  const td = (html, label = '', cls = '') => `<td class="${esc(cls)}"${label ? ` data-label="${esc(label)}"` : ''}>${html}</td>`;
  const stat = ({ label, value, sub = '', tooltip = '', tone = '', open = '' }) => open
    ? `<button type="button" class="fmp-stat ${esc(tone)}" data-go="${esc(open)}"${tip(tooltip)}><span>${esc(label)}</span><b>${esc(value)}</b><small>${esc(sub)}</small></button>`
    : `<div class="fmp-stat ${esc(tone)}"${tip(tooltip)}><span>${esc(label)}</span><b>${esc(value)}</b><small>${esc(sub)}</small></div>`;
  function button(id, context, { label, icon = '', tone = '', attrs = '', tooltip = '' }){
    if (!allows(id, context)) return '';
    return `<button type="button" class="pp-btn ${esc(tone)}" ${attrs}${tip(tooltip)}>${icon ? `<i class="fas ${esc(icon)}" aria-hidden="true"></i>` : ''}${esc(label)}</button>`;
  }
  function nameCell(primary, secondary = ''){
    return `<span class="fmp-name"><strong>${esc(primary)}</strong>${secondary ? `<small>${esc(secondary)}</small>` : ''}</span>`;
  }
  const payeeName = (payee) => clean(payee?.name) || clean(payee?.id) || t('someone', 'Someone');
  const paidAs = (payee) => clean(payee?.type) === 'organization_connection' ? t('company', 'Company') : clean(payee?.worker_type || 'employee') === 'employee' ? t('employee', 'Employee') : t('contractor', 'Contractor');
  /*
   * Which part of a pay run someone is in (payroll/payables.ts): employees and contractors are paid with payroll; bills
   * are payees paid through payables (outside companies, contractors on net-day terms). The server says which, on the
   * upcoming preview (`paid_through`) and on each drafted item (`metadata.paid_through`); anything else is payroll.
   */
  const paidThroughOf = (item) => clean(item?.paid_through || obj(item?.metadata).paid_through) || 'payroll';
  const sectionOf = (item) => paidThroughOf(item) === 'payables' ? 'bills' : clean(obj(item?.payee).worker_type || 'employee') === 'employee' ? 'employees' : 'contractors';
  const dueOf = (item) => clean(item?.due_date || obj(item?.metadata).due_date);
  const termsOf = (item) => obj(item?.payment_terms || obj(item?.metadata).payment_terms);
  const termsLabel = (terms) => clean(obj(terms).basis) === 'net_days' ? t('net_days', 'Net {days}', { days:num(obj(terms).net_days) }) : t('on_pay_date', 'Due on the pay date');
  const SECTIONS = [['employees', 'Employees', ''], ['contractors', 'Contractors', 'Contractors paid with payroll.'], ['bills', 'Bills', 'Paid through payables: outside companies, and contractors on net-day terms. Each becomes a bill when the pay run is entered, due on their payment terms, and shows paid here once its bill is paid.']];
  function download(url){
    const link = document.createElement('a');
    link.href = url; link.download = ''; link.rel = 'noopener';
    document.body.appendChild(link); link.click(); link.remove();
  }

  // What a pay run pays one person, from either the upcoming preview or a drafted run.
  function lineOf(item, preview){
    const source = preview ? obj(item.accrued) : item;
    const totals = obj(source.subgroup_totals);
    const reimbursement = num(totals.reimbursement);
    const offCycle = Math.abs(num(totals.off_cycle));
    const clawback = Math.abs(num(totals.clawback));
    const kinds = Object.entries(totals).filter(([key, value]) => !['reimbursement', 'off_cycle', 'clawback'].includes(key) && num(value) > 0);
    return {
      payee:obj(item.payee), kinds, reimbursement, offCycle, clawback,
      earned:kinds.reduce((sum, [, value]) => sum + num(value), 0),
      net:num(source.net_cents), projected:preview ? num(obj(item.projected).net_cents) : 0,
      status:preview ? '' : clean(item.status), item:preview ? null : item,
      section:sectionOf(item), due:dueOf(item), terms:termsOf(item)
    };
  }
  function runStatus(occurrence, batch){
    if (!batch) return { key:'none', label:t('not_drafted', 'Not drafted'), tone:'neutral' };
    const approval = clean(obj(batch.approval).status);
    const status = clean(batch.status);
    if (status === 'void') return { key:'void', label:t('voided', 'Voided'), tone:'muted' };
    if (status === 'paid') return { key:'paid', label:t('paid', 'Paid'), tone:'ok' };
    // Everyone paid with payroll is paid; bills wait for payables.
    const items = arr(batch.items);
    if (['run', 'partial'].includes(status) && items.some((item) => sectionOf(item) === 'bills' && clean(item.status) !== 'paid') && items.every((item) => sectionOf(item) === 'bills' || clean(item.status) === 'paid')) return { key:'bills', label:t('bills_open', 'Bills open'), tone:'role' };
    if (status === 'run') return { key:'run', label:t('entered', 'Entered, not paid'), tone:'role' };
    if (status === 'partial') return { key:'partial', label:t('partly_paid', 'Partly paid'), tone:'role' };
    if (approval === 'pending') return { key:'pending', label:t('waiting_approval', 'Waiting for approval'), tone:'warn' };
    if (approval === 'rejected') return { key:'rejected', label:t('rejected', 'Rejected'), tone:'danger' };
    if (approval === 'approved' || approval === 'finalized') return { key:'approved', label:t('approved', 'Approved'), tone:'ok' };
    return { key:'draft', label:t('draft', 'Draft'), tone:'neutral' };
  }

  // ---- The app ---------------------------------------------------------------------------------------------

  function createApp(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return { destroy(){} };
    injectCss();
    const today = dayKey();
    const routed = () => window.AppChrome?.resolve?.('payroll', window.Portal?.navigation?.read?.().payrollView, context) || 'upcoming';
    const state = {
      orgId:orgOf(context),
      view:clean(context.params?.standalone) || routed(),
      data:{}, errors:{}, loading:false, busy:false, destroyed:false, token:0,
      branch:clean(context.params?.branch_ids),
      structure:null, vocabulary:null, rules:null, directory:null, settings:null,
      ts:{ ...twoWeeks(today), ...(clean(context.params?.from) ? { from:clean(context.params.from) } : {}), ...(clean(context.params?.through) ? { through:clean(context.params.through) } : {}), status:'pending', search:'', person:'', view:'shifts', viewParams:{} },
      reports:{ from:addDays(today, -30), through:today },
      payeeSearch:'', projected:null,
      // A widget may ask for its own dates; the tab looks two months ahead.
      range:{ from:clean(context.params?.from) || today, through:clean(context.params?.through) || addDays(today, 62) }
    };
    const can = (id) => allows(id, context);
    // Inside the Payroll tab (not a widget on a dashboard): Pay runs' sections and what needs a person are drawn here.
    const workspace = context.payrollWorkspace === true;
    let focusSection = clean(context.payrollFocus);
    const branchArgs = () => (state.branch ? { branch_ids:state.branch } : {});
    let settingsHandle = null;
    // A Timesheets view another library added (FirstMatePayrollTimesheets.extend): its host is kept across redraws.
    let extView = { id:'', host:null, handle:null };
    function dropExtensionView(){ try { extView.handle?.destroy?.(); } catch (_) {} extView = { id:'', host:null, handle:null }; }
    function placeExtensionView(){
      const slot = root.querySelector('[data-ts-ext-view]');
      const view = slot ? availableViews(can('timesheets.all')).find((known) => known.id === state.ts.view) : null;
      if (!view) { if (extView.id) dropExtensionView(); return; }
      const scoped = shiftsInScope();
      const data = { orgId:state.orgId, from:state.ts.from, through:state.ts.through, person:state.ts.person, params:{ ...obj(state.ts.viewParams) }, shifts:state.ts.person ? scoped.filter((shift) => clean(shift.user_id || shift.user?.id) === state.ts.person) : scoped };
      if (extView.id === view.id && extView.host) { slot.replaceWith(extView.host); try { extView.handle?.update?.(data); } catch (_) {} return; }
      dropExtensionView();
      const host = document.createElement('div');
      host.className = 'fmp-ext-view';
      slot.replaceWith(host);
      extView = { id:view.id, host, handle:null };
      try { extView.handle = view.mount(host, data) || null; } catch (_) { host.innerHTML = `<div class="fmp-state">${esc(t('ts_view_failed', 'This view could not be shown.'))}</div>`; }
    }

    /*
     * Clock-out claims (apps/payroll/time-claims.js, its own file): drawn at the top of Timesheets' Needs approval for
     * whoever manages everyone's shifts, through one call, `FirstMatePayrollTimeClaims.mount(host, data)` returning
     * { update(data), destroy() }, with data { orgId, from, through, branchIds, refresh() }. Nothing is drawn until that
     * file is loaded; once it is, FirstMatePayrollTimesheets.refresh() draws it. Its host is kept across redraws.
     */
    let claims = { host:null, handle:null };
    function dropClaims(){ try { claims.handle?.destroy?.(); } catch (_) {} claims.host?.remove?.(); claims = { host:null, handle:null }; }
    function placeClaims(){
      const slot = root.querySelector('[data-ts-claims-slot]');
      const module = window.FirstMatePayrollTimeClaims;
      if (!slot || typeof module?.mount !== 'function') { slot?.remove(); if (claims.host) dropClaims(); return; }
      const data = { orgId:state.orgId, from:state.ts.from, through:state.ts.through, branchIds:state.branch, refresh:() => load({ silent:true }) };
      if (claims.host) { slot.replaceWith(claims.host); try { claims.handle?.update?.(data); } catch (_) {} return; }
      const host = document.createElement('div');
      host.className = 'fmp-ts-claims';
      slot.replaceWith(host);
      claims.host = host;
      try { claims.handle = module.mount(host, data) || null; } catch (_) { dropClaims(); }
    }

    function rerenderModal(){ openModal?.refresh?.(); }
    let openModal = null;

    // -- Loading --
    async function guarded(read){ try { return { value:await read() }; } catch (error) { return { error:clean(error?.message) || t('unavailable', 'This could not be loaded.') }; } }
    async function loadShared(){
      if (state.structure === null && window.PlatformAPI?.publication?.read) {
        const result = await window.PlatformAPI.publication.read(state.orgId, { provider:'organization-branches', export:'structure', target:{ scope:'organization', organizationId:state.orgId } }).catch(() => null);
        state.structure = result?.status === 'ready' ? obj(result.value) : {};
      }
      if (can('view.runs') && state.settings === null) state.settings = await Promise.resolve(window.PayrollAPI?.published?.read?.(state.orgId, 'configuration')).then((value) => obj(value?.settings)).catch(() => ({})) || {};
      if (can('view.runs') && state.vocabulary === null) state.vocabulary = await Promise.resolve(window.PayrollAPI?.pay?.vocabulary?.(state.orgId)).catch(() => ({})) || {};
    }
    async function load(options = {}){
      if (state.destroyed || !state.orgId || state.view === 'settings' || state.view === 'mine') return;
      if (!window.PayrollAPI) { state.loading = false; state.unavailable = true; render(); return; }
      const token = ++state.token;
      if (!options.silent) { state.loading = true; render(); }
      await loadShared();
      const view = state.view, api = window.PayrollAPI;
      const tasks = {};
      // Bills (payees paid through payables) and the export templates are shown with the pay runs they belong to.
      if ((view === 'upcoming' || view === 'history') && can('bills.view')) tasks.bills = () => api.published.read(state.orgId, 'bills', { status:'all', ...branchArgs() });
      if ((view === 'upcoming' || view === 'history') && can('runs.export')) tasks.templates = () => api.published.read(state.orgId, 'export_templates');
      if (view === 'upcoming' && workspace) {
        if (can('view.approvals')) tasks.approvals = () => api.approvals.mine(state.orgId);
        if (can('view.review')) { tasks.finalized = () => api.finalizedWork(state.orgId, branchArgs()); tasks.reimbursements = () => api.ledger.list(state.orgId, { kind:'reimbursement', state:'accrued', open_only:true, limit:500, ...branchArgs() }); tasks.rules = () => api.pay.rules(state.orgId); }
        // Shifts waiting for approval in Timesheets' own dates, so the count here is the one Timesheets opens on.
        if (can('timesheets.all') && api.timesheets?.list) tasks.timesheets = () => api.timesheets.list(state.orgId, { ...twoWeeks(today), limit:1000, ...branchArgs() });
      }
      if (view === 'upcoming' || view === 'payees') {
        tasks.dashboard = () => api.dashboard(state.orgId, { from:state.range.from, through:state.range.through, include_projected:true, history_limit:1, ...branchArgs() });
        if (view === 'upcoming' && can('view.review')) { tasks.review = () => api.pay.review(state.orgId); tasks.unresolved = () => api.pay.unresolved(state.orgId); tasks.offCycle = () => api.offCycle.list(state.orgId, branchArgs()); }
      }
      if (view === 'review') {
        tasks.review = () => api.pay.review(state.orgId);
        tasks.unresolved = () => api.pay.unresolved(state.orgId);
        tasks.offCycle = () => api.offCycle.list(state.orgId, branchArgs());
        tasks.finalized = () => api.finalizedWork(state.orgId, branchArgs());
        tasks.reimbursements = () => api.ledger.list(state.orgId, { kind:'reimbursement', state:'accrued', open_only:true, limit:500, ...branchArgs() });
        tasks.rules = () => api.pay.rules(state.orgId);
      }
      if (view === 'timesheets') {
        tasks.timesheets = can('timesheets.all')
          ? async () => {
            const result = await api.timesheets.list(state.orgId, { from:state.ts.from, through:state.ts.through, limit:1000, ...branchArgs() });
            if (!can('timesheets.pay')) return result;
            // Pay is read for the people in these dates once their shifts are known; a failure leaves the hours shown.
            const userIds = [...new Set(arr(result?.timesheets).map((shift) => clean(shift.user_id || shift.user?.id)).filter(Boolean))];
            if (!userIds.length) return result;
            if (!options.payFresh && !payRefreshed.has(payKey(userIds))) await refreshPay(userIds);
            // Where Timesheets pays hours itself it also says how often (the organization's pay schedule for hours).
            const payConfig = can('timesheets.mark_paid') ? await api.published.read(state.orgId, 'configuration').catch(() => null) : null;
            try { return { ...result, payConfig, pay:await api.timesheets.pay(state.orgId, { from:state.ts.from, through:state.ts.through, userIds, ...branchArgs() }) }; }
            catch (error) { return { ...result, payConfig, payError:clean(error?.message) || t('ts_pay_unavailable', 'Pay for these hours could not be read.') }; }
          }
          : () => api.timesheets.mine(state.orgId, { from:state.ts.from, through:state.ts.through });
      }
      if (view === 'history') { tasks.batches = () => api.batches.list(state.orgId, { limit:100, ...branchArgs() }).then((result) => arr(result?.batches)); tasks.schedules = () => api.schedules.list(state.orgId, { includeArchived:true }).then((result) => result.schedules); tasks.offCycle = () => api.offCycle.list(state.orgId, branchArgs()); }
      if (view === 'exports') { tasks.catalog = () => api.artifacts.catalog(state.orgId).then((result) => arr(result?.exports)); tasks.artifacts = () => api.artifacts.list(state.orgId, { limit:100 }).then((result) => arr(result?.artifacts)); }
      // Reports for dates are export templates too (earning or reimbursement rows): the built-in ones and the company's own.
      if (view === 'exports' && can('runs.export')) tasks.templates = () => api.published.read(state.orgId, 'export_templates');
      if (view === 'approvals') tasks.approvals = () => api.approvals.mine(state.orgId);
      const entries = Object.entries(tasks);
      const results = await Promise.all(entries.map(([, read]) => guarded(read)));
      if (token !== state.token || state.destroyed) return;
      entries.forEach(([key], index) => { state.data[key] = results[index].value; state.errors[key] = results[index].error || ''; });
      if (tasks.approvals && !state.errors.approvals) { approvalsSeen.set(state.orgId, num(state.data.approvals?.count)); }
      state.loading = false;
      render();
      rerenderModal();
    }
    /*
     * Earnings are worked out when someone asks (pay-rules.md, "When a refresh happens"): opening Timesheets with pay
     * shown asks once for the people in its dates, and approving, fixing or rejecting their shifts asks again for them.
     */
    const payRefreshed = new Set();
    const payKey = (userIds) => [...userIds].sort().join(',');
    async function refreshPay(userIds){
      if (!can('timesheets.refresh_pay') || !userIds.length) return null;
      payRefreshed.add(payKey(userIds));
      return window.PayrollAPI.pay.refreshEarnings(state.orgId, userIds.slice(0, 100).map((id) => ({ type:'organization_user', id }))).catch(() => null);
    }
    async function perform(label, work, success = ''){
      if (state.busy) return null;
      state.busy = true;
      root.classList.add('fmp-busy');
      try {
        const result = await work();
        if (success) toast(success, label);
        return result ?? true;
      } catch (error) {
        toast(t('not_done', 'That did not work'), clean(error?.message) || label, false);
        return null;
      } finally {
        state.busy = false;
        root.classList.remove('fmp-busy');
        await load({ silent:true });
      }
    }

    // -- Shared toolbar pieces --
    /* The organization's words for a branch and a region (terminology keys branches.*). */
    function branchWords(){
      const word = (key, fallback) => clean(window.Portal?.terminology?.get?.(`branches.${key}`, fallback) || window.PlatformTerminology?.get?.(`branches.${key}`, fallback)) || fallback;
      const lower = (value) => value.charAt(0).toLowerCase() + value.slice(1);
      const Branch = word('branch', 'Branch'), Branches = word('branches', 'Branches'), Region = word('region', 'Region'), Main = word('main_branch', 'Main branch');
      return { Branch, Main, branch:lower(Branch), branches:lower(Branches), region:lower(Region) };
    }
    function branchControl(){
      const structure = obj(state.structure);
      if (structure.multiple !== true) return '';
      const access = obj(structure.access);
      const words = branchWords();
      const names = new Map(arr(structure.branches).map((branch) => [clean(branch.id), clean(branch.name) || words.Main]));
      const options = [{ value:'', label:access.restricted ? t('my_branches', 'My {branches}', { branches:words.branches }) : t('all_branches', 'All {branches}', { branches:words.branches }) }, { value:'mine', label:t('my_branch', 'My {branch}', { branch:words.branch }) }];
      if (arr(structure.my_region_ids).length && access.see !== 'own') options.push({ value:'region', label:t('my_region', 'My {region}', { region:words.region }) });
      arr(access.visible_branch_ids).forEach((id) => options.push({ value:id, label:names.get(clean(id)) || id }));
      return kit().select({ name:'branch', value:state.branch, options, label:words.Branch, attrs:'data-branch' });
    }
    const hiddenNote = (count) => count ? `<div class="fmp-note">${esc(t('hidden_people', '{count} people of other {branches} are not shown.', { count, branches:branchWords().branches }))}</div>` : '';

    // -- Pay runs --
    function occurrenceRows(){
      const list = arr(state.data.dashboard?.upcoming);
      return list.filter((occurrence) => occurrence.batch || arr(occurrence.employees).length || arr(occurrence.subcontractors).length);
    }
    function upcomingView(between = ''){
      const dashboard = obj(state.data.dashboard);
      const runs = occurrenceRows();
      const currency = clean(dashboard.schedules?.[0]?.currency || 'USD');
      const next = runs.find((occurrence) => runStatus(occurrence, occurrence.batch).key !== 'paid');
      const due30 = runs.filter((occurrence) => clean(occurrence.pay_date) <= addDays(state.range.from, 30)).reduce((sum, occurrence) => sum + num(occurrence.accrued_total_cents), 0);
      const projected = runs.reduce((sum, occurrence) => sum + num(occurrence.projected_additional_cents), 0);
      const review = obj(state.data.review);
      const attention = arr(review.held).length + arr(review.off_cycle).length + arr(state.data.unresolved).length;
      const offWaiting = arr(state.data.offCycle).filter((row) => num(row.waiting_cents) > 0);
      const stats = `<div class="fmp-stats">
        ${stat({ label:t('next_pay_date', 'Next pay date'), value:next ? dateLabel(next.pay_date, { weekday:true }) : t('none', 'None'), sub:next ? `${clean(next.schedule?.name)} \u00b7 ${money(next.accrued_total_cents, currency)}` : t('nothing_due', 'Nothing is due'), tooltip:t('next_pay_date_tip', 'The next pay run that is not paid yet, and what it pays from earnings so far.') })}
        ${stat({ label:t('due_30', 'Due in the next 30 days'), value:money(due30, currency), sub:t('earned_so_far', 'From earnings so far'), tooltip:t('due_30_tip', 'What the pay runs in the next 30 days pay from what has been earned so far, after anything already paid outside a pay run and any clawbacks.') })}
        ${stat({ label:t('projected_more', 'Projected on top'), value:money(projected, currency), sub:t('not_earned_yet', 'Not earned yet'), tooltip:t('projected_more_tip', 'Forecast earnings posted to the ledger that are not earned yet. They are not paid until they are.') })}
        ${can('view.review') && !workspace ? stat({ label:t('needs_review', 'Needs review'), value:String(attention), sub:attention ? t('before_paying', 'Look at these before paying') : t('all_clear', 'All clear'), tone:attention ? 'warn' : '', open:'review', tooltip:t('needs_review_tip', 'Earnings that could not be worked out, corrections held for review and back pay asked to be paid off-cycle.') }) : ''}
      </div>`;
      const rows = runs.map((occurrence) => {
        const status = runStatus(occurrence, occurrence.batch);
        const batch = occurrence.batch;
        const lines = runLines({ occurrence, batch });
        const people = lines.length;
        const part = (section) => lines.filter((line) => line.section === section).reduce((sum, line) => sum + line.net, 0);
        const employees = part('employees'), contractors = part('contractors'), bills = part('bills');
        const key = `${clean(occurrence.schedule?.id)}|${clean(occurrence.pay_date)}`;
        return `<tr data-open="run" data-run="${esc(key)}" tabindex="0">
          ${td(nameCell(dateLabel(occurrence.pay_date, { weekday:true }), clean(occurrence.schedule?.name)), t('pay_date', 'Pay date'), 'lead')}
          ${td(esc(`${dateLabel(occurrence.period_start)} \u2013 ${dateLabel(occurrence.period_end)}`), t('period', 'Period'), 'hide-sm')}
          ${td(esc(people), t('people', 'People'), 'num hide-sm')}
          ${td(esc(money(employees, currency)), t('employees', 'Employees'), 'num hide-sm')}
          ${td(esc(money(contractors, currency)), t('contractors', 'Contractors'), 'num hide-sm')}
          ${td(esc(money(bills, currency)), t('bills', 'Bills'), 'num hide-sm')}
          ${td(`<b>${esc(money(employees + contractors + bills, currency))}</b>`, t('to_pay', 'To pay'), 'num')}
          ${td(pill(status.label, status.tone), t('status', 'Status'))}
        </tr>`;
      });
      const quiet = arr(dashboard.upcoming).length - runs.length;
      const unscheduled = arr(dashboard.diagnostics).find((row) => row.code === 'unassigned_entries');
      const actions = [
        button('earnings.refresh', context, { label:t('refresh_earnings', 'Refresh earnings'), icon:'fa-rotate', attrs:'data-act="refresh-earnings"', tooltip:t('refresh_tip', 'Work out everyone\u2019s earnings from their pay rules now. Drafting a pay run does this too.') }),
        button('offcycle.record', context, { label:t('record_payment_short', 'Record a payment'), icon:'fa-hand-holding-dollar', attrs:'data-act="record-offcycle"', tooltip:t('record_payment_tip', 'You paid someone outside the normal pay run. Record it here and their next pay run takes it off, so nobody is paid twice.') })
      ].join('');
      return `${stats}${between}
        ${card({ id:'runs', title:t('upcoming_pay_runs', 'Upcoming pay runs'), tooltip:t('upcoming_tip', 'Each pay date of each pay schedule in the next two months that has someone to pay. Open one to see who is in it, approve it, copy it out to your payroll software and mark it paid.'), count:runs.length, actions,
          body:`${table([{ label:t('pay_date', 'Pay date') }, { label:t('period', 'Period'), cls:'hide-sm' }, { label:t('people', 'People'), cls:'num hide-sm' }, { label:t('employees', 'Employees'), cls:'num hide-sm' }, { label:t('contractors', 'Contractors'), cls:'num hide-sm', tooltip:t('contractors_col_tip', 'Contractors paid with payroll.') }, { label:t('bills', 'Bills'), cls:'num hide-sm', tooltip:t('bills_col_tip', 'Payees paid through payables, as bills due on their payment terms.') }, { label:t('to_pay', 'To pay'), cls:'num', tooltip:t('to_pay_tip', 'After payments already made outside a pay run and clawbacks.') }, { label:t('status', 'Status') }], rows, { empty:t('no_runs', 'No pay run in the next two months has anyone to pay.'), label:t('upcoming_pay_runs', 'Upcoming pay runs') })}
          ${quiet > 0 ? `<div class="fmp-note">${esc(t('quiet_dates', '{count} more pay dates have nothing to pay yet.', { count:quiet }))}</div>` : ''}
          ${unscheduled ? `<div class="fmp-note">${esc(t('unscheduled', '{count} earnings have no pay schedule and are in no pay run. Choose the company\u2019s pay schedule in Settings.', { count:num(unscheduled.count) }))}</div>` : ''}` })}
        ${billsCard()}
        ${offWaiting.length ? card({ id:'offcycle-waiting', title:t('paid_outside_waiting', 'Paid outside a pay run, still to take off'), tooltip:t('paid_outside_waiting_tip', 'Payments recorded as made outside a pay run that the next pay runs will take off what these people are paid.'), count:offWaiting.length,
          body:table([{ label:t('person', 'Person') }, { label:t('paid_on', 'Paid on') }, { label:t('still_to_take_off', 'Still to take off'), cls:'num' }], offWaiting.map((row) => `<tr>${td(nameCell(payeeName(row.payee), kindLabel(row.kind)), t('person', 'Person'), 'lead')}${td(esc(dateLabel(row.paid_on)), t('paid_on', 'Paid on'))}${td(esc(minus(row.waiting_cents, row.currency)), t('still_to_take_off', 'Still to take off'), 'num neg')}</tr>`)) }) : ''}`;
    }
    // Bills of pay runs not paid yet: who, from which pay run, when due and how much payables has paid.
    function billsCard(){
      if (!can('bills.view')) return '';
      const bills = arr(state.data.bills);
      const open = bills.filter((bill) => ['open', 'partially_paid'].includes(clean(bill.status)));
      const stuck = bills.filter((bill) => bill.needs_settlement === true);
      if (!open.length && !stuck.length) return '';
      const overdue = (bill) => clean(bill.due_date) && clean(bill.due_date) < today;
      const statusPill = (bill) => clean(bill.status) === 'partially_paid'
        ? pill(t('partly_paid', 'Partly paid'), 'warn', t('partly_paid_of', '{paid} of {amount} paid', { paid:money(bill.paid_cents, bill.currency), amount:money(bill.amount_cents, bill.currency) }))
        : overdue(bill) ? pill(t('overdue', 'Overdue'), 'danger') : pill(t('open', 'Open'), 'neutral');
      const amountCell = (bill) => num(bill.paid_cents) ? `${esc(money(bill.amount_cents, bill.currency))}<br><small class="fmp-muted">${esc(t('paid_so_far', '{paid} paid', { paid:money(bill.paid_cents, bill.currency) }))}</small>` : esc(money(bill.amount_cents, bill.currency));
      const actions = stuck.length ? button('bills.reconcile', context, { label:t('update_runs', 'Show payments in pay runs'), icon:'fa-rotate', attrs:'data-act="reconcile-bills"', tooltip:t('update_runs_tip', 'Payables paid these bills, and their pay runs do not show it yet. This marks them paid, once.') }) : '';
      return card({ id:'bills', title:t('bills_waiting', 'Bills waiting to be paid'), tooltip:t('bills_waiting_tip', 'People and companies paid through payables. Each bill was made when its pay run was entered and is due on their payment terms. Pay it where you pay bills; it then shows paid here and in their pay.'), count:open.length, actions,
        body:table([{ label:t('payee', 'Payee') }, { label:t('pay_run', 'Pay run'), cls:'hide-sm' }, { label:t('due', 'Due') }, { label:t('amount', 'Amount'), cls:'num' }, { label:t('status', 'Status') }], open.map((bill) => `<tr>${td(nameCell(payeeName(bill.payee), termsLabel(bill.payment_terms)), t('payee', 'Payee'), 'lead')}${td(esc(dateLabel(bill.pay_date)), t('pay_run', 'Pay run'), 'hide-sm')}${td(esc(dateLabel(bill.due_date)), t('due', 'Due'))}${td(amountCell(bill), t('amount', 'Amount'), 'num')}${td(statusPill(bill), t('status', 'Status'))}</tr>`), { empty:t('no_open_bills', 'Every bill is paid.') }) });
    }
    function kindLabel(kind){
      const labels = obj(obj(state.vocabulary).labels).earning_kinds;
      return clean(obj(labels)[kind]) || KIND_FALLBACK[kind] || clean(kind).replace(/_/g, ' ');
    }

    // -- A pay run, opened --
    function findOccurrence(key){
      const [scheduleId, payDate] = clean(key).split('|');
      return arr(state.data.dashboard?.upcoming).find((occurrence) => clean(occurrence.schedule?.id) === scheduleId && clean(occurrence.pay_date) === payDate) || null;
    }
    function openRun(source){
      const modalKit = window.FirstMatePeople?.entityModal;
      if (!modalKit) return;
      let current = source;
      const live = () => {
        if (current.fromHistory) return arr(state.data.batches).find((batch) => batch.id === current.batch.id) ? { batch:arr(state.data.batches).find((batch) => batch.id === current.batch.id), fromHistory:true } : current;
        const occurrence = findOccurrence(current.key);
        return occurrence ? { key:current.key, occurrence, batch:occurrence.batch } : current;
      };
      const panels = {};
      const summaryModel = () => {
        const { occurrence, batch } = current;
        const status = runStatus(occurrence, batch);
        const currency = clean(batch?.currency || occurrence?.schedule?.currency || 'USD');
        const lines = runLines(current);
        const total = lines.reduce((sum, line) => sum + line.net, 0);
        const employees = lines.filter((line) => line.section === 'employees');
        const bills = lines.filter((line) => line.section === 'bills');
        return {
          kind:'pay_run', id:clean(batch?.id || current.key), name:dateLabel(batch?.pay_date || occurrence?.pay_date, { weekday:true, year:true }),
          secondary:clean(batch?.run_type) === 'off_cycle' ? t('off_cycle_run', 'Off-cycle pay run') : clean(occurrence?.schedule?.name) || (batch ? scheduleNameOf(batch) : t('pay_run', 'Pay run')),
          icon:'fa-money-check-dollar', pills:[{ label:status.label, tone:status.tone }],
          facts:[
            { icon:'fa-calendar', label:t('period', 'Period'), value:`${dateLabel(batch?.period_start || occurrence?.period_start)} \u2013 ${dateLabel(batch?.period_end || occurrence?.period_end)}` },
            ...(occurrence?.cutoff_at ? [{ icon:'fa-scissors', label:t('earnings_until', 'Earnings up to'), value:dateTimeLabel(occurrence.cutoff_at), tooltip:t('cutoff_tip', 'Earnings earned after this are paid on a later pay run.') }] : []),
            { icon:'fa-users', label:t('people', 'People'), value:String(lines.length) },
            { icon:'fa-user', label:t('employees', 'Employees'), value:money(employees.reduce((sum, line) => sum + line.net, 0), currency) },
            { icon:'fa-building', label:t('contractors', 'Contractors'), value:money(lines.filter((line) => line.section === 'contractors').reduce((sum, line) => sum + line.net, 0), currency), tooltip:t('contractors_col_tip', 'Contractors paid with payroll.') },
            ...(bills.length ? [{ icon:'fa-file-invoice-dollar', label:t('bills', 'Bills'), value:money(bills.reduce((sum, line) => sum + line.net, 0), currency), tooltip:t('bills_col_tip', 'Payees paid through payables, as bills due on their payment terms.') }] : []),
            { icon:'fa-sack-dollar', label:t('to_pay', 'To pay'), value:money(total, currency) },
            ...(!batch && num(occurrence?.projected_additional_cents) ? [{ icon:'fa-chart-line', label:t('projected_on_top', 'Projected on top'), value:money(occurrence.projected_additional_cents, currency), tooltip:t('projected_more_tip', 'Forecast earnings posted to the ledger that are not earned yet. They are not paid until they are.') }] : [])
          ]
        };
      };
      const tabs = [
        { id:'people', label:t('people', 'People'), icon:'fa-users', needs:null, mount(panel){ panels.people = panel; drawPeople(panel); return { show(){ drawPeople(panel); } }; } },
        ...(can('runs.export') ? [{ id:'export', label:t('copy_out', 'Copy out'), icon:'fa-file-export', needs:null, tooltip:t('copy_out_tip', 'Files for Gusto, QuickBooks Payroll or your bookkeeper.'), mount(panel){ panels.export = panel; drawExport(panel); return { show(){ drawExport(panel); } }; } }] : []),
        { id:'approval', label:t('approval', 'Approval'), icon:'fa-signature', needs:null, mount(panel){ panels.approval = panel; drawApproval(panel); return { show(){ drawApproval(panel); } }; } }
      ];
      const modal = modalKit.open({
        label:t('pay_run', 'Pay run'), footer:false, tabs, tab:'people',
        summary(host){ host.innerHTML = kit().summary(summaryModel(), 'panel'); },
        actions:() => [],
        onClose(){ openModal = null; }
      });
      openModal = { refresh(){ current = live(); modal.refreshSummary(); Object.entries(panels).forEach(([id, panel]) => ({ people:drawPeople, export:drawExport, approval:drawApproval })[id]?.(panel)); } };

      function drawPeople(panel){
        const { batch } = current;
        const currency = clean(batch?.currency || current.occurrence?.schedule?.currency || 'USD');
        const lines = runLines(current);
        const status = runStatus(current.occurrence, batch);
        const sections = SECTIONS.map(([id, label, tooltip]) => [id, t(id, label), tooltip ? t(`${id}_section_tip`, tooltip) : '', lines.filter((line) => line.section === id)]);
        const markPaid = batch && (['approved', 'run', 'partial', 'bills'].includes(status.key) || (status.key === 'draft' && obj(state.settings).approval_required === false)) && can('runs.done');
        const billOf = (line) => line.item ? arr(state.data.bills).find((bill) => clean(bill.item_id) === clean(line.item.id)) : null;
        const billNote = (line) => line.section !== 'bills' ? '' : clean(line.terms.basis) === 'net_days' ? ` \u00b7 ${t('due_on', 'Due {date}', { date:dateLabel(line.due) })} \u00b7 ${termsLabel(line.terms)}` : ` \u00b7 ${termsLabel(line.terms)}`;
        const paidCell = (line) => {
          if (line.status === 'paid') return pill(t('paid', 'Paid'), 'ok');
          // A reimbursement in this run was paid in payables after it was drafted: reopen it so nobody is paid twice.
          if (arr(obj(line.item.metadata).reimbursement_paid_in_payables).length) return pill(t('reimbursement_paid_elsewhere', 'Reopen: reimbursement paid'), 'warn', t('reimbursement_paid_elsewhere_tip', 'Their reimbursement was paid in payables after this pay run was drafted. Reopen the pay run so it is worked out again without it.'));
          const bill = line.section === 'bills' ? billOf(line) : null;
          const billPill = bill ? (clean(bill.status) === 'partially_paid' ? pill(t('partly_paid_short', '{paid} paid', { paid:money(bill.paid_cents, bill.currency) }), 'warn', t('partly_paid_of', '{paid} of {amount} paid', { paid:money(bill.paid_cents, bill.currency), amount:money(bill.amount_cents, bill.currency) })) : pill(t('billed', 'Billed'), 'role', t('billed_tip', 'A bill is waiting in payables. It shows paid here once payables pays it.'))) : '';
          const action = markPaid ? `<button type="button" class="pp-btn" data-item-paid="${esc(line.item.id)}"${line.section === 'bills' ? tip(t('bill_paid_tip', 'You paid this bill yourself. The payment is recorded against the bill in payables, once.')) : ''}>${esc(t('mark_paid', 'Mark paid'))}</button>` : '';
          return `<span class="fmp-bill">${billPill}${action}</span>`;
        };
        const rows = sections.filter(([, , , list]) => list.length).flatMap(([, label, tooltip, list]) => [
          `<tr class="fmp-section"><td colspan="7"><span${tip(tooltip)}>${esc(label)}</span></td></tr>`,
          ...list.sort((a, b) => payeeName(a.payee).localeCompare(payeeName(b.payee))).map((line) => `<tr>
            ${td(`${can('earnings.why') ? `<button type="button" class="fmp-link" data-why="${esc(payeeKey(line.payee))}" data-why-name="${esc(payeeName(line.payee))}">${esc(payeeName(line.payee))}</button>` : esc(payeeName(line.payee))}<br><small class="fmp-muted">${esc((line.kinds.map(([kind, cents]) => `${kindLabel(kind)} ${money(cents, currency)}`).join(' \u00b7 ') || paidAs(line.payee)) + billNote(line))}</small>`, t('person', 'Person'), 'lead')}
            ${td(esc(money(line.earned, currency)), t('earned', 'Earned'), 'num')}
            ${td(esc(money(line.reimbursement, currency)), t('reimbursements', 'Reimbursements'), 'num')}
            ${td(line.offCycle ? `<span${tip(t('already_paid_tip', 'Paid outside a pay run and taken off here.'))}>${esc(minus(line.offCycle, currency))}</span>` : '\u2014', t('already_paid', 'Already paid'), `num${line.offCycle ? ' neg' : ''}`)}
            ${td(line.clawback ? esc(minus(line.clawback, currency)) : '\u2014', t('taken_back', 'Taken back'), `num${line.clawback ? ' neg' : ''}`)}
            ${td(`<b>${esc(money(line.net, currency))}</b>`, t('to_pay', 'To pay'), 'num')}
            ${td(line.item ? paidCell(line) : '', '', 'act')}
          </tr>`)
        ]);
        panel.innerHTML = `${stepsHtml()}
          <div class="fmp-modal-section">${table([{ label:t('person', 'Person') }, { label:t('earned', 'Earned'), cls:'num' }, { label:t('reimbursements', 'Reimbursements'), cls:'num' }, { label:t('already_paid', 'Already paid'), cls:'num', tooltip:t('already_paid_col_tip', 'Payments recorded as made outside a pay run, taken off so nobody is paid twice.') }, { label:t('taken_back', 'Taken back'), cls:'num', tooltip:t('taken_back_tip', 'Clawbacks and corrections, limited by the pay schedule\u2019s clawback cap.') }, { label:t('to_pay', 'To pay'), cls:'num' }, { label:'', cls:'act' }], rows, { empty:t('nobody_in_run', 'Nobody is in this pay run yet.'), label:t('people', 'People') })}${hiddenNote(num(batch?.branch_view?.hidden_payee_count || current.occurrence?.branch_view?.hidden_payee_count))}</div>
          ${reimbursementsHtml(currency)}`;
      }
      function reimbursementsHtml(currency){
        const entries = arr(current.batch?.items).flatMap((item) => arr(item.entries).filter((entry) => clean(entry.kind) === 'reimbursement' && num(entry.allocation_cents) > 0).map((entry) => ({ ...entry, payee:item.payee })));
        if (!current.batch) return '';
        return `<div class="fmp-modal-section"><h3${tip(t('reimbursements_run_tip', 'Approved expense reimbursements paid with this run. They are shown on their own line in every file.'))}>${esc(t('reimbursements_in_run', 'Reimbursements in this pay run'))}</h3>${table([{ label:t('person', 'Person') }, { label:t('for', 'For') }, { label:t('amount', 'Amount'), cls:'num' }], entries.map((entry) => `<tr>${td(esc(payeeName(entry.payee)), t('person', 'Person'), 'lead')}${td(esc(clean(entry.description) || t('reimbursement', 'Reimbursement')), t('for', 'For'))}${td(esc(money(entry.allocation_cents, currency)), t('amount', 'Amount'), 'num')}</tr>`), { empty:t('no_reimbursements', 'No reimbursements are in this pay run.') })}</div>`;
      }
      function stepsHtml(){
        const { occurrence, batch } = current;
        const status = runStatus(occurrence, batch);
        const approval = obj(batch?.approval);
        const me = meOf();
        const named = arr(approval.requested_approvers);
        const decided = new Map(arr(approval.decisions).map((decision) => [clean(decision.user_id), decision]));
        const waitingFor = named.filter((person) => clean(decided.get(clean(person.user_id))?.decision) !== 'approved').map((person) => clean(person.name) || clean(person.user_id));
        const iAmNamed = named.some((person) => clean(person.user_id) === me) && !decided.has(me);
        // The organization's payroll setting: with approval off a pay run goes draft, entered, paid.
        const approvalOff = obj(state.settings).approval_required === false;
        const text = {
          none:t('step_none', 'Not drafted yet. Drafting works out everyone\u2019s earnings again and fixes who is in this pay run and what each is paid.'),
          draft:approvalOff ? t('step_draft_open', 'Check who is in it and what each is paid, copy it out to your payroll software, then mark it entered and, once people are paid, paid.') : t('step_draft', 'Check who is in it and what each is paid. Approve it yourself, or ask someone to approve it.'),
          pending:t('step_pending', 'Waiting for {names}.', { names:waitingFor.join(', ') || t('the_approvers', 'the approvers') }),
          rejected:t('step_rejected', 'Rejected{note}. Reopen it to fix what is wrong; it is worked out again.', { note:arr(approval.decisions).find((decision) => decision.decision === 'rejected')?.note ? `: \u201c${arr(approval.decisions).find((decision) => decision.decision === 'rejected').note}\u201d` : '' }),
          approved:t('step_approved', 'Approved. Copy it out to your payroll software, then mark it entered and, once people are paid, paid.'),
          run:t('step_run', 'Entered in your payroll software. Mark it paid once people are paid, or mark each person.'),
          partial:t('step_partial', 'Some people are marked paid. Mark the rest once they are paid.'),
          bills:t('step_bills', 'Everyone paid with payroll is paid. The bills wait for payables, the last due {date}; each shows paid here once its bill is paid.', { date:dateLabel(runLines(current).filter((line) => line.section === 'bills' && line.status !== 'paid').map((line) => line.due).sort().pop()) }),
          paid:t('step_paid', 'Paid {date}. A change to what anyone earned now comes out as a correction on a later pay run.', { date:dateLabel(batch?.paid_at) }),
          void:t('step_void', 'This pay run was voided. Its earnings are back in the next pay run.')
        }[status.key];
        const buttons = {
          none:[button('runs.draft', context, { label:t('draft_run', 'Draft pay run'), icon:'fa-file-pen', tone:'primary', attrs:'data-run-act="draft"' })],
          draft:approvalOff
            ? [button('runs.done', context, { label:t('mark_entered', 'Mark entered'), icon:'fa-file-import', attrs:'data-run-act="run"', tooltip:t('mark_entered_tip', 'You entered or imported it in your payroll software.') }), button('runs.done', context, { label:t('mark_all_paid', 'Mark all paid'), icon:'fa-circle-check', tone:'primary', attrs:'data-run-act="paid"' }), button('runs.ask', context, { label:t('ask_approval', 'Ask someone to approve'), icon:'fa-user-check', tone:'quiet', attrs:'data-run-act="ask"', tooltip:t('ask_optional_tip', 'Pay runs do not need approval here, but you can still ask someone.') }), button('runs.void', context, { label:t('void', 'Void'), icon:'fa-ban', tone:'quiet', attrs:'data-run-act="void"' })]
            : [button('runs.approve', context, { label:t('approve', 'Approve'), icon:'fa-check', tone:'primary', attrs:'data-run-act="approve-self"', tooltip:t('approve_self_tip', 'You approve it as the only approver.') }), button('runs.ask', context, { label:t('ask_approval', 'Ask someone to approve'), icon:'fa-user-check', attrs:'data-run-act="ask"' }), button('runs.void', context, { label:t('void', 'Void'), icon:'fa-ban', tone:'quiet', attrs:'data-run-act="void"' })],
          pending:[iAmNamed ? button('runs.decide', context, { label:t('approve', 'Approve'), icon:'fa-check', tone:'primary', attrs:'data-run-act="decide-approve"' }) : '', iAmNamed ? button('runs.decide', context, { label:t('reject', 'Reject'), icon:'fa-xmark', attrs:'data-run-act="decide-reject"' }) : '', button('runs.reopen', context, { label:t('reopen', 'Reopen'), icon:'fa-rotate-left', tone:'quiet', attrs:'data-run-act="reopen"' })],
          rejected:[button('runs.reopen', context, { label:t('reopen_fix', 'Reopen to fix'), icon:'fa-rotate-left', tone:'primary', attrs:'data-run-act="reopen"' }), button('runs.void', context, { label:t('void', 'Void'), icon:'fa-ban', tone:'quiet', attrs:'data-run-act="void"' })],
          approved:[button('runs.done', context, { label:t('mark_entered', 'Mark entered'), icon:'fa-file-import', attrs:'data-run-act="run"', tooltip:t('mark_entered_tip', 'You entered or imported it in your payroll software.') }), button('runs.done', context, { label:t('mark_all_paid', 'Mark all paid'), icon:'fa-circle-check', tone:'primary', attrs:'data-run-act="paid"' })],
          run:[button('runs.done', context, { label:runLines(current).some((line) => line.section === 'bills') ? t('mark_payroll_paid', 'Mark payroll paid') : t('mark_all_paid', 'Mark all paid'), icon:'fa-circle-check', tone:'primary', attrs:'data-run-act="paid"', tooltip:runLines(current).some((line) => line.section === 'bills') ? t('mark_payroll_paid_tip', 'Marks everyone paid with payroll as paid. Bills are paid when payables pays them.') : '' })],
          partial:[button('runs.done', context, { label:t('mark_rest_paid', 'Mark the rest paid'), icon:'fa-circle-check', tone:'primary', attrs:'data-run-act="paid"' })],
          bills:[], paid:[], void:[]
        }[status.key].filter(Boolean).join('');
        // A run with bills says what entering it does to them.
        const hasBills = runLines(current).some((line) => line.section === 'bills');
        const billsNote = hasBills && ['none', 'draft', 'approved', 'pending'].includes(status.key) ? ` ${t('step_bills_note', 'Those paid through payables become bills when it is entered; marking it paid pays everyone else.')}` : '';
        return `<div class="fmp-steps" data-run-steps="${esc(status.key)}"><p>${esc(text + billsNote)}</p>${buttons ? `<div class="fmp-steps-actions">${buttons}</div>` : ''}</div>`;
      }
      // Copy out: a file per export template. Built-in ones download as they always have; a company's own are its
      // templates. "Make your own file" and a template's menu open the template editor in this tab, with a preview
      // of this pay run.
      const editor = templateEditor({ panel:() => panels.export, list:() => drawExport(panels.export), previewArgs:() => (current.batch ? { batch_id:current.batch.id } : null),
        templates:() => arr(obj(state.data.templates).templates).filter((template) => template.scope !== 'date_range') });
      const { copy, drawEditor, onEditorInput, onEditorClick, templateMenu, newTemplateMenu } = editor;
      function drawExport(panel){
        if (copy.mode === 'edit' && copy.draft) { drawEditor(panel); return; }
        const batch = current.batch;
        const catalog = arr(state.data.catalog).length ? arr(state.data.catalog) : null;
        const builtIns = catalog ? catalog.filter((entry) => entry.group === 'pay_run_file') : PAY_RUN_FILES;
        const templates = arr(obj(state.data.templates).templates).filter((template) => template.scope !== 'date_range');
        const described = new Map(builtIns.map((file) => [file.type, file]));
        const files = templates.length
          ? templates.map((template) => ({ type:template.id, label:template.name, custom:!template.built_in, template, formats:template.formats, description:clean(described.get(template.id)?.description || template.definition?.description), purpose:clean(described.get(template.id)?.purpose) }))
          : builtIns.map((file) => ({ ...file, custom:false }));
        const icon = (file) => file.custom ? 'fa-table-columns' : file.type.startsWith('gusto') ? 'fa-g' : file.type.startsWith('quickbooks') ? 'fa-q' : 'fa-list';
        const basedOn = (file) => { const base = templates.find((template) => template.id === file.template?.based_on); return base ? t('based_on', 'Your file, from {name}', { name:base.name }) : t('your_file', 'Your file'); };
        const menuButton = (file) => can('templates.edit') && file.template ? `<button type="button" class="pp-icon-btn" data-template-menu="${esc(file.type)}" aria-label="${esc(t('file_options', 'Options for {name}', { name:file.label }))}"${tip(t('file_options_tip', 'Duplicate this file to change its columns, or change or remove your own.'))}><i class="fas fa-ellipsis" aria-hidden="true"></i></button>` : '';
        const longTip = t('copy_out_long', 'The platform does not move money. Copy each pay run into your payroll software with these files, then mark it entered and paid here. Employees and contractors are in separate files, earnings are by kind and reimbursements have their own line.');
        panel.innerHTML = `<div class="fmp-modal-section"><h3${tip(longTip)}>${esc(t('files_for_run', 'Files for this pay run'))}${info(longTip)}</h3>
          ${batch && runStatus(current.occurrence, batch).key !== 'void' ? `<div class="fmp-files">${files.map((file) => `<div class="fmp-file" data-file="${esc(file.type)}"><i class="fas ${esc(icon(file))}" aria-hidden="true"></i><div><span class="fmp-titled"><strong${tip(`${file.description} ${file.purpose || ''}`.trim())}>${esc(file.label)}</strong>${file.description ? info(`${file.description} ${file.purpose || ''}`.trim()) : ''}</span>${file.custom ? `<small>${esc(basedOn(file))}</small>` : ''}</div><span class="fmp-file-actions">${arr(file.formats).map((format) => `<button type="button" class="pp-btn" ${file.custom ? `data-export-template="${esc(file.type)}"` : `data-export="${esc(file.type)}"`} data-format="${esc(format)}"><i class="fas fa-download" aria-hidden="true"></i>${esc(format.toUpperCase())}</button>`).join('')}${menuButton(file)}</span></div>`).join('')}</div>
            ${can('templates.edit') && templates.length ? `<div class="fmp-files-foot"><button type="button" class="pp-btn quiet" data-template-new${tip(t('own_file_tip', 'Start from one of these files and choose your own columns, their order and formatting, for any payroll or accounting software.'))}><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('own_file', 'Make your own file'))}</button></div>` : ''}`
            : `<div class="fmp-empty">${esc(t('draft_first', 'Draft the pay run first: the files are made from what it fixes.'))}</div>`}</div>`;
      }
      function drawApproval(panel){
        const approval = obj(current.batch?.approval);
        const named = arr(approval.requested_approvers);
        const decisions = new Map(arr(approval.decisions).map((decision) => [clean(decision.user_id), decision]));
        panel.innerHTML = `<div class="fmp-modal-section"><h3>${esc(t('approvers', 'Approvers'))}</h3>${table([{ label:t('person', 'Person') }, { label:t('decision', 'Decision') }, { label:t('when', 'When') }, { label:t('note', 'Note') }], named.map((person) => { const decision = decisions.get(clean(person.user_id)); return `<tr>${td(esc(clean(person.name) || person.user_id), t('person', 'Person'), 'lead')}${td(decision ? pill(decision.decision === 'approved' ? t('approved', 'Approved') : t('rejected', 'Rejected'), decision.decision === 'approved' ? 'ok' : 'danger') : pill(t('waiting', 'Waiting'), 'warn'), t('decision', 'Decision'))}${td(esc(dateTimeLabel(decision?.decided_at)), t('when', 'When'))}${td(esc(clean(decision?.note)), t('note', 'Note'))}</tr>`; }), { empty:current.batch ? t('no_approvers', 'Nobody has been asked to approve this pay run yet.') : t('draft_first_approval', 'Draft the pay run first.') })}
          ${approval.submitted_at ? `<p class="fmp-muted">${esc(t('asked_by', 'Asked by {name} {when}.', { name:clean(obj(approval.submitted_by).name) || t('someone', 'Someone'), when:dateTimeLabel(approval.submitted_at) }))}</p>` : ''}
          ${approval.finalized_at ? `<p class="fmp-muted">${esc(t('finalized_by', 'Made final by {name} {when}.', { name:clean(obj(approval.finalized_by).name) || t('someone', 'Someone'), when:dateTimeLabel(approval.finalized_at) }))}</p>` : ''}</div>`;
      }
      modal.el.addEventListener('input', onEditorInput);
      modal.el.addEventListener('change', onEditorInput);
      modal.el.addEventListener('click', async (event) => {
        if (copy.mode === 'edit' && event.target.closest('[data-template-editor]') && await onEditorClick(event)) return;
        const templateMenuButton = event.target.closest('[data-template-menu]');
        if (templateMenuButton) { templateMenu(templateMenuButton, templateMenuButton.dataset.templateMenu); return; }
        const newTemplate = event.target.closest('[data-template-new]');
        if (newTemplate) { newTemplateMenu(newTemplate); return; }
        const templateExport = event.target.closest('[data-export-template]');
        if (templateExport && current.batch) {
          await perform(t('file_ready', 'The file is downloading.'), async () => {
            const artifact = await window.PayrollAPI.artifacts.create(state.orgId, { template_id:templateExport.dataset.exportTemplate, batch_id:current.batch.id, ...branchArgs() });
            download(artifact.artifact?.download_url || window.PayrollAPI.artifacts.downloadUrl(state.orgId, artifact.artifact?.id));
          });
          return;
        }
        const why = event.target.closest('[data-why]');
        if (why) { openWhy({ type:why.dataset.why.split(':')[0], id:why.dataset.why.split(':').slice(1).join(':'), name:why.dataset.whyName }, why); return; }
        const exportButton = event.target.closest('[data-export]');
        if (exportButton && current.batch) {
          await perform(t('file_ready', 'The file is downloading.'), async () => {
            const artifact = await window.PayrollAPI.artifacts.create(state.orgId, { type:exportButton.dataset.export, format:exportButton.dataset.format, batch_id:current.batch.id, ...branchArgs() });
            download(artifact.artifact?.download_url || window.PayrollAPI.artifacts.downloadUrl(state.orgId, artifact.artifact?.id));
          });
          return;
        }
        const itemPaid = event.target.closest('[data-item-paid]');
        if (itemPaid) { await markPaid(itemPaid, itemPaid.dataset.itemPaid); return; }
        const act = event.target.closest('[data-run-act]');
        if (act) await runAction(act.dataset.runAct, act);
      });
      async function markPaid(anchor, itemId){
        const values = await kit().form(anchor, { title:itemId ? t('mark_person_paid', 'Mark paid') : t('mark_all_paid', 'Mark all paid'), submitLabel:t('mark_paid', 'Mark paid'), fields:[{ id:'reference', label:t('payment_reference', 'Payment reference (optional)'), placeholder:'' }] });
        if (!values) return;
        const batchId = current.batch.id;
        await perform(t('marked_paid', 'Marked paid'), async () => {
          if (clean(obj(current.batch.approval).status) === 'approved') await window.PayrollAPI.batches.action(state.orgId, batchId, 'finalize');
          if (itemId) return window.PayrollAPI.batches.updateItem(state.orgId, batchId, itemId, { status:'paid', ...(values.reference ? { payment_reference:values.reference } : {}) });
          return window.PayrollAPI.batches.action(state.orgId, batchId, 'paid', { payment_reference:values.reference });
        }, t('marked_paid', 'Marked paid'));
      }
      async function runAction(action, anchor){
        const api = window.PayrollAPI, batch = current.batch, occurrence = current.occurrence;
        if (action === 'draft') {
          const result = await perform(t('drafted', 'Pay run drafted'), () => api.batches.create(state.orgId, { schedule_id:occurrence.schedule.id, pay_date:occurrence.pay_date }), t('drafted', 'Pay run drafted'));
          const unresolved = num(result?.earnings_refresh?.unresolved_count);
          if (unresolved) toast(t('some_not_worked_out', 'Some earnings could not be worked out'), t('see_review', '{count} are listed under Review. They are not paid as zero.', { count:unresolved }), false);
          return;
        }
        if (action === 'approve-self') {
          const me = meOf();
          await perform(t('approved_note', 'Approved'), async () => {
            await api.batches.action(state.orgId, batch.id, 'submit_approval', { approvers:[{ user_id:me }] });
            await api.batches.action(state.orgId, batch.id, 'approve');
            return api.batches.action(state.orgId, batch.id, 'finalize');
          }, t('approved_note', 'Approved'));
          return;
        }
        if (action === 'ask') {
          if (!state.directory) state.directory = await api.published.read(state.orgId, 'directory').catch(() => ({ users:[] }));
          const people = arr(state.directory.users).filter((user) => clean(user.id));
          const values = await kit().form(anchor, { title:t('ask_approval', 'Ask someone to approve'), submitLabel:t('ask', 'Ask'), choices:{ id:'approvers', label:t('who_approves', 'Who approves'), items:people.map((user) => ({ id:user.id, label:clean(user.name) || user.id })), value:[], min:1 } });
          if (!values) return;
          await perform(t('asked', 'Asked for approval'), () => api.batches.action(state.orgId, batch.id, 'submit_approval', { approvers:values.approvers.map((user_id) => ({ user_id })) }), t('asked', 'Asked for approval'));
          return;
        }
        if (action === 'decide-approve' || action === 'decide-reject') {
          const reject = action === 'decide-reject';
          const values = reject ? await kit().form(anchor, { title:t('reject_run', 'Reject this pay run'), submitLabel:t('reject', 'Reject'), fields:[{ id:'note', label:t('what_is_wrong', 'What is wrong'), required:true }] }) : {};
          if (!values) return;
          await perform(reject ? t('rejected', 'Rejected') : t('approved_note', 'Approved'), async () => {
            await api.approvals.decide(state.orgId, batch.id, reject ? 'reject' : 'approve', values.note || '');
            if (!reject) {
              const fresh = await api.batches.get(state.orgId, batch.id).catch(() => null);
              if (clean(fresh?.batch?.approval?.status) === 'approved') await api.batches.action(state.orgId, batch.id, 'finalize');
            }
          }, reject ? t('rejected', 'Rejected') : t('approved_note', 'Approved'));
          return;
        }
        if (action === 'reopen') {
          if (!await kit().confirm(anchor, { title:t('reopen_confirm', 'Reopen this pay run? It is worked out again from current earnings and needs approving again.'), confirmLabel:t('reopen', 'Reopen') })) return;
          await perform(t('reopened', 'Reopened'), () => api.batches.action(state.orgId, batch.id, 'reopen', { note:t('reopened_note', 'Reopened to fix') }), t('reopened', 'Reopened'));
          return;
        }
        if (action === 'void') {
          if (!await kit().confirm(anchor, { title:t('void_confirm', 'Void this pay run? Its earnings go back to the next pay run.'), confirmLabel:t('void', 'Void'), tone:'danger' })) return;
          await perform(t('voided', 'Voided'), () => api.batches.action(state.orgId, batch.id, 'void'), t('voided', 'Voided'));
          return;
        }
        if (action === 'run') {
          await perform(t('entered', 'Entered'), async () => {
            if (clean(obj(batch.approval).status) === 'approved') await api.batches.action(state.orgId, batch.id, 'finalize');
            return api.batches.action(state.orgId, batch.id, 'run');
          }, t('marked_entered', 'Marked entered'));
          return;
        }
        if (action === 'paid') await markPaid(anchor, '');
      }
    }
    function runLines(source){
      if (source.batch) return arr(source.batch.items).map((item) => lineOf(item, false));
      const occurrence = obj(source.occurrence);
      return [...arr(occurrence.employees), ...arr(occurrence.subcontractors)].map((item) => lineOf(item, true));
    }

    // -- Why someone is paid what they are --
    async function openWhy(payee, opener, startTab = ''){
      const modalKit = window.FirstMatePeople?.entityModal;
      if (!modalKit || !can('earnings.why')) return;
      const api = window.PayrollAPI;
      const data = { loading:true };
      const panels = {};
      // How pay was divided: a group's earnings among its members, or the shares a person was paid from their groups.
      const divisible = ['resource_group', 'organization_user'].includes(clean(payee.type));
      const modal = modalKit.open({
        label:t('why_paid', 'Why {name} is paid what they are', { name:payeeName(payee) }), opener, footer:false, tab:startTab === 'divided' && divisible ? 'divided' : 'paid_by',
        summary(host){
          const report = obj(data.earnings);
          const totals = obj(report.totals);
          const currency = clean(report.currency || 'USD');
          const schedule = arr(data.setup?.schedule_today).find((row) => row.earning_kind === '*');
          host.innerHTML = kit().summary({
            kind:clean(payee.type), id:clean(payee.id), name:payeeName(payee), secondary:PAYEE_TYPES[clean(payee.type)] || '',
            facts:[
              { icon:'fa-sack-dollar', label:t('owed', 'Owed'), value:data.loading ? '\u2026' : money(totals.owed_cents, currency), tooltip:t('owed_tip', 'Earned and not paid yet, after anything paid outside a pay run.') },
              { icon:'fa-money-check-dollar', label:t('in_a_run', 'In a pay run'), value:data.loading ? '\u2026' : money(totals.in_payroll_cents, currency) },
              { icon:'fa-circle-check', label:t('paid', 'Paid'), value:data.loading ? '\u2026' : money(totals.paid_cents, currency) },
              ...(data.projected ? [{ icon:'fa-chart-line', label:t('projected', 'Projected'), value:money(data.projected.total_cents, currency), tooltip:t('projected_tip', 'What their pay rules say they can expect from work not done yet. Never paid until earned.') }] : []),
              { icon:'fa-calendar-days', label:t('paid_on', 'Paid on'), value:clean(schedule?.schedule_name) || (data.loading ? '\u2026' : t('no_schedule', 'No schedule')) }
            ]
          }, 'panel');
        },
        tabs:[
          { id:'paid_by', label:t('paid_by', 'Paid by'), icon:'fa-scale-balanced', needs:null, mount(panel){ panels.paid_by = panel; draw(); return {}; } },
          { id:'results', label:t('worked_out', 'Worked out'), icon:'fa-calculator', needs:null, mount(panel){ panels.results = panel; draw(); return {}; } },
          ...(divisible ? [{ id:'divided', label:t('divided', 'Divided'), icon:'fa-people-arrows', needs:null, mount(panel){ panels.divided = panel; draw(); return {}; } }] : []),
          { id:'ledger', label:t('ledger', 'Ledger'), icon:'fa-receipt', needs:null, mount(panel){ panels.ledger = panel; draw(); return {}; } },
          ...(can('earnings.projected') ? [{ id:'projected', label:t('projected', 'Projected'), icon:'fa-chart-line', needs:null, mount(panel){ panels.projected = panel; draw(); return {}; } }] : []),
          { id:'payments', label:t('payments', 'Payments'), icon:'fa-clock-rotate-left', needs:null, mount(panel){ panels.payments = panel; draw(); return {}; } }
        ]
      });
      function ruleName(id){ return clean(arr(data.rules).find((rule) => rule.id === id)?.name) || clean(id).replace(/_/g, ' '); }
      function originLabel(origin){
        if (!origin) return t('own_setup', 'Their own setup');
        const name = clean(origin.name) || clean(origin.id);
        return ({ organization:t('everyone', 'Everyone'), role:t('role_default', '{name} role', { name }), group_type:t('group_type_default', '{name} groups', { name }), company_type:t('company_type_default', '{name} companies', { name }) })[clean(origin.type)] || name;
      }
      function personName(id){ const user = arr(state.directory?.users).find((entry) => clean(entry.id) === clean(id)); return clean(user?.name || user?.display_name || [user?.first_name, user?.last_name].filter(Boolean).join(' ')) || clean(id); }
      function groupName(key){ const id = clean(key).split(':').slice(1).join(':'); const group = arr(state.directory?.resource_groups).find((entry) => clean(entry.id) === id); return clean(group?.name) || id; }
      function splitRuleName(id, version){ const rule = arr(data.splitRules).find((entry) => entry.id === id); const name = clean(rule?.name) || clean(id).replace(/_/g, ' '); return version ? `${name} \u00b7 ${clean(version).slice(0, 7)}` : name; }
      function methodText(split){
        if (!split) return '';
        if (split.method === 'rule') return t('divided_by_rule', 'Divided by the split rule {name}', { name:splitRuleName(split.split_rule_id, split.split_rule_version) });
        if (split.method === 'shares') return t('divided_by_shares', 'Divided by fixed shares');
        return t('divided_equally', 'Divided equally among the members');
      }
      const paramsText = (params) => Object.entries(obj(params)).map(([key, value]) => `${key.replace(/_/g, ' ')}: ${value}`).join(', ');
      // A group: each earning it divided, line by line, with every member's weight, share and the rule's reason.
      // A person: each share they were paid from a group's earning, with their weight out of the total and the reason.
      function dividedHtml(currency){
        if (clean(payee.type) === 'resource_group') {
          const divided = arr(data.units).filter((unit) => unit.split && unit.status === 'ok').slice(0, 40);
          if (!divided.length) return `<div class="fmp-modal-section"><div class="fmp-empty">${esc(t('nothing_divided', 'Nothing this group earned has been divided among its members yet.'))}</div></div>`;
          return divided.map((unit) => {
            const split = obj(unit.split);
            const lines = Object.entries(obj(split.lines)).filter(([, line]) => num(line.amount_cents));
            return `<div class="fmp-modal-section" data-divided-unit="${esc(unit.id)}"><h3${tip(paramsText(split.params))}>${esc(ruleName(unit.rule_id))} \u00b7 ${esc(dateLabel(unit.earned_at))}</h3>
              <p class="fmp-muted">${esc(methodText(split))}${split.params && Object.keys(split.params).length ? ` (${esc(paramsText(split.params))})` : ''}</p>
              ${lines.map(([key, line]) => {
                const description = clean(arr(unit.lines).find((entry) => entry.key === key)?.description) || ruleName(unit.rule_id);
                const total = num(line.total_weight);
                return `<p><strong>${esc(description)}</strong> ${esc(money(line.amount_cents, currency))}</p>` + table([{ label:t('member', 'Member') }, { label:t('weight', 'Weight'), cls:'num' }, { label:t('share', 'Share'), cls:'num' }, { label:t('amount', 'Amount'), cls:'num' }, { label:t('reason', 'Reason') }],
                  arr(line.shares).map((share) => `<tr data-divided-member="${esc(share.id)}">${td(esc(personName(share.id)), t('member', 'Member'), 'lead')}${td(esc(String(num(share.weight))), t('weight', 'Weight'), 'num')}${td(esc(total ? `${Math.round(num(share.weight) / total * 1000) / 10}%` : '\u2014'), t('share', 'Share'), 'num')}${td(esc(money(share.cents, currency)), t('amount', 'Amount'), 'num')}${td(esc(clean(share.reason)), t('reason', 'Reason'))}</tr>`),
                  { empty:t('nobody_paid', 'Nobody was paid a share of this.') });
              }).join('')}</div>`;
          }).join('');
        }
        const shares = arr(data.ledger).filter((entry) => entry.state !== 'void' && obj(entry.metadata).split).sort((a, b) => clean(b.metadata?.pay_rule?.earned_on).localeCompare(clean(a.metadata?.pay_rule?.earned_on))).slice(0, 200);
        return `<div class="fmp-modal-section"><h3${tip(t('shares_tip', 'Each share of a group\u2019s earning paid to them, with their weight out of the group\u2019s total and why.'))}>${esc(t('shares_from_groups', 'Shares of group earnings'))}</h3>
          ${table([{ label:t('earning', 'Earning') }, { label:t('group', 'Group') }, { label:t('weight', 'Weight'), cls:'num' }, { label:t('amount', 'Amount'), cls:'num' }, { label:t('reason', 'Reason') }], shares.map((entry) => {
            const split = obj(entry.metadata.split);
            const weight = split.method === 'rule' ? `${num(split.weight)} / ${num(split.total_weight)}` : `1 / ${num(split.members) || 1}`;
            return `<tr data-divided-entry="${esc(entry.id)}">${td(nameCell(clean(entry.description) || kindLabel(entry.kind), [dateLabel(entry.metadata?.pay_rule?.earned_on), `${t('of', 'of')} ${money(split.line_cents, currency)}`].filter(Boolean).join(' \u00b7 ')), t('earning', 'Earning'), 'lead')}${td(esc(groupName(split.of)), t('group', 'Group'))}${td(esc(weight), t('weight', 'Weight'), 'num')}${td(esc(money(entry.amount_cents, currency)), t('amount', 'Amount'), 'num')}${td(esc(clean(split.reason) || methodText(split)), t('reason', 'Reason'))}</tr>`;
          }), { empty:t('no_shares', 'They have not been paid a share of a group\u2019s earnings.') })}</div>`;
      }
      function draw(){
        const currency = clean(data.earnings?.currency || 'USD');
        const loading = `<div class="fmp-state">${esc(t('loading', 'Loading\u2026'))}</div>`;
        if (panels.paid_by) {
          const setup = obj(data.setup);
          const distribution = obj(setup.distribution_today);
          const split = clean(payee.type) === 'resource_group' ? (clean(distribution.mode) === 'split'
            ? (clean(distribution.method) === 'rule' ? t('split_rule', 'What the group earns is divided among its members by a split rule.') : clean(distribution.method) === 'shares' ? t('split_shares', 'What the group earns is divided among its members by fixed shares.') : t('split_equal', 'What the group earns is divided equally among its members.'))
            : t('as_one', 'The group is paid as one payee.')) : '';
          panels.paid_by.innerHTML = data.loading ? loading : `
            <div class="fmp-modal-section"><h3${tip(t('rules_tip', 'The pay rules in effect today and the layer each comes from. Change how someone is paid in People, Compensation.'))}>${esc(t('pay_rules_today', 'Pay rules in effect today'))}${info(t('rules_tip', 'The pay rules in effect today and the layer each comes from. Change how someone is paid in People, Compensation.'))}</h3>
              ${table([{ label:t('rule', 'Rule') }, { label:t('from', 'From') }, { label:t('settings_used', 'Settings used') }], arr(setup.effective).map((slot) => `<tr>${td(esc(ruleName(slot.rule_id)), t('rule', 'Rule'), 'lead')}${td(esc(originLabel(slot.origin)) + (slot.changed_above ? ` ${pill(t('changed_for_them', 'Changed for them'), 'role')}` : ''), t('from', 'From'))}${td(esc(Object.entries(obj(slot.params)).map(([key, value]) => `${key.replace(/_(cents|bps)$/, '').replace(/_/g, ' ')} ${/_cents$/.test(key) ? money(value, currency) : /_bps$/.test(key) ? `${num(value) / 100}%` : value}`).join(', ') || '\u2014'), t('settings_used', 'Settings used'))}</tr>`), { empty:t('no_rules', 'No pay rule is in effect for them today. Set how they are paid in People, Compensation.') })}
              ${split ? `<p class="fmp-muted">${esc(split)}</p>` : ''}</div>
            <div class="fmp-modal-section"><h3>${esc(t('when_paid', 'When they are paid'))}</h3>
              ${table([{ label:t('earnings', 'Earnings') }, { label:t('schedule', 'Schedule') }, { label:t('chosen_by', 'Chosen by') }], arr(setup.schedule_today).map((row) => `<tr>${td(esc(row.earning_kind === '*' ? t('everything', 'Everything') : kindLabel(row.earning_kind)), t('earnings', 'Earnings'), 'lead')}${td(nameCell(clean(row.schedule_name) || t('missing_schedule', 'A schedule that no longer exists'), [clean(row.timing_basis) ? (clean(row.timing_basis) === 'completed' ? t('when_completed', 'recognized when the job is completed') : t('when_worked', 'recognized when the work is done')) : '', row.clawback_cap_percent === null || row.clawback_cap_percent === undefined ? '' : t('cap', 'clawbacks capped at {percent}% of a check', { percent:num(row.clawback_cap_percent) })].filter(Boolean).join(' \u00b7 ')), t('schedule', 'Schedule'))}${td(esc(originLabel(row.origin)), t('chosen_by', 'Chosen by'))}</tr>`), { empty:t('no_schedule_chosen', 'No pay schedule is chosen for them. Choose the company\u2019s schedule in Settings.') })}</div>`;
        }
        if (panels.results) {
          const units = arr(data.units);
          panels.results.innerHTML = data.loading ? loading : `<div class="fmp-modal-section"><h3${tip(t('results_tip', 'What each pay rule last worked out, one row per record or period it pays. Something that could not be worked out is never paid as zero.'))}>${esc(t('what_rules_worked_out', 'What each rule worked out'))}</h3>
            ${table([{ label:t('rule', 'Rule') }, { label:t('earned_on', 'Earned on') }, { label:t('result', 'Result') }, { label:t('amount', 'Amount'), cls:'num' }], units.slice(0, 200).map((unit) => { const total = arr(unit.lines).reduce((sum, line) => sum + num(line.amount_cents), 0); const failed = unit.status === 'error'; return `<tr>${td(nameCell(ruleName(unit.rule_id), arr(unit.lines).map((line) => clean(line.description)).filter(Boolean).join(', ')), t('rule', 'Rule'), 'lead')}${td(esc(dateLabel(unit.earned_at)), t('earned_on', 'Earned on'))}${td(failed ? `<span class="fmp-reason">${esc(clean(unit.error) || t('could_not', 'Could not be worked out'))}</span>` : unit.status === 'withdrawn' ? pill(t('taken_back', 'Taken back'), 'muted') : pill(t('worked_out', 'Worked out'), 'ok'), t('result', 'Result'))}${td(failed ? '\u2014' : esc(money(total, currency)), t('amount', 'Amount'), 'num')}</tr>`; }), { empty:t('no_results', 'No pay rule has worked out anything for them yet. Refresh earnings once they have a pay setup.') })}</div>`;
        }
        if (panels.divided) panels.divided.innerHTML = data.loading ? loading : dividedHtml(currency);
        if (panels.ledger) {
          const entries = arr(data.ledger).slice().sort((a, b) => clean(b.created_at).localeCompare(clean(a.created_at)));
          const stateLabel = (entry) => entry.state === 'void' ? t('void', 'Void') : entry.state === 'projected' ? (entry.metadata?.review_required ? t('held', 'Held for review') : t('projected', 'Projected')) : num(entry.remaining_cents) === 0 ? t('in_a_run', 'In a pay run') : num(entry.applied_cents) ? t('partly_in_run', 'Partly in a pay run') : t('waiting_run', 'Waiting for a pay run');
          panels.ledger.innerHTML = data.loading ? loading : `<div class="fmp-modal-section"><h3${tip(t('ledger_tip', 'Every earning posted for them. Nothing posted is ever edited: a change is a new entry.'))}>${esc(t('ledger_entries', 'Ledger entries'))}</h3>
            ${table([{ label:t('earning', 'Earning') }, { label:t('kind', 'Kind') }, { label:t('state', 'State') }, { label:t('amount', 'Amount'), cls:'num' }], entries.slice(0, 200).map((entry) => `<tr>${td(nameCell(clean(entry.description) || kindLabel(entry.kind), [clean(entry.project_title), dateLabel(entry.metadata?.pay_rule?.earned_on || entry.eligible_at), entry.metadata?.split?.of ? t('share_of', 'their share of {amount}, split {count} ways', { amount:money(entry.metadata.split.line_cents, entry.currency), count:num(entry.metadata.split.members) }) : '', entry.metadata?.correction ? t('correction_of', 'correction: {before} before, {now} now', { before:money(entry.metadata.correction.posted_cents, entry.currency), now:money(entry.metadata.correction.target_cents, entry.currency) }) : ''].filter(Boolean).join(' \u00b7 ')), t('earning', 'Earning'), 'lead')}${td(esc(entry.subgroup === 'off_cycle' ? t('paid_outside', 'Paid outside a pay run') : kindLabel(entry.kind)), t('kind', 'Kind'))}${td(esc(stateLabel(entry)), t('state', 'State'))}${td(esc(num(entry.amount_cents) < 0 ? minus(entry.amount_cents, entry.currency) : money(entry.amount_cents, entry.currency)), t('amount', 'Amount'), `num${num(entry.amount_cents) < 0 ? ' neg' : ''}`)}</tr>`), { empty:t('no_entries', 'Nothing has been posted for them.') })}</div>`;
        }
        if (panels.projected) {
          const projected = obj(data.projected);
          panels.projected.innerHTML = data.loading ? loading : `<div class="fmp-modal-section"><h3${tip(t('projected_tip', 'What their pay rules say they can expect from work not done yet. Never paid until earned.'))}>${esc(t('projected', 'Projected'))}</h3>
            ${table([{ label:t('work', 'Work') }, { label:t('expected', 'Expected') }, { label:t('amount', 'Amount'), cls:'num' }], [...arr(projected.earnings).map((earning) => `<tr>${td(nameCell(clean(earning.project_title) || clean(earning.record_title) || t('projected', 'Projected'), clean(earning.description)), t('work', 'Work'), 'lead')}${td(esc(earning.expected_on ? dateLabel(earning.expected_on) : t('not_scheduled', 'Not scheduled')), t('expected', 'Expected'))}${td(esc(money(earning.amount_cents, currency)), t('amount', 'Amount'), 'num')}</tr>`), ...arr(projected.unresolved).map((entry) => `<tr>${td(nameCell(clean(entry.project_title) || ruleName(entry.rule_id), clean(entry.reason)), t('work', 'Work'), 'lead')}${td(esc(entry.expected_on ? dateLabel(entry.expected_on) : t('not_scheduled', 'Not scheduled')), t('expected', 'Expected'))}${td('\u2014', t('amount', 'Amount'), 'num')}</tr>`)], { empty:t('nothing_projected', 'Nothing is projected for them.') })}</div>`;
        }
        if (panels.payments) {
          const report = obj(data.earnings);
          panels.payments.innerHTML = data.loading ? loading : paymentsHtml(report);
        }
      }
      const [setup, units, ledger, earnings, projected, rules] = await Promise.all([
        api.pay.setup(state.orgId, payee).catch(() => null),
        api.pay.units(state.orgId, payee).catch(() => []),
        api.ledger.list(state.orgId, { payee_type:payee.type, payee_id:payee.id, limit:1000 }).then((result) => result.entries).catch(() => []),
        api.earnings.forPayee(state.orgId, payee.type, payee.id, { payment_limit:50 }).then((result) => (Array.isArray(result.earnings) ? result.earnings[0] : result.earnings)).catch(() => null),
        can('earnings.projected') ? api.pay.projected(state.orgId, payee).catch(() => null) : null,
        state.rules ? Promise.resolve(state.rules) : api.pay.rules(state.orgId).catch(() => [])
      ]);
      if (divisible) {
        const [splitRules, directory] = await Promise.all([
          api.pay.splitRules(state.orgId).catch(() => []),
          state.directory ? Promise.resolve(state.directory) : api.published.read(state.orgId, 'directory').catch(() => ({ users:[], connections:[], resource_groups:[] }))
        ]);
        state.directory = directory;
        Object.assign(data, { splitRules:arr(splitRules) });
      }
      Object.assign(data, { setup, units, ledger, earnings, projected, rules, loading:false });
      state.rules = rules;
      modal.refreshSummary();
      draw();
    }
    function paymentsTable(report){
      const currency = clean(report.currency || 'USD');
      const statusLabel = { paid:t('paid', 'Paid'), run:t('entered', 'Entered, not paid'), draft:t('in_a_run', 'In a pay run') };
      return table([{ label:t('pay_date', 'Pay date') }, { label:t('schedule', 'Schedule') }, { label:t('status', 'Status') }, { label:t('amount', 'Amount'), cls:'num' }], arr(report.payments).map((payment) => `<tr>${td(esc(dateLabel(payment.pay_date)), t('pay_date', 'Pay date'), 'lead')}${td(esc(clean(payment.schedule?.name)), t('schedule', 'Schedule'))}${td(pill(statusLabel[payment.status] || payment.status, payment.status === 'paid' ? 'ok' : 'neutral'), t('status', 'Status'))}${td(esc(money(payment.net_cents, payment.currency || currency)), t('amount', 'Amount'), 'num')}</tr>`), { empty:t('no_payments', 'No pay run has paid anything yet.') });
    }
    function outsideTable(report){
      const currency = clean(report.currency || 'USD');
      return table([{ label:t('paid_on', 'Paid on') }, { label:t('kind', 'Kind') }, { label:t('reference', 'Reference') }, { label:t('amount', 'Amount'), cls:'num' }], arr(report.off_cycle_payments).map((payment) => `<tr>${td(esc(dateLabel(payment.paid_on)), t('paid_on', 'Paid on'), 'lead')}${td(esc(kindLabel(payment.kind)), t('kind', 'Kind'))}${td(esc(clean(payment.reference) || '\u2014'), t('reference', 'Reference'))}${td(esc(money(payment.amount_cents, payment.currency || currency)), t('amount', 'Amount'), 'num')}</tr>`), { empty:t('none_outside', 'Nothing has been paid outside a pay run.') });
    }
    function paymentsHtml(report){
      return `<div class="fmp-modal-section"><h3>${esc(t('pay_runs', 'Pay runs'))}</h3>${paymentsTable(report)}</div>
        <div class="fmp-modal-section"><h3${tip(t('paid_outside_tip', 'Payments made outside a pay run. The next pay run takes each off, so nothing is paid twice.'))}>${esc(t('paid_outside', 'Paid outside a pay run'))}</h3>${outsideTable(report)}</div>`;
    }

    // -- Review --
    /* Review's cards, each with how many items it holds: all of them on their own, the ones with something in them on Pay runs. */
    function reviewCards(){
      const review = obj(state.data.review);
      const currency = 'USD';
      const unresolved = arr(state.data.unresolved);
      const held = arr(review.held);
      const offCycle = arr(review.off_cycle);
      const payments = arr(state.data.offCycle);
      const finalized = arr(state.data.finalized);
      const reimbursements = arr(state.data.reimbursements?.entries);
      state.rules = arr(state.data.rules).length ? state.data.rules : state.rules;
      const ruleName = (id) => clean(arr(state.rules).find((rule) => rule.id === id)?.name) || clean(id).replace(/_/g, ' ');
      const whyButton = (payee) => can('earnings.why') ? `<button type="button" class="fmp-link" data-why="${esc(payeeKey(payee))}" data-why-name="${esc(payeeName(payee))}">${esc(payeeName(payee))}</button>` : esc(payeeName(payee));
      const errorNote = (key) => state.errors[key] ? `<div class="fmp-note fmp-reason">${esc(state.errors[key])}</div>` : '';
      const waitingWork = finalized.filter((row) => row.pay_state !== 'in_pay_run');
      return [
        { id:'unresolved', count:unresolved.length, html:card({ id:'unresolved', title:t('could_not_work_out', 'Could not be worked out'), tooltip:t('unresolved_tip', 'Earnings a pay rule could not work out at the last refresh. They are not paid as zero: whatever was posted before stays until each is fixed and earnings are refreshed.'), count:unresolved.length,
          actions:button('earnings.refresh', context, { label:t('try_again', 'Refresh earnings'), icon:'fa-rotate', attrs:'data-act="refresh-earnings"' }),
          body:table([{ label:t('person', 'Person') }, { label:t('rule', 'Rule') }, { label:t('why', 'Why') }], unresolved.map((item) => `<tr>${td(whyButton({ ...item.payee, name:item.payee_name }), t('person', 'Person'), 'lead')}${td(nameCell(ruleName(item.rule_id), item.whole_rule ? t('whole_rule', 'The whole rule') : dateLabel(item.earned_at)), t('rule', 'Rule'))}${td(`<span class="fmp-reason">${esc(item.reason)}</span>`, t('why', 'Why'))}</tr>`), { empty:t('all_worked_out', 'Every earning was worked out.') }) + errorNote('unresolved') }) },
        { id:'held', count:held.length, html:card({ id:'held', title:t('held_corrections', 'Corrections held for review'), tooltip:t('held_tip', 'A rule now works out a different amount for something already in a pay run. Accept to count it in the next pay run, or decline to leave what was paid as it is; a declined correction is not raised again.'), count:held.length,
          body:table([{ label:t('person', 'Person') }, { label:t('what', 'What') }, { label:t('before_now', 'Before \u2192 now'), cls:'num' }, { label:t('difference', 'Difference'), cls:'num' }, { label:'', cls:'act' }], held.map((entry) => { const correction = obj(entry.metadata?.correction); return `<tr>${td(whyButton(entry.payee), t('person', 'Person'), 'lead')}${td(nameCell(clean(entry.description) || kindLabel(entry.kind), ruleName(entry.metadata?.pay_rule?.rule_id)), t('what', 'What'))}${td(esc(`${money(correction.posted_cents, entry.currency)} \u2192 ${money(correction.target_cents, entry.currency)}`), t('before_now', 'Before \u2192 now'), 'num')}${td(esc(num(entry.amount_cents) < 0 ? minus(entry.amount_cents, entry.currency) : `+${money(entry.amount_cents, entry.currency)}`), t('difference', 'Difference'), `num${num(entry.amount_cents) < 0 ? ' neg' : ''}`)}${td(`${button('review.accept', context, { label:t('accept', 'Accept'), attrs:`data-accept="${esc(entry.id)}"` })}${button('review.decline', context, { label:t('decline', 'Decline'), tone:'quiet', attrs:`data-decline="${esc(entry.id)}"` })}`, '', 'act')}</tr>`; }), { empty:t('none_held', 'No corrections are waiting for review.') }) }) },
        { id:'back-pay', count:offCycle.length, html:card({ id:'back-pay', title:t('back_pay_offcycle', 'Back pay asked to be paid off-cycle'), tooltip:t('back_pay_tip', 'Corrections for periods already paid whose pay schedule asks for them to be paid outside the normal run. If you pay one outside a pay run, record it: the next pay run then takes it off. Otherwise it is paid on the next pay run.'), count:offCycle.length,
          body:table([{ label:t('person', 'Person') }, { label:t('what', 'What') }, { label:t('amount', 'Amount'), cls:'num' }, { label:'', cls:'act' }], offCycle.map((entry) => `<tr>${td(whyButton(entry.payee), t('person', 'Person'), 'lead')}${td(nameCell(clean(entry.description) || kindLabel(entry.kind), dateLabel(entry.eligible_at)), t('what', 'What'))}${td(esc(money(entry.remaining_cents, entry.currency)), t('amount', 'Amount'), 'num')}${td(button('offcycle.record', context, { label:t('record_paid', 'Record as paid'), attrs:`data-record-for="${esc(payeeKey(entry.payee))}" data-record-kind="${esc(entry.kind)}" data-record-cents="${esc(num(entry.remaining_cents))}"` }), '', 'act')}</tr>`), { empty:t('no_back_pay', 'No back pay is waiting for an off-cycle payment.') }) }) },
        { id:'offcycle', count:payments.length, html:card({ id:'offcycle', title:t('paid_outside', 'Paid outside a pay run'), tooltip:t('offcycle_tip', 'Payments made outside the normal pay run, recorded against the person and the kind of earning. The next pay run on that kind\u2019s schedule takes each off what it pays them, in full up to what it pays; the rest waits for the run after. Nothing already posted is changed.'), count:payments.length,
          actions:button('offcycle.record', context, { label:t('record_payment_short', 'Record a payment'), icon:'fa-plus', attrs:'data-act="record-offcycle"' }),
          body:table([{ label:t('person', 'Person') }, { label:t('paid_on', 'Paid on') }, { label:t('reference', 'Reference') }, { label:t('amount', 'Amount'), cls:'num' }, { label:t('taken_off', 'Taken off'), cls:'num', tooltip:t('taken_off_tip', 'How much pay runs have taken off so far.') }, { label:t('still_to_take_off', 'Still to take off'), cls:'num' }, { label:'', cls:'act' }], payments.map((row) => `<tr>${td(nameCell(payeeName(row.payee), kindLabel(row.kind)), t('person', 'Person'), 'lead')}${td(esc(dateLabel(row.paid_on)), t('paid_on', 'Paid on'))}${td(esc(clean(row.reference) || '\u2014') + (row.note ? ` <span class="fmp-muted"${tip(row.note)}><i class="fas fa-note-sticky"></i></span>` : ''), t('reference', 'Reference'))}${td(esc(money(row.amount_cents, row.currency)), t('amount', 'Amount'), 'num')}${td(esc(money(row.subtracted_cents, row.currency)), t('taken_off', 'Taken off'), 'num')}${td(esc(money(row.waiting_cents, row.currency)), t('still_to_take_off', 'Still to take off'), 'num')}${td(row.status === 'waiting' ? button('offcycle.remove', context, { label:t('remove', 'Remove'), tone:'quiet', attrs:`data-remove-offcycle="${esc(row.id)}"`, tooltip:t('remove_tip', 'Remove a payment recorded by mistake. Only possible before a pay run takes it off.') }) : pill(row.status === 'subtracted' ? t('taken_off_all', 'Taken off') : t('partly', 'Partly taken off'), row.status === 'subtracted' ? 'ok' : 'warn'), '', 'act')}</tr>`), { empty:t('none_outside', 'Nothing has been paid outside a pay run.') }) + errorNote('offCycle') }) },
        { id:'finalized', count:waitingWork.length, html:card({ id:'finalized', title:t('work_to_pay', 'Work orders finalized to be paid'), tooltip:t('work_to_pay_tip', 'Labor lists confirmed as done and marked to be paid at closeout, with the earnings they produced. Not earned yet means earnings have not been refreshed since, or the assignee is not paid by a rule that reads committed labor.'), count:waitingWork.length,
          body:table([{ label:t('work_order', 'Work order') }, { label:t('assignee', 'Assignee') }, { label:t('finalized', 'Finalized') }, { label:t('amount', 'Amount'), cls:'num' }, { label:t('earnings', 'Earnings') }], waitingWork.map((row) => `<tr>${td(nameCell(clean(row.list_title) || t('labor', 'Labor'), clean(row.project_title)), t('work_order', 'Work order'), 'lead')}${td(esc(payeeName(row.assignee)), t('assignee', 'Assignee'))}${td(esc(dateLabel(row.finalized_at)), t('finalized', 'Finalized'))}${td(esc(money(row.total_cents)), t('amount', 'Amount'), 'num')}${td(row.pay_state === 'not_earned' ? pill(t('not_earned', 'Not earned yet'), 'warn') : `${pill(t('earned_waiting', 'Earned, waiting for a pay run'), 'ok')} <span class="fmp-muted">${esc(row.earnings.map((entry) => `${payeeName(entry.payee)} ${money(entry.amount_cents)}`).join(', '))}</span>`, t('earnings', 'Earnings'))}</tr>`), { empty:t('no_work_waiting', 'Every finalized work order is in a pay run.') }) + (finalized.length > waitingWork.length ? `<div class="fmp-note">${esc(t('work_in_runs', '{count} more are already in a pay run.', { count:finalized.length - waitingWork.length }))}</div>` : '') + errorNote('finalized') }) },
        { id:'reimbursements', count:reimbursements.length, html:card({ id:'reimbursements', title:t('reimbursements_waiting', 'Reimbursements waiting to be paid'), tooltip:t('reimbursements_waiting_tip', 'Approved receipt reimbursements set to be paid with payroll and not in a pay run yet. One with no pay schedule is in no pay run until the company\u2019s schedule is chosen.'), count:reimbursements.length,
          body:table([{ label:t('person', 'Person') }, { label:t('for', 'For') }, { label:t('pay_schedule', 'Pay schedule') }, { label:t('amount', 'Amount'), cls:'num' }], reimbursements.map((entry) => `<tr>${td(esc(payeeName(entry.payee)), t('person', 'Person'), 'lead')}${td(nameCell(clean(entry.description) || t('reimbursement', 'Reimbursement'), clean(entry.project_title)), t('for', 'For'))}${td(entry.schedule_id ? esc(scheduleName(entry.schedule_id)) : pill(t('no_schedule', 'No schedule'), 'warn'), t('pay_schedule', 'Pay schedule'))}${td(esc(money(entry.remaining_cents, entry.currency || currency)), t('amount', 'Amount'), 'num')}</tr>`), { empty:t('no_reimbursements_waiting', 'No approved reimbursement is waiting to be paid.') }) + errorNote('reimbursements') }) }
      ];
    }
    function reviewView(){ return reviewCards().map((entry) => entry.html).join(''); }
    function scheduleName(id){ return clean(arr(state.data.dashboard?.schedules).find((schedule) => schedule.id === id)?.name) || t('pay_schedule', 'Pay schedule'); }

    // -- Timesheets --
    /*
     * One view (docs/architecture/timesheets.md): who worked how long, what needs approval and, where pay is on, what
     * approved hours are worth, above the shifts themselves. The same view is Payroll's Timesheets tab and the
     * Timesheets app; which parts show follows the organization's switches (ACTIONS), never which app it is in.
     */
    /*
     * Every shift waiting on a decision is "Needs approval", whatever its approval state is called: plain pending, or a
     * state another part of the time clock adds (a clock-out someone claimed after forgetting to clock out). Such a
     * state shows its reason beside the pill (`approval_reason`, else the state's own words), so one filter is the one
     * place anything waiting for a manager is found.
     */
    const SETTLED_APPROVAL = new Set(['approved', 'rejected']);
    // approval_status clock_out_review: the end time is being settled (stopTimesCard, docs/architecture/time-clock-edge-cases.md).
    const stopReason = (shift) => { if (clean(shift.approval_status) !== 'clock_out_review') return ''; const review = obj(shift.clock_out_review); return review.claimed_out_at ? t('ts_reason_claimed', 'Says they stopped at {time} (forgot to clock out)', { time:timeLabel(review.claimed_out_at) }) : t('ts_reason_auto', 'Clocked out automatically; end time to decide'); };
    const approvalOf = (shift) => clean(shift.approval_status) || 'pending';
    // Plain states: pending, and `active`, which some writers store while the shift is still open.
    const awaitsOther = (shift) => !SETTLED_APPROVAL.has(approvalOf(shift)) && !['pending', 'active'].includes(approvalOf(shift));
    const statusOfShift = (shift) => awaitsOther(shift) ? 'pending' : clean(shift.status) === 'active' ? 'active' : approvalOf(shift);
    const approvalReason = (shift) => awaitsOther(shift) ? clean(shift.approval_reason) || stopReason(shift) || approvalOf(shift).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '';
    function shiftsInScope(){
      const search = state.ts.search.toLowerCase();
      return arr(state.data.timesheets?.timesheets).filter((shift) => !search || `${clean(shift.user?.name)} ${clean(shift.project?.title)}`.toLowerCase().includes(search));
    }
    function peopleOf(rows){
      const people = new Map();
      for (const shift of rows) {
        const id = clean(shift.user_id || shift.user?.id);
        if (!id) continue;
        const person = people.get(id) || { id, name:clean(shift.user?.name) || id, approved:0, pending:0, pendingCount:0, active:false, rejected:0 };
        const status = statusOfShift(shift);
        if (status === 'active') person.active = true;
        else if (status === 'approved') person.approved += num(shift.worked_seconds);
        else if (status === 'pending') { person.pending += num(shift.worked_seconds); person.pendingCount += 1; }
        else if (status === 'rejected') person.rejected += 1;
        people.set(id, person);
      }
      return [...people.values()].sort((a, b) => b.pendingCount - a.pendingCount || a.name.localeCompare(b.name));
    }
    function weekLabel(){
      const from = state.ts.from, through = state.ts.through;
      return from && through ? `${dateLabel(from)} \u2013 ${dateLabel(through)}` : '';
    }
    function payOf(userId){ return arr(obj(state.data.timesheets?.pay).people).find((row) => clean(row.user_id) === userId) || null; }
    function payCell(person, pay){
      if (state.data.timesheets?.payError) return `<span class="fmp-muted">\u2014</span>`;
      if (!pay) return `<span class="fmp-muted">\u2026</span>`;
      const problems = arr(pay.unresolved);
      if (problems.length) return `<span class="fmp-reason"${tip(problems.map((problem) => `${clean(problem.rule_name)}: ${clean(problem.reason)}`).join('\n'))}><i class="fas fa-triangle-exclamation" aria-hidden="true"></i> ${esc(clean(problems[0].reason) || t('ts_not_worked_out', 'Could not be worked out'))}</span>`;
      if (!pay.worked_out) return person.approved > 0 ? pill(t('ts_no_hourly_pay', 'No hourly pay set up'), 'warn', t('ts_no_hourly_pay_tip', 'Nothing in their pay prices clocked hours yet. Set their hourly rate on their Compensation tab in People.')) : '<span class="fmp-muted">\u2014</span>';
      return esc(money(pay.earned_cents, pay.currency));
    }
    function owedCell(pay){
      if (!pay || !pay.worked_out) return '<span class="fmp-muted">\u2014</span>';
      return `<b>${esc(money(pay.owed_cents, pay.currency))}</b>${pay.last_paid_on ? `<small class="fmp-sub-line">${esc(t('ts_last_paid', 'Last paid {date}', { date:dateLabel(pay.last_paid_on) }))}</small>` : ''}`;
    }
    /*
     * How often hours are paid. Pay rules post an earning to the pay schedule that pays it, so with none chosen nothing
     * is worked out. Payroll chooses it in its settings; where Timesheets pays hours itself it is chosen here, written
     * with Payroll's own writers (a pay schedule, and the organization's choice of it for hourly earnings).
     */
    const PAY_EVERY = [
      ['weekly', 'ts_pay_weekly', 'Every week, on Friday', { frequency:'weekly', weekday:5 }],
      ['biweekly', 'ts_pay_biweekly', 'Every two weeks, on Friday', { frequency:'biweekly', weekday:5 }],
      ['semi_monthly', 'ts_pay_semi_monthly', 'Twice a month, on the 15th and the last day', { frequency:'semi_monthly', days:[15, -1] }],
      ['monthly', 'ts_pay_monthly', 'Every month, on the last day', { frequency:'monthly', day:-1 }]
    ];
    function hoursScheduleChosen(){
      const config = state.data.timesheets?.payConfig;
      if (!config) return true;
      return arr(config.schedule_choices).some((choice) => ['*', 'hourly'].includes(clean(choice.earning_kind) || '*') && (!clean(choice.effective_through) || clean(choice.effective_through) >= today));
    }
    function payEveryStrip(){
      if (!can('timesheets.mark_paid') || hoursScheduleChosen()) return '';
      return `<div class="fmp-steps fmp-steps-inset"><p><strong>${esc(t('ts_pay_every_title', 'How often do you pay for hours?'))}</strong> ${esc(t('ts_pay_every_note', 'Pay for approved hours is worked out by pay period, so amounts show once you choose.'))}</p>
        <div class="fmp-steps-actions">${kit().select({ name:'pay_every', value:'weekly', options:PAY_EVERY.map(([value, key, fallback]) => ({ value, label:t(key, fallback) })), label:t('ts_pay_every_title', 'How often do you pay for hours?'), attrs:'data-ts-pay-every' })}${button('timesheets.mark_paid', context, { label:t('save', 'Save'), attrs:'data-ts-pay-every-save' })}</div></div>`;
    }
    async function choosePayEvery(value){
      const [, key, fallback, recurrence] = PAY_EVERY.find((entry) => entry[0] === value) || PAY_EVERY[0];
      const friday = addDays(mondayOf(today), 4);
      await perform(t('ts_pay_every_saved', 'Pay period saved'), async () => {
        const schedule = await window.PayrollAPI.schedules.create(state.orgId, { name:t(key, fallback), recurrence:{ ...recurrence, ...(recurrence.frequency === 'biweekly' ? { anchor_date:friday } : {}) }, timezone:Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' });
        const subject = { type:'organization', id:state.orgId };
        const current = obj(await window.PayrollAPI.pay.default(state.orgId, subject).catch(() => ({})));
        const pick = (value, keys) => Object.fromEntries(keys.filter((name) => value[name] !== undefined && value[name] !== null && value[name] !== '').map((name) => [name, value[name]]));
        await window.PayrollAPI.pay.saveDefault(state.orgId, {
          subject,
          entries:arr(current.entries).map((entry) => pick(obj(entry), ['kind', 'plan_id', 'rule_id', 'params', 'replacement_rule_id', 'effective_from', 'effective_through', 'note'])),
          ...(arr(current.distribution).length ? { distribution:current.distribution } : {}),
          // Every hour not yet paid is paid on it, however long ago it was worked.
          schedules:[...arr(current.schedules).map((choice) => pick(obj(choice), ['effective_from', 'effective_through', 'earning_kind', 'schedule_id', 'timing_basis', 'clawback_cap_percent', 'note'])), { effective_from:'2000-01-01', earning_kind:'hourly', schedule_id:clean(obj(schedule.schedule).id) }],
          ...(num(current.revision) ? { expected_revision:num(current.revision) } : {})
        });
        payRefreshed.clear();
        await refreshPay(peopleOf(shiftsInScope()).map((person) => person.id));
      }, t('ts_pay_every_saved', 'Pay period saved'));
    }
    function peopleCard(rows){
      const people = peopleOf(rows);
      const showPay = can('timesheets.pay');
      const markPaid = can('timesheets.mark_paid');
      const pays = people.map((person) => payOf(person.id));
      const owedTotal = pays.reduce((sum, pay) => sum + (pay?.worked_out && !arr(pay.unresolved).length ? num(pay.owed_cents) : 0), 0);
      const currency = clean(pays.find(Boolean)?.currency || 'USD');
      const owing = people.filter((person, index) => pays[index]?.worked_out && num(pays[index].owed_cents) > 0);
      const columns = [
        { label:t('person', 'Person') },
        { label:t('ts_approved_hours', 'Approved'), cls:'num', tooltip:t('ts_approved_hours_tip', 'Hours approved in these dates.') },
        { label:t('needs_approval', 'Needs approval'), cls:'num' },
        ...(showPay ? [
          { label:t('ts_earned', 'Earned'), cls:'num', tooltip:t('ts_earned_tip', 'What their pay rules make of approved hours in these dates. A weekly rule counts a week on its last day, so choose whole weeks.') },
          { label:t('ts_owed', 'Owed for hours'), cls:'num', tooltip:t('ts_owed_tip', 'Earned for hours and not paid yet, whenever it was earned.') }
        ] : []),
        { label:'', cls:'act' }
      ];
      const body = people.map((person, index) => {
        const pay = pays[index];
        const selected = state.ts.person === person.id;
        const actions = [
          person.pendingCount ? button('timesheets.approve', context, { label:t('ts_approve_count', 'Approve {count}', { count:person.pendingCount }), attrs:`data-ts-approve-person="${esc(person.id)}"`, tooltip:t('ts_approve_person_tip', 'Approve every shift of theirs that needs approval in these dates.') }) : '',
          markPaid && pay?.worked_out && !arr(pay.unresolved).length && num(pay.owed_cents) > 0 ? button('timesheets.mark_paid', context, { label:t('ts_mark_paid', 'Mark paid'), tone:'quiet', attrs:`data-ts-mark-paid="${esc(person.id)}"`, tooltip:t('ts_mark_paid_tip', 'Record that you paid what they are owed for hours.') }) : ''
        ].join('');
        return `<tr data-ts-person="${esc(person.id)}" data-open tabindex="0" class="${selected ? 'fmp-selected' : ''}" aria-selected="${selected}">
          ${td(nameCell(person.name, person.active ? t('on_the_clock', 'On the clock') : person.rejected ? t('ts_rejected_count', '{count} rejected', { count:person.rejected }) : ''), t('person', 'Person'), 'lead')}
          ${td(esc(hours(person.approved)), t('ts_approved_hours', 'Approved'), 'num')}
          ${td(person.pendingCount ? `<span class="fmp-warn-text">${esc(hours(person.pending))}</span>` : '<span class="fmp-muted">\u2014</span>', t('needs_approval', 'Needs approval'), 'num')}
          ${showPay ? td(payCell(person, pay), t('ts_earned', 'Earned'), 'num') + td(owedCell(pay), t('ts_owed', 'Owed for hours'), 'num') : ''}
          ${td(actions, '', 'act')}
        </tr>`;
      });
      const approvedTotal = people.reduce((sum, person) => sum + person.approved, 0);
      const actions = [
        showPay && can('timesheets.refresh_pay') ? button('timesheets.refresh_pay', context, { label:t('ts_refresh_pay', 'Refresh pay'), tone:'quiet', icon:'fa-rotate', attrs:'data-ts-refresh-pay', tooltip:t('ts_refresh_pay_tip', 'Work out everyone\u2019s pay again from their pay rules and the approved hours.') }) : '',
        markPaid && owing.length > 1 ? button('timesheets.mark_paid', context, { label:t('ts_mark_all_paid', 'Mark all paid ({amount})', { amount:money(owedTotal, currency) }), icon:'fa-check-double', attrs:'data-ts-mark-all-paid' }) : ''
      ].join('');
      const payNote = showPay && !markPaid && can('timesheets.pay') && feature('payroll.pay_runs')
        ? `<div class="fmp-note">${esc(t('ts_paid_in_runs', 'What is owed is paid in Payroll\u2019s pay runs.'))} ${allows('view.runs', context) ? `<button type="button" class="fmp-link" data-ts-open-runs>${esc(t('ts_open_pay_runs', 'Open pay runs'))}</button>` : ''}</div>`
        : '';
      return card({ id:'timesheet-people', title:t('ts_people', 'People'), tooltip:t('ts_people_tip', 'Hours by person for these dates. Choose a person to see only their shifts.'),
        count:`${people.length} \u00b7 ${hours(approvedTotal)}${showPay && owedTotal ? ` \u00b7 ${t('ts_owed_short', '{amount} owed', { amount:money(owedTotal, currency) })}` : ''}`,
        actions,
        body:payEveryStrip() + table(columns, body, { empty:t('no_shifts', 'No shifts in these dates.'), label:t('ts_people', 'People') }) + payNote + (state.data.timesheets?.payError ? `<div class="fmp-note fmp-reason">${esc(state.data.timesheets.payError)}</div>` : '') });
    }
    /*
     * Forgotten clock-outs (docs/architecture/time-clock-edge-cases.md). A shift the person did not clock out of on
     * time carries `clock_out_review`; while it is open the shift cannot be approved. The approver takes the time the
     * person says they stopped, sets another, or keeps the time the clock recorded (with a note for the person).
     */
    const stopTimeOpen = (shift) => clean(obj(shift.clock_out_review).status) === 'open';
    function shiftFlagPills(shift){
      const review = obj(shift.clock_out_review);
      const status = clean(review.status);
      const parts = [];
      if (shift.overnight) parts.push(pill(clean(shift.status) === 'active' ? t('ts_open_days', 'Open {count} days', { count:Math.max(1, num(shift.days_open)) }) : t('ts_overnight', 'Overnight'), 'warn', clean(shift.status) === 'active' ? t('ts_open_days_tip', 'Clocked in on an earlier day and still not clocked out.') : t('ts_overnight_tip', 'This shift ends on a later day than it started.'), 'fa-moon'));
      if (status === 'open') parts.push(pill(review.claimed_out_at ? t('ts_stop_claimed', 'Says stopped {time}', { time:timeLabel(review.claimed_out_at) }) : t('ts_auto_out', 'Clocked out automatically'), 'danger', t('ts_stop_open_tip', 'Not clocked out on time. Decide when it ended before approving it.'), 'fa-clock'));
      else if (status === 'accepted') parts.push(pill(t('ts_stop_accepted', 'Stop time from location'), 'role', clean(obj(review.evidence).reason) === 'device_tap' ? t('ts_stop_device_tip', 'The phone recorded this clock-out offline; it arrived after the clock had closed the shift.') : t('ts_stop_accepted_tip', 'They said when they stopped and the location tracker showed them leaving then.'), 'fa-location-dot'));
      else if (status === 'approved' || status === 'rejected') parts.push(pill(status === 'approved' ? t('ts_stop_approved', 'End time settled') : t('ts_stop_kept', 'Recorded end kept'), 'role', clean(review.decision_note), 'fa-clock'));
      return parts.length ? ` ${parts.join(' ')}` : '';
    }
    function stopEvidenceText(review){
      const evidence = obj(review.evidence);
      if (evidence.result === 'supports') return t('ts_ev_supports', 'Location shows them leaving the job at {time}.', { time:timeLabel(evidence.last_at_work_at || review.claimed_out_at) });
      if (evidence.reason === 'at_work_later') return t('ts_ev_later', 'Location shows them still at the job at {time}.', { time:timeLabel(evidence.last_at_work_at) });
      if (evidence.reason === 'left_earlier') return t('ts_ev_earlier', 'Location shows them leaving the job at {time}.', { time:timeLabel(evidence.first_away_at) });
      return review.claimed_out_at ? t('ts_ev_none', 'No location to check this against.') : '';
    }
    function stopTimesCard(shifts){
      const open = shifts.filter(stopTimeOpen);
      if (!open.length) return '';
      const rows = open.map((shift) => {
        const review = obj(shift.clock_out_review);
        const name = clean(shift.user?.name) || clean(shift.user_id);
        const what = review.claimed_out_at
          ? t('ts_stop_claim_line', '{name} was clocked out at {recorded} but says they stopped at {claimed} (forgot to clock out).', { name, recorded:timeLabel(review.recorded_out_at), claimed:timeLabel(review.claimed_out_at) })
          : t('ts_stop_auto_line', '{name} was clocked out automatically at {recorded}, {hours} hours after clocking in, and has not said when they stopped.', { name, recorded:timeLabel(review.recorded_out_at), hours:num(review.auto_clock_out_hours) });
        const detail = [dateLabel(shift.clocked_in_at, { weekday:true }) + ` \u00b7 ${t('ts_clocked_in_at', 'In {time}', { time:timeLabel(shift.clocked_in_at) })}`, clean(review.claimed_note) ? `\u201c${clean(review.claimed_note)}\u201d` : '', stopEvidenceText(review)].filter(Boolean).join(' \u00b7 ');
        return `<tr data-shift="${esc(shift.id)}">${td(`<div class="fmp-stop-what">${esc(what)}</div><div class="fmp-muted">${esc(detail)}</div>`, t('ts_stop_time', 'End time'), 'lead')}${td([
          review.claimed_out_at ? button('timesheets.correct', context, { label:t('ts_approve_time', 'Approve {time}', { time:timeLabel(review.claimed_out_at) }), attrs:`data-ts-stop-approve="${esc(shift.id)}"` }) : '',
          button('timesheets.correct', context, { label:review.claimed_out_at ? t('ts_edit_approve', 'Edit and approve') : t('ts_set_end', 'Set end time'), tone:'quiet', attrs:`data-ts-stop="${esc(shift.id)}"` }),
          button('timesheets.correct', context, { label:t('ts_keep_time', 'Keep {time}', { time:timeLabel(review.recorded_out_at) }), tone:'quiet', attrs:`data-ts-stop-keep="${esc(shift.id)}"`, tooltip:t('ts_keep_time_tip', 'Reject their stop time and keep the time the clock recorded. Say why; they are told.') })
        ].join(''), '', 'act')}</tr>`;
      });
      return card({ id:'stop-times', title:t('ts_stop_times', 'End times to decide'), tooltip:t('ts_stop_times_tip', 'Shifts not clocked out on time. Each waits here until you settle when it ended; until then it cannot be approved or paid.'), count:open.length,
        body:table([{ label:t('ts_stop_time', 'End time') }, { label:'', cls:'act' }], rows, { label:t('ts_stop_times', 'End times to decide') }) });
    }

    function timesheetsView(){
      const all = can('timesheets.all');
      const scoped = shiftsInScope();
      const rows = all && state.ts.person ? scoped.filter((shift) => clean(shift.user_id || shift.user?.id) === state.ts.person) : scoped;
      const shown = rows.filter((shift) => state.ts.status === 'all' || statusOfShift(shift) === state.ts.status);
      const counts = rows.reduce((total, shift) => { total[statusOfShift(shift)] = (total[statusOfShift(shift)] || 0) + 1; return total; }, {});
      const segments = [['pending', t('needs_approval', 'Needs approval')], ['approved', t('approved', 'Approved')], ['rejected', t('rejected', 'Rejected')], ['active', t('on_the_clock', 'On the clock')], ['all', t('all', 'All')]];
      const statusPill = (shift) => ({ active:pill(t('on_the_clock', 'On the clock'), 'role'), pending:pill(t('needs_approval', 'Needs approval'), 'warn') + (approvalReason(shift) ? ` <small class="fmp-muted" data-ts-approval-reason>${esc(approvalReason(shift))}</small>` : ''), approved:pill(t('approved', 'Approved'), 'ok'), rejected:pill(t('rejected', 'Rejected'), 'danger') })[statusOfShift(shift)] || '';
      // Far from the job is the organization's own distance (crew.far_from_job_meters), worked out on the server (shift.far_from_job).
      const where = (shift) => { const location = obj(shift.clock_in_location); if (location.status !== 'captured') return `<span class="fmp-muted"${tip(t('no_location_tip', 'No location was recorded when they clocked in.'))}><i class="fas fa-location-crosshairs"></i></span>`; const meters = num(location.distance_to_project_meters); const far = obj(shift.far_from_job).clock_in_meters != null; return location.distance_to_project_meters === undefined || location.distance_to_project_meters === null ? '' : `<span class="${far ? 'fmp-reason' : 'fmp-muted'}"${tip(far ? t('ts_far_tip', 'They clocked in this far from the project. Check the shift before approving it.') : t('distance_tip', 'How far from the project they clocked in.'))}>${far ? '<i class="fas fa-triangle-exclamation" aria-hidden="true"></i> ' : ''}${meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`}</span>`; };
      // Approving all shown approves plain pending shifts only; a shift waiting on something else (a claimed clock-out) is decided on its own.
      const pendingClosed = shown.filter((shift) => statusOfShift(shift) === 'pending' && !awaitsOther(shift) && clean(shift.status) === 'closed' && !stopTimeOpen(shift));
      const personColumn = all && !state.ts.person;
      const extActions = (shift) => shiftExtensionActions(shift, all).map((action) => `<button type="button" class="pp-btn quiet" data-ts-ext-action="${esc(action.id)}" data-ts-ext-shift="${esc(shift.id)}"${action.tooltip ? tip(clean(action.tooltip)) : ''}>${action.icon ? `<i class="fas ${esc(action.icon)}" aria-hidden="true"></i>` : ''}${esc(action.label)}</button>`).join('');
      const actionsColumn = all || shown.some((shift) => shiftExtensionActions(shift, all).length);
      const views = availableViews(all);
      const extView = state.ts.view !== 'shifts' ? views.find((view) => view.id === state.ts.view) || null : null;
      const columns = [...(personColumn ? [{ label:t('person', 'Person') }] : []), { label:t('day', 'Day') }, { label:t('in_out', 'In \u2013 out') }, { label:t('break', 'Break'), cls:'num' }, { label:t('worked', 'Worked'), cls:'num' }, { label:t('project', 'Project') }, { label:t('where', 'Where') }, { label:t('status', 'Status') }, ...(actionsColumn ? [{ label:'', cls:'act' }] : [])];
      const body = shown.map((shift) => `<tr data-shift="${esc(shift.id)}">
        ${personColumn ? td(nameCell(clean(shift.user?.name) || clean(shift.user_id), clean(shift.manager_note)), t('person', 'Person'), 'lead') : ''}
        ${td(personColumn ? esc(dateLabel(shift.clocked_in_at, { weekday:true })) : nameCell(dateLabel(shift.clocked_in_at, { weekday:true }), clean(shift.manager_note)), t('day', 'Day'), personColumn ? '' : 'lead')}
        ${td(esc(`${timeLabel(shift.clocked_in_at)} \u2013 ${shift.clocked_out_at ? timeLabel(shift.clocked_out_at) : t('now', 'now')}`) + (shift.corrected ? ` ${pill(t('corrected', 'Corrected'), 'role', t('corrected_tip', 'A manager changed the times.'))}` : '') + shiftFlagPills(shift), t('in_out', 'In \u2013 out'))}
        ${td(esc(hours(shift.break_seconds)), t('break', 'Break'), 'num')}
        ${td(clean(shift.status) === 'closed' ? `<b>${esc(hours(shift.worked_seconds))}</b>` : '\u2014', t('worked', 'Worked'), 'num')}
        ${td(esc(clean(shift.project?.title) || '\u2014'), t('project', 'Project'))}
        ${td(where(shift), t('where', 'Where'))}
        ${td(statusPill(shift), t('status', 'Status'))}
        ${actionsColumn ? td((all && clean(shift.status) === 'closed' ? [stopTimeOpen(shift) ? button('timesheets.correct', context, { label:t('ts_decide_stop', 'Decide end time'), attrs:`data-ts-stop="${esc(shift.id)}"`, tooltip:t('ts_decide_stop_tip', 'This shift was not clocked out on time. Settle when it ended before approving it.') }) : statusOfShift(shift) !== 'approved' ? button('timesheets.approve', context, { label:t('approve', 'Approve'), attrs:`data-ts-approve="${esc(shift.id)}"` }) : '', button('timesheets.correct', context, { label:t('fix', 'Fix'), tone:'quiet', attrs:`data-ts-edit="${esc(shift.id)}"`, tooltip:t('fix_tip', 'Correct the clock times or the break.') }), statusOfShift(shift) !== 'rejected' ? button('timesheets.reject', context, { label:t('reject', 'Reject'), tone:'quiet', attrs:`data-ts-reject="${esc(shift.id)}"` }) : ''].join('') : '') + extActions(shift), '', 'act') : ''}
      </tr>`);
      const workedTotal = shown.reduce((sum, shift) => sum + (clean(shift.status) === 'closed' ? num(shift.worked_seconds) : 0), 0);
      const person = state.ts.person ? peopleOf(scoped).find((entry) => entry.id === state.ts.person) : null;
      const title = person ? t('ts_shifts_of', 'Shifts: {name}', { name:person.name }) : all ? t('ts_shifts', 'Shifts') : t('your_timesheets', 'Your timesheets');
      return `<div class="fmp-bar">
          <div class="fmp-week" role="group" aria-label="${esc(t('ts_dates', 'Dates'))}">
            <button type="button" class="pp-btn quiet" data-ts-week="-1" aria-label="${esc(t('ts_earlier_week', 'A week earlier'))}"${tip(t('ts_earlier_week', 'A week earlier'))}><i class="fas fa-chevron-left" aria-hidden="true"></i></button>
            <button type="button" class="pp-btn quiet fmp-week-label" data-ts-week="0"${tip(t('ts_this_week_tip', 'Back to this week and last week'))}>${esc(weekLabel())}</button>
            <button type="button" class="pp-btn quiet" data-ts-week="1" aria-label="${esc(t('ts_later_week', 'A week later'))}"${tip(t('ts_later_week', 'A week later'))}><i class="fas fa-chevron-right" aria-hidden="true"></i></button>
          </div>
          <label class="fmp-date">${esc(t('from', 'From'))}<input class="pp-input" type="date" data-ts-from value="${esc(state.ts.from)}"></label>
          <label class="fmp-date">${esc(t('to', 'To'))}<input class="pp-input" type="date" data-ts-through value="${esc(state.ts.through)}"></label>
          ${all ? `<label class="pp-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-ts-search placeholder="${esc(t('search_people', 'Search people or projects'))}" value="${esc(state.ts.search)}" aria-label="${esc(t('search_people', 'Search people or projects'))}"></label>` : ''}
          ${all ? branchControl() : ''}
        </div>
        ${all && state.ts.status === 'pending' ? '<div data-ts-claims-slot></div>' : ''}
        ${all ? peopleCard(scoped) : ''}
        ${all ? stopTimesCard(scoped) : ''}
        ${card({ id:'timesheets', title, tooltip:all ? t('timesheets_tip', 'Approving, fixing or rejecting a shift changes the time clock; each person\u2019s pay rules price approved hours at the next earnings refresh. A change to a shift already paid comes out as a correction.') : t('your_timesheets_tip', 'Your clocked shifts and whether each was approved.'), count:`${shown.length} \u00b7 ${hours(workedTotal)}`,
          actions:[
            views.length ? `<div class="pp-seg" role="group" aria-label="${esc(t('ts_view', 'View'))}">${[{ id:'shifts', label:t('ts_list', 'List'), icon:'fa-list' }, ...views].map((view) => `<button type="button" data-ts-view="${esc(view.id)}" aria-pressed="${(extView ? extView.id : 'shifts') === view.id}">${view.icon ? `<i class="fas ${esc(view.icon)}" aria-hidden="true"></i> ` : ''}${esc(clean(view.label) || view.id)}</button>`).join('')}</div>` : '',
            person ? `<button type="button" class="pp-btn quiet" data-ts-person-clear><i class="fas fa-xmark" aria-hidden="true"></i>${esc(t('ts_everyone', 'Everyone'))}</button>` : '',
            `<div class="pp-seg" role="group" aria-label="${esc(t('show', 'Show'))}">${segments.map(([id, label]) => `<button type="button" data-ts-status="${esc(id)}" aria-pressed="${state.ts.status === id}">${esc(label)}${id !== 'all' && counts[id] ? ` <span class="pp-seg-count">${counts[id]}</span>` : ''}</button>`).join('')}</div>`,
            all && pendingClosed.length && state.ts.status === 'pending' ? button('timesheets.approve', context, { label:t('approve_all_shown', 'Approve all {count} shown', { count:pendingClosed.length }), icon:'fa-check-double', attrs:'data-ts-approve-all' }) : ''
          ].join(''),
          body:extView ? '<div class="fmp-ext-view" data-ts-ext-view></div>' : table(columns, body, { empty:state.errors.timesheets || t('no_shifts', 'No shifts in these dates.'), label:t('timesheets', 'Timesheets') }) })}`;
    }

    // -- Earnings (payees) --
    function payeesView(){
      const dashboard = obj(state.data.dashboard);
      const currency = clean(dashboard.schedules?.[0]?.currency || 'USD');
      const people = new Map();
      for (const occurrence of arr(dashboard.upcoming)) {
        for (const item of [...arr(occurrence.employees), ...arr(occurrence.subcontractors)]) {
          const key = payeeKey(item.payee);
          const row = people.get(key) || { payee:item.payee, owed:0, projectedLedger:0, next:'', bills:paidThroughOf(item) === 'payables', terms:termsOf(item) };
          row.owed += num(item.accrued?.net_cents);
          row.projectedLedger += num(item.projected?.net_cents);
          if (!row.next || clean(occurrence.pay_date) < row.next) row.next = clean(occurrence.pay_date);
          people.set(key, row);
        }
      }
      const projected = state.projected?.value;
      for (const row of arr(projected?.payees)) {
        const key = payeeKey(row.payee);
        const entry = people.get(key) || { payee:{ ...row.payee, name:row.payee_name }, owed:0, projectedLedger:0, next:'' };
        entry.projected = num(row.total_cents); entry.expected = clean(row.next_expected_on); entry.projectedUnresolved = num(row.unresolved_count);
        if (!clean(entry.payee.name)) entry.payee = { ...entry.payee, name:row.payee_name };
        people.set(key, entry);
      }
      const search = state.payeeSearch.toLowerCase();
      const list = [...people.values()].filter((row) => !search || payeeName(row.payee).toLowerCase().includes(search)).sort((a, b) => payeeName(a.payee).localeCompare(payeeName(b.payee)));
      const projectedCell = (row) => !projected ? '' : row.projectedUnresolved && !row.projected ? `<span class="fmp-reason"${tip(t('projection_unresolved_tip', 'Some projected earnings could not be worked out. Open Why for the reasons.'))}>${esc(t('not_worked_out', 'Not worked out'))}</span>` : esc(money(row.projected || 0, currency));
      const totalOwed = list.reduce((sum, row) => sum + row.owed, 0), totalProjected = list.reduce((sum, row) => sum + num(row.projected), 0);
      return `<div class="fmp-bar"><label class="pp-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-payee-search placeholder="${esc(t('search_people_only', 'Search people'))}" value="${esc(state.payeeSearch)}" aria-label="${esc(t('search_people_only', 'Search people'))}"></label>${branchControl()}<span class="fmp-bar-fill"></span>
          ${can('earnings.projected') && !projected ? `<button type="button" class="pp-btn" data-act="load-projected"${tip(t('projected_all_tip', 'Work out what everyone\u2019s pay rules project from work not done yet. Nothing is posted.'))}><i class="fas fa-chart-line" aria-hidden="true"></i>${esc(state.projected?.loading ? t('working_out', 'Working it out\u2026') : t('show_projected', 'Show projected'))}</button>` : ''}
        </div>
        <div class="fmp-stats">${stat({ label:t('owed_upcoming', 'Owed in the next two months'), value:money(totalOwed, currency), sub:t('people_count', '{count} people', { count:list.length }) })}${projected ? stat({ label:t('projected', 'Projected'), value:money(totalProjected, currency), sub:t('from_work_not_done', 'From work not done yet'), tooltip:t('projected_tip_all', 'What everyone\u2019s pay rules project from labor committed or assigned and not done yet. Never paid until earned.') }) : ''}</div>
        ${card({ id:'payees', title:t('earnings_by_person', 'Earnings by person'), tooltip:t('earnings_by_person_tip', 'What each person is owed on the upcoming pay runs and, when shown, projected to earn. Open someone to see why.'), count:list.length,
          body:`${table([{ label:t('person', 'Person') }, { label:t('paid_as', 'Paid as') }, { label:t('next_pay_date', 'Next pay date') }, { label:t('owed', 'Owed'), cls:'num', tooltip:t('owed_tip', 'Earned and not paid yet, after anything paid outside a pay run.') }, ...(projected ? [{ label:t('projected', 'Projected'), cls:'num' }] : [])], list.map((row) => `<tr data-open="why" data-why="${esc(payeeKey(row.payee))}" data-why-name="${esc(payeeName(row.payee))}" tabindex="0">${td(nameCell(payeeName(row.payee)), t('person', 'Person'), 'lead')}${td(esc(row.bills ? t('paid_as_bills', '{who}, bills ({terms})', { who:paidAs(row.payee), terms:termsLabel(row.terms).toLowerCase() }) : paidAs(row.payee)), t('paid_as', 'Paid as'))}${td(esc(row.next ? dateLabel(row.next) : '\u2014'), t('next_pay_date', 'Next pay date'))}${td(`<b>${esc(money(row.owed, currency))}</b>`, t('owed', 'Owed'), 'num')}${projected ? td(projectedCell(row), t('projected', 'Projected'), 'num') : ''}</tr>`), { empty:t('nobody_owed', 'Nobody is owed anything on the upcoming pay runs.') })}
          ${projected?.truncated ? `<div class="fmp-note">${esc(t('projected_truncated', 'Projected for the first {count} people only.', { count:arr(projected.payees).length }))}</div>` : ''}${projected?.hidden_payee_count ? hiddenNote(projected.hidden_payee_count) : ''}` })}`;
    }

    // -- History --
    function historyView(){
      const batches = arr(state.data.batches);
      const rows = batches.map((batch) => {
        const status = runStatus(null, batch);
        return `<tr data-open="history" data-batch="${esc(batch.id)}" tabindex="0">${td(nameCell(dateLabel(batch.pay_date, { weekday:true, year:true }), clean(batch.run_type) === 'off_cycle' ? t('off_cycle_run', 'Off-cycle pay run') : scheduleNameOf(batch)), t('pay_date', 'Pay date'), 'lead')}${td(esc(`${dateLabel(batch.period_start)} \u2013 ${dateLabel(batch.period_end)}`), t('period', 'Period'), 'hide-sm')}${td(esc(arr(batch.items).length), t('people', 'People'), 'num')}${td(`<b>${esc(money(batch.total_cents, batch.currency))}</b>`, t('total', 'Total'), 'num')}${td(pill(status.label, status.tone), t('status', 'Status'))}${td(esc(batch.paid_at ? dateLabel(batch.paid_at) : '\u2014'), t('paid_on', 'Paid on'))}</tr>`;
      });
      const outside = arr(state.data.offCycle);
      return `<div class="fmp-bar">${branchControl()}</div>
        ${card({ id:'history', title:t('pay_runs', 'Pay runs'), tooltip:t('history_tip', 'Every pay run, newest first. Open one to see who was paid what, download its files again or see who approved it.'), count:batches.length, body:table([{ label:t('pay_date', 'Pay date') }, { label:t('period', 'Period'), cls:'hide-sm' }, { label:t('people', 'People'), cls:'num' }, { label:t('total', 'Total'), cls:'num' }, { label:t('status', 'Status') }, { label:t('paid_on', 'Paid on') }], rows, { empty:t('no_history', 'No pay run has been drafted yet.') }) })}
        ${workspace ? reviewCards().find((entry) => entry.id === 'offcycle').html : card({ id:'outside', title:t('paid_outside', 'Paid outside a pay run'), tooltip:t('paid_outside_tip', 'Payments made outside a pay run. The next pay run takes each off, so nothing is paid twice.'), count:outside.length, body:table([{ label:t('person', 'Person') }, { label:t('paid_on', 'Paid on') }, { label:t('reference', 'Reference') }, { label:t('amount', 'Amount'), cls:'num' }], outside.map((row) => `<tr>${td(nameCell(payeeName(row.payee), kindLabel(row.kind)), t('person', 'Person'), 'lead')}${td(esc(dateLabel(row.paid_on)), t('paid_on', 'Paid on'))}${td(esc(clean(row.reference) || '\u2014'), t('reference', 'Reference'))}${td(esc(money(row.amount_cents, row.currency)), t('amount', 'Amount'), 'num')}</tr>`), { empty:t('none_outside', 'Nothing has been paid outside a pay run.') }) })}`;
    }
    function scheduleNameOf(batch){ return clean([...arr(state.data.schedules), ...arr(state.data.dashboard?.schedules)].find((schedule) => schedule.id === batch.schedule_id)?.name) || clean(batch.schedule_name) || t('pay_run', 'Pay run'); }

    // ---- The export template editor (payroll/export-templates.ts) ----
    // One editor for pay run files (in a pay run, under Copy out) and reports for dates (in Reports). `options` says where
    // it draws (`panel`), how to draw the list it returns to (`list`), what a preview reads (`previewArgs`: a pay run, or
    // dates; null while there is nothing to preview) and which templates it starts from (`templates`).
    const DATED_ROWS = ['earning', 'reimbursement'];
    // The kinds a report can filter on are the ones the organization offers (pay_rule_vocabulary: commission and piece
    // rate are switches), plus any a saved template already names, so switching a kind off never empties a filter unseen.
    const earningKinds = (chosen) => { const offered = arr(obj(state.vocabulary).schedule_earning_kinds).filter((kind) => kind !== '*'); return [...offered, ...[...(chosen || [])].filter((kind) => !offered.includes(kind))]; };
    // Which kinds of row a column source can fill. Older catalogs said only `pay_item` for pay item sources.
    const sourceAllows = (source, rows) => Array.isArray(source?.rows) ? source.rows.includes(rows) : source?.rows === 'pay_item' ? rows === 'pay_item' : !DATED_ROWS.includes(rows) || source?.id === 'fixed';
    function templateEditor(options){
      const copy = { mode:'list', draft:null, preview:null, error:'', token:0, timer:0 };
    // ---- The template editor ----
    const sources = () => arr(obj(state.data.templates).sources);
    const sourceInfo = (id) => sources().find((source) => source.id === id) || {};
    function startEditing(template, duplicate){
      const definition = JSON.parse(JSON.stringify(template.definition || {}));
      if (duplicate) definition.name = t('copy_name', '{name} (yours)', { name:template.name });
      copy.draft = { id:duplicate ? '' : template.id, revision:duplicate ? 0 : num(template.revision), based_on:duplicate ? template.id : clean(template.based_on), definition };
      copy.mode = 'edit'; copy.preview = null; copy.error = '';
      options.list(); schedulePreview(0);
    }
    function stopEditing(){ copy.mode = 'list'; copy.draft = null; copy.preview = null; copy.error = ''; options.list(); }
    const NUMBER_PRESETS = [['plain', '1234.56', { decimals:2 }], ['grouped', '1,234.56', { decimals:2, thousands:true }], ['whole', '1235', { decimals:0 }], ['cents', t('in_cents', '123456 (in cents)'), { unit:'cents' }]];
    const presetOf = (number) => { const value = obj(number); return value.unit === 'cents' ? 'cents' : value.decimals === 0 ? 'whole' : value.thousands ? 'grouped' : 'plain'; };
    function editorField(label, control, tooltip = '', wide = false){ return `<label class="pp-field${wide ? ' wide' : ''}"><span${tip(tooltip)}>${esc(label)}</span>${control}</label>`; }
    function sourceSelect(index, value, rows){
      const groups = new Map();
      sources().filter((source) => sourceAllows(source, rows)).forEach((source) => groups.set(source.group, [...(groups.get(source.group) || []), source]));
      return `<span class="pp-select"><select class="pp-input" data-col-source="${index}" aria-label="${esc(t('column_shows', 'What column {n} shows', { n:index + 1 }))}">${[...groups.entries()].map(([group, list]) => `<optgroup label="${esc(group)}">${list.map((source) => `<option value="${esc(source.id)}" ${source.id === value ? 'selected' : ''}>${esc(source.label)}</option>`).join('')}</optgroup>`).join('')}</select><i class="fas fa-chevron-down" aria-hidden="true"></i></span>`;
    }
    function columnFormat(index, column){
      const kind = clean(sourceInfo(column.source).kind);
      const format = obj(column.format);
      if (kind === 'money') return kit().select({ value:format.unit === 'cents' ? 'cents' : format.zero === 'blank' ? 'blank' : format.negative === 'parentheses' ? 'parentheses' : '', options:[{ value:'', label:t('as_above', 'As set above') }, { value:'cents', label:t('in_cents_short', 'In cents') }, { value:'blank', label:t('blank_zero', 'Blank when zero') }, { value:'parentheses', label:t('parentheses', 'Negatives in ( )') }], label:t('column_format', 'Format of column {n}', { n:index + 1 }), attrs:`data-col-format="${index}"` });
      if (kind === 'date') return kit().select({ value:clean(format.date), options:[{ value:'', label:t('as_above', 'As set above') }, ...arr(obj(state.data.templates).date_formats).map((value) => ({ value, label:value }))], label:t('column_format', 'Format of column {n}', { n:index + 1 }), attrs:`data-col-format="${index}"` });
      return '';
    }
    function drawEditor(panel){
      const draft = copy.draft, definition = draft.definition;
      const columns = arr(definition.columns);
      const people = new Set(arr(definition.people));
      const rows = clean(definition.rows) || 'person';
      const number = obj(definition.number);
      const file = obj(definition.file);
      const dated = DATED_ROWS.includes(rows);
      const kinds = new Set(arr(definition.kinds));
      panel.innerHTML = `<div class="fmp-tpl" data-template-editor>
        <div class="fmp-tpl-top"><button type="button" class="pp-btn quiet" data-tpl-back><i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(dated ? t('reports', 'Reports') : t('files', 'Files'))}</button><strong>${esc(dated ? (draft.id ? t('change_report', 'Change your report') : t('new_report', 'Your own report')) : draft.id ? t('change_file', 'Change your file') : t('new_file', 'Your own file'))}</strong><span class="fmp-bar-fill"></span><button type="button" class="pp-btn primary" data-tpl-save><i class="fas fa-check" aria-hidden="true"></i>${esc(t('save', 'Save'))}</button></div>
        <div class="fmp-tpl-grid">
          ${editorField(t('file_name', 'Name'), `<input class="pp-input" data-tpl="name" value="${esc(definition.name)}" maxlength="120">`, '', true)}
          <div class="pp-field wide" role="group" aria-label="${esc(t('who_in_file', 'Who is in it'))}"><span${tip(t('who_in_file_tip', 'Employees and contractors are paid with payroll; bills are paid through payables.'))}>${esc(t('who_in_file', 'Who is in it'))}</span><div class="pp-choice-run">${SECTIONS.map(([id, label]) => `<button type="button" class="pp-choice" data-tpl-people="${id}" aria-pressed="${people.has(id)}">${esc(t(id, label))}</button>`).join('')}</div></div>
          ${editorField(t('rows', 'Rows'), kit().select({ value:rows, options:dated ? [{ value:'earning', label:t('row_earning', 'One per earning') }, { value:'reimbursement', label:t('row_reimbursement', 'One per reimbursement') }] : [{ value:'person', label:t('row_person', 'One per person') }, { value:'pay_item', label:t('row_pay_item', 'One per person and pay item') }], label:t('rows', 'Rows'), attrs:'data-tpl="rows"' }), t('rows_tip', 'Payroll software often takes one row per person with a column per kind of pay; some take one row per pay item.'))}
          ${rows === 'pay_item' ? editorField(t('pay_items', 'Pay items'), kit().select({ value:clean(definition.pay_items) || 'by_kind', options:[{ value:'by_kind', label:t('items_by_kind', 'Each kind of pay') }, { value:'work_and_reimbursement', label:t('items_work', 'Work and reimbursements') }], label:t('pay_items', 'Pay items'), attrs:'data-tpl="pay_items"' }), t('pay_items_tip', 'Each kind of pay (hourly, salary, ... and what was taken off), or two lines: the work and the reimbursements, as bills usually are.')) : ''}
          ${editorField(t('order', 'Order'), kit().select({ value:clean(definition.sort) || (dated ? 'none' : 'name'), options:[...(dated ? [{ value:'none', label:t('by_date', 'As recorded') }] : []), { value:'name', label:t('by_name', 'By name') }, { value:'last_name', label:t('by_last_name', 'By last name') }], label:t('order', 'Order'), attrs:'data-tpl="sort"' }))}
          ${editorField(t('grouping', 'Grouping'), kit().select({ value:clean(definition.group) || 'section', options:[{ value:'section', label:t('group_section', 'Employees, contractors, bills') }, { value:'none', label:t('group_none', 'Everyone together') }], label:t('grouping', 'Grouping'), attrs:'data-tpl="group"' }))}
          ${dated && rows === 'earning' ? `<div class="pp-field wide" role="group" aria-label="${esc(t('kinds_in_report', 'Which earnings'))}"><span${tip(t('kinds_in_report_tip', 'Only these kinds of earning; every kind when none is chosen.'))}>${esc(t('kinds_in_report', 'Which earnings'))}</span><div class="pp-choice-run">${earningKinds(kinds).map((id) => `<button type="button" class="pp-choice" data-tpl-kind="${id}" aria-pressed="${kinds.has(id)}">${esc(kindLabel(id))}</button>`).join('')}</div></div>
            ${editorField(t('forecasts', 'Forecasts'), kit().select({ value:definition.include_projected ? 'yes' : 'no', options:[{ value:'no', label:t('earned_only', 'Earned only') }, { value:'yes', label:t('with_forecasts', 'With forecasts and held corrections') }], label:t('forecasts', 'Forecasts'), attrs:'data-tpl="include_projected"' }))}` : ''}
          ${dated ? editorField(t('totals', 'Totals'), kit().select({ value:clean(definition.totals) === 'grand' ? 'grand' : 'none', options:[{ value:'none', label:t('totals_none', 'No total rows') }, { value:'grand', label:t('totals_grand', 'A total at the end') }], label:t('totals', 'Totals'), attrs:'data-tpl="totals"' })) : ''}
          ${rows === 'person' ? editorField(t('totals', 'Totals'), kit().select({ value:clean(definition.totals) || 'none', options:[{ value:'none', label:t('totals_none', 'No total rows') }, { value:'grand', label:t('totals_grand', 'A total at the end') }, ...(clean(definition.group) !== 'none' ? [{ value:'sections', label:t('totals_sections', 'A total per group and at the end') }] : [])], label:t('totals', 'Totals'), attrs:'data-tpl="totals"' })) : ''}
          ${editorField(t('amounts', 'Amounts'), kit().select({ value:presetOf(number), options:NUMBER_PRESETS.map(([value, label]) => ({ value, label })), label:t('amounts', 'Amounts'), attrs:'data-tpl="number"' }), t('amounts_tip', 'How money is written. Money is in dollars with two decimals unless you choose otherwise.'))}
          ${editorField(t('negatives', 'Negative amounts'), kit().select({ value:number.negative === 'parentheses' ? 'parentheses' : 'minus', options:[{ value:'minus', label:'-12.00' }, { value:'parentheses', label:'(12.00)' }], label:t('negatives', 'Negative amounts'), attrs:'data-tpl="negative"' }))}
          ${editorField(t('dates', 'Dates'), kit().select({ value:clean(definition.date) || 'YYYY-MM-DD', options:arr(obj(state.data.templates).date_formats).map((value) => ({ value, label:value })), label:t('dates', 'Dates'), attrs:'data-tpl="date"' }))}
          ${editorField(t('separator', 'Separated by'), kit().select({ value:clean(file.delimiter) || 'comma', options:[{ value:'comma', label:t('commas', 'Commas (CSV)') }, { value:'semicolon', label:t('semicolons', 'Semicolons') }, { value:'tab', label:t('tabs', 'Tabs') }], label:t('separator', 'Separated by'), attrs:'data-tpl="delimiter"' }))}
        </div>
        <div class="fmp-modal-section"><h3${tip(t('columns_tip', 'Each column is a header, as your software names it, and what it shows. Move columns into the order your software expects.'))}>${esc(t('columns', 'Columns'))}${info(t('columns_tip', 'Each column is a header, as your software names it, and what it shows. Move columns into the order your software expects.'))}</h3>
          <ol class="fmp-cols">${columns.map((column, index) => `<li class="fmp-col" data-col="${index}"><span class="fmp-col-n">${index + 1}</span>
            <input class="pp-input" data-col-header="${index}" value="${esc(column.header)}" maxlength="120" aria-label="${esc(t('column_header', 'Header of column {n}', { n:index + 1 }))}" placeholder="${esc(t('header', 'Header'))}">
            ${sourceSelect(index, column.source, rows)}
            <span class="fmp-col-extra">${column.source === 'fixed' ? `<input class="pp-input" data-col-value="${index}" value="${esc(column.value || '')}" maxlength="300" aria-label="${esc(t('fixed_text', 'Text'))}" placeholder="${esc(t('fixed_text', 'Text'))}">` : column.source === 'person.field' ? `<input class="pp-input" data-col-field="${index}" value="${esc(column.field || '')}" maxlength="180" aria-label="${esc(t('custom_field_path', 'Custom field'))}" placeholder="employee_number"${tip(t('custom_field_tip', 'The custom field\u2019s name as People stores it, such as employee_number.'))}>` : columnFormat(index, column)}</span>
            <span class="fmp-col-btns"><button type="button" class="pp-icon-btn" data-col-up="${index}" ${index === 0 ? 'disabled' : ''} aria-label="${esc(t('move_up', 'Move up'))}"><i class="fas fa-arrow-up" aria-hidden="true"></i></button><button type="button" class="pp-icon-btn" data-col-down="${index}" ${index === columns.length - 1 ? 'disabled' : ''} aria-label="${esc(t('move_down', 'Move down'))}"><i class="fas fa-arrow-down" aria-hidden="true"></i></button><button type="button" class="pp-icon-btn danger" data-col-remove="${index}" ${columns.length === 1 ? 'disabled' : ''} aria-label="${esc(t('remove_column', 'Remove column {n}', { n:index + 1 }))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></span>
          </li>`).join('')}</ol>
          <div><button type="button" class="pp-btn quiet" data-col-add><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('add_column', 'Add a column'))}</button></div>
        </div>
        <div class="fmp-modal-section"><h3${tip(dated ? t('preview_dates_tip', 'The first rows for the dates chosen in Reports, as the report will show them. Nothing is saved until you save.') : t('preview_tip', 'The first rows of this pay run as the file will show them. Nothing is saved until you save.'))}>${esc(t('preview', 'Preview'))}</h3><div data-tpl-preview>${previewHtml()}</div></div>
      </div>`;
    }
    function previewHtml(){
      if (copy.error) return `<div class="fmp-reason" role="alert">${esc(copy.error)}</div>`;
      const preview = copy.preview;
      if (!preview) return `<div class="fmp-preview-note" role="status">${esc(t('working_out', 'Working it out\u2026'))}</div>`;
      const body = arr(preview.rows).map((row) => `<tr>${arr(row).map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('');
      return `<div class="fmp-preview"><table><thead><tr>${arr(preview.headers).map((header) => `<th>${esc(header)}</th>`).join('')}</tr></thead><tbody>${body || `<tr><td colspan="${arr(preview.headers).length}">${esc(DATED_ROWS.includes(clean(copy.draft?.definition?.rows)) ? t('no_rows_dates', 'Nothing in these dates is in this report.') : t('no_rows', 'Nobody in this pay run is in this file.'))}</td></tr>`}</tbody></table></div>
        <p class="fmp-preview-note">${esc(t('preview_count', 'Showing {shown} of {total} rows.', { shown:arr(preview.rows).length, total:num(preview.row_count) }))}${arr(preview.warnings).map((warning) => ` ${warning}`).join('')}</p>`;
    }
    function schedulePreview(delay = 350){
      clearTimeout(copy.timer);
      copy.timer = setTimeout(async () => {
        const args = options.previewArgs();
        if (copy.mode !== 'edit' || !copy.draft || !args) return;
        const token = ++copy.token;
        try {
          const preview = await window.PayrollAPI.published.invoke(state.orgId, 'payroll.exportTemplate.preview', { ...args, definition:copy.draft.definition, limit:8 }, '', false);
          if (token !== copy.token) return;
          copy.preview = preview; copy.error = '';
        } catch (error) {
          if (token !== copy.token) return;
          copy.preview = null; copy.error = clean(error?.message) || t('preview_failed', 'This file cannot be made as it is.');
        }
        const host = options.panel()?.querySelector('[data-tpl-preview]');
        if (host) host.innerHTML = previewHtml();
      }, delay);
    }
    function editDefinition(change, redraw = false){
      change(copy.draft.definition);
      if (redraw) drawEditor(options.panel());
      schedulePreview();
    }
    function onEditorInput(event){
      const target = event.target;
      if (!copy.draft || !target.closest('[data-template-editor]')) return;
      const definition = copy.draft.definition, columns = arr(definition.columns);
      if (target.matches('[data-tpl="name"]')) { editDefinition((value) => { value.name = target.value; }); return; }
      if (target.matches('[data-col-header]')) { editDefinition(() => { columns[num(target.dataset.colHeader)].header = target.value; }); return; }
      if (target.matches('[data-col-value]')) { editDefinition(() => { columns[num(target.dataset.colValue)].value = target.value; }); return; }
      if (target.matches('[data-col-field]')) { editDefinition(() => { columns[num(target.dataset.colField)].field = target.value.trim(); }); return; }
      if (event.type !== 'change') return;
      const setting = target.dataset.tpl;
      if (setting === 'rows') {
        editDefinition((value) => {
          value.rows = target.value;
          if (target.value === 'pay_item') { value.pay_items = value.pay_items || 'by_kind'; value.totals = 'none'; } else delete value.pay_items;
          if (target.value !== 'earning') { delete value.kinds; delete value.include_projected; }
          // Columns that cannot fill this kind of row are dropped; at least one that can is kept.
          value.columns = arr(value.columns).filter((column) => sourceAllows(sourceInfo(column.source), target.value));
          if (!value.columns.length) { const first = sources().find((source) => source.id !== 'fixed' && sourceAllows(source, target.value)); value.columns = [{ header:first?.label || 'Name', source:first?.id || 'person.name' }]; }
        }, true);
        return;
      }
      if (setting === 'pay_items' || setting === 'sort' || setting === 'date') { editDefinition((value) => { value[setting] = target.value; }); return; }
      if (setting === 'group') { editDefinition((value) => { value.group = target.value; if (target.value === 'none' && value.totals === 'sections') value.totals = 'grand'; }, true); return; }
      if (setting === 'totals') { editDefinition((value) => { value.totals = target.value; }); return; }
      if (setting === 'include_projected') { editDefinition((value) => { if (target.value === 'yes') value.include_projected = true; else delete value.include_projected; }); return; }
      if (setting === 'number') { editDefinition((value) => { const negative = obj(value.number).negative; value.number = { ...(NUMBER_PRESETS.find(([id]) => id === target.value)?.[2] || {}), ...(negative ? { negative } : {}) }; }); return; }
      if (setting === 'negative') { editDefinition((value) => { value.number = { ...obj(value.number), negative:target.value }; if (target.value === 'minus') delete value.number.negative; }); return; }
      if (setting === 'delimiter') { editDefinition((value) => { value.file = { ...obj(value.file), type:'csv', delimiter:target.value }; }); return; }
      if (target.matches('[data-col-source]')) {
        editDefinition(() => { const column = columns[num(target.dataset.colSource)]; const previous = sourceInfo(column.source); column.source = target.value; delete column.format; if (target.value !== 'fixed') delete column.value; if (target.value !== 'person.field') delete column.field; if (!clean(column.header) || column.header === previous.label || column.header === t('new_column', 'New column')) column.header = sourceInfo(target.value).label || column.header; }, true);
        return;
      }
      if (target.matches('[data-col-format]')) {
        editDefinition(() => { const column = columns[num(target.dataset.colFormat)]; const kind = clean(sourceInfo(column.source).kind); const value = target.value; column.format = !value ? undefined : kind === 'date' ? { date:value } : value === 'cents' ? { unit:'cents' } : value === 'blank' ? { zero:'blank' } : { negative:'parentheses' }; if (!column.format) delete column.format; });
      }
    }
    async function onEditorClick(event){
      const definition = copy.draft?.definition, columns = arr(definition?.columns);
      if (event.target.closest('[data-tpl-back]')) { stopEditing(); return true; }
      const kind = event.target.closest('[data-tpl-kind]');
      if (kind) { editDefinition((value) => { const set = new Set(arr(value.kinds)); if (set.has(kind.dataset.tplKind)) set.delete(kind.dataset.tplKind); else set.add(kind.dataset.tplKind); value.kinds = earningKinds(set).filter((id) => set.has(id)); if (!value.kinds.length) delete value.kinds; }, true); return true; }
      const people = event.target.closest('[data-tpl-people]');
      if (people) { editDefinition((value) => { const set = new Set(arr(value.people)); if (set.has(people.dataset.tplPeople)) { if (set.size > 1) set.delete(people.dataset.tplPeople); } else set.add(people.dataset.tplPeople); value.people = SECTIONS.map(([id]) => id).filter((id) => set.has(id)); }, true); return true; }
      const move = (from, to) => editDefinition(() => { const [column] = columns.splice(from, 1); columns.splice(to, 0, column); }, true);
      const up = event.target.closest('[data-col-up]'); if (up) { move(num(up.dataset.colUp), num(up.dataset.colUp) - 1); return true; }
      const down = event.target.closest('[data-col-down]'); if (down) { move(num(down.dataset.colDown), num(down.dataset.colDown) + 1); return true; }
      const remove = event.target.closest('[data-col-remove]'); if (remove) { editDefinition(() => { columns.splice(num(remove.dataset.colRemove), 1); }, true); return true; }
      if (event.target.closest('[data-col-add]')) { editDefinition(() => { columns.push({ header:t('new_column', 'New column'), source:'person.name' }); }, true); options.panel().querySelector(`[data-col-header="${columns.length - 1}"]`)?.focus(); return true; }
      if (event.target.closest('[data-tpl-save]')) {
        const draft = copy.draft;
        const saved = await perform(t('file_saved', 'File saved'), () => window.PayrollAPI.published.invoke(state.orgId, 'payroll.exportTemplate.save', { ...(draft.id ? { id:draft.id, expected_revision:draft.revision } : {}), ...(draft.based_on ? { based_on:draft.based_on } : {}), definition:draft.definition }), t('file_saved', 'File saved'));
        if (saved) stopEditing();
        return true;
      }
      return false;
    }
    function templateMenu(anchor, id){
      const template = arr(obj(state.data.templates).templates).find((entry) => entry.id === id);
      if (!template) return;
      kit().menu(anchor, { align:'end', items:[
        { id:'duplicate', label:t('duplicate_change', 'Duplicate and change'), icon:'fa-copy' },
        ...(template.built_in ? [] : [{ id:'edit', label:t('change', 'Change'), icon:'fa-pen' }, { separator:true }, { id:'remove', label:t('remove', 'Remove'), icon:'fa-trash', tone:'danger' }])
      ], onSelect:async (item) => {
        if (item.id === 'duplicate') startEditing(template, true);
        if (item.id === 'edit') startEditing(template, false);
        if (item.id === 'remove' && await kit().confirm(anchor, { title:t('remove_file_confirm', 'Remove {name}? Files made from it before stay as they are.', { name:template.name }), confirmLabel:t('remove', 'Remove'), tone:'danger' })) {
          await perform(t('removed', 'Removed'), () => window.PayrollAPI.published.invoke(state.orgId, 'payroll.exportTemplate.archive', { expected_revision:num(template.revision) }, template.id), t('removed', 'Removed'));
        }
      } });
    }
    function newTemplateMenu(anchor){
      const templates = options.templates();
      kit().menu(anchor, { title:t('start_from', 'Start from'), align:'start', items:templates.map((template) => ({ id:template.id, label:template.name, icon:template.built_in ? 'fa-file-lines' : 'fa-table-columns' })), onSelect:(item) => { const template = templates.find((entry) => entry.id === item.id); if (template) startEditing(template, true); } });
    }
      return { copy, startEditing, stopEditing, drawEditor, onEditorInput, onEditorClick, templateMenu, newTemplateMenu };
    }

    // -- Reports --
    // The company's own reports for dates are export templates with earning or reimbursement rows, edited here in a
    // modal with a preview of the dates chosen above. A built-in report that is a template can be duplicated and changed.
    const datedTemplates = () => arr(obj(state.data.templates).templates).filter((template) => template.scope === 'date_range');
    function openReportEditor(template, duplicate, opener){
      const modalKit = window.FirstMatePeople?.entityModal;
      if (!modalKit || !template || !can('templates.edit')) return;
      let host = null, modal = null;
      const editor = templateEditor({
        panel:() => host,
        list:() => { if (editor.copy.mode === 'edit' && editor.copy.draft) editor.drawEditor(host); else { modal?.close(true); load({ silent:true }); } },
        previewArgs:() => ({ from:state.reports.from, through:state.reports.through }),
        templates:datedTemplates
      });
      modal = modalKit.open({
        label:duplicate ? t('new_report', 'Your own report') : t('change_report', 'Change your report'), opener, footer:false, tab:'edit',
        summary(target){ target.innerHTML = kit().summary({ kind:'report', id:clean(template.id), name:clean(editor.copy.draft?.definition?.name) || clean(template.name), secondary:t('report_for_dates', 'Report for dates'), icon:'fa-table-columns',
          facts:[{ icon:'fa-calendar', label:t('preview_dates', 'Previewing'), value:`${dateLabel(state.reports.from)} \u2013 ${dateLabel(state.reports.through)}`, tooltip:t('preview_dates_note', 'Change the dates in Reports to preview other dates.') }] }, 'panel'); },
        actions:() => [],
        tabs:[{ id:'edit', label:t('report', 'Report'), icon:'fa-table-columns', needs:null, mount(panel){ host = panel; editor.startEditing(template, duplicate); return {}; } }]
      });
      modal.el.addEventListener('input', editor.onEditorInput);
      modal.el.addEventListener('change', editor.onEditorInput);
      modal.el.addEventListener('click', (event) => { if (editor.copy.mode === 'edit' && event.target.closest('[data-template-editor]')) editor.onEditorClick(event); });
    }
    function reportsView(){
      const catalog = arr(state.data.catalog).filter((entry) => entry.group !== 'pay_run_file' && entry.scope !== 'payroll_run');
      const artifacts = arr(state.data.artifacts);
      const templates = datedTemplates();
      const editable = can('templates.edit') && templates.length;
      const reportMenu = (id, label) => editable && templates.some((template) => template.id === id) ? `<button type="button" class="pp-icon-btn" data-report-menu="${esc(id)}" aria-label="${esc(t('report_options', 'Options for {name}', { name:label }))}"${tip(t('report_options_tip', 'Duplicate this report to choose its columns, or change or remove your own.'))}><i class="fas fa-ellipsis" aria-hidden="true"></i></button>` : '';
      const rows = catalog.map((report) => `<tr>${td(`<span class="fmp-titled"><strong${tip(`${report.description} ${report.purpose}`)}>${esc(report.label)}</strong>${info(`${report.description} ${report.purpose}`)}</span>`, t('report', 'Report'), 'lead')}${td(arr(report.formats).map((format) => button('reports.generate', context, { label:format.toUpperCase(), icon:'fa-download', attrs:`data-report="${esc(report.type)}" data-format="${esc(format)}"` })).join(' ') + reportMenu(report.type, report.label), '', 'act')}</tr>`);
      const based = (template) => { const base = templates.find((entry) => entry.id === template.based_on); return base ? t('based_on_report', 'Your report, from {name}', { name:base.name }) : t('your_report', 'Your report'); };
      const own = templates.filter((template) => !template.built_in).map((template) => `<tr data-own-report="${esc(template.id)}">${td(nameCell(template.name, based(template)), t('report', 'Report'), 'lead')}${td(arr(template.formats).map((format) => button('reports.generate', context, { label:format.toUpperCase(), icon:'fa-download', attrs:`data-report-template="${esc(template.id)}" data-format="${esc(format)}"` })).join(' ') + reportMenu(template.id, template.name), '', 'act')}</tr>`);
      const saved = artifacts.map((artifact) => { const metadata = obj(artifact.metadata); return `<tr>${td(nameCell(clean(metadata.report_label) || clean(artifact.report_type), clean(metadata.coverage_label)), t('file', 'File'), 'lead')}${td(esc(clean(metadata.format || '').toUpperCase()), t('format', 'Format'))}${td(esc(dateTimeLabel(artifact.created_at)), t('prepared', 'Prepared'))}${td(`<a class="pp-btn" href="${esc(window.PayrollAPI.artifacts.downloadUrl(state.orgId, artifact.id))}" download><i class="fas fa-download" aria-hidden="true"></i>${esc(t('download', 'Download'))}</a>`, '', 'act')}</tr>`; });
      return `<div class="fmp-bar"><label class="fmp-date">${esc(t('from', 'From'))}<input class="pp-input" type="date" data-report-from value="${esc(state.reports.from)}"></label><label class="fmp-date">${esc(t('to', 'To'))}<input class="pp-input" type="date" data-report-through value="${esc(state.reports.through)}"></label></div>
        ${card({ id:'reports', title:t('reports', 'Reports'), tooltip:t('reports_tip', 'Reports for the dates above. Files for one pay run (Gusto, QuickBooks, the pay run summary) are in that pay run, under Copy out.'), count:catalog.length, body:table([{ label:t('report', 'Report') }, { label:'', cls:'act' }], rows, { empty:state.errors.catalog || t('no_reports', 'No reports are available.') }) })}
        ${editable ? card({ id:'own-reports', title:t('own_reports', 'Your reports'), tooltip:t('own_reports_tip', 'Reports with the columns, order and formatting you choose, for the dates above, as a CSV or a PDF.'), count:own.length,
          actions:`<button type="button" class="pp-btn quiet" data-report-new><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('own_report', 'Make your own report'))}</button>`,
          body:table([{ label:t('report', 'Report') }, { label:'', cls:'act' }], own, { empty:t('no_own_reports', 'You have not made a report of your own yet. Start from one above.') }) }) : ''}
        ${card({ id:'saved', title:t('saved_files', 'Prepared files'), tooltip:t('saved_files_tip', 'Every file prepared before, newest first. The same numbers prepared again reuse the file.'), count:artifacts.length, body:table([{ label:t('file', 'File') }, { label:t('format', 'Format') }, { label:t('prepared', 'Prepared') }, { label:'', cls:'act' }], saved, { empty:t('no_files', 'No file has been prepared yet.') }) })}`;
    }

    // -- Approvals --
    function approvalsView(only = null){
      const approvals = only || arr(state.data.approvals?.approvals);
      if (state.errors.approvals) return `<div class="fmp-state"><strong>${esc(t('unavailable', 'This could not be loaded.'))}</strong>${esc(state.errors.approvals)}</div>`;
      if (!approvals.length) return card({ id:'approvals', title:t('waiting_for_you', 'Waiting for your approval'), tooltip:t('approvals_tip', 'Pay runs someone asked you to approve.'), count:0, body:`<div class="fmp-empty">${esc(t('nothing_to_approve', 'Nothing is waiting for your approval.'))}</div>` });
      return approvals.map((run) => {
        const decided = clean(run.my_decision);
        const lines = arr(run.items).map((item) => lineOf(item, false));
        const rows = lines.sort((a, b) => payeeName(a.payee).localeCompare(payeeName(b.payee))).map((line) => `<tr>${td(nameCell(payeeName(line.payee), paidAs(line.payee)), t('person', 'Person'), 'lead')}${td(esc(money(line.earned, run.currency)), t('earned', 'Earned'), 'num')}${td(esc(money(line.reimbursement, run.currency)), t('reimbursements', 'Reimbursements'), 'num')}${td(line.offCycle + line.clawback ? esc(minus(line.offCycle + line.clawback, run.currency)) : '\u2014', t('taken_off', 'Taken off'), `num${line.offCycle + line.clawback ? ' neg' : ''}`)}${td(`<b>${esc(money(line.net, run.currency))}</b>`, t('to_pay', 'To pay'), 'num')}</tr>`);
        const actions = decided ? pill(decided === 'approved' ? t('you_approved', 'You approved') : t('you_rejected', 'You rejected'), decided === 'approved' ? 'ok' : 'danger') : `${button('runs.decide', context, { label:t('reject', 'Reject'), attrs:`data-approval-reject="${esc(run.id)}"` })}${button('runs.decide', context, { label:t('approve', 'Approve'), icon:'fa-check', tone:'primary', attrs:`data-approval-approve="${esc(run.id)}"` })}`;
        return card({ id:`approval-${run.id}`, title:`${dateLabel(run.pay_date, { weekday:true })} \u00b7 ${clean(run.schedule_name) || t('pay_run', 'Pay run')}`, tooltip:t('approval_card_tip', 'Asked by {name}. {period}', { name:clean(obj(run.approval?.submitted_by).name) || t('someone', 'Someone'), period:`${dateLabel(run.period_start)} \u2013 ${dateLabel(run.period_end)}` }), count:money(run.total_cents, run.currency), actions,
          body:table([{ label:t('person', 'Person') }, { label:t('earned', 'Earned'), cls:'num' }, { label:t('reimbursements', 'Reimbursements'), cls:'num' }, { label:t('taken_off', 'Taken off'), cls:'num' }, { label:t('to_pay', 'To pay'), cls:'num' }], rows) });
      }).join('');
    }

    // -- Pay runs, in the Payroll tab --
    /* Upcoming, By person and Past: one strip of the sections this person may open; none when there is only one. */
    function sectionsBar(){
      if (!workspace || !RUN_SECTIONS.includes(state.view)) return '';
      const current = ['payees', 'history'].includes(state.view) ? state.view : state.view === 'approvals' && !can('view.runs') ? '' : 'upcoming';
      const sections = [['upcoming', t('runs_upcoming', 'Upcoming'), 'fa-calendar-day'], ['payees', t('runs_by_person', 'By person'), 'fa-users'], ['history', t('runs_past', 'Past'), 'fa-clock-rotate-left']].filter(([id]) => can(viewNeeds[id]));
      if (sections.length < 2) return '';
      return `<div class="fmp-bar fmp-sections"><div class="pp-seg" role="group" aria-label="${esc(t('runs_sections', 'Pay runs'))}">${sections.map(([id, label, icon]) => `<button type="button" data-go="${esc(id)}" aria-pressed="${current === id}"><i class="fas ${esc(icon)}" aria-hidden="true"></i> ${esc(label)}</button>`).join('')}</div></div>`;
    }
    /* Pay runs someone named you to approve and you have not decided yet: above everything else, only when there are some. */
    function approvalsWaiting(){
      if (!can('view.approvals')) return '';
      const waiting = arr(state.data.approvals?.approvals).filter((run) => !clean(run.my_decision));
      if (!waiting.length) return '';
      return `<section class="fmp-group" data-runs-section="approvals"><h2 class="fmp-group-title">${esc(t('runs_waiting_for_you', 'Waiting for your approval'))} <span class="fmp-count">${waiting.length}</span></h2>${approvalsView(waiting)}</section>`;
    }
    /*
     * Before you pay: Review's cards that hold something (earnings not worked out, held corrections, back pay, work
     * orders finalized to be paid, reimbursements) and shifts still waiting for approval. Each kind of pay appears only
     * once there is some: finalized work orders are how piece rate and subcontractor pay arrive, hours come from
     * Timesheets. Nothing to look at, no section.
     */
    function beforePayCards(){
      const cards = can('view.review') ? reviewCards().filter((entry) => entry.id !== 'offcycle' && entry.count > 0) : [];
      const shifts = arr(state.data.timesheets?.timesheets).filter((shift) => statusOfShift(shift) === 'pending');
      if (shifts.length) {
        const people = new Set(shifts.map((shift) => clean(shift.user_id || shift.user?.id))).size;
        const worked = shifts.reduce((sum, shift) => sum + (clean(shift.status) === 'closed' ? num(shift.worked_seconds) : 0), 0);
        cards.unshift({ id:'shifts', count:shifts.length, html:card({ id:'shifts-waiting', title:t('runs_shifts_waiting', 'Shifts waiting for approval'), tooltip:t('runs_shifts_waiting_tip', 'Clocked shifts from last week and this week that nobody has approved yet. Hours are paid once they are approved.'), count:shifts.length,
          actions:`<button type="button" class="pp-btn" data-open-timesheets><i class="fas fa-business-time" aria-hidden="true"></i>${esc(t('runs_review_shifts', 'Review in Timesheets'))}</button>`,
          body:`<div class="fmp-empty">${esc(t('runs_shifts_waiting_body', '{count} shifts from {people} people, {hours} worked.', { count:shifts.length, people, hours:hours(worked) }))}</div>` }) });
      }
      return cards;
    }
    function beforePay(){
      const cards = beforePayCards();
      if (!cards.length) return '';
      return `<section class="fmp-group" data-runs-section="before-pay"><h2 class="fmp-group-title">${esc(t('runs_before_pay', 'Before you pay'))} <span class="fmp-count">${cards.reduce((sum, entry) => sum + entry.count, 0)}</span></h2>${cards.map((entry) => entry.html).join('')}</section>`;
    }
    function runsView(){
      if (state.view === 'approvals' && !can('view.runs')) return `${sectionsBar()}${approvalsView()}`;
      if (state.view === 'payees') return `${sectionsBar()}${payeesView()}`;
      if (state.view === 'history') return `${sectionsBar()}${historyView()}`;
      return `${sectionsBar()}${upcomingView(`${approvalsWaiting()}${beforePay()}`)}`;
    }
    function openTimesheets(){
      const own = hasTimesheetsApp();
      window.Portal?.navigation?.navigate?.(own ? { tab:'timesheets' } : { tab:'payroll', payrollView:'timesheets' }, { source:'payroll-runs', ...(own ? {} : { ownedKeys:['payrollView'] }) });
    }

    // -- Settings: the one Payroll settings component, mounted here --
    function mountSettings(host){
      if (!window.FirstMatePayrollSettings?.mount) { host.innerHTML = `<div class="fmp-state"><strong>${esc(t('settings_unavailable', 'Payroll settings could not be loaded.'))}</strong></div>`; return; }
      settingsHandle = window.FirstMatePayrollSettings.mount(host, { orgId:state.orgId, branchId:clean(window.__APP?.userBranchId || 'default'), routeTab:'payroll', embedded:true, showToast:(title, message, ok) => toast(title, message, ok !== false) });
    }

    // -- Drawing --
    function render(){
      if (state.destroyed) return;
      const view = state.view;
      if (!viewNeeds[view] || !allows(viewNeeds[view], context)) {
        root.innerHTML = `<div class="pp fmp"><div class="fmp-state"><strong>${esc(t('not_available', 'Nothing in Payroll is available to you here.'))}</strong></div></div>`;
        return;
      }
      if (view === 'mine') {
        if (!root.querySelector('[data-payroll-mine-host]')) {
          settingsHandle?.destroy?.();
          root.innerHTML = '<div class="pp fmp" data-payroll-view="mine"><div data-payroll-mine-host></div></div>';
          const host = root.querySelector('[data-payroll-mine-host]');
          settingsHandle = window.FirstMateMyPay?.mount ? window.FirstMateMyPay.mount(host, { orgId:state.orgId, projected:can('mine.projected') }) : null;
          if (!settingsHandle) host.innerHTML = `<div class="fmp-state"><strong>${esc(t('not_loaded', 'Payroll could not be loaded.'))}</strong></div>`;
        }
        return;
      }
      if (view === 'settings') {
        if (!root.querySelector('[data-payroll-settings-host]')) {
          settingsHandle?.destroy?.();
          root.innerHTML = '<div class="pp fmp" data-payroll-view="settings"><div class="fmp-wrap fmp-settings" data-payroll-settings-host></div></div>';
          mountSettings(root.querySelector('[data-payroll-settings-host]'));
        }
        return;
      }
      if (!kit() || state.unavailable) { root.innerHTML = `<div class="fmp-state"><strong>${esc(t('not_loaded', 'Payroll could not be loaded.'))}</strong></div>`; return; }
      const loaded = Object.keys(state.data).length > 0;
      const draw = workspace && RUN_SECTIONS.includes(view) ? runsView : { upcoming:upcomingView, review:reviewView, timesheets:timesheetsView, payees:payeesView, history:historyView, exports:reportsView, approvals:approvalsView }[view];
      const focus = document.activeElement && root.contains(document.activeElement) ? (document.activeElement.matches('input[type="search"]') ? document.activeElement.dataset : null) : null;
      root.innerHTML = `<div class="pp fmp" data-payroll-view="${esc(view)}"><div class="fmp-wrap">${state.loading && !loaded ? `<div class="fmp-state" role="status">${esc(t('loading', 'Loading\u2026'))}</div>` : draw()}</div></div>`;
      placeExtensionView();
      placeClaims();
      // Opened at one of Pay runs' sections (a route to Review or Approvals): bring it into view once it is drawn.
      if (focusSection && loaded && !state.loading) { const target = root.querySelector(`[data-runs-section="${CSS.escape(focusSection)}"]`); focusSection = ''; target?.scrollIntoView?.({ block:'start' }); }
      if (focus) { const input = root.querySelector(Object.keys(focus).map((key) => `[data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}]`).join('')); if (input) { input.focus(); input.setSelectionRange?.(input.value.length, input.value.length); } }
    }

    // -- Events --
    async function recordOffCycle(anchor, preset = {}){
      if (!state.directory) state.directory = await window.PayrollAPI.published.read(state.orgId, 'directory').catch(() => ({ users:[], connections:[], resource_groups:[] }));
      const directory = obj(state.directory);
      const people = [
        ...arr(directory.users).map((user) => ({ value:`organization_user:${user.id}`, label:clean(user.name) || user.id })),
        ...arr(directory.resource_groups).map((group) => ({ value:`resource_group:${group.id}`, label:clean(group.name) || group.id })),
        ...arr(directory.connections).map((company) => ({ value:`organization_connection:${company.id}`, label:clean(company.name) || company.id }))
      ].sort((a, b) => a.label.localeCompare(b.label));
      // Only the kinds the organization offers (pay_rule_vocabulary); there is no second list here.
      if (state.vocabulary === null || !arr(obj(state.vocabulary).earning_kinds).length) state.vocabulary = await Promise.resolve(window.PayrollAPI?.pay?.vocabulary?.(state.orgId)).catch(() => ({})) || {};
      const kinds = arr(obj(state.vocabulary).earning_kinds).map((kind) => ({ value:kind, label:kindLabel(kind) }));
      const values = await kit().form(anchor, {
        title:t('record_payment', 'Record a payment made outside a pay run'), submitLabel:t('record', 'Record'),
        fields:[
          { id:'payee', label:t('who_was_paid', 'Who was paid'), type:'select', options:people, value:preset.payee || '', placeholder:t('choose', 'Choose') },
          { id:'kind', label:t('paid_for', 'Paid for'), type:'select', options:kinds, value:preset.kind || 'hourly' },
          { id:'amount', label:t('amount', 'Amount'), type:'number', value:preset.cents ? (num(preset.cents) / 100).toFixed(2) : '', required:true },
          { id:'paid_on', label:t('paid_on', 'Paid on'), type:'date', value:today, required:true },
          { id:'reference', label:t('reference_optional', 'Reference (optional)'), value:'' },
          { id:'note', label:t('note_optional', 'Note (optional)'), value:'' }
        ],
        submit:async (form) => {
          const [type, ...rest] = clean(form.payee).split(':');
          const cents = Math.round(Number(String(form.amount).replace(/[^0-9.]/g, '')) * 100);
          if (!type || !rest.length) throw new Error(t('choose_person', 'Choose who was paid.'));
          if (!Number.isFinite(cents) || cents <= 0) throw new Error(t('amount_positive', 'Enter the amount that was paid.'));
          return window.PayrollAPI.offCycle.record(state.orgId, { payee:{ type, id:rest.join(':') }, kind:form.kind, amount_cents:cents, paid_on:form.paid_on, ...(form.reference ? { reference:form.reference } : {}), ...(form.note ? { note:form.note } : {}) });
        }
      });
      if (values) { toast(t('recorded', 'Payment recorded'), t('recorded_note', 'The next pay run takes it off what they are paid.')); await load({ silent:true }); }
    }
    async function onClick(event){
      if (event.target.closest('[data-open-timesheets]')) { openTimesheets(); return; }
      const go = event.target.closest('[data-go]');
      if (go) { navigate(go.dataset.go); return; }
      const act = event.target.closest('[data-act]');
      if (act) {
        const kind = act.dataset.act;
        if (kind === 'refresh-earnings') {
          const result = await perform(t('refreshed', 'Earnings refreshed'), () => window.PayrollAPI.pay.refreshEarnings(state.orgId));
          if (result) toast(t('refreshed', 'Earnings refreshed'), t('refresh_result', '{posted} changes posted, {held} held for review, {unresolved} could not be worked out.', { posted:num(result.posted_count), held:num(result.held_count), unresolved:num(result.unresolved_count) }), !num(result.unresolved_count));
        } else if (kind === 'record-offcycle') await recordOffCycle(act);
        else if (kind === 'reconcile-bills') {
          const result = await perform(t('runs_updated', 'Pay runs updated'), () => window.PayrollAPI.published.invoke(state.orgId, 'payroll.bills.reconcile', {}));
          if (result) toast(t('runs_updated', 'Pay runs updated'), t('runs_updated_note', '{count} bills paid in payables are now paid in their pay runs.', { count:num(result.settled_count) }));
        }
        else if (kind === 'load-projected') {
          state.projected = { loading:true }; render();
          try { state.projected = { value:await window.PayrollAPI.pay.projected(state.orgId) }; }
          catch (error) { state.projected = null; toast(t('projected_failed', 'Projected earnings could not be worked out'), clean(error?.message), false); }
          render();
        }
        return;
      }
      const recordFor = event.target.closest('[data-record-for]');
      if (recordFor) { await recordOffCycle(recordFor, { payee:recordFor.dataset.recordFor, kind:recordFor.dataset.recordKind, cents:recordFor.dataset.recordCents }); return; }
      const removeOff = event.target.closest('[data-remove-offcycle]');
      if (removeOff) {
        if (await kit().confirm(removeOff, { title:t('remove_confirm', 'Remove this payment? It was recorded by mistake and no pay run has taken it off.'), confirmLabel:t('remove', 'Remove'), tone:'danger' })) await perform(t('removed', 'Removed'), () => window.PayrollAPI.offCycle.remove(state.orgId, removeOff.dataset.removeOffcycle), t('removed', 'Removed'));
        return;
      }
      const accept = event.target.closest('[data-accept]');
      if (accept) { await perform(t('accepted', 'Accepted'), () => window.PayrollAPI.ledger.accrueProjection(state.orgId, accept.dataset.accept), t('accepted_note', 'It is counted in their next pay run.')); return; }
      const decline = event.target.closest('[data-decline]');
      if (decline) {
        const values = await kit().form(decline, { title:t('decline_correction', 'Decline this correction'), submitLabel:t('decline', 'Decline'), fields:[{ id:'note', label:t('note_optional', 'Note (optional)') }] });
        if (values) await perform(t('declined', 'Declined'), () => window.PayrollAPI.pay.declineCorrection(state.orgId, decline.dataset.decline, values.note), t('declined_note', 'What was already paid stays as it is.'));
        return;
      }
      const why = event.target.closest('[data-why]');
      if (why && (event.target.closest('button') || why.dataset.open === 'why')) { const [type, ...rest] = why.dataset.why.split(':'); openWhy({ type, id:rest.join(':'), name:why.dataset.whyName }, why); return; }
      const run = event.target.closest('[data-run]');
      if (run) { const occurrence = findOccurrence(run.dataset.run); if (occurrence) openRun({ key:run.dataset.run, occurrence, batch:occurrence.batch }); return; }
      const history = event.target.closest('[data-batch]');
      if (history) { const batch = arr(state.data.batches).find((item) => item.id === history.dataset.batch); if (batch) openRun({ batch, fromHistory:true, occurrence:null }); return; }
      const tsView = event.target.closest('[data-ts-view]');
      if (tsView) { state.ts.view = clean(tsView.dataset.tsView) || 'shifts'; state.ts.viewParams = {}; render(); return; }
      const extAction = event.target.closest('[data-ts-ext-action]');
      if (extAction) {
        const shift = shiftsInScope().find((row) => clean(row.id) === clean(extAction.dataset.tsExtShift));
        const action = shift ? shiftExtensionActions(shift, can('timesheets.all')).find((item) => item.id === extAction.dataset.tsExtAction) : null;
        if (action && typeof action.run === 'function') { try { await action.run(shift, { orgId:state.orgId, anchor:extAction, showView:(viewId, params = {}) => { state.ts.view = clean(viewId) || 'shifts'; state.ts.viewParams = { ...obj(params) }; render(); } }); } catch (error) { toast(t('ts_action_failed', 'That did not work'), clean(error?.message), false); } }
        return;
      }
      const week = event.target.closest('[data-ts-week]');
      if (week) {
        const step = num(week.dataset.tsWeek);
        Object.assign(state.ts, step ? { from:addDays(state.ts.from, step * 7), through:addDays(state.ts.through, step * 7) } : twoWeeks(today));
        load(); return;
      }
      if (event.target.closest('[data-ts-pay-every-save]')) { await choosePayEvery(clean(root.querySelector('[data-ts-pay-every]')?.value)); return; }
      if (event.target.closest('[data-ts-person-clear]')) { state.ts.person = ''; render(); return; }
      if (event.target.closest('[data-ts-open-runs]')) { window.Portal?.navigation?.navigate?.({ tab:'payroll', payrollView:'upcoming' }, { source:'timesheets', ownedKeys:['payrollView'] }); return; }
      if (event.target.closest('[data-ts-refresh-pay]')) {
        const userIds = peopleOf(shiftsInScope()).map((person) => person.id);
        const result = await perform(t('refreshed', 'Earnings refreshed'), () => window.PayrollAPI.pay.refreshEarnings(state.orgId, userIds.map((id) => ({ type:'organization_user', id }))));
        if (result) toast(t('refreshed', 'Earnings refreshed'), t('refresh_result', '{posted} changes posted, {held} held for review, {unresolved} could not be worked out.', { posted:num(result.posted_count), held:num(result.held_count), unresolved:num(result.unresolved_count) }), !num(result.unresolved_count));
        return;
      }
      const markPaid = event.target.closest('[data-ts-mark-paid]');
      if (markPaid || event.target.closest('[data-ts-mark-all-paid]')) { await markHoursPaid(markPaid ? [markPaid.dataset.tsMarkPaid] : peopleOf(shiftsInScope()).map((person) => person.id), markPaid || event.target.closest('[data-ts-mark-all-paid]')); return; }
      const approvePerson = event.target.closest('[data-ts-approve-person]');
      if (approvePerson) { await approveShifts(pendingShifts().filter((shift) => clean(shift.user_id || shift.user?.id) === approvePerson.dataset.tsApprovePerson)); return; }
      const person = event.target.closest('tr[data-ts-person]');
      if (person && !event.target.closest('button, a, input, select')) { state.ts.person = state.ts.person === person.dataset.tsPerson ? '' : person.dataset.tsPerson; render(); return; }
      const status = event.target.closest('[data-ts-status]');
      if (status) { state.ts.status = status.dataset.tsStatus; render(); return; }
      const stopApprove = event.target.closest('[data-ts-stop-approve]');
      if (stopApprove) { const shift = shiftOf(stopApprove.dataset.tsStopApprove); if (shift) await perform(t('ts_stop_done', 'End time settled'), async () => { await window.PayrollAPI.timesheets.decideClockOut(state.orgId, shift.id, { decision:'approve', expected_revision:num(shift.revision) }); await refreshPay([clean(shift.user_id)]); }, t('ts_stop_done', 'End time settled')); return; }
      const stopEdit = event.target.closest('[data-ts-stop]');
      if (stopEdit) {
        const shift = shiftOf(stopEdit.dataset.tsStop);
        const review = obj(shift?.clock_out_review);
        if (!shift) return;
        const values = await kit().form(stopEdit, { title:t('ts_set_end_title', 'When did this shift end?'), submitLabel:t('approve', 'Approve'), fields:[
          { id:'out', label:t('clocked_out', 'Clocked out'), type:'datetime-local', value:localInput(review.claimed_out_at || review.recorded_out_at || shift.clocked_out_at), required:true },
          { id:'note', label:t('note_optional', 'Note (optional)'), value:'' }
        ], submit:(form) => window.PayrollAPI.timesheets.decideClockOut(state.orgId, shift.id, { decision:'approve', clocked_out_at:new Date(form.out).toISOString(), expected_revision:num(shift.revision), ...(form.note ? { note:form.note } : {}) }) });
        if (values) { await refreshPay([clean(shift.user_id)]); toast(t('ts_stop_done', 'End time settled'), t('ts_fixed_needs_approval', 'A fixed shift needs approving again; its pay follows the approval.')); await load({ silent:true }); }
        return;
      }
      const stopKeep = event.target.closest('[data-ts-stop-keep]');
      if (stopKeep) {
        const shift = shiftOf(stopKeep.dataset.tsStopKeep);
        const values = shift && await kit().form(stopKeep, { title:t('ts_keep_title', 'Keep the recorded end time'), submitLabel:t('ts_keep', 'Keep it'), fields:[{ id:'note', label:t('ts_keep_why', 'Why (they are told)'), required:true }] });
        if (values) await perform(t('ts_stop_done', 'End time settled'), () => window.PayrollAPI.timesheets.decideClockOut(state.orgId, shift.id, { decision:'reject', note:values.note, expected_revision:num(shift.revision) }), t('ts_stop_done', 'End time settled'));
        return;
      }
      const tsApprove = event.target.closest('[data-ts-approve]');
      if (tsApprove) { const shift = shiftOf(tsApprove.dataset.tsApprove); if (shift) await approveShifts([shift]); return; }
      if (event.target.closest('[data-ts-approve-all]')) {
        await approveShifts(pendingShifts().filter((shift) => !state.ts.person || clean(shift.user_id || shift.user?.id) === state.ts.person));
        return;
      }
      const tsReject = event.target.closest('[data-ts-reject]');
      if (tsReject) {
        const shift = shiftOf(tsReject.dataset.tsReject);
        const values = shift && await kit().form(tsReject, { title:t('reject_shift', 'Reject this shift'), submitLabel:t('reject', 'Reject'), fields:[{ id:'note', label:t('why_rejected', 'Why'), required:true }] });
        if (values) await perform(t('rejected_shift', 'Shift rejected'), async () => { await window.PayrollAPI.timesheets.reject(state.orgId, shift.id, { expected_revision:num(shift.revision), manager_note:values.note }); await refreshPay([clean(shift.user_id)]); }, t('rejected_shift', 'Shift rejected'));
        return;
      }
      const tsEdit = event.target.closest('[data-ts-edit]');
      if (tsEdit) {
        const shift = shiftOf(tsEdit.dataset.tsEdit);
        if (!shift) return;
        const values = await kit().form(tsEdit, { title:t('fix_shift', 'Fix this shift'), submitLabel:t('save', 'Save'), fields:[
          { id:'in', label:t('clocked_in', 'Clocked in'), type:'datetime-local', value:localInput(shift.clocked_in_at), required:true },
          { id:'out', label:t('clocked_out', 'Clocked out'), type:'datetime-local', value:localInput(shift.clocked_out_at), required:true },
          { id:'break', label:t('break_minutes', 'Break (minutes)'), type:'number', value:String(Math.round(num(shift.break_seconds) / 60)) },
          { id:'note', label:t('note_optional', 'Note (optional)'), value:clean(shift.manager_note) }
        ], submit:(form) => window.PayrollAPI.timesheets.update(state.orgId, shift.id, { expected_revision:num(shift.revision), clocked_in_at:new Date(form.in).toISOString(), clocked_out_at:new Date(form.out).toISOString(), break_seconds:Math.max(0, Math.round(num(form.break) * 60)), ...(form.note ? { manager_note:form.note } : {}) }) });
        if (values) { await refreshPay([clean(shift.user_id)]); toast(t('fixed', 'Shift fixed'), can('timesheets.pay') ? t('ts_fixed_needs_approval', 'A fixed shift needs approving again; its pay follows the approval.') : t('fixed_note', 'Pay rules price the new hours at the next earnings refresh.')); await load({ silent:true }); }
        return;
      }
      const ownReport = event.target.closest('[data-report-template]');
      if (ownReport) {
        await perform(t('file_ready', 'The file is downloading.'), async () => {
          const result = await window.PayrollAPI.artifacts.create(state.orgId, { template_id:ownReport.dataset.reportTemplate, format:ownReport.dataset.format, from:state.reports.from, through:state.reports.through });
          download(result.artifact?.download_url || window.PayrollAPI.artifacts.downloadUrl(state.orgId, result.artifact?.id));
        });
        return;
      }
      const reportMenuButton = event.target.closest('[data-report-menu]');
      if (reportMenuButton) {
        const template = datedTemplates().find((entry) => entry.id === reportMenuButton.dataset.reportMenu);
        if (!template) return;
        kit().menu(reportMenuButton, { align:'end', items:[
          { id:'duplicate', label:t('duplicate_change', 'Duplicate and change'), icon:'fa-copy' },
          ...(template.built_in ? [] : [{ id:'edit', label:t('change', 'Change'), icon:'fa-pen' }, { separator:true }, { id:'remove', label:t('remove', 'Remove'), icon:'fa-trash', tone:'danger' }])
        ], onSelect:async (item) => {
          if (item.id === 'duplicate' || item.id === 'edit') openReportEditor(template, item.id === 'duplicate', reportMenuButton);
          if (item.id === 'remove' && await kit().confirm(reportMenuButton, { title:t('remove_report_confirm', 'Remove {name}? Files made from it before stay as they are.', { name:template.name }), confirmLabel:t('remove', 'Remove'), tone:'danger' })) {
            await perform(t('removed', 'Removed'), () => window.PayrollAPI.published.invoke(state.orgId, 'payroll.exportTemplate.archive', { expected_revision:num(template.revision) }, template.id), t('removed', 'Removed'));
          }
        } });
        return;
      }
      const newReport = event.target.closest('[data-report-new]');
      if (newReport) {
        const templates = datedTemplates().filter((template) => template.built_in);
        kit().menu(newReport, { title:t('start_from', 'Start from'), align:'start', items:templates.map((template) => ({ id:template.id, label:template.name, icon:'fa-file-lines' })), onSelect:(item) => { const template = templates.find((entry) => entry.id === item.id); if (template) openReportEditor(template, true, newReport); } });
        return;
      }
      const report = event.target.closest('[data-report]');
      if (report) {
        await perform(t('file_ready', 'The file is downloading.'), async () => {
          const result = await window.PayrollAPI.artifacts.create(state.orgId, { type:report.dataset.report, format:report.dataset.format, from:state.reports.from, through:state.reports.through });
          download(result.artifact?.download_url || window.PayrollAPI.artifacts.downloadUrl(state.orgId, result.artifact?.id));
        });
        return;
      }
      const approvalApprove = event.target.closest('[data-approval-approve]');
      if (approvalApprove) { await perform(t('approved_note', 'Approved'), () => window.PayrollAPI.approvals.decide(state.orgId, approvalApprove.dataset.approvalApprove, 'approve'), t('approved_note', 'Approved')); return; }
      const approvalReject = event.target.closest('[data-approval-reject]');
      if (approvalReject) {
        const values = await kit().form(approvalReject, { title:t('reject_run', 'Reject this pay run'), submitLabel:t('reject', 'Reject'), fields:[{ id:'note', label:t('what_is_wrong', 'What is wrong'), required:true }] });
        if (values) await perform(t('rejected', 'Rejected'), () => window.PayrollAPI.approvals.decide(state.orgId, approvalReject.dataset.approvalReject, 'reject', values.note), t('rejected', 'Rejected'));
      }
    }
    const shiftOf = (id) => arr(state.data.timesheets?.timesheets).find((shift) => shift.id === id);
    // A shift whose end time is not settled yet is left out of bulk approval (the server refuses it too).
    const pendingShifts = () => shiftsInScope().filter((shift) => clean(shift.status) === 'closed' && approvalOf(shift) === 'pending' && !stopTimeOpen(shift));
    async function approveShifts(shifts){
      if (!shifts.length) return;
      await perform(t('approved_shifts', 'Shifts approved'), async () => {
        for (const shift of shifts) await window.PayrollAPI.timesheets.approve(state.orgId, shift.id, { expected_revision:num(shift.revision) });
        // Approving posts no pay: the people's pay rules are asked again, as Refresh pay does (pay-rules.md, Time clock).
        await refreshPay([...new Set(shifts.map((shift) => clean(shift.user_id || shift.user?.id)).filter(Boolean))]);
      }, shifts.length === 1 ? t('approved_shift', 'Shift approved') : t('approved_count', '{count} shifts approved', { count:shifts.length }));
    }
    /*
     * Marking hours paid records what was owed for hours as a payment made outside a pay run (payroll.offCycle.record,
     * kind hourly), the same record Payroll keeps for "we paid Sam $500 on the 10th": if the organization later turns
     * Payroll on, its pay runs count it as already paid. The amount is what the pay rules say right now: each person's
     * pay is worked out again first, and a person whose amount moved since the screen was drawn is left for a second look.
     */
    async function markHoursPaid(userIds, anchor){
      const names = new Map(peopleOf(shiftsInScope()).map((person) => [person.id, person.name]));
      const shown = new Map(userIds.map((id) => [id, payOf(id)]).filter(([, pay]) => pay?.worked_out && !arr(pay.unresolved).length && num(pay.owed_cents) > 0));
      if (!shown.size) return;
      const currency = clean([...shown.values()][0].currency || 'USD');
      const total = [...shown.values()].reduce((sum, pay) => sum + num(pay.owed_cents), 0);
      const only = shown.size === 1 ? [...shown.keys()][0] : '';
      const values = await kit().form(anchor, {
        title:only ? t('ts_mark_paid_title', 'Mark {amount} paid to {name}', { amount:money(total, currency), name:names.get(only) || t('someone', 'Someone') }) : t('ts_mark_all_paid_title', 'Mark {amount} paid to {count} people', { amount:money(total, currency), count:shown.size }),
        note:t('ts_mark_paid_note', 'Everything they are owed for approved hours, whenever it was earned. Pay them outside FirstMate; this records that you did.'),
        submitLabel:t('ts_mark_paid', 'Mark paid'),
        fields:[
          { id:'paid_on', label:t('paid_on', 'Paid on'), type:'date', value:today, required:true },
          { id:'reference', label:t('reference_optional', 'Reference (optional)'), value:'' }
        ],
        submit:async (form) => {
          await refreshPay([...shown.keys()]);
          const fresh = await window.PayrollAPI.timesheets.pay(state.orgId, { from:state.ts.from, through:state.ts.through, userIds:[...shown.keys()], ...branchArgs() });
          const moved = [];
          for (const [id, before] of shown) {
            const now = arr(fresh?.people).find((row) => clean(row.user_id) === id);
            if (!now || num(now.owed_cents) !== num(before.owed_cents) || arr(now.unresolved).length) { moved.push(names.get(id) || id); if (now) shown.set(id, now); continue; }
            await window.PayrollAPI.offCycle.record(state.orgId, { payee:{ type:'organization_user', id }, kind:'hourly', amount_cents:num(now.owed_cents), paid_on:form.paid_on, ...(form.reference ? { reference:form.reference } : {}), note:t('ts_mark_paid_record_note', 'Hours marked paid in Timesheets') });
            // Marked once: a second try after another person's amount moved leaves this one alone.
            shown.delete(id);
          }
          if (moved.length) throw new Error(t('ts_amount_moved', 'Pay changed for {names} since this was shown. Check the new amount and mark it again.', { names:moved.join(', ') }));
        }
      });
      if (values) toast(t('ts_marked_paid', 'Marked paid'), t('ts_marked_paid_note', 'Recorded as paid for hours.'));
      await load({ silent:true, payFresh:true });
    }
    function onKeydown(event){
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const row = event.target.closest?.('tr[data-open]');
      if (row && event.target === row) { event.preventDefault(); row.click(); }
    }
    let searchTimer = 0;
    function onInput(event){
      const target = event.target;
      if (target.matches('[data-ts-search]')) { state.ts.search = target.value; clearTimeout(searchTimer); searchTimer = setTimeout(render, 120); }
      if (target.matches('[data-payee-search]')) { state.payeeSearch = target.value; clearTimeout(searchTimer); searchTimer = setTimeout(render, 120); }
    }
    function onChange(event){
      const target = event.target;
      if (target.matches('[data-branch]')) { state.branch = target.value; state.projected = null; load(); return; }
      if (target.matches('[data-ts-from]')) { state.ts.from = target.value; load(); return; }
      if (target.matches('[data-ts-through]')) { state.ts.through = target.value; load(); return; }
      if (target.matches('[data-report-from]')) state.reports.from = target.value;
      if (target.matches('[data-report-through]')) state.reports.through = target.value;
    }
    // Inside the Payroll tab a link to another view changes the tab's route; anywhere else (an agent panel) it changes this view.
    function navigate(view){
      if (window.Portal?.navigation?.read?.()?.tab === 'payroll' && window.Portal.navigation.navigate) {
        window.Portal.navigation.navigate({ tab:'payroll', payrollView:view }, { source:'payroll-view', ownedKeys:['payrollView'] });
        return;
      }
      state.view = view; state.data = {}; render(); load();
    }

    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKeydown);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    // A widget is refreshed by the widget runtime when payroll changes; a view mounted on its own listens itself.
    let active = true;
    const onUpdated = () => { if (active && state.view !== 'settings') load({ silent:true }); };
    const onExtended = () => { if (!state.destroyed && state.view === 'timesheets') render(); };
    document.addEventListener('firstmate:payroll-timesheets-extended', onExtended);
    if (context.params?.widget !== true) window.addEventListener('fm:payroll:updated', onUpdated);
    if (['exports', 'upcoming', 'history'].includes(state.view)) window.PayrollAPI?.artifacts?.catalog?.(state.orgId).then((result) => { state.data.catalog = arr(result?.exports); }).catch(() => {});
    // A link from elsewhere (People, Compensation) names a payee in the route: open their Why once this view is up.
    let routedWhy = '';
    function openRoutedWhy(route = window.Portal?.navigation?.read?.() || {}){
      const key = clean(route.payrollWhy);
      if (!key || !key.includes(':') || route.tab !== 'payroll' || key + clean(route.payrollWhyTab) === routedWhy || state.view !== 'payees') return;
      routedWhy = key + clean(route.payrollWhyTab);
      const [type, ...rest] = key.split(':');
      const id = rest.join(':');
      const named = () => {
        const directory = obj(state.directory);
        const list = type === 'organization_user' ? directory.users : type === 'resource_group' ? directory.resource_groups : directory.connections;
        const found = arr(list).find((entry) => clean(entry.id) === id);
        return clean(found?.name || found?.display_name || [found?.first_name, found?.last_name].filter(Boolean).join(' '));
      };
      Promise.resolve(state.directory || window.PayrollAPI?.published?.read?.(state.orgId, 'directory')).then((directory) => { state.directory = directory || state.directory; }).catch(() => {})
        .then(() => openWhy({ type, id, name:named() }, null, clean(route.payrollWhyTab)));
    }
    const unrouteWhy = window.Portal?.navigation?.registerHandler?.(`payroll-why:${context.instanceId || 'main'}`, { priority:300, apply:(route) => { if (!state.destroyed) openRoutedWhy(route); } });
    render();
    load();
    openRoutedWhy();

    return {
      destroy(){
        unrouteWhy?.();
        state.destroyed = true; state.token++;
        window.removeEventListener('fm:payroll:updated', onUpdated);
        document.removeEventListener('firstmate:payroll-timesheets-extended', onExtended);
        dropExtensionView();
        dropClaims();
        settingsHandle?.destroy?.();
        root.removeEventListener('click', onClick);
        root.removeEventListener('keydown', onKeydown);
        root.removeEventListener('input', onInput);
        root.removeEventListener('change', onChange);
        root.innerHTML = '';
      },
      setActive(value){ active = !!value; },
      update(next = {}){ const orgId = orgOf(next); if (orgId && orgId !== state.orgId) { state.orgId = orgId; state.data = {}; load(); } },
      serialize(){ return { ...(context.params?.from ? { from:state.range.from, through:state.range.through } : {}), ...(state.branch ? { branch_ids:state.branch } : {}) }; },
      refresh(){ return load({ silent:true }); }
    };
  }

  // The pay run files the server offers (payroll/exports.ts); used until the catalog has loaded.
  const PAY_RUN_FILES = [
    { type:'pay_run_summary', label:(globalThis.PlatformLanguage?.text("payroll","m_a657ec42ae93a7","Pay run summary") ?? "Pay run summary"), description:(globalThis.PlatformLanguage?.text("payroll","m_121928e2b979be","Everyone in this pay run, employees then contractors, with earnings by kind, reimbursements, what was taken off and the amount to pay.") ?? "Everyone in this pay run, employees then contractors, with earnings by kind, reimbursements, what was taken off and the amount to pay."), formats:['csv', 'pdf'] },
    { type:'gusto_employees', label:(globalThis.PlatformLanguage?.text("payroll","m_e5c7f5704a5f50","Gusto: employees") ?? "Gusto: employees"), description:(globalThis.PlatformLanguage?.text("payroll","m_6cb5001f3703d0","One row per employee with earnings by kind, reimbursements and what was already paid or taken back.") ?? "One row per employee with earnings by kind, reimbursements and what was already paid or taken back."), formats:['csv'] },
    { type:'gusto_contractors', label:(globalThis.PlatformLanguage?.text("payroll","m_0984a1d34ed329","Gusto: contractors") ?? "Gusto: contractors"), description:(globalThis.PlatformLanguage?.text("payroll","m_06dfb3f85b2116","One row per contractor or subcontractor company.") ?? "One row per contractor or subcontractor company."), formats:['csv'] },
    { type:'quickbooks_payroll', label:(globalThis.PlatformLanguage?.text("payroll","m_5edac2f8933450","QuickBooks Payroll: employees") ?? "QuickBooks Payroll: employees"), description:(globalThis.PlatformLanguage?.text("payroll","m_f59ae134c0d8dd","One row per employee and pay item.") ?? "One row per employee and pay item."), formats:['csv'] },
    { type:'quickbooks_bills', label:(globalThis.PlatformLanguage?.text("payroll","m_9ff2e21dcaf60e","QuickBooks: contractor bills") ?? "QuickBooks: contractor bills"), description:(globalThis.PlatformLanguage?.text("payroll","m_3914b677cfab36","Contractors as bills to vendors.") ?? "Contractors as bills to vendors."), formats:['csv'] }
  ];

  // Which widget shows a view: timesheets are everyone's for payroll managers and your own otherwise.
  function widgetFor(view, context){
    if (view === 'timesheets' && !allows('timesheets.all', context)) return 'payroll.my_timesheets';
    return `payroll.${view}`;
  }

  // The Payroll tab: one header with its tabs (TABS) this person may open, and the view below it. `view` is the leaf
  // view shown; the strip marks the tab it belongs to (Pay runs for its sections).
  function createTab(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return { destroy(){} };
    const orgId = orgOf(context);
    let alive = true, widget = null, focus = '';
    /* A requested view (a route, a tab, a pin) to the view shown: a Pay runs section stays itself when this person may open it. */
    function pick(requested){
      const raw = clean(requested);
      const tab = context.params?.standalone ? clean(context.params.standalone) : window.AppChrome.resolve('payroll', tabOf(raw), context);
      focus = '';
      if (tab !== 'upcoming') return tab;
      const manages = allows('view.runs', context);
      // Review and Approvals are sections of Upcoming for whoever has it; someone who only approves sees their approvals.
      if (raw === 'review' || (raw === 'approvals' && manages)) { focus = raw === 'review' ? 'before-pay' : 'approvals'; return 'upcoming'; }
      if (['payees', 'history'].includes(raw) && allows(viewNeeds[raw], context)) return raw;
      return manages ? 'upcoming' : 'approvals';
    }
    let lastRequested = clean(window.Portal?.navigation?.read?.().payrollView);
    let view = pick(context.params?.standalone || lastRequested);
    function render(){
      if (!alive) return;
      widget?.destroy?.();
      widget = null;
      const tabs = context.params?.standalone ? '' : window.AppChrome.tabs('payroll', tabOf(view), 'data-payroll-view', context);
      root.innerHTML = `<div style="height:100%;display:flex;flex-direction:column;min-height:0">${context.params?.standalone ? '' : window.AppChrome.header({ title:t('payroll', 'Payroll'), icon:'fa-money-check-dollar', tabs })}<div data-payroll-host style="flex:1;min-height:0;overflow:auto"></div></div>`;
      const host = root.querySelector('[data-payroll-host]');
      if (!view) { host.innerHTML = `<div class="fmp-state" style="padding:48px;text-align:center;color:#667085">${esc(t('not_available', 'Nothing in Payroll is available to you here.'))}</div>`; return; }
      const inside = { ...context, payrollWorkspace:true, payrollFocus:focus };
      if (window.FirstMateWidgets?.mount) widget = window.FirstMateWidgets.mount(host, { id:widgetFor(view, context), version:'1', target:{ scope:'organization', organizationId:orgId } }, { ...inside, surface:'dashboard' });
      else widget = createApp({ ...inside, root:host, roots:{ main:host }, params:{ ...context.params, standalone:view } });
    }
    const click = (event) => {
      const button = event.target.closest('[data-payroll-view]');
      if (!button || !root.contains(button) || button.closest('[data-payroll-host]')) return;
      view = pick(button.dataset.payrollView);
      lastRequested = view;
      render();
      window.Portal?.navigation?.navigate?.({ tab:'payroll', payrollView:view }, { source:'payroll-tab', ownedKeys:['payrollView'] });
    };
    const unregister = window.Portal?.navigation?.registerHandler?.(`payroll-tab:${context.instanceId || 'main'}`, { priority:400, apply:(route) => {
      if (context.params?.standalone || route.tab !== 'payroll') return;
      // A route to Review or Approvals scrolls to its section once, when it is asked for, not on every later route change.
      const requested = clean(route.payrollView);
      if (requested === lastRequested) return;
      lastRequested = requested;
      const before = view;
      const next = pick(requested);
      if (next !== before || focus) { view = next; render(); }
    } });
    const layout = () => { if (context.params?.standalone) return; view = pick(window.Portal?.navigation?.read?.().payrollView); render(); };
    root.addEventListener('click', click);
    window.addEventListener('fm:app-placements:updated', layout);
    // GP-474: a view pinned to the left column on its own leaves the strip, and stands alone when opened from its pin.
    window.addEventListener('fm:app-subviews:updated', layout);
    render();
    // Someone without payroll management has Pay runs only while a pay run is waiting for them.
    if (!allows('view.runs', context) && feature('apps.payroll') && window.PayrollAPI?.approvals?.mine && orgId) {
      window.PayrollAPI.approvals.mine(orgId).then((result) => {
        const before = approvalsSeen.get(orgId);
        approvalsSeen.set(orgId, num(result?.count));
        if (alive && before !== num(result?.count)) layout();
      }).catch(() => {});
    }
    return {
      destroy(){ alive = false; widget?.destroy?.(); unregister?.(); root.removeEventListener('click', click); window.removeEventListener('fm:app-placements:updated', layout); window.removeEventListener('fm:app-subviews:updated', layout); root.replaceChildren(); },
      setActive(value){ widget?.setVisible?.(value); widget?.setActive?.(value); },
      refresh(){ return widget?.refresh?.(); },
      update(next){ context = { ...context, ...next }; render(); }
    };
  }

  window.FirstMatePayroll = { mountView:createApp, ACTIONS, allows, VIEWS:VIEWS.map(([id, title, needs]) => ({ id, title, needs })), TABS:TABS.map(([id, title]) => ({ id, title, sections:id === 'upcoming' ? RUN_SECTIONS.slice() : [id] })) };

  runtime.registerApp({
    id:'portal.payroll',
    package:'payroll',
    kind:'portal_tab',
    title:t('payroll', 'Payroll'),
    label:t('payroll', 'Payroll'),
    icon:'fa-money-check-dollar',
    order:55,
    surfaces:['portal_tab'],
    regions:['main'],
    visible:true,
    fullBleed:true,
    // Which views open is decided inside by permission and app flag (ACTIONS); who has the tab is App experience.
    mount:createTab
  });
  /*
   * Timesheets as its own app (docs/architecture/timesheets.md): the same Timesheets view, alone under its own header.
   * Whoever has it (App experience) finds Timesheets there and not again inside Payroll; anyone else with Payroll keeps
   * Payroll's Timesheets tab.
   */
  function hasTimesheetsApp(){
    if (!feature('apps.timesheets')) return false;
    const entitlements = window.Portal?.currentUser?.appEntitlements;
    const entry = Array.isArray(entitlements) ? entitlements.find((app) => app?.id === 'portal.timesheets') : null;
    return entry ? entry.allowed === true && !entry.offered : false;
  }
  function createTimesheetsTab(context = {}){
    const root = context.roots?.main || context.root;
    if (!root) return { destroy(){} };
    root.innerHTML = `<div style="height:100%;display:flex;flex-direction:column;min-height:0">${window.AppChrome?.header ? window.AppChrome.header({ title:t('timesheets', 'Timesheets'), icon:'fa-business-time', tabs:'' }) : ''}<div data-timesheets-host style="flex:1;min-height:0;overflow:auto"></div></div>`;
    const host = root.querySelector('[data-timesheets-host]');
    const view = allows('view.timesheets', context) ? createApp({ ...context, root:host, roots:{ main:host }, params:{ ...context.params, standalone:'timesheets' } }) : null;
    if (!view) host.innerHTML = `<div class="fmp-state" style="padding:48px;text-align:center;color:#667085"><strong>${esc(t('ts_nothing_title', 'No timesheets for you here'))}</strong>${esc(t('ts_nothing_note', 'Timesheets show hours clocked in and out from Today. Your own appear here once the time clock is on for you; approving everyone’s needs payroll management.'))}</div>`;
    return {
      destroy(){ view?.destroy?.(); root.replaceChildren(); },
      setActive(value){ view?.setActive?.(value); },
      refresh(){ return view?.refresh?.(); },
      update(next){ view?.update?.(next); }
    };
  }
  runtime.registerApp({
    id:'portal.timesheets',
    package:'timesheets',
    kind:'portal_tab',
    title:t('timesheets', 'Timesheets'),
    label:t('timesheets', 'Timesheets'),
    icon:'fa-business-time',
    order:54,
    surfaces:['portal_tab'],
    regions:['main'],
    visible:true,
    fullBleed:true,
    // What shows inside follows the organization's switches and the viewer's permissions (ACTIONS); who has the app is App experience.
    mount:createTimesheetsTab
  });

  window.AppChrome.registerGroup({ id:'payroll', parent:'portal.payroll', routeParam:'payrollView', title:t('payroll', 'Payroll'), icon:'fa-money-check-dollar', default:'upcoming',
    members:TABS.map(([id, title, description]) => ({ id, title:t(`view_${id}`, title), description, available:(context) => tabAllowed(id, context) && !(id === 'timesheets' && hasTimesheetsApp()) })),
    mount:(view, context) => createTab({ ...context, params:{ ...context.params, standalone:view } }) });
})();
