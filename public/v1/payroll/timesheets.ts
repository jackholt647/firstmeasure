import { badRequest, conflict } from "../platform/errors.js";
import { readDocument, listDocuments } from "../platform/storage.js";
import { resolveOrganizationTimezone, zonedInstant, zonedParts } from "../platform/timezone.js";
import {
  listCrewTimeShifts,
  patchCrewTimeShift,
  readCrewTimeShift,
  setCrewTimeShiftApproval
} from "../workforce/crew_storage.js";
import { asObject, cleanText, type JsonObject } from "./storage.js";
import { LONGEST_SHIFT_SECONDS } from "../workforce/clock-out-review.js";
import { distanceMeters, eventLocation, projectLocation } from "./time-clock-sources.js";

function projectTitle(documentValue: unknown) {
  const document = asObject(documentValue);
  const data = asObject(document.data);
  return cleanText(data.title || data.name || data.project_name || data.address || document.id);
}

function locationSummary(shift: JsonObject, action: string) {
  const event = (Array.isArray(shift.events) ? shift.events : []).map(asObject).find((entry) => cleanText(entry.action) === action);
  return event ? eventLocation(event) : { status: "unavailable", captured_at: "", reason: "not_recorded" };
}

/** `from` and `through` are UTC days, or with `timezone` (a file for dates, export-templates.ts) days there. */
export async function listPayrollTimesheets(orgId: string, options: JsonObject = {}, timezone?: string) {
  const from = cleanText(options.from);
  const through = cleanText(options.through);
  const startOf = (day: string, add = 0) => {
    const [year, month, date] = day.split("-").map(Number);
    return zonedInstant(year!, month!, date! + add, 0, 0, timezone!).getTime();
  };
  const shifts = (await listCrewTimeShifts(orgId, {
    user_id: cleanText(options.user_id),
    status: cleanText(options.shift_status),
    ...(from ? { from: timezone ? new Date(startOf(from)).toISOString() : `${from}T00:00:00.000Z` } : {}),
    ...(through ? { through: timezone ? new Date(startOf(through, 1) - 1).toISOString() : `${through}T23:59:59.999Z` } : {}),
    limit: Math.min(1000, Math.max(1, Number(options.limit || 500)))
  })).filter((shiftValue) => {
    const shift = asObject(shiftValue);
    return !cleanText(options.approval_status) || cleanText(shift.approval_status) === cleanText(options.approval_status);
  });
  const users = (await listDocuments(orgId, 'users')).map(row => ({ id: row.id, ...asObject(row.data) }));
  const usersById = new Map(users.map((user) => [cleanText(user.id), user]));
  const projectIds = [...new Set(shifts.map((shift) => cleanText(asObject(shift).project_id)).filter(Boolean))];
  const projects = new Map<string, JsonObject>();
  await Promise.all(projectIds.map(async (projectId) => {
    const project = await readDocument(orgId, "projects", projectId).catch(() => null);
    if (project) projects.set(projectId, project);
  }));
  // Overnight, days open and far from the job (workforce/clock-out-review.ts shiftFlags), in the shift's own zone.
  const { clockRules, shiftFlags } = await import("../workforce/clock-out-review.js");
  const rules = await clockRules(orgId);
  const zone = await resolveOrganizationTimezone(orgId, "default").catch(() => "UTC") || "UTC";
  const rows: JsonObject[] = shifts.map((shiftValue) => {
    const shift = asObject(shiftValue);
    const user = asObject(usersById.get(cleanText(shift.user_id)));
    const project = projects.get(cleanText(shift.project_id));
    const expected = projectLocation(project);
    const clockInLocation = locationSummary(shift, "clock_in");
    const clockOutLocation = locationSummary(shift, "clock_out");
    const withPlaces = {
      ...shift,
      user: {
        id: cleanText(shift.user_id),
        name: cleanText(user.name || user.email || shift.user_id),
        email: cleanText(user.email)
      },
      project: cleanText(shift.project_id) ? {
        id: cleanText(shift.project_id),
        title: projectTitle(project) || cleanText(shift.project_id),
        location: expected
      } : null,
      clock_in_location: { ...clockInLocation, distance_to_project_meters: distanceMeters(clockInLocation, expected) },
      clock_out_location: { ...clockOutLocation, distance_to_project_meters: distanceMeters(clockOutLocation, expected) }
    } as JsonObject;
    return { ...withPlaces, ...shiftFlags(withPlaces, zone, rules) } as JsonObject;
  });
  return {
    timesheets: rows,
    count: rows.length,
    summary: {
      active: rows.filter((row) => cleanText(row.status) === "active").length,
      pending: rows.filter((row) => cleanText(row.approval_status) === "pending").length,
      approved: rows.filter((row) => cleanText(row.approval_status) === "approved").length,
      rejected: rows.filter((row) => cleanText(row.approval_status) === "rejected").length,
      // Stop times waiting for an approver (forgotten clock-outs, docs/architecture/time-clock-edge-cases.md).
      clock_out_reviews: rows.filter((row) => cleanText(asObject(row.clock_out_review).status) === "open").length,
      overnight: rows.filter((row) => row.overnight === true).length,
      worked_seconds: rows.reduce((sum, row) => sum + Math.max(0, Number(row.worked_seconds || 0)), 0),
      missing_location: rows.filter((row) => cleanText(asObject(row.clock_in_location).status) !== "captured" || (cleanText(row.status) === "closed" && cleanText(asObject(row.clock_out_location).status) !== "captured")).length
    }
  };
}

