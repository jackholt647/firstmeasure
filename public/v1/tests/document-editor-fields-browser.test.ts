// A value the document fills in, as one item in the text: clicked, formatted, moved past, copied, removed and changed
// in the settings tray (docs/architecture/document-templates.md, "Filled-in values").
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { about, libraryTemplate, open } from "./helpers/template-editor-page.js";

const answer = async (what: string, body: any): Promise<unknown> => {
  if (what === "describe") return { variables: body.exprs.map(about) };
  const expr = `coalesce(params.customer.${body.change.choice}, 'Customer')`;
  return { expr, definition_patch: { params: { account: { type: "object", pick: "latest" } } }, variable: about(expr), part: null };
};

const editor = (page: Page, run: string) => page.evaluate((run) => (0, eval)(`(() => { const e = window.handle.editor, M = window.FMDocModel; return ${run}; })()`), run) as Promise<any>;
const saved = (page: Page) => editor(page, "e.getDocument()");
const settled = async (page: Page) => { await page.waitForTimeout(350); };
const problems = (page: Page) => editor(page, "e.outlineProblems()");
/** Every run that prints `expr`, from what would be saved. */
const printed = (doc: any, expr: RegExp) => { const found: any[] = []; (function walk(value: any) { if (Array.isArray(value)) value.forEach(walk); else if (value && typeof value === "object") { if ((typeof value.bind === "string" && expr.test(value.bind)) || (typeof value.text === "string" && value.text.includes("{{") && expr.test(value.text))) found.push(value); Object.values(value).forEach(walk); } })(doc.pages); return found; };
const value = (page: Page, text: string) => page.locator(".fmde-stage .fmdoc-run--sample", { hasText: text }).first();
const start = async (run: (page: Page, shot: (name: string) => Promise<unknown>) => Promise<void>) => open(await libraryTemplate("tpl_change_order_default"), run, undefined, { variables: answer });
const picked = (page: Page) => page.evaluate(() => { const boxes = [...document.querySelectorAll(".fmde-fieldbox")], sel = getSelection()!; return { boxes: boxes.length, words: sel.toString().trim(), collapsed: sel.isCollapsed }; });
const NAME = /customer\.name/;

test("one click takes the whole value, and the toolbar formats it in one step each", async () => {
  await start(async (page, shot) => {
    const before = await saved(page), name = value(page, "Jordan Ellis");
    await name.click(); await settled(page);
    assert.deepEqual(await picked(page), { boxes: 1, words: "Jordan Ellis", collapsed: false });
    assert.deepEqual(await problems(page), []);
    await shot("field-selected");
    let now_ = before; const look = () => printed(now_, NAME)[0];
    const steps: [string, () => Promise<unknown>, (run: any) => boolean][] = [
      ["bold off", () => page.keyboard.press("Control+b"), (run) => run.weight === 400],
      ["italic", () => page.locator('.fmde-toolbar [title^="Italic"]').first().click(), (run) => run.italic === true],
      ["underline", () => page.keyboard.press("Control+u"), (run) => run.underline === true],
      ["size", () => editor(page, "document.querySelector('.fmde-doc-size-up,[title=\"Increase font size\"]')?.click()"), (run) => Number(run.font?.size_pt || run.size_pt) > 11]
    ];
    for (const [what, act, right] of steps) {
      const was = JSON.stringify(await saved(page)); await act(); await settled(page); now_ = await saved(page);
      assert.ok(right(look()), `${what}: ${JSON.stringify(look())}`);
      assert.deepEqual(await picked(page), { boxes: 1, words: "Jordan Ellis", collapsed: false }, `${what}: still selected`);
      assert.deepEqual(await problems(page), [], what);
      const now = JSON.stringify(now_); await editor(page, "e.undo()"); await settled(page);
      assert.equal(JSON.stringify(await saved(page)), was, `${what} is one step`);
      await editor(page, "e.redo()"); await settled(page); assert.equal(JSON.stringify(await saved(page)), now);
    }
    await shot("field-formatted");
    assert.match(JSON.stringify(look()), /customer\.name/, "it is still filled in");
  });
});

