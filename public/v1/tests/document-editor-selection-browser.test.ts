// One selection, one outline, and items that stay where they are put. Named tests for what people reported, and a
// random run that looks for the rest: EDITOR_SEEDS=1-40 EDITOR_STEPS=60 for a long one, EDITOR_SEEDS=17 to repeat one.
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { test } from "node:test";
import { act, done, plan, sameForCustomer, teach, type Step } from "./helpers/editor-monkey.js";
import { libraryTemplate, open } from "./helpers/template-editor-page.js";

const TEMPLATES = ["tpl_change_order_default", "long", "tpl_instant_roofing_twopage", "tpl_invoice_default", "tpl_instant_roofing_package"];
const seeds = (process.env.EDITOR_SEEDS || "1,2,3").split(",").flatMap((part) => { const [from, to] = part.split("-").map(Number); return Array.from({ length: (to || from!) - from! + 1 }, (_, at) => from! + at); });
const length = Number(process.env.EDITOR_STEPS || 22);

/** A library template, or one whose text runs on over pages that only exist because of it. */
async function template(id: string) {
  if (id !== "long") return libraryTemplate(id);
  const definition: any = await libraryTemplate("tpl_change_order_default"); let body: any = null;
  (function find(nodes: any[]) { for (const node of nodes || []) { if (!body && node.type === "frame" && node.props?.page_region === "body") body = node; find(node.children); } })(definition.pages[0].children);
  body.children.push(...Array.from({ length: 70 }, (_, at) => ({ id: `nd_more_${at}`, type: "text", anchor: "flow", frame: { x: 0, y: 0, w: 0, h: 0, z: 0 }, props: { blocks: [{ id: `bl_more_${at}`, type: "paragraph", runs: [{ text: `Paragraph ${at + 1}. Work is carried out in the order it is listed, weather permitting, and the site is left clean at the end of each day.` }] }] } })));
  return definition;
}

async function play(name: string, steps: Step[], log?: (at: number) => void): Promise<{ at: number; wrong: string } | null> {
  let failed: { at: number; wrong: string } | null = null;
  await open(await template(name), async (page) => {
    await teach(page);
    for (let at = 0; at < steps.length && !failed; at++) {
      log?.(at);
      const wrong = await act(page, steps[at]!).catch((error) => `${steps[at]!.op}: ${String(error).split("\n")[0]}`);
      if (wrong) { failed = { at, wrong }; if (process.env.EDITOR_LOG) console.log(await page.evaluate(() => (window as any).handle.editor.outlineSteps())); }
    }
    if (!failed) { const wrong = await sameForCustomer(page); if (wrong) failed = { at: steps.length - 1, wrong }; }
  }, undefined, { motion: true });
  return failed;
}
/** The fewest steps that still go wrong. */
async function shortest(name: string, steps: Step[]) {
  let kept = steps;
  for (let size = Math.ceil(kept.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) {
    for (let from = 0; from < kept.length - 1;) {
      const without = [...kept.slice(0, from), ...kept.slice(Math.min(from + size, kept.length - 1))];
      if (without.length < kept.length && await play(name, without)) kept = without; else from += size;
    }
  }
  return kept;
}

const problems = (page: Page) => page.evaluate(() => (window as any).handle.editor.outlineProblems() as string[]);
const outlines = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".fmde-selbox,.fmde-doc-object-chrome")].filter((item) => item.getClientRects().length).length);
const box = (page: Page, id: string) => page.evaluate((id) => (window as any).__t.box(id), id);
const saved = (page: Page) => page.evaluate(() => JSON.stringify((window as any).handle.editor.getDocument()));
const LOGO = "nd_e0uel794de72n";

