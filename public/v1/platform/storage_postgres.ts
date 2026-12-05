import { createHash, randomBytes } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";

import { env } from "../src/config/env.js";
import { bootstrapPostgresApplicationUser, queryPostgres, withPostgresDirectClient, withPostgresTransaction, withPlatformPostgresClient } from "../src/database/postgres.js";
import { getSharedObject, putSharedObject } from "../src/storage/project_artifacts.js";
import { badRequest, conflict, notFound } from "./errors.js";
import { mediaQuality, mediaVariantEntry, uploadThumbnailSettings } from "./media_variants.js";
import { branchModuleLookupCollection, branchModuleLookupKeys, documentLookupKeys, lookupChanges, LOOKUP_BRANCH_MODULES, LOOKUP_DATA_FIELDS, LOOKUP_DOCUMENT_COLLECTIONS, type LookupKey, type LookupRow } from "./lookup_keys.js";
import { formatIdentityPhone, identifierLooksLikeEmail, normalizeIdentityPhone } from "./identity_phone.js";
import { companyVersionTriggerSql } from "./company-cache.js";
import { SCHEDULE_INDEX_COLLECTIONS } from "../scheduling/event-index.js";
import { SCHEDULE_INDEX_SCHEMA_SQL, deleteOrganizationScheduleIndex, syncScheduleIndex } from "../scheduling/event-index-postgres.js";

export type JsonObject = Record<string, unknown>;

const SCHEMA_VERSION = 1;
const COLLECTIONS = ["forms","form_submissions","form_activity","organization_feed_settings","organization_departments","materials_calculus_ledgers","document_tags","resource_custom_fields","organization_custom_fields","notification_devices","publication_executions","project_datasets","project_dataset_revisions","document_modules","document_module_versions","document_module_instances","document_module_executions","publication_bindings","publication_snapshots","users", "projects", "customers", "branch", "notifications", "attention_banners", "action_items", "activity", "customer_portals", "public_links", "calendar_events", "onboarding_events", "proposals", "proposal_snapshots", "proposal_events", "material_resource_types", "material_suppliers", "labor_pay_sheets", "labor_commitments","labor_completions","project_closeouts", "labor_delivery_settings", "assignee_units","assignee_scheduling_settings", "assignee_capabilities", "material_supplier_locations", "material_lists", "material_list_versions", "material_orders", "material_deliveries", "material_events", "material_purchase_order_sequences", "appointment_bookings", "recurrence_series", "recurrence_occurrences", "payment_schedules", "payment_obligations", "payment_transactions", "payment_allocations", "payment_intents", "payment_payables", "payment_disbursements", "payment_ledger_events", "payment_events", "payment_expense_items", "payment_expense_overrides", "payment_receipts", "payment_invoices", "payment_merchant_config", "payment_provider_events", "payment_provider_mock", "payment_payouts", "payment_disputes", "payment_saved_methods", "payment_autopay", "payment_checkouts", "feedback_requests", "document_templates", "document_template_versions", "documents", "document_snapshots", "document_events", "document_themes", "document_theme_versions", "document_workflows", "document_workflow_versions", "document_folders", "document_folder_items", "document_folder_item_versions", "contact_imports", "websites", "website_pages", "website_page_versions", "website_events", "domain_quotes", "domain_registrations", "domain_events", "domain_checkouts", "project_document_markup", "project_document_folders", "invoice_flow_drafts"] as const;

type PlatformCollection = typeof COLLECTIONS[number];
type DbExecutor = Pick<PoolClient, "query">;
type DocumentRow = QueryResultRow & { document: JsonObject };
type MediaVariant = JsonObject & {
  path: string;
  content_type: string;
  file_name: string;
  size_bytes: number;
  width?: number | null;
  height?: number | null;
};
type MediaUploadOptions = {
  id?: string;
  ownerType?: string;
  ownerId?: string;
  slot?: string;
  collection?: string;
  scope?: string;
  fileName?: string;
  contentType?: string;
  bytes: Buffer;
  replaceSlot?: boolean;
  thumbnails?: unknown;
  compression?: unknown;
  markup?: unknown;
  metadata?: JsonObject;
};

let schemaPromise: Promise<void> | null = null;

function nowIso() { return new Date().toISOString(); }
function hashId(value: string) { return createHash("sha256").update(value).digest("hex"); }
function generateId(prefix: string) { return `${prefix}_${randomBytes(8).toString("hex")}`; }
function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}
function sanitizeId(value: unknown, label = "id") {
  const cleaned = String(value ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (!cleaned) throw badRequest(`invalid_${label}`, `${label} must contain at least one letter or number.`);
  return cleaned;
}
function normalizeEmail(value: unknown) {
  const email = String(value ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest("invalid_email", "A valid email address is required.");
  return email;
}
function assertCollection(value: string): PlatformCollection {
  if ((COLLECTIONS as readonly string[]).includes(value)) return value as PlatformCollection;
  throw badRequest("invalid_collection", "Collection must be one of the registered platform collections.");
}
function generatedDocumentPrefix(collection: PlatformCollection) {
  const singular: Partial<Record<PlatformCollection, string>> = {
    users: "user", projects: "project", customers: "customer", branch: "branch", notifications: "notification",
    action_items: "action_item", activity: "activity", customer_portals: "customer_portal", onboarding_events: "onboarding_event",
    proposals: "proposal", proposal_snapshots: "proposal_snapshot", proposal_events: "proposal_event", material_lists: "material_list",
    material_list_versions: "material_version", material_orders: "material_order", material_deliveries: "material_delivery",
    material_events: "material_event", payment_schedules: "payment_schedule", payment_obligations: "payment_obligation",
    payment_transactions: "payment", payment_allocations: "payment_allocation", payment_intents: "payment_intent",
    payment_payables: "payment_payable", payment_disbursements: "payment_disbursement", payment_ledger_events: "payment_ledger",
    payment_events: "payment_event"
  };
  return singular[collection] ?? "doc";
}
function postgresErrorCode(error: unknown) { return String((error as { code?: string })?.code ?? ""); }

export async function ensurePostgresPlatformStorage() {
  schemaPromise ??= (async () => {
    await bootstrapPostgresApplicationUser();
    await withPostgresDirectClient(async (client) => {
      await client.query("SELECT pg_advisory_lock(hashtext($1))", ["firstmeasure-platform-schema-v1"]);
      try {
        await client.query(`
        CREATE TABLE IF NOT EXISTS platform_identities (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          phone_normalized TEXT NOT NULL DEFAULT '',
          document JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        DROP INDEX IF EXISTS platform_identities_phone_unique;
        CREATE INDEX IF NOT EXISTS platform_identities_phone_idx
          ON platform_identities(phone_normalized) WHERE phone_normalized <> '';
        CREATE TABLE IF NOT EXISTS platform_control_documents (
          namespace TEXT NOT NULL,
          id TEXT NOT NULL,
          document JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (namespace, id)
        );
        CREATE TABLE IF NOT EXISTS platform_sessions (
          id_hash TEXT PRIMARY KEY,
          identity_id TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          document JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS platform_sessions_identity_idx ON platform_sessions(identity_id);
        CREATE INDEX IF NOT EXISTS platform_sessions_expiry_idx ON platform_sessions(expires_at);
        CREATE TABLE IF NOT EXISTS platform_registration_locks (
          lock_key TEXT PRIMARY KEY,
          owner_token TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE IF NOT EXISTS platform_organizations (
          id TEXT PRIMARY KEY,
          document JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS platform_documents (
          organization_id TEXT NOT NULL,
          collection TEXT NOT NULL,
          id TEXT NOT NULL,
          document JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (organization_id, collection, id)
        );
        CREATE INDEX IF NOT EXISTS platform_documents_list_idx
          ON platform_documents(organization_id, collection, updated_at DESC);
        CREATE TABLE IF NOT EXISTS platform_branch_modules (
          organization_id TEXT NOT NULL,
          branch_id TEXT NOT NULL,
          id TEXT NOT NULL,
          document JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (organization_id, branch_id, id)
        );
        CREATE TABLE IF NOT EXISTS platform_media (
          organization_id TEXT NOT NULL,
          id TEXT NOT NULL,
          document JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (organization_id, id)
        );
        CREATE INDEX IF NOT EXISTS platform_media_list_idx ON platform_media(organization_id, updated_at DESC);
        CREATE TABLE IF NOT EXISTS platform_media_markup (
          organization_id TEXT NOT NULL,
          media_id TEXT NOT NULL,
          id TEXT NOT NULL,
          document JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (organization_id, media_id, id)
        );
        CREATE TABLE IF NOT EXISTS platform_lookups (
          kind TEXT NOT NULL,
          lookup_key TEXT NOT NULL,
          organization_id TEXT NOT NULL,
          collection TEXT NOT NULL,
          record_id TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (kind, lookup_key, organization_id, collection, record_id)
        );
        CREATE INDEX IF NOT EXISTS platform_lookups_organization_idx ON platform_lookups(organization_id);
        `);
        // The schedule event index, written with the documents below (scheduling/event-index-postgres.ts).
        await client.query(SCHEDULE_INDEX_SCHEMA_SQL);
        // Writes to company data bump the organization's cache version (platform/company-cache.ts).
        await client.query(companyVersionTriggerSql(["platform_organizations", "platform_documents", "platform_branch_modules", "platform_control_documents"]));
      } finally {
        await client.query("SELECT pg_advisory_unlock(hashtext($1))", ["firstmeasure-platform-schema-v1"]).catch(() => undefined);
      }
    });
  })().catch((error) => {
    schemaPromise = null;
    throw error;
  });
  await schemaPromise;
}

async function documentByQuery(executor: DbExecutor, sql: string, values: unknown[], code = "not_found", message = "The requested platform record was not found.") {
  const result = await executor.query<DocumentRow>(sql, values);
  if (!result.rows[0]) throw notFound(code, message);
  return asObject(result.rows[0].document);
}

export async function withIdentityRegistrationLock<T>(emailValue: string, operation: () => Promise<T>): Promise<T> {
  await ensurePostgresPlatformStorage();
  const email = normalizeEmail(emailValue);
  const lockKey = `platform-registration:${email}`;
  const ownerToken = randomBytes(16).toString("hex");
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const claimed = await queryPostgres(`
      INSERT INTO platform_registration_locks(lock_key, owner_token, expires_at)
      VALUES($1, $2, now() + interval '60 seconds')
      ON CONFLICT(lock_key) DO UPDATE SET
        owner_token = EXCLUDED.owner_token,
        expires_at = EXCLUDED.expires_at
      WHERE platform_registration_locks.expires_at <= now()
      RETURNING lock_key
    `, [lockKey, ownerToken]);
    if (claimed.rowCount === 1) {
      try {
        return await operation();
      } finally {
        await queryPostgres(
          "DELETE FROM platform_registration_locks WHERE lock_key = $1 AND owner_token = $2",
          [lockKey, ownerToken]
        ).catch(() => undefined);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 25 + Math.floor(Math.random() * 50)));
  }
  throw conflict("registration_in_progress", "Account registration is already in progress. Please try again.");
}

export async function createAuthSession(input: JsonObject = {}) {
  await ensurePostgresPlatformStorage();
  const now = nowIso();
  const sessionId = randomBytes(32).toString("base64url");
  const ttlSeconds = Math.max(60, Number(input.ttl_seconds ?? env.platformSessionTtlSeconds));
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  const session = {
    schema_version: SCHEMA_VERSION, id_hash: hashId(sessionId), identity_id: sanitizeId(input.identity_id, "identity_id"),
    organization_id: sanitizeId(input.organization_id, "organization_id"), user_id: sanitizeId(input.user_id, "user_id"),
    role: String(input.role || "member"), permissions_snapshot: asObject(input.permissions_snapshot),
    branch_id: String(input.branch_id || "default"), csrf_token: String(input.csrf_token || randomBytes(24).toString("base64url")),
    created_at: now, updated_at: now, last_seen_at: now, expires_at: expiresAt, revoked_at: null, metadata: asObject(input.metadata)
  };
  await queryPostgres("INSERT INTO platform_sessions(id_hash, identity_id, expires_at, document) VALUES ($1, $2, $3, $4::jsonb)",
    [session.id_hash, session.identity_id, expiresAt, JSON.stringify(session)]);
  return { sessionId, session };
}

export async function readAuthSession(sessionId: string) {
  await ensurePostgresPlatformStorage();
  const idHash = hashId(sessionId);
  const result = await queryPostgres<DocumentRow>("SELECT document FROM platform_sessions WHERE id_hash = $1", [idHash]);
  const session = result.rows[0] ? asObject(result.rows[0].document) : null;
  if (!session) throw notFound("not_found", "The requested platform record was not found.");
  if (session.revoked_at) throw notFound("session_revoked", "The platform session has been revoked.");
  const expiresAt = Date.parse(String(session.expires_at || ""));
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    await queryPostgres("DELETE FROM platform_sessions WHERE id_hash = $1", [idHash]);
    throw notFound("session_expired", "The platform session has expired.");
  }
  return session;
}

