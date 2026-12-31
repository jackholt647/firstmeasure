import { can, hasAppAccess } from "../../platform/auth.js";
import { canUseScopedPermission } from "../../workforce/department-access.js";
import type { ViewKind } from "./contracts.js";

/** The company's money as Financials reads it (docs/architecture/financials-app.md). To look at: a row opens there (crm/money-rows.ts). */
export const MONEY_KIND: ViewKind = {
  id: "money", order: 70, many: { label: "Money" }, one: { label: "Record" }, counted: { label: "Records" }, icon: "fa-file-invoice-dollar",
  // The same as opening Financials: the permission (in one department or branch is enough), the feature and the app.
  offered: async ctx => canUseScopedPermission(ctx, "view_financials") && hasAppAccess(ctx, "portal.financials")
    && await can(ctx, "platform.money") && await can(ctx, "money.profitability"),
  layouts: ["list", "board", "tiles"], usual_layouts: ["list", "board"], group_by: "state",
  start: {
    sort: [{ key: "date", dir: "desc" }],
    segments: [
      { id: "owed", name: "Owed to you", filter: { match: "all", rules: [{ field: "owed", operator: "equals", value: true }] } },
      { id: "overdue", name: "Overdue", filter: { match: "all", rules: [{ field: "owed", operator: "equals", value: true }, { field: "overdue", operator: "equals", value: true }] } },
      { id: "paid", name: "Paid this month", filter: { match: "all", rules: [{ field: "type", operator: "equals", value: "payment" }, { field: "state", operator: "in", value: ["received", "cleared", "part_refunded"] }, { field: "this_month", operator: "equals", value: true }] } },
      { id: "to_pay", name: "Bills to pay", filter: { match: "all", rules: [{ field: "to_pay", operator: "equals", value: true }] } }
    ]
  },
  quick: ["type", "state"],
  card: { title: ["party", "title", "number"], sub: ["project_title", "title", "number"], images: ["icon"], pills: ["type", "state"], text: "amount_cents" },
  row_keys: ["party", "title", "number", "type", "direction", "project_id", "project_title", "amount_cents"],
  opens: "own", client: "view-kinds/records.js",
  about: "One row per money record: invoices, scheduled payments, payments, refunds, credits, bills, expenses, receipts, payouts and disputes, each with its own amount and what is still open. Overdue invoices: owed and overdue are true, sort open_cents desc. To look at only. What the company is owed, owes or makes in all comes from the financials reads, never from adding these rows up.",
  rows: async ({ ctx, orgId, scope }) => (await import("../money-rows.js")).recordRows(ctx, orgId, scope)
};
