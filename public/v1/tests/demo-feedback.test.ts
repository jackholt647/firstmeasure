import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// The demo company's customer feedback (development/demo-history/feedback.ts): written through the feedback domain at
// the times it happened, and read back by the Feedback app's Responses (GET /v1/feedback/organizations/:org/requests).

let app: any = null;
let storageRoot = "";
const DAY = 86_400_000;

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-demo-feedback-test-"));
  Object.assign(process.env, {
    NODE_ENV: "test", FIRSTMEASURE_DATA_ENVIRONMENT: "development", PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging"), V1_LOG_LEVEL: "error"
  });
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  const { closeWorkDatabase } = await import("../work/storage.js");
  await closeWorkDatabase();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => null);
});

test("the demo history asks 40 to 80 finished jobs of the last six months", async () => {
  const { planDemoHistory } = await import("../development/demo-history/plan.js");
  const { feedbackPlans, feedbackOutcome } = await import("../development/demo-history/feedback.js");
  const now = Date.parse("2026-12-03T18:00:00Z");
  const addresses = Array.from({ length: 397 }, (_, i) => ({ key: `cin-${i}`, address: `${100 + i} Example St, Cincinnati, OH 45248, USA`, city: "Cincinnati", squares: 18 + (i % 25) }));
  const asked = feedbackPlans(planDemoHistory({ now, addresses }), now);
  assert.ok(asked.length >= 40 && asked.length <= 80, `asked ${asked.length}`);
  const outcomes = asked.map((plan) => feedbackOutcome(plan, now)!).filter(Boolean);
  const rated = outcomes.filter((o) => o.rating > 0);
  assert.ok(rated.length / outcomes.length > 0.6, "most customers answered");
  assert.ok(outcomes.some((o) => !o.opened_at) && outcomes.some((o) => o.opened_at && !o.rated_at), "some never opened, some opened and left");
  assert.ok(rated.filter((o) => o.rating >= 4).length / rated.length >= 0.7, "mostly four and five stars");
  assert.ok(rated.some((o) => o.rating <= 2 && o.comment), "a few complaints");
  assert.deepEqual(asked.map((plan) => feedbackOutcome(plan, now)), outcomes, "deterministic");
});

