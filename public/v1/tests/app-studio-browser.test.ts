import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";

// App Studio end to end (docs/architecture/app-studio.md): the real server, the real Studio page code, the real frame
// and kit, in Chrome. Only two things stand in: the portal page around the Studio, and the model, whose replies are
// scripted here so the assistant's loop, tools, saves and progress are exercised without calling anyone.
const root = await mkdtemp(path.join(os.tmpdir(), "app-studio-ui-"));
Object.assign(process.env, {
  NODE_ENV: "test", FIRSTMATE_ENV: "development", FIRSTMEASURE_DATA_ENVIRONMENT: "development", FIRSTMEASURE_DATABASE_MODE: "sqlite",
  PLATFORM_STORAGE_ROOT: path.join(root, "platform"), PLATFORM_SESSION_SECRET: "isolated-app-studio-ui-session-secret", FIRSTMEASURE_STORAGE_ROOT: path.join(root, "firstmeasure"),
  FIRSTMEASURE_INDEX_DB_PATH: path.join(root, "firstmeasure.sqlite"), INTERNAL_STORAGE_ROOT: path.join(root, "internal"), CRM_STORAGE_ROOT: path.join(root, "crm"), PRICEBOOK_STORAGE_ROOT: path.join(root, "pricebook"),
  PLATFORM_HEARTBEAT_DISABLED: "1", WORK_SCHEDULER_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", EMAIL_OUTBOUND_DISABLED: "1", OPENAI_API_KEY: "sk-test-not-a-real-key", V1_LOG_LEVEL: "error"
});

// --- The scripted model. Each request is answered from what the conversation already holds.
const APP_SOURCE = `import { fm, ui } from "firstmate";

export default async function start({ root }) {
  root.append(ui.loading());
  const profile = await fm.data.read("company-profile.profile").catch(() => null);
  ui.render(root, ui.page({
    title: "Job board",
    actions: [ui.button({ label: "Refresh", icon: "fa-rotate" })],
    body: ui.grid([
      ui.stat({ label: "Open jobs", value: 12, note: "3 due this week" }),
      ui.stat({ label: "Waiting on materials", value: 4 }),
      ui.card({ title: "Built by the assistant", body: ui.el("p", { id: "made", text: "Hello from the assistant" }) })
    ])
  }));
}
`;
const realFetch = globalThis.fetch;
let modelCalls = 0;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!url.startsWith("https://api.openai.com/v1/responses")) return realFetch(input, init);
  modelCalls += 1;
  const body = JSON.parse(String(init?.body || "{}")) as { model: string; input: { type?: string; name?: string; call_id?: string; output?: string }[]; tools: { name: string }[] };
  const done = body.input.filter((item) => item.type === "function_call").map((item) => item.name);
  const call = (name: string, args: unknown, text?: string) => ({ output: [...(text ? [{ type: "message", content: [{ type: "output_text", text }] }] : []), { type: "function_call", name, call_id: `call_${randomUUID().slice(0, 8)}`, arguments: JSON.stringify(args) }], usage: { input_tokens: 100, output_tokens: 20 } });
  let reply;
  if (!done.includes("list_files")) reply = call("list_files", {}, "I'll look at what is there first.");
  else if (!done.includes("read_file")) reply = call("read_file", { path: "app.json" });
  else if (!done.includes("edit_file")) reply = call("edit_file", { path: "app.json", old_text: '"data": []', new_text: '"data": ["company-profile.profile"]' }, "Now I'll declare the data it reads and write the screen.");
  else if (!done.includes("write_file")) reply = call("write_file", { path: "src/main.js", content: APP_SOURCE });
  else if (!done.includes("check_app")) reply = call("check_app", {});
  else if (!done.includes("report_result")) reply = call("report_result", { status: "success", summary: "Built the job board." });
  else reply = { output: [{ type: "message", content: [{ type: "output_text", text: "I built the **job board**: two figures and a card.\n\n- `src/main.js` draws the page with the kit\n- `app.json` now declares `company-profile.profile`\n\nPublish it when you are happy with it." }] }], usage: { input_tokens: 100, output_tokens: 40 } };
  return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;


