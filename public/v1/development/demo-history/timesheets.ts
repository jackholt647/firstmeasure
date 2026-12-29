/**
 * Development-only: the demo company's time clock and payroll for it, six weeks of it, so Timesheets and Payroll have
 * a real office's worth of hours, reviews and pay runs to show.
 *
 * Who: one hourly assignee group (the first in-house roofing group, `timesheetPeople`), its lead and members, each paid
 * by their own pay setup (roofing-people.ts: the `hourly_staff` plan and their `hourly_time_clock` rate). Nobody else
 * clocks: the other groups have no hours. Nothing here is piece rate, commission or a subcontractor's pay.
 *
 * What, for six full weeks before the current one and the current week up to yesterday (up to today in the evening):
 * - a shift each working day (US holidays off, a day off now and then) on the job the group had that day, clocked in
 *   around 7:00 at the house with where the phone was, a lunch break, clocked out mid-afternoon (earlier on Fridays),
 *   so most weeks are a little over 40 hours and some a little under;
 * - a storm week: long days and a Saturday, well into overtime; a rained-out morning (a short shift for everyone);
 * - each completed week reviewed by the office the Monday after, paid by the group's pay schedule in a pay run that was
 *   drafted, approved by the owner, made final and paid; the latest completed week approved and in a pay run drafted
 *   and waiting for the owner's approval (Payroll › Approvals); the current week's shifts waiting for approval;
 * - edge cases, each on its own person and day: a lunch of an hour and forty minutes (sent back with a note); a lunch
 *   never punched (sent back, corrected, approved); a late clock-in corrected after it was paid (back pay in the waiting
 *   run); a day with no break at all; a clock-in several kilometres from the job, held for a question; a clock-out
 *   tapped without a signal and recorded when the phone reconnected; a clock-out with no location;
 * - forgotten clock-outs, as the time clock settles them (docs/architecture/time-clock-edge-cases.md): in paid weeks a
 *   stop time an approver took at another time ("edit and approve") and one rejected to keep the recorded time, with a
 *   note; in the latest week a claim the location tracker backed (accepted without an approver) and a claim with no
 *   location support waiting for an approver; and the last working day before launch, a shift never clocked out that
 *   the automatic clock-out closed, waiting for the person to say when they stopped (still open when launched before
 *   the automatic clock-out's hours have passed). When the launch is during the working day, the lead is on the clock.
 *
 * `planDemoTimesheets` is pure and deterministic (the plan, the launch time, the people and the pay dates).
 * `writeDemoTimesheets` writes it through the time clock's, the timesheet review's and the pay run's own writers, each
 * at its own time (`atTime`), in the order it happened, and is safe to run again: a person who already has a shift on a
 * day keeps it, a shift's reviews continue from what its audit already has, and a pay run continues from its state.
 */
import { createHash } from 'node:crypto';
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import { atTime } from './clock.js';
import type { ProjectPlan } from './plan.js';
import { localDate, zonedTime } from './run.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 86_400_000;
const WEEKS = 6;
const text = (value: unknown) => String(value ?? '').trim();
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
/** A stable number 0..n-1 for a key: the same launch always draws the same shifts. */
const draw = (key: string, n: number) => parseInt(createHash('sha256').update(key).digest('hex').slice(0, 8), 16) % Math.max(1, n);

/** The company's yard (demo-company's `yard_address`): where a project with no map point is taken to be. */
const YARD = { latitude: 39.1659, longitude: -84.5396 };
const ACTIVE_SHIFT_HOURS = [9, 17] as const;

export type TimesheetPerson = { userId: string; crew: number | null };
export type PlannedPunch = {
  action: 'clock_in' | 'break_start' | 'break_end' | 'clock_out'; at: number; latitude?: number; longitude?: number; accuracy?: number;
  /** The phone could not get a location (`unavailable`, with the reason). */
  location?: 'captured' | 'unavailable'; reason?: string;
  /** Tapped without a signal: the device's time is `at`, and the server heard about it at `synced_at`. */
  synced_at?: number;
};
/**
 * What happened to a shift after it closed, in order: the office corrected, approved or sent it back; the person said
 * when they really stopped (`claim`, time-clock-edge-cases.md); the clock closed it on its own (`auto_close`); an
 * approver settled the stop time (`decide`: approve, optionally at another time, or reject to keep the recorded time).
 */
