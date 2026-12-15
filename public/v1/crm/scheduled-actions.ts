import { randomBytes } from "node:crypto";
import { z } from "zod";
import { backgroundAuthContext, can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { PlatformError, badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { resolveOrganizationTimezone, safeTimezone, zonedInstant, zonedParts } from "../platform/timezone.js";
import { collectionPermission, crmViewStore, matchingRows, readView, runQuery, type CrmView } from "./views.js";
import { ROWLESS_COLLECTIONS } from "./records.js";

// Scheduled actions (docs/architecture/crm-overview.md, "Schedule widget and scheduled actions"): one list action
// run on a view's rows at a date and time, once or every year. It runs on the platform worker as its creator, with
// that person's access as it is then, through the action's unattended path: the same engines, caps, opt-outs and
// sending hours as a run someone clicks. Nothing here sends anything itself.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const parse = (value: unknown, fallback: unknown) => { try { return JSON.parse(text(value)) ?? fallback; } catch { return fallback; } };
const nowIso = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url").replace(/[^a-zA-Z0-9]/g, "x")}`;

/** A run more than this late is skipped, not sent: a Merry Christmas text does not go out on January 3. */
export const LATE_LIMIT_MS = 24 * 3_600_000;
/** How long a worker holds a run it claimed before another may take it (a crash mid-run). */
const LEASE_MS = 30 * 60_000;
const MAX_PER_VIEW = 50;
/** The rows a run reaches at most; the engines' own limits (50,000 texts, 10,000 emails) still apply. */
const MAX_ROWS = 50_000;

// ---- Shape --------------------------------------------------------------------------------------------------------

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00.");
export const whenSchema = z.union([
  z.object({ at: z.string().datetime({ offset: true }) }).strict(),
  z.object({ yearly: z.object({ month: z.number().int().min(1).max(12), day: z.number().int().min(1).max(31), time: hhmm }).strict() }).strict()
]);
export type ScheduleWhen = z.infer<typeof whenSchema>;

/**
 * Who a scheduled action reaches: the rows of the view it is on (`rows`, the default), the rows of another saved view
 * (`view`), or no one (`none`), for something done once rather than per row. A view audience is read when the action
 * runs, as its creator sees it then.
 */
export const audienceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rows") }).strict(),
  z.object({ kind: z.literal("view"), view_id: z.string().trim().min(1).max(120) }).strict(),
  z.object({ kind: z.literal("none") }).strict()
]);
export type ScheduleAudience = z.infer<typeof audienceSchema>;
const ROWS: ScheduleAudience = { kind: "rows" };

const createSchema = z.object({
  action_id: z.string().trim().min(1).max(160),
  input: z.record(z.unknown()).default({}),
  label: z.string().trim().min(1).max(160),
  when: whenSchema,
  time_zone: z.string().trim().max(80).default(""),
  enabled: z.boolean().default(true),
  title: z.string().trim().max(300).default(""),
  description: z.string().trim().max(4000).default(""),
  audience: audienceSchema.optional()
}).strict();
const patchSchema = z.object({
  input: z.record(z.unknown()).optional(),
  label: z.string().trim().min(1).max(160).optional(),
  when: whenSchema.optional(),
  time_zone: z.string().trim().max(80).optional(),
  enabled: z.boolean().optional(),
  title: z.string().trim().max(300).optional(),
  description: z.string().trim().max(4000).optional(),
  audience: audienceSchema.optional(),
  expected_revision: z.number().int().positive()
}).strict();

export type LastRun = { at: string; for: string; status: "done" | "skipped" | "failed"; done: number; failed: number; skipped: number; reason: string; reasons: Record<string, number>; ref: string };
export type ScheduledAction = {
  id: string; view_id: string; action_id: string; input: JsonObject; label: string; when: ScheduleWhen; time_zone: string;
  enabled: boolean; created_by: string; revision: number; last_run: LastRun | null; next_run_at: string;
  title: string; description: string; created_at: string; updated_at: string; audience: ScheduleAudience;
};

function fromRow(row: JsonObject): ScheduledAction {
  return {
    id: text(row.id), view_id: text(row.view_id), action_id: text(row.action_id), input: object(parse(row.input_json, {})), label: text(row.label),
    when: parse(row.when_json, {}) as ScheduleWhen, time_zone: text(row.time_zone), enabled: Number(row.enabled) === 1, created_by: text(row.created_by),
    revision: Number(row.revision || 1), last_run: (parse(row.last_run_json, null) as LastRun | null) || null, next_run_at: text(row.next_run_at),
    title: text(row.title), description: text(row.description), created_at: text(row.created_at), updated_at: text(row.updated_at),
    audience: (() => { const parsed = audienceSchema.safeParse(parse(row.audience_json, null)); return parsed.success ? parsed.data : ROWS; })()
  };
}

