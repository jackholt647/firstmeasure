import assert from "node:assert/strict";
import test from "node:test";
import { organization } from "./helpers/document-editor-page.js";
import { areasOf, type Seen } from "../visuals/photo-areas.js";
import { useVisualLibrary } from "./helpers/visual-library.js";

// Finding visualizations and making the company's own, on the real server (docs/architecture/presentation-visuals.md).
type Json = Record<string, any>;
const ids = (rows: Json[]) => rows.map((row) => row.id);
const call = async (method: string, rest: string, payload?: Json, status = 200) => {
  const org = await organization(), answer = await org.app.inject({ method, url: `/v1/visuals/organizations/${org.ctx.orgId}${rest}`, headers: org.headers, ...(payload ? { payload } : {}) });
  assert.equal(answer.statusCode, status, answer.body.slice(0, 500));
  return answer.json() as Json;
};
const does = async (services: string[]) => { const org = await organization(), { saveCompanyProfile } = await import("../company-profile/profile.js"); await saveCompanyProfile(org.ctx.orgId, { services }, org.ctx.userId); };

test("a roofer, a kitchen company and one that never said each find their own first", async () => {
  await organization(); await useVisualLibrary();
  await does(["roof_replacement"]);
  let found = await call("GET", "/library");
  assert.deepEqual(found.trades, ["roofing"]);
  assert.deepEqual(ids(found.items).sort(), ["roof_layers", "shingle_colors"]);
  assert.deepEqual(ids(found.others).sort(), ["kitchen_finishes", "siding_colors"], "what only other trades use is apart");
  assert.equal(ids((await call("GET", "/library?q=shingel")).items)[0], "shingle_colors", "a slip still finds it");
  found = await call("GET", "/library?q=cabinets");
  assert.deepEqual([ids(found.items), ids(found.others)], [[], ["kitchen_finishes"]], "a search says when only another trade has it");
  // On a slide about underlayment, what shows underlayment comes first.
  assert.equal(ids((await call("GET", `/library?about=${encodeURIComponent("What goes under the shingles: underlayment")}&estimate=underlayment`)).items)[0], "roof_layers");

  await does(["kitchen_remodeling"]);
  found = await call("GET", "/library");
  assert.deepEqual(ids(found.items), ["kitchen_finishes"]);
  assert.equal(found.others.length, 3);
  found = await call("GET", "/library?kinds=visual_material&q=quartz");
  assert.equal(found.items[0].id, "quartz");

  await does([]);
  found = await call("GET", "/library");
  assert.deepEqual([found.trades, found.others], [[], []], "nobody is told what is not for them before they say what they do");
  assert.equal(found.items.length, 4);
});

test("a copy is the company's own from the first moment, changes alone, and a second person's change is not lost", async () => {
  const made = (await call("POST", "/start", { start: { from: "set", id: "roof_layers" } }, 201)).entry;
  assert.match(made.id, /^org\./);
  const again = (await call("POST", "/start", { start: { from: "set", id: "roof_layers" } }, 201)).entry;
  assert.equal(again.data.name, `${made.data.name} 2`, "two copies can be told apart");
  const entry = await call("GET", `/entries/visual_set/${made.id}`);
  assert.equal(entry.own, true);
  entry.data.name = "Our roof system";
  const saved = (await call("PUT", `/entries/visual_set/${made.id}`, { data: entry.data, expected_revision: entry.revision })).entry;
  assert.equal(saved.revision, 2);
  const refused = await call("PUT", `/entries/visual_set/${made.id}`, { data: entry.data, expected_revision: 1 }, 409);
  assert.match(refused.message, /Someone else changed this/);
  await call("PUT", "/entries/visual_set/roof_layers", { data: entry.data }, 400);
  const rows = (await call("GET", "/library")).items as Json[];
  assert.equal(rows.find((row) => row.id === made.id)!.own, true);
  const before = rows.find((row) => row.id === made.id)!.stamp;
  // Its picture is drawn again when a material in it changes, not only when it does.
  const material = (await call("POST", "/entries/visual_material", { data: { name: "Our shingle", sort: "shingle", trades: ["roofing"], look: { type: "color" }, colors: [{ id: "slate", name: "Slate", hex: "#556070" }] } }, 201)).entry;
  entry.data.choices[0].options.push(material.id);
  await call("PUT", `/entries/visual_set/${made.id}`, { data: entry.data, expected_revision: 2 });
  const inUse = await call("DELETE", `/entries/${material.id}`, undefined, 409);
  assert.match(inUse.message, /Our roof system still uses it/);
  assert.notEqual(((await call("GET", "/library")).items as Json[]).find((row) => row.id === made.id)!.stamp, before);
  // Out of the library, a slide that shows it still draws it: nobody finds a hole in front of a customer.
  await call("DELETE", `/entries/${made.id}`);
  assert.equal(((await call("GET", "/library")).items as Json[]).some((row) => row.id === made.id), false);
  assert.equal((await call("GET", `/sets/${made.id}`)).visual.set.name, "Our roof system");
  await call("DELETE", `/entries/${made.id}`, undefined, 404);
});

