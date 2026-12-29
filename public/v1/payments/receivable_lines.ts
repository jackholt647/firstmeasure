import { listDocuments, type JsonObject } from "../platform/storage.js";
import { resolveOrganizationTimezone, zonedParts } from "../platform/timezone.js";
import { listCredits } from "./credits.js";
import { cents, list, object, text, view } from "./project_money.js";
import { isRetainage } from "./retainage.js";
import {
  invoiceDueCents, PAYMENT_ALLOCATION_COLLECTION, PAYMENT_INVOICE_COLLECTION, PAYMENT_OBLIGATION_COLLECTION, PAYMENT_SCHEDULE_COLLECTION,
  PAYMENT_TRANSACTION_COLLECTION, refundCounts
} from "./storage.js";

/**
 * What customers were charged and how it was settled, dated by the organization's calendar: the one reading behind
 * customer statements and the sales tax report (docs/architecture/payments.md). Read-only.
 */
export type Settlement = { date: string; amount_cents: number; kind: "payment" | "refund" | "credit"; record_id: string };
export type Charge = {
  type: "invoice" | "payment_due"; id: string; label: string; date: string; due_date: string; project_id: string; branch_id: string;
  amount_cents: number; retained_cents: number; invoice: JsonObject | null; settlements: Settlement[];
};
export type MoneyMovement = { type: "payment" | "refund" | "credit" | "writeoff"; id: string; date: string; amount_cents: number; project_id: string; branch_id: string; method: string };
export type Receivables = { charges: Charge[]; movements: MoneyMovement[]; today: string };

const RECEIVED = new Set(["settled", "partially_refunded", "refunded"]);
const invoiceNumber = (invoice: JsonObject) => text(invoice.invoice_number) || "Invoice";

/** Turns stored times into days on the organization's calendar; a day stored as midnight UTC stays that day. */
export async function organizationCalendar(orgId: string) {
  const timezone = await resolveOrganizationTimezone(orgId, "default").catch(() => "UTC");
  const dayOf = (value: unknown) => {
    const raw = text(value);
    if (/^\d{4}-\d{2}-\d{2}(T00:00(:00(\.0+)?)?Z)?$/.test(raw)) return raw.slice(0, 10);
    const at = Date.parse(raw);
    if (!Number.isFinite(at)) return "";
    const parts = zonedParts(new Date(at), timezone);
    return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  };
  return { timezone, dayOf, today: dayOf(new Date().toISOString()) };
}

