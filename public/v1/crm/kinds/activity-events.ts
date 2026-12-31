import { hasPermission, type PlatformAuthContext } from "../../platform/auth.js";
import type { JsonObject } from "../../platform/storage.js";
import { listWorkEventDefinitions, workEventDefinition } from "../../work/events.js";

// Which events are a line of Activity, and how they fold (docs/architecture/feed-views.md, "Activity"). What a line says is
// the browser's table (libraries/view-kinds/activity.js); a type without a sentence there fails tests/view-kinds.test.ts.

const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const str = (value: unknown) => String(value ?? "").trim();
const HOUR = 3_600_000;

/** The one-tap filters, by the event catalog's own groups. */
export const ACTIVITY_CATEGORIES: Record<string, { label: string; groups: string[] }> = {
  leads: { label: "Leads", groups: ["leads"] },
  customers: { label: "Customers", groups: ["messages", "portal", "feedback"] },
  money: { label: "Money", groups: ["payments", "expenses", "payroll"] },
  documents: { label: "Documents", groups: ["documents", "signatures"] },
  schedule: { label: "Schedule", groups: ["scheduling", "field_work"] },
  work: { label: "Work", groups: ["scopes", "tasks", "checklists", "materials", "measurements", "projects", "files", "notes"] }
};

/** Types that are never a line, and why: something else on the page already says it, or nobody did anything. */
export const ACTIVITY_LEFT_OUT: Record<string, string> = {
  "work.plan.started": "Every project starts its scopes when it is made.",
  "document.signature.accepted": "One signature of several: document.signed follows when all are in.",
  "document.completed": "Follows document.signed.",
  "document.payment.received": "payment.received says it.",
  "proposal.payment.received": "payment.received says it.",
  "lead.form.submitted": "lead.received follows it.",
  "flow.run.completed": "What the flow did is its own line.",
  "payroll.earning.accrued": "Bookkeeping: the pay run is the line.",
  "payroll.earnings.changed": "Bookkeeping: the pay run is the line.",
  "labor.list.delivered": "Follows labor.list.committed.",
  "chat.ai.handoff": "Part of a chat, whose start is the line.", "chat.conversation.linked": "Part of a chat, whose start is the line.", "chat.conversation.closed": "Part of a chat, whose start is the line.",
  "project.note.edited": "Tidying a note, which is its own line.", "project.note.deleted": "Tidying a note, which is its own line.", "project.note.restored": "Tidying a note, which is its own line.",
  "project.note.pinned": "Tidying a note, which is its own line.", "project.note.unpinned": "Tidying a note, which is its own line."
};

/** Types writers record without registering them in the catalog that are worth a line: what each is about, and its name in the filter. */
export const ACTIVITY_UNREGISTERED: Record<string, { category: string; label: string }> = {
  "document.voided": { category: "documents", label: "A document was voided." },
  "invoice.voided": { category: "money", label: "An invoice was voided." },
  "invoice.production_hold_changed": { category: "money", label: "Production was held for an invoice, or let go." },
  "appointment.confirmed": { category: "schedule", label: "The customer confirmed an appointment." },
  "appointment.confirmation.declined": { category: "schedule", label: "The customer cannot make an appointment." }
};
const CATEGORY: Record<string, string> = { "crew.change_order.created": "documents", "project.completion.signed": "work" };

