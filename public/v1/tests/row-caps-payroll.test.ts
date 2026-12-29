import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Scaling audit 2026-12-04, findings 8 and 9: payroll readers stopped at the 5,000 oldest ledger entries, so
// accrued cost, recent exports and the unassigned-earnings check were wrong for a long ledger; pay run lists ran
// one query per run and per payee; financial pages came only from one worker's memory.

let root = "";
let org = "";
let scheduleId = "";
let store: typeof import("../payroll/storage.js");

const OLD = 5100; // more than the old cap, all eligible in 2024
const RECENT_HOURLY = 100;
const UNASSIGNED = 30;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "row-caps-payroll-"));
  Object.assign(process.env, { FIRSTMATE_ENV: "test", NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", PLATFORM_STORAGE_ROOT: root,
    PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), FIRSTMEASURE_DATABASE_MODE: "local", DATABASE_URL: "" });
  store = await import("../payroll/storage.js");
  org = String((await (await import("../platform/storage.js")).createOrganization({ name: "Row caps payroll" })).id);
  const schedule = await store.createPayrollSchedule(org, { name: "Weekly", recurrence: { frequency: "weekly", weekday: 5 } });
  scheduleId = String(schedule.id);
  const db = store.getPayrollDatabase();
  let sequence = 0;
  const entry = (input: { eligible_at: string; kind?: string; state?: string; project_id?: string; schedule_id?: string | null; amount?: number; payee?: string }) => {
    sequence += 1;
    const id = `entry_${String(sequence).padStart(6, "0")}`;
    return db.prepare(`INSERT INTO payroll_ledger_entries (id, organization_id, payee_type, payee_id, payee_name, worker_type, schedule_id, kind, subgroup,
        state, amount_cents, currency, project_id, eligible_at, source_event_id, source_trigger_id, created_at, updated_at)
      VALUES (?, ?, 'organization_user', ?, ?, 'employee', ?, ?, ?, ?, ?, 'USD', ?, ?, ?, '', ?, ?)`)
      .run(id, org, input.payee || "alice", input.payee || "alice", input.schedule_id === undefined ? scheduleId : input.schedule_id, input.kind || "hourly", input.kind || "hourly",
        input.state || "accrued", input.amount ?? 100, input.project_id ?? "proj-a", input.eligible_at, `fixture:${id}`, input.eligible_at, input.eligible_at);
  };
  await db.transaction(async () => {
    for (let index = 0; index < OLD; index += 1) await entry({ eligible_at: `2024-01-${String(1 + (index % 28)).padStart(2, "0")}T12:00:00.000Z` });
    for (let index = 0; index < RECENT_HOURLY; index += 1) await entry({ eligible_at: "2026-11-10T12:00:00.000Z" });
    for (let index = 0; index < 3; index += 1) await entry({ eligible_at: "2026-11-11T12:00:00.000Z", kind: "commission", project_id: "proj-b", amount: 5000, payee: "bob" });
    await entry({ eligible_at: "2026-11-12T12:00:00.000Z", state: "projected", project_id: "proj-b" });
    await entry({ eligible_at: "2026-11-13T12:00:00.000Z", state: "void", project_id: "proj-b" });
    for (let index = 0; index < UNASSIGNED; index += 1) await entry({ eligible_at: `2026-11-${String(14 + (index % 10)).padStart(2, "0")}T12:00:00.000Z`, schedule_id: null, project_id: "", amount: 700 + index });
  });
});

