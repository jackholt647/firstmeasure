import { listPayPlans, listPayRules, listPaySplitRules, savePayPlan, savePayRule, savePaySplitRule } from "./pay-rules.js";

const mine = { field: "assignee_key", operator: "equals", value: "$payee.key" };
/** Projects whose assignment field for a role names the payee, and that were not canceled. The standard scopes fill these fields from the sales appointment; a canvassed door fills `assignments.canvasser` when it becomes a lead. */
const role = (key: string) => ({ rules: [{ field: `assignee_keys.assignments.${key}`, operator: "contains", value: "$payee.key" }, { field: "canceled_at", operator: "is_missing" }] });
const share = (label: string) => `const amount = Math.round(unit.record.contract_cents * params.rate_bps / 10000);
return { amount_cents: amount, description: ${JSON.stringify(label)} + " " + (unit.record.title || "project"), details: { contract_cents: unit.record.contract_cents, rate_bps: params.rate_bps } };`;

/**
 * A starting library: the common ways of being paid, written as pay rules,
 * plans that group them, and (further down) ways of dividing a group's pay. Rates are parameters, so nobody is
 * paid until a plan or a payee's setup supplies one. Matched by id; a rule or
 * plan that already exists is left as the organization has it.
 */
export const SAMPLE_PAY_RULES = [
  { id: "hourly_time_clock", name: "Hourly from the time clock", description: "Approved time clock hours each week, with overtime over a weekly threshold.", definition: {
    grain: "period" as const, period: "week" as const, kind: "hourly" as const,
    inputs: { shifts: { source: { provider: "payroll", export: "time_shifts" }, date: "clocked_out_at", where: { rules: [mine, { field: "approval_status", operator: "equals", value: "approved" }] } } },
    parameters: { rate_cents: { label: "Hourly rate", type: "cents" as const }, overtime_after_hours: { label: "Weekly hours before overtime", type: "number" as const, default: 40 }, overtime_multiplier: { label: "Overtime multiplier", type: "number" as const, default: 1.5 } },
    code: `if (!(params.rate_cents > 0)) throw new Error("Set this payee's hourly rate.");
const hours = unit.rows.shifts.reduce((sum, shift) => sum + shift.worked_seconds, 0) / 3600;
const regular = Math.min(hours, params.overtime_after_hours), overtime = hours - regular;
const lines = [{ key: "regular", amount_cents: Math.round(regular * params.rate_cents), description: regular.toFixed(2) + " hours", details: { hours: regular, rate_cents: params.rate_cents } }];
if (overtime > 0) lines.push({ key: "overtime", amount_cents: Math.round(overtime * params.rate_cents * params.overtime_multiplier), description: overtime.toFixed(2) + " overtime hours", details: { hours: overtime, multiplier: params.overtime_multiplier } });
return lines;`
  } },
  { id: "committed_labor", name: "Committed labor lists", description: "The total of each labor list committed to this payee, earned when its work is confirmed as done and finalized to be paid.", definition: {
    // Only finalized work has a finalized_at, and a finalized commitment can be neither released nor superseded.
    grain: "record" as const, kind: "piece_rate" as const, earned_at: "finalized_at", project: "project_id",
    inputs: { commitments: { primary: true, source: { provider: "payroll", export: "labor_commitments" }, where: { rules: [mine] } } },
    parameters: {},
    code: `if (unit.record.unpriced_lines > 0) throw new Error("This commitment has " + unit.record.unpriced_lines + " line(s) with no rate.");
return { amount_cents: unit.record.total_cents, description: "Committed labor" };`
  } },
  { id: "inside_sales_booking", name: "Booking fee for the inside salesperson", description: "A fixed amount for every sold project whose Inside salesperson field names this payee. Copy it and change the field to pay a different role.", definition: {
    grain: "record" as const, kind: "commission" as const, earned_at: "sold_at", project: "id",
    inputs: { projects: { primary: true, source: { provider: "payroll", export: "project_records", args: { facts: true } }, where: role("inside_salesperson") } },
    parameters: { amount_cents: { label: "Amount per project", type: "cents" as const, default: 10000 } },
    code: `return { amount_cents: Math.round(params.amount_cents), description: "Booked " + (unit.record.title || "project") };`
  } },
  { id: "estimator_commission_sold", name: "Estimator commission when sold", description: "A share of the contract for every project whose Estimator field names this payee, earned when the project is sold.", definition: {
    grain: "record" as const, kind: "commission" as const, earned_at: "sold_at", project: "id",
    inputs: { projects: { primary: true, source: { provider: "payroll", export: "project_records", args: { facts: true } }, where: role("estimator") } },
    parameters: { rate_bps: { label: "Share of contract", type: "basis_points" as const, default: 500 } },
    code: share("Sold")
  } },
  { id: "estimator_commission_completed", name: "Estimator commission when completed", description: "A share of the contract for every project whose Estimator field names this payee, earned when the project is completed.", definition: {
    grain: "record" as const, kind: "commission" as const, earned_at: "completed_at", project: "id",
    inputs: { projects: { primary: true, source: { provider: "payroll", export: "project_records", args: { facts: true } }, where: role("estimator") } },
    parameters: { rate_bps: { label: "Share of contract", type: "basis_points" as const, default: 500 } },
    code: share("Completed")
  } },
  { id: "canvasser_appointment_sat", name: "Canvasser: appointment set at the door and sat", description: "A fixed amount for every appointment this payee set at a door that then took place (its time passed and it was not canceled), earned the day it was held. Reads the canvassing knocks.", definition: {
    grain: "record" as const, kind: "commission" as const, earned_at: "appointment_sat_at", project: "project_id",
    inputs: { knocks: { primary: true, source: { provider: "canvassing", export: "knocks" }, where: { rules: [mine, { field: "appointment", operator: "equals", value: true }, { field: "event_id", operator: "is_present" }] } } },
    parameters: { amount_cents: { label: "Amount per appointment held", type: "cents" as const, default: 5000 } },
    code: `return { amount_cents: Math.round(params.amount_cents), description: "Appointment set at the door, held " + (unit.record.appointment_at || "").slice(0, 10) };`
  } },
  { id: "canvasser_commission_sold", name: "Canvasser: share of the sale", description: "A share of the contract for every project whose Canvasser field names this payee (the door they made a lead), earned when the project is sold.", definition: {
    grain: "record" as const, kind: "commission" as const, earned_at: "sold_at", project: "id",
    inputs: { projects: { primary: true, source: { provider: "payroll", export: "project_records", args: { facts: true } }, where: role("canvasser") } },
    parameters: { rate_bps: { label: "Share of contract", type: "basis_points" as const, default: 200 } },
    code: share("Canvassed and sold")
  } },
  { id: "canvasser_weekly_knocks_bonus", name: "Canvasser: weekly knocking bonus", description: "A bonus for each week this payee knocked at least a threshold of doors, or held that many conversations at the door when conversations only is on. Reads the canvassing knocks.", definition: {
    grain: "period" as const, period: "week" as const, kind: "commission" as const,
    inputs: { knocks: { source: { provider: "canvassing", export: "knocks" }, date: "at", where: { rules: [mine] } } },
    parameters: {
      threshold: { label: "Knocks in the week to earn it", type: "number" as const, default: 300 },
      conversations_only: { label: "Count conversations only", type: "boolean" as const, default: false },
      bonus_cents: { label: "Bonus", type: "cents" as const, default: 10000 }
    },
    code: `const counted = params.conversations_only ? unit.rows.knocks.filter((knock) => knock.contact) : unit.rows.knocks;
if (counted.length < params.threshold) return null;
return { amount_cents: Math.round(params.bonus_cents), description: counted.length + (params.conversations_only ? " conversations" : " knocks") + " in the week", details: { counted: counted.length, threshold: params.threshold } };`
  } },
  { id: "salary", name: "Salary", description: "An annual amount earned a day at a time. It reads no data; when it is paid follows the payee's pay schedule.", definition: {
    grain: "period" as const, period: "day" as const, always: true, kind: "salary" as const, inputs: {},
    parameters: { annual_cents: { label: "Annual salary", type: "cents" as const }, weekdays_only: { label: "Earn on weekdays only", type: "boolean" as const, default: false } },
    code: `if (!(params.annual_cents > 0)) throw new Error("Set this payee's annual salary.");
const weekend = unit.period.weekday === 0 || unit.period.weekday === 6;
if (params.weekdays_only && weekend) return null;
// Every day of the year earns an equal share; with weekdays only, 260 working days share it.
const days = params.weekdays_only ? 260 : unit.period.days_in_year;
return { amount_cents: Math.round(params.annual_cents / days), description: "Salary for " + unit.period.from };`
  } }
];
export const SAMPLE_PAY_PLANS = [
  { id: "hourly_staff", name: "Hourly staff", description: "Paid for approved time clock hours.", rules: [{ rule_id: "hourly_time_clock" }] },
  { id: "labor_by_commitment", name: "Paid by committed labor", description: "Paid the total of the labor lists committed to them.", rules: [{ rule_id: "committed_labor" }] },
  { id: "estimator", name: "Estimator", description: "A share of each contract, half when sold and half when completed.", rules: [{ rule_id: "estimator_commission_sold" }, { rule_id: "estimator_commission_completed" }] },
  { id: "inside_sales", name: "Inside sales", description: "A booking fee for each sold project they booked.", rules: [{ rule_id: "inside_sales_booking" }] },
  { id: "canvasser", name: "Canvasser", description: "Paid for appointments set at the door that were held, a share of each sale they brought in, and a weekly knocking bonus.", rules: [{ rule_id: "canvasser_appointment_sat" }, { rule_id: "canvasser_commission_sold" }, { rule_id: "canvasser_weekly_knocks_bonus" }] },
  { id: "salaried", name: "Salaried", description: "An annual salary earned by the day.", rules: [{ rule_id: "salary" }] }
];

