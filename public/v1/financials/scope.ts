/** Whose money one person may see: the branches and departments they see, narrowed to one branch when asked. Scope only takes away. */
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { branchScope, canSeeBranches } from "../workforce/branch-scope.js";
import { hasResourcePermission } from "../workforce/department-access.js";
import { remember, type MoneyFacts, type ProjectMoney } from "./facts.js";
import { text } from "./values.js";

const PARTS = ["schedules", "obligations", "payments", "allocations", "payables", "disbursements", "invoices", "credits", "disputes", "expenses", "overrides", "receipts", "lists", "orders", "payouts"] as const;

export function seesProject(ctx: PlatformAuthContext, money: ProjectMoney, branchId = "") {
  const project = money.project;
  return !!project && (!branchId || project.branch_id === branchId) && canSeeBranches(branchScope(ctx), [project.branch_id]) && hasResourcePermission(ctx, "view_financials", project.access);
}

/** Whether this question is about the whole company, for someone who sees all of it. */
export const seesCompany = (ctx: PlatformAuthContext, branchId = "") => !branchId && hasPermission(ctx, "view_financials") && !branchScope(ctx).restricted_view;

/** Money on no project, without what belongs to a branch the person does not see. The same object for the same branches. */
export function visibleLoose(ctx: PlatformAuthContext, loose: ProjectMoney, branchId = ""): ProjectMoney {
  if (seesCompany(ctx, branchId)) return loose;
  const scope = branchScope(ctx), everywhere = hasPermission(ctx, "view_financials");
  // Someone who sees money in one department or branch only sees none that is on no project.
  const allowed = !everywhere ? [] : (branchId ? [branchId] : scope.visible_branch_ids).filter((id) => canSeeBranches(scope, [id])).sort();
  return remember(loose, `branches:${allowed.join(",")}`, () => ({
    ...loose, ...Object.fromEntries(PARTS.map((part) => [part, loose[part].filter((item) => allowed.includes(text(item.branch_id) || "default"))]))
  }));
}

/** Every project's money the person may see, then the money on no project. */
export const visibleMoney = (ctx: PlatformAuthContext, facts: MoneyFacts, branchId = ""): ProjectMoney[] =>
  [...facts.projects.filter((money) => seesProject(ctx, money, branchId)), visibleLoose(ctx, facts.loose, branchId)];
