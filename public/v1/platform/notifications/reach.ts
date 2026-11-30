// Whether a notification would reach a person (GP-393): the one programmatic answer an agent's tool gives whenever it
// promises to tell someone something ("I'll let you know when it's signed") or makes something that notifies them (a
// reminder, a notification rule), so the agent never has to work it out. It reads what delivery reads: the
// Notifications app, the person's preferences (effective, with locks), and for push an active device in their branch.
// Nothing is written; turning a notification on is turnOnNotification, through the ordinary preference writer.

import { isAppFlagEnabled } from "../app_flags.js";
import { backgroundAuthContext, hasPermission, type PlatformAuthContext } from "../auth.js";
import { builtInEventDefinitions } from "../notification_catalog.js";
import { notificationPreferenceEnabled, preferenceKeyForNotification, saveNotificationPreferences } from "../notification_delivery.js";
import { listDocuments, readDocument } from "../storage.js";
import { preferencesForNote } from "./configuration.js";

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};

/** What would be told: a work event (`event: "document.signed"`) or a notification's own fields (an assistant reminder). */
export type NotificationTarget = { event?: string; note?: Json };
export type NotificationReach = {
  /** The person is told, in the app or by push. */
  on: boolean;
  /** The Notifications app is on for the organization. */
  app: boolean;
  in_app: boolean;
  push: boolean;
  /** Active phones registered for push in the person's branch. */
  push_devices: number;
  /** The person may not see what it is about (a work event's permission): turning it on would not help. */
  not_allowed?: boolean;
  preference_key: string;
  label: string;
};

function noteFor(target: NotificationTarget, branchId: string): { note: Json; label: string; permission: string } {
  if (target.event) {
    const key = `event.${target.event}`, definition = builtInEventDefinitions().find((entry) => entry.key === key);
    return { note: { preference_key: key, category: definition?.category, source: "work.event", branch_id: branchId }, label: definition?.label || target.event, permission: definition?.permission || "" };
  }
  const note: Json = { branch_id: branchId, ...obj(target.note) };
  return { note, label: String(note.title || note.category || "notification"), permission: "" };
}

/** `auth`: the person's own context when they are the one asking (else their background context is read). */
export async function notificationReach(orgId: string, userId: string, branchId: string, target: NotificationTarget, auth?: PlatformAuthContext | null): Promise<NotificationReach> {
  const branch = branchId || "default";
  const { note, label, permission } = noteFor(target, branch);
  const app = await isAppFlagEnabled(orgId, "apps", "notifications");
  const user = await readDocument(orgId, "users", userId).catch(() => null);
  const raw = obj(obj(user?.data).notification_preferences);
  // A work event goes by the stored preference (notifyWorkEvent reads it as stored: explicitly on); anything else by the
  // person's effective preferences, as delivery reads them.
  const preferences = target.event ? raw : await preferencesForNote(orgId, userId, note, raw).catch(() => raw);
  const key = target.event ? String(note.preference_key || "") : preferenceKeyForNotification(note);
  const inApp = target.event ? obj(raw.in_app)[key] === true : notificationPreferenceEnabled(preferences, note, "in_app");
  const push = target.event ? obj(raw.push)[key] === true : notificationPreferenceEnabled(preferences, note, "push");
  const devices = (await listDocuments(orgId, "notification_devices").catch(() => [])).map((doc) => obj(doc.data))
    .filter((device) => String(device.user_id || "") === userId && device.active !== false && String(device.branch_id || "default") === branch).length;
  let notAllowed = false;
  if (permission) {
    const who = auth && auth.userId === userId ? auth : await backgroundAuthContext(orgId, userId).catch(() => null);
    notAllowed = !who || !hasPermission(who, permission);
  }
  return { on: app && !notAllowed && (inApp || push), app, in_app: inApp, push, push_devices: devices, ...(notAllowed ? { not_allowed: true } : {}), preference_key: key, label };
}

/**
 * Turns a work event's notification on for the person, in the app and by push (the same write the Notifications settings
 * and configure_notification make). The Notifications app being off is the organization's: it is not turned on here.
 */
export async function turnOnNotification(orgId: string, userId: string, branchId: string, target: NotificationTarget, auth?: PlatformAuthContext | null) {
  const before = await notificationReach(orgId, userId, branchId, target, auth);
  if (!before.app) return { ...before, changed: false };
  if (before.not_allowed) return { ...before, changed: false };
  const key = before.preference_key;
  if (!key) return { ...before, changed: false };
  await saveNotificationPreferences(orgId, userId, { in_app: { [key]: true }, push: { [key]: true }, ...(key.startsWith("event.") ? { custom_keys: [key] } : {}) }, branchId || "default");
  return { ...(await notificationReach(orgId, userId, branchId, target, auth)), changed: true };
}
