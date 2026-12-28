// The theme button of the template editor: pointing at a theme draws the document in it and changes nothing; choosing is
// one edit (docs/architecture/document-templates.md, "The theme").
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { libraryTemplate, open } from "./helpers/template-editor-page.js";

const THEMES = ["thm_margin", "thm_clean", "thm_triangles"];
const start = async (run: (page: Page, shot: (name: string) => Promise<unknown>) => Promise<void>, chosen: string | null = null, viewport?: { width: number; height: number }) => {
  const definition = await libraryTemplate("tpl_instant_roofing_options");
  definition.theme_ref = chosen ? { theme_id: chosen } : null;
  return open(definition, run, viewport, { themes: THEMES, defaultTheme: "thm_margin" });
};
const state = (page: Page) => page.evaluate(() => {
  const w = window as any, e = w.handle.editor, canvas = document.querySelector(".fmde-canvas")!;
  return { doc: JSON.stringify(e.getDocument()), saves: w.__server.saves.length, status: document.querySelector("[data-editor-state]")?.textContent, undo: e.canUndo?.(), theme: e.getDocument().theme_ref?.theme_id || null,
    open: !!document.querySelector(".fmte-theme-list"), pages: document.querySelectorAll(".fmdoc-page").length, top: canvas.scrollTop,
    look: [...document.querySelectorAll(".fmde-stage .fmdoc-page .fmdoc-block")].slice(0, 25).map((block) => { const page = block.closest(".fmdoc-page")!.getBoundingClientRect(), box = block.getBoundingClientRect(), style = getComputedStyle(block.querySelector(".fmdoc-run") || block); return [Math.round(box.left - page.left), Math.round(box.top - page.top), style.fontFamily.slice(0, 12), style.fontSize, style.color].join(" "); }).join("|") };
});
const row = (page: Page, id: string) => page.locator(`.fmte-theme-list [data-theme="${id}"]`);
const quiet = (page: Page) => page.waitForTimeout(450);
const changed = (was: any, now: any) => Object.fromEntries(Object.keys(was).filter((key) => key !== "open" && was[key] !== now[key]).map((key) => [key, [String(was[key]).slice(0, 80), String(now[key]).slice(0, 80)]]));

for (const mode of ["doc", "visual", "view"]) test(`pointing at a theme shows it and leaves no trace (${mode})`, async () => {
  await start(async (page, shot) => {
    await page.evaluate((mode) => (window as any).handle.editor.setMode(mode), mode); await quiet(page);
    await page.evaluate(() => { document.querySelector(".fmde-canvas")!.scrollTop = 900; }); await quiet(page);
    const before = await state(page), button = page.locator(".fmte-theme");
    const at = await button.boundingBox();
    await button.click(); await quiet(page);
    if (mode === "doc") await shot("theme-open");
    assert.deepEqual(changed(before, await state(page)), {}, "opening the list changes nothing");
    assert.deepEqual(await page.locator(".fmte-theme-list [data-theme]").evaluateAll((rows) => rows.map((item) => [(item as HTMLElement).dataset.theme, item.getAttribute("aria-selected")])), [["", "true"], ...THEMES.map((id) => [id, "false"])]);
    await row(page, "thm_triangles").hover(); await quiet(page);
    if (mode === "doc") await shot("theme-hover");
    const during = await state(page);
    assert.notEqual(during.look, before.look, "the document is drawn in it");
    for (const key of ["doc", "saves", "status", "undo"] as const) assert.equal(during[key], before[key], key);
    assert.ok(during.open); assert.deepEqual(await button.boundingBox(), at, "the toolbar stays still");
    await page.mouse.move(640, 880); await quiet(page);
    assert.deepEqual(changed(before, await state(page)), {}, "leaving draws its own again, where it was");
    await row(page, "thm_clean").hover(); await quiet(page);
    await page.keyboard.press("Escape"); await quiet(page);
    const after = await state(page);
    assert.deepEqual(changed(before, after), {}); assert.equal(after.open, false);
  });
});

