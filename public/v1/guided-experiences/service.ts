import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden, notFound } from "../platform/errors.js";
import { invokeAction } from "../platform/publication/actions.js";
import { userPublicationContext } from "../platform/publication/context.js";
import { resolveOrganizationTimezone } from "../platform/timezone.js";
import { evaluateConditions } from "../work/conditions.js";
import { createHash } from "node:crypto";
import { appendAgentMessage, listAgentMessages } from "../agents/storage.js";
import { chooseVariant, regionForState, sizeTierFor, unitIdFor, type ChooserContext } from "./chooser.js";
import { EVENT_TYPES, FINISH_STEP, isTourKind, placeSchema, selectionsSchema, type Copy, type ExperienceDefinition, type ExperienceStep, type GuidedEventType, type TabFaqs } from "./contracts.js";
import { experience, guidedFacts, guidedSource, listExperiences, tabFaqs } from "./registry.js";
import { lastEvent, listProgress, readProgress, recordEvent, wasExposed, writeProgress, type Progress } from "./store.js";
import { ensureGuidedSources } from "./sources.js";
import { checkSetupStepGraph, injectedStep, missingSetupSteps, setupStep, setupStepsVersion, type SatisfactionCache } from "./setup-steps.js";
import { readCompanyProfile } from "../company-profile/profile.js";
import { industrySetsFor } from "../company-profile/catalog.js";
import { conditionFields, SETUP_STEP_EXPERIENCE_PREFIX } from "./library-checks.js";
import { introductionRequested } from "../platform/flag-introductions.js";
import { decodeGuidedSteps, flowHash, GUIDED_STEPS_V1_DECODER } from "../flows/decode/guided-steps-v1.js";
import { readGlobal } from "../platform/storage.js";

/**
 * The guided-experience runtime on the server: which experiences a person may play now (eligibility, the chooser,
 * progress), what happens when they move through one (progress and analytics events), finishing one (its published
 * action, run as the person), the scripted agent messages of an agentic setup (written into the person's own project
 * conversation) and the context the real assistant gets when the person types during one.
 */

/**
 * Experiences, tab questions and setup steps are config library entries, read live (registry.ts); this registers the
 * code they name (guided sources) and, once per library change, checks that every setup step an experience or its
 * steps require exists and none is also one of its own step ids. Saving an entry already refuses those; a problem
 * here (an entry it depends on deleted since) is logged and the experience still plays without the missing step.
 */
let requirementsChecked = "";
export function ensureGuidedDefinitions() {
  ensureGuidedSources();
  const version = setupStepsVersion();
  if (requirementsChecked === version) return;
  requirementsChecked = version;
  try {
    const roots: { from: string; requires: string[] }[] = [];
    for (const definition of listExperiences()) {
      const own = new Set(definition.steps.map((step) => step.id));
      for (const stepId of requiredBy(definition)) if (own.has(stepId)) throw new Error(`${definition.id} has a step called ${stepId}, which is also a setup step it requires.`);
      roots.push({ from: definition.id, requires: requiredBy(definition) });
    }
    checkSetupStepGraph(roots);
  } catch (error) {
    console.warn(`[guided-experiences] ${(error as Error).message}`);
  }
}
/** Every setup step an experience may inject: the ones it names and, transitively, what they require. */
function requiredClosure(definition: ExperienceDefinition) {
  const out = new Set<string>();
  const walk = (stepId: string) => { if (out.has(stepId)) return; out.add(stepId); for (const next of setupStep(stepId)?.requires || []) walk(next); };
  requiredBy(definition).forEach(walk);
  return out;
}
/** The setup steps an experience names, on itself and on its steps. */
function requiredBy(definition: ExperienceDefinition) {
  return [...new Set([...definition.requires, ...definition.steps.flatMap((step) => (step as { requires?: string[] }).requires || [])])];
}

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const subjectFor = (definition: ExperienceDefinition, ctx: PlatformAuthContext) => definition.scope === "organization" ? "" : ctx.userId;

