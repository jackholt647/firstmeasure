import { createHash } from "node:crypto";
import { z } from "zod";

import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest } from "../platform/errors.js";
import { listDocuments, type JsonObject } from "../platform/storage.js";
import { cents, changeObligation, day, list, object, text, view, withProjectMoneyLock } from "./project_money.js";
import { isRetainage } from "./retainage.js";
import { deriveObligationStatus, dueMoment, listProjectObligations, PAYMENT_INVOICE_COLLECTION, patchProjectFinancialRefs, recordPaymentEvent, saveObligation } from "./storage.js";

/**
 * When the customer pays what was agreed (docs/architecture/payments.md, "Changing a schedule"). The payments nobody has
 * invoiced or paid can be split, joined, renamed, given other amounts and dates. What they add up to stays: that is the
 * agreement's, changed only by a new one or a change order.
 */
const id = z.string().trim().min(1).max(200);
export const rescheduleSchema = z.object({
  payments: z.array(z.object({ obligation_id: id.optional(), label: z.string().trim().min(1).max(300), amount_cents: z.number().int().min(1).max(1_000_000_000), due_date: z.string().trim().max(40).optional() }).strict()).min(1).max(40),
  request_id: id.optional()
}).strict();

const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value / 100);

/** The payments of a project that can still be changed. */
export async function openSchedule(orgId: string, projectId: string): Promise<JsonObject[]> {
  const [obligations, invoices] = await Promise.all([listProjectObligations(orgId, projectId), listDocuments(orgId, PAYMENT_INVOICE_COLLECTION)]);
  const billed = new Set(invoices.map(view).filter((invoice) => text(invoice.project_id) === projectId && text(invoice.status) !== "void").flatMap((invoice) => list(invoice.obligation_ids).map(text)));
  return obligations.map(object).filter((row) => text(row.direction || "inbound") !== "outbound" && deriveObligationStatus(row) !== "void" && !isRetainage(row) && !billed.has(text(row.id)) && !cents(row.allocated_cents) && cents(row.amount_cents) > 0);
}

export async function reschedule(orgId: string, projectId: string, input: z.infer<typeof rescheduleSchema>, ctx: PlatformAuthContext) {
  return withProjectMoneyLock(orgId, projectId, async () => {
    const open = await openSchedule(orgId, projectId), known = new Map(open.map((row) => [text(row.id), row])), sum = (rows: JsonObject[]) => rows.reduce((total, row) => total + cents(row.amount_cents), 0);
    if (!open.length) throw badRequest("payment_schedule_closed", "Every payment is invoiced or paid already.");
    const kept = input.payments.map((row) => text(row.obligation_id)).filter(Boolean);
    if (kept.some((key) => !known.has(key)) || new Set(kept).size !== kept.length) throw badRequest("payment_schedule_changed", "The schedule changed in the meantime. Open it again.");
    if (input.payments.some((row) => text(row.due_date) && !day(row.due_date))) throw badRequest("invalid_due_at", "Choose a valid due date.");
    const agreed = sum(open), given = sum(input.payments);
    if (given !== agreed) throw badRequest("payment_schedule_total", `These payments add up to ${money(given)}. ${money(agreed)} was agreed.`, { agreed_cents: agreed, given_cents: given });
    const now = new Date().toISOString(), seed = text(input.request_id) || now, last = open.at(-1)!;
    const dates = (due: string | undefined, before: JsonObject) => due === undefined || day(due) === day(before.due_at) ? {} : day(due) ? { due_at: dueMoment(day(due)), due_rule: "on_date" } : { due_at: "", due_rule: "manual" };
    // New ones first, so what is agreed is never short while this is under way.
    for (const [index, row] of input.payments.entries()) {
      if (row.obligation_id) continue;
      const { revision: _revision, recognition: _recognition, amount_expression: _expression, ...like } = last;
      await saveObligation(orgId, {
        ...like, id: `payment_obligation_${createHash("sha256").update(`${projectId}\u0000${seed}\u0000${index}`).digest("hex").slice(0, 24)}`, label: row.label, amount_cents: row.amount_cents, kind: "progress", sequence: Number(last.sequence || 0) + index + 1,
        due_at: "", due_rule: "manual", ...dates(row.due_date ?? "", {}), allocated_cents: 0, refunded_cents: 0, credited_cents: 0, credits: {}, created_at: now, created_by_user_id: ctx.userId
      });
    }
    for (const row of input.payments) if (row.obligation_id) await changeObligation(orgId, row.obligation_id, (current) => {
      const { amount_expression: _expression, ...fixed } = current, changed = row.amount_cents !== cents(current.amount_cents), next = dates(row.due_date, current);
      return !changed && row.label === text(current.label) && !Object.keys(next).length ? null : { ...(changed ? fixed : current), label: row.label, amount_cents: row.amount_cents, ...next, updated_by_user_id: ctx.userId };
    });
    for (const row of open) if (!kept.includes(text(row.id))) await changeObligation(orgId, text(row.id), (current) => ({ ...current, status: "void", void_reason: "rescheduled", updated_by_user_id: ctx.userId }));
    await recordPaymentEvent(orgId, "payment_schedule.changed", { project_id: projectId, payments: input.payments.length, agreed_cents: agreed }, ctx);
    await patchProjectFinancialRefs(orgId, projectId);
    return { payments: await openSchedule(orgId, projectId), agreed_cents: agreed };
  });
}
