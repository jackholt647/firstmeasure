import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";

test("Connections settings: Custom opens the agentic workflow, its widget takes credentials securely, tests, grants, mobile layout", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless: true,
  });
  try {
    const page = await browser.newPage({
        viewport: { width: 1360, height: 1000 },
      }),
      errors = [],
      submissions = [];
    page.on("pageerror", (e) => errors.push(e.message));
    let emptyConnections = true, customBuildId = null, hasCredentials = false, lastTest = null;
    const connection = {
      id: "conn_demo",
      name: "Field photos",
      description: "Projects and photos from your field team.",
      enabled: true,
      activeVersion: "v1",
      draftVersion: "v1",
      revision: 1,
      enabledOperations: ["read"],
      grants: {},
      owner: "owner",
    };
    const definition = {
      name: "Field photos",
      baseUrl: "https://photos.example",
      auth: { kind: "bearer" },
      credentialFields: [
        { key: "token", label: "API key", secret: true, required: true },
      ],
      operations: [
        {
          id: "read",
          title: "Read projects",
          description: "View projects and their photos.",
          effect: "read",
        },
        {
          id: "write",
          title: "Create project",
          description: "Create a project in the external account.",
          effect: "write",
        },
      ],
      resources: [
        {
          id: "projects",
          title: "Projects",
          description: "Synchronized field projects.",
          operation: "read",
          mode: "sync",
        },
      ],
    };
    await page.route("http://connections.test/**", async (route) => {
      const url = new URL(route.request().url()),
        p = url.pathname;
      if (p.startsWith("/libraries/"))
        return route.fulfill({
          contentType: "application/javascript",
          body: await readFile(
            new URL("../../libraries/" + p.slice(11), import.meta.url),
            "utf8",
          ),
        });
      if (p.startsWith("/v1/integrations/")) {
        const method = route.request().method();
        const payload =
          method === "POST" ? route.request().postDataJSON() : null;
        if (payload) submissions.push({ p, payload });
        let data = {};
        if (p.endsWith("/connections")) data = { connections: emptyConnections ? [] : [connection] };
        else if (p.includes("/library"))
          data = { entries: [
            { id: "google-calendar", name: "Google Calendar", service: "google_calendar", aliases: ["gcal"], description: "Your schedule", status: "builtin" },
            { id: "eagleview", name: "EagleView", aliases: ["measurements"], domain: "eagleview.com", status: "guidance", connector: null },
          ] };
        else if (p.includes("/custom-connections/"))
          data = { connectionId: customBuildId };
        else if (p.endsWith("/conversation"))
          data = {
            thread: { id: "connection-thread", subject_id: "connection:setup" },
          };
        else if (p.includes("/credential-requests/"))
          data =
            method === "POST"
              ? { saved: true }
              : {
                  request: {
                    id: "secure_request",
                    name: "Field photos",
                    destination: "https://photos.example",
                    fields: [
                      {
                        key: "token",
                        label: "API key",
                        secret: true,
                        required: true,
                      },
                    ],
                  },
                };
        else if (p.endsWith("/credentials"))
          data = { request: { id: "secure_request" } };
        else if (p.endsWith("/activate"))
          data = {
            connection: {
              ...connection,
              enabledOperations: payload.operations,
            },
          };
        else if (p.endsWith("/preview"))
          data = { sample: { value: [] } };
        else
          data = {
            connection,
            definition,
            automations: [],
            uses: [],
            resources: [],
            runs: [],
            summary: null,
            hasCredentials,
            lastTest,
            conversationKey: "new_built",
          };
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify(data),
        });
      }
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><meta charset="utf-8"><style>html{height:100%}body{height:100dvh;box-sizing:border-box;margin:0;padding:12px;font:14px system-ui;background:#f8fafc}main{height:calc(100dvh - 24px);max-width:1250px;margin:auto}.cs-main>.cs-card{padding:24px;overflow:auto}.cs-pane{display:none}.cs-pane.active{display:block}</style><main class="main" id="tab_company_settings"><div class="cs-wrap"><div class="cs-layout"><div class="cs-main"><div class="cs-card"><section id="csPaneConnections" class="cs-pane active"></section></div></div></div></div></main>',
      });
    });
    await page.goto("http://connections.test");
    await page.evaluate(() => {
      window.__APP = { userOrgId: "org" };
      window.Portal = {};
      window.AssistantAPI = {
        thread: async () => ({
          thread: { id: "connection-thread", subject_id: "connection:setup" },
          messages: [
            {
              id: "message",
              role: "assistant",
              content: "Enter your API key in the secure form below.",
              data: {
                renders: [
                  {
                    type: "connection_credentials",
                    requestId: "secure_request",
                  },
                ],
              },
            },
          ],
        }),
      };
    });
    for (const name of [
      "window-manager/window-manager.js",
      "platform-assistant/platform-assistant.js",
      "apps/settings/connections.js",
    ])
      await page.addScriptTag({ url: "/libraries/" + name });
    // Custom connections (external-connections.md, "Custom connections"): the agentic flow, its player stubbed here.
    await page.evaluate(() => {
      window.opens = [];
      window.said = [];
      window.FirstMateAgenticFlow = { open: (el, o) => { opens.push({ el, o }); return { close() {}, refreshTabs() {} }; } };
      window.PlatformAssistant = window.PlatformAssistant || {};
      window.PlatformAssistant.workspace = window.PlatformAssistant.workspace || (() => {});
    });
    await page.evaluate(async () => {
      window.__connections = await FirstMateConnections.mount(document.querySelector("#csPaneConnections"), {
        orgId: "org",
      });
    });
    const customButton = page.getByRole("button", { name: "Custom", exact: true });
    await customButton.hover();
    assert.ok(await customButton.evaluate(b => { const s=getComputedStyle(b); return s.opacity!=="0" && s.visibility!=="hidden" && s.color!==s.backgroundColor && s.backgroundColor!=="rgb(248, 250, 252)"; }), "primary button must retain contrast on hover");
    assert.equal(await page.getByRole("button", { name: "New", exact: true }).count(), 0);
    await customButton.click();
    await page.waitForFunction(() => opens.length === 1);
    const opened = await page.evaluate(() => ({ flowId: opens[0].o.flowId, key: opens[0].o.subject.connection_key, open: opens[0].o.open, widgets: Object.keys(opens[0].o.widgets), back: opens[0].o.back.label }));
    assert.equal(opened.flowId, "connection_custom");
    assert.match(opened.key, /^new_[0-9a-f]{16}$/);
    assert.deepEqual(opened.widgets, ["connection", "connection_settings"]);
    assert.equal(opened.back, "Connections");
    const layout = await page.evaluate(() => {
      const root = document.querySelector("#csPaneConnections"), flow = opens[0].el;
      return { flowHeight: flow.getBoundingClientRect().height, available: root.clientHeight, pageScroll: document.scrollingElement.scrollTop };
    });
    assert.ok(Math.abs(layout.flowHeight - layout.available) < 2, "the workflow fills the Connections pane");
    assert.equal(layout.pageScroll, 0);
    // The widget before a draft: the examples, none of them CompanyCam; a tap says it to the assistant.
    await page.evaluate(() => {
      const box = document.createElement("div"); box.id = "build"; opens[0].el.append(box);
      window.build = opens[0].o.widgets.connection.mount(box, { say: (t) => said.push(t), render: null });
    });
    await page.locator("#build .icb-example").first().waitFor();
    const examples = await page.locator("#build .icb-example strong").allInnerTexts();
    assert.deepEqual(examples, ["ABC Supply", "SRS Distribution", "EagleView", "Hover", "A financing provider", "Zapier or Make", "Any REST API"]);
    assert.doesNotMatch(await page.locator("#csPaneConnections").innerText(), /company ?cam/i);
    await page.locator("#build .icb-example", { hasText: "EagleView" }).click();
    assert.match((await page.evaluate(() => said))[0], /EagleView/);
    // The agent drafted it and opened the secure form: the widget shows the connection and the form, never the chat.
    customBuildId = "conn_demo";
    await page.evaluate(() => build.refresh({ set: { connection_id: "conn_demo", secure_form: "secure_request" } }));
    await page.locator("#build .icb-head h3", { hasText: "Field photos" }).waitFor();
    assert.match(await page.locator("#build").innerText(), /https:\/\/photos\.example[\s\S]*Not entered[\s\S]*Read projects[\s\S]*Not tested yet/);
    const key = page.locator("#build").getByLabel("API key", { exact: true });
    await key.fill("browser-only-private-token");
    assert.equal(await key.getAttribute("type"), "password");
    await page.locator("#build").getByRole("button", { name: "Save credentials securely" }).click();
    await page.waitForFunction(() => said.length === 2);
    assert.equal((await page.evaluate(() => said))[1], "I entered the credentials in the secure form.");
    assert.ok(!(await page.locator("body").innerText()).includes("browser-only-private-token"));
    assert.equal(submissions.filter((s) => JSON.stringify(s.payload).includes("browser-only-private-token")).length, 1);
    assert.ok(!(await page.evaluate(() => JSON.stringify(said))).includes("browser-only-private-token"));
    // Test runs the first read operation as a preview, and the result is drawn.
    hasCredentials = true;
    lastTest = { operation: "read", ok: true, kind: "list", count: 3, fields: ["id", "name"], at: new Date().toISOString() };
    await page.evaluate(() => build.refresh());
    await page.locator("#build [data-test]").click();
    await page.locator("#build", { hasText: "Read projects worked: 3 records" }).waitFor();
    assert.deepEqual(submissions.find((s) => s.p.endsWith("/preview")).payload, { operation: "read", input: {} });
    // Settings: the connection's own screen, embedded (no way back, no second assistant).
    await page.evaluate(() => {
      const box = document.createElement("div"); box.id = "settings"; box.style.height = "600px"; opens[0].el.append(box);
      opens[0].o.widgets.connection_settings.mount(box, { say: (t) => said.push(t) });
    });
    await page.locator("#settings").getByRole("tab", { name: "Access", exact: true }).click();
    assert.equal(await page.locator("#settings").getByRole("button", { name: "Ask assistant" }).count(), 0);
    assert.equal(await page.locator("#settings [data-operation=read]").isChecked(), true);
    assert.equal(await page.locator("#settings [data-operation=write]").isChecked(), false);
    await page.locator("#settings").getByRole("button", { name: "Save access & enable" }).click();
    assert.deepEqual(submissions.find((s) => s.p.endsWith("/activate")).payload.operations, ["read"]);
    // Back to the list: the connection made here opens in the same conversation.
    await page.evaluate(() => opens[0].o.back.run());
    emptyConnections = false;
    await page.evaluate(() => window.__connections.refresh?.());
    await page.getByRole("button", { name: /Field photos/ }).click();
    await page.waitForFunction(() => opens.length === 2);
    assert.equal(await page.evaluate(() => opens[1].o.subject.connection_key), "new_built");
    // Search: a built-in service by an alias, a guide for a common custom one, and Custom… last.
    await page.evaluate(() => opens[1].o.back.run());
    await page.getByRole("searchbox", { name: "Search connections" }).fill("eagle");
    await page.locator("[data-add]").first().waitFor();
    assert.deepEqual(await page.locator("[data-add] strong").allInnerTexts(), ["EagleView", "Custom…"]);
    await page.locator("[data-add]", { hasText: "EagleView" }).click();
    await page.waitForFunction(() => opens.length === 3);
    const dir = new URL(
      "../../../output/integrations-verification/",
      import.meta.url,
    );
    await mkdir(dir, { recursive: true });
    await page.screenshot({
      path: new URL("connections-desktop.png", dir).pathname.replace(
        /^\/(\w:)/,
        "$1",
      ),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: new URL("connections-mobile.png", dir).pathname.replace(
        /^\/(\w:)/,
        "$1",
      ),
      fullPage: true,
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      "mobile page should not scroll horizontally",
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
