// Server side of the messaging list actions (docs/architecture/list-actions.md, "Messaging actions"):
// who a set of subjects reaches, the email run (one message per recipient on the organization's email
// delivery), marketing-email opt-outs with their signed link, and the coming-soon waitlists.
// Text goes through the SMS broadcast engine (comms/phone/broadcast.ts); nothing here sends a text.

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

import { backgroundAuthContext, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { PlatformError, badRequest, conflict, forbidden, notFound } from "../platform/errors.js";
import { env } from "../src/config/env.js";
import { resolveContact } from "../contacts/service.js";
import { projectContactLinks } from "../contacts/records.js";
import { normalizeEmailAddress, sendEngineEmail } from "../email/engine.js";
import { messageEmail, messageLook, messageValues } from "../email/message-html.js";
import { recipientAccess, renderBroadcast } from "./phone/broadcast.js";
import { sendProjectEmail } from "./service.js";
import * as s from "./calls/storage.js";

const key = z.string().trim().regex(/^[a-zA-Z0-9_-]{1,180}$/);
const revision = z.number().int().nonnegative();
const PLACEHOLDERS = ["name", "first_name", "last_name", "company_name"] as const;
const RUN = "list_email_run", CHUNK = "list_email_recipients", OPT_OUT = "email_marketing_optout", WAITLIST = "list_action_waitlist";
const SEND = "send_comms|send_communications|manage_communications|manage_company_settings";
const MANAGE = "manage_communications|manage_company_settings";
const maxRecipients = () => Math.max(1, Number(process.env.LIST_EMAIL_MAX_RECIPIENTS) || 10_000);

// ---- Subjects to audience ---------------------------------------------------------------------------------------

export const subjectSchema = z.union([
  z.object({ type: z.literal("project"), project_id: key, contact_id: z.union([key, z.literal("")]).optional() }).strict(),
  z.object({ type: z.literal("contact"), contact_id: key }).strict()
]);
export const subjectsSchema = z.object({ subjects: z.array(subjectSchema).min(1).max(500) }).strict();
export type AudienceRef = { project_id: string; contact_id: string };

const expected = (error: unknown) => error instanceof PlatformError && [400, 403, 404].includes(error.statusCode);

/**
 * The contact each subject reaches. A project reaches the contact it names, else its primary contact (else its
 * first); a contact subject reaches that contact and names no project. Subjects the person may not see, and
 * projects with no contact, are counted and left out.
 */
export async function resolveListSubjects(ctx: PlatformAuthContext, input: unknown) {
  const { subjects } = subjectsSchema.parse(input);
  const contacts: AudienceRef[] = [], seen = new Set<string>();
  let noContact = 0, unavailable = 0;
  for (const subject of subjects) {
    let ref: AudienceRef;
    try {
      if (subject.type === "contact") ref = { project_id: "", contact_id: subject.contact_id };
      else {
        await recipientAccess(ctx, { project_id: subject.project_id });
        let contactId = s.text(subject.contact_id);
        if (!contactId) {
          const links = await projectContactLinks(ctx.orgId, subject.project_id);
          contactId = s.text((links.find(link => link.primary) || links[0])?.contact_id);
        }
        if (!contactId) { noContact++; continue; }
        ref = { project_id: subject.project_id, contact_id: contactId };
      }
      await recipientAccess(ctx, ref); await resolveContact(ctx.orgId, ref);
    } catch (error) { if (!expected(error)) throw error; unavailable++; continue; }
    const id = `${ref.project_id}:${ref.contact_id}`;
    if (!seen.has(id)) { seen.add(id); contacts.push(ref); }
  }
  return { contacts, unresolved: { no_contact: noContact, unavailable } };
}

// ---- Marketing-email opt-outs ------------------------------------------------------------------------------------

const OPT_OUT_LINK = "email_marketing_optout_link";
/** The link's token: unguessable, and it names nobody. The address it stands for is kept on the server. */
export function emailOptOutToken(org: string, address: string, run = "") {
  return createHmac("sha256", env.platformSessionSecret).update(`email-marketing-opt-out\n${org}\n${normalizeEmailAddress(address)}\n${run}`).digest("base64url");
}
/** The address a marketing email carries so its reader can stop them. Saved when the email is written. */
export async function emailOptOutUrl(org: string, address: string, run = "") {
  const email = normalizeEmailAddress(address), token = emailOptOutToken(org, email, run);
  if (!await s.resource(org, OPT_OUT_LINK, token)) await s.saveResource(org, OPT_OUT_LINK, token, { address: email, run_id: run, created_at: s.now() });
  return `${env.publicBaseUrl}/v1/comms/email-preferences/${encodeURIComponent(org)}/${token}`;
}
export async function readEmailOptOutLink(org: string, token: string) {
  const invalid = () => notFound("email_preferences_link_invalid", "This link is not valid.");
  if (!/^[A-Za-z0-9_-]{1,180}$/.test(org) || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalid();
  const link = await s.resource(org, OPT_OUT_LINK, token);
  const address = normalizeEmailAddress(link?.address), run = s.text(link?.run_id);
  const given = Buffer.from(token), wanted = Buffer.from(emailOptOutToken(org, address, run));
  if (!link || !address || given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw invalid();
  return { org, address, run };
}
export async function emailMarketingOptOut(org: string, address: string) {
  const email = normalizeEmailAddress(address);
  return email ? await s.resource(org, OPT_OUT, s.id("email", email)) : null;
}
/** Records that an address wants no marketing email from this organization. The first record stands. */
export async function recordEmailMarketingOptOut(org: string, address: string, source: { kind: "link" | "staff"; run_id?: string; user_id?: string }) {
  const email = normalizeEmailAddress(address);
  if (!email) throw badRequest("email_address_invalid", "Enter an email address.");
  const id = s.id("email", email), current = await s.resource(org, OPT_OUT, id);
  if (current) return current;
  return await s.saveResource(org, OPT_OUT, id, { address: email, opted_out_at: s.now(), source: source.kind, run_id: s.text(source.run_id), user_id: s.text(source.user_id) });
}

// ---- The email run ------------------------------------------------------------------------------------------------

export const emailRunSchema = z.object({
  label: z.string().trim().max(160).default(""),
  subject: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(20_000),
  /** The line under the message that carries the opt-out link; `{{unsubscribe_url}}` is where the link goes. */
  footer: z.string().trim().max(600).default(""),
  scheduled_for: z.union([z.string().datetime(), z.literal("")]).default(""),
  revision
}).strict();
export const emailAudienceSchema = z.object({
  contacts: z.array(z.object({ project_id: z.union([key, z.literal("")]).default(""), contact_id: key }).strict()).min(1).max(500),
  revision
}).strict();
export const emailCommandSchema = z.object({ action: z.enum(["start", "cancel"]), revision, confirmed: z.literal(true) }).strict();

type Recipient = s.Json & { id: string; project_id: string; contact_id: string; address: string; state: string; reason: string; message_id: string };
type Run = NonNullable<Awaited<ReturnType<typeof s.resource>>>;

export function assertListEmail(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, SEND)) throw forbidden("list_email_denied", "You do not have permission to send email to customers.");
}
async function assertEmailFeature(org: string) {
  if (!await isCapabilityEnabled(org, "apps.comms") || !await isCapabilityEnabled(org, "comms.email")) throw forbidden("list_email_feature_disabled", "Email is switched off for this organization.");
}
async function run(ctx: PlatformAuthContext, id: string) {
  assertListEmail(ctx);
  const found = await s.resource(ctx.orgId, RUN, id);
  if (!found) throw notFound("list_email_missing", "This email was not found.");
  if (found.owner_user_id !== ctx.userId && !hasPermission(ctx, MANAGE)) throw forbidden("list_email_denied", "This email belongs to someone else.");
  return found;
}
const chunkId = (id: string, index: number) => `${id}.${index}`;
async function chunk(org: string, id: string, index: number) {
  const saved = await s.resource(org, CHUNK, chunkId(id, index));
  return { recipients: (Array.isArray(saved?.recipients) ? saved!.recipients : []) as Recipient[] };
}
async function chunks(org: string, found: Run) {
  const all: Recipient[][] = [];
  for (let index = 0; index < Number(found.chunks || 0); index++) all.push((await chunk(org, found.id, index)).recipients);
  return all;
}
function unknownPlaceholders(...templates: string[]) {
  return templates.flatMap(template => [...template.matchAll(/\{\{\s*([^}]+)\s*\}\}/g)].map(match => match[1]!.trim())).filter(name => !(PLACEHOLDERS as readonly string[]).includes(name));
}

