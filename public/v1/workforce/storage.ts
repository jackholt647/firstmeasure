import { randomBytes } from "node:crypto";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { existsSync } from 'node:fs';
import { isFirstMeasurePostgresEnabled, queryPostgres } from '../src/database/postgres.js';
import { companyCached, companyVersionTriggerSql } from '../platform/company-cache.js';
import { openSqlStore, ensureSqlColumn, type SqlStore } from "../platform/sql_store.js";

import { env } from "../src/config/env.js";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import { readDocument, upsertDocument } from "../platform/storage.js";
import { listScopeTemplates } from "../scopes/storage.js";

export type JsonObject = Record<string, unknown>;

const DATABASE_SCHEMA_VERSION = 3;
const DEFAULT_BRANCH_ID = "default";

let database: SqlStore | null = null;
let databasePath = "";

export const DEFAULT_WORKFORCE_TERMINOLOGY = {
  resource_group: { singular: "Crew", plural: "Crews" },
  resource_group_member: { singular: "Crew Member", plural: "Crew Members" },
  organization_connection: { singular: "Subcontractor", plural: "Subcontractors" }
};

export const DEFAULT_RESOURCE_GROUP_KINDS = [
  {
    id: "crew",
    name: "Crew",
    description: "An internal production team that can be assigned work as a unit."
  }
];

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function asArray(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function parseJson(value: unknown, fallback: unknown = {}) {
  try {
    return value ? JSON.parse(String(value)) : fallback;
  } catch {
    return fallback;
  }
}

function json(value: unknown) {
  return JSON.stringify(value ?? {});
}

function nowIso() {
  return new Date().toISOString();
}

function cleanId(value: unknown, label = "id") {
  const id = cleanText(value).toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (!id) throw badRequest(`invalid_${label}`, `${label} must contain at least one letter or number.`);
  return id;
}

function generatedId(prefix: string) {
  return `${prefix}_${randomBytes(9).toString("hex")}`;
}

function uniqueIds(value: unknown) {
  return [...new Set(asArray(value).map((item) => cleanId(item)).filter(Boolean))];
}

export async function assertCapabilityScopesExist(orgIdValue: string, branchIdsValue: unknown, scopeIdsValue: unknown) {
  const orgId = cleanId(orgIdValue, "organization_id");
  const scopeIds = uniqueIds(scopeIdsValue);
  if (!scopeIds.length) return scopeIds;
  const branchIds = uniqueIds(branchIdsValue);
  if (!branchIds.length) branchIds.push(DEFAULT_BRANCH_ID);
  const knownIds = new Set((await Promise.all(branchIds.map(async (branchId) => (await listScopeTemplates(orgId, branchId, {
    include_disabled: true,
    include_archived: true
  })).map((template) => cleanText(template.id))))).flat());
  const unknownIds = scopeIds.filter((scopeId) => !knownIds.has(scopeId));
  if (unknownIds.length) {
    throw badRequest("capability_scope_not_found", "Capability scopes must reference templates available to the resource's branch.", {
      scope_ids: unknownIds,
      branch_ids: branchIds
    });
  }
  return scopeIds;
}

function resolvedDatabasePath() {
  return path.resolve(process.cwd(), env.platformStorageRoot, "workforce.sqlite");
}

export async function closeWorkforceDatabase() {
  const current = database;
  database = null;
  databasePath = "";
  return (await current?.close());
}
export function getWorkforceDatabase() {
  const nextPath = resolvedDatabasePath();
  if (database && databasePath === nextPath) return database;
  void closeWorkforceDatabase();
  // Bump the version when a column is added: PostgreSQL runs initializeSchema again only when it rises.
  // 3: resource_group_membership_history (who was a member on which days), backfilled with today's members.
  database = openSqlStore({ id: "workforce", schemaVersion: 4, filename: nextPath, initialize: initializeSchema });
  databasePath = nextPath;
  return database;
}

async function initializeSchema(db: SqlStore) {
  (await db.exec(`
    CREATE TABLE IF NOT EXISTS workforce_configuration (
      organization_id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL DEFAULT 3,
      terminology_json TEXT NOT NULL DEFAULT '{}',
      resource_group_kinds_json TEXT NOT NULL DEFAULT '[]',
      organization_connection_types_json TEXT NOT NULL DEFAULT '[]',
      assignment_tags_json TEXT NOT NULL DEFAULT '[]',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS resource_groups (
      organization_id TEXT NOT NULL,
      id TEXT NOT NULL,
      branch_id TEXT NOT NULL DEFAULT 'default',
      name TEXT NOT NULL,
      kind_id TEXT NOT NULL DEFAULT 'crew',
      assignment_tags_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active',
      primary_member_user_id TEXT,
      attributes_json TEXT NOT NULL DEFAULT '{}',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      PRIMARY KEY (organization_id, id)
    );
    CREATE INDEX IF NOT EXISTS resource_groups_branch_idx
      ON resource_groups (organization_id, branch_id, status, name);

    CREATE TABLE IF NOT EXISTS resource_group_memberships (
      organization_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      is_lead INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      joined_role_ids_json TEXT NOT NULL DEFAULT '[]',
      joined_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (organization_id, group_id, user_id),
      FOREIGN KEY (organization_id, group_id)
        REFERENCES resource_groups (organization_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS resource_group_memberships_user_idx
      ON resource_group_memberships (organization_id, user_id, status);

    CREATE TABLE IF NOT EXISTS resource_group_capabilities (
      organization_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      scope_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (organization_id, group_id, scope_id),
      FOREIGN KEY (organization_id, group_id)
        REFERENCES resource_groups (organization_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS resource_group_capabilities_scope_idx
      ON resource_group_capabilities (organization_id, scope_id, group_id);

    CREATE TABLE IF NOT EXISTS organization_connections (
      organization_id TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      legal_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      relationship_type_ids_json TEXT NOT NULL DEFAULT '[]',
      contacts_json TEXT NOT NULL DEFAULT '[]',
      address_json TEXT NOT NULL DEFAULT '{}',
      payment_metadata_json TEXT NOT NULL DEFAULT '{}',
      linked_organization_id TEXT,
      link_status TEXT NOT NULL DEFAULT 'unlinked',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      PRIMARY KEY (organization_id, id)
    );
    CREATE INDEX IF NOT EXISTS organization_connections_status_idx
      ON organization_connections (organization_id, status, name);

    CREATE TABLE IF NOT EXISTS organization_connection_branches (
      organization_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (organization_id, connection_id, branch_id),
      FOREIGN KEY (organization_id, connection_id)
        REFERENCES organization_connections (organization_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS organization_connection_branches_branch_idx
      ON organization_connection_branches (organization_id, branch_id, connection_id);

    CREATE TABLE IF NOT EXISTS organization_connection_capabilities (
      organization_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      scope_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (organization_id, connection_id, scope_id),
      FOREIGN KEY (organization_id, connection_id)
        REFERENCES organization_connections (organization_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS organization_connection_capabilities_scope_idx
      ON organization_connection_capabilities (organization_id, scope_id, connection_id);
  `));
  // Older local databases predate resource-group archiving. CREATE TABLE IF
  // NOT EXISTS does not add newly introduced columns to those databases, which
  // caused archive requests to fail at runtime when setting archived_at.
  await ensureSqlColumn(db, "resource_groups", "archived_at", "TEXT");
  await ensureSqlColumn(db, "resource_groups", "kind_id", "TEXT NOT NULL DEFAULT 'crew'");
  await ensureSqlColumn(db, "resource_groups", "assignment_tags_json", "TEXT NOT NULL DEFAULT '[]'");
  await ensureSqlColumn(db, "workforce_configuration", "resource_group_kinds_json", "TEXT NOT NULL DEFAULT '[]'");
  await ensureSqlColumn(db, "workforce_configuration", "assignment_tags_json", "TEXT NOT NULL DEFAULT '[]'");
  await ensureSqlColumn(db, "workforce_configuration", "organization_connection_types_json", "TEXT NOT NULL DEFAULT '[]'");
  await ensureSqlColumn(db, "resource_group_memberships", "joined_role_ids_json", "TEXT NOT NULL DEFAULT '[]'");
  // Who was a member of a group on which days (`membersOfGroupOn`). A row covers active_from (inclusive, blank: since
  // always) to active_until (exclusive, blank: still a member). Members from before history was kept are "since always".
  await db.exec(`CREATE TABLE IF NOT EXISTS resource_group_membership_history (
      organization_id TEXT NOT NULL, group_id TEXT NOT NULL, user_id TEXT NOT NULL,
      active_from TEXT NOT NULL DEFAULT '', active_until TEXT NOT NULL DEFAULT '', recorded_at TEXT NOT NULL,
      PRIMARY KEY (organization_id, group_id, user_id, active_from)
    );
    CREATE INDEX IF NOT EXISTS resource_group_membership_history_group_idx ON resource_group_membership_history (organization_id, group_id);`);
  await db.prepare(`INSERT INTO resource_group_membership_history (organization_id, group_id, user_id, active_from, active_until, recorded_at)
    SELECT m.organization_id, m.group_id, m.user_id, '', '', ? FROM resource_group_memberships m
    WHERE m.status='active' AND NOT EXISTS (SELECT 1 FROM resource_group_membership_history h WHERE h.organization_id=m.organization_id AND h.group_id=m.group_id AND h.user_id=m.user_id)`).run(nowIso());
  await db.prepare("UPDATE workforce_configuration SET schema_version=? WHERE schema_version<?").run(DATABASE_SCHEMA_VERSION, DATABASE_SCHEMA_VERSION);
  // Extension schemas are part of the same atomic initialization, so no replica
  // can see a partially initialized staff/access database.
  await initializeWorkforceExtensions(db);
  // Writes to roles, groups, memberships and outside companies bump the organization's cache version (platform/company-cache.ts).
  if (db.isPostgres) await db.exec(companyVersionTriggerSql(["workforce_access_roles", "resource_groups", "resource_group_memberships",
    "organization_connections", "organization_connection_branches", "organization_connection_capabilities"]));
}

/** lockKey: the organization the work belongs to (see lockStore in platform/sql_store.ts). */
export async function withWorkforceTransaction<T>(operation: (db: SqlStore) => T | Promise<T>, lockKey: string) {
  return (await getWorkforceDatabase().transaction(operation, lockKey));
}

function mergedTerminology(value: unknown) {
  const input = asObject(value);
  const group = asObject(input.resource_group);
  const member = asObject(input.resource_group_member);
  const connection = asObject(input.organization_connection);
  return {
    resource_group: { ...DEFAULT_WORKFORCE_TERMINOLOGY.resource_group, ...group },
    resource_group_member: { ...DEFAULT_WORKFORCE_TERMINOLOGY.resource_group_member, ...member },
    organization_connection: { ...DEFAULT_WORKFORCE_TERMINOLOGY.organization_connection, ...connection }
  };
}

function normalizedDefinitions(value: unknown, defaults: JsonObject[] = []) {
  const byId = new Map<string, JsonObject>();
  for (const definitionValue of [...defaults, ...asArray(value).map(asObject)]) {
    const definition = asObject(definitionValue);
    const id = cleanId(definition.id || definition.key || definition.name, "definition_id");
    byId.set(id, {
      ...byId.get(id),
      ...definition,
      id,
      name: cleanText(definition.name || definition.label || id) || id,
      description: cleanText(definition.description),
      status: cleanText(definition.status || "active") === "archived" ? "archived" : "active"
    });
  }
  return [...byId.values()];
}

const roleIds = (value: unknown) => [...new Set(asArray(value).map((item) => cleanText(item).toLowerCase()).filter(Boolean))];

/**
 * The organization's group types. A group has exactly one, its `kind_id`. A type carries `member_role_ids`: the access
 * roles a user is given when they join a group of that type (see `grantGroupTypeRolesOnJoin`).
 */
function resourceGroupKinds(value: unknown) {
  return normalizedDefinitions(value, DEFAULT_RESOURCE_GROUP_KINDS).map((definition): JsonObject => ({ ...definition, member_role_ids: roleIds(definition.member_role_ids) }));
}

/** The organization's company types: what an outside company does for it. A company can have several. Same shape as a group type, with no defaults. */
function organizationConnectionTypes(value: unknown) {
  return normalizedDefinitions(value);
}

function assignmentTagDefinitions(value: unknown) {
  return normalizedDefinitions(value);
}

async function ensureWorkforceDefaults(orgIdValue: string) {
  const orgId = cleanId(orgIdValue, "organization_id");
  const db = getWorkforceDatabase();
  const now = nowIso();
  (await db.prepare(`INSERT INTO workforce_configuration
    (organization_id, schema_version, terminology_json, resource_group_kinds_json, assignment_tags_json, revision, created_at, updated_at)
    VALUES (?, ?, ?, ?, '[]', 1, ?, ?) ON CONFLICT DO NOTHING`)
    .run(orgId, DATABASE_SCHEMA_VERSION, json(DEFAULT_WORKFORCE_TERMINOLOGY), json(DEFAULT_RESOURCE_GROUP_KINDS), now, now));
}

function configurationView(rowValue: unknown) {
  const row = asObject(rowValue);
  return {
    schema_version: Number(row.schema_version || DATABASE_SCHEMA_VERSION),
    organization_id: cleanText(row.organization_id),
    terminology: mergedTerminology(parseJson(row.terminology_json)),
    resource_group_kinds: resourceGroupKinds(parseJson(row.resource_group_kinds_json, [])),
    organization_connection_types: organizationConnectionTypes(parseJson(row.organization_connection_types_json, [])),
    assignment_tags: assignmentTagDefinitions(parseJson(row.assignment_tags_json, [])),
    revision: Number(row.revision || 1),
    created_at: cleanText(row.created_at),
    updated_at: cleanText(row.updated_at)
  };
}

export async function readResourceGroupKinds(orgId:string){
  const row=await getWorkforceDatabase().prepare('SELECT resource_group_kinds_json FROM workforce_configuration WHERE organization_id = ?').get(cleanId(orgId,'organization_id'));
  return resourceGroupKinds(parseJson(asObject(row).resource_group_kinds_json,[]));
}

export async function readWorkforceConfiguration(orgId: string) {
  (await ensureWorkforceDefaults(orgId));
  return configurationView((await getWorkforceDatabase().prepare("SELECT * FROM workforce_configuration WHERE organization_id = ?").get(cleanId(orgId, "organization_id"))));
}

/** Display-only compatibility read. Unlike configuration setup, never seeds a row. */
export async function readWorkforceTerminology(orgId:string) {
  const organizationId=cleanId(orgId,'organization_id');
  if(isFirstMeasurePostgresEnabled()){
    try{
      const result=await queryPostgres('SELECT terminology_json FROM workforce_configuration WHERE organization_id = $1',[organizationId]);
      return asObject(parseJson(asObject(result.rows[0]).terminology_json));
    }catch(error:any){if(error.code==='42P01')return {};throw error;}
  }
  const filename=resolvedDatabasePath();
  if(!existsSync(filename))return {};
  // Do not initialize a store or leave another application's database open.
  const reader=new DatabaseSync(filename,{readOnly:true});
  try{
    if(!reader.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workforce_configuration'").get())return {};
    const row=reader.prepare('SELECT terminology_json FROM workforce_configuration WHERE organization_id = ?').get(organizationId);
    return asObject(parseJson(asObject(row).terminology_json));
  }finally{reader.close();}
}

export async function assertResourceGroupKindExists(orgIdValue: string, kindIdValue: unknown) {
  const kindId = cleanId(kindIdValue || "crew", "resource_group_kind_id");
  const configuration = (await readWorkforceConfiguration(cleanId(orgIdValue, "organization_id")));
  const known = asArray(configuration.resource_group_kinds).map(asObject)
    .some((definition) => cleanText(definition.id) === kindId && cleanText(definition.status || "active") !== "archived");
  if (!known) throw badRequest("resource_group_kind_not_found", `Resource group kind '${kindId}' is not active for this organization.`);
  return kindId;
}

/**
 * The organization's group types, company types and tag list, without creating the configuration row the way
 * `readWorkforceConfiguration` does. For published reads, which must not write. `revision` is 0 until the first save.
 */
export async function readWorkforceDefinitions(orgIdValue: string) {
  const row = asObject(await getWorkforceDatabase().prepare("SELECT resource_group_kinds_json, organization_connection_types_json, assignment_tags_json, revision FROM workforce_configuration WHERE organization_id = ?").get(cleanId(orgIdValue, "organization_id")));
  return {
    resource_group_kinds: resourceGroupKinds(parseJson(row.resource_group_kinds_json, [])),
    organization_connection_types: organizationConnectionTypes(parseJson(row.organization_connection_types_json, [])),
    assignment_tags: assignmentTagDefinitions(parseJson(row.assignment_tags_json, [])),
    revision: Number(row.revision || 0)
  };
}

/** The names of the organization's access roles as they are stored, without seeding the default roles the way `listAccessRoles` does. Reads only. */
export async function readAccessRoleNames(orgIdValue: string) {
  return (await getWorkforceDatabase().prepare("SELECT id, name, status FROM workforce_access_roles WHERE organization_id = ? ORDER BY id ASC").all(cleanId(orgIdValue, "organization_id")))
    .map((row) => ({ id: cleanText(row.id), name: cleanText(row.name), status: cleanText(row.status) === "archived" ? "archived" : "active" }));
}

/**
 * Sets the access roles a user is given on joining a group of this type. Kept apart from `saveWorkforceConfiguration`,
 * which never changes them, because choosing roles is permission administration and the rest of the configuration is
 * not. The caller authorizes and checks that the roles exist.
 */
export async function setResourceGroupKindMemberRoles(orgIdValue: string, kindIdValue: unknown, roleIdsValue: unknown) {
  const orgId = cleanId(orgIdValue, "organization_id"), kindId = cleanId(kindIdValue, "resource_group_kind_id");
  (await ensureWorkforceDefaults(orgId));
  return (await withWorkforceTransaction(async (db) => {
    const current = configurationView((await db.prepare("SELECT * FROM workforce_configuration WHERE organization_id = ?").get(orgId)));
    if (!current.resource_group_kinds.some((definition) => cleanText(definition.id) === kindId)) throw badRequest("resource_group_kind_not_found", `Resource group kind '${kindId}' does not exist for this organization.`);
    const kinds = current.resource_group_kinds.map((definition) => (cleanText(definition.id) === kindId ? { ...definition, member_role_ids: roleIds(roleIdsValue) } : definition));
    (await db.prepare("UPDATE workforce_configuration SET resource_group_kinds_json=?, revision=revision+1, updated_at=? WHERE organization_id=?").run(json(kinds), nowIso(), orgId));
    return configurationView((await db.prepare("SELECT * FROM workforce_configuration WHERE organization_id = ?").get(orgId)));
  }, orgId));
}

/**
 * Groups of users with their active members, read in two queries and without touching user documents or seeding the
 * configuration. Reads only. Pass `id` for one group; archived groups are included only when asked for.
 */
export async function listResourceGroupRows(orgIdValue: string, options: { id?: string; include_archived?: boolean } = {}) {
  const orgId = cleanId(orgIdValue, "organization_id"), db = getWorkforceDatabase();
  const groupId = options.id ? cleanId(options.id, "resource_group_id") : "";
  const rows = await db.prepare(`SELECT * FROM resource_groups WHERE organization_id=?${groupId ? " AND id=?" : ""}${options.include_archived ? "" : " AND status <> 'archived'"} ORDER BY name ASC, id ASC`)
    .all(...(groupId ? [orgId, groupId] : [orgId]));
  if (!rows.length) return [];
  const memberships = await db.prepare(`SELECT group_id, user_id, role, is_lead FROM resource_group_memberships
    WHERE organization_id=? AND status='active'${groupId ? " AND group_id=?" : ""} ORDER BY is_lead DESC, joined_at ASC, user_id ASC`).all(...(groupId ? [orgId, groupId] : [orgId]));
  const capabilities = await db.prepare(`SELECT group_id, scope_id FROM resource_group_capabilities
    WHERE organization_id=?${groupId ? " AND group_id=?" : ""} ORDER BY scope_id ASC`).all(...(groupId ? [orgId, groupId] : [orgId]));
  return rows.map((row) => {
    const group = groupRowView(row);
    return { ...group,
      members: memberships.filter((member) => cleanText(member.group_id) === group.id)
        .map((member) => ({ user_id: cleanText(member.user_id), role: cleanText(member.role || "member"), is_lead: Number(member.is_lead || 0) === 1 })),
      capability_scope_ids: capabilities.filter((capability) => cleanText(capability.group_id) === group.id).map((capability) => cleanText(capability.scope_id)) };
  });
}

export async function assertAssignmentTagsExist(orgIdValue: string, tagIdsValue: unknown) {
  const tagIds = uniqueIds(tagIdsValue);
  if (!tagIds.length) return tagIds;
  const configuration = (await readWorkforceConfiguration(cleanId(orgIdValue, "organization_id")));
  const known = new Set(asArray(configuration.assignment_tags).map(asObject)
    .filter((definition) => cleanText(definition.status || "active") !== "archived")
    .map((definition) => cleanText(definition.id)));
  const missing = tagIds.filter((tagId) => !known.has(tagId));
  if (missing.length) {
    throw badRequest("assignment_tag_not_found", "Assignment tags must reference active workforce tag definitions.", {
      tag_ids: missing
    });
  }
  return tagIds;
}

export async function saveWorkforceConfiguration(orgIdValue: string, inputValue: JsonObject) {
  const orgId = cleanId(orgIdValue, "organization_id");
  (await ensureWorkforceDefaults(orgId));
  return (await withWorkforceTransaction(async (db) => {
    const current = configurationView((await db.prepare("SELECT * FROM workforce_configuration WHERE organization_id = ?").get(orgId)));
    const expectedRevision = Number(inputValue.expected_revision || 0);
    if (!expectedRevision || expectedRevision !== current.revision) {
      throw conflict("workforce_configuration_revision_conflict", "Workforce configuration revision does not match.", { current_revision: current.revision });
    }
    const currentTerminology = asObject(current.terminology);
    const terminologyPatch = asObject(inputValue.terminology);
    const terminology = mergedTerminology({
      ...currentTerminology,
      ...terminologyPatch,
      resource_group: { ...asObject(currentTerminology.resource_group), ...asObject(terminologyPatch.resource_group) },
      resource_group_member: { ...asObject(currentTerminology.resource_group_member), ...asObject(terminologyPatch.resource_group_member) },
      organization_connection: { ...asObject(currentTerminology.organization_connection), ...asObject(terminologyPatch.organization_connection) }
    });
    // The roles a type gives on joining are permission administration: this save keeps them as they are (`setResourceGroupKindMemberRoles`).
    const kinds = Object.prototype.hasOwnProperty.call(inputValue, "resource_group_kinds")
      ? resourceGroupKinds([...asArray(current.resource_group_kinds), ...asArray(inputValue.resource_group_kinds).map(asObject).map(({ member_role_ids: _kept, ...definition }) => definition)])
      : current.resource_group_kinds;
    const connectionTypes = Object.prototype.hasOwnProperty.call(inputValue, "organization_connection_types")
      ? organizationConnectionTypes([...asArray(current.organization_connection_types), ...asArray(inputValue.organization_connection_types)])
      : current.organization_connection_types;
    const tags = Object.prototype.hasOwnProperty.call(inputValue, "assignment_tags")
      ? assignmentTagDefinitions([...asArray(current.assignment_tags), ...asArray(inputValue.assignment_tags)])
      : current.assignment_tags;
    (await db.prepare(`UPDATE workforce_configuration SET terminology_json=?, resource_group_kinds_json=?, organization_connection_types_json=?, assignment_tags_json=?,
      revision=revision+1, updated_at=? WHERE organization_id=?`)
      .run(json(terminology), json(kinds), json(connectionTypes), json(tags), nowIso(), orgId));
    return configurationView((await db.prepare("SELECT * FROM workforce_configuration WHERE organization_id = ?").get(orgId)));
  }, orgId));
}

function platformUserSummary(documentValue: unknown) {
  const document = asObject(documentValue);
  const data = asObject(document.data);
  return {
    id: cleanText(document.id),
    name: cleanText(data.name || data.email || document.id),
    email: cleanText(data.email).toLowerCase(),
    phone: cleanText(data.phone),
    status: cleanText(data.status || "active"),
    branch_id: cleanText(data.branch_id || DEFAULT_BRANCH_ID),
    assignment_role_ids: uniqueIds(data.assignment_role_ids || data.roles),
    revision: Number(document.revision || 0)
  };
}

export async function requireActiveOrganizationUser(orgIdValue: string, userIdValue: string) {
  const orgId = cleanId(orgIdValue, "organization_id");
  const userId = cleanId(userIdValue, "user_id");
  const document = await readDocument(orgId, "users", userId).catch(() => null);
  if (!document) throw badRequest("resource_group_user_not_found", `Organization user '${userId}' does not exist.`);
  const user = platformUserSummary(document);
  if (user.status === "disabled") throw badRequest("resource_group_user_disabled", `Organization user '${userId}' is disabled.`);
  return user;
}

function normalizedGroupMembers(input: JsonObject) {
  const rows: JsonObject[] = Array.isArray(input.members)
    ? input.members.map(asObject)
    : Array.isArray(input.member_user_ids)
      ? input.member_user_ids.map((userId) => ({ user_id: userId } as JsonObject))
      : [];
  const byUserId = new Map<string, JsonObject>();
  for (const row of rows) {
    const userId = cleanId(row.user_id || row.id, "user_id");
    byUserId.set(userId, {
      user_id: userId,
      role: cleanText(row.role || row.role_id || "member") || "member",
      is_lead: row.is_lead === true,
      status: cleanText(row.status || "active") === "inactive" ? "inactive" : "active"
    });
  }
  const primary = cleanText(input.primary_member_user_id);
  if (primary) {
    const primaryId = cleanId(primary, "user_id");
    if (!byUserId.has(primaryId)) {
      throw badRequest("resource_group_primary_not_member", "The primary member must be included in the resource group membership list.");
    }
    for (const [userId, row] of byUserId) row.is_lead = userId === primaryId;
  } else {
    const leads = [...byUserId.values()].filter((row) => row.is_lead === true);
    if (leads.length > 1) throw badRequest("resource_group_multiple_leads", "A resource group can have only one lead member.");
  }
  return [...byUserId.values()];
}

/**
 * The branches a group belongs to: its own `branch_id` (the branch it was made in, which picks its settings) and any
 * others saved in `metadata.branch_ids`. Always at least one. See docs/architecture/branches.md.
 */
export function groupBranchIds(group: { branch_id?: unknown; metadata?: unknown }) {
  const primary = cleanText(group.branch_id) || DEFAULT_BRANCH_ID;
  return [...new Set([primary, ...asArray(asObject(group.metadata).branch_ids).map((id) => cleanText(id)).filter(Boolean)])];
}

function groupRowView(rowValue: unknown) {
  const row = asObject(rowValue);
  return {
    id: cleanText(row.id),
    organization_id: cleanText(row.organization_id),
    branch_id: cleanText(row.branch_id || DEFAULT_BRANCH_ID),
    branch_ids: groupBranchIds({ branch_id: row.branch_id, metadata: parseJson(row.metadata_json) }),
    name: cleanText(row.name),
    kind_id: cleanText(row.kind_id || "crew"),
    assignment_tag_ids: uniqueIds(parseJson(row.assignment_tags_json, [])),
    status: cleanText(row.status || "active"),
    primary_member_user_id: cleanText(row.primary_member_user_id),
    attributes: asObject(parseJson(row.attributes_json)),
    metadata: asObject(parseJson(row.metadata_json)),
    revision: Number(row.revision || 1),
    created_at: cleanText(row.created_at),
    updated_at: cleanText(row.updated_at),
    archived_at: cleanText(row.archived_at)
  };
}

async function groupMembershipRows(orgId: string, groupId: string) {
  return (await getWorkforceDatabase().prepare(`SELECT user_id, role, is_lead, status, joined_role_ids_json, joined_at, updated_at
    FROM resource_group_memberships WHERE organization_id=? AND group_id=? ORDER BY is_lead DESC, joined_at ASC`)
    .all(orgId, groupId)).map((rowValue) => {
      const row = asObject(rowValue);
      return {
        user_id: cleanText(row.user_id),
        role: cleanText(row.role || "member"),
        is_lead: Number(row.is_lead || 0) === 1,
        status: cleanText(row.status || "active"),
        // The access roles this person was given because they joined this group (the group type's `member_role_ids`).
        joined_role_ids: roleIds(parseJson(row.joined_role_ids_json, [])),
        joined_at: cleanText(row.joined_at),
        updated_at: cleanText(row.updated_at)
      };
    });
}

export type MemberRoleGrant = { user_id: string; role_ids: string[]; error: string };
/**
 * Permission defaults live on the group TYPE. When a user becomes an active member of a group, the access roles its
 * type names (`member_role_ids`) are added to the user, where permissions are stored. A role the user already has is
 * left alone, and nothing is ever taken away here: leaving a group removes no role.
 *
 * A saved `access_role_ids` list is authoritative, so for a user who has none saved yet the roles they resolve to today
 * are written with the new ones; otherwise saving the list would take their inferred role away. The roles added are
 * recorded on the membership (`joined_role_ids`), so it can be told that they came from joining.
 *
 * Runs after the membership is saved. A user whose roles could not be written is reported, and the membership stands.
 */
async function grantGroupTypeRolesOnJoin(orgId: string, groupId: string, kindId: string, userIds: string[]): Promise<MemberRoleGrant[]> {
  if (!userIds.length) return [];
  const definition = (await readWorkforceDefinitions(orgId)).resource_group_kinds.find((entry) => cleanText(entry.id) === kindId);
  const wanted = roleIds(definition?.member_role_ids);
  if (!wanted.length) return [];
  const access = await import("./access.js");
  const active = new Set((await access.listAccessRoles(orgId)).map((role) => cleanText(role.id)));
  const granted = wanted.filter((roleId) => active.has(roleId));
  if (!granted.length) return [];
  const grants: MemberRoleGrant[] = [];
  for (const userId of userIds) {
    try {
      const document = await readDocument(orgId, "users", userId);
      const data = asObject(document.data);
      const current = Object.prototype.hasOwnProperty.call(data, "access_role_ids")
        ? roleIds(data.access_role_ids)
        : (await access.resolveAccessProfile(orgId, document)).access_role_ids.map((roleId) => cleanText(roleId));
      const added = granted.filter((roleId) => !current.includes(roleId));
      if (added.length) {
        await upsertDocument(orgId, "users", { id: userId, data: { access_role_ids: [...current, ...added] }, metadata: { workforce_profile_updated_at: nowIso() } }, { replace: false });
        (await getWorkforceDatabase().prepare("UPDATE resource_group_memberships SET joined_role_ids_json=? WHERE organization_id=? AND group_id=? AND user_id=?").run(json(added), orgId, groupId, userId));
      }
      grants.push({ user_id: userId, role_ids: added, error: "" });
    } catch (error) {
      grants.push({ user_id: userId, role_ids: [], error: error instanceof Error ? error.message : "The roles could not be added." });
    }
  }
  return grants;
}
const activeMemberIds = (members: unknown) => asArray(members).map(asObject).filter((member) => cleanText(member.status || "active") === "active").map((member) => cleanText(member.user_id));

async function groupCapabilityIds(orgId: string, groupId: string) {
  return (await getWorkforceDatabase().prepare(`SELECT scope_id FROM resource_group_capabilities
    WHERE organization_id=? AND group_id=? ORDER BY scope_id ASC`).all(orgId, groupId))
    .map((row) => cleanText(asObject(row).scope_id));
}

export async function resourceGroupRecordExists(orgIdValue: string, groupIdValue: string) {
  const row = (await getWorkforceDatabase().prepare("SELECT 1 AS found FROM resource_groups WHERE organization_id=? AND id=?")
    .get(cleanId(orgIdValue, "organization_id"), cleanId(groupIdValue, "resource_group_id")));
  return !!row;
}

export async function organizationConnectionRecordExists(orgIdValue: string, connectionIdValue: string) {
  const row = (await getWorkforceDatabase().prepare("SELECT 1 AS found FROM organization_connections WHERE organization_id=? AND id=?")
    .get(cleanId(orgIdValue, "organization_id"), cleanId(connectionIdValue, "connection_id")));
  return !!row;
}

export async function readResourceGroup(orgIdValue: string, groupIdValue: string) {
  const orgId = cleanId(orgIdValue, "organization_id");
  const groupId = cleanId(groupIdValue, "resource_group_id");
  (await ensureWorkforceDefaults(orgId));
  const row = (await getWorkforceDatabase().prepare("SELECT * FROM resource_groups WHERE organization_id=? AND id=?").get(orgId, groupId));
  if (!row) throw notFound("resource_group_not_found", "Resource group was not found.");
  const group = groupRowView(row);
  const memberships = (await groupMembershipRows(orgId, groupId));
  const members = await Promise.all(memberships.map(async (membership) => {
    const document = await readDocument(orgId, "users", membership.user_id).catch(() => null);
    const user = document ? platformUserSummary(document) : { id: membership.user_id, name: membership.user_id, email: "", phone: "", status: "missing", branch_id: "", assignment_role_ids: [], revision: 0 };
    return { ...membership, user };
  }));
  const capabilityScopeIds = (await groupCapabilityIds(orgId, groupId));
  return {
    ...group,
    members,
    capability_scope_ids: capabilityScopeIds,
    project_types: capabilityScopeIds
  };
}

export async function listResourceGroups(orgIdValue: string, options: JsonObject = {}) {
  const orgId = cleanId(orgIdValue, "organization_id");
  (await ensureWorkforceDefaults(orgId));
  const conditions = ["organization_id = ?"];
  const params: SQLInputValue[] = [orgId];
  // A group belongs to its own branch and any others it was given (groupBranchIds); a branch filter matches any of them.
  const branchFilter = uniqueIds(Array.isArray(options.branch_ids) ? options.branch_ids : [options.branch_id || options.branchId].filter(Boolean));
  const scopeId = cleanText(options.scope_template_id || options.capability_scope_id);
  if (options.include_archived !== true && cleanText(options.include_archived) !== "1") conditions.push("status <> 'archived'");
  if (scopeId) {
    conditions.push(`EXISTS (SELECT 1 FROM resource_group_capabilities c
      WHERE c.organization_id=resource_groups.organization_id AND c.group_id=resource_groups.id AND c.scope_id=?)`);
    params.push(cleanId(scopeId, "scope_id"));
  }
  const rows = (await getWorkforceDatabase().prepare(`SELECT * FROM resource_groups WHERE ${conditions.join(" AND ")} ORDER BY name ASC`).all(...params));
  const groups = await Promise.all(rows.map((row) => readResourceGroup(orgId, cleanText(asObject(row).id))));
  const kindIds = uniqueIds(options.group_kind_ids || options.kind_ids || [options.group_kind_id || options.kind_id].filter(Boolean));
  const tagIds = uniqueIds(options.assignment_tag_ids || options.tag_ids);
  return groups
    .filter((group) => !branchFilter.length || asArray(group.branch_ids).some((id) => branchFilter.includes(cleanText(id))))
    .filter((group) => !kindIds.length || kindIds.includes(cleanText(group.kind_id)))
    .filter((group) => !tagIds.length || tagIds.every((tagId) => uniqueIds(group.assignment_tag_ids).includes(tagId)));
}

async function validateGroupMembers(orgId: string, members: JsonObject[]) {
  await Promise.all(members.filter((member) => cleanText(member.status || "active") === "active")
    .map((member) => requireActiveOrganizationUser(orgId, cleanText(member.user_id))));
}

/**
 * Brings a group's membership history in line with its members as they are now, inside the write that changed them:
 * an active member with no open row joined today; an open row whose member is no longer active ends today. A member
 * whose history has no rows at all and who is active is a member from today. Runs any number of times.
 */
/** A join or leave date given with a member change: a past or today's YYYY-MM-DD; anything else is today. */
function membershipDay(value: unknown) {
  const day = cleanText(value), today = nowIso().slice(0, 10);
  if (!day) return today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(`${day}T00:00:00.000Z`))) throw badRequest("membership_day_invalid", "Give the day as YYYY-MM-DD.");
  if (day > today) throw badRequest("membership_day_future", "A member joins or leaves today or on a past day.");
  return day;
}
async function recordMembershipChanges(db: SqlStore, orgId: string, groupId: string, on = nowIso().slice(0, 10)) {
  const active = new Set((await db.prepare("SELECT user_id FROM resource_group_memberships WHERE organization_id=? AND group_id=? AND status='active'").all(orgId, groupId)).map((row) => cleanText(asObject(row).user_id)));
  const open = (await db.prepare("SELECT user_id, active_from FROM resource_group_membership_history WHERE organization_id=? AND group_id=? AND active_until=''").all(orgId, groupId)).map(asObject);
  const now = nowIso();
  for (const row of open) {
    if (active.has(cleanText(row.user_id))) continue;
    // Left on the day they joined: the row covered no day at all.
    if (cleanText(row.active_from) === on) await db.prepare("DELETE FROM resource_group_membership_history WHERE organization_id=? AND group_id=? AND user_id=? AND active_from=?").run(orgId, groupId, cleanText(row.user_id), on);
    else await db.prepare("UPDATE resource_group_membership_history SET active_until=?, recorded_at=? WHERE organization_id=? AND group_id=? AND user_id=? AND active_from=?").run(on, now, orgId, groupId, cleanText(row.user_id), cleanText(row.active_from));
  }
  const openIds = new Set(open.map((row) => cleanText(row.user_id)));
  for (const userId of active) if (!openIds.has(userId)) {
    await db.prepare(`INSERT INTO resource_group_membership_history (organization_id, group_id, user_id, active_from, active_until, recorded_at) VALUES (?, ?, ?, ?, '', ?)
      ON CONFLICT(organization_id, group_id, user_id, active_from) DO UPDATE SET active_until='', recorded_at=excluded.recorded_at`).run(orgId, groupId, userId, on, now);
  }
}
/** Who was an active member of a group on a day (YYYY-MM-DD), from its membership history. Sorted user ids. Reads only. */
export async function membersOfGroupOn(orgIdValue: string, groupIdValue: string, day: string) {
  const orgId = cleanId(orgIdValue, "organization_id"), groupId = cleanId(groupIdValue, "resource_group_id");
  const rows = (await getWorkforceDatabase().prepare("SELECT user_id, active_from, active_until FROM resource_group_membership_history WHERE organization_id=? AND group_id=?").all(orgId, groupId)).map(asObject);
  return [...new Set(rows.filter((row) => cleanText(row.active_from) <= day && (!cleanText(row.active_until) || day < cleanText(row.active_until))).map((row) => cleanText(row.user_id)))].sort();
}
/** A group's membership history: each stretch a person was a member, oldest first. Reads only. */
export async function groupMembershipHistory(orgIdValue: string, groupIdValue: string) {
  const orgId = cleanId(orgIdValue, "organization_id"), groupId = cleanId(groupIdValue, "resource_group_id");
  return (await getWorkforceDatabase().prepare("SELECT user_id, active_from, active_until, recorded_at FROM resource_group_membership_history WHERE organization_id=? AND group_id=? ORDER BY active_from, user_id").all(orgId, groupId))
    .map(asObject).map((row) => ({ user_id: cleanText(row.user_id), active_from: cleanText(row.active_from), active_until: cleanText(row.active_until), recorded_at: cleanText(row.recorded_at) }));
}