/** A body that does not fit is a 400 that says what is wrong, never a 500. */
function bodyOf<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown): T {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) { const issue = parsed.error.issues[0]; throw badRequest("crm_schedule_invalid", issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Check the scheduled action.", { issues: parsed.error.issues }); }
  return parsed.data;
}

// ---- When it runs -------------------------------------------------------------------------------------------------

const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * The first time this schedule runs after `after`: a one-off's own instant (or nothing once it is past), a yearly
 * one's next month/day/time in its zone. A day past the end of a month (February 29) is that month's last day.
 */
export function nextRunAt(when: ScheduleWhen, timeZone: string, after: Date): string {
  if ("at" in when) { const at = Date.parse(when.at); return Number.isFinite(at) && at > after.getTime() ? new Date(at).toISOString() : ""; }
  const { month, day, time } = when.yearly;
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  const startYear = zonedParts(after, timeZone).year;
  for (let year = startYear; year <= startYear + 2; year++) {
    const instant = zonedInstant(year, month, Math.min(day, daysIn(year, month)), hour, minute, timeZone);
    if (instant.getTime() > after.getTime()) return instant.toISOString();
  }
  return "";
}

/** A one-off is due once, at its time; it may be saved for any future time. */
function firstRunAt(when: ScheduleWhen, timeZone: string) {
  const next = nextRunAt(when, timeZone, new Date());
  if (!next) throw badRequest("crm_schedule_past", "Choose a time in the future.");
  return next;
}

// ---- Unattended paths ---------------------------------------------------------------------------------------------

type Subject = { type: "project"; project_id: string; contact_id?: string } | { type: "contact"; contact_id: string };
type RunOutcome = { done: number; failed: number; skipped: number; reasons: Record<string, number>; ref: string; reason?: string };
type Runner = {
  /** Who it can reach: rows (of this or another view) and/or no one. */
  audiences: Array<"rows" | "none">;
  /** What one run needs in `input`; parsed when saved and again before each run. */
  input: z.ZodType<JsonObject>;
  /** May this person run it by hand? Throws a 403 (or 400) when not. Run at save and at every run. */
  check(ctx: PlatformAuthContext, input: JsonObject): Promise<void>;
  /** Runs it once on these subjects. `runKey` is unique to this schedule and run. */
  run(ctx: PlatformAuthContext, subjects: Subject[], input: JsonObject, runKey: string, label: string): Promise<RunOutcome>;
};

const SUBJECT_CHUNK = 500;
const chunked = <T>(items: T[], size = SUBJECT_CHUNK) => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, index * size + size));

/** The contacts a set reaches, as the person would see them (list messaging's own resolver), with what was left out. */
async function audienceOf(ctx: PlatformAuthContext, subjects: Subject[]) {
  const { resolveListSubjects } = await import("../comms/list-messaging.js");
  const contacts: Array<{ project_id: string; contact_id: string }> = []; const reasons: Record<string, number> = {};
  const seen = new Set<string>();
  for (const part of chunked(subjects)) {
    const reached = await resolveListSubjects(ctx, { subjects: part });
    for (const ref of reached.contacts) { const key = `${ref.project_id}:${ref.contact_id}`; if (!seen.has(key)) { seen.add(key); contacts.push(ref); } }
    for (const [reason, count] of Object.entries(reached.unresolved)) if (count) reasons[reason] = (reasons[reason] || 0) + Number(count);
  }
  return { contacts, reasons };
}
const sum = (reasons: Record<string, number>) => Object.values(reasons).reduce((total, count) => total + Number(count || 0), 0);

const textInput = z.object({ sender_identity_id: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,180}$/), template: z.string().trim().min(1).max(1600) }).strict();
const emailInput = z.object({ subject: z.string().trim().min(1).max(300), body: z.string().trim().min(1).max(20_000), footer: z.string().trim().max(600).default("") }).strict();
const todoInput = z.object({ title: z.string().trim().min(1).max(160), who: z.string().trim().max(200).regex(/^(|user:.+|role:.+)$/).default(""), due_days: z.number().int().min(0).max(365).optional() }).strict();
const PLACEHOLDERS = /\{\{\s*(?!(?:name|first_name|last_name|company_name)\s*\}\})[^}]*\}\}/;

/** The line a text goes from, checked as the person: registered, active and one they may use. */
async function textLine(ctx: PlatformAuthContext, senderId: string) {
  const { listSenderIdentities } = await import("../messaging/communications_storage.js");
  const { canUseLine } = await import("../comms/phone/service.js");
  const line = (await listSenderIdentities(ctx.orgId, "", "sms")).find(row => row.id === senderId && row.status === "active");
  if (!line || !await canUseLine(ctx, text(line.address))) throw forbidden("crm_schedule_sender_denied", "Choose a registered text line you can send from.");
  return line;
}

