// Generate Change Order and Generate Completion Certificate as agentic flows (GP-395, part of GP-390; config
// `flow_template/change_order_generate` and `flow_template/completion_certificate_generate`, docs/architecture/flows.md
// "Switching between document flows"). Built as Generate Invoice is: the agent asks a few questions with the document's
// own form in the conversation, the document on the other side, then sending it. Each works on a real draft of its type
// that the documents app makes (the subject is the document, as the proposal's is), so the form, the preview, the send
// dialog and the agent all read and write that one draft.
//
// The form is the document's own workflow: each question is one of its steps (wfl_change_order's "What is changing" and
// "Payment", wfl_roofing_completion_signoff's "Completed work" and "Warranty & final payment"), drawn in the conversation
// by the widget source `document` (libraries/flows/agentic-document-widgets.js). The document and Send are the documents
// app's own widgets (documents/project.js proposalWidgets: preview, send). The agent reads and changes the draft with
// document_flow_read and document_flow_set; every write is a patch of the draft (patchDocumentInstance).

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { moneyDisplay, proposalScopeTotalCents } from "../proposals/scope.js";
import { agenticAskedWith, parseAgenticSubject, pushWidgetRender, registerAgenticContext, registerAgenticDone, registerAgenticOpening, registerAgenticPresets, registerAgenticSwitch, replyOptions } from "../flows/agentic.js";
import { presendQuestion } from "./editing-assistant.js";
import { agentDocumentWrite } from "./agent-turn.js";
import { patchDocumentInstance, requireDocumentDepartmentAccess } from "./service.js";
import { readDocumentInstance } from "./storage.js";
// The agentic document viewer (GP-577) registers with the document flows: its context, opening and answers.
import "./viewer-flow.js";

