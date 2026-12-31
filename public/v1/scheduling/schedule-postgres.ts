import { queryPostgres } from "../src/database/postgres.js";
import type { JsonObject } from "../platform/storage.js";

/**
 * The projects that may hold work waiting for a date, for `readWaiting` (schedule.ts), which applies the exact rules:
 * those with an undated event (from the schedule event index) or an upcoming one with nobody on it, and those that look
 * sold. The last part looks through the organization's projects (docs/optimization-backlog.md).
 */
export async function readWaitingProjects(orgId: string): Promise<Array<{ id: string; data: JsonObject }>> {
  const sold = "'signed','accepted','approved','contract_signed','sold','won'";
  const result = await queryPostgres<{ id: string; data: JsonObject }>(`SELECT d.id, d.document->'data' AS data FROM platform_documents d
    WHERE d.organization_id = $1 AND d.collection = 'projects' AND (
      d.id IN (SELECT e.document_id FROM platform_schedule_events e WHERE e.organization_id = $1 AND e.collection = 'projects' AND e.start_ms IS NULL)
      OR d.id IN (SELECT e.document_id FROM platform_schedule_events e WHERE e.organization_id = $1 AND e.collection = 'projects' AND e.end_ms > $2
        AND NOT EXISTS (SELECT 1 FROM platform_schedule_event_resources r WHERE r.organization_id = $1 AND r.collection = e.collection AND r.document_id = e.document_id AND r.ordinal = e.ordinal))
      OR COALESCE(d.document->'data'->'work_projection'->'lifecycle'->>'sold_at', d.document->'data'->'lifecycle'->>'sold_at', '') <> ''
      OR lower(COALESCE(d.document->'data'->>'signature_status', '')) IN (${sold}) OR lower(COALESCE(d.document->'data'->>'proposal_signature_status', '')) IN (${sold})
      OR lower(COALESCE(d.document->'data'->>'contract_status', '')) IN (${sold}) OR lower(COALESCE(d.document->'data'->>'acceptance_status', '')) IN (${sold})
      OR d.document->'data' ?| array['proposal','active_proposal','contract','contract_signed','signed_contract','proposal_signed','has_signed_contract','accepted'])
    ORDER BY d.updated_at DESC, d.id`, [orgId, Date.now()]);
  return result.rows.map((row) => ({ id: String(row.id), data: (row.data || {}) as JsonObject }));
}

/** The project an event is stored on, or "" when it is a calendar event or unknown. */
export async function projectOfScheduleEvent(orgId: string, eventId: string) {
  const result = await queryPostgres<{ document_id: string }>("SELECT document_id FROM platform_schedule_events WHERE organization_id = $1 AND collection = 'projects' AND event_id = $2 LIMIT 1", [orgId, eventId]);
  return String(result.rows[0]?.document_id || "");
}
