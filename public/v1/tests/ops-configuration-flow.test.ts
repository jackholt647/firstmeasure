// GP-374: the Ops configuration editor is the agentic flow `ops_configuration` (materials/ops-configuration-flow.ts). Its
// setup checklist follows the flow's steps (data, the groups' order), and the guide tells the agent to show one group at a
// time. GP-379: the guided walk. The opening asks "Just materials" or "Both"; each tap enters the next step as the data
// says it (its say, its group, its replies), a brand goes on the shingles line and the next step offers that brand's
// own ice and water and underlayment (`metadata.walk`), and "Back to my lists" closes the editor.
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
const group = (id: string, config: Record<string, unknown>) => ({ id, label: id, source: "host", widget: "ops_group", config });
const step = (id: string, title: string, widgets: string[], say: string[], replies: Record<string, unknown>[] = []) => ({ id, title, blocks: [], agent: { say, instructions: `Do ${title}.`, widgets, ...(replies.length ? { replies } : {}) } });

/** The walk as the config library entry has it, cut down: shingles, the two product steps, flashing, the end, and labor. */
const WALK: any = {
  schema_version: 2, name: "Ops configuration", kind: "agentic", start: "shingles_dry_in",
  steps: [
    step("shingles_dry_in", "Shingles and dry-in", ["sloped_shingles"], ["Great, let's get started.", "What brand of shingles do you usually use?"], [{ label: "GAF" }, { label: "Owens Corning" }]),
    step("ice_water", "Ice and water product", ["sloped_shingles"], ["For ice and water, what do you use?"], [{ label: "Generic ice and water is fine" }]),
    step("ice_water_amount", "How much ice and water", ["sloped_shingles"], ["Do you always put down the same amount?"], [{ label: "Always that much", say: ["Great, I'll leave it like that."], next: true }, { label: "It depends on the pitch" }]),
    step("underlayment", "Underlayment product", ["sloped_shingles"], ["And for underlayment, what do you use?"], [{ label: "Generic underlayment is fine" }]),
    step("flashing", "Flashing", ["flashing"], ["Great, let's talk about flashing."], [{ label: "No, that's all the metal", next: true }]),
    step("materials_done", "Done with the roof materials", [], ["Back to your lists, or the work orders?"], [{ label: "Back to my lists", say: ["Okay, here are your lists."] }, { label: "Build the work orders", next: true }]),
    step("labor_tear_off", "Work orders: the tear-off", ["labor_tear_off"], ["First the tear-off."]),
    step("work_orders_done", "All set", [], ["Want to see everything together?"])
  ],
  agent: {
    title: "Ops configuration", instructions: "Set up the Ops configuration.", subject: "none",
    opening: [{ content: "Hi!" }, { content: "Do you want to set up just the materials lists, or the work orders as well?", suggested_replies: ["Just materials", "Both"] }],
    widgets: [{ id: "lists", label: "Lists", source: "host", phone: "pane" }, group("sloped_shingles", { list: "materials", groups: ["Shingles", "Dry-in"], exclude: ["drip_edge"] }), group("flashing", { list: "materials", groups: ["Flashing"], keys: ["drip_edge"] }), group("labor_tear_off", { list: "labor", keys: ["roofing.tear_off"] })]
  },
  metadata: { walk: {
    materials_only: ["Just materials"], close: ["Back to my lists"],
    product_steps: { ice_water: { line: "ice_water", name: "ice and water", generic_reply: "Generic ice and water is fine", generic_label: "Ice and water shield" }, underlayment: { line: "underlayment", name: "underlayment", generic_reply: "Generic underlayment is fine", generic_label: "Synthetic underlayment" } },
    brand_products: { gaf: { ice_water: [{ label: "GAF WeatherWatch", product_id: "lib-iws-gaf-weatherwatch" }, { label: "GAF StormGuard", product_id: "lib-iws-gaf-stormguard" }], underlayment: [{ label: "GAF FeltBuster", product_id: "lib-underlay-gaf-feltbuster" }] } }
  } }
};

