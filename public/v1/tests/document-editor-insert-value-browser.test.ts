// Putting a value in the text: with "{", from the Insert menu and the words' own menu, turning words into one and one
// into words, and choosing where a widget's data comes from (docs/architecture/document-templates.md, "Filled-in values").
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { about, libraryTemplate, open } from "./helpers/template-editor-page.js";

const PHONE = "customer.phone", item = (expr: string, title: string, more = {}) => ({ expr, title, sample: "(555) 201-4477", type: "text", internal: false, hint: "", words: "", ...more });
const answer = async (what: string, body: any): Promise<unknown> => {
  if (what === "describe") return { variables: body.exprs.map((expr: string) => ({ ...about(expr), ...(expr === PHONE ? { title: "Customer phone" } : expr === "params.scope_items" ? { title: "Work being done" } : {}) })) };
  return { groups: [{ id: "customer", label: "Customer", items: body.accepts === "list" ? [item("params.options", "Options")] : [item(PHONE, "Customer phone"), item("account.name", "Agreement name", { definition_patch: { params: { account: { type: "object", pick: "latest" } } } })] }] };
};
const start = (run: (page: Page, shot: (name: string) => Promise<unknown>) => Promise<void>, template = "tpl_change_order_default") => libraryTemplate(template).then((definition) => open(definition, run, undefined, { variables: answer }));
const doc = (page: Page) => page.evaluate(() => JSON.stringify((window as any).handle.editor.getDocument()));
const undo = (page: Page) => page.evaluate(() => (window as any).handle.editor.undo());
const settle = (page: Page) => page.waitForTimeout(400);
const line = (page: Page) => page.evaluate(() => [...document.querySelectorAll(".fmde-stage .fmdoc-block")].map((block) => block.textContent!).find((words) => /in that agreement/.test(words)) || "");
/** Selects words in the line about the agreement; the same word twice is a caret before it. */
const select = (page: Page, from: string, to = "") => page.evaluate(([from, to]) => {
  const root = document.querySelector(".fmde-textedit-area") || document.querySelector(".fmde-stage")!;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let node: Node | null;
  while ((node = walk.nextNode())) { const at = node.nodeValue!.indexOf(from!); if (at === -1) continue; const surface = node.parentElement!.closest<HTMLElement>("[contenteditable=true]"); if (!surface) continue; surface.focus(); getSelection()!.setBaseAndExtent(node, at, node, to ? at + from!.length : at); return true; }
  return false;
}, [from, to]);
const list = (page: Page) => page.locator(".fmde-valuelist");
const value = (text: string, expr: string) => new RegExp(`"bind":"${expr.replace(/\./g, "\\.")}"`).test(text);

