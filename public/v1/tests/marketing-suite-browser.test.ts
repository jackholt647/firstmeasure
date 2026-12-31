// The Marketing tab's designs and the dialog that makes a piece (libraries/apps/documents/marketing.js) in Chrome,
// answered by the real server code. Screenshots go to MARKETING_SHOTS when it is set.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { chromium, type Page } from "playwright-core";
import sharp from "sharp";

const root = await mkdtemp(path.join(os.tmpdir(), "marketing-browser-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: root, PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development" });
const signup = await import("../signup-sandbox/service.js");
await signup.ensureSeedData();
const { authContext } = await signup.createTestInstance("swf_instant_full_org");
await (await import("../platform/capabilities.js")).saveCapabilityValues(authContext.orgId, { "platform.documents": true, "documents.templates_studio": true, "documents.marketing_suite": true });
const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session), orgId = ctx.orgId;
const platform = await import("../platform/storage.js"), pieces = await import("../documents/marketing/pieces.js");
const { createDocumentTemplate } = await import("../documents/storage.js");
const SHOTS = process.env.MARKETING_SHOTS || "", PUBLIC = new URL("../../", import.meta.url), ORIGIN = "http://fm.test";
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
after(async () => {
  await browser.close();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

const words = (id: string, value: string, y: number) => ({ id, type: "text", frame: { x: 20, y, w: 250, h: "auto" }, props: { blocks: [{ type: "paragraph", runs: [{ text: value }] }] } });
const design = (made_from: string, product: string, children: unknown[], params: Record<string, unknown> = {}) => ({ schema_version: 1, theme_ref: { theme_id: "thm_clean" }, metadata: { document_type: "marketing", marketing: { made_from, product } }, params,
  settings: { paper: { size: made_from === "user" ? { w_pt: 252, h_pt: 144 } : { w_pt: 306, h_pt: 792 } }, print: { bleed_pt: 9, safe_pt: 9, min_dpi: 200 } }, pages: [{ id: "front", name: "Front", children }, { id: "back", name: "Back", children: [words("back_words", "{{org.name}}", 30)] }] });
const photoField = { hero: { type: "media", label: "The house", photo_role: "exterior", default: { url: `asset:${"a".repeat(64)}` } } };
await createDocumentTemplate(orgId, { name: "Next door", document_type: "marketing", definition: design("project", "Door hanger", [words("head", "A new roof in {{params.area}}", 40), { id: "hero", type: "image", frame: { x: 0, y: 200, w: 306, h: 300 }, props: { media: null, fit: "cover" }, bind: { props: { "props.media": "{{params.hero}}" } } }], photoField) } as any, ctx);
// The yard sign has two looks and asks one thing with choices (documents/marketing/declaration.ts).
const sign = design("company", "Yard sign", [words("head", "{{params.top_line}} {{org.name}}", 40)], { top_line: { type: "string", ask: true, label: "Top line", default: "New roof by", choices: [{ value: "New roof by", label: "New roof by" }, { value: "Roofing by", label: "Roofing by" }] } }) as any;
sign.pages[0].style = { fill: { type: "solid", color: "#ffffff" } };
sign.metadata.marketing.variants = [{ id: "light", name: "Light", about: "", changes: [] }, { id: "dark", name: "Dark", about: "", changes: [{ page: "front", set: { style: { fill: { type: "solid", color: "#0b1220" } } } }] }];
await createDocumentTemplate(orgId, { name: "Yard sign", document_type: "marketing", definition: sign } as any, ctx);
await createDocumentTemplate(orgId, { name: "Simple card", document_type: "marketing", definition: design("user", "Business card", [words("name", "{{params.person_name}}", 30), words("title", "{{params.person_title}}", 60)]) } as any, ctx);
const picture = (color: string) => sharp({ create: { width: 900, height: 600, channels: 3, background: color } }).jpeg().toBuffer();
const pictures: Record<string, Buffer> = { p_front: await picture("#4a7"), p_side: await picture("#a47") };
for (const [id, bytes] of Object.entries(pictures)) await platform.storeMediaUpload(orgId, { id, ownerType: "project", ownerId: "job", fileName: `${id}.jpg`, contentType: "image/jpeg", bytes } as any);
await platform.upsertDocument(orgId, "projects", { id: "job", data: { name: "Whitfield roof", address: "1184 Lincoln Ave, Springfield, OH 45503", photos: [{ media_id: "p_front", label: "Front" }, { media_id: "p_side", label: "Side" }] } } as any);
for (const [id, name, more] of [["u_full", "Jordan Lee", { job_title: "Estimator", phone: "5135550101", email: "j@example.com" }], ["u_bare", "Jo Li", {}]] as const) await platform.upsertDocument(orgId, "users", { id, data: { name, organization_id: orgId, ...more } } as any);

let companyPhone = "";
const calls: string[] = [];
async function answer(what: string, args: any[]): Promise<any> {
  const [first, second] = args;
  calls.push(what);
  if (what === "addPhone") { if (!/\d{10}/.test(first.replace(/\D/g, ""))) throw new Error("Enter a full phone number."); companyPhone = first; return { phone: first }; }
  if (what === "designs") return { phone: !!companyPhone, designs: (await pieces.listDesigns(orgId)).map((row) => row.design) };
  if (what === "jobs") return { jobs: await pieces.findJobs(ctx, first || "") };
  if (what === "people") return { people: await pieces.findPeople(ctx, first || "") };
  if (what === "create") { const { template_id, photo_permission, ...asked } = first; return { item: await pieces.createPiece(ctx, template_id, asked, photo_permission) }; }
  if (what === "change") { const { photo_permission, ...asked } = second; await pieces.changePiece(ctx, first, asked, photo_permission); return pieces.pieceDetail(ctx, first); }
  if (what === "piece") return pieces.pieceDetail(ctx, first);
  if (what === "patch") return { item: await (await import("../documents/storage.js")).patchDocumentFolderItem(orgId, first, second, ctx) };
  if (what === "preview") {
    const { template_id, tiles, version, ...asked } = first, view: any = await pieces.previewDesign(ctx, template_id, asked, { tiles, version }), { resolved } = view;
    return { design: view.design, piece: view.piece, available: view.available, photos: pieces.photoFields(orgId, view.definition, view.subjects[0]!), confirm: pieces.PERMISSION_WORDS, ...(view.tiles ? { tiles: view.tiles } : {}),
      drawn: { document: resolved.resolved_definition, theme: resolved.theme, themeContext: { overrides: resolved.theme_vars }, widgetData: resolved.widget_data } };
  }
  throw new Error(`${what} ${String(second)}`);
}

async function open(run: (page: Page, shot: (name: string) => Promise<unknown>) => Promise<void>, { width = 1280, height = 860, theme = "light" } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" }), errors: string[] = [];
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  await page.exposeFunction("__answer", async (what: string, args: any[]) => { try { return { ok: JSON.parse(JSON.stringify(await answer(what, args))) }; } catch (error) { const { code, statusCode, details } = error as any; return { error: (error as Error).message, status: statusCode, data: code ? { ok: false, error: code, message: (error as Error).message, details: details ?? null } : undefined }; } });
  await page.route("**/*", async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== ORIGIN) return SHOTS && origin.includes("cdnjs") ? route.continue() : route.abort();
    const media = /\/media\/([^/]+)\/file/.exec(pathname)?.[1];
    if (media || pathname.includes("/config-library/assets/")) return route.fulfill({ contentType: "image/jpeg", body: pictures[media || "p_front"]! });
    if (pathname.startsWith("/v1/")) return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
    if (pathname !== "/") return route.fulfill({ contentType: pathname.endsWith(".css") ? "text/css" : "text/javascript", body: await readFile(new URL(`.${pathname}`, PUBLIC)) });
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><html data-fm-theme="${theme}"><meta charset="utf-8">${SHOTS ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">' : ""}<link rel="stylesheet" href="/portal/theme.css"><link rel="stylesheet" href="/libraries/apps/documents/documents.css"><style>:root{--primary:#175cd3;--primary-rgb:23,92,211;--on-primary:#fff}body{margin:0;background:var(--fm-surface);color:var(--fm-text);font-family:Inter,system-ui,sans-serif}</style><div id="host" class="fmdx" style="padding:24px"></div><script src="/libraries/doc-model/firstmate-doc-model.js"></script><script src="/libraries/doc-renderer/firstmate-doc-renderer.js"></script><script src="/libraries/apps/documents/template-editor.js"></script>` });
  });
  await page.addInitScript("window.__name = (fn) => fn");
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(async () => {
    const w = window as any, ask = async (what: string, ...args: unknown[]) => { const found = await w.__answer(what, args); if (found.error) throw Object.assign(new Error(found.error), { status: found.status, data: found.data }); return found.ok; };
    w.DocumentsAPI = { marketing: { addPhone: (_o: string, phone: string) => ask("addPhone", phone), designs: () => ask("designs"), jobs: (_o: string, q: string) => ask("jobs", q), people: (_o: string, q: string) => ask("people", q), preview: (_o: string, body: unknown) => ask("preview", body), create: (_o: string, body: unknown) => ask("create", body), change: (_o: string, id: string, body: unknown) => ask("change", id, body), piece: (_o: string, id: string) => ask("piece", id) },
      folders: { items: { patch: (_o: string, _folder: string, id: string, body: unknown) => ask("patch", id, body) } },
      thumbnails: { paint() {}, follow: () => () => {} } };
    w.made = [];
    const library = await import("/libraries/apps/documents/marketing.js" as string);
    w.library = library;
    await library.mountDesigns(document.querySelector("#host"), { orgId: "org", openPiece: (item: unknown) => w.made.push(item), editDesign() {}, menu() {} });
  });
  await run(page, (name) => SHOTS ? page.waitForTimeout(400).then(() => page.screenshot({ path: path.join(SHOTS, `${name}.png`) })) : Promise.resolve());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing is wider than the page");
  assert.deepEqual(errors, []);
  await page.close();
}
const made = (page: Page): Promise<any[]> => page.evaluate(() => (window as any).made);
const tile = (page: Page, name: string) => page.locator(".fmdx-tile", { hasText: name }).locator("[data-mkt-make]");

const maker = (page: Page, name: string) => page.evaluate(async (name) => { const w = window as any, designs = (await w.DocumentsAPI.marketing.designs()).designs; await w.library.openMaker({ orgId: "org", design: designs.find((row: any) => row.name === name), onDone: (item: unknown) => w.made.push(item) }); }, name);
const stageColor = (page: Page) => page.locator("[data-stage] .fmkt-sheet").first().evaluate((sheet) => getComputedStyle(sheet.querySelector(".fmdoc-page") || sheet).backgroundColor);

test("every design opens its setup window: its looks and choices as pictures, and choosing one only redraws", async () => {
  await open(async (page, shot) => {
    assert.equal(await page.locator(".fmdx-tile").count(), 3);
    await tile(page, "Yard sign").click();
    const modal = page.locator(".fmdx-modal"), looks = modal.locator("[data-looks] .fmkt-tile"), choices = modal.locator("[data-choice=top_line] .fmkt-tile");
    await looks.nth(1).locator(".fmdoc-page, .fmkt-tile-pic *").first().waitFor();
    assert.deepEqual(await looks.locator(".fmkt-tile-name").allInnerTexts(), ["Light", "Dark"]);
    assert.deepEqual(await choices.locator(".fmkt-tile-name").allInnerTexts(), ["New roof by", "Roofing by"]);
    assert.equal(await looks.nth(0).getAttribute("aria-checked"), "true");
    await modal.locator("[data-save]:not([disabled])").waitFor();
    await shot("setup-yard-sign");
    const light = await stageColor(page);
    calls.length = 0;
    await looks.nth(1).click();
    await page.waitForFunction((was) => { const page = document.querySelector("[data-stage] .fmdoc-page"); return page && getComputedStyle(page).backgroundColor !== was; }, light);
    await choices.nth(1).click();
    await page.waitForFunction(() => /Roofing by/.test(document.querySelector("[data-stage]")!.textContent || ""));
    assert.ok(calls.every((call) => call === "preview"), `nothing is saved while choosing: ${calls.join(", ")}`);
    assert.equal((await made(page)).length, 0);
    await modal.locator("[data-save]:not([disabled])").click();
    await page.waitForFunction(() => (window as any).made.length === 1);
    const [item] = await made(page);
    assert.equal(item.piece.variant, "dark");
    assert.deepEqual(item.piece.values, { top_line: "Roofing by" });
    assert.equal(item.definition.pages[0].style.fill.color, "#0b1220", "it opens in the look that was chosen");
  });
});

test("a design with one look asks no style; a project's real photo still needs the owner's permission", async () => {
  await open(async (page, shot) => {
    await tile(page, "Next door").click();
    const modal = page.locator(".fmdx-modal");
    await modal.locator(".fmkt-row", { hasText: "Whitfield roof" }).waitFor();
    assert.ok(await modal.locator("[data-looks]").isHidden(), "one look: no style");
    assert.doesNotMatch(await modal.innerText(), /Style/);
    await modal.locator(".fmkt-row", { hasText: "Whitfield roof" }).click();
    await modal.locator(".fmkt-ok").waitFor();
    await shot("setup-door-hanger");
    const save = modal.locator("[data-save]");
    assert.ok(await save.isDisabled(), "not without the owner's permission");
    await modal.locator(".fmkt-ok input").check();
    await modal.locator("[data-save]:not([disabled])").click();
    await page.waitForFunction(() => (window as any).made.length === 1);
    const [item] = await made(page);
    assert.equal(item.piece.project_id, "job");
    assert.deepEqual(item.piece.consent[0].media_ids, [item.piece.photos.hero.media_id]);
  });
});

test("the project and photos: a photo is chosen, swapped, and needs the owner's permission", async () => {
  await open(async (page, shot) => {
    await maker(page, "Next door");
    const save = page.locator("[data-save]");
    await page.locator(".fmkt-row").first().waitFor();
    assert.ok(await save.isDisabled(), "a job is needed");
    await page.locator(".fmkt-row", { hasText: "Whitfield roof" }).click();
    await page.locator(".fmkt-ok").waitFor();
    assert.match(await page.locator("[data-stage]").innerText(), /A new roof in Springfield/);
    assert.doesNotMatch(await page.locator("[data-stage]").innerText(), /Lincoln|Whitfield/);
    await page.locator("[data-slot=hero]").click();
    assert.equal(await page.locator("[data-photo]").count(), 2);
    await page.locator("[data-photo=p_side]").click();
    await page.waitForFunction(() => document.querySelector("[data-stage] img")?.getAttribute("src")?.includes("p_side"));
    await shot("maker-photos");
    await page.locator("[data-library]").click();
    await page.waitForFunction(() => !document.querySelector(".fmkt-ok"));
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("[data-save]")!.disabled, null, { timeout: 8000 }); // our own photo needs no permission
    await page.locator("[data-photo=p_front]").click();
    await page.locator(".fmkt-ok input").check();
    await page.waitForFunction(() => !(document.querySelector("[data-save]") as HTMLButtonElement).disabled);
    await save.click();
    await page.waitForFunction(() => (window as any).made.length === 1);
    const [item] = await made(page);
    assert.equal(item.piece.photos.hero.media_id, "p_front");
    assert.deepEqual(item.piece.consent[0].media_ids, ["p_front"]);
  });
});

