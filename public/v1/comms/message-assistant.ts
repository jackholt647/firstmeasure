// Texts, emails and the other short messages a company writes, in the shared assistant (GP-758).
//
// Beside the message editor opened large (libraries/message-editor, config `flow_template/message_edit`, subject
// `person`: each person's own conversation), the message open on the screen comes with the turn (ui_context.open_message)
// and message_write puts a new wording into it: the editor shows it, one undo takes it back, and it is saved or sent by
// the person there, never from here. The reusable texts and emails of Settings (comms_templates) are read and written
// with message_template_read and message_template_save anywhere.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { pushWidgetRender, registerAgenticContext } from "../flows/agentic.js";
import { EDITOR_RULES, noteChange, noteDone, registerEditorRestore, registerTurnEditorFlow, rememberEdit, summarized, takeSummary, undoing } from "../flows/editor-assistant.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { createCommsTemplate, listCommsTemplates, updateCommsTemplate } from "./storage.js";

export const MESSAGE_EDIT_FLOW_ID = "message_edit";
const SUBJECT = `agentic-flow:${MESSAGE_EDIT_FLOW_ID}`;
type OpenMessage = { channel: string; place: string; subject: string; title: string; button: string; text: string; values: string[]; max: number };

/** The message open in the editor, as the page sent it with this turn. */
function openMessage(run: AgentRun): OpenMessage | null {
  const open = asObject(asObject(run.input?.ui_context).open_message);
  if (!cleanText(open.channel)) return null;
  return { channel: cleanText(open.channel), place: cleanText(open.place), subject: String(open.subject ?? ""), title: String(open.title ?? ""), button: String(open.button ?? ""), text: String(open.text ?? ""), values: asArray(open.values).map(cleanText).filter(Boolean), max: Number(open.max) || 0 };
}
const inWorkspace = (run: AgentRun) => cleanText(run.scratch.threadSubjectId || run.subjectId).startsWith(SUBJECT);
/** The values a wording uses ({{first_name}}), each once. */
export const messageValues = (text: string) => [...new Set([...text.matchAll(/\{\{\s*([^{}\r\n]+?)\s*\}\}/g)].map((match) => match[1]!))];
/** The values the senders of message templates fill (libraries/communications-templates, variableCatalog). */
const TEMPLATE_VALUES = ["first_name", "customer_name", "company_name", "project_name", "phone", "sender_name", "appointment_time"];
/** Values this message's sender cannot fill would arrive as {{words}}: refused, naming the ones there are. */
export function unknownValues(text: string, allowed: string[]) {
  const known = new Set(allowed.map((value) => value.toLowerCase()));
  return messageValues(text).filter((value) => !known.has(value.toLowerCase()));
}

const WRITING = `How a message is written: as plain text. A customer's own details are values in double braces, exactly as they are named: {{first_name}}. In an email a link is [words](https://...) and a button is **[words](https://...)** alone on its line; there is no other formatting. Write like a person at this company would: short, warm and plain, one thing to do, no exclamation marks in a row, no made-up offers, prices, reviews or promises. A text is best under 160 characters.`;

registerAgenticContext(MESSAGE_EDIT_FLOW_ID, async () => `You are beside one message in the message editor, drawn as the customer gets it. What it says now is ui_context.open_message (channel, place: where it is used, subject, text and the values it can use), new with every message of theirs; earlier wordings in this conversation are out of date. Change it with message_write: it goes straight into the editor, where the person can undo it, and it is saved or sent by them, not by you. Give message_write only the fields you change, each whole, with everything you were not asked to change left word for word.
${WRITING}

${EDITOR_RULES}`);