test("a photo with one area, a house and a room each start as something that can be shown", async () => {
  const photo = { name: "Front", shape: { type: "photo", image: "media:photo_1", credit: { owner: "Us", permission: "ours" }, parts: [{ id: "roof", outlines: [[[.1, .1], [.9, .1], [.5, .6]]], quad: [[.1, .1], [.9, .1], [.9, .6], [.1, .6]], w: 30, h: 12 }] }, parts: [{ id: "roof", name: "Roof" }] };
  const made = (await call("POST", "/start", { start: { from: "photo", scene: photo }, name: "The Alvarez house", trades: ["roofing"] }, 201)).entry;
  assert.equal(made.data.name, "The Alvarez house");
  assert.deepEqual(made.data.layers[0].on, { surface: "parts", parts: ["roof"] });
  const visual = (await call("GET", `/sets/${made.id}`)).visual;
  assert.equal(visual.scene.shape.type, "photo");
  assert.match(visual.scene.shape.image, /photo_1/);
  assert.equal(Object.keys(visual.materials).length, 1);
  const home = (await call("POST", "/start", { start: { from: "scene", property: true }, trades: ["roofing"] }, 201)).entry;
  assert.deepEqual([home.data.source, home.data.scene, home.data.choices[0].sorts], ["property", "house_gable", ["shingle"]]);
  const room = (await call("POST", "/start", { start: { from: "scene", id: "kitchen_l" } }, 201)).entry;
  assert.equal(room.data.layers[0].on.surface, "parts");
  await call("POST", "/start", { start: { from: "photo", scene: { ...photo, shape: { ...photo.shape, parts: [] } } } }, 400);
});

test("the picker and the assistant read one list of everything that can be added", async () => {
  await organization(); await useVisualLibrary(); await does(["roof_replacement"]);
  const { sharedLibrary } = await import("../visuals/shared.js"), { libraryEntries } = await import("../config-library/library.js"), { readVisuals, visualRows } = await import("../visuals/library.js");
  const { things, find } = sharedLibrary<Json>("visuals/find.js"), org = await organization();
  const all = things({ visuals: visualRows(await readVisuals(org.ctx.orgId), ["visual_set"]), parts: sharedLibrary<Json>("doc-parts/firstmate-doc-parts.js").list(), widgets: sharedLibrary<Json>("doc-widgets/firstmate-doc-widgets.js").list(), decks: libraryEntries("presentation_deck") }) as Json[];
  assert.deepEqual([...new Set(all.map((item) => item.kind))].sort(), ["button", "choice", "slide", "visual_set", "widget"]);
  assert.equal(new Set(ids(all)).size, all.length, "every id once");
  assert.ok(all.every((item) => item.id && item.name));
  assert.ok(!ids(all).includes("doc.photo") && !ids(all).includes("doc.visual"), "media and the bare visualization are not things to add");
  const first = (query: string) => find(all, { query, trades: ["roofing"] }).items[0]?.kind;
  assert.deepEqual([first("shingle colors"), first("scan code"), first("next button"), first("option comparison")], ["visual_set", "widget", "button", "choice"]);
  const holding = find(all, { query: "tiger paw", trades: ["roofing"] }).items as Json[];
  assert.ok(holding.length && holding.every((item) => item.kind === "visual_set" && item.materials.some((name: string) => /tiger/i.test(name))), "a product finds what it is in");
});

test("a part starts with what its name says it wears", async () => {
  await organization(); await useVisualLibrary();
  const { readVisuals, tradeWords, visualWears } = await import("../visuals/library.js"), visuals = await readVisuals("");
  const rows = visuals.all("visual_material").map((row) => ({ id: row.id, sort: row.data.sort, trades: row.data.trades })), words = tradeWords(visuals);
  const sortOf = (name: string, trades: string[] = ["roofing"]) => visualWears(name, rows, trades, words)?.sort;
  assert.deepEqual([sortOf("Roof"), sortOf("Left slope"), sortOf("Siding"), sortOf("Counter"), sortOf("Cabinets")], ["shingle", "shingle", "siding", "countertop", "cabinet"]);
  rows.push({ id: "wall_paint", sort: "wall_paint", trades: ["kitchen"] });
  assert.deepEqual([visualWears("Driveway", rows, ["roofing"], words)?.id, visualWears("Area", rows, ["roofing"], words)?.id, visualWears("Driveway", rows, ["roofing"], words, true)], ["wall_paint", "wall_paint", null], "a name that says nothing is painted, never shingled");
});

