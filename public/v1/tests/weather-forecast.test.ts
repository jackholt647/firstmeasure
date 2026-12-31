/**
 * The forecast (docs/architecture/weather.md, "Forecast"): what the two providers really answer becomes the days of the
 * place, whatever its clocks do; a day is held against the company's own limits; a town is asked about once; a provider
 * that is down never turns into good weather; and only the people of the company, with the switch on, are told.
 * No network: the answers are saved ones (tests/fixtures/weather-forecast.json).
 */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

const SECRET = "weather-forecast-fixture-secret", root = mkdtempSync(path.join(os.tmpdir(), "fm-forecast-"));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error",
  PLATFORM_SESSION_SECRET: SECRET, PUBLIC_BASE_URL: "https://app.example.test", CORS_ALLOWED_ORIGINS: "https://app.example.test",
  ...Object.fromEntries(["PLATFORM", "INTERNAL", "CRM", "FIRSTMEASURE", "PRICEBOOK"].map((name) => [`${name}_STORAGE_ROOT`, path.join(root, name.toLowerCase())])), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure", "index.sqlite")
});
const saved = JSON.parse(readFileSync(new URL("./fixtures/weather-forecast.json", import.meta.url), "utf8"));
const days = await import("../weather/forecast_days.js"), sources = await import("../weather/forecast_sources.js"), forecast = await import("../weather/forecast.js");
const { weatherDefaults } = await import("../weather/defaults.js"), { weatherStore } = await import("../weather/storm_store.js");
const storage = await import("../platform/storage.js"), { saveCapabilityValues } = await import("../platform/capabilities.js");

const NOW = Date.parse("2026-12-30T07:00:00Z")/* 23:00 the day before in San Francisco */, MINUTE = 60_000, HOUR = 60 * MINUTE;
const SF = { lat: 37.7214, lng: -122.4467 }, PARIS = { lat: 48.8566, lng: 2.3522 };
const limits = weatherDefaults().work_limits;
let asked: { url: string; headers: Record<string, string> }[] = [], answer: (url: string, headers: Record<string, string>) => Response | Promise<Response>;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(status === 304 ? null : JSON.stringify(body), { status, headers });
const providers = (url: string, headers: Record<string, string> = {}): Response => {
  if (url.includes("api.met.no")) return headers["If-Modified-Since"] ? json(null, 304, { expires: "Wed, 30 Dec 2026 09:30:00 GMT" }) : json(saved.met, 200, { expires: "Wed, 30 Dec 2026 07:31:00 GMT", "last-modified": "Wed, 30 Dec 2026 06:40:14 GMT" });
  if (url.includes("/points/")) return Number(url.split(",").at(-1)) > -60 ? json(saved.outside, 404) : json(saved.point);
  return json(url.includes("/alerts/") ? saved.alerts : saved.grid);
};
sources.setForecastFetch(async (url, init) => { asked.push({ url, headers: init.headers }); return answer(url, init.headers); });
const count = (part: string) => asked.filter((one) => one.url.includes(part)).length;

let app: any;
before(async () => {
  app = (await import("fastify")).default();
  await app.register((await import("../weather/api.js")).registerWeatherApi, { prefix: "/v1/weather" });
  await app.register((await import("../platform/publication/api.js")).registerPublicationApi, { prefix: "/v1/publication" });
  await app.ready();
});
beforeEach(async () => { asked = []; answer = providers; forecast.forgetForecastRests(); await weatherStore().exec("DELETE FROM weather_forecasts"); });
after(async () => { sources.setForecastFetch(null); await app?.close(); await weatherStore().close(); await closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => undefined); });

const read = (place: { lat: number; lng: number }, now = NOW, range = {}) => forecast.forecastAt("org_none", [{ id: "a", ...place }], range, { limits, now });

