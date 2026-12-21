// Doc mode, like a word processor: a click anywhere on a page puts the caret at the nearest place in the text. What
// sits in the flow (a widget, a row of boxes) takes up lines, so there is always a place right after it, by mouse and
// by keyboard; where no words are there, an empty line is offered that is kept only once something is typed into it
// or a page break is put there, one step each. (docs/architecture/document-templates.md, "Clicking in a page")
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { test } from "node:test";
import { settled, teach } from "./helpers/editor-monkey.js";
import { libraryTemplate, open } from "./helpers/template-editor-page.js";

const ROW = "nd_e0uf0vtw2bal1", PAY = "nd_e0uf0nzvhpil0";
async function proposal() {
  const definition: any = await libraryTemplate("tpl_instant_roofing_detailed");
  const body = (function find(nodes: any[]): any { for (const node of nodes || []) { if (node.id === "nd_e0uezmqb4s4kd") return node; const found = find(node.children); if (found) return found; } })(definition.pages);
  // As on BBB Roofing 2's proposal: Financing after the signature and payment boxes, the last thing in the text.
  body.children.push({ id: "nd_fin", type: "widget", name: "Financing", anchor: "flow", frame: { x: 0, y: 0, w: 258, h: 220, z: 0, layout: "flow" }, props: { widget: "doc.financing@1", config: { offer: "" } }, children: [] });
  return definition;
}
const doc = (page: Page) => page.evaluate(() => JSON.stringify((window as any).handle.editor.getDocument()));
const caret = (page: Page) => page.evaluate(() => {
  const active = document.activeElement as HTMLElement, sel = getSelection()!;
  if (active?.classList.contains("fmde-after-slot")) return { slot: active.getAttribute("data-fmde-slot"), after: "" };
  const node = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode as Element : sel.anchorNode.parentElement)!.closest(".fmde-docedit");
  return { node: node?.getAttribute("data-node-id")?.replace(/::part\d+$/, "") || "", at: node ? (() => { const r = document.createRange(); r.selectNodeContents(node); r.setEnd(sel.anchorNode!, sel.anchorOffset); return r.toString().replace(/\u200b/g, "").length; })() : -1, length: (node?.textContent || "").replace(/\u200b/g, "").length };
});
const box = async (page: Page, id: string) => { const item = page.locator(`.fmde-stage [data-node-id="${id}"]`).last(); await item.scrollIntoViewIfNeeded(); return (await item.boundingBox())!; };
const order = (page: Page) => page.evaluate(() => { const M = (window as any).FMDocModel, at = M.findNode((window as any).handle.editor.getDocument(), "nd_fin"); return at.parent.children.map((node: any) => node.type === "page_break" ? "break" : node.type === "text" ? "text:" + JSON.stringify(node.props.blocks.map((b: any) => b.runs.map((r: any) => r.text).join(""))) : node.id).slice(-4); });
// What is typed is written to the template when the typing pauses.
const type = async (page: Page, words: string) => { await page.keyboard.type(words); await page.waitForTimeout(300); await settled(page); };
const pageOf = (page: Page, id: string) => page.evaluate((id) => { const pages = [...document.querySelectorAll(".fmde-stage .fmdoc-page")]; return pages.findIndex((p) => p.querySelector(`[data-node-id="${id}"]`)); }, id);

