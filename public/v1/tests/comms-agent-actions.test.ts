import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import type { PlatformAuthContext } from "../platform/auth.js";
import { upsertProjectWithContacts } from "./helpers/project-contacts.js";

// GP-748: what an agent can do in Communications as published actions: conversations (assign, snooze, resolve...),
// call lists, a call logged from the person's own phone and web chats. Each goes through the existing writer, as the
// person; here: who may, what the schemas refuse, and what each one changes.
// node --experimental-sqlite --import tsx --test --test-force-exit tests/comms-agent-actions.test.ts

const orgId = "comms-agent-actions";
let root = "";
let actions: typeof import("../platform/publication/actions.js"), context: typeof import("../platform/publication/context.js");
let storage: typeof import("../platform/storage.js"), calls: typeof import("../comms/calls/storage.js"), lists: typeof import("../comms/lists.js");

const principal = (userId: string, permissions: Record<string, boolean>, branchId = "default") =>
  ({ orgId, userId, branchId, role: "member", permissions, identity: { email: `${userId}@example.test` }, organization: {}, user: {}, applicationAccess: { management: { enabled: true, permissions: {} } } }) as unknown as PlatformAuthContext;
const manager = () => principal("manager", { "*": true });
const rep = (userId = "rep") => principal(userId, { make_calls: true, send_comms: true, view_comms: true, view_projects: true, view_contacts: true });
const viewer = () => principal("viewer", { view_comms: true });
const conv: Record<string, string> = {};
let runs = 0;
async function run(auth: PlatformAuthContext, action: string, input: Record<string, unknown> = {}, key = `run-${++runs}`) {
  const ctx = context.userPublicationContext(auth, { mode: "command", executionKind: "agent" });
  return (await actions.invokeAction(ctx, { action, target: { scope: "organization", organizationId: orgId } }, input, { idempotencyKey: key })).value as any;
}
const refused = (code: string) => (error: any) => { assert.equal(error.code, code, `${error.code}: ${error.message}`); return true; };

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "comms-agent-actions-"));
  Object.assign(process.env, {
    NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: path.join(root, "platform"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"), CRM_STORAGE_ROOT: path.join(root, "crm")
  });
  storage = await import("../platform/storage.js");
  await import("../platform/capability_defs.js"); await import("../chat/capabilities.js"); await import("../comms/capabilities.js");
  await storage.createOrganization({ id: orgId });
  for (const [id, level] of [["manager", "owner"], ["rep", "member"], ["other", "member"], ["viewer", "member"]] as const) {
    const identity = await storage.createIdentity({ email: `${id}@example.test`, name: id });
    await storage.addIdentityMembership(String(identity.id), orgId, id, level);
    await storage.upsertDocument(orgId, "users", { id, data: { identity_id: identity.id, name: id, status: "active", org_permissions: { level, items: {} } } });
  }
  await enableExpandedPlatformFixture(orgId, { "crm.call_lists": true, "apps.live_chat": true });
  await upsertProjectWithContacts(orgId, { id: "smith", data: { title: "Smith roof", branch_id: "default", contacts: [{ id: "c-smith", name: "Ann Smith", phone: "+12145550101", primary: true }] } });
  await upsertProjectWithContacts(orgId, { id: "jones", data: { title: "Jones roof", branch_id: "default", contacts: [{ id: "c-jones", name: "Bo Jones", phone: "+12145550102", primary: true }] } });
  await upsertProjectWithContacts(orgId, { id: "east", data: { title: "East roof", branch_id: "east", contacts: [{ id: "c-east", name: "Cy East", phone: "+12145550103", primary: true }] } });
  actions = await import("../platform/publication/actions.js"); context = await import("../platform/publication/context.js");
  calls = await import("../comms/calls/storage.js"); lists = await import("../comms/lists.js");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  const { createConversationRecord } = await import("../messaging/communications_storage.js");
  for (const [id, project, branch, strategy] of [["conv-a", "smith", "default", "sms"], ["conv-b", "jones", "default", "email"], ["conv-east", "east", "east", "sms"], ["conv-chat", "", "default", "webchat"]] as const)
    conv[id] = String((await createConversationRecord({ id, organization_id: orgId, branch_id: branch, channel_strategy: strategy, context: { project_id: project } })).id);
});
after(async () => {
  await actions.closeActionDatabase();
  await (await import("../messaging/communications_storage.js")).closeCommunicationsDatabase();
  await closePlatformFixtureStores();
  await (await import("../platform/sql_store.js")).closeSqlStores();
  await rm(root, { recursive: true, force: true });
});

