import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// What a web node does when the compatibility host, which owns the campaign ledger, does not answer
// (docs/scaling/compatibility-host.md).
const root = mkdtempSync(path.join(tmpdir(), "firstmeasure-referral-outage-"));
process.env.FIRSTMATE_ENV = "test";
process.env.PLATFORM_STORAGE_ROOT = path.join(root, "platform");
process.env.CRM_STORAGE_ROOT = path.join(root, "crm");
process.env.PLATFORM_HEARTBEAT_DISABLED = "1";

const web = { deploymentTopology: "cluster", clusterNodeRole: "web", legacyServiceUrl: "http://10.255.255.1", legacyProxySecret: "test-private-secret" } as const;

test.after(() => rmSync(root, { recursive: true, force: true }));

test("an unreachable compatibility host is the service's own 503, never the socket error", async () => {
  const { createReferralService } = await import("../internal/crm/referrals_service.js");
  const service = createReferralService(web, (async () => { throw new TypeError("fetch failed: connect ECONNREFUSED 10.255.255.1:80"); }) as typeof fetch);
  await assert.rejects(service.customerReferralStatus("org_test" as never), (error: any) => {
    assert.equal(error.code, "referral_service_unavailable");
    assert.equal(error.statusCode ?? error.status, 503);
    assert.doesNotMatch(String(error.message), /10\.255|ECONNREFUSED|fetch failed/);
    return true;
  });
});

test("after one unanswered call a web node stops trying for a moment, then tries again", async () => {
  const { createReferralService } = await import("../internal/crm/referrals_service.js");
  let clock = 1_000_000;
  let calls = 0;
  let down = true;
  const request = (async () => {
    calls += 1;
    if (down) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    return new Response(JSON.stringify({ found: false }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const service = createReferralService(web, request, { now: () => clock, pauseMs: 10_000 });

  await assert.rejects(service.publicAcquisitionLookup({ cid: "main" }), /temporarily unavailable/);
  assert.equal(calls, 1);
  // Signups during the outage do not each wait for the timeout.
  await assert.rejects(service.completeAcquisitionSignup({ org_id: "org_test", email: "a@example.test" } as any), /temporarily unavailable/);
  await assert.rejects(service.customerReferralStatus("org_test" as never), /temporarily unavailable/);
  assert.equal(calls, 1, "calls inside the pause must not reach the network");

  clock += 10_001;
  down = false;
  assert.deepEqual(await service.publicAcquisitionLookup({ cid: "main" }), { found: false });
  assert.equal(calls, 2);
  assert.deepEqual(await service.publicAcquisitionLookup({ cid: "main" }), { found: false });
  assert.equal(calls, 3, "an answer ends the pause");
});

test("a host that answers with an error is not paused: the next call still reaches it", async () => {
  const { createReferralService } = await import("../internal/crm/referrals_service.js");
  let calls = 0;
  const request = (async () => { calls += 1; return new Response("{}", { status: 500 }); }) as typeof fetch;
  const service = createReferralService(web, request);
  await assert.rejects(service.customerReferralStatus("org_test" as never), /temporarily unavailable/);
  await assert.rejects(service.customerReferralStatus("org_test" as never), /temporarily unavailable/);
  assert.equal(calls, 2);
});

test("the compatibility host and a single-node install call the ledger directly and never pause", async () => {
  const { createReferralService } = await import("../internal/crm/referrals_service.js");
  let calls = 0;
  const request = (async () => { calls += 1; throw new Error("must not be called"); }) as typeof fetch;
  const local = createReferralService({ ...web, clusterNodeRole: "legacy" }, request);
  const found = await local.publicAcquisitionLookup({ cid: "no-such-campaign" });
  assert.equal(typeof found, "object");
  assert.equal(calls, 0);
});
