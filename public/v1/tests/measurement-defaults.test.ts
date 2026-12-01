import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

const dir = await mkdtemp(path.join(os.tmpdir(), "measurement-defaults-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_measurement_defaults";
const owner = { orgId: ORG, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "platform.materials": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } } as any;
const unit = (value: number, of: string) => ({ value, unit: of, source: "manual" });
// A 30 square hip roof with valleys, two flat squares over the porch and six steep squares.
const ROOF = { roofSquares: unit(30, "roofing_square"), flatRoofSquares: unit(2, "roofing_square"), pitch9to12Squares: unit(6, "roofing_square"), hipsLf: unit(60, "ft"), valleyLf: unit(20, "ft"), ridgesLf: unit(40, "ft"), eavesLf: unit(150, "ft"), rakesLf: unit(60, "ft"), sideWallLf: unit(23, "ft") };

test("the industry defaults are valid, and a rule cannot add feet to squares or read what roofing does not measure", async () => {
  const d = await import("../materials/measurement-defaults.js");
  const industry = d.industryMeasurementDefaults();
  assert.deepEqual(d.parseMeasurementDefaults(industry), industry);
  assert.equal(industry.materials.enabled && industry.labor.enabled, true, "an organization that never saved its own starts with both on");
  assert.deepEqual(industry.labor.items.map((entry) => entry.item), ["roofing.tear_off", "disposal.debris", "roofing.dry_in", "roofing.install", "roofing.edge_metal", "roofing.ridge_cap", "roofing.valleys", "roofing.wall_flashing", "roofing.cleanup"]);
  const mixed = structuredClone(industry); mixed.materials.rules[0]!.terms.push({ measurement: "roof.eave_length", factor: 1 });
  assert.throws(() => d.parseMeasurementDefaults(mixed), /different units/);
  const wall = structuredClone(industry); wall.materials.rules[0]!.terms = [{ measurement: "exterior_wall.net_area", factor: 1 }];
  assert.throws(() => d.parseMeasurementDefaults(wall), /not a roofing measurement/);
  const twice = structuredClone(industry); twice.labor.items.push({ item: "roofing.install", enabled: true });
  assert.throws(() => d.parseMeasurementDefaults(twice), /listed twice/);
  assert.throws(() => d.parseMeasurementDefaults({ ...industry, labor: { enabled: true, items: [{ item: "siding.install", enabled: true }] } }), /not roofing work/);
});

test("with no document, a project with just a roof report generates its materials and work from the organization's defaults", async () => {
  const s = await import("../platform/storage.js"), ds = await import("../platform/publication/datasets.js"), { systemPublicationContext, userPublicationContext } = await import("../platform/publication/context.js");
  const d = await import("../materials/measurement-defaults.js"), calculus = await import("../materials/calculus.js"), { projectScope, requiredWork } = await import("../labor/scope-artifacts.js");
  const history = await import("../history/storage.js");
  await s.createOrganization({ id: ORG, name: "Defaults" });
  await s.saveGlobal(ORG, { data: { app_flags: { platform: { expanded_access: true, materials: true } } } }, { replace: false });
  await enableExpandedPlatformFixture(ORG, { "platform.materials": true, "platform.pricebook": true });
  const pricebook = await import("../pricebook/storage.js"), book = await pricebook.getOrganizationPricebook(ORG);
  await pricebook.saveOrganizationCatalog(ORG, { ...book.catalog, items: [...book.catalog.items, { id: "our-shingle", kind: "atomic", name: "Our shingle", type: "Shingles", category: "shingle_roofs", unit: "bundle", unit_price: 55, internal_cost: 41 }] }, Number(book.manifest.revision));
  const project = async (id: string, measurements?: object) => {
    await s.upsertDocument(ORG, "projects", { id, data: { title: id } });
    if (!measurements) return;
    const writer = systemPublicationContext({ kind: "module", organizationId: ORG, projectId: id, operations: ["datasets.save", "datasets.select", "datasets.value"], mode: "command" }), target = { scope: "project" as const, organizationId: ORG, projectId: id };
    const dataset = await ds.importMeasurementDataset(writer, target, { name: "FirstMeasure report", value: { measurements } });
    await ds.selectProjectDataset(writer, target, "measurements", dataset.id, Number((await s.readDocument(ORG, "projects", id)).revision));
  };
  const ctx = (projectId: string) => userPublicationContext(owner, { projectId });
  // The shingles rule finds the organization's own shingle by type: the library product it names is not in this price book.
  const settings = d.industryMeasurementDefaults();
  settings.materials.rules[0]!.product_id = "";
  assert.equal((await d.saveMeasurementDefaults(ORG, { settings, expected_revision: 0 })).stored, true);
  await assert.rejects(() => d.saveMeasurementDefaults(ORG, { settings, expected_revision: 0 }), /changed these defaults/);

  await project("report_only", ROOF);
  const generated = await d.generateFromMeasurementDefaults(ctx("report_only"), "report_only");
  assert.equal(generated.status, "generated");
  const ledger = await calculus.readMaterialsLedger(ctx("report_only"), "report_only");
  const set = (ledger.sets as any[]).find((entry) => entry.id === (generated as any).set_id);
  assert.equal(set.origin.type, "defaults");
  const line = (key: string) => set.lines.find((entry: any) => entry.key === key);
  // Waste: 10% + 0.8% for each of the 2.67 ft of hip and valley per square + 3% of the 20% that is steep = 12.73%, to the half percent.
  assert.deepEqual([line("shingles").quantity, line("shingles").unit, line("shingles").order_quantity, line("shingles").order_unit], [31.5, "sq", 95, "bundle"], "28 shingled squares (flat ones excluded) plus 12.5% roof waste");
  assert.deepEqual([line("shingles").product_id, line("shingles").name, line("shingles").unit_cost], ["our-shingle", "Our shingle", 123], "a $41 bundle covers a third of a square");
  assert.match(line("shingles").explanation, /Roof squares 30 - Flat roof squares 2 sq \+ 12\.5% waste/);
  assert.deepEqual([line("starter").quantity, line("starter").order_quantity], [220.5, 2], "eaves and rakes plus 5%, in 120 ft bundles");
  assert.deepEqual([line("hip_ridge").quantity, line("hip_ridge").order_quantity], [105, 5]);
  assert.deepEqual([line("ice_water").quantity, line("ice_water").order_quantity], [187, 3], "one course along the eaves and one down each valley, plus 10% laps");
  assert.deepEqual([line("underlayment").quantity, line("underlayment").order_quantity], [30.8, 4]);
  assert.deepEqual([line("step_flashing").quantity, line("low_slope_cap").quantity], [25.3, 2.2]);
  assert.equal(line("headwall_flashing"), undefined, "a roof with no head walls needs no headwall flashing");
  assert.equal(line("drip_edge").product_id, "default:drip_edge", "a product the price book lacks keeps the default's own name");
  assert.ok(set.evaluations.at(-1).warnings.some((warning: string) => /penetrations/.test(warning)));
  // The work the job includes, sized by the scope set from the same measurements. No wall-flashing-free surprises: this roof has side walls.
  const work = requiredWork((await projectScope(ORG, "report_only")).sets, { measurements: { measurements: ROOF } });
  assert.deepEqual(work.map((row) => [row.item, row.quantity]), [["roofing.tear_off", 30], ["disposal.debris", 12], ["roofing.dry_in", 30], ["roofing.install", 30], ["roofing.edge_metal", 210], ["roofing.ridge_cap", 100], ["roofing.valleys", 20], ["roofing.wall_flashing", 23], ["roofing.cleanup", 1]]);
  assert.deepEqual(work[0]!.sources.map((source) => source.origin), ["defaults"]);
  const runs = await history.listGenerations(ORG, { project_id: "report_only" });
  assert.deepEqual(runs.map((run: any) => run.generator), ["materials.calculus"], "generating is recorded as the generator's run, so later edits can be told apart from it");

  // Generating again with changed defaults re-applies to the defaults as they now stand; the set is the same one.
  const changed = structuredClone(settings); changed.materials.waste.base_percent = 15;
  await d.saveMeasurementDefaults(ORG, { settings: changed });
  const again = await d.generateFromMeasurementDefaults(ctx("report_only"), "report_only");
  assert.equal((again as any).set_id, (generated as any).set_id);
  const after = ((await calculus.readMaterialsLedger(ctx("report_only"), "report_only")).sets as any[]).filter((entry) => entry.origin.type === "defaults");
  assert.equal(after.length, 1); assert.equal(after[0].lines.find((entry: any) => entry.key === "shingles").quantity, 32.9, "28 squares plus 17.5% waste");

  // A project the Project tab measured, with no dataset selected: its measurements come from the caller, as for pay sheets.
  await project("legacy");
  await assert.rejects(() => d.generateFromMeasurementDefaults(ctx("legacy"), "legacy"), /no roof measurements yet/);
  const legacy = await d.generateFromMeasurementDefaults(ctx("legacy"), "legacy", { legacy_measurements: { roofSquares: { value: 20, unit: "roofing_square" }, eavesLf: { value: 100, unit: "ft" }, bogus: { value: 9, unit: "ft" } } });
  assert.deepEqual([legacy.status, (legacy as any).measurement_source], ["generated", "project"]);
});

test("a dataset read from a FirstMeasure report takes the report's own waste for the roof-waste lines, once (GP-423)", async () => {
  const d = await import("../materials/measurement-defaults.js"), calculus = await import("../materials/calculus.js"), fm = await import("../firstmeasure/storage.js");
  const s = await import("../platform/storage.js"), ds = await import("../platform/publication/datasets.js"), { systemPublicationContext, userPublicationContext } = await import("../platform/publication/context.js");
  const { reportWastePercent } = await import("../platform/publication/firstmeasure-datasets.js");
  // What the PDF prints: the editor's saved waste, else its suggestion from the saved facets (+3 with hips), else nothing.
  assert.equal(reportWastePercent({ manualWastePct: 6, manualTotalFacets: 20 }), 6);
  assert.equal(reportWastePercent({ manualTotalFacets: 4 }), 6);
  assert.equal(reportWastePercent({ manualTotalFacets: 10, report: { materials: { linear: { hip: 40 } } } }), 11);
  assert.equal(reportWastePercent({ report: { materials: {} } }), null);
  await d.saveMeasurementDefaults(ORG, { settings: d.industryMeasurementDefaults() });
  const generate = async (id: string, reportId?: string) => {
    await s.upsertDocument(ORG, "projects", { id, data: { title: id } });
    const writer = systemPublicationContext({ kind: "module", organizationId: ORG, projectId: id, operations: ["datasets.save", "datasets.select", "datasets.value"], mode: "command" }), target = { scope: "project" as const, organizationId: ORG, projectId: id };
    const dataset = await ds.importMeasurementDataset(writer, target, { name: "FirstMeasure report", value: { measurements: ROOF, ...(reportId ? { artifacts: [{ id: reportId, kind: "firstmeasure.report" }] } : {}) } });
    await ds.selectProjectDataset(writer, target, "measurements", dataset.id, Number((await s.readDocument(ORG, "projects", id)).revision));
    const ctx = userPublicationContext(owner, { projectId: id });
    const generated = await d.generateFromMeasurementDefaults(ctx, id);
    const set = ((await calculus.readMaterialsLedger(ctx, id)).sets as any[]).find((entry) => entry.id === (generated as any).set_id);
    return (key: string) => set.lines.find((entry: any) => entry.key === key);
  };
  await fm.createProject({ id: "report_with_waste", address: "1 Waste Way", organization_ref: { id: ORG } });
  await fm.savePdfState("report_with_waste", { manualWastePct: 6, manualTotalFacets: 30, report: { materials: { linear: { hip: 60 } } } });
  const reported = await generate("waste_from_report", "report_with_waste");
  assert.equal(reported("shingles").quantity, 29.68, "28 shingled squares plus the report's 6%, not the organization's 12.5%");
  assert.match(reported("shingles").explanation, /sq \+ 6% waste \(roof waste from the measurement report\)$/);
  assert.equal(reported("underlayment").quantity, 30.8, "a rule with its own waste keeps it");
  // A report that saved no waste, or a dataset from anything else, keeps the organization's roof waste.
  await fm.createProject({ id: "report_without_waste", address: "2 Waste Way", organization_ref: { id: ORG } });
  assert.equal((await generate("waste_unsaved", "report_without_waste"))("shingles").quantity, 31.5);
  assert.match((await generate("waste_typed"))("shingles").explanation, /12\.5% waste \(roof waste from hips, valleys and pitch\)/);
});

test("labor switched off publishes no work, and both switched off publish nothing", async () => {
  const d = await import("../materials/measurement-defaults.js"), { userPublicationContext } = await import("../platform/publication/context.js"), { projectScope, requiredWork } = await import("../labor/scope-artifacts.js");
  const s = await import("../platform/storage.js"), ds = await import("../platform/publication/datasets.js"), { systemPublicationContext } = await import("../platform/publication/context.js");
  for (const id of ["no_labor", "nothing"]) {
    await s.upsertDocument(ORG, "projects", { id, data: { title: id } });
    const writer = systemPublicationContext({ kind: "module", organizationId: ORG, projectId: id, operations: ["datasets.save", "datasets.select", "datasets.value"], mode: "command" }), target = { scope: "project" as const, organizationId: ORG, projectId: id };
    const dataset = await ds.importMeasurementDataset(writer, target, { name: "Report", value: { measurements: ROOF } });
    await ds.selectProjectDataset(writer, target, "measurements", dataset.id, Number((await s.readDocument(ORG, "projects", id)).revision));
  }
  const settings = d.industryMeasurementDefaults(); settings.labor.enabled = false;
  await d.saveMeasurementDefaults(ORG, { settings });
  const result = await d.generateFromMeasurementDefaults(userPublicationContext(owner, { projectId: "no_labor" }), "no_labor");
  assert.deepEqual([result.status, (result as any).work, (result as any).lines > 10], ["generated", 0, true]);
  assert.deepEqual(requiredWork((await projectScope(ORG, "no_labor")).sets, { measurements: { measurements: ROOF } }), [], "no labor requirements, so the work order column has nothing to show");
  settings.materials.enabled = false;
  await d.saveMeasurementDefaults(ORG, { settings });
  assert.equal((await d.generateFromMeasurementDefaults(userPublicationContext(owner, { projectId: "nothing" }), "nothing")).status, "off");
  assert.deepEqual((await projectScope(ORG, "nothing")).sets, []);
  // Labor alone is a set with work and no material lines.
  settings.labor.enabled = true;
  await d.saveMeasurementDefaults(ORG, { settings });
  const labor = await d.generateFromMeasurementDefaults(userPublicationContext(owner, { projectId: "nothing" }), "nothing");
  assert.deepEqual([labor.status, (labor as any).lines, (labor as any).work], ["generated", 0, 9]);
});

test("a document that has published a scope overrides the defaults completely", async () => {
  const d = await import("../materials/measurement-defaults.js"), calculus = await import("../materials/calculus.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  const { projectScope } = await import("../labor/scope-artifacts.js"), s = await import("../platform/storage.js"), { contentHash } = await import("../platform/publication/validation.js");
  await d.saveMeasurementDefaults(ORG, { settings: d.industryMeasurementDefaults() });
  const ctx = userPublicationContext(owner, { projectId: "report_only" });
  assert.deepEqual((await projectScope(ORG, "report_only")).sets.map((set) => set.origin), ["defaults"]);
  // A document is accepted after the defaults were generated: its set joins the ledger beside them.
  const id = `materials_${contentHash("report_only").slice(0, 32)}`, row = await s.readDocument(ORG, calculus.CALCULUS_LEDGER, id);
  const ledger = row.data as any;
  ledger.sets.push({ id: "set_document", title: "Signed proposal", definition: { type: "materials_calculus", key: "signed", title: "Signed proposal", source: "return {outputs:{lines:[],warnings:[],work:[]}};", bindings: {}, inputSchema: { type: "object" }, defaults: {} }, document: {}, origin: { type: "document", title: "Signed proposal" }, revision: 1, lines: [], work: [{ item: "roofing.install" }], evaluations: [], history: [] });
  await s.upsertDocument(ORG, calculus.CALCULUS_LEDGER, { id, data: ledger, expected_revision: row.revision }, { replace: true });
  assert.deepEqual((await projectScope(ORG, "report_only")).sets.map((set) => [set.origin, set.work.map((entry) => entry.item)]), [["document", ["roofing.install"]]], "the document's scope is the whole scope: the defaults no longer count");
  assert.equal((await d.generateFromMeasurementDefaults(ctx, "report_only")).status, "document", "and they are not generated again");
});

test("a packaged rule is bought and priced in whole packages: 31 squares of cap nails is 2 pails, not 31", async () => {
  // The bug on dev: cap nails came out as 31 pails at $39 ($1,209) on a 31 square roof, and coil nails were priced for
  // 34.57 squares' worth ($77) rather than the two boxes bought.
  const d = await import("../materials/measurement-defaults.js"), calculus = await import("../materials/calculus.js"), { userPublicationContext, systemPublicationContext } = await import("../platform/publication/context.js");
  const s = await import("../platform/storage.js"), ds = await import("../platform/publication/datasets.js"), pricebook = await import("../pricebook/storage.js");
  const book = await pricebook.getOrganizationPricebook(ORG);
  await pricebook.saveOrganizationCatalog(ORG, { ...book.catalog, items: [...book.catalog.items,
    { id: "lib-cap-nails-1", kind: "atomic", name: "Plastic cap nails 1 in (about 3,000 per pail)", type: "fasteners", category: "accessories", unit: "pail", unit_price: 39, internal_cost: 39 },
    { id: "lib-coil-nails-1.25", kind: "atomic", name: "Coil roofing nails 1-1/4 in, 7,200 per box", type: "fasteners", category: "accessories", unit: "box", unit_price: 49.98, internal_cost: 49.98 }] }, Number(book.manifest.revision));
  const industry = d.industryMeasurementDefaults(), rule = (key: string) => industry.materials.rules.find((entry) => entry.key === key)!;
  assert.deepEqual(rule("cap_nails").package, { unit: "pail", coverage: 20 }, "a pail of about 3,000 caps at roughly 150 a square");
  assert.deepEqual(rule("coil_nails").package, { unit: "box", coverage: 20 }, "a box of 7,200 at about 320 nails a square");
  await d.saveMeasurementDefaults(ORG, { settings: industry });
  const id = "packaged_31";
  await s.upsertDocument(ORG, "projects", { id, data: { title: id } });
  const writer = systemPublicationContext({ kind: "module", organizationId: ORG, projectId: id, operations: ["datasets.save", "datasets.select", "datasets.value"], mode: "command" }), target = { scope: "project" as const, organizationId: ORG, projectId: id };
  // 35 squares with 4 flat: 31 shingled squares, a plain roof with the base 10% waste.
  const dataset = await ds.importMeasurementDataset(writer, target, { name: "Report", value: { measurements: { roofSquares: unit(35, "roofing_square"), flatRoofSquares: unit(4, "roofing_square"), eavesLf: unit(150, "ft"), ridgesLf: unit(40, "ft") } } });
  await ds.selectProjectDataset(writer, target, "measurements", dataset.id, Number((await s.readDocument(ORG, "projects", id)).revision));
  const ctx = userPublicationContext(owner, { projectId: id });
  await d.generateFromMeasurementDefaults(ctx, id);
  const set = ((await calculus.readMaterialsLedger(ctx, id)).sets as any[]).find((entry) => entry.origin.type === "defaults");
  const line = (key: string) => set.lines.find((entry: any) => entry.key === key);
  const cap = line("cap_nails"), coil = line("coil_nails");
  assert.deepEqual([cap.quantity, cap.unit, cap.order_quantity, cap.order_unit, cap.unit_cost, calculus.lineCost(cap)], [31, "sq", 2, "pail", 1.95, 78], "31 squares at 20 a pail: 2 pails at $39");
  assert.deepEqual([coil.quantity, coil.order_quantity, coil.order_unit, calculus.lineCost(coil)], [34.1, 2, "box", 99.96], "31 squares plus 10% waste at 20 a box: 2 boxes at $49.98");
  // The Materials tab shows the same totals.
  const { nativeCalculusAPI } = await import("../../libraries/apps/materials/calculus-native.js" as string);
  const native = nativeCalculusAPI({ projects: { list: async () => ({ material_lists: [] }) }, lists: {}, orders: {}, request: async () => ({ ledger: await calculus.readMaterialsLedger(ctx, id) }) }, () => id);
  const grid = (await native.projects.list(ORG, id)).material_lists.find((list: any) => list.id === set.id).current_items;
  assert.deepEqual(grid.filter((item: any) => /nails/.test(item.name)).map((item: any) => [item.order_quantity, item.order_unit, item.projected_total]), [[2, "box", 99.96], [2, "pail", 78]]);
  assert.equal(calculus.lineCost({ quantity: 10, unit_cost: 4 } as any), 40, "an unpackaged line costs its own quantity");
  assert.equal(calculus.lineCost({ quantity: 10 } as any), null, "an unpriced line has no cost, not zero");
  // An order is in whole packages, so it is priced per package.
  const ledger = await calculus.readMaterialsLedger(ctx, id);
  const ordered = await calculus.materialsCommand(ctx, id, { key: "order_nails", expected_revision: ledger.revision, operation: "order", input: { supplier: "ABC Supply", lines: [{ set_id: set.id, line_id: cap.id, quantity: 2 }, { set_id: set.id, line_id: coil.id, quantity: 2 }] } });
  assert.deepEqual((ordered.ledger.orders.at(-1) as any).lines.map((allocation: any) => allocation.unit_cost), [39, 49.98]);
});

test("a line can depend on the roof (GP-296): cases on its pitch or measurements, squares over a pitch and counts bought on every roof", async () => {
  const d = await import("../materials/measurement-defaults.js"), calculus = await import("../materials/calculus.js"), { userPublicationContext, systemPublicationContext } = await import("../platform/publication/context.js");
  const s = await import("../platform/storage.js"), ds = await import("../platform/publication/datasets.js"), pricebook = await import("../pricebook/storage.js");
  const book = await pricebook.getOrganizationPricebook(ORG);
  await pricebook.saveOrganizationCatalog(ORG, { ...book.catalog, items: [...book.catalog.items, { id: "our-ns", kind: "atomic", name: "GAF Timberline NS", type: "Shingles", category: "shingle_roofs", unit: "bundle", unit_price: 50, internal_cost: 36 }] }, Number(book.manifest.revision));
  const settings = d.industryMeasurementDefaults(), rule = (key: string) => settings.materials.rules.find((entry) => entry.key === key)!;
  assert.deepEqual([...new Set(settings.materials.rules.map((entry) => entry.group))], ["Shingles", "Dry-in", "Flashing", "Ventilation", "Fasteners", "Accessories", "Low slope", "Gutters"], "a roofer's categories");
  assert.deepEqual([rule("pipe_boots").terms, rule("pipe_boots").fixed], [[], 3], "pipe boots are not measured: a usual count");
  // "GAF Timberline NS on roofs under 10/12; 4 bundles a square for the squares over 10/12."
  rule("shingles").terms = [{ measurement: "roof.squares_at_pitch", factor: 1, pitch: { above: 2, up_to: 10 } }];
  rule("shingles").cases = [{ when: [{ pitch: "main", op: "<", value: 10 }], product_id: "our-ns", label: "GAF Timberline NS" }];
  settings.materials.rules.splice(1, 0, { key: "steep_shingles", enabled: true, label: "Steep shingles", group: "Shingles", terms: [{ measurement: "roof.squares_at_pitch", factor: 1, pitch: { above: 10 } }], waste: 0, package: { unit: "bundle", coverage: 0.25 }, product_id: "", product_type: "", alternatives: [] });
  rule("valley_metal").cases = [{ when: [{ measurement: "roof.valley_length", op: "=", value: 0 }], skip: true }];
  assert.deepEqual(d.parseMeasurementDefaults(settings), settings, "the cases round-trip");
  await d.saveMeasurementDefaults(ORG, { settings });

  const described = d.describeMeasurementRule(d.parseMeasurementDefaults(settings).materials.rules[0]!, (entry) => entry.product_id === "our-ns" ? "GAF Timberline NS" : "");
  assert.equal(described.summary, "Squares over 2/12 up to 10/12 with the roof's waste. 3 bundles a square. When the main pitch is under 10/12: GAF Timberline NS. Otherwise as above.");
  assert.deepEqual(described.formula.map((entry) => entry.when), ["if main pitch < 10/12", "otherwise"]);
  assert.equal(described.formula[1]!.expression, "⌈ Squares over 2/12 up to 10/12 × (1 + roof waste) × 3 ⌉ bundles");
  assert.match(d.describeMeasurementRule(rule("valley_metal")).summary, /When the roof has no valleys: not bought\./);
  assert.match(d.describeMeasurementRule(d.industryMeasurementDefaults().materials.rules.find((entry) => entry.key === "pipe_boots")!).summary, /^3 on every roof\.$/);
  assert.equal(d.describeMeasurementRule({ ...rule("paint"), fixed: 2, package: { unit: "tube", coverage: 1 } }).summary, "2 tubes on every roof.");

  const generate = async (id: string, measurements: object) => {
    await s.upsertDocument(ORG, "projects", { id, data: { title: id } });
    const writer = systemPublicationContext({ kind: "module", organizationId: ORG, projectId: id, operations: ["datasets.save", "datasets.select", "datasets.value"], mode: "command" }), target = { scope: "project" as const, organizationId: ORG, projectId: id };
    const dataset = await ds.importMeasurementDataset(writer, target, { name: "Report", value: { measurements } });
    await ds.selectProjectDataset(writer, target, "measurements", dataset.id, Number((await s.readDocument(ORG, "projects", id)).revision));
    const ctx = userPublicationContext(owner, { projectId: id });
    await d.generateFromMeasurementDefaults(ctx, id);
    const set = ((await calculus.readMaterialsLedger(ctx, id)).sets as any[]).find((entry) => entry.origin.type === "defaults");
    return { line: (key: string) => set.lines.find((entry: any) => entry.key === key), warnings: set.evaluations.at(-1).warnings as string[] };
  };
  // A report with exact pitches: 20 squares at 6/12 and 10 at 12/12, so the main pitch is 6/12.
  const exact = await generate("pitched", { roofSquares: unit(30, "roofing_square"), pitch6Squares: unit(20, "roofing_square"), pitch12Squares: unit(10, "roofing_square"), eavesLf: unit(150, "ft"), ridgesLf: unit(40, "ft") });
  assert.deepEqual([exact.line("shingles").name, exact.line("shingles").product_id, exact.line("shingles").quantity], ["GAF Timberline NS", "our-ns", 22.2], "the case's product, for the 20 squares up to 10/12 plus 11% roof waste (a third of the roof is steep)");
  assert.match(exact.line("shingles").explanation, /Squares over 2\/12 up to 10\/12 20 sq .*\(the main pitch is under 10\/12\)/);
  assert.deepEqual([exact.line("steep_shingles").quantity, exact.line("steep_shingles").order_quantity, exact.line("steep_shingles").order_unit], [10, 40, "bundle"], "4 bundles a square for the 10 squares over 10/12");
  assert.equal(exact.line("valley_metal"), undefined, "no valleys, no valley metal");
  assert.deepEqual([exact.line("pipe_boots").quantity, exact.line("paint").quantity, exact.line("sealant").order_quantity], [3, 2, 3], "counts on every roof; a tube of sealant every 10 squares");
  // A report with bands only: its main band (over 8/12 up to 12/12) cannot say whether the pitch is under 10/12.
  const banded = await generate("banded", { roofSquares: unit(30, "roofing_square"), pitch9to12Squares: unit(20, "roofing_square"), pitch4to6Squares: unit(10, "roofing_square"), valleyLf: unit(20, "ft"), eavesLf: unit(150, "ft") });
  assert.notEqual(banded.line("shingles").name, "GAF Timberline NS", "an undecided case is not used");
  assert.ok(banded.warnings.some((warning) => /pitch only in bands/.test(warning)));
  assert.ok(banded.warnings.some((warning) => /only whole bands were counted/.test(warning)), "squares up to 10/12 cannot be cut from a band that runs to 12/12");
  assert.ok(banded.line("valley_metal"), "a roof with valleys keeps its valley metal");

  const broken = (change: (rules: any[]) => void) => { const copy = structuredClone(settings) as any; change(copy.materials.rules); return () => d.parseMeasurementDefaults(copy); };
  assert.throws(broken((rules) => { rules[0].terms = [{ measurement: "roof.squares", factor: 1, pitch: { above: 10 } }]; }), /only squares at each pitch/);
  assert.throws(broken((rules) => { rules[0].cases = [{ when: [{ pitch: "main", op: "<", value: 4 }] }]; }), /changes nothing/);
  assert.throws(broken((rules) => { rules[0].terms = []; rules[0].cases = []; }), /needs measurements to add or a count/);
  assert.throws(broken((rules) => { rules[0].cases = [{ when: [{ measurement: "exterior_wall.net_area", op: ">", value: 0 }], skip: true }]; }), /not a roofing measurement/);
});

test("the assistant edits the calculations one line at a time with its material_calculations tools (GP-296)", async () => {
  const d = await import("../materials/measurement-defaults.js"), { materialCalculationsTools, materialCalculationsConversationContext } = await import("../materials/calculations-assistant.js");
  await d.saveMeasurementDefaults(ORG, { settings: d.industryMeasurementDefaults() });
  const tool = (name: string) => materialCalculationsTools.find((entry) => entry.name === name)!;
  const run = (): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: "owner", ctx: owner, subjectId: "material-calculations", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
  // An organization that never saved its own gets the industry defaults, as plain JSON (no undefined parts).
  const fresh: any = await tool("material_calculations_read").execute({ ...run(), orgId: "org_never_saved", ctx: { ...owner, orgId: "org_never_saved" } }, {}, "k0");
  assert.equal(fresh.saved_by_organization, false);
  assert.deepEqual(JSON.parse(JSON.stringify(fresh)), fresh, "a tool result is finite JSON");
  const read: any = await tool("material_calculations_read").execute(run(), {}, "k1");
  assert.deepEqual(read.categories.map((entry: any) => entry.category).slice(0, 3), ["Shingles", "Dry-in", "Flashing"]);
  assert.match(read.categories[0].lines[0].plain, /^Roof squares with the roof's waste, not counting flat roof squares\. 3 bundles a square\./);
  const shingles = structuredClone(read.categories[0].lines[0].rule);
  shingles.cases = [{ when: [{ pitch: "main", op: "<", value: 10 }], label: "GAF Timberline NS" }];
  const turn = run();
  const saved: any = await tool("material_calculations_save_line").execute(turn, { line: JSON.stringify(shingles) }, "k2");
  assert.equal(saved.ok, true);
  assert.match(saved.line.plain, /When the main pitch is under 10\/12: GAF Timberline NS/);
  assert.deepEqual(turn.renders, [{ type: "material_calculation", list: "materials", key: "shingles", revision: saved.revision }], "the editor is told which line changed");
  const added: any = await tool("material_calculations_save_line").execute(run(), { line: JSON.stringify({ key: "drip_edge_extra", label: "Extra drip edge", group: "Dry-in", terms: [{ measurement: "roof.rake_length", factor: 1 }], waste: 5 }), before: "underlayment" }, "k3");
  assert.equal(added.ok, true);
  const rules = (await d.readMeasurementDefaults(ORG)).settings.materials.rules.map((entry) => entry.key);
  assert.equal(rules.indexOf("drip_edge_extra") + 1, rules.indexOf("underlayment"));
  const refused: any = await tool("material_calculations_save_line").execute(run(), { line: JSON.stringify({ ...shingles, terms: [{ measurement: "roof.eave_length", factor: 1 }, { measurement: "roof.squares", factor: 1 }] }) }, "k4");
  assert.equal(refused.ok, false); assert.match(refused.errors[0], /different units/);
  const removed: any = await tool("material_calculations_remove_line").execute(run(), { key: "drip_edge_extra" }, "k5");
  assert.equal(removed.ok, true);
  assert.equal((await d.readMeasurementDefaults(ORG)).settings.materials.rules.some((entry) => entry.key === "drip_edge_extra"), false);
  const products: any = await tool("material_calculations_products").execute(run(), { search: "timberline ns" }, "k6");
  assert.ok(products.products.some((entry: any) => entry.id === "our-ns" && entry.name === "GAF Timberline NS"));
  assert.match(await materialCalculationsConversationContext(owner, "material-calculations"), /Calculations editor[^]*about its materials/);
  assert.equal(await materialCalculationsConversationContext(owner, "main"), "");
  const clerk = { ...owner, role: "member", accessProfile: { roles: [] }, permissions: { view_projects: true } };
  const denied: any = await tool("material_calculations_read").execute({ ...run(), ctx: clerk }, {}, "k7");
  assert.equal(denied.ok, false, "it needs manage_company_settings");
});

test("the same editor covers the default work order's labor and equipment (GP-296)", async () => {
  const d = await import("../materials/measurement-defaults.js"), { materialCalculationsTools, materialCalculationsConversationContext } = await import("../materials/calculations-assistant.js");
  await d.saveMeasurementDefaults(ORG, { settings: d.industryMeasurementDefaults() });
  const described = d.describeWorkOrderDefaults(d.industryMeasurementDefaults());
  const labor = (item: string) => described.labor.items.find((entry) => entry.item === item)!;
  assert.equal(labor("roofing.edge_metal").summary, "Eaves and rakes, in ft. Only on roofs that have them.");
  assert.equal(labor("disposal.debris").summary, "0.4 cubic yards per roof square, for each layer torn off (1 if not known). Part of tear off old roofing.");
  assert.equal(labor("roofing.cleanup").summary, "Once a job.");
  assert.match(described.equipment.summary, /smallest dumpster that holds the tear-off debris \(10, 15, 20, 30 or 40 yd\)/);
  const tool = (name: string) => materialCalculationsTools.find((entry) => entry.name === name)!;
  const run = (): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: "owner", ctx: owner, subjectId: "labor-calculations", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
  const read: any = await tool("material_calculations_read").execute(run(), {}, "l0");
  assert.equal(read.labor.items.length, 9); assert.equal(read.equipment.dumpster.label, "Dumpster");
  assert.equal(read.labor.items.every((entry: any) => entry.standard === true), true, "every organization starts with the standard sizing");
  const turn = run();
  const off: any = await tool("calculations_labor_save").execute(turn, { items: JSON.stringify([{ item: "roofing.valleys", listed: false }]) }, "l1");
  assert.equal(off.ok, true); assert.equal(off.labor.includes("Valleys"), false);
  assert.deepEqual(turn.renders, [{ type: "material_calculation", list: "labor", key: "roofing.valleys", revision: off.revision }]);
  assert.equal((await d.readMeasurementDefaults(ORG)).settings.labor.items.find((entry) => entry.item === "roofing.valleys")!.enabled, false);
  const bogus: any = await tool("calculations_labor_save").execute(run(), { items: JSON.stringify([{ item: "siding.install", listed: true }]) }, "l2");
  assert.equal(bogus.ok, false);
  const roll: any = await tool("calculations_equipment_save").execute(run(), { equipment: JSON.stringify({ label: "Roll-off", sizes: [30, 10, 20, 20] }) }, "l3");
  assert.equal(roll.ok, true);
  assert.deepEqual((await d.readMeasurementDefaults(ORG)).settings.equipment.dumpster, { label: "Roll-off", sizes: [10, 20, 30] });
  assert.match(await materialCalculationsConversationContext(owner, "labor-calculations"), /conversation about its labor/);
  assert.match(await materialCalculationsConversationContext(owner, "equipment-calculations"), /about the equipment/);
  await d.saveMeasurementDefaults(ORG, { settings: d.industryMeasurementDefaults() });
});

test("a roof report's materials page is the organization's measurement defaults evaluated against the report's own totals (GP-297)", async () => {
  const s = await import("../platform/storage.js"), ds = await import("../platform/publication/datasets.js"), { systemPublicationContext, userPublicationContext } = await import("../platform/publication/context.js");
  const d = await import("../materials/measurement-defaults.js"), calculus = await import("../materials/calculus.js"), r = await import("../materials/report-materials.js");
  const { measurementPayloadFromSavedReport } = await import("../platform/publication/firstmeasure-datasets.js");
  const REPORT_ORG = "org_report_materials";
  await s.createOrganization({ id: REPORT_ORG, name: "Report materials" });
  await enableExpandedPlatformFixture(REPORT_ORG, { "platform.materials": true, "platform.pricebook": true });
  // The page's own totals, as the editor saves them: 30 squares, 2 of them flat, 6 steep.
  const report = { materials: { totalSquares: 30, squares: { "0/12": 2, "6/12": 22, "10/12": 6 }, linear: { hip: 60, valley: 20, ridge: 40, eave: 150, rake: 60, side_wall: 23 } } };
  const manifest = (gutters: boolean) => ({ id: "report_materials_report", organization_ref: { id: REPORT_ORG }, include_gutter_measurements: gutters }) as any;

  // An organization that never saved its own formula keeps the report's own page.
  const untouched = await r.reportMaterials(manifest(false), { report });
  assert.deepEqual([untouched!.applies, untouched!.stored, untouched!.lines.length], [false, false, 0]);

  await d.saveMeasurementDefaults(REPORT_ORG, { settings: d.industryMeasurementDefaults() });
  // Its own formula, but the flag is off (the default, and production's): still the report's own page.
  const unflagged = (await r.reportMaterials(manifest(false), { report }))!;
  assert.deepEqual([unflagged.applies, unflagged.stored, unflagged.lines.length], [false, true, 0], "firstmeasure.report_org_materials is off");
  await enableExpandedPlatformFixture(REPORT_ORG, { "platform.materials": true, "platform.pricebook": true, "firstmeasure.report_org_materials": true });
  const page = (await r.reportMaterials(manifest(false), { report }))!;
  assert.deepEqual([page.applies, page.stored, page.low_slope], [true, true, true]);
  const line = (key: string) => page.lines.find((entry) => entry.key === key)!;
  assert.deepEqual([line("shingles").quantity, line("shingles").unit, line("shingles").order_quantity, line("shingles").order_unit, line("shingles").group], [31.5, "sq", 95, "bundle", "Shingles"], "28 shingled squares plus 12.5% roof waste, in bundles");
  assert.deepEqual([line("low_slope_cap").quantity, line("low_slope_cap").low_slope, line("shingles").low_slope], [2.2, true, false], "the flat squares' lines are the low-slope page's");
  assert.equal(page.lines.some((entry) => entry.group === "Gutters"), false, "no gutter lines for a report without gutters");
  const withGutters = (await r.reportMaterials(manifest(true), { report }))!;
  assert.deepEqual(withGutters.lines.filter((entry) => entry.group === "Gutters").map((entry) => [entry.key, entry.quantity]).slice(0, 2), [["gutter", 157.5], ["downspouts", 150]]);
  assert.equal((await r.reportMaterials(manifest(true), { report, gutters: false }))!.lines.some((entry) => entry.group === "Gutters"), false, "the page's own gutter switch wins");

  // Exactly what the Operations Materials list generates for a project measured by the same report.
  const id = "report_materials_project";
  await s.upsertDocument(REPORT_ORG, "projects", { id, data: { title: id } });
  const writer = systemPublicationContext({ kind: "module", organizationId: REPORT_ORG, projectId: id, operations: ["datasets.save", "datasets.select", "datasets.value"], mode: "command" }), target = { scope: "project" as const, organizationId: REPORT_ORG, projectId: id };
  const dataset = await ds.importMeasurementDataset(writer, target, { name: "FirstMeasure report", value: { measurements: measurementPayloadFromSavedReport({ report }) } });
  await ds.selectProjectDataset(writer, target, "measurements", dataset.id, Number((await s.readDocument(REPORT_ORG, "projects", id)).revision));
  const ctx = userPublicationContext({ ...owner, orgId: REPORT_ORG }, { projectId: id });
  for (const gutters of [false, true]) {
    const generated = await d.generateFromMeasurementDefaults(ctx, id, { gutters });
    const set = ((await calculus.readMaterialsLedger(ctx, id)).sets as any[]).find((entry) => entry.id === (generated as any).set_id);
    const facts = (lines: any[]) => lines.map((entry) => [entry.key, entry.name, entry.group, entry.quantity, entry.unit, entry.order_quantity, entry.order_unit]);
    assert.deepEqual(facts((await r.reportMaterials(manifest(gutters), { report }))!.lines), facts(set.lines), `the report shows the Ops list's lines (gutters ${gutters})`);
  }

  // A later change to the formula shows on the next report.
  const changed = d.industryMeasurementDefaults();
  changed.materials.rules = changed.materials.rules.filter((entry) => !entry.key.startsWith("low_slope"));
  changed.materials.rules[0]!.label = "Our shingles";
  await d.saveMeasurementDefaults(REPORT_ORG, { settings: changed });
  const later = (await r.reportMaterials(manifest(false), { report }))!;
  assert.equal(later.low_slope, false, "with no low-slope rules the report follows the formula's groups on one page");
  assert.equal(later.lines.find((entry) => entry.key === "shingles")!.name, "Our shingles");
});

test("scope-of-work variants (GP-298) are optional data: questions with defaults and plain-English groups, checked against each other", async () => {
  const d = await import("../materials/measurement-defaults.js"), v = await import("../materials/scope-variants.js"), { flowDefinitionSchema } = await import("../flows/contracts.js");
  const base = d.industryMeasurementDefaults();
  assert.equal(base.workflow, undefined, "off by default: no questions");
  assert.equal(base.groups, undefined);
  assert.deepEqual(v.resolveScopeAnswers(base, { roof_type: "shake" }), {}, "with no questions there is nothing to answer");
  const workflow = { enabled: true, title: "Scope of work", questions: [{ key: "roof_type", label: "What kind of roof is this?", default: "shingles", options: [{ value: "shingles", label: "Shingles" }, { value: "shake", label: "Shake" }] }] };
  const groups = [{ name: "Shake", applies_when: "Shake roofs only.", when: [{ question: "roof_type", in: ["shake"] }] }, { name: "Shingles", applies_when: "Not shake roofs.", when: [{ question: "roof_type", not_in: ["shake"] }] }];
  const settings = d.parseMeasurementDefaults({ ...base, workflow, groups });
  assert.deepEqual(d.parseMeasurementDefaults(settings), settings, "round-trips");
  assert.deepEqual(v.resolveScopeAnswers(settings), { roof_type: "shingles" });
  assert.deepEqual(v.resolveScopeAnswers(settings, { roof_type: "shake", other: "x" }), { roof_type: "shake" }, "an unknown question is dropped");
  assert.equal(v.scopeGroupApplies(settings, "shake", { roof_type: "shake" }), true, "group names ignore case");
  assert.equal(v.scopeGroupApplies(settings, "Shingles", { roof_type: "shake" }), false);
  assert.equal(v.scopeGroupApplies(settings, "Accessories", { roof_type: "shake" }), true, "a category with no group is on every job");
  assert.deepEqual(v.describeScope(settings, { roof_type: "shake" }).groups.map((group) => [group.name, group.when, group.applies]), [["Shake", "What kind of roof is this: Shake", true], ["Shingles", "What kind of roof is this: not Shake", false]]);
  // The same questions as a flow the flow library accepts, should it host the form.
  const flow = flowDefinitionSchema.parse(v.scopeFlowDefinition(settings));
  assert.deepEqual(flow.steps[0]!.blocks.map((block: any) => [block.key, block.input, block.options.map((option: any) => option.id)]), [["roof_type", "select", ["shingles", "shake"]]]);
  // The calculation's rules carry their group's conditions, and its defaults the default answers.
  const calculus = d.measurementDefaultsCalculus({ ...settings, materials: { ...settings.materials, rules: settings.materials.rules.filter((rule) => rule.group === "Shingles").slice(0, 1) } }, []);
  assert.deepEqual((calculus.defaults.rules[0] as any).applies, [{ question: "roof_type", not_in: ["shake"] }]);
  assert.deepEqual(calculus.defaults.answers, { roof_type: "shingles" });

  const invalid = (change: Record<string, unknown>, pattern: RegExp) => assert.throws(() => d.parseMeasurementDefaults({ ...base, workflow, groups, ...change }), pattern);
  invalid({ workflow: { ...workflow, questions: [{ ...workflow.questions[0], default: "metal" }] } }, /default \(metal\) is not one of its answers/);
  invalid({ groups: [{ name: "Shake", when: [{ question: "roof_pitch", in: ["steep"] }] }] }, /does not ask/);
  invalid({ groups: [{ name: "Shake", when: [{ question: "roof_type", in: ["thatch"] }] }] }, /thatch is not an answer/);
  invalid({ groups: [groups[0], { ...groups[0], name: "shake " }] }, /Two groups are called/);
  invalid({ groups: [{ name: "Shake", when: [{ question: "roof_type" }] }] }, /needs \(in\) or excludes/);
});

test("the assistant builds scope-of-work variants with its tools, switches the editor's tab and is launched with a starting context (GP-298)", async () => {
  const d = await import("../materials/measurement-defaults.js"), a = await import("../materials/scope-variants-assistant.js"), { materialCalculationsConversationContext } = await import("../materials/calculations-assistant.js");
  await d.saveMeasurementDefaults(ORG, { settings: d.industryMeasurementDefaults() });
  const tool = (name: string) => a.scopeVariantsTools.find((entry) => entry.name === name)!;
  const run = (): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: "owner", ctx: owner, subjectId: "material-calculations", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
  const before: any = await tool("material_calculations_variants_read").execute(run(), {}, "v1");
  assert.equal(before.set_up, false, "nothing is set up by default");
  assert.equal(before.categories.find((entry: any) => entry.name === "Dry-in").when, "every job");

  const turn = run();
  const workflow = { title: "Scope of work", questions: [{ key: "roof_type", label: "What kind of roof is this?", default: "shingles", options: [{ value: "shingles", label: "Shingles" }, { value: "metal", label: "Metal" }, { value: "shake", label: "Shake" }] }] };
  const asked: any = await tool("material_calculations_workflow_save").execute(turn, { workflow: JSON.stringify(workflow) }, "v2");
  assert.equal(asked.ok, true);
  assert.deepEqual(turn.renders, [{ type: "material_calculations_view", tab: "workflow", revision: asked.revision }], "the editor switches to the workflow tab");
  assert.equal((await tool("material_calculations_group_save").execute(run(), { group: JSON.stringify({ name: "Dry-in", applies_when: "Every roof but shake.", when: [{ question: "roof_type", not_in: ["shake"] }] }) }, "v3") as any).ok, true);
  const copy = run();
  const copied: any = await tool("material_calculations_copy_group").execute(copy, { from: "Dry-in", group: JSON.stringify({ name: "Shake dry-in", applies_when: "Shake roofs only, instead of Dry-in.", when: [{ question: "roof_type", in: ["shake"] }] }) }, "v4");
  assert.equal(copied.ok, true);
  const settings = (await d.readMeasurementDefaults(ORG)).settings;
  const shakeLines = settings.materials.rules.filter((rule) => rule.group === "Shake dry-in");
  assert.deepEqual(shakeLines.map((rule) => rule.key), ["drip_edge_shake_dry_in", "ice_water_shake_dry_in", "underlayment_shake_dry_in"]);
  assert.ok(copy.renders.some((render: any) => render.type === "material_calculation" && render.key === "underlayment_shake_dry_in"), "each copied line is shown landing");
  const bad: any = await tool("material_calculations_group_save").execute(run(), { group: JSON.stringify({ name: "Tile", when: [{ question: "roof_type", in: ["tile"] }] }) }, "v5");
  assert.equal(bad.ok, false, "an answer the question does not offer is refused");
  assert.match(bad.errors[0], /tile is not an answer/);
  const labor: any = await tool("material_calculations_labor_group").execute(run(), { items: ["roofing.dry_in"], group: "Dry-in" }, "v6");
  assert.equal(labor.ok, true);

  // "I want to modify how we do shake roofs": the tags say which categories, and the editor brings them up.
  const read: any = await tool("material_calculations_variants_read").execute(run(), {}, "v7");
  const shake = read.categories.filter((entry: any) => /shake/i.test(entry.applies_when) && /: Shake$/.test(entry.when)).map((entry: any) => entry.name);
  assert.deepEqual(shake, ["Shake dry-in"]);
  assert.deepEqual(read.categories.find((entry: any) => entry.name === "Dry-in").labor_items, ["roofing.dry_in"]);
  const view = run();
  assert.equal((await tool("material_calculations_show").execute(view, { tab: "materials", groups: shake, lists: ["materials", "labor"] }, "v8") as any).ok, true);
  assert.deepEqual(view.renders, [{ type: "material_calculations_view", tab: "materials", groups: ["Shake dry-in"], lists: ["materials", "labor"] }]);
  assert.equal((await tool("material_calculations_show").execute(run(), { tab: "materials", groups: ["Thatch"] }, "v9") as any).ok, false);
  const preview: any = await tool("material_calculations_workflow_preview").execute(run(), { answers: JSON.stringify({ roof_type: "shake" }) }, "v10");
  assert.deepEqual(preview.groups.filter((group: any) => group.applies).map((group: any) => group.name), ["Shake dry-in"]);
  assert.equal(preview.flow.steps[0].blocks[0].key, "roof_type");

  // Launch parameters: a topic gets its own conversation, opened with the launcher's message, and the assistant its context.
  assert.throws(() => a.parseCalculationsLaunch({ tab: "prices" }));
  const launch = a.parseCalculationsLaunch({ topic: "roof_type_variants", lists: ["materials", "workflow"], tab: "workflow", context: "We are setting up roof-type variants.", opening: "Let's set up how your lists change by roof type." });
  const { ensureMaterialCalculationsConversation, MATERIAL_CALCULATIONS_OPENING } = await import("../materials/calculations-assistant.js");
  await import("../assistant/capabilities.js"); // registers apps.assistant
  const person = { ...owner, capabilities: { effectiveByKey: { ...owner.capabilities?.effectiveByKey, "apps.assistant": true } } };
  const thread: any = await a.ensureLaunchedCalculationsConversation(person, launch, ensureMaterialCalculationsConversation as any, MATERIAL_CALCULATIONS_OPENING);
  assert.equal(thread.subject_id, "material-calculations:roof_type_variants");
  const again: any = await a.ensureLaunchedCalculationsConversation(person, launch, ensureMaterialCalculationsConversation as any, MATERIAL_CALCULATIONS_OPENING);
  assert.equal(again.id, thread.id, "the same topic reopens its conversation");
  const context = await materialCalculationsConversationContext(owner, "material-calculations:roof_type_variants");
  assert.match(context, /Calculations editor/);
  assert.match(context, /We are setting up roof-type variants\./);
  assert.match(context, /opened showing: materials, workflow, on workflow/);
  assert.doesNotMatch(await materialCalculationsConversationContext(owner, "material-calculations"), /How the editor was opened/);
});

test("labor and equipment have per-organization formulas like materials, for the Ops lists only (GP-296)", async () => {
  const d = await import("../materials/measurement-defaults.js"), { materialCalculationsTools } = await import("../materials/calculations-assistant.js"), { userPublicationContext, systemPublicationContext } = await import("../platform/publication/context.js");
  const s = await import("../platform/storage.js"), ds = await import("../platform/publication/datasets.js"), { projectScope, requiredWork } = await import("../labor/scope-artifacts.js");
  await d.saveMeasurementDefaults(ORG, { settings: d.industryMeasurementDefaults() });
  const tool = (name: string) => materialCalculationsTools.find((entry) => entry.name === name)!;
  const run = (): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: "owner", ctx: owner, subjectId: "labor-calculations", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
  // Edge metal from the eaves only; install counted 1.25 times on a roof whose main pitch is over 9/12; no valleys item on a roof without valleys.
  const eaves: any = await tool("calculations_labor_formula").execute(run(), { formula: JSON.stringify({ item: "roofing.edge_metal", terms: [{ measurement: "roof.eave_length", factor: 1 }] }) }, "f1");
  assert.equal(eaves.ok, true); assert.equal(eaves.line.plain, "Eaves, in ft.");
  const steep: any = await tool("calculations_labor_formula").execute(run(), { formula: JSON.stringify({ item: "roofing.install", terms: [{ measurement: "roof.squares", factor: 1 }], cases: [{ when: [{ pitch: "steepest", op: ">", value: 9 }], terms: [{ measurement: "roof.squares", factor: 1.25 }] }] }) }, "f2");
  assert.equal(steep.ok, true); assert.match(steep.line.plain, /When the steepest pitch is over 9\/12: 1\.25 × roof squares/);
  const jacks: any = await tool("calculations_equipment_item").execute(run(), { item: JSON.stringify({ key: "roof_jacks", label: "Roof jacks", unit: "pair", enabled: true, terms: [{ measurement: "roof.squares_at_pitch", factor: 0.5, pitch: { above: 7 } }] }) }, "f3");
  assert.equal(jacks.ok, true); assert.match(jacks.equipment.items[0].plain, /0\.5 × squares over 7\/12, in pairs/);
  const settings = (await d.readMeasurementDefaults(ORG)).settings;
  const described = d.describeWorkOrderDefaults(settings);
  assert.deepEqual(described.labor.items.find((entry) => entry.item === "roofing.install")!.formula.map((row) => row.expression), ["1.25 × Roof squares sq", "Roof squares sq"]);
  assert.equal(described.labor.items.find((entry) => entry.item === "roofing.valleys")!.standard, true);
  assert.throws(() => d.parseMeasurementDefaults({ ...settings, labor: { enabled: true, items: [{ item: "gutters.install", enabled: true }] } }), /give it a formula/, "work outside roofing needs its own formula");
  assert.doesNotThrow(() => d.parseMeasurementDefaults({ ...settings, labor: { enabled: true, items: [{ item: "gutters.install", enabled: true, terms: [{ measurement: "roof.eave_length", factor: 1 }] }] } }));
  assert.throws(() => d.parseMeasurementDefaults({ ...settings, equipment: { ...settings.equipment, items: [{ key: "lift", label: "Lift", unit: "day", enabled: true }] } }), /needs measurements to add or a count/);

  const id = "labor_formulas";
  await s.upsertDocument(ORG, "projects", { id, data: { title: id } });
  const writer = systemPublicationContext({ kind: "module", organizationId: ORG, projectId: id, operations: ["datasets.save", "datasets.select", "datasets.value"], mode: "command" }), target = { scope: "project" as const, organizationId: ORG, projectId: id };
  const value = { measurements: { ...ROOF, pitch6Squares: unit(20, "roofing_square"), pitch10Squares: unit(10, "roofing_square") } };
  const dataset = await ds.importMeasurementDataset(writer, target, { name: "Report", value });
  await ds.selectProjectDataset(writer, target, "measurements", dataset.id, Number((await s.readDocument(ORG, "projects", id)).revision));
  await d.generateFromMeasurementDefaults(userPublicationContext(owner, { projectId: id }), id);
  const work = new Map(requiredWork((await projectScope(ORG, id)).sets, { measurements: value }).map((row) => [row.item, row.quantity]));
  assert.equal(work.get("roofing.edge_metal"), 150, "the organization's formula: eaves only, not eaves and rakes");
  assert.equal(work.get("roofing.install"), 37.5, "30 squares counted 1.25 times: the steepest pitch is 10/12");
  assert.equal(work.get("roofing.dry_in"), 30, "an item with no formula keeps the standard sizing");
  const equipment = await d.evaluateEquipmentFormulas(settings, value);
  assert.deepEqual(equipment.lines.map((line) => [line.label, line.quantity, line.unit]), [["Roof jacks", 5, "pair"]], "a pair for every 2 of the 10 squares at 10/12");
  // The roof report's materials page never carries labor or equipment.
  const { evaluateMeasurementDefaults } = await import("../materials/report-materials.js");
  const report = await evaluateMeasurementDefaults(ORG, value, { force: true });
  assert.equal(report.lines.some((line) => /edge metal|install|jacks/i.test(line.name)), false);
  await d.saveMeasurementDefaults(ORG, { settings: d.industryMeasurementDefaults() });
});

test("the editor's conversation opens short, ends on a question with suggested replies, and an untouched old opening is replaced (GP-304)", async () => {
  const { ensureMaterialCalculationsConversation } = await import("../materials/calculations-assistant.js");
  const storage = await import("../agents/storage.js");
  await import("../assistant/capabilities.js"); // registers apps.assistant
  const person = { ...owner, userId: "gp304", capabilities: { effectiveByKey: { ...owner.capabilities?.effectiveByKey, "apps.assistant": true } } };
  // A conversation opened before GP-304, never written in: one long opening and the old title.
  const old = await storage.createAgentThread({ agent_id: "assistant", organization_id: ORG, subject_id: "labor-calculations", title: "Labor calculations", created_by_user_id: "gp304" });
  await storage.appendAgentMessage("assistant", ORG, String(old!.id), { role: "assistant", content: "This is the labor every new work order lists from its roof report: a long opening.", data: { source: "calculations_opening", focus: "labor" } });
  const thread: any = await ensureMaterialCalculationsConversation(person, "labor");
  assert.equal(thread.id, old!.id, "the same conversation");
  assert.equal(thread.title, "Ops configuration");
  const lines = await storage.listAgentMessages("assistant", ORG, thread.id);
  assert.equal(lines.length, 2, "two lines (GP-305)");
  assert.ok(lines.every((line: any) => line.role === "assistant" && line.data.source === "calculations_opening" && String(line.content).length <= 140), "short lines");
  assert.match(String((lines[0] as any).content), /^Hi!/);
  assert.ok((lines[1] as any).data.suggested_replies.length >= 2, "the last line offers suggested replies");
  // Opening again changes nothing; once the person has written, the conversation is theirs and is kept.
  await ensureMaterialCalculationsConversation(person, "labor");
  assert.deepEqual((await storage.listAgentMessages("assistant", ORG, thread.id)).map((line: any) => line.id), lines.map((line: any) => line.id));
  await storage.appendAgentMessage("assistant", ORG, thread.id, { role: "user", content: "We don't do gutters" });
  await ensureMaterialCalculationsConversation(person, "labor");
  assert.equal((await storage.listAgentMessages("assistant", ORG, thread.id)).length, 3);
  const materials: any = await ensureMaterialCalculationsConversation(person, "materials");
  const first = await storage.listAgentMessages("assistant", ORG, materials.id);
  assert.equal(materials.title, "Ops configuration");
  assert.equal((first.at(-1)!.data as any).upload.label, "Attach my material sheet");
  // GP-310: the first question asks for the brand, with the brands to tap and a placeholder saying another can be typed.
  assert.deepEqual((first.at(-1)!.data as any).suggested_replies, ["GAF", "Owens Corning", "CertainTeed", "Malarkey"]);
  assert.match(String((first.at(-1)!.data as any).composer_placeholder), /type any other brand/i);
});

test("the assistant sets its reply's suggested replies and the composer's placeholder with a question (GP-310)", async () => {
  const { materialCalculationsTools } = await import("../materials/calculations-assistant.js");
  const options = materialCalculationsTools.find((entry) => entry.name === "calculations_reply_options")!;
  const run: any = { ctx: owner, renders: [] };
  await options.execute(run, { placeholder: "Or type any other brand...", suggested_replies: ["GAF", "Owens Corning", "", "CertainTeed", "Malarkey", "IKO"] }, "k1");
  await options.execute(run, { placeholder: "Or type your own waste percent..." }, "k2");
  assert.deepEqual(run.renders, [{ type: "reply_options", composer_placeholder: "Or type your own waste percent..." }], "one per reply: the last call wins");
  run.renders = [];
  await options.execute(run, { placeholder: "x", suggested_replies: ["A", "B", "C", "D", "E"] }, "k3");
  assert.equal(run.renders[0].suggested_replies.length, 4, "at most 4");
  const signedOut: any = await options.execute({ ctx: null, renders: [] } as any, { placeholder: "x" }, "k4");
  assert.ok(signedOut.error || signedOut.ok === false, "a signed-in user is required");
});

test("the starter line buys the shingle maker's coloured starter for a designer shingle, black starter otherwise (GP-307)", async () => {
  const d = await import("../materials/measurement-defaults.js"), roofing = await import("../pricebook/setups/roofing.js"), { materialLibrary } = await import("../materials/material-library.js");
  const s = await import("../platform/storage.js"), pricebook = await import("../pricebook/storage.js");
  const industry = d.industryMeasurementDefaults(), starter = industry.materials.rules.find((rule) => rule.key === "starter")!;
  assert.equal(starter.product_id, "lib-starter-gaf-prostart");
  // Every coloured starter the default names is one in the roofing catalog; Presidential Shake shows its starter course.
  const marks = roofing.roofingProductAttributes();
  assert.ok(starter.alternatives.length >= 2 && starter.alternatives.every((entry) => entry.when.rule === "shingles" && entry.when.attribute === "reveals_starter" && marks.get(entry.product_id)?.colored_starter), "coloured starters from the catalog");
  assert.ok(starter.alternatives.some((entry) => entry.product_id === "lib-starter-ct-presidential"), "CertainTeed's Presidential Starter");
  assert.equal(marks.get("lib-shingle-ct-presidential-shake")?.reveals_starter, true);
  assert.equal(marks.get("lib-shingle-gaf-hdz"), undefined, "an ordinary architectural shingle shows no starter");
  const library = new Set(materialLibrary("roofing").items.map((item) => item.id));
  for (const id of ["lib-shingle-ct-presidential-shake", "lib-starter-ct-presidential", "lib-starter-gaf-startermatch"]) assert.ok(library.has(id), `${id} is in the material library`);

  // A price book as the material library seeds it: library ids, makers, and no attributes of its own.
  const ORG2 = "org_gp307_starter";
  await s.createOrganization({ id: ORG2, name: "Starter" });
  const book = await pricebook.getOrganizationPricebook(ORG2);
  const item = (id: string, name: string, type: string, manufacturer: string, cost: number) => ({ id, kind: "atomic", name, type, manufacturer, category: "shingle_roofs", unit: "bundle", unit_price: cost, internal_cost: cost });
  await pricebook.saveOrganizationCatalog(ORG2, { ...book.catalog, items: [
    item("lib-shingle-gaf-hdz", "GAF Timberline HDZ", "Shingles", "GAF", 41), item("lib-shingle-ct-presidential-shake", "CertainTeed Presidential Shake", "Shingles", "CertainTeed", 62),
    item("lib-shingle-gaf-grand-sequoia", "GAF Grand Sequoia", "Shingles", "GAF", 60),
    item("lib-starter-gaf-prostart", "GAF Pro-Start", "Starter", "GAF", 54.97), item("lib-starter-gaf-startermatch", "GAF StarterMatch", "Starter", "GAF", 110),
    item("lib-starter-ct-presidential", "CertainTeed Presidential Starter", "Starter", "CertainTeed", 70)
  ] }, Number(book.manifest.revision));
  const items = await d.pricebookItems(ORG2);
  assert.deepEqual(items.find((entry) => entry.id === "lib-shingle-ct-presidential-shake")!.attributes, { reveals_starter: true }, "marked from the catalog");
  const line = (shingle: string) => {
    const copy = structuredClone(industry); copy.materials.rules.find((rule) => rule.key === "shingles")!.product_id = shingle;
    return d.measurementDefaultsCalculus(copy, items).defaults.rules.find((rule: any) => rule.key === "starter")! as any;
  };
  // Presidential takes CertainTeed's own coloured starter, though GAF's is listed first; in its own bundle.
  assert.equal(line("lib-shingle-ct-presidential-shake").product.id, "lib-starter-ct-presidential");
  assert.deepEqual(line("lib-shingle-ct-presidential-shake").package, { unit: "bundle", coverage: 36.67 });
  assert.equal(line("lib-shingle-gaf-grand-sequoia").product.id, "lib-starter-gaf-startermatch");
  assert.equal(line("lib-shingle-gaf-hdz").product.id, "lib-starter-gaf-prostart", "HDZ keeps black Pro-Start");
  assert.deepEqual(line("lib-shingle-gaf-hdz").package, { unit: "bundle", coverage: 120 });
  // Without a coloured starter in the price book the line stays black.
  assert.equal(d.measurementDefaultsCalculus(structuredClone(industry), items.filter((entry) => !entry.id.startsWith("lib-starter-") || entry.id === "lib-starter-gaf-prostart")).defaults.rules.find((rule: any) => rule.key === "starter")!.product!.id, "lib-starter-gaf-prostart");

  // In plain words for the assistant, products by their price book names.
  assert.equal(d.alternativesText(starter, industry.materials.rules, items), "When the architectural shingles show their starter course: GAF StarterMatch or CertainTeed Presidential Starter instead, whichever matches their maker.");
  assert.equal(d.alternativesText(industry.materials.rules.find((rule) => rule.key === "hip_ridge")!, industry.materials.rules, items), "");
  assert.equal(d.alternativesText(starter, industry.materials.rules, []), "", "no coloured starter in the price book: nothing to say (GP-305)");
});
