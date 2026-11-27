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
import { blockServer, blockUndo, blockView, effectKey, fill, fillOwn, sha256, stableJson, type EffectRecord, type LeaveContext, type Loaded } from "./effects.js";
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
 */
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const now = () => new Date().toISOString();
const service = () => import("./service.js");

/** Playing a flow can find and create contacts and leads, so it needs the same access as making a project. */
export const canPlayFlows = (auth: PlatformAuthContext) => hasPermission(auth, "manage_projects") || hasPermission(auth, "view_projects");
function requirePlayer(auth: PlatformAuthContext) {
  if (!canPlayFlows(auth)) throw forbidden("flows_play_denied", "Playing a flow needs project access.");
}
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
  const version = await readVersion(auth.orgId, run.flow_id, run.flow_version);
  if (!version) throw notFound("flow_version_not_found", "The version of the flow this run started on is gone.");
  return { run, definition: parseFlow(version.definition), contact: await contactRecord(auth.orgId, run.contact_id), project: await projectRecord(auth.orgId, run.project_id) };
}

/** What templates and conditions read: answers, the run's records, the run and the person. */
function contextOf(auth: PlatformAuthContext, loaded: Loaded): JsonObject {
  const user = object(auth.user), organization = object(auth.organization);
  return {
    answers: loaded.run.answers, contact: loaded.contact, project: loaded.project,
    run: { id: loaded.run.id, kind: loaded.definition.kind, call_id: loaded.run.call_id, source: loaded.run.source, started_by: loaded.run.started_by },
    user: { id: auth.userId, name: text(user.name || user.display_name || [user.first_name, user.last_name].filter(Boolean).join(" ")), first_name: text(user.first_name) },
    organization: { id: auth.orgId, name: text(organization.name || organization.company_name) }
  };
}

function stepOf(definition: FlowDefinition, id: string) {
  const step = definition.steps.find((entry) => entry.id === id);
  if (!step) throw badRequest("flow_step_missing", `This flow has no step "${id}".`);
  return step;
}
/** A block's `when` hides it (and skips its effect). An action's `when` is whether it runs, checked where it runs. */
const shown = (block: FlowBlock, context: JsonObject) => block.kind === "action" || block.when === undefined || evaluateConditions(block.when, context);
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
function stepView(step: FlowStep, context: JsonObject): { id: string; title: string; subtitle?: string; blocks: FlowBlockView[]; agent?: { say: string[] } } {
  const view = (block: FlowBlock): FlowBlockView => {
    if (block.kind === "say") return { ...block, text: fill(block.text, context), ...(block.heading ? { heading: fill(block.heading, context) } : {}) };
    if (block.kind === "note") return { ...block, text: fill(block.text, context) };
    if (block.kind === "action") return { id: block.id, kind: block.kind, label: fill(block.label, context), preview: fill(block.preview, context), explainer: block.explainer,
      ...(block.via === "action" ? { via: "action" } : {}) };
    if (block.kind === "group") return { ...block, blocks: (block.blocks as FlowBlock[]).filter((inner) => shown(inner, context)).map(view) };
    return block as unknown as FlowBlockView;
  };
  return { id: step.id, title: fill(step.title, context), ...(step.subtitle ? { subtitle: fill(step.subtitle, context) } : {}),
    blocks: step.blocks.filter((block) => shown(block, context)).map(view), ...(step.agent ? { agent: { say: step.agent.say.map((line) => fill(line, context)) } } : {}) };
}
/** Adds what kinds read as the person (a check's status, a widget's reference) to a step view. */
async function withViews(auth: PlatformAuthContext, loaded: Loaded, view: ReturnType<typeof stepView>) {
  const extra = async (block: FlowBlockView): Promise<FlowBlockView> => {
    const reader = blockView(text(block.kind));
    const inner = Array.isArray(block.blocks) ? { blocks: await Promise.all((block.blocks as FlowBlockView[]).map(extra)) } : {};
    return { ...block, ...inner, ...(reader ? await reader(block as AnyBlock, { auth, project: loaded.project, contact: loaded.contact, answers: loaded.run.answers }) : {}) };
  };
  return { ...view, blocks: await Promise.all(view.blocks.map(extra)) };
}

export async function runView(auth: PlatformAuthContext, loaded: Loaded) {
  const context = contextOf(auth, loaded);
  const { run, definition } = loaded;
  const outcome = definition.outcomes.find((entry) => entry.id === run.outcome_id);
  return {
    run: { id: run.id, flow_id: run.flow_id, flow_version: run.flow_version, status: run.status, step_id: run.step_id, path: run.path, answers: run.answers,
      contact_id: run.contact_id, project_id: run.project_id, call_id: run.call_id, outcome_id: run.outcome_id, revision: run.revision, started_at: run.started_at, finished_at: run.finished_at,
      forward: run.forward, schema_version: run.schema_version },
    flow: { id: run.flow_id, name: definition.name, kind: definition.kind, icon: definition.icon, color: definition.color, audience: definition.audience, style: definition.style || null },
    step: await withViews(auth, loaded, stepView(stepOf(definition, run.step_id), context)),
    can_back: run.status === "open" && run.path.length > 0,
    can_forward: run.status === "open" && run.forward.length > 0,
    contact: loaded.contact.id ? { id: loaded.contact.id, name: text(loaded.contact.name) } : null,
    project: loaded.project.id ? { id: loaded.project.id, title: text(loaded.project.title || loaded.project.address) } : null,
    outcome: outcome ? { id: outcome.id, label: outcome.label, color: outcome.color } : null
  };
}

