import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// The project tab tours beside Materials (docs/architecture/guided-experiences.md): Photos, Docs, Customer Portal and
// Finance.
// Each is valid data, plays the first time its tab opens where the tab is available, and can be replayed from the
// agent's "Show me the tutorial again" question on that tab. The Reports tour is off for now (removed from the library
// on Nov 2; library revision 1 of reports.tab_tutorial brings it back).
const dir = await mkdtemp(path.join(os.tmpdir(), "guided-tab-tours-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

// `sources`: the files that draw the tab, where every target's hooks must be found.
/** What draws both tabs: the one gallery, its photos and the slot its buttons come from. */
const GALLERY = ["libraries/view-kinds/photo-gallery.js", "libraries/view-kinds/photos.js", "libraries/app-runtime/app-slots.js"];
const TOURS = [
  { id: "photos.tab_tutorial", tab: "project.photos", capability: "platform.project_photos", sources: ["libraries/apps/photos/project.js", ...GALLERY] },
  { id: "customer_portal.tab_tutorial", tab: "project.customer_portal", capability: "platform.customer_portal", sources: ["libraries/apps/customer-portal/project.js"] },
  { id: "docs.tab_tutorial", tab: "project.docs", capability: "platform.documents", sources: ["libraries/apps/docs/project.js", ...GALLERY] },
  { id: "money.tab_tutorial", tab: "project.money", capability: "platform.money", sources: ["libraries/apps/finance/app.js", "libraries/apps/finance/list.js", "libraries/apps/finance/profit.js"] }
];
/** A step's selectors: its targets, or its cases' targets. */
const selectorsOf = (step: any): string[] => [...(step.targets ?? []), ...(step.cases ?? []).flatMap((entry: any) => entry.targets)];
// Every tab tour ends on the project window's Agent button (GP-43): the tray rail's on a computer, the footer's on a
// phone. project-trays.js draws both.
const AGENT_BUTTON = ".fm-project-tray-tabs [data-tray=agent]";
const ORG = "org_tab_tours";
const ALL_ON = Object.fromEntries(TOURS.map((tour) => [tour.capability, true]));
const person = (userId: string, capabilities: Record<string, boolean> | null, extra: Record<string, unknown> = {}) => ({ orgId: ORG, userId, role: "member", permissions: { view_projects: true }, branchId: "default", organization: { data: {} }, ...(capabilities ? { capabilities: { effectiveByKey: capabilities } } : {}), ...extra }) as any;

test("each tab tour registers, validates, and words every step with a gx_ key", async () => {
  const service = await import("../guided-experiences/service.js"), { experience, listExperiences, tabFaqs } = await import("../guided-experiences/registry.js"), { experienceSchema } = await import("../guided-experiences/contracts.js");
  service.ensureGuidedDefinitions();
  service.ensureGuidedDefinitions(); // registering again is a no-op, never a "registered twice"
  const texts = new Map<string, string>();
  for (const definition of listExperiences()) for (const step of definition.steps as any[]) for (const field of ["title", "body", "subtitle"]) if (step[field]) texts.set(step[field].key, texts.get(step[field].key) ?? step[field].text);
  for (const entry of TOURS) {
    const tour = experience(entry.id)!;
    assert.ok(tour, `${entry.id} is registered`);
    assert.equal(experienceSchema.safeParse(tour).success, true, `${entry.id} is valid`);
    assert.equal(tour.kind, "overlay");
    assert.equal(tour.scope, "person");
    assert.equal(tour.replayable, true);
    assert.equal(tour.tab, entry.tab);
    assert.deepEqual(tour.eligibility.capabilities, [entry.capability], "shown only where the tab is available");
    assert.equal(JSON.stringify(tour).includes("configuration"), false, "no configuration id is checked");
    assert.deepEqual(tour.triggers.map((trigger: any) => [trigger.kind, trigger.tab, trigger.once, trigger.when]), [["tab_opened", entry.tab, true, undefined]], "plays the first time the tab opens");
    const steps = tour.steps as any[];
    assert.match(tour.title.key, /^gx_/);
    for (const step of steps) {
      for (const field of ["title", "body"]) {
        assert.match(step[field].key, /^gx_[a-z0-9_]+$/, `${entry.id}/${step.id} ${field} uses a gx_ key`);
        assert.ok(step[field].text.length > 0 && step[field].text.length <= 160, `${entry.id}/${step.id} ${field} is short`);
        assert.equal(texts.get(step[field].key), step[field].text, `${step[field].key} means one text everywhere`);
      }
    }
    assert.equal(steps[0].id, "intro");
    // The intro is a centred welcome, or (Photos, GP-279) the tab's own button: "This is the ... tab".
    const tabButton = `#rProjectViewerTabs [data-tab=${entry.tab.replace(/^project\./, "")}]`;
    assert.ok(steps[0].targets.length === 0 || (steps[0].targets.length === 1 && steps[0].targets[0] === tabButton), `${entry.id} intro is centred or points at its tab`);
    assert.equal(steps.at(-1).id, "outro");
    assert.match(steps.at(-1).body.text, /Show me the tutorial again/);
    assert.deepEqual([steps.at(-1).targets, steps.at(-1).placement], [[AGENT_BUTTON], "auto"], `${entry.id} ends on the agent button it tells you to ask`);
    const middle = steps.slice(1, -1);
    assert.ok(middle.length >= 2 && middle.length <= 6, `${entry.id} has 2 to 6 steps on real controls, has ${middle.length}`);
    for (const step of middle) assert.ok(selectorsOf(step).length > 0, `${entry.id}/${step.id} points at a control`);
    // The replay chip sits beside the tab's existing questions (registered in materials.ts), whichever registers first.
    const faqs = tabFaqs(entry.tab)!;
    assert.ok(faqs.questions.some((question) => question.action === "play" && question.experience === entry.id), `${entry.tab} offers the replay`);
    assert.ok(faqs.questions.filter((question) => question.action === "ask").length >= 2, `${entry.tab} keeps its questions`);
    assert.ok(faqs.questions.length <= 8);
  }
  // Docs: reports land there, and New makes proposals, contracts, change orders, invoices and work orders.
  const docs = experience("docs.tab_tutorial")!.steps as any[];
  assert.deepEqual(docs.map((step) => step.id), ["intro", "reports", "shown", "upload", "new", "outro"]);
  assert.match(docs.find((step) => step.id === "reports").body.text, /measurement report/);
  assert.match(docs.find((step) => step.id === "new").body.text, /proposal/);
  assert.equal(experience("documents.tab_tutorial"), null, "one Docs tour, under the tab's own name");
  // Photos is basic: upload or take photos, search them, and open one. The cover photo has no step of its own (GP-42).
  // The search step says the search finds what is in a photo, not only its tags (GP-267, platform/media_descriptions.ts).
  const photoSteps = experience("photos.tab_tutorial")!.steps as any[];
  assert.deepEqual(photoSteps.map((step) => step.id), ["intro", "camera", "upload", "search", "open", "outro"]);
  // It carries on from the window tour (GP-279): no welcome, it names the tab itself, then the bottom camera button
  // (project-trays.js, GP-259), which the player skips where the bar has none (a desktop).
  assert.deepEqual([photoSteps[0].title.text, photoSteps[0].targets], ["This is the Photos tab", ["#rProjectViewerTabs [data-tab=photos]"]]);
  assert.deepEqual(photoSteps[1].targets, [".fm-project-tray-tabs[data-placement=footer] [data-tray-camera]"]);
  const photoSearch = photoSteps.find((step) => step.id === "search");
  assert.deepEqual(photoSearch.targets, ["#rPhotoFeedMount .vkg-find"]);
  assert.match(photoSearch.body.text, /what's in a photo/);
  assert.match(photoSearch.body.text, /AI-powered/);
  // Financials (GP-750): what the job makes, its list, New, then payment setup: a step only for someone who may set
  // payments up, on New only while they are not set up, whose button starts the payments setup.
  const money = experience("money.tab_tutorial")!.steps as any[];
  assert.deepEqual(money.map((step) => step.id), ["intro", "profit", "list", "new", "payments", "outro"]);
  const payments = money.find((step) => step.id === "payments");
  assert.deepEqual(payments.action, { setup: "platform.money", label: { key: "gx_fnt_payments_action", text: "Set up payments" } });
  assert.deepEqual(payments.eligibility.permissions, ["manage_company_settings"], "only for those who may set payments up");
  assert.deepEqual(selectorsOf(payments), ["[data-finance-act=new][data-payments=off]"], "New, while payments are not set up");
  assert.deepEqual((experience("materials.tab_tutorial")!.steps as any[]).at(-1).targets, [AGENT_BUTTON], "the Operations tour ends on the agent button too");
  assert.equal(experience("reports.tab_tutorial"), null, "no Reports tour for now");
  assert.equal(tabFaqs("project.measurements")!.questions.some((question) => question.action === "play"), false, "and no replay question for it");
});

test("every tour target names hooks the tab's own source draws", async () => {
  const service = await import("../guided-experiences/service.js"), { experience } = await import("../guided-experiences/registry.js");
  service.ensureGuidedDefinitions();
  const read = async (files: string[]) => (await Promise.all(files.map((file) => readFile(new URL(`../../${file}`, import.meta.url), "utf8")))).join("\n");
  const trays = ["libraries/project-trays/project-trays.js"];
  // The project window's tab bar: a tour may point at its own tab's button there ("This is the Photos tab", GP-279).
  const tabBar = ["libraries/apps/project-request/app.js", "portal/scripts/project_viewer.js"];
  for (const entry of TOURS) {
    const source = await read(entry.sources), traySource = await read(trays), tabBarSource = await read(tabBar);
    for (const step of experience(entry.id)!.steps as any[]) for (const selector of selectorsOf(step)) {
      // The agent and camera buttons are the project window's bottom bar, not the tab's.
      const onTabBar = selector.startsWith("#rProjectViewerTabs ");
      if (onTabBar) assert.equal(selector, `#rProjectViewerTabs [data-tab=${entry.tab.replace(/^project\./, "")}]`, `${entry.id}/${step.id} points only at its own tab`);
      const [drawn, files] = selector.startsWith(".fm-project-tray-tabs") ? [traySource, trays] : onTabBar ? [tabBarSource, tabBar] : [source, entry.sources];
      const hooks = [...selector.matchAll(/#([\w-]+)|\[([\w-]+)(?:="?([^"\]]+)"?)?\]|\.([\w-]+)/g)].map(([, id, attr, value, cls]) => id ? [`id="${id}"`] : attr ? [attr, ...(value && !onTabBar && (attr === "data-tab" || attr === "data-tray") ? [new RegExp(`id:\\s*'${value}'`)] : [])] : [cls]).flat();
      for (const hook of hooks) assert.ok(typeof hook === "string" ? drawn.includes(hook) : hook!.test(drawn), `${entry.id}/${step.id}: ${hook} (from ${selector}) is drawn by ${files.join(", ")}`);
    }
  }
});

test("each tab's questions are one library entry, checked for the limit, unique ids and the experiences they play", async () => {
  const { registerAllLibraryKinds } = await import("../config-library/kinds/index.js"), { checkEntry } = await import("../config-library/writes.js"), { libraryEntries } = await import("../config-library/library.js");
  registerAllLibraryKinds();
  const t = (key: string, text: string) => ({ key, text });
  assert.deepEqual(libraryEntries("guided_tab_faqs").map((entry) => entry.id), ["portal.canvassing", "portal.channels", "portal.contacts", "portal.crm", "portal.equipment", "portal.financials", "portal.financials.in", "portal.financials.in.overdue", "portal.financials.in.payouts", "portal.financials.in.to_invoice", "portal.financials.jobs", "portal.financials.out", "portal.financials.out.receipts", "portal.financials.overview", "portal.photos_feed", "portal.scheduling", "project.checklists", "project.customer_portal", "project.docs", "project.map", "project.materials", "project.measurements", "project.money", "project.money.receipts", "project.photos"]);
  const ask = (i: number) => ({ id: `q.n${i}`, text: t(`gx_test_q_${i}`, "More") });
  assert.deepEqual(checkEntry("guided_tab_faqs", "test.tab", { tab: "test.tab", questions: [ask(1)] }, null).errors, []);
  assert.match(checkEntry("guided_tab_faqs", "test.tab", { tab: "test.tab", questions: [ask(1), ask(1)] }, null).errors.join(" "), /same id/);
  assert.match(checkEntry("guided_tab_faqs", "test.tab", { tab: "test.tab", questions: Array.from({ length: 9 }, (_, i) => ask(i)) }, null).errors.join(" "), /8/);
  assert.match(checkEntry("guided_tab_faqs", "test.tab", { tab: "other.tab", questions: [ask(1)] }, null).errors.join(" "), /not the entry's id/);
  assert.match(checkEntry("guided_tab_faqs", "test.tab", { tab: "test.tab", questions: [{ id: "q.play", text: t("gx_test_q_play", "Again"), action: "play", experience: "no.such_tour" }] }, null).errors.join(" "), /not an experience/);
});

test("a fresh organization's people get each tour on first view where the tab is on, and not where it is off", async () => {
  const s = await import("../platform/storage.js");
  await s.createOrganization({ id: ORG, name: "Tab tours" });
  await enableExpandedPlatformFixture(ORG, ALL_ON);
  const service = await import("../guided-experiences/service.js");
  for (const entry of TOURS) {
    // Capabilities as the organization resolves them (no per-request override).
    const listed = await service.availableExperiences(person("fresh", null), { tab: entry.tab, projectId: "p1" });
    const tour = listed.experiences.find((item) => item.id === entry.id);
    assert.ok(tour, `${entry.id} is offered on a fresh organization`);
    assert.equal(tour!.progress, null, "never seen");
    assert.deepEqual(tour!.triggers.map((trigger: any) => trigger.kind), ["tab_opened"], "armed for the first view");
    assert.ok(listed.faqs!.questions.some((question) => question.action === "play" && question.experience === entry.id), "the replay chip is offered");
    // Where the tab is off, there is no tour and no replay chip.
    const off = await service.availableExperiences(person("off", { ...ALL_ON, [entry.capability]: false }), { tab: entry.tab });
    assert.equal(off.experiences.some((item) => item.id === entry.id), false, `${entry.id} is not offered without ${entry.capability}`);
    assert.equal(off.faqs?.questions.some((question) => question.experience === entry.id) ?? false, false, "no replay chip without the tour");
  }
});

// Steps on features an organization can switch off, and the capability each names (step eligibility, checked on the
// server). `a|b` is either.
const GATED = [
  { tour: "customer_portal.tab_tutorial", tab: "project.customer_portal", step: "options", capability: "scheduling.customer_rescheduling|customer_portal.guest_links" },
  { tour: "customer_portal.tab_tutorial", tab: "project.customer_portal", step: "media", capability: "platform.customer_portal_media" }
];

test("a step on a feature that can be switched off names a registered capability", async () => {
  const service = await import("../guided-experiences/service.js"), { experience } = await import("../guided-experiences/registry.js"), { capabilityDefinition } = await import("../platform/capabilities.js");
  service.ensureGuidedDefinitions();
  for (const entry of TOURS) for (const step of experience(entry.id)!.steps as any[]) {
    const gate = GATED.find((item) => item.tour === entry.id && item.step === step.id);
    assert.deepEqual(step.eligibility?.capabilities ?? [], gate ? [gate.capability] : [], `${entry.id}/${step.id} eligibility`);
    for (const key of (gate?.capability || "").split("|").filter(Boolean)) assert.ok(capabilityDefinition(key), `${key} is a registered capability`);
  }
});

test("a tour is served without a step whose feature is off, and with it when it is on", async () => {
  const service = await import("../guided-experiences/service.js");
  const stepsFor = async (userId: string, tour: string, tab: string, capabilities: Record<string, boolean>) => {
    const listed = await service.availableExperiences(person(userId, capabilities), { tab, projectId: "p1" });
    return listed.experiences.find((item) => item.id === tour)!.steps.map((step: any) => step.id);
  };
  const everyGate = Object.fromEntries(GATED.flatMap((gate) => gate.capability.split("|")).map((key) => [key, true]));
  for (const gate of GATED) {
    const off = { ...ALL_ON, ...everyGate, ...Object.fromEntries(gate.capability.split("|").map((key) => [key, false])) };
    assert.equal((await stepsFor("gate_off", gate.tour, gate.tab, off)).includes(gate.step), false, `${gate.tour}/${gate.step} is not sent without ${gate.capability}`);
    assert.ok((await stepsFor("gate_on", gate.tour, gate.tab, { ...ALL_ON, ...everyGate })).includes(gate.step), `${gate.tour}/${gate.step} is sent with ${gate.capability}`);
    for (const key of gate.capability.split("|")) {
      const one = { ...off, [key]: true };
      assert.ok((await stepsFor("gate_one", gate.tour, gate.tab, one)).includes(gate.step), `${gate.tour}/${gate.step} is sent with ${key} alone`);
    }
  }
});

test("finishing a tour disarms its first-view trigger; the replay chip still plays it", async () => {
  const service = await import("../guided-experiences/service.js");
  const ann = person("ann", ALL_ON);
  for (const entry of TOURS) {
    await service.recordGuidedEvent(ann, entry.id, { type: "start" });
    await service.recordGuidedEvent(ann, entry.id, { type: "complete", step_id: "outro" });
    const listed = await service.availableExperiences(ann, { tab: entry.tab });
    const tour = listed.experiences.find((item) => item.id === entry.id)!;
    assert.equal(tour.progress!.status, "completed");
    assert.deepEqual(tour.triggers, [], "it does not play again on its own");
    assert.ok(listed.faqs!.questions.some((question) => question.action === "play" && question.experience === entry.id), "the replay stays offered");
    assert.equal((await service.recordGuidedEvent(ann, entry.id, { type: "replay" })).progress!.status, "started");
  }
});