async function replaceGroupMembers(db: SqlStore, orgId: string, groupId: string, members: JsonObject[]) {
  const existing = new Map((await db.prepare(`SELECT user_id, joined_at, joined_role_ids_json FROM resource_group_memberships
    WHERE organization_id=? AND group_id=?`).all(orgId, groupId)).map((row) => [cleanText(asObject(row).user_id), asObject(row)]));
  (await db.prepare("DELETE FROM resource_group_memberships WHERE organization_id=? AND group_id=?").run(orgId, groupId));
  const now = nowIso();
  const insert = db.prepare(`INSERT INTO resource_group_memberships
    (organization_id, group_id, user_id, role, is_lead, status, joined_role_ids_json, joined_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const member of members) {
    const userId = cleanId(member.user_id, "user_id");
    (await insert.run(orgId, groupId, userId, cleanText(member.role || "member"), member.is_lead === true ? 1 : 0,
      cleanText(member.status || "active"), cleanText(existing.get(userId)?.joined_role_ids_json) || "[]", cleanText(existing.get(userId)?.joined_at) || now, now));
  }
  await recordMembershipChanges(db, orgId, groupId);
}

async function replaceGroupCapabilities(db: SqlStore, orgId: string, groupId: string, scopeIds: string[]) {
  (await db.prepare("DELETE FROM resource_group_capabilities WHERE organization_id=? AND group_id=?").run(orgId, groupId));
  const insert = db.prepare(`INSERT INTO resource_group_capabilities (organization_id, group_id, scope_id, created_at)
    VALUES (?, ?, ?, ?)`);
  const now = nowIso();
  for (const scopeId of scopeIds) (await insert.run(orgId, groupId, scopeId, now));
}

export async function createResourceGroup(orgIdValue: string, input: JsonObject) {
  const orgId = cleanId(orgIdValue, "organization_id");
  (await ensureWorkforceDefaults(orgId));
  const groupId = input.id ? cleanId(input.id, "resource_group_id") : generatedId("resource_group");
  const branchId = cleanId(input.branch_id || DEFAULT_BRANCH_ID, "branch_id");
  const kindId = (await assertResourceGroupKindExists(orgId, input.kind_id || input.group_kind_id || "crew"));
  const assignmentTagIds = (await assertAssignmentTagsExist(orgId, input.assignment_tag_ids || input.tag_ids || input.tags));
  const members = normalizedGroupMembers(input);
  const primaryMemberUserId = cleanText(members.find((member) => member.is_lead === true)?.user_id);
  await validateGroupMembers(orgId, members);
  const capabilities = (await assertCapabilityScopesExist(orgId, [branchId], input.capability_scope_ids || input.project_types));
  const now = nowIso();
  try {
    (await withWorkforceTransaction(async (db) => {
      (await db.prepare(`INSERT INTO resource_groups
        (organization_id, id, branch_id, name, kind_id, assignment_tags_json, status, primary_member_user_id,
         attributes_json, metadata_json, revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
        .run(orgId, groupId, branchId, cleanText(input.name), kindId, json(assignmentTagIds), cleanText(input.status || "active"),
          primaryMemberUserId || null, json(asObject(input.attributes)), json(asObject(input.metadata)), now, now));
      (await replaceGroupMembers(db, orgId, groupId, members));
      (await replaceGroupCapabilities(db, orgId, groupId, capabilities));
    }, orgId));
  } catch (error) {
    if (String(error).includes("UNIQUE constraint failed")) throw conflict("resource_group_exists", `Resource group '${groupId}' already exists.`);
    throw error;
  }
  // A group's type is recorded with the day it held it (pay coverage, docs/architecture/pay-rules.md).
  await (await import("../assignees/base.js")).noteAssigneeTypes(orgId, { type: "resource_group", id: groupId }).catch(() => undefined);
  // Everyone a group is created with joins it.
  const memberRoleGrants = cleanText(input.status || "active") === "active" ? await grantGroupTypeRolesOnJoin(orgId, groupId, kindId, activeMemberIds(members)) : [];
  return { ...(await readResourceGroup(orgId, groupId)), member_role_grants: memberRoleGrants };
}

