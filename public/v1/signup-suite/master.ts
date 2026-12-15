/**
 * Development only: the Signup Suite's master demo companies (docs/architecture/signup-journey.md, "Master company and
 * copies"). A Fully set up launch of the default preset is a copy of a master: one demo company built the long way
 * (demo-company and an hour of demo history) and then copied in bulk (platform/org-copy) for every launch, so a launch
 * is usable in about a minute, as often as anyone likes.
 *
 * - What is kept: one master per target. The one target today is the default Fully set up preset (tagged `default`)
 *   with every trade on; a launch matches when its whole plan is the same (`masterKey`), its name and logo aside.
 *   Other choices are built live, as before.
 * - A master is never handed out or opened. It is rebuilt by itself overnight (once it was built before the most recent
 *   03:00 in the company's time zone), when the generator's code changes (`generatorVersion`) and when the configuration
 *   a new company is made from changes (`configVersion`: the signup workflow and its switches, capability defaults,
 *   templates); while a rebuild
 *   runs, the previous master is still copied, unless it was built by older generator code: then a launch waits for
 *   the new one (`awaitedMaster`). Once the new one is ready, the old one is removed after half an hour
 *   (a copy in progress reads it). Dates are as built: a master is at most about a day old.
 * - One build at a time: a master build starts only while no other Suite demo build runs.
 *
 * State: the platform configuration document `signup_suite_master` (`mutatePlatformConfiguration`, locked):
 *   { masters: { [instanceId]: { key, target, version, created_at } }, lease?, last_sweep? }
 */
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../src/config/env.js";
import { libraryEntries } from "../config-library/library.js";
import { isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { mutatePlatformConfiguration, readPlatformConfiguration } from "../platform/storage.js";
import { sandboxStore, type JsonObject } from "../signup-sandbox/storage.js";
import { DEFAULT_COMPANY_PROFILE, tradeSelection } from "./company-profiles.js";

const CONFIG = "signup_suite_master";
/** The overnight rebuild: a master built before the most recent 03:00 here is rebuilt. */
const REBUILD_HOUR = 3;
const REBUILD_ZONE = "America/New_York";
/** A newer master has been ready this long before the older one is removed (copies read it meanwhile). */
const RETIRE_AFTER_MS = 30 * 60 * 1000;
/** A launch's setup running in the background that has not finished in this long stopped with its process. */
const SETUP_STALE_MS = 30 * 60 * 1000;
const LEASE_MS = 5 * 60 * 1000;

const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown) => String(value ?? "").trim();

type Entry = { key: string; target: string; version: string; created_at: string };
type Sweep = { at: string; result: string };
type MasterDoc = { masters: Record<string, Entry>; lease?: { holder: string; until: number }; last_sweep?: Sweep; last_check?: JsonObject };

function readDoc(raw: JsonObject | null): MasterDoc {
  const data = object(raw);
  const masters: Record<string, Entry> = {};
  for (const [id, value] of Object.entries(object(data.masters))) {
    const entry = object(value);
    if (text(entry.key)) masters[id] = { key: text(entry.key), target: text(entry.target), version: text(entry.version), created_at: text(entry.created_at) };
  }
  const lease = object(data.lease), sweep = object(data.last_sweep);
  const check = object(data.last_check);
  return { masters, ...(text(check.started_at) ? { last_check: check } : {}), ...(text(lease.holder) ? { lease: { holder: text(lease.holder), until: Number(lease.until) || 0 } } : {}), ...(text(sweep.at) ? { last_sweep: { at: text(sweep.at), result: text(sweep.result) } } : {}) };
}

const mutate = (change: (doc: MasterDoc) => MasterDoc | void) => mutatePlatformConfiguration(CONFIG, (current) => {
  const doc = readDoc(current);
  return (change(doc) || doc) as unknown as JsonObject;
}).then((saved) => readDoc(saved));

