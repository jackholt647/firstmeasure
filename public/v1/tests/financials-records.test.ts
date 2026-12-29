/** The one list of money (financials/records.ts, detail.ts): every type and state, its filters, counts, totals and pages. */
import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import type { FinanceRecord } from "../financials/records.js";
import type { RecordsQuery } from "../financials/query.js";
import { RECORD_TYPES } from "../financials/query.js";
import { financialsOrg } from "./helpers/financials-org.js";
import { TODAY } from "./helpers/financials-fixture.js";

const org = "org_fin_records", today = TODAY;
let money: Awaited<ReturnType<typeof financialsOrg>>, reads: typeof import("../financials/reads.js"), storage: typeof import("../platform/storage.js");
let everything: FinanceRecord[] = [];
const list = (query: RecordsQuery & { project_id?: string; counts_for?: string } = {}, who = money.owner) => reads.readRecords(who, { today, limit: 500, ...query } as never);
const found = (id: string) => { const record = everything.find((item) => item.id === id); assert.ok(record, `${id} is in the list`); return record; };
const ids = (records: FinanceRecord[]) => records.map((record) => record.id).sort();

before(async () => {
  money = await financialsOrg(org);
  reads = await import("../financials/reads.js"); storage = await import("../platform/storage.js");
  everything = (await list()).records;
});
after(() => money.close());

test("every type and state is there, and its state is worked out", () => {
  const states = new Set(everything.map((record) => `${record.type}.${record.state}`));
  const expected = {
    invoice: ["draft", "due", "partial", "overdue", "paid", "void"], scheduled: ["upcoming", "ready", "overdue"], payment: ["pending", "received", "cleared", "refunded", "part_refunded", "failed", "void"], refund: ["pending", "done", "failed"],
    credit: ["open", "applied", "void"], payout: ["on_the_way", "arrived", "failed"], dispute: ["needs_response", "open", "won", "lost"], bill: ["open", "partial", "overdue", "paid", "void"], expense: ["planned", "paid", "void"], receipt: ["reading", "review", "applied", "void"], financing: ["submitted"]
  };
  assert.deepEqual([...states].sort(), Object.entries(expected).flatMap(([type, words]) => words.map((word) => `${type}.${word}`)).sort());
  assert.ok(!everything.some((record) => record.id === "scheduled:ob_replaced"), "an amount of a schedule that was replaced");
  assert.ok(!everything.some((record) => record.id === "scheduled:ob_deposit"), "an amount an invoice bills is on the invoice");
});

test("a row says what it is, what is open on it and how late it is", () => {
  const late = found("invoice:inv_1004");
  assert.deepEqual([late.state, late.days_late, late.amount_cents, late.open_cents, late.due_date, late.party?.name, late.project?.id], ["overdue", 15, 1_204_000, 1_054_000, "2026-06-30", "Marcus Bell", "fin_cedar"]);
  assert.deepEqual([found("invoice:inv_1008").open_cents, found("scheduled:payment_obligation_retainage_inv_1008").state], [360_000, "upcoming"], "what is retained is not on the invoice, and waits");
  assert.equal(found("scheduled:ob_cedar_tm").amount_cents, null, "an amount worked out later is not known, not zero");
  assert.equal(found("receipt:rec_reading").amount_cents, null);
  assert.equal(found("refund:ref_done").amount_cents, -40_000, "money back is negative");
  assert.equal(found("receipt:rec_credit").amount_cents, -24_000);
  assert.equal(found("bill:bill_2201").days_late, 9);
});

test("late begins the day after the due day, on the day the person is in", async () => {
  const state = async (day: string) => { const { records } = await list({ today: day, project_id: "fin_maple", types: ["invoice"] } as never); const record = records.find((item) => item.id === "invoice:inv_1002")!; return [record.state, record.days_late]; };
  assert.deepEqual(await state("2026-07-20"), ["partial", 0]);
  assert.deepEqual(await state("2026-07-21"), ["overdue", 1]);
});