test("cards for two people, with what is missing said beside each name", async () => {
  await open(async (page, shot) => {
    await tile(page, "Simple card").click();
    await page.locator("[data-person=u_bare]").waitFor();
    assert.match(await page.locator("[data-person=u_bare]").innerText(), /no job title.*no phone/s);
    assert.ok(await page.locator("[data-save]").isDisabled(), "someone is needed");
    await page.locator("[data-person=u_bare]").click();
    await page.locator("[data-person=u_full]").click();
    await page.locator("[data-save]:not([disabled])").waitFor();
    await shot("setup-business-card");
    await page.locator("[data-save]").click();
    await page.waitForFunction(() => (window as any).made.length === 1);
    assert.deepEqual([...(await made(page))[0].piece.user_ids].sort(), ["u_bare", "u_full"]);
  }, { theme: "dark" });
});

/** A piece open in its editor (openPiece), alone: with Setup in the editor's tray. */
async function openPiece(page: Page, id: string) {
  for (const src of ["doc-widgets/firstmate-doc-widgets", "doc-widgets/slide-widgets", "color-picker/firstmate-color-picker", "doc-parts/firstmate-doc-parts", "doc-editor/firstmate-doc-editor", "doc-widgets/widget-previews", "doc-editor/sample-previews", "doc-editor/widget-tray", "visual-editor/firstmate-visual-editor", "editor-frame/editor-frame"]) await page.addScriptTag({ url: `/libraries/${src}.js` });
  await page.evaluate((id) => { const w = window as any, host = document.querySelector<HTMLElement>("#host")!; host.className = ""; host.style.cssText = "height:100vh;padding:0"; w.view = w.library.openPiece(host, { orgId: "org", itemId: id, agent: false, back: () => { w.left = true; } }); }, id);
  await page.locator(".fmde-stage .fmdoc-page").first().waitFor();
  await page.locator(".fmde-open-panel-btn:visible").first().click();
  await page.locator(".fmkt-setup").waitFor();
}
const saved = (page: Page) => page.waitForFunction(() => document.querySelector<HTMLElement>("[data-editor-state]")?.dataset.state === "saved");
const undo = async (page: Page) => { await page.locator(".fmde-root").first().evaluate((root) => (root as HTMLElement).focus()); await page.keyboard.press("Control+z"); };
/** The stored piece, once it says what is waited for. */
async function stored(id: string, right: (piece: any) => boolean) {
  for (let turn = 0; ; turn += 1) { const found: any = await pieces.readPiece(orgId, id); if (right(found) || turn > 80) return found; await new Promise((done) => setTimeout(done, 100)); }
}

