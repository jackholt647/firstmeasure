/**
 * Storms in Canvassing (docs/architecture/canvassing.md, "Storms"): the doors a storm hit, largest hail first, for the
 * map's API and the assistant alike; nobody is told hail about a home that asked not to be knocked; and with the company's
 * storms off there is nothing to ask. No network: one round storm is made up.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { seedNewOrganizationAppFlags } from "./helpers/config-library.js";
import { closePlatformFixtureStores, enableExpandedPlatformFixture, nextTestPhone } from "./helpers/platform-fixture.js";

const root = mkdtempSync(path.join(os.tmpdir(), "fm-canvassing-storms-"));
Object.assign(process.env, {
  NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", V1_LOG_LEVEL: "error", WEATHER_INGEST: "0", PLATFORM_STORAGE_ROOT: path.join(root, "platform"), CANVASSING_STORAGE_ROOT: path.join(root, "canvassing"),
  CRM_STORAGE_ROOT: path.join(root, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure", "index.sqlite"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook")
});
let app: any, orgId = "", cookie = "", csrf = "", day = "";
const ask = async (method: string, url: string, payload?: unknown) => {
  const response = await app.inject({ method, url, payload, headers: { cookie, ...(method === "GET" ? {} : { "x-platform-csrf": csrf }) } });
  for (const value of [response.headers["set-cookie"] || []].flat()) {
    const [pair] = value.split(";"), [name] = pair!.split("=");
    cookie = [...cookie.split("; ").filter((part) => part && !part.startsWith(`${name}=`)), pair].join("; ");
    if (name === "fm_platform_session_csrf") csrf = decodeURIComponent(pair!.slice(name.length + 1));
  }
  return { status: response.statusCode, body: JSON.parse(response.body || "null") };
};
const flags = async (weather: object) => (await import("../platform/storage.js")).saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true }, canvassing: { app: true }, weather } } }, { replace: false });

before(async () => {
  await seedNewOrganizationAppFlags({ canvassing: { app: true } });
  app = await (await import("../src/app.js")).buildApp();
  await app.ready();
  const suffix = Date.now().toString(36);
  const made = await ask("POST", "/v1/platform/auth/register", { phone: nextTestPhone(), email: `storms-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner", company: "Storm Test Co", organization_id: `org_storms_${suffix}` });
  orgId = made.body.organization.id;
  await enableExpandedPlatformFixture(orgId);
  const grid = await import("../weather/grid.js"), store = await import("../weather/storm_store.js"), ingest = await import("../weather/ingest.js");
  day = ingest.addDays(ingest.stormDayOf(Date.now()), -20);
  // Two inches over Fort Worth, less by the mile, nothing a fifth of a degree out.
  const side = 300, packed = Buffer.alloc(side * side * 2);
  for (let y = 0; y < side; y += 1) for (let x = 0; x < side; x += 1) packed.writeUInt16LE(Math.round(Math.max(0, 2 * (1 - Math.hypot(34 - (y + 0.5) / 100 - 32.7, -99 + (x + 0.5) / 100 + 97.4) / 0.2)) * 254) + 30, (y * side + x) * 2);
  const tiles = grid.tilesFromRaster(grid.rasterFromGrid({ product: "MESH_Max_1440min_00.50", key: "", observed_at: "", width: side, height: side, lat1: 33.995, lon1: -98.995, lat2: 0, lon2: 0, di: 0.01, dj: 0.01, scanMode: 0, referenceValue: -30, binaryScale: 0, decimalScale: 1, bitsPerValue: 16, data: packed } as never));
  await store.saveHailDay({ day, state: "final", source: "test", at: new Date().toISOString(), tiles });
});
after(async () => {
  await app?.close();
  await (await import("../weather/storm_store.js")).weatherStore().close();
  await (await import("../canvassing/store.js")).closeCanvassingStore();
  await closePlatformFixtureStores();
});

test("the doors a storm hit, largest hail first, for the map and the assistant; off, there is nothing to ask", async () => {
  const base = `/v1/canvassing/organizations/${orgId}`, box = "bbox=32.4,-97.8,33,-97";
  const knock = async (address: string, lat: number, lng: number, outcome = "not_home") => (await ask("POST", `${base}/knocks`, { door: { lat, lng, address }, outcome_id: outcome, idempotency_key: address })).body.door.id as string;
  const edge = await knock("1 Edge St", 32.7, -97.32), middle = await knock("2 Middle St", 32.7, -97.4), away = await knock("3 Away St", 32.45, -97.75), never = await knock("4 Never St", 32.701, -97.4, "do_not_knock");
  const off = await ask("GET", `${base}/doors?${box}&storm=${day}`);
  assert.deepEqual([off.status, off.body.error], [403, "weather_disabled"]);

  await flags({ storms: true });
  const hit = await ask("GET", `${base}/doors?${box}&storm=${day}`);
  assert.deepEqual(hit.body.doors.map((door: any) => door.id), [middle, edge], "largest first; the far door and the one not to be knocked are left out");
  assert.ok(Math.abs(hit.body.doors[0].hail_in - 2) < 0.12 && Math.abs(hit.body.doors[1].hail_in - 1.2) < 0.08);
  assert.equal(hit.body.doors[0].hail_day, day);
  assert.deepEqual((await ask("GET", `${base}/doors?${box}&storm=all&min_in=1.5`)).body.doors.map((door: any) => door.id), [middle]);
  assert.equal((await ask("GET", `${base}/doors?${box}&storm=yesterday`)).status, 400);
  const plain = await ask("GET", `${base}/doors?${box}`);
  assert.equal(plain.body.doors.length, 4);
  assert.ok(plain.body.doors.every((door: any) => !("hail_in" in door)) && [away, never].every((id) => plain.body.doors.some((door: any) => door.id === id)));
  const page = await ask("POST", `/v1/weather/organizations/${orgId}/storms/history`, { points: [{ id: "middle", lat: 32.7, lng: -97.4 }], from: day, until: day });
  assert.equal(page.body.places[0].worst.hail_in, hit.body.doors[0].hail_in, "the door's own history says the same");

  const read = await ask("POST", `/v1/publication/organizations/${orgId}/data/read`, { provider: "canvassing", export: "doors", target: { scope: "organization", organizationId: orgId }, args: { storm: day, min_in: 1.5 } });
  assert.equal(read.status, 200, JSON.stringify(read.body).slice(0, 300));
  assert.deepEqual((read.body.value ?? read.body.result?.value).map((door: any) => [door.id, door.hail_day]), [[middle, day]], "the assistant asks the same thing");
});