// ---- Matching ----------------------------------------------------------------------------------------------------------

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value as JsonObject).sort().map((key) => [key, stable((value as JsonObject)[key])]));
  return value;
}

/**
 * What makes two Fully set up launches the same company: the sandbox configuration they are made from and their sample
 * data, compared as the launch runs it (the default profile when none is named, every trade on unless off, the
 * categories that are on). The rest of the plan (switches, settings, variables, setups, setup steps) is configuration
 * a copy is given as it stands at launch (service `applyConfigChanges`), so editing it never orphans a master.
 */
export function masterKey(plan: JsonObject) {
  const basis = { workflow_id: plan.workflow_id, synthetic: sampleOf(plan) };
  return `v2.${createHash("sha256").update(JSON.stringify(stable(basis))).digest("hex").slice(0, 21)}`;
}

/** The key masters had before 2026-12-07 (the whole plan): a master built then still serves the same launch. */
export function legacyMasterKey(plan: JsonObject) {
  const setup = object(plan.setup);
  const basis = { workflow_id: plan.workflow_id, incoming: plan.incoming, signup: plan.signup, setups: setup.setups || [], steps: setup.steps || [], synthetic: sampleOf(plan) };
  return createHash("sha256").update(JSON.stringify(stable(basis))).digest("hex").slice(0, 24);
}

function sampleOf(plan: JsonObject) {
  const synthetic = object(object(plan.setup).synthetic);
  const categories = object(synthetic.categories);
  return Object.keys(synthetic).length ? {
    company: text(synthetic.company) || "roofing",
    categories: Object.keys(categories).filter((key) => categories[key] === true).sort(),
    profile: text(synthetic.profile) || DEFAULT_COMPANY_PROFILE,
    trades: tradeSelection(synthetic.trades)
  } : null;
}

/** The keys a master serving this plan may carry: today's, and the one before 2026-12-07. */
export function planKeys(plan: JsonObject) { return [masterKey(plan), legacyMasterKey(plan)]; }

/** A plan a master can serve: a Fully set up launch whose sample data builds a demo company. */
export function copyable(plan: JsonObject) {
  return Object.values(object(object(object(plan.setup).synthetic).categories)).some((on) => on === true);
}

export type MasterTarget = { id: string; label: string; key: string; keys: string[]; input: JsonObject };

/** What a master is kept for: the default Fully set up preset with every trade on. */
export async function masterTargets(): Promise<MasterTarget[]> {
  const { listPresets, planLaunch } = await import("./service.js");
  const preset = (await listPresets()).find((entry) => object(entry.data).layer === "configured" && (object(entry.data).tags as string[] | undefined || []).includes("default"));
  if (!preset) return [];
  const input = { layer: "configured", preset_id: preset.id, setup: { synthetic: { company: "roofing", categories: {}, profile: DEFAULT_COMPANY_PROFILE, trades: tradeSelection({}) } } };
  const { plan } = await planLaunch(input);
  if (!copyable(plan as unknown as JsonObject)) return [];
  return [{ id: preset.id, label: `${text(object(preset.data).title) || preset.id}, every trade`, key: masterKey(plan as unknown as JsonObject), keys: planKeys(plan as unknown as JsonObject), input }];
}

let version = "";
/** How a run is started, resumed, watched and stopped, and the report corpus tools: none of it shapes the data, so a
 * change there does not rebuild the master. */
const PLUMBING = new Set(["demo-history/index", "demo-history/status", "demo-history/worker", "demo-history/builder", "demo-history/builder-queue", "demo-reports/cli", "demo-reports/build-corpus"]);
/** The demo generator's code that shapes the data (demo-company, demo-history, demo-payments, demo-reports, company
 * profiles; not PLUMBING): a change rebuilds the master. */
