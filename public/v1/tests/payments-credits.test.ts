// Credits, write-offs and refunds from published actions (docs/architecture/payments.md).
import assert from "node:assert/strict";
import test from "node:test";
import { boardMockMerchant, moneyFixture, payInvoice, registerOwner, sessionClient, signedProject } from "./helpers/money-fixture.js";

moneyFixture("credits");

test("the published refund returns the money through the processor, never on our books alone", async () => {
  const client = sessionClient();
  const { orgId } = await registerOwner(client);
  await boardMockMerchant(client, orgId);
  await signedProject(client, orgId, "p_refund", { deposit: 1000, final: 4000 });
  const paid = await client.request("POST", `/v1/payments/organizations/${orgId}/payments`, {
    project_id: "p_refund", amount_cents: 100_000, method: { type: "card", label: "Card" }
  });
  const { getPaymentProvider } = await import("../payments/providers/index.js");
  const provider = (await getPaymentProvider(orgId))!;
  const intent = await provider.createPaymentIntent({ amount_cents: 100_000, reference_id: paid.payment.id, user_fields: { payment_id: paid.payment.id } });
  await provider.createPayment(intent.id, { payment_method_id: "pm_mock_visa" });

  const result = await client.request("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, {
    action: "payments.payment.refund", target: { scope: "organization", organizationId: orgId, id: paid.payment.id },
    input: { values: { amount_cents: 25_000 } }, idempotencyKey: "refund-1"
  });
  assert.equal(result.value.provider_action, "refunded");
  assert.match(String(result.value.refund.processor.provider_refund_id), /^ref_mock_/);
  const after = await provider.getPaymentIntent(intent.id);
  assert.equal((after as any).refunded_cents, 25_000);
});

const base = (orgId: string) => `/v1/payments/organizations/${orgId}`;
async function obligationsOf(client: any, orgId: string, projectId: string) {
  return (await client.request("GET", `${base(orgId)}/projects/${projectId}/obligations`)).obligations as any[];
}
async function issued(client: any, orgId: string, projectId: string, label: string, extra: Record<string, unknown> = {}) {
  const obligation = (await obligationsOf(client, orgId, projectId)).find((item: any) => item.label === label);
  const { invoice } = await client.request("POST", `${base(orgId)}/projects/${projectId}/invoices`, { obligation_ids: [obligation.id], ...extra });
  return (await client.request("POST", `${base(orgId)}/invoices/${invoice.id}/mark-due`, {})).invoice;
}

test("asking again for a refund whose answer was lost returns no more money", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client);
  await boardMockMerchant(client, orgId);
  await signedProject(client, orgId, "p_retry", { deposit: 1000, final: 4000 });
  const refunds = async () => ((await client.request("GET", `${base(orgId)}/projects/p_retry/payments`)).payments as any[]).filter((row) => row.kind === "customer_refund");
  const owedOn = async () => ((await client.request("GET", `${base(orgId)}/projects/p_retry/obligations`)).obligations as any[]).find((row) => row.label === "Deposit").allocated_cents;

  // By hand: what it paid is owed again once, not twice.
  const cash = (await client.request("POST", `${base(orgId)}/payments`, { project_id: "p_retry", amount_cents: 60_000, method: { type: "cash" } })).payment;
  const ask = { id: "refund_first", amount_cents: 10_000 }, at = `${base(orgId)}/payments/${cash.id}/refunds`;
  const [first, together] = await Promise.all([client.request("POST", at, ask), client.request("POST", at, ask)]);
  assert.equal(first.refund.id, together.refund.id);
  await client.request("POST", at, ask);
  assert.deepEqual([(await refunds()).length, await owedOn()], [1, 50_000]);
  assert.equal((await client.request("POST", at, { ...ask, id: "refund_second" })).payment.refunded_cents, 20_000, "another one is another refund");
  assert.equal(await client.refused("POST", at, { ...ask, amount_cents: 5_000 }), "refund_id_used");
  assert.equal(await client.refused("POST", at, { id: cash.id, amount_cents: 1_000 }), "refund_id_used", "never saved over another record");

  // Through the processor.
  const card = await client.request("POST", `${base(orgId)}/payments`, { project_id: "p_retry", amount_cents: 40_000, method: { type: "card", label: "Card" } });
  const provider = (await (await import("../payments/providers/index.js")).getPaymentProvider(orgId))!;
  const intent = await provider.createPaymentIntent({ amount_cents: 40_000, reference_id: card.payment.id, user_fields: { payment_id: card.payment.id } });
  await provider.createPayment(intent.id, { payment_method_id: "pm_mock_visa" });
  const through = `${base(orgId)}/payments/${card.payment.id}/refunds`, part = { id: "refund_card", amount_cents: 15_000 };
  const made = await client.request("POST", through, part), again = await client.request("POST", through, part);
  assert.deepEqual([made.provider_action, again.refund.id, again.payment.refunded_cents], ["refunded", made.refund.id, 15_000]);
  assert.equal((await provider.getPaymentIntent(intent.id) as any).refunded_cents, 15_000);
});