export const CHANGE_ORDER_FLOW_ID = "change_order_generate";
export const COMPLETION_CERTIFICATE_FLOW_ID = "completion_certificate_generate";
const PERMISSION = "view_projects";
const LOCKED = ["signed", "completed", "declined", "expired", "void"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const number = (value: unknown) => { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; };
const list = (value: unknown) => (Array.isArray(value) ? value : []).map(asObject);
const today = () => new Date().toISOString().slice(0, 10);

/** What the step widget says as the person when they are through it, and the answers after the document is shown. */
export const STEP_DONE = "These look right";
const AFTER_PREVIEW = ["Send it to the customer", "Download it", "Change something"];

/** When the customer pays for a change order: the change order workflow's own presets (its Payment step). */
const CHANGE_PAYMENTS: Record<string, { label: string; parts: Array<{ label: string; percent: number; due_rule: string }> }> = {
  on_receipt: { label: "Due on receipt", parts: [{ label: "Change order", percent: 100, due_rule: "on_receipt" }] },
  with_final: { label: "With the final payment", parts: [{ label: "Change order", percent: 100, due_rule: "project_completion" }] },
  half: { label: "Half now, half at completion", parts: [{ label: "Change order, due now", percent: 50, due_rule: "on_signature" }, { label: "Change order balance", percent: 50, due_rule: "project_completion" }] }
};
const DUE_WORDS: Record<string, string> = { on_receipt: "on receipt", on_signature: "when they sign", project_completion: "when the job is complete", on_invoice: "when invoiced" };
export function changePaymentSchedule(key: string) {
  const preset = CHANGE_PAYMENTS[key];
  if (!preset) return null;
  return preset.parts.map((part, index, all) => ({ id: index === 0 && part.due_rule === "on_signature" ? "deposit" : index === all.length - 1 ? "change_order" : `milestone_${index}`, label: part.label, kind: "percent", percent: part.percent, payment_kind: "change_order", due_rule: part.due_rule }));
}

type Step = { widget: string; keys: string[]; ask: string; placeholder: string; missing: (params: JsonObject) => string };
type Kind = {
  flow: string; type: string; label: string; title: string;
  /** The questions, in order: each is one of the document workflow's steps, drawn in the conversation. */
  steps: Step[];
  /** Filled in when the conversation starts, when still empty (a date is today). */
  prefill: (params: JsonObject) => JsonObject;
  summary: (document: JsonObject) => JsonObject;
  apply: (params: JsonObject, args: JsonObject) => { patch: JsonObject; skipped: string[] };
};

/** A line as the agent writes it: the same shape the line items step writes (pricebook_line). */
const line = (entry: JsonObject) => {
  const name = cleanText(entry.name).slice(0, 160), price = Math.max(0, number(entry.unit_price));
  return { id: `line_${Math.random().toString(36).slice(2, 10)}`, type: "scope_item", name, display_name: name, description: cleanText(entry.description).slice(0, 400), quantity: Math.max(0, number(entry.quantity) || 1), unit: cleanText(entry.unit) || "ea", unit_price: price, base_price: price };
};
function setDate(patch: JsonObject, skipped: string[], key: string, value: unknown) {
  if (value === undefined) return;
  if (ISO.test(cleanText(value))) patch[key] = cleanText(value); else skipped.push(`${key} "${cleanText(value)}" (a date is YYYY-MM-DD)`);
}
function setText(patch: JsonObject, key: string, value: unknown, max = 4000) {
  if (value !== undefined) patch[key] = cleanText(value).slice(0, max);
}

const CHANGE_ORDER: Kind = {
  flow: CHANGE_ORDER_FLOW_ID, type: "change_order", label: "change order", title: "Change order",
  steps: [
    { widget: "change_details", keys: ["reason", "scope_items"], ask: "What's changing, and why? Fill it in here with the work it adds, or just tell me.", placeholder: "Or tell me what's changing...",
      missing: (params) => !cleanText(params.reason) ? "what is changing and why" : !list(params.scope_items).length ? "the work it adds" : "" },
    { widget: "change_payment", keys: ["payment_schedule"], ask: "When does the customer pay for it? Pick it here, or tell me.", placeholder: "Or tell me when they pay...",
      missing: (params) => list(params.payment_schedule).length ? "" : "when the customer pays" }
  ],
  prefill: (params) => (cleanText(params.change_date) ? {} : { change_date: today() }),
  summary(document) {
    const params = asObject(document.params), lines = list(params.scope_items);
    return {
      date: cleanText(params.change_date), reason: cleanText(params.reason),
      lines: lines.map((entry) => ({ name: cleanText(entry.display_name || entry.name), quantity: number(entry.quantity ?? 1), unit_price: number(entry.unit_price ?? entry.base_price) })),
      change_total: moneyDisplay(proposalScopeTotalCents({ root_items: lines })),
      tax_percent: number(params.tax_percent),
      payment: list(params.payment_schedule).map((row) => `${cleanText(row.label) || "Payment"}: ${number(row.percent) || 100}% ${DUE_WORDS[cleanText(row.due_rule)] || cleanText(row.due_rule)}`.trim()).join("; ") || "not set",
      show_line_prices: params.show_line_prices !== false
    };
  },
  apply(params, args) {
    const patch: JsonObject = {}, skipped: string[] = [];
    setText(patch, "reason", args.reason);
    setDate(patch, skipped, "change_date", args.date);
    if (Array.isArray(args.lines)) patch.scope_items = args.lines.map(asObject).filter((entry) => cleanText(entry.name)).map(line);
    if (Array.isArray(args.add_lines)) patch.scope_items = [...list(patch.scope_items ?? params.scope_items), ...args.add_lines.map(asObject).filter((entry) => cleanText(entry.name)).map(line)];
    if (args.payment !== undefined) {
      const schedule = changePaymentSchedule(cleanText(args.payment));
      if (schedule) patch.payment_schedule = schedule; else skipped.push(`payment "${cleanText(args.payment)}" (one of: ${Object.keys(CHANGE_PAYMENTS).join(", ")})`);
    }
    if (args.tax_percent !== undefined) patch.tax_percent = Math.min(100, Math.max(0, number(args.tax_percent)));
    if (typeof args.show_line_prices === "boolean") patch.show_line_prices = args.show_line_prices;
    return { patch, skipped };
  }
};

const COMPLETION_CERTIFICATE: Kind = {
  flow: COMPLETION_CERTIFICATE_FLOW_ID, type: "completion_certificate", label: "completion certificate", title: "Completion certificate",
  steps: [
    { widget: "completion_details", keys: ["completed_at", "work_summary", "punch_list"], ask: "When was the work finished, and is anything still to finish? Check it here, or just tell me.", placeholder: "Or tell me about the job...",
      missing: (params) => !cleanText(params.completed_at) ? "the completion date" : !cleanText(params.work_summary) ? "the work completed" : "" },
    { widget: "completion_terms", keys: ["warranty_start", "warranty_summary", "collect_final_payment"], ask: "When does the warranty start, and do we collect the remaining balance with it? Check it here, or tell me.", placeholder: "Or tell me about the warranty...",
      missing: (params) => cleanText(params.warranty_start) ? "" : "when the warranty starts" }
  ],
  prefill: (params) => ({ ...(cleanText(params.completed_at) ? {} : { completed_at: today() }), ...(cleanText(params.warranty_start) ? {} : { warranty_start: cleanText(params.completed_at) || today() }) }),
  summary(document) {
    const params = asObject(document.params);
    return {
      completed_at: cleanText(params.completed_at), work_summary: cleanText(params.work_summary), punch_list: cleanText(params.punch_list),
      warranty_start: cleanText(params.warranty_start), warranty: cleanText(params.warranty_summary),
      collect_final_payment: params.collect_final_payment !== false,
      ...(number(params.amount_due_cents) > 0 ? { final_payment: moneyDisplay(number(params.amount_due_cents)) } : {})
    };
  },
  apply(_params, args) {
    const patch: JsonObject = {}, skipped: string[] = [];
    setDate(patch, skipped, "completed_at", args.completed_at);
    setText(patch, "work_summary", args.work_summary);
    setText(patch, "punch_list", args.punch_list);
    setDate(patch, skipped, "warranty_start", args.warranty_start);
    setText(patch, "warranty_summary", args.warranty);
    if (typeof args.collect_final_payment === "boolean") patch.collect_final_payment = args.collect_final_payment;
    return { patch, skipped };
  }
};

export const DOCUMENT_FLOW_KINDS = [CHANGE_ORDER, COMPLETION_CERTIFICATE];
const kindOf = (flowId: string) => DOCUMENT_FLOW_KINDS.find((kind) => kind.flow === flowId) || null;

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("document_flow_user", "A signed-in user is required to work on a document.");
  if (!hasPermission(run.ctx, PERMISSION)) throw forbidden("document_flow_permission", "Working on documents needs access to projects.");
  return run.ctx;
}
/** The conversation's flow and its document (the draft the documents app made for it). */
function aboutOf(run: AgentRun) {
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  const kind = parsed ? kindOf(parsed.flowId) : null;
  return kind && parsed?.record && !parsed.record.startsWith("~") ? { kind, id: parsed.record } : null;
}
async function readDraft(run: AgentRun) {
  const ctx = auth(run), about = aboutOf(run);
  if (!about) throw new Error("This is only for a change order or completion certificate being made.");
  const document = await readDocumentInstance(ctx.orgId, about.id);
  requireDocumentDepartmentAccess(ctx, document, PERMISSION);
  return { ctx, ...about, document };
}

