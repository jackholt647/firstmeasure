import { randomBytes } from "node:crypto";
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
import { copyAlive, copyRecords, tryHoldCopyLock } from "./copies.js";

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

type Synthetic = NonNullable<Resolved["setup"]["synthetic"]>;
/**
 * Synthetic data laid over what came before: the company profile and each trade as given, the rest kept. Categories
 * are the later layer's when it turns any on; left all off, the earlier choice stays.
 */
function mergedSynthetic(onto: Synthetic | undefined, data: Partial<Synthetic> | undefined): Synthetic | undefined {
  if (!data) return onto;
  if (!onto) return { company: data.company || "roofing", categories: data.categories || {}, ...(data.profile ? { profile: data.profile } : {}), ...(data.trades ? { trades: data.trades } : {}) };
  const categories = Object.values(data.categories || {}).some(Boolean) ? data.categories! : onto.categories;
  const profile = data.profile || onto.profile;
  const trades = data.trades || onto.trades ? { ...(onto.trades || {}), ...(data.trades || {}) } : undefined;
  return { company: data.company || onto.company, categories, ...(profile ? { profile } : {}), ...(trades ? { trades } : {}) };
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
      ...(mergedSynthetic(onto.setup.synthetic, data.setup?.synthetic) ? { synthetic: mergedSynthetic(onto.setup.synthetic, data.setup?.synthetic)! } : {}),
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

/**
 * `organization`: the launched organization's own name (it must be unique: a name in use gets " 2", " 3"... and the
 * response says so) and, optionally, its logo (`{ filename, content_type, data_base64 }`) with the brand colors read
 * from it in the browser (`colors.primary` / `colors.secondary`, as the onboarding wizard's branding page reads them).
 * The logo lands where that page puts it (`portalUploadLogo`), so the theme follows it as after a real signup.
 * Left out, the sandbox's random name (or the label) is used.
 */
export type LaunchInput = { layer?: unknown; preset_id?: unknown; workflow_id?: unknown; incoming?: unknown; signup?: unknown; setup?: unknown; label?: unknown; organization?: unknown };

const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml", "image/gif"];
export const LOGO_MAX_BYTES = 4 * 1024 * 1024;
const HEX = /^#[0-9a-f]{6}$/i;

/** The organization part of a launch, checked. */
export function launchOrganization(input: unknown) {
  const raw = object(input);
  const name = text(raw.name, 120).replace(/\s+/g, " ");
  const logoRaw = object(raw.logo);
  let logo: { filename: string; content_type: string; bytes: Buffer } | null = null;
  if (Object.keys(logoRaw).length) {
    const contentType = text(logoRaw.content_type, 80).toLowerCase();
    if (!LOGO_TYPES.includes(contentType)) throw badRequest("suite_logo_type", `A logo is a PNG, JPEG, WebP, GIF or SVG image (not ${contentType || "an unknown type"}).`);
    const bytes = Buffer.from(String(logoRaw.data_base64 || ""), "base64");
    if (!bytes.length) throw badRequest("suite_logo_empty", "The logo file is empty.");
    if (bytes.length > LOGO_MAX_BYTES) throw badRequest("suite_logo_size", "A logo is at most 4 MB.");
    logo = { filename: text(logoRaw.filename, 120) || "logo", content_type: contentType, bytes };
  }
  const colorsRaw = object(raw.colors);
  const colors = { primary: HEX.test(text(colorsRaw.primary)) ? text(colorsRaw.primary) : "", secondary: HEX.test(text(colorsRaw.secondary)) ? text(colorsRaw.secondary) : "" };
  return { name, logo, colors };
}

/** `name`, or the first of `name 2`, `name 3`... no organization has yet (compared without case or extra spaces). */
export async function uniqueOrganizationName(name: string) {
  const { listOrganizations } = await import("../platform/storage.js");
  const key = (value: unknown) => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const taken = new Set((await listOrganizations()).map((organization) => key((organization as JsonObject).name)));
  if (!taken.has(key(name))) return { name, suffixed: false };
  for (let n = 2; n < 1000; n++) if (!taken.has(key(`${name} ${n}`))) return { name: `${name} ${n}`, suffixed: true };
  throw conflict("suite_org_name_taken", `Organizations named ${name} 2 to ${name} 999 all exist; choose another name.`);
}

/** The launch's logo and brand colors, written as the onboarding wizard's branding page writes them. */
async function applyBranding(orgId: string, organization: ReturnType<typeof launchOrganization>) {
  const result: JsonObject = {};
  if (organization.logo) {
    const { portalUploadLogo } = await import("../platform/api.js");
    const saved = await portalUploadLogo(orgId, { __file: { filename: organization.logo.filename, mimetype: organization.logo.content_type, bytes_base64: organization.logo.bytes.toString("base64") } } as JsonObject);
    result.logo = saved.logo;
  }
  if (organization.colors.primary || organization.colors.secondary) {
    await mutateGlobal(orgId, (current) => {
      const branding = object(object(object(current).data).branding);
      const colors = object(branding.colors);
      const primary = organization.colors.primary || String(colors.primary || colors.accent || "#d93025");
      return { data: { branding: { ...branding, colors: { ...colors, primary, accent: primary, secondary: organization.colors.secondary || String(colors.secondary || "#111111") } } } };
    });
    result.colors = organization.colors;
  }
  return result;
}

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
  return { layer: launchLayer, needs: LAYER_NEEDS[launchLayer], plan: resolved, ...(launchLayer === "configured" ? { preview: await demoPreview(resolved) } : {}) };
}

