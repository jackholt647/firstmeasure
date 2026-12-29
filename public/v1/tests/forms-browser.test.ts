import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

/**
 * Drives the real public embed and the real forms editor in Chrome against the
 * real API: what a visitor and an administrator actually see and click.
 * Set FORMS_SCREENSHOT_DIR to keep screenshots of each surface.
 */

const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const LIBRARIES = fileURLToPath(new URL("../../libraries/", import.meta.url));
// FORMS_TEST_FLOWS=1 (tests/forms-browser-flows.test.ts): the same visits with forms played as flows (platform.flows_forms).
const FLOWS = process.env.FORMS_TEST_FLOWS === "1";
const FLAGS = {
  platform: { lead_import: true, website_embed_import: true, scheduling: true, documents: true, flows_forms: FLOWS },
  lead_forms: { contact_form: true, appointment_form: true, instant_estimate: true }
};
const TYPES: Record<string, string> = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json" };

let app: any = null;
let browser: Browser | null = null;
let origin = "";
let storageRoot = "";
let originalFetch: typeof globalThis.fetch;
const skip = !existsSync(CHROME) && "Chrome is not installed";

async function shot(page: Page, name: string) {
  if (!process.env.FORMS_SCREENSHOT_DIR) return;
  await mkdir(process.env.FORMS_SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(process.env.FORMS_SCREENSHOT_DIR, `${name}.png`), fullPage: true });
}

function cookiesFrom(response: any) {
  const raw = response.headers["set-cookie"];
  return (Array.isArray(raw) ? raw : raw ? [raw] : []).map((entry: string) => entry.split(";")[0]!).map((pair: string) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1) }));
}

async function registerOrg() {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const response = await app.inject({
    method: "POST",
    url: "/v1/platform/auth/register",
    payload: { phone: nextTestPhone(), email: `owner-${suffix}@example.test`, password: "correct horse battery staple", name: "Owner User", company: "Forms Browser Org", organization_id: `org_formsui_${suffix}`, global: { app_flags: FLAGS } }
  });
  assert.equal(response.statusCode < 400, true, response.body);
  const orgId = response.json().organization.id as string;
  await enableExpandedPlatformFixture(orgId);
  // The fixture turns every feature on; which runtime plays a form is what this suite is run for.
  await (await import("../platform/capabilities.js")).saveCapabilityValues(orgId, { "platform.flows_forms": FLOWS });
  const cookies = cookiesFrom(response);
  const header = cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  const csrf = decodeURIComponent(cookies.find((cookie) => cookie.name.endsWith("_csrf"))?.value || "");
  const call = async (method: string, url: string, payload?: unknown) => {
    const result = await app.inject({ method, url, payload, headers: { cookie: header, ...(method === "GET" ? {} : { "x-platform-csrf": csrf }) } });
    assert.ok(result.statusCode < 400, `${method} ${url}: ${result.statusCode} ${result.body}`);
    return result.json();
  };
  return { orgId, cookies, call };
}

async function publishedForm(org: Awaited<ReturnType<typeof registerOrg>>, template: string, edit?: (definition: any) => void) {
  let form = (await org.call("POST", `/v1/forms/organizations/${org.orgId}/forms`, { template })).form;
  if (edit) {
    edit(form.definition);
    form = (await org.call("PATCH", `/v1/forms/organizations/${org.orgId}/forms/${form.id}`, { definition: form.definition })).form;
  }
  return (await org.call("POST", `/v1/forms/organizations/${org.orgId}/forms/${form.id}/publish`, {})).form;
}

