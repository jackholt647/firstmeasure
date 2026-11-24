import { publishRealtimeEvent } from "../platform/realtime.js";

/**
 * What an app's development version reported from a builder's browser: errors and log lines (docs/architecture/
 * app-studio.md, "Seeing the app"). Kept in memory, newest last, a hundred per app: enough for the person building
 * and the assistant to see what just went wrong, and never a record of anything. Only development frames report,
 * and only people who build apps can post or read.
 */
export type ConsoleEntry = { level: "error" | "warning" | "info"; message: string; stack: string; line: number; column: number; surface: string; at: number; user_id: string };

const buffers = new Map<string, ConsoleEntry[]>();
const LIMIT = 100;

export function recordConsole(organizationId: string, appId: string, userId: string, entries: unknown[]): number {
  const key = `${organizationId}:${appId}`;
  const list = buffers.get(key) || [];
  let added = 0;
  for (const raw of entries.slice(0, 20)) {
    const entry = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const message = String(entry.message ?? "").slice(0, 2000);
    if (!message) continue;
    list.push({ level: entry.level === "error" || entry.level === "warning" ? entry.level : "info", message, stack: String(entry.stack ?? "").slice(0, 4000), line: Number(entry.line) || 0, column: Number(entry.column) || 0,
      surface: String(entry.surface ?? "").slice(0, 40), at: Date.now(), user_id: userId });
    added += 1;
  }
  if (list.length > LIMIT) list.splice(0, list.length - LIMIT);
  buffers.set(key, list);
  if (buffers.size > 500) buffers.delete(buffers.keys().next().value as string);
  if (added) void publishRealtimeEvent({ organization_id: organizationId, topic: `app-studio.app.${appId}.console`, user_ids: [userId], payload: { app_id: appId, added } }).catch(() => null);
  return added;
}

export function recentConsole(organizationId: string, appId: string, limit = 40) {
  return (buffers.get(`${organizationId}:${appId}`) || []).slice(-limit).map(({ user_id: _user, ...entry }) => ({ ...entry, at: new Date(entry.at).toISOString() }));
}

export function clearConsole(organizationId: string, appId: string) { buffers.delete(`${organizationId}:${appId}`); }
