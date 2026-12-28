import { listAutoReplyRecords } from "./storage.js";

type Json = Record<string, unknown>;
const text = (value: unknown) => String(value ?? "").trim();
const record = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};

export type PendingDraft = { id: string; text: string; subject: string; created_at: string };

/**
 * The reply an organization's auto-response (`comms.auto_response`, off by default) drafted for this conversation and
 * nobody has sent or dismissed yet, for its reply box. A draft older than the last reply is left out: somebody
 * already answered. Sending and dismissing are the project's `/auto-replies/:id/send` and `/dismiss` routes.
 */
export async function pendingDraft(orgId: string, conversationId: string, messages: readonly unknown[]): Promise<PendingDraft | null> {
  const [draft] = await listAutoReplyRecords(orgId, { conversation_id: conversationId, status: "draft", limit: 1 });
  const content = record(draft?.content), body = String(content.text ?? "");
  if (!draft || !body.trim()) return null;
  // Those two routes need the project's communications AI; without it there is nothing the person could do with a draft.
  const { isCapabilityEnabled } = await import("../platform/capabilities.js");
  if (!(await isCapabilityEnabled(orgId, "comms.agent"))) return null;
  const answered = messages.some(message => text(record(message).direction) === "outbound" && text(record(message).created_at) > text(draft.created_at));
  return answered ? null : { id: text(draft.id), text: body, subject: text(content.subject), created_at: text(draft.created_at) };
}
