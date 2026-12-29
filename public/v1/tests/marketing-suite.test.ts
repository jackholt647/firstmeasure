// Marketing pieces (docs/architecture/marketing-suite.md): only public data, photo permission, and the print files.
// With CHROME_PATH the PDFs are drawn and measured too.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";

const root = await mkdtemp(path.join(os.tmpdir(), "marketing-suite-"));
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
const platform = await import("../platform/storage.js"), pieces = await import("../documents/marketing/pieces.js"), data = await import("../documents/marketing/public-data.js");
const { createDocumentTemplate, readDocumentFolderItem, patchDocumentFolderItem } = await import("../documents/storage.js");
const { resolveMarketing } = await import("../documents/marketing/resolve.js");

const textNode = (id: string, words: string, y: number) => ({ id, type: "text", frame: { x: 18, y, w: 200, h: "auto" }, props: { blocks: [{ type: "paragraph", runs: [{ text: words }] }] } });
const design = (made_from: string, extra: Record<string, unknown>[] = [], params: Record<string, unknown> = {}) => ({
  schema_version: 1, theme_ref: { theme_id: "thm_clean" }, metadata: { document_type: "marketing", marketing: { made_from, product: "Postcard" } }, params,
  settings: { paper: { size: { w_pt: 432, h_pt: 288 } }, print: { bleed_pt: 9, safe_pt: 9, min_dpi: 200 } },
  pages: ["front", "back"].map((id) => ({ id, name: id, children: [{ id: `${id}_paper`, type: "shape", frame: { x: -9, y: -9, w: 450, h: 306 }, props: { shape: "rect" }, style: { fill: "var(--fm-primary)" } }, ...(id === "front" ? extra : [textNode("back_words", "Call us", 40)])] }))
});
const PHOTOS = { before: { type: "media", label: "Before", photo_role: "before", default: { url: `asset:${"a".repeat(64)}` } }, after: { type: "media", label: "After", photo_role: "after", default: { url: `asset:${"b".repeat(64)}` } } };
const photoNode = (key: string, y: number) => ({ id: `photo_${key}`, type: "image", frame: { x: 18, y, w: 120, h: 80 }, props: { media: null, fit: "cover" }, bind: { props: { "props.media": `{{params.${key}}}` } } });
async function template(name: string, definition: any) { const row = await createDocumentTemplate(orgId, { name, document_type: "marketing", definition }, ctx); return String((row as any).id); }
async function photo(id: string, projectId: string) {
  const bytes = await sharp({ create: { width: 1200, height: 800, channels: 3, background: "#4a7" } }).withExif({ IFD3: { GPSLatitudeRef: "N", GPSLatitude: "39/1 6/1 0/1" } }).jpeg().toBuffer();
  await platform.storeMediaUpload(orgId, { id, ownerType: "project", ownerId: projectId, fileName: `${id}.jpg`, contentType: "image/jpeg", bytes } as any);
}
const PROJECT = { name: "Whitfield roof", address: "1184 Lincoln Ave, Springfield, OH 45503", customer_name: "Marjorie Whitfield", customer_phone: "(937) 555-0177", customer_email: "marjorie@example.com", customer: { name: "Marjorie Whitfield", phone: "(937) 555-0177" }, notes: "Dog bites", price: 18450 };
await Promise.all(["p_before", "p_after", "p_one"].map((id) => photo(id, "job_many")));
await platform.upsertDocument(orgId, "projects", { id: "job_many", data: { ...PROJECT, photos: [{ media_id: "p_before", label: "Before", taken_at: "2026-10-01" }, { media_id: "p_after", label: "After, finished", taken_at: "2026-10-09" }, { media_id: "satellite_1", label: "Satellite" }] } } as any);
await platform.upsertDocument(orgId, "projects", { id: "job_one", data: { ...PROJECT, name: "One photo", address: "22 Pine Court, Dayton, OH 45402", photos: [{ media_id: "p_one", label: "After", taken_at: "2026-10-09" }] } } as any);
await platform.upsertDocument(orgId, "projects", { id: "job_none", data: { ...PROJECT, name: "None", address: "7 Elm Road" } } as any);

