import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Organizations' copies of the config library's document defaults (documents/library-copies.ts): how each copy
// stands, an untouched copy following the library, an edited one left alone until it is reset, copies from before the
// library, decks, retirement, price book rates, and the kinds' checks on a broken edit.

type Json = Record<string, any>;
let storageRoot = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "document-library-copies-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(storageRoot, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development", EMAIL_OUTBOUND_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", CONFIG_LIBRARY_SOURCE: "snapshot" });
});
after(async () => {
  (await import("../config-library/library.js")).resetLibraryForTests();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

let fixture: Promise<Json> | null = null;
function organization() {
  fixture ||= (async () => {
    const signup = await import("../signup-sandbox/service.js");
    await signup.ensureSeedData();
    const { authContext } = await signup.createTestInstance("swf_instant_full_org");
    await (await import("../platform/app-experience/activation.js")).startOfferedApp(authContext, "project.docs");
    (await import("../platform/publication/bootstrap.js")).initializePublication();
    const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session);
    const library = await import("../config-library/library.js");
    (await import("../config-library/kinds/index.js")).registerAllLibraryKinds();
    return { ctx, library, copies: await import("../documents/library-copies.js"), store: await import("../documents/storage.js"), kinds: await import("../config-library/kinds.js") };
  })();
  return fixture;
}
/** A newer library revision of an entry, as an edit on dev would make it (in this process only). */
function revise(library: Json, kind: string, id: string, change: (data: Json) => void) {
  const entry = library.libraryEntry(kind, id);
  const data = structuredClone(entry.data);
  change(data);
  library.applyLibraryChange({ ...entry, data, revision: entry.revision + 1, sha256: `${entry.sha256.slice(0, 56)}${String(entry.revision + 1).padStart(8, "0")}` });
  return library.libraryEntry(kind, id);
}
const state = async (kind: Json, orgId: string, id: string) => (await kind.orgCopies.status(orgId, [id]))[0];

test("a new organization's copies are the library's, with the price book's rate and the deck its workflow presents", async () => {
  const { ctx, kinds, store } = await organization();
  const template = kinds.libraryKind("document_template");
  const status = await template.orgCopies.status(ctx.orgId);
  assert.ok(status.filter((row: Json) => !["tpl_kitchen_estimate", "tpl_kitchen_selections", "tpl_same_day_service_authorization", "tpl_operations_scope_v1", "tpl_operations_proposal_v1", "tpl_checklist_default"].includes(row.id)).every((row: Json) => row.state === "library"), JSON.stringify(status));
  assert.equal(status.find((row: Json) => row.id === "tpl_kitchen_estimate").state, "missing", "a scope's own template waits until the scope issues it");
  for (const name of ["document_theme", "document_workflow", "presentation_deck"]) {
    const rows = await kinds.libraryKind(name).orgCopies.status(ctx.orgId);
    assert.ok(rows.some((row: Json) => row.state === "library"), `${name} copies are made`);
  }
  // The per-square rate comes from the organization's price book (GAF Timberline HDZ at $398), not the library.
  const quick = await store.readDocumentTemplate(ctx.orgId, "tpl_instant_roofing_quick");
  const version = await store.readDocumentTemplateVersion(ctx.orgId, "tpl_instant_roofing_quick", Number(quick.current_version));
  assert.equal(version.definition.params.rate_cents.default, 39800);
  const workflow = await store.readDocumentWorkflow(ctx.orgId, "wfl_instant_roofing_quick");
  assert.equal((await store.readDocumentWorkflowVersion(ctx.orgId, workflow.id, Number(workflow.current_version))).definition.contract.params.rate_cents.default, 39800);
  assert.equal(quick.metadata.preset, true);
  assert.deepEqual(Object.keys(quick.metadata.library).sort(), ["id", "kind", "revision", "sha256"]);
});

test("an untouched copy follows a newer library revision; an edited one is left alone until it is reset", async () => {
  const { ctx, copies, library, kinds, store } = await organization();
  const template = kinds.libraryKind("document_template");
  const before = await store.readDocumentTemplate(ctx.orgId, "tpl_invoice_default");
  // Edited by the organization: a publish of its own.
  const own = await store.readDocumentTemplate(ctx.orgId, "tpl_change_order_default");
  const ownVersion = await store.readDocumentTemplateVersion(ctx.orgId, own.id, Number(own.current_version));
  await store.publishDocumentTemplate(ctx.orgId, own.id, { definition: ownVersion.definition, expected_version: Number(own.current_version) }, ctx);
  assert.equal((await state(template, ctx.orgId, own.id)).state, "changed");

  const invoice = revise(library, "document_template", "tpl_invoice_default", (data) => { data.description = "Bill a payment."; });
  revise(library, "document_template", "tpl_change_order_default", (data) => { data.description = "Changed work."; });
  assert.equal((await state(template, ctx.orgId, "tpl_invoice_default")).state, "behind");
  await copies.ensureDefaultDocumentAssets(ctx.orgId, ctx, { refresh: true });
  const upgraded = await store.readDocumentTemplate(ctx.orgId, "tpl_invoice_default");
  assert.equal(Number(upgraded.current_version), Number(before.current_version) + 1, "republished once");
  assert.equal(upgraded.metadata.library.revision, invoice.revision);
  assert.equal((await state(template, ctx.orgId, "tpl_invoice_default")).state, "library");
  await copies.ensureDefaultDocumentAssets(ctx.orgId, ctx, { refresh: true });
  assert.equal(Number((await store.readDocumentTemplate(ctx.orgId, "tpl_invoice_default")).current_version), Number(upgraded.current_version), "a current copy is not republished");

  const edited = await store.readDocumentTemplate(ctx.orgId, own.id);
  assert.equal(edited.current_version, Number(own.current_version) + 1, "the organization's edit is kept");
  assert.equal(edited.metadata.preset, false);
  // Reset puts the library version back, as an upgrade would, and the copy follows the library again.
  await template.orgCopies.reset(ctx, own.id);
  const reset = await store.readDocumentTemplate(ctx.orgId, own.id);
  assert.equal(reset.metadata.preset, true);
  assert.equal((await state(template, ctx.orgId, own.id)).state, "library");
});

test("an untouched copy takes a renamed entry's name; a copy the organization renamed keeps its own until it is reset (GP-124)", async () => {
  const { ctx, copies, library, kinds, store } = await organization();
  const template = kinds.libraryKind("document_template");
  const given = (await store.readDocumentTemplate(ctx.orgId, "tpl_roofing_paper_upload")).name;
  // A copy made before its library name was recorded: named by its first revision.
  await store.patchDocumentTemplate(ctx.orgId, "tpl_roofing_paper_upload", { metadata: { library_name: "" } }, ctx);
  revise(library, "document_template", "tpl_roofing_paper_upload", (data) => { data.name = "Paper upload"; });
  await copies.ensureDefaultDocumentAssets(ctx.orgId, ctx, { refresh: true });
  const renamed = await store.readDocumentTemplate(ctx.orgId, "tpl_roofing_paper_upload");
  assert.notEqual(given, "Paper upload");
  assert.equal(renamed.name, "Paper upload");
  assert.equal(renamed.metadata.library_name, "Paper upload");
  assert.equal(renamed.metadata.preset, true);
  assert.equal((await state(template, ctx.orgId, "tpl_roofing_paper_upload")).state, "library");

  // The organization's own name (Studio renames with a patch) outlasts the library's next name.
  await store.patchDocumentTemplate(ctx.orgId, "tpl_roofing_paper_upload", { name: "Signed paper contract" }, ctx);
  revise(library, "document_template", "tpl_roofing_paper_upload", (data) => { data.name = "Paper contract upload"; });
  await copies.ensureDefaultDocumentAssets(ctx.orgId, ctx, { refresh: true });
  const own = await store.readDocumentTemplate(ctx.orgId, "tpl_roofing_paper_upload");
  assert.equal(own.name, "Signed paper contract");
  assert.equal((await state(template, ctx.orgId, "tpl_roofing_paper_upload")).state, "library", "the definition still follows");
  await template.orgCopies.reset(ctx, "tpl_roofing_paper_upload");
  assert.equal((await store.readDocumentTemplate(ctx.orgId, "tpl_roofing_paper_upload")).name, "Paper contract upload", "a reset takes the library's name back");

  // Upgraded before its name followed (code that only republished the definition): current, under the old name.
  const entry = revise(library, "document_template", "tpl_roofing_paper_upload", (data) => { data.name = "Paper upload"; });
  const current = await store.readDocumentTemplate(ctx.orgId, "tpl_roofing_paper_upload");
  await store.publishDocumentTemplate(ctx.orgId, current.id, { definition: (await store.readDocumentTemplateVersion(ctx.orgId, current.id, Number(current.current_version))).definition, expected_version: Number(current.current_version), metadata: { library: { kind: "document_template", id: entry.id, revision: entry.revision, sha256: entry.sha256 } } }, ctx, { systemPreset: true });
  assert.equal((await state(template, ctx.orgId, "tpl_roofing_paper_upload")).state, "library");
  await copies.ensureDefaultDocumentAssets(ctx.orgId, ctx, { refresh: true });
  const caughtUp = await store.readDocumentTemplate(ctx.orgId, "tpl_roofing_paper_upload");
  assert.equal(caughtUp.name, "Paper upload");
  assert.equal(Number(caughtUp.current_version), Number(current.current_version) + 1, "renamed without another publish");
});

test("a copy from before the library is stamped, not republished; an older one is upgraded", async () => {
  const { ctx, copies, kinds, store } = await organization();
  const workflow = kinds.libraryKind("document_workflow");
  const current = await store.readDocumentWorkflow(ctx.orgId, "wfl_invoice");
  // As documents/seeds.ts left it at DOCUMENT_PRESET_REVISION 38.
  await store.patchDocumentWorkflow(ctx.orgId, "wfl_invoice", { metadata: { library: null, preset_revision: 38 } }, ctx);
  const older = await store.readDocumentWorkflow(ctx.orgId, "wfl_change_order");
  await store.patchDocumentWorkflow(ctx.orgId, "wfl_change_order", { metadata: { library: null, preset_revision: 30 } }, ctx);
  assert.equal((await state(workflow, ctx.orgId, "wfl_invoice")).state, "library");
  assert.equal((await state(workflow, ctx.orgId, "wfl_change_order")).state, "behind");
  await copies.ensureDefaultDocumentAssets(ctx.orgId, ctx, { refresh: true });
  const stamped = await store.readDocumentWorkflow(ctx.orgId, "wfl_invoice");
  assert.equal(stamped.current_version, current.current_version);
  assert.ok(stamped.metadata.library?.sha256);
  assert.equal(Number((await store.readDocumentWorkflow(ctx.orgId, "wfl_change_order")).current_version), Number(older.current_version) + 1);
});

test("a deck the organization published itself is its own until reset; a newer library deck reaches an untouched copy", async () => {
  const { ctx, copies, library, kinds } = await organization();
  const deck = kinds.libraryKind("presentation_deck");
  const presentations = await import("../documents/modules/presentation-service.js");
  const publication = await import("../platform/publication/context.js");
  const pctx = publication.userPublicationContext(ctx, { executionKind: "module" });
  assert.equal((await state(deck, ctx.orgId, "roofing_gutters")).state, "library");
  const entry = library.libraryEntry("presentation_deck", "roofing_gutters");
  await presentations.publishPresentation(pctx, presentations.scopePresentationDefinition({ name: "Our gutter deck", layout: structuredClone(entry.data.layout) }), "preset_presentation_roofing_gutters");
  assert.equal((await state(deck, ctx.orgId, "roofing_gutters")).state, "changed");
  revise(library, "presentation_deck", "roofing_gutters", (data) => { data.name = "Gutters"; });
  assert.equal((await copies.ensureLibraryDeck(ctx.orgId, "roofing_gutters"))?.published, false, "an edited deck is never overwritten");
  await deck.orgCopies.reset(ctx, "roofing_gutters");
  assert.equal((await state(deck, ctx.orgId, "roofing_gutters")).state, "library");
  revise(library, "presentation_deck", "roofing_options", (data) => { data.name = "Three roofs"; });
  assert.equal((await state(deck, ctx.orgId, "roofing_options")).state, "behind");
  assert.equal((await copies.ensureLibraryDeck(ctx.orgId, "roofing_options"))?.published, true);
  assert.equal((await state(deck, ctx.orgId, "roofing_options")).state, "library");
});

test("an entry deleted from the library retires its untouched copies", async () => {
  const { ctx, copies, library, store } = await organization();
  const entry = library.libraryEntry("document_template", "tpl_money_report_default");
  library.applyLibraryChange({ kind: "document_template", id: entry.id, revision: entry.revision + 1, deleted: true });
  try {
    await copies.ensureDefaultDocumentAssets(ctx.orgId, ctx, { refresh: true });
    assert.equal((await store.readDocumentTemplate(ctx.orgId, "tpl_money_report_default")).status, "archived");
  } finally {
    library.resetLibraryForTests();
  }
});

test("the document kinds refuse a broken edit, cheaply", async () => {
  const { library } = await organization();
  (await import("../config-library/kinds/index.js")).registerAllLibraryKinds();
  const { checkEntry } = await import("../config-library/writes.js");
  const template = structuredClone(library.libraryEntry("document_template", "tpl_invoice_default").data);
  assert.deepEqual(checkEntry("document_template", "tpl_invoice_default", template).errors, []);
  const broken = structuredClone(template);
  broken.definition.theme_ref.theme_id = "thm_missing";
  broken.metadata.default_workflow_id = "wfl_missing";
  broken.pricebook_defaults = [{ param: "no_such_param", item_id: "gaf_hd" }];
  const errors = checkEntry("document_template", "tpl_invoice_default", broken).errors.join("\n");
  assert.match(errors, /no document theme thm_missing/);
  assert.match(errors, /no document workflow wfl_missing/);
  assert.match(errors, /no parameter no_such_param/);
  assert.ok(checkEntry("document_template", "x", { ...template, typo: 1 }).errors.length, "unknown fields are refused");
  const workflow = structuredClone(library.libraryEntry("document_workflow", "wfl_instant_roofing_detailed").data);
  workflow.definition.completion.presentation.module_id = "preset_presentation_roofing_missing";
  workflow.definition.steps[0].items[0].kind = "no_such_item";
  const workflowErrors = checkEntry("document_workflow", "wfl_instant_roofing_detailed", workflow).errors.join("\n");
  assert.match(workflowErrors, /no presentation deck roofing_missing/);
  assert.match(workflowErrors, /Unknown workflow item kind/);
  // Saves stay fast: the largest entry (a deck) is checked in well under a few hundred milliseconds.
  const deck = structuredClone(library.libraryEntry("presentation_deck", "roofing_itemized").data);
  const started = performance.now();
  assert.deepEqual(checkEntry("presentation_deck", "roofing_itemized", deck).errors, []);
  assert.ok(performance.now() - started < 300, `a deck check took ${Math.round(performance.now() - started)} ms`);
});

test("an untouched theme copy follows the company's colors; a theme the organization edited keeps its own (GP-95)", async () => {
  const { ctx, copies, store } = await organization();
  const { readGlobal, saveGlobal } = await import("../platform/storage.js");
  const primary = async (id: string) => {
    const theme = await store.readDocumentTheme(ctx.orgId, id);
    return { theme, colors: (await store.readDocumentThemeVersion(ctx.orgId, id, Number(theme.current_version))).definition.tokens.colors };
  };
  const brand = async (colors: Json) => {
    const data = (await readGlobal(ctx.orgId)).data || {};
    await saveGlobal(ctx.orgId, { data: { branding: { ...(data.branding || {}), colors: { ...(data.branding?.colors || {}), ...colors } } } });
  };
  // The copies were made with the signup's colors; the company then sets its own.
  await brand({ primary: "#D0B080", accent: "#D0B080", secondary: "#907040" });
  await copies.ensureThemeCopies(ctx.orgId);
  for (const id of ["thm_margin", "thm_clean", "thm_triangles"]) {
    const { theme, colors } = await primary(id);
    assert.equal(colors.primary, "#D0B080", id);
    assert.equal(colors.secondary, "#907040", id);
    assert.equal(theme.metadata.preset, true, `${id} stays untouched`);
  }
  // Nothing changed: nothing is republished.
  const margin = (await primary("thm_margin")).theme.current_version;
  await copies.ensureThemeCopies(ctx.orgId);
  assert.equal((await primary("thm_margin")).theme.current_version, margin);

  // A theme the organization edited is its own: a later rebrand leaves it alone.
  const own = await primary("thm_clean");
  const ownVersion = await store.readDocumentThemeVersion(ctx.orgId, "thm_clean", Number(own.theme.current_version));
  const definition = structuredClone(ownVersion.definition);
  definition.tokens.colors.primary = "#123456";
  await store.publishDocumentTheme(ctx.orgId, "thm_clean", { definition, expected_version: Number(own.theme.current_version) }, ctx);
  await brand({ primary: "#0F766E", accent: "#0F766E" });
  await copies.ensureThemeCopies(ctx.orgId);
  assert.equal((await primary("thm_clean")).colors.primary, "#123456");
  assert.equal((await primary("thm_margin")).colors.primary, "#0F766E");
});

test("the themes a theme list shows follow the company's colors, saved a moment ago too; an edited theme keeps its own (GP-105)", async () => {
  const { ctx, copies, store } = await organization();
  const { readGlobal, saveGlobal } = await import("../platform/storage.js");
  // What documents/api.ts lists (the editor's catalog and the themes list): each theme with its current definition.
  const listed = async () => await copies.themesFollowingBrand(ctx.orgId, await Promise.all((await store.listDocumentThemes(ctx.orgId)).map(async (theme: Json) => ({
    ...theme, definition: (await store.readDocumentThemeVersion(ctx.orgId, theme.id, Number(theme.current_version))).definition
  }))));
  const data: Json = (await readGlobal(ctx.orgId)).data || {};
  await saveGlobal(ctx.orgId, { data: { branding: { ...(data.branding || {}), colors: { ...(data.branding?.colors || {}), primary: "#7C3AED", accent: "#7C3AED", secondary: "#4C1D95" } } } });
  const themes: Json[] = await listed();
  const byId = (id: string) => themes.find((theme) => theme.id === id)!;
  for (const id of ["thm_margin", "thm_triangles"]) {
    assert.equal(byId(id).definition.tokens.colors.primary, "#7C3AED", `${id} sample shows the brand`);
    assert.equal(byId(id).definition.tokens.colors.accent, "#4C1D95", id);
    const stored = await store.readDocumentTheme(ctx.orgId, id);
    assert.equal(stored.current_version, byId(id).current_version, `${id} copy was republished with the brand`);
    assert.equal(stored.metadata.preset, true, `${id} stays untouched`);
  }
  // The organization's own Clean (GP-95's test edited it) keeps its color.
  assert.equal(byId("thm_clean").definition.tokens.colors.primary, "#123456");
  // A list that already matches publishes nothing.
  const margin = byId("thm_margin").current_version;
  assert.equal((await listed()).find((theme: Json) => theme.id === "thm_margin").current_version, margin);
  assert.equal((await store.readDocumentTheme(ctx.orgId, "thm_margin")).current_version, margin);
});

test("a copied organization's untouched theme follows the company's colors: versions under the source's ids are read (GP-562)", async () => {
  const { ctx, copies, store } = await organization();
  const storage = await import("../platform/storage.js");
  // An organization copy (platform/org-copy) keeps record ids, and a version row's id is hashed from the organization
  // that published it: move thm_triangles' versions to ids another organization would have given them.
  for (const row of await storage.listDocuments(ctx.orgId, "document_theme_versions")) {
    if (row.data?.template_id !== "thm_triangles") continue;
    const id = `docthm_version_source_${row.data.version}`;
    await storage.deleteDocument(ctx.orgId, "document_theme_versions", row.id);
    await storage.upsertDocument(ctx.orgId, "document_theme_versions", { id, data: { ...row.data, id }, metadata: row.metadata }, { replace: true });
  }
  const theme = await store.readDocumentTheme(ctx.orgId, "thm_triangles");
  const version = Number(theme.current_version);
  assert.equal((await store.readDocumentThemeVersion(ctx.orgId, "thm_triangles", version))?.version, version, "a copied version is found");
  const data: Json = (await storage.readGlobal(ctx.orgId)).data || {};
  await storage.saveGlobal(ctx.orgId, { data: { branding: { ...(data.branding || {}), colors: { ...(data.branding?.colors || {}), primary: "#073674", accent: "#073674", secondary: "#D5B25F" } } } });
  await copies.ensureThemeCopies(ctx.orgId);
  const after = await store.readDocumentTheme(ctx.orgId, "thm_triangles");
  assert.equal(after.current_version, version + 1, "the stale copy is republished with the brand");
  assert.equal((await store.readDocumentThemeVersion(ctx.orgId, "thm_triangles", version + 1)).definition.tokens.colors.primary, "#073674");
  assert.equal(after.metadata.preset, true, "and stays untouched");
});