export async function saveEmailRun(ctx: PlatformAuthContext, id: string, input: unknown) {
  assertListEmail(ctx); key.parse(id);
  const value = emailRunSchema.parse(input), old = await s.resource(ctx.orgId, RUN, id);
  if (old) { await run(ctx, id); if (old.status !== "draft") throw conflict("list_email_locked", "This email was already sent. Start a new one to change it."); }
  if (unknownPlaceholders(value.subject, value.body).length) throw badRequest("list_email_variable_invalid", "Use name, first_name, last_name or company_name placeholders.");
  if (unknownPlaceholders(value.footer).some(name => name !== "unsubscribe_url")) throw badRequest("list_email_footer_invalid", "The footer can only name the unsubscribe link.");
  if (value.scheduled_for && Date.parse(value.scheduled_for) < Date.now()) throw badRequest("list_email_schedule_past", "Choose a time in the future.");
  const { revision: expectedRevision, ...fields } = value;
  return await s.saveResource(ctx.orgId, RUN, id, { chunks: 0, total: 0, left_out: { no_email: 0, unavailable: 0, duplicate: 0 }, ...old, ...fields, status: "draft", owner_user_id: ctx.userId, branch_id: ctx.branchId || "default", created_at: s.text(old?.created_at) || s.now() }, "", expectedRevision);
}