/** Serves the libraries and two host pages from the API's own origin. */
async function newContext(viewport = { width: 1280, height: 900 }): Promise<BrowserContext> {
  const context = await browser!.newContext({ viewport });
  await context.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ body: "", contentType: "text/css" }));
  await context.route(`${origin}/libraries/**`, async (route) => {
    const file = path.join(LIBRARIES, decodeURIComponent(new URL(route.request().url()).pathname.replace(/^\/libraries\//, "")));
    if (!file.startsWith(LIBRARIES) || !existsSync(file)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ body: await readFile(file), contentType: TYPES[path.extname(file)] || "application/octet-stream" });
  });
  // On localhost the embed targets the conventional API port; point that at this test server.
  await context.route("http://127.0.0.1:3101/v1/forms/**", (route) => route.continue({ url: route.request().url().replace("http://127.0.0.1:3101", origin) }));
  await context.route(`${origin}/t/embed*`, (route) => {
    const key = new URL(route.request().url()).searchParams.get("k") || "";
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><html><!-- No charset on purpose: third-party pages are not always UTF-8. --><body style="margin:0;padding:24px;background:#f3f5f8;font-family:Georgia,serif"><h1 style="color:red">Host page heading</h1><script src="/libraries/forms-embed/firstmate-forms-embed.js" data-form="${key}" data-base-url="${origin}/v1/forms"></script></body></html>` });
  });
  await context.route(`${origin}/t/settings`, (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><style>
      body{margin:0;font-family:Inter,system-ui,Arial,sans-serif;background:#fff}#host{height:100vh;padding:18px;box-sizing:border-box}
      .fm-settings-subtabs{display:flex;align-items:center;gap:4px;width:max-content;max-width:100%;margin:0 0 18px;padding:4px;border:1px solid #e4e7ec;border-radius:999px;background:#f5f7fa}
      .fm-settings-subtab{display:inline-flex;align-items:center;gap:7px;min-height:36px;padding:8px 13px;border:0;border-radius:999px;background:transparent;color:#667085;font:850 11.5px/1 inherit;cursor:pointer}
      .fm-settings-subtab.active{background:#fff;color:#101828;box-shadow:0 1px 4px rgba(16,24,40,.13)}
    </style>${process.env.FORMS_SCREENSHOT_DIR ? '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.2/css/all.min.css">' : ""}</head><body><div id="host"></div>
    <script>window.__APP={formsApiBase:"${origin}/v1/forms"};window.toasts=[];</script>
    <script src="/libraries/forms-api/forms-api.js"></script><script src="/libraries/platform-widgets/forms-widgets.js"></script><script src="/libraries/editor-frame/editor-frame.js"></script><script src="/libraries/apps/settings/form-editor.js"></script><script src="/libraries/apps/settings/forms.js"></script></body></html>` }));
  return context;
}

before(async () => {
  if (skip) return;
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-forms-browser-"));
  // Signed-in writes are only taken from FirstMate's own pages, and here those are the test server's.
  const port = await new Promise<number>((resolve) => { const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as AddressInfo; probe.close(() => resolve(port)); }); });
  Object.assign(process.env, {
    NODE_ENV: "test",
    CORS_ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
    PLATFORM_HEARTBEAT_DISABLED: "1",
    PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"),
    CRM_STORAGE_ROOT: path.join(storageRoot, "crm"),
    FIRSTMEASURE_STORAGE_ROOT: path.join(storageRoot, "firstmeasure"),
    FIRSTMEASURE_INDEX_DB_PATH: path.join(storageRoot, "firstmeasure", "projects_index.sqlite"),
    PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"),
    EMAIL_OUTBOUND_DISABLED: "1",
    FORMS_RATE_LIMIT_DISABLED: "1",
    FIRSTMEASURE_JOB_WORKERS: "0",
    V1_LOG_LEVEL: "error"
  });
  // New organizations' app flags are the config library entry app_flag_defaults/new_organization.
  await (await import("./helpers/config-library.js")).seedNewOrganizationAppFlags(FLAGS);
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://maps.googleapis.com/") || url.startsWith("https://solar.googleapis.com/")) throw new TypeError("fetch failed");
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;
  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  origin = (await app.listen({ port, host: "127.0.0.1" })).replace(/\/$/, "");
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
});