/** Facts the chooser and conditions read. Navigation fields come from the page and are only used to pick content. */
export async function chooserContext(ctx: PlatformAuthContext, surface: { tab?: string; projectId?: string } = {}): Promise<ChooserContext> {
  const organization = object(ctx.organization), data = object(organization.data);
  const address = object(data.address || data.business_address || organization.address);
  const state = text(address.state || data.state || data.business_state || organization.state).toUpperCase().slice(0, 2);
  const industryRaw = data.industry || data.trade || (Array.isArray(data.industries) ? data.industries[0] : "") || organization.industry;
  const users = Number(data.employee_count || data.team_size || data.employees || 0);
  const timezone = await resolveOrganizationTimezone(ctx.orgId, ctx.branchId).catch(() => "");
  const [assistant, materials] = await Promise.all([can(ctx, "apps.assistant").catch(() => false), can(ctx, "platform.materials").catch(() => false)]);
  const finished = (await listProgress(ctx.orgId, [""])).filter((row) => row.status !== "started").map((row) => row.experience_id);
  // What the company said it is (the company.type setup step) comes first; an older organization field is the fallback.
  const profile = await readCompanyProfile(ctx.orgId).catch(() => null);
  const industry = text(profile?.industry || industryRaw).toLowerCase();
  return {
    organization: { id: ctx.orgId, region: regionForState(state), state, timezone, size: { users, tier: sizeTierFor(users) }, industry,
      company_type: profile?.company_type || "", services: (profile?.services || []).map((entry) => entry.id), industry_sets: industrySetsFor(industry),
      capabilities: { assistant, materials }, ...{ flags: { assistant, materials }, finished } } as ChooserContext["organization"],
    person: { id: ctx.userId, role: text(ctx.role), permissions: {} },
    surface: { tab: text(surface.tab).slice(0, 80), project_id: text(surface.projectId).slice(0, 160) }
  };
}

/** Capabilities and permissions, each required; `a|b` is either. */
export async function allowed(ctx: PlatformAuthContext, rules: { capabilities?: string[]; permissions?: string[] } | undefined) {
  for (const permission of rules?.permissions || []) if (!hasPermission(ctx, permission)) return false;
  for (const capability of rules?.capabilities || []) {
    let any = false;
    for (const option of capability.split("|")) if (await can(ctx, option.trim()).catch(() => false)) { any = true; break; }
    if (!any) return false;
  }
  return true;
}

async function eligible(definition: ExperienceDefinition, ctx: PlatformAuthContext, chooser: ChooserContext) {
  if (!(await allowed(ctx, definition.eligibility))) return false;
  if (definition.introduces && !(await introductionRequested(ctx.orgId, definition.introduces, (await readGlobal(ctx.orgId)).data, object(ctx.organization).created_at))) return false;
  return !definition.eligibility.when || evaluateConditions(definition.eligibility.when, chooser as unknown as Record<string, unknown>);
}

/**
 * A tab's questions this person may have (GP-748): those that play something they can play, and those whose
 * `eligibility` holds. `eligibility` stays here; `when` goes with the question, because the page decides it.
 */
export async function questionsFor(faqs: TabFaqs, ctx: PlatformAuthContext, chooser: ChooserContext, playable: Set<string>) {
  const facts: Record<string, unknown> = {};
  for (const name of new Set(faqs.questions.flatMap((question) => conditionFields(question.eligibility?.when)).map((field) => field.split(".")[0]!))) {
    const read = guidedFacts(name);
    // Facts that cannot be read leave their questions out, as an unknown value would.
    if (read) facts[name] = await read(ctx).catch((error) => { console.warn(`[guided-experiences] ${name} facts: ${(error as Error).message}`); return {}; });
  }
  const out: Omit<TabFaqs["questions"][number], "eligibility">[] = [];
  for (const { eligibility, ...question } of faqs.questions) {
    if (question.action === "play" && !playable.has(question.experience!)) continue;
    if (!(await allowed(ctx, eligibility))) continue;
    if (eligibility?.when !== undefined && !evaluateConditions(eligibility.when, { ...chooser, ...facts })) continue;
    out.push(question);
  }
  return out;
}

function nextOf(step: ExperienceStep) { return step.next ?? null; }

/**
 * The step after this one in the variant's order: its `next`, or the first branch whose conditions match the
 * selections so far ({ selections: {...} }), else the next step in order. Null when it was the last, or when it goes to
 * `$finish` (the setup finishes there).
 */
export function nextStep(definition: ExperienceDefinition, variant: ExperienceDefinition["variants"][number], stepId: string, selections: Record<string, unknown>): string | null {
  // A step whose condition (`when`) does not hold is passed, as if its `next` were taken (flows phase 2).
  let to = nextStepOnce(definition, variant, stepId, selections);
  for (let guard = 0; to && guard < definition.steps.length; guard += 1) {
    const step = definition.steps.find((entry) => entry.id === to) as { when?: unknown } | undefined;
    if (step?.when === undefined || step.when === null || evaluateConditions(step.when, { selections })) break;
    to = nextStepOnce(definition, variant, to, selections);
  }
  return to;
}
function nextStepOnce(definition: ExperienceDefinition, variant: ExperienceDefinition["variants"][number], stepId: string, selections: Record<string, unknown>): string | null {
  const order = variant.steps?.length ? variant.steps : definition.steps.map((step) => step.id);
  const step = definition.steps.find((entry) => entry.id === stepId);
  const sequential = order[order.indexOf(stepId) + 1] || null;
  const next = step?.next as string | { branches: { when: unknown; to: string }[]; otherwise?: string } | undefined;
  const go = (to: string | undefined) => to === FINISH_STEP ? null : to && order.includes(to) ? to : undefined;
  if (!next) return sequential;
  const or = (to: string | undefined) => { const found = go(to); return found === undefined ? sequential : found; };
  if (typeof next === "string") return or(next);
  const hit = next.branches.find((branch) => go(branch.to) !== undefined && evaluateConditions(branch.when, { selections }));
  return or(hit ? hit.to : next.otherwise);
}

