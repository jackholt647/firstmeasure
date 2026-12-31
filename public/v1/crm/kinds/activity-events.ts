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
  "note.created": "Nothing records it: a note is project.note.created.",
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
/** Types whose catalog group is not where someone would look for them. */
const CATEGORY: Record<string, string> = {
  "crew.change_order.created": "documents", "project.completion.signed": "work",
  "lead.received": "leads", "lead.conversation": "leads", "opportunity.won": "leads", "opportunity.lost": "leads", "opportunity.reopened": "leads", "crm.disposition.recorded": "leads",
  "customer.upload.added": "customers", "customer.upload.withdrawn": "customers"
};
/** What the What filter calls each type: short, and in the words of the people who use it. The catalog's own description is for whoever writes automations. */
export const ACTIVITY_NAMES: Record<string, string> = {
  "lead.received": "New lead", "lead.conversation": "Lead got in touch", "lead.instant_estimate.generated": "Instant estimate", "opportunity.won": "Sale won", "opportunity.lost": "Sale lost", "opportunity.reopened": "Sale reopened",
  "crm.disposition.recorded": "Result written down", "canvassing.door.promoted": "Door became a lead", "canvassing.knock.recorded": "Door knocked", "canvassing.territory.assigned": "Area handed out", "weather.storm.hit": "Hailstorm",
  "contact.created": "Contact added", "contact.merged": "Contacts merged", "contact.tagged": "Contact tagged",
  "call.completed": "Call made", "communication.sent": "Message sent", "communication.received": "Message received", "communication.auto_replied": "Automatic reply", "chat.conversation.started": "Website chat", "chat.offline.message": "Website message",
  "portal.visited": "Portal opened", "customer.comment.added": "Customer comment", "customer.upload.added": "Customer sent a file", "customer.upload.withdrawn": "Customer took back a file",
  "feedback.request.sent": "Review asked for", "feedback.rating.recorded": "Rating", "feedback.review.link_clicked": "Went to write a review",
  "payment.received": "Payment received", "payment.failed": "Payment failed", "payment.refunded": "Refund", "proposal.payment.pay_later": "Chose to pay later", "invoice.created": "Invoice made", "invoice.sent": "Invoice sent", "invoice.voided": "Invoice voided",
  "invoice.production_hold_changed": "Work held for an invoice", "expense.recorded": "Expense", "receipt.uploaded": "Receipt", "payroll.batch.run": "Payroll run", "payroll.batch.paid": "Payroll paid",
  "document.created": "Document made", "document.ingested": "Document added", "document.sent": "Document sent", "document.viewed": "Document opened", "document.signed": "Document signed", "document.declined": "Document declined", "document.signing.expired": "Signing time ran out", "document.voided": "Document voided",
  "proposal.created": "Proposal made", "proposal.sent": "Proposal sent", "proposal.viewed": "Proposal opened", "proposal.choice.selected": "Option chosen in a proposal", "proposal.archived": "Proposal archived", "crew.change_order.created": "Change order",
  "project.event_scheduled": "Appointment booked", "project.event.started": "Appointment started", "project.event.completed": "Appointment finished", "appointment.confirmed": "Appointment confirmed", "appointment.confirmation.declined": "Customer cannot make it",
  "recurrence.series.created": "Repeating visit set up", "recurrence.series.canceled": "Repeating visit canceled", "recurrence.occurrence.completed": "Repeating visit finished", "recurrence.occurrence.skipped": "Repeating visit skipped", "crew.clock.in": "Clocked in", "crew.clock.out": "Clocked out",
  "work.node.completed": "Step finished", "work.plan.completed": "Scope finished", "work.plan.stage_manually_set": "Stage changed by hand", "crew.checklist.completed": "Checklist finished", "project.created": "Project made", "project.deleted": "Project deleted", "project.contact.attached": "Contact added to a project",
  "project.completion.requested": "Sign-off asked for", "project.completion.signed": "Customer signed off", "punch_list.requested": "Punch list asked for", "punch_list.submitted": "Punch list sent", "punch_list.reopened": "Punch list reopened", "punch_list.work_completed": "Punch list finished", "punch_list.accepted": "Punch list accepted",
  "material.lines.created": "Material list made", "material.order.placed": "Materials ordered", "material.delivery.completed": "Materials delivered", "measurement.report.ordered": "Measurements ordered", "measurement.report.completed": "Measurements ready",
  "media.uploaded": "Photo or video added", "media.shared": "Photo or video shared", "project.note.created": "Note written", "project.note.shared": "Note shared",
  "labor.list.committed": "Work order given out", "labor.list.released": "Work order taken back", "labor.list.finalized": "Work order finished", "labor.list.reopened": "Work order reopened", "project.closeout.completed": "Project closed out", "project.closeout.reopened": "Closeout reopened",
  "organization.created": "Company started", "organization.user.invited": "Person invited", "organization.user.joined": "Person joined", "tagging.mentioned": "Person mentioned"
};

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
    shown = [...names].map(([type, label]) => ({ type, label: ACTIVITY_NAMES[type] || label, category: categoryOf(type) })).sort((a, b) => a.label.localeCompare(b.label));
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
