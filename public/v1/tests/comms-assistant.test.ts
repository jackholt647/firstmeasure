import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import type { PlatformAuthContext } from "../platform/auth.js";
import { upsertProjectWithContacts } from "./helpers/project-contacts.js";

// GP-748: the assistant's two tools that work on the person's screen in Communications (comms/assistant.ts): a draft
// into the reply box and the calling panel opened. Neither sends or dials; here: what the page is asked to do, and what
// is refused before it is asked. The page's side is tests/comms-renders-browser.test.mjs.
// node --experimental-sqlite --import tsx --test --test-force-exit tests/comms-assistant.test.ts

const orgId = "comms-assistant";
let root = "", mod: typeof import("../comms/assistant.js");
const conv: Record<string, string> = {};
const principal = (userId: string, permissions: Record<string, boolean>, branchId = "default") =>
  ({ orgId, userId, branchId, role: "member", permissions, identity: { email: `${userId}@example.test` }, organization: {}, user: {}, applicationAccess: { management: { enabled: true, permissions: {} } } }) as unknown as PlatformAuthContext;
const rep = () => principal("rep", { make_calls: true, send_comms: true, view_comms: true, view_projects: true, view_contacts: true, view_live_chat: true, send_live_chat: true });
const viewer = () => principal("viewer", { view_comms: true, view_projects: true });
const turn = (ctx: PlatformAuthContext | null = rep()) => ({ orgId, userId: "rep", ctx, input: {}, renders: [] as any[] }) as any;
async function use(name: string, args: Record<string, unknown>, run = turn()) {
  const result = await mod.commsTools.find(tool => tool.name === name)!.execute(run, args as any) as any;
  return { result, renders: mod.commsRenders(run) as any[], run };
}
const write = (args: Record<string, unknown>, run?: any) => use("comms_write_in_reply_box", args, run);
const call = (args: Record<string, unknown>, run?: any) => use("comms_open_call", args, run);
function refused(outcome: { result: any; renders: any[] }, words: RegExp) {
  assert.match(JSON.stringify(outcome.result), words); assert.notEqual(outcome.result.ok, true); assert.deepEqual(outcome.renders, []);
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "comms-assistant-"));
  Object.assign(process.env, {
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: path.join(root, "platform"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"), CRM_STORAGE_ROOT: path.join(root, "crm")
  });
  const storage = await import("../platform/storage.js");
  await import("../platform/capability_defs.js"); await import("../chat/capabilities.js"); await import("../comms/capabilities.js");
  await storage.createOrganization({ id: orgId });
  await enableExpandedPlatformFixture(orgId, { "crm.call_lists": true, "apps.live_chat": true, "comms.sms": true, "comms.email": true });
  await upsertProjectWithContacts(orgId, { id: "smith", data: { title: "Smith roof", branch_id: "default", contacts: [{ id: "c-smith", name: "Ann Smith", phone: "+12145550101", email: "ann@example.test", primary: true }] } });
  await upsertProjectWithContacts(orgId, { id: "nophone", data: { title: "No phone", branch_id: "default", contacts: [{ id: "c-none", name: "Dee None", email: "dee@example.test", primary: true }] } });
  await upsertProjectWithContacts(orgId, { id: "east", data: { title: "East roof", branch_id: "east", contacts: [{ id: "c-east", name: "Cy East", phone: "+12145550103", primary: true }] } });
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  const { createConversationRecord } = await import("../messaging/communications_storage.js");
  for (const [id, project, branch, strategy] of [["text", "smith", "default", "sms"], ["mail", "smith", "default", "email"], ["chat", "", "default", "webchat"], ["east", "east", "east", "sms"]] as const)
    conv[id] = String((await createConversationRecord({ id, organization_id: orgId, branch_id: branch, channel_strategy: strategy, context: { project_id: project } })).id);
  mod = await import("../comms/assistant.js");
});
after(async () => {
  await (await import("../platform/publication/actions.js")).closeActionDatabase();
  await (await import("../messaging/communications_storage.js")).closeCommunicationsDatabase();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStores();
  await rm(root, { recursive: true, force: true });
});

test("a reply goes to the conversation's own reply box, on its own channel, and is only a draft", async () => {
  const text = await write({ conversation_id: conv.text, text: " We can come Tuesday. ", channel: "email", subject: "ignored" });
  assert.equal(text.result.status, "will_be_placed");
  assert.match(text.result.message, /Nothing is sent/);
  assert.deepEqual(text.renders.map(render => [render.type, render.draft]), [["comms_draft", { conversation_id: conv.text, project_id: "smith", channel: "sms", text: "We can come Tuesday." }]]);
  const mail = await write({ conversation_id: conv.mail, text: "Hello", subject: "Your roof" });
  assert.deepEqual(mail.renders[0].draft, { conversation_id: conv.mail, project_id: "smith", channel: "email", text: "Hello", subject: "Your roof" });
  const chat = await write({ conversation_id: conv.chat, text: "Hello" });
  assert.deepEqual(chat.renders[0].draft, { conversation_id: conv.chat, channel: "webchat", text: "Hello" });
  const { listMessageRecords } = await import("../messaging/communications_storage.js");
  for (const id of Object.values(conv)) assert.equal((await listMessageRecords(orgId, { conversation_id: id, limit: 5 })).length, 0, "nothing was sent or stored");
});