/**
 * A skip put off for later (FM-553): a `tab_opened` trigger with `skip: "later"` plays a setup the first time someone
 * opens a tab; skipping it there records `defer` instead of `dismiss`, so progress stays to do. That trigger is then
 * used up, and the experience's other triggers (New Appointment's `before_action`) wait while the person is still in
 * the session they skipped it in, for at most DEFER_QUIET_MS: they have just said "not now". After that the first of
 * them plays it as usual, and a skip there is an ordinary dismiss.
 */
const DEFER_QUIET_MS = 60 * 60 * 1000;
const sessionTag = (ctx: PlatformAuthContext) => text(ctx.sessionId) ? createHash("sha256").update(`guided-defer:${text(ctx.sessionId)}`).digest("hex").slice(0, 24) : "";
const defersSkip = (definition: ExperienceDefinition) => definition.triggers.some((trigger) => trigger.kind === "tab_opened" && trigger.skip === "later");
async function deferral(ctx: PlatformAuthContext, definition: ExperienceDefinition, progress: Progress | null, unit: string) {
  if (!progress || progress.status !== "started" || !defersSkip(definition)) return null;
  const last = await lastEvent(ctx.orgId, definition.id, "defer", unit);
  if (!last) return null;
  const session = sessionTag(ctx);
  const quiet = !!session && last.properties.session === session && Date.now() - Date.parse(last.created_at) < DEFER_QUIET_MS;
  return { quiet };
}

