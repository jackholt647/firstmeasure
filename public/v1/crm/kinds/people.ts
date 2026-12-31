import { hasPermission } from "../../platform/auth.js";
import type { ViewKind } from "./contracts.js";

/** Who may see the people of the company, as People reads them. */
export const PEOPLE_PERMISSIONS = "manage_company_users|manage_company_user_permissions|manage_users|manage_sales_users|manage_company_settings";
/** Everyone work can be given to (docs/architecture/assignee-base.md): someone who plans work sees them by name. */
export const DIRECTORY_PERMISSION = "view_schedule";

/** The people of the company: employees, groups of them and outside companies, with how busy each one is (crm/people-rows.ts). */
export const PEOPLE_KIND: ViewKind = {
  id: "people", order: 60, many: { label: "People", term: "settings.people_view" }, one: { label: "Person" }, icon: "fa-users",
  offered: ctx => hasPermission(ctx, `${PEOPLE_PERMISSIONS}|${DIRECTORY_PERMISSION}`),
  layouts: ["tiles", "list", "board"], usual_layouts: ["tiles", "list", "board"], group_by: "department_ids",
  start: { sort: [{ key: "name", dir: "asc" }] },
  quick: ["department_ids", "type_ids", "branch_ids"],
  card: { title: ["name"], sub: ["title", "phone", "email"], images: ["photo", "initials", "icon"], pills: ["department_ids", "account"], text: "hours_this_week" },
  row_keys: ["name", "title", "phone", "email", "assignee_kind", "assignee_id", "profile_media_id", "avatar_icon"],
  opens: "own", client: "view-kinds/records.js",
  about: "Everyone work can be given to: employees, groups of them (crews) and outside companies (assignee_kind), with department, type, branch, and how busy they are: open to-dos, open leads, jobs under way, jobs and hours on the schedule this week and next, next appointment, away now. Customers and leads are contacts.",
  rows: async ({ ctx, orgId }) => (await import("../people-rows.js")).peopleRows(ctx, orgId)
};
