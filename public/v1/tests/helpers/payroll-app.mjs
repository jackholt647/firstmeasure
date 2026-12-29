// The Payroll app in a page of its own, against a stand-in for the publication layer that keeps what is written to it:
// a pay run that is approved comes back approved, a shift comes back with its new revision. Used by
// payroll-app-*-browser.test.mjs and payroll-bills-templates-browser.test.mjs. What each person sees comes from permissions and app flags only, and an operation the
// server refuses someone is refused here too.
//
// It is always Wednesday, December 16, 2026, 10:00 in Chicago, so nothing here depends on the day the tests run: the
// weekly schedule pays on Friday the 18th, the monthly one on the 31st.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const libraries = new URL('../../../libraries/', import.meta.url);
const shots = new URL('../../../../output/payroll-ui/', import.meta.url);
const NOW = '2026-12-16T10:00:00-06:00', ZONE = 'America/Chicago';
/** A day so many days from today, and a moment of it. */
export const day = (offset) => new Date(Date.UTC(2026, 11, 16 + offset)).toISOString().slice(0, 10);
export const at = (offset, hour, minute = 0) => new Date(`${day(offset)}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-06:00`).toISOString();

const user = (id, name, worker_type = 'employee') => ({ type:'organization_user', id, name, worker_type });
export const ana = user('ana', 'Ana Lopez'), ben = user('ben', 'Ben Carter'), carla = user('carla', 'Carla Diaz'), dev = user('dev', 'Dev Patel', 'independent_contractor');
export const summit = { type:'organization_connection', id:'summit', name:'Summit Roofing LLC', worker_type:'subcontractor' };

