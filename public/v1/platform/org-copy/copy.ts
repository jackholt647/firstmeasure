/**
 * Copying an organization (docs/architecture/signup-journey.md, "Copying an organization"). Development only.
 *
 * One PostgreSQL transaction (repeatable read, so the source is read as of one moment) reads every store the clone
 * rules (rules.ts) say to copy, in batches, never through the domain writers. The batches are written by a few other
 * connections at once (`ParallelWriter`), each batch its own transaction, a table only after the tables it references
 * are written; a failure removes what was written (`deleteOrganizationData`). A dry run, or a pool too small for
 * writers, writes on the reading connection in its one transaction. A store with no rule, a collection with no rule,
 * or an `unsupported` store the source uses stops the copy before anything is written. A sealed signing package's
 * sealed fields are set aside untouched and only the rest is rewritten (`sealedRow`).
 *
 * Ids: the organization id, and every value in a column that is a key of a whole table (not of one organization), gets
 * a new value, and one mapping rewrites every reference to them in every copied text and JSON value. Values are
 * derived from the new organization id and the old value, so the same id always maps the same way. Everything else
 * (record ids scoped by organization, dates, amounts) is copied exactly. Document revision chains are rewritten and
 * their checksums recomputed; signing ledger entries are appended to the shared chain; stored files are copied to the
 * new organization's own prefix after the rows commit. Logins are new: every person gets a new identity and email.
 */
