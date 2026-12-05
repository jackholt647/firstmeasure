import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test("presence is scoped, deduplicates tabs, streams changes, and expires disconnected sessions", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "view-presence-"));
  process.env.PLATFORM_STORAGE_ROOT = directory;
  process.env.PLATFORM_PRESENCE_IDLE_MS = '1000';
  const { attachPresence, presenceRoster, recordPresenceActivity } = await import("../platform/presence.js");
  const { closeSqlStoresForTests } = await import("../platform/sql_store.js");
  const sockets: EventEmitter[] = [];
  async function join(orgId: string, scope: string, userId: string, activityAgeMs=0) {
    const raw = new EventEmitter() as any;
    const frames: string[] = [];
    raw.writeHead = () => {};
    raw.write = (frame: string) => frames.push(frame);
    raw.end = () => {};
    sockets.push(raw);
    await attachPresence({ headers: {}, raw: { socket: { setTimeout() {}, setNoDelay() {} } } } as any,
      { raw, hijack() {} } as any, { orgId, scope, userId, name: userId, activityAgeMs, authorize: async () => {} });
    return { raw, frames };
  }
  try {
    const first = await join("a", "project:1", "Bill");
    const second = await join("a", "project:1", "Bill");
    await join("a", "project:2", "Other project");
    await join("b", "project:1", "Other org");
    assert.deepEqual((await presenceRoster("a", "project:1")).map(row => ({ ...row })), [{ user_id: "Bill", name: "Bill" }]);
    assert.equal((await presenceRoster("a", "online")).length, 0, 'project viewers do not substitute for global tab presence');
    const inactiveTab = await join('a','online','Bill',2000);
    assert.equal((await presenceRoster('a','online'))[0]?.status,'away');
    assert.ok(Number((await presenceRoster('a','online'))[0]?.last_active_at)>0,'away duration has a last activity timestamp');
    const activeTab = await join('a','online','Bill');
    assert.equal((await presenceRoster('a','online')).length,1);
    assert.equal((await presenceRoster('a','online'))[0]?.status,'active','activity in any tab wins');
    activeTab.raw.emit('close');
    assert.equal((await presenceRoster('a','online'))[0]?.status,'away');
    const sessionId=JSON.parse(inactiveTab.frames[0]!.split('data: ')[1]!).session_id;
    assert.equal(await recordPresenceActivity('b','Bill',sessionId),false);
    assert.equal(await recordPresenceActivity('a','Sam',sessionId),false);
    assert.equal(await recordPresenceActivity('a','Bill',sessionId),true);
    assert.equal((await presenceRoster('a','online'))[0]?.status,'active');
    const realNow=Date.now;
    try { Date.now=()=>realNow()+1100;assert.equal((await presenceRoster('a','online'))[0]?.status,'away','open tab goes idle without disconnecting'); }
    finally { Date.now=realNow; }
    inactiveTab.raw.emit('close');
    assert.equal((await presenceRoster('a','online')).length,0,'no tabs means offline');
    await join("a", "project:1", "Sam");
    await new Promise(resolve => setTimeout(resolve, 850));
    assert.match(first.frames.at(-1)!, /Sam/);
    first.raw.emit("close");
    assert.equal((await presenceRoster("a", "project:1")).length, 2, "closing one tab leaves the other tab present");
    second.raw.emit("close");
    assert.deepEqual((await presenceRoster("a", "project:1")).map(row => ({ ...row })), [{ user_id: "Sam", name: "Sam" }]);
    const now = Date.now;
    try {
      Date.now = () => now() + 76_000;
      assert.deepEqual(await presenceRoster("a", "online"), [], "a lost server's sessions expire");
    } finally { Date.now = now; }
    // Expired rows are reclaimed by the sweep timer, not by each open (scaling audit 2026-12-04).
    const { sweepExpiredPresence } = await import("../platform/presence.js");
    const { DatabaseSync } = await import("node:sqlite");
    const counts = () => {
      const file = new DatabaseSync(path.join(directory, "presence.sqlite"), { readOnly: true });
      try { return [Number(file.prepare("SELECT COUNT(*) AS n FROM platform_view_presence").get()!.n), Number(file.prepare("SELECT COUNT(*) AS n FROM platform_presence_activity").get()!.n)]; }
      finally { file.close(); }
    };
    const lost = await join("a", "online", "Lost");
    lost.raw.removeAllListeners("close");
    const before = counts();
    try {
      Date.now = () => now() + 76_000;
      await join("b", "online", "Later");
      assert.deepEqual(counts(), [before[0]! + 1, before[1]! + 1], "opening a presence deletes nothing");
      assert.deepEqual((await presenceRoster("b", "online")).map(row => row.user_id), ["Later"]);
      await sweepExpiredPresence();
      assert.deepEqual(counts(), [1, 1], "the sweep leaves only sessions that have not expired, and their activity");
      assert.deepEqual((await presenceRoster("b", "online")).map(row => row.user_id), ["Later"]);
    } finally { Date.now = now; }
  } finally {
    for (const socket of sockets) socket.emit("close");
    await closeSqlStoresForTests();
    await rm(directory, { recursive: true, force: true });
  }
});
