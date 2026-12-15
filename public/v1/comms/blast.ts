// Text and email blasts (docs/architecture/blasts.md): the agentic flow `blast` (config library `flow_template/blast`)
// played by the one flow player with its host widget `blast` (libraries/blast/blast.js). This file is the server side the
// widget and the agent need and nothing that sends: who a selection reaches and who is left out and why (one row per
// person, so the person can untick), whether the channel is set up, and the agent's one tool, `blast_fill`, which checks
// a draft and hands it to the widget. Sending stays with the existing writers the messaging list actions use: the SMS
// broadcast engine (comms/phone/broadcast.ts) and the email run (comms/list-messaging.ts).

import { z } from "zod";
// The whole capability registry, as config-library/kinds/capability_values.ts loads it: the comms nodes register only as
// a side effect, and the worker's schedule sweep (which starts prepared blasts) never loads the comms routes, so without
// these `comms.email` is an unknown key there and reads as off.
import "../platform/capability_defs.js";
import "../assistant/capabilities.js";
import "./capabilities.js";
import "../chat/capabilities.js";

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { PlatformError, conflict, notFound } from "../platform/errors.js";
import { resolveContact } from "../contacts/service.js";
import { projectContactLinks } from "../contacts/records.js";
import { normalizeEmailAddress } from "../email/engine.js";
import { listSenderIdentities } from "../messaging/communications_storage.js";
import { parseAgenticSubject, pushWidgetRender, registerAgenticContext } from "../flows/agentic.js";
import { assertBroadcast, campaign, commandBroadcast, estimatedSmsSegments, recipientAccess, smsAddressOf, smsMarketingBlock } from "./phone/broadcast.js";
import { messagePolicy } from "./phone/messaging.js";
import { canUseLine } from "./phone/service.js";
import { assertListEmail, commandEmailRun, emailMarketingOptOut } from "./list-messaging.js";
import * as store from "./calls/storage.js";

export const BLAST_FLOW_ID = "blast";
export const BLAST_WIDGET = "blast";
export const BLAST_DRAFT_RENDER = "blast_draft";
export const BLAST_CHANNELS = ["sms", "email"] as const;
export type BlastChannel = (typeof BLAST_CHANNELS)[number];
/** The merge fields both writers fill (renderBroadcast): anything else is refused before it reaches them. */
export const MERGE_FIELDS = ["first_name", "last_name", "name", "company_name"] as const;
/** Who may send a blast: the email run's and the broadcast's send permission. */
export const BLAST_SEND = "send_comms|send_communications|manage_communications|manage_company_settings";
export const SMS_MAX = 1600, SUBJECT_MAX = 300, EMAIL_MAX = 20_000;

const key = z.string().trim().regex(/^[a-zA-Z0-9_-]{1,180}$/);
const subject = z.union([
  z.object({ type: z.literal("project"), project_id: key, contact_id: z.union([key, z.literal("")]).optional(), name: z.string().max(200).optional() }).strict(),
  z.object({ type: z.literal("contact"), contact_id: key, name: z.string().max(200).optional() }).strict()
]);
export const blastRecipientsSchema = z.object({ channel: z.enum(BLAST_CHANNELS), subjects: z.array(subject).min(1).max(500) }).strict();

// ---- Who a selection reaches ------------------------------------------------------------------------------------

/** Why someone is left out, in the order the widget lists them. */
export const EXCLUSION_REASONS = ["no_contact", "unavailable", "no_phone", "no_email", "opted_out", "no_consent", "unsubscribed", "duplicate"] as const;
export type Exclusion = (typeof EXCLUSION_REASONS)[number] | "";
export type BlastCandidate = {
  project_id: string; contact_id: string; name: string; first_name: string; last_name: string; company_name: string;
  /** The phone (E.164) or email this channel uses; "" when the contact has none. */
  address: string;
  /** Set when the person could not be resolved at all (no_contact, unavailable), or the address may not be messaged (opted_out, no_consent, unsubscribed). */
  blocked?: Exclusion;
};
export type BlastRecipient = BlastCandidate & { key: string; excluded: Exclusion };

