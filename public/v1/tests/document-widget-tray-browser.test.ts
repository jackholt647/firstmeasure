// The template editor's live previews, settings tray and full view (docs/architecture/document-widgets.md) in Chrome:
// the real editor with the real library templates, and custom widgets drawn by the real sandbox behind stub routes.
// Screenshots go to WIDGET_TRAY_SHOTS when it is set.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test, { after } from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { FMDocModel } from "../documents/schemas.js";
import { documentWidgetDefinitionSchema, type DocumentWidgetDefinition } from "../documents/widgets/definition.js";
import { previewMany } from "../documents/widgets/samples.js";
import lineItems from "./fixtures/document-widgets/line_items.js";
import paymentSchedule from "./fixtures/document-widgets/payment_schedule.js";

const SHOTS = process.env.WIDGET_TRAY_SHOTS || "";
const PUBLIC = new URL("../../", import.meta.url);
const ORIGIN = "http://fm.test";
const FILES = ["doc-model/firstmate-doc-model.js", "doc-widgets/firstmate-doc-widgets.js", "doc-renderer/firstmate-doc-renderer.js", "doc-markdown/firstmate-markdown.js",
  "doc-editor/firstmate-doc-editor.js", "doc-widgets/widget-previews.js", "doc-editor/sample-previews.js", "doc-editor/widget-tray.js", "visual-editor/firstmate-visual-editor.js", "apps/documents/template-editor.js"];
const TYPES: Record<string, string> = { css: "text/css", js: "text/javascript", jpg: "image/jpeg", png: "image/png", webp: "image/webp", svg: "image/svg+xml" };
const definitions = new Map<string, DocumentWidgetDefinition>();
for (const file of await readdir(new URL("../config-library/snapshot/document_widget/", import.meta.url))) {
  const entry = JSON.parse(await readFile(new URL(`../config-library/snapshot/document_widget/${file}`, import.meta.url), "utf8")).data;
  definitions.set(`fm.${file.replace(/-(\d+)\.json$/, "@$1")}`, documentWidgetDefinitionSchema.parse(entry));
}
const shown = (definition: DocumentWidgetDefinition) => ({ ...definition, code: undefined });
const widgets = [...new Set([...definitions.keys()].map((ref) => ref.split("@")[0]!))].map((id) => {
  const versions = [...definitions.keys()].filter((ref) => ref.startsWith(`${id}@`)).map((ref) => Number(ref.split("@")[1])).sort((a, b) => a - b), version = versions.at(-1)!, definition = definitions.get(`${id}@${version}`)!;
  return { id, version, versions, title: definition.title, category: definition.category, icon: definition.icon, description: definition.description, source: "library", custom: true, definition: shown(definition) };
});

let browser: Browser | null = null;
after(async () => { await browser?.close(); });
const catalog = { types: [{ id: "proposal", label: "Proposal" }], themes: [{ id: "thm_clean", ...JSON.parse(await readFile(new URL("../config-library/snapshot/document_theme/thm_clean.json", import.meta.url), "utf8")).data }], fonts: [], widgets: [["doc.logo", "Logo"], ["doc.signature", "Signature"], ["doc.payment_schedule", "Payment schedule"], ["doc.pay_now", "Amount due"], ["doc.photo_grid", "Photos"]].map(([id, title]) => ({ id, widget_id: id, version: 1, title })),
  capabilities: { "documents.templates_studio": true, "documents.designer_profile": true, "documents.advanced_definition_editing": true, "documents.agent": true, "documents.esign": true, "documents.payments": true } };

