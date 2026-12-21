// The call script workspace (GP-706, config `flow_template/call_script_edit`, docs/architecture/call-scripts.md "Writing a
// script with the agent"): a call script opened in Communications › Call scripts is an agentic workspace about that script
// (subject `call_script`, one conversation per script): the conversation on the left and the script's editor beside it
// (apps/documents/studio.js, its host widget `script`). New script makes a blank, untitled script and opens it here; the
// flow's opening line (data) asks what to call it and its steps what it should do. The agent reads the script as pages of
// lines and changes it with the tools below: every change is kept as the script's draft, which the open editor lays out
// and follows; calls play it once the person publishes.

import type { AgentRun, AgentTool } from "../../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, parseJsonValue, toolError, type JsonObject } from "../../agents/util.js";
import { registerAgenticContext, registerAgenticDone, registerAgenticOpening, registerAgenticReopen } from "../../flows/agentic.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, forbidden, notFound } from "../../platform/errors.js";
import { INPUTS, isCallScript, pageLines, publishCallScriptFlow, requireCallScriptEditor, type Line } from "./script-workflows.js";

export const CALL_SCRIPT_EDIT_FLOW_ID = "call_script_edit";
/** The workspace's conversation: `agentic-flow:call_script_edit:<call script id>`. */
export const CALL_SCRIPT_EDIT_SUBJECT = `agentic-flow:${CALL_SCRIPT_EDIT_FLOW_ID}:`;

/** What the agent writes for a question, and the workflow item kind each is (studio.js CALL_SCRIPT_KINDS). */
const ASKS: Record<string, { kind: string; multiline?: boolean }> = {
  text: { kind: "text" }, paragraph: { kind: "text", multiline: true }, number: { kind: "number" }, money: { kind: "currency" },
  percent: { kind: "percent" }, date: { kind: "date" }, select: { kind: "select" }, multi: { kind: "multi_select" }, yes_no: { kind: "boolean" }
};
const MAX_PAGES = 20, MAX_LINES = 60;

export type ScriptPage = { title: string; lines: Line[] };
type AgentLine = { say: string } | { ask: string; answer: string; options?: string[]; required?: boolean };

const storage = () => import("../../documents/storage.js");

/** One of this organization's call scripts with what is being edited: the draft, else the published version. */
export async function readCallScriptForEditing(orgId: string, id: string) {
  const { readDocumentWorkflow, readDocumentWorkflowVersion } = await storage();
  const workflow = await readDocumentWorkflow(orgId, id).catch(() => null) as JsonObject | null;
  if (!workflow || !isCallScript(workflow)) throw notFound("call_script_not_found", "That call script was not found.");
  const draft = asObject(workflow.draft);
  const version = Number(workflow.current_version || 0);
  const published = version ? asObject(asObject(await readDocumentWorkflowVersion(orgId, cleanText(workflow.id), version).catch(() => null)).definition) : {};
  const definition = Object.keys(asObject(draft.definition)).length ? asObject(draft.definition) : published;
  const pages: ScriptPage[] = asArray(draft.pages).length
    ? asArray(draft.pages).map(asObject).map((page) => ({ title: cleanText(page.title), lines: asArray(page.lines).map(asObject) as Line[] }))
    : asArray(definition.steps).map(asObject).map((step) => ({ title: cleanText(step.title), lines: pageLines(step) }));
  const hasDraft = Boolean(asArray(draft.pages).length || Object.keys(asObject(draft.definition)).length);
  return { workflow, pages, hasDraft, untitled: asObject(workflow.metadata).untitled === true };
}

export async function requireCallScriptEditing(ctx: PlatformAuthContext, id: string) {
  await requireCallScriptEditor(ctx);
  return readCallScriptForEditing(ctx.orgId, id);
}

const isEmpty = (pages: ScriptPage[]) => !pages.some((page) => page.lines.length);

/** A page as the agent reads it: what the caller says, and each question with the kind of answer it takes. */
function readable(page: ScriptPage) {
  const answerOf = (item: JsonObject) => {
    const input = INPUTS[cleanText(item.kind)] || "text";
    return input === "text" && asObject(item.presentation).multiline === true ? "paragraph" : input === "multi" ? "multi" : input;
  };
  return {
    title: page.title,
    lines: page.lines.map((line): AgentLine => "say" in line ? { say: line.say } : {
      ask: cleanText(line.item.label), answer: answerOf(line.item),
      ...(asArray(line.item.options).length ? { options: asArray(line.item.options).map((option) => cleanText(asObject(option).label || asObject(option).value)).filter(Boolean) } : {}),
      ...(line.item.required === true ? { required: true } : {})
    })
  };
}

