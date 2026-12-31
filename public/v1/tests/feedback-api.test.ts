import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

type TestClient = ReturnType<typeof createSessionClient>;

let app: any = null;
let storageRoot = "";

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = values.find((value) => value.startsWith(`${name}=`));
  return match?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    const response = await (app.inject as any)({
      method,
      url,
      payload,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {})
      }
    });
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [
        sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "",
        csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""
      ].filter(Boolean).join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    let data: any = null;
    try {
      data = response.body ? JSON.parse(response.body) : null;
    } catch {
      data = null;
    }
    return { statusCode: response.statusCode, body: response.body, data };
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return response.data;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-feedback-test-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.WORK_SCHEDULER_DISABLED = "1";
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  process.env.OPENAI_API_KEY = "";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.MESSAGING_STORAGE_ROOT = path.join(storageRoot, "messaging");
  process.env.V1_LOG_LEVEL = "error";
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  const { closeWorkDatabase } = await import("../work/storage.js");
  (await closeWorkDatabase());
  if (storageRoot) {
    try {
      await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error: any) {
      if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
    }
  }
});

async function registerOwner(client: TestClient) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(),
    email: `feedback-owner-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Feedback Test Owner",
    company: "Feedback API Test Org",
    organization_id: `org_feedback_${suffix}`
  });
  await enableExpandedPlatformFixture(registered.organization.id);
  return { orgId: String(registered.organization.id), userId: String(registered.user?.id || ""), suffix };
}

async function createProject(orgId: string, projectId: string, name: string) {
  const { upsertDocument } = await import("../platform/storage.js");
  await upsertDocument(orgId, "projects", {
    id: projectId,
    data: {
      id: projectId,
      title: `${name} Roof Replacement`,
      branch_id: "default",
      status: "open",
    }
  });
  // The customer is a contact linked to the project (contacts.md): project writes drop customer_* fields.
  const { saveProjectContacts } = await import("../contacts/records.js");
  await saveProjectContacts(orgId, projectId, [{ name, phone: "+12065551234", email: `${name.toLowerCase().replace(/\s+/g, ".")}@example.test`, primary: true }]);
}

test("feedback system: settings, request send, public rating, review routing", async () => {
  const owner = createSessionClient();
  const { orgId, userId } = await registerOwner(owner);
  const settingsUrl = `/v1/feedback/organizations/${orgId}/branches/default/settings`;

  // Defaults come back normalized before anything is saved.
  const initial = await owner.request("GET", settingsUrl);
  assert.equal(initial.settings.survey.scale, 5);
  assert.equal(initial.settings.review.mode, "threshold");
  assert.equal(initial.settings.delivery.trigger, "workflow");
  assert.equal(initial.settings.messages.portal_title, "How did we do?");
  assert.equal(initial.settings.messages.sms_text, "", "the company writes its own text");

  // Save settings: 4-star threshold with a Google destination.
  const saved = await owner.request("PUT", settingsUrl, {
    ...initial.settings,
    messages: { ...initial.settings.messages, sms_text: "How did we do, {{customer_first_name}}? {{link}}" },
    review: {
      ...initial.settings.review,
      threshold: 4,
      destinations: [
        { id: "google", label: "Google", url: "https://search.google.com/local/writereview?placeid=test", icon: "fab fa-google", enabled: true },
        { id: "unlinked", label: "No URL yet", url: "", icon: "fas fa-star", enabled: true }
      ]
    }
  });
  assert.equal(saved.settings.review.threshold, 4);
  assert.equal(saved.settings.review.destinations.length, 2);

  // Send a request for a project (SMS captures, email is disabled in tests).
  await createProject(orgId, "proj_feedback_happy", "Sarah Mitchell");
  const sent = await owner.request("POST", `/v1/feedback/organizations/${orgId}/requests`, {
    project_id: "proj_feedback_happy"
  });
  assert.equal(sent.ok, true);
  assert.ok(sent.link.startsWith("http://127.0.0.1:8011/l/pl1."), `unexpected public link: ${sent.link}`);
  assert.ok(sent.sends.some((send: any) => send.channel === "sms"));

  // Re-sending without resend:true is a no-op.
  const repeat = await owner.request("POST", `/v1/feedback/organizations/${orgId}/requests`, {
    project_id: "proj_feedback_happy"
  });
  assert.equal(repeat.skipped, true);
  assert.equal(repeat.reason, "already_sent");

  const token = String(sent.link).split("/l/")[1]!;

  // The stable public-link route resolves without a platform session and
  // redirects into the feedback experience for this exact resource.
  const opened = await (app.inject as any)({ method: "GET", url: `/l/${token}` });
  assert.equal(opened.statusCode, 302);
  assert.equal(opened.headers.location, `/v1/feedback/public/${encodeURIComponent(token)}/app`);

  // Public page + view + state.
  const html = await (app.inject as any)({ method: "GET", url: `/v1/feedback/public/${token}/app` });
  assert.equal(html.statusCode, 200);
  assert.ok(String(html.body).includes(token));

  const anonymous = createSessionClient();
  const view = await anonymous.request("GET", `/v1/feedback/public/${token}`);
  assert.equal(view.state.rated, false);
  assert.equal(view.branding.company_name, "Feedback API Test Org");
  await anonymous.request("POST", `/v1/feedback/public/${token}/view`, {});

  // A 5-star rating meets the threshold: review destinations are offered,
  // but only destinations with a URL.
  const rated = await anonymous.request("POST", `/v1/feedback/public/${token}/rating`, {
    rating: 5,
    comment: "Crew was fantastic."
  });
  assert.equal(rated.review.show_review, true);
  assert.equal(rated.review.destinations.length, 1);
  assert.equal(rated.review.destinations[0].id, "google");
  // Exactly one closing message: the invitation prompt when the review ask is shown.
  assert.equal(rated.message, saved.settings.review.prompt);

  const clicked = await anonymous.request("POST", `/v1/feedback/public/${token}/click`, { destination_id: "google" });
  assert.ok(String(clicked.url).startsWith("https://search.google.com/"));

  // The rating landed on the project as a first-class variable.
  const { readDocument } = await import("../platform/storage.js");
  const project = await readDocument(orgId, "projects", "proj_feedback_happy");
  assert.equal((project.data as any).custom_fields.feedback_rating, 5);
  assert.equal((project.data as any).feedback.rating, 5);
  assert.equal((project.data as any).feedback.met_review_threshold, true);

  // Feedback events flowed through the work event bus.
  const { listEventRecords } = await import("../work/storage.js");
  const events = (await listEventRecords(orgId, {})).map((event: any) => event.type);
  for (const expected of ["feedback.request.sent", "feedback.request.opened", "feedback.rating.recorded", "feedback.review.link_clicked"]) {
    assert.ok(events.includes(expected), `missing event ${expected} in ${events.join(", ")}`);
  }

  // A below-threshold rating keeps the review invitation private.
  await createProject(orgId, "proj_feedback_low", "Tom Harris");
  const lowSent = await owner.request("POST", `/v1/feedback/organizations/${orgId}/requests`, {
    project_id: "proj_feedback_low"
  });
  const lowToken = String(lowSent.link).split("/l/")[1]!;
  const lowRated = await anonymous.request("POST", `/v1/feedback/public/${lowToken}/rating`, { rating: 2 });
  assert.equal(lowRated.review.show_review, false);
  assert.equal(lowRated.review.destinations.length, 0);
  // Below threshold → the private low-rating note is the one message shown.
  assert.equal(lowRated.message, saved.settings.review.low_note);

  // Summary rolls both up.
  const summary = await owner.request("GET", `/v1/feedback/organizations/${orgId}/requests`);
  assert.equal(summary.totals.sent, 2);
  assert.equal(summary.totals.rated, 2);
  assert.equal(summary.totals.average_rating, 3.5);
  assert.equal(summary.totals.review_clicks, 1);

  // The assistant's results (the Feedback app's Responses questions): who did each job, each assignee's average,
  // and the low ratings to follow up on.
  const { upsertDocument } = await import("../platform/storage.js");
  const work = (name: string, id: string) => [{ id: `evt_${id}`, title: "Install", resource_refs: [{ kind: "resource_group", id, name, role: "crew" }, { kind: "equipment_type", id: "lift", name: "Boom lift", role: "equipment" }] }];
  for (const [projectId, name, id] of [["proj_feedback_happy", "North team", "rg_north"], ["proj_feedback_low", "South team", "rg_south"]] as const) {
    const current = await readDocument(orgId, "projects", projectId);
    await upsertDocument(orgId, "projects", { id: projectId, data: { ...(current!.data as any), events: work(name, id) } });
  }
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "apps.feedback": true });
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const ctx = await backgroundAuthContext(orgId, userId);
  const { feedbackTools } = await import("../feedback/assistant.js");
  const results = feedbackTools.find((entry) => entry.name === "feedback_results")!;
  const run: any = { agentId: "assistant", orgId, branchId: "default", userId, ctx, subjectId: "main", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] };
  const all: any = await results.execute(run, {});
  assert.deepEqual(all.by_assignee, [{ assignee: "North team", rated_jobs: 1, average_rating: 5 }, { assignee: "South team", rated_jobs: 1, average_rating: 2 }]);
  assert.deepEqual(all.requests.map((entry: any) => [entry.project_id, entry.assignees]).sort(), [["proj_feedback_happy", ["North team"]], ["proj_feedback_low", ["South team"]]]);
  assert.ok(all.requests.every((entry: any) => entry.customer && entry.rated_at), "each rated request names its customer and when they rated");
  const low: any = await results.execute(run, { max_rating: 3 });
  assert.deepEqual(low.requests.map((entry: any) => [entry.project_id, entry.rating]), [["proj_feedback_low", 2]]);
  const later: any = await results.execute(run, { since: "2999-01-01" });
  assert.equal(later.sent, 0);
});

test("feedback system: 'always' mode invites every rating, 'never' invites none", async () => {
  const owner = createSessionClient();
  const { orgId } = await registerOwner(owner);
  const settingsUrl = `/v1/feedback/organizations/${orgId}/branches/default/settings`;
  const initial = await owner.request("GET", settingsUrl);
  await owner.request("PUT", settingsUrl, {
    ...initial.settings,
    review: {
      ...initial.settings.review,
      mode: "always",
      destinations: [{ id: "google", label: "Google", url: "https://g.page/r/test/review", icon: "fab fa-google", enabled: true }]
    }
  });

  await createProject(orgId, "proj_feedback_always", "Ana Lopez");
  const sent = await owner.request("POST", `/v1/feedback/organizations/${orgId}/requests`, { project_id: "proj_feedback_always" });
  const token = String(sent.link).split("/l/")[1]!;
  const anonymous = createSessionClient();
  const rated = await anonymous.request("POST", `/v1/feedback/public/${token}/rating`, { rating: 1 });
  assert.equal(rated.review.show_review, true);

  const updated = await owner.request("GET", settingsUrl);
  await owner.request("PUT", settingsUrl, {
    ...updated.settings,
    review: { ...updated.settings.review, mode: "never" }
  });
  await createProject(orgId, "proj_feedback_never", "Raj Patel");
  const neverSent = await owner.request("POST", `/v1/feedback/organizations/${orgId}/requests`, { project_id: "proj_feedback_never" });
  const neverToken = String(neverSent.link).split("/l/")[1]!;
  const neverRated = await anonymous.request("POST", `/v1/feedback/public/${neverToken}/rating`, { rating: 5 });
  assert.equal(neverRated.review.show_review, false);
  // Good rating with reviews off → the default thank-you is the one message.
  assert.equal(neverRated.message, updated.settings.survey.thank_you);
});

test("public links: org-scoped credentials can be listed, resolved, and revoked", async () => {
  const owner = createSessionClient();
  const { orgId } = await registerOwner(owner);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "apps.feedback": true, "feedback.review_requests": true });
  const created = await owner.request("POST", `/v1/public-links/organizations/${orgId}/links`, {
    kind: "example",
    resource_type: "example_record",
    resource_id: "record_123",
    destination_path: "/example/public/{token}",
    allowed_actions: ["view"]
  });
  assert.equal(created.ok, true);
  assert.ok(String(created.token).startsWith("pl1."));
  assert.equal(created.url, `http://127.0.0.1:8011/l/${created.token}`);
  assert.equal(Object.hasOwn(created.link, "token_hash"), false);

  const listed = await owner.request("GET", `/v1/public-links/organizations/${orgId}/links`);
  assert.equal(listed.links.length, 1);
  assert.equal(listed.links[0].resource_id, "record_123");
  assert.equal(Object.hasOwn(listed.links[0], "token_hash"), false);

  const opened = await owner.raw("GET", `/l/${created.token}`);
  assert.equal(opened.statusCode, 302);
  assert.equal(opened.body, "");
  // Where the web server only passes /v1 on to the app, /l/ is sent there by the front page.
  const passed = await owner.raw("GET", `/v1/l/${created.token}`);
  assert.equal(passed.statusCode, 302);

  await owner.request("POST", `/v1/public-links/organizations/${orgId}/links/${created.link.id}/revoke`, {});
  const revoked = await owner.raw("GET", `/l/${created.token}`);
  assert.equal(revoked.statusCode, 403);
  assert.equal(revoked.data.error, "public_link_revoked");
});

