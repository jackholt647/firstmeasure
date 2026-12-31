/**
 * Who is told about a storm (docs/architecture/weather.md, "Alerts"), and what is published about it: a branch with
 * damaging hail on its own doors, territories or past customers hears once, a growing storm once more, and nobody else
 * at all; the reads respect who may see what; off, none of it exists. No network: the storms are made up.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

const root = mkdtempSync(path.join(os.tmpdir(), "fm-weather-alerts-"));
Object.assign(process.env, {
  NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", V1_LOG_LEVEL: "error", WEATHER_INGEST: "0", PLATFORM_STORAGE_ROOT: path.join(root, "platform"), CANVASSING_STORAGE_ROOT: path.join(root, "canvassing"),
  CRM_STORAGE_ROOT: path.join(root, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure", "index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook")
});
const orgId = "org_storm_alerts", owner = "owner";
let ctx: any, alerts: typeof import("../weather/alerts.js"), grid: typeof import("../weather/grid.js"), store: typeof import("../weather/storm_store.js"), ingest: typeof import("../weather/ingest.js"), storage: typeof import("../platform/storage.js");
let now = 0, today = "", yesterday = "";
const flags = async (org: string, storms: boolean) => (await import("../platform/capabilities.js")).saveCapabilityValues(org, { "apps.notifications": true, "canvassing.app": true, "weather.storms": storms });
/** A round storm: `peak` inches in the middle, nothing a fifth of a degree out. */
const N = 34, W = -99, SIDE = 300;
async function storm(day: string, peak: number, state: "live" | "final", at = { lat: 32.7, lng: -97.4 }) {
  const packed = Buffer.alloc(SIDE * SIDE * 2);
  for (let y = 0; y < SIDE; y += 1) for (let x = 0; x < SIDE; x += 1) packed.writeUInt16LE(Math.round(Math.max(0, peak * (1 - Math.hypot(N - (y + 0.5) / 100 - at.lat, W + (x + 0.5) / 100 - at.lng) / 0.2)) * 254) + 30, (y * SIDE + x) * 2);
  const tiles = grid.tilesFromRaster(grid.rasterFromGrid({ product: "MESH_Max_1440min_00.50", key: "", observed_at: "", width: SIDE, height: SIDE, lat1: N - 0.005, lon1: W + 0.005, lat2: 0, lon2: 0, di: 0.01, dj: 0.01, scanMode: 0, referenceValue: -30, binaryScale: 0, decimalScale: 1, bitsPerValue: 16, data: packed } as never));
  await store.saveHailDay({ day, state, source: "test", at: new Date(now).toISOString(), tiles });
}
const events = async (org = orgId) => ((await (await import("../work/storage.js")).getWorkDatabase().prepare("SELECT * FROM work_events WHERE organization_id=? AND type='weather.storm.hit' ORDER BY created_at, id").all(org)) as any[])
  .map((row) => ({ branch: String(row.branch_id), ...JSON.parse(String(row.payload_json)) }));
