// GP-374: the Ops configuration editor is the agentic flow `ops_configuration` (materials/ops-configuration-flow.ts). Its
// setup checklist follows the flow's steps (data, the phone's group order), the opening's brand is answered without the
// model with the shingles group shown again under the answer, and the guide tells the agent to show one group at a time.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

const dir = await mkdtemp(path.join(os.tmpdir(), "ops-configuration-flow-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_ops_configuration_flow";
const person = (userId: string, permissions: Record<string, boolean> = { "*": true }) => ({ orgId: ORG, userId, role: "owner", permissions, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true, "platform.materials": true } }, applicationAccess: { management: { enabled: true, permissions } } }) as any;

test("the Ops configuration flow: checklist from its steps, the brand answered at once, one group at a time (GP-374)", async () => {
  await import("../assistant/capabilities.js");
  const flow = await import("../materials/ops-configuration-flow.js");
  const checklist = await import("../materials/calculations-checklist.js");
  const { createSharedThread } = await import("../assistant/shared-conversations.js");
  const { readMeasurementDefaults } = await import("../materials/measurement-defaults.js");
  await (await import("../platform/storage.js")).createOrganization({ id: ORG, name: "Ops configuration" });
  const owner = person("owner");
  assert.equal(flow.OPS_CONFIGURATION_SUBJECT, "agentic-flow:ops_configuration");

  // The checklist is the steps, in their order, each on the list its group widget shows.
  const definition: any = {
    agent: { widgets: [{ id: "shingles", source: "host", widget: "ops_group", config: { list: "materials", groups: ["Shingles"] } }, { id: "labor", source: "host", widget: "ops_group", config: { list: "labor" } }] },
    steps: [{ id: "shingles", title: "Shingles, starter and ridge cap", agent: { widgets: ["shingles"] } }, { id: "waste", title: "The roof's waste", agent: { widgets: [] } }, { id: "labor", title: "Labor", agent: { widgets: ["labor"] } }]
  };
  assert.deepEqual(flow.opsConfigurationChecklist(definition), [
    { id: "shingles", label: "Shingles, starter and ridge cap", list: "materials" },
    { id: "waste", label: "The roof's waste", list: "materials" },
    { id: "labor", label: "Labor", list: "labor" }
  ]);
  // A registered seed starts a conversation's checklist (the flow's registers one for its conversation).
  checklist.registerCalculationsChecklistSeed("test-seeded", async () => flow.opsConfigurationChecklist(definition));
  await createSharedThread({ orgId: ORG, branchId: "default", subjectId: "test-seeded", title: "Seeded" });
  assert.deepEqual((await checklist.readCalculationsChecklist(owner, "test-seeded"))!.items.map((item) => [item.id, item.list, item.status]), [["shingles", "materials", "pending"], ["waste", "materials", "pending"], ["labor", "labor", "pending"]]);

  // The opening's brand: the shingles line changes, the starter question follows with its replies, the group shows again.
  const opening = { role: "assistant", content: "First up: which shingle brand do you use most?", data: { source: "agentic_flow_opening", suggested_replies: ["GAF", "Owens Corning"], renders: [{ type: "agentic_widget", widget: "shingles", inline: true }] } };
  const run = (): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: "owner", ctx: owner, subjectId: flow.OPS_CONFIGURATION_SUBJECT, input: {}, scratch: { threadSubjectId: flow.OPS_CONFIGURATION_SUBJECT }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
  assert.equal(await flow.opsConfigurationPreset(run(), "We use GAF mostly", opening), null);
  assert.equal(await flow.opsConfigurationPreset(run(), "GAF", { role: "assistant", data: { suggested_replies: ["GAF"] } }), null, "a reply the model offered goes to the model");
  assert.equal((await readMeasurementDefaults(ORG)).stored, false, "nothing saved by the refusals");
  const tapped = run();
  const answer = await flow.opsConfigurationPreset(tapped, "Owens Corning", opening);
  assert.match(answer!.content, /^Done: your shingles are Owens Corning Duration, 3 bundles a square\./);
  assert.equal((await readMeasurementDefaults(ORG)).settings.materials.rules.find((rule) => rule.key === "shingles")!.product_id, "lib-shingle-oc-duration");
  assert.deepEqual(tapped.renders.map((render: any) => render.type), ["material_calculation", "agentic_widget", "reply_options"]);
  assert.deepEqual(tapped.renders[1], { type: "agentic_widget", widget: "shingles", open: true });

  // The guide: one group at a time, shown with each question; the brand lines; no checklist before the conversation exists.
  const prompt = await flow.opsConfigurationContext(owner);
  assert.match(prompt, /One group at a time/);
  assert.match(prompt, /agentic_flow_show \(open: true; not inline\)/);
  assert.match(prompt, /GAF Timberline HDZ: lib-shingle-gaf-hdz/);
  assert.match(prompt, /agentic_flow_reply_options/);
  assert.doesNotMatch(prompt, /[–—]/, "no dashes (GP-371)");
  assert.match(await flow.opsConfigurationContext({ ...person("viewer", { view_projects: true }), role: "member" }), /needs permission to manage company settings/);
});
