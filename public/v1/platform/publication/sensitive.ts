import type { JsonSchema, PublicationContext } from "./contracts.js";
import { hasPermission } from "../auth.js";

/**
 * Field-level rules for published values (docs/architecture/api-access.md, "Sensitive fields").
 *
 * Reads follow the person's permissions (Jack, 2026-12-14). Two markers take single fields out on top of that:
 *
 * - `"x-fm-sensitive": true` (or a reason string, `"x-fm-sensitive": "bank account"`): credentials and payment account
 *   numbers. Removed from everything an outside connection reads (data reads, listed items, action outputs), whoever
 *   its person is, administrators included. People, the in-app assistant and automations see it.
 * - `"x-fm-requires-permission": "manage_payroll"`: removed unless the person holds that permission, in every context
 *   that has a person (signed in, the assistant, an app, a connection). Automations and system contexts are unchanged.
 *
 * What was removed is named in `withheld`, so an agent or a screen can say the value exists and why it is missing.
 *
 * Parts of a value its schema leaves open (`additionalProperties: true`, `{}`, custom fields, metadata blobs) cannot be
 * marked ahead of time, so there a key whose name is plainly a credential or an account number is withheld from
 * connections too (`OPEN_KEY_RULE`). Declared properties are governed only by their marks; `unmarkedSensitiveProperties`
 * keeps those honest in tests.
 */
export const SENSITIVE_KEYWORD = "x-fm-sensitive";
export const REQUIRES_PERMISSION_KEYWORD = "x-fm-requires-permission";

/** Whether a read in this context leaves sensitive fields out. Outside connections today; App Studio apps may opt in later. */
export function redactsSensitive(ctx: PublicationContext): boolean {
  return ctx.executionKind === "client" || !!ctx.client;
}

export type FieldRules = { client: boolean; holds?: (permission: string) => boolean };
/** The field rules a read in this context follows, or null when none can remove anything. */
export function fieldRules(ctx: PublicationContext): FieldRules | null {
  const client = redactsSensitive(ctx);
  const auth = !ctx.system && ctx.executionKind !== "work" ? ctx.auth : null;
  if (!client && !auth) return null;
  return { client, ...(auth ? { holds: (permission: string) => hasPermission(auth, permission) } : {}) };
}

type Schema = Record<string, unknown>;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const normalize = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[\s-]+/g, "_").toLowerCase();

/**
 * Key names withheld from connections in the open parts of a value: credentials and payment account numbers only.
 * Tax ids and other identifiers follow the person's permissions. Whole-name matches: no `token` or `account` alone.
 */
const OPEN_KEY_RULE = /^(?:(?:bank_)?account_?(?:number|no|num)|bank_account|routing_?(?:number|no|num)|aba(?:_number)?|iban|card_?(?:number|no|num)|credit_card(?:_number)?|cvv2?|cvc|card_security_code|password|passwd|passcode|pin_code|secret|client_secret|[a-z0-9_]*_secret|api_?key|[a-z0-9_]*_api_?key|access_token|refresh_token|id_token|auth_token|bearer_token|session_token|private_key|[a-z0-9_]*_password|oauth_?(?:token|secret|credentials?))$/;
export function sensitiveOpenKey(name: string): boolean { return OPEN_KEY_RULE.test(normalize(name)); }

/** A schema and every branch it combines with anyOf, oneOf or allOf. */
function branches(schema: unknown, out: Schema[] = [], depth = 0): Schema[] {
  if (!isObject(schema) || depth > 16) return out;
  out.push(schema);
  for (const key of ["anyOf", "oneOf", "allOf"]) if (Array.isArray(schema[key])) for (const branch of schema[key] as unknown[]) branches(branch, out, depth + 1);
  return out;
}
const marked = (schema: Schema) => schema[SENSITIVE_KEYWORD] !== undefined && schema[SENSITIVE_KEYWORD] !== false;
const required = (schema: Schema) => typeof schema[REQUIRES_PERMISSION_KEYWORD] === "string" ? String(schema[REQUIRES_PERMISSION_KEYWORD]) : null;
/** Whether a schema anywhere asks for a permission, so a person's read can skip the walk when it does not. */
const permissionMarked = new WeakMap<object, boolean>();
function hasPermissionMarks(schema: unknown): boolean {
  if (!isObject(schema)) return false;
  const known = permissionMarked.get(schema);
  if (known !== undefined) return known;
  const found = JSON.stringify(schema).includes(`"${REQUIRES_PERMISSION_KEYWORD}"`);
  permissionMarked.set(schema, found);
  return found;
}