export async function touchAuthSession(sessionId: string) {
  await ensurePostgresPlatformStorage();
  const idHash = hashId(sessionId);
  return withPostgresTransaction(async (client) => {
    const current = await documentByQuery(client, "SELECT document FROM platform_sessions WHERE id_hash = $1 FOR UPDATE", [idHash]);
    if (current.revoked_at) throw notFound("session_revoked", "The platform session has been revoked.");
    if (Date.parse(String(current.expires_at || "")) <= Date.now()) {
      await client.query("DELETE FROM platform_sessions WHERE id_hash = $1", [idHash]);
      throw notFound("session_expired", "The platform session has expired.");
    }
    const now = nowIso();
    const next = { ...current, updated_at: now, last_seen_at: now };
    await client.query("UPDATE platform_sessions SET document = $2::jsonb, updated_at = now() WHERE id_hash = $1", [idHash, JSON.stringify(next)]);
    return next;
  });
}

export async function deleteAuthSession(sessionId: string) {
  await ensurePostgresPlatformStorage();
  await queryPostgres("DELETE FROM platform_sessions WHERE id_hash = $1", [hashId(sessionId)]);
}
export async function consumeMobileAuthSession(sessionId: string, challenge: string) {
  await ensurePostgresPlatformStorage();
  const result = await queryPostgres<DocumentRow>("DELETE FROM platform_sessions WHERE id_hash = $1 AND expires_at > now() AND document->'metadata'->>'mobile_pkce' = $2 AND (document->>'revoked_at') IS NULL RETURNING document", [hashId(sessionId), challenge]);
  if (!result.rows[0]) throw notFound("handoff_invalid", "This app sign-in has expired or is invalid.");
  return asObject(result.rows[0].document);
}
export async function deleteIdentitySessions(identityId: string) {
  await ensurePostgresPlatformStorage();
  const result = await queryPostgres("DELETE FROM platform_sessions WHERE identity_id = $1", [sanitizeId(identityId, "identity_id")]);
  return result.rowCount ?? 0;
}

export async function createIdentity(input: JsonObject = {}) {
  await ensurePostgresPlatformStorage();
  const email = normalizeEmail(input.email);
  const id = input.id ? sanitizeId(input.id, "identity_id") : `identity_${hashId(email).slice(0, 16)}`;
  const requestedPhone = String(input.phone ?? "").trim();
  const phoneNormalized = requestedPhone ? normalizeIdentityPhone(requestedPhone) : "";
  if (requestedPhone && !phoneNormalized) throw badRequest("invalid_phone_number", "A valid mobile phone number is required.");
  const now = nowIso();
  const identity = {
    schema_version: SCHEMA_VERSION, id, email, email_normalized: email, password_hash: String(input.password_hash ?? ""),
    password_algo: String(input.password_algo ?? "php-password-hash"), name: String(input.name ?? ""),
    phone: formatIdentityPhone(requestedPhone), phone_normalized: phoneNormalized, status: String(input.status ?? "active"),
    memberships: Array.isArray(input.memberships) ? input.memberships : [], metadata: asObject(input.metadata), revision: 1,
    created_at: String(input.created_at ?? now), updated_at: now, last_login_at: input.last_login_at ? String(input.last_login_at) : null
  };
  try {
    await withPostgresTransaction(async (client) => {
      if (phoneNormalized) {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`platform-phone:${phoneNormalized}`]);
        const duplicate = await client.query<{ exists:boolean }>("SELECT EXISTS(SELECT 1 FROM platform_identities WHERE phone_normalized=$1) AS exists", [phoneNormalized]);
        if (duplicate.rows[0]?.exists) throw conflict("identity_phone_exists", "That phone number is already connected to an account.");
      }
      await client.query("INSERT INTO platform_identities(id, email, phone_normalized, document) VALUES ($1, $2, $3, $4::jsonb)",
        [id, email, phoneNormalized, JSON.stringify(identity)]);
    });
  } catch (error) {
    if (postgresErrorCode(error) === "23505") {
      const constraint = String((error as { constraint?: string }).constraint ?? "");
      if (constraint.includes("email")) throw conflict("identity_email_exists", `Identity for '${email}' already exists.`);
      throw conflict("identity_exists", `Identity '${id}' already exists.`);
    }
    throw error;
  }
  return identity;
}

