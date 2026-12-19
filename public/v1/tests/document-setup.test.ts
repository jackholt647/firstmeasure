import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// FM-582: the document setup. The first New document asks which kind of document; a proposal asks the company steps
// still unanswered (type, work, who sells), how proposals are presented, whether the customer may change them, how much
// detail and whether a written scope goes with them, then prices (optional) and one of the styles, previewed. The
// finish makes the kind's own template (tpl_setup_<kind>), its default and its pin. The library entry is the one put on
// dev (tests/fixtures/document-setup-library.json).
const dir = await mkdtemp(path.join(os.tmpdir(), "document-setup-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), WORKFORCE_STORAGE_ROOT: path.join(dir, "workforce"), PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_document_setup";
const flags = { "platform.documents": true, "platform.materials": true };
const person = (userId: string, extra: Record<string, unknown> = {}) => ({ orgId: ORG, userId, role: "owner", permissions: { "*": true }, branchId: "default", organization: { data: {} }, capabilities: { effectiveByKey: flags }, ...extra }) as any;
const owner = person("owner");
const library = JSON.parse(await readFile(new URL("./fixtures/document-setup-library.json", import.meta.url), "utf8"));

let ready: Promise<any> | null = null;
function setup() {
  return ready ||= (async () => {
    const storage = await import("../platform/storage.js");
    await storage.createOrganization({ id: ORG, name: "Document setup" }).catch(() => {});
    await enableExpandedPlatformFixture(ORG, flags);
    const { initializePublication } = await import("../platform/publication/bootstrap.js");
    initializePublication();
    const { registerSetupStepForTests } = await import("../guided-experiences/setup-steps.js");
    for (const step of library.setup_step) registerSetupStepForTests(step);
    // GP-55: the insurance contingency agreement and its workflow, as put on dev (not in the snapshot).
    const { applyLibraryChange } = await import("../config-library/library.js");
    for (const kind of ["document_workflow", "document_template"]) for (const entry of library[kind]) applyLibraryChange({ kind, id: entry.id, revision: 1, sha256: `test-${entry.id}`, title: entry.data.name, data: entry.data, updated_at: "", updated_by: "test" });
    const { registerExperienceForTests } = await import("../guided-experiences/registry.js");
    for (const experience of library.guided_experience) registerExperienceForTests(experience);
    const service = await import("../guided-experiences/service.js");
    service.ensureGuidedDefinitions();
    return service;
  })();
}
const target = { scope: "organization", organizationId: ORG } as const;
const invoke = async (auth: any, action: string, input: Record<string, unknown>, key: string) => {
  const { invokeAction } = await import("../platform/publication/actions.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  return ((await invokeAction(userPublicationContext(auth, { mode: "command" }), { action, target }, input, { idempotencyKey: key })) as any).value;
};
const value = async (auth: any, provider: string, exported: string, args?: Record<string, unknown>) => {
  const { readPublishedData } = await import("../platform/publication/providers.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  const result = await readPublishedData(userPublicationContext(auth), { provider, export: exported, target, ...(args ? { args } : {}) }) as any;
  assert.equal(result.status ?? "ready", "ready", JSON.stringify(result).slice(0, 400));
  return result.value ?? result;
};
const ids = (experience: any) => experience.steps.map((step: any) => step.id);
const proposal = { document_kind: "proposal", presentation: "single", customer_changes: "ask", detail: "itemized", scope_write_up: false };

test("the library entry parses, and its checks pass against the running code", async () => {
  await setup();
  const { experienceSchema } = await import("../guided-experiences/contracts.js");
  const { guidedExperienceKind } = await import("../config-library/kinds/guided_experience.js");
  const { registryChecks } = await import("../config-library/registries.js");
  const registries = registryChecks();
  const notInSnapshot = (error: string) => !/which is not a setup step/.test(error);
  for (const experience of library.guided_experience) {
    assert.equal(experienceSchema.safeParse(experience).success, true, experience.id);
    assert.deepEqual(guidedExperienceKind.validate!(experienceSchema.parse(experience), { id: experience.id, registries } as any).filter(notInSnapshot), [], experience.id);
  }
  const experience = library.guided_experience.find((entry: any) => entry.id === "documents.setup");
  assert.deepEqual(experience.triggers.map((trigger: any) => trigger.kind), ["before_action", "manual"]);
  for (const selector of ['[data-gallery-toolbar-action="new_document"]', "[data-fmdx-new]", "[data-fmdx-empty-new]"]) assert.ok(experience.triggers[0].selector.includes(selector), `New document ${selector} plays it`);
  assert.deepEqual(experience.completion.then, [{ resume: true }], "the New document dialog opens after it");
  assert.equal(experience.completion.action.id, "documents.setup.apply");
  const scope = experience.steps.find((step: any) => step.id === "scope");
  assert.match(scope.title.text, /description or photos/, "GP-50: the scope step asks about a description or photos, not a \"scope of work\"");
  assert.doesNotMatch(`${scope.title.text} ${scope.subtitle.text}`, /scope of work/i);
  const detail = experience.steps.find((step: any) => step.id === "detail");
  const choices = await readFile(new URL("../../libraries/guided-experiences/documents-setup.js", import.meta.url), "utf8");
  const detailCopy = `${detail.subtitle.text} ${choices.match(/part === 'detail'[\s\S]*?\] \};/)![0]}`;
  assert.match(detailCopy, /exact scope of work, down to each material and the labor/, "GP-49: every line item is built from the job's scope of work");
  assert.match(detailCopy, /broad materials selected and the job’s overall measurements/, "GP-49: a broad estimate comes from the main materials and measurements");
  assert.doesNotMatch(detailCopy, /squares|shingle|underlayment|ice and water/i, "GP-49: the detail step is not roofing-only");
  assert.match(choices, /<p class="gxd-note gxd-note-center">\$\{esc\(t\('proposal_kinds_note', 'Select both if you do both\.'\)\)\}<\/p>/, "GP-94: the proposal kinds note is just \"Select both if you do both.\", centred");
  assert.match(choices, /\.gxd-note\.gxd-note-center\{text-align:center\}/, "GP-94: the centred note's rule");
});

test("a proposal asks the unanswered company steps first; another kind goes straight to its style", async () => {
  const service = await setup();
  const setupOf = async () => (await service.availableExperiences(owner, { tab: "project.docs" })).experiences.find((entry: any) => entry.id === "documents.setup");
  assert.deepEqual(ids(await setupOf()), ["kind", "company.type", "company.services", "company.sales_team", "proposal_kinds", "presentation", "changes", "detail", "scope", "prices", "style", "copy", "copy_insurance", "first"], "the company steps come before the kinds of proposals, which need the kinds of work");
  await invoke(owner, "company-profile.save", { company_type: "roofing_contractor", services: ["roof_replacement"], sales_team: "just_me" }, "profile-1");
  assert.deepEqual(ids(await setupOf()), ["kind", "proposal_kinds", "presentation", "changes", "detail", "scope", "prices", "style", "copy", "copy_insurance", "first"], "answered by scheduling or another setup: not asked again");
  const definition = library.guided_experience.find((entry: any) => entry.id === "documents.setup");
  const variant = definition.variants[0];
  const { experienceSchema } = await import("../guided-experiences/contracts.js");
  const parsed = experienceSchema.parse(definition);
  assert.equal(service.nextStep(parsed, variant, "kind", { document_kind: "proposal" }), "proposal_kinds");
  // GP-55: retail and both go through the proposal questions; insurance agreements only go straight to the style.
  for (const kinds of ["retail", "both"]) assert.equal(service.nextStep(parsed, variant, "proposal_kinds", { document_kind: "proposal", proposal_kinds: kinds }), "presentation", kinds);
  assert.equal(service.nextStep(parsed, variant, "proposal_kinds", { document_kind: "proposal", proposal_kinds: "insurance" }), "style");
  assert.equal(service.nextStep(parsed, variant, "copy", { document_kind: "proposal", proposal_kinds: "both" }), "copy_insurance", "both: a second wording page, the agreement's");
  for (const kinds of ["retail", "insurance"]) assert.equal(service.nextStep(parsed, variant, "copy", { document_kind: "proposal", proposal_kinds: kinds }), "first", kinds);
  assert.equal(service.nextStep(parsed, variant, "copy", { document_kind: "invoice", proposal_kinds: "both" }), "first", "a kind of proposals left from another run never adds the page to another document");
  assert.equal(service.nextStep(parsed, variant, "copy_insurance", { document_kind: "proposal", proposal_kinds: "both" }), "first");
  for (const kind of ["invoice", "change_order", "completion_certificate"]) assert.equal(service.nextStep(parsed, variant, "kind", { document_kind: kind }), "style", kind);
  assert.equal(service.nextStep(parsed, variant, "style", { document_kind: "invoice" }), "copy", "every kind reads its wording after its style");
  assert.equal(service.nextStep(parsed, variant, "copy", { document_kind: "invoice" }), "first", "the first proposal step finishes at once for another kind");
  const member = person("member", { role: "member", permissions: { view_projects: true } });
  assert.equal((await service.availableExperiences(member, { tab: "project.docs" })).experiences.some((entry: any) => entry.id === "documents.setup"), false, "only someone who manages company settings sets it up");
});

test("the answers choose and adapt a template", async () => {
  const { planDocument } = await import("../documents/setup.js");
  assert.equal(planDocument({ ...proposal, presentation: "options", customer_changes: "pick" } as any).base, "tpl_instant_roofing_options");
  const itemized = planDocument(proposal as any);
  assert.deepEqual([itemized.base, itemized.params, itemized.drop_steps], ["tpl_instant_roofing_detailed", { show_line_prices: true }, ["details", "choose"]]);
  const broadWithScope = planDocument({ ...proposal, detail: "rough", scope_write_up: true, customer_changes: "mix" } as any);
  assert.deepEqual([broadWithScope.base, broadWithScope.params, broadWithScope.drop_steps], ["tpl_instant_roofing_detailed", { show_line_prices: false }, []], "a broad estimate with a written scope: the lines without their prices, and the photos step");
  assert.equal(planDocument({ ...proposal, detail: "rough" } as any).base, "tpl_instant_roofing_onepage", "a broad estimate on its own: one page");
  assert.equal(planDocument({ document_kind: "invoice" } as any).base, "tpl_invoice_default");
});

test("the style step previews what the answers make in each style, saving nothing", async () => {
  await setup();
  const { listDocumentTemplates } = await import("../documents/storage.js");
  // The organization's copies of the library's defaults are made as on any documents read; past that nothing is saved.
  await (await import("../documents/library-copies.js")).ensureDefaultDocumentAssets(ORG);
  const before = (await listDocumentTemplates(ORG)).map((template: any) => template.id).sort();
  const previews = await value(owner, "document-setup", "previews", { ...proposal, presentation: "options", customer_changes: "pick" });
  assert.equal(previews.base, "tpl_instant_roofing_options");
  assert.deepEqual(previews.previews.map((entry: any) => entry.theme_id), ["thm_margin", "thm_clean", "thm_triangles"]);
  for (const entry of previews.previews) {
    assert.ok(Array.isArray(entry.resolved_definition.pages) && entry.resolved_definition.pages.length > 0, entry.theme_id);
    assert.ok(Object.keys(entry.theme).length > 0, `${entry.theme_id} has its theme`);
  }
  const text = JSON.stringify([previews.previews[0].resolved_definition, previews.previews[0].widget_data]);
  assert.ok(text.includes("Jordan Sample"), "the sample customer is in the preview");
  assert.ok(text.includes("Good") && text.includes("Better") && text.includes("Architectural shingles"), "the sample options and the chosen one's lines are in the preview");
  assert.ok(text.includes("Designer shingles") && !text.includes("Best warranty"), "each sample option lists its lines, not a tagline");
  assert.ok(!/\{\{\s*params\.(customer|project)/.test(text), "the sample customer's bindings are resolved");
  assert.notDeepEqual(previews.previews[0].theme, previews.previews[2].theme, "the styles differ");
  assert.equal(previews.theme_id, "thm_margin", "nothing set up yet: the step opens on the first style (Margin)");
  const invoice = await value(owner, "document-setup", "previews", { document_kind: "invoice" });
  assert.equal(invoice.previews.length, 3);
  assert.deepEqual((await listDocumentTemplates(ORG)).map((template: any) => template.id).sort(), before, "a preview saves nothing");
});

test("the finish makes the kind's own default template, its workflow, its pin and the prices", async () => {
  await setup();
  const sheet = await value(owner, "document-setup", "price_sheet");
  assert.ok(sheet.items.some((item: any) => item.id === "tearoff"), "the price step asks for the roof's parts");
  const applied = await invoke(owner, "documents.setup.apply", { ...proposal, theme_id: "thm_triangles", prices: [{ item_id: "tearoff", unit_price: 95 }, { item_id: "gaf_hd", unit_price: 150 }] }, "apply-1");
  assert.equal(applied.template_id, "tpl_setup_proposal");
  assert.equal(applied.prices_updated, 2);
  const storage = await import("../documents/storage.js");
  const template: any = await storage.readDocumentTemplate(ORG, "tpl_setup_proposal");
  assert.equal(template.document_type, "proposal");
  assert.equal(template.status, "active");
  assert.equal(template.metadata.default_for_type, true);
  assert.equal(template.metadata.preset, false, "the organization's own, never upgraded or retired by the library");
  assert.equal(template.metadata.library, undefined);
  assert.equal(template.metadata.default_workflow_id, "wfl_setup_proposal");
  const version: any = await storage.readDocumentTemplateVersion(ORG, "tpl_setup_proposal");
  assert.deepEqual(version!.definition.theme_ref, { theme_id: "thm_triangles" });
  assert.equal(version!.definition.params.show_line_prices.default, true);
  const workflow: any = await storage.readDocumentWorkflowVersion(ORG, "wfl_setup_proposal");
  const steps = workflow!.definition.steps.map((step: any) => step.id);
  assert.ok(!steps.includes("details") && !steps.includes("choose"), `no written scope and no customer changes: ${steps}`);
  assert.ok(!JSON.stringify(workflow!.definition).includes("\"tpl_instant_roofing_detailed\""), "the workflow previews the organization's template");
  const { getOrganizationPricebook } = await import("../pricebook/storage.js");
  const items = new Map((await getOrganizationPricebook(ORG)).catalog.items.map((item: any) => [item.id, item]));
  assert.equal(items.get("tearoff")!.unit_price, 95);
  assert.equal(items.get("gaf_hd")!.unit_price, 150);
  const { readPinnedTemplateIds } = await import("../documents/settings.js");
  const pins = (await readPinnedTemplateIds(ORG))!;
  assert.ok(pins.includes("tpl_setup_proposal"), `pinned: ${pins}`);
  const typeOf = new Map((await storage.listDocumentTemplates(ORG)).map((entry: any) => [entry.id, entry.document_type]));
  assert.equal(pins.filter((id) => typeOf.get(id) === "proposal").length, 1, "it replaces the proposal pin");
  // New document with no template named starts from it.
  const others = (await storage.listDocumentTemplates(ORG, { document_type: "proposal" })).filter((entry: any) => entry.id !== "tpl_setup_proposal");
  assert.ok(others.every((entry: any) => entry.metadata.default_for_type !== true));
  const status = await value(owner, "document-setup", "status");
  assert.equal(status.answered.proposal, true);
  assert.equal(status.kinds.proposal.theme_id, "thm_triangles");
  // The first style chosen is the organization's style for new documents (FM-612, GP-102).
  const { readDefaultDocumentThemeId } = await import("../documents/settings.js");
  assert.equal(status.default_theme_id, "thm_triangles");
  assert.equal(await readDefaultDocumentThemeId(ORG), "thm_triangles");

  // Again with other answers: the same template, a new version; options to choose from.
  await invoke(owner, "documents.setup.apply", { ...proposal, presentation: "options", customer_changes: "mix", theme_id: "thm_clean" }, "apply-2");
  const again: any = await storage.readDocumentTemplate(ORG, "tpl_setup_proposal");
  assert.equal(Number(again.current_version), 2);
  assert.equal(again.metadata.document_setup.based_on, "tpl_instant_roofing_options");
  assert.equal((await storage.listDocumentTemplates(ORG, { document_type: "proposal" })).filter((entry: any) => entry.id.startsWith("tpl_setup_")).length, 1);
  assert.equal(await readDefaultDocumentThemeId(ORG), "thm_triangles", "only the first style chosen sets the style for new documents");
  // A kind not set up yet opens on it (GP-102); one set up, on its own.
  assert.equal((await value(owner, "document-setup", "previews", { document_kind: "invoice" })).theme_id, "thm_triangles");
  assert.equal((await value(owner, "document-setup", "previews", proposal)).theme_id, "thm_clean");

  // Another kind takes only a style.
  const invoice = await invoke(owner, "documents.setup.apply", { document_kind: "invoice", theme_id: "thm_margin" }, "apply-invoice");
  assert.equal(invoice.template_id, "tpl_setup_invoice");
  assert.deepEqual(((await storage.readDocumentTemplateVersion(ORG, "tpl_setup_invoice")) as any).definition.theme_ref, { theme_id: "thm_margin" });
  assert.equal((await value(owner, "document-setup", "status")).default_theme_id, "thm_triangles", "another kind's style leaves it");
  assert.equal((await value(owner, "document-setup", "previews", { document_kind: "invoice" })).theme_id, "thm_margin", "the invoice's own style");
  assert.equal((await value(owner, "document-setup", "previews", { document_kind: "change_order" })).theme_id, "thm_triangles");

  await assert.rejects(() => invoke(owner, "documents.setup.apply", { document_kind: "proposal", theme_id: "thm_clean" }, "apply-bad"), /how you write proposals/);
  const member = person("member", { role: "member", permissions: { view_projects: true } });
  await assert.rejects(() => invoke(member, "documents.setup.apply", { document_kind: "invoice", theme_id: "thm_clean" }, "apply-member"));
});

test("the price step's lines: the proposal's assembly, turned off, added from the price book and new (FM-610)", async () => {
  await setup();
  const sheet = await value(owner, "document-setup", "price_sheet");
  assert.equal(sheet.editable, true);
  const on = sheet.items.filter((item: any) => item.on).map((item: any) => item.id);
  assert.ok(on.includes("tearoff") && on.includes("laminated_shingles"), `the roof replacement's lines are on: ${on}`);
  assert.ok(sheet.items.some((item: any) => item.id === "ice_water" && !item.on), "a main item the proposal lacks is listed, off");
  assert.equal(sheet.items.find((item: any) => item.id === "starter").formula.includes("Eaves"), true, "each line says what its quantity comes from");
  assert.ok(sheet.catalog.some((item: any) => item.id === "chimney_flashing"), "the rest of the price book is offered");
  assert.ok(!sheet.catalog.some((item: any) => item.id === "tearoff" || item.id === "roof_replacement"), "but not the lines or the assembly");
  assert.ok(sheet.measurements.some((field: any) => field.key === "eavesLf") && !sheet.measurements.some((field: any) => field.key === "wastePercent"));

  // Off: tear-off and architectural shingles (the shingle choice's picked one); on: ice & water, chimney flashing and a new line.
  const keep = on.filter((id: string) => id !== "tearoff" && id !== "laminated_shingles");
  const lines = { on: [...keep, "ice_water", "chimney_flashing", "new_a"], new_items: [{ key: "new_a", name: "Haul-away fee", unit: "sq", unit_price: 12.5, formula: [{ type: "measurement", value: "roofSquares" }, { type: "operator", value: "*" }, { type: "number", value: "1.1" }], include_waste: false }] };
  const applied = await invoke(owner, "documents.setup.apply", { ...proposal, theme_id: "thm_clean", lines }, "lines-1");
  assert.equal(applied.lines_added, 1);
  assert.equal(applied.lines_changed, true);
  const { getOrganizationPricebook } = await import("../pricebook/storage.js");
  const items = new Map((await getOrganizationPricebook(ORG)).catalog.items.map((item: any) => [item.id, item]));
  const assembly: any = items.get("roof_replacement");
  const refs = assembly.components.map((component: any) => component.item_ref);
  assert.ok(!refs.includes("tearoff") && !refs.includes("laminated_shingles"), `turned off: ${refs}`);
  assert.ok(refs.includes("ice_water") && refs.includes("chimney_flashing"), `turned on: ${refs}`);
  const added: any = [...items.values()].find((item: any) => item.name === "Haul-away fee");
  assert.ok(added && refs.includes(added.id), "the new line is an item and on the proposal");
  assert.equal(added.unit, "sq");
  assert.equal(added.unit_price, 12.5);
  assert.deepEqual(added.formulaConfig.tokens.map((token: any) => token.value), ["roofSquares", "*", "1.1"]);
  const shingles = assembly.components.filter((component: any) => component.selection?.group_id === "shingle_profile");
  assert.ok(shingles.length && shingles[0].selection.selected === true, "the shingle choice still has one picked");
  const again = await value(owner, "document-setup", "price_sheet");
  assert.ok(again.items.find((item: any) => item.id === "tearoff" && !item.on), "a line turned off stays listed, off");

  await assert.rejects(() => invoke(owner, "documents.setup.apply", { ...proposal, theme_id: "thm_clean", lines: { on: ["new_b"], new_items: [{ key: "new_b", name: "Bad", unit: "ea", unit_price: 1, formula: [{ type: "measurement", value: "roofSquares" }, { type: "operator", value: "+" }] }] } }, "lines-bad"), /complete expression/);
  await assert.rejects(() => invoke(owner, "documents.setup.apply", { ...proposal, theme_id: "thm_clean", lines: { on: ["no_such_item"] } }, "lines-unknown"), /not in the price book/);
});

test("an estimate's lines are kept to known items, sound formulas and one line each (FM-610)", async () => {
  const { cleanLines } = await import("../documents/setup-estimate.js");
  const lines = cleanLines([
    { name: "Tear off", unit: "sq", unit_price: 90, item_id: "tearoff", formula: null },
    { name: "Tear off again", unit: "sq", unit_price: 91, item_id: "tearoff", formula: null },
    { name: "Invented", unit: "lf", unit_price: 3.333, item_id: "made_up", formula: [{ type: "measurement", value: "eavesLf" }] },
    { name: "Broken formula", unit: "furlong", unit_price: 5, item_id: null, formula: [{ type: "measurement", value: "nope" }] },
    { name: "", unit: "ea", unit_price: 5, item_id: null, formula: null },
    { name: "Negative", unit: "ea", unit_price: -5, item_id: null, formula: null }
  ], new Set(["tearoff"]));
  assert.deepEqual(lines, [
    { name: "Tear off", unit: "sq", unit_price: 90, item_id: "tearoff", formula: null },
    { name: "Invented", unit: "lf", unit_price: 3.33, item_id: null, formula: [{ type: "measurement", value: "eavesLf" }] },
    { name: "Broken formula", unit: "ea", unit_price: 5, item_id: null, formula: null }
  ]);
});

test("the copy step reads the template's wording, the finish saves the changes, and Advanced edits are kept (FM-614)", async () => {
  await setup();
  const storage = await import("../documents/storage.js");
  const before = (await storage.listDocumentTemplates(ORG)).map((template: any) => template.id).sort();
  const copy = await value(owner, "document-setup", "copy", { ...proposal, theme_id: "thm_margin" });
  assert.equal(copy.template_id, "tpl_setup_proposal");
  assert.deepEqual((await storage.listDocumentTemplates(ORG)).map((template: any) => template.id).sort(), before, "reading the copy saves nothing");
  const fields = copy.fields;
  assert.equal(fields[0].role, "title", "the first heading is the title");
  assert.ok(fields.some((field: any) => field.role === "text" && field.text.length >= 40), "the opening and the terms are there");
  assert.ok(fields.every((field: any) => !/Jordan Sample|\{\{/.test(field.text)), "nothing filled in per customer is copy");
  assert.ok(JSON.stringify(copy.preview.resolved_definition).includes("Jordan Sample"), "the preview is the sample document");
  const terms = fields.filter((field: any) => field.role === "text").at(-1);

  // The finish saves the wording into the template; a paragraph break makes two paragraphs in the same style.
  await invoke(owner, "documents.setup.apply", { ...proposal, theme_id: "thm_margin", copy: { [fields[0].node_id]: "Your new roof", [terms.node_id]: "Valid for 60 days.\n\nDeposit due at signing." } }, "copy-apply-1");
  const node = (definition: any, id: string) => { let found: any = null; const walk = (list: any[]) => { for (const entry of list || []) { if (entry.id === id) found = entry; walk(entry.children); } }; for (const page of definition.pages) walk(page.children); return found; };
  let version: any = await storage.readDocumentTemplateVersion(ORG, "tpl_setup_proposal");
  assert.equal(node(version.definition, fields[0].node_id).props.blocks[0].runs[0].text, "Your new roof");
  assert.ok(/^h[1-3]$/.test(node(version.definition, fields[0].node_id).props.blocks[0].style_ref), "the title keeps its heading style");
  assert.deepEqual(node(version.definition, terms.node_id).props.blocks.map((block: any) => block.runs[0].text), ["Valid for 60 days.", "Deposit due at signing."]);
  const published = Number((await storage.readDocumentTemplate(ORG, "tpl_setup_proposal") as any).current_version);

  // Finishing again with the same answers and wording (the first proposal step saved it first) adds no version.
  await invoke(owner, "documents.setup.apply", { ...proposal, theme_id: "thm_margin", copy: { [fields[0].node_id]: "Your new roof", [terms.node_id]: "Valid for 60 days.\n\nDeposit due at signing." } }, "copy-apply-2");
  assert.equal(Number((await storage.readDocumentTemplate(ORG, "tpl_setup_proposal") as any).current_version), published);

  // Advanced: they publish their own change in the template editor; the copy step and the finish start from it.
  const edited = structuredClone(version.definition);
  node(edited, terms.node_id).props.blocks = [{ ...node(edited, terms.node_id).props.blocks[0], runs: [{ text: "Terms written in the template editor, long enough to be copy." }] }];
  await storage.publishDocumentTemplate(ORG, "tpl_setup_proposal", { definition: edited, expected_version: published }, owner);
  const again = await value(owner, "document-setup", "copy", { ...proposal, theme_id: "thm_margin", keep_edits: true });
  assert.equal(again.edited, true);
  assert.equal(again.fields.find((field: any) => field.node_id === terms.node_id).text, "Terms written in the template editor, long enough to be copy.");
  assert.equal(again.fields[0].text, "Your new roof");
  await invoke(owner, "documents.setup.apply", { ...proposal, theme_id: "thm_clean", keep_edits: true, copy: { [fields[0].node_id]: "Our roof proposal" } }, "copy-apply-3");
  version = await storage.readDocumentTemplateVersion(ORG, "tpl_setup_proposal");
  assert.equal(node(version.definition, terms.node_id).props.blocks[0].runs[0].text, "Terms written in the template editor, long enough to be copy.", "the editor's change is kept");
  assert.equal(node(version.definition, fields[0].node_id).props.blocks[0].runs[0].text, "Our roof proposal");
  assert.deepEqual(version.definition.theme_ref, { theme_id: "thm_clean" }, "a style chosen after is applied over it");
  // Without keep_edits the answers make the template again from the library.
  await invoke(owner, "documents.setup.apply", { ...proposal, theme_id: "thm_clean" }, "copy-apply-4");
  version = await storage.readDocumentTemplateVersion(ORG, "tpl_setup_proposal");
  assert.equal(node(version.definition, terms.node_id).props.blocks[0].runs[0].text, terms.text.split("\n\n")[0]);
});

test("insurance agreements: previewed alone, a second wording page with both, made beside or instead of the retail proposal (GP-55)", async () => {
  await setup();
  const storage = await import("../documents/storage.js");
  const { planDocument } = await import("../documents/setup.js");
  assert.equal(planDocument({ document_kind: "proposal", proposal_kinds: "insurance" } as any).template_id, "tpl_setup_insurance_agreement");
  assert.equal(planDocument({ ...proposal, proposal_kinds: "both" } as any).template_id, "tpl_setup_proposal", "both: the retail proposal leads");
  const insuranceOnly = { document_kind: "proposal", proposal_kinds: "insurance" };

  // Insurance only: none of the retail questions, and the agreement in three styles with a sample claim.
  const previews = await value(owner, "document-setup", "previews", insuranceOnly);
  assert.equal(previews.base, "tpl_insurance_contingency_agreement");
  assert.equal(previews.previews.length, 3);
  const shown = JSON.stringify(previews.previews[0].resolved_definition);
  assert.ok(shown.includes("Jordan Sample") && shown.includes("Example Mutual Insurance"), "the sample homeowner and claim are in the preview");

  // Its wording, headings named: the copy step's page for the agreement.
  const alone = await value(owner, "document-setup", "copy", { ...insuranceOnly, theme_id: "thm_clean" });
  assert.equal(alone.template_id, "tpl_setup_insurance_agreement");
  assert.equal(alone.fields[0].role, "title");
  assert.ok(alone.fields.filter((field: any) => field.role === "heading").length >= 3, "each part of the agreement is a heading");
  const both = { ...proposal, proposal_kinds: "both" };
  assert.equal((await value(owner, "document-setup", "copy", { ...both, theme_id: "thm_clean" })).template_id, "tpl_setup_proposal", "both: the first wording page is the retail proposal's");
  const second = await value(owner, "document-setup", "copy", { ...both, theme_id: "thm_clean", agreement: "insurance" });
  assert.equal(second.template_id, "tpl_setup_insurance_agreement", "and the second the agreement's");
  await assert.rejects(() => value(owner, "document-setup", "copy", { ...proposal, theme_id: "thm_clean", agreement: "insurance" }), /insurance agreements/);

  // Both: the retail proposal and the agreement, each with its own wording, each its type's default and pin.
  const title = second.fields[0];
  const retailTitle = (await value(owner, "document-setup", "copy", { ...both, theme_id: "thm_margin" })).fields[0];
  const applied = await invoke(owner, "documents.setup.apply", { ...both, theme_id: "thm_margin", copy: { [retailTitle.node_id]: "Your roof" }, insurance_copy: { [title.node_id]: "Storm claim agreement" } }, "insurance-both");
  assert.equal(applied.template_id, "tpl_setup_proposal");
  assert.equal(applied.insurance_template_id, "tpl_setup_insurance_agreement");
  const agreement: any = await storage.readDocumentTemplate(ORG, "tpl_setup_insurance_agreement");
  assert.equal(agreement.document_type, "contract");
  assert.equal(agreement.metadata.default_for_type, true);
  assert.equal(agreement.metadata.default_workflow_id, "wfl_setup_insurance_agreement");
  const text = (version: any, id: string) => JSON.stringify(version.definition).includes(id) && JSON.stringify(version.definition);
  const agreementVersion: any = await storage.readDocumentTemplateVersion(ORG, "tpl_setup_insurance_agreement");
  assert.deepEqual(agreementVersion.definition.theme_ref, { theme_id: "thm_margin" }, "one style for both");
  assert.ok(text(agreementVersion, title.node_id).includes("Storm claim agreement"), "the agreement's own wording");
  assert.ok(!text(agreementVersion, title.node_id).includes("Your roof"));
  const retailVersion: any = await storage.readDocumentTemplateVersion(ORG, "tpl_setup_proposal");
  assert.ok(JSON.stringify(retailVersion.definition).includes("Your roof"), "and the proposal's");
  const workflow: any = await storage.readDocumentWorkflowVersion(ORG, "wfl_setup_insurance_agreement");
  assert.ok(JSON.stringify(workflow.definition).includes("\"tpl_setup_insurance_agreement\""), "the agreement's workflow previews the organization's agreement");
  const { readPinnedTemplateIds } = await import("../documents/settings.js");
  const pins = (await readPinnedTemplateIds(ORG))!;
  assert.ok(pins.includes("tpl_setup_proposal") && pins.includes("tpl_setup_insurance_agreement"), `both pinned: ${pins}`);
  const status = await value(owner, "document-setup", "status");
  assert.equal(status.kinds.proposal.proposal_kinds, "both");
  assert.equal(status.kinds.proposal.insurance_template_id, "tpl_setup_insurance_agreement");

  // Insurance only: the agreement alone, its wording from `copy`; no retail answers needed, the proposal left as it was.
  const retailBefore = Number((await storage.readDocumentTemplate(ORG, "tpl_setup_proposal") as any).current_version);
  const only = await invoke(owner, "documents.setup.apply", { ...insuranceOnly, theme_id: "thm_clean", copy: { [title.node_id]: "Insurance claim agreement" }, prices: [{ item_id: "tearoff", unit_price: 1 }] }, "insurance-only");
  assert.equal(only.template_id, "tpl_setup_insurance_agreement");
  assert.equal(only.prices_updated, 0, "an agreement carries no prices");
  assert.ok(text(await storage.readDocumentTemplateVersion(ORG, "tpl_setup_insurance_agreement"), title.node_id).includes("Insurance claim agreement"));
  assert.equal(Number((await storage.readDocumentTemplate(ORG, "tpl_setup_proposal") as any).current_version), retailBefore, "no retail proposal is made");
  assert.equal((await value(owner, "document-setup", "status")).kinds.proposal.proposal_kinds, "insurance");
  // They said they make no retail proposals: the agreement is pinned, by its own short name, and no proposal is (GP-98).
  const pinnedNow = (await readPinnedTemplateIds(ORG))!;
  const types = new Map((await storage.listDocumentTemplates(ORG)).map((template: any) => [template.id, template.document_type]));
  assert.equal(pinnedNow[0], "tpl_setup_insurance_agreement", `pinned: ${pinnedNow}`);
  assert.deepEqual(pinnedNow.filter((id) => types.get(id) === "proposal"), [], `no proposal pinned: ${pinnedNow}`);
  assert.equal(only.pinned_template_ids.includes("tpl_setup_proposal"), false);
  assert.equal(((await storage.readDocumentTemplate(ORG, "tpl_setup_insurance_agreement")) as any).metadata.short_name, "Contingency Agreement");
});

test("the copy step's title is a top-level heading or one that opens the document; a section heading stays one (FM-614)", async () => {
  const { copyFields, applyCopy } = await import("../documents/setup.js");
  const node = (id: string, words: string, style?: string, bind?: string) => ({ id, type: "text", props: { blocks: [{ id: `${id}_b`, type: "paragraph", ...(style ? { style_ref: style } : {}), runs: [{ text: words, ...(bind ? { bind } : {}) }] }] } });
  const doc = (...children: any[]) => ({ pages: [{ id: "pg", children: [{ id: "frame", type: "frame", children }] }] });
  const roles = (definition: any) => copyFields(definition).map((field) => `${field.role}:${field.text}`);
  assert.deepEqual(roles(doc(node("a", "Invoice", "h1", "document.title"), node("b", "TOTAL"), node("c", "Your account", "h2"))), ["heading:Your account"], "bound and short layout text are not copy");
  assert.deepEqual(roles(doc(node("a", "Roof replacement proposal", "h2"), node("b", "Complete tear-off and replacement of the roof at the address above."), node("c", "Terms", "h2"))),
    ["title:Roof replacement proposal", "text:Complete tear-off and replacement of the roof at the address above.", "heading:Terms"]);
  assert.deepEqual(roles(doc(node("a", "Scope", "h2"), node("b", "Your roof, three ways", "h1"))), ["heading:Scope", "title:Your roof, three ways"]);
  const edited: any = applyCopy(doc(node("a", "Roof replacement proposal", "h2"), node("x", "Prepared for", undefined, "customer.name")), { a: "One\n\nTwo", x: "not copy" });
  assert.deepEqual(edited.pages[0].children[0].children[0].props.blocks.map((block: any) => [block.style_ref, block.runs[0].text]), [["h2", "One"], ["h2", "Two"]]);
  assert.equal(edited.pages[0].children[0].children[1].props.blocks[0].runs[0].text, "Prepared for", "a bound node is never rewritten");
});

test("the first style chosen for any kind is the style for new documents, and the setup opens on it for the others (GP-102)", async () => {
  await setup();
  const { documentSetupDefaultThemeId, readDefaultDocumentThemeId, DOCUMENT_SETUP_MODULE } = await import("../documents/settings.js");
  // Kept before the setting was written for every kind: the first kind set up.
  assert.equal(documentSetupDefaultThemeId({ kinds: { invoice: { theme_id: "thm_triangles", applied_at: "2026-11-02T00:00:00Z" }, change_order: { theme_id: "thm_clean", applied_at: "2026-11-01T00:00:00Z" } } }), "thm_clean");
  assert.equal(documentSetupDefaultThemeId({ default_theme_id: "thm_margin", kinds: { invoice: { theme_id: "thm_clean", applied_at: "2026-11-01T00:00:00Z" } } }), "thm_margin");
  assert.equal(documentSetupDefaultThemeId({}), null);
  // An organization whose first document set up is a change order (the others' setups start over here).
  const storage = await import("../platform/storage.js");
  const record = await storage.readBranchModule(ORG, "default", DOCUMENT_SETUP_MODULE);
  await storage.saveBranchModule(ORG, "default", DOCUMENT_SETUP_MODULE, { data: {}, expected_revision: Number(record.revision || 0) }, { replace: true });
  assert.equal((await value(owner, "document-setup", "previews", { document_kind: "change_order" })).theme_id, "thm_margin", "nothing chosen: the platform's first style");
  await invoke(owner, "documents.setup.apply", { document_kind: "change_order", theme_id: "thm_clean" }, "gp102-change-order");
  assert.equal((await value(owner, "document-setup", "status")).default_theme_id, "thm_clean");
  assert.equal(await readDefaultDocumentThemeId(ORG), "thm_clean");
  assert.equal(await readDefaultDocumentThemeId(ORG, "invoice"), "thm_clean");
  for (const kind of ["invoice", "completion_certificate"]) assert.equal((await value(owner, "document-setup", "previews", { document_kind: kind })).theme_id, "thm_clean", kind);
  await invoke(owner, "documents.setup.apply", { document_kind: "invoice", theme_id: "thm_triangles" }, "gp102-invoice");
  assert.equal((await value(owner, "document-setup", "status")).default_theme_id, "thm_clean", "a later kind's style leaves it");
});

test("parts of the wording: a heading and what is under it, removed and added the same in the step's preview and the template (GP-97)", async () => {
  const { copyIndex, applyCopy } = await import("../documents/setup.js");
  // The step's own applyCopy (documents-setup.js), which lays the same changes over its preview as the person makes them.
  const source = await readFile(new URL("../../libraries/guided-experiences/documents-setup.js", import.meta.url), "utf8");
  const client = await import(`data:text/javascript;base64,${Buffer.from(`${source}\nexport { applyCopy as stepApplyCopy };`).toString("base64")}`);
  const text = (id: string, words: string, style?: string, extra: any = {}) => ({ id, type: "text", props: { blocks: [{ id: `${id}_b`, type: "paragraph", ...(style ? { style_ref: style } : {}), runs: [{ text: words, ...(extra.bind ? { bind: extra.bind } : {}) }] }] }, ...(extra.node || {}) });
  const long = (words: string) => `${words}, written out at length so that it reads as the document's own copy.`;
  const doc = () => ({ pages: [{ id: "pg", children: [{ id: "body", type: "frame", children: [
    { id: "head", type: "frame", children: [text("t", "Contingency agreement", "h2"), text("o", long("You are filing a claim"))] },
    text("h1", "What we do", "h3"), text("p1", long("We inspect the damage")),
    text("h2", "Claim approved", "h3"), text("p2", long("We do the approved work")), text("b2", "Claim: ", undefined, { bind: "claim.number" }),
    { id: "sp", type: "frame", name: "Spacer", children: [] },
    text("h3", "Payment terms", "h3"), { id: "w", type: "widget", props: { widget: "doc.payment_terms@1" } },
    text("lbl", "Terms"), text("p4", long("This proposal is valid for 30 days"))
  ] }] }] });
  const { fields, sections } = copyIndex(doc() as any);
  assert.deepEqual(sections.map((part) => [part.id, part.heading, part.texts, part.nodes, !!part.title, part.removable]), [
    ["t", "t", ["o"], ["t", "o"], true, false],
    ["h1", "h1", ["p1"], ["h1", "p1"], false, true],
    ["h2", "h2", ["p2"], ["h2", "p2", "b2"], false, true],
    ["h3", "h3", [], ["h3", "w"], false, false],
    ["lbl", "lbl", ["p4"], ["lbl", "p4"], false, true]
  ], "the title is not removed, nor a heading over something other than text; a part runs to a spacer");
  assert.equal(fields.find((field) => field.node_id === "lbl")?.role, "heading", "a short label over a paragraph of copy heads it");

  const changes = { removed: ["h1", "t", "h3"], added: [{ id: "nd_gxa", after: "h2" }, { id: "nd_gxb", after: "nd_gxa" }, { id: "nd_gxc", after: "h2" }, { id: "nd_gxe", after: "h1" }] };
  const copy = { nd_gxa_h: "Warranty", nd_gxa_t: "Ten years on our work.\n\nLifetime on shingles.", nd_gxb_t: "Text alone", nd_gxc_h: "  ", t: "Storm claim agreement", p1: "gone with its part" };
  const server: any = applyCopy(doc() as any, copy, changes);
  const step: any = client.stepApplyCopy(doc(), copy, changes, sections);
  assert.deepEqual(step, server, "the preview and the saved template are the same");
  const flat = (definition: any) => { const out: string[] = []; const walk = (list: any[]) => { for (const node of list || []) { out.push(`${node.id}${node.type === "text" ? `:${node.props.blocks.map((block: any) => `${block.style_ref || ""}|${block.runs[0].text}`).join("/")}` : ""}`); walk(node.children); } }; walk(definition.pages[0].children); return out; };
  const after = flat(server);
  assert.deepEqual(after.slice(0, 4), ["body", "head", "t:h2|Storm claim agreement", `o:|${long("You are filing a claim")}`], "the title stays, changed");
  assert.ok(!after.some((entry) => /^(h1|p1):/.test(entry)), "a part removed goes with everything in it");
  assert.ok(after.includes("h3:h3|Payment terms") && after.includes("w"), "a part that is not all text stays");
  assert.ok(!after.some((entry) => entry.startsWith("nd_gxe")), "a part added with no words is not added");
  assert.deepEqual(after.slice(after.indexOf("b2:|Claim: ") + 1, after.indexOf("sp")), ["nd_gxa_h:h3|Warranty", "nd_gxa_t:|Ten years on our work./|Lifetime on shingles.", "nd_gxb_t:|Text alone"],
    "parts added go in after the part named, at its end, before the spacer; a part with no heading words is just its text; one with no words at all is left out");
  assert.equal(server.pages[0].children[0].children.find((node: any) => node.id === "nd_gxa_h").bind, null, "nothing bound comes with a part made like another");
});

test("the copy step lists the agreement's parts and the finish removes and adds them (GP-97)", async () => {
  await setup();
  const storage = await import("../documents/storage.js");
  const insuranceOnly = { document_kind: "proposal", proposal_kinds: "insurance" };
  const copy = await value(owner, "document-setup", "copy", { ...insuranceOnly, theme_id: "thm_clean" });
  const named = (words: string) => copy.sections.find((part: any) => copy.fields.find((field: any) => field.node_id === part.heading)?.text === words);
  const denied = named("Claim denied"), cancel = named("Right to cancel");
  assert.ok(denied?.removable && cancel?.removable, "each part of the agreement under its heading can be removed");
  assert.equal(copy.sections[0].title, true);
  assert.equal(copy.sections[0].removable, false, "the title cannot");
  await invoke(owner, "documents.setup.apply", { ...insuranceOnly, theme_id: "thm_clean",
    copy: { nd_gxw_h: "Warranty", nd_gxw_t: "Our workmanship is warranted for ten years from the day the work is finished." },
    copy_sections: { removed: [denied.id], added: [{ id: "nd_gxw", after: cancel.id }] } }, "sections-insurance-only");
  const saved = JSON.stringify((await storage.readDocumentTemplateVersion(ORG, "tpl_setup_insurance_agreement") as any).definition);
  for (const id of denied.nodes) assert.ok(!saved.includes(`"${id}"`), `${id} is removed with its part`);
  assert.ok(saved.indexOf("Right to cancel") < saved.indexOf("\"Warranty\"") && saved.includes("ten years from the day"), "the part added follows the one it was added after");
  await assert.rejects(() => invoke(owner, "documents.setup.apply", { ...insuranceOnly, theme_id: "thm_clean", copy_sections: { added: [{ id: "bad id", after: cancel.id }] } }, "sections-bad"), /./, "ids are checked");
});

test("the styles are the library's themes in their order: a theme put in the library is offered and applied (GP-96)", async () => {
  await setup();
  const { applyLibraryChange } = await import("../config-library/library.js");
  const { documentThemeKind } = await import("../config-library/kinds/document-theme.js");
  const clean = JSON.parse(await readFile(new URL("../config-library/snapshot/document_theme/thm_clean.json", import.meta.url), "utf8")).data;
  // A style with no chrome at all: no header band, no rail, no corners.
  const blank = { ...structuredClone(clean), name: "Blank", description: "No border, band or corners.", order: 110 };
  blank.definition.name = "Blank";
  blank.definition.page_masters = [{ id: "m_blank_body", match: { role: "*" }, chrome: [], content_inset: { top: 48, left: 48, right: 48, bottom: 48 } }];
  const parsed = documentThemeKind.schema.parse(blank);
  assert.equal(parsed.order, 110, "a theme says where it stands");
  assert.deepEqual(documentThemeKind.validate!(parsed, {} as any), [], "the entry passes the kind's checks");
  applyLibraryChange({ kind: "document_theme", id: "thm_test_blank", revision: 1, sha256: "test-thm_test_blank", title: "Blank", data: blank, updated_at: "", updated_by: "test" });
  try {
    const status = await value(owner, "document-setup", "status");
    assert.deepEqual(status.themes.map((theme: any) => theme.id), ["thm_margin", "thm_clean", "thm_triangles", "thm_test_blank"], "Margin by its order, the themes with no order, then by its own");
    assert.equal(status.themes.at(-1).name, "Blank");
    const previews = await value(owner, "document-setup", "previews", { document_kind: "change_order" });
    const preview = previews.previews.find((entry: any) => entry.theme_id === "thm_test_blank");
    assert.ok(preview && preview.resolved_definition.pages.length > 0, "the new style is previewed");
    await invoke(owner, "documents.setup.apply", { document_kind: "change_order", theme_id: "thm_test_blank" }, "gp96-blank");
    const storage = await import("../documents/storage.js");
    assert.deepEqual(((await storage.readDocumentTemplateVersion(ORG, "tpl_setup_change_order")) as any).definition.theme_ref, { theme_id: "thm_test_blank" });
    await assert.rejects(() => invoke(owner, "documents.setup.apply", { document_kind: "change_order", theme_id: "thm_nothing" }, "gp96-unknown"), /no style thm_nothing/);
    // The editor's catalog lists the organization's copies in the same order, each with its place.
    const { themesInStyleOrder } = await import("../documents/library-copies.js");
    const listed = themesInStyleOrder([{ id: "thm_own" }, { id: "thm_test_blank" }, { id: "thm_triangles" }, { id: "thm_clean" }] as any[]);
    assert.deepEqual(listed.map((theme: any) => [theme.id, theme.order]), [["thm_clean", 100], ["thm_triangles", 100], ["thm_test_blank", 110], ["thm_own", undefined]]);
  } finally {
    applyLibraryChange({ kind: "document_theme", id: "thm_test_blank", revision: 2, deleted: true });
  }
});

test("an organization that has chosen no style has the library's first (Margin, the left rail, on dev); a new document from a library template takes it until the organization chooses (GP-301)", async () => {
  await setup();
  const { applyLibraryChange, libraryEntry } = await import("../config-library/library.js");
  const settings = await import("../documents/settings.js");
  const storage = await import("../platform/storage.js");
  const service = await import("../documents/service.js");
  const record = await storage.readBranchModule(ORG, "default", settings.DOCUMENT_SETUP_MODULE);
  await storage.saveBranchModule(ORG, "default", settings.DOCUMENT_SETUP_MODULE, { data: {}, expected_revision: Number(record.revision || 0) }, { replace: true });
  // Margin's `order` puts it first: the setup opens on it and an organization that has not chosen has it.
  assert.equal(await settings.readDefaultDocumentThemeId("org_document_setup_never"), "thm_margin", "nothing kept at all");
  // With no order of its own, the library would fall back to its ids (Clean first): the order is what makes it Margin.
  const margin = libraryEntry("document_theme", "thm_margin")!;
  assert.equal((margin.data as any).order, 10, "Margin carries its place");
  applyLibraryChange({ ...margin, data: { ...(margin.data as any), order: undefined }, revision: margin.revision + 1, sha256: "test-gp301-margin" });
  assert.equal(await settings.readDefaultDocumentThemeId(ORG), "thm_clean", "without the order: the first id");
  applyLibraryChange({ ...margin, revision: margin.revision + 2 });
  try {
    assert.equal(await settings.readDefaultDocumentThemeId(ORG), "thm_margin");
    assert.equal(await settings.readDefaultDocumentThemeId(ORG, "invoice"), "thm_margin");
    assert.equal((await value(owner, "document-setup", "previews", { document_kind: "invoice" })).theme_id, "thm_margin", "the setup opens on it");
    const create = async (input: Record<string, unknown>) => (await service.createDocumentInstance(ORG, "", input, owner)).document as any;
    const invoice = await create({ document_type: "invoice", template_id: "tpl_invoice_default" });
    assert.deepEqual(invoice.theme_ref, { theme_id: "thm_margin" }, "the library invoice's own style gives way");
    assert.deepEqual(invoice.overrides, [], "the style lays its page out when it renders: nothing is written into the document");
    const asked = await create({ document_type: "invoice", template_id: "tpl_invoice_default", theme_ref: { theme_id: "thm_triangles" } });
    assert.deepEqual(asked.theme_ref, { theme_id: "thm_triangles" }, "a style asked for (a copy's) wins");
    assert.deepEqual(asked.overrides, []);
    assert.deepEqual((await create({ document_type: "contract", template_id: "tpl_setup_insurance_agreement" })).theme_ref, { theme_id: "thm_clean" }, "the organization's own template (the setup's, in Clean) keeps its style");
    // Once the organization chooses, its choice is the style.
    await invoke(owner, "documents.setup.apply", { document_kind: "invoice", theme_id: "thm_triangles" }, "gp301-invoice");
    assert.equal(await settings.readDefaultDocumentThemeId(ORG), "thm_triangles");
    const chosen = await create({ document_type: "invoice", template_id: "tpl_invoice_default" });
    assert.deepEqual(chosen.theme_ref, { theme_id: "thm_triangles" });
  } finally {
    applyLibraryChange({ ...margin, revision: margin.revision + 3 });
  }
});