// A front of a house, 1000 by 500 pixels: a roof whose line was drawn crossing itself, a wall, a window half behind the
// edge of the wall, a door said twice, and a speck.
const HOUSE: Seen[] = [
  { what: "roof", outline: [[100, 200], [500, 50], [900, 200], [500, 60], [480, 210]], flat: [[100, 50], [900, 50], [900, 200], [100, 200]], wide_ft: 40, tall_ft: 12 },
  { what: "siding", outline: [[150, 200], [850, 200], [850, 450], [150, 450]], flat: [[150, 200], [850, 200], [850, 450], [150, 450]], wide_ft: 35, tall_ft: 9 },
  { what: "siding", outline: [[850, 200], [990, 200], [990, 450], [850, 450]], flat: [[850, 200], [990, 200], [990, 450], [850, 450]], wide_ft: 0, tall_ft: 9 },
  { what: "window", outline: [[100, 250], [250, 250], [250, 350], [100, 350]], flat: [], wide_ft: 4, tall_ft: 4 },
  { what: "door", outline: [[500, 250], [580, 250], [580, 450], [500, 450]], flat: [[500, 250], [580, 250], [580, 450], [500, 450]], wide_ft: 3, tall_ft: 6.7 },
  { what: "door", outline: [[510, 260], [570, 260], [570, 350], [510, 350]], flat: [], wide_ft: 3, tall_ft: 3 },
  { what: "window", outline: [[700, 300], [702, 300], [702, 302]], flat: [], wide_ft: 1, tall_ft: 1 }
];
const size = (ring: number[][]) => Math.abs(ring.reduce((sum, p, at) => { const q = ring[(at + 1) % ring.length]!; return sum + p[0]! * q[1]! - q[0]! * p[1]!; }, 0)) / 2;

test("what is seen on a photo becomes areas: openings cut out of the wall, nothing twice, no line that crosses itself", () => {
  const { areas, parts } = areasOf(HOUSE, 1000, 500), of = (id: string) => areas.find((entry) => entry.id === id)!;
  assert.deepEqual(parts.map((part) => part.name), ["Siding", "Siding 2", "Roof", "Front door", "Window"]);
  assert.equal(of("siding").outlines.length, 3, "the wall, without its window and its door");
  assert.deepEqual([...of("siding").outlines[1]!, ...of("siding").outlines[2]!].map((p) => Math.min(...p)).every((value) => value >= 0), true);
  assert.ok(Math.abs(size(of("siding").outlines[1]!) - .1 * .2) < .16 * .4 && of("siding").outlines.slice(1).flat().every((p) => p[0]! >= .15 - 1e-6), "of a window that sticks out, only what lies on the wall");
  assert.equal(of("siding_2").outlines.length, 1);
  assert.deepEqual([of("roof").w, of("siding_2").w, of("window").quad], [40, undefined, undefined], "a size or a perspective that cannot be is left out");
  assert.equal(of("window").outlines.length, 2, "of a window, its frame");
});

test("a photo that was looked at starts with what the company does, each to choose from, and the rest as photographed", async () => {
  const { areas, parts } = areasOf(HOUSE, 1000, 500), scene = { name: "Front", shape: { type: "photo", image: "media:photo_1", credit: { owner: "Us", permission: "ours" }, parts: areas }, parts };
  const roofer = (await call("POST", "/start", { start: { from: "photo", scene }, trades: ["roofing"] }, 201)).entry.data;
  assert.deepEqual(roofer.layers.map((layer: Json) => [layer.name, layer.on.parts]), [["Roof", ["roof"]]]);
  assert.equal(roofer.choices[0].id, roofer.layers[0].choice);
  const sider = (await call("POST", "/start", { start: { from: "photo", scene }, trades: ["siding"] }, 201)).entry.data;
  assert.deepEqual(sider.layers.find((layer: Json) => layer.name === "Siding").on.parts, ["siding", "siding_2"], "both walls are one layer");
  await call("POST", "/photo-areas", { media_id: "gone" }, 404);
});