/** The schemas that govern one key of an object. A key no schema names in `properties` is in an open part (a map, a blob). */
function propertySchemas(schemas: Schema[], key: string): { open: boolean; schemas: Schema[] } {
  const found: Schema[] = [];
  let declared = false;
  for (const schema of schemas) {
    const properties = isObject(schema.properties) ? schema.properties : undefined;
    if (properties && Object.hasOwn(properties, key)) { declared = true; found.push(...branches(properties[key])); continue; }
    let patterned = false;
    if (isObject(schema.patternProperties)) for (const [pattern, sub] of Object.entries(schema.patternProperties)) {
      try { if (new RegExp(pattern, "u").test(key)) { patterned = true; found.push(...branches(sub)); } } catch { /* an invalid pattern never matched validation either */ }
    }
    if (!patterned && isObject(schema.additionalProperties)) found.push(...branches(schema.additionalProperties));
  }
  return { open: !declared, schemas: found };
}

function itemSchemas(schemas: Schema[], index: number): Schema[] {
  const found: Schema[] = [];
  for (const schema of schemas) {
    if (Array.isArray(schema.prefixItems) && index < schema.prefixItems.length) found.push(...branches(schema.prefixItems[index]));
    else if (Array.isArray(schema.items)) { if (index < schema.items.length) found.push(...branches(schema.items[index])); else found.push(...branches(schema.additionalItems)); }
    else found.push(...branches(schema.items));
  }
  return found;
}

/**
 * Apply the field rules to a JSON value (a copy is returned; the input is not changed). `withheld` lists the paths
 * removed, `a.b` for properties and `[]` for every element of an array, each once.
 */
export function redactFields(schema: JsonSchema | undefined, value: unknown, rules: FieldRules): { value: unknown; withheld: string[] } {
  if (!rules.client && !(rules.holds && hasPermissionMarks(schema))) return { value, withheld: [] };
  const withheld = new Set<string>();
  const hides = (schemas: Schema[]) => schemas.some((schema) => (rules.client && marked(schema)) || (!!rules.holds && (() => { const permission = required(schema); return !!permission && !rules.holds!(permission); })()));
  const root = branches(schema);
  if (hides(root)) return { value: null, withheld: ["(whole value)"] };
  const walk = (schemas: Schema[], item: unknown, path: string, depth: number): unknown => {
    if (depth > 64) return item;
    if (Array.isArray(item)) return item.map((child, index) => walk(itemSchemas(schemas, index), child, `${path}[]`, depth + 1));
    if (!isObject(item)) return item;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(item)) {
      const childPath = path ? `${path}.${key}` : key;
      const property = propertySchemas(schemas, key);
      if (hides(property.schemas) || (rules.client && property.open && sensitiveOpenKey(key))) { withheld.add(childPath); continue; }
      out[key] = walk(property.schemas, child, childPath, depth + 1);
    }
    return out;
  };
  return { value: walk(root, value, "", 0), withheld: [...withheld] };
}
/** What an outside connection would receive (credentials and account numbers removed), for tests and tools. */
export function redactSensitive(schema: JsonSchema | undefined, value: unknown) { return redactFields(schema, value, { client: true }); }

/** A JSON pointer as the path form `withheld` uses (`/items/0/name` → `items[].name`). */
export function pointerPath(pointer: string | undefined): string {
  if (!pointer) return "";
  return pointer.split("/").slice(1).map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce((path, part) => /^(?:0|[1-9]\d*)$/.test(part) ? `${path}[]` : path ? `${path}.${part}` : part, "");
}

