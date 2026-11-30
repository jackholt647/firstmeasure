import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// Talking to the agentic flow editor (GP-363, docs/architecture/flows.md "Dev mode"): the shared assistant in the
// editor's conversation changes the flow by path and saves it at once, marked as an in-app tweak; the beginning
// conditions; Restart; development tools audience only.
const dir = await mkdtemp(path.join(os.tmpdir(), "agentic-editor-agent-"));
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

const ORG = "org_agentic_editor", OTHER = "org_agentic_editor_customer", FLOW = "editor_test_flow";
const person = (orgId: string, userId: string) => ({ orgId, userId, role: "owner", permissions: { "*": true }, branchId: "default", identity: { email: `${userId}@example.test` },
  capabilities: { effectiveByKey: { "apps.assistant": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } }) as any;
const run = (ctx: any, subject: string): any => ({ agentId: "assistant", orgId: ctx.orgId, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });

test("GP-363: changes by path, and the in-app tweak mark", async () => {
  await import("../src/app.js").catch(() => null);
  const { applyEditorChanges, markTweak } = await import("../flows/agentic-editor.js");
  const flow = { agent: { opening: [{ content: "Hi" }], widgets: [{ id: "a" }] }, steps: [{ id: "one", agent: { say: ["x"] } }] } as any;
  const changed = applyEditorChanges(flow, [
    { path: "agent.opening.0.content", value: "Hello" },
    { op: "insert", path: "agent.opening.-", value: { content: "Second" } },
    { op: "insert", path: "steps.0.agent.say.0", value: "first" },
    { op: "remove", path: "agent.widgets.0" },
    { path: "agent.next.flow", value: "after" }
  ]) as any;
  assert.deepEqual(changed.agent.opening, [{ content: "Hello" }, { content: "Second" }]);
  assert.deepEqual(changed.steps[0].agent.say, ["first", "x"]);
  assert.deepEqual(changed.agent.widgets, []);
  assert.deepEqual(changed.agent.next, { flow: "after" });
  assert.equal(flow.agent.opening[0].content, "Hi", "the definition given is not changed");
  assert.throws(() => applyEditorChanges(flow, [{ op: "remove", path: "steps.4.agent" }]), /does not exist/);
  assert.throws(() => applyEditorChanges(flow, [{ op: "insert", path: "agent.opening.9", value: {} }]), /not a place/);
  let marked: any = flow;
  for (let index = 0; index < 33; index++) marked = markTweak(marked, { via: "agent", by: "dev@example.test", note: `change ${index}`, saved_to: "organization" });
  assert.equal(marked.metadata.in_app_tweaks.length, 30, "the last 30 are kept");
  assert.equal(marked.metadata.in_app_tweaks.at(-1).note, "change 32");
});

test("GP-363: the editor's agent reads the flow in its prompt, saves a change at once, and only for the development tools audience", async () => {
  await import("../src/app.js").catch(() => null);
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Agentic editor sandbox", metadata: { sandbox_test_org: true, sandbox_instance_id: "inst_editor" } });
  await platform.createOrganization({ id: OTHER, name: "A customer" });
  const entry = JSON.parse(await readFile(new URL("./fixtures/proposal-generate-flow.json", import.meta.url), "utf8"));
  const definition = { ...structuredClone(entry.definition), agent: { ...structuredClone(entry.definition.agent), subject: "none" } };
  const { saveFlow, readFlow } = await import("../flows/service.js");
  const dev = person(ORG, "dev");
  await saveFlow(dev, { id: FLOW, definition, publish: true });
  const editor = await import("../flows/agentic-editor.js");
  const subject = `${editor.EDITOR_SUBJECT}${FLOW}`;

  const context = await editor.agenticEditorContext(dev, subject);
  assert.match(context, /this organization's own copy \(version 1\)/);
  assert.ok(context.includes(JSON.stringify(definition.agent.opening[0].content)), "the definition is in the prompt");
  assert.equal(await editor.agenticEditorContext(dev, "agentic-flow:other"), "", "other conversations get nothing");

  const change = editor.agenticEditorTools.find((tool) => tool.name === "agentic_editor_change")!;
  const turn = run(dev, subject);
  const saved = await change.execute(turn, { changes: [{ path: "agent.opening.0.content", value: JSON.stringify("Shorter opening.") }], note: "Shorter opening" }) as any;
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.saved_to, "organization");
  assert.equal(saved.version, 2);
  const after = await readFlow(ORG, FLOW, { latest: true }) as any;
  assert.equal(after.definition.agent.opening[0].content, "Shorter opening.");
  assert.deepEqual(after.definition.metadata.in_app_tweaks.map((tweak: any) => [tweak.via, tweak.note, tweak.saved_to, tweak.by]), [["agent", "Shorter opening", "organization", "dev@example.test"]]);
  assert.deepEqual(turn.renders, [{ type: "agentic_editor_saved", flow_id: FLOW, saved_to: "organization", version: 2, revision: 0, note: "Shorter opening" }]);

  // The contract refuses what it always refuses, and nothing is saved.
  const refused = await change.execute(run(dev, subject), { changes: [{ path: "agent.open", value: JSON.stringify("nowhere") }], note: "Open on nothing" }) as any;
  assert.equal(refused.ok, false);
  assert.ok(refused.errors.some((line: string) => /nowhere/.test(line)), JSON.stringify(refused));
  assert.equal((await readFlow(ORG, FLOW, { latest: true })).version, 2);

  // Outside the development tools audience (a customer organization), or outside its conversation: refused.
  const customer = person(OTHER, "owner");
  await saveFlow(customer, { id: FLOW, definition, publish: true });
  assert.match(String((await change.execute(run(customer, subject), { changes: [{ path: "agent.title", value: "\"x\"" }], note: "x" }) as any).errors), /development tools audience/);
  assert.match(String((await change.execute(run(dev, `agentic-flow:${FLOW}`), { changes: [{ path: "agent.title", value: "\"x\"" }], note: "x" }) as any).errors), /only in the agentic flow editor/);
  await assert.rejects(editor.agenticEditorContext(customer, subject), /development tools audience/);
  await assert.rejects(editor.ensureEditorConversation(customer, FLOW), /development tools audience/);

  // The shared assistant offers the editor's tools only in the editor's conversation, and a plain reply ends its turn.
  const { requireAgentDefinition } = await import("../agents/registry.js");
  const assistant = requireAgentDefinition("assistant");
  assert.equal(assistant.allowTool!(run(dev, subject), "agentic_editor_change"), true);
  assert.equal(assistant.allowTool!(run(dev, `agentic-flow:${FLOW}`), "agentic_editor_change"), false);
  assert.equal(assistant.loop!.textAnswers!(run(dev, subject)), true);
  assert.equal(typeof assistant.onProgress, "function");

  // The editor's conversation: the person's own, with an intro; a new chat sets the last one aside.
  const first = await editor.ensureEditorConversation(dev, FLOW) as any;
  assert.equal(first.thread.subject_id, subject);
  assert.equal(first.messages.length, 1);
  assert.equal((await editor.ensureEditorConversation(dev, FLOW) as any).thread.id, first.thread.id);
  const fresh = await editor.ensureEditorConversation(dev, FLOW, { fresh: true }) as any;
  assert.notEqual(fresh.thread.id, first.thread.id);
});

test("GP-363: the beginning conditions, and Restart plays the opening again", async () => {
  await import("../src/app.js").catch(() => null);
  const dev = person(ORG, "dev");
  const editor = await import("../flows/agentic-editor.js");
  const beginning = await editor.agenticBeginning(dev, FLOW, {}) as any;
  assert.equal(beginning.where, "organization");
  assert.equal(beginning.subject, "none");
  assert.equal(beginning.opening[0].content, "Shorter opening.");
  assert.equal(beginning.conversation, `agentic-flow:${FLOW}`);
  assert.match(beginning.prompt, /an agentic flow/);

  const agentic = await import("../flows/agentic.js");
  const { appendAgentMessage, listAgentMessages } = await import("../agents/storage.js");
  const opened = await agentic.ensureAgenticFlowConversation(dev, FLOW, {}) as any;
  await appendAgentMessage("assistant", ORG, String(opened.thread.id), { role: "user", content: "Something else" });
  assert.equal((await agentic.ensureAgenticFlowConversation(dev, FLOW, {}) as any).thread.id, opened.thread.id, "a conversation someone wrote in goes on");
  await editor.restartAgenticConversation(dev, FLOW, {});
  const again = await agentic.ensureAgenticFlowConversation(dev, FLOW, {}) as any;
  assert.notEqual(again.thread.id, opened.thread.id);
  const messages = await listAgentMessages("assistant", ORG, String(again.thread.id));
  assert.deepEqual(messages.map((message: any) => message.content), beginning.opening.map((line: any) => line.content), "only the opening, from the beginning");
  assert.equal((await listAgentMessages("assistant", ORG, String(opened.thread.id))).length > 0, true, "the old conversation is kept");
  await assert.rejects(editor.restartAgenticConversation(person("org_agentic_editor_customer", "owner"), FLOW, {}), /development tools audience/);
});
