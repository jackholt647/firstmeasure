import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

// Scaling phase 2: an idle page and an idle process cost the database nothing.
// Events and rosters reach other processes through NOTIFY; a slow poll and timed
// expiry are the safety nets. PostgreSQL only (the embedded test runner).
const url = process.env.TEST_POSTGRES_URL || "";
const run = promisify(execFile);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 20_000) {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) assert.fail(`Timed out waiting for ${what}`);
    await sleep(25);
  }
  return Date.now() - started;
}
/** A page's stream as attachRealtimeConnection sees it. */
function fakePage() {
  const frames: string[] = [];
  const raw = new EventEmitter() as any;
  raw.writeHead = () => {}; raw.write = (chunk: string) => { frames.push(chunk); return true; }; raw.end = () => {}; raw.writableLength = 0;
  const incoming = new EventEmitter() as any;
  incoming.socket = { setTimeout() {}, setNoDelay() {} };
  return { frames, request: { headers: {}, raw: incoming } as any, reply: { raw, hijack() {} } as any, close: () => incoming.emit("close"),
    topics: () => frames.filter(frame => frame.includes("event: platform")).map(frame => JSON.parse(frame.split("data: ")[1]!).topic as string) };
}
/** Another API process: runs the script against the same database and exits. */
function otherProcess(script: string, extra: Record<string, string> = {}) {
  return run(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: process.cwd(), env: { ...process.env, ...extra }, windowsHide: true });
}
const PUBLISH = `
  const store = await import('./platform/realtime_postgres.ts');
  const { closePostgresPools } = await import('./src/database/postgres.ts');
  if (process.env.TEST_SUPPRESS_NOTIFY === '1') store.suppressRealtimeNotifyForTests(true);
  await store.appendRealtimeEvent({ organization_id: process.env.TEST_ORG, topic: process.env.TEST_TOPIC, user_ids: null, payload: { from: process.pid } });
  await closePostgresPools();
`;
const VIEW = `
  const { openPresence } = await import('./platform/presence.ts');
  const stop = await openPresence({ orgId: process.env.TEST_ORG, scope: process.env.TEST_SCOPE, userId: 'Sam', name: 'Sam', authorize: async () => {} }, () => {});
  await new Promise(resolve => setTimeout(resolve, Number(process.env.TEST_HOLD_MS)));
  stop();
  await new Promise(resolve => setTimeout(resolve, 400));
  (await import('./platform/postgres_notify.ts')).closePostgresListener();
  await (await import('./platform/sql_store.ts')).closeSqlStores();
  await (await import('./src/database/postgres.ts')).closePostgresPools();
`;

