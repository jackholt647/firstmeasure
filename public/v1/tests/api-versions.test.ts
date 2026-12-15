import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * The stable-API guarantee (docs/architecture/api-access.md, "Versions and deprecation"). Fails when a stable
 * operation version changes incompatibly, disappears before its sunset, or is missing from the committed snapshot.
 * After an intended, compatible change (or a new stable operation, a deprecation, a retirement after sunset):
 *
 *   UPDATE_API_VERSIONS=1 node --experimental-sqlite --import tsx --test --test-force-exit tests/api-versions.test.ts
 *
 * rewrites api-access/catalog.lock.json and appends to api-access/changelog.json. It refuses incompatible changes:
 * those need a new version of the operation instead.
 */
const root = await mkdtemp(path.join(os.tmpdir(), "api-versions-"));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite",
  PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PLATFORM_SESSION_SECRET: "isolated-api-versions-secret", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure.sqlite"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"), CRM_STORAGE_ROOT: path.join(root, "crm"),
  PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error"
});
after(async () => { await rm(root, { recursive: true, force: true }).catch(() => {}); });

const here = path.dirname(fileURLToPath(import.meta.url));
const lockPath = path.join(here, "..", "api-access", "catalog.lock.json");
const changelogPath = path.join(here, "..", "api-access", "changelog.json");

const { initializePublication } = await import("../platform/publication/bootstrap.js");
const { listActions, registerAction, describeAction } = await import("../platform/publication/actions.js");
const { listDataProviders, registerDataProvider, describeDataProvider } = await import("../platform/publication/providers.js");
const { normalizeLifecycle, isSunset } = await import("../platform/publication/lifecycle.js");
const lock = await import("../api-access/catalog-lock.js");
const versions = await import("../api-access/versions.js");

initializePublication();
// Captured before the probes below register anything of their own.
const registeredActions = listActions();
const registeredProviders = listDataProviders();
const today = new Date().toISOString().slice(0, 10);

test("every stable operation is in the snapshot, unchanged or changed compatibly, and none vanished before its sunset", () => {
  const current = lock.stableOperations(registeredActions, registeredProviders);
  const committed: import("../api-access/catalog-lock.js").CatalogLock = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, "utf8")) : { about: lock.LOCK_ABOUT, operations: {} };
  const { entries, problems } = lock.changesBetween(committed, current, today);
  if (process.env.UPDATE_API_VERSIONS === "1") {
    assert.deepEqual(problems, [], "These changes would break callers of a stable version and were not written. Publish a new version of the operation instead.");
    writeFileSync(lockPath, `${JSON.stringify({ about: lock.LOCK_ABOUT, operations: current }, null, 2)}\n`);
    if (entries.length || !existsSync(changelogPath)) {
      const changelog: import("../api-access/catalog-lock.js").Changelog = existsSync(changelogPath) ? JSON.parse(readFileSync(changelogPath, "utf8")) : { about: lock.CHANGELOG_ABOUT, entries: [] };
      writeFileSync(changelogPath, `${JSON.stringify({ about: lock.CHANGELOG_ABOUT, entries: [...changelog.entries, ...entries] }, null, 2)}\n`);
    }
    return;
  }
  assert.deepEqual(problems, [], "A stable API version changed incompatibly or disappeared before its sunset. Keep the old version and publish a new one (docs/architecture/api-access.md, Versions and deprecation).");
  assert.deepEqual(entries.map((entry) => `${entry.change} ${entry.kind}:${entry.operation}@${entry.version}`), [],
    "The stable catalog differs from api-access/catalog.lock.json. If intended, rerun with UPDATE_API_VERSIONS=1 and commit the snapshot and changelog.");
});

