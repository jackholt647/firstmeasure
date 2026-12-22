import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../src/config/env.js";
import { libraryData, libraryEntries } from "../config-library/library.js";
import { FINANCING_OFFER, FINANCING_OFFER_TYPES, type FinancingOffer } from "../config-library/kinds/financing_offer.js";
import { FINANCING_PLACEMENT, FINANCING_PLACEMENT_ID, type FinancingPlacement } from "../config-library/kinds/financing_placement.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";

/**
 * Customer financing (docs/architecture/financing.md). Every placement (the portal card, the document block's QR code
 * and button, the email line) links to one FirstMate financing page for the company, which lists the active
 * `financing_offer` entries with their disclosures; each offer's button goes through `/go/<offer>`, which adds the
 * tracking parameters and redirects to the provider. The placements are switched per organization; the page needs
 * only `financing.offers`.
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
 * so the provider's reports can be matched to it; it opens nothing.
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

/** The company's financing page, as linked from a placement. */
export function financingPageUrl(orgId: string, placement: FinancingPlacementName, projectId = "") {
  const query = new URLSearchParams({ from: placement });
  const ref = projectId ? financingProjectRef(orgId, projectId) : "";
  if (ref) query.set("ref", ref);
  return `${clean(env.publicBaseUrl)}/v1/financing/${encodeURIComponent(orgId)}?${query.toString()}`;
}

/** Where an offer's button goes: back through FirstMate, so the click carries the same placement and project. */
export function financingOfferPath(orgId: string, offerId: string, placement: string, ref: string) {
  const query = new URLSearchParams();
  if (isFinancingPlacement(placement)) query.set("from", placement);
  if (ref) query.set("ref", ref);
  const search = query.toString();
  return `/v1/financing/${encodeURIComponent(orgId)}/go/${encodeURIComponent(offerId)}${search ? `?${search}` : ""}`;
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
 * `company` fills `{{company}}`. `offerType` (a document block's setting) links straight to the active offer of that
 * kind, with its own copy and disclosure; without one, or when no active offer is of that kind, it links to the page.
 */
export async function financingPlacement(orgId: string, placement: FinancingPlacementName, options: { projectId?: string; company?: string; offerType?: string } = {}): Promise<FinancingPlacementView | null> {
  if (!(await financingAvailable(orgId))) return null;
  if (!(await isCapabilityEnabled(orgId, PLACEMENT_SWITCH[placement]).catch(() => false))) return null;
  const copy = financingPlacementCopy()!;
  const company = clean(options.company);
  const direct = options.offerType ? financingOfferOfType(options.offerType) : null;
  if (direct) {
    const ref = clean(options.projectId) ? financingProjectRef(orgId, clean(options.projectId)) : "";
    return {
      url: `${clean(env.publicBaseUrl)}${financingOfferPath(orgId, direct.id, placement, ref)}`,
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
 * The provider link an offer's button redirects to, with its tracking parameters; null when the offer is not active
 * or the organization does not offer financing.
 */
export async function financingOfferRedirect(orgId: string, offerId: string, query: { from?: unknown; ref?: unknown }) {
  if (!(await financingAvailable(orgId))) return null;
  const offer = financingOffers().find((candidate) => candidate.id === clean(offerId));
  if (!offer) return null;
  const url = new URL(offer.tracking_url);
  const values: Record<string, string> = {
    org: clean(orgId),
    placement: isFinancingPlacement(query.from) ? clean(query.from) : "page",
    project: verifyFinancingProjectRef(orgId, query.ref)
  };
  for (const [param, source] of Object.entries(offer.tracking_params || {})) {
    const value = values[source];
    if (value) url.searchParams.set(param, value);
  }
  return url.toString();
}
