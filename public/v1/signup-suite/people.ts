/**
 * The people of a launched Signup Suite company, and signing in as one of them to see the platform as they would (a
 * crew member's apps, permissions and styles). Development only: the Suite's routes answer 404 in production.
 *
 * Generated people (development/roofing-people.ts) are organization users with no login. Signing in as one gives them
 * one the first time: a new identity with no password, an @example.test address of its own (a copy keeps the master's
 * user emails, so the user's own address may already belong to another copy), this organization's membership only, and
 * `metadata.org_copy.organization_id`, so deleting the company removes it with the rest (org-copy `deleteOrganizationData`).
 */
import type { JsonObject } from "../platform/storage.js";

const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown) => String(value ?? "").trim();

export type SuitePerson = { id: string; name: string; title: string; email: string; roles: string[]; owner: boolean; has_login: boolean };

/** Everyone in the organization who could sign in (not archived or disabled), owner first, then by name. */
export async function listSuitePeople(orgId: string): Promise<SuitePerson[]> {
  const { listDocuments } = await import("../platform/storage.js");
  const { listAccessRoles } = await import("../workforce/access.js");
  const roleNames = new Map<string, string>();
  for (const role of await listAccessRoles(orgId).catch(() => [] as JsonObject[])) roleNames.set(text(object(role).id), text(object(role).name));
  const people: SuitePerson[] = [];
  for (const document of await listDocuments(orgId, "users")) {
    const data = object(document.data);
    if (data.deleted === true || text(data.status) === "disabled") continue;
    const name = text(data.name) || [text(data.first_name), text(data.last_name)].filter(Boolean).join(" ") || text(data.email) || String(document.id);
    const roleIds = Array.isArray(data.access_role_ids) ? data.access_role_ids.map(text).filter(Boolean) : [];
    people.push({
      id: String(document.id), name, title: text(data.title) || text(data.job_title), email: text(data.email),
      roles: roleIds.map((id) => roleNames.get(id) || id), owner: text(data.role) === "owner", has_login: !!text(data.identity_id)
    });
  }
  return people.sort((a, b) => Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name));
}

/** The login for one of the organization's users, made the first time it is asked for. */
export async function loginForPerson(orgId: string, userId: string) {
  const storage = await import("../platform/storage.js");
  const user = await storage.readDocument(orgId, "users", userId).catch(() => null);
  const data = object(user?.data);
  if (!user || data.deleted === true || text(data.status) === "disabled") throw Object.assign(new Error("That person is not in this company, or cannot sign in."), { statusCode: 404 });
  const linked = text(data.identity_id);
  if (linked) {
    const identity = await storage.readIdentity(linked).catch(() => null);
    const member = (Array.isArray(identity?.memberships) ? identity!.memberships : []).some((entry) => object(entry).organization_id === orgId && object(entry).user_id === userId);
    if (identity && member) return identity;
  }
  const local = (text(data.email).split("@")[0] || "person").replace(/[^a-z0-9._-]/gi, "").slice(0, 40) || "person";
  const identity = await storage.createIdentity({
    email: `${local}+${userId.replace(/[^a-z0-9]/gi, "").slice(-10)}.${orgId.replace(/[^a-z0-9]/gi, "").slice(-10)}@example.test`,
    // Nobody knows it: the only way in is the Suite.
    password_hash: "", name: text(data.name),
    metadata: { signup_suite_sign_in: true, org_copy: { organization_id: orgId } }
  });
  await storage.addIdentityMembership(String(identity.id), orgId, userId, text(data.role) || "member");
  await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id } }, { mustExist: true });
  return await storage.readIdentity(String(identity.id));
}
