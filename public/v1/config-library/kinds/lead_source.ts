import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * Lead sources (docs/architecture/lead-import.md, "Sources"): the tiles of Settings › Lead Import,
 * one entry per kind of source a company can add (Google Ads, the lead inbox, a provider set up as a
 * connection, a plain webhook or API). Read by `lead-import.sources` (leads/sources.ts), which adds what the
 * organization has connected; each tile is also the widget `leads.source` the assistant can show on its own.
 *
 * `setup` names how the tile is set up; each is code in libraries/apps/settings/connections.js (`LEAD_SETUPS`):
 *   google_ads   The Google Ads connection (integrations/google-ads.ts): Local Services leads through a Google sign-in
 *                and lead forms through Google's webhook, with a sample account on dev.
 *   email_inbox  The branch's unique lead inbox address.
 *   meta_lead_ads  The lead forms of the Page on the organization's Meta connection (integrations/meta/leads.ts).
 *   connection   A connection the assistant builds (webhook or API polling plus a lead mapping); `connection.prompt`
 *                is what it is asked, `connection.match` names the connections that are this source.
 * `requires` are the organization switches the source needs; a tile whose switch is off offers to turn it on in place.
 */
export const LEAD_SOURCE = "lead_source";
export const LEAD_SOURCE_SETUPS = ["google_ads", "email_inbox", "connection", "meta_lead_ads"] as const;

const capability = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/);
const schema = z.object({
  title: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(240),
  /** Font Awesome classes: `fa-solid fa-envelope` or `fa-brands fa-google`. */
  icon: z.string().regex(/^fa-(solid|regular|brands) fa-[a-z0-9-]{1,40}$/),
  /** The tile's mark colour (a brand colour); the organization's primary colour when left out. */
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  order: z.number().int().min(0).max(1000).default(100),
  setup: z.enum(LEAD_SOURCE_SETUPS),
  requires: z.array(capability).max(4).default([]),
  connection: z.object({
    protocol: z.enum(["webhook", "api", "any"]).default("any"),
    /** Lower-case words: a lead connection whose name or provider contains one is this source. */
    match: z.array(z.string().trim().toLowerCase().min(2).max(60)).max(10).default([]),
    prompt: z.string().trim().min(1).max(1000)
  }).strict().optional()
}).strict();
export type LeadSource = z.infer<typeof schema>;

export const leadSourceKind: LibraryKind<LeadSource> = {
  kind: LEAD_SOURCE,
  title: "Lead sources",
  description: "The kinds of lead source Settings › Lead import offers as tiles (and the assistant as widgets): copy, icon, how each is set up and the switches it needs.",
  idPattern: /^[a-z][a-z0-9_]{1,59}$/,
  schema: schema as unknown as LibraryKind<LeadSource>["schema"],
  titleOf: (data) => data.title,
  validate(data, ctx) {
    const errors: string[] = [];
    for (const key of data.requires) if (!ctx.registries.capability(key)) errors.push(`requires: ${key} is not a registered capability.`);
    if (data.setup === "connection" && !data.connection) errors.push("A connection source says what the assistant is asked (connection.prompt).");
    if (data.setup !== "connection" && data.connection) errors.push("Only a connection source has connection settings.");
    return errors;
  }
};
