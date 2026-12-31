import assert from "node:assert/strict";
import test from "node:test";
import { organization } from "./helpers/document-editor-page.js";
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
});

test("a part starts with what its name says it wears", async () => {
  await organization(); await useVisualLibrary();
  const { readVisuals, tradeWords, visualWears } = await import("../visuals/library.js"), visuals = await readVisuals("");
  const rows = visuals.all("visual_material").map((row) => ({ id: row.id, sort: row.data.sort, trades: row.data.trades })), words = tradeWords(visuals);
  const sortOf = (name: string, trades: string[] = ["roofing"]) => visualWears(name, rows, trades, words)?.sort;
  assert.deepEqual([sortOf("Roof"), sortOf("Left slope"), sortOf("Siding"), sortOf("Counter"), sortOf("Cabinets")], ["shingle", "shingle", "siding", "countertop", "cabinet"]);
  assert.equal(visualWears("Left slope", [{ id: "a", sort: "air", trades: ["roofing"] }, { id: "b", sort: "shingle", trades: ["roofing"] }, { id: "c", sort: "shingle", trades: ["roofing"] }], [], {})?.sort, "shingle", "never a rare thing for a name that says nothing");
});
