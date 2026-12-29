import { listDocuments, type JsonObject } from "../platform/storage.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { createCredit } from "./credits.js";
import { listProjectInvoices } from "./invoices.js";
import { cents, list, text, view } from "./project_money.js";
import { PAYMENT_ALLOCATION_COLLECTION } from "./storage.js";

/**
 * Money given back opens again what it had paid. Where the customer does not owe it any more (a lower price, a
 * mistake), the invoices it reopened are credited by the same amount. Safe to repeat: one credit per refund and invoice.
 */
export async function creditRefund(orgId: string, refund: JsonObject, reason: string, ctx: PlatformAuthContext) {
  const refundId = text(refund.id), taken = new Map<string, number>();
  for (const row of (await listDocuments(orgId, PAYMENT_ALLOCATION_COLLECTION)).map(view)) {
    const amount = Math.round(Number(row.amount_cents) || 0);
    if (text(row.payment_id) === refundId && amount < 0) taken.set(text(row.obligation_id), (taken.get(text(row.obligation_id)) || 0) - amount);
  }
  const credits: JsonObject[] = [];
  if (!taken.size) return credits;
  for (const invoice of await listProjectInvoices(orgId, text(refund.project_id))) {
    if (text(invoice.status) === "void" || !text(invoice.portal_published_at)) continue;
    const on = list(invoice.obligation_ids).map(text).filter((id) => taken.has(id)), amount = on.reduce((sum, id) => sum + taken.get(id)!, 0);
    if (!amount) continue;
    on.forEach((id) => taken.delete(id));
    const requestId = `refund:${refundId}:${text(invoice.id)}`, balance = cents(invoice.balance_due_cents);
    // Asked again after it was credited there is no balance left: the credit made then is answered.
    credits.push((await createCredit(orgId, { kind: "credit", invoice_id: text(invoice.id), amount_cents: balance ? Math.min(amount, balance) : amount, reason, request_id: requestId }, ctx, refundId)).credit);
  }
  return credits;
}
