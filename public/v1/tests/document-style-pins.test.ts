import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// A document pins its style (docs/architecture/document-themes.md, "A document pins its style"): the theme version and
// the branding version current when it was made. Publishing a theme or changing the company's branding reaches only
// documents made afterwards; a document moves only when someone chooses it. A document not sent yet shows its edits
// in its next PDF.
const dir = await mkdtemp(path.join(os.tmpdir(), "document-style-pins-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
// On PostgreSQL, as dev and production run: node tests/run-embedded-postgres.mjs tests/document-style-pins.test.ts
if (process.env.TEST_POSTGRES_URL) Object.assign(process.env, { FIRSTMEASURE_DATABASE_MODE: "postgres", DATABASE_URL: process.env.TEST_POSTGRES_URL, POSTGRES_AUTO_MIGRATE: "false", POSTGRES_POOL_MAX: "4" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_document_style_pins";
const owner = { orgId: ORG, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true, "platform.documents": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } } as any;
const run = (subject: string): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: "owner", ctx: owner, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
const THEME = "thm_triangles";

async function setup() {
  await import("../src/app.js").catch(() => null);
  const platform = await import("../platform/storage.js");
  if (!await platform.readOrganization(ORG).catch(() => null)) {
    await platform.createOrganization({ id: ORG, name: "Style pins" });
    await platform.mutateGlobal(ORG, () => ({ data: { branding: { colors: { primary: "#112233", accent: "#112233" } } } }));
    await (await import("../documents/library-copies.js")).ensureDefaultDocumentAssets(ORG);
  }
  return {
    platform,
    service: await import("../documents/service.js"),
    storage: await import("../documents/storage.js"),
    pins: await import("../documents/style-pins.js")
  };
}

/** Publishes a new version of the theme with a mark in its definition, as Template Studio's publish does. */
async function publishThemeVersion(mark: string) {
  const storage = await import("../documents/storage.js");
  const current = await storage.readDocumentThemeVersion(ORG, THEME);
  const definition = { ...(current!.definition as any), metadata: { ...((current!.definition as any).metadata || {}), test_mark: mark } };
  await storage.publishDocumentTheme(ORG, THEME, { definition }, owner);
  return Number((await storage.readDocumentTheme(ORG, THEME)).current_version);
}

async function setBrandColor(color: string) {
  const platform = await import("../platform/storage.js");
  await platform.mutateGlobal(ORG, (current: any) => ({ data: { branding: { ...(current?.data?.branding || {}), colors: { primary: color, accent: color } } } }));
}

test("a document pins the theme version and branding current when it is made; publishing or rebranding reaches only new documents", async () => {
  const { service, storage, pins } = await setup();
  const before = Number((await storage.readDocumentTheme(ORG, THEME)).current_version);
  const { document: first } = await service.createDocumentInstance(ORG, "", { document_type: "proposal", theme_ref: { theme_id: THEME } }, owner);
  assert.deepEqual(first.theme_ref, { theme_id: THEME, version: before });
  const brandingRef = first.branding_ref as any;
  assert.match(brandingRef.branding_id, /^docbrand_/);
  const pinnedBranding = await pins.readBrandingVersion(ORG, brandingRef);
  assert.equal((pinnedBranding!.branding as any).colors.primary, "#112233");

  const published = await publishThemeVersion("v-next");
  assert.equal(published, before + 1);
  await setBrandColor("#aa0000");

  // The first document is unchanged: its record, and what it renders.
  const kept = await storage.readDocumentInstance(ORG, String(first.id));
  assert.deepEqual(kept.theme_ref, first.theme_ref);
  assert.deepEqual(kept.branding_ref, first.branding_ref);
  const keptResolved = await service.resolveDocumentInstance(ORG, kept);
  assert.equal((keptResolved.theme as any).metadata?.test_mark, undefined, "the old theme version is drawn");
  assert.equal((keptResolved.theme_ref as any).version, before);
  assert.equal(((keptResolved.scope as any).org.branding.colors.primary), "#112233", "the old branding is drawn");

  // A document made now pins the new ones.
  const { document: second } = await service.createDocumentInstance(ORG, "", { document_type: "proposal", theme_ref: { theme_id: THEME } }, owner);
  assert.equal((second.theme_ref as any).version, published);
  const secondResolved = await service.resolveDocumentInstance(ORG, second);
  assert.equal((secondResolved.theme as any).metadata?.test_mark, "v-next");
  assert.equal(((secondResolved.scope as any).org.branding.colors.primary), "#aa0000");
  assert.notEqual((second.branding_ref as any).branding_id, brandingRef.branding_id);

  // Equal branding is one version.
  const { document: third } = await service.createDocumentInstance(ORG, "", { document_type: "invoice" }, owner);
  assert.equal((third.branding_ref as any).branding_id, (second.branding_ref as any).branding_id);
  // A document with no theme of its own pins its type's default, marked implied ("Template default").
  const implied = await pins.pinThemeRef(ORG, null, "proposal");
  assert.equal(implied?.implied, true);
  assert.equal(pins.chosenThemeId({ theme_ref: implied } as any), "");

  // The editor's notice: the first document has newer ones; the second does not.
  const status = await pins.documentStyleStatus(ORG, kept);
  assert.deepEqual([status.theme.version, status.theme.latest_version, status.theme.newer, status.branding.newer, status.newer_available], [before, published, true, true, true]);
  assert.equal((await pins.documentStyleStatus(ORG, second)).newer_available, false);
});

test("changing a document's theme is a choice: it pins the version chosen; style_update moves to the newest theme and branding", async () => {
  const { service, storage, pins } = await setup();
  const { document } = await service.createDocumentInstance(ORG, "", { document_type: "proposal", theme_ref: { theme_id: THEME } }, owner);
  const id = String(document.id);
  const pinned = (document.theme_ref as any).version;
  const newer = await publishThemeVersion("chosen");
  await setBrandColor("#00aa00");

  // An edit that is not about style changes no pin.
  const edited = await service.patchDocumentInstance(ORG, id, { title: "Edited" }, owner);
  assert.equal((edited.theme_ref as any).version, pinned);
  assert.deepEqual(edited.branding_ref, document.branding_ref);

  // Choosing an older version that exists keeps it; choosing the theme without one pins its newest.
  const older = await service.patchDocumentInstance(ORG, id, { theme_ref: { theme_id: THEME, version: 1 } }, owner);
  assert.deepEqual(older.theme_ref, { theme_id: THEME, version: 1 });
  const chosen = await service.patchDocumentInstance(ORG, id, { theme_ref: { theme_id: "thm_clean" } }, owner);
  assert.deepEqual(chosen.theme_ref, { theme_id: "thm_clean", version: await pins.currentThemeVersion(ORG, "thm_clean") });
  const back = await service.patchDocumentInstance(ORG, id, { theme_ref: { theme_id: THEME } }, owner);
  assert.equal((back.theme_ref as any).version, newer);
  assert.deepEqual(back.branding_ref, document.branding_ref, "choosing a theme keeps the branding");

  // The assistant: the styles tool says newer branding exists; the update tool moves to it.
  const { documentStyleTools } = await import("../documents/style-assistant.js");
  const tool = (name: string) => documentStyleTools.find((entry) => entry.name === name)!;
  const subject = `agentic-flow:proposal_generate:${id}`;
  const listed = await tool("proposal_builder_styles").execute(run(subject), {}, "r1") as any;
  assert.equal(listed.newer_branding, true);
  assert.equal(listed.newer_theme_version, false);
  const updated = await tool("proposal_builder_style_update").execute(run(subject), {}, "u1") as any;
  assert.equal(updated.ok, true);
  assert.equal(updated.branding_updated, true);
  const saved = await storage.readDocumentInstance(ORG, id);
  assert.equal(((await pins.readBrandingVersion(ORG, saved.branding_ref))!.branding as any).colors.primary, "#00aa00");
  assert.equal(((await tool("proposal_builder_style_update").execute(run(subject), {}, "u2")) as any).unchanged, true);

  // The patch itself, as the documents app's "Use the newest" sends it.
  await publishThemeVersion("after-update");
  const restyled = await service.patchDocumentInstance(ORG, id, { style_update: true }, owner);
  assert.equal((restyled.theme_ref as any).version, await pins.currentThemeVersion(ORG, THEME));
});

test("a document not sent yet shows its edits in its next PDF; a sent one keeps the snapshot its recipients have", async () => {
  const { service, storage } = await setup();
  const { document } = await service.createDocumentInstance(ORG, "", { document_type: "proposal", theme_ref: { theme_id: THEME } }, owner);
  const id = String(document.id);
  const pdf = () => service.generateDocumentPdf(ORG, id, {}, owner);

  const first = await pdf();
  const firstSnapshot = String((first.snapshot as any).id);
  assert.equal(Number((first.snapshot as any).document_revision) > 0, true);
  // Nothing changed: the same snapshot (recording the PDF on the document is not an edit).
  assert.equal(String(((await pdf()).snapshot as any).id), firstSnapshot);

  // An edit (content, theme choice) makes a new one, drawn with the edit.
  await service.patchDocumentInstance(ORG, id, { title: "Second title" }, owner);
  const second = await pdf();
  assert.notEqual(String((second.snapshot as any).id), firstSnapshot);
  assert.equal((second.snapshot as any).title, "Second title");
  await service.patchDocumentInstance(ORG, id, { theme_ref: { theme_id: "thm_clean" } }, owner);
  const third = await pdf();
  assert.notEqual(String((third.snapshot as any).id), String((second.snapshot as any).id));
  assert.equal(String(((await pdf()).snapshot as any).id), String((third.snapshot as any).id));
  // A snapshot asked for by id is that snapshot.
  assert.equal(String(((await service.generateDocumentPdf(ORG, id, { snapshot_id: firstSnapshot, store: false }, owner)).snapshot as any).id), firstSnapshot);

  // An edit forgets the stored file, and the plain PDF route never serves the one from before it.
  assert.ok((await storage.readDocumentInstance(ORG, id)).pdf && ((await storage.readDocumentInstance(ORG, id)).pdf as any).latest_media_id);
  const editedAgain = await service.patchDocumentInstance(ORG, id, { title: "Third title" }, owner);
  assert.deepEqual(editedAgain.pdf, {});
  await service.readDocumentPdfFile(ORG, id);
  const refreshed = await storage.readDocumentInstance(ORG, id);
  const kept = String((refreshed.delivery as any).current_snapshot_id);
  assert.notEqual(kept, String((third.snapshot as any).id));
  assert.equal((await storage.readDocumentSnapshot(ORG, kept)).title, "Third title");

  // Sent: the snapshot the recipients have stays until it is sent again, edited or not.
  const current = await storage.readDocumentInstance(ORG, id);
  await storage.saveDocumentInstance(ORG, id, { ...current, status: "sent", delivery: { ...(current.delivery as any), sent_at: new Date().toISOString() } });
  await service.patchDocumentInstance(ORG, id, { title: "After sending" }, owner);
  assert.equal(String(((await pdf()).snapshot as any).id), kept);

  // Shared in the customer portal without being sent: the customer's copy does not change under them either.
  const shared = String((await service.createDocumentInstance(ORG, "", { document_type: "proposal" }, owner)).document.id);
  const copy = await service.createSnapshot(ORG, shared, { reason: "portal_share" }, owner);
  await service.patchDocumentInstance(ORG, shared, { title: "Edited after sharing" }, owner);
  const sharedPdf = await service.generateDocumentPdf(ORG, shared, {}, owner);
  assert.equal(String((sharedPdf.snapshot as any).id), String(copy.id));
  assert.equal(((await storage.readDocumentInstance(ORG, shared)).delivery as any).current_snapshot_id, copy.id);
});

test("documents made before pins are pinned once; a restyle moves documents not sent yet; signed ones never change", async () => {
  const { service, storage, pins } = await setup();
  const make = async (title: string) => String((await service.createDocumentInstance(ORG, "", { document_type: "proposal", title, theme_ref: { theme_id: THEME } }, owner)).document.id);
  const unpinnedId = await make("Old"), sentId = await make("Sent"), signedId = await make("Signed");
  const strip = async (id: string, extra: Record<string, unknown> = {}) => {
    const doc = await storage.readDocumentInstance(ORG, id);
    const { branding_ref: _branding, ...rest } = doc as any;
    await storage.saveDocumentInstance(ORG, id, { ...rest, theme_ref: { theme_id: THEME }, ...extra });
  };
  await strip(unpinnedId);
  await strip(sentId, { delivery: { sent_at: new Date().toISOString() }, status: "sent" });
  const signedBefore = await storage.readDocumentInstance(ORG, signedId);
  await storage.saveDocumentInstance(ORG, signedId, { ...signedBefore, status: "signed" });
  const signedPins = await storage.readDocumentInstance(ORG, signedId);

  const sentAsIs = await storage.readDocumentInstance(ORG, sentId);
  const swept = await pins.sweepUnpinnedDocuments();
  assert.ok(swept.pinned >= 1);
  assert.deepEqual([swept.failed, swept.errors], [0, []]);
  const latest = await pins.currentThemeVersion(ORG, THEME);
  const migrated = await storage.readDocumentInstance(ORG, unpinnedId);
  assert.equal((migrated.theme_ref as any).version, latest, "pinned to the version current at migration");
  assert.ok((migrated.branding_ref as any).branding_id);
  // What a customer already has, and the signing package made from it, are not touched.
  assert.deepEqual(await storage.readDocumentInstance(ORG, sentId), sentAsIs);
  // Run again: nothing left to pin.
  const revision = Number((await storage.readDocumentInstance(ORG, unpinnedId)).revision);
  await pins.pinOrganizationDocuments(ORG, "unpinned");
  assert.equal(Number((await storage.readDocumentInstance(ORG, unpinnedId)).revision), revision);

  // A restyle (a Signup Suite launch with its own brand): unsent documents move, sent and signed ones do not.
  const sentBefore = await storage.readDocumentInstance(ORG, sentId);
  await setBrandColor("#0000aa");
  const newest = await publishThemeVersion("restyle");
  await pins.pinOrganizationDocuments(ORG, "restyle");
  const moved = await storage.readDocumentInstance(ORG, unpinnedId);
  assert.equal((moved.theme_ref as any).version, newest);
  assert.equal(((await pins.readBrandingVersion(ORG, moved.branding_ref))!.branding as any).colors.primary, "#0000aa");
  assert.deepEqual((await storage.readDocumentInstance(ORG, sentId)).branding_ref, sentBefore.branding_ref);
  const signedAfter = await storage.readDocumentInstance(ORG, signedId);
  assert.deepEqual([signedAfter.theme_ref, signedAfter.branding_ref, signedAfter.revision], [signedPins.theme_ref, signedPins.branding_ref, signedPins.revision]);
});

test("a branding version is the same in a copied organization: no organization or media ids in what its checksum covers", async () => {
  const { platform, pins } = await setup();
  const record = { branch_id: "default", branding: pins.portableBranding({ colors: { primary: "#123456" }, logo_media_id: `organization_${ORG}_logo`, logo: `organizations/${ORG}/logo.png`, font: "Inter" }), logo_url: "data:image/png;base64,AAAA" };
  assert.deepEqual(record.branding, { colors: { primary: "#123456" }, font: "Inter" });
  const ref = await pins.storeBrandingVersion(ORG, record);
  // The org copy rewrites the organization id wherever it appears (platform/org-copy/copy.ts Rewriter).
  const COPY = "org_document_style_pins_copy";
  await platform.createOrganization({ id: COPY, name: "Copy" });
  const row = await platform.readDocument(ORG, pins.DOCUMENT_BRANDING_VERSION_COLLECTION, ref.branding_id);
  const rewritten = JSON.parse(JSON.stringify(row.data).split(ORG).join(COPY));
  await platform.upsertDocument(COPY, pins.DOCUMENT_BRANDING_VERSION_COLLECTION, { id: ref.branding_id, data: rewritten });
  const copied = await pins.readBrandingVersion(COPY, ref);
  assert.equal(copied?.checksum, ref.checksum);
  // A tampered version is refused.
  await platform.upsertDocument(COPY, pins.DOCUMENT_BRANDING_VERSION_COLLECTION, { id: ref.branding_id, data: { ...rewritten, branding: { colors: { primary: "#000000" } } } }, { replace: true });
  await assert.rejects(pins.readBrandingVersion(COPY, ref), { code: "document_branding_checksum" });
  // The org copy has a rule for the collection.
  const { COLLECTION_RULES } = await import("../platform/org-copy/rules.js");
  assert.equal((COLLECTION_RULES as any)[pins.DOCUMENT_BRANDING_VERSION_COLLECTION]?.copy, "copy");
});

test("a document copied to another organization brings its template, theme, branding and pictures whole, and draws the same", async () => {
  const { platform, service, storage, pins } = await setup();
  const bundles = await import("../documents/bundle.js");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const media = await platform.storeMediaUpload(ORG, { ownerType: "organization", ownerId: ORG, slot: "bundle_picture", collection: "documents", scope: "organization", fileName: "roof.png", contentType: "image/png", bytes: png, metadata: {}, thumbnails: false, compression: false } as any);
  await setBrandColor("#7711aa");
  const definition = { schema_version: 1, kind: "document", settings: { paper: { size: "letter", orientation: "portrait" } }, params: {}, pages: [{ id: "page_1", children: [
    { id: "words", type: "text", frame: { x: 72, y: 72, w: 300, h: 40 }, props: { blocks: [{ type: "p", runs: [{ text: "Kept words" }] }] } },
    { id: "picture", type: "image", frame: { x: 72, y: 140, w: 100, h: 100 }, props: { media: { media_id: media.id, variant: "original" } } }
  ] }] };
  const template = await storage.createDocumentTemplate(ORG, { id: "doctpl_bundle_source", name: "Own design", document_type: "generic", status: "active", definition }, owner);
  const { document } = await service.createDocumentInstance(ORG, "", { document_type: "generic", template_id: template.id, theme_ref: { theme_id: THEME }, title: "Copied out" }, owner);
  // What the document pins is now old here: the copy must bring those versions, not the newest.
  const pinnedTheme = await storage.readDocumentThemeVersion(ORG, THEME, (document.theme_ref as any).version);
  await publishThemeVersion("after the copy was pinned");
  await setBrandColor("#000000");
  const before = await service.resolveDocumentInstance(ORG, await storage.readDocumentInstance(ORG, String(document.id)), { target: "static" });

  const bundle = JSON.parse(JSON.stringify(await bundles.exportDocumentBundle(ORG, String(document.id), owner)));
  assert.deepEqual(bundle.theme.definition, JSON.parse(JSON.stringify(pinnedTheme!.definition)));
  assert.ok(!JSON.stringify(bundle).includes(ORG) && !JSON.stringify(bundle).includes(String(media.id)), "nothing in it points back at the source");

  const OTHER = "org_document_bundle_target";
  await platform.createOrganization({ id: OTHER, name: "Other company" });
  await platform.mutateGlobal(OTHER, () => ({ data: { branding: { colors: { primary: "#00ffff", accent: "#00ffff" } } } }));
  const other = { ...owner, orgId: OTHER };
  const copy = await bundles.importDocumentBundle(OTHER, bundle, other);
  assert.equal(copy.organization_id, OTHER);
  assert.equal(copy.status, "draft");
  const drawn = await service.resolveDocumentInstance(OTHER, copy, { target: "static" });
  assert.deepEqual(drawn.theme, before.theme);
  assert.deepEqual(drawn.theme_vars, before.theme_vars);
  assert.equal((drawn.scope as any).org.branding.colors.primary, "#7711aa");
  const picture = (resolved: any) => resolved.resolved_definition.pages[0].children.find((node: any) => node.id === "picture").props.media.url;
  assert.match(picture(before), /^data:image\/png/);
  assert.equal(picture(drawn), picture(before));

  // Again: the same local theme and template, not a pile of copies. A changed bundle is refused.
  const again = await bundles.importDocumentBundle(OTHER, bundle, other);
  assert.deepEqual([again.theme_ref, again.template_ref, again.branding_ref], [copy.theme_ref, copy.template_ref, copy.branding_ref]);
  await assert.rejects(bundles.importDocumentBundle(OTHER, { ...bundle, document: { ...bundle.document, title: "Changed" } }, other), { code: "document_bundle_checksum" });
  // A picture that cannot be read stops the copy instead of leaving a hole in it.
  await service.patchDocumentInstance(ORG, String(document.id), { params: { photo: { media_id: "media_gone" } } }, owner);
  await assert.rejects(bundles.exportDocumentBundle(ORG, String(document.id), owner), { code: "document_bundle_media" });
  assert.ok(pins.DOCUMENT_BRANDING_VERSION_COLLECTION);
});
