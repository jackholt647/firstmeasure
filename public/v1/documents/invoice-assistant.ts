// Generate Invoice as an agentic flow (GP-390, `flow_template/invoice_generate`, docs/architecture/flows.md "Agentic
// flows", "Document flows that switch"): the agent asks a few questions, the invoice's settings are the invoice form itself
// (the invoice document's workflow, wfl_invoice, as Finances › Generate invoice draws it, GP-104) in the conversation,
// the invoice on the other side, then sending or downloading it. It is about the project: the invoice it makes is the
// Finances invoice (payments/invoices.ts), whatever it was opened from (Finances, Docs › New, a proposal that turned out
// to be an invoice, the global assistant).
//
// The draft is kept on the server per project (`invoice_flow_drafts`), so the form, the preview and the agent read and
// write the same one, and a conversation opened again finds it as it was: resolveInvoiceDraft (invoice-draft.ts) resolves
// it exactly as Finances' dialog does. Generating it (the send or download widget, as the person presses it) creates the
// Finances invoice from it and marks the draft made; the next invoice starts a new draft.

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { readDocument, upsertDocument } from "../platform/storage.js";
import { isAppFlagEnabled } from "../platform/app_flags.js";
import { parseAgenticSubject, pushWidgetRender, registerAgenticContext, registerAgenticDone, registerAgenticFollowUps, registerAgenticOpening, registerAgenticPresets, registerAgenticReopen, registerAgenticSwitch, replyOptions } from "../flows/agentic.js";
import { resolveInvoiceDraft } from "./invoice-draft.js";

