/** What money has waiting on a person (financials/attention.ts). */
import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { financialsOrg } from "./helpers/financials-org.js";
import { TODAY } from "./helpers/financials-fixture.js";

const org = "org_fin_attention", today = TODAY;
let money: Awaited<ReturnType<typeof financialsOrg>>, reads: typeof import("../financials/reads.js"), storage: typeof import("../platform/storage.js");
before(async () => { money = await financialsOrg(org); reads = await import("../financials/reads.js"); storage = await import("../platform/storage.js"); });
after(() => money.close());
const waiting = (args: { project_id?: string; today?: string } = {}, who = money.owner) => reads.readAttentionList(who, { today, ...args });
type Item = Awaited<ReturnType<typeof waiting>>["items"][number];
const pairs = (items: Item[]) => items.map((item) => [item.kind, item.record_id, item.act]);

test("each kind lists its records with the action that settles them, worst first", async () => {
  const { items, counts, total, unavailable } = await waiting();
  assert.deepEqual(unavailable, []);
  assert.deepEqual(pairs(items), [
    ["dispute", "dispute:dispute_needs", "respond"], ["payment_failed", "payment:pay_failed", "record_payment"], ["overdue", "invoice:inv_1004", "remind"], ["overdue", "scheduled:ob_cedar_late", "invoice"], ["production_hold", "invoice:inv_1002", "record_payment"],
    ["bill_due", "bill:bill_2201", "pay"], ["bill_due", "bill:bill_3301", "pay"], ["reimbursement", "receipt:rec_payback", "reimburse_approve"], ["ready_to_invoice", "scheduled:ob_ready", "invoice"], ["invoice_draft", "invoice:inv_1003", "send"], ["payment_unmatched", "payment:pay_unmatched", "apply"],
    ["receipt_review", "receipt:rec_ready", "review"], ["receipt_review", "receipt:rec_unread", "review"], ["quickbooks", "payment:pay_received", "quickbooks_retry"]
  ]);
  assert.equal(total, items.length);
  assert.equal(Object.values(counts).reduce((sum, count) => sum + (count || 0), 0), total);
  const late = items.find((item) => item.record_id === "invoice:inv_1004")!;
  assert.deepEqual([late.amount_cents, late.days_late, late.project?.id, late.party?.name], [1_054_000, 15, "fin_cedar", "Marcus Bell"], "what is still open, not the invoice");
});

test("what an item says is what its record offers", async () => {
  const { records } = await reads.readRecords(money.owner, { today, limit: 500 }), can = new Map(records.map((record) => [record.id, record.can as string[]]));
  for (const item of (await waiting()).items) if (item.act !== "view" && item.act !== "setup") assert.ok(can.get(item.record_id)?.includes(item.act), `${item.id} offers ${item.act}`);
});

test("a project shows its own and nothing of the company's", async () => {
  const { items } = await waiting({ project_id: "fin_maple" });
  assert.deepEqual([...new Set(items.map((item) => item.project?.id))], ["fin_maple"]);
  assert.deepEqual(items.map((item) => item.kind), ["production_hold", "reimbursement", "ready_to_invoice", "invoice_draft", "receipt_review", "quickbooks"]);
});

test("someone who does not decide on paying back sees that receipt as one to review, once", async () => {
  const { items } = await waiting({}, money.reader);
  assert.equal(items.filter((item) => item.kind === "reimbursement" || item.kind === "quickbooks").length, 0);
  assert.deepEqual(items.filter((item) => item.record_id === "receipt:rec_payback").map((item) => item.kind), ["receipt_review"]);
});

test("a receipt to pay back whose reading is in doubt waits for both", async () => {
  const change = (status: string) => storage.upsertDocument(org, "payment_receipts", { id: "rec_payback", data: { status } });
  await change("needs_review");
  try { assert.deepEqual((await waiting()).items.filter((item) => item.record_id === "receipt:rec_payback").map((item) => item.kind), ["reimbursement", "receipt_review"]); } finally { await change("ready"); }
});