export function generatorVersion() {
  if (version) return version;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const hash = createHash("sha256");
  const generator = path.join(here, "..", "development");
  const add = (target: string) => {
    let entries: string[] = [];
    try { entries = statSync(target).isDirectory() ? readdirSync(target).sort().map((name) => path.join(target, name)) : [target]; } catch { return; }
    for (const entry of entries) {
      if (statSync(entry).isDirectory()) add(entry);
      else if (/\.(ts|js|json)$/.test(entry) && !PLUMBING.has(path.relative(generator, entry).split(path.sep).join("/").replace(/\.(ts|js)$/, ""))) hash.update(path.basename(entry)).update(readFileSync(entry));
    }
  };
  for (const dir of ["demo-company", "demo-history", "demo-payments", "demo-reports"]) add(path.join(here, "..", "development", dir));
  for (const file of readdirSync(here).filter((name) => /^company-profiles\.(ts|js)$/.test(name))) add(path.join(here, file));
  version = hash.digest("hex").slice(0, 12);
  return version;
}

/**
 * The configuration library kinds a new company's records are made from: the templates and libraries it is given. An
 * edit to any of them rebuilds the master (the previous one is copied meanwhile). Left out: kinds read live (guided
 * experiences, terminology, measurement definitions, prices), which a copy already shows, and the kinds a copy is
 * given as they stand at launch (service `applyConfigChanges`: the signup workflow's switches and settings, the
 * capability and switch defaults, the Suite presets), which reach the next copy at once. What the workflow writes only
 * when a company is created (its terminology, role app options and setup steps) still waits for the overnight rebuild.
 */
const SHAPING_KINDS = ["automation_rule_default", "document_template", "document_theme", "document_workflow", "scope_template",
  "pricebook_setup", "pricebook_template", "material_library", "form_template", "flow_template", "flow_launch_default",
  "project_overview_layout", "slot_defaults", "list_action", "feed_view_preset"];
/** A fingerprint of the configuration in SHAPING_KINDS as it stands now. */
export function configVersion() {
  const hash = createHash("sha256");
  for (const kind of SHAPING_KINDS) for (const entry of [...libraryEntries(kind)].sort((a, b) => a.id.localeCompare(b.id))) hash.update(`${kind}/${entry.id}:${entry.sha256}
`);
  return hash.digest("hex").slice(0, 8);
}
/** What a master was built from: the generator's code and the configuration. A master of another version is rebuilt. */
export function masterVersion() { return `${generatorVersion()}.${configVersion()}`; }

/** The most recent overnight rebuild time (03:00 in the company's zone) at or before now. */
export function lastRebuildTime(now = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: REBUILD_ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(now)).map((part) => [part.type, part.value]));
  const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  const offset = local - Math.floor(now / 60_000) * 60_000;
  let at = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), REBUILD_HOUR) - offset;
  if (at > now) at -= 24 * 3600_000;
  return at;
}

// ---- State -------------------------------------------------------------------------------------------------------------

/** `stopped`: a release stopped its build part-way and the sweep resumes it (autoResumeDue); one that cannot resume is `failed` and rebuilt. */
export type MasterState = "building" | "stopped" | "ready" | "failed" | "gone";
export type MasterView = { id: string; org_id: string; key: string; target: string; version: string; created_at: string; state: MasterState; done: number; total: number; started_at: string; finished_at: string; built_at: string; error?: string };

