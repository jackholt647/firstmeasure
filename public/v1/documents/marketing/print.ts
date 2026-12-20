/**
 * Print files (docs/architecture/marketing-suite.md, "Print"). A design's paper is its finished (trim) size and its
 * artwork runs past the edge; `settings.print` says how far (bleed), how close to the edge words may come (safe) and
 * what must stay empty. The bleed sheet is the same design on larger paper; the marks are drawn around it as vectors.
 */
import { PDFDocument, cmyk } from "pdf-lib";
import type { JsonObject } from "../../platform/storage.js";
import { renderDocumentPdf } from "../pdf.js";
import { buildRenderHarnessHtml } from "../render.js";
import { marketingPagesInput } from "./resolve.js";
import { list, obj, text, type Subject } from "./public-data.js";

export const PRINT_FORMATS = ["trim", "bleed", "marks"] as const;
export type PrintFormat = (typeof PRINT_FORMATS)[number];
export type PrintSettings = { w_pt: number; h_pt: number; bleed_pt: number; safe_pt: number; min_dpi: number };
const number = (value: unknown, fallback: number) => Number.isFinite(Number(value)) && Number(value) >= 0 && value !== null && value !== "" ? Number(value) : fallback;

export function printSettings(definition: JsonObject): PrintSettings {
  const settings = obj(definition.settings), size = obj(obj(settings.paper).size), print = obj(settings.print);
  return { w_pt: number(size.w_pt, 612), h_pt: number(size.h_pt, 792), bleed_pt: Math.min(72, number(print.bleed_pt, 9)), safe_pt: Math.min(144, number(print.safe_pt, 9)), min_dpi: number(print.min_dpi, 200) };
}

/** "6 x 4 in", "4.25 x 11 in". */
export const sizeLabel = (definition: JsonObject) => { const { w_pt, h_pt } = printSettings(definition), inches = (pt: number) => String(Math.round(pt / 72 * 100) / 100); return `${inches(w_pt)} × ${inches(h_pt)} in`; };

/** The same design on paper larger by the bleed on every side: each thing on a page moves in by it. */
export function withBleed(definition: JsonObject, bleed: number): JsonObject {
  const { w_pt, h_pt } = printSettings(definition), settings = obj(definition.settings);
  return {
    ...definition, settings: { ...settings, paper: { ...obj(settings.paper), orientation: undefined, size: { w_pt: w_pt + bleed * 2, h_pt: h_pt + bleed * 2 } } },
    pages: list(definition.pages).map(obj).map((page) => ({ ...page, children: list(page.children).map(obj).map((node) => { const frame = obj(node.frame); return { ...node, frame: { ...frame, x: (Number(frame.x) || 0) + bleed, y: (Number(frame.y) || 0) + bleed } }; }) }))
  };
}

const GAP = 4, MARK = 16;
/** Puts the sheets on larger paper with crop marks outside the bleed, and says in the file where each edge is. */
async function finish(sheets: Uint8Array[], settings: PrintSettings, format: PrintFormat, title: string) {
  const out = await PDFDocument.create(), bleed = format === "trim" ? 0 : settings.bleed_pt, slug = format === "marks" ? GAP + MARK : 0;
  out.setTitle(title); out.setProducer("FirstMate"); out.setCreator("FirstMate");
  const { w_pt: w, h_pt: h } = settings, at = slug + bleed;
  for (const bytes of sheets) {
    const source = await PDFDocument.load(bytes);
    for (const sheet of await out.embedPdf(source, source.getPageIndices())) {
      const page = out.addPage([w + at * 2, h + at * 2]);
      page.drawPage(sheet, { x: slug, y: slug, width: w + bleed * 2, height: h + bleed * 2 });
      if (format === "marks") {
        const black = cmyk(1, 1, 1, 1), line = (x1: number, y1: number, x2: number, y2: number) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.25, color: black });
        for (const x of [at, at + w]) { line(x, 0, x, MARK); line(x, h + at * 2 - MARK, x, h + at * 2); }
        for (const y of [at, at + h]) { line(0, y, MARK, y); line(w + at * 2 - MARK, y, w + at * 2, y); }
      }
      page.setTrimBox(at, at, w, h);
      page.setBleedBox(slug, slug, w + bleed * 2, h + bleed * 2);
    }
  }
  return { bytes: Buffer.from(await out.save()), pages: out.getPageCount() };
}

export type PrintWarning = { kind: "photo_small" | "photo_missing" | "photo_pair" | "stock_as_finished" | "no_contact"; text: string };
const words = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

/** One file for one or several subjects (a card for each person), front then back for each. */
export async function printMarketing(orgId: string, definition: JsonObject, subjects: Subject[], options: { format: PrintFormat; title: string; themeId?: string }) {
  const settings = printSettings(definition), sheets: Uint8Array[] = [];
  for (const subject of subjects) {
    const { input, paper } = await marketingPagesInput(orgId, definition, { subject, themeId: options.themeId, dpi: settings.w_pt > 900 ? 200 : 300 });
    const bleed = options.format === "trim" ? 0 : settings.bleed_pt;
    const html = await buildRenderHarnessHtml({ ...input, resolved_definition: bleed ? withBleed(input.resolved_definition, bleed) : input.resolved_definition, title: options.title });
    sheets.push((await renderDocumentPdf({ html, paper: { w_pt: paper.w_pt + bleed * 2, h_pt: paper.h_pt + bleed * 2 }, title: options.title, strict: true })).bytes);
  }
  const file = await finish(sheets, settings, options.format, options.title);
  return { ...file, fileName: `${words(options.title) || "marketing"}${options.format === "trim" ? "" : `-${options.format === "marks" ? "print-marks" : "print"}`}.pdf`, settings };
}

/** What the person should know before printing: photos too small for their size, or not readable at all. */
export function photoWarnings(definition: JsonObject, photos: Array<{ name: string; dpi: number; stock: boolean; media: JsonObject }>): PrintWarning[] {
  const { min_dpi } = printSettings(definition), out: PrintWarning[] = [];
  for (const photo of photos) {
    const name = text(photo.name) || "Photo";
    if (!photo.dpi) out.push({ kind: "photo_missing", text: `${name} could not be read. Choose another.` });
    else if (photo.dpi < min_dpi) out.push({ kind: "photo_small", text: `${name} is small for this size and will print blurry (${photo.dpi} dots per inch, ${min_dpi} needed).` });
  }
  return out;
}
