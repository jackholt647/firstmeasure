import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { PDFDocument } from "pdf-lib";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { FMDocModel } from "../documents/schemas.js";
import { applyThemeSettings, themeDefinitionProblems } from "../documents/agent/theme_tools.js";

// A theme lays documents out (FMDocModel.applyThemeLayout): its page designs' margins, orientation and artwork
// clearance decide where a template's page regions go, in the editor, the preview and the PDF alike. A template's own
// region frames only count without a theme, so the same template reflows when its theme changes.

type Json = Record<string, any>;

function region(id: string, name: string, frame: Json) {
  return {
    id, type: "frame", name, frame: { ...frame, rotation: 0, z: 0, layout: "flow" }, style: {}, visible: true,
    props: { page_region: "body", flow: { direction: "column", gap: 8, padding: [0, 0, 0, 0], align: "stretch", wrap: false }, overflow: "hidden" },
    children: [{
      id: `${id}_t`, type: "text", name: "", frame: { x: 0, y: 0, w: 0, h: "auto", layout: "flow" }, style: {}, visible: true,
      props: { blocks: [{ id: `${id}_b`, type: "paragraph", runs: [{ text: `${name} text that should sit inside the theme's margins.` }] }] }
    }]
  };
}

/** A template that hard-codes its own (old) margins: 104 left, 48 top. */
function template(): Json {
  return {
    schema_version: 1, kind: "document",
    settings: { paper: { size: "letter", orientation: "portrait" }, base_font_pt: 11 },
    params: {}, outputs: {}, metadata: {}, chains: {},
    pages: [
      { id: "pg_cover", role: "cover", children: [region("nd_cover", "Cover", { x: 104, y: 48, w: 460, h: 696 })] },
      { id: "pg_body", role: "body", children: [region("nd_body", "Body", { x: 104, y: 48, w: 460, h: 696 })] }
    ]
  };
}

function theme(options: { margins?: Json; orientation?: string; band?: boolean; cover?: Json } = {}): Json {
  const chrome = options.band ? [{ id: "nd_band", type: "shape", frame: { x: 0, y: 0, w: 150, h: 792, rotation: 0, z: 0, layout: "absolute" }, style: { fill: { type: "solid", color: "#0b4aa2" } }, props: { shape: "rect" }, visible: true }] : [];
  const masters: Json[] = [{ id: "m_default", match: { role: "*" }, chrome, content_inset: options.margins || { top: 72, right: 72, bottom: 72, left: 72 }, ...(options.orientation ? { orientation: options.orientation } : {}) }];
  if (options.cover) masters.push({ id: "m_cover", match: { role: "cover" }, chrome: [], content_inset: { top: 72, right: 72, bottom: 72, left: 72 }, ...options.cover });
  return { name: "Test", tokens: { colors: { primary: "#0b4aa2", text: "#111827" }, fonts: { body: "Arial, sans-serif", display: "Arial, sans-serif" }, spacing: {} }, type_styles: {}, page_masters: masters };
}

const bodyFrame = (doc: Json, pageIndex: number) => doc.pages[pageIndex].children[0].frame;

test("a theme's margins place the template's page regions, and a new theme reflows them", () => {
  const doc = template();
  const narrow = FMDocModel.applyThemeLayout(doc, theme({ margins: { top: 36, right: 36, bottom: 36, left: 36 } }));
  const wide = FMDocModel.applyThemeLayout(doc, theme({ margins: { top: 144, right: 108, bottom: 90, left: 120 } }));
  assert.deepEqual([bodyFrame(narrow, 1).x, bodyFrame(narrow, 1).y, bodyFrame(narrow, 1).w, bodyFrame(narrow, 1).h], [36, 36, 540, 720]);
  assert.deepEqual([bodyFrame(wide, 1).x, bodyFrame(wide, 1).y, bodyFrame(wide, 1).w, bodyFrame(wide, 1).h], [120, 144, 384, 558]);
  // The template is untouched: its hard-coded frame never overrides the theme, and only counts with no theme.
  assert.equal(bodyFrame(doc, 1).x, 104);
  assert.equal(FMDocModel.applyThemeLayout(doc, {}), doc);
  assert.deepEqual(wide.pages[1].layout.margins_pt, { top: 144, right: 108, bottom: 90, left: 120 });
});