test("the changelog is well formed and only grows by date", () => {
  if (!existsSync(changelogPath)) return;
  const changelog = JSON.parse(readFileSync(changelogPath, "utf8")) as import("../api-access/catalog-lock.js").Changelog;
  let last = "";
  for (const entry of changelog.entries) {
    assert.match(entry.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(entry.date >= last, `changelog entries are in date order (${entry.operation})`);
    assert.ok(["added", "changed", "deprecated", "removed"].includes(entry.change));
    last = entry.date;
  }
});

test("a deprecated operation names a replacement that exists", () => {
  for (const action of registeredActions) {
    const replacement = action.lifecycle.deprecated?.replacement;
    if (!replacement) continue;
    const [id, version] = replacement.includes("@") ? replacement.split("@") as [string, string] : [action.id, replacement];
    assert.ok(describeAction(id, version), `${action.id}@${action.version} is replaced by ${replacement}, which is not registered`);
  }
  for (const provider of registeredProviders) for (const [name, entry] of Object.entries(provider.exports)) {
    const replacement = (entry as { lifecycle?: import("../platform/publication/contracts.js").Lifecycle }).lifecycle?.deprecated?.replacement;
    if (!replacement) continue;
    const [id, version] = replacement.includes("@") ? replacement.split("@") as [string, string] : [`${provider.id}.${name}`, replacement];
    const dot = id.lastIndexOf(".");
    assert.ok(describeDataProvider(id.slice(0, dot), version)?.exports[id.slice(dot + 1)], `${provider.id}.${name}@${provider.version} is replaced by ${replacement}, which is not registered`);
  }
});

test("the starter set is stable and everything is described with a lifecycle", () => {
  assert.equal(describeAction("company-profile.save")?.lifecycle.stability, "stable");
  assert.equal((describeDataProvider("company-profile")?.exports.profile as { lifecycle?: { stability: string } }).lifecycle?.stability, "stable");
  for (const action of registeredActions) assert.ok(action.lifecycle && ["beta", "stable"].includes(action.lifecycle.stability), `${action.id} has a lifecycle`);
  for (const provider of registeredProviders) for (const [name, entry] of Object.entries(provider.exports)) assert.ok((entry as { lifecycle?: unknown }).lifecycle, `${provider.id}.${name} has a lifecycle`);
});

test("lifecycle rules: ISO dates, sunset after since, six months for a stable version", () => {
  assert.deepEqual(normalizeLifecycle("x", undefined, undefined), { stability: "beta" });
  assert.throws(() => normalizeLifecycle("x", "stable", { since: "2026-12-01", sunset: "2027-05-31" }), /at least 6 months/);
  assert.doesNotThrow(() => normalizeLifecycle("x", "stable", { since: "2026-12-01", sunset: "2027-06-01" }));
  assert.doesNotThrow(() => normalizeLifecycle("x", "beta", { since: "2026-12-01", sunset: "2026-12-15" }));
  assert.throws(() => normalizeLifecycle("x", "beta", { since: "12/01/2026", sunset: "2027-06-01" }), /ISO date/);
  assert.throws(() => normalizeLifecycle("x", "beta", { since: "2026-12-01", sunset: "2026-11-01" }), /after/);
  const lifecycle = { stability: "stable" as const, deprecated: { since: "2026-01-01", sunset: "2026-07-01" } };
  assert.equal(isSunset(lifecycle, new Date("2026-07-01T23:00:00Z")), false, "the sunset day itself still works");
  assert.equal(isSunset(lifecycle, new Date("2026-07-02T00:00:00Z")), true);
});

const base = (patch: Partial<import("../api-access/catalog-lock.js").LockedOperation> = {}): import("../api-access/catalog-lock.js").LockedOperation => ({
  kind: "action", id: "probe.save", version: "1", effect: "write",
  input_schema: { type: "object", required: ["name"], properties: { name: { type: "string", maxLength: 80 }, kind: { enum: ["a", "b"] }, count: { type: "integer" } }, additionalProperties: false },
  output_schema: { type: "object", required: ["id", "name"], properties: { id: { type: "string" }, name: { type: "string" }, status: { enum: ["open", "closed"] } } },
  ...patch
});
const breaks = (after: ReturnType<typeof base>) => lock.compareLocked(base(), after).breaking;

test("compatibility rules: what breaks a caller and what does not", () => {
  const input = base().input_schema as Record<string, any>, output = base().output_schema as Record<string, any>;
  // Compatible: a new optional input, a wider input type or enum, a new output field or enum value, a looser limit.
  const additive = base({
    input_schema: { ...input, properties: { ...input.properties, note: { type: "string" }, kind: { enum: ["a", "b", "c"] }, count: { type: "number" }, name: { type: "string", maxLength: 200 } } },
    output_schema: { ...output, properties: { ...output.properties, created_at: { type: "string" }, status: { enum: ["open", "closed", "archived"] } } }
  });
  assert.deepEqual(breaks(additive), []);
  assert.equal(lock.compareLocked(base(), additive).changed, true);
  // Documentation is not contract.
  assert.equal(lock.compareLocked(base(), lock.lockAction({ id: "probe.save", version: "1", effect: "write", inputSchema: { ...input, description: "Reworded" }, outputSchema: output, lifecycle: { stability: "stable" } } as never)).breaking.length, 0);

  const { kind: _kind, ...withoutKind } = input.properties;
  assert.match(breaks(base({ input_schema: { ...input, properties: withoutKind } })).join(), /input\.kind: removed/);
  assert.match(breaks(base({ input_schema: { ...input, required: ["name", "count"] } })).join(), /input\.count: newly required/);
  assert.match(breaks(base({ input_schema: { ...input, properties: { ...input.properties, kind: { enum: ["a"] } } } })).join(), /input\.kind: enum narrowed/);
  assert.match(breaks(base({ input_schema: { ...input, properties: { ...input.properties, count: { type: "string" } } } })).join(), /input\.count: no longer accepts type integer/);
  assert.match(breaks(base({ input_schema: { ...input, properties: { ...input.properties, name: { type: "string", maxLength: 40 } } } })).join(), /maxLength lowered/);
  const { status: _status, ...withoutStatus } = output.properties;
  assert.match(breaks(base({ output_schema: { ...output, properties: withoutStatus } })).join(), /output\.status: removed/);
  assert.match(breaks(base({ output_schema: { ...output, required: ["id"] } })).join(), /output\.name: no longer always present/);
  assert.match(breaks(base({ output_schema: { ...output, properties: { ...output.properties, name: { type: ["string", "null"] } } } })).join(), /output\.name: may now be null/);
  assert.match(breaks(base({ output_schema: { ...output, properties: { ...output.properties, name: { type: "string", "x-fm-sensitive": true } } } })).join(), /newly sensitive/);
  assert.match(breaks(base({ effect: "external" })).join(), /effect changed/);
});

test("snapshot rewrites record additions, deprecations and retirements, and refuse early removals", () => {
  const locked = { about: "", operations: { [lock.lockKey("action", "probe.save", "1")]: base() } };
  assert.deepEqual(lock.changesBetween(locked, {}, "2026-12-14").problems.length, 1, "a stable version may not vanish before its sunset");
  const deprecated = base({ deprecated: { since: "2026-01-01", sunset: "2026-07-01", replacement: "probe.save@2" } });
  const later = lock.changesBetween(locked, { [lock.lockKey("action", "probe.save", "1")]: deprecated }, "2026-01-01");
  assert.deepEqual(later.entries.map((entry) => entry.change), ["deprecated"]);
  const retired = lock.changesBetween({ about: "", operations: { [lock.lockKey("action", "probe.save", "1")]: deprecated } }, {}, "2026-07-02");
  assert.deepEqual([retired.entries.map((entry) => entry.change), retired.problems], [["removed"], []]);
  const added = lock.changesBetween({ about: "", operations: {} }, { [lock.lockKey("action", "probe.save", "1")]: base() }, "2026-12-14");
  assert.deepEqual(added.entries.map((entry) => entry.change), ["added"]);
});

test("the API picks the newest stable version, keeps pinned deprecated versions working with a warning, and refuses after sunset", () => {
  const probe = (version: string, extra: Record<string, unknown>) => registerAction({
    id: "zz-api-versions.probe", version, implementation: `probe-${version}`, domain: "test", description: "Probe.", inputSchema: { type: "object" }, outputSchema: { type: "object" },
    effect: "read", executionKinds: ["api"], idempotency: "none", policy: { scopes: ["organization"], permissions: [] }, execute: () => ({}), ...extra
  });
  probe("1", { stability: "stable", deprecated: { since: "2026-01-01", sunset: "2099-01-01", replacement: "2" } });
  probe("2", { stability: "stable" });
  probe("3", {});
  probe("4", { stability: "stable", deprecated: { since: "2020-01-01", sunset: "2020-07-01" } });
  probe("10", {});
  // In-app callers keep today's default: the newest registered version.
  assert.equal(describeAction("zz-api-versions.probe")?.version, "10");
  // An unpinned connection gets the newest stable version not past its sunset.
  assert.equal(versions.apiActionVersion("zz-api-versions.probe")?.version, "2");
  const pinned = versions.apiActionVersion("zz-api-versions.probe", "1")!;
  assert.equal(pinned.version, "1");
  const warning = versions.deprecationWarning("action", pinned.id, pinned.version, pinned.lifecycle)!;
  assert.equal(warning.sunset, "2099-01-01");
  const headers = versions.deprecationHeaders([warning]);
  assert.equal(headers.Deprecation, `@${Date.parse("2026-01-01T00:00:00Z") / 1000}`);
  assert.equal(headers.Sunset, new Date("2099-01-02T00:00:00Z").toUTCString());
  assert.match(headers.Link!, /operations\/action\/zz-api-versions\.probe\?version=2>; rel="successor-version"/);
  assert.equal(versions.apiActionVersion("zz-api-versions.probe", "3")?.lifecycle.stability, "beta");
  assert.throws(() => versions.apiActionVersion("zz-api-versions.probe", "4"), (error: any) => error.code === "api_version_sunset" && error.statusCode === 410);
  assert.equal(versions.apiActionVersion("zz-api-versions.probe", "99"), null);
  assert.ok(versions.apiActions().some((action) => action.id === "zz-api-versions.probe" && action.version === "2"));

  // Without any stable version, the default (newest) one.
  registerAction({ id: "zz-api-versions.beta", version: "1", implementation: "b1", domain: "test", description: "Probe.", inputSchema: { type: "object" }, outputSchema: { type: "object" },
    effect: "read", executionKinds: ["api"], idempotency: "none", policy: { scopes: ["organization"], permissions: [] }, execute: () => ({}) });
  registerAction({ id: "zz-api-versions.beta", version: "2", implementation: "b2", domain: "test", description: "Probe.", inputSchema: { type: "object" }, outputSchema: { type: "object" },
    effect: "read", executionKinds: ["api"], idempotency: "none", policy: { scopes: ["organization"], permissions: [] }, execute: () => ({}) });
  assert.equal(versions.apiActionVersion("zz-api-versions.beta")?.version, "2");

  // Data exports follow the same rule per export.
  const exportOf = (stability?: "stable") => ({ description: "Probe.", schema: { type: "object" }, schemaVersion: "1", access: { scopes: ["organization" as const], permissions: [] }, ...(stability ? { stability } : {}), read: async () => ({ value: {} }) });
  registerDataProvider({ id: "zz-api-versions-data", version: "1", apps: [], exports: { thing: exportOf("stable") } });
  registerDataProvider({ id: "zz-api-versions-data", version: "2", apps: [], exports: { thing: exportOf() } });
  assert.equal(describeDataProvider("zz-api-versions-data")?.version, "2", "in-app readers keep the newest");
  assert.equal(versions.apiExportVersion("zz-api-versions-data", "thing")?.version, "1");
  assert.equal(versions.apiExportVersion("zz-api-versions-data", "thing", "2")?.lifecycle.stability, "beta");
});
