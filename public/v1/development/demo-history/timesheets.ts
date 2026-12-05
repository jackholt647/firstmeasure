/**
 * Development-only: the demo company's time clock, about three weeks of it, so Timesheets has real shifts to show.
 *
 * Who: the members of the first two in-house roofing groups (six hourly people with their own `hourly_time_clock`
 * rates, roofing-people.ts and demo-company/people.ts), else the service technician. What: a shift each working day on
 * the job their group was on that day (the plan's work, else the group's nearest job), clocked in around 7:00 near the
 * house with a lunch break, clocked out mid-afternoon. One shift was clocked in several kilometers from its job, one
 * was rejected with a manager's note (a forgotten clock-out), the latest week is waiting for review, the weeks before it
 * are approved, and when the launch is during the working day one foreman is still on the clock. Then each person's
 * earnings are refreshed, so the ledger has what their approved hours are worth.
 *
 * `planDemoTimesheets` is pure and deterministic (the plan, the launch time and the people). `writeDemoTimesheets`
 * writes it through the time clock's own writers, each punch at its own time (`atTime`), and is safe to run again: a
 * person who already has a shift on a day keeps it, and only a review that never happened is done.
 */
import { createHash } from 'node:crypto';
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import { atTime } from './clock.js';
import type { ProjectPlan } from './plan.js';
import { localDate, workingDays, zonedTime } from './run.js';

const MIN = 60_000;
const DAY = 86_400_000;
const text = (value: unknown) => String(value ?? '').trim();
/** A stable number 0..n-1 for a key: the same launch always draws the same shifts. */
const draw = (key: string, n: number) => parseInt(createHash('sha256').update(key).digest('hex').slice(0, 8), 16) % Math.max(1, n);

/** The company's yard (demo-company's `yard_address`): where a project with no map point is taken to be. */
const YARD = { latitude: 39.1659, longitude: -84.5396 };
const ACTIVE_SHIFT_HOURS = [9, 17] as const;

export type TimesheetPerson = { userId: string; crew: number | null };
export type PlannedPunch = { action: 'clock_in' | 'break_start' | 'break_end' | 'clock_out'; at: number; latitude: number; longitude: number; accuracy: number };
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
  /** What the manager did: approved, rejected (with `note`), pending (not reviewed yet) or active (still on the clock). */
  review: 'approved' | 'rejected' | 'pending' | 'active';
  reviewed_at?: number;
  note?: string;
  /** Clocked in far from the job. */
  far?: boolean;
};

export type TimesheetPlanInput = {
  now: number;
  zone: string;
  plans: ProjectPlan[];
  people: TimesheetPerson[];
  /** Plans whose project exists (default: every plan). */
  exists?: (key: string) => boolean;
  /** Working days back from launch (default 21 calendar days). */
  span?: number;
};

/** Monday (local date) of the week a local date falls in. */
function mondayOf(date: string) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const at = Date.UTC(y, m - 1, d);
  const weekday = (new Date(at).getUTCDay() + 6) % 7;
  return new Date(at - weekday * DAY).toISOString().slice(0, 10);
}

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

