// The New button as the person's time clock (GP-565): the portal's New menu (portal/index.php, initNewMenu) hands its
// button to libraries/time-clock-button when the experience option new_button_time_clock and Today's time clock are
// both on. Clock in; Clock out with the shift's time ticking and, always in view under it, a thinner Take a break (Back
// from break while on one): no menu, and nothing on the phone's top bar (GP-566). It clocks through CrewAPI.me.clock,
// the same path as Today's card, and follows fm:crew:time-updated.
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
      window.closeSidebar = () => { window.__drawerClosed = true; };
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
        if (window.__hold) await window.__hold;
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
const bubble = (page) => page.locator("#newMenuWrap > .tcb-break");

test("crew clock in, take a break, come back and clock out from the New button", async () => {
  await withPortal(async (page) => {
    await page.waitForFunction(() => document.getElementById("btnNewReq").disabled === false);
    assert.equal(await page.locator("#newMenuWrap").evaluate((node) => node.hidden), false, "the clock shows for someone who starts nothing new");
    assert.equal(await page.locator("#btnNewReq").getAttribute("data-new-button-mode"), "clock");
    assert.equal((await face(page)).trim(), "Clock in");
    // GP-566: the left column is the only place to clock in; the phone's top bar has no clock button.
    assert.equal(await page.locator("#mobNewReqBtn").evaluate((node) => node.hidden), true, "not on the phone's bar");
    assert.equal(await bubble(page).count(), 0, "no break before clocking in");

    await page.locator("#btnNewReq").click();
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "in");
    assert.deepEqual((await page.evaluate(() => window.__actions)).map((entry) => entry.action), ["clock_in"], "Clock in clocks in at once");
    assert.ok((await page.evaluate(() => window.__actions[0])).timezone, "with the time zone, as Today does");
    assert.match(await face(page), /Clock out\s*1:02:05/);
    await page.evaluate(() => window.__tick());
    assert.match(await page.locator("#btnNewReq .tcb-time").innerText(), /^1:02:0\d$/, "the time ticks");
    assert.equal(await page.locator("#mobNewReqBtn").evaluate((node) => node.hidden), true, "still not on the phone's bar");

    // Clocked in, Take a break is always in view under Clock out: no menu.
    assert.equal(await page.locator("#newMenuPopout [data-time-clock-action]").count(), 0, "no menu");
    assert.equal(await bubble(page).getAttribute("data-time-clock-action"), "break_start");
    assert.equal((await bubble(page).innerText()).trim(), "Take a break");
    await bubble(page).click();
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "break");
    assert.equal(await page.locator("#newMenuWrap").evaluate((node) => node.classList.contains("open")), false);
    assert.match(await face(page), /Clock out\s*1:02:05/);
    assert.equal((await bubble(page).innerText()).trim(), "Back from break");
    await page.evaluate(() => window.__tick());
    assert.match(await face(page), /1:02:05/, "a break does not count");
    await bubble(page).click();
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "in");
    // Clock out is the button's own: one press.
    await page.locator("#btnNewReq").click();
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "out");
    await page.waitForFunction(() => !document.querySelector("#newMenuWrap > .tcb-break"), null, { timeout: 2000 }); // the break goes with the shift
    assert.equal((await face(page)).trim(), "Clock in");
    assert.deepEqual((await page.evaluate(() => window.__actions)).map((entry) => entry.action), ["clock_in", "break_start", "break_end", "clock_out"]);
    assert.equal(await page.evaluate(() => window.__toasts?.at(-1)?.title), "Clocked out");
    assert.ok(await page.evaluate(() => window.__ticks.filter((entry) => entry.ms === 1000).every((entry) => entry.stopped)), "nothing ticks once clocked out");
  });
});

test("a press shows its new state at once and leaves the drawer open (GP-566)", async () => {
  await withPortal(async (page) => {
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "in");
    await page.evaluate(() => { window.__hold = new Promise((resolve) => { window.__release = resolve; }); });
    await page.locator("#newMenuWrap > .tcb-break").click();
    // The server has not answered yet: the button already says the break started, and nothing is dimmed.
    assert.equal(await page.locator("#newMenuWrap").getAttribute("data-time-clock-state"), "break");
    assert.equal((await page.locator("#newMenuWrap > .tcb-break").innerText()).trim(), "Back from break");
    assert.equal(await page.locator("#btnNewReq").evaluate((node) => node.disabled), false);
    await page.locator("#newMenuWrap > .tcb-break").click();
    assert.equal(await page.evaluate(() => window.__actions.length), 0, "a second press waits for the first answer");
    await page.evaluate(() => window.__release());
    await page.waitForFunction(() => window.__actions.length === 1 && !document.getElementById("btnNewReq").hasAttribute("aria-busy"));
    assert.equal(await page.locator("#newMenuWrap").getAttribute("data-time-clock-state"), "break");
    await page.evaluate(() => { window.__hold = null; });
    await page.locator("#btnNewReq").click();
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "out");
    await page.waitForFunction(() => !document.querySelector("#newMenuWrap > .tcb-break"));
    assert.equal(await page.evaluate(() => window.__drawerClosed || false), false, "the drawer stays open; the person closes it");
  }, { shift: { active: true, current_shift: { status: "active", on_break: false, worked_seconds: 600 } } });
});

test("a refused press puts the button back", async () => {
  await withPortal(async (page) => {
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "in");
    await page.evaluate(() => { window.CrewAPI.me.timeAction = async () => { throw new Error("Shift already on break"); }; });
    await page.locator("#newMenuWrap > .tcb-break").click();
    await page.waitForFunction(() => window.__toasts?.length === 1);
    await page.waitForFunction(() => document.getElementById("newMenuWrap").dataset.timeClockState === "in");
  }, { shift: { active: true, current_shift: { status: "active", on_break: false, worked_seconds: 600 } } });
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
  // GP-566: the phone's top bar never shows the clock.
  assert.doesNotMatch(index, /has-time-clock|pressMobile/);
});