test("a piece's setup is in its editor: another look asks before it replaces hand edits, and one undo brings them back", async () => {
  const yard = (await pieces.listDesigns(orgId)).find((row) => row.design.name === "Yard sign")!.design;
  const item: any = await pieces.createPiece(ctx, yard.id, { variant: "light" });
  const edited = (await pieces.readPiece(orgId, item.id)).definition as any; edited.pages[0].children[0].frame.x = 60;
  await (await import("../documents/storage.js")).patchDocumentFolderItem(orgId, item.id, { definition: edited }, ctx);
  await open(async (page, shot) => {
    await openPiece(page, item.id);
    const looks = page.locator(".fmkt-setup [data-looks] .fmkt-tile");
    await looks.nth(1).waitFor();
    assert.equal(await looks.nth(0).getAttribute("aria-checked"), "true", "the piece's own look is chosen");
    await looks.nth(1).click();
    const replace = page.locator(".fmkt-setup [data-replace]");
    await replace.waitFor();
    await shot("piece-setup-asks");
    assert.equal((await pieces.readPiece(orgId, item.id) as any).definition.pages[0].children[0].frame.x, 60, "nothing is replaced yet");
    await replace.check();
    const dark = await stored(item.id, (found) => found.piece.variant === "dark");
    assert.equal(dark.piece.variant, "dark");
    assert.equal(dark.definition.pages[0].children[0].frame.x, 20);
    await replace.waitFor({ state: "detached" });
    await saved(page);
    await undo(page);
    const back = await stored(item.id, (found) => found.piece.variant === "light" && found.definition.pages[0].children[0].frame.x === 60);
    assert.equal(back.piece.variant, "light", "one undo takes the look back");
    assert.equal(back.definition.pages[0].children[0].frame.x, 60, "with what was changed by hand");
    assert.equal(back.definition.metadata.piece_setup, undefined, "the choices are never kept in the document");
    await saved(page);
    await page.waitForFunction(() => document.querySelector(".fmkt-setup [data-looks] .fmkt-tile")?.getAttribute("aria-checked") === "true");
  });
});

