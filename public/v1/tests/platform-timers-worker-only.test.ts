import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Scaling audit 2026-12-04: recurring lanes run once on the platform worker in a
// cluster, not in every HTTP process.
test("a clustered HTTP process starts no platform timers; a single process and the worker keep theirs", async () => {
  const { env } = await import("../src/config/env.js");
  const { platformTimersRunOnWorker } = await import("../platform/runtime.js");
  const previous = { topology: env.deploymentTopology, role: process.env.PLATFORM_PROCESS_ROLE };
  try {
    delete process.env.PLATFORM_PROCESS_ROLE;
    Object.assign(env, { deploymentTopology: "single" });
    assert.equal(platformTimersRunOnWorker(), false, "one process does everything");
    Object.assign(env, { deploymentTopology: "cluster" });
    assert.equal(platformTimersRunOnWorker(), true, "web and compatibility replicas leave the lanes to the worker");
    const { startAssistantAgentLane } = await import("../assistant/agent/agents.js");
    assert.equal(startAssistantAgentLane(), false);
    process.env.PLATFORM_PROCESS_ROLE = "worker";
    assert.equal(platformTimersRunOnWorker(), false, "the worker owns them");
  } finally {
    Object.assign(env, { deploymentTopology: previous.topology });
    if (previous.role === undefined) delete process.env.PLATFORM_PROCESS_ROLE; else process.env.PLATFORM_PROCESS_ROLE = previous.role;
  }
});

test("every lane taken off the HTTP processes is a platform worker task, and its HTTP timer is guarded", async () => {
  const read = (file: string) => readFile(new URL(`../${file}`, import.meta.url), "utf8");
  const worker = await read("src/platform_worker.ts");
  for (const name of ["notification-delivery", "platform-heartbeat", "platform-billing", "signing-outbox", "collaboration-events",
    "collaboration-payments", "collaboration-contacts", "assistant-agents", "payments-autopay", "integrations", "integration-sync",
    "integration-leads", "integration-descriptions", "reporting", "work-scheduler"]) {
    assert.match(worker, new RegExp(`name: ["']${name}["']`), `${name} runs on the worker`);
  }
  for (const file of ["platform/notifications/api.ts", "platform/api.ts", "documents/api.ts", "collaboration/api.ts", "assistant/agent/agents.ts", "payments/autopay.ts"]) {
    const source = await read(file);
    const guard = source.indexOf("platformTimersRunOnWorker()", source.indexOf("\n"));
    assert.ok(guard > 0, `${file} checks platformTimersRunOnWorker`);
    assert.ok(source.indexOf("setInterval(", guard) > guard && source.indexOf("setInterval(", guard) - guard < 700, `${file} guards its timer`);
  }
});
