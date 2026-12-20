// The "Due when you approve" box: whatever the amount, in every mode and at every zoom, nothing in it is drawn over
// anything else, and nothing beside or under it (the signature, Financing) is drawn over it either.
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { test } from "node:test";
import { settled, teach } from "./helpers/editor-monkey.js";
import { libraryTemplate, open } from "./helpers/template-editor-page.js";

const PAY = "nd_e0uf0nzvhpil0", ROW = "nd_e0uf0vtw2bal1";
const AMOUNTS = ["$0.00", "$5.00", "$5,770.50", "$123,456.78", "$12,345,678.90", "$1,234,567,890.12"];
const financing = { id: "nd_fin", type: "widget", name: "Financing", anchor: "flow", frame: { x: 0, y: 0, w: 258, h: 220, z: 0, layout: "flow" }, props: { widget: "doc.financing@1", config: { offer: "" } }, children: [] };
/** The proposal with Financing where it ships (after the boxes), or stacked under the payment box in its column. */
async function proposal(where: "after" | "under") {
  const definition: any = await libraryTemplate("tpl_instant_roofing_detailed");
  const find = (nodes: any[], id: string): any => { for (const node of nodes || []) { if (node.id === id) return node; const found = find(node.children, id); if (found) return found; } };
  const body = find(definition.pages, "nd_e0uezmqb4s4kd"), row = find(definition.pages, ROW);
  if (where === "after") body.children.push(structuredClone(financing));
  else { const pay = row.children.pop(); row.children.push({ id: "nd_due", type: "frame", name: "", anchor: "flow", frame: { x: 0, y: 0, w: 258, h: "auto", z: 0, layout: "flow" }, props: { flow: { direction: "column", gap: 10, padding: [0, 0, 0, 0], align: "stretch", wrap: false } }, children: [pay, structuredClone(financing)] }); }
  return definition;
}
/** Every pair of things drawn in the box that cross, and anything near it drawn over the box. */
const overlaps = (page: Page) => page.evaluate(([pay]) => {
  const found: string[] = [], box = [...document.querySelectorAll(`.fmde-stage [data-node-id="${pay}"]`)].find((element) => element.getClientRects().length)!;
  const name = (element: Element) => element.className && typeof element.className === "string" ? element.className.split(" ")[0] : element.tagName;
  const cross = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const parts = [...box.querySelectorAll(".fmdoc-pay-now > *, .fmdoc-pay-now-qr > *")].filter((element) => element.getClientRects().length && !element.querySelector(".fmdoc-pay-now-qr svg") || element.matches("svg"));
  const leaves = [...box.querySelectorAll(".fmdoc-pay-now-label, .fmdoc-pay-now-amount, .fmdoc-pay-now-note, .fmdoc-pay-now-qr svg, .fmdoc-pay-now-qr-hint, .fmdoc-pay-now-button")].filter((element) => element.getClientRects().length);
  void parts;
  const inner = (element: Element) => { const range = document.createRange(); range.selectNodeContents(element); const rects = [...range.getClientRects()]; return rects.length && !element.matches("svg") ? rects.reduce((a, b) => new DOMRect(Math.min(a.left, b.left), Math.min(a.top, b.top), Math.max(a.right, b.right) - Math.min(a.left, b.left), Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top))) : element.getBoundingClientRect(); };
  for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) if (cross(inner(leaves[i]!), inner(leaves[j]!))) found.push(`${name(leaves[i]!)} over ${name(leaves[j]!)}`);
  const outer = box.getBoundingClientRect();
  for (const leaf of leaves) { const at = inner(leaf); if (at.right > outer.right + 1 || at.left < outer.left - 1) found.push(`${name(leaf)} runs out of the box (${Math.round(at.left)}–${Math.round(at.right)} in ${Math.round(outer.left)}–${Math.round(outer.right)})`); }
  for (const other of document.querySelectorAll('.fmde-stage [data-node-id="nd_fin"], .fmde-stage [data-node-id="nd_e0uf0vp8ntekz"]')) {
    if (!other.getClientRects().length) continue;
    const drawn = [...other.querySelectorAll(".fmdoc-financing, .fmdoc-signature, .fmdoc-signature--box")].map((element) => element.getBoundingClientRect()).concat([other.getBoundingClientRect()]).slice(0, 1);
    for (const leaf of leaves) if (drawn.some((rect) => cross(rect, inner(leaf)))) found.push(`${other.getAttribute("data-node-id")} over ${name(leaf)}`);
  }
  return found;
}, [PAY]);

for (const where of ["after", "under"] as const) test(`nothing in the payment box is drawn over anything else, whatever the amount (Financing ${where} it)`, async () => {
  await open(await proposal(where), async (page, shot) => {
    await teach(page);
    for (const mode of ["doc", "visual", "preview"]) for (const zoom of [0.67, 1]) {
      await page.evaluate(([mode, zoom]) => { const editor = (window as any).handle.editor; editor.setMode(mode); editor.zoom(zoom); }, [mode, zoom] as const); await settled(page);
      await page.locator(`.fmde-stage [data-node-id="${PAY}"]`).first().scrollIntoViewIfNeeded();
      for (const amount of AMOUNTS) {
        // The amount as drawn, at every length an amount can have.
        await page.evaluate((amount) => { for (const element of document.querySelectorAll(".fmde-stage .fmdoc-pay-now-amount")) element.textContent = amount; }, amount);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.deepEqual(await overlaps(page), [], `${mode} at ${zoom * 100}% with ${amount}`);
        if (amount === "$5,770.50" && zoom === 0.67) await shot(`pay-box-${where}-${mode}`);
      }
    }
  });
});