export function fixtures(){
  const weekly = { id:'weekly', name:'Weekly hourly', currency:'USD', timezone:ZONE, recurrence:{ frequency:'weekly', weekday:5 }, delay:{}, timing_basis:'worked', clawback_cap_percent:25, status:'active', revision:2 };
  const monthly = { id:'monthly', name:'Monthly commissions', currency:'USD', timezone:ZONE, recurrence:{ frequency:'monthly', day:-1 }, delay:{}, timing_basis:'completed', clawback_cap_percent:25, status:'active', revision:1 };
  const over = (totals) => Object.values(totals).filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  const preview = (payee, totals, projected = 0) => {
    const gross = over(totals), off = Math.abs(totals.off_cycle || 0), claw = Math.abs(totals.clawback || 0);
    return { payee, worker_type:payee.worker_type, paid_through:'payroll', accrued:{ payee, gross_cents:gross, deduction_cents:off + claw, off_cycle_cents:off, clawback_cents:claw, net_cents:gross - off - claw, subgroup_totals:totals, entry_count:3 }, projected:{ gross_cents:projected, deduction_cents:0, net_cents:projected, subgroup_totals:projected ? { piece_rate:projected } : {}, entry_count:projected ? 1 : 0 }, forecast_net_cents:gross - off - claw + projected };
  };
  const item = (id, payee, totals, entries, status = 'draft') => {
    const gross = over(totals), deduction = -Object.values(totals).filter((value) => value < 0).reduce((sum, value) => sum + value, 0);
    return { id, batch_id:'', payee, status, gross_cents:gross, commission_cents:totals.commission || 0, deduction_cents:deduction, net_cents:gross - deduction, subgroup_totals:totals, payment_reference:status === 'paid' ? 'GUSTO-4471' : '', metadata:{ paid_through:'payroll' }, entries, revision:1, run_at:'', paid_at:status === 'paid' ? at(-6, 9) : '' };
  };
  const entry = (id, kind, cents, extra = {}) => ({ id, kind, subgroup:kind, state:'accrued', amount_cents:cents, allocation_cents:cents, applied_cents:cents, remaining_cents:0, currency:'USD', description:'', eligible_at:at(-9, 12), metadata:{}, ...extra });
  const olive = { user_id:'owner', name:'Olive Owner' }, maria = { user_id:'maria', name:'Maria Chen' };

  const monthlyBatch = { id:'run_monthly', schedule_id:'monthly', pay_date:day(15), period_start:day(-15), period_end:day(15), status:'draft', currency:'USD', run_type:'regular', approval:{ status:'pending', requested_approvers:[olive, maria], decisions:[{ ...maria, decision:'approved', decided_at:at(-1, 15), note:'' }], submitted_by:olive, submitted_at:at(-1, 11) }, metadata:{}, revision:3,
    items:[item('i_carla', carla, { commission:380000, clawback:-25000 }, [entry('e1', 'commission', 380000, { description:'Estimator commission: 14 Maple St', project_title:'14 Maple St' }), entry('e2', 'clawback', -25000, { subgroup:'clawback', description:'Canceled: 9 Elm Ave' })])],
    total_cents:355000, created_at:at(-1, 10), updated_at:at(-1, 15), run_at:'', paid_at:'' };
  const paidRun = (id, offset, total) => ({ id, schedule_id:'weekly', pay_date:day(offset), period_start:day(offset - 11), period_end:day(offset - 5), status:'paid', currency:'USD', run_type:'regular', approval:{ status:'finalized', requested_approvers:[olive], decisions:[{ ...olive, decision:'approved', decided_at:at(offset - 1, 9) }], finalized_by:olive, finalized_at:at(offset - 1, 9) }, metadata:{}, revision:6,
    items:[item(`${id}_ana`, ana, { hourly:118000, reimbursement:6200 }, [entry(`${id}a`, 'hourly', 118000, { description:'Hours, week of the 1st' }), entry(`${id}r`, 'reimbursement', 6200, { description:'Expense reimbursement: shingles run' })], 'paid'), item(`${id}_ben`, ben, { hourly:96500 }, [entry(`${id}b`, 'hourly', 96500)], 'paid'), item(`${id}_summit`, summit, { piece_rate:total - 220700 }, [entry(`${id}s`, 'piece_rate', total - 220700, { description:'Committed labor: 22 Oak Rd' })], 'paid')],
    total_cents:total, created_at:at(offset - 2, 9), updated_at:at(offset, 9), run_at:at(offset - 1, 10), paid_at:at(offset, 9) });
  const batches = [paidRun('run_w1', -5, 868700), paidRun('run_w2', -12, 912300), monthlyBatch];
  // Payroll reads each pay run's people from the upcoming preview until it is drafted. The second weekly date pays nobody.
  const dashboard = { from:day(0), through:day(62), schedules:[weekly, monthly], diagnostics:[], history:[], branch_scope:{ multiple:true }, upcoming:[
    { schedule:weekly, pay_date:day(2), period_start:day(-9), period_end:day(-3), cutoff_at:at(-3, 23, 59), batch:null, employees:[preview(ana, { hourly:120000, reimbursement:4500, off_cycle:-20000 }), preview(ben, { hourly:96000, adjustment:15000 })], subcontractors:[preview(summit, { piece_rate:640000, reimbursement:12000 }, 180000), preview(dev, { piece_rate:85000 })], accrued_total_cents:948500, projected_additional_cents:180000, forecast_total_cents:1128500 },
    { schedule:weekly, pay_date:day(9), period_start:day(-2), period_end:day(4), cutoff_at:at(4, 23, 59), batch:null, employees:[], subcontractors:[], accrued_total_cents:0, projected_additional_cents:0, forecast_total_cents:0 },
    { schedule:monthly, pay_date:day(15), period_start:day(-15), period_end:day(15), cutoff_at:at(15, 23, 59), batch:monthlyBatch, employees:[], subcontractors:[], accrued_total_cents:355000, projected_additional_cents:0, forecast_total_cents:355000 }
  ] };

  // Earnings on the ledger. The held correction and the back pay are what the attention list names.
  const held = { ...entry('held_1', 'commission', -12000, { description:'Estimator commission: 14 Maple St', state:'projected', remaining_cents:-12000 }), payee:carla, metadata:{ source:'pay_rule', review_required:true, pay_rule:{ rule_id:'estimator_commission_sold' }, correction:{ posted_cents:190000, target_cents:178000 } } };
  const backPay = { ...entry('back_1', 'piece_rate', 8400, { description:'Rate corrected after the run', remaining_cents:8400, applied_cents:0 }), payee:ben, metadata:{ source:'pay_rule', off_cycle_requested:true, back_pay:true, pay_rule:{ rule_id:'committed_labor' } } };
  const hoursWeek = { ...entry('earn_ana', 'hourly', 120000, { description:'37.5 hours', remaining_cents:120000, applied_cents:0, schedule_id:'weekly', eligible_at:at(-3, 23, 59) }), payee:ana, metadata:{ source:'pay_rule', pay_rule:{ rule_id:'hourly_time_clock', unit:day(-9), earned_on:day(-3), params:{ rate_cents:3200, overtime_after_hours:40 } }, details:{ hours:37.5, rate_cents:3200 } } };
  const taken = { ...entry('off_1', 'hourly', -20000, { subgroup:'off_cycle', description:'Paid outside a pay run', schedule_id:'weekly', eligible_at:at(-3, 0), remaining_cents:-20000, applied_cents:0, off_cycle_payment:{ paid_on:day(-3), reference:'Check 1042' } }), payee:ana };
  const ledger = [held, backPay, hoursWeek, taken,
    { ...entry('r1', 'reimbursement', 4500, { description:'Expense reimbursement: dump fee', project_title:'22 Oak Rd', schedule_id:'weekly', remaining_cents:4500, applied_cents:0 }), payee:ana },
    { ...entry('r2', 'reimbursement', 2300, { description:'Expense reimbursement: nails', remaining_cents:2300, applied_cents:0 }), payee:ben }];
  // As payroll/attention.ts says them: a kind's own reader, one line per thing that waits, most pressing first.
  const waits = (row) => ({ reason:'', count:1, amount_cents:null, currency:'', schedule_id:'', pay_date:'', run_id:'', at:at(-2, 12), ...row });
  const named = ({ type, id, name }) => ({ type, id, name });
  const shiftsOf = (payee) => waits({ id:`shifts:${payee.id}`, kind:'shifts', payee:named(payee), title:'Shifts waiting for approval', ref:{ type:'user', id:payee.id }, at:at(-1, 7), from:day(-9), through:day(4), worked_seconds:8.5 * 3600 });
  const attention = [
    waits({ id:'unresolved:ben', kind:'unresolved', payee:named(ben), title:'Hourly from the time clock', reason:'rate_cents is not set for this payee.', ref:{ type:'rule', id:'hourly_time_clock' } }),
    shiftsOf(ana), shiftsOf(ben),
    waits({ id:'held:held_1', kind:'held', payee:named(carla), title:held.description, amount_cents:-12000, currency:'USD', schedule_id:'monthly', before_cents:190000, after_cents:178000, ref:{ type:'ledger_entry', id:'held_1' } }),
    waits({ id:'back_pay:back_1', kind:'back_pay', payee:named(ben), title:backPay.description, amount_cents:8400, currency:'USD', ref:{ type:'ledger_entry', id:'back_1' } }),
    waits({ id:'finalized:lf_c2', kind:'finalized', payee:named(dev), title:'Gutter replacement', reason:'5 Birch Ln', amount_cents:85000, currency:'USD', ref:{ type:'labor_list', id:'l2' } }),
    waits({ id:'reimbursement:r2', kind:'reimbursement', payee:named(ben), title:'Expense reimbursement: nails', amount_cents:2300, currency:'USD', ref:{ type:'ledger_entry', id:'r2' } })
  ];
  const offCycle = [
    { id:'oc_1', payment_id:'p1', payee:ana, kind:'hourly', schedule_id:'weekly', currency:'USD', amount_cents:20000, subtracted_cents:0, waiting_cents:20000, status:'waiting', paid_on:day(-3), reference:'Check 1042', note:'Advance for the truck repair week', recorded_by_name:'Olive Owner', recorded_at:at(-3, 14), runs:[] },
    { id:'oc_2', payment_id:'p2', payee:summit, kind:'piece_rate', schedule_id:'weekly', currency:'USD', amount_cents:150000, subtracted_cents:150000, waiting_cents:0, status:'subtracted', paid_on:day(-16), reference:'ACH 88213', note:'', recorded_by_name:'Olive Owner', recorded_at:at(-16, 10), runs:[{ batch_id:'run_w2', pay_date:day(-12), status:'paid', applied_cents:150000 }] }
  ];

  const shift = (id, who, offset, from, to, status, extra = {}) => ({ id, user_id:who.id, user:{ id:who.id, name:who.name }, project_id:'p1', project:{ id:'p1', title:'22 Oak Rd' }, status:to === null ? 'active' : 'closed', approval_status:status, time_zone:ZONE, clocked_in_at:at(offset, from), clocked_out_at:to === null ? '' : at(offset, to), break_seconds:1800, worked_seconds:to === null ? 0 : (to - from) * 3600 - 1800, revision:2, clock_in_location:{ status:'captured' }, ...extra });
  const timesheets = [
    shift('s1', ana, -1, 7, 16, 'pending'), shift('s2', ben, -1, 7, 15, 'pending', { project:{ id:'p2', title:'5 Birch Ln' }, far_from_job:{ clock_in_meters:1250 } }),
    shift('s3', ana, -2, 7, 17, 'approved'), shift('s4', ben, -2, 8, 16, 'rejected', { manager_note:'Clocked in from home' }),
    shift('s5', ana, 0, 7, null, 'active'), shift('s6', ben, 0, 6, 9, 'approved', { corrected:true }),
    // The week before: one still waits there.
    shift('s0', ben, -5, 7, 15, 'pending')
  ];

  const report = (subject, more = {}) => ({ subject, currency:'USD', totals:{ projected_cents:0, accrued_cents:0, in_payroll_cents:0, owed_cents:0, paid_cents:0, earned_cents:0 }, projects:[], entries:[], payments:[], off_cycle_payments:[], ...more });
  const payment = (run, cents, allocations = []) => ({ id:`pay_${run.id}`, batch_id:run.id, status:'paid', pay_date:run.pay_date, currency:'USD', net_cents:cents, amount_cents:cents, schedule:{ id:'weekly', name:'Weekly hourly' }, payment_reference:'GUSTO-4471', allocations });
  const outside = { id:'oc_1', kind:'hourly', amount_cents:20000, currency:'USD', paid_on:day(-3), reference:'Check 1042', waiting_cents:20000 };
  const earnings = { ana:report(ana, { totals:{ projected_cents:0, accrued_cents:104500, in_payroll_cents:0, owed_cents:104500, paid_cents:248400, earned_cents:352900 },
    entries:[{ ...hoursWeek, basis:{ rule_id:'hourly_time_clock', unit:day(-9), details:{ hours:37.5, rate_cents:3200 } } }, { ...ledger.find((row) => row.id === 'r1') }, taken],
    payments:batches.slice(0, 2).map((run) => payment(run, 124200)), off_cycle_payments:[outside] }),
    ben:report(ben, { totals:{ projected_cents:0, accrued_cents:121700, in_payroll_cents:0, owed_cents:121700, paid_cents:193000, earned_cents:314700 }, entries:[{ ...backPay }], payments:batches.slice(0, 2).map((run) => payment(run, 96500)) }) };
  // What each person is owed in all, as the server says it: the same as their own page.
  dashboard.owed = [[ana, earnings.ana.totals.owed_cents], [ben, earnings.ben.totals.owed_cents], [carla, 355000], [summit, 652000], [dev, 85000]].map(([payee, owed_cents]) => ({ payee, currency:'USD', owed_cents }));
  const projectedMine = { payee:ana, total_cents:96000, earnings:[{ id:'pe1', rule_id:'committed_labor', kind:'piece_rate', project_title:'31 Cedar Way', description:'Committed labor', amount_cents:56000, expected_on:day(6) }, { id:'pe2', rule_id:'committed_labor', kind:'piece_rate', project_title:'8 Spruce St', description:'Committed labor', amount_cents:40000, expected_on:'' }], unresolved:[] };
  const projectedAll = { payees:[{ id:'organization_connection:summit', payee:summit, payee_name:summit.name, total_cents:1240000, count:3, unresolved_count:0, next_expected_on:day(4) }, { id:'organization_user:dev', payee:dev, payee_name:dev.name, total_cents:0, count:0, unresolved_count:1, next_expected_on:'' }, { id:'organization_user:ana', payee:ana, payee_name:ana.name, total_cents:96000, count:2, unresolved_count:0, next_expected_on:day(6) }], total_cents:1336000, truncated:false };

  const rule = (id, name, parameters = {}) => ({ id, name, versions:[{ definition:{ parameters } }] });
  const rules = [rule('hourly_time_clock', 'Hourly from the time clock', { rate_cents:{ label:'Hourly rate' }, overtime_after_hours:{ label:'Hours before overtime' } }), rule('estimator_commission_sold', 'Estimator commission when sold'), rule('committed_labor', 'Committed labor lists')];
  const setup = { effective:[{ rule_id:'hourly_time_clock', params:{ rate_cents:3200, overtime_after_hours:40 }, origin:{ type:'role', id:'installer', name:'Installer' } }], schedule_today:[{ earning_kind:'*', schedule_id:'weekly', schedule_name:'Weekly hourly', origin:{ type:'organization', id:'org', name:'Everyone' } }], entries:[], layers:[] };
  const file = (type, label, formats, extra = {}) => ({ type, label, description:label, purpose:'', scope:'date_range', scope_label:'Date range', formats, ...extra });
  const runFile = { scope:'payroll_run', scope_label:'Payroll run', group:'pay_run_file' };
  const catalog = [file('pay_run_summary', 'Pay run summary', ['csv', 'pdf'], runFile), file('gusto_employees', 'Gusto: employees', ['csv'], runFile), file('gusto_contractors', 'Gusto: contractors', ['csv'], runFile), file('quickbooks_payroll', 'QuickBooks Payroll: employees', ['csv'], runFile), file('quickbooks_bills', 'QuickBooks: contractor bills', ['csv'], runFile),
    file('earnings_ledger', 'All earnings', ['csv', 'pdf']), file('commissions', 'Commission report', ['csv', 'pdf']), file('timesheets', 'Timesheet report', ['csv', 'pdf']), file('reimbursements', 'Reimbursement report', ['csv', 'pdf'])];
  const vocabulary = { operators:[], parameter_types:['number', 'boolean', 'text', 'cents', 'basis_points'], earning_kinds:['hourly', 'salary', 'piece_rate', 'commission', 'reimbursement', 'adjustment'], schedule_earning_kinds:['*', 'hourly', 'salary', 'piece_rate', 'commission', 'reimbursement', 'adjustment', 'clawback'], periods:['day', 'week', 'month', 'quarter', 'year'],
    labels:{ earning_kinds:{ '*':'All earnings', hourly:'Hourly', salary:'Salary', piece_rate:'Piece rate', commission:'Commission', reimbursement:'Reimbursement', adjustment:'Adjustment', clawback:'Clawback' }, parameter_types:{ number:'Number', cents:'Money', basis_points:'Percentage', boolean:'Yes or no', text:'Text' }, periods:{ day:'Day', week:'Week', month:'Month', quarter:'Quarter', year:'Year' } } };
  const directory = { users:[{ id:'owner', name:'Olive Owner' }, { id:'maria', name:'Maria Chen' }, ...[ana, ben, carla, dev].map(({ id, name, worker_type }) => ({ id, name, worker_classification:worker_type }))], connections:[{ id:'summit', name:summit.name }], resource_groups:[], roles:[] };
  const structure = { feature_enabled:true, multiple:true, my_branch_id:'default', my_region_ids:[], branches:[{ id:'default', name:'', status:'active' }, { id:'north', name:'North yard', status:'active' }], regions:[], access:{ see:'all', restricted:false, visible_branch_ids:['default', 'north'] } };
  const saved = [{ id:'art1', report_type:'gusto_employees', created_at:at(-5, 9), metadata:{ report_label:'Gusto: employees', coverage_label:'Weekly hourly', format:'csv' } }];
  const peoplePay = [{ payee:ana, earned:[['2026-12-06', 124200], ['2026-12-13', 124500], ['2026-11-22', 80000]], paid:[['2026-12-04', 124200], ['2026-11-27', 80000]] }, { payee:{ type:'organization_user', id:'gil', name:'Gil Ortega', worker_type:'employee' }, earned:[['2026-11-15', 60000]], paid:[['2026-11-20', 60000]] }];
  return { peoplePay, dashboard, batches, schedules:[weekly, monthly], approvalRequired:true, attention, ledger, offCycle, timesheets, earnings, projectedMine, projectedAll, rules, setup, catalog, vocabulary, directory, structure, saved, bills:[], templates:{ templates:[] }, views:[], hoursPay:{} };
}