after(async () => {
  if (originalFetch) globalThis.fetch = originalFetch;
  await browser?.close();
  if (app) await app.close();
  await closePlatformFixtureStores();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

test("A visitor completes an estimate form: validation, conditional flow, and a priced result", { skip }, async () => {
  const org = await registerOrg();
  const form = await publishedForm(org, "estimate");
  const context = await newContext();
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const served = page.waitForResponse((response) => response.url().includes(encodeURIComponent(form.public_key)) && /json/.test(response.headers()["content-type"] || ""));
    await page.goto(`${origin}/t/embed?k=${form.public_key}`);
    await page.getByRole("heading", { name: "Get an instant estimate" }).waitFor();
    // The embed loads the player's field helpers either way; what it plays is what the server sent.
    const sent = await (await served).json();
    assert.equal(Boolean((sent.form || sent).flow), FLOWS, FLOWS ? "the flow player plays the form" : "the embed's own renderer plays the form");
    // Host page styles must not leak into the form.
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('script[data-form]').previousElementSibling.shadowRoot.querySelector('h2')).color"), "rgb(17, 24, 39)");
    await shot(page, "embed-estimate-step1");

    await page.getByRole("button", { name: "Next" }).click();
    await page.getByText("This field is required.").waitFor();
    await page.getByLabel("Approximate size").fill("1500");
    await page.getByText("As soon as possible").click();
    await page.getByRole("button", { name: "Next" }).click();

    await page.getByRole("heading", { name: "Where should we send it?" }).waitFor();
    await page.getByRole("button", { name: "See my estimate" }).click();
    await page.getByText("Enter your name.").waitFor();
    await page.getByLabel("Full name").fill("Browser Visitor");
    await page.getByLabel("Email").fill("not-an-email");
    await page.getByRole("button", { name: "See my estimate" }).click();
    await page.getByText("Enter a valid email address.").waitFor();
    await page.getByLabel("Email").fill("browser@example.test");
    await page.getByRole("button", { name: "See my estimate" }).click();
    await page.getByText("Please check this box to continue.").waitFor();
    await page.getByText("I agree to be contacted about my estimate.").click();
    await shot(page, "embed-estimate-step2");
    await page.getByRole("button", { name: "See my estimate" }).click();

    await page.getByRole("heading", { name: "Your estimate" }).waitFor();
    assert.match(await page.locator(".ff-option").first().innerText(), /Standard\s+\$6,000\s–\s\$9,000/);
    assert.match(await page.locator(".ff-option").nth(1).innerText(), /Premium\s+\$9,000\s–\s\$13,500/);
    await page.getByText("Size: 1,500 sq ft").waitFor();
    await shot(page, "embed-estimate-result");
    assert.deepEqual(errors, []);

    const projects = await org.call("GET", `/v1/platform/organizations/${org.orgId}/projects`);
    assert.equal(projects.documents.length, 1);
    assert.equal(projects.documents[0].data.form_submission.estimate.low, 6000);
    assert.equal(projects.documents[0].data.lead_source.page_url, `${origin}/t/embed?k=${form.public_key}`);
  } finally { await context.close(); }
});

