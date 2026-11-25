/**
 * Journey variables (docs/architecture/signup-journey.md): the data handed from one layer of the signup funnel to the
 * next. They are loosely typed on purpose. A variable is a key and any JSON value; code declares the keys it reads so
 * the Signup Suite can list them, and every read assumes the value may be missing or of another type than expected.
 *
 * Layers: `incoming` is what we know before signup (the ad, the landing page, the path through the website), set by
 * hand in the Suite until the website sends it; `signup` is what the signup workflow learned (answers, choices).
 *
 * To use a new variable: look for it in JOURNEY_VARIABLES, declare it there if it is missing, then read it with the
 * helpers below. Never compare a raw value (`vars.ad_variant === 3`): it may be absent, a string or a number.
 */
export const JOURNEY_VARIABLE_LAYERS = ["incoming", "signup"] as const;
export type JourneyVariableLayer = (typeof JOURNEY_VARIABLE_LAYERS)[number];
/** What a value usually looks like. A hint for people and the Suite's editor, never enforced. */
export type JourneyVariableHint = "text" | "number" | "boolean" | "list" | "object" | "any";
export type JourneyVariable = { key: string; layer: JourneyVariableLayer; description: string; hint?: JourneyVariableHint; example?: unknown; declared_by: string };
export type JourneyVariables = Record<string, unknown>;

export const VARIABLE_KEY = /^[a-z0-9][a-z0-9_.-]{0,119}$/;
const MAX_VALUE_JSON = 4000;

const declarations = new Map<string, JourneyVariable>();

/** Declares variables some code reads. Declaring a key twice keeps the first unless the layer differs (an error). */
export function declareJourneyVariables(declaredBy: string, list: Array<Omit<JourneyVariable, "declared_by">>) {
  for (const entry of list) {
    if (!VARIABLE_KEY.test(entry.key)) throw new Error(`Journey variable key ${entry.key} must match ${VARIABLE_KEY}.`);
    const existing = declarations.get(entry.key);
    if (existing && existing.layer !== entry.layer) throw new Error(`Journey variable ${entry.key} is declared as ${existing.layer} by ${existing.declared_by}; ${declaredBy} declares it as ${entry.layer}.`);
    if (!existing) declarations.set(entry.key, { ...entry, declared_by: declaredBy });
  }
}

export function journeyVariables(layer?: JourneyVariableLayer): JourneyVariable[] {
  return [...declarations.values()].filter((entry) => !layer || entry.layer === layer).sort((a, b) => a.layer.localeCompare(b.layer) || a.key.localeCompare(b.key));
}
export function journeyVariable(key: string) { return declarations.get(key) || null; }

// ---- Reading: every helper tolerates a missing variable or an unexpected type --------------------------------------

export function variable(vars: unknown, key: string): unknown {
  if (!vars || typeof vars !== "object" || Array.isArray(vars)) return undefined;
  const value = (vars as JourneyVariables)[key];
  return value === null ? undefined : value;
}
export const hasVariable = (vars: unknown, key: string) => variable(vars, key) !== undefined;
export function variableText(vars: unknown, key: string): string | undefined {
  const value = variable(vars, key);
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}
export function variableNumber(vars: unknown, key: string): number | undefined {
  const value = variable(vars, key);
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? number : undefined;
}
export function variableBoolean(vars: unknown, key: string): boolean | undefined {
  const value = variable(vars, key);
  if (typeof value === "boolean") return value;
  if (value === "true" || value === 1 || value === "1" || value === "yes") return true;
  if (value === "false" || value === 0 || value === "0" || value === "no") return false;
  return undefined;
}
/** Loose equality: `3` matches `"3"`, text is compared without case. False when the variable is missing. */
export function variableIs(vars: unknown, key: string, expected: unknown): boolean {
  const value = variable(vars, key);
  if (value === undefined) return false;
  if (Array.isArray(value)) return value.some((item) => variableIs({ v: item }, "v", expected));
  if (typeof expected === "number") return variableNumber(vars, key) === expected;
  if (typeof expected === "boolean") return variableBoolean(vars, key) === expected;
  if (typeof expected === "string") return variableText(vars, key)?.toLowerCase() === expected.trim().toLowerCase();
  return JSON.stringify(value) === JSON.stringify(expected);
}

// ---- Writing ------------------------------------------------------------------------------------------------------

/**
 * Cleans a set of variables someone sends: keys that are not variable keys are dropped (and listed), values are any
 * JSON up to 4,000 characters. `null` removes a variable. Undeclared keys are kept: declarations describe, they
 * never refuse (the website may send a variable before any code reads it).
 */
export function cleanVariables(input: unknown): { values: JourneyVariables; rejected: string[] } {
  const values: JourneyVariables = {};
  const rejected: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { values, rejected };
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!VARIABLE_KEY.test(key) || value === undefined) { rejected.push(key); continue; }
    let text: string;
    try { text = JSON.stringify(value); } catch { rejected.push(key); continue; }
    if (text === undefined || text.length > MAX_VALUE_JSON) { rejected.push(key); continue; }
    values[key] = JSON.parse(text);
  }
  return { values, rejected };
}

/** Keys used in a set of variables that no code declares (shown in the Suite so they can be declared or cleaned up). */
export function undeclaredKeys(vars: JourneyVariables) {
  return Object.keys(vars).filter((key) => !declarations.has(key)).sort();
}
