import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// Agentic flows that ensure a project (GP-342, docs/architecture/flows.md "Ordering a report as an agentic flow"): the
// report order opens without a project (the person's own conversation, about the contact it came from), the prompt says
// to find the project first, agentic_flow_set_project / agentic_flow_new_project carry the conversation on to the
// project's, agentic_flow_start opens a flow from the global assistant, and widgets take values (`set`).
const dir = await mkdtemp(path.join(os.tmpdir(), "agentic-flow-project-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_agentic_project";
const person = (userId: string) => ({ orgId: ORG, userId, role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } }) as any;
const run = (ctx: any, subject: string): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
const order = (agent: Record<string, unknown> = {}): any => ({ schema_version: 2, name: "Order a report", kind: "agentic", start: "project", steps: [{ id: "project", title: "Which project", blocks: [] }, { id: "type", title: "Property type", blocks: [] }],
  agent: { title: "Order a measurement report", instructions: "Order the report.", subject: "project", ensure: ["project"], opening: [{ content: "Which project is this for?", widgets: ["project_picker"] }],
    widgets: [{ id: "project_picker", label: "Project", source: "project_picker" }, { id: "order_type", label: "Property", source: "report_order", config: { section: "type" } }, { id: "report_status", label: "Report", source: "report_status" }], ...agent } });

test("the contract: the report order's sources, and only a flow about a project ensures one", async () => {
  await import("../src/app.js").catch(() => null);
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  assert.ok(flowDefinitionSchema.safeParse(order()).success);
  const none = (flowDefinitionSchema.safeParse(order({ subject: "none" })) as any).error.issues.map((issue: any) => issue.message);
  assert.ok(none.some((message: string) => /Only a flow about a project or a document ensures "project"/.test(message)));
  // A document flow may ensure one too (GP-512): Documents' New starts it with no document.
  assert.ok(flowDefinitionSchema.safeParse(order({ subject: "document" })).success);
});

test("a flow that ensures a project: opened without one, the project found, the conversation carried on", async () => {
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Agentic project" });
  const owner = person("owner"), colleague = person("colleague");
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: "order_it", definition: order(), publish: true });
  const agentic = await import("../flows/agentic.js");

  // No project: the person's own conversation (not the organization's), and the prompt says to find the project first.
  const mine = await agentic.ensureAgenticFlowConversation(owner, "order_it", {});
  assert.equal(String(mine.thread.subject_id), "agentic-flow:order_it:~owner");
  const theirs = await agentic.ensureAgenticFlowConversation(colleague, "order_it", {});
  assert.notEqual(String(theirs.thread.id), String(mine.thread.id));
  const fromContact = await agentic.ensureAgenticFlowConversation(owner, "order_it", { contact_id: "contact_1" });
  assert.equal(String(fromContact.thread.subject_id), "agentic-flow:order_it:~owner~contact_1");
  assert.deepEqual(agentic.agenticAbout(order(), "~owner~contact_1"), { contact_id: "contact_1" });
  const prompt = await agentic.agenticFlowConversationContext(owner, String(mine.thread.subject_id));
  assert.match(prompt, /does not have one yet/);
  assert.match(prompt, /agentic_flow_show widget "project_picker"/);
  assert.doesNotMatch(prompt, /This conversation is about the project ~/);
  // A flow about a project that does not ensure one still needs it.
  await saveFlow(owner, { id: "strict_it", definition: order({ ensure: [] }), publish: true });
  await assert.rejects(agentic.ensureAgenticFlowConversation(owner, "strict_it", {}), /works on a project/);

  // The agent finds the project: a render the workspace goes on with.
  await platform.upsertDocument(ORG, "projects", { id: "project_smith", data: { title: "Smith roof", address: "1 Main St, Springfield" } });
  const setProject = agentic.agenticFlowTools.find((tool) => tool.name === "agentic_flow_set_project")!;
  const picking = run(owner, String(mine.thread.subject_id));
  assert.match(JSON.stringify(await setProject.execute(picking, { project_id: "project_nope" }, "s0")), /not found/);
  const picked = await setProject.execute(picking, { project_id: "project_smith" }, "s1") as any;
  assert.equal(picked.project.title, "Smith roof");
  assert.deepEqual(picking.renders, [{ type: "agentic_flow_project", project_id: "project_smith", title: "Smith roof" }]);
  assert.notEqual(setProject.gate!(run(owner, "material-calculations")), true);

  // The workspace carries the conversation on to the project's; the project's own, never written in, gives way.
  const untouched = await agentic.ensureAgenticFlowConversation(colleague, "order_it", { project_id: "project_smith" });
  const carried = await agentic.ensureAgenticFlowConversation(owner, "order_it", { project_id: "project_smith", continue_thread: String(mine.thread.id) });
  assert.equal(String(carried.thread.id), String(mine.thread.id));
  assert.equal(String(carried.thread.subject_id), "agentic-flow:order_it:project_smith");
  assert.notEqual(String(carried.thread.id), String(untouched.thread.id));
  assert.match(await agentic.agenticFlowConversationContext(owner, String(carried.thread.subject_id)), /about the project project_smith/);
  // Someone else's own conversation is never carried.
  const stolen = await agentic.ensureAgenticFlowConversation(owner, "order_it", { project_id: "project_other", continue_thread: String(theirs.thread.id) });
  assert.notEqual(String(stolen.thread.id), String(theirs.thread.id));

  // A new project: made, linked, and gone on with; never once the conversation has its project.
  const newProject = agentic.agenticFlowTools.find((tool) => tool.name === "agentic_flow_new_project")!;
  const making = run(owner, String(fromContact.thread.subject_id));
  assert.match(JSON.stringify(await newProject.execute(making, { address: "" }, "n0")), /address/);
  const made = await newProject.execute(making, { address: "9 Elm St, Springfield" }, "n1") as any;
  assert.equal(made.project.title, "9 Elm St, Springfield");
  assert.equal((await platform.readDocument(ORG, "projects", made.project.id) as any).data.address, "9 Elm St, Springfield");
  assert.equal(making.renders[0].type, "agentic_flow_project");
  assert.match(JSON.stringify(await newProject.execute(run(owner, String(carried.thread.subject_id)), { address: "9 Elm St, Springfield" }, "n2")), /already has its project/);

  // Widgets take values.
  const show = agentic.agenticFlowTools.find((tool) => tool.name === "agentic_flow_show")!;
  const showing = run(owner, String(carried.thread.subject_id));
  await show.execute(showing, { widget: "order_type", set: { property_type: "commercial" } }, "w1");
  // A part of the order's left column (GP-364) is always a card in the conversation, never the right side.
  assert.deepEqual(showing.renders[0], { type: "agentic_widget", widget: "order_type", inline: true, set: { property_type: "commercial" } });
  // Templates' New (GP-707, flow studio_new): the agent picks what to make, and its name, in the picker beside it.
  assert.ok((show.parameters as any).properties.set.properties.make && (show.parameters as any).properties.set.properties.name);
  const picking2 = run(owner, "agentic-flow:studio_new:~u1");
  agentic.pushWidgetRender(picking2, { widget: "make", open: true, set: { make: "Proposal", name: "Roof replacement proposal" } });
  assert.deepEqual(picking2.renders[0], { type: "agentic_widget", widget: "make", open: true, set: { make: "Proposal", name: "Roof replacement proposal" } });

  // From the global assistant: the flow opens over the page, about a project, a contact or neither.
  const start = agentic.agenticFlowTools.find((tool) => tool.name === "agentic_flow_start")!;
  assert.notEqual(start.gate!(run(owner, String(carried.thread.subject_id))), true);
  const global = run(owner, "");
  assert.equal(start.gate!(global), true);
  await start.execute(global, { flow: "order_it", project_id: "project_smith" }, "g1");
  assert.deepEqual(global.renders, [{ type: "agentic_flow_open", flow: "order_it", title: "Order a measurement report", project_id: "project_smith" }]);
  const anywhere = run(owner, "");
  await start.execute(anywhere, { flow: "order_it", contact_id: "contact_1" }, "g2");
  assert.deepEqual(anywhere.renders, [{ type: "agentic_flow_open", flow: "order_it", title: "Order a measurement report", contact_id: "contact_1" }]);
  assert.match(JSON.stringify(await start.execute(run(owner, ""), { flow: "strict_it" }, "g3")), /needs a project/);
  assert.match(JSON.stringify(await start.execute(run(owner, ""), { flow: "nothing_here" }, "g4")), /not an agentic flow/);

  // Going on to a named flow (the proposal hands off to the report order).
  const named = run(owner, String(carried.thread.subject_id));
  assert.equal((await agentic.pushNextRender(named, "strict_it"))?.id, "strict_it");
  assert.deepEqual(named.renders, [{ type: "agentic_flow_next", flow: "strict_it" }]);
  assert.equal(await agentic.pushNextRender(run(owner, String(carried.thread.subject_id)), "nothing_here"), null);
});