const IDS = ["comms.conversation.assign", "comms.conversation.unassign", "comms.conversation.resolve", "comms.conversation.reopen", "comms.conversation.snooze", "comms.conversation.unsnooze", "comms.conversation.markRead",
  "comms.callList.queue", "comms.callList.create", "comms.callList.rename", "comms.callList.add", "comms.callList.remove", "comms.callList.reschedule", "comms.call.log", "chat.conversation.read", "chat.conversation.close"];

test("every action is published for the API and agents, with a permission, and none of them sends or dials", async () => {
  const { publishedActionPermission } = await import("../platform/publication/permission-bundles.js");
  const { actionExposure } = await import("../platform/publication/exposure.js");
  for (const id of IDS) {
    const action = actions.describeAction(id)!;
    assert.ok(action, id);
    assert.deepEqual([...action.executionKinds].sort(), ["agent", "api"], id);
    assert.notEqual(action.effect, "external", id);
    assert.ok(publishedActionPermission(id), id);
    assert.deepEqual(action.policy.permissions, [publishedActionPermission(id)], id);
    assert.equal(actionExposure("client", action).level, "open", id);
    assert.equal((action.inputSchema as any).additionalProperties, false, id);
  }
  assert.equal(publishedActionPermission("comms.project.sendSms"), "send_communications", "sending keeps its own permission");
});

test("conversations: assign, snooze, resolve and reopen, without the agent naming a revision", async () => {
  const { workflow } = await import("../comms/calls/activity.js");
  assert.equal((await run(rep(), "comms.conversation.assign", { conversation_id: conv["conv-a"], owner_user_id: "rep" })).owner_user_id, "rep");
  const until = new Date(Date.now() + 86_400_000).toISOString();
  assert.equal((await run(rep(), "comms.conversation.snooze", { conversation_id: conv["conv-a"], until })).snoozed_until, until);
  assert.equal((await run(rep(), "comms.conversation.unsnooze", { conversation_id: conv["conv-a"] })).snoozed_until, "");
  assert.equal((await run(rep(), "comms.conversation.resolve", { conversation_id: conv["conv-a"] })).status, "closed");
  assert.equal((await run(rep(), "comms.conversation.reopen", { conversation_id: conv["conv-a"] })).status, "open");
  assert.equal((await run(rep(), "comms.conversation.unassign", { conversation_id: conv["conv-a"] })).owner_user_id, "");
  assert.equal((await workflow(orgId, "conversation", conv["conv-a"]!)).revision, 6);
  await run(viewerWithWrite(), "comms.conversation.markRead", { conversation_id: conv["conv-b"] });
  assert.equal((await workflow(orgId, "conversation", conv["conv-b"]!)).revision, 0, "reading changes nothing for anyone else");
});
const viewerWithWrite = () => principal("other", { send_comms: true, view_comms: true });