export async function patchResourceGroup(orgIdValue: string, groupIdValue: string, input: JsonObject) {
  const orgId = cleanId(orgIdValue, "organization_id");
  const groupId = cleanId(groupIdValue, "resource_group_id");
  const current = await readResourceGroup(orgId, groupId);
  if (Number(input.expected_revision || 0) !== Number(current.revision || 0)) {
    throw conflict("resource_group_revision_conflict", "Resource group revision does not match.", { current_revision: current.revision });
  }
  const hasMembers = Object.prototype.hasOwnProperty.call(input, "members") || Object.prototype.hasOwnProperty.call(input, "member_user_ids");
  const members = hasMembers ? normalizedGroupMembers(input) : [];
  if (hasMembers) await validateGroupMembers(orgId, members);
  const hasCapabilities = Object.prototype.hasOwnProperty.call(input, "capability_scope_ids") || Object.prototype.hasOwnProperty.call(input, "project_types");
  const nextKindId = Object.prototype.hasOwnProperty.call(input, "kind_id") || Object.prototype.hasOwnProperty.call(input, "group_kind_id")
    ? (await assertResourceGroupKindExists(orgId, input.kind_id || input.group_kind_id))
    : cleanText(current.kind_id || "crew");
  const nextAssignmentTagIds = Object.prototype.hasOwnProperty.call(input, "assignment_tag_ids")
    || Object.prototype.hasOwnProperty.call(input, "tag_ids")
    || Object.prototype.hasOwnProperty.call(input, "tags")
    ? (await assertAssignmentTagsExist(orgId, input.assignment_tag_ids || input.tag_ids || input.tags))
    : uniqueIds(current.assignment_tag_ids);
  const nextBranchId = Object.prototype.hasOwnProperty.call(input, "branch_id") ? cleanId(input.branch_id, "branch_id") : cleanText(current.branch_id);
  const capabilities = hasCapabilities
    ? (await assertCapabilityScopesExist(orgId, [nextBranchId], input.capability_scope_ids || input.project_types))
    : (await assertCapabilityScopesExist(orgId, [nextBranchId], current.capability_scope_ids));
  const hasPrimaryMember = Object.prototype.hasOwnProperty.call(input, "primary_member_user_id");
  const nextPrimaryMemberUserId = hasMembers
    ? cleanText(members.find((member) => member.is_lead === true)?.user_id)
    : hasPrimaryMember
      ? cleanText(input.primary_member_user_id)
      : cleanText(current.primary_member_user_id);
  (await withWorkforceTransaction(async (db) => {
    const locked = await db.prepare("SELECT revision FROM resource_groups WHERE organization_id=? AND id=?").get(orgId, groupId);
    if (!locked || Number(locked.revision) !== Number(current.revision)) throw conflict("resource_group_revision_conflict", "This record changed elsewhere. Reload and try again.");

    const metadata = Object.prototype.hasOwnProperty.call(input, "metadata")
      ? { ...asObject(current.metadata), ...asObject(input.metadata) }
      : asObject(current.metadata);
    (await db.prepare(`UPDATE resource_groups SET branch_id=?, name=?, kind_id=?, assignment_tags_json=?, status=?, primary_member_user_id=?, attributes_json=?, metadata_json=?,
      revision=revision+1, updated_at=?, archived_at=? WHERE organization_id=? AND id=?`)
      .run(
        nextBranchId,
        Object.prototype.hasOwnProperty.call(input, "name") ? cleanText(input.name) : current.name,
        nextKindId,
        json(nextAssignmentTagIds),
        Object.prototype.hasOwnProperty.call(input, "status") ? cleanText(input.status) : current.status,
        nextPrimaryMemberUserId || null,
        json(Object.prototype.hasOwnProperty.call(input, "attributes") ? asObject(input.attributes) : asObject(current.attributes)),
        json(metadata),
        nowIso(),
        cleanText(input.status || current.status) === "archived" ? nowIso() : null,
        orgId,
        groupId
      ));
    if (hasMembers) (await replaceGroupMembers(db, orgId, groupId, members));
    if (hasCapabilities) (await replaceGroupCapabilities(db, orgId, groupId, capabilities));
  }, orgId));
  if (nextKindId !== cleanText(current.kind_id || "crew")) await (await import("../assignees/base.js")).noteAssigneeTypes(orgId, { type: "resource_group", id: groupId }).catch(() => undefined);
  // A replaced member list: whoever is an active member now and was not one before has joined.
  const before = new Set(activeMemberIds(current.members));
  const saved = await readResourceGroup(orgId, groupId);
  const memberRoleGrants = hasMembers && saved.status === "active" ? await grantGroupTypeRolesOnJoin(orgId, groupId, nextKindId, activeMemberIds(members).filter((userId) => !before.has(userId))) : [];
  return { ...(memberRoleGrants.length ? await readResourceGroup(orgId, groupId) : saved), member_role_grants: memberRoleGrants };
}

