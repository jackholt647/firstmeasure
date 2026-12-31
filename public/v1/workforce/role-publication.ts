import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { registerAction } from "../platform/publication/actions.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { readDocument } from "../platform/storage.js";

/**
 * Adding a role and giving it to people, on the publication layer (GP-590), so the assistant can add the role a person
 * names when the organization has none for it ("I want the manager to do it"; how-to add_access_role). They run People's
 * writers (`createAccessRole`, `patchWorkforceUserProfile`) as the person, with People's permission administration
 * rules, and never give more than the person holds: a role copied from another, or given to someone, may grant only
 * permissions the person has themselves, and nobody changes their own roles.
 */
const text = (value: unknown) => String(value ?? "").trim();
const PERMISSIONS = "manage_company_user_permissions";
const addInput = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  like_role_id: z.string().trim().min(1).max(120).optional()
}).strict();
const giveInput = z.object({
  role_id: z.string().trim().min(1).max(120),
  user_ids: z.array(z.string().trim().min(1).max(200)).min(1).max(50)
}).strict();
const listInput = z.object({ role_id: z.string().trim().min(1).max(120).optional() }).strict();
const updateInput = z.object({
  role_id: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).optional(),
  allow: z.array(z.string().trim().min(1).max(160)).max(300).optional(),
  take_away: z.array(z.string().trim().min(1).max(160)).max(300).optional()
}).strict();
const archiveInput = z.object({ role_id: z.string().trim().min(1).max(120) }).strict();
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as Record<string, unknown>;
const roleView = (role: { id: string; name: string; description: string }) => ({ id: role.id, name: role.name, description: role.description });

/** A role's permissions the person may hand on: every one they hold themselves, and everything only for an owner. */
function assertMayGrant(auth: PlatformAuthContext, permissions: Record<string, boolean>) {
  for (const [key, allowed] of Object.entries(permissions)) {
    if (!allowed) continue;
    if (key === "*" ? !["owner", "super_admin"].includes(text(auth.role).toLowerCase()) : !hasPermission(auth, key)) {
      throw forbidden("permission_level_forbidden", "You cannot grant a permission you do not hold.");
    }
  }
}

