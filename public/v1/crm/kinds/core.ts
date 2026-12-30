import { can, hasPermission, type PlatformAuthContext } from "../../platform/auth.js";
import type { KindContext, ViewKind } from "./contracts.js";

// The CRM's own kinds: leads, contacts, to-dos, appointments and projects, built from the records that exist
// (crm/records.ts), and the two that list no rows (what goes out, and the assistant).

const sees = (permission: string) => (ctx: PlatformAuthContext) => hasPermission(ctx, permission);
const rowsOf = (collection: string): NonNullable<ViewKind["rows"]> => async ({ ctx, orgId }: KindContext, options) =>
  (await import("../collections.js")).coreRows(ctx, orgId, collection, options);

export const CORE_KINDS: ViewKind[] = [
  {
    id: "opportunities", order: 10, many: { label: "Leads", term: "crm.leads" }, one: { label: "Lead", term: "crm.lead" }, icon: "fa-bullseye",
    offered: sees("view_projects"),
    layouts: ["overview", "list", "board", "pipeline", "tiles", "map"], usual_layouts: ["list", "board"], group_by: "stage_id",
    quick: ["scope_template_id", "source_id"],
    card: { title: ["contact_name", "title"], sub: ["title", "address"], images: ["cover", "icon", "initials"], pills: ["stage_id", "value_cents"], text: "" },
    row_keys: ["project_id", "contact_id", "contact_name", "contact_phone", "contact_email", "title", "address", "state", "new_lead", "scope_template_id", "scope_name", "stage_id", "stage_title", "plan_id", "stage_entered_at", "days_in_stage", "age_days", "source_id", "value_cents", "next_appointment_at", "next_follow_up_at", "created_at", "updated_at", "won_at", "lost_at", "lost_reason", "rescission_until", "feedback_rating", "cover_media_id", "lat", "lng"],
    movable: "always", opens: "record", subject: "project",
    about: "Leads and sales: one row per project that came in as a lead or has a sales scope; open, won and lost ones.",
    rows: rowsOf("opportunities")
  },
  {
    id: "projects", order: 20, many: { label: "Projects", term: "projects.projects" }, one: { label: "Project", term: "projects.project" }, icon: "fa-helmet-safety",
    offered: sees("view_projects"),
    layouts: ["overview", "list", "board", "pipeline", "tiles", "map"], usual_layouts: ["list", "board", "map"], group_by: "stage_id",
    quick: ["phase", "scope_template_id"],
    card: { title: ["contact_name", "title"], sub: ["title", "address"], images: ["cover", "icon", "initials"], pills: ["stage_id", "phase"], text: "" },
    row_keys: ["project_id", "contact_id", "contact_name", "contact_phone", "contact_email", "title", "address", "phase", "lead_state", "scope_template_id", "scope_name", "stage_id", "stage_title", "plan_id", "stage_entered_at", "days_in_stage", "age_days", "value_cents", "next_appointment_at", "next_follow_up_at", "created_at", "updated_at", "won_at", "cover_media_id", "lat", "lng"],
    movable: "always", opens: "record", subject: "project",
    about: "Every project at any stage of any scope, done and closed ones too.",
    rows: rowsOf("projects")
  },
  {
    id: "contacts", order: 30, many: { label: "Contacts", term: "contacts.contacts" }, one: { label: "Contact", term: "contacts.contact" }, icon: "fa-address-book",
    offered: sees("view_contacts"),
    layouts: ["overview", "list", "board", "pipeline", "tiles"], usual_layouts: ["list", "tiles"], group_by: "state",
    quick: ["state", "kind"],
    card: { title: ["name"], sub: ["phone", "email"], images: ["photo", "initials", "icon"], pills: ["state"], text: "" },
    row_keys: ["contact_id", "name", "kind", "email", "phone", "address", "company", "tags", "state", "project_count", "next_appointment_at", "last_activity_at", "value_won_cents", "profile_media_id", "created_at", "updated_at", "revision"],
    movable: "writable_field", opens: "record", subject: "contact",
    about: "The people and companies outside the business: leads, customers, partners. Employees are the people kind.",
    rows: rowsOf("contacts")
  },
  {
    id: "follow_ups", order: 40, many: { label: "To-dos", term: "crm.follow_ups" }, one: { label: "To-do" }, icon: "fa-list-check",
    offered: sees("view_projects"),
    layouts: ["overview", "list", "board"], usual_layouts: ["list"], group_by: "list_key",
    quick: ["list_key", "assigned_user_ids"],
    card: { title: ["contact_name", "title"], sub: ["project_title", "title"], images: ["icon"], pills: ["list_key", "due_at"] },
    opens: "record", subject: "project",
    about: "To-dos somebody made and everything waiting on a call list, with who it is for and when it is due.",
    rows: rowsOf("follow_ups")
  },
  {
    id: "appointments", order: 50, many: { label: "Appointments", term: "crm.appointments" }, one: { label: "Appointment", term: "crm.appointment" }, icon: "fa-calendar-check",
    offered: sees("view_projects"),
    layouts: ["overview", "list", "calendar", "board"], usual_layouts: ["list", "calendar"], group_by: "type",
    quick: ["type", "confirmation", "assigned_user_ids"],
    card: { title: ["contact_name", "title"], sub: ["project_title", "title"], images: ["icon"], pills: ["type", "confirmation"] },
    opens: "record", subject: "project",
    about: "Appointments booked on projects: when, what kind, who with, and whether the customer confirmed.",
    rows: rowsOf("appointments")
  },
  {
    // What goes out (scheduled posts, campaigns, announcements), each reaching a view of people or no one.
    id: "outreach", order: 200, many: { label: "Outreach", term: "crm.outreach" }, one: { label: "Outreach", term: "crm.outreach" }, icon: "fa-bullhorn",
    offered: sees("view_contacts"), layouts: ["overview"], usual_layouts: ["overview"], group_by: "", rowless: true, opens: "", about: "No rows: such a view holds scheduled posts, campaigns and announcements."
  },
  {
    // The assistant as a view (GP-770). It acts as the person using it, so it needs the assistant and nothing else.
    id: "assistant", order: 210, many: { label: "Assistant", term: "crm.assistant_view" }, one: { label: "Assistant", term: "crm.assistant_view" }, icon: "fa-wand-magic-sparkles",
    offered: ctx => can(ctx, "apps.assistant").catch(() => false), layouts: ["assistant"], usual_layouts: ["assistant"], group_by: "", rowless: true, opens: "", about: "No rows: such a view is this assistant itself, as a page."
  }
];