export async function readIdentity(identityId: string) {
  await ensurePostgresPlatformStorage();
  return documentByQuery({ query: queryPostgres } as DbExecutor, "SELECT document FROM platform_identities WHERE id = $1", [sanitizeId(identityId, "identity_id")]);
}
export async function findIdentityByEmail(emailValue: string) {
  await ensurePostgresPlatformStorage();
  return documentByQuery({ query: queryPostgres } as DbExecutor, "SELECT document FROM platform_identities WHERE email = $1", [normalizeEmail(emailValue)]);
}
export async function identityEmailExists(emailValue: string) {
  await ensurePostgresPlatformStorage();
  const result = await queryPostgres<{ exists: boolean }>("SELECT EXISTS(SELECT 1 FROM platform_identities WHERE email = $1) AS exists", [normalizeEmail(emailValue)]);
  return result.rows[0]?.exists === true;
}
export async function deleteIdentity(identityId: string) {
  await ensurePostgresPlatformStorage();
  await queryPostgres("DELETE FROM platform_identities WHERE id = $1", [sanitizeId(identityId, "identity_id")]);
}
export async function listIdentitiesByPhone(phoneValue: string) {
  await ensurePostgresPlatformStorage();
  const phone = normalizeIdentityPhone(phoneValue);
  if (!phone) throw badRequest("invalid_phone_number", "A valid mobile phone number is required.");
  const result = await queryPostgres<DocumentRow>("SELECT document FROM platform_identities WHERE phone_normalized = $1 ORDER BY id", [phone]);
  return result.rows.map((row) => asObject(row.document));
}
export async function findIdentityByPhone(phoneValue: string) {
  const matches = await listIdentitiesByPhone(phoneValue);
  if (!matches.length) throw notFound("identity_phone_not_found", "No account was found for that phone number.");
  if (matches.length > 1) throw conflict("identity_phone_ambiguous", "This phone number is connected to multiple accounts. Sign in with email or contact support.");
  return matches[0] as JsonObject;
}
export async function findIdentityByIdentifier(identifierValue: string) {
  const identifier = String(identifierValue || "").trim();
  if (!identifier) throw badRequest("missing_login_identifier", "Enter an email address or phone number.");
  return identifierLooksLikeEmail(identifier) ? findIdentityByEmail(identifier) : findIdentityByPhone(identifier);
}

export function resolvePostgresIdentityPhonePatch(current: JsonObject, patch: JsonObject) {
  const phonePatched = Object.prototype.hasOwnProperty.call(patch, "phone");
  const rawPhone = phonePatched ? String(patch.phone ?? "").trim() : String(current.phone ?? "");
  const phoneNormalized = phonePatched
    ? (rawPhone ? normalizeIdentityPhone(rawPhone) : "")
    : String(current.phone_normalized ?? "");
  if (phonePatched && rawPhone && !phoneNormalized) {
    throw badRequest("invalid_phone_number", "A valid mobile phone number is required.");
  }
  return { phonePatched, rawPhone, phoneNormalized };
}

export async function patchIdentity(identityId: string, patch: JsonObject) {
  await ensurePostgresPlatformStorage();
  const id = sanitizeId(identityId, "identity_id");
  return withPostgresTransaction(async (client) => {
    const current = await documentByQuery(client, "SELECT document FROM platform_identities WHERE id = $1 FOR UPDATE", [id]);
    const expected = Number(patch.expected_revision ?? 0);
    if (expected && expected !== Number(current.revision ?? 0)) throw conflict("revision_conflict", "Identity revision does not match.");
    const currentEmail = normalizeEmail(current.email);
    const email = Object.prototype.hasOwnProperty.call(patch, "email") ? normalizeEmail(patch.email) : currentEmail;
    const { phonePatched, rawPhone, phoneNormalized } = resolvePostgresIdentityPhonePatch(current, patch);
    if (phonePatched && phoneNormalized && phoneNormalized !== String(current.phone_normalized ?? "")) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`platform-phone:${phoneNormalized}`]);
      const duplicate = await client.query<{ exists:boolean }>("SELECT EXISTS(SELECT 1 FROM platform_identities WHERE phone_normalized=$1 AND id<>$2) AS exists", [phoneNormalized, id]);
      if (duplicate.rows[0]?.exists) throw conflict("identity_phone_exists", "That phone number is already connected to an account.");
    }
    const next: JsonObject = {
      ...current, ...asObject(patch), id: current.id, email, email_normalized: email,
      ...(phonePatched ? { phone: formatIdentityPhone(rawPhone), phone_normalized: phoneNormalized } : {}),
      schema_version: current.schema_version ?? SCHEMA_VERSION,
      metadata: { ...asObject(current.metadata), ...asObject(patch.metadata) },
      revision: Number(current.revision ?? 0) + 1, updated_at: nowIso()
    };
    delete next.expected_revision;
    try {
      await client.query("UPDATE platform_identities SET email = $2, phone_normalized = $3, document = $4::jsonb, updated_at = now() WHERE id = $1",
        [id, email, String(next.phone_normalized ?? ""), JSON.stringify(next)]);
    } catch (error) {
      if (postgresErrorCode(error) === "23505") {
        throw conflict("identity_email_exists", `Identity for '${email}' already exists.`);
      }
      throw error;
    }
    return next;
  });
}

export async function listIdentityMemberships(identityId: string) {
  const identity = await readIdentity(identityId);
  // Every membership's organization and user in one query, in membership order.
  // A membership whose ids are malformed or whose organization or user is gone
  // is left out, as before: stale memberships must not block login.
  const organizationIds: string[] = [];
  const userIds: string[] = [];
  for (const entry of Array.isArray(identity.memberships) ? identity.memberships : []) {
    const membership = asObject(entry);
    const orgId = String(membership.organization_id ?? "");
    const userId = String(membership.user_id ?? "");
    if (!orgId || !userId) continue;
    try { organizationIds.push(sanitizeId(orgId, "organization_id")); userIds.push(sanitizeId(userId, "document_id")); }
    catch { organizationIds.length = userIds.length; }
  }
  if (!organizationIds.length) return [];
  const result = await queryPostgres<{ organization: JsonObject; user_document: JsonObject }>(`SELECT o.document AS organization, d.document AS user_document
    FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS m(organization_id, user_id, position)
    JOIN platform_organizations o ON o.id = m.organization_id
    JOIN platform_documents d ON d.organization_id = o.id AND d.collection = 'users' AND d.id = m.user_id
    ORDER BY m.position`, [organizationIds, userIds]);
  return result.rows.map((row) => ({ organization: asObject(row.organization), user: asObject(row.user_document) }));
}
export async function addIdentityMembership(identityId: string, orgId: string, userId: string, role = "member") {
  await ensurePostgresPlatformStorage();
  const id = sanitizeId(identityId, "identity_id");
  return withPostgresTransaction(async (client) => {
    const identity = await documentByQuery(client, "SELECT document FROM platform_identities WHERE id = $1 FOR UPDATE", [id]);
    const memberships = Array.isArray(identity.memberships) ? [...identity.memberships] : [];
    const organizationId = sanitizeId(orgId, "organization_id");
    const normalizedUserId = sanitizeId(userId, "user_id");
    if (!memberships.some((entry) => {
      const item = asObject(entry);
      return item.organization_id === organizationId && item.user_id === normalizedUserId;
    })) memberships.push({ organization_id: organizationId, user_id: normalizedUserId, role, status: "active", added_at: nowIso() });
    const next = { ...identity, memberships, revision: Number(identity.revision ?? 0) + 1, updated_at: nowIso() };
    await client.query("UPDATE platform_identities SET document = $2::jsonb, updated_at = now() WHERE id = $1", [id, JSON.stringify(next)]);
    return next;
  });
}

export async function createOrganization(input: JsonObject = {}) {
  await ensurePostgresPlatformStorage();
  const id = input.id ? sanitizeId(input.id, "organization_id") : generateId("org");
  const now = nowIso();
  const organization = { schema_version: SCHEMA_VERSION, id, name: String(input.name ?? "Untitled Organization"), status: String(input.status ?? "active"), metadata: asObject(input.metadata), revision: 1, created_at: now, updated_at: now };
  const global = { schema_version: SCHEMA_VERSION, id: "global", organization_id: id, collection: "global", data: asObject(input.global), metadata: {}, revision: 1, created_at: now, updated_at: now };
  try {
    await withPostgresTransaction(async (client) => {
      await client.query("INSERT INTO platform_organizations(id, document) VALUES ($1, $2::jsonb)", [id, JSON.stringify(organization)]);
      await client.query("INSERT INTO platform_documents(organization_id, collection, id, document) VALUES ($1, 'global', 'global', $2::jsonb)", [id, JSON.stringify(global)]);
    });
  } catch (error) {
    if (postgresErrorCode(error) === "23505") throw conflict("organization_exists", `Organization '${id}' already exists.`);
    throw error;
  }
  return organization;
}
export async function deleteOrganization(orgId: string) {
  await ensurePostgresPlatformStorage();
  const id = sanitizeId(orgId, "organization_id");
  await withPostgresTransaction(async (client) => {
    await client.query("DELETE FROM platform_media_markup WHERE organization_id = $1", [id]);
    await client.query("DELETE FROM platform_media WHERE organization_id = $1", [id]);
    await client.query("DELETE FROM platform_branch_modules WHERE organization_id = $1", [id]);
    await client.query("DELETE FROM platform_documents WHERE organization_id = $1", [id]);
    await client.query("DELETE FROM platform_lookups WHERE organization_id = $1", [id]);
    await deleteOrganizationScheduleIndex(client, id);
    await client.query("DELETE FROM platform_organizations WHERE id = $1", [id]);
  });
}
/** Up to `limit` organizations whose name or id contains `query` (case-insensitive), by name. */
function likePattern(query: string) {
  return "%" + query.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
}
export async function searchOrganizations(query: string, limit: number) {
  await ensurePostgresPlatformStorage();
  const pattern = likePattern(query);
  const result = await queryPostgres<DocumentRow>(`SELECT document FROM platform_organizations
    WHERE id ILIKE $1 OR document->>'name' ILIKE $1 ORDER BY lower(COALESCE(document->>'name', id)) LIMIT $2`, [pattern, limit]);
  return result.rows.map((row) => asObject(row.document));
}
/** Up to `limit` identities whose email, name or id contains `query` (case-insensitive), by email. */
export async function searchIdentities(query: string, limit: number) {
  await ensurePostgresPlatformStorage();
  const pattern = likePattern(query);
  const result = await queryPostgres<DocumentRow>(`SELECT document FROM platform_identities
    WHERE email ILIKE $1 OR document->>'name' ILIKE $1 OR id ILIKE $1 ORDER BY email LIMIT $2`, [pattern, limit]);
  return result.rows.map((row) => asObject(row.document));
}
/**
 * Keeps a record's lookup rows in step with it, in the record's own transaction (lookup_keys.ts). Rows for keys the
 * record no longer has go; every key it has now is written again, so any later write of a record restores a missing row.
 */
