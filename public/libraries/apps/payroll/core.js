/* public/libraries/apps/payroll/core.js
 *
 * What every Payroll screen is built from (GP-743). No screen talks to the server, formats money or decides what a
 * person may do on its own: it asks here. docs/architecture/payroll-app.md is the map.
 *
 *   FirstMatePayrollCore
 *     ACTIONS, allows(id, context)       every control and the permissions and app flags it needs
 *     t, esc, money, dateLabel, ...      words, money and dates
 *     line(item), runStatus(...)         what a pay run pays someone; where a pay run is
 *     store(orgId, { branch })           the data, read once and shared by every open screen (see "Data")
 *     perform(work, options)             runs a write: busy state, error toast, then what it changed is read again
 *     ui                                 the few pieces of markup screens share (person, button, step track, flag, ...)
 *     defineView(id, view), mountView    the screens (see "Views")
 *     route                              where Payroll is (a view, a pay run, a person): read, go
 *
 * Loaded at page start, before app.js: widgets, the Timesheets app and other apps ask it what someone may do.
 */
(function(){
  'use strict';
  if (window.FirstMatePayrollCore) return;

  const SCRIPT_SRC = String(document.currentScript?.src || '');
  /* Raise with every payroll.css or screen file edit, so no browser keeps an old one. */
  const REV = '20261229-gp743l';

  const clean = (value) => String(value ?? '').trim();
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const arr = (value) => Array.isArray(value) ? value : [];
  const num = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  const sum = (list, pick) => arr(list).reduce((total, item) => total + num(pick(item)), 0);
  const kit = () => window.FirstMatePeople?.kit;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[match]));
  const fill = (text, values) => String(text ?? '').replace(/\{(\w+)\}/g, (match, name) => (values && values[name] != null ? String(values[name]) : match));
  const t = (key, fallback, values) => { const readable = fill(fallback, values); return globalThis.PlatformLanguage?.text?.('payroll', key, readable, values) ?? readable; };
  const tip = (text) => (text ? ` data-fm-tooltip="${esc(text)}"` : '');
  const toast = (title, message = '', ok = true) => { try { window.Portal?.ui?.showToast?.(title, message, ok); } catch (_) {} };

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
  // Making a format costs a phone about a millisecond, and a week of a crew says hundreds of dates and amounts: each is made once.
  const formats = new Map();
  function format(Kind, options, where = locale()){
    const key = `${Kind.name}|${where || ''}|${JSON.stringify(options)}`;
    if (!formats.has(key)) formats.set(key, new Kind(where, options));
    return formats.get(key);
  }
  const dateFormat = (options, where) => format(Intl.DateTimeFormat, options, where);
  const numberFormat = (options) => format(Intl.NumberFormat, options);
  function dateLabel(value, options = {}){
    const raw = clean(value);
    if (!raw) return '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T12:00:00`) : new Date(raw);
    if (!Number.isFinite(date.getTime())) return raw;
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return dateFormat({ weekday:options.weekday ? 'short' : undefined, month:'short', day:'numeric', ...((sameYear && !options.year) || options.year === false ? {} : { year:'numeric' }) }).format(date);
  }
  /** A pay date as people say it: its year only when it is far enough away to be mistaken ("Fri, Jan 1", said in December). */
  const dateNear = (value, options = {}) => dateLabel(value, Math.abs(Date.parse(clean(value)) - Date.now()) < 300 * 86400000 ? { ...options, year:false } : options);
  /** The day a moment falls on in a time zone (a pay schedule's own: its periods end a millisecond before midnight there, so another zone names another day). */
  function dayIn(value, timezone){
    const raw = clean(value);
    if (raw.length <= 10) return raw;
    try { return dateFormat({ timeZone:clean(timezone) || undefined, year:'numeric', month:'2-digit', day:'2-digit' }, 'en-CA').format(new Date(raw)); } catch (_) { return dayKey(raw); }
  }
  /** The days a pay period covers, first to last, as they are in the pay schedule's time zone: "Dec 16 \u2013 31". */
  function periodLabel(start, end, timezone){
    const from = dayIn(start, timezone), through = dayIn(end, timezone);
    if (!from || !through || from === through) return dateLabel(from || through);
    // Over New Year a range would spell both years out; the pay date it stands by says which they are.
    if (from.slice(0, 4) !== through.slice(0, 4)) return `${dateLabel(from, { year:false })} \u2013 ${dateLabel(through, { year:false })}`;
    try { return new Intl.DateTimeFormat(locale(), { month:'short', day:'numeric' }).formatRange(new Date(`${from}T12:00:00`), new Date(`${through}T12:00:00`)); } catch (_) { return `${dateLabel(from)} \u2013 ${dateLabel(through)}`; }
  }
  /*
   * A span of days someone looks at, as a route and the assistant write it: '2026-12', '2026-Q4', '2026', or its first and
   * last day ('2026-12-21~2026-12-27'). Anything else is this month. { id, unit, from, through }.
   */
  function spanOf(value){
    const raw = clean(value).toUpperCase(), pad = (n) => String(n).padStart(2, '0');
    const months = (year, first, count, unit, id) => ({ id, unit, from:`${year}-${pad(first)}-01`, through:dayKey(new Date(Number(year), first - 1 + count, 0, 12)) });
    let found = raw.match(/^(\d{4})$/);
    if (found) return months(found[1], 1, 12, 'year', raw);
    found = raw.match(/^(\d{4})-Q([1-4])$/);
    if (found) return months(found[1], found[2] * 3 - 2, 3, 'quarter', raw);
    found = raw.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
    if (found) return months(found[1], Number(found[2]), 1, 'month', raw);
    found = raw.match(/^(\d{4}-\d{2}-\d{2})~(\d{4}-\d{2}-\d{2})$/);
    if (found && Number.isFinite(Date.parse(found[1])) && Number.isFinite(Date.parse(found[2])) && found[1] <= found[2]) return { id:raw, unit:found[1] === mondayOf(found[1]) && found[2] === addDays(found[1], 6) ? 'week' : 'days', from:found[1], through:found[2] };
    return spanOf(dayKey().slice(0, 7));
  }
  /** The span of a unit that holds a day. */
  function spanAt(unit, day = dayKey()){
    const year = day.slice(0, 4), monday = mondayOf(day);
    return spanOf(unit === 'week' ? `${monday}~${addDays(monday, 6)}` : unit === 'quarter' ? `${year}-Q${Math.ceil(Number(day.slice(5, 7)) / 3)}` : unit === 'year' ? year : day.slice(0, 7));
  }
  /** The one before (-1) or after (1): as long as this one. */
  function spanStep(span, by){
    if (span.unit !== 'days') return spanAt(span.unit, by < 0 ? addDays(span.from, -1) : addDays(span.through, 1));
    const days = Math.round((Date.parse(span.through) - Date.parse(span.from)) / 86400000) + 1;
    return spanOf(`${addDays(span.from, by * days)}~${addDays(span.through, by * days)}`);
  }
  /** "December", "Oct \u2013 Dec", "2026", "Dec 21 \u2013 27"; the year is said when it is not this one. `short` is for a column's name. */
  function spanLabel(span, { short = false } = {}){
    const at = (day) => new Date(`${day}T12:00:00`), year = span.from.slice(0, 4) === dayKey().slice(0, 4) ? {} : { year:'numeric' };
    // Over New Year a range would spell both years out, as in periodLabel.
    if (span.unit !== 'year' && span.from.slice(0, 4) !== span.through.slice(0, 4) && span.through.slice(0, 4) - dayKey().slice(0, 4) < 2 && span.through >= dayKey()) return `${dateLabel(span.from, { year:false })} \u2013 ${dateLabel(span.through, { year:false })}`;
    if (span.unit === 'year') return dateFormat({ year:'numeric' }).format(at(span.from));
    if (span.unit === 'month') return dateFormat({ month:short ? 'short' : 'long', ...year }).format(at(span.from));
    try { return dateFormat({ month:'short', ...(span.unit === 'quarter' ? {} : { day:'numeric' }), ...year }).formatRange(at(span.from), at(span.through)); } catch (_) { return `${dateLabel(span.from)} \u2013 ${dateLabel(span.through)}`; }
  }
  function timeLabel(value, timezone){
    const date = new Date(clean(value));
    return Number.isFinite(date.getTime()) ? dateFormat({ hour:'numeric', minute:'2-digit', ...(clean(timezone) ? { timeZone:clean(timezone) } : {}) }).format(date) : '';
  }
  function dateTimeLabel(value){ const raw = clean(value); return raw ? `${dateLabel(raw)} ${timeLabel(raw)}` : ''; }
  function money(cents, currency = 'USD'){
    try { return numberFormat({ style:'currency', currency:clean(currency || 'USD').toUpperCase() }).format(num(cents) / 100); }
    catch (_) { return `${(num(cents) / 100).toFixed(2)} ${clean(currency || 'USD')}`; }
  }
  /** A deduction is shown with a minus sign and never as a negative check. */
  function minus(cents, currency){ return num(cents) ? `\u2212${money(Math.abs(num(cents)), currency)}` : money(0, currency); }
  function hours(seconds){ const total = Math.max(0, Math.round(num(seconds) / 60)); return `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, '0')}m`; }
  const localInput = (value) => { const date = new Date(clean(value)); if (!Number.isFinite(date.getTime())) return ''; const pad = (n) => String(n).padStart(2, '0'); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`; };
  const payeeKey = (payee) => `${clean(payee?.type)}:${clean(payee?.id)}`;

  /* Money in as few characters as it needs: whole amounts lose their cents only where a screen says so (short). */
  function moneyShort(cents, currency = 'USD'){
    try { return numberFormat({ style:'currency', currency:clean(currency || 'USD').toUpperCase(), maximumFractionDigits:0 }).format(Math.round(num(cents) / 100)); }
    catch (_) { return money(cents, currency); }
  }
  const hoursShort = (seconds) => { const value = Math.round(num(seconds) / 360) / 10; return `${value}`; };

  // Names only, for people who cannot read the vocabulary (it is payroll management's): what kinds are offered always
  // comes from pay_rule_vocabulary.
  const KIND_FALLBACK = { hourly:'Hourly', salary:'Salary', piece_rate:'Piece rate', commission:'Commission', reimbursement:'Reimbursement', adjustment:'Adjustment', clawback:'Clawback', off_cycle:'Paid outside a pay run', other:'Other' };
  function kindLabel(kind, vocabulary){
    const labels = obj(obj(vocabulary || lastVocabulary).labels).earning_kinds;
    return clean(obj(labels)[kind]) || t(`kind_${clean(kind)}`, KIND_FALLBACK[kind] || clean(kind).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()));
  }
  let lastVocabulary = null;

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
    'view.review':{ all:['payroll_app', 'manage_payroll'], server:'payroll.attention' },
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
    'setup.change':{ all:['payroll_app', 'manage_payroll'], server:'payroll.paySetup.preview, payroll.paySetup.save' },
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
    if (!entry) { (window.FirstMatePayrollCore.undeclared = window.FirstMatePayrollCore.undeclared || []).push(id); return false; }
    const holds = (key) => CAPABILITIES[key] ? CAPABILITIES[key](context) === true : false;
    return (entry.all || []).every(holds) && (!entry.any || entry.any.some(holds));
  }
  const orgOf = (context) => clean(context?.orgId || window.__APP?.userOrgId || window.__APP?.orgId);
  const meOf = () => clean(window.__APP?.userId || window.Portal?.currentUser?.id || window.__APP?.user?.id);


  // ---- What a pay run pays, and where it is ----------------------------------------------------------------

  const payeeName = (payee) => clean(payee?.name) || clean(payee?.id) || t('someone', 'Someone');
  const paidAs = (payee) => clean(payee?.type) === 'organization_connection' ? t('company', 'Company') : clean(payee?.type) === 'resource_group' ? clean(kit()?.term?.('workforce.resource_group_singular', 'Crew')) || 'Crew' : clean(payee?.worker_type || 'employee') === 'employee' ? t('employee', 'Employee') : t('contractor', 'Contractor');
  /*
   * Which part of a pay run someone is in (payroll/payables.ts): employees and contractors are paid with payroll; bills
   * are payees paid through payables (outside companies, contractors on net-day terms). The server says which, on the
   * upcoming preview (`paid_through`) and on each drafted item (`metadata.paid_through`); anything else is payroll.
   */
  /** What a pay run is called: its schedule, or that it is an extra one. */
  const runName = (run) => (clean(run?.run_type) === 'off_cycle' ? t('extra_run', 'Extra pay run') : clean(obj(run?.schedule).name));
  const paidThroughOf = (item) => clean(item?.paid_through || obj(item?.metadata).paid_through) || 'payroll';
  const sectionOf = (item) => paidThroughOf(item) === 'payables' ? 'bills' : clean(obj(item?.payee).worker_type || 'employee') === 'employee' ? 'employees' : 'contractors';
  const dueOf = (item) => clean(item?.due_date || obj(item?.metadata).due_date);
  const termsOf = (item) => obj(item?.payment_terms || obj(item?.metadata).payment_terms);
  const termsLabel = (terms) => clean(obj(terms).basis) === 'net_days' ? t('net_days', 'Net {days}', { days:num(obj(terms).net_days) }) : t('on_pay_date', 'Due on the pay date');

  /** What a pay run pays one person, from either the upcoming preview or a drafted run's item. */
  function line(item, preview){
    const source = preview ? obj(item.accrued) : item;
    const totals = obj(source.subgroup_totals);
    const kinds = Object.entries(totals).filter(([key, value]) => !['reimbursement', 'off_cycle', 'clawback'].includes(key) && num(value) > 0);
    return {
      id:payeeKey(item.payee), payee:obj(item.payee), kinds, totals,
      reimbursement:num(totals.reimbursement), offCycle:Math.abs(num(totals.off_cycle)), clawback:Math.abs(num(totals.clawback)),
      earned:sum(kinds, ([, value]) => value), net:num(source.net_cents), projected:preview ? num(obj(item.projected).net_cents) : 0,
      status:preview ? '' : clean(item.status), item:preview ? null : item, section:sectionOf(item), due:dueOf(item), terms:termsOf(item)
    };
  }
  /** Everyone in a pay run: a drafted one's own items, or who the upcoming preview says it will pay. */
  function runLines(run){
    if (run?.batch) return arr(run.batch.items).map((item) => line(item, false));
    return [...arr(run?.occurrence?.employees), ...arr(run?.occurrence?.subcontractors)].map((item) => line(item, true));
  }
  const STATUS = {
    none:['not_drafted', 'Not drafted', 'neutral'], void:['voided', 'Voided', 'muted'], paid:['paid', 'Paid', 'ok'], bills:['bills_open', 'Bills open', 'info'],
    run:['submitted', 'Submitted', 'info'], partial:['partly_paid', 'Partly paid', 'info'], pending:['waiting_approval', 'Waiting for approval', 'warn'],
    rejected:['rejected', 'Rejected', 'danger'], approved:['approved', 'Approved', 'ok'], draft:['draft', 'Draft', 'neutral']
  };
  /** Where a pay run is. `key` decides what can be done to it; `step` is its place on the step track (steps()). */
  function runStatus(batch){
    let key = 'draft';
    if (!batch) key = 'none';
    else {
      const approval = clean(obj(batch.approval).status), status = clean(batch.status), items = arr(batch.items);
      if (status === 'void' || status === 'paid') key = status;
      // Everyone paid with payroll is paid; bills wait for payables.
      else if (['run', 'partial'].includes(status) && items.some((item) => sectionOf(item) === 'bills' && clean(item.status) !== 'paid') && items.every((item) => sectionOf(item) === 'bills' || clean(item.status) === 'paid')) key = 'bills';
      // Submitted, and some already paid: the stored status stays `run` until everyone is.
      else if (status === 'run' && items.some((item) => clean(item.status) === 'paid') && items.some((item) => clean(item.status) !== 'paid')) key = 'partial';
      else if (status === 'run' || status === 'partial') key = status;
      else if (approval === 'pending' || approval === 'rejected') key = approval;
      else if (approval === 'approved' || approval === 'finalized') key = 'approved';
    }
    const [wordKey, word, tone] = STATUS[key];
    return { key, label:t(wordKey, word), tone };
  }
  /** The steps a pay run goes through, for the step track: [{ id, label, state: 'done' | 'now' | 'next' | 'bad' }]. */
  function steps(batch, { approvalRequired = true } = {}){
    const key = runStatus(batch).key;
    const list = [['draft', t('step_word_draft', 'Draft')], ...(approvalRequired || ['pending', 'rejected', 'approved'].includes(key) ? [['approve', t('step_word_approve', 'Approve')]] : []), ['enter', t('step_word_submit', 'Submit')], ['paid', t('step_word_paid', 'Paid')]];
    // The step waiting to be done.
    const now = { none:'draft', draft:approvalRequired ? 'approve' : 'enter', pending:'approve', rejected:'approve', approved:'enter', run:'paid', partial:'paid', bills:'paid', paid:'', void:'' }[key];
    const at = now ? list.findIndex(([id]) => id === now) : list.length;
    return list.map(([id, label], index) => ({ id, label, state:key === 'void' ? 'next' : index < at ? 'done' : index === at ? (key === 'rejected' ? 'bad' : 'now') : 'next' }));
  }
  const runKey = (run) => clean(run?.batch?.id) || `${clean(run?.occurrence?.schedule?.id)}~${clean(run?.occurrence?.pay_date)}`;

  // ---- Data ------------------------------------------------------------------------------------------------
  /*
   * One store per organization and branch filter, shared by every open screen and widget. A screen watches the names it
   * draws (RESOURCES) and is told only when what it watches changed:
   *
   *   const data = core.store(orgId, { branch });
   *   const watch = data.watch(['dashboard', 'attention'], (changed) => draw());   // called once each is known, then on change
   *   data.get('dashboard'), data.error('dashboard'), data.loading('dashboard')
   *   data.range({ from, through })    the days the pay runs are read for
   *   data.reload(['dashboard'])       read again now (quietly); all watched ones without a list
   *   watch.stop()
   *
   * Any payroll write (fm:payroll:updated, sent by PayrollAPI, the assistant and the event stream) reads what is
   * watched again; an answer that is the same as before tells nobody. Kept answers are shown at once and read again.
   */
  const api = () => window.PayrollAPI;
  const published = (orgId, name, args) => api().published.read(orgId, name, args);
  // One answer holds about 1,500 earnings at most and they come oldest first, so a long ledger is read in pages: each
  // starts at the moment the last one ended, and what both hold is kept once.
  const LEDGER_PAGE = 500;
  async function ledger(orgId, args){
    const found = new Map();
    for (let from = clean(args.from); ;) {
      const page = arr(await published(orgId, 'records', { ...args, ...(from ? { from } : {}), limit:LEDGER_PAGE }));
      const before = found.size;
      page.forEach((entry) => found.set(entry.id, entry));
      from = clean(page.at(-1)?.eligible_at);
      if (page.length < LEDGER_PAGE || found.size === before) return [...found.values()];
    }
  }
  const RESOURCES = {
    structure:async ({ orgId }) => { const result = await window.PlatformAPI?.publication?.read?.(orgId, { provider:'organization-branches', export:'structure', target:{ scope:'organization', organizationId:orgId } }); return result?.status === 'ready' ? obj(result.value) : {}; },
    configuration:({ orgId }) => published(orgId, 'configuration'),
    vocabulary:async ({ orgId }) => { lastVocabulary = obj(await api().pay.vocabulary(orgId)); return lastVocabulary; },
    directory:({ orgId }) => published(orgId, 'directory'),
    dashboard:({ orgId, range, args }) => api().dashboard(orgId, { from:range.from, through:range.through, include_projected:true, history_limit:1, ...args }),
    batches:({ orgId, args }) => api().batches.list(orgId, { limit:100, ...args }).then((result) => arr(result?.batches)),
    schedules:({ orgId }) => api().schedules.list(orgId, { includeArchived:true }).then((result) => arr(result?.schedules)),
    attention:({ orgId, args }) => published(orgId, 'attention', args),
    approvals:({ orgId }) => api().approvals.mine(orgId).then((result) => { approvalsSeen.set(orgId, num(result?.count)); return result; }),
    bills:({ orgId, args }) => published(orgId, 'bills', { status:'all', ...args }),
    offCycle:({ orgId, args }) => api().offCycle.list(orgId, args),
    rules:({ orgId }) => api().pay.rules(orgId),
    projected:({ orgId }) => api().pay.projected(orgId),
    /** What each person earned and was paid between two days: 'peoplePay?from=2026-12-01&through=2026-12-31'. */
    peoplePay:({ orgId, args }) => published(orgId, 'people_pay', args),
    catalog:({ orgId }) => api().artifacts.catalog(orgId).then((result) => arr(result?.exports)),
    templates:({ orgId }) => published(orgId, 'export_templates').then((result) => arr(result?.templates)),
    /** The same templates with what a file's columns can show: { templates, sources, date_formats, people }. */
    templateCatalog:({ orgId }) => published(orgId, 'export_templates').then(obj),
    /** The earnings ledger. Read with its filters in the name: 'records?kind=commission&from=2026-12-01'. */
    records:({ orgId, args }) => ledger(orgId, { ...args, ...(args.include_projected !== undefined ? { include_projected:String(args.include_projected) !== 'false' } : {}) }),
    artifacts:({ orgId }) => api().artifacts.list(orgId, { limit:100 }).then((result) => arr(result?.artifacts)),
    /** How each collection is shown (config library kind collection_view): columns and their order, sort, layouts. */
    views:() => fetch(new URL('/v1/config-library/read/collection_view', location.href)).then((response) => response.ok ? response.json() : { entries:[] }).then((body) => Object.fromEntries(arr(body?.entries).map((entry) => [entry.id, entry.data])))
  };
  // Read once for a page: nothing in Payroll changes them (a settings change does, and sends fm:payroll:settings).
  const STEADY = new Set(['structure', 'vocabulary', 'directory', 'views', 'configuration', 'rules', 'schedules']);
  // A name may carry its own arguments ('records?kind=commission'): two screens that filter a read differently each keep theirs.
  const resourceOf = (name) => { const [id, query = ''] = name.split('?'); return { id, extra:Object.fromEntries(new URLSearchParams(query)) }; };
  const stores = new Map();
  const FORECAST = 'projected';
  let wroteAt = 0;                         // when this page's last write ended
  const ECHO_MS = 1500;
  /* What the assistant changes for this person is written on the server, so the page is told on its one event stream. */
  const followed = new Set();
  function followAssistant(orgId){
    if (!orgId || followed.has(orgId) || !window.PlatformRealtime?.subscribe) return;
    followed.add(orgId);
    // This page's own write comes back as well, just after the screens began to read it: that one waits until they have.
    let later = 0;
    const changed = () => { clearTimeout(later); later = setTimeout(() => window.dispatchEvent(new Event('fm:payroll:updated')), Date.now() - wroteAt < ECHO_MS ? 2 * ECHO_MS : 0); };
    window.PlatformRealtime.subscribe(orgId, 'published.payroll', changed, { onResync:changed });
  }
  /** `range`: a widget that was given its own dates has a store of its own, so it never moves the days another one shows. */
  function store(orgId, { branch = '', range:own = null } = {}){
    const id = `${orgId}|${branch}${own ? `|${own.from}~${own.through}` : ''}`;
    if (stores.has(id)) return stores.get(id);
    const today = dayKey();
    const entries = new Map(), watches = new Set();
    let range = own ? { from:own.from, through:own.through } : { from:today, through:addDays(today, 62) };
    const args = branch ? { branch_ids:branch } : {};
    // What is the same for every branch is not read again for another one: its buttons and columns stay where they are.
    const sibling = [...stores.values()].find((other) => other.orgId === orgId);
    if (sibling) for (const name of STEADY) { const known = sibling.known(name); if (known) entries.set(name, known); }
    const entry = (name) => { if (!entries.has(name)) entries.set(name, { value:undefined, key:'', error:'', at:0, busy:null, began:0, again:false }); return entries.get(name); };
    const tell = (names) => { for (const watch of [...watches]) { const mine = names.filter((name) => watch.names.includes(name)); if (mine.length) { try { watch.fn(mine); } catch (error) { console.error('[payroll] a screen failed to draw', error); } } } };
    function read(name){
      const it = entry(name);
      if (it.busy) { it.again = true; return it.busy; }
      const { id:resource, extra } = resourceOf(name);
      if (!RESOURCES[resource] || (!api() && name !== 'structure' && name !== 'views')) { it.error = t('unavailable', 'This could not be loaded.'); it.at = Date.now(); tell([name]); return Promise.resolve(); }
      const asked = JSON.stringify(range), began = it.began = Date.now();
      it.busy = Promise.resolve().then(() => RESOURCES[resource]({ orgId, args:{ ...args, ...extra }, range })).then((value) => ({ value }), (error) => ({ error:clean(error?.message) || t('unavailable', 'This could not be loaded.') })).then((result) => {
        it.busy = null;
        // Asked for again meanwhile: an answer from before the last write is not shown, a later one is until the next.
        const stale = name === 'dashboard' && asked !== JSON.stringify(range), again = it.again || stale;
        it.again = false;
        if (again && (stale || held || began < wroteAt)) return read(name);
        const first = !it.at;
        it.at = Date.now();
        if (result.error) { const changed = first || it.error !== result.error; it.error = result.error; if (changed) tell([name]); return again ? read(name) : undefined; }
        const key = JSON.stringify(result.value) || '';
        const changed = first || it.key !== key || !!it.error;
        it.value = result.value; it.key = key; it.error = '';
        if (changed) tell([name]);
        return again ? read(name) : undefined;
      });
      return it.busy;
    }
    const watched = () => [...new Set([...watches].flatMap((watch) => (watch.paused ? [] : watch.names)))];
    let timer = 0, held = 0;
    const self = {
      orgId, branch, args,
      get:(name) => entry(name).value,
      error:(name) => entry(name).error,
      loading:(name) => !entry(name).at,
      known:(name) => { const it = entries.get(name); return it?.at && !it.error ? { ...it, busy:null, again:false } : null; },
      ready:(names) => arr(names).every((name) => entry(name).at),
      watch(names, fn){
        const watch = { names:arr(names), fn, paused:false };
        watches.add(watch);
        for (const name of watch.names) if (!entry(name).at || (!STEADY.has(name) && Date.now() - entry(name).at > 4000)) read(name);
        return { stop(){ watches.delete(watch); }, pause(value){ const was = watch.paused; watch.paused = !!value; if (was && !value) self.reload(watch.names.filter((name) => !STEADY.has(name))); }, names:watch.names };
      },
      /** The forecast takes the server longest, so it is read after what the ledger holds. */
      reload(names, since = Infinity){
        // `since`: what is being read already, from after that moment, is not asked for twice.
        const list = (names ? arr(names) : watched().filter((name) => !STEADY.has(name))).filter((name) => !(entry(name).busy && entry(name).began >= since)), last = list.filter((name) => name === FORECAST);
        return Promise.all(list.filter((name) => name !== FORECAST).map(read)).then(() => Promise.all(last.map(read)));
      },
      /** `attention` items a person has just settled: gone from every screen at once, until the next read says what is left. */
      settle(items){
        const it = entry('attention'), ids = new Set(arr(items).map((item) => item.id));
        const left = arr(obj(it.value).items).filter((item) => !ids.has(item.id)), taken = arr(obj(it.value).items).filter((item) => ids.has(item.id));
        if (!taken.length) return;
        const counts = { ...obj(it.value.counts) };
        for (const item of taken) counts[item.kind] = Math.max(0, num(counts[item.kind]) - 1);
        it.value = { ...it.value, items:left, counts, total:Math.max(0, num(it.value.total) - taken.length) };
        it.key = JSON.stringify(it.value);
        tell(['attention']);
      },
      /** One read, for code that does not draw it (a menu's list of people). */
      async once(name){ if (!entry(name).at) await (entry(name).busy || read(name)); return entry(name).value; },
      range(next){ if (next && (next.from !== range.from || next.through !== range.through)) { range = { from:clean(next.from), through:clean(next.through) }; read('dashboard'); } return range; },
      soon(){ if (!held) { const since = Date.now(); clearTimeout(timer); timer = setTimeout(() => self.reload(null, since), 60); } },
      /** While a write of several steps runs (four shifts approved), nothing half done is read or shown: perform reads after. */
      hold(on){ held = Math.max(0, held + (on ? 1 : -1)); if (held) clearTimeout(timer); if (!on) wroteAt = Date.now(); }
    };
    window.addEventListener('fm:payroll:updated', self.soon);
    followAssistant(orgId);
    window.addEventListener('fm:payroll:settings', () => self.reload(watched()));
    stores.set(id, self);
    return self;
  }

  /*
   * Runs a write. `root` shows it is busy (and takes no second click), an error is said in a toast, and whatever the
   * screens show is read again. Resolves with the write's answer, or null when it failed.
   */
  const busy = new WeakSet();
  async function perform(work, { root = null, done = '', note = '', data = null, failed = '' } = {}){
    if (root && busy.has(root)) return null;
    if (root) { busy.add(root); root.classList.add('fmp-busy'); }
    data?.hold?.(true);
    try {
      const result = await work();
      if (done) toast(done, note);
      return result ?? true;
    } catch (error) {
      // What a check of the request itself says is for a developer.
      toast(failed || t('not_done', 'That did not work'), /does not match its declared schema/.test(clean(error?.message)) ? '' : clean(error?.message), false);
      return null;
    } finally {
      data?.hold?.(false);
      if (root) { busy.delete(root); root.classList.remove('fmp-busy'); }
      // Saved is saved: whoever asked goes on now, and the screen reads the change behind them.
      Promise.resolve(data?.reload?.()).catch(() => {});
    }
  }
  /** What working out earnings came to: only what there is something to say about. */
  function refreshed(result){
    const parts = [[result.posted_count, 'refresh_changed', '{count} changed'], [result.held_count, 'refresh_review', '{count} to review'], [result.unresolved_count, 'refresh_problem', '{count} with a problem']];
    toast(t('refreshed', 'Earnings refreshed'), parts.filter(([count]) => num(count)).map(([count, key, words]) => t(key, words, { count:num(count) })).join(' \u00b7 '), !num(result.unresolved_count));
  }
  /*
   * A coming pay run is what the ledger holds, and pay rules post to it only when they are asked: until then what was
   * earned since, and the people who earned it, are missing. So a screen that shows a coming run has the rules asked
   * again, quietly, at most once in a few minutes for the page. The write tells every screen to read again
   * (fm:payroll:updated). Returns the promise while they are being worked out, or null when there is nothing to wait for.
   */
  const FRESH_MS = 5 * 60 * 1000;
  const fresh = new Map();
  function freshEarnings(ctx){
    const last = fresh.get(ctx.orgId);
    if (last && Date.now() - last.at < FRESH_MS) return last.run;
    if (!api()?.pay?.refreshEarnings || !ctx.can('earnings.refresh')) return null;
    const entry = { at:Date.now(), run:null };
    entry.run = Promise.resolve(api().pay.refreshEarnings(ctx.orgId)).then(() => {}, (error) => { console.warn('[payroll] earnings could not be refreshed', clean(error?.message)); }).then(() => { entry.run = null; });
    fresh.set(ctx.orgId, entry);
    return entry.run;
  }
  function download(url){
    const link = document.createElement('a');
    link.href = url; link.download = ''; link.rel = 'noopener';
    document.body.appendChild(link); link.click(); link.remove();
  }

  // ---- Markup every screen shares --------------------------------------------------------------------------

  /*
   * Pages over each other in one area: opening something slides it in from the right over what it came from, Back slides
   * it out again. What it came from stays as it was (scroll, focus). `host` needs a height; each page scrolls itself.
   *   const pages = ui.slides(host);
   *   pages.first                         the page at the bottom
   *   pages.push((el, page) => {...})     draws the next page; may return a function that runs when it is gone
   *   pages.back(), pages.depth()
   */
  function slides(host){
    host.classList.add('fmp-slides');
    const stack = [];
    const make = () => { const el = document.createElement('div'); el.className = 'fmp-slide'; el.tabIndex = -1; host.appendChild(el); return el; };
    const under = (el, on) => { el.classList.toggle('under', on); el.inert = on; };
    const first = make();
    stack.push({ el:first });
    return {
      first,
      depth:() => stack.length - 1,
      top:() => stack.at(-1).el,
      push(draw){
        const below = stack.at(-1), el = make(), entry = { el, opener:document.activeElement, gone:null };
        el.classList.add('coming');
        stack.push(entry);
        entry.gone = draw(el, entry) || null;
        void el.offsetWidth;
        el.classList.remove('coming');
        under(below.el, true);
        // Keys (Escape, Tab) go to the page now shown.
        if (!el.contains(document.activeElement)) el.focus({ preventScroll:true });
        return el;
      },
      back(){
        if (stack.length < 2) return false;
        const entry = stack.pop();
        under(stack.at(-1).el, false);
        entry.el.inert = true;
        entry.el.classList.add('going');
        let done = false;
        const finish = () => { if (done) return; done = true; try { entry.gone?.(); } finally { entry.el.remove(); } };
        entry.el.addEventListener('transitionend', (event) => { if (event.target === entry.el) finish(); });
        setTimeout(finish, 400);
        // What opened it may have been drawn again meanwhile: then the page itself takes the focus.
        (entry.opener?.isConnected ? entry.opener : stack.at(-1).el).focus?.({ preventScroll:true });
        return true;
      },
      destroy(){ while (stack.length) stack.pop().gone?.(); host.replaceChildren(); }
    };
  }

  const icon = (name) => (name ? `<i class="fas ${esc(name)}" aria-hidden="true"></i>` : '');
  const ui = {
    icon,
    /** A person, group or company: face and name; `sub` only where the name alone is ambiguous, `under` its HTML form. */
    person(payee, { sub = '', under = '', size = 28 } = {}){
      const face = kit()?.avatar ? kit().avatar({ name:payeeName(payee), photoUrl:payee?.photo_url || payee?.photoUrl || payee?.avatar_url, id:payee?.id }, { size, square:clean(payee?.type) === 'organization_connection' }) : '';
      return `<span class="fmp-person">${face}<span class="fmp-person-name"><b>${esc(payeeName(payee))}</b>${under || (sub ? `<small>${esc(sub)}</small>` : '')}</span></span>`;
    },
    /** tone: '' | primary | quiet | danger. In a tight place the words leave and the icon stays (`collapse`). */
    button({ label, icon:name = '', tone = '', attrs = '', tooltip = '', collapse = false, count = 0, disabled = false }){
      return `<button type="button" class="fmp-btn${tone ? ` ${esc(tone)}` : ''}${collapse ? ' collapse' : ''}" aria-label="${esc(label)}" ${attrs}${disabled ? ' disabled' : ''}${tip(tooltip || (collapse ? label : ''))}>${icon(name)}<span>${esc(label)}</span>${count ? `<b class="fmp-count">${esc(count)}</b>` : ''}</button>`;
    },
    iconButton({ label, icon:name, attrs = '', tone = '', pressed = null }){
      return `<button type="button" class="fmp-icon-btn${tone ? ` ${esc(tone)}` : ''}" aria-label="${esc(label)}"${pressed === null ? '' : ` aria-pressed="${!!pressed}"`} ${attrs}${tip(label)}>${icon(name)}</button>`;
    },
    /** A short state with its colour. */
    status:({ label, tone = 'neutral', tooltip = '' }) => `<span class="fmp-status ${esc(tone)}"${tip(tooltip)}><i aria-hidden="true"></i>${esc(label)}</span>`,
    /** Something wrong with one person or row, that opens where it is fixed. */
    flag:({ label, tone = 'warn', attrs = '', tooltip = '', icon:name = 'fa-triangle-exclamation' }) => `<button type="button" class="fmp-flag ${esc(tone)}" ${attrs}${tip(tooltip)}>${icon(name)}<span>${esc(label)}</span></button>`,
    steps(list){
      return `<ol class="fmp-track">${list.map((step) => `<li data-step="${esc(step.id)}" class="${esc(step.state)}"${step.state === 'now' ? ' aria-current="step"' : ''}${tip(step.tooltip)}><i aria-hidden="true">${step.state === 'done' ? icon('fa-check') : step.state === 'bad' ? icon('fa-xmark') : ''}</i><span>${esc(step.label)}</span></li>`).join('')}</ol>`;
    },
    /** One choice of a few, always visible: [{ id, label, icon }]. With `icons` only the icons show. */
    segments:(items, value, { attr = 'data-seg', label = '', icons = false } = {}) => `<div class="fmp-seg${icons ? ' icons' : ''}" role="radiogroup" aria-label="${esc(label)}">${items.map((item) => `<button type="button" role="radio" aria-checked="${item.id === value}" ${attr}="${esc(item.id)}"${icons ? ` aria-label="${esc(item.label)}"${tip(item.label)}` : ''}>${icon(item.icon)}${icons ? '' : `<span>${esc(item.label)}</span>`}${item.count ? `<b class="fmp-count">${esc(item.count)}</b>` : ''}</button>`).join('')}</div>`,
    search:({ value = '', label = t('search', 'Search'), attrs = 'data-search' } = {}) => `<label class="fmp-search">${icon('fa-magnifying-glass')}<input type="search" value="${esc(value)}" placeholder="${esc(label)}" aria-label="${esc(label)}" autocomplete="off" ${attrs}></label>`,
    /** Nothing here, or it could not be read. `retry` adds the button (data-act="retry"). */
    state:({ icon:name = 'fa-circle-info', title, retry = false, action = '' }) => `<div class="fmp-state">${icon(name)}<strong>${esc(title)}</strong>${retry ? ui.button({ label:t('try_again_short', 'Try again'), icon:'fa-rotate', attrs:'data-act="retry"' }) : action}</div>`,
    /** Label and figure, side by side in a run of them. */
    figure:({ label, value, tone = '', tooltip = '' }) => `<div class="fmp-figure ${esc(tone)}"${tip(tooltip)}><span>${esc(label)}</span><b>${esc(value)}</b></div>`,
    skeleton:(lines = 5) => `<div class="fmp-skel" aria-hidden="true">${'<i></i>'.repeat(lines)}</div>`,
    /** The same for a list: rows where the rows will be. `lead` an icon first, `parts` the blocks at the end of a row. */
    skeletonRows:(rows = 5, { lead = false, parts = 0 } = {}) => `<div class="fmp-skel-rows" aria-hidden="true">${`<div>${lead ? '<i class="lead"></i>' : ''}<span><i></i><i></i></span>${'<i class="part"></i>'.repeat(parts)}</div>`.repeat(rows)}</div>`,
    patch:(host, html, options = {}) => { if (kit()?.patch) return kit().patch(host, html, { key:(node) => node.getAttribute?.('data-key') || null, ...options }); if (host.innerHTML !== html) host.innerHTML = html; return true; },
    /** A menu, a small form or a question at the thing it is about: the People kit's, with Payroll's look. */
    menu:(anchor, options) => kit().menu(anchor, options),
    form:(anchor, options) => kit().form(anchor, options),
    confirm:(anchor, options) => kit().confirm(anchor, options),
    /** Asked before something typed and not saved is let go. */
    discard:(anchor) => kit().confirm(anchor, { title:t('discard_changes', 'Discard your changes?'), confirmLabel:t('discard', 'Discard'), tone:'danger' }),
    select:(options) => kit().select(options),
    /** A small panel at the thing it is about, for what is neither a menu nor a form. `onClick(event, handle)`. */
    pop(anchor, { html, label = '', align = 'start', onClick = null }){
      const panel = document.createElement('div');
      panel.className = 'fmp-pop';
      panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', label);
      panel.innerHTML = html;
      const handle = kit().layer(anchor, panel, { align });
      if (onClick) panel.addEventListener('click', (event) => onClick(event, handle));
      // Where there is something to press, the keyboard goes on from there; closing gives the focus back.
      panel.querySelector('button')?.focus({ preventScroll:true });
      return handle;
    },
    /** Which days a screen is about, the way Timesheets shows its week: back, its name (a menu of others), on, and back to now. */
    span(span){
      const now = { week:t('ts_this_week', 'This week'), quarter:t('this_quarter', 'This quarter'), year:t('this_year', 'This year') }[span.unit] || t('this_month', 'This month');
      const today = dayKey(), choose = t('choose_period', 'Choose a period');
      return `<div class="fmp-span" data-key="span" role="group" aria-label="${esc(t('period', 'Period'))}">
        ${ui.iconButton({ label:spanLabel(spanStep(span, -1)), icon:'fa-chevron-left', attrs:'data-span="back"' })}
        <button type="button" class="fmp-span-name" data-span="choose" aria-haspopup="menu"${tip(choose)}><span>${esc(spanLabel(span))}</span>${icon('fa-chevron-down')}</button>
        ${ui.iconButton({ label:spanLabel(spanStep(span, 1)), icon:'fa-chevron-right', attrs:`data-span="on"${span.through >= today ? ' disabled' : ''}` })}
        ${span.from <= today && span.through >= today ? '' : `<button type="button" class="fmp-btn quiet fmp-span-now" data-span="now">${esc(now)}</button>`}
      </div>`;
    },
    /** A press on it: `show(span)` is told the one asked for. */
    spanPressed(button, span, show){
      const what = button.dataset.span;
      if (what === 'back' || what === 'on') { show(spanStep(span, what === 'back' ? -1 : 1)); return; }
      if (what === 'now') { show(spanAt(span.unit)); return; }
      const week = spanAt('week'), month = spanAt('month');
      const choices = [['ts_this_week', 'This week', week], ['last_week', 'Last week', spanStep(week, -1)], ['this_month', 'This month', month], ['last_month', 'Last month', spanStep(month, -1)], ['this_quarter', 'This quarter', spanAt('quarter')], ['this_year', 'This year', spanAt('year')]];
      const own = () => ui.form(button, { title:t('own_dates', 'Other dates'), submitLabel:t('show', 'Show'), fields:[
        { id:'from', label:t('from', 'From'), type:'date', value:span.from, required:true }, { id:'through', label:t('through', 'Through'), type:'date', value:span.through, required:true }
      ], submit:async (form) => {
        if (clean(form.from) > clean(form.through)) throw new Error(t('dates_in_order', 'The first day is after the last.'));
        show(spanOf(`${clean(form.from)}~${clean(form.through)}`));
        return true;
      } });
      ui.menu(button, { label:t('choose_period', 'Choose a period'), items:[...choices.map(([key, words, value]) => ({ id:value.id, label:t(key, words), hint:spanLabel(value, { short:true }), chosen:value.id === span.id })), { id:'own', label:t('own_dates', 'Other dates'), chosen:!choices.some(([, , value]) => value.id === span.id) }], onSelect:(item) => { if (item.id === 'own') setTimeout(own); else show(spanOf(item.id)); } });
    },
    slides
  };

  /** What one `attention` item is called on the person it is about, wherever it is shown: { label, icon, tone, tooltip }. */
  function problem(item){
    const count = num(item?.count) || 1;
    const [label, icon, tone = 'warn'] = {
      unresolved:[t('problem_unresolved', 'Not worked out'), 'fa-circle-question'],
      end_time:[t('problem_end_time', 'End time'), 'fa-user-clock'],
      shifts:[count === 1 ? t('problem_shift', '1 shift') : t('problem_shifts', '{count} shifts', { count }), 'fa-clock'],
      held:[t('problem_held', 'Correction'), 'fa-code-compare'],
      back_pay:[t('problem_back_pay', 'Back pay'), 'fa-clock-rotate-left'],
      finalized:[t('problem_finalized', 'Work not paid'), 'fa-clipboard-check'],
      reimbursement:[t('problem_no_schedule', 'No pay schedule'), 'fa-calendar-xmark'],
      no_schedule:[t('problem_no_schedule', 'No pay schedule'), 'fa-calendar-xmark'],
      bill:[t('problem_bill', 'Bill paid'), 'fa-file-invoice-dollar', 'info']
    }[clean(item?.kind)] || [clean(item?.title), 'fa-triangle-exclamation'];
    return { label, icon, tone, tooltip:[clean(item?.title), clean(item?.reason)].filter(Boolean).join(': ') };
  }

  /* The organization's words for a branch and a region (terminology keys branches.*). */
  function branchWords(){
    const word = (key, fallback) => clean(window.Portal?.terminology?.get?.(`branches.${key}`, fallback) || window.PlatformTerminology?.get?.(`branches.${key}`, fallback)) || fallback;
    const lower = (value) => value.charAt(0).toLowerCase() + value.slice(1);
    const Branch = word('branch', 'Branch'), Branches = word('branches', 'Branches'), Region = word('region', 'Region');
    return { Branch, Main:word('main_branch', 'Main branch'), branch:lower(Branch), branches:lower(Branches), region:lower(Region) };
  }
  /** What the organization calls a group of people that is paid as one ("crew"), for `count` of them. */
  function groupWord(count){
    const [key, fallback] = count === 1 ? ['resource_group_singular', 'Crew'] : ['resource_group_plural', 'Crews'];
    return (clean(kit()?.term?.(`workforce.${key}`, fallback)) || fallback).toLowerCase();
  }
  /** Who a total is for, in words: "2 people, 1 crew, 1 bill". */
  function howMany(payees, bills = 0){
    const of = (type) => payees.filter((payee) => clean(payee?.type) === type).length;
    const groups = of('resource_group'), companies = of('organization_connection'), people = payees.length - groups - companies;
    return [people === 1 ? t('one_person', '1 person') : people ? t('people_count', '{count} people', { count:people }) : '', groups ? `${groups} ${groupWord(groups)}` : '',
      companies === 1 ? t('one_company', '1 company') : companies ? t('companies_count', '{count} companies', { count:companies }) : '', bills === 1 ? t('one_bill', '1 bill') : bills ? t('bills_count', '{count} bills', { count:bills }) : ''].filter(Boolean).join(', ');
  }
  /** The branch filter's choices, or none where the organization has one branch. */
  function branchOptions(structure){
    if (obj(structure).multiple !== true) return [];
    const access = obj(structure.access), words = branchWords();
    const names = new Map(arr(structure.branches).map((branch) => [clean(branch.id), clean(branch.name) || words.Main]));
    const options = [{ value:'', label:access.restricted ? t('my_branches', 'My {branches}', { branches:words.branches }) : t('all_branches', 'All {branches}', { branches:words.branches }) }, { value:'mine', label:t('my_branch', 'My {branch}', { branch:words.branch }) }];
    if (arr(structure.my_region_ids).length && access.see !== 'own') options.push({ value:'region', label:t('my_region', 'My {region}', { region:words.region }) });
    arr(access.visible_branch_ids).forEach((id) => options.push({ value:id, label:names.get(clean(id)) || id }));
    return options;
  }

  // ---- Columns: which show, in what order, is data ---------------------------------------------------------
  /*
   * A screen declares every column it can draw; the collection's view (config library, kind collection_view, id
   * `payroll.<name>`) says which are shown, in what order, with what importance and the sort to start with. Without a
   * view (not read yet, or none) every declared column shows in the order declared.
   */
  function columnsFor(name, declared, views){
    const view = obj(obj(views)[`payroll.${name}`]);
    const known = new Map(declared.map((column) => [column.id, column]));
    if (!arr(view.columns).length) return declared;
    const out = [];
    for (const entry of view.columns) {
      if (entry.id === '*') { out.push(...declared.filter((column) => column.dynamic)); continue; }
      const column = known.get(entry.id);
      if (column) out.push({ ...column, ...(entry.priority !== undefined ? { priority:entry.priority } : {}) });
    }
    return out;
  }
  const viewOf = (name, views) => obj(obj(views)[`payroll.${name}`]);

  // ---- Views -----------------------------------------------------------------------------------------------
  /*
   * A screen is a file that calls defineView(id, { mount(host, ctx) }). It is loaded when it is first shown, in the tab,
   * in a widget or beside the assistant alike. `ctx`:
   *   orgId, context, params       the host's; params.widget is true on a dashboard or in the assistant
   *   can(actionId)                may this person do it
   *   data                         the store above, for ctx.branch
   *   panel(options)               opens a panel in this screen's area (FirstMateSidePanel)
   *   openPerson(payee, { tab }), openRun(key), openView(id)    go there: by route in the tab, in place in a widget;
   *                                openPerson(null) puts the person away, { replace:true } adds no step to Back
   *   perform(work, options)       core.perform with this screen's root and data
   * mount returns { destroy(), setActive(on)?, update(next)?, refresh()?, serialize()?, show(target)?, context()? }.
   * `show({ run, person, personTab, layout })` moves an open screen; `context()` is what the assistant is told is on screen.
   */
  const VIEW_FILES = { runs:'runs.js', attention:'attention.js', people:'people.js', person:'person.js', timesheets:'timesheets.js', export:'export.js' };
  const views = new Map(), waiting = new Map();
  function defineView(id, view){ views.set(id, view); waiting.get(id)?.forEach((resolve) => resolve(view)); waiting.delete(id); }
  function fileUrl(file){ return SCRIPT_SRC ? `${SCRIPT_SRC.replace(/core\.js(\?.*)?$/, file)}?v=${REV}` : `../libraries/apps/payroll/${file}?v=${REV}`; }
  function siblingUrl(path){ return new URL(`../../${path}?v=${REV}`, SCRIPT_SRC || location.href).href; }
  const loads = new Map();
  function loadFile(url){
    if (!loads.has(url)) loads.set(url, Promise.resolve(window.FirstMateEmbeddableApps.ensureFiles([url])).catch((error) => { loads.delete(url); throw error; }));
    return loads.get(url);
  }
  async function view(id){
    if (views.has(id)) return views.get(id);
    ensureStyles();
    await Promise.all([
      window.FirstMateDataGrid ? null : loadFile(siblingUrl('data-grid/data-grid.js')),
      window.FirstMateSidePanel ? null : loadFile(siblingUrl('side-panel/side-panel.js')),
      loadFile(fileUrl(VIEW_FILES[id] || `${id}.js`))
    ].filter(Boolean));
    // Asked for now, not when the first rows or the first panel are there: neither is ever seen without its styles.
    window.FirstMateDataGrid.ensureStyles();
    window.FirstMateSidePanel.ensureStyles?.();
    if (views.has(id)) return views.get(id);
    return new Promise((resolve) => waiting.set(id, [...(waiting.get(id) || []), resolve]));
  }
  function ensureStyles(){
    if (document.getElementById('fmp-styles')) return;
    const link = document.createElement('link');
    link.id = 'fmp-styles'; link.rel = 'stylesheet'; link.href = fileUrl('payroll.css');
    document.head.appendChild(link);
    kit()?.ensureStyles?.();
  }

  /** Mounts a screen in `host`. Returns its handle at once; the screen draws when its file is there. */
  function mountView(id, host, context = {}, options = {}){
    ensureStyles();
    const orgId = orgOf(context), params = { ...obj(context.params), ...obj(options.params) };
    const rootEl = document.createElement('div');
    rootEl.className = `fmp fmp-${id}${params.widget ? ' in-widget' : ''}`;
    host.appendChild(rootEl);
    // Words cut short say the rest when pointed at (the data grid does it for its own cells).
    rootEl.addEventListener('pointerover', ({ target:at }) => { if (at.scrollWidth > at.clientWidth && !at.closest('[data-fm-tooltip]') && getComputedStyle(at).textOverflow === 'ellipsis') at.dataset.fmTooltip = clean(at.textContent); });
    let inner = null, dead = false, active = true, pending = null, extra = null, suggested = '';
    /* The assistant's suggested questions follow the state shown (guided-experiences.js): it is told when that changes. */
    const tellAssistant = () => {
      const next = params.widget ? '' : clean(obj(inner?.context?.()).suggest);
      if (next !== suggested) { suggested = next; window.dispatchEvent(new Event('fm:assistant-context:updated')); }
    };
    let branch = clean(params.branch_ids);
    const range = params.widget && clean(params.from) && clean(params.through) ? { from:clean(params.from), through:clean(params.through) } : null;
    const data = () => store(orgId, { branch, range });
    const ctx = {
      orgId, context, params, root:rootEl,
      // `mine`: a screen about the person looking at it, even for someone who may see everyone's shifts.
      can:(action) => !(params.mine === true && action === 'timesheets.all') && allows(action, context),
      get data(){ return data(); },
      get branch(){ return branch; },
      /** Another branch's data: the screen is drawn again from it. */
      setBranch(value){
        if (clean(value) === branch) return;
        const chosenHere = rootEl.contains(document.activeElement);
        window.FirstMateSidePanel?.of(rootEl)?.close('close');
        branch = clean(value); inner?.destroy?.(); inner = null; rootEl.replaceChildren();
        start().then(() => { if (chosenHere) rootEl.querySelector('select[name="branch"]')?.focus({ preventScroll:true }); });
      },
      panel:(panelOptions) => window.FirstMateSidePanel.open(rootEl, panelOptions),
      perform:(work, performOptions = {}) => perform(work, { root:rootEl, data:data(), ...performOptions }),
      openPerson(payee, personOptions = {}){ if (options.go) return options.go({ person:payee ? payeeKey(payee) : '', personTab:clean(personOptions.tab) }, personOptions); return openPersonHere(payee, personOptions); },
      openPersonHere:(payee, personOptions) => openPersonHere(payee, personOptions),
      openRun:(key, more) => options.go?.({ view:'upcoming', run:key }, more),
      openView:(viewId, more = {}) => options.go?.({ view:viewId, ...more }),
      /** Changes where the app is (what its route holds): { week, worker, person, run, view }, { replace }. */
      go:(next, how) => options.go?.(next, how),
      routed:!!options.go,
      changed:() => { options.onChange?.(); tellAssistant(); }
    };
    // Someone's pay beside whatever is shown: the same panel from a pay run, the list of people, a shift or a widget.
    async function openPersonHere(payee, personOptions = {}){
      const person = await view('person');
      if (dead) return null;
      extra = person.open(ctx, payee, personOptions);
      return extra;
    }
    async function start(){
      try {
        const loaded = await view(id);
        if (dead || inner) return;
        rootEl.classList.remove('fmp-failed');
        inner = loaded.mount(rootEl, ctx) || {};
        if (!active) inner.setActive?.(false);
        if (pending) { const target = pending; pending = null; inner.show?.(target); }
        tellAssistant();
        // What a press opens is there before the press: the panels' files, and the people a form lists, come once this screen is drawn and the page is idle.
        if (options.go) (window.requestIdleCallback || setTimeout)(() => { if (dead) return; if (ctx.can('runs.ask') || ctx.can('offcycle.record')) ctx.data.once('directory'); ['person', ...(ctx.can('view.review') ? ['attention'] : []), ...(ctx.can('view.reports') ? ['export'] : [])].forEach((panel) => view(panel).catch(() => {})); });
      } catch (error) {
        console.error('[payroll] a screen could not be opened', error);
        if (dead) return;
        rootEl.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:t('view_failed', 'Payroll could not be opened.'), retry:true });
        rootEl.querySelector('[data-act="retry"]')?.addEventListener('click', () => { rootEl.replaceChildren(); start(); });
      }
    }
    start();
    return {
      id, root:rootEl, ctx,
      show(target){ if (inner) inner.show?.(target); else pending = target; },
      setActive(value){ active = !!value; inner?.setActive?.(active); },
      setVisible(value){ this.setActive(value); },
      update(next){ inner?.update?.(next); },
      refresh:() => (inner?.refresh ? inner.refresh() : data().reload()),
      serialize:() => ({ ...(branch ? { branch_ids:branch } : {}), ...obj(inner?.serialize?.()) }),
      context:() => obj(inner?.context?.()),
      destroy(){ dead = true; try { window.FirstMateSidePanel?.of(rootEl)?.close('host'); } catch (_) {} inner?.destroy?.(); rootEl.remove(); }
    };
  }

  // ---- Other places ------------------------------------------------------------------------------------------
  // From a widget they are places in the portal: the page goes there.
  const travel = (route) => window.Portal?.navigation?.navigate?.(route, { source:'payroll', ownedKeys:Object.keys(route).filter((key) => key !== 'tab') });
  /** Someone's hours: Payroll's Timesheets, or the Timesheets app for who has that instead (app.js). `at` is a moment of the week, `day` opens that one day. */
  function openTimesheets(ctx, userId, { at = '', day = '' } = {}){
    const moment = clean(day || at);
    const week = moment ? mondayOf(moment.length > 10 ? dayKey(moment) : moment) : '', worker = `${clean(userId)}${day ? `~${clean(day).length > 10 ? dayKey(day) : clean(day)}` : ''}`;
    const here = window.AppChrome?.resolve?.('payroll', 'timesheets', ctx.context) === 'timesheets';
    if (here && ctx.routed) return ctx.openView('timesheets', { week, worker });
    return travel({ tab:here ? 'payroll' : 'timesheets', ...(here ? { payrollView:'timesheets' } : {}), payrollWeek:week || null, payrollPerson:worker || null });
  }
  /** Payroll settings, at a place or one thing in them (settings/payroll.js, `at`). */
  const openSettings = (ctx, at = '') => travel({ tab:'payroll', payrollView:'settings', settingsEntity:clean(at) || null });

  // ---- Timesheets extensions -------------------------------------------------------------------------------
  // Another library adds buttons to each shift's actions and layouts beside the week, without editing Timesheets
  // (docs/architecture/timesheets.md, "Extending"). `rowActions(shift, { all })` returns [{ id, label, icon, tooltip,
  // run(shift, { orgId, anchor, showView(viewId, params) }) }]; a view is { id, label, icon, available({ all }),
  // mount(host, data) } returning { update(data), destroy() }, where data is { orgId, from, through, person, shifts,
  // params }. `available` is asked on every draw: false leaves it out. refresh() draws an open Timesheets again.
  const timesheetExtensions = { rowActions:[], views:[] };
  window.FirstMatePayrollTimesheets = {
    extend(extension = {}){
      if (typeof extension.rowActions === 'function') timesheetExtensions.rowActions.push(extension.rowActions);
      for (const entry of arr(extension.views)) if (clean(entry?.id) && !['week', 'list'].includes(clean(entry.id)) && typeof entry.mount === 'function' && !timesheetExtensions.views.some((known) => known.id === entry.id)) timesheetExtensions.views.push(entry);
      document.dispatchEvent(new CustomEvent('firstmate:payroll-timesheets-extended'));
    },
    refresh(){ document.dispatchEvent(new CustomEvent('firstmate:payroll-timesheets-extended')); }
  };
  const timesheets = {
    views:(all) => timesheetExtensions.views.filter((entry) => { try { return typeof entry.available !== 'function' || entry.available({ all }) !== false; } catch (_) { return false; } }),
    actions:(shift, all) => timesheetExtensions.rowActions.flatMap((list) => { try { return arr(list(shift, { all })).filter((action) => clean(action?.id) && clean(action?.label)); } catch (_) { return []; } })
  };

  window.FirstMatePayrollCore = {
    REV, clean, obj, arr, num, sum, esc, fill, t, tip, toast, kit,
    dayKey, addDays, mondayOf, twoWeeks, locale, dateFormat, dateLabel, dateNear, dayIn, periodLabel, spanOf, spanAt, spanStep, spanLabel, timeLabel, dateTimeLabel, money, moneyShort, minus, hours, hoursShort, localInput, payeeKey,
    kindLabel, payeeName, paidAs, paidThroughOf, runName, sectionOf, dueOf, termsOf, termsLabel, line, runLines, runStatus, steps, runKey,
    ACTIONS, allows, feature, orgOf, meOf, approvalsSeen,
    store, perform, refreshed, freshEarnings, download, ui, branchWords, groupWord, howMany, branchOptions, columnsFor, viewOf,
    defineView, view, mountView, ensureStyles, timesheets,
    /** The form for a payment made outside a pay run (person.js, which takes this place once it is loaded). */
    recordPayment:async (...args) => { await view('person'); return window.FirstMatePayrollCore.recordPayment(...args); },
    /** Opens or does what settles one `attention` item (attention.js, which takes this place once it is loaded). */
    resolveProblem:async (...args) => { await view('attention'); return window.FirstMatePayrollCore.resolveProblem(...args); },
    openTimesheets, openSettings,
    problem
  };
})();