async function masterView(id: string, entry: Entry): Promise<MasterView> {
  const base = { id, org_id: "", key: entry.key, target: entry.target, version: entry.version, created_at: entry.created_at, done: 0, total: 0, started_at: "", finished_at: "", built_at: "" };
  const record = await sandboxStore.readTestOrg(id).catch(() => null);
  if (!record) return { ...base, state: "gone" };
  const view = { ...base, org_id: String(record.org_id) };
  const setup = object(object(record.suite).setup);
  if (setup.status === "running") {
    const stale = Date.now() - Date.parse(text(setup.started_at) || entry.created_at) > SETUP_STALE_MS;
    return { ...view, state: stale ? "failed" : "building", ...(stale ? { error: "Its setup stopped with the process that ran it." } : {}) };
  }
  if (setup.status === "failed") return { ...view, state: "failed", error: text(setup.error) || "Its setup failed." };
  const { demoHistoryStatus, isStoppedRun, autoResumeDue } = await import("../development/demo-history/index.js");
  const { readStatus } = await import("../development/demo-history/status.js");
  const history = await demoHistoryStatus(String(record.org_id));
  const progress = { ...view, done: history.done, total: history.total, started_at: history.started_at, finished_at: history.finished_at, built_at: history.started_at };
  if (history.status === "running") return { ...progress, state: "building" };
  // A worker a release stopped is resumed by the sweep; one that keeps stopping without getting further is rebuilt.
  if (history.status === "failed") {
    const raw = await readStatus(String(record.org_id));
    if (!isStoppedRun(raw)) return { ...progress, state: "failed", error: history.error || "Its history failed." };
    return autoResumeDue(raw) === "never" ? { ...progress, state: "failed", error: `It stopped at ${history.done}/${history.total} and could not resume by itself.` } : { ...progress, state: "stopped" };
  }
  // Ready only once nothing is left for a worker to run: a copy would otherwise copy a company still changing.
  if (history.status === "complete") {
    const { countOpenEventRecords } = await import("../work/storage.js");
    return { ...progress, state: (await countOpenEventRecords(String(record.org_id))) ? "building" : "ready" };
  }
  return { ...progress, state: "failed", error: "It has no demo history." };
}

export async function masterStatus() {
  const doc = readDoc(await readPlatformConfiguration(CONFIG));
  return { doc, masters: await Promise.all(Object.entries(doc.masters).map(([id, entry]) => masterView(id, entry))) };
}

/** The master a launch with this plan copies: the newest ready one of the current generator, else the newest ready one. */
export async function readyMaster(plan: JsonObject, masters?: MasterView[]) {
  if (env.isProduction || !copyable(plan)) return null;
  const keys = planKeys(plan);
  return pickReady((masters || (await masterStatus()).masters).filter((entry) => keys.includes(entry.key)));
}

function pickReady(masters: MasterView[]) {
  const current = masterVersion();
  return masters.filter((entry) => entry.state === "ready")
    .sort((a, b) => Number(b.version === current) - Number(a.version === current) || Date.parse(b.built_at) - Date.parse(a.built_at))[0] || null;
}

/** The generator half of a master's version (`generatorVersion`; the other half is `configVersion`). */
const generatorOf = (version: string) => version.split(".")[0] || "";

/**
 * The master a launch with this plan waits for instead of copying: one of the current generator code still building
 * (or stopped by a release, which resumes), when the newest ready master was built by older generator code. Its copy
 * would miss what the demo company gained since (pipelines, sources, sample leads); configuration differences alone
 * never make a launch wait, because a copy is given those at launch (`applyConfigChanges`).
 */
export async function awaitedMaster(plan: JsonObject, masters?: MasterView[]) {
  if (env.isProduction || !copyable(plan) || !copySupported()) return null;
  const keys = planKeys(plan);
  const mine = (masters || (await masterStatus()).masters).filter((entry) => keys.includes(entry.key));
  const current = generatorVersion();
  const ready = pickReady(mine);
  if (ready && generatorOf(ready.version) === current) return null;
  return mine.filter((entry) => (entry.state === "building" || entry.state === "stopped") && generatorOf(entry.version) === current)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] || null;
}

/** One master as a waiting copy needs it: its state and how far its build is, or null when it is gone. */
export async function masterById(id: string) {
  const { masters } = await masterStatus();
  return masters.find((entry) => entry.id === id) || null;
}