for (const zoom of [0.67, 1]) test(`a click anywhere on a page puts the caret in the text, after what sits in the flow too, at ${Math.round(zoom * 100)}%`, async () => {
  await open(await proposal(), async (page, shot) => {
    await teach(page);
    await page.evaluate((zoom) => (window as any).handle.editor.zoom(zoom), zoom); await settled(page);
    const before = await doc(page), tag = Math.round(zoom * 100);

    // Below the last thing on the page: an empty line after Financing. Typed into, it is a line of the template, one step.
    let fin = await box(page, "nd_fin");
    await page.mouse.click(fin.x + 20, fin.y + fin.height + 30); await settled(page);
    assert.deepEqual(await caret(page), { slot: "after", after: "" }, "below the last thing");
    assert.equal(await doc(page), before, "a click changes nothing");
    await shot(`caret-after-financing-${tag}`);
    await type(page, "Thank you");
    assert.deepEqual((await order(page)).slice(-2), [ "nd_fin", 'text:["Thank you"]' ]);
    assert.equal((await caret(page)).at, 9, "the caret after the words typed");
    await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page);
    assert.equal(await doc(page), before, "one undo takes the line and its words away");

    // Beside the signature and payment boxes, and in the gap between them and Financing: the place right after the row.
    let row = await box(page, ROW);
    await page.mouse.click(row.x - 12, row.y + row.height / 2); await settled(page);
    assert.deepEqual(await caret(page), { slot: "after", after: "" }, "beside the boxes");
    fin = await box(page, "nd_fin"); row = await box(page, ROW);
    await page.mouse.click(row.x + row.width - 6, (row.y + row.height + fin.y) / 2); await settled(page);
    assert.deepEqual(await caret(page), { slot: "after", after: "" }, "in the gap between the boxes and Financing");
    // A page break there: Financing starts the next page, one step.
    const pages = await page.locator(".fmde-stage .fmdoc-page").count(), rowPage = await pageOf(page, ROW);
    await page.keyboard.press("Control+Enter"); await settled(page);
    assert.deepEqual((await order(page)).slice(-3), [ROW, "break", "nd_fin"]);
    assert.equal(await pageOf(page, "nd_fin"), rowPage + 1, "Financing is on the next page");
    assert.equal(await page.locator(".fmde-stage .fmdoc-page").count(), pages + 1);
    assert.deepEqual(await caret(page), { slot: "before", after: "" }, "the caret goes with it, before Financing");
    assert.equal(await page.locator(".fmde-tray, .fmde-inspector:visible").filter({ hasText: "Signature" }).count(), 0, "no item's settings open for a click in the text");
    await shot(`page-break-before-financing-${tag}`);
    await type(page, "Paying over time");
    assert.deepEqual((await order(page)).slice(-3), ["break", 'text:["Paying over time"]', "nd_fin"]);
    await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page);
    await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page);
    assert.equal(await doc(page), before, "the break and the words are a step each");

    // Beside a widget in the middle of a page: the start of the words after it. In a gap between words: the nearest end.
    const lines = await box(page, "nd_proposal_lines");
    await page.mouse.click(lines.x - 12, lines.y + lines.height / 2); await settled(page);
    assert.deepEqual(await caret(page), { node: "nd_proposal_next_title", at: 0, length: (await caret(page)).length });
    const title = await box(page, "nd_proposal_terms_title"), words = await box(page, "nd_proposal_terms_hidden");
    // (the nearest line, at the same distance across, as in a word processor)
    await page.mouse.click(title.x + title.width - 2, title.y + title.height + 1); await settled(page);
    const top = await caret(page); assert.equal(top.node, "nd_proposal_terms_title"); assert.equal(top.at, top.length, "the end of the line above");
    await page.mouse.click(words.x + 1, words.y - 1); await settled(page);
    assert.deepEqual(await caret(page), { node: "nd_proposal_terms_hidden", at: 0, length: (await caret(page)).length }, "the start of the line below");
    assert.deepEqual(await page.evaluate(() => (window as any).handle.editor.selection()), [], "the room between them is not an item");

    // By keyboard: down from the last words goes past the boxes, then past Financing; up comes back.
    const signing = await box(page, "nd_proposal_approve_words");
    await page.mouse.click(signing.x + signing.width - 4, signing.y + signing.height / 2); await page.keyboard.press("End"); await settled(page);
    await page.keyboard.press("ArrowDown"); assert.deepEqual(await caret(page), { slot: "after", after: "" }, "after the boxes");
    await page.keyboard.press("ArrowDown"); assert.deepEqual(await caret(page), { slot: "after", after: "" }, "after Financing");
    await page.keyboard.press("ArrowUp"); await page.keyboard.press("ArrowUp");
    assert.equal((await caret(page)).node, "nd_proposal_approve_words");
    // Enter on an empty line, then away: nothing was written, nothing is kept.
    fin = await box(page, "nd_fin"); await page.mouse.click(fin.x + 20, fin.y + fin.height + 30); await page.keyboard.press("Enter"); await settled(page);
    await page.mouse.click(signing.x + 20, (await box(page, "nd_proposal_approve_words")).y + 6); await settled(page);
    assert.equal(await doc(page), before, "an empty line left behind is not kept");
    // Clicking on an item still takes the item.
    const pay = await box(page, PAY); await page.mouse.click(pay.x + pay.width / 2, pay.y + pay.height / 2); await settled(page);
    assert.deepEqual(await page.evaluate(() => (window as any).handle.editor.selection()), [PAY]);
  });
});