test("a bill waits from a week before its day, and a failed payment while the customer owes and it is recent", async () => {
  const kinds = async (day: string) => (await waiting({ today: day })).items.filter((item) => ["bill_due", "payment_failed"].includes(item.kind)).map((item) => item.record_id);
  assert.deepEqual(await kinds("2026-07-12"), ["payment:pay_failed", "bill:bill_2201", "bill:bill_3301"]);
  assert.deepEqual(await kinds("2026-07-11"), ["payment:pay_failed", "bill:bill_2201"]);
  assert.ok(!(await kinds("2026-08-20")).includes("payment:pay_failed"));
  const { records } = await reads.readRecords(money.owner, { today, types: ["payment"], states: ["failed"] }), failed = records.find((record) => record.id === "payment:pay_failed")!;
  assert.deepEqual([failed.can, failed.next], [["record_payment", "charge"], "record_payment"], "its next step is to take the money again");
  const change = (data: Record<string, unknown>) => storage.upsertDocument(org, "payment_transactions", { id: "pay_failed", data });
  const again = (status: string) => storage.upsertDocument(org, "payment_transactions", { id: "pay_again", data: { id: "pay_again", project_id: failed.project!.id, direction: "inbound", kind: "customer_payment", status, amount_cents: 100, received_at: "2026-07-10", created_at: "2026-07-17T12:00:00.000Z" } });
  await change({ failed_at: "2026-07-16T15:00:00.000Z" }); await again("voided");
  assert.ok((await kinds("2026-07-11")).includes("payment:pay_failed"), "a second try that was voided settles nothing");
  await again("settled");
  assert.ok(!(await kinds("2026-07-11")).includes("payment:pay_failed"), "paid in another way since");
  await again("voided"); await change({ failed_at: "" });
});

test("an invoice whose customer was just reminded leaves the list for three days and stays overdue", async () => {
  const sent = (email: Record<string, unknown>) => storage.upsertDocument(org, "payment_invoices", { id: "inv_1004", data: { email_deliveries: [{ reminder: { id: "manual" }, attempted_at: "2026-07-04T15:00:00.000Z", sent: true }, email] } });
  const late = async (day: string) => (await waiting({ today: day })).items.some((item) => item.record_id === "invoice:inv_1004");
  await sent({ reminder: { id: "manual" }, attempted_at: "2026-07-14T15:00:00.000Z", sent: true });
  assert.deepEqual([await late("2026-07-14"), await late("2026-07-16"), await late("2026-07-17")], [false, false, true]);
  assert.ok((await reads.readRecords(money.owner, { today, states: ["overdue"] })).records.some((record) => record.id === "invoice:inv_1004"));
  const reminded = async (day: string) => { const record = (await reads.readRecords(money.owner, { today: day, states: ["overdue"] })).records.find((item) => item.id === "invoice:inv_1004")!; return [record.reminded_on, record.next]; };
  assert.deepEqual([await reminded("2026-07-14"), await reminded("2026-07-15")], [["2026-07-14", ""], ["2026-07-14", "remind"]], "its row says when, and does not ask for a second one the same day");
  await sent({ reminder: { id: "manual" }, attempted_at: "2026-07-14T15:00:00.000Z", sent: false });
  assert.equal(await late(today), true, "a reminder that did not go out");
  await sent({ attempted_at: "2026-07-14T15:00:00.000Z", sent: true });
  assert.equal(await late(today), true, "the invoice itself, sent again");
  await sent({});
});

test("an invoice written today is not a draft somebody forgot", async () => {
  assert.ok(!(await waiting({ today: "2026-07-10" })).items.some((item) => item.kind === "invoice_draft"));
});

test("a dispute that was answered waits on the bank, not on us", async () => {
  const listed = async () => (await waiting()).items.filter((item) => item.kind === "dispute").map((item) => item.record_id), answer = (response: Record<string, unknown>) => storage.upsertDocument(org, "payment_disputes", { id: "dispute_needs", data: { response } });
  assert.deepEqual(await listed(), ["dispute:dispute_needs"]);
  await answer({ status: "submitted" });
  try { assert.deepEqual(await listed(), []); } finally { await answer({ status: "" }); }
});

test("nothing waits in an organization with no money", async () => {
  await storage.createOrganization({ id: "org_fin_empty", name: "New Roofing" } as never);
  const { total, items, counts } = await reads.readAttentionList({ ...money.reader, orgId: "org_fin_empty" } as never, { today });
  assert.deepEqual([total, items, counts], [0, [], {}]);
});