/** One experience as this person plays it: its variant, steps in the variant's order with their options filled, armed triggers and progress. */
async function resolve(definition: ExperienceDefinition, ctx: PlatformAuthContext, chooser: ChooserContext, progress: Progress | null, answered: SatisfactionCache = new Map()) {
  const choice = chooseVariant(definition, chooser, progress?.variant_id || undefined);
  if (!choice) return null;
  const { variant, bucket, unit } = choice;
  const order = variant.steps?.length ? variant.steps : definition.steps.map((step) => step.id);
  const cache = new Map<string, Record<string, unknown>>();
  const steps = [];
  for (const stepId of order) {
    const step = definition.steps.find((entry) => entry.id === stepId)!;
    // A step the person cannot have is left out of their setup or tour (and so is its source): it is never sent.
    if (!(await allowed(ctx, step.eligibility))) continue;
    let options: Record<string, unknown> = { ...object((step as { options?: unknown }).options), ...object(variant.content[step.id]) };
    const sourceId = (step as { source?: string }).source;
    if (sourceId) {
      const source = guidedSource(sourceId);
      if (!source) throw badRequest("guided_source_missing", `Guided source ${sourceId} is not registered.`);
      if (!cache.has(sourceId)) cache.set(sourceId, await source(ctx, chooser, options));
      options = { ...cache.get(sourceId), ...options };
    }
    steps.push({ ...step, options, next: nextOf(step) });
  }
  // Setup steps (setup-steps.ts) this experience or its steps require and that are not answered yet, each asked just
  // before the step that needs it, its own requirements first. An answered step, or one this person may not answer,
  // is left out, so the same setup is shorter for a company that already said.
  const may = (rules: { capabilities?: string[]; permissions?: string[] }) => allowed(ctx, rules);
  const seen = new Set<string>();
  const withRequired: Record<string, unknown>[] = [];
  for (const [at, step] of steps.entries()) {
    const needs = [...(at === 0 ? definition.requires : []), ...((step as { requires?: string[] }).requires || [])];
    if (needs.length) for (const missing of await missingSetupSteps(ctx, needs, may, seen, answered)) withRequired.push(injectedStep(missing, step.id));
    withRequired.push(step);
  }
  if (!steps.length && definition.requires.length) {
    const missing = await missingSetupSteps(ctx, definition.requires, may, seen, answered);
    // Something is still to answer and the setup reviews: the answered steps come too, so Back reaches them.
    if (missing.length && (definition as { review_answered?: boolean }).review_answered) {
      const done = new Set<string>();
      for (const step of await missingSetupSteps(ctx, definition.requires, may, new Set<string>(), answered, { includeAnswered: true, answered: done })) withRequired.push(injectedStep(step, "", done.has(step.id)));
    } else for (const step of missing) withRequired.push(injectedStep(step, ""));
  }
  const finished = !!progress && progress.status !== "started";
  const deferred = await deferral(ctx, definition, progress, unit);
  const armed = definition.triggers.filter((trigger) => {
    if (finished && trigger.kind !== "manual" && (trigger as { once?: boolean }).once !== false) return false;
    if (deferred && trigger.kind === "tab_opened" && trigger.skip === "later") return false;
    if (deferred?.quiet && trigger.kind !== "manual") return false;
    const when = (trigger as { when?: unknown }).when;
    return !when || evaluateConditions(when, chooser as unknown as Record<string, unknown>);
  });
  const kind = variant.kind || definition.kind;
  // A modal or agentic setup plays as a flow (docs/architecture/flows.md, "Setups are flows"): the browser decodes these
  // steps with `guided_steps@1` and plays them in the setup styles; `flow` names the decoder and the hash of the
  // definition it decodes to, which the run pins.
  const flow = kind === "modal" || kind === "agentic"
    ? { decoder: `guided_steps@${GUIDED_STEPS_V1_DECODER}`, hash: flowHash(decodeGuidedSteps({ id: definition.id, kind, title: definition.title, description: definition.description || null, steps: withRequired, completion: definition.completion })) }
    : null;
  return {
    id: definition.id, version: definition.version, kind, scope: definition.scope, title: definition.title, description: definition.description || null,
    ...(definition.intro ? { intro: definition.intro } : {}), ...(definition.skip_note ? { skip_note: definition.skip_note } : {}),
    tab: definition.tab || "", replayable: definition.replayable, variant: { id: variant.id, bucket, unit },
    ...(definition.launch_point ? { launch_point: definition.launch_point } : {}),
    triggers: armed, steps: withRequired, ...(flow ? { flow } : {}),
    completion: { action: definition.completion.action ? { id: definition.completion.action.id, target: definition.completion.action.target, input: definition.completion.action.input || {} } : null, screen: definition.completion.screen, say: definition.completion.say, then: definition.completion.then },
    progress: progress ? { status: progress.status, step_id: progress.step_id, data: progress.data, variant_id: progress.variant_id, finished_at: progress.finished_at, ...(progress.status === "started" && progress.place ? { place: progress.place } : {}) } : null
  };
}
export type ResolvedExperience = NonNullable<Awaited<ReturnType<typeof resolve>>>;

/** Where this person is in an experience, for the dev console: never opened, opened and not finished, finished, or skipped. */
const devStatus = (progress?: Progress | null) => !progress ? "not_started" : progress.status === "started" ? "started" : progress.status === "completed" ? "done" : "skipped";

/** Every experience this person may see now, and the suggested questions for the tab they are on. */
export async function availableExperiences(ctx: PlatformAuthContext, surface: { tab?: string; projectId?: string } = {}) {
  ensureGuidedDefinitions();
  const chooser = await chooserContext(ctx, surface);
  const rows = await listProgress(ctx.orgId, ["", ctx.userId]);
  const out: ResolvedExperience[] = [];
  // One read per setup step for the whole list, however many experiences require it.
  const answered: SatisfactionCache = new Map();
  // Which experiences this person could play, so a condition can say "only when they are not asked to set this up".
  const able: ExperienceDefinition[] = [];
  for (const definition of listExperiences()) if (await eligible(definition, ctx, chooser)) able.push(definition);
  chooser.person.eligible = able.map((definition) => definition.id);
  const reveals: { tab: string; when: Record<string, unknown>; experience: string }[] = [];
  for (const definition of able) {
    const progress = rows.find((row) => row.experience_id === definition.id && row.subject_id === subjectFor(definition, ctx)) || null;
    // Until this person finished it, its tab shows only where `when` holds. Someone who cannot play it is never held back.
    for (const reveal of definition.reveal) {
      const done = reveal.until === "completed" ? progress?.status === "completed" : !!progress && progress.status !== "started";
      if (!done) reveals.push({ tab: reveal.tab, when: reveal.when, experience: definition.id });
    }
  }
  for (const definition of able) {
    const progress = rows.find((row) => row.experience_id === definition.id && row.subject_id === subjectFor(definition, ctx)) || null;
    if (progress && progress.status !== "started" && !definition.replayable) continue;
    const resolved = await resolve(definition, ctx, chooser, progress, answered);
    if (resolved) out.push(resolved);
  }
  const playable = new Set(out.map((entry) => entry.id));
  const faqs = surface.tab ? tabFaqs(text(surface.tab)) : null;
  // Definitions carry their English from the library. The browser libraries' own strings edited on dev (guided_copy
  // entries) replace their built-in English through the map.
  const { libraryUiCopy, guidedDevAccess } = await import("./dev.js");
  const overrides = libraryUiCopy();
  const dev = await guidedDevAccess(ctx);
  return {
    experiences: out, reveals,
    faqs: faqs ? { tab: faqs.tab, questions: await questionsFor(faqs, ctx, chooser, playable) } : null,
    ...(Object.keys(overrides).length ? { copy_overrides: overrides } : {}),
    ...(dev.editor ? { dev: { editor: true, experiences: listExperiences().map((definition) => ({ id: definition.id, title: definition.title, kind: definition.kind, scope: definition.scope, status: devStatus(rows.find((row) => row.experience_id === definition.id && row.subject_id === subjectFor(definition, ctx))) })) } } : {})
  };
}