test("a record offers only what its state allows", () => {
  assert.deepEqual(found("invoice:inv_1005").can, ["download"], "a voided invoice");
  assert.ok(!found("invoice:inv_1002").can.includes("void"), "an invoice somebody paid on is credited, not voided");
  assert.ok(found("invoice:inv_1008").can.includes("void"));
  assert.ok(!found("invoice:inv_1003").can.includes("remind"), "nobody has the draft yet");
  assert.ok(!found("payment:pay_back").can.includes("refund"), "all of it went back already");
  assert.deepEqual(found("dispute:dispute_sent").can, []);
  assert.deepEqual(found("payment:pay_void").can, []);
  const can = (id: string) => found(`payment:${id}`).can;
  assert.ok(["clear", "bounce", "move", "void"].every((act) => can("pay_received").includes(act as never)), "a check recorded by hand");
  assert.ok(!can("pay_cleared").some((act) => ["clear", "bounce"].includes(act)), "a card is not cleared by hand and does not bounce");
  assert.ok(can("pay_cleared").includes("unclear") && !can("pay_received").includes("unclear"));
  assert.ok(!can("pay_disputed").includes("move"), "a disputed payment stays where it is");
});

test("what a record waits for is one thing, and nothing when it waits for nothing", () => {
  const next = (id: string) => found(id).next;
  assert.deepEqual(["invoice:inv_1003", "invoice:inv_1004", "scheduled:ob_ready", "bill:bill_2201", "receipt:rec_ready", "dispute:dispute_needs", "payment:pay_unmatched"].map(next), ["send", "remind", "invoice", "pay", "review", "respond", "apply"]);
  assert.deepEqual(["invoice:inv_1001", "invoice:inv_1006", "receipt:rec_applied", "bill:bill_2203", "payment:pay_cleared"].map(next), ["", "", "", "", ""], "paid, not due yet, accepted, paid, cleared");
  assert.equal(next("payment:pay_received"), "quickbooks_retry");
  assert.ok(everything.every((record) => !record.next || record.can.includes(record.next)), "it is always something the record offers");
});

test("a record says how it was paid, by what name, and does not say its vendor twice", () => {
  assert.deepEqual([found("payment:pay_received").method_detail, found("payment:pay_cleared").method_detail], ["#4471", "Visa 4242"]);
  assert.deepEqual([found("refund:ref_done").method, found("refund:ref_pending").memo], ["card", "Paid twice"]);
  assert.deepEqual([found("credit:writeoff_1").title, found("credit:writeoff_1").memo], ["Write-off", "Rounding"]);
  assert.equal(found("payout:payout_arrived").due_date, "");
});

test("QuickBooks says where each record stands, and a refused one can be tried again", () => {
  assert.equal(found("invoice:inv_1001").quickbooks?.state, "sent");
  assert.equal(found("payment:pay_received").quickbooks?.state, "failed");
  assert.match(found("payment:pay_received").quickbooks!.message, /already has this number/);
  assert.ok(found("payment:pay_received").can.includes("quickbooks_retry"));
  assert.equal(found("bill:bill_2202").quickbooks?.state, "waiting");
  assert.equal(found("invoice:inv_1003").quickbooks, null, "a draft is not sent");
});

test("deciding on paying someone back is offered to who may, while it waits", async () => {
  const asks = ["reimburse_approve", "reimburse_ask", "reimburse_decline"];
  assert.deepEqual(found("receipt:rec_payback").can.slice(0, 3), asks);
  assert.ok(!found("receipt:rec_ready").can.some((act) => asks.includes(act)));
  const { records } = await list({ project_id: "fin_maple" }, money.reader);
  assert.ok(!records.find((record) => record.id === "receipt:rec_payback")!.can.some((act) => asks.includes(act)));
});