export async function archiveResourceGroup(orgIdValue: string, groupIdValue: string, expectedRevision: number) {
  const orgId = cleanId(orgIdValue, "organization_id");
  const groupId = cleanId(groupIdValue, "resource_group_id");
  const now = nowIso();
  const result = await getWorkforceDatabase().prepare(`UPDATE resource_groups SET status='archived', archived_at=?, updated_at=?, revision=revision+1
    WHERE organization_id=? AND id=? AND revision=?`).run(now, now, orgId, groupId, expectedRevision);
  if (!result.changes) throw conflict("resource_group_revision_conflict", "This group changed elsewhere. Reload and try again.");
  return readResourceGroup(orgId, groupId);
}

export async function putResourceGroupMember(orgIdValue: string, groupIdValue: string, userIdValue: string, input: JsonObject) {
  const orgId = cleanId(orgIdValue, "organization_id");
  const groupId = cleanId(groupIdValue, "resource_group_id");
  const userId = cleanId(userIdValue, "user_id");
  const current = await readResourceGroup(orgId, groupId);
  if (Number(input.expected_revision || 0) !== Number(current.revision || 0)) {
    throw conflict("resource_group_revision_conflict", "Resource group revision does not match.", { current_revision: current.revision });
  }
  await requireActiveOrganizationUser(orgId, userId);
  (await withWorkforceTransaction(async (db) => {
    const locked = await db.prepare("SELECT revision FROM resource_groups WHERE organization_id=? AND id=?").get(orgId, groupId);
    if (!locked || Number(locked.revision) !== Number(current.revision)) throw conflict("resource_group_revision_conflict", "This group changed elsewhere. Reload and try again.");

    const now = nowIso();
    (await db.prepare(`INSERT INTO resource_group_memberships
      (organization_id, group_id, user_id, role, is_lead, status, joined_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(organization_id, group_id, user_id) DO UPDATE SET role=excluded.role, is_lead=excluded.is_lead,
      status=excluded.status, updated_at=excluded.updated_at`)
      .run(orgId, groupId, userId, cleanText(input.role || "member"), input.is_lead === true ? 1 : 0,
        cleanText(input.status || "active"), now, now));
    if (input.is_lead === true) {
      (await db.prepare(`UPDATE resource_group_memberships SET is_lead=CASE WHEN user_id=? THEN 1 ELSE 0 END, updated_at=?
        WHERE organization_id=? AND group_id=?`).run(userId, now, orgId, groupId));
      (await db.prepare(`UPDATE resource_groups SET primary_member_user_id=?, revision=revision+1, updated_at=?
        WHERE organization_id=? AND id=?`).run(userId, now, orgId, groupId));
    } else {
      (await db.prepare(`UPDATE resource_groups SET revision=revision+1, updated_at=? WHERE organization_id=? AND id=?`).run(now, orgId, groupId));
    }
    await recordMembershipChanges(db, orgId, groupId, membershipDay(input.effective_from));
  }, orgId));
  // Adding a member, or making an inactive one active again, is joining. Changing a member who is already active is not.
  const joins = cleanText(input.status || "active") === "active" && current.status === "active" && !activeMemberIds(current.members).includes(userId);
  const memberRoleGrants = joins ? await grantGroupTypeRolesOnJoin(orgId, groupId, cleanText(current.kind_id || "crew"), [userId]) : [];
  return { ...(await readResourceGroup(orgId, groupId)), member_role_grants: memberRoleGrants };
}