export const UNATTENDED: Record<string, Runner> = {
  /** A text broadcast (docs/architecture/phone-marketing.md): consent, sending hours, pacing and STOP are the engine's. */
  text: {
    audiences: ["rows"],
    input: textInput as unknown as z.ZodType<JsonObject>,
    async check(ctx, input) {
      const { assertBroadcast } = await import("../comms/phone/broadcast.js");
      if (!await can(ctx, "apps.comms").catch(() => false) || !await can(ctx, "comms.sms").catch(() => false)) throw forbidden("crm_schedule_feature_disabled", "Texting is switched off for this organization.");
      assertBroadcast(ctx);
      if (PLACEHOLDERS.test(text(input.template))) throw badRequest("crm_schedule_placeholder", "Use name, first_name, last_name or company_name placeholders.");
      await textLine(ctx, text(input.sender_identity_id));
    },
    async run(ctx, subjects, input, runKey, label) {
      const broadcast = await import("../comms/phone/broadcast.js");
      const { messagePolicy } = await import("../comms/phone/messaging.js");
      const line = await textLine(ctx, text(input.sender_identity_id));
      const { contacts, reasons } = await audienceOf(ctx, subjects);
      if (!contacts.length) return { done: 0, failed: 0, skipped: sum(reasons), reasons, ref: "", reason: "Nobody in the view could be reached." };
      // The company's own sending hours for the line, as a clicked text uses them (list-messaging-api text-setup).
      const schedule = (await messagePolicy(ctx.orgId, text(line.address))).schedule;
      let saved = await broadcast.saveBroadcast(ctx, runKey, { label, sender_identity_id: text(input.sender_identity_id), template: text(input.template), schedule, timezone_mode: "contact", unknown_timezone: "fallback", scheduled_for: "", revision: 0 });
      let revision = Number(saved.revision), added = 0;
      for (const part of chunked(contacts)) {
        const result = await broadcast.addAudience(ctx, runKey, { contacts: part, revision });
        revision = Number(result.revision); added += result.added;
        if (result.invalid) reasons.no_phone = (reasons.no_phone || 0) + result.invalid;
        if (result.duplicates) reasons.duplicate = (reasons.duplicate || 0) + result.duplicates;
      }
      if (!added) {
        await broadcast.commandBroadcast(ctx, runKey, { action: "cancel", revision, confirmed: true }).catch(() => undefined);
        return { done: 0, failed: 0, skipped: sum(reasons), reasons, ref: runKey, reason: "Nobody in the view has a phone number that can be texted." };
      }
      saved = await broadcast.commandBroadcast(ctx, runKey, { action: "start", revision, confirmed: true });
      return { done: added, failed: 0, skipped: sum(reasons), reasons, ref: runKey };
    }
  },
  /** An email run (list-messaging.ts): one email each, marketing opt-outs, the delivery service's limits. */
  email: {
    audiences: ["rows"],
    input: emailInput as unknown as z.ZodType<JsonObject>,
    async check(ctx, input) {
      const { assertListEmail } = await import("../comms/list-messaging.js");
      if (!await can(ctx, "apps.comms").catch(() => false) || !await can(ctx, "comms.email").catch(() => false)) throw forbidden("crm_schedule_feature_disabled", "Email is switched off for this organization.");
      assertListEmail(ctx);
      if (PLACEHOLDERS.test(`${text(input.subject)} ${text(input.body)}`)) throw badRequest("crm_schedule_placeholder", "Use name, first_name, last_name or company_name placeholders.");
    },
    async run(ctx, subjects, input, runKey, label) {
      const lists = await import("../comms/list-messaging.js");
      const { contacts, reasons } = await audienceOf(ctx, subjects);
      if (!contacts.length) return { done: 0, failed: 0, skipped: sum(reasons), reasons, ref: "", reason: "Nobody in the view could be reached." };
      const footer = text(input.footer) || "To stop getting marketing email from us, use this link:";
      let run = await lists.saveEmailRun(ctx, runKey, { label, subject: text(input.subject), body: text(input.body), footer, scheduled_for: "", revision: 0 });
      let revision = Number(run.revision), added = 0;
      for (const part of chunked(contacts)) {
        const result = await lists.addEmailAudience(ctx, runKey, { contacts: part, revision });
        revision = Number(result.revision); added += result.added;
        for (const [reason, count] of [["no_email", result.no_email], ["unavailable", result.unavailable], ["duplicate", result.duplicates]] as const) if (count) reasons[reason] = (reasons[reason] || 0) + count;
      }
      if (!added) {
        await lists.commandEmailRun(ctx, runKey, { action: "cancel", revision, confirmed: true }).catch(() => undefined);
        return { done: 0, failed: 0, skipped: sum(reasons), reasons, ref: runKey, reason: "Nobody in the view has an email address." };
      }
      run = await lists.commandEmailRun(ctx, runKey, { action: "start", revision, confirmed: true });
      return { done: added, failed: 0, skipped: sum(reasons), reasons, ref: runKey };
    }
  },
  /** One to-do about each row (work/todos.ts createTodo, as the handler in handlers-core.js does it), or one to-do with no audience. */
  todo: {
    audiences: ["rows", "none"],
    input: todoInput as unknown as z.ZodType<JsonObject>,
    async check(ctx) { if (!hasPermission(ctx, "manage_projects")) throw forbidden("crm_schedule_todo_denied", "You need permission to manage projects to add to-dos."); },
    async run(ctx, subjects, input, runKey) {
      const { createTodo } = await import("../work/todos.js");
      const [kind, who] = text(input.who).split(/:(.*)/);
      const due = Number.isFinite(Number(input.due_days)) && input.due_days !== undefined ? new Date(Date.now() + Number(input.due_days) * 86_400_000).toISOString() : "";
      let done = 0, failed = 0; const reasons: Record<string, number> = {};
      // No audience: one to-do, about nobody in particular.
      if (!subjects.length) {
        await createTodo(ctx.orgId, { id: `${runKey}_once`.slice(0, 160), title: text(input.title), assigned_user_ids: kind === "user" ? [who] : [], assigned_role_ids: kind === "role" ? [who] : [], ...(due ? { due_at: due } : {}) }, ctx);
        return { done: 1, failed: 0, skipped: 0, reasons, ref: runKey };
      }
      for (const subject of subjects) {
        const key = text(subject.type === "project" ? subject.project_id : subject.contact_id).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60);
        try {
          await createTodo(ctx.orgId, {
            // One id per row and run, so a run picked up again never adds a second to-do.
            id: `${runKey}_${key}`.slice(0, 160), title: text(input.title),
            ...(subject.type === "project" ? { project_id: subject.project_id } : {}),
            ...(text(subject.contact_id) ? { contact_id: text(subject.contact_id) } : {}),
            assigned_user_ids: kind === "user" ? [who] : [], assigned_role_ids: kind === "role" ? [who] : [],
            ...(due ? { due_at: due } : {})
          }, ctx);
          done++;
        } catch (error) {
          if (error instanceof PlatformError && [400, 403, 404].includes(error.statusCode)) { reasons.unavailable = (reasons.unavailable || 0) + 1; continue; }
          failed++;
        }
      }
      return { done, failed, skipped: sum(reasons), reasons, ref: runKey };
    }
  }
};
export const SCHEDULABLE_ACTIONS = Object.freeze(Object.keys(UNATTENDED));
/** Who each schedulable action can reach, for the Schedule widget's audience choice. */
export const ACTION_AUDIENCES = Object.freeze(Object.fromEntries(Object.entries(UNATTENDED).map(([key, runner]) => [key, runner.audiences])));
/**
 * Actions that have a place in the Schedule widget but cannot run yet. Publishing a post to Facebook or Instagram
 * needs a page connection and Meta's permission; when it lands it is a runner here with `audiences: ["none"]`.
 */