test("conversations: who may change them is what the inbox already says", async () => {
  await assert.rejects(run(viewer(), "comms.conversation.resolve", { conversation_id: conv["conv-a"] }), refused("publication_permission_denied"));
  await assert.rejects(run(rep(), "comms.conversation.assign", { conversation_id: conv["conv-a"], owner_user_id: "other" }), refused("assignment_forbidden"));
  await assert.rejects(run(rep(), "comms.conversation.resolve", { conversation_id: conv["conv-east"] }), refused("conversation_branch_forbidden"));
  await run(manager(), "comms.conversation.assign", { conversation_id: conv["conv-b"], owner_user_id: "other" });
  await assert.rejects(run(rep(), "comms.conversation.resolve", { conversation_id: conv["conv-b"] }), refused("conversation_owner_required"));
  await assert.rejects(run(rep(), "comms.conversation.resolve", { conversation_id: conv["conv-chat"] }), refused("conversation_is_web_chat"));
  await assert.rejects(run(rep(), "comms.conversation.snooze", { conversation_id: conv["conv-a"], until: "2020-01-01T09:00:00Z" }), refused("snooze_date_invalid"));
  await assert.rejects(run(rep(), "comms.conversation.assign", { conversation_id: conv["conv-a"] }));
  await assert.rejects(run(rep(), "comms.conversation.resolve", { conversation_id: conv["conv-a"], revision: 3 }));
});

test("call lists: made, filled, renamed, rescheduled, read in calling order and emptied", async () => {
  const made = await run(rep(), "comms.callList.create", { title: "New leads", subjects: [{ project_id: "smith" }, { project_id: "missing" }] }, "make-list");
  assert.deepEqual([made.added, made.left_out, made.list.title, made.list.list_kind, made.list.assigned_user_ids], [1, 1, "New leads", "call", ["rep"]]);
  const again = await run(rep(), "comms.callList.create", { title: "New leads", subjects: [{ project_id: "smith" }, { project_id: "missing" }] }, "make-list");
  assert.equal(again.list.key, made.list.key, "the same request twice is one list");
  const key = made.list.key;
  assert.equal((await run(rep(), "comms.callList.add", { list_key: key, subjects: [{ project_id: "jones" }, { project_id: "smith" }] })).added, 1);
  const queue = async (auth = rep()) => (await run(auth, "comms.callList.queue", { list_key: key })).lists[0];
  let list = await queue();
  assert.deepEqual([list.pending, list.ready, list.entries.map((e: any) => e.name).sort()], [2, 2, ["Ann Smith", "Bo Jones"]]);
  const smith = list.entries.find((e: any) => e.project_id === "smith"), jones = list.entries.find((e: any) => e.project_id === "jones");
  assert.equal(smith.phone, "+12145550101");
  const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
  assert.equal((await run(rep(), "comms.callList.reschedule", { list_key: key, entry_id: smith.entry_id, due_at: later })).due_at, later);
  list = await queue();
  assert.deepEqual([list.entries[0].project_id, list.ready, list.entries[1].blocked_reason], ["jones", 1, "Not due yet"]);
  assert.equal((await run(rep(), "comms.callList.rename", { list_key: key, title: "Leads this week" })).list.title, "Leads this week");
  assert.equal((await run(rep(), "comms.callList.remove", { list_key: key, entry_id: jones.entry_id })).removed, 1);
  await assert.rejects(run(rep(), "comms.callList.remove", { list_key: key, entry_id: jones.entry_id }), refused("call_list_entry_not_found"));
  assert.equal((await queue()).pending, 1);

  // Someone else's own list does not exist for them; a manager may change it; only its maker or a manager renames it.
  await assert.rejects(run(rep("other"), "comms.callList.queue", { list_key: key }), refused("list_not_found"));
  await assert.rejects(run(rep("other"), "comms.callList.add", { list_key: key, subjects: [{ project_id: "jones" }] }), refused("list_not_found"));
  await run(manager(), "comms.callList.rename", { list_key: key, title: "Renamed by a manager" });
  const shared = await run(rep(), "comms.callList.create", { title: "Everyone's", visibility: "everyone" });
  await assert.rejects(run(rep("other"), "comms.callList.rename", { list_key: shared.list.key, title: "Mine" }), refused("list_rename_denied"));
  await assert.rejects(run(rep(), "comms.callList.rename", { list_key: key }), refused("list_change_required"));
  await assert.rejects(run(viewer(), "comms.callList.create", { title: "No" }), refused("publication_permission_denied"));
  const worklist = await lists.createList(rep(), { title: "Worklist", list_kind: "mixed" }).catch(() => null);
  if (worklist) await assert.rejects(run(rep(), "comms.callList.add", { list_key: worklist.list.key, subjects: [{ project_id: "jones" }] }), refused("not_a_call_list"));
});

