import pg, { type Pool, type PoolClient, type PoolConfig, type QueryResultRow } from "pg";
import { readFileSync } from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";

import { env } from "../config/env.js";
import { notePostgresCheckout } from "../request_context.js";

const { Pool: PgPool } = pg;

let applicationPool: Pool | null = null;
let poolMetrics = { acquisitions: 0, acquisition_failures: 0, wait_ms: 0, max_wait_ms: 0 };
// When work on an application-pool connection last finished without an error. Readiness reads this instead of
// running its own query in front of the load balancer (src/runtime_health.ts).
let lastAnswerAt = 0;
export function postgresLastAnswerAt() {
  return lastAnswerAt;
}
/** The application pool as it is now, without creating it: connections open, idle, and callers waiting for one. */
export function postgresPoolSnapshot() {
  if (!applicationPool) return null;
  return { max: env.postgresPoolMax, total: applicationPool.totalCount, idle: applicationPool.idleCount, waiting: applicationPool.waitingCount };
}

// Platform SQL stores opt into this context so calls into the existing core
// participate in the same transaction, including when the pool has one slot.
const platformTransactionClient = new AsyncLocalStorage<PoolClient>();
export function withPlatformPostgresClient<T>(client: PoolClient, operation: () => Promise<T>): Promise<T> {
  return platformTransactionClient.run(client, operation);
}
/** Whether this code runs inside a platform transaction (its reads may see uncommitted writes). */
export function inPlatformPostgresTransaction() {
  return Boolean(platformTransactionClient.getStore());
}
// Counts finished writes in this process: every committed transaction, every statement outside one that is not a
// plain read, every direct client checkout. The company cache (platform/company-cache.ts) re-reads its versions
// when this changes, so a request sees its own writes.
let writeGeneration = 0;
export function postgresWriteGeneration() { return writeGeneration; }
const READ_ONLY_STATEMENT = /^\s*(?:SELECT|WITH)\b/i;
const WRITING_KEYWORD = /\b(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|FOR\s+UPDATE|nextval|setval|pg_advisory)\b/i;
function isPlainRead(text: string) { return READ_ONLY_STATEMENT.test(text) && !WRITING_KEYWORD.test(text); }
/** Runs outside any platform transaction: work that must not commit or roll back with the caller's. */
export function outsidePlatformPostgresClient<T>(operation: () => T): T {
  return platformTransactionClient.exit(operation);
}
let adminPool: Pool | null = null;
let bootstrapPromise: Promise<{ appUser: string; database: string; grantsAttempted: boolean }> | null = null;

const SSL_CONNECTION_PARAMETERS = [
  "ssl", "sslmode", "sslcert", "sslkey", "sslrootcert", "sslnegotiation", "uselibpqcompat"
] as const;

export function connectionStringWithExternalTlsConfig(connectionString: string) {
  if (!env.databaseCaCertPath.trim()) return connectionString;
  const parsed = new URL(connectionString);
  for (const name of SSL_CONNECTION_PARAMETERS) parsed.searchParams.delete(name);
  return parsed.toString();
}

export function isFirstMeasurePostgresEnabled() {
  return env.firstmeasureDatabaseMode === "postgres";
}

/**
 * Session settings for a connection. Every connection gets the statement timeout. The application pool also gets a
 * lock timeout and an idle-in-transaction timeout (scaling audit 2026-12-04, request-path finding 8): without them a
 * request stuck behind a lock, or one that opened a transaction and stalled, kept its pool slot and its locks.
 * Dedicated clients (session advisory locks held for a whole task) and the administrator pool keep only the
 * statement timeout, as before.
 */
export function postgresSessionOptions(applicationPoolSettings: boolean, settings = {
  statementTimeoutMs: env.postgresStatementTimeoutMs,
  lockTimeoutMs: env.postgresLockTimeoutMs,
  idleInTransactionTimeoutMs: env.postgresIdleInTransactionTimeoutMs
}) {
  const options = [`-c statement_timeout=${Math.floor(settings.statementTimeoutMs)}`];
  if (applicationPoolSettings && settings.lockTimeoutMs > 0) options.push(`-c lock_timeout=${Math.floor(settings.lockTimeoutMs)}`);
  if (applicationPoolSettings && settings.idleInTransactionTimeoutMs > 0) {
    options.push(`-c idle_in_transaction_session_timeout=${Math.floor(settings.idleInTransactionTimeoutMs)}`);
  }
  return options.join(" ");
}

