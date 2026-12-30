/**
 * Everyone's pay in one answer (Payroll settings, "Who's paid"; the assistant's "who is on what"): what each person,
 * group and outside company is paid by today, when, and what is still missing before they can be paid
 * (docs/architecture/payroll-app.md, "Settings"). Reads only, and works nothing out itself: the rules in effect are
 * `effectiveRuleSlots`, the schedule is `scheduleChoiceOn`, and the money is what was already posted to the ledger.
 */
import { readAssignee, type Assignee } from "../labor/assignees.js";
import { earnedByRule } from "./people-pay.js";
import { everyPayee, listUnresolvedPay, severalAtOnce } from "./pay-refresh.js";
import {
  distributionOn, effectiveRuleSlots, listPayDefaults, listPayPlans, listPayRules, PAY_SCHEDULE_EARNING_KINDS, payDefaultSubjectsFor, payeeKey, payLayersFor, resolvedParams, scheduleChoiceOn, versionOn,
  type PayDefaultSubject, type PayLayer, type PayPlan, type PayRule, type RuleSlot
} from "./pay-rules.js";
import { payrollPayDates } from "./schedule.js";
import { listPayrollSchedules } from "./storage.js";

/** The days `earned_cents` covers, ending today. */
export const PAY_OVERVIEW_DAYS = 30;

export type PayOverviewLine = {
  rule_id: string; name: string; kind: string; params: RuleSlot["params"];
  /** What the rule asks for that nobody has set: it cannot be worked out until someone does. */
  missing: string[];
  /** The figures are this person's own, or they alone are paid by it; false when it is what their role or type is usually paid. */
  own: boolean;
};
export type PayOverviewGap = { kind: "amount" | "schedule" | "unresolved"; rule_id?: string; what?: string; count?: number; reason?: string };
type Named = PayDefaultSubject & { name: string };
export type PayOverviewPayee = {
  payee: Assignee & { name: string }; group: Named | null; pay: PayOverviewLine[]; plan_ids: string[];
  schedule: { id: string; name: string } | null; other_schedules: { earning_kind: string; id: string; name: string }[];
  shared: string; earned_cents: number; gaps: PayOverviewGap[];
};

const day = (at: number) => new Date(at).toISOString().slice(0, 10);
const inSpan = (entry: { effective_from: string; effective_through?: string }, on: string) => entry.effective_from <= on && (!entry.effective_through || on <= entry.effective_through);

/** The rules one or more layers bring, as lines: the amounts in effect and what is not set. */
function linesOf(layers: PayLayer[], plans: Map<string, PayPlan>, rules: Map<string, PayRule>, on: string): PayOverviewLine[] {
  const usual = effectiveRuleSlots(layers.filter((layer) => layer.source), plans, on);
  return [...effectiveRuleSlots(layers, plans, on).values()].flatMap((slot) => {
    const rule = rules.get(slot.definition_rule_id), definition = rule ? versionOn(rule.versions, on)?.definition : null;
    if (!rule || !definition) return [];
    const params = resolvedParams(definition, slot.params);
    // The figure a rule turns on is its first amount or share; the rest (an overtime cap) may be left empty.
    const main = Object.entries(definition.parameters).find(([, declared]) => declared.type === "cents" || declared.type === "basis_points");
    const before = usual.get(slot.rule_id);
    return [{
      rule_id: slot.rule_id, name: rule.name, kind: definition.kind, params,
      missing: main && params[main[0]] === undefined ? [main[1].label || main[0]] : [],
      own: !before || JSON.stringify([before.definition_rule_id, resolvedParams(definition, before.params)]) !== JSON.stringify([slot.definition_rule_id, params])
    }];
  });
}

