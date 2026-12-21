import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, forbidden } from "../platform/errors.js";
import { listDocuments, readBranchModule, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { resolveOrganizationTimezone, zonedInstant, zonedParts } from "../platform/timezone.js";
import { getAssigneeDatabase, listAssigneeRecords, readAssigneeRecord, requireActor, type Actor } from "./base.js";
import { assigneeKey, parseAssigneeKey, type AssigneeKind, type AssigneeRecord } from "./contract.js";

/**
 * Availability: when an assignee can be given work. See docs/architecture/assignee-base.md ("Availability").
 *
 * One store, one resolver. Every entry names a **target** and carries one **rule**:
 *
 * - target: the whole organization, a branch, a department, an access role, a group type, a company type, or one
 *   assignee (a person, a group of users, an outside company). A group as the target reaches the group and its people.
 * - rule: weekly working hours (`weekly_hours`), the hours of one date (`day_hours`), a dated block (`block`: a day off,
 *   a holiday, a hold; whole days or an exact interval) or recurring time off (`recurring_block`).
 *
 * Resolution, for one assignee and a window: for each local day the working hours come from the most specific target
 * that says anything about that day (a `day_hours` entry beats `weekly_hours` of the same or a less specific target);
 * with nothing said, the whole day is working time. Any block from any target that reaches the assignee removes the
 * time it covers. The slot engine (appointments/availability.ts), routing and the roster (roster.ts) all read this.
 */

// ---- Contract ----
export const AVAILABILITY_TARGET_KINDS = ["organization", "branch", "department", "role", "group_type", "company_type", "assignee"] as const;
export type AvailabilityTargetKind = typeof AVAILABILITY_TARGET_KINDS[number];
export const AVAILABILITY_RULE_KINDS = ["weekly_hours", "day_hours", "block", "recurring_block"] as const;
export type AvailabilityRuleKind = typeof AVAILABILITY_RULE_KINDS[number];
/** How specific each target is for a given assignee. Higher wins for working hours. */
const RANK = { organization: 0, branch: 1, department: 2, role: 3, group_type: 4, company_type: 4, member_of: 5, self: 6 } as const;

const clock = z.string().trim().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/, "Use HH:MM.");
const day = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
const instant = z.string().trim().max(40).refine((value) => Number.isFinite(Date.parse(value)), "Use an ISO date-time.");
const timeRange = z.object({ start: clock, end: clock }).strict();
const weekday = z.enum(["0", "1", "2", "3", "4", "5", "6"]);
export const availabilityTargetSchema = z.object({
  kind: z.enum(AVAILABILITY_TARGET_KINDS),
  /** The branch, department, role, type id, or the assignee key (`organization_user:<id>`). Empty for the organization. */
  id: z.string().trim().max(240).default("")
}).strict().superRefine((target, ctx) => {
  if (target.kind === "organization") return;
  if (!target.id) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Name who this is for." });
  if (target.kind === "assignee" && !parseAssigneeKey(target.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Name the assignee by its key, such as organization_user:<id>." });
});
export type AvailabilityTarget = { kind: AvailabilityTargetKind; id: string };

const common = {
  id: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/).optional(),
  target: availabilityTargetSchema,
  /** Shown with the time off: "Dentist", "Thanksgiving". */
  reason: z.string().trim().max(300).optional(),
  /** What kind of time this is, the organization's own words: day_off, holiday, hold, vacation. Free text. */
  category: z.string().trim().max(40).optional(),
  expected_revision: z.number().int().positive().optional()
};
export const availabilityEntryInputSchema = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("weekly_hours"),
    /** Weekday (0 Sunday to 6 Saturday) to the times worked. A weekday left out, or with no times, is not worked. */
    days: z.record(weekday, z.array(timeRange).max(6)),
    starts_on: day.optional(), ends_on: day.optional() }).strict(),
  z.object({ ...common, kind: z.literal("day_hours"), date: day,
    /** The times worked that date. Empty means not working that date. */
    ranges: z.array(timeRange).max(6) }).strict(),
  z.object({ ...common, kind: z.literal("block"),
    /**
     * Whole local days, `start_date` through `end_date`. Otherwise the exact interval `from` to `until`, or part of one
     * local `date`: from `start` (left out: the start of the day) to `end` (left out: the end of the day), in the
     * organization's time zone. Part of a day is stored as the exact interval.
     */
    all_day: z.boolean(),
    start_date: day.optional(), end_date: day.optional(), from: instant.optional(), until: instant.optional(),
    date: day.optional(), start: clock.optional(), end: clock.optional() }).strict(),
  z.object({ ...common, kind: z.literal("recurring_block"),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    /** Left out: the whole day. */
    start: clock.optional(), end: clock.optional(),
    starts_on: day, ends_on: day.optional(),
    /** 1 every week, 2 every other week from `starts_on`, and so on. */
    every_weeks: z.number().int().min(1).max(8).optional() }).strict()
]).superRefine((entry, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  if (entry.kind === "block") {
    if (entry.all_day) {
      if (!entry.start_date) fail("Give the first day off.");
      else if (entry.end_date && entry.end_date < entry.start_date) fail("The last day off cannot come before the first.");
    } else if (entry.date) {
      if (entry.from || entry.until) fail("Give part of a day (date, start, end) or an exact interval (from, until), not both.");
      else if (entry.start && entry.end && entry.end !== "24:00" && entry.end <= entry.start) fail("Time off must end after it starts.");
      else if (entry.start === "24:00" || entry.end === "00:00") fail("Time off must end after it starts.");
    } else if (!entry.from || !entry.until) fail("Give when the time off starts and ends.");
    else if (Date.parse(entry.from) >= Date.parse(entry.until)) fail("Time off must end after it starts.");
  }
  if (entry.kind === "recurring_block" && (!!entry.start !== !!entry.end)) fail("Give both a start and an end time, or neither for the whole day.");
  if (entry.kind === "weekly_hours" && entry.starts_on && entry.ends_on && entry.ends_on < entry.starts_on) fail("The hours cannot end before they start.");
  if (entry.kind === "recurring_block" && entry.ends_on && entry.ends_on < entry.starts_on) fail("The time off cannot end before it starts.");
});
export type AvailabilityEntryInput = z.infer<typeof availabilityEntryInputSchema>;
type TimeRange = { start: string; end: string };
export type AvailabilityRule =
  | { kind: "weekly_hours"; days: Partial<Record<string, TimeRange[]>>; starts_on?: string; ends_on?: string }
  | { kind: "day_hours"; date: string; ranges: TimeRange[] }
  | { kind: "block"; all_day: boolean; start_date?: string; end_date?: string; from?: string; until?: string }
  | { kind: "recurring_block"; days: number[]; start?: string; end?: string; starts_on: string; ends_on?: string; every_weeks?: number };