export async function libraryTemplate(id: string) {
  return JSON.parse(await readFile(new URL(`../config-library/snapshot/document_template/${id}.json`, import.meta.url), "utf8")).data.definition;
}
async function open(definition: unknown, run: (page: Page, shot: (name: string) => Promise<unknown>) => Promise<void>, viewport = { width: 1280, height: 900 }) {
  browser ||= await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  page.setDefaultTimeout(6000);
  page.on("console", (message) => { if (/template-editor|doc-editor/.test(message.text())) errors.push(message.text()); });
  await page.exposeFunction("__draw", async (items: any[]) => ({ results: (await Promise.all([...new Set(items.map((item) => item.ref))].map((ref) => previewMany(definitions.get(ref)!, items.filter((item) => item.ref === ref))))).flat(), definitions: Object.fromEntries(items.filter((item) => definitions.has(item.ref)).map((item) => [item.ref, shown(definitions.get(item.ref)!)])) }));
  await page.route("**/*", async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== ORIGIN) return SHOTS && origin.includes("cdnjs") ? route.continue() : route.abort();
    if (pathname !== "/") return readFile(new URL(`.${pathname}`, PUBLIC)).then((body) => route.fulfill({ contentType: TYPES[pathname.split(".").pop()!] || "text/plain", body }), () => route.fulfill({ status: 404, body: "" }));
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">${SHOTS ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">' : ""}<link rel="stylesheet" href="/libraries/apps/documents/documents.css"><style>html,body{margin:0;height:100%;font-family:system-ui,Segoe UI,sans-serif;background:#f2f4f7;--primary:#b42318}#host{position:fixed;inset:12px;display:flex;flex-direction:column}#host>*{flex:1;min-height:0}</style><div id="host"></div>${FILES.map((file) => `<script src="/libraries/${file}"></script>`).join("")}` });
  });
  await page.addInitScript("window.__name = (fn) => fn");
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(([definition, catalog, widgets]: any[]) => {
    const w = window as any, copy = (value: any) => JSON.parse(JSON.stringify(value));
    const server = w.__server = { template: { id: "tpl_1", name: "Proposal", document_type: "proposal", status: "active", current_version: 3, revision: 1, department_ids: [] }, definition, saves: [] as any[] };
    const editing = () => ({ ok: true, template: copy(server.template), definition: copy(server.definition), has_draft: false, revision: server.template.revision, department_context: { show_selector: false, departments: [] } });
    w.__APP = { userOrgId: "org_1", orgName: "Sample Roofing" };
    w.Portal = { capabilities: { current: () => ({ effective_by_key: catalog.capabilities }), value: (_: string, fallback: unknown) => fallback }, ui: { showToast() {} } };
    w.__drawn = [];
    w.DocumentsAPI = {
      catalog: { get: async () => catalog }, themes: { list: async () => ({ themes: [] }) }, tags: { list: async () => ({ tags: [] }) }, folders: { list: async () => ({ folders: [] }) },
      widgets: { list: async () => ({ widgets, organization: { name: "Sample Roofing", logo_url: "" } }), previews: async (_: string, items: any[]) => { w.__drawn.push(...items.map((item) => item.key)); return w.__draw(copy(items)); }, priceBookLines: async () => ({ piece: "roof_replacement", pieces: [{ id: "roof_replacement", title: "Roof replacement" }], measurements: [{ key: "eavesLf", label: "Eaves", unit: "ft", value: 140 }], can_edit: w.__canEdit !== false, lines: [{ item_id: "item_drip", name: "Drip edge", formula: w.__rule || "eaves × 1.05", quantity: 147, unit: "ft", unit_price_cents: 250, amount_cents: 36750 }], total_cents: 36750 }) },
      templates: { editing: async () => editing(), saveDraft: async (_: string, __: string, body: any) => { server.saves.push(copy(body)); server.definition = copy(body.definition); server.template.revision += 1; return editing(); } }
    };
    w.FirstMatePricebook = { open: (options: any) => { w.__opened = options; }, flush: async () => { w.__rule = "eaves × 1.1"; } };
    w.handle = w.FirstMateTemplateEditor.mountEditor(document.querySelector("#host"), { orgId: "org_1", templateId: "tpl_1" });
  }, [definition, catalog, widgets]);
  await page.locator(".fmdoc-page").first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(400);
  try { await run(page, (name) => SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve()); } catch (error) { if (errors.length) console.error(errors.join("\n")); if (SHOTS) await page.screenshot({ path: `${SHOTS}/failed.png` }); throw error; } finally { await page.close(); }
  assert.deepEqual(errors, []);
}
const trayTitle = (page: Page) => page.locator(".fmde-tray .fmde-tray-title").last().innerText();
const pageLeft = (page: Page) => page.locator(".fmdoc-page").first().evaluate((el) => Math.round(el.getBoundingClientRect().left));