test("a loan that came through asks for the money, a notice taken back asks somebody to check, and it is never money received", async () => {
  const say = (data: Record<string, unknown>) => storage.upsertDocument(org, "financing_applications", { id: "financing_maple", data });
  const listed = async () => (await waiting({ project_id: "fin_maple" })).items, loans = async () => pairs((await listed()).filter((item) => item.kind.startsWith("financing")));
  const before = (await reads.readSummary(money.owner, { today, project_id: "fin_maple" })).figures;
  assert.deepEqual(await loans(), [], "applied is nobody's to do");
  await say({ state: "funded", funded_at: "2026-07-14T15:00:00.000Z", funded_by: "lender" });
  const [funded] = (await listed()).filter((item) => item.kind === "financing_funded");
  assert.deepEqual([funded?.record_id, funded?.act, funded?.number, funded?.amount_cents, funded?.title], ["financing:financing_maple", "send", "INV-1002", 500_000, "Personal loan"], "what is still open on the invoice due first");
  assert.deepEqual((await reads.readSummary(money.owner, { today, project_id: "fin_maple" })).figures, before, "no figure moves");
  await say({ state: "check" });
  assert.deepEqual(await loans(), [["financing_check", "financing:financing_maple", "funded"]]);
  await say({ state: "closed" });
  assert.deepEqual(await loans(), []);
  await say({ state: "applied", funded_at: "", funded_by: "" });
});

test("a funded loan follows the project's invoices: none, a draft, a sent one, a paid one", async () => {
  const project = "fin_loan", funded = "2026-07-10T15:00:00.000Z", save = (collection: string, id: string, data: Record<string, unknown>) => storage.upsertDocument(org, collection as never, { id, data: { id, project_id: project, currency: "USD", ...data } });
  await storage.upsertDocument(org, "projects", { id: project, data: { id: project, title: "Birch Lane roof", status: "active" } });
  await save("financing_applications", "financing_birch", { offer_id: "upstart_personal_loan", provider: "Upstart", product: "Personal loan", state: "funded", opened_at: "2026-07-01T15:00:00.000Z", funded_at: funded, funded_by: "homeowner", created_at: "2026-07-01T15:00:00.000Z" });
  const stands = async (day = today) => {
    const { items } = await waiting({ project_id: project, today: day }), { records } = await reads.readRecords(money.owner, { today: day, project_id: project, types: ["financing"] }), [loan] = records;
    return [loan?.state, loan?.can.join(), loan?.next_id || "", ...items.map((item) => `${item.kind} ${item.act} ${item.amount_cents ?? "-"}`)];
  };
  assert.deepEqual(await stands(), ["funded", "invoice,close", "", "financing_funded invoice -"], "nothing to invoice yet: a new invoice");
  await save("payment_obligations", "ob_birch", { label: "Final payment", amount_cents: 900_000, status: "scheduled", due_at: "2026-07-14", source: { type: "proposal" }, created_at: "2026-07-01T15:00:00.000Z" });
  assert.deepEqual(await stands(), ["funded", "invoice,close", "scheduled:ob_birch", "financing_funded invoice 900000"], "said once, not late and ready to invoice as well");
  const invoice = (data: Record<string, unknown>) => save("payment_invoices", "inv_birch", { invoice_number: "INV-2001", obligation_ids: ["ob_birch"], total_cents: 900_000, due_date: "2026-07-14", created_at: "2026-07-10T16:00:00.000Z", ...data });
  await invoice({ status: "draft" });
  assert.deepEqual(await stands(), ["funded", "send,close", "invoice:inv_birch", "financing_funded send 900000"]);
  await invoice({ status: "due", email_deliveries: [{ sent: true, attempted_at: "2026-07-09T15:00:00.000Z" }] });
  assert.deepEqual(await stands(), ["funded", "send,close", "invoice:inv_birch", "financing_funded send 900000"], "sent before the loan came through");
  await invoice({ status: "due", email_deliveries: [{ sent: true, attempted_at: "2026-07-11T15:00:00.000Z" }] });
  assert.deepEqual(await stands("2026-07-12"), ["funded", "send,close", "invoice:inv_birch"], "asked since: the customer's turn");
  assert.deepEqual(await stands(), ["funded", "send,close", "invoice:inv_birch", "overdue remind 900000"], "and then late like any other");
  await save("payment_transactions", "pay_birch", { direction: "inbound", kind: "customer_payment", status: "settled", amount_cents: 900_000, received_at: "2026-07-10" });
  await save("payment_allocations", "alloc_birch", { payment_id: "pay_birch", obligation_id: "ob_birch", amount_cents: 900_000, status: "active" });
  await save("payment_obligations", "ob_birch", { allocated_cents: 900_000, status: "paid" });
  await invoice({ status: "paid" });
  assert.deepEqual(await stands(), ["paid", "", ""], "paid the day it came through, and nothing is left");
  const loan = await reads.readRecordDetail(money.owner, "financing:financing_birch", { today });
  assert.deepEqual([loan.financing?.owed_cents, loan.financing?.at.paid, loan.allocations.map((entry) => entry.record_id)], [0, "2026-07-10", ["payment:pay_birch"]]);
});
