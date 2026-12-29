// What a website or portal page looks like now, as the assistant sees it (website_page_view): the draft drawn by the
// renderer the editor, the portal and the published site use, at a computer's or a phone's width. Everything it needs is
// sent to the page and nothing is fetched, as with the pictures of a document's pages (documents/pdf.ts).

import { asObject, cleanText, type JsonObject } from "../agents/util.js";
import { inlineMedia } from "../documents/bundle.js";
import { DOCUMENT_BROWSER_ARGS, resolveBrowserExecutablePath } from "../documents/pdf.js";
import { buildRenderHarnessHtml, escapeInlineScript, readLibraryFile, renderHarnessPayload } from "../documents/render.js";
import { sendJsonToPage } from "../firstmeasure/pdf_runtime.js";
import { withSharedBrowser } from "../platform/shared_browser.js";
import { resolveSitePage } from "./service.js";

export const PAGE_PICTURE_WIDTHS = { desktop: 1200, phone: 390 } as const;
export type PagePictureDevice = keyof typeof PAGE_PICTURE_WIDTHS;
/** A picture as tall as a page can be: what is further down is in the next one. */
const PART_HEIGHT = { desktop: 1700, phone: 1600 } as const;

/** Pictures of a page's draft from the top down, up to four, and how many parts it has. `section` starts at that node. */
export async function webPagePictures(orgId: string, site: JsonObject, page: JsonObject, device: PagePictureDevice = "desktop", section = "") {
  const resolved = await resolveSitePage(orgId, site, page, "draft"), missing = new Set<string>();
  const input = {
    resolved_definition: asObject(await inlineMedia(orgId, resolved.definition, missing)), theme: {} as JsonObject,
    themeContext: { overrides: resolved.theme_vars } as JsonObject, widgetData: asObject(await inlineMedia(orgId, resolved.widget_data, missing)), scope: { params: {}, outputs: {} } as JsonObject
  };
  const [harness, widgets, portal] = await Promise.all([
    buildRenderHarnessHtml({ ...input, title: cleanText(page.title), deferPayload: true }), readLibraryFile("web-widgets/firstmate-web-widgets.js"),
    cleanText(site.site_kind) === "customer_portal" ? readLibraryFile("portal-widgets/firstmate-portal-widgets.js") : Promise.resolve("")
  ]);
  const extra = [widgets, portal].filter(Boolean).map((source) => `<script>${escapeInlineScript(source)}</script>`).join("\n");
  const html = harness.replace('<script type="application/json" id="fmdoc-payload">', () => `${extra}\n<script type="application/json" id="fmdoc-payload">`);
  const width = PAGE_PICTURE_WIDTHS[device], part = PART_HEIGHT[device];
  return await withSharedBrowser({ executablePath: await resolveBrowserExecutablePath(), args: DOCUMENT_BROWSER_ARGS }, async (browser) => {
    const tab = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: device === "phone" ? 1.25 : 0.9 });
    try {
      await tab.route("**/*", (route) => (/^(data:|blob:|about:)/.test(route.request().url()) ? route.continue() : route.abort()));
      await tab.setContent(html, { waitUntil: "domcontentloaded" });
      const key = await sendJsonToPage(tab, renderHarnessPayload(input));
      await tab.evaluate((key) => (window as unknown as { __fmdocStart: (key: string) => void }).__fmdocStart(key), key);
      await tab.waitForFunction(() => (window as Window & { __fmdocReady?: boolean }).__fmdocReady === true, undefined, { timeout: 20_000 }).catch(() => null);
      await tab.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(Array.from(document.images).map((image) => image.decode().catch(() => undefined)));
      });
      const { error, height, top } = await tab.evaluate((id) => {
        const node = id ? Array.from(document.querySelectorAll("[data-node-id]")).find((entry) => entry.getAttribute("data-node-id") === id) : null;
        return { error: (window as Window & { __fmdocError?: string }).__fmdocError || "", height: Math.ceil(document.documentElement.scrollHeight), top: node ? Math.floor(node.getBoundingClientRect().top + window.scrollY) : 0 };
      }, section);
      const images: string[] = [], parts = Math.max(1, Math.ceil((height - top) / part));
      for (let index = 0; index < Math.min(section ? 1 : 4, parts); index += 1) {
        const y = top + index * part, tall = Math.min(part, height - y);
        if (tall < 1) break;
        const bytes = await tab.screenshot({ type: "jpeg", quality: 78, fullPage: true, clip: { x: 0, y, width, height: tall } });
        images.push(`data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`);
      }
      return { images, parts, height, error };
    } finally {
      await tab.close().catch(() => undefined);
    }
  });
}