/**
 * One row per subject, each either in or left out with one reason. Pure (the browser does the same over every chunk):
 * unresolved first, then no address, then a block on the address, then a second row for the same address or the same
 * person (the first one stays in).
 */
export function classifyBlastRecipients(channel: BlastChannel, candidates: BlastCandidate[]): BlastRecipient[] {
  const seen = new Set<string>(), people = new Set<string>();
  return candidates.map((candidate, index) => {
    const row: BlastRecipient = { ...candidate, address: cleanText(candidate.address), key: candidate.contact_id ? `${candidate.project_id}:${candidate.contact_id}` : `missing:${candidate.project_id}:${index}`, excluded: "" };
    if (candidate.blocked === "no_contact" || candidate.blocked === "unavailable") row.excluded = candidate.blocked;
    else if (!row.address) row.excluded = channel === "sms" ? "no_phone" : "no_email";
    else if (candidate.blocked) row.excluded = candidate.blocked;
    else if (seen.has(row.address.toLowerCase()) || people.has(row.contact_id)) row.excluded = "duplicate";
    if (!row.excluded) { seen.add(row.address.toLowerCase()); people.add(row.contact_id); }
    return row;
  });
}

const expected = (error: unknown) => error instanceof PlatformError && [400, 403, 404].includes(error.statusCode);
const nameParts = (contact: JsonObject) => {
  const name = cleanText(contact.name) || [cleanText(contact.first_name), cleanText(contact.last_name)].filter(Boolean).join(" "), parts = name.split(/\s+/);
  return { name, first_name: cleanText(contact.first_name) || parts[0] || "", last_name: cleanText(contact.last_name) || parts.slice(1).join(" "), company_name: cleanText(contact.company_name || contact.company) };
};

/**
 * Who a selection reaches on a channel, one row per subject: the contact a project names, else its primary contact, else
 * its first (as resolveListSubjects decides for the messaging list actions); what the person may not see is left out as
 * `unavailable`. Reads only; up to 500 subjects a call.
 */
export async function blastRecipients(ctx: PlatformAuthContext, input: unknown) {
  const { channel, subjects } = blastRecipientsSchema.parse(input);
  const candidates: BlastCandidate[] = [];
  const blank = { first_name: "", last_name: "", company_name: "", address: "" };
  for (const item of subjects) {
    const fallbackName = cleanText(item.name);
    let ref = { project_id: item.type === "project" ? item.project_id : "", contact_id: cleanText(item.contact_id) };
    try {
      if (item.type === "project") {
        await recipientAccess(ctx, { project_id: item.project_id });
        if (!ref.contact_id) {
          const links = await projectContactLinks(ctx.orgId, item.project_id);
          ref.contact_id = cleanText((links.find((link) => link.primary) || links[0])?.contact_id);
        }
        if (!ref.contact_id) { candidates.push({ ...ref, ...blank, name: fallbackName, blocked: "no_contact" }); continue; }
      }
      await recipientAccess(ctx, ref);
      const { contact } = await resolveContact(ctx.orgId, ref) as { contact: JsonObject };
      const names = nameParts(contact);
      const address = channel === "sms" ? smsAddressOf(contact) : normalizeEmailAddress(contact.email);
      let blocked: Exclusion = "";
      if (address) blocked = channel === "sms" ? await smsMarketingBlock(ctx.orgId, address) as Exclusion : (await emailMarketingOptOut(ctx.orgId, address) ? "unsubscribed" : "");
      candidates.push({ ...ref, ...names, name: names.name || fallbackName, address, ...(blocked ? { blocked } : {}) });
    } catch (error) {
      if (!expected(error)) throw error;
      ref = { ...ref };
      candidates.push({ ...ref, ...blank, name: fallbackName, blocked: "unavailable" });
    }
  }
  const recipients = classifyBlastRecipients(channel, candidates);
  return { channel, recipients: recipients.map(({ blocked: _blocked, ...row }) => row) };
}

// ---- Whether the channel is set up --------------------------------------------------------------------------------

/**
 * `ready` when this person can send a blast on the channel now. `needs_setup`: the organization has no texting line
 * (or email is off), so the caller's Set up pill runs the channel's setup flow; this flow never sets anything up.
 * `not_allowed`: the person lacks the send permission.
 */
