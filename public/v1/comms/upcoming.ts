import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { readDocument, type JsonObject } from "../platform/storage.js";
import { rowAccess } from "../crm/records.js";
import { listScheduledMessageRecords } from "../messaging/communications_storage.js";
import { listNodeRecords, readPlanRecord } from "../work/storage.js";
import { contactForEvent } from "../work/engine.js";
import { resolveAutomationInput } from "../work/automations/builtins.js";
import { createWorkDataResolver } from "../work/context.js";
import type { WorkAutomationContext } from "../work/registry.js";
import { resources } from "./calls/storage.js";

/**
 * Messages waiting to go out (docs/architecture/crm.md, "Upcoming messages"): the Inbox's Upcoming. Nothing here is stored;
 * each is read from what will send it: a wait in an automation (work/sequences.ts), a scheduled action
 * (scheduling/actions.ts) or a message somebody timed. A read only.
 */

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const plain = (value: unknown, max = 280) => { const s = text(value).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };

const CHANNELS: Record<string, "sms" | "email"> = { "communications.sendSms.v1": "sms", "communications.sendEmail.v1": "email" };
const PLANNED: Record<string, "sms" | "email"> = { text: "sms", email: "email" };
const customerOf = (project: JsonObject) => { const contacts = list(project.contacts).map(object); return text((contacts.find(entry => entry.primary === true) || contacts[0])?.name || object(project.customer).name || project.customer_name); };
/** How far ahead scheduled actions are read. */
const AHEAD_MS = 90 * 86_400_000;

export type UpcomingMessage = {
  id: string; channel: "sms" | "email"; due_at: string; project_id: string; project_title: string; contact_name: string;
  subject: string; text: string;
  /** What sends it: `automation`, `scheduled` (planned on the schedule) or `message` (one somebody timed). */
  source: "automation" | "scheduled" | "message"; source_title: string;
};

