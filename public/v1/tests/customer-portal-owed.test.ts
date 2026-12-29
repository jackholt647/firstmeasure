/**
 * What the customer portal asks for is what is still owed (docs/architecture/payments.md, "What a customer is asked for"):
 * a payment taken any other way counts, an amount billed on an invoice is asked for once, and a document never charges for
 * what was already paid.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { moneyFixture, payInvoice, registerOwner, sessionClient, type SessionClient } from "./helpers/money-fixture.js";

moneyFixture("portal-owed");

const contractId = (projectId: string) => `doc_contract_${projectId}`;

/** A project with a signed $5,000 contract: $1,000 at signing, $1,500 when work starts and the rest at the end. */
async function contracted(client: SessionClient, orgId: string, projectId: string) {
  await client.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, { data: { id: projectId, address: "8 Owed Way", title: "Owed" }, metadata: { kind: "platform_project" } });
  const { upsertDocument } = await import("../platform/storage.js");
  const { ensureReceivablesFromSchedule } = await import("../payments/storage.js");
  const id = contractId(projectId);
  await upsertDocument(orgId, "documents", { id, metadata: { kind: "document" }, data: {
    id, project_id: projectId, document_type: "proposal", title: "Contract", status: "signed",
    delivery: { public_token: `tok_${id}`, sent_at: "2026-10-20T12:00:00.000Z" }, params: { deposit_cents: 100_000 },
    output_defs: { payment: { type: "payment", label: "Deposit", required: true } }, outputs: {}
  } }, { replace: true });
  await ensureReceivablesFromSchedule(orgId, {
    project_id: projectId, source: { type: "document", id, snapshot_id: "snap_1" }, total_cents: 500_000, items: [
      { label: "Deposit", amount_cents: 100_000, payment_kind: "deposit", due_rule: "on_signature", due_at: "2026-10-20T12:00:00.000Z", grace_days: 1 },
      { label: "Work starts", amount_cents: 150_000, payment_kind: "progress", due_rule: "manual", due_at: "2099-01-01T12:00:00.000Z", grace_days: 1 },
      { label: "Final payment", amount_cents: 250_000, payment_kind: "final", due_rule: "project_completion", due_at: "", grace_days: 1 }
    ]
  } as never);
  const { portal } = await client.request("POST", `/v1/platform/organizations/${orgId}/projects/${projectId}/customer-portal`, {});
  const { obligations } = await client.request("GET", `/v1/payments/organizations/${orgId}/projects/${projectId}/obligations`);
  const owes = async () => {
    const payload = await client.request("GET", `/v1/platform/customer-portals/${portal.public_uuid}`);
    const asked = payload.resources.documents.filter((doc: any) => doc.payment_due).map((doc: any) => [doc.title, doc.payment_due.amount_cents]);
    const listed = payload.resources.payments.filter((item: any) => item.kind === "obligation").map((item: any) => [item.label, item.amount_remaining_cents, item.status, item.document_token]);
    return { asked, listed, documents: payload.resources.documents, payments: payload.resources.payments };
  };
  return { id, obligations: obligations as any[], owes, token: `tok_${id}` };
}

const check = (client: SessionClient, orgId: string, projectId: string, obligationId: string, cents: number) =>
  client.request("POST", `/v1/payments/organizations/${orgId}/payments`, { project_id: projectId, amount_cents: cents, method: { type: "check" }, allocations: [{ obligation_id: obligationId, amount_cents: cents }] });

/** What the document's Pay button would charge now, or why it refuses. */
async function priced(orgId: string, documentId: string) {
  const { documentPaymentDue } = await import("../documents/service.js");
  const { readDocumentInstance } = await import("../documents/storage.js");
  const document = await readDocumentInstance(orgId, documentId);
  return documentPaymentDue(orgId, documentId, document, document.params as never, {}).then((due) => due.amount_cents, (error) => error.code);
}