/** The pages the agent wrote, as the editor's lines (`{ say }` a text element, `{ item }` a field). Throws what to fix. */
export function scriptPagesFromAgent(value: unknown): ScriptPage[] {
  const pages = asArray(value).map(asObject);
  if (!pages.length) throw badRequest("call_script_pages_invalid", "pages must be a list of at least one page.");
  if (pages.length > MAX_PAGES) throw badRequest("call_script_pages_invalid", `A script has at most ${MAX_PAGES} pages.`);
  const keys = new Set<string>();
  const keyOf = (label: string, at: number) => {
    const base = (label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40)) || `question_${at}`;
    let key = /^[a-z]/.test(base) ? base : `q_${base}`, n = 2;
    while (keys.has(key)) key = `${base}_${n++}`;
    keys.add(key);
    return key;
  };
  let asked = 0;
  return pages.map((page, pageIndex) => {
    const lines = asArray(page.lines).map(asObject);
    if (lines.length > MAX_LINES) throw badRequest("call_script_pages_invalid", `Page ${pageIndex + 1} has more than ${MAX_LINES} lines.`);
    return {
      title: cleanText(page.title).slice(0, 120),
      lines: lines.map((line, lineIndex): Line => {
        const where = `Page ${pageIndex + 1}, line ${lineIndex + 1}`;
        const say = cleanText(line.say);
        if (say) return { say: say.slice(0, 4000) };
        const label = cleanText(line.ask).slice(0, 300);
        if (!label) throw badRequest("call_script_pages_invalid", `${where}: give either say (words to read out) or ask (a question).`);
        const answer = cleanText(line.answer || "text").toLowerCase();
        const kind = ASKS[answer];
        if (!kind) throw badRequest("call_script_pages_invalid", `${where}: answer must be one of ${Object.keys(ASKS).join(", ")}.`);
        const options = asArray(line.options).map((option) => cleanText(option).slice(0, 160)).filter(Boolean).slice(0, 60);
        if ((answer === "select" || answer === "multi") && options.length < 2) throw badRequest("call_script_pages_invalid", `${where}: a ${answer} question needs at least two options.`);
        asked += 1;
        return { item: {
          kind: kind.kind, label, writes: `params.${keyOf(label, asked)}`, required: line.required === true,
          ...(kind.multiline ? { presentation: { multiline: true } } : {}),
          ...(options.length && (answer === "select" || answer === "multi") ? { options: options.map((option) => ({ value: option.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || option.slice(0, 60), label: option })) } : {})
        } };
      })
    };
  });
}

/** What the agent knows about the script on every turn, and how the workspace works. */
export async function callScriptContext(ctx: PlatformAuthContext, id: string) {
  const editing = await requireCallScriptEditing(ctx, id).catch(() => null);
  if (!editing) return "";
  const { workflow, pages, hasDraft, untitled } = editing;
  const version = Number(workflow.current_version || 0);
  const outline = pages.map((page, index) => `${index + 1}. ${page.title || "(no title)"}: ${page.lines.map((line) => "say" in line ? `says "${line.say.slice(0, 80)}"` : `asks "${cleanText(line.item.label)}"`).join("; ") || "empty"}`).join("\n");
  return `The open call script: ${untitled ? "not named yet" : `"${cleanText(workflow.name)}"`} (call_script_id ${cleanText(workflow.id)}), ${isEmpty(pages) ? "empty so far" : `${pages.length} page(s)`}, ${version ? `published as version ${version}` : "never published"}${hasDraft ? ", with changes not published yet" : ""}.
Its pages:
${outline || "(none yet)"}

You are beside this script in its editor. A call script is what the person on a call reads out and asks, page by page, top to bottom: words to say, and questions whose answers are written down. Change it with call_script_write (read it first with call_script_read: the person may have changed it by hand), and name it with call_script_rename. Every change shows in the editor at once and is kept until it is published; calls play it only after the person presses Publish (top right), so say so once the script is ready. Write the words as the caller would say them, short and natural, with the company's name where it fits. Keep replies to one or two short sentences, never show ids, keys or JSON, and never say "AI".`;
}

registerAgenticOpening(CALL_SCRIPT_EDIT_FLOW_ID, async (ctx, subject, lines) => {
  const editing = await readCallScriptForEditing(ctx.orgId, cleanText((subject as { call_script_id?: string }).call_script_id)).catch(() => null);
  // A new script: the flow's own opening (data) asks what to call it.
  if (!editing || editing.untitled) return lines;
  const name = cleanText(editing.workflow.name) || "this script";
  return isEmpty(editing.pages)
    ? [{ content: `What should ${name} do on the call?`, suggested_replies: ["Book an appointment", "Qualify a new lead", "Follow up on a quote"], composer_placeholder: "Describe the call..." }]
    : [{ content: `This is ${name}. Tell me what to change and I'll do it here, or edit it yourself.`, suggested_replies: ["Make it shorter", "Add a question", "Make it friendlier"], composer_placeholder: "Say what to change..." }];
});
registerAgenticContext(CALL_SCRIPT_EDIT_FLOW_ID, (ctx, about) => callScriptContext(ctx, cleanText((about as { call_script_id?: string }).call_script_id)));
registerAgenticReopen(CALL_SCRIPT_EDIT_FLOW_ID, async (ctx, { record }) => {
  const editing = await readCallScriptForEditing(ctx.orgId, record).catch(() => null);
  if (!editing || editing.untitled || isEmpty(editing.pages)) return null;
  return { content: `What would you like to change on ${cleanText(editing.workflow.name) || "this script"}?`, suggested_replies: ["Make it shorter", "Add a question", "Make it friendlier"], composer_placeholder: "Say what to change..." };
});
registerAgenticDone(CALL_SCRIPT_EDIT_FLOW_ID, () => true);