import { createHash, randomBytes } from "node:crypto";
import { cp, readdir, readFile, rm, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import type { PoolClient } from "pg";
import { env } from "../../src/config/env.js";
import { isFirstMeasurePostgresEnabled, withPostgresClient } from "../../src/database/postgres.js";
import { COLLECTION_RULES, OBJECT_PREFIXES, ORDER_OBJECTS, TABLE_RULES, type TableRule } from "./rules.js";

type Json = Record<string, unknown>;
type Column = { name: string; type: string; udt: string; hasDefault: boolean; serial: boolean };
type Table = { name: string; columns: Column[]; unique: Array<{ primary: boolean; cols: string[] }>; references: Set<string> };
type Plan = { table: Table; rule: Extract<TableRule, { copy: "copy" }>; where: string; orgColumn: string; fresh: string[]; renumber: string[] };

export type CopyIdentity = { id: string; email: string; name: string; isOwner: boolean };
export type CopyOptions = {
  /** The new organization's id (made here when left out). */
  targetOrgId?: string;
  /** The new login of each person: an email nobody else has and a password hash (the owner's is the launch's). */
  login: (identity: CopyIdentity) => { email: string; password_hash: string; password_algo?: string };
  /** Other values to map everywhere (the copier's own records naming the source, such as a sandbox instance id). */
  also?: Record<string, string>;
  /** Who the owner is in the source (their identity id), for `login`. */
  ownerIdentityId?: string;
  onProgress?: (step: string, detail?: Json) => void;
  /**
   * Check only: run the whole copy inside its transaction, each batch under a savepoint so every refusal is recorded
   * rather than the first, then roll it all back. No files are copied and the ledger is not touched.
   */
  dryRun?: boolean;
  /** How many connections write at once (default 3; fewer while a master builds). Capped to leave the pool room. */
  connections?: number;
};
export type CopyProblem = { table: string; constraint?: string; code?: string; message: string };
export type CopyResult = { org_id: string; ms: number; rows: Record<string, number>; objects: number; identities: Array<{ source: string; id: string; email: string; owner: boolean }>; timings: Record<string, number>;
  /** A dry run's findings: every refusal, and each unique index of a copied table the rules do not obviously keep apart. */
  problems?: CopyProblem[]; keys?: Array<{ table: string; index: string; definition: string }> };

const ORG_COLUMNS = ["organization_id", "org_id", "owner_org_id"];
const BATCH = 4000;
const REWRITTEN = new Set(["text", "character varying", "character", "json", "jsonb", "ARRAY"]);
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

export class OrgCopyError extends Error {
  code = "org_copy_refused";
  statusCode = 409;
  constructor(message: string, public details: Json = {}) { super(message); }
}

/** A new value for an id that is unique across every organization: same shape (prefix, separators, alphabet), derived from the new organization. */
export function freshId(value: string, salt: string) {
  const match = /^(.*?[_:.])?([A-Za-z0-9-]+)$/.exec(value);
  const prefix = match ? match[1] || "" : "";
  const tail = match ? match[2]! : value;
  const hex = /^[0-9a-f-]+$/.test(tail), upper = /[A-Z]/.test(tail);
  const alphabet = hex ? "0123456789abcdef" : upper ? "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz" : "0123456789abcdefghijklmnopqrstuvwxyz";
  let pool = createHash("sha256").update(`${salt}\0${value}`).digest();
  let at = 0, out = "";
  for (const ch of tail) {
    if (ch === "-") { out += ch; continue; }
    if (at >= pool.length) { pool = createHash("sha256").update(pool).digest(); at = 0; }
    out += alphabet[pool[at++]! % alphabet.length];
  }
  return prefix + out;
}

/** The mapping applied to every copied text value: the organization id anywhere, then whole ids and emails. */
class Rewriter {
  tokens = new Map<string, string>();
  exact = new Map<string, string>();
  private exactPattern: RegExp | null = null;
  constructor(public from: string, public to: string) {}
  add(value: string, next: string) {
    if (!value || value === next) return;
    if (/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value)) this.tokens.set(value, next);
    else { this.exact.set(value, next); this.exactPattern = null; }
  }
  rewrite(text: string) {
    let out = text.includes(this.from) ? text.split(this.from).join(this.to) : text;
    if (this.exact.size) {
      this.exactPattern ??= new RegExp([...this.exact.keys()].sort((a, b) => b.length - a.length).map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
      out = out.replace(this.exactPattern, (found) => this.exact.get(found) ?? found);
    }
    if (this.tokens.size) out = out.replace(/[A-Za-z0-9][A-Za-z0-9_-]*/g, (token) => this.tokens.get(token) ?? token);
    return out;
  }
}

async function readSchema(client: PoolClient) {
  const tables = new Map<string, Table>();
  const columns = await client.query(`SELECT c.relname AS table, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, t.typname AS udt, a.atthasdef AS has_default, a.attgenerated <> '' AS generated, a.attidentity <> '' AS identity,
      COALESCE(pg_get_expr(d.adbin, d.adrelid), '') AS default_expr
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_type t ON t.oid = a.atttypid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped AND NOT c.relispartition
    ORDER BY c.relname, a.attnum`);
  for (const row of columns.rows) {
    if (row.generated) continue;
    const table: Table = tables.get(row.table) || { name: row.table, columns: [], unique: [], references: new Set<string>() };
    const type = String(row.type);
    table.columns.push({ name: row.name, type, udt: String(row.udt), hasDefault: !!row.has_default, serial: !!row.identity || /nextval\(/.test(String(row.default_expr)) || /^(bigserial|serial)/.test(type) });
    tables.set(row.table, table);
  }
  const unique = await client.query(`SELECT c.relname AS table, i.indisprimary AS primary, array_agg(a.attname::text ORDER BY k.ord) AS cols, bool_or(k.attnum = 0) AS expression
    FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
    WHERE n.nspname = current_schema() AND i.indisunique GROUP BY c.relname, i.indexrelid, i.indisprimary`);
  for (const row of unique.rows) if (!row.expression && tables.has(row.table)) tables.get(row.table)!.unique.push({ primary: !!row.primary, cols: (row.cols as string[]).filter(Boolean) });
  const references = await client.query(`SELECT cl.relname AS table, rc.relname AS referenced FROM pg_constraint con
    JOIN pg_class cl ON cl.oid = con.conrelid JOIN pg_class rc ON rc.oid = con.confrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
    WHERE con.contype = 'f' AND n.nspname = current_schema()`);
  for (const row of references.rows) if (row.table !== row.referenced) tables.get(row.table)?.references.add(row.referenced);
  return tables;
}

/** Referenced tables before the tables that reference them. */
function ordered(plans: Plan[]) {
  const byName = new Map(plans.map((plan) => [plan.table.name, plan]));
  const out: Plan[] = [], seen = new Set<string>();
  const visit = (plan: Plan) => {
    if (seen.has(plan.table.name)) return;
    seen.add(plan.table.name);
    for (const name of plan.table.references) { const ref = byName.get(name); if (ref) visit(ref); }
    out.push(plan);
  };
  for (const plan of plans) visit(plan);
  return out;
}

function placeholders(sql: string) {
  const out = sql.replace(/:org\b/g, "$1::text").replace(/:rollout\b/g, "$2::text");
  // Every statement is given the source organization as $1, used or not.
  return out.includes("$1") ? out : `$1::text IS NOT NULL AND (${out})`;
}

/** What the copy will do with each table of this database; refuses on any table without a rule. */
function planTables(tables: Map<string, Table>, problems?: CopyProblem[]) {
  const missing: string[] = [], plans: Plan[] = [];
  for (const table of tables.values()) {
    const rule = TABLE_RULES[table.name];
    if (!rule) { missing.push(table.name); continue; }
    if (rule.copy !== "copy") continue;
    const names = new Set(table.columns.map((column) => column.name));
    const orgColumn = ORG_COLUMNS.find((name) => names.has(name)) || "";
    if (!rule.where && !orgColumn) { missing.push(`${table.name} (no organization column and no where)`); continue; }
    const where = rule.where ? placeholders(rule.where) : `${q(orgColumn)} = $1`;
    const fresh = new Set<string>((rule as { fresh?: string[] }).fresh || []), renumber = new Set<string>();
    for (const key of table.unique) {
      if (orgColumn && key.cols.includes(orgColumn)) continue;
      if (key.cols.length !== 1) continue;
      const column = table.columns.find((item) => item.name === key.cols[0])!;
      if (column.serial) renumber.add(column.name);
      else if (REWRITTEN.has(column.type.replace(/\(.*$/, "")) || column.type === "text") fresh.add(column.name);
    }
    plans.push({ table, rule, where, orgColumn, fresh: [...fresh], renumber: [...renumber] });
  }
  if (missing.length && problems) { for (const name of missing) problems.push({ table: name, message: "No clone rule." }); return ordered(plans); }
  if (missing.length) throw new OrgCopyError(`These tables have no clone rule (platform/org-copy/rules.ts): ${missing.sort().join(", ")}.`, { missing });
  return ordered(plans);
}

/**
 * What was sealed in a signing package (its `value_json`): what was signed, its hashes, signers, receipts, seal and PDFs.
 * Set aside before the rest of the package is rewritten and put back as they were, so the accepted content hash, the
 * receipts and the sealed PDFs stay the source's exactly. The sealed content is most of a package (about a megabyte),
 * so it is never scanned by the rewriter either. (Splicing it in PostgreSQL instead was far slower on dev's database.)
 */
const SEALED = ["content", "content_hash", "source_hash", "source", "signers", "fields", "disclosure", "review_pdf", "final_pdf", "final_pdf_hash", "receipts", "seal"];

function selectList(table: Table, skip: string[] = []) {
  return table.columns.filter((column) => !skip.includes(column.name)).map((column) => column.type === "bytea" ? `encode(${q(column.name)}, 'hex')` : `${q(column.name)}::text`).join(", ");
}

/** A signing package's `value_json`, rewritten except for what was sealed (a package never sealed is rewritten whole). */
function sealedRow(value: string, map: Rewriter) {
  const before = JSON.parse(value) as Json;
  if (!before.content_hash) return map.rewrite(value);
  const sealed: Json = {}, rest: Json = {};
  for (const [key, item] of Object.entries(before)) (SEALED.includes(key) ? sealed : rest)[key] = item;
  return JSON.stringify({ ...(JSON.parse(map.rewrite(JSON.stringify(rest))) as Json), ...sealed });
}

type Batch = { table: Table; columns: Column[]; rows: Array<Array<string | null>>; bytes?: number };
/** Most text that waits for the writers at once. */
const QUEUE_BYTES = 64 * 1024 * 1024;

async function writeBatch(client: PoolClient, batch: Batch) {
  await insertRows(client, batch.table, batch.columns, batch.rows);
}

/**
 * Writes batches on several connections at once while the reading transaction goes on. Each batch is its own
 * transaction (tried again on a deadlock or serialization failure); a table's batches wait until every table it
 * references that the copy writes before it is fully written, and a table that references itself is written in order on
 * one connection at a time. At most `limit` batches wait in memory, so reading pauses for slow writing.
 */
class ParallelWriter {
  private queue: Batch[] = [];
  private pending = new Map<string, number>();
  private running = new Map<string, number>();
  private read = new Set<string>();
  private complete = new Set<string>();
  private wake: Array<() => void> = [];
  private closed = false;
  private loops: Array<Promise<void>> = [];
  error: unknown = null;
  insertMs = 0;
  tableInsert: Record<string, number> = {};
  finishedAt: Record<string, number> = {};
  private deps = new Map<string, string[]>();
  private serial = new Set<string>();

  constructor(plans: Plan[], clients: PoolClient[], private limit: number, private onError: (error: { code?: string; constraint?: string; message?: string }, table: Table) => unknown) {
    const index = new Map(plans.map((plan, at) => [plan.table.name, at]));
    for (const [at, plan] of plans.entries()) {
      this.deps.set(plan.table.name, [...plan.table.references].filter((name) => name !== plan.table.name && name !== "document_signing_ledger" && (index.get(name) ?? Infinity) < at));
      if (plan.table.references.has(plan.table.name)) this.serial.add(plan.table.name);
    }
    this.loops = clients.map((client) => this.loop(client));
  }

  private notify() { const waiting = this.wake; this.wake = []; for (const resolve of waiting) resolve(); }
  private changed() { return new Promise<void>((resolve) => this.wake.push(resolve)); }
  private ready(batch: Batch) {
    const name = batch.table.name;
    if (!(this.deps.get(name) || []).every((dep) => this.complete.has(dep))) return false;
    return !this.serial.has(name) || !this.running.get(name);
  }
  private settle(name: string) {
    if (this.read.has(name) && !this.pending.get(name)) { this.complete.add(name); this.finishedAt[name] = Date.now(); }
  }

  async submit(batch: Batch) {
    // Also bounded by bytes: a few batches of large rows are already a lot of memory.
    while (!this.error && this.queue.length && (this.queue.length >= this.limit || this.queue.reduce((sum, queued) => sum + (queued.bytes || 0), 0) + (batch.bytes || 0) > QUEUE_BYTES)) await this.changed();
    if (this.error) throw this.error;
    this.queue.push(batch);
    this.pending.set(batch.table.name, (this.pending.get(batch.table.name) || 0) + 1);
    this.notify();
  }

  /** Every batch of this table has been submitted. */
  endTable(name: string) { this.read.add(name); this.settle(name); this.notify(); }

  /** Waits until everything submitted is written; throws the first failure. */
  async finish() {
    this.closed = true;
    this.notify();
    await Promise.all(this.loops);
    if (this.error) throw this.error;
  }

  private async next(): Promise<Batch | null> {
    for (;;) {
      if (this.error) return null;
      const at = this.queue.findIndex((batch, index) => this.ready(batch) && (!this.serial.has(batch.table.name) || this.queue.findIndex((other) => other.table.name === batch.table.name) === index));
      if (at >= 0) return this.queue.splice(at, 1)[0]!;
      if (this.closed && !this.queue.length) return null;
      await this.changed();
    }
  }

  private async loop(client: PoolClient) {
    for (;;) {
      const batch = await this.next();
      if (!batch) return;
      const name = batch.table.name;
      this.running.set(name, (this.running.get(name) || 0) + 1);
      this.notify();
      const started = Date.now();
      try {
        for (let attempt = 1; ; attempt += 1) {
          try {
            await client.query("BEGIN");
            await client.query("SET LOCAL statement_timeout = 0");
            await client.query("SET LOCAL lock_timeout = '60s'");
            await writeBatch(client, batch);
            await client.query("COMMIT");
            break;
          } catch (error) {
            await client.query("ROLLBACK").catch(() => undefined);
            const code = (error as { code?: string }).code;
            if (attempt >= 3 || (code !== "40P01" && code !== "40001" && code !== "55P03")) throw error;
          }
        }
      } catch (error) {
        if (!this.error) this.error = this.onError(error as { code?: string }, batch.table) || error;
        this.notify();
        return;
      } finally {
        const ms = Date.now() - started;
        this.insertMs += ms;
        this.tableInsert[name] = (this.tableInsert[name] || 0) + ms;
        this.running.set(name, (this.running.get(name) || 1) - 1);
      }
      this.pending.set(name, (this.pending.get(name) || 1) - 1);
      this.settle(name);
      this.notify();
    }
  }
}

/** n more connections from the pool, for the length of `fn`. */
async function withClients<T>(n: number, fn: (clients: PoolClient[]) => Promise<T>, held: PoolClient[] = []): Promise<T> {
  if (held.length >= n) return fn(held);
  return withPostgresClient((client) => withClients(n, fn, [...held, client]));
}

/** Writes rows (every value as text, bytea as hex) with one statement per batch. */
async function insertRows(client: PoolClient, table: Table, columns: Column[], rows: Array<Array<string | null>>) {
  if (!rows.length) return;
  const arrays = columns.map((_, index) => rows.map((row) => row[index] ?? null));
  const casts = columns.map((column, index) => column.type === "bytea" ? `decode(u.c${index}, 'hex')` : `u.c${index}::${column.type}`);
  await client.query(`INSERT INTO ${q(table.name)} (${columns.map((column) => q(column.name)).join(", ")})
    SELECT ${casts.join(", ")} FROM unnest(${columns.map((_, index) => `$${index + 1}::text[]`).join(", ")}) AS u(${columns.map((_, index) => `c${index}`).join(", ")})`, arrays);
}

/** About how much text one batch holds. Rows run from a few bytes to a megabyte (a signing package), so a batch is sized by bytes. */
const BATCH_BYTES = 16 * 1024 * 1024;

const rowBytes = (rows: Array<Array<string | null>>) => {
  let bytes = 0;
  for (const row of rows) for (const value of row) bytes += value ? value.length : 0;
  return bytes;
};

/**
 * The rows in batches of about `BATCH_BYTES`: the first fetch is small, and each next one is sized from the rows seen
 * so far. A fixed 4000 rows held gigabytes for signing packages and ran the web process out of memory (2026-12-05).
 */
async function* batches(client: PoolClient, sql: string, values: unknown[]) {
  const cursor = `org_copy_${randomBytes(4).toString("hex")}`;
  await client.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR ${sql}`, values);
  let size = 50, seenRows = 0, seenBytes = 0;
  try {
    for (;;) {
      const result = await client.query({ text: `FETCH ${size} FROM ${cursor}`, rowMode: "array" });
      if (!result.rows.length) break;
      const rows = result.rows as Array<Array<string | null>>;
      seenRows += rows.length;
      seenBytes += rowBytes(rows);
      size = Math.max(1, Math.min(BATCH, Math.floor(BATCH_BYTES / Math.max(1, seenBytes / seenRows))));
      yield rows;
    }
  } finally { await client.query(`CLOSE ${cursor}`).catch(() => undefined); }
}

/**
 * Copies one organization into a new one. Throws before writing anything if a store has no rule. The new
 * organization's record keeps the source's name; the caller names it.
 */
export async function copyOrganization(sourceOrgId: string, options: CopyOptions): Promise<CopyResult> {
  if (env.isProduction) throw new OrgCopyError("Organizations are copied on development only.");
  if (!isFirstMeasurePostgresEnabled()) throw new OrgCopyError("Copying an organization needs PostgreSQL storage.");
  const started = Date.now();
  const timings: Record<string, number> = {};
  let mark = Date.now();
  const lap = (name: string) => { timings[name] = Date.now() - mark; mark = Date.now(); options.onProgress?.(name, { ms: timings[name] }); };
  const target = options.targetOrgId || `org_${randomBytes(8).toString("hex")}`;
  const salt = target;
  const { platformRolloutConfigurationKey } = await import("../capabilities.js");
  const rollout = platformRolloutConfigurationKey(sourceOrgId);
  const map = new Rewriter(sourceOrgId, target);
  map.add(rollout, platformRolloutConfigurationKey(target));
  for (const [from, to] of Object.entries(options.also || {})) map.add(from, to);
  const rows: Record<string, number> = {};
  const identities: CopyResult["identities"] = [];
  let orders: Array<[string, string]> = [];
  const dry = options.dryRun === true;
  const problems: CopyProblem[] = [];
  let keys: NonNullable<CopyResult["keys"]> = [];
  // Writers beside the reading connection, leaving the pool at least one connection for everything else.
  const writerCount = dry ? 0 : Math.max(0, Math.min(options.connections ?? 3, env.postgresPoolMax - 2));
  let wrote = false;
  const refuse = (problem: CopyProblem) => { if (!dry) throw new OrgCopyError(problem.message, problem as unknown as Json); if (!problems.some((seen) => seen.table === problem.table && seen.constraint === problem.constraint && seen.message === problem.message)) problems.push(problem); };

  // A deadlock or serialization failure with another writer rolls the whole copy back; it is tried again (up to three
  // times) from the start.
  for (let attempt = 1; ; attempt += 1) {
  for (const name of Object.keys(rows)) delete rows[name];
  identities.length = 0;
  try {
  await withPostgresClient(async (client) => {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      // No limit on a statement (a demo company's largest tables take longer than the pool's), but a lock waited on for
      // a minute (a schema change, another writer) fails the copy rather than holding it forever.
      await client.query("SET LOCAL statement_timeout = 0");
      await client.query("SET LOCAL lock_timeout = '60s'");
      const tables = await readSchema(client);
      const plans = planTables(tables, dry ? problems : undefined);
      if (dry) keys = await uncoveredKeys(client, plans);
      const exists = await client.query("SELECT document FROM platform_organizations WHERE id = $1", [sourceOrgId]);
      if (!exists.rows[0]) throw new OrgCopyError(`There is no organization ${sourceOrgId} to copy.`);
      if ((await client.query("SELECT 1 FROM platform_organizations WHERE id = $1", [target])).rows[0]) throw new OrgCopyError(`Organization ${target} already exists.`);

      // Collections: each needs a rule.
      const collections = (await client.query("SELECT collection, count(*)::int AS n FROM platform_documents WHERE organization_id = $1 GROUP BY collection", [sourceOrgId])).rows as Array<{ collection: string; n: number }>;
      const unknown = collections.filter((row) => !COLLECTION_RULES[row.collection]).map((row) => row.collection);
      for (const name of unknown) refuse({ table: `platform_documents:${name}`, message: "This collection has no clone rule (platform/org-copy/rules.ts)." });
      const plain = Object.entries(COLLECTION_RULES).filter(([, rule]) => rule.copy === "copy" && !rule.only).map(([name]) => name);
      const filtered = Object.entries(COLLECTION_RULES).filter(([, rule]) => rule.copy === "copy" && rule.only) as Array<[string, { only: string }]>;
      const documents = plans.find((plan) => plan.table.name === "platform_documents");
      if (documents) documents.where = `organization_id = $1 AND (collection = ANY('{${plain.join(",")}}'::text[])${filtered.map(([name, rule]) => ` OR (collection = '${name}' AND (${rule.only}))`).join("")})`;

      // Stores the copy cannot place: refused if the source uses them.
      for (const [name, rule] of Object.entries(TABLE_RULES)) {
        if (rule.copy !== "unsupported" || !tables.has(name)) continue;
        const columns = new Set(tables.get(name)!.columns.map((column) => column.name));
        const where = rule.where ? placeholders(rule.where) : columns.has("organization_id") ? "organization_id = $1" : "";
        if (!where) continue;
        const used = await client.query(`SELECT 1 FROM ${q(name)} WHERE ${where} LIMIT 1`, where.includes("$2") ? [sourceOrgId, rollout] : [sourceOrgId]);
        if (used.rows[0]) refuse({ table: name, message: `The organization has rows in ${name}, which a copy does not support: ${rule.why}` });
      }
      lap("plan");

      // The mapping: logins, then every id that is unique across organizations, then fresh public ids.
      const people = await client.query(`SELECT id, email, document FROM platform_identities WHERE ${placeholders(String((TABLE_RULES.platform_identities as { where: string }).where))}`, [sourceOrgId]);
      const logins = new Map<string, { email: string; password_hash: string; password_algo?: string }>();
      for (const person of people.rows) {
        const doc = person.document as Json;
        const id = freshId(String(person.id), salt);
        const login = options.login({ id: String(person.id), email: String(person.email), name: String(doc.name || ""), isOwner: person.id === options.ownerIdentityId });
        logins.set(String(person.id), login);
        map.add(String(person.id), id);
        map.add(String(person.email), login.email);
        identities.push({ source: String(person.id), id, email: login.email, owner: person.id === options.ownerIdentityId });
      }
      for (const plan of plans) {
        if (["platform_identities", "platform_organizations", "document_signing_ledger"].includes(plan.table.name)) continue;
        for (const column of plan.fresh) {
          const values = await client.query({ text: `SELECT DISTINCT ${q(column)}::text FROM ${q(plan.table.name)} WHERE ${plan.where}`, values: plan.where.includes("$2") ? [sourceOrgId, rollout] : [sourceOrgId], rowMode: "array" });
          for (const [value] of values.rows as Array<[string | null]>) {
            if (!value || value === sourceOrgId || map.tokens.has(value) || map.exact.has(value)) continue;
            if (!((plan.rule as { fresh?: string[] }).fresh || []).includes(column) && (value.length < 10 || /^[a-z]+$/.test(value))) { refuse({ table: plan.table.name, message: `${plan.table.name}.${column} holds '${value}', too short or plain to rewrite safely as an id; give the table a rule.` }); continue; }
            map.add(value, freshId(value, salt));
          }
        }
      }
      for (const [collection, rule] of Object.entries(COLLECTION_RULES)) {
        if (rule.copy !== "copy" || !rule.fresh?.length) continue;
        for (const field of rule.fresh) {
          const values = await client.query({ text: "SELECT DISTINCT document->'data'->>$3 FROM platform_documents WHERE organization_id = $1 AND collection = $2", values: [sourceOrgId, collection, field], rowMode: "array" });
          for (const [value] of values.rows as Array<[string | null]>) if (value && value.length >= 10) map.add(value, freshId(value, salt));
        }
      }
      // FirstMeasure orders: their files are copied to the new order ids after the rows commit.
      if (tables.has("projects")) {
        const ids = (await client.query({ text: "SELECT id FROM projects WHERE organization_id = $1", values: [sourceOrgId], rowMode: "array" })).rows as Array<[string]>;
        orders = ids.map(([id]) => [id, map.tokens.get(id) || ""]);
        const unmapped = orders.filter(([, next]) => !next).map(([id]) => id);
        if (unmapped.length) refuse({ table: "projects", message: `FirstMeasure orders without a new id: ${unmapped.slice(0, 5).join(", ")}.` });
      }
      lap("map");

      // Where the row time goes, summed over every table: reading batches, rewriting them here, inserting them.
      let fetchMs = 0, rewriteMs = 0, insertMs = 0, waitMs = 0, fetchedAt = Date.now(), parallelDone = false;
      const starts: Record<string, number> = {}, finished: Record<string, number> = {}, tableInserts: Record<string, number> = {}, tableMb: Record<string, number> = {};
      const conflict = (failed: { code?: string; constraint?: string; message?: string }, table: Table) => {
        if (failed.code !== "23505") return failed;
        try { refuse({ table: table.name, constraint: failed.constraint || "", code: failed.code, message: `Copying ${table.name} repeats a key (${failed.constraint || "unique"}) the source's rows already hold: name its column in the table's rule as \`fresh\` (platform/org-copy/rules.ts).` }); }
        catch (error) { return error; }
        return failed;
      };
      await withClients(writerCount, async (clients) => {
      const writer = clients.length ? new ParallelWriter(plans, clients, clients.length * 3, conflict) : null;
      try {
      for (const plan of plans) {
        const table = plan.table;
        const tableStarted = Date.now();
        let tableInsert = 0, tableBytes = 0;
        const params = plan.where.includes("$2") ? [sourceOrgId, rollout] : [sourceOrgId];
        if (table.name === "document_signing_ledger") continue;
        const columns = table.columns.filter((column) => !plan.renumber.includes(column.name));
        const rewritten = columns.map((column) => REWRITTEN.has(column.type.replace(/\(.*$/, "")) || column.type.endsWith("[]") && /^(text|character)/.test(column.type));
        const order = plan.rule.then === "document_revisions" ? " ORDER BY subject_type, subject_id, seq" : "";
        let count = 0;
        const revisions = plan.rule.then === "document_revisions" ? await revisionRewriter(columns, map) : null;
        const heads = plan.rule.then === "document_revision_heads" ? await headRewriter(columns, map) : null;
        const sealedAt = table.name === "document_signing_packages" ? columns.findIndex((column) => column.name === "value_json") : -1;
        starts[table.name] = tableStarted;
        for await (const batch of batches(client, `SELECT ${selectList(table, plan.renumber)} FROM ${q(table.name)} WHERE ${plan.where}${order}`, params)) {
          fetchMs += Date.now() - fetchedAt;
          const rewriteStarted = Date.now();
          const out = batch.map((row) => {
            const next = row.map((value, index) => value === null || !rewritten[index] ? value : index === sealedAt ? sealedRow(value, map) : map.rewrite(value));
            if (table.name === "platform_identities") identityRow(columns, next, logins, sourceOrgId, target, map);
            revisions?.(next);
            heads?.(next);
            return next;
          });
          rewriteMs += Date.now() - rewriteStarted;
          const outBytes = rowBytes(out);
          tableBytes += outBytes;
          if (writer) {
            const waited = Date.now();
            wrote = true;
            await writer.submit({ table, columns, rows: out, bytes: outBytes });
            waitMs += Date.now() - waited;
            fetchedAt = Date.now();
            count += out.length;
            continue;
          }
          const insertStarted = Date.now();
          if (dry) await client.query("SAVEPOINT org_copy_batch");
          const failed = await writeBatch(client, { table, columns, rows: out }).then(() => null, (error: { code?: string; constraint?: string; message?: string }) => error);
          if (failed) {
            if (dry) await client.query("ROLLBACK TO SAVEPOINT org_copy_batch");
            if (failed.code === "23505") { const refused = conflict(failed, table); if (!dry) throw refused; }
            else if (dry) refuse({ table: table.name, constraint: failed.constraint || "", code: failed.code || "", message: String(failed.message || failed).slice(0, 300) });
            else throw failed;
            continue;
          }
          if (dry) await client.query("RELEASE SAVEPOINT org_copy_batch");
          insertMs += Date.now() - insertStarted;
          tableInsert += Date.now() - insertStarted;
          fetchedAt = Date.now();
          count += out.length;
        }
        writer?.endTable(table.name);
        if (count) rows[table.name] = count;
        tableInserts[table.name] = tableInsert;
        tableMb[table.name] = Math.round(tableBytes / 1e5) / 10;
        if (!writer) finished[table.name] = Date.now();
      }
      if (writer) await writer.finish();
      } catch (error) { if (writer) await writer.finish().catch(() => undefined); throw error; }
      if (writer) { insertMs = writer.insertMs; Object.assign(tableInserts, writer.tableInsert); Object.assign(finished, writer.finishedAt); }
      // Where the time goes: every table that took a quarter second or more from its first read to its last write.
      for (const [name, at] of Object.entries(starts)) {
        const ms = (finished[name] || Date.now()) - at;
        if (ms >= 250) Object.assign(timings, { [`table:${name}`]: ms, [`table:${name}:insert`]: tableInserts[name] || 0, [`table:${name}:mb`]: tableMb[name] || 0 });
      }
      Object.assign(timings, { rows_fetch: fetchMs, rows_rewrite: rewriteMs, rows_insert: insertMs, ...(writer ? { rows_wait: waitMs, writers: clients.length } : {}) });
      lap("rows");
      if (writer && !dry) {
        // The reading transaction wrote nothing. The signing ledger goes on its own, under its lock, as of now.
        await client.query("COMMIT");
        const ledgerPlan = plans.find((plan) => plan.table.name === "document_signing_ledger");
        if (ledgerPlan) {
          const writerClient = clients[0]!;
          await writerClient.query("BEGIN");
          try { rows.document_signing_ledger = await appendLedger(writerClient, sourceOrgId, target, map); await writerClient.query("COMMIT"); }
          catch (error) { await writerClient.query("ROLLBACK").catch(() => undefined); throw error; }
        }
        lap("commit");
        parallelDone = true;
      }
      });
      if (parallelDone) return;

      // The signing ledger last, so its lock is held only for the moment before commit.
      const ledger = plans.find((plan) => plan.table.name === "document_signing_ledger");
      if (dry) { await client.query("ROLLBACK"); lap("rollback"); return; }
      if (ledger) rows.document_signing_ledger = await appendLedger(client, sourceOrgId, target, map);
      await client.query("COMMIT");
      lap("commit");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  });
  break;
  } catch (error) {
    // Written by the writers in their own transactions: removed again before the error is reported.
    if (wrote) { await deleteOrganizationData(target).catch(() => undefined); throw error; }
    const code = (error as { code?: string }).code;
    if (dry || attempt >= 3 || (code !== "40P01" && code !== "40001")) throw error;
    timings[`retry_${attempt}`] = Date.now() - mark;
    mark = Date.now();
  }
  }

  if (dry) return { org_id: target, ms: Date.now() - started, rows, objects: 0, identities, timings, problems, keys };
  let objects = 0;
  try { objects = await copyObjects(sourceOrgId, target, map, orders); }
  catch (error) { await deleteOrganizationData(target).catch(() => undefined); throw error; }
  lap("objects");
  // The copy wrote its records as rows, not through the storage layer, so their lookup rows are written here.
  await (await import("../lookups.js")).rebuildOrganizationLookups(target);
  lap("lookups");
  // The same goes for the schedule event index (scheduling/event-store.ts).
  await (await import("../../scheduling/event-store.js")).rebuildOrganizationScheduleIndex(target);
  lap("schedule_index");
  return { org_id: target, ms: Date.now() - started, rows, objects, identities, timings };
}

