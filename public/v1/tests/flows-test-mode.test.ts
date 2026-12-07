import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// Test mode (docs/architecture/edit-mode.md "Test mode", flows.md "Test runs", flows-slots-decisions.md 14a): the
// assistant builds a flow and its button in the person's own edit-mode draft; only they see it; a run from it changes
// nothing; publishing needs their yes and writes the flow version and the button as one changeset.
const dir = await mkdtemp(path.join(os.tmpdir(), "flows-test-mode-"));
// Production data environment on purpose: the assistant's test mode does not depend on edit mode's dev audience.
Object.assign(process.env, { NODE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "production", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), INTERNAL_STORAGE_ROOT: path.join(dir, "internal"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await (await import("../edit-mode/store.js")).closeEditModeStore(); await (await import("../platform/slots/store.js")).closeSlotOverlayStore(); await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_flows_test_mode";
const person = (userId: string, permissions: Record<string, boolean>, name = userId) => ({ orgId: ORG, userId, role: "member", permissions, branchId: "default", identity: { email: `${userId}@sandbox.test` }, user: { name }, organization: { data: { name: "Sandbox" } } }) as any;
const owner = person("owner", { "*": true }, "Olive Owner");
const otherAdmin = person("other", { "*": true }, "Oscar Other");
const player = person("player", { view_projects: true, manage_projects: true });
const SLOT = "project.operations.header.end";

const run = (ctx: any, message: string) => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, userName: ctx.user.name, ctx, settings: {}, subjectId: "", input: {}, changeLog: [] as string[], actions: [] as any[], trace: [], renders: [], scratch: { userMessage: message } as Record<string, unknown> });
async function tools() {
  const { flowsTools } = await import("../flows/assistant.js");
  const byName = Object.fromEntries(flowsTools.map((entry) => [entry.name, entry]));
  return (name: string, agentRun: any, args: Record<string, unknown> = {}) => byName[name]!.execute(agentRun, args) as Promise<any>;
}

const definition = {
  schema_version: 2, name: "Roof check", description: "Walk the roof and note what you find.", icon: "fa-clipboard-check", kind: "workflow", audience: "staff", start: "who",
  steps: [
    { id: "who", title: "Who is it for", blocks: [
      { id: "name", kind: "ask", key: "name", label: "Name", input: "text", required: true },
      { id: "email", kind: "ask", key: "email", label: "Email", input: "email", saves_to: "contact.email" },
      { id: "find", kind: "contact", mode: "create", from: { name: "answers.name", email: "answers.email" } }
    ], next: "done" },
    { id: "done", title: "Wrap up", blocks: [
      { id: "tell", kind: "action", label: "Text the customer", automation: "comms.send_sms.v1", input: { body: "Thanks {{answers.name}}" }, preview: "a thank-you text" },
      { id: "end", kind: "outcome", outcome: "checked" }
    ], next: null }
  ],
  outcomes: [{ id: "checked", label: "Checked", color: "#16a34a", effects: [] }]
};

