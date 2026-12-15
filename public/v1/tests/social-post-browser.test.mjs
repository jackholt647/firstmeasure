import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { fileURLToPath } from "node:url";
import { assess, postSchema } from "../social/posts.ts";
const file = (name) => fileURLToPath(new URL("../../" + name, import.meta.url));
test("compose, accept suggestions, design artwork, check restrictions, share and schedule", async () => {
  const b = await chromium.launch({
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  try {
    const page = await b.newPage({ viewport: { width: 840, height: 1040 } });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("https://portal.test/", (r) => r.fulfill({ contentType: "text/html", body: "<main></main>" }));
    await page.goto("https://portal.test/");
    await page.addStyleTag({ path: file("portal/theme.css") });
    await page.addStyleTag({
      content: "body{background:var(--fm-surface);font:14px Arial;margin:14px;--primary:#ca3434;--on-primary:white;}",
    });
    await page.exposeFunction("assess", (p) =>
      assess(
        postSchema.parse(p),
        p.media_ids.map((id) => ({ id, type: "image/jpeg", name: "roof.jpg" })),
      ),
    );
    await page.evaluate(() => {
      window.FirstMateAgenticFlow = {
        registerSource(_name, source) {
          window.source = source;
        },
      };
      window.__APP = { userId: "me" };
      window.calls = [];
      window.files = {};
      window.PlatformAPI = {
        publication: {
          invoke: async (o, action, t, p, k) => {
            calls.push({ action, p, k });
            if (action.endsWith("draft.read"))
              return { value: { post: { text: "", title: "", channels: [], media_ids: [] }, revision: 0 } };
            if (action.endsWith("draft.save")) return { value: { revision: 1 } };
            if (action.endsWith("schedule")) return { value: { event_id: "event" } };
            const checks = await window.assess(p);
            return {
              value: {
                checks,
                assets: p.media_ids.map((id) => ({ id, name: "roof.jpg", type: "image/jpeg" })),
                ready: p.channels.length > 0 && checks.every((c) => !p.channels.includes(c.channel) || !c.issues.length),
              },
            };
          },
        },
        media: {
          upload: async (o, f, opt) => {
            if (opt.ownerId !== "me" || opt.slot !== "social_post") throw Error("owner");
            const id = crypto.randomUUID();
            files[id] = URL.createObjectURL(f);
            return { media: { id } };
          },
          fileUrl: (o, id) => files[id],
        },
      };
      navigator.share = async (data) => {
        window.shared = data.text;
      };
    });
    await page.addScriptTag({ path: file("libraries/flows/agentic-social-post.js") });
    await page.evaluate(() => {
      window.widget = source.mount(document.querySelector("main"), {
        conversation: {},
        orgId: "demo",
        flow: { id: "post" },
        widget: { id: "post" },
        say: (m) => (window.said = m),
      });
    });
    const click = (id) => page.locator("[data-do=" + id + "]").click();
    const choose = (k) => page.locator("[data-channel=" + k + "]").click();
    const wait = (text) => page.locator("[data-summary]").filter({ hasText: text }).waitFor();
    await choose("facebook");
    await choose("instagram");
    await page.locator("[data-account=facebook]").fill("Ridge Roofing");
    await page.locator("[data-caption]").fill("Spring roof check");
    await wait("Add a photo");
    assert.equal(await page.locator("[data-do=deliver]").isDisabled(), true);
    await click("write");
    assert.match(await page.evaluate(() => window.said), /Spring roof/);
    await page.evaluate(() =>
      widget.refresh({
        set: { social_caption: "A fresh roof for spring. What would you like to know about a roof replacement?" },
      }),
    );
    assert.equal(await page.locator("textarea").inputValue(), "Spring roof check");
    await click("accept");
    await click("design");
    await page.locator("[data-headline]").fill("A fresh roof for spring");
    await page.locator("[data-brand]").fill("RIDGE ROOFING");
    await click("attach");
    await wait("Facebook · Instagram");
    await click("save");
    await page.getByText("Saved", { exact: true }).waitFor();
    await click("preview");
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/post.png", fullPage: true });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => (document.documentElement.dataset.fmTheme = "dark"));
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/phone.png", fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator("[data-remove]").click();
    await wait("Add a photo");
    await choose("instagram");
    await wait("Facebook");
    await click("now");
    await page.locator("[data-consent]").check();
    await click("deliver");
    assert.match(await page.evaluate(() => window.shared), /fresh roof/);
    await click("schedule");
    assert.ok(await page.locator("[data-do=deliver]").isDisabled());
    await page.locator("[data-consent]").check();
    await click("deliver");
    await page.getByText(/Reminder scheduled for/).waitFor();
    assert.equal(await page.evaluate(() => calls.filter((c) => c.action.endsWith("schedule")).length), 1);
    assert.deepEqual(errors, []);
  } finally {
    await b.close();
  }
});
