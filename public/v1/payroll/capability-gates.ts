/**
 * Which organization switches the time clock's management and the pay engine belong to
 * (docs/architecture/timesheets.md). One home so a route, a published export and an action never disagree.
 *
 * - Timesheets (everyone's shifts, approving, fixing, rejecting) are Payroll's or the Timesheets app's.
 * - Pay (pay rules, earnings, the ledger, payments made outside a pay run) is Payroll's, or Timesheets' Pay for hours:
 *   the same rules and ledger, so an organization without Payroll still sees what approved hours are worth.
 *
 * "a|b" means either switch being on is enough (`can` in platform/auth.ts).
 */
export const TIMESHEETS_CAPABILITY = "apps.payroll|apps.timesheets";
export const PAY_CAPABILITY = "apps.payroll|timesheets.hours_pay";
