import type { SqlStore } from "../platform/sql_store.js";

import { badRequest, conflict } from "../platform/errors.js";
import { payrollEligibleAt, payrollOccurrence, payrollOccurrences, scheduleDayEnd } from "./schedule.js";
import { owedCents } from "./earnings.js";
import { payrollPayeeType, type PayrollLedgerEntryInput, type PayrollPayeeRef } from "./schemas.js";
import { chosenClawbackCaps, resolvePaySchedule, type ResolvedPaySchedule } from "./pay-rules.js";
import {
  asArray,
  asObject,
  cleanText,
  generatedId,
  getPayrollDatabase,
  listPayrollBatches,
  listAllPayrollLedgerEntries,
  listPayrollSchedules,
  listUnpaidRunAmounts,
  nowIso,
  putPayrollEntriesOnSchedule,
  readPayrollBatch,
  readPayrollBatchItem,
  readPayrollLedgerEntry,
  readPayrollSchedule,
  readPayrollSettings,
  upsertPayrollLedgerEntry,
  withPayrollTransaction,
  type JsonObject
} from "./storage.js";

// Record automation events in the same database transaction as payroll changes.
// A worker forwards them with the original idempotency key after commit.
export async function publishPayrollWorkEvent(input: JsonObject) {
  await getPayrollDatabase().prepare(`INSERT INTO payroll_work_outbox (id, payload_json, created_at)
    VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING`)
    .run(`${cleanText(input.organization_id)}:${cleanText(input.idempotency_key)}`, JSON.stringify(input), nowIso());
}
export async function drainPayrollWorkEvents(limit = 50) {
  const db = getPayrollDatabase();
  const rows = await db.prepare("SELECT id,payload_json,attempts FROM payroll_work_outbox WHERE state='pending' AND retry_at<=? ORDER BY created_at LIMIT ?").all(nowIso(), limit);
  const { emitWorkEvent } = await import("../work/engine.js");
  let delivered = 0;
  for (const row of rows) {
    try {
      const event = await emitWorkEvent(JSON.parse(String(row.payload_json)), { process: false });
      if (!event) throw new Error("Work event was not persisted.");
      if (event.status === "disabled") {
        // Preserve pending payroll notifications while an operator pauses rollout.
        await db.prepare("UPDATE payroll_work_outbox SET retry_at=? WHERE id=?").run(new Date(Date.now() + 60000).toISOString(), String(row.id));
        continue;
      }
      await db.prepare("DELETE FROM payroll_work_outbox WHERE id=?").run(String(row.id));
      delivered++;
    } catch (error) {
      // Missing/deleted organizations and malformed payloads need review. Retain
      // their audit records without starving healthy organizations behind them.
      const permanent = error instanceof SyntaxError || Number((error as { statusCode?: number })?.statusCode) === 404;
      const attempts = Number(row.attempts || 0) + 1;
      const delay = Math.min(3600000, 1000 * 2 ** Math.min(attempts, 12));
      await db.prepare("UPDATE payroll_work_outbox SET state=?,attempts=?,retry_at=?,last_error=? WHERE id=?")
        .run(permanent ? "blocked" : "pending", attempts, new Date(Date.now() + delay).toISOString(),
          String(error instanceof Error ? error.message : error).slice(0, 1000), String(row.id));
    }
  }
  return delivered;
}

function isoDate(value: Date) {
  return value.toISOString().slice(0, 10);
}

