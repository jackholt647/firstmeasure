// Delivering a proposal from the agentic proposal flow (GP-393): what is asked once the preview is up and before it is
// sent, each at most once, in this order, and only while it is not known:
//   1. the payment schedule: the company's usual one, asked the first time and kept as its default for every proposal
//      after (and put on this one);
//   2. payments: when the company cannot take payments online, the `payments` sub-workflow (payments/agent-setup.ts):
//      set them up in the payments form, skip for now, or a reminder tomorrow; waiting for approval is said in a line;
//   3. e-signature: they sign from the link; "I'll let you know when it's signed", with the notification check (the
//      `notifications` sub-workflow when their notifications for a signed document are off);
//   4. how it is sent, the first time: a link to the customer portal (view, sign, pay) or a PDF, kept as the company's
//      send default (document settings);
//   5. the send screen.
// The steps are read from what is true (the company's defaults, this proposal's marks, payment setup), never from where
// the conversation is, so an off-script answer, a tap or the model's own words all land on the same next step. The
// model reaches it with proposal_builder_delivery; a tapped reply with the canned answers in proposal-assistant.ts.

import type { AgentRun } from "../agents/types.js";
import { asObject, cleanText, type JsonObject } from "../agents/util.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { PlatformError } from "../platform/errors.js";
import { readBranchModule, saveBranchModule } from "../platform/storage.js";
import { agenticSubflow, pushWidgetRender, replyOptions, startAgenticSubflow } from "../flows/agentic.js";
import { paymentsNote } from "../payments/agent-setup.js";
import { paymentsSetupState } from "../payments/setup.js";
import { normalizeScheduleRows } from "../payments/schedule_terms.js";
import { notificationReach } from "../platform/notifications/reach.js";
import { readDocumentDeliveryDefaults } from "./settings.js";
import { patchDocumentInstance } from "./service.js";
import { readDocumentInstance } from "./storage.js";
import { agentDocumentWrite } from "./agent-turn.js";
import "../assistant/agent/notification-checks.js";

/** The company's proposal delivery defaults and what was asked once (default branch). */
const MODULE = "proposal_delivery";
/** `proposals`: each proposal being sent, by id (sending, payments asked): kept here, never as a change to the document. */
type Defaults = { payment_schedule?: JsonObject[]; payment_schedule_label?: string; asked?: Record<string, string>; proposals?: Record<string, JsonObject> };
const KEPT = 200;
export async function readProposalDelivery(orgId: string): Promise<Defaults> {
  try { return asObject(asObject(await readBranchModule(orgId, "default", MODULE)).data) as Defaults; }
  catch (error) { if (error instanceof PlatformError && error.statusCode === 404) return {}; throw error; }
}
async function saveProposalDelivery(orgId: string, patch: (current: Defaults) => Defaults) {
  const next = patch(await readProposalDelivery(orgId));
  await saveBranchModule(orgId, "default", MODULE, { data: next as JsonObject }, { replace: true });
  return next;
}
async function markAsked(orgId: string, step: string) {
  await saveProposalDelivery(orgId, (current) => ({ ...current, asked: { ...asObject(current.asked) as Record<string, string>, [step]: new Date().toISOString() } }));
}

/*
 * Payment schedules: a row is a share of the total (percent) or an amount, due at signing, when the work starts, when it
 * is done, or on a date. The canned answers are the usual ones; anything else the model writes with the tool.
 */
type When = "signing" | "start" | "completion" | "date" | "manual";
export type SchedulePayment = { label?: string; percent?: number; amount?: number; when?: When; date?: string };
const DUE: Record<When, string> = { signing: "on_signature", start: "manual", completion: "project_completion", date: "on_date", manual: "manual" };
const KIND = (when: When, index: number, count: number) => when === "signing" || (index === 0 && count > 1 && when !== "completion") ? "deposit" : when === "completion" || index === count - 1 ? "final" : "progress";
export const SCHEDULE_REPLIES: Record<string, SchedulePayment[]> = {
  "50/50": [{ label: "Deposit", percent: 50, when: "signing" }, { label: "Final payment", percent: 50, when: "completion" }],
  "40/30/30": [{ label: "Deposit", percent: 40, when: "signing" }, { label: "When work starts", percent: 30, when: "start" }, { label: "Final payment", percent: 30, when: "completion" }],
  "30% down, rest when done": [{ label: "Deposit", percent: 30, when: "signing" }, { label: "Final payment", percent: 70, when: "completion" }],
  "Paid in full when done": [{ label: "Payment in full", percent: 100, when: "completion" }]
};
export const SCHEDULE_QUESTION = { content: "What's your usual payment schedule? Do you take a deposit, a percentage up front, or something else?", placeholder: "Or tell me how you do it..." };

