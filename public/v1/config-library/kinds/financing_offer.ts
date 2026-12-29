import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * Financing offers (docs/architecture/financing.md): one entry per financing product a homeowner can be sent to
 * (Upstart's personal loan, Upstart Home Lending's HELOC). The FirstMate financing page lists the active ones; every
 * placement (portal card, document block, email line) prints each active offer's `placement_disclosure` beside it.
 *
 * Wording is the provider's approved copy, kept here so a change in the provider's terms is a data edit:
 *   `headline`, `body`        copy from the provider's copy bank, never our own claims.
 *   `disclosure`              the provider's required disclosure, shown on the page under the offer.
 *   `placement_disclosure`    the short line printed next to every placement (QR code, button, email).
 * `tracking_url` is the affiliate link. `tracking_params` adds query parameters filled from the click: `click` (an id of
 * letters and digits that the lender's notices name, financing/records.ts; the one to use), `org` (the company's
 * organization id), `placement` (portal, document_print, document_digital, email) or `project` (the project
 * id, only when the link carried a valid signed reference). Nothing about the homeowner is ever sent.
 */
export const FINANCING_OFFER = "financing_offer";
export const FINANCING_TRACKING_VALUES = ["click", "org", "placement", "project"] as const;
/** What a lender tells us about someone who agreed to it, in order. Anything else it reports (a rate, a refusal) is not kept. */
export const FINANCING_STEPS = ["applied", "funded"] as const;
export type FinancingStep = typeof FINANCING_STEPS[number];
/** The kinds of financing a Financing block can link straight to (its `offer` setting). */
export const FINANCING_OFFER_TYPES = ["personal_loan", "home_equity_line"] as const;

const line = (max: number) => z.string().trim().min(1).max(max);
const schema = z.object({
  /** Off: not shown anywhere, and its link is refused. */
  active: z.boolean().default(true),
  order: z.number().int().min(0).max(1000).default(100),
  /** The company the homeowner applies with, as the provider asks to be named ("Upstart", "Upstart Home Lending"). */
  provider: line(80),
  /** What it is, in the provider's words ("Personal loan", "Home equity line of credit"). */
  product: line(80),
  /**
   * Which kind of financing it is, so a document's Financing block can link straight to it: one of
   * FINANCING_OFFER_TYPES. Without one the offer is only on the FirstMate page.
   */
  type: z.enum(FINANCING_OFFER_TYPES).optional(),
  headline: line(160),
  body: z.string().trim().max(400).default(""),
  /** Short facts the provider allows (full ranges only, e.g. "$1,000–$75,000"). */
  facts: z.array(line(80)).max(6).default([]),
  /** The page's button for this offer ("Continue to Upstart"). */
  cta: line(60),
  tracking_url: z.string().trim().url().max(500).refine((value) => /^https:\/\//i.test(value), "The link must be https."),
  tracking_params: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), z.enum(FINANCING_TRACKING_VALUES)).default({}),
  /**
   * Which of the lender's notices mean what: the event's name at the network to a step ("Funded Loan": "funded"). An
   * event not named here is ignored.
   */
  notices: z.record(line(80), z.enum(FINANCING_STEPS)).default({}),
  disclosure: line(1200),
  placement_disclosure: line(400),
  /** The provider's mark colour on the page. */
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  /** The provider's logo as a library asset (`asset:<sha256>`), used only as the provider's licence allows. */
  logo: z.string().regex(/^asset:[0-9a-f]{64}$/).optional()
}).strict();
export type FinancingOffer = z.infer<typeof schema>;

export const financingOfferKind: LibraryKind<FinancingOffer> = {
  kind: FINANCING_OFFER,
  title: "Financing offers",
  description: "Financing products homeowners are sent to from the FirstMate financing page: the provider's approved copy, required disclosures and tracking link.",
  idPattern: /^[a-z][a-z0-9_]{1,59}$/,
  schema: schema as unknown as LibraryKind<FinancingOffer>["schema"],
  titleOf: (data) => `${data.provider}: ${data.product}`,
  assetsOf: (data) => data.logo ? [data.logo.replace(/^asset:/, "")] : [],
  validate(data) {
    const errors: string[] = [];
    try {
      const url = new URL(data.tracking_url);
      for (const key of Object.keys(data.tracking_params)) if (url.searchParams.has(key)) errors.push(`tracking_params: ${key} is already in the link.`);
    } catch {
      errors.push("tracking_url is not a link.");
    }
    return errors;
  }
};