test("a credit lowers what an invoice owes, is never money received, and gives it back when voided", async () => {
  const client = sessionClient();
  const { orgId } = await registerOwner(client);
  await signedProject(client, orgId, "p_credit", { deposit: 1000, final: 4000 });
  const { projectMoneySummary } = await import("../payments/storage.js");
  const invoice = await issued(client, orgId, "p_credit", "Deposit");
  assert.equal(invoice.balance_due_cents, 100_000);

  assert.equal(await client.refused("POST", `${base(orgId)}/credits`, { invoice_id: invoice.id, amount_cents: 100_001 }), "credit_exceeds_balance");
  const made = await client.request("POST", `${base(orgId)}/credits`, { invoice_id: invoice.id, amount_cents: 20_000, reason: "Gutter damage", request_id: "r1" });
  assert.equal(made.credit.status, "applied");
  assert.deepEqual([made.invoice.credited_cents, made.invoice.amount_paid_cents, made.invoice.balance_due_cents, made.invoice.total_cents], [20_000, 0, 80_000, 100_000]);
  const again = await client.request("POST", `${base(orgId)}/credits`, { invoice_id: invoice.id, amount_cents: 20_000, reason: "Gutter damage", request_id: "r1" });
  assert.equal(again.credit.id, made.credit.id);
  assert.equal(again.invoice.credited_cents, 20_000, "a repeat credits once");

  let money = await projectMoneySummary(orgId, "p_credit");
  assert.deepEqual([money.total_collected_cents, money.credited_cents, money.total_remaining_cents, money.projected_revenue_cents], [0, 20_000, 480_000, 480_000]);

  // The rest is paid: the invoice closes, and only the money counts as collected.
  await client.request("POST", `${base(orgId)}/payments`, { project_id: "p_credit", amount_cents: 80_000, method: { type: "check" }, obligation_id: invoice.obligation_ids[0] });
  const paid = (await client.request("GET", `${base(orgId)}/invoices/${invoice.id}`)).invoice;
  assert.deepEqual([paid.status, paid.amount_paid_cents, paid.balance_due_cents], ["paid", 80_000, 0]);
  money = await projectMoneySummary(orgId, "p_credit");
  assert.equal(money.total_collected_cents, 80_000);

  const voided = await client.request("POST", `${base(orgId)}/credits/${made.credit.id}/void`, { reason: "Entered twice" });
  assert.equal(voided.credit.status, "void");
  assert.deepEqual([voided.invoices[0].status === "paid", voided.invoices[0].balance_due_cents, voided.invoices[0].amount_paid_cents], [false, 20_000, 80_000]);
});

