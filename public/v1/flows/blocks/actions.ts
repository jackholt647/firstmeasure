import { z } from "zod";
import { badRequest } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { evaluateConditions } from "../../work/conditions.js";
import { fillAll, fillOwn, registerBlockServer, registerBlockUndo, type LeaveContext, type UndoContext } from "../effects.js";
import { conditions, envelope, id, label, registerBlockKind } from "./registry.js";

/**
 * The `action` block (docs/architecture/flows.md): something done when its step is left.
 *
 * - `via: "automation"` (v1, the default): an automation from the catalog, queued to the work engine in the step's
 *   `flow.step.completed`, like organization rules. Its `when` is checked by the engine.
 * - `via: "action"`: a published action run as the person, synchronously; a failure keeps them on the step with the
 *   reason (setups' completion actions, closeout's finalize). Its `when` is checked here, over the run.
 *
 * Either is keyed by its resolved input (effects.ts), so Back then Next with the same answers runs nothing again.
 * `undo` (published actions only) is what a rollback runs to reverse it; without one a rollback keeps it and lists it.
 * Renderer: `libraries/flows/blocks/actions.js`.
 */
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const actionId = z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9_.:-]+$/);

export const actionBlock = z.object({ ...envelope, kind: z.literal("action"),
  via: z.enum(["automation", "action"]).default("automation"),
  /** `via: automation`: an automation in the catalog. */
  automation: z.string().trim().min(1).max(120).optional(),
  /** `via: action`: a published action, optionally a pinned version, and what it acts on. */
  action: actionId.optional(), version: z.string().trim().max(20).optional(), target: z.enum(["project", "organization"]).default("project"),
  input: z.record(z.unknown()).default({}),
  /** `via: action`: the input is this answer (a setup step's save: the answer its `module` block collected under `key`). */
  input_from: z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_.:-]+$/).optional(),
  when: conditions.optional(),
  /** `via: action`: a published action with fixed input that reverses it, run by a rollback. */
  undo: z.object({ action: actionId, version: z.string().trim().max(20).optional(), input: z.record(z.unknown()).default({}) }).strict().optional(),
  explainer: label(300),
  preview: label(2000),
  /**
   * When it runs: `leave` (default) when its step is left; `button` when the person presses its button, staying on the
   * step (closeout's Finalize, Cancel the rest, Close out). A button action is keyed by its input like any other.
   */
  run: z.enum(["leave", "button"]).default("leave"),
  /** The button of a `run: button` action. `{n}` and `{s}` in the labels count the rows it will run for. */
  button: z.object({
    label: label(120), label_some: label(120).optional(), label_partial: label(120).optional(),
    icon: z.string().trim().max(60).regex(/^fa-[a-z0-9-]+$/).optional(),
    /** A button in a row (not the footer) sits in a bar with the block's words; this icon leads them. */
    note_icon: z.string().trim().max(60).regex(/^fa-[a-z0-9-]+$/).optional(),
    tone: z.enum(["primary", "secondary", "danger"]).default("secondary"),
    /** Asks for a reason first; the reason is `{{button.reason}}` in the input. */
    reason: z.object({ title: label(200), body: label(1000), confirm: label(80), placeholder: label(200), error: label(300) }).strict().optional()
  }).strict().optional(),
  /** Runs once for each row of this answer (a block with `each`) that is ready: given, and `complete` or `partial` when it says. */
  rows_from: id.optional(),
  /** The button is offered only while this holds (the run context); otherwise it shows disabled. */
  enabled_when: conditions.optional(),
  /** After a button action ran: go to a step (when `when` holds), and what the player does (close, a toast). */
  after: z.object({ to: id.optional(), when: conditions.optional(), close: z.boolean().optional(),
    toast: z.object({ title: label(120), body: label(300) }).strict().optional() }).strict().optional(),
  /** Leaves out input fields that are empty, `false` or empty lists (a published action's optional fields). */
  omit_empty: z.boolean().optional()
}).strict();
export type ActionBlock = z.infer<typeof actionBlock>;

registerBlockKind({ kind: "action", family: "actions", title: "Action", description: "Something done when the step is left: an automation (texts, emails, to-dos, boards) or a published action run as the person.",
  schema: actionBlock, collects: false, value: () => null, audiences: ["staff"], needs: {}, effects: "authored",
  validate(block) {
    const action = block as unknown as ActionBlock, issues = [];
    if (action.via === "automation" && !action.automation) issues.push({ path: ["automation"], message: "Pick the automation this runs." });
    if (action.via === "action" && !action.action) issues.push({ path: ["action"], message: "Pick the action this runs." });
    if (action.undo && action.via !== "action") issues.push({ path: ["undo"], message: "Only a published action can be undone." });
    if (action.run === "button" && action.via !== "action") issues.push({ path: ["run"], message: "Only a published action runs from a button." });
    if (action.run === "button" && !action.button) issues.push({ path: ["button"], message: "A button action needs its button." });
    return issues;
  } });

function targetOf(ctx: { auth: { orgId: string }; loaded: { project: JsonObject } }, block: ActionBlock) {
  const projectId = text(ctx.loaded.project.id);
  if (block.target === "project" && !projectId) throw badRequest("flow_action_no_project", "This step's action needs the run's project, and the run has none yet.");
  return block.target === "project" ? { scope: "project" as const, organizationId: ctx.auth.orgId, projectId } : { scope: "organization" as const, organizationId: ctx.auth.orgId };
}