test("{ opens the list at the caret; what is chosen goes in there in one step and typing goes on after it", async () => {
  await start(async (page, shot) => {
    const before = await doc(page), words = await line(page);
    assert.ok(await select(page, "Everything else"));
    await page.keyboard.type("{"); await list(page).locator("[role=option]").first().waitFor();
    await shot("value-list");
    assert.equal(await doc(page), before, "opening it changes nothing");
    await page.keyboard.type("phone"); await page.keyboard.press("Enter"); await settle(page);
    assert.equal(await list(page).count(), 0);
    const after = await doc(page);
    assert.ok(value(after, PHONE)); assert.doesNotMatch(await line(page), /\{/);
    await page.keyboard.type(" now "); await settle(page);
    assert.match(await line(page), / now Everything else/);
    for (let tries = 0; tries < 8 && await doc(page) !== after; tries++) await undo(page);
    assert.equal(await doc(page), after); await undo(page); await settle(page);
    assert.equal(await doc(page), before, "one step"); assert.equal(await line(page), words);
  });
});

test("looking through the list changes nothing and is never saved: pointing, arrows, searching, scrolling, clicking away", async () => {
  await start(async (page) => {
    const before = await doc(page), quiet = async (what: string) => { await settle(page); assert.equal(await doc(page), before, what); };
    await select(page, "Everything else"); await page.keyboard.type("{"); const rows = list(page).locator("[role=option]"); await rows.first().waitFor();
    for (let at = 0; at < await rows.count() && at < 5; at += 1) { await rows.nth(at).hover(); await page.waitForTimeout(120); } await quiet("pointing");
    for (const key of ["ArrowDown", "ArrowDown", "ArrowUp"]) await page.keyboard.press(key); await quiet("arrows");
    await rows.last().hover(); await page.mouse.wheel(0, 300); await quiet("scrolling");
    await page.keyboard.type("phone"); await quiet("searching");
    await page.mouse.click(8, 700); await quiet("clicking away"); assert.equal(await list(page).count(), 0);
  });
});

test("Escape puts the { there, and clicking away puts nothing", async () => {
  await start(async (page) => {
    const words = await line(page);
    await select(page, "Everything else"); await page.keyboard.type("{"); await list(page).locator("[role=option]").first().waitFor();
    await page.mouse.click(8, 700); await settle(page);
    assert.equal(await list(page).count(), 0); assert.equal(await line(page), words);
    await select(page, "Everything else"); await page.keyboard.type("{"); await list(page).locator("[role=option]").first().waitFor();
    await page.keyboard.press("Escape"); await page.keyboard.type("x}"); await settle(page);
    assert.match(await line(page), /\{x\}Everything else/);
  });
});

test("words become a value with their look, with what its money is about, in one step; the value becomes words again", async () => {
  await start(async (page, shot) => {
    const before = await doc(page);
    assert.ok(await select(page, "Everything else", "all")); await page.keyboard.press("Control+b"); await settle(page);
    const bold = await doc(page);
    const at = await page.evaluate(() => { const box = getSelection()!.getRangeAt(0).getBoundingClientRect(); return { x: box.left + 8, y: box.top + box.height / 2 }; });
    await page.mouse.click(at.x, at.y, { button: "right" });
    await shot("value-menu");
    await page.locator(".fmde-menu-item", { hasText: "Make this a variable" }).click();
    await list(page).locator("[role=option]", { hasText: "Agreement name" }).click(); await settle(page);
    const made = JSON.parse(await doc(page)), run = JSON.stringify(made).match(/\{[^{}]*"bind":"account\.name"[^{}]*\}/)?.[0] || "";
    assert.match(run, /"weight":700/, run); assert.ok(made.params.account, "what the template asks for goes with it");
    assert.doesNotMatch(await line(page), /Everything else/);
    assert.equal(await page.locator(".fmde-fieldbox").count(), 1, "the new value is selected");
    await undo(page); await settle(page); assert.equal(await doc(page), bold, "one step"); await undo(page); await settle(page); assert.equal(await doc(page), before);
    // And a value into words.
    const name = page.locator(".fmde-stage .fmdoc-run--sample", { hasText: "Roof replacement" }).first();
    await name.click({ button: "right" }); await page.locator(".fmde-menu-item", { hasText: "Make this plain text" }).click();
    await settle(page);
    // The words it showed, with its look, as ordinary text: selected, no longer a variable, nothing asked.
    assert.match(await line(page), /Roof replacement/); assert.equal(await page.locator(".fmde-stage .fmdoc-run--sample", { hasText: "Roof replacement" }).count(), 0);
    assert.equal(await page.evaluate(() => getSelection()!.toString()), "Roof replacement", "the new words are selected");
    assert.equal(await page.locator('[data-field="words"]').count(), 0);
    const variables = (text: string) => text.split('"bind"').length + text.split("{{").length;
    assert.equal(variables(await doc(page)), variables(before) - 1, "one variable fewer");
    await undo(page); await settle(page); assert.equal(await doc(page), before, "one step brings the variable back");
  });
});

test("the same from the Insert menu and in a text box of the visual layout", async () => {
  await start(async (page) => {
    await select(page, "Everything else");
    await page.evaluate(() => (window as any).handle.editor.menuButton().click());
    await page.locator(".fmde-menu-item", { hasText: /^Insert/ }).first().click();
    await page.locator(".fmde-menu-item", { hasText: "Variable" }).first().click();
    await list(page).locator("[role=option]", { hasText: "Customer phone" }).click(); await settle(page);
    assert.ok(value(await doc(page), PHONE)); await undo(page); await settle(page);
    const before = await doc(page);
    await page.evaluate(() => (window as any).handle.editor.setMode("visual")); await settle(page);
    const at = await page.evaluate(() => { const walk = document.createTreeWalker(document.querySelector(".fmde-stage")!, NodeFilter.SHOW_TEXT); let node; while ((node = walk.nextNode())) if (/Everything else/.test(node.nodeValue!)) { const range = document.createRange(); range.selectNodeContents(node); const box = range.getClientRects()[0]!; return { x: box.left + 20, y: box.top + box.height / 2 }; } return null; });
    await page.mouse.dblclick(at!.x, at!.y); await page.locator(".fmde-textedit-area").waitFor();
    assert.ok(await select(page, "Everything else")); await page.keyboard.type("{");
    await list(page).locator("[role=option]", { hasText: "Customer phone" }).click(); await settle(page);
    assert.ok(value(await doc(page), PHONE)); assert.equal(await page.locator(".fmde-textedit-area").count(), 1, "still typing");
    await page.keyboard.type(" and"); await page.keyboard.press("Escape"); await settle(page);
    await undo(page); await undo(page); await settle(page); assert.equal(await doc(page), before);
  });
});

test("nothing in the editor shows a formula or a path: a widget's data is chosen by name", async () => {
  await start(async (page, shot) => {
    const field = await page.evaluateHandle(() => { const w = window as any; w.__given = []; return null; });
    await field.dispose();
    const shown = await page.evaluate(() => { const e = (window as any).handle.editor, box = e.renderSettingField({ key: "source", label: "Data source", kind: "binding" }, { source: "params.scope_items" }, (_: string, value: unknown) => (window as any).__given.push(value)); box.id = "probe"; Object.assign(box.style, { position: "fixed", left: "20px", top: "200px", width: "260px", zIndex: 9 }); document.body.append(box); return box.textContent; });
    assert.doesNotMatch(shown, /params|\{\{/);
    await page.locator("#probe", { hasText: "Work being done" }).waitFor();
    await page.locator("#probe .fmde-bindingfield-name").click(); await list(page).locator("[role=option]", { hasText: "Options" }).waitFor(); await shot("value-source");
    await list(page).locator("[role=option]", { hasText: "Options" }).click();
    assert.deepEqual(await page.evaluate(() => (window as any).__given), ["params.options"]);
    for (const [kind, value] of [["text", "{{coalesce(block.title, '')}}"], ["media", "{{block.media}}"], ["textarea", "{{params.notes}}"]] as const) {
      const words = await page.evaluate(([kind, value]) => { const box = (window as any).handle.editor.renderSettingField({ key: "x", label: "Setting", kind }, { x: value }, () => {}); return box.textContent + [...box.querySelectorAll("input,textarea")].map((input: any) => input.value).join(" "); }, [kind, value]);
      assert.doesNotMatch(words, /\{\{|coalesce|params\.|block\./, kind);
    }
  });
});
