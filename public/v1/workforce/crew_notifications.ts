/**
 * Notifications for the people doing the work (docs/architecture/notifications.md, "Crew"): the ones about *their*
 * work, which branch-wide event subscriptions do not cover.
 *
 *   crew.schedule      assigned to a visit, taken off one, or one of theirs moved or canceled (category scheduling)
 *   crew.timesheet     a shift of theirs approved or sent back (category tasks)
 *   crew.clock_reminder still clocked in after the organization's `crew.clock_reminder_hours` (category tasks)
 *
 * Each is a platform notification with `push: true` for the person it is about, so it reaches the bell and, where
 * the person allows it and the phone app is registered, the phone (FCM/APNs through notification_delivery.ts).
 * Each has its own preference key, shown under "Field work" in Notifications. Ids are stable per change, so a
 * repeat (a retried save, a second sweep) makes nothing twice. Nothing here throws into the caller.
 */
import type { JsonObject } from "./storage.js";

const cleanText = (value: unknown) => String(value ?? "").trim();
const asObject = (value: unknown): JsonObject => (value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {});

export const CREW_NOTIFICATION_KEYS = ["crew.schedule", "crew.timesheet", "crew.clock_reminder"] as const;

const idPart = (value: unknown) => cleanText(value).replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 80);
const list = (value: unknown) => (Array.isArray(value) ? value : []);

/** Makes the notification once: an id that is already stored is left alone (a sweep repeats every minute). */
async function notify(orgId: string, input: JsonObject) {
  try {
    const { readDocument } = await import("../platform/storage.js");
    if (await readDocument(orgId, "notifications", cleanText(input.id)).catch(() => null)) return;
    const { createPlatformNotification } = await import("../platform/api.js");
    await createPlatformNotification(orgId, { status: "active", push: true, passive: true, manual_dismissible: true, ...input });
  } catch (error) {
    console.error("crew notification failed", cleanText(input.id), error);
  }
}

async function crewAppOn(orgId: string) {
  const { isAppFlagEnabled } = await import("../platform/app_flags.js");
  return isAppFlagEnabled(orgId, "apps", "crew").catch(() => false);
}

/** The people an event puts on the work: people named on it and the active members of crews on it. */
export async function eventPeople(orgId: string, eventValue: unknown): Promise<Set<string>> {
  const { eventAssignees, eventAssignedUserIds, eventWindow } = await import("../scheduling/event-model.js");
  const event = asObject(eventValue);
  const people = new Set<string>();
  if (!eventWindow(event)) return people;
  for (const id of eventAssignedUserIds(event)) people.add(id);
  const groups: string[] = [];
  for (const ref of eventAssignees(event)) {
    if (ref.kind === "organization_user") people.add(ref.id);
    if (ref.kind === "resource_group") groups.push(ref.id);
  }
  if (groups.length) {
    const { listResourceGroups } = await import("./storage.js");
    const all = await listResourceGroups(orgId, {}).catch(() => [] as JsonObject[]);
    for (const group of all.map(asObject)) {
      if (!groups.includes(cleanText(group.id)) || cleanText(group.status || "active") !== "active") continue;
      for (const member of list(group.members).map(asObject)) {
        if (cleanText(member.user_id) && cleanText(member.status || "active") === "active") people.add(cleanText(member.user_id));
      }
    }
  }
  return people;
}

/** "Tue, Dec 8, 7:30 AM" in the organization's zone; the date alone for an all-day event. */
function when(event: JsonObject, timeZone: string) {
  const start = new Date(cleanText(event.start_at));
  if (!Number.isFinite(start.getTime())) return "";
  const allDay = event.all_day === true || event.has_specific_time === false;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", ...(allDay ? {} : { hour: "numeric", minute: "2-digit" }) }).format(start);
  } catch (_) {
    return start.toISOString().slice(0, 16).replace("T", " ");
  }
}

/**
 * After a schedule event of a project is saved (platform/api.ts): tells each person the change is about. New on the
 * work: "You're on …". Taken off it, or the visit canceled or unscheduled: "Removed from …". Still on it, but the
 * time changed: "Schedule changed". The person who made the change is not told.
 */