async function savedEmailRecipient(ctx: PlatformAuthContext, ref: AudienceRef) {
  await recipientAccess(ctx, ref);
  const { contact } = await resolveContact(ctx.orgId, ref);
  const address = normalizeEmailAddress(contact.email);
  if (!address) throw badRequest("list_email_recipient_email", "This contact has no email address.");
  const name = s.text(contact.name), parts = name.split(/\s+/);
  return { ...ref, id: s.id("recipient", address), address, name, first_name: s.text(contact.first_name) || parts[0] || "", last_name: s.text(contact.last_name) || parts.slice(1).join(" "), company_name: s.text(contact.company_name || contact.company), state: "pending", reason: "", message_id: "" } as Recipient;
}

/** Adds contacts to a draft. One recipient per address; a contact with no email or out of reach is counted, not added. */
export async function addEmailAudience(ctx: PlatformAuthContext, id: string, input: unknown) {
  const value = emailAudienceSchema.parse(input), found = await run(ctx, id);
  if (found.status !== "draft") throw conflict("list_email_locked");
  const candidates: Recipient[] = []; let noEmail = 0, unavailable = 0;
  for (const ref of value.contacts) {
    try { candidates.push(await savedEmailRecipient(ctx, ref)); }
    catch (error) { if (!expected(error)) throw error; if ((error as PlatformError).code === "list_email_recipient_email") noEmail++; else unavailable++; }
  }
  return await s.transaction(async () => {
    const current = await run(ctx, id);
    if (current.status !== "draft" || current.revision !== value.revision) throw conflict("settings_revision_conflict", "This email changed. Try again.");
    const known = new Set((await chunks(ctx.orgId, current)).flat().map(recipient => recipient.address));
    const added: Recipient[] = []; let duplicate = 0;
    for (const candidate of candidates) { if (known.has(candidate.address)) duplicate++; else { known.add(candidate.address); added.push(candidate); } }
    if (known.size > maxRecipients()) throw badRequest("list_email_audience_limit", `Send to at most ${maxRecipients().toLocaleString("en-US")} people in one email.`);
    const index = Number(current.chunks || 0);
    if (added.length) await s.saveResource(ctx.orgId, CHUNK, chunkId(id, index), { recipients: added });
    const before = s.object(current.left_out);
    const saved = await s.saveResource(ctx.orgId, RUN, id, { ...current, chunks: index + (added.length ? 1 : 0), total: Number(current.total || 0) + added.length, left_out: { no_email: Number(before.no_email || 0) + noEmail, unavailable: Number(before.unavailable || 0) + unavailable, duplicate: Number(before.duplicate || 0) + duplicate } }, "", value.revision);
    return { id, revision: saved.revision, added: added.length, duplicates: duplicate, no_email: noEmail, unavailable };
  }, ctx.orgId);
}