test("the area is a city or neighborhood, and never a street or a number", () => {
  assert.equal(data.publicArea({ address: "1184 Lincoln Ave, Springfield, OH 45503" }), "Springfield");
  assert.equal(data.publicArea({ address: "1184 Lincoln Ave, Apt 4, Springfield, OH 45503, USA" }), "Springfield");
  assert.equal(data.publicArea({ neighborhood: "Oak Hill", address: "1 A St, B, OH 45503" }), "Oak Hill");
  for (const address of ["1184 Lincoln Ave", "Lincoln Ave, OH 45503", "", "45503"]) assert.equal(data.publicArea({ address }), "", address);
});

test("a design that asks for the customer gets nothing, because nothing of theirs is read", async () => {
  const definition = design("project", [textNode("leak", "{{customer.name}} {{project.address}} {{project.customer_name}} {{params.customer_name}} {{params.price}} in {{params.area}}", 40)]);
  const subject = (await pieces.subjectsOf(orgId, { made_from: "project", project_id: "job_many", user_ids: [], photos: {} }))[0]!;
  const resolved = await resolveMarketing(orgId, definition as any, { subject }), printed = data.printedText(resolved.resolved_definition as any), everything = JSON.stringify(resolved);
  assert.match(printed, /in Springfield/);
  assert.doesNotMatch(everything, /Whitfield|Lincoln|18450|Dog bites|555-0177|marjorie/i);
});

test("the values offered while a design is edited are the company's and the design's own", async () => {
  const { describeScope, listVariables } = await import("../documents/variables/catalog.js");
  const groups = listVariables(await describeScope(ctx, { documentType: "marketing", context: { params: { area: { type: "string", label: "Neighborhood or city" } }, computed: {}, rows: [] } as any }));
  assert.deepEqual(groups.map((group) => group.id), ["document", "company"]);
  const exprs = groups.flatMap((group) => group.items.map((item) => item.expr)).join(" ");
  assert.match(exprs, /params\.area/); assert.match(exprs, /org\.phone/);
  assert.doesNotMatch(exprs, /customer|project|doc\./);
});

test("a design put on other paper keeps its layout, its bleed and what is square", async () => {
  const { refit } = await import("../documents/marketing/refit.js"), box = (x: number, y: number, w: number, h: number, props = {}) => ({ type: "shape", frame: { x, y, w, h }, props });
  const doc: any = { pages: [{ children: [box(-9, -9, 306, 666), box(20, 324, 248, 58, { blocks: [{ runs: [{ text: "Hi", size_pt: 20 }] }] }), box(100, 500, 60, 60)] }] };
  refit(doc, { w_pt: 288, h_pt: 648 }, { w_pt: 576, h_pt: 648 });
  const [back, words, code] = doc.pages[0].children;
  assert.deepEqual(back.frame, { x: -9, y: -9, w: 594, h: 666 });
  assert.deepEqual(words.frame, { x: 40, y: 324, w: 496, h: 58 });
  assert.equal(words.props.blocks[0].runs[0].size_pt, 20);
  assert.deepEqual(code.frame, { x: 230, y: 500, w: 60, h: 60 });
});

test("photos: the best are chosen, a satellite image never, and one photo is not a before and an after", async () => {
  const id = await template("Before and after", design("project", [photoNode("before", 20), photoNode("after", 110)], PHOTOS));
  const many = await pieces.previewDesign(ctx, id, { project_id: "job_many" });
  assert.deepEqual(many.piece.photos, { before: { media_id: "p_before" }, after: { media_id: "p_after" } });
  assert.deepEqual(many.available.map((entry) => entry.media_id), ["p_before", "p_after"]);
  assert.deepEqual((await pieces.previewDesign(ctx, id, { project_id: "job_one" })).piece.photos, {}, "ours for both, not another home's before");
  assert.deepEqual((await pieces.previewDesign(ctx, id, { project_id: "job_none" })).piece.photos, {});
  await assert.rejects(pieces.previewDesign(ctx, id, { project_id: "job_many", photos: { after: { media_id: "satellite_1" } } }), /cannot be used/);
});