test("an empty line at the end of the text prints nothing", async () => {
  const definition = await proposal(), body = definition.pages[0].children.find((node: any) => node.id === "nd_e0uezmqb4s4kd");
  body.children.push({ id: "nd_empty", type: "text", anchor: "flow", frame: { x: 0, y: 0, w: 0, h: "auto", z: 0, layout: "flow" }, props: { blocks: [{ id: "b1", type: "paragraph", runs: [{ text: "" }] }, { id: "b2", type: "paragraph", runs: [{ text: "" }] }] }, children: [] });
  await open(definition, async (page) => {
    await teach(page);
    assert.equal(await page.locator('.fmde-stage [data-node-id="nd_empty"]').count(), 1, "the editor shows it, to type on");
    await page.locator(".fmde-modebtn", { hasText: "Preview" }).first().click(); await settled(page);
    assert.equal(await page.locator('.fmde-stage [data-node-id="nd_empty"]').count(), 0, "what the customer gets does not");
  });
});

// Insert › Widget puts the widget where the caret is (GP-689, Financing went in above the signature): on the empty line
// after the signature and payment boxes, not after the words the caret was last in; in a paragraph, right after that paragraph, not after the rest of
// its text box. One step each.
const around = (page: Page, id: string) => page.evaluate((id) => { const M = (window as any).FMDocModel, at = M.findNode((window as any).handle.editor.getDocument(), id); return at.parent.children.map((node: any) => node.type === "widget" && /^doc\.photo_grid@/.test(String(node.props.widget)) && !/^nd_(e0|proposal)/.test(node.id) ? "photos" : node.type === "text" && !/^nd_(e0|proposal|three$)/.test(node.id) ? "text:" + JSON.stringify(node.props.blocks.map((b: any) => b.runs.map((r: any) => r.text).join(""))) : node.id); }, id);
async function insertWidget(page: Page, name: string) {
  await page.evaluate(() => (window as any).handle.editor.menuButton().click());
  await page.locator(".fmde-menu-item", { hasText: /^Insert/ }).first().click();
  await page.locator(".fmde-menu-item", { hasText: /^Widget/ }).first().click();
  await page.locator(".fmde-submenu .fmde-menu-item", { hasText: name }).last().click();
  await settled(page);
}
test("Insert › Widget goes where the caret is: after the boxes, or right after the caret's paragraph", async () => {
  const definition: any = await libraryTemplate("tpl_instant_roofing_detailed");
  const body = (function find(nodes: any[]): any { for (const node of nodes || []) { if (node.id === "nd_e0uezmqb4s4kd") return node; const found = find(node.children); if (found) return found; } })(definition.pages);
  body.children.unshift({ id: "nd_three", type: "text", anchor: "flow", frame: { x: 0, y: 0, w: 0, h: "auto", z: 0, layout: "flow" }, props: { blocks: ["One", "Two", "Three"].map((text, i) => ({ id: "b" + i, type: "paragraph", runs: [{ text }] })) }, children: [] });
  await open(definition, async (page, shot) => {
    await teach(page);
    const before = await doc(page);
    // Words first, then the empty line below the boxes: the caret last in words must not decide where it goes.
    const words = await box(page, "nd_proposal_approve_words");
    await page.mouse.click(words.x + 20, words.y + 6); await settled(page);
    const row = await box(page, ROW);
    await page.mouse.click(row.x - 12, row.y + row.height / 2); await settled(page);
    assert.deepEqual(await caret(page), { slot: "after", after: "" }, "on the empty line after the boxes");
    await insertWidget(page, "Photos");
    const list = await around(page, ROW);
    assert.equal(list[list.indexOf(ROW) + 1], "photos", "right after the signature and payment boxes");
    assert.equal(list.filter((item: string) => item === "photos").length, 1);
    await shot("widget-after-signature");
    await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page);
    assert.equal(await doc(page), before, "one undo takes it away");

    // In the middle paragraph of a text box: after that paragraph, the rest of the box after the widget.
    const three = page.locator('.fmde-stage [data-node-id="nd_three"] .fmdoc-block').nth(1);
    await three.scrollIntoViewIfNeeded(); const two = (await three.boundingBox())!;
    await page.mouse.click(two.x + 4, two.y + two.height / 2); await settled(page);
    await insertWidget(page, "Photos");
    const split = await around(page, "nd_three"), at = split.indexOf("nd_three");
    assert.deepEqual(split.slice(at, at + 3), ["nd_three", "photos", 'text:["Three"]']);
    assert.deepEqual(await page.evaluate(() => { const M = (window as any).FMDocModel; return M.findNode((window as any).handle.editor.getDocument(), "nd_three").node.props.blocks.map((b: any) => b.runs.map((r: any) => r.text).join("")); }), ["One", "Two"]);
    await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page);
    assert.equal(await doc(page), before, "the split and the widget are one step");
  });
});