export function planDemoTimesheets(input: TimesheetPlanInput): PlannedShift[] {
  const { now, zone, people } = input;
  const exists = input.exists || (() => true);
  const today = localDate(now, zone);
  const days = workingDays(now, input.span ?? 21, zone).map((day) => day.date).filter((date) => date !== today).reverse();
  if (!days.length || !people.length) return [];
  // Each group's jobs, by the local days they cover; a job whose project was not written is left out.
  const jobs = input.plans.filter((plan) => exists(plan.key)).flatMap((plan) => plan.work.flatMap((work) => work.assignee.kind === 'crew' || work.assignee.kind === 'tech'
    ? [{ plan, crew: work.assignee.kind === 'crew' ? work.assignee.index : null, start: +new Date(work.start_at), end: +new Date(work.end_at) }] : []));
  const jobOn = (crew: number | null, date: string) => {
    const mine = jobs.filter((job) => job.crew === crew);
    const noon = zonedTime(date, 12, 0, zone);
    return mine.find((job) => localDate(job.start, zone) <= date && localDate(job.end, zone) >= date)?.plan
      // No job that day: the group's nearest one (a punch list, a tarp, the trailer to the dump).
      || mine.slice().sort((a, b) => Math.abs(a.start - noon) - Math.abs(b.start - noon) || a.plan.key.localeCompare(b.plan.key))[0]?.plan;
  };
  const weeks = [...new Set(days.map(mondayOf))].sort();
  const latestWeek = weeks.at(-1)!;
  const shifts: PlannedShift[] = [];
  for (const person of people) {
    for (const date of days) {
      const key = `${person.userId}:${date}`;
      // A day off now and then.
      if (draw(`${key}:off`, 14) === 0) continue;
      const plan = jobOn(person.crew, date);
      const site = projectPoint(plan);
      const at = (h: number, m: number) => zonedTime(date, h, m, zone);
      const friday = new Date(zonedTime(date, 12, 0, zone)).getUTCDay() === 5;
      const start = at(6, 48) + draw(`${key}:in`, 30) * MIN;
      const lunch = at(11, 40) + draw(`${key}:lunch`, 40) * MIN;
      const lunchMinutes = 20 + draw(`${key}:break`, 4) * 5;
      const end = (friday ? at(14, 40) : at(15, 25)) + draw(`${key}:out`, 75) * MIN;
      const near = (salt: string) => ({ ...offset(site, 8 + draw(`${key}:${salt}:m`, 70), draw(`${key}:${salt}:b`, 360)), accuracy: 5 + draw(`${key}:${salt}:a`, 20) });
      shifts.push({
        key, userId: person.userId, date, week: mondayOf(date), projectKey: plan?.key || '',
        punches: [
          { action: 'clock_in', at: start, ...near('in') },
          { action: 'break_start', at: lunch, ...near('break') },
          { action: 'break_end', at: lunch + lunchMinutes * MIN, ...near('back') },
          { action: 'clock_out', at: end, ...near('out') }
        ],
        review: mondayOf(date) === latestWeek ? 'pending' : 'approved'
      });
    }
  }
  // Reviews happen the Monday morning after each week, a person at a time.
  for (const shift of shifts) if (shift.review === 'approved') {
    const [y, m, d] = shift.week.split('-').map(Number) as [number, number, number];
    const monday = new Date(Date.UTC(y, m - 1, d) + 7 * DAY).toISOString().slice(0, 10);
    shift.reviewed_at = Math.min(now - 30 * MIN, zonedTime(monday, 8, 20, zone) + (people.findIndex((person) => person.userId === shift.userId) * 4 + draw(`${shift.key}:review`, 3)) * MIN);
  }
  const byWeek = (week: string) => shifts.filter((shift) => shift.week === week);
  // One shift rejected: a clock-out forgotten until the evening, in the most recent approved week.
  const reviewedWeek = weeks.filter((week) => week !== latestWeek).at(-1);
  const forgotten = reviewedWeek ? byWeek(reviewedWeek).filter((shift) => shift.userId === people[Math.min(2, people.length - 1)]!.userId).at(-2) : undefined;
  if (forgotten) {
    const out = forgotten.punches.find((punch) => punch.action === 'clock_out')!;
    out.at = zonedTime(forgotten.date, 21, 47, zone);
    forgotten.review = 'rejected';
    forgotten.note = 'Clock-out is 9:47 PM: you left the job around 4:30. Fix the clock-out time and send it again.';
  }
  // One shift clocked in from the road, several kilometers from the job (the pending week, so it is there to review).
  const far = byWeek(latestWeek).find((shift) => shift.userId === people[Math.min(1, people.length - 1)]!.userId) || shifts.filter((shift) => shift.review === 'pending')[0];
  if (far) {
    const site = projectPoint(input.plans.find((plan) => plan.key === far.projectKey));
    Object.assign(far.punches[0]!, offset(site, 6_400 + draw(`${far.key}:far`, 2_500), 200 + draw(`${far.key}:farb`, 60)), { accuracy: 12 });
    far.far = true;
  }
  // During the working day, the first foreman is still on the clock today.
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).format(new Date(now)));
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' }).format(new Date(now));
  if (hour >= ACTIVE_SHIFT_HOURS[0] && hour < ACTIVE_SHIFT_HOURS[1] && weekday !== 'Sat' && weekday !== 'Sun') {
    const person = people[0]!;
    const plan = jobOn(person.crew, today);
    const site = projectPoint(plan);
    const start = Math.min(zonedTime(today, 6, 52, zone) + draw(`${person.userId}:${today}:in`, 20) * MIN, now - 30 * MIN);
    shifts.push({ key: `${person.userId}:${today}`, userId: person.userId, date: today, week: mondayOf(today), projectKey: plan?.key || '', review: 'active',
      punches: [{ action: 'clock_in', at: start, ...offset(site, 25, 90), accuracy: 9 }] });
  }
  return shifts.sort((a, b) => a.punches[0]!.at - b.punches[0]!.at || a.userId.localeCompare(b.userId));
}

/** Who is on the clock: the first two roofing groups' members (four to six hourly people), else the service technician. */
export function timesheetPeople(company: { crews: { memberIds: string[] }[]; serviceTech?: string }): TimesheetPerson[] {
  const crew = company.crews.slice(0, 2).flatMap((group, index) => group.memberIds.filter(Boolean).map((userId) => ({ userId, crew: index as number | null })));
  const seen = new Set<string>();
  const people = crew.filter((person) => !seen.has(person.userId) && !!seen.add(person.userId)).slice(0, 6);
  return people.length ? people : company.serviceTech ? [{ userId: company.serviceTech, crew: null }] : [];
}

