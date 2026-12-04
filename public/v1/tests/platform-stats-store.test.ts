import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("stats SQL preserves aggregates, date buckets, custom fields, literal filters and cache versions", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "platform-stats-store-"));
  const url = process.env.TEST_POSTGRES_URL;
  Object.assign(process.env, { FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: url ? "postgres" : "local", DATABASE_URL: url || "", POSTGRES_POOL_MAX: "1", POSTGRES_AUTO_MIGRATE: "false" });
  const store = await import("../stats/storage.js");
  const metrics = await import("../stats/metrics.js");
  const database = await import("../src/database/postgres.js");
  t.after(async () => { await store.closeStatsDatabase(); await database.closePostgresPools(); await rm(root, { recursive: true, force: true }); });
  const org = `stats_${randomUUID()}`;
  await store.upsertProjectFact({ organization_id: org, project_id: "one", title: "Offer 20%_!", source: "Offer 20%_!", status: "open", created_at: "2026-01-01T00:00:00.000Z", sold_at: "2026-01-03T00:00:00.000Z", contract_cents: 100, attrs: { area: 10 } });
  await store.upsertProjectFact({ organization_id: org, project_id: "two", title: "Another", status: "completed", created_at: "2026-02-01T00:00:00.000Z", sold_at: "2026-02-05T00:00:00.000Z", contract_cents: 300, attrs: { area: 20 } });
  await store.upsertProjectFact({ organization_id: "another_org", project_id: "three", contract_cents: 900 });
  assert.equal((await metrics.executeMetricSpec(org, { agg: "count" }))[0]!.value, 2);
  assert.equal((await metrics.executeMetricSpec(org, { agg: "sum", measure: "contract_cents" }))[0]!.value, 400);
  assert.equal((await metrics.executeMetricSpec(org, { agg: "sum", measure: "attr:area" }))[0]!.value, 30);
  for (const [bucket, expected] of Object.entries({ day: ["2026-01-01", "2026-02-01"], week: ["2025-12-29", "2026-01-26"], month: ["2026-01", "2026-02"], quarter: ["2026-Q1"], year: ["2026"] })) {
    const rows = await metrics.executeMetricSpec(org, { agg: "count", time: { bucket } });
    assert.deepEqual(rows.filter(row => row.row_count).map(row => row.bucket), expected, bucket);
  }
  // GP-487: a series has every bucket of its period, empty ones counted as 0 (sums too; an average of nothing is null).
  const weeks = await metrics.executeMetricSpec(org, { agg: "count", time: { bucket: "week" } });
  assert.deepEqual(weeks.map(row => row.bucket), ["2025-12-29", "2026-01-05", "2026-01-12", "2026-01-19", "2026-01-26"], "no range: first to last bucket with data");
  assert.deepEqual(weeks.map(row => row.value), [1, 0, 0, 0, 1]);
  const now = new Date("2026-12-04T15:00:00.000Z");
  const year = await metrics.executeMetricSpec(org, { agg: "sum", measure: "contract_cents", time: { field: "sold_at", preset: "last_12_months", bucket: "month" } }, now);
  assert.deepEqual(year.map(row => row.bucket), ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"], "Last 12 months is twelve whole months");
  assert.deepEqual(year.map(row => row.value), [100, 300, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal((await metrics.executeMetricSpec(org, { agg: "sum", measure: "contract_cents", time: { field: "sold_at", preset: "last_365_days", bucket: "month" } }, now)).length, 13, "365 days reach into a thirteenth month");
  assert.deepEqual((await metrics.executeMetricSpec(org, { agg: "avg", measure: "contract_cents", time: { field: "sold_at", preset: "last_3_months", bucket: "month" } }, now)).map(row => [row.bucket, row.value]), [["2026-10", null], ["2026-11", null], ["2026-12", null]]);
  assert.deepEqual((await metrics.executeMetricSpec(org, { agg: "count", group_by: "status", time: { bucket: "month" } })).length, 2, "grouped series are not filled");
  // A widget's own period replaces every preset or range in its specs and leaves point-in-time specs alone.
  assert.deepEqual(metrics.applyTimePreset({ time: { field: "sold_at", preset: "this_month", bucket: "month" }, inputs: { a: { time: { from: "2026-01-01", through: "2026-02-01" } }, b: { time: {} } } }, "last_12_months"),
    { time: { field: "sold_at", bucket: "month", preset: "last_12_months" }, inputs: { a: { time: { preset: "last_12_months" } }, b: { time: {} } } });
  assert.deepEqual(metrics.applyTimePreset({ time: { field: "sold_at", preset: "this_month" } }, "all_time"), { time: { field: "sold_at" } });
  assert.equal((await metrics.executeMetricSpec(org, { agg: "count", filters: [{ field: "status", op: "contains", value: "OPEN" }] }))[0]!.value, 1);
  assert.equal((await metrics.executeMetricSpec(org, { agg: "count", filters: [{ field: "source", op: "contains", value: "%_!" }] }))[0]!.value, 1);
  assert.equal((await metrics.executeMetricSpec(org, { agg: "avg", measure: "days_to_sale" }))[0]!.value, 3);
  await store.ensureSyncState(org);
  await Promise.all(Array.from({ length: 12 }, () => store.bumpDataVersion(org)));
  assert.equal(Number((await store.readSyncState(org))!.data_version), 13);
  const queries = { total: { agg: "sum", measure: "contract_cents" } };
  const first = await metrics.executeStatsQueries(org, queries);
  const second = await metrics.executeStatsQueries(org, queries);
  assert.equal((first.results.total as any).cached, false);
  assert.equal((second.results.total as any).cached, true);
  await store.bumpDataVersion(org);
  assert.equal(((await metrics.executeStatsQueries(org, queries)).results.total as any).cached, false);
});
