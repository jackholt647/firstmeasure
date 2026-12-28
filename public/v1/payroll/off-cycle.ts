/**
 * Payments made outside a pay run. "We paid Sam $500 on the 10th" is recorded against the payee and the kind of
 * earning it was for, as one negative accrued ledger entry (subgroup `off_cycle`, `metadata.off_cycle_payment`). It
 * changes nothing already posted. The next pay run that pays the payee on the schedule of that kind takes it off
 * what they are paid (service.ts `planDeductions`), in full up to what that run pays them; what is left waits for
 * the run after. The earnings report counts it as paid (earnings.ts), so a payee's earned total is unchanged.
 *
 * A payment may name the back pay it settles (`entry_id`, a correction pay_review lists under `off_cycle`). It then pays
 * all of it, on the same schedule, so the run that would have paid the correction takes the payment off; while the
 * payment stands, the correction is no longer listed as waiting and cannot be paid again.
 *
 * A recorded payment that no pay run has taken off yet can be removed (the entry is voided, as any unused ledger
 * entry can be). Once a run has taken any of it off, it stays: correct it with an adjustment.
 */
import { z } from "zod";

import { readAssignee } from "../labor/assignees.js";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import { PAY_RULE_KINDS } from "./pay-rules.js";
import { correctionsPaidOutsideRuns, isOffCyclePayment, recordPayrollLedgerEntries } from "./service.js";
import { PAYROLL_PAYEE_TYPES, isoDateSchema } from "./schemas.js";
import {
  asObject, cleanText, generatedId, getPayrollDatabase, listAllPayrollLedgerEntries, nowIso, readPayrollLedgerEntry, voidPayrollLedgerEntry,
  type JsonObject
} from "./storage.js";

export const offCyclePaymentInputSchema = z.object({
  payee: z.object({ type: z.enum(PAYROLL_PAYEE_TYPES), id: z.string().trim().min(1).max(200) }).strict(),
  /** The kind of earning the payment was for. Its pay schedule is the run that takes it off. */
  kind: z.enum(PAY_RULE_KINDS),
  amount_cents: z.number().int().positive().max(100_000_000_00),
  /** The day it was paid. Not in the future. */
  paid_on: isoDateSchema,
  /** The back pay this payment settles: a ledger entry pay_review lists under `off_cycle`, for the whole amount left of it. */
  entry_id: z.string().trim().min(1).max(200).optional(),
  reference: z.string().trim().max(300).optional(),
  note: z.string().trim().max(1000).optional()
}).strict();
export type OffCyclePaymentInput = z.infer<typeof offCyclePaymentInputSchema>;

type Actor = { userId: string; name?: string };

/** The open back pay a payment says it settles, or a refusal. Called again under the payroll lock before the payment is written. */
async function backPayToSettle(orgId: string, input: OffCyclePaymentInput) {
  const entry = await readPayrollLedgerEntry(orgId, input.entry_id!).catch(() => null);
  const metadata = asObject(entry?.metadata), payee = asObject(entry?.payee);
  if (!entry || metadata.source !== "pay_rule" || metadata.off_cycle_requested !== true || cleanText(payee.type) !== input.payee.type || cleanText(payee.id) !== input.payee.id || entry.kind !== input.kind) {
    throw badRequest("off_cycle_back_pay_unknown", "That back pay is not this person's. Reload and choose it again.");
  }
  if ((await correctionsPaidOutsideRuns(orgId)).has(entry.id)) throw conflict("off_cycle_back_pay_paid", "This back pay is already recorded as paid. If that was a mistake, remove that payment first.");
  if (entry.state !== "accrued" || entry.remaining_cents <= 0) throw conflict("off_cycle_back_pay_closed", "This back pay is no longer waiting: a pay run already has it, or it was taken back.");
  if (entry.remaining_cents !== input.amount_cents) throw badRequest("off_cycle_back_pay_amount", `This back pay is ${(entry.remaining_cents / 100).toFixed(2)} ${entry.currency}. Record the payment for exactly that amount.`, { amount_cents: entry.remaining_cents });
  return entry;
}

export async function recordOffCyclePayment(orgId: string, value: unknown, actor: Actor) {
  const input = offCyclePaymentInputSchema.parse(value);
  // The last day it is anywhere: for someone ahead of UTC today has begun already.
  const today = new Date(Date.now() + 14 * 3600_000).toISOString().slice(0, 10);
  if (input.paid_on > today) throw badRequest("off_cycle_payment_future", "Record a payment once it has been made: the day it was paid cannot be in the future.");
  const found = await readAssignee(orgId, input.payee);
  if (!found) throw notFound("off_cycle_payee_not_found", "That payee was not found.");
  const classification = cleanText(asObject(found.record).worker_classification);
  const workerType = input.payee.type === "organization_connection" ? "subcontractor"
    : classification === "independent_contractor" || classification === "subcontractor" ? classification : "employee";
  const settles = input.entry_id ? await backPayToSettle(orgId, input) : null;
  const id = generatedId("offcycle");
  const recordedAt = nowIso();
  const [entry] = await recordPayrollLedgerEntries(orgId, [{
    payee: { type: input.payee.type, id: input.payee.id, name: found.name, worker_type: workerType as "employee" },
    kind: input.kind,
    // Taken off by the run that would have paid it, in its currency.
    ...(settles ? { schedule_id: settles.schedule_id, currency: settles.currency } : {}),
    subgroup: "off_cycle",
    state: "accrued",
    amount_cents: -input.amount_cents,
    worked_at: `${input.paid_on}T12:00:00.000Z`,
    completed_at: `${input.paid_on}T12:00:00.000Z`,
    eligible_at: `${input.paid_on}T00:00:00.000Z`,
    source_event_id: `off_cycle_payment:${id}`,
    source_trigger_id: "paid",
    description: `Paid outside a pay run on ${input.paid_on}${input.reference ? ` (${input.reference})` : ""}`,
    metadata: {
      off_cycle_payment: {
        id, paid_on: input.paid_on, amount_cents: input.amount_cents, kind: input.kind,
        ...(settles ? { entry_id: settles.id } : {}), reference: input.reference || "", note: input.note || "",
        recorded_by_user_id: actor.userId, recorded_by_name: cleanText(actor.name), recorded_at: recordedAt
      }
    }
  } as never], settles ? async () => { await backPayToSettle(orgId, input); } : undefined);
  return offCycleView(entry as JsonObject, []);
}

