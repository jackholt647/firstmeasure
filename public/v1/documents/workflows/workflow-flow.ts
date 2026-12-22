// The workflow workspace (GP-709, config `flow_template/workflow_edit`): a document workflow opened in Template Studio ›
// Workflows is an agentic workspace about that workflow (subject `workflow`, one conversation per workflow), as templates
// (documents/template-flow.ts) and call scripts (comms/calls/script-agent.ts) are: the conversation on the left and the
// workflow's visual editor beside it (apps/documents/studio.js, its host widget `workflow`). The agent reads the workflow
// and changes it with the tools below: every change is kept as the workflow's draft (`draft.definition`), which the open
// editor follows and keeps saving; documents use it once the person publishes.

import type { AgentRun, AgentTool } from "../../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../../agents/util.js";
import { registerAgenticContext, registerAgenticDone, registerAgenticOpening, registerAgenticReopen } from "../../flows/agentic.js";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../../platform/auth.js";
import { forbidden, notFound } from "../../platform/errors.js";
import { DOCUMENT_CAPABILITIES } from "../capability_policy.js";
import { listWorkflowItemKinds } from "./kinds.js";
import { workflowDefinitionSchema } from "./schemas.js";

export const WORKFLOW_EDIT_FLOW_ID = "workflow_edit";
/** The workspace's conversation: `agentic-flow:workflow_edit:<workflow id>`. */
export const WORKFLOW_EDIT_SUBJECT = `agentic-flow:${WORKFLOW_EDIT_FLOW_ID}:`;
const WORKFLOW_EDIT_PERMISSION = "manage_company_settings";

const storage = () => import("../storage.js");
const isCallScript = (workflow: JsonObject) => cleanText(workflow.purpose) === "call_script";

/** Who changes document workflows: as the workflow routes (documents/api.ts requireWorkflowAuthor). */
export async function requireWorkflowEditor(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, WORKFLOW_EDIT_PERMISSION)) throw forbidden("permission_denied", "Company settings permission is required to change workflows.");
  await requireCapability(ctx, DOCUMENT_CAPABILITIES.workflowAuthoring);
}

/** One of this organization's document workflows with what is being edited: the draft, else the published version. */
export async function readWorkflowForEditing(orgId: string, id: string) {
  const { readDocumentWorkflow, readDocumentWorkflowVersion } = await storage();
  const workflow = id ? await readDocumentWorkflow(orgId, id).catch(() => null) as JsonObject | null : null;
  // Call scripts are workflows too, but they have their own workspace (call_script_edit).
  if (!workflow || isCallScript(workflow)) throw notFound("workflow_not_found", "That workflow was not found.");
  const draft = asObject(asObject(workflow.draft).definition);
  const version = Number(workflow.current_version || 0);
  const published = version ? asObject(asObject(await readDocumentWorkflowVersion(orgId, cleanText(workflow.id), version).catch(() => null)).definition) : {};
  const hasDraft = asArray(draft.steps).length > 0;
  return { workflow, definition: hasDraft ? draft : published, hasDraft, version };
}

export async function requireWorkflowEditing(ctx: PlatformAuthContext, id: string) {
  await requireWorkflowEditor(ctx);
  return readWorkflowForEditing(ctx.orgId, id);
}

const pageOutline = (definition: JsonObject) => asArray(definition.steps).map(asObject).map((step, index) => {
  const items = [...asArray(step.items), ...asArray(step.sections).flatMap((section) => asArray(asObject(section).items))].map(asObject);
  const audience = asArray(step.audience).map(cleanText).filter(Boolean).join("/") || "internal";
  return `${index + 1}. ${cleanText(step.title) || "(no title)"} [${audience}]: ${items.map((item) => `${cleanText(item.label) || cleanText(item.kind)} (${cleanText(item.kind)})`).join("; ") || "no fields"}`;
}).join("\n");

/** What the agent knows about the workflow on every turn, and how the workspace works. */
export async function workflowContext(ctx: PlatformAuthContext, id: string) {
  const editing = await requireWorkflowEditing(ctx, id).catch(() => null);
  if (!editing) return "";
  const { workflow, definition, hasDraft, version } = editing;
  return `The open workflow: "${cleanText(workflow.name) || "Untitled workflow"}" (workflow_id ${cleanText(workflow.id)}), ${asArray(definition.steps).length} page(s), ${version ? `published as version ${version}` : "never published"}${hasDraft ? ", with changes not published yet" : ""}.
Its pages:
${pageOutline(definition) || "(none yet)"}

You are beside this workflow in its visual editor. A document workflow is the guided steps a rep or a customer walks through, page by page, to fill in a document: questions, measurements, line items, a review, a signature, a payment. Read it with workflow_read (the person may have changed it by hand), change it with workflow_write (the whole definition, every page) and name it with workflow_rename. Every change shows in the editor at once and is kept until it is published; new documents use it only after the person presses Publish (top right), so say so once it is ready. Keep replies to one or two short sentences, never show ids, keys or JSON, and never say "AI".`;
}

const REPLIES = ["Add a signature page", "Make the first page shorter", "What does each page ask?"];
const PLACEHOLDER = "Say what to change...";