/** As on BBB Roofing 2's draft: Financing set behind the text, put over the payment box. */
async function behindTheText() {
  const definition: any = await libraryTemplate("tpl_instant_roofing_detailed");
  definition.pages[0].children.unshift({ id: "nd_fin", type: "widget", name: "Financing", anchor: "page", frame: { x: 362, y: 527.91, w: 202, h: 216.09, z: 0, layout: "absolute", rotation: 0 }, props: { widget: "doc.financing@1", config: { offer: "" }, near: { id: ROW, part: 0, dy: 21.91 }, object_layout: "behind" }, children: [] });
  return definition;
}
const saved = (page: Page) => page.evaluate(() => JSON.stringify((window as any).handle.editor.getDocument()));
const where = (page: Page) => page.evaluate(() => { const M = (window as any).FMDocModel, d = (window as any).handle.editor.getDocument(), at = M.findNode(d, "nd_fin"), parent = at.parent; return { anchor: at.node.anchor, layout: at.node.props.object_layout, near: at.node.props.near || null, parent: parent ? parent.id : null, siblings: parent ? parent.children.map((node: any) => node.id) : [], grand: parent ? M.findNode(d, parent.id)?.parent?.id : null }; });
async function carry(page: Page, to: { x: number; y: number }, alt = false) {
  const fin = page.locator('.fmde-stage [data-node-id="nd_fin"]').first(), box = (await fin.boundingBox())!, from = { x: box.x + 20, y: box.y + box.height - 20 };
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  if (alt) await page.keyboard.down("Alt");
  for (let i = 1; i <= 10; i++) { await page.mouse.move(from.x + (to.x - from.x) * i / 10, from.y + (to.y - from.y) * i / 10); await page.waitForTimeout(30); }
  const line = await page.locator(".fmde-stage .fmde-doc-guide-drop").count();
  await page.mouse.up(); if (alt) await page.keyboard.up("Alt"); await settled(page);
  return line;
}

test("set behind the text, it is drawn under the words in every mode", async () => {
  await open(await behindTheText(), async (page) => {
    await teach(page);
    for (const mode of ["doc", "visual", "preview"]) {
      await page.evaluate((mode) => (window as any).handle.editor.setMode(mode), mode); await settled(page);
      await page.locator(`.fmde-stage [data-node-id="${PAY}"]`).first().scrollIntoViewIfNeeded();
      const order = await page.evaluate(() => {
        // Hit testing is paint order only for what can be hit: everything here can, for this check.
        const hit = document.createElement("style"); hit.textContent = ".fmde-stage *{pointer-events:auto!important}"; document.head.appendChild(hit);
        const found: string[] = [];
        for (const words of document.querySelectorAll(".fmde-stage .fmdoc-pay-now-amount, .fmde-stage .fmdoc-pay-now-note")) {
          const range = document.createRange(); range.selectNodeContents(words);
          for (const rect of range.getClientRects()) for (const f of [0.2, 0.5, 0.8]) {
            const stack = document.elementsFromPoint(rect.left + rect.width * f, rect.top + rect.height / 2).filter((element) => !element.closest(".fmde-overlay"));
            const fin = stack.findIndex((element) => element.closest('[data-node-id="nd_fin"]')), text = stack.findIndex((element) => element === words || words.contains(element));
            if (fin !== -1 && (text === -1 || fin < text)) found.push(`${words.className} at ${f}`);
          }
        }
        hit.remove();
        return found;
      });
      assert.deepEqual(order, [], `${mode}: what is behind the text is drawn under it`);
    }
  });
});

test("an item set behind the text, dragged onto the payment column, goes into the text there in one step; Alt keeps it floating", async () => {
  await open(await behindTheText(), async (page, shot) => {
    await teach(page);
    await page.evaluate(() => (window as any).handle.editor.zoom(0.67)); await settled(page);
    const before = await saved(page), pay = page.locator(`.fmde-stage [data-node-id="${PAY}"]`).first(); await pay.scrollIntoViewIfNeeded();
    let box = (await pay.boundingBox())!;
    // Under the payment box, in its column: stacked under it, a line showing where.
    assert.equal(await carry(page, { x: box.x + box.width / 2, y: box.y + box.height + 8 }), 1, "a line shows where it goes");
    let now = await where(page);
    assert.deepEqual([now.anchor, now.layout, now.near], ["flow", "flow", null]);
    assert.equal(now.grand, ROW, "in a column of the row"); assert.deepEqual(now.siblings, [PAY, "nd_fin"], "under the payment box");
    assert.deepEqual(await overlaps(page), [], "nothing over the payment box any more");
    await shot("financing-into-column");
    await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page);
    assert.equal(await saved(page), before, "one step");
    // Under the row, beside nothing: right after the row in the text.
    const row = (await page.locator(`.fmde-stage [data-node-id="${ROW}"]`).first().boundingBox())!;
    await carry(page, { x: row.x - 8, y: row.y + row.height + 10 });
    now = await where(page); assert.equal(now.siblings[now.siblings.indexOf(ROW) + 1], "nd_fin", "after the row"); assert.equal(now.anchor, "flow");
    await page.evaluate(() => (window as any).handle.editor.undo()); await settled(page); assert.equal(await saved(page), before);
    // Alt: it stays where it is put, behind the text.
    box = (await pay.boundingBox())!;
    assert.equal(await carry(page, { x: box.x + box.width / 2, y: box.y + box.height + 8 }, true), 0, "no line with Alt");
    now = await where(page); assert.deepEqual([now.anchor, now.layout], ["page", "behind"]);
  });
});
