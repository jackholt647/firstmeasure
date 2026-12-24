// Several things selected at once in Doc (GP-737): Ctrl adds or takes away a paragraph, a filled-in value or an item,
// Shift and a drag take everything between, and what is done is done to all of it in one step
// (docs/architecture/document-templates.md, "Several at once").
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { libraryTemplate, open } from "./helpers/template-editor-page.js";

const LABELS = ["nd_e0uej8tauyb1i", "nd_e0uejz1wwgc1p", "nd_e0uej6m1bvt1w"], TOTALS = ["nd_e0uej77b5jt1l", "nd_e0uej9nht7s1s", "nd_e0uejdbyj741z"], LOGO = "nd_e0ueh14hrune", NOTE = "nd_e0uejds3dzi1b", TITLE = "nd_e0uejqguos11f";
const editor = (page: Page, run: string) => page.evaluate((run) => (0, eval)(`(() => { const e = window.handle.editor; return ${run}; })()`), run) as Promise<any>;
const settled = (page: Page) => page.waitForTimeout(350);
const saved = async (page: Page) => JSON.stringify(await editor(page, "e.getDocument()"));
const node = (doc: string, id: string) => { let found: any = null; (function walk(value: any) { if (value?.id === id) found = value; for (const child of value?.children || []) walk(child); })({ children: JSON.parse(doc).pages }); return found; };
const runs = (doc: string, id: string): any[] => node(doc, id).props.blocks.flatMap((block: any) => block.runs);
const words = (doc: string, id: string) => node(doc, id)?.props.blocks.map((block: any) => block.runs.map((run: any) => run.text).join("")) as string[] | undefined;
const at = (page: Page, id: string) => page.locator(`.fmde-stage [data-node-id="${id}"]`).first();
const value = (page: Page, id: string) => at(page, id).locator(".fmdoc-run--sample").first();
const seen = (page: Page) => page.evaluate(() => ({ values: document.querySelectorAll(".fmde-fieldbox").length, lines: document.querySelectorAll(".fmde-textbox").length, items: (window as any).handle.editor.selection() as string[] }));
const right = async (page: Page, what: string) => assert.deepEqual(await editor(page, "e.outlineProblems()"), [], what);
/** Does something, and one undo takes all of it back. Returns what it made. */
async function step(page: Page, what: string, act: () => Promise<unknown>) {
  const was = await saved(page); await act(); await settled(page); const now = await saved(page);
  assert.notEqual(now, was, `${what} did something`); await right(page, what);
  await editor(page, "e.undo()"); await settled(page); assert.equal(await saved(page), was, `${what} is one step`); await right(page, `${what}, undone`);
  return now;
}
const CTRL = { modifiers: ["Control" as const] }, SHIFT = { modifiers: ["Shift" as const] };
const invoice = async (run: (page: Page, shot: (name: string) => Promise<unknown>) => Promise<void>) => open(await libraryTemplate("tpl_invoice_default"), run);

test("Ctrl takes the three totals one by one; bold, italic, size and Delete reach all of them, one step each", async () => {
  await invoice(async (page, shot) => {
    await value(page, TOTALS[0]!).click(); await settled(page);
    for (const id of TOTALS.slice(1)) { await value(page, id).click(CTRL); await settled(page); }
    assert.deepEqual(await seen(page), { values: 3, lines: 0, items: [] }); await right(page, "three values");
    assert.match(await page.locator(".fmde-tray").innerText(), /^\s*3 items/); await shot("several-totals");
    const every = (doc: string, is: (run: any) => boolean) => TOTALS.every((id) => runs(doc, id).every(is)) && LABELS.every((id) => !runs(doc, id).some(is));
    assert.ok(every(await step(page, "bold", () => page.keyboard.press("Control+b")), (run) => run.weight === 700));
    assert.ok(every(await step(page, "italic, from the tray", () => page.locator('.fmde-tray [title^="Italic"]').click()), (run) => run.italic === true));
    assert.ok(every(await step(page, "size", () => page.locator('.fmde-toolbar [title="Increase font size"]').click()), (run) => run.font?.size_pt > 9));
    assert.deepEqual((await seen(page)).values, 3, "still selected");
    // A toggle takes all of them one way: on, unless every one has it.
    await page.keyboard.press("Control+b"); await settled(page); await page.keyboard.press("Control+b"); await settled(page);
    const plain = await saved(page); assert.ok(TOTALS.every((id) => runs(plain, id).every((run) => run.weight === 400)), "off again for all three");
    // Again on one lets go of it.
    await value(page, TOTALS[1]!).click(CTRL); await settled(page); assert.equal((await seen(page)).values, 2);
    await value(page, TOTALS[1]!).click(CTRL); await settled(page); assert.equal((await seen(page)).values, 3);
    const gone = await step(page, "Delete", () => page.keyboard.press("Delete"));
    assert.deepEqual(TOTALS.map((id) => words(gone, id)), [[""], [""], [""]], "the cells stay, so the labels keep their place");
    assert.deepEqual(words(gone, LABELS[1]!), ["Payments received"]);
  });
});

