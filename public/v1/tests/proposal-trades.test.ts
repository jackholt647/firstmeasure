// One proposal for every trade: the instant proposal workflows ask what the job covers (pre-filled from the project),
// ask only that work's measurements, the proposal assistant prices gutters and siding from their own measurements,
// and the materials recipe orders and lists only that trade's materials and work. A roof-only job is unchanged.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

const dir = await mkdtemp(path.join(os.tmpdir(), "proposal-trades-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const { libraryData } = await import("../config-library/library.js");
const { runModuleCode } = await import("../documents/modules/runtime.js");
const ORG = "org_proposal_trades";
const owner = { orgId: ORG, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true, "platform.documents": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } } as any;
const agentRun = (): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: "owner", ctx: owner, subjectId: "", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });

const ROOF = { id: "piece_roof_replacement", template_id: "roof_replacement", variant: "options", name: "Roof Replacement" };
const GUTTERS = { id: "piece_gutters", template_id: "gutters", name: "Gutter Replacement" };
const SIDING = { id: "piece_siding_replacement", template_id: "siding_replacement", name: "Siding Replacement" };
const ROOF_MEASURED = { roofSquares: 28.4, wastePercent: 10, eavesLf: 140, rakesLf: 96, ridgesLf: 44, hipsLf: 0, valleyLf: 22, pipeBootsEa: 3 };
const JOBS = {
  roof: { pieces: [ROOF], measurements: ROOF_MEASURED },
  gutter: { pieces: [GUTTERS], measurements: { gutterLf: 160, downspoutLf: 60 } },
  siding: { pieces: [SIDING], measurements: { wallNetArea: 1840, wallTerminationsLf: 420 } },
  mixed: { pieces: [ROOF, GUTTERS, SIDING], measurements: { ...ROOF_MEASURED, gutterLf: 160, downspoutLf: 60, wallNetArea: 1840, wallTerminationsLf: 420 } }
} as const;

// ------------------------------------------------------------------------------------ the assistant and the recipe
async function priceBook() {
  const platform = await import("../platform/storage.js");
  if (!(await platform.readOrganization(ORG).catch(() => null))) {
    await platform.createOrganization({ id: ORG, name: "Proposal trades" });
    await enableExpandedPlatformFixture(ORG, { "platform.documents": true, "platform.pricebook": true, "platform.materials": true });
  }
  const pricebook = await import("../pricebook/storage.js");
  const book = await pricebook.getOrganizationPricebook(ORG);
  const items = book.catalog.items as any[];
  if (!items.some((item) => item.id === "siding_panel")) {
    // A company's own siding lines, as the demo company's: no formula, sold by the square and the foot.
    items.push({ id: "siding_panel", kind: "atomic", name: "Vinyl siding (installed)", category: "siding", unit: "sq", unit_price: 495, base_price: 495 },
      { id: "siding_trim", kind: "atomic", name: "Trim, corners and J-channel", category: "siding", unit: "lf", unit_price: 9.75, base_price: 9.75 });
    await pricebook.saveOrganizationCatalog(ORG, { ...book.catalog, items }, Number(book.manifest.revision));
  }
}
let made = 0;
async function generate(name: keyof typeof JOBS, measurements: Record<string, number> = JOBS[name].measurements) {
  const { saveDocumentInstance } = await import("../documents/storage.js");
  const id = `doc_${name}_${++made}`;
  await saveDocumentInstance(ORG, id, { id, organization_id: ORG, branch_id: "default", document_type: "proposal", title: "Proposal", status: "draft", revision: 1, params: { measurements, scope_pieces: JOBS[name].pieces, scope_items: [] } }, { createOnly: true });
  const { proposalBuilderTools } = await import("../documents/proposal-assistant.js");
  const result = await proposalBuilderTools.find((tool) => tool.name === "proposal_builder_generate")!.execute(agentRun(), { document_id: id }, `g-${id}`) as any;
  const { readDocumentInstance } = await import("../documents/storage.js");
  return { result, params: (await readDocumentInstance(ORG, id)).params as any };
}
const leaves = (items: any[]): any[] => items.flatMap((item) => [item, ...leaves(item.children || [])]);
const itemOf = (line: any) => line.pricebook_ref?.item_id || line.id;
const tradeOf = (line: any) => ({ gutter_replace: "gutter", gutter_removal: "gutter", downspout: "gutter", gutter_guard: "gutter", siding_panel: "siding", siding_trim: "siding" } as Record<string, string>)[itemOf(line)] || "roof";