export type ReviewStep = {
  action: 'approved' | 'rejected' | 'corrected' | 'claim' | 'auto_close' | 'decide'; at: number; note?: string;
  patch?: { clocked_in_at?: number; clocked_out_at?: number; break_seconds?: number };
  stopped_at?: number; decision?: 'approve' | 'reject'; clocked_out_at?: number;
};
export type TrackPoint = { t: number; lat: number; lng: number; acc: number; moving: boolean };
export type PlannedShift = {
  key: string;
  userId: string;
  /** Local date (YYYY-MM-DD) the shift starts on. */
  date: string;
  /** Monday of its week. */
  week: string;
  /** The plan whose project it is on, when there is one. */
  projectKey: string;
  punches: PlannedPunch[];
  steps: ReviewStep[];
  /** Where it ends up: approved, rejected (sent back), pending (waiting for approval), clock_out_review (a stop time to
   * decide) or active (still on the clock). */
  review: 'approved' | 'rejected' | 'pending' | 'clock_out_review' | 'active';
  /** The phone's location tracker during the shift, written before a claim it backs. */
  track?: TrackPoint[];
  /** What makes it worth looking at (storm, short, far, forgot_out, corrected, …). */
  tags: string[];
  /** Kept for older callers: clocked in far from the job. */
  far?: boolean;
};
export type PayDate = { pay_date: string; cutoff_at: string };
/** A pay run on the group's schedule: paid (drafted, approved, made final, paid) or waiting for the owner's approval. */
export type PlannedRun = { pay_date: string; status: 'paid' | 'awaiting_approval'; steps: Array<{ action: 'draft' | 'submit' | 'approve' | 'finalize' | 'paid'; at: number }>; reference: string };
export type TimesheetPlan = { shifts: PlannedShift[]; runs: PlannedRun[]; weeks: string[] };

export type TimesheetPlanInput = {
  now: number;
  zone: string;
  plans: ProjectPlan[];
  people: TimesheetPerson[];
  /** Plans whose project exists (default: every plan). */
  exists?: (key: string) => boolean;
  /** The group's pay dates around the span (the schedule's occurrences). None: no pay runs. */
  payDates?: PayDate[];
  /** The organization's automatic clock-out (`crew.auto_clock_out_hours`; 0 never closes a shift). Default 16. */
  autoCloseHours?: number;
};

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** Monday (local date) of the week a local date falls in. */
function mondayOf(date: string) {
  return addDays(date, -((weekdayOf(date) + 6) % 7));
}

/** Days a roofing crew is off: New Year's, Memorial Day, the Fourth, Labor Day, Thanksgiving and the day after, Christmas Eve and Day. */
function holiday(date: string) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const weekday = weekdayOf(date);
  const nth = Math.ceil(d / 7);
  const last = d + 7 > new Date(Date.UTC(y, m, 0)).getUTCDate();
  return (m === 1 && d === 1) || (m === 5 && weekday === 1 && last) || (m === 7 && d === 4) || (m === 9 && weekday === 1 && nth === 1)
    || (m === 11 && weekday === 4 && nth === 4) || (m === 11 && weekday === 5 && d >= 23 && d <= 29) || (m === 12 && (d === 24 || d === 25));
}

const pointNear = (point: { latitude: number; longitude: number }) => ({ lat: point.latitude, lng: point.longitude });

/** A point `meters` from `from` toward `bearing` degrees. */
function offset(from: { latitude: number; longitude: number }, meters: number, bearing: number) {
  const rad = (bearing * Math.PI) / 180;
  const dLat = (meters * Math.cos(rad)) / 111_320;
  const dLng = (meters * Math.sin(rad)) / (111_320 * Math.cos((from.latitude * Math.PI) / 180));
  return { latitude: Math.round((from.latitude + dLat) * 1e6) / 1e6, longitude: Math.round((from.longitude + dLng) * 1e6) / 1e6 };
}

function projectPoint(plan: ProjectPlan | undefined) {
  const lat = Number(plan?.address.lat), lng = Number(plan?.address.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) && plan?.address.lat != null && plan?.address.lng != null ? { latitude: lat, longitude: lng } : YARD;
}

