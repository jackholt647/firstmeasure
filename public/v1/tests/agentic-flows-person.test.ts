// An agentic flow whose conversation is the person's own (GP-680, notification settings in the agentic workspace):
// agent.subject `person` keys one conversation per person, `agentic-flow:<flow>:~<user id>`, never shared.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

const root = await mkdtemp(path.join(os.tmpdir(), "agentic-person-"));
Object.assign(process.env, { NODE_ENV: "test", V1_LOG_LEVEL: "error", PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
// The app first, as it starts (the flow modules' imports are circular otherwise).
before(async () => { await import("../src/app.js").catch(() => null); });
after(async () => { await closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => {}); });

const definition = {
  schema_version: 2, name: "Notifications", kind: "agentic", audience: "staff",
  style: { id: "agentic_workspace", params: { container: "host", chat_side: "left" } },
  start: "configure", steps: [{ id: "configure", title: "Configure", blocks: [], agent: { say: [], instructions: "Help.", widgets: ["notifications"] }, next: null }],
  outcomes: [], entry: {},
  agent: { title: "Notifications", instructions: "Help them set up their own notifications.", open: "notifications",
    opening: [{ content: "Describe a notification you'd like to receive." }],
    widgets: [{ id: "notifications", label: "Notifications", source: "host" }], ensure: [], subject: "person" }
};

test("a person flow keeps one conversation per person", async () => {
  const { agenticSubject, parseAgenticSubject, personalParts } = await import("../flows/agentic.js");
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  const flow = flowDefinitionSchema.parse(definition);
  assert.equal(flow.agent?.subject, "person");
  const mine = agenticSubject(flow, "notifications", {}, "u1");
  assert.equal(mine, "agentic-flow:notifications:~u1");
  assert.notEqual(agenticSubject(flow, "notifications", {}, "u2"), mine);
  // A record passed by the caller never makes it someone else's.
  assert.equal(agenticSubject(flow, "notifications", { project_id: "p1" } as never, "u1"), mine);
  assert.equal(personalParts(parseAgenticSubject(mine)!.record)?.userId, "u1");
  assert.throws(() => agenticSubject(flow, "notifications", {}, ""), /works on a person/);
});

test("a message has its own conversation, so what was asked of one never reaches another (GP-746)", async () => {
  const { agenticAbout, agenticSubject, parseAgenticSubject, personalParts } = await import("../flows/agentic.js");
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  const flow = flowDefinitionSchema.parse(definition), of = (key: string, user = "u1") => agenticSubject(flow, "message_edit", { message_key: key }, user);
  assert.equal(of("appointment_confirmation"), "agentic-flow:message_edit:~u1~appointment_confirmation");
  assert.notEqual(of("cmt_1"), of("cmt_2"));
  assert.notEqual(of("cmt_1", "u2"), of("cmt_1"));
  const record = parseAgenticSubject(of("cmt_1"))!.record;
  assert.equal(personalParts(record)?.userId, "u1");
  assert.deepEqual(agenticAbout(flow, record), { message_key: "cmt_1" });
  assert.throws(() => of("../x"), /not valid/);
});

test("payroll settings: opened again it offers its own suggestions, not a generic line (GP-743)", async () => {
  await import("../payroll/settings-flow.js");
  const { readFile } = await import("node:fs/promises");
  const entry = JSON.parse(await readFile(new URL("./fixtures/payroll-settings-flow.json", import.meta.url), "utf8"));
  const org = "org_payroll_settings_flow", ctx = { orgId: org, userId: "u1", role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true } }, applicationAccess: { management: { enabled: true } } } as any;
  await (await import("../platform/storage.js")).createOrganization({ id: org, name: "Payroll settings" });
  await (await import("../flows/service.js")).saveFlow(ctx, { id: "payroll_settings", definition: entry.definition || entry, publish: true });
  const agentic = await import("../flows/agentic.js"), storage = await import("../agents/storage.js");
  const { thread } = await agentic.ensureAgenticFlowConversation(ctx, "payroll_settings", { reopen: true });
  const id = String(thread.id), opening = (await storage.listAgentMessages("assistant", org, id)).at(-1) as any;
  assert.ok(opening.data.suggested_replies.length, "it opens with suggestions");
  await storage.appendAgentMessage("assistant", org, id, { role: "user", content: "Turn approval off" });
  await storage.appendAgentMessage("assistant", org, id, { role: "assistant", content: "Pay runs no longer need approval." });
  await agentic.ensureAgenticFlowConversation(ctx, "payroll_settings", { reopen: true });
  const again = (await storage.listAgentMessages("assistant", org, id)).at(-1) as any;
  assert.equal(again.data.source, "agentic_flow_reopen");
  assert.equal(again.content, opening.content);
  assert.deepEqual(again.data.suggested_replies, opening.data.suggested_replies);
});

test("a flow that starts over is a new conversation once someone wrote in the last one, which is kept (GP-746)", async () => {
  const org = "org_starts_over", ctx = { orgId: org, userId: "u1", role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true } }, applicationAccess: { management: { enabled: true } } } as never;
  await (await import("../platform/storage.js")).createOrganization({ id: org, name: "New" });
  await (await import("../flows/service.js")).saveFlow(ctx, { id: "studio_new", definition: { ...definition, name: "New", agent: { ...definition.agent, starts_over: true } } as never, publish: true });
  const agentic = await import("../flows/agentic.js"), storage = await import("../agents/storage.js");
  const open = async () => String((await agentic.ensureAgenticFlowConversation(ctx, "studio_new", { reopen: true })).thread.id);
  const first = await open();
  assert.equal(await open(), first, "nobody wrote in it: the same one");
  await storage.appendAgentMessage("assistant", org, first, { role: "user", content: "Make a yard sign" });
  assert.equal(String((await agentic.ensureAgenticFlowConversation(ctx, "studio_new", {})).thread.id), first, "read again, not opened again");
  const second = await open();
  assert.notEqual(second, first);
  assert.equal((await storage.listAgentMessages("assistant", org, second)).length, 1, "only its opening");
  assert.ok((await storage.listAgentMessages("assistant", org, first)).some((message: any) => message.content === "Make a yard sign"));
  // Its conversation goes on in the editor of what was made: said there already, so nothing is asked again; only looked at, it is.
  await (await import("../flows/service.js")).saveFlow(ctx, { id: "made_editor", definition: { ...definition, name: "Editor" } as never, publish: true });
  const carry = async (from: string) => { const at = String((await agentic.ensureAgenticFlowConversation(ctx, "made_editor", { continue_thread: from })).thread.id); assert.equal(at, from); return (await storage.listAgentMessages("assistant", org, at)).map((message: any) => message.role); };
  assert.deepEqual(await carry(first), ["assistant", "user"], "only New's opening and what was asked");
  assert.deepEqual(await carry(second), ["assistant", "assistant"], "New's opening, then the editor's");
  // What a tool made there takes the picker's place; elsewhere nothing is shown.
  const run = { scratch: { threadSubjectId: "agentic-flow:studio_new:~u1" }, renders: [] as any[] } as never as Parameters<typeof agentic.openMadeInTemplates>[0];
  assert.equal(agentic.openMadeInTemplates(run, "page", "page_1", "Warranty", { site: "site_1" }), true);
  assert.deepEqual((run.renders[0] as any).set, { open: "page_1", kind: "page", name: "Warranty", site: "site_1" });
  assert.equal(agentic.openMadeInTemplates({ scratch: { threadSubjectId: "assistant" }, renders: [] } as never, "page", "page_1", "Warranty"), false);
});