export async function blastSetup(ctx: PlatformAuthContext, channel: BlastChannel) {
  const comms = await isCapabilityEnabled(ctx.orgId, "apps.comms");
  if (channel === "email") {
    if (!comms || !await isCapabilityEnabled(ctx.orgId, "comms.email")) return { channel, status: "needs_setup" as const, reason: "email_off", senders: [] };
    if (!hasPermission(ctx, BLAST_SEND)) return { channel, status: "not_allowed" as const, reason: "permission", senders: [] };
    return { channel, status: "ready" as const, reason: "", senders: [], schedule: BLAST_SCHEDULE_ON_EVENTS };
  }
  if (!comms || !await isCapabilityEnabled(ctx.orgId, "comms.sms")) return { channel, status: "needs_setup" as const, reason: "sms_off", senders: [] };
  try { assertBroadcast(ctx); } catch { return { channel, status: "not_allowed" as const, reason: "permission", senders: [] }; }
  const senders: Array<{ id: string; label: string; address: string; schedule: unknown }> = [];
  for (const row of await listSenderIdentities(ctx.orgId, "", "sms")) {
    const address = cleanText(row.address);
    if (row.status === "active" && await canUseLine(ctx, address)) senders.push({ id: cleanText(row.id), label: cleanText(row.display_name) || address, address, schedule: (await messagePolicy(ctx.orgId, address)).schedule });
  }
  if (!senders.length) return { channel, status: "needs_setup" as const, reason: "no_line", senders };
  return { channel, status: "ready" as const, reason: "", senders, schedule: BLAST_SCHEDULE_ON_EVENTS };
}

// ---- Scheduled blasts: a prepared draft started by its schedule event ---------------------------------------------

/**
 * Whether the form offers Schedule. A scheduled blast is a prepared, unlaunched draft (the writer never gets a time) and
 * a schedule action event (docs/architecture/schedule-events.md, audience `{ kind: "broadcast", channel, run_id }`) whose
 * minute sweep calls `launchPreparedBlast` when it comes due: the event is the one clock, so moving or deleting it in any
 * calendar moves or cancels the send. Off until the sweep knows the broadcast audience and the `marketing_text` /
 * `marketing_email` types exist (both on dev since 2026-12-15, platform-20261215051600-bf38c9d0).
 */
export const BLAST_SCHEDULE_ON_EVENTS = true;
export const BLAST_SCHEDULE_TYPES = { sms: "marketing_text", email: "marketing_email" } as const;

const EMAIL_RUN = "list_email_run";
const isConflict = (error: unknown) => error instanceof PlatformError && error.statusCode === 409;
type Launched = { channel: BlastChannel; run_id: string; status: string; started: boolean; idempotency_key: string };

/**
 * Starts a prepared draft now, as `ctx` (the planner at run time), through the writer's own start: the broadcast's
 * `start` or the email run's. The writer checks the send permission, the feature and the line again. Idempotent: a draft
 * that already left draft (started by an earlier call with this or any key, or by its owner) is not started again and
 * answers `started: false` with its status; a canceled one (its event was deleted) throws `blast_abandoned`.
 */
export async function launchPreparedBlast(ctx: PlatformAuthContext, channel: BlastChannel, runId: string, { idempotencyKey = "" } = {}): Promise<Launched> {
  const read = async () => channel === "sms" ? await campaign(ctx, runId) : await (async () => { assertListEmail(ctx); const found = await store.resource(ctx.orgId, EMAIL_RUN, runId); if (!found) throw notFoundRun(); return found; })();
  const answer = (found: store.Json, started: boolean): Launched => ({ channel, run_id: runId, status: cleanText(found.status), started, idempotency_key: idempotencyKey });
  for (let attempt = 0; attempt < 2; attempt++) {
    const found = await read();
    const status = cleanText(found.status);
    if (status === "canceled") throw conflict("blast_abandoned", "This blast was canceled.");
    if (status !== "draft") return answer(found, false);
    try {
      const saved = channel === "sms"
        ? await commandBroadcast(ctx, runId, { action: "start", revision: Number(found.revision), confirmed: true })
        : await commandEmailRun(ctx, runId, { action: "start", revision: Number(found.revision), confirmed: true });
      return answer(saved as store.Json, true);
    } catch (error) { if (!isConflict(error) || attempt) throw error; } // a second caller started it meanwhile: read again
  }
  throw conflict("blast_launch_conflict", "This blast changed. Try again.");
}
const notFoundRun = () => notFound("list_email_missing", "This email was not found.");
export const launchSmsBroadcastNow = (ctx: PlatformAuthContext, runId: string, options: { idempotencyKey?: string } = {}) => launchPreparedBlast(ctx, "sms", runId, options);
export const launchEmailRunNow = (ctx: PlatformAuthContext, runId: string, options: { idempotencyKey?: string } = {}) => launchPreparedBlast(ctx, "email", runId, options);

