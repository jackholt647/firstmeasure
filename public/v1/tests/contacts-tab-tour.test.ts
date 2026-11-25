import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// GP-233: the first time someone opens My Contacts, a short tour (`contacts.tab_tutorial`, config library) says that
// customers, leads and suppliers are all contacts and shows the contact-type filter. It replays from the tab's question.
const dir = await mkdtemp(path.join(os.tmpdir(), "contacts-tab-tour-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const TOUR = "contacts.tab_tutorial", TAB = "portal.contacts";
const source = await readFile(new URL("../../libraries/apps/contacts/app.js", import.meta.url), "utf8") + await readFile(new URL("../../libraries/apps/contacts/contact-types.js", import.meta.url), "utf8");

test("the My Contacts tour is valid library data on the tab's own controls, and replays from the tab's questions", async () => {
  const service = await import("../guided-experiences/service.js"), { experience, tabFaqs } = await import("../guided-experiences/registry.js"), { experienceSchema } = await import("../guided-experiences/contracts.js");
  service.ensureGuidedDefinitions();
  const tour = experience(TOUR)!;
  assert.ok(tour, `${TOUR} is registered`);
  assert.equal(experienceSchema.safeParse(tour).success, true);
  assert.deepEqual([tour.kind, tour.scope, tour.replayable, tour.tab], ["overlay", "person", true, TAB]);
  assert.deepEqual(tour.eligibility.capabilities, ["platform.contacts"], "only where My Contacts is on");
  assert.deepEqual(tour.triggers.map((trigger: any) => [trigger.kind, trigger.tab, trigger.once]), [["tab_opened", TAB, true]], "the first time the tab opens");
  const steps = tour.steps as any[];
  assert.deepEqual([steps[0].id, steps[0].targets, steps.at(-1)!.id], ["intro", [], "outro"]);
  assert.match(steps[0].body.text, /Customers, leads, suppliers/, "it starts by saying they are all contacts");
  for (const step of steps) {
    for (const field of ["title", "body"]) {
      assert.match(step[field].key, /^gx_ct_[a-z0-9_]+$/, `${step.id} ${field} uses a gx_ key`);
      assert.ok(step[field].text.length <= 160, `${step.id} ${field} is short`);
    }
    // Targets are controls My Contacts draws.
    for (const selector of step.targets) {
      const hook = /^\[(data-[\w-]+)(?:="([\w-]+)")?\]$/.exec(selector);
      assert.ok(hook, `${step.id}: ${selector} is a data hook`);
      const [, attribute = "", value] = hook!;
      assert.ok(source.includes(attribute) && (!value || source.includes(`TYPE_LIST = '${value}'`)), `${step.id}: ${selector} is drawn by My Contacts`);
    }
  }
  assert.ok(steps.some((step) => step.targets.includes('[data-contact-type-filter="contacts"]')), "it shows the contact-type filter");
  // GP-256: "Untick to hide" is about the filter's ticks, so its step points at the open menu, and My Contacts opens the
  // menu for a step that does (fm:guides:step from the overlay runtime).
  const counts = steps.find((step) => step.id === "counts");
  assert.equal(counts?.targets[0], "[data-contact-type-menu]", "Untick to hide shows the menu open");
  assert.match(source, /addEventListener\('fm:guides:step', onGuideStep\)/, "My Contacts opens the menu for that step");
  const runtime = await readFile(new URL("../../libraries/guided-experiences/guided-experiences.js", import.meta.url), "utf8");
  assert.match(runtime, /new CustomEvent\('fm:guides:step'/, "the overlay runtime says which step it is about to show");
  assert.ok(tabFaqs(TAB)!.questions.some((question) => question.action === "play" && question.experience === TOUR), "the tab's questions replay it");
});
