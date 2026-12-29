/**
 * Copying an organization (docs/architecture/signup-journey.md, "Copying an organization"). Development only.
 *
 * A copy is a resumable job (`runCopyJob`): planned once into chunks of each store the clone rules (rules.ts) say to
 * copy, never through the domain writers; each chunk is read, rewritten, inserted and marked done in one transaction,
 * on a few connections at once, a table only after the tables it references. Whatever stops it (a restart, Stop), it
 * continues from the chunks marked done, and its progress is those chunks. A store with no rule, a collection with no
 * rule, or an `unsupported` store the source uses stops the copy before anything is written. A sealed signing
 * package's sealed fields are set aside untouched and only the rest is rewritten (`sealedRow`). A dry run
 * (`checkCopy`) writes the whole copy in one transaction and rolls it back.
 *
 * Ids: the organization id, and every value in a column that is a key of a whole table (not of one organization), gets
 * a new value, and one mapping rewrites every reference to them in every copied text and JSON value. Values are
 * derived from the new organization id and the old value, so the same id always maps the same way and a resumed copy
 * builds the same mapping again. Everything else (record ids scoped by organization, dates, amounts) is copied exactly.
 * Document revision chains are rewritten and their checksums recomputed; signing ledger entries are appended to the
 * shared chain; stored files are copied to the new organization's own prefix after the rows. Logins are new: every
 * person gets a new identity and email.
 */
import { createHash, randomBytes } from "node:crypto";
import { cp, readdir, readFile, rm, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import type { PoolClient } from "pg";
import { env } from "../../src/config/env.js";
import { isFirstMeasurePostgresEnabled, queryPostgres, withPostgresClient } from "../../src/database/postgres.js";
import { COLLECTION_RULES, OBJECT_PREFIXES, ORDER_OBJECTS, TABLE_RULES, type TableRule } from "./rules.js";

type Json = Record<string, unknown>;
type Column = { name: string; type: string; udt: string; hasDefault: boolean; serial: boolean };
type Table = { name: string; columns: Column[]; unique: Array<{ primary: boolean; cols: string[] }>; references: Set<string>; self: boolean;
  /** A reference from one column to another of the same table (a tree: a parent's id), when there is exactly one. */
  tree: { column: string; references: string } | null };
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
  /** Where the copy stands, after every unit it writes (`detail` is a `CopyProgress`). */
  onProgress?: (step: string, detail?: Json) => void;
  /** Tests: called after each unit is written and marked done (throwing here stops the copy as a crash would). */
  afterUnit?: (unit: string) => unknown;
  /** Check only (`checkCopy`): writes the whole copy in one transaction and rolls it back. */
  dryRun?: boolean;
  /** How many connections write at once (default 3). Capped to leave the pool room. */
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
    const table: Table = tables.get(row.table) || { name: row.table, columns: [], unique: [], references: new Set<string>(), self: false, tree: null };
    const type = String(row.type);
    table.columns.push({ name: row.name, type, udt: String(row.udt), hasDefault: !!row.has_default, serial: !!row.identity || /nextval\(/.test(String(row.default_expr)) || /^(bigserial|serial)/.test(type) });
    tables.set(row.table, table);
  }
  const unique = await client.query(`SELECT c.relname AS table, i.indisprimary AS primary, array_agg(a.attname::text ORDER BY k.ord) AS cols, bool_or(k.attnum = 0) AS expression
    FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
    WHERE n.nspname = current_schema() AND i.indisunique GROUP BY c.relname, i.indexrelid, i.indisprimary`);
  for (const row of unique.rows) if (!row.expression && tables.has(row.table)) tables.get(row.table)!.unique.push({ primary: !!row.primary, cols: (row.cols as string[]).filter(Boolean) });
  const references = await client.query(`SELECT cl.relname AS table, rc.relname AS referenced,
      (SELECT array_agg(a.attname::text) FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attnum = ANY(con.conkey)) AS columns,
      (SELECT array_agg(a.attname::text) FROM pg_attribute a WHERE a.attrelid = con.confrelid AND a.attnum = ANY(con.confkey)) AS referenced_columns
    FROM pg_constraint con
    JOIN pg_class cl ON cl.oid = con.conrelid JOIN pg_class rc ON rc.oid = con.confrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
    WHERE con.contype = 'f' AND n.nspname = current_schema()`);
  const trees = new Map<string, Array<{ column: string; references: string }>>();
  for (const row of references.rows) {
    const table = tables.get(row.table);
    if (!table) continue;
    if (row.table !== row.referenced) table.references.add(row.referenced);
    else {
      table.self = true;
      const [column] = row.columns as string[], [referenced] = row.referenced_columns as string[];
      if ((row.columns as string[]).length === 1 && column && referenced) trees.set(row.table, [...(trees.get(row.table) || []), { column, references: referenced }]);
    }
  }
  for (const [name, list] of trees) if (list.length === 1) tables.get(name)!.tree = list[0]!;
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

/** n connections from the pool, for the length of `fn`. */
async function withClients<T>(n: number, fn: (clients: PoolClient[]) => Promise<T>, held: PoolClient[] = []): Promise<T> {
  if (held.length >= n) return fn(held);
  return withPostgresClient((client) => withClients(n, fn, [...held, client]));
}

/** Writes rows (every value as text, bytea as hex) with one statement. */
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
  for (const row of rows) for (const value of row) bytes += typeof value === "string" ? value.length : value == null ? 0 : 8;
  return bytes;
};

