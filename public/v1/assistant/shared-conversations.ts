// Conversations kept with the thing they set (GP-331, docs/architecture/global-assistant.md, "Conversation scope"). A
// conversation about one record or setting (a document an agentic flow makes, an organization's materials settings) is
// the organization's, not one person's: everyone who may open that thing opens the same thread and its history. Such a
// thread has no owner (created_by_user_id empty), so it is in nobody's list of side chats and readThreadForAgent lets
// anyone in the organization read it by id; the route that hands out its id checks access to the thing it is about,
// and the subject's prompt context checks it again on every turn.
import { createAgentThread } from "../agents/storage.js";
import { asObject, cleanText, type JsonObject } from "../agents/util.js";
import type { SqlStore } from "../platform/sql_store.js";

const AGENT_ID = "assistant";

/**
 * In a transaction: the organization's conversation for `subjectId`. Before GP-331 these were kept per person; the first
 * time someone opens one after that, their own earlier conversation becomes the shared one, so their history stays.
 * Null when there is none yet (make it with createSharedThread).
 */
export async function findSharedThread(database: SqlStore, orgId: string, userId: string, subjectId: string): Promise<JsonObject | null> {
  const shared = await database.prepare("SELECT * FROM agent_threads WHERE agent_id=? AND organization_id=? AND subject_id=? AND COALESCE(created_by_user_id,'')='' ORDER BY created_at LIMIT 1")
    .get(AGENT_ID, orgId, subjectId);
  if (shared) return asObject(shared);
  const own = userId ? await database.prepare("SELECT * FROM agent_threads WHERE agent_id=? AND organization_id=? AND created_by_user_id=? AND subject_id=? ORDER BY created_at LIMIT 1")
    .get(AGENT_ID, orgId, userId, subjectId) : null;
  if (!own) return null;
  await database.prepare("UPDATE agent_threads SET created_by_user_id=NULL WHERE id=?").run(cleanText(asObject(own).id));
  return { ...asObject(own), created_by_user_id: null };
}

/** A new shared conversation (no owner) for `subjectId`. */
export function createSharedThread(input: { orgId: string; branchId?: string; subjectId: string; title: string }) {
  return createAgentThread({ agent_id: AGENT_ID, organization_id: input.orgId, branch_id: input.branchId || "default", subject_id: input.subjectId, title: input.title });
}

/** The transaction lock for a shared conversation: one per organization and subject, whoever opens it. */
export const sharedThreadLock = (orgId: string, subjectId: string) => `shared-thread:${orgId}:${subjectId}`;
