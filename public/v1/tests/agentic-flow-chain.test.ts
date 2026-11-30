import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// Chaining agentic flows (GP-323, docs/architecture/flows.md "Chaining"): `agent.next`, the agentic_flow_next tool and
// its render, the prompt line naming the next flow, and the save checks.
const dir = await mkdtemp(path.join(os.tmpdir(), "agentic-flow-chain-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_agentic_chain";
const person = (userId: string) => ({ orgId: ORG, userId, role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } }) as any;
const run = (ctx: any, subject: string): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
const flow = (name: string, agent: Record<string, unknown> = {}): any => ({ schema_version: 2, name, kind: "agentic", start: "work", steps: [{ id: "work", title: "Do the work", blocks: [] }],
  agent: { title: name, instructions: `Work on ${name}.`, opening: [{ content: `Here is ${name}.` }], widgets: [{ id: "panel", label: "Panel" }], ...agent } });

test("the contract: a flow never goes on to itself, and a next flow that is not agentic is a warning", async () => {
  await import("../src/app.js").catch(() => null);
  const { chainIssue, flowDefinitionSchema } = await import("../flows/contracts.js");
  const setup = flow("Set up", { next: { flow: "make_it", label: "Make the first one" } });
  assert.ok(flowDefinitionSchema.safeParse(setup).success);
  assert.equal(chainIssue("setup_it", setup), "");
  assert.match(chainIssue("make_it", setup), /goes on to itself/);
  const { flowTemplateKind } = await import("../config-library/kinds/flow_template.js");
  const entry = { name: "Set up", description: "", category: "Workflows", sort_order: 1, plays: true, definition: flowDefinitionSchema.parse(setup) } as any;
  assert.deepEqual(flowTemplateKind.validate!(entry, { id: "setup_it", previous: null, registries: {} as any }), []);
  assert.ok(flowTemplateKind.validate!(entry, { id: "make_it", previous: null, registries: {} as any }).some((problem) => /goes on to itself/.test(problem)));

  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Agentic chain" });
  const owner = person("owner");
  const { saveFlow } = await import("../flows/service.js");
  await assert.rejects(saveFlow(owner, { id: "loop", definition: flow("Loop", { next: { flow: "loop" } }) }), /goes on to itself/);
  // Saved before the flow it names: kept, with a warning.
  const early = await saveFlow(owner, { id: "setup_it", definition: setup, publish: true }) as any;
  assert.match(early.warnings[0], /"make_it" is not an agentic flow here yet/);
  await saveFlow(owner, { id: "make_it", definition: flow("Make it", { subject: "document" }), publish: true });
  assert.equal((await saveFlow(owner, { id: "setup_it", definition: setup, publish: true }) as any).warnings, undefined);
});

test("agentic_flow_next: the prompt names the next flow, and the tool pushes its render once", async () => {
  const owner = person("owner");
  const agentic = await import("../flows/agentic.js");
  const { thread } = await agentic.ensureAgenticFlowConversation(owner, "setup_it", {});
  const subject = String(thread.subject_id);
  assert.equal(subject, "agentic-flow:setup_it");
  const prompt = await agentic.agenticFlowConversationContext(owner, subject);
  assert.match(prompt, /When this flow's work is done, call agentic_flow_next to go on to Make the first one/);

  const tool = agentic.agenticFlowTools.find((entry) => entry.name === "agentic_flow_next")!;
  assert.ok(tool);
  // Only in an agentic flow's workspace.
  assert.notEqual(tool.gate!(run(owner, "material-calculations")), true);
  const handing = run(owner, subject);
  assert.equal(tool.gate!(handing), true);
  const result = await tool.execute(handing, {}, "n1") as any;
  assert.deepEqual(result, { ok: true, next_flow: "make_it", title: "Make the first one" });
  await tool.execute(handing, {}, "n2");
  assert.deepEqual(handing.renders, [{ type: "agentic_flow_next", flow: "make_it", label: "Make the first one" }]);

  // A domain's canned answer can push the same render.
  const preset = run(owner, subject);
  assert.equal((await agentic.pushNextRender(preset))?.id, "make_it");
  assert.equal(preset.renders[0].type, "agentic_flow_next");

  // The last flow of the chain has no next: no prompt line, and the tool says to finish there.
  const last = await agentic.ensureAgenticFlowConversation(owner, "make_it", { document_id: "doc_chain_1" });
  const lastSubject = String(last.thread.subject_id);
  assert.doesNotMatch(await agentic.agenticFlowConversationContext(owner, lastSubject), /agentic_flow_next/);
  const ending = run(owner, lastSubject);
  assert.match(JSON.stringify(await tool.execute(ending, {}, "n3")), /does not go on to another flow/);
  assert.deepEqual(ending.renders, []);
  assert.equal(await agentic.pushNextRender(run(owner, "material-calculations")), null);

  // A next flow that is not (or no longer) agentic is never offered.
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: "make_it", definition: { ...flow("Make it"), kind: "workflow", agent: undefined }, publish: true });
  assert.doesNotMatch(await agentic.agenticFlowConversationContext(owner, subject), /agentic_flow_next/);
  assert.equal(await agentic.pushNextRender(run(owner, subject)), null);
});