/**
 * The rows in batches of about `BATCH_BYTES`: the first fetch is small, and each next one is sized from the rows seen
 * so far. A fixed 4000 rows held gigabytes for signing packages and ran the web process out of memory (2026-12-05).
 * Inside a transaction (a cursor).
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

/** What a copy reads of the source before it writes: what to copy, the id mapping, the logins and the orders. */
type Prepared = { tables: Map<string, Table>; plans: Plan[]; map: Rewriter; rollout: string; logins: Map<string, { email: string; password_hash: string; password_algo?: string }>;
  identities: CopyResult["identities"]; orders: Array<[string, string]> };

/**
 * Reads what to copy and builds the mapping. The mapping is derived from the source and the new organization's id
 * alone, so it comes out the same every time it is built: a resumed copy builds it again rather than storing it.
 */
async function prepare(client: PoolClient, sourceOrgId: string, target: string, options: CopyOptions, refuse: (problem: CopyProblem) => void, problems?: CopyProblem[]): Promise<Prepared> {
  const salt = target;
  const { platformRolloutConfigurationKey } = await import("../capabilities.js");
  const rollout = platformRolloutConfigurationKey(sourceOrgId);
  const map = new Rewriter(sourceOrgId, target);
  map.add(rollout, platformRolloutConfigurationKey(target));
  for (const [from, to] of Object.entries(options.also || {})) map.add(from, to);
  const tables = await readSchema(client);
  const plans = planTables(tables, problems);
  const exists = await client.query("SELECT document FROM platform_organizations WHERE id = $1", [sourceOrgId]);
  if (!exists.rows[0]) throw new OrgCopyError(`There is no organization ${sourceOrgId} to copy.`);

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

  // The mapping: logins, then every id that is unique across organizations, then fresh public ids.
  const people = await client.query(`SELECT id, email, document FROM platform_identities WHERE ${placeholders(String((TABLE_RULES.platform_identities as { where: string }).where))}`, [sourceOrgId]);
  const logins: Prepared["logins"] = new Map();
  const identities: CopyResult["identities"] = [];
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
      const values = await client.query({ text: "SELECT DISTINCT document->'data'#>>$3::text[] FROM platform_documents WHERE organization_id = $1 AND collection = $2", values: [sourceOrgId, collection, field.split(".")], rowMode: "array" });
      for (const [value] of values.rows as Array<[string | null]>) if (value && value.length >= 10) map.add(value, freshId(value, salt));
    }
  }
  // FirstMeasure orders: their files are copied to the new order ids after the rows.
  let orders: Array<[string, string]> = [];
  if (tables.has("projects")) {
    const ids = (await client.query({ text: "SELECT id FROM projects WHERE organization_id = $1", values: [sourceOrgId], rowMode: "array" })).rows as Array<[string]>;
    orders = ids.map(([id]) => [id, map.tokens.get(id) || ""]);
    const unmapped = orders.filter(([, next]) => !next).map(([id]) => id);
    if (unmapped.length) refuse({ table: "projects", message: `FirstMeasure orders without a new id: ${unmapped.slice(0, 5).join(", ")}.` });
  }
  return { tables, plans, map, rollout, logins, identities, orders };
}

const paramsFor = (plan: Plan, source: string, rollout: string) => plan.where.includes("$2") ? [source, rollout] : [source];