test("the weather service's answer becomes San Francisco's days, in local working hours", async () => {
  const { places: [place], attribution, partial } = await read(SF);
  assert.deepEqual([place!.time_zone, attribution, partial], ["America/Los_Angeles", "", undefined]);
  const [today, tomorrow] = place!.days;
  assert.equal(today!.date, "2026-12-29", "07:00 UTC on the 30th is still the evening before there");
  assert.equal(tomorrow!.date, "2026-12-30");
  assert.equal(tomorrow!.condition, "rain");
  assert.ok(tomorrow!.rain_chance! >= 95 && tomorrow!.high_f! > 50 && tomorrow!.high_f! < 65 && tomorrow!.rain_in! > 0.3, JSON.stringify(tomorrow));
  assert.deepEqual(tomorrow!.limits.map((one) => one.id), ["rain", "wind"]);
  assert.equal(tomorrow!.limits[0]!.reason, `Rain ${tomorrow!.rain_chance}%`);
  assert.deepEqual(tomorrow!.limits[1], { id: "wind", reason: `Gusts ${tomorrow!.gust_mph} mph`, metric: "gust_mph", value: tomorrow!.gust_mph });
  const events = tomorrow!.alerts.map((one) => one.event);
  assert.ok(events.includes("High Wind Warning") && !events.some((one) => /surf/i.test(one)), "warnings about the land, not the water");
  assert.equal(tomorrow!.hours!.length, 24);
  assert.deepEqual(place!.days.map((day) => !!day.hours).slice(0, 3), [true, true, false]);
  assert.ok(place!.days.length >= 7 && place!.days.length <= 9);
  for (const day of place!.days) assert.ok(day.condition === null || (days.CONDITIONS as readonly string[]).includes(day.condition));
});

test("elsewhere MET Norway's does: a credit, no chance of rain, and rain still warns by how much falls", async () => {
  const { places: [place], attribution } = await read(PARIS);
  assert.match(attribution, /MET Norway/);
  assert.equal(place!.days.length >= 8, true);
  assert.ok(place!.days.every((day) => day.rain_chance === null && day.gust_mph === null && day.alerts.length === 0));
  const wet = place!.days.find((day) => day.rain_in! >= 0.1)!;
  assert.deepEqual(wet.limits.find((one) => one.id === "rain"), { id: "rain", reason: `Rain ${wet.rain_in} in`, metric: "rain_in", value: wet.rain_in });
  assert.equal(place!.days.filter((day) => day.rain_in! < 0.1).some((day) => day.limits.some((one) => one.id === "rain")), false);
});

test("a day is the place's own, also on the days its clocks change", () => {
  const zone = "America/Chicago", hour = (at: number) => ({ at, temp: 50, rain_chance: 0, rain: 0, wind: 5, gust: 5, sky: 0 });
  for (const [from, date, length] of [["2026-03-07T06:00:00Z", "2026-03-08", 23], ["2026-10-31T05:00:00Z", "2026-11-01", 25]] as const) {
    const start = Date.parse(from), hours = Array.from({ length: 80 }, (_, index) => hour(start + index * HOUR));
    // The first and last working hour, and the hours just outside them.
    const mark = (local: number, chance: number) => { const found = hours.find((one) => { const at = days.localHour(one.at, zone); return at.date === date && at.hour === local; })!; found.rain_chance = chance; };
    mark(5, 90); mark(6, 10); mark(17, 20); mark(18, 80);
    const [day] = days.forecastDays({ hours, alerts: [], zone, from: date, until: date, now: start, limits });
    assert.deepEqual([day!.rain_chance, day!.night.rain_chance], [20, 80], date);
    assert.equal(day!.hours!.length, length);
    const before = days.forecastDays({ hours, alerts: [], zone, from: days.nextDate(date, -1), until: date, now: start, limits })[0]!;
    assert.equal(before.night.rain_chance, 90, "the small hours are the night of the day before");
  }
  const evening = Array.from({ length: 30 }, (_, index) => ({ ...hour(Date.parse("2026-06-02T00:00:00Z") + index * HOUR), temp: 35 }));
  const [night] = days.forecastDays({ hours: evening, alerts: [], zone, from: "2026-06-01", until: "2026-06-01", now: evening[0]!.at, limits });
  assert.deepEqual([night!.high_f, night!.rain_chance, night!.limits, night!.night.condition], [null, null, [], "clear"], "first read in the evening, a day has no high to be too cold");
  const short = Array.from({ length: 30 }, (_, index) => hour(Date.parse("2026-06-01T05:00:00Z") + index * HOUR));
  assert.deepEqual(days.forecastDays({ hours: short, alerts: [], zone, from: "2026-06-01", until: "2026-06-05", now: short[0]!.at, limits }).map((day) => day.date), ["2026-06-01"], "a day only its morning is known of is left out");
});

test("a limit is reached at its value, says why, and a value nobody gave reaches nothing", () => {
  const day = { condition: "clear" as const, high_f: 40, low_f: 20, rain_chance: 50, rain_in: 0, wind_mph: 10, gust_mph: 29 };
  assert.deepEqual(days.limitsReached(day, limits).map((one) => one.reason), ["Rain 50%", "High 40°"]);
  assert.deepEqual(days.limitsReached({ ...day, condition: "snow", rain_chance: 60, high_f: 41 }, limits).map((one) => one.reason), ["Snow 60%"]);
  assert.deepEqual(days.limitsReached({ ...day, rain_chance: null, rain_in: null, high_f: null, gust_mph: null }, limits), []);
  assert.deepEqual(days.limitsReached(day, limits.map((one) => ({ ...one, on: false }))), []);
});