const storage = await import("../platform/storage.js");
const { env } = await import("../src/config/env.js");
const { saveCapabilityValues } = await import("../platform/capabilities.js");
const { buildApp: buildServer } = await import("../src/app.js");
const server = await buildServer();
await server.ready();
// The server first, then the stores it was using, then the folder they were in.
after(async () => {
  await server.close();
  globalThis.fetch = realFetch;
  const { closePlatformFixtureStores } = await import("./helpers/platform-fixture.js");
  await closePlatformFixtureStores();
  await rm(root, { recursive: true, force: true }).catch(() => {});
});

const ORG = String((await storage.createOrganization({ name: "Summit Roofing" })).id);
await saveCapabilityValues(ORG, { "platform.expanded_access": true, "apps.studio": true });
const USER = "user_owner_ui";
const identity = await storage.createIdentity({ email: "olive@example.test", name: "Olive Owner", memberships: [{ organization_id: ORG, user_id: USER }] });
await storage.upsertDocument(ORG, "users", { id: USER, data: { identity_id: identity.id, email: "olive@example.test", name: "Olive Owner", status: "active", org_permissions: { level: "owner", items: {} } } });
const session = await storage.createAuthSession({ identity_id: identity.id, organization_id: ORG, user_id: USER, role: "owner" });
const COOKIE = `fm_platform_session=${session.sessionId}.${createHmac("sha256", env.platformSessionSecret).update(session.sessionId).digest("base64url")}`;
const CSRF = String(session.session.csrf_token);