type Use = { batch_id: string; pay_date: string; status: string; applied_cents: number };

function offCycleView(entry: JsonObject, uses: Use[]) {
  const payment = asObject(asObject(entry.metadata).off_cycle_payment);
  const amount = Math.abs(Number(entry.amount_cents || 0));
  const removed = cleanText(entry.state) === "void";
  const subtracted = removed ? 0 : Math.abs(Number(entry.applied_cents || 0));
  return {
    id: cleanText(entry.id),
    payment_id: cleanText(payment.id),
    payee: asObject(entry.payee),
    kind: cleanText(entry.kind),
    schedule_id: cleanText(entry.schedule_id),
    currency: cleanText(entry.currency || "USD"),
    amount_cents: amount,
    /** Already taken off a pay run (draft or later). */
    subtracted_cents: subtracted,
    /** Still to be taken off the next run. */
    waiting_cents: removed ? 0 : amount - subtracted,
    status: removed ? "removed" : !subtracted ? "waiting" : subtracted < amount ? "partly_subtracted" : "subtracted",
    paid_on: cleanText(payment.paid_on),
    entry_id: cleanText(payment.entry_id),
    reference: cleanText(payment.reference),
    note: cleanText(payment.note),
    recorded_by_name: cleanText(payment.recorded_by_name),
    recorded_by_user_id: cleanText(payment.recorded_by_user_id),
    recorded_at: cleanText(payment.recorded_at),
    removed_at: cleanText(entry.voided_at),
    runs: uses.map((use) => ({ ...use, applied_cents: Math.abs(use.applied_cents) }))
  };
}

/** Every recorded off-cycle payment, newest first, with how much of it pay runs have taken off and which runs. */
export async function listOffCyclePayments(orgId: string, options: { payee_type?: string; payee_id?: string; include_removed?: boolean } = {}) {
  const entries = (await listAllPayrollLedgerEntries(orgId, {
    subgroup: "off_cycle",
    ...(options.payee_id ? { payee_id: options.payee_id, payee_type: options.payee_type || "organization_user" } : {})
  })).filter((entry) => Object.keys(asObject(asObject(entry.metadata).off_cycle_payment)).length && (options.include_removed || cleanText(entry.state) !== "void"));
  const uses = new Map<string, Use[]>();
  if (entries.length) {
    const ids = entries.map((entry) => cleanText(entry.id));
    const rows = await getPayrollDatabase().prepare(`SELECT a.ledger_entry_id, a.batch_id, a.applied_cents, b.pay_date, b.status
      FROM payroll_allocations a JOIN payroll_batches b ON b.id=a.batch_id
      WHERE a.organization_id=? AND b.status<>'void' AND a.ledger_entry_id IN (${ids.map(() => "?").join(",")}) ORDER BY b.pay_date`).all(orgId, ...ids);
    for (const row of rows.map(asObject)) {
      const key = cleanText(row.ledger_entry_id);
      uses.set(key, [...(uses.get(key) || []), { batch_id: cleanText(row.batch_id), pay_date: cleanText(row.pay_date), status: cleanText(row.status), applied_cents: Number(row.applied_cents || 0) }]);
    }
  }
  return entries.map((entry) => offCycleView(entry, uses.get(cleanText(entry.id)) || []))
    .sort((left, right) => right.paid_on.localeCompare(left.paid_on) || right.recorded_at.localeCompare(left.recorded_at));
}

export async function readOffCyclePayment(orgId: string, entryId: string) {
  const entry = await readPayrollLedgerEntry(orgId, entryId);
  if (!isOffCyclePayment(entry)) throw notFound("off_cycle_payment_not_found", "That payment is no longer there. Reload the page.");
  return entry;
}

/** Removes a recorded payment no pay run has taken off yet. */
export async function removeOffCyclePayment(orgId: string, entryId: string, actor: Actor) {
  const entry = await readOffCyclePayment(orgId, entryId);
  if (cleanText(entry.state) === "void") return offCycleView(entry, []);
  if (Number(entry.applied_cents || 0) !== 0) {
    throw conflict("off_cycle_payment_used", "A pay run has already taken this payment off, so it cannot be removed. Add a correction for the person instead.");
  }
  const removed = await voidPayrollLedgerEntry(orgId, entryId, { off_cycle_payment_removed: { by_user_id: actor.userId, by_name: cleanText(actor.name), at: nowIso() } });
  return offCycleView(removed, []);
}
