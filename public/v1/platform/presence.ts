import { randomUUID } from "node:crypto";
import path from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import { openSqlStore, type SqlStore } from "./sql_store.js";
import { env } from "../src/config/env.js";
import { isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { listenPostgres, notifyPostgres, postgresListenerUp } from "./postgres_notify.js";

// Ephemeral sessions live in shared SQL so separate API replicas see one roster.
//
// A roster is read from the database when it can have changed, not on a loop:
// when someone joins, leaves or reports activity (the process that wrote it
// tells the others with a NOTIFY), and when a session is due to expire. The
// away/active switch needs no read at all. Each session's row is refreshed
// every PRESENCE_REFRESH_MS; a server that dies leaves rows that stop counting
// PRESENCE_TTL_MS after their last refresh.
export const PRESENCE_REFRESH_MS = 30_000;
export const PRESENCE_TTL_MS = 75_000;
const TTL = PRESENCE_TTL_MS;
/** Without PostgreSQL there is no NOTIFY: processes sharing the SQLite file see each other by reading, as before. */
const SQLITE_ROSTER_POLL_MS = 750;
/** While the listener is reconnecting, notifications are not heard: read on a short loop until it is back. */
const LISTENER_DOWN_ROSTER_POLL_MS = 2_000;
const HEARTBEAT_FRAME_MS = 10_000;
const PRESENCE_TICK_MS = 5_000;
export const PRESENCE_NOTIFY_CHANNEL = "platform_presence";
const processId = randomUUID();
export const PRESENCE_IDLE_MS = Math.max(1_000, Number(process.env.PLATFORM_PRESENCE_IDLE_MS) || 5 * 60_000);
let store: SqlStore | undefined;
const streams = new Set<() => void>();
export function closePresenceStreams() { for (const close of streams) close(); }
function database() {
  return store ||= openSqlStore({ id: "platform-presence", schemaVersion: 3, filename: path.resolve(process.env.PLATFORM_STORAGE_ROOT || "./storage/platform", "presence.sqlite"), initialize: async db => {
    await db.exec(`CREATE TABLE IF NOT EXISTS platform_view_presence (
      session_id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, scope TEXT NOT NULL,
      user_id TEXT NOT NULL, name TEXT NOT NULL, expires_at BIGINT NOT NULL);
      CREATE INDEX IF NOT EXISTS platform_view_presence_scope ON platform_view_presence(organization_id, scope, expires_at);
      CREATE TABLE IF NOT EXISTS platform_presence_activity (session_id TEXT PRIMARY KEY, last_active_at BIGINT NOT NULL);
      CREATE INDEX IF NOT EXISTS platform_view_presence_expiry ON platform_view_presence(expires_at);`);
  }});
}
/**
 * Rows left by sessions that never closed (a lost server). Every read already
 * ignores them, so this only reclaims space: it runs on a timer while this
 * process carries a presence, not on each open.
 */
export const PRESENCE_SWEEP_MS = TTL;
let sweepTimer: NodeJS.Timeout | undefined;
export async function sweepExpiredPresence() {
  const db = database();
  await db.prepare("DELETE FROM platform_view_presence WHERE expires_at<=?").run(Date.now());
  await db.exec("DELETE FROM platform_presence_activity WHERE session_id NOT IN (SELECT session_id FROM platform_view_presence)");
}
function scheduleSweep() {
  if (sweepTimer) return;
  sweepTimer = setTimeout(() => {
    sweepTimer = undefined;
    if (!streams.size) return;
    void sweepExpiredPresence().catch(() => {}).finally(() => { if (streams.size) scheduleSweep(); });
  }, PRESENCE_SWEEP_MS);
  sweepTimer.unref();
}
export async function presenceRoster(orgId: string, scope: string) {
  if (scope === "online") return database().prepare(`SELECT p.user_id, MAX(p.name) AS name,
    CASE WHEN MAX(a.last_active_at)>? THEN 'active' ELSE 'away' END AS status,
    MAX(a.last_active_at) AS last_active_at
    FROM platform_view_presence p LEFT JOIN platform_presence_activity a ON a.session_id=p.session_id
    WHERE p.organization_id=? AND p.scope='online' AND p.expires_at>? GROUP BY p.user_id ORDER BY p.user_id`).all(Date.now() - PRESENCE_IDLE_MS, orgId, Date.now());
  return database().prepare(`SELECT user_id, MAX(name) AS name FROM platform_view_presence
    WHERE organization_id=? AND scope=? AND expires_at>? GROUP BY user_id ORDER BY user_id`).all(orgId, scope, Date.now());
}
// --- Rosters pushed to this process's viewers --------------------------------

type RosterRow = { user_id: unknown; name: unknown; last_active_at?: unknown };
type Subscriber = { signature: string; send: (roster: unknown[]) => void; fail: () => void };
type Watcher = {
  orgId: string; scope: string; subscribers: Set<Subscriber>; rows: RosterRow[];
  /** When the next session of this roster stops counting unless it is refreshed first. */
  nextExpiry: number; lastRead: number;
  reading: Promise<void> | null; queued: Promise<void> | null; timer?: NodeJS.Timeout;
};
const watchers = new Map<string, Watcher>();
let stopListening: (() => void) | undefined;
const watcherKey = (orgId: string, scope: string) => `${orgId}\n${scope}`;

/** The roster as presenceRoster returns it, at this instant, from the rows last read. */
function rosterNow(watcher: Watcher) {
  if (watcher.scope !== "online") return watcher.rows.map(row => ({ user_id: row.user_id, name: row.name }));
  const idleBefore = Date.now() - PRESENCE_IDLE_MS;
  return watcher.rows.map(row => ({ user_id: row.user_id, name: row.name,
    status: row.last_active_at !== null && Number(row.last_active_at) > idleBefore ? "active" : "away", last_active_at: row.last_active_at }));
}
function emitRoster(watcher: Watcher) {
  const roster = rosterNow(watcher), signature = JSON.stringify(roster);
  for (const subscriber of [...watcher.subscribers]) {
    if (subscriber.signature === signature) continue;
    subscriber.signature = signature;
    subscriber.send(roster);
  }
}
function rosterPollMs() {
  if (!isFirstMeasurePostgresEnabled()) return SQLITE_ROSTER_POLL_MS;
  return postgresListenerUp() ? Infinity : LISTENER_DOWN_ROSTER_POLL_MS;
}
/** Wakes the watcher at the next moment its roster can change without anyone telling it. */
function scheduleWatcher(watcher: Watcher) {
  clearTimeout(watcher.timer);
  watcher.timer = undefined;
  if (!watcher.subscribers.size) return;
  const now = Date.now();
  const readAt = Math.min(watcher.nextExpiry, watcher.lastRead + rosterPollMs());
  // "active" turns to "away" PRESENCE_IDLE_MS after the last activity, with no write anywhere.
  let idleAt = Infinity;
  if (watcher.scope === "online") for (const row of watcher.rows) {
    const at = row.last_active_at === null ? 0 : Number(row.last_active_at) + PRESENCE_IDLE_MS;
    if (at > now && at < idleAt) idleAt = at;
  }
  const at = Math.min(readAt, idleAt);
  if (!Number.isFinite(at)) return;
  watcher.timer = setTimeout(() => {
    watcher.timer = undefined;
    if (Date.now() >= readAt) void refreshWatcher(watcher);
    else { emitRoster(watcher); scheduleWatcher(watcher); }
  }, Math.min(2_000_000_000, Math.max(1, at - now)));
  watcher.timer.unref();
}
/** Reads the roster and sends it to the viewers it changed for. A call during a read is answered by one more read after it. */
function refreshWatcher(watcher: Watcher): Promise<void> {
  if (watcher.reading) return watcher.queued ??= watcher.reading.then(() => { watcher.queued = null; return refreshWatcher(watcher); });
  return watcher.reading = (async () => {
    try {
      const now = Date.now();
      const rows = watcher.scope === "online"
        ? await database().prepare(`SELECT p.user_id, MAX(p.name) AS name, MAX(a.last_active_at) AS last_active_at, MIN(p.expires_at) AS next_expiry
            FROM platform_view_presence p LEFT JOIN platform_presence_activity a ON a.session_id=p.session_id
            WHERE p.organization_id=? AND p.scope='online' AND p.expires_at>? GROUP BY p.user_id ORDER BY p.user_id`).all(watcher.orgId, now)
        : await database().prepare(`SELECT user_id, MAX(name) AS name, MIN(expires_at) AS next_expiry FROM platform_view_presence
            WHERE organization_id=? AND scope=? AND expires_at>? GROUP BY user_id ORDER BY user_id`).all(watcher.orgId, watcher.scope, now);
      watcher.lastRead = now;
      watcher.nextExpiry = rows.reduce((least, row) => Math.min(least, Number(row.next_expiry)), Infinity);
      watcher.rows = rows.map(row => ({ user_id: row.user_id, name: row.name, last_active_at: row.last_active_at ?? null }));
      emitRoster(watcher);
    } catch {
      // As before: a viewer whose roster cannot be read is told its presence ended, and asks again.
      for (const subscriber of [...watcher.subscribers]) subscriber.fail();
    } finally {
      watcher.reading = null;
      scheduleWatcher(watcher);
    }
  })();
}
function onPresenceNotify(payload: string) {
  let parts: unknown;
  try { parts = JSON.parse(payload); } catch { return; }
  if (!Array.isArray(parts) || parts[0] === processId) return;
  const watcher = watchers.get(watcherKey(String(parts[1]), String(parts[2])));
  if (watcher) void refreshWatcher(watcher);
}
/** A roster changed here: this process's viewers of it read now, and every other process is told. */
function rosterChanged(orgId: string, scope: string) {
  const watcher = watchers.get(watcherKey(orgId, scope));
  if (watcher) void refreshWatcher(watcher);
  void notifyPostgres(PRESENCE_NOTIFY_CHANNEL, JSON.stringify([processId, orgId, scope])).catch(() => {});
}
/** Adds a viewer to a roster's watcher and resolves once it has been sent a roster read after it joined. */
async function watchRoster(orgId: string, scope: string, subscriber: Subscriber) {
  const key = watcherKey(orgId, scope);
  let watcher = watchers.get(key);
  if (!watcher) {
    watcher = { orgId, scope, subscribers: new Set(), rows: [], nextExpiry: Infinity, lastRead: 0, reading: null, queued: null };
    watchers.set(key, watcher);
    // `onUp`: the listener (re)connected, so changes made meanwhile were not heard.
    stopListening ??= listenPostgres(PRESENCE_NOTIFY_CHANNEL, onPresenceNotify, () => { for (const each of watchers.values()) void refreshWatcher(each); });
  }
  watcher.subscribers.add(subscriber);
  await refreshWatcher(watcher);
  const current = watcher;
  return () => {
    current.subscribers.delete(subscriber);
    if (current.subscribers.size) return;
    clearTimeout(current.timer);
    if (watchers.get(key) === current) watchers.delete(key);
    if (!watchers.size) { stopListening?.(); stopListening = undefined; }
  };
}
/** For tests and health: what this process is doing for presence. */
export function presenceState() { return { sessions: sessions.size, watchers: watchers.size, listening: !!stopListening }; }

export async function recordPresenceActivity(orgId: string, userId: string, sessionId: string) {
  const result = await database().prepare(`UPDATE platform_presence_activity SET last_active_at=? WHERE session_id=? AND EXISTS
    (SELECT 1 FROM platform_view_presence p WHERE p.session_id=? AND p.organization_id=? AND p.user_id=? AND p.scope='online' AND p.expires_at>?)`)
    .run(Date.now(), sessionId, sessionId, orgId, userId, Date.now());
  if (result.changes > 0) rosterChanged(orgId, "online");
  return result.changes > 0;
}
export type PresenceInput = {
  orgId: string; scope: string; userId: string; name: string; activityAgeMs?: number; authorize: () => Promise<unknown>;
};

// --- Sessions this process carries --------------------------------------------

type Session = { id: string; input: PresenceInput; refreshed: number; framed: number; busy: boolean; send: (event: "heartbeat", data: null) => void; shut: () => void; closed: () => boolean };
const sessions = new Set<Session>();
let presenceTimer: NodeJS.Timeout | undefined;
function schedulePresenceTick() {
  if (presenceTimer || !sessions.size) return;
  presenceTimer = setTimeout(() => {
    presenceTimer = undefined;
    void presenceTick().catch(() => {}).finally(schedulePresenceTick);
  }, PRESENCE_TICK_MS);
  presenceTimer.unref();
}
/**
 * Keeps this process's sessions alive: each one's access is checked again and
 * its row refreshed every PRESENCE_REFRESH_MS, all due rows in one statement.
 */
async function presenceTick() {
  const now = Date.now();
  for (const session of sessions) {
    if (session.closed() || now - session.framed < HEARTBEAT_FRAME_MS) continue;
    session.framed = now;
    session.send("heartbeat", null);
  }
  const due = [...sessions].filter(session => !session.busy && !session.closed() && now - session.refreshed >= PRESENCE_REFRESH_MS);
  if (!due.length) return;
  for (const session of due) session.busy = true;
  try {
    const allowed: Session[] = [];
    for (let start = 0; start < due.length; start += 8) {
      await Promise.all(due.slice(start, start + 8).map(async session => {
        try { await session.input.authorize(); if (!session.closed()) allowed.push(session); }
        catch { session.shut(); }
      }));
    }
    for (let start = 0; start < allowed.length; start += 200) {
      const chunk = allowed.slice(start, start + 200);
      try {
        await database().prepare(`UPDATE platform_view_presence SET expires_at=? WHERE session_id IN (${chunk.map(() => "?").join(",")})`).run(Date.now() + TTL, ...chunk.map(session => session.id));
        for (const session of chunk) session.refreshed = Date.now();
      } catch { for (const session of chunk) session.shut(); }
    }
  } finally { for (const session of due) session.busy = false; }
}

/**
 * One viewer's presence for as long as the returned stop is not called: the
 * session row, its refresh, and the roster sent whenever it changes. It runs
 * on whatever carries `send` — a channel of the platform stream for the
 * portal, the legacy single-purpose stream for older clients.
 */
export async function openPresence(input: PresenceInput, send: (event: "session" | "presence" | "heartbeat", data: unknown) => void, ended: () => void = () => {}) {
  const db = database();
  const id = randomUUID();
  await db.prepare("INSERT INTO platform_view_presence(session_id,organization_id,scope,user_id,name,expires_at) VALUES(?,?,?,?,?,?)")
    .run(id, input.orgId, input.scope, input.userId, input.name, Date.now() + TTL);
  if (input.scope === "online") await db.prepare("INSERT INTO platform_presence_activity(session_id,last_active_at) VALUES(?,?)").run(id, Date.now() - (input.activityAgeMs || 0));
  let closed = false;
  let unwatch: (() => void) | undefined;
  const stop = () => {
    if (closed) return;
    closed = true;
    streams.delete(shut);
    sessions.delete(session);
    unwatch?.();
    void Promise.allSettled([
      db.prepare("DELETE FROM platform_view_presence WHERE session_id=?").run(id),
      db.prepare("DELETE FROM platform_presence_activity WHERE session_id=?").run(id)
    ]).then(() => rosterChanged(input.orgId, input.scope));
  };
  // Shutting every presence down (process exit, tests) also tells its carrier.
  const shut = () => { if (!closed) { stop(); ended(); } };
  const session: Session = { id, input, refreshed: Date.now(), framed: Date.now(), busy: false, send, shut, closed: () => closed };
  streams.add(shut);
  sessions.add(session);
  scheduleSweep();
  schedulePresenceTick();
  if (input.scope === "online") send("session", { session_id: id });
  // Everyone else's viewers learn of the join; this viewer gets its first roster before this returns.
  void notifyPostgres(PRESENCE_NOTIFY_CHANNEL, JSON.stringify([processId, input.orgId, input.scope])).catch(() => {});
  const release = await watchRoster(input.orgId, input.scope, { signature: "", send: roster => { if (!closed) send("presence", roster); }, fail: shut });
  if (closed) release(); else unwatch = release;
  return stop;
}

/** The single-purpose presence stream. The portal uses the platform stream's `presence:` channel instead. */
export async function attachPresence(request: FastifyRequest, reply: FastifyReply, input: PresenceInput) {
  // Frames wait until the response has started, so a failure before then is an ordinary API error.
  const pending: string[] = [];
  let write = (frame: string) => { pending.push(frame); };
  let finished = false;
  const stop = await openPresence(input, (event, data) => write(event === "heartbeat" ? ": heartbeat\n\n" : `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`), () => { finished = true; try { reply.raw.end(); } catch { /* closed */ } });
  const origin = String(request.headers.origin || "");
  reply.hijack();
  reply.raw.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no", Connection: "keep-alive",
    ...(origin && env.corsOrigins.includes(origin) ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true", Vary: "Origin" } : {}) });
  request.raw.socket.setTimeout(0);
  request.raw.socket.setNoDelay(true);
  const close = () => { stop(); try { reply.raw.end(); } catch { /* closed */ } };
  reply.raw.on("close", close);
  write = frame => { try { reply.raw.write(frame); } catch { close(); } };
  for (const frame of pending.splice(0)) write(frame);
  if (finished || reply.raw.destroyed || request.raw.aborted) close();
}
