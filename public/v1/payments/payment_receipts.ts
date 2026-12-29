import { renderTemplatedArtifact } from "../documents/artifacts.js";
import type { JsonObject } from "../platform/storage.js";
import { listDocuments } from "../platform/storage.js";
import { cents, list, text, view } from "./project_money.js";
import { PAYMENT_ALLOCATION_COLLECTION, PAYMENT_INVOICE_COLLECTION, readPayment } from "./storage.js";

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

/** The invoices a payment paid, by number, as the receipt names them. */
async function paidFor(orgId: string, paymentId: string) {
  const [allocations, invoices] = await Promise.all([listDocuments(orgId, PAYMENT_ALLOCATION_COLLECTION), listDocuments(orgId, PAYMENT_INVOICE_COLLECTION)]);
  const paid = new Set(allocations.map(view).filter((row) => text(row.payment_id) === paymentId && cents(row.amount_cents) > 0 && !["void", "reversed"].includes(text(row.status))).map((row) => text(row.obligation_id)));
  return invoices.map(view).filter((invoice) => text(invoice.status) !== "void" && list(invoice.obligation_ids).some((id) => paid.has(text(id)))).map((invoice) => text(invoice.invoice_number)).filter(Boolean).sort().join(", ");
}

/** What is said under the amount: nothing about one that simply arrived. */
function standing(payment: JsonObject) {
  const status = cleanText(payment.status).replace(/_/g, " "), refunded = cents(payment.refunded_cents);
  if (refunded > 0) return `Refunded ${(refunded / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })}`;
  return !status || status === "settled" ? "" : status.charAt(0).toUpperCase() + status.slice(1);
}

export async function renderPaymentReceiptPdf(orgId: string, paymentId: string, actorUserId = "system_payment_receipt") {
  const payment = await readPayment(orgId, paymentId);
  const suffix = cleanText(payment.id).slice(-10).toUpperCase() || "PAYMENT";
  const receiptNumber = `RCPT-${suffix}`;
  const method = asObject(payment.method);
  const rendered = await renderTemplatedArtifact({
    orgId,
    documentId: `doc_payment_receipt_${cleanText(payment.id)}`,
    documentType: "payment_receipt",
    templateId: "tpl_payment_receipt_default",
    projectId: cleanText(payment.project_id),
    branchId: cleanText(payment.branch_id || "default"),
    actorUserId,
    title: `Payment Receipt ${receiptNumber}`,
    fileName: `payment-receipt-${suffix.toLowerCase()}.pdf`,
    params: {
      customer: asObject(payment.contact_ref),
      receipt_number: receiptNumber,
      payment_date: cleanText(payment.received_at || payment.settled_at || payment.created_at),
      amount_cents: Math.max(0, Math.round(Number(payment.amount_cents || 0))),
      payment_method: cleanText(method.label) || (cleanText(method.type) || "payment").replace(/_/g, " ").replace(/^./, (first) => first.toUpperCase()),
      status: standing(payment),
      paid_for: await paidFor(orgId, paymentId)
    },
    metadata: { source_system: "payments", source_payment_id: cleanText(payment.id) }
  });
  return { ...rendered, contentType: "application/pdf", payment };
}