/** `effectiveOn` is the day they stopped being a member (today when left out); it may be in the past. */
export async function removeResourceGroupMember(orgIdValue: string, groupIdValue: string, userIdValue: string, expectedRevision: number, effectiveOn = "") {
  const leftOn = membershipDay(effectiveOn);
  const orgId = cleanId(orgIdValue, "organization_id");
  const groupId = cleanId(groupIdValue, "resource_group_id");
  const userId = cleanId(userIdValue, "user_id");
  const current = await readResourceGroup(orgId, groupId);
  if (expectedRevision !== Number(current.revision || 0)) {
    throw conflict("resource_group_revision_conflict", "Resource group revision does not match.", { current_revision: current.revision });
  }
  (await withWorkforceTransaction(async (db) => {
    const locked = await db.prepare("SELECT revision FROM resource_groups WHERE organization_id=? AND id=?").get(orgId, groupId);
    if (!locked || Number(locked.revision) !== Number(current.revision)) throw conflict("resource_group_revision_conflict", "This group changed elsewhere. Reload and try again.");

    const result = (await db.prepare("DELETE FROM resource_group_memberships WHERE organization_id=? AND group_id=? AND user_id=?").run(orgId, groupId, userId));
    if (!Number(result.changes || 0)) throw notFound("resource_group_member_not_found", "Resource group member was not found.");
    (await db.prepare(`UPDATE resource_groups SET primary_member_user_id=CASE WHEN primary_member_user_id=? THEN NULL ELSE primary_member_user_id END,
      revision=revision+1, updated_at=? WHERE organization_id=? AND id=?`).run(userId, nowIso(), orgId, groupId));
    await recordMembershipChanges(db, orgId, groupId, leftOn);
  }, orgId));
  return await readResourceGroup(orgId, groupId);
}

