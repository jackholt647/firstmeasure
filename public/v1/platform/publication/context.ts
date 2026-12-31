import { can, hasAppAccess, hasPermission, canUseScopedPermission, hasResourcePermission, type PlatformAuthContext } from "../auth.js";
import { isCapabilityEnabled } from "../capabilities.js";
import { forbidden, badRequest } from "../errors.js";
import type { AccessPolicy, AppGrant, ClientGrant, ExecutionKind, PublicationContext, SystemGrant, TargetRef } from "./contracts.js";

const issuedGrants = new WeakSet<object>();
const issuedAppGrants = new WeakSet<object>();
const issuedClientGrants = new WeakSet<object>();

export function userPublicationContext(auth: PlatformAuthContext, options: Partial<Pick<PublicationContext, "projectId" | "executionKind" | "mode" | "invocationId" | "turnId">> = {}): PublicationContext {
  return { auth, organizationId: auth.orgId, branchId: auth.branchId, executionKind: "api", mode: "evaluate", ...options };
}

/** Server-only capability issuance. Grants cannot be reconstructed by JSON or supplied by tenant code. */
export function systemPublicationContext(input: { kind: ExecutionKind; organizationId: string; projectId?: string; branchId?: string; operations: string[]; mode?: "evaluate" | "command"; invocationId?: string }): PublicationContext {
  if (!input.organizationId || !input.operations.length || input.operations.some(id => !id || id.includes("*"))) throw badRequest("publication_grant_invalid", "System grants require explicit operations and an organization.");
  const grant: SystemGrant = Object.freeze({ kind: input.kind, organizationId: input.organizationId, ...(input.projectId ? { projectId: input.projectId } : {}), operations: Object.freeze([...input.operations]) });
  issuedGrants.add(grant);
  return { auth: null, organizationId: input.organizationId, branchId: input.branchId, projectId: input.projectId, executionKind: input.kind, mode: input.mode || "evaluate", invocationId: input.invocationId, system: grant };
}

/**
 * A custom app acting for the person viewing it (docs/architecture/app-studio.md). The person's own authority still
 * decides everything; the grant only removes: an operation the app's manifest did not declare is refused before any
 * permission is looked at. The grant cannot be built from JSON, and a context that says `app` without one is refused.
 */
export function appPublicationContext(auth: PlatformAuthContext, input: { appId: string; operations: readonly string[]; projectId?: string; mode?: "evaluate" | "command"; invocationId?: string }): PublicationContext {
  if (!input.appId || input.operations.some(id => !id || id.includes("*"))) throw badRequest("publication_grant_invalid", "An app grant names an app and explicit operations.");
  const grant: AppGrant = Object.freeze({ appId: input.appId, organizationId: auth.orgId, operations: Object.freeze([...input.operations]) });
  issuedAppGrants.add(grant);
  return { auth, organizationId: auth.orgId, branchId: auth.branchId, ...(input.projectId ? { projectId: input.projectId } : {}), executionKind: "app", mode: input.mode || "evaluate", ...(input.invocationId ? { invocationId: input.invocationId } : {}), app: grant };
}

/**
 * An outside agent or program connected through the FirstMate API, acting as the person who made the connection
 * (docs/architecture/api-access.md). The grant only removes: a read-only scope refuses writes, and a restricted
 * operation is refused unless FirstMate staff opened it for the organization (both in `authorizeAction`). The grant
 * cannot be built from JSON, and a context that says `client` without one is refused.
 */
export function clientPublicationContext(auth: PlatformAuthContext, input: { connectionId: string; scope: ClientGrant["scope"]; restrictedOpen?: readonly string[]; mode?: "evaluate" | "command"; invocationId?: string }): PublicationContext {
  if (!input.connectionId || (input.scope !== "read" && input.scope !== "read_write")) throw badRequest("publication_grant_invalid", "A client grant names a connection and a scope.");
  const grant: ClientGrant = Object.freeze({ connectionId: input.connectionId, organizationId: auth.orgId, scope: input.scope, restrictedOpen: Object.freeze([...(input.restrictedOpen || [])]) });
  issuedClientGrants.add(grant);
  return { auth, organizationId: auth.orgId, branchId: auth.branchId, executionKind: "client", mode: input.mode || "evaluate", ...(input.invocationId ? { invocationId: input.invocationId } : {}), client: grant };
}