const texts = (page: Page) => page.evaluate(() => [...document.querySelectorAll(".fmde-canvas .fmdoc-page")].filter((el) => (el as HTMLElement).offsetParent).map((el) => (el as HTMLElement).innerText).join("\n"));
const badText = (words: string) => words.match(/\{\{[^}]*\}\}|\b[a-z]+_[a-z_]+\b|double-click|nothing here|not loaded|no data/i)?.[0] || "";

test("every preview control is followed as it moves: the same frame, no request, nothing lost, nothing saved", async () => {
  for (const name of ["tpl_instant_roofing_options", "tpl_instant_roofing_twopage"]) await open(await libraryTemplate(name), async (page) => {
    const lines = page.locator(".fmde-canvas :is([data-node-type=widget],[data-node-type=repeater])").filter({ hasText: "Tear off" }).first();
    await lines.scrollIntoViewIfNeeded(); await lines.click({ position: { x: 60, y: 60 } });
    await page.locator(".fmde-tray input[type=range]").waitFor(); await page.waitForTimeout(3500);
    const result = await page.evaluate(async () => {
      const w = window as any, stage = document.querySelector(".fmde-stage") as HTMLElement, canvas = document.querySelector(".fmde-canvas") as HTMLElement, range = document.querySelector(".fmde-tray input[type=range]") as HTMLInputElement, body = document.querySelector(".fmde-tray-body");
      const asked = w.__drawn.length, before = JSON.stringify(w.handle.editor?.getDocument?.() || w.__server.definition), seen: any[] = [], frame = () => new Promise(requestAnimationFrame), settled = () => new Promise((done) => setTimeout(done, 0));
      const top = canvas.scrollTop, sums = new Set<string>();
      for (const count of [8, 9, 12, 18, 26, 34, 40, 33, 21, 11, 5, 3, 7]) {
        range.value = String(count); range.dispatchEvent(new Event("input", { bubbles: true }));
        const t0 = performance.now(); let frames = 0, last = stage.textContent;
        while (frames < 3 && stage.textContent === last) { await frame(); await settled(); frames++; }
        const item = [...stage.querySelectorAll(".fmde-doc-object-chrome,.fmde-tray-mark")].filter((el) => (el as HTMLElement).offsetParent).length;
        const total = /Project total\s*(\$[\d,.]+)/i.exec(stage.innerText)?.[1] || ""; sums.add(total);
        seen.push({ count, frames, ms: Math.round(performance.now() - t0), outlined: item, tray: document.querySelector(".fmde-tray-body") === body && range.isConnected, scroll: Math.abs(canvas.scrollTop - top), total });
      }
      return { seen, requests: w.__drawn.length - asked, saves: w.__server.saves.length, same: before === JSON.stringify(w.handle.editor?.getDocument?.() || w.__server.definition), head: document.body.innerText.match(/Published v\d|Draft/)?.[0] };
    });
    if (process.env.SLIDER_TIMES) console.log(name, JSON.stringify(result));
    assert.equal(result.requests, 0, "nothing is fetched while dragging");
    for (const step of result.seen) { assert.ok(step.frames <= 2, `${name}: ${JSON.stringify(step)}`); assert.ok(step.tray, "the tray is not drawn again"); assert.ok(step.outlined >= 1, `selected at ${step.count}`); }
    // Every chip, and the look, then a wait long enough for a draft to be saved if anything had changed.
    const follows = (selector: string, at: number) => page.evaluate(async ([selector, at]) => {
      const stage = document.querySelector(".fmde-stage") as HTMLElement, was = stage.innerHTML, button = document.querySelectorAll(selector as string)[at as number] as HTMLElement; button.click();
      let frames = 0; while (frames < 6 && stage.innerHTML === was) { await new Promise(requestAnimationFrame); await new Promise((done) => setTimeout(done, 0)); frames++; } return frames;
    }, [selector, at]);
    for (let at = (await page.locator(".fmde-tray-chip").count()) - 1; at >= 0; at--) { assert.ok(await follows(".fmde-tray-chip", at) <= 2, `situation ${at}`); await page.waitForTimeout(60); }
    await page.waitForTimeout(2500);
    assert.equal(await page.evaluate(() => (window as any).__server.saves.length), 0, "a preview is never a change"); assert.ok(result.same);
    assert.match(String(result.head), /Published/);
    // A look is a change to the template, and is drawn as fast.
    if (name.endsWith("options")) assert.ok(await follows(".fmde-tray-look", 1) <= 2, "a look");
  });
});

