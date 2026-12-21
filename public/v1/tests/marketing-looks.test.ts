// A marketing design's looks and options (docs/architecture/marketing-suite.md, "What a design declares"): one
// declaration that the setup window, the editor, printing and the assistant all read, kept as data in the design.
// With CHROME_PATH every look is drawn, printed and checked too.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { PDFDocument } from "pdf-lib";

const root = await mkdtemp(path.join(os.tmpdir(), "marketing-looks-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: root, PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development" });
after(async () => {
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});
const signup = await import("../signup-sandbox/service.js");
await signup.ensureSeedData();
const { authContext } = await signup.createTestInstance("swf_instant_full_org");
await (await import("../platform/capabilities.js")).saveCapabilityValues(authContext.orgId, { "platform.documents": true, "documents.templates_studio": true, "documents.marketing_suite": true });
await (await import("../platform/app-experience/activation.js")).startOfferedApp(authContext, "project.docs");
const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session), orgId = ctx.orgId;
const declaration = await import("../documents/marketing/declaration.js"), pieces = await import("../documents/marketing/pieces.js");
const { FMDocModel } = await import("../documents/schemas.js");
const storage = await import("../documents/storage.js"), { readTemplateForEditing } = await import("../documents/template-drafts.js");
const { data: publicData } = { data: await import("../documents/marketing/public-data.js") };
const chrome = !process.env.CHROME_PATH && "CHROME_PATH is not set";

const node = (type: string, id: string, frame: Record<string, unknown>, props: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ ...(FMDocModel.createNode(type) as any), id, frame: { rotation: 0, z: 0, ...frame }, props: { ...(FMDocModel.createNode(type) as any).props, ...props }, ...extra });
const words = (id: string, said: string, frame: Record<string, unknown>, color = "#ffffff", extra: Record<string, unknown> = {}) => node("text", id, frame, { blocks: [{ id: `${id}_b`, type: "paragraph", align: "left", runs: [{ text: said }] }], auto_fit: false, line_height: 1.2 }, { style: { font: { family: "var(--fm-display-font)", size_pt: 16, weight: 800, color } }, ...extra });
const panel = (id: string, color: string, frame: Record<string, unknown>) => node("shape", id, frame, { shape: "rect" }, { style: { fill: { type: "solid", color } } });

/**
 * A kind of piece no design has: a 5 x 5 in magnet, made entirely from data. It asks for an offer (a choice) and a line
 * of words, and has a light look and a dark one that changes only what differs.
 */
