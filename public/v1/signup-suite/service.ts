import { libraryEntries, libraryEntry, refreshLibrary } from "../config-library/library.js";
import { saveEntry } from "../config-library/writes.js";
import type { Author } from "../config-library/contracts.js";
import { SIGNUP_SUITE_PRESET_KIND, signupSuitePresetSchema, SUITE_LAYERS, type SignupSuitePresetData, type SuiteLayer } from "../config-library/kinds/signup_suite_preset.js";
import { withChangeSource } from "../history/source.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import { mutateGlobal, readGlobal, saveGlobal } from "../platform/storage.js";
import { closeSignup, flagState, readJourney, setSignupVariables, startSignup } from "../signup-journey/service.js";
import { journeyVariables } from "../signup-journey/variables.js";
import { createTestInstance, deleteTestOrg, ensureSeedData } from "../signup-sandbox/service.js";
import { sandboxStore, type JsonObject } from "../signup-sandbox/storage.js";

/**
 * The Signup Suite (docs/architecture/signup-journey.md, "Signup Suite"): a development tool, forked from the signup
 * sandbox and leaving it as it is, that launches a test organization at any layer of the signup funnel and shows what
 * happened at each layer. It decides nothing about signup itself: the signup workflow's pages, the flags they set and
 * the setups are code; the Suite only feeds a layer its input and reads the journey back.
 *
 *   launch at `signup`: the organization is made from the preset's sandbox configuration, signup starts with the
 *     incoming dataset, and the person walks the configuration's signup stages (the sandbox's run bar drives them);
 *   launch at `org`: as above, then the signup's variables and flags are laid on and signup is closed, so the person
 *     lands in the app as it is right after signup;
 *   launch at `configured`: as `org`, then setups are finished with their selections, synthetic data is made and setup
 *     actions run, so the person lands in a set-up app.
 */
export const LAUNCH_LAYERS = ["signup", "org", "configured"] as const;
export type LaunchLayer = (typeof LAUNCH_LAYERS)[number];
const LAYER_NEEDS: Record<LaunchLayer, SuiteLayer> = { signup: "incoming", org: "signup", configured: "configured" };

const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown, max = 200) => String(value ?? "").trim().slice(0, max);
const nowIso = () => new Date().toISOString();

// ---- Presets ---------------------------------------------------------------------------------------------------------

export async function listPresets() {
  await refreshLibrary().catch(() => undefined);
  return libraryEntries<SignupSuitePresetData>(SIGNUP_SUITE_PRESET_KIND).map((entry) => ({ id: entry.id, revision: entry.revision, updated_at: entry.updated_at, updated_by: entry.updated_by, data: entry.data }));
}

type Resolved = Required<Pick<SignupSuitePresetData, "workflow_id" | "incoming">> & { layer: SuiteLayer; signup: NonNullable<SignupSuitePresetData["signup"]>; setup: NonNullable<SignupSuitePresetData["setup"]>; chain: string[] };

function emptyResolved(): Resolved {
  return { layer: "incoming", workflow_id: "swf_mvp_platform", incoming: { sources: [], variables: {} }, signup: { variables: {}, app_flags: {}, settings: {} }, setup: { setups: [], steps: [] }, chain: [] };
}

/** Lays one preset's data over what came before it (its `based_on` chain, or the launch's own overrides). */
function layer(onto: Resolved, data: Partial<SignupSuitePresetData>, label: string): Resolved {
  const sources = [...onto.incoming.sources];
  for (const source of data.incoming?.sources || []) if (!sources.some((entry) => entry.id === source.id)) sources.push(source);
  const setups = [...onto.setup.setups];
  for (const setup of data.setup?.setups || []) {
    const at = setups.findIndex((entry) => entry.experience_id === setup.experience_id);
    if (at >= 0) setups[at] = setup; else setups.push(setup);
  }
  const rank = (value: SuiteLayer) => SUITE_LAYERS.indexOf(value);
  return {
    layer: data.layer && rank(data.layer) > rank(onto.layer) ? data.layer : onto.layer,
    workflow_id: data.workflow_id || onto.workflow_id,
    incoming: { sources, variables: { ...onto.incoming.variables, ...(data.incoming?.variables || {}) } },
    signup: {
      variables: { ...onto.signup.variables, ...(data.signup?.variables || {}) },
      app_flags: { ...onto.signup.app_flags, ...(data.signup?.app_flags || {}) },
      settings: { ...onto.signup.settings, ...(data.signup?.settings || {}) },
      ...((data.signup?.app_offers ?? onto.signup.app_offers) ? { app_offers: data.signup?.app_offers ?? onto.signup.app_offers } : {})
    },
    setup: {
      setups,
      ...((data.setup?.synthetic ?? onto.setup.synthetic) ? { synthetic: data.setup?.synthetic ?? onto.setup.synthetic } : {}),
      steps: [...onto.setup.steps, ...(data.setup?.steps || [])]
    },
    chain: label ? [...onto.chain, label] : onto.chain
  };
}