/** Seconds a demo history project takes in the worker, measured on dev (424 projects in about 57 minutes). */
const DEMO_SECONDS_PER_PROJECT = 8;
const previews = new Map<string, { at: number; projects: number }>();
/**
 * What a Fully set up launch's sample data will be, for the Suite's one-line summary: the company profile, the trades
 * on, and how many projects its demo history writes (the history's own plan over the report corpus) and about how long
 * that takes. Null when the launch makes no demo company (no profile) or the plan cannot be read here.
 */
async function demoPreview(plan: Resolved) {
  const synthetic = plan.setup.synthetic;
  const { companyProfile, DEFAULT_COMPANY_PROFILE, tradeSelection } = await import("./company-profiles.js");
  if (!synthetic || !Object.values(synthetic.categories || {}).some(Boolean)) return null;
  const profile = companyProfile(synthetic.profile || DEFAULT_COMPANY_PROFILE);
  if (!profile) return null;
  const trades = tradeSelection(synthetic.trades);
  const key = `${profile.id}:${JSON.stringify(trades)}`;
  let cached = previews.get(key);
  if (!cached || Date.now() - cached.at > 10 * 60_000) {
    try {
      const [{ planDemoHistory }, { demoReportAddresses }] = await Promise.all([import("../development/demo-history/plan.js"), import("../development/demo-reports/index.js")]);
      cached = { at: Date.now(), projects: planDemoHistory({ now: Date.now(), addresses: (await demoReportAddresses()) as unknown as Parameters<typeof planDemoHistory>[0]["addresses"], trades }).length };
      previews.set(key, cached);
    } catch { cached = { at: Date.now(), projects: 0 }; }
  }
  // Whether this launch copies a master demo company (master.ts): then it opens in about a minute.
  const copy = await import("./master.js").then((tools) => tools.masterAvailability(plan as unknown as JsonObject)).catch(() => null);
  return { profile: profile.id, profile_label: profile.label, trades, projects: cached.projects, minutes: cached.projects ? Math.max(1, Math.round((cached.projects * DEMO_SECONDS_PER_PROJECT) / 60)) : 0, ...(copy ? { copy } : {}) };
}

