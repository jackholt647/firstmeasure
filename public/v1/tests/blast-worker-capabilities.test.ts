// The worker's schedule sweep starts prepared blasts by loading comms/blast.js alone (docs/architecture/blasts.md). The
// comms capabilities register only as a side effect, so blast.js must load them itself: otherwise `comms.email` is an
// unknown key in the worker and every scheduled email is skipped as "Email is switched off".
import test from "node:test";
import assert from "node:assert/strict";

test("loading comms/blast.js alone defines the capabilities its writers check", async () => {
  await import("../comms/blast.js");
  const { capabilityDefinition } = await import("../platform/capabilities.js");
  for (const key of ["apps.comms", "comms.sms", "comms.email"]) assert.ok(capabilityDefinition(key), `${key} is defined`);
});