export const PLANNED_ACTIONS = Object.freeze([{ id: "post", audiences: ["none"], label: "Publish a post", needs: "A Facebook or Instagram page connection" }]);

// ---- Who may ------------------------------------------------------------------------------------------------------

const isShared = (view: CrmView) => view.visibility !== "private";

/** The action as this person's catalog has it, and its unattended path; a 400 or 403 when it cannot be scheduled. */
async function schedulable(ctx: PlatformAuthContext, actionId: string) {
  const runner = UNATTENDED[actionId];
  if (!runner) throw badRequest("crm_schedule_action_unattended", "This action cannot run on its own, so it cannot be scheduled.");
  const { listActionCatalog } = await import("../platform/list-actions/service.js");
  const action = (await listActionCatalog(ctx)).actions.find(entry => entry.id === actionId);
  if (!action) throw forbidden("crm_schedule_action_unavailable", "This action is not available to you.");
  if (action.unavailable) throw forbidden("crm_schedule_action_unavailable", "You do not have permission to run this action.");
  return runner;
}

/** Saving one needs what running the action by hand needs, and for a shared view, managing company settings. */
async function assertMaySchedule(ctx: PlatformAuthContext, view: CrmView, actionId: string, input: JsonObject, audience: ScheduleAudience = ROWS) {
  if (!hasPermission(ctx, collectionPermission(view.collection))) throw forbidden("crm_collection_denied", "You cannot see that collection.");
  if (isShared(view) && !hasPermission(ctx, "manage_company_settings")) throw forbidden("crm_schedule_shared_denied", "Only someone who manages company settings can schedule an action on a shared view.");
  const runner = await schedulable(ctx, actionId);
  await audienceView(ctx, view, audience, runner);
  const parsed = runner.input.safeParse(input);
  if (!parsed.success) throw badRequest("crm_schedule_input_invalid", parsed.error.issues[0]?.message || "Check what this action needs.", { issues: parsed.error.issues });
  await runner.check(ctx, parsed.data);
  return parsed.data;
}

/**
 * The view whose rows an action reaches, checked as this person: the view itself, another view they can see (and
 * whose rows they may see), or null for no one. A 400 when the action cannot reach that audience.
 */
async function audienceView(ctx: PlatformAuthContext, view: CrmView, audience: ScheduleAudience, runner?: Runner): Promise<CrmView | null> {
  if (audience.kind === "none") {
    if (runner && !runner.audiences.includes("none")) throw badRequest("crm_schedule_audience_needed", "This action goes to people: choose a view for it to reach.");
    return null;
  }
  if (runner && !runner.audiences.includes("rows")) throw badRequest("crm_schedule_audience_none_only", "This action reaches no one in particular: choose No one.");
  if (audience.kind === "rows" || audience.view_id === view.id) {
    if (ROWLESS_COLLECTIONS.includes(view.collection)) throw badRequest("crm_schedule_audience_needed", "This view lists no one: choose a view of people for it to reach, or No one.");
    return view;
  }
  const target = await readView(ctx, audience.view_id).catch(() => null);
  if (!target) throw badRequest("crm_schedule_audience_unknown", "That view no longer exists, or you cannot see it.");
  if (!hasPermission(ctx, collectionPermission(target.collection))) throw forbidden("crm_collection_denied", "You cannot see that collection.");
  if (ROWLESS_COLLECTIONS.includes(target.collection)) throw badRequest("crm_schedule_audience_needed", "That view lists no one: choose a view of people.");
  return target;
}