export function resourceGroupAssignableProjection(groupValue: JsonObject) {
  const capabilities = uniqueIds(groupValue.capability_scope_ids || groupValue.project_types);
  const resourceId = cleanText(groupValue.id);
  const resourceName = cleanText(groupValue.name);
  return {
    resource_kind: "resource_group",
    subject_type: "resource_group",
    resource_id: resourceId,
    work_resource_ref: { kind: "resource_group", id: resourceId, name: resourceName },
    branch_id: cleanText(groupValue.branch_id || DEFAULT_BRANCH_ID),
    capability_scope_ids: capabilities,
    group_kind_id: cleanText(groupValue.kind_id || "crew"),
    kind_ids: [cleanText(groupValue.kind_id || "crew")],
    assignment_tag_ids: uniqueIds(groupValue.assignment_tag_ids || groupValue.tag_ids || groupValue.tags),
    members: Array.isArray(groupValue.members) ? groupValue.members : [],
    attributes: asObject(groupValue.attributes),
    metadata: asObject(groupValue.metadata),
    scheduling: asObject(asObject(groupValue.attributes).scheduling || asObject(groupValue.metadata).scheduling),

    // Compatibility projection while scheduling consumers move to typed refs.
    id: resourceId,
    name: resourceName,
    status: cleanText(groupValue.status || "active"),
    project_types: capabilities
  };
}