test("Shift from one total to another takes that column; from a label it takes everything between", async () => {
  await invoice(async (page, shot) => {
    await value(page, TOTALS[0]!).click(); await settled(page); await value(page, TOTALS[2]!).click(SHIFT); await settled(page);
    assert.deepEqual(await seen(page), { values: 3, lines: 0, items: [] });
    await at(page, TITLE).click({ position: { x: 1, y: 10 } }); await page.keyboard.press("Home"); await value(page, TOTALS[2]!).click(SHIFT); await settled(page); await shot("several-between");
    const bold = await step(page, "italic", () => page.keyboard.press("Control+i"));
    assert.ok([TITLE, ...LABELS, ...TOTALS].every((id) => runs(bold, id).filter((run) => run.text).every((run) => run.italic === true)));
    assert.ok(!runs(bold, NOTE)[0].italic);
    // Shift again goes on from the same beginning.
    await value(page, TOTALS[0]!).click(SHIFT); await settled(page); assert.equal((await seen(page)).values >= 1, true);
    await value(page, TOTALS[2]!).click(SHIFT); await settled(page);
    const gone = await step(page, "Delete", () => page.keyboard.press("Delete"));
    assert.deepEqual([TITLE, ...LABELS, ...TOTALS].filter((id) => node(gone, id)), [], "rows picked whole go");
    assert.equal(await page.locator(".fmde-textbox,.fmde-fieldbox").count(), 0);
  });
});

test("words and items together, from the keyboard, the menu and the mouse", async () => {
  await invoice(async (page, shot) => {
    await at(page, LOGO).click(); await settled(page); await at(page, LABELS[1]!).click(CTRL); await settled(page); await value(page, NOTE).click(CTRL); await settled(page);
    assert.deepEqual(await seen(page), { values: 1, lines: 1, items: [LOGO] }); await right(page, "an item, words and a value"); await shot("several-mixed");
    const gone = await step(page, "Delete", () => page.keyboard.press("Delete"));
    assert.deepEqual([node(gone, LOGO), node(gone, NOTE), words(gone, LABELS[1]!)], [null, null, [""]]);
    // The menu keeps what is selected and acts on it.
    await at(page, LABELS[1]!).click(); await settled(page); await at(page, LABELS[0]!).click(CTRL); await settled(page); await at(page, LABELS[2]!).click(CTRL); await settled(page);
    await at(page, LABELS[0]!).click({ button: "right", position: { x: 20, y: 6 } }); await page.waitForTimeout(100);
    const under = await step(page, "Underline, from the menu", () => page.locator(".fmde-menu .fmde-menu-item", { hasText: "Underline" }).click());
    assert.deepEqual(LABELS.map((id) => runs(under, id).some((run) => run.underline)), [true, false, true]);
    // A plain click lets go of all of it, and typing goes on where it was.
    await at(page, LABELS[1]!).click(); await settled(page); assert.deepEqual(await seen(page), { values: 0, lines: 0, items: [] });
    // A drag goes past the end of the words it began in.
    const from = (await at(page, TITLE).boundingBox())!, to = (await at(page, LABELS[2]!).boundingBox())!;
    await page.mouse.move(from.x + 1, from.y + from.height / 2); await page.mouse.down(); await page.mouse.move(from.x + 60, from.y + from.height / 2, { steps: 3 }); await page.mouse.move(to.x + 60, to.y + 6, { steps: 8 }); await page.waitForTimeout(100); await page.mouse.up(); await settled(page);
    const held = await seen(page); assert.ok(held.lines >= 4 && held.values >= 2, JSON.stringify(held)); await right(page, "dragged"); await shot("several-dragged");
    await page.keyboard.press("Escape"); await settled(page); assert.deepEqual(await seen(page), { values: 0, lines: 0, items: [] });
    assert.ok(await page.evaluate(() => !!document.activeElement!.closest(".fmde-docedit")), "the caret is back in the text");
  });
});