/** The issued client grant of a `client` context, or a refusal. */
export function requireClientGrant(ctx: PublicationContext): ClientGrant {
  const grant = ctx.client;
  if (!grant || !issuedClientGrants.has(grant) || ctx.executionKind !== "client" || !ctx.auth || grant.organizationId !== ctx.organizationId) throw forbidden("publication_client_grant_required", "A connected agent request needs its connection grant.");
  return grant;
}

export async function authorizePublication(ctx: PublicationContext, target: TargetRef, policy: AccessPolicy, operation: string): Promise<void> {
  if (ctx.executionKind === "app" || ctx.app) {
    const grant = ctx.app;
    if (!grant || !issuedAppGrants.has(grant) || ctx.executionKind !== "app" || !ctx.auth || grant.organizationId !== ctx.organizationId) throw forbidden("publication_app_grant_required", "A custom app request needs its app grant.");
    if (!grant.operations.includes(operation)) throw forbidden("publication_app_operation_denied", `This app has not declared ${operation}.`, { operation, app: grant.appId });
  }
  if (ctx.executionKind === "client" || ctx.client) requireClientGrant(ctx);
  if (!policy.scopes.includes(target.scope)) throw forbidden("publication_scope_denied", "This operation does not support the requested scope.");
  if (target.scope !== "global" && (!target.organizationId || target.organizationId !== ctx.organizationId)) throw forbidden("publication_tenant_denied", "The source belongs to another organization.");
  if (target.scope === "project" && !target.projectId) throw badRequest("publication_project_required", "A project target is required.");
  if (ctx.projectId && target.projectId && ctx.projectId !== target.projectId) throw forbidden("publication_project_denied", "The requested project is outside this execution context.");
  if (ctx.auth) {
    if (ctx.auth.orgId !== ctx.organizationId) throw forbidden("publication_tenant_denied", "The principal does not belong to this organization.");
    if (policy.app?.length && !hasAppAccess(ctx.auth, [...policy.app])) throw forbidden("publication_app_denied", "This app is not part of this person's app experience.");
    const resource = policy.departmentResource ? await policy.departmentResource(ctx, target) : null;
    if (policy.scopedPermissions && !policy.authorize && !policy.departmentResource) throw forbidden('publication_scope_authorizer_required', 'Scoped operations require a domain authorizer.');
    for (const permission of policy.permissions) {
      const permitted = resource ? hasResourcePermission(ctx.auth, permission, resource)
        : policy.scopedPermissions ? canUseScopedPermission(ctx.auth, permission) : hasPermission(ctx.auth, permission);
      if (!permitted) throw forbidden("publication_permission_denied", "This operation is not permitted for this user.");
    }
    for (const capability of policy.capabilities || []) if (!(await can(ctx.auth, capability))) throw forbidden("publication_capability_denied", "This feature is not available.");
  } else {
    const grant = ctx.system;
    if (!grant || !issuedGrants.has(grant) || grant.organizationId !== ctx.organizationId || grant.kind !== ctx.executionKind || !grant.operations.includes(operation) || !policy.systemKinds?.includes(grant.kind)) throw forbidden("publication_system_denied", "A trusted grant for this operation is required.");
    if (grant.projectId && target.scope === "project" && target.projectId !== grant.projectId) throw forbidden("publication_project_denied", "The requested project is outside the system grant.");
    for (const capability of policy.capabilities || []) if (!(await isCapabilityEnabled(ctx.organizationId, capability))) throw forbidden("publication_capability_denied", "This feature is not available.");
  }
  await policy.authorize?.(ctx, target);
}

/** Catalog discovery has no selected resource. This never authorizes data or an action. */
export async function authorizePublicationDiscovery(ctx: PublicationContext, target: TargetRef, policy: AccessPolicy, operation: string) {
  return authorizePublication(ctx, target, { ...policy, departmentResource: undefined, scopedPermissions: policy.scopedPermissions || !!policy.departmentResource, authorize: () => {} }, operation);
}