registerAgenticOpening(WORKFLOW_EDIT_FLOW_ID, async (ctx, subject, lines) => {
  const editing = await readWorkflowForEditing(ctx.orgId, cleanText((subject as { workflow_id?: string }).workflow_id)).catch(() => null);
  if (!editing) return lines;
  const name = cleanText(editing.workflow.name) || "this workflow";
  return asArray(editing.definition.steps).length
    ? [{ content: `This is ${name}. Tell me what to change and I'll do it here, or edit it yourself.`, suggested_replies: REPLIES, composer_placeholder: PLACEHOLDER }]
    : [{ content: `What should ${name} collect, and who fills it in?`, suggested_replies: ["A rep measures and prices the job", "The customer reviews, signs and pays", "Both, rep first then customer"], composer_placeholder: "Describe the workflow..." }];
});
registerAgenticContext(WORKFLOW_EDIT_FLOW_ID, (ctx, about) => workflowContext(ctx, cleanText((about as { workflow_id?: string }).workflow_id)));
registerAgenticReopen(WORKFLOW_EDIT_FLOW_ID, async (ctx, { record }) => {
  const editing = await readWorkflowForEditing(ctx.orgId, record).catch(() => null);
  return editing ? { content: `What would you like to change on ${cleanText(editing.workflow.name) || "this workflow"}?`, suggested_replies: REPLIES, composer_placeholder: PLACEHOLDER } : null;
});
registerAgenticDone(WORKFLOW_EDIT_FLOW_ID, () => true);

// ── The agent's tools, in the workspace only ─────────────────────────────────

const subjectOf = (run: AgentRun) => cleanText(run.scratch.threadSubjectId || run.subjectId);
const workspaceWorkflow = (run: AgentRun) => subjectOf(run).startsWith(WORKFLOW_EDIT_SUBJECT) ? subjectOf(run).slice(WORKFLOW_EDIT_SUBJECT.length) : "";

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: (run: AgentRun, args: JsonObject, ctx: PlatformAuthContext, id: string) => Promise<JsonObject>): AgentTool {
  return {
    name,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    ...(write ? {} : { publication: { effect: "read" as const } }),
    gate: (run: AgentRun) => !workspaceWorkflow(run) ? "Workflows are changed in Templates › Workflows: open the workflow there."
      : write && (run.settings.allow_actions === false || run.scratch.actionsAllowed === false) ? "Assistant actions are disabled." : true as const,
    async execute(run, args) {
      try {
        if (!run.ctx) throw forbidden("workflow_edit_user", "A signed-in user is required to change workflows.");
        const id = workspaceWorkflow(run);
        await requireWorkflowEditing(run.ctx, id);
        return await execute(run, args, run.ctx, id);
      } catch (error) {
        return toolError(errorMessage(error));
      }
    }
  };
}

const issuesOf = (issues: Array<{ path: Array<string | number>; message: string }>) => issues.slice(0, 12).map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);

export const workflowEditTools: AgentTool[] = [
  tool("workflow_read", "Read the open document workflow: its name, whether it has unpublished changes, its full definition (pages are `steps`, each with sections of items) and the item kinds a page can hold.", {}, [], false, async (_run, _args, ctx, id) => {
    const { workflow, definition, hasDraft, version } = await readWorkflowForEditing(ctx.orgId, id);
    return {
      name: cleanText(workflow.name), published_version: version, unpublished_changes: hasDraft, definition,
      item_kinds: listWorkflowItemKinds().map((kind) => ({ id: kind.id, writes: kind.writes }))
    };
  }),
  tool("workflow_rename", "Name the open document workflow (what Templates › Workflows and New document show).", { name: { type: "string", description: "The workflow's name, short, such as \"Roof proposal\"." } }, ["name"], true, async (run, args, ctx, id) => {
    const name = cleanText(args.name).slice(0, 120);
    if (!name) return toolError("Give the workflow a name.");
    const { patchDocumentWorkflow } = await storage();
    await patchDocumentWorkflow(ctx.orgId, id, { name }, ctx);
    run.changeLog.push(`Named the workflow "${name}".`);
    return { ok: true, name };
  }),
  tool("workflow_write", "Replace the open workflow's definition with this one (start from workflow_read and send the whole definition, every page, not only what changed; keep each page's and item's id and its design when it stays). The editor shows it at once; documents use it after the person publishes. Returns {ok:false, errors} when it is not valid: fix and send again.", {
    definition: { type: "string", description: "The full workflow definition as a JSON string: { schema_version, name, icon?, contract:{params,outputs}, steps:[{ id, title, when?, audience?, sections?:[{ id, title?, when?, items:[{ kind, writes, label?, required?, options?, ... }] }] }] }. Steps are pages; writes is params.* or outputs.* (signature, payment and choice_group write outputs; measurements and line items write params; review writes nothing)." },
    change_note: { type: "string", description: "One plain sentence saying what changed." }
  }, ["definition"], true, async (run, args, ctx, id) => {
    const definition = parseJsonArg(args.definition, "definition") as JsonObject;
    const parsed = workflowDefinitionSchema.safeParse(definition);
    if (!parsed.success) return { ok: false, errors: issuesOf(parsed.error.issues as never) };
    const { patchDocumentWorkflow } = await storage();
    await patchDocumentWorkflow(ctx.orgId, id, { draft: { definition, saved_at: new Date().toISOString(), by: "agent" } }, ctx);
    run.changeLog.push(cleanText(args.change_note) || "Changed the workflow.");
    return { ok: true, pages: asArray(definition.steps).length };
  })
];

export const workflowEditInstructions = `## Document workflows
A document workflow is the guided pages a rep or customer walks through to fill in a document. Workflows are changed in their own workspace (Templates › Workflows, the agentic flow workflow_edit), where workflow_read, workflow_rename and workflow_write work on the open workflow. Anywhere else, tell the person to open the workflow there.`;
