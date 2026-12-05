import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

const dir = await mkdtemp(path.join(os.tmpdir(), "labor-quantities-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const q = await import("../labor/quantities.js");
const { evaluatePaySheet, paySheetInputSchema } = await import("../labor/pay-sheets.js");
const d = await import("../materials/measurement-defaults.js");

// Jack's job: 12.7613 squares, 11.31 of them steep.
const roof = { measurements: { roofSquares: { value: 12.7613, unit: "roofing_square" }, pitch9to12Squares: { value: 11.31, unit: "roofing_square" }, eavesLf: { value: 140, unit: "ft" } } };
const sheet = (patch: Record<string, unknown> = {}) => ({ id: "sheet", revision: 1, ...paySheetInputSchema.parse({
  subject: { type: "resource_group", id: "crew" }, name: "Crew", schema_ids: ["roofing"],
  inputs: [{ name: "squares", source: { kind: "measurement", definition: "roof.squares" } }, { name: "steep_squares", source: { kind: "measurement", definition: "roof.squares_9_to_12" }, required: false }, { name: "eaves", source: { kind: "measurement", definition: "roof.eave_length" }, required: false }, { name: "layers", source: { kind: "manual" }, required: false }],
  entries: [{ label: "Tear off and install", kind: "piece_rate", unit: "sq", rate_cents: 6500, input: "squares" }, { label: "Steep adder", kind: "piece_rate", unit: "sq", rate_cents: 1000, input: "steep_squares" }, { label: "Drip edge", kind: "piece_rate", unit: "ft", rate_cents: 50, input: "eaves" }, { label: "Extra layer", kind: "piece_rate", unit: "sq", rate_cents: 2500, input: "layers" }],
  ...patch
}) }) as any;
const quantities = (patch: Record<string, unknown> = {}) => ({ ...q.industryLaborQuantities(), roof_waste_percent: 10, roof_waste_source: "report" as const, ...patch });
const line = (evaluation: ReturnType<typeof evaluatePaySheet>, label: string) => evaluation.lines.find((entry) => entry.label === label)!;

test("a quantity rounds to its step, in its direction, and a hair over a step is that step", () => {
  const up = { increment: 1, direction: "up" } as const;
  assert.equal(q.roundQuantity(12.7613, up), 13);
  assert.equal(q.roundQuantity(14.000000000001, up), 14, "floating point noise is not another square");
  assert.equal(q.roundQuantity(14, up), 14);
  assert.equal(q.roundQuantity(12.2, { increment: 0.5, direction: "up" }), 12.5);
  assert.equal(q.roundQuantity(12.7613, { increment: 1, direction: "nearest" }), 13);
  assert.equal(q.roundQuantity(12.7613, { increment: 1, direction: "down" }), 12);
  assert.equal(q.roundQuantity(12.7613, "none"), 12.7613);
  assert.equal(q.roundQuantity(12.7613, undefined), 12.7613);
});

test("the industry default for work orders is the roof's waste and whole squares, rounded up", () => {
  assert.deepEqual(q.industryLaborQuantities(), { waste: "roof", rounding: { increment: 1, direction: "up" } });
  assert.deepEqual(d.industryMeasurementDefaults().labor.quantities, q.industryLaborQuantities());
  // Settings an organization saved before the setting existed read as the default.
  const industry = d.industryMeasurementDefaults();
  const { quantities: _quantities, ...older } = industry.labor;
  assert.deepEqual(d.parseMeasurementDefaults({ ...industry, labor: older }).labor.quantities, q.industryLaborQuantities());
  // It is a setting: an organization may pay exact squares with no waste.
  assert.deepEqual(d.parseMeasurementDefaults({ ...industry, labor: { ...older, quantities: { waste: 0, rounding: "none" } } }).labor.quantities, { waste: 0, rounding: "none" });
  assert.throws(() => d.parseMeasurementDefaults({ ...industry, labor: { ...older, quantities: { waste: 0, rounding: { increment: 0, direction: "up" } } } }));
  assert.match(d.describeLaborQuantities(q.industryLaborQuantities()), /roof's waste .*rounded up to a whole square/);
  assert.equal(d.describeWorkOrderDefaults(industry).labor.quantities.summary, d.describeLaborQuantities(industry.labor.quantities));
});

test("a work order pays roof squares with the roof's waste, rounded up to a whole square", () => {
  const evaluation = evaluatePaySheet(sheet(), { measurements: roof, manual: { layers: 1.3 }, quantities: quantities() });
  // 12.7613 × 1.10 = 14.04 → 15; 11.31 × 1.10 = 12.44 → 13.
  assert.deepEqual([line(evaluation, "Tear off and install").quantity, line(evaluation, "Tear off and install").total_cents, line(evaluation, "Tear off and install").waste_percent, line(evaluation, "Tear off and install").exact_quantity], [15, 15 * 6500, 10, 14.0374]);
  assert.deepEqual([line(evaluation, "Steep adder").quantity, line(evaluation, "Steep adder").total_cents], [13, 13 * 1000]);
  // Waste is for roof area: a length gets none unless its input asks for it, though a measured piece rate still rounds.
  assert.deepEqual([line(evaluation, "Drip edge").quantity, line(evaluation, "Drip edge").waste_percent], [140, undefined]);
  // A number typed for the job is paid as typed.
  assert.deepEqual([line(evaluation, "Extra layer").quantity, line(evaluation, "Extra layer").total_cents], [1.3, 3250]);
});

test("with no roof waste for the job, squares take none and still round", () => {
  const evaluation = evaluatePaySheet(sheet(), { measurements: roof, quantities: quantities({ roof_waste_percent: null }) });
  assert.deepEqual([line(evaluation, "Tear off and install").quantity, line(evaluation, "Tear off and install").waste_percent], [13, undefined]);
});

test("an organization's own setting, and a sheet's own input or entry, replace the default", () => {
  const exact = evaluatePaySheet(sheet(), { measurements: roof, quantities: quantities({ waste: 0, rounding: "none" }) });
  assert.equal(line(exact, "Tear off and install").quantity, 12.7613);
  assert.equal(line(exact, "Tear off and install").total_cents, Math.round(12.7613 * 6500));
  const fixed = evaluatePaySheet(sheet(), { measurements: roof, quantities: quantities({ waste: 5, rounding: { increment: 0.5, direction: "up" } }) });
  assert.deepEqual([line(fixed, "Tear off and install").quantity, line(fixed, "Tear off and install").waste_percent], [13.5, 5], "12.7613 × 1.05 = 13.40, up to the half square");

  const own = sheet({
    inputs: [{ name: "squares", source: { kind: "measurement", definition: "roof.squares" }, waste: 0 }, { name: "steep_squares", source: { kind: "measurement", definition: "roof.squares_9_to_12" }, required: false }, { name: "eaves", source: { kind: "measurement", definition: "roof.eave_length" }, required: false, waste: 5 }],
    entries: [{ label: "Tear off and install", kind: "piece_rate", unit: "sq", rate_cents: 6500, input: "squares", rounding: "none" }, { label: "Steep adder", kind: "piece_rate", unit: "sq", rate_cents: 1000, input: "steep_squares" }, { label: "Drip edge", kind: "piece_rate", unit: "ft", rate_cents: 50, input: "eaves" }]
  });
  const overridden = evaluatePaySheet(own, { measurements: roof, quantities: quantities() });
  assert.equal(line(overridden, "Tear off and install").quantity, 12.7613, "this sheet pays measured squares exactly");
  assert.equal(line(overridden, "Steep adder").quantity, 13, "its other entries keep the organization's");
  assert.deepEqual([line(overridden, "Drip edge").quantity, line(overridden, "Drip edge").waste_percent], [147, 5], "an input may add waste to a length");
  assert.throws(() => paySheetInputSchema.parse({ subject: { type: "resource_group", id: "crew" }, name: "Crew", inputs: [{ name: "layers", source: { kind: "manual" }, waste: 5 }] }), /only a measurement has/);
});

test("evaluated without the organization's settings, a sheet reads measurements exactly as recorded", () => {
  const evaluation = evaluatePaySheet(sheet(), { measurements: roof });
  assert.deepEqual([line(evaluation, "Tear off and install").quantity, line(evaluation, "Steep adder").quantity], [12.7613, 11.31]);
});

test("the organization's roof waste is the same figure the material calculation works out", () => {
  const waste = d.industryMeasurementDefaults().materials.waste;
  // 10% base, plus 3% × 11.31 / 12.7613 steep = 12.66, to the half percent.
  assert.equal(d.organizationRoofWaste(waste, roof), 12.5);
  assert.equal(d.organizationRoofWaste(waste, { measurements: {} }), null);
  assert.equal(d.organizationRoofWaste(waste, { measurements: { roofSquares: { value: 30, unit: "roofing_square" } } }), 10);
});

test("a project's work order reads the organization's setting and the roof's waste", async () => {
  const s = await import("../platform/storage.js"), datasets = await import("../platform/publication/datasets.js");
  const { systemPublicationContext } = await import("../platform/publication/context.js");
  const { projectPayContext } = await import("../labor/pay-sheet-publication.js");
  const ORG = "org_quantities";
  await s.createOrganization({ id: ORG, name: "Quantities" });
  await s.saveGlobal(ORG, { data: { app_flags: { platform: { expanded_access: true, materials: true } } } }, { replace: false });
  await enableExpandedPlatformFixture(ORG, { "platform.materials": true, "platform.pricebook": true });
  await s.upsertDocument(ORG, "projects", { id: "job", data: { title: "10583 Thornview Dr" } });
  const writer = systemPublicationContext({ kind: "module", organizationId: ORG, projectId: "job", operations: ["datasets.save", "datasets.select", "datasets.value"], mode: "command" });
  const target = { scope: "project" as const, organizationId: ORG, projectId: "job" };
  const dataset = await datasets.importMeasurementDataset(writer, target, { name: "Manual", value: roof });
  await datasets.selectProjectDataset(writer, target, "measurements", dataset.id, Number((await s.readDocument(ORG, "projects", "job")).revision));

  // No report prints a waste for these measurements, so the roof's waste is the organization's.
  const context = await projectPayContext(ORG, "job");
  assert.deepEqual(context.quantities, { ...q.industryLaborQuantities(), roof_waste_percent: 12.5, roof_waste_source: "organization" });
  const evaluation = evaluatePaySheet(sheet(), context);
  assert.deepEqual([line(evaluation, "Tear off and install").quantity, line(evaluation, "Steep adder").quantity], [15, 13], "12.7613 × 1.125 = 14.36 → 15; 11.31 × 1.125 = 12.72 → 13");

  // An organization that pays exact squares with no waste says so once, in its defaults.
  const settings = d.industryMeasurementDefaults();
  await d.saveMeasurementDefaults(ORG, { settings: { ...settings, labor: { ...settings.labor, quantities: { waste: 0, rounding: "none" } } } });
  const exact = evaluatePaySheet(sheet(), await projectPayContext(ORG, "job"));
  assert.equal(line(exact, "Tear off and install").quantity, 12.7613);
});
