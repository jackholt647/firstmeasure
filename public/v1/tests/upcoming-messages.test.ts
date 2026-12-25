import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const storageRoot = await mkdtemp(path.join(tmpdir(), "upcoming-messages-"));
Object.assign(process.env, {
  NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"),
  CRM_STORAGE_ROOT: path.join(storageRoot, "crm"), WORK_STORAGE_ROOT: path.join(storageRoot, "work"), MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging")
});

const orgId = "upcoming-org";
const { upsertDocument } = await import("../platform/storage.js");
const { createWorkPlan, transitionWorkNode } = await import("../work/service.js");
const { listNodeRecords, readNodeRecord, updateNodeRecord } = await import("../work/storage.js");
const { createMessageRecord } = await import("../messaging/communications_storage.js");
const { upcomingMessages } = await import("../comms/upcoming.js");
const { createFollowUpTodo, todoCall } = await import("../work/followups.js");
const { callListQueue, getCallListDatabase, ensureCallList, removeCallListEntry, upsertCallListEntry } = await import("../comms/call-lists.js");

const ctx = (branchId = "default", permissions: Record<string, boolean> = { view_projects: true, view_all_projects: true, view_comms: true }) =>
  ({ orgId, userId: "u1", branchId, role: "staff", roles: ["staff"], permissions }) as any;
const action = (automation: string, input: Record<string, unknown>) => ({ automation, input });

await (await import("../platform/storage.js")).createOrganization({ id: orgId, name: "Upcoming Roofing" });
await upsertDocument(orgId, "projects", { id: "p1", data: { id: "p1", title: "12 Oak St", branch_id: "default" } });
await (await import("../contacts/records.js")).saveProjectContacts(orgId, "p1", [{ name: "Avery Stone", phone: "+12065550101", primary: true }]);

test("the messages an automation will send are listed with their words and times, until its work ends", async () => {
  await createWorkPlan({
    organization_id: orgId, branch_id: "default", project_id: "p1", source_type: "scope_template", source_id: "s1", source_key: "s1", title: "Sales",
    root_nodes: [{ id: "nurture", title: "Quote reminders", terminology_key: "work.task", actionable: true, sequence: { steps: [
      { id: "now", actions: [action("communications.sendSms.v1", { text: "Sent at once" })] },
      { id: "two_days", wait: { days: 2 }, actions: [action("communications.sendSms.v1", { text: "Any questions about {{project.title}}?" })] },
      { id: "week", wait: { days: 5 }, actions: [action("communications.sendEmail.v1", { subject: "Still interested?", html: "<p>Hello <b>there</b></p>" }), action("work.createTodo.v1", { title: "Not a message" })] }
    ] } }],
    start_immediately: true
  });
  const { messages, total } = await upcomingMessages(ctx());
  assert.deepEqual(messages.map(m => [m.channel, m.text, m.subject, m.source, m.source_title]), [
    ["sms", "Any questions about 12 Oak St?", "", "automation", "Quote reminders"], ["email", "Hello there", "Still interested?", "automation", "Quote reminders"]]);
  assert.equal(total, 2);
  assert.equal(messages[0]!.contact_name, "Avery Stone");
  assert.ok(Math.abs(Date.parse(messages[0]!.due_at) - Date.now() - 2880 * 60_000) < 60_000);
  const node = (await listNodeRecords(orgId, { open_only: true })).find(n => n.title === "Quote reminders")!;
  await transitionWorkNode(orgId, String(node.id), "completed", { reason: "manual" });
  assert.equal((await upcomingMessages(ctx())).messages.length, 0);
});

test("a message somebody timed is listed; one that went or is due is not", async () => {
  const later = new Date(Date.now() + 86_400_000).toISOString();
  await createMessageRecord({ id: "timed", organization_id: orgId, branch_id: "default", channel: "sms", direction: "outbound", context: { project_id: "p1" }, text_body: "See you tomorrow", recipients: [{ name: "Avery", address: "+12065550101" }], scheduled_for: later });
  await createMessageRecord({ id: "sent", organization_id: orgId, branch_id: "default", channel: "sms", direction: "outbound", context: { project_id: "p1" }, status: "sent", text_body: "Gone" });
  const { messages } = await upcomingMessages(ctx());
  assert.deepEqual(messages.map(m => [m.id.startsWith("message:"), m.text, m.contact_name, m.due_at, m.source]), [[true, "See you tomorrow", "Avery", later, "message"]]);
});

test("someone who cannot see the project does not see its messages", async () => {
  assert.equal((await upcomingMessages(ctx("default", {}))).messages.length, 0);
});

test("a follow-up made before the change becomes a call on an ordinary list, once, and a door one a plain to-do", async () => {
  const old = async (id: string, channel: string, due: string) => {
    const { node } = await createFollowUpTodo(orgId, { id, title: id, project_id: "p1", due_at: due, metadata: { follow_up: { channel, phone: "+12065550111", contact_name: "Avery" } } });
    const nodeId = String(node.id);
    await updateNodeRecord(orgId, nodeId, { metadata: { kind: "follow_up", type_tags: ["follow_up"], follow_up: { channel, phone: "+12065550111", contact_name: "Avery", origin: "manual" } } });
    await getCallListDatabase().prepare("DELETE FROM crm_call_list_entries WHERE work_node_id=?").run(nodeId);
    return nodeId;
  };
  await ensureCallList(orgId, { key: "follow_ups", title: "Follow-ups", kind: "follow_up" });
  await getCallListDatabase().prepare("DELETE FROM crm_call_lists WHERE organization_id=? AND list_key='call_backs'").run(orgId);
  await getCallListDatabase().prepare("UPDATE crm_call_lists SET kind='follow_up' WHERE organization_id=? AND list_key='follow_ups'").run(orgId);
  const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString();
  const call = await old("old_call", "call", tomorrow), door = await old("old_door", "door", tomorrow);
  for (let pass = 0; pass < 2; pass++) {
    const queue = await callListQueue(orgId, { user_id: "u1" }) as any;
    assert.equal(queue.columns.some((c: any) => c.key === "follow_ups"), false);
    const tasks = queue.columns.find((c: any) => c.key === "call_backs").tasks;
    assert.deepEqual(tasks.map((t: any) => [t.work_node_id, t.upcoming]), [[call, true]]);
  }
  assert.ok(todoCall(await readNodeRecord(orgId, call)));
  const plain = (await readNodeRecord(orgId, door))!;
  assert.equal(todoCall(plain), null);
  assert.equal((plain.metadata as any).kind, "manual");
  assert.equal(plain.status, "ready");
});

test("an automation taking a lead off its list does not lose a call somebody was promised", async () => {
  await upsertDocument(orgId, "projects", { id: "p2", data: { id: "p2", title: "Promised", branch_id: "default" } });
  await ensureCallList(orgId, { key: "quotes", title: "Quotes" });
  const entry = await upsertCallListEntry(orgId, "quotes", { source_key: "stage:p2", project_id: "p2", name: "Blake", phone: "+12065550122" }) as any;
  const { node } = await createFollowUpTodo(orgId, { title: "Call Blake", project_id: "p2", due_at: new Date(Date.now() - 1000).toISOString(), metadata: { call: { phone: "+12065550122", entry_id: entry.id } } });
  await removeCallListEntry(orgId, { list_key: "quotes", project_id: "p2" });
  const queue = await callListQueue(orgId, { user_id: "u1" }) as any;
  assert.equal(queue.columns.find((c: any) => c.key === "quotes").tasks.length, 0);
  assert.ok(queue.columns.find((c: any) => c.key === "call_backs").tasks.some((t: any) => t.work_node_id === node.id));
});
