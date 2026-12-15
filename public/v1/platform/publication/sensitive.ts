import type { JsonSchema, PublicationContext } from "./contracts.js";

/**
 * Sensitive fields (docs/architecture/api-access.md, "Sensitive fields").
 *
 * A property whose schema carries `"x-fm-sensitive": true` (or a reason string, `"x-fm-sensitive": "bank account"`)
 * is removed from what an outside connection reads: data reads, listed items and action outputs. People, the in-app
 * assistant and automations see it as before. What was removed is named in `withheld`, so an agent can tell its person
 * the value exists and where to see it.
 *
 * Parts of a value its schema leaves open (`additionalProperties: true`, `{}`, custom fields, metadata blobs) cannot be
 * marked ahead of time, so there a key whose name is plainly a secret or an account number is withheld too
 * (`OPEN_KEY_RULE`). Declared properties are governed only by their marks; `unmarkedSensitiveProperties` keeps those
 * honest in tests.
 */
export const SENSITIVE_KEYWORD = "x-fm-sensitive";

/** Whether a read in this context leaves sensitive fields out. Outside connections today; App Studio apps may opt in later. */
export function redactsSensitive(ctx: PublicationContext): boolean {
  return ctx.executionKind === "client" || !!ctx.client;
}

type Schema = Record<string, unknown>;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const normalize = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[\s-]+/g, "_").toLowerCase();

/** Key names withheld in the open parts of a value. Deliberately whole-name matches: no `token` or `tin` alone. */
const OPEN_KEY_RULE = /^(?:ssn|social_security(?:_number|_no)?|sin_number|tax_?id(?:_number)?|taxpayer_id(?:_number)?|ein|fein|itin|tax_identification_number|(?:bank_)?account_?(?:number|no|num)|bank_account|routing_?(?:number|no|num)|aba(?:_number)?|iban|swift(?:_code)?|bic|card_?(?:number|no|num)|credit_card(?:_number)?|cvv2?|cvc|card_security_code|password|passwd|passcode|pin_code|secret|client_secret|[a-z0-9_]*_secret|api_?key|[a-z0-9_]*_api_?key|access_token|refresh_token|id_token|auth_token|bearer_token|session_token|private_key|[a-z0-9_]*_password|drivers?_licen[cs]e(?:_number|_no)?|passport(?:_number|_no)?|national_id(?:_number)?|date_of_birth)$/;
export function sensitiveOpenKey(name: string): boolean { return OPEN_KEY_RULE.test(normalize(name)); }

/** A schema and every branch it combines with anyOf, oneOf or allOf. */
function branches(schema: unknown, out: Schema[] = [], depth = 0): Schema[] {
  if (!isObject(schema) || depth > 16) return out;
  out.push(schema);
  for (const key of ["anyOf", "oneOf", "allOf"]) if (Array.isArray(schema[key])) for (const branch of schema[key] as unknown[]) branches(branch, out, depth + 1);
  return out;
}
const marked = (schema: Schema) => schema[SENSITIVE_KEYWORD] !== undefined && schema[SENSITIVE_KEYWORD] !== false;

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
 * Remove sensitive fields from a JSON value (a copy is returned; the input is not changed). `withheld` lists the
 * paths removed, `a.b` for properties and `[]` for every element of an array, each once.
 */
export function redactSensitive(schema: JsonSchema | undefined, value: unknown): { value: unknown; withheld: string[] } {
  const withheld = new Set<string>();
  const root = branches(schema);
  if (root.some(marked)) return { value: null, withheld: ["(whole value)"] };
  const walk = (schemas: Schema[], item: unknown, path: string, depth: number): unknown => {
    if (depth > 64) return item;
    if (Array.isArray(item)) return item.map((child, index) => walk(itemSchemas(schemas, index), child, `${path}[]`, depth + 1));
    if (!isObject(item)) return item;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(item)) {
      const childPath = path ? `${path}.${key}` : key;
      const property = propertySchemas(schemas, key);
      if (property.schemas.some(marked) || (property.open && sensitiveOpenKey(key))) { withheld.add(childPath); continue; }
      out[key] = walk(property.schemas, child, childPath, depth + 1);
    }
    return out;
  };
  return { value: walk(root, value, "", 0), withheld: [...withheld] };
}

/** A JSON pointer as the path form `withheld` uses (`/items/0/name` → `items[].name`). */
export function pointerPath(pointer: string | undefined): string {
  if (!pointer) return "";
  return pointer.split("/").slice(1).map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce((path, part) => /^(?:0|[1-9]\d*)$/.test(part) ? `${path}[]` : path ? `${path}.${part}` : part, "");
}

/** Names the startup test refuses unless they are marked or allowed (`SENSITIVE_NAME_ALLOWED`). */
const NAME_CHECK = /(?:^|_)(?:ssn|tax_?id|ein|account_?number|routing_?number|password|secret|token|api_?key)(?:_|s?$)/;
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

/**
 * Mark properties of a schema built elsewhere (zod-generated, shared constants) as sensitive, by `withheld`-style
 * path. Returns a marked copy; the original is not changed, so an input schema sharing it stays unmarked.
 * Throws when a path does not exist, so a renamed field cannot silently lose its mark.
 */
export function markSensitive<T extends JsonSchema>(schema: T, marks: Record<string, string | true>): T {
  const copy = structuredClone(schema) as Schema;
  for (const [path, reason] of Object.entries(marks)) {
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
    if (!nodes.length) throw new Error(`markSensitive: ${path} is not in the schema.`);
    for (const node of nodes) node[SENSITIVE_KEYWORD] = reason;
  }
  return copy as T;
}
