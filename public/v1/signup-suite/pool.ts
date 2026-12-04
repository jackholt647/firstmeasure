/**
 * Development only: the Signup Suite's pool of ready demo companies (docs/architecture/signup-journey.md, "Ready demo
 * companies"). A Fully set up launch builds a demo company and about an hour of history (development/demo-history); the
 * pool builds them ahead, in the background, so a launch that matches one claims it and is usable in about a minute.
 *
 * - What is kept: `size` finished organizations (a setting, default 2) of each target. The one target today is the
 *   default Fully set up preset (tagged `default`) with every trade on. A launch matches a pool organization when its
 *   whole plan (configuration, incoming and signup data, flags, offered apps, setups, sample data) is the same; the
 *   organization's name and logo are the launch's own and are put on it when it is claimed.
 * - One build at a time: a pool build starts only while no demo history runs anywhere (several at once on dev's one web
 *   node made each take hours and slowed everything else).
 * - Age: a demo company's history is dated relative to when it was built. One older than a day is deleted and built
 *   again rather than handed out. Its dates are not shifted: they are in every store the history wrote through
 *   (projects, events, documents and their append-only revisions, signed versions stored whole, media, ledgers,
 *   project history), several of which may never be edited, and a shift that missed one would leave the company
 *   inconsistent. A rebuild is about an hour of background work per company per day.
 * - Claiming is atomic: the pool document is changed under its lock, so two launches never get the same company.
 * - Pool organizations are not anyone's launch: the Suite's lists leave them out until claimed.
 *
 * State lives in the platform configuration document `signup_suite_pool` (`mutatePlatformConfiguration`, locked):
 *   { size, entries: { [instanceId]: { key, target, created_at, claimed_at? } }, lease? }
 */
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { env } from "../src/config/env.js";
import { mutatePlatformConfiguration, readPlatformConfiguration } from "../platform/storage.js";
import { sandboxStore, type JsonObject } from "../signup-sandbox/storage.js";
import { DEFAULT_COMPANY_PROFILE, tradeSelection } from "./company-profiles.js";

const CONFIG = "signup_suite_pool";
export const DEFAULT_POOL_SIZE = 2;
export const MAX_POOL_SIZE = 5;
/** A demo company older than this is built again rather than handed out. */
export const POOL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A launch's setup running in the background that has not finished in this long stopped with its process. */
const SETUP_STALE_MS = 30 * 60 * 1000;
const LEASE_MS = 5 * 60 * 1000;

const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown) => String(value ?? "").trim();

type Entry = { key: string; target: string; created_at: string; claimed_at?: string; claimed_instance?: string };
type PoolDoc = { size: number; entries: Record<string, Entry>; lease?: { holder: string; until: number } };

function readDoc(raw: JsonObject | null): PoolDoc {
  const data = object(raw);
  const size = Number.isInteger(data.size) ? Math.max(0, Math.min(MAX_POOL_SIZE, Number(data.size))) : DEFAULT_POOL_SIZE;
  const entries: Record<string, Entry> = {};
  for (const [id, value] of Object.entries(object(data.entries))) {
    const entry = object(value);
    if (text(entry.key)) entries[id] = { key: text(entry.key), target: text(entry.target), created_at: text(entry.created_at), ...(text(entry.claimed_at) ? { claimed_at: text(entry.claimed_at), claimed_instance: text(entry.claimed_instance) } : {}) };
  }
  const lease = object(data.lease);
  return { size, entries, ...(text(lease.holder) ? { lease: { holder: text(lease.holder), until: Number(lease.until) || 0 } } : {}) };
}

