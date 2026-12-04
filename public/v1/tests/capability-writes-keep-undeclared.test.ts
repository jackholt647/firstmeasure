import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// This process imports the platform's own declarations but never the assistant's, comms' or chat's (which a module
// registers when it is imported), like the worker that runs a demo company's history.
const root = await mkdtemp(path.join(os.tmpdir(), "capability-writes-"));
Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", V1_LOG_LEVEL: "error" });
after(async () => { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined); });

test("a capability write keeps the stored switches this process has no declaration for", async () => {
  await import("../platform/capability_defs.js");
  const capabilities = await import("../platform/capabilities.js");
  const storage = await import("../platform/storage.js");
  assert.equal(capabilities.capabilityDefinition("money.merchant_processing")?.key, "money.merchant_processing");

  const orgId = String((await storage.createOrganization({ name: "Capability writes" }) as any).id);
  await storage.saveGlobal(orgId, { data: { app_flags: { apps: { assistant: true, comms: false }, assistant: { actions: true }, money: { merchant_processing: false } } } });

  await capabilities.saveCapabilityValues(orgId, { "money.merchant_processing": true });

  const flags = ((await storage.readGlobal(orgId)).data as any).app_flags;
  assert.equal(flags.money.merchant_processing, true, "the write itself");
  assert.equal(flags.apps.assistant, true, "the assistant stays on");
  assert.equal(flags.apps.comms, false);
  assert.equal(flags.assistant.actions, true);
});
