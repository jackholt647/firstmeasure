// The assistant's hands in Communications (GP-748, docs/architecture/global-assistant.md, "Communications"): it writes a
// draft into the reply box on the person's screen, and it opens their calling panel. It sends nothing and dials nothing
// here; the person presses Send or Call. Like platform_navigate, a tool checks what it can on the server and adds a
// render; the page acts on it as the reply arrives (libraries/platform-assistant/comms-renders.js), says under the reply
// when it could not, and tells the next turn how it went (ui_context.comms_draft, ui_context.comms_call).
// Everything that changes a record is a published action instead (agent-publication.ts).

import { can, type PlatformAuthContext } from "../platform/auth.js";
import { PlatformError } from "../platform/errors.js";
import { canUseScopedPermission } from "../workforce/department-access.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, toolError, type JsonObject } from "../agents/util.js";
import { COMMS_WRITE_PERMISSION } from "../platform/publication/permission-bundles.js";

const SEND_PERMISSION = "send_comms|send_communications|manage_projects|manage_company_settings";
const LIMITS = { sms: 1600, email: 100_000, webchat: 8000 } as const;
type Channel = keyof typeof LIMITS;
const channelOf = (value: unknown): Channel | "" => { const channel = cleanText(value).toLowerCase(); return channel === "text" ? "sms" : channel === "chat" || channel === "live_chat" ? "webchat" : channel in LIMITS ? channel as Channel : ""; };
const NEEDS_SCREEN = "This needs a person looking at the screen.";

/** One of a kind per reply: a second draft in the same reply takes the first one's place. */
function addRender(run: AgentRun, render: JsonObject & { type: string }) {
  const at = run.renders.findIndex(entry => entry.type === render.type);
  const placed = { id: `${render.type}_${run.renders.length + 1}`, ...render };
  if (at >= 0) run.renders.splice(at, 1, placed); else run.renders.push(placed);
}
/** A refusal the domain gives (another branch, not found, do not call) is an answer for the model, not a crash. */
async function told<T>(work: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
  try { return await work(); } catch (error) { if (error instanceof PlatformError && error.statusCode < 500) return toolError(error.message); throw error; }
}

/** The project's first contact with an address of this kind, for a new message or a call that names only the project. */
async function projectPerson(ctx: PlatformAuthContext, projectId: string, contactId: string, kind: "phone" | "email") {
  const project = await (await import("./calls/service.js")).projectContext(ctx, projectId);
  const contacts = asArray(project?.contacts).map(asObject).map(contact => ({ contact_id: cleanText(contact.id || contact.contact_id), name: cleanText(contact.name), primary: contact.primary === true, phone: cleanText(contact.phone || contact.phone_number || contact.mobile), email: cleanText(contact.email) }));
  const pool = contactId ? contacts.filter(contact => contact.contact_id === contactId) : contacts;
  return pool.find(contact => contact.primary && contact[kind]) || pool.find(contact => contact[kind]) || pool[0] || null;
}
async function personFor(ctx: PlatformAuthContext, projectId: string, contactId: string, kind: "phone" | "email") {
  const found = projectId ? await projectPerson(ctx, projectId, contactId, kind) : null;
  if (found?.[kind] || !contactId) return found;
  return { ...(await (await import("./calls/log.js")).reachContact(ctx, contactId)), primary: false };
}

/** The conversation a draft is for, read as the inbox reads it: its branch and project are checked. */
async function draftConversation(ctx: PlatformAuthContext, conversationId: string) {
  const [{ readConversationRecord }, service] = await Promise.all([import("../messaging/communications_storage.js"), import("./calls/service.js")]);
  const conversation = asObject(await readConversationRecord(ctx.orgId, conversationId));
  if (!service.manageCalls(ctx) && cleanText(conversation.branch_id || "default") !== (ctx.branchId || "default")) throw new PlatformError("conversation_branch_forbidden", 403, "This conversation belongs to another branch.");
  const projectId = cleanText(conversation.project_id);
  await service.projectContext(ctx, projectId);
  let channel = channelOf(conversation.channel_strategy);
  if (!channel) channel = channelOf(asObject((await (await import("../messaging/communications_storage.js")).listMessageRecords(ctx.orgId, { conversation_id: conversationId, limit: 1 }))[0]).channel);
  return { channel, project_id: projectId };
}