async function writeLookups(executor: DbExecutor, organizationId: string, collection: string, recordId: string, before: LookupKey[], after: LookupKey[]) {
  const { removed } = lookupChanges(before, after);
  if (removed.length) {
    await executor.query(`DELETE FROM platform_lookups l USING unnest($1::text[], $2::text[]) AS gone(kind, lookup_key)
      WHERE l.kind = gone.kind AND l.lookup_key = gone.lookup_key AND l.organization_id = $3 AND l.collection = $4 AND l.record_id = $5`,
      [removed.map((entry) => entry.kind), removed.map((entry) => entry.key), organizationId, collection, recordId]);
  }
  if (after.length) await insertLookups(executor, after.map((entry) => ({ ...entry, orgId: organizationId, collection, recordId })));
}
async function insertLookups(executor: DbExecutor, rows: LookupRow[]) {
  for (let start = 0; start < rows.length; start += 2000) {
    const part = rows.slice(start, start + 2000);
    await executor.query(`INSERT INTO platform_lookups(kind, lookup_key, organization_id, collection, record_id)
      SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[]) ON CONFLICT DO NOTHING`,
      [part.map((row) => row.kind), part.map((row) => row.key), part.map((row) => row.orgId), part.map((row) => row.collection), part.map((row) => row.recordId)]);
  }
}
/**
 * The records filed under any of these keys, in every organization: one indexed read. In listOrganizations order (then
 * by record), which is the order the scans this replaces met them in. Rows of a deleted organization are left out.
 */
export async function findLookups(keys: LookupKey[]): Promise<LookupRow[]> {
  if (!keys.length) return [];
  await ensurePostgresPlatformStorage();
  const result = await queryPostgres<{ kind: string; lookup_key: string; organization_id: string; collection: string; record_id: string }>(`
    SELECT l.kind, l.lookup_key, l.organization_id, l.collection, l.record_id
    FROM unnest($1::text[], $2::text[]) AS wanted(kind, lookup_key)
    JOIN platform_lookups l ON l.kind = wanted.kind AND l.lookup_key = wanted.lookup_key
    JOIN platform_organizations o ON o.id = l.organization_id
    ORDER BY lower(COALESCE(o.document->>'name', o.document->>'id')), l.organization_id, l.collection, l.record_id`,
    [keys.map((entry) => entry.kind), keys.map((entry) => entry.key)]);
  return result.rows.map((row) => ({ kind: row.kind, key: row.lookup_key, orgId: row.organization_id, collection: row.collection, recordId: row.record_id }));
}
/**
 * Writes the lookup rows of records that were stored before the rows existed: every organization, or one. Reads a
 * batch of organizations at a time and only the fields the keys come from; adds rows and never removes any, so it can
 * run while the platform is in use and be run again. Returns how many records and rows it went through.
 */
export async function backfillLookups(options: { organizationId?: string; batchSize?: number; onBatch?: (progress: { organizations: number; records: number; rows: number }) => void } = {}) {
  await ensurePostgresPlatformStorage();
  const batchSize = Math.max(1, Math.min(500, Math.floor(options.batchSize ?? 100)));
  const progress = { organizations: 0, records: 0, rows: 0 };
  const fields = LOOKUP_DATA_FIELDS.map((_, index) => `$${index + 3}::text, document->'data'->$${index + 3}`).join(", ");
  let after = "";
  for (;;) {
    const organizations = options.organizationId
      ? (after ? [] : [sanitizeId(options.organizationId, "organization_id")])
      : (await queryPostgres<{ id: string }>("SELECT id FROM platform_organizations WHERE id > $1 ORDER BY id LIMIT $2", [after, batchSize])).rows.map((row) => row.id);
    if (!organizations.length) break;
    after = organizations[organizations.length - 1]!;
    const rows: LookupRow[] = [];
    const documents = await queryPostgres<DocumentRow & { organization_id: string; collection: string; id: string }>(`
      SELECT organization_id, collection, id, jsonb_build_object('data', jsonb_build_object(${fields}),
        'metadata', jsonb_build_object('public_token', document->'metadata'->'public_token')) AS document
      FROM platform_documents WHERE organization_id = ANY($1::text[]) AND collection = ANY($2::text[])`,
      [organizations, LOOKUP_DOCUMENT_COLLECTIONS, ...LOOKUP_DATA_FIELDS]);
    for (const row of documents.rows) {
      for (const entry of documentLookupKeys(row.collection, row.document)) rows.push({ ...entry, orgId: row.organization_id, collection: row.collection, recordId: row.id });
    }
    const modules = await queryPostgres<DocumentRow & { organization_id: string; branch_id: string; id: string }>(
      "SELECT organization_id, branch_id, id, document FROM platform_branch_modules WHERE organization_id = ANY($1::text[]) AND id = ANY($2::text[])",
      [organizations, LOOKUP_BRANCH_MODULES]);
    for (const row of modules.rows) {
      for (const entry of branchModuleLookupKeys(row.id, row.document)) rows.push({ ...entry, orgId: row.organization_id, collection: branchModuleLookupCollection(row.id), recordId: row.branch_id });
    }
    await insertLookups({ query: queryPostgres } as DbExecutor, rows);
    progress.organizations += organizations.length;
    progress.records += documents.rows.length + modules.rows.length;
    progress.rows += rows.length;
    options.onBatch?.({ ...progress });
  }
  return progress;
}
/** The organizations that have at least one document in the collection, in listOrganizations order: one query. */
export async function listOrganizationIdsWithDocuments(collectionValue: string) {
  await ensurePostgresPlatformStorage();
  const collection = assertCollection(collectionValue);
  const result = await queryPostgres<{ id: string }>(`SELECT o.id FROM platform_organizations o
    WHERE EXISTS (SELECT 1 FROM platform_documents d WHERE d.organization_id = o.id AND d.collection = $1)
    ORDER BY lower(COALESCE(o.document->>'name', o.document->>'id'))`, [collection]);
  return result.rows.map((row) => row.id);
}
export async function listOrganizations() {
  await ensurePostgresPlatformStorage();
  const result = await queryPostgres<DocumentRow>("SELECT document FROM platform_organizations ORDER BY lower(COALESCE(document->>'name', document->>'id'))", []);
  return result.rows.map((row) => asObject(row.document));
}
export async function readOrganization(orgId: string) {
  await ensurePostgresPlatformStorage();
  return documentByQuery({ query: queryPostgres } as DbExecutor, "SELECT document FROM platform_organizations WHERE id = $1", [sanitizeId(orgId, "organization_id")]);
}
/** One entry per id, in order; null where the id is malformed or there is no such organization. */
export async function readOrganizations(orgIds: string[]) {
  await ensurePostgresPlatformStorage();
  const ids = orgIds.map((orgId) => { try { return sanitizeId(orgId, "organization_id"); } catch { return ""; } });
  const wanted = [...new Set(ids.filter(Boolean))];
  const result = wanted.length ? await queryPostgres<{ id: string; document: JsonObject }>("SELECT id, document FROM platform_organizations WHERE id = ANY($1::text[])", [wanted]) : { rows: [] };
  const byId = new Map(result.rows.map((row) => [row.id, asObject(row.document)]));
  return ids.map((id) => (id && byId.get(id)) || null);
}
export async function patchOrganization(orgId: string, patch: JsonObject) {
  await ensurePostgresPlatformStorage();
  const id = sanitizeId(orgId, "organization_id");
  return withPostgresTransaction(async (client) => {
    const current = await documentByQuery(client, "SELECT document FROM platform_organizations WHERE id = $1 FOR UPDATE", [id]);
    const expected = Number(patch.expected_revision ?? 0);
    if (expected && expected !== Number(current.revision ?? 0)) throw conflict("revision_conflict", "Organization revision does not match.");
    const next: JsonObject = { ...current, ...asObject(patch), id: current.id, schema_version: current.schema_version ?? SCHEMA_VERSION, metadata: { ...asObject(current.metadata), ...asObject(patch.metadata) }, revision: Number(current.revision ?? 0) + 1, updated_at: nowIso() };
    delete next.expected_revision;
    await client.query("UPDATE platform_organizations SET document = $2::jsonb, updated_at = now() WHERE id = $1", [id, JSON.stringify(next)]);
    return next;
  });
}