test("the tray opens on an item, changes in place and stays until it is closed", async () => {
  await open(await libraryTemplate("tpl_instant_roofing_twopage"), async (page, shot) => {
    assert.equal(await page.locator(".fmde-rail-tab:visible").count(), 0, "there are no tabs");
    assert.equal(await page.locator(".fmde-tray:visible").count(), 0, "and nothing on the right");
    assert.equal(badText(await texts(page)), "");
    await shot("1-closed");
    await page.getByText("Architectural shingles").first().click();
    await page.locator(".fmde-tray").waitFor();
    await page.waitForTimeout(500);
    await shot("2-lines");
    const left = await pageLeft(page), lines = await trayTitle(page);
    console.log("lines:", lines);
    const rows = () => page.locator(".fmdoc-repeater").filter({ hasText: "Tear off" }).first().locator(":scope > *").count();
    const before = await rows();
    const range = page.locator(".fmde-tray-range input").first();
    await range.evaluate((el: HTMLInputElement) => { el.value = el.max; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); });
    await page.waitForTimeout(500);
    await shot("3-lines-many");
    console.log("rows", before, await rows());
    await range.evaluate((el: HTMLInputElement) => { el.value = el.min; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); });
    await page.waitForTimeout(300);
    await shot("4-lines-few");
    for (const [name, words] of [["signature", "Customer approval"], ["amount", "Amount due"], ["payments", "When you sign"]]) {
      const item = page.locator(".fmde-canvas").getByText(words!, { exact: false }).first();
      await item.scrollIntoViewIfNeeded(); await item.click(); await page.waitForTimeout(400);
      console.log(name, await trayTitle(page), await pageLeft(page) - left);
      await shot(`5-${name}`);
      // Short labels only: no explanation, nothing about the assistant, Remove with the other seldom used ones.
      const tray = page.locator(".fmde-tray:visible .fmde-tray-body").last();
      assert.equal(await tray.locator("p:visible, ol, .fmde-tray-btn:visible:has-text(\"assistant\")").count(), 0, `${name}: no paragraphs`);
      assert.equal(await tray.getByText("Where it comes from").count(), 0);
      const remove = tray.locator(".fmde-tray-btn.danger");
      assert.equal(await remove.count() ? await remove.isVisible() : false, false, `${name}: Remove is put away`);
      if (process.env.TRAY_LOG && name === "signature") console.log(await page.locator(".fmde-tray-look-pic").first().innerHTML());
    }
    assert.equal(await trayTitle(page).then((words) => /pay now/i.test(words)), false);
    // What an info button says, by keyboard and by tap.
    const info = page.locator(".fmde-tray:visible .fmde-tray-sample .fmde-tip").last(), card = page.locator(".fmde-tipcard");
    await page.locator(".fmde-tray-x").last().focus(); for (let at = 0; at < 4 && !(await info.evaluate((el) => el === document.activeElement)); at++) await page.keyboard.press("Tab");
    assert.ok(await info.evaluate((el) => el === document.activeElement), "reached with Tab");
    assert.match(await card.innerText(), /Only changes what you see/);
    await page.keyboard.press("Escape"); assert.equal(await card.count(), 0); assert.ok(await page.locator(".fmde-tray").isVisible(), "Escape closed the words, not the tray");
    await info.dispatchEvent("click"); assert.equal(await card.count(), 1, "a tap opens it");
    await info.dispatchEvent("click"); assert.equal(await card.count(), 0, "and closes it");
    const title = await trayTitle(page);
    await page.locator(".fmde-canvas").locator(".fmdoc-text:visible").first().click(); await page.waitForTimeout(200);
    assert.equal(await trayTitle(page), title, "words leave it as it is");
    const logo = page.locator(".fmde-canvas .fmdoc-image:visible").first(); await logo.scrollIntoViewIfNeeded(); await logo.click(); await page.waitForTimeout(400);
    console.log("logo", await trayTitle(page)); await shot("6-logo");
    await page.locator(".fmde-tray-x").last().click(); await page.waitForTimeout(400);
    assert.equal(await page.locator(".fmde-tray:visible").count(), 0);
    await page.locator(".fmde-open-panel-btn").click(); await page.waitForTimeout(400); await shot("7-settings");
    await page.locator("[data-open-program]").click(); await page.waitForTimeout(600); await shot("8-program");
    assert.equal(await page.evaluate(() => (window as any).__server.saves.length), 0, "looking changed nothing");
    // Signing goes by the document's own record of the signature: the switch shows it and writes it.
    const back = page.locator(".fmde-full-back:visible"); if (await back.count()) await back.first().click();
    const sign = page.locator(".fmde-canvas").getByText("Customer approval", { exact: false }).first(); await sign.scrollIntoViewIfNeeded(); await sign.click(); await page.waitForTimeout(400);
    const must = page.locator('.fmde-tray:visible [data-tray-field="required"] .fmde-toggle');
    const key = await page.evaluate(() => Object.entries((window as any).__server.definition.outputs).find(([, def]: any) => def.type === "signature")![0]);
    const recorded = () => page.evaluate((name) => (window as any).__server.definition.outputs[name].required === true, key);
    assert.equal(await must.getAttribute("aria-pressed"), String(await recorded()));
    const was = await recorded(); await must.click(); await page.waitForTimeout(2500);
    assert.equal(await recorded(), !was, "the document's record changed");
  });
});

