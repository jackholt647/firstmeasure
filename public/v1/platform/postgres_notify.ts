import type pg from "pg";
import { createPostgresDedicatedClient, isFirstMeasurePostgresEnabled, queryPostgres } from "../src/database/postgres.js";

/**
 * Wake-ups between API processes over PostgreSQL LISTEN/NOTIFY.
 *
 * A process that has something to wait for (a connected page's events, a
 * watched roster) holds ONE dedicated connection that listens on every channel
 * asked for here; with nothing to wait for it holds none. LISTEN needs a
 * session, so this connection must reach PostgreSQL directly and never go
 * through a transaction-mode pooler; NOTIFY is an ordinary statement and may.
 *
 * A notification is only a hint to go and read. It can be lost (the listener
 * was reconnecting, the publisher crashed between commit and notify), so every
 * consumer also re-reads on `onUp` (the listener just connected) and keeps a
 * slow poll of its own while `postgresListenerUp()` is false or as a safety net.
 */
type Handler = { onNotify: (payload: string) => void; onUp?: () => void };
const handlers = new Map<string, Set<Handler>>();
let client: pg.Client | undefined;
let connecting: Promise<void> | undefined;
let up = false;
let retryTimer: NodeJS.Timeout | undefined;
let retryMs = 0;
let generation = 0;
let suppressed = false;

export const POSTGRES_NOTIFY_RETRY_MIN_MS = 500;
export const POSTGRES_NOTIFY_RETRY_MAX_MS = 30_000;

/** True while the dedicated connection is listening: notifications sent now will arrive. */
export function postgresListenerUp() { return up; }
/** For health and tests. */
export function postgresListenerState() { return { up, connected: !!client, channels: [...handlers.keys()], retry_ms: retryMs }; }

function quoted(channel: string) {
  if (!/^[a-z_][a-z0-9_]*$/.test(channel)) throw new Error("Invalid notification channel.");
  return `"${channel}"`;
}

function drop(current: pg.Client | undefined) {
  if (!current) return;
  if (client === current) { client = undefined; up = false; }
  current.removeAllListeners("notification");
  current.removeAllListeners("end");
  // A late error on a connection being closed must not become an unhandled 'error' event.
  current.removeAllListeners("error");
  current.on("error", () => {});
  void current.end().catch(() => {});
}

function scheduleRetry() {
  if (retryTimer || !handlers.size) return;
  retryMs = Math.min(POSTGRES_NOTIFY_RETRY_MAX_MS, retryMs ? retryMs * 2 : POSTGRES_NOTIFY_RETRY_MIN_MS);
  // Jitter, so every process does not reconnect in the same instant after a database restart.
  retryTimer = setTimeout(() => { retryTimer = undefined; void connect(); }, retryMs / 2 + Math.random() * retryMs / 2);
  retryTimer.unref?.();
}

async function connect() {
  if (client || connecting || !handlers.size) return;
  const mine = ++generation;
  connecting = (async () => {
    const next = createPostgresDedicatedClient("firstmate-realtime-listener");
    const lost = () => {
      if (client !== next) return;
      drop(next);
      scheduleRetry();
    };
    next.on("error", lost);
    next.on("end", lost);
    next.on("notification", message => {
      if (client !== next) return;
      for (const handler of handlers.get(message.channel) || []) {
        try { handler.onNotify(message.payload || ""); } catch { /* one consumer's failure is its own */ }
      }
    });
    try {
      await next.connect();
      // The listener must never keep a finished process alive.
      (next as unknown as { connection?: { stream?: { unref?: () => void } } }).connection?.stream?.unref?.();
      // A channel asked for while this connects is listened to before the connection is announced.
      const listening = new Set<string>();
      for (let missing = [...handlers.keys()]; missing.length; missing = [...handlers.keys()].filter(channel => !listening.has(channel))) {
        for (const channel of missing) { await next.query(`LISTEN ${quoted(channel)}`); listening.add(channel); }
      }
    } catch {
      next.removeAllListeners("error"); next.on("error", () => {});
      void next.end().catch(() => {});
      if (mine === generation) scheduleRetry();
      return;
    }
    if (mine !== generation || !handlers.size) { next.removeAllListeners(); next.on("error", () => {}); void next.end().catch(() => {}); return; }
    client = next; up = true; retryMs = 0;
    // Anything published before this moment was not heard: every consumer reads once now.
    for (const set of handlers.values()) for (const handler of set) { try { handler.onUp?.(); } catch { /* as above */ } }
  })().finally(() => { connecting = undefined; });
  await connecting;
}

/**
 * Starts listening on a channel and returns how to stop. `onUp` runs each time
 * the listener (re)connects, when notifications may have been missed. Outside
 * PostgreSQL mode nothing is listened to and the consumer keeps its own poll.
 */
export function listenPostgres(channel: string, onNotify: (payload: string) => void, onUp?: () => void) {
  if (!isFirstMeasurePostgresEnabled()) return () => {};
  quoted(channel);
  const handler: Handler = { onNotify, ...(onUp ? { onUp } : {}) };
  let set = handlers.get(channel);
  const added = !set;
  if (!set) { set = new Set(); handlers.set(channel, set); }
  set.add(handler);
  if (client && added) {
    const current = client;
    // Until LISTEN returns, this channel is not heard: tell the new consumer when it is.
    void current.query(`LISTEN ${quoted(channel)}`).then(() => { if (client === current) onUp?.(); }, () => { if (client === current) { drop(current); scheduleRetry(); } });
  } else if (client) queueMicrotask(() => { if (client && set!.has(handler)) onUp?.(); });
  else void connect();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    set!.delete(handler);
    if (set!.size) return;
    handlers.delete(channel);
    if (!handlers.size) closePostgresListener();
    else if (client) void client.query(`UNLISTEN ${quoted(channel)}`).catch(() => {});
  };
}

/** Wakes every process listening on the channel. Inside a transaction the wake-up is sent when it commits. */
export async function notifyPostgres(channel: string, payload: string, runner?: { query: (text: string, values?: unknown[]) => Promise<unknown> }) {
  if (suppressed || !isFirstMeasurePostgresEnabled()) return;
  quoted(channel);
  if (runner) await runner.query("SELECT pg_notify($1, $2)", [channel, payload]);
  else await queryPostgres("SELECT pg_notify($1, $2)", [channel, payload]);
}

/** Closes the dedicated connection. Consumers that are still registered reconnect it on their next `listenPostgres`. */
export function closePostgresListener() {
  generation++;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = undefined; retryMs = 0;
  drop(client);
  client = undefined; up = false;
}

/** Tests: send no notifications, so only the fallback polls can deliver. */
export function suppressPostgresNotifyForTests(value: boolean) { suppressed = value; }
/** Tests: lose the connection as a network failure would, without telling the listener it was closed on purpose. */
export function breakPostgresListenerForTests() {
  (client as unknown as { connection?: { stream?: { destroy?: () => void } } } | undefined)?.connection?.stream?.destroy?.();
}
