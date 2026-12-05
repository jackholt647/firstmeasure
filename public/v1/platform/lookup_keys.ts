import { createHash } from "node:crypto";

import { previewDocumentToken } from "../documents/preview-links.js";

/**
 * Which stored records can be found without knowing their organization, and by what key
 * (docs/architecture/global-lookups.md). A customer link, a processor webhook and a lead email name a record but
 * not its organization; the storage layer keeps one small row per key (`platform_lookups`) in the same write as the
 * record, so finding it is one indexed read instead of a read of every organization.
 *
 * This file only says which keys a record has. It is pure: storage imports it, so it imports no storage. The keys of a
 * record must depend on nothing but the record (and the platform secret, for preview links).
 *
 * Changing what a record's keys are (a new kind, a new field) needs LOOKUP_VERSION raised: existing rows were written
 * by the old rule, so lookups fall back to the scans until the backfill has run again.
 */
export const LOOKUP_VERSION = 1;

export type LookupKey = { kind: string; key: string };
export type LookupRow = LookupKey & { orgId: string; collection: string; recordId: string };

type Json = Record<string, unknown>;

function text(value: unknown) { return String(value ?? "").trim(); }
function object(value: unknown): Json { return value && typeof value === "object" && !Array.isArray(value) ? value as Json : {}; }
function list(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function email(value: unknown) {
  const address = text(value).toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) ? address : "";
}

/** Link tokens are kept as their SHA-256, so the index never holds a second copy of a working link. */
export function lookupTokenKey(token: string) {
  return createHash("sha256").update(text(token)).digest("hex");
}

export const LOOKUP_KINDS = {
  documentToken: "document_snapshot_token",
  documentPreview: "document_snapshot_preview",
  proposalToken: "proposal_snapshot_token",
  feedbackToken: "feedback_request_token",
  portalUuid: "customer_portal_uuid",
  portalPreviewUuid: "customer_portal_preview_uuid",
  portalGuest: "customer_portal_guest",
  forwardAccount: "forward_account",
  forwardApplication: "forward_application",
  forwardBusiness: "forward_business",
  leadImportAddress: "lead_import_address"
} as const;

/** The `collection` of a lookup row whose record is a branch module; its record id is the branch. */
export const LEAD_IMPORT_LOOKUP_COLLECTION = "branch_module:lead_import";
const LEAD_IMPORT_MODULE_ID = "lead_import";

type Extract = (data: Json, metadata: Json) => LookupKey[];

const tokens = (kind: string, ...values: unknown[]): LookupKey[] => values.map(text).filter(Boolean).map((value) => ({ kind, key: lookupTokenKey(value) }));
const plain = (kind: string, ...values: unknown[]): LookupKey[] => values.map(text).filter(Boolean).map((key) => ({ kind, key }));

const DOCUMENT_LOOKUPS: Record<string, Extract> = {
  document_snapshots: (data, metadata) => {
    // A preview link is a keyed hash of the snapshot's own link (documents/preview-links.ts).
    const own = text(data.public_token) || text(metadata.public_token);
    return [
      ...tokens(LOOKUP_KINDS.documentToken, data.public_token, metadata.public_token),
      ...(own ? plain(LOOKUP_KINDS.documentPreview, previewDocumentToken(own)) : [])
    ];
  },
  proposal_snapshots: (data, metadata) => tokens(LOOKUP_KINDS.proposalToken, object(data.delivery).public_token, metadata.public_token),
  feedback_requests: (data) => tokens(LOOKUP_KINDS.feedbackToken, data.public_token),
  customer_portals: (data) => [
    ...tokens(LOOKUP_KINDS.portalUuid, data.public_uuid),
    ...tokens(LOOKUP_KINDS.portalPreviewUuid, data.preview_uuid),
    // Guest links are stored as the SHA-256 of their token already.
    ...plain(LOOKUP_KINDS.portalGuest, ...list(data.guest_links).flatMap((link) => [object(link).token_hash, ...list(object(link).token_hashes)])
      .map((hash) => text(hash).toLowerCase()).filter((hash) => /^[a-f0-9]{64}$/.test(hash)))
  ],
  payment_merchant_config: (data) => {
    const forward = object(data.forward);
    return [
      ...plain(LOOKUP_KINDS.forwardAccount, forward.account_id),
      ...plain(LOOKUP_KINDS.forwardApplication, forward.application_id),
      ...plain(LOOKUP_KINDS.forwardBusiness, forward.business_id)
    ];
  }
};

/** The top-level `data` fields the rules above read: the backfill fetches only these, not whole snapshots. */
export const LOOKUP_DATA_FIELDS = ["public_token", "delivery", "public_uuid", "preview_uuid", "guest_links", "forward"];
export const LOOKUP_DOCUMENT_COLLECTIONS = Object.keys(DOCUMENT_LOOKUPS);
export const LOOKUP_BRANCH_MODULES = [LEAD_IMPORT_MODULE_ID];

function distinct(keys: LookupKey[]) {
  const seen = new Set<string>();
  return keys.filter((entry) => {
    const id = `${entry.kind}\n${entry.key}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** The keys a stored document is found by; none for a collection with no lookups or a missing document. */
export function documentLookupKeys(collection: string, document: unknown): LookupKey[] {
  const extract = DOCUMENT_LOOKUPS[collection];
  if (!extract || !document) return [];
  return distinct(extract(object(object(document).data), object(object(document).metadata)));
}

/** The keys a stored branch module is found by: a branch's lead import addresses, current and earlier. */
export function branchModuleLookupKeys(moduleId: string, document: unknown): LookupKey[] {
  if (moduleId !== LEAD_IMPORT_MODULE_ID || !document) return [];
  const data = object(object(document).data);
  return distinct(plain(LOOKUP_KINDS.leadImportAddress, email(data.inbound_email), ...list(data.legacy_inbound_emails).map(email)));
}

export function branchModuleLookupCollection(moduleId: string) {
  return `branch_module:${moduleId}`;
}

/** What a write changes in the index: the keys the record no longer has, and those it has now. */
export function lookupChanges(before: LookupKey[], after: LookupKey[]) {
  const id = (entry: LookupKey) => `${entry.kind}\n${entry.key}`;
  const had = new Set(before.map(id));
  const has = new Set(after.map(id));
  return { removed: before.filter((entry) => !has.has(id(entry))), added: after.filter((entry) => !had.has(id(entry))) };
}
