import { badRequest, conflict } from "../platform/errors.js";
import { isRevisionConflict, withProjectDocumentLock } from "../platform/project_document_mutation.js";
import { readDocument, upsertDocument, type JsonObject } from "../platform/storage.js";
import { organizationToday } from "../platform/timezone.js";
import { PAYMENT_OBLIGATION_COLLECTION, saveObligation } from "./storage.js";

/** What credits.ts, retainage.ts and bills.ts share: small readers, one change at a time per project, and safe edits of an amount owed. */

export const text = (value: unknown) => String(value ?? "").trim();
export const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const cents = (value: unknown) => { const parsed = Math.round(Number(value)); return Number.isFinite(parsed) ? parsed : 0; };

export function view(document: unknown): JsonObject {
  const source = object(document), data = object(source.data);
  return {
    ...data, id: text(data.id || source.id), revision: Number(source.revision || data.revision || 0),
    created_at: text(data.created_at || source.created_at), updated_at: text(source.updated_at || data.updated_at)
  };
}

/** A calendar day from a date or a time; "" when it is neither. */
export function day(value: unknown) {
  const raw = text(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return Number.isFinite(Date.parse(raw.slice(0, 10))) ? raw.slice(0, 10) : "";
  return raw && Number.isFinite(Date.parse(raw)) ? new Date(raw).toISOString().slice(0, 10) : "";
}

export const openCents = (obligation: JsonObject) => Math.max(0, cents(obligation.amount_cents) - cents(obligation.allocated_cents));

/** Runs one change to a project's money at a time in this process; `changeObligation` keeps several processes apart. */
export function withProjectMoneyLock<T>(orgId: string, projectId: string, work: () => Promise<T>) {
  return withProjectDocumentLock(orgId, `\u0000money:${projectId}`, work);
}

/** Changes a stored record only over the copy the change was made from; when someone saved first, `change` checks it again. */
export async function changeRecord(orgId: string, collection: Parameters<typeof upsertDocument>[1], id: string, metadata: (next: JsonObject) => JsonObject, change: (current: JsonObject) => JsonObject) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const before = view(await readDocument(orgId, collection, id)), { revision: _revision, ...after } = change(before);
    try {
      await upsertDocument(orgId, collection, { id, data: { ...after, updated_at: new Date().toISOString() }, metadata: metadata(after), expected_revision: Number(before.revision) }, { replace: true });
      return { before, after: after as JsonObject };
    } catch (error) { if (!isRevisionConflict(error)) throw error; }
  }
  throw conflict("record_changed", "This changed while it was being saved. Try again.");
}

/**
 * Reads an amount owed, changes it and saves it only if nobody saved it meanwhile; else reads again and repeats.
 * `change` returns null to leave it as it is.
 */
export async function changeObligation(orgId: string, obligationId: string, change: (obligation: JsonObject) => JsonObject | null): Promise<JsonObject> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const document = await readDocument(orgId, PAYMENT_OBLIGATION_COLLECTION, obligationId);
    const current = view(document), next = change(current);
    if (!next) return current;
    try { return await saveObligation(orgId, next, { expected_revision: Number(current.revision) }); }
    catch (error) { if (!isRevisionConflict(error)) throw error; }
  }
  throw conflict("payment_obligation_changed", "This payment changed while it was being saved. Try again.");
}

/** Money already received has a day that has come. */
export async function assertDayCame(orgId: string, value: unknown, what = "payment") {
  if (day(value) > await organizationToday(orgId)) throw badRequest("date_in_future", `The ${what} date has not come yet.`);
}