const footerText = (template: string, url: string) => !template ? `Unsubscribe: ${url}` : template.includes("{{") ? template.replace(/\{\{\s*unsubscribe_url\s*\}\}/g, url) : `${template}\n${url}`;
function rendered(found: Run, recipient: Recipient) {
  const subject = renderBroadcast(s.text(found.subject), recipient).trim(), written = renderBroadcast(s.text(found.body), messageValues(recipient)).trim();
  return { subject, body: messageEmail(written).text, written };
}
/** "" when this recipient gets the email, else why not. Checked for the preview and again right before each send. */
async function eligibility(ctx: PlatformAuthContext, found: Run, recipient: Recipient) {
  try { if ((await savedEmailRecipient(ctx, recipient)).address !== recipient.address) return "email_changed"; }
  catch (error) { if (!expected(error)) throw error; return (error as PlatformError).code === "list_email_recipient_email" ? "email_changed" : "unavailable"; }
  if (await emailMarketingOptOut(ctx.orgId, recipient.address)) return "opted_out";
  const message = rendered(found, recipient);
  return message.subject && message.body ? "" : "empty";
}

/** Who gets it, who is skipped and why, and what the first few will read. Sends nothing and changes nothing. */
export async function previewEmailRun(ctx: PlatformAuthContext, id: string) {
  const found = await run(ctx, id);
  const reasons: Record<string, number> = {}, samples: s.Json[] = []; let eligible = 0, examined = 0;
  for (const recipient of (await chunks(ctx.orgId, found)).flat()) {
    examined++;
    const reason = await eligibility(ctx, found, recipient);
    if (reason) reasons[reason] = (reasons[reason] || 0) + 1; else eligible++;
    if (samples.length < 3) { const message = rendered(found, recipient); samples.push({ name: recipient.name, address: recipient.address, subject: message.subject, text: message.body, eligible: !reason, reason }); }
  }
  for (const [reason, count] of Object.entries(s.object(found.left_out))) if (Number(count)) reasons[reason] = (reasons[reason] || 0) + Number(count);
  const leftOut = Object.values(s.object(found.left_out)).reduce<number>((sum, count) => sum + Number(count || 0), 0);
  let ready = true; try { await assertEmailFeature(ctx.orgId); } catch { ready = false; }
  return { id, revision: found.revision, status: found.status, total: examined + leftOut, eligible, skipped: examined - eligible + leftOut, reasons, samples, ready };
}