/** The schedule rows a proposal stores (params.payment_schedule, payments/schedule_terms.ts), checked. */
export function scheduleRows(payments: SchedulePayment[]): JsonObject[] {
  const list = payments.filter((payment) => Number(payment.percent) > 0 || Number(payment.amount) > 0);
  if (!list.length) throw new Error("Say at least one payment: a percentage of the total or an amount.");
  if (list.length > 12) throw new Error("A schedule has at most 12 payments.");
  const percents = list.filter((payment) => Number(payment.percent) > 0), total = percents.reduce((sum, payment) => sum + Number(payment.percent), 0);
  if (percents.some((payment) => Number(payment.percent) > 100) || total > 100.001) throw new Error(`The percentages add up to ${Math.round(total * 100) / 100}%, more than the whole total: ask how it splits.`);
  if (percents.length === list.length && Math.abs(total - 100) > 0.001) throw new Error(`The percentages add up to ${Math.round(total * 100) / 100}%, not 100%: ask what the rest is.`);
  const rows = list.map((payment, index) => {
    const when: When = (["signing", "start", "completion", "date", "manual"] as const).includes(payment.when as When) ? payment.when as When : index === 0 && list.length > 1 ? "signing" : "completion";
    const kind = KIND(when, index, list.length);
    const label = cleanText(payment.label) || (kind === "deposit" ? "Deposit" : kind === "final" ? "Final payment" : `Payment ${index + 1}`);
    return { id: `${kind}_${index + 1}`, label: label.slice(0, 120), payment_kind: kind, due_rule: DUE[when],
      ...(Number(payment.percent) > 0 ? { kind: "percent", percent: Math.round(Number(payment.percent) * 100) / 100 } : { kind: "fixed", amount_cents: Math.round(Number(payment.amount) * 100) }),
      ...(when === "date" && cleanText(payment.date) ? { due_date: cleanText(payment.date).slice(0, 10) } : {}) };
  });
  normalizeScheduleRows(rows);
  return rows;
}
/** A schedule in a few plain words: "40% at signing, 30% when work starts, 30% when it's done". */
export function scheduleWords(rows: unknown): string {
  return normalizeScheduleRows(rows).map((row) => {
    const share = row.kind === "percent" ? `${Math.round(row.percent_bps) / 100}%` : `$${(row.amount_cents / 100).toLocaleString("en-US", { minimumFractionDigits: row.amount_cents % 100 ? 2 : 0 })}`;
    const when = row.due_rule === "on_signature" ? "at signing" : row.due_rule === "project_completion" ? "when it's done" : row.due_rule === "on_date" && row.due_at ? `on ${row.due_at}` : `(${row.label.toLowerCase()})`;
    return `${share} ${when}`;
  }).join(", ");
}

/** Puts a schedule on the proposal and, unless only for this one, keeps it as the company's default. */
export async function setProposalSchedule(run: AgentRun, ctx: PlatformAuthContext, documentId: string, payments: SchedulePayment[], options: { onlyThis?: boolean; label?: string } = {}) {
  const rows = scheduleRows(payments);
  const saved = await agentDocumentWrite(run, documentId, () => patchDocumentInstance(ctx.orgId, documentId, { params: { payment_schedule: rows, payment_schedule_custom: options.onlyThis === true } }, ctx));
  if (!options.onlyThis) await saveProposalDelivery(ctx.orgId, (current) => ({ ...current, payment_schedule: rows, payment_schedule_label: cleanText(options.label).slice(0, 60), asked: { ...asObject(current.asked) as Record<string, string>, schedule: new Date().toISOString() } }));
  run.changeLog.push(options.onlyThis ? "Changed this proposal's payment schedule." : "Set your payment schedule on this proposal and for every proposal from now on.");
  return { saved, rows, words: scheduleWords(rows) };
}
/** The company's default schedule on a draft that has none of its own (a generated proposal takes it). */
export async function defaultScheduleParams(orgId: string, document: JsonObject): Promise<JsonObject> {
  const params = asObject(document.params);
  if (params.payment_schedule_custom === true) return {};
  const rows = (await readProposalDelivery(orgId).catch(() => ({} as Defaults))).payment_schedule;
  return Array.isArray(rows) && rows.length ? { payment_schedule: rows } : {};
}

