import assert from "node:assert/strict";
import test, { after } from "node:test";
import { openStudio } from "./helpers/document-editor-page.js";
import { activityCompany, closeActivityBrowser, openActivity, PEOPLE } from "./helpers/presentation-activity-page.js";

// What presentations did (libraries/apps/presentation-activity) in the browser, on the whole server with a few hundred
// made-up sittings and one real customer: the page, one presentation and its slides, a project's visits, the switch and
// the dashboard's pieces, wide and narrow. The figures themselves are checked in presentation-activity.test.ts.
after(closeActivityBrowser);
type Json = Record<string, any>;
const texts = (page: any, selector: string) => page.locator(selector).allInnerTexts() as Promise<string[]>;
const wide = (page: any) => page.evaluate(() => [...document.querySelectorAll("#host, #host .fmpa-scroll, #host .fmpa-in, .fmsp-body")].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className || el.id));

test("the page answers for the company: figures, days, presentations and people, by person and as a file", async () => {
  await openActivity({ view: "page" }, async ({ page, org, shot, calls }) => {
    await page.locator('[data-grid="presentations"] >> text=Roof replacement').first().waitFor(); await page.locator(".fmpa-chart svg, .fmpa-chart .fmpa-days").first().waitFor();
    await shot("page");
    const figures = await texts(page, "[data-figures] > *"); assert.ok(figures.length >= 3, figures.join("|"));
    const people = (await texts(page, '[data-grid="people"]')).join(" "); for (const [, name] of PEOPLE.slice(0, 2)) assert.match(people, new RegExp(name));
    assert.match(people, /Stopped presenting[\s\S]*Theo Lindqvist/);
    const count = async () => Number((await page.locator("[data-figures] b, [data-figures] strong").first().innerText()).replace(/\D/g, "")), everyone = await count();
    await page.getByRole("button", { name: "Filters" }).click(); await page.getByRole("menuitemradio", { name: "Maya Ortiz" }).or(page.getByRole("menuitem", { name: "Maya Ortiz" })).first().click();
    await page.locator(".fms-chip", { hasText: "Maya Ortiz" }).waitFor();
    await page.waitForFunction((all: number) => Number((document.querySelector("[data-figures] b, [data-figures] strong")?.textContent || "").replace(/\D/g, "")) < all, everyone);
    assert.ok(calls.some((call) => call.includes("person=rep_maya")));
    await page.getByRole("button", { name: "Download" }).click();
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Presentations" }).click()]);
const asked = new URL(file.url()), csv = await org.app.inject({ method: "GET", url: asked.pathname + asked.search, headers: org.headers });
    assert.match(asked.search, /person=rep_maya/); assert.equal(csv.statusCode, 200); assert.match(String(csv.headers["content-disposition"]), /\.csv/); assert.match(csv.body, /Roof replacement/);
    await page.locator(".fms-chip", { hasText: "Maya Ortiz" }).click(); await page.waitForFunction((all: number) => Number((document.querySelector("[data-figures] b, [data-figures] strong")?.textContent || "").replace(/\D/g, "")) === all, everyone);
    await page.locator('[data-grid="presentations"] >> text=Roof replacement').first().click();
    await page.locator(".fmpa-slide").first().waitFor(); assert.deepEqual(await page.evaluate("places"), [org.ids.itemized]);
    // The two pages slide over each other: once that is done there is one left, and one Back.
    await page.waitForFunction(() => [...document.querySelectorAll("[data-back]")].filter((node) => (node as any).checkVisibility({ visibilityProperty: true })).length === 1);
    await page.locator("[data-back]:visible").click(); await page.locator('[data-grid="people"]').waitFor();
  });
});

test("one presentation: its slides as pictures with their time, signed or not, and a slide beside the page", async () => {
  const { ids } = await activityCompany();
  await openActivity({ view: "page", module: ids.itemized }, async ({ page, shot }) => {
    await page.locator(".fmpa-slide fmpa-picture > *").first().waitFor(); await shot("one");
    assert.ok(await page.locator(".fmpa-slide").count() > 4); assert.equal(await page.locator(".fmpa-on .holds").count(), 1);
    await page.locator("[data-look]", { hasText: "Signed or not" }).click(); assert.ok(await page.locator(".fmpa-slide .not_signed").count() > 4);
    await page.locator(".fmpa-slide").nth(1).click();
    const panel = page.locator(".fmpa-panel"); await panel.locator("fmpa-picture > *").first().waitFor(); assert.match((await texts(page, ".fmpa-panel-title")).join(), /Slide 2 of/);
    await page.getByRole("button", { name: "Next slide" }).click(); await page.locator(".fmpa-panel-title", { hasText: "Slide 3 of" }).waitFor(); await shot("slide");
    assert.equal(await page.locator(".fmpa-slide.open").count(), 1);
    await page.keyboard.press("Escape"); await panel.waitFor({ state: "detached" }); assert.equal(await page.locator(".fmpa-slide.open").count(), 0);
  });
});