/** The newest ready master with this key, whatever generator built it: a waiting copy's fallback when its master failed. */
export async function readyMasterForKey(key: string) {
  if (env.isProduction || !key) return null;
  return pickReady((await masterStatus()).masters.filter((entry) => entry.key === key));
}

/** The masters as the Suite shows them, per target: the one copied now, the one building, and why nothing builds. */
export async function masterSummary() {
  const [{ doc, masters }, targets] = await Promise.all([masterStatus(), masterTargets().catch(() => [] as MasterTarget[])]);
  const current = masterVersion();
  return {
    enabled: !env.isProduction, copies: copySupported(), version: current, rebuild_after: new Date(lastRebuildTime()).toISOString(),
    last_sweep: doc.last_sweep || null,
    last_check: doc.last_check || null,
    targets: await Promise.all(targets.map(async (target) => {
      const mine = masters.filter((entry) => target.keys.includes(entry.key));
      const ready = pickReady(mine);
      const building = mine.find((entry) => entry.state === "building" || entry.state === "stopped") || null;
      return { id: target.id, label: target.label, key: target.key,
        master: ready ? { id: ready.id, built_at: ready.built_at, finished_at: ready.finished_at, version: ready.version, current: ready.version === current, projects: ready.total } : null,
        building: building ? { id: building.id, done: building.done, total: building.total, started_at: building.started_at || building.created_at, ...(building.state === "stopped" ? { stopped: true } : {}) } : null,
        failed: mine.filter((entry) => entry.state === "failed").map((entry) => ({ id: entry.id, error: entry.error || "" })) };
    }))
  };
}

/** Whether this process can copy an organization (PostgreSQL storage); otherwise every launch builds live. */
export function copySupported() {
  return isFirstMeasurePostgresEnabled();
}

/** For a plan: whether a launch copies a master (`ready`) and whether one is being built. */
export async function masterAvailability(plan: JsonObject) {
  if (!copyable(plan)) return null;
  const { masters } = await masterStatus();
  const keys = planKeys(plan);
  const waits = await awaitedMaster(plan, masters);
  const ready = copySupported() && !waits ? await readyMaster(plan, masters) : null;
  return { ready: ready ? 1 : 0, building: masters.filter((entry) => keys.includes(entry.key) && entry.state === "building").length, built_at: ready?.built_at || "",
    ...(waits ? { waits: { done: waits.done, total: waits.total } } : {}) };
}

/** Is any Suite demo build going: a Fully set up launch still setting up, or any demo history running? */
async function anyBuildRunning() {
  const { demoHistoryStatus } = await import("../development/demo-history/index.js");
  for (const record of await sandboxStore.listTestOrgs()) {
    const suite = object(record.suite);
    if (suite.layer !== "configured" || object(suite.copy).master) continue;
    const setup = object(suite.setup);
    if (setup.status === "running" && Date.now() - Date.parse(text(setup.started_at)) <= SETUP_STALE_MS) return String(record.org_name || record.id);
    const history = await demoHistoryStatus(String(record.org_id)).catch(() => null);
    if (history?.status === "running") return String(record.org_name || record.id);
  }
  return "";
}

export type SweepResult = { started?: string; building?: string; stopped?: string; resumed?: string[]; waiting?: string; removed: string[]; fresh?: boolean; busy?: boolean; disabled?: boolean; error?: string };

async function removeMaster(id: string) {
  const record = await sandboxStore.readTestOrg(id).catch(() => null);
  if (record) {
    const { deleteTestOrg } = await import("../signup-sandbox/service.js");
    await deleteTestOrg(id).catch(() => null);
    if (copySupported()) await (await import("../platform/org-copy/copy.js")).deleteOrganizationData(String(record.org_id)).catch(() => null);
  }
  await mutate((doc) => { delete doc.masters[id]; });
}

