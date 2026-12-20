// The variable tray and picker (libraries/doc-fields, docs/architecture/document-variables.md) in Chrome, answered by the
// real describer. Screenshots go to VARIABLES_SHOTS when it is set.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { chromium, type Page } from "playwright-core";

const root = await mkdtemp(path.join(os.tmpdir(), "firstmate-variables-browser-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: root, PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development" });
const signup = await import("../signup-sandbox/service.js");
await signup.ensureSeedData();
const { authContext } = await signup.createTestInstance("swf_instant_full_org");
const ctx = await (await import("../platform/auth.js")).buildAuthContext(authContext.sessionId, authContext.session);
const { answerVariables } = await import("../documents/variables/requests.js");
const SHOTS = process.env.VARIABLES_SHOTS || "", PUBLIC = new URL("../../", import.meta.url), ORIGIN = "http://fm.test";
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
after(async () => {
  await browser.close();
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});
const changeOrder = JSON.parse(await readFile(new URL("../config-library/snapshot/document_template/tpl_change_order_default.json", import.meta.url), "utf8")).data.definition;

async function open(run: (page: Page, shot: (name: string) => Promise<unknown>) => Promise<void>, { width = 380, theme = "light" } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 820 }, deviceScaleFactor: 2, reducedMotion: "reduce" }), errors: string[] = [];
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.stack || error.message));
  await page.exposeFunction("__answer", async (what: string, body: any) => { try { return { ok: await answerVariables(ctx, what as never, body) }; } catch (error) { return { error: (error as Error).message }; } });
  await page.route("**/*", async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== ORIGIN) return SHOTS && origin.includes("cdnjs") ? route.continue() : route.abort();
    if (pathname !== "/") return route.fulfill({ contentType: pathname.endsWith(".css") ? "text/css" : "text/javascript", body: await readFile(new URL(`.${pathname}`, PUBLIC)) });
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><html data-fm-theme="${theme}"><meta charset="utf-8">${SHOTS ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">' : ""}<link rel="stylesheet" href="/portal/theme.css"><style>:root{--primary:#175cd3;--primary-rgb:23,92,211;--on-primary:#fff}body{margin:0;background:var(--fm-surface);font-family:Inter,system-ui,sans-serif}#host{padding:16px;display:flex;flex-direction:column}</style><div id="host"></div><script src="/libraries/doc-model/firstmate-doc-model.js"></script><script src="/libraries/doc-fields/variable-blocks.js"></script><script src="/libraries/doc-fields/doc-fields.js"></script>` });
  });
  await page.addInitScript("window.__name = (fn) => fn");
  await page.goto(`${ORIGIN}/`);
  await page.evaluate((context) => {
    const w = window as any;
    w.__events = [];
    w.DocumentsAPI = { templates: { variables: async (_org: string, what: string, body: unknown) => { const answer = await w.__answer(what, body); if (answer.error) throw new Error(answer.error); return answer.ok; } } };
    w.show = async (expr: string, more = {}) => {
      w.handle?.destroy();
      w.handle = w.FirstMateDocFields.mountDetails(document.querySelector("#host"), { orgId: "org_1", templateId: "tpl_1", documentType: "change_order", context, expr, onChange: (event: unknown) => w.__events.push({ change: event }), onText: (event: unknown) => w.__events.push({ text: event }), ...more });
      await w.handle.ready;
    };
    w.pick = async () => { w.handle?.destroy(); w.handle = w.FirstMateDocFields.mountPicker(document.querySelector("#host"), { orgId: "org_1", documentType: "change_order", context, accepts: "text", onPick: (event: unknown) => w.__events.push({ pick: event }), onClose: () => w.__events.push({ closed: true }) }); await w.handle.ready; w.handle.focus(); };
  }, { params: changeOrder.params, computed: changeOrder.computed });
  await run(page, (name) => SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : Promise.resolve());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing is wider than its tray");
  assert.doesNotMatch(await page.evaluate(() => document.querySelector("#host")!.textContent || ""), /[{}|]|params\.|computed\.|coalesce|customer\.|project\./, "a formula is never shown");
  assert.deepEqual(errors, []);
  await page.close();
}
const events = (page: Page): Promise<any[]> => page.evaluate(() => (window as any).__events);
const NAME = "coalesce(params.customer.name, customer.name, 'Customer')";