function assertExpectedRevision(shift: JsonObject, input: JsonObject) {
  const expected = Number(input.expected_revision || 0);
  if (expected && expected !== Number(shift.revision || 0)) {
    throw conflict("time_shift_revision_conflict", "The timesheet changed elsewhere. Reload and try again.", { current_revision: shift.revision });
  }
}

function validateCorrection(shift: JsonObject, input: JsonObject) {
  const startMs = Date.parse(cleanText(input.clocked_in_at || shift.clocked_in_at));
  const endMs = Date.parse(cleanText(input.clocked_out_at || shift.clocked_out_at));
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw badRequest("time_shift_range_invalid", "Clock-out time must be after clock-in time.");
  }
  const elapsedSeconds = Math.floor((endMs - startMs) / 1000);
  // A mistyped day or year would be paid as hours. What the clock itself recorded may still be saved with a note.
  if (startMs !== Date.parse(cleanText(shift.clocked_in_at)) || endMs !== Date.parse(cleanText(shift.clocked_out_at))) {
    if (endMs > Date.now()) throw badRequest("clock_out_in_future", "The shift cannot end in the future.");
    if (elapsedSeconds > LONGEST_SHIFT_SECONDS) throw badRequest("time_shift_too_long", "A shift cannot be longer than 24 hours. Check the day.");
  }
  const breakSeconds = Math.max(0, Math.round(Number(input.break_seconds ?? shift.break_seconds ?? 0)));
  if (!Number.isFinite(breakSeconds) || breakSeconds >= elapsedSeconds) {
    throw badRequest("time_shift_break_invalid", "Break time must be shorter than the shift.");
  }
}

/**
 * Timesheets no longer post pay themselves. Approving, correcting or rejecting
 * a shift changes the published time clock, and each payee's pay rules work
 * out what the hours are worth at the next earnings refresh. A change to a
 * shift that was already paid comes out there as a correction.
 */
export async function correctPayrollTimesheet(orgId: string, shiftId: string, input: JsonObject, actorUserId: string) {
  const current = (await readCrewTimeShift(orgId, shiftId));
  assertExpectedRevision(current, input);
  validateCorrection(current, input);
  return (await patchCrewTimeShift(orgId, shiftId, input, actorUserId));
}

