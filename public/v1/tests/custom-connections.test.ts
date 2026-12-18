// Custom connections (docs/architecture/external-connections.md, "Custom connections"): the agentic flow
// `connection_custom`, its conversation subject, the link from a new conversation to the connection it builds, the
// widget render after each tool, the recorded test, and the library the Connections search reads.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";

import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

const root = await mkdtemp(path.join(os.tmpdir(), "custom-connections-"));
Object.assign(process.env, { NODE_ENV: "test", V1_LOG_LEVEL: "error", PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
before(async () => { await import("../src/app.js").catch(() => null); });
after(async () => { await closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => {}); });

const snapshot = () => JSON.parse(readFileSync(new URL("../config-library/snapshot/flow_template/connection_custom.json", import.meta.url), "utf8"));

test("the flow is an agentic flow about one connection, with its widgets and no CompanyCam", async () => {
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  const entry = snapshot();
  const flow = flowDefinitionSchema.parse(entry.data.definition);
  assert.equal(flow.kind, "agentic");
  assert.equal(flow.agent?.subject, "connection");
  assert.equal(flow.style?.id, "agentic_workspace");
  assert.deepEqual(flow.agent?.widgets.map((w) => [w.id, w.source]), [["connection", "host"], ["connection_settings", "host"]]);
  assert.equal(flow.agent?.open, "connection");
  assert.doesNotMatch(JSON.stringify(entry), /company ?cam/i);
  assert.match(flow.agent!.instructions, /never typed in the chat/i);
});

test("a connection conversation is the person's own, keyed by the connection", async () => {
  const { agenticSubject, agenticAbout } = await import("../flows/agentic.js");
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  const flow = flowDefinitionSchema.parse(snapshot().data.definition);
  assert.equal(agenticSubject(flow, "connection_custom", { connection_key: "new_ab12" }, "u1"), "agentic-flow:connection_custom:u1.new_ab12");
  assert.deepEqual(agenticAbout(flow, "u1.conn_9"), { connection_key: "conn_9" });
  assert.throws(() => agenticSubject(flow, "connection_custom", {}, "u1"), /works on a connection/);
  assert.throws(() => agenticSubject(flow, "connection_custom", { connection_key: "../x" }, "u1"));
});

test("a new conversation is linked to the connection its first draft makes, and the widget is shown after each tool", async () => {
  const custom = await import("../integrations/custom-flow.js");
  const { save } = await import("../integrations/storage.js");
  const org = "org_custom";
  await save(org, "connection", "conn_1", { name: "Supplier", enabled: false });
  await save(org, "connection", "conn_2", { name: "Other", enabled: false });
  const run = (key: string, user = "u1") => ({ ctx: { orgId: org, userId: user }, scratch: { threadSubjectId: `agentic-flow:connection_custom:${user}.${key}` }, renders: [] as any[] }) as any;
  const r = run("new_aa");
  assert.equal(custom.customBuildKey(r), "new_aa");
  assert.equal(await custom.buildConnectionId(org, "u1", "new_aa"), "");
  await custom.showBuild(r, "conn_1", { secure_form: "creq_1" });
  assert.deepEqual(r.renders, [{ type: "agentic_widget", widget: "connection", open: true, set: { connection_id: "conn_1", secure_form: "creq_1" } }]);
  assert.equal(await custom.buildConnectionId(org, "u1", "new_aa"), "conn_1");
  assert.equal(await custom.buildKeyOf(org, "u1", "conn_1"), "new_aa");
  // Someone else's key, or a connection opened from the list, keys by the connection itself.
  assert.equal(await custom.buildConnectionId(org, "u2", "new_aa"), "");
  assert.equal(await custom.buildKeyOf(org, "u2", "conn_1"), "conn_1");
  assert.equal(await custom.buildConnectionId(org, "u2", "conn_1"), "conn_1");
  // A conversation stays with its connection: another connection's tool does not take it over.
  const again = run("new_aa");
  await custom.showBuild(again, "conn_2");
  assert.deepEqual(again.renders, []);
  // Outside the flow nothing is shown.
  const plain = { ctx: { orgId: org, userId: "u1" }, scratch: { threadSubjectId: "connection:setup" }, renders: [] } as any;
  assert.equal(custom.customBuildKey(plain), "");
  await custom.showBuild(plain, "conn_1");
  assert.deepEqual(plain.renders, []);
});

test("a test keeps the outcome and the sample's shape, never its values", async () => {
  const custom = await import("../integrations/custom-flow.js");
  const ctx = { orgId: "org_custom", userId: "u1" } as any;
  await custom.recordedTest(ctx, "conn_1", "orders", async () => ({ value: { orders: [{ id: 1, total: 99, customer: "Jane" }, { id: 2 }] } }));
  const ok = await custom.lastTest("org_custom", "conn_1");
  assert.equal(ok?.ok, true);
  assert.equal(ok?.count, 2);
  assert.deepEqual(ok?.fields, ["id", "total", "customer"]);
  assert.doesNotMatch(JSON.stringify(ok), /Jane|99/);
  await assert.rejects(custom.recordedTest(ctx, "conn_1", "orders", async () => { throw new Error("401 Unauthorized"); }), /401/);
  const failed = await custom.lastTest("org_custom", "conn_1");
  assert.equal(failed?.ok, false);
  assert.match(String(failed?.error), /401/);
  assert.deepEqual(custom.sampleShape([{ a: 1 }]), { kind: "list", count: 1, fields: ["a"] });
  assert.deepEqual(custom.sampleShape({ a: 1, b: 2 }), { kind: "record", fields: ["a", "b"] });
});

test("the library lists every built-in service by its row and guidance for common custom ones", async () => {
  const { searchLibrary } = await import("../integrations/library.js");
  const all = await searchLibrary("org_custom", "");
  assert.ok(all.some((e: any) => e.service === "google_calendar"));
  assert.ok(all.some((e: any) => e.id === "abc-supply" && e.status === "guidance"));
  assert.deepEqual(await searchLibrary("org_custom", "companycam"), []);
  assert.equal(((await searchLibrary("org_custom", "gmb"))[0] as any).service, "google");
  assert.equal(((await searchLibrary("org_custom", "zapier"))[0] as any).id, "zapier-make");
});