export type AvailabilityEntry = AvailabilityRule & {
  id: string; target: AvailabilityTarget; reason: string; category: string; revision: number; updated_at: string; updated_by_user_id: string;
};

// ---- Store ----
const text = (value: unknown) => String(value ?? "").trim();
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const parse = (value: unknown): Record<string, unknown> => { try { return record(JSON.parse(String(value || "{}"))); } catch { return {}; } };
const view = (row: Record<string, unknown>): AvailabilityEntry => ({
  ...(parse(row.rule_json) as AvailabilityRule),
  kind: text(row.kind) as AvailabilityRuleKind,
  id: text(row.id), target: { kind: text(row.target_kind) as AvailabilityTargetKind, id: text(row.target_id) },
  reason: text(row.reason), category: text(row.category), revision: Number(row.revision || 1),
  updated_at: text(row.updated_at), updated_by_user_id: text(row.updated_by_user_id)
} as AvailabilityEntry);
const ruleOf = (entry: AvailabilityEntryInput): AvailabilityRule => {
  const { id: _id, target: _target, reason: _reason, category: _category, expected_revision: _revision, ...rule } = entry;
  if (rule.kind === "block") return rule.all_day ? { kind: "block", all_day: true, start_date: rule.start_date, end_date: rule.end_date || rule.start_date } : { kind: "block", all_day: false, from: new Date(Date.parse(rule.from!)).toISOString(), until: new Date(Date.parse(rule.until!)).toISOString() };
  return rule as AvailabilityRule;
};

/** Every availability entry of the organization. Old stores are moved in the first time an organization is read. Reads only otherwise. */
export async function listAvailabilityEntries(orgId: string): Promise<AvailabilityEntry[]> {
  await migrateLegacyAvailability(orgId);
  return (await getAssigneeDatabase().prepare("SELECT * FROM assignee_availability WHERE organization_id=? ORDER BY created_at ASC, id ASC").all(orgId)).map(view);
}
export async function readAvailabilityEntry(orgId: string, id: string) {
  const row = await getAssigneeDatabase().prepare("SELECT * FROM assignee_availability WHERE organization_id=? AND id=?").get(orgId, id);
  return row ? view(row) : null;
}