async function ensureOrg(executor: DbExecutor, orgId: string) {
  const id = sanitizeId(orgId, "organization_id");
  const result = await executor.query("SELECT 1 FROM platform_organizations WHERE id = $1", [id]);
  if (!result.rowCount) throw notFound("not_found", "The requested platform record was not found.");
  return id;
}
// Organization-scoped reads check the organization and read in one round trip
// (each round trip is a pool checkout): the organization row is joined to what
// is read, so no row at all means the organization does not exist and a row
// with a null document means it has nothing that matches. Same answers as
// ensureOrg followed by the read.
async function orgScopedDocuments(orgId: string, joinedTable: string, joinCondition: string, values: unknown[], orderBy = "") {
  const organizationId = sanitizeId(orgId, "organization_id");
  const result = await queryPostgres<{ document: JsonObject | null }>(
    `SELECT d.document FROM platform_organizations o LEFT JOIN ${joinedTable} d ON d.organization_id = o.id AND ${joinCondition} WHERE o.id = $1${orderBy ? ` ORDER BY ${orderBy}` : ""}`,
    [organizationId, ...values]
  );
  if (!result.rows.length) throw notFound("not_found", "The requested platform record was not found.");
  return result.rows.filter((row) => row.document !== null).map((row) => asObject(row.document));
}
async function orgScopedDocument(orgId: string, joinedTable: string, joinCondition: string, values: unknown[]) {
  const [document] = await orgScopedDocuments(orgId, joinedTable, joinCondition, values);
  if (!document) throw notFound("not_found", "The requested platform record was not found.");
  return document;
}
export async function listDocuments(orgId: string, collectionValue: string) {
  await ensurePostgresPlatformStorage();
  const collection = assertCollection(collectionValue);
  return orgScopedDocuments(orgId, "platform_documents", "d.collection = $2", [collection], "d.updated_at DESC");
}
/** One query for a collection's documents in every organization, optionally only those whose `data[field]` equals `value`. */
export async function listDocumentsAcrossOrganizations(collectionValue: string, match?: { field: string; value: string }) {
  await ensurePostgresPlatformStorage();
  const collection = assertCollection(collectionValue);
  const values: unknown[] = [collection];
  let where = "d.collection = $1";
  if (match) {
    values.push(match.field, match.value);
    where += " AND d.document->'data'->>$2 = $3";
  }
  const result = await queryPostgres<DocumentRow & { organization_id: string }>(`SELECT d.organization_id, d.document FROM platform_documents d
    JOIN platform_organizations o ON o.id = d.organization_id WHERE ${where} ORDER BY d.updated_at DESC`, values);
  return result.rows.map((row) => ({ orgId: row.organization_id, document: asObject(row.document) }));
}
/** listDocuments with only `id` and the named top-level `data` fields; absent fields are left out. */
export async function listDocumentFields(orgId: string, collectionValue: string, fields: string[]) {
  await ensurePostgresPlatformStorage();
  const collection = assertCollection(collectionValue);
  // The organization check and the read are one round trip, as in orgScopedDocuments.
  const id = sanitizeId(orgId, "organization_id");
  const result = await queryPostgres<{ document: JsonObject | null }>(`SELECT CASE WHEN d.document IS NULL THEN NULL ELSE jsonb_build_object('id', d.document->'id', 'data',
      COALESCE((SELECT jsonb_object_agg(key, value) FROM jsonb_each(d.document->'data') WHERE key = ANY($3::text[])), '{}'::jsonb)) END AS document
    FROM platform_organizations o LEFT JOIN platform_documents d ON d.organization_id = o.id AND d.collection = $2
    WHERE o.id = $1 ORDER BY d.updated_at DESC`, [id, collection, fields]);
  if (!result.rows.length) throw notFound("not_found", "The requested platform record was not found.");
  return result.rows.filter((row) => row.document !== null).map((row) => asObject(row.document));
}
/**
 * Several documents of one collection in one round trip: the answer has one
 * entry per requested id, in order, null where there is no such document.
 * Throws like readDocument when the organization does not exist or an id is
 * malformed.
 */
export async function readDocuments(orgId: string, collectionValue: string, documentIds: string[]) {
  await ensurePostgresPlatformStorage();
  const collection = assertCollection(collectionValue);
  const ids = documentIds.map((documentId) => sanitizeId(documentId, "document_id"));
  const found = await orgScopedDocuments(orgId, "platform_documents", "d.collection = $2 AND d.id = ANY($3::text[])", [collection, ids]);
  const byId = new Map(found.map((document) => [String(document.id), document]));
  return ids.map((id) => byId.get(id) ?? null);
}
export async function readDocument(orgId: string, collectionValue: string, documentId: string) {
  await ensurePostgresPlatformStorage();
  const collection = assertCollection(collectionValue);
  return orgScopedDocument(orgId, "platform_documents", "d.collection = $2 AND d.id = $3", [collection, sanitizeId(documentId, "document_id")]);
}
export async function upsertDocument(orgId: string, collectionValue: string, input: JsonObject = {}, options: { replace?: boolean; createOnly?: boolean; mustExist?: boolean; contactsProjection?: boolean } = {}) {
  await ensurePostgresPlatformStorage();
  const collection = assertCollection(collectionValue);
  const organizationId = sanitizeId(orgId, "organization_id");
  const id = input.id ? sanitizeId(input.id, "document_id") : generateId(generatedDocumentPrefix(collection));
  return withPostgresTransaction(async (client) => {
    await ensureOrg(client, organizationId);
    // A row lock cannot serialize concurrent creates while the row is absent.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`platform-document:${organizationId}:${collection}:${id}`]);
    const result = await client.query<DocumentRow>("SELECT document FROM platform_documents WHERE organization_id = $1 AND collection = $2 AND id = $3 FOR UPDATE", [organizationId, collection, id]);
    const current = result.rows[0] ? asObject(result.rows[0].document) : null;
    const expected = Number(input.expected_revision ?? 0);
    if (current && options.createOnly) throw conflict("document_exists", "This immutable record already exists.");
    if (!current && expected) throw conflict("revision_conflict", "The expected document no longer exists.");
    if (!current && options.mustExist) throw notFound("document_missing", "The document no longer exists.");
    if (current && expected && expected !== Number(current.revision ?? 0)) throw conflict("revision_conflict", "Document revision does not match.");
    const now = nowIso();
    let data = asObject(input.data); const metadata = asObject(input.metadata);
    if (["projects", "customers", "resource_custom_fields","organization_custom_fields", "users"].includes(collection)) {
      const fields = await import("../custom_fields/records.js");
      await withPlatformPostgresClient(client, async () => {
        data = (await import("./storage.js")).guardProjectContacts(collection, data, asObject(current?.data), options);
        data = await fields.prepareStoredFields(orgId, collection, data, asObject(current?.data));
        await fields.validateStoredFields(orgId, collection, data, asObject(current?.data), options.replace, id);
      });
    }
    const next = current ? { ...current, data: options.replace ? data : { ...asObject(current.data), ...data }, metadata: options.replace ? metadata : { ...asObject(current.metadata), ...metadata }, revision: Number(current.revision ?? 0) + 1, updated_at: now }
      : { schema_version: SCHEMA_VERSION, id, organization_id: organizationId, collection, data, metadata, revision: 1, created_at: now, updated_at: now };
    await client.query(`INSERT INTO platform_documents(organization_id, collection, id, document, updated_at) VALUES ($1,$2,$3,$4::jsonb,now())
      ON CONFLICT (organization_id, collection, id) DO UPDATE SET document = EXCLUDED.document, updated_at = now()`, [organizationId, collection, id, JSON.stringify(next)]);
    if (LOOKUP_DOCUMENT_COLLECTIONS.includes(collection)) await writeLookups(client, organizationId, collection, id, documentLookupKeys(collection, current), documentLookupKeys(collection, next));
    // A project's events and calendar events are indexed in this transaction (docs/architecture/schedule-events.md).
    if (SCHEDULE_INDEX_COLLECTIONS.includes(collection)) await syncScheduleIndex(client, organizationId, collection, id, current, next);
    return next;
  });
}
export async function deleteDocument(orgId: string, collectionValue: string, documentId: string) {
  await ensurePostgresPlatformStorage();
  const collection = assertCollection(collectionValue); const organizationId = sanitizeId(orgId, "organization_id"); const id = sanitizeId(documentId, "document_id");
  return withPostgresTransaction(async (client) => {
    await ensureOrg(client, organizationId);
    const existing = await documentByQuery(client, "SELECT document FROM platform_documents WHERE organization_id = $1 AND collection = $2 AND id = $3 FOR UPDATE", [organizationId, collection, id]);
    await client.query("DELETE FROM platform_documents WHERE organization_id = $1 AND collection = $2 AND id = $3", [organizationId, collection, id]);
    if (LOOKUP_DOCUMENT_COLLECTIONS.includes(collection)) await writeLookups(client, organizationId, collection, id, documentLookupKeys(collection, existing), []);
    if (SCHEDULE_INDEX_COLLECTIONS.includes(collection)) await syncScheduleIndex(client, organizationId, collection, id, existing, null);
    return existing;
  });
}
export async function readGlobal(orgId: string) {
  await ensurePostgresPlatformStorage();
  const organizationId = sanitizeId(orgId, "organization_id");
  // A read takes no row lock: almost every request reads its organization's global document, and a
  // FOR UPDATE here queued them all behind each other across every web node. Only seeding a missing
  // document needs a transaction, and a concurrent seed loses to ON CONFLICT and reads the winner.
  const [existing] = await orgScopedDocuments(organizationId, "platform_documents", "d.collection = 'global' AND d.id = 'global'", []);
  if (existing) return existing;
  return withPostgresTransaction(async (client) => {
    const now = nowIso();
    const doc = { schema_version: SCHEMA_VERSION, id: "global", organization_id: organizationId, collection: "global", data: {}, metadata: {}, revision: 1, created_at: now, updated_at: now };
    await client.query("INSERT INTO platform_documents(organization_id, collection, id, document) VALUES ($1,'global','global',$2::jsonb) ON CONFLICT DO NOTHING", [organizationId, JSON.stringify(doc)]);
    const seeded = await client.query<DocumentRow>("SELECT document FROM platform_documents WHERE organization_id = $1 AND collection = 'global' AND id = 'global'", [organizationId]);
    return asObject(seeded.rows[0]?.document ?? doc);
  });
}
export async function saveGlobal(orgId: string, input: JsonObject = {}, options: { replace?: boolean } = {}) {
  await ensurePostgresPlatformStorage(); const organizationId = sanitizeId(orgId, "organization_id");
  return withPostgresTransaction(async (client) => {
    await ensureOrg(client, organizationId);
    let result = await client.query<DocumentRow>("SELECT document FROM platform_documents WHERE organization_id = $1 AND collection = 'global' AND id = 'global' FOR UPDATE", [organizationId]);
    if (!result.rows[0]) {
      const now = nowIso(); const seed = { schema_version: SCHEMA_VERSION, id: "global", organization_id: organizationId, collection: "global", data: {}, metadata: {}, revision: 1, created_at: now, updated_at: now };
      await client.query("INSERT INTO platform_documents(organization_id,collection,id,document) VALUES ($1,'global','global',$2::jsonb)", [organizationId, JSON.stringify(seed)]);
      result = { ...result, rows: [{ document: seed }], rowCount: 1 };
    }
    const current = asObject(result.rows[0]?.document); const expected = Number(input.expected_revision ?? 0);
    if (expected && expected !== Number(current.revision ?? 0)) throw conflict("revision_conflict", "Global revision does not match.");
    const next = { ...current, data: options.replace ? asObject(input.data) : { ...asObject(current.data), ...asObject(input.data) }, metadata: options.replace ? asObject(input.metadata) : { ...asObject(current.metadata), ...asObject(input.metadata) }, revision: Number(current.revision ?? 0) + 1, updated_at: nowIso() };
    await client.query("UPDATE platform_documents SET document = $2::jsonb, updated_at = now() WHERE organization_id = $1 AND collection = 'global' AND id = 'global'", [organizationId, JSON.stringify(next)]);
    return next;
  });
}

