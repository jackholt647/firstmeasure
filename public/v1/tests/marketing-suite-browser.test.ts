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
await createDocumentTemplate(orgId, { name: "Yard sign", document_type: "marketing", definition: design("company", "Yard sign", [words("head", "Another roof by {{org.name}}", 40)]) } as any, ctx);
await createDocumentTemplate(orgId, { name: "Simple card", document_type: "marketing", definition: design("user", "Business card", [words("name", "{{params.person_name}}", 30), words("title", "{{params.person_title}}", 60)]) } as any, ctx);
const picture = (color: string) => sharp({ create: { width: 900, height: 600, channels: 3, background: color } }).jpeg().toBuffer();
const pictures: Record<string, Buffer> = { p_front: await picture("#4a7"), p_side: await picture("#a47") };
for (const [id, bytes] of Object.entries(pictures)) await platform.storeMediaUpload(orgId, { id, ownerType: "project", ownerId: "job", fileName: `${id}.jpg`, contentType: "image/jpeg", bytes } as any);
await platform.upsertDocument(orgId, "projects", { id: "job", data: { name: "Whitfield roof", address: "1184 Lincoln Ave, Springfield, OH 45503", photos: [{ media_id: "p_front", label: "Front" }, { media_id: "p_side", label: "Side" }] } } as any);
for (const [id, name, more] of [["u_full", "Jordan Lee", { job_title: "Estimator", phone: "5135550101", email: "j@example.com" }], ["u_bare", "Jo Li", {}]] as const) await platform.upsertDocument(orgId, "users", { id, data: { name, organization_id: orgId, ...more } } as any);

