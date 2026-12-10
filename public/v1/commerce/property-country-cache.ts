import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { env } from "../src/config/env.js";
import { openSqlStore, postgresBindings, type SqlStore } from "../platform/sql_store.js";
import { getPostgresPool, isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { badRequest } from "../platform/errors.js";
import { countryCode } from "./regions.js";

// A verified country is a property fact, not a five-minute price quote. Version
// the key if the resolver's meaning changes; never trust caller-supplied countries.
const VERSION = "v1";
const LEASE_MS = 60_000; // Both providers have a ten-second request timeout.
let database: Pick<SqlStore, "prepare"> | undefined;
const pending = new Map<string, Promise<string>>();
const SCHEMA = `CREATE TABLE IF NOT EXISTS commerce_property_countries (
  cache_key TEXT PRIMARY KEY, country TEXT NOT NULL DEFAULT '',
  verified_at TEXT NOT NULL DEFAULT '', lease_owner TEXT NOT NULL DEFAULT '',
  lease_until BIGINT NOT NULL DEFAULT 0
)`;

function store() {
  if (database) return database;
  if (!isFirstMeasurePostgresEnabled()) {
    return database = openSqlStore({
      id: "commerce-property-countries",
      filename: path.resolve(env.firstmeasureStorageRoot, "property_countries.sqlite"),
      initialize: async db => { await db.exec(SCHEMA); }
    });
  }
  // Use the bounded application pool directly: cache claims must commit even
  // if a caller has a domain transaction that later rolls back. Never attach a
  // paid provider request to that transaction or retain a connection for it.
  const pool = getPostgresPool();
  let ready: Promise<void> | undefined;
  async function initialize() {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["commerce-property-countries-schema-v1"]);
      await client.query(SCHEMA);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }
  async function execute(sql: string, values: unknown[]) {
    ready ??= initialize().catch(error => { ready = undefined; throw error; });
    await ready;
    return pool.query(postgresBindings(sql), values);
  }
  return database = { prepare: sql => ({
    get: async (...values) => (await execute(sql, values)).rows[0],
    all: async (...values) => (await execute(sql, values)).rows,
    run: async (...values) => ({ changes: (await execute(sql, values)).rowCount ?? 0, lastInsertRowid: 0 })
  }) };
}

/** Durable, environment-separated, fleet-wide single flight. No provider call
 * runs with a database transaction/connection held. Fail closed if storage fails:
 * bypassing the cache would silently recreate the paid-request storm. */
export function cachedPropertyCountry(locationKey: string, resolve: () => Promise<string>): Promise<string> {
  const key = createHash("sha256").update(`${VERSION}:${env.dataEnvironment}:${locationKey}`).digest("hex");
  const existing = pending.get(key);
  if (existing) return existing;
  const result = resolveCached(key, resolve).finally(() => pending.delete(key));
  pending.set(key, result);
  return result;
}

async function resolveCached(key: string, resolve: () => Promise<string>): Promise<string> {
  const db = store();
  const owner = randomUUID();
  const deadline = Date.now() + LEASE_MS + 5_000;
  while (Date.now() < deadline) {
    const row = await db.prepare("SELECT country FROM commerce_property_countries WHERE cache_key=?").get(key);
    const cached = countryCode(row?.country);
    if (cached) return cached;
    const now = Date.now();
    const claim = await db.prepare(`INSERT INTO commerce_property_countries(cache_key,lease_owner,lease_until)
      VALUES(?,?,?) ON CONFLICT(cache_key) DO UPDATE SET
        lease_owner=excluded.lease_owner, lease_until=excluded.lease_until
      WHERE commerce_property_countries.country='' AND commerce_property_countries.lease_until<=?`)
      .run(key, owner, now + LEASE_MS, now);
    if (claim.changes) {
      try {
        const country = countryCode(await resolve());
        if (!country) throw badRequest("property_country_unavailable", "We could not verify the property's country. Check the address and try again.");
        const saved = await db.prepare(`UPDATE commerce_property_countries
          SET country=?, verified_at=?, lease_owner='', lease_until=0
          WHERE cache_key=? AND lease_owner=?`)
          .run(country, new Date().toISOString(), key, owner);
        if (saved.changes) return country;
        // Another worker recovered an expired lease. Read its authoritative
        // result rather than overwriting it with a late provider response.
      } catch (error) {
        await db.prepare(`DELETE FROM commerce_property_countries WHERE cache_key=? AND lease_owner=? AND country=''`)
          .run(key, owner);
        throw error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw badRequest("property_country_unavailable", "Property verification is still in progress. Please try again.");
}
