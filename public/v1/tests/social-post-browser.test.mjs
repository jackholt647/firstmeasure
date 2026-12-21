import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { fileURLToPath } from "node:url";
import { assess, postSchema } from "../social/posts.ts";
const file = (name) => fileURLToPath(new URL("../../" + name, import.meta.url));
test("compose with live previews, the agent writes in place, design artwork, check restrictions, share and schedule", async () => {
  const b = await chromium.launch({
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  try {
    const page = await b.newPage({ viewport: { width: 900, height: 700 } });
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
    await page.addStyleTag({ content: "main{height:660px;display:flex;flex-direction:column}" });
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
    const said = (text) => page.locator("[data-result]").filter({ hasText: text }).waitFor();
    // Networks are logos; nothing asks for consent; the button says what will happen.
    assert.equal(await page.locator("[data-consent]").count(), 0);
    assert.equal(await page.getByText("Write with FirstMate").count(), 0);
    await choose("facebook");
    await choose("instagram");
    await page.locator("[data-caption]").fill("Spring roof check");
    await said("Instagram");
    assert.equal(await page.locator("[data-do=deliver]").isDisabled(), true);
    // A preview per chosen network, live with the text.
    await page.locator("[data-preview=facebook]").filter({ hasText: "Spring roof check" }).waitFor();
    // One preview at a time: choosing which to look at does not change where it posts.
    assert.equal(await page.locator("[data-preview]").count(), 1);
    await page.locator("[data-view=instagram]").click();
    await page.locator("[data-preview=instagram]").waitFor();
    assert.equal(await page.locator("[data-channel=facebook]").getAttribute("aria-pressed"), "true");
    await page.locator("[data-view=facebook]").click();
    // The agent writes straight into the post: no suggestion to accept.
    await page.evaluate(() =>
      widget.refresh({ set: { social_caption: "A fresh roof for spring. What would you like to know about a roof replacement?" } }),
    );
    assert.match(await page.locator("textarea").inputValue(), /fresh roof for spring/);
    await page.locator("[data-preview=facebook]").filter({ hasText: "fresh roof" }).waitFor();
    // The same render shown again does not undo what the person typed since.
    await page.locator("[data-caption]").fill("A fresh roof for spring.");
    await page.evaluate(() => widget.refresh({ set: { social_caption: "A fresh roof for spring. What would you like to know about a roof replacement?" } }));
    assert.equal(await page.locator("textarea").inputValue(), "A fresh roof for spring.");
    await page.locator("[data-view=instagram]").click();
    await click("design");
    await page.locator("[data-headline]").fill("A fresh roof for spring");
    await page.locator("[data-brand]").fill("RIDGE ROOFING");
    await click("attach");
    await page.locator("[data-preview=instagram] .md img").waitFor();
    await page.waitForFunction(() => !document.querySelector("[data-do=deliver]").disabled);
    assert.match(await page.locator("[data-do=deliver]").innerText(), /Schedule reminder/);
    await click("save");
    await page.getByText("Saved", { exact: true }).waitFor();
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/post.png" });
    await page.setViewportSize({ width: 375, height: 812 });
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/phone.png" });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator("[data-remove]").click({ force: true });
    await said("Instagram");
    await choose("instagram");
    await page.waitForFunction(() => !document.querySelector("[data-do=deliver]").disabled);
    // When is one dropdown: Now, or a day and time.
    await click("when");
    await click("now");
    assert.ok(await page.locator("[data-when-menu]").isHidden());
    assert.match(await page.locator("[data-do=when]").innerText(), /Now/);
    assert.match(await page.locator("[data-do=deliver]").innerText(), /Share/);
    await click("deliver");
    assert.match(await page.evaluate(() => window.shared), /fresh roof/);
    // Later: a past time cannot be scheduled; a future one sets a reminder.
    const when = async (value) =>
      page.locator("[data-when]").evaluate((el, v) => {
        el.value = v;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, value);
    await click("when");
    await when("2001-01-01T09:00");
    await click("when-done");
    assert.doesNotMatch(await page.locator("[data-do=when]").innerText(), /Now/);
    assert.ok(await page.locator("[data-do=deliver]").isDisabled());
    await when(new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10) + "T09:00");
    await click("deliver");
    await said(/Reminder set for/);
    const scheduled = await page.evaluate(() => calls.filter((c) => c.action.endsWith("schedule")));
    assert.equal(scheduled.length, 1);
    assert.ok(Date.parse(scheduled[0].p.start_at) > Date.now());
    assert.ok(scheduled[0].p.time_zone);
    assert.deepEqual(errors, []);
  } finally {
    await b.close();
  }
});
