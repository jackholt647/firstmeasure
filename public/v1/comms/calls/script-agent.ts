// The call script workspace (GP-706, config `flow_template/call_script_edit`, docs/architecture/call-scripts.md "Writing a
// script with the agent"): a call script opened in Communications › Call scripts is an agentic workspace about that script
// (subject `call_script`, one conversation per script): the conversation on the left and the script's editor beside it
// (apps/documents/studio.js, its host widget `script`). New script makes a blank, untitled script and opens it here; the
// flow's opening line (data) asks what to call it and its steps what it should do. The agent reads the script as pages of
// lines and changes it with the tools below: every change is kept as the script's draft, which the open editor lays out
// and follows; calls play it once the person publishes.

import type { AgentRun, AgentTool } from "../../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, parseJsonValue, toolError, type JsonObject } from "../../agents/util.js";
import { workflowLines, type Line } from "../../documents/workflows/lines.js";
import { answersOf, applyPageEdits, isField, linesOf, lineWords, PAGE_CHANGE_PROPS, pageRoutes, placed, readPages, scriptActions, shownLine, shownWords, type LineSource } from "../../documents/workflows/page-edits.js";
import { definitionProblems, LAYOUT_WORDS, pageChangesGuide, pagesFacts, routeText, saveWorkflowDraft } from "../../documents/workflows/workflow-flow.js";
import { noteDone, registerEditorFlow, summarized, takeSummary, type EditorRecord } from "../../flows/editor-assistant.js";
import { BRACKET_GAP } from "../../documents/text-edits.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, forbidden, notFound } from "../../platform/errors.js";
import { callInput, isCallScript, pageLines, requireCallScriptEditor } from "./script-workflows.js";

export const CALL_SCRIPT_EDIT_FLOW_ID = "call_script_edit";
/** The workspace's conversation: `agentic-flow:call_script_edit:<call script id>`. */
export const CALL_SCRIPT_EDIT_SUBJECT = `agentic-flow:${CALL_SCRIPT_EDIT_FLOW_ID}:`;

const GAPS = "Nothing was saved. Never leave a [gap in brackets] to fill in: write {{contact.first_name}} (who is called), {{user.first_name}} (whoever is calling), {{organization.name}} (the company) or {{project.title}}, which are read out filled in, or words that need none.";

/** What the agent writes for a question, and the workflow item kind each is (studio.js CALL_SCRIPT_KINDS). */
const ASKS: Record<string, { kind: string; multiline?: boolean; input?: string }> = {
  text: { kind: "text" }, paragraph: { kind: "text", multiline: true }, number: { kind: "number" }, money: { kind: "currency" },
  percent: { kind: "percent" }, date: { kind: "date" }, select: { kind: "select" }, multi: { kind: "multi_select" }, yes_no: { kind: "boolean" },
  phone: { kind: "text", input: "phone" }, email: { kind: "text", input: "email" }, address: { kind: "text", input: "address" }
};
const MAX_PAGES = 20, MAX_LINES = 60;

/** More a question can say, as it is stored: a hint, a line under it, the field its answer is kept in, its limits. */
const ASK_SETTINGS = ["description", "placeholder", "saves_to", "min", "max", "unit", "display"];
/** An answer as the agent reads and writes it: its words, or with an icon and a sentence under them for cards. */
const optionWords = (value: unknown): unknown => {
  const option = asObject(value), label = cleanText(option.label || option.value), icon = cleanText(option.icon), description = cleanText(option.description);
  return typeof value === "string" ? value : !label ? "" : icon || description ? { label, ...(icon ? { icon } : {}), ...(description ? { description } : {}) } : label;
};

export type ScriptPage = { title: string; lines: JsonObject[] };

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
    ? asArray(draft.pages).map(asObject).map((page) => ({ title: cleanText(page.title), lines: asArray(page.lines).map(asObject).map((line) => line.item ? asObject(line.item) : { kind: "say", text: cleanText(line.say) }) }))
    : asArray(definition.steps).map(asObject).map((step) => ({ title: cleanText(step.title), lines: pageLines(step) }));
  const hasDraft = Boolean(asArray(draft.pages).length || Object.keys(asObject(draft.definition)).length);
  // Pages an earlier assistant wrote, which no editor has laid out yet, are laid out here.
  const laid = asArray(draft.pages).length && !asArray(asObject(draft.definition).steps).length ? scriptDefinition(cleanText(workflow.name), pages, definition) : definition;
  return { workflow, pages, definition: laid, hasDraft, untitled: asObject(workflow.metadata).untitled === true };
}