export async function mutateGlobal(orgId: string, mutation: (current: JsonObject) => JsonObject) {
  await ensurePostgresPlatformStorage();
  const organizationId = sanitizeId(orgId, "organization_id");
  return withPostgresTransaction(async (client) => {
    await ensureOrg(client, organizationId);
    const now = nowIso();
    const seed = { schema_version: SCHEMA_VERSION, id: "global", organization_id: organizationId, collection: "global", data: {}, metadata: {}, revision: 1, created_at: now, updated_at: now };
    await client.query("INSERT INTO platform_documents(organization_id,collection,id,document) VALUES ($1,'global','global',$2::jsonb) ON CONFLICT DO NOTHING", [organizationId, JSON.stringify(seed)]);
    const result = await client.query<DocumentRow>("SELECT document FROM platform_documents WHERE organization_id=$1 AND collection='global' AND id='global' FOR UPDATE", [organizationId]);
    const current = asObject(result.rows[0]?.document);
    const patch = mutation(current);
    const next = { ...current, data: { ...asObject(current.data), ...asObject(patch.data) }, metadata: { ...asObject(current.metadata), ...asObject(patch.metadata) }, revision: Number(current.revision ?? 0) + 1, updated_at: nowIso() };
    await client.query("UPDATE platform_documents SET document=$2::jsonb,updated_at=now() WHERE organization_id=$1 AND collection='global' AND id='global'", [organizationId, JSON.stringify(next)]);
    return next;
  });
}

function deriveBranchModuleSummary(moduleId: string, data: JsonObject) {
  if (moduleId === "pricebook") return { item_count: Array.isArray(data.items) ? data.items.length : 0, category_count: new Set((Array.isArray(data.items) ? data.items : []).map((item) => asObject(item).category).filter(Boolean)).size };
  if (moduleId === "presentation_style") return { default_theme: String(data.default_theme || "margin"), marketing_page_count: Array.isArray(data.marketing_pages) ? data.marketing_pages.length : 0 };
  return {};
}
export async function listBranchModules(orgId: string, branchId: string) {
  await ensurePostgresPlatformStorage(); const normalizedBranchId = sanitizeId(branchId || "default", "branch_id");
  return orgScopedDocuments(orgId, "platform_branch_modules", "d.branch_id = $2", [normalizedBranchId], "d.id");
}
export async function readBranchModule(orgId: string, branchId: string, moduleId: string) {
  await ensurePostgresPlatformStorage();
  return orgScopedDocument(orgId, "platform_branch_modules", "d.branch_id = $2 AND d.id = $3", [sanitizeId(branchId || "default", "branch_id"), sanitizeId(moduleId, "module_id")]);
}
export async function saveBranchModule(orgId: string, branchId: string, moduleId: string, input: JsonObject = {}, options: { replace?: boolean } = {}) {
  await ensurePostgresPlatformStorage(); const organizationId = sanitizeId(orgId, "organization_id"); const normalizedBranchId = sanitizeId(branchId || "default", "branch_id"); const id = sanitizeId(moduleId, "module_id");
  const next = await withPostgresTransaction(async (client) => {
    await ensureOrg(client, organizationId);
    const result = await client.query<DocumentRow>("SELECT document FROM platform_branch_modules WHERE organization_id=$1 AND branch_id=$2 AND id=$3 FOR UPDATE", [organizationId, normalizedBranchId, id]);
    const current = result.rows[0] ? asObject(result.rows[0].document) : null; const expected = Number(input.expected_revision ?? 0);
    if (current && expected && expected !== Number(current.revision ?? 0)) throw conflict("revision_conflict", "Branch module revision does not match.");
    const now = nowIso(); const inputData = asObject(input.data); const inputMetadata = asObject(input.metadata);
    const doc: JsonObject = current ? { ...current, data: options.replace ? inputData : { ...asObject(current.data), ...inputData }, metadata: options.replace ? inputMetadata : { ...asObject(current.metadata), ...inputMetadata }, revision: Number(current.revision ?? 0) + 1, updated_at: now }
      : { schema_version: SCHEMA_VERSION, id, organization_id: organizationId, branch_id: normalizedBranchId, module: id, data: inputData, metadata: inputMetadata, revision: 1, created_at: now, updated_at: now };
    doc.metadata = { ...asObject(doc.metadata), kind: "branch_module", summary: { ...deriveBranchModuleSummary(id, asObject(doc.data)), ...asObject(asObject(doc.metadata).summary) } };
    await client.query(`INSERT INTO platform_branch_modules(organization_id,branch_id,id,document) VALUES ($1,$2,$3,$4::jsonb)
      ON CONFLICT (organization_id,branch_id,id) DO UPDATE SET document=EXCLUDED.document,updated_at=now()`, [organizationId, normalizedBranchId, id, JSON.stringify(doc)]);
    if (LOOKUP_BRANCH_MODULES.includes(id)) await writeLookups(client, organizationId, branchModuleLookupCollection(id), normalizedBranchId, branchModuleLookupKeys(id, current), branchModuleLookupKeys(id, doc));
    return doc;
  });
  let branch: JsonObject | null = null; try { branch = await readDocument(organizationId, "branch", normalizedBranchId); } catch { branch = null; }
  const branchData = asObject(branch?.data); const modules = asObject(branchData.modules);
  modules[id] = { module_id: id, document: `branch_data/${normalizedBranchId}/${id}.json`, revision: next.revision, updated_at: next.updated_at, summary: asObject(next.metadata).summary || {} };
  await upsertDocument(organizationId, "branch", { id: normalizedBranchId, data: { name: String(branchData.name || (normalizedBranchId === "default" ? "Default Branch" : normalizedBranchId)), ...branchData, modules }, metadata: { ...asObject(branch?.metadata), kind: "branch" } }, { replace: !!branch });
  return next;
}