test("two chats chained into the same flow and record never meet (GP-377): each keeps its own conversation", async () => {
  const owner = person("owner");
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: "propose_it", definition: flow("Propose it", { subject: "document" }), publish: true });
  await saveFlow(owner, { id: "order_it", definition: flow("Order it", { subject: "project", widgets: [{ id: "panel", label: "Panel" }, { id: "kind", label: "Kind", source: "step", step: "work" }] }), publish: true });
  const agentic = await import("../flows/agentic.js");
  const { appendAgentMessage } = await import("../agents/storage.js");
  const say = (thread: any, content: string) => appendAgentMessage("assistant", ORG, String(thread.id), { role: "user", content });
  await (await import("../platform/storage.js")).upsertDocument(ORG, "projects", { id: "project_p", data: { title: "P roof", address: "1 Main St" } });

  // The first proposal orders its report: its chat goes on as the project's report order, which someone writes in.
  const first = (await agentic.ensureAgenticFlowConversation(owner, "propose_it", { document_id: "doc_first" })).thread;
  await say(first, "Order a report");
  const firstOrder = await agentic.ensureAgenticFlowConversation(owner, "order_it", { project_id: "project_p", continue_thread: String(first.id) });
  assert.equal(String(firstOrder.thread.id), String(first.id));
  assert.equal(String(firstOrder.thread.subject_id), "agentic-flow:order_it:project_p");
  await say(first, "Residential");

  // A second proposal on the same project orders its report: it stays in its own chat, never the first one's.
  const second = (await agentic.ensureAgenticFlowConversation(owner, "propose_it", { document_id: "doc_second" })).thread;
  await say(second, "Order a report");
  const secondOrder = await agentic.ensureAgenticFlowConversation(owner, "order_it", { project_id: "project_p", continue_thread: String(second.id) });
  assert.equal(String(secondOrder.thread.id), String(second.id));
  const own = String(secondOrder.thread.subject_id);
  assert.equal(own, `agentic-flow:order_it:project_p@${second.id}`);
  assert.deepEqual(agentic.parseAgenticSubject(own), { flowId: "order_it", record: "project_p", chain: String(second.id) });
  assert.match(await agentic.agenticFlowConversationContext(owner, own), /about the project project_p/);
  // Its run (the order's answers) is its own, not the first chat's.
  assert.ok(secondOrder.run && firstOrder.run);
  assert.notEqual(secondOrder.run!.id, firstOrder.run!.id);

  // Read again in the chat (the workspace names it): the same one. Opened about the project alone: the project's.
  assert.equal(String((await agentic.ensureAgenticFlowConversation(owner, "order_it", { project_id: "project_p", continue_thread: String(second.id) })).thread.id), String(second.id));
  assert.equal(String((await agentic.ensureAgenticFlowConversation(owner, "order_it", { project_id: "project_p" })).thread.id), String(first.id));
  // The first chat read again in its workspace is still its own.
  assert.equal(String((await agentic.ensureAgenticFlowConversation(owner, "order_it", { project_id: "project_p", continue_thread: String(first.id) })).thread.id), String(first.id));

  // Back to its proposal: the chat goes on about its own document.
  const back = await agentic.ensureAgenticFlowConversation(owner, "propose_it", { document_id: "doc_second", continue_thread: String(second.id) });
  assert.equal(String(back.thread.id), String(second.id));
  assert.equal(String(back.thread.subject_id), "agentic-flow:propose_it:doc_second");
  // A third proposal's chat, now that both have written: its own again.
  const third = (await agentic.ensureAgenticFlowConversation(owner, "propose_it", { document_id: "doc_third" })).thread;
  await say(third, "Order a report");
  assert.equal(String((await agentic.ensureAgenticFlowConversation(owner, "order_it", { project_id: "project_p", continue_thread: String(third.id) })).thread.id), String(third.id));
});