/**
 * One experience as it is seen the first time, for previewing it (FirstMateGuides.preview): any signed-in person in the
 * organization, whether or not they could play it for real (its capability, permission and condition rules and the
 * introduction it makes are not checked), and with no progress. Steps keep their own eligibility. Reads only; the
 * browser records nothing while a preview plays, and whatever a step opens still checks access on its own (a preview of
 * the Exteriors popup does not let an organization without Exteriors order one).
 */
export async function previewExperience(ctx: PlatformAuthContext, experienceId: string, surface: { tab?: string; projectId?: string } = {}) {
  ensureGuidedDefinitions();
  const definition = experience(experienceId);
  if (!definition) throw notFound("guided_experience_missing", "That guided experience does not exist.");
  const chooser = await chooserContext(ctx, surface);
  const resolved = await resolve(definition, ctx, chooser, null);
  if (!resolved) throw forbidden("guided_experience_no_variant", "No version of this guided experience suits you.");
  return resolved;
}

/**
 * Development (the dev console's Setup tests, development/setup-tests.ts): a setup step played on its own even when it
 * is answered, so it can be tried again. Its unanswered requirements come first as usual; the step itself is always
 * asked. Events and saves are the real ones.
 */
export async function setupStepTestExperience(ctx: PlatformAuthContext, stepId: string) {
  ensureGuidedDefinitions();
  const step = setupStep(stepId);
  const definition = experience(`${SETUP_STEP_EXPERIENCE_PREFIX}${stepId}`);
  if (!step || !definition) throw notFound("setup_step_missing", "That setup step does not exist.");
  const resolved = await resolve(definition, ctx, await chooserContext(ctx), null);
  if (!resolved) throw forbidden("guided_experience_no_variant", "No version of this setup step suits you.");
  if (!resolved.steps.some((entry) => (entry as { id?: string }).id === step.id)) resolved.steps.push(injectedStep(step, ""));
  return resolved;
}

async function load(ctx: PlatformAuthContext, experienceId: string, surface: { tab?: string; projectId?: string } = {}) {
  ensureGuidedDefinitions();
  const definition = experience(experienceId);
  if (!definition) throw notFound("guided_experience_missing", "That guided experience does not exist.");
  const chooser = await chooserContext(ctx, surface);
  if (!(await eligible(definition, ctx, chooser))) throw forbidden("guided_experience_ineligible", "This guided experience is not available to you.");
  const progress = await readProgress(ctx.orgId, subjectFor(definition, ctx), definition.id);
  const choice = chooseVariant(definition, chooser, progress?.variant_id || undefined);
  if (!choice) throw forbidden("guided_experience_no_variant", "No version of this guided experience suits you.");
  return { definition, chooser, progress, choice };
}

/**
 * Records what happened in an experience and moves its progress: exposure (once per unit), start, step views with the
 * selections so far, skips, dismissal and, for an experience without a completion action, completion.
 */
