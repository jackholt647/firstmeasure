import { backgroundAuthContext } from "../platform/auth.js";
import { listDocuments, readDocuments, type JsonObject } from "../platform/storage.js";
import { object, text } from "../payments/project_money.js";
import { branchScope, canSeeBranches } from "../workforce/branch-scope.js";
import { hasResourcePermission, type DepartmentResource } from "../workforce/department-access.js";
import { changeFinancing, type FinancingChange, type FinancingRecord } from "./records.js";

/**
 * One step on a homeowner's financing, and telling the people at that project's branch who handle billing when the loan is
 * funded or the lender took that back (docs/architecture/financing.md, "Funding"). Every writer goes through here: the
 * lender's notices, the homeowner's portal, the company and the simulator.
 */
export type FinancingAdvance = { record: FinancingRecord; before: FinancingRecord; changed: boolean };

export async function advanceFinancing(orgId: string, id: string, change: FinancingChange, options: { again?: boolean; strict?: boolean } = {}): Promise<FinancingAdvance> {
  const result = await changeFinancing(orgId, id, change);
  const { record, before } = result, tells = change.step === "funded" ? "funded" : change.step === "reversed" ? "check" : "";
  // `again`: the step was kept by an attempt that failed before everyone was told. A notification is made once by its id.
  if (tells && record.state === tells && (before.state !== record.state || options.again)) {
    const told = tellBilling(orgId, record, change.user_id || "");
    if (options.strict) await told;
    else await told.catch((error) => console.error("[financing] billing was not told", { orgId, financingId: id, error: String((error as Error)?.message || error) }));
  }
  return result;
}

/** What says who may see a project: its branch and departments. */
export function projectAccess(orgId: string, project: JsonObject): DepartmentResource {
  return {
    organization_id: orgId, branch_id: text(project.branch_id) || "default",
    ...Object.fromEntries(["department_ids", "department_id", "region_id", "branch_ids", "department_access"].filter((key) => project[key] !== undefined).map((key) => [key, project[key]]))
  };
}

async function tellBilling(orgId: string, record: FinancingRecord, exceptUserId: string) {
  const [document] = await readDocuments(orgId, "projects", [record.project_id]);
  if (!document) return;
  const project = object(document.data), access = projectAccess(orgId, project), audiences = new Map<string, string[]>();
  for (const user of await listDocuments(orgId, "users")) {
    const data = object(user.data);
    if (user.id === exceptUserId || data.disabled === true || data.deleted === true || ["disabled", "inactive", "removed"].includes(text(data.status))) continue;
    const auth = await backgroundAuthContext(orgId, user.id).catch(() => null);
    if (!auth || !hasResourcePermission(auth, "manage_project_billing", access) || !canSeeBranches(branchScope(auth), [text(access.branch_id)])) continue;
    // A notification is read in the branch a person is in, which may not be the project's.
    const branch = auth.branchId || "default";
    audiences.set(branch, [...(audiences.get(branch) || []), user.id]);
  }
  const customer = text(project.primary_contact_name || project.customer_name), place = text(project.address || project.title), funded = record.state === "funded";
  const who = customer ? `${customer}'s` : "A customer's", turns = record.history.filter((row) => row.step === "reversed").length;
  const { createPlatformNotification } = await import("../platform/api.js");
  for (const [branch, users] of audiences) {
    await createPlatformNotification(orgId, {
      id: `financing_${record.state}_${record.id.replace(/^financing_/, "")}_${funded ? turns + 1 : turns}${branch === "default" ? "" : `_${branch}`}`,
      title: funded ? `${who} loan is funded` : `Check ${customer ? `${customer}'s` : "a customer's"} loan`,
      body: `${place ? `${place}: ` : ""}${funded
        ? `${record.funded_by === "lender" ? record.provider : record.funded_by === "homeowner" ? customer || "The customer" : "Your team"} says the ${record.product} came through. It is not a payment yet.`
        : `${record.provider} took back that the ${record.product} was funded. Ask ${customer || "the customer"} before you count on it.`}`,
      kind: funded ? "financing_funded" : "financing_check", source: "payments", project_id: record.project_id,
      target_user_ids: users, branch_id: branch, push: true, passive: false,
      frontend_action: { kind: "open_project", project_id: record.project_id, project_tab: "money", financeRecord: `financing:${record.id}` },
      context: { project_id: record.project_id, financing_id: record.id }
    });
  }
}