/** What an action does to its audience, in words (the inventory's description when none is written). */
async function describeAction(actionId: string, input: JsonObject, audience: CrmView | null) {
  const { scheduledThen } = await import("../automations/inventory.js");
  if (!audience) return actionId === "todo" ? `Add a to-do${text(input.title) ? `: ${text(input.title)}` : ""}` : `Run “${actionId}” once`;
  return scheduledThen(actionId, input, audience.name);
}
/** Changing or removing one: whoever it runs as, or someone who manages company settings. */
function assertMayChange(ctx: PlatformAuthContext, item: ScheduledAction) {
  if (item.created_by !== ctx.userId && !hasPermission(ctx, "manage_company_settings")) throw forbidden("crm_schedule_change_denied", "Only the person who scheduled this, or someone who manages company settings, can change it.");
}

// ---- Store --------------------------------------------------------------------------------------------------------

async function readRow(orgId: string, scheduleId: string) {
  const row = await crmViewStore().prepare("SELECT * FROM crm_scheduled_actions WHERE organization_id=? AND id=?").get(orgId, text(scheduleId));
  return row ? fromRow(row) : null;
}

export async function listScheduledActions(ctx: PlatformAuthContext, viewId: string) {
  const view = await readView(ctx, viewId);
  if (!hasPermission(ctx, collectionPermission(view.collection))) throw forbidden("crm_collection_denied", "You cannot see that collection.");
  const rows = await crmViewStore().prepare("SELECT * FROM crm_scheduled_actions WHERE organization_id=? AND view_id=? ORDER BY next_run_at='' , next_run_at, created_at").all(ctx.orgId, view.id);
  return rows.map(fromRow);
}

/** Every scheduled action on a view this person can see, due between `from` and `to` (ISO; either may be empty). */
export async function listOrganizationScheduledActions(ctx: PlatformAuthContext, range: { from?: string; to?: string } = {}) {
  const rows = (await crmViewStore().prepare("SELECT * FROM crm_scheduled_actions WHERE organization_id=? ORDER BY next_run_at").all(ctx.orgId)).map(fromRow);
  const from = text(range.from), to = text(range.to), views = new Map<string, string | null>();
  const out: Array<ScheduledAction & { view_name: string }> = [];
  for (const item of rows) {
    if (from && (!item.next_run_at || item.next_run_at < from)) continue;
    if (to && item.next_run_at > to) continue;
    if (!views.has(item.view_id)) {
      // A view this person cannot see (or whose rows they may not see) hides its schedules.
      const view = await readView(ctx, item.view_id).catch(() => null);
      views.set(item.view_id, view && hasPermission(ctx, collectionPermission(view.collection)) ? view.name : null);
    }
    const name = views.get(item.view_id);
    if (name !== null && name !== undefined) out.push({ ...item, view_name: name });
  }
  return out;
}

export async function createScheduledAction(ctx: PlatformAuthContext, viewId: string, value: unknown) {
  const body = bodyOf(createSchema, value);
  const view = await readView(ctx, viewId);
  // An outreach view lists no one, so what it schedules reaches no one unless it names a view.
  const audience: ScheduleAudience = body.audience ?? (ROWLESS_COLLECTIONS.includes(view.collection) ? { kind: "none" } : ROWS);
  const input = await assertMaySchedule(ctx, view, body.action_id, body.input, audience);
  const timeZone = safeTimezone(body.time_zone, "") || await resolveOrganizationTimezone(ctx.orgId, ctx.branchId || "default");
  const next = firstRunAt(body.when, timeZone);
  const db = crmViewStore();
  const count = object(await db.prepare("SELECT COUNT(*) AS total FROM crm_scheduled_actions WHERE organization_id=? AND view_id=?").get(ctx.orgId, view.id));
  if (Number(count.total) >= MAX_PER_VIEW) throw badRequest("crm_schedule_limit", `A view can have at most ${MAX_PER_VIEW} scheduled actions.`);
  const scheduleId = id("sched"), at = nowIso();
  // Every automation gets a plain-English description (docs/architecture/automations-app.md); one is written when none is sent.
  const { scheduleWhenWords } = await import("../automations/inventory.js");
  const description = body.description || `${await describeAction(body.action_id, input, await audienceView(ctx, view, audience))}. ${scheduleWhenWords(body.when as unknown as JsonObject, timeZone)}.`;
  await db.prepare(`INSERT INTO crm_scheduled_actions (organization_id,id,view_id,action_id,input_json,label,when_json,time_zone,enabled,created_by,revision,last_run_json,next_run_at,lease_until,title,description,created_at,updated_at,audience_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,1,'',?,'',?,?,?,?,?)`).run(ctx.orgId, scheduleId, view.id, body.action_id, JSON.stringify(input), body.label, JSON.stringify(body.when), timeZone,
    body.enabled ? 1 : 0, ctx.userId, next, body.title || body.label, description, at, at, audience.kind === "rows" ? "" : JSON.stringify(audience));
  return (await readRow(ctx.orgId, scheduleId))!;
}

