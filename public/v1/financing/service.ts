import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../src/config/env.js";
import { libraryData, libraryEntries } from "../config-library/library.js";
import { FINANCING_OFFER, FINANCING_OFFER_TYPES, type FinancingOffer } from "../config-library/kinds/financing_offer.js";
import { FINANCING_PLACEMENT, FINANCING_PLACEMENT_ID, type FinancingPlacement } from "../config-library/kinds/financing_placement.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { readDocuments, type JsonObject } from "../platform/storage.js";
import { anonymousClickId, openFinancing, type FinancingRecord, type FinancingStep } from "./records.js";

/**
 * Customer financing (docs/architecture/financing.md). Every placement (the portal card, the document block's QR code
 * and button, the email line) links to one FirstMate financing page for the company, which lists the active
 * `financing_offer` entries with their disclosures; each offer's button posts to `/go/<offer>`, which records the loan
 * when the homeowner agreed the company may be told (records.ts), adds the tracking parameters and moves on to the
 * provider. The placements are switched per organization; the page needs only `financing.offers`.
 */

export const FINANCING_PLACEMENTS = ["portal", "document_print", "document_digital", "email"] as const;
export type FinancingPlacementName = typeof FINANCING_PLACEMENTS[number];

const PLACEMENT_SWITCH: Record<FinancingPlacementName, string> = {
  portal: "financing.portal",
  document_print: "financing.documents",
  document_digital: "financing.documents",
  email: "financing.email"
};

const ID = /^[A-Za-z0-9_-]{1,120}$/;
const clean = (value: unknown) => String(value ?? "").trim();

export function isFinancingPlacement(value: unknown): value is FinancingPlacementName {
  return (FINANCING_PLACEMENTS as readonly string[]).includes(clean(value));
}

/** The active offers, in order. */
export function financingOffers(): Array<{ id: string } & FinancingOffer> {
  return libraryEntries<FinancingOffer>(FINANCING_OFFER)
    .filter((entry) => entry.data.active !== false)
    .map((entry) => ({ id: entry.id, ...entry.data }))
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));
}

export function financingPlacementCopy(): FinancingPlacement | null {
  return libraryData<FinancingPlacement>(FINANCING_PLACEMENT, FINANCING_PLACEMENT_ID);
}

/** Financing can be offered at all: the organization has it on and the library has the copy and an offer. */
export async function financingAvailable(orgId: string) {
  if (!ID.test(clean(orgId)) || !financingPlacementCopy() || !financingOffers().length) return false;
  return isCapabilityEnabled(orgId, "financing.offers").catch(() => false);
}

/**
 * A project reference the page can trust: `<project id>.<signature>`. It only says which project a click came from,
 * so a loan the homeowner agreed to share belongs to that project; it opens nothing.
 */
function refSignature(orgId: string, projectId: string) {
  return createHmac("sha256", env.platformSessionSecret).update(`financing-ref:${orgId}:${projectId}`).digest("base64url").slice(0, 16);
}

export function financingProjectRef(orgId: string, projectId: string) {
  const id = clean(projectId);
  return ID.test(id) ? `${id}.${refSignature(orgId, id)}` : "";
}

/** The project id a reference names, or "" when it is missing or not ours. */
export function verifyFinancingProjectRef(orgId: string, ref: unknown) {
  const value = clean(ref);
  const dot = value.lastIndexOf(".");
  if (dot < 1) return "";
  const id = value.slice(0, dot), signature = value.slice(dot + 1);
  if (!ID.test(id)) return "";
  const expected = Buffer.from(refSignature(orgId, id)), given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given) ? id : "";
}

/** The company's financing page, as linked from a placement; with `offerId`, showing only that offer. */
export function financingPageUrl(orgId: string, placement: string, projectId = "", offerId = "") {
  return `${clean(env.publicBaseUrl)}${financingPagePath(orgId, placement, projectId ? financingProjectRef(orgId, projectId) : "", offerId)}`;
}
export function financingPagePath(orgId: string, placement: string, ref = "", offerId = "") {
  const query = new URLSearchParams();
  if (isFinancingPlacement(placement)) query.set("from", placement);
  if (ref) query.set("ref", ref);
  if (offerId) query.set("offer", offerId);
  const search = query.toString();
  return `/v1/financing/${encodeURIComponent(orgId)}${search ? `?${search}` : ""}`;
}

/** Where an offer's button posts to. The page's form carries the placement, the project reference and the consent. */
export const financingOfferPath = (orgId: string, offerId: string) => `/v1/financing/${encodeURIComponent(orgId)}/go/${encodeURIComponent(offerId)}`;

/** What a homeowner agrees to by ticking the page's box, as it is shown (with its note) and as it is kept; "" when nobody is asked. */
export function financingConsentText(company: string) {
  const page = financingPlacementCopy()?.page;
  return clean(page?.consent) ? [page!.consent, page!.consent_note].map((line) => fillCompany(clean(line), clean(company))).filter(Boolean).join("\n") : "";
}

const plainName = (value: unknown) => clean(value).toLowerCase().replace(/\s+/g, " ");
/** What one of a lender's events means for an offer; null for one we do not follow. */
export function financingNoticeStep(offer: Pick<FinancingOffer, "notices"> | null | undefined, event: unknown): FinancingStep | null {
  const name = plainName(event);
  return name ? Object.entries(offer?.notices || {}).find(([known]) => plainName(known) === name)?.[1] ?? null : null;
}

