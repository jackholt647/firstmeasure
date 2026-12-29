import { createHash } from "node:crypto";

import { FINANCING_STEPS, type FinancingStep } from "../config-library/kinds/financing_offer.js";
import { badRequest, notFound } from "../platform/errors.js";
import { listDocuments, listProjectDocuments, readDocument, upsertDocument, type JsonObject } from "../platform/storage.js";
import { changeRecord, list, object, text, view } from "../payments/project_money.js";

/**
 * What a company knows about a homeowner's financing (docs/architecture/financing.md, "Funding"). One record per project
 * and offer, made only when the homeowner said the company may be told; without that there is no record and nothing about
 * them is kept. A record says how far it got, never a rate, a denial or an amount the lender approved.
 *
 * A funded loan is money the homeowner has, not money received: nothing here touches a payment, an invoice or a figure.
 */
export const FINANCING_COLLECTION = "financing_applications";
export { FINANCING_STEPS, type FinancingStep };

/** `check`: the lender took a funded notice back, so somebody asks the homeowner. `closed`: the company put it away. */
export const FINANCING_STATES = ["opened", "applied", "funded", "check", "closed"] as const;
export type FinancingState = typeof FINANCING_STATES[number];
/** Who said so: the lender's network, the homeowner on their portal, or someone at the company. */
export const FINANCING_SOURCES = ["lender", "homeowner", "company"] as const;
export type FinancingSource = typeof FINANCING_SOURCES[number];

export type FinancingRecord = {
  id: string; revision: number; project_id: string; branch_id: string;
  offer_id: string; provider: string; product: string; type: string; placement: string;
  /** Sent to the lender's network in place of anything of ours; letters and digits only. */
  click_id: string;
  /** What the homeowner agreed to, word for word. */
  consent: { at: string; text: string };
  state: FinancingState;
  opened_at: string; applied_at: string; funded_at: string; closed_at: string;
  funded_by: FinancingSource | "";
  /** Every step as it came: a lender's notice says its action id, so the same one twice changes nothing. */
  history: Array<{ at: string; step: FinancingStep | "opened" | "reversed" | "closed" | "reopened"; by: FinancingSource; user_id?: string; notice_id?: string }>;
  created_at: string; updated_at: string;
};

const HISTORY = 40;
const metadata = (record: JsonObject) => ({ kind: "financing", project_id: text(record.project_id), state: text(record.state) });
const recordId = (projectId: string, offerId: string, turn: number) => `financing_${createHash("sha256").update(`${projectId}\n${offerId}\n${turn}`).digest("hex").slice(0, 24)}`;

/**
 * The id a click carries: the organization and the record, as letters and digits (Impact documents its subIds as
 * alphanumeric). It opens nothing; a notice that names one is believed for other reasons (financing/notices.ts).
 */
export function financingClickId(orgId: string, id: string) {
  return `f${Buffer.from(orgId, "utf8").toString("hex")}z${id.replace(/^financing_/, "")}`;
}
/** The click of someone who did not agree: whose link it was, for our own commission, and no project. */
export const anonymousClickId = (orgId: string) => `f${Buffer.from(orgId, "utf8").toString("hex")}`;
export function readFinancingClickId(value: unknown): { orgId: string; id: string } | null {
  const match = /^f((?:[0-9a-f]{2}){1,120})z([0-9a-f]{24})$/.exec(text(value));
  return match ? { orgId: Buffer.from(match[1]!, "hex").toString("utf8"), id: `financing_${match[2]}` } : null;
}

export function financingView(document: unknown): FinancingRecord {
  const record = view(document), consent = object(record.consent);
  const state = (FINANCING_STATES as readonly string[]).includes(text(record.state)) ? text(record.state) as FinancingState : "opened";
  return {
    id: text(record.id), revision: Number(record.revision) || 0, project_id: text(record.project_id), branch_id: text(record.branch_id) || "default",
    offer_id: text(record.offer_id), provider: text(record.provider), product: text(record.product), type: text(record.type), placement: text(record.placement), click_id: text(record.click_id),
    consent: { at: text(consent.at), text: text(consent.text) }, state,
    opened_at: text(record.opened_at), applied_at: text(record.applied_at), funded_at: text(record.funded_at), closed_at: text(record.closed_at), funded_by: text(record.funded_by) as FinancingRecord["funded_by"],
    history: list(record.history).map(object) as unknown as FinancingRecord["history"], created_at: text(record.created_at), updated_at: text(record.updated_at)
  };
}

export async function readFinancing(orgId: string, id: string) {
  const document = await readDocument(orgId, FINANCING_COLLECTION, id).catch(() => null);
  if (!document) throw notFound("financing_not_found", "This financing was not found.");
  return financingView(document);
}

/** Newest first. */
export async function listFinancing(orgId: string, projectId = ""): Promise<FinancingRecord[]> {
  const documents = projectId ? (await listProjectDocuments(orgId, projectId, [FINANCING_COLLECTION])).map((row) => row.document) : await listDocuments(orgId, FINANCING_COLLECTION);
  return documents.map(financingView).sort((a, b) => b.opened_at.localeCompare(a.opened_at) || a.id.localeCompare(b.id));
}

