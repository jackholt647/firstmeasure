import { currentChangeSource } from "../history/source.js";
import { FLAG_OVERRIDES_KEY } from "../platform/flag-rollouts.js";
import { declarePlatformJourneyVariables } from "./declarations.js";
import { listJourneyEvents, readJourneyRow, writeJourney, type JourneyEvent, type JourneyRow } from "./store.js";
import { cleanVariables, undeclaredKeys, type JourneyVariables } from "./variables.js";

/**
 * The signup journey (docs/architecture/signup-journey.md). The platform records what happened at each layer of the
 * signup funnel and never decides it: signup and setup code does whatever it does, and this keeps
 *   - the organization's starting flags (when it was made),
 *   - the incoming dataset and the flags when signup started (`startSignup`),
 *   - every signup variable set (`setSignupVariables`) and every app flag change (storage.ts calls
 *     `recordFlagWrite` on every write of the organization's flags, whoever wrote them),
 *   - the signup variables and the full flag state when signup closed (`closeSignup`), the configuration layer's input,
 *   - and, read from guided experiences, how each setup went.
 * Recording never stops the work it records: storage hooks swallow their own failures.
 */
declarePlatformJourneyVariables();

type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown, max = 200) => String(value ?? "").trim().slice(0, max);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export type JourneySource = JsonObject;
function sourceOf(extra: JsonObject = {}): JourneySource {
  return { ...currentChangeSource(), ...extra };
}

/** `{group: {flag: value}}` as `group.flag` keys, exactly as stored (a record keeps retired and unknown flags too). */
function flatten(grouped: unknown) {
  const flat: JsonObject = {};
  for (const [group, flags] of Object.entries(object(grouped))) {
    if (flags && typeof flags === "object" && !Array.isArray(flags)) for (const [flag, value] of Object.entries(flags as JsonObject)) flat[`${group}.${flag}`] = value;
    else flat[group] = flags;
  }
  return flat;
}

/** Stored flags (`group.flag` keys) and the console's explicit overrides, read from an organization's global data. */
function storedFlags(globalData: unknown) {
  const data = object(globalData);
  return { flags: flatten(data.app_flags || data.feature_flags), overrides: object(data[FLAG_OVERRIDES_KEY]) };
}

/** The flag state a layer hands on: stored values, what the organization effectively gets, and the offered apps. */
export async function flagState(orgId: string) {
  const [{ readGlobal }, { effectiveAppFlags }] = await Promise.all([import("../platform/storage.js"), import("../platform/app_flags.js")]);
  const data = object((await readGlobal(orgId)).data);
  const { flags, overrides } = storedFlags(data);
  let effective: JsonObject = {};
  try { effective = flatten(await effectiveAppFlags(orgId)); } catch { /* an organization mid-creation may not resolve yet */ }
  return { stored: flags, overrides, effective, app_offers: Array.isArray(data.app_offers) ? data.app_offers : [] };
}

// ---- Hooks (platform/storage.ts) ------------------------------------------------------------------------------------

/** A new organization: its starting flags, before anything else touches them. */
export async function recordOrganizationCreated(orgId: string, globalData: unknown, metadata: unknown = {}) {
  const meta = object(metadata);
  const origin = meta.sandbox_test_org === true ? "sandbox" : text(meta.signup_origin, 60) || "registration";
  const { flags, overrides } = storedFlags(globalData);
  await writeJourney(orgId, (current) => current.origin ? null : { origin }, [
    { layer: "organization", type: "organization.created", key: "", value: { origin, flags, overrides, app_offers: Array.isArray(object(globalData).app_offers) ? object(globalData).app_offers : [] }, previous: null, source: sourceOf() }
  ]);
}

/** One write of the organization's global data that may have changed its flags: each changed flag is an event. */
export async function recordFlagWrite(orgId: string, beforeData: unknown, afterData: unknown) {
  const before = storedFlags(beforeData);
  const after = storedFlags(afterData);
  const events: Array<Omit<JourneyEvent, "id" | "at">> = [];
  const source = sourceOf();
  for (const key of new Set([...Object.keys(before.flags), ...Object.keys(after.flags)])) {
    if (!same(before.flags[key], after.flags[key])) events.push({ layer: "configuration", type: "flag.changed", key, value: after.flags[key] ?? null, previous: before.flags[key] ?? null, source });
  }
  for (const key of new Set([...Object.keys(before.overrides), ...Object.keys(after.overrides)])) {
    if (!same(before.overrides[key], after.overrides[key])) events.push({ layer: "configuration", type: "flag.changed", key, value: after.overrides[key] ?? null, previous: before.overrides[key] ?? null, source: { ...source, via: "console_override" } });
  }
  if (!events.length) return 0;
  await writeJourney(orgId, () => null, events);
  return events.length;
}

// ---- Signup ---------------------------------------------------------------------------------------------------------

