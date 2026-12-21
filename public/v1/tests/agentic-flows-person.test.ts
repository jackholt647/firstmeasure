// An agentic flow whose conversation is the person's own (GP-680, notification settings in the agentic workspace):
// agent.subject `person` keys one conversation per person, `agentic-flow:<flow>:~<user id>`, never shared.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

const root = await mkdtemp(path.join(os.tmpdir(), "agentic-person-"));
Object.assign(process.env, { NODE_ENV: "test", V1_LOG_LEVEL: "error", PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
// The app first, as it starts (the flow modules' imports are circular otherwise).
before(async () => { await import("../src/app.js").catch(() => null); });
after(async () => { await closePlatformFixtureStores(); await rm(root, { recursive: true, force: true }).catch(() => {}); });

const definition = {
  schema_version: 2, name: "Notifications", kind: "agentic", audience: "staff",
  style: { id: "agentic_workspace", params: { container: "host", chat_side: "left" } },
  start: "configure", steps: [{ id: "configure", title: "Configure", blocks: [], agent: { say: [], instructions: "Help.", widgets: ["notifications"] }, next: null }],
  outcomes: [], entry: {},
  agent: { title: "Notifications", instructions: "Help them set up their own notifications.", open: "notifications",
    opening: [{ content: "Describe a notification you'd like to receive." }],
    widgets: [{ id: "notifications", label: "Notifications", source: "host" }], ensure: [], subject: "person" }
};

test("a person flow keeps one conversation per person", async () => {
  const { agenticSubject, parseAgenticSubject, personalParts } = await import("../flows/agentic.js");
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  const flow = flowDefinitionSchema.parse(definition);
  assert.equal(flow.agent?.subject, "person");
  const mine = agenticSubject(flow, "notifications", {}, "u1");
  assert.equal(mine, "agentic-flow:notifications:~u1");
  assert.notEqual(agenticSubject(flow, "notifications", {}, "u2"), mine);
  // A record passed by the caller never makes it someone else's.
  assert.equal(agenticSubject(flow, "notifications", { project_id: "p1" } as never, "u1"), mine);
  assert.equal(personalParts(parseAgenticSubject(mine)!.record)?.userId, "u1");
  assert.throws(() => agenticSubject(flow, "notifications", {}, ""), /works on a person/);
});