test("a hundred jobs in one town are a handful of questions, about a place and nobody", async () => {
  const jobs = Array.from({ length: 100 }, (_, index) => ({ id: `job${index}`, lat: SF.lat + (index % 10) * 0.005, lng: SF.lng + Math.floor(index / 10) * 0.005 }));
  const first = await forecast.forecastAt("org_none", jobs, {}, { limits, now: NOW });
  assert.equal(first.places.length, 100);
  assert.ok(asked.length <= 12, `${asked.length} questions`);
  for (const { url, headers } of asked) {
    assert.match(url, /^https:\/\/api\.weather\.gov\/(points\/-?\d+\.\d\d,-?\d+\.\d\d|alerts\/active\?point=-?\d+\.\d\d,-?\d+\.\d\d|gridpoints\/[A-Z]+\/\d+,\d+)$/);
    assert.deepEqual([headers["User-Agent"], Object.keys(headers).sort()], ["FirstMateWeather/1.0", ["Accept", "User-Agent"]]);
  }
  const before = asked.length;
  await Promise.all([read(SF, NOW + 5 * MINUTE), read(SF, NOW + 5 * MINUTE)]);
  assert.equal(asked.length, before, "kept");
  await Promise.all([read(SF, NOW + 15 * MINUTE), read(SF, NOW + 15 * MINUTE)]);
  assert.deepEqual([asked.length - before, count("/points/")], [1, before / 3], "warnings again after ten minutes, once for two people");
  await read(SF, NOW + 61 * MINUTE);
  assert.equal(asked.length - before, 3, "the hours again after an hour, and never again where the place is");
  // MET Norway says how long its answer holds, and is asked only whether it changed.
  await read(PARIS); await read(PARIS, NOW + 30 * MINUTE);
  assert.equal(count("api.met.no"), 1);
  const [held] = (await read(PARIS, NOW + 40 * MINUTE)).places;
  assert.equal(asked.at(-1)!.headers["If-Modified-Since"], "Wed, 30 Dec 2026 06:40:14 GMT");
  assert.ok(held!.days.length >= 8, "nothing changed: the same answer");
});

test("a provider that is down: the last good answer with its time, then nothing, never good weather", async () => {
  const good = await read(SF);
  answer = () => json({}, 503);
  const down = await read(SF, NOW + 3 * HOUR), tried = asked.length;
  assert.equal(down.updated_at, good.updated_at);
  assert.ok(down.places[0]!.days.length >= 7);
  await read(SF, NOW + 3 * HOUR + 1000);
  assert.equal(asked.length, tried, "left alone for a minute");
  assert.deepEqual((await read(SF, NOW + 25 * HOUR)).places, [], "yesterday's forecast is not told as today's");
  assert.deepEqual((await read({ lat: 40, lng: -100 }, NOW)).places, [], "a place nobody told about is left out");
  // Only the warnings fail: the hours are still new.
  forecast.forgetForecastRests();
  answer = (url, headers) => url.includes("/alerts/") ? json({}, 500) : providers(url, headers);
  const half = await read(SF, NOW + 26 * HOUR);
  assert.equal(half.updated_at, new Date(NOW + 26 * HOUR).toISOString());
});

test("today stays whole while it passes", async () => {
  const noon = Date.parse("2026-12-30T20:00:00Z"), late = Date.parse("2026-12-31T03:00:00Z");
  const high = (await read(SF, noon)).places[0]!.days[0]!.high_f;
  const from = (value: string) => Date.parse(value.split("/")[0]!) >= late;
  answer = (url, headers) => url.includes("/gridpoints/") ? json({ properties: Object.fromEntries(Object.entries(saved.grid.properties as Record<string, any>).map(([name, layer]) => [name, { ...layer, values: layer.values.filter((one: any) => from(one.validTime)) }])) }) : providers(url, headers);
  const evening = (await read(SF, late)).places[0]!.days[0]!;
  assert.deepEqual([evening.date, evening.high_f], ["2026-12-30", high]);
});

// ---- Who is told -------------------------------------------------------------------------------------------------------

