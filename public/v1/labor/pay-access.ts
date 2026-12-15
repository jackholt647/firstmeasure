import { forbidden } from "../platform/errors.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";

/**
 * Who sees pay rates (docs/architecture/pay-sheets.md, "Who sees rates"; Jack, 2026-12-14). What one assignee is paid
 * needs the payroll permission, in FirstMate and through the API alike. People who build labor lists keep seeing the
 * sheets (their inputs, lines and kinds of work) without the amounts, and job totals stay as they are. Changing a sheet
 * or a crew's pay needs the same permission, because a sheet saved without its rates would lose them.
 *
 * Published exports and actions mark the same fields with `"x-fm-requires-permission": "manage_payroll"`
 * (platform/publication/sensitive.ts); these helpers do it for the editor's own routes.
 */
export const PAY_PERMISSION = "manage_payroll";

/** Whether this person may see and change pay rates. A request without a person (automations, the platform) may. */
export function seesPay(auth: PlatformAuthContext | null | undefined): boolean {
  return !auth || hasPermission(auth, PAY_PERMISSION);
}

export function requirePayAccess(auth: PlatformAuthContext | null | undefined): void {
  if (!seesPay(auth)) throw forbidden("pay_rates_payroll_required", "Pay rates need payroll access. Ask someone with payroll access to change this pay sheet.");
}

type Obj = Record<string, unknown>;
const isObject = (value: unknown): value is Obj => !!value && typeof value === "object" && !Array.isArray(value);
const without = (value: unknown, keys: string[]) => {
  if (!isObject(value)) return value;
  const out: Obj = { ...value };
  for (const key of keys) delete out[key];
  return out;
};

/** A pay sheet as this person may see it: without its rates and minimums, saying so (`rates_withheld`), unless they may. */
export function sheetForViewer<T>(sheet: T, auth: PlatformAuthContext | null | undefined): T {
  if (seesPay(auth) || !isObject(sheet)) return sheet;
  return {
    ...sheet,
    entries: Array.isArray(sheet.entries) ? sheet.entries.map((entry) => without(entry, ["rate_cents", "minimum_cents"])) : sheet.entries,
    equipment: Array.isArray(sheet.equipment) ? sheet.equipment.map((item) => without(item, ["rate_cents"])) : sheet.equipment,
    rates_withheld: true
  } as T;
}

/** An evaluation as this person may see it: each line's rate removed (amounts and totals stay), unless they may. */
export function evaluationForViewer<T>(evaluation: T, auth: PlatformAuthContext | null | undefined): T {
  if (seesPay(auth) || !isObject(evaluation)) return evaluation;
  return { ...evaluation, lines: Array.isArray(evaluation.lines) ? evaluation.lines.map((line) => without(line, ["rate_cents"])) : evaluation.lines, rates_withheld: true } as T;
}