/** The one writer of an entry. Callers authorize and check the target first. */
export async function storeAvailabilityEntry(orgId: string, entry: AvailabilityEntryInput, userId: string): Promise<AvailabilityEntry> {
  const id = entry.id || `availability_${randomBytes(9).toString("hex")}`;
  const now = new Date().toISOString();
  const rule = ruleOf(entry);
  return getAssigneeDatabase().transaction(async (db) => {
    const current = await db.prepare("SELECT * FROM assignee_availability WHERE organization_id=? AND id=?").get(orgId, id);
    if (entry.expected_revision !== undefined && Number(current?.revision || 0) !== entry.expected_revision) throw conflict("assignee_availability_revision_conflict", "This availability changed elsewhere. Reload and try again.");
    const values = [entry.target.kind, entry.target.id, rule.kind, JSON.stringify(rule), entry.reason || "", entry.category || ""];
    if (current) await db.prepare("UPDATE assignee_availability SET target_kind=?, target_id=?, kind=?, rule_json=?, reason=?, category=?, revision=revision+1, updated_at=?, updated_by_user_id=? WHERE organization_id=? AND id=?").run(...values, now, userId, orgId, id);
    else await db.prepare("INSERT INTO assignee_availability (organization_id, id, target_kind, target_id, kind, rule_json, reason, category, revision, created_at, updated_at, updated_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)").run(orgId, id, ...values, now, now, userId);
    return view((await db.prepare("SELECT * FROM assignee_availability WHERE organization_id=? AND id=?").get(orgId, id))!);
  }, `${orgId}:availability:${id}`);
}

// ---- Who may change what ----
type Structure = Awaited<ReturnType<typeof import("../workforce/organization-structure.js").resolveOrganizationStructure>>;
/** The branches a target lives in. Empty with `every`: the target reaches every branch (organization, a role, a type, a company with no branch). */
async function targetBranches(orgId: string, target: AvailabilityTarget, structure: Structure): Promise<{ branch_ids: string[]; every: boolean; name: string }> {
  if (target.kind === "organization") return { branch_ids: [], every: true, name: "Everyone" };
  if (target.kind === "branch") {
    const branch = structure.branches.find((entry) => entry.id === target.id);
    if (!branch) throw badRequest("assignee_availability_unknown_target", "That branch is not in this organization.");
    return { branch_ids: [branch.id], every: false, name: branch.name || branch.id };
  }
  if (target.kind === "department") {
    const department = structure.catalog.departments.find((entry) => entry.id === target.id && entry.status !== "archived");
    if (!department) throw badRequest("assignee_availability_unknown_target", "That department is not in this organization.");
    return { branch_ids: [department.branch_id], every: false, name: department.label || department.id };
  }
  if (target.kind === "assignee") {
    const ref = parseAssigneeKey(target.id)!;
    const found = await readAssigneeRecord(orgId, ref);
    if (!found || found.status === "archived") throw badRequest("assignee_unknown", "That person, group or company is not available in this organization.");
    return { branch_ids: found.branch_ids, every: found.kind === "organization_connection" && !found.branch_ids.length, name: found.name };
  }
  return { branch_ids: [], every: true, name: target.id };
}
async function assertTargetManageable(orgId: string, target: AvailabilityTarget, actor: Actor) {
  const structure = await (await import("../workforce/organization-structure.js")).resolveOrganizationStructure(orgId);
  const where = await targetBranches(orgId, target, structure);
  if (actor.system) return;
  const { branchScope, canManageBranches } = await import("../workforce/branch-scope.js");
  const scope = branchScope(actor as PlatformAuthContext);
  // Something that reaches every branch can be changed only by someone who manages every branch.
  if (where.every ? scope.restricted_manage : !canManageBranches(scope, where.branch_ids)) throw forbidden("branch_scope_denied", "This availability reaches people in a branch you cannot manage.");
}
const writeDenied = ["assignee_availability_denied", "Changing availability requires schedule management access."] as const;

