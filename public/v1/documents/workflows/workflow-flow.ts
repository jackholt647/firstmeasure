// The workflow workspace (GP-709, config `flow_template/workflow_edit`): a document workflow opened in Template Studio ›
// Workflows is an agentic workspace about that workflow (subject `workflow`, one conversation per workflow), as templates
// (documents/template-flow.ts) and call scripts (comms/calls/script-agent.ts) are: the conversation on the left and the
// workflow's visual editor beside it (apps/documents/studio.js, its host widget `workflow`). The agent reads the workflow
// and changes it with the tools below: every change is kept as the workflow's draft (`draft.definition`), which the open
// editor follows and keeps saving; documents use it once the person publishes.

import type { AgentRun, AgentTool } from "../../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../../agents/util.js";
import { noteChange, noteDone, registerEditorFlow, registerEditorRestore, rememberEdit, summarized, takeSummary, undoing, type EditorRecord } from "../../flows/editor-assistant.js";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../../platform/auth.js";
import { forbidden, notFound } from "../../platform/errors.js";
import { DOCUMENT_CAPABILITIES } from "../capability_policy.js";
import { listWorkflowItemKinds } from "./kinds.js";
import { callOnlyProblem, workflowLines, type Line } from "./lines.js";
import { adoptPages, applyPageEdits, isField, linesOf, lineWords, PAGE_CHANGE_PROPS, pageRoutes, readPages, shownWords, workflowLine, type PageRead } from "./page-edits.js";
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

/** What the pages hold, for the replies to offer (flows/editor-assistant.ts): kinds of field, who fills them in, their words. */
export function pagesFacts(pages: PageRead[]) {
  const lines = pages.flatMap(linesOf), items = lines.filter(isField);
  const words = [...pages.map((page) => page.title), ...lines.map((line) => [workflowLines().words(line), ...asArray(line.options).map((option) => cleanText(asObject(option).label))].join(" "))];
  return {
    text: words.filter(Boolean).join("\n").toLowerCase().slice(0, 40_000), pages: pages.length, empty: lines.length === 0, fields: items.length, says: lines.length - items.length,
    kinds: [...new Set(items.map((item) => cleanText(item.kind)))], required: items.filter((item) => item.required === true).length,
    audiences: [...new Set(pages.flatMap((page) => asArray(page.step.audience).map(cleanText)))], most_on_a_page: Math.max(0, ...pages.map((page) => linesOf(page).length)),
    branches: pages.some((page) => Boolean(page.step.when) || (page.step.next !== undefined && page.step.next !== null && typeof page.step.next === "object") || items.some((item) => asArray(item.options).some((option) => cleanText(asObject(option).to || asObject(option).outcome))))
  };
}
const lineText = (line: Line) => lineWords(line, (field) => `${cleanText(field.label) || cleanText(field.kind)} (${cleanText(field.kind)}${field.required === true ? ", required" : ""})`);
/** A line with its settings, as it is written back. */
const told = (line: Line): JsonObject => ({ id: line.id, ...(shownWords(line) || Object.fromEntries(Object.entries(line).filter(([key]) => key !== "id" && key !== "layout" && key !== "presentation"))) });
/** Where a page goes, when not simply on to the next one. */
export const routeText = (route: { from?: string; answer?: string; when?: string; to: string }) => `${route.answer ? `"${route.answer}" to "${route.from}"` : route.when ? `when ${route.when}` : "then"} → ${route.to}`;
export const pagesOutline = (pages: PageRead[], routes = new Map<string, Parameters<typeof routeText>[0][]>()) => pages.map((page, index) => `${index + 1}. ${page.title || "(no title)"} [page ${page.id}, ${asArray(page.step.audience).map(cleanText).filter(Boolean).join("/") || "internal"}]: ${linesOf(page).map((line) => `${line.id} ${lineText(line)}`).join("; ") || "empty"}${routes.has(page.id) ? `. Goes: ${routes.get(page.id)!.map(routeText).join("; ")}` : ""}`).join("\n").slice(0, 14_000);

/** How the pages are shown (`layout`), as the assistant says it. */
export const LAYOUT_WORDS: Record<string, string> = { cards: "as cards, scrolling from one to the next (cards)", pages: "page by page (pages)", long: "as one long page (long)", focus: "one question at a time (focus)" };

