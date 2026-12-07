import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { FMDocModel } from "../documents/schemas.js";

// The assistant's document editing tools (GP-329, documents/editing-assistant.ts): it reads a document's model, looks
// at its pages as pictures, and changes values, text, layout, photos, style and template, every change a document save.

type Line = Record<string, any>;
const measurements = { roofSquares: 29.6, wastePercent: 10, eavesLf: 197.25, rakesLf: 208.6, ridgesLf: 93.4, hipsLf: 0, valleyLf: 16.2, sideWallLf: 82.8, headWallLf: 4.5 };

let storageRoot = "";
let fixture: Promise<Record<string, any>> | null = null;
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "doc-editing-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(storageRoot, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development", EMAIL_OUTBOUND_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", OPENAI_API_KEY: "" });
});
after(async () => {
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

function organization() {
  fixture ||= (async () => {
    const signup = await import("../signup-sandbox/service.js");
    await signup.ensureSeedData();
    const { authContext: ctx } = await signup.createTestInstance("swf_instant_full_org");
    const project = await (await import("./helpers/project-contacts.js")).upsertProjectWithContacts(ctx.orgId, { id: "project_editing", data: { title: "Whitfield residence", branch_id: "default", address: "68 Northfield Rd", contacts: [{ name: "Dana Whitfield", email: "dana@example.test", primary: true }], photos: [{ id: "top_down_thumbnail", kind: "external_image", source: "google_static_map" }, { id: "media_front", caption: "Front of the house" }, { id: "media_clip", media_id: "media_clip", kind: "media_reference", source: "project_video_upload" }, { id: "media_back", caption: "Back slope" }] } });
    const publication = await import("../platform/publication/context.js");
    (await import("../platform/publication/bootstrap.js")).initializePublication();
    const pctx = publication.userPublicationContext(ctx, { executionKind: "api" });
    const actions = await import("../platform/publication/actions.js");
    const root = (await actions.invokeAction(pctx, { action: "pricebook.scope.generate", target: { scope: "organization" as const, organizationId: ctx.orgId } }, { templateId: "roof_replacement", measurements })).value as Line;
    const service = await import("../documents/service.js");
    const { document } = await service.createDocumentInstance(ctx.orgId, String(project.id), { document_type: "proposal", template_id: "tpl_instant_roofing_onepage", params: { scope_items: [root], measurements } }, ctx) as Line;
    const tools = (await import("../documents/editing-assistant.js")).documentEditingTools;
    const run = () => ({ ctx, orgId: ctx.orgId, userId: ctx.userId, scratch: {}, subjectId: "", changeLog: [] as string[], renders: [] as Line[], actions: [] as Line[], trace: [] as Line[] }) as any;
    const call = async (name: string, args: Line) => (await tools.find((tool) => tool.name === name)!.execute(run(), { document_id: String(document.id), ...args })) as Line;
    return { ctx, service, store: await import("../documents/storage.js"), id: String(document.id), call };
  })();
  return fixture;
}

/** A node in the outline whose text matches. */
function nodeWithText(pages: Line[], pattern: RegExp): Line | null {
  let found: Line | null = null;
  const visit = (node: Line) => { if (!found && node.type === "text" && pattern.test(String(node.text || ""))) found = node; (node.children || []).forEach(visit); };
  pages.forEach((page) => (page.nodes || []).forEach(visit));
  return found;
}

test("document_read gives the model the pages, the values it shows, its lines and styles", async () => {
  const { call } = await organization();
  const read = await call("document_read", {});
  assert.equal(read.errors, undefined, JSON.stringify(read));
  assert.ok(read.pages.length >= 1 && read.pages[0].nodes.length, "pages with their nodes");
  assert.ok(nodeWithText(read.pages, /Scope of work/)?.editable_text, "template text is editable");
  assert.ok(read.lines.length >= 5 && read.lines.every((line: Line) => /^params\.scope_items\./.test(line.path)), "lines with their paths");
  assert.ok(read.inputs.some((input: Line) => /quantity$/.test(input.path)), "a line's quantity is an input");
  assert.ok(read.text_styles.length, "the text styles in use");
  const full = await call("document_read", { detail: "full" });
  assert.equal(full.definition.kind, "document", "detail full gives the DocModel");
});

test("values, text and layout are document saves; totals follow the lines", async () => {
  const { call, ctx, service, store, id } = await organization();
  const before = await call("document_read", {});
  const line = before.lines.find((entry: Line) => entry.depth > 0 && entry.unit_price > 0);
  const set = await call("document_set_values", { writes: [{ path: `${line.path}.unit_price_cents`, text: "$1,000.00" }] });
  assert.equal(set.ok, true, JSON.stringify(set));
  const after = await call("document_read", {});
  assert.equal(after.lines.find((entry: Line) => entry.path === line.path).unit_price, 1000);
  assert.notEqual(set.total, undefined);

  // Text: find/replace keeps the rest of the node and its values; a value cannot be edited as text.
  const intro = nodeWithText(after.pages, /tear-off/)!;
  const edited = await call("document_edit_text", { edits: [{ node_id: intro.id, find: "tear-off", replace: "tear off" }] });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  const total = nodeWithText(after.pages, /^\$/);
  if (total && !total.editable_text) assert.ok((await call("document_edit_text", { edits: [{ node_id: total.id, text: "$1" }] })).errors, "a total is not text");

  // Layout: a write-up and photos on page one, the estimate from "Scope of work" on page two.
  const scope = nodeWithText(after.pages, /Scope of work/)!;
  const layout = await call("document_layout", { changes: [
    { op: "insert_text", before: scope.id, text: "About your project\n\nWe looked at the roof on site.", like: intro.id },
    { op: "insert_photos", before: scope.id, media_ids: ["media_front", "media_back"], columns: 2 },
    { op: "page_break", before: scope.id },
    { op: "style", node_id: scope.id, color: "var(--fm-primary)" }
  ] });
  assert.equal(layout.ok, true, JSON.stringify(layout));
  assert.equal(layout.new_ids.length, 3, "text, one row of photos and the break are new nodes");
  const document = await store.readDocumentInstance(ctx.orgId, id);
  assert.ok(document.overrides.some((op: Line) => op.op === "node.insert" && op.node.type === "page_break"), "the break is an override");
  const resolved = await service.resolveDocumentInstance(ctx.orgId, document);
  const nodes: Line[] = [];
  FMDocModel.walkNodes(resolved.resolved_definition, (node: Line) => { nodes.push(node); });
  const order = nodes.map((node) => node.id);
  assert.ok(order.indexOf(layout.new_ids[2]) < order.indexOf(scope.id) && order.indexOf(layout.new_ids[0]) < order.indexOf(layout.new_ids[2]), "text and photos come before the break, the scope after it");
  assert.equal(nodes.filter((node) => node.type === "image" && ["media_front", "media_back"].includes(node.props?.media?.media_id)).length, 2);

  // A change that cannot apply saves nothing.
  const revision = document.revision;
  assert.ok((await call("document_layout", { changes: [{ op: "insert_text", text: "x" }, { op: "remove", node_id: "nd_nothere" }] })).errors);
  assert.equal((await store.readDocumentInstance(ctx.orgId, id)).revision, revision);

  // A new page carries the document's scaffold with an empty body to insert into.
  const page = await call("document_layout", { changes: [{ op: "add_page", name: "Photos" }] });
  assert.equal(page.ok, true, JSON.stringify(page));
  const [pageId, bodyId] = page.new_ids;
  const withPage = await call("document_layout", { changes: [{ op: "insert_text", inside: bodyId, text: "More photos" }] });
  assert.equal(withPage.ok, true, JSON.stringify(withPage));
  const read = await call("document_read", {});
  assert.ok(read.pages.some((entry: Line) => entry.page_id === pageId), "the page is in the document");
});

test("document_check notices a price 10x off the price book and a line with no price", async () => {
  const { call } = await organization();
  // Back to the price book's prices (the test before typed $1,000).
  const priced = (await call("document_read", {})).lines.filter((entry: Line) => entry.price_book_unit_price !== undefined);
  if (priced.length) await call("document_set_values", { writes: priced.map((entry: Line) => ({ path: `${entry.path}.unit_price_cents`, text: String(entry.price_book_unit_price) })) });
  const read = await call("document_read", {});
  assert.ok(!(await call("document_check", {})).findings.length, "a priced proposal has nothing to point out");
  const line = read.lines.find((entry: Line) => entry.depth > 0 && entry.unit_price > 0);
  await call("document_set_values", { writes: [{ path: `${line.path}.unit_price_cents`, text: String(line.unit_price / 10) }] });
  const check = await call("document_check", {});
  assert.ok(check.findings.some((finding: Line) => finding.kind === "price" && finding.line === line.name), JSON.stringify(check.findings));
  // Generate Proposal's canned send asks about it first, and offers to send it as it is.
  const { presendQuestion } = await import("../documents/editing-assistant.js");
  const { ctx, id } = await organization();
  const run = { ctx, orgId: ctx.orgId, scratch: { threadSubjectId: `agentic-flow:proposal_generate:${id}` }, subjectId: "", changeLog: [], renders: [] as Line[] } as any;
  const asked = await presendQuestion(run, "send");
  assert.match(String(asked?.content), new RegExp(`Just checking first: ${line.name} is .*Did you mean that\\?`, "s"));
  assert.deepEqual(run.renders.find((render: Line) => render.type === "reply_options").suggested_replies, ["Send it as it is", "Fix it for me"]);
  await call("document_set_values", { writes: [{ path: `${line.path}.unit_price_cents`, text: String(line.unit_price) }] });
  assert.ok(!(await call("document_check", {})).findings.some((finding: Line) => finding.line === line.name), "fixed, it is quiet");
  assert.equal(await presendQuestion({ ...run, renders: [] }, "present"), null, "nothing to ask: it goes on");
});

const chrome = process.env.FIRSTMEASURE_PDF_BROWSER || process.env.CHROME_PATH || "";
test("document_view shows the pages as pictures for the model", { skip: !chrome || !existsSync(chrome) ? "set CHROME_PATH to run" : false }, async () => {
  process.env.FIRSTMEASURE_PDF_BROWSER = chrome;
  const { call } = await organization();
  const view = await call("document_view", { pages: [1] });
  assert.equal(view.errors, undefined, JSON.stringify(view));
  assert.ok(view.pages >= 2, "the page break made a second page");
  assert.deepEqual(view.shown, [1]);
  assert.match(view.model_images[0], /^data:image\/jpeg;base64,/);
});

test("photos are the project's stored photos: not its videos or the satellite map; the photo grid draws them", async () => {
  const { call } = await organization();
  const photos = await call("document_photos", {});
  assert.deepEqual(photos.project_photos.map((photo: Line) => photo.media_id), ["media_front", "media_back"]);
  const { documentWidgetResolver } = await import("../documents/widgets/registry.js");
  const media = { fileUrl: (_org: string, id: string, variant: string) => `/media/${id}/${variant}`, readMediaFile: async () => { throw new Error("none"); } };
  const grid = await documentWidgetResolver("doc.photo_grid")!({ organizationId: "org", document: {}, params: {}, project: { photos: [{ id: "top_down_thumbnail", kind: "external_image" }, { id: "media_front" }, { media_id: "media_clip", source: "project_video_upload" }] }, target: "interactive", services: { media } as any }, {}) as Line;
  assert.deepEqual(grid.media.map((item: Line) => item.url), ["/media/media_front/thumb_640"], "the browser widget reads media");
});

test("an assistant turn is one revision, each save is told to the person's page, and Undo / Redo put it back (GP-373)", async () => {
  const { ctx, store, id } = await organization();
  const tools = (await import("../documents/editing-assistant.js")).documentEditingTools;
  const { listRevisions } = await import("../documents/versions/history.js");
  const { pollRealtimeEvents } = await import("../platform/realtime.js");
  const { documentUndoPresetReply } = await import("../documents/agent-turn.js");
  const { replyOptions } = await import("../flows/agentic.js");
  const turnRun = () => ({ ctx, orgId: ctx.orgId, userId: ctx.userId, scratch: {}, subjectId: "", changeLog: [] as string[], renders: [] as Line[], actions: [] as Line[], trace: [] as Line[] }) as any;
  const revisions = () => listRevisions(ctx.orgId, "document", id);
  const before = await store.readDocumentInstance(ctx.orgId, id);
  const seqBefore = (await revisions())[0]!.seq;
  const cursor = (await pollRealtimeEvents(ctx.orgId, ctx.userId, 0)).next;

  // One turn: a read, a text edit and a layout change.
  const turn = turnRun();
  const call = async (name: string, args: Line) => (await tools.find((tool) => tool.name === name)!.execute(turn, { document_id: id, ...args })) as Line;
  const scope = nodeWithText((await call("document_read", {})).pages, /Scope of work/)!;
  assert.equal((await call("document_edit_text", { edits: [{ node_id: scope.id, text: "What we'll do" }] })).ok, true);
  const layout = await call("document_layout", { changes: [{ op: "insert_text", before: scope.id, text: "Photos of your roof" }] });
  assert.equal(layout.ok, true, JSON.stringify(layout));
  const afterTurn = await store.readDocumentInstance(ctx.orgId, id);
  const [newest] = await revisions();
  assert.equal(newest!.seq, seqBefore + 1, "the turn's saves are one revision");
  assert.equal(newest!.attributes.agent_turn, turn.scratch.documentTurn.id);

  // Each save is a platform event for the person's own page: working once, then one per save with the nodes it changed.
  const events = (await pollRealtimeEvents(ctx.orgId, ctx.userId, cursor)).events.filter((event) => event.topic.startsWith("documents.agent."));
  assert.deepEqual(events.map((event) => event.topic), ["documents.agent.working", "documents.agent.changed", "documents.agent.changed"]);
  assert.ok(events.every((event) => event.payload.document_id === id && JSON.stringify(event.user_ids) === JSON.stringify([ctx.userId])));
  assert.deepEqual(events[1]!.payload.nodes, [scope.id]);
  assert.ok((events[2]!.payload.nodes as string[]).includes(layout.new_ids[0]));
  assert.equal(events[2]!.payload.revision, afterTurn.revision);

  // The reply offers Undo, kept last when the reply sets its own suggestions.
  assert.ok(turn.renders.some((render: Line) => render.type === "document_turn" && render.document_id === id));
  assert.deepEqual(turn.renders.find((render: Line) => render.type === "reply_options").suggested_replies, ["Undo"]);
  replyOptions(turn, ["Looks good, send it to the customer", "Present it to the customer", "Download it", "Change something"], "Or tell me...");
  assert.deepEqual(turn.renders.find((render: Line) => render.type === "reply_options").suggested_replies, ["Looks good, send it to the customer", "Present it to the customer", "Download it", "Undo"]);

  // Undo: the version from before the turn, as a new revision; then Redo brings the turn back.
  const reply = { role: "assistant", data: { renders: turn.renders } };
  const undoRun = turnRun();
  assert.match(String((await documentUndoPresetReply(undoRun, "Undo", reply))?.content), /back to how it was/);
  const undone = await store.readDocumentInstance(ctx.orgId, id);
  assert.deepEqual(undone.overrides, before.overrides);
  const [restore] = await revisions();
  assert.equal(restore!.cut, "restore");
  assert.equal(restore!.attributes.restored_from, seqBefore);
  assert.equal(undoRun.changeLog.length, 1, "the reply says what changed, so the preview draws again");
  assert.deepEqual(undoRun.renders.find((render: Line) => render.type === "reply_options").suggested_replies, ["Redo"]);
  const redoRun = turnRun();
  assert.match(String((await documentUndoPresetReply(redoRun, "Redo", { role: "assistant", data: { renders: undoRun.renders } }))?.content), /change is back/);
  assert.deepEqual((await store.readDocumentInstance(ctx.orgId, id)).overrides, afterTurn.overrides);

  // An older reply's Undo does nothing once the document changed since; the model's document_undo undoes the newest turn.
  const stale = turnRun();
  assert.match(String((await documentUndoPresetReply(stale, "Undo", reply))?.content), /changed since/);
  assert.deepEqual((await store.readDocumentInstance(ctx.orgId, id)).overrides, afterTurn.overrides);
  assert.equal(await documentUndoPresetReply(stale, "Undo", { role: "assistant", data: { renders: [] } }), null, "a reply that changed nothing has no Undo");
  const model = turnRun();
  const undo = await tools.find((tool) => tool.name === "document_undo")!.execute(model, { document_id: id }) as Line;
  assert.equal(undo.ok, true, JSON.stringify(undo));
  assert.deepEqual((await store.readDocumentInstance(ctx.orgId, id)).overrides, before.overrides);
});

test("side_by_side puts a photo beside its text in one row, the photo filling its column; made-up frame keys are refused (GP-615)", async () => {
  const { call, ctx, service, store, id } = await organization();
  const read = await call("document_read", {});
  const intro = nodeWithText(read.pages, /tear.off/)!;
  // A square picture stored as the project's media (a satellite map's shape), so its height can follow its width.
  const sharp = (await import("sharp")).default;
  const bytes = await sharp({ create: { width: 640, height: 640, channels: 3, background: "#3a5f3a" } }).jpeg().toBuffer();
  const { storeMediaUpload } = await import("../platform/storage.js");
  await storeMediaUpload(ctx.orgId, { id: "media_square", ownerType: "project", ownerId: "project_editing", slot: "photos", collection: "projects", scope: "projects", fileName: "map.jpg", contentType: "image/jpeg", bytes, metadata: { field: "photos" } } as any);
  const placed = await call("document_layout", { changes: [{ op: "insert_photos", before: intro.id, media_ids: ["media_square"], fit: "contain" }] });
  assert.equal(placed.ok, true, JSON.stringify(placed));
  assert.match(placed.look, /document_view/, "the answer asks for a look at the pages");
  const photo = placed.new_ids[0];
  const row = await call("document_layout", { changes: [{ op: "side_by_side", node_ids: [photo, intro.id], widths: [1, 1] }] });
  assert.equal(row.ok, true, JSON.stringify(row));
  const resolved = await service.resolveDocumentInstance(ctx.orgId, await store.readDocumentInstance(ctx.orgId, id));
  const frame = FMDocModel.findNode(resolved.resolved_definition, row.new_ids[0])!.node as Line;
  assert.equal(frame.props.flow.direction, "row");
  assert.deepEqual(frame.children.map((child: Line) => child.id), [photo, intro.id], "photo then text, in one row");
  const [image, text] = frame.children as [Line, Line];
  assert.equal(image.props.fit, "cover", "the photo fills its column");
  // The intro sits in a column beside the total: half of that column, less the gap, and square.
  assert.ok(image.frame.h >= 80 && image.frame.h < 200, `a square photo as tall as its half of the intro's column, not the page (${image.frame.h})`);
  assert.equal(image.frame.grow, 1);
  assert.equal(text.frame.grow, 1);
  assert.equal(text.frame.h, "auto");
  const refused = await call("document_layout", { changes: [{ op: "set", node_id: row.new_ids[0], prop: "frame.flow", value: "row" }] });
  assert.match(String(refused.errors?.[0]), /frame has no flow/);
});
