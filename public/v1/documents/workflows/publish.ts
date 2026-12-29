// Publishing a document workflow or a call script: one way, for the editor's Publish (documents/api.ts) and the assistant's
// (workflow_publish, call_script_publish, GP-758).

import { asArray, asObject, cleanText, type JsonObject } from "../../agents/util.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest } from "../../platform/errors.js";
import { patchDocumentWorkflow, publishDocumentWorkflow, readDocumentWorkflow } from "../storage.js";
import { callOnlyProblem } from "./lines.js";
import { workflowDefinitionSchema } from "./schemas.js";

/** What only shows up when it is played is checked before the new version is made. */
async function assertPlayable(workflow: JsonObject, definition: JsonObject) {
  const scripts = await import("../../comms/calls/script-workflows.js");
  if (scripts.isCallScript(workflow)) return scripts.assertCallScriptPlays({ id: cleanText(workflow.id), name: workflow.name, description: workflow.description }, definition);
  const problem = callOnlyProblem(definition);
  if (problem) throw badRequest("workflow_invalid", `It is not ready to publish: ${problem}`);
}
/** Publishes the definition given, or the draft, as the next version; a call script's calls play it from then on. */
export async function publishWorkflow(ctx: PlatformAuthContext, id: string, input: JsonObject = {}) {
  let body = input;
  if (!Object.keys(asObject(input.definition)).length) {
    const workflow = await readDocumentWorkflow(ctx.orgId, id) as JsonObject, definition = asObject(asObject(workflow.draft).definition);
    if (!asArray(definition.steps).length) throw badRequest("workflow_nothing_to_publish", "There are no changes to publish.");
    const parsed = workflowDefinitionSchema.safeParse(definition);
    if (!parsed.success) throw badRequest("workflow_invalid", `It is not ready to publish: ${parsed.error.issues.slice(0, 6).map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
    body = { ...input, definition, expected_version: Number(workflow.current_version || 0) };
  }
  await assertPlayable(await readDocumentWorkflow(ctx.orgId, id) as JsonObject, asObject(body.definition));
  let workflow = await publishDocumentWorkflow(ctx.orgId, id, body, ctx);
  // What was being edited is now the published version (GP-706: a call script's draft).
  if (asObject(workflow).draft) workflow = await patchDocumentWorkflow(ctx.orgId, id, { draft: null }, ctx);
  await (await import("../../comms/calls/script-workflows.js")).publishCallScriptFlow(ctx, workflow);
  return workflow;
}

/** Renaming, archiving and restoring go through here too, so a call script's flow follows (as the workflow routes do). */
export async function patchWorkflow(ctx: PlatformAuthContext, id: string, patch: JsonObject) {
  const scripts = await import("../../comms/calls/script-workflows.js"), current = await readDocumentWorkflow(ctx.orgId, id);
  const workflow = await patchDocumentWorkflow(ctx.orgId, id, patch, ctx);
  const was = cleanText(current.status) === "archived", is = cleanText(workflow.status) === "archived";
  if (was !== is) await scripts.archiveCallScriptFlow(ctx, workflow, is);
  if (Object.prototype.hasOwnProperty.call(patch, "name") && cleanText(current.name) !== cleanText(workflow.name)) await scripts.publishCallScriptFlow(ctx, workflow);
  return workflow;
}