test("filters narrow the list", async () => {
  const states = await list({ direction: "in", types: ["invoice", "scheduled"], states: ["overdue"] });
  assert.deepEqual(ids(states.records), ["invoice:inv_1004", "scheduled:ob_cedar_late"]);
  assert.deepEqual(ids((await list({ q: "beacon" })).records), ["bill:bill_2201"]);
  assert.deepEqual(ids((await list({ q: "inv-1002" })).records), ["invoice:inv_1002"]);
  assert.ok((await list({ project_id: "fin_harbor" })).records.every((record) => record.project?.id === "fin_harbor"));
  const due = await list({ types: ["bill"], date_field: "due", from: "2026-07-19", through: "2026-07-28" });
  assert.deepEqual(ids(due.records), ["bill:bill_1187", "bill:bill_2203", "bill:bill_2204", "bill:bill_3301"], "both days are in it");
  const paid = await list({ types: ["payment"], from: "2026-07-14", through: "2026-07-14" });
  assert.deepEqual(ids(paid.records), ["payment:pay_received"]);
  const toInvoice = await list({ direction: "in", stage: "to_invoice" });
  assert.deepEqual([...new Set(toInvoice.records.map((record) => `${record.type}.${record.state}`))].sort(), ["invoice.draft", "scheduled.overdue", "scheduled.ready", "scheduled.upcoming"], "a schedule nobody billed, and what is written and not sent");
  assert.equal((await list({ q: "nothing is called this" })).count, 0);
});

test("totals and counts are of the whole filter; counts leave the state and type out so every tab has its number", async () => {
  const all = await list({ direction: "in" }), overdue = await list({ direction: "in", types: ["invoice"], states: ["overdue"], limit: 1 });
  assert.deepEqual(overdue.counts, all.counts);
  assert.equal(overdue.totals.open_cents, 1_054_000);
  const invoices = everything.filter((record) => record.type === "invoice");
  assert.equal(all.counts.invoice, invoices.length);
  const only = await list({ types: ["invoice"] });
  assert.equal(only.totals.amount_cents, invoices.filter((record) => record.state !== "void").reduce((total, record) => total + record.amount_cents!, 0), "a voided one adds nothing");
  assert.equal(all.totals.amount_cents, null, "an invoice and its payment do not add up to anything");
});

test("a saved view's number is what the view lists", async () => {
  const { applyLibraryChange } = await import("../config-library/library.js"), columns = [{ id: "name", priority: 0 }, { id: "amount", priority: 0 }];
  const views = {
    "finance.in.open": { title: "Open", order: 10, filters: { direction: "in", types: ["invoice", "scheduled"], states: ["due", "partial", "overdue"] } }, "finance.in.payouts": { title: "Payouts", order: 50, used: "payouts", filters: { types: ["payout"] } },
    "finance.in.recurring": { title: "Repeating", order: 60, used: "recurring", filters: { types: ["scheduled"] } }
  };
  for (const [id, data] of Object.entries(views)) applyLibraryChange({ kind: "collection_view", id, revision: 1, sha256: id, title: data.title, updated_at: "", updated_by: "test", data: { collection: "finance.in", columns, sort: { id: "due", dir: "asc" }, ...data } });
  const { view_counts } = await list({ counts_for: "finance.in.open,finance.in.payouts,finance.in.gone", states: ["void"], limit: 1 });
  assert.deepEqual(view_counts, { "finance.in.open": (await list(views["finance.in.open"].filters as never)).count, "finance.in.payouts": 3 });
  const strip = await reads.readViews(money.owner, { today, collection: "finance.in" });
  assert.deepEqual(strip.views.filter((view) => view.id in views).map((view) => [view.id, view.count]), [["finance.in.open", view_counts["finance.in.open"]], ["finance.in.payouts", 3]], "nobody here uses repeating payments");
});

test("pages hold every record once, in one order", async () => {
  for (const [sort, dir] of [["date", "desc"], ["due", "asc"], ["amount", "desc"], ["name", "asc"], ["open", "desc"]] as const) {
    const seen: string[] = [];
    let cursor: string | undefined;
    do { const answer = await list({ sort, dir, limit: 7, cursor }); seen.push(...answer.records.map((record) => record.id)); cursor = answer.next_cursor || undefined; } while (cursor);
    assert.deepEqual(seen, (await list({ sort, dir })).records.map((record) => record.id), sort);
    assert.equal(new Set(seen).size, everything.length, sort);
  }
  await assert.rejects(list({ cursor: "not a cursor" }), { code: "cursor_invalid" });
});

