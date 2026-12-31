import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright-core";
import { openStudio, organization } from "./helpers/document-editor-page.js";

// Templates' Presentations tab (docs/architecture/presentation-modules.md, "The Presentations tab") on the real server:
// the cards and their menu, New, the editor in the tab's own place, its address and the ways back.

type Json = Record<string, any>;
const TAB = { studioSection: "presentations" };
const cards = (page: Page) => page.locator('[data-card="presentation"]');
const card = (page: Page, name: string) => cards(page).filter({ has: page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });
const names = (page: Page) => page.locator('[data-card="presentation"] [data-card-info] strong').allTextContents();
const choose = async (page: Page, name: string, item: string) => { await card(page, name).locator("[data-card-menu]").click(); await page.getByRole("menuitem", { name: item, exact: true }).click(); };
const editor = (page: Page) => page.locator(".fmpeh .fmde-stage .fmdoc-page").first();
const back = (page: Page) => page.locator(".fmpeh").getByRole("button", { name: "Presentations" }).first();
const call = async (method: string, rest: string, payload?: Json) => {
  const org = await organization(), answer = await org.app.inject({ method, url: `/v1/document-modules/organizations/${org.ctx.orgId}/${rest}`, headers: org.headers, ...(payload ? { payload } : {}) });
  assert.ok(answer.statusCode < 300, answer.body);
  return answer.json() as Json;
};

test("the tab stands after Documents and lists the presentations; the menu renames, copies, archives and brings back", async () => {
  await openStudio(TAB, async ({ page, shot }) => {
    await cards(page).first().waitFor();
    assert.deepEqual((await page.locator("[data-app-header] [data-tab]").evaluateAll((tabs) => tabs.map((tab) => (tab as HTMLElement).dataset.tab))).slice(0, 2), ["templates", "presentations"]);
    assert.equal(await page.locator('[data-tab="presentations"]').getAttribute("aria-current"), "page");
    const deck = card(page, "Good / Better / Best presentation");
    assert.match(await deck.locator("small").innerText(), /^8 slides · \d+ proposals?$/);
    assert.ok(await deck.locator("small span").getAttribute("title"), "the proposals are named on hover");
    assert.equal(await deck.locator("[data-card-picture].slide").count(), 1);
    await shot("tab-list");

    await choose(page, "Good / Better / Best presentation", "Duplicate");
    await card(page, "Good / Better / Best presentation \\(copy\\)").waitFor();
    await choose(page, "Good / Better / Best presentation \\(copy\\)", "Rename");
    await page.locator("[data-name-input]").fill("Storm damage");
    await page.locator("[data-name-save]").click();
    await card(page, "Storm damage").waitFor();

    page.once("dialog", (dialog) => void dialog.accept());
    await choose(page, "Storm damage", "Archive");
    await page.waitForFunction(() => ![...document.querySelectorAll("[data-card] strong")].some((name) => name.textContent === "Storm damage"));
    const { modules } = await call("GET", "presentation-modules?status=archived");
    assert.deepEqual(modules.map((row: Json) => row.name), ["Storm damage"]);
    await call("PATCH", `presentation-modules/${modules[0].id}`, { status: "active" });
  });
});

test("New makes one from a deck and opens it in the editor; what is changed there is a draft the card tells of", async () => {
  await openStudio(TAB, async ({ page, route, shot }) => {
    await cards(page).first().waitFor();
    const before = await names(page);
    await page.locator("[data-studio-new]").click();
    await page.locator("[data-make-option]").first().waitFor();
    assert.deepEqual(await page.locator("[data-make-option] strong").allTextContents().then((all) => all.slice(-2)), ["Blank presentation", "Visualization"]);
    await shot("tab-new");
    await page.locator('[data-make-option="roofing_gutters"]').click();
    await editor(page).waitFor();
    const open = await route();
    assert.equal(open.studioSection, "presentations");
    assert.ok(open.studioDocument);
    assert.equal(await page.locator(".fmpeh.is-inline").count(), 1, "in the tab's place, not over the page");
    assert.match(await editor(page).innerText(), /your customer/, "the company fills it in");
    await shot("tab-editor");

    const name = page.locator(".fmpeh .efr-name").first();
    await name.fill("Gutters for you"); await name.press("Enter");
    await page.waitForFunction(() => /Draft/i.test(document.querySelector(".fmpeh .efr-head")?.textContent || ""));
    await back(page).click();
    await card(page, "Gutters for you").waitFor();
    assert.match(await card(page, "Gutters for you").locator("small").innerText(), /Unpublished changes/);
    assert.deepEqual(await route(), TAB);
    assert.equal(await page.locator(".fmpeh").count(), 0);
    assert.equal((await names(page)).length, before.length + 1);
  }, { agent: false });
});

test("its address opens it again, and the browser's Back closes it", async () => {
  const { modules } = await call("GET", "presentation-modules"), [first, second] = modules as [Json, Json];
  await openStudio({ ...TAB, studioDocument: first.id }, async ({ page, route }) => {
    await editor(page).waitFor();
    assert.equal(await cards(page).count(), 0);
    await back(page).click();
    await cards(page).first().waitFor();
    assert.deepEqual(await route(), TAB);
    await cards(page).nth(1).locator("[data-card-open]").click();
    await editor(page).waitFor();
    assert.equal((await route()).studioDocument, second.id);
    await page.evaluate(() => (window as any).Portal.navigation.back());
    await page.waitForFunction(() => !document.querySelector(".fmpeh"));
    assert.ok(await cards(page).first().isVisible());
    assert.deepEqual(await route(), TAB);
  }, { agent: false });
});

