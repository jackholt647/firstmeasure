// The template editor's live previews, settings tray and full view (docs/architecture/document-widgets.md) in Chrome:
// the real editor with the real library templates, and custom widgets drawn by the real sandbox behind stub routes.
// Screenshots go to WIDGET_TRAY_SHOTS when it is set.
import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright-core";
import { FMDocModel } from "../documents/schemas.js";
import lineItems from "./fixtures/document-widgets/line_items.js";
import paymentSchedule from "./fixtures/document-widgets/payment_schedule.js";
import { SHOTS, libraryTemplate, open } from "./helpers/template-editor-page.js";

const trayTitle = (page: Page) => page.locator(".fmde-tray .fmde-tray-title").last().innerText();
const pageLeft = (page: Page) => page.locator(".fmdoc-page").first().evaluate((el) => Math.round(el.getBoundingClientRect().left));

const texts = (page: Page) => page.evaluate(() => [...document.querySelectorAll(".fmde-canvas .fmdoc-page")].filter((el) => (el as HTMLElement).offsetParent).map((el) => (el as HTMLElement).innerText).join("\n"));
const badText = (words: string) => words.match(/\{\{[^}]*\}\}|\b[a-z]+_[a-z_]+\b|double-click|nothing here|not loaded|no data/i)?.[0] || "";

test("every preview control is followed as it moves: the same frame, no request, nothing lost, nothing saved", async () => {
  for (const name of ["tpl_instant_roofing_options", "tpl_instant_roofing_twopage"]) await open(await libraryTemplate(name), async (page) => {
    const lines = page.locator(".fmde-canvas :is([data-node-type=widget],[data-node-type=repeater])").filter({ hasText: "Tear off" }).first();
    await lines.scrollIntoViewIfNeeded(); await lines.click({ position: { x: 60, y: 60 } });
    await page.locator(".fmde-tray input[type=range]").waitFor(); await page.waitForTimeout(3500);
    const result = await page.evaluate(async () => {
      const w = window as any, stage = document.querySelector(".fmde-stage") as HTMLElement, canvas = document.querySelector(".fmde-canvas") as HTMLElement, range = document.querySelector(".fmde-tray input[type=range]") as HTMLInputElement, body = document.querySelector(".fmde-tray-body");
      const asked = w.__drawn.length, before = JSON.stringify(w.handle.editor?.getDocument?.() || w.__server.definition), seen: any[] = [], frame = () => new Promise(requestAnimationFrame), settled = () => new Promise((done) => setTimeout(done, 0));
      const top = canvas.scrollTop, sums = new Set<string>();
      for (const count of [8, 9, 12, 18, 26, 34, 40, 33, 21, 11, 5, 3, 7]) {
        range.value = String(count); range.dispatchEvent(new Event("input", { bubbles: true }));
        const t0 = performance.now(); let frames = 0, last = stage.textContent;
        while (frames < 3 && stage.textContent === last) { await frame(); await settled(); frames++; }
        const item = [...stage.querySelectorAll(".fmde-doc-object-chrome,.fmde-tray-mark")].filter((el) => (el as HTMLElement).offsetParent).length;
        const total = /Project total\s*(\$[\d,.]+)/i.exec(stage.innerText)?.[1] || ""; sums.add(total);
        seen.push({ count, frames, ms: Math.round(performance.now() - t0), outlined: item, tray: document.querySelector(".fmde-tray-body") === body && range.isConnected, scroll: Math.abs(canvas.scrollTop - top), total });
      }
      return { seen, requests: w.__drawn.length - asked, saves: w.__server.saves.length, same: before === JSON.stringify(w.handle.editor?.getDocument?.() || w.__server.definition), head: document.body.innerText.match(/Published v\d|Draft/)?.[0] };
    });
    if (process.env.SLIDER_TIMES) console.log(name, JSON.stringify(result));
    assert.equal(result.requests, 0, "nothing is fetched while dragging");
    for (const step of result.seen) { assert.ok(step.frames <= 2, `${name}: ${JSON.stringify(step)}`); assert.ok(step.tray, "the tray is not drawn again"); assert.ok(step.outlined >= 1, `selected at ${step.count}`); }
    // Every chip, and the look, then a wait long enough for a draft to be saved if anything had changed.
    const follows = (selector: string, at: number) => page.evaluate(async ([selector, at]) => {
      const stage = document.querySelector(".fmde-stage") as HTMLElement, was = stage.innerHTML, button = document.querySelectorAll(selector as string)[at as number] as HTMLElement; button.click();
      let frames = 0; while (frames < 6 && stage.innerHTML === was) { await new Promise(requestAnimationFrame); await new Promise((done) => setTimeout(done, 0)); frames++; } return frames;
    }, [selector, at]);
    for (let at = (await page.locator(".fmde-tray-chip").count()) - 1; at >= 0; at--) { assert.ok(await follows(".fmde-tray-chip", at) <= 2, `situation ${at}`); await page.waitForTimeout(60); }
    await page.waitForTimeout(2500);
    assert.equal(await page.evaluate(() => (window as any).__server.saves.length), 0, "a preview is never a change"); assert.ok(result.same);
    assert.match(String(result.head), /Published/);
    // A look is a change to the template, and is drawn as fast.
    if (name.endsWith("options")) assert.ok(await follows(".fmde-tray-look", 1) <= 2, "a look");
  });
});

