// What the assistant (and every other program acting as a person) can do in Communications beyond reading and sending
// (GP-748, docs/architecture/global-assistant.md, "Communications"): keep the inbox in order, run call lists, and log
// a call made on the person's own phone. Each action is an existing writer with its own access checks, run as the
// person: conversation-workflow (calls/workflow.ts), the call lists service (lists.ts) and the call record
// (calls/service.ts). Nothing here sends a message or dials: a draft goes into the person's reply box and a call opens
// their calling panel through the assistant's own tools (comms/assistant.ts).

import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

import { registerAction } from "../platform/publication/actions.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import type { AccessPolicy, Effect, JsonSchema, PublicationContext } from "../platform/publication/contracts.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, forbidden, notFound } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { CALL_DISPOSITIONS } from "../flows/contracts.js";
import { CALL_LIST_PERMISSION, COMMS_WRITE_PERMISSION } from "../platform/publication/permission-bundles.js";
import { listSubjectSchema } from "./list-subject.js";

const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as JsonSchema;
const text = (value: unknown) => String(value ?? "").trim();
const record = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const id = z.string().trim().min(1).max(180);
const optionalId = z.string().trim().max(180).optional();
/** A moment with its offset, so "tomorrow at 9" is one instant whoever reads it. */
const moment = z.string().trim().max(100).refine(value => Number.isFinite(Date.parse(value)), "Give a date and time.");

function person(ctx: PublicationContext): PlatformAuthContext {
  if (!ctx.auth || ctx.auth.orgId !== ctx.organizationId || !ctx.auth.userId) throw forbidden("comms_user_required", "This needs a signed-in person.");
  return ctx.auth;
}
/** The writer checks the record itself (its branch, department and owner), so a department's own rights count here too. */
const policy = (permission: string, capability: string): AccessPolicy => ({ scopes: ["organization"], permissions: [permission], scopedPermissions: true, capabilities: [capability], systemKinds: [], authorize: ctx => { person(ctx); } });

const listOut = z.object({ key: z.string(), title: z.string(), list_kind: z.string(), assigned_user_ids: z.array(z.string()), pending: z.number(), done: z.number() });
const listShape = (value: unknown) => {
  const list = record(value), counts = record(list.counts);
  return { key: text(list.key), title: text(list.title), list_kind: text(list.list_kind) || "call", assigned_user_ids: (Array.isArray(list.assigned_user_ids) ? list.assigned_user_ids : []).map(text), pending: Number(counts.pending || 0), done: Number(counts.done || 0) };
};
const added = z.object({ list: listOut, added: z.number(), existing: z.number(), left_out: z.number() });

type Definition<I extends z.ZodTypeAny> = {
  id: string; description: string; effect?: Effect; domain?: string; permission: string; capability: string;
  input: I; output: z.ZodTypeAny; check?: (input: z.infer<I>) => void;
  execute: (ctx: PlatformAuthContext, input: z.infer<I>, receiptId: string) => Promise<unknown>;
};
/** One action of Communications, run as the signed-in person (settings-publication.ts uses it too). */
export function publishCommsAction<I extends z.ZodTypeAny>(def: Definition<I>) {
  const effect = def.effect || "write";
  registerAction({
    id: def.id, version: "1", implementation: backendImplementationDigest(), domain: def.domain || "comms", description: def.description,
    inputSchema: json(def.input), outputSchema: json(def.output), effect, executionKinds: ["api", "agent"],
    idempotency: effect === "read" ? "none" : "required", policy: policy(def.permission, def.capability),
    validateInput: value => {
      const parsed = def.input.safeParse(value);
      if (!parsed.success) throw badRequest("action_input_invalid", parsed.error.issues[0]?.message || "That request is not valid.", { issues: parsed.error.issues });
      def.check?.(parsed.data);
    },
    execute: async (ctx, _target, value, execution) => def.execute(person(ctx), def.input.parse(value), execution.receiptId)
  });
}

const publish = publishCommsAction;

const conversationInput = z.object({
  conversation_id: id.describe("From comms.inbox.list, comms.inbox.search or the conversation on the screen. For a call: the call's id, with kind call."),
  kind: z.enum(["conversation", "call"]).default("conversation").describe("conversation is an email or text thread; call is a call in the inbox.")
}).strict();
const workflowOut = z.object({ conversation_id: z.string(), status: z.string(), owner_user_id: z.string(), snoozed_until: z.string() });
type WorkflowAction = "assign" | "resolve" | "reopen" | "snooze" | "unsnooze" | "read";

