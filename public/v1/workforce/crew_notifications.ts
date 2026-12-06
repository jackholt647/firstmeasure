/**
 * Notifications for the people doing the work (docs/architecture/notifications.md, "Crew"): the ones about *their*
 * work, which branch-wide event subscriptions do not cover.
 *
 *   crew.schedule      a new job, one rescheduled, or taken off their schedule (category scheduling)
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

type Words = { text: (namespace: string, key: string, fallback: string, params?: Record<string, unknown>) => string };
type Place = { locale: string; zone: string; words: Words };

/** The organization's language and zone, so the words read as the crew app does. English if anything is missing. */
async function placeOf(orgId: string, branchId = "default"): Promise<Place> {
  const fallback: Words = { text: (_namespace, _key, english, params = {}) => english.replace(/\{(\w+)\}/g, (_, name) => cleanText(params[name])) };
  let locale = "en-US", words = fallback, zone = "UTC";
  try {
    const { companyLocalization } = await import("../platform/localization/settings.js");
    const { serverLanguage } = await import("../platform/localization/server.js");
    const localization = await companyLocalization(orgId, branchId || "default");
    locale = cleanText(localization.context.locale) || locale;
    words = await serverLanguage(localization.context, ["crew"]) as unknown as Words;
  } catch (_) { /* English */ }
  try {
    const { resolveOrganizationTimezone } = await import("../platform/timezone.js");
    zone = (await resolveOrganizationTimezone(orgId, branchId || "default")) || zone;
  } catch (_) { /* UTC */ }
  return { locale, zone, words };
}

/** For tests: the language and zone the words of an organization use. */
export const placeOfForTests = (orgId: string, branchId = "default") => placeOf(orgId, branchId);

function format(place: Place, at: string, options: Intl.DateTimeFormatOptions) {
  const date = new Date(at);
  if (!at || !Number.isFinite(date.getTime())) return null;
  try { return new Intl.DateTimeFormat(place.locale, { timeZone: place.zone, ...options }); }
  catch (_) { return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }); }
}
/** "Sun, Dec 6". */
export function dayText(place: Place, at: string) {
  const formatter = format(place, at, { weekday: "short", month: "short", day: "numeric" });
  return formatter ? formatter.format(new Date(at)) : "";
}
/** "8 AM", "8:30 AM" (no ":00"), or "08:00" where the language uses 24 hours. */
function clockText(place: Place, at: string) {
  const formatter = format(place, at, { hour: "numeric", minute: "2-digit" });
  if (!formatter) return { time: "", period: "" };
  const parts = formatter.formatToParts(new Date(at));
  const period = cleanText(parts.find((part) => part.type === "dayPeriod")?.value);
  const minute = parts.find((part) => part.type === "minute")?.value;
  const hour = cleanText(parts.find((part) => part.type === "hour")?.value);
  if (!period) return { time: formatter.format(new Date(at)), period: "" };
  return { time: minute && minute !== "00" ? `${hour}:${minute}` : hour, period };
}
/** "8–10 AM", "11 AM–1 PM", "7:02 AM–3:30 PM": one period at the end when both share it. */
export function rangeText(place: Place, from: string, to: string) {
  const a = clockText(place, from), b = clockText(place, to);
  if (!a.time) return "";
  if (!b.time || (a.time === b.time && a.period === b.period)) return [a.time, a.period].filter(Boolean).join(" ");
  if (a.period && a.period === b.period) return `${a.time}–${b.time} ${b.period}`;
  return `${[a.time, a.period].filter(Boolean).join(" ")}–${[b.time, b.period].filter(Boolean).join(" ")}`;
}

/**
 * When the person is expected, as Today shows it: "Sun, Dec 6, 8–10 AM arrival" for an arrival window, "Sun, Dec 6,
 * 7:30 AM" for a start time, the day alone for a visit with no time.
 */
export function visitWhen(place: Place, eventValue: unknown) {
  const event = asObject(eventValue);
  const start = cleanText(event.start_at);
  const day = dayText(place, start);
  if (!day) return "";
  const timed = !(event.all_day === true || event.has_specific_time === false || cleanText(event.schedule_granularity) === "date");
  const windowStart = cleanText(event.arrival_window_start_at);
  if (windowStart) {
    const window = rangeText(place, windowStart, cleanText(event.arrival_window_end_at) || windowStart);
    return place.words.text("crew", "cnt_when_arrival", "{day}, {window} arrival", { day: dayText(place, windowStart) || day, window });
  }
  if (!timed) return day;
  return place.words.text("crew", "cnt_when_start", "{day}, {time}", { day, time: rangeText(place, start, start) });
}

/**
 * The job in a few words a crew member knows it by: the kind of work, then whose it is and the street, never an
 * internal list or labor name and the customer once: "Roof Replacement · Grace Okafor, 3420 Erie Ave".
 */
export function jobText(names: { work?: string; customer?: string; address?: string; title?: string }) {
  const customer = cleanText(names.customer);
  const street = cleanText(names.address).split(",")[0]!.trim();
  let work = cleanText(names.work);
  if (!work) {
    // The project's own title without the parts that are the customer or the address ("Okafor — Roof replacement").
    const known = [customer, ...customer.split(/\s+/), street, cleanText(names.address)].map((part) => part.toLowerCase()).filter((part) => part.length > 1);
    work = cleanText(names.title).split(/\s+[—–-]\s+|\s*[:|·]\s+/).map((part) => part.trim())
      .filter((part) => part && !known.includes(part.toLowerCase())).join(" · ");
  }
  const who = [customer, street].filter(Boolean).join(", ");
  return [work, who].filter(Boolean).join(" · ");
}