/** A preset with everything it is based on, oldest first. */
export async function resolvePreset(id: string): Promise<Resolved> {
  await refreshLibrary().catch(() => undefined);
  const chain: Array<{ id: string; data: SignupSuitePresetData }> = [];
  let next: string | undefined = id;
  while (next) {
    if (chain.some((entry) => entry.id === next) || chain.length >= 10) throw badRequest("suite_preset_chain", `Preset ${id} is based on presets in a circle or more than 10 deep.`);
    const entry: { data: SignupSuitePresetData } | null = libraryEntry<SignupSuitePresetData>(SIGNUP_SUITE_PRESET_KIND, next);
    if (!entry) throw notFound("suite_preset_not_found", `There is no Signup Suite preset ${next}.`);
    chain.unshift({ id: next, data: entry.data });
    next = entry.data.based_on;
  }
  return chain.reduce((resolved, entry) => layer(resolved, entry.data, entry.id), emptyResolved());
}

/** The top-level keys of an organization's global data that `settings` (dot paths) change, each with the rest kept. */
function settingsPatch(data: JsonObject, settings: Record<string, unknown>) {
  const patch: JsonObject = {};
  for (const [path, value] of Object.entries(settings)) {
    const [top, ...rest] = path.split(".");
    if (!rest.length) { patch[top!] = value as JsonObject; continue; }
    const root: JsonObject = patch[top!] && typeof patch[top!] === "object" ? patch[top!] as JsonObject : structuredClone(object(data[top!]));
    let node = root;
    for (const segment of rest.slice(0, -1)) node = (node[segment] = structuredClone(object(node[segment])));
    node[rest[rest.length - 1]!] = value as JsonObject;
    patch[top!] = root;
  }
  return patch;
}

// ---- Launch ----------------------------------------------------------------------------------------------------------

export type LaunchInput = { layer?: unknown; preset_id?: unknown; workflow_id?: unknown; incoming?: unknown; signup?: unknown; setup?: unknown; label?: unknown };

/** What a launch will use: the preset (if any) with the launch's own data laid over it, checked like a preset. */
export async function planLaunch(input: LaunchInput) {
  const launchLayer = text(input.layer) as LaunchLayer;
  if (!LAUNCH_LAYERS.includes(launchLayer)) throw badRequest("suite_launch_layer", `Launch at one of: ${LAUNCH_LAYERS.join(", ")}.`);
  let resolved = text(input.preset_id) ? await resolvePreset(text(input.preset_id, 80)) : emptyResolved();
  const overrides = signupSuitePresetSchema.partial().safeParse({
    ...(input.workflow_id ? { workflow_id: input.workflow_id } : {}),
    ...(input.incoming ? { incoming: input.incoming } : {}),
    ...(input.signup ? { signup: input.signup } : {}),
    ...(input.setup ? { setup: input.setup } : {})
  });
  if (!overrides.success) throw badRequest("suite_launch_input", overrides.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join(" "));
  resolved = layer(resolved, overrides.data, "");
  return { layer: launchLayer, needs: LAYER_NEEDS[launchLayer], plan: resolved };
}