async function runSetupLayer(ctx: PlatformAuthContext, setup: Resolved["setup"]) {
  const report: JsonObject[] = [];
  if (setup.synthetic && Object.values(setup.synthetic.categories || {}).some(Boolean)) {
    try {
      const tools = await import("../development/synthetic-data.js");
      const { DEFAULT_COMPANY_PROFILE, companyProfile, tradeSelection } = await import("./company-profiles.js");
      const input = { ...setup.synthetic, profile: setup.synthetic.profile || DEFAULT_COMPANY_PROFILE, trades: tradeSelection(setup.synthetic.trades) };
      // A demo company launch: the owner is the profile's owner before anything is written as them, so everything the
      // history writes (and the worker reads back from storage) carries that name.
      const owner = companyProfile(input.profile)?.owner;
      if (owner) {
        try { ctx = await nameOwner(ctx, owner); report.push({ owner: { name: owner.name, title: owner.title } }); }
        catch (error) { report.push({ owner: { error: (error as Error).message } }); }
      }
      report.push({ synthetic: await tools.generateSyntheticData(ctx, input) as unknown as JsonObject });
      // The demo company's departments exist now: the owner runs the whole company, so they are in every one.
      if (owner) {
        try { report.push({ owner_departments: await placeOwnerInEveryDepartment(ctx) }); }
        catch (error) { report.push({ owner_departments: { error: (error as Error).message } }); }
      }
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
  // Last, so it reaches everyone the synthetic data made: a set-up organization plays no setup, tour or tutorial.
  try {
    const { listDocuments } = await import("../platform/storage.js");
    const userIds = (await listDocuments(ctx.orgId, "users")).map((user) => String(user.id));
    const { finishEveryGuide } = await import("../guided-experiences/service.js");
    report.push({ guides: await finishEveryGuide(ctx, userIds) as unknown as JsonObject });
  } catch (error) { report.push({ guides: { error: (error as Error).message } }); }
  return report;
}

/**
 * The demo company's owner: the sandbox's tester becomes the profile's owner (name, display name, title on their user;
 * the account's name, which the account menu shows). The login email stays the sandbox's own, which is unique. Returns
 * the context with the new name, for what is written in this request.
 */
async function nameOwner(ctx: PlatformAuthContext, owner: { name: string; title: string }) {
  const { patchIdentity, readDocument, upsertDocument } = await import("../platform/storage.js");
  const user = await readDocument(ctx.orgId, "users", ctx.userId);
  await upsertDocument(ctx.orgId, "users", { id: ctx.userId, data: { name: owner.name, display_name: owner.name, job_title: owner.title } }, { replace: false });
  const identityId = text(object(user.data).identity_id, 200) || ctx.identityId;
  if (identityId) await patchIdentity(identityId, { name: owner.name });
  return { ...ctx, user: { ...object(ctx.user), name: owner.name, display_name: owner.name, job_title: owner.title }, identity: { ...object(ctx.identity), name: owner.name } } as PlatformAuthContext;
}

/** Every active department, through the department writer; their other members stay. */
async function placeOwnerInEveryDepartment(ctx: PlatformAuthContext): Promise<JsonObject> {
  const departments = await import("../workforce/departments.js");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await departments.readOrganizationDepartments(ctx.orgId);
    const ids = current.departments.filter((row) => row.status !== "archived").map((row) => row.id);
    if (!ids.length) return { departments: [] };
    try {
      await departments.saveDepartmentAssignment(ctx, { kind: "user", id: ctx.userId, department_ids: ids, revision: current.revision, ...(current.legacy_token ? { legacy_token: current.legacy_token } : {}) });
      return { departments: ids };
    } catch (error) {
      // Someone saved the catalog first (the history may): read it again.
      if (attempt === 2 || !/revision|conflict/i.test(String((error as Error).message) + String((error as { code?: string }).code || ""))) throw error;
    }
  }
  return { departments: [] };
}

/** How a launch runs: `background` answers once the launch is recorded and finishes its setup (or its copy) afterwards
 * (the Suite's route; a Fully set up setup takes minutes); `master` builds a master demo company (master.ts). */
export type LaunchOptions = { background?: boolean; master?: { key: string; target: string } };

/**
 * Makes a test organization and brings it to the asked layer. Returns the sandbox test org record, the owner's auth
 * context (the API signs the browser in as them) and where to go. A Fully set up launch that a master demo company
 * matches is a copy of it instead (`copied`, master.ts), with the launch's own name and logo put on it; a copy made in
 * the background has no sign-in yet (`authContext` null): the Suite signs in through Open once it is ready.
 */
export async function launch(input: LaunchInput, options: LaunchOptions = {}) {
  const { layer: launchLayer, plan } = await planLaunch(input);
  const organization = launchOrganization(input.organization);
  await ensureSeedData();
  const presetId = text(input.preset_id, 80);
  if (launchLayer === "configured" && !options.master) {
    const masters = await import("./master.js");
    // A master of newer demo code still building is waited for (in the background), not skipped for an older one.
    const awaited = options.background ? await masters.awaitedMaster(plan as unknown as JsonObject).catch(() => null) : null;
    if (awaited) return launchCopy(awaited, plan, organization, presetId, options, { waiting: true });
    const master = masters.copySupported() ? await masters.readyMaster(plan as unknown as JsonObject).catch(() => null) : null;
    if (master) return launchCopy(master, plan, organization, presetId, options);
  }
  const named = organization.name ? await uniqueOrganizationName(organization.name) : null;
  return withChangeSource({ kind: "system", tool: `signup_suite${presetId ? `:${presetId}` : ""}` }, async () => {
    const created = await createTestInstance(plan.workflow_id, { label: named?.name || text(input.label, 120) });
    const orgId = String(created.testOrg.org_id);
    const instanceId = String(created.testOrg.id);
    const branding = await applyBranding(orgId, organization);
    const suite: JsonObject = { layer: launchLayer, preset_id: presetId || null, chain: plan.chain, workflow_id: plan.workflow_id, launched_at: nowIso(),
      ...(named ? { name_asked: organization.name, name_suffixed: named.suffixed } : {}), ...(Object.keys(branding).length ? { branding } : {}),
      ...(options.master ? { master: { key: options.master.key, target: options.master.target, built_at: nowIso(), config: await launchConfigState(plan) } } : {}) };
    await startSignup(orgId, { origin: "signup_suite", incoming: plan.incoming, source: { preset_id: presetId || null, launch_layer: launchLayer } });
    let redirect = created.redirect;
    let setupReport: JsonObject[] = [];
    let stageIds: string[] = [];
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
      stageIds = (Array.isArray(workflow?.stages) ? workflow.stages : []).map((stage) => String(object(stage).id));
      await closeSignup(orgId, { reason: "suite_preset", source: { preset_id: presetId || null } });
      redirect = "/portal/";
    }
    const startedAt = nowIso();
    await sandboxStore.saveTestOrg({ ...(await sandboxStore.readTestOrg(instanceId) || created.testOrg), ...(stageIds.length ? { completed_stage_ids: stageIds } : {}),
      suite: { ...suite, ...(launchLayer === "configured" ? { setup: { status: "running", started_at: startedAt } } : {}), setup_report: [] } });
    if (launchLayer === "configured") {
      // The setup layer (setups, the demo company, which starts its history, setup actions) takes minutes: in the
      // background the launch answers at once and the record says how the setup is going.
      const finish = async () => {
        let setup: JsonObject = { status: "complete", started_at: startedAt };
        try { setupReport = await runSetupLayer(created.authContext as unknown as PlatformAuthContext, plan.setup); }
        catch (error) { setup = { status: "failed", started_at: startedAt, error: String((error as Error).message || error).slice(0, 500) }; }
        const current = await sandboxStore.readTestOrg(instanceId) || created.testOrg;
        await sandboxStore.saveTestOrg({ ...current, suite: { ...object(current.suite), setup: { ...setup, finished_at: nowIso() }, setup_report: setupReport } });
        if (setup.status === "failed") throw badRequest("suite_setup", String(setup.error));
      };
      if (options.background) void withChangeSource({ kind: "system", tool: `signup_suite${presetId ? `:${presetId}` : ""}` }, finish).catch(() => null);
      else await finish();
    }
    const testOrg = await sandboxStore.readTestOrg(instanceId) || created.testOrg;
    const setupState = object(object(testOrg.suite).setup).status;
    return { testOrg, authContext: created.authContext as PlatformAuthContext | null, redirect, setup_report: setupReport, copied: false, ...(setupState ? { setup: String(setupState) } : {}), ...(named ? { org_name: named.name, name_suffixed: named.suffixed } : {}) };
  });
}

