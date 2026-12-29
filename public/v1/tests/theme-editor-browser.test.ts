// The theme editor (libraries/platform-widgets/theme-widgets.js): click a part of a sample page and its setting opens;
// the change shows on the page, saves itself, and is one step of undo. The server is a stub kept in the page.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";

const lib = (path: string) => readFile(new URL(`../../libraries/${path}`, import.meta.url), "utf8");
const FILES = ["doc-model/firstmate-doc-model.js", "doc-renderer/firstmate-doc-renderer.js", "doc-model/theme-sample.js", "editor-frame/editor-frame.js", "brand-kit/brand-kit.js", "platform-widgets/theme-widgets.js"];
const THEME = {
  tokens: { colors: { primary: { from: "org.branding.colors.primary", fallback: "#2563eb" }, accent: "#9ca3af", text: "#111827", muted: "#667085" }, fonts: { display: "Montserrat, sans-serif", body: "Montserrat, sans-serif" }, spacing: { gap_pt: 12 } },
  type_styles: {
    h1: { family: "var(--fm-display-font)", size_pt: 26, weight: 800, color: "var(--fm-text)" }, h2: { family: "var(--fm-display-font)", size_pt: 16, weight: 800, color: "var(--fm-text)" },
    body: { family: "var(--fm-body-font)", size_pt: 11, weight: 400, color: "var(--fm-text)" }
  },
  page_masters: [{ id: "m1", match: { role: "*" }, content_inset: { top: 72, right: 72, bottom: 72, left: 72 }, chrome: [{ id: "bar", type: "shape", visible: true, frame: { x: 0, y: 0, w: 36, h: 792, rotation: 0, z: 0, layout: "absolute" }, style: { fill: { type: "solid", color: "var(--fm-primary)" } }, props: { shape: "rect" } }] }]
};

let browser: Browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true }); });
after(async () => { await browser?.close(); });

async function open(run: (page: Page) => Promise<void>, { width = 1200, height = 800, touch = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setContent(`<body style="margin:0"><div id="host" style="height:100vh;display:flex;flex-direction:column"></div></body>`);
  await page.addStyleTag({ content: await lib("doc-renderer/doc-renderer.css") });
  await page.evaluate("globalThis.__name = (fn) => fn");
  await page.evaluate((theme) => {
    const w = window as any;
    w.saved = { published: theme, definition: theme, has_draft: false }; w.saves = 0; w.topics = {};
    const answer = () => structuredClone({ theme: { id: "t1", name: "Test", current_version: 1 }, ...w.saved });
    w.DocumentsAPI = { themes: {
      editing: async () => answer(),
      saveDraft: async (_o: string, _t: string, definition: unknown) => { w.saves += 1; w.saved = { ...w.saved, definition: structuredClone(definition), has_draft: true }; return answer(); },
      publishDraft: async () => { w.saved = { published: w.saved.definition, definition: w.saved.definition, has_draft: false }; return answer(); }
    } };
    w.PlatformRealtime = { subscribe: (_o: string, topic: string, fn: () => void) => { w.topics[topic] = fn; return () => {}; } };
    w.brand = { branding: { colors: { primary: "#992244", secondary: "#123456" } } };
    w.PlatformAPI = { orgs: { portalState: async () => ({}) }, branches: { get: async () => ({ data: w.brand }), save: async (_o: string, _b: string, data: unknown) => { w.brand = data; } }, branchModules: { get: async () => ({ data: {} }), save: async () => {} } };
  }, THEME);
  for (const file of FILES) await page.addScriptTag({ content: await lib(file) });
  await page.evaluate(() => { const w = window as any; w.editor = w.FirstMateThemeWidgets.mountEditor(document.querySelector("#host"), { orgId: "org", themeId: "t1" }); });
  await page.waitForSelector(".ftw-hot[data-ftw-target=h2]");
  await run(page);
  assert.deepEqual(errors, []);
  await context.close();
}
const css = (page: Page, sel: string, prop: string) => page.evaluate(({ sel, prop }) => (getComputedStyle(document.querySelector(`.ftw-render ${sel}`)!) as any)[prop], { sel, prop });
const title = (page: Page) => page.locator("[data-ftw-title]").textContent();
const saved = (page: Page) => page.evaluate(() => (window as any).saved.definition);
const flush = (page: Page) => page.evaluate(() => (window as any).editor.store.flush());

test("a click on the page opens exactly that setting; the change shows, glows and saves", async () => open(async (page) => {
  assert.equal(await page.locator(".ftw-editor").getAttribute("data-settings"), "closed");
  await page.locator(".ftw-hot[data-ftw-target=h2]").first().click();
  assert.equal(await title(page), "Heading 2");
  await page.locator('[data-set="stylefont:h2"]').selectOption("Georgia");
  await page.waitForSelector(".ftw-glow", { state: "attached" });
  assert.match(await css(page, "[data-style-ref=h2] .fmdoc-run", "fontFamily"), /Georgia/);

  await page.locator(".ftw-hot[data-ftw-target=table]").first().click();
  assert.equal(await title(page), "Tables");
  await page.locator('[data-set="color:table_header"][data-value="var(--fm-primary)"]').click();
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".ftw-render thead th")!).backgroundColor === "rgb(153, 34, 68)");
  assert.equal(await css(page, "thead th", "color"), "rgb(255, 255, 255)", "words that read on it");

  await page.locator(".ftw-hot[data-ftw-target=artwork]").click({ position: { x: 5, y: 60 } });
  assert.equal(await title(page), "Artwork");
  await page.locator('[data-ftw-page="pricing"]').click();
  await page.waitForSelector(".ftw-hot[data-ftw-target=total]");
  await page.locator(".ftw-hot[data-ftw-target=total]").click();
  assert.equal(await title(page), "Total");
  await flush(page);
  const definition = await saved(page);
  assert.match(definition.tokens.fonts.display, /Georgia/);
  assert.equal(definition.tokens.colors.table_header, "var(--fm-primary)");
}));