/**
 * Every unique index of a copied table (expression and partial ones included) that names neither the organization
 * column nor a column the copy gives fresh values or renumbers: such an index keeps copies apart only when another of
 * its columns holds ids the mapping rewrites. Listed by a dry run beside what actually collided.
 */
async function uncoveredKeys(client: PoolClient, plans: Plan[]) {
  const byName = new Map(plans.map((plan) => [plan.table.name, plan]));
  const indexes = await client.query(`SELECT c.relname AS table, i.relname AS index, pg_get_indexdef(i.oid) AS definition
    FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE x.indisunique AND n.nspname = current_schema()`);
  const out: Array<{ table: string; index: string; definition: string }> = [];
  for (const row of indexes.rows) {
    const plan = byName.get(String(row.table));
    if (!plan) continue;
    const columns = String(row.definition).replace(/^.*?\(/, "").replace(/\)[^)]*$/, "");
    const named = (name: string) => new RegExp(`(^|[^a-z_])"?${name}"?([^a-z_]|$)`).test(columns);
    if ((plan.orgColumn && named(plan.orgColumn)) || [...plan.fresh, ...plan.renumber].some(named)) continue;
    out.push({ table: String(row.table), index: String(row.index), definition: String(row.definition) });
  }
  return out;
}

/** A person's new login: their new email and password, no phone, only this organization's membership. */
function identityRow(columns: Column[], row: Array<string | null>, logins: Map<string, { email: string; password_hash: string; password_algo?: string }>, source: string, target: string, map: Rewriter) {
  const at = (name: string) => columns.findIndex((column) => column.name === name);
  const doc = JSON.parse(String(row[at("document")])) as Json;
  const sourceId = [...map.tokens.entries()].find(([, next]) => next === row[at("id")])?.[0] || "";
  const login = logins.get(sourceId);
  if (!login) throw new OrgCopyError(`No new login for ${sourceId}.`);
  const memberships = (Array.isArray(doc.memberships) ? doc.memberships : []).filter((entry) => (entry as Json).organization_id === target);
  Object.assign(doc, { email: login.email, email_normalized: login.email, password_hash: login.password_hash, password_algo: login.password_algo || doc.password_algo, phone: "", phone_normalized: "", memberships, last_login_at: null,
    metadata: { ...(doc.metadata as Json || {}), org_copy: { source_organization_id: source, organization_id: target, source_identity_id: sourceId } } });
  row[at("document")] = JSON.stringify(doc);
  if (at("email") >= 0) row[at("email")] = login.email;
  if (at("phone_normalized") >= 0) row[at("phone_normalized")] = "";
}