test("A visitor books an appointment on a phone and the roofing form degrades gracefully without imagery", { skip }, async () => {
  const org = await registerOrg();
  const booking = await publishedForm(org, "appointment", (definition) => { definition.steps[1].items[0].preset_id = "sales"; definition.steps[1].items[0].horizon_days = 365; });
  const roofing = await publishedForm(org, "roofing_instant_estimate");
  const context = await newContext({ width: 390, height: 844 });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/t/embed?k=${booking.public_key}`);
    await page.getByLabel("Full name").fill("Phone Visitor");
    await page.getByLabel("Phone").fill("555 444 5555");
    await page.getByLabel("Address").fill("441 Pine Avenue, Tacoma, WA 98402");
    await page.getByRole("button", { name: "Next" }).click();
    await page.locator(".fmle-slot").first().waitFor({ timeout: 20_000 });
    assert.ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "no horizontal scrolling on a phone");
    await page.getByRole("button", { name: "Book appointment" }).click();
    await page.getByText("Choose a day and time.").waitFor();
    await page.locator(".fmle-slot").first().click();
    await page.getByText(/^Selected: /).waitFor();
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('script[data-form]').previousElementSibling.shadowRoot.querySelector('.fmle-slot.active')).backgroundColor"), await page.evaluate("getComputedStyle(document.querySelector('script[data-form]').previousElementSibling.shadowRoot.querySelector('.ff-btn.primary')).backgroundColor"), "the calendar uses the form's accent color");
    await shot(page, "embed-appointment-phone");
    await page.getByRole("button", { name: "Book appointment" }).click();
    await page.getByRole("heading", { name: "You are booked" }).waitFor({ timeout: 20_000 });
    assert.ok((await page.locator(".ff-when").innerText()).length > 8);
    await shot(page, "embed-appointment-booked");
    const project = (await org.call("GET", `/v1/platform/organizations/${org.orgId}/projects`)).documents[0].data;
    assert.equal(project.events[0].status, "scheduled");

    await page.goto(`${origin}/t/embed?k=${roofing.public_key}`);
    await page.getByLabel("Property address").fill("500 Roof Lane, Tacoma, WA");
    await page.getByRole("button", { name: "Get started" }).click();
    await page.getByText(/could not measure/i).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByText("More than 20 years").click();
    await page.getByText("No visible damage").click();
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByText("As soon as possible").click();
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByLabel("Full name").fill("Roof Visitor");
    await page.getByLabel("Email").fill("roof@example.test");
    await page.getByText("I agree to be contacted about my roofing estimate.").click();
    await page.getByRole("button", { name: "Get my estimate" }).click();
    await page.getByRole("heading", { name: "Your roof estimate" }).waitFor({ timeout: 20_000 });
    assert.equal(await page.locator(".ff-option").count(), 3);
    await page.getByText(/Roof area: 2,200 sq ft \(a typical size/).waitFor();
    await shot(page, "embed-roofing-result-phone");
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

/** The settings page's list and editor, with what a host gives them. */
async function openSettings(org: Awaited<ReturnType<typeof registerOrg>>, extra = "", viewport = { width: 1440, height: 950 }) {
  const context = await newContext(viewport);
  await context.addCookies(org.cookies.map((cookie) => ({ ...cookie, url: origin })));
  const page = await context.newPage(), errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/t/settings`);
  // Passed as source text: the TypeScript loader's function-name helper does not exist in the page.
  await page.evaluate(`window.forms = window.FirstMateFormsSettings.mount(document.getElementById("host"), {
    orgId: ${JSON.stringify(org.orgId)},
    branding: { primary: "#0f766e", logo: "" },
    showToast: function (title, body, ok) { window.toasts.push({ title: title, body: body, ok: ok }); },
    confirm: function () { return Promise.resolve(true); },
    onNavigate: function (formId) { window.routedForm = formId; }${extra}
  }); undefined`);
  // The form being edited, and the tray beside it.
  const form = page.locator(".ffe [data-form]"), tray = page.locator(".ffe-tray");
  const add = async (kind: string) => { await form.page().locator(".ffe-gap.is-last .ffe-plus").click(); await tray.getByRole("button", { name: kind, exact: true }).click(); };
  const saved = () => page.locator(".efr-state:is([data-state=draft],[data-state=saved],[data-state=published])").waitFor();
  return { context, page, errors, form, tray, add, saved };
}