test("artwork along an edge claims that margin so content stays clear of it", () => {
  const laid = FMDocModel.applyThemeLayout(template(), theme({ band: true }));
  // A 150 pt left band with the default 18 pt gap: the left margin grows from 72 to 168.
  assert.equal(bodyFrame(laid, 1).x, 168);
  assert.equal(FMDocModel.themePageLayout(theme({ band: true }), { role: "body" }, null).claims.left, 168);
  // A design can turn clearance off: content then uses its own margins over the artwork.
  const off = theme({ band: true });
  off.page_masters[0].layout = { clear_artwork: false };
  assert.equal(bodyFrame(FMDocModel.applyThemeLayout(template(), off), 1).x, 72);
});

test("a design's orientation sets its pages' paper; a switched-off variant falls back to the default design", () => {
  const landscape = FMDocModel.applyThemeLayout(template(), theme({ orientation: "landscape" }));
  assert.deepEqual(FMDocModel.pagePaper(landscape, landscape.pages[1]), { w_pt: 792, h_pt: 612 });
  assert.deepEqual(FMDocModel.documentPaper(template(), theme({ orientation: "landscape" })), { w_pt: 792, h_pt: 612 });
  assert.equal(bodyFrame(landscape, 1).w, 792 - 144);

  const coverLandscape = theme({ cover: { orientation: "landscape", content_inset: { top: 200, right: 72, bottom: 72, left: 72 } } });
  const mixed = FMDocModel.applyThemeLayout(template(), coverLandscape);
  assert.deepEqual(FMDocModel.pagePaper(mixed, mixed.pages[0]), { w_pt: 792, h_pt: 612 });
  assert.deepEqual(FMDocModel.pagePaper(mixed, mixed.pages[1]), { w_pt: 612, h_pt: 792 });
  assert.equal(bodyFrame(mixed, 0).y, 200);

  coverLandscape.page_masters[1].enabled = false;
  const off = FMDocModel.applyThemeLayout(template(), coverLandscape);
  assert.deepEqual(FMDocModel.pagePaper(off, off.pages[0]), { w_pt: 612, h_pt: 792 });
  assert.equal(bodyFrame(off, 0).y, 72);
});

test("portrait artwork is re-placed for landscape pages: edge pieces stay on their edges", () => {
  const corner = { id: "nd_corner", type: "shape", frame: { x: 462, y: 642, w: 150, h: 150 }, props: { shape: "rect" } };
  const [placed] = FMDocModel.fitArtworkToPaper([corner], { w_pt: 612, h_pt: 792 }, { w_pt: 792, h_pt: 612 });
  assert.deepEqual([placed.frame.x, placed.frame.y, placed.frame.w, placed.frame.h], [642, 462, 150, 150]);
});

const here = path.dirname(fileURLToPath(import.meta.url));
const libraryTheme = (id: string): Json => JSON.parse(readFileSync(path.join(here, "../config-library/snapshot/document_theme", `${id}.json`), "utf8")).data.definition;
const themeSample = createRequire(import.meta.url)(path.join(here, "../../libraries/doc-model/theme-sample.js")) as { document: () => Json; pageFor: (design: string) => string };
const overlap = (a: Json, b: Json) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

test("pieces of artwork stacked in one corner claim one side, so a landscape cover is not squeezed from two", () => {
  // The Triangles cover: two triangles in the top-left corner, one in the bottom-right.
  const cover = { id: "m_cover", match: { role: "cover" }, orientation: "landscape", content_inset: { top: 160, right: 64, bottom: 72, left: 64 }, chrome: [
    { id: "a", type: "shape", frame: { x: 0, y: 0, w: 245, h: 230 }, props: { shape: "rect" } },
    { id: "b", type: "shape", frame: { x: 0, y: 0, w: 178, h: 182 }, props: { shape: "rect" } },
    { id: "c", type: "shape", frame: { x: 477, y: 617, w: 135, h: 175 }, props: { shape: "rect" } }
  ] };
  const layout = FMDocModel.themePageLayout({ page_masters: [{ id: "m_default", match: { role: "*" }, chrome: [] }, cover] }, { role: "cover" }, null);
  assert.equal(layout.margins.left, 64, "the smaller corner piece fits inside the top claim and takes no side margin");
  assert.equal(layout.margins.top, 248);
});

