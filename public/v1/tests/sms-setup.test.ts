import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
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
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-sms-setup-test-"));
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
  process.env.FIRSTMEASURE_JOB_WORKERS = "0";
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
    email: `sms-owner-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Dana Ortiz",
    company: "Ortiz Roofing",
    organization_id: `org_sms_setup_${suffix}`
  });
  await enableExpandedPlatformFixture(registered.organization.id);
  return { orgId: String(registered.organization.id), userId: String(registered.user?.id || ""), suffix };
}


/**
 * The step by step wizard's own rules and wording, read out of the file that runs in the browser: what the agentic setup
 * saves has to satisfy them word for word, since either one can finish a registration the other began.
 */
async function wizard() {
  const source = await readFile(new URL("../../libraries/apps/settings/sms-registration.js", import.meta.url), "utf8");
  const part = source.slice(source.indexOf("const smsDefaults = {"), source.indexOf("function smsRegistrationHome("));
  assert.ok(part.length > 10_000, "the wizard's rules moved: point this at them");
  return new Function("window", "escapeHtml", "env", `${part}; return { smsGeneratedCampaign, smsStepIssues };`)({}, String, { state: () => null }) as {
    smsGeneratedCampaign: (profile: unknown) => any; smsStepIssues: (step: string, profile: unknown) => string[] };
}

test("the agentic texting setup takes a business from nothing to submitted (GP-676)", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await registerOwner(client);
  const { saveCapabilityValues, isCapabilityEnabled } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "apps.comms": true, "comms.sms": false, "platform.sms_settings": false });
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const ctx = await backgroundAuthContext(orgId, userId);
  const { smsSetupStatus } = await import("../comms/sms-setup.js");
  const { openingFor, smsSetupTools } = await import("../comms/sms-assistant.js");
  const tool = (name: string) => smsSetupTools.find((entry) => entry.name === name)!;
  const run = (subject = "agentic-flow:sms_setup"): any => ({ agentId: "assistant", orgId, branchId: "default", userId, ctx, subjectId: subject, input: {}, scratch: {}, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
  const save = async (answers: Record<string, unknown>) => { const result: any = await tool("sms_setup_save").execute(run(), answers); assert.equal(result.ok, true, JSON.stringify(result)); return smsSetupStatus(ctx); };
  const messaging = `/v1/messaging/organizations/${orgId}/sms`;
  const browser = await wizard();
  const stored = async () => (await client.request("GET", `${messaging}/setup`)).profiles[0];

  // Nothing saved: what the company gave is offered, not taken as said; reading makes nothing and turns nothing on.
  const fresh = await smsSetupStatus(ctx);
  assert.equal(fresh.state, "none");
  assert.equal(fresh.registration_id, "");
  assert.equal(fresh.values.brand_name, "Ortiz Roofing");
  assert.deepEqual([fresh.values.first_name, fresh.values.last_name], ["Dana", "Ortiz"]);
  assert.ok(fresh.from_company.includes("brand_name"));
  assert.equal(fresh.next, "business");
  assert.doesNotMatch(JSON.stringify(fresh), /pending\.invalid/, "a page that does not exist yet is never shown");
  assert.equal(await isCapabilityEnabled(orgId, "comms.sms"), false);
  assert.equal(openingFor(fresh), null, "a new setup plays the flow's own opening");

  // The first answer turns texts on and makes the registration.
  const first = run();
  const said: any = await tool("sms_setup_save").execute(first, { business_type: "company", legal_name: "Ortiz Roofing LLC" });
  assert.equal(said.ok, true, JSON.stringify(said));
  assert.ok(first.renders.some((render: any) => render.widget === "sms_business" && render.open && render.set?.saved));
  assert.equal(await isCapabilityEnabled(orgId, "comms.sms"), true);
  assert.deepEqual(said.pieces.find((piece: any) => piece.piece === "business").still_needs, ["a 9 digit tax ID (EIN)"]);

  // The tax ID, agreeing and submitting are not something a tool can do.
  for (const never of [{ ein: "12-3456789" }, { tax_id: "123456789" }, { agreed: true }, { messageFlowConfirmed: true }, { submit: true }]) {
    const refused: any = await tool("sms_setup_save").execute(run(), never);
    assert.notEqual(refused.ok, true, JSON.stringify(never));
  }
  assert.match(JSON.stringify(await tool("sms_setup_save").execute(run(), { legal_name: "Ortiz 12-3456789" })), /tax ID/);
  assert.ok(!smsSetupTools.some((entry) => /submit|reserve|buy|agree|code/.test(entry.name)));

  // The person types it in the widget, which saves it through the registration's own route; only its last digits come back.
  const registration = (await smsSetupStatus(ctx)).registration_id;
  await client.request("PATCH", `${messaging}/compliance-profiles/${registration}`, { brand: { ein: "12-3456789" } });
  const withTax = await smsSetupStatus(ctx);
  assert.equal(withTax.values.tax_id_last4, "6789");
  assert.doesNotMatch(JSON.stringify(withTax), /3456789/);
  assert.equal(withTax.pieces[0]!.state, "done");
  // GP-747: Review shows the words with what the company filled in, and saving exactly that (what submitting does first)
  // changes none of them, so the box ticked for them still counts.
  const filledIn = withTax.pieces.filter((piece) => piece.state === "confirm").map((piece) => piece.id);
  assert.ok(filledIn.length, JSON.stringify(withTax.pieces));
  assert.ok(withTax.agreement!.items.some((entry) => entry.text.includes("Ortiz Roofing")));
  const confirmed = await save({ brand_name: withTax.values.brand_name, first_name: withTax.values.first_name, last_name: withTax.values.last_name });
  // How customers agree is still unanswered here, so that one line is not settled yet.
  const settledWords = (agreement: typeof withTax.agreement) => agreement!.items.filter((entry) => entry.id !== "consent_process");
  assert.deepEqual(settledWords(confirmed.agreement), settledWords(withTax.agreement));

  // Answers are put right where they can be, and refused in plain words where they cannot.
  for (const [answer, why] of [[{ email: "owner@signup-sandbox.test" }, /can.t receive email/], [{ phone: "12" }, /not a US phone/], [{ state: "Ontario" }, /not a US state/], [{ postal_code: "78" }, /5 digits/]] as const) assert.match(JSON.stringify(await tool("sms_setup_save").execute(run(), answer)), why);
  let status = await save({ brand_name: "Ortiz Roofing", website: "ortizroofing.com", first_name: "Dana", last_name: "Ortiz", email: "hello@ortizroofing.com", phone: "(512) 555-0142" });
  status = await save({ street: "100 Congress Ave", city: "Austin", state: "texas", postal_code: "78701" });
  assert.equal(status.values.website, "https://ortizroofing.com");
  assert.equal(status.values.phone, "+15125550142");
  assert.equal(status.values.state, "TX");
  assert.equal(status.next, "program", "the texting program is FirstMate's wording until they say it is right");
  assert.equal(status.pieces.find((piece) => piece.id === "program")!.state, "confirm");
  assert.match(openingFor(status)!.content, /Welcome back\. 4 of 8 parts are done\.\s+What will you text customers about\?/);

  // A form saved in a widget, or an offered reply tapped, is answered with the next question and no model call.
  const { agenticFlowPresetReply } = await import("../flows/agentic.js");
  const turn = (message: string, ui: Record<string, unknown> = {}) => ({ ...run(), input: { ui_context: { flow_id: "sms_setup", ...ui } } });
  const lastAsked = (widget: string, replies: string[] = []) => ({ data: { renders: [{ type: "agentic_widget", widget, open: true }, { type: "reply_options", suggested_replies: replies }] } });
  const form = turn("", { sms_piece: "address", sms_said: "The address is 100 Congress Ave." });
  const followed = await agenticFlowPresetReply(form, "The address is 100 Congress Ave.", lastAsked("sms_address"));
  assert.match(followed!.content, /^Got it\. What will you text customers about\?/);
  assert.ok(form.renders.some((render: any) => render.widget === "sms_program" && render.open));
  assert.equal(await agenticFlowPresetReply(turn("", { sms_piece: "address", sms_said: "The address is 100 Congress Ave." }), "and what does this cost?", lastAsked("sms_address")), null, "what they type goes to the model");
  const tapped = await agenticFlowPresetReply(turn(""), "Conversations and job updates", lastAsked("sms_program", ["Conversations and job updates", "Those and offers or reviews"]));
  assert.match(tapped!.content, /How do customers agree/);
  assert.equal((await smsSetupStatus(ctx)).next, "consent");
  assert.equal(await agenticFlowPresetReply(turn(""), "On our website", lastAsked("sms_consent", ["On our website"])), null, "a website form needs its page: the model asks for it");

  // The program in the words the wizard would have written, for what they text about.
  status = await save({ purposes: ["conversations", "updates"] });
  assert.equal(status.next, "consent", "how customers agree is a question of its own");
  assert.equal(status.pieces.find((piece) => piece.id === "consent")!.state, "missing", "never assumed: it has to be what they really do");
  assert.deepEqual(status.values.opt_in_methods, []);
  status = await save({ opt_in_methods: ["in_person", "paper_form"] });
  const sameWords = async (what: string) => {
    const profile = await stored(), expected = browser.smsGeneratedCampaign({ ...profile, campaign: { ...profile.campaign, standardWording: true } });
    for (const key of ["description", "messageFlow", "optInDisclosure", "sample1", "sample2", "sample3", "sample4", "optinMessage", "optoutMessage", "helpMessage", "usecase", "enabledFeatures", "optInMethods", "standardWording", "embeddedLink", "embeddedPhone"]) assert.deepEqual(profile.campaign[key], expected[key], `${what}: ${key}`);
  };
  await sameWords("conversations and updates");
  status = await save({ purposes: ["conversations", "updates", "marketing"] });
  await sameWords("with marketing");
  assert.equal(status.values.samples.length, 4);
  assert.equal(status.pieces.find((piece) => piece.id === "program")!.state, "done", JSON.stringify(status.pieces));
  status = await save({ purposes: ["conversations", "updates"] });
  assert.equal(status.values.samples.length, 2, "marketing taken out takes its examples with it");

  // Their own line is kept when other answers change; ours follow the new name.
  const own = "Ortiz Roofing: Your crew arrives at 8 AM. Reply STOP to opt out.";
  status = await save({ samples: ["", own] });
  assert.equal(status.values.standard_wording, false);
  status = await save({ brand_name: "Ortiz Roofing Co" });
  assert.ok(status.values.samples.includes(own));
  assert.match(status.values.description, /^Ortiz Roofing Co uses FirstMate/);
  status = await save({ standard_wording: true });
  assert.equal(status.values.standard_wording, true);
  assert.ok(!status.values.samples.includes(own));
  await sameWords("after putting the standard wording back");

  // Agreeing on a website form says so, and needs the page.
  status = await save({ opt_in_methods: ["website_form"] });
  assert.ok(status.pieces.find((piece) => piece.id === "consent")!.missing.includes("the public page where customers agree"));
  status = await save({ opt_in_url: "https://ortizroofing.com/quote" });
  assert.match(status.values.message_flow, /on our website form, with a box they tick/);
  assert.equal(status.pieces.find((piece) => piece.id === "consent")!.state, "done");

  // A number: looking is the agent's, reserving the person's.
  const looking = run();
  const numbers: any = await tool("sms_numbers_find").execute(looking, { area_code: "512" });
  assert.ok(numbers.found > 0, JSON.stringify(numbers));
  assert.equal(looking.renders.at(-1).set.area_code, "512");
  assert.equal((await smsSetupStatus(ctx)).number.primary, null);
  await client.request("POST", `${messaging}/compliance-profiles/${registration}/select-number`, { phone_number: "+15125550177", area_code: "512", display_number: "(512) 555-0177" });
  status = await smsSetupStatus(ctx);
  assert.equal(status.number.primary?.reserved, true);
  assert.equal(status.next, "review");
  assert.equal(status.number.can_add, true);

  // Agreeing is the person's, and changing an answer takes it back.
  const at = `${messaging}/compliance-profiles/${registration}`;
  const agree = async () => {
    await client.request("POST", `${at}/agreement`, { hash: (await smsSetupStatus(ctx)).agreement!.hash, agreed: true });
    await client.request("PATCH", at, { campaign: { messageFlowConfirmed: true, autoSubmitCampaign: true } });
  };
  // GP-747: the list the box covers has every word that goes out, and nothing is submitted without it.
  const shown = (await smsSetupStatus(ctx)).agreement!, words = (id: string) => shown.items.find((entry) => entry.id === id)?.text;
  const now = (await stored()).campaign;
  assert.equal(shown.agreed, null);
  for (const [id, key] of [["description", "description"], ["consent_wording", "optInDisclosure"], ["sample1", "sample1"], ["sample2", "sample2"], ["start_reply", "optinMessage"], ["stop_reply", "optoutMessage"], ["help_reply", "helpMessage"], ["privacy", "privacyPolicyLink"], ["terms", "termsAndConditionsLink"]] as const) assert.equal(words(id), now[key], id);
  assert.ok(words("consent_process")!.startsWith(now.messageFlow));
  assert.equal(words("first_text"), "Reply STOP to opt out.");
  assert.ok(shown.items.filter((entry) => entry.group === "answers").length >= 7, "the carriers' yes and no questions too");
  const refused = async (path: string, code: string, body: unknown = { submit: true }) => { const response = await client.raw("POST", `${at}/${path}`, body); assert.equal(response.statusCode, 409, response.body); assert.equal(JSON.parse(response.body).error, code, response.body); };
  await refused("submit-brand", "sms_agreement_required");
  await client.request("PATCH", at, { campaign: { messageFlowConfirmed: true }, sms_agreement: { hash: shown.hash } });
  await refused("submit-brand", "sms_agreement_required");
  assert.equal((await client.raw("POST", `${at}/agreement`, { hash: shown.hash, agreed: false })).statusCode, 400);
  await refused("agreement", "sms_agreement_changed", { hash: "something else", agreed: true });
  await agree();
  const kept = (await stored()).sms_agreement;
  assert.deepEqual([kept.hash, kept.items, kept.attestation, kept.user_id, kept.version], [shown.hash, shown.items, shown.attestation, userId, shown.version], "exactly what was shown, by whom");
  assert.ok(Date.parse(kept.agreed_at));
  assert.equal((await smsSetupStatus(ctx)).agreement!.agreed!.user_id, userId);
  // A detail that changes none of those words leaves it; one that does takes it back.
  status = await save({ email: "texts@ortizroofing.com" });
  assert.equal(status.agreement!.agreed, null, "the HELP reply names the email");
  await refused("submit-brand", "sms_agreement_required");
  await agree();
  // Everything the wizard's Review would hold it up for is there (the masked tax ID is the one thing it re-reads itself).
  const ready = await stored();
  assert.deepEqual(browser.smsStepIssues("summary", { ...ready, brand: { ...ready.brand, ein: "12-3456789" } }), []);

  // The carriers, stood in for: the only place this test would leave the machine.
  const sent: Array<{ url: string; body: any }> = [];
  const carriers = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      response.setHeader("content-type", "application/json");
      if (request.method === "POST") sent.push({ url: String(request.url), body: JSON.parse(body || "{}") });
      if (request.method === "POST" && request.url === "/10dlc/brand") return response.end(JSON.stringify({ brandId: "B_GP676", identityStatus: "VERIFIED" }));
      if (request.method === "POST" && request.url === "/10dlc/campaignBuilder") return response.end(JSON.stringify({ campaignId: "C_GP676", campaignStatus: "TCR_ACCEPTED" }));
      response.statusCode = 404;
      response.end(JSON.stringify({ error: "not_found" }));
    });
  });
  await new Promise<void>((resolve) => carriers.listen(0, "127.0.0.1", resolve));
  const { env } = await import("../src/config/env.js");
  const previous = { telnyxApiKey: env.telnyxApiKey, telnyxBaseUrl: env.telnyxBaseUrl };
  Object.assign(env, { telnyxApiKey: "KEY_TEST", telnyxBaseUrl: `http://127.0.0.1:${(carriers.address() as any).port}` });
  try {
    await client.request("POST", `${messaging}/compliance-profiles/${registration}/submit-brand`, { submit: true });
    await client.request("POST", `${messaging}/compliance-profiles/${registration}/submit-campaign`, { submit: true });
  } finally {
    Object.assign(env, previous);
    await new Promise<void>((resolve) => carriers.close(() => resolve()));
  }
  const told = sent.find((entry) => entry.url === "/10dlc/campaignBuilder")!.body;
  assert.match(told.optinMessage, /STOP/);
  assert.ok(told.description.length >= 40 && told.messageFlow.length >= 40 && told.sample1 && told.sample2, "the carriers get the program as it was written");
  assert.equal(sent.find((entry) => entry.url === "/10dlc/brand")!.body.mock, true);
  status = await smsSetupStatus(ctx);
  assert.equal(status.state, "approved", "a simulated registration is approved as soon as it is submitted");
  assert.ok(status.pieces.every((piece) => piece.state === "done"));
  assert.deepEqual(openingFor(status)!.widgets, ["sms_status"]);
  assert.match(JSON.stringify(await tool("sms_setup_save").execute(run(), { brand_name: "Another" })), /with the carriers/);
});

