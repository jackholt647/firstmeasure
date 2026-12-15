import type { ActionDescription } from "../platform/publication/actions.js";
import type { Deprecation, JsonSchema, Lifecycle } from "../platform/publication/contracts.js";
import type { listDataProviders } from "../platform/publication/providers.js";

/**
 * The stable-API guarantee (docs/architecture/api-access.md, "Versions and deprecation"): every stable operation
 * version is recorded in `api-access/catalog.lock.json`, and `tests/api-versions.test.ts` compares the live catalog
 * with it. A difference that could break an existing caller fails; a compatible one needs the snapshot rewritten
 * (`UPDATE_API_VERSIONS=1`), which also appends to `api-access/changelog.json`.
 *
 * Schemas are compared as contracts: descriptions, titles and examples are documentation and are left out of the
 * snapshot, so rewording never churns it.
 */
export type LockedOperation = {
  kind: "data" | "action"; id: string; version: string; effect: string;
  input_schema?: JsonSchema; output_schema?: JsonSchema;
  schema?: JsonSchema; args_schema?: JsonSchema; list_item_schema?: JsonSchema; listable?: boolean;
  deprecated?: Deprecation;
};
export type CatalogLock = { about: string; operations: Record<string, LockedOperation> };
export type ChangeKind = "added" | "changed" | "deprecated" | "removed";
export type ChangelogEntry = { date: string; operation: string; kind: "data" | "action"; version: string; change: ChangeKind; detail: string };
export type Changelog = { about: string; entries: ChangelogEntry[] };

export const LOCK_ABOUT = "Every stable FirstMate API operation version and its contract. Written by running tests/api-versions.test.ts with UPDATE_API_VERSIONS=1; never edit by hand. See docs/architecture/api-access.md, Versions and deprecation.";
export const CHANGELOG_ABOUT = "Changes to stable FirstMate API operations, oldest first. Appended by the catalog snapshot update; the API documentation renders it.";

const DOC_KEYS = new Set(["description", "title", "examples", "$comment", "markdownDescription"]);

/** A schema without its documentation, keys sorted, so the snapshot only moves when the contract does. */
export function contractSchema(schema: unknown): JsonSchema | undefined {
  if (schema === undefined) return undefined;
  const clean = (value: unknown, parentKey = ""): unknown => {
    if (Array.isArray(value)) return value.map((item) => clean(item));
    if (!value || typeof value !== "object") return value;
    // Inside `properties` every key is a field name, never documentation.
    const keep = parentKey === "properties" || parentKey === "patternProperties" || parentKey === "definitions" || parentKey === "$defs";
    return Object.fromEntries(Object.keys(value).sort().filter((key) => keep || !DOC_KEYS.has(key)).map((key) => [key, clean((value as Record<string, unknown>)[key], keep ? "" : key)]));
  };
  return clean(schema) as JsonSchema;
}

export const lockKey = (kind: "data" | "action", id: string, version: string) => `${kind}:${id}@${version}`;

export function lockAction(action: ActionDescription): LockedOperation {
  return { kind: "action", id: action.id, version: action.version, effect: action.effect, input_schema: contractSchema(action.inputSchema), output_schema: contractSchema(action.outputSchema),
    ...(action.lifecycle.deprecated ? { deprecated: action.lifecycle.deprecated } : {}) };
}

type Provider = ReturnType<typeof listDataProviders>[number];
export function lockExport(provider: Provider, name: string): LockedOperation {
  const entry = provider.exports[name] as Provider["exports"][string] & { lifecycle?: Lifecycle; listItemSchema?: JsonSchema };
  return { kind: "data", id: `${provider.id}.${name}`, version: provider.version, effect: "read", schema: contractSchema(entry.schema), args_schema: contractSchema(entry.argsSchema),
    listable: !!entry.listable, ...(entry.lifecycle?.deprecated ? { deprecated: entry.lifecycle.deprecated } : {}) };
}