const stateOf = (run: FlowRun): JsonObject => ({ status: run.status, step_id: run.step_id, path: run.path, forward: run.forward, answers: run.answers, contact_id: run.contact_id, project_id: run.project_id, outcome_id: run.outcome_id });
type PendingEvent = { type: FlowRunEventType; step_id?: string; block_id?: string; data?: JsonObject };
async function log(auth: PlatformAuthContext, run: FlowRun, events: PendingEvent[]) {
  const at = now(), state = stateOf(run);
  return appendRunEvents(auth.orgId, run.id, events.map((event) => ({ type: event.type, at, actor_id: auth.userId, step_id: event.step_id || "", block_id: event.block_id || "", data: event.data || {}, state })));
}

export async function startRun(auth: PlatformAuthContext, input: { flow_id: string; source?: unknown }) {
  requirePlayer(auth);
  const { readFlow } = await service();
  const flow = await readFlow(auth.orgId, text(input.flow_id));
  const source = runSourceSchema.parse(input.source || {});
  if (source.project_id) await readDocument(auth.orgId, "projects", source.project_id);
  // A run on a call is the call's script: only someone who may change the call starts one, and the call keeps its id.
  const calls = source.call_id ? await import("../comms/calls/flow-runs.js") : null;
  if (calls) await calls.authorizeCallRun(auth, text(source.call_id));
  const time = now();
  const run: FlowRun = { id: `flowrun_${randomUUID().replace(/-/g, "")}`, flow_id: flow.id, flow_version: flow.version, status: "open", step_id: flow.definition.start, path: [], answers: {},
    contact_id: text(source.contact_id), project_id: text(source.project_id), call_id: text(source.call_id), outcome_id: "", source, started_by: auth.userId,
    started_at: time, updated_at: time, finished_at: "", revision: 1,
    schema_version: flow.stored_schema, definition_hash: definitionHash(flow.definition), forward: [], style: {}, audience: flow.definition.audience, deliverable: {},
    subject: Object.fromEntries(Object.entries({ project_id: source.project_id, contact_id: source.contact_id, call_id: source.call_id, experience_id: source.experience_id }).filter(([, value]) => value)),
    effects: [] };
  const loaded: Loaded = { run, definition: flow.definition, contact: await contactRecord(auth.orgId, run.contact_id), project: await projectRecord(auth.orgId, run.project_id) };
  // The first step plays unless its `when` says otherwise.
  const first = land(flow.definition, { to: flow.definition.start, outcome: null }, contextOf(auth, loaded));
  if (first.to) run.step_id = first.to;
  await insertRun(auth.orgId, run);
  await log(auth, run, [{ type: "started", data: { flow_version: flow.version, definition_hash: run.definition_hash, schema_version: run.schema_version, ...(flow.decoded_from ? { decoded_from: flow.decoded_from } : {}), source } }, { type: "entered", step_id: run.step_id }]);
  if (calls) await calls.linkCallRun(auth.orgId, run.call_id, { id: run.id, flow_id: flow.id, flow_version: flow.version, name: flow.definition.name });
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
  requirePlayer(auth);
  const loaded = await load(auth, runId);
  const { run, definition } = loaded;
  if (run.status !== "open") throw conflict("flow_run_finished", "This run has already finished.");
  if (text(input.step_id) !== run.step_id) throw conflict("flow_run_moved", "This run is on another step. Reload it.");
  const revision = run.revision;
  if (input.revision !== undefined && Number(input.revision) !== revision) throw conflict("flow_run_moved", "This run changed in another window. Reload it.");
  const step = stepOf(definition, run.step_id);
  const given = object(input.answers), before = { ...run.answers };
  const visible = contextOf(auth, loaded);
  for (const block of collectingBlocks(step)) {
    if (!shown(block, visible)) continue;
    const value = blockKind(block.kind)?.answer?.(block as unknown as AnyBlock, given[block.key]);
    if (value === undefined) delete run.answers[block.key]; else run.answers[block.key] = value as never;
  }
  const changed = Object.keys({ ...before, ...run.answers }).filter((key) => stableJson(before[key]) !== stableJson(run.answers[key]));
  const fresh: EffectRecord[] = [], automations: Array<{ key: string; block_id: string; automation: string }> = [];
  const leave = effectsFor(auth, loaded, step, fresh, automations);
  try {
    for (const { block } of stepBlocks(step)) {
      if (!shown(block, contextOf(auth, loaded))) continue;
      const server = blockServer(block.kind);
      if (server) await server.onLeave(leave(block as unknown as AnyBlock));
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
  const events: PendingEvent[] = [];
  if (changed.length) events.push({ type: "answered", step_id: step.id, data: { keys: changed } });
  for (const effect of fresh) events.push({ type: "effect", step_id: effect.step_id, block_id: effect.block_id, data: { key: effect.key, kind: effect.kind, result: effect.result } });
  events.push({ type: "left", step_id: step.id, data: { to: next.to, outcome: next.outcome, ...(options.via ? { via: options.via } : {}) } });
  if (next.to) {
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
    if (run.call_id) await (await import("../comms/calls/flow-runs.js")).callRunFinished(auth.orgId, run, definition);
    // Played from a call list entry without a call (the CRM worklist): the run is how the entry was worked.
    else if (text(object(run.source).entry_id)) await (await import("../comms/calls/flow-runs.js")).entryRunFinished(auth.orgId, run);
  }
  return runView(auth, loaded);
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
  requirePlayer(auth);
  const loaded = await load(auth, runId);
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
    const undo = block && (block as { undo?: unknown }).undo ? blockUndo(effect.kind) : null;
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
  const version = await readVersion(org, run.flow_id, run.flow_version);
  if (!version) return [];
  const definition = (await service()).parseFlow(version.definition);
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
  requirePlayer(auth);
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
  return { step: stepView(step, context), next: land(definition, resolveNext(step, context), context), style: definition.style || null };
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
