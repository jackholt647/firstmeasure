import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Scaling audit 2026-12-04, phase 1: every cross-company loop and company-scoped
// read named there is served by an index, and returns the rows a scan returns.
const url = process.env.TEST_POSTGRES_URL || "";

test("background loops and company-scoped reads use their indexes and return the same rows", { skip: !url }, async t => {
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname), "Use the isolated local PostgreSQL test runner");
  const root = await mkdtemp(path.join(os.tmpdir(), "scaling-indexes-"));
  Object.assign(process.env, { FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: url, POSTGRES_POOL_MAX: "2", POSTGRES_AUTO_MIGRATE: "false" });
  const postgres = await import("../src/database/postgres.js");
  const work = await import("../work/storage.js");
  const { notificationStore } = await import("../platform/notifications/store.js");
  const { signingStore } = await import("../documents/signing/store.js");
  const realtime = await import("../platform/realtime_postgres.js");
  t.after(async () => {
    await work.closeWorkDatabase();
    await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
    await postgres.closePostgresPools();
    await rm(root, { recursive: true, force: true });
  });
  const run = randomUUID().replace(/-/g, "").slice(0, 10);
  const org = (n: number | string) => `ix_${run}_${n}`;

  // Opening each store creates its schema, indexes included.
  await work.getWorkDatabase().prepare("SELECT 1 AS one").get();
  await notificationStore().prepare("SELECT 1 AS one").get();
  await signingStore().prepare("SELECT 1 AS one").get();
  await realtime.readRealtimeStreams([{ organization_id: org("none"), after: 0 }]);

  // 60,000 events over 300 companies; 1 in 200 is still claimable. created_at is unique, so order is exact.
  await postgres.queryPostgres(`INSERT INTO work_plans (id, organization_id, branch_id, title, status, created_at, updated_at)
    SELECT '${run}_plan_' || n, '${org("")}' || n, 'default', 'Plan', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM generate_series(1, 300) n`);
  await postgres.queryPostgres(`INSERT INTO work_nodes (id, organization_id, branch_id, plan_id, template_node_id, title, status, completion_mode, metadata_json, due_at, created_at, updated_at)
    SELECT '${run}_node_' || n, '${org("")}' || (n % 300 + 1), 'default', '${run}_plan_' || (n % 300 + 1), 'node_' || n, 'Node',
      CASE WHEN n % 100 = 0 THEN 'ready' ELSE 'completed' END, 'manual',
      CASE WHEN n % 1000 = 0 THEN '{"timers":[{"id":"t"}]}' ELSE '{}' END,
      CASE WHEN n % 3 = 0 THEN to_char(timestamp '2026-01-01' + n * interval '1 minute', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"') ELSE NULL END,
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM generate_series(1, 30000) n`);
  await postgres.queryPostgres(`INSERT INTO work_events (id, organization_id, branch_id, plan_id, node_id, type, idempotency_key, status, attempts, visibility, available_at, lease_until, created_at, updated_at)
    SELECT '${run}_event_' || n, '${org("")}' || (n % 300 + 1), 'default',
      CASE WHEN n % 2 = 0 THEN '${run}_plan_' || (n % 300 + 1) ELSE NULL END,
      CASE WHEN n % 5 = 0 THEN '${run}_node_' || (n % 30000 + 1) ELSE NULL END,
      'test.event', 'key_' || n,
      CASE WHEN n % 200 = 0 THEN 'pending' WHEN n % 200 = 1 THEN 'failed' WHEN n % 200 = 2 THEN 'processing' ELSE 'completed' END,
      CASE WHEN n % 400 = 0 THEN 9 ELSE 0 END, 'system', '2026-01-01T00:00:00.000Z',
      CASE WHEN n % 400 = 2 THEN '2020-01-01T00:00:00.000Z' WHEN n % 200 = 2 THEN '2999-01-01T00:00:00.000Z' ELSE NULL END,
      to_char(timestamp '2026-01-01' + ((n * 7919) % 60000) * interval '1 second', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"'), '2026-01-01T00:00:00.000Z'
    FROM generate_series(1, 60000) n`);
  await postgres.queryPostgres(`INSERT INTO work_automation_executions (id, organization_id, event_id, binding_id, automation, status, created_at, updated_at)
    SELECT '${run}_exec_' || n, '${org("")}' || (n % 300 + 1), '${run}_event_' || n, 'binding', 'test', 'succeeded',
      to_char(timestamp '2026-01-01' + n * interval '1 second', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"'), '2026-01-01T00:00:00.000Z' FROM generate_series(1, 20000) n`);
  await postgres.queryPostgres(`INSERT INTO notification_occurrences (id, organization_id, note_json, event_json, audience_json, state)
    SELECT '${run}_occ_' || n, '${org("")}' || (n % 300 + 1), '{}', '{}', '{}', CASE WHEN n % 2000 = 0 THEN 'pending' ELSE 'materialized' END FROM generate_series(1, 20000) n`);
  await postgres.queryPostgres(`INSERT INTO document_signing_outbox (id, organization_id, package_id, event_type, payload_json, delivered, attempted_at)
    SELECT '${run}_out_' || n, '${org("")}' || (n % 300 + 1), 'pkg', 'document.signed', '{}', CASE WHEN n % 3 = 0 THEN 0 ELSE 1 END, '' FROM generate_series(1, 20000) n`);
  await postgres.queryPostgres(`INSERT INTO platform_realtime_heads (organization_id, latest_seq) SELECT '${org("")}' || n, 5 FROM generate_series(1, 5000) n`);
  for (const table of ["work_plans", "work_nodes", "work_events", "work_automation_executions", "notification_occurrences", "document_signing_outbox", "platform_realtime_heads", "platform_realtime_events"]) await postgres.queryPostgres(`ANALYZE ${table}`);

  const plans: string[] = [];
  /** The plan the planner picks, and the rows with index scans allowed and forbidden. */
  async function check(name: string, sql: string, index: RegExp, options: { ordered?: boolean; values?: unknown[] } = {}) {
    const values = options.values || [];
    const plan = JSON.stringify((await postgres.queryPostgres(`EXPLAIN (FORMAT JSON) ${sql}`, values)).rows);
    plans.push(`${name}: ${[...plan.matchAll(/"Index Name":"([^"]+)"/g)].map(match => match[1]).join(", ") || "no index"}`);
    assert.match(plan, index, `${name} should use its index: ${plan}`);
    const indexed = (await postgres.queryPostgres(sql, values)).rows;
    const scanned = await postgres.withPostgresTransaction(async client => {
      await client.query("SET LOCAL enable_indexscan = off; SET LOCAL enable_bitmapscan = off; SET LOCAL enable_indexonlyscan = off");
      return (await client.query(sql, values)).rows;
    });
    const key = (row: Record<string, unknown>) => JSON.stringify(row);
    if (options.ordered) assert.deepEqual(indexed.map(key), scanned.map(key), `${name} returns the same rows in the same order`);
    else assert.deepEqual(indexed.map(key).sort(), scanned.map(key).sort(), `${name} returns the same rows`);
    return indexed;
  }
  const now = "2026-06-01T00:00:00.000Z";
  const one = org(11), plan = `${run}_plan_11`;

  // work/storage.ts claimNextEvent
  const claim = await check("event claim", `SELECT id FROM work_events WHERE attempts < 5 AND available_at <= '${now}' AND
    (status = 'pending' OR status = 'failed' OR (status = 'processing' AND lease_until < '${now}')) ORDER BY created_at ASC LIMIT 1`, /work_events_claim_idx/, { ordered: true });
  assert.equal(claim.length, 1);
  // work/storage.ts listEventRecords: a company's newest events, and those of one plan or node
  assert.equal((await check("company events", "SELECT id FROM work_events WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 100", /work_events_org_created_idx/, { ordered: true, values: [one] })).length, 100);
  assert.ok((await check("plan events", "SELECT id FROM work_events WHERE organization_id = $1 AND plan_id = $2 ORDER BY created_at DESC LIMIT 100", /work_events_plan_idx/, { ordered: true, values: [one, plan] })).length > 0);
  const node = String((await postgres.queryPostgres("SELECT node_id FROM work_events WHERE organization_id = $1 AND node_id IS NOT NULL LIMIT 1", [one])).rows[0]!.node_id);
  assert.ok((await check("node events", "SELECT id FROM work_events WHERE organization_id = $1 AND node_id = $2 ORDER BY created_at DESC LIMIT 100", /work_events_node_idx/, { ordered: true, values: [one, node] })).length > 0);
  assert.deepEqual((await work.listEventRecords(one, { plan_id: plan, limit: 5 })).map(event => event.id),
    (await postgres.queryPostgres("SELECT id FROM work_events WHERE organization_id = $1 AND plan_id = $2 ORDER BY created_at DESC LIMIT 5", [one, plan])).rows.map(row => row.id));
  // stats/sync.ts: newest sequence and the page after a cursor
  await check("stats newest sequence", "SELECT MAX(event_sequence) AS max_rowid FROM work_events WHERE organization_id = $1", /work_events_org_sequence_idx/, { values: [one] });
  await check("stats cursor page", "SELECT event_sequence AS row_id, id FROM work_events WHERE organization_id = $1 AND event_sequence > $2 ORDER BY event_sequence ASC LIMIT 50", /work_events_org_sequence_idx/, { ordered: true, values: [one, 100] });
  // work/storage.ts listExecutionRecords
  await check("company executions", "SELECT id FROM work_automation_executions WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 500", /work_automation_executions_org_idx/, { ordered: true, values: [one] });
  // work/storage.ts dueNodeRecords and timerCandidateNodes (the scheduler's 5 s scans)
  const due = await check("due nodes", `SELECT id FROM work_nodes WHERE due_at IS NOT NULL AND due_at <> '' AND due_at <= '2026-01-10T00:00:00.000Z'
    AND status NOT IN ('completed','skipped','canceled') ORDER BY due_at ASC`, /work_nodes_open_due_idx/, { ordered: true });
  assert.deepEqual((await work.dueNodeRecords("2026-01-10T00:00:00.000Z")).map(row => row.id).filter(id => String(id).startsWith(run)), due.map(row => row.id));
  const timers = await check("timer nodes", `SELECT id FROM work_nodes WHERE metadata_json LIKE '%"timers"%' AND status NOT IN ('completed','skipped','canceled')`, /work_nodes_open_timers_idx/);
  assert.equal(timers.length, 30);
  assert.deepEqual((await work.timerCandidateNodes()).map(row => String(row.id)).filter(id => id.startsWith(run)).sort(), timers.map(row => String(row.id)).sort());
  // platform/notifications/delivery.ts drainNotifications (all pending fit under its LIMIT here)
  assert.equal((await check("pending occurrences", "SELECT id FROM notification_occurrences WHERE state='pending' LIMIT 20", /notification_occurrences_pending/)).length, 10);
  // documents/signing/service.ts deliverSigningOutbox for one company
  await check("company signing outbox", "SELECT id FROM document_signing_outbox WHERE delivered=0 AND organization_id=$1 ORDER BY attempted_at, id LIMIT 100", /document_signing_outbox_org/, { ordered: true, values: [one] });
  // platform/realtime_postgres.ts readRealtimeStreams: each cursor reads its head by primary key
  const cursors = JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ organization_id: org(i + 1), after: 0 })));
  const realtimePlan = JSON.stringify((await postgres.queryPostgres(`EXPLAIN (FORMAT JSON) ${realtime.READ_REALTIME_STREAMS_SQL}`, [cursors])).rows);
  plans.push(`realtime read: ${[...realtimePlan.matchAll(/"Index Name":"([^"]+)"/g)].map(match => match[1]).join(", ")}`);
  assert.match(realtimePlan, /platform_realtime_heads_pkey/);
  assert.doesNotMatch(realtimePlan, /"Node Type":"Seq Scan","[^{}]*"Relation Name":"platform_realtime_heads"/);
  assert.doesNotMatch(realtimePlan, /Hash Join/);
  console.log(`Plans chosen:\n  ${plans.join("\n  ")}`);
  await postgres.queryPostgres("DELETE FROM platform_realtime_heads WHERE organization_id LIKE $1", [`ix_${run}_%`]);
});