/**
 * The form of the step a change was in, and the document, drawn again after it (`changed`: the form in the conversation
 * reads the saved draft again; an inline widget hears only a render with `set`).
 */
function showDraft(run: AgentRun, kind: Kind, changed: string[]) {
  const step = [...kind.steps].reverse().find((entry) => entry.keys.some((key) => changed.includes(key)));
  if (step) pushWidgetRender(run, { widget: step.widget, inline: true, set: { changed: true } });
  pushWidgetRender(run, { widget: "preview", open: true, inline: true, title: kind.title });
}

const read = { effect: "read" as const };
function tool(name: string, description: string, properties: JsonObject, effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return { name, description, parameters: { type: "object", properties, required: [], additionalProperties: false }, permission: PERMISSION, ...(effect === "read" ? { publication: read } : {}),
    gate: (run) => aboutOf(run) ? true : "This is only for a change order or completion certificate being made.",
    async execute(run, args, key) { try { return await execute(run, args, key); } catch (error) { return toolError(errorMessage(error)); } } };
}
const lineSchema = { type: "array", items: { type: "object", properties: { name: { type: "string" }, quantity: { type: "number" }, unit_price: { type: "number", description: "Dollars." }, unit: { type: "string" }, description: { type: "string" } }, required: ["name"], additionalProperties: false } };