test("a project says who is looking now, and its visits say what was looked at again and opened", async () => {
  const org = await activityCompany();
  await org.look(2, 20);
  await openActivity({ view: "strip" }, async ({ page, shot }) => {
    const strip = page.locator(".fmpa-strip"); await strip.waitFor(); assert.match(await strip.innerText(), /Dana Whitfield is looking at it now/);
    await strip.click(); const visits = page.locator(".fmpa-visit"); await visits.first().waitFor(); await shot("visits");
    assert.equal(await visits.count(), 3); assert.equal(await page.locator('.fmpa-visit-head[aria-expanded="true"]').count(), 1);
    await visits.nth(1).locator(".fmpa-visit-head").click(); assert.match(await visits.nth(1).innerText(), /What the warranty covers/); assert.ok(await visits.nth(1).locator(".fa-rotate-left").count() >= 1, "looked at again");
    await strip.click({ force: true }).catch(() => undefined); await page.keyboard.press("Escape"); await page.locator(".fmpa-visit").first().waitFor({ state: "detached" });
  });
});

test("the switch stops it, and the page says so and turns it on again", async () => {
  const { ctx, inject } = await activityCompany(), path = `organizations/${ctx.orgId}/presentation-activity/settings`;
  await inject("PUT", path, { on: false });
  await openActivity({ view: "page" }, async ({ page, shot }) => {
    const on = page.locator("[data-turn-on]"); await on.waitFor(); assert.match(await page.locator("body").innerText(), /Presentation activity is off/);
    assert.ok(await page.locator('.fmpa-figures').isVisible(), 'what was recorded before stays'); await shot('off');
    await on.click(); await on.waitFor({ state: 'detached' });
    assert.deepEqual((await inject("GET", path)).settings, { on: true });
  });
});

test("nothing runs over at any width, light or dark, and each dashboard piece stands by itself", async () => {
  const { ids } = await activityCompany(), sizes: Array<[string, number, number, boolean]> = [["phone", 390, 844, true], ["small", 320, 640, true], ["tablet", 820, 1180, true], ["beside", 560, 800, false]];
  for (const [name, width, height, touch] of sizes) for (const query of [{ view: "page" }, { view: "page", module: ids.itemized }] as Json[]) {
    await openActivity({ ...query, ...(name === "small" ? {} : { dark: "1" }) }, async ({ page, shot }) => {
      await page.locator(query.module ? ".fmpa-slide" : '[data-grid="presentations"] >> text=Roof replacement').first().waitFor(); await page.waitForTimeout(150);
      assert.deepEqual(await wide(page), [], `${name} ${query.module ? "one" : "page"}`); await shot(`${name}-${query.module ? "one" : "page"}`);
    }, { width, height, touch });
  }
  for (const tile of ["presentation_activity", "presentation_activity_presentations", "presentation_activity_people"]) for (const w of ["300", "640"])
    await openActivity({ tile, w, h: "340" }, async ({ page, shot }) => { await page.locator("#host [data-figures] > *, #host [data-grid] > *").first().waitFor(); assert.deepEqual(await wide(page), [], `${tile} ${w}`); await shot(`${tile}-${w}`); }, { width: 700, height: 420 });
});

test("Template Studio opens it from a presentation's menu, at an address of its own, and Back leads out", async () => {
  const { ids } = await activityCompany();
  await openStudio({ studioSection: "presentations" }, async ({ page, route }) => {
    await page.evaluate(() => { const files = new Map(); Object.assign((window as any).FirstMateEmbeddableApps, { ensureFiles: (urls: string[]) => Promise.all(urls.map((url) => { if (!files.has(url)) files.set(url, new Promise((done, no) => { const script = document.createElement("script"); script.src = url; script.onload = done; script.onerror = no; document.head.append(script); })); return files.get(url); })) }); });
    for (const file of ["app-screens/app-screens.js", "apps/presentation-activity/core.js"]) await page.addScriptTag({ url: `/libraries/${file}` });
    const card = page.locator(`[data-card-id="${ids.itemized}"]`); await card.waitFor();
    await card.locator("[data-card-menu]").click(); await page.getByRole("menuitem", { name: "Activity", exact: true }).click();
    await page.locator(".fmpa-slide").first().waitFor(); assert.equal((await route()).studioDocument, `activity:${ids.itemized}`);
    // Out of the presentation to the company's page, then out to the list.
    // The two pages slide over each other: once that is done there is one left, and one Back.
    await page.waitForFunction(() => [...document.querySelectorAll("[data-back]")].filter((node) => (node as any).checkVisibility({ visibilityProperty: true })).length === 1);
    await page.locator("[data-back]:visible").click(); await page.locator('[data-grid="people"]').waitFor(); assert.equal((await route()).studioDocument, "activity");
    await page.locator("[data-back]:visible").click(); await card.waitFor(); assert.equal((await route()).studioDocument, undefined); await page.locator(".fmpa-page").waitFor({ state: "detached" });
  });
});