test("realtime keeps the same retained window while trimming only every Nth publish", { skip: !url }, async t => {
  Object.assign(process.env, { FIRSTMATE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: url, POSTGRES_AUTO_MIGRATE: "false" });
  const postgres = await import("../src/database/postgres.js");
  const realtime = await import("../platform/realtime_postgres.js");
  const org = `trim_${randomUUID()}`;
  t.after(async () => {
    await postgres.queryPostgres("DELETE FROM platform_realtime_events WHERE organization_id = $1", [org]);
    await postgres.queryPostgres("DELETE FROM platform_realtime_heads WHERE organization_id = $1", [org]);
    await postgres.closePostgresPools();
  });
  const retained = realtime.RETAINED_REALTIME_EVENTS, every = realtime.REALTIME_TRIM_EVERY;
  const stored = async () => Number((await postgres.queryPostgres("SELECT COUNT(*) AS count FROM platform_realtime_events WHERE organization_id = $1", [org])).rows[0]!.count);
  const read = async (after: number) => (await realtime.readRealtimeStreams([{ organization_id: org, after }]))[0]!;
  // Start just under the window so the test publishes few events: the head and its events as 990 publishes leave them.
  await realtime.readRealtimeStreams([]);
  await realtime.appendRealtimeEvent({ organization_id: org, topic: "test.seed", user_ids: null, payload: {} });
  await postgres.queryPostgres(`INSERT INTO platform_realtime_events (organization_id, seq, topic, user_ids, payload)
    SELECT $1, n, 'test.seed', NULL, '{}'::jsonb FROM generate_series(2, $2::int) n`, [org, retained - 10]);
  await postgres.queryPostgres("UPDATE platform_realtime_heads SET latest_seq = $2 WHERE organization_id = $1", [org, retained - 10]);
  for (let seq = retained - 9; seq <= retained + every + 5; seq++) {
    const event = await realtime.appendRealtimeEvent({ organization_id: org, topic: "test.retention", user_ids: null, payload: { seq } });
    assert.equal(event.seq, seq);
    // What a reader gets is what trimming on every publish gave: exactly the newest `retained` events.
    const page = await read(0);
    assert.equal(page.next, seq);
    assert.equal(page.events.length, Math.min(seq, retained));
    assert.equal(page.events[0]!.seq, Math.max(1, seq - retained + 1));
    assert.equal(page.events.at(-1)!.seq, seq);
    // Rows past the window wait for the next multiple of N, never longer.
    const lastTrim = Math.floor(seq / every) * every;
    assert.equal(await stored(), seq - Math.max(0, lastTrim - retained));
    assert.ok(await stored() < retained + every);
  }
  const head = retained + every + 5;
  assert.equal((await read(head - retained)).resync, false);
  assert.equal((await read(head - retained - 1)).resync, true);
  assert.equal((await read(head - 3)).events.length, 3);
  assert.equal((await read(head + 1)).resync, true);
});
