import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

// Requests to FirstMate from everywhere but its own form (docs/architecture/product-requests.md): an outside agent, a
// custom app and the assistant all send as the person, once, and the server says where each came from.
const root = await mkdtemp(path.join(os.tmpdir(), "request-callers-"));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite",
  PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PLATFORM_SESSION_SECRET: "isolated-request-callers-secret", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure.sqlite"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"), CRM_STORAGE_ROOT: path.join(root, "crm"),
  PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "", V1_LOG_LEVEL: "error"
});
const app = await (await import("../src/app.js")).buildApp();
await app.ready();
const storage = await import("../platform/storage.js");
const { env } = await import("../src/config/env.js");
const { saveCapabilityValues } = await import("../platform/capabilities.js");
const { backgroundAuthContext } = await import("../platform/auth.js");
const { actionExposure } = await import("../platform/publication/exposure.js");
const { describeAction } = await import("../platform/publication/actions.js");
const { productRequestStore } = await import("../product-requests/storage.js");
const { productRequestTools, REQUEST_WIDGET, saidToSend } = await import("../product-requests/assistant.js");
const { authorizeWidget, widgetSelection } = await import("../platform/widgets/catalog.js");
const { userPublicationContext } = await import("../platform/publication/context.js");
after(async () => {
  await app.close();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores();
  await rm(root, { recursive: true, force: true }).catch(() => {});
});

type Json = Record<string, any>;
async function person(orgId: string, name: string, permissions: Record<string, boolean> | "owner") {
  const email = `${name}-${randomUUID().slice(0, 8)}@example.test`, userId = `user_${name}_${randomUUID().slice(0, 6)}`;
  const identity = await storage.createIdentity({ email, name, memberships: [{ organization_id: orgId, user_id: userId }] });
  await storage.upsertDocument(orgId, "users", { id: userId, data: { identity_id: identity.id, email, name, status: "active",
    ...(permissions === "owner" ? { org_permissions: { level: "owner", items: {} } } : { access_role_ids: [], org_permissions: { level: "custom", items: permissions } }) } });
  const session = await storage.createAuthSession({ identity_id: identity.id, organization_id: orgId, user_id: userId, role: permissions === "owner" ? "owner" : "member" });
  const cookie = `fm_platform_session=${session.sessionId}.${createHmac("sha256", env.platformSessionSecret).update(session.sessionId).digest("base64url")}`;
  const call = async (method: string, url: string, payload?: unknown): Promise<{ statusCode: number; json: () => Json }> => app.inject({ method: method as "GET", url, ...(payload === undefined ? {} : { payload: payload as object }), headers: { cookie, "x-platform-csrf": String(session.session.csrf_token) } }) as never;
  return { userId, email, call };
}
const ORG = String((await storage.createOrganization({ name: "Caller Roofing" })).id), OTHER = String((await storage.createOrganization({ name: "Other Roofing" })).id);
for (const org of [ORG, OTHER]) await saveCapabilityValues(org, { "platform.expanded_access": true, "platform.api_access": true, "apps.studio": true, "apps.assistant": true, "assistant.actions": true });
const rows = async (userId: string) => await productRequestStore().prepare("SELECT r.*, t.title FROM product_requests r JOIN product_request_topics t ON t.id=r.topic_id WHERE r.user_id=? ORDER BY r.created_at, r.id").all(userId) as Json[];
const IDEA = { type: "idea", title: "QR code on invoices", text: "Print a QR code on invoices." };