test("a photo chosen in a piece's setup is not kept until somebody says it may be used", async () => {
  const door = (await pieces.listDesigns(orgId)).find((row) => row.design.name === "Next door")!.design;
  const item: any = await pieces.createPiece(ctx, door.id, { project_id: "job", photos: { hero: { media_id: "p_front" } } }, { confirmed: true } as any);
  await open(async (page, shot) => {
    await openPiece(page, item.id);
    await page.locator(".fmkt-setup [data-slot=hero]").click();
    calls.length = 0;
    await page.locator(".fmkt-setup [data-photo=p_side]").click();
    const sure = page.locator(".fmkt-setup .fmkt-ok input");
    await sure.waitFor();
    await page.waitForTimeout(700);
    await shot("piece-photo-permission");
    assert.ok(!calls.includes("change"), "not without the owner's permission");
    assert.equal((await pieces.readPiece(orgId, item.id) as any).piece.photos.hero.media_id, "p_front");
    await sure.check();
    const kept = await stored(item.id, (found) => found.piece.photos.hero.media_id === "p_side");
    assert.equal(kept.piece.photos.hero.media_id, "p_side");
    assert.ok(kept.piece.consent.flatMap((entry: any) => entry.media_ids).includes("p_side"));
    await saved(page);
  }, { width: 390, height: 780, theme: "dark" });
});

