import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Scaling audit 2026-12-04, finding 8: the minute tick read the 200 oldest recurring schedules across all
// organizations, so every schedule after those never fired.

let root = "";
let agents: typeof import("../agents/storage.js");
const QUIET = 230; // older schedules that are not due: more than the old cap of 200
const DUE = 60;
const now = new Date("2026-06-15T12:30:20.000Z");

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "row-caps-agents-"));
  Object.assign(process.env, {
    FIRSTMATE_ENV: "test", NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", V1_LOG_LEVEL: "error",
    PLATFORM_STORAGE_ROOT: path.join(root, "platform"), CHANNELS_STORAGE_ROOT: path.join(root, "channels"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"),
    CRM_STORAGE_ROOT: path.join(root, "crm"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure", "projects_index.sqlite")
  });
  agents = await import("../agents/storage.js");
  const db = agents.getAgentsDatabase();
  const add = async (index: number, cron: string) => {
    const schedule = (await agents.createAgentSchedule({
      agent_id: "channels", organization_id: `org-${index % 40}`, origin_thread_id: `thread-${index}`, kind: "recurring", cron, timezone: "UTC", instructions: "check in"
    }))!;
    // Creation order is what the old read sorted by.
    await db.prepare("UPDATE agent_schedules SET created_at=? WHERE id=?").run(new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(), String(schedule.id));
    return String(schedule.id);
  };
  for (let index = 0; index < QUIET; index += 1) await add(index, "0 0 1 1 *"); // once a year, on January 1
  for (let index = 0; index < DUE; index += 1) await add(QUIET + index, "30 12 * * *"); // daily at 12:30 UTC
});

after(async () => {
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  if (root) await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

const jobs = async () => Number((await agents.getAgentsDatabase().prepare("SELECT count(*) AS total FROM agent_wakeup_jobs").get())?.total || 0);

test("the capped read never reaches schedules after the 200 oldest", async () => {
  const oldest = await agents.listActiveRecurringAgentSchedules(200);
  assert.equal(oldest.length, 200);
  assert.ok(oldest.every((entry) => entry.cron === "0 0 1 1 *"), "none of the 60 daily schedules is among them, so the old tick fired none");
});

test("the tick fires every due schedule and stores when each comes due next", async () => {
  const { sweepAgentSchedules } = await import("../channels/agent.js");
  assert.equal(await sweepAgentSchedules(now), DUE);
  assert.equal(await jobs(), DUE);

  const rows = await agents.getAgentsDatabase().prepare("SELECT cron, last_fired_at, next_fire_at, fire_count FROM agent_schedules").all();
  for (const row of rows) {
    if (row.cron === "30 12 * * *") assert.deepEqual([row.last_fired_at, row.next_fire_at, Number(row.fire_count)], ["2026-06-15T12:30:00.000Z", "2026-06-16T12:30:00.000Z", 1]);
    else assert.deepEqual([row.last_fired_at, row.next_fire_at, Number(row.fire_count)], ["", "2027-01-01T00:00:00.000Z", 0]);
  }

  // Nothing is due again until its stored time: the same minute and the rest of the day read no schedule at all.
  assert.equal((await agents.listDueRecurringAgentSchedules(now.toISOString())).length, 0);
  assert.equal(await sweepAgentSchedules(now), 0);
  assert.equal(await sweepAgentSchedules(new Date("2026-06-16T12:29:00.000Z")), 0);
  assert.equal(await sweepAgentSchedules(new Date("2026-06-16T12:30:05.000Z")), DUE);
  assert.equal(await sweepAgentSchedules(new Date("2027-01-01T00:00:30.000Z")), QUIET + DUE, "the yearly ones fire on their day, with the daily ones catching up once");
  assert.equal(await jobs(), DUE * 3 + QUIET);
});

test("due schedules are read in pages with none skipped, and edits reset the stored time", async () => {
  const far = "2030-01-01T00:00:00.000Z";
  const seen: string[] = [];
  let cursor: { next_fire_at: string; id: string } | undefined;
  for (;;) {
    const page = await agents.listDueRecurringAgentSchedules(far, 50, undefined, cursor);
    seen.push(...page.map((entry) => String(entry.id)));
    const last = page.at(-1);
    if (page.length < 50 || !last) break;
    cursor = { next_fire_at: String(last.next_fire_at), id: String(last.id) };
  }
  assert.equal(seen.length, QUIET + DUE);
  assert.equal(new Set(seen).size, QUIET + DUE);

  const id = seen[0]!;
  assert.notEqual((await agents.readAgentSchedule(id))!.next_fire_at, "");
  await agents.updateAgentSchedule(id, { last_run_status: "success" });
  assert.notEqual((await agents.readAgentSchedule(id))!.next_fire_at, "", "recording a run leaves the timing alone");
  await agents.updateAgentSchedule(id, { cron: "*/5 * * * *" });
  assert.equal((await agents.readAgentSchedule(id))!.next_fire_at, "", "a new cron is worked out again on the next tick");
  await agents.updateAgentSchedule(id, { status: "cancelled" });
  assert.ok(!(await agents.listDueRecurringAgentSchedules(far, 500)).some((entry) => entry.id === id), "cancelled schedules are never due");
});