test("A form is built on the form itself: words, a condition, a price, order, undo, and publishing", { skip }, async () => {
  const org = await registerOrg();
  const { context, page, errors, form, tray, add, saved } = await openSettings(org);
  try {
    await page.getByRole("heading", { name: "Create your first form" }).waitFor();
    await shot(page, "editor-empty-library");
    await page.getByRole("button", { name: /^Instant estimate/ }).click();
    await form.getByRole("heading", { name: "Get an instant estimate" }).waitFor();
    assert.match(await page.evaluate("window.routedForm") as string, /^form_/);
    const style = (property: string) => form.locator(".ff").evaluate((el, name) => (el as HTMLElement).style.getPropertyValue(name), property);
    const { brand } = await org.call("GET", `/v1/forms/organizations/${org.orgId}/context`);
    assert.equal(await style("--ff-primary"), brand.primary, "the form is drawn in the company's color, as a visitor gets it");
    assert.deepEqual((await page.locator("[data-editor-mode]").allInnerTexts()).map((text) => text.trim()), ["Edit", "Try it", "Submissions"]);
    const formId = await page.evaluate("window.routedForm") as string;
    const stored = async () => (await org.call("GET", `/v1/forms/organizations/${org.orgId}/forms/${formId}`)).form;
    const untouched = (await stored()).revision;

    // Words are typed where they stand.
    await form.locator(".ff-head h2").click();
    await page.keyboard.press("Control+A");
    await page.keyboard.type("Fence estimate in 30 seconds");
    assert.equal(await tray.getByLabel("Title").inputValue(), "Fence estimate in 30 seconds", "the tray shows the same words");
    await page.keyboard.press("Enter");
    await saved();
    await page.waitForTimeout(1200);
    const after = await stored();
    assert.equal(after.definition.presentation.headline, "Fence estimate in 30 seconds");
    assert.ok(after.revision > untouched);

    // "+" adds a block; its condition and its price live with it.
    await add("Yes / no");
    await page.keyboard.type("Is there a locked gate?");
    assert.ok(await form.getByText("Is there a locked gate?").isVisible());
    await add("Short answer");
    await page.keyboard.type("Gate code");
    await tray.getByRole("button", { name: /Show when/ }).click();
    await tray.getByRole("button", { name: "Add a rule" }).click();
    await form.getByText("Gate code").waitFor();
    assert.match(await tray.locator(".ffe-group", { hasText: "Show when" }).locator(".ffe-ghead").innerText(), /Is there a locked gate\?/);
    await shot(page, "editor-condition");

    // A block is dragged by itself, also over words that are marked; the keys take it back.
    const ids = () => form.locator("[data-item]").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.item));
    const order = await ids(), last = form.locator("[data-item]").last(), first = form.locator("[data-item]").first();
    await last.scrollIntoViewIfNeeded();
    const from = (await last.boundingBox())!, to = (await form.locator("[data-item]").nth(order.length - 2).boundingBox())!;
    assert.ok(first);
    await page.mouse.move(from.x + 30, from.y + 16);
    await page.mouse.down();
    await page.mouse.move(from.x + 34, from.y + 2, { steps: 3 });
    await page.mouse.move(to.x + 30, to.y - 4, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction((before) => document.querySelector(".ffe [data-form]")!.shadowRoot!.querySelectorAll("[data-item]").length === before.length && (document.querySelector(".ffe [data-form]")!.shadowRoot!.querySelector("[data-item]:last-of-type") as HTMLElement)?.dataset.item !== before.at(-1), order);
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(300);
    assert.deepEqual(await ids(), order, "undo puts it back");

    // Colors: the first change gives the form its own; the company's come back with one press.
    await page.keyboard.press("Escape");
    await tray.getByLabel("Accent").fill("#7c3aed");
    await page.waitForTimeout(200);
    assert.equal(await style("--ff-primary"), "#7c3aed");
    await tray.getByRole("button", { name: "Company colors" }).click();
    await page.waitForTimeout(200);
    assert.equal(await style("--ff-primary"), brand.primary);

    // The price is on the thank-you page, where visitors read it.
    await page.locator(".ffe-chip", { hasText: "Thank you" }).click();
    await form.locator(".ff-option b").first().click();
    await tray.locator('[data-group="price:0"] .ffe-ghead').click();
    await tray.locator('[data-path="calculation.pricing.options.0.low_rate"]').fill("10");
    await shot(page, "editor-price");

    // Trying it out is the same draft and sends nothing.
    await page.locator('[data-editor-mode="try"]').click();
    const live = page.locator(".ffe [data-live]");
    await live.getByLabel("Approximate size").fill("100");
    await live.getByText("As soon as possible").click();
    assert.equal(await live.getByText("Gate code").count(), 0, "hidden until its condition matches");
    await live.getByRole("button", { name: "Next" }).click();
    await live.getByLabel("Full name").fill("Preview Person");
    await live.getByLabel("Email").fill("preview@example.test");
    await live.getByText("I agree to be contacted about my estimate.").click();
    await live.getByRole("button", { name: "See my estimate" }).click();
    await live.locator(".ff-option").first().waitFor();
    assert.match(await live.locator(".ff-option").first().innerText(), /\$1,000/);
    assert.equal((await org.call("GET", `/v1/platform/organizations/${org.orgId}/projects`)).documents.length, 0);

    // Publish, then the code to put it on a website.
    await page.locator('[data-editor-mode="edit"]').click();
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    const snippet = await tray.locator('[data-copy="code"]').inputValue(), key = /data-form="([^"]+)"/.exec(snippet)?.[1] || "";
    assert.ok(key, snippet);
    await page.locator(".efr-state[data-state=published]").waitFor();
    const visitor = await context.newPage();
    await visitor.goto(`${origin}/libraries/forms-embed/form.html?k=${encodeURIComponent(key)}`);
    await visitor.getByRole("heading", { name: "Fence estimate in 30 seconds" }).waitFor();
    assert.equal(await visitor.evaluate(`(function () { var all = [document], n = 0; document.querySelectorAll("*").forEach(function (el) { if (el.shadowRoot) all.push(el.shadowRoot); }); all.forEach(function (root) { n += root.querySelectorAll("[contenteditable],[data-word]").length; }); return n; })()`), 0, "nothing of the editor reaches a visitor");
    await visitor.close();

    await page.locator('[data-editor-mode="submissions"]').click();
    await page.getByText("No submissions yet").waitFor();
    await shot(page, "editor-submissions");
    await page.locator("[data-editor-back]").click();
    await page.locator(".fms-row").getByText("Live").waitFor();
    assert.deepEqual(errors, []);
    assert.deepEqual(await page.evaluate("window.toasts.filter(function (toast) { return !toast.ok; })"), []);
  } finally { await context.close(); }
});