test("a call made on the person's own phone is logged once, with its outcome, and never dials", async () => {
  const followUp = new Date(Date.now() + 86_400_000).toISOString();
  const logged = await run(rep(), "comms.call.log", { project_id: "smith", outcome: "voicemail", notes: "Left a message about the estimate.", follow_up_at: followUp }, "log-1");
  const call = await calls.readCall(orgId, logged.call_id);
  assert.deepEqual([call.mode, call.direction, call.owner_user_id, call.customer_number, call.customer_name, call.notes], ["external", "outbound", "rep", "+12145550101", "Ann Smith", "Left a message about the estimate."]);
  assert.deepEqual([(call.result as any).disposition, (call.result as any).next_action, (call.result as any).due_at], ["voicemail", "follow_up", followUp]);
  assert.equal((await run(rep(), "comms.call.log", { project_id: "smith", outcome: "voicemail", notes: "Left a message about the estimate.", follow_up_at: followUp }, "log-1")).call_id, logged.call_id);
  assert.equal((await calls.listCalls(orgId, {})).total, 1);
  assert.equal((await run(rep(), "comms.call.log", { customer_number: "+12145550177", customer_name: "Walk-in", direction: "inbound", outcome: "answered" })).customer_number, "+12145550177");

  const before = (await calls.listCalls(orgId, {})).total;
  await assert.rejects(run(rep(), "comms.call.log", { outcome: "answered" }), refused("call_who_required"));
  await assert.rejects(run(rep(), "comms.call.log", { project_id: "smith", outcome: "answered", next: "follow_up" }), refused("follow_up_due_required"));
  await assert.rejects(run(rep(), "comms.call.log", { project_id: "smith", outcome: "answered", follow_up_at: followUp, assigned_user_id: "other" }), refused("assignment_forbidden"));
  await assert.rejects(run(rep(), "comms.call.log", { project_id: "east", outcome: "answered" }), refused("project_branch_forbidden"));
  await assert.rejects(run(rep(), "comms.call.log", { project_id: "smith", outcome: "sold" }));
  await assert.rejects(run(viewer(), "comms.call.log", { project_id: "smith", outcome: "answered" }), refused("publication_permission_denied"));
  assert.equal((await calls.listCalls(orgId, {})).total, before, "a refused log leaves no call behind");
});

test("a waiting AI draft comes with its conversation until it is dismissed or somebody replied", async () => {
  const { createAutoReplyRecord } = await import("../comms/storage.js"), service = await import("../comms/service.js");
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  const pending = async () => (await service.orgConversationDetail(orgId, conv["conv-b"]!) as any).pending_draft;
  assert.equal(await pending(), null);
  await enableExpandedPlatformFixture(orgId, { "crm.call_lists": true, "apps.live_chat": true, "comms.agent": true });
  const draft = (id: string, inbound: string) => createAutoReplyRecord({ id, organization_id: orgId, project_id: "jones", conversation_id: conv["conv-b"], inbound_message_id: inbound, channel: "email", status: "draft", content: { channel: "email", subject: "Re: Estimate", text: "Tuesday works for us.", summary: "internal" } });
  await draft("draft-1", "in-1");
  const shown = await pending();
  assert.deepEqual(Object.keys(shown).sort(), ["created_at", "id", "subject", "text"]);
  assert.deepEqual([shown.id, shown.subject, shown.text], ["draft-1", "Re: Estimate", "Tuesday works for us."]);
  assert.equal((await service.projectEmailThreadDetail(orgId, "jones", conv["conv-b"]!) as any).pending_draft.id, "draft-1");
  assert.equal((await service.orgConversationDetail(orgId, conv["conv-a"]!) as any).pending_draft, null, "another conversation has none");

  const { pendingDraft } = await import("../comms/pending-draft.js");
  const at = (offset: number) => new Date(Date.parse(shown.created_at) + offset).toISOString();
  assert.equal(await pendingDraft(orgId, conv["conv-b"]!, [{ direction: "outbound", created_at: at(1000) }]), null, "somebody already answered");
  assert.ok(await pendingDraft(orgId, conv["conv-b"]!, [{ direction: "outbound", created_at: at(-1000) }, { direction: "inbound", created_at: at(1000) }]));
  await service.dismissAutoReplyDraft(orgId, "jones", "draft-1");
  assert.equal(await pending(), null);
  await draft("draft-2", "in-2");
  await saveCapabilityValues(orgId, { "comms.agent": false });
  assert.equal(await pending(), null, "without the communications AI there is nothing to send a draft with");
});