/** Where delivering this proposal stands: what is known, what is left to ask. */
export async function proposalDeliveryState(run: AgentRun, ctx: PlatformAuthContext, document: JsonObject) {
  const defaults = await readProposalDelivery(ctx.orgId), asked = asObject(defaults.asked), marks = asObject(asObject(defaults.proposals)[cleanText(document.id)]);
  const payments = await paymentsSetupState(ctx.orgId).catch(() => null);
  const signed = await notificationReach(ctx.orgId, ctx.userId, ctx.branchId || "default", { event: "document.signed" }, ctx).catch(() => null);
  const send = await readDocumentDeliveryDefaults(ctx.orgId, cleanText(document.branch_id) || ctx.branchId || "default").catch(() => null);
  const schedule = asObject(document.params).payment_schedule;
  return {
    schedule: { on_proposal: scheduleWords(schedule) || "none", company_default: defaults.payment_schedule ? scheduleWords(defaults.payment_schedule) : "none", asked: !!asked.schedule },
    payments: { state: payments?.state || "unavailable", can_set_up: hasPermission(ctx, "manage_company_settings"), asked_on_this_proposal: !!marks.payments_asked },
    e_signature: { on: true, asked: !!asked.esign, told_when_signed: signed?.on === true },
    send: { portal_link: send?.send_include_portal !== false, pdf: send?.send_include_pdf !== false, asked: !!asked.send_mode },
    sending: marks.sending === true
  };
}

async function markProposal(ctx: PlatformAuthContext, documentId: string, marks: JsonObject) {
  await saveProposalDelivery(ctx.orgId, (current) => {
    const proposals = { ...asObject(current.proposals) } as Record<string, JsonObject>;
    proposals[documentId] = { ...asObject(proposals[documentId]), ...marks, at: new Date().toISOString() };
    // The newest few hundred: a proposal sent long ago needs no marks.
    const kept = Object.entries(proposals).sort(([, a], [, b]) => cleanText(b.at).localeCompare(cleanText(a.at))).slice(0, KEPT);
    return { ...current, proposals: Object.fromEntries(kept) };
  }).catch((error) => console.warn("[proposal-delivery] could not mark the proposal", documentId, error));
}
/** Whether the person asked to send this proposal and the steps before the send screen are under way. */
export async function isSending(orgId: string, documentId: string) {
  return asObject(asObject((await readProposalDelivery(orgId).catch(() => ({} as Defaults))).proposals)[documentId]).sending === true;
}
/** The person wants it sent: the steps go on to the send screen from here (a schedule answered mid-way goes on too). */
export async function startSending(ctx: PlatformAuthContext, documentId: string) {
  await markProposal(ctx, documentId, { sending: true });
}

export const ESIGN = { yes: "Yes, leave it on", no: "No signature needed" };
export const SEND_MODE = { portal: "Send the portal link", pdf: "Send it as a PDF" };
const SEND_MARK = "send";
/** Replies with the delivery mark, so a tap is known for a delivery step's answer. */
function deliveryReplies(run: AgentRun, replies: string[], placeholder: string, step: string) {
  replyOptions(run, replies, placeholder);
  const render = run.renders.filter((entry) => entry.type === "reply_options").at(-1);
  if (render) render.delivery = `${SEND_MARK}:${step}`;
}
/** The delivery step a message's replies were for ("schedule", "esign", "send_mode"), or "". */
export function deliveryStepOf(previous: JsonObject) {
  const render = (Array.isArray(asObject(previous.data).renders) ? asObject(previous.data).renders as JsonObject[] : []).map(asObject).filter((entry) => entry.type === "reply_options").at(-1);
  const mark = cleanText(render?.delivery);
  return mark.startsWith(`${SEND_MARK}:`) ? mark.slice(SEND_MARK.length + 1) : "";
}

