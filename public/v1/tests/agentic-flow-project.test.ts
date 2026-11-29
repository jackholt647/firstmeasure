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
  assert.ok(none.some((message: string) => /Only a flow about a project ensures "project"/.test(message)));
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
  assert.deepEqual(showing.renders[0], { type: "agentic_widget", widget: "order_type", open: true, set: { property_type: "commercial" } });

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