export async function payOverview(orgId: string, options: { subjectName: (subject: PayDefaultSubject) => string; visible?: (payee: Assignee) => boolean; asOf?: string }) {
  const now = Date.parse(options.asOf || new Date().toISOString()), on = day(now), from = day(now - (PAY_OVERVIEW_DAYS - 1) * 86_400_000);
  const [ruleList, planList, defaults, scheduleList, unresolved, earned, everyone] = await Promise.all([
    listPayRules(orgId), listPayPlans(orgId), listPayDefaults(orgId), listPayrollSchedules(orgId, true), listUnresolvedPay(orgId), earnedByRule(orgId, { from, through: on }), everyPayee(orgId)
  ]);
  const rules = new Map(ruleList.map((rule) => [rule.id, rule])), plans = new Map(planList.map((plan) => [plan.id, plan])), schedules = new Map(scheduleList.map((schedule) => [schedule.id, schedule]));
  const named = (subject: PayDefaultSubject): Named => ({ ...subject, name: options.subjectName(subject) });
  const scheduleOf = (layers: PayLayer[], kind: string) => { const found = schedules.get(scheduleChoiceOn(layers, on, kind)?.choice.schedule_id || ""); return found ? { id: found.id, name: found.name } : null; };
  const sharedOf = (layers: PayLayer[]) => { const found = distributionOn(layers, on); return !found || found.mode === "as_one" ? "as_one" : found.method === "rule" ? `rule:${found.split_rule_id}` : String(found.method || "equal"); };
  const shown = options.visible ? everyone.filter(options.visible) : everyone;
  const people = (await severalAtOnce(shown, 8, async (payee): Promise<PayOverviewPayee | null> => {
    const [found, subjects, layers] = await Promise.all([readAssignee(orgId, payee), payDefaultSubjectsFor(orgId, payee), payLayersFor(orgId, payee)]);
    if (!found) return null;
    const key = payeeKey(payee), pay = linesOf(layers, plans, rules, on);
    // Where they are listed: the most specific default that brings them pay, else what they are (their role or type).
    const typed = (subject: PayDefaultSubject) => ["role", "group_type", "company_type"].includes(subject.type);
    const paying = [...layers].reverse().find((layer) => layer.source && (!layer.covered_through || on <= layer.covered_through) && layer.entries.some((entry) => inSpan(entry, on)))?.source;
    const group = paying && typed(paying) ? paying : subjects.filter(typed).at(-1) || paying || null;
    const schedule = scheduleOf(layers, "*"), kinds = new Set(pay.map((line) => line.kind));
    const other_schedules = PAY_SCHEDULE_EARNING_KINDS.filter((kind) => kind !== "*" && kinds.has(kind as string)).flatMap((kind) => { const at = scheduleOf(layers, kind); return at && at.id !== schedule?.id ? [{ earning_kind: kind as string, ...at }] : []; });
    const mine = unresolved.filter((entry) => payeeKey(entry.payee) === key);
    const gaps: PayOverviewGap[] = [
      ...pay.filter((line) => line.missing.length).map((line) => ({ kind: "amount" as const, rule_id: line.rule_id, what: line.missing[0]! })),
      ...(pay.some((line) => !schedule && !other_schedules.some((entry) => entry.earning_kind === line.kind)) ? [{ kind: "schedule" as const }] : []),
      ...(mine.length ? [{ kind: "unresolved" as const, count: mine.length, reason: mine[0]!.reason, rule_id: mine[0]!.rule_id }] : [])
    ];
    const plan_ids = [...new Set(layers.filter((layer) => !layer.covered_through || on <= layer.covered_through).flatMap((layer) => layer.entries.filter((entry) => entry.kind === "plan" && inSpan(entry, on)).map((entry) => (entry as { plan_id: string }).plan_id)))];
    return {
      payee: { ...payee, name: found.name }, group: group ? named(group) : null, pay, plan_ids, schedule, other_schedules, shared: payee.type === "resource_group" ? sharedOf(layers) : "",
      // What a group earned is its own even when it was divided among its members, whose totals carry their shares.
      earned_cents: earned.filter((entry) => entry.payee === key || (payee.type === "resource_group" && entry.earned_by === key)).reduce((sum, entry) => sum + entry.earned_cents, 0), gaps
    };
  })).filter((row): row is PayOverviewPayee => !!row).sort((a, b) => a.payee.name.localeCompare(b.payee.name) || a.payee.id.localeCompare(b.payee.id));
  // What a role or type is usually paid, whether or not anyone has it yet.
  const usual = defaults.filter((entry) => entry.entries.some((item) => inSpan(item, on)) || entry.schedules?.some((item) => inSpan(item, on)) || entry.distribution?.length).map((entry) => {
    const layers: PayLayer[] = [{ source: entry.subject, entries: entry.entries, distribution: entry.distribution, schedules: entry.schedules }];
    return {
      subject: named(entry.subject), pay: linesOf(layers, plans, rules, on).map(({ own: _own, ...line }) => line), schedule: scheduleOf(layers, "*"),
      other_schedules: (entry.schedules || []).filter((choice) => choice.earning_kind !== "*" && inSpan(choice, on)).flatMap((choice) => { const found = schedules.get(choice.schedule_id); return found ? [{ earning_kind: choice.earning_kind, id: found.id, name: found.name }] : []; }),
      shared: entry.distribution?.length ? sharedOf(layers) : ""
    };
  });
  const paid = people.filter((row) => row.pay.length);
  const horizon = day(now + 400 * 86_400_000), key = (row: PayOverviewPayee) => payeeKey(row.payee);
  const visibleKeys = new Set(people.map(key));
  return {
    as_of: on, earned_from: from, currency: scheduleList.find((schedule) => schedule.status !== "archived")?.currency || "USD",
    people, defaults: usual,
    /** The people paid here, under the role or type they are listed by, with what each came to in the last 30 days. */
    groups: [...new Map(paid.map((row) => [row.group ? `${row.group.type}:${row.group.id}` : "", row.group])).entries()].map(([id, subject]) => {
      const members = paid.filter((row) => (row.group ? `${row.group.type}:${row.group.id}` : "") === id);
      return { id, subject, payees: members.map(key), earned_cents: members.reduce((sum, row) => sum + row.earned_cents, 0) };
    }).sort((a, b) => b.payees.length - a.payees.length || (a.subject?.name || "").localeCompare(b.subject?.name || "")),
    /** Who each plan pays today, and what its rules earned them in the last 30 days (a group's pay counts for the group it was earned by). */
    plans: planList.filter((plan) => plan.status !== "archived").map((plan) => {
      const on_it = new Set(people.filter((row) => row.plan_ids.includes(plan.id)).map(key)), of = new Set((versionOn(plan.versions, on)?.rules || []).map((ref) => ref.rule_id));
      return { id: plan.id, name: plan.name, payees: [...on_it], earned_cents: earned.filter((entry) => of.has(entry.rule_id) && on_it.has(entry.earned_by) && visibleKeys.has(entry.payee)).reduce((sum, entry) => sum + entry.earned_cents, 0) };
    }),
    schedules: scheduleList.filter((schedule) => schedule.status !== "archived").map((schedule) => ({
      id: schedule.id, name: schedule.name, next_pay_date: payrollPayDates(schedule, on, horizon)[0] || "",
      payees: paid.filter((row) => row.schedule?.id === schedule.id || row.other_schedules.some((entry) => entry.id === schedule.id)).map(key)
    })),
    counts: { people: people.length, paid: paid.length, not_paid: people.length - paid.length, with_gaps: people.filter((row) => row.gaps.length).length }
  };
}