/** What the agent knows about the workflow on every turn, and how the workspace works. */
export async function workflowRecord(ctx: PlatformAuthContext, id: string): Promise<EditorRecord | null> {
  const editing = await requireWorkflowEditing(ctx, id).catch(() => null);
  if (!editing) return null;
  const { workflow, definition, hasDraft, version } = editing, pages = readPages(definition), name = cleanText(workflow.name) || "this workflow";
  return {
    name,
    facts: { ...pagesFacts(pages), published: version > 0, has_draft: hasDraft },
    context: `The open workflow: "${name}" (workflow_id ${cleanText(workflow.id)}), ${pages.length} page(s), ${version ? `published as version ${version}` : "never published"}${hasDraft ? ", with changes not published yet" : ""}.
Its pages, played ${LAYOUT_WORDS[workflowLines().layoutOf(definition)]}, each with its lines (id, then the field or what is shown):
${pagesOutline(pages, pageRoutes(definition)) || "(none yet)"}

You are beside this workflow in its visual editor. A document workflow is the guided pages a rep or a customer walks through to fill in a document: questions, measurements, line items, a review, a signature, a payment, with words, pictures and widgets beside them. Change it with workflow_change, naming pages and lines by the ids above (workflow_read has every setting of a field); workflow_write only to write one from nothing. Every change shows in the editor at once and is kept until it is published; new documents use it only after that (the Publish button, or workflow_publish when they ask you to).`
  };
}
export const workflowContext = async (ctx: PlatformAuthContext, id: string) => (await workflowRecord(ctx, id))?.context || "";
registerEditorFlow(WORKFLOW_EDIT_FLOW_ID, "workflow_id", workflowRecord);

// ── The agent's tools ────────────────────────────────────────────────────────

const subjectOf = (run: AgentRun) => cleanText(run.scratch.threadSubjectId || run.subjectId);
const workspaceWorkflow = (run: AgentRun) => subjectOf(run).startsWith(WORKFLOW_EDIT_SUBJECT) ? subjectOf(run).slice(WORKFLOW_EDIT_SUBJECT.length) : "";
const workflowProp = { type: "string", description: "The workflow's id or name. Leave out in the workflow's own workspace." };

/** The workflow a tool is about: its id or name, else the workspace's. */
async function workflowArg(run: AgentRun, args: JsonObject) {
  const wanted = cleanText(args.workflow) || workspaceWorkflow(run);
  const rows = wanted && wanted === workspaceWorkflow(run) ? [] : await (await storage()).listDocumentWorkflows(run.orgId, { purpose: "document" });
  if (!wanted) throw new Error(`Say which workflow: ${rows.slice(0, 20).map((row) => `${cleanText(row.name)} (${cleanText(row.id)})`).join(", ") || "there is none yet"}.`);
  if (!rows.length) return wanted;
  const plain = (value: unknown) => cleanText(value).toLowerCase().replace(/\s+/g, " ");
  const found = rows.filter((row) => cleanText(row.id) === wanted).concat(rows.filter((row) => plain(row.name) === plain(wanted)));
  const near = found.length ? found : rows.filter((row) => plain(row.name).includes(plain(wanted)));
  if (!near.length) throw new Error(`There is no workflow "${wanted}": ${rows.slice(0, 20).map((row) => cleanText(row.name)).join(", ")}.`);
  if (!found.length && near.length > 1) throw new Error(`More than one workflow matches "${wanted}": ${near.map((row) => `${cleanText(row.name)} (${cleanText(row.id)})`).join(", ")}.`);
  return cleanText(near[0]!.id);
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: (run: AgentRun, args: JsonObject, ctx: PlatformAuthContext, id: string) => Promise<JsonObject>): AgentTool {
  const props = { workflow: workflowProp, ...properties };
  return {
    name,
    description,
    parameters: { type: "object", properties: write ? summarized(props) : props, required, additionalProperties: false },
    permission: WORKFLOW_EDIT_PERMISSION,
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, given) {
      try {
        if (!run.ctx) throw forbidden("workflow_edit_user", "A signed-in user is required to change workflows.");
        const args = write ? takeSummary(run, given) : given, id = await workflowArg(run, args);
        await requireWorkflowEditing(run.ctx, id);
        return await execute(run, args, run.ctx, id);
      } catch (error) {
        return toolError(errorMessage(error));
      }
    }
  };
}

const issuesOf = (issues: Array<{ path: Array<string | number>; message: string }>) => issues.slice(0, 12).map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
export const definitionProblems = (definition: JsonObject) => { const parsed = workflowDefinitionSchema.safeParse(definition); return parsed.success ? [] : issuesOf(parsed.error.issues as never); };
const UNDO_KIND = "document_workflow";