test("seeded feedback reaches the Responses API, dated, and a second run writes nothing new", { timeout: 300_000 }, async () => {
  const { upsertDocument, readDocument } = await import("../platform/storage.js");
  const { saveProjectContacts } = await import("../contacts/records.js");
  const { seedDemoFeedback } = await import("../development/demo-history/feedback.js");
  const { prepareDemoClock } = await import("../development/demo-history/clock.js");
  const { owner } = await registerOwner();
  const orgId = owner.orgId;
  await prepareDemoClock();

  // 80 finished jobs over the last eight months, each a project with its customer.
  const now = Date.now();
  const firsts = ["Dana", "Luis", "Priya", "Tom", "Grace", "Omar", "Kelly", "Ben", "Rosa", "Hank"];
  const lasts = ["Whitaker", "Ortega", "Shah", "Brennan", "Liu", "Haddad", "Novak", "Price", "Alvarez", "Moore"];
  const plans = Array.from({ length: 80 }, (_, i) => ({
    key: `fb-${i}`, kind: i % 9 === 0 ? "repair" : "replacement", trades: i % 7 === 0 ? ["roofing", "gutters"] : ["roofing"],
    customer: { first: firsts[i % 10]!, last: lasts[(i * 3) % 10]!, phone: `+1513555${String(1000 + i)}`, email: `fb${i}@example.test` },
    completed_at: new Date(now - (2 + i * 3) * DAY).toISOString()
  })) as any[];
  for (const plan of plans) {
    const projectId = `project_fb_${plan.key}`;
    await upsertDocument(orgId, "projects", { id: projectId, data: { id: projectId, title: `${plan.customer.last} — Roof replacement`, branch_id: "default", status: "open" } });
    await saveProjectContacts(orgId, projectId, [{ name: `${plan.customer.first} ${plan.customer.last}`, phone: plan.customer.phone, email: plan.customer.email, primary: true }]);
  }
  const input = { orgId, branchId: "default", now, plans, projectId: (plan: any) => `project_fb_${plan.key}`, repName: () => "Derek Simmons" };
  const first = await seedDemoFeedback(input);
  assert.ok(first.created >= 40 && first.created <= 80, `created ${first.created}`);

  const response = await app.inject({ method: "GET", url: `/v1/feedback/organizations/${orgId}/requests`, headers: { cookie: owner.cookie } });
  assert.equal(response.statusCode, 200, response.body);
  const { requests, totals } = JSON.parse(response.body);
  assert.equal(requests.length, first.created);
  assert.equal(totals.sent, requests.length);
  assert.ok(totals.rated > requests.length / 2 && totals.average_rating >= 3.8 && totals.average_rating <= 4.8, JSON.stringify(totals));
  assert.ok(totals.review_clicks > 0);
  const statuses = new Set(requests.map((r: any) => r.status));
  for (const status of ["sent", "opened", "rated"]) assert.ok(statuses.has(status), `has ${status}`);
  const channels = new Set(requests.flatMap((r: any) => r.sends.map((s: any) => s.channel)));
  for (const channel of ["sms", "email", "portal"]) assert.ok(channels.has(channel), `sent by ${channel}`);
  assert.ok(requests.some((r: any) => r.rating > 0 && r.rating <= 2 && r.comment.length > 20), "complaints with words");
  for (const r of requests) {
    assert.ok(r.contact.name && r.project_title, "who and which project");
    // Dated when it happened, in order: sent, opened, rated, clicked.
    assert.ok(Date.parse(r.last_sent_at) < now && Date.parse(r.created_at) <= Date.parse(r.last_sent_at) + 60_000, `${r.id} sent in the past`);
    if (r.opened_at) assert.ok(r.opened_at >= r.last_sent_at);
    if (r.rated_at) assert.ok(r.opened_at && r.rated_at >= r.opened_at);
    for (const click of r.destination_clicks) assert.ok(click.at >= r.rated_at);
  }
  assert.ok(requests.some((r: any) => Date.parse(r.last_sent_at) < now - 150 * DAY), "spread over six months");
  const rated = requests.find((r: any) => r.rating > 0);
  const project = await readDocument(orgId, "projects", rated.project_id);
  assert.equal((project.data as any).feedback.rating, rated.rating, "the rating is on the project");

  const again = await seedDemoFeedback(input);
  assert.deepEqual({ created: again.created, opened: again.opened, rated: again.rated, clicks: again.clicks }, { created: 0, opened: 0, rated: 0, clicks: 0 });
  const after = JSON.parse((await app.inject({ method: "GET", url: `/v1/feedback/organizations/${orgId}/requests`, headers: { cookie: owner.cookie } })).body);
  assert.deepEqual(after.totals, totals);
});

async function registerOwner() {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const response = await app.inject({ method: "POST", url: "/v1/platform/auth/register", payload: {
    phone: nextTestPhone(), email: `demo-feedback-${suffix}@example.test`, password: "correct horse battery staple",
    name: "Demo Feedback Owner", company: "Demo Feedback Roofing", organization_id: `org_demo_feedback_${suffix}`
  } });
  assert.ok(response.statusCode < 400, response.body);
  const registered = JSON.parse(response.body);
  await enableExpandedPlatformFixture(registered.organization.id);
  const cookies = ([] as string[]).concat(response.headers["set-cookie"] || []);
  const cookie = cookies.map((value) => String(value).split(";")[0] || "").filter((value) => value.startsWith("fm_platform_session")).join("; ");
  return { owner: { orgId: String(registered.organization.id), cookie } };
}