async function mayWrite(ctx: PlatformAuthContext, channel: Channel) {
  if (channel === "webchat") return canUseScopedPermission(ctx, "send_live_chat") && await can(ctx, "apps.live_chat");
  return canUseScopedPermission(ctx, SEND_PERMISSION) && await can(ctx, channel === "sms" ? "comms.sms" : "comms.email");
}

const string = { type: "string" };
export const commsTools: AgentTool[] = [{
  name: "comms_write_in_reply_box",
  description: "Put a message you wrote into the reply box on the person's screen, for them to change and send themselves. Only when they asked you to write, draft or reword one; never offer wording nobody asked for. For a reply give conversation_id (the one on the screen is in ui_context.detail, others come from comms.inbox.list or chat.inbox): it opens first when it is not the one open. For a new message give channel and who it is to: to (a phone number or email address), or project_id or contact_id. Nothing is sent.",
  parameters: {
    type: "object",
    properties: {
      text: { ...string, description: "The message exactly as it should read, without a placeholder and without anything you do not know to be true." },
      subject: { ...string, description: "Email only." },
      conversation_id: string,
      channel: { type: "string", enum: ["sms", "email", "webchat"], description: "Needed for a new message; a reply uses its conversation's." },
      to: string, project_id: string, contact_id: string
    },
    required: ["text"], additionalProperties: false
  },
  gate: run => run.ctx ? true : NEEDS_SCREEN,
  execute: (run, args) => told(async () => {
    const ctx = run.ctx as PlatformAuthContext, text = String(args.text ?? "").trim(), subject = cleanText(args.subject).slice(0, 998);
    if (!text) return toolError("Write the message in text.");
    const conversationId = cleanText(args.conversation_id);
    let draft: JsonObject, channel: Channel | "", to = "";
    if (conversationId) {
      const conversation = await draftConversation(ctx, conversationId);
      channel = conversation.channel || channelOf(args.channel);
      draft = { conversation_id: conversationId, ...(conversation.project_id ? { project_id: conversation.project_id } : {}) };
    } else {
      channel = channelOf(args.channel);
      if (channel !== "sms" && channel !== "email") return toolError("A new message is a text or an email: give channel sms or email. A web chat needs its conversation_id.");
      const projectId = cleanText(args.project_id), contactId = cleanText(args.contact_id), kind = channel === "sms" ? "phone" : "email";
      if (projectId) await (await import("./calls/service.js")).projectContext(ctx, projectId);
      const person = cleanText(args.to) ? null : await personFor(ctx, projectId, contactId, kind);
      to = cleanText(args.to) || cleanText(person?.[kind]);
      if (!to) return toolError(projectId || contactId ? `There is no ${kind === "phone" ? "phone number" : "email address"} on file for them. Ask the person for one.` : "Say who the message is to: to, project_id or contact_id.");
      if (channel === "sms") to = (await import("./calls/settings.js")).normalizePhone(to);
      else if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to)) return toolError("That is not an email address.");
      draft = { to, ...(projectId ? { project_id: projectId } : {}), ...(contactId || person?.contact_id ? { contact_id: contactId || person!.contact_id } : {}) };
    }
    if (!channel) return toolError("That conversation's channel is not known. Give channel.");
    if (!(await mayWrite(ctx, channel))) return toolError(`This person cannot send ${channel === "sms" ? "texts" : channel === "email" ? "emails" : "web chat messages"} here, or it is turned off. Tell them that instead of writing one.`);
    if (text.length > LIMITS[channel]) return toolError(`That is too long: at most ${LIMITS[channel]} characters.`);
    addRender(run, { type: "comms_draft", draft: { ...draft, channel, text, ...(subject && channel === "email" ? { subject } : {}) } });
    return {
      ok: true, status: "will_be_placed", channel, ...(conversationId ? { conversation_id: conversationId } : { to }),
      message: "The page puts it in their reply box as your reply arrives, opening the conversation first if needed. Nothing is sent. Say in a few words that it is in the reply box to check and send; do not repeat the message. If the page could not place it, it says so and shows the text, and the next turn's ui_context.comms_draft is not_placed."
    };
  })
}, {
  name: "comms_open_call",
  description: "Open the calling panel on the person's screen with someone ready to call. It never dials: the person presses Call. Use it when they ask to call someone. Give entry_id for a call from a call list (comms.callList.queue), otherwise project_id, contact_id or customer_number.",
  parameters: {
    type: "object",
    properties: { entry_id: string, project_id: string, contact_id: string, customer_number: string, customer_name: string, purpose: { ...string, description: "What the call is about, a few words." } },
    additionalProperties: false
  },
  gate: run => run.ctx ? true : NEEDS_SCREEN,
  execute: (run, args) => told(async () => {
    const ctx = run.ctx as PlatformAuthContext;
    if (!canUseScopedPermission(ctx, COMMS_WRITE_PERMISSION) || !(await can(ctx, "apps.comms"))) return toolError("This person cannot make calls here. Tell them that.");
    const service = await import("./calls/service.js");
    const call: JsonObject = { project_id: cleanText(args.project_id), contact_id: cleanText(args.contact_id), customer_number: cleanText(args.customer_number), customer_name: cleanText(args.customer_name), purpose: cleanText(args.purpose).slice(0, 500) };
    if (cleanText(args.entry_id)) {
      const { entry } = await service.readEntry(ctx, cleanText(args.entry_id));
      if (entry.blocked_reason && !["Not due yet", "Missing phone number", "Invalid phone number"].includes(entry.blocked_reason)) return toolError(`${entry.blocked_reason}. Do not open this call.`);
      Object.assign(call, { entry_id: entry.id, project_id: entry.project_id, contact_id: cleanText(entry.contact_id), customer_number: cleanText(call.customer_number) || entry.phone, customer_name: entry.name, purpose: call.purpose || cleanText(entry.title) });
    } else {
      if (call.project_id) await service.projectContext(ctx, cleanText(call.project_id));
      if (!call.customer_number) {
        const person = await personFor(ctx, cleanText(call.project_id), cleanText(call.contact_id), "phone");
        Object.assign(call, { customer_number: cleanText(person?.phone), customer_name: call.customer_name || cleanText(person?.name), contact_id: call.contact_id || cleanText(person?.contact_id) });
      }
    }
    if (!call.customer_number) return toolError("There is no phone number to call. Ask the person for one.");
    call.customer_number = (await import("./calls/settings.js")).normalizePhone(call.customer_number);
    if (await (await import("./calls/storage.js")).resource(ctx.orgId, "suppression", cleanText(call.customer_number))) return toolError("This number asked not to be called. Tell the person; do not open the call.");
    addRender(run, { type: "comms_call_open", call: Object.fromEntries(Object.entries(call).filter(([, value]) => value)) });
    return {
      ok: true, status: "will_open", customer_name: call.customer_name, customer_number: call.customer_number,
      message: "The calling panel opens with them as your reply arrives. You have not called anyone: say it is ready and that they press Call. If it could not open, the next turn's ui_context.comms_call is not_opened."
    };
  })
}];

