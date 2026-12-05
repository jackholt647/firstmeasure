// The New button as the person's time clock (GP-565): the portal's New menu (portal/index.php, initNewMenu) hands its
// button to libraries/time-clock-button when the experience option new_button_time_clock and Today's time clock are
// both on. Clock in; Clock out with the shift's time ticking and Take a break in its menu; Back from break with Clock
// out in its menu. It clocks through CrewAPI.me.clock, the same path as Today's card, and follows fm:crew:time-updated.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { chromium } = createRequire(new URL("../public/v1/package.json", import.meta.url))("playwright-core");

const publicRoot = new URL("../public/", import.meta.url);
const read = (file) => readFileSync(new URL(file, publicRoot), "utf8");
const index = read("portal/index.php");
const start = index.indexOf("    (function initNewMenu(){");
const newMenu = index.slice(start, index.indexOf("    })();", start) + 9);

async function withPortal(run, { option = true, timeClock = true, shift = null } = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<aside class="sidebar"><div class="new-menu-wrap" id="newMenuWrap"><button class="btn-primary" id="btnNewReq"><span>New</span><i class="fas fa-plus-circle sidebar-new-full-icon"></i><i class="fas fa-plus sidebar-new-mini-icon"></i></button><div class="new-menu-popout" id="newMenuPopout"></div></div></aside><div class="mobile-topbar topbar-enabled"><button class="mob-new-req" id="mobNewReqBtn"><i class="fas fa-plus"></i><span>New</span></button></div>`);
    await page.evaluate(({ option, timeClock, shift }) => {
      window.__APP = { userOrgId: "org_test" };
      window.sidebar = document.querySelector(".sidebar");
      window.closeSidebar = () => {};
      // Seen, so every() runs; ticks are driven by the test through __tick.
      window.__ticks = [];
      window.PlatformAttention = { every: (ms, fn) => { const entry = { ms, fn, stopped: false }; window.__ticks.push(entry); return { stop() { entry.stopped = true; }, now() { fn(); } }; } };
      window.__tick = () => window.__ticks.filter((entry) => !entry.stopped && entry.ms === 1000).forEach((entry) => entry.fn());
      window.Portal = {
        appExperience: { options: { new_button_time_clock: option } },
        currentUser: {
          // A crew member works only with their assigned projects: New is hidden for them, the clock is not.
          accessProfile: { access_role_ids: ["crew_member"] },
          permissions: { "crew.projects.view": true },
          appEntitlements: [{ id: "portal.crew_overview", allowed: true, option_values: { time_clock: timeClock } }]
        },
        util: { hasPerm: (key) => !!window.Portal.currentUser.permissions[key] },
        ui: { showToast: (title, message, ok) => (window.__toasts ||= []).push({ title, message, ok }) }
      };
      window.__shift = shift;
      window.__actions = [];
    }, { option, timeClock, shift });
    await page.addScriptTag({ content: read("libraries/crew-api/crew-api.js") });
    await page.evaluate(() => {
      const view = (state, worked) => state === "out" ? { active: false, current_shift: null } : { active: true, current_shift: { status: "active", on_break: state === "break", worked_seconds: worked } };
      window.CrewAPI.me.timeClock = async () => ({ ok: true, time_clock: window.__shift || view("out") });
      window.CrewAPI.me.timeAction = async (orgId, action, payload) => {
        window.__actions.push({ orgId, action, timezone: payload.metadata.timezone, location: payload.metadata.location?.status || "" });
        const next = { clock_in: "in", break_start: "break", break_end: "in", clock_out: "out" }[action];
        const result = { ok: true, action, ...view(next, 3725), shift: { worked_seconds: 3725 } };
        window.__shift = view(next, 3725);
        return result;
      };
    });
    await page.addScriptTag({ content: read("libraries/time-clock-button/time-clock-button.js") });
    await page.addScriptTag({ content: newMenu });
    await page.waitForFunction(() => document.getElementById("btnNewReq").dataset.newButtonMode !== undefined);
    await run(page);
  } finally {
    await browser.close();
  }
}

const face = (page) => page.locator("#btnNewReq > span").innerText();
const menuItems = (page) => page.locator("#newMenuPopout [data-time-clock-action]").evaluateAll((nodes) => nodes.map((node) => node.dataset.timeClockAction));

test("crew clock in, take a break, come back and clock out from the New button", async () => {
  await withPortal(async (page) => {
    await page.waitForFunction(() => document.getElementById("btnNewReq").disabled === false);
    assert.equal(await page.locator("#newMenuWrap").evaluate((node) => node.hidden), false, "the clock shows for someone who starts nothing new");
    assert.equal(await page.locator("#btnNewReq").getAttribute("data-new-button-mode"), "clock");
    assert.equal((await face(page)).trim(), "Clock in");
    assert.equal(await page.locator("#mobNewReqBtn").evaluate((node) => node.hidden), false, "and on the phone's bar");
    assert.ok(await page.locator(".mobile-topbar").evaluate((node) => node.classList.contains("has-time-clock")));

    await page.locator("#btnNewReq").click();
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "in");
    assert.deepEqual((await page.evaluate(() => window.__actions)).map((entry) => entry.action), ["clock_in"], "Clock in clocks in at once");
    assert.ok((await page.evaluate(() => window.__actions[0])).timezone, "with the time zone, as Today does");
    assert.match(await face(page), /Clock out\s*1:02:05/);
    await page.evaluate(() => window.__tick());
    assert.match(await page.locator("#btnNewReq .tcb-time").innerText(), /^1:02:0\d$/, "the time ticks");
    assert.equal(await page.locator("#mobNewReqBtn span").innerText(), await page.locator("#btnNewReq .tcb-time").innerText(), "the phone's bar shows the time");

    // Clocked in, pressing opens the menu: Clock out first, Take a break.
    await page.locator("#btnNewReq").click();
    assert.ok(await page.locator("#newMenuWrap").evaluate((node) => node.classList.contains("open")));
    assert.deepEqual(await menuItems(page), ["clock_out", "break_start"]);
    await page.locator('[data-time-clock-action="break_start"]').click();
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "break");
    assert.match(await face(page), /Back from break\s*1:02:05/);
    await page.evaluate(() => window.__tick());
    assert.match(await face(page), /1:02:05/, "a break does not count");
    await page.locator("#btnNewReq").click();
    assert.deepEqual(await menuItems(page), ["break_end", "clock_out"]);
    await page.locator('[data-time-clock-action="clock_out"]').click();
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "out");
    assert.equal((await face(page)).trim(), "Clock in");
    assert.deepEqual((await page.evaluate(() => window.__actions)).map((entry) => entry.action), ["clock_in", "break_start", "clock_out"]);
    assert.equal(await page.evaluate(() => window.__toasts?.at(-1)?.title), "Clocked out");
    assert.ok(await page.evaluate(() => window.__ticks.filter((entry) => entry.ms === 1000).every((entry) => entry.stopped)), "nothing ticks once clocked out");
  });
});

test("an open shift shows at once, and clocking from Today moves the button", async () => {
  await withPortal(async (page) => {
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "in");
    assert.match(await face(page), /Clock out\s*0:10:00/);
    await page.evaluate(() => window.CrewAPI.me.clock("org_test", "break_start", { source: "today" }));
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "break");
  }, { shift: { active: true, current_shift: { status: "active", on_break: false, worked_seconds: 600 } } });
});

test("without the option, or with the time clock off, the button stays New", async () => {
  for (const options of [{ option: false }, { timeClock: false }]) {
    await withPortal(async (page) => {
      assert.notEqual(await page.locator("#btnNewReq").getAttribute("data-new-button-mode"), "clock");
      // A crew member who does not clock in starts nothing new: no button at all, as before.
      assert.equal(await page.locator("#newMenuWrap").evaluate((node) => node.hidden), true);
      assert.equal(await page.evaluate(() => window.__actions.length), 0);
    }, options);
  }
});

test("the clock shows even where project-request hides New for people who may not order reports", () => {
  // project-request/app.js sets btnNewReq's inline display to none without order_reports; the crew have none.
  assert.match(index, /\.new-menu-wrap\.is-time-clock #btnNewReq\{display:flex!important\}/);
  assert.match(index, /html\[data-fm-assigned-only="true"\] \.new-menu-wrap:not\(\.is-time-clock\)\{display:none!important\}/);
  assert.match(index, /<script src="\.\.\/libraries\/time-clock-button\/time-clock-button\.js\?v=/);
});
