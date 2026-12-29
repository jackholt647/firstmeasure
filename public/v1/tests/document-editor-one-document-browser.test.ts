// One document in the editor its template has (docs/architecture/visual-editors.md, "One document"), against the real
// server: a project's document from its steps and back, a value typed where it shows, a person who may not change the
// layout, a locked document, a save that fails, and a document kept in a folder.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openDocument, openInFolder, openInProject, organization } from "./helpers/document-editor-page.js";

type Json = Record<string, any>;
const LINES = [{ id: "li_1", name: "Gutter guards", quantity: 2, unit_price: 100, description: "Front and back" }, { id: "li_2", name: "Skylight", quantity: 1, unit_price: 450 }];
const invoice = async (extra: Json = {}) => (await organization()).create({ document_type: "invoice", title: "Invoice", workflow_id: null, params: { tax_enabled: false, line_items: LINES }, ...extra });
const money = (text: string) => text.match(/\$[\d,.]+/g) || [];

test("a price typed on the page changes the total and nothing in the template, and undo takes it back", async () => {
  const doc = await invoice();
  await openDocument(doc.id, async ({ page, text, saved }) => {
    assert.deepEqual([...new Set(money(await text()))], ["$200.00", "$450.00", "$650.00"]);
    const price = page.locator('.fmde-stage [data-binding-kind="input"]', { hasText: "$450.00" }).first();
    await price.click();
    await page.keyboard.type("600");
    await page.keyboard.press("Enter");
    await page.locator(".fmde-stage", { hasText: "$800.00" }).waitFor();
    const after = await saved();
    assert.deepEqual(after.params.line_items.map((line: Json) => line.unit_price), [100, 600]);
    assert.deepEqual(after.overrides || [], [], "a value is the document's data, not a change of its layout");
    await page.evaluate(() => (window as any).handle.editor.undo());
    await page.locator(".fmde-stage", { hasText: "$650.00" }).waitFor();
    assert.equal((await saved()).params.line_items[1].unit_price, 450);
    // A total is worked out: a click says so and offers nothing to type.
    await page.locator(".fmde-stage [data-binding-kind=derived],.fmde-stage [data-binding-kind=calculated]", { hasText: "$650.00" }).last().click();
    assert.equal(await page.locator(".fmie-field").count(), 0);
  });
});

test("words and layout changed here are this document's own; its template stays as it was", async () => {
  const org = await organization(), doc = await invoice();
  const template = JSON.stringify((await org.request("GET", `/templates/${doc.template_ref.template_id}`)).template.definition);
  await openDocument(doc.id, async ({ page, saved }) => {
    const words = page.locator(".fmde-stage .fmdoc-run:not([data-binding-kind])", { hasText: "Invoice" }).first();
    await words.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" for the gutters");
    await page.waitForFunction(() => (window as any).store.record.overrides?.length);
    const after = await saved();
    assert.ok(after.overrides.length === 1 && JSON.stringify(after.overrides).includes("for the gutters"), JSON.stringify(after.overrides));
    await page.evaluate(() => (window as any).handle.editor.undo());
    await page.waitForFunction(() => (window as any).store.saver.state === "saved" && !(window as any).store.record.overrides.length);
  });
  assert.equal(JSON.stringify((await org.request("GET", `/templates/${doc.template_ref.template_id}`)).template.definition), template);
});

test("someone without design access types values and words, and has no layout tools", async () => {
  const doc = await invoice();
  await openInProject(doc.id, async ({ page, view, read }) => {
    assert.equal(await view(), "editor");
    const price = page.locator('.fmde-stage [data-binding-kind="input"]', { hasText: "$450.00" }).first();
    await price.waitFor();
    assert.equal(await page.getByRole("button", { name: "Visual", exact: true }).count(), 0);
    assert.equal(await page.locator(".efr-head").innerText().then((said) => said.includes("This document only")), true);
    await price.click();
    await page.keyboard.type("500");
    await page.keyboard.press("Enter");
    await page.locator(".fmde-stage", { hasText: "$700.00" }).waitFor();
    assert.equal((await read()).params.line_items[1].unit_price, 500);
  }, { designer: false });
});

test("Edit manually opens the editor over the steps, and back returns to the step it was opened from", async () => {
  const org = await organization();
  const work = LINES.map((line) => ({ ...line, unit: "ea", line_total: line.quantity * line.unit_price, category: "Roofing", item_type: "service", selected: true }));
  const doc = await org.create({ document_type: "change_order", title: "Change order", params: { reason: "Asked for by the owner", scope_items: work } });
  await openInProject(doc.id, async ({ page, view, read }) => {
    assert.equal(await view(), "steps");
    const next = page.locator("[data-fmdw-continue]:visible").first(), edit = page.locator("button:visible", { hasText: "Edit manually" }).first();
    for (let step = 0; step < 2; step += 1) { await next.click(); await page.waitForTimeout(500); }
    await edit.click();
    await page.locator(".fmdx-doc-screen[data-view=editor]").waitFor();
    await page.locator('.fmde-stage [data-binding-kind="input"]', { hasText: "$450.00" }).first().click();
    await page.keyboard.type("600");
    await page.keyboard.press("Enter");
    await page.locator(".fmde-stage", { hasText: "$800.00" }).waitFor();
    assert.equal((await read()).params.scope_items[1].unit_price, 600);
    await page.locator(".efr-start button:visible,[data-fmaf-leave]:visible").first().click();
    await page.locator(".fmdx-doc-screen[data-view=steps]").waitFor();
    assert.ok(await edit.isVisible(), "still on the step it was opened from");
  });
});