test("the tray opens on an item, changes in place and stays until it is closed", async () => {
  await open(await libraryTemplate("tpl_instant_roofing_twopage"), async (page, shot) => {
    assert.equal(await page.locator(".fmde-rail-tab:visible").count(), 0, "there are no tabs");
    assert.equal(await page.locator(".fmde-tray:visible").count(), 0, "and nothing on the right");
    assert.equal(badText(await texts(page)), "");
    await shot("1-closed");
    await page.getByText("Architectural shingles").first().click();
    await page.locator(".fmde-tray").waitFor();
    await page.waitForTimeout(500);
    await shot("2-lines");
    const left = await pageLeft(page), lines = await trayTitle(page);
    console.log("lines:", lines);
    const rows = () => page.locator(".fmdoc-repeater").filter({ hasText: "Tear off" }).first().locator(":scope > *").count();
    const before = await rows();
    const range = page.locator(".fmde-tray-range input").first();
    await range.evaluate((el: HTMLInputElement) => { el.value = el.max; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); });
    await page.waitForTimeout(500);
    await shot("3-lines-many");
    console.log("rows", before, await rows());
    await range.evaluate((el: HTMLInputElement) => { el.value = el.min; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); });
    await page.waitForTimeout(300);
    await shot("4-lines-few");
    for (const [name, words] of [["signature", "Customer approval"], ["amount", "Amount due"], ["payments", "When you sign"]]) {
      const item = page.locator(".fmde-canvas").getByText(words!, { exact: false }).first();
      await item.scrollIntoViewIfNeeded(); await item.click(); await page.waitForTimeout(400);
      console.log(name, await trayTitle(page), await pageLeft(page) - left);
      await shot(`5-${name}`);
      // Short labels only: no explanation, nothing about the assistant, Remove with the other seldom used ones.
      const tray = page.locator(".fmde-tray:visible .fmde-tray-body").last();
      assert.equal(await tray.locator("p:visible, ol, .fmde-tray-btn:visible:has-text(\"assistant\")").count(), 0, `${name}: no paragraphs`);
      assert.equal(await tray.getByText("Where it comes from").count(), 0);
      const remove = tray.locator(".fmde-tray-btn.danger");
      assert.equal(await remove.count() ? await remove.isVisible() : false, false, `${name}: Remove is put away`);
      if (process.env.TRAY_LOG && name === "signature") console.log(await page.locator(".fmde-tray-look-pic").first().innerHTML());
    }
    assert.equal(await trayTitle(page).then((words) => /pay now/i.test(words)), false);
    // What an info button says, by keyboard and by tap.
    const info = page.locator(".fmde-tray:visible .fmde-tray-sample .fmde-tip").last(), card = page.locator(".fmde-tipcard");
    await page.locator(".fmde-tray-x").last().focus(); for (let at = 0; at < 4 && !(await info.evaluate((el) => el === document.activeElement)); at++) await page.keyboard.press("Tab");
    assert.ok(await info.evaluate((el) => el === document.activeElement), "reached with Tab");
    assert.match(await card.innerText(), /Only changes what you see/);
    await page.keyboard.press("Escape"); assert.equal(await card.count(), 0); assert.ok(await page.locator(".fmde-tray").isVisible(), "Escape closed the words, not the tray");
    await info.dispatchEvent("click"); assert.equal(await card.count(), 1, "a tap opens it");
    await info.dispatchEvent("click"); assert.equal(await card.count(), 0, "and closes it");
    const title = await trayTitle(page);
    await page.locator(".fmde-canvas").locator(".fmdoc-text:visible").first().click(); await page.waitForTimeout(200);
    assert.equal(await trayTitle(page), title, "words leave it as it is");
    const logo = page.locator(".fmde-canvas .fmdoc-image:visible").first(); await logo.scrollIntoViewIfNeeded(); await logo.click(); await page.waitForTimeout(400);
    console.log("logo", await trayTitle(page)); await shot("6-logo");
    await page.locator(".fmde-tray-x").last().click(); await page.waitForTimeout(400);
    assert.equal(await page.locator(".fmde-tray:visible").count(), 0);
    await page.locator(".fmde-open-panel-btn").click(); await page.waitForTimeout(400); await shot("7-settings");
    await page.locator("[data-open-program]").click(); await page.waitForTimeout(600); await shot("8-program");
    assert.deepEqual(await page.evaluate(() => (window as any).__server.saves.length ? (window as any).handle.editor.outlineSteps() : []), [], "looking changed nothing");
    // Signing goes by the document's own record of the signature: the switch shows it and writes it.
    const back = page.locator(".fmde-full-back:visible"); if (await back.count()) await back.first().click();
    const sign = page.locator(".fmde-canvas").getByText("Customer approval", { exact: false }).first(); await sign.scrollIntoViewIfNeeded(); await sign.click(); await page.waitForTimeout(400);
    const must = page.locator('.fmde-tray:visible [data-tray-field="required"] .fmde-toggle');
    const key = await page.evaluate(() => Object.entries((window as any).__server.definition.outputs).find(([, def]: any) => def.type === "signature")![0]);
    const recorded = () => page.evaluate((name) => (window as any).__server.definition.outputs[name].required === true, key);
    assert.equal(await must.getAttribute("aria-pressed"), String(await recorded()));
    const was = await recorded(); await must.click(); await page.waitForTimeout(2500);
    assert.equal(await recorded(), !was, "the document's record changed");
  });
});