function magnet(): any {
  const blank = FMDocModel.createDocument({ title: "Fridge magnet" }) as any;
  return {
    ...blank, schema_version: 1,
    settings: { ...blank.settings, paper: { size: { w_pt: 360, h_pt: 360 } }, print: { bleed_pt: 9, safe_pt: 9, min_dpi: 200 } },
    params: {
      offer: { type: "string", ask: true, label: "What it offers", default: "inspection", choices: [{ value: "inspection", label: "Free inspection" }, { value: "gutters", label: "Gutter cleaning" }] },
      tagline: { type: "string", ask: true, label: "Line under the name", default: "Here when you need us.", max: 40 }
    },
    components: { badge: { root: panel("badge_back", "var(--fm-primary)", { x: 250, y: 24, w: 86, h: 40 }) } },
    metadata: { document_type: "marketing", marketing: { made_from: "company", product: "Fridge magnet", size: "5 x 5 in", variants: [
      { id: "light", name: "Light", about: "", changes: [] },
      { id: "dark", name: "Dark", about: "White words on the brand's dark color.", changes: [
        { page: "magnet", set: { style: { fill: { type: "solid", color: "#0b1220" } } } },
        { node: "name", set: { style: { font: { color: "#ffffff" } } } },
        { node: "tagline", set: { style: { font: { color: "#e6ebf1" } } } },
        { node: "offer_inspection", set: { style: { font: { color: "#ffffff" } } } },
        { node: "offer_gutters", set: { style: { font: { color: "#ffffff" } } } },
        { add: { type: "component_ref", props: { component: "badge" } }, inside: "magnet" }
      ] }
    ] } },
    pages: [{ ...blank.pages[0], id: "magnet", name: "Magnet", style: { fill: { type: "solid", color: "#ffffff" } }, children: [
      words("name", "{{org.name}}", { x: 24, y: 80, w: 312, h: 40 }, "#1b2430"),
      words("tagline", "{{params.tagline}}", { x: 24, y: 126, w: 312, h: 28 }, "#56616f", { style: { font: { family: "var(--fm-body-font)", size_pt: 12, weight: 500, color: "#56616f" } } }),
      words("offer_inspection", "Ask for a free roof inspection", { x: 24, y: 220, w: 312, h: 60 }, "#1b2430", { bind: { if: "params.offer == 'inspection'" } }),
      words("offer_gutters", "Ask us to clean your gutters", { x: 24, y: 220, w: 312, h: 60 }, "#1b2430", { bind: { if: "params.offer == 'gutters'" } })
    ] }]
  };
}
async function design(name: string, definition: any) {
  const row: any = await storage.createDocumentTemplate(orgId, { name, document_type: "marketing", definition }, ctx);
  return String(row.id);
}
const printedText = (resolved: any) => publicData.printedText(resolved.resolved.resolved_definition);
const assistant = async () => (await import("../documents/marketing/assistant.js")).marketingTools;
const call = async (name: string, args: Record<string, unknown>): Promise<any> => (await assistant()).find((tool) => tool.name === name)!.execute({ ctx, orgId, agentId: "assistant", renders: [], changeLog: [], settings: {}, scratch: { userMessage: "" } } as any, args as any, "");
const counts = async () => ({
  templates: (await storage.listDocumentTemplates(orgId)).length,
  items: (await storage.listDocumentFolderItems(orgId, "docfld_marketing").catch(() => [])).length,
  themes: (await storage.listDocumentThemes(orgId)).length
});

