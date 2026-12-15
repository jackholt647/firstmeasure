import { badRequest } from "../errors.js";
import type { Deprecation, Lifecycle, Stability } from "./contracts.js";

/**
 * Operation lifecycles (docs/architecture/api-access.md, "Versions and deprecation"). A registration may state
 * `stability` and `deprecated`; everything else is beta. Malformed lifecycle data fails registration, so a deprecation
 * can never be published with a sunset that breaks the six-month promise.
 */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const STABLE_SUNSET_MONTHS = 6;

function isoDay(value: unknown, field: string, id: string): string {
  const text = String(value ?? "");
  if (!DAY.test(text) || !Number.isFinite(Date.parse(`${text}T00:00:00Z`))) throw badRequest("operation_lifecycle_invalid", `${id}: deprecated.${field} must be an ISO date (YYYY-MM-DD).`);
  return text;
}

/** The earliest sunset allowed for a stable version deprecated on `since`. */
export function earliestStableSunset(since: string): string {
  const at = new Date(`${since}T00:00:00Z`);
  at.setUTCMonth(at.getUTCMonth() + STABLE_SUNSET_MONTHS);
  return at.toISOString().slice(0, 10);
}

export function normalizeLifecycle(id: string, stability: Stability | undefined, deprecated: Deprecation | undefined): Lifecycle {
  const level = stability ?? "beta";
  if (level !== "beta" && level !== "stable") throw badRequest("operation_lifecycle_invalid", `${id}: stability is beta or stable.`);
  if (!deprecated) return { stability: level };
  const since = isoDay(deprecated.since, "since", id), sunset = isoDay(deprecated.sunset, "sunset", id);
  if (sunset <= since) throw badRequest("operation_lifecycle_invalid", `${id}: deprecated.sunset must come after deprecated.since.`);
  if (level === "stable" && sunset < earliestStableSunset(since)) throw badRequest("operation_lifecycle_invalid", `${id}: a stable version's sunset is at least ${STABLE_SUNSET_MONTHS} months after it is deprecated (${earliestStableSunset(since)} or later).`);
  return { stability: level, deprecated: { since, sunset, ...(deprecated.replacement ? { replacement: String(deprecated.replacement) } : {}), ...(deprecated.note ? { note: String(deprecated.note) } : {}) } };
}

/** A version is sunset from the start of the day after its sunset date (UTC). */
export function isSunset(lifecycle: Lifecycle | undefined, now = new Date()): boolean {
  return !!lifecycle?.deprecated && now.toISOString().slice(0, 10) > lifecycle.deprecated.sunset;
}

/** Newest first: versions compare numerically where they are numbers ("10" after "2"). */
export function compareVersions(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true });
}
