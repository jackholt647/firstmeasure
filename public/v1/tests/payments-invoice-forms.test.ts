import assert from "node:assert/strict";
import { test } from "node:test";
import { boardMockMerchant, moneyFixture, registerOwner, sessionClient, signedProject } from "./helpers/money-fixture.js";

moneyFixture("payments-invoice-forms");

// What Financials' forms rest on: the invoice they show is the invoice they make, what a company needs of a recorded
// payment is asked of everyone, a refund says whether it is owed again, a schedule adds up to what was agreed.

const settings = (client: any, orgId: string, changes: unknown) => client.request("PATCH", `/v1/financials/organizations/${orgId}/company-settings`, changes);
const amounts = async (client: any, orgId: string, project: string) => (await client.request("GET", `/v1/payments/organizations/${orgId}/projects/${project}/obligations`)).obligations.filter((row: any) => row.status !== "void");

test("the invoice shown is the invoice made, once, with its number and the company's note", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "p_form", { deposit: 1_000, final: 3_000 });
  await settings(client, orgId, { invoices: { note: "Thank you for your business.", number_prefix: "R-", next_number: 2001 } });
  const [deposit] = await amounts(client, orgId, "p_form");
  const body = { obligation_ids: [deposit.id], line_items: [{ type: "payment", obligation_id: deposit.id }, { type: "manual", description: "Extra vent", amount_cents: 25_000 }], request_id: "form-1" };
  const shown = await client.request("POST", `${base}/projects/p_form/invoices/preview`, body);
  assert.deepEqual([shown.invoice.invoice_number, shown.invoice.total_cents, shown.invoice.notes], ["R-2001", 125_000, "Thank you for your business."]);
  assert.match(shown.wording.message, /R-2001/);
  assert.equal((await client.request("GET", `${base}/projects/p_form/invoices`)).invoices.length, 0, "looking saves nothing");
  const made = (await client.request("POST", `${base}/projects/p_form/invoices`, body)).invoice, again = (await client.request("POST", `${base}/projects/p_form/invoices`, body)).invoice;
  assert.equal(again.id, made.id, "one press, one invoice");
  assert.deepEqual([made.id, made.invoice_number, made.total_cents, made.notes], [shown.invoice.id, "R-2001", 125_000, "Thank you for your business."]);
  assert.match((await client.request("GET", `${base}/invoices/${made.id}/wording?kind=remind`)).message, /R-2001/);
});

test("the company's retainage is for projects started after it was set", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "p_before", { deposit: 0, final: 1_000 });
  await settings(client, orgId, { retainage: { percent: 5 } });
  await new Promise((done) => setTimeout(done, 20));
  await signedProject(client, orgId, "p_after", { deposit: 0, final: 1_000 });
  const preview = async (project: string) => { const rows = await amounts(client, orgId, project), row = rows.find((one: any) => one.amount_cents === 100_000); return (await client.request("POST", `${base}/projects/${project}/invoices/preview`, { obligation_ids: [row.id] })).invoice; };
  const before = await preview("p_before"), after = await preview("p_after");
  assert.deepEqual([before.retained_cents ?? 0, before.due_cents], [0, 100_000]);
  assert.deepEqual([after.retained_cents, after.retainage_percent, after.due_cents], [5_000, 5, 95_000]);
});

test("what a company needs of a check is asked of every way in", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "p_check", { deposit: 500, final: 500 });
  await settings(client, orgId, { record_payment: { required: { check: ["check_number", "payer"] } } });
  assert.deepEqual((await client.request("GET", `/v1/payments/organizations/${orgId}/cost-settings`)).record_payment.required.check, ["check_number", "payer"], "the form knows what to ask for");
  const payment = { project_id: "p_check", amount_cents: 1_000, method: { type: "check", recorded: true } };
  assert.equal(await client.refused("POST", `${base}/payments`, payment), "payment_details_needed");
  const recorded = await client.request("POST", `${base}/payments`, { ...payment, method: { ...payment.method, check_number: "2041" }, metadata: { payer: "Pat Customer" } }), one = `${base}/payments/${recorded.payment.id}`;
  assert.equal(await client.refused("PATCH", one, { check_number: "" }), "payment_details_needed", "and it cannot be emptied afterwards");
  await client.request("PATCH", one, { check_number: "2042", notes: "" });
});

test("a refund is owed again only when that is asked for", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await boardMockMerchant(client, orgId);
  const open = async (project: string, credit: boolean) => {
    await signedProject(client, orgId, project, { deposit: 1_000, final: 0 });
    const [deposit] = await amounts(client, orgId, project);
    const { invoice } = await client.request("POST", `${base}/projects/${project}/invoices`, { obligation_ids: [deposit.id] });
    await client.request("POST", `${base}/invoices/${invoice.id}/mark-due`, {});
    const { payment } = await client.request("POST", `${base}/payments`, { project_id: project, amount_cents: 100_000, method: { type: "check" }, allocations: [{ obligation_id: deposit.id, amount_cents: 100_000 }] });
    const refund = { id: `refund_${project}`, amount_cents: 25_000, method: { type: "check" }, ...(credit ? { credit_invoices: true } : {}) };
    await client.request("POST", `${base}/payments/${payment.id}/refunds`, refund);
    if (credit) await client.request("POST", `${base}/payments/${payment.id}/refunds`, refund);
    return (await client.request("GET", `${base}/invoices/${invoice.id}`)).invoice.balance_due_cents;
  };
  assert.equal(await open("p_again", false), 25_000);
  assert.equal(await open("p_let_go", true), 0, "credited once, however often it is sent");
});

test("a schedule is split, joined and dated, and always adds up to what was agreed", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  await signedProject(client, orgId, "p_plan", { deposit: 1_000, final: 3_000 });
  const [deposit, final] = await amounts(client, orgId, "p_plan"), put = `${base}/projects/p_plan/schedule`;
  await client.request("POST", `${base}/projects/p_plan/invoices`, { obligation_ids: [deposit.id] });
  assert.equal(await client.refused("PUT", put, { payments: [{ obligation_id: final.id, label: "Final", amount_cents: 200_000 }] }), "payment_schedule_total");
  assert.equal(await client.refused("PUT", put, { payments: [{ obligation_id: deposit.id, label: "Deposit", amount_cents: 300_000 }] }), "payment_schedule_changed", "what is invoiced stays as it is");
  const split = { request_id: "split-1", payments: [{ obligation_id: final.id, label: "Dry-in", amount_cents: 100_000, due_date: "2027-03-01" }, { label: "Final", amount_cents: 200_000 }] };
  await client.request("PUT", put, split);
  const now = await amounts(client, orgId, "p_plan");
  assert.deepEqual(now.map((row: any) => [row.label, row.amount_cents, String(row.due_at || "").slice(0, 10)]).sort(), [["Dry-in", 100_000, "2027-03-01"], ["Final", 200_000, ""], [deposit.label, 100_000, String(deposit.due_at || "").slice(0, 10)]].sort());
  const ids = now.filter((row: any) => row.id !== deposit.id).map((row: any) => row.id);
  await client.request("PUT", put, { payments: [{ obligation_id: ids[0], label: "All of it", amount_cents: 300_000 }] });
  assert.deepEqual((await amounts(client, orgId, "p_plan")).filter((row: any) => row.id !== deposit.id).map((row: any) => [row.label, row.amount_cents]), [["All of it", 300_000]]);
});
