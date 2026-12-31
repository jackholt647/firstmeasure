import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright-core";
import { openStudio, organization } from "./helpers/document-editor-page.js";
import { setPhotoLookForTests } from "../visuals/photo-areas.js";
import { useVisualLibrary } from "./helpers/visual-library.js";

// One person's way through it (docs/architecture/presentation-visuals.md): finds a visualization by a word, puts it on
// the slide, sees what it follows in the estimate, makes one of their own from a photo and finds it again.
type Json = Record<string, any>;
const TAB = { studioSection: "presentations" };
const PHOTO = new URL("../../portal/landing/variants/email/media/card_residential.jpg", import.meta.url), SAMPLE = new URL("../../measure/internal/rendered_assets/wood-albedo.jpg", import.meta.url);
const call = async (path: string) => { const org = await organization(); return (await org.app.inject({ method: "GET", url: path.replace(":org", org.ctx.orgId), headers: org.headers })).json() as Json; };
const saved = (page: Page) => page.waitForFunction(() => document.querySelector<HTMLElement>(".fmsb [data-editor-state]")?.dataset.state === "saved");
const visuals = (page: Page) => page.locator('.fmpeh .fmde-stage [data-node-id]').filter({ has: page.locator("[data-fmdp-commands]") });
/** What a look at that photo finds, in thousandths of it. */
const SEEN: [string, number[][], number, number][] = [["roof", [[329, 410], [658, 288], [777, 388], [730, 474], [694, 451], [561, 413], [636, 653], [413, 950], [429, 436]], 42, 24], ["roof", [[107, 639], [329, 410], [429, 436], [413, 950]], 31, 23], ["roof", [[761, 488], [919, 590], [883, 1000], [822, 1000], [854, 886], [668, 819], [636, 758], [637, 657]], 29, 25], ["roof", [[531, 792], [854, 884], [822, 1000], [486, 1000]], 28, 12], ["wall", [[147, 703], [413, 984], [413, 1000], [220, 1000], [180, 914]], 30, 11], ["roof", [[561, 413], [694, 449], [729, 519], [636, 653]], 16, 12], ["wall", [[413, 979], [635, 655], [635, 760], [510, 946], [510, 1000], [413, 1000]], 24, 9], ["roof", [[658, 361], [757, 394], [778, 454], [730, 508]], 13, 11], ["wall", [[655, 513], [729, 465], [730, 571], [670, 628], [635, 653], [637, 587]], 12, 9], ["wall", [[729, 465], [771, 399], [774, 547], [731, 605]], 8, 9], ["roof", [[329, 410], [399, 360], [450, 381], [429, 436]], 11, 5], ["window", [[248, 807], [275, 834], [276, 941], [253, 919]], 3, 6], ["window", [[279, 837], [308, 866], [308, 970], [282, 946]], 3, 6], ["window", [[312, 869], [342, 900], [341, 998], [313, 975]], 3, 6]];
/** Taps on the photo, as shares of it. */
async function outline(page: Page, points: number[][]) {
  const box = (await page.locator(".fmpt-photo").boundingBox())!;
  for (const [x, y] of [...points, points[0]!]) await page.mouse.click(box.x + box.width * x!, box.y + box.height * y!);
}