async function runSetupLayer(ctx: PlatformAuthContext, setup: Resolved["setup"]) {
  const report: JsonObject[] = [];
  if (setup.synthetic && Object.values(setup.synthetic.categories || {}).some(Boolean)) {
    try {
      const tools = await import("../development/synthetic-data.js");
      report.push({ synthetic: await tools.generateSyntheticData(ctx, setup.synthetic) as unknown as JsonObject });
    } catch (error) { report.push({ synthetic: { error: (error as Error).message } }); }
  }
  if (setup.steps.length) {
    const { initializePublication } = await import("../platform/publication/bootstrap.js");
    const { invokeAction } = await import("../platform/publication/actions.js");
    const { userPublicationContext } = await import("../platform/publication/context.js");
    initializePublication();
    for (const [index, step] of setup.steps.entries()) {
      try {
        await invokeAction(userPublicationContext(ctx, { mode: "command" }), { action: step.action, target: { scope: "organization", organizationId: ctx.orgId } }, step.input, { idempotencyKey: `signup-suite:${ctx.orgId}:${index}:${step.action}` });
        report.push({ step: step.action, ok: true });
      } catch (error) {
        report.push({ step: step.action, error: (error as Error).message });
        if (step.on_error === "stop") throw badRequest("suite_setup_step", `Setup action ${step.action} did not finish: ${(error as Error).message}`);
      }
    }
  }
  if (setup.setups.length) {
    const { completeGuided, ensureGuidedDefinitions } = await import("../guided-experiences/service.js");
    ensureGuidedDefinitions();
    for (const entry of setup.setups) {
      try {
        await completeGuided(ctx, entry.experience_id, { selections: entry.selections, ...(entry.tab ? { tab: entry.tab } : {}), idempotency_key: `signup-suite:${ctx.orgId}:${entry.experience_id}` });
        report.push({ setup: entry.experience_id, ok: true });
      } catch (error) { report.push({ setup: entry.experience_id, error: (error as Error).message }); }
    }
  }
  return report;
}

/**
 * Makes a test organization and brings it to the asked layer. Returns the sandbox test org record, the owner's auth
 * context (the API signs the browser in as them) and where to go.
 */
export async function launch(input: LaunchInput) {
  const { layer: launchLayer, plan } = await planLaunch(input);
  await ensureSeedData();
  const presetId = text(input.preset_id, 80);
  return withChangeSource({ kind: "system", tool: `signup_suite${presetId ? `:${presetId}` : ""}` }, async () => {
    const created = await createTestInstance(plan.workflow_id, { label: text(input.label, 120) });
    const orgId = String(created.testOrg.org_id);
    const suite = { layer: launchLayer, preset_id: presetId || null, chain: plan.chain, workflow_id: plan.workflow_id, launched_at: nowIso() };
    await startSignup(orgId, { origin: "signup_suite", incoming: plan.incoming, source: { preset_id: presetId || null, launch_layer: launchLayer } });
    let redirect = created.redirect;
    let setupReport: JsonObject[] = [];
    if (launchLayer !== "signup") {
      if (Object.keys(plan.signup.variables).length) await setSignupVariables(orgId, plan.signup.variables);
      if (Object.keys(plan.signup.app_flags).length) {
        await import("../platform/capability_defs.js");
        const { saveCapabilityValues } = await import("../platform/capabilities.js");
        await saveCapabilityValues(orgId, plan.signup.app_flags);
      }
      if (plan.signup.app_offers) await saveGlobal(orgId, { data: { app_offers: plan.signup.app_offers } });
      if (Object.keys(plan.signup.settings).length) await mutateGlobal(orgId, (current) => ({ data: settingsPatch(object(object(current).data), plan.signup.settings) }));
      // Signup is done: the wizard and the run bar have nothing left to show.
      const at = nowIso();
      await saveGlobal(orgId, { data: { onboarding_completed: true, onboarding_completed_at: at } });
      const workflow = await sandboxStore.readWorkflow(plan.workflow_id);
      const stageIds = (Array.isArray(workflow?.stages) ? workflow.stages : []).map((stage) => String(object(stage).id));
      await closeSignup(orgId, { reason: "suite_preset", source: { preset_id: presetId || null } });
      if (launchLayer === "configured") setupReport = await runSetupLayer(created.authContext as unknown as PlatformAuthContext, plan.setup);
      await sandboxStore.saveTestOrg({ ...created.testOrg, completed_stage_ids: stageIds });
      redirect = "/portal/";
    }
    const testOrg = await sandboxStore.saveTestOrg({ ...(await sandboxStore.readTestOrg(String(created.testOrg.id)) || created.testOrg), suite: { ...suite, setup_report: setupReport } });
    return { testOrg, authContext: created.authContext, redirect, setup_report: setupReport };
  });
}

// ---- Instances -------------------------------------------------------------------------------------------------------