const publicFile = (file: string) => readFile(new URL(`../../${file}`, import.meta.url));
const TYPES: Record<string, string> = { js: "application/javascript", css: "text/css", html: "text/html", json: "application/json", ttf: "font/ttf" };
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Portal</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css"><link rel="stylesheet" href="/fonts.css">
<style>:root{--primary:#1f6feb;--primary-rgb:31,111,235;--primary-dark:#1a5fd0;--secondary:#111111;--on-primary:#ffffff;--primary-readable:#1f6feb;--bg:#f0f2f5;--panel:#ffffff;--text:#202124;--muted:#5f6368;--border:#dadce0;--shadow:0 10px 30px rgba(0,0,0,0.08);--radius-lg:12px;--radius-md:10px}
html,body{height:100%;margin:0;background:var(--bg);color:var(--text)}#tab{height:100%;display:flex;flex-direction:column}</style></head>
<body><div id="tab"></div>
<script>
  window.__APP = { orgId: ${JSON.stringify(ORG)}, userId: ${JSON.stringify(USER)} };
  window.Portal = { cfg: { orgId: ${JSON.stringify(ORG)}, userId: ${JSON.stringify(USER)} }, can: () => true, apps: { registerPortalApp: (definition) => { window.studio = definition; } } };
  window.FirstMateEmbeddableApps = { registerApp() {}, registerManifest() {}, unregisterApp() {}, appVisibleHere: () => true };
  window.PlatformAPI = { baseUrl: () => location.origin + "/v1/platform", media: { fileUrl: () => "" }, request: async (url, options = {}) => {
    const response = await fetch(url, { method: options.method || "GET", headers: { "content-type": "application/json" }, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
    const text = await response.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch (_) {}
    if (!response.ok || (data && data.ok === false)) { const error = new Error((data && (data.message || data.error)) || "failed"); error.status = response.status; error.data = data; throw error; }
    return data;
  } };
</script>
<script src="/libraries/platform-ui/platform-ui.js"></script><script src="/libraries/doc-markdown/firstmate-markdown.js"></script>
<script src="/libraries/app-runtime/app-chrome-styles.js"></script>
<script src="/libraries/app-host/app-host.js"></script>
<script src="/libraries/apps/app-studio/styles.js"></script><script src="/libraries/apps/app-studio/panels.js"></script><script src="/libraries/apps/app-studio/studio.js"></script>
<script>window.handle = window.studio.mount(document.getElementById("tab"), { params: {} });</script></body></html>`;
// The shared app header's own styles, lifted from app-chrome.js so the harness page draws the Studio's header as the portal does.
const CHROME_STYLES = `(() => { const style = document.createElement("style"); style.textContent = '[data-app-header="shared"]{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;flex:none;padding:18px 22px;background:var(--bg,#f0f2f5);min-height:80px}[data-app-header="shared"]>.app-heading{display:flex;align-items:center;gap:12px;min-width:0}[data-app-header="shared"] h1{font-size:24px;font-weight:650;line-height:1.2;margin:0;color:var(--text,#202124)}[data-app-header="shared"] .app-heading>i{display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:18px}[data-app-header="shared"] .app-subtitle{font-size:12px;color:#667085;margin:4px 0 0}.app-header-tools{display:flex;align-items:center;gap:8px;margin-left:auto;min-width:0;flex-wrap:wrap}'; document.head.append(style); })();`;

async function open(browser: Browser, width: number, height: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "studio.test") return url.hostname === "cdnjs.cloudflare.com" ? route.continue().catch(() => route.abort()) : route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: PAGE });
    if (url.pathname === "/libraries/app-runtime/app-chrome-styles.js") return route.fulfill({ contentType: "application/javascript", body: CHROME_STYLES });
    if (url.pathname.startsWith("/v1/")) {
      const response = await server.inject({ method: route.request().method() as "GET", url: url.pathname + url.search, headers: { cookie: COOKIE, "x-platform-csrf": CSRF, ...(route.request().postData() ? { "content-type": "application/json" } : {}) }, ...(route.request().postData() ? { payload: route.request().postData()! } : {}) });
      return route.fulfill({ status: response.statusCode, contentType: String(response.headers["content-type"] || "application/json"), body: response.rawPayload });
    }
    try { return route.fulfill({ contentType: TYPES[url.pathname.split(".").pop() || ""] || "application/octet-stream", body: await publicFile(url.pathname.slice(1)) }); } catch { return route.fulfill({ status: 404, body: "" }); }
  });
  return page;
}

const shots = process.env.APS_SHOTS || "";
async function shot(page: Page, name: string) { if (!shots) return; await mkdir(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }); }

let browser: Browser;
test.before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true }); });
test.after(async () => { await browser?.close(); });

test("someone builds an app in App Studio: set it up, the assistant writes it, they see it, publish it and share it", async () => {
  const page = await open(browser, 1600, 1000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://studio.test/");

  // Home, with nothing yet.
  await page.getByText("Build your first app").waitFor();
  await shot(page, "01-home-empty");
  await page.getByRole("button", { name: "New app" }).first().click();

  // What it is.
  await page.getByLabel("App name").fill("Job board");
  await page.getByLabel("What the app does").fill("Show our open jobs at a glance, with how many are waiting on materials.");
  await page.getByRole("button", { name: "table columns" }).click();
  await shot(page, "02-new-app-what");
  await page.getByRole("button", { name: "Next" }).click();
  // Where it appears: one place unless they ask for more.
  await page.getByText("Where should it appear?").waitFor();
  assert.deepEqual(await page.locator(".aps-place").evaluateAll((nodes) => nodes.map((node) => `${node.querySelector("strong")!.textContent}:${node.getAttribute("aria-pressed")}`)), ["Global app:true", "Project view:false", "Contact view:false", "Tray:false"]);
  await page.locator(".aps-place", { hasText: "Tray" }).click();
  assert.equal(await page.locator('.aps-place[aria-pressed="true"]').count(), 1, "choosing another place replaces the first");
  await page.locator(".aps-place", { hasText: "Global app" }).click();
  await shot(page, "03-new-app-where");
  await page.getByRole("button", { name: "Create and start building" }).click();

  // The terms, once, by name.
  await page.getByText("Before you build").waitFor();
  const accept = page.getByRole("button", { name: "Accept and continue" });
  assert.equal(await accept.isDisabled(), true);
  await page.getByText("I have read this and accept it.").click();
  await page.getByLabel("Your full name").fill("Olive Owner");
  await shot(page, "04-terms");
  await accept.click();

  // The workspace opens and the assistant starts from what they wrote.
  await page.locator(".aps-user", { hasText: "Show our open jobs" }).waitFor({ timeout: 20000 });
  await page.locator(".aps-answer", { hasText: "I built the" }).waitFor({ timeout: 60000 });
  assert.ok(modelCalls >= 7, "the model was asked each round");
  const steps = await page.locator(".aps-worklog").first().evaluate((node) => { (node.querySelector("button") as HTMLElement).click(); return [...node.querySelectorAll(".aps-step .l")].map((line) => (line.textContent || "").trim()); });
  assert.deepEqual(steps.filter((line) => !line.startsWith("I'll") && !line.startsWith("Now")), ["Looked at the files", "Read app.json", "Edited app.json", "Wrote src/main.js", "Checked that the app buildsNo problems"]);
  assert.ok(steps.some((line) => line.startsWith("I'll look")), "what the assistant says as it works is shown");
  await page.locator(".aps-chip").first().waitFor();
  assert.deepEqual(await page.locator(".aps-chip span").allTextContents().then((all) => all.filter((entry) => entry.includes("/") || entry.includes(".json")).sort()), ["app.json", "src/main.js"]);

  // The preview is the real thing, in its frame, with the organization's colour.
  const frame = page.frameLocator('.aps-stage iframe[data-fm-app]').frameLocator("iframe");
  await frame.locator("#made").waitFor({ timeout: 20000 });
  assert.equal(await frame.locator("#made").textContent(), "Hello from the assistant");
  assert.equal(await frame.locator(".fm-page-icon").evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(31, 111, 235)");
  await page.waitForTimeout(500);
  await shot(page, "05-workspace-1600");

  // Files: what it wrote, readable; a change by hand is a save like any other.
  await page.getByRole("tab", { name: "Files" }).click();
  await page.locator(".aps-tree button", { hasText: "main.js" }).click();
  await page.locator(".aps-code pre").waitFor();
  assert.match(String(await page.locator(".aps-code pre").textContent()), /Hello from the assistant/);
  await shot(page, "06-files");
  await page.locator(".aps-code").getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator(".aps-code textarea").fill(APP_SOURCE.replace("Hello from the assistant", "Edited by hand"));
  await page.locator(".aps-code").getByRole("button", { name: "Save", exact: true }).click();
  await page.locator(".aps-code pre", { hasText: "Edited by hand" }).waitFor();
  await page.getByRole("tab", { name: "Preview" }).click();
  await frame.locator("#made", { hasText: "Edited by hand" }).waitFor({ timeout: 20000 });

  // History names who changed what, and anything can be put back.
  await page.getByRole("tab", { name: "History" }).click();
  await page.locator(".aps-commit").first().waitFor();
  const history = await page.locator(".aps-commit .w").allTextContents();
  assert.ok(history[0]!.startsWith("Olive Owner") && history.some((line) => line.startsWith("Assistant (GPT-6.1 Terra)")), history.join(" | "));
  await page.locator(".aps-commit").first().getByRole("button", { name: "See changes" }).click();
  await page.locator(".aps-diff pre .a", { hasText: "Edited by hand" }).waitFor();
  await shot(page, "07-history-diff");

  // Publish: what it can do is listed; then it is live.
  await page.getByRole("tab", { name: "Publish" }).click();
  await page.locator(".aps-line .t", { hasText: "company-profile.profile" }).waitFor();
  await shot(page, "08-publish");
  await page.locator(".aps-panel:not([hidden])").getByRole("button", { name: "Publish", exact: true }).click();
  await page.locator(".fm-dialog").getByRole("button", { name: "Publish" }).click();
  await page.locator(".aps-notice.good", { hasText: "Version 1 is live" }).waitFor({ timeout: 20000 });
  await page.locator(".aps-top .aps-pill.live", { hasText: "version 1" }).waitFor();

  // Access and settings.
  await page.getByRole("tab", { name: "Access" }).click();
  await page.getByText("Who has this app").waitFor();
  await page.locator(".aps-section h3 .aps-mono", { hasText: "view_projects" }).waitFor();
  await shot(page, "09-access");
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByText("Your own coding agent").waitFor();
  await page.getByRole("button", { name: "Create an access key" }).click();
  await page.locator(".fm-dialog input").fill("Claude Code on my laptop");
  await page.locator(".fm-dialog .fm-dialog-btn.primary").click();
  const key = String(await page.locator(".aps-key code").textContent());
  assert.match(key, /^fmak_[A-Za-z0-9_-]{40,}$/);
  await page.locator(".aps-key").scrollIntoViewIfNeeded();
  await shot(page, "10-settings-key");

  // That key is an outside agent: the same tools, this app only, over MCP and plain HTTP, and never a session.
  const mcp = (body: unknown, bearer = key) => server.inject({ method: "POST", url: "/v1/app-studio/remote/mcp", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, payload: body as object });
  const listed = (await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json();
  assert.ok(listed.result.tools.some((tool: { name: string }) => tool.name === "edit_file") && !listed.result.tools.some((tool: { name: string }) => /publish|grant|access/.test(tool.name)), "an agent can edit; it cannot publish or share");
  const edited = (await mcp({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "edit_file", arguments: { path: "src/main.js", old_text: "Edited by hand", new_text: "Edited by an outside agent" } } })).json();
  assert.equal(edited.result.isError, false, JSON.stringify(edited));
  assert.equal((await mcp({ jsonrpc: "2.0", id: 3, method: "tools/list" }, "fmak_" + "x".repeat(43))).statusCode, 401);
  assert.equal((await server.inject({ method: "GET", url: `/v1/app-studio/organizations/${ORG}/apps`, headers: { authorization: `Bearer ${key}` } })).statusCode >= 400, true, "a key opens the agent routes and nothing else");
  // The person watching sees it arrive: the development preview follows the files (here, by reloading it).
  await page.getByRole("tab", { name: "Preview" }).click();
  await page.locator(".aps-panel:not([hidden])").getByRole("button", { name: "Reload" }).click();
  await frame.locator("#made", { hasText: "Edited by an outside agent" }).waitFor({ timeout: 20000 });
  await page.getByRole("tab", { name: "History" }).click();
  await page.locator(".aps-commit.remote_agent .w", { hasText: "Outside agent: Claude Code on my laptop" }).waitFor();
  // The published version did not move.
  const published = (await server.inject({ method: "GET", url: `/v1/app-studio/organizations/${ORG}/studio`, headers: { cookie: COOKIE } })).json();
  assert.equal(published.apps[0].published_version, 1);

  // The same workspace at the smaller desktop size, and home with an app in it.
  await page.getByRole("tab", { name: "Preview" }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(500);
  await shot(page, "11-workspace-1280");
  assert.equal(await page.locator(".aps").getAttribute("data-mode"), "three");

  // The layout follows the room it has. Too narrow for three panes: the conversations become a drawer and the
  // conversation keeps a readable width (it was squeezed to 180px beside a portal sidebar before this).
  const widthOf = (selector: string) => page.locator(selector).evaluate((node) => Math.round(node.getBoundingClientRect().width));
  await page.setViewportSize({ width: 800, height: 900 });
  await page.waitForFunction(() => document.querySelector(".aps")?.getAttribute("data-mode") === "two");
  assert.ok(await widthOf(".aps-chat") >= 330, `the conversation has room: ${await widthOf(".aps-chat")}`);
  assert.ok(await widthOf(".aps-side") >= 320, `so does the app: ${await widthOf(".aps-side")}`);
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".aps-threads")!).visibility === "hidden");
  await shot(page, "13-workspace-800");
  await page.locator(".aps-chat-head").getByRole("button", { name: "Conversations" }).click();
  await page.locator(".aps-thread", { hasText: "New conversation" }).waitFor();
  await page.waitForTimeout(250);
  await shot(page, "14-workspace-800-conversations");
  await page.locator(".aps-scrim").click({ position: { x: 600, y: 300 } });
  await page.waitForFunction(() => document.querySelector(".aps-work")?.getAttribute("data-threads") === "closed");
  // Room for one pane: a switch chooses between the assistant and the app, and Publish brings the app forward.
  await page.setViewportSize({ width: 560, height: 900 });
  await page.waitForFunction(() => document.querySelector(".aps")?.getAttribute("data-mode") === "stack");
  assert.equal(await page.locator(".aps-side").isVisible(), false);
  assert.ok(await widthOf(".aps-chat") >= 540);
  await shot(page, "15-workspace-560-assistant");
  await page.locator(".aps-switch").getByRole("tab", { name: "App" }).click();
  assert.equal(await page.locator(".aps-chat").isVisible(), false);
  assert.ok(await widthOf(".aps-side") >= 540);
  await shot(page, "16-workspace-560-app");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForFunction(() => document.querySelector(".aps")?.getAttribute("data-mode") === "three");

  await page.getByRole("button", { name: "All apps" }).click();
  await page.locator(".aps-card-title", { hasText: "Job board" }).waitFor();
  await shot(page, "12-home-1280");
  assert.deepEqual(errors, [], "no page errors");
  await page.close();
});

test("a server preview shows an agent what it built, and changes nothing", async () => {
  // The app the first test left: a job board whose card reads "Edited by an outside agent".
  const call = (method: string, url: string, payload?: unknown) => server.inject({ method: method as "GET", url, headers: { cookie: COOKIE, "x-platform-csrf": CSRF }, ...(payload === undefined ? {} : { payload: payload as object }) });
  const appId = (await call("GET", `/v1/app-studio/organizations/${ORG}/studio`)).json().apps[0].id as string;
  const base = `/v1/app-studio/organizations/${ORG}/apps/${appId}`;
  // Give it something to click, and an action it would run.
  const head = (await call("GET", base)).json().app.head_commit_id;
  const source = `import { fm, ui } from "firstmate";
export default function start({ root }) {
  const out = ui.el("p", { id: "out", text: "Not saved" });
  root.append(ui.page({ title: "Job board", body: [out, ui.button({ label: "Save a note", primary: true, onClick: async () => { await fm.storage.set("note", "kept"); out.textContent = "Saved: " + (await fm.storage.get("note", { fallback: "nothing" })); } })] }));
  console.error("a problem the builder should see");
}
`;
  assert.equal((await call("POST", `${base}/commits`, { expected_head: head, changes: [{ path: "src/main.js", content: source }] })).statusCode, 201);
  const answer = (await call("POST", `${base}/previews`, { surface: "portal_tab", steps: [{ expect_text: "Not saved" }, { click: "text=Save a note" }, { wait: 300 }, { expect_text: "Saved: nothing" }, { expect_visible: "#missing" }] })).json();
  assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 400));
  const preview = answer.preview;
  assert.equal(preview.started, true);
  assert.match(preview.text, /Job board/);
  assert.deepEqual(preview.steps.map((step: { ok: boolean }) => step.ok), [true, true, true, true, false], "steps report what happened, including the one that did not");
  assert.ok(preview.console.some((line: { level: string; message: string }) => line.level === "error" && line.message.includes("a problem the builder should see")), "what the app logged comes back");
  assert.deepEqual(preview.requests.map((request: { op: string; result: string }) => `${request.op}:${request.result}`), ["storage.set:dry run", "storage.get:ok"], "the write was a dry run, so the read after it finds nothing");
  assert.equal(preview.ok, false, "a console error or a failed step makes the preview not ok");
  const kept = (await call("GET", `${base}/previews/${preview.id}`)).json().preview;
  assert.match(kept.image, /^data:image\/jpeg;base64,\/9j\//, "the picture is kept for the conversation to show");
  // Nothing was stored for real.
  const read = (await call("GET", `/v1/app-studio/organizations/${ORG}/runtime/${appId}/read?channel=development&q=${Buffer.from(JSON.stringify({ op: "storage.get", scope: "user", key: "note" })).toString("base64url")}`)).json();
  assert.equal(read.result.found, false);
  // The same through an outside agent's key: the picture comes back as an image the agent can look at.
  const key = (await call("POST", `${base}/keys`, { name: "Preview agent" })).json().key as string;
  const viaMcp = (await server.inject({ method: "POST", url: "/v1/app-studio/remote/mcp", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "preview_app", arguments: { device: "phone" } } } })).json();
  assert.deepEqual(viaMcp.result.content.map((part: { type: string }) => part.type), ["text", "image"]);
  assert.equal(JSON.parse(viaMcp.result.content[0].text).size, "390x780");
});