test("one person with no tax ID, and someone who may not change settings (GP-676)", async () => {
  const client = createSessionClient();
  const { orgId, userId } = await registerOwner(client);
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "apps.comms": true });
  const { backgroundAuthContext } = await import("../platform/auth.js");
  const { userPublicationContext } = await import("../platform/publication/context.js");
  const { saveSmsSetup } = await import("../comms/sms-setup.js");
  const ctx = await backgroundAuthContext(orgId, userId), as = (person: any) => userPublicationContext(person, { mode: "command" });
  let status = await saveSmsSetup(as(ctx), { business_type: "sole_proprietor" });
  assert.equal(status.pieces[0]!.state, "done", "no legal name or tax ID is asked of one person");
  status = await saveSmsSetup(as(ctx), { first_name: "Dana", last_name: "Ortiz", email: "dana@ortizroofing.com", phone: "5125550142" });
  assert.deepEqual(status.pieces.find((piece) => piece.id === "contact")!.missing, ["a mobile phone for the identity code"]);
  status = await saveSmsSetup(as(ctx), { mobile_phone: "5125550199" });
  assert.equal(status.pieces.find((piece) => piece.id === "brand")!.state, "missing");
  status = await saveSmsSetup(as(ctx), { website: "danastiles.com" });
  assert.equal(status.pieces.find((piece) => piece.id === "brand")!.state, "done", "the name beside it on the form is settled with it, never asked again");
  assert.ok(status.values.brand_name && !status.from_company.includes("brand_name"));
  assert.equal(status.pieces.find((piece) => piece.id === "contact")!.state, "done");

  // Submitted, then the code: a simulated registration texts nobody and takes any code, so the setup can be gone through.
  await saveSmsSetup(as(ctx), { street: "88 Pecan St", city: "Austin", state: "TX", postal_code: "78701", purposes: ["conversations", "updates"] });
  status = await saveSmsSetup(as(ctx), { opt_in_methods: ["in_person"] });
  const messaging = `/v1/messaging/organizations/${orgId}/sms`, at = `${messaging}/compliance-profiles/${status.registration_id}`;
  await client.request("POST", `${at}/select-number`, { phone_number: "+15125550178", area_code: "512", display_number: "(512) 555-0178" });
  await client.request("POST", `${at}/agreement`, { hash: status.agreement!.hash, agreed: true });
  await client.request("PATCH", at, { campaign: { messageFlowConfirmed: true, autoSubmitCampaign: true } });
  const asked: string[] = [];
  const carriers = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      asked.push(`${request.method} ${request.url}`);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(request.url === "/10dlc/campaignBuilder" ? { campaignId: "C_SOLE", campaignStatus: "TCR_ACCEPTED" } : { brandId: "B_SOLE", identityStatus: "UNVERIFIED" }));
    });
  });
  await new Promise<void>((resolve) => carriers.listen(0, "127.0.0.1", resolve));
  const { env } = await import("../src/config/env.js");
  const { smsSetupStatus } = await import("../comms/sms-setup.js");
  const previous = { telnyxApiKey: env.telnyxApiKey, telnyxBaseUrl: env.telnyxBaseUrl };
  Object.assign(env, { telnyxApiKey: "KEY_TEST", telnyxBaseUrl: `http://127.0.0.1:${(carriers.address() as any).port}` });
  try {
    await client.request("POST", `${at}/submit-brand`, { submit: true });
    status = await smsSetupStatus(ctx);
    assert.deepEqual([status.review.code.needed, status.review.code.requested], [true, false], JSON.stringify(status.review));
    await client.request("POST", `${at}/sole-proprietor/otp/request`, {});
    status = await smsSetupStatus(ctx);
    assert.equal(status.review.code.requested, true);
    await client.request("POST", `${at}/sole-proprietor/otp/verify`, { otp_pin: "123456" });
    status = await smsSetupStatus(ctx);
    assert.equal(status.review.code.needed, false);
    assert.equal(status.review.steps[0]!.state, "done");
    await client.request("POST", `${at}/refresh-status`, {});
    assert.equal((await smsSetupStatus(ctx)).review.steps[0]!.state, "done", "reading the test brand again does not take the code back");
    await client.request("POST", `${at}/submit-campaign`, { submit: true });
    assert.equal((await smsSetupStatus(ctx)).state, "approved");
    assert.ok(!asked.some((line) => /otp/i.test(line)), asked.join("; "));
  } finally {
    Object.assign(env, previous);
    await new Promise<void>((resolve) => carriers.close(() => resolve()));
  }
  await assert.rejects(() => saveSmsSetup(as({ ...ctx, role: "user", permissions: {} }), { brand_name: "X" }), /Company settings access/);
});

test("the agentic texting setup is a valid flow, at its launch point, and declares every widget the assistant shows (GP-676)", async () => {
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  const snapshot = JSON.parse(await readFile(new URL("../config-library/snapshot/flow_template/sms_setup.json", import.meta.url), "utf8"));
  const definition = snapshot.data.definition, widgets = definition.agent.widgets.map((widget: any) => widget.id);
  assert.deepEqual(flowDefinitionSchema.safeParse(definition).error?.issues || [], []);
  assert.deepEqual(definition.metadata.launch_points, ["comms.texting.setup"]);
  const [server, browser] = await Promise.all([readFile(new URL("../comms/sms-assistant.ts", import.meta.url), "utf8"), readFile(new URL("../../libraries/flows/agentic-sms-widgets.js", import.meta.url), "utf8")]);
  for (const id of new Set([...`${server}${browser}`.matchAll(/["']sms_(?:kind|business|brand|contact|address|program|consent|wording|number|plan|review|code|status)["']/g)].map(([match]) => match.slice(1, -1)))) assert.ok(widgets.includes(id), `${id} is a widget of the flow`);
  for (const step of definition.steps) for (const id of step.agent.widgets) assert.ok(widgets.includes(id), id);
});