/** Revision payloads rewritten with the copy's ids and their checksums recomputed over the rebuilt state, in chain order. */
async function revisionRewriter(columns: Column[], map: Rewriter) {
  const { decodePayload, encodePayload } = await import("../../documents/versions/codec.js");
  const { applyPatch } = await import("../../documents/versions/patch.js");
  const { stateChecksum } = await import("../../documents/versions/history.js");
  const at = (name: string) => columns.findIndex((column) => column.name === name);
  let subject = "", state: unknown = null, chain = 0;
  return (row: Array<string | null>) => {
    const key = `${row[at("subject_type")]}\0${row[at("subject_id")]}`;
    if (key !== subject) { subject = key; state = null; chain = 0; }
    const encoding = String(row[at("encoding")]);
    const value = JSON.parse(map.rewrite(JSON.stringify(decodePayload(Buffer.from(String(row[at("payload")]), "hex"), encoding))));
    const checkpoint = row[at("kind")] === "checkpoint";
    state = checkpoint ? value : applyPatch(state, value);
    const payload = encodePayload(value, encoding as never);
    chain = checkpoint ? 0 : chain + payload.length;
    row[at("payload")] = payload.toString("hex");
    row[at("checksum")] = stateChecksum(state);
    row[at("state_bytes")] = String(Buffer.byteLength(JSON.stringify(state), "utf8"));
    row[at("stored_bytes")] = String(payload.length);
    if (at("chain_bytes") >= 0) row[at("chain_bytes")] = String(chain);
  };
}

