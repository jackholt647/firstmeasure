/** Facts of one job as facts.ts reads them, written by hand, for tests of the pure calculations (figures.ts, cashflow.ts). */
import type { PayrollCost, ProjectMoney } from "../../financials/facts.js";

export const TODAY = "2026-07-15";
export type Row = Record<string, unknown>;

let next = 0;
export const row = (more: Row): Row => ({ id: `row_${next += 1}`, project_id: "p1", created_at: "2026-07-01T15:00:00.000Z", ...more });
export const amount = (amount_cents: number, more: Row = {}) => row({ amount_cents, allocated_cents: 0, direction: "inbound", status: "due", due_rule: "date", ...more });
export const invoice = (id: string, total_cents: number, obligation_ids: string[], more: Row = {}) => row({ id, total_cents, obligation_ids, status: "due", due_date: "2026-07-20", ...more });
export const paid = (amount_cents: number, more: Row = {}) => row({ amount_cents, direction: "inbound", kind: "customer_payment", status: "settled", received_at: "2026-07-05T15:00:00.000Z", ...more });
export const refund = (of: string, amount_cents: number, more: Row = {}, metadata: Row = {}) => row({ amount_cents, direction: "outbound", kind: "customer_refund", status: "settled", received_at: "2026-07-10T15:00:00.000Z", metadata: { related_payment_id: of, ...metadata }, ...more });
export const list = (id: string, planned_cents: number, more: Row = {}) => row({ id, resource_type: "material", status: "active", planned_cents, paid_cents: 0, ...more });
export const bill = (amount_cents: number, more: Row = {}) => row({ amount_cents, paid_cents: 0, status: "open", kind: "materials", vendor: { name: "ABC Supply" }, bill_date: "2026-07-02", ...more });
/** As facts.ts reduces it. */
export const receipt = (total_cents: number, more: Row = {}) => row({ status: "applied", total_cents, currency: "USD", credit: false, vendor_name: "ABC Supply Co.", purchase_date: "2026-07-03", target_keys: [], snapshots: [], own_money: false, ...more });
export const on = (id: string) => [`scope_resource_list:${id}`];
export const pay = (type: PayrollCost["type"], cents: number, state: PayrollCost["state"] = "accrued"): PayrollCost => ({ type, state, cents, day: "2026-07-06" });

export function job(parts: Partial<Record<keyof ProjectMoney, unknown>> = {}, open = true): ProjectMoney {
  return {
    project: { id: "p1", title: "Roof", address: "", customer: "", contact_id: "", branch_id: "default", open, status: "", created_at: "", window: { start: "", end: "", deliveries: [], scheduled: false }, retainage_percent: 0, access: {} },
    schedules: [], obligations: [], payments: [], allocations: [], payables: [], disbursements: [], invoices: [], credits: [], disputes: [], expenses: [], overrides: [], receipts: [], lists: [], orders: [], payouts: [], payroll: [], categories: [], timeZone: "America/New_York",
    ...parts
  } as ProjectMoney;
}
