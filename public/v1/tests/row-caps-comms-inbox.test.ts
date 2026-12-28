import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Scaling audit 2026-12-04, finding 8: the inbox read the 50 newest conversations and filtered afterwards,
// so a match behind 50 newer conversations never appeared.

let root = "";
const org = "inbox-caps-org";
const stamp = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "row-caps-comms-"));
  Object.assign(process.env, {
    FIRSTMATE_ENV: "test", NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: path.join(root, "platform"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"),
    CHANNELS_STORAGE_ROOT: path.join(root, "channels"), CALLS_STORAGE_ROOT: path.join(root, "calls")
  });
  const { getCommunicationsDatabase } = await import("../messaging/communications_storage.js");
  const db = getCommunicationsDatabase();
  const conversation = async (id: string, minute: number, branch: string, strategy: string) => {
    await db.prepare(`INSERT INTO communication_conversations (id, organization_id, branch_id, status, channel_strategy, last_message_at, created_at, updated_at)
      VALUES (?, ?, ?, 'open', ?, ?, ?, ?)`).run(id, org, branch, strategy, stamp(minute), stamp(minute), stamp(minute));
  };
  const message = async (conversationId: string, minute: number, channel: string, direction = "inbound") => {
    await db.prepare(`INSERT INTO communication_messages (id, organization_id, conversation_id, direction, channel, status, text_body, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'received', 'hello', ?, ?)`).run(`m-${conversationId}-${minute}`, org, conversationId, direction, channel, stamp(minute), stamp(minute));
  };
  const flow = (id: string, status: string, snoozedUntil: string, updatedMinute: number, kind = "conversation") =>
    db.prepare("INSERT INTO customer_communication_workflow VALUES(?,?,?,?,?,?,?,?)").run(org, kind, id, "", status, snoozedUntil, 1, stamp(updatedMinute));

  // Old matches, each older than everything below.
  for (let index = 0; index < 5; index += 1) {
    const id = `old-sms-${index}`;
    await conversation(id, index, "north", "omnichannel");
    await message(id, index, "sms");
  }
  await conversation("old-closed", 10, "north", "email");
  await message("old-closed", 10, "email");
  await flow("old-closed", "closed", "", 11);
  await conversation("old-snoozed", 12, "north", "email");
  await message("old-snoozed", 12, "email");
  await flow("old-snoozed", "open", "2999-01-01T00:00:00.000Z", 13);
  // Closed, then the customer wrote again: the newer inbound message reopens it.
  await conversation("old-reopened", 14, "north", "email");
  await flow("old-reopened", "closed", "", 14);
  await message("old-reopened", 15, "email");
  // A conversation with no message and no single channel is not an inbox row.
  await conversation("no-channel", 16, "north", "omnichannel");

  // 120 newer email conversations in another branch: more than the old 50 cap, and more than one page.
  for (let index = 0; index < 120; index += 1) {
    const id = `new-email-${String(index).padStart(3, "0")}`;
    await conversation(id, 100 + index, "south", "email");
    await message(id, 100 + index, "email");
  }
  // Calls: 60 newer open ones, then older ones that are closed or snoozed.
  const call = (id: string, minute: number, wrapUp = "") => db.prepare(`INSERT INTO customer_calls (id, organization_id, branch_id, mode, direction, state,
      customer_number, customer_name, created_at, updated_at, wrap_up_state, metadata_json) VALUES (?, ?, 'north', 'voice', 'outbound', 'ended', '+15550100', 'Pat', ?, ?, ?, '{}')`)
    .run(id, org, stamp(minute), stamp(minute), wrapUp);
  for (let index = 0; index < 60; index += 1) await call(`new-call-${String(index).padStart(2, "0")}`, 300 + index);
  await call("old-call-saved", 20, "saved");
  await call("old-call-closed", 21);
  await flow("old-call-closed", "closed", "", 22, "call");
});

