/**
 * What payroll has waiting on a person, as one list (docs/architecture/payroll-app.md): the Payroll header's count, the
 * flags beside people in a pay run and the assistant all read this. It works nothing out about pay. Each kind is what an
 * existing reader already says, under the same payee scope, in one shape:
 *
 *   unresolved     a pay rule could not work something out (pay_unresolved), once per person, rule and reason
 *   held           a correction to accept or decline (pay_review `held`)
 *   back_pay       a correction asked to be paid outside a pay run and not paid yet (pay_review `off_cycle`)
 *   shifts         a person's shifts waiting for approval last week and this week, as Timesheets counts them
 *   end_time       a shift whose end time nobody has settled (forgot to clock out), in the same two weeks
 *   finalized      a work order finalized to be paid that has earned nothing (finalized_work `not_earned`)
 *   reimbursement  an approved reimbursement on no pay schedule, so no pay run pays it
 *   no_schedule    a person's other earnings on no pay schedule
 *   bill           a bill paid in payables that its pay run does not show as paid (bills `needs_settlement`)
 *
 * A kind that could not be read is named in `unavailable` and has no count: not known is never shown as none.
 */
import { listOrganizationConnections } from "../connections/storage.js";
import { listDocuments } from "../platform/storage.js";
import { listAssignmentGroups } from "../workforce/storage.js";
import { finalizedWorkToPay } from "./finalized-work.js";
import { listPayReview, listUnresolvedPay } from "./pay-refresh.js";
import { listPayRules, PAY_VOCABULARY_LABELS } from "./pay-rules.js";
import { listPayrollBills } from "./payables.js";
import type { PayeeScope } from "./payee-scope.js";
import { asObject, cleanText, listAllPayrollLedgerEntries, type JsonObject } from "./storage.js";
import { waitingShifts, waitingWeeks } from "./timesheets.js";

/** Worst first: what stops someone being paid, then what changes what they are paid, then what is only untidy. */
export const ATTENTION_KINDS = ["unresolved", "end_time", "shifts", "held", "back_pay", "finalized", "reimbursement", "no_schedule", "bill"] as const;
export type AttentionKind = typeof ATTENTION_KINDS[number];
/** At most this many of each kind are listed. `counts` and `total` always count all of them. */
export const ATTENTION_ITEMS_PER_KIND = 200;

type Payee = { type: string; id: string; name: string };
export type AttentionItem = {
  id: string; kind: AttentionKind; payee: Payee | null;
  title: string; reason: string;
  /** How many shifts, earnings or records this one line stands for. */
  count: number;
  /** Minor units of `currency`. Null where there is no amount, or none is known: never zero for not known. */
  amount_cents: number | null; currency: string;
  schedule_id: string; pay_date: string; run_id: string;
  ref: { type: "rule" | "ledger_entry" | "user" | "payee" | "timesheet" | "labor_list" | "bill"; id: string };
  at: string;
  /** Only the kinds that have them: held (before, after), shifts (from, through, worked_seconds), end_time (the shift's times and revision). */
  before_cents?: number; after_cents?: number; from?: string; through?: string; worked_seconds?: number;
  clocked_in_at?: string; recorded_out_at?: string; claimed_out_at?: string; time_zone?: string; revision?: number; project_id?: string;
};
export type AttentionOptions = { from?: string; through?: string; kind?: string; payee_type?: string; payee_id?: string };

const KIND_LABELS: Record<string, string> = PAY_VOCABULARY_LABELS.earning_kinds;
const keyOf = (payee: { type?: unknown; id?: unknown }) => `${cleanText(payee.type)}:${cleanText(payee.id)}`;
const payeeOf = (value: unknown): Payee => { const payee = asObject(value); return { type: cleanText(payee.type), id: cleanText(payee.id), name: cleanText(payee.name) }; };