async function headRewriter(columns: Column[], map: Rewriter) {
  const { decodePayload, encodePayload } = await import("../../documents/versions/codec.js");
  const at = (name: string) => columns.findIndex((column) => column.name === name);
  return (row: Array<string | null>) => {
    const encoding = String(row[at("encoding")]);
    for (const name of ["state", "parent_state"]) {
      const value = row[at(name)];
      if (value === null || value === undefined) continue;
      row[at(name)] = encodePayload(JSON.parse(map.rewrite(JSON.stringify(decodePayload(Buffer.from(value, "hex"), encoding)))), encoding as never).toString("hex");
    }
  };
}

/** The source's ledger entries, appended to the head of the one chain as the copy's own, under the ledger's lock. */
async function appendLedger(client: PoolClient, source: string, target: string, map: Rewriter) {
  const { ledgerEntryHash, GENESIS } = await import("../../documents/signing/ledger.js");
  const entries = (await client.query("SELECT * FROM document_signing_ledger WHERE organization_id = $1 ORDER BY seq", [source])).rows;
  if (!entries.length) return 0;
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["platform-store:document_signing:ledger"]);
  const head = (await client.query("SELECT seq, entry_hash FROM document_signing_ledger ORDER BY seq DESC LIMIT 1")).rows[0];
  let seq = head ? Number(head.seq) : 0, prev = head ? String(head.entry_hash) : GENESIS;
  const rows: Array<Array<string>> = [];
  for (const entry of entries) {
    const base = { seq: ++seq, organization_id: target, package_id: map.rewrite(String(entry.package_id)), kind: entry.kind, subject_hash: String(entry.subject_hash),
      payload: JSON.parse(map.rewrite(String(entry.payload_json))), created_at: String(entry.created_at), prev_hash: prev };
    const hash = ledgerEntryHash(base);
    rows.push([String(base.seq), target, base.package_id, base.kind, base.subject_hash, JSON.stringify(base.payload), base.created_at, prev, hash]);
    prev = hash;
  }
  const names = ["seq", "organization_id", "package_id", "kind", "subject_hash", "payload_json", "created_at", "prev_hash", "entry_hash"];
  const cols = names.map((name, index) => rows.map((row) => row[index]));
  await client.query(`INSERT INTO document_signing_ledger (${names.join(", ")}) SELECT u.c0::integer, ${names.slice(1).map((_, index) => `u.c${index + 1}`).join(", ")} FROM unnest(${names.map((_, index) => `$${index + 1}::text[]`).join(", ")}) AS u(${names.map((_, index) => `c${index}`).join(", ")})`, cols);
  return rows.length;
}

