// The real template editor on a page of its own, for browser tests: the real library templates, custom widgets drawn by
// the real sandbox, and stub routes for the rest. `open` takes a template and closes the page when the test is done.
// Screenshots go to WIDGET_TRAY_SHOTS when it is set.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { after } from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { documentWidgetDefinitionSchema, type DocumentWidgetDefinition } from "../../documents/widgets/definition.js";
import { previewMany } from "../../documents/widgets/samples.js";

export const SHOTS = process.env.WIDGET_TRAY_SHOTS || "";
const PUBLIC = new URL("../../../", import.meta.url);
const ORIGIN = "http://fm.test";
const FILES = ["doc-model/firstmate-doc-model.js", "doc-widgets/firstmate-doc-widgets.js", "doc-widgets/slide-widgets.js", "doc-renderer/firstmate-doc-renderer.js", "doc-markdown/firstmate-markdown.js",
  "editor-frame/editor-frame.js", "doc-editor/firstmate-doc-editor.js", "doc-widgets/widget-previews.js", "doc-editor/sample-previews.js", "doc-editor/widget-tray.js", "doc-fields/variable-blocks.js", "doc-fields/doc-fields.js", "visuals/find.js", "visuals/library.js", "visuals/picker.js", "visual-editor/firstmate-visual-editor.js", "apps/documents/template-editor.js"];
const TYPES: Record<string, string> = { css: "text/css", js: "text/javascript", jpg: "image/jpeg", png: "image/png", webp: "image/webp", svg: "image/svg+xml" };
export const definitions = new Map<string, DocumentWidgetDefinition>();
for (const file of await readdir(new URL("../../config-library/snapshot/document_widget/", import.meta.url))) {
  const entry = JSON.parse(await readFile(new URL(`../../config-library/snapshot/document_widget/${file}`, import.meta.url), "utf8")).data;
  definitions.set(`fm.${file.replace(/-(\d+)\.json$/, "@$1")}`, documentWidgetDefinitionSchema.parse(entry));
}
export const shown = (definition: DocumentWidgetDefinition) => ({ ...definition, code: undefined });
export const widgets = [...new Set([...definitions.keys()].map((ref) => ref.split("@")[0]!))].map((id) => {
  const versions = [...definitions.keys()].filter((ref) => ref.startsWith(`${id}@`)).map((ref) => Number(ref.split("@")[1])).sort((a, b) => a - b), version = versions.at(-1)!, definition = definitions.get(`${id}@${version}`)!;
  return { id, version, versions, title: definition.title, category: definition.category, icon: definition.icon, description: definition.description, source: "library", custom: true, definition: shown(definition) };
});

let browser: Browser | null = null;
after(async () => { await browser?.close(); });
const catalog = { types: [{ id: "proposal", label: "Proposal" }], themes: [{ id: "thm_clean", ...JSON.parse(await readFile(new URL("../../config-library/snapshot/document_theme/thm_clean.json", import.meta.url), "utf8")).data }], fonts: [], widgets: [["doc.logo", "Logo"], ["doc.signature", "Signature"], ["doc.payment_schedule", "Payment schedule"], ["doc.pay_now", "Amount due"], ["doc.photo_grid", "Photos"]].map(([id, title]) => ({ id, widget_id: id, version: 1, title })),
  capabilities: { "documents.templates_studio": true, "documents.designer_profile": true, "documents.advanced_definition_editing": true, "documents.agent": true, "documents.esign": true, "documents.payments": true } };