/** Names the audit test refuses unless they are marked or allowed (`SENSITIVE_NAME_ALLOWED`): credentials and account numbers. */
const NAME_CHECK = /(?:^|_)(?:account_?number|routing_?number|card_?number|iban|password|secret|token|api_?key)(?:_|s?$)/;
/**
 * Declared property paths that look sensitive by name and are not marked, keyed `provider.export:path` or `action@version:path`
 * (the path as `withheld` writes it). Each entry says why the name is not a secret.
 */
export const SENSITIVE_NAME_ALLOWED: Readonly<Record<string, string>> = Object.freeze({
  // Filled from the audit in docs/architecture/api-access.md; add a line with the reason when a false positive appears.
});

/** Every declared property in a schema whose name looks sensitive and carries no mark (for the audit test). */
export function unmarkedSensitiveProperties(schema: JsonSchema | undefined): string[] {
  const found = new Set<string>();
  const visit = (node: unknown, path: string, depth: number) => {
    if (depth > 24) return;
    for (const branch of branches(node)) {
      if (isObject(branch.properties)) for (const [key, sub] of Object.entries(branch.properties)) {
        const childPath = path ? `${path}.${key}` : key;
        if (!branches(sub).some(marked) && NAME_CHECK.test(normalize(key))) found.add(childPath);
        if (!branches(sub).some(marked)) visit(sub, childPath, depth + 1);
      }
      if (isObject(branch.patternProperties)) for (const sub of Object.values(branch.patternProperties)) visit(sub, `${path}.*`, depth + 1);
      if (isObject(branch.additionalProperties)) visit(branch.additionalProperties, `${path}.*`, depth + 1);
      if (Array.isArray(branch.items)) branch.items.forEach((sub) => visit(sub, `${path}[]`, depth + 1));
      else if (isObject(branch.items)) visit(branch.items, `${path}[]`, depth + 1);
      if (Array.isArray(branch.prefixItems)) branch.prefixItems.forEach((sub) => visit(sub, `${path}[]`, depth + 1));
    }
  };
  visit(schema, "", 0);
  return [...found];
}

function markFields<T extends JsonSchema>(schema: T, marks: Record<string, unknown>, keyword: string): T {
  const copy = structuredClone(schema) as Schema;
  for (const [path, mark] of Object.entries(marks)) {
    const parts = path.match(/[^.[\]]+|\[\]/g) || [];
    let nodes: Schema[] = [copy];
    for (const part of parts) {
      const next: Schema[] = [];
      for (const node of nodes) for (const branch of branches(node)) {
        if (part === "[]") { if (isObject(branch.items)) next.push(branch.items); }
        else if (part === "*") { if (isObject(branch.additionalProperties)) next.push(branch.additionalProperties); }
        else if (isObject(branch.properties) && isObject(branch.properties[part])) next.push(branch.properties[part] as Schema);
      }
      nodes = next;
    }
    if (!nodes.length) throw new Error(`${keyword}: ${path} is not in the schema.`);
    for (const node of nodes) node[keyword] = mark;
  }
  return copy as T;
}

/**
 * Mark properties of a schema built elsewhere (zod-generated, shared constants) as sensitive, by `withheld`-style
 * path. Returns a marked copy; the original is not changed, so an input schema sharing it stays unmarked.
 * Throws when a path does not exist, so a renamed field cannot silently lose its mark.
 */
export function markSensitive<T extends JsonSchema>(schema: T, marks: Record<string, string | true>): T {
  return markFields(schema, marks, SENSITIVE_KEYWORD);
}

/** The same for fields only people holding `permission` read (`"x-fm-requires-permission"`), such as pay rates. */
export function requirePermissionFor<T extends JsonSchema>(schema: T, paths: string[], permission: string): T {
  return markFields(schema, Object.fromEntries(paths.map((path) => [path, permission])), REQUIRES_PERMISSION_KEYWORD);
}