export async function requireCallScriptEditing(ctx: PlatformAuthContext, id: string) {
  await requireCallScriptEditor(ctx);
  return readCallScriptForEditing(ctx.orgId, id);
}

const isEmpty = (pages: ScriptPage[]) => !pages.some((page) => page.lines.length);

/** A question as the agent reads and writes it: its words and the kind of answer it takes. */
const askedWords = (item: JsonObject): JsonObject => ({
  ask: cleanText(item.label), answer: callInput(item) || cleanText(item.kind),
  ...(asArray(item.options).length ? { options: asArray(item.options).map(optionWords).filter(Boolean) } : {}),
  ...(item.required === true ? { required: true } : {}), ...Object.fromEntries(ASK_SETTINGS.filter((key) => item[key] !== undefined && item[key] !== "").map((key) => [key, item[key]]))
});

/** A script's definition with these pages in place of its own; how it looks and how its calls end stay. */
function scriptDefinition(name: string, pages: ScriptPage[], base: JsonObject): JsonObject {
  const { start: _start, ...kept } = base, first = { schema_version: 1, contract: { params: {}, outputs: {} }, ...kept, name: name || cleanText(base.name) || "Call script", steps: [{ id: "page_0", title: "", audience: ["internal"], sections: [{ id: "section_1", title: "", items: [] }] }] };
  const { definition } = applyPageEdits(first, pages.map((page) => ({ op: "add_page", title: page.title, lines: page.lines })), (line) => line, { outcomes: true });
  return { ...definition, steps: asArray(definition.steps).slice(1) };
}

/** The pages the agent wrote, as the lines a script is stored in. Throws what to fix. */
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
      lines: lines.map((line, lineIndex): JsonObject => {
        const where = `Page ${pageIndex + 1}, line ${lineIndex + 1}`;
        let shown;
        try { shown = shownLine(line, { script: true }); } catch (error) { throw badRequest("call_script_pages_invalid", `${where}: ${errorMessage(error)}`); }
        if (shown) return shown;
        const label = cleanText(line.ask).slice(0, 300);
        if (!label) throw badRequest("call_script_pages_invalid", `${where}: give say (words to read out), ask (a question), note, heading, picture, widget or do.`);
        const answer = cleanText(line.answer || "text").toLowerCase();
        const kind = ASKS[answer];
        if (!kind) throw badRequest("call_script_pages_invalid", `${where}: answer must be one of ${Object.keys(ASKS).join(", ")}.`);
        const options = asArray(line.options).map((option) => {
          const given = asObject(option), icon = cleanText(given.icon), description = cleanText(given.description).slice(0, 300);
          return { label: cleanText(typeof option === "object" ? given.label || given.value : option).slice(0, 160), ...(/^fa-[a-z0-9-]+$/.test(icon) ? { icon } : {}), ...(description ? { description } : {}) };
        }).filter((option) => option.label).slice(0, 60);
        if ((answer === "select" || answer === "multi") && options.length < 2) throw badRequest("call_script_pages_invalid", `${where}: a ${answer} question needs at least two options.`);
        asked += 1;
        return {
          kind: kind.kind, label, writes: `params.${keyOf(label, asked)}`, required: line.required === true,
          ...(kind.multiline ? { presentation: { multiline: true } } : {}), ...(kind.input ? { input: kind.input } : {}),
          ...Object.fromEntries(ASK_SETTINGS.filter((key) => line[key] !== undefined && line[key] !== null && line[key] !== "").map((key) => [key, line[key]])),
          ...(options.length && (answer === "select" || answer === "multi") ? { options: options.map((option) => ({ value: option.label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || option.label.slice(0, 60), ...option })) } : {})
        };
      })
    };
  });
}

/** A line as the agent is told about it: what is read out or shown, or the question with the kind of answer it takes. */
const told = (line: Line): JsonObject => ({ id: line.id, ...(shownWords(line) || { ...askedWords(line), ...placed(line) }) });