async function initializeWorkforceExtensions(db: SqlStore) {
  await db.exec(`
      CREATE TABLE IF NOT EXISTS workforce_access_roles (
        organization_id TEXT NOT NULL,
        id TEXT NOT NULL,
        application_id TEXT NOT NULL,
        application_ids_json TEXT NOT NULL DEFAULT '[]',
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        is_system INTEGER NOT NULL DEFAULT 0,
        system_key TEXT NOT NULL DEFAULT '',
        permissions_json TEXT NOT NULL DEFAULT '{}',
        app_defaults_json TEXT NOT NULL DEFAULT '{}',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT,
        PRIMARY KEY (organization_id, id)
      );
      CREATE INDEX IF NOT EXISTS workforce_access_roles_application_idx
        ON workforce_access_roles (organization_id, application_id, status, name);
      CREATE UNIQUE INDEX IF NOT EXISTS workforce_access_roles_system_key_idx
        ON workforce_access_roles (organization_id, system_key) WHERE system_key <> '';
    `);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS workforce_persona_templates (
      organization_id TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      is_factory INTEGER NOT NULL DEFAULT 0,
      factory_key TEXT NOT NULL DEFAULT '',
      factory_revision INTEGER NOT NULL DEFAULT 0,
      modified INTEGER NOT NULL DEFAULT 0,
      application_ids_json TEXT NOT NULL DEFAULT '[]',
      level INTEGER NOT NULL DEFAULT 0,
      permissions_json TEXT NOT NULL DEFAULT '{}',
      app_defaults_json TEXT NOT NULL DEFAULT '{}',
      capability_requirements_json TEXT NOT NULL DEFAULT '[]',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      PRIMARY KEY (organization_id, id)
    );
    CREATE INDEX IF NOT EXISTS workforce_persona_templates_status_idx
      ON workforce_persona_templates (organization_id, status, name);
  `);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS crew_time_shifts (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      clocked_in_at TEXT NOT NULL,
      clocked_out_at TEXT,
      active_break_started_at TEXT,
      break_seconds INTEGER NOT NULL DEFAULT 0,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS crew_time_shifts_one_active_idx
      ON crew_time_shifts (organization_id, user_id) WHERE status = 'active';
    CREATE INDEX IF NOT EXISTS crew_time_shifts_history_idx
      ON crew_time_shifts (organization_id, user_id, clocked_in_at DESC);

    CREATE TABLE IF NOT EXISTS crew_time_events (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      shift_id TEXT NOT NULL,
      action TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      FOREIGN KEY (shift_id) REFERENCES crew_time_shifts (id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS crew_time_events_shift_idx
      ON crew_time_events (organization_id, shift_id, occurred_at ASC);

    CREATE TABLE IF NOT EXISTS crew_checklist_items (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_by_user_id TEXT NOT NULL,
      completed_by_user_id TEXT,
      completed_at TEXT,
      deleted_at TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crew_checklist_project_idx
      ON crew_checklist_items (organization_id, project_id, deleted_at, sort_order, created_at);

    CREATE TABLE IF NOT EXISTS crew_checklists (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'todo',
      audience TEXT NOT NULL DEFAULT 'crew',
      crew_editable INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'manual',
      source_key TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_by_user_id TEXT NOT NULL DEFAULT '',
      deleted_at TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crew_checklists_project_idx
      ON crew_checklists (organization_id, project_id, deleted_at, sort_order, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS crew_checklists_source_key_idx
      ON crew_checklists (organization_id, project_id, source_key) WHERE source_key <> '';
  `);
  await ensureSqlColumn(db, "workforce_access_roles", "application_ids_json", "TEXT NOT NULL DEFAULT '[]'");
  await ensureSqlColumn(db, "crew_checklist_items", "checklist_id", "TEXT NOT NULL DEFAULT ''");
  await ensureSqlColumn(db, "crew_checklist_items", "item_type", "TEXT NOT NULL DEFAULT 'todo'");
  await ensureSqlColumn(db, "crew_checklist_items", "rating", "TEXT NOT NULL DEFAULT ''");
  await ensureSqlColumn(db, "crew_checklist_items", "note", "TEXT NOT NULL DEFAULT ''");
}

