// Scaling audit 2026-12-04: 128 MB bodies only where uploads need them; 16 MB everywhere else.
import assert from "node:assert/strict";
import test from "node:test";

import { buildApp } from "../src/app.js";
import { UPLOAD_BODY_ROUTES, uploadBodyLimitRoutes, uploadBodyRule } from "../src/body_limits.js";

test("every upload rule matches a registered route, and ordinary routes are not among them", async () => {
  const app = await buildApp();
  try {
    await app.ready();
    const kept = uploadBodyLimitRoutes();
    for (const rule of UPLOAD_BODY_ROUTES) {
      // A rule that matches nothing means its route was renamed and lost the upload limit.
      assert.ok(kept.some((route) => rule.pattern.test(route.split(" ")[1] ?? "")), `no registered route matches ${rule.pattern}`);
    }
    for (const route of [
      "POST /v1/platform/organizations/:orgId/media",
      "POST /v1/platform/portal-action",
      "POST /v1/firstmeasure/projects/:id/artifacts",
      "POST /v1/firstmeasure/projects/:id/editor/save",
      "POST /v1/documents/organizations/:orgId/documents/ingest"
    ]) assert.ok(kept.includes(route), `${route} keeps the upload limit`);
    // A route with its own limit keeps it and is not replaced.
    assert.ok(!kept.includes("PUT /v1/firstmeasure/projects/:id/pdf-state"));
    for (const url of [
      "/v1/platform/organizations/:orgId/:collection",
      "/v1/platform/auth/login",
      "/v1/platform/organizations/:orgId/events/poll",
      "/v1/work/organizations/:orgId/nodes",
      "/v1/firstmeasure/projects/:id"
    ]) assert.equal(uploadBodyRule(url), null, `${url} has the default limit`);
  } finally {
    await app.close();
  }
});

test("a body over the default limit is refused on an ordinary route and accepted for parsing on an upload route", async () => {
  const app = await buildApp();
  try {
    const payload = JSON.stringify({ filler: "x".repeat(17 * 1024 * 1024) });
    const headers = { "content-type": "application/json" };
    const ordinary = await app.inject({ method: "POST", url: "/v1/platform/auth/login", headers, payload });
    assert.equal(ordinary.statusCode, 413);
    const small = await app.inject({ method: "POST", url: "/v1/platform/auth/login", headers, payload: JSON.stringify({ filler: "x".repeat(1024 * 1024) }) });
    assert.notEqual(small.statusCode, 413, "an ordinary body is untouched");
    const upload = await app.inject({ method: "POST", url: "/v1/platform/organizations/org_none/media", headers, payload });
    assert.notEqual(upload.statusCode, 413, "refused for another reason (not signed in), not for its size");
  } finally {
    await app.close();
  }
});