test("a photo of a home is not saved or printed until someone says it may be, and who said so is kept", async () => {
  const id = await template("Nearby", design("project", [photoNode("before", 20), photoNode("after", 110)], PHOTOS));
  const needs = (error: any) => error.code === "photo_permission_needed" || /homeowner agreed/.test(error.message);
  await assert.rejects(pieces.createPiece(ctx, id, { project_id: "job_many" }), needs);
  const item = await pieces.createPiece(ctx, id, { project_id: "job_many" }, { confirmed: true }), itemId = String(item.id), piece = pieces.pieceOf(await readDocumentFolderItem(orgId, itemId))!;
  assert.deepEqual([...piece.consent[0]!.media_ids].sort(), ["p_after", "p_before"]);
  assert.equal(piece.consent[0]!.user_id, ctx.userId);
  assert.ok(piece.consent[0]!.confirmed_at);

  // The ordinary folder route cannot write the confirmation, and a photo put in by hand needs its own.
  const added: any = structuredClone((item as any).definition);
  added.pages[1].children.push({ id: "extra", type: "image", frame: { x: 20, y: 80, w: 80, h: 60 }, props: { media: { media_id: "p_one" } } });
  await patchDocumentFolderItem(orgId, itemId, { definition: added, piece: { ...piece, consent: [{ media_ids: ["p_one"] }] } } as any, ctx);
  assert.equal(pieces.pieceOf(await readDocumentFolderItem(orgId, itemId))!.consent.length, 1);
  assert.deepEqual((await pieces.checkPiece(orgId, itemId)).permission_needed, ["p_one"]);
  await assert.rejects(pieces.printPiece(orgId, itemId, "trim"), needs);
  added.pages[1].children.at(-1).props.media = { url: "https://example.com/house.jpg" };
  await patchDocumentFolderItem(orgId, itemId, { definition: added }, ctx);
  assert.equal((await pieces.checkPiece(orgId, itemId)).permission_needed.length, 1, "a picture put in by its address is asked about too");

  // With our own photos nothing needs confirming.
  assert.ok((await pieces.createPiece(ctx, id, { project_id: "job_none" })).id);
});