export async function saveAvailabilityEntry(orgId: string, input: unknown, actor: Actor): Promise<AvailabilityEntry> {
  requireActor(orgId, actor, "manage_schedule", ...writeDenied);
  const parsed = availabilityEntryInputSchema.parse(input);
  if (parsed.id) {
    const current = await readAvailabilityEntry(orgId, parsed.id);
    if (current) await assertTargetManageable(orgId, current.target, actor);
  }
  await assertTargetManageable(orgId, parsed.target, actor);
  return storeAvailabilityEntry(orgId, await exactBlock(orgId, parsed), text(actor.userId));
}
/** Part of one local day becomes the exact interval it covers, in the organization's time zone. */
async function exactBlock(orgId: string, entry: AvailabilityEntryInput): Promise<AvailabilityEntryInput> {
  if (entry.kind !== "block" || entry.all_day || !entry.date) return entry;
  const { date, start, end, ...rest } = entry;
  const timezone = await resolveOrganizationTimezone(orgId, "default");
  return { ...rest, from: new Date(localInstant(date, start ? minuteOf(start) : 0, timezone)).toISOString(), until: new Date(localInstant(date, end ? minuteOf(end) : 24 * 60, timezone)).toISOString() };
}
export const availabilityRemoveInputSchema = z.object({ id: z.string().trim().min(1).max(120) }).strict();
export async function removeAvailabilityEntry(orgId: string, input: unknown, actor: Actor) {
  requireActor(orgId, actor, "manage_schedule", ...writeDenied);
  const parsed = availabilityRemoveInputSchema.parse(input);
  const current = await readAvailabilityEntry(orgId, parsed.id);
  if (!current) throw badRequest("assignee_availability_unknown", "This availability entry is unavailable.");
  await assertTargetManageable(orgId, current.target, actor);
  await getAssigneeDatabase().prepare("DELETE FROM assignee_availability WHERE organization_id=? AND id=?").run(orgId, parsed.id);
  return { id: parsed.id, removed: true };
}
/** Removes what names one assignee directly. Group, role and department entries stay: they reach other people too. */
export async function removeAvailabilityForAssignee(orgId: string, key: string) {
  return (await getAssigneeDatabase().prepare("DELETE FROM assignee_availability WHERE organization_id=? AND target_kind='assignee' AND target_id=?").run(orgId, key)).changes;
}

// ---- Resolution (pure) ----
export type Interval = { from: string; until: string };
type Span = [number, number];
/** What resolution needs to know about one assignee. */
export type AvailabilitySubject = {
  key: string; kind: AssigneeKind; name: string; status: string;
  type_ids: string[]; department_ids: string[]; branch_ids: string[];
  /** For a person: the groups they are in, and those groups' types. */
  group_ids: string[]; group_type_ids: string[];
};
export type AvailabilityOff = Interval & { reason: string; category: string; source: "block" | "outside_hours"; entry_id: string; target: AvailabilityTarget | null };
export type DayHours = { date: string; ranges: TimeRange[]; entry_id: string; target: AvailabilityTarget | null };
export type ResolvedAvailability = {
  assignee_id: string; name: string; kind: AssigneeKind;
  /** Some entry set working hours for a day in the window. When false, every hour is working time. */
  hours_defined: boolean;
  working: Interval[]; available: Interval[]; off: AvailabilityOff[]; hours: DayHours[];
};

export function subjectsFromRecords(records: AssigneeRecord[]): AvailabilitySubject[] {
  const groups = records.filter((entry) => entry.traits.has_members && entry.status !== "archived");
  return records.map((entry) => {
    const mine = entry.kind === "organization_user" ? groups.filter((group) => group.status === "active" && group.members.some((member) => member.user_id === entry.ref.id)) : [];
    return {
      key: entry.key, kind: entry.kind, name: entry.name, status: entry.status,
      type_ids: entry.type_ids, department_ids: entry.department_ids, branch_ids: entry.branch_ids,
      group_ids: mine.map((group) => group.key), group_type_ids: [...new Set(mine.flatMap((group) => group.type_ids))]
    };
  });
}
/** How specifically a target names this assignee, or -1 when it does not reach them. */
export function targetRank(subject: AvailabilitySubject, target: AvailabilityTarget): number {
  switch (target.kind) {
    case "organization": return RANK.organization;
    case "branch": return subject.branch_ids.includes(target.id) || (subject.kind === "organization_connection" && !subject.branch_ids.length) ? RANK.branch : -1;
    case "department": return subject.department_ids.includes(target.id) ? RANK.department : -1;
    case "role": return subject.kind === "organization_user" && subject.type_ids.includes(target.id) ? RANK.role : -1;
    case "group_type": return (subject.kind === "resource_group" && subject.type_ids.includes(target.id)) || subject.group_type_ids.includes(target.id) ? RANK.group_type : -1;
    case "company_type": return subject.kind === "organization_connection" && subject.type_ids.includes(target.id) ? RANK.company_type : -1;
    case "assignee": return target.id === subject.key ? RANK.self : subject.group_ids.includes(target.id) ? RANK.member_of : -1;
    default: return -1;
  }
}

