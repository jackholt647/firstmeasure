// The arrow keys on a selected object in Doc (GP-724). One in the words (In line) or in the flow (Top and Bottom) is
// like a character: Left puts the caret just before it and Right just after, as Google Docs does, so Enter there adds
// lines before it. One in front of or behind the text moves.
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { test } from "node:test";
import { settled, teach } from "./helpers/editor-monkey.js";
import { libraryTemplate, open } from "./helpers/template-editor-page.js";

async function withWidget() {
  const definition: any = await libraryTemplate("tpl_change_order_default"); let body: any = null;
  (function find(nodes: any[]) { for (const node of nodes || []) { if (!body && node.type === "frame" && node.props?.page_region === "body") body = node; find(node.children); } })(definition.pages[0].children);
  body.children.splice(3, 0, { id: "nd_fin", type: "widget", name: "", anchor: "flow", frame: { x: 0, y: 0, w: 180, h: 96, z: 0 }, style: {}, locks: {}, visible: true, props: { widget: "doc.financing@1", config: {}, object_layout: "flow" } });
  return definition;
}
/** Where the caret is, next to the widget. */
const caret = (page: Page) => page.evaluate(() => {
  const sel = getSelection()!, fin = document.querySelector('.fmde-stage [data-node-id="nd_fin"]')!;
  if (!sel.rangeCount || !fin) return null;
  const range = sel.getRangeAt(0), at = range.startContainer as Node, element = (at.nodeType === 1 ? at : at.parentElement) as HTMLElement;
  return { collapsed: range.collapsed, inWords: !!element.closest(".fmde-docedit"), side: range.comparePoint(fin, 0) >= 0 ? "before" : "after", beside: fin.parentElement === element && (range.startOffset === [...element.childNodes].indexOf(fin) || range.startOffset === [...element.childNodes].indexOf(fin) + 1) };
});
const selected = (page: Page) => page.evaluate(() => (window as any).handle.editor.selection() as string[]);
const widget = (page: Page) => page.evaluate(() => {
  const doc = (window as any).handle.editor.getDocument(); let found: any = null, holder: any = null;
  (function walk(node: any) { if (!node) return; if (node.id === "nd_fin") found = node; for (const child of node.children || []) walk(child); })({ children: doc.pages });
  (function walk(node: any) { if (!node) return; if ((node.props?.blocks || []).some((block: any) => block.id === found.props.after_block)) holder = node; for (const child of node.children || []) walk(child); })({ children: doc.pages });
  return { anchor: found.anchor, frame: found.frame, after: found.props.after_block, offset: found.props.inline_offset, blocks: holder ? holder.props.blocks.map((block: any) => ({ id: block.id, text: block.runs.map((run: any) => run.text).join("") })) : [] };
});
const saved = (page: Page) => page.evaluate(() => JSON.stringify((window as any).handle.editor.getDocument()));

test("Left and Right on an object in the words or the flow put the caret beside it; Enter there adds lines above it; one in front of the text moves", async () => {
  await open(await withWidget(), async (page, shot) => {
    await teach(page);
    await page.evaluate(() => (window as any).handle.editor.setMode("doc")); await settled(page);
    const item = page.locator('.fmde-stage [data-node-id="nd_fin"]').first();
    const pick = async () => { await item.scrollIntoViewIfNeeded(); const at = (await item.boundingBox())!; await page.mouse.click(at.x + at.width / 2, at.y + 20); await page.waitForTimeout(250); assert.deepEqual(await selected(page), ["nd_fin"]); };
    const press = async (key: string) => { await page.keyboard.press(key); await page.waitForTimeout(150); };

    // Top and Bottom: the caret at the end of the words before it, or the start of the words after it.
    for (const [key, side] of [["ArrowLeft", "before"], ["ArrowRight", "after"], ["ArrowUp", "before"], ["ArrowDown", "after"]] as const) {
      await pick(); await press(key);
      const at = await caret(page);
      assert.deepEqual([await selected(page), at?.collapsed, at?.inWords, at?.side], [[], true, true, side], `flow, ${key}`);
    }

    // In line: the caret right beside it, in its own line.
    await pick(); await page.locator("[data-widget-layout=inline]:visible").first().dispatchEvent("click"); await settled(page);
    const start = await widget(page); assert.equal(start.anchor, "inline");
    for (const [key, side] of [["ArrowRight", "after"], ["ArrowLeft", "before"]] as const) {
      await pick(); await press(key);
      assert.deepEqual([await selected(page), await caret(page)], [[], { collapsed: true, inWords: true, side, beside: true }], `inline, ${key}`);
    }
    // Enter, twice: it goes down to a line of its own, then an empty line opens above it; its line's words stay where they
    // were, and the caret is still just before it.
    const down = () => item.evaluate((element) => element.getBoundingClientRect().top - element.closest(".fmdoc-page")!.getBoundingClientRect().top);
    const before = await saved(page), top = await down(); await shot("inline-before");
    await press("Enter"); await settled(page); await press("Enter"); await settled(page);
    const now = await widget(page), at = now.blocks.findIndex((block: any) => block.id === now.after);
    assert.equal(now.anchor, "inline");
    assert.deepEqual(now.blocks.slice(at - 1, at + 1).map((block: any) => block.text), ["", ""], JSON.stringify(now.blocks));
    assert.equal(now.blocks[at - 2]?.text, start.blocks.find((block: any) => block.id === start.after)?.text, "the words of its line stay where they were");
    assert.deepEqual(await caret(page), { collapsed: true, inWords: true, side: "before", beside: true });
    await shot("inline-after"); assert.ok(await down() > top + 8, `it moved down a line: ${top} to ${await down()}`);
    await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page); await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page);
    assert.equal(await saved(page), before, "each Enter is one undo");

    // In front of the text: the arrows move it, a point at a time, ten with Shift.
    await pick(); await page.locator("[data-widget-layout=front]:visible").first().dispatchEvent("click"); await settled(page); await pick();
    const from = (await widget(page)).frame;
    await press("ArrowRight"); await press("ArrowRight"); await page.keyboard.press("Shift+ArrowDown"); await settled(page);
    const to = (await widget(page)).frame;
    assert.deepEqual([Math.round(to.x - from.x), Math.round(to.y - from.y), await selected(page)], [2, 10, ["nd_fin"]]);
  });
});