test("the setup window fits a phone", async () => {
  await open(async (page, shot) => {
    await tile(page, "Yard sign").click();
    await page.locator("[data-looks] .fmkt-tile").nth(1).waitFor();
    await page.locator("[data-save]:not([disabled])").waitFor();
    await shot("setup-phone");
    const box = (await page.locator("[data-save]").boundingBox())!;
    assert.ok(box.y + box.height <= 780 && box.x + box.width <= 390);
    const tiles = await page.locator(".fmkt-tile").evaluateAll((all) => all.map((tile) => tile.getBoundingClientRect().right));
    assert.ok(tiles.every((right) => right <= 390), "every picture is on the screen");
  }, { width: 390, height: 780 });
});

test("a company with no phone number is asked for it above the designs, and not again once it has one", async () => {
  await open(async (page, shot) => {
    await page.locator("[data-mkt-phone]").click();
    const form = page.locator("form[data-phone]");
    await shot("add-phone");
    await form.locator("input").fill("555");
    await form.locator("button[type=submit]").click();
    await page.waitForFunction(() => !(document.querySelector("form[data-phone] button[type=submit]") as HTMLButtonElement).disabled);
    await form.locator("input").fill("(513) 555-0142");
    await form.locator("button[type=submit]").click();
    await form.waitFor({ state: "detached" });
    await page.locator("[data-mkt-phone]").waitFor({ state: "detached" });
    assert.equal(companyPhone, "(513) 555-0142");
    assert.equal(await page.locator(".fmdx-tile").count(), 3);
  });
});