export type TimesheetWriteInput = {
  ctx: PlatformAuthContext;
  now: number;
  zone: string;
  plans: ProjectPlan[];
  company: { crews: { memberIds: string[] }[]; serviceTech?: string; officeManagerId?: string; gmId?: string; ownerId: string };
  projectId: (key: string) => string;
  step: <T>(name: string, run: () => Promise<T>) => Promise<T | undefined>;
};

/** Writes the plan through the time clock and timesheet writers, then refreshes each person's earnings. */
export async function writeDemoTimesheets(input: TimesheetWriteInput) {
  const { ctx, now, zone, step } = input;
  const org = ctx.orgId;
  const storage = await import('../../platform/storage.js');
  const clock = await import('../../workforce/crew_storage.js');
  const people = timesheetPeople(input.company);
  // Only the jobs that were written (a test writes a few), and only once per key.
  const keys = [...new Set(input.plans.filter((plan) => plan.work.length).map((plan) => plan.key))];
  const written = new Set<string>();
  for (const key of keys) if (await storage.readDocument(org, 'projects', input.projectId(key)).catch(() => null)) written.add(key);
  const shifts = planDemoTimesheets({ now, zone, plans: input.plans, people, exists: (key) => written.has(key) });
  if (!shifts.length) return { shifts: 0, written: 0, reviewed: 0, refreshed: 0 };
  const reviewer = input.company.officeManagerId || input.company.gmId || input.company.ownerId;
  const from = new Date(Math.min(...shifts.map((shift) => shift.punches[0]!.at)) - DAY).toISOString();
  let made = 0, reviewed = 0;
  for (const person of people) {
    const existing = await clock.listCrewTimeShifts(org, { user_id: person.userId, from, limit: 1000 }) as JsonObject[];
    const onDay = new Map(existing.map((shift) => [localDate(+new Date(text(shift.clocked_in_at)), zone), shift]));
    for (const shift of shifts.filter((entry) => entry.userId === person.userId)) {
      let current = onDay.get(shift.date);
      if (!current) {
        const projectId = shift.projectKey ? input.projectId(shift.projectKey) : '';
        for (const punch of shift.punches) {
          // The metadata the crew app sends (crew_api.ts clockActionMetadata), with the place the phone reported.
          const metadata = {
            project_id: projectId, timezone: zone, client_path: '/portal/',
            location: { status: 'captured', latitude: punch.latitude, longitude: punch.longitude, accuracy_meters: punch.accuracy, captured_at: new Date(punch.at - 4_000).toISOString(), reason: '' },
            request: { ip: '', user_agent: '' }, source: 'crew_app'
          };
          await step('timesheets.clock', () => atTime(punch.at, () => clock.performCrewTimeClockAction(org, person.userId, punch.action, metadata)));
        }
        made++;
        current = (await clock.listCrewTimeShifts(org, { user_id: person.userId, from: new Date(shift.punches[0]!.at - MIN).toISOString(), limit: 1 }) as JsonObject[]).at(-1);
      }
      // A review the manager has not done yet (a run that stopped part-way did the shift but not its review).
      if (!current || !(shift.review === 'approved' || shift.review === 'rejected') || text(current.status) !== 'closed' || text(current.approval_status) !== 'pending' || (current.audit as unknown[] | undefined)?.length) continue;
      const shiftId = text(current.id);
      await step('timesheets.review', () => atTime(shift.reviewed_at ?? now - 20 * MIN, () => clock.setCrewTimeShiftApproval(org, shiftId, { status: shift.review, expected_revision: Number(current!.revision || 0), ...(shift.note ? { manager_note: shift.note } : {}) }, reviewer)));
      reviewed++;
    }
  }
  // What the approved hours are worth: each person's pay rules (`hourly_time_clock`, their own rate) post to the ledger.
  let refreshed = 0;
  const { refreshPayeeEarnings } = await import('../../payroll/pay-refresh.js');
  const { userPublicationContext } = await import('../../platform/publication/context.js');
  const asOf = now - 10 * MIN;
  for (const person of people) {
    const result = await step('timesheets.pay', () => atTime(asOf, () => refreshPayeeEarnings(org, { type: 'organization_user', id: person.userId }, { asOf: new Date(asOf).toISOString(), context: userPublicationContext(ctx) })));
    if (result) refreshed++;
    const unresolved = (result?.unresolved || []).filter((entry) => entry.rule_id === 'hourly_time_clock');
    if (unresolved.length) await step('timesheets.pay_unresolved', async () => { throw new Error(unresolved.map((entry) => entry.reason).join('; ')); });
  }
  return { shifts: shifts.length, written: made, reviewed, refreshed, far: shifts.filter((shift) => shift.far).map((shift) => shift.key), active: shifts.filter((shift) => shift.review === 'active').map((shift) => shift.key) };
}

export const _test = { mondayOf, offset };
