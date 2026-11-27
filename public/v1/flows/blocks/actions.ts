import { z } from "zod";
import { badRequest } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { evaluateConditions } from "../../work/conditions.js";
import { fillAll, fillOwn, registerBlockServer, registerBlockUndo, type LeaveContext, type UndoContext } from "../effects.js";
import { conditions, envelope, label, registerBlockKind } from "./registry.js";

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
  preview: label(2000)
}).strict();
export type ActionBlock = z.infer<typeof actionBlock>;

registerBlockKind({ kind: "action", family: "actions", title: "Action", description: "Something done when the step is left: an automation (texts, emails, to-dos, boards) or a published action run as the person.",
  schema: actionBlock, collects: false, value: () => null, audiences: ["staff"], needs: {}, effects: "authored",
  validate(block) {
    const action = block as unknown as ActionBlock, issues = [];
    if (action.via === "automation" && !action.automation) issues.push({ path: ["automation"], message: "Pick the automation this runs." });
    if (action.via === "action" && !action.action) issues.push({ path: ["action"], message: "Pick the action this runs." });
    if (action.undo && action.via !== "action") issues.push({ path: ["undo"], message: "Only a published action can be undone." });
    return issues;
  } });

function targetOf(ctx: { auth: { orgId: string }; loaded: { project: JsonObject } }, block: ActionBlock) {
  const projectId = text(ctx.loaded.project.id);
  if (block.target === "project" && !projectId) throw badRequest("flow_action_no_project", "This step's action needs the run's project, and the run has none yet.");
  return block.target === "project" ? { scope: "project" as const, organizationId: ctx.auth.orgId, projectId } : { scope: "organization" as const, organizationId: ctx.auth.orgId };
}

registerBlockServer("action", { async onLeave(ctx: LeaveContext) {
  const block = ctx.block as unknown as ActionBlock;
  if (block.via !== "action") {
    // The engine fills project, contact and organization templates; the key is what the flow itself resolved.
    const key = ctx.key({ automation: block.automation, input: fillOwn(block.input, ctx.context()) });
    if (!ctx.ran(key)) ctx.queueAutomation(key, text(block.automation));
    return;
  }
  const context = ctx.context();
  if (block.when !== undefined && !evaluateConditions(block.when, context)) return;
  const input = block.input_from ? object(object((context as JsonObject).answers)[block.input_from]) : object(fillAll(block.input, context));
  const key = ctx.key({ action: block.action, version: block.version || "", input });
  if (ctx.ran(key)) return;
  const { userPublicationContext } = await import("../../platform/publication/context.js");
  const { invokeAction } = await import("../../platform/publication/actions.js");
  const target = targetOf(ctx, block);
  const output = await invokeAction(userPublicationContext(ctx.auth, { mode: "command", ...(target.scope === "project" ? { projectId: target.projectId } : {}) }),
    { action: text(block.action), ...(block.version ? { version: block.version } : {}), target }, input, { idempotencyKey: key });
  ctx.record(key, { action: text(block.action), output: object(output) });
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