test("the open totals of the lists, the figures of the company and the sum of its projects are one number", async () => {
  const company = (await reads.readSummary(money.owner, { today })).figures, jobs = await reads.readJobs(money.owner, { today });
  const projects = await Promise.all(["fin_maple", "fin_cedar", "fin_harbor", "fin_willow"].map(async (project_id) => (await reads.readSummary(money.owner, { today, project_id })).figures));
  const open = await list({ direction: "in", types: ["invoice", "scheduled"], states: ["due", "partial", "overdue"] });
  assert.ok(company.owed_cents > 0);
  assert.equal(open.totals.open_cents, company.owed_cents);
  assert.equal(projects.reduce((total, figures) => total + figures.owed_cents, 0), company.owed_cents);
  assert.equal(jobs.totals.owed_cents, company.owed_cents);
  assert.equal(projects.reduce((total, figures) => total + figures.overdue_cents, 0), company.overdue_cents);
  assert.equal(projects.reduce((total, figures) => total + figures.collected_cents, 0), company.collected_cents, "money that matches no project is not collected yet");
  assert.equal((await list({ types: ["bill"], states: ["open", "partial", "overdue"] })).totals.open_cents, company.to_pay_cents, "bills on no project are to pay too");
  for (const [index, project_id] of ["fin_maple", "fin_cedar", "fin_harbor", "fin_willow"].entries()) {
    assert.equal((await list({ project_id, types: ["invoice", "scheduled"], states: ["due", "partial", "overdue"] })).totals.open_cents, projects[index]!.owed_cents, project_id);
    const job = jobs.items.find((item) => item.id === project_id)!, figures = projects[index]! as { collected_cents: number; cost_cents: number | null; profit_cents: number | null; cost_known: boolean };
    assert.deepEqual([job.collected_cents, job.cost_cents, job.profit_cents, job.cost_known], [figures.collected_cents, figures.cost_cents, figures.profit_cents, figures.cost_known]);
  }
  const harbor = jobs.items.find((item) => item.id === "fin_harbor")!;
  assert.deepEqual([harbor.collected_cents, harbor.cost_known, harbor.profit_cents, harbor.margin], [260_000, false, null, null], "paid with no cost recorded: not known, never all profit");
  assert.equal(jobs.totals.cost_unknown, 1);
});

test("the profit on open jobs is what the list it opens adds up to", async () => {
  for (const [who, branch_id] of [[money.owner, ""], [money.reader, ""], [money.owner, "default"], [money.owner, "nowhere"]] as const) {
    const { figures } = await reads.readSummary(who, { today, branch_id }), { totals } = await reads.readJobs(who, { today, branch_id, state: "open" });
    const said = figures as { open_jobs_profit_cents: number | null; open_jobs_without_costs: number };
    assert.deepEqual([said.open_jobs_profit_cents, said.open_jobs_without_costs], [totals.profit_cents, totals.cost_unknown], branch_id);
  }
});

test("the payments projects are asked about by other apps answer the same", async () => {
  const { projectMoneySummary } = await import("../payments/storage.js"), { dayIn } = await import("../financials/values.js");
  const on = dayIn(new Date().toISOString(), "America/New_York");
  for (const project_id of ["fin_maple", "fin_harbor"]) {
    const summary = await projectMoneySummary(org, project_id), { figures } = await reads.readSummary(money.owner, { today: on, project_id });
    assert.deepEqual([summary.owed_cents, summary.total_collected_cents, summary.cost_known, summary.margin], [figures.owed_cents, figures.collected_cents, (figures as { cost_known: boolean }).cost_known, (figures as { margin: number | null }).margin], project_id);
  }
});