/**
 * A launch that a master demo company matches: a copy of the master (platform/org-copy) as a new organization with a
 * new login for everyone, then the launch's own name, logo and colors. The owner is the master's (John Doe, Owner, in
 * every department) with this launch's login. Recorded at once with its setup running; the copy (about a minute) goes
 * on in the background when `background`, and the Suite signs in through Open when it is done.
 */
async function launchCopy(master: { id: string; org_id: string; built_at: string; version: string; key?: string }, plan: Resolved, organization: ReturnType<typeof launchOrganization>, presetId: string, options: LaunchOptions, how: { waiting?: boolean } = {}) {
  const masterRecord = await sandboxStore.readTestOrg(master.id);
  if (!masterRecord) throw notFound("suite_master_gone", "The master company was removed while it was being copied; launch again.");
  const { generateSandboxId } = await import("../signup-sandbox/storage.js");
  const { gatedAccounts } = await import("../signup-sandbox/admin.js");
  const { SANDBOX_TEST_PASSWORD } = await import("../signup-sandbox/service.js");
  const { freshId } = await import("../platform/org-copy/copy.js");
  const instanceId = generateSandboxId("sbi");
  const orgId = `org_${randomBytes(8).toString("hex")}`;
  const suffix = randomBytes(3).toString("hex");
  const password = gatedAccounts() ? randomBytes(24).toString("base64url") : SANDBOX_TEST_PASSWORD;
  const email = `sandbox-${suffix}-${randomBytes(3).toString("hex")}@signup-sandbox.test`;
  const named = organization.name ? await uniqueOrganizationName(organization.name) : null;
  const orgName = named?.name || `${String(masterRecord.org_name || "Demo company").replace(/\s+[0-9a-f]{6}$/i, "")} ${suffix}`;
  const ownerIdentityId = String(masterRecord.identity_id);
  const at = nowIso();
  // The launch's logo and colors are applied once the copy is made, by whichever process finishes it: kept until then.
  if (organization.logo || organization.colors.primary || organization.colors.secondary) await saveLaunchBranding(instanceId, organization);
  const suite: JsonObject = { layer: "configured", preset_id: presetId || null, chain: plan.chain, workflow_id: plan.workflow_id, launched_at: at,
    ...(named ? { name_asked: organization.name, name_suffixed: named.suffixed } : {}),
    copy: { master: master.id, master_org_id: master.org_id, master_built_at: master.built_at, version: master.version, owner_identity_id: ownerIdentityId,
      config: await launchConfigState(plan), ...(Object.keys(object(object(object(masterRecord.suite).master).config)).length ? { master_config: object(object(object(masterRecord.suite).master).config) } : {}),
      ...(master.key ? { key: master.key } : {}), ...(plan.setup.synthetic?.categories?.lead_import === true ? { seed: ["lead_import"] } : {}) },
    // Waiting for a master still building: the copy starts when it is ready (`startWaitingCopies`).
    setup: { status: "running", started_at: at, ...(how.waiting ? { waiting_for: master.id } : {}) }, setup_report: [] };
  await sandboxStore.saveTestOrg({ schema_version: sandboxStore.schemaVersion, kind: "signup_sandbox_test_org", id: instanceId, org_id: orgId, org_name: orgName,
    identity_id: freshId(ownerIdentityId, orgId), email, password, workflow_id: masterRecord.workflow_id, workflow_title: masterRecord.workflow_title,
    ...(Array.isArray(masterRecord.completed_stage_ids) ? { completed_stage_ids: masterRecord.completed_stage_ids } : {}), created_at: at, suite });
  let authContext: PlatformAuthContext | null = null;
  if (how.waiting) { /* started by the copy sweep once its master is ready */ }
  else if (options.background) void withChangeSource({ kind: "system", tool: `signup_suite${presetId ? `:${presetId}` : ""}` }, () => resumeCopy(instanceId)).catch((error) => console.warn("Signup Suite copy stopped; the sweep resumes it", instanceId, error));
  else {
    const outcome = await resumeCopy(instanceId);
    if (outcome !== "complete") {
      const setup = object(object((await sandboxStore.readTestOrg(instanceId))?.suite).setup);
      throw badRequest("suite_copy", text(setup.error) || `The copy is ${outcome}.`);
    }
    const { loginPlatformIdentity } = await import("../platform/auth.js");
    authContext = await loginPlatformIdentity({ email, password, organizationId: orgId, metadata: { source: "signup_suite_copy", sandbox_instance_id: instanceId } });
  }
  const testOrg = await sandboxStore.readTestOrg(instanceId) || {};
  return { testOrg, authContext, redirect: "/portal/", setup_report: [] as JsonObject[], copied: true, setup: String(object(object(testOrg.suite).setup).status || "running"),
    org_name: orgName, name_suffixed: named ? named.suffixed : false };
}

// ---- Copies: resumable, stoppable, recovered by themselves -----------------------------------------------------------