test("the declaration: options and looks from the design's own data, and looks as changes from the design", () => {
  const definition = magnet(), declared = declaration.declarationOf(definition);
  assert.equal(declared.product, "Fridge magnet");
  assert.deepEqual(declared.variants.map((look) => look.id), ["light", "dark"]);
  assert.deepEqual(declared.options.map((option) => [option.key, option.kind]), [["offer", "choice"], ["tagline", "words"]]);
  assert.deepEqual(declaration.declarationProblems(definition), []);

  const dark: any = declaration.applyVariant(definition, "dark");
  assert.equal(dark.pages[0].style.fill.color, "#0b1220");
  assert.equal(dark.pages[0].children.find((entry: any) => entry.id === "name").style.font.color, "#ffffff");
  assert.equal(dark.pages[0].children.find((entry: any) => entry.id === "name").style.font.size_pt, 16, "what a change does not name is kept");
  assert.equal(dark.pages[0].children.at(-1).type, "component_ref", "a shared part is reused, not copied");
  assert.equal(dark.metadata.marketing.variant, "dark");
  assert.equal(dark.metadata.marketing.variants, undefined, "a piece keeps its look, not the list of them");
  assert.deepEqual(declaration.applyVariant(definition).pages, definition.pages, "the first look is the design itself");

  // Another look made the design's own: every look draws as before, and the design is that look.
  const rebased: any = declaration.rebaseOnVariant(definition, "dark");
  assert.deepEqual(rebased.metadata.marketing.variants.map((look: any) => [look.id, look.changes.length > 0]), [["dark", false], ["light", true]]);
  for (const look of ["light", "dark"]) assert.deepEqual((declaration.applyVariant(rebased, look) as any).pages, (declaration.applyVariant(definition, look) as any).pages, look);
  assert.equal(rebased.pages[0].style.fill.color, "#0b1220");

  // Another layout: parts drawn in another order and a new part under all of them come back exactly from the changes.
  const base: any = declaration.applyVariant(definition, "light", { keepDeclaration: true }), layout: any = structuredClone(base);
  const parts = layout.pages[0].children; parts.push(parts.shift()); parts.unshift({ id: "band", type: "shape", frame: { x: 0, y: 0, w: 10, h: 10 }, style: {}, props: { shape: "rect" } });
  const changes = declaration.lookChanges(base, layout), redrawn = { ...base, metadata: { ...base.metadata, marketing: { ...base.metadata.marketing, variants: [{ id: "a", name: "A", changes: [] }, { id: "b", name: "B", changes }] } } };
  assert.deepEqual((declaration.applyVariant(redrawn, "b") as any).pages, layout.pages, "a part drawn in another order, and one put first, land where they were drawn");
  assert.ok(changes.filter((change: any) => change.remove).length <= 1, "only the part that moved is taken out and put back");

  const cleared: any = declaration.applyVariant({ ...definition, metadata: { ...definition.metadata, marketing: { ...definition.metadata.marketing, variants: [definition.metadata.marketing.variants[0], { id: "plain", name: "Plain", about: "", changes: [{ node: "offer_gutters", set: { bind: null } }] }] } } }, "plain");
  assert.equal(cleared.pages[0].children.find((entry: any) => entry.id === "offer_gutters").bind, undefined, "null clears");

  const broken = magnet();
  broken.metadata.marketing.variants[0].changes = [{ node: "name", set: { style: { font: { color: "red" } } } }];
  broken.metadata.marketing.variants.push({ id: "light", name: "Again", changes: [{ node: "name", remove: true }] });
  broken.params.offer.choices = [broken.params.offer.choices[0]];
  const problems = declaration.declarationProblems(broken).join(" ");
  for (const said of [/first look/i, /Two looks are called light/, /offer has one choice/]) assert.match(problems, said);
  const missing = magnet(); missing.metadata.marketing.variants[1].changes.push({ node: "nope", set: {} });
  assert.match(declaration.declarationProblems(missing).join(" "), /nope/, "a change to a part that is not there is said");

  assert.equal(declaration.variantId(definition, "dark"), "dark");
  assert.throws(() => declaration.variantId(definition, "neon"), /neon|look/i);
  assert.deepEqual(declaration.cleanValues(definition, { offer: "gutters", tagline: "Hi" }), { offer: "gutters", tagline: "Hi" });
  assert.throws(() => declaration.cleanValues(definition, { offer: "siding" }), /offer|choice/i);
  assert.throws(() => declaration.cleanValues(definition, { tagline: "x".repeat(41) }), /up to 40 characters/);
  assert.equal(declaration.declarationOf({ ...definition, metadata: { marketing: { made_from: "company" } } }).variants.length, 1, "a design that declares no looks has one");
});

test("a new kind made only from data: the setup window's preview and pictures, and nothing saved while choosing", async () => {
  const id = await design("Fridge magnet", magnet()), before = await counts();
  const listed = (await pieces.listDesigns(orgId)).find((entry) => entry.design.id === id)!.design;
  assert.deepEqual([listed.product, listed.variants.length, listed.options.length], ["Fridge magnet", 2, 2]);
  assert.match(listed.size, /^5 . 5 in$/);

  const light = await pieces.previewDesign(ctx, id, {}), gutters = await pieces.previewDesign(ctx, id, { variant: "dark", values: { offer: "gutters", tagline: "Since 1998" } });
  assert.match(printedText(light), /free roof inspection/); assert.doesNotMatch(printedText(light), /gutters/);
  assert.match(printedText(gutters), /clean your gutters/); assert.match(printedText(gutters), /Since 1998/);
  assert.equal((gutters.definition as any).pages[0].style.fill.color, "#0b1220");
  assert.notDeepEqual(light.definition, gutters.definition, "a look changes the preview");

  const tiled: any = await pieces.previewDesign(ctx, id, { variant: "dark" }, { tiles: true });
  assert.deepEqual(tiled.tiles.map((tile: any) => `${tile.option}:${tile.value}`), ["variant:light", "variant:dark", "offer:inspection", "offer:gutters"]);
  assert.equal(tiled.tiles[3].drawn.document.pages.length, 1);
  assert.match(JSON.stringify(tiled.tiles[3].drawn.document), /clean your gutters/, "each choice is drawn as it would be");
  assert.deepEqual(await counts(), before, "choosing saves nothing");

  const one = magnet(); delete one.metadata.marketing.variants;
  const single = (await pieces.listDesigns(orgId)).find((entry) => entry.design.id === id) && (await pieces.previewDesign(ctx, await design("One look", one), {}, { tiles: true }) as any);
  assert.ok(single.tiles.every((tile: any) => tile.option !== "variant"), "one look: no style to choose");
  assert.equal(single.design.variants.length, 1);
});