// ── The agent's tools, in the workspace only ─────────────────────────────────

const subjectOf = (run: AgentRun) => cleanText(run.scratch.threadSubjectId || run.subjectId);
const workspaceScript = (run: AgentRun) => subjectOf(run).startsWith(CALL_SCRIPT_EDIT_SUBJECT) ? subjectOf(run).slice(CALL_SCRIPT_EDIT_SUBJECT.length) : "";

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: (run: AgentRun, args: JsonObject, ctx: PlatformAuthContext, id: string) => Promise<JsonObject>): AgentTool {
  return {
    name,
    description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    ...(write ? {} : { publication: { effect: "read" as const } }),
    gate: (run: AgentRun) => !workspaceScript(run) ? "Call scripts are written in Communications › Call scripts: open the script there."
      : write && (run.settings.allow_actions === false || run.scratch.actionsAllowed === false) ? "Assistant actions are disabled." : true as const,
    async execute(run, args) {
      try {
        if (!run.ctx) throw forbidden("call_scripts_user", "A signed-in user is required to edit call scripts.");
        const id = workspaceScript(run);
        await requireCallScriptEditing(run.ctx, id);
        return await execute(run, args, run.ctx, id);
      } catch (error) {
        return toolError(errorMessage(error));
      }
    }
  };
}

export const callScriptTools: AgentTool[] = [
  tool("call_script_read", "Read the open call script: its name and its pages, each a list of lines in reading order: { say } is what the caller reads out, { ask, answer, options?, required? } a question and the kind of answer it takes.", {}, [], false, async (_run, _args, ctx, id) => {
    const { workflow, pages, hasDraft, untitled } = await readCallScriptForEditing(ctx.orgId, id);
    return { name: untitled ? "" : cleanText(workflow.name), named: !untitled, published_version: Number(workflow.current_version || 0), unpublished_changes: hasDraft, pages: pages.map(readable) };
  }),
  tool("call_script_rename", "Name the open call script (what the list of scripts and the call screen show).", { name: { type: "string", description: "The script's name, short, such as \"New lead first call\"." } }, ["name"], true, async (run, args, ctx, id) => {
    const name = cleanText(args.name).slice(0, 120);
    if (!name) return toolError("Give the script a name.");
    const { patchDocumentWorkflow } = await storage();
    const workflow = await patchDocumentWorkflow(ctx.orgId, id, { name, metadata: { untitled: false } }, ctx) as JsonObject;
    await publishCallScriptFlow(ctx, workflow);
    run.changeLog.push(`Named the script "${name}".`);
    return { ok: true, name };
  }),
  tool("call_script_write", "Replace the open call script's pages with these (start from call_script_read and send every page, not only the changed one). The editor lays them out at once; calls play them after the person publishes.", {
    pages: { type: "string", description: `The pages as a JSON array: [{ "title": "Greeting", "lines": [{ "say": "Hi, this is ... from ..." }, { "ask": "What can we help you with?", "answer": "paragraph" }, { "ask": "Best time for a visit?", "answer": "select", "options": ["Morning", "Afternoon"], "required": true }] }]. answer is one of ${Object.keys(ASKS).join(", ")}; select and multi need options.` },
    change_note: { type: "string", description: "One plain sentence saying what changed." }
  }, ["pages"], true, async (run, args, ctx, id) => {
    const pages = scriptPagesFromAgent(parseJsonValue(args.pages, "pages"));
    const { patchDocumentWorkflow } = await storage();
    await patchDocumentWorkflow(ctx.orgId, id, { draft: { pages, saved_at: new Date().toISOString(), by: "agent" } }, ctx);
    run.changeLog.push(cleanText(args.change_note) || "Changed the script.");
    return { ok: true, pages: pages.length, lines: pages.reduce((sum, page) => sum + page.lines.length, 0) };
  })
];

export const callScriptInstructions = `## Call scripts
A call script is what someone reads out and asks on a phone call, page by page. Scripts are written in their own workspace (Communications › Call scripts, the agentic flow call_script_edit), where call_script_read, call_script_rename and call_script_write work on the open script. Anywhere else, tell the person to open the script there.`;