const OPEN = new Set<FinancingState>(["opened", "applied"]);
const WEIGHT: Record<FinancingSource, number> = { company: 1, homeowner: 2, lender: 3 };

/**
 * Since when the lender or the homeowner themself says the money is there; "" while neither does, or the lender took it
 * back. The company's own word is not enough to charge somebody.
 */
export function financingConfirmedAt(record: FinancingRecord): string {
  if (record.state !== "funded") return "";
  const last = record.history.map((row) => row.step).lastIndexOf("reversed");
  return record.history.slice(last + 1).find((row) => row.step === "funded" && row.by !== "company")?.at || "";
}

/**
 * A homeowner chose an offer and agreed the company may be told. Choosing it again while it is under way is the same
 * record; after it was funded or put away, a new one.
 */
export async function openFinancing(orgId: string, input: {
  project_id: string; branch_id?: string; offer: { id: string; provider: string; product: string; type?: string }; placement: string; consent: string;
}): Promise<FinancingRecord> {
  if (!text(input.project_id) || !text(input.consent)) throw badRequest("financing_consent_required", "The homeowner has to agree first.");
  const now = new Date().toISOString();
  for (let turn = 1; turn <= 20; turn += 1) {
    const id = recordId(input.project_id, input.offer.id, turn);
    const found = await readDocument(orgId, FINANCING_COLLECTION, id).catch(() => null);
    if (found) {
      const record = financingView(found);
      if (OPEN.has(record.state)) return record;
      continue;
    }
    const data = {
      id, project_id: input.project_id, branch_id: text(input.branch_id) || "default", offer_id: input.offer.id, provider: input.offer.provider, product: input.offer.product, type: text(input.offer.type),
      placement: input.placement, click_id: financingClickId(orgId, id), consent: { at: now, text: input.consent }, state: "opened", opened_at: now, applied_at: "", funded_at: "", closed_at: "", funded_by: "",
      history: [{ at: now, step: "opened", by: "homeowner" }], created_at: now, updated_at: now
    };
    try { return financingView(await upsertDocument(orgId, FINANCING_COLLECTION, { id, data, metadata: metadata(data) }, { createOnly: true })); }
    // Pressed twice: the other press made it.
    catch (error) { const made = await readDocument(orgId, FINANCING_COLLECTION, id).catch(() => null); if (made) return financingView(made); throw error; }
  }
  throw badRequest("financing_too_many", "This offer was opened too many times for this project.");
}

export type FinancingChange = { step: FinancingStep | "reversed" | "closed" | "reopened"; by: FinancingSource; user_id?: string; notice_id?: string; at?: string };

/** What a step makes of a record: the changed record, or null when it changes nothing (said before, or already further). */
export function applyFinancingStep(record: FinancingRecord, change: FinancingChange, now = new Date().toISOString()): FinancingRecord | null {
  if (change.notice_id && record.history.some((row) => row.notice_id === change.notice_id && row.step === change.step)) return null;
  const at = change.at || now, next: FinancingRecord = { ...record };
  if (change.step === "applied") {
    if (record.applied_at) return null;
    next.applied_at = at;
    if (record.state === "opened") next.state = "applied";
  } else if (change.step === "funded") {
    if (record.state === "funded") {
      // Known already. Said by someone nearer to the money, it is worth more: the lender's word can be taken back, and only
      // the lender's or the homeowner's own lets an automatic charge start. When it was funded stays.
      if (WEIGHT[change.by] <= (WEIGHT[record.funded_by as FinancingSource] ?? 0)) return null;
      next.funded_by = change.by;
    } else { next.funded_at = at; next.funded_by = change.by; }
    // Put away by the company: what the lender says later is kept, and it stays away.
    if (record.state !== "closed") next.state = "funded";
  } else if (change.step === "reversed") {
    // Only what the lender itself said can be taken back by the lender.
    if (record.state !== "funded" || record.funded_by !== "lender") return null;
    next.state = "check";
  } else if (change.step === "closed") {
    if (record.state === "closed") return null;
    next.state = "closed"; next.closed_at = at;
  } else {
    if (record.state !== "closed") return null;
    next.closed_at = ""; next.state = record.funded_at ? "funded" : record.applied_at ? "applied" : "opened";
  }
  next.history = [...record.history, { at, step: change.step, by: change.by, ...(change.user_id ? { user_id: change.user_id } : {}), ...(change.notice_id ? { notice_id: change.notice_id } : {}) }].slice(-HISTORY);
  return next;
}

/**
 * Records one step. `changed` is false when it was already known, so whoever tells people about it does that once.
 */
export async function changeFinancing(orgId: string, id: string, change: FinancingChange): Promise<{ record: FinancingRecord; before: FinancingRecord; changed: boolean }> {
  const before = await readFinancing(orgId, id);
  if (!applyFinancingStep(before, change)) return { record: before, before, changed: false };
  let changed = false;
  const saved = await changeRecord(orgId, FINANCING_COLLECTION, id, metadata, (current) => {
    // `current` is the record itself, not the stored document financingView reads.
    const next = applyFinancingStep(financingView({ id, revision: current.revision, data: current }), change);
    changed = !!next;
    return next ? { ...current, ...next } as unknown as JsonObject : current;
  });
  return { record: financingView({ id, data: saved.after }), before: financingView({ id, data: saved.before }), changed };
}