test("the logo, resized, then something else, then the other mode: never an outline on its own", async () => {
  await open(await template("tpl_change_order_default"), async (page) => {
    await teach(page);
    const logo = page.locator(`.fmde-stage [data-node-id="${LOGO}"]`).first(), selected = () => page.evaluate(() => (window as any).handle.editor.selection() as string[]);
    for (const mode of ["doc", "visual"]) {
      await page.evaluate((mode) => (window as any).handle.editor.setMode(mode), mode); await page.waitForTimeout(400);
      assert.deepEqual([await outlines(page), await problems(page)], [0, []], `${mode}: nothing is selected yet`);
      const at = (await logo.boundingBox())!; await page.mouse.click(at.x + 20, at.y + at.height / 2); await page.waitForTimeout(400);
      assert.deepEqual([await selected(), await outlines(page), await problems(page)], [[LOGO], 1, []], mode);
      const handle = (await page.locator(".fmde-selbox .fmde-handle-se:visible,.fmde-doc-resize-se:visible,.fmde-img-handle:visible").first().boundingBox())!;
      const before = await box(page, LOGO);
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down(); await page.mouse.move(handle.x + 30, handle.y + 12, { steps: 5 });
      assert.deepEqual(await problems(page), [], `${mode}: while resizing`);
      await page.mouse.up(); await page.waitForTimeout(400);
      const after = await box(page, LOGO); assert.notEqual(after.w, before.w);
      assert.deepEqual([await selected(), await outlines(page), await problems(page)], [[LOGO], 1, []], `${mode}: a resize keeps the selection`);
      const words = (await page.locator(".fmde-stage .fmdoc-text [data-block-id]").filter({ hasText: /\w{4}/ }).nth(4).boundingBox())!; await page.mouse.click(words.x + 12, words.y + words.height / 2); await page.waitForTimeout(300);
      assert.ok(!(await selected()).includes(LOGO)); assert.deepEqual(await problems(page), [], `${mode}: after clicking somewhere else`);
      for (const next of [mode === "doc" ? "visual" : "doc", "preview", mode]) { await page.evaluate((mode) => (window as any).handle.editor.setMode(mode), next); await page.waitForTimeout(250); assert.deepEqual(await problems(page), [], `${mode} to ${next}`); }
    }
  });
});

const financing = (frame: object) => ({ id: "nd_fin", type: "widget", name: "", anchor: "flow", frame, style: {}, locks: {}, visible: true, props: { widget: "doc.financing@1", config: {} } });
test("a widget in the page header, put behind the text and dragged, stays under the hand", async () => {
  const definition: any = await template("tpl_change_order_default"); let body: any = null;
  (function find(nodes: any[]) { for (const node of nodes || []) { if (!body && node.type === "frame" && node.props?.page_region === "body") body = node; find(node.children); } })(definition.pages[0].children);
  definition.pages[0].children.unshift({ id: "nd_header", type: "frame", name: "Header", anchor: "flow", frame: { x: 0, y: 0, w: 540, h: 100, layout: "flow", z: 0 }, style: {}, locks: {}, visible: true, props: { page_region: "header", flow: { direction: "column", gap: 4, padding: [0, 0, 0, 0] } }, children: [financing({ x: 0, y: 0, w: 180, h: 96, z: 0, layout: "flow" })] });
  await open(definition, async (page) => {
    await teach(page);
    const item = page.locator('.fmde-stage [data-node-id="nd_fin"]').first(); let at = (await item.boundingBox())!;
    await page.mouse.click(at.x + at.width / 2, at.y + 20); await page.waitForTimeout(400);
    const seen = await box(page, "nd_fin"); await page.locator("[data-widget-layout=behind]:visible").first().dispatchEvent("click"); await page.waitForTimeout(400);
    const behind = await box(page, "nd_fin"); assert.ok(Math.abs(behind.x - seen.x) <= 1 && Math.abs(behind.y - seen.y) <= 1, `${JSON.stringify(seen)} to ${JSON.stringify(behind)}`);
    const before = await saved(page); at = (await item.boundingBox())!;
    await page.mouse.move(at.x + 20, at.y + 8); await page.mouse.down(); await page.mouse.move(at.x + 220, at.y + 320, { steps: 8 });
    const held = await box(page, "nd_fin"); await page.mouse.up(); await page.waitForTimeout(400);
    const landed = await box(page, "nd_fin");
    assert.notDeepEqual(held, behind); assert.ok(held.page === landed.page && Math.abs(held.x - landed.x) <= 1 && Math.abs(held.y - landed.y) <= 1, `${JSON.stringify(held)} to ${JSON.stringify(landed)}`);
    assert.ok(landed.x >= 0 && landed.y >= 0 && landed.x + landed.w <= landed.pw + 1 && landed.y + landed.h <= landed.ph + 1); assert.deepEqual(await problems(page), []);
    // Behind the text it can still be taken hold of, wherever there are no words over it.
    at = (await item.boundingBox())!; let taken = 0;
    for (const [fx, fy] of [[0.95, 0.5], [0.5, 0.95], [0.95, 0.95], [0.5, 0.3], [0.1, 0.7]] as const) {
      await page.evaluate(() => (window as any).handle.editor.select(null)); await page.mouse.click(at.x + at.width * fx, at.y + at.height * fy); await page.waitForTimeout(150);
      if ((await page.evaluate(() => (window as any).handle.editor.selection()))[0] === "nd_fin") taken++;
    }
    assert.ok(taken >= 1, "it could not be selected anywhere");
    assert.equal(await sameForCustomer(page), ""); await page.evaluate(() => (window as any).handle.editor.undo()); assert.equal(await saved(page), before);
  });
});

