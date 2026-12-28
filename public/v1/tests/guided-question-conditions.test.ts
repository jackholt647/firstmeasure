import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// GP-748: the assistant's suggested questions can depend on what the organization has set up (`eligibility`, decided on
// the server) and on what is open on the screen (`when`, decided in the page: tests/guided-experiences-browser.test.mjs).
// node --experimental-sqlite --import tsx --test --test-force-exit tests/guided-question-conditions.test.ts
const dir = await mkdtemp(path.join(os.tmpdir(), "guided-question-conditions-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), MESSAGING_STORAGE_ROOT: path.join(dir, "messaging"), CRM_STORAGE_ROOT: path.join(dir, "crm"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), EMAIL_OUTBOUND_DISABLED: "1", PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => {
  await (await import("../messaging/communications_storage.js")).closeCommunicationsDatabase();
  await closePlatformFixtureStores(); await (await import("../platform/sql_store.js")).closeSqlStores();
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

const ORG = "org_question_conditions";
const ask = (id: string, extra: Record<string, unknown> = {}) => ({ id, text: { key: `gx_test_${id.replace(/\W/g, "_")}`, text: id }, action: "ask", ...extra });
const entry = (questions: unknown[]) => ({ tab: "test.tab", questions });
const person = (permissions: Record<string, boolean> = { "*": true }) => ({ orgId: ORG, userId: "u", role: "member", permissions, branchId: "default", organization: { data: {} }, user: {}, accessProfile: { roles: [], app_restrictions: [] }, applicationAccess: { management: { enabled: true, permissions: {} } } }) as any;
async function offered(questions: unknown[], ctx = person(), playable = new Set<string>()) {
  const [{ questionsFor, ensureGuidedDefinitions }, { faqSchema }] = await Promise.all([import("../guided-experiences/service.js"), import("../guided-experiences/contracts.js")]);
  ensureGuidedDefinitions();
  return questionsFor(faqSchema.parse(entry(questions)), ctx, { organization: { id: ORG, industry: "roofing" } } as any, playable);
}

test("an entry is checked: its conditions, the facts and capabilities they name, and how many can be up at once", async () => {
  const { registerAllLibraryKinds } = await import("../config-library/kinds/index.js"), { checkEntry } = await import("../config-library/writes.js");
  registerAllLibraryKinds();
  const errors = (questions: unknown[]) => checkEntry("guided_tab_faqs", "test.tab", entry(questions), null).errors.join(" ");
  const many = (count: number, when?: unknown) => Array.from({ length: count }, (_, i) => ask(`q.n${i}`, when ? { when } : {}));
  assert.equal(errors([ask("a", { when: { conversation_channel: ["sms", "email"] }, eligibility: { capabilities: ["comms.sms"], permissions: ["send_comms"], when: { "comms.texts": "ready" } } })]), "");
  assert.equal(errors([...many(8), ...many(20, { conversation_id: "" }).map((question) => ({ ...question, id: `c.${question.id}` }))]), "");
  assert.match(errors(many(9)), /At most 8 questions/);
  assert.match(errors(many(41, { conversation_id: "" })), /40/);
  assert.match(errors([ask("a", { when: { field: "conversation_id", operator: "resembles", value: "x" } })]), /resembles|operator/i);
  assert.match(errors([ask("a", { eligibility: { capabilities: ["comms.pigeon"] } })]), /comms\.pigeon is not a registered capability/);
  assert.match(errors([ask("a", { eligibility: { when: { match: "all", rules: [{ field: "conversation_channel", operator: "equals", value: "sms" }] } } })]), /no guided facts provide.*`when`/);
});

test("the page gets only the questions the person may have, with the screen's condition and without the server's", async () => {
  const when = { conversation_channel: "sms" };
  const got = await offered([ask("plain"), ask("screen", { when }), ask("may", { eligibility: { permissions: ["send_comms|manage_projects"] } }), ask("industry", { eligibility: { when: { "organization.industry": "solar" } } }),
    { ...ask("tour"), action: "play", experience: "some.tour" }], person({ view_projects: true }));
  assert.deepEqual(got.map((question) => question.id), ["plain", "screen"]);
  assert.deepEqual(got[1]!.when, when);
  const all = await offered([ask("may", { eligibility: { permissions: ["send_comms|manage_projects"] } }), { ...ask("tour"), action: "play", experience: "some.tour" }], person({ send_comms: true }), new Set(["some.tour"]));
  assert.deepEqual(all.map((question) => question.id), ["may", "tour"]);
  assert.equal("eligibility" in all[0]!, false, "what decided it stays on the server");
});

test("a channel that is off or not set up takes its questions with it", async () => {
  const { createOrganization } = await import("../platform/storage.js"), { commsChannelFacts } = await import("../comms/setup.js");
  await import("../platform/capability_defs.js"); await import("../chat/capabilities.js"); await import("../comms/capabilities.js");
  await createOrganization({ id: ORG });
  const questions = [ask("text", { eligibility: { when: { "comms.texts": "ready" } } }), ask("set_up", { eligibility: { when: { "comms.texts": ["setup", "attention"] } } }), ask("email", { eligibility: { when: { "comms.email": "ready" } } }), ask("live", { eligibility: { when: { "comms.calling": "ready" } } })];
  await enableExpandedPlatformFixture(ORG, { "comms.sms": false, "comms.email": false, "comms.voice": false, "apps.live_chat": false });
  assert.deepEqual(await commsChannelFacts(ORG), { texts: "off", calls: "ready", email: "off", chat: "off", calling: "off" });
  assert.deepEqual((await offered(questions)).map((question) => question.id), []);
  await enableExpandedPlatformFixture(ORG, { "comms.sms": true, "comms.email": true, "comms.voice": true, "apps.live_chat": true });
  const on = await commsChannelFacts(ORG);
  assert.deepEqual([on.texts, on.email, on.chat, on.calling], ["setup", "ready", "ready", "setup"], "on, but nobody registered the business or a number");
  assert.deepEqual((await offered(questions)).map((question) => question.id), ["set_up", "email"]);
});