const cookieFor = (id: string) => `fm_platform_session=${id}.${createHmac("sha256", SECRET).update(id).digest("base64url")}`;
async function company(label: string, on: boolean, level = "owner") {
  const orgId = String((await storage.createOrganization({ name: `${label} roofing`, timezone: "America/Chicago" })).id), email = `${label}-${randomUUID()}@example.test`, userId = `${label}_user`;
  const identity = await storage.createIdentity({ email, name: label, memberships: [{ organization_id: orgId, user_id: userId }] });
  await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id, email, name: label, status: "active", org_permissions: { level, items: {} } } });
  const session = await storage.createAuthSession({ identity_id: identity.id, organization_id: orgId, user_id: userId, role: level });
  await saveCapabilityValues(orgId, { "platform.expanded_access": true, "platform.scheduling": true, ...(on ? { "weather.forecast": true } : {}) });
  const send = (method: string, url: string, payload?: unknown, signed = true) => app.inject({ method, url, payload, headers: signed ? { cookie: cookieFor(session.sessionId), "x-platform-csrf": String(session.session.csrf_token) } : {} });
  return { orgId, send, ask: (places: unknown[], org = orgId, signed = true) => send("POST", `/v1/weather/organizations/${org}/forecast`, { places }, signed),
    data: (name: string, args = {}) => send("POST", `/v1/publication/organizations/${orgId}/data/read`, { provider: "weather", export: name, target: { scope: "organization", organizationId: orgId }, args }),
    act: (input: unknown) => send("POST", `/v1/publication/organizations/${orgId}/actions/invoke`, { action: "weather.work_limits.save", target: { scope: "organization", organizationId: orgId }, input, idempotencyKey: randomUUID() }) };
}
const job = async (orgId: string, data: Record<string, unknown>) => String((await storage.upsertDocument(orgId, "projects", { id: `p_${randomUUID().slice(0, 8)}`, data })).id);

test("only its own people, with the switch on, and never a project they may not see", async () => {
  const mine = await company("mine", true), other = await company("other", true), off = await company("off", false);
  const project = await job(mine.orgId, { title: "Roof", address: "1 Main St", ...SF }), theirs = await job(other.orgId, { title: "Roof", address: "2 Main St", ...SF }), nowhere = await job(mine.orgId, { title: "No address yet" });
  assert.equal((await mine.ask([{ id: "a", ...SF }], mine.orgId, false)).statusCode, 401);
  const refused = await off.ask([{ id: "a", ...SF }]);
  assert.deepEqual([refused.statusCode, refused.json().error], [403, "weather_disabled"]);
  assert.equal((await other.ask([{ id: "a", ...SF }], mine.orgId)).statusCode, 403);
  const before = asked.length;
  assert.equal(before, 0, "nobody asked a provider for any of them");
  // The clock here is the real one, so the saved forecast may be long past: the places say who was answered.
  const seen = await mine.ask([{ id: "one", project_id: project }, { id: "two", project_id: theirs }, { id: "three", project_id: nowhere }, { id: "four", ...SF }]);
  assert.equal(seen.statusCode, 200, seen.body);
  assert.deepEqual(seen.json().places.map((place: any) => place.id), ["one", "four"]);
  assert.equal((await mine.ask([])).statusCode, 400);
  assert.equal((await mine.ask(Array.from({ length: 101 }, (_, index) => ({ id: String(index), ...SF })))).statusCode, 400);

  const published = await mine.data("forecast", { project_ids: [project, theirs] });
  assert.equal(published.statusCode, 200, published.body);
  assert.deepEqual((published.json().result ?? published.json()).value.places.map((place: any) => place.id), [project]);
  const none = (await off.data("work_limits")).json();
  assert.notEqual((none.result ?? none).status, "ready", "off: not published either");
});

