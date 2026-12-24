import { FirstMeasureError } from "./errors.js";
import { pricingContext } from "./pricing_config.js";

/**
 * Christmas 2026: closed 8 PM December 24 to 8 AM December 26, Pacific. Standard orders are still taken and are
 * timed from the reopening; nothing can be expedited. It starts and ends by itself. The order window shows the same
 * hours from REPORT_CLOSURE in libraries/apps/project-request/app.js: change both together.
 */
export const ORDER_CLOSURE = Object.freeze({
  starts: Date.parse("2026-12-24T20:00:00-08:00"),
  ends: Date.parse("2026-12-26T08:00:00-08:00")
});

export function orderingClosed(now: Date = pricingContext.getStore()?.now ?? new Date()) {
  return now.getTime() >= ORDER_CLOSURE.starts && now.getTime() < ORDER_CLOSURE.ends;
}

/** When work on an order placed now begins: at once, or when we reopen. */
export function orderWorkStart(now: Date) {
  return orderingClosed(now) ? new Date(ORDER_CLOSURE.ends) : now;
}

export function assertExpeditingOpen() {
  if (orderingClosed()) throw new FirstMeasureError("expediting_closed", 409,
    "Expediting is unavailable while we’re closed for Christmas. Choose standard delivery; we reopen Saturday, December 26 at 8:00 AM Pacific.");
}
