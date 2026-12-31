import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { JsonObject } from "../platform/storage.js";
import { FMDocModel } from "./schemas.js";
import type { LanguageSnapshot } from "../platform/localization/core.js";
import { frozenCatalogs } from "../platform/localization/server.js";
import { DOCUMENT_NAMESPACES } from "../platform/localization/documents.js";

/**
 * Builds the static print/PDF harness: a self-contained HTML document that
 * inlines the shared doc-model/doc-renderer/doc-widgets libraries, injects the
 * frozen render payload as JSON, and boots FMDocRenderer in static mode.
 *
 * Server-authoritative by design — the client never uploads HTML; this file is
 * the only place harness HTML is produced.
 */

const LIBRARY_FILES = {
  markdown: "doc-markdown/firstmate-markdown.js",
  docModel: "doc-model/firstmate-doc-model.js",
  docRenderer: "doc-renderer/firstmate-doc-renderer.js",
  docRendererCss: "doc-renderer/doc-renderer.css",
  docWidgets: "doc-widgets/firstmate-doc-widgets.js",
  slideWidgets: "doc-widgets/slide-widgets.js"
} as const;

function librariesRootCandidates() {
  return [
    // Source layout: public/v1/documents/render.ts -> public/libraries
    fileURLToPath(new URL("../../libraries/", import.meta.url)),
    path.resolve(process.cwd(), "../libraries"),
    path.resolve(process.cwd(), "public/libraries"),
    path.resolve(process.cwd(), "libraries")
  ];
}

type LibrarySources = {
  markdown: string;
  docModel: string;
  docRenderer: string;
  docRendererCss: string;
  docWidgets: string;
  slideWidgets: string;
  loadedAt: number;
};

let cachedSources: LibrarySources | null = null;

// The harness page has no origin, so the renderer's /fonts/ URLs cannot load
// there. Montserrat (the default theme font) is inlined from public/fonts,
// one face per weight, so a PDF draws the same weights as the portal does.
const EMBEDDED_MONTSERRAT: Array<[number, string]> = [[300, "Light"], [400, "Regular"], [500, "Medium"], [600, "SemiBold"], [700, "Bold"], [800, "ExtraBold"], [900, "Black"]];
let cachedFontFaces: string | null = null;
export async function embeddedFontFaces() {
  if (cachedFontFaces !== null) return cachedFontFaces;
  const faces: string[] = [];
  for (const [weight, name] of EMBEDDED_MONTSERRAT) {
    for (const root of librariesRootCandidates()) {
      const bytes = await readFile(path.join(root, "..", "fonts", `Montserrat-${name}.ttf`)).catch(() => null);
      if (!bytes) continue;
      faces.push(`@font-face { font-family: "Montserrat"; src: url(data:font/ttf;base64,${bytes.toString("base64")}) format("truetype"); font-weight: ${weight}; font-display: block; }`);
      break;
    }
  }
  cachedFontFaces = faces.join("\n");
  return cachedFontFaces;
}

