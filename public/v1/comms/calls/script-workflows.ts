import type { PlatformAuthContext } from "../../platform/auth.js";
import type { JsonObject } from "../../platform/storage.js";
import { badRequest, forbidden } from "../../platform/errors.js";
import { workflowLines, type Line } from "../../documents/workflows/lines.js";

/**
 * Call scripts are workflows (docs/architecture/call-scripts.md): the same versioned records as Templates › Workflows,
 * edited in the same editor, marked `purpose: "call_script"`. Templates lists only document workflows and
 * Communications › Call scripts only call scripts. What a call plays is a flow of kind `call`: publishing a call
 * script compiles its published definition into that flow, under the workflow's own id, so calls, call lists and
 * automations that name a script by id keep working. The flow is output, never edited by hand.
 */
export const CALL_SCRIPT_PURPOSE = "call_script";

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

/** What a workflow record is for: a document workflow (no purpose) or a call script. */
export const workflowPurpose = (workflow: unknown) => text(object(workflow).purpose) === CALL_SCRIPT_PURPOSE ? CALL_SCRIPT_PURPOSE : "document";
export const isCallScript = (workflow: unknown) => workflowPurpose(workflow) === CALL_SCRIPT_PURPOSE;

/**
 * Whether a documents route that names no workflow is about call scripts: the list or a new one
 * (`/organizations/:orgId/workflows` with `purpose=call_script`) or the editor's catalog read for one. `route` is
 * Fastify's route url, which carries the plugin's `/v1/documents` prefix (GP-705: compared without it, no request
 * ever matched and an organization without the Documents app was refused its call scripts).
 */
export function isCallScriptListRequest(route: string, query: unknown, body: unknown) {
  const path = text(route).replace(/^\/v1\/documents(?=\/)/, "");
  const asked = (value: unknown) => text(object(value).purpose) === CALL_SCRIPT_PURPOSE;
  return (path === "/organizations/:orgId/workflows" && (asked(query) || asked(body))) || (path === "/organizations/:orgId/catalog" && asked(query));
}

/** Who edits call scripts: whoever may edit flows (company settings or communications access), as before they moved. */
export async function canEditCallScripts(ctx: PlatformAuthContext) {
  return (await import("../../flows/service.js")).canEditFlows(ctx);
}
export async function requireCallScriptEditor(ctx: PlatformAuthContext) {
  if (!(await canEditCallScripts(ctx))) throw forbidden("call_scripts_edit_denied", "Editing call scripts needs company settings or communications access.");
}

/** A question's answer: text inputs by kind; kinds a call cannot ask (signature, payment, media...) are left out. */
export const callInput = (item: JsonObject) => text(item.input) || (text(item.kind) === "text" && object(item.presentation).multiline === true ? "paragraph" : workflowLines().INPUTS[text(item.kind)] || "");

/** The page's lines in reading order (libraries/doc-workflow/workflow-lines.js). */
export const pageLines = (step: JsonObject): Line[] => workflowLines().lines(step);

/** The call flow a call script's published definition plays as (schema 2, kind `call`), as its editor previews it. Pure. */
export const compileCallScript = (workflow: { id: string; name?: unknown; description?: unknown; version?: number }, definition: JsonObject): JsonObject => workflowLines().toFlow(workflow, definition);

const MAX_LINES = 40;
/**
 * Refuses a script no call could play, naming the page and the line in words. Asked before anything is published, so a
 * script is never published with the flow of its last version still playing.
 */
export async function assertCallScriptPlays(workflow: { id: string; name?: unknown; description?: unknown }, definition: JsonObject) {
  const flow = compileCallScript(workflow, definition), steps = array(flow.steps).map(object);
  const { flowDefinitionSchema } = await import("../../flows/contracts.js");
  const parsed = flowDefinitionSchema.safeParse(flow);
  if (parsed.success) return;
  const said = parsed.error.issues.slice(0, 6).map((issue) => {
    const [area, at, part, line] = issue.path, step = area === "steps" ? object(steps[Number(at)]) : null;
    if (!step) return issue.message;
    const page = `Page ${Number(at) + 1}${text(step.title) ? ` "${text(step.title)}"` : ""}`, blocks = array(step.blocks).map(object);
    if (part === "blocks" && line === undefined && blocks.length > MAX_LINES) return `${page} has ${blocks.length} lines, and a page of a call script holds ${MAX_LINES}: move some to another page.`;
    const block = part === "blocks" && line !== undefined ? object(blocks[Number(line)]) : null, words = block ? text(block.label || block.text || block.heading).replace(/\s+/g, " ").slice(0, 60) : "";
    return `${page}${block ? `, ${words ? `"${words}"` : `line ${Number(line) + 1}`}` : ""}: ${issue.message}`;
  });
  throw badRequest("call_script_invalid", `It is not ready to publish. ${[...new Set(said)].join(" ")}`);
}

/** After a call script is published: the call flow under its id plays the new version. */
export async function publishCallScriptFlow(ctx: PlatformAuthContext, workflow: JsonObject) {
  if (!isCallScript(workflow)) return null;
  const id = text(workflow.id), version = Number(workflow.current_version || 0);
  if (!version) return null;
  const { readDocumentWorkflowVersion } = await import("../../documents/storage.js");
  const stored = await readDocumentWorkflowVersion(ctx.orgId, id, version);
  const definition = object(object(stored).definition);
  if (!array(definition.steps).length) return null;
  const { saveFlow } = await import("../../flows/service.js");
  return saveFlow(ctx, { id, definition: compileCallScript({ id, name: workflow.name, description: workflow.description, version }, definition), publish: true });
}

/** An archived (or restored) call script stops (or starts again) being offered in calls. */
export async function archiveCallScriptFlow(ctx: PlatformAuthContext, workflow: JsonObject, archived = true) {
  if (!isCallScript(workflow)) return;
  const { archiveFlow } = await import("../../flows/service.js");
  await archiveFlow(ctx, text(workflow.id), archived).catch(() => null);
}