export const documentFlowTools: AgentTool[] = [
  tool("document_flow_read", "The change order or completion certificate being made in this conversation, in plain values. A change order: its date, what is changing and why, its lines, the change total, tax and when the customer pays. A completion certificate: the completion date, the work completed, items still to finish, when the warranty starts, the warranty and whether the remaining balance is collected.", {}, "read", async (run) => {
    const { kind, document } = await readDraft(run);
    return { ok: true, kind: kind.label, status: cleanText(document.status) || "draft", ...kind.summary(document) };
  }),
  tool("document_flow_set", "Change the change order or completion certificate being made, from what the person said. A change order: reason (what is changing and why, as the customer reads it), date (YYYY-MM-DD), lines (replaces them all) or add_lines (each a name, quantity and unit_price in dollars), payment (on_receipt, with_final or half), tax_percent, show_line_prices. A completion certificate: completed_at and warranty_start (YYYY-MM-DD), work_summary, punch_list (items still to finish, one per line; empty for none), warranty, collect_final_payment. Shows the form and the document.", {
    reason: { type: "string" }, date: { type: "string" }, lines: lineSchema, add_lines: lineSchema,
    payment: { type: "string", enum: Object.keys(CHANGE_PAYMENTS) }, tax_percent: { type: "number" }, show_line_prices: { type: "boolean" },
    completed_at: { type: "string" }, work_summary: { type: "string" }, punch_list: { type: "string" }, warranty_start: { type: "string" }, warranty: { type: "string" }, collect_final_payment: { type: "boolean" }
  }, "write", async (run, args) => {
    const { ctx, kind, id, document } = await readDraft(run);
    if (LOCKED.includes(cleanText(document.status))) return toolError(`This ${kind.label} was signed or closed and cannot be changed.`);
    const { patch, skipped } = kind.apply(asObject(document.params), asObject(args));
    if (!Object.keys(patch).length) return toolError(skipped.length ? `Nothing changed: ${skipped.join("; ")}.` : "Say what to change.");
    const saved = await agentDocumentWrite(run, id, () => patchDocumentInstance(ctx.orgId, id, { params: patch }, ctx));
    run.changeLog.push(`Changed the ${kind.label}.`);
    showDraft(run, kind, Object.keys(patch));
    return { ok: true, ...kind.summary(asObject(saved)), ...(skipped.length ? { not_changed: skipped } : {}) };
  })
];

export const documentFlowInstructions = `## Change orders and completion certificates
In Generate Change Order (change_order_generate) and Generate Completion Certificate (completion_certificate_generate), document_flow_read reads the document being made and document_flow_set changes it; the person can also fill its form in the conversation themselves. Talk about it in plain words: never ids or JSON.`;

/** The question for a step, with its form in the conversation. */
const stepLine = (step: Step) => ({ content: step.ask, widgets: [step.widget], suggested_replies: [STEP_DONE], composer_placeholder: step.placeholder });
/** The step the last message asked (its form still open), if any. */
function askedStep(kind: Kind, previous: JsonObject) {
  const open = agenticAskedWith(asObject(previous.data)).map((render) => cleanText(render.widget));
  return [...kind.steps].reverse().find((step) => open.includes(step.widget)) || null;
}

