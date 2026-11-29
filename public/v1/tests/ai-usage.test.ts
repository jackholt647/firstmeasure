import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { createHmac } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";

// The internal AI usage ledger (docs/architecture/ai-usage.md): every provider call is a row with its counts and who
// it was for; cost comes from the config library's ai_model_price entries; only staff administrators read it.
let ledger: typeof import("../ai-usage/ledger.js");
let context: typeof import("../ai-usage/context.js");
let report: typeof import("../ai-usage/report.js");
let prices: typeof import("../ai-usage/prices.js");
let client: typeof import("../src/openai/responses.js");
const realFetch = globalThis.fetch;

before(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ai-usage-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1",
    CUSTOMER_CALL_WORKER_DISABLED: "1", OPENAI_API_KEY: "sk-test-ai-usage", PLATFORM_STORAGE_ROOT: path.join(root, "platform"),
    CRM_STORAGE_ROOT: path.join(root, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "measure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "measure/index.sqlite"), MESSAGING_STORAGE_ROOT: path.join(root, "messaging"),
    PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), V1_LOG_LEVEL: "error"
  });
  ledger = await import("../ai-usage/ledger.js");
  context = await import("../ai-usage/context.js");
  report = await import("../ai-usage/report.js");
  prices = await import("../ai-usage/prices.js");
  client = await import("../src/openai/responses.js");
  (await import("../config-library/kinds/index.js")).registerAllLibraryKinds();
});
after(async () => {
  globalThis.fetch = realFetch;
  await ledger.flushAiUsage();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
});

function stubOpenAI(body: Record<string, unknown>, status = 200) {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
}
async function rows(where: string, ...values: string[]) {
  await ledger.flushAiUsage();
  return ledger.aiUsageStore().prepare(`SELECT * FROM platform_ai_usage_events WHERE ${where} ORDER BY created_at`).all(...values);
}

test("the shared OpenAI client records every call with its tokens, media and attribution", async () => {
  stubOpenAI({ model: "gpt-5.6-luna-2026-07-09", output_text: "ok", usage: { input_tokens: 1200, input_tokens_details: { cached_tokens: 200 }, output_tokens: 300, output_tokens_details: { reasoning_tokens: 100 } } });
  await context.withAiUsage({ organization_id: "org_a", user_id: "user_a", app: "docs" }, () => client.requestOpenAIResponse({
    model: "gpt-5.6-luna",
    input: [{ role: "user", content: [{ type: "input_text", text: "Read this" }, { type: "input_image", image_url: "data:image/png;base64,AA" }, { type: "input_file", file_data: "data:application/pdf;base64,AA" }] }]
  }, { usage: { purpose: "document_extraction" } }));
  stubOpenAI({ error: { message: "rate limited" } }, 429);
  await context.withAiUsage({ organization_id: "org_a", user_id: "user_a" }, () => client.requestOpenAIResponse({ model: "gpt-5.6-luna", input: "hi" }, { usage: { purpose: "terminology" } }));
  const [first, failed] = await rows("organization_id = ?", "org_a");
  assert.equal(first!.model, "gpt-5.6-luna-2026-07-09");
  assert.deepEqual([first!.user_id, first!.app, first!.purpose, first!.endpoint], ["user_a", "docs", "document_extraction", "responses"]);
  assert.deepEqual([Number(first!.input_tokens), Number(first!.cached_input_tokens), Number(first!.output_tokens), Number(first!.reasoning_tokens)], [1200, 200, 300, 100]);
  assert.deepEqual([Number(first!.images), Number(first!.files), first!.modality, Number(first!.ok)], [1, 1, "text+image+file", 1]);
  assert.deepEqual([Number(failed!.ok), Number(failed!.status), failed!.modality, Number(failed!.input_tokens)], [0, 429, "text", 0]);
});

test("a scope that names another organization does not charge the signed-in person", () => {
  context.withAiUsage({ organization_id: "org_signed_in", user_id: "person", app: "portal" }, () => {
    assert.deepEqual(context.currentAiUsage(), { organization_id: "org_signed_in", user_id: "person", app: "portal", purpose: "", route: "" });
    context.withAiUsage({ organization_id: "org_queued" }, () => {
      const who = context.currentAiUsage({ purpose: "media_description" });
      assert.deepEqual([who.organization_id, who.user_id, who.app, who.purpose], ["org_queued", "", "portal", "media_description"]);
    });
  });
  assert.equal(context.appFromRoute("/v1/firstmeasure/projects/:id"), "firstmeasure");
  assert.equal(context.appFromRoute("/v1/platform/assistant/threads/:id"), "platform/assistant");
});

