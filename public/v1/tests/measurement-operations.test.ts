// A project's default work order from its measurements alone (GP-294, operations/measurement-operations.ts): the
// materials from the measurement defaults, an unpriced unassigned labor list, the dumpster, and the work order document
// that drives them; gutters only for a report that measured them.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

const dir = await mkdtemp(path.join(os.tmpdir(), "measurement-operations-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_measurement_operations";
const owner = { orgId: ORG, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "platform.materials": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } } as any;
const unit = (value: number, of: string) => ({ value, unit: of, source: "manual" });
const ROOF = { roofSquares: unit(30, "roofing_square"), hipsLf: unit(60, "ft"), valleyLf: unit(20, "ft"), ridgesLf: unit(40, "ft"), eavesLf: unit(150, "ft"), rakesLf: unit(60, "ft"), sideWallLf: unit(23, "ft") };

let ready: Promise<void> | null = null;
function setup() {
  return ready ||= (async () => {
    const s = await import("../platform/storage.js");
    await s.createOrganization({ id: ORG, name: "Measurement operations" });
    await s.saveGlobal(ORG, { data: { app_flags: { platform: { expanded_access: true, materials: true } } } }, { replace: false });
    await enableExpandedPlatformFixture(ORG, { "platform.materials": true, "platform.pricebook": true, "platform.documents": true, "apps.equipment": true });
  })();
}
async function project(id: string, measurements?: object) {
  const s = await import("../platform/storage.js"), ds = await import("../platform/publication/datasets.js"), { systemPublicationContext } = await import("../platform/publication/context.js");
  await s.upsertDocument(ORG, "projects", { id, data: { title: id } });
  if (!measurements) return;
  const writer = systemPublicationContext({ kind: "module", organizationId: ORG, projectId: id, operations: ["datasets.save", "datasets.select", "datasets.value"], mode: "command" }), target = { scope: "project" as const, organizationId: ORG, projectId: id };
  const dataset = await ds.importMeasurementDataset(writer, target, { name: "FirstMeasure report", value: { measurements } });
  await ds.selectProjectDataset(writer, target, "measurements", dataset.id, Number((await s.readDocument(ORG, "projects", id)).revision));
}

test("a dumpster holds the debris: the smallest size that fits, else as many of the largest as it takes", async () => {
  const { dumpsters } = await import("../operations/measurement-operations.js");
  assert.deepEqual(dumpsters(12, [10, 15, 20, 30, 40]), { size: 15, count: 1 });
  assert.deepEqual(dumpsters(40, [40, 10]), { size: 40, count: 1 });
  assert.deepEqual(dumpsters(95, [10, 20, 40]), { size: 40, count: 3 });
  assert.equal(dumpsters(0, [10]), null);
});

test("a measured project gets its work order and the lists it drives, with no prices and nobody assigned", async () => {
  await setup();
  await project("roof", ROOF);
  const m = await import("../operations/measurement-operations.js"), storage = await import("../materials/storage.js"), docs = await import("../documents/storage.js");
  const result = await m.ensureMeasurementOperations(ORG, "roof", { trigger: "report" });
  assert.equal(result.status, "generated");
  assert.equal(result.gutters, false);
  assert.ok(result.material_set_id && result.labor_list_id && result.equipment_list_id && result.work_order_document_id);

  const lists = await storage.listProjectMaterialLists(ORG, "roof");
  const labor = lists.find((list: any) => list.id === result.labor_list_id) as any, equipment = lists.find((list: any) => list.id === result.equipment_list_id) as any;
  assert.equal(labor.resource_type, "labor");
  assert.equal(labor.title, "Labor", "GP-399: the labor list is named Labor");
  assert.equal(equipment.title, "Equipment", "GP-399: the equipment list is named Equipment");
  assert.deepEqual(labor.assignment.work_resource_ref || null, null, "nobody is assigned");
  const lines = labor.current_items.map((item: any) => [item.name, item.quantity, item.unit]);
  assert.ok(lines.some(([name, quantity, unit]: any) => name === "Edge metal" && quantity === 210 && unit === "lf"), "eaves and rakes of edge metal, as a piece of work");
  assert.ok(labor.current_items.every((item: any) => !Number(item.projected_unit_price) && !Number(item.projected_total)), "no line carries a price");
  assert.ok(labor.current_items.every((item: any) => item.metadata.covers?.length === 1), "each line covers its work item");
  assert.ok(!labor.current_items.some((item: any) => item.metadata.covers[0] === "disposal.debris"), "disposal is equipment, not labor");
  assert.equal(equipment.resource_type, "equipment");
  assert.deepEqual(equipment.current_items.map((item: any) => [item.name, item.quantity]), [["15 yd dumpster", 1]], "12 yd³ of debris from 30 squares goes in one 15 yd dumpster");

  const document = await docs.readDocumentInstance(ORG, result.work_order_document_id!);
  assert.equal(document.document_type, "work_order");
  const meta = document.metadata as any;
  assert.equal(meta.measurement_operations, true);
  assert.deepEqual(meta.drives.map((entry: any) => entry.resource_type), ["material", "labor", "equipment"], "the work order says it drives all three lists");
  const params = document.params as any;
  assert.deepEqual(params.columns.map((column: any) => column.key), ["list", "name", "quantity", "unit"], "prices are off: no rate or amount");
  assert.ok(!params.total_label, "and no total");

  // The lists account for what the job requires: the work is covered by labor lines, the debris by the dumpster.
  const { projectRequirements } = await import("../labor/requirements.js");
  const requirements = (await projectRequirements(ORG, "roof")).requirements as any[];
  const debris = requirements.find((row) => row.id === "disposal.debris" || row.item === "disposal.debris");
  assert.ok(debris && debris.status !== "open", "the dumpster provides the debris disposal");
  assert.ok(requirements.filter((row) => row.kind === "work").every((row) => row.status !== "open"), "every kind of work is on the labor list");

  // Nothing has changed: nothing is written again. Forced, a line someone added by hand stays.
  assert.equal((await m.ensureMeasurementOperations(ORG, "roof", { trigger: "open" })).status, "exists");
  await storage.createMaterialVersion(ORG, labor.id, { expected_revision: Number(labor.revision), reason: "supplement", add_items: [{ id: "by_hand", name: "Skylight reflash", quantity: 1, unit: "ea" }] }, owner);
  const again = await m.ensureMeasurementOperations(ORG, "roof", { trigger: "regenerate", force: true, auth: owner });
  assert.equal(again.labor_list_id, labor.id, "the same list, not a second one");
  const relisted = (await storage.listProjectMaterialLists(ORG, "roof")).filter((list: any) => list.resource_type === "labor") as any[];
  assert.equal(relisted.length, 1);
  assert.ok(relisted[0].current_items.some((item: any) => item.name === "Skylight reflash"), "a line added by hand is kept");
  assert.equal(relisted[0].current_items.filter((item: any) => item.name === "Edge metal").length, 1, "generated lines are replaced, not added again");

  // GP-399: a list whose name was cleared (or left a placeholder) gets its name back when generated again; a name
  // someone gave it is kept.
  const unnamed = relisted[0];
  await storage.patchMaterialList(ORG, unnamed.id, { expected_revision: Number(unnamed.revision), title: "", metadata: { ...unnamed.metadata, placeholder_title: true } }, owner);
  const equipmentNow = (await storage.listProjectMaterialLists(ORG, "roof")).find((list: any) => list.id === result.equipment_list_id) as any;
  await storage.patchMaterialList(ORG, equipmentNow.id, { expected_revision: Number(equipmentNow.revision), title: "Roll-offs" }, owner);
  await m.ensureMeasurementOperations(ORG, "roof", { trigger: "regenerate", force: true, auth: owner });
  const renamed = await storage.listProjectMaterialLists(ORG, "roof") as any[];
  const laborAfter = renamed.find((list) => list.id === unnamed.id), equipmentAfter = renamed.find((list) => list.id === result.equipment_list_id);
  assert.equal(laborAfter.title, "Labor");
  assert.notEqual(laborAfter.metadata.placeholder_title, true);
  assert.equal(equipmentAfter.title, "Roll-offs", "a name someone gave the list stays");
});

test("gutters are bought only for a report that measured them, in their own section", async () => {
  await setup();
  await project("gutters", ROOF);
  const d = await import("../materials/measurement-defaults.js"), calculus = await import("../materials/calculus.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  const ctx = userPublicationContext(owner, { projectId: "gutters" });
  const groups = async () => {
    const ledger = await calculus.readMaterialsLedger(ctx, "gutters");
    return (ledger.sets as any[]).find((set) => set.origin.type === "defaults").lines.filter((line: any) => line.group === "Gutters").map((line: any) => [line.key, line.order_quantity ?? line.quantity]);
  };
  await d.generateFromMeasurementDefaults(ctx, "gutters", {});
  assert.deepEqual(await groups(), [], "no gutters on the report, none in the list");
  const withGutters = await d.generateFromMeasurementDefaults(ctx, "gutters", { gutters: true });
  const found = new Map((await groups()) as [string, number][]);
  assert.equal(found.get("gutter"), 157.5, "150 ft of eaves and 5%");
  assert.equal(found.get("downspouts"), 5, "a downspout about every 35 ft");
  assert.ok((withGutters as any).work >= 2, "gutter work is part of the job too");
});

test("a project with no measurements gets nothing yet", async () => {
  await setup();
  await project("empty");
  const m = await import("../operations/measurement-operations.js");
  assert.equal((await m.ensureMeasurementOperations(ORG, "empty", { trigger: "open", auth: owner })).status, "unmeasured");
});

/** Shingles by default, cedar shake on a shake roof (GP-298): the organization's groups and question, nothing in code. */
function roofTypeVariants(settings: any) {
  const shingled = [{ measurement: "roof.squares", factor: 1 }, { measurement: "roof.flat_squares", factor: -1 }];
  settings.materials.rules.push(
    { key: "shakes", enabled: true, label: "Cedar shakes", group: "Shake", terms: shingled, waste: 10, package: { unit: "bundle", coverage: 0.25 }, product_id: "", product_type: "", alternatives: [] },
    { key: "shake_interlay", enabled: true, label: "Shake felt interlay", group: "Shake dry-in", terms: shingled, waste: 10, package: { unit: "roll", coverage: 2 }, product_id: "", product_type: "", alternatives: [] }
  );
  settings.labor.items = settings.labor.items.map((entry: any) => entry.item === "roofing.install" ? { ...entry, group: "Shingles" } : entry);
  settings.workflow = { enabled: true, title: "Scope of work", questions: [{ key: "roof_type", label: "What kind of roof is this?", default: "shingles", options: [{ value: "shingles", label: "Shingles" }, { value: "metal", label: "Metal" }, { value: "shake", label: "Shake" }, { value: "tile", label: "Tile" }] }] };
  settings.groups = [
    { name: "Shingles", applies_when: "Shingle roofs, not shake roofs.", when: [{ question: "roof_type", not_in: ["shake"] }] },
    { name: "Dry-in", applies_when: "Every roof but shake, which has its own dry-in.", when: [{ question: "roof_type", not_in: ["shake"] }] },
    { name: "Shake", applies_when: "Shake roofs only.", when: [{ question: "roof_type", in: ["shake"] }] },
    { name: "Shake dry-in", applies_when: "Shake roofs only, instead of Dry-in.", when: [{ question: "roof_type", in: ["shake"] }] }
  ];
  return settings;
}

test("scope-of-work variants (GP-298): no answers make the default lists, a shake answer the shake groups, kept on the work order", async () => {
  await setup();
  await project("variants", ROOF);
  const d = await import("../materials/measurement-defaults.js"), m = await import("../operations/measurement-operations.js"), docs = await import("../documents/storage.js");
  const calculus = await import("../materials/calculus.js"), storage = await import("../materials/storage.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  await d.saveMeasurementDefaults(ORG, { settings: roofTypeVariants(d.industryMeasurementDefaults()) });
  const ctx = userPublicationContext(owner, { projectId: "variants" });
  const materials = async () => new Set(((await calculus.readMaterialsLedger(ctx, "variants")).sets as any[]).find((set) => set.origin.type === "defaults").lines.map((line: any) => line.key));
  const labor = async () => ((await storage.listProjectMaterialLists(ORG, "variants")).find((list: any) => list.resource_type === "labor") as any).current_items.flatMap((item: any) => item.metadata.covers || []);

  const first = await m.ensureMeasurementOperations(ORG, "variants", { trigger: "report" });
  assert.equal(first.status, "generated");
  assert.deepEqual(first.scope?.answers.map((entry) => [entry.question, entry.value, entry.is_default]), [["roof_type", "shingles", true]], "nobody answered: the default");
  let keys = await materials();
  assert.ok(keys.has("shingles") && keys.has("underlayment") && keys.has("pipe_boots"), "the default formula: shingles, dry-in, and categories with no group");
  assert.ok(!keys.has("shakes") && !keys.has("shake_interlay"), "no shake groups on a shingle roof");
  assert.ok((await labor()).includes("roofing.install"));

  const shake = await m.ensureMeasurementOperations(ORG, "variants", { trigger: "regenerate", answers: { roof_type: "shake" }, auth: owner });
  assert.equal(shake.status, "generated", "new answers make the lists again");
  keys = await materials();
  assert.ok(keys.has("shakes") && keys.has("shake_interlay"), "the shake groups");
  assert.ok(!keys.has("shingles") && !keys.has("starter") && !keys.has("underlayment"), "and not the shingle ones");
  assert.ok(keys.has("pipe_boots") && keys.has("ridge_vent"), "categories with no group are on every job");
  assert.ok(!(await labor()).includes("roofing.install"), "labor in a shingle-only group is left out too");
  assert.deepEqual(shake.scope?.groups.filter((group) => group.applies).map((group) => group.name), ["Shake", "Shake dry-in"]);
  assert.deepEqual(((await docs.readDocumentInstance(ORG, shake.work_order_document_id!)).metadata as any).scope_answers, { roof_type: "shake" }, "the answers are kept on the work order");

  // The next visit keeps the job's answers rather than going back to the defaults.
  const again = await m.ensureMeasurementOperations(ORG, "variants", { trigger: "open", auth: owner });
  assert.equal(again.status, "exists");
  assert.equal(again.scope?.answers[0]?.value, "shake");
  // An answer the question does not offer is its default.
  await m.ensureMeasurementOperations(ORG, "variants", { trigger: "regenerate", answers: { roof_type: "thatch" }, auth: owner });
  assert.ok((await materials()).has("shingles"));
});

// GP-294 (Jack, instant dev report): a report already delivered when the project links it never had its measurements
// published to that project, so the work order was never made. Linking now publishes them before the event, and the
// generator publishes them itself for a project linked before that.
test("a project linking an already delivered report gets its measurements and its work order", async () => {
  await setup();
  const s = await import("../platform/storage.js"), fm = await import("../firstmeasure/storage.js"), m = await import("../operations/measurement-operations.js");
  const { systemPublicationContext } = await import("../platform/publication/context.js"), { effectiveProjectMeasurements } = await import("../platform/publication/firstmeasure-datasets.js");
  const events = await import("../firstmeasure/project-events.js");
  const xml = `<FACE id="roof"><POLYGON size="3000" pitch="6"/></FACE>`;
  const measured = (id: string) => effectiveProjectMeasurements(systemPublicationContext({ kind: "module", organizationId: ORG, projectId: id, operations: ["datasets.value"] }), id);
  for (const [report, project] of [["report_instant", "linked_now"], ["report_instant_old", "linked_before"]] as const) {
    await fm.createProject({ id: report, address: "5 Quick Street", organization_ref: { id: ORG } });
    await fm.saveStoredXml(report, xml);
    await fm.patchManifest(report, { status: "completed" });
  }
  // Linked through a project write: the measurements are the project's before anything hears the report arrived.
  const after = { title: "linked_now", measurement_project: { id: "report_instant", status: "completed" } };
  await s.upsertDocument(ORG, "projects", { id: "linked_now", data: after });
  await events.publishProjectReportLink(ORG, "linked_now", {}, after);
  assert.equal((await measured("linked_now")).status, "ready");
  // Linked before that fix: the generator publishes the report's measurements itself.
  await s.upsertDocument(ORG, "projects", { id: "linked_before", data: { title: "linked_before", measurement_project: { id: "report_instant_old" } } });
  assert.equal((await measured("linked_before")).status, "missing");
  const result = await m.ensureMeasurementOperations(ORG, "linked_before", { trigger: "open", auth: owner });
  assert.equal(result.status, "generated");
  assert.ok(result.work_order_document_id && result.labor_list_id, JSON.stringify(result));
  assert.equal((await measured("linked_before")).status, "ready");
});