test("every page design of the library themes lays content out clear of its artwork, in portrait and landscape", () => {
  for (const id of ["thm_triangles", "thm_margin", "thm_clean"]) {
    for (const orientation of ["portrait", "landscape"]) {
      const definition = libraryTheme(id);
      for (const master of definition.page_masters) master.orientation = orientation;
      const laid = FMDocModel.applyThemeLayout(themeSample.document(), definition);
      for (const page of laid.pages) {
        const at = `${id} ${orientation} ${page.role}`;
        const layout = FMDocModel.themePageLayout(definition, page, null);
        const paper = layout.paper;
        assert.equal(paper.w_pt > paper.h_pt, orientation === "landscape", `${at}: paper`);
        const design = FMDocModel.pageMasterForPage(definition, page) || definition.page_masters.find((master: Json) => (master.match || {}).role === "*");
        const inset = design.content_inset || {};
        for (const side of ["top", "right", "bottom", "left"]) assert.ok(layout.margins[side] >= Number(inset[side] ?? 0) - 0.01, `${at}: the ${side} margin keeps the design's own`);
        const body = page.children.find((node: Json) => node.props?.page_region === "body").frame;
        assert.ok(body.x >= layout.margins.left - 0.01 && body.y >= layout.margins.top - 0.01, `${at}: content starts inside the margins`);
        assert.ok(body.x + body.w <= paper.w_pt - layout.margins.right + 0.01 && body.y + body.h <= paper.h_pt - layout.margins.bottom + 0.01, `${at}: content ends inside the margins`);
        assert.ok(body.w >= 300 && body.h >= 260, `${at}: room for content (${Math.round(body.w)} x ${Math.round(body.h)} pt)`);
        for (const piece of layout.chrome) {
          const frame = piece.frame;
          assert.ok(frame.x >= -0.5 && frame.y >= -0.5 && frame.x + frame.w <= paper.w_pt + 0.5 && frame.y + frame.h <= paper.h_pt + 0.5, `${at}: artwork ${piece.id} is on the page`);
          assert.ok(overlap(frame, body) < 1, `${at}: content is clear of artwork ${piece.id}`);
        }
      }
    }
  }
});

test("the theme assistant's settings tool changes margins, orientation and variants, and rejects broken themes", () => {
  const { definition, errors } = applyThemeSettings(theme(), {
    colors: { primary: "#112233" },
    pages: [{ design: "default", margins_pt: { left: 90 } }, { design: "pricing", orientation: "landscape" }]
  });
  assert.deepEqual(errors, []);
  assert.equal(definition.tokens.colors.primary, "#112233");
  assert.equal(definition.page_masters[0].content_inset.left, 90);
  const pricing = definition.page_masters.find((master: Json) => master.match.role === "pricing");
  assert.equal(pricing.orientation, "landscape");
  assert.equal(pricing.content_inset.left, 90, "a new variant starts from the default design");
  assert.deepEqual(FMDocModel.themePageLayout(definition, { role: "pricing" }, null).paper, { w_pt: 792, h_pt: 612 });
  assert.match(themeDefinitionProblems({ page_masters: [{ id: "a", match: { role: "cover" }, chrome: [] }] }).join(" "), /default/);
  assert.match(applyThemeSettings(theme(), { pages: [{ design: "default", enabled: false }] }).errors.join(" "), /cannot be switched off/);
});