after(async () => {
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await (await import("../src/database/postgres.js")).closePostgresPools();
  if (root) await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

const TOTAL = OLD + RECENT_HOURLY + 3 + 2 + UNASSIGNED;

test("the capped ledger read drops everything after the 5,000 oldest entries; the complete read does not", async () => {
  const capped = await store.listPayrollLedgerEntries(org, { limit: 5000 });
  assert.equal(capped.length, 5000);
  assert.ok(capped.every((entry) => entry.eligible_at < "2025"), "the old read path never reaches a 2026 entry");

  const all = await store.listAllPayrollLedgerEntries(org);
  assert.equal(all.length, TOTAL);
  assert.equal(new Set(all.map((entry) => entry.id)).size, TOTAL);
  const keys = all.map((entry) => `${entry.eligible_at}|${entry.created_at}|${entry.id}`);
  assert.deepEqual(keys, [...keys].sort(), "pages join in order with nothing repeated or skipped");
  // A page size that splits rows sharing one eligible time still loses nothing.
  assert.equal((await store.listAllPayrollLedgerEntries(org, { page_size: 7, eligible_from: "2026-01-01" })).length, TOTAL - OLD);
});

test("accrued project cost is summed in the database, past the cap", async () => {
  const capped = await store.listPayrollLedgerEntries(org, { limit: 5000 });
  const cappedLabor = capped.filter((entry) => entry.project_id === "proj-a" && entry.state === "accrued").reduce((sum, entry) => sum + entry.amount_cents, 0);
  assert.equal(cappedLabor, 500_000, "old figure: understated");
  assert.equal(capped.filter((entry) => entry.project_id === "proj-b").length, 0, "old figure: the commission project has no cost at all");

  const accruals = await store.listPayrollProjectAccruals(org);
  const labor = accruals.filter((row) => row.project_id === "proj-a");
  assert.equal(labor.length, 1);
  assert.equal(labor[0]!.amount_cents, (OLD + RECENT_HOURLY) * 100);
  assert.equal(labor[0]!.entry_count, OLD + RECENT_HOURLY);
  const commission = accruals.filter((row) => row.project_id === "proj-b");
  assert.deepEqual(commission.map((row) => [row.kind, row.amount_cents, row.entry_count, row.state]), [["commission", 15_000, 3, "accrued"]], "projected and void entries are not accrued cost");
  assert.deepEqual(await store.listPayrollProjectAccruals(org, { project_id: "proj-b" }), commission);

  // The project money summary reads those totals.
  const { projectExpenseSummary } = await import("../payments/expenses.js");
  const summary = JSON.stringify(await projectExpenseSummary(org, "proj-a"));
  assert.match(summary, /"payroll_labor:accrued"/);
  assert.match(summary, new RegExp(`"actual_cents":${(OLD + RECENT_HOURLY) * 100}`));
  assert.match(summary, new RegExp(`"entry_count":${OLD + RECENT_HOURLY}`));
});

test("a date-range export reads a recent period from a long ledger", async () => {
  const capped = await store.listPayrollLedgerEntries(org, { limit: 5000 });
  assert.equal(capped.filter((entry) => entry.eligible_at.slice(0, 10) >= "2026-11-01" && entry.eligible_at.slice(0, 10) <= "2026-11-30").length, 0, "old path: November exports empty");

  const { templateContext } = await import("../payroll/export-templates.js");
  const definition = { rows: "earning", columns: [] } as any;
  const november = await templateContext(org, {}, definition, null, { from: "2026-11-01", through: "2026-11-30" });
  assert.equal(november.entries!.length, RECENT_HOURLY + 3 + 1 + UNASSIGNED, "accrued and void entries of the period, no forecasts");
  assert.ok(november.entries!.every((entry: any) => entry.state !== "projected"));
  assert.deepEqual(november.warnings, []);
  const withForecasts = await templateContext(org, {}, definition, null, { from: "2026-11-01", through: "2026-11-30", include_projected: true });
  assert.equal(withForecasts.entries!.length, november.entries!.length + 1);
  const oneDay = await templateContext(org, {}, definition, null, { from: "2026-11-11", through: "2026-11-11" });
  assert.equal(oneDay.entries!.length, 3, "the last day is included whole");
});

test("the unassigned-earnings check finds entries behind 5,000 older open ones", async () => {
  const capped = (await store.listPayrollLedgerEntries(org, { open_only: true, limit: 5000 })).filter((entry) => !entry.schedule_id);
  assert.equal(capped.length, 0, "old path: none found");
  const found = await store.listAllPayrollLedgerEntries(org, { open_only: true, unassigned_only: true });
  assert.equal(found.length, UNASSIGNED);

  const { upcomingPayroll } = await import("../payroll/service.js");
  const upcoming = await upcomingPayroll(org, { from: "2026-12-01", through: "2026-12-10" });
  const diagnostic = upcoming.diagnostics.find((row: any) => row.code === "unassigned_entries") as any;
  assert.equal(diagnostic?.count, UNASSIGNED);
  // The preview of the next pay date now holds every open entry of the schedule, not the 5,000 oldest.
  const next = upcoming.upcoming[0] as any;
  assert.equal(next.accrued_total_cents, (OLD + RECENT_HOURLY) * 100 + 15_000);
});

test("cash-flow pages hold every payroll line once, whichever worker answers", async () => {
  const { readCashFlow } = await import("../financials/reads.js");
  const auth = { orgId: org, userId: "owner", role: "owner", branchId: "default", permissions: { "*": true }, organization: {}, user: {} } as never;
  const period = { from: "2026-11-01", through: "2026-11-30", today: "2026-11-15" };
  const ask = (cursor?: string) => readCashFlow(auth, { ...period, items: "undated", limit: 12, ...(cursor ? { cursor } : {}) });
  const first = await ask() as any;
  assert.equal(first.items.length, 12);
  assert.equal(first.items_count, UNASSIGNED, "the unassigned earnings of the period have no pay date");
  const seen: string[] = [];
  let pages = 0;
  for (let answer = first; ; answer = await ask(answer.next_cursor)) {
    pages += 1;
    assert.deepEqual(answer.totals, first.totals);
    seen.push(...answer.items.map((item: any) => item.id));
    if (!answer.next_cursor) break;
  }
  assert.equal(pages, Math.ceil(UNASSIGNED / 12));
  assert.equal(new Set(seen).size, UNASSIGNED, "every line once");
  const dated = await readCashFlow(auth, { ...period, items: "period" }) as any;
  assert.deepEqual(dated.items.map((item: any) => [item.kind, item.late, item.date]), [["payroll", true, "2026-11-15"], ["payroll", true, "2026-11-15"]], "the schedule's two pay dates gone by unpaid are owed today");
  assert.equal(first.totals.late_out_cents, OLD * 100 + RECENT_HOURLY * 100 + 15_000 + 100, "each open entry in one pay date, however old");
});

test("pay run lists read their items and entries in three queries", async () => {
  const db = store.getPayrollDatabase();
  const stamp = "2026-10-01T00:00:00.000Z";
  const entryIds = (await store.listAllPayrollLedgerEntries(org, { eligible_from: "2026-11-10", eligible_through: "2026-11-11T23:59:59.999Z" })).map((entry) => entry.id);
  const expected = new Map<string, string[]>();
  let used = 0;
  for (let run = 0; run < 12; run += 1) {
    const batchId = `batch_${String(run).padStart(2, "0")}`;
    await db.prepare(`INSERT INTO payroll_batches (id, organization_id, schedule_id, pay_date, period_start, period_end, status, total_cents, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'draft', 0, ?, ?)`).run(batchId, org, scheduleId, `2026-10-${String(run + 1).padStart(2, "0")}`, "2026-09-01", "2026-09-30", stamp, stamp);
    for (const payee of ["alice", "bob"]) {
      const itemId = `${batchId}_${payee}`;
      await db.prepare(`INSERT INTO payroll_batch_items (id, batch_id, organization_id, payee_type, payee_id, payee_name, created_at, updated_at)
        VALUES (?, ?, ?, 'organization_user', ?, ?, ?, ?)`).run(itemId, batchId, org, payee, payee, stamp, stamp);
      const mine = entryIds.slice(used, used + 2);
      used += 2;
      expected.set(itemId, mine);
      for (const entryId of mine) await db.prepare(`INSERT INTO payroll_allocations (id, organization_id, batch_id, batch_item_id, ledger_entry_id, applied_cents, created_at)
        VALUES (?, ?, ?, ?, ?, 25, ?)`).run(`alloc_${itemId}_${entryId}`, org, batchId, itemId, entryId, stamp);
    }
  }
  const counted = async <T>(operation: () => Promise<T>) => {
    const original = db.prepare.bind(db);
    let queries = 0;
    db.prepare = ((...args: Parameters<typeof original>) => { queries += 1; return original(...args); }) as typeof db.prepare;
    try { return { result: await operation(), queries }; } finally { db.prepare = original; }
  };
  const listed = await counted(() => store.listPayrollBatches(org, { limit: 500 }));
  assert.equal(listed.queries, 3, "was 1 + one per run + one per payee (37 here)");
  assert.equal(listed.result.length, 12);
  assert.equal(listed.result[0]!.id, "batch_11");
  for (const batch of listed.result) {
    assert.deepEqual(batch.items.map((item) => item.id), [`${batch.id}_alice`, `${batch.id}_bob`]);
    for (const item of batch.items) {
      assert.deepEqual(item.entries.map((entry) => entry.id).sort(), [...expected.get(item.id)!].sort());
      assert.ok(item.entries.every((entry) => entry.allocation_cents === 25));
    }
    assert.deepEqual(await store.readPayrollBatch(org, batch.id), batch, "one run reads the same as it does in the list");
  }
  // GP-634: a list of runs keeps who is paid what and counts the earnings behind each item instead of carrying them.
  const summaries = await counted(() => store.listPayrollBatches(org, { limit: 500, without_entries: true }));
  assert.equal(summaries.queries, 3);
  assert.deepEqual(summaries.result.map((batch) => batch.items.map((item) => [item.id, item.entries.length, item.entry_count])),
    listed.result.map((batch) => batch.items.map((item) => [item.id, 0, item.entries.length])));
  const headers = await counted(() => store.listPayrollBatches(org, { limit: 500, headers_only: true }));
  assert.equal(headers.queries, 1);
  assert.deepEqual(headers.result.map((batch) => [batch.id, batch.items.length]), listed.result.map((batch) => [batch.id, 0]));
});