test("a customer name: first name only, what prints when empty, and plain text in one click", async () => {
  await open(async (page, shot) => {
    await page.evaluate((expr) => (window as any).show(expr), NAME);
    assert.equal((await page.locator(".fmdf-title").textContent())!.trim(), "Customer name");
    await shot("simple");
    await page.getByRole("button", { name: /first name/i }).click();
    await page.waitForFunction(() => (window as any).__events.length === 1);
    assert.match((await events(page))[0].change.expr, /first_name/);
    assert.equal(await page.locator(".fmdf-chip[aria-pressed=true]").count(), 1);
    const empty = page.locator("[data-field=empty]");
    assert.equal(await empty.inputValue(), "Customer");
    await empty.fill("Homeowner"); await empty.press("Enter");
    await page.waitForFunction(() => (window as any).__events.length === 2);
    assert.match((await events(page))[1].change.expr, /Homeowner/);
    await page.locator("[data-do=text]").click();
    // Plain text is one click: the editor keeps the words it shows. Nothing asks for words to print instead.
    assert.deepEqual((await events(page)).at(-1), { text: undefined });
    assert.equal(await page.locator("[data-field=words]").count(), 0, "no words typed over a variable");
    assert.equal(await page.getByText(/print instead/i).count(), 0);
    await shot("to-words");
  });
});

test("a chained value shows its steps, and one is changed by keyboard", async () => {
  await open(async (page, shot) => {
    await page.evaluate(() => (window as any).show("params.account.contract_title"));
    await shot("chained");
    const step = page.locator("[data-step=agreement]");
    await step.focus(); await page.keyboard.press("Enter");
    assert.equal(await step.getAttribute("aria-expanded"), "true");
    await shot("chained-open");
    await page.locator("[data-choice=latest_signed]").click();
    await page.waitForFunction(() => (window as any).__events.length === 1);
    const [{ change }] = await events(page);
    assert.equal(change.expr, "params.account.contract_title");
    assert.equal(change.definition_patch.params.account.pick, "latest_signed");
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.step), "agreement", "the focus stays on the step");
    await page.evaluate(() => (window as any).show("first(filter_by(filter_by(project.job_documents, 'type', 'proposal'), 'signed', true)).title"));
    await shot("chained-document");
  });
});

test("a calculated value says what it is made of, and a part opens on its own", async () => {
  await open(async (page, shot) => {
    await page.evaluate(() => (window as any).show("(params.account.contract_cents + params.change_cents) | money"));
    assert.ok(await page.locator("[data-part]").count() >= 2);
    assert.match((await page.locator("[data-part]").first().textContent())!, /\$[\d,]+\.\d\d/, "a part reads in dollars, though the sum holds cents");
    await shot("calculated");
    await page.locator("[data-part]").first().click();
    await page.locator(".fmdf-back").waitFor();
    await shot("calculated-part");
    await page.locator(".fmdf-back").click();
    assert.ok(await page.locator("[data-part]").count() >= 2);
  });
});

test("the search finds by plain words and picks by keyboard, on a narrow tray and in the dark", async () => {
  await open(async (page, shot) => {
    await page.evaluate(() => (window as any).pick());
    await shot("search");
    await page.keyboard.type("customer ph");
    await shot("search-typed");
    await page.keyboard.press("Enter");
    const [{ pick }] = await events(page);
    assert.equal(pick.title, "Customer phone");
    await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
    assert.deepEqual((await events(page)).at(-1), { closed: true });
    await page.keyboard.type("notes");
    assert.ok(await page.locator(".fmdf-mark").count() >= 1, "what is the company's own is marked");
  });
  await open(async (page, shot) => {
    await page.evaluate(() => (window as any).pick()); await shot("search-narrow-dark");
    await page.evaluate((expr) => (window as any).show(expr), NAME); await shot("simple-narrow-dark");
    await page.evaluate(() => (window as any).show("params.account.contract_title")); await page.locator("[data-step=agreement]").click(); await shot("chained-narrow-dark");
  }, { width: 270, theme: "dark" });
});