/**
 * Abandons a prepared draft whose event was deleted: a draft is canceled (it never sends); one already started or
 * finished is left alone and answers `abandoned: false`. Repeating it is harmless.
 */
export async function abandonPreparedBlast(ctx: PlatformAuthContext, channel: BlastChannel, runId: string) {
  const found = channel === "sms" ? await campaign(ctx, runId) : await store.resource(ctx.orgId, EMAIL_RUN, runId);
  if (!found) return { channel, run_id: runId, abandoned: false, status: "missing" };
  if (cleanText(found.status) !== "draft") return { channel, run_id: runId, abandoned: cleanText(found.status) === "canceled", status: cleanText(found.status) };
  const saved = channel === "sms"
    ? await commandBroadcast(ctx, runId, { action: "cancel", revision: Number(found.revision), confirmed: true })
    : await commandEmailRun(ctx, runId, { action: "cancel", revision: Number(found.revision), confirmed: true });
  return { channel, run_id: runId, abandoned: true, status: cleanText((saved as store.Json).status) };
}

// ---- Messages and merge fields ------------------------------------------------------------------------------------

/** The merge fields a message names that the writers do not fill (`{{contact.first_name}}`, `{{phone}}`). */
export function unknownMergeFields(...templates: string[]) {
  return [...new Set(templates.flatMap((template) => [...String(template).matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((match) => match[1]!.trim())).filter((name) => !(MERGE_FIELDS as readonly string[]).includes(name)))];
}
/** A message for one recipient: what each person gets. Unknown fields are left as typed (they are refused before a send). */
export function renderMerge(template: string, recipient: Partial<Record<(typeof MERGE_FIELDS)[number], unknown>>) {
  return String(template).replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (all, name: string) => (MERGE_FIELDS as readonly string[]).includes(name) ? cleanText((recipient as Record<string, unknown>)[name]) : all);
}
/** Characters and segments of a text as a carrier counts them (the engine's own estimate). */
export function smsCount(text: string) {
  return { characters: [...String(text)].length, segments: String(text).length ? estimatedSmsSegments(String(text)) : 0 };
}

const clip = (value: unknown, max: number) => String(value ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);
const dashless = (value: string) => value.replace(/\s*[–—]\s*/g, ", ");
export type BlastDraft = { subject: string; body: string };
/** A draft from the agent, checked for its channel: lengths, and only the merge fields the writers fill. */
export function normalizeBlastDraft(channel: BlastChannel, input: unknown): { draft: BlastDraft; errors: string[] } {
  const raw = asObject(input), errors: string[] = [];
  const body = dashless(clip(raw.body, channel === "sms" ? SMS_MAX + 1 : EMAIL_MAX + 1));
  const subjectLine = channel === "email" ? dashless(clip(raw.subject, SUBJECT_MAX + 1)) : "";
  if (!body) errors.push("body is required.");
  if (channel === "sms" && body.length > SMS_MAX) errors.push(`A text has at most ${SMS_MAX} characters.`);
  if (channel === "email" && !subjectLine) errors.push("An email needs a subject.");
  if (subjectLine.length > SUBJECT_MAX) errors.push(`The subject has at most ${SUBJECT_MAX} characters.`);
  const unknown = unknownMergeFields(body, subjectLine);
  if (unknown.length) errors.push(`Only these merge fields work: ${MERGE_FIELDS.map((f) => `{{${f}}}`).join(", ")}. Not: ${unknown.map((f) => `{{${f}}}`).join(", ")}.`);
  return { draft: { subject: subjectLine.slice(0, SUBJECT_MAX), body: body.slice(0, channel === "sms" ? SMS_MAX : EMAIL_MAX) }, errors };
}