/** What the agent knows about the script on every turn, and how the workspace works. */
export async function callScriptRecord(ctx: PlatformAuthContext, id: string): Promise<EditorRecord | null> {
  const editing = await requireCallScriptEditing(ctx, id).catch(() => null);
  if (!editing) return null;
  const { workflow, definition, hasDraft, untitled } = editing, pages = readPages(definition), routes = pageRoutes(definition), empty = isEmpty(editing.pages), version = Number(workflow.current_version || 0);
  const outline = pages.map((page, index) => `${index + 1}. ${page.title || "(no title)"} [page ${page.id}]: ${linesOf(page).map((line) => `${line.id} ${line.kind === "say" ? "says " : ""}${lineWords(line, (field) => `asks "${cleanText(field.label)}"${asArray(field.options).length ? ` (${asArray(field.options).slice(0, 12).map((option) => cleanText(asObject(option).label)).join(" / ")})` : ""}`)}`).join("; ") || "empty"}${routes.has(page.id) ? `. Goes: ${routes.get(page.id)!.map(routeText).join("; ")}` : ""}`).join("\n");
  return {
    name: untitled ? "this script" : cleanText(workflow.name) || "this script",
    facts: { ...pagesFacts(pages), empty, published: version > 0, has_draft: hasDraft },
    isNew: untitled,
    context: `The open call script: ${untitled ? "not named yet" : `"${cleanText(workflow.name)}"`} (call_script_id ${cleanText(workflow.id)}), ${empty ? "empty so far" : `${pages.length} page(s)`}, ${version ? `published as version ${version}` : "never published"}${hasDraft ? ", with changes not published yet" : ""}.
Its pages, played ${LAYOUT_WORDS[workflowLines().layoutOf(definition, true)]}, each with its lines (id, then what is said, asked, shown or done):
${outline.slice(0, 14_000) || "(none yet)"}${asArray(definition.outcomes).length ? `\nHow a call can end: ${asArray(definition.outcomes).map((outcome) => cleanText(asObject(outcome).label)).join(", ")}.` : ""}

You are beside this script in its editor. A call script is what the person on a call reads out and asks, page by page, top to bottom: words to say, questions whose answers are written down, notes and pictures for the caller, widgets, and things it does by itself when its page is left (send a text, make a to-do). Change it with call_script_change, naming pages and lines by the ids above; write a new or empty one with call_script_write, and name it with call_script_rename. Every change shows in the editor at once and is kept until it is published; calls play it only after that (the Publish button, or call_script_publish when they ask you to). Write the words as the caller would say them, short and natural. What FirstMate knows is written as its value and read out filled in: {{contact.first_name}} and {{contact.last_name}} (who is called), {{user.first_name}} (whoever is calling), {{organization.name}} (the company), {{project.title}}; never a [gap in brackets].`
  };
}
export const callScriptContext = async (ctx: PlatformAuthContext, id: string) => (await callScriptRecord(ctx, id))?.context || "";
registerEditorFlow(CALL_SCRIPT_EDIT_FLOW_ID, "call_script_id", callScriptRecord);

// ── The agent's tools ────────────────────────────────────────────────────────

const subjectOf = (run: AgentRun) => cleanText(run.scratch.threadSubjectId || run.subjectId);
const workspaceScript = (run: AgentRun) => subjectOf(run).startsWith(CALL_SCRIPT_EDIT_SUBJECT) ? subjectOf(run).slice(CALL_SCRIPT_EDIT_SUBJECT.length) : "";
const scriptProp = { type: "string", description: "The call script's id or name. Leave out in the script's own workspace." };

