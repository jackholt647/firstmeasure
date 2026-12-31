import assert from "node:assert/strict";
import test from "node:test";

/** A page with a visualization on it, printed: the same view, drawn without a graphics card and with nothing fetched. */
const eave = 10, ridge = 17;
const house = { ground: 0, faces: [
  { id: "front", ring: [[0, 0, eave], [40, 0, eave], [40, 14, ridge], [0, 14, ridge]] }, { id: "back", ring: [[40, 28, eave], [0, 28, eave], [0, 14, ridge], [40, 14, ridge]] }
], edges: [], walls: [], openings: [] };
const finish = { roughness: .85, metalness: 0, relief: 1, opacity: 1, glow: 0 };
const visual = { id: "roof", brands: {}, scene: { name: "House", shape: { type: "house", house }, parts: [], views: [{ id: "top", name: "Above", around: 0, above: 85 }] },
  materials: { red: { name: "Metal", sort: "x", look: { type: "color" }, colors: [{ id: "red", name: "Red", hex: "#b02418" }], finish, thickness_in: .2, matches: [], trades: [], tags: [], terms: [], about: "" } },
  set: { name: "Roof", source: "property", choices: [], views: [], start: { show: "finished", view: "top" }, layers: [{ id: "top", name: "Metal", on: { surface: "roof", cover: "all" }, material: "red#red" }] } };
const definition = { schema_version: 1, kind: "document", settings: { paper: { size: "letter", orientation: "portrait" }, base_font_pt: 11 }, params: {}, outputs: {}, metadata: {}, chains: {},
  pages: [{ id: "pg", role: "body", children: [{ id: "nd_visual", type: "widget", name: "", frame: { x: 56, y: 56, w: 500, h: 320, rotation: 0, z: 0, layout: "absolute" }, style: {}, visible: true, props: { widget: "doc.visual@1", config: { set: "roof", start: { show: "finished", view: "top" } } } }] }] };

test("a printed page shows the visualization, never a blank box", async (t) => {
  process.env.NODE_ENV = "test";
  const pdf = await import("../documents/pdf.js"), render = await import("../documents/render.js"), shared = await import("../platform/shared_browser.js"), { default: sharp } = await import("sharp");
  try { await pdf.resolveBrowserExecutablePath(); } catch { t.skip("no Chrome or Edge on this machine"); return; }
  t.after(async () => { await shared.closeSharedBrowsers(); });
  const input = { resolved_definition: definition, theme: {}, themeContext: {}, widgetData: { nd_visual: visual }, scope: {} };
  const html = await render.buildRenderHarnessHtml(input);
  const { images } = await pdf.renderDocumentPageImages({ html: await render.buildRenderHarnessHtml({ ...input, deferPayload: true }), payload: render.renderHarnessPayload(input), paper: { w_pt: 612, h_pt: 792 }, scale: 1, quality: 90 });
  const { data, info } = await sharp(Buffer.from(images[0]!.image.split(",")[1]!, "base64")).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => { const i = (Math.round(y / 792 * info.height) * info.width + Math.round(x / 612 * info.width)) * info.channels; return [data[i]!, data[i + 1]!, data[i + 2]!]; };
  const [r, g, b] = at(306, 260); assert.ok(r! > 110 && g! < r! * .5 && b! < r! * .5, `the roof is red, not ${[r, g, b]}`);
  const printed = await pdf.renderDocumentPdf({ html, paper: { w_pt: 612, h_pt: 792 } as never, title: "Roof", strict: true });
  assert.ok(printed.bytes.length > 20_000, "the picture is in the file");
  assert.doesNotMatch(await render.buildRenderHarnessHtml({ ...input, widgetData: {} }), /FMVisualEngine/, "a page without one carries no drawing code");
});
