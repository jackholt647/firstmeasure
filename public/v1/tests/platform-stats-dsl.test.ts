// GP-538: what the stats DSL can express beyond the fixed presets and the project row: record sources (crews on
// schedule events), any rolling window, offsets that line up with the period they are compared with, date parts, a
// second breakdown, medians, running totals, rolling windows and shares. Runs on SQLite, and on PostgreSQL with
// TEST_POSTGRES_URL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("stats DSL answers out-of-distribution requests: crews, rolling windows, offsets, date parts, pivots, medians and transforms", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "platform-stats-dsl-"));
  const url = process.env.TEST_POSTGRES_URL;
  Object.assign(process.env, { FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: url ? "postgres" : "local", DATABASE_URL: url || "", POSTGRES_POOL_MAX: "1", POSTGRES_AUTO_MIGRATE: "false" });
  const store = await import("../stats/storage.js");
  const metrics = await import("../stats/metrics.js");
  const database = await import("../src/database/postgres.js");
  t.after(async () => { await store.closeStatsDatabase(); await database.closePostgresPools(); await rm(root, { recursive: true, force: true }); });
  const org = `stats_dsl_${randomUUID()}`;
  const now = new Date("2026-12-05T15:00:00.000Z");
  const run = (spec: unknown) => metrics.executeMetricSpec(org, spec, now);

  for (const [id, created, sold, contract, source] of [
    ["p1", "2026-11-30T10:00:00.000Z", "2026-12-01T10:00:00.000Z", 1_000, "web"],
    ["p2", "2026-12-01T14:00:00.000Z", "2026-12-04T10:00:00.000Z", 3_000, "web"],
    ["p3", "2026-12-02T09:00:00.000Z", null, 0, "referral"],
    ["p4", "2025-12-02T09:00:00.000Z", "2025-12-03T09:00:00.000Z", 5_000, "web"]
  ] as const) {
    await store.upsertProjectFact({ organization_id: org, project_id: id, title: `Project ${id}`, source, status: sold ? "open" : "lost", created_at: created, sold_at: sold, contract_cents: contract, city: "Cincinnati", state: "OH" });
  }
  // Two crews and a subcontractor on schedule events; Alpha's member Mia is credited too.
  const assignment = (id: string, project: string, kind: string, subject: string, label: string, start: string, hours: number, attrs: Record<string, unknown> = { role: "crew" }) =>
    ({ record_id: id, project_id: project, type: "schedule", status: "completed", subject_kind: kind, subject_id: subject, subject_label: label, occurred_at: start, duration_minutes: hours * 60, attrs });
  await store.replaceRecords(org, "assignment", [
    assignment("a1", "p1", "group", "crew_alpha", "Alpha Crew", "2026-12-01T13:00:00.000Z", 4),
    assignment("a2", "p2", "group", "crew_alpha", "Alpha Crew", "2026-12-03T13:00:00.000Z", 6),
    assignment("a3", "p2", "group", "crew_alpha", "Alpha Crew", "2026-12-04T13:00:00.000Z", 6),
    assignment("a4", "p3", "group", "crew_beta", "Beta Crew", "2026-12-02T13:00:00.000Z", 3),
    assignment("a5", "p4", "group", "crew_beta", "Beta Crew", "2025-12-02T13:00:00.000Z", 3),
    assignment("a6", "p1", "company", "sub_gutters", "Keystone Gutters", "2026-12-01T13:00:00.000Z", 2),
    assignment("a7", "p1", "user", "user_mia", "Mia", "2026-12-01T13:00:00.000Z", 4, { role: "member", crew_id: "crew_alpha" })
  ], "test");

  // The GP-538 request: a crew leaderboard of projects worked on a rolling 17-day basis, named.
  const leaderboard = await run({ source: "assignments", agg: "count_distinct", measure: "project_id", group_by: "assignee_id", filters: [{ field: "assignee_kind", op: "eq", value: "group" }], time: { preset: "last_17_days" } });
  assert.deepEqual(leaderboard.map((row) => [row.group_label, row.value]), [["Alpha Crew", 2], ["Beta Crew", 1]]);
  assert.ok(metrics.isTimePreset("last_17_days") && metrics.isTimePreset("next_4_weeks") && !metrics.isTimePreset("last_0_days") && !metrics.isTimePreset("fortnight"));
  // Project fields join onto every record source: Alpha's hours on web leads.
  assert.equal((await run({ source: "assignments", agg: "sum", measure: "hours", filters: [{ field: "assignee_id", op: "eq", value: "crew_alpha" }, { field: "project_source", op: "eq", value: "web" }], time: { preset: "all_time" } }))[0]!.value, 16);
  // A second breakdown: crews x kind of assignee.
  const pivot = await run({ source: "assignments", agg: "count", group_by: "assignee_kind", split_by: "assignee_id", time: { preset: "last_30_days" } });
  assert.equal(pivot.find((row) => row.group === "group" && row.split === "crew_alpha")?.split_label, "Alpha Crew");
  // Date parts are named and follow the company's clock (here UTC): Tuesday Dec 1, Thursday Dec 3, Friday Dec 4.
  const weekdays = await run({ source: "assignments", agg: "count", group_by: "starts_at:day_of_week", filters: [{ field: "assignee_id", op: "eq", value: "crew_alpha" }], time: { preset: "all_time" }, sort: "group_asc" });
  assert.deepEqual(weekdays.map((row) => [row.group, row.group_label, row.value]), [["2", "Tuesday", 1], ["4", "Thursday", 1], ["5", "Friday", 1]]);
  const hours = await run({ agg: "count", group_by: "created_at:hour_of_day", time: { preset: "all_time" }, sort: "group_asc" });
  assert.deepEqual(hours.map((row) => row.group_label), ["9 AM", "10 AM", "2 PM"]);
  // Medians and percentiles.
  assert.equal((await run({ source: "assignments", agg: "median", measure: "hours", time: { preset: "all_time" } }))[0]!.value, 4);
  assert.equal((await run({ agg: "percentile", percentile: 100, measure: "contract_cents", filters: [{ field: "sold_at", op: "is_set" }], time: { preset: "all_time" } }))[0]!.value, 5_000);
  // Same period last year, drawn on this year's months; previous period of a calendar month is the month before.
  const lastYear = await run({ agg: "sum", measure: "contract_cents", time: { field: "sold_at", preset: "this_month", bucket: "month", offset: "previous_year" } });
  assert.deepEqual(lastYear.map((row) => [row.bucket, row.value]), [["2026-12", 5_000]]);
  assert.equal((await run({ agg: "count", time: { preset: "this_month", offset: "previous_period" } }))[0]!.value, 0, "month to date against the same days of November");
  assert.equal((await run({ agg: "count", time: { from: "2026-12-01", through: "2026-12-03", offset: "previous_period" } }))[0]!.value, 1, "the two days before: p1");
  // Running totals, rolling windows (the buckets before the period feed the first windows) and shares.
  const daily = { agg: "count", time: { preset: "last_7_days", bucket: "day" } };
  assert.deepEqual((await run({ ...daily, cumulative: true })).map((row) => row.value), [0, 0, 1, 2, 3, 3, 3, 3]);
  assert.deepEqual((await run({ ...daily, rolling: 2 })).map((row) => row.value), [0, 0, 1, 2, 2, 1, 0, 0]);
  const share = await run({ agg: "count", group_by: "source", share: "total", time: { preset: "all_time" } });
  assert.equal(Math.round(share.find((row) => row.group === "web")!.value!), 75);
  // having keeps only the groups that pass; a formula input with no breakdown is one number for every group.
  assert.deepEqual((await run({ agg: "count", group_by: "source", having: { op: "gt", value: 1 }, time: { preset: "all_time" } })).map((row) => row.group), ["web"]);
  const ofTotal = await run({ formula: "part / whole * 100", inputs: { part: { agg: "count", group_by: "source", time: { preset: "all_time" } }, whole: { agg: "count", time: { preset: "all_time" } } } });
  assert.equal(ofTotal.find((row) => row.group === "referral")?.value, 25);
  // Filters on a date part (weekends), custom text fields as breakdowns, formula functions, milestones across records.
  assert.equal((await run({ agg: "count", filters: [{ field: "created_at:day_of_week", op: "in", values: [6, 7] }], time: { preset: "all_time" } }))[0]!.value, 0);
  assert.equal((await run({ agg: "count", filters: [{ field: "created_at:hour_of_day", op: "gte", value: 14 }], time: { preset: "all_time" } }))[0]!.value, 1);
  await store.upsertProjectFact({ organization_id: org, project_id: "p5", title: "Project p5", status: "open", created_at: "2026-12-03T09:00:00.000Z", attrs: { roof_color: "Charcoal" } });
  assert.deepEqual((await run({ agg: "count", group_by: "attr:roof_color", filters: [{ field: "attr:roof_color", op: "is_set" }], time: { preset: "all_time" } })).map((row) => row.group), ["Charcoal"]);
  assert.equal((await run({ formula: "max(hours - 10, 0)", inputs: { hours: { source: "assignments", agg: "sum", measure: "hours", group_by: "assignee_id", filters: [{ field: "assignee_id", op: "eq", value: "crew_alpha" }], time: { preset: "all_time" } } } }))[0]!.value, 6);
  await store.replaceRecords(org, "call", [{ record_id: "c1", project_id: "p1", type: "outbound", occurred_at: "2026-11-30T10:03:00.000Z" }], "test");
  assert.equal(Math.round((await run({ agg: "avg", measure: "minutes_to_first_contact", filters: [{ field: "project_id", op: "eq", value: "p1" }], time: { preset: "all_time" } }))[0]!.value!), 3);
  assert.equal((await run({ source: "assignments", agg: "sum", measure: "project_call_count", filters: [{ field: "assignee_id", op: "eq", value: "user_mia" }], time: { preset: "all_time" } }))[0]!.value, 1);
  // order_by + limit picks the latest groups; rollup turns the groups into one number.
  const latest = await run({ agg: "sum", measure: "contract_cents", group_by: "project_id", order_by: { field: "sold_at", dir: "desc" }, filters: [{ field: "sold_at", op: "is_set" }], limit: 2, time: { preset: "all_time" } });
  assert.deepEqual(latest.map((row) => row.group), ["p2", "p1"]);
  assert.equal((await run({ agg: "sum", measure: "contract_cents", group_by: "project_id", order_by: { field: "sold_at", dir: "desc" }, filters: [{ field: "sold_at", op: "is_set" }], limit: 2, rollup: "avg", time: { preset: "all_time" } }))[0]!.value, 2_000);
  // Marketing spend against the CRM source catalog: cost per lead by source.
  await store.upsertProjectFact({ organization_id: org, project_id: "p6", title: "Project p6", status: "open", created_at: "2026-12-03T09:00:00.000Z", lead_source_id: "google_ads", lead_source_label: "Paid › Google Ads" });
  await store.upsertProjectFact({ organization_id: org, project_id: "p7", title: "Project p7", status: "open", created_at: "2026-12-04T09:00:00.000Z", lead_source_id: "google_ads", lead_source_label: "Paid › Google Ads" });
  await store.replaceRecords(org, "spend", [{ record_id: "s1", subject_kind: "source", subject_id: "google_ads", subject_label: "Paid › Google Ads", amount_cents: 50_000, occurred_at: "2026-12-01", ended_at: "2026-12-31" }], "test");
  const costPerLead = await run({ formula: "spend / leads", inputs: { spend: { source: "marketing_spend", agg: "sum", measure: "amount_cents", group_by: "lead_source_id", time: { preset: "all_time" } }, leads: { agg: "count", group_by: "lead_source_id", filters: [{ field: "lead_source_id", op: "is_set" }], time: { preset: "all_time" } } } });
  assert.deepEqual(costPerLead.map((row) => [row.group_label, row.value]), [["Paid › Google Ads", 25_000]]);
  // New project columns.
  assert.equal((await run({ agg: "count", group_by: "city", time: { preset: "all_time" } }))[0]!.group, "Cincinnati");
  // A rebuilt kind replaces its rows; an unknown source or field is refused with what exists.
  await store.replaceRecords(org, "assignment", [assignment("a1", "p1", "group", "crew_alpha", "Alpha Crew", "2026-12-01T13:00:00.000Z", 4)], "test-2");
  assert.equal((await run({ source: "assignments", agg: "count", time: { preset: "all_time" } }))[0]!.value, 1);
  await assert.rejects(run({ source: "weather", agg: "count" }), /Unknown source 'weather'/);
  await assert.rejects(run({ source: "assignments", agg: "sum", measure: "rainfall" }), /assignments fields: .*assignee_id/);
  const coverage = await store.warehouseCoverage(org);
  assert.equal(coverage.projects.count, 7);
  assert.equal(coverage.records.assignment?.count, 1);
});