test("the generated PDF follows the theme's margins, orientation and artwork", async (t) => {
  process.env.NODE_ENV = "test";
  const pdf = await import("../documents/pdf.js");
  const render = await import("../documents/render.js");
  const shared = await import("../platform/shared_browser.js");
  let executablePath = "";
  try { executablePath = await pdf.resolveBrowserExecutablePath(); } catch { t.skip("no Chrome or Edge on this machine"); return; }
  t.after(async () => { await shared.closeSharedBrowsers(); });

  const build = (themeDefinition: Json) => render.buildRenderHarnessHtml({ resolved_definition: template(), theme: themeDefinition, themeContext: {}, widgetData: {}, scope: {} });
  /** Where the body text lands on each rendered page, in points, with the page's size. */
  async function layoutOf(themeDefinition: Json) {
    const browser = await chromium.launch({ executablePath, headless: true, args: pdf.DOCUMENT_BROWSER_ARGS });
    try {
      const page = await browser.newPage();
      await page.emulateMedia({ media: "print" });
      await page.setContent(await build(themeDefinition), { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => (window as any).__fmdocReady === true, undefined, { timeout: 20_000 });
      return await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(".fmdoc-page")).map((sheet) => {
        const box = sheet.getBoundingClientRect();
        const text = sheet.querySelector<HTMLElement>('[data-page-region="body"] [data-node-type="text"]')!.getBoundingClientRect();
        const k = parseFloat(sheet.style.width) / box.width;
        return { w: parseFloat(sheet.style.width), h: parseFloat(sheet.style.height), x: Math.round((text.left - box.left) * k), y: Math.round((text.top - box.top) * k), right: Math.round((box.right - text.right) * k) };
      }));
    } finally { await browser.close(); }
  }
  async function pdfPages(themeDefinition: Json) {
    const rendered = await pdf.renderDocumentPdf({ html: await build(themeDefinition), paper: FMDocModel.documentPaper(template(), themeDefinition), title: "Layout", strict: true });
    const parsed = await PDFDocument.load(rendered.bytes);
    return parsed.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())]);
  }

  const narrow = await layoutOf(theme({ margins: { top: 36, right: 36, bottom: 36, left: 36 } }));
  assert.deepEqual([narrow[1]!.x, narrow[1]!.y, narrow[1]!.right], [36, 36, 36]);
  const wide = await layoutOf(theme({ margins: { top: 144, right: 108, bottom: 90, left: 120 } }));
  assert.deepEqual([wide[1]!.x, wide[1]!.y, wide[1]!.right], [120, 144, 108], "the same template reflows with the theme");

  const band = await layoutOf(theme({ band: true }));
  assert.ok(band[1]!.x >= 150 + 18, `body text starts at ${band[1]!.x} pt, clear of the 150 pt band`);

  const mixedTheme = theme({ cover: { orientation: "landscape" } });
  const mixed = await layoutOf(mixedTheme);
  assert.deepEqual([mixed[0]!.w, mixed[0]!.h, mixed[1]!.w, mixed[1]!.h], [792, 612, 612, 792]);
  assert.deepEqual(await pdfPages(mixedTheme), [[792, 612], [612, 792]], "each PDF page has its design's orientation");
  assert.deepEqual(await pdfPages(theme({ orientation: "landscape" })), [[792, 612], [792, 612]]);
});

