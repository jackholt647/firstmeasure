// The cards' and editors' menus in the shared assistant (GP-758): name, tag, copy, put away, bring back, go back to an
// earlier version, for everything a visual editor opens. The published actions studio.records.* do the work
// (studio-records-publication.ts); here a record is found by its name, or is the one open beside the conversation.

import { invokePublishedAction } from "../agents/platform_tools.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { noteChange, openEditorRecord } from "../flows/editor-assistant.js";
import { STUDIO_RECORD_CHANGES, STUDIO_RECORD_KINDS, studioRecordChanges, type StudioRecord, type StudioRecordKind } from "./studio-records.js";

/** What each editor's flow is about; two of them hold two kinds, tried in order. */
const OPEN: Record<string, StudioRecordKind[]> = {
  template_edit: ["document_template", "marketing_design"], marketing_piece_edit: ["marketing_piece"], presentation_edit: ["presentation"], folder_document_edit: ["folder_document"], theme_edit: ["theme"],
  web_page_edit: ["website_page", "portal_page"], form_build: ["form"], workflow_edit: ["workflow"], call_script_edit: ["call_script"], message_edit: ["message"], staff_workflow_edit: ["staff_workflow"]
};
const SAID: Record<string, (was: StudioRecord, now: StudioRecord) => string> = {
  rename: (was, now) => `Renamed ${was.name} to ${now.name}`, tags: (_was, now) => now.tags.length ? `Tagged ${now.name}: ${now.tags.join(", ")}` : `Took the tags off ${now.name}`, duplicate: (_was, now) => `Made ${now.name}`,
  archive: (was) => `Archived ${was.name}`, restore: (_was, now) => `Brought back ${now.name}`, discard_draft: (_was, now) => `Dropped the unpublished changes to ${now.name}`, restore_version: (_was, now) => `Went back to an earlier version of ${now.name}`,
  make_default: (_was, now) => `Made ${now.name} the default`, move: (_was, now) => `Moved ${now.name}`, delete: (was) => `Deleted ${was.name}`
};
const plain = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const invoke = async (run: AgentRun, action: string, input: JsonObject, key?: string) => asObject((await invokePublishedAction(run, action, input, key)).value);

/** The record meant: the open one when none is named, else by id or name among its kind. */
async function recordArg(run: AgentRun, args: JsonObject): Promise<StudioRecord> {
  const wanted = cleanText(args.record), asked = cleanText(args.kind), open = openEditorRecord(run), openKinds = open ? OPEN[open.flowId] || [] : [];
  if (!wanted && !openKinds.length) throw new Error("Say which one: pass kind and record (studio_records lists them).");
  const kinds = asked ? [asked] : openKinds;
  if (!kinds.length) throw new Error("Say what kind of record it is.");
  let refused: unknown = null;
  for (const kind of kinds) {
    let rows: StudioRecord[] = [];
    const lists = kind === "document" ? [{ kind, project_id: cleanText(args.project_id) || cleanText(run.scratch.projectId) }] : [{ kind }, { kind, archived: true }];
    try { rows = (await Promise.all(lists.map((input) => invoke(run, "studio.records.list", input)))).flatMap((answer) => asArray(answer.records) as StudioRecord[]); }
    catch (error) { refused = error; continue; }
    const id = wanted || open!.record, direct = rows.find((row) => row.id === id);
    if (direct) return direct;
    const exact = rows.filter((row) => plain(row.name) === plain(id)), found = exact.length ? exact : rows.filter((row) => plain(row.name).includes(plain(id)));
    const live = found.filter((row) => row.status === "active"), chosen = live.length ? live : found;
    if (chosen.length === 1) return chosen[0]!;
    if (chosen.length > 1) throw new Error(`More than one matches "${id}": ${chosen.slice(0, 8).map((row) => `${row.name} (${row.id})`).join(", ")}. Ask which one, or pass its id.`);
  }
  if (refused) throw refused;
  throw new Error(`There is no ${kinds[0]!.replace(/_/g, " ")} "${wanted || open!.record}". Call studio_records.`);
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: AgentTool["execute"]): AgentTool {
  return {
    name, description, parameters: { type: "object", properties, required, additionalProperties: false },
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, args, key) { try { return await execute(run, args, key); } catch (error) { return toolError(errorMessage(error)); } }
  };
}
const kindProp: JsonObject = { type: "string", enum: [...STUDIO_RECORD_KINDS], description: "What it is. Leave out for the one open beside this conversation." };
const recordProp: JsonObject = { type: "string", description: "Its name or id. Leave out for the open one." };
const projectProp: JsonObject = { type: "string", description: "For a job's documents: the project." };