export async function upcomingMessages(ctx: PlatformAuthContext, options: { limit?: number } = {}): Promise<{ messages: UpcomingMessage[]; total: number }> {
  const orgId = ctx.orgId, now = Date.now(), limit = Math.max(1, Math.min(300, options.limit || 200));
  const access = rowAccess(ctx);
  // Without a project, the branch rule the Inbox itself has.
  const all = hasPermission(ctx, "manage_communications|manage_company_settings"), branchOk = (row: JsonObject) => all || (text(row.branch_id) || "default") === (ctx.branchId || "default");
  const projects = new Map<string, Promise<JsonObject | null>>();
  const projectOf = (id: string) => {
    if (!projects.has(id)) projects.set(id, readDocument(orgId, "projects", id).then(doc => ({ id: doc.id, ...object(doc.data) })).then(project => access.project(project) ? project : null, () => null));
    return projects.get(id)!;
  };
  const titleOf = (project: JsonObject) => text(project.title || project.name || project.customer_name || project.address);
  const messages: UpcomingMessage[] = [];

  // Waits in automations: each timer that has not come due, with the messages its step sends.
  const waiting: Array<{ at: number; node: JsonObject; binding: JsonObject }> = [];
  for (const node of await listNodeRecords(orgId, { open_only: true, metadata_contains: '"timers"' })) {
    const bindings = list(object(node.automation_bindings).onTimer).map(object).filter(binding => CHANNELS[text(binding.automation)] && binding.enabled !== false);
    if (!bindings.length) continue;
    for (const timer of list(object(node.metadata).timers).map(object)) {
      const anchorAt = Date.parse(text(({ created: node.created_at, started: node.started_at, due: node.due_at } as JsonObject)[text(timer.anchor)] ?? node.ready_at));
      const at = anchorAt + Math.max(0, Number(timer.offset_minutes) || 0) * 60_000;
      if (!Number.isFinite(at) || at <= now) continue;
      const named = JSON.stringify(text(timer.id));
      for (const binding of bindings) if (JSON.stringify(binding.conditions ?? {}).includes(named)) waiting.push({ at, node, binding });
    }
  }
  waiting.sort((a, b) => a.at - b.at);
  const plans = new Map<string, Promise<JsonObject>>();
  const planOf = (id: string) => { if (!plans.has(id)) plans.set(id, readPlanRecord(orgId, id).then(plan => object(plan))); return plans.get(id)!; };
  let seen = 0;
  for (const { at, node, binding } of waiting) {
    const projectId = text(node.project_id), plan = await planOf(text(node.plan_id));
    if (["completed", "canceled"].includes(text(plan.status))) continue;
    const project = projectId ? await projectOf(projectId) : null;
    if (projectId ? !project : !branchOk(node)) continue;
    seen++;
    if (messages.length >= limit) continue;
    const branchId = text(node.branch_id) || "default", event = { organization_id: orgId, branch_id: branchId, project_id: projectId, payload: {} };
    const contact = await contactForEvent(event, project || {});
    // The words as they stand today; they are written again, from the project as it is then, when the message goes.
    const input = object(await resolveAutomationInput(binding.input || {}, {
      event, plan, node, project: project || {}, contact, scope: object(object(plan.context).scope_piece || object(plan.context).scope), proposal: object(object(plan.context).proposal), now: new Date().toISOString(), idempotencyKey: "",
      data: createWorkDataResolver({ organization_id: orgId, branch_id: branchId, project_id: projectId, event, plan, node })
    } as unknown as WorkAutomationContext).catch(() => ({})));
    messages.push({
      id: `automation:${text(node.id)}:${text(binding.id)}`, channel: CHANNELS[text(binding.automation)]!, due_at: new Date(at).toISOString(),
      project_id: projectId, project_title: titleOf(project || {}), contact_name: text(contact.name) || customerOf(project || {}), subject: plain(input.subject, 160), text: plain(input.text || input.html),
      source: "automation", source_title: text(node.title)
    });
  }

  // Texts and emails planned on the schedule. One about a view goes to whoever is in it then, so it names the view.
  const { listActionEvents } = await import("../scheduling/actions.js");
  for (const item of await listActionEvents(ctx, { from: now, until: now + AHEAD_MS })) {
    const channel = PLANNED[text(item.action?.action_id)];
    if (!channel || !item.action || item.paused || item.run || Date.parse(item.start_at) <= now) continue;
    seen++;
    const project = item.project_id ? await projectOf(item.project_id) : null, input = object(item.action.input);
    messages.push({
      id: `scheduled:${item.event_id}`, channel, due_at: item.start_at, project_id: item.project_id, project_title: item.project_title,
      contact_name: project ? customerOf(project) : item.action.audience_name, subject: plain(input.subject, 160), text: plain(input.text || input.message || input.body || input.html),
      source: "scheduled", source_title: item.title
    });
  }

  // A single message somebody chose a time for.
  for (const message of await listScheduledMessageRecords(orgId, new Date(now).toISOString(), limit)) {
    const channel = text(message.channel), projectId = text(message.project_id);
    if (channel !== "sms" && channel !== "email") continue;
    const project = projectId ? await projectOf(projectId) : null;
    if (projectId ? !project : !branchOk(message)) continue;
    seen++;
    const to = object(list(message.recipients)[0]);
    messages.push({
      id: `message:${text(message.id)}`, channel, due_at: text(message.scheduled_for), project_id: projectId, project_title: titleOf(project || {}),
      contact_name: text(to.name) || customerOf(project || {}) || text(to.address), subject: plain(message.subject, 160), text: plain(message.text_body || message.html_body), source: "message", source_title: ""
    });
  }

  // A blast already started, waiting for its time: whoever started it, and people who manage communications.
  for (const [kind, channel] of [["phone_broadcast", "sms"], ["list_email_run", "email"]] as const) for (const run of await resources(orgId, kind)) {
    if (text(run.status) !== "running" || !(Date.parse(text(run.scheduled_for)) > now) || (!all && text(run.owner_user_id) !== ctx.userId)) continue;
    seen++;
    messages.push({
      id: `blast:${text(run.id)}`, channel, due_at: new Date(Date.parse(text(run.scheduled_for))).toISOString(), project_id: "", project_title: "", contact_name: text(run.name || run.label || run.title),
      subject: plain(run.subject, 160), text: plain(run.template || run.body), source: "scheduled", source_title: text(run.name || run.label || run.title)
    });
  }
  messages.sort((a, b) => a.due_at.localeCompare(b.due_at));
  return { messages: messages.slice(0, limit), total: seen };
}