const launchBrandingName = (instanceId: string) => `signup_suite_launch_${instanceId}`;

async function saveLaunchBranding(instanceId: string, organization: ReturnType<typeof launchOrganization>) {
  const { mutatePlatformConfiguration } = await import("../platform/storage.js");
  await mutatePlatformConfiguration(launchBrandingName(instanceId), () => ({ name: organization.name, colors: organization.colors,
    logo: organization.logo ? { filename: organization.logo.filename, content_type: organization.logo.content_type, data_base64: organization.logo.bytes.toString("base64") } : null }));
}

async function readLaunchBranding(instanceId: string) {
  const { readPlatformConfiguration } = await import("../platform/storage.js");
  const saved = await readPlatformConfiguration(launchBrandingName(instanceId)).catch(() => null);
  return saved && Object.keys(saved).length ? launchOrganization(saved) : null;
}

async function forgetLaunchBranding(instanceId: string) {
  const { mutatePlatformConfiguration } = await import("../platform/storage.js");
  await mutatePlatformConfiguration(launchBrandingName(instanceId), () => null as unknown as JsonObject).catch(() => null);
}

async function saveSetup(instanceId: string, change: (setup: JsonObject, suite: JsonObject) => JsonObject | null, copy?: JsonObject) {
  const current = await sandboxStore.readTestOrg(instanceId);
  if (!current) return null;
  const suite = object(current.suite);
  const next = change(object(suite.setup), suite);
  if (!next) return current;
  const saved = { ...current, suite: { ...suite, setup: next, ...(copy ? { copy: { ...object(suite.copy), ...copy } } : {}) } };
  await sandboxStore.saveTestOrg(saved);
  return saved;
}

/**
 * Makes or continues a launch's copy of its master (platform/org-copy `runCopyJob`) and, once every unit is written,
 * names and brands it and marks the launch complete. Runs where it is asked to (the launch, the sweep, Resume) and in
 * one process at a time: the copy lock (copies.ts) is taken or the call does nothing ("busy"). A copy stopped with Stop
 * stays stopped; one interrupted by anything else (a restart, a lost connection) is left running for the sweep to
 * resume; one that cannot finish (a refusal, a unit that failed three times) has what it wrote removed and the launch
 * marked failed with the copier's reason.
 */
export async function resumeCopy(instanceId: string, options: { resumed?: boolean } = {}): Promise<"complete" | "stopped" | "failed" | "busy" | "skipped"> {
  const record = await sandboxStore.readTestOrg(instanceId);
  const suite = object(record?.suite), copy = object(suite.copy), setup = object(suite.setup);
  if (!record || !Object.keys(copy).length || setup.status !== "running" || text(setup.waiting_for)) return "skipped";
  const lock = await tryHoldCopyLock(instanceId);
  if (!lock) return "busy";
  try {
    // A restart stopped it: counted, and the building page says it is picking up again.
    if (options.resumed) await saveSetup(instanceId, (now) => now.status === "running" ? { ...now, attempt: Number(now.attempt || 1) + 1, resumed_at: nowIso() } : null);
    const orgId = String(record.org_id), email = String(record.email), password = String(record.password);
    const { runCopyJob, copyProgress, deleteOrganizationData, OrgCopyError } = await import("../platform/org-copy/copy.js");
    const { hashPassword } = await import("../platform/auth.js");
    const [ownerHash, otherHash] = await Promise.all([hashPassword(password), hashPassword(randomBytes(24).toString("base64url"))]);
    const tag = orgId.slice(-6);
    const legacy = object(suite.copy_job);
    const ownerIdentityId = text(copy.owner_identity_id) || text(legacy.owner_identity_id) || String((await sandboxStore.readTestOrg(text(copy.master)))?.identity_id || "");
    // A launch started before copies were resumable has no checkpoints: what it wrote is removed and it is copied afresh.
    if (Object.keys(legacy).length && !(await copyProgress(orgId))) await deleteOrganizationData(orgId);
    let savedAt = 0, saving: Promise<unknown> = Promise.resolve();
    let result: Awaited<ReturnType<typeof runCopyJob>>;
    try {
      // Where it stands is also kept on the record (setup.progress), every few seconds.
      const onProgress = (_step: string, detail?: unknown) => {
        const p = object(detail);
        if (p.phase !== "rows" || Date.now() - savedAt < 3_000) return;
        savedAt = Date.now();
        const progress = { rows_done: Number(p.rows_done) || 0, rows_total: Number(p.rows_total) || 0, table: text(p.table) };
        saving = saving.then(() => saveSetup(instanceId, (now) => now.status === "running" ? { ...now, progress } : null)).catch(() => null);
      };
      result = await runCopyJob(text(copy.master_org_id), { targetOrgId: orgId, ownerIdentityId, also: { [text(copy.master)]: instanceId }, onProgress,
        login: (person) => person.isOwner ? { email, password_hash: ownerHash, password_algo: "bcrypt" } : { email: person.email.replace("@", `+${tag}@`), password_hash: otherHash, password_algo: "bcrypt" } });
    } catch (error) {
      if (!(error instanceof OrgCopyError)) throw error;
      await saving;
      // It cannot finish: what it wrote is removed, and the launch says why.
      await deleteOrganizationData(orgId).catch(() => null);
      await forgetLaunchBranding(instanceId);
      await saveSetup(instanceId, (now) => ({ ...now, status: "failed", finished_at: nowIso(), error: String(error.message).slice(0, 500) }));
      return "failed";
    }
    await saving;
    if (result.stopped) {
      await saveSetup(instanceId, (now) => now.status === "running" ? { ...now, status: "stopped", stopped_at: nowIso() } : null);
      return "stopped";
    }
    const { patchOrganization } = await import("../platform/storage.js");
    await patchOrganization(orgId, { name: String(record.org_name) });
    const saved = object(legacy.branding), logo = object(saved.logo);
    const organization = await readLaunchBranding(instanceId) || (Object.keys(saved).length ? launchOrganization({ name: String(record.org_name), colors: saved.colors,
      logo: logo.data_base64 ? { filename: logo.filename, content_type: logo.content_type, data_base64: logo.data_base64 } : null }) : null);
    const branding = organization ? await applyBranding(orgId, organization) : {};
    // A copy of a master made before every app setup was finished: finished now, so nobody in it sees a Setup pill.
    await (await import("../development/demo-company/index.js")).installDemoAppSetups(orgId, "signup_suite_copy").catch((error) => console.warn("Signup Suite copy: app setups not marked finished", instanceId, error));
    // The configuration edited since the master was built (switches, settings, presets): the copy gets it now.
    const configChanges = await applyConfigChanges(orgId, String(record.identity_id), object(copy.master_config), object(copy.config))
      .catch((error) => ({ error: String((error as Error).message || error).slice(0, 300) }) as JsonObject);
    // Outside connections are never copied (org-copy rules), so the master has no lead import: the copy seeds its own.
    const leadImport = Array.isArray(copy.seed) && copy.seed.includes("lead_import")
      ? await seedCopyLeadImport(orgId, String(record.identity_id)).catch((error) => ({ error: String((error as Error).message || error).slice(0, 300) })) : null;
    const latest = await sandboxStore.readTestOrg(instanceId);
    // Deleted while it ran: what it wrote belongs to nobody.
    if (!latest) { await deleteOrganizationData(orgId).catch(() => null); await forgetLaunchBranding(instanceId); return "failed"; }
    const startedAt = Date.parse(text(setup.started_at));
    await saveSetup(instanceId, (now) => ({ ...now, status: "complete", finished_at: nowIso() }), { ms: result.ms, rows: Object.values(result.rows).reduce((sum, n) => sum + n, 0), objects: result.objects, timings: result.timings,
      seconds: Number.isFinite(startedAt) ? Math.round((Date.now() - startedAt) / 100) / 10 : 0, ...(Object.keys(branding).length ? { branding } : {}), ...(leadImport ? { lead_import: leadImport as unknown as JsonObject } : {}), config_changes: configChanges });
    await forgetLaunchBranding(instanceId);
    return "complete";
  } finally { await lock.release(); }
}