export const INVOICE_FLOW_ID = "invoice_generate";
const COLLECTION = "invoice_flow_drafts";
const PERMISSION = "manage_projects";
const draftId = (projectId: string) => `invoice_flow_${projectId}`;
const number = (value: unknown) => { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; };
const cents = (value: unknown) => Math.round(number(value));
const money = (value: unknown) => (cents(value) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

type Draft = { project_id: string; params: JsonObject; started_at: string; invoice_id?: string; invoice_number?: string; made_at?: string };
async function storedDraft(orgId: string, projectId: string): Promise<Draft | null> {
  const stored = asObject(await readDocument(orgId, COLLECTION, draftId(projectId)).catch(() => null));
  return cleanText(stored.id) ? asObject(stored.data) as unknown as Draft : null;
}
async function storeDraft(orgId: string, projectId: string, draft: Draft) {
  await upsertDocument(orgId, COLLECTION, { id: draftId(projectId), data: draft as unknown as JsonObject }, { replace: true });
}

/**
 * The flow's draft for a project, resolved: the saved one, else a new one (`start`, or the last one was made into an
 * invoice and `fresh` asks for the next). `params` given: saved first (the form or the agent changed it).
 */
export async function invoiceFlowDraft(orgId: string, projectId: string, input: { params?: JsonObject; start?: boolean; fresh?: boolean } = {}) {
  let draft = await storedDraft(orgId, projectId);
  if (!draft || input.start === true || (input.fresh === true && draft.invoice_id)) {
    const started = await resolveInvoiceDraft(orgId, projectId, { start: true });
    draft = { project_id: projectId, params: started.params, started_at: new Date().toISOString() };
    await storeDraft(orgId, projectId, draft);
    if (!input.params) return { ...started, draft };
  }
  if (input.params) {
    draft = { ...draft, params: asObject(input.params) };
    await storeDraft(orgId, projectId, draft);
  }
  return { ...(await resolveInvoiceDraft(orgId, projectId, { params: draft.params })), draft };
}
/** The draft was made into a Finances invoice (the person pressed Send or Download): done, and the next one starts fresh. */
export async function markInvoiceFlowMade(orgId: string, projectId: string, invoice: { id: string; invoice_number?: string }) {
  const draft = await storedDraft(orgId, projectId);
  if (!draft) return null;
  const made = { ...draft, invoice_id: cleanText(invoice.id), invoice_number: cleanText(invoice.invoice_number), made_at: new Date().toISOString() };
  await storeDraft(orgId, projectId, made);
  return made;
}

/**
 * The Finances invoice the draft describes (as Finances' dialog makes it, money/project.js invoiceFromFlow): the payments
 * it bills, its other charges taxed as the document taxes them, its dates and note.
 */
export function invoiceInputFromDraft(resolvedParams: JsonObject) {
  const params = asObject(resolvedParams), account = asObject(params.account), billing = asObject(params.billing);
  const schedule = new Map((Array.isArray(account.schedule) ? account.schedule : []).map(asObject).map((row) => [cleanText(row.id), row]));
  const obligationIds = (Array.isArray(billing.obligation_ids) ? billing.obligation_ids : []).map(cleanText).filter(Boolean);
  const lineCents = (line: JsonObject) => {
    const price = Number(line.unit_price ?? line.unitPrice);
    return Number.isFinite(price) ? Math.round((Number(line.quantity ?? 1) || 0) * price * 100) : cents(line.amount_cents);
  };
  const charges = (Array.isArray(params.line_items) ? params.line_items : []).map(asObject)
    .map((line) => ({ type: "manual", description: cleanText(line.display_name || line.name || line.description) || "Charge", amount_cents: lineCents(line) }))
    .filter((line) => line.amount_cents > 0);
  return {
    obligation_ids: obligationIds,
    line_items: [
      ...obligationIds.map((id) => ({ type: "payment", obligation_id: id, description: cleanText(schedule.get(id)?.label) || "Project payment", amount_cents: Math.max(1, cents(schedule.get(id)?.amount_cents)) })),
      ...charges
    ],
    tax_enabled: params.sales_tax_available !== false && params.tax_enabled !== false,
    tax_percent: Math.min(100, Math.max(0, number(params.tax_percent))),
    tax_base: "charges",
    issue_date: cleanText(params.issue_date),
    due_date: cleanText(params.due_date),
    render_paid_in_full: params.render_paid_in_full === true,
    notes: cleanText(params.notes)
  };
}

/** What the agent reads of a draft: what it bills (and could), its charges, dates, tax, note and the total, in plain values. */
function summaryOf(resolved: JsonObject, draft: Draft) {
  const params = asObject(asObject(resolved.scope).params), saved = draft.params, account = asObject(params.account), billing = asObject(params.billing);
  const options = (Array.isArray(account.bill_options) ? account.bill_options : []).map(asObject);
  return {
    bill: cleanText(saved.bill) ? (cleanText(options.find((option) => cleanText(option.value) === cleanText(saved.bill))?.label) || cleanText(saved.bill)) : "only its charges",
    can_bill: options.map((option) => ({ value: cleanText(option.value), label: cleanText(option.label), amount: money(option.price_cents), ...(cleanText(option.description) ? { note: cleanText(option.description) } : {}) })),
    charges: (Array.isArray(saved.line_items) ? saved.line_items : []).map(asObject).map((line) => ({ name: cleanText(line.display_name || line.name), quantity: number(line.quantity ?? 1), unit_price: number(line.unit_price) })),
    issue_date: cleanText(saved.issue_date), due_date: cleanText(saved.due_date),
    sales_tax: params.sales_tax_available === false ? "not offered (the company does not charge sales tax)" : saved.tax_enabled === false ? "off" : `${number(saved.tax_percent)}%`,
    paid_in_full: saved.render_paid_in_full === true,
    notes: cleanText(saved.notes),
    total: money(billing.total_cents), amount_due: money(params.amount_due_cents),
    customer_email: cleanText(asObject(params.customer).email),
    ...(draft.invoice_id ? { made: `Already made into invoice ${draft.invoice_number || draft.invoice_id}: invoice_flow_set with new_invoice starts the next one.` } : {})
  };
}

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("invoice_flow_user", "A signed-in user is required to make an invoice.");
  if (!hasPermission(run.ctx, PERMISSION)) throw forbidden("invoice_flow_permission", "Making invoices needs project management access.");
  return run.ctx;
}
/** The project the conversation is about (the flow's record), or the one named. */
function projectOf(run: AgentRun, args: JsonObject) {
  const named = cleanText(args.project_id);
  if (named) return named;
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  return parsed?.flowId === INVOICE_FLOW_ID && !parsed.record.startsWith("~") ? parsed.record : "";
}
async function projectVisible(ctx: PlatformAuthContext, projectId: string) {
  // As Finances' routes (payments/api.ts requireMoneyFeature): invoicing is an organization switch.
  if (!(await isAppFlagEnabled(ctx.orgId, "money", "invoices"))) throw new Error("Invoicing is turned off for this company (Finances settings).");
  const project = asObject(await readDocument(ctx.orgId, "projects", projectId).catch(() => null));
  if (!cleanText(project.id)) throw new Error("That project was not found.");
  return project;
}
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Changes to the draft (the agent's, from what the person said): what to bill, charges, dates, tax, paid in full, note. */
export function applyInvoiceChanges(params: JsonObject, resolvedParams: JsonObject, args: JsonObject) {
  const next = structuredClone(params), skipped: string[] = [];
  if (args.bill !== undefined) {
    const wanted = cleanText(args.bill).toLowerCase();
    const options = (Array.isArray(asObject(resolvedParams.account).bill_options) ? asObject(resolvedParams.account).bill_options as unknown[] : []).map(asObject);
    const option = options.find((entry) => cleanText(entry.value).toLowerCase() === wanted || cleanText(entry.label).toLowerCase() === wanted);
    if (["", "none", "charges", "only charges"].includes(wanted)) next.bill = "";
    else if (option) next.bill = cleanText(option.value);
    else skipped.push(`bill "${cleanText(args.bill)}" (bill one of: ${options.map((entry) => cleanText(entry.label)).join(", ") || "nothing: this project has no payments to bill"})`);
  }
  const line = (entry: JsonObject) => {
    const name = cleanText(entry.name).slice(0, 160), price = Math.max(0, number(entry.unit_price ?? entry.amount));
    return { id: `line_${Math.random().toString(36).slice(2, 10)}`, type: "scope_item", name, display_name: name, description: cleanText(entry.description).slice(0, 400), quantity: Math.max(0, number(entry.quantity) || 1), unit: cleanText(entry.unit) || "ea", unit_price: price, base_price: price };
  };
  if (Array.isArray(args.charges)) next.line_items = args.charges.map(asObject).filter((entry) => cleanText(entry.name)).map(line);
  if (Array.isArray(args.add_charges)) next.line_items = [...(Array.isArray(next.line_items) ? next.line_items : []), ...args.add_charges.map(asObject).filter((entry) => cleanText(entry.name)).map(line)];
  for (const key of ["issue_date", "due_date"] as const) {
    if (args[key] === undefined) continue;
    if (ISO.test(cleanText(args[key]))) next[key] = cleanText(args[key]); else skipped.push(`${key} "${cleanText(args[key])}" (a date is YYYY-MM-DD)`);
  }
  if (typeof args.tax_enabled === "boolean") next.tax_enabled = args.tax_enabled;
  if (args.tax_percent !== undefined) { next.tax_percent = Math.min(100, Math.max(0, number(args.tax_percent))); if (number(args.tax_percent) > 0) next.tax_enabled = true; }
  if (typeof args.paid_in_full === "boolean") next.render_paid_in_full = args.paid_in_full;
  if (args.notes !== undefined) next.notes = cleanText(args.notes).slice(0, 4000);
  return { params: next, skipped };
}

/** The settings and the invoice drawn again after a change (the form in the conversation, the invoice beside it). */
function showDraft(run: AgentRun, summary: ReturnType<typeof summaryOf>) {
  // `changed`: the form in the conversation reads the saved draft again (an inline widget hears only a render with `set`).
  pushWidgetRender(run, { widget: "invoice_settings", inline: true, set: { changed: true } });
  pushWidgetRender(run, { widget: "invoice_preview", open: true, inline: true, title: "Invoice", rows: [{ label: "Total", value: summary.total }, { label: "Due", value: summary.due_date || "on receipt" }] });
}

const read = { effect: "read" as const };
function tool(name: string, description: string, properties: JsonObject, effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return { name, description, parameters: { type: "object", properties, required: [], additionalProperties: false }, permission: PERMISSION, ...(effect === "read" ? { publication: read } : {}),
    async execute(run, args, key) { try { return await execute(run, args, key); } catch (error) { return toolError(errorMessage(error)); } } };
}
const projectId = { type: "string", description: "The project's id. Default: the one this conversation is about." };

export const invoiceFlowTools: AgentTool[] = [
  tool("invoice_flow_read", "The invoice being made in Generate Invoice: what it bills (and the payments it could bill), its other charges, the dates, sales tax, paid in full, the note to the customer, the total and the customer's email.", { project_id: projectId }, "read", async (run, args) => {
    const ctx = auth(run), id = projectOf(run, asObject(args));
    if (!id) return toolError("This conversation has no project yet: find it first.");
    await projectVisible(ctx, id);
    const result = await invoiceFlowDraft(ctx.orgId, id);
    return { ok: true, ...summaryOf(result.resolved as unknown as JsonObject, result.draft) };
  }),
  tool("invoice_flow_set", "Change the invoice being made in Generate Invoice from what the person said: what it bills (a payment's name, \"Remaining balance\", or \"none\" for only its charges), its other charges (charges replaces them all, add_charges adds), the issue and due dates (YYYY-MM-DD), sales tax (on or off, its percent), paid in full, and the note to the customer. new_invoice starts the next invoice after one was made. Shows the settings and the invoice.", {
    project_id: projectId,
    bill: { type: "string" },
    charges: { type: "array", items: { type: "object", properties: { name: { type: "string" }, quantity: { type: "number" }, unit_price: { type: "number", description: "Dollars." }, description: { type: "string" } }, required: ["name"], additionalProperties: false } },
    add_charges: { type: "array", items: { type: "object", properties: { name: { type: "string" }, quantity: { type: "number" }, unit_price: { type: "number", description: "Dollars." }, description: { type: "string" } }, required: ["name"], additionalProperties: false } },
    issue_date: { type: "string" }, due_date: { type: "string" },
    tax_enabled: { type: "boolean" }, tax_percent: { type: "number" },
    paid_in_full: { type: "boolean" },
    notes: { type: "string" },
    new_invoice: { type: "boolean" }
  }, "write", async (run, args) => {
    const ctx = auth(run), id = projectOf(run, asObject(args));
    if (!id) return toolError("This conversation has no project yet: find it first.");
    await projectVisible(ctx, id);
    const current = await invoiceFlowDraft(ctx.orgId, id, args.new_invoice === true ? { fresh: true } : {});
    if (current.draft.invoice_id) return toolError(`This draft was already made into invoice ${current.draft.invoice_number || current.draft.invoice_id}. Ask whether to start another invoice, then call again with new_invoice.`);
    const { params, skipped } = applyInvoiceChanges(current.draft.params, asObject(asObject(current.resolved.scope).params), asObject(args));
    const saved = await invoiceFlowDraft(ctx.orgId, id, { params });
    const summary = summaryOf(saved.resolved as unknown as JsonObject, saved.draft);
    run.changeLog.push("Changed the invoice.");
    showDraft(run, summary);
    // What comes next, unless the agent offers its own (agentic_flow_reply_options replaces these).
    replyOptions(run, AFTER_PREVIEW, "Or tell me what to change...");
    return { ok: true, ...summary, ...(skipped.length ? { not_changed: skipped } : {}) };
  })
];

export const invoiceFlowInstructions = `## Invoices
In Generate Invoice (invoice_generate), invoice_flow_read reads the invoice being made and invoice_flow_set changes it; the person can also fill the invoice form themselves. Talk about it in plain words: never ids or JSON.`;

/*
 * The opening (Jack, GP-390): "Let's generate your invoice. First a few questions for you." with the invoice form in the
 * conversation; once they are through it the invoice is shown, then "Anything you want to change, or do you want to send
 * it?" with sending or downloading.
 */
const SETTINGS_DONE = "These look right";
/** What the send widget says as the person once the invoice is made (libraries/flows/agentic-invoice-widgets.js). */
export const INVOICE_SENT = "I sent the invoice.", INVOICE_DOWNLOADED = "I downloaded the invoice.";
const AFTER_PREVIEW = ["Send it to the customer", "Download it", "Change something"];
/** The first question: what to bill (the payments the project's agreement has to bill), with the form to answer it in. */
async function firstQuestion(ctx: PlatformAuthContext, projectId: string, fresh = false) {
  const result = await invoiceFlowDraft(ctx.orgId, projectId, fresh ? { fresh: true } : {}).catch(() => null);
  const account = asObject(asObject(asObject(asObject(result?.resolved).scope).params).account);
  const options = Array.isArray(account.bill_options) ? account.bill_options : [];
  return { content: options.length ? "What are we billing for? Pick it in the invoice details, with the dates and sales tax, or just tell me." : "What are we charging for? Add the charges in the invoice details, with the dates and sales tax, or just tell me.",
    widgets: ["invoice_settings"], suggested_replies: [SETTINGS_DONE], composer_placeholder: "Or tell me what to bill..." };
}
registerAgenticOpening(INVOICE_FLOW_ID, async (ctx, subject, lines) => {
  if (!cleanText(subject.project_id)) return lines;
  return [{ content: "Let's generate your invoice. First, a few questions for you." }, await firstQuestion(ctx, cleanText(subject.project_id))];
});
/** Opened again after an invoice was made (Finances › Generate invoice again): the next invoice, on a new draft. */
registerAgenticReopen(INVOICE_FLOW_ID, async (ctx, { record }) => {
  if (!record || record.startsWith("~") || !(await storedDraft(ctx.orgId, record).catch(() => null))?.invoice_id) return null;
  const question = await firstQuestion(ctx, record, true);
  return { ...question, content: `Let's generate another invoice. ${question.content}` };
});
/** The send or download widget made the invoice (it says so as the person): done, and what they can do next. */
registerAgenticFollowUps(INVOICE_FLOW_ID, async (run, said) => {
  const made = said === INVOICE_SENT ? "sent" : said === INVOICE_DOWNLOADED ? "downloaded" : "";
  if (!made) return null;
  const ctx = auth(run), id = projectOf(run, {});
  const draft = id ? await storedDraft(ctx.orgId, id).catch(() => null) : null;
  const name = cleanText(draft?.invoice_number) ? `Invoice ${cleanText(draft?.invoice_number)}` : "The invoice";
  replyOptions(run, ["Make another invoice"], "Or tell me what else to do...");
  return { content: made === "sent" ? `Done: ${name} is on its way to the customer. It's in Finances with its payment status.` : `Done: ${name} is made and its PDF downloaded. It's in Finances, where you can email it any time.` };
});
/** The project's invoices and its account, every turn: what the agent needs to know before asking. */
registerAgenticContext(INVOICE_FLOW_ID, async (ctx, about) => {
  if (!about.project_id) return "";
  const result = await invoiceFlowDraft(ctx.orgId, about.project_id).catch(() => null);
  if (!result) return "";
  const summary = summaryOf(result.resolved as unknown as JsonObject, result.draft);
  return `The invoice being made now: ${JSON.stringify(summary)}`;
});
/** Done once the draft was made into an invoice (the person pressed Send or Download). */
registerAgenticDone(INVOICE_FLOW_ID, async (ctx, { record }) => {
  if (!record || record.startsWith("~")) return null;
  const draft = await storedDraft(ctx.orgId, record).catch(() => null);
  return draft ? !!draft.invoice_id : null;
});
registerAgenticPresets(INVOICE_FLOW_ID, async (run, said) => {
  const words = said.toLowerCase();
  const ctx = auth(run), id = projectOf(run, {});
  if (!id) return null;
  if (words === SETTINGS_DONE.toLowerCase() || words === "looks good" || words === "show me the invoice") {
    const result = await invoiceFlowDraft(ctx.orgId, id);
    const summary = summaryOf(result.resolved as unknown as JsonObject, result.draft);
    const input = invoiceInputFromDraft(asObject(asObject(result.resolved.scope).params));
    if (!input.line_items.length) {
      pushWidgetRender(run, { widget: "invoice_settings", inline: true });
      replyOptions(run, [], "Or tell me what to bill...");
      return { content: "There's nothing on it yet. Pick what to bill, or add a charge, or tell me what it's for." };
    }
    showDraft(run, summary);
    replyOptions(run, AFTER_PREVIEW, "Or tell me what to change...");
    return { content: `Great, here's the invoice: ${summary.total}. Anything you want to change, or do you want to send it?` };
  }
  if (["send it to the customer", "send it", "let's send it", "looks good, send it"].includes(words)) {
    pushWidgetRender(run, { widget: "invoice_send", open: true, inline: true });
    replyOptions(run, ["Download it instead", "Change something"], "Or tell me what to change first...");
    return { content: "Here's the email: check who it goes to and the message, then press Send. That makes the invoice and emails it." };
  }
  if (["download it", "download it instead", "just download it", "print it"].includes(words)) {
    pushWidgetRender(run, { widget: "invoice_send", open: true, inline: true, set: { mode: "download" } });
    replyOptions(run, ["Send it instead", "Change something"], "Or tell me what to change first...");
    return { content: "Press Download to make the invoice and save its PDF." };
  }
  if (words === "send it instead") {
    pushWidgetRender(run, { widget: "invoice_send", open: true, inline: true });
    replyOptions(run, ["Download it instead", "Change something"], "Or tell me what to change first...");
    return { content: "Here's the email: check who it goes to and the message, then press Send." };
  }
  if (words === "make another invoice") {
    const question = await firstQuestion(ctx, id, true);
    pushWidgetRender(run, { widget: "invoice_settings", inline: true });
    replyOptions(run, question.suggested_replies, question.composer_placeholder);
    return { content: `Let's do the next one. ${question.content}` };
  }
  if (words === "change something") {
    pushWidgetRender(run, { widget: "invoice_settings", inline: true });
    replyOptions(run, [SETTINGS_DONE], "Tell me what to change...");
    return { content: "Change it in the invoice details, or tell me what to change." };
  }
  return null;
});

/*
 * The document flows one conversation switches between (GP-390, flows/agentic.ts registerAgenticSwitch). The proposal,
 * change order and completion certificate work on a draft document their host makes; the invoice is about the project.
 */
registerAgenticSwitch({ flow: "proposal_generate", label: "proposal", about: "a quote for new work the customer signs (priced from the measurements)", document_type: "proposal", host: true });
registerAgenticSwitch({ flow: INVOICE_FLOW_ID, label: "invoice", about: "a bill for work agreed or done: a payment from the agreement, the remaining balance or charges, with sales tax, sent or downloaded" });
