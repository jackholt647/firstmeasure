import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// GP-132: the Stats header is one row (the assistant as an icon, the views dropdown, the period, the view's pen), and
// a first-run tour (`stats.tab_tutorial`, config library) walks it on a computer and a phone alike.
const dir = await mkdtemp(path.join(os.tmpdir(), "stats-tab-tour-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const TOUR = "stats.tab_tutorial", TAB = "portal.stats", ORG = "org_stats_tour";
const source = await readFile(new URL("../../libraries/apps/stats/app.js", import.meta.url), "utf8");
const person = (userId: string, capabilities: Record<string, boolean> | null) => ({ orgId: ORG, userId, role: "member", permissions: { view_projects: true }, branchId: "default", organization: { data: {} }, ...(capabilities ? { capabilities: { effectiveByKey: capabilities } } : {}) }) as any;

test("the Stats header is one row: the assistant as an icon on its conversation's side, views dropdown, period, pen", () => {
  const top = source.slice(source.indexOf('<div class="st-top">'), source.indexOf('<div class="st-body">'));
  // GP-316: the conversation is on the left, so the button that opens and closes it is too.
  const order = ['data-st="chat-toggle"', 'data-st="views"', 'data-st="range"', 'data-st="edit-view"'].map((hook) => top.indexOf(hook));
  assert.ok(order.every((at) => at > 0), "every control is in the header");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "in that order");
  const toggle = top.slice(top.indexOf('data-st="chat-toggle"'), top.indexOf("</button>", top.indexOf('data-st="chat-toggle"')));
  assert.match(toggle, /aria-label=/, "the assistant button is named for screen readers");
  assert.doesNotMatch(toggle.replace(/<i [^>]*><\/i>/g, "").replace(/^[^>]*>/, ""), /\S/, "and shows only its icon");
  assert.equal(source.includes("st-view-pill"), false, "no row of view pills");
  // The dropdown lists the views, adds one from a preset or blank, and replays the tour.
  for (const hook of ['data-st="view-pick"', 'data-st="views-menu"', "data-view=", "data-preset=", 'data-st="add-view"', 'data-st="tour"']) assert.ok(source.includes(hook), `${hook} is drawn`);
  assert.match(source, new RegExp(`STATS_TOUR = '${TOUR.replace(".", "\\.")}'`));
});

test("the Stats tour is valid library data on the tab's own hooks, and replays from the views list", async () => {
  const service = await import("../guided-experiences/service.js"), { experience, tabFaqs } = await import("../guided-experiences/registry.js"), { experienceSchema } = await import("../guided-experiences/contracts.js");
  service.ensureGuidedDefinitions();
  const tour = experience(TOUR)!;
  assert.ok(tour, `${TOUR} is registered`);
  assert.equal(experienceSchema.safeParse(tour).success, true);
  assert.deepEqual([tour.kind, tour.scope, tour.replayable, tour.tab], ["overlay", "person", true, TAB]);
  assert.deepEqual(tour.eligibility.capabilities, ["apps.stats"]);
  assert.deepEqual(tour.triggers.map((trigger: any) => [trigger.kind, trigger.tab, trigger.once]), [["tab_opened", TAB, true]]);
  const steps = tour.steps as any[];
  assert.deepEqual(steps.map((step) => step.id), ["intro", "views", "period", "pen", "tray", "toggle", "try"]);
  assert.deepEqual(steps[0].targets, []);
  for (const step of steps) {
    for (const field of ["title", "body"]) {
      assert.match(step[field].key, /^gx_st_[a-z0-9_]+$/, `${step.id} ${field} uses a gx_ key`);
      assert.ok(step[field].text.length <= 160, `${step.id} ${field} is short`);
    }
    // Targets are data-st hooks the app draws on a computer and a phone alike.
    for (const selector of step.targets) {
      const hook = /^\[data-st="([\w-]+)"\]$/.exec(selector)?.[1];
      assert.ok(hook, `${step.id}: ${selector} is a data-st hook`);
      assert.ok(source.includes(`data-st="${hook}"`) || source.includes(`.dataset.st = '${hook}'`), `${step.id}: ${selector} is drawn by stats/app.js`);
    }
  }
  assert.match(steps.find((step) => step.id === "views").body.text, /preset/);
  // GP-191: the assistant tray, what it does and how it opens and closes, then a last step that waits for a question.
  assert.deepEqual(steps.find((step) => step.id === "tray").targets, ['[data-st="chat"]']);
  assert.match(steps.find((step) => step.id === "tray").body.text, /assistant/i);
  assert.match(steps.find((step) => step.id === "toggle").body.text, /opens and closes/);
  const last = steps.at(-1);
  assert.deepEqual([last.id, last.advance, last.targets[0]], ["try", "click", '[data-st="chat-send"]'], "Try it out ends when the person sends a question");
  assert.ok(steps.some((step) => /Show me around Stats/.test(step.body.text)), "a step names the dropdown's replay");
  assert.ok(source.includes("Show me around Stats"));
  // GP-316: no "Show me the stats tutorial again" chip above the assistant's composer; its own suggestions are there.
  assert.equal(tabFaqs(TAB)?.questions.some((question) => question.action === "play") ?? false, false);
});

test("the Stats assistant is the core assistant in the standard workspace, laid out as the calculations editor", () => {
  // GP-311: the conversation on the left, the dashboard on the right; open until closed, and opened for the tour.
  assert.match(source, /PlatformAssistant\.workspace\(body, \{ side: 'left'/);
  assert.match(source, /localStorage\.getItem\('fm_stats_chat'\) !== '0'/);
  assert.match(source, /'fm:guides:playing'/);
  assert.equal(/class="st-msg[ "]|\.st-msg\{|st-composer textarea\{/.test(source), false, "no chat look of its own");
  // GP-316: one white surface told apart only by room (no grey behind the dashboard, no line under the header).
  const css = (selector: string) => new RegExp(`\\${selector}\\{([^}]*)\\}`).exec(source)?.[1] || "";
  assert.match(css(".st-shell"), /background:#fff;/);
  assert.doesNotMatch(css(".st-top"), /border-bottom/);
  assert.doesNotMatch(source, /#f5f7fa/);
  // The opening is typed in with its pop, and the last message's suggestions sit just above the composer.
  const mount = source.slice(source.indexOf("workspace.mount({"), source.indexOf("loadContext:", source.indexOf("workspace.mount({")));
  assert.match(mount, /intro: true/);
  assert.ok(source.includes(".st-ws .fma-msgs > .fma-replies:not(.fma-upload + .fma-replies){margin-top:auto;}"));
  // Charts are drawn for the card's width, about CHART_HEIGHT tall, so a view fits without scrolling.
  assert.match(source, /height = chartHeight\(chartWidth\)/);
  assert.match(source, /new ResizeObserver\(/);
});

test("a fresh organization's people get the Stats tour where Stats is on, and not where it is off", async () => {
  const s = await import("../platform/storage.js");
  await s.createOrganization({ id: ORG, name: "Stats tour" });
  await enableExpandedPlatformFixture(ORG, { "apps.stats": true });
  const service = await import("../guided-experiences/service.js");
  const listed = await service.availableExperiences(person("fresh", null), { tab: TAB });
  const tour = listed.experiences.find((item) => item.id === TOUR);
  assert.ok(tour, "offered on a fresh organization");
  assert.equal(tour!.progress, null);
  const off = await service.availableExperiences(person("off", { "apps.stats": false }), { tab: TAB });
  assert.equal(off.experiences.some((item) => item.id === TOUR), false, "not offered without apps.stats");
});
