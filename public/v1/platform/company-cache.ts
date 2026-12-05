import { AsyncLocalStorage } from "node:async_hooks";

import {
  inPlatformPostgresTransaction,
  isFirstMeasurePostgresEnabled,
  postgresWriteGeneration,
  queryPostgres
} from "../src/database/postgres.js";

/**
 * Company data cached per process, exact across processes and nodes
 * (docs/architecture/company-cache.md).
 *
 * Every organization has a version row in `platform_cache_versions`, and one
 * row, `@platform`, covers platform-wide data. A trigger on every table a cached
 * read uses bumps the row of the organization it wrote, in the writer's own
 * transaction (deferred to commit). A cached value is labelled with the version
 * read before it was loaded and is reused only while the version is unchanged,
 * so the next request on any process after a write rebuilds it.
 *
 * A request reads the versions it needs in one query and keeps them until this
 * process writes anything (`postgresWriteGeneration`), so a request sees its own
 * writes. Outside a request, inside a database transaction, in file/SQLite mode
 * and until every trigger is known to exist, reads go to the database.
 */

export const PLATFORM_SCOPE = "@platform";
export const COMPANY_VERSION_TRIGGER = "company_version_v1";
const BUMP_FUNCTION = "platform_cache_version_bump_v1";

/** The collections of platform_documents a cached read may use; the trigger bumps on these only. */
export const COMPANY_DOCUMENT_COLLECTIONS = ["global", "branch", "users", "organization_departments"] as const;

type TriggerSpec = { table: string; scope: string; filterColumn?: string; filterValues?: readonly string[] };
/** Every table a cached read uses, the column naming its organization (or the platform), and which rows count. */
export const COMPANY_VERSIONED_TABLES: Record<string, TriggerSpec> = Object.fromEntries(([
  { table: "platform_organizations", scope: "id" },
  { table: "platform_documents", scope: "organization_id", filterColumn: "collection", filterValues: COMPANY_DOCUMENT_COLLECTIONS },
  // The departments catalog falls back to each branch's scheduling module (workforce/departments.ts).
  { table: "platform_branch_modules", scope: "organization_id", filterColumn: "id", filterValues: ["scheduling"] },
  { table: "platform_control_documents", scope: PLATFORM_SCOPE, filterColumn: "namespace", filterValues: ["configuration"] },
  { table: "workforce_access_roles", scope: "organization_id" },
  { table: "resource_groups", scope: "organization_id" },
  { table: "resource_group_memberships", scope: "organization_id" },
  { table: "organization_connections", scope: "organization_id" },
  { table: "organization_connection_branches", scope: "organization_id" },
  { table: "organization_connection_capabilities", scope: "organization_id" },
  { table: "platform_billing_records", scope: "organization_id", filterColumn: "kind", filterValues: ["account"] },
  { table: "internal_documents", scope: PLATFORM_SCOPE, filterColumn: "collection", filterValues: ["pricing_config"] }
] satisfies TriggerSpec[]).map((spec) => [spec.table, spec]));

const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

/**
 * DDL that creates the version table, the bump function and the trigger on the
 * named tables (each must exist already). Idempotent and safe to run from many
 * processes at once; the table creator's storage layer runs it with its schema.
 * Changing what a trigger does needs a new trigger name.
 */
export function companyVersionTriggerSql(tables: string[]) {
  const triggers = tables.map((table) => {
    const spec = COMPANY_VERSIONED_TABLES[table];
    if (!spec) throw new Error(`No company version trigger is declared for ${table}.`);
    const args = [spec.scope, spec.filterColumn || "", ...(spec.filterValues || [])].map(literal).join(", ");
    return `
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = ${literal(COMPANY_VERSION_TRIGGER)} AND tgrelid = ${literal(table)}::regclass) THEN
    BEGIN
      CREATE CONSTRAINT TRIGGER ${COMPANY_VERSION_TRIGGER} AFTER INSERT OR UPDATE OR DELETE ON ${table}
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${BUMP_FUNCTION}(${args});
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;`;
  }).join("");
  return `DO $company_version$
BEGIN
  BEGIN
    CREATE TABLE IF NOT EXISTS platform_cache_versions (scope_id TEXT PRIMARY KEY, version BIGINT NOT NULL);
  EXCEPTION WHEN unique_violation OR duplicate_table THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = ${literal(BUMP_FUNCTION)}) THEN
    BEGIN
      CREATE FUNCTION ${BUMP_FUNCTION}() RETURNS trigger LANGUAGE plpgsql AS $bump$
      DECLARE
        old_row JSONB := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END;
        new_row JSONB := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END;
        filter_column TEXT := NULLIF(TG_ARGV[1], '');
        filter_values TEXT[] := TG_ARGV[2:];
      BEGIN
        IF filter_column IS NOT NULL
          AND NOT COALESCE((old_row ->> filter_column) = ANY(filter_values), false)
          AND NOT COALESCE((new_row ->> filter_column) = ANY(filter_values), false) THEN
          RETURN NULL;
        END IF;
        INSERT INTO platform_cache_versions(scope_id, version)
          SELECT DISTINCT scope, 1 FROM unnest(CASE WHEN TG_ARGV[0] = '${PLATFORM_SCOPE}' THEN ARRAY['${PLATFORM_SCOPE}']
            ELSE ARRAY[old_row ->> TG_ARGV[0], new_row ->> TG_ARGV[0]] END) AS scope WHERE scope IS NOT NULL
          ON CONFLICT (scope_id) DO UPDATE SET version = platform_cache_versions.version + 1;
        RETURN NULL;
      END $bump$;
    EXCEPTION WHEN duplicate_function OR unique_violation THEN NULL;
    END;
  END IF;${triggers}
END $company_version$;`;
}