/** The example proposal's shape: library widgets that share the document's own lines. */
function widgetTemplate() {
  const doc = FMDocModel.createDocument({ metadata: { document_type: "proposal" } }) as any;
  doc.params = { scope_items: { type: "list", label: "Lines" }, payment_schedule: { type: "payment_schedule", label: "Payments", default: [{ id: "deposit", label: "Deposit", percent: 40, payment_kind: "deposit", due_rule: "on_signature" }, { id: "final", label: "Final payment", percent: 60, payment_kind: "final", due_rule: "project_completion" }] } };
  doc.computed = { subtotal_cents: "sum(params.scope_items[].amount_cents)", total_cents: "computed.subtotal_cents" };
  const flow = { x: 0, y: 0, w: 516, h: "auto", rotation: 0, z: 0, layout: "flow", constraints: { h: "stretch", v: "top" } };
  const body = FMDocModel.createNode("frame", { name: "Body", frame: { ...flow, x: 48, y: 72, h: 660 }, props: { background: null, clip: false, flow: { direction: "column", gap: 14, padding: [0, 0, 0, 0], align: "stretch", wrap: false }, overflow: "paginate", page_region: "body", chain: { id: "body", index: 0 } } }) as any;
  body.children = [FMDocModel.createNode("text", { anchor: "flow", frame: flow, props: { blocks: [{ id: "b1", type: "paragraph", style_ref: "h1", runs: [{ text: "Roof proposal" }] }] } }),
    FMDocModel.createNode("widget", { id: "nd_lines", anchor: "flow", frame: flow, props: { widget: "fm.line_items@1", config: {} } }), FMDocModel.createNode("widget", { id: "nd_pays", anchor: "flow", frame: flow, props: { widget: "fm.payment_schedule@1", config: {} } })];
  doc.pages[0].children = [body];
  return doc;
}
test("a library widget: samples, looks and the full view", async () => {
  await open(widgetTemplate(), async (page, shot) => {
    const drawn = () => page.locator('.fmde-canvas [data-node-id="nd_lines"]').first().innerText();
    await shot("w1");
    assert.equal(badText(await texts(page)), "");
    const at = (await page.locator('.fmde-canvas [data-node-id="nd_lines"]').first().boundingBox())!; await page.mouse.click(at.x + 60, at.y + 60);
    await page.locator(".fmde-tray").waitFor(); await page.waitForTimeout(1200); await shot("w2-tray");
    const first = await drawn();
    for (const chip of await page.locator("[data-tray-sample]").all()) { await chip.click(); await page.waitForTimeout(700); await shot("w3-" + await chip.getAttribute("data-tray-sample")); }
    assert.notEqual(await drawn(), first, "another sample shows other lines");
    // A theme colour's name shows as the colour the document gives it, not as a stand-in.
    await page.locator(".fmde-tray summary, .fmde-tray button", { hasText: "More settings" }).first().click();
    await page.locator(".fmde-tray .fmde-color-text").first().evaluate((input: HTMLInputElement) => { input.value = "primary"; input.dispatchEvent(new Event("change", { bubbles: true })); });
    await page.waitForTimeout(700);
    const [swatch, brand] = await page.evaluate(() => {
      const probe = document.querySelector(".fmde-canvas .fmdoc-page")!.appendChild(document.createElement("span"));
      probe.style.color = "var(--fm-primary)";
      const rgb = getComputedStyle(probe).color.match(/\d+/g)!.slice(0, 3).map((part) => Number(part).toString(16).padStart(2, "0")).join("");
      probe.remove();
      return [(document.querySelector(".fmde-tray .fmde-color-swatch") as HTMLInputElement).value, `#${rgb}`];
    });
    assert.equal(swatch, brand);
    await page.locator("[data-tray-look]").nth(1).click(); await page.waitForTimeout(900); await shot("w4-look");
    const open = page.locator(".fmde-tray .fmde-tray-btn.wide").first();
    if (await open.count()) { await open.click(); await page.waitForTimeout(1200); await shot("w5-full");
      assert.equal(await page.locator(".fmde-full ol, .fmde-full p:visible").count(), 0, "no paragraphs in the full view");
      // A rule is changed in the price book: what that means is said first, and the new result shows on the way back.
      // The rows listed are the ones drawn, however many were asked for.
      const asked = Number(await page.locator(".fmde-full input[type=range]").first().inputValue()), listed = await page.locator(".fmde-full-source tbody tr").count();
      assert.equal(listed, Math.min(asked, 8)); if (asked > 8) assert.ok(await page.getByText(`and ${asked - 8} more`).isVisible());
      // However little room the column has, a rule reads as words, never one letter under another.
      await page.setViewportSize({ width: 900, height: 900 }); await page.waitForTimeout(500);
      assert.ok(await page.locator(".fmde-full-rule > span").first().evaluate((el) => el.getBoundingClientRect().width >= 60), "the rule keeps its words whole");
      await page.setViewportSize({ width: 1280, height: 900 }); await page.waitForTimeout(500);
      await page.locator("[data-rule-item]").click();
      assert.match(await page.locator(".fmde-full-rule").innerText(), /every proposal and materials list/);
      await shot("w5-rule"); assert.equal(await page.evaluate(() => !!(window as any).__opened), false, "not opened yet");
      await page.locator(".fmde-full-rule button", { hasText: "Open price book" }).click();
      assert.deepEqual(await page.evaluate(() => [(window as any).__opened.itemId, (window as any).__opened.quantityRule]), ["item_drip", true]);
      await page.evaluate(() => (window as any).__opened.onClose()); await page.waitForTimeout(400);
      assert.match(await page.locator(".fmde-full-rule").innerText(), /eaves × 1.1/); assert.ok(await page.locator(".fmde-full").isVisible(), "the full view stayed");
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-rule-item")), "item_drip");
      // The assistant changed it, for someone who may not: the rule shows, the button does not.
      await page.evaluate(() => { (window as any).__rule = "eaves × 1.2"; (window as any).__canEdit = false; window.dispatchEvent(new CustomEvent("fm:agentic-flow:reply")); }); await page.waitForTimeout(400);
      assert.ok(await page.getByText("eaves × 1.2").isVisible()); assert.equal(await page.locator("[data-rule-item]").count(), 0);
      await page.locator(".fmde-full-back").click(); await page.waitForTimeout(300); await shot("w6-back"); }
  });
});