/** Three paragraphs of the body, one after another. */
async function paragraphs() {
  const definition: any = await libraryTemplate("tpl_invoice_default"), body = definition.pages[0].children.find((item: any) => item.props?.page_region === "body");
  const text = (id: string, says: string) => ({ id, type: "text", name: "Text", anchor: "flow", frame: { x: 0, y: 0, w: 0, h: "auto", z: 0, layout: "flow" }, style: {}, locks: {}, visible: true, props: { blocks: [{ id: `blk_${id}`, type: "paragraph", runs: [{ text: says }] }], valign: "top", auto_fit: false, line_height: 1.4, letter_spacing: 0 } });
  body.children.splice(1, 0, text("nd_one", "First words here"), text("nd_two", "Second words here"), text("nd_three", "Third words here"));
  return definition;
}

test("a stretch of paragraphs is one piece of text: deleted, typed over, aligned, copied and pasted", async () => {
  await open(await paragraphs(), async (page) => {
    const pick = async () => { await at(page, "nd_one").click({ position: { x: 2, y: 8 } }); await page.keyboard.press("Home"); for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight"); const box = (await at(page, "nd_three").boundingBox())!; await page.keyboard.down("Shift"); await page.mouse.click(box.x + 1, box.y + 8); for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight"); await page.keyboard.up("Shift"); await settled(page); };
    await pick(); assert.deepEqual(await seen(page), { values: 0, lines: 3, items: [] });
    const gone = await step(page, "Delete", () => page.keyboard.press("Backspace"));
    assert.deepEqual([words(gone, "nd_one"), node(gone, "nd_two"), node(gone, "nd_three")], [["First words here"], null, null]);
    await pick(); const typed = await step(page, "typing over it", () => page.keyboard.type("X")); assert.deepEqual([words(typed, "nd_one"), node(typed, "nd_two")], [["First Xwords here"], null]);
    await pick(); const middle = await step(page, "alignment", () => page.keyboard.press("Control+Shift+E"));
    assert.deepEqual(["nd_one", "nd_two", "nd_three"].map((id) => node(middle, id).props.blocks[0].align), ["center", "center", "center"]);
    // Past the end of one paragraph with Shift and Down, and back again.
    await at(page, "nd_one").click({ position: { x: 2, y: 8 } }); await page.keyboard.press("Home"); await page.keyboard.press("Shift+ArrowDown"); await page.keyboard.press("Shift+ArrowDown"); await settled(page);
    assert.equal((await seen(page)).lines, 2); await page.keyboard.press("Shift+ArrowUp"); await page.keyboard.press("Shift+ArrowUp"); await settled(page); assert.equal((await seen(page)).lines, 0);
    // The events carry what a person's copy would (the browser's own clipboard needs a secure page).
    await pick(); const clip = await page.evaluate(() => { const data = (window as any).__clip = new DataTransfer(), event = new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }); document.activeElement!.dispatchEvent(event); return [event.defaultPrevented, data.getData("text/plain")]; });
    assert.deepEqual(clip, [true, "words here\nSecond words here\nThird "]);
    await at(page, "nd_three").click({ position: { x: 2, y: 8 } }); await page.keyboard.press("End"); await settled(page);
    const pasted = await step(page, "paste", () => page.evaluate(() => { const sel = getSelection()!, on = sel.anchorNode!.nodeType === 1 ? sel.anchorNode as Element : sel.anchorNode!.parentElement!; on.dispatchEvent(new ClipboardEvent("paste", { clipboardData: (window as any).__clip, bubbles: true, cancelable: true })); }));
    assert.deepEqual(words(pasted, "nd_three"), ["Third words herewords here", "Second words here", "Third "]);
  });
});

test("Ctrl adds to a selection in Visual too, as Shift does", async () => {
  await invoice(async (page) => {
    await editor(page, "e.setMode('visual')"); await settled(page);
    const click = async (id: string, key?: string) => { const box = (await at(page, id).boundingBox())!; if (key) await page.keyboard.down(key); await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); if (key) await page.keyboard.up(key); await settled(page); };
    await click(LOGO); await click("nd_e0uejzr6tdl22", "Control"); assert.deepEqual((await seen(page)).items, [LOGO, "nd_e0uejzr6tdl22"]);
    await click(LOGO, "Control"); assert.deepEqual((await seen(page)).items, ["nd_e0uejzr6tdl22"]); await right(page, "Visual");
  });
});