/** How one table's rows are rewritten: the mapping, plus the steps rows that hold more than plain data need. */
async function rowRewriter(plan: Plan, prepared: Prepared, source: string, target: string) {
  const table = plan.table;
  const columns = table.columns.filter((column) => !plan.renumber.includes(column.name));
  const rewritten = columns.map((column) => REWRITTEN.has(column.type.replace(/\(.*$/, "")) || column.type.endsWith("[]") && /^(text|character)/.test(column.type));
  // A revision chain is rebuilt in order from its first revision: given every revision of a subject, in order.
  const revisions = plan.rule.then === "document_revisions" ? await revisionRewriter(columns, prepared.map) : null;
  const heads = plan.rule.then === "document_revision_heads" ? await headRewriter(columns, prepared.map) : null;
  const sealedAt = table.name === "document_signing_packages" ? columns.findIndex((column) => column.name === "value_json") : -1;
  const map = prepared.map;
  // A row the source gained after the mapping was built (its worker still delivering events, say) has keys the mapping
  // has never seen: they get their new ids here, the same ones `prepare` would give them, so they never repeat the
  // source's own keys and a resumed copy agrees.
  const freshAt = plan.fresh.map((name) => columns.findIndex((column) => column.name === name)).filter((index) => index >= 0);
  const late = (value: string | null) => {
    if (!value || value === source || map.tokens.has(value) || map.exact.has(value) || value.length < 10 || /^[a-z]+$/.test(value)) return;
    map.add(value, freshId(value, target));
  };
  // A row still open in the source arrives finished (the rule's `settle`). Written after the mapping, so the
  // note keeps the source's id.
  const settle = plan.rule.settle;
  const at = (name: string) => {
    const index = columns.findIndex((column) => column.name === name);
    if (index < 0) throw new OrgCopyError(`${table.name} has no column ${name}, which its rule's settle names (platform/org-copy/rules.ts).`);
    return index;
  };
  const settled = settle ? { column: at(settle.column), open: new Set(settle.open), to: settle.to,
    set: Object.entries(settle.set || {}).map(([name, value]) => [at(name), value === null ? null : value.replaceAll(":source", source)] as const) } : null;
  return {
    columns,
    apply: (rows: Array<Array<string | null>>) => rows.map((row) => {
      for (const index of freshAt) late(row[index]);
      const next = row.map((value, index) => value === null || !rewritten[index] ? value : index === sealedAt ? sealedRow(value, map) : map.rewrite(value));
      if (settled && settled.open.has(String(next[settled.column]))) {
        next[settled.column] = settled.to;
        for (const [index, value] of settled.set) next[index] = value;
      }
      if (table.name === "platform_identities") identityRow(columns, next, prepared.logins, source, target, map);
      revisions?.(next);
      heads?.(next);
      return next;
    }),
  };
}

const conflictMessage = (table: string, constraint?: string) => `Copying ${table} repeats a key (${constraint || "unique"}) the source's rows already hold: name its column in the table's rule as \`fresh\` (platform/org-copy/rules.ts).`;

/**
 * Copies one organization into a new one: a resumable job (`runCopyJob`), or with `dryRun` a check that writes
 * nothing (`checkCopy`). Throws before writing anything if a store has no rule. The new organization's record keeps the
 * source's name; the caller names it.
 */
export async function copyOrganization(sourceOrgId: string, options: CopyOptions): Promise<CopyResult & { stopped?: boolean; progress?: CopyProgress }> {
  if (env.isProduction) throw new OrgCopyError("Organizations are copied on development only.");
  if (!isFirstMeasurePostgresEnabled()) throw new OrgCopyError("Copying an organization needs PostgreSQL storage.");
  if (options.dryRun) return checkCopy(sourceOrgId, options);
  return runCopyJob(sourceOrgId, { ...options, targetOrgId: options.targetOrgId || `org_${randomBytes(8).toString("hex")}` });
}

/**
 * A dry run: the whole copy inside one transaction, each batch under a savepoint so every refusal is recorded rather
 * than the first, then rolled back. No files are copied and the ledger is not touched.
 */
async function checkCopy(sourceOrgId: string, options: CopyOptions): Promise<CopyResult> {
  const started = Date.now();
  const target = options.targetOrgId || `org_${randomBytes(8).toString("hex")}`;
  const problems: CopyProblem[] = [];
  const refuse = (problem: CopyProblem) => { if (!problems.some((seen) => seen.table === problem.table && seen.constraint === problem.constraint && seen.message === problem.message)) problems.push(problem); };
  const rows: Record<string, number> = {};
  const timings: Record<string, number> = {};
  let identities: CopyResult["identities"] = [];
  let keys: NonNullable<CopyResult["keys"]> = [];
  await withPostgresClient(async (client) => {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      await client.query("SET LOCAL statement_timeout = 0");
      await client.query("SET LOCAL lock_timeout = '60s'");
      const prepared = await prepare(client, sourceOrgId, target, options, refuse, problems);
      identities = prepared.identities;
      keys = await uncoveredKeys(client, prepared.plans);
      timings.prepare = Date.now() - started;
      for (const plan of prepared.plans) {
        if (plan.table.name === "document_signing_ledger") continue;
        const { columns, apply } = await rowRewriter(plan, prepared, sourceOrgId, target);
        const order = plan.rule.then === "document_revisions" ? " ORDER BY subject_type, subject_id, seq" : "";
        let count = 0;
        for await (const batch of batches(client, `SELECT ${selectList(plan.table, plan.renumber)} FROM ${q(plan.table.name)} WHERE ${plan.where}${order}`, paramsFor(plan, sourceOrgId, prepared.rollout))) {
          const out = apply(batch);
          await client.query("SAVEPOINT org_copy_batch");
          const failed = await insertRows(client, plan.table, columns, out).then(() => null, (error: { code?: string; constraint?: string; message?: string }) => error);
          if (failed) {
            await client.query("ROLLBACK TO SAVEPOINT org_copy_batch");
            refuse(failed.code === "23505" ? { table: plan.table.name, constraint: failed.constraint || "", code: failed.code, message: conflictMessage(plan.table.name, failed.constraint) }
              : { table: plan.table.name, constraint: failed.constraint || "", code: failed.code || "", message: String(failed.message || failed).slice(0, 300) });
            continue;
          }
          await client.query("RELEASE SAVEPOINT org_copy_batch");
          count += out.length;
        }
        if (count) rows[plan.table.name] = count;
      }
      timings.rows = Date.now() - started - timings.prepare;
    } finally { await client.query("ROLLBACK").catch(() => undefined); }
  });
  return { org_id: target, ms: Date.now() - started, rows, objects: 0, identities, timings, problems, keys };
}

// ---- The copy as a resumable job -----------------------------------------------------------------------------------
//
// A copy is planned once: each table's rows are split into chunks by key (its primary key; heap order for a table
// whose rows reference each other, so a parent is written before its children; whole subjects for revision chains),
// and the chunks, with the stored files and the steps after them, are its units. Each chunk is read, rewritten,
// inserted and marked done in one transaction, so a chunk is written exactly once whatever stops the copy, and a
// resumed copy (any process, after any number of restarts) writes only the units not marked. The source is a master
// that is never written after its build, so reading each chunk on its own is reading one moment.