const SAFE = ["tpl_change_order_default", "tpl_checklist_default", "tpl_instant_roofing_detailed", "tpl_instant_roofing_gutters", "tpl_instant_roofing_onepage", "tpl_instant_roofing_options", "tpl_instant_roofing_package", "tpl_instant_roofing_quick", "tpl_instant_roofing_twopage", "tpl_invoice_default", "tpl_kitchen_estimate", "tpl_kitchen_selections", "tpl_money_report_default", "tpl_operations_proposal_v1", "tpl_operations_scope_v1", "tpl_payment_receipt_default", "tpl_payroll_report_default", "tpl_purchase_order_default", "tpl_roofing_completion_certificate", "tpl_roofing_paper_upload", "tpl_same_day_service_authorization", "tpl_shopping_list_default", "tpl_work_order_default"];
test("every library template shows a whole document: no empty box, no code and no key", async () => {
  const problems: string[] = [];
  for (const id of SAFE) await open(await libraryTemplate(id), async (page) => {
    for (const mode of ["Doc", "Visual", "Preview"]) {
      if (mode !== "Doc") { await page.locator(".fmde-modebtn", { hasText: mode }).click(); await page.waitForTimeout(350); }
      const bad = badText(await texts(page));
      const boxes = await page.evaluate(() => [...document.querySelectorAll(".fmde-canvas .fmdoc-placeholder,.fmde-canvas .fmdoc-image-frame--empty,.fmde-canvas .fmdoc-widget-placeholder,.fmde-canvas .fmdoc-widget:empty,.fmde-canvas .fmdoc-widget-unknown")].filter((el) => (el as HTMLElement).offsetParent && !el.closest(".thumb")).map((el) => `${el.className}: ${(el as HTMLElement).innerText}`));
      if (bad || boxes.length) problems.push(`${id} ${mode}: ${bad} ${boxes.join("; ")}`);
      if (SHOTS && mode === "Doc") await page.screenshot({ path: `${SHOTS}/t-${id}.png` });
    }
    assert.equal(await page.evaluate(() => (window as any).__server.saves.length), 0);
  });
  assert.deepEqual(problems, []);
});

