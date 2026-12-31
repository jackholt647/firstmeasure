import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { visualProblems, visualSceneSchema, visualSetSchema, visualMaterialSchema, visualTradeSchema, picturesOf, type VisualKind } from "../visuals/schemas.js";
import { visualBundle, type Visuals } from "../visuals/library.js";
import { activityBatchSchema } from "../documents/modules/presentation-activity.js";

const require = createRequire(import.meta.url);
const { find } = require("../../libraries/visuals/find.js");
const Actions = require("../../libraries/doc-present/firstmate-present-actions.js");

const credit = { owner: "Maker", permission: "ask" as const }, picture = `asset:${"a".repeat(64)}`;
const data: Record<string, Record<string, unknown>> = {
  visual_trade: { roofing: visualTradeSchema.parse({ name: "Roofing", services: ["roof_repair"] }), kitchen: visualTradeSchema.parse({ name: "Kitchens" }) },
  visual_brand: { maker: { name: "Maker", logo: picture, trades: [], terms: [], credit } },
  visual_material: {
    shingle: visualMaterialSchema.parse({ name: "Oak Ridge", brand: "maker", sort: "shingle", trades: ["roofing"], look: { type: "image", image: picture, w: 3, h: 2, credit }, colors: [{ id: "gray", name: "Gray", hex: "#777777" }] }),
    other: visualMaterialSchema.parse({ name: "Slate", sort: "shingle", trades: ["roofing"], look: { type: "color" }, colors: [{ id: "black", name: "Black", hex: "#111111" }] }),
    tile: visualMaterialSchema.parse({ name: "Tile", sort: "shingle", trades: ["kitchen"], look: { type: "color" }, colors: [{ id: "red", name: "Red", hex: "#aa1111" }] })
  },
  visual_scene: {
    house: visualSceneSchema.parse({ name: "House", shape: { type: "house", house: { faces: [{ id: "a", ring: [[0, 0, 10], [10, 0, 10], [10, 10, 15]] }] } } }),
    room: visualSceneSchema.parse({ name: "Room", shape: { type: "solids", solids: [{ part: "counter", shape: { type: "box", size: [4, 1, 2] } }] } })
  }
};
const visuals = (extra: Record<string, unknown> = {}): Visuals => {
  const sets: Record<string, unknown> = extra;
  const table = (kind: string) => kind === "visual_set" ? sets : data[kind]!;
  return { get: (kind: VisualKind, id: string) => table(kind)[id] ?? null, all: (kind: VisualKind) => Object.entries(table(kind)).map(([id, entry]) => ({ kind, id, data: entry, own: false, revision: 1 })), own: [] } as unknown as Visuals;
};
const roofSet = (patch: object = {}) => visualSetSchema.parse({ name: "Roof", trades: ["roofing"], source: "property", scene: "house", choices: [{ id: "shingle", name: "Shingle", options: ["shingle"], sorts: ["shingle"] }], layers: [{ id: "top", name: "Shingles", on: { surface: "roof" }, choice: "shingle" }], ...patch });

test("a set names only what exists, and says what is wrong in one sentence", () => {
  const check = (set: unknown) => visualProblems("visual_set", set as never, visuals().get);
  assert.deepEqual(check(roofSet()), []);
  assert.match(check(roofSet({ scene: "gone" }))[0]!, /no scene gone/);
  assert.match(check(roofSet({ scene: "room" })).join(" "), /needs a house/);
  assert.match(check(roofSet({ layers: [{ id: "top", name: "Top", on: { surface: "roof" }, material: "shingle#blue" }] }))[0]!, /no color blue/);
  assert.match(check(roofSet({ layers: [{ id: "ice", name: "Ice", on: { surface: "roof", cover: "edges" }, material: "shingle" }] }))[0]!, /edges it runs along/);
  assert.match(check(roofSet({ source: "scene", scene: "room", layers: [{ id: "x", name: "X", on: { surface: "parts", parts: ["sink"] }, material: "shingle" }] }))[0]!, /no part sink/);
});

