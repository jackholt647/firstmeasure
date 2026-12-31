import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import type { PlatformAuthContext } from "../platform/auth.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import { closePlatformFixtureStores, operatorFixtureClient } from "./helpers/platform-fixture.js";
import { upsertProjectWithContacts } from "./helpers/project-contacts.js";

// Presenting (GP-808): slides kept back, sent at a slide, a showroom screen, one presentation played from another, a drawing kept.
let root = "", app: any = null;
let auth: PlatformAuthContext, ctx: PublicationContext, orgId = "", moduleId = "";
let presentations: typeof import("../documents/modules/presentation-service.js");
let modules: typeof import("../documents/modules/service.js");
let documents: typeof import("../documents/service.js");
let documentStore: typeof import("../documents/storage.js");
let storage: typeof import("../platform/storage.js");
let signup: typeof import("../signup-sandbox/service.js");
let visibility: typeof import("../documents/modules/presentation-visibility.js");
let presenting: typeof import("../documents/modules/presentation-presenting.js");
let model: any, generated: any;
const projectId = "project_presentation";
const any = (value: unknown) => value as any;
const code = (expected: string) => (error: any) => { assert.equal(error?.code, expected, `expected ${expected}, got ${error?.code}: ${error?.message}`); return true; };

/** Six slides: a welcome, the choice, gutters (only when the estimate has them), an unfinished one, a locked one and the review. */
function slides(computed: Record<string, string> = {}) {
  const doc = model.createDocument({ kind: "document", paper: { w_pt: 960, h_pt: 540 } });
  const widget = (id: string, name: string, config: object) => model.createNode("widget", { id, frame: { x: 40, y: 40, w: 400, h: 200 }, props: { widget: `${name}@1`, config } });
  const text = (id: string, value: string, props: object = {}) => model.createNode("text", { id, frame: { x: 40, y: 300, w: 500, h: 40 }, props: { blocks: [{ type: "paragraph", runs: [{ text: value }] }], ...props } });
  doc.pages = [
    model.createPage("body", { id: "welcome", name: "Welcome", section: "Us", notes: "Ask about the leak.", children: [text("hello", "Your new roof"), text("for", "Made for {{customer.name}}"), text("tap", "Our gutters", { action: { type: "goto", page: "gutters" } }), text("more", "The showroom deck", { action: { type: "presentation", module: "OTHER" } })] }),
    model.createPage("body", { id: "choose", name: "Shingles", children: [widget("w_shingle", "doc.choice_selection", { kind: "group", group_id: "shingle_profile" })] }),
    model.createPage("body", { id: "gutters", name: "Gutters", section: "Extras", when: { match: "all", rules: [{ field: "estimate.text", operator: "contains", value: "seamless gutters" }] }, children: [text("g1", "Seamless gutters", { action: { type: "open", page: "pop" } })] }),
    model.createPage("body", { id: "pop", popup: { style: "window" }, children: [text("p1", "How gutters are hung")] }),
    model.createPage("body", { id: "unfinished", name: "Financing", hidden: true, children: [text("u1", "Not ready")] }),
    model.createPage("body", { id: "warranty", name: "Warranty", locked: true, children: [text("wa", "What we stand behind")] }),
    model.createPage("body", { id: "review", name: "Review", children: [widget("w_review", "doc.selection_review", {}), widget("w_total", "doc.price_display", { of: "total" })] })
  ];
  doc.computed = computed;
  return doc;
}
async function draft() {
  return any(await documents.createDocumentInstance(orgId, projectId, { document_type: "proposal", template_id: "tpl_instant_roofing_detailed", params: { scope_items: [generated] } }, auth)).document;
}

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "presentation-modules-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: root, PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "sandbox"),
    FIRSTMEASURE_DATA_ENVIRONMENT: "development", EMAIL_OUTBOUND_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", CRM_STORAGE_ROOT: path.join(root, "crm"), FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure", "projects_index.sqlite"), V1_LOG_LEVEL: "error" });
  storage = await import("../platform/storage.js");
  signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const instance = await signup.createTestInstance("swf_instant_full_org");
  auth = instance.authContext as PlatformAuthContext; orgId = auth.orgId;
  await (await import("../platform/app-experience/activation.js")).startOfferedApp(auth, "project.docs");
  auth = await (await import("../platform/auth.js")).buildAuthContext(auth.sessionId, auth.session);
  await (await import("../documents/library-copies.js")).ensureDefaultDocumentAssets(orgId, auth, { refresh: true });
  documents = await import("../documents/service.js");
  documentStore = await import("../documents/storage.js");
  // The seeded proposal names the roofing presentation; these tests start from a workflow that names none.
  {
    const seeded = await documentStore.readDocumentWorkflow(orgId, "wfl_instant_roofing_detailed");
    const { completion: _seededCompletion, ...definition } = any(await documentStore.readDocumentWorkflowVersion(orgId, "wfl_instant_roofing_detailed", Number(seeded.current_version))).definition;
    await documentStore.publishDocumentWorkflow(orgId, "wfl_instant_roofing_detailed", { definition, expected_version: Number(seeded.current_version) }, auth);
  }
  modules = await import("../documents/modules/service.js");
  presentations = await import("../documents/modules/presentation-service.js");
  visibility = await import("../documents/modules/presentation-visibility.js");
  presenting = await import("../documents/modules/presentation-presenting.js");
  model = (await import("../documents/schemas.js")).FMDocModel;
  const publication = await import("../platform/publication/context.js");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  (await import("../documents/modules/provider.js")).registerModuleDataProvider();
  ctx = publication.userPublicationContext(auth, { executionKind: "module" });
  await upsertProjectWithContacts(orgId, { id: projectId, data: { title: "Presentation test", branch_id: "default", address: "1 Ridge Road", contacts: [{ name: "Pat Homeowner", email: "pat@example.test", primary: true }] } });
  generated = (await (await import("../platform/publication/actions.js")).invokeAction(publication.userPublicationContext(auth, { executionKind: "api" }),
    { action: "pricebook.scope.generate", target: { scope: "organization", organizationId: orgId } }, { templateId: "roof_replacement", measurements: { roofSquares: 25.5, wastePercent: 10, eavesLf: 120.4, rakesLf: 80 } })).value;
  moduleId = String((await presentations.publishPresentation(ctx, presentations.scopePresentationDefinition({ name: "Roof presentation", customerContract: "review", layout: slides({ total: "outputs.pricing.totals.total_cents", raw_lines: "params.scope_items", prepared_for: "params.customer.name" }), contract: { params: { customer_choice_count: 0 } } }))).id);
});
after(async () => {
  if (app) await app.close();
  await (await import("../platform/publication/bindings.js")).closeBindingStoreForTests();
  await (await import("../platform/publication/actions.js")).closeActionDatabase();
  await (await import("../documents/signing/store.js")).closeSigningStore();
  await closePlatformFixtureStores();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

const ids = (layout: any) => layout.pages.map((page: any) => page.id);
const kept = (state: any) => state.kept_back.map((entry: any) => `${entry.id}:${entry.why}`);

test("a slide is hidden, hidden for one customer, or shown by its rule; the customer never hears of it", async () => {
  const document = await draft();
  let state = any(await presentations.createPresentation(ctx, { documentId: document.id, moduleId }));
  assert.equal(ids(state.layout).length, 7, "we get every slide");
  assert.deepEqual(kept(state).sort(), ["gutters:rule", "unfinished:hidden"]);
  const share = any(await presentations.sharePresentation(ctx, state.id, { expectedRevision: state.revision, access: "choose" }));
  let customer = any(await presentations.publicPresentation(share.token));
  assert.deepEqual(ids(customer.layout), ["welcome", "choose", "warranty", "review"]);
  assert.equal(customer.layout.metadata.slides_instead.gutters, "warranty", "a button that led there goes on to the next");
  for (const inside of ["Ask about the leak", "Not ready", "estimate.text", "kept_back", "hidden_slides", "How gutters are hung"]) assert.equal(JSON.stringify(customer).includes(inside), false, `the customer is not sent: ${inside}`);
  state = any(await presentations.readPresentation(ctx, state.id));
  state = any(await presentations.hidePresentationSlides(ctx, state.id, { expectedRevision: state.revision, hidden: ["choose", "nowhere"] }));
  assert.deepEqual([state.hidden_slides, kept(state).includes("choose:customer")], [["choose"], true]);
  customer = any(await presentations.publicPresentation(share.token));
  assert.deepEqual(ids(customer.layout), ["welcome", "warranty", "review"]);
  await assert.rejects(presentations.hidePresentationSlides(ctx, state.id, { expectedRevision: 1, hidden: [] }), code("module_revision"));
  const back = any(await presentations.hidePresentationSlides(ctx, state.id, { expectedRevision: state.revision, hidden: [] }));
  assert.equal(kept(back).includes("choose:customer"), false);
  // Another customer's presentation of the same deck is as it was.
  const second = any(await presentations.createPresentation(ctx, { documentId: (await draft()).id, moduleId }));
  assert.deepEqual(second.hidden_slides, []);
});

test("a locked slide stays, unless whoever asks may change presentations", async () => {
  const state = any(await presentations.createPresentation(ctx, { documentId: (await draft()).id, moduleId }));
  const rep = { ...ctx, auth: { ...auth, userId: "rep", role: "member", permissions: { view_projects: true, manage_projects: true, edit_projects: true, create_projects: true } } as any };
  await assert.rejects(presentations.hidePresentationSlides(rep, state.id, { expectedRevision: state.revision, hidden: ["warranty"] }), code("presentation_slide_locked"));
  const viewer = { ...ctx, auth: { ...auth, userId: "viewer", role: "member", permissions: { view_projects: true } } as any };
  await assert.rejects(presentations.hidePresentationSlides(viewer, state.id, { expectedRevision: state.revision, hidden: ["choose"] }), code("publication_permission_denied"));
  assert.deepEqual(any(await presentations.hidePresentationSlides(ctx, state.id, { expectedRevision: state.revision, hidden: ["warranty"] })).hidden_slides, ["warranty"]);
});

test("the rules themselves: what is asked, what is left when nothing is, what may be saved", () => {
  const { keptBackSlides, layoutWithoutSlides, slideConditionContext, slideFieldProblems, lockedSlidesChanged } = visibility;
  const layout = slides(), about = (name: string, more: object = {}) => slideConditionContext({ inputs: {}, outputs: { pricing: { rows: [{ name, selected: true, ...more }], totals: { total_cents: 100 } } } });
  assert.deepEqual(keptBackSlides(layout, [], about("Seamless Gutters, 5 in")).map((slide) => slide.id), ["unfinished"], "the estimate has gutters");
  assert.deepEqual(keptBackSlides(layout, [], about("Seamless Gutters, 5 in", { selected: false })).map((slide) => slide.id), ["gutters", "unfinished"], "a line nobody picked is not in it");
  const withGutters = layoutWithoutSlides(layout, keptBackSlides(layout, [], about("Seamless gutters")))!;
  assert.deepEqual(ids(withGutters), ["welcome", "choose", "gutters", "pop", "warranty", "review"], "a pop-up comes with the slide that opens it");
  assert.equal((layoutWithoutSlides(layout, keptBackSlides(layout, [], about("Shingles")))!.pages as any[]).find((page) => page.id === "warranty").section, "Extras", "a section starts on the next slide there is");
  const only = { ...layout, pages: [layout.pages[2], layout.pages[4]] };
  assert.deepEqual(keptBackSlides(only, [], about("Shingles")).map((slide) => slide.id), ["unfinished"], "with nothing left to show, only what was hidden on purpose stays away");
  assert.deepEqual(slideFieldProblems(layout), []);
  assert.equal(slideFieldProblems({ pages: [{ id: "a", name: "A", when: { field: "x", operator: "sounds_like", value: "y" }, hidden: "yes", section: 4 }] }).length, 3);
  const changed = structuredClone(layout); changed.pages[5].children = [];
  assert.deepEqual(lockedSlidesChanged(layout, changed), ["Warranty"]);
  const moved = structuredClone(layout); moved.pages.reverse();
  assert.deepEqual(lockedSlidesChanged(layout, moved), [], "moving one is not changing it");
});

test("sent to open at a slide, with an end that is still to come, and by text only with the company's words", async () => {
  const state = any(await presentations.createPresentation(ctx, { documentId: (await draft()).id, moduleId }));
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
  await assert.rejects(presentations.sharePresentation(ctx, state.id, { expectedRevision: state.revision, expiresAt: day(-1) }), code("presentation_share_expiry"));
  await assert.rejects(presentations.sharePresentation(ctx, state.id, { expectedRevision: state.revision, deliver: true, recipients: [{ phone: "+15555550123" }] }), code("presentation_share_message"));
  const links = async () => (await storage.listDocuments(orgId, "public_links")).map((entry: any) => entry.data).filter((data: any) => data.resource_id === state.id);
  const first = any(await presentations.sharePresentation(ctx, state.id, { expectedRevision: state.revision, slide: "warranty", expiresAt: day(7) }));
  assert.ok((await links()).some((link: any) => link.destination_path.endsWith("#{token}?slide=warranty")));
  const second = any(await presentations.sharePresentation(ctx, state.id, { expectedRevision: first.presentation.revision, slide: "gutters" }));
  assert.equal((await links()).filter((link: any) => /slide=gutters/.test(link.destination_path)).length, 0, "a slide this customer is not shown is not where it opens");
  const texted = any(await presentations.sharePresentation(ctx, state.id, { expectedRevision: second.presentation.revision, deliver: true, message: "Here it is again", recipients: [{ name: "Pat", phone: "+15555550123" }] }));
  assert.equal(texted.texted.length, 1); assert.equal(texted.texted[0].phone, "+15555550123");
  assert.equal(JSON.stringify(texted.texted).includes(texted.token), false, "how it went, not the message with the link in it");
});

test("a showroom screen shows what is published, with nobody's estimate in it, until it is turned off", async () => {
  const made = any(await presenting.createShowroomLink(auth, moduleId, { idle_s: 30 }));
  const token = made.url.split("/l/")[1];
  const screen = any(await presentations.publicPresentation(decodeURIComponent(token)));
  assert.deepEqual([screen.kiosk.idle_s, screen.access, screen.customer, screen.project, screen.pricing], [30, "view", null, null, null]);
  assert.deepEqual(ids(screen.layout), ["welcome", "warranty"], "slides about an estimate stay out");
  assert.equal(JSON.stringify(screen.layout).includes("Made for"), false, "so does a line that names a customer");
  assert.equal(JSON.stringify(screen).includes("Ask about the leak"), false);
  await assert.rejects(presentations.publicPresentationChange(decodeURIComponent(token), { expectedRevision: 1, changes: [] }), (error: any) => /^public_link_|presentation/.test(error.code));
  assert.equal((await presenting.listShowroomLinks(auth, moduleId)).length, 1);
  assert.deepEqual(await presenting.revokeShowroomLinks(auth, moduleId), { revoked: 1 });
  await assert.rejects(presentations.publicPresentation(decodeURIComponent(token)), code("public_link_revoked"));
  const rep = { ...auth, userId: "rep", role: "member", permissions: { view_projects: true } } as any;
  await assert.rejects(presenting.createShowroomLink(rep, moduleId), (error: any) => error.statusCode === 403);
});

test("one presentation plays another it names, and no other", async () => {
  const other = String((await presentations.publishPresentation(ctx, presentations.scopePresentationDefinition({ name: "Showroom deck", layout: { ...slides(), pages: [slides().pages[0]] } }))).id);
  const third = String((await presentations.publishPresentation(ctx, presentations.scopePresentationDefinition({ name: "Not linked", layout: slides() }))).id);
  const layout = slides(); layout.pages[0].children[3].props.action.module = other;
  const linked = String((await presentations.publishPresentation(ctx, presentations.scopePresentationDefinition({ name: "Linked", layout }))).id);
  const state = any(await presentations.createPresentation(ctx, { documentId: (await draft()).id, moduleId: linked }));
  assert.equal(any(await presentations.presentationPlayedFrom(ctx, state.id, other)).name, "Showroom deck");
  await assert.rejects(presentations.presentationPlayedFrom(ctx, state.id, third), code("presentation_not_found"));
  const share = any(await presentations.sharePresentation(ctx, state.id, { expectedRevision: state.revision }));
  assert.equal(any(await presentations.publicPresentationPlayed(share.token, other)).name, "Showroom deck");
  await assert.rejects(presentations.publicPresentationPlayed(share.token, third), code("presentation_not_found"));
});

test("a locked slide is not changed in a draft by somebody who may not, and the routes answer the same", async () => {
  const { buildApp } = await import("../src/app.js");
  app = await buildApp(); await app.ready();
  const client = await operatorFixtureClient(app, orgId), base = `/v1/document-modules/organizations/${orgId}`;
  const state = any(await presentations.createPresentation(ctx, { documentId: (await draft()).id, moduleId }));
  const hidden = (await client.request("PATCH", `${base}/presentations/${state.id}/slides`, { expectedRevision: state.revision, hidden: ["choose"] })).presentation;
  assert.deepEqual(hidden.hidden_slides, ["choose"]);
  const bad = await client.raw("POST", `${base}/presentations/${state.id}/drawings`, { page_id: "welcome", layout: "slide", width: 960, height: 540, strokes: [{ tool: "pen", color: "red;}</svg><script>", width: 4, points: [[1, 1], [2, 2]] }] });
  assert.equal(bad.statusCode, 400, "a color is a color");
  const link = await client.raw("POST", `${base}/presentation-modules/${moduleId}/showroom`, {});
  assert.equal(link.statusCode, 201); assert.equal(link.headers["cache-control"], "no-store");
  assert.equal((await client.request("GET", `${base}/presentation-modules/${moduleId}/showroom`)).links.length, 1);
  assert.equal((await client.request("GET", `${base}/presentation-modules/${moduleId}/play`)).presentation.kind, "presentation");
  assert.equal((await client.request("DELETE", `${base}/presentation-modules/${moduleId}/showroom`)).revoked, 1);
  assert.equal((await app.inject({ method: "GET", url: `${base}/presentation-modules/${moduleId}/showroom` })).statusCode, 401);
  assert.equal((await app.inject({ method: "PATCH", url: `${base}/presentations/${state.id}/slides`, payload: { hidden: [] } })).statusCode, 401);
});

test("what was drawn on a slide becomes a photo of the project", { skip: !process.env.CHROME_PATH }, async () => {
  const state = any(await presentations.createPresentation(ctx, { documentId: (await draft()).id, moduleId }));
  const saved = any(await presentations.savePresentationDrawing(ctx, state.id, { page_id: "welcome", layout: "slide", width: 960, height: 540, strokes: [{ tool: "pen", color: "#e5484d", width: 5, points: [[100, 100], [300, 220], [500, 120]] }, { tool: "marker", color: "#ffb224", width: 24, points: [[60, 320], [520, 320]] }] }));
  assert.ok(saved.media_id);
  const project = any((await storage.readDocument(orgId, "projects", projectId)).data);
  const photo = project.photos.find((entry: any) => entry.media_id === saved.media_id);
  assert.equal(photo.source, "presentation_drawing"); assert.match(photo.title, /Welcome/);
  const again = any(await presentations.readPresentation(ctx, state.id));
  assert.equal(again.revision, state.revision, "the presentation did not change");
});

const ORIGIN = "https://app.example.test", LIBRARY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../libraries/platform-offline");
/** The offline engine with this presentation contract, over the real app, and a switch that drops every request. */
async function device() {
  const context: any = vm.createContext({ URL, URLSearchParams, Request, Response, Headers, Blob, File, FormData, AbortController, TextEncoder, TextDecoder, crypto: webcrypto, console, setTimeout, clearTimeout, navigator: { onLine: true }, location: { origin: ORIGIN } });
  context.self = context;
  const run = (file: string) => vm.runInContext(readFileSync(path.join(LIBRARY, file), "utf8"), context, { filename: file });
  run("offline-core.js"); run("contracts/core.js"); run("contracts/presentations.js");
  const FM = context.FMOffline, client = await operatorFixtureClient(app, orgId), identity = { user: "fixture_operator", org: orgId }, net = { down: false, sent: [] as string[] };
  FM.configure({ identity: async () => identity, csrf: async () => "", limits: { readTimeoutMs: 20000, readTimeoutAfterFailureMs: 20000 }, fetch: async (input: any, init?: any) => {
    const request: Request = input instanceof Request ? input : new Request(input, init);
    if (net.down) throw new TypeError("Failed to fetch");
    const url = new URL(request.url), body = ["GET", "HEAD"].includes(request.method) ? undefined : JSON.parse(await request.text());
    net.sent.push(`${request.method} ${url.pathname}`);
    const answer = await client.raw(request.method, url.pathname + url.search, body);
    return new Response(answer.body, { status: answer.statusCode, headers: { "content-type": String(answer.headers["content-type"] || "application/json") } });
  } });
  const waits: Promise<unknown>[] = [];
  const ask = async (method: string, target: string, json?: unknown) => {
    const plan = FM.api.plan(new Request(ORIGIN + target, { method, headers: json === undefined ? {} : { "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json) }), identity, { waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    const response: Response = await plan(), data = any(await response.json().catch(() => null));
    while (waits.length) await waits.shift();
    return { status: response.status, queued: response.headers.get("x-fm-offline-queued"), data };
  };
  return { FM, identity, net, ask };
}

test("with no signal a prepared presentation opens, takes choices at the last prices, and is right again afterwards", async () => {
  const document = await draft(), started = any(await presentations.createPresentation(ctx, { documentId: document.id, moduleId })), d = await device();
  const base = `/v1/document-modules/organizations/${orgId}`, one = `${base}/presentations/${started.id}`;
  await d.FM.pins.pin(d.identity, projectId);
  assert.ok(d.net.sent.includes(`GET ${one}`), "keeping the project downloads its presentation");
  d.net.down = true;
  assert.equal((await d.ask("GET", `${base}/documents/${document.id}/presentation`)).data.presentations[0].id, started.id);
  const here = (await d.ask("GET", one)).data.presentation, group = here.offered.groups.find((entry: any) => entry.id === "shingle_profile");
  assert.equal(here.layout.pages.length, 7);
  const other = group.options.find((entry: any) => !entry.selected && entry.offered !== false && entry.delta_cents !== 0);
  const chosen = await d.ask("PATCH", `${one}/inputs`, { expectedRevision: here.revision, input: "selections", value: { group_id: group.id, item_id: other.id } });
  assert.ok(chosen.queued); assert.equal(chosen.data.presentation.prices_waiting, true);
  assert.equal(chosen.data.presentation.pricing.totals.total_cents, here.pricing.totals.total_cents, "the device works no price out");
  const left = await d.ask("PATCH", `${one}/slides`, { expectedRevision: here.revision, hidden: ["choose"] });
  assert.ok(left.queued); assert.ok(kept(left.data.presentation).includes("choose:customer"));
  const seen = (await d.ask("GET", one)).data.presentation;
  assert.deepEqual([seen.offered.groups.find((entry: any) => entry.id === group.id).options.filter((entry: any) => entry.selected).map((entry: any) => entry.id), seen.hidden_slides, seen.prices_waiting], [[other.id], ["choose"], true], "opened again, it is as they left it");
  assert.equal((await d.ask("POST", `${one}/evaluate`, { expectedRevision: here.revision, refresh: true })).data.error, "offline_unavailable");
  assert.equal((await d.ask("POST", `${one}/shares`, { expectedRevision: here.revision })).data.error, "offline_unavailable", "nothing is sent later behind their back");
  // Somebody in the office changed something else meanwhile: both stay.
  await presentations.hidePresentationSlides(ctx, started.id, { hidden: ["review"] });
  d.net.down = false;
  await d.FM.replay.run({ force: true });
  assert.deepEqual([...any(await d.FM.queue.list(d.identity))].map((entry: any) => `${entry.state} ${entry.write} ${JSON.stringify(entry.error || {})}`), []);
  const now = any(await presentations.readPresentation(ctx, started.id));
  assert.equal(now.offered.groups.find((entry: any) => entry.id === group.id).options.find((entry: any) => entry.selected).id, other.id);
  assert.equal(now.pricing.totals.total_cents - here.pricing.totals.total_cents, other.delta_cents, "the server's own price");
  assert.deepEqual([...now.hidden_slides].sort(), ["choose", "review"]);
  assert.equal((await d.ask("GET", one)).data.presentation.prices_waiting, undefined);
});

test("a link to hand over needs no email: the draft's customer signs, and with none on file we look first", async () => {
  // The same deck as a workflow that sends the contract straight away.
  const direct = String((await presentations.publishPresentation(ctx, presentations.scopePresentationDefinition({ name: "Straight to the contract", customerContract: "direct", layout: slides() }))).id);
  const contractOf = async (document: any) => {
    const state = any(await presentations.createPresentation(ctx, { documentId: document.id, moduleId: direct }));
    await assert.rejects(presentations.sharePresentation(ctx, state.id, { expectedRevision: state.revision, access: "choose" }), code("signature_recipient_required"));
    const share = any(await presentations.sharePresentation(ctx, state.id, { expectedRevision: state.revision, access: "choose", contract: { signer: "customer" } }));
    const { getRecord, INSTANCES } = await import("../documents/modules/storage.js");
    return { share, contract: any(await getRecord(orgId, INSTANCES, state.id)).presentation.shares[0].contract };
  };
  const known = await contractOf(await draft());
  assert.deepEqual([known.contract.mode, known.contract.signers[0].email], ["direct", "pat@example.test"]);
  assert.equal(JSON.stringify(await presentations.publicPresentation(known.share.token)).includes("signers"), false, "the link does not say who signs");
  await upsertProjectWithContacts(orgId, { id: "project_no_email", data: { title: "No email", branch_id: "default", contacts: [{ name: "Sam Quiet", phone: "+15555550144", primary: true }] } });
  const quiet = any(await documents.createDocumentInstance(orgId, "project_no_email", { document_type: "proposal", template_id: "tpl_instant_roofing_detailed", params: { scope_items: [generated] } }, auth)).document;
  assert.equal((await contractOf(quiet)).contract.mode, "review");
});