let companyPhone = "";
async function answer(what: string, args: any[]): Promise<any> {
  const [first, second] = args;
  if (what === "addPhone") { if (!/\d{10}/.test(first.replace(/\D/g, ""))) throw new Error("Enter a full phone number."); companyPhone = first; return { phone: first }; }
  if (what === "designs") return { phone: !!companyPhone, designs: (await pieces.listDesigns(orgId)).map((row) => row.design) };
  if (what === "jobs") return { jobs: await pieces.findJobs(ctx, first || "") };
  if (what === "people") return { people: await pieces.findPeople(ctx, first || "") };
  if (what === "create") { const { template_id, photo_permission, ...asked } = first; return { item: await pieces.createPiece(ctx, template_id, asked, photo_permission) }; }
  if (what === "preview") {
    const { template_id, ...asked } = first, view = await pieces.previewDesign(ctx, template_id, asked), { resolved } = view;
    return { design: view.design, piece: view.piece, available: view.available, photos: pieces.photoFields(orgId, view.definition, view.subjects[0]!), confirm: pieces.PERMISSION_WORDS,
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
    if (pathname !== "/") return route.fulfill({ contentType: pathname.endsWith(".css") ? "text/css" : "text/javascript", body: await readFile(new URL(`.${pathname}`, PUBLIC)) });
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><html data-fm-theme="${theme}"><meta charset="utf-8">${SHOTS ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">' : ""}<link rel="stylesheet" href="/portal/theme.css"><link rel="stylesheet" href="/libraries/apps/documents/documents.css"><style>:root{--primary:#175cd3;--primary-rgb:23,92,211;--on-primary:#fff}body{margin:0;background:var(--fm-surface);color:var(--fm-text);font-family:Inter,system-ui,sans-serif}</style><div id="host" class="fmdx" style="padding:24px"></div><script src="/libraries/doc-model/firstmate-doc-model.js"></script><script src="/libraries/doc-renderer/firstmate-doc-renderer.js"></script><script src="/libraries/apps/documents/template-editor.js"></script>` });
  });
  await page.addInitScript("window.__name = (fn) => fn");
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(async () => {
    const w = window as any, ask = async (what: string, ...args: unknown[]) => { const found = await w.__answer(what, args); if (found.error) throw Object.assign(new Error(found.error), { status: found.status, data: found.data }); return found.ok; };
    w.DocumentsAPI = { marketing: { addPhone: (_o: string, phone: string) => ask("addPhone", phone), designs: () => ask("designs"), jobs: (_o: string, q: string) => ask("jobs", q), people: (_o: string, q: string) => ask("people", q), preview: (_o: string, body: unknown) => ask("preview", body), create: (_o: string, body: unknown) => ask("create", body) },
      thumbnails: { paint() {}, follow: () => () => {} }, themes: { list: async () => ({ themes: [{ id: "thm_clean", name: "Clean" }, { id: "thm_margin", name: "Margin" }] }) } };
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

test("a company design opens in the editor at once: no dialog, no style", async () => {
  await open(async (page) => {
    assert.equal(await page.locator(".fmdx-tile").count(), 3);
    await tile(page, "Yard sign").click();
    await page.waitForFunction(() => (window as any).made.length === 1);
    assert.equal(await page.locator(".fmdx-modal").count(), 0, "nothing is asked");
    const [item] = await made(page);
    assert.equal(item.piece.made_from, "company");
  });
});

test("a project design asks only which project, then opens; a real home's photo still needs the owner's permission", async () => {
  await open(async (page, shot) => {
    await tile(page, "Next door").click();
    const modal = page.locator(".fmdx-modal");
    await modal.locator(".fmkt-row", { hasText: "Whitfield roof" }).waitFor();
    await shot("pick-job");
    assert.equal(await modal.locator("[data-stage], select, [data-save], [data-style]").count(), 0, "only the project picker");
    assert.doesNotMatch(await modal.innerText(), /Style|Create/);
    await modal.locator(".fmkt-row", { hasText: "Whitfield roof" }).click();
    await modal.locator(".fmkt-ok").waitFor();
    assert.equal((await made(page)).length, 0, "not without the owner's permission");
    const sure = modal.locator("[data-sure]");
    assert.ok(await sure.isDisabled());
    await modal.locator(".fmkt-ok input").check();
    await sure.click();
    await page.waitForFunction(() => (window as any).made.length === 1);
    await modal.waitFor({ state: "detached" });
    const [item] = await made(page);
    assert.equal(item.piece.project_id, "job");
    assert.deepEqual(item.piece.consent[0].media_ids, [item.piece.photos.hero.media_id]);
  });
});

test("the project and photos dialog: a photo is chosen, swapped, and needs the owner's permission; it has no style", async () => {
  await open(async (page, shot) => {
    await maker(page, "Next door");
    const save = page.locator("[data-save]");
    await page.locator(".fmkt-row").first().waitFor();
    assert.ok(await save.isDisabled(), "a job is needed");
    await shot("maker-jobs");
    await page.locator(".fmkt-row", { hasText: "Whitfield roof" }).click();
    await page.locator(".fmkt-ok").waitFor();
    assert.equal(await page.locator(".fmkt select").count(), 0, "no style");
    assert.match(await page.locator("[data-stage]").innerText(), /A new roof in Springfield/);
    assert.doesNotMatch(await page.locator("[data-stage]").innerText(), /Lincoln|Whitfield/);
    assert.ok(await save.isDisabled(), "not without the owner's permission");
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

test("cards for two people: only whose, with what is missing said beside each name", async () => {
  await open(async (page, shot) => {
    await tile(page, "Simple card").click();
    await page.locator("[data-person=u_bare]").waitFor();
    assert.equal(await page.locator("[data-stage]").count(), 0, "only the people picker");
    assert.match(await page.locator("[data-person=u_bare]").innerText(), /no job title.*no phone/s);
    const go = page.locator("[data-go]");
    assert.ok(await go.isDisabled(), "someone is needed");
    await page.locator("[data-person=u_bare]").click();
    await page.locator("[data-person=u_full]").click();
    await shot("pick-people");
    await go.click();
    await page.waitForFunction(() => (window as any).made.length === 1);
    assert.deepEqual((await made(page))[0].piece.user_ids, ["u_full", "u_bare"]);
  }, { theme: "dark" });
});

test("the picker and the dialog fit a phone", async () => {
  await open(async (page, shot) => {
    await tile(page, "Next door").click();
    await page.locator(".fmkt-pick .fmkt-row").first().waitFor();
    const row = (await page.locator(".fmkt-pick .fmkt-row").first().boundingBox())!;
    assert.ok(row.x + row.width <= 390);
    await page.locator(".fmdx-modal-close").click();
    await maker(page, "Next door");
    await page.locator(".fmkt-row", { hasText: "Whitfield roof" }).click();
    await page.locator(".fmkt-ok").waitFor();
    await shot("maker-phone");
    const box = (await page.locator("[data-save]").boundingBox())!;
    assert.ok(box.y + box.height <= 780 && box.x + box.width <= 390);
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
