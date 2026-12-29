import assert from "node:assert/strict";
import test, { before } from "node:test";
import { organization } from "./helpers/document-editor-page.js";

// Templates' Presentations tab (documents/modules/presentation-library.ts), over its routes as the browser uses them:
// the cards, what New starts from, and copy, rename and archive.

type Json = Record<string, any>;
let ctx: Json, org: Json, cookie: Json;
before(async () => {
  org = await organization();
  ctx = await (await import("../platform/auth.js")).buildAuthContext(org.ctx.sessionId, org.ctx.session) as Json;
  cookie = org.headers;
});

const call = async (method: string, rest: string, payload?: Json, headers: Json = cookie) => {
  const response = await org.app.inject({ method, url: `/v1/document-modules/organizations/${org.ctx.orgId}/${rest}`, headers, ...(payload === undefined ? {} : { payload }) });
  return { status: response.statusCode as number, body: response.json() as Json };
};
const ok = async (method: string, rest: string, payload?: Json) => { const { status, body } = await call(method, rest, payload); assert.ok(status < 300, `${method} ${rest}: ${JSON.stringify(body).slice(0, 300)}`); return body; };
const cards = async (more = "") => (await ok("GET", `presentation-modules${more}`)).modules as Json[];
const card = async (id: string, more = "") => (await cards(more)).find((row) => row.id === id);
const make = async (body: Json) => (await ok("POST", "presentation-modules", body)).module as Json;
const editing = async (id: string) => (await ok("GET", `presentation-modules/${id}/editing`)).presentation as Json;

test("New makes one from FirstMate's decks or one blank slide, each under a name of its own", async () => {
  const { decks } = await ok("GET", "presentation-decks") as { decks: Json[] };
  assert.ok(decks.length >= 3 && decks.every((deck) => deck.name && deck.slides > 0 && deck.thumbnail));
  const roof = decks.find((deck) => deck.deck_id === "roofing_options")!;
  const first = await make({ deck_id: "roofing_options" }), second = await make({ deck_id: "roofing_options", name: "  Storm work  " });
  assert.equal((await card(first.id))!.slides, roof.slides);
  assert.equal(second.name, "Storm work");
  assert.equal((await make({ deck_id: "roofing_options", name: "storm work" })).name, "storm work 2");
  const blank = await make({}), open = await editing(blank.id);
  assert.equal(blank.name, "New presentation");
  assert.deepEqual([open.layout.pages.length, open.has_draft], [1, false]);
  assert.equal((await make({})).name, "New presentation 2");
  assert.equal((await call("POST", "presentation-modules", { deck_id: "none" })).status, 404);
  assert.equal((await call("POST", "presentation-modules", { name: 4 })).status, 400);
  // Saved as the editor saves it, and published.
  const saved = (await ok("PUT", `presentation-modules/${blank.id}/draft`, { layout: open.layout, expected_revision: open.revision })).presentation;
  assert.equal(saved.has_draft, true);
});

test("a copy has the unpublished changes, and a new name is there at once without publishing them", async () => {
  const { id } = await make({ deck_id: "roofing_gutters", name: "Gutters" }), open = await editing(id);
  const layout = structuredClone(open.layout);
  layout.pages = layout.pages.slice(0, 2);
  await ok("PUT", `presentation-modules/${id}/draft`, { layout, expected_revision: open.revision });
  assert.deepEqual(await card(id).then((row) => [row!.slides, row!.has_draft]), [2, true]);
  const copy = (await ok("POST", `presentation-modules/${id}/duplicate`, {})).module;
  assert.equal(copy.name, "Gutters (copy)");
  assert.deepEqual(await card(copy.id).then((row) => [row!.slides, !!row!.has_draft]), [2, false]);

  await ok("PATCH", `presentation-modules/${id}`, { name: "Gutter work" });
  const renamed = await editing(id);
  assert.deepEqual([renamed.name, renamed.has_draft, renamed.layout.pages.length], ["Gutter work", true, 2]);
  const dropped = (await ok("DELETE", `presentation-modules/${id}/draft`)).presentation;
  assert.deepEqual([dropped.name, dropped.has_draft, dropped.layout.pages.length], ["Gutter work", false, open.layout.pages.length], "the published slides are the ones it had");
  assert.equal((await call("PATCH", `presentation-modules/${id}`, { name: "  " })).status, 400);
  assert.equal((await call("PATCH", "presentation-modules/none", { name: "x" })).status, 404);
});

test("archived, it leaves the list and comes back, and what is done to it meanwhile keeps it there", async () => {
  const { id } = await make({ deck_id: "roofing_itemized", name: "Itemized" });
  await ok("PATCH", `presentation-modules/${id}`, { status: "archived" });
  assert.equal(await card(id), undefined);
  assert.equal((await card(id, "?status=archived"))!.status, "archived");
  const open = await editing(id), layout = structuredClone(open.layout);
  layout.pages = layout.pages.slice(0, 1);
  await ok("PUT", `presentation-modules/${id}/draft`, { layout, expected_revision: open.revision });
  await ok("POST", `presentation-modules/${id}/publish`, {});
  assert.deepEqual(await card(id, "?status=archived").then((row) => [row!.status, row!.slides]), ["archived", 1]);
  await ok("PATCH", `presentation-modules/${id}`, { status: "active" });
  assert.equal((await card(id))!.status, "active");
  assert.equal(await card(id, "?status=archived"), undefined);
});

test("a card names the proposals that show it, as a new proposal would find it", async () => {
  const { id } = await make({ name: "Used" }), store = await import("../documents/storage.js");
  const template = await store.createDocumentTemplate(org.ctx.orgId, { name: "Roof proposal", document_type: "proposal", metadata: { presentation: { module_id: id } }, definition: { schema_version: 1, pages: [] } } as any, ctx as any) as Json;
  assert.deepEqual((await card(id))!.used_by, [{ id: template.id, name: "Roof proposal" }]);
  await ok("PATCH", `presentation-modules/${id}`, { status: "archived" });
  const { namedPresentation } = await import("../documents/modules/presentation-service.js");
  assert.equal(namedPresentation({}, { presentation: { module_id: id } }).module_id, id, "archiving does not take it off a proposal");
});

test("only who runs the company's settings makes or changes one, and a request must carry the page's token", async () => {
  const library = await import("../documents/modules/presentation-library.js");
  const stranger = { ...ctx, permissions: {}, role: "member", roles: [], accessProfile: undefined } as any, { id } = await make({ name: "Ours" });
  for (const refused of [library.presentationDecks(stranger), library.createOrganizationPresentation(stranger, {}), library.duplicatePresentation(stranger, id), library.renamePresentation(stranger, id, "Theirs"), library.archivePresentation(stranger, id, true)])
    await assert.rejects(refused, (error: Json) => error.statusCode === 403);
  assert.equal((await library.presentationCards({ ...stranger, permissions: { view_projects: true } })).find((row) => row.id === id)?.used_by, undefined, "a list for someone who only presents says nothing of the templates");
  const { "x-platform-csrf": _token, ...bare } = cookie;
  assert.equal((await call("PATCH", `presentation-modules/${id}`, { name: "x" }, bare)).status, 403);
  assert.equal((await call("GET", "presentation-decks", undefined, {})).status, 401);
});
