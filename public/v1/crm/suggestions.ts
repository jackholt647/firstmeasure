import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import type { CrmCollection } from "./records.js";
import { offeredKinds } from "./kinds/index.js";
import { canManageSharedViews, collectionOffered, listViews, saveView, setViewPreference, viewDefinitionSchema, type ViewDefinition } from "./views.js";

// View suggestions (docs/architecture/crm.md, "Starting a view"): what New view offers to start from. Each sets what a
// view lists and its filters; the person names it and can change anything after. They are data here, next to the
// presets (crm/presets.ts), never in the browser. Words: every name and hint is a language key the CRM app shows with
// its English text as the fallback, and each {placeholder} is a terminology term, so an organization that calls leads
// "prospects" sees "Prospects" here too. Who is a lead or a customer is the contacts collection's `lead` and `customer`
// fields and the `customer` tag (the contact type rules, docs/architecture/contacts.md "Contact types"); nothing here
// decides it again.

/** Copy shown for a suggestion: a CRM language key, its English text, and the terms its {placeholders} name. */
export type SuggestionCopy = { key: string; text: string; terms?: Record<string, { term: string; text: string; lower?: boolean }> };
export type ViewSuggestion = {
  id: string; collection: CrmCollection; icon: string; name: SuggestionCopy; hint: SuggestionCopy;
  definition: Partial<ViewDefinition>;
};

const all = (...rules: JsonObject[]) => ({ match: "all", rules });
const any = (...rules: JsonObject[]) => ({ match: "any", rules });
const is = (field: string, value: unknown) => ({ field, operator: "equals", value });
const LEADS = { term: "crm.leads", text: "Leads" };
const CUSTOMERS = { term: "contacts.customers", text: "Customers" };
const PROJECTS = { term: "projects.projects", text: "Projects" };
// A customer is a contact the contacts collection marks a customer (a won project) or one tagged `customer`, the tag
// the contact type rules read as the Customer type.
const CUSTOMER = any(is("customer", true), { field: "tags", operator: "contains", value: "customer" });

