// Comms service — the project-scoped aggregation layer over the shared
// communications store. Assembles the unified feed/overview, email threads,
// SMS conversations, and portal-chat listings; wraps outbound sends with
// conversation threading; and powers the dev simulator that exercises the
// whole inbound path while providers are in capture mode.

import { randomUUID } from "node:crypto";
import { badRequest } from "../platform/errors.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import {
  createConversationRecord,
  createCommunicationEvent,
  createMessageRecord,
  listConversationRecords,
  listDeliveryRecords,
  listInboxConversationRecords,
  listMessageRecordsByIds,
  listMessageRecords,
  listSenderIdentities,
  readConversationRecord,
  readMessageRecord,
  touchConversationForMessage,
  updateMessageRecord
} from "../messaging/communications_storage.js";
import { publishWorkCommunicationEvent, sendCommunication } from "../messaging/communications_service.js";
import { applyInboundKeyword, conversationNumbers, inboundSmsKeyword, smsStatus, smsStatuses } from "../messaging/opt_out.js";
import { validateSmsImage } from "./sms-images.js";
import { ensureOrgEmailInbox, sendEngineEmail, normalizeEmailAddress } from "../email/engine.js";
import { processInboundEmail } from "../email/inbound.js";
import { readDocument } from "../platform/storage.js";
import { searchCommunicationMessages, listAutoReplyRecords } from "./storage.js";
import { matchProjectContact } from "./matching.js";
import { callActivityRows, callInbox, workflow, incomingWorkflow, unreadSince } from "./calls/activity.js";
import { pendingDraft } from "./pending-draft.js";