/** Minimal assignment exposure catalog: never hydrate pay profiles or private user records. */
export async function listAssignmentGroups(orgIdValue:string, includeMembers=false) {
  const orgId=cleanId(orgIdValue,"organization_id");
  return companyCached(orgId,"assignment_groups",String(includeMembers),()=>listAssignmentGroupsUncached(orgId,includeMembers));
}
async function listAssignmentGroupsUncached(orgId:string, includeMembers:boolean) {
  const db=getWorkforceDatabase();
  const rows=await db.prepare("SELECT id,name,kind_id,branch_id,status,metadata_json FROM resource_groups WHERE organization_id=? AND status='active' ORDER BY name,id").all(orgId);
  const memberships=includeMembers?await db.prepare("SELECT group_id,user_id,status FROM resource_group_memberships WHERE organization_id=? AND status='active'").all(orgId):[];
  return rows.map(({metadata_json,...row})=>({...row,branch_ids:groupBranchIds({branch_id:row.branch_id,metadata:asObject(parseJson(metadata_json))}),members:memberships.filter(m=>m.group_id===row.id).map(m=>({user_id:String(m.user_id),status:String(m.status)}))})) as Array<{id:string;name:string;kind_id:string;branch_id:string;branch_ids:string[];status:string;members:Array<{user_id:string;status:string}>}>;
}