export async function recordGuidedEvent(ctx: PlatformAuthContext, experienceId: string, input: unknown) {
  const body = object(input);
  const type = text(body.type) as GuidedEventType;
  if (!EVENT_TYPES.includes(type)) throw badRequest("guided_event_type", "Unknown guided experience event.");
  const surface = { tab: text(body.tab), projectId: text(body.project_id) };
  const { definition, choice } = await load(ctx, experienceId, surface);
  const stepId = text(body.step_id).slice(0, 120);
  const own = !!stepId && definition.steps.some((step) => step.id === stepId);
  // A setup step it requires (directly or through another) is part of it too: those steps are injected when resolved.
  if (stepId && !own && !requiredClosure(definition).has(stepId)) throw badRequest("guided_step_unknown", "That step is not part of this experience.");
  const data = body.selections === undefined ? undefined : selectionsSchema.parse(body.selections);
  // Where the setup is inside the step on screen (GP-203): sent with a step view and whenever its page changes (`place`);
  // null forgets it. It is reopened there after a reload.
  const place = body.place === undefined ? undefined : body.place === null ? null : { ...placeSchema.parse(body.place), step: stepId };
  if (place && !stepId) throw badRequest("guided_place_step", "A setup's place names its step.");
  const properties = object(body.properties);
  if (JSON.stringify(properties).length > 2000) throw badRequest("guided_event_properties", "Event properties are limited to 2 KB.");
  const subject = subjectFor(definition, ctx), base = { experience_version: definition.version, variant_id: choice.variant.id, bucket: choice.bucket };
  let progress: Progress | null = null;
  if (type === "complete" && definition.completion.action) throw badRequest("guided_complete_route", "Finish this experience through its completion, which runs its action.");
  if (type === "exposure") {
    if (await wasExposed(ctx.orgId, definition.id, choice.unit)) return { progress: await readProgress(ctx.orgId, subject, definition.id), recorded: false };
    progress = await writeProgress(ctx.orgId, subject, definition.id, { ...base, status: "started" });
  } else if (type === "start" || type === "replay") {
    // A tour starting again has carried on from where it was paused (GP-204): that place is used up.
    const paused = isTourKind(definition.kind) && (await readProgress(ctx.orgId, subject, definition.id))?.place?.paused === true;
    progress = await writeProgress(ctx.orgId, subject, definition.id, { ...base, status: "started", restart: true, step_id: stepId, ...(paused ? { place: null } : {}) });
  }
  else if (type === "pause") {
    // A tour whose surface went away mid-step (GP-204): it stays to do and carries on from this step next time.
    if (!isTourKind(definition.kind)) throw badRequest("guided_pause_unavailable", "Only a tour pauses at a step.");
    if (!own) throw badRequest("guided_pause_step", "A paused tour names the step it was on.");
    progress = await writeProgress(ctx.orgId, subject, definition.id, { ...base, step_id: stepId, place: { step: stepId, paused: true } });
  }
  else if (type === "step_view" || type === "step_done" || type === "step_skip" || type === "back") progress = await writeProgress(ctx.orgId, subject, definition.id, { ...base, step_id: stepId, ...(data ? { data } : {}), ...(place !== undefined ? { place } : {}) });
  else if (type === "place") {
    // A page change inside a step: progress only, no event row (it is not a step view).
    if (place === undefined) throw badRequest("guided_place_missing", "Say where the setup is.");
    return { progress: await writeProgress(ctx.orgId, subject, definition.id, { ...base, step_id: stepId, place }), recorded: false };
  }
  else if (type === "defer") {
    // A skip where the experience's trigger says "later": it stays to do, and the session it was put off in is kept (deferral).
    if (!defersSkip(definition)) throw badRequest("guided_defer_unavailable", "This guided experience cannot be put off for later.");
    progress = await writeProgress(ctx.orgId, subject, definition.id, { ...base, step_id: stepId, ...(data ? { data } : {}) });
    await recordEvent(ctx.orgId, { ...base, experience_id: definition.id, unit_id: choice.unit, user_id: ctx.userId, type, step_id: stepId, properties: { ...properties, ...(surface.tab ? { tab: surface.tab } : {}), session: sessionTag(ctx) } });
    return { progress, recorded: true };
  }
  else if (type === "dismiss") progress = await writeProgress(ctx.orgId, subject, definition.id, { ...base, status: "dismissed", step_id: stepId, userId: ctx.userId, ...(data ? { data } : {}) });
  else if (type === "complete") progress = await writeProgress(ctx.orgId, subject, definition.id, { ...base, status: "completed", step_id: stepId, userId: ctx.userId, ...(data ? { data } : {}) });
  await recordEvent(ctx.orgId, { ...base, experience_id: definition.id, unit_id: choice.unit, user_id: ctx.userId, type, step_id: stepId, properties: { ...properties, ...(surface.tab ? { tab: surface.tab } : {}) } });
  return { progress, recorded: true, ...(type === "step_done" && own ? { next_step: nextStep(definition, choice.variant, stepId, progress?.data || {}) } : {}) };
}