test("a heading that keeps what follows is never left alone at the foot of a page", async () => {
  const line = (id: string, text: string, props = {}) => ({ id, type: "text", anchor: "flow", frame: { x: 0, y: 0, w: 0, h: "auto", rotation: 0, z: 0, layout: "flow" }, style: {}, props: { blocks: [{ type: "paragraph", runs: [{ text }] }], ...props } });
  const base = await libraryTemplate("tpl_instant_roofing_onepage");
  let pushed = 0;
  for (let filler = 40; filler < 56; filler += 1) {
    const definition = structuredClone(base), page = definition.pages[0], body = page.children.find((node: any) => node.props?.page_region === "body");
    body.children = [...Array.from({ length: filler }, (_, at) => line(`nd_fill_${at}`, `Line ${at}`)), line("nd_head", "The heading", { keep_next: true }), line("nd_after", "What it heads")];
    definition.pages = [page];
    await open(definition, async (view) => {
      const [head, after, last] = await view.evaluate(() => ["nd_head", "nd_after", "nd_fill_21"].map((id) => { const el = document.querySelector(`.fmde-canvas [data-node-id="${id}"]`)!; return [...document.querySelectorAll(".fmde-canvas .fmdoc-page")].indexOf(el.closest(".fmdoc-page")!); }));
      assert.equal(head, after, `${filler} lines before it`); if (head! > last!) pushed += 1;
    });
  }
  assert.ok(pushed > 0 && pushed < 16, `the page ends somewhere in this range (${pushed})`);
});

