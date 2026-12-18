import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { PDFDocument } from "pdf-lib";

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