async function changeWorkflow(ctx: PlatformAuthContext, input: { conversation_id: string; kind: "conversation" | "call" }, action: WorkflowAction, change: { owner_user_id?: string; snoozed_until?: string } = {}) {
  const [{ changeConversationWorkflow }, { workflow }] = await Promise.all([import("./calls/workflow.js"), import("./calls/activity.js")]);
  if (input.kind === "conversation") {
    const { readConversationRecord } = await import("../messaging/communications_storage.js");
    if (text(record(await readConversationRecord(ctx.orgId, input.conversation_id)).channel_strategy) === "webchat") throw badRequest("conversation_is_web_chat", "This is a web chat. Use chat.conversation.claim, release or close for it.");
  }
  // The person named a conversation, not a version of it: the change applies to it as it is now. A change made in
  // between is still refused by the writer.
  const { revision } = await workflow(ctx.orgId, input.kind, input.conversation_id);
  const next = await changeConversationWorkflow(ctx, { kind: input.kind, source_id: input.conversation_id, revision: Number(revision) || 0, action, ...change });
  return { conversation_id: input.conversation_id, status: text(next.status) || "open", owner_user_id: text(next.owner_user_id), snoozed_until: text(next.snoozed_until) };
}
const conversation = <I extends z.ZodTypeAny>(name: string, description: string, input: I, execute: (ctx: PlatformAuthContext, input: z.infer<I>) => Promise<unknown>, check?: (input: z.infer<I>) => void) =>
  publish({ id: `comms.conversation.${name}`, description, permission: COMMS_WRITE_PERMISSION, capability: "apps.comms", input, output: workflowOut, execute, ...(check ? { check } : {}) });

async function requireCallList(ctx: PlatformAuthContext, key: string) {
  const list = await (await import("./lists.js")).requireList(ctx, key);
  if (list.list_kind !== "call") throw badRequest("not_a_call_list", "That list is not a call list.");
  return list;
}
const listKey = z.string().trim().min(1).max(120).describe("The list's key, from crm.lists or comms.callList.queue.");
const callList = <I extends z.ZodTypeAny>(name: string, description: string, input: I, output: z.ZodTypeAny, execute: Definition<I>["execute"], extra: Partial<Definition<I>> = {}) =>
  publish({ id: `comms.callList.${name}`, description, permission: CALL_LIST_PERMISSION, capability: "crm.call_lists", input, output, execute, ...extra });

const queueEntry = z.object({
  entry_id: z.string(), name: z.string(), phone: z.string(), title: z.string(), project_id: z.string(), contact_id: z.string(), due_at: z.string(),
  ready: z.boolean(), blocked_reason: z.string(), attempt_count: z.number(), last_attempt_at: z.string(), last_disposition: z.string()
});