let registered = false;
export function registerWorkforceRolePublication() {
  if (registered) return;
  registered = true;
  registerAction({ id: "workforce.roles.add", version: "1", domain: "workforce", implementation: backendImplementationDigest(),
    description: "Add a role to the organization (People › Roles), e.g. Manager, so work can be given to it. like_role_id starts it with an existing role's permissions and apps; without it the role grants nothing and only receives work. A role with the same name already there is returned (existed: true), not added again. Give it to people with workforce.users.roles.add.",
    inputSchema: json(addInput), outputSchema: { type: "object" },
    policy: { scopes: ["organization"], permissions: [PERMISSIONS] },
    effect: "write", executionKinds: ["api", "agent"], idempotency: "required",
    validateInput: (value) => { addInput.parse(value); },
    execute: async (ctx, _target, value) => {
      if (!ctx.auth) throw forbidden("workforce_roles_person", "Roles are added by a person.");
      const input = addInput.parse(value);
      const access = await import("./access.js");
      const roles = await access.listAccessRoles(ctx.organizationId);
      const same = roles.find((role) => role.name.toLowerCase() === input.name.toLowerCase());
      if (same) return { role: roleView(same), existed: true };
      let permissions = {}, appDefaults = {};
      if (input.like_role_id) {
        const like = roles.find((role) => role.id === input.like_role_id);
        if (!like) throw badRequest("access_role_not_found", `There is no active role ${input.like_role_id} to start from.`);
        assertMayGrant(ctx.auth, like.permissions);
        permissions = like.permissions;
        appDefaults = like.app_defaults;
      }
      const role = await access.createAccessRole(ctx.organizationId, { name: input.name, description: input.description || "", permissions, app_defaults: appDefaults, metadata: { added_by: "publication", ...(input.like_role_id ? { like_role_id: input.like_role_id } : {}) } });
      return { role: roleView(role), existed: false, ...(input.like_role_id ? { like_role_id: input.like_role_id } : {}) };
    } });
  registerAction({ id: "workforce.users.roles.add", version: "1", domain: "workforce", implementation: backendImplementationDigest(),
    description: "Give people of the organization a role, keeping the roles they have (People › a person › Roles). Not yourself, and only a role whose permissions you hold.",
    inputSchema: json(giveInput), outputSchema: { type: "object" },
    policy: { scopes: ["organization"], permissions: [PERMISSIONS] },
    effect: "write", executionKinds: ["api", "agent"], idempotency: "required",
    validateInput: (value) => { giveInput.parse(value); },
    execute: async (ctx, _target, value) => {
      if (!ctx.auth) throw forbidden("workforce_roles_person", "Roles are given by a person.");
      const input = giveInput.parse(value);
      const access = await import("./access.js");
      const role = (await access.listAccessRoles(ctx.organizationId)).find((entry) => entry.id === input.role_id);
      if (!role) throw badRequest("access_role_not_found", `There is no active role ${input.role_id}.`);
      assertMayGrant(ctx.auth, role.permissions);
      const guards = await import("./branch-guards.js"), service = await import("./service.js");
      const people: { user_id: string; name: string; role_ids: string[]; changed: boolean }[] = [];
      for (const userId of [...new Set(input.user_ids)]) {
        const document = await readDocument(ctx.organizationId, "users", userId).catch(() => null);
        if (!document) throw badRequest("workforce_user_not_found", `There is nobody called ${userId} in this organization.`);
        if (userId === ctx.auth.userId) throw forbidden("self_permission_change_forbidden", "You cannot change your own roles.");
        await guards.guardUserCollection(ctx.auth, "write", userId);
        const current = (await access.resolveAccessProfile(ctx.organizationId, document)).access_role_ids.map(text);
        const name = text((document.data as Record<string, unknown> | undefined)?.name);
        if (current.includes(role.id)) { people.push({ user_id: userId, name, role_ids: current, changed: false }); continue; }
        const next = [...current, role.id];
        await service.patchWorkforceUserProfile(ctx.organizationId, userId, { access_role_ids: next }, ctx.auth);
        people.push({ user_id: userId, name, role_ids: next, changed: true });
      }
      return { role: roleView(role), people };
    } });
  registerAction({ id: "workforce.roles.list", version: "1", domain: "workforce", implementation: backendImplementationDigest(),
    description: "The organization's roles (permission sets; Settings › Developer Settings › Permission sets): name, whether it is one of FirstMate's own, and what it may do. With role_id, that one and every permission there is to give, by key.",
    inputSchema: json(listInput), outputSchema: { type: "object" },
    policy: { scopes: ["organization"], permissions: [PERMISSIONS] },
    effect: "read", executionKinds: ["api", "agent"], idempotency: "none",
    validateInput: (value) => { listInput.parse(value); },
    execute: async (ctx, _target, value) => {
      const input = listInput.parse(value), access = await import("./access.js");
      const roles = (await access.listAccessRoles(ctx.organizationId)).filter((role) => !input.role_id || role.id === input.role_id);
      if (input.role_id && !roles.length) throw badRequest("access_role_not_found", `There is no active role ${input.role_id}.`);
      const view = roles.map((role) => ({ ...roleView(role), built_in: role.is_system, full_access: role.permissions["*"] === true, may: Object.keys(role.permissions).filter((key) => key !== "*" && role.permissions[key] === true) }));
      return { roles: view, ...(input.role_id ? { permissions: (await permissionList()) } : {}) };
    } });
  registerAction({ id: "workforce.roles.update", version: "1", domain: "workforce", implementation: backendImplementationDigest(),
    description: "Change a role the organization made: its name, its description, and what it may do. allow and take_away are permission keys from workforce.roles.list; the rest stays. Only permissions the person holds can be allowed. FirstMate's own roles cannot be changed here: copy one with workforce.roles.add like_role_id.",
    inputSchema: json(updateInput), outputSchema: { type: "object" },
    policy: { scopes: ["organization"], permissions: [PERMISSIONS] },
    effect: "write", executionKinds: ["api", "agent"], idempotency: "required",
    validateInput: (value) => { updateInput.parse(value); },
    execute: async (ctx, _target, value) => {
      if (!ctx.auth) throw forbidden("workforce_roles_person", "Roles are changed by a person.");
      const input = updateInput.parse(value), access = await import("./access.js"), role = await ownRole(ctx.organizationId, input.role_id);
      const allow = input.allow || [], known = new Set([...(await permissionList()).map((one) => one.key), ...Object.keys(role.permissions), "*"]);
      const unknown = [...allow, ...(input.take_away || [])].filter((key) => !known.has(key));
      if (unknown.length) throw badRequest("permission_unknown", `There is no permission ${unknown.join(", ")}. workforce.roles.list with role_id has the keys.`);
      assertMayGrant(ctx.auth, Object.fromEntries(allow.map((key) => [key, true])));
      const permissions = { ...role.permissions, ...Object.fromEntries(allow.map((key) => [key, true])) };
      // With full access a permission is taken out by name; without it, it is just not there.
      for (const key of input.take_away || []) { if (key !== "*" && permissions["*"] === true) permissions[key] = false; else delete permissions[key]; }
      const saved = await access.patchAccessRole(ctx.organizationId, role.id, { expected_revision: role.revision, ...(input.name ? { name: input.name } : {}), ...(input.description !== undefined ? { description: input.description } : {}), ...(allow.length || input.take_away?.length ? { permissions } : {}) });
      return { role: { ...roleView(saved), full_access: saved.permissions["*"] === true, may: Object.keys(saved.permissions).filter((key) => key !== "*" && saved.permissions[key] === true) } };
    } });
  registerAction({ id: "workforce.roles.archive", version: "1", domain: "workforce", implementation: backendImplementationDigest(),
    description: "Archive a role the organization made. People who have it keep their other roles and lose what only this one allowed, so say that and get a yes first. FirstMate's own roles cannot be archived.",
    inputSchema: json(archiveInput), outputSchema: { type: "object" },
    policy: { scopes: ["organization"], permissions: [PERMISSIONS] },
    effect: "write", executionKinds: ["api", "agent"], idempotency: "required",
    validateInput: (value) => { archiveInput.parse(value); },
    execute: async (ctx, _target, value) => {
      if (!ctx.auth) throw forbidden("workforce_roles_person", "Roles are archived by a person.");
      const role = await ownRole(ctx.organizationId, archiveInput.parse(value).role_id);
      await (await import("./access.js")).archiveAccessRole(ctx.organizationId, role.id, role.revision);
      return { role: roleView(role), archived: true };
    } });
}

/** Every permission there is, by its key and what it is called. */
async function permissionList() {
  const { capabilityDefinitions } = await import("../platform/capabilities.js");
  return capabilityDefinitions().filter((node) => node.kind === "permission" && node.permission_key).map((node) => ({ key: text(node.permission_key), label: node.label, description: node.description || "" }));
}
/** A role this organization made. FirstMate's own are read, never changed by the assistant. */
async function ownRole(organizationId: string, roleId: string) {
  const role = (await (await import("./access.js")).listAccessRoles(organizationId)).find((entry) => entry.id === roleId);
  if (!role) throw badRequest("access_role_not_found", `There is no active role ${roleId}.`);
  if (role.is_system) throw badRequest("access_role_built_in", `${role.name} is one of FirstMate's own roles. Copy it with workforce.roles.add and change the copy.`);
  return role;
}