export async function approvePayrollTimesheet(orgId: string, shiftId: string, input: JsonObject, actorUserId: string) {
  const current = (await readCrewTimeShift(orgId, shiftId));
  if (cleanText(current.status) !== "closed") throw conflict("timesheet_shift_open", "Clock the worker out before approving this timesheet.");
  if (cleanText(current.approval_status) === "approved") return current;
  assertExpectedRevision(current, input);
  // Nothing is approved on a clock-out time nobody has confirmed: settle the stop time first.
  if (cleanText(asObject(current.clock_out_review).status) === "open") {
    throw conflict("timesheet_clock_out_review_open", "Decide when this shift ended before approving it.", { clock_out_review: current.clock_out_review });
  }
  if (Math.round(Number(current.worked_seconds || 0)) <= 0) throw badRequest("timesheet_amount_zero", "This shift does not contain payable worked time.");
  const approved = (await setCrewTimeShiftApproval(orgId, shiftId, {
    status: "approved",
    expected_revision: Number(input.expected_revision || current.revision || 0),
    manager_note: cleanText(input.manager_note)
  }, actorUserId));
  await (await import("../workforce/crew_notifications.js")).notifyTimesheetReviewed(orgId, approved, actorUserId);
  return approved;
}

/** The days Timesheets and payroll.attention look at for hours that wait: Monday last week through Sunday this week, in the organization's time zone. */
export async function waitingWeeks(orgId: string) {
  const now = zonedParts(new Date(), await resolveOrganizationTimezone(orgId, "default").catch(() => "UTC") || "UTC");
  const today = Date.UTC(now.year, now.month - 1, now.day), day = 86_400_000;
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * day;
  const key = (value: number) => new Date(value).toISOString().slice(0, 10);
  return { from: key(monday - 7 * day), through: key(monday + 6 * day) };
}

