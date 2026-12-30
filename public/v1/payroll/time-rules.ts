import { z } from "zod";
import { hasPermission } from "../platform/auth.js";
import { isCapabilityEnabled, saveCapabilityValues } from "../platform/capabilities.js";
import { badRequest, forbidden } from "../platform/errors.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import { clockRules } from "../workforce/clock-out-review.js";

/**
 * What the time clock does when someone forgets to clock out, as Payroll settings show it ("Hours & approval"). The
 * truth is the organization's capability values (docs/architecture/time-clock-edge-cases.md); this module is the one
 * place a customer may write them, and only the keys below, for whoever may manage payroll.
 */
const KEYS = {
  reminder_hours: "crew.clock_reminder_hours",
  reminder_after_schedule_minutes: "crew.clock_reminder_after_schedule_minutes",
  auto_clock_out_hours: "crew.auto_clock_out_hours",
  auto_accept: "crew.clock_out_claim_auto_accept",
  tolerance_minutes: "crew.clock_out_claim_tolerance_minutes",
  far_from_job_meters: "crew.far_from_job_meters"
} as const;
/** Every capability this may write. Nothing else, ever. */
export const TIME_RULE_CAPABILITIES: readonly string[] = Object.values(KEYS);

export const timeRulesSaveSchema = z.object({
  reminder_hours: z.number().min(0).max(48).optional(),
  reminder_after_schedule_minutes: z.number().int().min(0).max(1440).optional(),
  auto_clock_out_hours: z.number().min(0).max(48).optional(),
  auto_accept: z.enum(["never", "location"]).optional(),
  tolerance_minutes: z.number().int().min(1).max(240).optional(),
  far_from_job_meters: z.number().int().min(0).max(100_000).optional()
}).strict().refine((value) => Object.keys(value).length > 0, "Say which time clock rule to change.");

/** The rules as they apply, whether the organization uses the time clock at all, and whether locations are kept. */
export async function readTimeRules(orgId: string) {
  const [rules, time_clock, location_tracking] = await Promise.all([clockRules(orgId), isCapabilityEnabled(orgId, "crew.time_clock"), isCapabilityEnabled(orgId, "crew.location_tracking")]);
  return { time_clock, location_tracking, ...rules };
}

export async function saveTimeRules(ctx: PublicationContext, input: z.infer<typeof timeRulesSaveSchema>) {
  if (!ctx.auth || ctx.auth.orgId !== ctx.organizationId || !hasPermission(ctx.auth, "manage_payroll|manage_company_settings")) throw forbidden("payroll_access", "You need to be able to manage payroll for this.");
  const current = await readTimeRules(ctx.organizationId);
  if (!current.time_clock) throw badRequest("time_clock_off", "This company does not use the time clock.");
  const next = { ...current, ...input };
  // Closed before anyone was asked: the question would never be put.
  if (next.auto_clock_out_hours && next.reminder_hours && next.reminder_hours >= next.auto_clock_out_hours) throw badRequest("time_rules_order", "The reminder has to come before the shift is closed.");
  const values = Object.fromEntries(Object.entries(input).filter(([key, value]) => value !== current[key as keyof typeof KEYS]).map(([key, value]) => [KEYS[key as keyof typeof KEYS], value]));
  if (Object.keys(values).length) await saveCapabilityValues(ctx.organizationId, values);
  return readTimeRules(ctx.organizationId);
}