/**
 * The configuration a launch gives a new organization, apart from its sample data: the workflow's switches, settings
 * and scope flags (signup-sandbox `workflowConfigState`), the preset's signup layer, and its setups and setup steps.
 * Kept on a master when it is built and on each copy when it is launched, so a copy gets what changed in between
 * (`applyConfigChanges`) instead of waiting for a rebuild (docs/architecture/signup-journey.md, "Master company and
 * copies").
 */
export async function launchConfigState(plan: Resolved): Promise<JsonObject> {
  const { workflowConfigState } = await import("../signup-sandbox/service.js");
  return { workflow: await workflowConfigState(plan.workflow_id), signup: plan.signup as unknown as JsonObject,
    setups: plan.setup.setups as unknown as JsonObject[], steps: plan.setup.steps as unknown as JsonObject[] };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Gives a copy what its launch's configuration (`after`) has that its master's (`before`) did not: every switch whose
 * value changed, every setting and scope flag whose value changed, the offered apps and signup variables if they
 * changed, and the setups and setup steps the master did not run. Only differences are written, so what the demo
 * company itself turned on (apps its history writes into) stays. A setting the configuration no longer names keeps
 * the master's value. Without the master's configuration (a master built before it was kept) nothing is changed.
 * Returns what it changed.
 */
export async function applyConfigChanges(orgId: string, identityId: string, before: JsonObject, after: JsonObject): Promise<JsonObject> {
  if (!Object.keys(before).length || !Object.keys(after).length) return { skipped: "the master predates configuration tracking" };
  const report: JsonObject = {};
  const flagsOf = (state: JsonObject) => ({ ...object(object(state.workflow).app_flags), ...object(object(state.signup).app_flags) });
  const { valueCapabilities, saveCapabilityValues } = await import("../platform/capabilities.js");
  const known = new Set(valueCapabilities().map((node) => node.key));
  const beforeFlags = flagsOf(before), afterFlags = flagsOf(after);
  const flags = Object.fromEntries(Object.entries(afterFlags).filter(([key, value]) => known.has(key) && !same(beforeFlags[key], value)));
  if (Object.keys(flags).length) { await saveCapabilityValues(orgId, flags); report.app_flags = flags; }

  const settingsOf = (state: JsonObject) => ({ ...object(object(state.workflow).settings), ...object(object(state.signup).settings) });
  const beforeSettings = settingsOf(before), afterSettings = settingsOf(after);
  const settings = Object.fromEntries(Object.entries(afterSettings).filter(([path, value]) => path !== "app_offers" && !same(beforeSettings[path], value)));
  if (Object.keys(settings).length) { await mutateGlobal(orgId, (current) => ({ data: settingsPatch(object(object(current).data), settings) })); report.settings = Object.keys(settings); }

  const offersOf = (state: JsonObject) => object(state.signup).app_offers ?? object(object(state.workflow).settings).app_offers;
  if (!same(offersOf(before), offersOf(after)) && Array.isArray(offersOf(after))) {
    const { offeredAppIds } = await import("../platform/app-experience/offers.js");
    const offers = offeredAppIds(offersOf(after) as unknown[]);
    await saveGlobal(orgId, { data: { app_offers: [...offers] } });
    report.app_offers = [...offers];
  }

  const beforeScope = object(object(before.workflow).scope_flags), afterScope = object(object(after.workflow).scope_flags);
  const scopeFlags = Object.fromEntries(Object.entries(afterScope).filter(([key, value]) => !same(beforeScope[key], value)));
  if (Object.keys(scopeFlags).length) {
    const { patchScopeFlags, readScopeFlagState } = await import("../scopes/storage.js");
    const state = await readScopeFlagState(orgId);
    await patchScopeFlags(orgId, { expected_revision: state.revision, flags: scopeFlags } as never);
    report.scope_flags = scopeFlags;
  }

  const variables = object(object(after.signup).variables);
  if (!same(object(object(before.signup).variables), variables) && Object.keys(variables).length) { await setSignupVariables(orgId, variables); report.variables = Object.keys(variables); }

  // Setups and setup steps the master did not run, as the copy's owner.
  const ran = (list: unknown) => new Set((Array.isArray(list) ? list : []).map((entry) => JSON.stringify(entry)));
  const ranSetups = ran(before.setups), ranSteps = ran(before.steps);
  const setups = (Array.isArray(after.setups) ? after.setups : []).filter((entry) => !ranSetups.has(JSON.stringify(entry)));
  const steps = (Array.isArray(after.steps) ? after.steps : []).filter((entry) => !ranSteps.has(JSON.stringify(entry)));
  if (setups.length || steps.length) {
    const { listDocuments } = await import("../platform/storage.js");
    const owner = (await listDocuments(orgId, "users")).find((user) => text(object(user.data).identity_id) === identityId);
    if (!owner) throw new Error("The copy's owner was not found.");
    const { backgroundAuthContext } = await import("../platform/auth.js");
    const ctx = await backgroundAuthContext(orgId, String(owner.id));
    report.setup = await runSetupLayer(ctx, { synthetic: undefined, setups, steps } as unknown as Resolved["setup"]) as unknown as JsonObject;
  }
  return Object.keys(report).length ? report : { unchanged: true };
}

/** A copy's sample lead import (development/lead-import-samples.ts), connected and polled as the copy's owner. */
async function seedCopyLeadImport(orgId: string, identityId: string) {
  const { listDocuments } = await import("../platform/storage.js");
  const owner = (await listDocuments(orgId, "users")).find((user) => text(object(user.data).identity_id) === identityId);
  if (!owner) throw new Error("The copy's owner was not found.");
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const { seedLeadImport } = await import("../development/lead-import-samples.js");
  return seedLeadImport(await backgroundAuthContext(orgId, String(owner.id)));
}

/**
 * Resumes every copy whose record says it is running and whose process went away (its lock is free): a release, a
 * crash, an out-of-memory restart. Runs at startup and every 30 s (api.ts), from any process; each copy is resumed by
 * one of them. Returns the instances it started.
 */
export async function resumeStoppedCopies(now = Date.now()) {
  const started: string[] = await startWaitingCopies().catch((error) => { console.warn("Signup Suite: waiting copies not checked", error); return [] as string[]; });
  for (const entry of await copyRecords(now)) {
    if (entry.alive) continue;
    started.push(entry.id);
    void resumeCopy(entry.id, { resumed: true }).catch((error) => console.warn("Signup Suite copy stopped again; the sweep resumes it", entry.id, error));
  }
  return started;
}

/**
 * Starts the copies that were waiting for a master still building (`launchCopy` with `waiting`) once it is ready, from
 * that master. One whose master failed or was removed copies the newest ready master with the same key instead, and
 * fails only when there is none. Run by the copy sweep (every 30 s). Returns the instances it started.
 */
export async function startWaitingCopies() {
  const masters = await import("./master.js");
  const started: string[] = [];
  for (const record of await sandboxStore.listTestOrgs()) {
    const suite = object(record.suite), setup = object(suite.setup), copy = object(suite.copy);
    const waitingFor = text(setup.waiting_for);
    if (!waitingFor || setup.status !== "running") continue;
    const awaited = await masters.masterById(waitingFor);
    if (awaited && awaited.state !== "ready" && awaited.state !== "failed" && awaited.state !== "gone") continue;
    const chosen = awaited?.state === "ready" ? awaited : await masters.readyMasterForKey(text(copy.key) || awaited?.key || "");
    const instanceId = String(record.id);
    if (!chosen) {
      await saveSetup(instanceId, (now) => now.status === "running" ? { ...now, status: "failed", finished_at: nowIso(), error: "The master company it waited for failed, and there is no other to copy. Launch again." } : null);
      continue;
    }
    // Claimed by one process: whoever clears `waiting_for` starts it.
    let claimed = false;
    await saveSetup(instanceId, (now) => {
      if (now.status !== "running" || text(now.waiting_for) !== waitingFor) return null;
      claimed = true;
      const { waiting_for: _waiting, ...rest } = now;
      return { ...rest, started_at: nowIso(), waited_for: waitingFor };
    }, { master: chosen.id, master_org_id: chosen.org_id, master_built_at: chosen.built_at, version: chosen.version });
    if (!claimed) continue;
    started.push(instanceId);
    void withChangeSource({ kind: "system", tool: "signup_suite" }, () => resumeCopy(instanceId)).catch((error) => console.warn("Signup Suite copy stopped; the sweep resumes it", instanceId, error));
  }
  return started;
}

/** Stops a running copy between chunks; it keeps what it wrote, and Resume continues it. */
export async function stopCopy(instanceId: string) {
  const record = await suiteRecord(instanceId);
  if (!Object.keys(object(object(record.suite).copy)).length) throw badRequest("suite_not_copy", "This launch is not a copy of a master.");
  if (object(object(record.suite).setup).status !== "running") throw conflict("suite_copy_not_running", "This copy is not running.");
  await (await import("../platform/org-copy/copy.js")).setCopyJobStatus(String(record.org_id), "stopped");
  await saveSetup(instanceId, (now) => now.status === "running" ? { ...now, status: "stopped", stopped_at: nowIso() } : null);
  return copyState(instanceId);
}

/** Continues a stopped copy from where it stopped. */
export async function continueCopy(instanceId: string) {
  const record = await suiteRecord(instanceId);
  if (!Object.keys(object(object(record.suite).copy)).length) throw badRequest("suite_not_copy", "This launch is not a copy of a master.");
  if (object(object(record.suite).setup).status !== "stopped") throw conflict("suite_copy_not_stopped", "Only a stopped copy is resumed.");
  await (await import("../platform/org-copy/copy.js")).setCopyJobStatus(String(record.org_id), "running");
  await saveSetup(instanceId, (now) => now.status === "stopped" ? { ...now, status: "running", resumed_at: nowIso() } : null);
  void resumeCopy(instanceId).catch((error) => console.warn("Signup Suite copy stopped; the sweep resumes it", instanceId, error));
  return copyState(instanceId);
}

/** A launch's copy as the Suite shows it: its setup and, while it is not complete, where the copy stands. */
export async function copyState(instanceId: string) {
  const record = await sandboxStore.readTestOrg(instanceId);
  const suite = object(record?.suite), setup = object(suite.setup);
  if (!record || !Object.keys(object(suite.copy)).length) return null;
  const progress = setup.status === "complete" ? null : await (await import("../platform/org-copy/copy.js")).copyProgress(String(record.org_id)).catch(() => null);
  return { status: text(setup.status), started_at: text(setup.started_at), ...(setup.finished_at ? { finished_at: text(setup.finished_at) } : {}), ...(setup.error ? { error: text(setup.error) } : {}),
    seconds: Number(object(suite.copy).seconds) || 0, ...(Number(setup.attempt) > 1 ? { attempt: Number(setup.attempt), resumed_at: text(setup.resumed_at) } : {}),
    ...(progress ? { progress } : setup.progress ? { progress: setup.progress } : {}) };
}

// ---- Instances -------------------------------------------------------------------------------------------------------

export async function listInstances() {
  const { isMasterRecord } = await import("./master.js");
  const records = (await sandboxStore.listTestOrgs()).filter((record) => record.suite && !isMasterRecord(record));
  const rows = await Promise.all(records.map(async (record) => {
    const view = await readJourney(String(record.org_id)).catch(() => null);
    const journey = view?.journey;
    // A Fully set up launch's demo history (development/demo-history), so the list shows which are still building.
    const history = object(record.suite).layer === "configured"
      ? await import("../development/demo-history/index.js").then((tools) => tools.demoHistoryStatus(String(record.org_id))).catch(() => null)
      : null;
    return {
      ...(history && history.status !== "idle" ? { demo_history: { status: history.status, done: history.done, total: history.total, started_at: history.started_at, finished_at: history.finished_at, ...(history.error ? { error: history.error } : {}) } } : {}),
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
  const record = await suiteRecord(instanceId);
  // A copy's rows, logins and files are all the copy's own (org-copy marks its logins), and one whose copy failed has no
  // organization left: removed through the clone rules, then its record.
  if (object(record.suite).copy) {
    // A copy still being made is stopped first (between chunks), so nothing writes after the removal.
    const orgCopy = await import("../platform/org-copy/copy.js");
    await orgCopy.setCopyJobStatus(String(record.org_id), "stopped").catch(() => false);
    for (let waited = 0; waited < 120 && await copyAlive(instanceId).catch(() => false); waited += 1) await new Promise((resolve) => setTimeout(resolve, 1000));
    await orgCopy.deleteOrganizationData(String(record.org_id));
    await forgetLaunchBranding(instanceId);
    await sandboxStore.deleteTestOrg(instanceId);
    return { deleted: instanceId, org_id: record.org_id };
  }
  const deleted = await deleteTestOrg(instanceId);
  // Every store's rows, not only the platform records (copies especially: one a launch).
  const { copySupported } = await import("./master.js");
  if (copySupported()) await (await import("../platform/org-copy/copy.js")).deleteOrganizationData(String(record.org_id)).catch(() => null);
  return deleted;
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