// ---------------------------------------------------------------------------
// Whether the cache may be used: PostgreSQL, and every trigger in place.

const TRIGGER_RECHECK_MS = 10_000;
// Checked again now and then even when complete, so a counted table that appears later without its trigger turns
// the cache off.
const TRIGGER_REVERIFY_MS = 60_000;
let triggersVerified = false;
let triggerCheck: Promise<boolean> | null = null;
let triggerCheckedAt = 0;
let warnedMissing = "";
/**
 * Every counted table that exists has its trigger. A table that does not exist yet holds nothing to cache; the
 * storage layer that creates it installs its trigger in the same step.
 */
async function verifyTriggers() {
  const age = Date.now() - triggerCheckedAt;
  if (triggersVerified && age < TRIGGER_REVERIFY_MS) return true;
  if (triggerCheck) return triggerCheck;
  if (!triggersVerified && triggerCheckedAt && age < TRIGGER_RECHECK_MS) return false;
  triggerCheck = (async () => {
    try {
      const tables = Object.keys(COMPANY_VERSIONED_TABLES);
      const result = await queryPostgres<{ table_name: string; has_trigger: boolean }>(`SELECT t.name AS table_name,
          EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = to_regclass(t.name) AND g.tgname = $2) AS has_trigger
        FROM unnest($1::text[]) AS t(name) WHERE to_regclass(t.name) IS NOT NULL`, [tables, COMPANY_VERSION_TRIGGER]);
      const missing = result.rows.filter((row) => !row.has_trigger).map((row) => row.table_name);
      triggersVerified = !missing.length;
      if (missing.length && warnedMissing !== missing.join(",")) {
        warnedMissing = missing.join(",");
        console.warn(JSON.stringify({ event: "company_cache_disabled", reason: "version triggers missing", tables: missing }));
      }
      if (!missing.length) warnedMissing = "";
      return triggersVerified;
    } catch { triggersVerified = false; return false; }
    finally { triggerCheckedAt = Date.now(); triggerCheck = null; }
  })();
  return triggerCheck;
}

// ---------------------------------------------------------------------------
// Request scope: the versions a request has read.

type RequestScope = { open: boolean; generation: number; versions: Map<string, Promise<number>> };
const requestScopes = new AsyncLocalStorage<RequestScope>();
const scopesByRequest = new WeakMap<object, RequestScope>();
/** For a Fastify onRequest hook: `(request, _reply, done) => runWithCompanyCacheScope(request, done)`. */
export function runWithCompanyCacheScope(request: object, done: () => void) {
  const scope: RequestScope = { open: true, generation: postgresWriteGeneration(), versions: new Map() };
  scopesByRequest.set(request, scope);
  requestScopes.run(scope, done);
}
/** From onResponse: work the request leaves running reads the database again. */
export function closeCompanyCacheScope(request: object) {
  const scope = scopesByRequest.get(request);
  if (!scope) return;
  scope.open = false;
  scope.versions.clear();
  scopesByRequest.delete(request);
}

async function scopeVersion(request: RequestScope, scopeId: string) {
  const generation = postgresWriteGeneration();
  if (generation !== request.generation) { request.generation = generation; request.versions.clear(); }
  let pending = request.versions.get(scopeId);
  if (!pending) {
    // One query reads this scope and the platform row together.
    const wanted = [...new Set([scopeId, PLATFORM_SCOPE])].filter((id) => !request.versions.has(id));
    const read = queryPostgres<{ scope_id: string; version: string }>(
      "SELECT scope_id, version FROM platform_cache_versions WHERE scope_id = ANY($1::text[])", [wanted]
    ).then((result) => new Map(result.rows.map((row) => [row.scope_id, Number(row.version)])));
    for (const id of wanted) {
      const version = read.then((rows) => rows.get(id) ?? 0);
      request.versions.set(id, version);
      version.catch(() => { if (request.versions.get(id) === version) request.versions.delete(id); });
    }
    pending = request.versions.get(scopeId)!;
  }
  return pending;
}