test("margins are dragged on the page, one drag is one undo, and Publish says what changes", async () => open(async (page) => {
  const edge = page.locator(".ftw-edge[data-edge=right]");
  const at = (await edge.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + 200);
  await page.mouse.down();
  for (let step = 1; step <= 5; step += 1) await page.mouse.move(at.x + at.width / 2 - step * 8, at.y + 200);
  await page.mouse.up();
  await page.waitForFunction(() => Number(document.querySelector(".ftw-edge[data-edge=right]")!.getAttribute("aria-valuenow")) > 1);
  const value = (now: string) => page.waitForFunction((now) => document.querySelector(".ftw-edge[data-edge=right]")!.getAttribute("aria-valuenow") === now, now);
  const moved = (await edge.getAttribute("aria-valuenow"))!;
  await page.keyboard.press("Control+z");
  await value("1");
  await page.keyboard.press("Control+Shift+z");
  await value(moved);
  await flush(page);
  assert.ok(Math.abs((await saved(page)).page_masters[0].content_inset.right - Number(moved) * 72) < 1);

  const publish = page.getByRole("button", { name: "Publish", exact: true });
  const words = await publish.evaluate((el) => el.getAttribute("data-fm-tooltip") || (el as HTMLElement).title);
  assert.equal(words, "Margins. New documents use it. Documents already sent stay as they are.");
  await publish.click();
  await page.waitForFunction(() => (window as any).saved.has_draft === false);
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((el) => /Publish/.test(el.textContent + (el.getAttribute("aria-label") || "")) && el.disabled));
}));

test("a change by the assistant is shown on the page that has it and is one step of undo", async () => open(async (page) => {
  await page.evaluate(() => {
    const w = window as any, definition = structuredClone(w.saved.definition);
    definition.type_styles.total = { family: "var(--fm-display-font)", size_pt: 30, weight: 800, color: "var(--fm-primary)" };
    w.saved = { ...w.saved, definition, has_draft: true };
    w.topics["documents.theme.t1"]();
  });
  await page.waitForFunction(() => document.querySelector('[data-ftw-page="pricing"]')?.getAttribute("aria-selected") === "true");
  await page.waitForSelector(".ftw-glow", { state: "attached" });
  assert.equal(await css(page, "[data-style-ref=total] .fmdoc-run", "fontSize"), "40px");
  await page.keyboard.press("Control+z");
  await flush(page);
  assert.equal((await saved(page)).type_styles.total, undefined);
}));

test("the website page is the company's brand: its colors change there, with the same undo", async () => open(async (page) => {
  await page.locator('[data-ftw-page="website"]').click();
  await page.locator(".ftw-hot[data-ftw-target=brand]").first().click();
  assert.equal(await title(page), "Brand");
  await page.locator('[data-set="brand:primary"]').fill("#0f766e");
  await page.waitForFunction(() => (window as any).brand.branding.colors.primary === "#0F766E");
  assert.equal(await page.evaluate(() => (window as any).saves), 0, "the theme itself did not change");
  await page.keyboard.press("Control+z");
  await page.waitForFunction(() => (window as any).brand.branding.colors.primary === "#992244");
}));

test("the settings alone: the whole list, one part of it, and never a redraw under a field in use", async () => open(async (page) => {
  await page.locator("[data-ftw-tool=settings]").click();
  assert.equal(await title(page), "Theme");
  assert.deepEqual(await page.locator(".ftw-item b").allTextContents(), ["Page", "Margins", "Artwork", "Colors", "Fonts", "Heading 1", "Heading 2", "Body", "Caption", "Legal", "Total", "Tables"]);
  // The assistant points at a part of it.
  await page.evaluate(() => (window as any).editor.focus({ groups: "table" }));
  assert.equal(await title(page), "Tables");
  await page.evaluate(() => (window as any).editor.focus({ groups: "layout" }));
  await page.locator('[data-set="margin:top"]').fill("1.3");
  await page.evaluate(() => { const w = window as any; w.saved = structuredClone(w.saved); w.saved.definition.tokens.spacing.gap_pt = 20; w.topics["documents.theme.t1"](); });
  await page.waitForFunction(() => (window as any).editor.store.def.tokens.spacing.gap_pt === 20);
  assert.deepEqual(await page.evaluate(() => { const el = document.activeElement as HTMLInputElement; return [el.dataset.set, el.value]; }), ["margin:top", "1.3"]);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".ftw-editor").getAttribute("data-settings"), "closed");
}));

test("on a phone the page stays in view over its settings, with nothing wider than the screen", async () => open(async (page) => {
  await page.locator(".ftw-hot[data-ftw-target=table]").first().tap();
  await page.waitForTimeout(700);
  const [spot, tray] = [await page.locator(".ftw-hot[data-ftw-target=table]").first().boundingBox(), await page.locator(".ftw-settings").boundingBox()];
  assert.ok(spot!.y >= 0 && spot!.y < tray!.y, "what was tapped is above the settings");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector(".ftw-stage")!.scrollWidth <= document.querySelector(".ftw-stage")!.clientWidth + 1), true);
}, { width: 390, height: 700, touch: true }));