/** The call script a tool is about: its id or name, else the workspace's. */
async function scriptArg(run: AgentRun, args: JsonObject) {
  const wanted = cleanText(args.call_script) || workspaceScript(run);
  if (wanted && wanted === workspaceScript(run)) return wanted;
  const rows = await (await storage()).listDocumentWorkflows(run.orgId, { purpose: "call_script" }), names = rows.slice(0, 30).map((row) => `${cleanText(row.name)} (${cleanText(row.id)})`).join(", ") || "there is none yet";
  if (!wanted) throw new Error(`Say which call script: ${names}.`);
  const plain = (value: unknown) => cleanText(value).toLowerCase().replace(/\s+/g, " ");
  const exact = rows.filter((row) => cleanText(row.id) === wanted || plain(row.name) === plain(wanted)), found = exact.length ? exact : rows.filter((row) => plain(row.name).includes(plain(wanted)));
  if (found.length !== 1) throw new Error(`${found.length ? "More than one call script matches" : "There is no call script"} "${wanted}": ${found.length ? found.map((row) => `${cleanText(row.name)} (${cleanText(row.id)})`).join(", ") : names}.`);
  return cleanText(found[0]!.id);
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: (run: AgentRun, args: JsonObject, ctx: PlatformAuthContext, id: string) => Promise<JsonObject>): AgentTool {
  const props = { call_script: scriptProp, ...properties };
  return {
    name,
    description,
    parameters: { type: "object", properties: write ? summarized(props) : props, required, additionalProperties: false },
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, given) {
      try {
        if (!run.ctx) throw forbidden("call_scripts_user", "A signed-in user is required to edit call scripts.");
        await requireCallScriptEditor(run.ctx);
        const args = write ? takeSummary(run, given) : given, id = await scriptArg(run, args);
        await requireCallScriptEditing(run.ctx, id);
        return await execute(run, args, run.ctx, id);
      } catch (error) {
        return toolError(errorMessage(error));
      }
    }
  };
}

/** A line as the agent writes it: `{ ask, answer, options?, required? }`, or what is shown or done (shownLine). */
function scriptLine(definition: JsonObject): LineSource {
  const used = answersOf(definition);
  return (value, before) => {
    // Changing a question: its settings as they are, with the ones named.
    const now = before && isField(before) ? askedWords(before) : null, given = Object.fromEntries(["ask", "answer", "options", "required", ...ASK_SETTINGS].filter((key) => value[key] !== undefined && !(now && key === "options" && value.options === before!.options)).map((key) => [key, value[key]]));
    const wanted = now ? { ...now, ...given } : value;
    // A question that no longer picks from a list has no answers to keep.
    if (now && !["select", "multi"].includes(cleanText(wanted.answer))) delete wanted.options;
    const line = scriptPagesFromAgent([{ title: "", lines: [wanted] }])[0]!.lines[0]!;
    if (!isField(line) || now) return line;
    let key = cleanText(line.writes), n = 2;
    while (used.has(key)) key = `${cleanText(line.writes)}_${n++}`;
    used.add(key);
    return { ...line, writes: key };
  };
}