type Chunk = { unit: string; table: string; lo: string[] | null; hi: string[]; rows: number };
type JobPlan = { version: 1; tables: Array<{ name: string; key: string[]; types: string[]; rows: number }>; chunks: Chunk[]; objects: string[]; ledger: boolean; rows_total: number };
export type CopyJobStatus = "running" | "stopped" | "failed" | "complete";
export type CopyProgress = { status: CopyJobStatus; phase: "rows" | "ledger" | "files" | "lookups" | "complete"; rows_done: number; rows_total: number;
  table: string; table_done: number; table_total: number; files_done: number; files_total: number; error?: string };

/** A copy that cannot finish: the same unit failed again and again, or the source holds what a copy refuses. */
export class CopyFailed extends OrgCopyError {
  constructor(message: string, public table: string) { super(message, { table }); this.code = "org_copy_failed"; }
}

/** A chunk holds at most this many rows, or about this much stored data (a row's size as stored, compressed). */
const CHUNK_ROWS = 2000;
const CHUNK_BYTES = 4 * 1024 * 1024;
/** A unit that fails this many times (each run tries it again) fails the copy. */
const UNIT_TRIES = 3;
const TRANSIENT = new Set(["40P01", "40001", "55P03"]);

let jobTables: Promise<void> | null = null;
function ensureJobTables() {
  jobTables ??= withPostgresClient(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('platform-org-copy-job-tables'))");
      await client.query(`CREATE TABLE IF NOT EXISTS org_copy_jobs (target_org_id TEXT PRIMARY KEY, source_org_id TEXT NOT NULL, status TEXT NOT NULL, plan JSONB NOT NULL,
        error TEXT, failures JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      await client.query(`CREATE TABLE IF NOT EXISTS org_copy_done (target_org_id TEXT NOT NULL, unit TEXT NOT NULL, rows INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (target_org_id, unit))`);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
  }).catch((error) => { jobTables = null; throw error; });
  return jobTables;
}

/** The key a table's chunks are cut by. */
function chunkKey(plan: Plan) {
  const table = plan.table;
  const type = (name: string) => table.columns.find((column) => column.name === name)?.type || "text";
  if (plan.rule.then === "document_revisions") return { cols: ["subject_type", "subject_id", "seq"], types: ["subject_type", "subject_id", "seq"].map(type), whole: 2 };
  const primary = table.unique.find((key) => key.primary);
  // A tree (rows naming a parent row of the same table): by depth from its roots, so every parent is written in an
  // earlier chunk than its children.
  if (table.self && table.tree && primary?.cols.length === 1 && primary.cols[0] === table.tree.references) return { cols: ["org_copy_depth", table.tree.references], types: ["integer", type(table.tree.references)], whole: 0 };
  if (!table.self && primary && primary.cols.length && primary.cols.every((name) => table.columns.some((column) => column.name === name))) return { cols: primary.cols, types: primary.cols.map(type), whole: 0 };
  return { cols: ["ctid"], types: ["tid"], whole: 0 };
}
const keyExpr = (name: string) => name === "ctid" ? "ctid" : name === "org_copy_depth" ? "org_copy_tree.org_copy_depth" : q(name);

/** The rows a chunk key reads from: the table, joined to each row's depth when the key is a tree's. */
function keySource(plan: Plan, key: { cols: string[] }) {
  const table = q(plan.table.name);
  if (key.cols[0] !== "org_copy_depth" || !plan.table.tree) return { prefix: "", from: table };
  const id = q(plan.table.tree.references), parent = q(plan.table.tree.column);
  // Roots: no parent, or a parent the copy does not copy. Each row once (its depth from its root).
  return {
    prefix: `WITH RECURSIVE org_copy_rows AS (SELECT ${id} AS org_copy_id, ${parent} AS org_copy_parent FROM ${table} WHERE ${plan.where}),
      org_copy_tree AS (SELECT org_copy_id, 0 AS org_copy_depth FROM org_copy_rows WHERE org_copy_parent IS NULL OR org_copy_parent NOT IN (SELECT org_copy_id FROM org_copy_rows)
        UNION ALL SELECT r.org_copy_id, t.org_copy_depth + 1 FROM org_copy_rows r JOIN org_copy_tree t ON r.org_copy_parent = t.org_copy_id) `,
    from: `${table} JOIN org_copy_tree ON org_copy_tree.org_copy_id = ${table}.${id}`,
  };
}

/** Splits every table's rows into chunks (reads keys and stored sizes only). */
async function planChunks(client: PoolClient, prepared: Prepared, source: string): Promise<JobPlan> {
  const tables: JobPlan["tables"] = [], chunks: Chunk[] = [];
  for (const plan of prepared.plans) {
    const name = plan.table.name;
    if (name === "document_signing_ledger") continue;
    const key = chunkKey(plan);
    const exprs = key.cols.map(keyExpr);
    let lo: string[] | null = null, last: string[] | null = null, n = 0, bytes = 0, index = 0, total = 0;
    const close = () => { chunks.push({ unit: `rows:${name}:${index++}`, table: name, lo, hi: last!, rows: n }); lo = last; n = 0; bytes = 0; };
    const rows = keySource(plan, key);
    const sql = `${rows.prefix}SELECT ${exprs.map((expr) => `${expr}::text`).join(", ")}, pg_column_size(${q(name)}.*) FROM ${rows.from} WHERE ${plan.where} ORDER BY ${exprs.join(", ")}`;
    for await (const batch of batches(client, sql, paramsFor(plan, source, prepared.rollout))) {
      for (const row of batch) {
        const k = row.slice(0, key.cols.length) as string[];
        const size = Number(row[key.cols.length]) || 0;
        const boundary = !key.whole || !last || k.slice(0, key.whole).join("\0") !== last.slice(0, key.whole).join("\0");
        if (n && (n >= CHUNK_ROWS || bytes + size > CHUNK_BYTES) && boundary) close();
        last = k; n += 1; bytes += size; total += 1;
      }
    }
    if (n) close();
    tables.push({ name, key: key.cols, types: key.types, rows: total });
  }
  const objects = [...OBJECT_PREFIXES.map((_, index) => `files:prefix:${index}`), ...prepared.orders.filter(([, to]) => to).map(([from, to]) => `files:order:${from}:${to}`)];
  return { version: 1, tables, chunks, objects, ledger: prepared.plans.some((plan) => plan.table.name === "document_signing_ledger"), rows_total: tables.reduce((sum, table) => sum + table.rows, 0) };
}

/** Where a copy stands, from its plan and the units marked done. */
function progressOf(plan: JobPlan, done: Map<string, number>, status: CopyJobStatus, error?: string | null): CopyProgress {
  let rowsDone = 0;
  const byTable = new Map<string, { done: number; total: number; left: number }>();
  for (const chunk of plan.chunks) {
    const entry = byTable.get(chunk.table) || { done: 0, total: 0, left: 0 };
    entry.total += chunk.rows;
    if (done.has(chunk.unit)) { entry.done += chunk.rows; rowsDone += chunk.rows; } else entry.left += 1;
    byTable.set(chunk.table, entry);
  }
  const current = plan.tables.find((table) => (byTable.get(table.name)?.left || 0) > 0);
  const filesDone = plan.objects.filter((unit) => done.has(unit)).length;
  const phase: CopyProgress["phase"] = current ? "rows" : plan.ledger && !done.has("ledger") ? "ledger" : filesDone < plan.objects.length ? "files" : !done.has("lookups") ? "lookups" : "complete";
  const entry = current ? byTable.get(current.name)! : null;
  return { status, phase, rows_done: rowsDone, rows_total: plan.rows_total, table: current?.name || "", table_done: entry?.done || 0, table_total: entry?.total || 0,
    files_done: filesDone, files_total: plan.objects.length, ...(error ? { error } : {}) };
}

async function readJob(target: string) {
  const job = (await queryPostgres("SELECT status, plan, error, failures FROM org_copy_jobs WHERE target_org_id = $1", [target])).rows[0];
  if (!job) return null;
  const done = new Map(((await queryPostgres("SELECT unit, rows FROM org_copy_done WHERE target_org_id = $1", [target])).rows as Array<{ unit: string; rows: number }>).map((row) => [row.unit, Number(row.rows)]));
  return { status: String(job.status) as CopyJobStatus, plan: job.plan as JobPlan, error: job.error ? String(job.error) : null, done };
}

/** Where the copy into `target` stands, or null when there is no copy job for it. */
export async function copyProgress(target: string): Promise<CopyProgress | null> {
  if (!isFirstMeasurePostgresEnabled()) return null;
  await ensureJobTables();
  const job = await readJob(target);
  return job ? progressOf(job.plan, job.done, job.status, job.error) : null;
}

/** Stops a running copy (between chunks; it keeps what it wrote) or lets a stopped one run again. Returns whether it changed. */
export async function setCopyJobStatus(target: string, status: "running" | "stopped") {
  if (!isFirstMeasurePostgresEnabled()) return false;
  await ensureJobTables();
  const from = status === "stopped" ? "running" : "stopped";
  return ((await queryPostgres("UPDATE org_copy_jobs SET status = $2, updated_at = now() WHERE target_org_id = $1 AND status = $3", [target, status, from])).rowCount || 0) > 0;
}

async function failJob(target: string, message: string, table: string): Promise<never> {
  await queryPostgres("UPDATE org_copy_jobs SET status = 'failed', error = $2, updated_at = now() WHERE target_org_id = $1", [target, message]);
  throw new CopyFailed(message, table);
}

/** Writes one chunk and marks it done, in one transaction. Returns how many rows it wrote (0 when it was already done). */
async function writeChunk(client: PoolClient, chunk: Chunk, plan: Plan, key: { cols: string[]; types: string[] }, prepared: Prepared, source: string, target: string) {
  const values: unknown[] = paramsFor(plan, source, prepared.rollout);
  const bound = (keys: string[]) => `(${keys.map((value, index) => { values.push(value); return `$${values.length}::${key.types[index]}`; }).join(", ")})`;
  const exprs = key.cols.map(keyExpr);
  const tuple = `(${exprs.join(", ")})`;
  const range = `${chunk.lo ? ` AND ${tuple} > ${bound(chunk.lo)}` : ""} AND ${tuple} <= ${bound(chunk.hi)}`;
  const rows = keySource(plan, key);
  const sql = `${rows.prefix}SELECT ${selectList(plan.table, plan.renumber)} FROM ${rows.from} WHERE (${plan.where})${range} ORDER BY ${exprs.join(", ")}`;
  for (let attempt = 1; ; attempt += 1) {
    // Made for each try: a revision chain's rewriter carries the chain's state.
    const { columns, apply } = await rowRewriter(plan, prepared, source, target);
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL statement_timeout = 0");
      await client.query("SET LOCAL lock_timeout = '60s'");
      const marked = await client.query("INSERT INTO org_copy_done (target_org_id, unit, rows) VALUES ($1, $2, 0) ON CONFLICT DO NOTHING", [target, chunk.unit]);
      if (!marked.rowCount) { await client.query("ROLLBACK"); return 0; }
      const read = await client.query({ text: sql, values, rowMode: "array" });
      const out = apply(read.rows as Array<Array<string | null>>);
      await insertRows(client, plan.table, columns, out);
      await client.query("UPDATE org_copy_done SET rows = $3 WHERE target_org_id = $1 AND unit = $2", [target, chunk.unit, out.length]);
      await client.query("COMMIT");
      return out.length;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (attempt >= 3 || !TRANSIENT.has(String((error as { code?: string }).code))) throw error;
    }
  }
}

/**
 * Makes or continues the copy into `options.targetOrgId`: plans it the first time, then writes every unit not yet
 * marked done, on `connections` connections at once (a table after the tables it references), then the signing
 * ledger, the stored files and the lookup rows. Stops between units when the job is stopped (returns `stopped`). A
 * unit that keeps failing, or a refusal, marks the job failed and throws `CopyFailed`; any other error (a lost
 * connection, a restart) leaves the job running to be resumed. Nothing it wrote is removed here: removing a copy is
 * `deleteOrganizationData`.
 */
export async function runCopyJob(sourceOrgId: string, options: CopyOptions & { targetOrgId: string }): Promise<CopyResult & { stopped?: boolean; progress?: CopyProgress }> {
  if (env.isProduction) throw new OrgCopyError("Organizations are copied on development only.");
  if (!isFirstMeasurePostgresEnabled()) throw new OrgCopyError("Copying an organization needs PostgreSQL storage.");
  await ensureJobTables();
  const started = Date.now();
  const target = options.targetOrgId;
  const timings: Record<string, number> = {};
  let mark = Date.now();
  const lap = (name: string) => { timings[name] = (timings[name] || 0) + Date.now() - mark; mark = Date.now(); };
  const refuse = (problem: CopyProblem) => { throw new CopyFailed(problem.message, problem.table); };

  // The plan (once) and the mapping (every run, from the source).
  let prepared!: Prepared;
  let jobPlan!: JobPlan;
  try {
    await withPostgresClient(async (client) => {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      try {
        await client.query("SET LOCAL statement_timeout = 0");
        await client.query("SET LOCAL lock_timeout = '60s'");
        const job = (await client.query("SELECT status, plan, error FROM org_copy_jobs WHERE target_org_id = $1", [target])).rows[0];
        if (job?.status === "failed") throw new CopyFailed(String(job.error || "The copy failed."), "");
        if (!job && (await client.query("SELECT 1 FROM platform_organizations WHERE id = $1", [target])).rows[0]) throw new OrgCopyError(`Organization ${target} already exists.`);
        prepared = await prepare(client, sourceOrgId, target, options, refuse);
        lap("prepare");
        if (job) jobPlan = job.plan as JobPlan;
        else {
          jobPlan = await planChunks(client, prepared, sourceOrgId);
          await client.query("INSERT INTO org_copy_jobs (target_org_id, source_org_id, status, plan) VALUES ($1, $2, 'running', $3::jsonb)", [target, sourceOrgId, JSON.stringify(jobPlan)]);
          lap("plan");
        }
        await client.query("COMMIT");
      } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    });
  } catch (error) {
    // A refusal at the start is the copy's answer; it has written nothing.
    if (error instanceof CopyFailed && (await readJob(target))) await failJob(target, error.message, error.table);
    throw error;
  }

  const state = await readJob(target);
  if (!state) throw new OrgCopyError(`The copy into ${target} has no plan.`);
  const done = state.done;
  const report = () => { const progress = progressOf(jobPlan, done, "running"); options.onProgress?.("progress", progress as unknown as Json); return progress; };
  const result = (stopped: boolean): CopyResult & { stopped?: boolean; progress?: CopyProgress } => {
    const rows: Record<string, number> = {};
    for (const chunk of jobPlan.chunks) if (done.has(chunk.unit)) rows[chunk.table] = (rows[chunk.table] || 0) + (done.get(chunk.unit) || 0);
    for (const name of Object.keys(rows)) if (!rows[name]) delete rows[name];
    if (done.get("ledger")) rows.document_signing_ledger = done.get("ledger")!;
    const objects = jobPlan.objects.reduce((sum, unit) => sum + (done.get(unit) || 0), 0);
    return { org_id: target, ms: Date.now() - started, rows, objects, identities: prepared.identities, timings, ...(stopped ? { stopped: true, progress: progressOf(jobPlan, done, "stopped") } : {}) };
  };
  if (state.status === "stopped") return result(true);
  if (state.status === "complete") return result(false);
  report();

  // Units that keep failing: counted per unit across runs; the third fails the copy.
  const failed = async (unit: string, table: string, error: unknown): Promise<never> => {
    const err = error as { code?: string; constraint?: string; message?: string };
    if (error instanceof OrgCopyError) await failJob(target, error.message, table);
    if (err.code?.startsWith("23")) await failJob(target, err.code === "23505" ? conflictMessage(table, err.constraint) : `Copying ${table}: ${String(err.message || error).slice(0, 300)}`, table);
    const tries = Number((await queryPostgres(`UPDATE org_copy_jobs SET failures = jsonb_set(failures, ARRAY[$2], to_jsonb(COALESCE((failures->>$2)::int, 0) + 1)), updated_at = now()
      WHERE target_org_id = $1 RETURNING (failures->>$2)::int AS n`, [target, unit])).rows[0]?.n || 0);
    if (tries >= UNIT_TRIES) await failJob(target, `Copying ${table || unit} failed ${tries} times: ${String(err.message || error).slice(0, 300)}`, table);
    throw error;
  };
  const stoppedNow = async () => String((await queryPostgres("SELECT status FROM org_copy_jobs WHERE target_org_id = $1", [target])).rows[0]?.status || "") !== "running";

  // The rows: chunks in plan order, each table after the tables it references that the copy writes.
  const plansByName = new Map(prepared.plans.map((plan) => [plan.table.name, plan]));
  const keys = new Map(jobPlan.tables.map((table) => [table.name, { cols: table.key, types: table.types }]));
  const order = new Map(jobPlan.tables.map((table, index) => [table.name, index]));
  const deps = new Map(jobPlan.tables.map((table) => [table.name, [...(plansByName.get(table.name)?.table.references || [])].filter((name) => name !== table.name && (order.get(name) ?? Infinity) < order.get(table.name)!)]));
  const pending = jobPlan.chunks.filter((chunk) => !done.has(chunk.unit));
  const left = new Map<string, number>();
  for (const chunk of pending) left.set(chunk.table, (left.get(chunk.table) || 0) + 1);
  const inflight = new Map<string, number>();
  let wake: Array<() => void> = [];
  const notify = () => { const waiting = wake; wake = []; for (const resolve of waiting) resolve(); };
  let failure: unknown = null, stopped = false;
  const ready = (chunk: Chunk) => (deps.get(chunk.table) || []).every((name) => !left.get(name))
    && (!plansByName.get(chunk.table)?.table.self || (!inflight.get(chunk.table) && pending.find((other) => other.table === chunk.table) === chunk));
  const workers = Math.max(1, Math.min(options.connections ?? 3, env.postgresPoolMax - 2));
  timings.writers = workers;
  const work = async (client: PoolClient) => {
    for (;;) {
      if (failure || stopped) return;
      const at = pending.findIndex(ready);
      if (at < 0) {
        if (!pending.length) return;
        if (![...inflight.values()].some(Boolean)) { failure ??= new OrgCopyError("The copy plan's tables wait on each other."); notify(); return; }
        await new Promise<void>((resolve) => wake.push(resolve));
        continue;
      }
      const chunk = pending.splice(at, 1)[0]!;
      inflight.set(chunk.table, (inflight.get(chunk.table) || 0) + 1);
      try {
        if (await stoppedNow()) { stopped = true; pending.unshift(chunk); return; }
        const plan = plansByName.get(chunk.table);
        if (!plan) throw new OrgCopyError(`The copy plan names ${chunk.table}, which the copy no longer copies.`);
        const wrote = await writeChunk(client, chunk, plan, keys.get(chunk.table)!, prepared, sourceOrgId, target).catch((error) => failed(chunk.unit, chunk.table, error));
        done.set(chunk.unit, wrote);
        left.set(chunk.table, (left.get(chunk.table) || 1) - 1);
        report();
        await options.afterUnit?.(chunk.unit);
      } catch (error) { failure ??= error; }
      finally { inflight.set(chunk.table, (inflight.get(chunk.table) || 1) - 1); notify(); }
    }
  };
  await withClients(workers, (clients) => Promise.all(clients.map(work)));
  if (failure) throw failure;
  lap("rows");
  if (stopped) return result(true);

  // The signing ledger: appended to the shared chain under its lock, marked done in the same transaction.
  if (jobPlan.ledger && !done.has("ledger")) {
    if (await stoppedNow()) return result(true);
    const count = await withPostgresClient(async (client) => {
      await client.query("BEGIN");
      try {
        const marked = await client.query("INSERT INTO org_copy_done (target_org_id, unit, rows) VALUES ($1, 'ledger', 0) ON CONFLICT DO NOTHING", [target]);
        if (!marked.rowCount) { await client.query("ROLLBACK"); return Number((await client.query("SELECT rows FROM org_copy_done WHERE target_org_id = $1 AND unit = 'ledger'", [target])).rows[0]?.rows || 0); }
        const n = await appendLedger(client, sourceOrgId, target, prepared.map);
        await client.query("UPDATE org_copy_done SET rows = $2 WHERE target_org_id = $1 AND unit = 'ledger'", [target, n]);
        await client.query("COMMIT");
        return n;
      } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    }).catch((error) => failed("ledger", "document_signing_ledger", error));
    done.set("ledger", count);
    report();
    await options.afterUnit?.("ledger");
    lap("ledger");
  }

  // Stored files: each prefix, then each order's files, a unit at a time (copying a unit again overwrites it).
  const files = jobPlan.objects.filter((unit) => !done.has(unit));
  let filesStopped = false;
  const copyUnit = async (unit: string) => {
    if (filesStopped || failure) return 0;
    if (await stoppedNow()) { filesStopped = true; return 0; }
    const n = await copyObjectUnit(unit, sourceOrgId, target, prepared.map).catch((error) => failed(unit, "", error));
    await queryPostgres("INSERT INTO org_copy_done (target_org_id, unit, rows) VALUES ($1, $2, $3) ON CONFLICT (target_org_id, unit) DO UPDATE SET rows = EXCLUDED.rows", [target, unit, n]);
    done.set(unit, n);
    report();
    await options.afterUnit?.(unit);
    return n;
  };
  for (const unit of files.filter((unit) => unit.startsWith("files:prefix:"))) await copyUnit(unit).catch((error) => { failure ??= error; return 0; });
  if (!failure) await inParallel(files.filter((unit) => unit.startsWith("files:order:")), 8, (unit) => copyUnit(unit).catch((error) => { failure ??= error; return 0; }));
  if (failure) throw failure;
  if (filesStopped) return result(true);
  lap("objects");

  // The copy wrote its records as rows, not through the storage layer, so their lookup rows are written here.
  if (!done.has("lookups")) {
    if (await stoppedNow()) return result(true);
    await (await import("../lookups.js")).rebuildOrganizationLookups(target).catch((error) => failed("lookups", "", error));
    await queryPostgres("INSERT INTO org_copy_done (target_org_id, unit, rows) VALUES ($1, 'lookups', 0) ON CONFLICT DO NOTHING", [target]);
    done.set("lookups", 0);
    lap("lookups");
  }
  // The same goes for the schedule event index (scheduling/event-store.ts).
  if (!done.has("schedule_index")) {
    if (await stoppedNow()) return result(true);
    await (await import("../../scheduling/event-store.js")).rebuildOrganizationScheduleIndex(target).catch((error) => failed("schedule_index", "", error));
    await queryPostgres("INSERT INTO org_copy_done (target_org_id, unit, rows) VALUES ($1, 'schedule_index', 0) ON CONFLICT DO NOTHING", [target]);
    done.set("schedule_index", 0);
    lap("schedule_index");
  }
  await queryPostgres("UPDATE org_copy_jobs SET status = 'complete', updated_at = now() WHERE target_org_id = $1", [target]);
  report();
  return result(false);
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
 * One unit of stored files: an organization prefix (`files:prefix:<index>`) or one FirstMeasure order's files under its
 * new id (`files:order:<from>:<to>`). Server-side copies in object storage, or file copies under the storage roots,
 * with the ids inside JSON (and an order's XML) rewritten. The source's objects are only read; copying a unit again
 * overwrites what it copied before.
 */
async function copyObjectUnit(unit: string, source: string, target: string, map: Rewriter) {
  const { isSpacesArtifactStorageEnabled, copySharedObjectPrefix } = await import("../../src/storage/project_artifacts.js");
  const spaces = isSpacesArtifactStorageEnabled();
  const rewrite = (pattern: RegExp) => ({ test: (key: string) => pattern.test(key), apply: (text: string) => map.rewrite(text) });
  const copyLocal = async (local: string, from: string, to: string, pattern: RegExp) => {
    const kind = local.slice(0, local.indexOf(":")), relative = local.slice(local.indexOf(":") + 1);
    const root = await localRoot(kind);
    const sourceDir = path.resolve(root, relative.replace(":org", from).replace(":id", from));
    const destination = path.resolve(root, relative.replace(":org", to).replace(":id", to));
    if (!(await stat(sourceDir).catch(() => null))) return 0;
    await cp(sourceDir, destination, { recursive: true, force: true });
    return rewriteFiles(destination, map, pattern);
  };
  const [, kind, from = "", to = ""] = unit.split(":");
  if (kind === "prefix") {
    const prefix = OBJECT_PREFIXES[Number(from)];
    if (!prefix) return 0;
    return spaces
      ? copySharedObjectPrefix(prefix.key.replace(":org", source).replace(/\/$/, ""), prefix.key.replace(":org", target).replace(/\/$/, ""), 24, rewrite(JSON_FILE))
      : copyLocal(prefix.local, source, target, JSON_FILE);
  }
  if (kind !== "order" || !from || !to) throw new OrgCopyError(`Unknown file unit ${unit}.`);
  return spaces
    ? copySharedObjectPrefix(ORDER_OBJECTS.key.replace(":id", from.toLowerCase()).replace(/\/$/, ""), ORDER_OBJECTS.key.replace(":id", to.toLowerCase()).replace(/\/$/, ""), 6, rewrite(ORDER_OBJECTS.rewrite))
    : copyLocal(ORDER_OBJECTS.local, from.toLowerCase(), to.toLowerCase(), ORDER_OBJECTS.rewrite);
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
      // The copier's plan and checkpoints for it, if it was a copy.
      if (tables.has("org_copy_done")) await client.query("DELETE FROM org_copy_done WHERE target_org_id = $1", [orgId]);
      if (tables.has("org_copy_jobs")) await client.query("DELETE FROM org_copy_jobs WHERE target_org_id = $1", [orgId]);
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