test("the customer's name, street or phone typed onto a piece stops the file", async () => {
  const id = await template("Typed", design("project", [textNode("words", "Hello", 40)])), item = await pieces.createPiece(ctx, id, { project_id: "job_none" }), itemId = String(item.id);
  for (const [words, stopped] of [["Thanks, Marjorie Whitfield!", true], ["Seen at 7 Elm Road", true], ["Call 937.555.0177", true], ["A new roof nearby", false]] as const) {
    const definition: any = structuredClone((item as any).definition); definition.pages[0].children[1].props.blocks[0].runs[0].text = words;
    await patchDocumentFolderItem(orgId, itemId, { definition }, ctx);
    assert.equal((await pieces.checkPiece(orgId, itemId)).private_words.length > 0, stopped, words);
    if (stopped) await assert.rejects(pieces.printPiece(orgId, itemId, "bleed"), /customer's/);
  }
});

test("a card for several people: what someone has not filled in leaves no words behind", async () => {
  await platform.upsertDocument(orgId, "users", { id: "u_full", data: { name: "Jordan Lee", job_title: "Estimator", phone: "5135550101", email: "jordan@example.com", organization_id: orgId } } as any);
  await platform.upsertDocument(orgId, "users", { id: "u_bare", data: { name: "Jo Li", organization_id: orgId } } as any);
  const id = await template("Card", design("user", [textNode("name", "{{params.person_name}}", 40), textNode("title", "{{params.person_title}}", 60), textNode("phone", "{{params.person_phone | phone}}", 80)]));
  await assert.rejects(pieces.createPiece(ctx, id, {}), /whose card/i);
  const item = await pieces.createPiece(ctx, id, { user_ids: ["u_full", "u_bare"] }), subjects = await pieces.subjectsOf(orgId, pieces.pieceOf(item)!);
  assert.equal(subjects.length, 2);
  const bare = data.printedText((await resolveMarketing(orgId, (item as any).definition, { subject: subjects[1]! })).resolved_definition as any);
  assert.match(bare, /Jo Li/);
  assert.doesNotMatch(bare, /undefined|null|\{\{|Estimator|Jordan/);
  assert.equal((await pieces.checkPiece(orgId, String(item.id))).pages, 4);
  assert.ok(!(await pieces.checkPiece(orgId, String(item.id))).warnings.some((warning) => warning.kind === "no_contact") || (await pieces.subjectsOf(orgId, pieces.pieceOf(item)!)).some((subject) => !(subject.person as any)?.phone && !(subject.person as any)?.email), "a card warns only when someone on it cannot be reached");
});

test("the assistant cannot give the homeowner's permission itself", async () => {
  const { photoWordProblem, marketingTools } = await import("../documents/marketing/assistant.js");
  const asked = "The homeowner said we may use these photos, and no house number, license plate or face can be seen. Is that right?";
  for (const [message, question, quote, allowed] of [
    ["Yes", asked, "Yes", true], ["yep, no house numbers or faces", asked, "yep", true], ["The homeowner agreed, go ahead", "", "The homeowner agreed", true], ["we have their permission", "", "we have their permission", true],
    ["Make a door hanger for the Lincoln Ave job", "", "Make a door hanger", false], ["Yes", "Which job, the Lincoln one?", "Yes", false], ["not yet", asked, "not yet", false], ["no", asked, "yes", false],
    ["Did the homeowner give permission?", "", "the homeowner give permission", false], ["I haven't asked the customer", asked, "asked the customer", false], ["ok", asked, "The homeowner agreed", false]
  ] as const) assert.equal(photoWordProblem(message, question, quote) === null, allowed, `${message} / ${question.slice(0, 20)}`);

  const id = await template("By assistant", design("project", [photoNode("before", 20), photoNode("after", 110)], PHOTOS));
  const call = async (name: string, args: Record<string, unknown>, message: string): Promise<any> => await marketingTools.find((tool) => tool.name === name)!.execute({ ctx, orgId, agentId: "assistant", renders: [], changeLog: [], settings: {}, scratch: { userMessage: message } } as any, args as any, "");
  const made = await call("marketing_make", { design: id, project_id: "job_many", photo_permission: "Make a door hanger" }, "Make a door hanger for Lincoln Ave");
  assert.match(JSON.stringify(made), /has not said/);
  const asks = await call("marketing_make", { design: id, project_id: "job_many" }, "Make a door hanger for Lincoln Ave");
  assert.equal(asks.needs_permission, true);
  assert.equal(asks.saved, false);
  assert.equal(asks.model_images.length, 2, "it sees the photos it asks about");
  const printed = process.env.CHROME_PATH ? await call("marketing_print", { piece: (await pieces.createPiece(ctx, id, { project_id: "job_none" } as any)).id, format: "trim" }, "") : null;
  if (printed) assert.match(printed.pdf_link, /^\/v1\/documents\/organizations\/[^/]+\/marketing\/pieces\/[^/]+\/pdf\?format=trim$/, "the address the route is at (src/app.ts)");
  if (process.env.CHROME_PATH) {
    const whole = await pieces.createPiece(ctx, id, { project_id: "job_many" } as any, { confirmed: true } as any);
    const swapped = await call("marketing_change", { piece: whole.id, photos: { before: "ours" } }, "");
    assert.deepEqual(swapped.photos, { before: "ours", after: "p_after" }, "one place, and the other stays");
    assert.ok(swapped.warnings.some((line: string) => /two different homes/.test(line)));
    const stock = await call("marketing_change", { piece: whole.id, library_photos: true }, "");
    assert.ok(stock.warnings.some((line: string) => /stock photo as a roof you finished/.test(line)), "ours are never passed off as the company's work");
  }
  const jobs = await call("marketing_jobs", { search: "the Lincoln Avenue job" }, "");
  assert.equal(jobs.jobs[0].project_id, "job_many");
  assert.equal(jobs.jobs[0].city_shown, "Springfield");
});

test("the assistant starts a new kind of piece and changes it in one call, with each person's own name on it", { skip: !process.env.CHROME_PATH && "CHROME_PATH is not set" }, async () => {
  const { marketingTools } = await import("../documents/marketing/assistant.js"), { readTemplateForEditing } = await import("../documents/template-drafts.js");
  const call = async (name: string, args: Record<string, unknown>): Promise<any> => await marketingTools.find((tool) => tool.name === name)!.execute({ ctx, orgId, agentId: "assistant", renders: [], changeLog: [], settings: {}, scratch: { userMessage: "" } } as any, args as any, "");
  const words = { id: "nd_words", type: "text", bind: { if: "not_empty(org.phone)" }, frame: { x: 10, y: 10, w: 100, h: 40 }, props: { blocks: [{ type: "paragraph", align: "center", runs: [{ text: "Heading", weight: 800, size_pt: 14 }] }, { type: "paragraph", align: "center", runs: [{ text: "smaller", size_pt: 8 }] }] } };
  const { FMDocModel } = await import("../documents/schemas.js"), base = design("company", [words]);
  const blank = FMDocModel.createDocument({ title: "Leave behind" }) as any, whole = { ...blank, ...base, pages: base.pages.map((page) => ({ ...blank.pages[0], id: page.id, name: page.name, children: page.children.map((child: any) => ({ ...FMDocModel.createNode(child.type), ...child, ...(child.type === "shape" ? { style: {} } : {}) })) })) };
  const from = await template("Leave behind", whole);
  const made = await call("marketing_new_design", { from, name: "Inspection card", product: "Inspection card", width_in: 4, height_in: 9, made_from: "user" });
  assert.equal(made.ok, true, JSON.stringify(made).slice(0, 300));
  assert.ok(made.parts.length && made.model_images.length && made.person_fields);
  const edited = await call("marketing_edit", { design: made.template_id, text: [{ node_id: "nd_words", text: "{{params.person_name}}\n{{params.person_phone | phone}}" }], layout: [{ op: "set", node_id: "nd_words", prop: "frame.w", value: 200 }] });
  assert.equal(edited.ok, true, JSON.stringify(edited).slice(0, 300));
  assert.equal(edited.model_images.length, 2);
  const node = ((await readTemplateForEditing(orgId, made.template_id)).definition as any).pages[0].children.find((entry: any) => entry.id === "nd_words");
  assert.equal(node.frame.w, 200);
  assert.equal(node.bind.if, "not_empty(params.person_name) || not_empty(params.person_phone)", "it waits for what it now shows");
  assert.deepEqual(node.props.blocks.map((block: any) => block.align), ["center", "center"]);
  assert.ok(node.props.blocks[0].runs[0].size_pt > node.props.blocks[1].runs[0].size_pt, "each line keeps its own look");
  assert.match(JSON.stringify(await call("marketing_edit", { design: made.template_id, text: [{ node_id: "nope", text: "x" }] })), /nope is not text/);
  // A text that shrinks to its box: larger is saved when it shows, and refused in words when it cannot.
  const stored = async () => ((await readTemplateForEditing(orgId, made.template_id)).definition as any).pages[0].children.find((entry: any) => entry.id === "nd_words");
  await call("marketing_edit", { design: made.template_id, text: [{ node_id: "nd_words", text: "Extraordinarily" }], layout: [{ op: "set", node_id: "nd_words", prop: "props.auto_fit", value: true }, { op: "set", node_id: "nd_words", prop: "frame.x", value: 24 }, { op: "set", node_id: "nd_words", prop: "frame.w", value: 60 }, { op: "set", node_id: "nd_words", prop: "frame.h", value: 20 }] });
  const before = JSON.stringify(await stored()), held = await call("marketing_edit", { design: made.template_id, layout: [{ op: "style", node_id: "nd_words", scale: 1.6 }] });
  assert.equal(held.saved, false, JSON.stringify(held.to_fix));
  assert.match(JSON.stringify(held.to_fix), /no bigger than before/);
  assert.equal(JSON.stringify(await stored()), before, "nothing is saved");
  const grown = await call("marketing_edit", { design: made.template_id, layout: [{ op: "style", node_id: "nd_words", scale: 1.6 }, { op: "set", node_id: "nd_words", prop: "frame.w", value: 240 }, { op: "set", node_id: "nd_words", prop: "frame.h", value: 60 }] });
  assert.equal(grown.ok, true, JSON.stringify(grown.to_fix));
});

test("print files: exact sizes, bleed, marks, two sides for each person, and no location left in a photo", { skip: !process.env.CHROME_PATH && "CHROME_PATH is not set" }, async () => {
  const id = await template("Printed", design("project", [photoNode("before", 20), photoNode("after", 110)], PHOTOS));
  const item = await pieces.createPiece(ctx, id, { project_id: "job_many" }, { confirmed: true });
  for (const [format, w, h] of [["trim", 432, 288], ["bleed", 450, 306], ["marks", 490, 346]] as const) {
    const file = await pieces.printPiece(orgId, String(item.id), format), pdf = await PDFDocument.load(file.bytes), page = pdf.getPage(0), trim = page.getTrimBox();
    assert.equal(pdf.getPageCount(), 2);
    assert.deepEqual([page.getWidth(), page.getHeight()].map(Math.round), [w, h], format);
    assert.deepEqual([trim.width, trim.height].map(Math.round), [432, 288]);
    assert.doesNotMatch(file.bytes.toString("latin1"), /GPSLatitude|Exif\0/);
  }
  const card = await pieces.createPiece(ctx, await template("Cards", design("user", [textNode("name", "{{params.person_name}}", 40)])), { user_ids: ["u_full", "u_bare"] });
  assert.equal((await PDFDocument.load((await pieces.printPiece(orgId, String(card.id), "trim")).bytes)).getPageCount(), 4);
});