async function readForView(ctx: PlatformAuthContext, viewId: string, scheduleId: string) {
  const view = await readView(ctx, viewId);
  const item = await readRow(ctx.orgId, scheduleId);
  if (!item || item.view_id !== view.id) throw notFound("crm_schedule_not_found", "That scheduled action no longer exists.");
  return { view, item };
}

export async function updateScheduledAction(ctx: PlatformAuthContext, viewId: string, scheduleId: string, value: unknown) {
  const patch = bodyOf(patchSchema, value);
  const { view, item } = await readForView(ctx, viewId, scheduleId);
  assertMayChange(ctx, item);
  if (patch.expected_revision !== item.revision) throw conflict("crm_schedule_changed", "This scheduled action changed since it was read. Reload it.", { revision: item.revision });
  const changesWhat = patch.input !== undefined || patch.when !== undefined || patch.time_zone !== undefined || patch.audience !== undefined || (patch.enabled === true && !item.enabled);
  const audience = patch.audience ?? item.audience;
  // Whoever changes what it does or who it reaches, or switches it back on, is who it runs as from then on, with their access checked now.
  const input = changesWhat ? await assertMaySchedule(ctx, view, item.action_id, patch.input ?? item.input, audience) : item.input;
  const when = patch.when ?? item.when;
  const timeZone = patch.time_zone !== undefined ? (safeTimezone(patch.time_zone, "") || item.time_zone) : item.time_zone;
  const enabled = patch.enabled ?? item.enabled;
  const next = patch.when !== undefined || patch.time_zone !== undefined ? firstRunAt(when, timeZone) : item.next_run_at;
  const result = await crmViewStore().prepare(`UPDATE crm_scheduled_actions SET input_json=?, label=?, when_json=?, time_zone=?, enabled=?, created_by=?, next_run_at=?, title=?, description=?, audience_json=?, revision=revision+1, updated_at=?
    WHERE organization_id=? AND id=? AND revision=?`).run(JSON.stringify(input), patch.label ?? item.label, JSON.stringify(when), timeZone, enabled ? 1 : 0,
    changesWhat ? ctx.userId : item.created_by, next, patch.title ?? item.title, patch.description ?? item.description, audience.kind === "rows" ? "" : JSON.stringify(audience), nowIso(), ctx.orgId, item.id, item.revision);
  if (!result.changes) throw conflict("crm_schedule_changed", "This scheduled action changed since it was read. Reload it.");
  return (await readRow(ctx.orgId, item.id))!;
}

export async function deleteScheduledAction(ctx: PlatformAuthContext, viewId: string, scheduleId: string, expectedRevision?: number) {
  const { item } = await readForView(ctx, viewId, scheduleId);
  assertMayChange(ctx, item);
  if (expectedRevision !== undefined && expectedRevision !== item.revision) throw conflict("crm_schedule_changed", "This scheduled action changed since it was read. Reload it.", { revision: item.revision });
  await crmViewStore().prepare("DELETE FROM crm_scheduled_actions WHERE organization_id=? AND id=?").run(ctx.orgId, item.id);
  return { deleted: item.id };
}

/** The automations inventory reads these (automations/inventory.ts, source `scheduled_action`). */
export async function scheduledActionsForInventory(orgId: string) {
  const db = crmViewStore();
  const rows = (await db.prepare("SELECT * FROM crm_scheduled_actions WHERE organization_id=? ORDER BY created_at").all(orgId)).map(fromRow);
  const names = new Map((await db.prepare("SELECT id,name,deleted_at FROM crm_views WHERE organization_id=?").all(orgId)).map(row => [text(row.id), text(row.deleted_at) ? "" : text(row.name)]));
  return rows.map(item => ({ ...item, view_name: names.get(item.view_id) || "" }));
}
/** The inventory's writer for title, description and enabled; the same revision check as PATCH. */
export async function describeScheduledAction(auth: PlatformAuthContext, scheduleId: string, revision: number, patch: { title?: string; description?: string; enabled?: boolean }) {
  const item = await readRow(auth.orgId, scheduleId);
  if (!item) throw notFound("automation_not_found", "This scheduled action is no longer there.");
  return updateScheduledAction(auth, item.view_id, item.id, { ...patch, expected_revision: revision });
}

/**
 * How many rows each scheduled action would reach now, as this person sees them (the Schedule widget's counts): its
 * audience view's rows, each collection built once. `null` for one that reaches no one, or whose audience this person
 * cannot read.
 */