const mutate = (change: (doc: PoolDoc) => PoolDoc | void) => mutatePlatformConfiguration(CONFIG, (current) => {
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
 * What makes two Fully set up launches the same company: the whole resolved plan except the preset chain's names. The
 * sample data is compared as the launch runs it (the default profile when none is named, every trade on unless off,
 * the categories that are on).
 */
export function poolKey(plan: JsonObject) {
  const setup = object(plan.setup);
  const synthetic = object(setup.synthetic);
  const categories = object(synthetic.categories);
  const sample = Object.keys(synthetic).length ? {
    company: text(synthetic.company) || "roofing",
    categories: Object.keys(categories).filter((key) => categories[key] === true).sort(),
    profile: text(synthetic.profile) || DEFAULT_COMPANY_PROFILE,
    trades: tradeSelection(synthetic.trades)
  } : null;
  const basis = { workflow_id: plan.workflow_id, incoming: plan.incoming, signup: plan.signup, setups: setup.setups || [], steps: setup.steps || [], synthetic: sample };
  return createHash("sha256").update(JSON.stringify(stable(basis))).digest("hex").slice(0, 24);
}

/** A plan the pool can serve: a Fully set up launch whose sample data builds a demo company. */
export function poolable(plan: JsonObject) {
  const synthetic = object(object(plan.setup).synthetic);
  return Object.values(object(synthetic.categories)).some((on) => on === true);
}

export type PoolTarget = { id: string; label: string; key: string; input: JsonObject };

/** What the pool keeps ready: the default Fully set up preset with every trade on. */
export async function poolTargets(): Promise<PoolTarget[]> {
  const { listPresets, planLaunch } = await import("./service.js");
  const preset = (await listPresets()).find((entry) => object(entry.data).layer === "configured" && (object(entry.data).tags as string[] | undefined || []).includes("default"));
  if (!preset) return [];
  const input = { layer: "configured", preset_id: preset.id, setup: { synthetic: { company: "roofing", categories: {}, profile: DEFAULT_COMPANY_PROFILE, trades: tradeSelection({}) } } };
  const { plan } = await planLaunch(input);
  if (!poolable(plan as unknown as JsonObject)) return [];
  return [{ id: preset.id, label: `${text(object(preset.data).title) || preset.id}, every trade`, key: poolKey(plan as unknown as JsonObject), input }];
}

// ---- State -------------------------------------------------------------------------------------------------------------

export type PoolEntryState = "building" | "ready" | "expired" | "failed" | "gone" | "claimed";
export type PoolEntryView = { id: string; key: string; target: string; created_at: string; state: PoolEntryState; done: number; total: number; started_at: string; finished_at: string; age_ms: number; error?: string };

/** Where one pool organization is: still being built, ready, too old, broken, or gone. */
async function entryView(id: string, entry: Entry): Promise<PoolEntryView> {
  const base = { id, key: entry.key, target: entry.target, created_at: entry.created_at, done: 0, total: 0, started_at: "", finished_at: "", age_ms: 0 };
  if (entry.claimed_at) return { ...base, state: "claimed" };
  const record = await sandboxStore.readTestOrg(id).catch(() => null);
  if (!record) return { ...base, state: "gone" };
  const setup = object(object(record.suite).setup);
  if (setup.status === "running") {
    const stale = Date.now() - Date.parse(text(setup.started_at) || entry.created_at) > SETUP_STALE_MS;
    return { ...base, state: stale ? "failed" : "building", ...(stale ? { error: "Its setup stopped with the process that ran it." } : {}) };
  }
  if (setup.status === "failed") return { ...base, state: "failed", error: text(setup.error) || "Its setup failed." };
  const { demoHistoryStatus, isStoppedRun } = await import("../development/demo-history/index.js");
  const { readStatus } = await import("../development/demo-history/status.js");
  const history = await demoHistoryStatus(String(record.org_id));
  const view = { ...base, done: history.done, total: history.total, started_at: history.started_at, finished_at: history.finished_at, age_ms: history.started_at ? Date.now() - Date.parse(history.started_at) : 0 };
  if (history.status === "running") return { ...view, state: "building" };
  // A worker a restart stopped is resumed by the Suite's sweep: still building.
  if (history.status === "failed") return isStoppedRun(await readStatus(String(record.org_id))) ? { ...view, state: "building" } : { ...view, state: "failed", error: history.error || "Its history failed." };
  if (history.status === "complete") return { ...view, state: view.age_ms > POOL_MAX_AGE_MS ? "expired" : "ready" };
  return { ...view, state: "failed", error: "It has no demo history." };
}

export async function poolStatus() {
  const doc = readDoc(await readPlatformConfiguration(CONFIG));
  const entries = await Promise.all(Object.entries(doc.entries).filter(([, entry]) => !entry.claimed_at).map(([id, entry]) => entryView(id, entry)));
  return { size: doc.size, entries };
}

/** The pool as the Suite shows it: per target, how many are ready and building, and each organization's progress. */
export async function poolSummary() {
  const [{ size, entries }, targets] = await Promise.all([poolStatus(), poolTargets().catch(() => [] as PoolTarget[])]);
  const doc = readDoc(await readPlatformConfiguration(CONFIG));
  return {
    size, enabled: !env.isProduction,
    targets: targets.map((target) => {
      const mine = entries.filter((entry) => entry.key === target.key);
      return { id: target.id, label: target.label, key: target.key, ready: mine.filter((entry) => entry.state === "ready").length, building: mine.filter((entry) => entry.state === "building").length, entries: mine };
    }),
    claimed: Object.values(doc.entries).filter((entry) => entry.claimed_at).length
  };
}

/** How many ready pool organizations match this plan, and how many are being built. */
export async function poolAvailability(plan: JsonObject) {
  if (!poolable(plan)) return null;
  const key = poolKey(plan);
  const { entries } = await poolStatus();
  const mine = entries.filter((entry) => entry.key === key);
  return { ready: mine.filter((entry) => entry.state === "ready").length, building: mine.filter((entry) => entry.state === "building").length };
}

// ---- Claim ---------------------------------------------------------------------------------------------------------------

/**
 * Takes a ready pool organization for this plan, once: the oldest ready one (it would expire first). The pool document
 * is changed under its lock and only an entry not yet claimed can be taken, so two launches never share one. Returns
 * its instance id, or "" when none is ready.
 */
export async function claimPoolOrganization(plan: JsonObject) {
  if (env.isProduction || !poolable(plan)) return "";
  const key = poolKey(plan);
  const { entries } = await poolStatus();
  const ready = entries.filter((entry) => entry.key === key && entry.state === "ready").sort((a, b) => b.age_ms - a.age_ms).map((entry) => entry.id);
  if (!ready.length) return "";
  let taken = "";
  await mutate((doc) => {
    const id = ready.find((candidate) => doc.entries[candidate] && !doc.entries[candidate]!.claimed_at);
    if (!id) return;
    doc.entries[id] = { ...doc.entries[id]!, claimed_at: new Date().toISOString(), claimed_instance: id };
    taken = id;
  });
  return taken;
}

// ---- Refill ------------------------------------------------------------------------------------------------------------

export async function setPoolSize(size: unknown) {
  const value = Number(size);
  if (!Number.isInteger(value) || value < 0 || value > MAX_POOL_SIZE) {
    const { badRequest } = await import("../platform/errors.js");
    throw badRequest("suite_pool_size", `The pool keeps 0 to ${MAX_POOL_SIZE} companies per choice.`);
  }
  await mutate((doc) => { doc.size = value; });
  return poolSummary();
}

/** Is any demo build going: a Fully set up launch still setting up, or any demo history running (pool or not)? */
async function anyBuildRunning(skip: Set<string>) {
  const { demoHistoryStatus } = await import("../development/demo-history/index.js");
  for (const record of await sandboxStore.listTestOrgs()) {
    const suite = object(record.suite);
    if (suite.layer !== "configured" || skip.has(String(record.id))) continue;
    const setup = object(suite.setup);
    if (setup.status === "running" && Date.now() - Date.parse(text(setup.started_at)) <= SETUP_STALE_MS) return String(record.org_name || record.id);
    const history = await demoHistoryStatus(String(record.org_id)).catch(() => null);
    if (history?.status === "running") return String(record.org_name || record.id);
  }
  return "";
}

export type RefillResult = { started?: string; building?: string; waiting?: string; removed: string[]; full?: boolean; busy?: boolean; disabled?: boolean };

/**
 * Keeps the pool full, one build at a time. Removes organizations that are too old, broken or gone, then, if no demo
 * build is going anywhere and a target has fewer than `size` ready or building, starts one build. Called every two
 * minutes by the Suite's sweep, after a claim, and from the Suite's Refill button. One caller at a time (a lease in the
 * pool document). `build` is for tests.
 */
export async function refillPool(options: { build?: (target: PoolTarget) => Promise<string> } = {}): Promise<RefillResult> {
  const result: RefillResult = { removed: [] };
  if (env.isProduction) return { ...result, disabled: true };
  const holder = `${hostname()}:${process.pid}:${randomUUID()}`;
  const leased = await mutate((doc) => {
    if (doc.lease && doc.lease.until > Date.now() && doc.lease.holder !== holder) return;
    doc.lease = { holder, until: Date.now() + LEASE_MS };
  });
  if (leased.lease?.holder !== holder) return { ...result, busy: true };
  try {
    // Claimed entries are kept a week (what was handed out), then forgotten.
    await mutate((doc) => { for (const [id, entry] of Object.entries(doc.entries)) if (entry.claimed_at && Date.now() - Date.parse(entry.claimed_at) > 7 * 24 * 3600_000) delete doc.entries[id]; });
    const { entries, size } = await poolStatus();
    const { deleteTestOrg } = await import("../signup-sandbox/service.js");
    for (const entry of entries.filter((item) => ["expired", "failed", "gone"].includes(item.state))) {
      if (entry.state !== "gone") await deleteTestOrg(entry.id).catch(() => null);
      await mutate((doc) => { delete doc.entries[entry.id]; });
      result.removed.push(entry.id);
    }
    const live = entries.filter((item) => item.state === "ready" || item.state === "building");
    const building = live.find((item) => item.state === "building");
    if (building) return { ...result, building: building.id };
    const targets = size > 0 ? await poolTargets() : [];
    const target = targets.find((candidate) => live.filter((item) => item.key === candidate.key).length < size);
    if (!target) return { ...result, full: true };
    const running = await anyBuildRunning(new Set());
    if (running) return { ...result, waiting: running };
    const build = options.build || (async (chosen: PoolTarget) => {
      const { launch } = await import("./service.js");
      const launched = await launch(chosen.input, { pool: { key: chosen.key, target: chosen.id }, background: true });
      return String(launched.testOrg.id);
    });
    const id = await build(target);
    await mutate((doc) => { doc.entries[id] = { key: target.key, target: target.id, created_at: new Date().toISOString() }; });
    return { ...result, started: id };
  } finally {
    await mutate((doc) => { if (doc.lease?.holder === holder) delete doc.lease; }).catch(() => null);
  }
}

/** Pool organizations not yet claimed: the Suite's lists leave them out. */
export function isUnclaimedPoolRecord(record: JsonObject) {
  const pool = object(object(record.suite).pool);
  return Object.keys(pool).length > 0 && !text(pool.claimed_at);
}
