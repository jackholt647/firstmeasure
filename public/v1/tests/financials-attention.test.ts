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
    ["dispute", "dispute:dispute_needs", "respond"], ["payment_failed", "payment:pay_failed", "view"], ["overdue", "invoice:inv_1004", "remind"], ["overdue", "scheduled:ob_cedar_late", "invoice"], ["production_hold", "invoice:inv_1002", "record_payment"],
    ["bill_due", "bill:bill_2201", "pay"], ["bill_due", "bill:bill_3301", "pay"], ["reimbursement", "receipt:rec_payback", "reimburse_approve"], ["ready_to_invoice", "scheduled:ob_ready", "invoice"], ["payment_unmatched", "payment:pay_unmatched", "apply"],
    ["receipt_review", "receipt:rec_ready", "review"], ["receipt_no_project", "receipt:rec_unread", "move"], ["quickbooks", "payment:pay_received", "quickbooks_retry"]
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
  assert.deepEqual(items.map((item) => item.kind), ["production_hold", "reimbursement", "ready_to_invoice", "receipt_review", "quickbooks"]);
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
});

test("an invoice whose customer was just reminded leaves the list for three days and stays overdue", async () => {
  const sent = (email: Record<string, unknown>) => storage.upsertDocument(org, "payment_invoices", { id: "inv_1004", data: { email_deliveries: [{ reminder: { id: "manual" }, attempted_at: "2026-07-04T15:00:00.000Z", sent: true }, email] } });
  const late = async (day: string) => (await waiting({ today: day })).items.some((item) => item.record_id === "invoice:inv_1004");
  await sent({ reminder: { id: "manual" }, attempted_at: "2026-07-14T15:00:00.000Z", sent: true });
  assert.deepEqual([await late("2026-07-14"), await late("2026-07-16"), await late("2026-07-17")], [false, false, true]);
  assert.ok((await reads.readRecords(money.owner, { today, states: ["overdue"] })).records.some((record) => record.id === "invoice:inv_1004"));
  await sent({ reminder: { id: "manual" }, attempted_at: "2026-07-14T15:00:00.000Z", sent: false });
  assert.equal(await late(today), true, "a reminder that did not go out");
  await sent({ attempted_at: "2026-07-14T15:00:00.000Z", sent: true });
  assert.equal(await late(today), true, "the invoice itself, sent again");
  await sent({});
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
  const loans = async () => (await waiting({ project_id: "fin_maple" })).items.filter((item) => item.kind.startsWith("financing")).map((item) => [item.kind, item.record_id, item.act]);
  const before = (await reads.readSummary(money.owner, { today, project_id: "fin_maple" })).figures;
  assert.deepEqual(await loans(), [], "applied is nobody's to do");
  await say({ state: "funded", funded_at: "2026-07-14T15:00:00.000Z", funded_by: "lender" });
  assert.deepEqual(await loans(), [["financing_funded", "invoice:inv_1002", "send"]]);
  assert.deepEqual((await reads.readSummary(money.owner, { today, project_id: "fin_maple" })).figures, before, "no figure moves");
  await say({ state: "check" });
  assert.deepEqual(await loans(), [["financing_check", "financing:financing_maple", "view"]]);
  await say({ state: "closed" });
  assert.deepEqual(await loans(), []);
  await say({ state: "applied", funded_at: "", funded_by: "" });
});
