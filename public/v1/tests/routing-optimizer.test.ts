import assert from "node:assert/strict";
import test from "node:test";

import { haversineKm, optimizeRoutes, type RoutingStop } from "../routing/optimizer.js";

const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 7, 3, 15, 0, 0); // arbitrary fixed anchor
const at = (hours: number) => T0 + hours * HOUR;

function stop(id: string, startHours: number, durationHours = 2, rest: Partial<RoutingStop> = {}): RoutingStop {
  return { id, start_ms: at(startHours), end_ms: at(startHours + durationHours), ...rest };
}
const people = (...ids: string[]) => ids.map((id) => ({ id }));
const holder = (result: ReturnType<typeof optimizeRoutes>, stopId: string) => result.routes.find((route) => route.stop_ids.includes(stopId))?.subject_id || "";

test("overlapping stops go to different people", () => {
  const result = optimizeRoutes([stop("a", 0), stop("b", 0), stop("c", 0)], people("u1", "u2", "u3"), () => 10);
  assert.equal(result.unplaced.length, 0);
  assert.equal(result.routes.filter((route) => route.stop_ids.length).length, 3);
});

test("a gap shorter than the drive cannot be one person's", () => {
  const result = optimizeRoutes([stop("a", 0, 2), stop("b", 2.5, 2)], people("u1", "u2"), () => 45);
  assert.equal(result.unplaced.length, 0);
  for (const route of result.routes) assert.ok(route.stop_ids.length <= 1);
});

test("nearby stops end up with the same person", () => {
  const near = new Set(["a1|a2", "a2|a1", "b1|b2", "b2|b1"]);
  const travel = (from: string, to: string) => (near.has(`${from}|${to}`) ? 5 : 60);
  const result = optimizeRoutes([stop("a1", 0), stop("b1", 0), stop("a2", 3), stop("b2", 3)], people("u1", "u2"), travel);
  assert.equal(result.total_travel_minutes, 10);
  // The same from a day that has them crossed: two people swap one visit each.
  const crossed = optimizeRoutes([stop("a1", 0, 2, { subject_id: "u1" }), stop("b1", 0, 2, { subject_id: "u2" }), stop("a2", 3, 2, { subject_id: "u2" }), stop("b2", 3, 2, { subject_id: "u1" })], people("u1", "u2"), travel, { changeMinutes: 5 });
  assert.equal(crossed.total_travel_minutes, 10);
  assert.equal(crossed.changes.length, 2);
});

test("a day with nothing to gain changes nothing", () => {
  // One visit, two people: whoever has it keeps it, whatever order the people come in.
  for (const list of [people("u1", "u2"), people("u2", "u1")]) {
    const only = optimizeRoutes([stop("a", 0, 1, { subject_id: "u2" })], list, () => 0, { changeMinutes: 5 });
    assert.deepEqual(only.changes, []);
    assert.equal(holder(only, "a"), "u2");
  }
  // Every drive the same: nothing to choose between, nothing moves.
  const flat = optimizeRoutes([stop("a", 0, 1, { subject_id: "u1" }), stop("b", 2, 1, { subject_id: "u1" }), stop("c", 0, 1, { subject_id: "u2" }), stop("d", 2, 1, { subject_id: "u2" })], people("u1", "u2"), () => 20, { changeMinutes: 5 });
  assert.deepEqual(flat.changes, []);
});

test("a change has to be worth telling two people about", () => {
  const travel = (from: string, to: string) => (from === "a" && to === "b" ? 14 : 10);
  const day = [stop("a", 0, 1, { subject_id: "u1" }), stop("b", 2, 1, { subject_id: "u1" }), stop("c", 0, 1, { subject_id: "u2" })];
  assert.deepEqual(optimizeRoutes(day, people("u1", "u2"), travel, { changeMinutes: 5 }).changes, [], "four minutes is not");
  assert.equal(optimizeRoutes(day, people("u1", "u2"), travel, { changeMinutes: 1 }).changes.length, 1);
});

test("nobody with an empty day is called in to save a few minutes", () => {
  const day = [stop("a", 0, 1, { subject_id: "u1" }), stop("b", 2, 1, { subject_id: "u1" }), stop("new", 4, 1)];
  const result = optimizeRoutes(day, people("idle", "u1"), () => 20, { changeMinutes: 5, callInMinutes: 40 });
  assert.deepEqual(result.changes, [{ stop_id: "new", from: "", to: "u1" }]);
  // But they are when nobody else can take it.
  assert.equal(holder(optimizeRoutes([...day, stop("clash", 0, 1)], people("idle", "u1"), () => 20, { changeMinutes: 5, callInMinutes: 40 }), "clash"), "idle");
});

test("a fixed stop stays, and blocks its person even when it already clashes", () => {
  const day = [stop("a", 0, 2, { subject_id: "u1", fixed: true }), stop("a2", 1, 2, { subject_id: "u1", fixed: true }), stop("new", 1.5, 1)];
  const result = optimizeRoutes(day, people("u1", "u2"), () => 5);
  assert.equal(holder(result, "a"), "u1");
  assert.equal(holder(result, "a2"), "u1");
  assert.equal(holder(result, "new"), "u2");
  const alone = optimizeRoutes(day, people("u1"), () => 5);
  assert.deepEqual(alone.unplaced, [{ stop_id: "new", subject_id: "" }]);
});

