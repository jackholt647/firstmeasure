import { canUseScopedPermission, type PlatformAuthContext } from "../platform/auth.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { forbidden } from "../platform/errors.js";

const text = (value: unknown) => String(value ?? "").trim();
type ConversationLike = { channel?: unknown; project_id?: unknown };

/**
 * The channels of the inbox this person may read (GP-745): what the organization has on, and for website chat also the
 * chat app's own permission. `webchat_projects_only`: they see chats that belong to a project (the customer portal's),
 * not the website's.
 */
export async function readableChannels(ctx: PlatformAuthContext) {
  const [email, sms, portal, live] = await Promise.all(["comms.email", "comms.sms", "comms.portal_chat", "apps.live_chat"].map((key) => isCapabilityEnabled(ctx.orgId, key)));
  const website = live && canUseScopedPermission(ctx, "view_live_chat");
  const channels = ["call", ...(email ? ["email"] : []), ...(sms ? ["sms"] : []), ...(website || portal ? ["webchat"] : [])];
  return { channels, webchat_projects_only: !website };
}

/** A website chat is read by someone with the chat permission, whichever route asks. */
export async function assertCanReadConversation(ctx: PlatformAuthContext, conversation: ConversationLike) {
  if (text(conversation.channel) !== "webchat" || text(conversation.project_id)) return;
  if (!canUseScopedPermission(ctx, "view_live_chat")) throw forbidden("live_chat_access_denied", "You do not have access to website chats.");
}

/** Answering a conversation needs its own channel to be on, as a new message in that channel does. */
export async function assertCanReply(ctx: PlatformAuthContext, conversation: ConversationLike) {
  const channel = text(conversation.channel);
  if (channel === "webchat") {
    if (await isCapabilityEnabled(ctx.orgId, "apps.live_chat") && canUseScopedPermission(ctx, "send_live_chat")) return;
    if (text(conversation.project_id) && await isCapabilityEnabled(ctx.orgId, "comms.portal_chat")) return;
    throw forbidden("live_chat_send_denied", "You do not have access to answer this chat.");
  }
  if (!await isCapabilityEnabled(ctx.orgId, channel === "sms" ? "comms.sms" : "comms.email")) throw forbidden("channel_disabled", channel === "sms" ? "Texts are switched off for this organization." : "Email is switched off for this organization.");
}