/** The example proposal's shape: library widgets that share the document's own lines. */
function widgetTemplate() {
  const doc = FMDocModel.createDocument({ metadata: { document_type: "proposal" } }) as any;
  doc.params = { scope_items: { type: "list", label: "Lines" }, payment_schedule: { type: "payment_schedule", label: "Payments", default: [{ id: "deposit", label: "Deposit", percent: 40, payment_kind: "deposit", due_rule: "on_signature" }, { id: "final", label: "Final payment", percent: 60, payment_kind: "final", due_rule: "project_completion" }] } };
  doc.computed = { subtotal_cents: "sum(params.scope_items[].amount_cents)", total_cents: "computed.subtotal_cents" };
  const flow = { x: 0, y: 0, w: 516, h: "auto", rotation: 0, z: 0, layout: "flow", constraints: { h: "stretch", v: "top" } };
  const body = FMDocModel.createNode("frame", { name: "Body", frame: { ...flow, x: 48, y: 72, h: 660 }, props: { background: null, clip: false, flow: { direction: "column", gap: 14, padding: [0, 0, 0, 0], align: "stretch", wrap: false }, overflow: "paginate", page_region: "body", chain: { id: "body", index: 0 } } }) as any;
  body.children = [FMDocModel.createNode("text", { anchor: "flow", frame: flow, props: { blocks: [{ id: "b1", type: "paragraph", style_ref: "h1", runs: [{ text: "Roof proposal" }] }] } }),
    FMDocModel.createNode("widget", { id: "nd_lines", anchor: "flow", frame: flow, props: { widget: "fm.line_items@1", config: {} } }), FMDocModel.createNode("widget", { id: "nd_pays", anchor: "flow", frame: flow, props: { widget: "fm.payment_schedule@1", config: {} } })];
  doc.pages[0].children = [body];
  return doc;
}
test("a library widget: samples, looks and the full view", async () => {
  await open(widgetTemplate(), async (page, shot) => {
    const drawn = () => page.locator('.fmde-canvas [data-node-id="nd_lines"]').first().innerText();
    await shot("w1");
    assert.equal(badText(await texts(page)), "");
    const at = (await page.locator('.fmde-canvas [data-node-id="nd_lines"]').first().boundingBox())!; await page.mouse.click(at.x + 60, at.y + 60);
    await page.locator(".fmde-tray").waitFor(); await page.waitForTimeout(1200); await shot("w2-tray");
    const first = await drawn();
    for (const chip of await page.locator("[data-tray-sample]").all()) { await chip.click(); await page.waitForTimeout(300); await page.waitForFunction(() => !(window as any).__drawing, null, { timeout: 30000 }); await page.waitForTimeout(200); await shot("w3-" + await chip.getAttribute("data-tray-sample")); }
    assert.notEqual(await drawn(), first, "another sample shows other lines");
    // A theme colour's name shows as the colour the document gives it, not as a stand-in.
    await page.locator(".fmde-tray summary, .fmde-tray button", { hasText: "More settings" }).first().click();
    await page.locator(".fmde-tray .fmde-color-text").first().evaluate((input: HTMLInputElement) => { input.value = "primary"; input.dispatchEvent(new Event("change", { bubbles: true })); });
    await page.waitForTimeout(700);
    const [swatch, brand] = await page.evaluate(() => {
      const probe = document.querySelector(".fmde-canvas .fmdoc-page")!.appendChild(document.createElement("span"));
      probe.style.color = "var(--fm-primary)";
      const rgb = getComputedStyle(probe).color.match(/\d+/g)!.slice(0, 3).map((part) => Number(part).toString(16).padStart(2, "0")).join("");
      probe.remove();
      return [(document.querySelector(".fmde-tray .fmde-color-swatch") as HTMLInputElement).value, `#${rgb}`];
    });
    assert.equal(swatch, brand);
    await page.locator("[data-tray-look]").nth(1).click(); await page.waitForTimeout(900); await shot("w4-look");
    const open = page.locator(".fmde-tray .fmde-tray-btn.wide").first();
    if (await open.count()) { await open.click(); await page.waitForTimeout(1200); await shot("w5-full");
      assert.equal(await page.locator(".fmde-full ol, .fmde-full p:visible").count(), 0, "no paragraphs in the full view");
      // A rule is changed in the price book: what that means is said first, and the new result shows on the way back.
      // The rows listed are the ones drawn, however many were asked for.
      const asked = Number(await page.locator(".fmde-full input[type=range]").first().inputValue()), listed = await page.locator(".fmde-full-source tbody tr").count();
      assert.equal(listed, Math.min(asked, 8)); if (asked > 8) assert.ok(await page.getByText(`and ${asked - 8} more`).isVisible());
      // However little room the column has, a rule reads as words, never one letter under another.
      await page.setViewportSize({ width: 900, height: 900 }); await page.waitForTimeout(500);
      assert.ok(await page.locator(".fmde-full-rule > span").first().evaluate((el) => el.getBoundingClientRect().width >= 60), "the rule keeps its words whole");
      await page.setViewportSize({ width: 1280, height: 900 }); await page.waitForTimeout(500);
      await page.locator("[data-rule-item]").click();
      assert.match(await page.locator(".fmde-full-rule").innerText(), /every proposal and materials list/);
      await shot("w5-rule"); assert.equal(await page.evaluate(() => !!(window as any).__opened), false, "not opened yet");
      await page.locator(".fmde-full-rule button", { hasText: "Open price book" }).click();
      assert.deepEqual(await page.evaluate(() => [(window as any).__opened.itemId, (window as any).__opened.quantityRule]), ["item_drip", true]);
      await page.evaluate(() => (window as any).__opened.onClose()); await page.waitForTimeout(400);
      assert.match(await page.locator(".fmde-full-rule").innerText(), /eaves × 1.1/); assert.ok(await page.locator(".fmde-full").isVisible(), "the full view stayed");
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-rule-item")), "item_drip");
      // The assistant changed it, for someone who may not: the rule shows, the button does not.
      await page.evaluate(() => { (window as any).__rule = "eaves × 1.2"; (window as any).__canEdit = false; window.dispatchEvent(new CustomEvent("fm:agentic-flow:reply")); }); await page.waitForTimeout(400);
      assert.ok(await page.getByText("eaves × 1.2").isVisible()); assert.equal(await page.locator("[data-rule-item]").count(), 0);
      await page.locator(".fmde-full-back").click(); await page.waitForTimeout(300); await shot("w6-back"); }
  });
});

