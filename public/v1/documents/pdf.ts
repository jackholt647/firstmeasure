import { access, readdir } from "node:fs/promises";
import path from "node:path";

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { sendJsonToPage } from "../firstmeasure/pdf_runtime.js";
import { noteExternalWork } from "../platform/external_work.js";
import { withSharedBrowser } from "../platform/shared_browser.js";

/** The launch every document render uses. The browser is the process's shared one (platform/shared_browser.ts). */
export const DOCUMENT_BROWSER_ARGS = ["--disable-gpu", "--font-render-hinting=medium", "--disable-dev-shm-usage"];

export type PaperDimensions = { w_pt: number; h_pt: number };

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function pdfFileName(title: unknown, fallback = "document") {
  return `${cleanText(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || fallback}.pdf`;
}

/**
 * Playwright's headless shells installed for the service (PLAYWRIGHT_BROWSERS_PATH; /opt/firstmeasure/browsers on our
 * hosts), newest first. They come before the system browsers: /usr/bin/chromium-browser on Ubuntu is the snap
 * wrapper, which a service account cannot start ("cannot run snap applications"). On 2026-12-04 that failed 142 demo
 * signatures on dev services that had no FIRSTMEASURE_PDF_BROWSER.
 */
async function bundledHeadlessShells() {
  const roots = new Set([process.env.PLAYWRIGHT_BROWSERS_PATH, "/opt/firstmeasure/browsers"].filter((root): root is string => !!root && root !== "0"));
  const found: string[] = [];
  for (const root of roots) {
    const names = (await readdir(root).catch(() => [] as string[])).filter((name) => /^chromium_headless_shell-\d+$/.test(name));
    names.sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const name of names) found.push(path.join(root, name, "chrome-headless-shell-linux64", "chrome-headless-shell"));
  }
  return found;
}

/**
 * Locates a local Chrome/Edge executable for Playwright, mirroring the proven
 * proposals pipeline (`proposals/pdf.ts`). FIRSTMEASURE_PDF_BROWSER overrides.
 */
export async function resolveBrowserExecutablePath() {
  const configured = process.env.FIRSTMEASURE_PDF_BROWSER;
  if (configured) {
    await access(configured);
    return configured;
  }
  const candidates = process.platform === "win32"
    ? [
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
      ]
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
      : [...await bundledHeadlessShells(), "/usr/bin/google-chrome", "/usr/bin/chromium-browser", "/usr/bin/chromium", "/snap/bin/chromium"];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  throw new Error(`Unable to locate Chrome or Edge executable. Checked: ${candidates.join(", ")}`);
}

/**
 * Render harness HTML to a PDF. The harness (see render.ts) renders the
 * resolved DocModel with the shared renderer in static mode and flips
 * `window.__fmdocReady` when every image has decoded and every widget's static
 * render has resolved.
 */