type Row = Omit<AttentionItem, "currency" | "schedule_id" | "pay_date" | "run_id" | "reason" | "count" | "amount_cents"> & Partial<AttentionItem>;
const item = (row: Row): AttentionItem => ({ reason: "", count: 1, amount_cents: null, currency: "", schedule_id: "", pay_date: "", run_id: "", ...row });
const entryItem = (kind: AttentionKind, entry: JsonObject, more: Partial<AttentionItem> = {}) => item({
  id: `${kind}:${cleanText(entry.id)}`, kind, payee: payeeOf(entry.payee), title: cleanText(entry.description) || KIND_LABELS[cleanText(entry.kind)] || cleanText(entry.kind),
  amount_cents: Number(entry.remaining_cents || 0), currency: cleanText(entry.currency || "USD"), schedule_id: cleanText(entry.schedule_id),
  ref: { type: "ledger_entry", id: cleanText(entry.id) }, at: cleanText(entry.eligible_at), ...more
});

async function unresolvedItems(orgId: string, ruleNames: () => Promise<Map<string, string>>) {
  const groups = new Map<string, AttentionItem>();
  for (const row of await listUnresolvedPay(orgId)) {
    const id = `unresolved:${keyOf(row.payee)}:${row.rule_id}:${row.reason}`;
    const known = groups.get(id);
    if (known) { known.count += 1; if (row.earned_at > known.at) known.at = row.earned_at; continue; }
    groups.set(id, item({ id, kind: "unresolved", payee: { ...payeeOf(row.payee), name: row.payee_name }, title: (await ruleNames()).get(row.rule_id) || row.rule_id, reason: row.reason, ref: { type: "rule", id: row.rule_id }, at: row.earned_at || row.evaluated_at }));
  }
  return [...groups.values()];
}
const ruleOf = (entry: JsonObject) => cleanText(asObject(asObject(entry.metadata).pay_rule).rule_id);
/** A week's hours were corrected and that shift now waits for approval: until it is approved its whole day reads as taken back, so the shift is what is listed, not the correction. */
async function withoutWaitingWeeks(orgId: string, held: JsonObject[]) {
  const weekOf = (entry: JsonObject) => { const rule = asObject(asObject(entry.metadata).pay_rule), from = cleanText(rule.unit), through = cleanText(rule.earned_on); return /^\d{4}-\d\d-\d\d$/.test(from) && through >= from ? { from, through } : null; };
  const weeks = held.flatMap((entry) => weekOf(entry) || []);
  if (!weeks.length) return held;
  const waiting = await waitingShifts(orgId, weeks.map((week) => week.from).sort()[0]!, weeks.map((week) => week.through).sort().at(-1)!);
  return held.filter((entry) => { const week = weekOf(entry); return !week || !waiting.some((shift) => cleanText(shift.user_id) === cleanText(asObject(entry.payee).id) && String(shift.day) >= week.from && String(shift.day) <= week.through); });
}
async function reviewItems(orgId: string, ruleNames: () => Promise<Map<string, string>>) {
  const review = await listPayReview(orgId); review.held = await withoutWaitingWeeks(orgId, review.held) as typeof review.held;
  const names = review.held.length || review.off_cycle.length ? await ruleNames() : new Map<string, string>();
  return {
    held: review.held.map((entry) => { const correction = asObject(entry.metadata.correction); return entryItem("held", entry, { reason: names.get(ruleOf(entry)) || "", amount_cents: Number(entry.amount_cents || 0), before_cents: Number(correction.posted_cents || 0), after_cents: Number(correction.target_cents || 0), at: cleanText(entry.created_at) }); }),
    back_pay: review.off_cycle.map((entry) => entryItem("back_pay", entry, { reason: names.get(ruleOf(entry)) || "" }))
  };
}
/** The shifts Timesheets calls "Needs approval": ended, and neither approved nor rejected. One with an open end time is settled first. */
async function shiftItems(orgId: string, options: AttentionOptions) {
  const window = await waitingWeeks(orgId), from = cleanText(options.from) || window.from, through = cleanText(options.through) || window.through;
  const rows = await waitingShifts(orgId, from, through);
  const people = new Map<string, AttentionItem>(), endTimes: AttentionItem[] = [];
  for (const shift of rows) {
    const userId = cleanText(shift.user_id), payee = { type: "organization_user", id: userId, name: "" };
    const review = asObject(shift.clock_out_review);
    if (cleanText(review.status) === "open") {
      endTimes.push(item({ id: `end_time:${cleanText(shift.id)}`, kind: "end_time", payee, title: "End time to settle", reason: cleanText(review.claimed_out_at) ? "Forgot to clock out and said when they stopped" : "Clocked out automatically",
        ref: { type: "timesheet", id: cleanText(shift.id) }, at: cleanText(shift.clocked_in_at), clocked_in_at: cleanText(shift.clocked_in_at), recorded_out_at: cleanText(review.recorded_out_at || shift.clocked_out_at), claimed_out_at: cleanText(review.claimed_out_at),
        time_zone: cleanText(asObject(shift.metadata).timezone), project_id: cleanText(shift.project_id), revision: Number(shift.revision || 1) }));
      continue;
    }
    const known = people.get(userId);
    if (known) { known.count += 1; known.worked_seconds! += Number(shift.worked_seconds || 0); if (cleanText(shift.clocked_in_at) < known.at) known.at = cleanText(shift.clocked_in_at); continue; }
    people.set(userId, item({ id: `shifts:${userId}`, kind: "shifts", payee, title: "Shifts waiting for approval", ref: { type: "user", id: userId }, at: cleanText(shift.clocked_in_at), from, through, worked_seconds: Number(shift.worked_seconds || 0) }));
  }
  return { shifts: [...people.values()], end_time: endTimes };
}
async function finalizedItems(orgId: string, scope: PayeeScope) {
  return (await finalizedWorkToPay(orgId, scope)).filter((row) => row.pay_state === "not_earned").map((row) => item({
    id: `finalized:${cleanText(row.id)}`, kind: "finalized", payee: payeeOf(row.assignee), title: cleanText(row.list_title) || "Work order", reason: cleanText(row.project_title),
    amount_cents: row.unpriced_lines ? null : Number(row.total_cents || 0), currency: "USD", ref: { type: "labor_list", id: cleanText(row.list_id) }, at: cleanText(row.finalized_at), project_id: cleanText(row.project_id)
  }));
}
/** Earned money no pay run will ever pay: each reimbursement on its own, everything else once per person. */
async function unscheduledItems(orgId: string) {
  const reimbursement: AttentionItem[] = [], people = new Map<string, AttentionItem>();
  for (const entry of await listAllPayrollLedgerEntries(orgId, { state: "accrued", open_only: true, unassigned_only: true })) {
    if (cleanText(entry.kind) === "reimbursement") { reimbursement.push(entryItem("reimbursement", entry, { reason: cleanText(entry.project_title), project_id: cleanText(entry.project_id) })); continue; }
    const payee = payeeOf(entry.payee), key = `${keyOf(payee)}:${cleanText(entry.currency)}`, known = people.get(key);
    if (known) { known.count += 1; known.amount_cents! += Number(entry.remaining_cents || 0); continue; }
    people.set(key, entryItem("no_schedule", entry, { id: `no_schedule:${key}`, title: "Not on a pay schedule", ref: { type: "payee", id: keyOf(payee) } }));
  }
  return { reimbursement, no_schedule: [...people.values()] };
}
async function billItems(orgId: string, scope: PayeeScope) {
  return (await listPayrollBills(orgId, scope, { status: "paid" })).map(asObject).filter((bill) => bill.needs_settlement === true).map((bill) => item({
    id: `bill:${cleanText(bill.id)}`, kind: "bill", payee: payeeOf(bill.payee), title: "Paid in payables, not in the pay run", amount_cents: Number(bill.amount_cents || 0), currency: cleanText(bill.currency || "USD"),
    pay_date: cleanText(bill.pay_date), run_id: cleanText(bill.batch_id), ref: { type: "bill", id: cleanText(bill.id) }, at: cleanText(bill.pay_date) || cleanText(bill.created_at)
  }));
}