export const commsInstructions = `## Communications
The inbox (emails, texts, calls and web chats), call lists and calls are published operations: search "comms" or "chat". Read before you answer: comms.inbox.list for what is waiting, comms.conversation.read for an email or text thread, chat.conversation.read for a web chat, customer-calls.transcripts for a call, comms.callList.queue for who to call next.
ui_context.detail says what is open in Communications: conversation_id, conversation_channel, conversation_with, conversation_project_id, and whether the reply box has text. "This", "them" and "reply" mean that conversation.
- **Write a message only when the person asked you to write one.** Never volunteer wording, a suggested reply or a list of replies to pick from; say what is waiting and stop there. People's messages are theirs.
- When they ask for a draft, read the conversation first, write it from what is really there (never a price, date or promise nobody gave you; ask if one is needed) and call comms_write_in_reply_box. It goes in their reply box; they send it. If the reply box already has their text, ask before replacing it, unless they asked you to rework that text.
- Send a message yourself (comms.project.sendSms, comms.project.sendEmail, chat.conversation.send) only when they asked you to send it, after showing the exact words and who it goes to and getting an explicit yes.
- To call someone, use comms_open_call: it opens the calling panel and they press Call. You cannot dial. A call they already made on their own phone is comms.call.log; ask how it went if they did not say.
- Assigning, snoozing, resolving or reopening a conversation and changing a call list are ordinary actions: do them when asked, without asking again.
- A conversation may carry pending_draft: a reply the company's automatic drafting made. Say it is waiting for their review; do not send it for them.`;

/** For tests: what the page is asked to do. */
export const commsRenders = (run: Pick<AgentRun, "renders">) => asArray(run.renders).map(asObject).filter(render => ["comms_draft", "comms_call_open"].includes(cleanText(render.type)));