test("the assistant builds a flow and its button in test mode, only its owner sees it, and publish needs their yes", async () => {
  const s = await import("../platform/storage.js");
  await s.createOrganization({ id: ORG, name: "Sandbox", metadata: {} });
  const call = await tools();

  // Authorization: company settings are needed for every authoring tool.
  const denied = await call("flows_save_draft", run(player, "build it"), { definition: JSON.stringify(definition) });
  assert.match(JSON.stringify(denied), /company settings/);
  for (const name of ["slots_list", "slots_draft_item", "test_mode_list", "test_mode_publish", "test_mode_discard"]) {
    const result = await call(name, run(player, "yes"), { slot: SLOT, change: "hide", item_id: "x", approval: "yes" });
    assert.match(JSON.stringify(result), /company settings/, `${name} refuses a person without company settings`);
  }
  await import("../assistant/agent/definition.js"); // registers the assistant, whose tools include platform_navigate
  const { flowsTools } = await import("../flows/assistant.js");
  for (const name of ["slots_list", "slots_draft_item", "flows_save_draft", "test_mode_list", "test_mode_publish", "test_mode_discard"]) {
    assert.equal(flowsTools.find((entry) => entry.name === name)!.permission, "manage_company_settings", `${name} declares its permission for the runtime`);
  }

  // Where buttons live.
  const places = await call("slots_list", run(owner, "where can buttons go"), {});
  assert.ok(places.slots.some((slot: any) => slot.slot === SLOT && slot.app === "project.materials"));
  // Build: a draft flow version, then the button.
  const building = run(owner, "add a workflow for roof checks with a button in the Ops header");
  const saved = await call("flows_save_draft", building, { definition: JSON.stringify(definition) });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const flowId = saved.flow_id as string;
  // The reply carries a preview card for the assistant's large view (global-assistant.md "Large view"), once per flow.
  await call("flows_save_draft", building, { flow_id: flowId, definition: JSON.stringify(definition) });
  const previews = (building.renders as any[]).filter((render) => render.type === "preview");
  assert.deepEqual(previews, [{ type: "preview", kind: "flow", flow_id: flowId, version: saved.version + 1, title: "Roof check", test: true }]);
  const added = await call("slots_draft_item", building, { slot: SLOT, change: "add", label: "Roof check", icon: "fa-clipboard-check", flow_id: flowId });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.ok(String(added.item_id).startsWith("org:"));
  // The assistant has platform_navigate (assistant/navigation.ts), so it is told to take the person there.
  assert.deepEqual(added.show.platform_navigate?.target, { app: "project.materials", focus: { slot: SLOT, item_id: added.item_id } }, JSON.stringify(added.show));
  // Bad input is refused before the draft is saved.
  assert.notEqual((await call("slots_draft_item", building, { slot: SLOT, change: "add", label: "<b>x</b>", flow_id: flowId })).ok, true);

  // Only the owner sees it: their test view has the button and the flow; another admin's has nothing, and the flow is
  // not published, so no one plays it outside a test run.
  const { testView } = await import("../edit-mode/test-mode.js");
  const mine = await testView(owner);
  assert.deepEqual(mine!.items[SLOT], [added.item_id]);
  assert.ok(mine!.flows.includes(flowId));
  assert.equal(await testView(otherAdmin), null);
  const listed = await call("slots_list", run(otherAdmin, "list"), { slot: SLOT });
  assert.ok(!listed.slots[0].items.some((item: any) => item.item_id === added.item_id), "not in anyone else's slot");
  const { readFlow, startRun } = await import("../flows/service.js");
  await assert.rejects(readFlow(ORG, flowId), (e: any) => e.code === "flow_not_published");
  await assert.rejects(startRun(player, { flow_id: flowId }), (e: any) => e.code === "flow_not_published");
  const { readSlotOverlay } = await import("../platform/slots/store.js");
  assert.equal(await readSlotOverlay(ORG, SLOT), null, "nothing published yet");

  // The flow editor in the large view saves into the same test draft (the flows API's test_draft): still unpublished,
  // and the draft now points at the edited version. Someone without company settings cannot.
  const { saveFlowInTestDraft } = await import("../flows/authoring.js");
  const latest = saved.version + 1;
  await assert.rejects(saveFlowInTestDraft(player, { id: flowId, definition, expected_version: latest }), (e: any) => e.code === "flows_test_draft");
  const edited = await saveFlowInTestDraft(owner, { id: flowId, definition: { ...definition, description: "Walk the roof slowly." }, expected_version: latest });
  assert.equal(edited.version, latest + 1);
  await assert.rejects(readFlow(ORG, flowId), (e: any) => e.code === "flow_not_published");
  const drafted = await call("test_mode_list", run(owner, "what is in my draft"));
  assert.equal(drafted.changes.find((change: any) => change.kind === "flow").version, edited.version, JSON.stringify(drafted));

  // Publish is refused without the person's yes, with a quote that is not theirs, and in the turn that built it.
  assert.match(JSON.stringify(await call("test_mode_publish", building, { approval: "add a workflow for roof checks" })), /changed in this turn/);
  assert.match(JSON.stringify(await call("test_mode_publish", run(owner, "Looks odd, not yet"), { approval: "not yet" })), /does not approve/);
  assert.match(JSON.stringify(await call("test_mode_publish", run(owner, "Yes, publish it"), { approval: "sure, go ahead" })), /quote/);
  assert.match(JSON.stringify(await call("test_mode_publish", run(owner, "Can you change the icon?"), { approval: "Can you change the icon?" })), /does not approve/);
  assert.equal(await readSlotOverlay(ORG, SLOT), null);

  // On a yes: the flow version and the button publish together, recording who approved.
  const published = await call("test_mode_publish", run(owner, "Yes, publish it and hook it up"), { approval: "Yes, publish it" });
  assert.equal(published.ok, true, JSON.stringify(published));
  assert.equal(published.approved_by, "Olive Owner");
  const overlay = await readSlotOverlay(ORG, SLOT);
  assert.equal(overlay!.added[0]!.id, added.item_id);
  assert.equal((await readFlow(ORG, flowId)).version, edited.version, "the draft version now plays");
  const { listChangesets } = await import("../edit-mode/store.js");
  const [changeset] = await listChangesets(ORG);
  assert.deepEqual(changeset!.targets.map((target) => target.target).sort(), [`flowdef:${flowId}`, `slot:${SLOT}`]);
  assert.match(changeset!.note, /Approved in the assistant by Olive Owner: "Yes, publish it"/);
  assert.equal(await testView(owner), null, "the draft is empty after publishing");

  // Discard drops a draft without publishing.
  const again = run(owner, "rename it");
  await call("slots_draft_item", again, { slot: SLOT, change: "restyle", item_id: added.item_id, label: "Roof walk" });
  assert.equal((await call("test_mode_list", again)).changes.length, 1);
  assert.equal((await call("test_mode_discard", again)).ok, true);
  assert.equal((await readSlotOverlay(ORG, SLOT))!.added[0]!.label, "Roof check");
});