export async function commandEmailRun(ctx: PlatformAuthContext, id: string, input: unknown) {
  const value = emailCommandSchema.parse(input);
  return await s.transaction(async () => {
    const found = await run(ctx, id);
    if (found.revision !== value.revision) throw conflict("settings_revision_conflict", "This email changed. Try again.");
    const from: Record<string, string[]> = { start: ["draft"], cancel: ["draft", "running", "paused"] };
    if (!from[value.action]!.includes(s.text(found.status))) throw conflict("list_email_state_invalid", "This email cannot be changed now.");
    if (value.action === "start") { await assertEmailFeature(ctx.orgId); if (!Number(found.total)) throw badRequest("list_email_empty", "Nobody in this set has an email address."); }
    return await s.saveResource(ctx.orgId, RUN, id, { ...found, status: value.action === "start" ? "running" : "canceled", ...(value.action === "start" ? { started_at: s.now(), owner_user_id: ctx.userId } : { canceled_at: s.now() }), last_error: "" }, "", value.revision);
  }, ctx.orgId);
}

async function deliveryStatuses(org: string, messageIds: string[]) {
  const statuses = new Map<string, string>();
  for (let at = 0; at < messageIds.length; at += 200) {
    const ids = messageIds.slice(at, at + 200);
    const rows = await s.database().prepare(`SELECT message_id,status FROM communication_deliveries WHERE organization_id=? AND message_id IN (${ids.map(() => "?").join(",")})`).all(org, ...ids);
    for (const row of rows) statuses.set(s.text(s.object(row).message_id), s.text(s.object(row).status));
  }
  return statuses;
}

/** Totals for a run: sent, delivered, failed, skipped (with reasons), waiting, and who unsubscribed from it. */
export async function emailRunReport(ctx: PlatformAuthContext, id: string) {
  const found = await run(ctx, id), recipients = (await chunks(ctx.orgId, found)).flat();
  const statuses = await deliveryStatuses(ctx.orgId, recipients.map(recipient => recipient.message_id).filter(Boolean));
  const counts = { total: recipients.length, pending: 0, queued: 0, sent: 0, delivered: 0, failed: 0, skipped: 0, canceled: 0, opted_out: 0 };
  const reasons: Record<string, number> = {}, stopped = ["canceled", "paused"].includes(s.text(found.status));
  for (const recipient of recipients) {
    const state = statuses.get(recipient.message_id) || recipient.state;
    if (state === "pending") { if (found.status === "canceled") counts.canceled++; else counts.pending++; }
    else if (state === "delivered") counts.delivered++;
    else if (state === "sent") counts.sent++;
    else if (["queued", "scheduled", "retry_pending", "submitting", "submission_unknown"].includes(state)) counts.queued++;
    else if (["failed", "delivery_unconfirmed", "bounced", "rejected"].includes(state)) counts.failed++;
    else if (state === "canceled" || state === "cancelled") counts.canceled++;
    else if (state === "skipped") { counts.skipped++; reasons[recipient.reason] = (reasons[recipient.reason] || 0) + 1; }
  }
  // Opt-outs made from this run's own link.
  counts.opted_out = Number(s.object(await s.database().prepare("SELECT COUNT(*) AS n FROM customer_voice_resources WHERE organization_id=? AND kind=? AND data_json LIKE ?").get(ctx.orgId, OPT_OUT, `%"run_id":${JSON.stringify(id)}%`)).n) || 0;
  return { id, status: found.status, label: s.text(found.label), subject: s.text(found.subject), scheduled_for: s.text(found.scheduled_for), started_at: s.text(found.started_at), completed_at: s.text(found.completed_at), last_error: stopped || found.status === "running" ? s.text(found.last_error) : "", left_out: s.object(found.left_out), counts, reasons };
}

/** The person's recent email runs, newest first (everyone's for someone who manages communications). */
export async function listEmailRuns(ctx: PlatformAuthContext, limit = 20) {
  assertListEmail(ctx);
  const all = hasPermission(ctx, MANAGE);
  return (await s.resources(ctx.orgId, RUN)).filter(found => found.status !== "draft" && (all || found.owner_user_id === ctx.userId))
    .sort((a, b) => s.text(b.started_at || b.created_at).localeCompare(s.text(a.started_at || a.created_at))).slice(0, Math.max(1, Math.min(100, limit)))
    .map(found => ({ id: found.id, status: found.status, label: s.text(found.label), subject: s.text(found.subject), total: Number(found.total || 0), started_at: s.text(found.started_at), scheduled_for: s.text(found.scheduled_for) }));
}