// ---- The agent ----------------------------------------------------------------------------------------------------

const inBlast = (run: AgentRun) => parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId))?.flowId === BLAST_FLOW_ID;
/** The blast's channel, from its conversation key (`sms.<id>` or `email.<id>`) or the widget's ui_context. */
const channelOf = (run: AgentRun, args: JsonObject): BlastChannel => {
  const record = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId))?.record || "";
  const fromKey = record.slice(record.indexOf(".") + 1).split(".")[0];
  if (fromKey === "sms" || fromKey === "email") return fromKey;
  return cleanText(args.channel) === "email" ? "email" : "sms";
};

export const blastTools: AgentTool[] = [{
  name: "blast_fill",
  description: "In a text or email blast only: write the message into the blast's form, replacing what it shows. The person reviews it, picks when, and presses Send themselves; this sends nothing and saves nothing. Send the whole message every time. Use only the merge fields {{first_name}}, {{last_name}}, {{name}} and {{company_name}}.",
  parameters: { type: "object", properties: {
    subject: { type: "string", description: "Email only: the subject line." },
    body: { type: "string", description: "The text message (keep it under 160 characters when you can: one segment), or the email's body in plain text with blank lines between paragraphs. Never add an unsubscribe line: the email adds its own footer, and texts carry the line's opt-out wording." },
    note: { type: "string", description: "Optional: one short line shown with the form, e.g. what you assumed." }
  }, required: ["body"], additionalProperties: false },
  permission: BLAST_SEND,
  publication: { effect: "read" },
  gate: (run) => inBlast(run) ? true : "This is only for a text or email blast.",
  async execute(run, args) {
    if (!run.ctx) return toolError("This needs a signed-in person.");
    if (!inBlast(run)) return toolError("This is only for a text or email blast.");
    const channel = channelOf(run, args);
    const { draft, errors } = normalizeBlastDraft(channel, args);
    if (errors.length) return toolError(...errors);
    run.renders.push({ type: BLAST_DRAFT_RENDER, channel, draft: draft as unknown as JsonObject, ...(cleanText(args.note) ? { note: dashless(clip(args.note, 200)) } : {}) });
    pushWidgetRender(run, { widget: BLAST_WIDGET, inline: true });
    return { ok: true, filled: true, channel, ...(channel === "sms" ? smsCount(draft.body) : {}), next: "Say in one short line what you wrote, and that they can change it, then check who gets it and press Send." };
  }
}];

export const blastInstructions = `In a blast (ui_context surface agentic_flow, flow_id ${BLAST_FLOW_ID}) the person sends ONE text or email to the people they picked in the CRM. When they ask for a message, or to change it ("make it friendlier", "mention the storm"), call blast_fill with the whole message, then say in one short line what you wrote. You never send: they check who gets it, choose now or a time, and press Send in the form. Never say it was sent unless the form says so (the person's own message tells you). Use merge fields for names, never a real person's name. Keep texts short and plain (one segment, 160 characters, when you can), with no links unless they give one. For email write a short subject and a few short paragraphs; the unsubscribe footer is added for them.`;

/** The blast's per-turn context: which channel, how many people, the message now. */
registerAgenticContext(BLAST_FLOW_ID, async () => `${blastInstructions}
The form's ui_context says: bl_channel (sms or email), bl_count (how many will get it), bl_excluded (how many are left out and why), bl_source (where the people came from), bl_subject and bl_body (the message now), bl_when (now, or the scheduled time) and bl_state (compose, sending, sent or scheduled). Once bl_state is sent or scheduled, only answer questions about it. Sent means it has started: messages go out at the line's pace (texts only in its sending hours), so never say everyone has received it.`);

/** For tests: the widget's render of a reply, if any. */
export const blastDraftRenderOf = (renders: JsonObject[]) => renders.find((render) => cleanText(asObject(render).type) === BLAST_DRAFT_RENDER) || null;