export function planDemoTimesheets(input: TimesheetPlanInput): TimesheetPlan {
  const { now, zone, people } = input;
  const exists = input.exists || (() => true);
  const today = localDate(now, zone);
  const thisWeek = mondayOf(today);
  const weeks = Array.from({ length: WEEKS }, (_, i) => addDays(thisWeek, -7 * (WEEKS - i)));
  if (!people.length) return { shifts: [], runs: [], weeks };
  // The group's jobs, by the local days they cover; a job whose project was not written is left out.
  const jobs = input.plans.filter((plan) => exists(plan.key)).flatMap((plan) => plan.work.flatMap((work) => work.assignee.kind === 'crew' || work.assignee.kind === 'tech'
    ? [{ plan, crew: work.assignee.kind === 'crew' ? work.assignee.index : null, start: +new Date(work.start_at), from: localDate(+new Date(work.start_at), zone), through: localDate(+new Date(work.end_at), zone) }] : []));
  const jobOn = (crew: number | null, date: string) => {
    const mine = jobs.filter((job) => job.crew === crew);
    const noon = zonedTime(date, 12, 0, zone);
    return mine.find((job) => job.from <= date && job.through >= date)?.plan
      // No job that day: the group's nearest one (a punch list, a tarp, the trailer to the dump).
      || mine.slice().sort((a, b) => Math.abs(a.start - noon) - Math.abs(b.start - noon) || a.plan.key.localeCompare(b.plan.key))[0]?.plan;
  };
  const workdays = (week: string) => [0, 1, 2, 3, 4].map((i) => addDays(week, i)).filter((date) => !holiday(date) && date < today);
  const pick = (week: string | undefined, index: number) => { const days = week ? workdays(week) : []; return days.length ? days[Math.min(index, days.length - 1)] : undefined; };
  const person = (index: number) => people[index % people.length]!;
  const latest = weeks.at(-1)!;
  const storm = weeks.at(-4), rainWeek = weeks.at(-3), fixWeek = weeks.at(-2);
  const rainDay = pick(rainWeek, 2);

  // Who does what, on which day: each case on its own person and day.
  const special = new Map<string, string>();
  const mark = (index: number, date: string | undefined, tag: string) => { if (date && !special.has(`${person(index).userId}:${date}`)) special.set(`${person(index).userId}:${date}`, tag); };
  // Three people (a lead and two members) carry them all; a fourth, when there is one, takes two of them.
  const fourth = (otherwise: number) => people.length > 3 ? 3 : otherwise;
  mark(1, pick(latest, 2), 'long_lunch');
  mark(1, pick(latest, 0), 'claim_open');
  mark(0, pick(latest, 0), 'claim_location');
  mark(2, pick(storm, 2), 'claim_kept');
  mark(fourth(0), pick(latest, 1), 'far');
  mark(2, pick(latest, 3), 'no_break');
  // Not on the rained-out day, which a week with holidays (Thanksgiving) would otherwise pick: that shift has no lunch.
  mark(fourth(1), [3, 1, 0].map((index) => pick(rainWeek, index)).find((date) => date !== rainDay), 'forgot_out_evening');
  mark(2, pick(rainWeek, 0), 'no_location');
  mark(0, pick(fixWeek, 1), 'no_lunch_punched');
  mark(2, pick(fixWeek, 0), 'late_in_fixed_after_pay');
  mark(0, pick(fixWeek, 3), 'offline_out');
  // The last working day before launch: one person never clocked out and is still on the clock.
  const lastDay = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => addDays(today, -1 - i)).find((date) => weekdayOf(date) >= 1 && weekdayOf(date) <= 5 && !holiday(date));
  const openPerson = person(people.length - 1);

  const shifts: PlannedShift[] = [];
  const dates: string[] = [];
  for (let date = weeks[0]!; date < today; date = addDays(date, 1)) dates.push(date);
  // In the evening today's work is over too, so the current week is not empty on a Monday.
  if (now >= zonedTime(today, 18, 30, zone)) dates.push(today);
  for (const [index, member] of people.entries()) {
    for (const date of dates) {
      const weekday = weekdayOf(date);
      const saturday = weekday === 6 && mondayOf(date) === storm;
      if ((weekday === 0 || weekday === 6) && !saturday) continue;
      if (holiday(date)) continue;
      const key = `${member.userId}:${date}`;
      const tag = special.get(key) || '';
      const open = member.userId === openPerson.userId && date === lastDay;
      // Nobody works after their shift that never ended.
      if (member.userId === openPerson.userId && lastDay && date > lastDay) continue;
      // A day off now and then (never on a day with something to show).
      if (!tag && !open && date !== rainDay && draw(`${key}:off`, 20) === 0) continue;
      const plan = jobOn(member.crew, date);
      const site = projectPoint(plan);
      const at = (h: number, m: number) => zonedTime(date, h, m, zone);
      // Each group has its own mornings and afternoons.
      const day = member.crew ? `${date}:${member.crew}` : date;
      const near = (salt: string): Partial<PlannedPunch> => ({ ...offset(site, 8 + draw(`${key}:${salt}:m`, 70), draw(`${key}:${salt}:b`, 360)), accuracy: 5 + draw(`${key}:${salt}:a`, 20), location: 'captured' });
      const stormWeek = mondayOf(date) === storm;
      // The group arrives together, give or take a few minutes each.
      const start = at(6, 52) + (draw(`${day}:in`, 14) + draw(`${key}:in`, 9) - 3) * MIN;
      const lunch = at(11, 45) + (draw(`${day}:lunch`, 30) + draw(`${key}:lunch`, 4)) * MIN;
      const lunchMinutes = 25 + draw(`${key}:break`, 3) * 5;
      let end = saturday ? at(12, 35) + draw(`${key}:out`, 20) * MIN
        : stormWeek ? at(17, 5) + (draw(`${day}:out`, 55) + draw(`${key}:out`, 8)) * MIN
          : weekday === 5 ? at(14, 45) + (draw(`${day}:out`, 45) + draw(`${key}:out`, 8)) * MIN
            : at(15, 30) + (draw(`${day}:out`, 50) + draw(`${key}:out`, 8)) * MIN;
      const shift: PlannedShift = { key, userId: member.userId, date, week: mondayOf(date), projectKey: plan?.key || '', punches: [], steps: [], review: 'approved', tags: [] };
      const withBreak = (out: number, inAt = start) => [
        { action: 'clock_in' as const, at: inAt, ...near('in') },
        { action: 'break_start' as const, at: lunch, ...near('break') },
        { action: 'break_end' as const, at: lunch + lunchMinutes * MIN, ...near('back') },
        { action: 'clock_out' as const, at: out, ...near('out') }
      ];
      if (date === rainDay) {
        // Rained out: on the roof at seven, sent home before ten.
        shift.punches = [{ action: 'clock_in', at: start, ...near('in') }, { action: 'clock_out', at: at(9, 18) + draw(`${key}:rain`, 25) * MIN, ...near('out') }];
        shift.tags.push('short', 'rained_out');
      } else if (saturday) {
        shift.punches = [{ action: 'clock_in', at: start + 10 * MIN, ...near('in') }, { action: 'clock_out', at: end, ...near('out') }];
        shift.tags.push('storm', 'saturday');
      } else shift.punches = withBreak(end);
      if (stormWeek && !shift.tags.includes('storm')) shift.tags.push('storm');
      const home = () => ({ ...offset(site, 14_200 + draw(`${key}:home`, 900), 20 + draw(`${key}:homeb`, 40)), accuracy: 14, location: 'captured' as const });
      if (open) {
        // Never clocked out. The clock closes it on its own after the organization's hours, if that time has come.
        shift.punches = [{ action: 'clock_in', at: start, ...near('in') }];
        const hours = input.autoCloseHours ?? 16;
        if (hours > 0 && start + hours * HOUR < now - 5 * MIN) {
          shift.steps.push({ action: 'auto_close', at: start + hours * HOUR });
          shift.review = 'clock_out_review';
          shift.tags.push('auto_closed', 'forgot_out');
        } else {
          shift.review = 'active';
          shift.tags.push('open', 'forgot_out');
        }
      } else if (tag === 'long_lunch') {
        // A lunch of an hour and forty minutes: sent back to be checked.
        shift.punches[2] = { ...shift.punches[2]!, at: lunch + 100 * MIN };
        shift.tags.push('long_lunch', 'sent_back');
      } else if (tag === 'forgot_out_evening' || tag === 'claim_open' || tag === 'claim_location') {
        // Forgot to clock out; tapped it at home that evening, then said when the work really stopped.
        shift.punches[3] = { action: 'clock_out', at: tag === 'forgot_out_evening' ? at(19, 12) : tag === 'claim_open' ? at(19, 55) : at(18, 47), ...home() };
        shift.tags.push('forgot_out', tag === 'forgot_out_evening' ? 'claim_approved_edited' : tag);
        if (tag === 'claim_location') {
          // The location tracker: on the job until the stop time, then driving away.
          const stop = at(16, 5);
          const track: TrackPoint[] = [];
          for (let t = start + 2 * MIN; t < stop; t += 3 * MIN) track.push({ t, ...pointNear(offset(site, 6 + draw(`${key}:${t}:m`, 25), draw(`${key}:${t}:b`, 360))), acc: 6 + draw(`${key}:${t}:a`, 8), moving: false });
          for (let i = 1; i <= 15; i++) track.push({ t: stop + i * 2 * MIN, ...pointNear(offset(site, 300 * i, 60)), acc: 8, moving: true });
          shift.track = track;
        }
      } else if (tag === 'claim_kept') {
        // Clocked out on the job at 6:20 but says the work stopped at 5:05.
        shift.punches[3] = { action: 'clock_out', at: at(18, 20), ...near('out') };
        shift.tags.push('forgot_out', 'claim_kept');
      } else if (tag === 'far') {
        Object.assign(shift.punches[0]!, offset(site, 6_400 + draw(`${key}:far`, 2_500), 200 + draw(`${key}:farb`, 60)), { accuracy: 12 });
        shift.tags.push('far'); shift.far = true;
      } else if (tag === 'no_break') {
        shift.punches = [{ action: 'clock_in', at: at(6, 55), ...near('in') }, { action: 'clock_out', at: at(17, 38), ...near('out') }];
        shift.tags.push('no_break', 'long');
      } else if (tag === 'no_location') {
        shift.punches[3] = { action: 'clock_out', at: end, location: 'unavailable', reason: 'Location request timed out' };
        shift.tags.push('no_location');
      } else if (tag === 'no_lunch_punched') {
        shift.punches = [shift.punches[0]!, shift.punches[3]!];
        shift.tags.push('sent_back', 'corrected');
      } else if (tag === 'late_in_fixed_after_pay') {
        // The phone was dead until after eight; the day started on the roof at seven.
        shift.punches[0] = { ...shift.punches[0]!, at: at(8, 6) };
        shift.tags.push('late_in', 'corrected_after_pay');
      } else if (tag === 'offline_out') {
        // No signal on the job: the clock-out waited on the phone until it reconnected back at the yard.
        shift.punches[3] = { ...shift.punches[3]!, synced_at: end + 74 * MIN };
        shift.tags.push('offline');
      }
      end = shift.punches.at(-1)!.at;
      shifts.push(shift);
    }
  }

  // Reviews. A completed week is reviewed the Monday after, a person at a time; the current week a day behind.
  // Anything that would fall after the launch is squeezed into the hours before it, in the same order.
  const squeeze = (at: number) => { const limit = now - 3 * HOUR; return at <= limit ? at : limit + Math.round(160 * MIN * (1 - Math.exp(-(at - limit) / (6 * HOUR)))); };
  const reviewer = (shift: PlannedShift, h = 8, m = 20) => zonedTime(addDays(shift.week, 7), h, m, zone) + (people.findIndex((p) => p.userId === shift.userId) * 3 + draw(`${shift.key}:review`, 3)) * MIN + (weekdayOf(shift.date) + 6) % 7 * 20_000;
  for (const shift of shifts) {
    if (shift.review === 'active' || shift.tags.includes('auto_closed')) continue;
    const tag = special.get(shift.key) || '';
    const out = shift.punches.at(-1)!.at;
    // The current week is reviewed next Monday: its shifts are waiting for approval.
    if (shift.week === thisWeek || out >= now) { shift.review = 'pending'; continue; }
    const at = squeeze(reviewer(shift));
    if (tag === 'far') { shift.review = 'pending'; continue; }
    if (tag === 'long_lunch') {
      shift.steps.push({ action: 'rejected', at, note: 'Lunch shows an hour and forty minutes. Fix the break if that is wrong and send it again.' });
      shift.review = 'rejected';
      continue;
    }
    // Forgotten clock-outs (time-clock-edge-cases.md): the person says when they stopped, the next morning.
    const nextMorning = zonedTime(addDays(shift.date, 1), 6, 30, zone) + draw(`${shift.key}:claim`, 20) * MIN;
    if (tag === 'claim_open') {
      shift.steps.push({ action: 'claim', at: nextMorning, stopped_at: zonedTime(shift.date, 16, 20, zone), note: 'Forgot to clock out. Stopped at 4:20.' });
      shift.review = 'clock_out_review';
      continue;
    }
    if (tag === 'claim_location') {
      shift.steps.push({ action: 'claim', at: zonedTime(shift.date, 21, 5, zone), stopped_at: zonedTime(shift.date, 16, 5, zone), note: 'Left the job at 4:05 and forgot to clock out.' }, { action: 'approved', at });
      continue;
    }
    if (tag === 'forgot_out_evening') {
      shift.steps.push({ action: 'claim', at: nextMorning, stopped_at: zonedTime(shift.date, 16, 45, zone), note: 'Forgot to clock out. Left the job at 4:45.' },
        { action: 'decide', at, decision: 'approve', clocked_out_at: zonedTime(shift.date, 16, 30, zone), note: 'The foreman says the crew left the job at 4:30.' }, { action: 'approved', at: at + 2 * MIN });
      continue;
    }
    if (tag === 'claim_kept') {
      shift.steps.push({ action: 'claim', at: nextMorning, stopped_at: zonedTime(shift.date, 17, 5, zone), note: 'Stopped at 5:05, forgot to clock out.' },
        { action: 'decide', at, decision: 'reject', note: 'The foreman had the crew on the roof until 6:15 for the storm tarps. Keeping the 6:20 clock-out.' }, { action: 'approved', at: at + 2 * MIN });
      continue;
    }
    if (tag === 'no_lunch_punched') {
      shift.steps.push({ action: 'rejected', at, note: 'No lunch break on this shift. Did you take one?' });
      const next = squeeze(zonedTime(addDays(shift.week, 8), 9, 5, zone));
      shift.steps.push({ action: 'corrected', at: next, note: 'Took a 30-minute lunch and forgot to punch it; added it.', patch: { break_seconds: 30 * 60 } }, { action: 'approved', at: next + MIN });
      continue;
    }
    shift.steps.push({ action: 'approved', at });
    if (tag === 'late_in_fixed_after_pay') {
      // Found after the week was paid: the difference is back pay in the next run.
      const fixAt = squeeze(zonedTime(addDays(shift.week, 14), 8, 10, zone));
      shift.steps.push({ action: 'corrected', at: fixAt, note: 'Phone was dead until 8:06. The foreman confirmed the 7:00 start on the roof.', patch: { clocked_in_at: zonedTime(shift.date, 7, 0, zone) } }, { action: 'approved', at: fixAt + MIN });
    }
  }
  // When the launch is during the working day, the lead is on the clock today.
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).format(new Date(now)));
  const todayWeekday = weekdayOf(today);
  const lead = people[0]!;
  if (hour >= ACTIVE_SHIFT_HOURS[0] && hour < ACTIVE_SHIFT_HOURS[1] && todayWeekday >= 1 && todayWeekday <= 5 && !holiday(today) && lead.userId !== openPerson.userId) {
    const plan = jobOn(lead.crew, today);
    const site = projectPoint(plan);
    const start = Math.min(zonedTime(today, 6, 52, zone) + draw(`${lead.userId}:${today}:in`, 20) * MIN, now - 30 * MIN);
    shifts.push({ key: `${lead.userId}:${today}`, userId: lead.userId, date: today, week: thisWeek, projectKey: plan?.key || '', review: 'active', steps: [], tags: ['on_the_clock'],
      punches: [{ action: 'clock_in', at: start, ...offset(site, 25, 90), accuracy: 9, location: 'captured' }] });
  }
  shifts.sort((a, b) => a.punches[0]!.at - b.punches[0]!.at || a.userId.localeCompare(b.userId));

  // Pay runs, on the group's own pay dates. A run is drafted three days before its pay date (after the Monday reviews),
  // approved by the owner that afternoon, made final the next morning and paid on the day. A pay date already past
  // was paid; the first one still to come, once a completed week is due in it, waits for the owner's approval.
  const runs: PlannedRun[] = [];
  const firstEarned = addDays(weeks[0]!, 6);
  const latestEarned = addDays(latest, 6);
  let paidThrough = '';
  for (const occurrence of (input.payDates || []).slice().sort((a, b) => a.pay_date.localeCompare(b.pay_date))) {
    const cutoff = localDate(Date.parse(occurrence.cutoff_at), zone);
    if (cutoff < firstEarned) continue;
    const payDate = occurrence.pay_date;
    const draftAt = zonedTime(addDays(payDate, -3), 10, 0, zone);
    if (payDate < today) {
      paidThrough = cutoff;
      runs.push({ pay_date: payDate, status: 'paid', reference: `Direct deposit ${payDate}`, steps: [
        { action: 'draft', at: draftAt }, { action: 'submit', at: draftAt + 6 * MIN }, { action: 'approve', at: zonedTime(addDays(payDate, -3), 15, 40, zone) },
        { action: 'finalize', at: zonedTime(addDays(payDate, -2), 9, 0, zone) }, { action: 'paid', at: zonedTime(payDate, 7, 30, zone) }] });
      continue;
    }
    // Only when a completed week is still unpaid (on a weekend the last one was paid yesterday).
    if (cutoff >= latestEarned && paidThrough < latestEarned) {
      const at = squeeze(Math.max(draftAt, zonedTime(addDays(latest, 8), 10, 0, zone)));
      runs.push({ pay_date: payDate, status: 'awaiting_approval', reference: '', steps: [{ action: 'draft', at }, { action: 'submit', at: squeeze(at + 6 * MIN) }] });
    }
    break;
  }
  return { shifts, runs, weeks };
}