test("an item lost far outside its page is brought back when the template is opened, and nothing is saved", async () => {
  const definition: any = await template("tpl_change_order_default");
  definition.pages[0].children.push({ ...financing({ x: 900, y: 4200, w: 180, h: 96, z: 1, layout: "absolute" }), anchor: "page" });
  await open(definition, async (page) => {
    await teach(page); const at = await box(page, "nd_fin");
    assert.ok(at && at.x >= 0 && at.y >= 0 && at.x + at.w <= at.pw + 1 && at.y + at.h <= at.ph + 1, JSON.stringify(at));
    assert.equal(await page.evaluate(() => (window as any).handle.editor.isDirty?.() ?? false), false);
    // Nobody, person or assistant, can put it out of reach or give it a size that is not one.
    for (const frame of [{ x: 5000, y: -9000, w: 180, h: 96 }, { x: NaN, y: 20, w: Infinity, h: 96 }, { x: 40, y: 40, w: -20, h: 0 }]) {
      await page.evaluate((frame) => (window as any).handle.editor.apply({ type: "node.move", node_id: "nd_fin", frame }), frame); await page.waitForTimeout(150);
      const now = await box(page, "nd_fin"); assert.ok(now && now.w > 4 && now.x + now.w > 0 && now.x < now.pw && now.y + now.h > 0 && now.y < now.ph, `${JSON.stringify(frame)} ${JSON.stringify(now)}`);
    }
  });
});

test("an item lost from a page's header is brought back whole, and the page is drawn a few times, not for ever", async () => {
  const definition: any = await template("tpl_change_order_default"), page0 = definition.pages[0];
  page0.children.unshift({ id: "nd_head", type: "frame", name: "Header", frame: { h: 24, w: 460, x: 104, y: 16, z: 0, layout: "flow", rotation: 0, constraints: { h: "stretch", v: "top" } }, locks: {}, style: {}, visible: true,
    props: { clip: false, page_region: "header", flow: { gap: 0, wrap: false, align: "stretch", padding: [0, 0, 0, 0], direction: "column" }, chain: { id: "doc_head", index: 0 } },
    children: [{ ...financing({ x: 306, y: 4200, w: 180, h: 60, z: 1, layout: "absolute" }), anchor: "page" }] });
  await open(definition, async (page) => {
    await page.waitForTimeout(500);
    const drawn = await page.evaluate(async () => { let n = 0; (window as any).handle.editor.on("render", () => { n++; }); await new Promise((done) => setTimeout(done, 1500)); return n; });
    assert.ok(drawn < 4, `still drawing: ${drawn}`);
    await teach(page);
    const at = await box(page, "nd_fin");
    assert.ok(at && at.x >= -1 && at.y >= -1 && at.x + at.w <= at.pw + 1 && at.y + at.h <= at.ph + 1, JSON.stringify(at));
    assert.equal(await page.evaluate(() => (window as any).handle.editor.isDirty?.() ?? false), false);
  });
});

test("clicking an empty page header changes nothing; typing in it makes it part of the template", async () => {
  await open(await template("tpl_change_order_default"), async (page) => {
    const header = page.locator(".fmde-stage [data-fmde-doc-placeholder]").first(), before = await saved(page), at = (await header.boundingBox())!;
    await page.mouse.click(at.x + 60, at.y + at.height / 2); await page.waitForTimeout(300); assert.equal(await saved(page), before);
    await page.keyboard.type("Sample Roofing LLC", { delay: 25 }); await page.waitForTimeout(700);
    assert.match(await saved(page), /"page_region":"header"/); assert.match(await page.locator('.fmde-stage [data-page-region="header"]').first().innerText(), /Sample Roofing LLC/);
    for (let tries = 0; tries < 30 && await saved(page) !== before; tries++) { await page.evaluate(() => (window as any).handle.editor.undo()); await page.waitForTimeout(60); }
    const region = await saved(page); assert.doesNotMatch(region, /"page_region":"header"/);
  });
});

for (const seed of seeds) test(`whatever is done, in any order: seed ${seed}`, { timeout: 900_000 }, async () => {
  const name = TEMPLATES[seed % TEMPLATES.length]!, steps = plan(seed, length), failed = await play(name, steps);
  if (process.env.EDITOR_LOG) console.log(name, JSON.stringify(done));
  if (!failed) return;
  const told = (list: Step[]) => list.map((step) => `${step.op}(${step.n.map((n) => n.toFixed(3)).join(" ")})`).join("\n  ");
  const short = process.env.EDITOR_SHRINK === "0" ? steps.slice(0, failed.at + 1) : await shortest(name, steps.slice(0, failed.at + 1)), again = await play(name, short);
  assert.fail(`seed ${seed} on ${name}, step ${failed.at + 1}: ${failed.wrong}\nshortest (${again?.wrong || "not every time"}):\n  ${told(short)}`);
});