test("feedback delivery timing: organization rules send once on the matching event (GP-517)", async () => {
  const owner = createSessionClient();
  const { orgId } = await registerOwner(owner);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  // The portal card needs the organization's Customer Portal (feedback channels follow the organization).
  await saveCapabilityValues(orgId, { "apps.feedback": true, "feedback.review_requests": true, "platform.customer_portal": true });
  const settingsUrl = `/v1/feedback/organizations/${orgId}/branches/default/settings`;
  const initial = await owner.request("GET", settingsUrl);
  const saved = await owner.request("PUT", settingsUrl, {
    ...initial.settings,
    delivery: { trigger: "final_payment" },
    channels: { sms: true, email: false, portal: true },
    messages: {
      ...initial.settings.messages,
      portal_title: "How was your project?",
      portal_body: "Your feedback helps our crew improve.",
      portal_cta: "Rate your experience"
    }
  });
  assert.equal(saved.settings.delivery.trigger, "final_payment");
  assert.equal(saved.settings.messages.portal_cta, "Rate your experience");

  // The timing is an organization rule (feedback/setup.ts), not a setting the engine reads: final_payment switched
  // that default rule on and left the other feedback timings as their defaults (off, not stored).
  const { readAutomationRules } = await import("../work/rules.js");
  const { readBranchModule } = await import("../platform/storage.js");
  const rules = (await readAutomationRules(orgId)).rules;
  const feedbackRules = rules.filter((rule) => String(rule.id).startsWith("platform_feedback_"));
  assert.deepEqual(feedbackRules.map((rule) => [rule.id, rule.enabled]).sort(), [
    ["platform_feedback_after_completion", false],
    ["platform_feedback_after_crew_closeout", false],
    ["platform_feedback_after_final_payment", true]
  ]);
  const stored = ((await readBranchModule(orgId, "default", "automation_rules")).data as any).rules.map((rule: any) => rule.id);
  assert.deepEqual(stored, ["platform_feedback_after_final_payment"]);

  await createProject(orgId, "proj_feedback_timing", "Jamie Rivera");
  const { emitWorkEvent } = await import("../work/engine.js");
  const { feedbackRequestSummary, portalFeedbackRequest } = await import("../feedback/service.js");
  const requests = async () => ((await feedbackRequestSummary(orgId, { project_id: "proj_feedback_timing" })) as any).requests || [];
  // The customer portal shows the card only for a request that was sent to it; opening the portal never makes one.
  assert.equal(await portalFeedbackRequest(orgId, "proj_feedback_timing"), null, "nothing for the portal before a send");
  const payment = (id: string, kind: string) => emitWorkEvent({ organization_id: orgId, branch_id: "default", project_id: "proj_feedback_timing",
    type: "payment.received", idempotency_key: `payment.received:${id}`, payload: { payment_kind: kind } }, { process: "inline" });
  await payment("progress", "progress");
  assert.equal((await requests()).length, 0, "a progress payment asks for nothing");
  // Work finishing does not ask either: that timing is off.
  await emitWorkEvent({ organization_id: orgId, branch_id: "default", project_id: "proj_feedback_timing", type: "work.plan.completed", idempotency_key: "work.plan.completed:timing" }, { process: "inline" });
  assert.equal((await requests()).length, 0, "work finishing asks for nothing while its timing is off");
  assert.equal(await portalFeedbackRequest(orgId, "proj_feedback_timing"), null, "the portal shows nothing while the timing has not sent");

  await payment("final", "final");
  const sent = await requests();
  assert.equal(sent.length, 1, "the final payment asks once");
  const portalRequest: any = await portalFeedbackRequest(orgId, "proj_feedback_timing");
  assert.ok(portalRequest?.public_token, "the portal shows the request once it was sent there");
  // A second final payment does not ask again (one request per project).
  await payment("final-again", "final");
  assert.equal((await requests()).length, 1);

  // Settings read the timing back from the rules; manual switches every feedback rule off.
  assert.equal((await owner.request("GET", settingsUrl)).settings.delivery.trigger, "final_payment");
  const manual = await owner.request("PUT", settingsUrl, { ...saved.settings, delivery: { trigger: "manual" } });
  assert.equal(manual.settings.delivery.trigger, "manual");
  assert.ok((await readAutomationRules(orgId)).rules.filter((rule) => String(rule.id).startsWith("platform_feedback_")).every((rule) => rule.enabled === false));

  // The setup's action: timing, channels and the review link in one write.
  const { applyFeedbackSetup, readFeedbackSetup } = await import("../feedback/setup.js");
  const userId = "user_feedback_setup";
  const applied = await applyFeedbackSetup(orgId, "default", { timing: "project_completed", channels: ["email"], reviews: "threshold", review_url: "https://g.page/r/example/review" }, userId);
  assert.equal(applied.timing, "project_completed");
  assert.deepEqual(applied.channels, ["email"]);
  assert.equal(applied.review_url, "https://g.page/r/example/review");
  assert.equal(applied.answered.applied, true);
  assert.equal((await readFeedbackSetup(orgId)).timing, "project_completed");
  await assert.rejects(() => applyFeedbackSetup(orgId, "default", { timing: "sometime", channels: ["email"], reviews: "never" }, userId));
});