/** Keeps a workflow's (or a call script's) new definition as its draft, on the revision it was read at; its editor follows it. */
export async function saveWorkflowDraft(run: AgentRun, ctx: PlatformAuthContext, workflow: JsonObject, before: JsonObject, definition: JsonObject, note: string) {
  const id = cleanText(workflow.id), revision = Number(workflow.revision || 0), offer = undoing(run, UNDO_KIND, id, revision);
  const { patchDocumentWorkflow } = await storage();
  const saved = await patchDocumentWorkflow(ctx.orgId, id, { draft: { definition, saved_at: new Date().toISOString(), by: "agent" }, expected_revision: revision }, ctx) as JsonObject;
  if (asArray(before.steps).length) await rememberEdit(run, UNDO_KIND, id, before, Number(saved.revision || 0), offer);
  noteChange(run, note);
  return { ok: true, pages: asArray(definition.steps).length };
}
registerEditorRestore(UNDO_KIND, async (run, id, definition) => {
  const { readDocumentWorkflow } = await storage(), workflow = await readDocumentWorkflow(run.orgId, id) as JsonObject, ctx = run.ctx!;
  if (isCallScript(workflow)) await (await import("../../comms/calls/script-workflows.js")).requireCallScriptEditor(ctx); else await requireWorkflowEditor(ctx);
  await saveWorkflowDraft(run, ctx, workflow, asObject(asObject(workflow.draft).definition), definition, "");
  return { revision: Number((await readDocumentWorkflow(run.orgId, id) as JsonObject).revision || 0) };
});

/** The changes to pages, the same for a workflow and a call script. */
export const pageChangesGuide = (line: string) => `- add {before|after: line id, or page, ${line}}: put in new lines
- a line can also be only shown: {say, heading?, picture?} words, {heading}, {note} for your team and never the customer, {picture: "https://...", alt?}, {widget: a platform widget's id, config}. Any line takes when (shown only when an answer fits) and width: "half" or "third" to share a row with the lines beside it ("full" undoes it)
- set {id, values}: change only these settings of a line (null clears one); for words {id, say} the whole text, or {id, find, replace} a part of it
- remove {id}; move {id, before|after: line id, or page}
- add_page {title, lines, before|after: page id, page?: an id of your own for it, so later changes in this call can name it}; set_page {page, title?, values? (audience, when)}; remove_page {page}; move_page {page, before|after: page id}
- add_choice {id: a question, label, icon?, description?, choice?: the answer it goes after, to?: where it goes}; set_choice {id, choice, label?, icon?, description?, to?}; remove_choice {id, choice}: one answer of a question, the others stay as they are
- set_layout {layout}: how the pages are shown: "cards" (scrolling from one card to the next), "pages" (page by page), "long" (one long page) or "focus" (one question at a time)
- route {page, to}: where a page goes instead of the page after it (to: a page id, "next" or "end"); route {id: a question (or its page, when it asks one), option: one of its answers, to}: where that answer goes; route {page, when, to}: goes there only when an answer fits ("next" takes that rule away)
To branch: one question with the choices (answer picked from a list), one page per choice with add_page (before the answer that leads to it), a route per answer to its page, then a route from the end of each of those pages to where they come together again (or "end"). Pages play in their order otherwise, so a branch's page without its own route runs into the next branch.`;