test("an outside agent sends as the person whose key it is, once, and is told clearly why not", async () => {
  const CONNECT = { connect_api: true, connect_api_write: true, view_projects: true };
  const ann = await person(ORG, "ann", CONNECT), stranger = await person(OTHER, "stranger", CONNECT);
  const key = async (who: typeof ann, org: string, scope: string) => (await who.call("POST", `/v1/api/organizations/${org}/connections`, { name: "Claude", client_kind: "claude", scope })).json().key as string;
  const write = await key(ann, ORG, "read_write"), read = await key(ann, ORG, "read"), other = await key(stranger, OTHER, "read_write");
  const post = async (bearer: string, url: string, payload: unknown, idempotency = "") => {
    const response = await app.inject({ method: "POST", url: `/v1/api${url}`, payload: payload as object, headers: { authorization: `Bearer ${bearer}`, ...(idempotency ? { "idempotency-key": idempotency } : {}) } });
    return { status: response.statusCode, body: response.json() as Json };
  };
  const send = (bearer: string, input: unknown, idempotency: string, target?: unknown) => post(bearer, "/actions/invoke", { action: "product-requests.submit", input, ...(target ? { target } : {}) }, idempotency);

  assert.deepEqual(actionExposure("client", describeAction("product-requests.submit") as never), { level: "open" }, "telling FirstMate something is no message to a customer");
  const sent = await send(write, IDEA, "one");
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.result.value.source, "api");
  const repeated = await send(write, IDEA, "one");
  assert.deepEqual([repeated.body.result.value.id, repeated.body.result.receipt.replayed], [sent.body.result.value.id, true]);
  const claimed = await send(write, { ...IDEA, context: { place: "settings" } }, "claimed");
  assert.equal(claimed.body.result.value.source, "api", "a connection cannot pass for the form");

  const refused = await send(read, IDEA, "read-only");
  assert.deepEqual([refused.status, refused.body.error], [403, "api_scope_read_only"]);
  assert.equal((await send(write, IDEA, "elsewhere", { scope: "organization", organizationId: OTHER })).status, 403);

  const mcp = async (bearer: string, name: string, args: Json) => { const { result } = (await post(bearer, "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).body; return { isError: result.isError as boolean, value: JSON.parse(result.content[0].text) as Json }; };
  const viaMcp = await mcp(write, "firstmate_invoke", { action: "product-requests.submit", input: { type: "problem", text: "The calendar shows the wrong day." }, idempotency_key: "mcp" });
  assert.deepEqual([viaMcp.isError, viaMcp.value.value?.source], [false, "api"], JSON.stringify(viaMcp.value));
  assert.equal((await mcp(read, "firstmate_invoke", { action: "product-requests.submit", input: IDEA, idempotency_key: "mcp-read" })).value.error, "api_scope_read_only");
  assert.ok((await mcp(read, "firstmate_search", { query: "feature request" })).value.matches.some((entry: Json) => entry.id === "product-requests.submit"), "found by the words people use");

  // The three refusals read as sentences the agent can pass on.
  const unknown = await send(write, { type: "praise", text: "Nice" }, "type"), empty = await send(write, { type: "idea", text: "  " }, "empty");
  assert.deepEqual([unknown.status, unknown.body.error], [400, "request_type_unknown"]);
  assert.match(unknown.body.message, /idea, problem, question/);
  assert.deepEqual([empty.status, empty.body.message], [400, "Say what the request is."]);
  assert.deepEqual((await mcp(write, "firstmate_invoke", { action: "product-requests.submit", input: { type: "idea", text: " " }, idempotency_key: "mcp-empty" })).value, { error: "request_input_invalid", message: "Say what the request is." });
  const mine = await rows(ann.userId);
  assert.deepEqual(mine.map((row) => [row.organization_id, row.user_email, row.source]), Array(3).fill([ORG, ann.email, "api"]));
  const insert = (index: number) => productRequestStore().prepare("INSERT INTO product_requests (id, topic_id, created_at, organization_id, organization_name, user_id, user_name, user_email, type, body, source, context_json, attachments_json, email_state) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(`req_filler${index}`, String(mine[0]!.topic_id), new Date().toISOString(), ORG, "", ann.userId, "ann", ann.email, "idea", "x", "api", "{}", "[]", "");
  for (let index = 0; index < 27; index++) await insert(index);
  const many = await send(write, IDEA, "many");
  assert.deepEqual([many.status, many.body.error], [429, "too_many_requests"]);
  assert.match(many.body.message, /Try again in an hour/);
  assert.equal((await send(other, IDEA, "one")).status, 200, "one person's limit is theirs alone");

  const listed = (await post(other, "/data/read", { id: "product-requests.sent" })).body.result;
  assert.deepEqual([listed.status, listed.value.length], ["ready", 1], "only its own company's");
});

test("a custom app that declares it sends as the person using it; one that does not is refused", async () => {
  const owner = await person(ORG, "studio", "owner"), user = await person(ORG, "crew", {});
  const base = `/v1/app-studio/organizations/${ORG}`, MAIN = `import { fm } from "firstmate";\nexport default function start({ root }) { root.textContent = "hi"; }\n`;
  await owner.call("POST", `${base}/studio/disclosure`, { name: "Olive Owner" });
  const publish = async (actions: string[]) => {
    const created = (await owner.call("POST", `${base}/apps`, { details: { title: "Ideas", description: "Ideas", icon: "fa-lightbulb", color: "#0f766e" }, surfaces: ["portal_tab"] })).json();
    const id = created.app.id as string, opened = (await owner.call("GET", `${base}/apps/${id}`)).json();
    const saved = (await owner.call("POST", `${base}/apps/${id}/commits`, { expected_head: opened.app.head_commit_id, message: "Edit", changes: [
      { path: "app.json", content: JSON.stringify({ manifest: 1, kit: "1", surfaces: { portal_tab: { entry: "src/main.js" } }, data: ["company-profile.profile"], actions, permissions: [] }) }, { path: "src/main.js", content: MAIN }] })).json();
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const published = (await owner.call("POST", `${base}/apps/${id}/publish`, { notes: "First" })).json();
    assert.equal(published.version, 1, JSON.stringify(published));
    return id;
  };
  const request = { op: "actions.invoke", action: "product-requests.submit", input: IDEA, idempotencyKey: "app-one" };
  const declared = await publish(["product-requests.submit"]), silent = await publish([]);
  const run = async (id: string) => (await user.call("POST", `${base}/runtime/${id}/write`, { channel: "published", request })).json();
  const sent = await run(declared);
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.deepEqual((await rows(user.userId)).map((row) => [row.source, row.user_email]), [["app", user.email]]);
  assert.equal((await run(silent)).error, "app_operation_undeclared");
  assert.equal((await rows(owner.userId)).length, 0, "never as whoever wrote the app");
});

test("the assistant shows a draft; however it is sent it is one request, and its form knows", async () => {
  const pat = await person(ORG, "pat", "owner"), ctx = await backgroundAuthContext(ORG, pat.userId);
  const tool = productRequestTools[0]!;
  const turn = async (args: Json, ui: Json = {}, settings: Json = {}, message = "ok send it", ...more: Json[]) => {
    const run = { ctx, orgId: ORG, userId: pat.userId, agentId: "assistant", settings: { allow_actions: true, ...settings }, scratch: { actionsAllowed: true, userMessage: message }, input: { ui_context: ui }, renders: [] as Json[], changeLog: [], actions: [], trace: [] };
    let answer = await tool.execute(run as never, args) as Json;
    for (const next of more) answer = await tool.execute(run as never, next) as Json;
    return { answer, renders: run.renders };
  };
  assert.match(String((await turn({ ...IDEA, type: "praise" })).answer.errors), /idea .*problem .*question/s);
  assert.ok((await turn({ ...IDEA, media_ids: ["media_of_someone_else"] })).answer.errors, "only files the person attached");
  for (const text of ["I want to send FirstMate an idea or report a problem.", "How do I contact support?"]) assert.match(String((await turn({ ...IDEA, text })).answer.errors), /Ask them what it is/, text);
  const shown = await turn(IDEA, { app: "portal.financials", app_label: "Financials" });
  assert.equal(shown.answer.status, "not_sent", JSON.stringify(shown.answer));
  assert.equal((await rows(pat.userId)).length, 0, "showing sends nothing");
  // Only the person's own words send something, and what they have not seen only when they say they need not see it.
  assert.equal((await turn({ ...IDEA, approval: "send this" }, {}, {}, "send this screenshot to firstmate")).answer.status, "not_sent");
  assert.equal((await turn({ ...IDEA, approval: "just send it" }, {}, {}, "Tell FirstMate about QR codes")).answer.status, "not_sent", "words they never said");
  assert.equal((await rows(pat.userId)).length, 0);
  for (const [message, quote, seen, sends] of [["Tell FirstMate it is slow, just send it, I don't need to look", "just send it", false, true], ["Mándalo tal cual", "tal cual", false, true], ["send it as is", "send it as is", false, true],
    ["ok send it", "send it", true, true], ["ok", "ok", false, false], ["don't send it yet", "send it", true, false], ["yes", "send it", true, false], ["yes", "", true, false]] as [string, string, boolean, boolean][])
    assert.equal(saidToSend(message, quote, seen), sends, `${message} / ${quote}`);
  const widget = shown.renders[0]!.widgets[0].widget as Json, draft = widget.config.draft_id as string;
  assert.deepEqual([widget.id, widget.config.type, widget.config.text, widget.config.screen], [REQUEST_WIDGET, "idea", IDEA.text, "Financials"]);
  await authorizeWidget(userPublicationContext(ctx), widget.id, "1", widget.target, widget.config);
  await assert.rejects(authorizeWidget(userPublicationContext(ctx), widget.id, "1", widget.target, { type: "idea", text: "x" }), "a form without a draft could be sent twice");
  assert.deepEqual(widgetSelection(widget.id, "1", { sent: true, edited: false }), { sent: true, edited: false });

  const again = await turn({ ...IDEA, text: "Print a QR code on invoices and receipts.", draft_id: draft });
  assert.equal(again.renders[0]!.widgets[0].widget.config.draft_id, draft, "new words for the same draft");
  const sentState = async () => (await pat.call("POST", `/v1/publication/organizations/${ORG}/data/read`, { provider: "product-requests", export: "sent", target: { scope: "organization", organizationId: ORG }, args: { draft_id: draft } })).json();
  assert.deepEqual((await sentState()).value, []);
  const onScreen = (selection: Json) => ({ displayed_widgets: [{ instance_id: "w0", widget, selection: { sent: false, edited: false } }, { instance_id: "w1", widget, selection }] });
  assert.match(String((await turn({ ...IDEA, draft_id: draft, approval: "send it" }, onScreen({ sent: false, edited: true }))).answer.errors), /press Send/, "words it cannot see are the person's to send");
  assert.ok((await turn({ ...IDEA, draft_id: draft, approval: "send it" }, onScreen({ sent: false, edited: false }), { allow_actions: false })).answer.errors, "a company that turned the assistant's actions off");
  assert.equal((await rows(pat.userId)).length, 0);

  assert.equal((await turn({ ...IDEA, text: "Something else", draft_id: draft, approval: "send it" }, onScreen({ sent: false, edited: false }))).answer.status, "not_sent", "words they did not see are shown first");
  const changed = await turn({ text: "Something else", draft_id: draft }, onScreen({ sent: false, edited: false }));
  assert.deepEqual([changed.answer.status, changed.renders[0]?.widgets[0].widget.config.type, changed.renders[0]?.widgets[0].widget.config.title], ["not_sent", "idea", "QR code on invoices"], "what is not given stays as shown");
  const both = await turn({ text: "Something else", draft_id: draft }, onScreen({ sent: false, edited: false }), {}, "make it something else, then send it", { draft_id: draft, approval: "then send it" });
  assert.deepEqual([both.answer.status, both.renders.length, (await rows(pat.userId)).length], ["not_sent", 1, 0], "changed and sent in one reply never sends the older words");
  assert.equal((await turn({ type: "problem", draft_id: draft, approval: "send it" }, onScreen({ sent: false, edited: false }))).answer.status, "not_sent", "a kind they did not see is shown first");
  const sent = await turn({ draft_id: draft, approval: "send it" }, onScreen({ sent: false, edited: false }));
  assert.equal(sent.answer.status, "sent", JSON.stringify(sent.answer));
  assert.deepEqual(sent.renders.map((render) => [render.type, render.instance_id]), [["widget_refresh", "w0"], ["widget_refresh", "w1"]], "every form of it on the screen turns to sent");
  const form = await pat.call("POST", `/v1/product-requests/organizations/${ORG}/requests`, { input: { type: "idea", text: "Other words", context: { place: "assistant", draft_id: draft } }, idempotencyKey: "the-form" });
  assert.deepEqual([form.statusCode, form.json().value.text], [200, IDEA.text], "the form answers with what was sent");
  assert.equal((await turn({ ...IDEA, draft_id: draft }, onScreen({ sent: true, edited: false }))).answer.status, "already_sent");
  const mine = await rows(pat.userId);
  assert.deepEqual(mine.map((row) => [row.source, row.title, JSON.parse(row.context_json).draft_id]), [["assistant", "QR code on invoices", undefined]]);
  assert.equal((await sentState()).value[0].id, mine[0]!.id);

  const fresh = await turn(IDEA), other = fresh.renders[0]!.widgets[0].widget.config.draft_id;
  const byForm = await pat.call("POST", `/v1/product-requests/organizations/${ORG}/requests`, { input: { ...IDEA, context: { place: "assistant", draft_id: other } }, idempotencyKey: "the-form-2" });
  assert.equal(byForm.json().value.source, "assistant", "sent from the form in the conversation");
});
