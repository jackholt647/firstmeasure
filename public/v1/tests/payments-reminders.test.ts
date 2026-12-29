import assert from "node:assert/strict";
import { test } from "node:test";
import { moneyFixture, payInvoice, registerOwner, sessionClient, signedProject } from "./helpers/money-fixture.js";

moneyFixture("payments-reminders");

const skip = process.env.CHROME_PATH ? false : "CHROME_PATH is not set (a reminder carries the invoice's PDF)";
const DAY = 86_400_000, dayFrom = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

async function issued(client: any, orgId: string, projectId: string, due: string) {
  await signedProject(client, orgId, projectId, { deposit: 0, final: 500 });
  const base = `/v1/payments/organizations/${orgId}`;
  const { invoice } = await client.request("POST", `${base}/projects/${projectId}/invoices`, { line_items: [{ type: "manual", description: "Work", amount_cents: 10_000 }], due_date: due });
  await client.request("POST", `${base}/invoices/${invoice.id}/mark-due`, { due_at: `${due}T00:00:00.000Z` });
  // Issued a while ago: a step that fell before the invoice was issued is never sent.
  const { upsertDocument, readDocument } = await import("../platform/storage.js"), stored = await readDocument(orgId, "payment_invoices", invoice.id) as any;
  await upsertDocument(orgId, "payment_invoices", { id: invoice.id, data: { ...stored.data, portal_published_at: new Date(Date.now() - 40 * DAY).toISOString() } }, { replace: true });
  return (await client.request("GET", `${base}/invoices/${invoice.id}`)).invoice;
}
const lateToday = () => { const at = new Date(); at.setUTCHours(23, 0, 0, 0); return at; };

test("reminders are off until an organization switches them on, and are listed among its automations", async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  const { reminders } = await client.request("GET", `${base}/reminders`);
  assert.deepEqual([reminders.enabled, reminders.customized], [false, false]);
  assert.deepEqual(reminders.steps.map((step: any) => step.offset_days), [-3, 0, 7, 30]);
  const { entries } = await client.request("GET", `/v1/automations/organizations/${orgId}/inventory`);
  const entry = entries.find((item: any) => item.source === "org_rule" && item.title === "Remind customers about unpaid invoices");
  assert.ok(entry && entry.description && !entry.enabled, "declared with a title and a description");

  const saved = (await client.request("PUT", `${base}/reminders`, { enabled: true, send_hour: 8, steps: [{ id: "late", offset_days: 1, subject: "Past due {invoice}", message: "Please pay {amount}." }] })).reminders;
  assert.deepEqual([saved.enabled, saved.send_hour, saved.customized, saved.steps.length], [true, 8, true, 1]);
  assert.equal(await client.refused("PUT", `${base}/reminders`, { steps: [] }), "payment_reminders_empty");
  assert.equal((await client.request("PUT", `${base}/reminders`, { enabled: false })).reminders.enabled, false);
});

test("a reminder goes out once per invoice and step, and never for one that owes nothing or must not be asked", { skip }, async () => {
  const client = sessionClient(), { orgId } = await registerOwner(client), base = `/v1/payments/organizations/${orgId}`;
  const late = await issued(client, orgId, "r_late", dayFrom(-1)), paid = await issued(client, orgId, "r_paid", dayFrom(-1)), held = await issued(client, orgId, "r_held", dayFrom(-1));
  const old = await issued(client, orgId, "r_old", dayFrom(-20)), out = await issued(client, orgId, "r_out", dayFrom(-1)), disputed = await issued(client, orgId, "r_disputed", dayFrom(-1));
  await payInvoice(client, orgId, paid, 10_000);
  const { payment } = await payInvoice(client, orgId, disputed, 4_000);
  const { upsertDocument, readDocument } = await import("../platform/storage.js");
  const stored = await readDocument(orgId, "payment_invoices", held.id) as any;
  await upsertDocument(orgId, "payment_invoices", { id: held.id, data: { ...stored.data, production_hold: { enabled: true } } }, { replace: true });
  await upsertDocument(orgId, "payment_disputes", { id: "dispute_1", data: { id: "dispute_1", transaction_id: payment.id, status: "open", amount_cents: 4_000 } }, { replace: true });
  const { recordEmailMarketingOptOut } = await import("../comms/list-messaging.js");
  await recordEmailMarketingOptOut(orgId, "r_out@example.test", { kind: "staff" });

  const { runInvoiceReminders } = await import("../payments/reminders.js");
  const input = { send_hour: 0, steps: [{ id: "due", offset_days: 0, subject: "Invoice {invoice} is due", message: "{customer} owes {amount}, {days_past_due} day late." }, { id: "week", offset_days: 7, subject: "Late", message: "Late" }] };
  const run = async () => (await runInvoiceReminders(orgId, input, lateToday())) as any;
  const first = await run(), of = (result: any, invoice: any) => result.results.find((row: any) => row.invoice_id === invoice.id);
  assert.equal(of(first, late)?.sent, true, JSON.stringify(first));
  assert.deepEqual([of(first, held)?.reason, of(first, out)?.reason, of(first, disputed)?.reason], ["on_hold", "opted_out", "disputed"]);
  assert.deepEqual([of(first, paid), of(first, old)], [undefined, undefined], "a paid one, and one whose step passed long ago, are left alone");
  assert.equal(first.sent, 1);
  assert.equal((await run()).sent, 0, "running again sends nothing twice");

  const sent = (await client.request("GET", `${base}/invoices/${late.id}`)).invoice.email_deliveries;
  assert.deepEqual([sent.length, sent[0].recipient, sent[0].reminder.step_id], [1, "r_late@example.test", "due"]);

  const { history } = await client.request("GET", `/v1/financials/organizations/${orgId}/records/${encodeURIComponent(`invoice:${late.id}`)}`);
  assert.equal(history.filter((row: any) => row.kind === "reminded").length, 1, "its history says it was a reminder");

  const { reminders } = await client.request("GET", `${base}/reminders`);
  assert.ok(reminders.steps.length, "the wording a person's reminder starts from");
  const now = await client.request("POST", `${base}/invoices/remind`, { invoice_ids: [late.id, paid.id, out.id, "nope"], request_id: "now-1" });
  assert.deepEqual(now.results.map((row: any) => [row.sent, row.reason]), [[true, ""], [false, "paid"], [false, "opted_out"], [false, "not_found"]]);
  const again = await client.request("POST", `${base}/invoices/remind`, { invoice_ids: [late.id], request_id: "now-1" });
  assert.equal(again.results[0].reason, "already_sent");
  const twice = await client.request("POST", `${base}/invoices/remind`, { invoice_ids: [late.id], request_id: "now-2", skip_reminded_today: true });
  assert.equal(twice.results[0].reason, "reminded_today", "the assistant does not ask the same customer twice in a day by itself");
});
