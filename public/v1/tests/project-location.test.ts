import assert from "node:assert/strict";
import test, { after, before, beforeEach } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// A project's address is looked up once on the server and its point stored on the project
// (projects/location.ts), so the projects map places it at once: on save, again only when the
// address changes, never over a point someone else wrote, and the worker sweep fills in the rest.

let root = "";
let storage: typeof import("../platform/storage.js");
let location: typeof import("../projects/location.js");
const org = "project_location_test";
let calls: string[] = [];
let answer: (address: string) => import("../projects/location.js").GeocodeResult = () => ({ status: "found", lat: 39.1, lng: -84.5 });

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "project-location-"));
  process.env.PLATFORM_STORAGE_ROOT = root;
  if (process.env.TEST_POSTGRES_URL) Object.assign(process.env, { FIRSTMATE_ENV: "test", FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: process.env.TEST_POSTGRES_URL, POSTGRES_POOL_MAX: "1", POSTGRES_AUTO_MIGRATE: "false", FIRSTMEASURE_ARTIFACT_STORAGE: "local" });
  storage = await import("../platform/storage.js");
  location = await import("../projects/location.js");
  await storage.createOrganization({ id: org, name: "Project location test" });
});

beforeEach(() => {
  calls = [];
  answer = () => ({ status: "found", lat: 39.1, lng: -84.5 });
  location.setProjectGeocoder(async (address) => { calls.push(address); return answer(address); });
});

after(async () => {
  location.setProjectGeocoder(null);
  try { const { closeSqlStoresForTests } = await import("../platform/sql_store.js"); await closeSqlStoresForTests(); } catch {}
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
});

const dataOf = async (id: string) => (await storage.readDocument(org, "projects", id)).data as Record<string, any>;
const save = async (id: string, data: Record<string, unknown>) => {
  await storage.upsertDocument(org, "projects", { id, data });
  await location.projectLocationsIdle();
};

test("saving a project with only an address stores its point, looked up once", async () => {
  await save("p_new", { title: "New", address: "9850 Pondside Ct, Cincinnati, OH" });
  const data = await dataOf("p_new");
  assert.equal(data.lat, 39.1);
  assert.equal(data.lng, -84.5);
  assert.equal(data.location_lookup.status, "found");
  assert.deepEqual(calls, ["9850 Pondside Ct, Cincinnati, OH"]);

  await save("p_new", { title: "Renamed", address: "9850  pondside ct, Cincinnati, OH" });
  assert.equal(calls.length, 1, "the same address (case and spacing aside) is not looked up again");
});

test("a changed address is looked up again and replaces the point the lookup wrote", async () => {
  await save("p_move", { address: "1 First St, Cincinnati, OH" });
  answer = () => ({ status: "found", lat: 40.2, lng: -83.1 });
  await save("p_move", { address: "2 Second St, Columbus, OH" });
  const data = await dataOf("p_move");
  assert.deepEqual([data.lat, data.lng], [40.2, -83.1]);
  assert.equal(calls.length, 2);
});

test("a point someone else wrote is never looked up or replaced", async () => {
  await save("p_pinned", { address: "3 Third St, Cincinnati, OH", lat: 38.5, lng: -84.9 });
  await save("p_order", { address: "4 Fourth St, Cincinnati, OH", measurement_project: { raw: { pins: [{ lat: 38.6, lng: -84.8 }] } } });
  assert.deepEqual(calls, []);
  assert.equal((await dataOf("p_pinned")).lat, 38.5);

  // The lookup's own point, then moved by a person: a later address change leaves it alone.
  await save("p_moved", { address: "5 Fifth St, Cincinnati, OH" });
  await save("p_moved", { lat: 38.7, lng: -84.7 });
  await save("p_moved", { address: "6 Sixth St, Cincinnati, OH" });
  assert.equal(calls.length, 1);
  assert.equal((await dataOf("p_moved")).lat, 38.7);
});

test("an address that does not exist is recorded once; a passing failure is retried by the sweep", async () => {
  answer = () => ({ status: "not_found" });
  await save("p_nowhere", { address: "Nowhere at all" });
  assert.equal((await dataOf("p_nowhere")).location_lookup.status, "not_found");
  await save("p_nowhere", { title: "Still nowhere" });
  assert.equal(calls.length, 1);

  answer = () => ({ status: "error", error: "OVER_QUERY_LIMIT" });
  await save("p_later", { address: "7 Seventh St, Cincinnati, OH" });
  assert.equal((await dataOf("p_later")).location_lookup, undefined, "nothing is recorded for a passing failure");

  answer = () => ({ status: "found", lat: 39.3, lng: -84.3 });
  const totals = await location.sweepProjectLocations();
  assert.equal(totals.found, 1);
  assert.equal((await dataOf("p_later")).lat, 39.3);
  assert.equal((await location.sweepProjectLocations()).found, 0, "a second sweep finds nothing to do");
});

test("the lookup never undoes an edit made while it ran", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  location.setProjectGeocoder(async () => { await gate; return { status: "found", lat: 41, lng: -81 }; });
  await storage.upsertDocument(org, "projects", { id: "p_race", data: { address: "8 Eighth St, Cincinnati, OH" } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await storage.upsertDocument(org, "projects", { id: "p_race", data: { address: "9 Ninth St, Dayton, OH", lat: 39.75, lng: -84.19 } });
  release();
  await location.projectLocationsIdle();
  const data = await dataOf("p_race");
  assert.deepEqual([data.address, data.lat, data.lng], ["9 Ninth St, Dayton, OH", 39.75, -84.19]);
});
