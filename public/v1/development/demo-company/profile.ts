/**
 * Development-only: company profiles the demo company can be built as, and the trades a launch turns on or off.
 * A profile is a set of choices about the company (size, trades, how it sells); the first and default one is a roofing
 * company that does gutters and siding through subcontractors. With a trade turned off, everything only it uses (its
 * subcontractors, price book items, proposal template) is left out, never converted to another trade.
 */
export const DEMO_TRADES = ['roofing', 'gutters', 'siding'] as const;
export type DemoTrade = (typeof DEMO_TRADES)[number];
export type DemoTrades = Record<DemoTrade, boolean>;

export const DEMO_PROFILES = [
  { id: 'roofing_with_subs', label: 'Roofing company (gutters and siding by subcontractors)', description: 'Roofs by three in-house roofing groups; gutters by two subcontractors and siding by two more. Sales and Production departments, a Sales board and a Roofing, Gutters and Siding board, about $1.6M a year.', time_zone: 'America/New_York' }
] as const;
export type DemoProfileId = (typeof DEMO_PROFILES)[number]['id'];
export const DEFAULT_DEMO_PROFILE: DemoProfileId = 'roofing_with_subs';

/** A missing trade is on; anything that is not `false` counts as on. */
export function demoTrades(input?: Partial<Record<string, unknown>> | null): DemoTrades {
  return Object.fromEntries(DEMO_TRADES.map((trade) => [trade, input?.[trade] !== false])) as DemoTrades;
}

/** The profile's time zone (its company is in Cincinnati): what a launch uses unless it names another. */
export function demoProfileTimezone(id: DemoProfileId): string {
  return DEMO_PROFILES.find((profile) => profile.id === id)?.time_zone || 'America/New_York';
}

export function demoProfile(id?: unknown): DemoProfileId {
  return DEMO_PROFILES.find((profile) => profile.id === id)?.id || DEFAULT_DEMO_PROFILE;
}
