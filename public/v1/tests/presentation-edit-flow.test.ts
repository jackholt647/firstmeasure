import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { useVisualLibrary } from "./helpers/visual-library.js";

// GP-755: a presentation is edited as a draft that is published when asked (documents/modules/presentation-editing.ts),
// and it and a marketing piece are each an agentic workspace of their own (documents/modules/presentation-flow.ts,
// documents/marketing/piece-flow.ts), as templates and workflows are.

type Json = Record<string, any>;
let storageRoot = "", ctx: Json, orgId = "";
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "presentation-edit-flow-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(storageRoot, "sandbox") });
  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const { authContext } = await signup.createTestInstance("swf_instant_full_org");
  await (await import("../platform/capabilities.js")).saveCapabilityValues(authContext.orgId, { "platform.documents": true, "documents.templates_studio": true, "documents.marketing_suite": true });
  await (await import("../platform/app-experience/activation.js")).startOfferedApp(authContext, "project.docs");
  ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session) as any;
  orgId = ctx.orgId;
});
after(async () => {
  (await import("../config-library/library.js")).resetLibraryForTests();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

const words = (id: string, text: string) => ({ id, type: "text", name: id, frame: { x: 40, y: 40, w: 300, h: 40, layout: "absolute" }, props: { blocks: [{ id: `${id}_b`, type: "paragraph", runs: [{ text }] }] } });
const part = (id: string, role: string) => ({ ...words(id, role), props: { ...words(id, role).props, part: { assembly: "asm_1", role } } });
async function publishDeck(id: string) {
  const { FMDocModel } = await import("../documents/schemas.js") as Json, { scopePresentationDefinition } = await import("../documents/modules/presentation-service.js");
  const { storeModuleVersion } = await import("../documents/modules/service.js");
  const layout = FMDocModel.createDocument({ kind: "document" });
  layout.settings.paper = { size: "slide" };
  layout.assemblies = { asm_1: { type: "choice_selection", name: "Shingles", config: {}, required: ["title"] } };
  layout.pages = [
    { ...FMDocModel.createPage("custom", { name: "Welcome" }), id: "one", children: [words("hello", "Hello there")], steps: [{ id: "s1", name: "", auto: false, actions: [{ node: "hello", effect: "fade_in" }] }] },
    { ...FMDocModel.createPage("custom", { name: "Choices" }), id: "two", children: [part("title", "title"), part("note", "note")] }
  ];
  await storeModuleVersion(orgId, scopePresentationDefinition({ name: "Roof deck", layout }), id);
}

test("a presentation's changes are a draft until they are published", async () => {
  const editing = await import("../documents/modules/presentation-editing.js"), { getRecord, MODULES, VERSIONS, records } = await import("../documents/modules/storage.js");
  await publishDeck("deck_a");
  const first = await editing.requirePresentationEditing(ctx as any, "deck_a");
  assert.deepEqual([first.name, first.has_draft, (first.layout.pages as Json[]).length], ["Roof deck", false, 2]);

  const layout = structuredClone(first.layout) as Json;
  layout.pages[0].name = "Hi";
  const drafted = await editing.savePresentationDraft(ctx as any, "deck_a", { layout, name: "Roof deck 2", expected_revision: first.revision });
  assert.deepEqual([drafted.has_draft, drafted.name, drafted.version], [true, "Roof deck 2", first.version], "nothing is published by saving");
  assert.equal((await records(orgId, VERSIONS)).filter((entry) => entry.moduleId === "deck_a").length, 1);
  await assert.rejects(editing.savePresentationDraft(ctx as any, "deck_a", { layout, expected_revision: first.revision }), (error: Json) => error.statusCode === 409);
  await assert.rejects(editing.savePresentationDraft(ctx as any, "deck_a", { layout: { ...layout, pages: [] } }), /at least one slide/);

  // Lists do not carry it.
  const { listPresentationModules } = await import("../documents/modules/presentation-service.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  const row = (await listPresentationModules(userPublicationContext(ctx as any, { executionKind: "module" }))).find((entry) => entry.id === "deck_a")!;
  assert.deepEqual([row.has_draft, row.draft], [true, undefined]);

  const published = await editing.publishPresentationDraft(ctx as any, "deck_a", { expected_revision: drafted.revision });
  assert.equal(published.has_draft, false);
  assert.notEqual(published.version, first.version);
  assert.equal(published.name, "Roof deck 2");
  assert.equal((await getRecord(orgId, MODULES, "deck_a")).draft, undefined);

  await editing.savePresentationDraft(ctx as any, "deck_a", { name: "Something else" });
  const back = await editing.discardPresentationDraft(ctx as any, "deck_a");
  assert.deepEqual([back.has_draft, back.name, back.version], [false, "Roof deck 2", published.version]);
  // Edited and edited back: there is nothing new to publish.
  await editing.savePresentationDraft(ctx as any, "deck_a", { layout: structuredClone(back.layout) as any });
  assert.deepEqual(await editing.publishPresentationDraft(ctx as any, "deck_a").then((entry) => [entry.has_draft, entry.version]), [false, published.version]);

  await assert.rejects(editing.requirePresentationEditing({ ...ctx, permissions: {}, role: "member", roles: [] } as any, "deck_a"), (error: Json) => error.statusCode === 403);
  await assert.rejects(editing.requirePresentationEditing(ctx as any, "deck_none"), (error: Json) => error.statusCode === 404);
});

test("a newer library deck does not replace changes somebody has started", async () => {
  const service = await import("../documents/modules/presentation-service.js"), editing = await import("../documents/modules/presentation-editing.js"), { libraryData } = await import("../config-library/library.js");
  const data = libraryData("presentation_deck", "roofing_options") as any, deck = { id: "roofing_options_t", revision: 1, sha256: "a", data };
  const { moduleId } = await service.ensurePresentationPreset(orgId, deck);
  await editing.savePresentationDraft(ctx as any, moduleId, { name: "Ours" });
  assert.equal((await service.ensurePresentationPreset(orgId, { ...deck, sha256: "b", data: { ...data, name: "Newer" } })).published, false);
  assert.equal((await editing.readPresentationForEditing(orgId, moduleId)).name, "Ours");
  await editing.discardPresentationDraft(ctx as any, moduleId);
  assert.equal((await service.ensurePresentationPreset(orgId, { ...deck, sha256: "b", data: { ...data, name: "Newer" } })).published, true);
});

test("the assistant changes the open presentation, only in its workspace", async () => {
  const flow = await import("../documents/modules/presentation-flow.js"), editing = await import("../documents/modules/presentation-editing.js");
  const { agenticSubject, agenticAbout, agenticOpeningLines } = await import("../flows/agentic.js"), { agentSchema } = await import("../flows/contracts.js") as Json;
  await publishDeck("deck_b");
  assert.equal(agentSchema.shape.subject.safeParse("presentation").success, true);
  const about = { agent: { subject: "presentation", widgets: [], ensure: [], opening: [] } } as any;
  assert.equal(agenticSubject(about, "presentation_edit", { presentation_id: "deck_b" }), `${flow.PRESENTATION_EDIT_SUBJECT}deck_b`);
  assert.deepEqual(agenticAbout(about, "deck_b"), { presentation_id: "deck_b" });
  assert.match(String((await agenticOpeningLines(ctx as any, "presentation_edit", { presentation_id: "deck_b" } as any, [{ content: "data" }] as any) as Json[])[0]!.content), /Roof deck has no words on it yet\./);
  assert.match((await flow.presentationRecord(ctx as any, "deck_b"))!.context, /"Roof deck", 2 slide.*1\. Welcome \(one\); 2\. Choices \(two\)/s);

  const run = (subject: string) => ({ ctx, orgId, subjectId: subject, scratch: { threadSubjectId: subject }, settings: {}, changeLog: [], renders: [], actions: [] }) as any;
  const here = run(`${flow.PRESENTATION_EDIT_SUBJECT}deck_b`), use = (name: string, args: Json = {}) => flow.presentationEditTools.find((entry) => entry.name === name)!.execute(here, args) as Promise<Json>;
  assert.notEqual(flow.presentationEditTools[0]!.gate!(run("thread_dock")), true);
  assert.equal(flow.presentationEditTools[0]!.gate!(here), true);
  const now = async () => (await editing.readPresentationForEditing(orgId, "deck_b")).layout as Json;

  const read = await use("presentation_read");
  assert.deepEqual(read.order.map((entry: Json) => entry.name), ["Welcome", "Choices"]);
  assert.match(JSON.stringify(read.slides[0]), /Hello there/);

  assert.equal((await use("presentation_edit", { text: [{ node_id: "hello", find: "there", replace: "friend" }] })).ok, true);
  assert.equal((await now()).pages[0].children[0].props.blocks[0].runs[0].text, "Hello friend");
  // A piece its widget needs stays; the whole widget may go.
  assert.match(JSON.stringify(await use("presentation_edit", { layout: [{ op: "remove", node_id: "title" }] })), /cannot be removed alone/);
  assert.match(JSON.stringify(await use("presentation_edit", { layout: [{ op: "remove_page", page_id: "two" }] })), /presentation_slides/);

  const copied = await use("presentation_slides", { changes: [{ do: "copy", slide: "one", name: "Again" }, { do: "copy", slide: "two" }, { do: "add", name: "Warranty", background: "#101828" }] });
  assert.equal(copied.new_slides.length, 3);
  const pages = (await now()).pages as Json[];
  assert.deepEqual(pages.map((page) => page.name), ["Welcome", "Again", "Choices", "Choices copy", "Warranty"]);
  assert.equal(pages[1]!.steps[0].actions[0].node, pages[1]!.children[0].id, "its steps follow its own elements");
  assert.notEqual(pages[1]!.children[0].id, "hello");
  assert.notEqual(pages[3]!.children[0].props.part.assembly, "asm_1", "its widget is its own");
  assert.equal(Object.keys((await now()).assemblies).length, 2);

  await use("presentation_slides", { changes: [{ do: "move", slide: "two", first: true }, { do: "set", slide: "one", transition: "push", direction: "left", steps: [{ actions: [{ node: "hello", effect: "rise" }] }] }] });
  assert.equal((await now()).pages[0].id, "two");
  assert.equal((await now()).pages[1].transition.type, "push");
  assert.match(JSON.stringify(await use("presentation_slides", { changes: [{ do: "set", slide: "one", steps: [{ actions: [{ node: "title", effect: "rise" }] }] }] })), /not on this slide/);
  // An element that goes takes its step with it; a slide's widget goes with the slide.
  await use("presentation_edit", { layout: [{ op: "remove", node_id: "hello" }] });
  assert.deepEqual((await now()).pages[1].steps, []);
  await use("presentation_slides", { changes: [{ do: "remove", slide: "two" }] });
  assert.equal(Object.keys((await now()).assemblies).length, 1);

  assert.equal((await use("presentation_publish")).published, true);
  assert.equal((await editing.readPresentationForEditing(orgId, "deck_b")).has_draft, false);
});

test("a pop-up is never one of the slides: it is copied and goes with the slide that opens it", async () => {
  const flow = await import("../documents/modules/presentation-flow.js"), editing = await import("../documents/modules/presentation-editing.js"), { FMDocModel } = await import("../documents/schemas.js") as Json;
  await publishDeck("deck_p");
  const first = await editing.requirePresentationEditing(ctx as any, "deck_p"), layout = structuredClone(first.layout) as Json;
  const popup = (id: string, name: string) => ({ ...FMDocModel.createPage("custom", { name }), id, popup: { style: "window", w_pt: 480, h_pt: 300 }, children: [words(`${id}_words`, `${name} in full`)] });
  layout.pages[0].children[0].props.action = { type: "open", page: "warranty" };
  layout.pages[1].children[0].props.action = { type: "goto", page: "one" };
  layout.pages.splice(1, 0, popup("warranty", "The warranty"));
  await editing.savePresentationDraft(ctx as any, "deck_p", { layout, expected_revision: first.revision });
  await assert.rejects(editing.savePresentationDraft(ctx as any, "deck_p", { layout: { ...layout, pages: [layout.pages[1]] } }), /at least one slide/, "a pop-up by itself is not a presentation");
  assert.match((await flow.presentationRecord(ctx as any, "deck_p"))!.context, /2 slide.*1\. Welcome \(one\); 2\. Choices \(two\)/s);

  const here = { ctx, orgId, subjectId: `${flow.PRESENTATION_EDIT_SUBJECT}deck_p`, scratch: { threadSubjectId: `${flow.PRESENTATION_EDIT_SUBJECT}deck_p` }, settings: {}, changeLog: [], renders: [], actions: [] } as any;
  const use = (name: string, args: Json = {}) => flow.presentationEditTools.find((entry) => entry.name === name)!.execute(here, args) as Promise<Json>;
  const pages = async () => ((await editing.readPresentationForEditing(orgId, "deck_p")).layout as Json).pages as Json[];
  const read = await use("presentation_read");
  assert.deepEqual(read.order.map((entry: Json) => entry.slide), ["one", "two"]);
  assert.equal(read.popups.length, 1);
  assert.equal((await use("presentation_edit", { text: [{ node_id: "warranty_words", find: "in full", replace: "word for word" }] })).ok, true, "what a pop-up says is changed like a slide");

  // A copied slide has a pop-up of its own; the copy's tap opens the copy.
  await use("presentation_slides", { changes: [{ do: "copy", slide: "one" }] });
  let now = await pages();
  assert.equal(now.length, 5);
  const [, copy] = now.filter((page) => !page.popup), copied = now.find((page) => page.popup && page.id !== "warranty");
  assert.equal(copy!.children[0].props.action.page, copied!.id);
  assert.equal(copied!.children[0].props.blocks[0].runs[0].text, "The warranty word for word");
  // Moved, slides keep their order without it; removed, its pop-up goes too, and so does a tap to the slide that went.
  await use("presentation_slides", { changes: [{ do: "move", slide: "two", first: true }] });
  assert.deepEqual((await pages()).filter((page) => !page.popup).map((page) => page.id), ["two", "one", copy!.id]);
  await use("presentation_slides", { changes: [{ do: "remove", slide: "one" }] });
  now = await pages();
  assert.deepEqual(now.map((page) => page.id).sort(), ["two", copy!.id, copied!.id].sort());
  assert.equal(now[0]!.children[0].props.action, undefined);
  // A locked slide stays as it is, and the assistant is told to say so rather than to unlock it.
  await use("presentation_slides", { changes: [{ do: "set", slide: "two", locked: true }] });
  const held = await use("presentation_interact", { changes: [{ do: "button", in: "two", text: "More", action: { type: "next" } }] });
  assert.match(JSON.stringify(held), /is locked.*Nothing was saved.*do not unlock it unless they ask/);
});

test("the assistant finds things for a slide, puts them on it and decides what a tap does", async () => {
  const flow = await import("../documents/modules/presentation-flow.js"), editing = await import("../documents/modules/presentation-editing.js");
  await useVisualLibrary();
  await publishDeck("deck_v");
  const subject = `${flow.PRESENTATION_EDIT_SUBJECT}deck_v`, here = { ctx, orgId, subjectId: subject, scratch: { threadSubjectId: subject }, settings: {}, changeLog: [], renders: [], actions: [] } as any;
  const use = (name: string, args: Json = {}) => flow.presentationEditTools.find((entry) => entry.name === name)!.execute(here, args) as Promise<Json>;
  const now = async () => (await editing.readPresentationForEditing(orgId, "deck_v")).layout as Json, pages = async () => (await now()).pages as Json[];

  const own = async (kind: string, change: Json, more: Json = {}) => { const made = await use("presentation_make", { kind, change, ...more }); assert.equal(made.ok, true, JSON.stringify(made)); return made.id as string; };
  const shingle = await own("material", { name: "Test shingle", sort: "shingle", look: { type: "color" }, colors: [{ id: "gray", name: "Gray", hex: "#777777" }, { id: "brown", name: "Brown", hex: "#775533" }] }), wood = await own("material", { name: "Boards", sort: "deck", look: { type: "color" }, colors: [{ id: "wood", name: "Wood", hex: "#c9a26b" }] });
  const scene = await own("scene", { name: "Small house", shape: { type: "house", house: { faces: [{ id: "a", ring: [[0, 0, 10], [10, 0, 10], [10, 10, 15], [0, 10, 15]] }] } } });
  const roofId = await own("visual", { name: "Test roof layers", scene, choices: [{ id: "shingle", name: "Shingle", options: [shingle] }], layers: [{ id: "old", name: "Old roof", on: { surface: "roof" }, material: shingle, old: true }, { id: "deck", name: "Deck", on: { surface: "roof" }, material: wood }, { id: "shingles", name: "Shingles", on: { surface: "roof" }, choice: "shingle" }] });
  assert.match(JSON.stringify(await use("presentation_make", { kind: "visual", copy_of: roofId, change: { name: "Broken", layers: [{ id: "x", name: "X", on: { surface: "roof" }, material: "gone" }] } })), /no material gone/);
  const renamed = await own("visual", { name: "Storm roof" }, { copy_of: roofId });
  assert.notEqual(renamed, roofId);
  assert.equal((await use("presentation_make", { kind: "visual", id: renamed, remove: true })).deleted, true);

  const found = await use("presentation_find", { query: "test roof layers" });
  assert.deepEqual([found.found[0].kind, found.found[0].id], ["visual", roofId]);
  assert.equal((await use("presentation_find", { query: "our roof system shown layer by layer with ice and water shield" })).found[0].kind, "visual", "asked in a sentence");
  assert.ok((await use("presentation_find", { query: "zzz" })).all.some((entry: Json) => entry.id === roofId));
  assert.equal((await use("presentation_find", { query: "youtube video" })).found[0].id, "starter:video", "a video is found like the rest");
  assert.ok((await use("presentation_find", { kind: "choices" })).found.some((entry: Json) => entry.id.startsWith("choice_selection:")));
  const about = await use("presentation_find", { kind: "visual", id: roofId });
  assert.deepEqual([about.layers.map((layer: Json) => layer.id), about.choices[0].options[0].colors.map((color: Json) => color.id)], [["old", "deck", "shingles"], ["gray", "brown"]]);

  const made = await use("presentation_interact", { changes: [
    { do: "add", in: "one", kind: "visual", id: roofId, frame: { x: 200, y: 60, w: 500, h: 300 }, config: { start: { choices: { shingle: `${shingle}#brown` } } }, as: "roof" },
    { do: "tap", node: "hello", action: { type: "open", page: "$Warranty" } },
    { do: "popup", name: "Warranty", style: "side", title: "Our warranty", text: "Ten years on labor.\nAsk us anything.", as: "more" },
    { do: "button", in: "one", text: "Show the deck", action: { type: "visual", node: "$roof", command: { do: "layers", show: "deck" } }, as: "show" },
    { do: "config", node: "$roof", config: { taps: [{ layer: "deck", action: { type: "open", page: "$more" } }] } }
  ] });
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.match(made.to_fix[0], /overlaps the box of hello/);
  let all = await pages();
  assert.deepEqual(all.map((page) => page.name), ["Welcome", "Choices", "Warranty"]);
  const roof = all[0]!.children.find((node: Json) => node.id === made.names.roof), more = made.names.more;
  assert.deepEqual([roof.props.widget, roof.props.config.set, roof.props.config.taps[0].action.page], ["doc.visual@1", roofId, more]);
  assert.equal(all[0]!.children.find((node: Json) => node.id === "hello").props.action.page, more);
  assert.ok(all[2]!.children[0].frame.w < 960, "its background is the pop-up's size");
  assert.deepEqual(all[2]!.children.slice(1).map((node: Json) => [node.name, node.props.blocks.length]), [["Title", 1], ["Text", 2]]);
  const pictures = await (await import("../documents/modules/presentation-picture.js")).presentationPagesInput(orgId, await now() as any);
  assert.equal((pictures.input.widgetData as Json)[roof.id].set.name, "Test roof layers");

  // Hidden with nothing that shows it: said, so it is taken away instead.
  assert.match(JSON.stringify((await use("presentation_interact", { changes: [{ do: "hide", node: made.names.show, hidden: true }] })).to_fix), / is hidden and nothing shows it/);
  assert.equal((await use("presentation_interact", { changes: [{ do: "hide", node: made.names.show, hidden: false }] })).to_fix, undefined);

  // A pop-up is not a slide.
  const read = await use("presentation_read", { slides: ["one"] });
  assert.deepEqual([read.order.length, read.popups[0].popup, read.popups[0].opened_from], [2, more, ["one"]]);
  assert.equal(read.slides[0].taps.length, 2);
  assert.deepEqual(read.slides[0].visuals[0].people_can_pick[0].options, ["Test shingle (2 colors)"]);
  assert.match((await flow.presentationRecord(ctx as any, "deck_v"))!.context, /2 slide\(s\).*pop-ups.*Warranty/s);

  // What is wrong is said, and nothing is saved.
  for (const [change, expected] of [
    [{ do: "tap", node: "hello", action: { type: "open", page: "two" } }, /There is no pop-up two/],
    [{ do: "tap", node: "hello", action: { type: "show", nodes: ["title"] } }, /not on the same slide/],
    [{ do: "tap", node: "hello", action: { type: "visual", node: made.names.roof, command: { do: "layers", show: "gold" } } }, /show is finished.*deck/],
    [{ do: "add", in: "one", kind: "visual", id: "nothing" }, /no visualization nothing/],
    [{ do: "config", node: made.names.roof, config: { start: { choices: { shingle: `${shingle}#pink` } } } }, /no color pink/]
  ] as Array<[Json, RegExp]>) assert.match(JSON.stringify(await use("presentation_interact", { changes: [change] })), expected);

  // A copy has pop-ups and taps of its own; taking the first away takes only its own.
  const copy = await use("presentation_slides", { changes: [{ do: "copy", slide: "one", name: "Again" }] });
  all = await pages();
  const twin = all.find((page) => page.id === copy.new_slides[0])!, twinRoof = twin.children.find((node: Json) => node.type === "widget"), button = twin.children.find((node: Json) => node.name === "Show the deck button");
  assert.deepEqual(all.map((page) => page.name), ["Welcome", "Again", "Choices", "Warranty", "Warranty"]);
  assert.equal(button.props.action.node, twinRoof.id);
  assert.equal(twinRoof.props.config.taps[0].action.page, all[4]!.id);
  await use("presentation_slides", { changes: [{ do: "remove", slide: "one" }] });
  assert.deepEqual((await pages()).map((page) => page.name), ["Again", "Choices", "Warranty"]);
  await use("presentation_slides", { changes: [{ do: "remove", slide: all[4]!.id }] });
  all = await pages();
  assert.deepEqual([all.length, JSON.stringify(all).includes('"open"')], [2, false], "a tap that opened it goes with it");

  // Slides kept back, sections, a rule in words, and Next that builds the roof up.
  const first = all[0]!.id, wrongStep = await use("presentation_slides", { changes: [{ do: "set", slide: first, steps: [{ actions: [{ node: twinRoof.id, effect: "visual", command: { do: "layers", show: "gold" } }] }] }] });
  assert.match(JSON.stringify(wrongStep), /show is finished.*deck/);
  await use("presentation_slides", { changes: [{ do: "set", slide: first, section: "Our roofs", only_when: "Gutters", steps: ["deck", "shingles"].map((show) => ({ actions: [{ node: twinRoof.id, effect: "visual", command: { do: "layers", show } }] })) }, { do: "set", slide: all[1]!.id, hidden: true }] });
  all = await pages();
  assert.deepEqual([all[0]!.section, all[0]!.when.rules[0].value, all[0]!.steps.map((step: Json) => step.actions[0].command.show), all[1]!.hidden], ["Our roofs", "Gutters", ["deck", "shingles"], true]);
  // Or by what the job comes to, said back the way it was written.
  await use("presentation_slides", { changes: [{ do: "set", slide: first, only_when: "over $10,000" }] });
  assert.deepEqual((await pages())[0]!.when, { match: "all", rules: [{ field: "estimate.total_cents", operator: "greater_than", value: 1_000_000 }] });
  const { ruleOf, ruleWords } = (await import("../documents/modules/presentation-interact.js")).taps;
  for (const words of ["over $10,000", "under $5,000", "at least $2,500", "gutters", "over the porch"]) assert.equal(ruleWords(ruleOf(words)), words);
  assert.deepEqual([ruleWords(ruleOf("More than 5k")), ruleWords({ match: "all", rules: [{ field: "project.name", operator: "contains", value: "x" }] }), ruleOf("  ")], ["over $5,000", null, undefined]);
  await use("presentation_slides", { changes: [{ do: "set", slide: first, section: "", only_when: "" }, { do: "set", slide: all[1]!.id, hidden: false }] });
  all = await pages();
  assert.deepEqual([all[0]!.section, all[0]!.when, all[1]!.hidden], [undefined, undefined, undefined]);

  assert.ok((await use("presentation_find", { query: "what a worn roof hides" })).ready_slides.length, "a ready slide is found by its title too");
  // A ready slide of the library comes with its pop-ups, and its taps lead to them.
  const { taps } = await import("../documents/modules/presentation-interact.js"), ready = (await use("presentation_find", { kind: "slide", query: "layers" })).found;
  if (ready.length) {
    const added = await use("presentation_slides", { changes: [{ do: "add", from: ready[0].id }] });
    assert.equal(added.ok, true, JSON.stringify(added));
    const layout = await now(), ids = new Set((layout.pages as Json[]).map((page) => page.id));
    assert.ok(ids.has(added.new_slides[0]) && taps.slides(layout as any).length === 3);
    JSON.stringify(layout, (_key, value) => { if (value?.type === "open") assert.ok(ids.has(value.page), "every pop-up it opens is here"); return value; });
  }
});

test("a marketing piece's conversation is about that piece, for those who may change it", async () => {
  const flow = await import("../documents/marketing/piece-flow.js"), { createPiece, listDesigns } = await import("../documents/marketing/pieces.js");
  const { agenticSubject, agenticAbout, agenticOpeningLines } = await import("../flows/agentic.js"), { agentSchema } = await import("../flows/contracts.js") as Json;
  const { createDocumentTemplate } = await import("../documents/storage.js");
  const definition = { schema_version: 1, theme_ref: { theme_id: "thm_clean" }, metadata: { document_type: "marketing", marketing: { made_from: "company", product: "Flyer" } }, params: {}, settings: { paper: { size: { w_pt: 432, h_pt: 288 } } }, pages: [{ id: "front", name: "front", children: [words("headline", "A new roof")] }] };
  await createDocumentTemplate(orgId, { name: "Flyer: A new roof", document_type: "marketing", definition }, ctx as any);
  const design = (await listDesigns(orgId)).map((row) => row.design).find((entry) => entry.name === "Flyer: A new roof");
  assert.ok(design);
  const item = await createPiece(ctx as any, design!.id, { name: "Our flyer" }) as Json, id = String(item.id);
  assert.equal(agentSchema.shape.subject.safeParse("marketing_piece").success, true);
  const about = { agent: { subject: "marketing_piece", widgets: [], ensure: [], opening: [] } } as any;
  assert.equal(agenticSubject(about, "marketing_piece_edit", { piece_id: id }), `agentic-flow:marketing_piece_edit:${id}`);
  assert.deepEqual(agenticAbout(about, id), { piece_id: id });
  const [line] = await agenticOpeningLines(ctx as any, "marketing_piece_edit", { piece_id: id } as any, [{ content: "data" }] as any) as Json[];
  assert.match(String(line!.content), /^This is Our flyer\./);
  // What it offers is the entry's, over what the piece is.
  const { editorIdeas } = await import("../flows/editor-assistant.js"), record = (await flow.pieceRecord(ctx as any, id))!;
  assert.deepEqual(editorIdeas({ opening: [], editor: { suggestions: [{ say: "Is this {product} ready to print?" }, { say: "Add someone else", when: { all: [{ field: "made_from", operator: "equals", value: "user" }] } }] } } as any, record), ["Is this flyer ready to print?"]);
  assert.match((await flow.pieceRecord(ctx as any, id))!.context, /"Our flyer".*for the company/s);
  await assert.rejects(flow.requirePieceEditing({ ...ctx, permissions: {}, role: "member", roles: [] } as any, id), (error: Json) => error.statusCode === 403);
  await assert.rejects(flow.requirePieceEditing(ctx as any, "nothing_here"));
});