function sanitizeFileName(value: unknown, fallback = "upload") { const raw = String(value ?? "").trim().replace(/\\/g, "/").split("/").pop() || fallback; return raw.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || fallback; }
function extensionForMedia(contentType: string, fileName = "") { const ext = fileName.split(".").pop()?.toLowerCase() ?? ""; if (/^[a-z0-9]{2,6}$/.test(ext) && fileName.includes(".")) return ext; return ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg", "application/pdf": "pdf", "video/mp4": "mp4", "video/webm": "webm" } as Record<string,string>)[contentType] || "bin"; }
function mediaKind(contentType: string) { return contentType.startsWith("image/") ? "image" : contentType.startsWith("video/") ? "video" : contentType === "application/pdf" ? "pdf" : "file"; }
function objectKey(orgId: string, mediaId: string, relativePath: string) { return `platform/organizations/${sanitizeId(orgId,"organization_id")}/media/${sanitizeId(mediaId,"media_id")}/${relativePath}`; }
function numberInRange(value: unknown, fallback: number, min: number, max: number) { const parsed = Number(value); return Number.isFinite(parsed) ? Math.max(min, Math.min(max, Math.round(parsed))) : fallback; }
function formatChoice(value: unknown, fallback: "webp"|"jpeg"|"png") { const normalized = String(value ?? "").toLowerCase(); return (["webp","jpeg","png"] as const).includes(normalized as never) ? normalized as "webp"|"jpeg"|"png" : fallback; }
function imageContentType(format: string) { return format === "jpeg" ? "image/jpeg" : format === "png" ? "image/png" : "image/webp"; }
function imageExt(format: string) { return format === "jpeg" ? "jpg" : format === "png" ? "png" : "webp"; }

export async function readMediaMetadata(orgId: string, mediaId: string) {
  await ensurePostgresPlatformStorage();
  return orgScopedDocument(orgId, "platform_media", "d.id = $2", [sanitizeId(mediaId,"media_id")]);
}
export async function storeMediaUpload(orgId: string, input: MediaUploadOptions) {
  await ensurePostgresPlatformStorage(); const organizationId = await ensureOrg({ query: queryPostgres } as DbExecutor, orgId);
  if (!Buffer.isBuffer(input.bytes) || !input.bytes.length) throw badRequest("empty_media_upload", "The uploaded media file is empty.");
  const ownerType = sanitizeId(input.ownerType || "organization", "owner_type"); const ownerId = sanitizeId(input.ownerId || organizationId,"owner_id"); const slot = sanitizeId(input.slot || "media","slot");
  const mediaId = input.id ? sanitizeId(input.id,"media_id") : input.replaceSlot ? sanitizeId(`${ownerType}_${ownerId}_${slot}`,"media_id") : generateId("media");
  const fileName = sanitizeFileName(input.fileName); const contentType = String(input.contentType || "application/octet-stream").toLowerCase(); const ext = extensionForMedia(contentType,fileName);
  const originalVariant: MediaVariant = { path:`original/original.${ext}`, content_type:contentType, file_name:fileName, size_bytes:input.bytes.length };
  const variants: Record<string, MediaVariant> = { original: originalVariant };
  const pendingWrites: {key:string;bytes:Buffer;contentType:string}[]=[{key:objectKey(organizationId,mediaId,originalVariant.path),bytes:input.bytes,contentType}];
  const warnings: string[] = []; let width: number|null = null; let height: number|null = null;
  const thumbnails = uploadThumbnailSettings(ownerType, slot, input.thumbnails); const thumbInput = thumbnails === false ? { enabled:false } : asObject(thumbnails); const compressionInput = input.compression === false ? {enabled:false} : asObject(input.compression);
  const sizes = [...new Set((Array.isArray(thumbInput.sizes) ? thumbInput.sizes : [160,320,640]).map((v)=>numberInRange(v,0,32,2400)).filter(Boolean))].sort((a,b)=>a-b);
  const settings = { thumbnails:{ enabled:thumbInput.enabled!==false, sizes:sizes.length?sizes:[160,320,640], quality:mediaQuality(thumbInput.quality,78,35,95), format:formatChoice(thumbInput.format,"webp"), largeOnly:thumbInput.large_only!==false&&thumbInput.largeOnly!==false, largeThreshold:numberInRange(thumbInput.large_threshold??thumbInput.largeThreshold,1024,128,8000)}, compression:{ enabled:compressionInput.enabled!==false, maxWidth:numberInRange(compressionInput.max_width??compressionInput.maxWidth,2400,320,12000), quality:mediaQuality(compressionInput.quality,82,35,98), format:formatChoice(compressionInput.format,"webp"), variant:String(compressionInput.variant||"").trim()?sanitizeId(compressionInput.variant,"variant"):"" } };
  if (mediaKind(contentType)==="image" && !["image/svg+xml","image/gif"].includes(contentType)) try {
    const sharp = (await import("sharp")).default; const info = await sharp(input.bytes,{failOn:"none"}).metadata(); width=info.width??null; height=info.height??null; originalVariant.width=width; originalVariant.height=height; const largest=Math.max(width||0,height||0);
    const render = async (variant:string, maxWidth:number, maxHeight:number|undefined, format:"webp"|"jpeg"|"png", quality:number) => { let pipeline=sharp(input.bytes,{failOn:"none"}).rotate().resize({width:maxWidth,height:maxHeight,fit:"inside",withoutEnlargement:true}); pipeline=format==="jpeg"?pipeline.jpeg({quality,mozjpeg:true}):format==="png"?pipeline.png({compressionLevel:9}):pipeline.webp({quality}); const generated=await pipeline.toBuffer({resolveWithObject:true}); const name=`${variant}.${imageExt(format)}`; const relative=`renditions/${name}`; pendingWrites.push({key:objectKey(organizationId,mediaId,relative),bytes:generated.data,contentType:imageContentType(format)}); variants[variant]={path:relative,content_type:imageContentType(format),file_name:name,size_bytes:generated.data.length,width:generated.info.width??null,height:generated.info.height??null}; };
    if(settings.compression.enabled&&largest>settings.compression.maxWidth) await render(settings.compression.variant||`display_${settings.compression.maxWidth}`,settings.compression.maxWidth,undefined,settings.compression.format,settings.compression.quality);
    if(settings.thumbnails.enabled&&(!settings.thumbnails.largeOnly||largest>=settings.thumbnails.largeThreshold)) for(const size of settings.thumbnails.sizes) await render(`thumb_${size}`,size,size,settings.thumbnails.format,settings.thumbnails.quality);
  } catch(error) { warnings.push(error instanceof Error?error.message:"Image processing failed."); }
  const { withStorageAllowance } = await import("../platform-billing/storage-allowance.js");
  return withStorageAllowance(orgId,mediaId,Object.values(variants).reduce((sum,v)=>sum+Number(v.size_bytes||0),0),async()=>{
  for(const file of pendingWrites)await putSharedObject(file.key,file.bytes,file.contentType);
  const markup = await writeInitialMarkup(organizationId,mediaId,input.markup); const now=nowIso();
  const metadata: JsonObject = { schema_version:SCHEMA_VERSION,id:mediaId,organization_id:organizationId,scope:String(input.scope||input.collection||ownerType),collection:String(input.collection||""),owner:{type:ownerType,id:ownerId,slot},kind:mediaKind(contentType),content_type:contentType,file_name:fileName,size_bytes:input.bytes.length,width,height,variants,renditions:Object.entries(variants).filter(([key])=>key!=="original").map(([variant,value])=>({variant,...value})),markup,processing:{thumbnails:settings.thumbnails,compression:settings.compression,warnings},metadata:asObject(input.metadata),created_at:now,updated_at:now };
  await queryPostgres(`INSERT INTO platform_media(organization_id,id,document) VALUES($1,$2,$3::jsonb) ON CONFLICT(organization_id,id) DO UPDATE SET document=EXCLUDED.document,updated_at=now()`,[organizationId,mediaId,JSON.stringify(metadata)]);
  return metadata;
  });
}
async function writeInitialMarkup(orgId:string,mediaId:string,input:unknown) { const markup=asObject(input); const layers=[]; for(const raw of Array.isArray(markup.layers)?markup.layers:[]) { const layer=asObject(raw); const id=sanitizeId(layer.id||layer.layer_id||`layer_${layers.length+1}`,"markup_layer_id"); const saved=await writeMarkup(orgId,mediaId,id,asObject(layer.data??layer.markup??layer),{name:String(layer.name||id),source:String(layer.source||"upload")}); layers.push({id,path:`markup/${id}.json`,revision:saved.revision,updated_at:saved.updated_at,name:String(layer.name||id),source:String(layer.source||"upload")}); } return {layers,current_layer_id:String(markup.current_layer_id||markup.currentLayerId||asObject(layers[0]).id||"")||null}; }
async function writeMarkupWithClient(client: DbExecutor, orgId:string,mediaId:string,layerId:string,data:JsonObject,metadata:JsonObject) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`platform-media-markup:${orgId}:${mediaId}:${layerId}`]);
  const now=nowIso();
  const found=await client.query<DocumentRow>("SELECT document FROM platform_media_markup WHERE organization_id=$1 AND media_id=$2 AND id=$3 FOR UPDATE",[orgId,mediaId,layerId]);
  const current=found.rows[0]?asObject(found.rows[0].document):null;
  const layer={schema_version:SCHEMA_VERSION,id:layerId,media_id:mediaId,organization_id:orgId,data:asObject(data),metadata:{...asObject(current?.metadata),...asObject(metadata)},revision:Number(current?.revision??0)+1,created_at:String(current?.created_at||now),updated_at:now};
  await client.query(`INSERT INTO platform_media_markup(organization_id,media_id,id,document) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(organization_id,media_id,id) DO UPDATE SET document=EXCLUDED.document,updated_at=now()`,[orgId,mediaId,layerId,JSON.stringify(layer)]);
  return layer;
}
async function writeMarkup(orgId:string,mediaId:string,layerId:string,data:JsonObject,metadata:JsonObject) {
  await ensurePostgresPlatformStorage();
  return withPostgresTransaction((client) => writeMarkupWithClient(client, orgId, mediaId, layerId, data, metadata));
}
export async function readMediaMarkupLayer(orgId:string,mediaId:string,layerId:string) { await readMediaMetadata(orgId,mediaId); return documentByQuery({query:queryPostgres} as DbExecutor,"SELECT document FROM platform_media_markup WHERE organization_id=$1 AND media_id=$2 AND id=$3",[sanitizeId(orgId,"organization_id"),sanitizeId(mediaId,"media_id"),sanitizeId(layerId,"markup_layer_id")]); }
export async function saveMediaMarkupLayer(orgId:string,mediaId:string,layerId:string,data:JsonObject={},metadata:JsonObject={}) {
  await ensurePostgresPlatformStorage();
  const organizationId=sanitizeId(orgId,"organization_id"), normalizedMediaId=sanitizeId(mediaId,"media_id"), id=sanitizeId(layerId,"markup_layer_id");
  return withPostgresTransaction(async (client) => {
    const found = await client.query<DocumentRow>("SELECT document FROM platform_media WHERE organization_id=$1 AND id=$2 FOR UPDATE", [organizationId, normalizedMediaId]);
    if (!found.rows[0]) throw notFound("not_found", "The requested platform record was not found.");
    const media=asObject(found.rows[0].document);
    const layer=await writeMarkupWithClient(client,organizationId,normalizedMediaId,id,data,metadata);
    const markup=asObject(media.markup); const layers=Array.isArray(markup.layers)?markup.layers.map(asObject):[];
    const reference={id,path:`markup/${id}.json`,revision:layer.revision,updated_at:layer.updated_at,...asObject(metadata)};
    const index=layers.findIndex((entry)=>String(entry.id||entry.layer_id)===id); if(index>=0) layers[index]={...layers[index],...reference}; else layers.push(reference);
    const next={...media,markup:{...markup,layers,current_layer_id:markup.current_layer_id||id},updated_at:nowIso()};
    await client.query("UPDATE platform_media SET document=$3::jsonb,updated_at=now() WHERE organization_id=$1 AND id=$2",[organizationId,normalizedMediaId,JSON.stringify(next)]);
    return {media:next,layer};
  });
}
export async function listMedia(orgId:string) { await ensurePostgresPlatformStorage(); return orgScopedDocuments(orgId, "platform_media", "TRUE", [], "d.updated_at DESC"); }
export async function mediaStorageUsage(orgId:string) { const media=await listMedia(orgId); const used=media.reduce<number>((total,item)=>{const values=Object.values(asObject(item.variants)); const variants=values.reduce<number>((sum,value)=>sum+Math.max(0,Number(asObject(value).size_bytes||0)),0); return total+(variants||Math.max(0,Number(item.size_bytes||0)));},0); return {organization_id:sanitizeId(orgId,"organization_id"),used_bytes:used,media_count:media.length,updated_at:nowIso()}; }
/** Writes one file of a media record (a rendition added after upload, such as a video poster). */
export async function writeMediaObject(orgId:string,mediaId:string,relativePath:string,bytes:Buffer,contentType:string) { await putSharedObject(objectKey(orgId,mediaId,relativePath),bytes,contentType); }
export async function readMediaFile(orgId:string,mediaId:string,variantValue="original") { const metadata=await readMediaMetadata(orgId,mediaId); const variant=sanitizeId(variantValue||"original","variant"); const entry=mediaVariantEntry(metadata,variant); const relative=String(entry.path||""); if(!relative||relative.includes("..")||relative.startsWith("/")) throw notFound("media_variant_not_found","The requested media variant was not found."); const bytes=await getSharedObject(objectKey(orgId,mediaId,relative)); if(!bytes) throw notFound("media_variant_not_found","The requested media variant was not found."); return {metadata,variant,contentType:String(entry.content_type||metadata.content_type||"application/octet-stream"),fileName:String(entry.file_name||metadata.file_name||mediaId),bytes}; }