/** The closed shifts nobody has decided that started on these days, each shift's day being the one in its own time zone: Sunday evening in Ohio is Monday in UTC. */
export async function waitingShifts(orgId: string, from: string, through: string) {
  const zone = await resolveOrganizationTimezone(orgId, "default").catch(() => "UTC") || "UTC", shifted = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00.000Z`) + by * 86_400_000).toISOString();
  return (await listCrewTimeShifts(orgId, { from: shifted(from, -1), through: shifted(through, 2), status: "closed", events: false, limit: 10_000 }))
    .map(asObject).filter((shift) => !["approved", "rejected"].includes(cleanText(shift.approval_status)))
    .map((shift): JsonObject => ({ ...shift, day: shiftDay(shift, zone) })).filter((shift) => String(shift.day) >= from && String(shift.day) <= through);
}
function shiftDay(shift: JsonObject, fallback: string) {
  const at = new Date(cleanText(shift.clocked_in_at));
  let parts; try { parts = zonedParts(at, cleanText(asObject(shift.metadata).timezone) || fallback); } catch { parts = zonedParts(at, fallback); }
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).toISOString().slice(0, 10);
}

/**
 * Approves every shift waiting in some days (none given: the weeks payroll.attention lists), except those the caller keeps back: "approve everyone except shifts over
 * 12 hours" is one operation, not one per shift. A shift waits when it ended and was neither approved nor rejected.
 * What is not approved is answered with the reason; a shift that fails never stops the others. Shifts of the same people
 * that wait on other days of those weeks are counted, so "all of them" is never said when it was not all.
 */
export async function approveWaitingTimesheets(orgId: string, input: { from?: string; through?: string; user_ids?: string[]; except_ids?: string[]; max_hours?: number }, actorUserId: string, manageable: (userId: string) => boolean) {
  const people = new Set(input.user_ids || []), except = new Set(input.except_ids || []);
  const weeks = await waitingWeeks(orgId), from = input.from || weeks.from, through = input.through || weeks.through;
  const day = (shift: JsonObject) => String(shift.day);
  const all = (await waitingShifts(orgId, from < weeks.from ? from : weeks.from, through > weeks.through ? through : weeks.through))
    .filter((shift) => (!people.size || people.has(cleanText(shift.user_id))) && manageable(cleanText(shift.user_id)));
  const waiting = all.filter((shift) => day(shift) >= from && day(shift) <= through);
  const names = new Map((waiting.length ? await listDocuments(orgId, "users") : []).map((row) => [cleanText(row.id), cleanText(asObject(row.data).name || asObject(row.data).email)]));
  const approved: JsonObject[] = [], left: JsonObject[] = [];
  for (const shift of waiting) {
    const seconds = Math.round(Number(shift.worked_seconds || 0));
    const line = { id: cleanText(shift.id), user_id: cleanText(shift.user_id), name: names.get(cleanText(shift.user_id)) || cleanText(shift.user_id), clocked_in_at: cleanText(shift.clocked_in_at), clocked_out_at: cleanText(shift.clocked_out_at), worked_seconds: seconds };
    if (except.has(line.id)) { left.push({ ...line, reason: "Left out as asked." }); continue; }
    if (input.max_hours && seconds > input.max_hours * 3600) { left.push({ ...line, reason: `Longer than ${input.max_hours} hours.` }); continue; }
    try { await approvePayrollTimesheet(orgId, line.id, { expected_revision: Number(shift.revision || 0) }, actorUserId); approved.push(line); }
    catch (error) { left.push({ ...line, reason: cleanText((error as Error)?.message) || "It could not be approved." }); }
  }
  return { approved_count: approved.length, approved_seconds: approved.reduce((sum, line) => sum + Number(line.worked_seconds), 0), people_count: new Set(approved.map((line) => line.user_id)).size, left_count: left.length, left: left.slice(0, 200), from, through, still_waiting_other_days: all.length - waiting.length };
}

export async function rejectPayrollTimesheet(orgId: string, shiftId: string, input: JsonObject, actorUserId: string) {
  const current = (await readCrewTimeShift(orgId, shiftId));
  assertExpectedRevision(current, input);
  const rejected = (await setCrewTimeShiftApproval(orgId, shiftId, {
    status: "rejected",
    expected_revision: Number(input.expected_revision || current.revision || 0),
    manager_note: cleanText(input.manager_note)
  }, actorUserId));
  await (await import("../workforce/crew_notifications.js")).notifyTimesheetReviewed(orgId, rejected, actorUserId);
  return rejected;
}

/**
 * An approver settles a forgotten clock-out: approve the claimed stop time, approve another one (`clocked_out_at`),
 * or reject it and keep what the clock recorded (with a note). workforce/clock-out-review.ts.
 */
export async function decidePayrollClockOut(orgId: string, shiftId: string, input: JsonObject, actorUserId: string) {
  const { decideClockOutReview } = await import("../workforce/clock-out-review.js");
  return decideClockOutReview(orgId, shiftId, input, actorUserId);
}

const HOURLY = "hourly";
const inDays = (value: unknown, from: string, through: string) => {
  const day = cleanText(value).slice(0, 10);
  return !!day && (!from || day >= from) && (!through || day <= through);
};

/**
 * What people's hours are worth, for the Timesheets screen (docs/architecture/timesheets.md). It works nothing out:
 * the amounts are the hourly earnings each person's pay rules posted to the ledger at the last earnings refresh
 * (`hourly_time_clock` adds up approved shifts by the week), and whatever a rule could not work out is listed as
 * unresolved, never as zero.
 *
 * Per person:
 * - `earned_cents`: hourly earnings for days in `from`..`through` (a weekly rule's earning is dated the week's last day,
 *   and a correction the day of what it corrects, not the day it was found);
 * - `owed_cents`: hourly earnings not paid yet, whenever earned: open in the ledger, or in a pay run not paid;
 * - `paid_cents` and `last_paid_on`: what was paid for hours, by pay runs or recorded as paid outside one;
 * - `unresolved`: hourly rules that could not be worked out for them, with the reason ("Set an hourly rate.");
 * - `worked_out`: whether any hourly rule has been worked out for them at all. False means nothing prices their hours
 *   (no hourly pay set up, or no refresh since), which the screen says rather than showing $0.
 */
export async function timesheetPay(orgId: string, options: { from?: string; through?: string; user_ids: string[] }) {
  const from = cleanText(options.from), through = cleanText(options.through);
  const userIds = [...new Set(options.user_ids.map(cleanText).filter(Boolean))].slice(0, 100);
  if (!userIds.length) return { people: [], count: 0, from, through };
  // A correction that takes hours away is kept as an adjustment; its subgroup says it was for hours.
  const forHours = (entry: JsonObject) => [entry.kind, entry.subgroup].some((value) => cleanText(value) === HOURLY);
  const { payrollEarnings } = await import("./earnings.js");
  const { listPayRules } = await import("./pay-rules.js");
  const { listPayUnits, listUnresolvedPay } = await import("./pay-refresh.js");
  const rules = await listPayRules(orgId).catch(() => []);
  const hourlyRules = new Set(rules.filter((rule) => rule.versions.some((version) => cleanText(asObject(version.definition).kind) === HOURLY)).map((rule) => rule.id));
  const ruleNames = new Map(rules.map((rule) => [rule.id, rule.name]));
  const payees = userIds.map((id) => ({ type: "organization_user" as const, id }));
  const report = await payrollEarnings(orgId, payees, { include_projected: false, entry_limit: 5000, payment_limit: 500 });
  const unresolved = (await listUnresolvedPay(orgId).catch(() => [])).filter((item) => item.payee.type === "organization_user" && hourlyRules.has(item.rule_id));
  const people = await Promise.all(payees.map(async (payee) => {
    const earnings = asObject(report.earnings.find((row) => cleanText(asObject(row.subject).id) === payee.id));
    const entries = (Array.isArray(earnings.entries) ? earnings.entries : []).map(asObject).filter((entry) => forHours(entry) && cleanText(entry.state) === "accrued");
    const earned = entries.filter((entry) => !asObject(entry.off_cycle_payment).paid_on && inDays(asObject(entry.basis).earned_on || entry.worked_at, from, through));
    const open = entries.reduce((sum, entry) => sum + Number(entry.remaining_cents || 0), 0);
    let inPayRuns = 0, paidByRuns = 0, lastPaid = "";
    for (const payment of (Array.isArray(earnings.payments) ? earnings.payments : []).map(asObject)) {
      const hourly = (Array.isArray(payment.allocations) ? payment.allocations : []).map(asObject).filter(forHours).reduce((sum, allocation) => sum + Number(allocation.amount_cents || 0), 0);
      if (!hourly) continue;
      if (cleanText(payment.status) === "paid") { paidByRuns += hourly; lastPaid = [lastPaid, cleanText(payment.pay_date)].sort().pop() || ""; }
      else inPayRuns += hourly;
    }
    const outside = entries.filter((entry) => asObject(entry.off_cycle_payment).paid_on);
    for (const entry of outside) lastPaid = [lastPaid, cleanText(asObject(entry.off_cycle_payment).paid_on)].sort().pop() || "";
    const units = await listPayUnits(orgId, payee).catch(() => []);
    const mine = unresolved.filter((item) => item.payee.id === payee.id);
    return {
      user_id: payee.id,
      currency: cleanText(earnings.currency || "USD"),
      earned_cents: earned.reduce((sum, entry) => sum + Number(entry.amount_cents || 0), 0),
      owed_cents: Math.max(0, open + inPayRuns),
      in_pay_runs_cents: inPayRuns,
      paid_cents: paidByRuns + outside.reduce((sum, entry) => sum - Number(entry.amount_cents || 0), 0),
      last_paid_on: lastPaid,
      worked_out: units.some((unit) => hourlyRules.has(unit.rule_id)),
      unresolved: mine.map((item) => ({ rule_id: item.rule_id, rule_name: cleanText(ruleNames.get(item.rule_id)) || item.rule_id, reason: item.reason, earned_at: item.earned_at }))
    };
  }));
  return { people, count: people.length, from, through };
}
