import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// The Template Studio's pictures (documents/thumbnails.ts): queued by the lists, kept while what they show is the same,
// drawn again after a change, and pointed at another page by the assistant. A workflow has an icon instead (document-workflow-icons.test.ts). Draws with the real renderer, so it needs
// the same Chrome as the PDF tests.

type Json = Record<string, any>;
let storageRoot = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "document-thumbnails-"));
  Object.assign(process.env, { NODE_ENV: "test", DOCUMENT_THUMBNAILS: "1", DOCUMENT_THUMBNAIL_CONCURRENCY: "4", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(storageRoot, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development", EMAIL_OUTBOUND_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", CONFIG_LIBRARY_SOURCE: "snapshot" });
});
after(async () => {
  (await import("../config-library/library.js")).resetLibraryForTests();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

async function organization() {
  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const { authContext } = await signup.createTestInstance("swf_instant_full_org");
  await (await import("../platform/app-experience/activation.js")).startOfferedApp(authContext, "project.docs");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  return await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session);
}

test("themes, templates and folder documents have pictures that follow what they show", async () => {
  const ctx = await organization(), orgId = ctx.orgId;
  const thumbnails = await import("../documents/thumbnails.js");
  const themeDrafts = await import("../documents/theme-drafts.js"), templateDrafts = await import("../documents/template-drafts.js");
  const store = await import("../documents/storage.js");
  const { themeTools } = await import("../documents/theme-assistant.js"), { documentThumbnailTools } = await import("../documents/thumbnail-assistant.js");
  await (await import("../documents/library-copies.js")).ensureDefaultDocumentAssets(orgId);
  await store.ensureDefaultDocumentFolders(orgId);
  const folder = (await store.listDocumentFolders(orgId))[0] as Json;
  const flyer = (await store.readDocumentTemplateVersion(orgId, "tpl_invoice_default")) as Json;
  const item = await store.createDocumentFolderItem(orgId, folder.id, { name: "Flyer", item_type: "document", definition: flyer.definition }, ctx) as Json;
  const upload = await store.createDocumentFolderItem(orgId, folder.id, { name: "Photo", item_type: "media", media_ref: { media_id: "m1" } }, ctx) as Json;
  const rows = { theme: () => store.listDocumentThemes(orgId), template: () => store.listDocumentTemplates(orgId), item: () => store.listDocumentFolderItems(orgId, folder.id) };
  const list = async (kind: keyof typeof rows): Promise<Map<string, any> & { get(id: string): any }> => new Map((await thumbnails.withThumbnails(orgId, kind, await rows[kind]() as Json[], { drafts: true })).map((row: Json) => [row.id, row]));
  const write = async (name: string, bytes: Buffer) => { if (process.env.FM_THUMB_DIR) await (await import("node:fs/promises")).writeFile(path.join(process.env.FM_THUMB_DIR, `${name}.jpg`), bytes); };

  // The first list answers at once, with nothing drawn yet and everything queued.
  const kinds = ["theme", "template", "item"] as const;
  for (const kind of kinds) for (const [id, row] of await list(kind)) if (id !== upload.id) assert.deepEqual([row.thumbnail.key, row.thumbnail.pending], ["", true], `${kind} ${id}`);
  await thumbnails.thumbnailsIdle();
  const first = new Map<string, Json>();
  for (const kind of kinds) for (const [id, row] of await list(kind)) {
    if (id === upload.id) { assert.equal(row.thumbnail, null, "an uploaded photo is its own picture"); continue; }
    assert.ok(row.thumbnail.key, `${kind} ${id} was drawn`);
    assert.equal(row.thumbnail.pending, false, `${kind} ${id} is up to date`);
    const picture = await thumbnails.readThumbnail(orgId, kind, String(id));
    assert.equal(picture!.key, row.thumbnail.key);
    first.set(`${kind}:${id}`, row.thumbnail);
    await write(`${kind}-${id}`, picture!.bytes);
  }
  const keys = [...first].filter(([name]) => name.startsWith("theme:")).map(([, value]) => value.key);
  assert.equal(new Set(keys).size, keys.length, "each theme looks different");

  // A template's draft has a picture of its own; the published one stays until it is published, then takes the draft's.
  const templateId = "tpl_change_order_default";
  const editing = await templateDrafts.readTemplateForEditing(orgId, templateId);
  const definition = JSON.parse(JSON.stringify(editing.definition).replace("What is changing", "Extra work")) as Json;
  await templateDrafts.saveTemplateDraft(ctx, templateId, definition);
  let row = (await list("template")).get(templateId);
  assert.equal(row.draft_thumbnail.pending, true);
  assert.equal(row.thumbnail.key, first.get(`template:${templateId}`)!.key);
  await thumbnails.thumbnailsIdle();
  row = (await list("template")).get(templateId);
  assert.notEqual(row.draft_thumbnail.key, row.thumbnail.key);
  assert.equal(JSON.stringify(await templateDrafts.readTemplateForEditing(orgId, templateId)).includes("Jordan Ellis"), false, "the sample job is only in the picture");
  const drafted = row.draft_thumbnail.key;
  await templateDrafts.publishTemplateDraft(ctx, templateId);
  await list("template"); await thumbnails.thumbnailsIdle();
  row = (await list("template")).get(templateId);
  assert.deepEqual([row.thumbnail.key, row.draft_thumbnail], [drafted, undefined]);

  // Saving the same thing again changes nothing: no new picture.
  const same = await templateDrafts.readTemplateForEditing(orgId, "tpl_invoice_default");
  await store.publishDocumentTemplate(orgId, "tpl_invoice_default", { definition: same.definition }, ctx);
  assert.equal((await list("template")).get("tpl_invoice_default").thumbnail.pending, true);
  await thumbnails.thumbnailsIdle();
  assert.equal((await list("template")).get("tpl_invoice_default").thumbnail.key, first.get("template:tpl_invoice_default")!.key);

  // A published theme reaches the templates in it and no others: one that follows the company's default is in Margin here.
  await store.publishDocumentTemplate(orgId, "tpl_invoice_default", { definition: { ...same.definition, theme_ref: { theme_id: "thm_clean" } } }, ctx);
  await list("template"); await thumbnails.thumbnailsIdle();
  const inClean = (await list("template")).get("tpl_invoice_default").thumbnail.key; assert.notEqual(inClean, first.get("template:tpl_invoice_default")!.key);
  const theme = structuredClone((await themeDrafts.readThemeForEditing(orgId, "thm_margin")).definition) as Json;
  theme.tokens.colors = { ...theme.tokens.colors, primary: "#0b7a3b", accent: "#9be7bd" };
  await themeDrafts.saveThemeDraft(ctx, "thm_margin", theme);
  await themeDrafts.publishThemeDraft(ctx, "thm_margin");
  await list("theme"); await list("template"); await thumbnails.thumbnailsIdle();
  const themes = await list("theme"), templates = await list("template");
  assert.notEqual(themes.get("thm_margin").thumbnail.key, first.get("theme:thm_margin")!.key);
  assert.equal(themes.get("thm_clean").thumbnail.key, first.get("theme:thm_clean")!.key);
  assert.notEqual(templates.get(templateId).thumbnail.key, drafted);
  assert.equal(templates.get("tpl_invoice_default").thumbnail.key, inClean, "the invoice is in another theme");

  // The assistant chooses a theme's page design and a fresh drawing, with nothing left unpublished.
  const run = { orgId, ctx, scratch: {}, settings: {}, renders: [], subjectId: "" } as any;
  const change = themeTools.find((tool) => tool.name === "document_theme_change")!, choose = documentThumbnailTools[0]!;
  assert.deepEqual((await change.execute(run, { theme: "thm_clean", thumbnail: { design: "cover" } }, "k1") as Json).thumbnail, { design: "cover", drawn: true });
  assert.equal((await themeDrafts.readThemeForEditing(orgId, "thm_clean")).has_draft, false);
  assert.match(JSON.stringify(await choose.execute(run, { kind: "workflow", name: "wfl_invoice" }, "k2")), /document_workflow_icon_set/, "a workflow has an icon, not a picture");
  assert.equal((await choose.execute(run, { kind: "folder_document", name: "Flyer", redraw: true }, "k4") as Json).drawn, true);
  const chosen = { theme: (await list("theme")).get("thm_clean"), item: (await list("item")).get(item.id) };
  for (const [kind, entry] of Object.entries(chosen)) {
    assert.notEqual(entry.thumbnail.key, first.get(`${kind}:${entry.id}`)!.key, kind);
    assert.equal(entry.thumbnail.pending, false, kind);
  }
});

test("a template's versions have pictures, when and who, and one can be looked at whole and published again", async () => {
  const ctx = await organization(), orgId = ctx.orgId;
  const thumbnails = await import("../documents/thumbnails.js"), store = await import("../documents/storage.js");
  await (await import("../documents/library-copies.js")).ensureDefaultDocumentAssets(orgId);
  const id = "tpl_invoice_default", first = await store.readDocumentTemplateVersion(orgId, id) as Json;
  const before = Number((await store.readDocumentTemplate(orgId, id) as Json).current_version);
  const other = await store.readDocumentTemplateVersion(orgId, "tpl_change_order_default") as Json;
  await store.publishDocumentTemplate(orgId, id, { definition: other.definition, expected_version: before }, ctx);
  await thumbnails.pictureVersions(orgId, "template", id);
  await thumbnails.thumbnailsIdle();
  const versions = await thumbnails.pictureVersions(orgId, "template", id) as Json[];
  assert.deepEqual(versions.slice(0, 2).map((entry) => [entry.version, entry.current]), [[before + 1, true], [before, false]], "newest first");
  for (const entry of versions) {
    assert.ok(entry.thumbnail.key, `version ${entry.version} is pictured`);
    assert.ok(entry.published_at);
    assert.equal("definition" in entry, false, "never the definitions");
    const picture = await thumbnails.readThumbnail(orgId, "template", entry.picture_id);
    assert.ok(picture!.bytes.length > 1000);
  }
  assert.notEqual(versions[0]!.thumbnail.key, versions[1]!.thumbnail.key);
  const pages = await thumbnails.drawTemplateVersion(orgId, id, before);
  assert.ok(pages!.pages.length >= 1);
  assert.match(pages!.pages[0]!, /^data:image\//);
  assert.equal(await thumbnails.drawTemplateVersion(orgId, id, 999), null);

  // Rolling back is publishing the older definition again: a newer version, and the ones before it untouched.
  await store.publishDocumentTemplate(orgId, id, { definition: first.definition, expected_version: before + 1 }, ctx);
  assert.equal(Number((await store.readDocumentTemplate(orgId, id) as Json).current_version), before + 2);
  assert.equal((await thumbnails.pictureVersions(orgId, "template", id)).length, versions.length + 1);
  await thumbnails.thumbnailsIdle();
});

test("sample options are pictured with their own prices", async () => {
  const { sampleParams } = await import("../documents/widgets/samples.js");
  const { resolveDocumentInstance } = await import("../documents/service.js");
  const M = (await import("../documents/schemas.js")).FMDocModel as any;
  const definition = M.createDocument({ params: { scope_items: { type: "list", items: { type: "pricebook_line" } } } }) as Json;
  definition.pages = [{ ...M.createPage("body"), name: "params.scope_packages" }];
  const resolved: any = await resolveDocumentInstance((await organization()).orgId, { document_type: "proposal", status: "draft", title: "Options", params: sampleParams(definition) } as any, { target: "static", definition, overrides: [] } as any);
  assert.deepEqual(resolved.scope.params.scope_packages.map((option: Json) => option.price_cents), [1420000, 1675500, 2110000]);
});

test("a presentation is its first slide: published, unpublished, and FirstMate's own before they are the company's", async () => {
  const ctx = await organization(), thumbnails = await import("../documents/thumbnails.js");
  const library = await import("../documents/modules/presentation-library.js"), editing = await import("../documents/modules/presentation-editing.js");
  const waiting = await library.presentationDecks(ctx);
  assert.ok(waiting.every((deck) => deck.thumbnail!.pending && !deck.thumbnail!.key), "the first list answers at once");
  const { id } = await library.createOrganizationPresentation(ctx, { deck_id: "roofing_options" }) as Json;
  await library.presentationCards(ctx);
  await thumbnails.thumbnailsIdle();
  const card = async () => (await library.presentationCards(ctx)).find((row) => row.id === id) as Json;
  for (const deck of await library.presentationDecks(ctx)) assert.ok(deck.thumbnail!.key && (await thumbnails.readThumbnail(ctx.orgId, "presentation", deck.id))!.bytes.length > 1000, deck.name);
  const first = (await card()).thumbnail.key;
  assert.ok(first);

  const { layout } = await editing.requirePresentationEditing(ctx, id), changed = structuredClone(layout) as Json;
  changed.pages = [changed.pages[1], ...changed.pages.slice(2)];
  await editing.savePresentationDraft(ctx, id, { layout: changed });
  await card(); await thumbnails.thumbnailsIdle();
  const drafted = await card();
  assert.equal(drafted.thumbnail.key, first, "the published one stays until it is published");
  assert.ok(drafted.draft_thumbnail.key && drafted.draft_thumbnail.key !== first);
  await editing.publishPresentationDraft(ctx, id);
  await card(); await thumbnails.thumbnailsIdle();
  const published = await card();
  assert.deepEqual([published.thumbnail.key, published.draft_thumbnail], [drafted.draft_thumbnail.key, undefined]);
});