const FLAGS = { 'apps.payroll':true, 'payroll.pay_runs':true, 'payroll.self_service_earnings':true, 'crew.time_clock':true };
export const people = {
  // The time clock is Today's App experience option, not a permission (docs/architecture/app-experience.md).
  manager:{ userId:'owner', clock:true, permissions:{ manage_payroll:true, manage_company_settings:true, 'payroll.view_own_projected_earnings':true } },
  crew:{ userId:'ana', clock:true, permissions:{ 'payroll.view_own_projected_earnings':true } },
  approver:{ userId:'owner', clock:false, permissions:{} },
  contractor:{ userId:'dev', clock:false, permissions:{} }
};

/* Runs in the page: the publication layer. window.calls is everything asked of it; window.refuse[action] refuses one. */
function standIn({ who, data, flags, route }){
  window.data = data; window.calls = []; window.reads = []; window.toasts = []; window.refuse = {};
  window.prompt = () => { throw new Error('window.prompt is not used'); };
  window.__APP = { userOrgId:'org', userId:who.userId };
  const handlers = [], copy = (value) => JSON.parse(JSON.stringify(value));
  const move = (patch) => { for (const [key, value] of Object.entries(patch)) if (value === null) delete route[key]; else route[key] = value; };
  window.Portal = {
    currentUser:{ id:who.userId, permissions:who.permissions, appEntitlements:who.clock ? [{ id:'portal.crew_overview', allowed:true, option_values:{ time_clock:true } }] : [] },
    util:{ hasPerm:(key) => who.permissions[key] === true }, ui:{ showToast:(...values) => window.toasts.push(values) },
    capabilities:{ current:() => ({ definitions_by_key:{}, effective_by_key:flags }) },
    navigation:{ read:() => ({ ...route }), registerHandler(id, handler){ handlers.push(handler); return () => handlers.splice(handlers.indexOf(handler), 1); }, navigate(patch){ move(patch); handlers.slice().forEach((handler) => handler.apply({ ...route })); }, replace:move, push:move }
  };
  const manager = who.permissions.manage_payroll === true, me = who.userId;
  const refused = (message = 'You need to be able to manage payroll for this.') => Object.assign(new Error(message), { status:403 });
  const batchOf = (id) => { const found = data.batches.find((run) => run.id === id); if (!found) throw Object.assign(new Error('This pay run was not found.'), { status:404 }); return found; };
  const keep = (row, patch) => Object.assign(row, patch, { revision:row.revision + 1 });
  const attention = () => { const counts = {}; for (const item of data.attention) counts[item.kind] = (counts[item.kind] || 0) + 1; return { total:data.attention.length, counts, items:data.attention, truncated:false, unavailable:[] }; };
  const waiting = () => data.batches.filter((run) => run.approval.status === 'pending' && run.approval.requested_approvers.some((entry) => entry.user_id === me) && !run.approval.decisions.some((entry) => entry.user_id === me));
  const approvals = () => { const runs = waiting().map((run) => ({ ...run, schedule_name:data.schedules.find((entry) => entry.id === run.schedule_id).name, my_decision:'' })); return { count:runs.length, approvals:runs }; };
  const own = (id) => { const [type, ...rest] = String(id).split(':'); return { type, id:rest.join(':') }; };
  const managed = {
    attention, directory:() => data.directory, off_cycle_payments:(ref) => data.offCycle.filter((row) => !ref.args?.payee_id || row.payee.id === ref.args.payee_id),
    pay_rules:() => data.rules, pay_rule_vocabulary:() => data.vocabulary, pay_setup:() => data.setup, pay_units:() => [], pay_plans:() => [], pay_split_rules:() => [], pay_rule_sources:() => [], bills:() => data.bills, export_templates:() => data.templates,
    records:() => data.ledger, projected_earnings:(ref) => (ref.target.id ? (own(ref.target.id).id === 'ana' ? data.projectedMine : { total_cents:0, earnings:[], unresolved:[] }) : data.projectedAll),
    configuration:() => ({ schedules:data.schedules, schedule_choices:[], settings:{ approval_required:data.approvalRequired, revision:1 } }), timesheet_pay:() => ({ people:Object.values(data.hoursPay) }),
    // What was earned and paid between two days (payroll/people-pay.ts): two payments and what they were for, by day.
    people_pay:(ref) => { const { from, through } = ref.args, inside = (at) => at >= from && at <= through, people = data.peoplePay.map((row) => ({ payee:row.payee, currency:'USD', earned_cents:row.earned.filter(([at]) => inside(at)).reduce((all, [, cents]) => all + cents, 0), paid_cents:row.paid.filter(([at]) => inside(at)).reduce((all, [, cents]) => all + cents, 0) })).filter((row) => row.earned_cents || row.paid_cents); return { people, totals:[], count:people.length, from, through }; },
    pay_default:() => ({ subject:{ type:'organization', id:'org' }, entries:[], schedules:[{ id:'c1', earning_kind:'*', schedule_id:'weekly', effective_from:'2026-01-01' }], revision:2 })
  };
  const inDays = (row, from, through) => (!from || row.clocked_in_at.slice(0, 10) >= from) && (!through || row.clocked_in_at.slice(0, 10) <= through);
  // What one does to a pay run, as payroll/service.ts does it: nothing is entered or paid before it is final.
  function act(run, input){
    const final = ['finalized', 'not_required'].includes(run.approval.status) || !data.approvalRequired;
    if (input.action === 'submit_approval') return keep(run, { approval:{ status:'pending', requested_approvers:input.approvers.map(({ user_id }) => ({ user_id, name:data.directory.users.find((entry) => entry.id === user_id)?.name })), decisions:[], submitted_by:{ user_id:me }, submitted_at:new Date().toISOString() } });
    if (input.action === 'approve') return keep(run, { approval:{ ...run.approval, status:'approved', decisions:[...run.approval.decisions, { user_id:me, decision:'approved', decided_at:new Date().toISOString() }] } });
    if (input.action === 'finalize') { if (run.approval.status !== 'approved') throw new Error('This pay run is not approved.'); return keep(run, { approval:{ ...run.approval, status:'finalized', finalized_by:{ user_id:me } } }); }
    if (['run', 'paid'].includes(input.action)) { if (!final) throw new Error('This pay run is not approved.'); run.items.forEach((item) => { if (item.status !== 'paid') Object.assign(item, { status:input.action, ...(input.action === 'paid' ? { paid_at:new Date().toISOString(), payment_reference:input.payment_reference || '' } : {}) }); }); return keep(run, { status:input.action, [`${input.action}_at`]:new Date().toISOString() }); }
    if (input.action === 'reopen') { run.items.forEach((item) => { item.status = 'draft'; }); return keep(run, { status:'draft', approval:{ status:'draft', requested_approvers:[], decisions:[] } }); }
    if (input.action === 'void') return keep(run, { status:'void', voided_at:new Date().toISOString() });
    throw new Error(`Unknown action ${input.action}`);
  }
  const shiftOf = (id, input) => { const row = data.timesheets.find((entry) => entry.id === id); if (input.expected_revision !== row.revision) throw Object.assign(new Error('This shift was changed by someone else.'), { status:409 }); return row; };
  const settled = (id) => { data.attention = data.attention.filter((item) => item.ref.id !== id); };
  const forEveryone = {
    'payroll.timesheets.me':(target, input) => { const rows = data.timesheets.filter((row) => row.user_id === me && inDays(row, input.from, input.through)); return { timesheets:rows, count:rows.length }; },
    'payroll.earnings.me':() => ({ earnings:[data.earnings[me] || { subject:{ type:'organization_user', id:me }, currency:'USD', totals:{}, entries:[], payments:[], off_cycle_payments:[] }], next_payment:{ pay_date:data.dashboard.upcoming[0].pay_date, schedule_name:'Weekly hourly' }, unresolved:[] }),
    'payroll.projectedEarnings.me':() => { if (!who.permissions['payroll.view_own_projected_earnings']) throw refused(); return data.projectedMine; },
    'payroll.batch.decide'(target, input){
      const run = batchOf(target.id), no = input.decision === 'reject';
      if (!waiting().includes(run)) throw refused('This pay run is not waiting for you.');
      const decisions = [...run.approval.decisions, { user_id:me, name:'Olive Owner', decision:no ? 'rejected' : 'approved', decided_at:new Date().toISOString(), note:input.note || '' }];
      const all = run.approval.requested_approvers.every((entry) => decisions.some((row) => row.user_id === entry.user_id && row.decision === 'approved'));
      return keep(run, { approval:{ ...run.approval, decisions, status:no ? 'rejected' : all ? 'approved' : 'pending' } });
    }
  };
  const forManagers = {
    'payroll.dashboard.read':() => data.dashboard,
    'payroll.batches.list':() => data.batches,
    'payroll.batch.read':(target) => batchOf(target.id),
    'payroll.batch.create'(target, input){
      const coming = data.dashboard.upcoming.find((run) => run.schedule.id === input.schedule_id && run.pay_date === input.pay_date);
      const batch = { id:'run_new', schedule_id:input.schedule_id, pay_date:input.pay_date, period_start:coming.period_start, period_end:coming.period_end, status:'draft', currency:'USD', run_type:'regular', approval:{ status:'draft', requested_approvers:[], decisions:[] }, metadata:{}, revision:1, created_at:new Date().toISOString(), run_at:'', paid_at:'',
        items:[...coming.employees, ...coming.subcontractors].map((row) => ({ id:`new_${row.payee.id}`, payee:row.payee, status:'draft', net_cents:row.accrued.net_cents, subgroup_totals:row.accrued.subgroup_totals, metadata:{ paid_through:'payroll' }, entries:[], revision:1 })) };
      data.batches.push(batch); coming.batch = batch;
      return { batch, earnings_refresh:{ unresolved_count:1 } };
    },
    'payroll.batch.action':(target, input) => ({ batch:act(batchOf(target.id), input) }),
    'payroll.batch.item.update'(target, input){ const run = batchOf(target.id); Object.assign(run.items.find((item) => item.id === input.item_id), { status:input.status, payment_reference:input.payment_reference || '', paid_at:new Date().toISOString() }); return { batch:keep(run, { status:run.items.every((item) => item.status === 'paid') ? 'paid' : 'partial' }) }; },
    'payroll.timesheets.list'(target, input){ const rows = data.timesheets.filter((row) => (!input.user_id || row.user_id === input.user_id) && inDays(row, input.from, input.through)); return { timesheets:rows, count:rows.length, summary:{} }; },
    'payroll.timesheet.approve'(target, input){ const row = shiftOf(target.id, input); if (row.clock_out_review?.status === 'open') throw new Error('Settle the end time first.'); return keep(row, { approval_status:'approved' }); },
    'payroll.timesheet.reject':(target, input) => keep(shiftOf(target.id, input), { approval_status:'rejected', manager_note:input.manager_note }),
    'payroll.timesheet.correct'(target, input){ const row = shiftOf(target.id, input), { expected_revision, ...change } = input; return keep(row, { ...change, corrected:true, worked_seconds:(Date.parse(change.clocked_out_at) - Date.parse(change.clocked_in_at)) / 1000 - change.break_seconds }); },
    'payroll.timesheet.clockOutDecide'(target, input){ const row = shiftOf(target.id, input), review = row.clock_out_review; return keep(row, { approval_status:'pending', clocked_out_at:input.decision === 'reject' ? review.recorded_out_at : input.clocked_out_at || review.claimed_out_at, clock_out_review:{ ...review, status:input.decision === 'reject' ? 'rejected' : 'approved', decision_note:input.note || '' } }); },
    'payroll.earnings.read':(target, input) => ({ earnings:[data.earnings[input.payees[0].id] || { subject:input.payees[0], currency:'USD', totals:{}, entries:[], payments:[], off_cycle_payments:[] }], count:1 }),
    'payroll.earnings.refresh':() => ({ posted_count:0, held_count:0, unresolved_count:0 }),
    'payroll.ledger.list':(target, input) => data.ledger.filter((entry) => (!input.kind || entry.kind === input.kind) && (!input.payee_id || entry.payee.id === input.payee_id)),
    'payroll.ledger.read':(target) => data.ledger.find((entry) => entry.id === target.id),
    'payroll.projection.accrue'(target){ settled(target.id); return data.ledger.find((entry) => entry.id === target.id); },
    'payroll.correction.decline'(target){ settled(target.id); return {}; },
    'payroll.offCycle.record'(target, input){ if (input.entry_id) settled(input.entry_id); const row = { ...data.offCycle[0], ...input, id:`oc_${data.offCycle.length + 1}`, waiting_cents:input.amount_cents, status:'waiting' }; data.offCycle.push(row); return row; },
    'payroll.offCycle.remove'(target){ data.offCycle = data.offCycle.filter((row) => row.id !== target.id); return {}; },
    'payroll.exports.catalog':() => data.catalog, 'payroll.artifacts.list':() => data.saved, 'payroll.schedules.list':() => data.schedules,
    'payroll.artifact.generate':(target, input) => ({ id:'art2', download_url:'/v1/payroll/organizations/org/artifacts/art2/download', metadata:{ format:input.format } }),
    'payroll.bills.reconcile'(){ const settled = data.bills.filter((bill) => bill.needs_settlement); data.bills = data.bills.filter((bill) => !bill.needs_settlement); return { settled_count:settled.length, removed_count:0 }; },
    'payroll.exportTemplate.preview'(target, input){
      const { name, columns } = input.definition;
      if (!name) throw new Error('A file needs a name.');
      const sample = ({ source, value }) => source === 'fixed' ? value || '' : source.startsWith('pay.') || source === 'line.amount' ? '1200.00' : source === 'person.name' ? 'Ana Lopez' : source === 'run.pay_date' ? '12/25/2026' : 'E-0042';
      return { headers:columns.map((column) => column.header), rows:[columns.map(sample), columns.map(sample)], row_count:2, person_count:2, warnings:[], file:{ extension:'csv' } };
    },
    'payroll.exportTemplate.save':(target, input) => ({ id:input.id || 'pay_export_new', name:input.definition.name, built_in:false, based_on:input.based_on || '', revision:(input.expected_revision || 0) + 1, formats:['csv'], definition:input.definition }),
    'payroll.settings.save'(target, input){ data.approvalRequired = input.approval_required; return { approval_required:input.approval_required, revision:2 }; }
  };
  window.PlatformAPI = { publication:{
    async read(org, ref){
      window.reads.push(copy(ref));
      if (ref.provider === 'organization-branches') return { status:'ready', value:data.structure };
      if (ref.export === 'my_approvals') return { status:'ready', value:copy(approvals()) };
      if (!manager) return { status:'denied', message:'You need to be able to manage payroll for this.' };
      const read = managed[ref.export];
      return read ? { status:'ready', value:copy(read(ref)) } : { status:'unavailable', message:`No ${ref.export} here.` };
    },
    async invoke(org, action, target, input){
      window.calls.push(copy({ action, target, input }));
      if (window.refuse[action]) throw new Error(window.refuse[action]);
      const run = forEveryone[action] || forManagers[action];
      if (!run) throw new Error(`No ${action} here.`);
      if (!forEveryone[action] && !manager) throw refused();
      return { receipt:{ status:'succeeded' }, value:copy(run(target, input)) };
    }
  } };
}

