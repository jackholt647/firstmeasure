import { z } from "zod";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { PlatformError, badRequest, forbidden } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { resolveOrganizationTimezone } from "../platform/timezone.js";
import { collectionPermission, readView, runQuery, type CrmView } from "./views.js";

// The unattended paths of list actions (docs/architecture/schedule-events.md, "Action events and layers"): what a
// scheduled action event runs at its time, on the platform worker, as its creator with that person's access as it is
// then. The same engines, caps, opt-outs and sending hours as a run someone clicks; nothing here sends anything itself.
// The events, their schedule and the worker are scheduling/actions.ts.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

/** The rows a run reaches at most; the engines' own limits (50,000 texts, 10,000 emails) still apply. */
const MAX_ROWS = 50_000;

/** A body that does not fit is a 400 that says what is wrong, never a 500. */
export function bodyOf<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown): T {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) { const issue = parsed.error.issues[0]; throw badRequest("schedule_action_invalid", issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Check the scheduled action.", { issues: parsed.error.issues }); }
  return parsed.data;
}

// ---- Unattended paths ---------------------------------------------------------------------------------------------

export type Subject = { type: "project"; project_id: string; contact_id?: string } | { type: "contact"; contact_id: string };
export type RunOutcome = { done: number; failed: number; skipped: number; reasons: Record<string, number>; ref: string; reason?: string };
export type Runner = {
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
import { postSchema, requireReadyPost, handoff, assertPlanner } from "../social/posts.js";
const legacyPost = z.object({ text: z.string().trim().min(1).max(5000), channels: z.array(z.string().trim().min(1).max(40)).max(10).default([]) }).strict();
const PLACEHOLDERS = /\{\{\s*(?!(?:name|first_name|last_name|company_name)\s*\}\})[^}]*\}\}/;

/** The line a text goes from, checked as the person: registered, active and one they may use. */
async function textLine(ctx: PlatformAuthContext, senderId: string) {
  const { listSenderIdentities } = await import("../messaging/communications_storage.js");
  const { canUseLine } = await import("../comms/phone/service.js");
  const line = (await listSenderIdentities(ctx.orgId, "", "sms")).find(row => row.id === senderId && row.status === "active");
  if (!line || !await canUseLine(ctx, text(line.address))) throw forbidden("crm_schedule_sender_denied", "Choose a registered text line you can send from.");
  return line;
}

const postInput = z.union([legacyPost, z.object({post:postSchema}).strict()]);

export const UNATTENDED: Record<string, Runner> = {
  /** A text broadcast (docs/architecture/phone-marketing.md): consent, sending hours, pacing and STOP are the engine's. */
  text: {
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
  /** One to-do about each row (work/todos.ts createTodo, as the handler in handlers-core.js does it). */
  todo: {
    input: todoInput as unknown as z.ZodType<JsonObject>,
    async check(ctx) { if (!hasPermission(ctx, "manage_projects")) throw forbidden("crm_schedule_todo_denied", "You need permission to manage projects to add to-dos."); },
    async run(ctx, subjects, input, runKey) {
      const { createTodo } = await import("../work/todos.js");
      const [kind, who] = text(input.who).split(/:(.*)/);
      const due = Number.isFinite(Number(input.due_days)) && input.due_days !== undefined ? new Date(Date.now() + Number(input.due_days) * 86_400_000).toISOString() : "";
      let done = 0, failed = 0; const reasons: Record<string, number> = {};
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
/**
 * A post (a marketing layer type). At its time, channels with a connection publish through their publisher
 * (social/publishers.ts); the person who planned it gets a to-do with the post's text for the channels left to share
 * by hand and any a network refused.
 */
const POST: Runner = {
  input: postInput as unknown as z.ZodType<JsonObject>,
  async check(ctx,input) { assertPlanner(ctx); if(input.post) await requireReadyPost(ctx,input.post); },
  async run(ctx, _subjects, input, runKey, label) {
    const { createTodo } = await import("../work/todos.js");
    const where = (Array.isArray(input.channels) ? input.channels : []).map(text).filter(Boolean).join(", ");
    if (input.post) {
      const { sharePost } = await import("../social/posts.js");
      const { post, outcomes } = await sharePost(ctx, input.post, runKey);
      const failures = outcomes.flatMap(o => o.delivery === "failed" ? [{ channel: o.channel, error: o.error }] : []);
      const left = outcomes.filter(o => o.delivery !== "published").map(o => o.channel);
      if (left.length) await createTodo(ctx.orgId, { id: `${runKey}_post`.slice(0, 160), title: `Post: ${label}`.slice(0, 160), body: handoff({ ...post, channels: post.channels.filter(c => left.includes(c)) }, ctx.orgId, failures), assigned_user_ids: [ctx.userId] }, ctx);
      return { done: outcomes.length - failures.length, failed: failures.length, skipped: 0, reasons: {}, ref: runKey };
    }
    await createTodo(ctx.orgId, { id: `${runKey}_post`.slice(0, 160), title: `Post: ${label}`.slice(0, 160), body: `${text(input.text)}${where ? `\n\nWhere: ${where}` : ""}`, assigned_user_ids: [ctx.userId] }, ctx);
    return { done: 1, failed: 0, skipped: 0, reasons: {}, ref: runKey };
  }
};

export const SCHEDULABLE_ACTIONS = Object.freeze(Object.keys(UNATTENDED));

// ---- Who may ------------------------------------------------------------------------------------------------------

export const isShared = (view: CrmView) => view.visibility !== "private";

/** The action as this person's catalog has it, and its unattended path; a 400 or 403 when it cannot be scheduled. */
export async function schedulable(ctx: PlatformAuthContext, actionId: string) {
  if (actionId === "post") return POST;
  const runner = UNATTENDED[actionId];
  if (!runner) throw badRequest("crm_schedule_action_unattended", "This action cannot run on its own, so it cannot be scheduled.");
  const { listActionCatalog } = await import("../platform/list-actions/service.js");
  const action = (await listActionCatalog(ctx)).actions.find(entry => entry.id === actionId);
  if (!action) throw forbidden("crm_schedule_action_unavailable", "This action is not available to you.");
  if (action.unavailable) throw forbidden("crm_schedule_action_unavailable", "You do not have permission to run this action.");
  return runner;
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
export async function viewSubjects(ctx: PlatformAuthContext, view: CrmView): Promise<Subject[]> {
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