test("a theme can set the table header and the total; a theme that does not leaves both alone", async (t) => {
  process.env.NODE_ENV = "test";
  const pdf = await import("../documents/pdf.js");
  const render = await import("../documents/render.js");
  let executablePath = "";
  try { executablePath = await pdf.resolveBrowserExecutablePath(); } catch { t.skip("no Chrome or Edge on this machine"); return; }

  const doc = template();
  const flow = { x: 0, y: 0, w: 0, h: "auto", layout: "flow" };
  const words = (id: string, value: string, block: Json = {}, font: Json = {}) => ({ id, type: "text", name: "", frame: flow, style: { font }, visible: true, props: { blocks: [{ id: `${id}_b`, type: "paragraph", ...block, runs: [{ text: value }] }] } });
  const head = (id: string, color: string) => ({ id, type: "frame", component: "li_header", name: "", frame: flow, visible: true, style: { fill: { type: "solid", color } }, props: { flow: { direction: "row", gap: 0, padding: [2, 2, 2, 2] } }, children: [words(`${id}_t`, "Item", {}, { color: "#ffffff" })] });
  const table = (id: string, fill?: string) => ({ id, type: "table", name: "", frame: flow, style: {}, visible: true, props: { header: true, columns: [{ width_frac: 1 }], rows: [{ cells: [{ text: "Item", fill }] }, { cells: [{ text: "Shingles" }] }] } });
  doc.styles = { li_total: { font: { size_pt: 12, color: "#0000ff" } } };
  const display = { family: "var(--fm-display-font)", weight: 800, size_pt: 16 };
  doc.pages[1].children[0].children = [
    head("row_themed", "var(--fm-primary)"), head("row_picked", "#ff0000"), table("table_themed", "var(--fm-primary)"), table("table_picked", "#ff0000"),
    words("total", "$100.00", { style_ref: "li_total" }), words("amount", "$100.00", {}, display), words("title", "Investment", {}, display), words("subtotal", "$90.00", { style_ref: "li_subtotal" })
  ];

  const browser = await chromium.launch({ executablePath, headless: true, args: pdf.DOCUMENT_BROWSER_ARGS });
  t.after(() => browser.close());
  async function looks(definition: Json) {
    const page = await browser.newPage();
    await page.setContent(await render.buildRenderHarnessHtml({ resolved_definition: doc, theme: definition, themeContext: {}, widgetData: {}, scope: {} }), { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => (window as any).__fmdocReady === true, undefined, { timeout: 20_000 });
    await page.evaluate("globalThis.__name = (fn) => fn"); // the transpiler names inner functions
    const out = await page.evaluate(() => {
      const css = (selector: string) => { const s = getComputedStyle(document.querySelector(selector)!); return { fill: s.backgroundColor, color: s.color, size: Math.round(parseFloat(s.fontSize) * 0.75) }; };
      const node = (id: string, inner = "") => css(`[data-node-id="${id}"]${inner}`);
      return {
        rowThemed: node("row_themed").fill, rowThemedText: node("row_themed", " .fmdoc-run").color, rowPicked: node("row_picked").fill,
        tableThemed: node("table_themed", " th").fill, tableThemedText: node("table_themed", " th").color, tablePicked: node("table_picked", " th").fill,
        total: node("total", " .fmdoc-block"), amount: node("amount", " .fmdoc-block"), title: node("title", " .fmdoc-block").size, subtotal: node("subtotal", " .fmdoc-block").size
      };
    });
    await page.close();
    return out;
  }

  const plain = await looks(theme());
  assert.equal(plain.rowThemed, "rgb(11, 74, 162)");
  assert.equal(plain.tableThemed, "rgb(11, 74, 162)");
  assert.deepEqual([plain.total.size, plain.total.color, plain.amount.size], [12, "rgb(0, 0, 255)", 16]);

  const styled = theme();
  styled.tokens.colors.table_header = "#fde68a";
  styled.type_styles.total = { font: { size_pt: 22, color: "#15803d" } };
  const set = await looks(styled);
  assert.deepEqual([set.rowThemed, set.tableThemed], ["rgb(253, 230, 138)", "rgb(253, 230, 138)"]);
  assert.deepEqual([set.rowThemedText, set.tableThemedText], ["rgb(17, 24, 39)", "rgb(17, 24, 39)"], "words read on a light header by themselves");
  assert.deepEqual([set.rowPicked, set.tablePicked], ["rgb(255, 0, 0)", "rgb(255, 0, 0)"], "a color someone picked for one table stays");
  assert.deepEqual([set.total.size, set.total.color, set.amount.size], [22, "rgb(21, 128, 61)", 22]);
  assert.deepEqual([set.title, set.subtotal], [plain.title, plain.subtotal], "only totals change");

  styled.tokens.colors.table_header_text = "#7c2d12";
  assert.equal((await looks(styled)).tableThemedText, "rgb(124, 45, 18)");
});

test("a slide, and a pop-up over one, take only a theme's colors and fonts: never its letterhead or its paper", () => {
  const theme: Json = { page_masters: [{ id: "std", match: { role: "*" }, orientation: "portrait", chrome: [{ id: "bar", type: "shape", frame: { x: 0, y: 0, w: 612, h: 54 }, style: {}, props: { shape: "rect" } }] }] };
  const slide: Json = { schema_version: 1, kind: "document", settings: { paper: { size: "slide" } }, pages: [{ id: "s1", role: "custom", children: [] }] };
  const popup: Json = { schema_version: 1, kind: "document", settings: { paper: { size: { w_pt: 790, h_pt: 440 }, orientation: "portrait" } }, pages: [{ id: "p1", role: "custom", popup: { style: "window", w_pt: 790, h_pt: 440 }, children: [] }] };
  for (const [doc, w, h] of [[slide, 960, 540], [popup, 790, 440]] as const) {
    const laid = FMDocModel.applyThemeLayout(doc, theme);
    const { w_pt, h_pt } = FMDocModel.pagePaper(laid, (laid.pages as Json[])[0]!);
    assert.deepEqual([w_pt, h_pt], [w, h]);
    assert.equal(FMDocModel.ownPages(doc), true);
  }
  assert.equal(FMDocModel.ownPages(template()), false);
});
