import { AsyncLocalStorage } from "node:async_hooks";

import { dayIn } from "../../financials/values.js";
import { resolveOrganizationTimezone } from "../../platform/timezone.js";

const zones = new AsyncLocalStorage<string>();

/** Runs work whose days are the organization's: a payment taken on Monday evening is Monday's in its books. */
export async function inOrganizationDays<T>(org: string, work: () => Promise<T>): Promise<T> {
  return zones.run(await resolveOrganizationTimezone(org, "default"), work);
}
/** The day (YYYY-MM-DD) of a stored date or time, as Financials shows it. */
export const day = (value: unknown) => dayIn(value, zones.getStore() || "UTC");