test("the Ops configuration flow: checklist from its steps, the guided walk answered at once, one group at a time (GP-374, GP-379)", async () => {
  await import("../assistant/capabilities.js");
  const flow = await import("../materials/ops-configuration-flow.js");
  const checklist = await import("../materials/calculations-checklist.js");
  const { createSharedThread } = await import("../assistant/shared-conversations.js");
  const { readMeasurementDefaults } = await import("../materials/measurement-defaults.js");
  const { saveFlow } = await import("../flows/service.js");
  await (await import("../platform/storage.js")).createOrganization({ id: ORG, name: "Ops configuration" });
  const owner = person("owner");
  assert.equal(flow.OPS_CONFIGURATION_SUBJECT, "agentic-flow:ops_configuration");

  // The checklist is the steps, in their order, each on the list its group widget shows (a step with none: the one before's).
  assert.deepEqual(flow.opsConfigurationChecklist(WALK).map((item) => [item.id, item.list]), [
    ["shingles_dry_in", "materials"], ["ice_water", "materials"], ["ice_water_amount", "materials"], ["underlayment", "materials"], ["flashing", "materials"],
    ["materials_done", "materials"], ["labor_tear_off", "labor"], ["work_orders_done", "labor"]
  ]);
  // A registered seed starts a conversation's checklist (the flow's registers one for its conversation).
  checklist.registerCalculationsChecklistSeed("test-seeded", async () => flow.opsConfigurationChecklist(WALK));
  await createSharedThread({ orgId: ORG, branchId: "default", subjectId: "test-seeded", title: "Seeded" });
  assert.equal((await checklist.readCalculationsChecklist(owner, "test-seeded"))!.items.length, 8);

  // The organization's copy of the walk, and its conversation (the checklist is kept with it).
  await saveFlow(owner, { id: "ops_configuration", definition: WALK, publish: true });
  await createSharedThread({ orgId: ORG, branchId: "default", subjectId: flow.OPS_CONFIGURATION_SUBJECT, title: "Ops configuration" });
  const run = (): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: "owner", ctx: owner, subjectId: flow.OPS_CONFIGURATION_SUBJECT, input: {}, scratch: { threadSubjectId: flow.OPS_CONFIGURATION_SUBJECT }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
  // Each answer as the conversation keeps it: the next tap reads where the walk is from its renders.
  const said = async (message: string, previous: any) => { const turn = run(); const answer = await flow.opsConfigurationPreset(turn, message, previous); return { answer, turn, message: answer ? { role: "assistant", content: answer.content, data: { preset: true, renders: turn.renders } } : null }; };
  const replies = (turn: any) => turn.renders.find((render: any) => render.type === "reply_options")?.suggested_replies;
  const widget = (turn: any) => turn.renders.find((render: any) => render.type === "agentic_widget");
  const rule = async (key: string) => (await readMeasurementDefaults(ORG)).settings.materials.rules.find((entry) => entry.key === key)!;

  // The opening: just the materials (the work orders' items are skipped), then the shingles and dry-in with the brands.
  const opening = { role: "assistant", content: "Do you want to set up just the materials lists, or the work orders as well?", data: { source: "agentic_flow_opening", suggested_replies: ["Just materials", "Both"] } };
  assert.equal((await said("We mostly do metal", opening)).answer, null, "anything not offered goes to the model");
  const start = await said("Just materials", opening);
  assert.equal(start.answer!.content, "Great, let's get started.\n\nWhat brand of shingles do you usually use?");
  assert.deepEqual(widget(start.turn), { type: "agentic_widget", widget: "sloped_shingles", open: true });
  assert.deepEqual(replies(start.turn), ["GAF", "Owens Corning"]);
  const items = (await checklist.readCalculationsChecklist(owner, flow.OPS_CONFIGURATION_SUBJECT))!.items;
  assert.deepEqual(items.filter((item) => item.status === "skipped").map((item) => item.id), ["labor_tear_off", "work_orders_done"]);

  // The brand: GAF's line on the shingles, then GAF's own ice and water offered first.
  const brand = await said("GAF", start.message);
  assert.match(brand.answer!.content, /^Done: your shingles are GAF Timberline HDZ, 3 bundles a square\.[^]*\n\nFor ice and water, what do you use\?$/);
  assert.equal((await rule("shingles")).label, "GAF Timberline HDZ");
  assert.deepEqual(replies(brand.turn), ["GAF WeatherWatch", "GAF StormGuard", "Generic ice and water is fine"]);
  assert.deepEqual(brand.turn.renders.map((render: any) => render.type), ["material_calculation", "agentic_widget", "reply_options", flow.OPS_STEP_RENDER]);

  // A product: on the ice and water line by the library's id, then how much.
  const product = await said("GAF StormGuard", brand.message);
  assert.match(product.answer!.content, /^Done: your ice and water is GAF StormGuard\.[^]*\n\nDo you always put down the same amount\?$/);
  assert.deepEqual([(await rule("ice_water")).label, (await rule("ice_water")).product_id], ["GAF StormGuard", "lib-iws-gaf-stormguard"]);
  assert.equal((await said("It depends on the pitch", product.message)).answer, null, "a reply that needs the model goes to it");

  // A reply with next: its say, then the next step (the underlayment, GAF's offered first).
  const amount = await said("Always that much", product.message);
  assert.equal(amount.answer!.content, "Great, I'll leave it like that.\n\nAnd for underlayment, what do you use?");
  assert.deepEqual(replies(amount.turn), ["GAF FeltBuster", "Generic underlayment is fine"]);

  // The generic item: no product, the line named by its kind, then flashing with its own group.
  const generic = await said("Generic underlayment is fine", amount.message);
  assert.match(generic.answer!.content, /^Okay, I'll keep your underlayment generic\.\n\nGreat, let's talk about flashing\.$/);
  assert.deepEqual([(await rule("underlayment")).label, (await rule("underlayment")).product_id], ["Synthetic underlayment", ""]);
  assert.deepEqual(widget(generic.turn), { type: "agentic_widget", widget: "flashing", open: true });

  // The end of the materials: a step with no group shows none; back to the lists closes the editor.
  const done = await said("No, that's all the metal", generic.message);
  assert.equal(done.answer!.content, "Back to your lists, or the work orders?");
  assert.equal(widget(done.turn), undefined);
  const back = await said("Back to my lists", done.message);
  assert.equal(back.answer!.content, "Okay, here are your lists.");
  assert.ok(back.turn.renders.some((render: any) => render.type === flow.OPS_CLOSE_RENDER));
  // Or on to the work orders: the labor walk, its item no longer skipped.
  const labor = await said("Build the work orders", done.message);
  assert.equal(labor.answer!.content, "First the tear-off.");
  assert.deepEqual(widget(labor.turn), { type: "agentic_widget", widget: "labor_tear_off", open: true });
  assert.equal((await checklist.readCalculationsChecklist(owner, flow.OPS_CONFIGURATION_SUBJECT))!.items.find((item) => item.id === "labor_tear_off")!.status, "pending");

  // The guide: one group at a time, in the conversation; the brand lines and products; the next step's words; no dashes.
  const prompt = await flow.opsConfigurationContext(owner);
  assert.match(prompt, /One group at a time/);
  assert.match(prompt, /agentic_flow_show \(open: true; not inline\)/);
  assert.match(prompt, /drawn in the conversation under your message, on a desktop as on a phone/);
  assert.match(prompt, /GAF Timberline HDZ: lib-shingle-gaf-hdz/);
  assert.match(prompt, /gaf: ice_water: GAF WeatherWatch \(lib-iws-gaf-weatherwatch\)/);
  assert.match(prompt, /Their shingles are gaf's/);
  assert.match(prompt, /agentic_flow_reply_options/);
  assert.doesNotMatch(prompt, /switch the editor to it with material_calculations_show/, "groups are walked in the chat, not by switching the lists");
  assert.doesNotMatch(prompt, /[–—]/, "no dashes (GP-371)");
  assert.match(await flow.opsConfigurationContext({ ...person("viewer", { view_projects: true }), role: "member" }), /needs permission to manage company settings/);
});