test("choosing is one edit, the company default is stored as following it, and Edit theme opens the one in use", async () => {
  await start(async (page) => {
    const before = await state(page);
    await page.locator(".fmte-theme").click();
    await row(page, "thm_triangles").click(); await quiet(page);
    let now = await state(page);
    assert.equal(now.theme, "thm_triangles"); assert.equal(now.open, false); assert.notEqual(now.look, before.look);
    assert.match(await page.locator(".fmte-theme").getAttribute("title") || "", /Triangles/);
    await page.evaluate(() => (window as any).handle.editor.undo()); await quiet(page);
    now = await state(page); assert.equal(now.doc, before.doc, "one step"); assert.equal(now.look, before.look);
    await page.evaluate(() => (window as any).handle.editor.redo()); await quiet(page);
    await page.locator(".fmte-theme").click(); await page.locator(".fmte-theme-edit").click();
    assert.equal(await page.evaluate(() => (window as any).__editTheme), "thm_triangles");
    await page.locator(".fmte-theme").click(); await row(page, "").click(); await quiet(page);
    assert.equal(await page.evaluate(() => (window as any).handle.editor.getDocument().theme_ref), null);
    await page.waitForFunction(() => (window as any).__server.saves.length > 0);
    assert.equal(await page.evaluate(() => (window as any).__server.saves.at(-1).definition.theme_ref), null);
  });
});

test("the arrow keys show themes as pointing does, and Enter chooses", async () => {
  await start(async (page) => {
    const before = await state(page);
    await page.locator(".fmte-theme").focus(); await page.keyboard.press("Enter"); await quiet(page);
    for (const _ of THEMES) await page.keyboard.press("ArrowDown");
    await quiet(page);
    const during = await state(page);
    assert.notEqual(during.look, before.look); assert.equal(during.doc, before.doc); assert.equal(during.saves, before.saves);
    await page.keyboard.press("Enter"); await quiet(page);
    assert.equal((await state(page)).theme, "thm_triangles");
  });
});

test("the assistant can show a theme, and on a touch screen a tap shows it and Use this theme chooses", async () => {
  await start(async (page, shot) => {
    const before = await state(page);
    await page.evaluate(() => (window as any).handle.focus({ theme: "thm_triangles" })); await quiet(page);
    let now = await state(page);
    assert.notEqual(now.look, before.look); assert.equal(now.doc, before.doc); assert.ok(now.open);
    await page.keyboard.press("Escape"); await quiet(page);
    assert.equal((await state(page)).look, before.look);
    await page.evaluate(() => (window as any).handle.focus({ theme: "default" }));
    const tap = (selector: string) => page.locator(selector).evaluate((element) => { for (const type of ["pointerdown", "pointerup", "click"]) element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch" })); });
    await tap('.fmte-theme-list [data-theme="thm_clean"]'); await quiet(page);
    await shot("theme-touch");
    now = await state(page); assert.ok(now.open); assert.equal(now.doc, before.doc);
    assert.ok(await row(page, "thm_clean").locator("[data-use]").isVisible());
    await tap('.fmte-theme-list [data-theme="thm_clean"] [data-use]'); await quiet(page);
    now = await state(page); assert.equal(now.theme, "thm_clean"); assert.equal(now.open, false);
  });
});

for (const [width, height] of [[820, 900], [390, 800]] as const) test(`the button gives way to the menu when there is no room (${width})`, async () => {
  await start(async (page, shot) => {
    await quiet(page); await shot(`theme-${width}`);
    const state_ = await page.evaluate(() => { const on = (selector: string) => { const item = document.querySelector(selector) as HTMLElement; return !!item?.offsetParent; }; return { theme: on(".fmte-theme"), menu: (window as any).handle.editor.toolsInMenu() }; });
    assert.equal(state_.theme, !state_.menu, JSON.stringify(state_));
    if (!state_.menu) return;
    await page.evaluate(() => (window as any).handle.editor.menuButton().click());
    await page.locator("button:visible", { hasText: /^\s*Theme\s*$/ }).first().click(); await quiet(page);
    assert.ok(await row(page, "thm_clean").isVisible()); await shot(`theme-${width}-open`);
  }, null, { width, height });
});
