// The schedule sweep runs on the platform worker, which never loads the comms or chat routes whose imports register
// their capabilities. scheduling/actions.ts loads them itself; otherwise a scheduled text or email checks an unknown
// key there, reads it as off and is skipped ("switched off for this organization"). Run alone, in a fresh process.
import test from "node:test";
import assert from "node:assert/strict";

test("loading scheduling/actions.js alone defines the capabilities its runners check", async () => {
  await import("../scheduling/actions.js");
  const { capabilityDefinition } = await import("../platform/capabilities.js");
  for (const key of ["apps.comms", "comms.sms", "comms.email", "crm.views"]) assert.ok(capabilityDefinition(key), `${key} is defined`);
});