export const categoryOf = (type: string) => {
  const own = CATEGORY[type] || ACTIVITY_UNREGISTERED[type]?.category; if (own) return own;
  const group = workEventDefinition(type).notification.group;
  return Object.keys(ACTIVITY_CATEGORIES).find(id => ACTIVITY_CATEGORIES[id]!.groups.includes(group)) || "other";
};
let shown: { type: string; label: string; category: string }[] = [], counted = -1;
/** Every type that can be a line, with the words the filter shows for it. */
export function activityTypes() {
  const catalog = listWorkEventDefinitions();
  if (counted !== catalog.length) {
    counted = catalog.length;
    const names = new Map(Object.entries(ACTIVITY_UNREGISTERED).map(([type, { label }]) => [type, label]));
    for (const event of catalog) if (event.visibility === "activity" && !ACTIVITY_LEFT_OUT[event.name]) names.set(event.name, str(event.description).split(/(?<=\.)\s|\s[(—]/)[0]!);
    shown = [...names].map(([type, label]) => ({ type, label, category: categoryOf(type) }));
  }
  return shown;
}

/** Amounts are shown with the permission that shows money anywhere else. */
export const seesAmounts = (ctx: PlatformAuthContext) => hasPermission(ctx, "view_financials");
/** Whether this person may see lines of a type at all: a line about money needs the permission of the money itself. */
export function seesType(ctx: PlatformAuthContext, type: string) {
  if (type.startsWith("payroll.")) return seesAmounts(ctx) && hasPermission(ctx, "manage_payroll|manage_company_settings");
  return categoryOf(type) !== "money" || seesAmounts(ctx);
}

const personOf = (event: JsonObject) => str(event.actor_user_id) || str(obj(event.context).actor_user_id);
/** An event that says nothing the page does not already say, by what it carries. */
export function saysNothing(event: JsonObject) {
  const type = str(event.type), payload = obj(event.payload), reason = str(payload.reason), person = personOf(event);
  switch (type) {
    // Steps that finish by themselves: their parts were finished, or the thing they waited for happened (its own line).
    case "work.node.completed": return /^(child_rollup|dependenc|external_event)/.test(reason);
    // A scope of one step ends with that step.
    case "work.plan.completed": return Object.values(obj(payload.status_counts)).reduce<number>((sum, count) => sum + (Number(count) || 0), 0) === 1;
    // Made by a lead arriving, which is the next event; by hand it is a line.
    case "project.created": return payload.new_lead === true || (Array.isArray(payload.contact_ids) && payload.contact_ids.length > 0 && !person);
    // The door says it.
    case "lead.received": return str(payload.source_kind) === "canvassing";
    // Contacts and tags that come with an import or a lead.
    case "contact.created": case "contact.tagged": return !person;
    // The clock, not a person: the appointment's time came or went.
    case "project.event.started": case "project.event.completed": return !person;
    // Part of an appointment that is a line itself.
    case "project.event_scheduled": return !!str(payload.parent_event_id);
    // Billing has its own events for the same paper.
    case "document.created": return str(payload.document_type) === "invoice";
    default: return false;
  }
}

/** Things done over and over, whichever project: one line for all of it when it is this close together. */
const BURSTS: Record<string, { hours: number; people?: boolean }> = {
  "contact.created": { hours: 1 }, "contact.tagged": { hours: 1 }, "contact.merged": { hours: 1 }, "lead.received": { hours: 1 }, "project.created": { hours: 1 }, "project.deleted": { hours: 1 },
  "communication.sent": { hours: 1 }, "communication.auto_replied": { hours: 1 }, "call.completed": { hours: 1 }, "canvassing.knock.recorded": { hours: 6 },
  "feedback.request.sent": { hours: 1 }, "crew.clock.in": { hours: 1, people: true }, "crew.clock.out": { hours: 1, people: true }
};
/** Made for many projects at once by an import or an automation: with nobody to name, one line for all of it. By a person each project is its own. */
const BULK = new Set(["document.created", "material.lines.created", "measurement.report.ordered", "measurement.report.completed", "invoice.created"]);
/** Lines with the same key within its time are one line; by default one thing, by one person, on one project. */
export function foldOf(row: JsonObject): { key: string; within: number } {
  const type = str(row.type), burst = BURSTS[type];
  if (BULK.has(type) && row.by !== "person") return { key: [type, str(row.by), str(row.document_type)].join("|"), within: HOUR };
  // Documents fold with their own: two views of a proposal are one line, a proposal and a contract are two.
  const about = type.startsWith("document.") ? str(row.document_id) : str(row.document_type);
  return burst ? { key: [type, burst.people ? "" : `${str(row.by)}:${str(row.actor_id)}`].join("|"), within: burst.hours * HOUR } : { key: [type, row.by, row.actor_id, row.project_id, about].join("|"), within: 6 * HOUR };
}

const CUSTOMER = new Set([
  "document.signed", "document.viewed", "document.declined", "proposal.viewed", "proposal.choice.selected", "proposal.payment.pay_later", "portal.visited",
  "customer.comment.added", "customer.upload.added", "customer.upload.withdrawn", "feedback.rating.recorded", "feedback.review.link_clicked", "project.completion.signed",
  "punch_list.accepted", "punch_list.submitted", "communication.received", "lead.conversation", "appointment.confirmed", "appointment.confirmation.declined"
]);
/** Who a line is about: a person here, the customer, FirstMate by itself, or nobody it can name (""). */
export function doneBy(event: JsonObject, known: (id: string) => boolean): { by: "person" | "customer" | "auto" | ""; id: string } {
  const type = str(event.type), payload = obj(event.payload), context = obj(event.context), actor = personOf(event);
  if (actor === "customer_portal" || (CUSTOMER.has(type) && !known(actor))) return { by: "customer", id: "" };
  if (type === "communication.auto_replied" || str(context.type) === "automation" || (type === "material.lines.created" && !actor && str(payload.origin) !== "manual")) return { by: "auto", id: "" };
  const id = [actor, payload.closed_by_user_id, payload.reopened_by_user_id, payload.uploaded_by_user_id, ...(/^(crew|canvassing|organization\.user\.joined)/.test(type) ? [payload.user_id] : [])].map(str).find(id => id && known(id));
  if (id) return { by: "person", id };
  // A step nobody ticked off.
  return { by: type === "work.node.completed" && !actor ? "auto" : "", id: actor };
}

/** The payload keys a line may show. Anything else in an event stays on the server: messages, comments, addresses, phones. */
const DETAIL = [
  "amount_cents", "total_cents", "low_cents", "high_cents", "currency", "payment_kind", "title", "name", "tag", "document_title", "document_type", "invoice_number", "file_name", "kind", "rating", "scale",
  "to_stage_title", "contact_name", "source_kind", "form_name", "channel", "worked_seconds", "outcome_label", "address", "line_count", "payee_name", "enabled", "place", "doors_hit"
];
/** Why, for the few where a person wrote it for others to read. */
const REASONS = new Set(["opportunity.lost", "payment.failed", "project.closeout.reopened", "labor.list.reopened", "invoice.voided", "document.voided"]);
export function detailOf(event: JsonObject, amounts: boolean): JsonObject {
  const payload = obj(event.payload), appointment = obj(payload.event), found: JsonObject = {};
  for (const key of [...DETAIL, ...(REASONS.has(str(event.type)) ? ["reason"] : [])]) {
    const value = payload[key];
    if (value === undefined || value === null || value === "" || typeof value === "object" || (key.endsWith("_cents") && !amounts)) continue;
    found[key] = value;
  }
  if (str(appointment.title)) found.title = str(appointment.title);
  if (str(appointment.start_at) || str(payload.start_at)) { found.start_at = str(appointment.start_at) || str(payload.start_at); if (appointment.all_day === true) found.all_day = true; }
  if (str(obj(payload.assignee).name)) found.assignee_name = str(obj(payload.assignee).name);
  return found;
}

/** A document's name without what the line says beside it: "Proposal — 12 Oak St" on 12 Oak St is "Proposal". */
export function shortTitle(title: string, project: { title: string; address: string; customer: string } | undefined) {
  const parts = title.split(/\s+[—–·|-]\s+/); if (!project || parts.length < 2) return title;
  const last = parts.at(-1)!.toLowerCase(), said = [project.title, project.address, project.customer].map(name => name.toLowerCase()).filter(Boolean);
  return said.some(name => name.includes(last) || last.includes(name)) ? title.slice(0, title.length - parts.at(-1)!.length).replace(/\s+[—–·|-]\s+$/, "") : title;
}
