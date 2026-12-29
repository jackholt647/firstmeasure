// The published actions for credits, retainage, statements, reminders, sales tax and vendor bills
// (payments/receivables-publication.ts): the same results as the routes, a repeat with the same key does nothing twice.
import assert from "node:assert/strict";
import test from "node:test";
import { moneyFixture, registerOwner, sessionClient, signedProject } from "./helpers/money-fixture.js";

moneyFixture("receivables-actions");

test("every receivables action runs as the person, and a repeated key does nothing twice", async () => {
  const client = sessionClient();
  const { orgId } = await registerOwner(client);
  await signedProject(client, orgId, "p_act", { deposit: 1000, final: 4000 });
  const invoke = async (action: string, values: Record<string, unknown> = {}, key = "") =>
    (await client.request("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, {
      action: `payments.${action}`, target: { scope: "organization", organizationId: orgId }, input: values, ...(key ? { idempotencyKey: key } : {})
    })).value;
  const base = `/v1/payments/organizations/${orgId}`;
  const obligations = (await client.request("GET", `${base}/projects/p_act/obligations`)).obligations as any[];
  const bill = async (label: string) => {
    const { invoice } = await client.request("POST", `${base}/projects/p_act/invoices`, { obligation_ids: [obligations.find((item) => item.label === label).id] });
    return (await client.request("POST", `${base}/invoices/${invoice.id}/mark-due`, {})).invoice;
  };

  // Credits.
  const deposit = await bill("Deposit");
  const made = await invoke("credit.create", { invoice_id: deposit.id, amount_cents: 10_000, reason: "Late start" }, "credit-1");
  await invoke("credit.create", { invoice_id: deposit.id, amount_cents: 10_000, reason: "Late start" }, "credit-1");
  assert.equal((await invoke("credits.list", { invoice_id: deposit.id })).count, 1);
  assert.equal((await client.request("GET", `${base}/invoices/${deposit.id}`)).invoice.balance_due_cents, 90_000);
  await invoke("credit.void", { credit_id: made.credit.id }, "void-1");
  const open = await invoke("credit.create", { project_id: "p_act", amount_cents: 5_000 }, "credit-2");
  assert.equal(open.credit.status, "open");
  assert.equal((await invoke("credit.apply", { credit_id: open.credit.id, invoice_id: deposit.id }, "apply-1")).credit.status, "applied");

  // Retainage.
  await invoke("retainage.set", { project_id: "p_act", retainage_percent: 10 }, "retain-1");
  await bill("Final Payment");
  assert.equal((await invoke("retainage.read", { project_id: "p_act" })).held_cents, 40_000);
  assert.equal((await invoke("retainage.release", { project_id: "p_act" }, "release-1")).invoice.balance_due_cents, 40_000);

  // Statement, tax, reminders.
  assert.equal((await invoke("statement.read", { project_id: "p_act" })).statement.closing_balance_cents, 495_000);
  assert.ok((await invoke("salesTax.report")).report);
  assert.equal((await invoke("reminders.read")).reminders.enabled, false);
  assert.equal((await invoke("reminders.save", { enabled: true, send_hour: 10 }, "remind-on")).reminders.enabled, true);
  assert.equal((await invoke("invoices.remind", { invoice_ids: ["nothing_here"] }, "remind-1")).results[0].reason, "not_found");

  // Vendor bills.
  const vendor = (await invoke("vendor.create", { name: "Northside Supply" }, "vendor-1")).vendor;
  assert.equal((await invoke("vendors.list", { q: "north" })).count, 1);
  const entered = (await invoke("bill.create", { vendor: { id: vendor.id }, amount_cents: 30_000, bill_number: "NS-1" }, "bill-1")).bill;
  assert.equal((await invoke("bill.create", { vendor: { id: vendor.id }, amount_cents: 30_000, bill_number: "NS-1" }, "bill-1")).bill.id, entered.id);
  assert.equal((await invoke("bill.update", { bill_id: entered.id, memo: "Nails" }, "bill-2")).bill.memo, "Nails");
  const paid = (await invoke("bill.pay", { bill_id: entered.id, amount_cents: 10_000 }, "pay-1")).bill;
  assert.equal(paid.open_cents, 20_000);
  assert.equal((await invoke("bills.list", { state: "partial" })).open_cents, 20_000);
  assert.equal((await invoke("bill.payment.undo", { bill_id: entered.id, payment_id: paid.payments[0].id }, "undo-1")).bill.open_cents, 30_000);
  await invoke("bill.void", { bill_id: entered.id }, "void-2");
  assert.equal((await invoke("bill.read", { bill_id: entered.id })).bill.state, "void");
});

test("apps and connected agents cannot give credits, and each action asks for its own permission", async () => {
  const { publishedActionPermission } = await import("../platform/publication/permission-bundles.js");
  const { appBlockedReason } = await import("../platform/publication/exposure.js");
  assert.match(String(appBlockedReason("payments.credit.create")), /done in Payments/);
  assert.equal(publishedActionPermission("payments.credit.create"), "refund_payments");
  assert.equal(publishedActionPermission("payments.bill.pay"), "manage_project_billing");
  assert.equal(publishedActionPermission("payments.reminders.save"), "manage_company_settings");
  assert.equal(publishedActionPermission("payments.statement.read"), "view_financials");
});