/** Approved time clock shifts of the group's members on the earning's project. Which shifts are read is all here; `window` says which of them belong to one earning. */
const shiftsOnTheJob = {
  source: { provider: "payroll", export: "time_shifts" }, member: "assignee_key", match: { project_id: "$earning.project_id" },
  where: { rules: [{ field: "assignee_key", operator: "in", value: "$members.keys" }, { field: "approval_status", operator: "equals", value: "approved" }] }
};
/** Who the schedule roster had on the earning's project (`work_roster`), for the group's members. */
const rosterOnTheJob = {
  source: { provider: "payroll", export: "work_roster" }, member: "assignee_key", match: { project_id: "$earning.project_id" },
  where: { rules: [{ field: "assignee_key", operator: "in", value: "$members.keys" }] }
};
/**
 * Ways of dividing a group's earning among its members, written as split
 * rules. A group's pay names one under `distribution`. The two that go by who
 * was on the job read the schedule roster (who was actually on the work, after
 * removals and time off) and the time clock (who clocked in, and for how long).
 * They divide earnings that carry a project (a rule that pays by record and
 * names its `project` field); an earning with no project has nothing to go by
 * and stays unresolved rather than being shared out by guesswork.
 */
export const SAMPLE_PAY_SPLIT_RULES = [
  { id: "present_on_the_job", name: "Present on the job", description: "Members who were on the earning's project on the day it was earned share it equally: on its schedule that day, or with an approved shift on it. Anyone who was not there gets nothing for that job.", definition: {
    inputs: {
      roster: { ...rosterOnTheJob, window: { start: "from", end: "until" } },
      shifts: { ...shiftsOnTheJob, window: { start: "clocked_in_at", end: "clocked_out_at" } }
    },
    parameters: { minimum_minutes: { label: "Minutes on the job that day to count as present", default: 1 } },
    code: `const shares = {};
const enough = params.minimum_minutes * 60;
for (const member of members) {
  // seconds is the exact part of each row that fell inside the earned day.
  const scheduled = rows.roster.filter((row) => row.member === member.key).reduce((sum, row) => sum + row.seconds, 0);
  const clocked = rows.shifts.filter((shift) => shift.member === member.key).reduce((sum, shift) => sum + shift.seconds, 0);
  const present = (scheduled > 0 && scheduled >= enough) || (clocked > 0 && clocked >= enough);
  shares[member.key] = { weight: present ? 1 : 0, details: { seconds_scheduled: scheduled, seconds_clocked: clocked },
    reason: clocked >= enough && clocked > 0 ? "Clocked on the job for " + (clocked / 3600).toFixed(2) + " hours that day"
      : scheduled >= enough && scheduled > 0 ? "On the job's schedule for " + (scheduled / 3600).toFixed(2) + " hours that day"
      : scheduled > 0 || clocked > 0 ? "On the job for less than " + params.minimum_minutes + " minutes that day" : "Not on this job's schedule and no approved shift on it that day" };
}
return shares;`
  } },
  { id: "by_hours_on_the_job", name: "By hours on the job", description: "Members share an earning in proportion to their approved hours on its project, counting every shift that started before the end of the day it was earned. When nobody clocked hours on it, the hours the schedule roster had each of them on it count instead.", definition: {
    inputs: {
      shifts: { ...shiftsOnTheJob, window: { start: "clocked_in_at", end: "clocked_out_at", any_time_before: true } },
      roster: { ...rosterOnTheJob, window: { start: "from", end: "until", any_time_before: true } }
    },
    parameters: {},
    code: `const shares = {};
const clocked = (member) => rows.shifts.filter((shift) => shift.member === member.key).reduce((sum, shift) => sum + (shift.row.worked_seconds || 0), 0);
const scheduled = (member) => rows.roster.filter((row) => row.member === member.key).reduce((sum, row) => sum + row.seconds, 0);
// Hours worked, net of breaks, as the time clock recorded them; the schedule only when nobody clocked any.
const byClock = members.some((member) => clocked(member) > 0);
for (const member of members) {
  const seconds = byClock ? clocked(member) : scheduled(member);
  shares[member.key] = { weight: seconds, details: byClock ? { worked_seconds: seconds } : { scheduled_seconds: seconds },
    reason: seconds > 0 ? (seconds / 3600).toFixed(2) + (byClock ? " approved hours on this job" : " scheduled hours on this job (nobody clocked any)") : byClock ? "No approved hours on this job" : "Not on this job's schedule" };
}
return shares;`
  } },
  { id: "whole_team", name: "Whole team regardless", description: "Every member shares equally whether or not they were there, as a sales team shares a commission.", definition: {
    inputs: {}, parameters: {},
    code: `const shares = {};
for (const member of members) shares[member.key] = { weight: 1, reason: "Member of the team" };
return shares;`
  } }
];

export async function seedSamplePayRules(orgId: string, actor: { userId: string }) {
  const rules = new Set((await listPayRules(orgId)).map((rule) => rule.id));
  const plans = new Set((await listPayPlans(orgId)).map((plan) => plan.id));
  // Effective from the start of the year so work already done in a new organization is covered once someone is put on a plan.
  const effective_from = `${new Date().getUTCFullYear()}-01-01`;
  for (const rule of SAMPLE_PAY_RULES) if (!rules.has(rule.id)) await savePayRule(orgId, { ...rule, effective_from }, actor);
  for (const plan of SAMPLE_PAY_PLANS) if (!plans.has(plan.id)) await savePayPlan(orgId, { ...plan, effective_from }, actor);
  const splits = new Set((await listPaySplitRules(orgId)).map((rule) => rule.id));
  for (const rule of SAMPLE_PAY_SPLIT_RULES) if (!splits.has(rule.id)) await savePaySplitRule(orgId, { ...rule, effective_from }, actor);
}