after(async () => {
  const { closeCommunicationsDatabase } = await import("../messaging/communications_storage.js");
  await closeCommunicationsDatabase();
  if (root) await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

test("the old read path could not see matches behind 50 newer conversations", async () => {
  const { listConversationRecords } = await import("../messaging/communications_storage.js");
  const newest = await listConversationRecords(org, {});
  assert.equal(newest.length, 50);
  assert.ok(newest.every((conversation) => String(conversation.id).startsWith("new-email-")), "the capped read holds none of the older matches");
});

test("inbox filters reach conversations beyond the newest 50", async () => {
  const { orgCommsInbox } = await import("../comms/service.js");
  const ids = async (options: Record<string, unknown>) => (await orgCommsInbox(org, options)).map((row) => String(row.id));

  assert.deepEqual(await ids({ channel: "sms" }), ["old-sms-4", "old-sms-3", "old-sms-2", "old-sms-1", "old-sms-0"]);
  assert.deepEqual(await ids({ channel: "email", branch_id: "north" }), ["old-reopened", "old-closed"]);
  assert.deepEqual(await ids({ channel: "email", status: "closed" }), ["old-closed"]);
  assert.deepEqual(await ids({ channel: "email", snoozed: true }), ["old-snoozed"]);
  assert.deepEqual(await ids({ status: "closed" }), ["old-call-closed", "old-call-saved", "old-closed"]);
  const open = await orgCommsInbox(org, { channel: "email", branch_id: "north", status: "open" });
  assert.deepEqual(open.map((row) => row.id), ["old-reopened"]);
  assert.equal(open[0]?.status, "open", "a newer inbound message reopens a closed conversation");
  assert.ok(!(await ids({ limit: 250 })).includes("no-channel"));
});

test("inbox pages cover every match exactly once across conversations and calls", async () => {
  const { orgCommsInboxPage } = await import("../comms/service.js");
  const seen: string[] = [];
  let before: string | undefined;
  let pages = 0;
  do {
    const page = await orgCommsInboxPage(org, { limit: 40, before });
    assert.ok(page.conversations.length <= 40);
    seen.push(...page.conversations.map((row) => String(row.id)));
    before = page.next_cursor || undefined;
    pages += 1;
  } while (before && pages < 20);
  // 120 email + 5 sms + reopened + closed + 62 calls; the snoozed and the channel-less conversation are left out.
  assert.equal(seen.length, 189);
  assert.equal(new Set(seen).size, 189);
  assert.ok(!seen.includes("old-snoozed") && !seen.includes("no-channel"));
  assert.equal(pages, 5);
  assert.equal(seen[0], "new-call-59");
  assert.equal(seen.at(-1), "old-sms-0");
  await assert.rejects(orgCommsInboxPage(org, { before: "not-a-cursor" }), /no longer valid/);
});

// GP-745: a view of the inbox is these filters over the same read, applied before the limit like the rest.
test("a view narrows the inbox to a project, an owner, who had the last word and missed calls", async () => {
  const { getCommunicationsDatabase } = await import("../messaging/communications_storage.js");
  const { orgCommsInboxPage } = await import("../comms/service.js");
  const db = getCommunicationsDatabase();
  const scope = "inbox-views-org";
  const add = async (id: string, minute: number, project: string, direction: string, owner = "") => {
    await db.prepare(`INSERT INTO communication_conversations (id, organization_id, branch_id, project_id, status, channel_strategy, last_message_at, created_at, updated_at)
      VALUES (?, ?, 'default', ?, 'open', 'sms', ?, ?, ?)`).run(id, scope, project, stamp(minute), stamp(minute), stamp(minute));
    await db.prepare(`INSERT INTO communication_messages (id, organization_id, conversation_id, direction, channel, status, text_body, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'sms', 'received', 'hello', ?, ?)`).run(`m-${id}`, scope, id, direction, stamp(minute), stamp(minute));
    if (owner) await db.prepare("INSERT INTO customer_communication_workflow VALUES(?,?,?,?,?,?,?,?)").run(scope, "conversation", id, owner, "open", "", 1, stamp(minute + 1));
  };
  await add("a-waiting", 1, "p1", "inbound");
  await add("a-answered", 2, "p1", "outbound", "u1");
  await add("b-mine", 3, "p2", "inbound", "u1");
  const ids = async (options: Record<string, unknown>) => (await orgCommsInboxPage(scope, options)).conversations.map((row) => row.id);
  assert.deepEqual(await ids({ project_id: "p1" }), ["a-answered", "a-waiting"]);
  assert.deepEqual(await ids({ needs_reply: true }), ["b-mine", "a-waiting"]);
  assert.deepEqual(await ids({ owner_user_id: "u1" }), ["b-mine", "a-answered"]);
  assert.deepEqual(await ids({ owner_user_id: "none", needs_reply: true }), ["a-waiting"]);
  assert.deepEqual(await ids({ missed: true }), [], "conversations are not missed calls");
});
