// Scaling audit 2026-12-04: the completion log line names the route, the organization and the request's database
// use, and an organization can be capped on requests in flight (off unless ORG_INFLIGHT_LIMIT is set).
import assert from "node:assert/strict";
import test from "node:test";

process.env.ORG_INFLIGHT_LIMIT = "2";
process.env.ORG_INFLIGHT_RETRY_AFTER_SECONDS = "7";

const { default: Fastify } = await import("fastify");
const context = await import("../src/request_context.js");

function buildTestApp(lines: string[]) {
  const app = Fastify({
    logger: { level: "info", serializers: { res: context.completionLogFields }, stream: { write: (line: string) => { lines.push(line); } } }
  });
  context.installRequestContext(app);
  return app;
}
const completed = (lines: string[]) => lines.map((line) => JSON.parse(line)).filter((entry) => entry.msg === "request completed");

test("the completion line carries method, route pattern, organization and database use, and no address or query", async () => {
  const lines: string[] = [];
  const app = buildTestApp(lines);
  app.post("/v1/things/:thingId/notes", async (request) => {
    // After the body was parsed and across awaits, checkouts still belong to this request.
    await new Promise((resolve) => setTimeout(resolve, 5));
    context.notePostgresCheckout(12.4);
    await Promise.all([1, 2].map(async () => { await null; context.notePostgresCheckout(1); }));
    context.noteRequestOrganization("org_alpha", 0);
    return { ok: true, body: request.body };
  });
  try {
    const [first, second] = await Promise.all([
      app.inject({ method: "POST", url: "/v1/things/secret-id-123/notes?email=person@example.test", payload: { note: "private text" } }),
      app.inject({ method: "POST", url: "/v1/things/other/notes", payload: { note: "x" } })
    ]);
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);
    const entries = completed(lines);
    assert.equal(entries.length, 2);
    for (const entry of entries) {
      assert.deepEqual(entry.res, { statusCode: 200, method: "POST", route: "/v1/things/:thingId/notes", org: "org_alpha", db_checkouts: 3, db_wait_ms: 14 });
      assert.equal(typeof entry.responseTime, "number");
      assert.ok(!JSON.stringify(entry).includes("secret-id-123"));
      assert.ok(!JSON.stringify(entry).includes("example.test"));
      assert.ok(!JSON.stringify(entry).includes("private text"));
    }
    assert.equal(context.organizationRequestsInFlight("org_alpha"), 0, "places are returned when responses end");

    const missing = await app.inject({ method: "GET", url: "/v1/nothing/here?token=abc" });
    assert.equal(missing.statusCode, 404);
    const last = completed(lines).at(-1);
    assert.equal(last.res.route, "unmatched");
    assert.equal(last.res.org, null);
    assert.ok(!JSON.stringify(last).includes("token=abc"));
  } finally {
    await app.close();
  }
});

test("work outside a request is not counted against any request", () => {
  assert.equal(context.currentRequestRecord(), null);
  context.notePostgresCheckout(5);
  context.noteRequestOrganization("org_alpha");
  assert.equal(context.organizationRequestsInFlight("org_alpha"), 0);
  context.runWithRequestRecord((record) => {
    context.notePostgresCheckout(5);
    assert.equal(record.db_checkouts, 1);
  });
});

test("with a limit set, an organization's extra requests in flight get 429 and Retry-After; other organizations and streams do not", async () => {
  const lines: string[] = [];
  const app = buildTestApp(lines);
  const gates: Array<() => void> = [];
  app.get("/v1/orgs/:orgId/slow", async (request) => {
    context.noteRequestOrganization((request.params as { orgId: string }).orgId);
    // Reading the session twice in one request takes one place, not two.
    context.noteRequestOrganization((request.params as { orgId: string }).orgId);
    await new Promise<void>((resolve) => gates.push(resolve));
    return { ok: true };
  });
  app.setErrorHandler((error, _request, reply) => {
    const failure = error as { statusCode?: number; code?: string; message?: string };
    return reply.code(failure.statusCode ?? 500).send({ ok: false, error: failure.code, message: failure.message });
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  try {
    const held = [app.inject({ method: "GET", url: "/v1/orgs/org_busy/slow" }), app.inject({ method: "GET", url: "/v1/orgs/org_busy/slow" })];
    await settle();
    assert.equal(context.organizationRequestsInFlight("org_busy"), 2);

    const refused = await app.inject({ method: "GET", url: "/v1/orgs/org_busy/slow" });
    assert.equal(refused.statusCode, 429);
    assert.equal(refused.headers["retry-after"], "7");
    assert.equal(refused.json().error, "organization_busy");
    assert.equal(context.organizationRequestsInFlight("org_busy"), 2, "a refused request takes no place");
    assert.equal(completed(lines).at(-1).res.limited, true);

    // A long-lived event stream is not a request in flight.
    const stream = app.inject({ method: "GET", url: "/v1/orgs/org_busy/slow", headers: { accept: "text/event-stream" } });
    // Another organization is unaffected.
    const other = app.inject({ method: "GET", url: "/v1/orgs/org_quiet/slow" });
    await settle();
    assert.equal(gates.length, 4);
    assert.equal(context.organizationRequestsInFlight("org_busy"), 2);
    assert.equal(context.organizationRequestsInFlight("org_quiet"), 1);

    gates.splice(0).forEach((open) => open());
    for (const response of await Promise.all([...held, stream, other])) assert.equal(response.statusCode, 200);
    assert.equal(context.organizationRequestsInFlight("org_busy"), 0);
    assert.equal(context.organizationRequestsInFlight("org_quiet"), 0);

    // With places free again the organization is served.
    const again = app.inject({ method: "GET", url: "/v1/orgs/org_busy/slow" });
    await settle();
    gates.splice(0).forEach((open) => open());
    assert.equal((await again).statusCode, 200);
  } finally {
    gates.splice(0).forEach((open) => open());
    await app.close();
  }
});

test("the limit is off by default: explicit 0 never refuses", () => {
  context.runWithRequestRecord(() => context.noteRequestOrganization("org_free", 0));
  for (let index = 0; index < 50; index += 1) {
    context.runWithRequestRecord((record) => {
      context.noteRequestOrganization("org_free", 0);
      assert.equal(record.limited, false);
    });
  }
});