/** Who is on the clock: one hourly assignee group, its lead and members (the first roofing group), else the service technician. */
export function timesheetPeople(company: { crews: { memberIds: string[] }[]; serviceTech?: string }): TimesheetPerson[] {
  const seen = new Set<string>();
  const crew = (company.crews[0]?.memberIds || []).filter((userId) => userId && !seen.has(userId) && !!seen.add(userId)).map((userId) => ({ userId, crew: 0 as number | null }));
  return crew.length ? crew : company.serviceTech ? [{ userId: company.serviceTech, crew: null }] : [];
}

export type TimesheetWriteInput = {
  ctx: PlatformAuthContext;
  now: number;
  zone: string;
  plans: ProjectPlan[];
  company: { crews: { memberIds: string[] }[]; serviceTech?: string; officeManagerId?: string; gmId?: string; ownerId: string };
  projectId: (key: string) => string;
  /** Whose hours to write; without it the one group `timesheetPeople` names. Everyone here is paid by the first one's hourly schedule. */
  people?: TimesheetPerson[];
  step: <T>(name: string, run: () => Promise<T>) => Promise<T | undefined>;
};

type Op = { at: number; order: number; run: () => Promise<void> };

/** Writes the plan through the time clock, timesheet review and pay run writers, in the order it happened. */
export async function writeDemoTimesheets(input: TimesheetWriteInput) {
  const { ctx, now, zone, step } = input;
  const org = ctx.orgId;
  const storage = await import('../../platform/storage.js');
  const clock = await import('../../workforce/crew_storage.js');
  const people = input.people?.length ? input.people : timesheetPeople(input.company);
  // Only the jobs that were written (a test writes a few), and only once per key.
  const keys = [...new Set(input.plans.filter((plan) => plan.work.length).map((plan) => plan.key))];
  const written = new Set<string>();
  for (const key of keys) if (await storage.readDocument(org, 'projects', input.projectId(key)).catch(() => null)) written.add(key);

  // The group's pay schedule (their pay setups; roofing-people.ts) and its pay dates around the span.
  const { isCapabilityEnabled } = await import('../../platform/capabilities.js');
  const payRuns = await isCapabilityEnabled(org, 'apps.payroll').catch(() => false) && await isCapabilityEnabled(org, 'payroll.pay_runs').catch(() => false);
  const { resolvePaySchedule } = await import('../../payroll/pay-rules.js');
  const { payrollOccurrences } = await import('../../payroll/schedule.js');
  const resolved = people.length ? await resolvePaySchedule(org, { type: 'organization_user', id: people[0]!.userId }, 'hourly').catch(() => null) : null;
  const schedule = resolved?.schedule as JsonObject | undefined;
  const span = { from: localDate(now - (WEEKS + 1) * 7 * DAY, zone), through: localDate(now + 21 * DAY, zone) };
  const payDates = payRuns && schedule ? payrollOccurrences(schedule, span.from, span.through).map((o) => ({ pay_date: o.pay_date, cutoff_at: o.cutoff_at })) : [];
  // Forgotten clock-outs are settled by the time clock's own writers (workforce/clock-out-review.ts), with the
  // organization's rules; the location tracker's store only where Location Tracking is on.
  const outs = await import('../../workforce/clock-out-review.js');
  const autoCloseHours = (await outs.clockRules(org)).auto_clock_out_hours;
  const tracking = await isCapabilityEnabled(org, 'crew.location_tracking').catch(() => false) ? await import('../../assignee-tracking/store.js') : null;
  const plan = planDemoTimesheets({ now, zone, plans: input.plans, people, exists: (key) => written.has(key), payDates, autoCloseHours });
  const { shifts, runs } = plan;
  if (!shifts.length) return { shifts: 0, written: 0, reviewed: 0, refreshed: 0, runs: 0 };
  const office = input.company.officeManagerId || input.company.gmId || input.company.ownerId;
  const owner = input.company.ownerId;
  const from = new Date(Math.min(...shifts.map((shift) => shift.punches[0]!.at)) - DAY).toISOString();
  const existing = new Map<string, JsonObject>();
  for (const person of people) {
    for (const row of await clock.listCrewTimeShifts(org, { user_id: person.userId, from, limit: 1000 }) as JsonObject[]) existing.set(`${person.userId}:${localDate(+new Date(text(row.clocked_in_at)), zone)}`, row);
  }

  const ops: Op[] = [];
  let order = 0;
  const add = (at: number, run: () => Promise<void>) => ops.push({ at, order: order++, run });
  const ids = new Map<string, string>();
  let made = 0, reviewed = 0, refreshed = 0, runCount = 0;

  for (const shift of shifts) {
    const projectId = shift.projectKey ? input.projectId(shift.projectKey) : '';
    const before = existing.get(shift.key);
    if (before) ids.set(shift.key, text(before.id));
    else {
      for (const punch of shift.punches) {
        // The metadata the crew app sends (crew_api.ts clockActionMetadata), with the place the phone reported.
        const location = punch.location === 'unavailable'
          ? { status: 'unavailable', latitude: null, longitude: null, accuracy_meters: null, captured_at: '', reason: punch.reason || '' }
          : { status: 'captured', latitude: punch.latitude, longitude: punch.longitude, accuracy_meters: punch.accuracy, captured_at: new Date(punch.at - 4_000).toISOString(), reason: '' };
        const metadata = { project_id: projectId, timezone: zone, client_path: '/portal/', location, request: { ip: '', user_agent: '' }, source: 'crew_app' };
        add(punch.synced_at ?? punch.at, async () => {
          const result = await step('timesheets.clock', () => atTime(punch.synced_at ?? punch.at, () => clock.performCrewTimeClockAction(org, shift.userId, punch.action, metadata,
            punch.synced_at ? { deviceOccurredAt: new Date(punch.at).toISOString() } : {}))) as JsonObject | undefined;
          if (punch.action === 'clock_in') {
            const id = text(object(result?.current_shift).id || object(result?.shift).id);
            if (id) { ids.set(shift.key, id); made++; }
          }
        });
      }
    }
    // What happened after the shift closed, each step only if it has not happened yet: the office's own steps
    // continue from what the shift's audit already has of them, the clock-out review's from its state.
    const managerSteps = shift.steps.filter((entry) => ['approved', 'rejected', 'corrected'].includes(entry.action));
    for (const review of shift.steps) {
      add(review.at, async () => {
        const id = ids.get(shift.key);
        if (!id) return;
        const current = await clock.readCrewTimeShift(org, id).catch(() => null) as JsonObject | null;
        if (!current) return;
        const outReview = object(current.clock_out_review);
        if (review.action === 'auto_close') {
          if (text(current.status) !== 'active') return;
          await step('timesheets.auto_close', () => atTime(review.at, () => outs.autoCloseShift(org, id, autoCloseHours, review.at)));
          reviewed++;
          return;
        }
        if (text(current.status) !== 'closed') return;
        if (review.action === 'claim') {
          if (text(outReview.claimed_out_at)) return;
          // The tracker's points first, as the phone would have sent them during the day.
          if (shift.track?.length && tracking) {
            const rows = shift.track.map((p) => ({ ...p, spd: p.moving ? 13 : 0, src: p.moving ? 'gps' : 'fused', mock: false, device_id: `demo-${shift.userId}`.slice(0, 120), shift_id: id, battery: null, charging: null, alt: null, hdg: null }));
            await step('timesheets.claim_track', () => tracking.insertPoints(org, shift.userId, rows as never, new Date(review.at).toISOString()));
          }
          await step('timesheets.claim', () => atTime(review.at, () => outs.claimStop(org, shift.userId, id, { stopped_at: new Date(review.stopped_at!).toISOString(), note: review.note || '' })));
          reviewed++;
          return;
        }
        if (review.action === 'decide') {
          if (text(outReview.status) !== 'open') return;
          await step('timesheets.decide', () => atTime(review.at, () => outs.decideClockOutReview(org, id, {
            decision: review.decision, note: review.note || '', expected_revision: Number(current.revision || 0),
            ...(review.clocked_out_at ? { clocked_out_at: new Date(review.clocked_out_at).toISOString() } : {})
          }, office)));
          reviewed++;
          return;
        }
        const index = managerSteps.indexOf(review);
        const done = (Array.isArray(current.audit) ? current.audit as JsonObject[] : []).filter((entry) => ['approved', 'rejected', 'pending'].includes(text(entry.action)) || (text(entry.action) === 'corrected' && text(entry.reason) !== 'forgot_clock_out')).length;
        if (done > index || text(outReview.status) === 'open') return;
        const expected_revision = Number(current.revision || 0);
        if (review.action === 'corrected') {
          const patch = review.patch || {};
          await step('timesheets.correct', () => atTime(review.at, () => clock.patchCrewTimeShift(org, id, {
            expected_revision, manager_note: review.note || '',
            ...(patch.clocked_in_at ? { clocked_in_at: new Date(patch.clocked_in_at).toISOString() } : {}),
            ...(patch.clocked_out_at ? { clocked_out_at: new Date(patch.clocked_out_at).toISOString() } : {}),
            ...(patch.break_seconds != null ? { break_seconds: patch.break_seconds } : {})
          }, office)));
        } else {
          await step('timesheets.review', () => atTime(review.at, () => clock.setCrewTimeShiftApproval(org, id, { status: review.action, expected_revision, ...(review.note ? { manager_note: review.note } : {}) }, office)));
        }
        reviewed++;
      });
    }
  }

  // What the approved hours are worth: each person's pay rules post to the ledger, as of a moment.
  const { refreshPayeeEarnings } = await import('../../payroll/pay-refresh.js');
  const { userPublicationContext } = await import('../../platform/publication/context.js');
  const refresh = async (asOf: number, name = 'timesheets.pay') => {
    for (const person of people) {
      const result = await step(name, () => atTime(asOf, () => refreshPayeeEarnings(org, { type: 'organization_user', id: person.userId }, { asOf: new Date(asOf).toISOString(), context: userPublicationContext(ctx) })));
      if (result) refreshed++;
      const unresolved = (result?.unresolved || []).filter((entry) => entry.rule_id === 'hourly_time_clock');
      if (unresolved.length) await step('timesheets.pay_unresolved', async () => { throw new Error(unresolved.map((entry) => entry.reason).join('; ')); });
    }
  };

  // Pay runs, continuing from each run's state.
  if (schedule && runs.length) {
    const service = await import('../../payroll/service.js');
    const payStore = await import('../../payroll/storage.js');
    const payables = await import('../../payroll/payables.js');
    const approvalRequired = (await payStore.readPayrollSettings(org)).approval_required;
    const scheduleId = text(schedule.id);
    const actor = async (userId: string) => { const user = object((await storage.readDocument(org, 'users', userId).catch(() => null) as JsonObject | null)?.data); return { user_id: userId, name: text(user.name || user.email) || userId }; };
    const read = async (payDate: string) => (await payStore.listPayrollBatches(org, { schedule_id: scheduleId, from: payDate, through: payDate, limit: 1 }))[0] as JsonObject | undefined;
    for (const run of runs) {
      for (const runStep of run.steps) {
        if (!approvalRequired && run.status === 'paid' && ['submit', 'approve', 'finalize'].includes(runStep.action)) continue;
        add(runStep.at, async () => {
          const batch = await read(run.pay_date);
          const approval = text(object(batch?.approval).status);
          const at = runStep.at;
          if (runStep.action === 'draft') {
            if (batch) return;
            await refresh(at - 2 * MIN);
            const routes = await payables.routesForSchedule(org, scheduleId);
            const created = await step('timesheets.run', () => atTime(at, () => service.createPayrollBatch(org, { schedule_id: scheduleId, pay_date: run.pay_date }, office, routes)));
            if (created) { runCount++; await step('timesheets.run', () => atTime(at, () => payables.syncPayRunBills(org, created as JsonObject, ctx))); }
            return;
          }
          if (!batch || text(batch.status) === 'paid' || text(batch.status) === 'void') return;
          const id = text(batch.id);
          if (runStep.action === 'submit' && ['', 'draft', 'not_required'].includes(approval)) {
            const approvers = [await actor(owner)];
            await step('timesheets.run', () => atTime(at, async () => service.applyPayrollBatchAction(org, id, { action: 'submit_approval', approvers, actor: await actor(office) })));
          } else if (runStep.action === 'approve' && approval === 'pending') {
            await step('timesheets.run', () => atTime(at, async () => service.applyPayrollBatchAction(org, id, { action: 'approve', note: '', actor: await actor(owner) })));
          } else if (runStep.action === 'finalize' && approval === 'approved') {
            await step('timesheets.run', () => atTime(at, async () => service.applyPayrollBatchAction(org, id, { action: 'finalize', actor: await actor(office) })));
          } else if (runStep.action === 'paid') {
            const paid = await step('timesheets.run', () => atTime(at, async () => service.applyPayrollBatchAction(org, id, { action: 'paid', payment_reference: run.reference, actor: await actor(office) })));
            if (paid) await step('timesheets.run', () => atTime(at, () => payables.syncPayRunBills(org, paid as JsonObject, ctx)));
          }
        });
      }
    }
  }
  // Last: everything up to the launch is worked out.
  add(now - 5 * MIN, () => refresh(now - 5 * MIN));

  for (const op of ops.sort((a, b) => a.at - b.at || a.order - b.order)) await op.run();
  const tagged = (tag: string) => shifts.filter((shift) => shift.tags.includes(tag)).map((shift) => shift.key);
  return {
    shifts: shifts.length, written: made, reviewed, refreshed, runs: runCount,
    far: tagged('far'), active: shifts.filter((shift) => shift.review === 'active').map((shift) => shift.key),
    states: Object.fromEntries(['approved', 'pending', 'rejected', 'clock_out_review', 'active'].map((state) => [state, shifts.filter((shift) => shift.review === state).length])),
    pay_runs: runs.map((run) => `${run.pay_date} ${run.status}`)
  };
}

export const _test = { mondayOf, offset, holiday };