test("a project credit is applied later; a write-off closes the invoice; voiding the invoice frees the project credit", async () => {
  const client = sessionClient();
  const { orgId } = await registerOwner(client);
  await signedProject(client, orgId, "p_later", { deposit: 1000, final: 4000 });
  await signedProject(client, orgId, "p_other", { deposit: 500, final: 500 });
  const credit = (await client.request("POST", `${base(orgId)}/credits`, { project_id: "p_later", amount_cents: 30_000, reason: "Referral" })).credit;
  assert.deepEqual([credit.status, credit.applied_cents], ["open", 0]);

  const { invoice: draft } = await client.request("POST", `${base(orgId)}/projects/p_later/invoices`, { obligation_ids: [(await obligationsOf(client, orgId, "p_later")).find((item: any) => item.label === "Final Payment").id] });
  assert.equal(await client.refused("POST", `${base(orgId)}/credits/${credit.id}/apply`, { invoice_id: draft.id }), "invoice_not_issued");
  const other = await issued(client, orgId, "p_other", "Deposit");
  assert.equal(await client.refused("POST", `${base(orgId)}/credits/${credit.id}/apply`, { invoice_id: other.id }), "credit_other_project");

  const deposit = await issued(client, orgId, "p_later", "Deposit");
  const part = await client.request("POST", `${base(orgId)}/credits/${credit.id}/apply`, { invoice_id: deposit.id, amount_cents: 10_000 });
  assert.deepEqual([part.credit.status, part.credit.applied_cents, part.invoice.balance_due_cents], ["open", 10_000, 90_000]);
  await client.request("POST", `${base(orgId)}/invoices/${deposit.id}/void`, { reason: "Wrong date" });
  const freed = (await client.request("GET", `${base(orgId)}/credits?project_id=p_later`)).credits[0];
  assert.deepEqual([freed.status, freed.applied_cents, freed.applications.length], ["open", 0, 0]);

  assert.equal(await client.refused("POST", `${base(orgId)}/credits`, { kind: "writeoff", project_id: "p_later", amount_cents: 5 }), "writeoff_invoice_required");
  const off = await client.request("POST", `${base(orgId)}/credits`, { kind: "writeoff", invoice_id: other.id, reason: "Out of business" });
  assert.deepEqual([off.credit.amount_cents, off.invoice.status, off.invoice.balance_due_cents, off.invoice.amount_paid_cents], [50_000, "paid", 0, 0]);
  assert.equal(await client.refused("POST", `${base(orgId)}/credits`, { kind: "writeoff", invoice_id: other.id }), "invoice_nothing_owed");
});

test("an invoice for a partly paid amount owes only its own balance, and a voided charge never counts as negative money", async () => {
  const client = sessionClient();
  const { orgId } = await registerOwner(client);
  await boardMockMerchant(client, orgId);
  await signedProject(client, orgId, "p_part", { deposit: 1000, final: 4000 });
  await client.request("POST", `${base(orgId)}/payments`, { project_id: "p_part", amount_cents: 40_000, method: { type: "cash" } });
  const invoice = await issued(client, orgId, "p_part", "Deposit");
  assert.deepEqual([invoice.total_cents, invoice.amount_paid_cents, invoice.balance_due_cents], [60_000, 0, 60_000]);

  const token = (await client.request("POST", `${base(orgId)}/payment-method-intents`, { type: "card", card: { number: "4242424242424242", exp_month: 12, exp_year: 2032, cvc: "123", zip: "90210" } })).intent.payment_method_id;
  const charged = await client.request("POST", `${base(orgId)}/payments`, { project_id: "p_part", amount_cents: 60_000, method: { type: "card" }, payment_method_id: token });
  const undone = await client.request("POST", `${base(orgId)}/payments/${charged.payment.id}/refunds`, {});
  assert.equal(undone.provider_action, "voided");
  const { projectMoneySummary } = await import("../payments/storage.js");
  assert.equal((await projectMoneySummary(orgId, "p_part")).total_collected_cents, 40_000);
});