test("finding, adding, linking, and a visualization of one's own from a photo that is there again afterwards", { timeout: 240_000 }, async () => {
  const org = await organization();
  await useVisualLibrary();
  await (await import("../company-profile/profile.js")).saveCompanyProfile(org.ctx.orgId, { services: ["roof_replacement"] }, org.ctx.userId);
  let own = "";
  await openStudio(TAB, async ({ page, shot }) => {
    page.setDefaultTimeout(30_000);
    await page.locator("[data-studio-new]").click();
    await page.locator('[data-make-option="roofing_itemized"]').click();
    await page.locator(".fmpeh .fmde-stage .fmdoc-page").first().waitFor();

    // One rail: a word, a tap, and it is on the slide.
    await page.locator('[data-ch-tab="widgets"]').click();
    const search = page.locator("[data-fmpk-search]");
    await search.waitFor();
    await page.locator('[data-fmpk-item="roof_layers"]').first().waitFor();
    assert.equal(await page.locator('[data-fmpk-group="others"] .fmpk-tile').count(), 0, "other trades stay closed");
    await search.fill("shingle color");
    await page.waitForFunction(() => document.querySelector<HTMLElement>(".fmpk-tile")?.dataset.fmpkItem === "shingle_colors");
    await shot("builder-found");
    const before = await visuals(page).count();
    await page.locator('[data-fmpk-item="shingle_colors"]').first().click();
    await page.locator("[data-fmvs]").waitFor();
    assert.equal(await visuals(page).count(), before + 1);
    await page.locator(".fmpeh .fmde-stage .fmv.ready").waitFor(); // It is on the slide at once, not after a save and a reload.

    // Presenting shows it too: the player reads the set itself, from the company it is told.
    await page.locator('.fmpeh button', { hasText: /^\s*Present\s*$/ }).first().click();
    await page.locator(".fmdp .fmdp-slide[data-on] .fmv.ready").first().waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".fmpe-present").waitFor({ state: "detached" });

    // What it follows in the estimate is chosen by itself, and corrected by hand.
    const link = page.locator('[data-fmvs-link="shingle"]');
    await link.waitFor();
    assert.notEqual(await link.inputValue(), "", "the shingles of the estimate were found");
    assert.ok(await page.locator("[data-fmvs-option]").count() > 0);
    await link.selectOption("");
    await page.locator("[data-fmvs-option]").first().waitFor({ state: "detached" });
    await shot("builder-settings");

    // One of their own, from a photo nothing was found on: outlined by hand.
    setPhotoLookForTests(async () => []);
    await page.evaluate(() => { (window as any).made = null; void (window as any).FMSetBuilder.open({}).then((made: unknown) => { (window as any).made = made; }); });
    const [photo] = await Promise.all([page.waitForEvent("filechooser"), page.locator('[data-fmsb-way="photo"]').click()]);
    await photo.setFiles({ name: "Alvarez house.jpg", mimeType: "image/jpeg", buffer: await readFile(PHOTO) });
    await page.locator(".fmpt-photo").waitFor();
    await page.waitForTimeout(500);
    await outline(page, [[.421, .42], [.62, .293], [.658, .358], [.569, .42], [.633, .648]]);
    await page.locator(".fmpk-pop:not(.is-leaving) [data-fmsb-area-name]").fill("Right slope");
    await page.keyboard.press("Enter");
    await saved(page);
    await page.locator('[data-fmsb-add="area"]').click();
    await outline(page, [[.417, .418], [.118, .648], [.417, .965]]);
    await page.locator(".fmpk-pop:not(.is-leaving) [data-fmsb-area-name]").fill("Left slope");
    await page.keyboard.press("Enter");
    await page.locator('[data-fmsb-part="left_slope"] [data-fmsb-pick="flat"]').click();
    await shot("builder-areas");

    // A layer for each, and the first of them in a material photographed from a sample.
    await page.locator('[data-editor-mode="layers"]').click();
    assert.equal(await page.locator("[data-fmsb-layer]").count(), 2);
    await page.locator("[data-fmsb-material]").first().click();
    const [sample] = await Promise.all([page.waitForEvent("filechooser"), page.locator("[data-fmsb-sample]").click()]);
    await sample.setFiles({ name: "sample.jpg", mimeType: "image/jpeg", buffer: await readFile(SAMPLE) });
    await page.locator("[data-fmmm-name]").fill("Cedar shake");
    await page.locator("[data-fmmm-wide]").fill("30");
    await page.waitForTimeout(600);
    await shot("builder-sample");
    await page.locator(".fmmm-go").click();
    await page.locator("[data-fmmm]").waitFor({ state: "detached" });
    // The customer chooses it: a choice of its own.
    const top = page.locator("[data-fmsb-layer]").first();
    await top.locator(".fmsb-name").click();
    await top.locator('[data-fmsb-switch="choose"]').check();
    await page.locator('[data-editor-mode="choices"]').click();
    assert.equal(await page.locator("[data-fmsb-choice]").count(), 1);
    await saved(page);
    await page.locator(".fmsb .fmv.ready").first().waitFor();
    assert.equal(await page.locator(".fmsb .fmv-none").count(), 0, "the photo with its materials is drawn");
    await shot("builder-choices");
    await page.locator('[data-editor-action="done"]').click();
    await page.waitForFunction(() => (window as any).made);
    own = await page.evaluate(() => (window as any).made.id);
    const { visual } = await call(`/v1/visuals/organizations/:org/sets/${own}`);
    assert.deepEqual(visual.scene.parts.map((part: Json) => part.name), ["Right slope", "Left slope"]);
    assert.equal(visual.scene.shape.parts.length, 2);
    assert.equal(visual.set.layers.length, 2);
    const cedar = Object.values(visual.materials as Json).find((material: Json) => material.name === "Cedar shake") as Json;
    assert.equal(cedar.look.type, "image");
    assert.ok(cedar.look.w > 2 && cedar.look.w <= 2.5, "30 inches, less the edge that was blended away");

    // Another, whose surfaces are found: outlined one after the other, then the roof wears shingles to choose from.
    setPhotoLookForTests(async ({ width, height }) => { const at = (points: number[][]) => points.map(([x, y]) => [x! * width / 1000, y! * height / 1000] as [number, number]); return SEEN.map(([what, outline, wide_ft, tall_ft]) => ({ what, outline: at(outline), flat: outline.length === 4 ? at(outline) : [], wide_ft, tall_ft })); });
    await page.evaluate(() => { (window as any).made = null; void (window as any).FMSetBuilder.open({}).then((made: unknown) => { (window as any).made = made; }); });
    const [second] = await Promise.all([page.waitForEvent("filechooser"), page.locator('[data-fmsb-way="photo"]').click()]);
    await second.setFiles({ name: "Baker house.jpg", mimeType: "image/jpeg", buffer: await readFile(PHOTO) });
    await page.locator(".fmpt .area.found").nth(3).waitFor();
    await shot("photo-found");
    await page.locator("[data-fmsb-layer]").first().waitFor();
    assert.deepEqual(await page.locator("[data-fmsb-layer] .fmsb-name b").allTextContents(), ["Roof"], "a roofer's own work; the walls stay as they are");
    await saved(page);
    await page.locator(".fmsb .fmv.ready").first().waitFor();
    await shot("photo-dressed");
    await page.locator('[data-editor-action="done"]').click();
    await page.waitForFunction(() => (window as any).made);
    setPhotoLookForTests(null);
  }, { agent: false });

  // It is in Templates with the presentations, and opens as it was left.
  await openStudio(TAB, async ({ page, shot }) => {
    page.setDefaultTimeout(30_000);
    const card = page.locator(`[data-card-id="${own}"]`);
    await card.waitFor();
    assert.match(await card.innerText(), /Alvarez house[\s\S]*Visualization/);
    await card.locator("[data-card-open]").click();
    await page.locator("[data-fmsb-layer]").first().waitFor();
    assert.deepEqual(await page.locator("[data-fmsb-layer] .fmsb-name b").allTextContents(), ["Left slope", "Right slope"]);
    await shot("builder-again");
    // Nothing was changed, so nothing is saved; Escape goes back to the list.
    await page.keyboard.press("Escape");
    await page.locator("[data-fmsb]").waitFor({ state: "detached" });
    assert.equal((await call(`/v1/visuals/organizations/:org/entries/visual_set/${own}`)).data.name, "Alvarez house");
  }, { agent: false });
});