async function pauseRun(org: string, id: string, reason: string) {
  await s.transaction(async () => { const current = await s.resource(org, RUN, id); if (current?.status === "running") await s.saveResource(org, RUN, id, { ...current, status: "paused", last_error: reason }); }, org);
}

let working = false;
/**
 * Sends the next recipients of every running email. One message per recipient, through the organization's email
 * delivery, keyed by run and recipient so a repeat (a crash, a retried tick) never sends twice. The delivery
 * service's hourly and daily limits pace it: when one is reached the run waits and carries on later.
 */
export async function maintainListEmails(limit = 25) {
  if (working) return; working = true;
  try {
    const rows = await s.database().prepare("SELECT organization_id,id FROM customer_voice_resources WHERE kind=? AND data_json LIKE ?").all(RUN, '%"status":"running"%');
    let processed = 0;
    for (const row of rows) {
      if (processed >= limit) break;
      const org = s.text(s.object(row).organization_id), id = s.text(s.object(row).id), saved = await s.resource(org, RUN, id);
      if (saved?.status !== "running") continue;
      const found = saved;
      if (s.text(found.scheduled_for) > s.now() || s.text(found.retry_at) > s.now()) continue;
      const owner = await backgroundAuthContext(org, s.text(found.owner_user_id)).catch(() => null);
      try { if (!owner) throw forbidden("list_email_owner_revoked"); await assertEmailFeature(org); assertListEmail(owner); }
      catch { await pauseRun(org, id, "owner_or_feature_changed"); continue; }
      const look = await messageLook(org, s.text(found.branch_id) || "default");
      let waitUntil = "", done = true;
      for (let index = Number(found.cursor || 0); index < Number(found.chunks || 0) && processed < limit && !waitUntil; index++) {
        const { recipients } = await chunk(org, id, index); let changed = false;
        for (const recipient of recipients) {
          if (recipient.state !== "pending") continue;
          if (processed >= limit) { done = false; break; }
          if ((await s.resource(org, RUN, id))?.status !== "running") { done = false; waitUntil = s.now(); break; }
          processed++; changed = true;
          try {
            const reason = await eligibility(owner!, found, recipient);
            if (reason) { recipient.state = "skipped"; recipient.reason = reason; continue; }
            const message = rendered(found, recipient);
            const content = messageEmail(message.written, look, footerText(s.text(found.footer), await emailOptOutUrl(org, recipient.address, id)));
            const send = { subject: message.subject, ...content, purpose: "marketing" as const, tags: ["list_email"], source: { type: "user", id: "list-email", user_id: s.text(found.owner_user_id) }, metadata: { list_email_run_id: id }, idempotency_key: `list-email:${id}:${recipient.id}` };
            const result = recipient.project_id
              ? await sendProjectEmail(org, s.text(found.branch_id) || "default", recipient.project_id, { ...send, to: recipient.address }, owner!)
              : await sendEngineEmail(org, { ...send, branch_id: s.text(found.branch_id) || "default", recipients: [{ address: recipient.address, name: recipient.name, contact_id: recipient.contact_id }], context: { contact_id: recipient.contact_id, list_email_run_id: id } }, owner!);
            recipient.state = "queued"; recipient.message_id = s.text(s.object(result.message).id);
          } catch (error) {
            const status = error instanceof PlatformError ? error.statusCode : 500;
            if (status === 429) { waitUntil = new Date(Date.now() + 10 * 60_000).toISOString(); done = false; break; }
            recipient.attempts = Number(recipient.attempts || 0) + 1;
            if (status < 500 || Number(recipient.attempts) >= 5) { recipient.state = "skipped"; recipient.reason = "send_refused"; recipient.detail = error instanceof PlatformError ? error.code : "send_failed"; }
            else { waitUntil = new Date(Date.now() + 60_000).toISOString(); done = false; break; }
          }
        }
        if (changed) await s.saveResource(org, CHUNK, chunkId(id, index), { recipients });
        if (recipients.some(recipient => recipient.state === "pending")) done = false;
        else await s.transaction(async () => { const current = await s.resource(org, RUN, id); if (current) await s.saveResource(org, RUN, id, { ...current, cursor: index + 1 }); }, org);
      }
      await s.transaction(async () => {
        const current = await s.resource(org, RUN, id); if (current?.status !== "running") return;
        if (done && Number(current.cursor || 0) >= Number(current.chunks || 0)) await s.saveResource(org, RUN, id, { ...current, status: "completed", completed_at: s.now(), retry_at: "", last_error: "" });
        else if (waitUntil) await s.saveResource(org, RUN, id, { ...current, retry_at: waitUntil, last_error: waitUntil > new Date(Date.now() + 5 * 60_000).toISOString() ? "email_limit_reached" : "" });
      }, org);
    }
  } finally { working = false; }
}

