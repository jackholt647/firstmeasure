import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

const dir = await mkdtemp(path.join(os.tmpdir(), "calculations-preset-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_calculations_preset";
const person = (userId: string) => ({ orgId: ORG, userId, role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true, "platform.materials": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } }) as any;
const run = (ctx: any, subject = "material-calculations"): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });

test("a tapped opening reply gets a canned answer and the edit, without the model (GP-315)", async () => {
  await import("../assistant/capabilities.js");
  const assistant = await import("../materials/calculations-assistant.js");
  const storage = await import("../agents/storage.js"), checklist = await import("../materials/calculations-checklist.js");
  const { readMeasurementDefaults } = await import("../materials/measurement-defaults.js");
  await (await import("../platform/storage.js")).createOrganization({ id: ORG, name: "Preset replies" });
  const owner = person("owner");
  const thread: any = await assistant.ensureMaterialCalculationsConversation(owner, "materials");
  const opening = (await storage.listAgentMessages("assistant", ORG, thread.id)).at(-1) as any;
  assert.deepEqual(opening.data.suggested_replies, ["GAF", "Owens Corning", "CertainTeed", "Malarkey"]);

  // Only the opening's own replies are answered here; anything else goes to the model.
  assert.equal(await assistant.materialCalculationsPresetReply(run(owner), "We use GAF mostly", opening), null);
  assert.equal(await assistant.materialCalculationsPresetReply(run(owner), "GAF", { role: "assistant", data: { suggested_replies: ["GAF"] } }), null, "a reply the model offered");
  assert.equal(await assistant.materialCalculationsPresetReply(run(owner, "material-calculations:roof_type_variants"), "GAF", opening), null, "a launched conversation");
  assert.equal((await readMeasurementDefaults(ORG)).stored, false, "nothing saved by the refusals");

  // Owens Corning: the shingles line is labelled and buys Duration, the checklist moves on, the next question has replies.
  const tapped = run(owner);
  const answer = await assistant.materialCalculationsPresetReply(tapped, "Owens Corning", opening);
  assert.ok(answer);
  assert.match(answer.content, /^Done: your shingles are Owens Corning Duration, 3 bundles a square\./);
  assert.match(answer.content, /Next, the starter strip: .*Is that the one you use\?/);
  assert.doesNotMatch(answer.content, /different (shingle )?line/i);
  const shingles = (await readMeasurementDefaults(ORG)).settings.materials.rules.find((rule) => rule.key === "shingles")!;
  assert.equal(shingles.label, "Owens Corning Duration");
  assert.equal(shingles.product_id, "lib-shingle-oc-duration");
  assert.deepEqual(tapped.renders.map((render: any) => render.type), ["material_calculation", "reply_options"]);
  assert.equal(tapped.renders[0].key, "shingles");
  assert.ok(tapped.renders[1].suggested_replies.includes("Owens Corning Starter Strip Plus instead"));
  const items = (await checklist.readCalculationsChecklist(owner, "material-calculations"))!.items;
  assert.deepEqual(items.find((item) => item.id === "shingles"), { id: "shingles", list: "materials", label: items[0]!.label, status: "done", note: "Owens Corning Duration" });

  // The equipment opening's sizes answer sets the dumpster.
  const equipment: any = await assistant.ensureMaterialCalculationsConversation(owner, "equipment");
  const question = (await storage.listAgentMessages("assistant", ORG, equipment.id)).at(-1) as any;
  const sized = await assistant.materialCalculationsPresetReply(run(owner, "equipment-calculations"), "15, 20 and 30 yard roll-offs", question);
  assert.match(sized!.content, /roll-off, 15, 20 or 30 yards/);
  assert.deepEqual((await readMeasurementDefaults(ORG)).settings.equipment.dumpster, { label: "Roll-off", sizes: [15, 20, 30] });

  // The prompt no longer has the agent ask about a different line, and names each maker's line by label and product.
  const prompt = await assistant.materialCalculationsConversationContext(owner, "material-calculations");
  assert.match(prompt, /GAF Timberline HDZ: lib-shingle-gaf-hdz/);
  assert.match(prompt, /do not ask whether they use a different line on some roofs/);
});