/** The app as `who` (people) has it. `adjust(data)` changes the fixtures first; `flags` and `route` are added to the usual ones. */
export async function openApp(browser, who, viewport, { adjust = null, flags = {}, route = {}, app = 'portal.payroll' } = {}){
  const context = await browser.newContext({ viewport, timezoneId:ZONE, locale:'en-US' }), page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [], data = fixtures(), person = people[who];
  adjust?.(data);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (/^\[payroll\]/.test(message.text())) errors.push(message.text()); });
  page.on('dialog', (dialog) => { errors.push(`dialog: ${dialog.message()}`); dialog.dismiss(); });
  await page.addInitScript((offset) => { const Real = Date; window.Date = class extends Real { constructor(...parts){ if (parts.length) super(...parts); else super(Real.now() + offset); } static now(){ return Real.now() + offset; } }; }, Date.parse(NOW) - Date.now());
  await page.route('**/*', async (request) => {
    const url = new URL(request.request().url());
    if (url.host !== 'payroll.test') return request.abort();
    if (url.pathname === '/v1/config-library/read/collection_view') return request.fulfill({ json:{ entries:data.views } });
    if (url.pathname.startsWith('/v1/')) return request.fulfill({ contentType:'text/csv', headers:{ 'content-disposition':'attachment; filename="pay.csv"' }, body:'ok' });
    if (!url.pathname.startsWith('/libraries/')) return request.fulfill({ contentType:'text/html', body:'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;font:14px Inter,Arial,sans-serif}main{height:100vh}</style><main></main>' });
    return request.fulfill({ contentType:url.pathname.endsWith('.css') ? 'text/css' : 'application/javascript; charset=utf-8', body:await readFile(new URL(url.pathname.slice('/libraries/'.length), libraries)) });
  });
  await page.goto('https://payroll.test/');
  await page.evaluate(standIn, { who:person, data, flags:{ ...FLAGS, ...flags }, route:{ tab:app.split('.')[1], ...route } });
  for (const script of ['app-runtime/firstmate-embeddable-apps.js', 'app-runtime/app-chrome.js', 'app-runtime/app-slots.js', 'apps/people/people-kit.js', 'platform-ui/platform-ui.js', 'payroll-api/payroll-api.js', 'apps/payroll/core.js', 'apps/settings/payroll.js', 'apps/payroll/my-pay.js', 'apps/payroll/app.js']) await page.addScriptTag({ url:`https://payroll.test/libraries/${script}` });
  await page.evaluate(async ({ permissions, app }) => { window.handle = await window.FirstMateEmbeddableApps.mount(document.querySelector('main'), app, { surface:'portal_tab', orgId:'org', permissions }); }, { permissions:person.permissions, app });
  return { page, errors, close:() => context.close() };
}

