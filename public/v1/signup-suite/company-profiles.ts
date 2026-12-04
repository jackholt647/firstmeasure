/**
 * Company profiles the Signup Suite's "Fully set up" launch can make (docs/architecture/signup-journey.md, "Signup
 * Suite"): what kind of company the development synthetic data builds (development/synthetic-data.ts). Development only.
 * A profile is data: another one is another entry here; the code that fills an organization for it reads the id.
 *
 * Trades are the quick toggles at launch. A profile names the trades it does; a launch may turn any of them off,
 * including all of them, and the jobs of a trade that is off are left out (never converted to another trade).
 */
export const TRADES = [
  { id: "roofing", label: "Roofing", icon: "fa-house-chimney" },
  { id: "gutters", label: "Gutters", icon: "fa-water" },
  { id: "siding", label: "Siding", icon: "fa-table-cells-large" }
] as const;
export type TradeId = (typeof TRADES)[number]["id"];

export type CompanyProfile = {
  id: string;
  label: string;
  description: string;
  /** The synthetic data company it builds on (synthetic-data.ts `company`). */
  company: "roofing";
  /** The trades it does; each is on at launch unless turned off. */
  trades: TradeId[];
  /** The profile a launch uses when none is named. Exactly one. */
  default?: boolean;
  /**
   * Who the launching owner is in the demo company: their name and title replace the sandbox's own ("Sandbox Tester")
   * before any sample data is written, and they are placed in every department, as an owner/operator is. The login
   * email stays the sandbox's unique address.
   */
  owner: { name: string; title: string };
};

export const COMPANY_PROFILES: CompanyProfile[] = [
  {
    id: "roofing_with_subs",
    label: "Roofing company — subs for gutters and siding",
    description: "A small to mid roofing contractor: three in-house roof crews, two gutter and two siding subcontractors, Sales and Production, about 18 months of history.",
    company: "roofing",
    trades: ["roofing", "gutters", "siding"],
    owner: { name: "John Doe", title: "Owner" },
    default: true
  }
];

export const DEFAULT_COMPANY_PROFILE = (COMPANY_PROFILES.find((profile) => profile.default) || COMPANY_PROFILES[0]!).id;

export function companyProfile(id: unknown) {
  return COMPANY_PROFILES.find((profile) => profile.id === id) || null;
}

/** Every trade with its value: named ones as given, the rest on. */
export function tradeSelection(input: unknown): Record<TradeId, boolean> {
  const given = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  return Object.fromEntries(TRADES.map((trade) => [trade.id, given[trade.id] === undefined ? true : given[trade.id] === true])) as Record<TradeId, boolean>;
}