test("a request's route, app and signed-in person reach a call made after its body is parsed", async () => {
  const app = Fastify();
  context.installAiUsageContext(app);
  app.post("/v1/materials/orders/:id/read", async (request) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    context.noteAiUsageActor("org_request", "user_request");
    stubOpenAI({ model: "gpt-5-nano", usage: { input_tokens: 10, output_tokens: 2 } });
    await client.requestOpenAIResponse({ model: "gpt-5-nano", input: String((request.body as { text: string }).text) }, { usage: { purpose: "supplier_price_sheet" } });
    return { ok: true };
  });
  const response = await app.inject({ method: "POST", url: "/v1/materials/orders/o1/read", payload: { text: "x".repeat(200_000) } });
  assert.equal(response.statusCode, 200);
  const [row] = await rows("organization_id = ?", "org_request");
  assert.deepEqual([row!.user_id, row!.app, row!.purpose, row!.route], ["user_request", "materials", "supplier_price_sheet", "POST /v1/materials/orders/:id/read"]);
  await app.close();
});

test("a call made inside a transaction that rolls back is still recorded", async () => {
  const { openSqlStore } = await import("../platform/sql_store.js");
  const store = openSqlStore({ id: "ai-usage-test-tx", filename: path.join(process.env.PLATFORM_STORAGE_ROOT!, "tx.sqlite"), initialize: async (db) => { await db.exec("CREATE TABLE IF NOT EXISTS t (id TEXT)"); } });
  stubOpenAI({ model: "gpt-5-nano", usage: { input_tokens: 5, output_tokens: 1 } });
  await assert.rejects(store.transaction(async () => {
    await context.withAiUsage({ organization_id: "org_rollback" }, () => client.requestOpenAIResponse({ model: "gpt-5-nano", input: "x" }));
    await ledger.flushAiUsage();
    throw new Error("roll back");
  }));
  assert.equal((await rows("organization_id = ?", "org_rollback")).length, 1);
  await store.close();
});

test("costs come from the price entries, by dated version, cached share, modality and long-context tier", () => {
  const table = prices.priceTable();
  const luna = prices.priceFor(table, "openai", "gpt-5.6-luna-2026-07-09");
  assert.equal(luna?.id, "openai:gpt-5.6-luna");
  assert.equal(prices.priceFor(table, "openai", "gpt-5.6-luna-mini"), null, "another model is not a dated version");
  const counts = { input_tokens: 1_000_000, cached_input_tokens: 500_000, audio_input_tokens: 0, image_input_tokens: 0, output_tokens: 1_000_000, audio_output_tokens: 0, image_output_tokens: 0, audio_seconds: 0, units: 0 };
  const price = { provider: "openai" as const, models: ["m"], usd_per_million_tokens: { input: 2, cached_input: 0.5, output: 10 }, long_context: { above_input_tokens: 272_000, usd_per_million_tokens: { input: 4, output: 15 } }, source: "test", checked_on: "2026-11-29" };
  assert.equal(prices.costOf(price, counts, false), 0.5 * 2 + 0.5 * 0.5 + 10);
  // Long: no long cached rate, so cached input is priced at the long input rate.
  assert.equal(prices.costOf(price, counts), 0.5 * 4 + 0.5 * 4 + 15);
  const realtime = { provider: "openai" as const, models: ["r"], usd_per_million_tokens: { input: 0.6, output: 2.4, audio_input: 10, audio_output: 20 }, source: "test", checked_on: "2026-11-29" };
  assert.equal(prices.costOf(realtime, { ...counts, input_tokens: 2_000_000, cached_input_tokens: 0, audio_input_tokens: 1_000_000, output_tokens: 1_000_000, audio_output_tokens: 1_000_000 }), 0.6 + 10 + 20);
  assert.equal(prices.costOf(realtime, { ...counts, input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, units: 1 }), null, "a session with no unit price is unpriced");
});