test("events and rosters cross processes by NOTIFY, survive its loss, and an idle page or process makes no queries", { skip: !url, timeout: 240_000 }, async t => {
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname), "Use the isolated local PostgreSQL test runner");
  const root = await mkdtemp(path.join(os.tmpdir(), "realtime-push-"));
  // The safety poll is set far away, so in the first part only a notification can deliver.
  Object.assign(process.env, { FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: root, FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: url, POSTGRES_POOL_MAX: "3",
    POSTGRES_AUTO_MIGRATE: "false", PLATFORM_REALTIME_SAFETY_POLL_MS: "600000", PLATFORM_PRESENCE_IDLE_MS: "1500" });
  const postgres = await import("../src/database/postgres.js");
  const hub = await import("../platform/realtime.js");
  const notify = await import("../platform/postgres_notify.js");
  const presence = await import("../platform/presence.js");
  const org = `push_${randomUUID()}`;
  t.after(async () => {
    presence.closePresenceStreams();
    hub.resetRealtimeForTests();
    await sleep(300);
    notify.closePostgresListener();
    await postgres.queryPostgres("DELETE FROM platform_realtime_events WHERE organization_id = $1", [org]).catch(() => undefined);
    await postgres.queryPostgres("DELETE FROM platform_realtime_heads WHERE organization_id = $1", [org]).catch(() => undefined);
    await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
    await postgres.closePostgresPools();
    await rm(root, { recursive: true, force: true });
  });

  await t.test("an event published in another process arrives through NOTIFY", async () => {
    const page = fakePage();
    await hub.attachRealtimeConnection(page.request, page.reply, { orgId: org, userId: "alice", after: 0 });
    await until(() => notify.postgresListenerUp(), "the listener");
    assert.deepEqual(hub.realtimeReplicationState(), { listening: true, listener_up: true, safety_poll: true });
    await otherProcess(PUBLISH, { TEST_ORG: org, TEST_TOPIC: "test.notified" });
    await until(() => page.topics().includes("test.notified"), "the notified event", 5_000);
    // Another company's event wakes nobody here.
    const quiet = await postgres.measurePostgresUsage(async () => { await otherProcess(PUBLISH, { TEST_ORG: `${org}_other`, TEST_TOPIC: "test.other" }); await sleep(300); });
    assert.equal(quiet.usage.queries, 0, "a company with no page in this process is not read");
    assert.deepEqual(page.topics(), ["test.notified"]);

    // A dropped listener reconnects with backoff, and reads once when it is back.
    notify.breakPostgresListenerForTests();
    await until(() => !notify.postgresListenerUp(), "the listener to notice the loss");
    await otherProcess(PUBLISH, { TEST_ORG: org, TEST_TOPIC: "test.while_down" });
    await until(() => page.topics().includes("test.while_down"), "the event published while the listener was down", 15_000);
    assert.equal(notify.postgresListenerUp(), true);
    await otherProcess(PUBLISH, { TEST_ORG: org, TEST_TOPIC: "test.after_reconnect" });
    await until(() => page.topics().includes("test.after_reconnect"), "an event after the reconnect", 5_000);
    assert.deepEqual(page.topics(), ["test.notified", "test.while_down", "test.after_reconnect"], "each event once, in order");
    page.close();
  });

  await t.test("with NOTIFY suppressed the event still arrives, by the safety poll", async () => {
    hub.resetRealtimeForTests();
    process.env.PLATFORM_REALTIME_SAFETY_POLL_MS = "700";
    const page = fakePage();
    const head = (await hub.pollRealtimeEvents(org, "alice", 0)).next;
    await hub.attachRealtimeConnection(page.request, page.reply, { orgId: org, userId: "alice", after: head });
    await until(() => notify.postgresListenerUp(), "the listener");
    await otherProcess(PUBLISH, { TEST_ORG: org, TEST_TOPIC: "test.silent", TEST_SUPPRESS_NOTIFY: "1" });
    await until(() => page.topics().includes("test.silent"), "the event with no notification", 5_000);
    assert.deepEqual(page.topics(), ["test.silent"]);
    page.close();
    hub.resetRealtimeForTests();
    process.env.PLATFORM_REALTIME_SAFETY_POLL_MS = "600000";
  });

  await t.test("rosters match the polled roster for join, leave, expiry and idleness across two processes", async () => {
    const scope = "project:1";
    const rosters: unknown[][] = [];
    const stop = await presence.openPresence({ orgId: org, scope, userId: "Bill", name: "Bill", authorize: async () => {} }, (event, data) => { if (event === "presence") rosters.push(data as unknown[]); });
    const same = async (what: string) => assert.deepEqual(rosters.at(-1), (await presence.presenceRoster(org, scope)).map(row => ({ ...row })), what);
    assert.deepEqual(rosters, [[{ user_id: "Bill", name: "Bill" }]], "the first roster arrives before openPresence returns");
    await until(() => notify.postgresListenerUp(), "the listener");

    // Join and leave in another process.
    const other = otherProcess(VIEW, { TEST_ORG: org, TEST_SCOPE: scope, TEST_HOLD_MS: "1500" });
    await until(() => rosters.length === 2, "the other process's viewer to join");
    assert.deepEqual(rosters[1], [{ user_id: "Bill", name: "Bill" }, { user_id: "Sam", name: "Sam" }]);
    await same("after a join elsewhere");
    await until(() => rosters.length === 3, "the other process's viewer to leave", 8_000);
    assert.deepEqual(rosters[2], [{ user_id: "Bill", name: "Bill" }]);
    await same("after a leave elsewhere");
    await other;

    // A second tab of the same person changes nothing; closing one leaves the other.
    const second = await presence.openPresence({ orgId: org, scope, userId: "Bill", name: "Bill", authorize: async () => {} }, () => {});
    second();
    await sleep(300);
    assert.equal(rosters.length, 3, "the roster is sent only when it changes");

    // A server that died: its session stops counting when it expires, with nobody saying so.
    const expires = Date.now() + 1_500;
    await postgres.queryPostgres("INSERT INTO platform_view_presence(session_id,organization_id,scope,user_id,name,expires_at) VALUES($1,$2,$3,'Ghost','Ghost',$4)", [randomUUID(), org, scope, expires]);
    const third = await presence.openPresence({ orgId: org, scope, userId: "Bill", name: "Bill", authorize: async () => {} }, () => {});
    assert.deepEqual(rosters.at(-1), [{ user_id: "Bill", name: "Bill" }, { user_id: "Ghost", name: "Ghost" }]);
    await until(() => rosters.length === 5, "the dead session to expire", 5_000);
    assert.ok(Date.now() >= expires, "not before its expiry");
    assert.ok(Date.now() - expires < 1_000, "and promptly after it");
    assert.deepEqual(rosters[4], [{ user_id: "Bill", name: "Bill" }]);
    await same("after an expiry");
    third();
    stop();

    // Who is online: active turns to away with no write and no read; activity from another tab turns it back.
    const online: any[][] = [];
    let sessionId = "";
    const stopOnline = await presence.openPresence({ orgId: org, scope: "online", userId: "Bill", name: "Bill", authorize: async () => {} },
      (event, data) => { if (event === "presence") online.push(data as any[]); else if (event === "session") sessionId = (data as { session_id: string }).session_id; });
    assert.equal(online.at(-1)![0].status, "active");
    await sleep(500); // the leaves above finish their own writes first
    assert.equal(online.at(-1)![0].status, "active");
    const idle = await postgres.measurePostgresUsage(async () => { await until(() => online.at(-1)![0].status === "away", "the person to go idle", 4_000); }, { keepStatements: true });
    assert.deepEqual(idle.usage.statements, [], "going idle is computed, not read");
    assert.deepEqual(online.at(-1), (await presence.presenceRoster(org, "online")).map(row => ({ ...row })));
    assert.equal(await presence.recordPresenceActivity(org, "Bill", sessionId), true);
    await until(() => online.at(-1)![0].status === "active", "activity to show");
    assert.deepEqual(online.at(-1), (await presence.presenceRoster(org, "online")).map(row => ({ ...row })));
    stopOnline();
    await sleep(300);
    assert.deepEqual(presence.presenceState(), { sessions: 0, watchers: 0, listening: false });
  });

  await t.test("an idle watched page and an idle process make no database queries", async () => {
    const page = fakePage();
    const head = (await hub.pollRealtimeEvents(org, "alice", 0)).next;
    await hub.attachRealtimeConnection(page.request, page.reply, { orgId: org, userId: "alice", after: head });
    const stops = [
      await presence.openPresence({ orgId: org, scope: "online", userId: "alice", name: "Alice", authorize: async () => {} }, () => {}),
      await presence.openPresence({ orgId: org, scope: "project:9", userId: "alice", name: "Alice", authorize: async () => {} }, () => {})
    ];
    await until(() => notify.postgresListenerUp(), "the listener");
    await sleep(500);
    // Before: 4 event reads a second for the process and a roster read every 750 ms for each of the two views.
    const watched = await postgres.measurePostgresUsage(() => sleep(6_000), { keepStatements: true });
    assert.deepEqual(watched.usage.statements, [], "between heartbeats an idle page with two presences costs nothing");
    assert.equal(watched.usage.acquisitions, 0);
    for (const stop of stops) stop();
    page.close();
    await sleep(300);
    // The last page left: the next safety pass finds nobody to read for and lets the listener go.
    await hub.syncReplicaRealtime();
    assert.deepEqual(hub.realtimeReplicationState(), { listening: false, listener_up: false, safety_poll: false });
    assert.equal(notify.postgresListenerState().connected, false, "an idle process holds no listener connection");
    const idle = await postgres.measurePostgresUsage(() => sleep(2_000), { keepStatements: true });
    assert.deepEqual(idle.usage.statements, []);
  });
});