test("a record opened shows what it is made of", async () => {
  const open = (id: string, who = money.owner) => reads.readRecordDetail(who, id, { today });
  for (const type of RECORD_TYPES) { const record = everything.find((item) => item.type === type)!, detail = await open(record.id); assert.deepEqual(detail.record, record, `${record.id} is the row of the list`); }
  const invoice = await open("invoice:inv_1002");
  assert.deepEqual(invoice.lines.map((line) => [line.kind, line.amount_cents]), [["item", 640_000], ["item", 160_000], ["total", 800_000]]);
  assert.deepEqual(invoice.allocations.map((part) => [part.record_id, part.amount_cents]), [["payment:pay_received", 300_000]]);
  assert.deepEqual(invoice.history.map((event) => event.kind).slice(0, 2), ["created", "sent"]);
  const payment = await open("payment:pay_part");
  assert.ok(payment.links.some((link) => link.id === "refund:ref_done"));
  const receipt = await open("receipt:rec_payback") as { reimbursement?: { status: string; amount_cents: number; requested_by: { name: string } } };
  assert.deepEqual([receipt.reimbursement?.status, receipt.reimbursement?.amount_cents, receipt.reimbursement?.requested_by.name], ["submitted", 6_420, "Riley Chen"]);
  await assert.rejects(open("invoice:nope"), { statusCode: 404 });
  await assert.rejects(open("nonsense"), { statusCode: 404 });
});

test("a person sees the money of the projects and branches they may see", async () => {
  await storage.upsertDocument(org, "projects", { id: "fin_north", data: { id: "fin_north", title: "North branch roof", branch_id: "north", stage: "in_progress", created_at: "2026-06-01T00:00:00.000Z" } });
  await storage.upsertDocument(org, "payment_invoices", { id: "inv_north", data: { id: "inv_north", project_id: "fin_north", total_cents: 12_300, status: "due", due_date: "2026-07-30", obligation_ids: [], created_at: "2026-07-01T00:00:00.000Z" }, metadata: { project_id: "fin_north" } });
  try {
    // Two branches, and someone who works in the first and may not see the other.
    const inside = money.as({ view_financials: true }, { user: { id: "fin_owner", branch_id: "default" }, capabilities: { effectiveByKey: { "platform.multiple_branches": true } }, organizationStructure: { branches: [{ id: "default" }, { id: "north" }] } });
    const mine = await list({}, inside);
    assert.ok(mine.records.some((record) => record.id === "invoice:inv_1002") && !mine.records.some((record) => record.id === "invoice:inv_north"));
    await assert.rejects(list({ project_id: "fin_north" }, inside), { statusCode: 404 });
    await assert.rejects(reads.readRecordDetail(inside, "invoice:inv_north", { today }), { statusCode: 404 });
    assert.ok((await list({ types: ["invoice"] })).records.some((record) => record.id === "invoice:inv_north"));
    assert.deepEqual(ids((await reads.readRecords(money.owner, { today, branch_id: "north" })).records), ["invoice:inv_north"]);
  } finally { await storage.deleteDocument(org, "payment_invoices", "inv_north"); await storage.deleteDocument(org, "projects", "fin_north"); }
});

test("asked the same, it answers the same", async () => {
  const twice = async (ask: () => Promise<unknown>) => assert.equal(JSON.stringify(await ask()), JSON.stringify(await ask()));
  await twice(() => list()); await twice(() => reads.readSummary(money.owner, { today })); await twice(() => reads.readAttentionList(money.owner, { today })); await twice(() => reads.readJobs(money.owner, { today })); await twice(() => reads.readRecordDetail(money.owner, "invoice:inv_1002", { today }));
});

test("a file for a spreadsheet runs nothing", async () => {
  const { recordsCsv } = await import("../financials/csv.js");
  const file = recordsCsv([{ ...found("bill:bill_2201"), title: "=HYPERLINK(\"http://x\",\"pay\")", memo: "+1 (555) 010-0000", party: { name: "@SUM(A1)" } }, found("refund:ref_done")]);
  const [, first, second] = file.split("\r\n");
  assert.match(first!, /"'=HYPERLINK\(""http:\/\/x"",""pay""\)"/);
  assert.match(first!, /,'\+1 \(555\) 010-0000,/); assert.match(first!, /,'@SUM\(A1\),/);
  assert.match(second!, /,-400\.00,/, "an amount stays a number");
});

