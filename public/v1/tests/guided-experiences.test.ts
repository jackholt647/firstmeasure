import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// The guided-experience engine (guided-experiences/*, docs/architecture/guided-experiences.md).
const dir = await mkdtemp(path.join(os.tmpdir(), "guided-experiences-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_guided";
const person = (userId: string, extra: Record<string, unknown> = {}) => ({ orgId: ORG, userId, role: "owner", permissions: { "*": true }, branchId: "default", organization: { data: { address: { state: "TX" } } }, capabilities: { effectiveByKey: { "platform.materials": true } }, ...extra }) as any;
const t = (key: string, text: string) => ({ key, text });
const context = (org: string, extra: Record<string, unknown> = {}) => ({ organization: { id: org, region: "south", state: "TX", timezone: "", size: { users: 3, tier: "small" }, industry: "", capabilities: {}, flags: { assistant: true }, ...extra }, person: { id: "u", role: "owner", permissions: {} }, surface: { tab: "", project_id: "" } }) as any;

const TOUR = {
  id: "test.tour", version: 1, kind: "overlay", scope: "person", replayable: true, title: t("gx_test_title", "Tour"),
  triggers: [{ kind: "tab_opened", tab: "project.photos" }, { kind: "manual" }],
  variants: [{ id: "a", weight: 1 }, { id: "b", weight: 1 }],
  steps: [
    { id: "one", title: t("gx_test_1", "One"), body: t("gx_test_1b", "First"), targets: ["#one"] },
    { id: "two", title: t("gx_test_2", "Two"), body: t("gx_test_2b", "Second"), targets: ["#two"], next: { branches: [{ when: { "selections.skip_three": "yes" }, to: "four" }] } },
    { id: "three", title: t("gx_test_3", "Three"), body: t("gx_test_3b", "Third"), targets: [] },
    { id: "four", title: t("gx_test_4", "Four"), body: t("gx_test_4b", "Fourth"), targets: [] }
  ]
};

test("definitions are checked when registered", async () => {
  const { experienceSchema } = await import("../guided-experiences/contracts.js");
  assert.equal(experienceSchema.safeParse(TOUR).success, true);
  const bad = (patch: Record<string, unknown>, pattern: RegExp) => { const result = experienceSchema.safeParse({ ...TOUR, ...patch }); assert.equal(result.success, false); assert.match(JSON.stringify(result.error!.issues), pattern); };
  bad({ steps: [{ ...TOUR.steps[0], next: "nowhere" }] }, /not a step/);
  bad({ variants: [{ id: "a", weight: 0 }] }, /weight above 0/);
  bad({ variants: [{ id: "a", weight: 1, steps: ["missing"] }] }, /not a step/);
  bad({ kind: "agentic" }, /does not suit/);
  bad({ eligibility: { when: { field: "organization.size.users", operator: "greater_than", value: "lots" } } }, /must be a number/);
  bad({ title: { key: "not-a-key", text: "x" } }, /key/);
  // A step with cases (FM-363) names its targets only in them, and each case points somewhere.
  const cases = [{ targets: ["#a"] }, { targets: ["#b"], body: t("gx_test_1c", "Other") }];
  assert.equal(experienceSchema.safeParse({ ...TOUR, steps: [{ ...TOUR.steps[0], targets: [], cases }] }).success, true);
  bad({ steps: [{ ...TOUR.steps[0], cases }] }, /targets and cases/);
  bad({ steps: [{ ...TOUR.steps[0], targets: [], cases: [{ targets: [] }] }] }, /too_small|at least/i);
});

test("an agentic tutorial (GP-326) has a tour's steps, may swap with the overlay per variant and offers no action", async () => {
  const { experienceSchema, isTourKind } = await import("../guided-experiences/contracts.js");
  const tutorial = { ...TOUR, kind: "agentic_tutorial" };
  assert.equal(experienceSchema.safeParse(tutorial).success, true);
  assert.equal(isTourKind("agentic_tutorial"), true);
  assert.equal(isTourKind("agentic"), false);
  assert.equal(experienceSchema.safeParse({ ...tutorial, variants: [{ id: "a", weight: 1, kind: "overlay" }] }).success, true, "a variant may play it as the overlay");
  const bad = (patch: Record<string, unknown>, pattern: RegExp) => { const result = experienceSchema.safeParse({ ...tutorial, ...patch }); assert.equal(result.success, false); assert.match(JSON.stringify(result.error!.issues), pattern); };
  bad({ variants: [{ id: "a", weight: 1, kind: "modal" }] }, /cannot turn/);
  bad({ requires: ["company.type"] }, /cannot require/);
  bad({ steps: [{ ...TOUR.steps[0], action: { event: "skip_script", label: t("gx_test_act", "Skip") } }] }, /no action/);
});

test("a step or a branch may go to $finish: the setup finishes there, with no step after (GP-275)", async () => {
  const { experienceSchema } = await import("../guided-experiences/contracts.js"), service = await import("../guided-experiences/service.js");
  const steps = TOUR.steps.map((step) => ({ ...step, next: undefined })) as any[];
  steps[0].next = { branches: [{ when: { "selections.pick": "two" }, to: "two" }, { when: { "selections.pick": "none" }, to: "$finish" }], otherwise: "$finish" };
  steps[1].next = "$finish";
  const tour = experienceSchema.parse({ ...TOUR, steps });
  const variant = tour.variants[0]!;
  assert.equal(service.nextStep(tour, variant, "one", { pick: "two" }), "two");
  assert.equal(service.nextStep(tour, variant, "one", { pick: "none" }), null, "a branch to $finish ends it");
  assert.equal(service.nextStep(tour, variant, "one", { pick: "other" }), null, "so does otherwise");
  assert.equal(service.nextStep(tour, variant, "two", {}), null, "and a fixed next");
  assert.equal(service.nextStep(tour, variant, "three", {}), "four", "a step without next still goes on in order");
  assert.equal(experienceSchema.safeParse({ ...TOUR, steps: [{ ...TOUR.steps[0], next: "$elsewhere" }] }).success, false, "$finish is the only target that is not a step");
});

test("the chooser is deterministic, splits by weight, filters by conditions and keeps a remembered variant", async () => {
  const { experienceSchema } = await import("../guided-experiences/contracts.js"), { bucketOf, chooseVariant, regionForState } = await import("../guided-experiences/chooser.js");
  const tour = experienceSchema.parse(TOUR);
  assert.equal(bucketOf("organization:x", "e", "v1"), bucketOf("organization:x", "e", "v1"));
  assert.notEqual(bucketOf("organization:x", "e", "v1"), bucketOf("organization:x", "e", "v2"), "a new salt reshuffles");
  const counts: Record<string, number> = { a: 0, b: 0 };
  for (let i = 0; i < 2000; i++) {
    const first = chooseVariant(tour, { ...context(`org_${i}`), person: { id: `p${i}`, role: "", permissions: {} } })!;
    const again = chooseVariant(tour, { ...context(`org_${i}`), person: { id: `p${i}`, role: "", permissions: {} } })!;
    assert.equal(first.variant.id, again.variant.id);
    assert.ok(first.bucket >= 0 && first.bucket < 1);
    counts[first.variant.id]!++;
  }
  assert.ok(Math.abs(counts.a! - 1000) < 120, `an even split, got ${JSON.stringify(counts)}`);
  const weighted = experienceSchema.parse({ ...TOUR, variants: [{ id: "a", weight: 3 }, { id: "b", weight: 1 }, { id: "c", weight: 0 }] });
  const shares: Record<string, number> = { a: 0, b: 0, c: 0 };
  for (let i = 0; i < 2000; i++) shares[chooseVariant(weighted, { ...context("org"), person: { id: `p${i}`, role: "", permissions: {} } })!.variant.id]!++;
  assert.equal(shares.c, 0, "weight 0 is never chosen");
  assert.ok(shares.a! > 1350 && shares.a! < 1650, `three to one, got ${JSON.stringify(shares)}`);
  const conditional = experienceSchema.parse({ ...TOUR, variants: [{ id: "assistant", weight: 1, when: { field: "organization.flags.assistant", operator: "equals", value: true } }, { id: "plain", weight: 1, when: { field: "organization.flags.assistant", operator: "not_equals", value: true } }] });
  assert.equal(chooseVariant(conditional, context("o"))!.variant.id, "assistant");
  assert.equal(chooseVariant(conditional, context("o", { flags: { assistant: false } }))!.variant.id, "plain");
  assert.equal(chooseVariant(tour, context("o"), "b")!.variant.id, "b", "a remembered variant stays");
  assert.equal(chooseVariant(conditional, context("o", { flags: { assistant: false } }), "assistant")!.variant.id, "plain", "unless it no longer suits");
  assert.equal(regionForState("ny"), "northeast");
  assert.equal(regionForState(""), "national");
});

test("progress: exposure once, step navigation and branches, skip, dismiss, replay and trigger once", async () => {
  const s = await import("../platform/storage.js");
  await s.createOrganization({ id: ORG, name: "Guided" });
  await enableExpandedPlatformFixture(ORG, { "platform.materials": true });
  const { registerExperienceForTests: registerExperience } = await import("../guided-experiences/registry.js");
  const service = await import("../guided-experiences/service.js");
  registerExperience(TOUR as any);
  registerExperience({ ...TOUR, id: "test.once", replayable: false } as any);
  const ann = person("ann");

  const first = await service.recordGuidedEvent(ann, "test.tour", { type: "exposure" });
  assert.equal(first.recorded, true);
  assert.equal((await service.recordGuidedEvent(ann, "test.tour", { type: "exposure" })).recorded, false, "an exposure counts once per unit");
  await service.recordGuidedEvent(ann, "test.tour", { type: "start" });
  const viewed = await service.recordGuidedEvent(ann, "test.tour", { type: "step_view", step_id: "two", selections: { skip_three: "yes" } });
  assert.equal(viewed.progress!.step_id, "two");
  const done = await service.recordGuidedEvent(ann, "test.tour", { type: "step_done", step_id: "two" }) as any;
  assert.equal(done.next_step, "four", "a branch over the selections so far picks the next step");
  await service.recordGuidedEvent(ann, "test.tour", { type: "step_view", step_id: "two", selections: { skip_three: "no" } });
  assert.equal((await service.recordGuidedEvent(ann, "test.tour", { type: "step_done", step_id: "two" }) as any).next_step, "three");
  assert.equal((await service.recordGuidedEvent(ann, "test.tour", { type: "step_skip", step_id: "three" })).progress!.step_id, "three");
  await assert.rejects(() => service.recordGuidedEvent(ann, "test.tour", { type: "step_view", step_id: "nope" }), /not part of this experience/);
  await assert.rejects(() => service.recordGuidedEvent(ann, "test.tour", { type: "step_view", step_id: "one", selections: { html: "<b>" } }), /plain values/);

  // Progress belongs to the person: Bob has not seen the tour.
  const bob = person("bob");
  const listed = (await service.availableExperiences(bob, { tab: "project.photos" })).experiences.find((entry) => entry.id === "test.tour")!;
  assert.equal(listed.progress, null);
  assert.ok(listed.triggers.some((trigger: any) => trigger.kind === "tab_opened"));

  const finished = await service.recordGuidedEvent(ann, "test.tour", { type: "complete", step_id: "four" });
  assert.equal(finished.progress!.status, "completed");
  const after = (await service.availableExperiences(ann, {})).experiences.find((entry) => entry.id === "test.tour")!;
  assert.equal(after.progress!.status, "completed", "a replayable experience stays listed");
  assert.deepEqual(after.triggers.map((trigger: any) => trigger.kind), ["manual"], "a once trigger is disarmed after it finished");
  assert.equal((await service.recordGuidedEvent(ann, "test.tour", { type: "replay" })).progress!.status, "started", "a replay restarts it");

  await service.recordGuidedEvent(ann, "test.once", { type: "dismiss", step_id: "one" });
  assert.equal((await service.availableExperiences(ann, {})).experiences.some((entry) => entry.id === "test.once"), false, "a dismissed, non-replayable experience does not come back");
  const { listEvents } = await import("../guided-experiences/store.js");
  const types = (await listEvents(ORG, "test.tour")).map((event) => event.type);
  for (const type of ["exposure", "start", "step_view", "step_done", "step_skip", "complete", "replay"]) assert.ok(types.includes(type), `${type} is recorded for analysis`);
  assert.ok((await listEvents(ORG, "test.tour")).every((event) => ["a", "b"].includes(event.variant_id)), "every event carries its variant");
});

test("a setup's place inside a step is kept with progress and handed back while it is started (GP-203)", async () => {
  const { registerExperienceForTests: registerExperience } = await import("../guided-experiences/registry.js");
  const service = await import("../guided-experiences/service.js");
  const { listEvents } = await import("../guided-experiences/store.js");
  registerExperience({ ...TOUR, id: "test.place" } as any);
  const cy = person("cy");
  const listed = async () => (await service.availableExperiences(cy, {})).experiences.find((entry) => entry.id === "test.place")!;
  await service.recordGuidedEvent(cy, "test.place", { type: "start" });
  await service.recordGuidedEvent(cy, "test.place", { type: "step_view", step_id: "two", selections: { skip_three: "no" }, place: null });
  const events = (await listEvents(ORG, "test.place")).length;
  const saved = await service.recordGuidedEvent(cy, "test.place", { type: "place", step_id: "two", place: { page: "intro:phone", phone: "explain" } });
  assert.equal(saved.recorded, false, "a page change is progress, not an event");
  assert.equal((await listEvents(ORG, "test.place")).length, events);
  let progress = (await listed()).progress as any;
  assert.deepEqual(progress.place, { page: "intro:phone", phone: "explain", step: "two" }, "the place names its step");
  assert.deepEqual(progress.data, { skip_three: "no" }, "the place is never part of the selections");
  await service.recordGuidedEvent(cy, "test.place", { type: "step_view", step_id: "two", selections: { skip_three: "yes" } });
  await service.recordGuidedEvent(cy, "test.place", { type: "start" });
  progress = (await listed()).progress as any;
  assert.equal(progress.place?.page, "intro:phone", "selections and a reopened setup keep the place");
  assert.equal(progress.data.skip_three, "yes");
  await assert.rejects(() => service.recordGuidedEvent(cy, "test.place", { type: "place", step_id: "two", place: { page: "<b>" } }), /plain values/);
  await assert.rejects(() => service.recordGuidedEvent(cy, "test.place", { type: "place", step_id: "two", place: { page: "x".repeat(5000) } }), /4 KB/);
  await assert.rejects(() => service.recordGuidedEvent(cy, "test.place", { type: "place", step_id: "nope", place: { page: "a" } }), /not part of this experience/);
  await service.recordGuidedEvent(cy, "test.place", { type: "step_view", step_id: "three", place: null });
  assert.equal(((await listed()).progress as any).place, undefined, "a new step starts with no place");
  await service.recordGuidedEvent(cy, "test.place", { type: "place", step_id: "three", place: { page: "b" } });
  await service.recordGuidedEvent(cy, "test.place", { type: "complete", step_id: "four" });
  assert.equal(((await listed()).progress as any).place, undefined, "a finished setup has no place");
  await service.recordGuidedEvent(cy, "test.place", { type: "replay" });
  assert.equal(((await listed()).progress as any).place, undefined, "and a replay starts without one");
});

test("a tour paused at a step for another surface carries on from it, once (GP-204)", async () => {
  const { registerExperienceForTests: registerExperience } = await import("../guided-experiences/registry.js");
  const service = await import("../guided-experiences/service.js");
  const { listEvents } = await import("../guided-experiences/store.js");
  registerExperience({ ...TOUR, id: "test.paused" } as any);
  const di = person("di");
  const listed = async () => (await service.availableExperiences(di, {})).experiences.find((entry) => entry.id === "test.paused")!;
  await service.recordGuidedEvent(di, "test.paused", { type: "start" });
  await service.recordGuidedEvent(di, "test.paused", { type: "step_view", step_id: "two" });
  const paused = await service.recordGuidedEvent(di, "test.paused", { type: "pause", step_id: "two", properties: { reason: "surface" } });
  assert.equal(paused.recorded, true, "a pause is an event, for analysis");
  assert.ok((await listEvents(ORG, "test.paused")).some((event) => event.type === "pause" && event.step_id === "two"));
  let entry = await listed();
  assert.equal(entry.progress!.status, "started", "a paused tour is still to do");
  assert.deepEqual((entry.progress as any).place, { step: "two", paused: true }, "it carries on from the step it was on");
  assert.ok(entry.triggers.some((trigger: any) => trigger.kind === "tab_opened"), "its triggers still play it");
  // Carried on: the next start uses the place up, so a later stop on a tab change starts it from the top again.
  await service.recordGuidedEvent(di, "test.paused", { type: "start" });
  entry = await listed();
  assert.equal((entry.progress as any).place, undefined);
  await assert.rejects(() => service.recordGuidedEvent(di, "test.paused", { type: "pause" }), /names the step/);
  await assert.rejects(() => service.recordGuidedEvent(di, "test.paused", { type: "pause", step_id: "nope" }), /not part of this experience/);
  registerExperience({ id: "test.setup_pause", version: 1, kind: "modal", scope: "organization", title: t("gx_test_sp", "Setup"), variants: [{ id: "a", weight: 1 }],
    steps: [{ id: "only", widget: "choice", title: t("gx_test_sp1", "Only") }] } as any);
  await assert.rejects(() => service.recordGuidedEvent(di, "test.setup_pause", { type: "pause", step_id: "only" }), /Only a tour/);
});

test("the historical pricebook setup remains manually replayable and Operations owns first-use", async () => {
  const service = await import("../guided-experiences/service.js"), { experience, tabFaqs } = await import("../guided-experiences/registry.js");
  service.ensureGuidedDefinitions();
  const setup = experience("materials.pricebook_setup.roofing")!, tour = experience("materials.tab_tutorial")!;
  assert.equal(setup.kind, "agentic");
  assert.deepEqual(setup.completion.then, [{ handoff: "assistant_tray" }, { resume: true }, { play: "materials.tab_tutorial" }]);
  assert.equal(tour.replayable, true);
  assert.ok(tabFaqs("project.materials")!.questions.some((question) => question.action === "play" && question.experience === "materials.tab_tutorial"));
  const owner = person("owner");
  const listed = await service.availableExperiences(owner, { tab: "project.materials" });
  const offered = listed.experiences.find((entry) => entry.id === "materials.pricebook_setup.roofing")!;
  assert.ok(offered, "an owner may set up the price book");
  assert.equal(offered.variant.id, "modal", "the assistant is off in this fixture, so the setup plays as a modal");
  assert.equal(offered.kind, "modal");
  const brands = (offered.steps[0] as any).options.brands.map((brand: any) => brand.id).sort();
  for (const id of ["certainteed", "gaf", "malarkey", "owens_corning"]) assert.ok(brands.includes(id), `${id} is offered`);
  assert.equal((offered.steps[0] as any).options.region.id, "south", "Texas prices");
  // Two paths from the roof types: shingle goes to the manufacturers and defaults, anything else to the default
  // material; both then go to suppliers.
  const variant = setup.variants.find((entry) => entry.id === "modal")!;
  assert.deepEqual(offered.steps.map((step: any) => step.id), ["roof_types", "brands", "defaults", "material", "suppliers"]);
  assert.equal(service.nextStep(setup, variant, "roof_types", { roof_types: ["metal", "shingle"] }), "brands");
  assert.equal(service.nextStep(setup, variant, "roof_types", { roof_types: ["metal", "tpo"] }), "material");
  assert.equal(service.nextStep(setup, variant, "brands", {}), "defaults");
  assert.equal(service.nextStep(setup, variant, "defaults", {}), "suppliers", "the shingle path skips the default material");
  assert.equal(service.nextStep(setup, variant, "material", {}), "suppliers");
  assert.ok(listed.faqs!.questions.length >= 4);
  const crew = person("crew", { role: "member", permissions: { view_projects: true }, accessProfile: { roles: [], app_restrictions: [] } });
  assert.equal((await service.availableExperiences(crew, {})).experiences.some((entry) => entry.id === "materials.pricebook_setup.roofing"), false, "only someone who may change company settings is asked");
  // The old manufacturer questionnaire is available only when explicitly requested.
  assert.deepEqual(offered.triggers.map((trigger: any) => trigger.kind), ["manual"]);
  // Onboarding sequencing: until the tour is done, Materials shows only on projects with a report.
  assert.deepEqual(listed.reveals, [], "Operations is offered before measurements");
  const tourForOwner = listed.experiences.find((entry) => entry.id === "materials.tab_tutorial")!;
  assert.equal(tourForOwner.triggers.some((trigger: any) => trigger.kind === "tab_opened"), false, "the owner's tour waits for the setup");
  // Someone who is not asked to set the price book up gets the tour on their first view straight away.
  const crewList = await service.availableExperiences(crew, {});
  assert.deepEqual(crewList.experiences.find((entry) => entry.id === "materials.tab_tutorial")!.triggers.map((trigger: any) => trigger.kind), ["after_experience", "tab_opened"]);
  await service.recordGuidedEvent(crew, "materials.tab_tutorial", { type: "dismiss", step_id: "intro" });
  assert.deepEqual((await service.availableExperiences(crew, {})).reveals, [], "closing the tour counts as having been through it");
  assert.equal((await service.availableExperiences(owner, {})).reveals.length, 0, "no report prerequisite for anyone");
  const { experienceSchema } = await import("../guided-experiences/contracts.js");
  assert.equal(experienceSchema.safeParse({ ...experience("materials.tab_tutorial"), reveal: [{ tab: "project.materials", when: { "organization.size": 3 } }] }).success, false, "a reveal reads project facts only");
  assert.equal(await service.guidedConversationContext(owner, "project:p1"), "", "no setup open on that conversation");
});


test("Operations uses the shared document workflow and optional setup hub before its materials tour", async () => {
 const service=await import('../guided-experiences/service.js');
 const {experience}=await import('../guided-experiences/registry.js');
 const {experienceSchema}=await import('../guided-experiences/contracts.js');
 service.ensureGuidedDefinitions();
 const setup=experience('operations.setup')!;
 const walkthrough=experience('operations.workflow_tutorial')!;
 assert.doesNotMatch(JSON.stringify(walkthrough.steps),/proposal|payment|signature/i,'the shared scope walkthrough focuses on the work, without proposal concepts');
 assert.equal(experienceSchema.safeParse(setup).success,true);
 assert.equal(setup.kind,'modal');assert.equal(setup.scope,'organization');
 assert.deepEqual(setup.triggers.map(trigger=>trigger.kind),['tab_opened']);
 assert.deepEqual(setup.steps.map(step=>(step as any).widget),['operations-path','operations-document','operations-ready']);
 // The ready page is as tall as its cards: a filling step stretched it to the sheet's height and left a gap above its button (GP-247).
 const player=(await import('node:fs')).readFileSync(new URL('../../libraries/flows/blocks/module.js',import.meta.url),'utf8');
 assert.match(player,/'operations-ready': \{ path: '[^']+', fill: false \}/);
 assert.equal(setup.completion.action?.id,'operations.setup.complete');
 assert.deepEqual(setup.completion.then,[{resume:true},{play:'materials.tab_tutorial'}],'generate materials before the tutorial looks for its targets');
 assert.equal(setup.completion.action?.target,'project');
 const cards=(setup.steps.find(step=>step.id==='ready') as any).options.setups;
 assert.deepEqual(cards.map((card:any)=>[card.id,card.minutes]),[['suppliers',5],['equipment',3],['workforce',5],['proposals',10]]);
 assert.equal(cards.find((card:any)=>card.id==='workforce').terminologyKey,'workforce.resource_group_plural');
 for(const id of ['operations.suppliers.setup','operations.workforce.setup','operations.proposal.setup']){
   const optional=experience(id)!;
   assert.equal(experienceSchema.safeParse(optional).success,true,id);
   assert.deepEqual(optional.triggers.map(trigger=>trigger.kind),['manual'],`${id} only starts when chosen`);
 }
 assert.equal((experience('operations.proposal.setup')!.steps[0] as any).options.path,'proposal');
 // The proposal tutorial: one per-person tour the Operations proposal path plays as a sub-guide and the Docs tab plays
 // the first time a proposal workflow opens. Its targets are the document workflow's own, not the Operations sheet's.
 const proposal=experience('documents.proposal_tutorial')!;
 assert.equal(experienceSchema.safeParse(proposal).success,true);
 assert.equal(proposal.kind,'overlay');assert.equal(proposal.scope,'person');assert.equal(proposal.replayable,true);
 assert.deepEqual(proposal.triggers,[{kind:'workflow_opened',document_type:'proposal',once:true,delay_ms:400}]);
 assert.deepEqual(proposal.eligibility.capabilities,['platform.documents'],'eligibility, never a configuration check');
 for(const step of proposal.steps as any[])for(const target of step.targets)assert.match(target,/^\[data-fmdw-root\] /,`${step.id} points into any document workflow`);
 assert.equal(experienceSchema.safeParse({...proposal,triggers:[{kind:'workflow_opened'}]}).success,false,'a workflow_opened trigger names the kind of document');
 // Panel triggers (FM-360): the project details tray opening, or the person closing it, optionally only where it covers the page.
 const panelTour={...proposal,triggers:[{kind:'panel_opened',panel:'project.details',covering:true},{kind:'panel_closed',panel:'project.details'}]};
 assert.deepEqual(experienceSchema.parse(panelTour).triggers,[{kind:'panel_opened',panel:'project.details',covering:true,once:true},{kind:'panel_closed',panel:'project.details',once:true}]);
 assert.equal(experienceSchema.safeParse({...proposal,triggers:[{kind:'panel_closed'}]}).success,false,'a panel trigger names the panel');
 assert.equal(experienceSchema.safeParse({...proposal,triggers:[{kind:'panel_opened',panel:'project.details',delay_ms:100}]}).success,false,'a panel trigger plays at once');
 // Surface triggers (GP-204): the page shows a surface inside a tab (the report order), named by its host.
 assert.deepEqual(experienceSchema.parse({...proposal,triggers:[{kind:'surface_opened',surface:'project.report_order'}]}).triggers,[{kind:'surface_opened',surface:'project.report_order',once:true,delay_ms:400}]);
 assert.equal(experienceSchema.safeParse({...proposal,triggers:[{kind:'surface_opened'}]}).success,false,'a surface trigger names the surface');
 const operator=person('operations-editor',{permissions:{manage_projects:true}});
 const listed=await service.availableExperiences(operator,{tab:'project.materials'});
 assert.ok(listed.experiences.some(item=>item.id==='operations.setup'),'a project editor does not need company-settings permission to build a scope');
 assert.equal(listed.experiences.find(item=>item.id==='materials.tab_tutorial')!.triggers.some(trigger=>trigger.kind==='tab_opened'),false,'the tutorial waits for Operations setup, not the retired pricebook setup');
 const {writeProgress}=await import('../guided-experiences/store.js');
 await writeProgress(ORG,'','operations.setup',{status:'completed',variant_id:'default',userId:'operations-editor'});
 const nextPerson=await service.availableExperiences(person('another-editor',{permissions:{manage_projects:true}}),{tab:'project.materials'});
 assert.equal(nextPerson.experiences.find(item=>item.id==='operations.setup')?.progress?.status,'completed','setup progress belongs to the organization');
 assert.equal(nextPerson.experiences.find(item=>item.id==='materials.tab_tutorial')!.triggers.some(trigger=>trigger.kind==='tab_opened'),true,'the tour can run once scope setup is complete');
});

test("the Operations tour every organization sees uses no roofing-only words", async () => {
  // FM-368: its units step said "Squares or bundles"; the tour plays for every trade.
  const { readSnapshot } = await import("../config-library/library.js");
  const entry = readSnapshot().find((file: { kind: string; id: string }) => file.kind === "guided_experience" && file.id === "materials.tab_tutorial") as { data: { steps: Array<{ id: string; title: { text: string }; body: { text: string } }> } } | undefined;
  assert.ok(entry, "materials.tab_tutorial is in the snapshot");
  for (const step of entry.data.steps) assert.doesNotMatch(`${step.title.text} ${step.body.text}`, /\b(squares?|shingles?|roof(s|ing)?)\b/i, `step ${step.id}`);
  const units = entry.data.steps.find((step) => step.id === "units")!;
  assert.equal(units.title.text, "Measured or order units");
});

test("a skip from a tab trigger with skip later only puts it off: its other triggers wait out that session (FM-553)", async () => {
  const { experienceSchema } = await import("../guided-experiences/contracts.js");
  const { registerExperienceForTests: registerExperience } = await import("../guided-experiences/registry.js");
  const service = await import("../guided-experiences/service.js"), store = await import("../guided-experiences/store.js");
  const SETUP = {
    id: "test.later", version: 1, kind: "modal", scope: "organization", replayable: true, title: t("gx_test_later", "Later"),
    intro: t("gx_test_later_intro", "Why we ask"), skip_note: t("gx_test_later_skip", "Skipped"),
    triggers: [
      { kind: "tab_opened", tab: "portal.scheduling", skip: "later", skip_note: t("gx_test_later_note", "We will ask again") },
      { kind: "before_action", action: "appointment.new", selector: "[data-new-appointment]" },
      { kind: "manual" }
    ],
    variants: [{ id: "default", weight: 1 }],
    steps: [{ id: "only", widget: "appointments-setup", title: t("gx_test_later_step", "Step") }],
    completion: { screen: "none", then: [{ resume: true }, { play: "test.tour", held: false }] }
  };
  assert.equal(experienceSchema.safeParse(SETUP).success, true);
  assert.equal(experienceSchema.safeParse({ ...SETUP, triggers: [{ kind: "tab_opened", tab: "portal.scheduling", skip: "always" }] }).success, false);
  registerExperience(SETUP as any);
  const kinds = async (who: any) => (await service.availableExperiences(who, { tab: "portal.scheduling" })).experiences.find((entry) => entry.id === "test.later")!;
  const ann = person("ann", { sessionId: "sess_ann_1" }), annLater = person("ann", { sessionId: "sess_ann_2" }), bob = person("bob", { sessionId: "sess_bob" });
  const first = await kinds(ann);
  assert.deepEqual(first.triggers.map((trigger: any) => trigger.kind), ["tab_opened", "before_action", "manual"]);
  assert.equal((first as any).intro.text, "Why we ask");
  assert.equal((first as any).skip_note.text, "Skipped");
  assert.deepEqual(first.completion.then, [{ resume: true }, { play: "test.tour", held: false }]);

  await service.recordGuidedEvent(ann, "test.later", { type: "exposure", tab: "portal.scheduling" });
  await service.recordGuidedEvent(ann, "test.later", { type: "start", tab: "portal.scheduling" });
  const deferred = await service.recordGuidedEvent(ann, "test.later", { type: "defer", step_id: "only", tab: "portal.scheduling" });
  assert.equal(deferred.progress!.status, "started", "a skip put off for later leaves it to do");
  const event = await store.lastEvent(ORG, "test.later", "defer", "organization:" + ORG);
  assert.ok(event, "the defer is recorded");
  assert.ok(event!.properties.session && event!.properties.session !== "sess_ann_1", "the session is kept as a hash, never the id");

  assert.deepEqual((await kinds(ann)).triggers.map((trigger: any) => trigger.kind), ["manual"], "in the session it was skipped in, nothing asks again");
  assert.deepEqual((await kinds(annLater)).triggers.map((trigger: any) => trigger.kind), ["before_action", "manual"], "a new session: the first New Appointment asks, the tab does not");
  assert.deepEqual((await kinds(bob)).triggers.map((trigger: any) => trigger.kind), ["before_action", "manual"], "the organization's setup is put off for everyone's tab");
  // The same session, an hour on: they did not just skip it any more.
  await store.guidedStore().prepare("UPDATE guided_events SET created_at=? WHERE organization_id=? AND experience_id=? AND type='defer'").run(new Date(Date.now() - 61 * 60 * 1000).toISOString(), ORG, "test.later");
  assert.deepEqual((await kinds(ann)).triggers.map((trigger: any) => trigger.kind), ["before_action", "manual"]);

  // Skipped again where it was not offered for later (New Appointment): an ordinary dismiss finishes it.
  await service.recordGuidedEvent(annLater, "test.later", { type: "dismiss", step_id: "only" });
  assert.deepEqual((await kinds(annLater)).triggers.map((trigger: any) => trigger.kind), ["manual"]);
  await assert.rejects(() => service.recordGuidedEvent(ann, "test.tour", { type: "defer" }), /cannot be put off/, "only a trigger with skip later puts one off");
});