async function localRoot(kind: string) {
  if (kind === "firstmeasure") return (await import("../../firstmeasure/storage.js")).resolveFirstMeasureStorageRoot();
  return kind === "messaging" ? env.messagingStorageRoot : env.platformStorageRoot;
}

const JSON_FILE = /\.json$/i;

/** Runs `work` over `items`, at most `limit` at a time. */
async function inParallel<T>(items: T[], limit: number, work: (item: T) => Promise<number>) {
  let next = 0, total = 0;
  const worker = async () => { while (next < items.length) total += await work(items[next++]!); };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return total;
}

/**
 * Stored files: server-side copies in object storage, or file copies under the storage roots, with the ids inside
 * JSON (and an order's XML) rewritten. The organization's prefixes, then each FirstMeasure order's files under its new
 * id. The source's objects are only read.
 */
async function copyObjects(source: string, target: string, map: Rewriter, orders: Array<[string, string]>) {
  const { isSpacesArtifactStorageEnabled, copySharedObjectPrefix } = await import("../../src/storage/project_artifacts.js");
  const spaces = isSpacesArtifactStorageEnabled();
  const rewrite = (pattern: RegExp) => ({ test: (key: string) => pattern.test(key), apply: (text: string) => map.rewrite(text) });
  const copyLocal = async (local: string, from: string, to: string, pattern: RegExp) => {
    const kind = local.slice(0, local.indexOf(":")), relative = local.slice(local.indexOf(":") + 1);
    const root = await localRoot(kind);
    const source = path.resolve(root, relative.replace(":org", from).replace(":id", from));
    const destination = path.resolve(root, relative.replace(":org", to).replace(":id", to));
    if (!(await stat(source).catch(() => null))) return 0;
    await cp(source, destination, { recursive: true, errorOnExist: false });
    return rewriteFiles(destination, map, pattern);
  };
  let copied = 0;
  for (const prefix of OBJECT_PREFIXES) {
    copied += spaces
      ? await copySharedObjectPrefix(prefix.key.replace(":org", source).replace(/\/$/, ""), prefix.key.replace(":org", target).replace(/\/$/, ""), 24, rewrite(JSON_FILE))
      : await copyLocal(prefix.local, source, target, JSON_FILE);
  }
  // Orders: a few at a time, each with a few files in flight, so a large company stays a light load.
  copied += await inParallel(orders.map(([from, to]) => [from.toLowerCase(), to.toLowerCase()] as const), 8, ([from, to]) => spaces
    ? copySharedObjectPrefix(ORDER_OBJECTS.key.replace(":id", from).replace(/\/$/, ""), ORDER_OBJECTS.key.replace(":id", to).replace(/\/$/, ""), 6, rewrite(ORDER_OBJECTS.rewrite))
    : copyLocal(ORDER_OBJECTS.local, from, to, ORDER_OBJECTS.rewrite));
  return copied;
}