test("feedback schedule and the assistant's feedback tools (GP-517 agentic setup)", async () => {
  const owner = createSessionClient();
  const { orgId, userId } = await registerOwner(owner);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "apps.feedback": true, "feedback.review_requests": true });
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const ctx = await backgroundAuthContext(orgId, userId);
  const { feedbackTools } = await import("../feedback/assistant.js");
  const tool = (name: string) => feedbackTools.find((entry) => entry.name === name)!;
  const run = (subject = "main"): any => ({ agentId: "assistant", orgId, branchId: "default", userId, ctx, subjectId: subject, input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
  const { readAutomationRules } = await import("../work/rules.js");
  const feedbackRules = async () => (await readAutomationRules(orgId)).rules.filter((rule) => /feedback/.test(String(rule.id))).map((rule) => [rule.id, rule.enabled]).sort();

  // A timing none of the presets fit is a schedule: the organization's own cron rule, the presets off.
  const inSetup = run("agentic-flow:feedback_setup");
  const scheduled: any = await tool("feedback_timing_set").execute(inSetup, { timing: "schedule", schedule: { every: "month", day_of_month: 2, description: "on the 2nd of every month" } });
  assert.equal(scheduled.ok, true, JSON.stringify(scheduled));
  assert.equal(scheduled.schedule.description, "on the 2nd of every month");
  assert.match(scheduled.schedule.cron, /^0 \d{1,2} 2 \* \*$/);
  assert.deepEqual(await feedbackRules(), [
    ["feedback_scheduled_requests", true],
    ["platform_feedback_after_completion", false],
    ["platform_feedback_after_crew_closeout", false],
    ["platform_feedback_after_final_payment", false]
  ]);
  assert.ok(inSetup.renders.some((render: any) => render.widget === "feedback_summary" && render.open), "in the setup a change shows the summary");
  const read: any = await tool("feedback_read").execute(run(), {});
  assert.equal(read.when.timing, "schedule");
  assert.equal(read.when.in_words, "on the 2nd of every month");

  // The schedule's run asks every customer whose work finished in its window, once.
  await createProject(orgId, "proj_feedback_schedule", "Casey Lee");
  const { emitWorkEvent } = await import("../work/engine.js");
  await emitWorkEvent({ organization_id: orgId, branch_id: "default", project_id: "proj_feedback_schedule", type: "work.plan.completed", idempotency_key: "work.plan.completed:schedule" }, { process: "inline" });
  const { requestFeedbackForFinishedWork } = await import("../feedback/service.js");
  const first: any = await requestFeedbackForFinishedWork(orgId, { after: "work_finished", min_days: 0, max_days: 31 });
  assert.equal(first.asked, 1);
  const again: any = await requestFeedbackForFinishedWork(orgId, { after: "work_finished", min_days: 0, max_days: 31 });
  assert.equal(again.asked, 0, "a project is asked once");
  const waiting: any = await requestFeedbackForFinishedWork(orgId, { after: "work_finished", min_days: 3, max_days: 10 });
  assert.equal(waiting.asked, 0, "work that finished today is not in a window that starts three days ago");

  // Choosing a preset again takes the schedule away.
  await tool("feedback_timing_set").execute(run(), { timing: "final_payment" });
  assert.deepEqual((await feedbackRules()).filter(([, on]) => on), [["platform_feedback_after_final_payment", true]]);

  // Specifics the guided setup does not ask: the minimum rating, the scale, the wording.
  const saved: any = await tool("feedback_settings_save").execute(run(), { survey: { scale: 10 }, reviews: { mode: "threshold", threshold: 8 }, channels: ["email"], messages: { sms_text: "How did we do? {{link}}" } });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.public_reviews.threshold, 8);
  assert.deepEqual(saved.channels, ["email"]);
  const noLink: any = await tool("feedback_settings_save").execute(run(), { messages: { sms_text: "How did we do?" } });
  assert.equal(noLink.ok, false, "a text without the link is refused");
  const tooHigh: any = await tool("feedback_settings_save").execute(run(), { reviews: { threshold: 11 } });
  assert.notEqual(tooHigh.ok, true);

  // A review page: the same site again replaces its link; public reviews come back on.
  await tool("feedback_settings_save").execute(run(), { reviews: { mode: "never" } });
  await tool("feedback_review_page_add").execute(run(), { url: "https://search.google.com/local/writereview?placeid=abc" });
  const added: any = await tool("feedback_review_page_add").execute(run(), { url: "https://search.google.com/local/writereview?placeid=xyz" });
  assert.equal(added.mode, "threshold");
  assert.deepEqual(added.pages.map((page: any) => [page.label, page.url]), [["Google", "https://search.google.com/local/writereview?placeid=xyz"]]);

  // Without the company's address, the search says what it needs and searches nothing.
  const search: any = await tool("feedback_review_pages_find").execute(run(), {});
  assert.equal(search.status, "needs_details");
  const results: any = await tool("feedback_results").execute(run(), {});
  assert.equal(results.sent, 1);
});