export async function renderDocumentPdf(input: {
  html: string;
  paper: PaperDimensions;
  title?: string;
  strict?: boolean;
}) {
  const paper = input.paper ?? ({} as PaperDimensions);
  // Guard against callers passing a settings-style { size: "letter" } object:
  // a NaN viewport crashes Playwright with an opaque error.
  const widthPt = Number(paper.w_pt) > 0 ? Number(paper.w_pt) : 612;
  const heightPt = Number(paper.h_pt) > 0 ? Number(paper.h_pt) : 792;
  const widthIn = widthPt / 72;
  const heightIn = heightPt / 72;
  noteExternalWork("document_pdf_render");
  return withSharedBrowser({ executablePath: await resolveBrowserExecutablePath(), args: DOCUMENT_BROWSER_ARGS }, async (browser) => {
    // A page of its own (and so a context of its own) on the shared browser; closing it closes that context.
    const page = await browser.newPage({
      viewport: { width: Math.round(widthIn * 96), height: Math.round(heightIn * 96) },
      deviceScaleFactor: 1
    });
    try {
    if (input.strict) await page.route("**/*", route => {
      const url = route.request().url();
      return /^(data:|blob:|about:)/.test(url) ? route.continue() : route.abort();
    });
    await page.emulateMedia({ media: "print" });
    await page.setContent(input.html, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(async () => {
      await Promise.all(Array.from(document.images).map(async (image) => {
        if (!image.complete) {
          await new Promise<void>((resolve) => {
            image.addEventListener("load", () => resolve(), { once: true });
            image.addEventListener("error", () => resolve(), { once: true });
          });
        }
        if (typeof image.decode === "function") await image.decode().catch(() => undefined);
      }));
    });
    await page.waitForFunction(
      () => (window as Window & { __fmdocReady?: boolean }).__fmdocReady === true,
      undefined,
      { timeout: 20_000 }
    ).catch(error => { if (input.strict) throw error; });
    if (input.strict) {
      const failure = await page.evaluate(() => {
        const state = window as Window & { __fmdocError?: string };
        if (state.__fmdocError) return state.__fmdocError;
        if (!document.querySelector(".fmdoc-page")) return "No document pages rendered.";
        if (Array.from(document.images).some(image => !image.complete || !image.naturalWidth)) return "An incorporated image could not be retained.";
        return "";
      });
      if (failure) throw new Error(`Signing document render failed: ${failure}`);
    }
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => null);
    // Each page is measured against its own size: a theme's page designs can
    // differ in orientation, so one document can mix portrait and landscape.
    const signaturePlacements = await page.evaluate(({ widthPt, heightPt }) => {
      return Array.from(document.querySelectorAll<HTMLElement>('.fmdoc-page')).flatMap((page, pageIndex) => {
        const bounds = page.getBoundingClientRect();
        const pageW = parseFloat(page.style.width) || widthPt;
        const pageH = parseFloat(page.style.height) || heightPt;
        return Array.from(page.querySelectorAll<HTMLElement>('[data-signature-field]')).map(element => {
          const box = (element.querySelector('.fmdoc-signature-line') || element).getBoundingClientRect();
          return { field: element.dataset.signatureField || '', page: pageIndex, x: (box.left - bounds.left) * pageW / bounds.width, y: (box.top - bounds.top) * pageH / bounds.height, width: box.width * pageW / bounds.width, height: box.height * pageH / bounds.height, page_w_pt: pageW, page_h_pt: pageH };
        });
      });
    }, { widthPt, heightPt });
    const pdf = await page.pdf({
      printBackground: true,
      width: `${widthIn}in`,
      height: `${heightIn}in`,
      margin: { top: "0px", right: "0px", bottom: "0px", left: "0px" },
      preferCSSPageSize: true
    });
    const renderedPageCount = await page.locator(".fmdoc-page").count().catch(() => 0);
    return {
      bytes: Buffer.from(pdf),
      fileName: pdfFileName(input.title),
      pageCount: renderedPageCount || 1,
      signaturePlacements
    };
    } finally {
      await page.close().catch(() => undefined);
    }
  });
}

/**
 * The document's pages as pictures (GP-329): what an agent looks at beside the
 * document's model. Same harness, renderer and static mode as the PDF, so the
 * pictures are the PDF's pages. The harness is built with deferPayload: the
 * render payload (photos inlined) is sent to the page in chunks
 * (sendJsonToPage), never as one DevTools message. JPEG data URLs, one per
 * page asked for (1-based; all when none), at `scale` pixels per point.
 */
