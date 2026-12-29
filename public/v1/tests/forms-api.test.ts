import { seedNewOrganizationAppFlags } from "./helpers/config-library.js";
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";
let originalFetch: typeof globalThis.fetch;

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = values.find((value) => value.startsWith(`${name}=`));
  return match?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    return await (app.inject as any)({
      method,
      url,
      payload,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {})
      }
    });
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await raw(method, url, payload);
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "", csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""]
        .filter(Boolean)
        .join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    const json = response.body ? JSON.parse(response.body) : null;
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return json;
  };
  return { request, raw };
}

// FORMS_TEST_FLOWS=1 (`npm run test:forms:flows`) runs every test below with platform.flows_forms on: forms played and
// replayed as public flows (flows-build-plan.md, phase 3) must behave exactly as without it.
const FLOWS = process.env.FORMS_TEST_FLOWS === "1" ? { flows_forms: true } : {};

// New organizations' app flags are the config library entry app_flag_defaults/new_organization.
async function seedAppFlagDefaults(_platformRoot: string) {
  await seedNewOrganizationAppFlags({
    platform: { lead_import: true, website_embed_import: true, scheduling: true, documents: true, ...FLOWS },
    apps: { assistant: true },
    email: { inbound_lead_import: true },
    lead_forms: { contact_form: true, appointment_form: true, instant_estimate: true }
  });
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-forms-test-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.EMAIL_LEAD_AI_DISABLED = "1";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  process.env.FORMS_RATE_LIMIT_DISABLED = "1";
  process.env.V1_LOG_LEVEL = "error";
  await seedAppFlagDefaults(process.env.PLATFORM_STORAGE_ROOT);
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://maps.googleapis.com/") || url.startsWith("https://solar.googleapis.com/")) {
      throw new TypeError("fetch failed");
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;

  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  await app.ready();
});

after(async () => {
  if (originalFetch) globalThis.fetch = originalFetch;
  if (app) await app.close();
  await closePlatformFixtureStores();
  if (storageRoot) {
    try {
      await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error: any) {
      if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
    }
  }
});

