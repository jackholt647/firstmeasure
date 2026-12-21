import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Runs on SQLite by default and on PostgreSQL through tests/run-embedded-postgres.mjs, which sets TEST_POSTGRES_URL.
test("base records and availability are stored the same on both database backends", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "assignee-base-store-"));
  const url = process.env.TEST_POSTGRES_URL;
  Object.assign(process.env, { FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: root,
    FIRSTMEASURE_DATABASE_MODE: url ? "postgres" : "local", DATABASE_URL: url || "", POSTGRES_POOL_MAX: "1", POSTGRES_AUTO_MIGRATE: "false" });
  if (!url) {
    // A store from before version 4 holds time off in its own table; opening it moves each row in as a block.
    const { DatabaseSync } = await import("node:sqlite");
    const old = new DatabaseSync(path.join(root, "assignees.sqlite"));
    old.exec("CREATE TABLE assignee_time_off (organization_id TEXT NOT NULL, id TEXT NOT NULL, assignee_kind TEXT NOT NULL, assignee_id TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by_user_id TEXT NOT NULL DEFAULT '', PRIMARY KEY (organization_id, id))");
    old.prepare("INSERT INTO assignee_time_off VALUES ('old_org', 'off_1', 'organization_user', 'ana', '2026-10-13T13:00:00.000Z', '2026-10-13T17:00:00.000Z', 'Dentist', 1, '2026-10-01', '2026-10-01', 'owner')").run();
    old.close();
  }
  const base = await import("../assignees/base.js");
  const off = await import("../assignees/availability.js");
  const database = await import("../src/database/postgres.js");
  t.after(async () => { await (await import("../platform/sql_store.js")).closeSqlStoresForTests(); await database.closePostgresPools(); await rm(root, { recursive: true, force: true }); });
  const org = `assignees_${randomUUID()}`, other = `assignees_${randomUUID()}`;
  const actor = { orgId: org, userId: "owner", system: true };
  const ana = { type: "organization_user" as const, id: "ana" }, crew = { type: "resource_group" as const, id: "crew_a" }, summit = { type: "organization_connection" as const, id: "summit" };

  assert.deepEqual(await base.readAssigneeBase(org, summit), { assignee: summit, type_ids: [], permission_defaults: { access_role_ids: [], permission_overrides: {} }, staffing_requirements: [], revision: 0 }, "nothing saved reads as an empty record, and reading writes nothing");
  assert.deepEqual(await base.listAssigneeBases(org), []);
  // An outside company's types are a list, and its own permission set sits beside them.
  assert.deepEqual([(await base.writeAssigneeBase(org, summit, { type_ids: ["subcontractor", "labor-supplier"] }, actor)).revision, (await base.readAssigneeBase(org, summit)).type_ids], [1, ["subcontractor", "labor-supplier"]]);
  const company = await base.writeAssigneeBase(org, summit, { permission_defaults: { access_role_ids: ["viewer"], permission_overrides: { view_schedule: true } } }, actor, 1);
  assert.deepEqual([company.revision, company.type_ids, company.permission_defaults], [2, ["subcontractor", "labor-supplier"], { access_role_ids: ["viewer"], permission_overrides: { view_schedule: true } }], "a part saved alone leaves the other parts as they were");
  const requirement = { id: "cdl", label: "CDL driver", count: 1, where: { match: "all" as const, rules: [{ field: "fields.has_cdl", operator: "equals", value: true }] } };
  assert.equal((await base.writeAssigneeBase(org, crew, { staffing_requirements: [requirement] }, actor, 0)).revision, 1);
  await assert.rejects(() => base.writeAssigneeBase(org, crew, { staffing_requirements: [] }, actor, 0), /changed elsewhere/);
  await assert.rejects(() => base.writeAssigneeBase(org, { type: "resource_group", id: "new" }, { staffing_requirements: [] }, actor, 3), /changed elsewhere/, "an expected revision for a record that does not exist is a conflict");
  assert.deepEqual((await base.listAssigneeBases(org)).map((row) => [row.assignee.type, row.assignee.id, row.type_ids, row.staffing_requirements.length, row.revision]), [["organization_connection", "summit", ["subcontractor", "labor-supplier"], 0, 2], ["resource_group", "crew_a", [], 1, 1]]);
  assert.deepEqual(await base.listAssigneeBases(other), [], "base records belong to their organization");
  assert.equal((await base.readAssigneeBase(org, crew)).staffing_requirements[0]!.where.rules.length, 1);
  await base.writeAssigneeBase(org, ana, { staffing_requirements: [] }, actor);

  // Availability: one entry per target and rule; exact instants are normalized to UTC so they compare the same on both backends.
  const ana_ = { kind: "assignee" as const, id: "organization_user:ana" };
  const first = await off.storeAvailabilityEntry(org, { kind: "block", id: "t1", target: ana_, all_day: false, from: "2026-10-13T08:00:00-05:00", until: "2026-10-13T12:00:00-05:00", reason: "Dentist" }, "owner");
  assert.deepEqual([first.kind, (first as any).from, (first as any).until, first.target, first.revision], ["block", "2026-10-13T13:00:00.000Z", "2026-10-13T17:00:00.000Z", ana_, 1]);
  await off.storeAvailabilityEntry(org, { kind: "weekly_hours", id: "t2", target: ana_, days: { "1": [{ start: "08:00", end: "17:00" }] } }, "owner");
  await off.storeAvailabilityEntry(org, { kind: "block", id: "t3", target: { kind: "assignee", id: "organization_connection:summit" }, all_day: true, start_date: "2026-10-13" }, "owner");
  await off.storeAvailabilityEntry(org, { kind: "block", id: "t4", target: { kind: "group_type", id: "crew" }, all_day: true, start_date: "2026-12-25", category: "holiday" }, "owner");
  await off.storeAvailabilityEntry(other, { kind: "block", id: "t1", target: ana_, all_day: true, start_date: "2026-10-13" }, "owner");
  assert.deepEqual((await off.listAvailabilityEntries(org)).map((row) => [row.id, row.kind, row.target.kind]), [["t1", "block", "assignee"], ["t2", "weekly_hours", "assignee"], ["t3", "block", "assignee"], ["t4", "block", "group_type"]]);
  const single = (await off.readAvailabilityEntry(org, "t3")) as any;
  assert.deepEqual([single.all_day, single.start_date, single.end_date], [true, "2026-10-13", "2026-10-13"], "a single day off ends the day it starts");
  const moved = await off.storeAvailabilityEntry(org, { kind: "block", id: "t1", target: ana_, all_day: false, from: "2026-10-13T13:00:00.000Z", until: "2026-10-13T15:00:00.000Z", expected_revision: 1 }, "owner");
  assert.deepEqual([(moved as any).until, moved.reason, moved.revision], ["2026-10-13T15:00:00.000Z", "", 2]);
  await assert.rejects(() => off.storeAvailabilityEntry(org, { kind: "block", id: "t1", target: ana_, all_day: false, from: "2026-10-13T13:00:00.000Z", until: "2026-10-13T15:00:00.000Z", expected_revision: 1 }, "owner"), /changed elsewhere/);
  assert.equal((await off.listAvailabilityEntries(other)).length, 1, "the same id in another organization is another entry");

  if (!url) {
    const moved = (await off.listAvailabilityEntries("old_org")) as any[];
    assert.deepEqual(moved.map((row) => [row.id, row.kind, row.target.id, row.from, row.until, row.reason, row.category]), [["off_1", "block", "organization_user:ana", "2026-10-13T13:00:00.000Z", "2026-10-13T17:00:00.000Z", "Dentist", "time_off"]]);
  }

  // Cleaning up after an assignee that is in no store removes its base record and what names it directly, and nothing else.
  const cleaned = await base.cleanupAssignee(org, ana, actor);
  assert.deepEqual(cleaned.steps.slice(0, 2).map((step) => [step.name, step.removed, step.error]), [["assignee-base", 1, ""], ["assignee-availability", 2, ""]]);
  assert.deepEqual([(await base.listAssigneeBases(org)).map((row) => row.assignee.id), (await off.listAvailabilityEntries(org)).map((row) => row.id), (await off.listAvailabilityEntries(other)).length], [["summit", "crew_a"], ["t3", "t4"], 1]);
});
