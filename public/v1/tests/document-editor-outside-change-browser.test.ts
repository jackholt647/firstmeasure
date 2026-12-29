// A change made from outside the editor (the assistant, another page) is one step here: it comes into view, it is undone
// and redone like any other, and what the person did before it can still be undone (docs/architecture/visual-editors.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { libraryTemplate, open } from "./helpers/template-editor-page.js";

const doc = (page: Page) => page.evaluate(() => JSON.stringify((window as any).handle.editor.getDocument()));
const call = (page: Page, name: "undo" | "redo") => page.evaluate((name) => (window as any).handle.editor[name](), name);
/** Changes the last words of the document the way the assistant's saved change arrives, and says which paragraph that was. */
const outside = (page: Page) => page.evaluate(() => {
  const editor = (window as any).handle.editor, next = editor.getDocument(); let last: any = null;
  (window as any).FMDocModel.walkNodes(next, (node: any) => { if (node.type === "text" && node.props?.blocks?.length && !/header|footer/.test(node.id)) last = node.props.blocks.at(-1); });
  last.runs = [{ text: "Written by the assistant" }];
  editor.setDocument(next, { source: "agent" });
  return last.id as string;
});

test("a change from outside is one step, and earlier steps stay undoable", async () => {
  await open(await libraryTemplate("tpl_change_order_default"), async (page) => {
    const first = await doc(page);
    await page.evaluate(() => { const editor = (window as any).handle.editor; editor.apply({ type: "doc.set", prop: "metadata.note", value: "mine" }); });
    const mine = await doc(page); assert.notEqual(mine, first);
    await outside(page); const theirs = await doc(page); assert.match(theirs, /Written by the assistant/);
    await call(page, "undo"); assert.equal(await doc(page), mine, "one step takes the whole change back");
    await call(page, "redo"); assert.equal(await doc(page), theirs);
    await call(page, "undo"); await call(page, "undo"); assert.equal(await doc(page), first, "and what was done before it");
  });
});

test("all the assistant saves for one request is one step; the next request, or what the person did between, is another", async () => {
  await open(await libraryTemplate("tpl_change_order_default"), async (page) => {
    const saves = (words: string, turn: string) => page.evaluate(({ words, turn }) => {
      const editor = (window as any).handle.editor, next = editor.getDocument(); let last: any = null;
      ((window as any).FirstMateEditorFrame ||= {}).turn = () => turn;
      (window as any).FMDocModel.walkNodes(next, (node: any) => { if (node.type === "text" && node.props?.blocks?.length && !/header|footer/.test(node.id)) last = node.props.blocks.at(-1); });
      last.runs = [{ text: words }]; editor.setDocument(next, { source: "agent" });
    }, { words, turn });
    const first = await doc(page);
    await saves("A heading", "turn:1"); await saves("A heading and its words", "turn:1"); const done = await doc(page);
    await call(page, "undo"); assert.equal(await doc(page), first, "both saves go back at once");
    await call(page, "redo"); assert.equal(await doc(page), done, "and come again at once");
    await saves("Something else", "turn:2"); await call(page, "undo"); assert.equal(await doc(page), done, "another request is another step");
    await page.evaluate(() => { const editor = (window as any).handle.editor; editor.apply({ type: "doc.set", prop: "metadata.note", value: "mine" }); });
    const mine = await doc(page);
    await saves("Written after", "turn:1"); await call(page, "undo"); assert.equal(await doc(page), mine, "what the person did stays");
  });
});

test("the same document again is not a step", async () => {
  await open(await libraryTemplate("tpl_change_order_default"), async (page) => {
    await page.evaluate(() => { const editor = (window as any).handle.editor; editor.setDocument(editor.getDocument(), { source: "agent" }); });
    assert.equal(await call(page, "undo"), false);
  });
});

test("what changed is brought into view", async () => {
  await open(await libraryTemplate("tpl_change_order_default"), async (page) => {
    const id = await outside(page);
    await page.waitForFunction((id) => { const box = document.querySelector(`.fmde-stage [data-block-id="${id}"]`)?.getBoundingClientRect(), view = document.querySelector(".fmde-canvas")!.getBoundingClientRect(); return !!box && box.top >= view.top && box.bottom <= view.bottom; }, id);
  }, { width: 1280, height: 520 });
});