async function rewriteFiles(dir: string, map: Rewriter, pattern: RegExp): Promise<number> {
  let files = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files += await rewriteFiles(full, map, pattern);
    else { files += 1; if (pattern.test(entry.name)) await writeFile(full, map.rewrite(await readFile(full, "utf8"))); }
  }
  return files;
}

/**
 * Removes every row an organization has in the stores the clone rules know (copied and skipped alike), the logins a
 * copy made for it, and its stored files. For copied organizations and other development organizations; the
 * organization record goes last.
 */
export async function deleteOrganizationData(orgId: string) {
  if (env.isProduction) throw new OrgCopyError("Organizations are removed this way on development only.");
  if (!isFirstMeasurePostgresEnabled()) return { rows: 0 };
  let removed = 0;
  let orders: string[] = [];
  const slow: Record<string, number> = {};
  await withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      // A demo company's largest tables take longer than the pool's statement timeout to clear, as they take to copy.
      await client.query("SET LOCAL statement_timeout = 0");
      const tables = await readSchema(client);
      if (tables.has("projects")) orders = ((await client.query({ text: "SELECT id FROM projects WHERE organization_id = $1", values: [orgId], rowMode: "array" })).rows as Array<[string]>).map(([id]) => id.toLowerCase());
      const rollout = (await import("../capabilities.js")).platformRolloutConfigurationKey(orgId);
      const plans = [...tables.values()].map((table) => {
        const rule = TABLE_RULES[table.name];
        if (!rule || rule.copy === "global" || rule.copy === "unsupported") return null;
        const names = new Set(table.columns.map((column) => column.name));
        if (["platform_identities", "platform_sessions", "platform_organizations"].includes(table.name)) return null;
        const where = rule.copy === "copy" && rule.where ? placeholders(rule.where) : ORG_COLUMNS.filter((name) => names.has(name)).map((name) => `${q(name)} = $1`).join(" OR ");
        return where ? { table, where } : null;
      }).filter(Boolean) as Array<{ table: Table; where: string }>;
      // Children first.
      // Tables found through another table (an order's files, its queue history) go before it.
      const order = ordered(plans.map((plan) => ({ table: plan.table, rule: { copy: "copy" }, where: plan.where, orgColumn: "", fresh: [], renumber: [] }) as Plan)).reverse()
        .sort((a, b) => Number(/\bSELECT\b/i.test(b.where)) - Number(/\bSELECT\b/i.test(a.where)));
      for (const plan of order) {
        if (plan.table.name === "document_signing_ledger") continue;
        const started = Date.now();
        const result = await client.query(`DELETE FROM ${q(plan.table.name)} WHERE ${plan.where}`, plan.where.includes("$2") ? [orgId, rollout] : [orgId]);
        removed += result.rowCount || 0;
        if (Date.now() - started >= 1000) slow[plan.table.name] = Date.now() - started;
      }
      const made = await client.query("SELECT id FROM platform_identities WHERE document->'metadata'->'org_copy'->>'organization_id' = $1", [orgId]);
      const ids = made.rows.map((row) => String(row.id));
      if (ids.length) {
        await client.query("DELETE FROM platform_sessions WHERE identity_id = ANY($1::text[])", [ids]);
        removed += (await client.query("DELETE FROM platform_identities WHERE id = ANY($1::text[])", [ids])).rowCount || 0;
      }
      await client.query("DELETE FROM platform_organizations WHERE id = $1", [orgId]);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
  });
  const { isSpacesArtifactStorageEnabled, deleteSharedObjectPrefix } = await import("../../src/storage/project_artifacts.js");
  const remove = async (key: string, local: string, value: string) => {
    if (isSpacesArtifactStorageEnabled()) { await deleteSharedObjectPrefix(key.replace(value === orgId ? ":org" : ":id", value).replace(/\/$/, "")).catch(() => 0); return 0; }
    const kind = local.slice(0, local.indexOf(":")), relative = local.slice(local.indexOf(":") + 1);
    await rm(path.resolve(await localRoot(kind), relative.replace(":org", value).replace(":id", value)), { recursive: true, force: true });
    return 0;
  };
  for (const prefix of OBJECT_PREFIXES) await remove(prefix.key, prefix.local, orgId);
  // The organization's own orders' files (never another organization's: the ids come from its own rows).
  await inParallel(orders.filter(Boolean), 8, (id) => remove(ORDER_OBJECTS.key, ORDER_OBJECTS.local, id));
  if (Object.keys(slow).length) console.info("Organization data removed", orgId, { rows: removed, slow_tables_ms: slow });
  return { rows: removed, slow };
}
