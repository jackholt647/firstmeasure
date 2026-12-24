import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

// Closed 8 PM December 24 to 8 AM December 26, 2026, Pacific: standard orders are taken and timed from the
// reopening, nothing is expedited or charged for a rush, and it starts and ends by itself.
const BEFORE = Date.parse("2026-12-24T19:59:00-08:00"), DURING = Date.parse("2026-12-24T20:00:00-08:00");
const LAST = Date.parse("2026-12-26T07:59:00-08:00"), AFTER = Date.parse("2026-12-26T08:00:00-08:00");

test("the Christmas closure refuses rush, keeps standard and ends by itself", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fm-closure-"));
  const keys = path.join(root, "keys.json"); await writeFile(keys, JSON.stringify({ application: { internal_api_secret: "isolated-closure-test" } }));
  Object.assign(process.env, { FIRSTMATE_ENV: "test", NODE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "sqlite", DATABASE_URL: "", PROVIDER_KEYS_PATH: keys, GOOGLE_MAPS_API_KEY: "closure-country-fixture", FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_ENABLED: "0" });
  for (const name of ["FIRSTMEASURE", "PLATFORM", "INTERNAL", "CRM", "PRICEBOOK", "MESSAGING", "CHANNELS", "CALLS", "CANVASSING", "WEATHER", "CODE_REPORT"]) process.env[name + "_STORAGE_ROOT"] = path.join(root, name.toLowerCase());
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any) => new Response(JSON.stringify(String(input).includes("/geocode/") ? { status: "OK", results: [{ address_components: [{ types: ["country"], short_name: "US" }] }] } : {}), { status: String(input).includes("/geocode/") ? 200 : 503 })) as typeof fetch;
  mock.timers.enable({ apis: ["Date"], now: BEFORE });
  const { buildApp } = await import("../src/app.js");
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  const { saveGlobal, readGlobal } = await import("../platform/storage.js");
  const { readManifest } = await import("../firstmeasure/storage.js");
  const { buildReportExpediteOptions } = await import("../firstmeasure/expedite.js");
  const { exteriorQuote } = await import("../firstmeasure/exteriors.js");
  const { assertReportPricingRevision } = await import("../firstmeasure/pricing.js");
  const app = await buildApp(); await app.ready();
  try {
    const register = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: { email: "closure@test.example", name: "Closure Test", password: "Local-only-test-123!", phone: "+15550103782" } });
    assert.equal(register.statusCode, 201, register.body);
    const cookie = String(register.headers["set-cookie"]).match(/fm_platform_session=[^;,]+/)![0];
    const session = (await app.inject({ method: "GET", url: "/v1/platform/auth/session", headers: { cookie } })).json();
    const orgId = session.membership.organization_id, headers = { cookie, "x-platform-csrf": session.csrf_token };
    const action = (name: string, fields: any = {}) => app.inject({ method: "POST", url: "/v1/platform/portal-action", headers, payload: { action: name, ...fields } });
    await saveCapabilityValues(orgId, { "firstmeasure.exteriors": true, "firstmeasure.report_expedite_options": true });
    await saveGlobal(orgId, { data: { credits_balance: 100 } });
    const balance = async () => Number((await readGlobal(orgId)).data.credits_balance);
    const body = { address: "123 Fictional Test Lane", project_type: "residential", report_mode: "full", pins: JSON.stringify([{ lat: 47.6, lng: -122.3 }]), report_pricing_revision: 0, commercial_pricing_revision: 0 };
    const order = (key: string) => action("queue", { ...body, report_expedite_option: key });
    const offered = async () => { const r = await app.inject({ method: "GET", url: "/v1/firstmeasure/report-expedite-options?project_type=residential&address=123%20Fictional%20Test%20Lane&lat=47.6&lng=-122.3", headers }); assert.equal(r.statusCode, 200, r.body); return r.json(); };

    // One minute before closing: everything is on sale.
    assert.deepEqual((await offered()).options.map((o: any) => o.key), ["standard_3_6", "rush_under_1", "rush_1_3"]);
    assert.equal((await offered()).ordering_closed, false);
    const early = await order("standard_3_6"); assert.equal(early.json().success, true, early.body);
    const rushed = await order("rush_1_3"); assert.equal(rushed.json().success, true, rushed.body);
    const rushedDue = (await readManifest(rushed.json().folder)).report_due_window_end;

    // From 8 PM: standard only, timed from the reopening; every rush is refused and nothing is charged.
    for (const at of [DURING, LAST]) {
      mock.timers.setTime(at);
      const now = await offered(); assert.equal(now.ordering_closed, true); assert.deepEqual(now.options.map((o: any) => o.key), ["standard_3_6"]);
      assert.equal(now.options[0].due_window_start, new Date(AFTER + 240 * 60_000).toISOString());
      const spent = await balance();
      for (const key of ["rush_1_3", "rush_under_1", "rush_1_2"]) {
        const refused = await order(key); assert.equal(refused.statusCode, 409, refused.body); assert.match(refused.body, /closed for Christmas/);
        assert.throws(() => assertReportPricingRevision({ report_expedite_option: key }), /closed for Christmas/);
      }
      const upgrade = await action("expedite_queued_report", { project_id: early.json().folder, report_expedite_option: "rush_1_3", report_pricing_revision: 0, commercial_pricing_revision: 0 });
      assert.equal(upgrade.statusCode, 409, upgrade.body); assert.match(upgrade.body, /closed for Christmas/);
      assert.equal(await balance(), spent, "a refused rush costs nothing");
      const standard = await order("standard_3_6"); assert.equal(standard.json().success, true, standard.body); assert.equal(await balance(), spent - 7);
      const manifest = await readManifest(standard.json().folder);
      assert.equal(manifest.report_expedite_option, "standard_3_6");
      assert.ok(Date.parse(String(manifest.report_due_window_end)) >= AFTER + 240 * 60_000);
      const exterior = (await action("exteriors_quote", { project_type: "residential", structure_count: 1 })).json();
      assert.equal(exterior.ordering_closed, true);
      assert.equal(exterior.options.find((o: any) => o.key === "exteriors_standard").deadline, new Date(AFTER + 720 * 60_000).toISOString());
      // A rush sold before closing keeps the option and time it was sold with.
      assert.equal((await readManifest(rushed.json().folder)).report_due_window_end, rushedDue);
      assert.ok(buildReportExpediteOptions({ now: new Date(at) }).options.some((o) => o.key === "rush_1_3"));
    }

    // 8 AM Saturday: back on sale with no one doing anything.
    mock.timers.setTime(AFTER);
    assert.equal((await offered()).ordering_closed, false); assert.equal((await offered()).options.length, 3);
    assert.equal(exteriorQuote().ordering_closed, false);
    const back = await order("rush_1_3"); assert.equal(back.json().success, true, back.body);
  } finally { await app.close(); mock.timers.reset(); globalThis.fetch = originalFetch; await rm(root, { recursive: true, force: true }); }
});
