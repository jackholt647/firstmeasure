import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

const dir = await mkdtemp(path.join(os.tmpdir(), "calculations-checklist-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_calculations_checklist";
const person = (userId: string) => ({ orgId: ORG, userId, role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true, "platform.materials": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } }) as any;
const run = (ctx: any, subject = "material-calculations"): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });

test("the calculations conversation keeps a hidden setup checklist: seeded, in the prompt, kept by its tool, the organization's (GP-308, GP-331)", async () => {
  await import("../assistant/capabilities.js"); // registers apps.assistant
  const { ensureMaterialCalculationsConversation, materialCalculationsConversationContext, materialCalculationsTools } = await import("../materials/calculations-assistant.js");
  const c = await import("../materials/calculations-checklist.js"), storage = await import("../agents/storage.js");
  const tool = materialCalculationsTools.find((entry) => entry.name === "material_calculations_checklist")!;
  const owner = person("owner"), other = person("other");

  // Opening the conversation seeds the default: materials, then labor, then equipment; no gutters.
  await ensureMaterialCalculationsConversation(owner, "materials");
  let checklist = (await c.readCalculationsChecklist(owner, "material-calculations"))!;
  assert.deepEqual([...new Set(checklist.items.map((item) => item.list))], ["materials", "labor", "equipment"]);
  assert.equal(checklist.items[0]!.id, "shingles");
  assert.ok(checklist.items.every((item) => item.status === "pending"));
  assert.equal(checklist.items.some((item) => /gutter/i.test(item.label)), false, "roofs only");
  // A labor conversation starts on labor.
  await ensureMaterialCalculationsConversation(owner, "labor");
  assert.equal((await c.readCalculationsChecklist(owner, "labor-calculations"))!.items[0]!.list, "labor");

  // The prompt names the next item, the rest in order and what is done; the tool marks, notes, adds and reorders.
  let prompt = await materialCalculationsConversationContext(owner, "material-calculations");
  assert.match(prompt, /## Your setup checklist[^]*- Next: shingles \[materials\][^]*Then, in order:\n {2}- starter[^]*Done: none yet/);
  assert.match(prompt, /ask the next question that sets up their defaults: the next item on your setup checklist/);
  const answered: any = await tool.execute(run(owner), { done: ["shingles"], notes: [{ id: "shingles", note: "GAF Timberline HDZ" }] }, "k1");
  assert.equal(answered.ok, true);
  assert.equal(answered.next.id, "starter");
  prompt = await materialCalculationsConversationContext(owner, "material-calculations");
  assert.match(prompt, /- Next: starter \[materials\][^]*Done: shingles \[materials\]: [^\n]*\(GAF Timberline HDZ\)/);
  const reordered: any = await tool.execute(run(owner), { skipped: ["starter"], order: ["valley_metal", "ice_water"], add: [{ label: "Snow guards", list: "materials", before: "nails" }] }, "k2");
  assert.equal(reordered.next.id, "valley_metal");
  assert.deepEqual(reordered.remaining.slice(0, 2), ["ice_water", "hip_ridge_cap"]);
  assert.deepEqual(reordered.added, ["snow_guards"]);
  assert.deepEqual(reordered.skipped, ["starter"]);
  checklist = (await c.readCalculationsChecklist(owner, "material-calculations"))!;
  const ids = checklist.items.map((item) => item.id);
  assert.equal(ids.indexOf("snow_guards") + 1, ids.indexOf("nails"));
  prompt = await materialCalculationsConversationContext(owner, "material-calculations");
  assert.match(prompt, /Skipped: starter/);
  const unknown: any = await tool.execute(run(owner), { done: ["gutters"] }, "k3");
  assert.equal(unknown.ok, false);

  // The defaults are the organization's, so is the conversation (GP-331): another person opens the same one, with its
  // checklist where the owner left it, and what they settle is settled for everyone.
  const shared: any = await ensureMaterialCalculationsConversation(other, "materials");
  assert.equal(shared.id, checklist.thread_id);
  assert.equal(shared.created_by_user_id, null, "nobody's own");
  const theirs = (await c.readCalculationsChecklist(other, "material-calculations"))!;
  assert.equal(theirs.thread_id, checklist.thread_id);
  assert.equal(theirs.items.find((item) => item.id === "shingles")!.status, "done");
  await tool.execute(run(other), { done: ["starter"] }, "k4");
  assert.equal((await c.readCalculationsChecklist(owner, "material-calculations"))!.items.find((item) => item.id === "starter")!.status, "done");
  assert.equal((await storage.listAgentThreads("assistant", ORG, { created_by_user_id: "other" })).some((thread: any) => thread.subject_id === "material-calculations"), false, "not in anyone's side chats");

  // A conversation that existed before the checklist (and before GP-331, one person's) becomes the organization's, with
  // a checklist, on first use; launched topics and other conversations have none.
  await storage.createAgentThread({ agent_id: "assistant", organization_id: ORG, subject_id: "equipment-calculations", title: "Ops configuration", created_by_user_id: "late" });
  assert.match(await materialCalculationsConversationContext(person("late"), "equipment-calculations"), /- Next: equipment_dumpster \[equipment\]/);
  assert.doesNotMatch(await materialCalculationsConversationContext(owner, "material-calculations:roof_type_variants"), /setup checklist/);
  const elsewhere: any = await tool.execute(run(owner, "main"), { done: ["shingles"] }, "k5");
  assert.equal(elsewhere.ok, false);
  const clerk = { ...owner, role: "member", accessProfile: { roles: [] }, permissions: { view_projects: true } };
  const denied: any = await tool.execute(run(clerk), { done: ["roof_waste"] }, "k6");
  assert.equal(denied.ok, false, "it needs manage_company_settings");
  assert.equal((await c.readCalculationsChecklist(owner, "material-calculations"))!.items.find((item) => item.id === "roof_waste")!.status, "pending");

  // Opening an untouched conversation afresh starts the checklist over.
  const thread: any = await ensureMaterialCalculationsConversation(person("fresh"), "materials");
  await tool.execute(run(person("fresh")), { done: ["shingles"] }, "k7");
  await storage.getAgentsDatabase().prepare("UPDATE agent_messages SET content='An old opening' WHERE thread_id=?").run(thread.id);
  await ensureMaterialCalculationsConversation(person("fresh"), "materials");
  assert.equal((await c.readCalculationsChecklist(person("fresh"), "material-calculations"))!.items[0]!.status, "pending");
});