test("asking one customer for a review before feedback is set up runs the quick setup in the thread, then sends (Jack, 2026-12-07)", async () => {
  const owner = createSessionClient();
  const { orgId, userId } = await registerOwner(owner);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "apps.feedback": true, "feedback.review_requests": true });
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const ctx = await backgroundAuthContext(orgId, userId);
  const { feedbackTools, FEEDBACK_AUTOMATION_STEP } = await import("../feedback/assistant.js");
  const { agenticSubflow } = await import("../flows/agentic.js");
  const tool = (name: string) => feedbackTools.find((entry) => entry.name === name)!;
  let last: any = null;
  const asReplies = (_: unknown) => last.renders.find((render: any) => render.type === "reply_options")?.suggested_replies;
  const run = (): any => (last = { agentId: "assistant", orgId, branchId: "default", userId, ctx, subjectId: "project:proj_review_now", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
  await createProject(orgId, "proj_review_now", "Robin Castellano");
  const { feedbackRequestSummary } = await import("../feedback/service.js");
  const requests = async () => ((await feedbackRequestSummary(orgId, { project_id: "proj_review_now" })) as any).requests || [];

  // Not set up: nothing goes out; the answer hands over the quick setup, which shows the text as Robin would get it.
  const first: any = await tool("feedback_request_send").execute(run(), { project_id: "proj_review_now" });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.sent, false);
  assert.equal((await requests()).length, 0, "nothing is sent before the setup");
  const needs = first.needs[0];
  assert.equal(needs.subflow, "feedback");
  assert.match(needs.default_opening, /isn't set up yet/);
  assert.match(needs.default_opening, /Robin.*What should the text say\?/, "nobody wrote a text for them: the opening asks for their words");
  assert.ok(needs.suggested_replies.includes("Draft one for me"), "a draft only when asked for");
  await tool("feedback_settings_save").execute(run(), { messages: { sms_text: "How did we do, {{customer_first_name}}? {{link}}" } });

  // The quick setup never asks when requests go out: that is the full setup's automation step.
  assert.ok(needs.steps.every((step: string) => !/feedback_timing_set/.test(step)), needs.steps.join("\n"));
  assert.ok(needs.steps.some((step: string) => /public review/i.test(step)));
  assert.equal(FEEDBACK_AUTOMATION_STEP, "when");

  // The setup went through (or they said send it as is): it sends, and offers the automation since none asks by itself.
  const sent: any = await tool("feedback_request_send").execute(run(), { project_id: "proj_review_now", setup_done: true });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.ok(sent.sent.length > 0, JSON.stringify(sent));
  assert.match(sent.automation_offer, /automation/);
  assert.deepEqual(asReplies(sent), ["Set that up", "Not now"]);
  assert.equal((await requests()).length, 1);
  // Feedback counts as set up now: the quick setup is not offered again, and a second ask says it was sent already.
  assert.equal(await agenticSubflow(run(), "feedback", { project_id: "proj_review_now" }), null);
  const again: any = await tool("feedback_request_send").execute(run(), { project_id: "proj_review_now" });
  assert.equal(again.skipped, "already_sent");
  assert.ok(!again.needs);

  // With an automation on, there is nothing to offer.
  await tool("feedback_timing_set").execute(run(), { timing: "project_completed" });
  const resent: any = await tool("feedback_request_send").execute(run(), { project_id: "proj_review_now", resend: true });
  assert.ok(resent.sent.length > 0, JSON.stringify(resent));
  assert.equal(resent.automation_offer, undefined);
});