/** Every stable operation version in the registered catalog, keyed like the snapshot. */
export function stableOperations(actions: readonly ActionDescription[], providers: readonly Provider[]): Record<string, LockedOperation> {
  const out: Record<string, LockedOperation> = {};
  for (const action of actions) if (action.lifecycle.stability === "stable") out[lockKey("action", action.id, action.version)] = lockAction(action);
  for (const provider of providers) for (const [name, entry] of Object.entries(provider.exports)) {
    if ((entry as { lifecycle?: Lifecycle }).lifecycle?.stability === "stable") out[lockKey("data", `${provider.id}.${name}`, provider.version)] = lockExport(provider, name);
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

// --- Compatibility -------------------------------------------------------------------------------------------------

type Schema = Record<string, unknown>;
const asSchema = (value: unknown): Schema | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Schema : undefined;
const typesOf = (schema: Schema): string[] | null => schema.type === undefined ? null : (Array.isArray(schema.type) ? schema.type.map(String) : [String(schema.type)]);
const enumOf = (schema: Schema): unknown[] | null => Array.isArray(schema.enum) ? schema.enum : "const" in schema ? [schema.const] : null;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const hasType = (types: string[], type: string) => types.includes(type) || (type === "integer" && types.includes("number"));
const LOWER = ["minLength", "minItems", "minimum", "exclusiveMinimum", "minProperties"];
const UPPER = ["maxLength", "maxItems", "maximum", "exclusiveMaximum", "maxProperties"];

/**
 * What a caller sends: the new schema must accept everything the old one accepted. Breaking: a field removed, a type
 * no longer accepted, a newly required field, an enum value removed, extra fields newly refused, a tighter limit or a
 * changed pattern.
 */
function inputBreaks(before: Schema, after: Schema, at: string, out: string[]) {
  const oldTypes = typesOf(before), newTypes = typesOf(after);
  if (newTypes && (!oldTypes || oldTypes.some((type) => !hasType(newTypes, type)))) out.push(`${at}: no longer accepts type ${oldTypes ? oldTypes.filter((type) => !hasType(newTypes, type)).join("|") : "any"}`);
  const oldEnum = enumOf(before), newEnum = enumOf(after);
  if (newEnum && (!oldEnum || oldEnum.some((value) => !newEnum.some((known) => same(known, value))))) out.push(`${at}: enum narrowed`);
  for (const key of LOWER) if (typeof after[key] === "number" && (typeof before[key] !== "number" || (after[key] as number) > (before[key] as number))) out.push(`${at}: ${key} raised`);
  for (const key of UPPER) if (typeof after[key] === "number" && (typeof before[key] !== "number" || (after[key] as number) < (before[key] as number))) out.push(`${at}: ${key} lowered`);
  if (after.pattern !== undefined && !same(before.pattern, after.pattern)) out.push(`${at}: pattern changed`);
  composite(before, after, at, out);
  const oldProps = asSchema(before.properties) || {}, newProps = asSchema(after.properties) || {};
  for (const [name, schema] of Object.entries(oldProps)) {
    const next = asSchema(newProps[name]);
    if (!next) { out.push(`${at}.${name}: removed`); continue; }
    inputBreaks(asSchema(schema) || {}, next, `${at}.${name}`, out);
  }
  const oldRequired = new Set((before.required as string[] | undefined) || []);
  for (const name of (after.required as string[] | undefined) || []) if (!oldRequired.has(name)) out.push(`${at}.${name}: newly required`);
  if (after.additionalProperties === false && before.additionalProperties !== false) out.push(`${at}: extra fields newly refused`);
  const oldItems = asSchema(before.items), newItems = asSchema(after.items);
  if (newItems) inputBreaks(oldItems || {}, newItems, `${at}[]`, out);
}

/**
 * What a caller receives: everything the old schema promised must still hold. Breaking: a field removed, a field no
 * longer always present, a new type (null included), or a field newly hidden from connections as sensitive. New fields
 * and new enum values are compatible: callers must ignore fields they do not know and tolerate new enum values.
 */
function outputBreaks(before: Schema, after: Schema, at: string, out: string[]) {
  const oldTypes = typesOf(before), newTypes = typesOf(after);
  if (oldTypes && (!newTypes || newTypes.some((type) => !hasType(oldTypes, type)))) out.push(`${at}: may now be ${newTypes ? newTypes.filter((type) => !hasType(oldTypes, type)).join("|") : "any type"}`);
  if (after["x-fm-sensitive"] === true && before["x-fm-sensitive"] !== true) out.push(`${at}: newly sensitive (removed from what connections read)`);
  composite(before, after, at, out);
  const oldProps = asSchema(before.properties) || {}, newProps = asSchema(after.properties) || {};
  for (const [name, schema] of Object.entries(oldProps)) {
    const next = asSchema(newProps[name]);
    if (!next) { out.push(`${at}.${name}: removed`); continue; }
    outputBreaks(asSchema(schema) || {}, next, `${at}.${name}`, out);
  }
  const newRequired = new Set((after.required as string[] | undefined) || []);
  for (const name of (before.required as string[] | undefined) || []) if (!newRequired.has(name)) out.push(`${at}.${name}: no longer always present`);
  const oldItems = asSchema(before.items), newItems = asSchema(after.items);
  if (oldItems) outputBreaks(oldItems, newItems || {}, `${at}[]`, out);
}

/** anyOf/oneOf/allOf cannot be proven compatible by this checker: any change to them counts as breaking. */
function composite(before: Schema, after: Schema, at: string, out: string[]) {
  for (const key of ["anyOf", "oneOf", "allOf", "not", "$ref"]) if (!same(before[key], after[key])) out.push(`${at}: ${key} changed`);
}

export type Comparison = { breaking: string[]; changed: boolean };

/** Compare a locked stable version with what is registered now under the same id and version. */
export function compareLocked(before: LockedOperation, after: LockedOperation): Comparison {
  const breaking: string[] = [];
  if (before.effect !== after.effect) breaking.push(`effect changed from ${before.effect} to ${after.effect}`);
  if (before.kind === "action") {
    inputBreaks(asSchema(before.input_schema) || {}, asSchema(after.input_schema) || {}, "input", breaking);
    outputBreaks(asSchema(before.output_schema) || {}, asSchema(after.output_schema) || {}, "output", breaking);
  } else {
    inputBreaks(asSchema(before.args_schema) || {}, asSchema(after.args_schema) || {}, "args", breaking);
    outputBreaks(asSchema(before.schema) || {}, asSchema(after.schema) || {}, "value", breaking);
    if (before.listable && !after.listable) breaking.push("no longer listable");
  }
  if (before.deprecated && !same(before.deprecated, after.deprecated) && (!after.deprecated || after.deprecated.sunset < before.deprecated.sunset)) breaking.push("sunset moved earlier or deprecation withdrawn after it was announced");
  return { breaking, changed: !same(before, after) };
}

/** What a snapshot rewrite records in the changelog. */
export function changesBetween(lock: CatalogLock, now: Record<string, LockedOperation>, today: string): { entries: ChangelogEntry[]; problems: string[] } {
  const entries: ChangelogEntry[] = [], problems: string[] = [];
  const entry = (op: LockedOperation, change: ChangeKind, detail: string) => entries.push({ date: today, operation: op.id, kind: op.kind, version: op.version, change, detail });
  for (const [key, op] of Object.entries(now)) {
    const before = lock.operations[key];
    if (!before) { entry(op, "added", "Now stable."); continue; }
    const { breaking, changed } = compareLocked(before, op);
    if (breaking.length) { problems.push(`${key}: ${breaking.join("; ")}`); continue; }
    if (op.deprecated && !before.deprecated) entry(op, "deprecated", `Deprecated; stops working after ${op.deprecated.sunset}.${op.deprecated.replacement ? ` Replacement: ${op.deprecated.replacement}.` : ""}`);
    else if (changed) entry(op, "changed", "Compatible change to its schema.");
  }
  for (const [key, before] of Object.entries(lock.operations)) {
    if (now[key]) continue;
    if (before.deprecated && today > before.deprecated.sunset) entry(before, "removed", `Retired after its sunset (${before.deprecated.sunset}).`);
    else problems.push(`${key}: a stable version is gone (or no longer stable) before its sunset${before.deprecated ? ` (${before.deprecated.sunset})` : " (it was never deprecated)"}`);
  }
  return { entries, problems };
}