export async function readLibraryFile(relativePath: string) {
  let lastError: unknown = null;
  for (const root of librariesRootCandidates()) {
    try {
      return await readFile(path.join(root, relativePath), "utf8");
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `Document render harness requires public/libraries/${relativePath}. `
    + "The doc-renderer/doc-widgets libraries are not built yet — build them before rendering documents. "
    + `(${lastError instanceof Error ? lastError.message : String(lastError)})`
  );
}

async function librarySources(): Promise<LibrarySources> {
  if (cachedSources) return cachedSources;
  // The renderer/widget libraries EMBED their own CSS — the harness only needs
  // the three JS files. A standalone doc-renderer.css is inlined when present
  // but is not required.
  const [markdown, docModel, docRenderer, docWidgets, slideWidgets, docRendererCss] = await Promise.all([
    readLibraryFile(LIBRARY_FILES.markdown),
    readLibraryFile(LIBRARY_FILES.docModel),
    readLibraryFile(LIBRARY_FILES.docRenderer),
    readLibraryFile(LIBRARY_FILES.docWidgets),
    readLibraryFile(LIBRARY_FILES.slideWidgets),
    readLibraryFile(LIBRARY_FILES.docRendererCss).catch(() => "")
  ]);
  cachedSources = { markdown, docModel, docRenderer, docRendererCss, docWidgets, slideWidgets, loadedAt: Date.now() };
  return cachedSources;
}

/** Test hook / hot-reload escape hatch. */
export function clearRenderHarnessCache() {
  cachedSources = null;
}

/** Neutralize "</script" sequences so inlined JS can never close its tag early. */
export function escapeInlineScript(source: string) {
  return source.replace(/<\/script/gi, "<\\/script");
}

/** JSON payloads additionally escape every "<" so no markup can break out. */
export function escapeJsonPayload(value: unknown) {
  return JSON.stringify(value ?? null).replace(/</g, "\\u003c");
}

/** What the harness renders: the resolved document and what its widgets and theme need. */
export function renderHarnessPayload(input: { resolved_definition: JsonObject; theme: JsonObject; themeContext: JsonObject; widgetData: Record<string, unknown>; scope: JsonObject; slide?: { over?: string; column?: { width: number; minHeight: number; zoom: number } } }) {
  return {
    ...(input.slide ? { slide: input.slide } : {}),
    document: input.resolved_definition,
    theme: input.theme || {},
    themeContext: input.themeContext || {},
    widgetData: input.widgetData || {},
    scope: input.scope || {}
  };
}

export async function buildRenderHarnessHtml(input: {
  resolved_definition: JsonObject;
  theme: JsonObject;
  themeContext: JsonObject;
  widgetData: Record<string, unknown>;
  scope: JsonObject;
  title?: string;
  language_snapshot?: LanguageSnapshot;
  /** Whose document it is: only this organization's own pictures are put in a visualization (visuals/print.ts). */
  organization_id?: string;
  /**
   * Leave the render payload out of the HTML: the caller sends it to the page
   * (sendJsonToPage) and starts the render with window.__fmdocStart(key). A
   * document with many photos is tens of MB, too much for one DevTools message.
   */
  deferPayload?: boolean;
}) {
  const sources = await librarySources();
  // The PDF's pages are the theme's: its default page design sets the paper,
  // and pages of a design in the other orientation print on their own named
  // page size (the renderer marks each page's orientation).
  const paper = FMDocModel.documentPaper(input.resolved_definition, input.theme || {});
  const shortSide = Math.min(paper.w_pt, paper.h_pt);
  const longSide = Math.max(paper.w_pt, paper.h_pt);
  const themeVars = FMDocModel.resolveThemeTokens(input.theme || {}, input.themeContext || {});
  const themeCss = FMDocModel.themeCssText(themeVars, ":root");
  const payload = input.deferPayload ? "" : escapeJsonPayload(renderHarnessPayload(input));
  const title = String(input.title || "Document").replace(/[<>&"]/g, "");
  const language = input.language_snapshot;
  const languageBoot = language && (language.locale !== "en-US" || Object.keys(language.terminology?.labels || {}).length || Object.keys(language.terminology?.localized_labels || {}).length)
    ? `<script>${escapeInlineScript(await readLibraryFile("platform-language/platform-language.js"))}</script><script>${(await frozenCatalogs(language, DOCUMENT_NAMESPACES)).map(bundle => `PlatformLanguage.register(${escapeJsonPayload(bundle)});`).join("")}PlatformLanguage.configure({context:${escapeJsonPayload(language)}});PlatformLanguage.setTerminology(${escapeJsonPayload(language.terminology || {})});</script>`
    : "";
  const visuals = await (await import("../visuals/print.js")).visualPrintScripts(input.resolved_definition, input.widgetData || {}, String(input.organization_id || ""), readLibraryFile, escapeInlineScript, escapeJsonPayload);
  const boot = `
(function () {
  window.__fmdocReady = false;
  var container = document.getElementById("fmdoc-root");
  // A slide as it was shown (payload.slide): laid out as one column when it was, with what was drawn over it.
  var handle = null, slide = null;
  function done() {
    try {
      if (slide && slide.column && handle) handle.layoutSlides(slide.column);
      var sheet = slide && slide.over ? container.querySelector(".fmdoc-page") : null;
      if (sheet && !sheet.querySelector("[data-over]")) { var over = document.createElement("div"); over.setAttribute("data-over", ""); over.style.cssText = "position:absolute;inset:0;z-index:99;pointer-events:none"; over.innerHTML = slide.over; if (getComputedStyle(sheet).position === "static") sheet.style.position = "relative"; sheet.appendChild(over); }
    } catch (error) { window.__fmdocError = String(error); }
    window.__fmdocReady = true;
  }
  function start(read) {
  var payload;
  try {
    payload = JSON.parse(read() || "{}");
  } catch (error) {
    window.__fmdocError = String(error);
    done();
    return;
  }
  try {
    container.addEventListener("fmdoc:ready", done, { once: true });
    slide = payload.slide || null;
    handle = FMDocRenderer.render(container, {
      document: payload.document,
      theme: payload.theme,
      themeContext: payload.themeContext,
      mode: "static",
      widgetData: payload.widgetData,
      // The renderer reads what was signed and paid from widgetContext.
      widgetContext: { outputs: (payload.scope || {}).outputs || {}, params: (payload.scope || {}).params || {} }
    });
    if (container.__fmdocReady === true) done();
  } catch (error) {
    window.__fmdocError = String(error);
    done();
  }
  // Hard stop: never leave Playwright waiting forever.
  setTimeout(function () { if (!window.__fmdocReady) { window.__fmdocError = 'Document render timed out'; done(); } }, 15000);
  }
  ${input.deferPayload
    ? `window.__fmdocStart = function (key) { start(function () { var json = window[key]; delete window[key]; return json; }); };`
    : `start(function () { return document.getElementById("fmdoc-payload").textContent; });`}
})();`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
${sources.docRendererCss}
${await embeddedFontFaces()}
@page { size: ${paper.w_pt}pt ${paper.h_pt}pt; margin: 0; }
@page fm-portrait { size: ${shortSide}pt ${longSide}pt; margin: 0; }
@page fm-landscape { size: ${longSide}pt ${shortSide}pt; margin: 0; }
.fmdoc-page[data-orientation="portrait"] { page: fm-portrait; }
.fmdoc-page[data-orientation="landscape"] { page: fm-landscape; }
html, body { margin: 0; padding: 0; background: #fff; }
${themeCss}
</style>
</head>
<body class="fmdoc-print">
<div id="fmdoc-root"></div>
${languageBoot}
<script>${escapeInlineScript(sources.markdown)}</script>
<script>${escapeInlineScript(sources.docModel)}</script>
<script>${escapeInlineScript(sources.docWidgets)}</script>
${visuals}
<script>${escapeInlineScript(sources.slideWidgets)}</script>
<script>${escapeInlineScript(sources.docRenderer)}</script>
<script type="application/json" id="fmdoc-payload">${payload}</script>
<script>${escapeInlineScript(boot)}</script>
</body>
</html>`;
}
