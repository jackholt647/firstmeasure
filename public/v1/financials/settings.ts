/** The organization's own cash settings: what the bank had on a day, and how long a payment takes to reach it. Kept with the other money settings. */
import { z } from "zod";
import { badRequest } from "../platform/errors.js";
import { readBranchModule, saveBranchModule } from "../platform/storage.js";
import { object, text } from "./values.js";

/** `opening_balance_cents` null: nobody has said, so what is in the bank is not known. */
export type CashSettings = { opening_balance_cents: number | null; opening_balance_on: string; /** When the balance was typed; what is entered for that day later is not in it. */ opening_balance_at: string; clearing_hours: number };
export const DEFAULT_CLEARING_HOURS = 48;

export const cashSettingsSchema = z.object({
  opening_balance_cents: z.number().int().min(-10_000_000_000).max(10_000_000_000).nullable().optional(),
  opening_balance_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal("")).optional(),
  clearing_hours: z.number().int().min(0).max(336).optional()
}).strict();

const moneySettings = async (orgId: string) => object((await readBranchModule(orgId, "default", "money_settings").catch(() => null))?.data);
function cashSettings(value: unknown): CashSettings {
  const saved = object(value), balance = saved.opening_balance_cents, hours = Number(saved.clearing_hours ?? DEFAULT_CLEARING_HOURS);
  return {
    opening_balance_cents: balance == null || !Number.isFinite(Number(balance)) ? null : Math.round(Number(balance)), opening_balance_on: text(saved.opening_balance_on), opening_balance_at: text(saved.opening_balance_at),
    clearing_hours: Number.isFinite(hours) ? Math.min(336, Math.max(0, Math.round(hours))) : DEFAULT_CLEARING_HOURS
  };
}
export const readCashSettings = async (orgId: string) => cashSettings((await moneySettings(orgId)).cash);

export async function saveCashSettings(orgId: string, change: z.infer<typeof cashSettingsSchema>, today: string): Promise<CashSettings> {
  const before = await readCashSettings(orgId), next = cashSettings({ ...before, ...change });
  if (next.opening_balance_cents !== before.opening_balance_cents || next.opening_balance_on !== before.opening_balance_on) next.opening_balance_at = new Date().toISOString();
  if (next.opening_balance_cents == null) next.opening_balance_on = next.opening_balance_at = "";
  // A balance is a balance on a day; without one it is today's.
  else next.opening_balance_on ||= today;
  if (next.opening_balance_on > today) throw badRequest("opening_balance_date_future", "Choose today or a day before it.");
  await saveBranchModule(orgId, "default", "money_settings", { data: { cash: next } });
  return next;
}