/** In the order New view lists them. */
export const VIEW_SUGGESTIONS: ViewSuggestion[] = [
  { id: "leads", collection: "opportunities", icon: "fa-bullseye",
    name: { key: "sg_leads", text: "{leads}", terms: { leads: LEADS } },
    hint: { key: "sg_leads_hint", text: "New and open {leads}, newest first", terms: { leads: { ...LEADS, lower: true } } },
    definition: { filter: all({ field: "state", operator: "in", value: ["new_lead", "open"] }), sort: [{ key: "created_at", dir: "desc" }], layout: "list", layouts: ["list", "board"], icon: "fa-bullseye" } },
  { id: "customers", collection: "contacts", icon: "fa-user-check",
    name: { key: "sg_customers", text: "{customers} (current and past)", terms: { customers: CUSTOMERS } },
    hint: { key: "sg_customers_hint", text: "Everyone you have done work for" },
    definition: { filter: all(CUSTOMER), sort: [{ key: "last_activity_at", dir: "desc" }], layout: "list", layouts: ["list", "tiles"], icon: "fa-user-check" } },
  { id: "sell_to", collection: "contacts", icon: "fa-users",
    name: { key: "sg_sell_to", text: "Everyone I sell to" },
    hint: { key: "sg_sell_to_hint", text: "{leads} and {customers}, without suppliers and subcontractors", terms: { leads: LEADS, customers: { ...CUSTOMERS, lower: true } } },
    definition: { filter: all(any(is("lead", true), is("customer", true), { field: "tags", operator: "contains", value: "customer" })), sort: [{ key: "last_activity_at", dir: "desc" }], layout: "list", layouts: ["list", "tiles"], icon: "fa-users" } },
  { id: "past_customers", collection: "contacts", icon: "fa-clock-rotate-left",
    name: { key: "sg_past_customers", text: "Past {customers}", terms: { customers: { ...CUSTOMERS, lower: true } } },
    hint: { key: "sg_past_customers_hint", text: "{customers} with nothing open right now", terms: { customers: CUSTOMERS } },
    definition: { filter: all(CUSTOMER, is("lead", false)), sort: [{ key: "last_activity_at", dir: "desc" }], layout: "list", layouts: ["list", "tiles"], icon: "fa-clock-rotate-left" } },
  { id: "production", collection: "projects", icon: "fa-helmet-safety",
    name: { key: "sg_production", text: "{projects} in production", terms: { projects: PROJECTS } },
    hint: { key: "sg_production_hint", text: "Sold work under way, by stage" },
    definition: { filter: all({ field: "phase", operator: "in", value: ["production"] }), layout: "board", layouts: ["board", "list", "map"], group_by: "stage_id", sort: [{ key: "created_at", dir: "desc" }], icon: "fa-helmet-safety" } },
  { id: "referrers", collection: "contacts", icon: "fa-handshake",
    name: { key: "sg_referrers", text: "Who sent you {leads}", terms: { leads: { ...LEADS, lower: true } } },
    hint: { key: "sg_referrers_hint", text: "Anyone who has referred someone to you" },
    definition: { filter: all({ field: "leads_referred", operator: "greater_or_equal", value: 1 }), sort: [{ key: "leads_referred", dir: "desc" }],
      columns: ["name", "phone", "leads_referred", "value_won_cents", "last_activity_at"], layout: "list", layouts: ["list"], icon: "fa-handshake" } },
  { id: "follow_ups_due", collection: "follow_ups", icon: "fa-phone-volume",
    name: { key: "sg_follow_ups", text: "{follow_ups} due", terms: { follow_ups: { term: "crm.follow_ups", text: "To-dos" } } },
    hint: { key: "sg_follow_ups_hint", text: "Calls and to-dos due today or overdue" },
    definition: { filter: all({ field: "due_at", operator: "before", value: "now+1d" }), sort: [{ key: "due_at", dir: "asc" }], layout: "list", layouts: ["list"], icon: "fa-phone-volume" } },
  { id: "upcoming_appointments", collection: "appointments", icon: "fa-calendar-check",
    name: { key: "sg_appointments", text: "Upcoming {appointments}", terms: { appointments: { term: "crm.appointments", text: "Appointments", lower: true } } },
    hint: { key: "sg_appointments_hint", text: "Booked from now on, by day" },
    definition: { filter: all(is("upcoming", true)), layout: "calendar", layouts: ["calendar", "list"], sort: [{ key: "start_at", dir: "asc" }], icon: "fa-calendar-check" } },
  { id: "who_is_free", collection: "people", icon: "fa-user-clock",
    name: { key: "sg_who_is_free", text: "Who is free next week" },
    hint: { key: "sg_who_is_free_hint", text: "Employees, least booked first" },
    definition: { filter: all(is("assignee_kind", "person"), is("account", "active")), sort: [{ key: "hours_next_week", dir: "asc" }],
      columns: ["name", "title", "department_ids", "hours_next_week", "jobs_next_week", "open_todos", "away"], layout: "list", layouts: ["list", "tiles"], icon: "fa-user-clock" } },
  { id: "overdue_invoices", collection: "money", icon: "fa-file-invoice-dollar",
    name: { key: "sg_overdue", text: "Overdue invoices" },
    hint: { key: "sg_overdue_hint", text: "Owed to you and past due, biggest first" },
    definition: { filter: all(is("overdue", true)), sort: [{ key: "open_cents", dir: "desc" }], layout: "list", layouts: ["list", "tiles"], icon: "fa-file-invoice-dollar" } },
  { id: "waiting_to_sign", collection: "documents", icon: "fa-file-signature",
    name: { key: "sg_waiting_sign", text: "Waiting for a signature" },
    hint: { key: "sg_waiting_sign_hint", text: "Sent and not signed yet, longest first" },
    definition: { filter: all(is("waiting_for", "customer_signature")), sort: [{ key: "days_waiting", dir: "desc" }], layout: "list", layouts: ["list", "tiles"], icon: "fa-file-signature" } }
];

/**
 * "Start from scratch": a plain question about what the view lists. People are contacts, to-dos are the follow_ups collection; leads
 * are a suggestion of their own. Outreach lists nothing and holds what goes out.
 */