/** The schedule question, asked once per company (after the first proposal's preview, or before its first send). */
export async function scheduleQuestion(run: AgentRun, ctx: PlatformAuthContext, lead = "") {
  await markAsked(ctx.orgId, "schedule");
  deliveryReplies(run, Object.keys(SCHEDULE_REPLIES), SCHEDULE_QUESTION.placeholder, "schedule");
  return { content: [lead, SCHEDULE_QUESTION.content].filter(Boolean).join("\n\n") };
}
export async function scheduleStillToAsk(ctx: PlatformAuthContext, document: JsonObject) {
  const defaults = await readProposalDelivery(ctx.orgId);
  return !asObject(defaults.asked).schedule && !(Array.isArray(defaults.payment_schedule) && defaults.payment_schedule.length) && asObject(document.params).payment_schedule_custom !== true;
}

/**
 * The next delivery step for the proposal, said and offered in this reply: the first that is still to ask, else the send
 * screen. `lead` goes before it ("Great, I updated that on the proposal."); lines that need no answer (waiting for
 * approval) go with it.
 */
export async function deliveryNext(run: AgentRun, ctx: PlatformAuthContext, documentId: string, lead = ""): Promise<{ content: string }> {
  const document = await readDocumentInstance(ctx.orgId, documentId);
  const defaults = await readProposalDelivery(ctx.orgId), asked = asObject(defaults.asked), marks = asObject(asObject(defaults.proposals)[documentId]);
  // 1. The payment schedule, once.
  if (await scheduleStillToAsk(ctx, document)) {
    await markProposal(ctx, documentId, { open: "schedule" });
    return scheduleQuestion(run, ctx, said(lead, "Before I send it, one question."));
  }
  // 2. Payments: set up, finish, skip or a reminder (once per proposal); waiting or declined is one line, said once per
  // proposal (GP-396: not again before the e-signature, the send mode and the send screen).
  const payments = await paymentsSetupState(ctx.orgId).catch(() => null);
  const note = payments && !marks.payments_noted ? paymentsNote(payments.state, "this one") : "";
  if (note) await markProposal(ctx, documentId, { payments_noted: new Date().toISOString() });
  if (!marks.payments_asked && payments && (payments.state === "not_started" || payments.state === "started")) {
    const flow = await agenticSubflow(run, "payments", { about: "this proposal" });
    if (flow) {
      await markProposal(ctx, documentId, { payments_asked: new Date().toISOString(), open: "payments" });
      return { content: said(lead, startAgenticSubflow(run, flow)) };
    }
  }
  // 3. E-signature, once per company.
  if (!asked.esign) {
    await markAsked(ctx.orgId, "esign");
    await markProposal(ctx, documentId, { open: "esign" });
    return { content: said(lead, note, esignQuestion(run, !!note)) };
  }
  // 4. How it is sent, the first time.
  if (!asked.send_mode) {
    await markAsked(ctx.orgId, "send_mode");
    await markProposal(ctx, documentId, { open: "send_mode" });
    return { content: said(lead, note, sendModeQuestion(run, payments?.state === "ready")) };
  }
  // 5. The send screen.
  await markProposal(ctx, documentId, { sending: false, open: "" });
  pushWidgetRender(run, { widget: "send", open: true });
  replyOptions(run, ["Present it instead", "Download it"], "Or tell me what to change first...");
  const send = await readDocumentDeliveryDefaults(ctx.orgId, cleanText(document.branch_id) || ctx.branchId || "default").catch(() => null);
  // "The deposit" only when the schedule takes one at signing (GP-396: paid in full when done has none).
  const deposit = normalizeScheduleRows(asObject(document.params).payment_schedule)[0]?.due_rule === "on_signature";
  const pays = payments?.state === "ready" && send?.send_include_portal !== false ? ` They can pay ${deposit ? "the deposit" : "it"} right from the link.` : "";
  return { content: said(lead, note, `Here's the send screen: check who it goes to and the message, then press Send.${pays}`) };
}
const said = (...lines: string[]) => lines.filter(Boolean).join("\n\n");
function esignQuestion(run: AgentRun, noted: boolean) {
  deliveryReplies(run, [ESIGN.yes, ESIGN.no], "Or ask me anything about it...", "esign");
  return `${noted ? "They'll" : "Either way, they'll"} be able to sign it right from the link, which works as an e-signature. Do you want to leave that on so they can sign it? I'll let you know when it's signed.`;
}
function sendModeQuestion(run: AgentRun, ready: boolean) {
  deliveryReplies(run, [SEND_MODE.portal, SEND_MODE.pdf], "Or tell me how you'd like to send it...", "send_mode");
  return `Last thing: we can send it as a PDF, but how I like to send it is a link to your customer portal. They can view it and sign it there${ready ? ", and pay it right there" : ", and pay it once payments are set up"}, and see the rest of their project too.`;
}
/**
 * The question the delivery last asked on this proposal, asked again with its replies and nothing marked (GP-396): after
 * the agent answered a side question in the middle of a step ("what's the fee?"), so the step's answers are back under
 * its reply. Nothing open (or it no longer applies, e.g. payments got set up): the next step.
 */
