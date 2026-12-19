// New › Appointment (GP-677): in the default New menu wherever the person can book (Scheduling and appointment slots on,
// a permission the booking route takes), and it opens the platform's booking dialog, never a project window. The menu is
// initNewMenu, inline in public/portal/index.php. Run with CHROME_PATH.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { chromium } = createRequire(new URL("../public/v1/package.json", import.meta.url))("playwright-core");
const index = readFileSync(new URL("../public/portal/index.php", import.meta.url), "utf8");
const start = index.indexOf("    (function initNewMenu(){");
const newMenu = index.slice(start, index.indexOf("    })();", start) + 9);

async function withMenu(run, { items = "", mode = "selector", scheduling = true, slots = true, mayBook = true } = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<aside class="sidebar"><div id="newMenuWrap"><button id="btnNewReq"><span>New</span><i></i></button><div id="newMenuPopout"></div></div></aside><button id="mobNewReqBtn"><i></i><span>New</span></button>`);
    await page.evaluate(({ items, mode, scheduling, slots, mayBook }) => {
      window.__APP = { userOrgId: "org_test" };
      window.sidebar = document.querySelector(".sidebar");
      window.closeSidebar = () => {};
      const flags = { platform: { new_button_mode: mode, new_button_items: items, scheduling }, scheduling: { appointment_slots: slots } };
      window.Portal = {
        appFlags: { current: () => flags, value: (group, flag, fallback) => flags[group]?.[flag] ?? fallback },
        util: { hasPerm: () => true, mayUse: (permission) => permission === "manage_schedule|manage_projects" ? mayBook : true },
        ui: { showToast: (...args) => (window.__toasts ||= []).push(args) }
      };
      window.__booked = []; window.__workflows = [];
      window.FirstMateBooking = { open: async (options) => { window.__booked.push(options); } };
      window.addEventListener("fm:new-project-workflow", (event) => window.__workflows.push(event.detail.workflow));
    }, { items, mode, scheduling, slots, mayBook });
    await page.addScriptTag({ content: newMenu });
    await run(page, () => page.locator("#newMenuPopout [data-new-workflow]").evaluateAll((nodes) => nodes.map((node) => node.dataset.newWorkflow)));
  } finally { await browser.close(); }
}

test("the default menu ends with Appointment, and it opens the booking dialog", () => withMenu(async (page, ids) => {
  assert.deepEqual(await ids(), ["project", "contact", "report", "appointment"]);
  await page.evaluate(() => document.getElementById("btnNewReq").click());
  await page.evaluate(() => document.querySelector('[data-new-workflow="appointment"]').click());
  await page.waitForFunction(() => window.__booked.length === 1);
  assert.deepEqual(await page.evaluate(() => [window.__booked, window.__workflows, window.__toasts || []]), [[{ orgId: "org_test" }], [], []]);
}));

test("an organization's own list keeps its order", () => withMenu(async (page, ids) => {
  assert.deepEqual(await ids(), ["report", "project", "contact", "appointment"]);
}, { items: "report,project,contact,appointment" }));

for (const [name, options] of [["Scheduling is off", { scheduling: false }], ["appointment slots are off", { slots: false }], ["the person may not book", { mayBook: false }]]) {
  test(`Appointment is not offered when ${name}`, () => withMenu(async (page, ids) => {
    assert.deepEqual(await ids(), ["project", "contact", "report"]);
  }, options));
}

test("a New button set to Appointment books at once, and is the menu where booking is off", async () => {
  await withMenu(async (page) => {
    await page.evaluate(() => document.getElementById("btnNewReq").click());
    await page.waitForFunction(() => window.__booked.length === 1);
  }, { mode: "appointment" });
  await withMenu(async (page) => {
    await page.evaluate(() => document.getElementById("btnNewReq").click());
    assert.equal(await page.evaluate(() => window.__booked.length), 0);
    assert.ok(await page.evaluate(() => document.getElementById("newMenuWrap").classList.contains("open")));
  }, { mode: "appointment", scheduling: false });
});