/**
 * Keeps each target's master current, one build at a time: removes failed and vanished masters and ones a newer ready
 * master has replaced, then starts a build when a target has no master, or its newest is from older generator code or
 * from before the last overnight rebuild time, and nothing else is building. Run by the Suite's sweep every two
 * minutes and by Rebuild (`force`). One caller at a time (a lease). Records its outcome for the Suite to show. `build`
 * is for tests.
 */
export async function ensureMasters(options: { force?: boolean; build?: (target: MasterTarget) => Promise<string> } = {}): Promise<SweepResult> {
  const result: SweepResult = { removed: [] };
  if (env.isProduction) return { ...result, disabled: true };
  const holder = `${hostname()}:${process.pid}:${randomUUID()}`;
  const leased = await mutate((doc) => {
    if (doc.lease && doc.lease.until > Date.now() && doc.lease.holder !== holder) return;
    doc.lease = { holder, until: Date.now() + LEASE_MS };
  });
  if (leased.lease?.holder !== holder) return { ...result, busy: true };
  let outcome: SweepResult = result;
  try {
    outcome = await sweep(result, options);
    return outcome;
  } catch (error) {
    outcome = { ...result, error: String((error as Error).message || error).slice(0, 300) };
    return outcome;
  } finally {
    const said = outcome.started ? `started ${outcome.started}` : outcome.resumed?.length ? `resumed ${outcome.resumed.join(", ")}` : outcome.stopped ? `${outcome.stopped} stopped; resumes by itself` : outcome.building ? `building ${outcome.building}` : outcome.waiting ? `waiting for ${outcome.waiting} to finish` : outcome.fresh ? "current" : outcome.error ? `failed: ${outcome.error}` : "nothing to do";
    await mutate((doc) => { if (doc.lease?.holder === holder) delete doc.lease; doc.last_sweep = { at: new Date().toISOString(), result: said }; }).catch(() => null);
  }
}

async function sweep(result: SweepResult, options: { force?: boolean; build?: (target: MasterTarget) => Promise<string> }) {
  const { masters } = await masterStatus();
  for (const entry of masters.filter((item) => item.state === "failed" || item.state === "gone")) { await removeMaster(entry.id); result.removed.push(entry.id); }
  const targets = await masterTargets();
  // A build a release stopped is resumed here too (the Suite's history sweep also does, for every launch).
  const stopped = masters.filter((item) => item.state === "stopped");
  // A copy is a person waiting: no build resumes or starts while one runs.
  const copying = (await (await import("./copies.js")).runningCopies()).length > 0;
  if (stopped.length && !copying) {
    const resumed = await (await import("./api.js")).resumeStoppedSuiteHistories(stopped.map((item) => item.org_id)).catch(() => [] as string[]);
    if (resumed.length) result.resumed = stopped.filter((item) => resumed.includes(item.org_id)).map((item) => item.id);
  }
  const live = masters.filter((item) => item.state === "ready" || item.state === "building" || item.state === "stopped");
  // Retire masters a newer ready one replaced a while ago.
  for (const target of targets) {
    const ready = live.filter((item) => target.keys.includes(item.key) && item.state === "ready").sort((a, b) => Date.parse(b.built_at) - Date.parse(a.built_at));
    const newest = ready[0];
    if (!newest) continue;
    const readySince = Date.parse(newest.finished_at || newest.built_at);
    for (const old of ready.slice(1)) if (Date.now() - readySince > RETIRE_AFTER_MS) { await removeMaster(old.id); result.removed.push(old.id); }
  }
  const building = live.find((item) => item.state === "building");
  if (building) return { ...result, building: building.id };
  const waiting = live.find((item) => item.state === "stopped");
  if (waiting) return result.resumed?.includes(waiting.id) ? result : { ...result, stopped: waiting.id };
  const due = targets.find((target) => {
    const newest = live.filter((item) => target.keys.includes(item.key) && item.state === "ready").sort((a, b) => Date.parse(b.built_at) - Date.parse(a.built_at))[0];
    return options.force || !newest || newest.version !== masterVersion() || Date.parse(newest.built_at) < lastRebuildTime();
  });
  if (!due) return { ...result, fresh: true };
  // The automatic sweep builds one at a time; Rebuild is a person choosing to build now, beside a launch that is building.
  if (copying && !options.force) return { ...result, waiting: "a copy of the master" };
  // Other launches building their own demo company only make the master wait where histories run in the web process
  // (no demo builder): there they share it, and a release stops them all. With a builder each runs on its own.
  const { builderAlive } = await import("../development/demo-history/builder-queue.js");
  const running = options.force || await builderAlive().catch(() => false) ? "" : await anyBuildRunning();
  if (running) return { ...result, waiting: running };
  const build = options.build || (async (chosen: MasterTarget) => {
    const { launch } = await import("./service.js");
    const launched = await launch(chosen.input, { master: { key: chosen.key, target: chosen.id }, background: true });
    return String(launched.testOrg.id);
  });
  const id = await build(due);
  await mutate((doc) => { doc.masters[id] = { key: due.key, target: due.id, version: masterVersion(), created_at: new Date().toISOString() }; });
  return { ...result, started: id };
}

