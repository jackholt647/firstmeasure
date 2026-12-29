import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// The assistant beside every visual editor (GP-758, flows/editor-assistant.ts): what it opens with and offers fits what is
// in the record, a reply that changed it can be undone and brought back but never over someone else's change, a message's
// words travel with the turn, and a page is seen as it is drawn.

type Json = Record<string, any>;
let storageRoot = "", ctx: Json, orgId = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "editor-assistant-"));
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


/** A turn beside an editor, as the assistant's loop hands it to a tool. */
const turn = (flowId: string, record: string, message = "", ui: Json = {}): Json => ({ agentId: "assistant", orgId, userId: ctx.userId, ctx, renders: [], pending_renders: [], changeLog: [], settings: {}, input: { ui_context: ui }, scratch: { threadSubjectId: `agentic-flow:${flowId}:${record}`, userMessage: message } });
/** The message a turn leaves in the conversation, for the reply after it. */
const left = (run: Json) => ({ role: "assistant", data: { renders: run.renders } });
const words = (id: string, text: string) => ({ id, type: "text", name: id, frame: { x: 40, y: 40, w: 300, h: 40, layout: "absolute" }, props: { blocks: [{ id: `${id}_b`, type: "paragraph", runs: [{ text }] }] } });

test("the opening line and the replies offered are the entry's, for what is in the record now", async () => {
  const { editorIdeas, editorOpening } = await import("../flows/editor-assistant.js");
  const agent = { opening: [{ content: "Hello." }], editor: { opening: [{ when: { field: "words", operator: "less_than", value: 5 }, content: "{name} is empty so far." }, { content: "This is {name}, {pages} pages." }],
    suggestions: [{ say: "Add our warranty", when: { field: "text", operator: "not_contains", value: ["warrant", "guarantee"] } }, { say: "Add a place to sign", when: { field: "widgets", operator: "not_contains", value: ["doc.signature"] } }, { say: "Make the title bigger" }, { say: "Tighten the wording", when: { match: "all", rules: [{ field: "words", operator: "greater_than", value: 60 }, { field: "pages", operator: "greater_than", value: 1 }] } }] } } as any;
  const record = (facts: Json) => ({ name: "Roof proposal", context: "", facts: { text: "the price of your roof", words: 90, pages: 2, widgets: [], ...facts } });
  assert.equal(editorOpening(agent, record({})).content, "This is Roof proposal, 2 pages.");
  assert.equal(editorOpening(agent, record({ words: 2 })).content, "Roof proposal is empty so far.");
  assert.deepEqual(editorIdeas(agent, record({})), ["Add our warranty", "Add a place to sign", "Make the title bigger"]);
  assert.deepEqual(editorIdeas(agent, record({ text: "a ten year guarantee", widgets: ["doc.signature"] })), ["Make the title bigger", "Tighten the wording"], "what it has is not offered");
  assert.deepEqual(editorIdeas(agent, record({}), ["add our warranty."]), ["Add a place to sign", "Make the title bigger", "Tighten the wording"], "nor what was just asked for");
});

test("a reply's Undo puts a template back, Redo brings the change again, and neither goes over someone else's", async () => {
  const store = await import("../documents/storage.js"), drafts = await import("../documents/template-drafts.js"), { FMDocModel } = await import("../documents/schemas.js") as Json;
  const { documentTemplateEditingTools } = await import("../documents/template-assistant.js"), { editorUndoReply } = await import("../flows/editor-assistant.js");
  const doc = FMDocModel.createDocument({ kind: "document" }); doc.pages[0].children = [words("title", "Roof proposal")];
  const id = String((await store.createDocumentTemplate(orgId, { name: "Roof proposal", document_type: "proposal", definition: doc }, ctx as any) as Json).id);
  const now = async () => JSON.stringify((await drafts.readTemplateForEditing(orgId, id)).definition).match(/Roof proposal|Your new roof|Theirs/)?.[0];
  const say = async (text: string) => { const run = turn("template_edit", id); const answer = await (documentTemplateEditingTools.find((tool) => tool.name === "document_template_edit_text") as any).execute(run, { edits: [{ node_id: "title", text }], summary: "Changed the title" }); assert.equal(answer.ok, true, JSON.stringify(answer)); return run; };
  const changed = await say("Your new roof");
  assert.equal(await now(), "Your new roof");
  assert.ok(changed.renders.find((render: Json) => render.type === "reply_options").suggested_replies.includes("Undo"), "Undo is offered under it");
  const undo = turn("template_edit", id, "Undo");
  assert.match((await editorUndoReply(undo as any, "Undo", left(changed) as any))!.content, /back to how it was/);
  assert.equal(await now(), "Roof proposal");
  assert.ok(undo.renders.find((render: Json) => render.type === "reply_options").suggested_replies.includes("Redo"));
  const redo = turn("template_edit", id, "Redo");
  assert.match((await editorUndoReply(redo as any, "Redo", left(undo) as any))!.content, /change is back/);
  assert.equal(await now(), "Your new roof");
  const open = await drafts.readTemplateForEditing(orgId, id), theirs = FMDocModel.deepClone(open.definition);
  theirs.pages[0].children[0].props.blocks[0].runs[0].text = "Theirs";
  await drafts.saveTemplateDraft(ctx as any, id, theirs, { expected_revision: open.revision });
  assert.match((await editorUndoReply(turn("template_edit", id, "Undo") as any, "Undo", left(redo) as any))!.content, /changed since then/);
  assert.equal(await now(), "Theirs", "a person's change in between stays");
  assert.equal(await editorUndoReply(turn("template_edit", id, "Undo the discount") as any, "Undo the discount", left(redo) as any), null, "anything more is for the assistant");
});