test("a bundle holds what one set needs, offers its sorts within its trade, and drops refused pictures", () => {
  const bundle = visualBundle(visuals({ roof: roofSet() }), "roof")!;
  assert.deepEqual(bundle.set.choices[0]!.options, ["shingle", "other"]);
  assert.deepEqual(Object.keys(bundle.materials).sort(), ["other", "shingle"]);
  assert.match(JSON.stringify(bundle.materials.shingle), /\/v1\/config-library\/assets\//);
  assert.doesNotMatch(JSON.stringify(bundle), /"credit"|asset:/);
  const refused = JSON.parse(JSON.stringify(data)), brand = refused.visual_brand.maker, look = refused.visual_material.shingle.look;
  brand.credit.permission = look.credit.permission = "refused";
  const kept = { ...visuals(), get: (kind: string, id: string) => (kind === "visual_set" ? roofSet() : refused[kind][id]) ?? null, all: () => [] } as unknown as Visuals;
  const without = visualBundle(kept, "roof")!;
  assert.equal(without.materials.shingle!.look.type, "color");
  assert.equal(without.brands.maker!.logo, undefined);
  assert.equal(picturesOf(refused.visual_material.shingle)[0]!.permission, "refused");
});

test("search puts the company's trade first, finds slips and plurals, and keeps other trades apart", () => {
  const items = [
    { id: "k", kind: "visual_set", name: "Kitchen layers", trades: ["kitchen"] }, { id: "r", kind: "visual_set", name: "Roof layers", trades: ["roofing"], terms: ["underlayment"] },
    { id: "q", kind: "widget", name: "Quiz", trades: [] }, { id: "o", kind: "visual_set", name: "Our roof", trades: ["roofing"], own: true }
  ];
  const ids = (list: Array<{ id: string }>) => list.map((item) => item.id);
  const all = find(items, { trades: ["roofing"] });
  assert.deepEqual([ids(all.items), ids(all.others)], [["o", "r", "q"], ["k"]]);
  assert.deepEqual(ids(find(items, { query: "layer", trades: ["roofing"] }).items), ["r"]);
  assert.deepEqual(ids(find(items, { query: "layer", trades: ["roofing"] }).others), ["k"]);
  assert.deepEqual(ids(find(items, { query: "undrlayment" }).items), ["r"]);
  assert.deepEqual(ids(find(items, { query: "roof", kinds: ["widget"] }).items), []);
  assert.deepEqual(find(items, {}).others, [], "a company that has not said what it does sees everything");
});

test("what a tap does is checked against the slides, and a pop-up is never a slide", () => {
  const doc = { settings: { paper: { size: { w_pt: 960, h_pt: 540 } } }, pages: [{ id: "one" }, { id: "more", popup: { style: "side" } }, { id: "two" }] };
  assert.deepEqual(Actions.slides(doc).map((page: { id: string }) => page.id), ["one", "two"]);
  assert.equal(Actions.problem({ type: "open", page: "more" }, doc), "");
  assert.match(Actions.problem({ type: "open", page: "two" }, doc), /no pop-up two/);
  assert.match(Actions.problem({ type: "goto", page: "more" }, doc), /no slide more/);
  assert.match(Actions.problem({ type: "link", url: "javascript:alert(1)" }, doc), /https/);
  assert.equal(Actions.safeLink("data:text/html,x"), "");
  assert.deepEqual(Actions.popupSize(doc.pages[1], { w_pt: 960, h_pt: 540 }), { style: "side", w: 365, h: 540 });
});

test("a batch of activity is small, dated and holds no free text", () => {
  const batch = { sitting: "s".repeat(20), part: 1, how: "link", events: [{ at: 0, type: "slide", slide: "pg_1", ms: 4000 }] };
  assert.equal(activityBatchSchema.safeParse(batch).success, true);
  assert.equal(activityBatchSchema.safeParse({ ...batch, events: [{ at: 0, type: "typed" }] }).success, false);
  assert.equal(activityBatchSchema.safeParse({ ...batch, email: "x@y.z" }).success, false);
});

test("the engine and the widget name no trade or product", () => {
  for (const file of ["visual-engine.js", "firstmate-visuals.js", "find.js"]) {
    const code = readFileSync(new URL(`../../libraries/visuals/${file}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\b(gaf|timberline|tiger|corning|malarkey|hardie|kitchen|bathroom)\b/i, file);
  }
});

test("a site is shown inside a slide only when it says it may be", async () => {
  const { letsItselfIn, embedAnswer } = await import("../visuals/embed.js");
  assert.equal(letsItselfIn({}), true);
  for (const headers of [{ "x-frame-options": "DENY" }, { "x-frame-options": "SAMEORIGIN" }, { "content-security-policy": "default-src 'self'; frame-ancestors 'self' https://partner.example" }, { "content-security-policy": "frame-ancestors 'none'" }]) assert.equal(letsItselfIn(headers), false, JSON.stringify(headers));
  assert.equal(letsItselfIn({ "x-frame-options": "DENY", "content-security-policy": "frame-ancestors *" }), true, "as browsers do, frame-ancestors decides");
  for (const address of ["http://127.0.0.1/", "https://localhost/admin", "https://169.254.169.254/latest/meta-data", "file:///etc/passwd", "not a web address"]) await assert.rejects(embedAnswer(address), (error: any) => error.statusCode === 400, address);
});

test("only a presentation's own pictures are found in it, and only this organization's addresses change", async () => {
  const { mediaInUrl, mediaShown, withMediaAddresses } = await import("../visuals/pictures.js");
  const own = "/v1/platform/organizations/org_a/media/media_abc123/file?variant=thumb_640", other = "/v1/platform/organizations/org_b/media/media_xyz789/file";
  assert.deepEqual(mediaInUrl(own, "org_a"), { id: "media_abc123", variant: "thumb_640" });
  assert.equal(mediaInUrl(other, "org_a"), null);
  const layout = { pages: [{ children: [{ props: { src: own, config: { media: { media_id: "media_film01" } } } }, { props: { src: other } }] }] };
  assert.deepEqual([...mediaShown(layout, "org_a")].sort(), ["media_abc123", "media_film01"]);
  const shown = withMediaAddresses(layout, "org_a", (id, variant) => `/p/${id}/${variant}`) as any;
  assert.equal(shown.pages[0].children[0].props.src, "/p/media_abc123/thumb_640");
  assert.equal(shown.pages[0].children[1].props.src, other);
  assert.equal(layout.pages[0]!.children[0]!.props.src, own, "the presentation itself is not changed");
});