export async function renderDocumentPageImages(input: {
  html: string;
  payload: unknown;
  paper: PaperDimensions;
  pages?: number[];
  scale?: number;
  quality?: number;
  /** A check run in the drawn page: a function's source, given `arg`, answering a list of problems in words. */
  inspect?: { script: string; arg: unknown };
}) {
  const widthPt = Number(input.paper?.w_pt) > 0 ? Number(input.paper.w_pt) : 612;
  const heightPt = Number(input.paper?.h_pt) > 0 ? Number(input.paper.h_pt) : 792;
  const scale = Math.min(2, Math.max(0.5, Number(input.scale) || 1.25));
  noteExternalWork("document_page_images");
  return withSharedBrowser({ executablePath: await resolveBrowserExecutablePath(), args: DOCUMENT_BROWSER_ARGS }, async (browser) => {
    const page = await browser.newPage({ viewport: { width: Math.round(widthPt * 96 / 72), height: Math.round(heightPt * 96 / 72) }, deviceScaleFactor: scale * 72 / 96 });
    try {
    // Everything the page needs is in it; nothing is fetched.
    await page.route("**/*", route => (/^(data:|blob:|about:)/.test(route.request().url()) ? route.continue() : route.abort()));
    await page.emulateMedia({ media: "print" });
    await page.setContent(input.html, { waitUntil: "domcontentloaded" });
    const key = await sendJsonToPage(page, input.payload);
    await page.evaluate((key) => (window as unknown as { __fmdocStart: (key: string) => void }).__fmdocStart(key), key);
    await page.waitForFunction(() => (window as Window & { __fmdocReady?: boolean }).__fmdocReady === true, undefined, { timeout: 20_000 }).catch(() => null);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(async () => {
      await Promise.all(Array.from(document.images).map(async (image) => {
        if (!image.complete) await new Promise<void>((resolve) => { image.addEventListener("load", () => resolve(), { once: true }); image.addEventListener("error", () => resolve(), { once: true }); });
        if (typeof image.decode === "function") await image.decode().catch(() => undefined);
      }));
    });
    const error = await page.evaluate(() => (window as Window & { __fmdocError?: string }).__fmdocError || "");
    const pages = page.locator(".fmdoc-page");
    const pageCount = await pages.count();
    const wanted = (input.pages?.length ? input.pages : Array.from({ length: pageCount }, (_, index) => index + 1))
      .map(Number).filter((number) => Number.isInteger(number) && number >= 1 && number <= pageCount);
    // What a widget draws past its own edge, or cuts off: easy to miss in a picture, so it is said in words too.
    const layoutProblems = await page.evaluate(() => {
      const found: string[] = [];
      for (const widget of Array.from(document.querySelectorAll('[data-node-type="widget"]'))) {
        const edge = widget.getBoundingClientRect().right;
        for (const node of Array.from(widget.querySelectorAll("[data-node-id]"))) {
          const said = (node.textContent || node.parentElement?.closest("[data-node-id]")?.parentElement?.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
          const box = node.getBoundingClientRect(), over = box.right - edge;
          if (box.width && over > 2) { found.push(`Something goes ${Math.round(over * 0.75)} points past the widget's right edge${said ? ` near "${said}"` : ""}.`); continue; }
          if (node.getAttribute("data-node-type") !== "text" || !said) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const cut = range.getBoundingClientRect().right - box.right;
          if (cut > 2) found.push(`"${said}" does not fit its column (${Math.round(cut * 0.75)} points too wide).`);
        }
      }
      // Words drawn over other words: by the lines themselves, a little inside their height so close-set lines do not count.
      for (const sheet of Array.from(document.querySelectorAll(".fmdoc-page"))) {
        const texts = Array.from(sheet.querySelectorAll('[data-node-type="text"]')).slice(0, 300).map((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const faint = getComputedStyle(node).visibility === "hidden" || Number(getComputedStyle(node).opacity) < 0.5;
          return { node, said: (node.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40), lines: faint ? [] : Array.from(range.getClientRects()).filter((line) => line.width > 2 && line.height > 2) };
        }).filter((text) => text.said && text.lines.length);
        // Words touching the page's own edge: a chart or a table put a little too far over.
        const edge = sheet.getBoundingClientRect(), near = edge.width * 0.012;
        for (const text of texts) if (text.lines.some((line) => line.right > edge.right - near || line.left < edge.left + near)) found.push(`"${text.said}" is at the very edge of the page.`);
        texts.forEach((one, at) => texts.slice(at + 1).forEach((other) => {
          if (one.node.contains(other.node) || other.node.contains(one.node)) return;
          const over = one.lines.some((a) => other.lines.some((b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 3 && Math.min(a.bottom - a.height * 0.2, b.bottom - b.height * 0.2) - Math.max(a.top + a.height * 0.2, b.top + b.height * 0.2) > 1));
          if (over) found.push(`"${one.said}" and "${other.said}" run into each other.`);
        }));
      }
      return [...new Set(found)].slice(0, 6);
    }).catch(() => [] as string[]);
    // Texts drawn smaller than their size says, to fit their box (the renderer's fitTexts), and by how much.
    const shrunk = await page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll("[data-fmdoc-fit]")).map((box) => [box.getAttribute("data-node-id") || "", Number((box.querySelector(":scope > .fmdoc-block") as HTMLElement | null)?.style.zoom) || 1]).filter((entry) => Number(entry[1]) < 1))).catch(() => ({})) as Record<string, number>;
    const images: Array<{ page: number; image: string }> = [];
    for (const number of [...new Set(wanted)]) {
      const bytes = await pages.nth(number - 1).screenshot({ type: "jpeg", quality: Math.min(95, Math.max(40, Number(input.quality) || 80)) });
      images.push({ page: number, image: `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}` });
    }
    // After the pictures: an inspection may scroll the page.
    const inspected = input.inspect ? await page.evaluate(`(${input.inspect.script})(${JSON.stringify(input.inspect.arg)})`).then((found) => (Array.isArray(found) ? found.map(String) : [])) : [];
    return { pageCount, images, error, layoutProblems, shrunk, inspected };
    } finally {
      await page.close().catch(() => undefined);
    }
  });
}