test("a test run plays the newest version and writes nothing; it needs flow editing and never counts", async () => {
  const { saveFlow, startRun, advanceRun, runsFor } = await import("../flows/service.js");
  const { listAllContacts } = await import("../contacts/records.js");
  const flow = await saveFlow(owner, { id: "dry_run_flow", definition, publish: false });

  // Only someone who may edit flows starts a test run (it plays an unpublished version).
  await assert.rejects(startRun(player, { flow_id: flow.id, source: { kind: "slot", test: true } }), (e: any) => e.code === "flows_test_denied");
  await assert.rejects(startRun(owner, { flow_id: flow.id, source: { kind: "slot", test: true, call_id: "call_1" } }), (e: any) => e.code === "flows_test_call");

  const before = (await listAllContacts(ORG)).length;
  let view: any = await startRun(owner, { flow_id: flow.id, source: { kind: "slot", slot: SLOT, item: "org:x", test: true } });
  assert.equal(view.run.test, true);
  assert.equal(view.run.flow_version, flow.version);
  view = await advanceRun(owner, view.run.id, { step_id: "who", answers: { name: "Pat Doe", email: "pat@example.com" } });
  view = await advanceRun(owner, view.run.id, { step_id: "done", answers: {} });
  assert.equal(view.run.status, "done");
  assert.equal((await listAllContacts(ORG)).length, before, "no contact was made");
  const summaries = view.test.would.map((entry: any) => entry.summary);
  assert.ok(summaries.some((text: string) => /Would create a contact for Pat Doe/.test(text)), JSON.stringify(summaries));
  assert.ok(summaries.some((text: string) => /Would save email/.test(text)), JSON.stringify(summaries));
  assert.ok(summaries.some((text: string) => /thank-you text/.test(text)), JSON.stringify(summaries));
  const { readRun } = await import("../flows/storage.js");
  const stored = await readRun(ORG, view.run.id);
  assert.ok(stored!.effects.every((effect) => effect.result.dry_run === true), "every effect is a dry run");
  assert.equal((await runsFor(owner, { flow_id: flow.id })).length, 0, "a test run never counts");

  // The same flow played for real does write (so the test above proves the dry run, not an idle flow).
  await saveFlow(owner, { id: "dry_run_flow", definition, expected_version: flow.version });
  let live: any = await startRun(owner, { flow_id: flow.id, source: { kind: "manual" } });
  live = await advanceRun(owner, live.run.id, { step_id: "who", answers: { name: "Sam Roe", email: "sam@example.com" } });
  assert.equal((await listAllContacts(ORG)).length, before + 1);
  assert.equal(live.test, undefined);
  assert.equal((await runsFor(owner, { flow_id: flow.id })).length, 1);
});