test("a write to money tells open pages once, whoever made it", async () => {
  const { pollRealtimeEvents } = await import("../platform/realtime.js");
  await storage.flushChangeEvents();
  const { next } = await pollRealtimeEvents(org, "fin_owner", 0);
  await storage.upsertDocument(org, "payment_payables", { id: "bill_told", data: { id: "bill_told", project_id: "fin_maple", amount_cents: 100, status: "open" }, metadata: { project_id: "fin_maple" } });
  await storage.upsertDocument(org, "payment_events", { id: "ev_told", data: { id: "ev_told", type: "payable.created" }, metadata: { project_id: "fin_maple" } });
  await storage.deleteDocument(org, "payment_payables", "bill_told");
  await storage.flushChangeEvents();
  const { events } = await pollRealtimeEvents(org, "fin_owner", next);
  assert.deepEqual(events.map((event) => [event.topic, event.payload]), [["published.financials", { ids: ["fin_maple"] }]]);
});

test("a customer's loan is a row with no amount, in no total, and opens to its steps and what is still owed", async () => {
  const loan = found("financing:financing_maple"), wide = await list({ project_id: "fin_maple", direction: "in" }), alone = await list({ types: ["financing"] });
  assert.deepEqual([loan.title, loan.amount_cents, loan.open_cents, loan.date, loan.party?.name, loan.method], ["Personal loan", null, 0, "2026-07-09", "Dana Whitfield", ""]);
  assert.deepEqual(loan.can, ["funded", "close"]);
  assert.deepEqual([alone.count, alone.totals.open_cents], [1, 0]);
  assert.equal(wide.totals.open_cents, (await list({ project_id: "fin_maple", direction: "in", types: RECORD_TYPES.filter((type) => type !== "financing") })).totals.open_cents);
  const history = [["2026-07-08T15:00:00.000Z", "opened", "homeowner"], ["2026-07-09T15:00:00.000Z", "applied", "lender"], ["2026-07-10T15:00:00.000Z", "funded", "company", "fin_owner"], ["2026-07-11T15:00:00.000Z", "closed", "company", "fin_owner"], ["2026-07-12T15:00:00.000Z", "reopened", "company", "fin_owner"]].map(([at, step, by, user_id]) => ({ at, step, by, user_id }));
  const say = (data: Record<string, unknown>) => storage.upsertDocument(org, "financing_applications", { id: "financing_maple", data });
  await say({ state: "funded", funded_at: "2026-07-10T15:00:00.000Z", funded_by: "company", history });
  try {
    const { record, financing, history: steps, links, allocations } = await reads.readRecordDetail(money.owner, "financing:financing_maple", { today });
    assert.deepEqual([record.can, record.next_id], [["send", "close"], "invoice:inv_1002"]);
    assert.deepEqual([financing?.product, financing?.provider, financing?.funded_by, financing?.name, financing?.at], ["Personal loan", "Upstart", "company", "Riley Chen", { opened: "2026-07-08", submitted: "2026-07-09", funded: "2026-07-10", paid: "" }]);
    assert.equal(financing?.owed_cents, 1_210_000, "what is open on both invoices, and what nobody invoiced");
    assert.deepEqual(steps.map((step) => [step.kind, step.by]), [["loan_opened", "Dana Whitfield"], ["loan_applied", "Upstart"], ["loan_funded", "Riley Chen"], ["loan_closed", "Riley Chen"], ["reopened", "Riley Chen"]]);
    assert.deepEqual(links.map((link) => link.id), ["invoice:inv_1002"]);
    assert.deepEqual(allocations.map((entry) => entry.record_id), ["payment:pay_received"], "what came in since");
    assert.deepEqual(((await reads.readSummary(money.owner, { today, project_id: "fin_maple" })) as { financing?: unknown }).financing, [{ id: "financing:financing_maple", title: "Personal loan", state: "funded", date: "2026-07-10" }]);
  } finally { await say({ state: "applied", funded_at: "", funded_by: "", history: [] }); }
  assert.equal("financing" in await reads.readSummary(money.owner, { today, project_id: "fin_cedar" }), false, "a project without one says nothing");
});