export const callScriptTools: AgentTool[] = [
  tool("call_script_read", "Read a call script as it is being edited: its name and its pages, each a list of lines in reading order with the id a change names it by: { say } is what the caller reads out, { ask, answer, options?, required? } a question and the kind of answer it takes, { note }, { heading }, { picture } and { widget } what the caller sees, { do, input } something done when the page is left. actions: true adds everything a script can do, with its input.", { actions: { type: "boolean" } }, [], false, async (_run, args, ctx, id) => {
    const { workflow, definition, hasDraft, untitled } = await readCallScriptForEditing(ctx.orgId, id), routes = pageRoutes(definition);
    return { name: untitled ? "" : cleanText(workflow.name), named: !untitled, published_version: Number(workflow.current_version || 0), unpublished_changes: hasDraft, layout: workflowLines().layoutOf(definition, true), outcomes: asArray(definition.outcomes).map((outcome) => cleanText(asObject(outcome).label)), pages: readPages(definition).map((page) => ({ id: page.id, title: page.title, ...(routes.has(page.id) ? { goes: routes.get(page.id) } : {}), lines: linesOf(page).map(told) })), ...(args.actions === true ? { actions: scriptActions() } : {}) };
  }),
  tool("call_script_rename", "Name a call script (what the list of scripts and the call screen show).", { name: { type: "string", description: "The script's name, short, such as \"New lead first call\"." } }, ["name"], true, async (run, args, ctx, id) => {
    const name = cleanText(args.name).slice(0, 120);
    if (!name) return toolError("Give the script a name.");
    await (await import("../../documents/workflows/publish.js")).patchWorkflow(ctx, id, { name, metadata: { untitled: false } });
    noteDone(run, `Named the script "${name}".`);
    return { ok: true, name };
  }),
  tool("call_script_change", `Change a call script: only what is named changes, everything else stays as it is. Changes apply in order; ids come from call_script_read or what you are told about the open script, and new ones are returned. Ops:
${pageChangesGuide(`lines: [{ say: "..." } or { ask: "...", answer: "select", options: ["..."], required? }]`)}
- route {id: a question, option, outcome: "Booked"}: that answer ends the call this way; outcome {outcome, label? or remove: true}: add, rename or remove a way a call can end
- {do: "<automation id>", input, label?}: a line that does something by itself when its page is left, such as communications.sendSms.v1, work.createTodo.v1 or crm.callLists.add.v1 (call_script_read with actions: true lists them all with their input). Put it on the page after the answer it depends on, with when. The words of a text or email are the company's own: ask for them.
A question's values are ask, answer (${Object.keys(ASKS).join(", ")}), options, required, description, placeholder, saves_to (the field its answer is kept in: contact.email, project.address, contact.cf.<field>) and display (how answers are shown: list, cards or dropdown; leave out for buttons). An option is its words, or { label, icon: "fa-house", description } for cards. width: "half" or "third" puts lines beside each other. when compares one answer: params.<its question's key> == 'value'.`, { changes: { type: "array", items: { type: "object", properties: PAGE_CHANGE_PROPS, required: ["op"], additionalProperties: true } } }, ["changes"], true, async (run, args, ctx, id) => {
    const { workflow, definition: before } = await readCallScriptForEditing(ctx.orgId, id), changes = asArray(args.changes).map(asObject).slice(0, 40);
    if (!changes.length) return toolError("Say what to change.");
    if (BRACKET_GAP.test(JSON.stringify(changes))) return toolError(GAPS);
    if (!asArray(before.steps).length) return toolError("The script is empty: write it with call_script_write.");
    const { definition, created } = applyPageEdits(before, changes, scriptLine(before), { outcomes: true }), errors = definitionProblems(definition);
    if (errors.length) return { ok: false, errors };
    return { ...await saveWorkflowDraft(run, ctx, workflow, before, definition, "Changed the script."), ...(created.length ? { new_ids: created } : {}) };
  }),
  tool("call_script_write", "Write a new or empty call script, or replace all of one with these pages (to change a part of one use call_script_change). Calls play it after it is published.", {
    pages: { type: "string", description: `The pages as a JSON array: [{ "title": "Greeting", "lines": [{ "say": "Hi {{contact.first_name}}, this is {{user.first_name}} with {{organization.name}}." }, { "ask": "What can we help you with?", "answer": "paragraph" }, { "ask": "Best time for a visit?", "answer": "select", "options": ["Morning", "Afternoon"], "required": true }, { "note": "Offer Saturday only when they work weekdays." }] }]. A line is say, ask, note (for the caller only), heading, picture, widget or do, as in call_script_change. answer is one of ${Object.keys(ASKS).join(", ")}; select and multi need options.` }
  }, ["pages"], true, async (run, args, ctx, id) => {
    if (BRACKET_GAP.test(JSON.stringify(args.pages ?? ""))) return toolError(GAPS);
    const pages = scriptPagesFromAgent(parseJsonValue(args.pages, "pages")), { workflow, definition: before } = await readCallScriptForEditing(ctx.orgId, id), definition = scriptDefinition(cleanText(workflow.name), pages, before), errors = definitionProblems(definition);
    if (errors.length) return { ok: false, errors };
    return { ...await saveWorkflowDraft(run, ctx, workflow, before, definition, "Changed the script."), lines: pages.reduce((sum, page) => sum + page.lines.length, 0) };
  }),
  tool("call_script_publish", "Publish a call script's changes: calls, call lists and automations that use it play it from then on. Only when the person asks to publish.", {}, [], true, async (run, _args, ctx, id) => {
    const workflow = await (await import("../../documents/workflows/publish.js")).publishWorkflow(ctx, id);
    noteDone(run, "Published the script.");
    return { ok: true, version: Number(workflow.current_version || 0) };
  })
];

export const callScriptInstructions = `## Call scripts
A call script is what someone reads out and asks on a phone call, page by page. Read one with call_script_read, change it with call_script_change, name it with call_script_rename. A change is kept as a draft and shows in its editor (Communications › Call scripts); calls play it once it is published, which you do only when they ask (call_script_publish).`;