test("the inbox holds the channels a person may read, and a reply needs its channel to be on", async () => {
  const channels = await import("../comms/channels.js"), { orgCommsInboxPage } = await import("../comms/service.js");
  const { createMessageRecord } = await import("../messaging/communications_storage.js");
  for (const [id, channel] of [["conv-a", "sms"], ["conv-b", "email"], ["conv-chat", "webchat"]] as const)
    await createMessageRecord({ organization_id: orgId, conversation_id: conv[id], channel, direction: "inbound", status: "received", purpose: "customer_care", text_body: "Hello" } as never);
  const seen = async (auth: PlatformAuthContext) => [...new Set((await orgCommsInboxPage(orgId, await channels.readableChannels(auth))).conversations.map((row) => String(row.channel)))].filter((channel) => channel !== "call").sort();
  const chatter = principal("rep", { view_comms: true, view_live_chat: true });
  assert.deepEqual(await seen(chatter), ["email", "sms", "webchat"]);
  assert.deepEqual(await seen(viewer()), ["email", "sms"], "no website chats without their permission");
  await channels.assertCanReadConversation(chatter, { channel: "webchat" });
  await assert.rejects(channels.assertCanReadConversation(viewer(), { channel: "webchat" }), refused("live_chat_access_denied"));
  await assert.rejects(channels.assertCanReply(chatter, { channel: "webchat" }), refused("live_chat_send_denied"));
  await channels.assertCanReply(rep(), { channel: "email" });
  await enableExpandedPlatformFixture(orgId, { "crm.call_lists": true, "apps.live_chat": true, "comms.email": false });
  try {
    assert.deepEqual(await seen(chatter), ["sms", "webchat"], "a channel that is off takes no place on the page");
    await assert.rejects(channels.assertCanReply(rep(), { channel: "email" }), refused("channel_disabled"));
  } finally { await enableExpandedPlatformFixture(orgId, { "crm.call_lists": true, "apps.live_chat": true, "comms.email": true }); }
});

