import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const root = await mkdtemp(path.join(tmpdir(), "property-country-cache-"));
Object.assign(process.env, {
  FIRSTMATE_ENV: "test", NODE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development",
  FIRSTMEASURE_STORAGE_ROOT: root, PROVIDER_KEYS_PATH: path.join(root, "no-provider-keys.json"),
  FIRSTMEASURE_DATABASE_MODE: process.env.TEST_POSTGRES_URL ? "postgres" : "sqlite",
  DATABASE_URL: process.env.TEST_POSTGRES_URL || "", DATABASE_POOL_URL: "", DATABASE_ADMIN_URL: "",
  DATABASE_CA_CERT_PATH: "", POSTGRES_POOL_MAX: "1", GOOGLE_MAPS_API_KEY: "fixture"
});
const { cachedPropertyCountry } = await import("../commerce/property-country-cache.js");
const { resolveReportPropertyCountry } = await import("../commerce/property-market.js");
const { env } = await import("../src/config/env.js");
const key = (suffix: string) => `${root}:${suffix}`;

function worker(location: string, calls: string, mode = "resolve") {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./fixtures/property-country-cache-worker.ts", import.meta.url)), location, calls, mode], {
      env: process.env, stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("error", reject);
    child.on("exit", code => code === 0 ? resolve() : reject(new Error(output)));
  });
}

test("concurrent requests share one verification; time and pricing refreshes never expire a country", async () => {
  let calls = 0;
  const lookup = async () => { calls++; await new Promise(resolve => setTimeout(resolve, 20)); return "US"; };
  assert.deepEqual(await Promise.all(Array.from({ length: 30 }, () => cachedPropertyCountry(key("same"), lookup))), Array(30).fill("US"));
  assert.equal(calls, 1);
  const originalNow = Date.now;
  try {
    Date.now = () => originalNow() + 365 * 86400_000;
    assert.equal(await cachedPropertyCountry(key("same"), lookup), "US");
    assert.equal(calls, 1);
  } finally { Date.now = originalNow; }
  assert.equal(await cachedPropertyCountry(key("changed"), async () => { calls++; return "FR"; }), "FR");
  assert.equal(calls, 2);
});

test("separate workers coordinate cold misses and a restarted worker reuses durable country", async () => {
  const calls = path.join(root, "provider-calls.txt");
  await Promise.all(Array.from({ length: 6 }, () => worker(key("cluster"), calls)));
  assert.equal(await readFile(calls, "utf8"), "lookup\n");
  await worker(key("cluster"), calls, "cached-only");
  assert.equal(await readFile(calls, "utf8"), "lookup\n");
});

test("provider failures and invalid countries are not saved and a later verification can recover", async () => {
  await assert.rejects(cachedPropertyCountry(key("failure"), async () => { throw new Error("provider unavailable"); }), /provider unavailable/);
  await assert.rejects(cachedPropertyCountry(key("failure"), async () => "XX"), { code: "property_country_unavailable" });
  assert.equal(await cachedPropertyCountry(key("failure"), async () => "GB"), "GB");
});

test("an expired worker lease is recovered without holding a database transaction during the provider call", async () => {
  const { openSqlStore } = await import("../platform/sql_store.js");
  const db = openSqlStore({ id: "country-cache-test-inspection", filename: path.join(root, "property_countries.sqlite"), initialize: async () => {} });
  try {
    const location = key("abandoned");
    const hash = createHash("sha256").update(`v1:${env.dataEnvironment}:${location}`).digest("hex");
    await db.prepare("INSERT INTO commerce_property_countries(cache_key,lease_owner,lease_until) VALUES(?,?,?)")
      .run(hash, "crashed-worker", Date.now() - 1);
    assert.equal(await cachedPropertyCountry(location, async () => {
      // This must succeed with POSTGRES_POOL_MAX=1; the provider callback must
      // not be monopolizing the one connection or retaining an uncommitted lease.
      const row = await db.prepare("SELECT lease_owner FROM commerce_property_countries WHERE cache_key=?").get(hash);
      assert.ok(row?.lease_owner && row.lease_owner !== "crashed-worker");
      return "US";
    }), "US");
  } finally { await db.close(); }
});

test("Azure fallback is reused, coordinate changes reverify, and caller country/address cannot poison coordinate results", async () => {
  const originalFetch = globalThis.fetch, originalKey = env.azureMapsSubscriptionKey;
  Object.assign(env, { azureMapsSubscriptionKey: "fixture-azure" });
  let google = 0, azure = 0;
  try {
    globalThis.fetch = (async input => {
      const url = new URL(String(input));
      if (url.hostname === "maps.googleapis.com") { google++; return new Response(JSON.stringify({ status: "REQUEST_DENIED" })); }
      assert.equal(url.hostname, "atlas.microsoft.com"); azure++;
      const country = url.searchParams.get("coordinates")?.startsWith("2.35,") ? "FR" : "CA";
      return new Response(JSON.stringify({ features: [{ properties: { address: { countryRegion: { ISO: country } } } }] }));
    }) as typeof fetch;
    const input = { lat: 48.8512345, lng: 2.35, country: "US", address: "spoofed address" };
    assert.equal(await resolveReportPropertyCountry(input), "FR");
    assert.equal(await resolveReportPropertyCountry({ ...input, address: "changed text", report_property_country: "US" }), "FR");
    assert.deepEqual([google, azure], [1, 1]);
    await assert.rejects(resolveReportPropertyCountry({ pins: [input, { lat: 49.2812345, lng: -123.12 }] }), { code: "property_market_mismatch" });
    assert.deepEqual([google, azure], [2, 2]);
    assert.equal(await resolveReportPropertyCountry({ address: key("Address A") }), "CA");
    assert.equal(await resolveReportPropertyCountry({ address: `  ${key("ADDRESS A")}  ` }), "CA");
    assert.deepEqual([google, azure], [3, 3]);
    assert.equal(await resolveReportPropertyCountry({ address: key("Address B") }), "CA");
    assert.deepEqual([google, azure], [4, 4]);
  } finally { globalThis.fetch = originalFetch; Object.assign(env, { azureMapsSubscriptionKey: originalKey }); }
});