test("the runtime answers a preset without a model turn and stores both messages (GP-315)", async () => {
  const runtime = await import("../agents/runtime.js"), storage = await import("../agents/storage.js");
  const { registerAgent } = await import("../agents/registry.js");
  let modelCalls = 0;
  registerAgent({
    id: "preset_test", title: "Preset test", description: "", model: () => { modelCalls++; throw new Error("no model in this test"); },
    systemPrompt: () => "", tools: [{ name: "noop", description: "", parameters: { type: "object", properties: {} }, execute: async () => ({}) }], settings: { defaults: () => ({}), normalize: (value: unknown) => value || {} } as any,
    presetReply: async (run, message, previous) => {
      if (message !== "Yes" || !(previous?.data as any)?.suggested_replies) return null;
      run.changeLog.push("Changed it.");
      return { content: "Canned." };
    }
  } as any);
  const thread: any = await storage.createAgentThread({ agent_id: "preset_test", organization_id: ORG, subject_id: "t", title: "T", created_by_user_id: "owner" });
  await storage.appendAgentMessage("preset_test", ORG, thread.id, { role: "assistant", content: "Ready?", data: { suggested_replies: ["Yes"] } });
  const result = await runtime.runAgentTurn("preset_test", { orgId: ORG, threadId: thread.id, message: "Yes", ctx: person("owner"), actorUserId: "owner" } as any);
  assert.equal(result.status, "success");
  assert.equal(modelCalls, 0);
  assert.equal((result.assistant_message as any).content, "Canned.");
  assert.deepEqual(result.changes, ["Changed it."]);
  const messages = await storage.listAgentMessages("preset_test", ORG, thread.id);
  assert.deepEqual(messages.map((message: any) => [message.role, message.content]), [["assistant", "Ready?"], ["user", "Yes"], ["assistant", "Canned."]]);
  assert.equal((messages.at(-1) as any).data.preset, true);
});

test("presetFirst: a canned answer never waits for prepare, a model turn still prepares, and its check comes first (GP-356)", async () => {
  const runtime = await import("../agents/runtime.js"), storage = await import("../agents/storage.js");
  const { registerAgent } = await import("../agents/registry.js");
  let prepared = 0, modelCalls = 0;
  registerAgent({
    id: "preset_first_test", title: "Preset first", description: "", model: () => { modelCalls++; throw new Error("no model in this test"); },
    systemPrompt: () => "", tools: [{ name: "noop", description: "", parameters: { type: "object", properties: {} }, execute: async () => ({}) }], settings: { defaults: () => ({}), normalize: (value: unknown) => value || {} } as any,
    prepare: async () => { prepared++; },
    presetFirst: async (run: any) => { if (run.subjectId === "denied") throw new Error("You may not use this."); return true; },
    presetReply: async (_run: any, message: string) => message === "Yes" ? { content: "Canned." } : null
  } as any);
  const thread = async (subject: string) => {
    const created: any = await storage.createAgentThread({ agent_id: "preset_first_test", organization_id: ORG, subject_id: subject, title: "T", created_by_user_id: "owner" });
    await storage.appendAgentMessage("preset_first_test", ORG, created.id, { role: "assistant", content: "Ready?", data: { suggested_replies: ["Yes"] } });
    return created;
  };
  const turn = (id: string, message: string, subject = "t") => runtime.runAgentTurn("preset_first_test", { orgId: ORG, threadId: id, message, subjectId: subject, ctx: person("owner"), actorUserId: "owner" } as any);
  const first = await thread("t");
  assert.equal((await turn(first.id, "Yes")).status, "success");
  assert.deepEqual([prepared, modelCalls], [0, 0], "the canned answer did not prepare the prompt");
  await turn(first.id, "Something typed").catch(() => null);
  assert.deepEqual([prepared, modelCalls], [1, 1], "a model turn prepares first");
  // The conversation's check refuses before the message is stored.
  const denied = await thread("denied");
  await assert.rejects(() => turn(denied.id, "Yes", "denied"), /may not use this/);
  assert.deepEqual((await storage.listAgentMessages("preset_first_test", ORG, denied.id)).map((message: any) => message.role), ["assistant"]);
});