type Written = Partial<Record<"subject" | "text" | "title" | "button", string>>;
/** The message as it is after this turn: what the page sent, with what was written over it. */
function messageNow(run: AgentRun): OpenMessage | null {
  const open = openMessage(run), written = asObject(run.scratch.messageWritten) as Written;
  return open ? { ...open, ...written } : null;
}
registerTurnEditorFlow(MESSAGE_EDIT_FLOW_ID, (run) => {
  const now = messageNow(run);
  if (!now) return null;
  const text = `${now.subject}\n${now.title}\n${now.text}`;
  return { name: now.place || "this message", context: "", facts: {
    channel: now.channel, place: now.place, empty: !now.text.trim(), characters: now.text.length, words: now.text.split(/\s+/).filter(Boolean).length, values: messageValues(text), offers: now.values,
    names: messageValues(text).some((value) => /name/.test(value) && !/company/.test(value)), link: /https?:|\{\{[^}]*(link|url)\s*\}\}/.test(text), button: /\*\*\[/.test(now.text), subject: Boolean(now.subject.trim()), text: text.toLowerCase()
  } };
});
/** Puts words into the open message on the page, keeping the ones they replace for Undo. */
async function put(run: AgentRun, open: OpenMessage, given: Written) {
  const before = Object.fromEntries(Object.keys(given).map((key) => [key, messageNow(run)![key as keyof Written] ?? ""])), id = cleanText(run.ctx?.userId);
  run.scratch.messageWritten = { ...asObject(run.scratch.messageWritten), ...given };
  pushWidgetRender(run, { widget: "message", open: true, set: Object.fromEntries(Object.entries(asObject(run.scratch.messageWritten)).map(([key, value]) => [`message_${key}`, value as string])) });
  if (inWorkspace(run) && id) {
    const kept = asObject(run.scratch.messageBefore);
    run.scratch.messageBefore = { ...before, ...kept };
    await rememberEdit(run, "message", id, { was: run.scratch.messageBefore as JsonObject, became: run.scratch.messageWritten as JsonObject, channel: open.channel, place: open.place }, 0, undoing(run, "message", id, 0), true);
  }
}
registerEditorRestore("message", async (run, _id, kept) => {
  const open = openMessage(run), became = asObject(kept.became);
  // Another message is open, or the person wrote in it since: nothing is put over their words.
  if (!open || open.channel !== kept.channel || open.place !== kept.place || Object.entries(became).some(([key, value]) => open[key as keyof Written] !== value)) throw Object.assign(new Error("It changed since then."), { code: "editor_changed_since" });
  await put(run, open, asObject(kept.was) as Written);
  return { revision: 0 };
});

const PERMISSION = "manage_company_settings", branch = (ctx: PlatformAuthContext) => ctx.branchId || "default";
function settings(run: AgentRun): PlatformAuthContext {
  if (!run.ctx || !hasPermission(run.ctx, PERMISSION)) throw forbidden("permission_denied", "Company settings permission is required for message templates.");
  return run.ctx;
}
async function templateArg(ctx: PlatformAuthContext, wanted: string) {
  const rows = (await listCommsTemplates(ctx.orgId, branch(ctx))).map(asObject), said = wanted.toLowerCase();
  const found = rows.filter((row) => cleanText(row.id) === wanted), exact = found.length ? found : rows.filter((row) => cleanText(row.name).toLowerCase() === said), near = exact.length ? exact : rows.filter((row) => cleanText(row.name).toLowerCase().includes(said));
  if (near.length !== 1) throw new Error(near.length ? `More than one matches: ${near.slice(0, 8).map((row) => `${cleanText(row.name)} (${cleanText(row.id)})`).join(", ")}.` : `There is no message template "${wanted}". The templates: ${rows.slice(0, 40).map((row) => cleanText(row.name)).join(", ")}.`);
  return near[0]!;
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: (run: AgentRun, args: JsonObject) => Promise<JsonObject>): AgentTool {
  return {
    name, description, parameters: { type: "object", properties: write ? summarized(properties) : properties, required, additionalProperties: false },
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, args) { try { return await execute(run, write ? takeSummary(run, args) : args); } catch (error) { return toolError(errorMessage(error)); } }
  };
}