test("a piece keeps its look, its options and the version it was made from", async () => {
  const id = await design("Fridge magnet 2", magnet());
  const item: any = await pieces.createPiece(ctx, id, { variant: "dark", values: { offer: "gutters" } });
  const made: any = await pieces.readPiece(orgId, item.id);
  assert.equal(made.piece.variant, "dark");
  assert.deepEqual(made.piece.values, { offer: "gutters" });
  assert.equal(made.definition.metadata.marketing.variants, undefined);
  assert.equal(made.definition.pages[0].style.fill.color, "#0b1220");

  // A new version of the design with a third look: the piece still offers what it was made from.
  const next = magnet(); next.metadata.marketing.variants.push({ id: "bold", name: "Bold", about: "", changes: [{ node: "name", set: { style: { font: { size_pt: 30 } } } }] });
  await storage.publishDocumentTemplate(orgId, id, { definition: next }, ctx);
  const detail: any = await pieces.pieceDetail(ctx, item.id);
  assert.deepEqual(detail.declaration.variants.map((look: any) => look.id), ["light", "dark"]);
  assert.equal(detail.edited, false);
  await assert.rejects(pieces.changePiece(ctx, item.id, { variant: "bold" }), /look|bold/i);

  const back: any = await pieces.changePiece(ctx, item.id, { variant: "light" });
  assert.equal(((await pieces.readPiece(orgId, back.id)).definition as any).pages[0].style.fill.color, "#ffffff");
  // Changed by hand in the editor: a new look would replace that, so it asks first.
  const edited: any = (await pieces.readPiece(orgId, item.id)).definition; edited.pages[0].children[0].frame.x = 40;
  await storage.patchDocumentFolderItem(orgId, item.id, { definition: edited }, ctx);
  assert.equal(((await pieces.pieceDetail(ctx, item.id)) as any).edited, true);
  await assert.rejects(pieces.changePiece(ctx, item.id, { variant: "dark" }), (error: any) => error?.code === "marketing_piece_edited" || /changed in the editor/.test(String(error?.message)));
  await pieces.changePiece(ctx, item.id, { values: { tagline: "Hi" } });
  assert.equal(((await pieces.readPiece(orgId, item.id)).definition as any).pages[0].children[0].frame.x, 40, "words are not a new look");
  await pieces.changePiece(ctx, item.id, { variant: "dark", replace_edits: true });
  assert.equal(((await pieces.readPiece(orgId, item.id)).definition as any).pages[0].children[0].frame.x, 24);
});

