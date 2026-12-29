import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, forbidden, notFound } from "../../platform/errors.js";
import { readDocument } from "../../platform/storage.js";
import type { CALL_DISPOSITIONS } from "../../flows/contracts.js";
import { createCall, manageCalls, saveWrapUp } from "./service.js";
import { text } from "./storage.js";

export type LoggedCall = {
  direction: "outbound" | "inbound"; customer_number?: string; customer_name?: string; project_id?: string; contact_id?: string; entry_id?: string;
  outcome: (typeof CALL_DISPOSITIONS)[number]; notes: string; next?: "none" | "complete" | "follow_up"; follow_up_at?: string; assigned_user_id?: string;
};

/** A contact's name, phone and email, only when the person can see them. */
export async function reachContact(ctx: PlatformAuthContext, contactId: string) {
  const { allowedSubjects } = await import("../lists.js");
  const [contact] = (await allowedSubjects(ctx, [{ type: "contact", contact_id: contactId }])).allowed.length
    ? await (await import("../../contacts/records.js")).readContacts(ctx.orgId, [contactId]) : [];
  if (!contact) throw notFound("contact_not_found", "That contact is not available.");
  return { contact_id: contactId, name: text(contact.name), phone: text(contact.phone), email: text(contact.email) };
}

/**
 * A call made on the person's own phone, in one step: the record and its outcome the calling panel saves in two
 * (`createCall` in external mode, then `saveWrapUp`), as the person. What could refuse the outcome is checked first,
 * so a call is never left without one (an organization that requires outcomes would then block their next call).
 */
export async function logCall(ctx: PlatformAuthContext, input: LoggedCall, operationId: string) {
  const next = input.next || (input.follow_up_at ? "follow_up" : "none");
  if (next === "follow_up" && !input.follow_up_at) throw badRequest("follow_up_due_required", "Choose when to try again.");
  if (input.assigned_user_id && input.assigned_user_id !== ctx.userId) {
    if (!manageCalls(ctx)) throw forbidden("assignment_forbidden", "A manager must assign callbacks to other staff.");
    await readDocument(ctx.orgId, "users", input.assigned_user_id);
  }
  let number = input.customer_number || "", name = input.customer_name || "";
  if (!number && input.contact_id) {
    // A contact named on their own: the call is with them, whoever the project's first contact is.
    const contact = await reachContact(ctx, input.contact_id);
    number = contact.phone; name ||= contact.name;
  }
  const call = await createCall(ctx, {
    operation_id: operationId, mode: "external", direction: input.direction, customer_number: number, customer_name: name,
    project_id: input.project_id || "", contact_id: input.contact_id || "", entry_id: input.entry_id || ""
  });
  const saved = await saveWrapUp(ctx, call.id, {
    operation_id: operationId, revision: call.revision, disposition: input.outcome, notes: input.notes, next_action: next,
    due_at: next === "follow_up" ? new Date(input.follow_up_at!).toISOString() : "", assigned_user_id: input.assigned_user_id || "",
    source_node_ids: next === "none" ? [] : (Array.isArray(call.metadata.source_node_ids) ? call.metadata.source_node_ids.map(text) : [])
  });
  return {
    call_id: call.id, project_id: saved.call.project_id, contact_id: saved.call.contact_id, customer_name: saved.call.customer_name, customer_number: saved.call.customer_number,
    outcome: input.outcome, follow_up_at: next === "follow_up" ? new Date(input.follow_up_at!).toISOString() : ""
  };
}