test("What the assistant saves appears in the open editor as one step back, and hand edits go on top of it", { skip }, async () => {
  const org = await registerOrg();
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(org.orgId, { "apps.assistant": true });
  const record = (await org.call("POST", `/v1/forms/organizations/${org.orgId}/forms`, { template: "contact", name: "Assistant form" })).form;
  const { context, page, errors, form, tray, saved } = await openSettings(org);
  try {
    // The shared assistant's own player is the portal's; this stands in for it and keeps how the editor mounts it.
    await page.route("**/flows/form_build", (route) => route.fulfill({ json: { flow: { definition: { kind: "agentic" } } } }));
    await page.evaluate(`window.PlatformAssistant = { workspace: function () {} };
      window.FirstMateAgenticFlow = { open: function (host, options) {
        window.ai = options;
        var pane = document.createElement("div"); pane.style.cssText = "height:100%;display:flex;flex-direction:column"; host.append(pane);
        window.shown = options.widgets[options.open].mount(pane, {});
        return { element: host, close: function () { window.shown.destroy(); }, setHeadHeight: function () {}, setChatHidden: function () {}, say: function () {} };
      } }; window.forms.open(${JSON.stringify(record.id)}); undefined`);
    await form.getByRole("heading", { name: "Tell us how we can help" }).waitFor();
    assert.deepEqual(await page.evaluate("[window.ai.flowId, window.ai.subject, window.ai.open]"), ["form_build", { form_id: record.id }, "preview"]);
    await form.locator(".ff-label").first().click();
    const about = await page.evaluate("window.ai.getContext()") as any;
    assert.equal(about.form_id, record.id);
    assert.ok(about.selected_id && about.selected_kind && about.selected_name, "the assistant is told what is chosen");

    const url = `/v1/forms/organizations/${org.orgId}/forms/${record.id}`, current = (await org.call("GET", url)).form;
    current.definition.presentation.headline = "Built by the assistant";
    current.definition.presentation.subheadline = "In one go";
    await org.call("PATCH", url, { definition: current.definition, name: "Renamed by the assistant" });
    await page.evaluate("window.ai.onReply(); undefined");
    await form.getByRole("heading", { name: "Built by the assistant" }).waitFor();
    assert.equal(await page.getByLabel("Form name").inputValue(), "Renamed by the assistant");
    await page.locator('[data-tool="undo"]').click();
    await form.getByRole("heading", { name: "Tell us how we can help" }).waitFor();
    await page.locator('[data-tool="redo"]').click();
    await form.getByRole("heading", { name: "Built by the assistant" }).waitFor();

    // It can show a place, and what is edited by hand afterwards keeps what it wrote.
    await page.evaluate(`window.shown.refresh({ set: { place: "intro" } }); undefined`).catch(() => undefined);
    await form.locator(".ff-head h2").click();
    await tray.getByLabel("Text").fill("Edited by hand");
    await page.waitForTimeout(1500);
    await saved();
    const kept = (await org.call("GET", url)).form.definition.presentation;
    assert.deepEqual([kept.headline, kept.subheadline], ["Built by the assistant", "Edited by hand"]);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test("On a phone what was tapped stays in sight above its settings, and its words are typed there", { skip }, async () => {
  const org = await registerOrg();
  const record = (await org.call("POST", `/v1/forms/organizations/${org.orgId}/forms`, { template: "contact" })).form;
  const { context, page, errors, form, tray } = await openSettings(org, `, initialFormId: ${JSON.stringify(record.id)}`, { width: 390, height: 844 });
  try {
    await form.locator("[data-item]").first().waitFor();
    assert.equal(await page.locator(".ffe").getAttribute("data-tray"), "closed", "the form is what opens");
    const item = form.locator("[data-item]").last();
    await item.click({ position: { x: 30, y: 16 } });
    await page.locator('.ffe[data-tray="open"]').waitFor();
    await page.waitForTimeout(700);
    const block = (await item.boundingBox())!, sheet = (await tray.boundingBox())!;
    assert.ok(block.y >= 0 && block.y < sheet.y - 20, `the block shows above the sheet (${Math.round(block.y)} / ${Math.round(sheet.y)})`);
    assert.ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "nothing is wider than the phone");
    await shot(page, "editor-phone");
    await page.locator('[data-act="tray-close"]').click();
    await page.locator('.ffe[data-tray="closed"]').waitFor();
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test("Staff entry: the New menu's form opens in a modal, saves a lead and offers to open it", { skip }, async () => {
  const org = await registerOrg();
  const form = await publishedForm(org, "call_in_lead");
  const context = await newContext({ width: 1280, height: 900 });
  try {
    await context.addCookies(org.cookies.map((cookie) => ({ ...cookie, url: origin })));
    await context.route(`${origin}/t/portal`, (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:Inter,Arial,sans-serif">
      <script>window.__APP={formsApiBase:"${origin}/v1/forms",orgId:${JSON.stringify(org.orgId)}};window.toasts=[];window.opened=[];
        window.Portal={ui:{showToast:function(m,k){window.toasts.push([m,k]);}}};window.FirstMateProjectWindows={open:function(id){window.opened.push(id);}};</script>
      <script src="/libraries/forms-api/forms-api.js"></script><script src="/libraries/forms-staff/forms-staff.js"></script></body></html>` }));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/t/portal`);
    const offered = await page.evaluate("window.FirstMateStaffForms.list().then(function (forms) { return forms.map(function (f) { return f.label; }); })");
    assert.deepEqual(offered, ["Lead"]);
    await page.evaluate(`window.FirstMateStaffForms.open(${JSON.stringify(form.id)}, { label: "New Lead" }); undefined`);
    const modal = page.locator(".fm-staff-form");
    await modal.getByRole("heading", { name: "New Lead" }).waitFor();
    await modal.getByLabel("Full name").fill("Walk In Caller");
    await modal.getByLabel("Phone").fill("(555) 777-8888");
    await modal.getByLabel("How did they find us?").selectOption("referral");
    await modal.getByLabel("Who referred them?").fill("Sam Referrer");
    await page.waitForTimeout(400);
    await shot(page, "staff-entry-form");
    await modal.getByRole("button", { name: "Save lead" }).click();
    await modal.getByRole("button", { name: "Open the lead" }).waitFor();
    await shot(page, "staff-entry-saved");
    await modal.getByRole("button", { name: "Open the lead" }).click();
    const opened = await page.evaluate("window.opened") as string[];
    assert.equal(opened.length, 1);
    assert.equal(await page.locator(".fm-staff-form").count(), 0, "the modal closes when the lead opens");
    const project = (await org.call("GET", `/v1/platform/organizations/${org.orgId}/projects/${opened[0]}`)).document.data;
    assert.equal(project.source, "manual_lead");
    assert.equal(project.form_submission.answers.referred_by, "Sam Referrer");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("A form the team fills in: the New menu, its name and roles are in the form's settings, and it has no code for a website", { skip }, async () => {
  const org = await registerOrg();
  const record = await publishedForm(org, "call_in_lead");
  const { context, page, errors, form, tray } = await openSettings(org, `, initialFormId: ${JSON.stringify(record.id)}, roles: [{ id: "inside_sales", label: "Inside Sales" }, { id: "setter", label: "Setter" }]`);
  try {
    await form.locator("[data-item]").first().waitFor();
    const team = tray.locator('[data-group="team"]');
    await team.locator(".ffe-ghead").click();
    assert.equal(await team.getByLabel("In the New menu").isChecked(), true);
    assert.equal(await team.getByLabel("Not on the website").isChecked(), true);
    const menu = async () => { await page.locator(".efr-btn.is-more").click(); const text = await page.locator(".efr-pop.is-open").innerText(); await page.keyboard.press("Escape"); return text; };
    assert.doesNotMatch(await menu(), /Add to website/, "a form for the team only has no code");
    await team.getByRole("button", { name: "Setter" }).click();
    await team.getByLabel("Not on the website").uncheck();
    assert.match(await menu(), /Add to website/);
    await page.waitForTimeout(1500);
    const { staff } = (await org.call("GET", `/v1/forms/organizations/${org.orgId}/forms/${record.id}`)).form.definition.settings;
    assert.equal(staff.only, false);
    assert.ok(staff.role_ids.includes("setter"));
    await shot(page, "staff-entry-editor");
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test("Staff entry in the portal's New menu: offered forms appear after Project and open the form", { skip }, async () => {
  const org = await registerOrg();
  const form = await publishedForm(org, "call_in_lead");
  // The New menu's own code, taken from the portal page as it ships.
  const portal = await readFile(fileURLToPath(new URL("../../portal/index.php", import.meta.url)), "utf8");
  const start = portal.indexOf("(function initNewMenu(){");
  const end = portal.indexOf("\n    })();", start);
  assert.ok(start > 0 && end > start, "the New menu script is found");
  const newMenu = portal.slice(start, end + "\n    })();".length);
  assert.equal(/<\?/.test(newMenu), false, "the New menu script has no server-side parts");
  const context = await newContext({ width: 1280, height: 900 });
  try {
    await context.addCookies(org.cookies.map((cookie) => ({ ...cookie, url: origin })));
    await context.route(`${origin}/t/new-menu`, (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><meta charset="utf-8"></head><body>
      <aside id="mainSidebar"><div class="new-menu-wrap" id="newMenuWrap"><button id="btnNewReq"><span>New</span><i></i></button><div class="new-menu-popout" id="newMenuPopout" role="menu"></div></div></aside>
      <script>window.__APP={formsApiBase:"${origin}/v1/forms",orgId:${JSON.stringify(org.orgId)}};window.events=[];
        window.Portal={ui:{showToast:function(){}},util:{hasPerm:function(){return true;}},currentUser:{accessProfile:{access_role_ids:["owner"]}},
          appFlags:{current:function(){return {};},value:function(app,key,fallback){return key==="new_button_mode"?"selector":fallback;}}};
        window.addEventListener("fm:new-project-workflow",function(e){window.events.push(e.detail);});
        var sidebar=document.getElementById("mainSidebar");function closeSidebar(){}</script>
      <script src="/libraries/forms-api/forms-api.js"></script><script src="/libraries/forms-staff/forms-staff.js"></script>
      <script>${newMenu.replace(/<\/script>/g, "<\/script>")}</script></body></html>` }));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/t/new-menu`);
    await page.locator("#newMenuPopout [data-new-workflow^='form:']").waitFor({ state: "attached" });
    const items = await page.locator("#newMenuPopout [data-new-workflow]").evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-new-workflow"), node.textContent?.trim()]));
    assert.deepEqual(items.slice(0, 3), [["project", "Project"], [`form:${form.id}`, "Lead"], ["contact", "Contact"]]);
    await page.locator("#btnNewReq").click();
    await page.locator(`#newMenuPopout [data-new-workflow="form:${form.id}"]`).click();
    await page.locator(".fm-staff-form").getByRole("heading", { name: "New Lead" }).waitFor();
    assert.deepEqual(await page.evaluate("window.events"), [], "a staff form does not start the New Project flow");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