test("a stop nobody can take stays with whoever has it and is reported", () => {
  const day = [stop("a", 0, 2, { subject_id: "u1" }), stop("b", 1, 2, { subject_id: "u1" }), stop("c", 0.5, 1)];
  const result = optimizeRoutes(day, people("u1"), () => 5);
  assert.deepEqual(result.changes, []);
  assert.equal(holder(result, "a"), "u1");
  assert.equal(holder(result, "b"), "u1");
  assert.ok(result.unplaced.some((entry) => entry.stop_id === "c" && entry.subject_id === ""), "nothing is put on top of the clash");
  const helped = optimizeRoutes(day.slice(0, 2), people("u1", "u2"), () => 5);
  assert.equal(helped.changes.length, 1, "someone free resolves the clash");
  assert.deepEqual(helped.unplaced, []);
});

test("working time is respected for part of a day", () => {
  const morning = { id: "u1", available: [[at(0), at(4)]] as Array<[number, number]> };
  const result = optimizeRoutes([stop("early", 1, 1), stop("late", 5, 1)], [morning], () => 5);
  assert.equal(holder(result, "early"), "u1");
  assert.deepEqual(result.unplaced.map((entry) => entry.stop_id), ["late"]);
  // Half in, half out is out.
  assert.deepEqual(optimizeRoutes([stop("across", 3.5, 1)], [morning], () => 5).unplaced.map((entry) => entry.stop_id), ["across"]);
  // Someone away hands theirs over.
  const away = optimizeRoutes([stop("mine", 1, 1, { subject_id: "u1" })], [{ id: "u1", available: [] }, { id: "u2" }], () => 5, { changeMinutes: 5 });
  assert.deepEqual(away.changes, [{ stop_id: "mine", from: "u1", to: "u2" }]);
});

test("only those who may take a stop are given it, and a closed subject takes nothing new", () => {
  const result = optimizeRoutes([stop("a", 0, 1, { subject_ids: new Set(["u2"]) })], people("u1", "u2"), () => 5);
  assert.equal(holder(result, "a"), "u2");
  assert.equal(optimizeRoutes([stop("a", 0)], [{ id: "u1", closed: true }], () => 5).unplaced.length, 1);
});

test("a crew's work takes up its members, and theirs the crew", () => {
  const subjects = [{ id: "crew", closed: true, shares_with: ["ana"] }, { id: "ana", shares_with: ["crew"] }, { id: "bo" }];
  const result = optimizeRoutes([stop("job", 0, 4, { subject_id: "crew", fixed: true }), stop("visit", 1, 1)], subjects, () => 5);
  assert.equal(holder(result, "visit"), "bo");
  assert.equal(optimizeRoutes([stop("job", 0, 4, { subject_id: "crew", fixed: true }), stop("visit", 1, 1)], subjects.slice(0, 2), () => 5).unplaced.length, 1);
});

test("a large day answers quickly and never clashes", () => {
  const random = ((seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; })(7);
  const points = new Map<string, [number, number]>();
  const day = Array.from({ length: 220 }, (_, index) => { points.set(`s${index}`, [random() * 60, random() * 60]); return stop(`s${index}`, Math.floor(random() * 18) / 2, 1, random() < 0.8 ? { subject_id: `u${Math.floor(random() * 45)}` } : {}); });
  const travel = (a: string, b: string) => { const [ax, ay] = points.get(a)!, [bx, by] = points.get(b)!; return Math.round(Math.hypot(ax - bx, ay - by)); };
  const started = performance.now();
  const result = optimizeRoutes(day, people(...Array.from({ length: 45 }, (_, index) => `u${index}`)), travel, { slackMinutes: 5, changeMinutes: 5 });
  const took = performance.now() - started;
  const stuck = new Set(result.unplaced.map((entry) => entry.stop_id));
  const byId = new Map(day.map((entry) => [entry.id, entry]));
  for (const route of result.routes) for (let index = 1; index < route.stop_ids.length; index += 1) {
    const a = byId.get(route.stop_ids[index - 1]!)!, b = byId.get(route.stop_ids[index]!)!;
    if (!stuck.has(a.id) && !stuck.has(b.id)) assert.ok(b.start_ms - a.end_ms >= (travel(a.id, b.id) + 5) * 60_000, `${a.id} then ${b.id}`);
  }
  assert.ok(took < 6000, `took ${Math.round(took)} ms`);
  console.log(`220 visits, 45 people: ${Math.round(took)} ms, ${result.changes.length} changes, ${result.unplaced.length} unplaced`);
});

test("haversine distance is sane for Seattle geography", () => {
  // Space Needle -> Pike Place Market is roughly 1.7 km.
  const km = haversineKm(47.6205, -122.3493, 47.6097, -122.3422);
  assert.ok(km > 1 && km < 2.5, `expected ~1.7km, got ${km}`);
});
