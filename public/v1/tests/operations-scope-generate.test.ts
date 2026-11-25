import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { PublicationContext } from "../platform/publication/contracts.js";

// Operations setup "What does this project need?" generates its lines through the
// published `operations.scope.generate` action. A fresh organization (price book
// materialized from the global market book, no saved measurements) must get a
// default estimate, through the same action path the browser uses.
const ORG = "ops_generate";
let root: string;
let storage: typeof import("../platform/storage.js");
const auth = { orgId: ORG, userId: "owner", role: "owner", permissions: { "*": true }, capabilities: { effectiveByKey: { "platform.materials": true, "platform.documents": true, "platform.pricebook": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } };
const ctx = { auth, organizationId: ORG, executionKind: "api", mode: "command" } as unknown as PublicationContext;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "operations-generate-"));
  process.env.NODE_ENV = "test"; process.env.PLATFORM_STORAGE_ROOT = root; process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(root, "pricebook");
  storage = await import("../platform/storage.js");
  await storage.createOrganization({ id: ORG });
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  await import("../platform/capability_defs.js");
  await (await import("./helpers/platform-fixture.js")).enableExpandedPlatformFixture(ORG, { "platform.materials": true, "platform.documents": true, "platform.pricebook": true });
});
after(async () => {
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores();
  await (await import("../platform/publication/bindings.js")).closeBindingStoreForTests();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const leaves = (row: any): any[] => (Array.isArray(row.children) && row.children.length ? row.children.flatMap(leaves) : [row]);

test("a fresh organization generates a default estimate through the published action", async () => {
  const p = `project_${randomUUID()}`; await storage.upsertDocument(ORG, "projects", { id: p, data: {} });
  const operations = await import("../operations/documents.js");
  await operations.prepareOperationsDocument({ ...ctx, projectId: p }, { project_id: p, path: "scope" });
  const { invokeAction } = await import("../platform/publication/actions.js");
  const target = { scope: "project" as const, organizationId: ORG, projectId: p };
  const piece = (id: string, name: string) => ({ id: `piece_${id}`, template_id: id, name });
  const generate = async (id: string, name: string, measurements: Record<string, unknown>) =>
    (await invokeAction({ ...ctx, projectId: p }, { action: "operations.scope.generate", target }, { selection: [piece(id, name)], measurements }) as { value: { items: any[] } }).value.items;
  const cases: [string, string, Record<string, unknown>][] = [
    ["roof_replacement", "Roof replacement", { roofSquares: 30, wastePercent: 10, eavesLf: 120, rakesLf: 80, ridgesLf: 40 }],
    ["roof_replacement", "Roof replacement", {}],
    ["gutters", "Gutter replacement", { gutterLf: 100 }],
    ["siding_replacement", "Siding replacement", { wallNetArea: 500, wallTerminationsLf: 60 }]
  ];
  for (const [id, name, measurements] of cases) {
    const items = await generate(id, name, measurements);
    const label = `${id} ${JSON.stringify(measurements)}`;
    assert.equal(items.length, 1, `${label}: one section`);
    const lines = leaves(items[0]);
    assert.ok(lines.length > 0, `${label}: generates lines`);
    assert.ok(lines.some((line) => line.operations_resource === "material"), `${label}: has material lines`);
  }
  const roof = (await generate("roof_replacement", "Roof replacement", cases[0]![2]))[0];
  assert.ok(leaves(roof).some((line) => line.operations_resource === "work"), "the roof scope includes work-order lines");
});

test("every default price book item resolves to a plain JSON scope item", async () => {
  const { readOrganizationPricebook } = await import("../pricebook/storage.js");
  const { resolveCatalogItemToScopeItem } = await import("../pricebook/resolver.js");
  const { jsonClone } = await import("../platform/publication/validation.js");
  const catalog = (await readOrganizationPricebook(ORG)).catalog as any;
  assert.ok(catalog.items.length > 0);
  for (const item of catalog.items) {
    const line = resolveCatalogItemToScopeItem(catalog, String(item.id));
    assert.doesNotThrow(() => jsonClone(line), `${item.id} resolves to plain JSON`);
  }
});

test("a proposal with generated lines resolves through the published action", async () => {
  const p = `project_${randomUUID()}`; await storage.upsertDocument(ORG, "projects", { id: p, data: {} });
  const { invokeAction } = await import("../platform/publication/actions.js");
  const target = { scope: "project" as const, organizationId: ORG, projectId: p };
  const pctx = { ...ctx, projectId: p };
  const run = async (action: string, input: Record<string, unknown>) => ((await invokeAction(pctx, { action, target }, input, { idempotencyKey: randomUUID() })) as { value: any }).value;
  const prepared = await run("operations.document.prepare", { project_id: p, path: "proposal" });
  const doc = prepared.document || prepared;
  const pieces = [{ id: "piece_roof", template_id: "roof_replacement", name: "Roof replacement" }];
  const measurements = { roofSquares: 22, wastePercent: 10, eavesLf: 120, rakesLf: 80, ridgesLf: 40 };
  const items = (await run("operations.scope.generate", { selection: pieces, measurements })).items;
  const saved = await run("operations.document.save", { document_id: doc.id, expected_revision: doc.revision ?? 1, params: { scope_pieces: pieces, measurements, scope_items: items } });
  assert.ok(saved);
  const resolved = await run("operations.document.resolve", { document_id: doc.id });
  assert.ok(resolved, "the proposal resolves for the live preview");
});

// GP-196: a scope of work is never sent to the customer. Its lines are the proposal's pricing (the price book, which
// the document setup's price step writes), with every customer choice and optional extra as a staff on/off line.
test("a scope of work has staff toggles, not customer choices, priced as the organization prices its proposals", async () => {
  const p = `project_${randomUUID()}`; await storage.upsertDocument(ORG, "projects", { id: p, data: {} });
  const { invokeAction } = await import("../platform/publication/actions.js");
  const pctx = { ...ctx, projectId: p };
  const run = async (action: string, input: Record<string, unknown>, target: Record<string, unknown> = { scope: "project", organizationId: ORG, projectId: p }) =>
    ((await invokeAction(pctx, { action, target: target as any }, input, { idempotencyKey: randomUUID() })) as { value: any }).value;
  // How the organization prices its proposals: the document setup's price step, a price and a line of its own.
  const lines = (await (await import("../documents/setup.js")).readPriceSheet(ORG)).items.filter((item) => item.on).map((item) => item.id);
  await run("documents.setup.apply", { document_kind: "proposal", presentation: "single", customer_changes: "mix", detail: "itemized", scope_write_up: false, theme_id: "thm_clean",
    prices: [{ item_id: "tearoff", unit_price: 97.5 }],
    lines: { on: [...lines, "new_a"], new_items: [{ key: "new_a", name: "Haul-away fee", unit: "sq", unit_price: 12.5, formula: [{ type: "measurement", value: "roofSquares" }], include_waste: false }] } },
  { scope: "organization", organizationId: ORG });

  const pieces = [{ id: "piece_roof", template_id: "roof_replacement", name: "Roof replacement" }];
  const measurements = { roofSquares: 22, wastePercent: 10, eavesLf: 120, rakesLf: 80, ridgesLf: 40, gutterLf: 120 };
  const all = (rows: any[]): any[] => rows.flatMap((row) => [row, ...all(row.children || [])]);
  const modes = (rows: any[]) => new Set(all(rows).map((row) => row.selection?.mode).filter(Boolean));

  // A proposal (or no document named) still offers the customer alternatives and extras.
  const proposal = (await run("operations.document.prepare", { project_id: p, path: "proposal" })).document;
  for (const input of [{}, { document_id: proposal.id }]) {
    const offered = (await run("operations.scope.generate", { selection: pieces, measurements, ...input })).items;
    assert.ok(modes(offered).has("choice") && modes(offered).has("optional"), "a proposal offers choices and optional extras");
  }

  const scope = (await run("operations.document.prepare", { project_id: p, path: "scope" })).document;
  const items = (await run("operations.scope.generate", { selection: pieces, measurements, document_id: scope.id })).items;
  const rows = all(items);
  assert.ok(!modes(items).has("choice"), "nothing in a scope of work is a customer choice");
  const toggles = rows.filter((row) => row.selection?.mode === "optional");
  assert.ok(toggles.length > 3, "the alternatives and extras are lines staff turn on or off");
  for (const row of toggles) assert.deepEqual([row.selection.customer_visible, row.selection.selectable_by, row.selection.group_id], [false, ["internal"], undefined], `${row.name} is a staff toggle`);
  const shingles = toggles.filter((row) => ["gaf_ns", "gaf_hd", "gaf_uhdz"].includes(row.pricebook_ref?.item_id));
  assert.equal(shingles.filter((row) => row.selection.selected).length, 1, "of the shingles once offered as a choice, the recommended one is on");
  assert.ok(toggles.some((row) => row.pricebook_ref?.item_id === "gutter_replace" && row.selection.selected === false), "an optional extra starts off");
  const line = (id: string) => rows.find((row) => row.pricebook_ref?.item_id === id || row.item_ref === id);
  assert.equal(Number(line("tearoff")?.unit_price), 97.5, "the proposal's price");
  assert.ok(rows.some((row) => row.name === "Haul-away fee"), "the proposal's own line");

  // What is saved is staff toggles too, whatever the page sends (a page loaded before GP-196, a draft made before it).
  const offered = (await run("operations.scope.generate", { selection: pieces, measurements })).items;
  const saved = (await run("operations.document.save", { document_id: scope.id, expected_revision: scope.revision, params: { scope_pieces: pieces, measurements, scope_items: offered } })).document;
  assert.ok(!modes(saved.params.scope_items).has("choice"));
  assert.ok(all(saved.params.scope_items).filter((row) => row.selection?.mode === "optional").every((row) => row.selection.customer_visible === false));
  const { staffToggles } = await import("../operations/documents.js");
  assert.deepEqual(staffToggles([{ id: "a", selection: { mode: "optional", default_selected: true } }, { id: "b", selection: { mode: "fixed", selected: true } }]).map((row) => row.selection),
    [{ mode: "optional", selected: true, default_selected: true, customer_visible: false, selectable_by: ["internal"] }, { mode: "fixed", selected: true }]);
});

// GP-245: "What are we working on?" offers the work the company said it does (company.services), not always all three.
test("the Operations setups offer only the kinds of work the company does", async () => {
  const p = `project_${randomUUID()}`; await storage.upsertDocument(ORG, "projects", { id: p, data: {} });
  const operations = await import("../operations/documents.js");
  const profile = await import("../company-profile/profile.js");
  const pctx = { ...ctx, projectId: p };
  const offered = async (path: "scope" | "proposal") => (await operations.prepareOperationsDocument(pctx, { project_id: p, path })).piece_catalog.map((piece) => piece.id);
  assert.deepEqual(await offered("scope"), ["roof_replacement", "gutters", "siding_replacement"], "not answered: every piece");
  await profile.saveCompanyProfile(ORG, { services: ["roof_replacement", "roof_repair"] }, "owner");
  assert.deepEqual(await offered("scope"), ["roof_replacement"], "re-roofs only: roofing only");
  assert.deepEqual(await offered("proposal"), ["roof_replacement"], "the proposal setup too");
  await profile.saveCompanyProfile(ORG, { services: ["roof_replacement", "gutter_guards"] }, "owner");
  assert.deepEqual(await offered("scope"), ["roof_replacement", "gutters"]);
  await profile.saveCompanyProfile(ORG, { services: ["hvac_install"] }, "owner");
  assert.deepEqual(await offered("scope"), ["roof_replacement", "gutters", "siding_replacement"], "no kind of work Operations measures: every piece");

  // A draft keeps offering what it already chose after the answer changes.
  await profile.saveCompanyProfile(ORG, { services: ["siding"] }, "owner");
  const draft = (await operations.prepareOperationsDocument(pctx, { project_id: p, path: "scope" })).document;
  const pieces = [{ id: "piece_gutters", template_id: "gutters", name: "Gutter replacement" }];
  await operations.saveOperationsDocument(pctx, { document_id: String(draft.id), expected_revision: Number(draft.revision), params: { scope_pieces: pieces, measurements: {} } });
  assert.deepEqual(await offered("scope"), ["gutters", "siding_replacement"]);

  assert.deepEqual(profile.offeredForWorkKinds([{ id: "roof", measurement_schema_ids: ["roofing"] }, { id: "siding", measurement_schema_ids: ["siding"] }, { id: "manual" }], ["siding"]).map((t) => t.id), ["siding", "manual"],
    "a template measured as no kind of work is always offered");
  await profile.saveCompanyProfile(ORG, { services: [] }, "owner");
});