const SAFE = ["tpl_change_order_default", "tpl_checklist_default", "tpl_instant_roofing_detailed", "tpl_instant_roofing_gutters", "tpl_instant_roofing_onepage", "tpl_instant_roofing_options", "tpl_instant_roofing_package", "tpl_instant_roofing_quick", "tpl_instant_roofing_twopage", "tpl_invoice_default", "tpl_kitchen_estimate", "tpl_kitchen_selections", "tpl_money_report_default", "tpl_operations_proposal_v1", "tpl_operations_scope_v1", "tpl_payment_receipt_default", "tpl_payroll_report_default", "tpl_purchase_order_default", "tpl_roofing_completion_certificate", "tpl_roofing_paper_upload", "tpl_same_day_service_authorization", "tpl_shopping_list_default", "tpl_work_order_default"];
test("every library template shows a whole document: no empty box, no code and no key", async () => {
  const problems: string[] = [];
  for (const id of SAFE) await open(await libraryTemplate(id), async (page) => {
    for (const mode of ["Doc", "Visual", "Preview"]) {
      if (mode !== "Doc") { await page.locator(".fmde-modebtn", { hasText: mode }).click(); await page.waitForTimeout(350); }
      const bad = badText(await texts(page));
      const boxes = await page.evaluate(() => [...document.querySelectorAll(".fmde-canvas .fmdoc-placeholder,.fmde-canvas .fmdoc-image-frame--empty,.fmde-canvas .fmdoc-widget-placeholder,.fmde-canvas .fmdoc-widget:empty,.fmde-canvas .fmdoc-widget-unknown")].filter((el) => (el as HTMLElement).offsetParent && !el.closest(".thumb")).map((el) => `${el.className}: ${(el as HTMLElement).innerText}`));
      if (bad || boxes.length) problems.push(`${id} ${mode}: ${bad} ${boxes.join("; ")}`);
      if (SHOTS && mode === "Doc") await page.screenshot({ path: `${SHOTS}/t-${id}.png` });
    }
    assert.equal(await page.evaluate(() => (window as any).__server.saves.length), 0);
  });
  assert.deepEqual(problems, []);
});

