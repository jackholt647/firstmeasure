import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// What the assistant can change behind the apps' gears (GP-781, platform/app-settings/publication.ts): each action is
// the page's own writer, changes only what is given and is refused for whoever could not open the page.
const dir = await mkdtemp(path.join(os.tmpdir(), "app-settings-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), CHANNELS_STORAGE_ROOT: path.join(dir, "channels"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0" });
after(async () => {
  await closePlatformFixtureStores();
  await (await import("../workforce/storage.js")).closeWorkforceDatabase();
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

const ORG = "org_app_settings";
const flags = {
  "platform.photos_feed": true, "apps.channels": true, "platform.project_docs": true, "platform.documents": true, "documents.templates_studio": true,
  "platform.materials": true, "platform.pricebook": true, "canvassing.app": true, "apps.stats": true, "firstmeasure.report_localization": true,
  "platform.configuration": true, "platform.custom_fields": true, "platform.terminology_settings": true
};
const person = (permissions: Record<string, boolean>, userId = "owner", role = "owner") => ({
  orgId: ORG, userId, role, permissions, branchId: "default", identity: {}, user: { name: userId }, organization: { data: {} }, capabilities: { effectiveByKey: flags },
  ...(role === "owner" ? {} : { accessProfile: { roles: [] } })
}) as any;
const owner = person({ "*": true });

const storage = await import("../platform/storage.js");
await storage.createOrganization({ id: ORG, name: "App settings" }).catch(() => {});
await storage.upsertDocument(ORG, "branch", { id: "default", data: { name: "Main", phone: "5125550100", localization: { currency: "USD", pitch_notation: "degrees" } } }, { replace: true });
await storage.upsertDocument(ORG, "users", { id: "owner", data: { email: "owner@example.test", name: "Olive Owner", status: "active", org_permissions: { level: "owner", items: {} } } });
await enableExpandedPlatformFixture(ORG, flags);
(await import("../platform/publication/bootstrap.js")).initializePublication();
const { invokeAction, listActions } = await import("../platform/publication/actions.js");
const { userPublicationContext } = await import("../platform/publication/context.js");

let calls = 0;
async function run(id: string, input: Record<string, unknown> = {}, auth = owner) {
  const read = listActions().find((action) => action.id === id)!.effect === "read";
  const result: any = await invokeAction(userPublicationContext(auth, { mode: "command" }), { action: id, target: { scope: "organization", organizationId: ORG } }, input, read ? {} : { idempotencyKey: `settings-${++calls}` });
  if (result.receipt && result.receipt.status !== "succeeded") throw Object.assign(new Error(JSON.stringify(result.receipt)), { result });
  return result.value;
}

test("reports: only what is given changes, and the rest of the branch stays", async () => {
  const before = await run("reports.settings.read");
  assert.equal(before.roof_reports, "portrait"); assert.equal(before.full_exterior_reports, "landscape"); assert.equal(before.roof_pitch, "degrees");
  assert.equal(before.shown.cover_show_waste, true); assert.equal(before.shown.page_gutters, false);
  const now = await run("reports.settings.save", { roof_reports: "landscape", roof_pitch: "rise_12", shown: { page_gutters: true, cover_show_waste: false } });
  assert.deepEqual([now.roof_reports, now.full_exterior_reports, now.roof_pitch, now.shown.page_gutters, now.shown.cover_show_waste, now.shown.page_3d], ["landscape", "landscape", "rise_12", true, false, true]);
  const branch = (await storage.readDocument(ORG, "branch", "default")).data as any;
  assert.equal(branch.phone, "5125550100"); assert.equal(branch.localization.currency, "USD");
  assert.equal(branch.localization.pitch_notation, undefined, "the old place is not left behind to disagree");
  assert.equal(branch.report_settings.general.report_orientation, "landscape"); assert.equal(branch.report_settings.customer.page_gutters, true);
  await assert.rejects(run("reports.settings.save", { shown: { page_nothing: true } }));
  await assert.rejects(run("reports.settings.save", {}), /Say what to change/);
});

test("reports: the page and the action share one set of defaults", async () => {
  const { readFile } = await import("node:fs/promises"), { REPORT_GENERAL, REPORT_HIDDEN, REPORT_SHOWN } = await import("../platform/app-settings/reports.js");
  const page = await readFile(new URL("../../libraries/apps/settings/reports.js", import.meta.url), "utf8");
  const list = (name: string) => [...page.match(new RegExp(`const ${name} = \\[([^\\]]+)\\]`))![1]!.matchAll(/'([^']+)'/g)].map((one) => one[1]);
  assert.deepEqual(list("ON"), [...REPORT_SHOWN]); assert.deepEqual(list("OFF"), [...REPORT_HIDDEN]);
  for (const [key, value] of Object.entries(REPORT_GENERAL)) assert.ok(page.includes(typeof value === "string" ? `${key}:'${value}'` : `${key}:${value}`), key);
});

test("reports: the default materials are read, changed and refused when someone else changed them", async () => {
  const now = await run("reports.defaults.read");
  assert.ok(now.settings.materials && now.catalog.measurements.length && now.described);
  const saved = await run("reports.defaults.save", { settings: now.settings, expected_revision: now.revision });
  assert.ok(saved.revision > now.revision);
  await assert.rejects(run("reports.defaults.save", { settings: now.settings, expected_revision: now.revision }), /changed/);
});

test("Channels: own notifications, making and archiving a channel, and what is kept of a huddle", async () => {
  const mine = await run("channels.notifications.save", { notify: "muted", paused: true });
  assert.deepEqual(mine.notifications, { notify: "muted", paused: true });
  const { channel } = await run("channels.channel.create", { name: "estimates", topic: "Pricing" });
  await run("channels.channel.archive", { channel_id: channel.id, archived: true });
  assert.equal((await run("channels.settings.read")).channels.find((one: any) => one.id === channel.id).archived, true);
  await run("channels.channel.archive", { channel_id: channel.id, archived: false });
  assert.equal((await run("channels.settings.save", { record_huddles: true, record_video: false })).record_video, false);
  assert.equal((await run("channels.settings.save", { record_huddles: false })).record_huddles, false);
  const read = await run("channels.settings.read");
  assert.deepEqual([read.record_huddles, read.record_video, read.notifications.notify], [false, false, "muted"]);
  assert.equal(read.channels.find((one: any) => one.id === channel.id).archived, false);
});

test("documents: how one is sent and what every project needs, keeping keys", async () => {
  await storage.saveBranchModule(ORG, "default", "document_settings", { data: { required_documents: [{ key: "permit", label: "Building permit", document_type: "permit", enabled: true }], kept: 1 } }, { replace: true });
  const now = await run("documents.settings.save", { attach_pdf: false, required_documents: [{ name: "Insurance" }, { name: "Building permit", on: false }] });
  assert.deepEqual([now.attach_pdf, now.portal_link], [false, true]);
  assert.deepEqual(now.required_documents, [{ name: "Insurance", type: "required", on: true }, { name: "Building permit", type: "permit", on: false }]);
  const data = (await storage.readBranchModule(ORG, "default", "document_settings")).data as any;
  assert.deepEqual(data.required_documents.map((one: any) => one.key), ["insurance", "permit"]); assert.equal(data.kept, 1);
  assert.equal((await run("documents.settings.save", { completion_message: "Thank you" })).required_documents.length, 2);
});

test("document tags: added, renamed, archived and brought back", async () => {
  const { tag } = await run("documents.tag.save", { label: "Warranty" });
  assert.equal((await run("documents.tag.save", { tag_id: tag.id, label: "Guarantee" })).tag.label, "Guarantee");
  assert.equal((await run("documents.tag.save", { tag_id: tag.id, archived: true })).tag.archived, true);
  assert.deepEqual((await run("documents.tags.list")).tags, [{ id: tag.id, label: "Guarantee", archived: true }]);
  assert.equal((await run("documents.tag.save", { tag_id: tag.id, archived: false })).tag.label, "Guarantee");
  await assert.rejects(run("documents.tag.save", { archived: true }), /Give a new tag/);
});

test("canvassing: an outcome added, changed, ordered and removed, and what a rep may book", async () => {
  const before = await run("canvassing.settings.read"), first = before.outcomes[0];
  assert.ok(before.appointment_type_ids.length && before.appointment_types_are_usual);
  let now = await run("canvassing.settings.save", { outcome: { label: "Left a Flyer!", revisit_days: 14 } });
  const added = now.outcomes.at(-1);
  assert.deepEqual([added.id, added.revisit_days, now.outcomes.length], ["left_a_flyer", 14, before.outcomes.length + 1]);
  now = await run("canvassing.settings.save", { outcome: { id: added.id, revisit_days: 0, color: "#dc2626" }, outcome_order: [added.id] });
  assert.deepEqual([now.outcomes[0].id, now.outcomes[0].revisit_days, now.outcomes[0].color, now.outcomes[1].id], [added.id, undefined, "#dc2626", first.id]);
  now = await run("canvassing.settings.save", { remove_outcome_id: added.id, appointment_type_ids: before.appointment_type_ids.slice(0, 1) });
  assert.deepEqual([now.outcomes.length, now.appointment_type_ids, now.appointment_types_are_usual], [before.outcomes.length, before.appointment_type_ids.slice(0, 1), false]);
  await assert.rejects(run("canvassing.settings.save", { outcome: { id: "nothing", label: "x" } }), /no such outcome/);
});

test("a stats view: renamed with its widgets kept, and deleted", async () => {
  const { listStatsViews, readStatsView } = await import("../stats/service.js"), view = (await listStatsViews(ORG))[0] as any;
  const { view: saved } = await run("stats.view.save", { view_id: view.id, title: "Roofing sales", color: "#067647" });
  assert.deepEqual([saved.title, saved.color], ["Roofing sales", "#067647"]);
  const after = await readStatsView(ORG, view.id) as any;
  assert.deepEqual(after.definition.widgets, view.definition.widgets); assert.equal(after.icon, view.icon);
  await run("stats.view.delete", { view_id: view.id });
  await assert.rejects(readStatsView(ORG, view.id));
});

test("the price book: what shows on lists and items, only what is given", async () => {
  const before = await run("pricebook.settings.read");
  assert.deepEqual(Object.keys(before).sort(), ["color_variants", "custom_variants", "list_money", "price_variants", "skus"]);
  const now = await run("pricebook.settings.save", { list_money: { material_prices: true }, skus: true });
  assert.deepEqual([now.list_money.material_prices, now.list_money.labor_prices, now.skus, now.custom_variants], [true, before.list_money.labor_prices, true, before.custom_variants]);
  await assert.rejects(run("pricebook.settings.save", {}), /Say what to change/);
  await assert.rejects(run("pricebook.settings.save", { skus: false }, person({}, "rep", "member")));
});

test("someone who may not open a page may not change it here either", async () => {
  const crew = person({ view_projects: true }, "crew", "user");
  for (const [id, input] of [
    ["reports.settings.save", { roof_reports: "portrait" }], ["reports.defaults.read", {}], ["channels.settings.save", { record_huddles: true }],
    ["documents.settings.save", { attach_pdf: true }], ["documents.tag.save", { label: "x" }], ["canvassing.settings.save", { appointment_type_ids: ["a"] }], ["stats.view.delete", { view_id: "x" }],
    ["channels.channel.create", { name: "mine" }]
  ] as const) await assert.rejects(run(id, input, crew), id);
  // Those who run one app change its settings without the company's.
  assert.ok(await run("reports.settings.read", {}, person({ manage_report_settings: true }, "reports", "user")));
});

test("configuration: how projects are named, celebrations and insights, and nothing else is touched", async () => {
  await storage.saveBranchModule(ORG, "default", "project_configuration", { data: { title_mode: "address", kept: "as it was" } }, { replace: true });
  assert.deepEqual(await run("configuration.settings.read"), { project_title: "address", project_tray: "notes", celebrations: "on", insights: true, insight_questions: false });
  const now = await run("configuration.settings.save", { celebrations: "small_only", insight_questions: true });
  assert.deepEqual(now, { project_title: "address", project_tray: "notes", celebrations: "small_only", insights: true, insight_questions: true });
  assert.equal(((await storage.readBranchModule(ORG, "default", "project_configuration")).data as any).kept, "as it was");
  assert.equal((await run("configuration.settings.save", { insights: false })).insight_questions, false, "nothing to ask when insights are off");
  await assert.rejects(run("configuration.settings.save", {}), /Say what to change/);
  await assert.rejects(run("configuration.settings.save", { celebrations: "off" }, person({}, "rep", "member")));
});

test("configuration: the company's own words, one language at a time", async () => {
  const found = (await run("configuration.words.read", { search: "project" })).words, project = found.find((one: any) => one.usual === "Project");
  assert.ok(project, "the word is found by what it says"); assert.equal(project.own, null);
  const saved = await run("configuration.words.save", { words: [{ key: project.key, word: "Job" }] });
  assert.deepEqual(saved.words, [{ key: project.key, usual: "Project", own: "Job" }]);
  assert.deepEqual((await run("configuration.words.read", {})).words.map((one: any) => one.own), ["Job"], "only the changed ones without a search");
  assert.deepEqual((await run("configuration.words.read", { language: "es-ES" })).words, [], "another language keeps its own");
  await run("configuration.words.save", { words: [{ key: project.key, word: "" }] });
  assert.deepEqual((await run("configuration.words.read", {})).words, [], "an empty word is the usual one again");
  await assert.rejects(run("configuration.words.save", { words: [{ key: "projects.nothing_like_it", word: "X" }] }), /no word/);
});

test("configuration: a field is added, changed and deleted; the others stay", async () => {
  const before = (await run("configuration.fields.read", { on: "project" })).fields.map((one: any) => one.key);
  await assert.rejects(run("configuration.field.save", { on: "project", label: "Gate", type: "select" }), /choices/);
  const made = (await run("configuration.field.save", { on: "project", label: "Gate code", type: "select", choices: ["Left", "Right"], hint: "At the side" })).field;
  assert.deepEqual(made, { key: "gate_code", label: "Gate code", type: "select", choices: ["Left", "Right"], hint: "At the side", required: false, on: true });
  const again = (await run("configuration.field.save", { on: "project", label: "Gate code" })).field;
  assert.equal(again.key, "gate_code_2", "a second one of the same name is its own field");
  const changed = (await run("configuration.field.save", { on: "project", key: "gate_code", label: "Gate", choices: ["Right", "None"] })).field;
  assert.deepEqual([changed.key, changed.label, changed.choices, changed.hint], ["gate_code", "Gate", ["Right", "None"], "At the side"]);
  assert.ok((await run("configuration.fields.read", { on: "contact" })).fields.every((one: any) => one.key !== "gate_code"));
  await run("configuration.field.remove", { on: "project", key: "gate_code" }); await run("configuration.field.remove", { on: "project", key: "gate_code_2" });
  assert.deepEqual(new Set((await run("configuration.fields.read", { on: "project" })).fields.map((one: any) => one.key).filter((key: string) => !before.includes(key) && key !== "cover_photo")), new Set());
  await assert.rejects(run("configuration.field.remove", { on: "project", key: "cover_photo" }), /always there|no such field/);
});
