import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// Rolling an agentic flow's conversation back to a message (GP-466, docs/architecture/flows.md "Dev mode"): the message
// becomes the last one, the conversation's flow run goes back to where it was then, and only for the development tools
// audience in development.
const dir = await mkdtemp(path.join(os.tmpdir(), "agentic-flow-rollback-"));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite",
  PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), INTERNAL_STORAGE_ROOT: path.join(dir, "internal"), PLATFORM_HEARTBEAT_DISABLED: "1"
});
after(async () => {
  (await import("../config-library/library.js")).stopLibrarySync?.();
  const { closePlatformFixtureStores } = await import("./helpers/platform-fixture.js");
  await closePlatformFixtureStores();
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

const ORG = "org_agentic_rollback", OTHER = "org_agentic_rollback_customer", FLOW = "rollback_intake";
const person = (orgId: string, userId: string) => ({ orgId, userId, role: "owner", permissions: { "*": true }, branchId: "default", identity: { email: `${userId}@example.test` },
  capabilities: { effectiveByKey: { "apps.assistant": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } }) as any;
const flow = () => ({
  name: "Roof intake", kind: "agentic", start: "roof",
  steps: [
    { id: "roof", title: "Roof type", next: "notes", blocks: [{ id: "kind", kind: "choice", key: "roof_kind", label: "What do you mostly put on?", options: [{ id: "shingle", label: "Shingles" }, { id: "metal", label: "Metal" }] }] },
    { id: "notes", title: "Anything else", blocks: [{ id: "n", kind: "ask", key: "notes", label: "Anything else we should know?" }] }
  ],
  agent: { title: "Roof intake", instructions: "Learn the roofs it does.", subject: "none", opening: [{ content: "Hi! A few questions." }], widgets: [{ id: "roof_step", label: "Roof type", source: "step", step: "roof" }] }
});
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

test("GP-466: rolling back to a message drops the later ones and takes the run back to that point", async () => {
  await import("../src/app.js").catch(() => null);
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Rollback sandbox", metadata: { sandbox_test_org: true, sandbox_instance_id: "inst_rollback" } });
  await platform.createOrganization({ id: OTHER, name: "A customer" });
  const { saveFlow, advanceRun } = await import("../flows/service.js");
  const { readRun } = await import("../flows/storage.js");
  const agentic = await import("../flows/agentic.js");
  const editor = await import("../flows/agentic-editor.js");
  const { appendAgentMessage, listAgentMessages } = await import("../agents/storage.js");
  const dev = person(ORG, "dev");
  await saveFlow(dev, { id: FLOW, definition: flow(), publish: true });

  const opened = await agentic.ensureAgenticFlowConversation(dev, FLOW, {}) as any;
  const threadId = String(opened.thread.id), runId = String(opened.run.id);
  const say = async (role: string, content: string) => { await pause(); const message = await appendAgentMessage("assistant", ORG, threadId, { role, content }) as any; await pause(); return message; };
  const asked = await say("assistant", "What do you mostly put on?");
  await advanceRun(dev, runId, { step_id: "roof", answers: { roof_kind: "metal" } });
  await say("user", "Metal");
  const second = await say("assistant", "Anything else?");
  await advanceRun(dev, runId, { step_id: "notes", answers: { notes: "Steep roofs" } });
  await say("user", "Steep roofs");
  await say("assistant", "Thanks!");

  // Back to the second question: "Steep roofs" and the thanks go, and the notes answer with them.
  let result = await editor.rollbackAgenticConversation(dev, FLOW, { thread_id: threadId, message_id: second.id }) as any;
  assert.equal(result.dropped, 2);
  assert.equal(result.run.step_id, "notes");
  let messages = await listAgentMessages("assistant", ORG, threadId);
  assert.equal((messages.at(-1) as any).id, second.id, "the message is the last one");
  let run = await readRun(ORG, runId);
  assert.deepEqual([run!.step_id, run!.answers], ["notes", { roof_kind: "metal" }]);

  // Answered another way, then back to the first question: the roof answer goes too.
  await advanceRun(dev, runId, { step_id: "notes", answers: { notes: "Flat roofs" } });
  await say("user", "Flat roofs");
  result = await editor.rollbackAgenticConversation(dev, FLOW, { thread_id: threadId, message_id: asked.id }) as any;
  assert.equal(result.dropped, 3);
  run = await readRun(ORG, runId);
  assert.deepEqual([run!.step_id, run!.answers], ["roof", {}]);
  messages = await listAgentMessages("assistant", ORG, threadId);
  assert.deepEqual(messages.map((message: any) => message.content), ["Hi! A few questions.", "What do you mostly put on?"]);

  // The last message: nothing to do.
  assert.equal((await editor.rollbackAgenticConversation(dev, FLOW, { thread_id: threadId, message_id: asked.id }) as any).dropped, 0);
  // A message of another conversation, or another flow's route: not found.
  await assert.rejects(editor.rollbackAgenticConversation(dev, FLOW, { thread_id: threadId, message_id: "agent_message_nowhere" }), /not in the conversation/);
  await assert.rejects(editor.rollbackAgenticConversation(dev, "other_flow", { thread_id: threadId, message_id: asked.id }), /was not found/);

  // A hand-off to another flow among the later messages: refused, and nothing is dropped.
  await say("user", "Order a report");
  await pause();
  await appendAgentMessage("assistant", ORG, threadId, { role: "assistant", content: "Going on.", data: { renders: [{ type: "agentic_flow_next", flow: "measurement_order" }] } });
  await assert.rejects(editor.rollbackAgenticConversation(dev, FLOW, { thread_id: threadId, message_id: asked.id }), /went on into another flow/);
  assert.equal((await listAgentMessages("assistant", ORG, threadId)).length, 4);

  // Outside the development tools audience: refused.
  await assert.rejects(editor.rollbackAgenticConversation(person(OTHER, "owner"), FLOW, { thread_id: threadId, message_id: asked.id }), /development tools audience/);
});