test("a heading that keeps what follows is never left alone at the foot of a page", async () => {
  const line = (id: string, text: string, props = {}) => ({ id, type: "text", anchor: "flow", frame: { x: 0, y: 0, w: 0, h: "auto", rotation: 0, z: 0, layout: "flow" }, style: {}, props: { blocks: [{ type: "paragraph", runs: [{ text }] }], ...props } });
  const base = await libraryTemplate("tpl_instant_roofing_onepage");
  let pushed = 0;
  for (let filler = 40; filler < 56; filler += 1) {
    const definition = structuredClone(base), page = definition.pages[0], body = page.children.find((node: any) => node.props?.page_region === "body");
    body.children = [...Array.from({ length: filler }, (_, at) => line(`nd_fill_${at}`, `Line ${at}`)), line("nd_head", "The heading", { keep_next: true }), line("nd_after", "What it heads")];
    definition.pages = [page];
    await open(definition, async (view) => {
      const [head, after, last] = await view.evaluate(() => ["nd_head", "nd_after", "nd_fill_21"].map((id) => { const el = document.querySelector(`.fmde-canvas [data-node-id="${id}"]`)!; return [...document.querySelectorAll(".fmde-canvas .fmdoc-page")].indexOf(el.closest(".fmdoc-page")!); }));
      assert.equal(head, after, `${filler} lines before it`); if (head! > last!) pushed += 1;
    });
  }
  assert.ok(pushed > 0 && pushed < 16, `the page ends somewhere in this range (${pushed})`);
});