function addDays(value: Date, days: number) {
  const next = new Date(value.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function entryPayee(entry: JsonObject): PayrollPayeeRef {
  const payee = asObject(entry.payee);
  const workerType = cleanText(payee.worker_type);
  return {
    type: payrollPayeeType(payee.type),
    id: cleanText(payee.id),
    name: cleanText(payee.name),
    worker_type: ["subcontractor", "independent_contractor"].includes(workerType) ? workerType as PayrollPayeeRef["worker_type"] : "employee"
  };
}

/** The day an entry was earned, as far as the entry says: schedule choices are dated, and the one in effect on that day applies. */
function entryDay(input: JsonObject) {
  const stamp = cleanText(input.worked_at || input.completed_at);
  return /^\d{4}-\d{2}-\d{2}/.test(stamp) ? stamp.slice(0, 10) : nowIso().slice(0, 10);
}

const chosenBy = (chosen: ResolvedPaySchedule) => ({
  source: chosen.source ? `${chosen.source.type}:${chosen.source.id}` : "own", earning_kind: chosen.earning_kind, effective_from: chosen.effective_from
});
const scheduleSnapshot = (schedule: ResolvedPaySchedule["schedule"]) => ({
  id: schedule.id, name: schedule.name, revision: schedule.revision, recurrence: schedule.recurrence, delay: schedule.delay, timezone: schedule.timezone
});

/**
 * Settles which schedule pays an entry and when it becomes payable. An entry that names its schedule keeps it;
 * otherwise the payee's pay layers decide (`resolvePaySchedule`). Commissions and reimbursements may be posted with
 * no schedule; anything else without one is refused.
 */
async function normalizedLedgerInput(orgId: string, inputValue: PayrollLedgerEntryInput & JsonObject) {
  const input = { ...inputValue };
  const chosen = cleanText(input.schedule_id) ? null : (await resolvePaySchedule(orgId, { type: input.payee.type, id: input.payee.id }, input.kind, entryDay(input)));
  const scheduleId = cleanText(input.schedule_id || chosen?.schedule_id);
  const unscheduledKind = !scheduleId && ["commission", "reimbursement"].includes(cleanText(input.kind));
  if (!scheduleId && !unscheduledKind) {
    throw badRequest("payroll_schedule_unresolved", `No pay schedule is chosen for ${input.payee.name || input.payee.id} (${input.kind}). Choose the organization's default schedule in Payroll settings, or one for this payee.`);
  }
  const schedule = scheduleId ? (await readPayrollSchedule(orgId, scheduleId)) : null;
  if (schedule?.status === "archived") throw badRequest("payroll_schedule_archived", "That pay schedule is archived. Choose another.");
  const timingBasis = cleanText(chosen?.timing_basis || schedule?.timing_basis || (unscheduledKind ? "completed" : "worked"));
  return {
    ...input,
    schedule_id: scheduleId,
    subgroup: cleanText(input.subgroup || input.kind),
    state: input.state || "accrued",
    eligible_at: payrollEligibleAt(input, timingBasis),
    currency: cleanText(input.currency || schedule?.currency || "USD").toUpperCase(),
    metadata: {
      recognition_basis: timingBasis,
      // Where the schedule came from: the layer of the payee's pay that chose it, or why none was needed.
      pay_schedule: chosen ? chosenBy(chosen) : { source: unscheduledKind ? `unscheduled_${cleanText(input.kind)}` : "explicit_schedule" },
      ...(schedule ? { schedule_snapshot: scheduleSnapshot(schedule) } : {}),
      ...asObject(input.metadata)
    }
  } as PayrollLedgerEntryInput & JsonObject;
}

/**
 * Puts earnings that were posted before anyone chose what pays them on the schedule chosen since, so the next pay run
 * pays them. Asked at every refresh and when a choice is saved; `payees` narrows it to those people. Only accrued
 * earnings on no schedule that no run has ever taken move, and only the schedule changes: when they became payable stays.
 */
export async function scheduleOpenEarnings(orgId: string, payees?: PayrollPayeeRef[]): Promise<number> {
  const named = payees && new Set(payees.map((payee) => `${payee.type}:${payee.id}`));
  const open = (await listAllPayrollLedgerEntries(orgId, { state: "accrued", open_only: true, unassigned_only: true }))
    .filter((entry) => !named || named.has(`${entryPayee(entry).type}:${entryPayee(entry).id}`));
  const found = new Map<string, Promise<ResolvedPaySchedule | null>>();
  const moves: Parameters<typeof putPayrollEntriesOnSchedule>[1] = [];
  for (const entry of open) {
    const { type, id } = entryPayee(entry), kind = cleanText(entry.kind), day = entryDay(entry), key = JSON.stringify([type, id, kind, day]);
    if (!found.has(key)) found.set(key, resolvePaySchedule(orgId, { type, id }, kind, day));
    const chosen = await found.get(key)!;
    if (!chosen || chosen.schedule.status === "archived") continue;
    moves.push({ id: cleanText(entry.id), schedule_id: chosen.schedule_id, metadata: { ...asObject(entry.metadata), pay_schedule: chosenBy(chosen), schedule_snapshot: scheduleSnapshot(chosen.schedule) } });
  }
  return moves.length ? putPayrollEntriesOnSchedule(orgId, moves) : 0;
}

/** `check` runs inside the transaction, under the organization's payroll lock, before anything is written: it throws to refuse. */
export async function recordPayrollLedgerEntries(orgId: string, inputs: Array<PayrollLedgerEntryInput & JsonObject>, check?: () => Promise<void>) {
  // Which schedule pays each entry is read before the transaction opens: it reads the payees' own records, which live in other stores.
  const normalized = await Promise.all(inputs.map((input) => normalizedLedgerInput(orgId, input)));
  return (await withPayrollTransaction(async () => { await check?.(); return Promise.all(normalized.map(async (input) => (await upsertPayrollLedgerEntry(orgId, input)))); }, orgId));
}

function storedEntryInput(entry: JsonObject) {
  return {
    id: cleanText(entry.id),
    payee: entryPayee(entry),
    schedule_id: cleanText(entry.schedule_id),
    kind: cleanText(entry.kind),
    subgroup: cleanText(entry.subgroup),
    state: cleanText(entry.state),
    amount_cents: Number(entry.amount_cents || 0),
    currency: cleanText(entry.currency || "USD"),
    project_id: cleanText(entry.project_id),
    project_title: cleanText(entry.project_title),
    worked_at: cleanText(entry.worked_at),
    completed_at: cleanText(entry.completed_at),
    eligible_at: cleanText(entry.eligible_at),
    source_event_id: cleanText(entry.source_event_id),
    source_trigger_id: cleanText(entry.source_trigger_id),
    description: cleanText(entry.description),
    metadata: asObject(entry.metadata)
  } as PayrollLedgerEntryInput & JsonObject;
}

export async function accruePayrollProjection(orgId: string, entryId: string, input: JsonObject = {}) {
  return (await getPayrollDatabase().transaction(async () => {
  const entry = (await readPayrollLedgerEntry(orgId, entryId));
  if (cleanText(entry.state) === "accrued") return entry;
  if (cleanText(entry.state) !== "projected") throw badRequest("payroll_projection_not_accruable", "This was already decided. Reload the page.");
  const occurredAt = cleanText(input.occurred_at);
  const accrued = (await upsertPayrollLedgerEntry(orgId, (await normalizedLedgerInput(orgId, {
    ...storedEntryInput(entry),
    state: "accrued",
    ...(occurredAt ? { worked_at: occurredAt, completed_at: occurredAt, eligible_at: "" } : {})
  }))));
  const projectId = cleanText(accrued.project_id);
  await publishPayrollWorkEvent({
    organization_id: orgId,
    branch_id: "default",
    ...(projectId ? { project_id: projectId } : {}),
    type: "payroll.earning.accrued",
    idempotency_key: `payroll.earning.accrued:${cleanText(accrued.id) || entryId}`,
    payload: {
      entry_id: cleanText(accrued.id) || entryId,
      ...(projectId ? { project_id: projectId } : {}),
      amount_cents: Math.round(Number(accrued.amount_cents || 0)),
      kind: cleanText(accrued.kind),
      payee_name: cleanText(asObject(accrued.payee).name)
    },
    context: { actor_user_id: cleanText(input.actor_user_id) }
  });
  return accrued;

  }, orgId));
}

export async function reversePayrollLedgerEntry(orgId: string, entryId: string, input: JsonObject) {
  return (await getPayrollDatabase().transaction(async () => {
  const entry = (await readPayrollLedgerEntry(orgId, entryId));
  if (cleanText(entry.state) !== "accrued" || Number(entry.amount_cents || 0) <= 0) {
    throw badRequest("payroll_entry_not_reversible", "Only something earned can be taken back.");
  }
  const amount = Math.min(Math.abs(Number(entry.amount_cents || 0)), Math.abs(Number(input.amount_cents || entry.amount_cents || 0)));
  return (await upsertPayrollLedgerEntry(orgId, (await normalizedLedgerInput(orgId, {
    payee: entryPayee(entry),
    schedule_id: cleanText(entry.schedule_id),
    kind: cleanText(entry.kind) === "commission" ? "clawback" : "adjustment",
    subgroup: cleanText(entry.subgroup || entry.kind),
    state: "accrued",
    amount_cents: -amount,
    currency: cleanText(entry.currency || "USD"),
    project_id: cleanText(entry.project_id),
    project_title: cleanText(entry.project_title),
    worked_at: cleanText(input.occurred_at || nowIso()),
    completed_at: cleanText(input.occurred_at || nowIso()),
    source_event_id: cleanText(input.source_event_id),
    source_trigger_id: `reversal:${cleanText(entry.source_trigger_id || entry.id)}`,
    description: cleanText(input.description || `Reversal: ${entry.description || entry.kind}`),
    metadata: { ...asObject(input.metadata), reverses_ledger_entry_id: entry.id, original_amount_cents: entry.amount_cents }
  } as PayrollLedgerEntryInput & JsonObject))));

  }, orgId));
}

type PreviewEntry = JsonObject & { remaining_cents: number };

/**
 * A payment recorded as made outside a pay run (`off-cycle.ts`): a negative entry of the kind it was paid against.
 * The next run that pays the payee on that schedule takes it off in full, up to what the run pays them, so nobody is
 * paid twice. It is not a clawback, so the clawback cap does not limit it; what is left waits for the run after.
 */
export function isOffCyclePayment(entry: JsonObject) {
  return cleanText(entry.subgroup) === "off_cycle" && Object.keys(asObject(asObject(entry.metadata).off_cycle_payment)).length > 0;
}

/** The corrections a recorded payment settles (`off_cycle_payment.entry_id`), while that payment has not been removed. */
export async function correctionsPaidOutsideRuns(orgId: string): Promise<Set<string>> {
  const payments = await listAllPayrollLedgerEntries(orgId, { subgroup: "off_cycle", exclude_void: true, metadata_key: "entry_id" });
  return new Set(payments.map((entry) => cleanText(asObject(entry.metadata.off_cycle_payment).entry_id)).filter(Boolean));
}

/**
 * What deductions may come off: the check's earnings. Reimbursements give back what a person spent and are paid in
 * full; payments made outside a pay run, clawbacks and other negative entries never reduce them, and whatever the
 * earnings cannot cover waits for a later run.
 */
function deductibleCents(positives: JsonObject[]) {
  return positives.filter((entry) => cleanText(entry.kind) !== "reimbursement").reduce((sum, entry) => sum + Number(entry.remaining_cents || 0), 0);
}

/** What one check takes off: recorded off-cycle payments first, then clawbacks within the cap, never more than the earnings. */
function planDeductions(gross: number, negatives: JsonObject[], capPercent: number) {
  const open = (entry: JsonObject) => Math.abs(Number(entry.remaining_cents || 0));
  const plan: Array<{ entry: JsonObject; applied: number }> = [];
  let left = Math.max(0, gross), offCycle = 0, clawback = 0;
  for (const entry of negatives.filter(isOffCyclePayment)) {
    const applied = Math.min(left, open(entry));
    if (!applied) break;
    plan.push({ entry, applied }); left -= applied; offCycle += applied;
  }
  let capLeft = Math.min(left, Math.floor(Math.max(0, gross) * capPercent / 100));
  for (const entry of negatives.filter((candidate) => !isOffCyclePayment(candidate))) {
    const applied = Math.min(capLeft, open(entry));
    if (!applied) break;
    plan.push({ entry, applied }); capLeft -= applied; clawback += applied;
  }
  return { plan, off_cycle_cents: offCycle, clawback_cents: clawback, deduction_cents: offCycle + clawback };
}

/**
 * How much of one check a clawback may take: the payee's schedule choice may override the schedule's own cap. Made once
 * for a preview or a run, so a payee paid on many dates is looked up once.
 */
type ClawbackCaps = (schedule: JsonObject, payee: PayrollPayeeRef) => Promise<number>;
function clawbackCaps(orgId: string): ClawbackCaps {
  const chosen = chosenClawbackCaps(orgId);
  return async (schedule, payee) => Math.max(0, Math.min(100, Number(await chosen({ type: payee.type, id: payee.id }) ?? schedule.clawback_cap_percent ?? 100)));
}

function previewPayee(entries: PreviewEntry[], projected: boolean, capPercent: number) {
  const positives = entries.filter((entry) => entry.remaining_cents > 0 && (cleanText(entry.state) === "projected") === projected);
  const negatives = entries.filter((entry) => entry.remaining_cents < 0 && (
    projected ? true : cleanText(entry.state) !== "projected"
  ));
  const gross = positives.reduce((sum, entry) => sum + entry.remaining_cents, 0);
  const payee = entryPayee(entries[0] || {});
  const deductions = planDeductions(deductibleCents(positives), negatives, capPercent);
  const deduction = deductions.deduction_cents;
  const subgroups: Record<string, number> = {};
  for (const entry of positives) {
    const subgroup = cleanText(entry.subgroup || entry.kind || "other");
    subgroups[subgroup] = (subgroups[subgroup] || 0) + entry.remaining_cents;
    entry.remaining_cents = 0;
  }
  for (const { entry, applied } of deductions.plan) (entry as PreviewEntry).remaining_cents += applied;
  if (deductions.off_cycle_cents) subgroups.off_cycle = -deductions.off_cycle_cents;
  if (deductions.clawback_cents) subgroups.clawback = -deductions.clawback_cents;
  return {
    payee,
    worker_type: payee.worker_type,
    gross_cents: gross,
    commission_cents: positives.filter((entry) => cleanText(entry.kind) === "commission").reduce((sum, entry) => sum + Number(entry.amount_cents || 0), 0),
    deduction_cents: deduction,
    off_cycle_cents: deductions.off_cycle_cents,
    clawback_cents: deductions.clawback_cents,
    net_cents: gross - deduction,
    subgroup_totals: subgroups,
    entry_count: positives.length + negatives.filter((entry) => Math.abs(Number(entry.amount_cents || 0)) !== Math.abs(entry.remaining_cents)).length
  };
}

export async function upcomingPayroll(orgId: string, options: JsonObject = {}) {
  const today = new Date();
  const from = cleanText(options.from || isoDate(today));
  const through = cleanText(options.through || options.to || isoDate(addDays(today, 90)));
  const includeProjected = options.include_projected !== false && cleanText(options.include_projected) !== "0";
  // Everything open is read once and shared out by schedule: every screen waits for this answer.
  const [schedules, existingBatches, open, inRuns] = await Promise.all([
    listPayrollSchedules(orgId, false), listPayrollBatches(orgId, { from, through, limit: 500 }), listAllPayrollLedgerEntries(orgId, { open_only: true }), listUnpaidRunAmounts(orgId)
  ]);
  const caps = clawbackCaps(orgId);
  const bySchedule = new Map<string, typeof open>();
  for (const entry of open) {
    const scheduleId = cleanText(entry.schedule_id);
    if (!bySchedule.has(scheduleId)) bySchedule.set(scheduleId, []);
    bySchedule.get(scheduleId)!.push(entry);
  }
  // Where a cap has to be resolved per payee, several at a time; the loop below then finds them known.
  const payees = [...new Map(open.map((entry) => entryPayee(entry)).map((payee) => [`${payee.type}:${payee.id}`, payee])).values()];
  for (let at = 0; at < payees.length; at += 8) await Promise.all(payees.slice(at, at + 8).map((payee) => caps({}, payee)));
  const upcoming: JsonObject[] = [];
  const diagnostics: JsonObject[] = [];

  for (const schedule of schedules) {
    const entries = (bySchedule.get(schedule.id) || [])
      .filter((entry) => cleanText(entry.state) === "accrued" || (includeProjected && cleanText(entry.state) === "projected"))
      .map((entry) => ({ ...entry, remaining_cents: Number(entry.remaining_cents || 0) } as PreviewEntry));
    for (const occurrence of payrollOccurrences(schedule, from, through)) {
      // A schedule has one pay run per pay date, ever. That run pays what it holds, a voided one nothing, and no other can
      // be drafted for the date: earnings no run holds go to a later one, so the preview does not hand them to this date.
      const batch = existingBatches.find((candidate) => cleanText(candidate.schedule_id) === schedule.id && cleanText(candidate.pay_date) === occurrence.pay_date);
      if (batch) {
        const total = ["paid", "void"].includes(cleanText(batch.status)) ? 0 : Number(batch.total_cents || 0);
        upcoming.push({ ...occurrence, schedule, batch, employees: [], subcontractors: [], accrued_total_cents: total, projected_additional_cents: 0, forecast_total_cents: total });
        continue;
      }
      const eligible = entries.filter((entry) => entry.remaining_cents !== 0 && Date.parse(cleanText(entry.eligible_at)) <= Date.parse(occurrence.cutoff_at));
      const groups = new Map<string, PreviewEntry[]>();
      for (const entry of eligible) {
        const payee = entryPayee(entry);
        const key = `${payee.type}:${payee.id}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(entry);
      }
      const items: JsonObject[] = [];
      for (const group of groups.values()) {
        const cap = await caps(schedule, entryPayee(group[0]!));
        const accrued = previewPayee(group, false, cap);
        const projected = includeProjected ? previewPayee(group, true, cap) : { gross_cents: 0, deduction_cents: 0, net_cents: 0, subgroup_totals: {}, entry_count: 0 };
        if (!accrued.entry_count && !projected.entry_count) continue;
        items.push({
          payee: accrued.payee,
          worker_type: accrued.worker_type,
          accrued,
          projected,
          forecast_net_cents: accrued.net_cents + projected.net_cents
        });
      }
      const employeeItems = items.filter((item) => cleanText(item.worker_type) === "employee");
      const subcontractorItems = items.filter((item) => cleanText(item.worker_type) !== "employee");
      upcoming.push({
        ...occurrence,
        schedule,
        batch: null,
        employees: employeeItems,
        subcontractors: subcontractorItems,
        accrued_total_cents: items.reduce((sum, item) => sum + Number(asObject(item.accrued).net_cents || 0), 0),
        projected_additional_cents: items.reduce((sum, item) => sum + Number(asObject(item.projected).net_cents || 0), 0),
        forecast_total_cents: items.reduce((sum, item) => sum + Number(item.forecast_net_cents || 0), 0)
      });
    }
  }
  const unassigned = bySchedule.get("") || [];
  if (unassigned.length) diagnostics.push({ code: "unassigned_entries", count: unassigned.length, entry_ids: unassigned.slice(0, 50).map((entry) => entry.id) });
  upcoming.sort((left, right) => cleanText(left.pay_date).localeCompare(cleanText(right.pay_date)) || cleanText(asObject(left.schedule).name).localeCompare(cleanText(asObject(right.schedule).name)));
  return { from, through, schedules, upcoming, owed: owedByPayee(open, inRuns), diagnostics };
}

/**
 * What each payee is owed, as their own earnings say it (`owedCents`): everything accrued and not paid, whichever pay
 * date takes it, on a schedule or not, and corrections nothing takes off yet. Adding up the pay dates would miss those.
 */
function owedByPayee(open: JsonObject[], inRuns: Awaited<ReturnType<typeof listUnpaidRunAmounts>>) {
  const owed = new Map<string, { payee: PayrollPayeeRef; currency: string; accrued: number; in_runs: number }>();
  const of = (payee: PayrollPayeeRef, currency: string) => {
    const key = `${payee.type}:${payee.id}`;
    if (!owed.has(key)) owed.set(key, { payee, currency, accrued: 0, in_runs: 0 });
    return owed.get(key)!;
  };
  for (const entry of open) if (cleanText(entry.state) === "accrued") of(entryPayee(entry), cleanText(entry.currency || "USD")).accrued += Number(entry.remaining_cents || 0);
  for (const item of inRuns) of(entryPayee(item), item.currency).in_runs += item.amount_cents;
  return [...owed.values()].map((row) => ({ payee: row.payee, currency: row.currency, owed_cents: owedCents(row.accrued, row.in_runs) })).filter((row) => row.owed_cents);
}

/**
 * How one payee is paid (`payables.ts`): with payroll, or through payables as a bill due on their payment terms. Decided
 * when a pay run is drafted or reopened and kept on its item, so the run says the same thing however terms change later.
 */
export type PayeeRoute = { paid_through: "payroll" | "payables"; payment_terms: { basis: "payroll_schedule" | "net_days"; net_days: number } };
export type PayeeRoutes = Map<string, PayeeRoute>;
const routeKey = (payee: { type?: unknown; id?: unknown }) => `${cleanText(payee.type)}:${cleanText(payee.id)}`;

/** The day a bill is due: the pay date plus the payee's net days (none when they are paid on the pay schedule). */
export function billDueDate(payDate: string, route: PayeeRoute) {
  const date = new Date(`${cleanText(payDate).slice(0, 10)}T12:00:00.000Z`);
  if (!Number.isFinite(date.getTime())) return cleanText(payDate).slice(0, 10);
  date.setUTCDate(date.getUTCDate() + (route.payment_terms.basis === "net_days" ? Math.max(0, Math.min(365, Math.floor(route.payment_terms.net_days))) : 0));
  return date.toISOString().slice(0, 10);
}

function routeMetadata(payee: PayrollPayeeRef, payDate: string, routes?: PayeeRoutes) {
  const route = routes?.get(routeKey(payee));
  if (!route) return {};
  return route.paid_through === "payables"
    ? { paid_through: "payables", payment_terms: route.payment_terms, due_date: billDueDate(payDate, route) }
    : { paid_through: "payroll" };
}

/**
 * What a bill asks for: the item's amount to pay, less approved reimbursements that already have a payable of their
 * own (those are paid by theirs when the item is paid, `payments/reimbursements.ts`), so nothing is in payables twice.
 */
export function billAmountCents(item: JsonObject) {
  const separately = asArray(item.entries).map(asObject)
    .filter((entry) => cleanText(entry.kind) === "reimbursement" && cleanText(asObject(entry.metadata).payable_id) && Number(entry.allocation_cents || 0) > 0)
    .reduce((sum, entry) => sum + Number(entry.allocation_cents || 0), 0);
  return Math.max(0, Number(item.net_cents || 0) - separately);
}

/** A pay run item paid through payables: it becomes a bill when the run is entered, and is paid when the bill is. */
export function isBillItem(item: JsonObject) {
  return cleanText(asObject(item.metadata).paid_through) === "payables" && billAmountCents(item) > 0;
}

async function insertBatchItem(db: SqlStore, orgId: string, batchId: string, group: JsonObject[], schedule: JsonObject, caps: ClawbackCaps, payDate = "", routes?: PayeeRoutes) {
  const payee = entryPayee(group[0] || {});
  const positives = group.filter((entry) => Number(entry.remaining_cents || 0) > 0);
  const negatives = group.filter((entry) => Number(entry.remaining_cents || 0) < 0);
  const gross = positives.reduce((sum, entry) => sum + Number(entry.remaining_cents || 0), 0);
  if (gross <= 0) return null;
  const deductions = planDeductions(deductibleCents(positives), negatives, await caps(schedule, payee));
  const deduction = deductions.deduction_cents;
  const subgroupTotals: Record<string, number> = {};
  for (const entry of positives) {
    const subgroup = cleanText(entry.subgroup || entry.kind || "other");
    subgroupTotals[subgroup] = (subgroupTotals[subgroup] || 0) + Number(entry.remaining_cents || 0);
  }
  if (deductions.off_cycle_cents) subgroupTotals.off_cycle = -deductions.off_cycle_cents;
  if (deductions.clawback_cents) subgroupTotals.clawback = -deductions.clawback_cents;
  const commission = positives.filter((entry) => cleanText(entry.kind) === "commission").reduce((sum, entry) => sum + Number(entry.remaining_cents || 0), 0);
  const itemId = generatedId("pay_item");
  const now = nowIso();
  (await db.prepare(`INSERT INTO payroll_batch_items
    (id, batch_id, organization_id, payee_type, payee_id, payee_name, worker_type, status, gross_cents, commission_cents,
     deduction_cents, net_cents, subgroup_totals_json, payment_reference, metadata_json, revision, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, '', ?, 1, ?, ?)`)
    .run(itemId, batchId, orgId, payee.type, payee.id, payee.name || payee.id, payee.worker_type || "employee", gross, commission,
      deduction, gross - deduction, JSON.stringify(subgroupTotals), JSON.stringify(routeMetadata(payee, payDate, routes)), now, now));
  const allocationInsert = db.prepare(`INSERT INTO payroll_allocations
    (id, organization_id, batch_id, batch_item_id, ledger_entry_id, applied_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const entry of positives) {
    (await allocationInsert.run(generatedId("pay_alloc"), orgId, batchId, itemId, cleanText(entry.id), Number(entry.remaining_cents || 0), now));
  }
  for (const { entry, applied } of deductions.plan) {
    (await allocationInsert.run(generatedId("pay_alloc"), orgId, batchId, itemId, cleanText(entry.id), -applied, now));
  }
  return { net_cents: gross - deduction, worker_type: payee.worker_type || "employee" };
}

/**
 * What a pay run of chosen earnings may pay when it is worked out again: the earnings chosen for it and nothing else.
 * `chosen_entry_ids` on the run keeps the choice (empty: an off-cycle run for everything due in its period); an
 * off-cycle run made before that was kept says it by what it holds. An earning that was taken back, paid outside a run, taken by another run or paid as a payable is left out and
 * named in `left_out`. What takes part of a chosen earning back comes off with it, whenever it was found.
 */
async function chosenRunEntries(orgId: string, batch: JsonObject, scheduleId: string, skipEntryIds?: Set<string>) {
  const stored = asArray(asObject(batch.metadata).chosen_entry_ids).map(cleanText).filter(Boolean);
  const ids = stored.length ? stored : asArray(batch.items).flatMap((item) => asArray(asObject(item).entries)).map((entry) => cleanText(asObject(entry).id)).filter(Boolean);
  const chosen = new Set(ids), paid = await correctionsPaidOutsideRuns(orgId);
  const open = await listAllPayrollLedgerEntries(orgId, { schedule_id: scheduleId, state: "accrued", open_only: true });
  const corrects = (entry: JsonObject, positive: JsonObject) => Number(entry.remaining_cents || 0) < 0 && routeKey(entryPayee(entry)) === routeKey(entryPayee(positive))
    && (cleanText(asObject(entry.metadata).reverses_ledger_entry_id) === positive.id || (cleanText(asObject(entry.metadata).source) === "pay_rule" && cleanText(entry.source_event_id) === cleanText(positive.source_event_id)));
  const entries = new Map(open.filter((entry) => chosen.has(entry.id) && !paid.has(entry.id) && !skipEntryIds?.has(entry.id)).map((entry) => [entry.id, entry]));
  const takenBack = new Set<string>();
  // One earning may be several entries (its first amount and later corrections), so what is left of it is their sum.
  for (const positive of [...entries.values()].filter((entry) => entry.remaining_cents > 0)) {
    if (!entries.has(positive.id)) continue;
    const corrections = open.filter((entry) => corrects(entry, positive));
    if (!corrections.length) continue;
    const same = [...entries.values()].filter((entry) => entry.remaining_cents > 0 && corrections.some((correction) => corrects(correction, entry)));
    if ([...same, ...corrections].reduce((sum, entry) => sum + entry.remaining_cents, 0) > 0) { for (const entry of corrections) entries.set(entry.id, entry); continue; }
    for (const entry of same) takenBack.add(entry.id);
    for (const entry of [...same, ...corrections]) entries.delete(entry.id);
  }
  const leftOut: JsonObject[] = [];
  for (const id of ids.filter((entryId) => !entries.has(entryId))) {
    const entry = await readPayrollLedgerEntry(orgId, id).catch(() => null);
    if (!entry || entry.amount_cents <= 0) continue;
    const reason = takenBack.has(id) || entry.state === "void" ? "taken_back" : paid.has(id) ? "paid_outside" : skipEntryIds?.has(id) ? "paid_in_payables" : "in_another_run";
    const payee = entryPayee(entry);
    leftOut.push({ entry_id: id, payee: { ...payee, name: payee.name || payee.id }, kind: entry.kind, description: entry.description, amount_cents: entry.amount_cents, reason });
  }
  return { entries: [...entries.values()] as JsonObject[], selection: { chosen_entry_ids: ids, left_out: leftOut } };
}
/** Refuses, by throwing, a person whom whoever works the run out may not pay (operations.ts). Asked for everyone it pays, before anything is kept. */
export type MayPay = (payee: PayrollPayeeRef) => void;
/** What a run keeps about the earnings chosen for it, which nobody changes by hand. */
const runSelection = (metadata: JsonObject) => Object.fromEntries(["chosen_entry_ids", "left_out"].filter((key) => metadata[key] !== undefined).map((key) => [key, metadata[key]]));

export async function createPayrollBatch(orgId: string, input: JsonObject, actorUserId = "", routes?: PayeeRoutes, mayPay?: MayPay) {
  return (await getPayrollDatabase().transaction(async () => {
  const schedule = (await readPayrollSchedule(orgId, cleanText(input.schedule_id)));
  const runType = cleanText(input.run_type) === "off_cycle" ? "off_cycle" : "regular";
  const scheduledOccurrence = payrollOccurrence(schedule, cleanText(input.pay_date));
  if (runType === "regular" && (!scheduledOccurrence || scheduledOccurrence.pay_date !== cleanText(input.pay_date))) {
    throw badRequest("invalid_payroll_occurrence", "The pay date is not part of this schedule.");
  }
  const occurrence = runType === "off_cycle" ? {
    pay_date: cleanText(input.pay_date),
    period_start: cleanText(input.period_start || input.pay_date),
    period_end: cleanText(input.period_end || input.pay_date),
    cutoff_at: scheduleDayEnd(schedule, cleanText(input.period_end || input.pay_date))
  } : scheduledOccurrence as JsonObject;
  if (!cleanText(occurrence.cutoff_at)) throw badRequest("off_cycle_period_invalid", "Give the period as dates, for example 2026-10-31.");
  if (runType === "off_cycle" && cleanText(occurrence.period_end) < cleanText(occurrence.period_start)) {
    throw badRequest("off_cycle_period_invalid", "Off-cycle period_end must be on or after period_start.");
  }
  const approvalRequired = (await readPayrollSettings(orgId)).approval_required;
  const prior = (await listPayrollBatches(orgId, { schedule_id: schedule.id, from: occurrence.pay_date, through: occurrence.pay_date, limit: 1 }))[0];
  if (prior) throw conflict("payroll_batch_exists", "There is already a pay run for this date.", { batch_id: prior.id });
  const batchId = generatedId("pay_batch");
  (await withPayrollTransaction(async (db) => {
    const entries = (await listAllPayrollLedgerEntries(orgId, {
      schedule_id: schedule.id,
      state: "accrued",
      eligible_through: occurrence.cutoff_at,
      open_only: true
    })).filter((entry) => !asArray(input.entry_ids).length || asArray(input.entry_ids).map(cleanText).includes(cleanText(entry.id)));
    if (asArray(input.entry_ids).length) {
      const found = new Set(entries.map((entry) => cleanText(entry.id)));
      const missing = asArray(input.entry_ids).map(cleanText).filter((id) => !found.has(id));
      if (missing.length) throw badRequest("off_cycle_entries_ineligible", "Some of the chosen earnings can no longer be paid here. Reload and choose again.", { entry_ids: missing });
      // A run of chosen earnings does not take the payment off, so one already paid must not be chosen.
      const paid = await correctionsPaidOutsideRuns(orgId), twice = [...found].filter((id) => paid.has(id));
      if (twice.length) throw badRequest("off_cycle_entries_paid", "Some of the chosen earnings are already recorded as paid outside a pay run.", { entry_ids: twice });
    }
    const groups = new Map<string, JsonObject[]>();
    for (const entry of entries) {
      const payee = entryPayee(entry);
      const key = `${payee.type}:${payee.id}`;
      groups.set(key, [...(groups.get(key) || []), entry]);
    }
    const now = nowIso();
    (await db.prepare(`INSERT INTO payroll_batches
      (id, organization_id, schedule_id, pay_date, period_start, period_end, status, currency, metadata_json, revision, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, 1, ?, ?, ?)`)
      .run(batchId, orgId, cleanText(schedule.id), cleanText(occurrence.pay_date), cleanText(occurrence.period_start), cleanText(occurrence.period_end), cleanText(schedule.currency),
        JSON.stringify({ ...asObject(input.metadata), run_type: runType, reason: cleanText(input.reason),
          ...(runType === "off_cycle" || asArray(input.entry_ids).length ? { chosen_entry_ids: asArray(input.entry_ids).map(cleanText) } : {}), approval: { status: approvalRequired ? "draft" : "not_required" } }), actorUserId, now, now));
    let employeeTotal = 0;
    let subcontractorTotal = 0;
    let itemCount = 0;
    const caps = clawbackCaps(orgId);
    for (const group of groups.values()) {
      const item = (await insertBatchItem(db, orgId, batchId, group, schedule, caps, cleanText(occurrence.pay_date), routes));
      if (!item) continue;
      mayPay?.(entryPayee(group[0]!));
      itemCount += 1;
      if (item.worker_type !== "employee") subcontractorTotal += item.net_cents;
      else employeeTotal += item.net_cents;
    }
    if (!itemCount) throw badRequest("payroll_batch_empty", "Nobody has anything to be paid on this date.");
    (await db.prepare(`UPDATE payroll_batches SET total_cents=?, employee_total_cents=?, subcontractor_total_cents=? WHERE id=?`)
      .run(employeeTotal + subcontractorTotal, employeeTotal, subcontractorTotal, batchId));
  }, orgId));
  return (await readPayrollBatch(orgId, batchId));

  }, orgId));
}

async function syncBatchStatus(db: SqlStore, orgId: string, batchId: string) {
  const rows = (await db.prepare("SELECT status FROM payroll_batch_items WHERE organization_id=? AND batch_id=?").all(orgId, batchId)).map(asObject);
  const statuses = rows.map((row) => cleanText(row.status));
  const status = statuses.length && statuses.every((value) => value === "paid")
    ? "paid"
    : statuses.length && statuses.every((value) => ["run", "paid"].includes(value))
      ? "run"
      : statuses.some((value) => ["run", "paid"].includes(value)) ? "partial" : "draft";
  const now = nowIso();
  (await db.prepare(`UPDATE payroll_batches SET status=?, revision=revision+1, updated_at=?,
    run_at=CASE WHEN ? IN ('run','paid') THEN COALESCE(run_at, ?) ELSE run_at END,
    paid_at=CASE WHEN ?='paid' THEN COALESCE(paid_at, ?) ELSE NULL END WHERE organization_id=? AND id=?`)
    .run(status, now, status, now, status, now, orgId, batchId));
}

/** Works a draft out again: from everything due by its cut-off, or a run of chosen earnings from those only. Answers with what the run keeps about its choice. */
async function rebuildDraftPayrollBatch(orgId: string, batch: JsonObject, routes?: PayeeRoutes, skipEntryIds?: Set<string>, mayPay?: MayPay) {
  return (await getPayrollDatabase().transaction(async () => {
  const schedule = (await readPayrollSchedule(orgId, cleanText(batch.schedule_id)));
  const runType = cleanText(batch.run_type || asObject(batch.metadata).run_type || "regular");
  const regularOccurrence = runType === "off_cycle" ? null : payrollOccurrence(schedule, cleanText(batch.pay_date));
  if (runType !== "off_cycle" && !regularOccurrence) throw badRequest("payroll_date_not_scheduled", "This date is no longer a pay day on its schedule.");
  const cutoffAt = runType === "off_cycle"
    ? scheduleDayEnd(schedule, cleanText(batch.period_end))
    : cleanText(regularOccurrence?.cutoff_at);
  return (await withPayrollTransaction(async (db) => {
    (await db.prepare("DELETE FROM payroll_allocations WHERE organization_id=? AND batch_id=?").run(orgId, cleanText(batch.id)));
    (await db.prepare("DELETE FROM payroll_batch_items WHERE organization_id=? AND batch_id=?").run(orgId, cleanText(batch.id)));
    const kept = asObject(batch.metadata).chosen_entry_ids, chosen = asArray(kept).length || (runType === "off_cycle" && kept === undefined) ? await chosenRunEntries(orgId, batch, schedule.id, skipEntryIds) : null;
    const groups = new Map<string, JsonObject[]>();
    for (const entry of chosen ? chosen.entries : (await listAllPayrollLedgerEntries(orgId, { schedule_id: schedule.id, state: "accrued", eligible_through: cutoffAt, open_only: true }))
      .filter((row) => !skipEntryIds?.has(cleanText(row.id)))) {
      const payee = entryPayee(entry);
      const key = `${payee.type}:${payee.id}`;
      groups.set(key, [...(groups.get(key) || []), entry]);
    }
    let employeeTotal = 0;
    let subcontractorTotal = 0;
    let itemCount = 0;
    const caps = clawbackCaps(orgId);
    for (const group of groups.values()) {
      const item = (await insertBatchItem(db, orgId, cleanText(batch.id), group, schedule, caps, cleanText(batch.pay_date), routes));
      if (!item) continue;
      mayPay?.(entryPayee(group[0]!));
      itemCount += 1;
      if (item.worker_type === "employee") employeeTotal += item.net_cents;
      else subcontractorTotal += item.net_cents;
    }
    if (!itemCount) throw badRequest("payroll_batch_empty", chosen ? "Nothing chosen for this pay run is left to pay." : "No accrued positive earnings remain eligible for this payroll run.");
    (await db.prepare(`UPDATE payroll_batches SET status='draft', total_cents=?, employee_total_cents=?, subcontractor_total_cents=?,
      run_at=NULL, paid_at=NULL, revision=revision+1, updated_at=? WHERE organization_id=? AND id=?`)
      .run(employeeTotal + subcontractorTotal, employeeTotal, subcontractorTotal, nowIso(), orgId, cleanText(batch.id)));
    return chosen ? chosen.selection as JsonObject : runSelection(asObject(batch.metadata));
  }, orgId));

  }, orgId));
}

export async function patchPayrollBatchItem(orgId: string, batchId: string, itemId: string, input: JsonObject) {
  return (await getPayrollDatabase().transaction(async () => {
  const batch = (await readPayrollBatch(orgId, batchId));
  if (["void", "paid"].includes(cleanText(batch.status))) throw badRequest("payroll_batch_locked", "This pay run can no longer be changed.");
  await assertReadyToPay(orgId, asObject(batch.approval || asObject(batch.metadata).approval));
  const current = (await readPayrollBatchItem(orgId, batchId, itemId));
  if (cleanText(current.status) === "paid") throw badRequest("payroll_item_paid", "This person is already paid here, so it cannot be changed.");
  assertNoReimbursementPaidElsewhere(current);
  const nextStatus = cleanText(input.status) === "paid" ? "paid" : "run";
  (await withPayrollTransaction(async (db) => {
    const now = nowIso();
    (await db.prepare(`UPDATE payroll_batch_items SET status=?, payment_reference=?, metadata_json=?, revision=revision+1, updated_at=?,
      run_at=COALESCE(run_at, ?), paid_at=CASE WHEN ?='paid' THEN COALESCE(paid_at, ?) ELSE paid_at END
      WHERE organization_id=? AND batch_id=? AND id=?`)
      .run(nextStatus, cleanText(input.payment_reference || current.payment_reference), JSON.stringify({ ...asObject(current.metadata), ...asObject(input.metadata) }),
        now, now, nextStatus, now, orgId, batchId, itemId));
    (await syncBatchStatus(db, orgId, batchId));
  }, orgId));
  return (await readPayrollBatch(orgId, batchId));

  }, orgId));
}

/**
 * Whether a pay run may be marked run or paid. With approval required (the organization's payroll setting, on by
 * default) its named approvers must approve and someone must make it final. With approval turned off it may be marked
 * run or paid from a draft, unless someone asked for an approval that is still waiting or was rejected.
 */
async function assertReadyToPay(orgId: string, approval: JsonObject) {
  const status = cleanText(approval.status);
  if (status === "finalized") return;
  if (!(await readPayrollSettings(orgId)).approval_required) {
    if (status === "pending") throw badRequest("payroll_approval_pending", "Someone was asked to approve this pay run. Wait for them, or reopen it.");
    if (status === "rejected") throw badRequest("payroll_approval_rejected", "This pay run was rejected. Reopen it to fix it first.");
    return;
  }
  if (!Object.keys(approval).length) return;
  throw badRequest("payroll_batch_not_finalized", "This pay run has to be approved before it can be marked submitted or paid.");
}

export async function applyPayrollBatchAction(orgId: string, batchId: string, input: JsonObject, routes?: PayeeRoutes, skipEntryIds?: Set<string>, mayPay?: MayPay) {
  return (await getPayrollDatabase().transaction(async () => {
  const batch = (await readPayrollBatch(orgId, batchId));
  const action = cleanText(input.action);
  const actor = asObject(input.actor);
  const actorUserId = cleanText(actor.user_id || input.actor_user_id);
  const actorName = cleanText(actor.name || actor.email || actorUserId);
  const approval = asObject(batch.approval || asObject(batch.metadata).approval);
  if (["submit_approval", "approve", "reject", "finalize", "reopen"].includes(action)) {
    if (cleanText(batch.status) === "paid") throw badRequest("paid_payroll_batch_locked", "This pay run is paid, so it cannot be reopened.");
    if (action === "reopen" && asArray(batch.items).map(asObject).some((item) => cleanText(item.status) === "paid")) {
      throw badRequest("partially_paid_payroll_batch_locked", "Someone in this pay run is already paid, so it cannot be worked out again. Pay what is missing in an extra pay run.");
    }
    const now = nowIso();
    let next: JsonObject = { ...approval }, selection = runSelection(asObject(batch.metadata));
    if (action === "submit_approval") {
      const requested = asArray(input.approvers).map(asObject).map((entry) => ({
        user_id: cleanText(entry.user_id), name: cleanText(entry.name || entry.user_id)
      })).filter((entry) => entry.user_id);
      if (!requested.length) throw badRequest("payroll_approver_required", "Choose who should approve it.");
      next = { status: "pending", requested_approvers: requested, decisions: [], submitted_by: { user_id: actorUserId, name: actorName }, submitted_at: now };
    } else if (action === "approve" || action === "reject") {
      if (cleanText(approval.status) !== "pending") throw badRequest("payroll_approval_not_pending", "This pay run is not waiting for approval.");
      const requested = asArray(approval.requested_approvers).map(asObject);
      if (!requested.some((entry) => cleanText(entry.user_id) === actorUserId)) {
        throw badRequest("payroll_approver_not_named", "Only someone who was asked to approve this pay run can decide it.");
      }
      const decisions = asArray(approval.decisions).map(asObject).filter((entry) => cleanText(entry.user_id) !== actorUserId);
      decisions.push({ user_id: actorUserId, name: actorName, decision: action === "approve" ? "approved" : "rejected", note: cleanText(input.note), decided_at: now });
      const approvedIds = new Set(decisions.filter((entry) => cleanText(entry.decision) === "approved").map((entry) => cleanText(entry.user_id)));
      next = { ...approval, decisions, status: action === "reject" ? "rejected" : requested.every((entry) => approvedIds.has(cleanText(entry.user_id))) ? "approved" : "pending" };
    } else if (action === "finalize") {
      if (cleanText(approval.status) !== "approved") throw badRequest("payroll_approval_incomplete", "Everyone who was asked has to approve this pay run first.");
      next = { ...approval, status: "finalized", finalized_by: { user_id: actorUserId, name: actorName }, finalized_at: now };
    } else {
      next = { status: "draft", reopened_by: { user_id: actorUserId, name: actorName }, reopened_at: now, note: cleanText(input.note), prior: approval };
      selection = (await rebuildDraftPayrollBatch(orgId, batch, routes, skipEntryIds, mayPay));
    }
    const metadata = { ...asObject(batch.metadata), ...asObject(input.metadata), run_type: batch.run_type, ...selection, approval: next };
    (await getPayrollDatabase().prepare("UPDATE payroll_batches SET metadata_json=?, revision=revision+1, updated_at=? WHERE organization_id=? AND id=?")
      .run(JSON.stringify(metadata), now, orgId, batchId));
    return (await readPayrollBatch(orgId, batchId));
  }
  if (action === "void") {
    if (batch.items.some((item: JsonObject) => cleanText(item.status) === "paid")) {
      throw badRequest("paid_payroll_batch_cannot_void", "Someone in this pay run is already paid, so it cannot be voided. Add a correction for the person instead.");
    }
    const now = nowIso();
    (await getPayrollDatabase().prepare("UPDATE payroll_batches SET status='void', voided_at=?, updated_at=?, revision=revision+1 WHERE organization_id=? AND id=?")
      .run(now, now, orgId, batchId));
    return (await readPayrollBatch(orgId, batchId));
  }
  if (!["run", "paid"].includes(action)) throw badRequest("invalid_payroll_batch_action", "Choose a step this pay run can take.");
  await assertReadyToPay(orgId, approval);
  if (cleanText(batch.status) === "void") throw badRequest("payroll_batch_void", "This pay run was voided, so it cannot be changed.");
  asArray(batch.items).map(asObject).filter((item) => cleanText(item.status) !== "paid").forEach(assertNoReimbursementPaidElsewhere);
  (await withPayrollTransaction(async (db) => {
    const now = nowIso();
    // A bill (a payee paid through payables) is entered by the run and paid when its payable is (`payables.ts`), so
    // marking the run paid enters it rather than calling it paid. An item's own metadata (how it is paid) is kept.
    for (const item of asArray(batch.items).map(asObject).filter((row) => cleanText(row.status) !== "paid")) {
      const status = action === "paid" && isBillItem(item) ? "run" : action;
      (await db.prepare(`UPDATE payroll_batch_items SET status=?, payment_reference=CASE WHEN ?<>'' THEN ? ELSE payment_reference END,
        metadata_json=?, revision=revision+1, updated_at=?, run_at=COALESCE(run_at, ?),
        paid_at=CASE WHEN ?='paid' THEN COALESCE(paid_at, ?) ELSE paid_at END
        WHERE organization_id=? AND batch_id=? AND id=? AND status<>'paid'`)
        .run(status, status === "paid" ? cleanText(input.payment_reference) : "", cleanText(input.payment_reference),
          JSON.stringify({ ...asObject(item.metadata), ...asObject(input.metadata) }), now, now, status, now, orgId, batchId, cleanText(item.id)));
    }
    (await syncBatchStatus(db, orgId, batchId));
  }, orgId));
  const updated = (await readPayrollBatch(orgId, batchId));
  // Org-scoped: payroll batches are not tied to a single project.
  await publishPayrollWorkEvent({
    organization_id: orgId,
    branch_id: "default",
    type: action === "paid" ? "payroll.batch.paid" : "payroll.batch.run",
    idempotency_key: `payroll.batch.${action}:${batchId}`,
    payload: {
      batch_id: batchId,
      status: cleanText(updated.status),
      pay_date: cleanText(updated.pay_date),
      total_cents: Math.round(Number(updated.total_cents || 0)),
      employee_total_cents: Math.round(Number(updated.employee_total_cents || 0)),
      subcontractor_total_cents: Math.round(Number(updated.subcontractor_total_cents || 0))
    },
    context: { actor_user_id: cleanText(input.actor_user_id) }
  });
  return updated;

  }, orgId));
}

/**
 * A reimbursement this item pays was paid in payables after the run was drafted (`payables.ts`). Paying the item too
 * would pay it twice, so the item cannot be marked entered or paid until the run is reopened, which works it out
 * again without that reimbursement.
 */
function assertNoReimbursementPaidElsewhere(item: JsonObject) {
  const held = asArray(asObject(item.metadata).reimbursement_paid_in_payables).map(asObject);
  if (!held.length) return;
  throw badRequest("payroll_reimbursement_paid_in_payables", `${cleanText(asObject(item.payee).name) || "Someone"}'s reimbursement in this pay run was already paid in payables. Reopen the pay run so it is worked out again without it, then pay it.`, { entry_ids: held.map((row) => cleanText(row.ledger_entry_id)) });
}

/**
 * Marks every unpaid item that pays this ledger entry as holding a reimbursement paid in payables (see above). Returns
 * how many items were marked; an item already marked for the entry is left as it is, so this can run any number of times.
 */
export async function holdItemsForReimbursementPaidElsewhere(orgId: string, entryId: string, note: JsonObject) {
  return (await withPayrollTransaction(async (db) => {
    const rows = (await db.prepare(`SELECT i.id, i.batch_id, i.status, i.metadata_json FROM payroll_allocations a
      JOIN payroll_batches b ON b.id=a.batch_id JOIN payroll_batch_items i ON i.id=a.batch_item_id
      WHERE a.organization_id=? AND a.ledger_entry_id=? AND b.status<>'void'`).all(orgId, entryId)).map(asObject);
    let held = 0;
    for (const row of rows.filter((value) => cleanText(value.status) !== "paid")) {
      let metadata: JsonObject = {};
      try { metadata = asObject(JSON.parse(cleanText(row.metadata_json) || "{}")); } catch { metadata = {}; }
      const list = asArray(metadata.reimbursement_paid_in_payables).map(asObject);
      if (list.some((value) => cleanText(value.ledger_entry_id) === entryId)) continue;
      await db.prepare("UPDATE payroll_batch_items SET metadata_json=?, revision=revision+1, updated_at=? WHERE organization_id=? AND id=?")
        .run(JSON.stringify({ ...metadata, reimbursement_paid_in_payables: [...list, { ...note, ledger_entry_id: entryId, held_at: nowIso() }] }), nowIso(), orgId, cleanText(row.id));
      held++;
    }
    return held;
  }, orgId));
}

/**
 * A bill of a pay run was paid in payables (`payables.ts`). The item is marked paid once, with what paid it kept under
 * `metadata.settlement`. Its ledger entries are already allocated to it, so they now count as paid everywhere and no
 * later run includes them; nothing posted is edited. A second report of the same payment changes nothing.
 */
export async function recordBillPaid(orgId: string, batchId: string, itemId: string, settlement: JsonObject) {
  return (await getPayrollDatabase().transaction(async () => {
    const batch = (await readPayrollBatch(orgId, batchId));
    if (cleanText(batch.status) === "void") return { changed: false, batch };
    const item = (await readPayrollBatchItem(orgId, batchId, itemId));
    if (cleanText(item.status) === "paid") return { changed: false, batch };
    const now = nowIso();
    const paidAt = cleanText(settlement.paid_at) || now;
    (await withPayrollTransaction(async (db) => {
      (await db.prepare(`UPDATE payroll_batch_items SET status='paid', payment_reference=CASE WHEN ?<>'' THEN ? ELSE payment_reference END,
        metadata_json=?, revision=revision+1, updated_at=?, run_at=COALESCE(run_at, ?), paid_at=?
        WHERE organization_id=? AND batch_id=? AND id=? AND status<>'paid'`)
        .run(cleanText(settlement.reference), cleanText(settlement.reference),
          JSON.stringify({ ...asObject(item.metadata), settlement: { ...settlement, paid_at: paidAt, recorded_at: now } }),
          now, now, paidAt, orgId, batchId, itemId));
      (await syncBatchStatus(db, orgId, batchId));
    }, orgId));
    return { changed: true, batch: (await readPayrollBatch(orgId, batchId)) };
  }, orgId));
}