/** Names as they are now. A payee who has left keeps the name their record was stored with. */
async function nameEveryone(orgId: string, items: AttentionItem[]) {
  const has = (type: string) => items.some((entry) => entry.payee?.type === type);
  const [users, groups, companies] = await Promise.all([
    has("organization_user") ? listDocuments(orgId, "users").then((rows) => rows.map((row): [string, string] => [cleanText(row.id), cleanText(asObject(row.data).name || asObject(row.data).email)])) : [],
    has("resource_group") ? listAssignmentGroups(orgId).then((rows) => rows.map((row): [string, string] => [row.id, row.name])) : [],
    has("organization_connection") ? listOrganizationConnections(orgId).then((rows) => rows.map((row): [string, string] => [cleanText(asObject(row).id), cleanText(asObject(row).name)])) : []
  ]);
  const names: Record<string, Map<string, string>> = { organization_user: new Map(users), resource_group: new Map(groups), organization_connection: new Map(companies) };
  for (const entry of items) if (entry.payee) entry.payee.name = names[entry.payee.type]?.get(entry.payee.id) || entry.payee.name;
}

export async function payrollAttention(orgId: string, scope: PayeeScope, options: AttentionOptions = {}) {
  let rules: Promise<Map<string, string>> | null = null;
  const ruleNames = () => rules ||= listPayRules(orgId).then((list) => new Map(list.map((rule) => [rule.id, rule.name])));
  const reads: Array<{ kinds: AttentionKind[]; read: () => Promise<Partial<Record<AttentionKind, AttentionItem[]>>> }> = [
    { kinds: ["unresolved"], read: async () => ({ unresolved: await unresolvedItems(orgId, ruleNames) }) },
    { kinds: ["held", "back_pay"], read: () => reviewItems(orgId, ruleNames) },
    { kinds: ["shifts", "end_time"], read: () => shiftItems(orgId, options) },
    { kinds: ["finalized"], read: async () => ({ finalized: await finalizedItems(orgId, scope) }) },
    { kinds: ["reimbursement", "no_schedule"], read: () => unscheduledItems(orgId) },
    { kinds: ["bill"], read: async () => ({ bill: await billItems(orgId, scope) }) }
  ];
  const wanted = (kind: AttentionKind) => !options.kind || kind === options.kind;
  const found = new Map<AttentionKind, AttentionItem[]>(), unavailable: AttentionKind[] = [];
  await Promise.all(reads.filter((entry) => entry.kinds.some(wanted)).map(async ({ kinds, read }) => {
    try { const result = await read(); for (const kind of kinds) if (wanted(kind)) found.set(kind, result[kind] || []); }
    catch (error) { console.error("payroll attention could not be read", { orgId, kinds, error: (error as Error)?.message }); unavailable.push(...kinds.filter(wanted)); }
  }));
  const counts: Partial<Record<AttentionKind, number>> = {}, items: AttentionItem[] = [];
  let total = 0, truncated = false;
  for (const kind of ATTENTION_KINDS) {
    const rows = (found.get(kind) || []).filter((entry) => (!entry.payee || scope.visible(entry.payee))
      && (!options.payee_id || (entry.payee?.id === options.payee_id && (!options.payee_type || entry.payee.type === options.payee_type))))
      .sort((left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id));
    if (!rows.length) continue;
    counts[kind] = rows.length; total += rows.length;
    truncated ||= rows.length > ATTENTION_ITEMS_PER_KIND;
    items.push(...rows.slice(0, ATTENTION_ITEMS_PER_KIND));
  }
  await nameEveryone(orgId, items);
  return { total, counts, items, truncated, unavailable };
}