const minuteOf = (value: string) => { const [h, m] = value.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const dateParts = (date: string) => date.split("-").map(Number) as [number, number, number];
export function addDays(date: string, amount: number) {
  const [y, m, d] = dateParts(date);
  return new Date(Date.UTC(y, m - 1, d + amount)).toISOString().slice(0, 10);
}
export const weekdayOf = (date: string) => { const [y, m, d] = dateParts(date); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
export function localDate(at: number, timezone: string) {
  const p = zonedParts(new Date(at), timezone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
/** The instant a local date and minute (0 to 1440, and past it into the next day) fall on. */
export function localInstant(date: string, minute: number, timezone: string) {
  const target = addDays(date, Math.floor(minute / 1440));
  const [y, m, d] = dateParts(target);
  const rest = ((minute % 1440) + 1440) % 1440;
  return zonedInstant(y, m, d, Math.floor(rest / 60), rest % 60, timezone).getTime();
}
const rangeSpan = (date: string, range: TimeRange, timezone: string): Span => {
  const start = minuteOf(range.start); let end = minuteOf(range.end);
  if (end <= start) end += 1440; // An overnight shift ends the next day.
  return [localInstant(date, start, timezone), localInstant(date, end, timezone)];
};
function union(spans: Span[]): Span[] {
  const sorted = spans.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  for (const span of sorted) { const last = out.at(-1); if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]); else out.push([...span]); }
  return out;
}
function subtract(spans: Span[], cuts: Span[]): Span[] {
  let out = union(spans);
  for (const [cs, ce] of union(cuts)) out = out.flatMap(([s, e]): Span[] => (ce <= s || cs >= e) ? [[s, e]] : [...(cs > s ? [[s, cs] as Span] : []), ...(ce < e ? [[ce, e] as Span] : [])]);
  return out;
}
const clip = (spans: Span[], [from, until]: Span) => spans.map(([s, e]): Span => [Math.max(s, from), Math.min(e, until)]).filter(([s, e]) => e > s);
const toInterval = ([s, e]: Span): Interval => ({ from: new Date(s).toISOString(), until: new Date(e).toISOString() });
const activeOn = (rule: { starts_on?: string; ends_on?: string }, date: string) => (!rule.starts_on || rule.starts_on <= date) && (!rule.ends_on || date <= rule.ends_on);

/** The spans an entry's block covers within the local dates given. Empty for hours entries. */
function blockSpans(entry: AvailabilityEntry, dates: string[], timezone: string): Span[] {
  if (entry.kind === "block") {
    if (!entry.all_day) return [[Date.parse(entry.from!), Date.parse(entry.until!)]];
    return [[localInstant(entry.start_date!, 0, timezone), localInstant(addDays(entry.end_date || entry.start_date!, 1), 0, timezone)]];
  }
  if (entry.kind !== "recurring_block") return [];
  const every = entry.every_weeks || 1;
  const startWeek = Math.floor((Date.parse(`${entry.starts_on}T00:00:00Z`) / 86_400_000 + 4) / 7); // weeks start on Sunday
  return dates.filter((date) => entry.days.includes(weekdayOf(date)) && activeOn(entry, date)
    && (every === 1 || (Math.floor((Date.parse(`${date}T00:00:00Z`) / 86_400_000 + 4) / 7) - startWeek) % every === 0))
    .map((date) => entry.start && entry.end ? rangeSpan(date, { start: entry.start, end: entry.end }, timezone) : [localInstant(date, 0, timezone), localInstant(addDays(date, 1), 0, timezone)] as Span);
}

/**
 * One assignee's availability over a window: working hours by local day from the most specific target, minus every
 * block that reaches them. Pure.
 */
export function resolveAvailability(entries: AvailabilityEntry[], subject: AvailabilitySubject, window: Interval, timezone: string): ResolvedAvailability {
  const bounds: Span = [Date.parse(window.from), Date.parse(window.until)];
  const reaching = entries.map((entry) => ({ entry, rank: targetRank(subject, entry.target) })).filter((item) => item.rank >= 0);
  const dates: string[] = [];
  // One day before: an overnight range or a block from the previous local day can reach into the window.
  for (let date = addDays(localDate(bounds[0], timezone), -1), last = localDate(bounds[1], timezone); date <= last; date = addDays(date, 1)) dates.push(date);
  const weekly = reaching.filter((item) => item.entry.kind === "weekly_hours");
  const dated = reaching.filter((item) => item.entry.kind === "day_hours");
  const hours: DayHours[] = [];
  const working: Span[] = [];
  let defined = false;
  for (const date of dates) {
    const dayRules = dated.filter((item) => (item.entry as { date: string }).date === date);
    const weekRules = weekly.filter((item) => activeOn(item.entry as { starts_on?: string; ends_on?: string }, date));
    const best = (items: typeof reaching) => items.length ? Math.max(...items.map((item) => item.rank)) : -1;
    const dayRank = best(dayRules), weekRank = best(weekRules);
    let chosen: Array<{ entry: AvailabilityEntry; ranges: TimeRange[] }> = [];
    if (dayRank >= 0 && dayRank >= weekRank) chosen = dayRules.filter((item) => item.rank === dayRank).map((item) => ({ entry: item.entry, ranges: (item.entry as { ranges: TimeRange[] }).ranges }));
    else if (weekRank >= 0) chosen = weekRules.filter((item) => item.rank === weekRank).map((item) => ({ entry: item.entry, ranges: (item.entry as { days: Record<string, TimeRange[]> }).days[String(weekdayOf(date))] || [] }));
    if (chosen.length) {
      defined = true;
      // Two entries equally specific (a person in two groups with their own hours): the person works either.
      const ranges = chosen.flatMap((item) => item.ranges);
      for (const range of ranges) working.push(rangeSpan(date, range, timezone));
      hours.push({ date, ranges, entry_id: chosen[0]!.entry.id, target: chosen[0]!.entry.target });
    } else {
      working.push([localInstant(date, 0, timezone), localInstant(addDays(date, 1), 0, timezone)]);
      hours.push({ date, ranges: [{ start: "00:00", end: "24:00" }], entry_id: "", target: null });
    }
  }
  const workingSpans = clip(union(working), bounds);
  const blocks = reaching.flatMap((item) => clip(blockSpans(item.entry, dates, timezone), bounds).map((span) => ({ span, entry: item.entry })));
  const available = subtract(workingSpans, blocks.map((block) => block.span));
  const off: AvailabilityOff[] = [
    ...blocks.map(({ span, entry }) => ({ ...toInterval(span), reason: entry.reason || (entry.category ? entry.category.replace(/_/g, " ") : "Time off"), category: entry.category, source: "block" as const, entry_id: entry.id, target: entry.target })),
    ...subtract([bounds], workingSpans).map((span) => ({ ...toInterval(span), reason: "Outside working hours", category: "", source: "outside_hours" as const, entry_id: "", target: null }))
  ].sort((a, b) => a.from.localeCompare(b.from));
  return { assignee_id: subject.key, name: subject.name, kind: subject.kind, hours_defined: defined, working: workingSpans.map(toInterval), available: available.map(toInterval), off, hours: hours.filter((entry) => entry.date >= localDate(bounds[0], timezone)) };
}
/** Whether the whole of `[from, until)` is available time. */
export function availableThroughout(resolved: Pick<ResolvedAvailability, "available">, from: number, until: number) {
  return resolved.available.some((span) => Date.parse(span.from) <= from && until <= Date.parse(span.until));
}

// ---- Loading ----
export type AvailabilityContext = { entries: AvailabilityEntry[]; subjects: AvailabilitySubject[]; byKey: Map<string, AvailabilitySubject>; timezone: string };
/** Everything resolution reads, read once. Reads only (and moves old stores in on an organization's first read). */
export async function loadAvailabilityContext(orgId: string, branchId = "default", timezone?: string): Promise<AvailabilityContext> {
  const [entries, records, zone] = await Promise.all([listAvailabilityEntries(orgId), listAssigneeRecords(orgId), timezone || resolveOrganizationTimezone(orgId, branchId || "default")]);
  const subjects = subjectsFromRecords(records);
  return { entries, subjects, byKey: new Map(subjects.map((subject) => [subject.key.toLowerCase(), subject])), timezone: zone };
}
export function resolveFor(context: AvailabilityContext, key: string, window: Interval): ResolvedAvailability | null {
  const subject = context.byKey.get(key.toLowerCase());
  return subject ? resolveAvailability(context.entries, subject, window, context.timezone) : null;
}
/** Which assignees a target reaches: for a group, the group and its people. */
export function subjectsReached(context: AvailabilityContext, target: AvailabilityTarget) {
  return context.subjects.filter((subject) => targetRank(subject, target) >= 0);
}

/** The time each person and outside company is not available in a window, for the roster. Reads only. */
export async function availabilityUnavailability(orgId: string, window: Interval, branchId = "default") {
  const context = await loadAvailabilityContext(orgId, branchId);
  return unavailabilityFrom(context, window);
}
export function unavailabilityFrom(context: AvailabilityContext, window: Interval) {
  // Nothing set means everyone is available: skip the work.
  if (!context.entries.length) return [];
  return context.subjects.filter((subject) => subject.kind !== "resource_group").flatMap((subject) =>
    resolveAvailability(context.entries, subject, window, context.timezone).off.map((off) => ({ assignee_id: subject.key, from: off.from, until: off.until, reason: off.reason, source: off.source, source_id: off.entry_id || `hours:${subject.key}` })));
}

export const effectiveInputSchema = z.object({
  /** A local date; shorthand for that whole day. */
  date: day.optional(),
  from: instant.optional(), until: instant.optional(),
  /** Assignee keys. Left out: everyone (or everyone `target` reaches). */
  assignees: z.array(z.string().trim().min(1).max(240)).max(500).optional(),
  target: availabilityTargetSchema.optional(),
  branch_id: z.string().trim().max(120).optional()
}).strict().refine((value) => !!value.date || (!!value.from && !!value.until && Date.parse(value.from) < Date.parse(value.until)), "Give a date, or from and until.")
  .refine((value) => !value.from || !value.until || Date.parse(value.until) - Date.parse(value.from) <= 93 * 86_400_000, "Ask for at most 93 days at a time.");
/** Effective availability of the assignees asked for over a window, one row each. Reads only. */
export async function effectiveAvailability(orgId: string, input: unknown, visible?: (subject: AvailabilitySubject) => boolean) {
  const parsed = effectiveInputSchema.parse(input);
  const context = await loadAvailabilityContext(orgId, parsed.branch_id || "default");
  const window: Interval = parsed.date
    ? { from: new Date(localInstant(parsed.date, 0, context.timezone)).toISOString(), until: new Date(localInstant(addDays(parsed.date, 1), 0, context.timezone)).toISOString() }
    : { from: new Date(Date.parse(parsed.from!)).toISOString(), until: new Date(Date.parse(parsed.until!)).toISOString() };
  const wanted = parsed.assignees ? new Set(parsed.assignees.map((key) => key.toLowerCase())) : null;
  const subjects = (parsed.target ? subjectsReached(context, parsed.target) : context.subjects)
    .filter((subject) => subject.status !== "archived" && (!wanted || wanted.has(subject.key.toLowerCase())) && (!visible || visible(subject)))
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  const span = Date.parse(window.until) - Date.parse(window.from);
  const rows = subjects.map((subject) => {
    const resolved = resolveAvailability(context.entries, subject, window, context.timezone);
    const free = resolved.available.reduce((sum, entry) => sum + Date.parse(entry.until) - Date.parse(entry.from), 0);
    const workingTime = resolved.working.reduce((sum, entry) => sum + Date.parse(entry.until) - Date.parse(entry.from), 0);
    const blocked = resolved.off.some((entry) => entry.source === "block");
    return { ...resolved, status: free <= 0 ? "off" : blocked || (resolved.hours_defined && free < workingTime) ? "partial" : "on", type_ids: subject.type_ids, department_ids: subject.department_ids, branch_ids: subject.branch_ids, group_ids: subject.group_ids, available_minutes: Math.round(free / 60_000), window_minutes: Math.round(span / 60_000) };
  });
  return { timezone: context.timezone, window, rows };
}

// ---- Moving the old stores in, once ----
/*
 * Before this module there were three stores: the scheduling module's `availability_weekdays` and `unavailability`
 * (per-subject weekday lists and per-date flips, by bare subject id), its `resource_availability["<kind>:<id>"]`
 * working hours and whole-day exceptions, and `assignee_time_off` exact intervals. Time off rows move in the store's
 * own schema upgrade (base.ts); the scheduling settings move here the first time an organization's availability is
 * read, and those keys are then removed from the settings. Booking settings in `resource_availability` (enabled,
 * buffer, travel, overlap) stay where they are.
 */
const migrated = new Set<string>();
export async function migrateLegacyAvailability(orgId: string) {
  if (migrated.has(orgId)) return { migrated: false };
  const db = getAssigneeDatabase();
  if (await db.prepare("SELECT organization_id FROM assignee_availability_migrations WHERE organization_id=?").get(orgId)) { migrated.add(orgId); return { migrated: false }; }
  const branchIds = [...new Set(["default", ...(await listDocuments(orgId, "branch").catch(() => [])).map((document) => text(document.id))].filter(Boolean))];
  const records = await listAssigneeRecords(orgId).catch(() => [] as AssigneeRecord[]);
  const keyForBareId = (id: string) => (records.find((entry) => entry.kind === "organization_user" && entry.ref.id === id) || records.find((entry) => entry.ref.id === id))?.key || "";
  const created: AvailabilityEntryInput[] = [];
  const cleaned: Array<{ branchId: string; data: JsonObject; metadata: JsonObject }> = [];
  for (const branchId of branchIds) {
    const module = await readBranchModule(orgId, branchId, "scheduling").catch(() => null);
    const data = record(record(module).data) as JsonObject;
    const weekdays = record(data.availability_weekdays), flips = record(data.unavailability), resources = record(data.resource_availability);
    let touched = "availability_weekdays" in data || "unavailability" in data;
    for (const [subjectId, days] of Object.entries(weekdays)) {
      const key = keyForBareId(subjectId);
      if (!key || !Array.isArray(days)) continue;
      const worked = days.map(Number).filter((value) => value >= 0 && value <= 6);
      created.push({ kind: "weekly_hours", id: `legacy_week_${branchId}_${subjectId}`.slice(0, 120).replace(/[^A-Za-z0-9_.:-]/g, "_"), target: { kind: "assignee", id: key }, days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((value) => [String(value), worked.includes(value) ? [{ start: "00:00", end: "24:00" }] : []])) as Record<"0", TimeRange[]> });
    }
    for (const [subjectId, dates] of Object.entries(flips)) {
      const key = keyForBareId(subjectId);
      if (!key || !Array.isArray(dates)) continue;
      const listed = Array.isArray(weekdays[subjectId]) ? (weekdays[subjectId] as unknown[]).map(Number) : null;
      for (const date of dates.map(text).filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value))) {
        const id = `legacy_day_${subjectId}_${date}`.slice(0, 120).replace(/[^A-Za-z0-9_.:-]/g, "_");
        // A flip on a worked day takes it off; on a day not worked it makes it a working day.
        if (!listed || listed.includes(weekdayOf(date))) created.push({ kind: "block", id, target: { kind: "assignee", id: key }, all_day: true, start_date: date, end_date: date, category: "day_off", reason: "Day off" });
        else created.push({ kind: "day_hours", id, target: { kind: "assignee", id: key }, date, ranges: [{ start: "00:00", end: "24:00" }] });
      }
    }
    const keptResources: JsonObject = {};
    for (const [key, ruleValue] of Object.entries(resources)) {
      const rule = record(ruleValue);
      const ref = parseAssigneeKey(key);
      const { working_hours: hoursValue, exceptions: exceptionsValue, ...rest } = rule;
      if (hoursValue !== undefined || exceptionsValue !== undefined) touched = true;
      keptResources[key] = rest as JsonObject;
      if (!ref) continue;
      const rows = (Array.isArray(hoursValue) ? hoursValue : []).map(record);
      if (rows.length) {
        const days: Record<string, TimeRange[]> = { "0": [], "1": [], "2": [], "3": [], "4": [], "5": [], "6": [] };
        for (const row of rows) {
          const start = text(row.start || row.start_time) || "00:00", end = text(row.end || row.end_time) || "24:00";
          if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) continue;
          for (const value of (Array.isArray(row.days) ? row.days : []).map(Number)) if (value >= 0 && value <= 6) days[String(value)]!.push({ start, end });
        }
        created.push({ kind: "weekly_hours", id: `legacy_hours_${branchId}_${key}`.slice(0, 120).replace(/[^A-Za-z0-9_.:-]/g, "_"), target: { kind: "assignee", id: assigneeKey(ref) }, days: days as Record<"0", TimeRange[]> });
      }
      for (const exception of (Array.isArray(exceptionsValue) ? exceptionsValue : []).map(record)) {
        const date = text(exception.date);
        if (exception.available !== false || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        created.push({ kind: "block", id: `legacy_exception_${key}_${date}`.slice(0, 120).replace(/[^A-Za-z0-9_.:-]/g, "_"), target: { kind: "assignee", id: assigneeKey(ref) }, all_day: true, start_date: date, end_date: date, category: "day_off", reason: text(exception.reason || exception.note) || "Day off" });
      }
    }
    if (touched) {
      const { availability_weekdays: _w, unavailability: _u, resource_availability: _r, ...rest } = data;
      cleaned.push({ branchId, data: { ...rest, ...(Object.keys(resources).length ? { resource_availability: keptResources } : {}) }, metadata: record(record(module).metadata) as JsonObject });
    }
  }
  for (const entry of created) {
    const parsed = availabilityEntryInputSchema.safeParse(entry);
    if (parsed.success && !(await readAvailabilityEntry(orgId, parsed.data.id!))) await storeAvailabilityEntry(orgId, parsed.data, "");
  }
  for (const entry of cleaned) await saveBranchModule(orgId, entry.branchId, "scheduling", { data: entry.data, metadata: entry.metadata }, { replace: true });
  await db.prepare("INSERT INTO assignee_availability_migrations (organization_id, migrated_at, entries) VALUES (?, ?, ?) ON CONFLICT (organization_id) DO NOTHING").run(orgId, new Date().toISOString(), created.length);
  migrated.add(orgId);
  return { migrated: true, entries: created.length, branches: cleaned.map((entry) => entry.branchId) };
}
/** Tests: forget which organizations this process has already checked. */
export function forgetAvailabilityMigrations() { migrated.clear(); }
