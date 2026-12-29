import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * How financing is presented (docs/architecture/financing.md): the copy of the placements (the portal card, the
 * document block's printed QR version and its digital button version, the email line) and of the FirstMate financing
 * page they all lead to. One entry, `default`. Placements say only that financing is available and lead to the page;
 * the offers' own copy and disclosures come from `financing_offer`.
 *
 * `{{company}}` in any text is the company's name.
 */
export const FINANCING_PLACEMENT = "financing_placement";
export const FINANCING_PLACEMENT_ID = "default";

const line = (max: number) => z.string().trim().min(1).max(max);
const schema = z.object({
  headline: line(80),
  body: z.string().trim().max(200).default(""),
  /** The digital placements' button. */
  cta: line(40),
  /** Under the printed QR code. */
  scan_hint: line(60),
  /** The email line, before the link. */
  email_line: line(160),
  page: z.object({
    title: line(80),
    intro: z.string().trim().max(600).default(""),
    /** Under the offers: that FirstMate may be paid, and that neither FirstMate nor the company lends. */
    footer: z.array(line(600)).max(6).default([]),
    /** The tick box: what the homeowner agrees the company may be told. Without it nothing is asked and nothing is kept. */
    consent: line(160).optional(),
    /** Under it: what the company sees and what it never does. Part of what is agreed to. */
    consent_note: line(300).optional(),
    /** While the lender's page opens. `{{provider}}` is the lender's name. */
    moving: line(80).optional()
  }).strict(),
  /**
   * Charging a homeowner by themselves once their loan is funded, only for one who chose it. `days` is the wait after the
   * funding (the lender's notice can arrive before their money). `consent` is what they agree to, kept word for word:
   * `{{company}}`, `{{limit}}` (the most that can be charged in all) and `{{days}}`. Without this it is not offered.
   */
  charge: z.object({
    days: z.number().int().min(1).max(30),
    consent: line(400).refine((value) => ["limit", "days"].every((name) => new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`).test(value)), "It has to say {{limit}} and {{days}}.")
  }).strict().optional()
}).strict();
export type FinancingPlacement = z.infer<typeof schema>;

export const financingPlacementKind: LibraryKind<FinancingPlacement> = {
  kind: FINANCING_PLACEMENT,
  title: "Financing placements",
  description: "The copy of the financing placements (portal card, document block, email line) and of the FirstMate financing page they lead to.",
  idPattern: /^[a-z][a-z0-9_]{1,59}$/,
  schema: schema as unknown as LibraryKind<FinancingPlacement>["schema"],
  titleOf: (data) => data.headline,
  validate: () => []
};