test("a document flow that ensures a project (GP-512): opened with no document, the project first, then its draft", async () => {
  const owner = person("owner");
  const { saveFlow } = await import("../flows/service.js");
  const agentic = await import("../flows/agentic.js");
  const { getAgentsDatabase } = await import("../agents/storage.js");
  const draft = (agent: Record<string, unknown> = {}): any => ({ schema_version: 2, name: "Generate Thing", kind: "agentic", start: "details", steps: [{ id: "details", title: "Details", blocks: [] }],
    agent: { title: "Generate Thing", instructions: "Make the thing.", subject: "document", ensure: ["project"], opening: [{ content: "What should I know about it?" }], widgets: [{ id: "preview", label: "Document", source: "host" }], ...agent } });
  await saveFlow(owner, { id: "thing_generate", definition: draft(), publish: true });
  await saveFlow(owner, { id: "thing_strict", definition: draft({ ensure: [] }), publish: true });
  agentic.registerAgenticSwitch({ flow: "thing_generate", label: "thing", about: "a test document", document_type: "thing", host: true });
  // A canned answer about the document is never tried before there is one.
  agentic.registerAgenticPresets("thing_generate", async () => ({ content: "About the document." }));

  // No document: the person's own conversation, whose opening asks which project, with the picker the flow did not declare.
  await assert.rejects(agentic.ensureAgenticFlowConversation(owner, "thing_strict", {}), /works on a document/);
  const mine = await agentic.ensureAgenticFlowConversation(owner, "thing_generate", {});
  assert.equal(String(mine.thread.subject_id), "agentic-flow:thing_generate:~owner");
  assert.ok(mine.flow.agent.widgets.some((widget: any) => widget.id === "project_picker" && widget.source === "project_picker"));
  const said = await getAgentsDatabase().prepare("SELECT content, data_json FROM agent_messages WHERE thread_id=? ORDER BY created_at").all(String(mine.thread.id)) as any[];
  assert.equal(said.length, 1);
  assert.match(String(said[0].content), /^Let's make a new thing\. Which project is it for\?/);
  assert.deepEqual(JSON.parse(said[0].data_json).renders, [{ type: "agentic_widget", widget: "project_picker", inline: true }]);
  const prompt = await agentic.agenticFlowConversationContext(owner, String(mine.thread.subject_id));
  assert.match(prompt, /does not have one yet/);
  assert.match(prompt, /it makes the document on it/);
  assert.doesNotMatch(prompt, /This conversation is about the document/);
  const previous = { role: "assistant", content: String(said[0].content), data: { suggested_replies: ["It's a new one"] } };
  assert.equal(await agentic.agenticFlowPresetReply(run(owner, String(mine.thread.subject_id)), "It's a new one", previous), null);

  // The project is picked: the workspace's host makes the draft and carries the conversation on to the document's.
  const platform = await import("../platform/storage.js");
  await platform.upsertDocument(ORG, "projects", { id: "project_thing", data: { title: "Thing roof", address: "3 Oak St, Springfield" } });
  const setProject = agentic.agenticFlowTools.find((tool) => tool.name === "agentic_flow_set_project")!;
  const picking = run(owner, String(mine.thread.subject_id));
  await setProject.execute(picking, { project_id: "project_thing" }, "d1");
  assert.deepEqual(picking.renders, [{ type: "agentic_flow_project", project_id: "project_thing", title: "Thing roof" }]);
  const carried = await agentic.ensureAgenticFlowConversation(owner, "thing_generate", { document_id: "doc_thing_1", continue_thread: String(mine.thread.id) });
  assert.equal(String(carried.thread.id), String(mine.thread.id));
  assert.equal(String(carried.thread.subject_id), "agentic-flow:thing_generate:doc_thing_1");
  // The document's own opening plays on in it.
  const after = await getAgentsDatabase().prepare("SELECT content FROM agent_messages WHERE thread_id=? ORDER BY created_at").all(String(mine.thread.id)) as any[];
  assert.equal(String(after.at(-1).content), "What should I know about it?");
  const aboutDocument = await agentic.agenticFlowConversationContext(owner, String(carried.thread.subject_id));
  assert.match(aboutDocument, /about the document doc_thing_1/);
  assert.doesNotMatch(aboutDocument, /does not have one yet|project_picker/);
  assert.match(JSON.stringify(await setProject.execute(run(owner, String(carried.thread.subject_id)), { project_id: "project_thing" }, "d2")), /already has its project/);
  // Opened from a document as before, it is that document's conversation and never asks for a project.
  const fromDocument = await agentic.ensureAgenticFlowConversation(owner, "thing_generate", { document_id: "doc_thing_2" });
  assert.equal(String(fromDocument.thread.subject_id), "agentic-flow:thing_generate:doc_thing_2");
});

test("the report order answers its own parts at once (GP-364): the next part, no model", async () => {
  const owner = person("owner");
  const { saveFlow } = await import("../flows/service.js");
  await import("../firstmeasure/order-agent.js");
  const parts = ["type", "report", "pins", "addons", "delivery", "notes", "cc", "review", "resume"].map((section) => ({ id: `order_${section}`, label: section, source: "report_order", config: { section } }));
  await saveFlow(owner, { id: "measurement_order", definition: order({ widgets: [{ id: "project_picker", label: "Project", source: "project_picker" }, { id: "order_map", label: "Map", source: "report_order", config: { section: "map" } }, ...parts, { id: "report_status", label: "Report", source: "report_status" }] }), publish: true });
  const agentic = await import("../flows/agentic.js");
  const subject = "agentic-flow:measurement_order:project_smith";
  const turn = (ui: Record<string, string>) => { const value = run(owner, subject); value.input = { ui_context: { flow_id: "measurement_order", ...ui } }; return value; };
  const previous = { role: "assistant", content: "What kind of property is it?", data: {} };

  // The opening asks the property type only while the project has none (GP-380); one it has is said and the order goes on.
  const platform = await import("../platform/storage.js");
  const orders = { ...owner, capabilities: { effectiveByKey: { ...owner.capabilities.effectiveByKey, "firstmeasure.report_orders": true } } };
  const opening = async () => (await agentic.agenticOpeningLines(orders, "measurement_order", { project_id: "project_smith" } as any, [])).map((line: any) => [line.content, line.widgets]);
  assert.deepEqual((await opening())[1], ["What kind of property is it?", ["order_type"]]);
  await platform.upsertDocument(ORG, "projects", { id: "project_smith", data: { title: "Smith roof", address: "1 Main St, Springfield", project_type: "commercial" } });
  assert.deepEqual((await opening())[1], ["Commercial, as before. Place a pin on each building you want measured on the map, then check the box.", ["order_pins"]]);
  await platform.upsertDocument(ORG, "projects", { id: "project_smith", data: { title: "Smith roof", address: "1 Main St, Springfield", project_type: "residential" } });
  orders.capabilities.effectiveByKey["firstmeasure.exteriors"] = true;
  assert.deepEqual((await opening())[1], ["Residential, as before. Do you want a roof report, or a full exterior?", ["order_report"]]);
  await platform.upsertDocument(ORG, "projects", { id: "project_smith", data: { title: "Smith roof", address: "1 Main St, Springfield" } });

  // A tap on a type: the order said what it asks next, and the next part follows as a card.
  const typed = turn({ order_said: "Residential", order_next: "report" });
  assert.match(String((await agentic.agenticFlowPresetReply(typed, "Residential", previous))?.content), /roof report, or a full exterior/);
  assert.deepEqual(typed.renders[0], { type: "agentic_widget", widget: "order_report", inline: true });
  // A part's answers to tap come from the order, in the person's words (GP-378): offered as the reply's suggested replies.
  const pinned = turn({ order_said: "I placed 1 pin.", order_next: "addons", order_replies: "No add-ons\nBoth\nContinue" });
  assert.equal((await agentic.agenticFlowPresetReply(pinned, "I placed 1 pin.", previous))?.content, "Do you want any add-ons?");
  assert.deepEqual(pinned.renders.find((render: any) => render.type === "reply_options")?.suggested_replies, ["No add-ons", "Both", "Continue"]);
  const noted = turn({ order_said: "No notes.", order_next: "cc", order_replies: "No\nContinue" });
  assert.equal((await agentic.agenticFlowPresetReply(noted, "No notes.", previous))?.content, "Do you want to CC anybody else on this report?");
  assert.deepEqual(noted.renders[0], { type: "agentic_widget", widget: "order_cc", inline: true });
  // The review says the price, and that Order opens the checkout when the credit is short.
  const review = turn({ order_said: "No notes.", order_next: "review", order_price: "$7", order_balance: "$0", order_short: "1" });
  assert.match(String((await agentic.agenticFlowPresetReply(review, "No notes.", previous))?.content), /\$7.*You have \$0 in credit, so Order opens the checkout/);
  // Placed: the report's status on the other side.
  const placed = turn({ order_said: "I placed the order: Roof report, $7.", order_next: "placed" });
  assert.match(String((await agentic.agenticFlowPresetReply(placed, "I placed the order: Roof report, $7.", previous))?.content), /that's ordered/);
  assert.deepEqual(placed.renders[0], { type: "agentic_widget", widget: "report_status", open: true });
  // Typed words (not what the part said) go to the model.
  assert.equal(await agentic.agenticFlowPresetReply(turn({ order_said: "Residential", order_next: "report" }), "it's commercial", previous), null);

  // Back from the checkout: asked, then "Yes, place it" places the waiting order (the resume part does, in the browser).
  const back = turn({ order_said: "I topped up my credits.", order_next: "topped_up", order_balance: "$20" });
  assert.match(String((await agentic.agenticFlowPresetReply(back, "I topped up my credits.", previous))?.content), /topped up \(you have \$20\)\. Should I place the order now\?/);
  const asked = { role: "assistant", content: "Should I place the order now?", data: { renders: back.renders } };
  const yes = turn({});
  assert.equal((await agentic.agenticFlowPresetReply(yes, "Yes, place it", asked))?.content, "Placing it now.");
  assert.deepEqual(yes.renders[0], { type: "agentic_widget", widget: "order_resume", set: { place: true } });
});
