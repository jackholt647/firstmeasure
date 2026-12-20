import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

// Document widgets (docs/architecture/document-widgets.md): the contract's checks, that a sample never reaches a real
// document, that a template keeps the version it was made with, and the assistant's tools.
const root = await mkdtemp(path.join(os.tmpdir(), "document-widgets-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: root, PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development" });

let ctx: any, other: any;
before(async () => {
  const signup = await import("../signup-sandbox/service.js");
  await signup.ensureSeedData();
  const made = await signup.createTestInstance("swf_instant_full_org"), second = await signup.createTestInstance("swf_instant_full_org");
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  const { buildAuthContext } = await import("../platform/auth.js");
  for (const { authContext } of [made, second]) await saveCapabilityValues(authContext.orgId, { "platform.documents": true, "documents.templates_studio": true });
  await (await import("../platform/app-experience/activation.js")).startOfferedApp(made.authContext, "project.docs");
  ctx = await buildAuthContext(made.authContext.sessionId, made.authContext.session);
  other = await buildAuthContext(second.authContext.sessionId, second.authContext.session);
  const { applyLibraryChange } = await import("../config-library/library.js");
  for (const [name, entry] of [["line_items", "line_items-1"], ["line_items", "line_items-2"], ["line_items", "line_items-3"], ["line_items", "line_items-4"], ["payment_schedule", "payment_schedule-1"], ["payment_schedule", "payment_schedule-2"], ["options", "options-1"]]) {
    if ((await import("../config-library/library.js")).libraryEntry("document_widget", entry!)) continue;
    const data = (await import(`./fixtures/document-widgets/${name}.js`)).default;
    const { documentWidgetDefinitionSchema } = await import("../documents/widgets/definition.js");
    applyLibraryChange({ kind: "document_widget", id: entry, revision: 1, sha256: "test", title: data.title, data: documentWidgetDefinitionSchema.parse(data) } as any);
  }
});
after(async () => {
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

const simple = (over: Record<string, unknown> = {}) => ({
  title: "Crew notes", icon: "fa-note-sticky", category: "data", description: "What the crew should know.",
  inputs: { notes: { type: "text", label: "Notes", required: true, source: { kind: "document", path: "params.crew_notes" } } },
  settings: [{ key: "heading", label: "Heading", kind: "text", default: "Before we start" }], looks: [],
  samples: [{ id: "gate", title: "A gate code", inputs: { notes: "SAMPLE-ONLY gate code 2204" } }, { id: "dog", title: "A dog in the yard", inputs: { notes: "SAMPLE-ONLY please keep the gate shut" } }],
  preview: [], outputs: {}, explain: [], code: "return { view: ui.stack([ui.text(settings.heading), ui.text(inputs.notes)], {}), outputs: {} };", ...over
});
const text = (value: unknown) => JSON.stringify(value);
/** A template definition with one widget in a flowing body. */
async function templateWith(widget: string, inputs?: Record<string, unknown>, params: Record<string, unknown> = {}) {
  const { FMDocModel } = await import("../documents/schemas.js");
  const M = FMDocModel as any, doc = M.createDocument({ params }), page = M.createPage("body");
  const node = M.createNode("widget", { anchor: "flow", frame: { x: 0, y: 0, w: 0, h: "auto", rotation: 0, z: 0, layout: "flow" }, props: { widget, config: {}, ...(inputs ? { inputs } : {}) } });
  const body = M.createNode("frame", { frame: { x: 104, y: 48, w: 460, h: 690, rotation: 0, z: 0, layout: "flow", constraints: { h: "stretch", v: "top" } }, props: { flow: { direction: "column", gap: 0, padding: [0, 0, 0, 0], align: "stretch" }, overflow: "paginate" } });
  body.children = [node]; page.children = [body]; doc.pages = [page];
  return { doc, node: String(node.id), body: String(body.id) };
}

test("every library widget draws each sample in each look, and every built-in one has a sample", async () => {
  const { libraryEntries } = await import("../config-library/library.js");
  const { checkWidget } = await import("../documents/widgets/run.js");
  const { builtinPreviews } = await import("../documents/widgets/samples.js");
  const { DOCUMENT_WIDGET_CATALOG } = await import("../documents/api.js");
  const entries = libraryEntries<any>("document_widget");
  assert.ok(entries.length >= 2);
  // One widget at a time, as a save does: each run is a worker with a time limit of its own.
  for (const entry of entries) assert.deepEqual(await checkWidget(entry.data), [], entry.id);
  for (const entry of entries) assert.ok(entry.data.samples.length >= 2, `${entry.id} has more than one situation`);
  for (const widget of DOCUMENT_WIDGET_CATALOG) {
    const drawn = builtinPreviews().sample(String(widget.id));
    // A field not filled in yet, a page number or an unsigned signature has no data: the place for it is the picture.
    assert.ok(drawn, `${widget.id} has a sample`);
    assert.doesNotMatch(text(drawn.data || {}), /lorem|placeholder|nothing here|\{\{/i, String(widget.id));
  }
});

test("the built-in samples are found by the source and by the built server, one folder deeper", async () => {
  const { browserLibraryFile } = await import("../documents/widgets/samples.js");
  for (const folder of ["../documents/widgets/", "../dist/documents/widgets/"])
    assert.equal(existsSync(browserLibraryFile("doc-widgets/widget-previews.js", new URL(`${folder}samples.js`, import.meta.url).href)), true, folder);
});

test("a widget that is not ready is refused with what to fix", async () => {
  const { saveWidgetDraft } = await import("../documents/widgets/library.js");
  const refused = async (over: Record<string, unknown>) => { try { await saveWidgetDraft(ctx, simple(over)); return ""; } catch (error: any) { return text(error.details); } };
  assert.match(await refused({ samples: [simple().samples[0]] }), /sample/i, "one situation is not enough");
  assert.match(await refused({ code: "return { view: ui.stack([], {}), outputs: {} };" }), /Sample/, "an empty picture");
  assert.match(await refused({ code: "return { view: ui.text('{{crew_notes}}'), outputs: {} };" }), /Sample/, "a key in place of a value");
  const dated = (code: string) => refused({ inputs: { start: { type: "date", label: "Start" } }, samples: [1, 2].map((n) => ({ id: `s${n}`, title: `Job ${n}`, inputs: { start: `2026-12-2${n}` } })), outputs: {}, code });
  for (const words of ["Set start date", "TBD", "Start date not set"])
    assert.match(await dated(`return { view: ui.text(inputs.start ? ui.date(inputs.start) : '${words}'), outputs: {} };`), /to the customer/, words);
  assert.equal(await dated("return { view: ui.stack([ui.text('Your dates'), inputs.start && ui.text(ui.date(inputs.start))]), outputs: {} };"), "");
  // A tray never explains in prose.
  const wordy = "This setting decides how the widget behaves when a job has several parts, and what the customer then sees on every page of it.";
  assert.match(await refused({ settings: simple().settings.map((field: any) => ({ ...field, help: wordy })) }), /too long/, "a paragraph in place of a tooltip");
  assert.match(await refused({ settings: simple().settings.map((field: any) => ({ ...field, label: wordy.slice(0, 60) })) }), /too long/, "a sentence for a label");
  assert.match(await refused({ full_view: { title: "How", button: "How", sections: ["calculation"] } }), /full view/, "a page of explanation");
  assert.match(await refused({ code: "const answer = await fetch('https://example.com'); return { view: ui.text('x'), outputs: {} };" }), /Sample/, "nothing outside the sandbox");
  assert.match(await refused({ inputs: { total: { type: "money", label: "Total", required: true, source: { kind: "document", path: "computed.total_cents" } } }, samples: [1, 2].map((n) => ({ id: `s${n}`, title: `Job ${n}`, inputs: { total: 100000 * n } })), code: "return { view: ui.text(ui.money(inputs.total * 1.1)), outputs: {} };" }), /pricing/i, "money is worked out by our pricing only");
});

test("a sample never reaches a document, a sent page or a PDF", async () => {
  const { resolveDocumentInstance } = await import("../documents/service.js");
  const { saveWidgetDraft, publishWidgetDraft } = await import("../documents/widgets/library.js");
  const { renderHarnessPayload } = await import("../documents/render.js");
  const saved = await saveWidgetDraft(ctx, simple()), published = await publishWidgetDraft(ctx, saved.id);
  for (const ref of [`${published.id}@${published.version}`, "fm.line_items@4", "fm.options@1", "fm.payment_schedule@2", "doc.payment_schedule@1", "doc.signature@1", "doc.pay_now@1"]) {
    const { doc } = await templateWith(ref);
    for (const target of ["static", "interactive"]) {
      const resolved: any = await resolveDocumentInstance(ctx.orgId, { document_type: "generic", status: "draft", title: "Real", params: {} } as any, { target, definition: doc, overrides: [] } as any);
      // What the customer's page and the PDF are drawn from.
      const page = text(renderHarnessPayload({ resolved_definition: resolved.resolved_definition, theme: resolved.theme, themeContext: {}, widgetData: resolved.widget_data, scope: resolved.scope } as any));
      for (const said of [text(resolved.widget_data), page]) assert.doesNotMatch(said, /SAMPLE-ONLY|Jordan Ellis|Maple Street|Architectural shingles|Deposit/, `${ref} (${target}) has no sample in it`);
    }
  }
  // Only the template editor's list, previews and variables, the Studio's pictures and the assistant's read samples.
  const readers: string[] = [];
  for (const file of await readdir(new URL("../documents/", import.meta.url), { recursive: true })) {
    if (/\.ts$/.test(file) && /widgets\/samples\.js|from "\.\/samples\.js"/.test(await readFile(new URL(`../documents/${file.replaceAll("\\", "/")}`, import.meta.url), "utf8"))) readers.push(file.replaceAll("\\", "/"));
  }
  assert.deepEqual(readers.sort(), ["api.ts", "sample-media.ts", "template-assistant.ts", "thumbnails.ts", "variables/blocks.ts", "variables/catalog.ts", "widget-assistant.ts", "widgets/api.ts", "workflow-pictures.ts"]);
});

test("a line a widget shows can be typed over like any other, and only an editor is told where it is stored", async () => {
  const { resolveDocumentInstance, createDocumentInstance, editDocumentAsSent } = await import("../documents/service.js");
  const { createDocumentTemplate, readDocumentInstance } = await import("../documents/storage.js");
  const { doc, node } = await templateWith("fm.line_items@4", undefined, { scope_items: { type: "list", items: { type: "pricebook_line" } }, pricing_adjustments: { type: "list" } });
  doc.computed = { subtotal_cents: "sum(params.scope_items[].amount_cents)", adjustments_cents: "sum(params.pricing_rows[].amount_cents)", total_cents: "computed.subtotal_cents + computed.adjustments_cents" };
  const template: any = await createDocumentTemplate(ctx.orgId, { name: "Typed lines", document_type: "generic", definition: doc } as any, ctx);
  const project = await (await import("./helpers/project-contacts.js")).upsertProjectWithContacts(ctx.orgId, { id: "project_widget_lines", data: { title: "Lines", contacts: [{ name: "Dana", primary: true }] } });
  const { document }: any = await createDocumentInstance(ctx.orgId, String(project.id), { document_type: "generic", template_id: template.id, params: { scope_items: [{ id: "a", name: "Ridge vent", quantity: 2, unit: "ft", unit_price: 10 }, { id: "b", name: "Cleanup", quantity: 1, unit_price: 100 }] } } as any, ctx);
  const customer: any = await resolveDocumentInstance(ctx.orgId, document);
  assert.doesNotMatch(text(customer.widget_data[node]), /binding|scope_items/, "the customer's page says nothing about where values are");
  assert.match(text(customer.widget_data[node]), /\$120\.00/);
  const traced: any = await resolveDocumentInstance(ctx.orgId, document, { trace: true });
  assert.match(text(traced.widget_data[node]), /"kind":"input"[^}]*params\.scope_items\.0\.quantity/);
  const written: any = await editDocumentAsSent(ctx.orgId, String(document.id), { writes: [{ path: "params.scope_items.0.quantity", text: "5 ft" }] } as any, ctx);
  assert.equal((await readDocumentInstance(ctx.orgId, String(document.id)) as any).params.scope_items[0].quantity, 5);
  assert.match(text(written.resolved.widget_data[node]), /\$150\.00/, "the total follows");
});

test("a template keeps the version of a widget it was made with, and another company cannot use it", async () => {
  const { resolveDocumentInstance } = await import("../documents/service.js");
  const { saveWidgetDraft, publishWidgetDraft, widgetDefinition } = await import("../documents/widgets/library.js");
  const saved = await saveWidgetDraft(ctx, simple()), first = await publishWidgetDraft(ctx, saved.id);
  const { doc, node } = await templateWith(`${first.id}@${first.version}`, undefined, { crew_notes: { type: "text", label: "Notes" } });
  const draw = async (definition: unknown, org = ctx.orgId) => ((await resolveDocumentInstance(org, { document_type: "generic", params: { crew_notes: "Use the side gate" } } as any, { target: "static", definition, overrides: [] } as any)) as any).widget_data[node];
  const made = await draw(doc);
  assert.match(text(made), /Use the side gate/);
  await saveWidgetDraft(ctx, simple({ code: "return { view: ui.text('Version two: ' + inputs.notes), outputs: {} };" }), first.id);
  assert.deepEqual(await draw(doc), made, "a draft changes nothing that is placed");
  const second = await publishWidgetDraft(ctx, first.id);
  assert.equal(second.version, first.version + 1);
  assert.deepEqual(await draw(doc), made, "nor does a new version");
  assert.match(text(await draw(JSON.parse(JSON.stringify(doc).replace(`${first.id}@${first.version}`, `${first.id}@${second.version}`)))), /Version two/, "until the template is moved to it");
  assert.equal(await widgetDefinition(other.orgId, first.id, 1), null, "another company has no such widget");
  assert.equal(await draw(doc, other.orgId), null);
});

test("asked for financing, the assistant places the Financing block and knows whether it is switched on", async () => {
  const { createDocumentTemplate } = await import("../documents/storage.js");
  const { documentTemplateEditingTools: tools, TEMPLATE_EDIT_SUBJECT } = await import("../documents/template-assistant.js");
  const { documentWidgetInstructions } = await import("../documents/widget-assistant.js");
  assert.match(documentWidgetInstructions, /Financing is doc\.financing/);
  assert.match(documentWidgetInstructions, /Never write financing text/);
  const { doc, body } = await templateWith("fm.line_items@1", undefined, { scope_items: { type: "list", items: { type: "pricebook_line" } } });
  const template: any = await createDocumentTemplate(ctx.orgId, { name: "Financing test proposal", document_type: "proposal", definition: doc } as any, ctx);
  const state: any = { ctx, orgId: ctx.orgId, renders: [], pending_renders: [], changeLog: [], scratch: { threadSubjectId: `${TEMPLATE_EDIT_SUBJECT}${template.id}` }, settings: {}, input: {} };
  const run = async (name: string, input: Record<string, unknown> = {}): Promise<any> => await (tools.find((tool) => tool.name === name) as any).execute(state, input);
  const financing = async () => (await run("document_widgets_list")).built_in.find((row: any) => row.widget === "doc.financing@1");
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(ctx.orgId, { "financing.offers": false, "financing.documents": false });
  assert.match((await financing()).off, /Financing on Documents/, "while it is off the assistant is told why it draws nothing");
  await saveCapabilityValues(ctx.orgId, { "financing.offers": true, "financing.documents": true });
  assert.equal((await financing()).off, undefined);
  const placed = await run("document_widget_place", { widget: "doc.financing", inside: body });
  assert.equal(placed.ok, true, text(placed));
  assert.equal(placed.widget, "doc.financing@1");
  await saveCapabilityValues(ctx.orgId, { "financing.offers": false, "financing.documents": false });
});

test("the assistant builds a widget, looks at it, places it, and opens it for the person", async () => {
  const drafts = await import("../documents/template-drafts.js");
  const { createDocumentTemplate } = await import("../documents/storage.js");
  const { documentTemplateEditingTools: tools, TEMPLATE_EDIT_SUBJECT } = await import("../documents/template-assistant.js");
  const { doc, body } = await templateWith("fm.line_items@1", undefined, { scope_items: { type: "list", items: { type: "pricebook_line" } } });
  const template: any = await createDocumentTemplate(ctx.orgId, { name: "Widget test proposal", document_type: "proposal", definition: doc } as any, ctx);
  const id = String(template.id), subject = `${TEMPLATE_EDIT_SUBJECT}${id}`;
  const state: any = { ctx, orgId: ctx.orgId, renders: [], pending_renders: [], changeLog: [], scratch: { threadSubjectId: subject }, settings: {}, input: {} };
  const run = async (name: string, input: Record<string, unknown> = {}, as = state): Promise<any> => await (tools.find((tool) => tool.name === name) as any).execute(as, input);

  const guide = await run("document_widget_read");
  assert.match(guide.guide, /pricing\.total/);
  const made = await run("document_widget_write", { definition: JSON.stringify(guide.example) });
  assert.equal(made.ok, true, text(made));
  const refused = await run("document_widget_write", { widget: made.widget, changes: JSON.stringify({ code: "return { view: ui.text(inputs.missing.name), outputs: {} };" }) });
  assert.equal(refused.ok, false);
  assert.match(text(refused.errors), /An ordinary house/, "it says which situation failed");

  const placed = await run("document_widget_place", { widget: made.widget, inside: body, look: "cards", settings: { heading: "The roof" } });
  assert.equal(placed.ok, true, text(placed));
  assert.equal(placed.widget, `${made.widget}@1`, "placing it publishes it");
  assert.match(text(placed.needs), /Roof areas/, "it says what the template does not have");
  assert.deepEqual(state.renders.at(-1), { type: "agentic_widget", widget: "template", open: true, set: { view: "settings", node: placed.node_id } });
  const asked = await run("document_widget_place", { node_id: placed.node_id, ask: true });
  assert.equal(asked.needs, undefined);
  const { definition } = await drafts.readTemplateForEditing(ctx.orgId, id);
  assert.deepEqual((definition.params as any).roof_areas, { type: "list", label: "Roof areas" });
  assert.doesNotMatch(text(definition), /Main roof|Whole roof/, "no sample is written into the template");

  // Changing it later: the placed one stays as it is until it is updated.
  await run("document_widget_write", { widget: made.widget, changes: JSON.stringify({ title: "Roof sections" }) });
  assert.equal((await run("document_widget_place", { node_id: placed.node_id, settings: { heading: null } })).widget, `${made.widget}@1`);
  assert.equal((await run("document_widget_place", { node_id: placed.node_id, update: true })).widget, `${made.widget}@2`);

  // A copy of FirstMate's line items is the company's own.
  const copied = await run("document_widget_write", { copy_of: "fm.line_items" });
  assert.match(copied.widget, /^org\./, text(copied));
  assert.match((await run("document_widget_write", { copy_of: "doc.signature" })).errors[0], /built in/);
  const listed = await run("document_widgets_list");
  assert.ok(listed.widgets.some((row: any) => row.widget === "fm.line_items@4") && listed.widgets.some((row: any) => row.title === "Roof sections"));

  assert.equal((await run("document_widget_open", { node_id: placed.node_id, view: "full" })).ok, false, "this one has no full view");
  const { FMDocModel } = await import("../documents/schemas.js");
  const lineNode = (FMDocModel.widgetRefs(definition) as any[]).find((ref) => ref.id === "fm.line_items").node_id;
  assert.equal((await run("document_widget_open", { node_id: lineNode, view: "full", sample: "large", count: 12 })).ok, true);
  assert.equal(state.renders.at(-1).set.view, "full");
  assert.equal((await run("document_widget_open", { node_id: lineNode }, { ...state, scratch: {} })).ok, false, "with no template open there is nothing to show");
  const denied = { ...state, settings: { allow_actions: false } };
  assert.equal((tools.find((tool) => tool.name === "document_widget_write") as any).gate(denied), "Assistant actions are disabled.");

  if (process.env.CHROME_PATH) {
    const seen = await run("document_widget_view", { widget: made.widget });
    assert.equal(seen.model_images?.length, 2, text({ ...seen, model_images: undefined }));
    assert.deepEqual(seen.shown.filter((shot: any) => shot.to_fix), [], "nothing sticks out of the example");
    // A bar of a guessed width goes past the edge, and the assistant is told; one that fills its row never does.
    const bars = async (bar: string) => {
      const widget = await run("document_widget_write", { ...(wide ? { widget: wide } : { copy_of: made.widget }), changes: JSON.stringify({ code: `return { view: ui.stack([ui.row([ui.text('Cleanup and walkthrough', { width: 140 }), ${bar}])]), outputs: { total_squares: 1 } };` }) });
      assert.equal(widget.ok, true, text(widget));
      wide = widget.widget;
      return (await run("document_widget_view", { widget: wide, shots: [{}] })).shown[0].to_fix;
    };
    let wide = "";
    assert.match(text(await bars("ui.bar(0.5, { width: 400 })")), /past the widget's right edge near .*Cleanup/);
    assert.equal(await bars("ui.bar(0.4, { grow: true, start: 0.6 })"), undefined);
    const page = await run("document_template_view");
    assert.ok(page.model_images?.length, text({ ...page, model_images: undefined }));
    if (process.env.WIDGET_SHOTS) for (const [index, image] of [...seen.model_images, ...page.model_images].entries()) {
      const data = /base64,(.+)$/.exec(String(image.url || image.image_url || image.data_url || image))?.[1];
      if (data) await writeFile(path.join(process.env.WIDGET_SHOTS, `assistant-${index}.png`), Buffer.from(data, "base64"));
      else console.log(Object.keys(image));
    }
  }
});

test("an item the assistant adds without a neighbour goes between blocks of the text, money under the payments, never in a header", async () => {
  const { placeInText } = await import("../documents/widget-assistant.js");
  const definition: any = JSON.parse(await readFile(new URL("../config-library/snapshot/document_template/tpl_change_order_default.json", import.meta.url), "utf8")).data.definition, page = definition.pages[0], body = page.children[0];
  page.children.unshift({ id: "nd_head", type: "frame", name: "Header", props: { page_region: "header", flow: { direction: "column" } }, children: [] });
  const note = body.children.findIndex((node: any) => /do not change/.test(JSON.stringify(node))), signing = body.children.findIndex((node: any) => /doc\.signature/.test(JSON.stringify(node)));
  for (const asked of [{ page_id: page.id, index: 2 }, { parent_id: "nd_head", index: 0 }, { parent_id: body.id, index: body.children.length }]) assert.deepEqual(placeInText(definition, "doc.financing", asked, false), { parent_id: body.id, index: note + 1 }, JSON.stringify(asked));
  const other = placeInText(definition, "doc.image_gallery", { page_id: page.id, index: 0 }, false); assert.equal(other.parent_id, body.id); assert.ok(other.index < signing && other.index > note);
  const named = { parent_id: body.id, index: 3 }; assert.deepEqual(placeInText(definition, "doc.financing", named, true), named, "a named neighbour is kept");
  // A design with nothing that flows keeps its own places.
  assert.deepEqual(placeInText({ pages: [{ id: "pg", children: [] }] } as any, "doc.financing", { page_id: "pg", index: 0 }, false), { page_id: "pg", index: 0 });
});