const notices = async (org = orgId) => (await storage.listDocuments(org, "notifications" as never)).map((row: any) => row.data).filter((note: any) => String(note.id).startsWith("storm_"));
const door = async (id: string, address: string, lat: number, lng: number, never = 0) => (await import("../canvassing/store.js")).canvassingStore()
  .prepare("INSERT INTO canvassing_doors (organization_id,id,branch_id,lat,lng,address,address_key,do_not_knock,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(orgId, id, "default", lat, lng, address, id, never, new Date(now).toISOString(), new Date(now).toISOString());
const sold = async (id: string, data: object) => storage.upsertDocument(orgId, "projects", { id, data: { id, title: `Roof ${id}`, branch_id: "default", won_at: "2026-01-10T12:00:00.000Z", ...data } } as never);
/** Names and phones on a project come from its contacts. */
const customer = async (name: string, phone: string, projects: string[]) => {
  const records = await import("../contacts/records.js"), made = await records.createContact(orgId, { name, ...(phone ? { phone } : {}) } as never);
  for (const id of projects) await records.setProjectContactLinks(orgId, id, [{ contact_id: made.id, primary: true } as never]);
  await records.refreshProjections(orgId, projects as never);
};
const reader = async (permissions?: string[]) => (await import("../platform/publication/context.js")).userPublicationContext(permissions ? { ...ctx, permissions: new Set(permissions) } : ctx, { mode: "evaluate" }) as any;
const read = async (id: string, args: object = {}, by?: any) => (await import("../platform/publication/providers.js")).readPublishedData(by || await reader(), { provider: "weather", export: id.split(".")[1]!, target: { scope: "organization", organizationId: orgId }, args } as any) as Promise<any>;
const value = (answer: any) => { assert.equal(answer.status, "ready", JSON.stringify(answer).slice(0, 400)); return answer.value; };

before(async () => {
  [alerts, grid, store, ingest, storage] = await Promise.all([import("../weather/alerts.js"), import("../weather/grid.js"), import("../weather/storm_store.js"), import("../weather/ingest.js"), import("../platform/storage.js")]) as any;
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  (await import("../work/automations/builtins.js")).registerBuiltinWorkAutomations();
  now = Date.now(); today = ingest.stormDayOf(now); yesterday = ingest.addDays(today, -1);
  await storage.createOrganization({ id: orgId, name: "Storm Test Co" });
  await enableExpandedPlatformFixture(orgId);
  await flags(orgId, true);
  for (const [id, role] of [[owner, "sales_appointments"], ["rep", "canvasser"], ["boss", ""]] as const) {
    const identity = await storage.createIdentity({ email: `${id}@example.test`, name: id });
    await storage.addIdentityMembership(String(identity.id), orgId, id, id === owner ? "owner" : "user");
    await storage.upsertDocument(orgId, "users", { id, data: { name: id, identity_id: identity.id, status: "active", roles: role ? [role] : [], org_permissions: { level: id === owner ? "owner" : "user", items: id === "boss" ? { manage_canvassing: true, view_projects: true } : {} } } } as never);
  }
  ctx = await (await import("../platform/auth.js")).backgroundAuthContext(orgId, owner);
  await door("middle", "1 Middle St, Fort Worth, TX 76107, USA", 32.7, -97.4);
  await door("near", "2 Near St, Fort Worth, TX 76107, USA", 32.7, -97.36);
  await door("away", "3 Away St, Weatherford, TX 76086, USA", 32.45, -97.75);
  await door("never", "4 Never St, Fort Worth, TX 76107, USA", 32.701, -97.4, 1);
  await sold("sold_near", { lat: 32.71, lng: -97.41, address: "5 Sold St, Fort Worth, TX" });
  await sold("sold_again", { lat: 32.71, lng: -97.41, address: "5 Sold St, Fort Worth, TX", won_at: "2026-02-10T12:00:00.000Z" });
  // Most projects have their point only in the measurement.
  await sold("sold_measured", { address: "6 Report St, Fort Worth, TX", measurement_project: { raw: { lat: 32.72, lng: -97.38 } } });
  await customer("Ann Sold", "+18175550101", ["sold_near", "sold_again"]);
  await customer("Bo Report", "", ["sold_measured"]);
  await storage.upsertDocument(orgId, "projects", { id: "just_a_lead", data: { id: "just_a_lead", title: "Lead", branch_id: "default", lat: 32.7, lng: -97.4 } } as never);
});
after(async () => {
  await store.weatherStore().close();
  await (await import("../canvassing/store.js")).closeCanvassingStore();
  await closePlatformFixtureStores();
});

test("small hail, an old day and a company with storms off tell nobody", async () => {
  await storm(yesterday, 0.9, "final");
  assert.deepEqual(await alerts.tellStorms({ now }), { days: 1, companies: 0, told: 0 }, "under an inch nobody's places are even read");
  await storm(ingest.addDays(today, -30), 3, "final");
  await storm(ingest.addDays(today, -2), 3, "final");
  assert.equal((await alerts.tellStorms({ now })).told, 0, "history loading, and a day that began more than 48 hours ago");
  await flags(orgId, false);
  await storm(yesterday, 1.2, "final");
  assert.deepEqual(await alerts.tellStorms({ now }), { days: 1, companies: 0, told: 0 });
  await flags(orgId, true);
  assert.deepEqual(await events(), []);
});

test("a storm still going tells once, once more when it grew by half, and the finished day never again", async () => {
  await storm(today, 1.2, "live");
  assert.equal((await alerts.tellStorms({ now })).told, 1);
  const [first] = await events();
  assert.deepEqual([first.day, first.branch, first.doors_hit, first.customers_hit, first.place, first.live, first.times_told], [today, "default", 1, 2, "Fort Worth, TX", true, 1], "one door in an inch or more, two houses though one was roofed twice, nobody's do-not-knock");
  assert.ok(Math.abs(first.peak_in - 1.16) < 0.06, String(first.peak_in));
  assert.match(first.headline, /^Fort Worth, TX: hail about 1\.\d in$/);
  assert.equal(first.summary, "1 door, 2 past customers");
  assert.equal((await alerts.tellStorms({ now })).days, 0, "the same picture is not looked at twice");
  await storm(today, 1.6, "live");
  assert.equal((await alerts.tellStorms({ now })).told, 0, "a little more is not news");
  await storm(today, 2.1, "live");
  assert.equal((await alerts.tellStorms({ now })).told, 1);
  await storm(today, 3.4, "live");
  assert.equal((await alerts.tellStorms({ now })).told, 0, "twice is all");
  await storm(today, 4.8, "final");
  assert.equal((await alerts.tellStorms({ now })).told, 0);
  const told = await events();
  assert.equal(told.length, 2);
  assert.deepEqual([told[1].times_told, told[1].before_in, told[1].doors_hit], [2, first.peak_in, 2]);
  assert.match(told[1].headline, /^Fort Worth, TX: hail now about 2\.\d in$/);
});

test("the notice goes to whoever manages canvassing and opens the storm; a changed rule is kept while storms are off", async () => {
  const notes = await notices();
  assert.equal(notes.length, 2);
  assert.deepEqual(notes[0].frontend_action, { kind: "open_portal_tab", tab: "canvassing", storm: today });
  assert.ok(notes[0].target_user_ids.length && notes.every((note: any) => !note.broadcast), "named people, never everybody");
  assert.match(notes.map((note: any) => note.title).join("|"), /hail about/);
  const { notificationStore } = await import("../platform/notifications/store.js");
  const audience = JSON.parse(String((await notificationStore().prepare("SELECT audience_json FROM notification_occurrences WHERE organization_id=? AND note_json LIKE '%\"storm_%' LIMIT 1").get(orgId) as any).audience_json));
  assert.deepEqual([...audience].sort(), ["boss", owner], "by what they may do, not by what their role is called: the owner here is only a salesperson by role");

  const rules = await import("../work/rules.js"), id = "platform_tell_storm_hit";
  const on = await rules.readAutomationRules(orgId), rule = on.rules.find((row) => row.id === id)!;
  assert.ok(rule.title && rule.description);
  const { evaluateConditions } = await import("../work/conditions.js"), fires = (manager_ids: string[]) => evaluateConditions(rule.conditions, { event: { payload: { peak_in: 1.6, manager_ids } }, payload: { peak_in: 1.6, manager_ids } } as never);
  assert.deepEqual([fires(["boss"]), fires([])], [true, false], "with nobody to tell it does not fire: an empty audience would be everybody");
  await rules.saveAutomationRules(orgId, "default", { expected_revision: on.revision, rules: on.rules.map((row) => row.id === id ? { ...row, conditions: { match: "all", rules: [{ field: "payload.peak_in", operator: "greater_or_equal", value: 2 }] } } : row) });
  await flags(orgId, false);
  const off = await rules.readAutomationRules(orgId);
  assert.ok(!off.rules.some((row) => row.id === id), "off, the rule is not there");
  await rules.saveAutomationRules(orgId, "default", { expected_revision: off.revision, rules: off.rules });
  await flags(orgId, true);
  const back = (await rules.readAutomationRules(orgId)).rules.find((row) => row.id === id) as any;
  assert.equal(back.conditions.rules[0].value, 2, "what they changed is still theirs");
});

test("each branch hears about its own places only", async () => {
  const territory = async (name: string, branch: string, lat: number, lng: number, kind = "turf") => {
    const { canvassingStore } = await import("../canvassing/store.js"), at = new Date(now).toISOString(), d = 0.02;
    await canvassingStore().prepare("INSERT INTO canvassing_territories (organization_id,id,branch_id,kind,name,polygon_json,min_lat,min_lng,max_lat,max_lng,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(orgId, name.toLowerCase(), branch, kind, name, JSON.stringify([[lat - d, lng - d], [lat - d, lng + d], [lat + d, lng + d], [lat + d, lng - d]]), lat - d, lng - d, lat + d, lng + d, at, at);
  };
  await territory("Westside", "west", 32.7, -98.4); await territory("Nowhere", "west", 33.6, -98.4); await territory("Keepout", "west", 32.7, -98.4, "no_knock");
  await storm(yesterday, 1.8, "final", { lat: 32.7, lng: -98.4 });
  assert.equal((await alerts.tellStorms({ now })).told, 1);
  const last = (await events()).at(-1)!;
  assert.deepEqual([last.branch, last.day, last.doors_hit, last.customers_hit, last.territories], ["west", yesterday, 0, 0, [{ id: "westside", name: "Westside" }]]);
  assert.equal(last.summary, "Westside");
});

test("published: the company's storms, an area's, a house's, and the customers hit", async () => {
  (await import("../weather/storms.js")).forgetStorms();
  const company = value(await read("weather.storms"));
  assert.deepEqual(company.storms.map((row: any) => [row.day, row.doors_hit, row.customers_hit]).slice(0, 2), [[today, 2, 2], [yesterday, 0, 0]]);
  const { area: hit } = company.storms[0];
  assert.ok(hit.south < hit.north && hit.west < hit.east, "the storm map opens on what was hit");
  const one = value(await read("weather.storms", { day: today, outline: true, min_in: 2 })).storms[0];
  assert.ok(one.outlines[0].polygon.length > 3 && one.outlines[0].square_miles > 5);
  const ask = async () => value(await read("weather.storms", { day: today, outline: true })).storms[0], whole = await ask();
  assert.ok(whole.outlines[0].square_miles > 10 && whole.to_knock.square_miles <= 10 && whole.to_knock.square_miles > 1 && whole.to_knock.min_in > 1, JSON.stringify({ ...whole.to_knock, whole: whole.outlines[0].square_miles, polygon: 0 }));
  assert.deepEqual((await ask()).to_knock, whole.to_knock, "the patch that was offered is the patch a yes gets");
  const area = value(await read("weather.storms", { lat: 32.7, lng: -98.4, miles: 5 }));
  assert.deepEqual([area.storms[0].day, area.storms[0].square_miles > 0], [yesterday, true]);
  assert.ok(area.area.south < 32.7 && area.area.north > 32.7, "an area that was named comes back as its box");
  assert.notEqual((await read("weather.storms", { outline: true })).status, "ready");

  const house = value(await read("weather.house_history", { project_id: "sold_measured" }));
  assert.equal(house.places[0].address, "6 Report St, Fort Worth, TX");
  assert.equal(house.places[0].largest.day, today);
  const { setProjectGeocoder } = await import("../projects/location.js");
  setProjectGeocoder(async () => ({ status: "found", lat: 32.71, lng: -97.41 }));
  const address = value(await read("weather.house_history", { address: "5 Sold St, Fort Worth, TX" }));
  setProjectGeocoder(null);

  const customers = value(await read("weather.customers_hit", { day: today }));
  assert.deepEqual([customers.total, customers.with_phone, customers.past_customers], [2, 1, 2]);
  assert.deepEqual(customers.customers.map((row: any) => [row.name, row.project_id, row.has_phone, row.jobs]), [["Ann Sold", "sold_again", true, 2], ["Bo Report", "sold_measured", false, 1]]);
  assert.equal(customers.customers[0].hail_in, address.places[0].largest.hail_in, "the house's own history says the same");
  assert.ok(!JSON.stringify(customers).includes("5550101"), "whether there is a phone, not the number");
  await sold("sold_measured", { address: "6 Report St, Fort Worth, TX", won_at: new Date(now + 3 * 86_400_000).toISOString(), measurement_project: { raw: { lat: 32.72, lng: -97.38 } } });
  assert.equal(value(await read("weather.customers_hit", { day: today })).total, 1, "hail before the job was sold fell on the old roof");
  assert.equal(value(await read("weather.storms", { day: today })).storms[0].customers_hit, 1, "and the storm counts the same customers");
});

test("published reads stop at what the person may see", async () => {
  const blind = await reader(["manage_canvassing"]);
  assert.equal(value(await read("weather.storms", { day: today }, blind)).storms[0].customers_hit, 0, "customers are counted only for someone who may see projects");
  assert.notEqual((await read("weather.customers_hit", {}, blind)).status, "ready");
  assert.notEqual((await read("weather.house_history", { project_id: "sold_near" }, blind)).status, "ready");
  assert.notEqual((await read("weather.house_history", { contact_id: "x" }, blind)).status, "ready");
});

test("off means gone: the reads, the event, the how-to, the questions", async () => {
  const { eventsTurnedOff } = await import("../work/events-off.js"), { howTosFor } = await import("../agents/how-tos/index.js"), { platformAgentInstructionsFor } = await import("../agents/platform_tools.js");
  const { notificationSourceCatalog } = await import("../platform/notification_catalog.js"), { tabFaqs } = await import("../guided-experiences/registry.js"), { questionsFor } = await import("../guided-experiences/service.js");
  (await import("../guided-experiences/sources.js")).ensureGuidedSources();
  const seen = async () => ({
    event: !(await eventsTurnedOff(orgId)).has("weather.storm.hit"),
    how_to: (await howTosFor(orgId)).some((entry) => entry.id === "work_hail_storm"), prompt: (await platformAgentInstructionsFor(orgId)).includes("work_hail_storm"),
    notification: JSON.stringify(await notificationSourceCatalog(orgId)).includes("weather.storm.hit"),
    // Other apps add questions to these tabs: only the ones about storms are ours.
    questions: (await Promise.all(["portal.canvassing", "portal.crm"].map((tab) => questionsFor(tabFaqs(tab)!, ctx, {} as never, new Set())))).flat().filter((question) => /storm|hail/i.test(JSON.stringify(question))).length
  });
  assert.deepEqual(await seen(), { event: true, how_to: true, prompt: true, notification: true, questions: 4 });
  await flags(orgId, false);
  assert.deepEqual(await seen(), { event: false, how_to: false, prompt: false, notification: false, questions: 0 });
  for (const id of ["weather.storms", "weather.house_history", "weather.customers_hit"]) {
    const answer = await read(id, id === "weather.house_history" ? { lat: 32.7, lng: -97.4 } : {});
    assert.notEqual(answer.status, "ready", `${id} refuses`);
  }
  await flags(orgId, true);
});