export const workflowEditTools: AgentTool[] = [
  tool("workflow_read", "Read a document workflow as it is being edited: its pages, each with its sections and lines in reading order (a field with all its settings, or what is shown: words, a note, a picture, a widget; each with the id a change names it by), and the item kinds a page can hold. detail:\"full\" adds the complete definition.", { detail: { type: "string", enum: ["pages", "full"] } }, [], false, async (_run, args, ctx, id) => {
    const { workflow, definition, hasDraft, version } = await readWorkflowForEditing(ctx.orgId, id), routes = pageRoutes(definition);
    return {
      name: cleanText(workflow.name), published_version: version, unpublished_changes: hasDraft, layout: workflowLines().layoutOf(definition), contract: asObject(definition.contract),
      pages: readPages(definition).map(({ step, ...page }) => ({ ...page, audience: asArray(step.audience), ...(step.when ? { when: step.when } : {}), ...(routes.has(page.id) ? { goes: routes.get(page.id) } : {}),
        sections: page.sections.map(({ id, title, when, items }) => ({ id, title, ...(when ? { when } : {}), lines: items.map(told) })) })),
      item_kinds: listWorkflowItemKinds().map((kind) => ({ id: kind.id, writes: kind.writes })),
      ...(cleanText(args.detail) === "full" ? { definition: workflowLines().pages(definition) } : {})
    };
  }),
  tool("workflow_rename", "Name a document workflow (what Templates › Workflows and New document show).", { name: { type: "string", description: "The workflow's name, short, such as \"Roof proposal\"." } }, ["name"], true, async (run, args, ctx, id) => {
    const name = cleanText(args.name).slice(0, 120);
    if (!name) return toolError("Give the workflow a name.");
    await (await import("./publish.js")).patchWorkflow(ctx, id, { name });
    noteDone(run, `Named the workflow "${name}".`);
    return { ok: true, name };
  }),
  tool("workflow_change", `Change a document workflow: only what is named changes, everything else stays as it is. Changes apply in order; ids come from workflow_read or what you are told about the open workflow, and new ones are returned. Ops:
${pageChangesGuide('field: { kind, label, required?, options?: ["..."], description?, placeholder?, when? } or say: words')}
- a dividing line between lines: add {page, divider: true}
An option is its words, or { label, icon: "fa-house", description }; presentation: { style: "cards" | "tiles" | "buttons" | "list" | "dropdown" } is how answers are shown; width: "half" or "third" puts lines beside each other.
Who fills a page in is its audience: ["internal"] the company, ["customer"] the customer. when shows a page or a field only when an answer fits, e.g. "params.roof_type == 'metal'".`, { changes: { type: "array", items: { type: "object", properties: PAGE_CHANGE_PROPS, required: ["op"], additionalProperties: true } } }, ["changes"], true, async (run, args, ctx, id) => {
    const { workflow, definition: before } = await readWorkflowForEditing(ctx.orgId, id), changes = asArray(args.changes).map(asObject).slice(0, 40);
    if (!changes.length) return toolError("Say what to change.");
    const { definition, created } = applyPageEdits(before, changes, workflowLine(before)), errors = definitionProblems(definition);
    if (errors.length) return { ok: false, errors };
    return { ...await saveWorkflowDraft(run, ctx, workflow, before, definition, "Changed the workflow."), ...(created.length ? { new_ids: created } : {}) };
  }),
  tool("workflow_write", "Write a document workflow from nothing, or replace all of it (to change a part of one use workflow_change). Documents use it after it is published. Returns {ok:false, errors} when it is not valid: fix and send again.", {
    definition: { type: "string", description: "The full workflow definition as a JSON string: { schema_version, name, icon?, layout?, contract:{params,outputs}, steps:[{ id, title, when?, audience?, sections?:[{ id, title?, when?, items:[{ kind, writes, label?, required?, options?, ... }] }] }] }. Steps are pages; writes is params.* or outputs.* (signature, payment and choice_group write outputs; measurements and line items write params; review writes nothing). Lines that are only shown write nothing: { kind: \"say\", text, heading?, image? }, { kind: \"heading\", text }, { kind: \"note\", text } (your team only), { kind: \"image\", url, alt? }, { kind: \"divider\" }, { kind: \"widget\", widget, config }." }
  }, ["definition"], true, async (run, args, ctx, id) => {
    const { workflow, definition: before } = await readWorkflowForEditing(ctx.orgId, id), definition = adoptPages(parseJsonArg(args.definition, "definition") as JsonObject, before), problem = callOnlyProblem(definition), errors = [...definitionProblems(definition), ...(problem ? [problem] : [])];
    if (errors.length) return { ok: false, errors };
    return await saveWorkflowDraft(run, ctx, workflow, before, definition, "Changed the workflow.");
  }),
  tool("workflow_publish", "Publish a document workflow's changes: new documents use it from then on. Only when the person asks to publish.", {}, [], true, async (run, _args, ctx, id) => {
    const workflow = await (await import("./publish.js")).publishWorkflow(ctx, id);
    noteDone(run, "Published the workflow.");
    return { ok: true, version: Number(workflow.current_version || 0) };
  })
];

export const workflowEditInstructions = `## Document workflows
A document workflow is the guided pages a rep or customer walks through to fill in a document. Read one with workflow_read, change it with workflow_change, name it with workflow_rename. A change is kept as a draft and shows in its editor (Templates › Workflows); new documents use it once it is published, which you do only when they ask (workflow_publish).`;