export const SCRATCH_CHOICES: Array<{ id: string; collection: CrmCollection; icon: string; name: SuggestionCopy; hint: SuggestionCopy }> = [
  { id: "people", collection: "contacts", icon: "fa-address-book", name: { key: "sg_scratch_people", text: "People" }, hint: { key: "sg_scratch_people_hint", text: "Contacts and companies" } },
  { id: "projects", collection: "projects", icon: "fa-helmet-safety", name: { key: "sg_scratch_projects", text: "{projects}", terms: { projects: PROJECTS } }, hint: { key: "sg_scratch_projects_hint", text: "Jobs at any stage, done ones too" } },
  { id: "todos", collection: "follow_ups", icon: "fa-list-check", name: { key: "sg_scratch_todos", text: "To-dos" }, hint: { key: "sg_scratch_todos_hint", text: "Calls and to-dos" } },
  { id: "appointments", collection: "appointments", icon: "fa-calendar-check", name: { key: "sg_scratch_appointments", text: "{appointments}", terms: { appointments: { term: "crm.appointments", text: "Appointments" } } }, hint: { key: "sg_scratch_appointments_hint", text: "Booked meetings" } },
  { id: "team", collection: "people", icon: "fa-users", name: { key: "sg_scratch_team", text: "Employees and crews" }, hint: { key: "sg_scratch_team_hint", text: "Who works with you, and how busy they are" } },
  { id: "money", collection: "money", icon: "fa-dollar-sign", name: { key: "sg_scratch_money", text: "Money" }, hint: { key: "sg_scratch_money_hint", text: "Invoices, payments, bills and expenses" } },
  { id: "documents", collection: "documents", icon: "fa-file-lines", name: { key: "sg_scratch_documents", text: "Documents" }, hint: { key: "sg_scratch_documents_hint", text: "Proposals, contracts and other documents" } },
  { id: "outreach", collection: "outreach", icon: "fa-bullhorn", name: { key: "sg_scratch_outreach", text: "Outreach" }, hint: { key: "sg_scratch_outreach_hint", text: "Posts, campaigns and announcements you send out" } },
  { id: "assistant", collection: "assistant", icon: "fa-wand-magic-sparkles", name: { key: "sg_scratch_assistant", text: "Assistant" }, hint: { key: "sg_scratch_assistant_hint", text: "Ask, and it opens what you need" } }
];

/** The suggestions this person can start from (a collection they may see), each with the view made from it, if any. */
export async function listSuggestions(ctx: PlatformAuthContext) {
  const views = await listViews(ctx);
  const mine = (id: string) => views.find(view => view.definition.suggestion === id && view.owner_user_id === ctx.userId)
    || views.find(view => view.definition.suggestion === id);
  const offered = new Set((await offeredKinds(ctx)).map(kind => kind.id)), allowed = (collection: CrmCollection) => offered.has(collection);
  return {
    suggestions: VIEW_SUGGESTIONS.filter(s => allowed(s.collection)).map(s => {
      const view = mine(s.id);
      return { ...s, definition: viewDefinitionSchema.parse({ ...s.definition, suggestion: s.id }), view_id: view?.id || "", pinned: view?.pinned === true };
    }),
    scratch: SCRATCH_CHOICES.filter(c => allowed(c.collection)),
    can_pin_for_everyone: canManageSharedViews(ctx)
  };
}

const pinSchema = z.object({
  /** The suggestion's name as the person sees it (their organization's terms), which becomes the view's name. */
  name: z.string().trim().min(1).max(120),
  pinned: z.boolean().default(true),
  /** Shared with everyone and pinned for them, as a preset view is; needs manage_company_settings. */
  everyone: z.boolean().default(false)
}).strict();

/**
 * Pins a suggestion into the views menu the way a preset view is pinned. The view made from it is reused when there is
 * one; otherwise one is saved from the suggestion: the person's own, or shared and pinned for everyone when they may
 * share views and ask for it. Unpinning keeps the view and only unpins it for this person.
 */
export async function pinSuggestion(ctx: PlatformAuthContext, suggestionId: string, value: unknown) {
  const input = pinSchema.parse(value ?? {});
  const suggestion = VIEW_SUGGESTIONS.find(s => s.id === suggestionId);
  if (!suggestion) throw badRequest("crm_suggestion_unknown", "That suggestion does not exist.");
  if (!await collectionOffered(ctx, suggestion.collection)) throw forbidden("crm_collection_denied", "You cannot see that collection.");
  if (input.everyone && !canManageSharedViews(ctx)) throw forbidden("crm_view_share_denied", "Only someone who manages company settings can share a view.");
  const views = await listViews(ctx);
  const existing = views.find(view => view.definition.suggestion === suggestion.id && (input.everyone ? view.visibility === "everyone" : true));
  if (existing) {
    await setViewPreference(ctx, existing.id, { pinned: input.pinned, hidden: false });
    return { view_id: existing.id, pinned: input.pinned, created: false };
  }
  if (!input.pinned) return { view_id: "", pinned: false, created: false };
  const view = await saveView(ctx, "", {
    name: input.name, collection: suggestion.collection,
    definition: { ...suggestion.definition, suggestion: suggestion.id },
    visibility: input.everyone ? "everyone" : "private", default_role_ids: input.everyone ? ["*"] : []
  });
  return { view_id: view.id, pinned: true, created: true, view };
}