const at = (page: Page) => page.evaluate(() => { const sel = getSelection()!, node = sel.anchorNode!, block = (node.nodeType === 1 ? node as Element : node.parentElement!).closest(".fmdoc-block"); return { before: block ? (() => { const range = document.createRange(); range.setStart(block, 0); range.setEnd(node, sel.anchorOffset); return range.toString(); })() : "", words: sel.toString().trim() }; });
const line = (page: Page) => page.evaluate(() => [...document.querySelectorAll(".fmde-stage .fmdoc-block")].map((item) => item.textContent!).find((words) => /amends/.test(words)) || "");

test("words and values selected together are formatted together, and what was not touched stays as it was saved", async () => {
  await start(async (page, shot) => {
    const before = await saved(page), title = value(page, "Roof replacement"); await title.click(); await settled(page);
    for (const mark of ["Control+b", "Control+i"]) { await page.keyboard.press(mark); await settled(page); }
    await editor(page, "e.undo()"); await editor(page, "e.undo()"); await settled(page);
    assert.equal(JSON.stringify(await saved(page)), JSON.stringify(before));
    // From the first word of the sentence to the end of it.
    await title.evaluate((span) => { const block = span.closest(".fmdoc-block")!; getSelection()!.setBaseAndExtent(block, 0, block, block.childNodes.length); }); await settled(page);
    await page.keyboard.press("Control+i"); await settled(page); await shot("field-sentence");
    const sentence = (doc: any) => { let found: any = null; (function walk(value: any) { if (Array.isArray(value)) value.forEach(walk); else if (value && typeof value === "object") { if (Array.isArray(value.runs) && value.runs.some((run: any) => /amends/.test(run.text || ""))) found = value; Object.values(value).forEach(walk); } })(doc.pages); return found; };
    const now = await saved(page); assert.ok(sentence(now).runs.length >= 3 && sentence(now).runs.every((run: any) => run.italic === true), JSON.stringify(sentence(now)));
    assert.equal(sentence(now).runs.filter((run: any) => /\{\{/.test(run.text)).length, 1);
    assert.deepEqual(await problems(page), []);
    assert.match((await at(page)).words, /^This change order amends Roof replacement\. Everything/, "still selected");
    await page.keyboard.press("Control+i"); await settled(page);
    assert.ok(sentence(await saved(page)).runs.every((run: any) => !run.italic));
    // Typing in one line leaves every other line, and what the page cannot show of this one, as it was.
    const amends = page.locator(".fmde-stage .fmdoc-block", { hasText: "This change order amends" }).first(), project = value(page, "Ellis Residence roof"); await amends.click({ position: { x: 4, y: 8 } }); await page.keyboard.press("End"); await page.keyboard.type(" Ok."); await settled(page);
    const block = (doc: any, id: string) => { let found: any = null; (function walk(value: any) { if (Array.isArray(value)) value.forEach(walk); else if (value && typeof value === "object") { if (value.id === id && value.runs) found = value; Object.values(value).forEach(walk); } })(doc.pages); return found; };
    assert.deepEqual(block(await saved(page), "blk_e0uelueyjaq2v"), block(before, "blk_e0uelueyjaq2v"));
    // Words typed between the label and the value.
    await project.click(); await settled(page); await page.keyboard.press("ArrowLeft"); await page.keyboard.type("The "); await settled(page);
    const typed = block(await saved(page), "blk_e0uelueyjaq2v"), label = typed.runs.find((run: any) => run.text.startsWith("Project"));
    assert.deepEqual([label.font.transform, label.font.weight, label.text], ["uppercase", 800, "Project\n"], `the label keeps its capitals: ${JSON.stringify(typed)}`);
    assert.match(typed.runs[1].text, /^The \{\{/, JSON.stringify(typed)); assert.equal(typed.runs[1].background, undefined);
  });
});

test("a value is one character to the keyboard: past it, over it, onto it, and away", async () => {
  await start(async (page) => {
    const title = value(page, "Roof replacement"), before = JSON.stringify(await saved(page)), count = async () => printed(await saved(page), /account|title/).length, had = await count();
    await title.click(); await settled(page); await page.keyboard.press("ArrowLeft"); assert.deepEqual(await at(page), { before: "This change order amends ", words: "" });
    await page.keyboard.press("ArrowRight"); assert.deepEqual(await at(page), { before: "This change order amends Roof replacement", words: "" });
    await page.keyboard.press("ArrowLeft"); await page.keyboard.press("Shift+ArrowRight"); await settled(page); assert.deepEqual(await picked(page), { boxes: 1, words: "Roof replacement", collapsed: false });
    assert.deepEqual(await problems(page), []);
    // Typing with it selected writes after it.
    await page.keyboard.type("!"); await settled(page); assert.match(await line(page), /amends Roof replacement!\. Everything/); assert.equal(await count(), had);
    await editor(page, "e.undo()"); await settled(page); assert.equal(JSON.stringify(await saved(page)), before);
    // Backspace next to it takes hold of it, and a second one removes it.
    await title.click(); await settled(page); await page.keyboard.press("ArrowRight"); await page.keyboard.press("Backspace"); await settled(page);
    assert.deepEqual(await picked(page), { boxes: 1, words: "Roof replacement", collapsed: false }); assert.equal(JSON.stringify(await saved(page)), before);
    await page.keyboard.press("Backspace"); await settled(page); assert.match(await line(page), /amends \. Everything/); assert.equal(await count(), had - 1);
    assert.deepEqual([(await picked(page)).boxes, await problems(page)], [0, []]);
    await page.keyboard.type("it"); await settled(page); assert.match(await line(page), /amends it\. Everything/);
    await editor(page, "e.undo()"); await editor(page, "e.undo()"); await settled(page); assert.equal(JSON.stringify(await saved(page)), before);
    await title.dblclick(); await settled(page); assert.deepEqual(await picked(page), { boxes: 1, words: "Roof replacement", collapsed: false });
  });
});

test("copied, cut and pasted, it is still filled in, and keeps its look", async () => {
  await start(async (page) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://fm.test" }).catch(() => {});
    const name = value(page, "Jordan Ellis"), count = async () => printed(await saved(page), NAME).length, had = await count();
    // The browser's own clipboard needs a secure page: the events carry what a person's copy would.
    const clip = (type: string) => page.evaluate((type) => { const w = window as any, data = type === "paste" ? w.__clip : new DataTransfer(), event = new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }); if (type !== "paste") w.__clip = data; const sel = getSelection()!; (sel.anchorNode!.nodeType === 1 ? sel.anchorNode as Element : sel.anchorNode!.parentElement!).dispatchEvent(event); return [event.defaultPrevented, data.getData("text/plain")]; }, type);
    await name.click(); await settled(page); await page.keyboard.press("Control+i"); await settled(page);
    assert.deepEqual(await clip("copy"), [true, "Jordan Ellis"]);
    await value(page, "Roof replacement").click(); await settled(page); await page.keyboard.press("ArrowRight"); await page.keyboard.type(" for "); await clip("paste"); await settled(page);
    assert.match(await line(page), /amends Roof replacement for Jordan Ellis\. Everything/); assert.equal(await count(), had + 1);
    const copies = printed(await saved(page), NAME); assert.ok(copies.every((run) => run.italic === true || /for/.test(run.text)), JSON.stringify(copies));
    assert.deepEqual(await problems(page), []);
    await name.click(); await settled(page); await clip("cut"); await settled(page); assert.equal(await count(), had);
    await clip("paste"); await settled(page); assert.equal(await count(), had + 1); assert.deepEqual(await problems(page), []);
  });
});

test("a click opens its settings, a change there is one step, and it goes with the document it is in", async () => {
  await start(async (page, shot) => {
    const before = JSON.stringify(await saved(page)); await value(page, "Jordan Ellis").click();
    await page.locator(".fmde-tray .fmdf-body button").first().waitFor(); await settled(page); await shot("field-tray");
    assert.doesNotMatch(await page.locator(".fmde-tray").innerText(), /[{}|]|params\.|coalesce/);
    await page.locator(".fmde-tray").locator("[data-step=shows]").click(); await page.locator('.fmde-tray [data-choice="first_name"]').click(); await settled(page); await page.waitForTimeout(300); await shot("field-first-name");
    const now = await saved(page); assert.match(JSON.stringify(now), /params\.customer\.first_name/); assert.equal(now.params.account.pick, "latest", "what it asks of the template came with it"); assert.deepEqual(await problems(page), []);
    assert.equal(await page.locator(".fmde-fieldbox").count(), 1, "still selected while its settings change");
    await editor(page, "e.undo()"); await settled(page); assert.equal(JSON.stringify(await saved(page)), before, "one step");
    await page.locator(".fmde-stage [data-node-type=widget]").first().click(); await settled(page); assert.equal(await page.locator(".fmde-fieldbox").count(), 0); assert.deepEqual(await problems(page), []);
  });
});

test("the same in Visual, in the text box", async () => {
  await start(async (page, shot) => {
    const before = JSON.stringify(await saved(page)); await editor(page, "e.setMode('visual')"); await settled(page);
    await value(page, "Jordan Ellis").dblclick({ force: true }); await page.locator(".fmde-textedit-area").waitFor(); await settled(page);
    await page.locator(".fmde-textedit-area .fmdoc-run--sample").first().click(); await settled(page); await shot("field-visual");
    assert.deepEqual(await picked(page), { boxes: 1, words: "Jordan Ellis", collapsed: false }); assert.deepEqual(await problems(page), []);
    await page.locator(".fmde-textbar button").nth(1).click(); await settled(page); assert.deepEqual(await problems(page), []);
    await page.locator(".fmde-textbar-done").click(); await settled(page);
    const run = printed(await saved(page), NAME)[0]; assert.equal(run.italic, true, JSON.stringify(run)); assert.deepEqual(await problems(page), []);
    await editor(page, "e.undo()"); await settled(page); assert.equal(JSON.stringify(await saved(page)), before);
    // Opened and left alone, nothing is changed.
    await value(page, "Jordan Ellis").dblclick({ force: true }); await page.locator(".fmde-textbar-done").click(); await settled(page); assert.equal(JSON.stringify(await saved(page)), before);
  });
});

test("a customer sees the same look on their own value", async () => {
  await start(async (page) => {
    await value(page, "Jordan Ellis").click(); await settled(page); await page.keyboard.press("Control+u"); await settled(page);
    const look = await page.evaluate(async () => {
      const w = window as any, host = document.createElement("div"); document.body.append(host);
      const resolved = w.FMDocModel.resolveBindings(w.handle.editor.getDocument(), { params: {}, customer: { name: "Pat Moss" }, project: {}, org: {}, doc: {} });
      const view = w.FMDocRenderer.render(host, { document: resolved, mode: "static" }); await view.ready; for (let at = 0; at < 4; at++) await new Promise(requestAnimationFrame);
      const run = [...host.querySelectorAll<HTMLElement>(".fmdoc-run")].find((item) => item.textContent === "Pat Moss"); const found = run ? [run.style.textDecoration, run.className] : [host.innerText.slice(0, 300), host.innerHTML.slice(0, 600)]; view.destroy?.(); host.remove(); return found;
    });
    assert.deepEqual(look, ["underline", "fmdoc-run"]);
  });
});

test("the sample change order adds up, and words that do not print on it show nothing and are kept", async () => {
  await open(await libraryTemplate("tpl_change_order_default"), async (page) => {
    const words = await page.evaluate(() => document.querySelector(".fmde-stage")!.textContent!.replace(/\u200b/g, "")), cents = (pattern: RegExp) => Number((words.match(pattern)?.[1] || "").replace(/[$,]/g, ""));
    assert.doesNotMatch(words, /Tax percent/);
    const contract = cents(/Original contract\s*\$([\d,.]+\d)/), before = cents(/already approved\s*\$([\d,.]+\d)/), change = cents(/This change order\s*\$([\d,.]+\d)/), total = cents(/New contract total\s*\$([\d,.]+\d)/);
    assert.deepEqual([contract, before, change, total], [16755, 640, 1850, 19245]); assert.equal(contract + before + change, total);
    assert.equal([...words.split("Original contract")[0]!.matchAll(/\$([\d,]+\.\d\d)/g)].slice(0, 3).reduce((sum, match) => sum + Number(match[1]!.replace(",", "")), 0), change, "its lines add up to it");
    assert.match(words, /On completion\s*\$1,850\.00|\$1,850\.00/);
    assert.match(words, /On receipt/, "due when the template says");
    // Typing beside the note that is not shown keeps it.
    const tax = () => page.evaluate(() => JSON.stringify((window as any).handle.editor.getDocument()).includes("% tax)")); assert.ok(await tax());
    await page.evaluate(() => { const walk = document.createTreeWalker(document.querySelector(".fmde-stage")!, NodeFilter.SHOW_TEXT); let node; while ((node = walk.nextNode())) if (node.nodeValue === "This change order") { node.parentElement!.closest<HTMLElement>("[contenteditable=true]")!.focus(); getSelection()!.collapse(node, 17); break; } });
    await page.keyboard.type(" now"); await page.waitForTimeout(700);
    assert.match(await page.evaluate(() => JSON.stringify((window as any).handle.editor.getDocument())), /This change order now/); assert.ok(await tax(), "the note is still in the template");
  });
});

test("Plain text keeps the words it shows, with its look, as ordinary text: selected, the tray no longer the value's, one undo back", async () => {
  await start(async (page, shot) => {
    const before = JSON.stringify(await saved(page)), name = value(page, "Jordan Ellis");
    await name.click(); await settled(page); await page.keyboard.press("Control+i"); await settled(page);
    const styled = JSON.stringify(await saved(page)), look = printed(JSON.parse(styled), NAME)[0];
    await page.locator(".fmde-tray [data-do=text]").waitFor(); await shot("plain-before");
    assert.equal(await page.locator(".fmde-tray").getByText(/print instead/i).count(), 0);
    await page.locator(".fmde-tray [data-do=text]").click(); await settled(page); await shot("plain-after");
    assert.equal(await page.locator(".fmde-tray [data-do=text]").count(), 0, "the value's tray is gone");
    assert.equal(await page.locator('[data-field="words"]').count(), 0);
    assert.deepEqual(await picked(page), { boxes: 0, words: "Jordan Ellis", collapsed: false });
    const now = await saved(page), runs: any[] = []; (function walk(v: any) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === "object") { if (typeof v.text === "string" && v.text.includes("Jordan Ellis")) runs.push(v); Object.values(v).forEach(walk); } })(now);
    assert.equal(printed(now, NAME).length, printed(JSON.parse(styled), NAME).length - 1, "one variable fewer");
    assert.equal(runs.length, 1, JSON.stringify(runs)); assert.ok(!runs[0].bind);
    for (const key of ["italic", "weight", "color", "size_pt"]) assert.deepEqual(runs[0][key], look[key], key);
    await page.keyboard.type("Pat Doe"); await settled(page); assert.match(JSON.stringify(await saved(page)), /Pat Doe/, "edited like any other text");
    for (let tries = 0; tries < 6 && JSON.stringify(await saved(page)) !== styled; tries++) { await editor(page, "e.undo()"); await settled(page); }
    assert.equal(JSON.stringify(await saved(page)), styled, "undo brings the variable back");
    await editor(page, "e.undo()"); await settled(page); assert.equal(JSON.stringify(await saved(page)), before);
    // The same from the words' own menu, and in Visual.
    await editor(page, "e.setMode('visual')"); await settled(page);
    await value(page, "Jordan Ellis").dblclick({ force: true }); await page.locator(".fmde-textedit-area").waitFor(); await settled(page);
    await page.locator(".fmde-textedit-area .fmdoc-run--sample", { hasText: "Jordan Ellis" }).first().click({ button: "right" });
    await page.locator(".fmde-menu-item", { hasText: "Make this plain text" }).click(); await settled(page);
    assert.equal(await page.evaluate(() => getSelection()!.toString()), "Jordan Ellis");
    assert.equal(await page.locator(".fmde-textedit-area .fmdoc-run--sample", { hasText: "Jordan Ellis" }).count(), 0);
    await page.locator(".fmde-textbar-done").click(); await settled(page);
    assert.equal(printed(await saved(page), NAME).length, printed(JSON.parse(before), NAME).length - 1);
    await editor(page, "e.undo()"); await settled(page); assert.equal(JSON.stringify(await saved(page)), before, "one step");
  });
});
