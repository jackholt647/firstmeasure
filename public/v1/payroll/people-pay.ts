/**
 * What each person earned and was paid in a span of days (the People tab's period, `payroll.people_pay`).
 *
 * - `earned_cents`: everything posted for days in `from`..`through`: a correction counts on the day of what it corrects,
 *   not the day it was found, and a weekly rule's earning on the week's last day, as `timesheet_pay` has them. A payment
 *   recorded outside a pay run is not an earning. Projected pay is left out.
 * - `paid_cents`: what paid pay runs paid on pay dates in the span, and payments recorded outside a pay run by the day
 *   they were made.
 *
 * What someone is owed has no span: it is what stands today (service.ts `owedByPayee`).
 */
import type { PayrollPayeeRef } from "./schemas.js";
import { asObject, cleanText, getPayrollDatabase, type JsonObject } from "./storage.js";

export type PersonPay = { payee: PayrollPayeeRef; currency: string; earned_cents: number; paid_cents: number };

const parsed = (value: unknown): JsonObject => { if (typeof value !== "string") return asObject(value); try { return asObject(JSON.parse(value)); } catch { return {}; } };

export async function peoplePay(orgId: string, span: { from: string; through: string }): Promise<PersonPay[]> {
  const inside = (day: unknown) => { const at = cleanText(day).slice(0, 10); return !!at && at >= span.from && at <= span.through; };
  const people = new Map<string, PersonPay>();
  const of = (row: JsonObject) => {
    const key = `${cleanText(row.payee_type)}:${cleanText(row.payee_id)}`;
    if (!people.has(key)) people.set(key, { payee: { type: cleanText(row.payee_type), id: cleanText(row.payee_id), name: cleanText(row.payee_name), worker_type: cleanText(row.worker_type) } as PayrollPayeeRef, currency: cleanText(row.currency || "USD"), earned_cents: 0, paid_cents: 0 });
    return people.get(key)!;
  };
  // Nothing is posted before it is earned, except that a week's hours are posted during the week they are dated the end
  // of, so what is dated well before the span cannot belong to it.
  const since = new Date(Date.parse(`${span.from}T00:00:00Z`) - 31 * 86_400_000).toISOString();
  const entries = await getPayrollDatabase().prepare(`SELECT payee_type, payee_id, payee_name, worker_type, currency, subgroup, amount_cents, worked_at, completed_at, eligible_at, metadata_json
    FROM payroll_ledger_entries WHERE organization_id=? AND state='accrued' AND (eligible_at>=? OR subgroup='off_cycle') ORDER BY eligible_at, id`).all(orgId, since);
  for (const row of entries.map(asObject)) {
    const metadata = parsed(row.metadata_json), outside = asObject(metadata.off_cycle_payment);
    if (cleanText(row.subgroup) === "off_cycle" && Object.keys(outside).length) {
      if (inside(outside.paid_on)) of(row).paid_cents -= Number(row.amount_cents || 0);
    } else if (inside(asObject(metadata.pay_rule).earned_on || row.worked_at || row.completed_at || row.eligible_at)) of(row).earned_cents += Number(row.amount_cents || 0);
  }
  const paid = await getPayrollDatabase().prepare(`SELECT i.payee_type, i.payee_id, i.payee_name, i.worker_type, b.currency, i.net_cents
    FROM payroll_batches b JOIN payroll_batch_items i ON i.batch_id=b.id AND i.organization_id=b.organization_id
    WHERE b.organization_id=? AND b.status<>'void' AND (b.status='paid' OR i.status='paid') AND b.pay_date>=? AND b.pay_date<=? ORDER BY b.pay_date, i.id`).all(orgId, span.from, span.through);
  for (const row of paid.map(asObject)) of(row).paid_cents += Number(row.net_cents || 0);
  return [...people.values()].filter((row) => row.earned_cents || row.paid_cents);
}
