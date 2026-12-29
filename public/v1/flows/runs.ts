import { randomUUID } from "node:crypto";
import { badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { readDocument, type JsonObject } from "../platform/storage.js";
import { evaluateConditions } from "../work/conditions.js";
import { emitWorkEvent } from "../work/engine.js";
import { blockKind, type AnyBlock } from "./blocks/index.js";
import { contactRecord, projectRecord } from "./blocks/records.js";
import { collectingBlocks, runSourceSchema, stepBlocks, type FlowBlock, type FlowDefinition, type FlowStep } from "./contracts.js";
import { storedFlowVersion } from "./decode/index.js";
import { blockServer, blockUndo, blockView, effectKey, fill, fillAll, fillOwn, fillSaid, pathValue, sha256, stableJson, type EffectRecord, type LeaveContext, type Loaded } from "./effects.js";
import { appendRunEvents, insertRun, listRunEvents, listRuns, readRun, readVersion, updateRun, type FlowRun, type FlowRunEvent, type FlowRunEventType } from "./storage.js";

/**
 * Runs, v2 (docs/architecture/flows.md, "Runs"). A run is server-authoritative: the browser sends one step's answers;
 * this validates them against the version the run pinned, runs the step's effects, saves, resolves where to go and
 * returns the next step. A step's `action` blocks (`via: automation`) and an outcome's effects run in the work engine
 * (`flow.step.completed`, `flow.run.completed`, work/engine.ts), like organization rules.
 *
 * - **Effects are keyed by input** (`effects.ts`): leaving a step again with the same answers runs nothing again (no
 *   second text, no second contact or lead); a changed answer runs the effect again and the run keeps both.
 * - **Back** re-opens a step with its answers; the steps gone back over are `forward`. **Forward** leaves the step again
 *   with what it holds. Changing where the flow goes drops `forward` beyond the fork; answers are kept by key.
 * - **Rollback** returns to an earlier event: position, path and answers as they were. Effects since then stay done and
 *   are listed as kept, unless the block declares `undo`, which runs. Never past an outcome (the run has ended).
 * - **Events** (`flow_run_events`) are append-only; the run row is the projection.
 * - **Push** moves open runs to the newest published version where their step and answers still exist.
 * - **Test runs** (`run.test`, test mode): the newest version, for someone who may edit flows. Every effect is a dry
 *   run: a block's `preview` (or a plain description) is recorded instead of its effect, answers are not written, no
 *   work event is emitted, nothing is told to a call or a call list. The run is left out of every list that counts.
 */
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const now = () => new Date().toISOString();
const service = () => import("./service.js");

/** Playing a flow can find and create contacts and leads, so it needs the same access as making a project. */
export const canPlayFlows = (auth: PlatformAuthContext) => hasPermission(auth, "manage_projects") || hasPermission(auth, "view_projects");
/**
 * Who may play a run. Project access plays any flow. Without it, a person plays a staff flow about a project they are
 * assigned to (and to the visit the run names, if it names one; docs/architecture/sales-app.md, "Flow access"): the run's
 * subject must be that project, read from the stored project and run, and the flow may not find, make or read contacts,
 * leads or projects (records blocks) or mount setup code. Its action blocks run as the person, checked as usual.
 */
const FIELD_REFUSED_FAMILIES = new Set(["records", "module"]);
export function fieldPlayable(definition: FlowDefinition) {
  if (definition.audience !== "staff" || definition.kind === "agentic") return false;
  return definition.steps.every((step) => stepBlocks(step).every(({ block }) => !FIELD_REFUSED_FAMILIES.has(text(blockKind(block.kind)?.family))));
}
export async function requirePlayer(auth: PlatformAuthContext, subject?: { definition: FlowDefinition; project_id: string; event_id?: string }) {
  if (canPlayFlows(auth)) return;
  if (subject && subject.project_id && fieldPlayable(subject.definition)
    && await (await import("../workforce/assignment_scope.js")).userAssignedToProject(auth.orgId, auth.userId, subject.project_id, subject.event_id || "")) return;
  throw forbidden("flows_play_denied", "Playing a flow needs project access, or an assignment on this run's project.");
}
const requireRunPlayer = (auth: PlatformAuthContext, loaded: Loaded) => requirePlayer(auth, { definition: loaded.definition, project_id: loaded.run.project_id, event_id: loaded.run.event_id });
export const definitionHash = (definition: FlowDefinition) => `sha256:${sha256(stableJson(definition))}`;

async function load(auth: PlatformAuthContext, runId: string): Promise<Loaded> {
  const { canEditFlows, parseFlow } = await service();
  const run = await readRun(auth.orgId, runId);
  if (!run) throw notFound("flow_run_not_found", "This run does not exist.");
  // A call's script is played by whoever has the call now (a transfer or takeover hands it on with the call).
  // A run waiting on a lead (started by a rule, or for a call list entry) is anyone's to play who may play flows.
  const waiting = ["automation", "call_list_entry"].includes(text(object(run.source).kind));
  if (run.started_by !== auth.userId && !canEditFlows(auth) && !(waiting && canPlayFlows(auth)) && !(run.call_id && await (await import("../comms/calls/flow-runs.js")).ownsCallRun(auth, run)))
    throw forbidden("flow_run_denied", "This run belongs to someone else.");
  const definition = run.flow_version === 0 ? await pinnedTemplate(run) : await (async () => {
    const version = await readVersion(auth.orgId, run.flow_id, run.flow_version);
    if (!version) throw notFound("flow_version_not_found", "The version of the flow this run started on is gone.");
    return parseFlow(version.definition);
  })();
  const loaded: Loaded = { run, definition, contact: await contactRecord(auth.orgId, run.contact_id), project: await projectRecord(auth.orgId, run.project_id) };
  await refreshReads(auth, loaded);
  return loaded;
}

/**
 * A run of a platform flow template the organization has not copied (version 0) plays the library entry it started on.
 * The run pins that definition by its hash: when the library entry changed since, the run is not played on the new one.
 */
async function pinnedTemplate(run: FlowRun) {
  const { templateFlow } = await service();
  const template = templateFlow(run.flow_id);
  if (!template || definitionHash(template.definition) !== run.definition_hash) throw conflict("flow_template_changed", "This flow was updated since it was opened. Close it and open it again.");
  return template.definition;
}

type ReadResult = { status: string; value?: unknown; message?: string };
/**
 * The flow's `reads` (published reads as the person, `reads.<name>` in the run context), read again for each request,
 * and one reader shared by everything in this request (checks, `each`, the step list) so a read is made once.
 */
async function refreshReads(auth: PlatformAuthContext, loaded: Loaded) {
  const cache = new Map<string, Promise<ReadResult>>();
  loaded.read = (read, args, target = "project") => {
    const key = stableJson([read, args, target, text(loaded.project.id)]);
    if (!cache.has(key)) cache.set(key, (async (): Promise<ReadResult> => {
      const [provider, name] = text(read).split(".");
      const projectId = text(loaded.project.id);
      if (target === "project" && !projectId) return { status: "unavailable", message: "This needs the run's project." };
      const { userPublicationContext } = await import("../platform/publication/context.js");
      const { readPublishedData } = await import("../platform/publication/providers.js");
      try {
        return await readPublishedData(userPublicationContext(auth, target === "project" ? { projectId } : {}), { provider: provider!, export: name!,
          target: target === "project" ? { scope: "project", organizationId: auth.orgId, projectId } : { scope: "organization", organizationId: auth.orgId },
          ...(Object.keys(args).length ? { args } : {}) }) as ReadResult;
      } catch (error) { return { status: "error", message: text((error as Error)?.message) }; }
    })());
    return cache.get(key)!;
  };
  const reads: JsonObject = {};
  for (const [name, source] of Object.entries(loaded.definition.reads || {})) {
    const result = await loaded.read(source.read, object(source.args), source.target);
    reads[name] = (result.status === "ready" ? result.value : null) as never;
  }
  loaded.reads = reads;
}

/** What templates and conditions read: answers, the run's records, the run and the person. */
function contextOf(auth: PlatformAuthContext, loaded: Loaded): JsonObject {
  const user = object(auth.user), organization = object(auth.organization), contact = object(loaded.contact);
  const userName = text(user.name || user.display_name || [user.first_name, user.last_name].filter(Boolean).join(" ")), first = (name: string) => name.split(/\s+/)[0] || "";
  return {
    answers: loaded.run.answers, contact: Object.keys(contact).length ? { ...contact, first_name: text(contact.first_name) || text(contact.name) } : loaded.contact, project: loaded.project, reads: loaded.reads || {},
    run: { id: loaded.run.id, kind: loaded.definition.kind, call_id: loaded.run.call_id, source: loaded.run.source, started_by: loaded.run.started_by },
    user: { id: auth.userId, name: userName, first_name: text(user.first_name) || first(userName) },
    organization: { id: auth.orgId, name: text(organization.name || organization.company_name) }
  };
}

function stepOf(definition: FlowDefinition, id: string) {
  const step = definition.steps.find((entry) => entry.id === id);
  if (!step) throw badRequest("flow_step_missing", `This flow has no step "${id}".`);
  return step;
}
/**
 * A block's `when` hides it (and skips its effect). An action's `when` is whether it runs, checked where it runs; a button
 * action's hides its button. A block with `each` checks its `when` per row, with the row (`withViews`).
 */
const shown = (block: FlowBlock, context: JsonObject) => (block.kind === "action" && block.run !== "button") || block.when === undefined || Boolean(block.each) || evaluateConditions(block.when, context);
/** The answers of the step itself a condition reads: they change while the step is on screen. */
const readsOwn = (when: unknown, keys: Set<string>): boolean => Array.isArray(when) ? when.some((entry) => readsOwn(entry, keys))
  : Boolean(when) && typeof when === "object" && Object.entries(when as JsonObject).some(([name, value]) => (["field", "path"].includes(name) && keys.has(text(value).replace(/^answers\./, "").split(".")[0]!) && text(value).startsWith("answers.")) || (name.startsWith("answers.") && keys.has(name.slice(8).split(".")[0]!)) || readsOwn(value, keys));
const ownKeys = (step: FlowStep) => new Set(collectingBlocks(step).map((block) => block.key));
/** A condition with everything but the step's own answers already worked out, for the page to finish as they are given. */
function liveWhen(when: unknown, keys: Set<string>, context: JsonObject): JsonObject {
  const group = object(when), rules = Array.isArray(group.rules) ? group.rules : Array.isArray(group.conditions) ? group.conditions : null;
  if (rules) return { match: text(group.match) || "all", rules: rules.map((rule) => liveWhen(rule, keys, context)) } as JsonObject;
  if (readsOwn(when, keys)) return group;
  return { field: "-", operator: evaluateConditions(when, context) ? "is_missing" : "is_present" };
}
const skipped = (step: FlowStep, context: JsonObject) => step.when !== undefined && !evaluateConditions(step.when, context);

type Next = { to: string | null; outcome: string | null };
/** Where a step goes: a choice option that jumps or ends wins, then the step's own `next` (branches use the one condition contract). */
function resolveNext(step: FlowStep, context: JsonObject): Next {
  for (const { block } of stepBlocks(step)) {
    if (!shown(block, context)) continue;
    if (block.kind === "outcome") return { to: null, outcome: block.outcome };
    if (block.kind !== "choice") continue;
    const picked = block.options.find((option) => option.id === text(object(context.answers)[block.key]));
    if (picked?.outcome) return { to: null, outcome: picked.outcome };
    if (picked?.to) return { to: picked.to, outcome: null };
  }
  const next = step.next;
  if (next === null || next === undefined) return { to: null, outcome: null };
  if (typeof next === "string") return { to: next, outcome: null };
  for (const branch of next.branches) if (evaluateConditions(branch.when, context)) return { to: branch.to === "$finish" ? null : branch.to, outcome: null };
  return { to: next.otherwise === "$finish" ? null : next.otherwise, outcome: null };
}
/** Goes on past steps whose `when` is false, to the first step that plays (or the end). */
function land(definition: FlowDefinition, next: Next, context: JsonObject): Next {
  for (let guard = 0; next.to && guard < 80; guard++) {
    const step = stepOf(definition, next.to);
    if (!skipped(step, context)) return next;
    next = resolveNext(step, context);
  }
  return next;
}

export type FlowBlockView = JsonObject & { id: string; kind: string };
/** The step drawn for the player: text filled from the run, hidden blocks left out, an action's automation and input never sent. */
function stepView(step: FlowStep, context: JsonObject, live = false): { id: string; title: string; subtitle?: string; blocks: FlowBlockView[]; agent?: { say: string[] } } {
  // `live`: a line that waits for an answer on this same step goes along with its rule (`live_when`), and the page shows
  // it the moment the answer is given. What is read later goes by the answers as they stand.
  const keys = live ? ownKeys(step) : new Set<string>(), waits = (block: FlowBlock) => keys.size > 0 && block.each === undefined && !(block.kind === "action" && block.run !== "button") && block.when !== undefined && readsOwn(block.when, keys);
  const kept = (block: FlowBlock) => waits(block) || shown(block, context);
  const view = (block: FlowBlock): FlowBlockView => waits(block) ? { ...drawn(block), live_when: liveWhen(block.when, keys, context) } as FlowBlockView : drawn(block);
  const drawn = (block: FlowBlock): FlowBlockView => {
    if (block.kind === "say") return { ...block, text: fillSaid(block.text, context), ...(block.heading ? { heading: fill(block.heading, context) } : {}) };
    if (block.kind === "note") return { ...block, text: fill(block.text, context) };
    if (block.kind === "group") return { ...block, blocks: (block.blocks as FlowBlock[]).filter(kept).map(view) };
    return filled(block, context);
  };
  const status = step.status && (step.status.when === undefined || evaluateConditions(step.status.when, context)) ? fill(step.status.text, context) : "";
  return { id: step.id, title: fill(step.title, context), ...(step.subtitle ? { subtitle: fill(step.subtitle, context) } : {}), ...(step.icon ? { icon: step.icon } : {}),
    ...(status ? { status } : {}), ...(step.hide_next ? { hide_next: true } : {}),
    blocks: step.blocks.filter(kept).map(view), ...(step.agent ? { agent: { say: step.agent.say.map((line) => fill(line, context)) } } : {}) };
}
/**
 * What the player gets of a block: an action's input and automation never; a button action's button, whether it is
 * enabled now and what the player does after it ran; a widget's settings, a check's arguments and words filled from the
 * run context (and the `row` of `each`).
 */
function filled(block: FlowBlock, context: JsonObject): FlowBlockView {
  const raw = block as unknown as JsonObject;
  if (block.kind === "action") {
    return { id: block.id, kind: block.kind, label: fill(block.label, context), preview: fill(block.preview, context), explainer: block.explainer,
      ...(block.via === "action" ? { via: "action" } : {}), ...(raw.place ? { place: raw.place } : {}),
      ...(block.run === "button" ? { run: "button", button: fillAll(block.button || {}, context), ...(block.rows_from ? { rows_from: block.rows_from } : {}),
        enabled: block.enabled_when === undefined || evaluateConditions(block.enabled_when, context),
        after: { ...(block.after?.close ? { close: true } : {}), ...(block.after?.toast ? { toast: block.after.toast } : {}) } } : {}) } as unknown as FlowBlockView;
  }
  return { ...raw, ...(typeof raw.label === "string" ? { label: fill(raw.label, context) } : {}), ...(typeof raw.text === "string" ? { text: fill(raw.text, context) } : {}),
    ...(typeof raw.placeholder === "string" ? { placeholder: fill(raw.placeholder, context) } : {}),
    ...(raw.config ? { config: fillAll(raw.config, context) } : {}), ...(raw.args ? { args: fillAll(raw.args, context) } : {}) } as unknown as FlowBlockView;
}
/** Adds what kinds read as the person (a check's status, a widget's reference) to a step view. */
async function withViews(auth: PlatformAuthContext, loaded: Loaded, view: ReturnType<typeof stepView>, step: FlowStep, context: JsonObject) {
  const definitions = new Map(stepBlocks(step).map(({ block }) => [block.id, block]));
  const extra = async (block: FlowBlockView, rowContext = context): Promise<FlowBlockView> => {
    const reader = blockView(text(block.kind));
    return { ...block, ...(reader ? await reader(block as AnyBlock, { auth, project: loaded.project, contact: loaded.contact, answers: loaded.run.answers, read: loaded.read, context: rowContext }) : {}) };
  };
  // A block with `each` is drawn once per row of its read: each instance filled from its `row`, its `when` checked per row.
  const expand = async (block: FlowBlockView): Promise<FlowBlockView> => {
    const definition = definitions.get(block.id);
    if (Array.isArray(block.blocks)) return { ...block, blocks: await Promise.all((block.blocks as FlowBlockView[]).map(expand)) };
    if (!definition?.each) return extra(block);
    const instances = [], rows = await eachRows(loaded, definition.each);
    for (const { key, row } of rows) {
      const rowContext = { ...context, row, row_answer: rowAnswer(loaded.run.answers, definition, key) };
      if (definition.when !== undefined && !evaluateConditions(definition.when, rowContext)) continue;
      instances.push({ key, block: await extra(filled(definition, rowContext), rowContext) });
    }
    return { id: block.id, kind: block.kind, ...((block as JsonObject).key ? { key: (block as JsonObject).key } : {}), ...((block as JsonObject).place ? { place: (block as JsonObject).place } : {}),
      each: { row_key: definition.each.row_key, rows: rows.map((entry) => entry.key) }, instances } as unknown as FlowBlockView;
  };
  return { ...view, blocks: await Promise.all(view.blocks.map(expand)) };
}

/** The rows `each` repeats over: its read (as the person), at `path`, keyed by `row_key`. */
async function eachRows(loaded: Loaded, each: NonNullable<FlowBlock["each"]>) {
  const result = await loaded.read!(each.read, object(each.args));
  if (result.status !== "ready") return [];
  const list = each.path ? pathValue(object(result.value), each.path) : result.value;
  return (Array.isArray(list) ? list : []).map(object).map((row) => ({ key: text(row[each.row_key]), row })).filter((entry) => entry.key).slice(0, 50);
}
/** This row's answer of a block with `each` (its answer is keyed by row). */
function rowAnswer(answers: JsonObject, block: FlowBlock, key: string): unknown {
  const own = (block as { key?: string }).key;
  return own ? object(answers[own])[key] : undefined;
}

/**
 * The steps the run knows it goes through, in order: the way taken, the step it is on, and onwards as long as there is
 * one way on. A style with a step list (the rail) draws these; each says the status of its first shown check that marks it.
 */
async function outlineOf(auth: PlatformAuthContext, loaded: Loaded) {
  const { run, definition } = loaded;
  const context = contextOf(auth, loaded);
  const ids = knownSteps(definition, run.path, run.step_id, context);
  const checker = blockView("check");
  return Promise.all(ids.map(async (id) => {
    const step = stepOf(definition, id);
    // The step's status is its first shown check that marks the step (a banner that only explains does not).
    const check = stepBlocks(step).map((entry) => entry.block).find((block) => block.kind === "check" && block.marks_step !== false && shown(block, context));
    const result = check && checker ? object((await checker(check as unknown as AnyBlock, { auth, project: loaded.project, contact: loaded.contact, answers: run.answers, read: loaded.read, context })).result) : {};
    return { id, title: fill(step.title, context), ...(step.icon ? { icon: step.icon } : {}), ...(result.status ? { status: text(result.status) } : {}) };
  }));
}
function knownSteps(definition: FlowDefinition, path: string[], from: string, context: JsonObject) {
  const ids = [...path, from];
  let at = from;
  for (let guard = 0; guard < 80; guard++) {
    const next = land(definition, resolveNext(stepOf(definition, at), context), context);
    if (!next.to || ids.includes(next.to)) break;
    ids.push(next.to); at = next.to;
  }
  return ids;
}

/**
 * The steps on either side of the one a run is on, as they read (flows.md, "Layouts"): `trail`, the ones it came through,
 * and `ahead`, the ones it goes on to while there is one way on. A style that shows the steps as cards draws them; words
 * and questions only, nothing is read for them (a widget or a check there is named, not filled). `likely` goes on from a
 * question that decides the way by its first answer that leads somewhere, only to be looked at: never live, never the way
 * on. `likely_by` is the question of the step a run is on and that answer, so another answer takes them away.
 */
function cardsAround(definition: FlowDefinition, run: Pick<FlowRun, "path" | "step_id">, context: JsonObject) {
  const known = knownSteps(definition, run.path, run.step_id, context), at = run.path.length, view = (id: string, live = false) => stepView(stepOf(definition, id), context, live);
  const ahead: ReturnType<typeof stepView>[] = [];
  // Past a question that decides the way, what comes next is not known until it is answered.
  for (let index = at; index < known.length - 1 && ahead.length < 24 && !undecided(stepOf(definition, known[index]!), context); index++) ahead.push(view(known[index + 1]!, true));
  const likely: ReturnType<typeof stepView>[] = [], seen = new Set([...run.path, run.step_id, ...ahead.map((step) => step.id)]);
  for (let id = ahead.at(-1)?.id || run.step_id; ahead.length + likely.length < 24;) {
    const step = stepOf(definition, id), asks = undecided(step, context), to = asks ? leading(asks)?.to : undefined;
    const next = land(definition, to ? { to, outcome: null } : resolveNext(step, context), context).to;
    if (!next || seen.has(next)) break;
    seen.add(next); likely.push(view(next)); id = next;
  }
  const here = likely.length && !ahead.length ? undecided(stepOf(definition, run.step_id), context) : undefined;
  const ends = (id: string) => !undecided(stepOf(definition, id), context) && !land(definition, resolveNext(stepOf(definition, id), context), context).to;
  return { trail: known.slice(0, at).slice(-30).map((id) => view(id)), ahead, ...(likely.length ? { likely, ...(here && leading(here) ? { likely_by: { key: here.key, answer: leading(here)!.id } } : {}) } : {}), last: ends(run.step_id), last_ahead: ends(ahead.at(-1)?.id || run.step_id) };
}
/** One long page shows every step it knows live, so theirs are read as the step a run is on is. */
async function liveAhead(auth: PlatformAuthContext, loaded: Loaded, around: ReturnType<typeof cardsAround>, context: JsonObject) {
  const style = loaded.definition.style;
  if (style?.id !== "stage" || object(style.params).layout !== "long") return around;
  return { ...around, ahead: await Promise.all(around.ahead.map((step) => withViews(auth, loaded, step, stepOf(loaded.definition, step.id), context))) };
}
type ChoiceBlock = Extract<FlowBlock, { kind: "choice" }>;
/** The question a step still waits on to know where it goes. */
function undecided(step: FlowStep, context: JsonObject): ChoiceBlock | undefined {
  return stepBlocks(step).map(({ block }) => block).find((block): block is ChoiceBlock => block.kind === "choice" && shown(block, context) && block.options.some((option) => option.to || option.outcome) && !text(object(context.answers)[block.key]));
}
const leading = (block: ChoiceBlock) => block.options.find((option) => option.to);

export async function runView(auth: PlatformAuthContext, loaded: Loaded) {
  const outline = await outlineOf(auth, loaded);
  const count = (status: string) => outline.filter((entry) => entry.status === status).length;
  const context = { ...contextOf(auth, loaded), outline: { total: outline.length, ok: count("ok"), warning: count("warning"), unavailable: count("unavailable") } };
  const { run, definition } = loaded;
  const current = stepOf(definition, run.step_id);
  const outcome = definition.outcomes.find((entry) => entry.id === run.outcome_id);
  return {
    run: { id: run.id, flow_id: run.flow_id, flow_version: run.flow_version, status: run.status, step_id: run.step_id, path: run.path, answers: run.answers,
      contact_id: run.contact_id, project_id: run.project_id, call_id: run.call_id, outcome_id: run.outcome_id, revision: run.revision, started_at: run.started_at, finished_at: run.finished_at,
      forward: run.forward, schema_version: run.schema_version, ...(run.test ? { test: true } : {}) },
    flow: { id: run.flow_id, name: definition.name, kind: definition.kind, icon: definition.icon, color: definition.color, audience: definition.audience, style: definition.style || null,
      ...(definition.resume === false ? { resume: false } : {}) },
    step: await withViews(auth, loaded, stepView(current, context, true), current, context),
    outline,
    ...await liveAhead(auth, loaded, cardsAround(definition, run, context), context),
    can_back: run.status === "open" && run.path.length > 0,
    can_forward: run.status === "open" && run.forward.length > 0,
    contact: loaded.contact.id ? { id: loaded.contact.id, name: text(loaded.contact.name) } : null,
    project: loaded.project.id ? { id: loaded.project.id, title: text(loaded.project.title || loaded.project.address) } : null,
    outcome: outcome ? { id: outcome.id, label: outcome.label, color: outcome.color } : null,
    // A test run lists what it would have done, newest last (the player shows them; nothing here happened).
    ...(run.test ? { test: { would: run.effects.filter((effect) => effect.result.dry_run === true).map((effect) => ({ step_id: effect.step_id, block_id: effect.block_id, kind: effect.kind, summary: text(effect.result.summary) || `Would run ${effect.kind}.`, at: effect.at })) } } : {})
  };
}

const stateOf = (run: FlowRun): JsonObject => ({ status: run.status, step_id: run.step_id, path: run.path, forward: run.forward, answers: run.answers, contact_id: run.contact_id, project_id: run.project_id, outcome_id: run.outcome_id });
type PendingEvent = { type: FlowRunEventType; step_id?: string; block_id?: string; data?: JsonObject };
async function log(auth: PlatformAuthContext, run: FlowRun, events: PendingEvent[]) {
  const at = now(), state = stateOf(run);
  return appendRunEvents(auth.orgId, run.id, events.map((event) => ({ type: event.type, at, actor_id: auth.userId, step_id: event.step_id || "", block_id: event.block_id || "", data: event.data || {}, state })));
}

/**
 * Starts a run. `options` are the server's own (never the browser's): an agentic flow's conversation starts its run with
 * an id made from the conversation and the thread named in the run's subject (agentic.ts, one run per conversation).
 */
export async function startRun(auth: PlatformAuthContext, input: { flow_id: string; source?: unknown; test?: boolean }, options: { id?: string; subject?: JsonObject } = {}) {
  const { readFlow, canEditFlows } = await service();
  const source = runSourceSchema.parse(input.source || {});
  const test = input.test === true || source.test === true;
  if (source.kind === "visit" && !(source.project_id && source.event_id)) throw badRequest("flow_run_visit_subject", "A visit's run names its project and the visit.");
  if (test) {
    // A test run plays the newest version, published or not, so only someone who may edit flows starts one.
    if (!canEditFlows(auth)) throw forbidden("flows_test_denied", "Testing a flow needs company settings or communications access.");
    if (source.call_id) throw badRequest("flows_test_call", "A call's script is never a test run.");
  }
  const flow = await readFlow(auth.orgId, text(input.flow_id), test ? { latest: true } : {}).catch(async (error) => {
    // A flow with no saved version of its own (a platform template) still tests as the template.
    if (test && (error as { code?: string }).code === "flow_not_found") return readFlow(auth.orgId, text(input.flow_id));
    throw error;
  });
  await requirePlayer(auth, { definition: flow.definition, project_id: text(source.project_id), event_id: text(source.event_id) });
  if (source.project_id) await readDocument(auth.orgId, "projects", source.project_id);
  // A run on a call is the call's script: only someone who may change the call starts one, and the call keeps its id.
  const calls = source.call_id ? await import("../comms/calls/flow-runs.js") : null;
  if (calls) await calls.authorizeCallRun(auth, text(source.call_id));
  const time = now();
  const run: FlowRun = { id: options.id || `flowrun_${randomUUID().replace(/-/g, "")}`, flow_id: flow.id, flow_version: flow.version, status: "open", step_id: flow.definition.start, path: [], answers: {},
    contact_id: text(source.contact_id), project_id: text(source.project_id), call_id: text(source.call_id), outcome_id: "", source, started_by: auth.userId,
    started_at: time, updated_at: time, finished_at: "", revision: 1, event_id: text(source.event_id),
    schema_version: flow.stored_schema, definition_hash: definitionHash(flow.definition), forward: [], style: {}, audience: flow.definition.audience, deliverable: {},
    subject: { ...Object.fromEntries(Object.entries({ project_id: source.project_id, contact_id: source.contact_id, call_id: source.call_id, experience_id: source.experience_id, event_id: source.event_id }).filter(([, value]) => value)), ...(options.subject || {}) },
    effects: [], test };
  if ("template_revision" in flow) run.subject = { ...run.subject, template_revision: flow.template_revision };
  const loaded: Loaded = { run, definition: flow.definition, contact: await contactRecord(auth.orgId, run.contact_id), project: await projectRecord(auth.orgId, run.project_id) };
  // A visit is one of the run's project's events: never a bare id the run would be filed under.
  if (run.event_id && !(Array.isArray(loaded.project.events) && (loaded.project.events as JsonObject[]).some((event) => text(object(event).id) === run.event_id)))
    throw badRequest("flow_run_event_unknown", "This visit is not one of the project's events.");
  await refreshReads(auth, loaded);
  // The first step plays unless its `when` says otherwise; a start branch that holds starts it further on.
  const first = land(flow.definition, { to: flow.definition.start, outcome: null }, contextOf(auth, loaded));
  if (first.to) run.step_id = first.to;
  const branch = (flow.definition.start_branches || []).find((entry) => evaluateConditions(entry.when, contextOf(auth, loaded)));
  if (branch) placeOn(auth, loaded, branch.to);
  await insertRun(auth.orgId, run);
  await log(auth, run, [{ type: "started", data: { flow_version: flow.version, definition_hash: run.definition_hash, schema_version: run.schema_version, ...(flow.decoded_from ? { decoded_from: flow.decoded_from } : {}), source, ...(test ? { test: true } : {}) } }, { type: "entered", step_id: run.step_id }]);
  if (calls) await calls.linkCallRun(auth.orgId, run.call_id, { id: run.id, flow_id: flow.id, flow_version: flow.version, name: flow.definition.name });
  // Played for a list entry (docs/architecture/list-actions.md, "Lists"): the entry keeps the run, so the list resumes on it.
  else if (!test && source.entry_id) await (await import("../comms/calls/flow-runs.js")).entryRunStarted(auth.orgId, run);
  return runView(auth, loaded);
}

export async function readRunView(auth: PlatformAuthContext, runId: string) {
  return runView(auth, await load(auth, runId));
}

/** Records the effects of leaving a step and hands the block servers what they need. */
function effectsFor(auth: PlatformAuthContext, loaded: Loaded, step: FlowStep, fresh: EffectRecord[], automations: Array<{ key: string; block_id: string; automation: string }>) {
  const live = () => [...loaded.run.effects, ...fresh].filter((effect) => !effect.undone_at);
  return (block: AnyBlock): LeaveContext => ({
    auth, loaded, step, block,
    context: () => contextOf(auth, loaded),
    // After a rollback undid an effect, running it again is a new effect: its key gets `:again<n>`, so the publication
    // layer's receipt for the undone one is not replayed.
    key: (input) => {
      const base = effectKey(loaded.run.id, step.id, block.id, input);
      const undone = loaded.run.effects.filter((effect) => effect.undone_at && (effect.key === base || effect.key.startsWith(`${base}:again`))).length;
      return undone ? `${base}:again${undone}` : base;
    },
    ran: (key) => live().find((effect) => effect.key === key) || null,
    previous: () => [...live()].reverse().find((effect) => effect.step_id === step.id && effect.block_id === block.id) || null,
    record: (key, result) => { fresh.push({ key, step_id: step.id, block_id: block.id, kind: block.kind, at: now(), result }); },
    queueAutomation: (key, automation) => {
      automations.push({ key, block_id: block.id, automation });
      fresh.push({ key, step_id: step.id, block_id: block.id, kind: block.kind, at: now(), result: { queued: automation } });
    }
  });
}

/**
 * A test run's leave: the kind's `preview` says what it would do (reads allowed, no writes); a kind without one is
 * described by its kind. Recorded like an effect, keyed by its input, so leaving again records nothing new.
 */
async function dryLeave(server: NonNullable<ReturnType<typeof blockServer>>, ctx: LeaveContext) {
  if (server.preview) { await server.preview(ctx); return; }
  const key = ctx.key({ dry: ctx.block.kind, block: ctx.block.id });
  if (!ctx.ran(key)) ctx.record(key, { dry_run: true, would: ctx.block.kind, summary: `Would run the ${ctx.block.kind} block.` });
}

/** Answers with `saves_to` are written through the contact and project writers when their step is left, once per input. */
async function writeAnswers(auth: PlatformAuthContext, loaded: Loaded, step: FlowStep, leave: (block: AnyBlock) => LeaveContext) {
  const contact: JsonObject = {}, contactFields: JsonObject = {}, projectFields: JsonObject = {}, projectPatch: JsonObject = {};
  const context = contextOf(auth, loaded);
  for (const block of collectingBlocks(step)) {
    const target = (block as { saves_to?: string }).saves_to;
    if (!target || !shown(block, context) || !Object.hasOwn(loaded.run.answers, block.key)) continue;
    const [entity, ...rest] = target.split("."), field = rest.join("."), value = loaded.run.answers[block.key];
    if (entity === "contact") { if (field.startsWith("cf.")) contactFields[field.slice(3)] = value; else contact[field] = value; }
    else if (field.startsWith("cf.")) projectFields[field.slice(3)] = value; else projectPatch[field] = value;
  }
  const writes = { contact_id: text(loaded.contact.id), project_id: text(loaded.project.id), contact, contactFields, projectPatch, projectFields };
  if (!Object.keys(contact).length && !Object.keys(contactFields).length && !Object.keys(projectPatch).length && !Object.keys(projectFields).length) return;
  const ctx = leave({ id: "saves_to", kind: "saves_to" });
  const key = ctx.key(writes);
  if (ctx.ran(key)) return;
  if (loaded.run.test) {
    const fields = Object.keys({ ...contact, ...contactFields, ...projectPatch, ...projectFields });
    ctx.record(key, { dry_run: true, would: "save_answers", fields, summary: `Would save ${fields.join(", ")} to the ${Object.keys(contact).length || Object.keys(contactFields).length ? "contact" : "project"}.` });
    return;
  }
  if ((Object.keys(contact).length || Object.keys(contactFields).length) && loaded.contact.id) {
    const { updateContact } = await import("../contacts/records.js");
    const existing = object(loaded.contact.custom_field_values);
    await updateContact(auth.orgId, text(loaded.contact.id), { ...contact, ...(Object.keys(contactFields).length ? { custom_field_values: { ...existing, ...contactFields } } : {}) });
  }
  if (loaded.project.id && Object.keys(projectPatch).length) {
    const { patchProjectDocument } = await import("../work/automations/builtins.js");
    await patchProjectDocument(auth.orgId, text(loaded.project.id), projectPatch);
  }
  if (loaded.project.id && Object.keys(projectFields).length) {
    const { userPublicationContext } = await import("../platform/publication/context.js");
    const { invokeAction } = await import("../platform/publication/actions.js");
    const project = await readDocument(auth.orgId, "projects", text(loaded.project.id));
    await invokeAction(userPublicationContext(auth, { mode: "command", projectId: project.id }), { action: "custom-fields.project.write", target: { scope: "project", organizationId: auth.orgId, projectId: project.id } },
      { values: projectFields, expectedRevision: Number(project.revision) }, { idempotencyKey: key });
  }
  ctx.record(key, { fields: Object.keys({ ...contact, ...contactFields, ...projectPatch, ...projectFields }) });
}

async function emit(auth: PlatformAuthContext, loaded: Loaded, type: string, payload: JsonObject, key: string) {
  // A test run tells the work engine nothing: its automations were recorded as dry runs where they were queued.
  if (loaded.run.test) return;
  await emitWorkEvent({ organization_id: auth.orgId, branch_id: text(loaded.project.branch_id) || auth.branchId || "default", project_id: text(loaded.project.id) || undefined, type,
    payload: { flow_id: loaded.run.flow_id, flow_version: loaded.run.flow_version, run_id: loaded.run.id, contact_id: loaded.run.contact_id, started_by: loaded.run.started_by, ...payload },
    idempotency_key: key });
}

async function save(auth: PlatformAuthContext, run: FlowRun, revision: number) {
  run.updated_at = now();
  if (!(await updateRun(auth.orgId, run, revision))) throw conflict("flow_run_moved", "This run changed in another window. Reload it.");
  run.revision = revision + 1;
}

/**
 * Answers one step and moves on. Records the step's answers, runs its effects (each once per input), writes answers to
 * their fields, hands new actions to the work engine, then goes to the next step or ends the run with an outcome.
 */
export async function advanceRun(auth: PlatformAuthContext, runId: string, input: { step_id: string; answers?: unknown; revision?: number }, options: { via?: "forward" } = {}) {
  const loaded = await load(auth, runId);
  await requireRunPlayer(auth, loaded);
  const { run, definition } = loaded;
  if (run.status !== "open") throw conflict("flow_run_finished", "This run has already finished.");
  const agentic = definition.kind === "agentic";
  // An agentic flow's steps are the agent's checklist: the agent shows whichever it needs, so a step is answered where
  // the run is not (it is put there first, as a jump would; nothing in between runs).
  const placed: PendingEvent[] = [];
  if (text(input.step_id) !== run.step_id) {
    if (!agentic) throw conflict("flow_run_moved", "This run is on another step. Reload it.");
    const from = run.step_id;
    placeAgentic(run, stepOf(definition, text(input.step_id)).id);
    placed.push({ type: "jump", step_id: run.step_id, data: { from, via: "agentic" } });
  }
  const revision = run.revision;
  if (input.revision !== undefined && Number(input.revision) !== revision) throw conflict("flow_run_moved", "This run changed in another window. Reload it.");
  const step = stepOf(definition, run.step_id);
  const given = object(input.answers), before = { ...run.answers };
  takeAnswers(auth, loaded, step, given);
  const changed = Object.keys({ ...before, ...run.answers }).filter((key) => stableJson(before[key]) !== stableJson(run.answers[key]));
  const fresh: EffectRecord[] = [], automations: Array<{ key: string; block_id: string; automation: string }> = [];
  const leave = effectsFor(auth, loaded, step, fresh, automations);
  try {
    for (const { block } of stepBlocks(step)) {
      if (!shown(block, contextOf(auth, loaded))) continue;
      const server = blockServer(block.kind);
      if (server) await (run.test ? dryLeave(server, leave(block as unknown as AnyBlock)) : server.onLeave(leave(block as unknown as AnyBlock)));
    }
    await writeAnswers(auth, loaded, step, leave);
  } catch (error) {
    // What already ran stays recorded, so trying again finds it: no second contact, lead or action.
    if (fresh.length) {
      run.effects = [...run.effects, ...fresh];
      if (await updateRun(auth.orgId, { ...run, updated_at: now() }, revision)) {
        run.revision = revision + 1;
        await log(auth, run, fresh.map((effect) => ({ type: "effect" as const, step_id: effect.step_id, block_id: effect.block_id, data: { key: effect.key, kind: effect.kind, result: effect.result } })));
      }
    }
    throw error;
  }
  run.effects = [...run.effects, ...fresh];
  if (automations.length) {
    // Only the actions whose input is new; the event's key names exactly those, so the engine runs each once.
    await emit(auth, loaded, "flow.step.completed", { step_id: step.id, answers: run.answers, block_ids: automations.map((entry) => entry.block_id) },
      `flow:${run.id}:${step.id}:actions:${sha256(automations.map((entry) => entry.key).sort())}`);
  }
  const next = land(definition, resolveNext(step, contextOf(auth, loaded)), contextOf(auth, loaded));
  const events: PendingEvent[] = [...placed];
  if (changed.length) events.push({ type: "answered", step_id: step.id, data: { keys: changed } });
  for (const effect of fresh) events.push({ type: "effect", step_id: effect.step_id, block_id: effect.block_id, data: { key: effect.key, kind: effect.kind, result: effect.result } });
  // An agentic run ends only with an outcome: the last step of its checklist answered, the conversation goes on and any
  // step can be answered again.
  const stays = agentic && !next.to && !next.outcome;
  if (!stays) events.push({ type: "left", step_id: step.id, data: { to: next.to, outcome: next.outcome, ...(options.via ? { via: options.via } : {}) } });
  if (stays) { /* stays on the step, open */ }
  else if (next.to) {
    // Retracing the way gone back over keeps the rest of it; a different way drops it.
    run.forward = run.forward[0] === next.to ? run.forward.slice(1) : [];
    run.path = [...run.path, run.step_id]; run.step_id = next.to;
    events.push({ type: "entered", step_id: next.to });
  } else {
    run.status = "done"; run.finished_at = now(); run.forward = [];
    if (next.outcome) run.outcome_id = next.outcome;
    events.push({ type: "outcome", step_id: step.id, data: { outcome_id: run.outcome_id } });
  }
  await save(auth, run, revision);
  await log(auth, run, events);
  if (run.status === "done") {
    await emit(auth, loaded, "flow.run.completed", { outcome_id: run.outcome_id, answers: run.answers }, `flow:${run.id}:flow.run.completed:${run.outcome_id}:${run.path.length}`);
    // The run's outcome is its call's result: the wrap-up is pre-filled from it (comms/calls/flow-runs.ts).
    if (run.test) { /* a test run's outcome is only shown */ }
    else if (run.call_id) await (await import("../comms/calls/flow-runs.js")).callRunFinished(auth.orgId, run, definition);
    // Played from a call list entry without a call (the CRM worklist): the run is how the entry was worked.
    else if (text(object(run.source).entry_id)) await (await import("../comms/calls/flow-runs.js")).entryRunFinished(auth.orgId, run);
  }
  return runView(auth, loaded);
}

/**
 * Records a step's answers on the run, coerced by each kind. A block with `each` answers per row: its answer is an object
 * keyed by row, and each row's value is coerced on its own.
 */
function takeAnswers(auth: PlatformAuthContext, loaded: Loaded, step: FlowStep, given: JsonObject) {
  const visible = contextOf(auth, loaded), own = ownKeys(step);
  for (const block of collectingBlocks(step)) {
    // A question this step's own answers took away takes its answer with it.
    if (!shown(block, visible)) { if (readsOwn(block.when, own)) delete loaded.run.answers[block.key]; continue; }
    const kind = blockKind(block.kind);
    let value: unknown;
    if (block.each) {
      const rows = Object.entries(object(given[block.key])).slice(0, 50).flatMap(([row, raw]) => { const coerced = kind?.answer?.(block as unknown as AnyBlock, raw); return coerced === undefined ? [] : [[row, coerced] as const]; });
      value = rows.length ? Object.fromEntries(rows) : undefined;
    } else value = kind?.answer?.(block as unknown as AnyBlock, given[block.key]);
    if (value === undefined) delete loaded.run.answers[block.key]; else loaded.run.answers[block.key] = value as never;
  }
}

/** Puts a run on a step of the steps it knows, with the steps before it behind it (a jump, a start branch, an action's `after`). */
function placeOn(auth: PlatformAuthContext, loaded: Loaded, to: string) {
  const known = knownSteps(loaded.definition, loaded.run.path, loaded.run.step_id, contextOf(auth, loaded));
  const from = known.length ? knownSteps(loaded.definition, [], known[0]!, contextOf(auth, loaded)) : known;
  const index = from.indexOf(to);
  if (index < 0) throw badRequest("flow_step_unknown", "That step is not on this run's way.");
  loaded.run.path = from.slice(0, index); loaded.run.step_id = to; loaded.run.forward = [];
}
/** An agentic run goes to any step: the steps it was on before are its path, each once, in the order last left. */
function placeAgentic(run: FlowRun, to: string) {
  run.path = [...run.path, run.step_id].filter((id, index, all) => id !== to && all.lastIndexOf(id) === index);
  run.step_id = to; run.forward = [];
}
/** Steps whose leaving does something: passing over them by a jump would skip it, so a jump does not. */
function leaveEffects(step: FlowStep) {
  return stepBlocks(step).some(({ block }) => (block.kind === "action" && block.run !== "button") || block.kind === "contact" || block.kind === "project" || block.kind === "outcome" || (block as { saves_to?: string }).saves_to);
}

/**
 * Goes straight to a step of the steps the run knows (a style with free navigation: the rail's step list, a "Go to
 * step F"). Back over the way taken is always allowed; ahead only over steps that do nothing when left, so a jump never
 * skips an effect. Answers are kept; nothing runs.
 */
export async function jumpRun(auth: PlatformAuthContext, runId: string, input: { step_id: string; revision?: number }) {
  const loaded = await load(auth, runId);
  await requireRunPlayer(auth, loaded);
  const { run, definition } = loaded;
  if (run.status !== "open") throw conflict("flow_run_finished", "This run has already finished.");
  if (input.revision !== undefined && Number(input.revision) !== run.revision) throw conflict("flow_run_moved", "This run changed in another window. Reload it.");
  const to = text(input.step_id), from = run.step_id, revision = run.revision;
  if (to === from) return runView(auth, loaded);
  if (definition.kind === "agentic") {
    // An agentic flow's widget shows any of its steps (flows.md, "Steps as widgets"): nothing runs by going there.
    placeAgentic(run, stepOf(definition, to).id);
    await save(auth, run, revision);
    await log(auth, run, [{ type: "jump", step_id: to, data: { from, via: "agentic" } }]);
    return runView(auth, loaded);
  }
  const known = knownSteps(definition, run.path, run.step_id, contextOf(auth, loaded));
  const at = known.indexOf(to), here = known.indexOf(from);
  if (at < 0) throw badRequest("flow_step_unknown", "That step is not on this run's way.");
  if (at > here && known.slice(here, at).some((id) => leaveEffects(stepOf(definition, id)))) throw conflict("flow_jump_refused", "Continue through the steps in between: leaving one of them does something.");
  run.path = known.slice(0, at); run.step_id = to; run.forward = [];
  await save(auth, run, revision);
  await log(auth, run, [{ type: "jump", step_id: to, data: { from } }]);
  return runView(auth, loaded);
}

/** A row's answer is ready for a `rows_from` action when given and, if it says, complete or partial (a confirmation). */
const ready = (answer: unknown) => {
  if (answer === undefined || answer === null || answer === "" || (Array.isArray(answer) && !answer.length)) return false;
  if (typeof answer !== "object" || Array.isArray(answer)) return true;
  const value = object(answer);
  if (!Object.keys(value).length) return false;
  return !("complete" in value || "partial" in value) || value.complete === true || value.partial === true;
};

/**
 * Presses a `run: button` action: records the step's answers, runs the published action as the person (once per ready
 * row of `rows_from`, each keyed by its input, so pressing again does nothing new), stays on the step and reads it
 * again. A row that fails is reported with its name and the others still run (closeout finalizes each work order on its
 * own). `after.to` then moves the run when its `when` holds.
 */
export async function runButtonAction(auth: PlatformAuthContext, runId: string, input: { step_id: string; block_id: string; answers?: unknown; reason?: string; row?: string; revision?: number }) {
  const loaded = await load(auth, runId);
  await requireRunPlayer(auth, loaded);
  const { run, definition } = loaded;
  if (run.status !== "open") throw conflict("flow_run_finished", "This run has already finished.");
  if (text(input.step_id) !== run.step_id) throw conflict("flow_run_moved", "This run is on another step. Reload it.");
  const revision = run.revision;
  if (input.revision !== undefined && Number(input.revision) !== revision) throw conflict("flow_run_moved", "This run changed in another window. Reload it.");
  const step = stepOf(definition, run.step_id);
  const block = stepBlocks(step).map((entry) => entry.block).find((entry) => entry.id === text(input.block_id));
  if (!block || block.kind !== "action" || block.run !== "button") throw badRequest("flow_action_missing", "This step has no such button.");
  takeAnswers(auth, loaded, step, object(input.answers));
  const reason = text(input.reason);
  if (block.button?.reason && reason.length < 3) throw badRequest("flow_reason_required", block.button.reason.error || "Say why, so it is recorded with a reason.");
  const base = { ...contextOf(auth, loaded), button: { reason } };
  if (!block.each && block.when !== undefined && !evaluateConditions(block.when, base)) throw conflict("flow_action_unavailable", "This is not available now.");
  if (block.enabled_when !== undefined && !evaluateConditions(block.enabled_when, base)) throw conflict("flow_action_unavailable", "This is not available now.");
  const fresh: EffectRecord[] = [], automations: Array<{ key: string; block_id: string; automation: string }> = [];
  const leave = effectsFor(auth, loaded, step, fresh, automations)(block as unknown as AnyBlock);
  const actions = await import("./blocks/actions.js");
  // A test run records what the button would do; the action is never invoked.
  const runPublishedAction = run.test ? actions.previewPublishedAction : actions.runPublishedAction;
  const failed: string[] = [];
  let count = 0;
  if (block.rows_from) {
    const source = collectingBlocks(step).find((entry) => entry.key === block.rows_from);
    const rows = source?.each ? await eachRows(loaded, source.each) : [];
    const answers = object(run.answers[block.rows_from]);
    for (const { key, row } of rows) {
      if (!ready(answers[key])) continue;
      count += 1;
      try { await runPublishedAction(leave, block as never, { ...base, row, row_answer: answers[key] as never }); }
      catch (error) { failed.push(`${text(row.name || row.title || row.label) || key}: ${text((error as Error)?.message) || "it could not be done"}`); }
    }
    if (!count) throw badRequest("flow_action_nothing", "Nothing is ready for this yet.");
  } else if (block.each) {
    // A button repeated by `each` acts on its own row (closeout's Cancel the rest on one work order).
    const found = (await eachRows(loaded, block.each)).find((entry) => entry.key === text(input.row));
    if (!found) throw badRequest("flow_action_row_missing", "This is no longer here. Reload it.");
    const rowContext = { ...base, row: found.row, row_answer: rowAnswer(run.answers, block, found.key) };
    if (block.when !== undefined && !evaluateConditions(block.when, rowContext)) throw conflict("flow_action_unavailable", "This is not available now.");
    count = 1;
    try { await runPublishedAction(leave, block as never, rowContext); }
    catch (error) {
      if (fresh.length) { run.effects = [...run.effects, ...fresh]; if (await updateRun(auth.orgId, { ...run, updated_at: now() }, revision)) run.revision = revision + 1; }
      throw error;
    }
  } else {
    count = 1;
    try { await runPublishedAction(leave, block as never, base); }
    catch (error) {
      if (fresh.length) { run.effects = [...run.effects, ...fresh]; if (await updateRun(auth.orgId, { ...run, updated_at: now() }, revision)) run.revision = revision + 1; }
      throw error;
    }
  }
  run.effects = [...run.effects, ...fresh];
  // Read again: what ran changed what the checks and rows say (closeout counts finalized work as actual).
  await refreshReads(auth, loaded);
  const after = block.after;
  if (after?.to && (after.when === undefined || evaluateConditions(after.when, contextOf(auth, loaded)))) placeOn(auth, loaded, after.to);
  await save(auth, run, run.revision);
  await log(auth, run, [...fresh.map((effect) => ({ type: "effect" as const, step_id: effect.step_id, block_id: effect.block_id, data: { key: effect.key, kind: effect.kind, result: effect.result } })),
    { type: "ran", step_id: step.id, block_id: block.id, data: { count, failed: failed.length, ...(run.step_id !== step.id ? { to: run.step_id } : {}) } }]);
  return { ...(await runView(auth, loaded)), ran: { count, failed } };
}

/** Back one step along the way taken; answers are kept so going forward again shows them. */
export async function backRun(auth: PlatformAuthContext, runId: string) {
  const loaded = await load(auth, runId);
  const { run } = loaded;
  if (run.status !== "open" || !run.path.length) throw conflict("flow_run_cannot_back", "There is no step to go back to.");
  const revision = run.revision, from = run.step_id;
  run.forward = [from, ...run.forward];
  run.step_id = run.path[run.path.length - 1]!; run.path = run.path.slice(0, -1);
  await save(auth, run, revision);
  await log(auth, run, [{ type: "back", step_id: run.step_id, data: { from } }]);
  return runView(auth, loaded);
}

/** Forward again over a step gone back over, with the answers it holds (nothing runs again unless something changed). */
export async function forwardRun(auth: PlatformAuthContext, runId: string, input: { revision?: number } = {}) {
  const loaded = await load(auth, runId);
  const { run, definition } = loaded;
  if (run.status !== "open" || !run.forward.length) throw conflict("flow_run_cannot_forward", "There is no step to go forward to.");
  const step = stepOf(definition, run.step_id);
  const answers = Object.fromEntries(collectingBlocks(step).filter((block) => Object.hasOwn(run.answers, block.key)).map((block) => [block.key, run.answers[block.key]]));
  return advanceRun(auth, runId, { step_id: run.step_id, answers, ...(input.revision !== undefined ? { revision: input.revision } : {}) }, { via: "forward" });
}

/**
 * Returns a run to an earlier event: position, path and answers as they were then. Effects after that point are not
 * silently undone: a block that declares `undo` has it run; every other effect is listed as kept. Never past an
 * outcome (an ended run is not rolled back) or past a block kind that refuses rollback (signatures, payments).
 */
export async function rollbackRun(auth: PlatformAuthContext, runId: string, input: { to_event: number; reason?: string; revision?: number }) {
  const loaded = await load(auth, runId);
  await requireRunPlayer(auth, loaded);
  const { run, definition } = loaded;
  if (run.status !== "open") throw conflict("flow_rollback_finished", "This run has ended; its outcome is not rolled back.");
  if (input.revision !== undefined && Number(input.revision) !== run.revision) throw conflict("flow_run_moved", "This run changed in another window. Reload it.");
  const events = await listRunEvents(auth.orgId, run.id);
  const target = events.find((event) => event.seq === Number(input.to_event));
  if (!target || !text(object(target.state).step_id)) throw notFound("flow_run_event_not_found", "This run has no such point to go back to.");
  const later = events.filter((event) => event.seq > target.seq);
  const blockOf = (stepId: string, blockId: string) => {
    const step = definition.steps.find((entry) => entry.id === stepId);
    return step ? stepBlocks(step).map((entry) => entry.block).find((block) => block.id === blockId) || null : null;
  };
  const after = new Set(later.filter((event) => event.type === "effect").map((event) => text(event.data.key)));
  const affected = run.effects.filter((effect) => after.has(effect.key) && !effect.undone_at);
  const refused = affected.find((effect) => blockKind(effect.kind)?.rollback === "never");
  if (refused) throw conflict("flow_rollback_refused", "This run cannot go back past a signature or a payment; those have their own reversal.");
  const kept: JsonObject[] = [], undone: JsonObject[] = [], pending: PendingEvent[] = [];
  for (const effect of [...affected].reverse()) {
    const block = blockOf(effect.step_id, effect.block_id);
    const describe = { key: effect.key, step_id: effect.step_id, block_id: effect.block_id, kind: effect.kind, label: text(block?.label) || effect.kind, result: effect.result };
    const undo = block && (block as { undo?: unknown }).undo && effect.result.dry_run !== true ? blockUndo(effect.kind) : null;
    if (!undo) { kept.push(describe); continue; }
    const result = await undo({ auth, loaded, block: block as unknown as AnyBlock, effect, reason: text(input.reason) });
    if (!result) { kept.push(describe); continue; }
    effect.undone_at = now();
    undone.push({ ...describe, undo: result });
    pending.push({ type: "undo", step_id: effect.step_id, block_id: effect.block_id, data: { key: effect.key, result } });
  }
  const state = object(target.state), revision = run.revision;
  run.step_id = text(state.step_id);
  run.path = Array.isArray(state.path) ? state.path.map(text) : [];
  run.forward = Array.isArray(state.forward) ? state.forward.map(text) : [];
  run.answers = object(state.answers);
  await save(auth, run, revision);
  await log(auth, run, [...pending, { type: "rollback", step_id: run.step_id, data: { to_event: target.seq, reason: text(input.reason), kept: kept.map((entry) => entry.key), undone: undone.map((entry) => entry.key) } }]);
  return { ...(await runView(auth, loaded)), rollback: { to_event: target.seq, kept, undone } };
}

export async function abandonRun(auth: PlatformAuthContext, runId: string) {
  const loaded = await load(auth, runId);
  const { run } = loaded;
  if (run.status !== "open") return runView(auth, loaded);
  const revision = run.revision;
  run.status = "abandoned"; run.finished_at = now();
  await save(auth, run, revision);
  await log(auth, run, [{ type: "abandoned", step_id: run.step_id }]);
  return runView(auth, loaded);
}

/** A run's events, oldest first: for the person playing it (rollback points) and editors. */
export async function runEvents(auth: PlatformAuthContext, runId: string): Promise<FlowRunEvent[]> {
  const loaded = await load(auth, runId);
  return listRunEvents(auth.orgId, loaded.run.id);
}

/**
 * Moves open runs of a flow to its published version (`POST flows/:id/push`): a run moves only where its current step
 * and every answered key still exist; the others stay on their version and are listed. Only people who may edit flows.
 */
export async function pushRuns(auth: PlatformAuthContext, flowId: string, input: { run_ids?: string[]; open?: boolean }) {
  const { canEditFlows, readFlow } = await service();
  if (!canEditFlows(auth)) throw forbidden("flows_edit_denied", "Pushing a flow to open runs needs company settings or communications access.");
  const flow = await readFlow(auth.orgId, flowId);
  const wanted = new Set((input.run_ids || []).map(text));
  if (!wanted.size && input.open !== true) throw badRequest("flow_push_target", "Name the runs to push, or push every open run.");
  const runs = (await listRuns(auth.orgId, { flowId: flow.id, status: "open", limit: 500 })).filter((run) => !wanted.size || wanted.has(run.id));
  const steps = new Set(flow.definition.steps.map((step) => step.id));
  const keys = new Set(flow.definition.steps.flatMap((step) => collectingBlocks(step).map((block) => block.key)));
  const moved: JsonObject[] = [], stayed: JsonObject[] = [];
  for (const run of runs) {
    if (run.flow_version === flow.version) continue;
    const missingKeys = Object.keys(run.answers).filter((key) => !keys.has(key));
    if (!steps.has(run.step_id) || missingKeys.length) {
      stayed.push({ run_id: run.id, flow_version: run.flow_version, reason: !steps.has(run.step_id) ? `Its step "${run.step_id}" is not in the new version.` : `Its answers ${missingKeys.join(", ")} are not asked in the new version.` });
      continue;
    }
    const from = run.flow_version, revision = run.revision;
    run.flow_version = flow.version; run.definition_hash = definitionHash(flow.definition); run.schema_version = flow.stored_schema;
    run.forward = run.forward.filter((step) => steps.has(step));
    if (!(await updateRun(auth.orgId, { ...run, updated_at: now() }, revision))) { stayed.push({ run_id: run.id, flow_version: from, reason: "It changed while pushing; try again." }); continue; }
    await log(auth, run, [{ type: "push", step_id: run.step_id, data: { from_version: from, to_version: flow.version } }]);
    moved.push({ run_id: run.id, from_version: from, to_version: flow.version });
  }
  return { flow_id: flow.id, version: flow.version, moved, stayed };
}

/**
 * What a flow event asks the work engine to run, read again from the stored flow version (never from the event): a
 * step's `action` blocks (`flow.step.completed`, only those named in `block_ids` when the event names them) or an
 * outcome's effects (`flow.run.completed`), with the flow's own templates filled from the run's answers. Project,
 * contact and organization templates are left for the engine.
 */
export async function flowAutomationsForEvent(event: JsonObject): Promise<Array<{ id: string; automation: string; input: JsonObject; conditions: unknown }>> {
  const type = text(event.type), payload = object(event.payload), org = text(event.organization_id);
  if (type !== "flow.step.completed" && type !== "flow.run.completed") return [];
  const run = await readRun(org, text(payload.run_id));
  if (!run || run.flow_id !== text(payload.flow_id)) return [];
  // A run of a library flow the organization has not copied (version 0) plays the template it pinned; its effects are
  // that template's. One changed since the run started is not run on the new definition.
  const definition = run.flow_version === 0 ? await pinnedTemplate(run).catch(() => null) : await (async () => {
    const version = await readVersion(org, run.flow_id, run.flow_version);
    return version ? (await service()).parseFlow(version.definition) : null;
  })();
  if (!definition) return [];
  const context = { answers: run.answers, run: { id: run.id, kind: definition.kind, call_id: run.call_id, started_by: run.started_by }, user: { id: run.started_by } };
  if (type === "flow.step.completed") {
    const step = definition.steps.find((entry) => entry.id === text(payload.step_id));
    const only = Array.isArray(payload.block_ids) ? new Set((payload.block_ids as unknown[]).map(text)) : null;
    return (step ? stepBlocks(step).map((entry) => entry.block) : [])
      .filter((block): block is Extract<FlowBlock, { kind: "action" }> => block.kind === "action" && block.via !== "action" && Boolean(block.automation) && (!only || only.has(block.id)))
      .map((block) => ({ id: `${step!.id}:${block.id}`, automation: text(block.automation), input: object(fillOwn(block.input, context)), conditions: block.when || {} }));
  }
  const outcome = definition.outcomes.find((entry) => entry.id === run.outcome_id);
  return (outcome?.effects || []).map((effect, index) => ({ id: `${outcome!.id}:${index + 1}`, automation: effect.automation, input: object(fillOwn(effect.input, context)), conditions: effect.when || {} }));
}

export async function runsFor(auth: PlatformAuthContext, filter: { flow_id?: string; project_id?: string }) {
  // Without project access, only the runs on a project this person is assigned to.
  if (!canPlayFlows(auth) && !(filter.project_id && await (await import("../workforce/assignment_scope.js")).userAssignedToProject(auth.orgId, auth.userId, filter.project_id)))
    throw forbidden("flows_play_denied", "Playing a flow needs project access, or an assignment on this run's project.");
  return listRuns(auth.orgId, { ...(filter.flow_id ? { flowId: filter.flow_id } : {}), ...(filter.project_id ? { projectId: filter.project_id } : {}) });
}

/**
 * A preview plays a definition without a run or any writes (setups, the editor): the step a set of answers reaches, and
 * where each step goes. Records and actions are only described.
 */
export function previewStep(definitionValue: unknown, input: { step_id?: string; answers?: unknown }, parse: (value: unknown) => FlowDefinition, auth?: PlatformAuthContext) {
  const definition = parse(definitionValue);
  const answers = object(input.answers);
  // A sample lead, and the person and company playing it, so the words read the way they will on a real call.
  const user = object(auth?.user), organization = object(auth?.organization);
  const context = { answers, contact: { name: "Alex Rivera", first_name: "Alex", phone: "(555) 010-0100", email: "alex@example.com" }, project: { title: "12 Main St", address: "12 Main St" },
    run: { kind: definition.kind }, user: { first_name: text(user.first_name) || text(user.name).split(" ")[0] || "you", name: text(user.name) },
    organization: { name: text(organization.name || organization.company_name) || "your company" } };
  const step = stepOf(definition, text(input.step_id) || land(definition, { to: definition.start, outcome: null }, context).to || definition.start);
  return { step: stepView(step, context, true), next: land(definition, resolveNext(step, context), context), style: definition.style || null, ...cardsAround(definition, { path: [], step_id: step.id }, context) };
}

/**
 * Replays the way a public run went (docs/architecture/flows.md, "Forms are public flows"): a public flow is played in
 * the visitor's browser and nothing is stored until it is submitted, so the submission sends the path and the answers,
 * and this walks the pinned definition from its start: every step `when`, block `when` and branch, in order, an answer
 * counting only while its block is shown (exactly as the browser decides what is shown). Pure: it reads and writes
 * nothing.
 *
 * - `provided`: values the server owns (a signed measurement) that conditions may read; never taken from `answers`.
 * - `coerce`: how a raw answer reads in conditions (the form's own answer rules); `undefined` counts as no answer.
 * - A step with no block shown is not on the path (a form never shows an empty step).
 *
 * Returns the path, the raw answers to blocks that were shown (everything else is dropped), and whether the path the
 * browser sent is the same; the server's path is the authority either way.
 */
export type ReplayInput = { path?: unknown; answers?: unknown; provided?: JsonObject; coerce?: (block: FlowBlock, raw: unknown) => unknown };
export type ReplayResult = { path: string[]; answers: JsonObject; context: JsonObject; dropped: string[]; path_matches: boolean | null };
export function replayPath(definition: Pick<FlowDefinition, "start" | "steps">, input: ReplayInput): ReplayResult {
  const raw = object(input.answers), provided = object(input.provided);
  const seen: JsonObject = { ...provided }, kept: JsonObject = {};
  const path: string[] = [];
  const context = () => ({ answers: seen });
  let at: string | null = definition.start;
  for (let guard = 0; at && guard < 80; guard++) {
    const step = definition.steps.find((entry) => entry.id === at);
    if (!step || path.includes(step.id)) break;
    let next: Next;
    if (skipped(step as FlowStep, context())) next = resolveNext(step as FlowStep, context());
    else {
      let count = 0;
      const hiddenGroups = new Set<unknown>();
      for (const { block, path: where } of stepBlocks(step as FlowStep)) {
        if (block.kind === "group") { if (block.when !== undefined && !evaluateConditions(block.when, context())) hiddenGroups.add(where[1]); continue; }
        if (where.length > 2 && hiddenGroups.has(where[1])) continue;
        if (block.when !== undefined && !evaluateConditions(block.when, context())) continue;
        count++;
        const key = (block as { key?: string }).key;
        if (!key || Object.hasOwn(provided, key) || !Object.hasOwn(raw, key) || !blockKind(block.kind)?.collects) continue;
        kept[key] = raw[key] as never;
        const value = input.coerce ? input.coerce(block, raw[key]) : raw[key];
        if (value !== undefined) seen[key] = value as never;
      }
      if (count) path.push(step.id);
      next = resolveNext(step as FlowStep, context());
    }
    if (next.outcome) break;
    at = next.to;
  }
  const sent = Array.isArray(input.path) ? input.path.map(text) : null;
  return { path, answers: kept, context: seen, dropped: Object.keys(raw).filter((key) => !Object.hasOwn(kept, key)),
    path_matches: sent ? sent.length === path.length && sent.every((id, index) => id === path[index]) : null };
}

/**
 * A run as someone who may see its call reads it (the call detail, observers and supervisors): the flow, where it is,
 * what was answered (labelled) and the outcome. Read-only and unauthorized here: the caller has authorized the call.
 */
export async function runSummary(org: string, runId: string) {
  const run = await readRun(org, runId);
  if (!run) return null;
  const version = await readVersion(org, run.flow_id, run.flow_version);
  if (!version) return null;
  const definition = (await service()).parseFlow(version.definition);
  const asked = definition.steps.flatMap((step) => collectingBlocks(step));
  const answers = asked.filter((block) => Object.hasOwn(run.answers, block.key)).map((block) => {
    const value = run.answers[block.key];
    const options = ((block as { options?: Array<{ id: string; label: string }> }).options || []);
    const named = (id: unknown) => options.find((option) => option.id === text(id))?.label || text(id);
    const shownValue = Array.isArray(value) ? value.map(named).join(", ") : typeof value === "boolean" ? (value ? "Yes" : "No") : value && typeof value === "object" ? JSON.stringify(value) : options.length ? named(value) : text(value);
    return { key: block.key, label: block.label || block.key, value: shownValue };
  });
  const step = definition.steps.find((entry) => entry.id === run.step_id);
  const outcome = definition.outcomes.find((entry) => entry.id === run.outcome_id);
  return { id: run.id, flow_id: run.flow_id, flow_version: run.flow_version, name: definition.name, kind: definition.kind, status: run.status, started_by: run.started_by,
    step: step ? { id: step.id, title: step.title } : null, answers, outcome: outcome ? { id: outcome.id, label: outcome.label, color: outcome.color } : null, finished_at: run.finished_at };
}

export { storedFlowVersion };
