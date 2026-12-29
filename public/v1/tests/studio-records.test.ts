import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// GP-758: what a card's menu does to a whole record (name, tag, copy, put away, go back), for every kind a visual editor
// opens, through one set of published actions (documents/studio-records.ts); documents kept in folders and the
// company's messages in the shared assistant (documents/folder-assistant.ts, comms/message-assistant.ts).

type Json = Record<string, any>;
let storageRoot = "", ctx: Json, orgId = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "studio-records-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), COMMUNICATIONS_STORAGE_ROOT: path.join(storageRoot, "comms"), PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(storageRoot, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development" });
  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const { authContext } = await signup.createTestInstance("swf_instant_full_org");
  await (await import("../platform/capabilities.js")).saveCapabilityValues(authContext.orgId, { "platform.documents": true, "documents.templates_studio": true, "documents.theme_authoring": true, "documents.workflow_authoring": true, "documents.custom_folders": true, "documents.marketing_suite": true, "apps.web_editor": true, "web_editor.public_sites": true, "web_editor.portal_pages": true, "platform.customer_portal": true });
  await (await import("../platform/app-experience/activation.js")).startOfferedApp(authContext, "project.docs");
  ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session) as any;
  orgId = ctx.orgId;
  (await import("../platform/publication/bootstrap.js")).initializePublication();
});
after(async () => {
  (await import("../config-library/library.js")).resetLibraryForTests();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

let calls = 0;
const invoke = async (action: string, input: Json, who: Json = ctx) => {
  const { invokeAction } = await import("../platform/publication/actions.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  const answer = await invokeAction(userPublicationContext(who as any, { executionKind: "agent", mode: "command" }), { action, target: { scope: "organization", organizationId: orgId } }, input, action.endsWith(".change") ? { idempotencyKey: `call_${calls += 1}` } : {});
  return answer.value as Json;
};
const change = async (kind: string, id: string, what: string, more: Json = {}) => (await invoke("studio.records.change", { kind, id, change: what, ...more })).record as Json;
const list = async (kind: string, more: Json = {}) => (await invoke("studio.records.list", { kind, ...more })).records as Json[];
const stranger = () => ({ ...ctx, permissions: {}, role: "member", roles: [], accessProfile: undefined });
const words = (id: string, text: string) => ({ id, type: "text", name: id, frame: { x: 40, y: 40, w: 300, h: 40, layout: "absolute" }, props: { blocks: [{ id: `${id}_b`, type: "paragraph", runs: [{ text }] }] } });
const page = async (text: string) => { const { FMDocModel } = await import("../documents/schemas.js") as Json, doc = FMDocModel.createDocument({ kind: "document" }); doc.pages = [{ ...FMDocModel.createPage("custom", { name: "One" }), id: "one", children: [words("hello", text)] }]; return doc; };
const said = (definition: Json) => definition.pages[0].children[0].props.blocks[0].runs[0].text;

test("a template is named, tagged, copied with its unpublished changes, put away and back, and an earlier version becomes its draft", async () => {
  const store = await import("../documents/storage.js"), drafts = await import("../documents/template-drafts.js");
  const made = await store.createDocumentTemplate(orgId, { name: "Roof contract", document_type: "contract", definition: await page("First") }, ctx as any) as Json, id = String(made.id);
  await store.publishDocumentTemplate(orgId, id, { definition: await page("Second") }, ctx as any);
  await drafts.saveTemplateDraft(ctx as any, id, await page("Third") as any);
  assert.equal((await change("document_template", id, "rename", { name: "Roof agreement" })).name, "Roof agreement");
  assert.deepEqual((await change("document_template", id, "tags", { tags: ["Roofing", "2026"] })).tags.map((tag: string) => tag.toLowerCase()), ["roofing", "2026"]);
  const copy = await change("document_template", id, "duplicate");
  assert.equal(copy.name, "Roof agreement (copy)");
  assert.equal(said((await drafts.readTemplateForEditing(orgId, copy.id)).definition), "Third", "a copy is what the editor shows");
  assert.equal((await change("document_template", id, "discard_draft")).has_draft, false);
  const { versions } = await invoke("studio.records.versions", { kind: "document_template", id });
  assert.deepEqual(versions.map((version: Json) => [version.version, version.current]), [["2", true], ["1", false]]);
  assert.equal((await change("document_template", id, "restore_version", { version: "1" })).has_draft, true);
  const open = await drafts.readTemplateForEditing(orgId, id);
  assert.equal(said(open.definition), "First");
  assert.equal(Number(open.template.current_version), 2, "nothing is published by going back");
  assert.equal((await change("document_template", id, "archive")).status, "archived");
  assert.ok(!(await list("document_template")).some((row) => row.id === id) && (await list("document_template", { archived: true })).some((row) => row.id === id));
  assert.equal((await change("document_template", id, "restore")).status, "active");
  await change("document_template", id, "make_default");
  await change("document_template", copy.id, "make_default");
  assert.deepEqual((await list("document_template")).filter((row) => row.in === "contract" && row.is_default).map((row) => row.id), [copy.id], "one default per kind of document");
  await assert.rejects(change("marketing_design", id, "rename", { name: "x" }), /not a marketing design/);
});

test("themes, workflows, call scripts and staff workflows", async () => {
  const store = await import("../documents/storage.js");
  const theme = (await list("theme"))[0]!, copy = await change("theme", theme.id, "duplicate", { name: "Ours" });
  assert.equal(copy.name, "Ours");
  assert.equal((await change("theme", copy.id, "archive")).status, "archived");

  const steps = (title: string) => ({ schema_version: 1, name: title, steps: [{ id: "p1", title, fields: [] }] });
  for (const kind of ["workflow", "call_script"]) {
    const script = kind === "call_script", made = await store.createDocumentWorkflow(orgId, { name: "First call", ...(script ? { purpose: "call_script" } : {}) }, ctx as any) as Json;
    await store.patchDocumentWorkflow(orgId, made.id, { draft: { definition: steps("One") } }, ctx as any);
    const twin = await change(kind, made.id, "duplicate");
    assert.deepEqual([twin.name, twin.has_draft], ["First call (copy)", true]);
    const stored = await store.readDocumentWorkflow(orgId, twin.id) as Json;
    assert.equal(stored.draft.definition.steps[0].title, "One");
    assert.equal(stored.purpose || "", script ? "call_script" : "");
    assert.ok((await list(kind)).some((row) => row.id === twin.id) && !(await list(script ? "workflow" : "call_script")).some((row) => row.id === twin.id));
    await assert.rejects(change(kind, made.id, "discard_draft"), /never published/);
    assert.equal((await change(kind, twin.id, "archive")).status, "archived");
  }

  const { saveFlow } = await import("../flows/service.js"), flow = (name: string) => ({ schema_version: 2, name, kind: "workflow", start: "a", steps: [{ id: "a", title: "A", blocks: [] }] });
  const first = await saveFlow(ctx as any, { definition: flow("Check in") });
  await change("staff_workflow", first.id, "rename", { name: "Morning check in" });
  await saveFlow(ctx as any, { id: first.id, definition: flow("Half done"), publish: false });
  assert.equal((await list("staff_workflow")).find((row) => row.id === first.id)!.has_draft, true);
  const back = await change("staff_workflow", first.id, "discard_draft");
  assert.deepEqual([back.name, back.has_draft], ["Morning check in", false]);
  assert.equal((await invoke("studio.records.versions", { kind: "staff_workflow", id: first.id })).versions.length, 4);
});

test("a document kept in a folder: read, changed, looked back at and moved; a marketing piece keeps its own rules", async () => {
  const store = await import("../documents/storage.js"), { folderDocumentTools, requireFolderDocumentEditing, folderDocumentRecord, FOLDER_DOCUMENT_EDIT_FLOW_ID } = await import("../documents/folder-assistant.js");
  const { agenticSubject, agenticAbout } = await import("../flows/agentic.js"), { editorUndoReply } = await import("../flows/editor-assistant.js");
  const hr = await store.createDocumentFolder(orgId, { label: "Hiring" }, ctx as any) as Json, legal = await store.createDocumentFolder(orgId, { label: "Legal" }, ctx as any) as Json;
  const item = await store.createDocumentFolderItem(orgId, hr.id, { item_type: "document", name: "Offer letter", definition: await page("Welcome aboard") }, ctx as any) as Json;
  const about = { agent: { subject: "folder_document", widgets: [], ensure: [], opening: [] } } as any, subject = agenticSubject(about, FOLDER_DOCUMENT_EDIT_FLOW_ID, { item_id: item.id });
  assert.equal(subject, `agentic-flow:${FOLDER_DOCUMENT_EDIT_FLOW_ID}:${item.id}`);
  assert.deepEqual(agenticAbout(about, item.id), { item_id: item.id });
  const agentRun = (scratch: Json = { threadSubjectId: subject }) => ({ ctx, orgId, agentId: "assistant", userId: ctx.userId, renders: [], changeLog: [], settings: {}, scratch }) as any;
  const run = agentRun(), use = (name: string, args: Json = {}, at = run) => folderDocumentTools.find((entry) => entry.name === name)!.execute(at, args, "k") as Promise<Json>;

  const read = await use("folder_document_read");
  assert.equal(read.folder, "Hiring");
  assert.match(JSON.stringify(read.pages), /Welcome aboard/);
  assert.equal((await use("folder_document_edit_text", { edits: [{ node_id: "hello", find: "aboard", replace: "to the team" }], summary: "changed the greeting" })).ok, true);
  assert.equal(said((await requireFolderDocumentEditing(ctx as any, item.id)).definition), "Welcome to the team");
  assert.deepEqual(run.changeLog, ["Changed the greeting"]);
  assert.ok(run.renders.find((render: Json) => render.type === "reply_options").suggested_replies.includes("Undo"));
  // Undo under the reply puts it back without the model, and offers to redo.
  const undo = agentRun(), answer = await editorUndoReply(undo, "Undo", { data: { renders: run.renders } } as any);
  assert.match(answer!.content, /back to how it was/);
  assert.equal(said((await requireFolderDocumentEditing(ctx as any, item.id)).definition), "Welcome aboard");
  assert.ok(undo.renders.find((render: Json) => render.type === "reply_options").suggested_replies.includes("Redo"));

  const { versions } = await invoke("studio.records.versions", { kind: "folder_document", id: item.id });
  assert.equal(versions.length, 3);
  await change("folder_document", item.id, "restore_version", { version: versions[1].version });
  assert.equal(said((await requireFolderDocumentEditing(ctx as any, item.id)).definition), "Welcome to the team");
  await change("folder_document", item.id, "move", { folder: "legal" });
  assert.equal((await store.readDocumentFolderItem(orgId, item.id) as Json).folder_id, legal.id);
  await assert.rejects(change("folder_document", item.id, "move", { folder: "nowhere" }), /folder was not found/);
  assert.match((await folderDocumentRecord(ctx as any, item.id))!.context, /"Offer letter".*Legal folder/s);
  assert.equal(await folderDocumentRecord(stranger() as any, item.id), null);

  const made = await use("folder_document_create", { name: "Handbook", folder: "Hiring" }, agentRun({}));
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.match(JSON.stringify(await use("folder_documents_list", {}, agentRun({}))), /Handbook/);

  const { createPiece, listDesigns } = await import("../documents/marketing/pieces.js");
  const definition = { ...(await page("A new roof")), theme_ref: { theme_id: "thm_clean" }, metadata: { document_type: "marketing", marketing: { made_from: "company", product: "Flyer" } }, params: {} };
  await store.createDocumentTemplate(orgId, { name: "Flyer", document_type: "marketing", definition }, ctx as any);
  const design = (await listDesigns(orgId)).map((row) => row.design).find((entry) => entry.name === "Flyer")!, piece = await createPiece(ctx as any, design.id, { name: "Our flyer" }) as Json;
  const second = await change("marketing_piece", piece.id, "duplicate");
  const { pieceOf } = await import("../documents/marketing/pieces.js");
  assert.ok(pieceOf(await store.readDocumentFolderItem(orgId, second.id)), "a copy is still a piece, with its checks");
  await assert.rejects(change("marketing_piece", piece.id, "move", { folder: "Legal" }), /not move/);
  await assert.rejects(change("folder_document", piece.id, "rename", { name: "x" }), /marketing piece/);
});

test("pages, forms and messages; deleting for good needs the person's own words", async () => {
  const websites = await import("../websites/service.js"), storage = await import("../websites/storage.js"), site = await websites.createPublicSite(orgId, "Main site", ctx as any) as Json;
  const home = String(site.home_page_id), copy = await change("website_page", home, "duplicate", { name: "Spring offer" });
  const rootOf = async (id: string) => (await storage.readPage(orgId, id) as Json).draft.definition.root;
  assert.equal((await rootOf(copy.id)).children.length, (await rootOf(home)).children.length);
  assert.notEqual((await rootOf(copy.id)).children[0].id, (await rootOf(home)).children[0].id, "a copy's parts are its own");
  await assert.rejects(change("website_page", home, "delete", { confirmed: true }), /home page/);
  await assert.rejects(change("website_page", copy.id, "delete"), /cannot be undone/);
  assert.ok((await list("portal_page")).length && !(await list("portal_page")).some((row) => row.id === home));

  const { studioRecordTools } = await import("../documents/studio-records-assistant.js"), { messageTools } = await import("../comms/message-assistant.js");
  const agentRun = (message: string, scratch: Json = {}, input: Json = {}) => ({ ctx, orgId, agentId: "assistant", userId: ctx.userId, renders: [], changeLog: [], settings: {}, input, scratch: { userMessage: message, ...scratch } }) as any;
  const use = (name: string, args: Json, at: any) => [...studioRecordTools, ...messageTools].find((entry) => entry.name === name)!.execute(at, args, `key_${calls += 1}`) as Promise<Json>;
  const asked = await use("studio_record_change", { kind: "website_page", record: "Spring offer", change: "delete", delete_words: "yes delete it" }, agentRun("make the headline bigger"));
  assert.match(asked.ask_the_person, /Delete Spring offer for good/);
  const gone = agentRun("Yes, delete it please");
  assert.equal((await use("studio_record_change", { kind: "website_page", record: "spring offer", change: "delete", delete_words: "yes, delete it" }, gone)).ok, true);
  assert.deepEqual(gone.changeLog, ["Deleted Spring offer"]);
  assert.ok(!(await list("website_page")).some((row) => row.id === copy.id));
  // The open one, when none is named.
  await import("../websites/page-flow.js");
  const here = agentRun("call it Welcome", { threadSubjectId: `agentic-flow:web_page_edit:${home}` });
  const renamed = await use("studio_record_change", { change: "rename", name: "Welcome" }, here); assert.equal(renamed.record?.name, "Welcome", JSON.stringify(renamed));

  const forms = await import("../forms/service.js"), form = await forms.createForm(ctx as any, { name: "Free estimate" }) as Json;
  assert.equal((await change("form", form.id, "duplicate", { name: "Spring estimate" })).name, "Spring estimate");

  const saved = await use("message_template_save", { name: "Running late", channel: "sms", text: "Hi {{first_name}}, we are running 15 minutes late." }, agentRun("x"));
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.match(JSON.stringify(await use("message_template_save", { template: "Running late", text: "Hi {{pet_name}}" }, agentRun("x"))), /Nothing fills \{\{pet_name\}\}/);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  await use("message_template_save", { template: "running late", text: "Hi {{first_name}}, about 20 minutes late, sorry." }, agentRun("x"));
  assert.match((await use("message_template_read", { template: "Running late" }, agentRun("x"))).text, /20 minutes/);
  assert.equal((await change("message", saved.template_id, "archive")).status, "archived");

  const open = { ui_context: { open_message: { channel: "sms", place: "Appointment reminder", text: "Hi {{first_name}}, see you {{appointment_time}}.", values: ["first_name", "appointment_time"], max: 1600 } } };
  const editor = agentRun("shorter", { threadSubjectId: "agentic-flow:message_edit:~me" }, open), write = messageTools.find((entry) => entry.name === "message_write")!;
  assert.equal(write.gate!(editor), true);
  assert.equal(write.gate!(agentRun("x", {}, open)), true, "the page's own assistant writes in it too");
  assert.notEqual(write.gate!(agentRun("x")), true, "nothing to write in when no message is open");
  assert.equal((await use("message_write", { text: "See you {{appointment_time}}!" }, editor)).ok, true);
  assert.deepEqual(editor.renders.find((render: Json) => render.type === "agentic_widget").set, { message_text: "See you {{appointment_time}}!" });
  assert.match(JSON.stringify(await use("message_write", { text: "Your total is {{total}}" }, editor)), /cannot fill \{\{total\}\}/);
  assert.match(JSON.stringify(await use("message_write", { subject: "Hello" }, editor)), /Only an email/);
});

test("a presentation is named, copied, put away and back", async () => {
  const { createOrganizationPresentation } = await import("../documents/modules/presentation-library.js");
  const { id } = await createOrganizationPresentation(ctx as any, { deck_id: "roofing_options", name: "Roof options" }) as Json;
  const renamed = await change("presentation", id, "rename", { name: "Roof choices" });
  assert.deepEqual([renamed.name, renamed.has_draft], ["Roof choices", false], "a new name is there at once");
  const copy = await change("presentation", id, "duplicate");
  assert.equal(copy.name, "Roof choices (copy)");
  assert.equal((await change("presentation", id, "archive")).status, "archived");
  assert.ok(!(await list("presentation")).some((row) => row.id === id) && (await list("presentation", { archived: true })).some((row) => row.id === id));
  assert.equal((await change("presentation", id, "restore")).status, "active");
  await assert.rejects(invoke("studio.records.change", { kind: "presentation", id, change: "archive" }, stranger()));
});

test("nobody changes with these what they could not change by hand", async () => {
  const { STUDIO_RECORD_KINDS } = await import("../documents/studio-records.js");
  for (const kind of STUDIO_RECORD_KINDS) await assert.rejects(invoke("studio.records.list", { kind, project_id: "p" }, stranger()), (error: Json) => error.statusCode === 403 || error.statusCode === 401, kind);
});