function poolConfig(connectionString: string, max: number, applicationPoolSettings = false): PoolConfig {
  const config: PoolConfig = {
    // pg parses connectionString after the surrounding config and lets URL SSL
    // parameters overwrite config.ssl. Remove them when a pinned CA is supplied.
    connectionString: connectionStringWithExternalTlsConfig(connectionString),
    max,
    connectionTimeoutMillis: env.postgresConnectionTimeoutMs,
    idleTimeoutMillis: env.postgresIdleTimeoutMs,
    application_name: `firstmeasure-v1-${process.pid}`,
    options: postgresSessionOptions(applicationPoolSettings)
  };
  if (env.databaseCaCertPath.trim()) {
    const certificatePath = path.resolve(process.cwd(), env.databaseCaCertPath);
    config.ssl = {
      ca: readFileSync(certificatePath, "utf8"),
      rejectUnauthorized: true
    };
  }
  return config;
}

export function getPostgresPool(): Pool {
  if (!isFirstMeasurePostgresEnabled()) {
    throw new Error("PostgreSQL is not enabled for FirstMeasure.");
  }
  if (!env.databaseUrl.trim()) {
    throw new Error("FIRSTMEASURE_DATABASE_MODE=postgres requires DATABASE_URL.");
  }
  if (!applicationPool) {
    applicationPool = new PgPool(poolConfig(env.databaseUrl, env.postgresPoolMax, true));
    setInterval(() => {
      if (!applicationPool) return;
      console.info(JSON.stringify({ event: 'firstmeasure_database_pool', pid: process.pid, window_seconds: 60,
        total: applicationPool.totalCount, idle: applicationPool.idleCount, waiting: applicationPool.waitingCount, ...poolMetrics }));
      poolMetrics = { acquisitions: 0, acquisition_failures: 0, wait_ms: 0, max_wait_ms: 0 };
    }, 60_000).unref();
    applicationPool.on("error", (error) => {
      console.error("Unexpected idle PostgreSQL application connection error", error);
    });
  }
  return applicationPool;
}

export function getPostgresAdminPool(): Pool | null {
  if (!env.databaseAdminUrl.trim()) return null;
  if (!adminPool) {
    adminPool = new PgPool(poolConfig(env.databaseAdminUrl, 1));
    adminPool.on("error", (error) => {
      console.error("Unexpected idle PostgreSQL administrator connection error", error);
    });
  }
  return adminPool;
}

// Counts pool checkouts and statements made while `measurePostgresUsage` runs.
// The counters are process-wide (request context does not survive every
// framework hop), so measure one operation at a time. Used to keep the number
// of round trips an ordinary request makes small; see tests/postgres-request-usage.test.ts.
export type PostgresUsage = { acquisitions: number; queries: number; statements?: string[] };
let activeUsage: PostgresUsage | null = null;
export async function measurePostgresUsage<T>(operation: () => Promise<T>, options: { keepStatements?: boolean } = {}) {
  if (activeUsage) throw new Error("measurePostgresUsage does not nest.");
  const usage: PostgresUsage = { acquisitions: 0, queries: 0, ...(options.keepStatements ? { statements: [] } : {}) };
  activeUsage = usage;
  try { return { result: await operation(), usage }; }
  finally { activeUsage = null; }
}
function countQuery(text: string) {
  const usage = activeUsage;
  if (!usage) return;
  usage.queries++;
  usage.statements?.push(text.replace(/\s+/g, " ").slice(0, 160));
}

export async function queryPostgres<T extends QueryResultRow = QueryResultRow>(
  text: string,
  values: unknown[] = []
) {
  const existing = platformTransactionClient.getStore();
  countQuery(text);
  if (existing) return existing.query<T>(text, values);
  const read = isPlainRead(text);
  return withPostgresClient(client => client.query<T>(text, values), read);
}

// Session advisory locks must not occupy the application's only pool slot.
// Callers own this connection and must close it in finally to release the lock.
export function createPostgresDedicatedClient(applicationName: string) {
  if (!isFirstMeasurePostgresEnabled() || !env.databaseUrl.trim()) {
    throw new Error("A PostgreSQL application connection is required.");
  }
  return new pg.Client({ ...poolConfig(env.databaseUrl, 1), application_name: applicationName });
}