export async function readReceivables(orgId: string, include: (projectId: string) => boolean): Promise<Receivables> {
  const read = async (collection: Parameters<typeof listDocuments>[1]) => (await listDocuments(orgId, collection)).map(view).filter((row) => include(text(row.project_id)));
  const [{ dayOf, today }, obligations, invoices, allocations, transactions, schedules, credits] = await Promise.all([
    organizationCalendar(orgId), read(PAYMENT_OBLIGATION_COLLECTION), read(PAYMENT_INVOICE_COLLECTION), read(PAYMENT_ALLOCATION_COLLECTION),
    read(PAYMENT_TRANSACTION_COLLECTION), read(PAYMENT_SCHEDULE_COLLECTION), listCredits(orgId)
  ]);
  const movements: MoneyMovement[] = [], moved = new Map<string, MoneyMovement>();
  for (const payment of transactions) {
    const received = text(payment.direction) === "inbound" && text(payment.kind) !== "customer_refund" && RECEIVED.has(text(payment.status));
    if (!received && !refundCounts(payment)) continue;
    const movement: MoneyMovement = {
      type: received ? "payment" : "refund", id: text(payment.id), date: dayOf(payment.received_at || payment.settled_at || payment.created_at),
      amount_cents: cents(payment.amount_cents), project_id: text(payment.project_id), branch_id: text(payment.branch_id) || "default",
      method: text(object(payment.method).label || object(payment.method).type)
    };
    movements.push(movement); moved.set(movement.id, movement);
  }
  const settled = new Map<string, Settlement[]>();
  const settle = (obligationId: string, row: Settlement) => settled.set(obligationId, [...(settled.get(obligationId) || []), row]);
  for (const allocation of allocations) {
    const movement = moved.get(text(allocation.payment_id));
    if (!movement || text(allocation.status) === "reversed" || text(allocation.status) === "void") continue;
    settle(text(allocation.obligation_id), { date: movement.date, amount_cents: cents(allocation.amount_cents), kind: movement.type as "payment" | "refund", record_id: movement.id });
  }
  for (const credit of credits) {
    if (!include(text(credit.project_id)) || text(credit.status) === "void") continue;
    movements.push({ type: credit.kind === "writeoff" ? "writeoff" : "credit", id: text(credit.id), date: dayOf(credit.created_at), amount_cents: cents(credit.amount_cents), project_id: text(credit.project_id), branch_id: text(credit.branch_id) || "default", method: "" });
    for (const row of list(credit.applications).map(object)) settle(text(row.obligation_id), { date: dayOf(row.applied_at), amount_cents: cents(row.amount_cents), kind: "credit", record_id: text(credit.id) });
  }

  const charges: Charge[] = [], byId = new Map(obligations.map((row) => [text(row.id), row])), billed = new Set<string>();
  const byDate = (rows: Settlement[]) => [...rows].sort((a, b) => a.date.localeCompare(b.date));
  /** The first `amount` paid on something, and what came after it. */
  const splitAfter = (rows: Settlement[], amount: number): [Settlement[], Settlement[]] => {
    const before: Settlement[] = [], after: Settlement[] = [];
    let left = amount;
    for (const row of byDate(rows)) {
      const part = row.amount_cents > 0 ? Math.min(row.amount_cents, left) : 0;
      if (part > 0) before.push({ ...row, amount_cents: part });
      if (row.amount_cents !== part) after.push({ ...row, amount_cents: row.amount_cents - part });
      left -= part;
    }
    return [before, after];
  };
  const dueCharge = (obligation: JsonObject, amount: number, date: string, settlements: Settlement[]): Charge => ({
    type: "payment_due", id: text(obligation.id), label: text(obligation.label) || "Payment", date, due_date: dayOf(obligation.due_at) || date,
    project_id: text(obligation.project_id), branch_id: text(obligation.branch_id) || "default", amount_cents: amount, retained_cents: 0, invoice: null, settlements
  });
  const issued = invoices.filter((invoice) => text(invoice.status) !== "void" && text(invoice.portal_published_at))
    .sort((a, b) => text(a.issue_date).localeCompare(text(b.issue_date)) || text(a.created_at).localeCompare(text(b.created_at)));
  for (const invoice of issued) {
    const before = new Map(list(invoice.line_items).map(object).map((line) => [text(line.obligation_id), cents(line.paid_before_cents)] as const));
    const settlements: Settlement[] = [];
    for (const id of list(invoice.obligation_ids).map(text)) {
      if (billed.has(id)) continue;
      billed.add(id);
      const [earlier, own] = splitAfter(settled.get(id) || [], before.get(id) || 0), obligation = byId.get(id);
      settlements.push(...own);
      // Paid before it was invoiced: the invoice asks for the rest, so that part was its own charge.
      const paid = earlier.reduce((sum, row) => sum + row.amount_cents, 0);
      if (paid > 0 && obligation) charges.push({ ...dueCharge(obligation, paid, earlier[0]!.date, earlier), due_date: earlier[0]!.date });
    }
    charges.push({
      type: "invoice", id: text(invoice.id), label: invoiceNumber(invoice), date: dayOf(invoice.issue_date) || dayOf(invoice.created_at), due_date: dayOf(invoice.due_date) || dayOf(invoice.issue_date),
      project_id: text(invoice.project_id), branch_id: text(invoice.branch_id) || "default", amount_cents: invoiceDueCents(invoice), retained_cents: cents(invoice.retained_cents), invoice, settlements: byDate(settlements)
    });
  }
  const live = new Set(schedules.filter((row) => !["superseded", "void", "archived"].includes(text(row.status))).map((row) => text(row.id)));
  const voided = new Set(invoices.filter((invoice) => text(invoice.status) === "void").map((invoice) => text(invoice.id)));
  for (const obligation of obligations) {
    const id = text(obligation.id);
    if (billed.has(id) || text(obligation.direction || "inbound") !== "inbound") continue;
    const settlements = byDate(settled.get(id) || []), applied = Math.max(0, settlements.reduce((sum, row) => sum + row.amount_cents, 0));
    const stands = text(obligation.status) !== "void" && (!text(obligation.schedule_id) || live.has(text(obligation.schedule_id)));
    // Due by its schedule. One whose invoice was voided waits for its next invoice.
    const due = stands && !isRetainage(obligation) && !voided.has(text(object(obligation.metadata).invoice_id)) ? dayOf(obligation.due_at) : "";
    if (due && due <= today) {
      const early = settlements.filter((row) => row.date < due), ahead = Math.max(0, early.reduce((sum, row) => sum + row.amount_cents, 0));
      if (ahead > 0) charges.push({ ...dueCharge(obligation, ahead, early[0]!.date, early), due_date: early[0]!.date });
      const rest = cents(obligation.amount_cents) - ahead;
      if (rest > 0) charges.push(dueCharge(obligation, rest, due, ahead > 0 ? settlements.filter((row) => row.date >= due) : settlements));
    }
    // Paid ahead: only what was paid is on the account yet.
    else if (applied > 0) charges.push({ ...dueCharge(obligation, applied, settlements[0]!.date, settlements), due_date: settlements[0]!.date });
  }
  const order = (a: { date: string; id: string }, b: { date: string; id: string }) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
  return { charges: charges.sort(order), movements: movements.sort(order), today };
}