export async function scheduleReach(ctx: PlatformAuthContext, view: CrmView, items: ScheduledAction[]) {
  const { collectionFor } = await import("./api.js");
  const built = new Map<string, ReturnType<typeof collectionFor>>();
  const withMilestones = await can(ctx, "crm.funnel").catch(() => false);
  const reach: Record<string, number | null> = {}, names: Record<string, string> = {};
  for (const item of items) {
    const target = await audienceView(ctx, view, item.audience).catch(() => null);
    if (!target) { reach[item.id] = null; continue; }
    names[item.id] = target.id === view.id ? "" : target.name;
    if (!built.has(target.collection)) built.set(target.collection, collectionFor(ctx, ctx.orgId, target.collection, { withMilestones }));
    try { reach[item.id] = matchingRows(await built.get(target.collection)!, { definition: target.definition }, ctx).rows.length; }
    catch { reach[item.id] = null; }
  }
  return { reach, audience_names: names };
}

// ---- Contact dates in range (the schedule widget's light markers) ---------------------------------------------------

export type ContactDateMarker = { date: string; count: number; rule_id: string; title: string; field: string };

/**
 * Days in the next `days` on which an organization rule on a contact date (a birthday, a date field) fires for rows of
 * this view, as this person sees them: one marker per rule and day with how many rows it reaches. Read only.
 * Reads the view's rows and every contact (docs/optimization-backlog.md, "Schedule widget contact dates").
 */
export async function upcomingContactDates(ctx: PlatformAuthContext, viewId: string, days = 120, now = new Date()): Promise<ContactDateMarker[]> {
  const view = await readView(ctx, viewId);
  if (!hasPermission(ctx, collectionPermission(view.collection))) return [];
  const { readAutomationRules } = await import("../work/rules.js");
  const { rules } = await readAutomationRules(ctx.orgId, "default").catch(() => ({ rules: [] as JsonObject[] }));
  const dated = rules.map(object).filter(rule => rule.enabled !== false && text(object(object(rule.schedule).contact_date).field));
  if (!dated.length) return [];
  const contactIds = new Set((await viewSubjects(ctx, view)).map(subject => text(subject.contact_id)).filter(Boolean));
  if (!contactIds.size) return [];
  const { listAllContacts } = await import("../contacts/records.js");
  const { contactDate } = await import("../contacts/events.js");
  const { dateParts } = await import("../work/scheduler.js");
  const contacts = (await listAllContacts(ctx.orgId)).filter(contact => contactIds.has(text(contact.id)));
  const zone = await resolveOrganizationTimezone(ctx.orgId, ctx.branchId || "default").catch(() => "UTC");
  const dayKey = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  const leap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const markers: ContactDateMarker[] = [];
  for (const rule of dated) {
    const spec = object(object(rule.schedule).contact_date), field = text(spec.field), offset = Number(spec.offset_days || 0);
    const yearly = spec.yearly !== false;
    const parts = contacts.map(contact => { const value = contactDate(contact, field); return value ? dateParts(value) : null; }).filter(Boolean) as Array<[number, number, number]>;
    if (!parts.length) continue;
    const counts = new Map<string, number>();
    for (let index = 0; index <= days; index++) {
      const fires = now.getTime() + index * 86_400_000, firesOn = dayKey(fires);
      // The contact date this day's firing is for (offset -3 fires three days before the date).
      const target = dayKey(Date.parse(`${firesOn}T12:00:00Z`) - offset * 86_400_000);
      const [ty, tm, td] = target.split("-").map(Number) as [number, number, number];
      let count = 0;
      for (const [year, month, day] of parts) {
        if (yearly ? month === tm && (day === td || (month === 2 && day === 29 && td === 28 && !leap(ty))) : year === ty && month === tm && day === td) count++;
      }
      if (count) counts.set(firesOn, (counts.get(firesOn) || 0) + count);
    }
    for (const [date, count] of counts) markers.push({ date, count, rule_id: text(rule.id), title: text(rule.title) || text(rule.name) || (field === "birthday" ? "Birthday" : field), field });
  }
  return markers.sort((a, b) => a.date.localeCompare(b.date));
}

// ---- Running ------------------------------------------------------------------------------------------------------

/** Every row of the view as this person sees it now, as subjects (apps/crm/actions.js subjectOf). */
async function viewSubjects(ctx: PlatformAuthContext, view: CrmView): Promise<Subject[]> {
  const { collectionFor } = await import("./api.js");
  const result = await collectionFor(ctx, ctx.orgId, view.collection, { withMilestones: await can(ctx, "crm.funnel").catch(() => false) });
  const subjects: Subject[] = [];
  for (let offset = 0; offset < MAX_ROWS; offset += 1000) {
    const page = runQuery(result, { definition: view.definition, offset, limit: 1000 }, ctx);
    for (const row of page.rows) {
      if (view.collection === "contacts") { const contactId = text(row.contact_id || row.id); if (contactId) subjects.push({ type: "contact", contact_id: contactId }); continue; }
      if (text(row.project_id)) subjects.push({ type: "project", project_id: text(row.project_id), ...(text(row.contact_id) ? { contact_id: text(row.contact_id) } : {}) });
      else if (text(row.contact_id)) subjects.push({ type: "contact", contact_id: text(row.contact_id) });
    }
    if (offset + 1000 >= page.total) break;
  }
  return subjects;
}