test("a deposit paid by check is not asked for again, and a part payment leaves the rest", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client, { platform: { documents: true, customer_portal: true }, documents: { payments: true }, customer_portal: { payments: true } }), projectId = "owed_deposit";
  const { id, obligations, owes, token } = await contracted(client, orgId, projectId);
  assert.deepEqual((await owes()).asked, [["Contract", 100_000]]);
  assert.deepEqual((await owes()).listed, [["Contract", 100_000, "overdue", token]], "the later payments are not due yet");

  await check(client, orgId, projectId, obligations[0].id, 40_000);
  assert.deepEqual((await owes()).asked, [["Contract", 60_000]]);
  assert.deepEqual((await owes()).listed, [["Contract", 60_000, "partial", token]]);
  assert.equal(await priced(orgId, id), 60_000, "the Pay button charges what is left");

  await check(client, orgId, projectId, obligations[0].id, 60_000);
  const after = await owes();
  assert.deepEqual([after.asked, after.listed], [[], []]);
  assert.equal(after.documents[0].customer_state.payment, "paid");
  assert.equal(await priced(orgId, id), "document_nothing_due", "and it never charges for it twice");
  assert.deepEqual(after.payments.map((item: any) => [item.kind, item.method]), [["payment", "check"], ["payment", "check"]]);
});

test("an amount on an invoice is asked for once, by its balance, before it is due too", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), projectId = "owed_invoice";
  const { id, obligations, owes } = await contracted(client, orgId, projectId);
  const { invoice } = await client.request("POST", `/v1/payments/organizations/${orgId}/projects/${projectId}/invoices`, { obligation_ids: [obligations[0].id, obligations[1].id] });
  const { upsertDocument } = await import("../platform/storage.js");
  const invoiceDocument = `doc_invoice_${invoice.id}`;
  await upsertDocument(orgId, "documents", { id: invoiceDocument, metadata: { kind: "document" }, data: {
    id: invoiceDocument, project_id: projectId, document_type: "invoice", title: "INV-1", status: "sent",
    delivery: { public_token: "tok_invoice", sent_at: "2026-10-21T12:00:00.000Z" }, params: { amount_due_cents: 250_000, billing: { obligation_ids: [], charges_cents: 250_000 } },
    metadata: { source_system: "payments", source_invoice_id: invoice.id }, param_defs: { account: { type: "object", source: "project_account" } }, output_defs: { payment: { type: "payment", label: "Payment" } }, outputs: {}
  } }, { replace: true });

  const billed = await owes();
  assert.deepEqual(billed.asked, [["INV-1", 250_000]], "the deposit is on the invoice, so the contract does not ask for it as well");
  assert.deepEqual(billed.listed.map((row: any[]) => [row[0], row[1], row[3]]), [["INV-1", 250_000, "tok_invoice"]]);
  assert.equal(billed.documents.find((doc: any) => doc.id === id).customer_state.payment, "none");

  await payInvoice(client, orgId, invoice, 120_000);
  assert.deepEqual((await owes()).asked, [["INV-1", 130_000]]);
  assert.equal(await priced(orgId, invoiceDocument), 130_000);
  assert.equal(await priced(orgId, id), "document_nothing_due", "the invoice's payment covered the deposit");

  await payInvoice(client, orgId, invoice, 130_000);
  const after = await owes();
  assert.deepEqual([after.asked, after.listed], [[], []]);
  assert.equal(await priced(orgId, invoiceDocument), "document_nothing_due");
});

test("a payment that became due with no invoice is listed, with nothing to press", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), projectId = "owed_due";
  const { obligations, owes } = await contracted(client, orgId, projectId);
  await check(client, orgId, projectId, obligations[0].id, 100_000);
  const { markPaymentObligationDue } = await import("../payments/storage.js");
  await markPaymentObligationDue(orgId, obligations[1].id, "2026-10-25", "", { userId: "system" } as never);
  assert.deepEqual((await owes()).listed, [["Work starts", 150_000, "overdue", ""]]);
});