export const SIZES = [['desktop', { width:1440, height:900 }], ['phone', { width:390, height:844 }]];
/** One browser for a test, closed whatever happens. */
export async function withBrowser(work){
  await mkdir(shots, { recursive:true });
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  try { await work(browser); } finally { await browser.close(); }
}
export const tabs = (page) => page.locator('[data-app-header] .app-tabs button').allTextContents();
export const currentTab = (page) => page.locator('[data-app-header] [aria-current="page"]').innerText();
export const show = (page, view) => page.locator(`[data-app-header] [data-payroll-view="${view}"]`).click();
/** The side panel that is open, once it has come in. */
export const panel = (page, name) => page.getByRole('dialog', { name, exact:true }).and(page.locator('aside'));
export const closePanel = async (page) => { const open = page.locator('aside[role="dialog"]:not([inert])'); await open.locator('[data-sp-close]').click(); await page.locator('aside[role="dialog"]').waitFor({ state:'detached' }); };
export const choose = (page, name) => page.getByRole('menu').getByRole('menuitem', { name }).click();
/** The write the page made that `match` picks, once it has been made. */
export async function called(page, action, input = {}, id = ''){
  await page.waitForFunction(({ action, input, id }) => calls.some((call) => call.action === action && (!id || call.target.id === id) && Object.entries(input).every(([key, value]) => JSON.stringify(call.input[key]) === JSON.stringify(value))), { action, input, id })
    .catch(async () => assert.fail(`${action} ${id} ${JSON.stringify(input)} was not called; ${JSON.stringify(await page.evaluate((action) => calls.filter((call) => call.action === action), action))}`));
}
export const callsOf = (page, action) => page.evaluate((action) => calls.filter((call) => call.action === action), action);
export const submit = (page, name) => page.locator('form.pp-form').getByRole('button', { name, exact:true }).click();
/** A picture for people, and nothing scrolls sideways or was drawn without its screen. */
export async function shoot(page, name){
  await page.waitForTimeout(320); // panels and menus move in
  await page.screenshot({ path:new URL(`${name}.png`, shots).pathname.replace(/^\/(\w:)/, '$1') });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} scrolls sideways`);
}