/** Control state is shared across replicas; mutation also locks absent keys. */
export async function readControlDocument(namespace: string, id: string) {
  await ensurePostgresPlatformStorage();
  const result = await queryPostgres<DocumentRow>("SELECT document FROM platform_control_documents WHERE namespace = $1 AND id = $2", [namespace, id]);
  return result.rows[0] ? asObject(result.rows[0].document) : null;
}
export async function mutateControlDocument(namespace: string, id: string, mutate: (current: JsonObject | null) => JsonObject | null) {
  await ensurePostgresPlatformStorage();
  return withPostgresTransaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify(["platform-control", namespace, id])]);
    const result = await client.query<DocumentRow>("SELECT document FROM platform_control_documents WHERE namespace = $1 AND id = $2 FOR UPDATE", [namespace, id]);
    const next = mutate(result.rows[0] ? asObject(result.rows[0].document) : null);
    if (next === null) await client.query("DELETE FROM platform_control_documents WHERE namespace = $1 AND id = $2", [namespace, id]);
    else await client.query("INSERT INTO platform_control_documents(namespace, id, document) VALUES ($1, $2, $3::jsonb) ON CONFLICT (namespace, id) DO UPDATE SET document = EXCLUDED.document, updated_at = now()", [namespace, id, JSON.stringify(next)]);
    return next;
  });
}
export async function rotateAuthSessionCsrf(sessionId: string) {
  await ensurePostgresPlatformStorage();
  return withPostgresTransaction(async client => {
    const idHash = hashId(sessionId);
    const current = await documentByQuery(client, "SELECT document FROM platform_sessions WHERE id_hash = $1 FOR UPDATE", [idHash]);
    if (current.revoked_at) throw notFound("session_revoked", "The platform session has been revoked.");
    const expiry = Date.parse(String(current.expires_at || ""));
    if (!Number.isFinite(expiry) || expiry <= Date.now()) throw notFound("session_expired", "The platform session has expired.");
    const next = { ...current, csrf_token: randomBytes(24).toString("base64url"), updated_at: nowIso(), last_seen_at: nowIso() };
    await client.query("UPDATE platform_sessions SET document = $2::jsonb, updated_at = now() WHERE id_hash = $1", [idHash, JSON.stringify(next)]);
    return next;
  });
}
export async function createAccountDevice(input: JsonObject = {}) {
  const now = nowIso();
  const deviceId = randomBytes(32).toString("base64url");
  const record = { schema_version: SCHEMA_VERSION, id_hash: hashId(deviceId), created_at: now, updated_at: now, last_seen_at: now, accounts: Array.isArray(input.accounts) ? input.accounts : [], metadata: asObject(input.metadata) };
  await mutateControlDocument("account-devices", record.id_hash, () => record);
  return { deviceId, record };
}
export async function readAccountDevice(deviceId: string) {
  const record = await readControlDocument("account-devices", hashId(deviceId));
  if (!record) throw notFound("account_device_not_found", "The remembered account device was not found.");
  return record;
}
export async function saveAccountDevice(deviceId: string, input: JsonObject) {
  return (await mutateControlDocument("account-devices", hashId(deviceId), current => {
    if (!current) throw notFound("account_device_not_found", "The remembered account device was not found.");
    const now = nowIso();
    return { ...current, ...input, id_hash: hashId(deviceId), created_at: current.created_at, updated_at: now, last_seen_at: now, accounts: Array.isArray(input.accounts) ? input.accounts : current.accounts, metadata: { ...asObject(current.metadata), ...asObject(input.metadata) } };
  }))!;
}
export async function deleteAccountDevice(deviceId: string) {
  await mutateControlDocument("account-devices", hashId(deviceId), () => null);
}
export async function mutateMediaMetadata(orgId: string, mediaId: string, mutate: (current: JsonObject) => JsonObject) {
  await ensurePostgresPlatformStorage();
  return withPostgresTransaction(async client => {
    const keys = [sanitizeId(orgId, "organization_id"), sanitizeId(mediaId, "media_id")];
    const current = await documentByQuery(client, "SELECT document FROM platform_media WHERE organization_id = $1 AND id = $2 FOR UPDATE", keys);
    const next: JsonObject = { ...mutate(current), id: current.id, organization_id: current.organization_id, updated_at: nowIso() };
    await client.query("UPDATE platform_media SET document = $3::jsonb, updated_at = now() WHERE organization_id = $1 AND id = $2", [...keys, JSON.stringify(next)]);
    return next;
  });
}