export const fillCompany = (text: string, company: string) => text.replace(/\{\{\s*company\s*\}\}/g, company || "Your contractor");

export type FinancingPlacementView = {
  url: string;
  headline: string;
  body: string;
  cta: string;
  scan_hint: string;
  email_line: string;
  /** One line per active offer, printed next to the placement. */
  disclosures: string[];
  providers: string[];
};

/** The first active offer of a kind of financing (a Financing block's `offer` setting), or null. */
export function financingOfferOfType(type: unknown) {
  const wanted = clean(type);
  if (!(FINANCING_OFFER_TYPES as readonly string[]).includes(wanted)) return null;
  return financingOffers().find((offer) => offer.type === wanted) ?? null;
}

/**
 * What a placement shows, or null when the organization has that placement off (or financing is not available).
 * `company` fills `{{company}}`. `offerType` (a document block's setting) links to the page showing only the active offer
 * of that kind, with its own copy and disclosure; without one, or when no active offer is of that kind, to the whole page.
 */
export async function financingPlacement(orgId: string, placement: FinancingPlacementName, options: { projectId?: string; company?: string; offerType?: string } = {}): Promise<FinancingPlacementView | null> {
  if (!(await financingAvailable(orgId))) return null;
  if (!(await isCapabilityEnabled(orgId, PLACEMENT_SWITCH[placement]).catch(() => false))) return null;
  const copy = financingPlacementCopy()!;
  const company = clean(options.company);
  const direct = options.offerType ? financingOfferOfType(options.offerType) : null;
  if (direct) {
    return {
      url: financingPageUrl(orgId, placement, clean(options.projectId), direct.id),
      headline: direct.headline,
      body: direct.body,
      cta: direct.cta,
      scan_hint: fillCompany(copy.scan_hint, company),
      email_line: fillCompany(copy.email_line, company),
      disclosures: [direct.placement_disclosure],
      providers: [direct.provider]
    };
  }
  const offers = financingOffers();
  return {
    url: financingPageUrl(orgId, placement, clean(options.projectId)),
    headline: fillCompany(copy.headline, company),
    body: fillCompany(copy.body, company),
    cta: fillCompany(copy.cta, company),
    scan_hint: fillCompany(copy.scan_hint, company),
    email_line: fillCompany(copy.email_line, company),
    disclosures: offers.map((offer) => offer.placement_disclosure),
    providers: [...new Set(offers.map((offer) => offer.provider))]
  };
}

/**
 * What the template editor draws for a Financing block (GP-725): while the organization has financing on documents,
 * the views its customers get, one per `offer` setting, linking to its own page; while it is off, `on: false` and its
 * page's address (on this server), which says the company doesn't offer financing. Never a made-up address.
 */
export async function financingEditorPreview(orgId: string, company = ""): Promise<{ on: true; by_offer: Record<string, FinancingPlacementView> } | { on: false; url: string }> {
  const byOffer: Record<string, FinancingPlacementView> = {};
  for (const type of ["", ...FINANCING_OFFER_TYPES]) {
    const view = await financingPlacement(orgId, "document_print", { company, offerType: type });
    if (!view) return { on: false, url: financingPageUrl(orgId, "document_print") };
    byOffer[type] = view;
  }
  return { on: true, by_offer: byOffer };
}

/** The plain-text email block: the line, the link and the disclosures. */
export function financingEmailText(view: FinancingPlacementView) {
  return [`${view.email_line} ${view.url}`, ...view.disclosures].join("\n");
}

/**
 * A homeowner pressed an offer's button. Returns the provider's link with its tracking parameters, and the record when they
 * agreed the company may be told (`tell`) from a page of a project of ours; otherwise the click names only the company and
 * nothing is kept. Null when the offer is not active or the organization does not offer financing.
 */
export async function chooseFinancingOffer(orgId: string, offerId: string, input: { placement?: unknown; ref?: unknown; tell?: boolean; company?: string }) {
  if (!(await financingAvailable(orgId))) return null;
  const offer = financingOffers().find((candidate) => candidate.id === clean(offerId));
  if (!offer) return null;
  const placement = isFinancingPlacement(input.placement) ? clean(input.placement) : "page", consent = financingConsentText(clean(input.company));
  const projectId = input.tell && consent ? verifyFinancingProjectRef(orgId, input.ref) : "";
  let record: FinancingRecord | null = null;
  if (projectId) {
    const [project] = await readDocuments(orgId, "projects", [projectId]);
    // Keeping the record never stands between the homeowner and the lender.
    if (project) record = await openFinancing(orgId, { project_id: projectId, branch_id: clean((project.data as JsonObject).branch_id), offer, placement, consent })
      .catch((error) => { console.error("[financing] a homeowner's agreement could not be kept", { orgId, projectId, offerId: offer.id, error: String((error as Error)?.message || error) }); return null; });
  }
  const url = new URL(offer.tracking_url);
  // Impact takes only letters and digits in these.
  const values: Record<string, string> = { click: record?.click_id || anonymousClickId(orgId), placement: placement.replace(/[^A-Za-z0-9]/g, "") };
  for (const [param, source] of Object.entries(offer.tracking_params || {})) if (values[source]) url.searchParams.set(param, values[source]!);
  return { url: url.toString(), offer, record };
}