/**
 * An action's input from its template: `{{...}}` filled from the run context; a field written `{ "$when": conditions,
 * "$value": x }` is there only while its conditions hold; `omit_empty` leaves out empty values.
 */
export function actionInput(template: unknown, context: JsonObject, omitEmpty = false): JsonObject {
  const resolve = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(resolve);
    if (value && typeof value === "object") {
      const entry = value as JsonObject;
      if (Object.hasOwn(entry, "$when")) return evaluateConditions(entry.$when, context) ? resolve(entry.$value) : undefined;
      const out: JsonObject = {};
      for (const [key, inner] of Object.entries(entry)) {
        const resolved = resolve(inner);
        const empty = resolved === undefined || resolved === null || resolved === "" || resolved === false || (Array.isArray(resolved) && !resolved.length);
        if (resolved === undefined || (omitEmpty && empty)) continue;
        out[key] = resolved as never;
      }
      return out;
    }
    return fillAll(value, context);
  };
  return object(resolve(template));
}

/** Runs a published action as the person, keyed by its input. Shared by leaving a step and pressing a button. */
export async function runPublishedAction(ctx: LeaveContext, block: ActionBlock, context: JsonObject) {
  const input = block.input_from ? object(object((context as JsonObject).answers)[block.input_from]) : actionInput(block.input, context, block.omit_empty === true);
  const key = ctx.key({ action: block.action, version: block.version || "", input });
  if (ctx.ran(key)) return;
  const { userPublicationContext } = await import("../../platform/publication/context.js");
  const { invokeAction } = await import("../../platform/publication/actions.js");
  const target = targetOf(ctx, block);
  const output = await invokeAction(userPublicationContext(ctx.auth, { mode: "command", ...(target.scope === "project" ? { projectId: target.projectId } : {}) }),
    { action: text(block.action), ...(block.version ? { version: block.version } : {}), target }, input, { idempotencyKey: key });
  ctx.record(key, { action: text(block.action), output: object(output) });
}

/** Test runs: what `runPublishedAction` would invoke, recorded under the same key; nothing is invoked. */
export async function previewPublishedAction(ctx: LeaveContext, block: ActionBlock, context: JsonObject) {
  const input = block.input_from ? object(object((context as JsonObject).answers)[block.input_from]) : actionInput(block.input, context, block.omit_empty === true);
  const key = ctx.key({ action: block.action, version: block.version || "", input });
  if (ctx.ran(key)) return;
  const what = text(block.label) || text(block.action);
  ctx.record(key, { dry_run: true, would: "run_action", action: text(block.action), input, summary: `Would run "${what}"${Object.keys(input).length ? ` with ${Object.keys(input).join(", ")}` : ""}.` });
}

registerBlockServer("action", { async preview(ctx: LeaveContext) {
  const block = ctx.block as unknown as ActionBlock;
  if (block.run === "button") return;
  if (block.via !== "action") {
    const input = fillOwn(block.input, ctx.context());
    const key = ctx.key({ automation: block.automation, input });
    if (!ctx.ran(key)) ctx.record(key, { dry_run: true, would: "automation", automation: text(block.automation), input: object(input),
      summary: text(block.preview) ? `Would ${text(block.label) ? `"${text(block.label)}": ` : ""}${text(block.preview)}` : `Would run the automation "${text(block.label) || text(block.automation)}".` });
    return;
  }
  const context = ctx.context();
  if (block.when !== undefined && !evaluateConditions(block.when, context)) return;
  await previewPublishedAction(ctx, block, context);
}, async onLeave(ctx: LeaveContext) {
  const block = ctx.block as unknown as ActionBlock;
  if (block.run === "button") return;
  if (block.via !== "action") {
    // The engine fills project, contact and organization templates; the key is what the flow itself resolved.
    const key = ctx.key({ automation: block.automation, input: fillOwn(block.input, ctx.context()) });
    if (!ctx.ran(key)) ctx.queueAutomation(key, text(block.automation));
    return;
  }
  const context = ctx.context();
  if (block.when !== undefined && !evaluateConditions(block.when, context)) return;
  await runPublishedAction(ctx, block, context);
} });

registerBlockUndo("action", async (ctx: UndoContext) => {
  const block = ctx.block as unknown as ActionBlock;
  if (block.via !== "action" || !block.undo) return null;
  const { userPublicationContext } = await import("../../platform/publication/context.js");
  const { invokeAction } = await import("../../platform/publication/actions.js");
  const target = targetOf(ctx, block);
  // Fixed input from the definition; a `reason` field, when the undo action takes one, is filled from the rollback's reason.
  const input = object(fillAll(block.undo.input, { rollback: { reason: ctx.reason } }));
  const output = await invokeAction(userPublicationContext(ctx.auth, { mode: "command", ...(target.scope === "project" ? { projectId: target.projectId } : {}) }),
    { action: block.undo.action, ...(block.undo.version ? { version: block.undo.version } : {}), target }, input, { idempotencyKey: `${ctx.effect.key}:undo` });
  return { action: block.undo.action, output: object(output) };
});