test("GP-745: Communications' settings are the assistant's too: each change is only what was named, by who may make it", async () => {
  await enableExpandedPlatformFixture(orgId, { "crm.call_lists": true, "apps.live_chat": true, "comms.voice": true, "comms.sms": true });
  const read = async () => await run(manager(), "comms.settings.read");
  assert.deepEqual([(await read()).inbox.tell, (await read()).inbox.forward_new_email_to], ["everyone", ""]);
  await assert.rejects(run(viewer(), "comms.settings.read"), refused("publication_permission_denied"));

  // Inbox
  await run(manager(), "comms.settings.inbox.save", { user_ids: ["rep"], forward_new_email_to: "office@example.test" });
  assert.deepEqual((await read()).inbox, { tell: "chosen", user_ids: ["rep"], role_ids: [], forward_new_email_to: "office@example.test" });
  await run(manager(), "comms.settings.inbox.save", { tell: "no_one" });
  assert.deepEqual([(await read()).inbox.tell, (await read()).inbox.forward_new_email_to], ["no_one", "office@example.test"]);
  await run(manager(), "comms.settings.inbox.save", { tell: "everyone", forward_new_email_to: "" });
  assert.deepEqual((await read()).inbox, { tell: "everyone", user_ids: [], role_ids: [], forward_new_email_to: "" });
  await assert.rejects(run(manager(), "comms.settings.inbox.save", { tell: "chosen" }), refused("settings_people_required"));
  await assert.rejects(run(manager(), "comms.settings.inbox.save", {}), refused("settings_empty"));
  await assert.rejects(run(rep(), "comms.settings.inbox.save", { tell: "no_one" }), refused("publication_permission_denied"));

  // Calls: the rest stays as it is
  await run(manager(), "comms.settings.calls.save", { wrap_up_seconds: 45 });
  await run(manager(), "comms.settings.calls.save", { holidays: ["2027-01-01"] });
  const { calls: calling } = await read();
  assert.deepEqual([calling.wrap_up_seconds, calling.holidays], [45, ["2027-01-01"]]);
  await assert.rejects(run(manager(), "comms.settings.calls.save", { provider: "other" }));

  // Website chat
  const title = (await read()).chat.widget?.title;
  await run(manager(), "comms.settings.chat.save", { widget: { position: "left" } });
  const { chat } = await read();
  assert.deepEqual([chat.widget.position, chat.widget.title], ["left", title]);

  // Lists and layout
  const list = await run(manager(), "comms.settings.list.save", { title: "Storm follow-ups", user_ids: ["rep"] });
  assert.deepEqual((await read()).lists.filter((one: any) => one.key === list.key).map((one: any) => [one.title, one.status, one.user_ids]), [["Storm follow-ups", "active", ["rep"]]]);
  await run(manager(), "comms.settings.list.save", { key: list.key, shown: false });
  assert.deepEqual((await read()).lists.filter((one: any) => one.key === list.key).map((one: any) => [one.title, one.status]), [["Storm follow-ups", "archived"]]);
  await assert.rejects(run(manager(), "comms.settings.list.save", { key: "nothing" }), refused("list_missing"));
  await run(manager(), "comms.settings.layout.save", { default: "inbox", members: { inbox: "group", lists: "standalone", manager: "hidden" } });
  assert.deepEqual((await read()).layout.members, { inbox: "group", lists: "standalone", manager: "hidden" });
  await assert.rejects(run(manager(), "comms.settings.layout.save", { default: "lists", members: { inbox: "group", lists: "standalone" } }));

  // Do not text
  assert.equal((await run(manager(), "comms.settings.doNotText.add", { phone_number: "(214) 555-0177" })).phone_number, "+12145550177");
  const { readSmsConsent } = await import("../messaging/communications_storage.js");
  assert.equal((await readSmsConsent(orgId, "+12145550177") as any)?.status, "opted_out");
  await assert.rejects(run(rep(), "comms.settings.doNotText.add", { phone_number: "+12145550178" }), refused("publication_permission_denied"));
});

test("GP-745: a project says who is told about it, and automatic replies stay off", async () => {
  const settings = await import("../comms/settings.js");
  const company = await settings.loadCommsSettings(orgId, "default");
  await settings.saveCommsSettings(orgId, "default", { ...company, notifications: { enabled: true, target_user_ids: ["manager"], target_role_ids: [] }, agent: { ...company.agent, auto_response: { ...company.agent.auto_response, enabled: true } } });
  const told = async () => (await settings.resolveProjectCommsSettings(orgId, "default", "smith"));
  assert.deepEqual((await told()).notifications.target_user_ids, ["manager"]);
  await settings.saveProjectCommsOverrides(orgId, "smith", { notifications: { inherit: false, enabled: true, target_user_ids: [], target_role_ids: [] } });
  assert.deepEqual([(await told()).notifications.enabled, (await told()).notifications.target_user_ids], [true, []], "everyone, though the company names somebody");
  await settings.saveProjectCommsOverrides(orgId, "smith", { notifications: { inherit: false, enabled: false } });
  assert.equal((await told()).notifications.enabled, false);
  assert.equal((await told()).agent.auto_response.enabled, false);
});