export type IncomingDataset = { sources: Array<{ id: string; label?: string }>; variables: JourneyVariables };

/** Cleans an incoming dataset: named sources (ids and labels) and loosely typed variables. */
export function cleanIncoming(input: unknown): IncomingDataset & { rejected: string[] } {
  const raw = object(input);
  const sources = (Array.isArray(raw.sources) ? raw.sources : []).map((entry) => typeof entry === "string" ? { id: entry } : object(entry))
    .map((entry) => ({ id: text(entry.id, 120), ...(text(entry.label) ? { label: text(entry.label) } : {}) })).filter((entry) => entry.id).slice(0, 20);
  const { values, rejected } = cleanVariables(raw.variables);
  return { sources, variables: values, rejected };
}

/**
 * Signup starts with what we knew before it: the incoming dataset and the flags at that moment. Starting again (a
 * test relaunched) records a new start and replaces the incoming dataset; the earlier events stay.
 */
export async function startSignup(orgId: string, input: { origin?: string; incoming?: unknown; source?: JsonObject } = {}) {
  const incoming = cleanIncoming(input.incoming);
  const state = await flagState(orgId);
  const at = new Date().toISOString();
  const { rejected, ...dataset } = incoming;
  const row = await writeJourney(orgId, (current) => ({
    origin: text(input.origin, 60) || current.origin || "registration",
    incoming: dataset, signup: {}, start_state: state, close_state: {}, signup_started_at: at, signup_closed_at: ""
  }), [{ layer: "incoming", type: "signup.started", key: "", value: { incoming: dataset, flags: state }, previous: null, source: sourceOf(input.source) }]);
  return { journey: row, rejected };
}

/** The signup workflow learned something. Each changed variable is an event; `null` removes one. */
export async function setSignupVariables(orgId: string, input: unknown, options: { source?: JsonObject } = {}) {
  const { values, rejected } = cleanVariables(input);
  const source = sourceOf(options.source);
  const row = await writeJourney(orgId, (current) => {
    const signup = { ...current.signup };
    for (const [key, value] of Object.entries(values)) { if (value === null) delete signup[key]; else signup[key] = value; }
    return { signup };
  }, (current) => Object.entries(values).filter(([key, value]) => !same(current.signup[key], value === null ? undefined : value))
    .map(([key, value]) => ({ layer: "signup" as const, type: "variable.set" as const, key, value, previous: current.signup[key] ?? null, source: { ...source, ...(current.signup_closed_at ? { after_close: true } : {}) } })));
  return { journey: row, rejected };
}

/**
 * Signup is over: whatever the signup code did, the variables and the full flag state now are what the configuration
 * layer starts from. The first close is the one kept; closing again returns it unchanged (`already_closed`).
 */
export async function closeSignup(orgId: string, options: { reason?: string; source?: JsonObject } = {}) {
  const existing = await readJourneyRow(orgId);
  if (existing?.signup_closed_at) return { journey: existing, already_closed: true };
  const state = await flagState(orgId);
  const at = new Date().toISOString();
  const reason = text(options.reason, 120) || "closed";
  let already = false;
  const row = await writeJourney(orgId, (current) => {
    if (current.signup_closed_at) { already = true; return null; }
    return { close_state: { ...state, variables: current.signup, reason }, signup_closed_at: at, ...(current.origin ? {} : { origin: "registration" }) };
  }, (current) => current.signup_closed_at ? [] : [{ layer: "signup", type: "signup.closed", key: reason, value: { variables: current.signup, flags: state }, previous: null, source: sourceOf(options.source) }]);
  return { journey: row, already_closed: already };
}

// ---- Reading ---------------------------------------------------------------------------------------------------------

export type JourneyView = {
  organization_id: string; journey: JourneyRow | null; events: JourneyEvent[];
  setups: Array<{ experience_id: string; subject_id: string; variant_id: string; status: string; step_id: string; started_at: string; finished_at: string; finished_by: string; data: JsonObject }>;
  undeclared: { incoming: string[]; signup: string[] };
};

/** Everything recorded for an organization, layer by layer. */
export async function readJourney(orgId: string): Promise<JourneyView> {
  const [journey, events] = await Promise.all([readJourneyRow(orgId), listJourneyEvents(orgId)]);
  let setups: JourneyView["setups"] = [];
  try {
    const { listOrganizationProgress } = await import("../guided-experiences/store.js");
    setups = (await listOrganizationProgress(orgId)).map((row) => ({ experience_id: row.experience_id, subject_id: row.subject_id, variant_id: row.variant_id, status: row.status, step_id: row.step_id, started_at: row.started_at, finished_at: row.finished_at, finished_by: row.finished_by, data: row.data }));
  } catch { /* no guided store here */ }
  return {
    organization_id: orgId, journey, events, setups,
    undeclared: { incoming: undeclaredKeys(object(journey?.incoming.variables)), signup: undeclaredKeys(journey?.signup || {}) }
  };
}