test("the report groups calls with costs and lists models without a price", async () => {
  ledger.recordAiUsage({ provider: "openai", endpoint: "responses", model: "gpt-5-nano", ok: true, input_tokens: 2_000_000, output_tokens: 1_000_000, attribution: { organization_id: "org_report", app: "email", purpose: "lead_email_extraction" } });
  ledger.recordAiUsage({ provider: "gemini", endpoint: "embeddings", model: "gemini-embedding-2", ok: true, images: 10, units: 10, estimated: true, attribution: { organization_id: "org_report", app: "photos", purpose: "photo_search_index" } });
  ledger.recordAiUsage({ provider: "openai", endpoint: "live_session", model: "gpt-live-1", ok: true, units: 1, audio_clips: 1, attribution: { organization_id: "org_report", app: "platform/assistant", purpose: "assistant_voice_session" } });
  const result = await report.aiUsageReport({ from: "2000-01-01T00:00:00.000Z", to: "2100-01-01T00:00:00.000Z", group: ["app"], filters: { organization_id: "org_report" }, limit: 50 });
  const byApp = Object.fromEntries(result.rows.map((row) => [row.app, row]));
  assert.equal(result.totals.calls, 3);
  assert.ok(Math.abs(byApp.email!.cost_usd - (2 * 0.05 + 0.4)) < 1e-9);
  assert.ok(Math.abs(byApp.photos!.cost_usd - 10 * 0.00012) < 1e-12);
  assert.equal(byApp["platform/assistant"]!.unpriced_calls, 1);
  assert.deepEqual(result.unpriced_models, [{ provider: "openai", model: "gpt-live-1", calls: 1 }]);
  const byModality = await report.aiUsageReport({ ...result, group: ["modality"], filters: { organization_id: "org_report" }, limit: 50 });
  assert.deepEqual(byModality.rows.map((row) => row.modality).sort(), ["audio", "image", "text"]);
});

test("the report is for staff administrators only", async () => {
  const { declaredRouteAccess } = await import("../platform/security/route-access.js");
  const app = await (await import("../src/app.js")).buildApp();
  await app.ready();
  for (const url of ["/v1/internal/ai-usage", "/v1/internal/ai-usage/calls", "/v1/internal/ai-usage/report"]) {
    assert.deepEqual(declaredRouteAccess("GET", url), { staff: "admin" }, url);
    assert.equal((await app.inject({ method: "GET", url })).statusCode, 401, `${url} refuses anonymous callers`);
  }
  // A customer organization's owner is not staff.
  const storage = await import("../platform/storage.js");
  await storage.createOrganization({ id: "org_customer_owner", name: "Customer" });
  const identity = await storage.createIdentity({ email: "owner@ai-usage.test", name: "Owner" });
  await storage.addIdentityMembership(String(identity.id), "org_customer_owner", "owner", "owner");
  await storage.upsertDocument("org_customer_owner", "users", { id: "owner", data: { identity_id: identity.id, email: identity.email, status: "active" } });
  const session = await storage.createAuthSession({ identity_id: identity.id, organization_id: "org_customer_owner", user_id: "owner", role: "owner" });
  const { env } = await import("../src/config/env.js");
  const cookie = `fm_platform_session=${session.sessionId}.${createHmac("sha256", env.platformSessionSecret).update(session.sessionId).digest("base64url")}`;
  assert.equal((await app.inject({ method: "GET", url: "/v1/internal/ai-usage/report", headers: { cookie } })).statusCode, 403);
  await app.close();
});

test("every server file that calls an AI provider directly records its usage", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  const root = path.resolve(import.meta.dirname, "..");
  const skip = new Set(["node_modules", "dist", "tests", "storage", "cloudflare-email-worker"]);
  const missing: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) { if (!skip.has(entry.name) && !entry.name.startsWith(".")) await walk(path.join(dir, entry.name)); continue; }
      if (!entry.name.endsWith(".ts") || entry.name.endsWith(".d.ts")) continue;
      const file = path.join(dir, entry.name);
      const source = await readFile(file, "utf8");
      if (/api\.openai\.com|generativelanguage\.googleapis\.com/.test(source) && !/recordAiUsage\(/.test(source)) missing.push(path.relative(root, file));
    }
  };
  await walk(root);
  assert.deepEqual(missing, [], "call providers through src/openai/responses.ts, or record each call with recordAiUsage (docs/architecture/ai-usage.md)");
});
