// The other documents on a project, for a template that prints something from one of them: the title of the latest
// signed contract, the date the first proposal was signed (docs/architecture/document-variables.md).

import { asObject, cleanText, type JsonObject } from "../../agents/util.js";
import { agreementTotalCents, documentSignedAt } from "../account.js";
import { listProjectDocuments } from "../storage.js";

const SIGNED = ["signed", "completed"];

/** The kinds of document a template reads, from its text: only those are loaded. Null when it reads none. */
export function jobDocumentTypes(definitionText: string): string[] | null {
  if (!definitionText.includes("project.job_documents")) return null;
  // Stored inside JSON, where a quote may be escaped.
  const types = [...definitionText.matchAll(/project\.job_documents\s*,\s*\\?['"]type\\?['"]\s*,\s*\\?['"]([a-z0-9_-]+)/gi)].map((match) => match[1]!);
  return [...new Set(types)];
}

/**
 * The latest first. A document already sent keeps reading what was there when it went out: what was made or signed
 * after that is not on it.
 */
export async function jobDocuments(orgId: string, document: JsonObject, definitionText: string): Promise<JsonObject[] | null> {
  const types = jobDocumentTypes(definitionText), projectId = cleanText(document.project_id);
  if (!types) return null;
  if (!projectId) return [];
  const sent = cleanText(asObject(document.delivery).sent_at), wantsTotal = /job_documents[^"]*\.total_cents/.test(definitionText.replace(/\\"/g, "'"));
  const rows = (await listProjectDocuments(orgId, projectId).catch(() => [] as JsonObject[]))
    .filter((entry) => cleanText(entry.id) !== cleanText(document.id) && types.includes(cleanText(entry.document_type)) && !["void", "voided", "archived", "deleted"].includes(cleanText(entry.status)))
    .filter((entry) => !sent || cleanText(entry.created_at) <= sent);
  return (await Promise.all(rows.map(async (entry): Promise<JsonObject> => {
    const signedAt = SIGNED.includes(cleanText(entry.status)) ? documentSignedAt(entry) : "", signed = !!signedAt && (!sent || signedAt <= sent);
    return {
      type: cleanText(entry.document_type), title: cleanText(entry.title), signed, signed_at: signed ? signedAt : "", sent_at: cleanText(asObject(entry.delivery).sent_at), created_at: cleanText(entry.created_at),
      ...(wantsTotal ? { total_cents: await agreementTotalCents(orgId, entry) } : {})
    };
  }))).sort((a, b) => String(b.signed_at || b.created_at).localeCompare(String(a.signed_at || a.created_at)));
}