/**
 * After a schedule event of a project is saved (platform/api.ts): tells each person the change is about, in words a
 * crew member reads at a glance (docs/architecture/notifications.md, "Crew"). New on the work: "New job scheduled".
 * Still on it, but the time changed: "Job rescheduled". Taken off it, or the visit canceled or unscheduled: "Job taken
 * off your schedule". The body is the job and when ("Roof Replacement · Grace Okafor, 3420 Erie Ave · Sun, Dec 6,
 * 8–10 AM arrival"). A tap opens the job (its crew view) or, for a job they are off, their schedule. The person who
 * made the change is not told.
 */
export async function notifyScheduleChange(orgId: string, input: { branchId: string; projectId: string; projectTitle: string; project?: unknown; before: unknown; after: unknown; actorUserId: string }) {
  try {
    if (!(await crewAppOn(orgId))) return [];
    const before = asObject(input.before), after = asObject(input.after);
    const [was, now] = await Promise.all([eventPeople(orgId, before), eventPeople(orgId, after)]);
    const timing = (event: JsonObject) => ["start_at", "end_at", "arrival_window_start_at", "arrival_window_end_at"].map((key) => cleanText(event[key])).join("|");
    const moved = timing(before) !== timing(after);
    const place = await placeOf(orgId, input.branchId);
    const project = { title: input.projectTitle, ...asObject(input.project) };
    let names: { work?: string; customer?: string; address?: string; title?: string } = { title: cleanText(input.projectTitle) };
    try {
      const { crewJobNames } = await import("./crew_api.js");
      names = await crewJobNames(orgId, project, Object.keys(after).length ? after : before);
    } catch (error) {
      console.error("crew schedule notification: job names", error);
    }
    const job = jobText(names);
    const line = (...parts: string[]) => parts.filter(Boolean).join(" · ");
    const stamp = idPart(after.updated_at || after.revision || Date.now());
    const sent: string[] = [];
    const send = async (userId: string, change: "assigned" | "removed" | "moved", heading: string, body: string) => {
      if (!userId || userId === input.actorUserId) return;
      await notify(orgId, {
        id: `notification_crew_schedule_${idPart(after.id || before.id)}_${idPart(userId)}_${change}_${stamp}`,
        title: heading, body, kind: "crew_schedule", category: "scheduling", preference_key: "crew.schedule",
        source: "crew_schedule", target_user_ids: [userId], branch_id: input.branchId,
        // The job as the crew app opens it; a job they are no longer on opens their schedule instead.
        frontend_action: change === "removed"
          ? { kind: "open_portal_tab", tab: "crew_schedule" }
          : { kind: "open_project", project_id: input.projectId, project_tab: "crew_overview" },
        context: { project_id: input.projectId, event_id: cleanText(after.id || before.id), change }
      });
      sent.push(`${change}:${userId}`);
    };
    const words = place.words;
    for (const userId of now) {
      if (!was.has(userId)) await send(userId, "assigned", words.text("crew", "cnt_job_new_title", "New job scheduled"), line(job, visitWhen(place, after)));
      else if (moved) await send(userId, "moved", words.text("crew", "cnt_job_moved_title", "Job rescheduled"), line(job, words.text("crew", "cnt_job_moved_when", "Now {when}", { when: visitWhen(place, after) })));
    }
    for (const userId of was) {
      if (!now.has(userId)) {
        const whenBefore = visitWhen(place, before);
        await send(userId, "removed", words.text("crew", "cnt_job_removed_title", "Job taken off your schedule"), line(job, whenBefore ? words.text("crew", "cnt_job_removed_when", "Was {when}", { when: whenBefore }) : ""));
      }
    }
    return sent;
  } catch (error) {
    console.error("crew schedule notification failed", error);
    return [];
  }
}

/**
 * After a manager approves or sends back a shift (payroll/timesheets.ts): tells the person whose shift it is which
 * shift, by its day and times in the organization's zone ("Fri, Dec 5 · 7:02 AM–3:30 PM"), and for one sent back the
 * manager's note or what to do. A tap opens My timesheets.
 */
export async function notifyTimesheetReviewed(orgId: string, shiftValue: unknown, actorUserId: string) {
  const shift = asObject(shiftValue);
  const userId = cleanText(shift.user_id), status = cleanText(shift.approval_status);
  if (!userId || userId === actorUserId || !["approved", "rejected"].includes(status)) return;
  const place = await placeOf(orgId, cleanText(shift.branch_id) || "default");
  const words = place.words;
  const start = cleanText(shift.clocked_in_at), end = cleanText(shift.clocked_out_at);
  const which = [dayText(place, start), end ? rangeText(place, start, end) : rangeText(place, start, start)].filter(Boolean).join(" · ");
  const note = cleanText(shift.manager_note);
  await notify(orgId, {
    id: `notification_crew_timesheet_${idPart(shift.id)}_${status}_${idPart(shift.revision)}`,
    title: status === "approved" ? words.text("crew", "cnt_shift_approved_title", "Shift approved") : words.text("crew", "cnt_shift_sent_back_title", "Shift sent back"),
    body: status === "approved"
      ? which
      : [which, note ? words.text("crew", "cnt_shift_sent_back_note", "Note: {note}", { note }) : words.text("crew", "cnt_shift_sent_back_fix", "Tap to fix it in My timesheets")].filter(Boolean).join(" · "),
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