export async function withPostgresClient<T>(fn: (client: PoolClient) => Promise<T>, plainRead = false): Promise<T> {
  const started = performance.now();
  let client: PoolClient;
  try { client = await getPostgresPool().connect(); }
  catch (error) { poolMetrics.acquisition_failures++; throw error; }
  const waitMs = performance.now() - started;
  poolMetrics.acquisitions++; poolMetrics.wait_ms += waitMs; poolMetrics.max_wait_ms = Math.max(poolMetrics.max_wait_ms, waitMs);
  // The request this checkout belongs to, for its completion log line (src/request_context.ts).
  notePostgresCheckout(waitMs);
  const usage = activeUsage;
  if (usage) {
    usage.acquisitions++;
    if (usage.statements) usage.statements.push(`checkout ${String(new Error().stack).split("\n").slice(2)
      .filter(line => !/postgres\.ts|sql_store\.ts|node:|node_modules/.test(line)).slice(0, 4)
      .map(line => line.trim().replace(/^at /, "").replace(/\(?(?:file:\/\/\/)?[A-Za-z]:.*?public[\\/]v1[\\/]/, "").replace(/\)$/, "")).join(" < ")}`);
  }
  // A connection the database closes while it is checked out (idle in a transaction for too long, a restart) emits
  // "error" on the client. Unheard, that event would end the process; heard, the caller's next statement fails and
  // the pool discards the connection on release.
  const onConnectionError = (error: Error) => {
    console.error(JSON.stringify({ event: "firstmeasure_database_connection_lost", pid: process.pid, message: String(error?.message ?? error).slice(0, 300) }));
  };
  client.on("error", onConnectionError);
  try {
    const result = await fn(client);
    lastAnswerAt = Date.now();
    return result;
  } finally {
    client.removeListener("error", onConnectionError);
    client.release();
    if (!plainRead) writeGeneration++;
  }
}

export async function withPostgresTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const existing = platformTransactionClient.getStore();
  if (existing) return fn(existing);
  return withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  });
}

function quoteIdentifier(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

export function bootstrapPostgresApplicationUser() {
  bootstrapPromise ??= performPostgresApplicationUserBootstrap().catch((error) => {
    bootstrapPromise = null;
    throw error;
  });
  return bootstrapPromise;
}

async function performPostgresApplicationUserBootstrap() {
  const appPool = getPostgresPool();
  const appIdentity = await appPool.query<{ current_user: string; current_database: string }>(
    "SELECT current_user, current_database() AS current_database"
  );
  const appUser = String(appIdentity.rows[0]?.current_user ?? "");
  const database = String(appIdentity.rows[0]?.current_database ?? "");
  if (!appUser || !database) throw new Error("Could not resolve the PostgreSQL application identity.");

  // Only the first clustered process performs deployment-time grants. Opening
  // an administrator pool in every web worker wastes scarce managed-Postgres
  // connections and can cause a connection storm during a 44-worker restart.
  const clusterWorkerId = String(process.env.V1_CLUSTER_WORKER ?? "").trim();
  if (clusterWorkerId && clusterWorkerId !== "1") {
    return { appUser, database, grantsAttempted: false };
  }

  const admin = getPostgresAdminPool();
  if (!admin) return { appUser, database, grantsAttempted: false };
  try {
    const adminIdentity = await admin.query<{ current_user: string; current_database: string }>(
      "SELECT current_user, current_database() AS current_database"
    );
    if (String(adminIdentity.rows[0]?.current_user ?? "") === appUser) {
      return { appUser, database, grantsAttempted: false };
    }
    const adminDatabase = String(adminIdentity.rows[0]?.current_database ?? "");
    if (adminDatabase !== database) {
      throw new Error(
        `DATABASE_ADMIN_URL connects to database '${adminDatabase}', but DATABASE_URL connects to '${database}'. ` +
        "Select the firstmeasure database for both DigitalOcean connection strings."
      );
    }

    await admin.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${quoteIdentifier(database)} TO ${quoteIdentifier(appUser)}`);
    await admin.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${quoteIdentifier(appUser)}`);
    return { appUser, database, grantsAttempted: true };
  } finally {
    adminPool = null;
    await admin.end().catch(() => undefined);
  }
}

export async function closePostgresPools() {
  const pools = [applicationPool, adminPool].filter((pool): pool is Pool => Boolean(pool));
  applicationPool = null;
  adminPool = null;
  bootstrapPromise = null;
  await Promise.all(pools.map((pool) => pool.end()));
}