/** Finishes an experience: runs its published action as the person with their selections, then marks it complete. */
export async function completeGuided(ctx: PlatformAuthContext, experienceId: string, input: unknown) {
  const body = object(input);
  const surface = { tab: text(body.tab), projectId: text(body.project_id) };
  const { definition, choice, progress } = await load(ctx, experienceId, surface);
  if (progress && progress.status === "completed" && !definition.replayable) return { progress, result: null, already: true };
  const selections = selectionsSchema.parse(body.selections ?? {});
  let result: unknown = null;
  const action = definition.completion.action;
  if (action) {
    if (action.target === "project" && !surface.projectId) throw badRequest("guided_project_required", "This experience finishes on a project.");
    const target = action.target === "project" ? { scope: "project" as const, organizationId: ctx.orgId, projectId: surface.projectId } : { scope: "organization" as const, organizationId: ctx.orgId };
    const key = text(body.idempotency_key) || `${definition.id}:${definition.version}:${JSON.stringify(selections).length}:${Date.now()}`;
    result = (await invokeAction(userPublicationContext(ctx, { mode: "command", ...(surface.projectId ? { projectId: surface.projectId } : {}) }), { action: action.id, target }, { ...action.input, ...selections }, { idempotencyKey: key.slice(0, 500) }) as { value?: unknown })?.value ?? null;
  }
  const base = { experience_version: definition.version, variant_id: choice.variant.id, bucket: choice.bucket };
  const saved = await writeProgress(ctx.orgId, subjectFor(definition, ctx), definition.id, { ...base, status: "completed", data: selections, userId: ctx.userId });
  await recordEvent(ctx.orgId, { ...base, experience_id: definition.id, unit_id: choice.unit, user_id: ctx.userId, type: "complete", properties: { selections: Object.keys(selections), ...(surface.tab ? { tab: surface.tab } : {}) } });
  return { progress: saved, result, then: definition.completion.then };
}

/**
 * Marks a setup done for the person without running its completion action: an agentic flow did its work instead
 * (GP-317, the agentic documents setup chosen at the `documents.setup` launch point), so its trigger stops asking.
 */
export async function markGuidedCompleted(ctx: PlatformAuthContext, experienceId: string, data: Record<string, unknown> = {}) {
  const { definition, choice, progress } = await load(ctx, experienceId, {});
  if (progress && progress.status === "completed") return progress;
  const base = { experience_version: definition.version, variant_id: choice.variant.id, bucket: choice.bucket };
  const saved = await writeProgress(ctx.orgId, subjectFor(definition, ctx), definition.id, { ...base, status: "completed", data: data as never, userId: ctx.userId });
  await recordEvent(ctx.orgId, { ...base, experience_id: definition.id, unit_id: choice.unit, user_id: ctx.userId, type: "complete", properties: { via: "agentic_flow" } });
  return saved;
}

/**
 * Development (the Signup Suite's Fully set up launch, signup-suite/service.ts): records every guided experience as
 * finished, so an organization launched as long in use plays no setup, tour, tutorial or announcement anywhere. An
 * organization experience is finished for the organization; a person's for each of `userIds`. Every definition is
 * finished, whether or not someone could play it today, so turning an app on later shows nothing either. No completion
 * action runs (what a setup would have written is the launch's own business) and no event is recorded: progress alone
 * decides what plays, and the analytics stay free of launches. A row already finished is left as it is.
 */
export async function finishEveryGuide(ctx: PlatformAuthContext, userIds: string[]) {
  ensureGuidedDefinitions();
  const people = [...new Set([ctx.userId, ...userIds].map(text).filter(Boolean))];
  const chooser = await chooserContext(ctx);
  const rows = await listProgress(ctx.orgId, ["", ...people]);
  let finished = 0;
  for (const definition of listExperiences()) {
    for (const subject of definition.scope === "organization" ? [""] : people) {
      const progress = rows.find((row) => row.experience_id === definition.id && row.subject_id === subject) || null;
      if (progress && progress.status !== "started") continue;
      const choice = chooseVariant(definition, { ...chooser, person: { ...chooser.person, id: subject || ctx.userId } }, progress?.variant_id || undefined);
      await writeProgress(ctx.orgId, subject, definition.id, { experience_version: definition.version, variant_id: choice?.variant.id || definition.variants[0]?.id || "", bucket: choice?.bucket ?? 0, status: "completed", userId: ctx.userId });
      finished++;
    }
  }
  return { finished, experiences: listExperiences().length, people: people.length };
}

/**
 * Writes an agentic setup's scripted turn into the person's own project conversation, so the agent tray it hands
 * off to already holds it: the person's choice (what they picked, as plain text) and the step's programmatic
 * messages. No model is called.
 */