/** Masters are nobody's launch: the Suite's lists leave them out, and they are never opened. */
export function isMasterRecord(record: JsonObject) {
  return Object.keys(object(object(record.suite).master)).length > 0;
}

/**
 * A dry run of copying a master: the whole copy runs in its transaction and is rolled back, recording every refusal
 * (a repeated key, a missing rule) instead of stopping at the first. Nothing is written and no file is copied. A full
 * company takes longer than a request may, so it runs in the background and its findings are kept as `last_check`
 * (read with GET /master); one at a time per process.
 */
let checking: Promise<unknown> | null = null;
export async function checkMasterCopy(instanceId = "", options: { wait?: boolean } = {}) {
  if (env.isProduction || !copySupported()) throw new Error("Copies are checked on development with PostgreSQL only.");
  const { masters } = await masterStatus();
  let master = instanceId ? masters.find((entry) => entry.id === instanceId) : null;
  if (!master) {
    for (const target of await masterTargets()) { master = pickReady(masters.filter((entry) => target.keys.includes(entry.key))); if (master) break; }
  }
  if (!master?.org_id) throw new Error("There is no ready master to check.");
  if (checking) return { started: false, running: true, master: master.id };
  const chosen = master;
  const started_at = new Date().toISOString();
  await mutate((doc) => { doc.last_check = { master: chosen.id, org_id: chosen.org_id, started_at, status: "running" }; });
  const run = (async () => {
    let check: JsonObject;
    try {
      const { copyOrganization } = await import("../platform/org-copy/copy.js");
      const record = await sandboxStore.readTestOrg(chosen.id);
      const result = await copyOrganization(chosen.org_id, { dryRun: true, ownerIdentityId: String(record?.identity_id || ""),
        login: (person) => ({ email: person.isOwner ? `check-${randomUUID()}@signup-sandbox.test` : person.email.replace("@", "+check@"), password_hash: "x", password_algo: "bcrypt" }) });
      check = { master: chosen.id, org_id: chosen.org_id, started_at, finished_at: new Date().toISOString(), status: "complete", ms: result.ms, timings: result.timings,
        rows: Object.values(result.rows).reduce((sum, n) => sum + n, 0), problems: result.problems || [], keys: result.keys || [] };
    } catch (error) {
      check = { master: chosen.id, org_id: chosen.org_id, started_at, finished_at: new Date().toISOString(), status: "failed", error: String((error as Error).message || error).slice(0, 1000) };
    }
    await mutate((doc) => { doc.last_check = check; });
    return check;
  })().finally(() => { checking = null; });
  checking = run;
  if (options.wait) return { started: true, master: chosen.id, check: await run };
  run.catch(() => null);
  return { started: true, master: chosen.id };
}