export async function deliveryAgain(run: AgentRun, ctx: PlatformAuthContext, documentId: string, lead = ""): Promise<{ content: string }> {
  const marks = asObject(asObject((await readProposalDelivery(ctx.orgId)).proposals)[documentId]);
  const open = cleanText(marks.open);
  if (open === "schedule") {
    deliveryReplies(run, Object.keys(SCHEDULE_REPLIES), SCHEDULE_QUESTION.placeholder, "schedule");
    return { content: said(lead, SCHEDULE_QUESTION.content) };
  }
  if (open === "payments") {
    const flow = await agenticSubflow(run, "payments", { about: "this proposal" });
    if (flow) return { content: said(lead, startAgenticSubflow(run, flow)) };
  }
  if (open === "esign") return { content: said(lead, esignQuestion(run, true)) };
  if (open === "send_mode") {
    const payments = await paymentsSetupState(ctx.orgId).catch(() => null);
    return { content: said(lead, sendModeQuestion(run, payments?.state === "ready")) };
  }
  return deliveryNext(run, ctx, documentId, lead);
}

/** The answer to "Yes, leave it on": the notification check for a signed document, then on. */
export async function esignOn(run: AgentRun, ctx: PlatformAuthContext, documentId: string) {
  await markAsked(ctx.orgId, "esign");
  const reach = await notificationReach(ctx.orgId, ctx.userId, ctx.branchId || "default", { event: "document.signed" }, ctx).catch(() => null);
  if (reach && !reach.on) {
    const flow = await agenticSubflow(run, "notifications", { event: "document.signed", about: "the signature comes through" });
    if (flow) return { content: `Great. ${startAgenticSubflow(run, flow)}` };
  }
  return deliveryNext(run, ctx, documentId, reach?.on ? "Great, your notifications are on, so I'll let you know when it's signed." : "Great.");
}
/** The answer to "No signature needed": proposals always go out ready to sign (the customer's acceptance), so it stays on. */
export async function esignOff(run: AgentRun, ctx: PlatformAuthContext, documentId: string) {
  await markAsked(ctx.orgId, "esign");
  return deliveryNext(run, ctx, documentId, "Okay. Proposals always go out ready to sign, since signing is how the customer accepts it, but they don't have to sign it from the link: they can tell you yes however they like.");
}
/** How it is sent from now on (document settings, the send screen's defaults): the portal link alone, or with the PDF. */
export async function saveSendMode(ctx: PlatformAuthContext, mode: "portal" | "pdf") {
  const branch = ctx.branchId || "default";
  let current: JsonObject = {};
  try { current = asObject(asObject(await readBranchModule(ctx.orgId, branch, "document_settings")).data); }
  catch (error) { if (!(error instanceof PlatformError && error.statusCode === 404)) throw error; }
  await saveBranchModule(ctx.orgId, branch, "document_settings", { data: { ...current, send_include_portal: true, send_include_pdf: mode === "pdf" } }, { replace: true });
}