let registered = false;
export function registerCommsAgentPublication() {
  if (registered) return; registered = true;

  conversation("assign", "Assign an inbox conversation (email, text or call) to someone. owner_user_id is a user id; use the person's own id for \"assign it to me\". Giving it to someone else needs a communications manager.",
    conversationInput.extend({ owner_user_id: id }), (ctx, input) => changeWorkflow(ctx, input, "assign", { owner_user_id: input.owner_user_id }));
  conversation("unassign", "Take the owner off an inbox conversation, so it is anyone's to answer.", conversationInput, (ctx, input) => changeWorkflow(ctx, input, "assign", { owner_user_id: "" }));
  conversation("resolve", "Mark an inbox conversation done: it leaves the open inbox and comes back by itself when the customer writes again. Nothing is sent.", conversationInput, (ctx, input) => changeWorkflow(ctx, input, "resolve"));
  conversation("reopen", "Put a finished inbox conversation back in the open inbox.", conversationInput, (ctx, input) => changeWorkflow(ctx, input, "reopen"));
  conversation("snooze", "Hide an inbox conversation until a time. It comes back then, or sooner if the customer writes. until is a future ISO date and time with its offset.",
    conversationInput.extend({ until: moment }), (ctx, input) => changeWorkflow(ctx, input, "snooze", { snoozed_until: new Date(input.until).toISOString() }),
    input => { if (Date.parse(input.until) <= Date.now()) throw badRequest("snooze_date_invalid", "Choose a future time."); });
  conversation("unsnooze", "Bring a snoozed inbox conversation back now.", conversationInput, (ctx, input) => changeWorkflow(ctx, input, "unsnooze"));
  conversation("markRead", "Mark an inbox conversation read for this person only.", conversationInput, (ctx, input) => changeWorkflow(ctx, input, "read"));

  publish({
    id: "chat.conversation.read", domain: "chat", effect: "read", permission: "view_live_chat", capability: "apps.live_chat",
    description: "Read one web chat in full: who the visitor is, the page they wrote from, whether it is open and who has it, and its last 100 messages oldest first (internal ones are staff notes the visitor never saw). conversation_id comes from chat.inbox or the web chat on the screen.",
    input: z.object({ conversation_id: id }).strict(),
    output: z.object({ conversation: z.record(z.string(), z.unknown()), state: z.record(z.string(), z.unknown()), visitor: z.record(z.string(), z.unknown()), messages: z.array(z.record(z.string(), z.unknown())), message_count: z.number() }),
    execute: async (ctx, input) => {
      const service = await import("../chat/service.js");
      const detail = await service.teamConversationDetail(ctx.orgId, ctx, await service.loadChatSettings(ctx.orgId, ctx.branchId || "default"), input.conversation_id);
      const visitor = record(detail.visitor), messages = detail.messages.map(message => ({ id: message.id, direction: message.direction, text: message.text, internal: message.internal, sender_name: text(message.sender.name), created_at: message.created_at }));
      return JSON.parse(JSON.stringify({ conversation: detail.conversation, state: detail.state, visitor: { name: visitor.name, email: visitor.email, phone: visitor.phone, contact_id: visitor.contact_id }, messages: messages.slice(-100), message_count: messages.length }));
    }
  });
  publish({
    id: "chat.conversation.close", domain: "chat", permission: "send_live_chat", capability: "apps.live_chat",
    description: "Close a web chat. Nothing is sent to the visitor; the chat stays in the inbox's closed ones.",
    input: z.object({ conversation_id: id }).strict(), output: z.object({ conversation_id: z.string(), closed_at: z.string() }),
    execute: async (ctx, input) => {
      const state = record(await (await import("../chat/service.js")).closeConversation(ctx.orgId, ctx.branchId || "default", input.conversation_id, ctx.userId));
      return { conversation_id: input.conversation_id, closed_at: text(state.closed_at) };
    }
  });

  callList("queue", "The call lists this person works, with who to call in working order: name, phone, why, when it is due, whether it is ready (blocked_reason says why not: no phone number, do not call, not due yet, someone else is on it) and the last try. The first ready entry of a list is who to call next. list_key keeps one list; limit is entries per list (25 by default). Worked entries are in crm.list_entries.",
    z.object({ list_key: listKey.optional(), limit: z.number().int().min(1).max(100).optional() }).strict(),
    z.object({ lists: z.array(z.object({ key: z.string(), title: z.string(), description: z.string(), pending: z.number(), ready: z.number(), entries: z.array(queueEntry) })) }),
    async (ctx, input) => {
      const { queues } = await import("./calls/service.js");
      const columns = (await queues(ctx)).columns.filter(list => !input.list_key || list.key === input.list_key);
      if (input.list_key && !columns.length) throw notFound("list_not_found", "That list is not available.");
      return { lists: columns.map(list => ({
        key: list.key, title: list.title, description: text(list.description), pending: list.tasks.length, ready: list.tasks.filter(task => task.ready).length,
        entries: list.tasks.slice(0, input.limit || 25).map(task => {
          const last = record(task.last_attempt);
          return { entry_id: task.id, name: text(task.name), phone: text(task.phone), title: text(task.title), project_id: text(task.project_id), contact_id: text(task.contact_id), due_at: text(task.due_at),
            ready: task.ready, blocked_reason: text(task.blocked_reason), attempt_count: Number(task.attempt_count || 0), last_attempt_at: text(last.created_at), last_disposition: text(record(last.result).disposition) };
        })
      })) };
    }, { effect: "read" });
  callList("create", "Make a call list, empty or with projects and contacts on it. It is the person's own unless assigned_user_ids, assigned_role_ids or visibility everyone say who works it. People the caller cannot see are left out and counted.",
    z.object({ title: z.string().trim().min(1).max(160), description: z.string().trim().max(1000).optional(), flow_id: z.string().trim().max(160).optional().describe("The call script its calls use."),
      assigned_user_ids: z.array(id).max(200).optional(), assigned_role_ids: z.array(id).max(100).optional(), visibility: z.enum(["me", "everyone"]).optional(), subjects: z.array(listSubjectSchema).max(500).optional() }).strict(),
    added, async (ctx, input, receiptId) => {
      // The key comes from the receipt, so a repeated request finds the list it made.
      const slug = input.title.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "list";
      const made = await (await import("./lists.js")).createList(ctx, { ...input, subjects: input.subjects || [], key: `${slug}_${receiptId.slice(0, 8)}`, list_kind: "call", origin: { kind: "action" } });
      return { ...made, list: listShape(made.list) };
    });
  callList("rename", "Give a call list another name or description. Only whoever made it, or a communications manager.",
    z.object({ list_key: listKey, title: z.string().trim().min(1).max(160).optional(), description: z.string().trim().max(1000).optional() }).strict(), z.object({ list: listOut }),
    async (ctx, input) => { await requireCallList(ctx, input.list_key); return { list: listShape(await (await import("./lists.js")).renameList(ctx, input.list_key, { title: input.title, description: input.description })) }; },
    { check: input => { if (input.title === undefined && input.description === undefined) throw badRequest("list_change_required", "Give the list's new name or description."); } });
  callList("add", "Put projects or contacts on a call list. Someone already on it keeps their one entry; one already worked goes back to waiting unless reopen is false.",
    z.object({ list_key: listKey, subjects: z.array(listSubjectSchema).min(1).max(500), reopen: z.boolean().optional() }).strict(), added,
    async (ctx, input) => {
      await requireCallList(ctx, input.list_key);
      const result = await (await import("./lists.js")).addToList(ctx, input.list_key, { subjects: input.subjects, ...(input.reopen === false ? { reopen: false } : {}) });
      return { ...result, list: listShape(result.list) };
    });
  callList("remove", "Take one waiting entry off a call list. The project or contact itself does not change.",
    z.object({ list_key: listKey, entry_id: id }).strict(), z.object({ removed: z.number() }),
    async (ctx, input) => {
      await requireCallList(ctx, input.list_key);
      const { removed } = await (await import("./lists.js")).removeFromList(ctx, input.list_key, input.entry_id);
      if (!removed) throw notFound("call_list_entry_not_found", "That call is not waiting on this list.");
      return { removed };
    });
  callList("reschedule", "Change when a waiting call on a call list is due. due_at is an ISO date, or a date and time with its offset.",
    z.object({ list_key: listKey, entry_id: id, due_at: moment }).strict(), z.object({ entry_id: z.string(), due_at: z.string() }),
    async (ctx, input) => { await requireCallList(ctx, input.list_key); return (await import("./lists.js")).rescheduleEntry(ctx, input.list_key, input.entry_id, input.due_at); });

  const logInput = z.object({
    direction: z.enum(["outbound", "inbound"]).default("outbound").describe("outbound: they called the customer."),
    customer_number: z.string().trim().max(40).optional().describe("Left out, it is the phone number of the entry, or of the project's contact."),
    customer_name: z.string().trim().max(250).optional(), project_id: optionalId, contact_id: optionalId,
    entry_id: optionalId.describe("The call-list entry this call was for (comms.callList.queue)."),
    outcome: z.enum(CALL_DISPOSITIONS).describe("What happened. do_not_call also stops every later call to this number: only when the customer asked for that."),
    notes: z.string().trim().max(20000).default(""),
    next: z.enum(["none", "complete", "follow_up"]).optional().describe("follow_up makes a to-do to call again at follow_up_at; complete ticks off what the call was for; none leaves it. Default: follow_up with follow_up_at, otherwise none."),
    follow_up_at: moment.optional(), assigned_user_id: optionalId.describe("Who makes the follow-up. Default: the person.")
  }).strict();
  publish({
    id: "comms.call.log", permission: COMMS_WRITE_PERMISSION, capability: "apps.comms", input: logInput,
    description: "Log a call the person already made or took on their own phone, with its outcome and notes. It is saved under their name at the current time; if it happened earlier, say when in the notes. Never for a call that has not happened: this does not dial.",
    output: z.object({ call_id: z.string(), project_id: z.string(), contact_id: z.string(), customer_name: z.string(), customer_number: z.string(), outcome: z.string(), follow_up_at: z.string() }),
    check: input => {
      if (!input.customer_number && !input.project_id && !input.contact_id && !input.entry_id) throw badRequest("call_who_required", "Say who the call was with: a phone number, project, contact or call-list entry.");
      if ((input.next === "follow_up") && !input.follow_up_at) throw badRequest("follow_up_due_required", "Choose when to try again.");
      if (input.follow_up_at && input.next && input.next !== "follow_up") throw badRequest("follow_up_not_wanted", "A follow-up time goes with next: follow_up.");
    },
    execute: async (ctx, input, receiptId) => (await import("./calls/log.js")).logCall(ctx, input, receiptId)
  });
}