test("a message's words come with the turn, go back into the editor, and Undo only finds them unchanged", async () => {
  const { messageTools } = await import("../comms/message-assistant.js"), { editorUndoReply } = await import("../flows/editor-assistant.js");
  const open = (text: string) => ({ open_message: { channel: "sms", place: "Appointment reminder", text, values: ["first_name"], max: 1600 } });
  const run = turn("message_edit", "~me", "shorter", open("Hi {{first_name}}, we will see you tomorrow at nine."));
  assert.equal((await (messageTools.find((tool) => tool.name === "message_write") as any).execute(run, { text: "See you tomorrow, {{first_name}}!" })).ok, true);
  const undone = turn("message_edit", "~me", "Undo", open("See you tomorrow, {{first_name}}!"));
  assert.match((await editorUndoReply(undone as any, "Undo", left(run) as any))!.content, /back to how it was/);
  assert.equal(undone.renders.find((render: Json) => render.type === "agentic_widget").set.message_text, "Hi {{first_name}}, we will see you tomorrow at nine.");
  const again = turn("message_edit", "~me", "shorter", open("Hello."));
  await (messageTools.find((tool) => tool.name === "message_write") as any).execute(again, { text: "Hi." });
  const typed = turn("message_edit", "~me", "Undo", open("Hi, it is me."));
  assert.match((await editorUndoReply(typed as any, "Undo", left(again) as any))!.content, /changed since then/, "what they typed since stays");
  assert.ok(!typed.renders.some((render: Json) => render.type === "agentic_widget"));
});

test("a new template is a copy of one, or blank, and opens to be edited", async () => {
  const { documentTemplateEditingTools } = await import("../documents/template-assistant.js"), drafts = await import("../documents/template-drafts.js"), store = await import("../documents/storage.js");
  const create = documentTemplateEditingTools.find((tool) => tool.name === "document_template_create") as any, run = turn("studio_new", ctx.userId);
  const source = (await store.listDocumentTemplates(orgId) as Json[]).find((template) => template.document_type === "proposal")!;
  const copy = await create.execute(run, { name: "Metal roof proposal", from: source.id });
  assert.equal(copy.ok, true, JSON.stringify(copy));
  const opened = await drafts.readTemplateForEditing(orgId, copy.template_id);
  assert.deepEqual([opened.template.name, opened.template.document_type], ["Metal roof proposal", "proposal"]);
  const blank = await create.execute(run, { name: "Site notes", from: "blank", document_type: "generic" });
  assert.equal(blank.ok, true, JSON.stringify(blank));
  assert.match(JSON.stringify(await create.execute(run, { name: "", from: "blank" })), /name/);
});

test("a website page is seen as it is drawn, on a computer and on a phone", async () => {
  const websites = await import("../websites/service.js"), storage = await import("../websites/storage.js"), { websitePageTools } = await import("../websites/page-assistant.js");
  await websites.ensureDefaultWebsites(orgId, ctx as any);
  const site = (await storage.listSites(orgId) as Json[])[0]!, pageId = String((await storage.listSitePages(orgId, site.id) as Json[]).find((entry) => (entry.role || "page") === "page")!.id);
  for (const device of ["desktop", "phone"]) {
    const shown = await (websitePageTools.find((tool) => tool.name === "website_page_view") as any).execute(turn("web_page_edit", pageId), { device });
    assert.equal(shown.ok, true, JSON.stringify(shown).slice(0, 400));
    assert.ok(shown.pictures >= 1 && JSON.stringify(shown).includes("data:image/"), `${device}: a picture came back`);
  }
});

test("the company's own phone number and website are known, so nobody is asked for them", async () => {
  const { mutateGlobal } = await import("../platform/storage.js") as Json, { agentDefinition } = await import("../agents/registry.js");
  await import("../assistant/agent/definition.js");
  await mutateGlobal(orgId, (was: Json) => ({ data: { ...(was?.data || {}), contact: { phone: "(513) 555-0142", website: "https://ridge.example" } } }));
  const tool = agentDefinition("assistant")!.tools.find((entry) => entry.name === "get_workspace_context") as any;
  assert.ok(tool, "the tool is there");
  const { organization } = await tool.execute(turn("message_edit", "~me"), {});
  assert.deepEqual([organization.phone, organization.website, organization.email], ["(513) 555-0142", "https://ridge.example", undefined]);
});