test("what stands in for something missing is not shown beside it, and stays in the template", async () => {
  const definition = await libraryTemplate("tpl_instant_roofing_options"), standIn = "!not_empty(org.logo_url)";
  const count = (value: unknown) => JSON.stringify(value).split(standIn).length - 1;
  assert.ok(count(definition) > 0);
  await open(definition, async (page) => {
    const ids = await page.evaluate((when) => { const out: string[] = []; const walk = (node: any) => { if (node?.bind?.if === when) out.push(node.id); (node?.children || []).forEach(walk); }; (window as any).__server.definition.pages.forEach(walk); return out; }, standIn);
    for (const id of ids) assert.equal(await page.locator(`.fmde-canvas [data-node-id="${id}"]:visible`).count(), 0, id);
    const plain = await page.evaluate(() => { const out: string[] = []; const walk = (node: any) => { const runs = node?.props?.blocks?.[0]?.runs; if (node?.type === "text" && !node.bind && runs?.length === 1 && !runs[0].bind && /^[A-Za-z ]{8,}$/.test(runs[0].text || "")) out.push(runs[0].text); (node?.children || []).forEach(walk); }; (window as any).__server.definition.pages.forEach(walk); return out; });
    const words = page.locator(".fmde-canvas").getByText(plain[0]!, { exact: true }).first(); await words.scrollIntoViewIfNeeded(); await words.click(); await page.keyboard.press("End"); await page.keyboard.type(" today");
    await page.waitForFunction(() => / today/.test(JSON.stringify((window as any).__server.definition)), undefined, { timeout: 15000 });
    const saved = await page.evaluate(() => (window as any).__server.definition);
    const typed = JSON.stringify(saved).match(/\{"text":"Your project proposal[^}]*\}?/)![0];
    assert.match(typed, /^\{"text":"Your project proposal today"/, "typed at once after the click, it is one run"); assert.doesNotMatch(typed, /color|transparent/);
    assert.match(JSON.stringify(saved), / today/); assert.equal(count(saved), count(definition), "still in the template");
  });
});

test("a colour picked in the middle of words colours what is typed next and nothing else", async () => {
  await open(await libraryTemplate("tpl_instant_roofing_options"), async (page) => {
    const words = page.locator(".fmde-canvas").getByText("Your project proposal", { exact: true }).first(); await words.click(); await page.keyboard.press("End"); await page.waitForTimeout(200);
    await page.evaluate(() => document.execCommand("foreColor", false, "#ff0000")); await page.keyboard.insertText("x"); await page.waitForTimeout(100);
    const colors = await page.evaluate(() => { const block = document.activeElement!.querySelector(".fmdoc-block")!, out: string[] = []; const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT); while (walk.nextNode()) out.push(getComputedStyle(walk.currentNode.parentElement!).color); return out; });
    assert.ok(colors.every((color) => !/, 0\)$/.test(color)), colors.join(" | "));
  });
});

test("a setting the document fills in, set here, keeps what it shows now to be changed here; one undo follows the document again", async () => {
  await open(await libraryTemplate("tpl_instant_roofing_detailed"), async (page) => {
    const config = () => page.evaluate(() => { let found: any = null; (window as any).FMDocModel.walkNodes((window as any).handle.editor.getDocument(), (node: any) => { if (node.id === "nd_proposal_lines") found = node.props.config.prices; }); return found; });
    const before = await config();
    assert.match(String(before), /\{\{.*'all'.*\}\}/, "it follows the document");
    const lines = page.locator(".fmde-canvas [data-node-id=nd_proposal_lines]").first();
    await lines.scrollIntoViewIfNeeded(); await lines.click({ position: { x: 60, y: 60 } }); await page.locator(".fmde-tray-body").waitFor(); await page.waitForTimeout(1500);
    const follow = page.locator(".fmde-tray button", { hasText: "Set by the document" });
    if (!await follow.count()) await page.locator(".fmde-tray button", { hasText: "More settings" }).first().click();
    await follow.first().waitFor();
    assert.equal(await page.locator(".fmde-tray").getByText(/set it here instead/i).count(), 0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/setting-follows.png` });
    await follow.first().click(); await page.waitForTimeout(600);
    assert.equal(await config(), "all", "what it showed (every line priced), not the widget's default");
    assert.equal(await page.locator(".fmde-tray [data-tray-field=prices] select").inputValue(), "all");
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement)?.closest("[data-tray-field]")?.getAttribute("data-tray-field")), "prices", "ready to change here");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/setting-kept.png` });
    await page.evaluate(() => (window as any).handle.editor.undo()); await page.waitForTimeout(500);
    assert.equal(await config(), before, "one undo follows the document again");
    assert.equal(await page.locator(".fmde-tray button", { hasText: "Set by the document" }).count(), 1, "and the tray says so");
  });
});