test("a tap on a value types it on a phone, and the head keeps its name", async () => {
  const doc = await invoice();
  await openInProject(doc.id, async ({ page }) => {
    await page.locator(".fmde-stage").getByText("$450.00").first().tap();
    await page.locator(".fmie-field").waitFor();
    await page.keyboard.type("600");
    await page.keyboard.press("Enter");
    await page.locator(".fmde-stage", { hasText: "$800.00" }).waitFor();
    assert.equal(await page.locator(".fmde-tray:visible").count(), 0, "its item's settings do not come up over it");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    // Beside the values a tap asks about the item; it has nothing to do with samples.
    const row = (await page.locator(".fmde-stage").getByText("Skylight").first().boundingBox())!;
    await page.touchscreen.tap(row.x + row.width + 60, row.y + row.height / 2);
    await page.locator(".fmde-tray:visible").waitFor();
    assert.equal(await page.locator(".fmde-tray-sample").count(), 0);
  }, { viewport: { width: 390, height: 844 }, touch: true });
});

test("a save that fails tries again by itself and keeps what was typed", async () => {
  const doc = await invoice();
  let down = false;
  await openDocument(doc.id, async ({ page, saved }) => {
    down = true;
    await page.locator('.fmde-stage [data-binding-kind="input"]', { hasText: "$450.00" }).first().click();
    await page.keyboard.type("600");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as any).store.saver.state === "retrying");
    down = false;
    assert.equal((await saved()).params.line_items[1].unit_price, 600);
  }, { offline: (_, method) => (down && method !== "GET" ? 1 : 0) });
});

test("a signed document is shown as it was signed: locked in the head, nothing to type", async () => {
  const org = await organization(), doc = await invoice();
  await (await import("../documents/storage.js")).saveDocumentInstance(org.ctx.orgId, doc.id, { ...doc, status: "signed" });
  await openInProject(doc.id, async ({ page, view }) => {
    assert.equal(await view(), "locked");
    await page.locator(".efr-head .fa-lock").first().waitFor({ state: "attached" });
    assert.equal(await page.locator(".fmde-toolbar,.fmdx-doc-screen [contenteditable=true]").count(), 0);
  });
});

test("Escape closes what is open in the editor and is not passed on", async () => {
  const doc = await invoice();
  await openInProject(doc.id, async ({ page }) => {
    await page.locator('.fmde-stage [data-binding-kind="input"]').first().waitFor();
    await page.evaluate(() => { (window as any).__left = 0; window.addEventListener("keydown", (event) => { if (event.key === "Escape" && !event.defaultPrevented) (window as any).__left += 1; }); });
    await page.locator(".fmte-theme").click();
    await page.locator(".fmte-theme-list").waitFor();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".fmte-theme-list"));
    await page.locator(".fmde-open-menu-btn").click();
    await page.locator(".fmde-open-menu-list").waitFor();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".fmde-open-menu-list"));
    assert.equal(await page.evaluate(() => (window as any).__left), 0);
  });
});

test("a folder's document opens in the same editor, takes in what someone else saved, and goes back to its folder", async () => {
  const org = await organization();
  const template = (await org.request("GET", "/templates")).templates.find((entry: Json) => entry.document_type === "proposal");
  const definition = (await org.request("GET", `/templates/${template.id}`)).template.definition;
  const folder = (await org.request("POST", "/folders", { label: "Letters" })).folder, items = `/folders/${folder.id}/items`;
  const item = (await org.request("POST", items, { name: "Winter letter", item_type: "document", definition })).item;
  await openInFolder(folder.id, item.id, async ({ page, read }) => {
    assert.match(await page.locator(".efr-head").innerText(), /This document only/);
    const terms = page.locator(".fmde-stage").getByText("Payment terms").first(), body = async () => JSON.stringify((await read()).definition);
    const until = async (words: string) => { for (let at = 0; at < 60 && !(await body()).includes(words); at += 1) await page.waitForTimeout(150); assert.ok((await body()).includes(words), words); };
    await terms.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" and dates");
    await until("Payment terms and dates");
    // Someone else, on another part of it: both are kept.
    const now = await read(), theirs = JSON.parse(JSON.stringify(now.definition));
    const change = (node: Json) => { if (node.type === "text" && JSON.stringify(node).includes("haul away")) node.props.blocks[0].runs = [{ text: "Written by someone else." }]; (node.children || []).forEach(change); };
    theirs.pages.forEach((page: Json) => page.children.forEach(change));
    await org.request("PATCH", `${items}/${item.id}`, { definition: theirs, expected_revision: now.revision });
    await page.keyboard.type(" too");
    await until("Payment terms and dates too");
    assert.match(await body(), /Written by someone else\./);
    await page.locator(".fmde-stage", { hasText: "Written by someone else." }).waitFor();
    const name = page.locator(".efr-name").first();
    await name.fill("Spring letter");
    await name.press("Enter");
    await page.locator(".efr-start button:visible,[data-fmaf-leave]:visible").first().click();
    await page.locator("[data-studio-item-screen]").waitFor({ state: "detached" });
    await page.getByText("Spring letter").first().waitFor();
  });
});
