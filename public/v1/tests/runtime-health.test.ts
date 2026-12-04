import assert from "node:assert/strict";
import test from "node:test";

import { buildApp } from "../src/app.js";
import { configDigest, createArtifactStorageProbe, readinessDatabaseMaxAgeMs, readinessFromState, type RuntimeReadiness } from "../src/runtime_health.js";

test("load-balancer liveness and readiness endpoints identify the instance", async () => {
  const app = await buildApp();
  try {
    const live = await app.inject({ method: "GET", url: "/v1/health/live" });
    assert.equal(live.statusCode, 200);
    assert.equal(live.json().ok, true);
    assert.equal(typeof live.json().instance_id, "string");

    const ready = await app.inject({ method: "GET", url: "/v1/health/ready" });
    assert.equal(ready.statusCode, 200);
    assert.equal(ready.json().state, "ready");
    assert.equal(ready.json().checks.accepting_traffic, true);
    assert.match(ready.json().config_digest, /^[0-9a-f]{16}$/);
  } finally {
    await app.close();
  }
});

// GP-208: a dev pool node built from an old image lacked the domains settings; the router compares these digests.
test("the settings digest follows which variables are set, never their values", () => {
  const base = { DOMAINS_DELIVERY_MODE: "live", OPENSRS_LIVE_API_KEY: "secret-a", V1_PORT: "3201" };
  const digest = configDigest(base);
  assert.equal(configDigest({ ...base, OPENSRS_LIVE_API_KEY: "secret-b", V1_PORT: "3202" }), digest, "values do not count");
  assert.equal(configDigest({ ...base, INVOCATION_ID: "x", JOURNAL_STREAM: "y", PWD: "/" }), digest, "per-process names do not count");
  assert.equal(configDigest({ ...base, DOMAINS_ENCRYPTION_KEY: "" }), digest, "an empty variable is not set");
  assert.notEqual(configDigest({ V1_PORT: "3201" }), digest, "a node missing settings differs");
  assert.ok(!digest.includes("secret"));
});

// FM-500: one hung Spaces request no longer makes a node not ready (and the load balancer take dev's only node out).
test("artifact storage readiness retries, and a recent answer outlasts a brief outage", async () => {
  let clock = 1_000_000;
  let failures = 0;
  const check = async () => {
    if (failures > 0) {
      failures -= 1;
      throw new Error("Request aborted");
    }
  };
  const probe = createArtifactStorageProbe(check, { attempts: 3, graceMs: 120_000, now: () => clock });

  // Never reached yet (a start preflight): retried, then failed.
  failures = 3;
  assert.deepEqual(await probe(), { ok: false, error: "Request aborted" });

  failures = 2;
  const retried = await probe();
  assert.equal(retried.ok, true);
  assert.match(retried.warning ?? "", /attempt 3 of 3/);

  // Reached a minute ago: a failed check is a warning, not a node taken out.
  clock += 60_000;
  failures = 3;
  const grace = await probe();
  assert.equal(grace.ok, true);
  assert.match(grace.warning ?? "", /did not answer \(Request aborted\); it last answered 60 s ago/);

  // Unreachable for longer than the grace period: not ready.
  clock += 61_000;
  failures = 3;
  assert.deepEqual(await probe(), { ok: false, error: "Request aborted" });
});

// Scaling audit 2026-12-04, infrastructure finding 7: saturated pools made every node fail readiness together.
test("readiness answers from process state and the deep check stays available", async () => {
  const app = await buildApp();
  try {
    const first = await app.inject({ method: "GET", url: "/v1/health/ready" });
    assert.equal(first.statusCode, 200);
    // Later answers come from state: same identity, no dependency is awaited.
    const second = await app.inject({ method: "GET", url: "/v1/health/ready" });
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().state, "ready");
    assert.equal(second.json().checks.database, true);
    assert.equal(second.json().instance_id, first.json().instance_id);
    assert.equal("pool" in second.json(), false, "pool numbers belong to the deep check");

    const deep = await app.inject({ method: "GET", url: "/v1/health/deep" });
    assert.equal(deep.statusCode, 200);
    assert.equal(deep.json().state, "ready");
    assert.equal("pool" in deep.json(), true);
  } finally {
    await app.close();
  }
});

test("the database counts as reachable while any query succeeded recently, whatever the deep check's own query did", () => {
  const checks = {
    accepting_traffic: true, database: true, data_environment: true, artifact_storage: true, cluster_database: true,
    cluster_artifact_storage: true, legacy_state: true, cluster_legacy_state: true, environment_safety: true
  };
  const deep = {
    ok: true, state: "ready", instance_id: "node", release_id: "r", config_digest: "0".repeat(16), topology: "cluster",
    database: "postgres", data_environment: "development", started_at: "", checked_at: "", checks,
    outbound_safety: { ok: true }
  } as unknown as RuntimeReadiness;
  const at = 1_000_000;
  const state = (overrides: object) => ({ draining: false, postgres: true, answeredAt: at - 1_000, now: at, maxAgeMs: 30_000, ...overrides });

  const ready = readinessFromState(deep, state({}));
  assert.equal(ready.ok, true);
  assert.equal(ready.state, "ready");
  assert.equal(ready.database_answered_ms_ago, 1_000);

  // The pool is saturated: the deep check's query timed out, but requests' queries are completing. Stay in rotation.
  const saturated = readinessFromState({ ...deep, ok: false, state: "not_ready", checks: { ...checks, database: false }, error: "PostgreSQL readiness timed out." }, state({}));
  assert.equal(saturated.ok, true);
  assert.equal(saturated.checks.database, true);
  assert.equal(saturated.error, undefined);
  assert.match(saturated.warnings?.[0] ?? "", /PostgreSQL readiness timed out/);

  // The database link is dead: nothing has completed for longer than the allowed age. Leave rotation.
  const dead = readinessFromState(deep, state({ answeredAt: at - 31_000 }));
  assert.equal(dead.ok, false);
  assert.equal(dead.state, "not_ready");
  assert.equal(dead.checks.database, false);
  assert.match(dead.error ?? "", /has not answered for 31 s/);
  assert.equal(readinessFromState(deep, state({ answeredAt: 0 })).ok, false, "never answered is not ready");

  // Draining wins, and the other dependencies still come from the deep check.
  const draining = readinessFromState(deep, state({ draining: true }));
  assert.equal(draining.ok, false);
  assert.equal(draining.state, "draining");
  assert.equal(draining.checks.accepting_traffic, false);
  assert.equal(readinessFromState({ ...deep, checks: { ...checks, artifact_storage: false }, error: "storage" }, state({})).ok, false);
  assert.equal(readinessFromState({ ...deep, checks: { ...checks, legacy_state: false } }, state({})).ok, true, "the legacy service is degraded, not unready");

  // SQLite has no pool to ask.
  assert.equal(readinessFromState(deep, state({ postgres: false, answeredAt: 0 })).ok, true);
  // One slow probe is never an outage: the age allowed is at least three probe intervals.
  assert.equal(readinessDatabaseMaxAgeMs(5_000, 10_000), 30_000);
  assert.equal(readinessDatabaseMaxAgeMs(30_000, 5_000), 30_000);
});