// ---------------------------------------------------------------------------
// The cache: least recently used organizations go first, under a size cap.

type Entry = { version: number; value: unknown; bytes: number; loadedAt: number };
type ScopeEntries = { entries: Map<string, Entry>; bytes: number };
const MAX_SCOPES = Math.max(1, Number(process.env.COMPANY_CACHE_MAX_ORGANIZATIONS || 2000));
const MAX_BYTES = Math.max(1, Number(process.env.COMPANY_CACHE_MAX_BYTES || 256 * 1024 * 1024));
// A safety net only: correctness comes from the version.
const MAX_AGE_MS = 15 * 60_000;
const cache = new Map<string, ScopeEntries>();
let cachedBytes = 0;
// In-flight loads: the loaded value (handed to the caller that started the load) and a private copy (kept, and
// copied again for every other caller), so no caller can see another's changes.
const loading = new Map<string, Promise<{ value: unknown; copy: unknown }>>();
const UNCLONEABLE = Symbol("uncloneable");

function touch(scopeId: string) {
  const scope = cache.get(scopeId);
  if (scope) { cache.delete(scopeId); cache.set(scopeId, scope); }
  return scope;
}
function evict() {
  while (cache.size > MAX_SCOPES || cachedBytes > MAX_BYTES) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cachedBytes -= cache.get(oldest.value)!.bytes;
    cache.delete(oldest.value);
  }
}
/** Keeps `copy`, which nobody else holds. */
function store(scopeId: string, key: string, version: number, copy: unknown) {
  let bytes = 0;
  try { bytes = JSON.stringify(copy)?.length ?? 0; } catch { return; }
  if (bytes > MAX_BYTES / 4) return;
  const scope = touch(scopeId) ?? (cache.set(scopeId, { entries: new Map(), bytes: 0 }), cache.get(scopeId)!);
  const previous = scope.entries.get(key);
  if (previous) { scope.bytes -= previous.bytes; cachedBytes -= previous.bytes; }
  scope.entries.set(key, { version, value: copy, bytes, loadedAt: Date.now() });
  scope.bytes += bytes; cachedBytes += bytes;
  evict();
}

function storedOrganizationId(value: string) {
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

/**
 * The value `load` returns, from this process's cache while the organization's
 * (or, with `platform`, the platform's) version is unchanged. Each caller gets
 * its own copy. Failures are not kept. `load` must read only tables listed in
 * COMPANY_VERSIONED_TABLES (and only the rows their trigger counts).
 */
export async function companyCached<T>(orgId: string, kind: string, key: string, load: () => Promise<T>, options: { platform?: boolean } = {}): Promise<T> {
  const request = requestScopes.getStore();
  if (!request?.open || !isFirstMeasurePostgresEnabled() || inPlatformPostgresTransaction() || !(await verifyTriggers())) return load();
  // The id as storage keeps it (sanitizeId in platform/storage.ts), which is what the triggers bump.
  const scopeId = options.platform ? PLATFORM_SCOPE : storedOrganizationId(orgId);
  if (!scopeId) return load();
  let version: number;
  try { version = await scopeVersion(request, scopeId); } catch { return load(); }
  const entryKey = `${kind}\u0000${key}`;
  const entry = touch(scopeId)?.entries.get(entryKey);
  if (entry && entry.version === version && Date.now() - entry.loadedAt < MAX_AGE_MS) return structuredClone(entry.value) as T;
  // Callers that validated the same version share one load.
  const loadKey = `${scopeId}\u0000${entryKey}\u0000${version}`;
  const joined = loading.get(loadKey);
  if (joined) {
    const shared = await joined;
    return (shared.copy === UNCLONEABLE ? load() : structuredClone(shared.copy)) as T;
  }
  const pending = load().then((value) => {
    // A value that cannot be copied is not cached.
    let copy: unknown = UNCLONEABLE;
    try { copy = structuredClone(value); } catch { /* not cacheable */ }
    if (copy !== UNCLONEABLE) store(scopeId, entryKey, version, copy);
    return { value, copy };
  });
  loading.set(loadKey, pending);
  void pending.then(() => loading.delete(loadKey), () => loading.delete(loadKey));
  return (await pending).value as T;
}

/** Tests: forget everything and re-check the triggers. */
export function resetCompanyCacheForTests() {
  cache.clear(); cachedBytes = 0; loading.clear();
  triggersVerified = false; triggerCheckedAt = 0; triggerCheck = null;
}
export function companyCacheStats() {
  return { organizations: cache.size, bytes: cachedBytes, enabled: triggersVerified };
}