test("Back does not lose a change that could not be saved: the presentation stays open at its address", async () => {
  const { modules } = await call("GET", "presentation-modules"), id = (modules as Json[])[0]!.id;
  let offline = false;
  await openStudio(TAB, async ({ page, route }) => {
    await cards(page).first().waitFor();
    await cards(page).first().locator("[data-card-open]").click();
    await editor(page).waitFor();
    offline = true;
    const name = page.locator(".fmpeh .efr-name").first();
    await name.fill("Kept"); await name.press("Enter");
    await page.evaluate(() => (window as any).Portal.navigation.back());
    await page.waitForFunction(() => (window as any).__route.studioDocument);
    assert.equal((await route()).studioDocument, id);
    assert.equal(await page.locator(".fmpeh").count(), 1);
    offline = false;
  }, { agent: false, offline: (url, method) => offline && method === "PUT" && url.endsWith("/draft") ? 503 : 0 });
});

test("a phone has one card to a row and the editor whole; someone who may not change the company's settings has no tab", async () => {
  await openStudio(TAB, async ({ page, shot }) => {
    await cards(page).nth(1).waitFor();
    const boxes = await Promise.all([0, 1].map((at) => cards(page).nth(at).boundingBox()));
    assert.ok(boxes[1]!.y > boxes[0]!.y + boxes[0]!.height - 1 && boxes[0]!.width > 300);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await cards(page).first().locator("[data-card-open]").click();
    await editor(page).waitFor();
    const slide = (await editor(page).boundingBox())!;
    assert.ok(slide.x >= 0 && slide.x + slide.width <= 391);
    await shot("tab-phone");
  }, { agent: false, touch: true, viewport: { width: 390, height: 844 } });
  await openStudio(TAB, async ({ page }) => {
    await page.locator('[data-card="template"]').first().waitFor();
    assert.equal(await page.locator('[data-tab="presentations"]').count(), 0);
  }, { mayUse: false });
});

test("a slide's menu hides it, locks it, starts a section and says when it is shown; the showroom link plays what is published", async () => {
  let url = "";
  await openStudio(TAB, async ({ page, shot }) => {
    await cards(page).first().waitFor();
    await choose(page, "Good / Better / Best presentation", "Showroom screen");
    await page.locator("[data-showroom-make]").click();
    await page.locator(".fmdx-showroom-code svg").waitFor();
    await shot("showroom");
    url = await page.locator(".fmdx-showroom-url").innerText();
    await page.locator(".fmdx-modal-close").click();
    await page.locator(".fmdx-modal").waitFor({ state: "detached" });

    await card(page, "Good / Better / Best presentation").locator("[data-card-picture]").click();
    await editor(page).waitFor();
    const slide = page.locator(".fmwe-ch-pagecard").nth(1), pick = async (label: string) => { await slide.hover(); await slide.locator(".fmwe-ch-page-more").click(); await page.locator(".fmwe-page-menu").waitFor(); if (label === "Hide slide") await shot("slide-menu"); await page.locator(".fmwe-page-menu button", { hasText: label }).click(); };
    await pick("Hide slide");
    await page.locator(".fmwe-ch-pagecard[data-fmpe-kept]").waitFor();
    await pick("Start a section");
    await page.locator(".fmpe-ask input").fill("Why us");
    await page.keyboard.press("Enter");
    await slide.locator(".fmpe-section", { hasText: "Why us" }).waitFor();
    await pick("Shown only when");
    await shot("slide-when");
    await page.locator(".fmpe-ask input").fill("Gutters");
    await page.keyboard.press("Enter");
    await slide.locator(".fmpe-marks span").nth(1).waitFor();
    await pick("Lock slide");
    await slide.locator(".fmpe-marks span").nth(2).waitFor(); // hidden, locked, only when
    // Locked, it stays as it is: the menu offers no more than to unlock it, and a change never reaches the draft.
    await slide.hover(); await slide.locator(".fmwe-ch-page-more").click();
    assert.equal(await page.locator(".fmwe-page-menu button", { hasText: "Shown only when" }).isDisabled(), true);
    assert.equal(await page.locator(".fmwe-page-menu button", { hasText: "Delete slide" }).isDisabled(), true);
    await page.keyboard.press("Escape");
    assert.match(String(await slide.locator(".fmpe-marks span").nth(2).getAttribute("title")), /gutters/i);
    await shot("slide-marks");
    const { modules } = await call("GET", "presentation-modules"), id = modules.find((row: Json) => row.name === "Good / Better / Best presentation").id;
    let saved: Json = {};
    for (let tries = 0; tries < 60 && !saved.locked; tries++) { saved = (await call("GET", `presentation-modules/${id}/editing`)).presentation.layout.pages[1]; if (!saved.locked) await page.waitForTimeout(100); }
    assert.deepEqual([saved.hidden, saved.locked, saved.section, saved.when.rules[0].value], [true, true, "Why us", "Gutters"]);

    await page.locator(".fmpeh").getByRole("button", { name: "Present", exact: true }).first().click();
    await page.locator(".fmpe-present .fmdoc-page").first().waitFor();
    await page.locator(".fmpe-present-phone").click();
    await page.locator(".fmpe-present[data-phone] .fmdp[data-column]").waitFor();
    await page.waitForTimeout(500);
    await shot("present-phone");
    await page.keyboard.press("Escape");
    await page.locator(".fmpe-present").waitFor({ state: "detached" });
  });
  const token = decodeURIComponent(url.split("/l/")[1] || url.split("#")[1] || "");
  const answer = await (await organization()).app.inject({ method: "GET", url: `/v1/document-modules/public/presentations/${encodeURIComponent(token)}` }), screen = (answer.json() as Json).presentation;
  assert.ok(screen.kiosk.idle_s > 0);
  assert.equal(screen.customer, null);
});