test("what stands in for something missing is not shown beside it, and stays in the template", async () => {
  const definition = await libraryTemplate("tpl_instant_roofing_options"), standIn = "!not_empty(org.logo_url)";
  const count = (value: unknown) => JSON.stringify(value).split(standIn).length - 1;
  assert.ok(count(definition) > 0);
  await open(definition, async (page) => {
    const ids = await page.evaluate((when) => { const out: string[] = []; const walk = (node: any) => { if (node?.bind?.if === when) out.push(node.id); (node?.children || []).forEach(walk); }; (window as any).__server.definition.pages.forEach(walk); return out; }, standIn);
    for (const id of ids) assert.equal(await page.locator(`.fmde-canvas [data-node-id="${id}"]:visible`).count(), 0, id);
    const plain = await page.evaluate(() => { const out: string[] = []; const walk = (node: any) => { const runs = node?.props?.blocks?.[0]?.runs; if (node?.type === "text" && !node.bind && runs?.length === 1 && !runs[0].bind && /^[A-Za-z ]{8,}$/.test(runs[0].text || "")) out.push(runs[0].text); (node?.children || []).forEach(walk); }; (window as any).__server.definition.pages.forEach(walk); return out; });
    const words = page.locator(".fmde-canvas").getByText(plain[0]!, { exact: true }).first(); await words.scrollIntoViewIfNeeded(); await words.click(); await page.keyboard.press("End"); await page.keyboard.type(" today");
    await page.waitForFunction(() => / today/.test(JSON.stringify((window as any).__server.definition)), undefined, { timeout: 15000 });
    const saved = await page.evaluate(() => (window as any).__server.definition);
    const typed = JSON.stringify(saved).match(/\{"text":"Your project proposal[^}]*\}?/)![0];
    assert.match(typed, /^\{"text":"Your project proposal today"/, "typed at once after the click, it is one run"); assert.doesNotMatch(typed, /color|transparent/);
    assert.match(JSON.stringify(saved), / today/); assert.equal(count(saved), count(definition), "still in the template");
  });
});

test("a colour picked in the middle of words colours what is typed next and nothing else", async () => {
  await open(await libraryTemplate("tpl_instant_roofing_options"), async (page) => {
    const words = page.locator(".fmde-canvas").getByText("Your project proposal", { exact: true }).first(); await words.click(); await page.keyboard.press("End"); await page.waitForTimeout(200);
    await page.evaluate(() => document.execCommand("foreColor", false, "#ff0000")); await page.keyboard.insertText("x"); await page.waitForTimeout(100);
    const colors = await page.evaluate(() => { const block = document.activeElement!.querySelector(".fmdoc-block")!, out: string[] = []; const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT); while (walk.nextNode()) out.push(getComputedStyle(walk.currentNode.parentElement!).color); return out; });
    assert.ok(colors.every((color) => !/, 0\)$/.test(color)), colors.join(" | "));
  });
});