test("a second draft in the same reply takes the first one's place", async () => {
  const run = turn();
  await write({ conversation_id: conv.text, text: "One" }, run);
  const { renders } = await write({ conversation_id: conv.text, text: "Two" }, run);
  assert.deepEqual(renders.map(render => render.draft.text), ["Two"]);
});

test("a new message is addressed from what it is about", async () => {
  assert.deepEqual((await write({ channel: "sms", project_id: "smith", text: "Hi" })).renders[0].draft, { to: "+12145550101", project_id: "smith", contact_id: "c-smith", channel: "sms", text: "Hi" });
  assert.deepEqual((await write({ channel: "email", project_id: "smith", text: "Hi", subject: "S" })).renders[0].draft, { to: "ann@example.test", project_id: "smith", contact_id: "c-smith", channel: "email", text: "Hi", subject: "S" });
  assert.equal((await write({ channel: "sms", to: "(214) 555-0199", text: "Hi" })).renders[0].draft.to, "+12145550199");
  refused(await write({ channel: "sms", project_id: "nophone", text: "Hi" }), /no phone number on file/);
  refused(await write({ channel: "email", to: "not an address", text: "Hi" }), /not an email address/);
  refused(await write({ channel: "webchat", text: "Hi" }), /needs its conversation_id/);
  refused(await write({ channel: "sms", text: "Hi" }), /who the message is to/);
  refused(await write({ channel: "sms", to: "+12145550199", text: "x".repeat(1601) }), /too long/);
  refused(await write({ conversation_id: conv.text, text: "  " }), /Write the message/);
});

test("who may: no draft for someone who cannot send, on a channel that is off, or in another branch", async () => {
  refused(await write({ conversation_id: conv.text, text: "Hi" }, turn(viewer())), /cannot send texts/);
  refused(await write({ conversation_id: conv.east, text: "Hi" }), /another branch/);
  const withoutChat = principal("rep", { send_comms: true, view_projects: true });
  refused(await write({ conversation_id: conv.chat, text: "Hi" }, turn(withoutChat)), /cannot send web chat messages/);
  for (const tool of mod.commsTools) assert.equal(tool.gate!(turn(null)), "This needs a person looking at the screen.");
});

test("a call is opened ready to dial, never placed", async () => {
  const opened = await call({ project_id: "smith", purpose: "Book the inspection" });
  assert.equal(opened.result.status, "will_open");
  assert.match(opened.result.message, /You have not called anyone/);
  assert.deepEqual(opened.renders[0].call, { project_id: "smith", contact_id: "c-smith", customer_number: "+12145550101", customer_name: "Ann Smith", purpose: "Book the inspection" });
  assert.equal((await (await import("../comms/calls/storage.js")).listCalls(orgId, {})).total, 0, "no call was made or recorded");
  refused(await call({ project_id: "nophone" }), /no phone number to call/);
  refused(await call({ project_id: "smith" }, turn(viewer())), /cannot make calls/);
});

test("a call from a call list carries its entry; a number that asked not to be called is refused", async () => {
  const context = await import("../platform/publication/context.js"), actions = await import("../platform/publication/actions.js");
  const act = async (action: string, input: Record<string, unknown>) => (await actions.invokeAction(context.userPublicationContext(rep(), { mode: "command", executionKind: "agent" }), { action, target: { scope: "organization", organizationId: orgId } }, input, { idempotencyKey: `${action}-1` })).value as any;
  await act("comms.callList.create", { title: "Follow-ups", subjects: [{ project_id: "smith" }] });
  const entryId = (await act("comms.callList.queue", {})).lists[0].entries[0].entry_id;
  const opened = await call({ entry_id: entryId });
  assert.equal(opened.renders[0].call.entry_id, entryId);
  assert.equal(opened.renders[0].call.customer_number, "+12145550101");
  await (await import("../comms/calls/storage.js")).saveResource(orgId, "suppression", "+12145550101", { reason: "customer_request" });
  refused(await call({ project_id: "smith" }), /asked not to be called/);
  refused(await call({ entry_id: entryId }), /not/i);
});

test("the assistant is told to write only when asked", () => {
  assert.match(mod.commsInstructions, /Write a message only when the person asked/);
  assert.match(mod.commsTools[0]!.description, /Only when they asked/);
});