export const messageTools: AgentTool[] = [
  {
    ...tool("message_write", "Put a new wording into the message open in the editor (ui_context.open_message). Give only the fields that change, each as its whole new text. The person sees it at once and can undo it; nothing is saved or sent by this.", {
      subject: { type: "string", description: "An email's subject." }, text: { type: "string", description: "The message." }, title: { type: "string", description: "A portal card's headline." }, button: { type: "string", description: "A portal card's button." }
    }, [], true, async (run, args) => {
      const open = openMessage(run);
      if (!open) return toolError("No message is open in the editor.");
      const given = Object.fromEntries((["subject", "text", "title", "button"] as const).filter((key) => typeof args[key] === "string").map((key) => [key, String(args[key]).replace(/\r\n?/g, "\n").trim()])) as Partial<Record<"subject" | "text" | "title" | "button", string>>;
      if (!Object.keys(given).length) return toolError("Give the new subject or text.");
      if (given.subject !== undefined && open.channel !== "email") return toolError("Only an email has a subject.");
      if ((given.title !== undefined || given.button !== undefined) && open.channel !== "portal") return toolError("Only a portal card has a headline and a button.");
      if (given.text === "") return toolError("The message cannot be empty.");
      const usable = [...open.values, ...messageValues(`${open.subject}\n${open.text}\n${open.title}`)], unknown = unknownValues(Object.values(given).join("\n"), usable);
      if (unknown.length) return toolError(`This message cannot fill ${unknown.map((value) => `{{${value}}}`).join(", ")}. It can use: ${usable.length ? [...new Set(usable)].map((value) => `{{${value}}}`).join(", ") : "no values"}.`);
      if (open.max && (given.text?.length || 0) > open.max) return toolError(`That is ${given.text!.length} characters; this message holds ${open.max}.`);
      await put(run, open, given);
      noteChange(run, "Changed the message.");
      return { ok: true, saved: false, ...(given.text && open.channel === "sms" ? { characters: given.text.length } : {}), note: "It is in the editor now. The person saves or sends it there.",
        // The new wording is the last thing read before the reply, and the reply follows its language unless this comes after it.
        ...(cleanText(run.scratch.userMessage) ? { reply_in: `the language of what they wrote to you: "${cleanText(run.scratch.userMessage).slice(0, 80)}". The message's own language does not matter for your reply.` } : {}) };
    }),
    gate: (run: AgentRun) => !inWorkspace(run) && !openMessage(run) ? "message_write is for a message open in the message editor. A saved text or email is message_template_save." : run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true
  },
  tool("message_template_read", "The company's reusable texts and emails (Settings, Communications): with template, one's whole wording and the values it uses; without, the list.", { template: { type: "string", description: "Its name or id." }, channel: { type: "string", enum: ["sms", "email"] } }, [], false, async (run, args) => {
    const ctx = settings(run);
    if (cleanText(args.template)) { const row = await templateArg(ctx, cleanText(args.template)); return { template_id: cleanText(row.id), name: row.name, channel: row.channel, category: row.category, subject: row.subject, text: row.body, values: messageValues(`${String(row.subject)}\n${String(row.body)}`), in_use: row.active !== false }; }
    return { templates: (await listCommsTemplates(ctx.orgId, branch(ctx), cleanText(args.channel) ? { channel: cleanText(args.channel) } : {})).map(asObject).map((row) => ({ template_id: cleanText(row.id), name: row.name, channel: row.channel, category: row.category, in_use: row.active !== false })) };
  }),
  tool("message_template_save", `Write a reusable text or email, or change one (template): give only what changes, each field whole. It sends nothing. ${WRITING}`, {
    template: { type: "string", description: "The one to change, by name or id. Leave out for a new one." }, name: { type: "string" }, channel: { type: "string", enum: ["sms", "email"] }, category: { type: "string" }, subject: { type: "string" }, text: { type: "string" }
  }, [], true, async (run, args) => {
    const ctx = settings(run), was = cleanText(args.template) ? await templateArg(ctx, cleanText(args.template)) : null, text = args.text === undefined ? String(was?.body ?? "") : String(args.text).trim(), channel = cleanText(args.channel) || cleanText(was?.channel);
    if (!was && !cleanText(args.name)) return toolError("Give the new one a name.");
    if (!["sms", "email"].includes(channel)) return toolError("Say whether it is a text (sms) or an email.");
    if (!text) return toolError("Give its text.");
    if (channel === "sms" && text.length > 1600) return toolError(`A text holds 1600 characters; this is ${text.length}.`);
    // What the senders of a template always fill, and whatever this company's templates already use.
    const known = [...new Set([...TEMPLATE_VALUES, ...(await listCommsTemplates(ctx.orgId, branch(ctx))).map(asObject).flatMap((row) => [...asArray(row.variables).map(cleanText), ...messageValues(`${String(row.subject)}\n${String(row.body)}`)])])], subject = args.subject === undefined ? String(was?.subject ?? "") : String(args.subject).trim(), unknown = unknownValues(`${subject}\n${text}`, known);
    if (unknown.length) return toolError(`Nothing fills ${unknown.map((value) => `{{${value}}}`).join(", ")}. Values templates use: ${known.map((value) => `{{${value}}}`).join(", ")}.`);
    const values: JsonObject = { ...(cleanText(args.name) ? { name: cleanText(args.name).slice(0, 120) } : {}), channel, ...(args.category !== undefined ? { category: cleanText(args.category).slice(0, 80) } : {}), subject: channel === "email" ? subject.slice(0, 998) : "", body: text, variables: messageValues(`${subject}\n${text}`).filter((value) => /^[a-z][a-z0-9_]*$/.test(value)) };
    const saved = asObject(was ? await updateCommsTemplate(ctx.orgId, branch(ctx), cleanText(was.id), values) : await createCommsTemplate(ctx.orgId, branch(ctx), values));
    noteDone(run, was ? `Changed the ${cleanText(saved.name)} message.` : `Added the ${cleanText(saved.name)} message.`);
    return { ok: true, template_id: cleanText(saved.id), name: saved.name, channel: saved.channel, text: saved.body };
  })
];

export const messageInstructions = `## Texts and emails the company reuses
A message being written on the person's screen comes as ui_context.open_message: "this text", "make it shorter" mean it, and message_write puts the new wording there for them to save or send. Read the company's reusable texts and emails with message_template_read and write or change one with message_template_save; copy, rename, put away or delete one with studio_record_change (kind message). Writing one never sends it.`;

