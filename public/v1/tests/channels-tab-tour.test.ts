import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// GP-190: a short first-run tour of the Channels portal tab (`channels.tab_tutorial`, config library): what Channels is
// for, a channel for every project in the left column, creating a channel, direct messages, and tagging with @. Its
// targets are data-ch-* hooks channels-ui.js draws.
const dir = await mkdtemp(path.join(os.tmpdir(), "channels-tab-tour-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const TOUR = "channels.tab_tutorial", TAB = "portal.channels", ORG = "org_channels_tour";
const source = await readFile(new URL("../../libraries/channels-ui/channels-ui.js", import.meta.url), "utf8");
const app = await readFile(new URL("../../libraries/apps/channels/app.js", import.meta.url), "utf8");
const person = (userId: string, capabilities: Record<string, boolean> | null) => ({ orgId: ORG, userId, role: "member", permissions: { view_projects: true }, branchId: "default", organization: { data: {} }, ...(capabilities ? { capabilities: { effectiveByKey: capabilities } } : {}) }) as any;
const selectorsOf = (step: any): string[] => [...(step.targets ?? []), ...(step.cases ?? []).flatMap((entry: any) => entry.targets)];

test("channels-ui draws the tour's hooks: the left column, each section and its + button by group, the composer", () => {
  for (const hook of ["sidebar.dataset.chSidebar", "composer.dataset.chComposer", "section.dataset.chSection = group.key", "addBtn.dataset.chAdd = group.key"]) assert.ok(source.includes(hook), `${hook} is set`);
  for (const key of ["channels", "dms", "projects"]) assert.ok(source.includes(`key: '${key}'`), `the ${key} group exists`);
  assert.match(app, /mode: 'full'/, "the Channels tab is the full workspace, with its left column");
});

test("the Channels tour is valid library data on the tab's own hooks", async () => {
  const service = await import("../guided-experiences/service.js"), { experience, tabFaqs } = await import("../guided-experiences/registry.js"), { experienceSchema } = await import("../guided-experiences/contracts.js");
  service.ensureGuidedDefinitions();
  const tour = experience(TOUR)!;
  assert.ok(tour, `${TOUR} is registered`);
  assert.equal(experienceSchema.safeParse(tour).success, true);
  assert.deepEqual([tour.kind, tour.scope, tour.replayable, tour.tab], ["overlay", "person", true, TAB]);
  assert.deepEqual(tour.eligibility.capabilities, ["apps.channels"]);
  assert.deepEqual(tour.triggers.map((trigger: any) => [trigger.kind, trigger.tab, trigger.once]), [["tab_opened", TAB, true]]);
  const steps = tour.steps as any[];
  assert.deepEqual(steps.map((step) => step.id), ["intro", "projects", "create", "dms", "composer", "outro"]);
  assert.deepEqual([steps[0].targets, steps[0].placement, steps.at(-1).targets, steps.at(-1).placement], [[], "center", [], "center"]);
  for (const step of steps) {
    const copies = [step.title, step.body, ...(step.cases ?? []).flatMap((entry: any) => [entry.title, entry.body])].filter(Boolean);
    for (const copy of copies) {
      assert.match(copy.key, /^gx_ch_[a-z0-9_]+$/, `${step.id} uses a gx_ch_ key`);
      assert.ok(copy.text.length > 0 && copy.text.length <= 160, `${step.id}: ${copy.key} is short`);
    }
    // Every hook a target names is one channels-ui.js draws.
    for (const selector of selectorsOf(step)) for (const [, attr, value, cls] of selector.matchAll(/\[data-ch-([\w-]+)(?:="([^"]+)")?\]|\.([\w-]+)/g)) {
      if (cls) { assert.ok(source.includes(cls), `${step.id}: .${cls} is drawn`); continue; }
      const prop = "ch" + attr!.replace(/(^|-)(\w)/g, (_, __, c: string) => c.toUpperCase());
      assert.ok(source.includes(`dataset.${prop}`), `${step.id}: data-ch-${attr} is drawn`);
      if (value) assert.ok(source.includes(`key: '${value}'`), `${step.id}: ${value} is a sidebar group`);
    }
  }
  // The first page says what Channels is for: projects, direct messages and tagging people.
  assert.match(steps[0].body.text, /internal/);
  for (const word of [/project/, /direct message/, /tag/]) assert.match(steps[0].body.text, word);
  // Every project has a channel in the left column: on the Project messages section, or the column before there is one.
  const projects = steps.find((step) => step.id === "projects");
  assert.deepEqual(projects.cases.map((entry: any) => entry.targets), [['[data-ch-section="projects"]'], ["[data-ch-sidebar]"]]);
  assert.match(projects.body.text, /left column/);
  assert.deepEqual(steps.find((step) => step.id === "create").targets, ['[data-ch-add="channels"]']);
  // Direct messages can be switched off: the step is not sent where they are.
  const dms = steps.find((step) => step.id === "dms");
  assert.deepEqual([dms.targets, dms.eligibility.capabilities], [['[data-ch-add="dms"]'], ["channels.dms"]]);
  // The composer is under the column on a phone's channel list: skip it there rather than point under the list.
  assert.match(steps.find((step) => step.id === "composer").targets[0], /:not\(\.fm-ch--mobile-list\) \[data-ch-composer\]/);
  assert.ok(source.includes("fm-ch--mobile-list"));
  assert.ok(tabFaqs(TAB)!.questions.some((question) => question.action === "play" && question.experience === TOUR), "the tab's questions replay it");
});

test("a fresh organization's people get the Channels tour where Channels is on, and not where it is off", async () => {
  const s = await import("../platform/storage.js");
  await s.createOrganization({ id: ORG, name: "Channels tour" });
  await enableExpandedPlatformFixture(ORG, { "apps.channels": true, "channels.dms": true });
  const service = await import("../guided-experiences/service.js");
  const listed = await service.availableExperiences(person("fresh", null), { tab: TAB });
  const tour = listed.experiences.find((item) => item.id === TOUR);
  assert.ok(tour, "offered on a fresh organization");
  assert.equal(tour!.progress, null);
  assert.ok(tour!.steps.some((step: any) => step.id === "dms"));
  const noDms = await service.availableExperiences(person("no_dms", { "apps.channels": true, "channels.dms": false }), { tab: TAB });
  assert.equal(noDms.experiences.find((item) => item.id === TOUR)!.steps.some((step: any) => step.id === "dms"), false, "no direct messages step without channels.dms");
  const off = await service.availableExperiences(person("off", { "apps.channels": false }), { tab: TAB });
  assert.equal(off.experiences.some((item) => item.id === TOUR), false, "not offered without apps.channels");
});
