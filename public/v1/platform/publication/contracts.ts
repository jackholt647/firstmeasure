import type { PlatformAuthContext } from "../auth.js";
import type { DepartmentResource } from '../../workforce/department-access.js';

/** Public, serializable contracts. Domain objects and credentials never cross this boundary. */
export type JsonSchema = Record<string, unknown>;
/**
 * `app` is an organization's custom app acting for the person viewing it (docs/architecture/app-studio.md).
 * `client` is an outside agent or program connected through the FirstMate API (docs/architecture/api-access.md).
 */
export type ExecutionKind = "api" | "work" | "agent" | "module" | "app" | "client";
export type Effect = "read" | "compute" | "write" | "external";
export type TargetScope = "global" | "organization" | "project";
export type TargetRef = {
  scope: TargetScope;
  organizationId?: string;
  branchId?: string;
  projectId?: string;
  id?: string;
};

export type SystemGrant = Readonly<{
  kind: ExecutionKind;
  organizationId: string;
  projectId?: string;
  operations: readonly string[];
}>;

export type PublicationContext = {
  auth: PlatformAuthContext | null;
  organizationId: string;
  branchId?: string;
  projectId?: string;
  executionKind: ExecutionKind;
  mode: "evaluate" | "command";
  invocationId?: string;
  /** One turn of an agent (one message from the person). A change that is asked about first is refused in the turn that asked. */
  turnId?: string;
  /** Internal derived-source authorization path; never accepted from client JSON. */
  dependencyPath?: readonly string[];
  /** Server-owned nesting limit for composed programmable consumers. */
  executionDepth?: number;
  /** Created only by trusted server code; never deserialize this from an HTTP/code payload. */
  system?: SystemGrant;
  /** A custom app's declared operations. Created only by `appPublicationContext`; it narrows `auth`, never widens it. */
  app?: AppGrant;
  /** An outside connection's grant. Created only by `clientPublicationContext`; it narrows `auth`, never widens it. */
  client?: ClientGrant;
};

/** What a custom app may ask for: the published operations its manifest declares, for one organization. */
export type AppGrant = Readonly<{ appId: string; organizationId: string; operations: readonly string[] }>;

/**
 * What an outside connection may do (docs/architecture/api-access.md): its scope, and the restricted operations its
 * organization has had opened by FirstMate staff. Everything else is the person's own authority.
 */
export type ClientGrant = Readonly<{ connectionId: string; organizationId: string; scope: "read" | "read_write"; restrictedOpen: readonly string[] }>;

export type AccessPolicy = {
  scopes: readonly TargetScope[];
  /**
   * The apps (docs/architecture/app-experience.md) this export or action
   * belongs to. When set, the person must be shown at least one of them.
   */
  app?: readonly string[];
  /** Entries are ANDed; each entry supports the platform's existing pipe-separated OR syntax. */
  permissions: readonly string[];
  capabilities?: readonly string[];
  systemKinds?: readonly ExecutionKind[];
  /** Resource/subject access checks in addition to organization and feature permissions. */
  authorize?: (ctx: PublicationContext, target: TargetRef) => Promise<void> | void;
  /** Server-owned record lookup. Never classify a resource using caller-supplied filter IDs. */
  departmentResource?: (ctx: PublicationContext, target: TargetRef) => Promise<DepartmentResource> | DepartmentResource;
  /** For collections: authorize/domain execution MUST apply scoped permission checks per returned record. */
  scopedPermissions?: boolean;
};

export type SourceRef = {
  provider: string;
  version?: string;
  export: string;
  target: TargetRef;
  args?: Record<string, unknown>;
  /** JSON pointer within the declared export, never a path into private domain storage. */
  path?: string;
  revision?: string;
};

export type SourceIdentity = SourceRef & { version: string; revision: string };
export type DataResult = {
  status: "ready";
  value: unknown;
  source: SourceIdentity;
  schemaVersion: string;
  capturedAt: string;
  provenance: Record<string, unknown>;
  /** Paths of fields the field rules left out of `value` (sensitive.ts): credentials for a connection, pay rates without payroll access. Absent when none were. */
  withheld?: string[];
} | {
  status: "missing" | "pending" | "denied" | "error";
  code: string;
  message: string;
};

/**
 * An operation version's promise to outside builders (docs/architecture/api-access.md, "Versions and deprecation").
 * `beta` (the default) may change; a `stable` version never changes incompatibly, and the committed catalog snapshot
 * (api-access/catalog.lock.json) holds it to that. A deprecated version keeps working until its sunset.
 */
export type Stability = "beta" | "stable";
export type Deprecation = {
  /** ISO date (YYYY-MM-DD) the version was deprecated. */
  since: string;
  /** ISO date after which the FirstMate API refuses the version. At least 6 months after `since` for a stable version. */
  sunset: string;
  /** The operation version to move to: `id@version`, or a bare version of the same operation. */
  replacement?: string;
  note?: string;
};
export type Lifecycle = { stability: Stability; deprecated?: Deprecation };

export type ActionRef = { action: string; version?: string; target: TargetRef };
export type InvocationOptions = {
  idempotencyKey?: string;
  expectedImplementation?: string;
};

export type BindingPolicy = "live" | "frozen";
export type DataBinding = { kind: "data"; policy: BindingPolicy; source: SourceRef; required?: boolean };
export type ActionBinding = { kind: "action"; policy: BindingPolicy; action: ActionRef };
export type CodeBinding = { kind: "code"; policy: BindingPolicy; moduleId: string; version?: string };
export type BindingDefinition = DataBinding | ActionBinding | CodeBinding;

export const objectSchema: JsonSchema = { type: "object", additionalProperties: true };
export const jsonValueSchema: JsonSchema = { type: ["object", "array", "string", "number", "boolean", "null"] };
