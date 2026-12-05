import { z } from "zod";

/**
 * How a work order reads quantities from the measurements (docs/architecture/pay-sheets.md, "Waste and rounding").
 * Both are settings: the organization's (Settings › Reports, `labor.quantities` in the measurement defaults) and, on
 * top, a pay sheet's own for one input or one entry. Nothing here picks a number; the industry defaults do.
 *
 * - waste: added to a roof-area amount a pay sheet reads. `roof` is the roof's own waste, the measurement report's when
 *   it prints one, else the organization's roof waste from hips, valleys and pitch: the same figure the shingles take.
 *   A number is a fixed allowance; 0 is none.
 * - rounding: each piece-rate quantity read from the measurements is rounded to a step (`increment`, in the entry's
 *   unit) in one direction. `none` keeps the exact amount.
 */
export const laborWasteSchema = z.union([z.literal("roof"), z.number().finite().min(0).max(100)]);
export const quantityRoundingSchema = z.union([
  z.literal("none"),
  z.object({ increment: z.number().finite().positive().max(10000), direction: z.enum(["up", "nearest", "down"]) }).strict()
]);
export const laborQuantitiesSchema = z.object({
  waste: laborWasteSchema.default("roof"),
  rounding: quantityRoundingSchema.default({ increment: 1, direction: "up" })
}).strict();
export type LaborWaste = z.infer<typeof laborWasteSchema>;
export type QuantityRounding = z.infer<typeof quantityRoundingSchema>;
export type LaborQuantities = z.infer<typeof laborQuantitiesSchema>;

/** The industry default: the roof's waste, and every measured piece-rate quantity up to a whole unit (a whole square). */
export const industryLaborQuantities = (): LaborQuantities => ({ waste: "roof", rounding: { increment: 1, direction: "up" } });

/** A quantity rounded to its step. A hair over a step (floating point) is that step, not the next. */
export function roundQuantity(value: number, rounding: QuantityRounding | undefined) {
  if (!rounding || rounding === "none" || !Number.isFinite(value)) return value;
  const steps = value / rounding.increment;
  const whole = rounding.direction === "up" ? Math.ceil(steps - 1e-9) : rounding.direction === "down" ? Math.floor(steps + 1e-9) : Math.round(steps);
  // Say 15, not 15.000000000000002.
  return Math.round(whole * rounding.increment * 1e6) / 1e6;
}
