import { can, hasAppAccess } from "../../platform/auth.js";
import { canUseScopedPermission } from "../../workforce/department-access.js";
import type { ViewKind } from "./contracts.js";

/** The company's documents, as the Documents app lists them (crm/document-rows.ts). */
export const DOCUMENTS_KIND: ViewKind = {
  id: "documents", order: 80, many: { label: "Documents", term: "documents.documents" }, one: { label: "Document", term: "documents.document" }, icon: "fa-file-signature",
  offered: async ctx => canUseScopedPermission(ctx, "view_projects") && hasAppAccess(ctx, ["portal.documents", "project.documents"]) && await can(ctx, "platform.documents"),
  layouts: ["list", "board", "tiles"], usual_layouts: ["list", "board"], group_by: "status",
  start: {
    sort: [{ key: "updated_at", dir: "desc" }],
    segments: [
      { id: "waiting", name: "Waiting for a signature", filter: { match: "all", rules: [{ field: "waiting_for", operator: "in", value: ["customer_signature", "company_signature"] }] } },
      { id: "signed", name: "Signed", filter: { match: "all", rules: [{ field: "status", operator: "in", value: ["signed", "completed"] }] } }
    ]
  },
  quick: ["document_type", "status"],
  card: { title: ["title"], sub: ["customer", "project_title"], images: ["icon"], pills: ["document_type", "status"], text: "amount_cents" },
  row_keys: ["title", "customer", "project_title", "project_id", "document_type", "status", "invoice_id"],
  opens: "own", client: "view-kinds/records.js",
  about: "One row per document made for a job (proposals, contracts, change orders, invoices as documents): its status, who it waits for (waiting_for), its amount when it has one, and when it was sent, viewed and signed. Proposals waiting for a signature more than a week: document_type proposal, waiting_for customer_signature, days_waiting greater than 7. Uploaded files are not here.",
  rows: async ({ ctx, orgId, scope }) => (await import("../document-rows.js")).documentRows(ctx, orgId, scope)
};