export async function notifyScheduleChange(orgId: string, input: { branchId: string; projectId: string; projectTitle: string; before: unknown; after: unknown; actorUserId: string }) {
  try {
    if (!(await crewAppOn(orgId))) return [];
    const before = asObject(input.before), after = asObject(input.after);
    const [was, now] = await Promise.all([eventPeople(orgId, before), eventPeople(orgId, after)]);
    const moved = cleanText(before.start_at) !== cleanText(after.start_at) || cleanText(before.end_at) !== cleanText(after.end_at);
    const { resolveOrganizationTimezone } = await import("../platform/timezone.js");
    const zone = await resolveOrganizationTimezone(orgId, input.branchId).catch(() => "UTC");
    const title = cleanText(input.projectTitle) || "a project";
    const eventTitle = cleanText(after.title || before.title);
    const what = eventTitle && eventTitle !== title ? `${eventTitle} at ${title}` : title;
    const stamp = idPart(after.updated_at || after.revision || Date.now());
    const sent: string[] = [];
    const send = async (userId: string, change: "assigned" | "removed" | "moved", heading: string, body: string) => {
      if (!userId || userId === input.actorUserId) return;
      await notify(orgId, {
        id: `notification_crew_schedule_${idPart(after.id || before.id)}_${idPart(userId)}_${change}_${stamp}`,
        title: heading, body, kind: "crew_schedule", category: "scheduling", preference_key: "crew.schedule",
        source: "crew_schedule", target_user_ids: [userId], branch_id: input.branchId,
        frontend_action: { kind: "open_project", project_id: input.projectId },
        context: { project_id: input.projectId, event_id: cleanText(after.id || before.id), change }
      });
      sent.push(`${change}:${userId}`);
    };
    for (const userId of now) {
      if (!was.has(userId)) await send(userId, "assigned", `You're on ${what}`, when(after, zone));
      else if (moved) await send(userId, "moved", "Schedule changed", `${what} moved to ${when(after, zone)}`);
    }
    for (const userId of was) {
      if (!now.has(userId)) await send(userId, "removed", `Removed from ${what}`, when(before, zone) ? `Was ${when(before, zone)}` : "");
    }
    return sent;
  } catch (error) {
    console.error("crew schedule notification failed", error);
    return [];
  }
}

/** After a manager approves or sends back a shift (payroll/timesheets.ts): tells the person whose shift it is. */
export async function notifyTimesheetReviewed(orgId: string, shiftValue: unknown, actorUserId: string) {
  const shift = asObject(shiftValue);
  const userId = cleanText(shift.user_id), status = cleanText(shift.approval_status);
  if (!userId || userId === actorUserId || !["approved", "rejected"].includes(status)) return;
  const day = cleanText(shift.clocked_in_at).slice(0, 10);
  const note = cleanText(shift.manager_note);
  await notify(orgId, {
    id: `notification_crew_timesheet_${idPart(shift.id)}_${status}_${idPart(shift.revision)}`,
    title: status === "approved" ? "Shift approved" : "Shift sent back",
    body: status === "approved" ? `Your shift on ${day} was approved.` : (note || `Your shift on ${day} needs a change. Open My timesheets.`),
    kind: "crew_timesheet", category: "tasks", preference_key: "crew.timesheet", source: "crew_timesheet",
    target_user_ids: [userId], frontend_action: { kind: "open_portal_tab", tab: "crew_timesheets" },
    context: { shift_id: cleanText(shift.id), approval_status: status }
  });
}

/**
 * Every minute or so (work/scheduler.ts): each open shift longer than the organization's reminder gets one reminder
 * (per shift: the id is the shift's). `crew.clock_reminder_hours` 0 turns it off.
 */
export async function remindLongShifts(now = Date.now()) {
  const { listExpandedPlatformOrgIds, rawCapabilityValues, isCapabilityEnabled } = await import("../platform/capabilities.js");
  const { listCrewTimeShifts } = await import("./crew_storage.js");
  let reminded = 0;
  const orgIds = await listExpandedPlatformOrgIds();
  for (const orgId of orgIds) {
    try {
      if (!(await isCapabilityEnabled(orgId, "apps.crew")) || !(await isCapabilityEnabled(orgId, "crew.time_clock"))) continue;
      const values = await rawCapabilityValues(orgId);
      // The default is library data (capability_defaults/platform), never code; unset or 0 is off.
      const hours = Number(values["crew.clock_reminder_hours"] || 0);
      if (!Number.isFinite(hours) || hours <= 0) continue;
      for (const shift of (await listCrewTimeShifts(orgId, { status: "active", limit: 1000 })).map(asObject)) {
        const started = Date.parse(cleanText(shift.clocked_in_at));
        if (!Number.isFinite(started) || now - started < hours * 3600_000) continue;
        await notify(orgId, {
          id: `notification_crew_clock_reminder_${idPart(shift.id)}`,
          title: "Still clocked in?",
          body: `You've been on the clock for ${Math.floor((now - started) / 3600_000)} hours. Clock out if you're done for the day.`,
          kind: "crew_clock_reminder", category: "tasks", preference_key: "crew.clock_reminder", source: "crew_time_clock",
          target_user_ids: [cleanText(shift.user_id)], frontend_action: { kind: "open_portal_tab", tab: "crew_timesheets" },
          context: { shift_id: cleanText(shift.id) }
        });
        reminded += 1;
      }
    } catch (error) {
      console.error("crew clock reminder failed", orgId, error);
    }
  }
  return reminded;
}
