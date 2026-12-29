import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import test, { after, before } from "node:test";
import { chooseOffer, financingFixture, financingOrg, homeownerProject, loans, noticed, OFFER, saveOffers, sendNotice, told } from "./helpers/financing-fixture.js";
import { sessionClient } from "./helpers/money-fixture.js";
import { TEST_LIBRARY_AUTHOR } from "./helpers/config-library.js";

// What happens to a loan a homeowner agreed to share (docs/architecture/financing.md, "Funding"): the lender's notices
// through Impact, believed or not; Impact's API as the better witness; who is told; what staff may do; the simulator.

financingFixture("financing-funding");

/** Impact's API as it documents itself: one action, and the list of what changed. */
const impact = { actions: new Map<string, Record<string, string>>(), asked: [] as string[], status: 200, pages: false };
let server: Server;
const FUNDED = { event_name: "Funded Loan", status: "APPROVED" };

before(async () => {
  await saveOffers();
  server = createServer((request, response) => {
    impact.asked.push(String(request.url));
    const url = new URL(String(request.url), "http://impact"), send = (status: number, body: unknown) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(body)); };
    if (request.headers.authorization !== `Basic ${Buffer.from("SID1:TOKEN1").toString("base64")}`) return send(401, {});
    if (impact.status !== 200) return send(impact.status, {});
    if (url.pathname === "/Mediapartners/SID1/Actions") {
      if (!url.searchParams.get("StartDate") || !url.searchParams.get("EndDate")) return send(400, {});
      const all = [...impact.actions.values()], page = Number(url.searchParams.get("Page") || 1);
      return impact.pages ? send(200, { Actions: all.slice(page - 1, page), "@nextpageuri": page < all.length ? `/Mediapartners/SID1/Actions?StartDate=a&EndDate=b&Page=${page + 1}` : "" }) : send(200, { Actions: all, "@nextpageuri": "" });
    }
    const action = impact.actions.get(decodeURIComponent(url.pathname.replace("/Mediapartners/SID1/Actions/", "")));
    return action ? send(200, action) : send(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
after(() => { server?.close(); });

/** Runs with Impact's API configured, as it will be one day; without, a notice alone counts. */
async function withApi(work: () => Promise<void>) {
  const { env } = await import("../src/config/env.js"), { resetImpactLimitsForTests } = await import("../financing/impact.js");
  const settings = env as unknown as Record<string, string>, address = server.address() as { port: number };
  Object.assign(settings, { impactAccountSid: "SID1", impactAuthToken: "TOKEN1", impactApiBase: `http://127.0.0.1:${address.port}` });
  Object.assign(impact, { status: 200, pages: false, asked: [] }); impact.actions.clear(); resetImpactLimitsForTests();
  try { await work(); } finally { Object.assign(settings, { impactAccountSid: "", impactAuthToken: "" }); resetImpactLimitsForTests(); }
}
/** Makes failed notices due again now. */
async function retryNow(eventId: string) {
  await (await import("../messaging/communications_storage.js")).requeueWebhookInboxEvent("impact", eventId);
  return (await import("../financing/notices.js")).drainImpactInbox();
}
const kept = async (eventId: string) => (await import("../messaging/communications_storage.js")).readWebhookInboxEvent("impact", eventId);

test("a notice needs the secret: wrong or missing is refused, and without one configured there is no such route", async () => {
  for (const method of ["GET", "POST"] as const) {
    assert.equal((await sendNotice({ action_id: "s1", ...FUNDED }, { secret: "wrong", method })).statusCode, 401);
    assert.equal((await sendNotice({ action_id: "s1", ...FUNDED }, { secret: null, method })).statusCode, 401);
  }
  const { env } = await import("../src/config/env.js"), settings = env as unknown as Record<string, string>, secret = settings.impactNoticeSecret!;
  settings.impactNoticeSecret = "";
  try {
    assert.equal((await sendNotice({ action_id: "s1", ...FUNDED })).statusCode, 404);
    assert.equal((await sendNotice({ action_id: "s1", ...FUNDED }, { secret: "" })).statusCode, 404, "an empty secret opens nothing");
  } finally { settings.impactNoticeSecret = secret; }
  assert.equal(await kept("s1:APPROVED"), null);
});

test("applied, then funded: the record moves, billing is told once, and the same notice twice changes nothing", async () => {
  const { client, orgId, userId } = await financingOrg();
  await homeownerProject(client, orgId, "loan_a");
  const click = await chooseOffer(orgId, "loan_a");
  await noticed({ action_id: "a1", event_name: " funding  FORM submit ", status: "PENDING", subId1: click, payout: "123.45", amount: "18000" });
  assert.equal((await loans(orgId))[0]!.state, "applied");
  assert.deepEqual(await told(orgId), [], "an application interrupts nobody");
  assert.deepEqual((await kept("a1:PENDING"))!.payload, {}, "nothing of the notice stays once it is handled");

  await noticed({ ACTION_ID: "a2", EVENT_NAME: "Funded Loan", STATUS: "approved", SUBID1: click }, { method: "GET" });
  const [loan] = await loans(orgId);
  assert.equal(loan!.state, "funded"); assert.equal(loan!.funded_by, "lender");
  assert.deepEqual([loan!.project_id, loan!.offer_id, loan!.click_id, loan!.consent.text], ["loan_a", "lender_personal", click, "Tell Money Test Roofing when my loan is funded"], "a step changes only itself");
  const [note, ...more] = await told(orgId);
  assert.equal(more.length, 0);
  assert.deepEqual(note!.target_user_ids, [userId]);
  assert.match(note!.title, /Pat Customer's loan is funded/);
  assert.match(note!.body, /not a payment/);
  assert.equal(note!.frontend_action.project_id, "loan_a");

  for (const status of ["APPROVED", "PENDING", "APPROVED"]) await noticed({ action_id: "a2", event_name: "Funded Loan", status, subId1: click });
  assert.equal((await loans(orgId))[0]!.history.length, 3);
  assert.equal((await told(orgId)).length, 1);
  const { payments } = await client.request("GET", `/v1/payments/organizations/${orgId}/projects/loan_a/payments`);
  assert.deepEqual(payments, [], "a funded loan is never money received");
});

test("both offers of one homeowner are followed apart", async () => {
  const { client, orgId } = await financingOrg();
  await homeownerProject(client, orgId, "loan_both");
  await chooseOffer(orgId, "loan_both");
  const heloc = await chooseOffer(orgId, "loan_both", "lender_heloc");
  await noticed({ action_id: "b1", ...FUNDED, subId1: heloc });
  assert.deepEqual(Object.fromEntries((await loans(orgId)).map((loan) => [loan.offer_id, loan.state])), { lender_personal: "opened", lender_heloc: "funded" });
});

test("out of order: a late application leaves it funded, and a reversal that came first wins", async () => {
  const { client, orgId } = await financingOrg();
  await homeownerProject(client, orgId, "loan_order");
  const click = await chooseOffer(orgId, "loan_order");
  await noticed({ action_id: "o2", ...FUNDED, subId1: click });
  await noticed({ action_id: "o1", event_name: "Funding Form Submit", status: "APPROVED", subId1: click });
  const [loan] = await loans(orgId);
  assert.equal(loan!.state, "funded"); assert.ok(loan!.applied_at);

  await homeownerProject(client, orgId, "loan_order_2");
  const second = await chooseOffer(orgId, "loan_order_2");
  await noticed({ action_id: "o3", event_name: "Funded Loan", status: "REVERSED", subId1: second });
  await noticed({ action_id: "o3", ...FUNDED, subId1: second });
  assert.equal((await loans(orgId, "loan_order_2"))[0]!.state, "opened");
  assert.equal((await told(orgId)).length, 1, "only the first loan's");
});

test("reversed after funding asks somebody to check, once; an application taken back says nothing", async () => {
  const { client, orgId } = await financingOrg();
  await homeownerProject(client, orgId, "loan_back");
  const click = await chooseOffer(orgId, "loan_back");
  await noticed({ action_id: "r1", event_name: "Funding Form Submit", status: "REVERSED", subId1: click });
  assert.equal((await loans(orgId))[0]!.state, "opened");
  await noticed({ action_id: "r2", ...FUNDED, subId1: click });
  for (let turn = 0; turn < 2; turn += 1) await noticed({ action_id: "r2", event_name: "Funded Loan", status: "REVERSED", subId1: click });
  assert.equal((await loans(orgId))[0]!.state, "check");
  assert.deepEqual((await told(orgId)).map((note) => note.kind).sort(), ["financing_check", "financing_funded"]);
  await noticed({ action_id: "r3", ...FUNDED, subId1: click });
  assert.equal((await loans(orgId))[0]!.state, "funded", "funded again is a new action");
  assert.equal((await told(orgId)).length, 3);
});

test("a notice we cannot place changes nothing and is not kept: no agreement, a made-up click id, another event", async () => {
  const { client, orgId } = await financingOrg(), other = await financingOrg();
  await homeownerProject(client, orgId, "loan_made_up");
  const click = await chooseOffer(orgId, "loan_made_up"), anonymous = await chooseOffer(orgId, "loan_made_up", "lender_heloc", false);
  const { financingClickId } = await import("../financing/records.js"), [loan] = await loans(orgId);
  for (const [action_id, event_name, subId1] of [["m1", "Funded Loan", anonymous], ["m2", "Loan Declined", click], ["m3", "Funded Loan", ""], ["m4", "Funded Loan", "{SubId1}"], ["m5", "", click]] as const) {
    const result = await noticed({ action_id, event_name, status: "APPROVED", subId1 });
    assert.equal(result.ignored, true, action_id); assert.equal(await kept(`${action_id}:APPROVED`), null, `${action_id} is not stored`);
  }
  // Well-formed ids that name nothing: another organization, one that never was, and a record that never was.
  for (const [action_id, subId1] of [["m6", financingClickId(other.orgId, loan!.id)], ["m7", financingClickId("org_never_was", loan!.id)], ["m8", financingClickId(orgId, `financing_${"0".repeat(24)}`)]] as const) {
    const result = await noticed({ action_id, ...FUNDED, subId1 });
    assert.deepEqual(result.drained, { processed: 1, failed: 0, dropped: 0 }, `${action_id} is settled, not tried again`);
  }
  assert.equal((await loans(orgId))[0]!.state, "opened");
  assert.deepEqual(await loans(other.orgId), []);
  assert.deepEqual([...await told(orgId), ...await told(other.orgId)], []);
});

test("with every switch off there is no page, no agreement and no record; one kept before is still followed", async () => {
  const { client, orgId } = await financingOrg({ "financing.offers": false, "financing.portal": false });
  const { portal } = await homeownerProject(client, orgId, "loan_off");
  const { moneyApp } = await import("./helpers/money-fixture.js"), { financingProjectRef } = await import("../financing/service.js");
  const response = await moneyApp().inject({ method: "POST", url: `/v1/financing/${orgId}/go/lender_personal`, headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams({ p: financingProjectRef(orgId, "loan_off"), tell: "1" }).toString() });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(await loans(orgId), []);
  assert.equal((await sessionClient().request("GET", portal)).financing, null);
  assert.equal(await sessionClient().refused("POST", `${portal}/financing`, { record_id: "financing_x", step: "funded" }), "financing_not_found");

  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "financing.offers": true });
  const click = await chooseOffer(orgId, "loan_off");
  await saveCapabilityValues(orgId, { "financing.offers": false });
  await noticed({ action_id: "off1", ...FUNDED, subId1: click });
  assert.equal((await loans(orgId))[0]!.state, "funded", "the homeowner was promised it");
});

test("Impact's API is believed over the notice, and a notice waits while it cannot answer", () => withApi(async () => {
  const { client, orgId } = await financingOrg();
  await homeownerProject(client, orgId, "loan_api");
  const click = await chooseOffer(orgId, "loan_api");
  impact.actions.set("p1", { Id: "p1", State: "PENDING", ActionTrackerName: "Funding Form Submit", SubId1: click });
  await noticed({ action_id: "p1", ...FUNDED, subId1: click });
  assert.equal((await loans(orgId))[0]!.state, "applied", "the notice said funded, Impact says applied");

  const unknown = await noticed({ action_id: "p2", ...FUNDED, subId1: click });
  assert.equal(unknown.drained.failed, 1, "Impact does not know it (yet)");
  assert.equal((await loans(orgId))[0]!.state, "applied");
  impact.actions.set("p2", { Id: "p2", State: "APPROVED", ActionTrackerName: "Funded Loan", SubId1: "f00" });
  await retryNow("p2:APPROVED");
  assert.equal((await loans(orgId))[0]!.state, "applied", "it is about another click");

  impact.actions.set("p3", { Id: "p3", State: "APPROVED", ActionTrackerName: "Funded Loan", SubId1: click });
  impact.status = 429;
  assert.equal((await noticed({ action_id: "p3", status: "APPROVED" })).drained.failed, 1);
  impact.status = 200;
  const asked = impact.asked.length;
  await retryNow("p3:APPROVED");
  assert.equal(impact.asked.length, asked, "told to slow down, it does not ask");
  (await import("../financing/impact.js")).resetImpactLimitsForTests();
  await retryNow("p3:APPROVED");
  assert.equal((await loans(orgId))[0]!.state, "funded", "a notice with only the action's id is looked up");
  assert.ok(impact.asked.every((path) => path.startsWith("/Mediapartners/SID1/Actions")));
}));

test("missed notices are found by reading what Impact changed lately", () => withApi(async () => {
  const { client, orgId } = await financingOrg();
  await homeownerProject(client, orgId, "loan_poll");
  const click = await chooseOffer(orgId, "loan_poll"), { pollImpactActions, drainImpactInbox } = await import("../financing/notices.js");
  impact.pages = true;
  impact.actions.set("q1", { Id: "q1", State: "APPROVED", ActionTrackerName: "Some other sale", SubId1: "elsewhere" });
  impact.actions.set("q2", { Id: "q2", State: "APPROVED", ActionTrackerName: "Funded Loan", SubId1: click });
  assert.deepEqual(await pollImpactActions(), { actions: 2, queued: 1 });
  await drainImpactInbox();
  assert.equal((await loans(orgId))[0]!.state, "funded");
  await pollImpactActions(); await drainImpactInbox();
  assert.equal((await told(orgId)).length, 1);
  impact.actions.set("q2", { ...impact.actions.get("q2")!, State: "REVERSED" });
  await pollImpactActions(); await drainImpactInbox();
  assert.equal((await loans(orgId))[0]!.state, "check");
}));

test("telling people is tried again until it worked, and still tells them once", async () => {
  const { client, orgId } = await financingOrg();
  await homeownerProject(client, orgId, "loan_retry");
  const click = await chooseOffer(orgId, "loan_retry"), { setWebhookInboxProbeForTests } = await import("../platform/webhook_inbox.js"), { changeFinancing } = await import("../financing/records.js");
  // The step was kept, and the process stopped before anyone was told.
  setWebhookInboxProbeForTests(async () => { await changeFinancing(orgId, (await loans(orgId))[0]!.id, { step: "funded", by: "lender", notice_id: "t1" }); throw new Error("stopped"); });
  try { assert.equal((await noticed({ action_id: "t1", ...FUNDED, subId1: click })).drained.failed, 1); } finally { setWebhookInboxProbeForTests(null); }
  assert.equal((await told(orgId)).length, 0);
  await retryNow("t1:APPROVED");
  assert.equal((await told(orgId)).length, 1);
});

test("staff: funded, put away and back need billing; the settings need company settings; everything is published", async () => {
  const { client, orgId, userId } = await financingOrg({ "platform.documents": true });
  await homeownerProject(client, orgId, "loan_staff");
  await chooseOffer(orgId, "loan_staff");
  const [loan] = await loans(orgId), prefix = `/v1/publication/organizations/${orgId}`, organization = { scope: "organization", organizationId: orgId };
  let turn = 0;
  const act = async (id: string, input: unknown) => (await client.request("POST", `${prefix}/actions/invoke`, { action: id, target: organization, input, idempotencyKey: `staff-${turn += 1}` })).value;
  const read = async (args = {}, target: Record<string, unknown> = organization) => client.request("POST", `${prefix}/data/read`, { provider: "financing", export: "records", target, args });

  const funded = (await act("financing.record.funded", { financing_id: loan!.id })).financing;
  assert.equal(funded.state, "funded"); assert.equal(funded.funded_by, "company"); assert.equal(funded.history.at(-1).user_id, userId);
  assert.equal(funded.click_id, undefined);
  assert.deepEqual(await told(orgId), [], "whoever said it is not told");
  assert.equal((await act("financing.record.close", { financing_id: loan!.id })).financing.state, "closed");
  assert.equal((await act("financing.record.reopen", { financing_id: loan!.id })).financing.state, "funded");

  const records = await read({ state: "funded" });
  assert.equal(records.status, "ready", JSON.stringify(records)); assert.deepEqual(records.value.records.map((row: any) => row.id), [loan!.id]);
  assert.deepEqual((await read({}, { scope: "project", organizationId: orgId, projectId: "loan_staff" })).value.records.length, 1);
  assert.deepEqual((await read({ state: "check" })).value.records, []);

  assert.deepEqual((await act("financing.settings.save", {})).settings, { portal: true, documents: false, email: false });
  assert.deepEqual((await act("financing.settings.save", { email: true, portal: false })).settings, { portal: false, documents: false, email: true });

  // As someone without the permission, through the functions every caller goes through.
  const { invokeAction } = await import("../platform/publication/actions.js"), { userPublicationContext } = await import("../platform/publication/context.js"), { backgroundAuthContext } = await import("../platform/auth.js"), { readPublishedData } = await import("../platform/publication/providers.js");
  const owner = await backgroundAuthContext(orgId, userId), as = (permissions: Record<string, boolean>) => userPublicationContext({ ...owner, permissions, role: "member", roles: [] } as never);
  const attempt = (permissions: Record<string, boolean>, action: string, input: unknown) => invokeAction(as(permissions), { action, target: organization } as never, input, { idempotencyKey: `no-${turn += 1}` }).then((result: any) => result.status ?? "done", (error: any) => error.code);
  assert.notEqual(await attempt({ view_financials: true, manage_project_billing: false }, "financing.record.close", { financing_id: loan!.id }), "done");
  assert.notEqual(await attempt({ manage_project_billing: true, manage_company_settings: false }, "financing.settings.save", { portal: true }), "done");
  assert.equal((await loans(orgId))[0]!.state, "funded");
  const denied = await readPublishedData(as({ view_financials: false }), { provider: "financing", export: "records", target: organization, args: {} } as never).catch(() => ({ status: "denied" }));
  assert.notEqual(denied.status, "ready");
});

test("the simulator plays the steps for the development tools audience only, and never on production data", async () => {
  const { client, orgId } = await financingOrg();
  await homeownerProject(client, orgId, "loan_sim");
  const play = (step: string, more = {}) => client.request("POST", "/v1/financing/simulate", { project_id: "loan_sim", offer_id: "lender_personal", step, ...more });
  const refused = (step: string) => client.refused("POST", "/v1/financing/simulate", { project_id: "loan_sim", offer_id: "lender_personal", step });
  assert.equal(await sessionClient().refused("POST", "/v1/financing/simulate", {}), "authentication_required");
  assert.equal(await refused("opened"), "dev_console_denied", "an ordinary company has no simulator");
  const { patchOrganization } = await import("../platform/storage.js"), { env } = await import("../src/config/env.js");
  await patchOrganization(orgId, { metadata: { sandbox_test_org: true, sandbox_instance_id: "sb_fin" } });
  const settings = env as unknown as Record<string, string>;
  settings.dataEnvironment = "production";
  try { assert.equal(await refused("opened"), "not_found"); } finally { settings.dataEnvironment = "development"; }
  assert.equal(await refused("funded"), "financing_not_opened");
  assert.deepEqual([(await play("opened")).changed, (await play("opened")).changed], [true, false]);
  assert.equal((await play("applied")).financing.state, "applied");
  assert.equal((await play("funded")).financing.funded_by, "lender");
  assert.equal((await play("reversed")).financing.state, "check");
  assert.equal((await told(orgId)).length, 2);
});

test("an offer switched off since is still followed", async () => {
  const { client, orgId } = await financingOrg();
  await homeownerProject(client, orgId, "loan_offer_off");
  const click = await chooseOffer(orgId, "loan_offer_off", "lender_heloc"), { saveLibraryEntry } = await import("../platform/capability-library.js");
  const heloc = { ...OFFER, order: 20, type: "home_equity_line", provider: "Home Lender", product: "Home equity line" };
  await saveLibraryEntry("financing_offer", "lender_heloc", { ...heloc, active: false }, TEST_LIBRARY_AUTHOR);
  await noticed({ action_id: "x1", ...FUNDED, subId1: click });
  assert.equal((await loans(orgId))[0]!.state, "funded");
  await saveLibraryEntry("financing_offer", "lender_heloc", heloc, TEST_LIBRARY_AUTHOR);
});

test("each step tells the company's open pages, so Financials shows it without a reload", async () => {
  const { client, orgId, userId } = await financingOrg();
  await homeownerProject(client, orgId, "loan_live");
  const { flushChangeEvents } = await import("../platform/storage.js"), { pollRealtimeEvents } = await import("../platform/realtime.js");
  const click = await chooseOffer(orgId, "loan_live");
  await flushChangeEvents();
  let from = (await pollRealtimeEvents(orgId, userId, 0)).next;
  for (const [action_id, status] of [["live1", "APPROVED"], ["live1", "REVERSED"]]) {
    await noticed({ action_id, ...FUNDED, status, subId1: click });
    await flushChangeEvents();
    const { events, next } = await pollRealtimeEvents(orgId, userId, from); from = next;
    assert.deepEqual(events.filter((event) => event.topic === "published.financials").map((event) => event.payload), [{ ids: ["loan_live"] }], status);
  }
});