test("feedback channels follow the organization: text, email and portal only when their switches are on (Jack, 2026-12-07)", async () => {
  const owner = createSessionClient();
  const { orgId } = await registerOwner(owner);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  const settingsUrl = `/v1/feedback/organizations/${orgId}/branches/default/settings`;
  await saveCapabilityValues(orgId, { "apps.feedback": true, "apps.comms": true, "comms.sms": true, "comms.email": true, "platform.customer_portal": true });
  const all = await owner.request("GET", settingsUrl);
  assert.deepEqual(all.available_channels, { sms: true, email: true, portal: true });

  // No texts and no customer portal: the settings say so, and a save cannot switch the portal card on.
  await saveCapabilityValues(orgId, { "comms.sms": false, "platform.customer_portal": false });
  const some = await owner.request("GET", settingsUrl);
  assert.deepEqual(some.available_channels, { sms: false, email: true, portal: false });
  const refused = await owner.raw("PUT", settingsUrl, { ...some.settings, channels: { sms: true, email: true, portal: true } });
  assert.equal(refused.statusCode, 400, refused.body);
  assert.equal(refused.data.error, "feedback_channel_unavailable");
  assert.match(String(refused.data.message), /portal/);
  // Text is on by default (stored as it was), so saving other changes with it still on is fine; it just never sends.
  const saved = await owner.request("PUT", settingsUrl, { ...some.settings, survey: { ...some.settings.survey, question: "How was it?" } });
  assert.equal(saved.settings.survey.question, "How was it?");
  assert.deepEqual(saved.available_channels, { sms: false, email: true, portal: false });

  await createProject(orgId, "proj_feedback_channels", "Dana Price");
  const sent = await owner.request("POST", `/v1/feedback/organizations/${orgId}/requests`, { project_id: "proj_feedback_channels", channels: ["sms", "email"] });
  assert.deepEqual(sent.sends.map((send: any) => send.channel), ["email"], "only by the channel the organization has");

  // The setup refuses a channel the organization does not have.
  const { applyFeedbackSetup } = await import("../feedback/setup.js");
  await assert.rejects(applyFeedbackSetup(orgId, "default", { timing: "manual", channels: ["sms"], reviews: "never" }, ""), /cannot send feedback requests by sms/);
});