async function materials(template: string, params: any, measured: Record<string, number> = {}) {
  const source = (libraryData("document_template", template) as any).definition.program.deliverables[0];
  const { listProductsForTest } = { listProductsForTest: async () => ((await (await import("../pricebook/storage.js")).getOrganizationPricebook(ORG)).catalog.items as any[]).map((item) => ({ id: String(item.id), name: String(item.name || item.id), unit: String(item.unit || "each"), variant: "", category: String(item.category || "") })) };
  const products = await listProductsForTest();
  const dataset = { measurements: Object.fromEntries(Object.entries(measured).map(([key, value]) => [key, { value, unit: /Squares$/.test(key) ? "roofing_square" : /Area$/.test(key) ? "ft2" : "ft" }])) };
  return { title: source.title, ...(await runModuleCode({ source: source.source, inputs: { document: { params }, values: {} }, state: {}, mode: "evaluate", now: "2026-12-04" }, { read: async (name: string) => name === "products" ? products : dataset, invoke: async () => { throw new Error("No effects"); } } as any)).outputs as any };
}

test("the assistant prices each trade from its own measurements, and the recipe lists only that trade", async () => {
  await import("../assistant/capabilities.js");
  await priceBook();
  const lines: Record<string, any[]> = {};
  for (const name of Object.keys(JOBS) as Array<keyof typeof JOBS>) {
    const { result, params } = await generate(name);
    assert.equal(result.ok, true, `${name}: ${JSON.stringify(result)}`);
    lines[name] = leaves(params.scope_items);
    assert.deepEqual(params.scope_items.map((root: any) => root.scope_template_id), JOBS[name].pieces.map((piece) => piece.template_id), name);
  }
  const quantity = (name: string, item: string) => Number(lines[name]!.find((line) => itemOf(line) === item)?.quantity);
  // Gutters by their run and downspouts by theirs; siding by the net wall area, in squares, and trim by the foot.
  assert.deepEqual([quantity("gutter", "gutter_replace"), quantity("gutter", "downspout") > 0, quantity("siding", "siding_panel"), quantity("siding", "siding_trim")], [160, true, Math.ceil(18.4), 420]);
  assert.deepEqual([...new Set(lines.gutter!.filter((line) => line.pricebook_ref).map(tradeOf))], ["gutter"]);
  assert.deepEqual([...new Set(lines.siding!.filter((line) => line.pricebook_ref).map(tradeOf))], ["siding"]);
  assert.deepEqual([...new Set(lines.mixed!.filter((line) => line.pricebook_ref).map(tradeOf))].sort(), ["gutter", "roof", "siding"]);

  // The recipe, from each accepted scope: a gutter job orders gutters and does gutter work, and so on.
  const accepted = async (name: keyof typeof JOBS) => { const { params } = await generate(name); return materials("tpl_instant_roofing_options", { ...params, measurement_structures: { structures: [{ id: "main", name: "Main house" }] } }); };
  const work = (outputs: any) => outputs.work.map((row: any) => row.item);
  const roof = await accepted("roof");
  assert.equal(roof.title, "Materials");
  assert.deepEqual(work(roof), ["roofing.tear_off", "disposal.debris", "roofing.dry_in", "roofing.install", "roofing.edge_metal", "roofing.ridge_cap", "roofing.valleys", "roofing.cleanup"]);
  assert.ok(roof.lines.length && roof.lines.every((line: any) => tradeOf({ id: line.product_id }) === "roof"), JSON.stringify(roof.lines.map((line: any) => line.product_id)));
  const gutter = await accepted("gutter");
  assert.deepEqual(work(gutter), ["gutters.remove", "gutters.install"]);
  assert.deepEqual(gutter.work.map((row: any) => row.quantity), [160, 160]);
  assert.deepEqual([...new Set(gutter.lines.map((line: any) => tradeOf({ id: line.product_id })))], ["gutter"]);
  const siding = await accepted("siding");
  assert.deepEqual(work(siding), ["siding.remove", "siding.install"]);
  assert.deepEqual(siding.lines.map((line: any) => line.product_id).sort(), ["siding_panel", "siding_trim"]);
  const mixed = await accepted("mixed");
  assert.deepEqual(work(mixed), [...work(roof), "gutters.remove", "gutters.install", "siding.remove", "siding.install"]);
  assert.deepEqual([...new Set(mixed.lines.map((line: any) => tradeOf({ id: line.product_id })))].sort(), ["gutter", "roof", "siding"]);
});