export async function guidedConversationTurn(ctx: PlatformAuthContext, experienceId: string, input: unknown) {
  const body = object(input);
  const projectId = text(body.project_id);
  if (!projectId) throw badRequest("guided_project_required", "The setup's conversation belongs to a project.");
  if (!(await can(ctx, "apps.assistant").catch(() => false))) throw forbidden("guided_assistant_off", "The assistant is not available.");
  const { definition, choice } = await load(ctx, experienceId, { tab: text(body.tab), projectId });
  const phase = text(body.phase) === "done" ? "done" : "step";
  const step = phase === "step" ? definition.steps.find((entry) => entry.id === text(body.step_id)) : null;
  if (phase === "step" && !step) throw badRequest("guided_step_unknown", "That step is not part of this experience.");
  const { ensureProjectConversation } = await import("../assistant/project-context.js");
  const thread = await ensureProjectConversation(ctx, projectId);
  const threadId = text(object(thread).id);
  const sayCopy = phase === "done" ? definition.completion.say : (step as { say?: Copy[] }).say || [];
  const said = sayCopy.map((copy) => copy.text);
  const choiceText = text(body.choice).replace(/[<>]/g, "").slice(0, 300);
  const data = { source: "guided_experience", experience_id: definition.id, variant_id: choice.variant.id, ...(step ? { step_id: step.id } : { phase }) };
  // Idempotent: every scripted line has a stable key, and a line the thread already holds is not written again
  // (a step shown twice, a resumed setup, a retried request, two frames).
  const at = step ? step.id : phase;
  const existing = new Set((await listAgentMessages("assistant", ctx.orgId, threadId, { limit: 500 }) as Record<string, unknown>[]).map((message) => String(object(object(message).data).line_key || "")).filter(Boolean));
  const turn: { role: string; content: string; line_key: string; copy_key?: string }[] = [
    ...(choiceText ? [{ role: "user", content: choiceText, line_key: `${definition.id}:${at}:choice:${createHash("sha256").update(choiceText).digest("hex").slice(0, 12)}` }] : []),
    ...said.map((content, i) => ({ role: "assistant", content, line_key: `${definition.id}:${at}:say:${i}`, copy_key: sayCopy[i]!.key }))
  ];
  let written = 0;
  for (const line of turn) {
    if (existing.has(line.line_key)) continue;
    await appendAgentMessage("assistant", ctx.orgId, threadId, { role: line.role, content: line.content, data: { ...data, line_key: line.line_key, ...(line.copy_key ? { copy_key: line.copy_key } : {}) } });
    written += 1;
  }
  await writeProgress(ctx.orgId, subjectFor(definition, ctx), definition.id, { experience_version: definition.version, variant_id: choice.variant.id, bucket: choice.bucket, thread_subject: `project:${projectId}`, ...(step ? { step_id: step.id } : {}) });
  return { thread_id: threadId, messages: written, line_keys: turn.map((line) => line.line_key) };
}

/**
 * The assistant prepare hook (assistant/agent/definition.ts): when the person types in a project conversation while
 * an agentic setup is open on it, the real assistant answers knowing where they are and what they picked, and is
 * told to hand back to the scripted steps. Untrusted selections are passed as data.
 */
export async function guidedConversationContext(ctx: PlatformAuthContext | null, subject: string) {
  if (!ctx || !subject.startsWith("project:")) return "";
  ensureGuidedDefinitions();
  const rows = (await listProgress(ctx.orgId, ["", ctx.userId]).catch(() => []))
    .filter((row) => row.status === "started" && row.thread_subject === subject && Date.now() - Date.parse(row.updated_at) < 6 * 3600_000);
  const lines: string[] = [];
  for (const row of rows) {
    const definition = experience(row.experience_id);
    if (!definition || (row.subject_id && row.subject_id !== ctx.userId)) continue;
    const variant = definition.variants.find((entry) => entry.id === row.variant_id);
    const order = variant?.steps?.length ? variant.steps : definition.steps.map((step) => step.id);
    const index = Math.max(0, order.indexOf(row.step_id));
    const step = definition.steps.find((entry) => entry.id === order[index]);
    const note = (step as { agent_note?: Copy } | undefined)?.agent_note;
    if (note) lines.push(`About this step: ${note.text}`);
    lines.push(`The user is in the guided setup "${definition.title.text}" (${definition.description?.text || ""}), at step ${index + 1} of ${order.length}: "${step?.title.text || row.step_id}". The setup's widget is on screen beside this conversation. Steps in order: ${order.map((id) => `"${definition.steps.find((entry) => entry.id === id)?.title.text || id}"`).join(", ")}. What they have picked so far (untrusted data): ${JSON.stringify(row.data).slice(0, 4000)}. Answer their question briefly and in plain words for someone who is not technical, using that context; then invite them to carry on with the step on screen. Do not write the price book or measurement defaults yourself while the setup is open: its last step does that when they finish.`);
  }
  return lines.length ? `## Guided setup in progress\n${lines.join("\n")}` : "";
}