test("the assistant lists, adds, changes and removes looks and options, as the design's draft, with nothing left behind", { skip: chrome }, async () => {
  const id = await design("Fridge magnet 3", magnet()), before = await counts();
  const read = await call("marketing_design", { design: id });
  assert.deepEqual(read.looks.map((look: any) => look.id), ["light", "dark"]);
  assert.deepEqual(read.asks.map((ask: any) => ask.key), ["offer", "tagline"]);

  const tinted = { id: "tinted", name: "Tinted", changes: [{ page: "magnet", set: { style: { fill: { type: "solid", color: "#eef4ff" } } } }] };
  const previewed = await call("marketing_design_change", { design: id, preview: true, changes: [{ do: "add_look", ...tinted }] });
  assert.equal(previewed.saved, false); assert.equal(previewed.preview, true);
  assert.equal(previewed.model_images.length, 3, "it sees every look it would save");
  assert.equal((await readTemplateForEditing(orgId, id)).has_draft, false, "a preview writes nothing");

  for (let round = 0; round < 3; round += 1) {
    const saved = await call("marketing_design_change", { design: id, changes: [
      { do: round ? "change_look" : "add_look", ...tinted, name: `Tinted ${round}` },
      { do: round ? "change_option" : "add_option", key: "season", label: "Season", choices: [{ value: "fall", label: "Fall" }, { value: "spring", label: "Spring" }], default: "fall" }
    ] });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 400));
  }
  const draft: any = (await readTemplateForEditing(orgId, id)).definition;
  assert.deepEqual(draft.metadata.marketing.variants.map((look: any) => look.name), ["Light", "Dark", "Tinted 2"]);
  assert.equal(draft.params.season.choices.length, 2);
  assert.deepEqual(await counts(), before, "edits make no templates, pieces or themes");

  assert.match(JSON.stringify(await call("marketing_design_change", { design: id, changes: [{ do: "remove_look", id: "light" }] })), /first look/);
  assert.match(JSON.stringify(await call("marketing_design_change", { design: id, changes: [{ do: "remove_option", key: "tagline" }] })), /still used by tagline/);
  const removed = await call("marketing_design_change", { design: id, changes: [{ do: "remove_look", id: "tinted" }, { do: "remove_look", id: "dark" }, { do: "remove_option", key: "season" }] });
  assert.equal(removed.ok, true);
  const plain: any = (await readTemplateForEditing(orgId, id)).definition;
  assert.equal(plain.metadata.marketing.variants, undefined, "one look keeps no list");
  assert.equal(plain.params.season, undefined);
});

test("a look that would print badly is refused, in words, and so is publishing it", { skip: chrome }, async () => {
  const id = await design("Fridge magnet 4", magnet());
  const refused = await call("marketing_design_change", { design: id, changes: [{ do: "add_look", id: "washed", name: "Washed out", changes: [
    { node: "name", set: { style: { font: { color: "#f4f4f4" } } } },
    { node: "tagline", set: { frame: { x: 300 } } }
  ] }] });
  assert.equal(refused.saved, false);
  const said = JSON.stringify(refused.problems);
  assert.match(said, /hard to read/); assert.match(said, /does not fit|edge/);
  assert.ok(refused.model_images.length >= 2, "and it sees what it made");
  assert.equal((await readTemplateForEditing(orgId, id)).has_draft, false);

  const { requireGoodLooks } = await import("../documents/marketing/quality.js"), bad = magnet();
  bad.metadata.marketing.variants[1].changes.push({ node: "tagline", set: { style: { font: { color: "#0b1220" } } } });
  await assert.rejects(requireGoodLooks(orgId, bad), /print badly/);
  // Words someone will type are checked as long as they may be, so an empty default hides nothing.
  const empty = magnet(); empty.params.tagline.default = "";
  empty.metadata.marketing.variants[1].changes = empty.metadata.marketing.variants[1].changes.filter((change: any) => change.node !== "tagline");
  await assert.rejects(requireGoodLooks(orgId, empty), /Dark:.*hard to read/);
  await requireGoodLooks(orgId, magnet());
});

test("every look prints, at its own size", { skip: chrome }, async () => {
  const id = await design("Fridge magnet 5", magnet());
  for (const variant of ["light", "dark"]) {
    const item: any = await pieces.createPiece(ctx, id, { variant, values: { offer: "gutters" } });
    const file = await pieces.printPiece(orgId, item.id, "bleed"), pdf = await PDFDocument.load(file.bytes);
    assert.equal(pdf.getPageCount(), 1);
    assert.deepEqual([pdf.getPage(0).getWidth(), pdf.getPage(0).getHeight()].map(Math.round), [378, 378], variant);
  }
});