test("retainage is held off what is due, shown on the invoice, and released as its own invoice", async () => {
  const client = sessionClient();
  const { orgId } = await registerOwner(client);
  await signedProject(client, orgId, "p_retain", { deposit: 1000, final: 4000 });
  const { projectMoneySummary } = await import("../payments/storage.js");
  assert.equal((await client.request("PUT", `${base(orgId)}/projects/p_retain/retainage`, { retainage_percent: 10 })).retainage_percent, 10);

  const invoice = await issued(client, orgId, "p_retain", "Deposit", {
    line_items: [{ obligation_id: (await obligationsOf(client, orgId, "p_retain")).find((item: any) => item.label === "Deposit").id, description: "Deposit", amount_cents: 1 }, { type: "manual", description: "Skylight", amount_cents: 20_005 }],
    tax_enabled: true, tax_percent: 8, tax_base: "charges"
  });
  // $1,200.05 of work, 10 % held ($120.01), and all of the tax due now.
  assert.deepEqual([invoice.subtotal_cents, invoice.tax_cents, invoice.total_cents], [120_005, 1_600, 121_605]);
  assert.deepEqual([invoice.retained_cents, invoice.due_cents, invoice.balance_due_cents], [12_001, 109_604, 109_604]);
  const money = await projectMoneySummary(orgId, "p_retain");
  assert.equal(money.project_total_cents, 521_605, "holding back changes nothing about what was agreed");
  const held = money.obligations.find((item: any) => item.metadata.retainage_of === invoice.id) as any;
  assert.deepEqual([held.amount_cents, held.due_at, held.status], [12_001, "", "scheduled"]);
  const { listUninvoicedObligations, readInvoice } = await import("../payments/invoices.js");
  assert.ok(!(await listUninvoicedObligations(orgId)).flatMap((group: any) => group.obligations).some((item: any) => item.id === held.id));

  const published = (await import("../documents/storage.js")).readDocumentInstance;
  const lines = ((await published(orgId, `doc_invoice_${invoice.id}`)) as any).params.billing.lines;
  assert.deepEqual(lines.at(-1), { label: "Retainage held (10%)", detail: "Due when released", amount_cents: -12_001 });

  await payInvoice(client, orgId, invoice, 109_604);
  // What was paid covers what is due now, so the invoice is paid although retainage is still held.
  assert.equal((await readInvoice(orgId, invoice.id)).status, "paid");

  const released = await client.request("POST", `${base(orgId)}/projects/p_retain/retainage/release`, {});
  assert.deepEqual([released.invoice.total_cents, released.invoice.retained_cents ?? 0, released.invoice.balance_due_cents, released.invoice.status], [12_001, 0, 12_001, "due"]);
  assert.deepEqual([released.retainage.held_cents, released.retainage.released_cents], [0, 12_001]);
  assert.equal(await client.refused("POST", `${base(orgId)}/projects/p_retain/retainage/release`, {}), "no_retainage_held");

  // Voiding the release holds it again.
  await client.request("POST", `${base(orgId)}/invoices/${released.invoice.id}/void`, {});
  const back = await client.request("GET", `${base(orgId)}/projects/p_retain/retainage`);
  assert.deepEqual([back.held_cents, back.items[0].state], [12_001, "held"]);
});

test("voiding an invoice puts its retainage back on the amounts it billed", async () => {
  const client = sessionClient();
  const { orgId } = await registerOwner(client);
  await signedProject(client, orgId, "p_undo", { deposit: 1000, final: 4000 });
  const invoice = await issued(client, orgId, "p_undo", "Final Payment", { retainage_percent: 5 });
  assert.equal(invoice.balance_due_cents, 380_000);
  const release = (await client.request("POST", `${base(orgId)}/projects/p_undo/retainage/release`, { invoice_ids: [invoice.id] })).invoice;
  assert.equal(await client.refused("POST", `${base(orgId)}/invoices/${invoice.id}/void`, {}), "retainage_released");
  await client.request("POST", `${base(orgId)}/invoices/${release.id}/void`, {});
  await client.request("POST", `${base(orgId)}/invoices/${invoice.id}/void`, {});
  const final = (await obligationsOf(client, orgId, "p_undo")).find((item: any) => item.label === "Final Payment");
  assert.equal(final.amount_cents, 400_000);
  assert.equal((await client.request("GET", `${base(orgId)}/projects/p_undo/retainage`)).items.length, 0);
});