const themeRow = async (id: string) => ({ id, ...JSON.parse(await readFile(new URL(`../../config-library/snapshot/document_theme/${id}.json`, import.meta.url), "utf8")).data });
export async function libraryTemplate(id: string) {
  return JSON.parse(await readFile(new URL(`../../config-library/snapshot/document_template/${id}.json`, import.meta.url), "utf8")).data.definition;
}
// What a value is comes from the server (tests/document-variables.test.ts). In the browser tests one of its answers stands for it.
export const about = (expr: string) => {
  const first = /first_name/.test(expr), agreement = /account/.test(expr), choice = (id: string, label: string, selected: boolean) => ({ id, label, selected, sample: null, hint: "" });
  return { expr, title: agreement ? "Agreement name" : "Customer name", summary: "", sample: "Jordan Ellis", steps: [{ id: "shows", label: "Shows", value: first ? "First name" : "Full name", hint: "", choices: [choice("name", "Full name", !first), choice("first_name", "First name", first)] }],
    texts: [], parts: [], empty: { text: "Customer", instead: [] }, format: null, internal: false, hidden: false };
};
export async function open(definition: unknown, run: (page: Page, shot: (name: string) => Promise<unknown>) => Promise<void>, viewport = { width: 1280, height: 900 }, options: { themes?: string[]; defaultTheme?: string; motion?: boolean; media?: string; variables?: (what: string, body: any) => Promise<unknown> } = {}) {
  browser ||= await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  const page = await browser.newPage({ viewport, reducedMotion: options.motion ? "no-preference" : "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  page.setDefaultTimeout(6000);
  page.on("console", (message) => { if (/template-editor|doc-editor/.test(message.text())) errors.push(message.text()); });
  await page.exposeFunction("__draw", async (items: any[]) => ({ results: (await Promise.all([...new Set(items.map((item) => item.ref))].map((ref) => previewMany(definitions.get(ref)!, items.filter((item) => item.ref === ref))))).flat(), definitions: Object.fromEntries(items.filter((item) => definitions.has(item.ref)).map((item) => [item.ref, shown(definitions.get(item.ref)!)])) }));
  // What a filled-in value is, answered by whoever runs the test (tests/document-editor-fields-browser.test.ts).
  await page.exposeFunction("__answer", async (what: string, body: any) => { try { return { ok: options.variables ? await options.variables(what, body) : { variables: (body.exprs || []).map(about), groups: [] } }; } catch (error) { return { error: (error as Error).message }; } });
  await page.route("**/*", async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== ORIGIN) return SHOTS && origin.includes("cdnjs") ? route.continue() : route.abort();
    if (pathname !== "/") return readFile(new URL(`.${pathname}`, PUBLIC)).then((body) => route.fulfill({ contentType: TYPES[pathname.split(".").pop()!] || "text/plain", body }), () => route.fulfill({ status: 404, body: "" }));
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">${SHOTS ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">' : ""}<link rel="stylesheet" href="/libraries/apps/documents/documents.css"><style>html,body{margin:0;height:100%;font-family:system-ui,Segoe UI,sans-serif;background:#f2f4f7;--primary:#b42318}#host{position:fixed;inset:12px;display:flex;flex-direction:column}#host>*{flex:1;min-height:0}</style><div id="host"></div>${FILES.map((file) => `<script src="/libraries/${file}"></script>`).join("")}` });
  });
  await page.addInitScript("window.__name = (fn) => fn");
  await page.goto(`${ORIGIN}/`, { timeout: 60000 });
  const themes = await Promise.all((options.themes || []).map(themeRow));
  await page.evaluate(([definition, catalog, widgets, themes, defaultTheme]: any[]) => {
    const w = window as any, copy = (value: any) => JSON.parse(JSON.stringify(value));
    const server = w.__server = { template: { id: "tpl_1", name: "Proposal", document_type: "proposal", status: "active", current_version: 3, revision: 1, department_ids: [] }, definition, saves: [] as any[] };
    const editing = () => ({ ok: true, template: copy(server.template), definition: copy(server.definition), has_draft: false, ...(defaultTheme ? { default_theme_id: defaultTheme } : {}), revision: server.template.revision, department_context: { show_selector: false, departments: [] } });
    w.__APP = { userOrgId: "org_1", orgName: "Sample Roofing" };
    w.Portal = { capabilities: { current: () => ({ effective_by_key: catalog.capabilities }), value: (_: string, fallback: unknown) => fallback }, ui: { showToast() {} } };
    w.__drawn = [];
    w.DocumentsAPI = {
      catalog: { get: async () => catalog }, themes: { list: async () => { w.__themeReads = (w.__themeReads || 0) + 1; return { themes }; } }, tags: { list: async () => ({ tags: [] }) }, folders: { list: async () => ({ folders: [] }) },
      widgets: { list: async () => ({ widgets, organization: { name: "Sample Roofing", logo_url: "" } }), previews: async (_: string, items: any[]) => { w.__drawn.push(...items.map((item) => item.key)); w.__drawing = (w.__drawing || 0) + 1; try { return await w.__draw(copy(items)); } finally { w.__drawing -= 1; } }, priceBookLines: async () => ({ piece: "roof_replacement", pieces: [{ id: "roof_replacement", title: "Roof replacement" }], measurements: [{ key: "eavesLf", label: "Eaves", unit: "ft", value: 140 }], can_edit: w.__canEdit !== false, lines: [{ item_id: "item_drip", name: "Drip edge", formula: w.__rule || "eaves × 1.05", quantity: 147, unit: "ft", unit_price_cents: 250, amount_cents: 36750 }], total_cents: 36750 }) },
      templates: { variables: async (_: string, what: string, body: any) => { const answer = await w.__answer(what, copy(body)); if (answer.error) throw new Error(answer.error); return answer.ok; }, editing: async () => editing(), saveDraft: async (_: string, __: string, body: any) => { server.saves.push(copy(body)); server.definition = copy(body.definition); server.template.revision += 1; return editing(); } }
    };
    w.FirstMatePricebook = { open: (options: any) => { w.__opened = options; }, flush: async () => { w.__rule = "eaves × 1.1"; } };
    w.handle = w.FirstMateTemplateEditor.mountEditor(document.querySelector("#host"), { orgId: "org_1", templateId: "tpl_1", editTheme: (theme: any) => { w.__editTheme = theme.id; } });
  }, [definition, themes.length ? { ...catalog, themes, capabilities: { ...catalog.capabilities, "documents.theme_authoring": true } } : catalog, widgets, themes, options.defaultTheme || ""]);
  await page.locator(".fmdoc-page").first().waitFor({ timeout: 20000 }).catch((error) => { throw new Error([...errors, String(error)].join("\n")); });
  // Until what the widgets show has been drawn, however slow this machine is today.
  for (let quiet = 0; quiet < 2;) { await page.waitForTimeout(200); quiet = await page.evaluate(() => (window as any).__drawing) ? 0 : quiet + 1; }
  try { await run(page, (name) => SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve()); } catch (error) { if (errors.length) console.error(errors.join("\n")); if (SHOTS) await page.screenshot({ path: `${SHOTS}/failed.png` }); throw error; } finally { await page.close(); }
  assert.deepEqual(errors, []);
}