type Json = Record<string, unknown>;

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function normalizePhone(value: unknown) {
  const raw = cleanText(value);
  const compact = raw.replace(/[^\d+]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return "";
}

function messageTestMode(message: Json) {
  return ["capture", "test"].includes(cleanText(asObject(message.metadata).transport_mode));
}

function sourceKind(message: Json) {
  const source = asObject(message.source);
  const type = cleanText(source.type);
  if (cleanText(source.id) === "comms_agent" || cleanText(asObject(message.metadata).source) === "comms_agent") return "ai";
  if (type === "automation") return "automation";
  if (type === "user") return "user";
  if (type === "webhook") return "customer";
  return type || "system";
}

/** The comms-tab view of a message: compact, with an explicit test flag. */
export function commsMessageView(message: Json) {
  return {
    id: message.id,
    conversation_id: message.conversation_id,
    channel: message.channel,
    direction: message.direction,
    status: message.status,
    subject: message.subject,
    text: message.text_body,
    html: message.html_body,
    sender: message.sender,
    recipients: message.recipients,
    tags: message.tags,
    metadata: asObject(message.metadata),
    source_kind: sourceKind(message),
    test_mode: messageTestMode(message),
    project_id: cleanText(asObject(message.context).project_id || message.project_id),
    contact_id: cleanText(asObject(message.context).contact_id || message.contact_id),
    created_at: message.created_at,
    sent_at: message.sent_at,
    delivered_at: message.delivered_at,
    failed_at: message.failed_at
  };
}

export type CommsMessageViewModel = ReturnType<typeof commsMessageView>;

// ---------------------------------------------------------------------------
// Project channel plumbing
// ---------------------------------------------------------------------------

async function projectPrimaryContact(orgId: string, projectId: string) {
  const document = await readDocument(orgId, "projects", projectId);
  const data = asObject(document.data);
  const contacts = asArray(data.contacts).map(asObject);
  const primary = contacts.find((contact) => contact.primary === true) || contacts[0] || {};
  return {
    project: { id: cleanText(document.id), ...data },
    contact: primary,
    contacts,
    email: normalizeEmailAddress(primary.email),
    phone: normalizePhone(primary.phone || primary.phone_number || primary.mobile),
    contact_id: cleanText(primary.id) || cleanText(primary.contact_id),
    name: cleanText(primary.name || `${cleanText(primary.first_name)} ${cleanText(primary.last_name)}`)
  };
}

function conversationParticipantAddresses(conversation: Json) {
  return asArray(conversation.participants).map((participant) => cleanText(asObject(participant).address)).filter(Boolean);
}

function sameAddressSet(left: string[], right: string[]) {
  const a = [...new Set(left.filter(Boolean))].sort();
  const b = [...new Set(right.filter(Boolean))].sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

async function ensureProjectChannelConversation(
  orgId: string,
  branchId: string,
  projectId: string,
  strategy: "sms" | "email",
  remote: { address: string; name?: string; contact_id?: string },
  localAddress: string
) {
  return (await createProjectRecipientsConversation(orgId, branchId, projectId, strategy, [{
    address: remote.address,
    name: remote.name,
    contact_id: remote.contact_id,
    type: "to"
  }], localAddress));
}

type ProjectRecipient = { address: string; name?: string; contact_id?: string; type?: "to" | "cc" | "bcc" };

async function findExactProjectChannelConversation(
  orgId: string,
  projectId: string,
  strategy: "sms" | "email",
  recipients: ProjectRecipient[],
  localAddress = ""
) {
  const wanted = recipients.map((recipient) => recipient.address);
  return (await listConversationRecords(orgId, { project_id: projectId, limit: 250 })).find((conversation) => {
    if (cleanText(conversation.channel_strategy) !== strategy || cleanText(conversation.status) === "archived") return false;
    const addresses = conversationParticipantAddresses(conversation).filter((address) => !localAddress || address !== localAddress);
    return sameAddressSet(addresses, wanted);
  }) || null;
}

async function createProjectRecipientsConversation(
  orgId: string,
  branchId: string,
  projectId: string,
  strategy: "sms" | "email",
  recipients: ProjectRecipient[],
  localAddress = "",
  subject = "",
  reuseExisting = true
) {
  const existing = reuseExisting
    ? (await findExactProjectChannelConversation(orgId, projectId, strategy, recipients, localAddress))
    : null;
  if (existing) return existing;
  const contactIds = recipients.map((recipient) => cleanText(recipient.contact_id)).filter(Boolean);
  return (await createConversationRecord({
    organization_id: orgId,
    branch_id: branchId,
    channel_strategy: strategy,
    subject: cleanText(subject),
    participants: [
      ...recipients.map((recipient) => ({
        address: recipient.address,
        name: cleanText(recipient.name),
        type: recipient.type || "to",
        ...(recipient.contact_id ? { contact_id: recipient.contact_id } : {})
      })),
      ...(localAddress ? [{ address: localAddress, type: "internal" }] : [])
    ],
    context: { project_id: projectId, ...(contactIds.length === 1 ? { contact_id: contactIds[0] } : {}) },
    metadata: { source: "comms", recipient_key: recipients.map((recipient) => recipient.address).sort().join("|") }
  }));
}

function projectContactForAddress(contacts: Json[], channel: "email" | "sms", address: string) {
  return contacts.find((contact) => {
    const candidate = channel === "email"
      ? normalizeEmailAddress(contact.email)
      : normalizePhone(contact.phone || contact.phone_number || contact.mobile);
    return candidate === address;
  }) || {};
}

function projectRecipientView(contact: Json) {
  return {
    id: cleanText(contact.id || contact.contact_id),
    name: cleanText(contact.name || `${cleanText(contact.first_name)} ${cleanText(contact.last_name)}`),
    email: normalizeEmailAddress(contact.email),
    phone: normalizePhone(contact.phone || contact.phone_number || contact.mobile),
    primary: contact.primary === true
  };
}

function normalizeEmailRecipientLists(
  input: { to?: string | string[]; cc?: string[]; bcc?: string[] },
  defaultAddress: string
) {
  const rawByType: Array<["to" | "cc" | "bcc", string[]]> = [
    ["to", Array.isArray(input.to) ? input.to : cleanText(input.to) ? [cleanText(input.to)] : defaultAddress ? [defaultAddress] : []],
    ["cc", Array.isArray(input.cc) ? input.cc : []],
    ["bcc", Array.isArray(input.bcc) ? input.bcc : []]
  ];
  const seen = new Set<string>();
  const result: Array<{ address: string; type: "to" | "cc" | "bcc" }> = [];
  for (const [type, values] of rawByType) {
    for (const raw of values) {
      const address = normalizeEmailAddress(raw);
      if (!address) throw badRequest("invalid_recipient", `Enter a valid email address for ${type.toUpperCase()}.`);
      if (seen.has(address)) continue;
      seen.add(address);
      result.push({ address, type });
    }
  }
  if (!result.some((recipient) => recipient.type === "to")) {
    throw badRequest("recipient_email_missing", "Add at least one To recipient.");
  }
  return result;
}

function normalizeSmsRecipients(input: string | string[] | undefined, defaultAddress: string) {
  const values = Array.isArray(input) ? input : cleanText(input) ? [cleanText(input)] : defaultAddress ? [defaultAddress] : [];
  const recipients = [...new Set(values.map(normalizePhone).filter(Boolean))];
  if (recipients.length !== values.length) {
    throw badRequest("invalid_recipient", "Enter a valid, unique phone number for every text recipient.");
  }
  if (!recipients.length) throw badRequest("recipient_phone_missing", "Add at least one phone number to text.");
  return recipients;
}

/** Last known RFC message id + references in a conversation, for reply headers. */
async function conversationThreadingHeaders(orgId: string, conversationId: string) {
  const messages = (await listMessageRecords(orgId, { conversation_id: conversationId, channel: "email", limit: 50 }));
  for (const message of messages) {
    const email = asObject(asObject(message.metadata).email);
    const messageId = cleanText(email.message_id);
    if (messageId) {
      const references = [...asArray(email.references).map(cleanText).filter(Boolean), messageId].slice(-20);
      return { in_reply_to: messageId, references };
    }
  }
  return { in_reply_to: "", references: [] as string[] };
}

// ---------------------------------------------------------------------------
// Overview + feed
// ---------------------------------------------------------------------------

export async function projectCommsOverview(orgId: string, branchId: string, projectId: string) {
  const inbox = await ensureOrgEmailInbox(orgId, branchId).catch(() => null);
  const messages = (await listMessageRecords(orgId, { project_id: projectId, limit: 500 }));
  const channels: Record<string, { total: number; inbound: number; outbound: number; last_message: CommsMessageViewModel | null }> = {};
  for (const message of messages) {
    const channel = cleanText(message.channel) || "unknown";
    if (!channels[channel]) channels[channel] = { total: 0, inbound: 0, outbound: 0, last_message: null };
    const bucket = channels[channel];
    bucket.total += 1;
    if (cleanText(message.direction) === "inbound") bucket.inbound += 1;
    else bucket.outbound += 1;
    if (!bucket.last_message) bucket.last_message = commsMessageView(message);
  }
  const calls=(await callActivityRows(orgId,{project_id:projectId,limit:200}));
  channels.call={total:calls.length,inbound:calls.filter(c=>c.direction==='inbound').length,outbound:calls.filter(c=>c.direction==='outbound').length,last_message:calls[0]||null};
  const recent = [...messages.slice(0,12).map(commsMessageView),...calls].sort((a,b)=>cleanText(b.created_at).localeCompare(cleanText(a.created_at))).slice(0,12);
  const drafts = (await listAutoReplyRecords(orgId, { project_id: projectId, status: "draft", limit: 10 }));
  const contact = await projectPrimaryContact(orgId, projectId).catch(() => null);
  return {
    org_inbox_address: inbox ? cleanText(inbox.address) : "",
    contact: contact
      ? { name: contact.name, email: contact.email, phone: contact.phone, contact_id: contact.contact_id }
      : null,
    contacts: contact ? contact.contacts.map(projectRecipientView) : [],
    channels,
    recent,
    pending_ai_drafts: drafts,
    total_messages: messages.length
  };
}

export async function projectCommsFeed(orgId: string, projectId: string, options: { channel?: string; limit?: number } = {}) {
  const messages = (await listMessageRecords(orgId, {
    project_id: projectId,
    ...(cleanText(options.channel) ? { channel: cleanText(options.channel) } : {}),
    limit: Math.max(1, Math.min(500, Number(options.limit || 200)))
  }));
  const calls=!options.channel||options.channel==='call'?(await callActivityRows(orgId,{project_id:projectId,limit:options.limit||200})):[];
  return [...messages.map(commsMessageView),...calls].sort((a,b)=>cleanText(b.created_at).localeCompare(cleanText(a.created_at))).slice(0,options.limit||200).reverse();
}

/** What a reader may see of messages (channels.ts readableChannels): only these channels, and website chats only where allowed. */
type ReadableOptions = { channels?: string[]; webchat_projects_only?: boolean };
function readable(options: ReadableOptions) {
  return (message: { channel?: unknown; project_id?: unknown }) => (!options.channels || options.channels.includes(cleanText(message.channel))) && !(options.webchat_projects_only && cleanText(message.channel) === "webchat" && !cleanText(message.project_id));
}

export async function orgCommsFeed(orgId: string, options: { channel?: string; limit?: number; branch_id?:string } & ReadableOptions = {}) {
  const messages = (await listMessageRecords(orgId, {
    branch_id:options.branch_id,
    ...(cleanText(options.channel) ? { channel: cleanText(options.channel) } : {}),
    limit: Math.max(1, Math.min(500, Number(options.limit || 200)))
  }));
  const calls=!options.channel||options.channel==='call'?(await callActivityRows(orgId,{branch_id:options.branch_id,limit:options.limit||200})):[];
  return [...messages.map(commsMessageView),...calls].filter(readable(options)).sort((a,b)=>cleanText(b.created_at).localeCompare(cleanText(a.created_at))).slice(0,options.limit||200).reverse();
}

// ---------------------------------------------------------------------------
// Org-wide inbox (the global communications center)
// ---------------------------------------------------------------------------

function conversationChannel(conversation: Json) {
  const strategy = cleanText(conversation.channel_strategy);
  if (["email", "sms", "webchat"].includes(strategy)) return strategy;
  return "";
}

export type OrgCommsInboxOptions = { channel?: string; status?: string; limit?: number; branch_id?: string; user_id?: string; snoozed?: boolean; before?: string; project_id?: string; owner_user_id?: string; needs_reply?: boolean; missed?: boolean; channels?: string[]; webchat_projects_only?: boolean };

function inboxCursor(value: unknown) {
  const text = cleanText(value);
  if (!text) return null;
  try {
    const cursor = asObject(JSON.parse(Buffer.from(text, "base64url").toString()));
    return cleanText(cursor.at) && cleanText(cursor.id) ? { at: cleanText(cursor.at), id: cleanText(cursor.id) } : null;
  } catch {
    throw badRequest("inbox_cursor_invalid", "This inbox page link is no longer valid.");
  }
}

/**
 * One page of the organization inbox with the cursor for the next one. Branch, channel, status and snooze are
 * applied by the queries themselves (conversations and calls), so every match is reachable however many newer
 * conversations do not match; `before` (the previous page's `next_cursor`) continues the list.
 */
export async function orgCommsInboxPage(orgId: string, options: OrgCommsInboxOptions = {}) {
  const limit = Math.max(1, Math.min(250, Number(options.limit || 100)));
  const cursor = inboxCursor(options.before);
  const now = new Date().toISOString();
  const filters = {
    branch_id: options.branch_id, status: options.status, snoozed: options.snoozed === true, now, limit: limit + 1,
    project_id: options.project_id, owner_user_id: options.owner_user_id, needs_reply: options.needs_reply === true, missed: options.missed === true,
    ...(options.channels ? { channels: options.channels.filter((channel) => channel !== "call"), webchat_projects_only: options.webchat_projects_only === true } : {}),
    ...(cursor ? { before_at: cursor.at, before_id: cursor.id } : {})
  };
  const wantsConversations = cleanText(options.channel) !== "call" && options.missed !== true;
  const found = wantsConversations ? await listInboxConversationRecords(orgId, { ...filters, channel: options.channel }) : [];
  const lastMessages = new Map((await listMessageRecordsByIds(orgId, found.map((entry) => entry.last_message_id))).map((message) => [cleanText(message.id), message]));
  const rows: Array<Json & { sort_at: string }> = [];
  const projectTitles = new Map<string, string>();
  const projectTitle = async (projectId: string) => {
    if (!projectId) return "";
    if (!projectTitles.has(projectId)) {
      const data = await readDocument(orgId, "projects", projectId).then((document) => asObject(document.data)).catch(() => ({} as Json));
      projectTitles.set(projectId, cleanText(data.title || data.name || data.customer_name || data.address));
    }
    return projectTitles.get(projectId) || "";
  };
  const texting = found.filter((entry) => entry.channel === "sms");
  const statuses = await smsStatuses(orgId, texting.map((entry) => conversationNumbers(entry.conversation)));
  const smsStatusOf = new Map(texting.map((entry, index) => [entry.conversation, statuses[index]]));
  for (const { conversation, channel, sort_at, last_message_id, last_inbound_at } of found) {
    const lastRecord = lastMessages.get(last_message_id);
    const last = lastRecord ? commsMessageView(lastRecord) : null;
    const projectId = cleanText(conversation.project_id);
    const project_title = await projectTitle(projectId);
    const participants = asArray(conversation.participants).map(asObject);
    const customer = participants.find((participant) => cleanText(participant.type) !== "internal") || participants[0] || {};
    rows.push({
      id: conversation.id,
      channel,
      ...(await incomingWorkflow(orgId,"conversation",cleanText(conversation.id),last_inbound_at,options.user_id,{status:conversation.status})),
      subject: cleanText(conversation.subject),
      project_id: projectId,
      project_title,
      contact_name: cleanText(customer.name),
      contact_address: cleanText(customer.address || customer.email || customer.phone),
      participants: participants.filter(participant=>cleanText(participant.type)!=='internal').map(participant=>({name:cleanText(participant.name),address:cleanText(participant.address || participant.phone),contact_id:cleanText(participant.contact_id)})),
      ...(channel === "sms" ? { sms_status: smsStatusOf.get(conversation) } : {}),
      last_message: last,
      last_message_at: conversation.last_message_at || last?.created_at || conversation.updated_at,
      sort_at
    });
  }
  if(!options.channel||options.channel==='call')for(const row of await callInbox(orgId,{...filters,user_id:options.user_id}))rows.push({...row,project_title:await projectTitle(cleanText(row.project_id)),sort_at:cleanText(row.last_message_at)});
  // Both sources are already filtered and ordered; merge on the same key the queries page by.
  rows.sort((a,b)=>b.sort_at.localeCompare(a.sort_at)||cleanText(b.id).localeCompare(cleanText(a.id)));
  const page = rows.slice(0, limit);
  const lastRow = page.at(-1);
  const next_cursor = rows.length > limit && lastRow ? Buffer.from(JSON.stringify({ at: lastRow.sort_at, id: cleanText(lastRow.id) })).toString("base64url") : null;
  return { conversations: page.map(({ sort_at: _sortAt, ...row }) => row as Json), next_cursor };
}

/**
 * Every conversation in the org across email, SMS, and web/portal chat, as
 * one channel-labeled list for the global comms center. Rows carry the
 * project label so the inbox can say who/what each thread belongs to.
 */
export async function orgCommsInbox(orgId: string, options: OrgCommsInboxOptions = {}) {
  return (await orgCommsInboxPage(orgId, options)).conversations;
}

export async function orgConversationDetail(orgId: string, conversationId: string) {
  const conversation = (await readConversationRecord(orgId, conversationId));
  const messages = (await listMessageRecords(orgId, { conversation_id: conversationId, limit: 500 }))
    .map(commsMessageView)
    .reverse();
  const projectId = cleanText(conversation.project_id);
  const project = projectId ? await readDocument(orgId, "projects", projectId).then((document) => asObject(document.data)).catch(() => ({} as Json)) : {};
  const inbound=messages.filter(m=>m.direction==='inbound').at(-1), channel = conversationChannel(conversation) || cleanText(messages[messages.length - 1]?.channel);
  return { ...conversation, project_title: cleanText(project.title || project.name || project.customer_name || project.address), ...(await incomingWorkflow(orgId,'conversation',conversationId,cleanText(inbound?.created_at),'',{status:conversation.status})),channel, ...(channel === "sms" ? { sms_status: await smsStatus(orgId, conversationNumbers(conversation)) } : {}), pending_draft: await pendingDraft(orgId, conversationId, messages), messages };
}

// ---------------------------------------------------------------------------
// Email threads
// ---------------------------------------------------------------------------

/**
 * An email's opening words for a thread list (FM-591): quoted history and Markdown marks removed,
 * whitespace collapsed, cut near 200 characters. The list shows the first sentence or so.
 */
export function emailSnippet(text: unknown) {
  const lines = cleanText(text).split(/\r?\n/);
  const quoteAt = lines.findIndex((line, index) => /^\s*>/.test(line) || /^On .{4,200}wrote:\s*$/.test(line.trim()) || (/^-{2,}\s*Original Message\s*-{2,}$/i.test(line.trim()) && index > 0));
  const plain = (quoteAt > 0 ? lines.slice(0, quoteAt) : lines).join(" ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/(^|\s)(#{1,6}|[-*+]|\d+\.)\s+/g, "$1")
    .replace(/[*_~`|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 200 ? `${plain.slice(0, 199).trimEnd()}…` : plain;
}

/**
 * GP-231: who a project email thread is with. "supplier" when any email in it was a supplier order (sent from Order
 * materials, `source.id` materials_order, or marked `metadata.audience` supplier), so the supplier's replies in the
 * thread count too; "customer" when someone on it is one of the project's contacts; otherwise "other". A work order
 * sent to the people doing the job (`metadata.audience` crew, GP-399) is "other" too: there is no crew contact type.
 */
export function emailThreadAudience(messages: Json[], participants: unknown, contacts: Json[]): "customer" | "supplier" | "other" {
  if (messages.some((message) => cleanText(asObject(message.source).id) === "materials_order" || cleanText(asObject(message.metadata).audience) === "supplier")) return "supplier";
  if (messages.some((message) => cleanText(asObject(message.metadata).audience) === "crew")) return "other";
  const people = asArray(participants).map(asObject).filter((participant) => cleanText(participant.type) !== "internal" && cleanText(participant.type) !== "bcc");
  const addresses = new Set(contacts.map((contact) => normalizeEmailAddress(contact.email)).filter(Boolean));
  return people.some((participant) => cleanText(participant.contact_id) || addresses.has(normalizeEmailAddress(participant.address))) ? "customer" : "other";
}

export async function projectEmailThreads(orgId: string, projectId: string, userId = "") {
  const conversations = (await listConversationRecords(orgId, { project_id: projectId, limit: 250 }))
    .filter((conversation) => ["email", "omnichannel"].includes(cleanText(conversation.channel_strategy)));
  const contacts = conversations.length ? (await projectPrimaryContact(orgId, projectId).catch(() => null))?.contacts || [] : [];
  return (await Promise.all(conversations.map(async (conversation) => {
    const messages = (await listMessageRecords(orgId, { conversation_id: cleanText(conversation.id), channel: "email", limit: 500 }));
    if (!messages.length) return null;
    const inbound = messages.find((message) => cleanText(message.direction) === "inbound");
    return {
      id: conversation.id,
      subject: cleanText(conversation.subject) || cleanText(messages[messages.length - 1]?.subject) || "(no subject)",
      status: conversation.status,
      participants: conversation.participants,
      audience: emailThreadAudience(messages, conversation.participants, contacts),
      message_count: messages.length,
      last_message: commsMessageView(messages[0]!),
      last_message_at: conversation.last_message_at || messages[0]?.created_at,
      // FM-591: what a Gmail-style list tile shows: the opening words of the newest email, whether any email
      // carries files, and whether this person has opened the thread since its last inbound email.
      snippet: emailSnippet(messages[0]!.text_body),
      has_attachments: messages.some((message) => {
        const metadata = asObject(message.metadata);
        return asArray(metadata.email_attachments).length > 0 || asArray(asObject(metadata.email).attachments).length > 0;
      }),
      unread_count: (await unreadSince(orgId, userId, "conversation", cleanText(conversation.id), cleanText(inbound?.created_at))) ? 1 : 0
    };
  }))).filter(Boolean);
}

export async function projectEmailThreadDetail(orgId: string, projectId: string, conversationId: string) {
  const conversation = (await readConversationRecord(orgId, conversationId));
  if (cleanText(conversation.project_id) && cleanText(conversation.project_id) !== projectId) {
    throw badRequest("conversation_project_mismatch", "This conversation belongs to a different project.");
  }
  const messages = (await listMessageRecords(orgId, { conversation_id: conversationId, limit: 500 }))
    .filter((message) => cleanText(message.channel) === "email")
    .map(commsMessageView)
    .reverse();
  return {
    ...conversation,
    subject: cleanText(conversation.subject) || cleanText(messages[0]?.subject) || "(no subject)",
    pending_draft: await pendingDraft(orgId, conversationId, messages),
    messages
  };
}

export async function sendProjectEmail(
  orgId: string,
  branchId: string,
  projectId: string,
  // Attachments are bytes: a server caller's own file (a purchase order's PDF) or the sender's uploads, read by the route (email-attachments.ts).
  // GP-27: a sent document's email says what it is (`purpose`, `tags`) like the company's other transactional mail.
  input: { to?: string | string[]; cc?: string[]; bcc?: string[]; subject: string; text: string; html?: string; conversation_id?: string; source?: Json; metadata?: Json; idempotency_key?: string; purpose?: "customer_care" | "transactional" | "marketing"; tags?: string[]; attachments?: Array<{ name: string; content_type: string; content: Uint8Array | string }> },
  ctx?: Partial<PlatformAuthContext>
) {
  const contact = await projectPrimaryContact(orgId, projectId);
  const inbox = await ensureOrgEmailInbox(orgId, branchId);
  let conversationId = cleanText(input.conversation_id);
  let recipients: ProjectRecipient[] = [];
  if (conversationId) {
    const conversation = (await readConversationRecord(orgId, conversationId));
    if (cleanText(conversation.project_id) && cleanText(conversation.project_id) !== projectId) {
      throw badRequest("conversation_project_mismatch", "This conversation belongs to a different project.");
    }
    const supplied = input.to !== undefined || input.cc !== undefined || input.bcc !== undefined;
    if (supplied) {
      recipients = normalizeEmailRecipientLists(input, contact.email).map((recipient) => {
        const match = projectContactForAddress(contact.contacts, "email", recipient.address);
        return { ...recipient, name: cleanText(match.name), contact_id: cleanText(match.id || match.contact_id) };
      });
    } else {
      recipients = asArray(conversation.participants).map(asObject)
        .filter((participant) => cleanText(participant.address) !== cleanText(inbox.address) && cleanText(participant.type) !== "internal" && cleanText(participant.type) !== "bcc")
        .map((participant) => ({
          address: normalizeEmailAddress(participant.address),
          name: cleanText(participant.name),
          contact_id: cleanText(participant.contact_id),
          type: (cleanText(participant.type) === "cc" ? "cc" : "to") as "to" | "cc"
        }))
        .filter((recipient) => recipient.address);
      if (!recipients.length) {
        recipients = normalizeEmailRecipientLists({}, contact.email);
      }
    }
  } else {
    recipients = normalizeEmailRecipientLists(input, contact.email).map((recipient) => {
      const match = projectContactForAddress(contact.contacts, "email", recipient.address);
      return { ...recipient, name: cleanText(match.name), contact_id: cleanText(match.id || match.contact_id) };
    });
    // A newly composed email is a new thread even when it has the same
    // recipients as an earlier conversation. Explicit replies supply a
    // conversation_id above and continue the existing thread.
    const conversation = (await createProjectRecipientsConversation(
      orgId,
      branchId,
      projectId,
      "email",
      recipients,
      cleanText(inbox.address),
      input.subject,
      false
    ));
    conversationId = cleanText(conversation.id);
  }
  const threading = (await conversationThreadingHeaders(orgId, conversationId));
  const contactIds = recipients.map((recipient) => cleanText(recipient.contact_id)).filter(Boolean);
  return await sendEngineEmail(orgId, {
    branch_id: branchId,
    conversation_id: conversationId,
    recipients,
    subject: input.subject,
    text: input.text,
    html: input.html,
    ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    ...(input.purpose ? { purpose: input.purpose } : {}),
    ...(input.tags?.length ? { tags: input.tags } : {}),
    context: { project_id: projectId, ...(contactIds.length === 1 ? { contact_id: contactIds[0] } : {}) },
    source: input.source,
    ...(input.metadata ? { metadata: input.metadata } : {}),
    idempotency_key: input.idempotency_key,
    in_reply_to: threading.in_reply_to || undefined,
    references: threading.references.length ? threading.references : undefined
  }, ctx);
}

// ---------------------------------------------------------------------------
// SMS conversations
// ---------------------------------------------------------------------------

export async function projectSmsConversation(orgId: string, _branchId: string, projectId: string, conversationId = "") {
  const contact = await projectPrimaryContact(orgId, projectId).catch(() => null);
  const conversations = (await Promise.all((await listConversationRecords(orgId, { project_id: projectId, limit: 250 }))
    .filter((conversation) => cleanText(conversation.channel_strategy) === "sms")
    .map(async (conversation) => {
      const messages = (await listMessageRecords(orgId, { conversation_id: cleanText(conversation.id), channel: "sms", limit: 500 }));
      const participants = asArray(conversation.participants).map(asObject).filter((participant) => cleanText(participant.address));
      return {
        id: conversation.id,
        status: conversation.status,
        sms_status: await smsStatus(orgId, conversationNumbers(conversation)),
        participants,
        message_count: messages.length,
        last_message: messages.length ? commsMessageView(messages[0]!) : null,
        last_message_at: conversation.last_message_at || messages[0]?.created_at,
        messages: messages.map(commsMessageView).reverse()
      };
    })));
  const conversation = conversations.find((item) => cleanText(item.id) === cleanText(conversationId))
    || conversations.find((item) => item.participants.some((participant) => cleanText(participant.address) === (contact?.phone || "")))
    || conversations[0]
    || null;
  return {
    conversation: conversation || null,
    contact_phone: contact?.phone || "",
    // Who the next text goes to: the open conversation's people, or the contact when there is none yet.
    sms_status: conversation?.sms_status || await smsStatus(orgId, contact?.phone ? [contact.phone] : []),
    contact_name: contact?.name || "",
    contacts: contact ? contact.contacts.map(projectRecipientView) : [],
    conversations,
    messages: conversation?.messages || []
  };
}

export async function sendProjectSms(
  orgId: string,
  branchId: string,
  projectId: string,
  input: { to?: string | string[]; text: string; conversation_id?: string; business_number?: string; source?: Json; idempotency_key?: string; audio_note?: Json; image?: { media_id: string } },
  ctx?: Partial<PlatformAuthContext>
) {
  const contact = await projectPrimaryContact(orgId, projectId);
  let recipientAddresses: string[] = [];
  let conversation: Json;
  if (cleanText(input.conversation_id) && input.to === undefined) {
    conversation = (await readConversationRecord(orgId, cleanText(input.conversation_id)));
    if (cleanText(conversation.project_id) && cleanText(conversation.project_id) !== projectId) {
      throw badRequest("conversation_project_mismatch", "This conversation belongs to a different project.");
    }
    recipientAddresses = asArray(conversation.participants).map(asObject).filter(participant=>cleanText(participant.type)!=='internal').map(participant=>cleanText(participant.address)).filter(Boolean);
  } else {
    recipientAddresses = normalizeSmsRecipients(input.to, contact.phone);
    const projectRecipients = recipientAddresses.map((address) => {
      const match = projectContactForAddress(contact.contacts, "sms", address);
      return { address, name: cleanText(match.name), contact_id: cleanText(match.id || match.contact_id) };
    });
    conversation = (await createProjectRecipientsConversation(orgId, branchId, projectId, "sms", projectRecipients));
  }
  if (!recipientAddresses.length) throw badRequest("recipient_phone_missing", "Add at least one phone number to text.");
  const recipients = recipientAddresses.map((address) => {
    const match = projectContactForAddress(contact.contacts, "sms", address);
    return { address, name: cleanText(match.name), ...(cleanText(match.id || match.contact_id) ? { contact_id: cleanText(match.id || match.contact_id) } : {}) };
  });
  const contactIds = recipients.map((recipient) => cleanText(recipient.contact_id)).filter(Boolean);
  const identity=input.business_number?(await listSenderIdentities(orgId,branchId,'sms')).find(sender=>sender.address===input.business_number&&sender.status==='active'):null;
  if(input.business_number&&!identity)throw badRequest('sms_sender_unavailable','This line is not ready to send text messages.');
  const image=input.image?.media_id ? await validateSmsImage(orgId,input.image.media_id,cleanText(ctx?.userId)) : null;
  return await sendCommunication(orgId, {
    branch_id: branchId,
    conversation_id: cleanText(conversation.id),
    channel: "sms",
    ...(identity?{sender:{identity_id:identity.id}}:{}),
    purpose: "customer_care",
    recipients,
    content: { text: input.text },
    context: { project_id: projectId, ...(contactIds.length === 1 ? { contact_id: contactIds[0] } : {}) },
    source: input.source as never,
    metadata: { ...(cleanText(asObject(input.audio_note).media_id) ? { audio_note: asObject(input.audio_note) } : {}), ...(image ? { sms_image: image } : {}) },
    idempotency_key: input.idempotency_key
  } as never, ctx);
}

/**
 * A new text or email that is not about a project (GP-745): the Communications tab's Send. It is its own conversation,
 * a text to the same people continuing the one they already have, and the customer's answer threads back onto it.
 */
export async function sendDirectMessage(
  orgId: string,
  branchId: string,
  input: { channel: "email" | "sms"; to: string[]; cc?: string[]; bcc?: string[]; names?: Json; subject?: string; text: string; html?: string; conversation_id?: string; business_number?: string;
    attachments?: Array<{ name: string; content_type: string; content: Uint8Array | string }>; metadata?: Json; audio_note?: Json; image?: { media_id: string }; idempotency_key?: string },
  ctx: PlatformAuthContext
) {
  const known = asObject(input.names);
  const person = (address: string) => { const match = asObject(known[address]); return { address, name: cleanText(match.name), ...(cleanText(match.contact_id) ? { contact_id: cleanText(match.contact_id) } : {}) }; };
  const email = input.channel === "email";
  const existing = input.conversation_id ? await readConversationRecord(orgId, input.conversation_id) : null;
  const recipients: ProjectRecipient[] = existing && !input.to.length
    ? asArray(existing.participants).map(asObject).filter((participant) => cleanText(participant.address) && !["internal", "bcc"].includes(cleanText(participant.type)))
        .map((participant) => ({ address: cleanText(participant.address), name: cleanText(participant.name), ...(email ? { type: (cleanText(participant.type) === "cc" ? "cc" : "to") as "to" | "cc" } : {}) }))
    : email
      ? normalizeEmailRecipientLists({ to: input.to, cc: input.cc, bcc: input.bcc }, "").map((recipient) => ({ ...person(recipient.address), ...recipient }))
      : normalizeSmsRecipients(input.to, "").map(person);
  if (!recipients.length) throw badRequest("recipient_missing", email ? "Add at least one email address." : "Add at least one phone number to text.");
  const local = email ? cleanText((await ensureOrgEmailInbox(orgId, branchId)).address) : "";
  const recipientKey = recipients.map((recipient) => recipient.address).sort().join("|");
  const conversation = existing
    || (email ? null : (await listConversationRecords(orgId, { limit: 250 })).find((entry) => cleanText(entry.channel_strategy) === "sms" && !cleanText(entry.project_id)
      && cleanText(entry.status) !== "archived" && cleanText(entry.branch_id || "default") === branchId && !asObject(entry.metadata).sms_group && sameAddressSet(conversationParticipantAddresses(entry), recipients.map((recipient) => recipient.address))))
    || await createConversationRecord({
      organization_id: orgId, branch_id: branchId, channel_strategy: input.channel, subject: cleanText(input.subject),
      participants: [...recipients.map((recipient) => ({ ...recipient, type: recipient.type || "to" })), ...(local ? [{ address: local, type: "internal" }] : [])],
      context: {}, metadata: { source: "comms", recipient_key: recipientKey }
    });
  const conversation_id = cleanText(conversation.id);
  if (email) {
    const threading = await conversationThreadingHeaders(orgId, conversation_id);
    return await sendEngineEmail(orgId, {
      branch_id: branchId, conversation_id, recipients, subject: cleanText(input.subject), text: input.text, html: input.html,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}), ...(input.metadata ? { metadata: input.metadata } : {}),
      context: {}, source: { type: "user", user_id: ctx.userId }, idempotency_key: input.idempotency_key,
      in_reply_to: threading.in_reply_to || undefined, references: threading.references.length ? threading.references : undefined
    }, ctx);
  }
  const identity = input.business_number ? (await listSenderIdentities(orgId, branchId, "sms")).find((sender) => sender.address === input.business_number && sender.status === "active") : null;
  if (input.business_number && !identity) throw badRequest("sms_sender_unavailable", "This line is not ready to send text messages.");
  const image = input.image?.media_id ? await validateSmsImage(orgId, input.image.media_id, ctx.userId) : null;
  return await sendCommunication(orgId, {
    branch_id: branchId, conversation_id, channel: "sms", purpose: "customer_care", recipients, ...(identity ? { sender: { identity_id: identity.id } } : {}),
    content: { text: input.text }, context: {}, source: { type: "user", user_id: ctx.userId },
    metadata: { ...(cleanText(asObject(input.audio_note).media_id) ? { audio_note: asObject(input.audio_note) } : {}), ...(image ? { sms_image: image } : {}) },
    idempotency_key: input.idempotency_key
  } as never, ctx);
}

// ---------------------------------------------------------------------------
// Portal chat
// ---------------------------------------------------------------------------

export async function projectChatConversations(orgId: string, projectId: string) {
  const conversations = (await listConversationRecords(orgId, { project_id: projectId, limit: 250 }))
    .filter((conversation) => cleanText(conversation.channel_strategy) === "webchat");
  return (await Promise.all(conversations.map(async (conversation) => {
    const messages = (await listMessageRecords(orgId, { conversation_id: cleanText(conversation.id), limit: 500 }));
    return {
      id: conversation.id,
      status: conversation.status,
      participants: conversation.participants,
      message_count: messages.length,
      last_message: messages.length ? commsMessageView(messages[0]!) : null,
      last_message_at: conversation.last_message_at,
      messages: messages.map(commsMessageView).reverse()
    };
  })));
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export async function searchComms(orgId: string, query: string, options: { project_id?: string; channel?: string; limit?: number;branch_id?:string } & ReadableOptions = {}) {
  const messages=(await searchCommunicationMessages(orgId, query, options)).map((hit) => ({
    ...commsMessageView({
      ...hit.message,
      metadata: JSON.parse(String(hit.message.metadata_json || "{}")),
      sender: JSON.parse(String(hit.message.sender_json || "{}")),
      recipients: JSON.parse(String(hit.message.recipients_json || "[]")),
      context: JSON.parse(String(hit.message.context_json || "{}")),
      source: JSON.parse(String(hit.message.source_json || "{}")),
      tags: JSON.parse(String(hit.message.tags_json || "[]")),
      subject: hit.message.subject,
      text_body: hit.message.text_body,
      html_body: ""
    }),
    snippet: hit.snippet
  }));
  const calls=!options.channel||options.channel==='call'?(await callActivityRows(orgId,{...options,query})).map(call=>({...call,snippet:call.text})):[];
  return [...messages,...calls].filter(readable(options)).sort((a,b)=>cleanText(b.created_at).localeCompare(cleanText(a.created_at))).slice(0,options.limit||100);
}

// ---------------------------------------------------------------------------
// Inbound simulation (test mode)
// ---------------------------------------------------------------------------

/**
 * Simulate an inbound customer message for a project. Email rides the real
 * inbound pipeline (routing, threading, matching, notifications); SMS mirrors
 * the Telnyx webhook's record shape and then runs the same notification hook.
 */
export async function simulateProjectInbound(
  orgId: string,
  branchId: string,
  projectId: string,
  input: { channel: "email" | "sms"; text: string; subject?: string },
  ctx?: Partial<PlatformAuthContext>
) {
  const contact = await projectPrimaryContact(orgId, projectId);
  if (input.channel === "email") {
    const fromAddress = contact.email;
    if (!fromAddress) throw badRequest("contact_email_missing", "This project's contact has no email address to simulate from.");
    const inbox = await ensureOrgEmailInbox(orgId, branchId);
    const result = await processInboundEmail({
      provider: "simulation",
      provider_event_id: `sim_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      from: { address: fromAddress, name: contact.name },
      to: [{ address: cleanText(inbox.address) }],
      subject: cleanText(input.subject) || "Re: your message",
      text: input.text,
      metadata: { simulated: true }
    });
    return { message: commsMessageView(result.message), created: result.created };
  }

  const fromPhone = contact.phone;
  if (!fromPhone) throw badRequest("contact_phone_missing", "This project's contact has no phone number to simulate from.");
  const conversation = await ensureProjectChannelConversation(orgId, branchId, projectId, "sms", {
    address: fromPhone,
    name: contact.name,
    contact_id: contact.contact_id
  }, "");
  const now = new Date().toISOString(), keyword = inboundSmsKeyword(input.text);
  await applyInboundKeyword({ organization_id: orgId, phone_number: fromPhone, keyword, text: input.text, event_id: randomUUID(), occurred_at: now, provider: "simulation" });
  const created = (await createMessageRecord({
    organization_id: orgId,
    branch_id: branchId,
    conversation_id: cleanText(conversation.id),
    direction: "inbound",
    channel: "sms",
    purpose: "customer_care",
    status: "delivered",
    text_body: input.text,
    sender: { address: fromPhone, name: contact.name, ...(contact.contact_id ? { contact_id: contact.contact_id } : {}) },
    recipients: [{ address: "+15555550100", type: "to" }],
    context: { project_id: projectId, ...(contact.contact_id ? { contact_id: contact.contact_id } : {}) },
    source: { type: "webhook", id: "simulation" },
    metadata: { transport_mode: "capture", simulated: true, keyword },
    delivered_at: now,
    created_by_user_id: cleanText(ctx?.userId)
  }));
  const messageId = cleanText(created.message.id);
  (await createCommunicationEvent({
    organization_id: orgId,
    message_id: messageId,
    type: "message.received",
    provider: "simulation",
    occurred_at: now,
    payload: { simulated: true }
  }));
  (await updateMessageRecord(orgId, messageId, { status: "delivered", delivered_at: now }));
  (await touchConversationForMessage(orgId, cleanText(conversation.id), now));
  const received = (await readMessageRecord(orgId, messageId));
  await publishWorkCommunicationEvent("communication.received", received, { status: "delivered" });
  const { onInboundCommunication } = await import("./notifications.js");
  await onInboundCommunication(orgId, messageId);
  return { message: commsMessageView((await readMessageRecord(orgId, messageId))), created: true };
}

// ---------------------------------------------------------------------------
// AI draft dispatch (approve a drafted auto-reply)
// ---------------------------------------------------------------------------

export async function dispatchAutoReplyDraft(
  orgId: string,
  branchId: string,
  projectId: string,
  autoReplyId: string,
  ctx?: Partial<PlatformAuthContext>
) {
  const { readAutoReplyRecord, updateAutoReplyRecord } = await import("./storage.js");
  const record = (await readAutoReplyRecord(orgId, autoReplyId));
  if (cleanText(record.project_id) !== projectId) throw badRequest("auto_reply_project_mismatch", "This draft belongs to a different project.");
  if (cleanText(record.status) !== "draft") throw badRequest("auto_reply_not_draft", "Only drafts can be sent.");
  const content = asObject(record.content);
  const text = String(content.text || "");
  if (!text.trim()) throw badRequest("auto_reply_empty", "This draft has no content.");
  const sent = cleanText(record.channel) === "sms"
    ? await sendProjectSms(orgId, branchId, projectId, { text, conversation_id: cleanText(record.conversation_id) || undefined, source: { type: "user", id: "comms_agent_draft" } }, ctx)
    : await sendProjectEmail(orgId, branchId, projectId, {
      subject: cleanText(content.subject) || "Re: your message",
      text,
      conversation_id: cleanText(record.conversation_id) || undefined,
      source: { type: "user", id: "comms_agent_draft" }
    }, ctx);
  return (await updateAutoReplyRecord(orgId, autoReplyId, {
    status: "sent",
    outbound_message_id: cleanText(asObject(sent.message).id)
  }));
}

export async function dismissAutoReplyDraft(orgId: string, projectId: string, autoReplyId: string) {
  const { readAutoReplyRecord, updateAutoReplyRecord } = await import("./storage.js");
  const record = (await readAutoReplyRecord(orgId, autoReplyId));
  if (cleanText(record.project_id) !== projectId) throw badRequest("auto_reply_project_mismatch", "This draft belongs to a different project.");
  return (await updateAutoReplyRecord(orgId, autoReplyId, { status: "dismissed" }));
}

export { matchProjectContact };