test("a feedback timing is an automation rule: described, limited to kinds of work by a condition, carried to another timing (Jack, 2026-12-07)", async () => {
  const owner = createSessionClient();
  const { orgId, userId } = await registerOwner(owner);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "apps.feedback": true, "feedback.review_requests": true });
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const ctx = await backgroundAuthContext(orgId, userId);
  const { feedbackTools } = await import("../feedback/assistant.js");
  const tool = (name: string) => feedbackTools.find((entry) => entry.name === name)!;
  const run = (): any => ({ agentId: "assistant", orgId, branchId: "default", userId, ctx, subjectId: "main", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
  const settingsUrl = `/v1/feedback/organizations/${orgId}/branches/default/settings`;

  // The settings carry each timing's rule and the company's kinds of work (its scope templates, not sales or intake).
  const initial = await owner.request("GET", settingsUrl);
  assert.equal(initial.timing_rules.timings.project_completed.rule_id, "platform_feedback_after_completion");
  assert.equal(initial.timing_rules.timings.project_completed.applies_to, "all");
  assert.equal(initial.timing_rules.timings.final_payment.event, "payment.received");
  const kinds = initial.timing_rules.kinds_of_work;
  assert.ok(Array.isArray(kinds.templates) && kinds.templates.length > 0, "the company has kinds of work");
  const template = kinds.templates[0];

  // Nothing automatic yet: limiting asks for a timing first.
  const early: any = await tool("feedback_rule_limit_set").execute(run(), { template_ids: [template.id] });
  assert.equal(early.ok, false);
  await tool("feedback_timing_set").execute(run(), { timing: "final_payment" });

  // Unknown kinds of work are refused; a known one becomes a condition on the rule (the one condition contract).
  const wrong: any = await tool("feedback_rule_limit_set").execute(run(), { template_ids: ["no_such_scope"] });
  assert.equal(wrong.ok, false);
  const limited: any = await tool("feedback_rule_limit_set").execute(run(), { template_ids: [template.id] });
  assert.equal(limited.ok, true, JSON.stringify(limited));
  assert.equal(limited.automation_rule.applies_to, "limited");
  const { readAutomationRules } = await import("../work/rules.js");
  const { validateConditions, evaluateConditions } = await import("../work/conditions.js");
  const ruleOf = async (id: string) => (await readAutomationRules(orgId)).rules.find((rule) => rule.id === id)!;
  const finalRule = await ruleOf("platform_feedback_after_final_payment");
  assert.deepEqual(validateConditions(finalRule.conditions), []);
  const finalOn = (templateIds: string[], kind = "final") => evaluateConditions(finalRule.conditions, { payload: { payment_kind: kind }, project: { work_projection: { template_ids: templateIds, category_ids: [] } } });
  assert.equal(finalOn([template.id]), true, "a final payment on that kind of work asks");
  assert.equal(finalOn(["other_scope"]), false, "other work does not");
  assert.equal(finalOn([template.id], "progress"), false, "the final-payment condition still holds");

  // End to end: a final payment on a project of another kind of work asks for nothing; on that kind it asks once.
  const { upsertDocument } = await import("../platform/storage.js");
  const { saveProjectContacts } = await import("../contacts/records.js");
  const { emitWorkEvent } = await import("../work/engine.js");
  const { feedbackRequestSummary } = await import("../feedback/service.js");
  for (const [projectId, templateIds] of [["proj_limit_other", ["other_scope"]], ["proj_limit_match", [template.id]]] as const) {
    await upsertDocument(orgId, "projects", { id: projectId, data: { id: projectId, title: "Limit test", branch_id: "default", status: "open", work_projection: { template_ids: templateIds, category_ids: [] } } });
    await saveProjectContacts(orgId, projectId, [{ name: "Robin Park", phone: "+12065551234", email: "robin.park@example.test", primary: true }]);
    await emitWorkEvent({ organization_id: orgId, branch_id: "default", project_id: projectId, type: "payment.received", idempotency_key: `payment.received:${projectId}`, payload: { payment_kind: "final" } }, { process: "inline" });
  }
  const asked = async (projectId: string) => (((await feedbackRequestSummary(orgId, { project_id: projectId })) as any).requests || []).length;
  assert.equal(await asked("proj_limit_other"), 0);
  assert.equal(await asked("proj_limit_match"), 1);

  // The agent reads the rule and its limit; switching timing carries the limit to the finished-work rule, read from the scope that finished.
  const read: any = await tool("feedback_read").execute(run(), {});
  assert.equal(read.when.automation_rule.rule_id, "platform_feedback_after_final_payment");
  assert.deepEqual(read.when.automation_rule.limit.template_ids, [template.id]);
  await tool("feedback_timing_set").execute(run(), { timing: "project_completed" });
  const doneRule = await ruleOf("platform_feedback_after_completion");
  assert.equal(doneRule.enabled, true);
  assert.equal(evaluateConditions(doneRule.conditions, { plan: { template_id: template.id } }), true);
  assert.equal(evaluateConditions(doneRule.conditions, { plan: { template_id: "other_scope" } }), false);

  // Every project again: the rule's conditions are as they were.
  const cleared: any = await tool("feedback_rule_limit_set").execute(run(), { all: true });
  assert.equal(cleared.automation_rule.applies_to, "all");
  assert.deepEqual((await ruleOf("platform_feedback_after_completion")).conditions, {});
});