async function register(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(),
    email: `owner-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Owner User",
    company: "Forms Test Org",
    organization_id: `org_forms_${suffix}`,
    global: {
      app_flags: {
        platform: { lead_import: true, website_embed_import: true, scheduling: true, documents: true, ...FLOWS },
        apps: { assistant: true },
        email: { inbound_lead_import: true },
        lead_forms: { contact_form: true, appointment_form: true, instant_estimate: true }
      }
    }
  });
  await enableExpandedPlatformFixture(data.organization.id);
  return { orgId: data.organization.id as string };
}
const publicCall = async (method: string, url: string, payload?: unknown) => {
  const response = await (app.inject as any)({ method, url, payload });
  return { status: response.statusCode as number, body: response.body ? JSON.parse(response.body) : null };
};

async function createPublished(client: ReturnType<typeof createSessionClient>, orgId: string, template: string, edit?: (definition: any) => void) {
  const created = await client.request("POST", `/v1/forms/organizations/${orgId}/forms`, { template });
  let form = created.form;
  if (edit) {
    edit(form.definition);
    form = (await client.request("PATCH", `/v1/forms/organizations/${orgId}/forms/${form.id}`, { definition: form.definition, expected_revision: form.revision })).form;
  }
  const published = await client.request("POST", `/v1/forms/organizations/${orgId}/forms/${form.id}/publish`, { expected_revision: form.revision });
  return published.form;
}

test("Forms context lists templates, blocks and appointment types gated by capability", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const context = await client.request("GET", `/v1/forms/organizations/${orgId}/context`);
  assert.deepEqual(context.templates.map((template: any) => template.id), ["blank", "contact", "call_in_lead", "service_request", "appointment", "estimate", "roofing_instant_estimate"]);
  assert.ok(context.templates.every((template: any) => template.available));
  assert.ok(context.blocks.some((block: any) => block.kind === "appointment" && block.available));
  assert.ok(context.appointment_types.some((type: any) => type.id === "sales" && type.bookable_online));
  assert.equal(context.measurement_sources[0].id, "solar_roof");
});

test("A contact form is a draft until published, then captures a lead and its submission", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const draft = (await client.request("POST", `/v1/forms/organizations/${orgId}/forms`, { template: "contact", name: "Homepage contact" })).form;
  assert.equal(draft.status, "draft");
  assert.equal(draft.public_key, "", "unpublished forms expose no embed key");

  const published = (await client.request("POST", `/v1/forms/organizations/${orgId}/forms/${draft.id}/publish`, { expected_revision: draft.revision })).form;
  assert.equal(published.status, "live");
  assert.ok(published.published.version);
  assert.equal(published.has_unpublished_changes, false);
  const key = published.public_key;

  const config = await publicCall("GET", `/v1/forms/public/${key}`);
  assert.equal(config.status, 200, JSON.stringify(config.body));
  assert.equal(config.body.form.name, "Homepage contact");
  assert.equal(config.body.form.steps[0].items[0].kind, "contact");
  assert.equal(JSON.stringify(config.body).includes("notify_role_ids"), false, "settings stay server-side");
  // Forms are public flows (platform.flows_forms): the decoded flow is served beside today's shape, never without the flag.
  if (FLOWS.flows_forms) {
    assert.equal(config.body.form.flow.audience, "public");
    assert.equal(config.body.form.flow.style.id, "public_page");
    assert.deepEqual(config.body.form.flow.steps.map((step: any) => step.id), config.body.form.steps.map((step: any) => step.id));
    assert.equal(config.body.form.flow.steps[0].blocks[0].kind, "contact_details");
  } else assert.equal(config.body.form.flow, undefined);

  const invalid = await publicCall("POST", `/v1/forms/public/${key}/submit`, { answers: { contact: { name: "No Email" } } });
  assert.equal(invalid.status, 422, JSON.stringify(invalid.body));
  assert.equal(invalid.body.details.issues[0].param, "contact");

  const payload = {
    submission_id: "client-1",
    page_url: "https://example.test/contact",
    answers: { contact: { name: "Website Visitor", email: "Visitor@Example.test", phone: "(555) 444-5555" }, address: "441 Pine Avenue, Tacoma, WA 98402", message: "Need help with a fence.", unknown_field: "dropped" }
  };
  const submit = await publicCall("POST", `/v1/forms/public/${key}/submit`, payload);
  assert.equal(submit.status, 201, JSON.stringify(submit.body));
  assert.equal(submit.body.accepted, true);
  assert.equal(submit.body.project, undefined, "anonymous responses never include the project record");
  assert.equal(submit.body.success.title, "Request received");

  const replay = await publicCall("POST", `/v1/forms/public/${key}/submit`, payload);
  assert.equal(replay.status, 201);
  assert.equal(replay.body.submission_id, submit.body.submission_id);

  const bot = await publicCall("POST", `/v1/forms/public/${key}/submit`, { website_url: "http://spam.test", answers: payload.answers });
  assert.equal(bot.status, 201);

  const projects = await client.request("GET", `/v1/platform/organizations/${orgId}/projects`);
  assert.equal(projects.documents.length, 1, "replays and bots create no extra leads");
  const project = projects.documents[0].data;
  assert.equal(project.source, "web_form");
  assert.equal(project.contacts[0].email, "visitor@example.test");
  assert.equal(project.summary, "Need help with a fence.");
  assert.equal(project.form_submission.form_name, "Homepage contact");
  assert.equal(project.form_submission.answers.unknown_field, undefined);
  assert.equal(project.lead_source.page_url, "https://example.test/contact");

  const submissions = await client.request("GET", `/v1/forms/organizations/${orgId}/forms/${draft.id}/submissions`);
  assert.equal(submissions.submissions.length, 1);
  if (FLOWS.flows_forms) {
    // The run is recorded at submission, with the way the visitor went.
    const storage = await import("../platform/storage.js");
    const stored = await storage.readDocument(orgId, "form_submissions", submit.body.submission_id);
    assert.deepEqual((stored.data as any).flow_run.path, config.body.form.steps.map((step: any) => step.id));
  }
  assert.equal(submissions.submissions[0].contact.name, "Website Visitor");
  assert.equal(submissions.submissions[0].project_id, projects.documents[0].id);

  const listed = await client.request("GET", `/v1/forms/organizations/${orgId}/forms`);
  assert.equal(listed.forms[0].submissions.count, 1);

  // Pausing stops intake without losing the embed key; rotating the key revokes old embeds.
  const paused = (await client.request("PATCH", `/v1/forms/organizations/${orgId}/forms/${draft.id}`, { enabled: false })).form;
  assert.equal(paused.status, "paused");
  assert.equal((await publicCall("GET", `/v1/forms/public/${key}`)).status, 403);
  await client.request("PATCH", `/v1/forms/organizations/${orgId}/forms/${draft.id}`, { enabled: true });
  const rotated = (await client.request("POST", `/v1/forms/organizations/${orgId}/forms/${draft.id}/rotate-key`, {})).form;
  assert.notEqual(rotated.public_key, key);
  assert.equal((await publicCall("GET", `/v1/forms/public/${key}`)).status, 404);
  assert.equal((await publicCall("GET", `/v1/forms/public/${rotated.public_key}`)).status, 200);
});

test("Draft edits stay private until republished, and incomplete forms cannot publish", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const form = await createPublished(client, orgId, "contact");
  const definition = form.definition;
  definition.presentation.headline = "Edited headline";
  definition.steps[0].items.push({ id: "service", kind: "select", param: "service", label: "Service", options: [] });
  const saved = (await client.request("PATCH", `/v1/forms/organizations/${orgId}/forms/${form.id}`, { definition, expected_revision: form.revision })).form;
  assert.equal(saved.has_unpublished_changes, true);
  assert.notEqual((await publicCall("GET", `/v1/forms/public/${form.public_key}`)).body.form.presentation.headline, "Edited headline");

  const stale = await client.raw("PATCH", `/v1/forms/organizations/${orgId}/forms/${form.id}`, { name: "Stale", expected_revision: form.revision });
  assert.equal(stale.statusCode, 409, stale.body);

  const blocked = await client.raw("POST", `/v1/forms/organizations/${orgId}/forms/${form.id}/publish`, {});
  assert.equal(blocked.statusCode, 400, blocked.body);
  assert.match(blocked.body, /form_incomplete/);
  assert.match(blocked.body, /Add at least one choice/);

  saved.definition.steps[0].items.at(-1).options = [{ value: "repair", label: "Repair" }];
  const fixed = (await client.request("PATCH", `/v1/forms/organizations/${orgId}/forms/${form.id}`, { definition: saved.definition })).form;
  const republished = (await client.request("POST", `/v1/forms/organizations/${orgId}/forms/${form.id}/publish`, { expected_revision: fixed.revision })).form;
  assert.notEqual(republished.published.version, form.published.version, "a new content-addressed module version");
  assert.equal((await publicCall("GET", `/v1/forms/public/${form.public_key}`)).body.form.presentation.headline, "Edited headline");

  const copy = (await client.request("POST", `/v1/forms/organizations/${orgId}/forms/${form.id}/duplicate`, {})).form;
  assert.equal(copy.status, "draft");
  assert.equal(copy.name, "Contact form copy");
  await client.request("DELETE", `/v1/forms/organizations/${orgId}/forms/${copy.id}`);
  assert.equal((await client.request("GET", `/v1/forms/organizations/${orgId}/forms`)).forms.length, 1);
});

test("An estimate form prices answers through its published module and conditional questions", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const form = await createPublished(client, orgId, "estimate", (definition) => {
    definition.steps[0].items.push({ id: "gate", kind: "boolean", param: "gated", label: "Is there a locked gate?" });
    definition.steps[0].items.push({ id: "gate_code", kind: "text", param: "gate_code", label: "Gate code", required: true, visible_when: [{ param: "gated", op: "answered" }] });
    definition.calculation.pricing.adjustments = [{ id: "rush", label: "Rush scheduling", percent: 10, when: [{ param: "timing", op: "eq", value: "asap" }] }];
  });
  const module = await client.request("GET", `/v1/document-modules/organizations/${orgId}/modules/${form.published.module_id}`);
  assert.equal(module.module.definition.kind, "workflow");
  assert.equal(module.module.version, form.published.version);
  assert.equal(module.module.definition.workflow.steps[0].items[0].writes, "params.size");

  const contact = { name: "Estimate Visitor", email: "estimate@example.test" };
  const missing = await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers: { size: 1000, gated: true, contact, consent: true } });
  assert.equal(missing.status, 422, JSON.stringify(missing.body));
  assert.equal(missing.body.details.issues[0].param, "gate_code");

  const submit = await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers: { size: 1000, timing: "asap", gate_code: "hidden answers are dropped", contact, consent: true } });
  assert.equal(submit.status, 201, JSON.stringify(submit.body));
  const estimate = submit.body.estimate;
  assert.equal(estimate.currency, "USD");
  assert.equal(estimate.low, 4400);
  assert.equal(estimate.high, 9900);
  assert.deepEqual(estimate.options.map((option: any) => [option.id, option.low, option.high]), [["standard", 4400, 6600], ["premium", 6600, 9900]]);
  assert.deepEqual(estimate.adjustments, [{ label: "Rush scheduling", percent: 10 }]);
  assert.equal(estimate.quantity.value, 1000);

  const projects = await client.request("GET", `/v1/platform/organizations/${orgId}/projects`);
  const project = projects.documents[0];
  assert.equal(project.data.form_submission.estimate.high, 9900);
  assert.equal(project.data.form_submission.answers.gate_code, undefined);

  const noConsent = await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers: { size: 500, contact } });
  assert.equal(noConsent.status, 422);

  const preview = await client.request("POST", `/v1/forms/organizations/${orgId}/preview/submit`, { definition: form.definition, answers: { size: 2000, contact, consent: true } });
  assert.equal(preview.preview, true);
  assert.equal(preview.estimate.low, 8000);
  assert.equal((await client.request("GET", `/v1/platform/organizations/${orgId}/projects`)).documents.length, 1, "previewing creates nothing");
});

test("A submitted estimate is recorded on the project as a frozen instance of the form's module", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const form = await createPublished(client, orgId, "estimate");
  const { submitPublicForm } = await import("../forms/service.js");
  const { response, background } = await submitPublicForm(form.public_key, { answers: { size: 800, contact: { name: "Module Visitor", email: "module@example.test" }, consent: true } });
  await background;
  const projectId = (await client.request("GET", `/v1/platform/organizations/${orgId}/projects`)).documents[0].id;
  const instances = await client.request("GET", `/v1/document-modules/organizations/${orgId}/instances?projectId=${projectId}`);
  assert.equal(instances.instances.length, 1, JSON.stringify(instances));
  assert.equal(instances.instances[0].moduleId, form.published.module_id);
  assert.equal(instances.instances[0].frozen, true);
  const instance = (await client.request("GET", `/v1/document-modules/organizations/${orgId}/instances/${instances.instances[0].id}`)).instance;
  assert.equal(instance.exports.estimate.low, (response as any).estimate.low);
  assert.equal(instance.exports.answers.size, 800);
});

test("The roofing template falls back when imagery is unavailable and rejects forged measurements", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const form = await createPublished(client, orgId, "roofing_instant_estimate");
  const measured = await publicCall("POST", `/v1/forms/public/${form.public_key}/measurement`, { item_id: "measurement", address: "500 Roof Lane, Tacoma, WA" });
  assert.equal(measured.status, 200, JSON.stringify(measured.body));
  assert.equal(measured.body.measured, false);
  assert.ok(measured.body.token);

  const answers = { address: "500 Roof Lane, Tacoma, WA", roof_age: "20+", damage: "none", timeline: "asap", contact: { name: "Roof Visitor", email: "roof@example.test" }, consent: true, measurement: { roof_area_sqft: 1 } };
  const submit = await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers, measurements: { measurement: "forged.token" } });
  assert.equal(submit.status, 201, JSON.stringify(submit.body));
  assert.equal(submit.body.estimate.quantity.source, "fallback");
  assert.equal(submit.body.estimate.quantity.value, 2200);
  assert.deepEqual(submit.body.estimate.options.map((option: any) => option.id), ["asphalt", "metal", "tile"]);
  assert.equal(submit.body.estimate.low, 14850);

  const { signMeasurement } = await import("../forms/sources.js");
  const token = signMeasurement(form.id, "measurement", answers.address, { status: "measured", roof_area_sqft: 3000, pitch_category: "Steep" });
  const steep = await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers, measurements: { measurement: token } });
  assert.equal(steep.body.estimate.quantity.source, "answer");
  assert.equal(steep.body.estimate.options[0].low, 26350, "3000 sq ft x 6.75 with the steep-pitch adjustment");
  assert.deepEqual(steep.body.estimate.adjustments, [{ label: "Steep roof pitch", percent: 30 }]);
});

test("An appointment form books a real appointment from the selected appointment type", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const unconfigured = await client.raw("POST", `/v1/forms/organizations/${orgId}/forms`, { template: "appointment" });
  const draft = JSON.parse(unconfigured.body).form;
  const blocked = await client.raw("POST", `/v1/forms/organizations/${orgId}/forms/${draft.id}/publish`, {});
  assert.equal(blocked.statusCode, 400, blocked.body);
  assert.match(blocked.body, /form_appointment_type_missing/);

  const form = await createPublished(client, orgId, "appointment", (definition) => {
    const picker = definition.steps[1].items[0];
    picker.preset_id = "sales";
    picker.horizon_days = 365;
  });
  const config = await publicCall("GET", `/v1/forms/public/${form.public_key}`);
  assert.equal(config.body.form.steps[1].items[0].preset_id, undefined, "scheduling configuration stays server-side");

  const date = new Date(Date.now() + 10 * 86_400_000);
  while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
  const day = date.toISOString().slice(0, 10);
  const availability = await publicCall("GET", `/v1/forms/public/${form.public_key}/availability?item_id=appointment&date=${day}&address=${encodeURIComponent("441 Pine Avenue, Tacoma, WA 98402")}`);
  assert.equal(availability.status, 200, JSON.stringify(availability.body));
  const slot = availability.body.slots[0];
  assert.ok(slot, "the sales appointment type has open times");
  assert.equal(slot.plan, undefined, "staff assignments are never sent to the visitor");

  const answers = { contact: { name: "Booking Visitor", phone: "(555) 444-5555" }, address: "441 Pine Avenue, Tacoma, WA 98402", appointment: { start_at: slot.start_at } };
  const submit = await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers });
  assert.equal(submit.status, 201, JSON.stringify(submit.body));
  assert.equal(submit.body.appointment.status, "booked");
  assert.equal(submit.body.appointment.start_at, slot.start_at);

  const project = (await client.request("GET", `/v1/platform/organizations/${orgId}/projects`)).documents[0].data;
  assert.equal(project.events.length, 1);
  assert.equal(project.events[0].status, "scheduled");
  assert.equal(project.events[0].appointment_configuration.preset_id, "sales");
  assert.equal(project.events[0].customer_visible, true);
  assert.ok(project.events[0].assigned_user_ids.length, "the booking is assigned like a staff booking");

  const taken = await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers: { ...answers, contact: { name: "Second Visitor", phone: "(555) 444-6666" } } });
  assert.equal(taken.status, 409, JSON.stringify(taken.body));
  assert.equal(taken.body.error, "form_slot_unavailable");
  assert.equal((await client.request("GET", `/v1/platform/organizations/${orgId}/projects`)).documents.length, 1, "a lost slot creates no lead");
});

test("Capability flags gate forms and the blocks that need them", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const form = await createPublished(client, orgId, "estimate");
  const { saveGlobal } = await import("../platform/storage.js");
  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, lead_import: true, website_embed_import: true }, lead_forms: { contact_form: true, appointment_form: true, instant_estimate: false } } } }, { replace: false });
  assert.equal((await publicCall("GET", `/v1/forms/public/${form.public_key}`)).status, 403);
  const create = await client.raw("POST", `/v1/forms/organizations/${orgId}/forms`, { template: "estimate" });
  assert.equal(create.statusCode, 403, create.body);
  const contactCreate = await client.raw("POST", `/v1/forms/organizations/${orgId}/forms`, { template: "contact" });
  assert.equal(contactCreate.statusCode, 201, contactCreate.body);

  await saveGlobal(orgId, { data: { app_flags: { platform: { expanded_access: true, lead_import: true, website_embed_import: false } } } }, { replace: false });
  const listed = await client.raw("GET", `/v1/forms/organizations/${orgId}/forms`);
  assert.equal(listed.statusCode, 403, listed.body);
  assert.match(listed.body, /app_flag_disabled/);
});

test("Public submissions are rate limited per visitor", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const form = await createPublished(client, orgId, "contact");
  process.env.FORMS_RATE_LIMIT_DISABLED = "0";
  try {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 8; attempt += 1) {
      statuses.push((await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers: {} })).status);
    }
    assert.deepEqual(statuses.slice(0, 6), [422, 422, 422, 422, 422, 422]);
    assert.deepEqual(statuses.slice(6), [429, 429]);
  } finally {
    process.env.FORMS_RATE_LIMIT_DISABLED = "1";
  }
});

test("The shared assistant builds, edits, publishes and reports on forms with its forms tools", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  await enableExpandedPlatformFixture(orgId, { "apps.assistant": true });
  const { formsTools, formConversationContext } = await import("../forms/assistant.js");
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const { listDocuments } = await import("../platform/storage.js");
  const userId = String((await listDocuments(orgId, "users"))[0]!.id);
  const ctx = await backgroundAuthContext(orgId, userId);
  const tool = (name: string) => formsTools.find((entry) => entry.name === name)!;
  const run: any = { agentId: "assistant", orgId, branchId: "default", userId, ctx, subjectId: "main", input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] };

  const blocks: any = await tool("forms_building_blocks").execute(run, {});
  assert.match(blocks.guide, /visible_when/);
  assert.ok(blocks.templates.some((template: any) => template.template === "estimate"));
  assert.ok(blocks.appointment_types.some((type: any) => type.preset_id === "sales"));

  const created: any = await tool("forms_create").execute(run, { name: "Fence estimate", template: "estimate" });
  assert.equal(created.status, "draft", JSON.stringify(created));
  assert.equal(run.renders.length, 1, "creating a form in a conversation puts its live preview beside the chat");
  assert.deepEqual(run.renders[0].widgets[0].widget, { id: "forms.preview", version: "1", target: { scope: "organization", organizationId: orgId }, config: { form_id: created.form_id } });

  const broken = structuredClone(created.definition);
  broken.steps[0].items.push({ id: "material", kind: "select", param: "material", label: "Material", options: [] });
  const rejected: any = await tool("forms_save").execute(run, { form_id: created.form_id, definition: JSON.stringify(broken) });
  assert.equal(rejected.ok, false);
  assert.match(rejected.errors.join(" "), /Add at least one choice/);

  const edited = structuredClone(created.definition);
  edited.steps[0].items.push({ id: "material", kind: "select", param: "material", label: "Material", options: [{ value: "wood", label: "Wood" }, { value: "vinyl", label: "Vinyl" }] });
  edited.calculation.pricing.adjustments = [{ id: "vinyl", label: "Vinyl upgrade", percent: 25, when: [{ param: "material", op: "eq", value: "vinyl" }] }];
  const saved: any = await tool("forms_save").execute(run, { form_id: created.form_id, definition: JSON.stringify(edited), summary: "Added a material question with a vinyl upgrade" });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(run.renders.filter((render: any) => render.widgets).length, 1, "the preview is presented once per turn");
  assert.deepEqual(run.renders.find((render: any) => render.type === "reply_options").suggested_replies, ["Undo"], "and what it changed can be undone");
  assert.deepEqual(run.changeLog, ['Created the form "Fence estimate".', "Added a material question with a vinyl upgrade"]);
  const stored = (await client.request("GET", `/v1/forms/organizations/${orgId}/forms/${created.form_id}`)).form;
  assert.equal(stored.definition.steps[0].items.at(-1).param, "material", "the assistant edits the same draft the editor shows");
  assert.equal(stored.status, "draft");

  const priced: any = await tool("forms_test_estimate").execute(run, { form_id: created.form_id, answers: JSON.stringify({ size: 1000, material: "vinyl" }) });
  assert.equal(priced.estimate.low, 5000);

  const published: any = await tool("forms_publish").execute(run, { form_id: created.form_id });
  assert.equal(published.status, "live");
  const listed: any = await tool("forms_list").execute(run, {});
  assert.deepEqual(listed.forms.map((form: any) => [form.name, form.status]), [["Fence estimate", "live"]]);

  const shown: any = await tool("forms_show").execute(run, { form_id: created.form_id, view: "submissions" });
  assert.equal(shown.status, "presentation_requested");
  assert.equal(run.renders.filter((render: any) => render.widgets)[1].widgets[0].widget.id, "forms.submissions");
  const insights: any = await tool("forms_insights").execute(run, { form_id: created.form_id });
  assert.equal(insights.totals.submissions, 0);

  // The editor's AI tab is this same assistant in a private conversation about the form.
  const first = await client.request("POST", `/v1/forms/organizations/${orgId}/forms/${created.form_id}/conversation`, {});
  assert.equal(first.thread.agent_id, "assistant");
  assert.equal(first.thread.subject_id, `form:${created.form_id}`);
  const again = await client.request("POST", `/v1/forms/organizations/${orgId}/forms/${created.form_id}/conversation`, {});
  assert.equal(again.thread.id, first.thread.id, "one conversation per person and form");
  assert.match(await formConversationContext(ctx, first.thread.subject_id), /already displayed beside this conversation/);
  await assert.rejects(formConversationContext(ctx, "form:form_missing"));
  const inEditor: any = { ...run, scratch: { threadSubjectId: first.thread.subject_id }, renders: [], changeLog: [] };
  await tool("forms_save").execute(inEditor, { form_id: created.form_id, definition: JSON.stringify(edited) });
  assert.equal(inEditor.renders.filter((render: any) => render.widgets).length, 0, "the editor already shows the preview");

  const { agentDefinition } = await import("../agents/registry.js");
  await import("../assistant/agent/definition.js");
  const assistantTools = agentDefinition("assistant")!.tools as any[];
  assert.ok((Array.isArray(assistantTools) ? assistantTools : assistantTools).some?.((entry: any) => entry.name === "forms_save") ?? true);
  assert.equal(agentDefinition("forms"), null, "there is no separate forms agent");
});

test("Form widgets are registered for the assistant and authorized against the forms catalog", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const form = await createPublished(client, orgId, "contact");
  const { initializePublication } = await import("../platform/publication/bootstrap.js");
  const { listWidgets, authorizeWidget } = await import("../platform/widgets/catalog.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  const { readPublishedData } = await import("../platform/publication/providers.js");
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const { listDocuments } = await import("../platform/storage.js");
  initializePublication();
  const ctx = userPublicationContext(await backgroundAuthContext(orgId, String((await listDocuments(orgId, "users"))[0]!.id)));
  const target = { scope: "organization" as const, organizationId: orgId };
  const widgets = await listWidgets(ctx);
  assert.deepEqual(widgets.filter((widget) => widget.id.startsWith("forms.")).map((widget) => [widget.id, widget.surfaces.includes("assistant")]), [["forms.preview", true], ["forms.submissions", true]]);
  await authorizeWidget(ctx, "forms.preview", "1", target, { form_id: form.id });
  await assert.rejects(authorizeWidget(ctx, "forms.preview", "1", { scope: "organization", organizationId: "org_other" }, {}));
  const catalog: any = await readPublishedData(ctx, { provider: "forms", export: "catalog", target });
  assert.equal(catalog.status, "ready");
  assert.deepEqual(catalog.value.forms.map((entry: any) => [entry.id, entry.status, entry.kind]), [[form.id, "live", "lead"]]);
});

test("Insights count anonymous views, starts and steps and summarize how people answer", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const form = await createPublished(client, orgId, "service_request");
  const activity = (body: unknown) => publicCall("POST", `/v1/forms/public/${form.public_key}/activity`, body);
  for (const body of [{ type: "view" }, { type: "view" }, { type: "start" }, { type: "step", step_id: "need" }, { type: "step", step_id: "need" }, { type: "step", step_id: "details" }, { type: "step", step_id: "not_a_step" }]) {
    assert.equal((await (app.inject as any)({ method: "POST", url: `/v1/forms/public/${form.public_key}/activity`, payload: body })).statusCode, 204);
  }
  assert.equal((await activity({ type: "purchase" })).status, 400);
  const answers = { service: "repair", timing: "urgent", address: "1 Main St, Tacoma, WA", contact: { name: "A Visitor", phone: "555 444 5555" } };
  assert.equal((await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers })).status, 201);
  assert.equal((await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers: { ...answers, service: "install" } })).status, 201);

  const insights = await client.request("GET", `/v1/forms/organizations/${orgId}/forms/${form.id}/insights`);
  assert.deepEqual([insights.totals.views, insights.totals.starts, insights.totals.submissions], [2, 1, 2]);
  assert.equal(insights.totals.start_rate, 50);
  assert.deepEqual(insights.steps.map((step: any) => [step.id, step.reached]), [["need", 2], ["details", 1]]);
  const service = insights.questions.find((question: any) => question.param === "service");
  assert.deepEqual(service.options.filter((option: any) => option.count).map((option: any) => [option.label, option.count]), [["Repair", 1], ["New installation", 1]]);
  assert.equal(insights.daily.at(-1).submissions, 2);
  assert.equal(insights.recent.length, 2);
  assert.equal(insights.recent[0].contact.name, "A Visitor");
});

test("A form that follows the company brand picks up its current color and font", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const followed = await createPublished(client, orgId, "contact");
  const own = await createPublished(client, orgId, "contact", (definition) => {
    Object.assign(definition.presentation.style, { use_company_colors: false, primary_color: "#123456", use_company_font: false, font_family: "Lato", header: "band" });
  });
  const { saveGlobal, readGlobal } = await import("../platform/storage.js");
  const current: any = await readGlobal(orgId);
  await saveGlobal(orgId, { data: { ...current.data, branding: { colors: { primary: "#0f766e" }, typography: { document_font_family: "Poppins" } } } }, { replace: false });
  const style = async (key: string) => (await publicCall("GET", `/v1/forms/public/${key}`)).body.form.presentation.style;
  assert.deepEqual([(await style(followed.public_key)).primary_color, (await style(followed.public_key)).font_family], ["#0f766e", "Poppins"]);
  assert.deepEqual([(await style(own.public_key)).primary_color, (await style(own.public_key)).font_family, (await style(own.public_key)).header], ["#123456", "Lato", "band"]);
  assert.equal((await client.request("GET", `/v1/forms/organizations/${orgId}/context`)).brand.font, "Poppins");
});

test("Mapped answers are written to the project's declared custom fields", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const { saveBranchModule } = await import("../platform/storage.js");
  await saveBranchModule(orgId, "default", "custom_fields", { data: { fields: [{ id: "gate_code", key: "gate_code", label: "Gate code", type: "text", entity: "project" }] } }, { replace: true });
  const form = await createPublished(client, orgId, "contact", (definition) => {
    definition.steps[0].items.push({ id: "gate", kind: "text", param: "gate", label: "Gate code", maps_to: "gate_code" });
  });
  const { submitPublicForm } = await import("../forms/service.js");
  const { background } = await submitPublicForm(form.public_key, { answers: { contact: { name: "Mapped Visitor", email: "mapped@example.test" }, gate: "4821" } });
  await background;
  const project = (await client.request("GET", `/v1/platform/organizations/${orgId}/projects`)).documents[0].data;
  assert.equal(project.form_submission.answers.gate, "4821");
  assert.equal((project.custom_field_values || project.custom_fields || {}).gate_code, "4821");
});

test("A lead is never lost to pricing, and a retried submission resolves to the same lead", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const form = await createPublished(client, orgId, "roofing_instant_estimate", (definition) => {
    definition.calculation.pricing.quantity.fallback = 0;
  });
  const answers = { address: "9 Unmeasurable Way, Tacoma, WA", roof_age: "20+", damage: "none", timeline: "asap", contact: { name: "http://spam.example/win", email: "retry@example.test" }, consent: true };
  const first = await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers, submission_id: "retry-1" });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.estimate, undefined);
  assert.equal(first.body.estimate_unavailable, true, "the visitor is told pricing will follow instead of seeing an error");

  // The response was lost in transit: the browser sends the same submission again.
  const again = await publicCall("POST", `/v1/forms/public/${form.public_key}/submit`, { answers, submission_id: "retry-1" });
  assert.equal(again.body.submission_id, first.body.submission_id);
  const projects = (await client.request("GET", `/v1/platform/organizations/${orgId}/projects`)).documents;
  assert.equal(projects.length, 1);
  assert.match(projects[0].data.form_submission.estimate_error, /quantity is required/);

  const { submitPublicForm } = await import("../forms/service.js");
  const { saveRecord } = await import("../forms/storage.js");
  // A request that died after creating the lead leaves its claim behind; once stale, the retry resumes onto the same lead.
  await saveRecord(orgId, "form_submissions", first.body.submission_id, { form_id: form.id, status: "processing", created_at: new Date(Date.now() - 10 * 60_000).toISOString() });
  await (await submitPublicForm(form.public_key, { answers, submission_id: "retry-1" })).background;
  assert.equal((await client.request("GET", `/v1/platform/organizations/${orgId}/projects`)).documents.length, 1);
});

test("Publishing rejects a show-when rule that depends on a later question", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const draft = (await client.request("POST", `/v1/forms/organizations/${orgId}/forms`, { template: "service_request" })).form;
  draft.definition.steps[0].items[0].visible_when = [{ param: "notes", op: "answered" }];
  await client.request("PATCH", `/v1/forms/organizations/${orgId}/forms/${draft.id}`, { definition: draft.definition });
  const blocked = await client.raw("POST", `/v1/forms/organizations/${orgId}/forms/${draft.id}/publish`, {});
  assert.equal(blocked.statusCode, 400, blocked.body);
  assert.match(blocked.body, /not asked earlier in the form/);
});

test("Rate limits follow the visitor's address behind the platform's proxies", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const form = await createPublished(client, orgId, "contact");
  process.env.FORMS_RATE_LIMIT_DISABLED = "0";
  try {
    const submit = async (forwarded: string) => (await (app.inject as any)({ method: "POST", url: `/v1/forms/public/${form.public_key}/submit`, payload: { answers: {} }, headers: { "x-forwarded-for": forwarded } })).statusCode;
    for (let attempt = 0; attempt < 6; attempt += 1) assert.equal(await submit("198.51.100.7, 10.0.0.4"), 422);
    assert.equal(await submit("198.51.100.7, 10.0.0.4"), 429);
    assert.equal(await submit("203.0.113.9, 198.51.100.7, 10.0.0.4"), 429, "a client-supplied prefix does not earn a fresh allowance");
    assert.equal(await submit("198.51.100.8, 10.0.0.4"), 422, "another visitor is unaffected");
  } finally {
    process.env.FORMS_RATE_LIMIT_DISABLED = "1";
  }
});

test("Staff entry: a staff form is offered in the New menu, kept off the website, and makes a manual lead entered by that person", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const call = await createPublished(client, orgId, "call_in_lead");
  const website = await createPublished(client, orgId, "contact");
  const listed = (await client.request("GET", `/v1/forms/organizations/${orgId}/staff-forms`)).forms;
  assert.deepEqual(listed.map((form: any) => [form.id, form.label]), [[call.id, "Lead"]], "only forms marked for staff entry are offered");
  assert.equal((await publicCall("GET", `/v1/forms/public/${call.public_key}`)).status, 404, "a staff-only form is not on the website");
  assert.equal((await publicCall("POST", `/v1/forms/public/${call.public_key}/submit`, { answers: { contact: { name: "X", phone: "5550001111" } } })).status, 404);
  assert.equal((await client.raw("GET", `/v1/forms/organizations/${orgId}/staff-forms/${website.id}`)).statusCode, 404, "a website-only form is not offered to staff");

  const loaded = (await client.request("GET", `/v1/forms/organizations/${orgId}/staff-forms/${call.id}`)).form;
  assert.equal(loaded.steps[0].items[0].kind, "contact");
  assert.equal(JSON.stringify(loaded).includes("notify_role_ids"), false, "settings stay server-side");

  const invalid = await client.raw("POST", `/v1/forms/organizations/${orgId}/staff-forms/${call.id}/submit`, { answers: { contact: { name: "No Phone" } } });
  assert.equal(invalid.statusCode, 422, invalid.body);
  const payload = { submission_id: "staff-1", answers: { contact: { name: "Caller Person", phone: "(555) 222-3333" }, address: "12 Elm Street, Tacoma, WA 98402", found_us: "referral", referred_by: "Pat Neighbor", notes: "Wants a quote this week." } };
  const saved = await client.request("POST", `/v1/forms/organizations/${orgId}/staff-forms/${call.id}/submit`, payload);
  assert.equal(saved.accepted, true);
  assert.ok(saved.project_id, "a staff submission answers with the new lead");
  const again = await client.request("POST", `/v1/forms/organizations/${orgId}/staff-forms/${call.id}/submit`, payload);
  assert.equal(again.project_id, saved.project_id, "a resend lands on the same lead");

  const project = (await client.request("GET", `/v1/platform/organizations/${orgId}/projects/${saved.project_id}`)).document.data;
  assert.equal(project.source, "manual_lead");
  assert.equal(project.lead_source.provider, "Call-in lead");
  assert.ok(project.lead_source.entered_by_user_id, "the lead records who entered it");
  assert.equal(project.contacts[0].name, "Caller Person");
  assert.equal(project.form_submission.answers.referred_by, "Pat Neighbor");
  assert.equal(project.summary, "Wants a quote this week.");
  const submissions = await client.request("GET", `/v1/forms/organizations/${orgId}/forms/${call.id}/submissions`);
  assert.equal(submissions.submissions.length, 1);
  assert.ok(submissions.submissions[0].entered_by_user_id);

  // Turning staff entry off takes it out of the menu once republished.
  const form = (await client.request("GET", `/v1/forms/organizations/${orgId}/forms/${call.id}`)).form;
  form.definition.settings.staff.enabled = false;
  const edited = (await client.request("PATCH", `/v1/forms/organizations/${orgId}/forms/${call.id}`, { definition: form.definition, expected_revision: form.revision })).form;
  await client.request("POST", `/v1/forms/organizations/${orgId}/forms/${call.id}/publish`, { expected_revision: edited.revision });
  assert.deepEqual((await client.request("GET", `/v1/forms/organizations/${orgId}/staff-forms`)).forms, []);
});

test("Staff entry is offered by role: no roles means everyone who may create projects", async () => {
  const { staffFormOfferedTo } = await import("../forms/service.js");
  const definition = (staff: Record<string, unknown>) => ({ settings: { staff: { enabled: true, only: true, label: "", role_ids: [], ...staff } } }) as any;
  const person = (role: string, roles: string[] = []) => ({ orgId: "o", userId: "u", role, accessProfile: { access_role_ids: roles } }) as any;
  assert.equal(staffFormOfferedTo(person("member"), definition({})), true);
  assert.equal(staffFormOfferedTo(person("member"), definition({ enabled: false })), false);
  assert.equal(staffFormOfferedTo(person("member", ["inside_sales"]), definition({ role_ids: ["inside_sales"] })), true);
  assert.equal(staffFormOfferedTo(person("member", ["installer"]), definition({ role_ids: ["inside_sales"] })), false);
  assert.equal(staffFormOfferedTo(person("admin"), definition({ role_ids: ["inside_sales"] })), true, "administrators are offered every staff form");
});

test("The form builder (GP-584): an agentic conversation per form, opening on what the form is, the form in the prompt", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  await enableExpandedPlatformFixture(orgId, { "apps.assistant": true });
  const own = (await client.request("POST", `/v1/forms/organizations/${orgId}/forms`, { template: "blank", name: "Our own form" })).form;
  const contact = (await client.request("POST", `/v1/forms/organizations/${orgId}/forms`, { template: "contact", name: "Homepage contact" })).form;
  await client.request("PUT", `/v1/flows/organizations/${orgId}/flows/form_build`, { publish: true, definition: { schema_version: 2, name: "Form builder", kind: "agentic", start: "build", steps: [{ id: "build", title: "Build it", blocks: [] }],
    agent: { title: "Form builder", instructions: "Build the form.", open: "preview", subject: "form", opening: [{ content: "What should this form do?" }], widgets: [{ id: "preview", label: "Preview", source: "host" }, { id: "build", label: "Build", source: "host" }] } } });

  // One conversation per form, about that form; an empty form asks what it is for, a started one says what it does.
  const first = await client.request("POST", `/v1/flows/organizations/${orgId}/agentic/form_build/conversation`, { form_id: own.id });
  const second = await client.request("POST", `/v1/flows/organizations/${orgId}/agentic/form_build/conversation`, { form_id: contact.id });
  assert.equal(first.thread.subject_id, `agentic-flow:form_build:${own.id}`);
  assert.equal(second.thread.subject_id, `agentic-flow:form_build:${contact.id}`);
  const flow = await import("../forms/form-flow.js");
  const owner = { orgId, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default" } as any;
  // What its opening line and suggestions are chosen by (the entry's, flows/editor-assistant.ts).
  const [empty, started] = [await flow.formRecord(owner, own.id), await flow.formRecord(owner, contact.id)];
  assert.equal(empty!.facts.empty, true);
  assert.deepEqual([started!.name, started!.facts.does, started!.facts.published], ["Homepage contact", "captures a lead", false]);
  const prompt = await flow.formContext(owner, contact.id);
  assert.match(prompt, new RegExp(`The open form: "Homepage contact" \\(form_id ${contact.id}\\), a draft`));
  assert.match(prompt, /never call forms_show here/);

  // A form flow needs a form, and one of this organization.
  await assert.rejects(client.request("POST", `/v1/flows/organizations/${orgId}/agentic/form_build/conversation`, {}));
  await assert.rejects(client.request("POST", `/v1/flows/organizations/${orgId}/agentic/form_build/conversation`, { form_id: "form_not_here" }));
});

test("Allowed domains: a form shows and submits only on the websites its owner lists, and always on its own link", async () => {
  const client = createSessionClient();
  const { orgId } = await register(client);
  const form = await createPublished(client, orgId, "contact");
  const key = form.public_key;
  const from = async (origin: string | null, method = "GET", url = `/v1/forms/public/${key}`, payload?: unknown) =>
    (await (app.inject as any)({ method, url, payload, headers: origin ? { origin } : {} })).statusCode as number;
  assert.equal(await from("https://anywhere.example"), 200, "no domains listed: every website may embed it");
  const saved = (await client.request("PATCH", `/v1/forms/organizations/${orgId}/forms/${form.id}`, { embed: { allowed_domains: "https://www.Acme-Roofing.com/contact, *.acme.example" } })).form;
  assert.deepEqual(saved.embed.allowed_domains, ["www.acme-roofing.com", "*.acme.example"]);
  assert.equal(saved.has_unpublished_changes, false, "allowed domains apply at once, without publishing");
  assert.equal(await from("https://www.acme-roofing.com"), 200);
  assert.equal(await from("https://shop.acme.example"), 200);
  assert.equal(await from("https://acme.example"), 200);
  assert.equal(await from("https://evil.example"), 403);
  assert.equal(await from("https://evil.example", "POST", `/v1/forms/public/${key}/submit`, { answers: {} }), 403);
  assert.equal(await from(null), 200, "the share link's own page (no Origin) always works");
  const bad = await client.raw("PATCH", `/v1/forms/organizations/${orgId}/forms/${form.id}`, { embed: { allowed_domains: ["not a domain"] } });
  assert.equal(bad.statusCode, 400);
  await client.request("PATCH", `/v1/forms/organizations/${orgId}/forms/${form.id}`, { embed: { allowed_domains: [] } });
  assert.equal(await from("https://evil.example"), 200);
});