test("a company's limits: only what it changed is kept, and putting one back forgets the change", async () => {
  const mine = await company("limits", true);
  const value = async (response: any) => { assert.equal(response.statusCode, 200, response.body); const body = response.json(); return (body.result ?? body).value ?? body.value; };
  const named = (rows: any[], id: string) => rows.find((one) => one.id === id);
  const start = (await value(await mine.data("work_limits"))).limits;
  assert.deepEqual([named(start, "wind").value, named(start, "wind").changed, named(start, "rain").on], [30, false, true]);
  const saved = await mine.act({ limits: { wind: { value: 25 }, cold: { on: false } } });
  assert.equal(saved.statusCode, 200, saved.body);
  await mine.act({ limits: { rain: { value: 40 } } });
  const { workLimits, weatherSettings } = await import("../weather/forecast_limits.js");
  assert.deepEqual((await weatherSettings(mine.orgId)).work_limits, { wind: { value: 25 }, cold: { on: false }, rain: { value: 40 } });
  assert.deepEqual((await workLimits(mine.orgId)).map((one) => [one.id, one.value, one.on]), [["rain", 40, true], ["wind", 25, true], ["cold", 40, false], ["heat", 100, true]]);
  await mine.act({ limits: { wind: null, cold: { on: true } } });
  assert.deepEqual((await weatherSettings(mine.orgId)).work_limits, { rain: { value: 40 } });
  assert.equal((await mine.act({ limits: { gale: { on: true } } })).statusCode, 400);
  assert.equal((await mine.act({ limits: { rain: { value: 900 } } })).statusCode, 400);
  // A kind of work may have its own, on top of the company's.
  await storage.saveBranchModule(mine.orgId, "default", "weather", { data: { work_limits: { rain: { value: 40 } }, limit_sets: [{ id: "coating", name: "Coatings", work_limits: { cold: { value: 50 } } }] } }, { replace: true });
  assert.deepEqual((await workLimits(mine.orgId, "coating")).map((one) => one.value), [40, 30, 50, 100]);
  await mine.act({ reset: true });
  assert.deepEqual([(await weatherSettings(mine.orgId)).work_limits, (await weatherSettings(mine.orgId)).limit_sets.length], [{}, 1]);
  const member = await company("member", true, "member");
  assert.equal((await member.act({ limits: { wind: { value: 25 } } })).statusCode, 403, "needs Manage company settings");
});

test("an automation on a schedule and an outside agent read the same forecast; off, neither does", async () => {
  const mine = await company("rule", true), project = await job(mine.orgId, { title: "Roof", address: "1 Main St", ...SF });
  await saveCapabilityValues(mine.orgId, { "apps.notifications": true });
  (await import("../work/automations/builtins.js")).registerBuiltinWorkAutomations();
  const { saveAutomationRules } = await import("../work/rules.js"), engine = await import("../work/engine.js"), { getWorkDatabase } = await import("../work/storage.js");
  const target = { scope: "organization", organizationId: "$organization" }, any = { type: "object" };
  const program = {
    id: "rain", mode: "command", policy: "live", inputs: {}, inputSchema: any, outputSchema: any,
    source: `const { places } = await api.data.read("forecast"); await api.actions.invoke("tell", { notification_id: "rain", title: "Rain check", body: places.map(p => p.id).join(","), target_user_ids: ["rule_user"] }); return { outputs: { places: places.length } };`,
    bindings: {
      forecast: { kind: "data", policy: "live", source: { provider: "weather", export: "forecast", target, args: { project_ids: [project] } } },
      tell: { kind: "action", policy: "live", action: { action: "notification.create.v1", target } }
    }
  };
  await saveAutomationRules(mine.orgId, "default", { rules: [{ id: "rain", title: "Rain check", schedule: { cron: "0 17 * * *" }, automation: "scope.code.run.v1", input: program }] }, { authorUserId: "rule_user" });
  const fire = async (key: string) => {
    await engine.emitWorkEvent({ organization_id: mine.orgId, branch_id: "default", type: "time.cron", idempotency_key: key, payload: { rule_id: "rain", cron: "0 17 * * *" } } as never);
    await engine.drainWorkEvents();
    return (await getWorkDatabase().prepare("SELECT status FROM work_automation_executions WHERE organization_id=? ORDER BY created_at").all(mine.orgId) as { status: string }[]).map((row) => row.status);
  };
  assert.deepEqual(await fire("one"), ["succeeded"]);
  const told = async () => (await storage.listDocuments(mine.orgId, "notifications" as never) as any[]).filter((row) => row.data.title === "Rain check").map((row) => row.data.body);
  assert.deepEqual(await told(), [project]);

  const { clientPublicationContext } = await import("../platform/publication/context.js"), { readPublishedData } = await import("../platform/publication/providers.js"), { backgroundAuthContext } = await import("../platform/auth.js");
  const outside = async () => readPublishedData(clientPublicationContext(await backgroundAuthContext(mine.orgId, "rule_user"), { connectionId: "key", scope: "read" }), { provider: "weather", export: "forecast", target: { scope: "project", organizationId: mine.orgId, projectId: project } } as never) as Promise<any>;
  const seen = await outside();
  assert.deepEqual([seen.status, seen.value.places[0].id], ["ready", project]);

  const { howTosFor } = await import("../agents/how-tos/index.js"), recipe = async () => (await howTosFor(mine.orgId)).some((entry) => entry.id === "check_the_forecast");
  assert.equal(await recipe(), true);
  await saveCapabilityValues(mine.orgId, { "weather.forecast": false });
  assert.equal((await outside()).status, "denied");
  assert.equal(await recipe(), false);
  assert.equal((await fire("two"))[1] === "succeeded", false);
  assert.deepEqual(await told(), [project]);
});