function wrapText(font: PDFFont, text: string, size: number, maxWidth: number) {
  const lines: string[] = [];
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const words = rawLine.split(/\s+/).filter(Boolean);
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= maxWidth) {
        line = next;
      } else {
        if (line) lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

function drawTextBlock(page: PDFPage, text: string, options: {
  x: number;
  y: number;
  maxWidth: number;
  size: number;
  font: PDFFont;
  lineHeight?: number;
}) {
  const lineHeight = options.lineHeight ?? options.size + 5;
  let y = options.y;
  for (const line of wrapText(options.font, text, options.size, options.maxWidth)) {
    page.drawText(line || " ", {
      x: options.x,
      y,
      size: options.size,
      font: options.font,
      color: rgb(0.16, 0.18, 0.22)
    });
    y -= lineHeight;
  }
  return y;
}

/**
 * pdf-lib fallback when no render harness HTML is available (renderer library
 * missing, or a text-only summary is all that can be produced). Produces a
 * plain typed document, never a pixel-accurate render.
 */
export async function renderDocumentFallbackPdf(input: {
  title: string;
  paper: PaperDimensions;
  pages: Array<{ title?: string; body?: string }>;
  meta?: string;
}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const title = cleanText(input.title) || "Document";
  const entries = input.pages.length ? input.pages : [{ title, body: "Document content is available in the customer portal." }];
  entries.forEach((entry, index) => {
    const page = doc.addPage([input.paper.w_pt, input.paper.h_pt]);
    const { width, height } = page.getSize();
    page.drawRectangle({
      x: 34,
      y: 34,
      width: width - 68,
      height: height - 68,
      borderColor: rgb(0.82, 0.84, 0.88),
      borderWidth: 1,
      color: rgb(1, 1, 1)
    });
    page.drawText(index === 0 ? title : cleanText(entry.title) || `Page ${index + 1}`, {
      x: 56,
      y: height - 82,
      size: index === 0 ? 24 : 18,
      font: bold,
      color: rgb(0.08, 0.1, 0.14)
    });
    if (cleanText(input.meta)) {
      page.drawText(cleanText(input.meta), {
        x: 56,
        y: height - 106,
        size: 9,
        font,
        color: rgb(0.44, 0.48, 0.55)
      });
    }
    drawTextBlock(page, cleanText(entry.body) || "No visible text content on this page.", {
      x: 56,
      y: height - 142,
      maxWidth: width - 112,
      size: 11,
      lineHeight: 17,
      font
    });
    page.drawText(`${index + 1} / ${entries.length}`, {
      x: width - 86,
      y: 52,
      size: 9,
      font,
      color: rgb(0.44, 0.48, 0.55)
    });
  });
  return {
    bytes: Buffer.from(await doc.save()),
    fileName: pdfFileName(title),
    pageCount: entries.length
  };
}