for (const kind of DOCUMENT_FLOW_KINDS) {
  const first = kind.steps[0]!;
  /*
   * The opening (Jack, GP-390): "Let's make the change order. First, a few questions for you." with the first question's
   * form in the conversation. The draft's dates start as today.
   */
  registerAgenticOpening(kind.flow, async (ctx, subject, lines) => {
    const id = cleanText(subject.document_id);
    if (!id) return lines;
    const document = asObject(await readDocumentInstance(ctx.orgId, id).catch(() => null));
    if (!cleanText(document.id)) return lines;
    const prefill = kind.prefill(asObject(document.params));
    if (cleanText(document.status || "draft") === "draft" && Object.keys(prefill).length) await patchDocumentInstance(ctx.orgId, id, { params: prefill }, ctx).catch(() => null);
    return [{ content: `Let's make the ${kind.label}. First, a few questions for you.` }, stepLine(first)];
  });
  /** The draft, every turn: what the agent needs to know before asking. */
  registerAgenticContext(kind.flow, async (ctx, about) => {
    if (!about.document_id) return "";
    const document = asObject(await readDocumentInstance(ctx.orgId, about.document_id).catch(() => null));
    return cleanText(document.id) ? `The ${kind.label} being made now: ${JSON.stringify(kind.summary(document))}` : "";
  });
  /** Done once it has left draft (sent, signed): opened again, it asks how to edit it. */
  registerAgenticDone(kind.flow, async (ctx, { record }) => {
    if (!record) return null;
    const document = asObject(await readDocumentInstance(ctx.orgId, record).catch(() => null));
    return cleanText(document.id) ? cleanText(document.status || "draft") !== "draft" : null;
  });
  registerAgenticPresets(kind.flow, async (run, said, { previous }) => {
    const words = said.toLowerCase();
    // Through a step (its button, or the reply): the next question, or the document once every one is answered.
    if (words === STEP_DONE.toLowerCase() || words === "looks good") {
      const { document } = await readDraft(run);
      const params = asObject(document.params), asked = askedStep(kind, previous);
      const index = asked ? kind.steps.indexOf(asked) : kind.steps.length - 1;
      const gap = kind.steps.slice(0, index + 1).map((step) => ({ step, missing: step.missing(params) })).find((entry) => entry.missing);
      if (gap) {
        pushWidgetRender(run, { widget: gap.step.widget, inline: true });
        replyOptions(run, [STEP_DONE], gap.step.placeholder);
        return { content: `I still need ${gap.missing}. Fill it in here, or tell me.` };
      }
      const next = kind.steps[index + 1];
      if (next) {
        pushWidgetRender(run, { widget: next.widget, inline: true });
        replyOptions(run, [STEP_DONE], next.placeholder);
        return { content: `Got it. ${next.ask}` };
      }
      pushWidgetRender(run, { widget: "preview", open: true, inline: true, title: kind.title });
      replyOptions(run, AFTER_PREVIEW, "Or tell me what to change...");
      const total = kind === CHANGE_ORDER ? `: ${cleanText(kind.summary(document).change_total)}` : "";
      return { content: `Great, here's the ${kind.label}${total}. Anything you want to change, or do you want to send it?` };
    }
    // The quiet look before sending (GP-329): an obvious mistake is asked about first; "as it is" goes on.
    const send = ["send it to the customer", "send it", "send it instead", "looks good, send it"];
    if (send.includes(words)) { const asked = await presendQuestion(run, "send"); if (asked) return asked; }
    if ([...send, "send it as it is"].includes(words)) {
      pushWidgetRender(run, { widget: "send", open: true });
      replyOptions(run, ["Download it instead", "Change something"], "Or tell me what to change first...");
      return { content: `Here's the send screen: check who it goes to and the message, then press Send. The customer signs it from the email.` };
    }
    if (["download it", "download it instead", "print it", "just download it"].includes(words)) {
      pushWidgetRender(run, { widget: "preview", open: true, inline: true, title: kind.title });
      replyOptions(run, ["Send it to the customer", "Change something"], "Or tell me what to change...");
      return { content: "The document has Download and Print in its top left corner." };
    }
    if (words === "change something") {
      pushWidgetRender(run, { widget: first.widget, inline: true });
      replyOptions(run, [STEP_DONE], "Tell me what to change...");
      return { content: `Change it here or in the document, or tell me what to change.` };
    }
    return null;
  });
}

/*
 * The document flows one conversation switches between (GP-390, flows/agentic.ts registerAgenticSwitch): both work on a
 * draft the documents app makes (`host`), so they are offered where it can make one.
 */
registerAgenticSwitch({ flow: CHANGE_ORDER_FLOW_ID, label: "change order", about: "added or changed work on a signed agreement: what changes and why, its lines and price, and when the customer pays for it; the customer signs it", document_type: "change_order", host: true });
registerAgenticSwitch({ flow: COMPLETION_CERTIFICATE_FLOW_ID, label: "completion certificate", about: "the customer confirms the job is complete and signs: the completion date, the work done, anything still to finish, the warranty and the final payment", document_type: "completion_certificate", host: true });