export async function listInstances() {
  const records = (await sandboxStore.listTestOrgs()).filter((record) => record.suite);
  const rows = await Promise.all(records.map(async (record) => {
    const view = await readJourney(String(record.org_id)).catch(() => null);
    const journey = view?.journey;
    return {
      id: record.id, org_id: record.org_id, org_name: record.org_name, created_at: record.created_at, workflow_id: record.workflow_id, suite: record.suite,
      signup_started_at: journey?.signup_started_at || "", signup_closed_at: journey?.signup_closed_at || "",
      sources: object(journey?.incoming).sources || [], counts: {
        variables: view?.events.filter((event) => event.type === "variable.set").length || 0,
        flags: view?.events.filter((event) => event.type === "flag.changed").length || 0,
        setups: view?.setups.filter((setup) => setup.status !== "started").length || 0
      }
    };
  }));
  return rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

async function suiteRecord(instanceId: string) {
  const record = await sandboxStore.readTestOrg(instanceId);
  if (!record || !record.suite) throw notFound("suite_instance_not_found", "That Signup Suite organization was not found.");
  return record;
}

/** One launched organization: what it was launched with, its journey layer by layer, and its flags now. */
export async function readInstance(instanceId: string) {
  const record = await suiteRecord(instanceId);
  const orgId = String(record.org_id);
  const [journey, now, global] = await Promise.all([readJourney(orgId), flagState(orgId).catch(() => null), readGlobal(orgId).catch(() => null)]);
  const { password: _password, ...safe } = record;
  return { instance: safe, ...journey, current: { flags: now, onboarding_completed: object(global?.data).onboarding_completed === true }, declared: journeyVariables() };
}

export async function deleteInstance(instanceId: string) {
  await suiteRecord(instanceId);
  return deleteTestOrg(instanceId);
}

/**
 * Saves what a launched organization went through as a preset at a layer: its incoming dataset; for `signup`, also
 * the signup variables and the flags signup changed (the closed state against the state signup started with); for
 * `configured`, also the setups it finished with their selections.
 */
export async function snapshotPreset(instanceId: string, input: JsonObject, author: Author) {
  const record = await suiteRecord(instanceId);
  const presetLayer = text(input.layer) as SuiteLayer;
  if (!SUITE_LAYERS.includes(presetLayer)) throw badRequest("suite_snapshot_layer", `Save at one of: ${SUITE_LAYERS.join(", ")}.`);
  const id = text(input.id, 80);
  if (!/^[a-z0-9][a-z0-9_-]{2,79}$/.test(id)) throw badRequest("suite_snapshot_id", "Preset ids are 3 to 80 lower case letters, digits, _ or -.");
  await refreshLibrary().catch(() => undefined);
  if (libraryEntry(SIGNUP_SUITE_PRESET_KIND, id)) throw conflict("suite_preset_exists", `There is already a preset ${id}.`);
  const view = await readJourney(String(record.org_id));
  const journey = view.journey;
  if (!journey) throw badRequest("suite_snapshot_empty", "Nothing was recorded for this organization yet.");
  const incoming = object(journey.incoming);
  const data: JsonObject = {
    title: text(input.title) || `${record.org_name} (${presetLayer})`,
    description: text(input.description, 4000) || `Saved from ${record.org_name} on ${nowIso().slice(0, 10)}.`,
    layer: presetLayer,
    workflow_id: String(record.workflow_id || "swf_mvp_platform"),
    incoming: { sources: Array.isArray(incoming.sources) ? incoming.sources : [], variables: object(incoming.variables) }
  };
  if (presetLayer !== "incoming") {
    if (!journey.signup_closed_at) throw badRequest("suite_snapshot_open", "Signup has not closed for this organization yet, so there is no signup result to save.");
    const start = object(object(journey.start_state).stored);
    const closed = object(object(journey.close_state).stored);
    const changed = Object.fromEntries(Object.entries(closed).filter(([key, value]) => JSON.stringify(start[key]) !== JSON.stringify(value) && (typeof value === "boolean" || typeof value === "number" || typeof value === "string")));
    data.signup = { variables: object(object(journey.close_state).variables), app_flags: changed };
  }
  if (presetLayer === "configured") {
    data.setup = { setups: view.setups.filter((setup) => setup.status === "completed" && !setup.subject_id).map((setup) => ({ experience_id: setup.experience_id, selections: setup.data })) };
  }
  const saved = await saveEntry({ kind: SIGNUP_SUITE_PRESET_KIND, id, data, note: `Signup Suite: saved from ${record.org_name} at ${presetLayer}`.slice(0, 2000) }, author, "create");
  return { id, revision: saved.entry.revision, data: saved.entry.data };
}