// ---- Coming-soon waitlists ---------------------------------------------------------------------------------------

export const waitlistKey = z.string().trim().regex(/^[a-z][a-z0-9_]{0,59}$/);
const waitlistEntryId = (waitlist: string, userId: string) => `${waitlist}.${userId}`;

export async function waitlistStatus(ctx: PlatformAuthContext, waitlist: string) {
  const entry = await s.resource(ctx.orgId, WAITLIST, waitlistEntryId(waitlistKey.parse(waitlist), ctx.userId));
  return { waitlist, joined: Boolean(entry), joined_at: s.text(entry?.joined_at) };
}
/** Saves that this person, in this organization, wants to hear about a coming-soon action. Joining twice keeps the first. */
export async function joinWaitlist(ctx: PlatformAuthContext, waitlist: string) {
  const name = waitlistKey.parse(waitlist), id = waitlistEntryId(name, ctx.userId);
  return await s.transaction(async () => {
    const current = await s.resource(ctx.orgId, WAITLIST, id);
    if (current) return { waitlist: name, joined: true, joined_at: s.text(current.joined_at), already: true };
    const user = s.object(ctx.user), identity = s.object(ctx.identity), organization = s.object(ctx.organization);
    const saved = await s.saveResource(ctx.orgId, WAITLIST, id, { waitlist: name, user_id: ctx.userId, user_name: s.text(user.name || identity.name), email: s.text(identity.email || user.email), organization_name: s.text(organization.name), joined_at: s.now() });
    return { waitlist: name, joined: true, joined_at: s.text(saved.joined_at), already: false };
  }, ctx.orgId);
}
/** Everyone on a waitlist, across organizations, oldest first. For platform administrators only: the route checks. */
export async function waitlistEntries(waitlist: string) {
  const name = waitlistKey.parse(waitlist);
  const rows = await s.database().prepare("SELECT organization_id,id FROM customer_voice_resources WHERE kind=? AND id LIKE ?").all(WAITLIST, `${name}.%`);
  const entries: s.Json[] = [];
  for (const row of rows) {
    const org = s.text(s.object(row).organization_id), entry = await s.resource(org, WAITLIST, s.text(s.object(row).id));
    if (entry?.waitlist === name) entries.push({ organization_id: org, organization_name: s.text(entry.organization_name), user_id: s.text(entry.user_id), user_name: s.text(entry.user_name), email: s.text(entry.email), joined_at: s.text(entry.joined_at) });
  }
  return entries.sort((a, b) => s.text(a.joined_at).localeCompare(s.text(b.joined_at)));
}
