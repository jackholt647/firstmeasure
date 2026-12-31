// The shared dashboard widget pool, server side (docs/architecture/dashboards.md, "The pool and scope").
//
// public/libraries/platform-dashboard/pool.json declares every dashboard kind once: its files, its picker group and
// its scope (takes / needs / own). The browser's FirstMateDashboard.pool reads the same file, so the assistant and the
// picker never disagree on what a kind is or where it may go.
import { readFileSync } from "node:fs";
import path from "node:path";

export type Scope = string;
export type KindDeclaration = { id: string; family: string; group: string; title: string; about: string; takes: Scope[]; needs: Scope[]; own: Record<string, string>; hosts: string[];
  /** The published read with the figures it draws (`provider.export`), so the assistant can say them. */ read: string };
type PoolFile = {
  scopes: Record<string, { label: string; about: string }>;
  groups: Record<string, { label: string }>;
  families: Record<string, { files: string[] }>;
  kinds: Record<string, Omit<KindDeclaration, "id" | "read"> & { read?: string }>;
};

// Like the platform widget catalog, read from the public folder beside the server (the server runs from public/v1).
export const POOL_FILE = path.resolve(process.cwd(), "../libraries/platform-dashboard/pool.json");
const raw = JSON.parse(readFileSync(POOL_FILE, "utf8")) as PoolFile;

/** The scope vocabulary, in pool.json order. Extend it only by adding to it. */
export const SCOPES: readonly Scope[] = Object.freeze(Object.keys(raw.scopes));
export const ALWAYS: Scope = "organization";
export const GROUPS: readonly string[] = Object.freeze(Object.keys(raw.groups));

const text = (value: unknown) => String(value ?? "").trim();
const list = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

const KINDS = new Map<string, KindDeclaration>(Object.entries(raw.kinds).map(([id, entry]) => [id, {
  id, family: text(entry.family), group: text(entry.group), title: text(entry.title), about: text(entry.about),
  takes: list(entry.takes), needs: list(entry.needs), hosts: list(entry.hosts), read: text(entry.read), own: Object.fromEntries(Object.entries(record(entry.own)).map(([scope, at]) => [scope, text(at)]))
}]));

/** Checked when the server starts: a malformed declaration never reaches the picker or the assistant. */
export function validatePool(file: PoolFile = raw): string[] {
  const errors: string[] = [];
  const scopes = new Set(Object.keys(file.scopes || {}));
  if (!scopes.has(ALWAYS)) errors.push("pool.json: the scope vocabulary must include organization.");
  for (const [id, entry] of Object.entries(file.kinds || {})) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(id)) errors.push(`pool.json: kind id "${id}" is lower case letters, digits and _.`);
    if (!file.families?.[text(entry.family)]) errors.push(`pool.json: kind "${id}" names an unknown family "${entry.family}".`);
    if (!file.groups?.[text(entry.group)]) errors.push(`pool.json: kind "${id}" names an unknown group "${entry.group}".`);
    for (const s of [...list(entry.takes), ...list(entry.needs), ...Object.keys(record(entry.own))]) if (!scopes.has(s)) errors.push(`pool.json: kind "${id}" uses an unknown scope "${s}".`);
    if (entry.hosts !== undefined && (!Array.isArray(entry.hosts) || list(entry.hosts).some((h) => !/^[a-z][a-z0-9_]{0,39}$/.test(h)))) errors.push(`pool.json: kind "${id}" hosts is a list of host ids (lower case letters, digits and _).`);
    for (const s of list(entry.needs)) if (!list(entry.takes).includes(s) && !(s in record(entry.own))) errors.push(`pool.json: kind "${id}" needs "${s}" but neither takes it nor carries its own.`);
  }
  return errors;
}
const startErrors = validatePool();
if (startErrors.length) throw new Error(startErrors.join(" "));

export const poolKinds = (): KindDeclaration[] => [...KINDS.values()];
export const poolKind = (kind: unknown): KindDeclaration | null => KINDS.get(text(kind)) || null;
export const isPoolKind = (kind: unknown) => KINDS.has(text(kind));
export const familyOf = (kind: unknown) => KINDS.get(text(kind))?.family || "";

const present = (value: unknown) => value !== undefined && value !== null && !(typeof value === "string" && !value.trim()) && !(typeof value === "object" && !Array.isArray(value) && !Object.keys(record(value)).length);
const at = (widget: unknown, field: string) => field.split(".").reduce<unknown>((value, key) => (value == null ? value : record(value)[key]), widget);

/**
 * The scope a widget draws with, as the browser resolves it: the host's values for what the kind takes (organization
 * always), then the widget's own values; its options win. `missing`: what it needs and has not got.
 */
export function resolveScope(decl: Pick<KindDeclaration, "takes" | "needs" | "own"> | null, widget: unknown, host: Record<string, unknown>) {
  const scope: Record<string, unknown> = {}, from: Record<string, "host" | "own"> = {};
  if (present(host[ALWAYS])) { scope[ALWAYS] = host[ALWAYS]; from[ALWAYS] = "host"; }
  for (const s of decl?.takes || []) if (present(host[s])) { scope[s] = host[s]; from[s] = "host"; }
  for (const [s, field] of Object.entries(decl?.own || {})) { const value = at(widget, field); if (present(value)) { scope[s] = value; from[s] = "own"; } }
  return { scope, from, missing: (decl?.needs || []).filter((s) => !present(scope[s])) };
}

/** The picker's rule: a kind takes at least one scope the host provides (organization does not count) and needs
 *  nothing the host lacks; a kind that lists hosts is offered only on those, and there whether or not they give what
 *  it can take.
 *  Groups never decide it. */
export function offers(decl: Pick<KindDeclaration, "takes" | "needs"> & { hosts?: string[] } | null, provides: readonly Scope[], host = "") {
  const given = new Set(provides);
  if (decl?.hosts?.length && !decl.hosts.includes(host)) return false;
  return !!decl && (!!decl.hosts?.length || decl.takes.some((s) => s !== ALWAYS && given.has(s))) && decl.needs.every((s) => given.has(s));
}
export const offeredKinds = (provides: readonly Scope[], host = "") => poolKinds().filter((decl) => offers(decl, provides, host)).map((decl) => decl.id);

/** The pool as the assistant reads it. */
export function describePool() {
  return {
    scopes: Object.entries(raw.scopes).map(([id, entry]) => ({ id, about: entry.about })),
    kinds: poolKinds().map((decl) => ({ kind: decl.id, title: decl.title, group: decl.group, family: decl.family, takes: decl.takes, needs: decl.needs, own: decl.own, ...(decl.hosts.length ? { hosts: decl.hosts } : {}), about: decl.about }))
  };
}