test("a missing measurement leaves a line unresolved, never zero, and the recipe warns instead of failing", async () => {
  await priceBook();
  // A siding job with no wall measurements: the lines are there, with no quantity, saying what they need.
  const { result, params } = await generate("siding", {});
  assert.equal(result.ok, true);
  assert.deepEqual(result.unresolved, ["Vinyl siding (installed): needs wallNetArea (proposal_builder_measurements)", "Trim, corners and J-channel: needs wallTerminationsLf (proposal_builder_measurements)"]);
  const unresolved = leaves(params.scope_items).filter((line) => line.quantity_unresolved);
  assert.deepEqual(unresolved.map((line) => [itemOf(line), line.quantity]), [["siding_panel", ""], ["siding_trim", ""]]);
  // A gutter job with no gutter run and no eaves: unresolved too. With eaves, the run is priced along them.
  const gutters = await generate("gutter", { downspoutLf: 40 });
  const unmeasured = leaves(gutters.params.scope_items).filter((line) => line.quantity_unresolved).map(itemOf).sort();
  assert.deepEqual(unmeasured, ["gutter_removal", "gutter_replace"]);
  assert.ok(gutters.result.unresolved.every((line: string) => /needs gutterLf/.test(line)));
  const eaves = await generate("gutter", { eavesLf: 140, downspoutLf: 40 });
  assert.deepEqual(eaves.result.unresolved || [], []);
  assert.equal(Number(leaves(eaves.params.scope_items).find((line) => itemOf(line) === "gutter_replace").quantity), 140);
  // A roof still needs its area.
  const roof = await generate("roof", { eavesLf: 100 });
  assert.match(JSON.stringify(roof.result), /no roof area yet/);

  // The recipe orders nothing it cannot measure, and says so rather than failing.
  const outputs = await materials("tpl_instant_roofing_options", { ...params, measurement_structures: { structures: [{ id: "main", name: "Main house" }] } });
  assert.deepEqual(outputs.lines, []);
  assert.ok(outputs.warnings.some((warning: string) => /Missing a measurement for Vinyl siding/.test(warning)));
  assert.ok(outputs.warnings.some((warning: string) => /Missing wallNetArea/.test(warning)));
  assert.deepEqual(outputs.work.map((row: any) => [row.item, row.quantity]), [["siding.remove", undefined], ["siding.install", undefined]]);
  // A proposal with no accepted materials yet warns too.
  assert.ok((await materials("tpl_instant_roofing_options", { scope_items: [] })).warnings.some((warning: string) => /no physical price-book materials/.test(warning)));
});

test("the roof-only quick and package proposals order as before; another trade orders none of the roof", async () => {
  await priceBook();
  const roofOnly = await materials("tpl_instant_roofing_quick", { roof_squares: 20, waste_percent: 10, color: "charcoal" }, { eavesLf: 40, rakesLf: 40 });
  assert.deepEqual(roofOnly.lines.map((line: any) => [line.product_id, line.quantity]), [["gaf_hd", 22], ["underlayment", 22], ["starter", 80], ["drip_edge", 80]]);
  assert.equal(roofOnly.work[0].item, "roofing.tear_off");
  const gutterOnly = await materials("tpl_instant_roofing_quick", { scope_pieces: [GUTTERS], roof_squares: 20, waste_percent: 10 }, { gutterLf: 120 });
  assert.deepEqual(gutterOnly.lines, []);
  assert.deepEqual(gutterOnly.work.map((row: any) => [row.item, row.quantity]), [["gutters.remove", 120], ["gutters.install", 120]]);
  // The gutter estimate is a gutter job unless it says otherwise.
  assert.deepEqual((await materials("tpl_instant_roofing_gutters", { scope_items: [{ id: "gutter_replace", quantity: 120 }] }, { gutterLf: 120 })).work.map((row: any) => row.item), ["gutters.remove", "gutters.install"]);
});