export const studioRecordTools: AgentTool[] = [
  tool("studio_records", "List everything of one kind that Templates, Websites, Forms and message settings hold, with name, tags, unpublished changes and which is the default; or, with versions true, one record's earlier versions (when, by whom).", { kind: kindProp, archived: { type: "boolean", description: "The ones put away instead." }, versions: { type: "boolean" }, record: recordProp, project_id: projectProp }, [], false, async (run, args) => {
    if (args.versions === true) { const record = await recordArg(run, args); return invoke(run, "studio.records.versions", { kind: record.kind, id: record.id }); }
    const open = openEditorRecord(run), kind = cleanText(args.kind) || (open ? OPEN[open.flowId]?.[0] : "");
    if (!kind) return toolError("Say which kind to list.");
    return invoke(run, "studio.records.list", { kind, ...(args.archived === true ? { archived: true } : {}), ...(cleanText(args.project_id) ? { project_id: cleanText(args.project_id) } : {}) });
  }),
  tool("studio_record_change", `Do to a whole record what its menu does, whatever kind it is: ${STUDIO_RECORD_CHANGES.join(", ")}. restore brings an archived one back; restore_version makes an earlier version its draft (a job's or a folder's document changes at once); discard_draft drops unpublished changes; make_default makes it what new documents of its kind start from. What each kind takes: ${STUDIO_RECORD_KINDS.map((kind) => `${kind}: ${studioRecordChanges[kind].join("/")}`).join("; ")}. Its contents are changed with that kind's own tools.`, {
    kind: kindProp, record: recordProp, project_id: projectProp, change: { type: "string", enum: [...STUDIO_RECORD_CHANGES] },
    name: { type: "string", description: "rename: the new name. duplicate: the copy's name." }, tags: { type: "array", items: { type: "string" }, description: "tags: every tag it should have now." },
    version: { type: "string", description: "restore_version: a version from studio_records versions." }, folder: { type: "string", description: "move: the folder's name." },
    delete_words: { type: "string", description: "delete: the person's own words in their latest message that say to delete it, quoted exactly. Never write this yourself; ask first when they have not said it." }
  }, ["change"], true, async (run, args, key) => {
    const change = cleanText(args.change), record = await recordArg(run, args);
    if (change === "delete") {
      const quote = plain(cleanText(args.delete_words));
      if (!quote || !plain(cleanText(run.scratch.userMessage)).includes(quote)) return { ok: false, ask_the_person: `Delete ${record.name} for good? It cannot be brought back.` };
    }
    const answer = await invoke(run, "studio.records.change", {
      kind: record.kind, id: record.id, change, ...(cleanText(args.name) ? { name: cleanText(args.name) } : {}), ...(Array.isArray(args.tags) ? { tags: asArray(args.tags).map(cleanText).filter(Boolean) } : {}),
      ...(cleanText(args.version) ? { version: cleanText(args.version) } : {}), ...(cleanText(args.folder) ? { folder: cleanText(args.folder) } : {}), ...(change === "delete" ? { confirmed: true } : {})
    }, key);
    const now = answer.record as StudioRecord;
    noteChange(run, SAID[change]!(answer.was as StudioRecord, now));
    return { ok: true, record: now };
  })
];

export const studioRecordInstructions = `## Whole records in Templates, Websites, Forms and message settings
To name, tag, copy, archive, bring back, delete, go back to an earlier version of, or drop the unpublished changes of a template, marketing design, document, folder document, marketing piece, presentation, theme, website or portal page, form, workflow, call script, staff workflow or message template, use studio_record_change (studio_records lists them and their versions). Archiving is done when asked; deleting for good only on the person's own words.`;