/** Why a run did not happen, as a skipped last run. */
class Skip extends Error {}

/** Runs one claimed schedule as its creator. Never throws: what happened is the last run. */
async function runOne(orgId: string, item: ScheduledAction, dueAt: string, now: Date): Promise<LastRun> {
  const base = { at: now.toISOString(), for: dueAt, done: 0, failed: 0, skipped: 0, reasons: {}, ref: "" };
  try {
    if (now.getTime() - Date.parse(dueAt) > LATE_LIMIT_MS) throw new Skip("It was more than a day late, so it was not run.");
    let ctx: PlatformAuthContext;
    try { ctx = await backgroundAuthContext(orgId, item.created_by); }
    catch { throw new Skip("The person who scheduled it no longer has an account here."); }
    if (!await can(ctx, "crm.views").catch(() => false)) throw new Skip("The CRM is not available to the person who scheduled it.");
    let view: CrmView;
    try { view = await readView(ctx, item.view_id); } catch { throw new Skip("The view no longer exists, or the person who scheduled it can no longer see it."); }
    if (!hasPermission(ctx, collectionPermission(view.collection))) throw new Skip("The person who scheduled it can no longer see these rows.");
    if (isShared(view) && !hasPermission(ctx, "manage_company_settings")) throw new Skip("The person who scheduled it no longer manages company settings, which a shared view needs.");
    let runner: Runner, input: JsonObject;
    try {
      runner = await schedulable(ctx, item.action_id);
      input = runner.input.parse(item.input);
      await runner.check(ctx, input);
    } catch (error) {
      if (error instanceof PlatformError || error instanceof z.ZodError) throw new Skip(error instanceof PlatformError && error.message ? `The action can no longer run: ${error.message}` : "The action can no longer run as it was saved.");
      throw error;
    }
    // Who it reaches, read now as its creator sees it: this view, another view, or no one.
    let target: CrmView | null;
    try { target = await audienceView(ctx, view, item.audience, runner); }
    catch (error) { if (error instanceof PlatformError) throw new Skip(`It could not reach its audience: ${error.message}`); throw error; }
    const subjects = target ? await viewSubjects(ctx, target) : [];
    if (target && !subjects.length) return { ...base, status: "skipped", reason: "The view had no rows." };
    const runKey = `crm-sched-${item.id}-${Date.parse(dueAt).toString(36)}`.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 120);
    const outcome = await runner.run(ctx, subjects, input, runKey, item.label);
    return { ...base, ...outcome, status: outcome.done ? (outcome.failed ? "failed" : "done") : outcome.failed ? "failed" : "skipped", reason: outcome.reason || "" };
  } catch (error) {
    if (error instanceof Skip) return { ...base, status: "skipped", reason: error.message };
    console.error("crm scheduled action failed", { organization_id: orgId, id: item.id, error: error instanceof Error ? error.message : String(error) });
    return { ...base, status: "failed", reason: error instanceof PlatformError && error.message ? error.message : "It could not run. Try again or change it." };
  }
}

/**
 * Runs every enabled schedule whose time has come, each once: a worker claims it by its revision and due time
 * before running, then records the run and moves `next_run_at` on (a yearly one to next year, a one-off to none).
 * Called from the work scheduler's minute sweep (work/scheduler.ts) on the platform worker.
 */
export async function runDueScheduledActions(now = new Date()) {
  const db = crmViewStore();
  const at = now.toISOString();
  const due = (await db.prepare("SELECT * FROM crm_scheduled_actions WHERE enabled=1 AND next_run_at<>'' AND next_run_at<=? AND (lease_until='' OR lease_until<?) ORDER BY next_run_at LIMIT 50").all(at, at));
  let ran = 0;
  for (const row of due) {
    const orgId = text(row.organization_id), item = fromRow(row), dueAt = item.next_run_at;
    const claim = await db.prepare("UPDATE crm_scheduled_actions SET lease_until=? WHERE organization_id=? AND id=? AND revision=? AND next_run_at=? AND enabled=1 AND (lease_until='' OR lease_until<?)")
      .run(new Date(now.getTime() + LEASE_MS).toISOString(), orgId, item.id, item.revision, dueAt, at);
    if (!claim.changes) continue;
    const lastRun = await runOne(orgId, item, dueAt, now);
    const next = nextRunAt(item.when, item.time_zone, new Date(Math.max(now.getTime(), Date.parse(dueAt))));
    await db.prepare("UPDATE crm_scheduled_actions SET last_run_json=?, next_run_at=?, lease_until='', revision=revision+1, updated_at=? WHERE organization_id=? AND id=?")
      .run(JSON.stringify(lastRun), next, nowIso(), orgId, item.id);
    ran++;
  }
  return ran;
}

let sweeping = false;
/** One sweep at a time in this process; the claim keeps two processes off one schedule. */
export async function sweepScheduledActions() {
  if (sweeping) return 0;
  sweeping = true;
  try { return await runDueScheduledActions(); } finally { sweeping = false; }
}
