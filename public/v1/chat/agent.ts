// Live-chat AI orchestration on the centralized agent framework. The agent
// itself (prompt, tools, settings mapping) is declared in definition.ts;
// this module keeps what is chat-specific: per-conversation turn locking,
// the daily cap → handoff behavior, chat usage accounting and reply dispatch
// through teamSendMessage.

import type { PlatformAuthContext } from "../platform/auth.js";
import { env } from "../src/config/env.js";
import { runAgentOnce } from "../agents/runtime.js";
import { asObject as asJsonObject, cleanText as cleanUtil } from "../agents/util.js";
import {
  aiRequestHandoff,
  chatAiEnabled,
  loadChatSettings,
  teamSendMessage
} from "./service.js";
import {
  countAiEventsSince,
  createAiUsageEvent,
  listMessagesAfter,
  readConversationState,
  type ChatJson
} from "./storage.js";
import { CHAT_AGENT_ID } from "./definition.js";

function cleanText(value: unknown): string {
  return cleanUtil(value);
}

function asObject(value: unknown): ChatJson {
  return asJsonObject(value) as ChatJson;
}

function systemContext(orgId: string): PlatformAuthContext {
  return {
    orgId,
    userId: "",
    role: "system",
    branchId: "default",
    permissions: { "*": true },
    identity: { name: "AI Agent" }
  } as unknown as PlatformAuthContext;
}

async function historyInput(orgId: string, conversationId: string) {
  const messages = (await listMessagesAfter(orgId, conversationId, "", { public_only: true, limit: 60 }));
  return messages.map((message) => {
    const page = asObject(asObject(message.metadata).page_context);
    const visible = Array.isArray(page.visible_text)
      ? page.visible_text.map(cleanText).filter(Boolean).slice(0, 12).join(" | ")
      : "";
    const view = [cleanText(page.tab_label) || cleanText(page.title), visible].filter(Boolean).join(". Visible content: ");
    const content = cleanText(message.text_body);
    return {
      role: message.direction === "inbound" ? "user" : "assistant",
      content: message.direction === "inbound" && view ? `[Customer page context: ${view}]\n${content}` : content
    };
  }).filter((item) => item.content);
}

// --- Turn scheduling -------------------------------------------------------

const turnLocks = new Map<string, Promise<void>>();
const pendingTurns = new Set<string>();

/**
 * Serialize AI turns per conversation. A message arriving mid-turn marks the
 * conversation pending and a follow-up turn runs when the current one ends.
 */
export function scheduleChatAgentTurn(orgId: string, branchId: string, conversationId: string) {
  const key = `${orgId}:${conversationId}`;
  if (turnLocks.has(key)) {
    pendingTurns.add(key);
    return;
  }
  const run = (async () => {
    try {
      await runChatAgentTurn(orgId, branchId, conversationId);
    } catch {
      // Turn failures must never crash the request path.
    } finally {
      turnLocks.delete(key);
      if (pendingTurns.delete(key)) scheduleChatAgentTurn(orgId, branchId, conversationId);
    }
  })();
  turnLocks.set(key, run);
}

export async function runChatAgentTurn(orgId: string, branchId: string, conversationId: string) {
  const settings = await loadChatSettings(orgId, branchId);
  if (!(await chatAiEnabled(orgId, settings))) return null;
  const state = (await readConversationState(orgId, conversationId));
  if (cleanText(state.closed_at) || cleanText(state.ai_status) !== "active") return null;

  const midnight = new Date();
  midnight.setUTCHours(0, 0, 0, 0);
  if (env.chatAiOrganizationDailyLimit > 0 && (await countAiEventsSince(orgId, "agent_turn", midnight.toISOString())) >= env.chatAiOrganizationDailyLimit) {
    await aiRequestHandoff(orgId, branchId, settings, conversationId, "Daily AI limit reached.");
    return null;
  }

  const outcome = await runAgentOnce(CHAT_AGENT_ID, {
    orgId,
    branchId,
    subjectId: conversationId,
    ctx: null,
    skipEnabledCheck: true, // chatAiEnabled (capability + settings) already gated above
    messages: (await historyInput(orgId, conversationId))
  }).catch((error) => null);

  if (!outcome) return null;
  (await createAiUsageEvent({
    organization_id: orgId,
    conversation_id: conversationId,
    kind: "agent_turn",
    model: env.openaiChatAgentModel,
    input_tokens: outcome.inputTokens,
    output_tokens: outcome.outputTokens,
    tool_rounds: outcome.rounds
  }));

  const handedOff = outcome.run.scratch.handedOff === true;
  const replyText = outcome.finalText;
  if (!replyText) {
    if (!handedOff) {
      await aiRequestHandoff(orgId, branchId, settings, conversationId, "The AI agent could not produce a reply.");
    }
    return null;
  }

  const copy = asObject(settings.copy);
  const { message } = await teamSendMessage(orgId, systemContext(orgId), settings, conversationId, {
    message: replyText,
    metadata: { ai: { model: env.openaiChatAgentModel, trace: outcome.run.trace, handed_off: handedOff } }
  }, { kind: "ai_agent", name: cleanText(copy.team_name) || "Assistant" });
  return message;
}
