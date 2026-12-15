import { describeAction } from "../platform/publication/actions.js";
import { actionExposure } from "../platform/publication/exposure.js";
import { badRequest } from "../platform/errors.js";
import { apiAccessStore, json, num, text } from "./storage.js";

/**
 * Each organization's FirstMate API policy (docs/architecture/api-access.md): the restricted operations FirstMate
 * staff opened for it. Nothing is open unless staff open it; organizations cannot change this themselves.
 */
export async function restrictedOpenFor(organizationId: string): Promise<string[]> {
  const row = await apiAccessStore().prepare("SELECT restricted_open_json FROM api_access_org_policy WHERE organization_id=?").get(organizationId);
  const list = json<unknown[]>(row?.restricted_open_json, []);
  return list.filter((id): id is string => typeof id === "string");
}

export async function readOrganizationPolicy(organizationId: string) {
  const row = await apiAccessStore().prepare("SELECT * FROM api_access_org_policy WHERE organization_id=?").get(organizationId);
  return { organization_id: organizationId, restricted_open: await restrictedOpenFor(organizationId), note: text(row?.note), updated_by: text(row?.updated_by), updated_at: num(row?.updated_at) };
}

/** Staff only (route access `{ staff: "admin" }`). Every id must be a restricted action today. */
export async function setOrganizationPolicy(organizationId: string, input: { restricted_open: string[]; note?: string }, staffEmail: string) {
  const ids = [...new Set(input.restricted_open.map((id) => String(id).trim()).filter(Boolean))];
  for (const id of ids) {
    const action = describeAction(id);
    if (!action || actionExposure("client", action).level !== "restricted") throw badRequest("api_policy_not_restricted", `${id} is not a restricted action.`);
  }
  await apiAccessStore().prepare(`INSERT INTO api_access_org_policy (organization_id, restricted_open_json, note, updated_by, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(organization_id) DO UPDATE SET restricted_open_json=excluded.restricted_open_json, note=excluded.note, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
    .run(organizationId, JSON.stringify(ids), String(input.note || "").slice(0, 500), staffEmail, Date.now());
  return readOrganizationPolicy(organizationId);
}
