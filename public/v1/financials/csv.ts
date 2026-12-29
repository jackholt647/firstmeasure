/** A list as a file for a spreadsheet: the whole list, not the page on screen. */
import type { FinanceRecord } from "./records.js";
import type { RecordState, RecordType } from "./query.js";
import type { JobRow } from "./jobs.js";

const TYPES: Record<RecordType, string> = { invoice: "Invoice", scheduled: "Scheduled payment", payment: "Payment", refund: "Refund", credit: "Credit", payout: "Payout", dispute: "Dispute", bill: "Bill", expense: "Expense", receipt: "Receipt", financing: "Financing" };
export const STATES: Partial<Record<RecordState, string>> = { partial: "Part paid", part_refunded: "Part refunded", on_the_way: "On the way", arrived: "In the bank", needs_response: "Needs a response", ready: "Ready to invoice", review: "To review", submitted: "Applied", check: "Check with customer" };
export const METHODS: Record<string, string> = { ach: "Bank transfer" };
export const spoken = (word: string) => word ? word[0]!.toUpperCase() + word.slice(1).replace(/_/g, " ") : "";
export const money = (cents: number | null) => cents == null ? "" : (cents / 100).toFixed(2);

/** Text a spreadsheet would run as a formula starts with a quote mark instead. Our own numbers and dates are safe as they are. */
function cell(value: string | number) {
  let words = String(value ?? "");
  if (typeof value === "string" && /^[=+\-@\t\r\n]/.test(words) && !/^-?\d+(\.\d+)?$/.test(words)) words = `'${words}`;
  return /[",\r\n]/.test(words) ? `"${words.replace(/"/g, "\"\"")}"` : words;
}
export const file = (columns: string[], rows: Array<Array<string | number>>) => `\uFEFF${[columns, ...rows].map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;

export const recordsCsv = (records: FinanceRecord[]) => file(
  ["Date", "Type", "Number", "Name", "Description", "Project", "Address", "Due", "Status", "Days late", "Method", "Category", "Amount", "Open", "Currency", "Note", "QuickBooks"],
  records.map((record) => [
    record.date, record.kind === "writeoff" ? "Write-off" : record.kind === "retainage" ? "Retainage" : TYPES[record.type], record.number, record.party?.name || "", record.title, record.project?.title || "", record.project?.address || "", record.due_date, STATES[record.state] || spoken(record.state),
    record.days_late || "", [METHODS[record.method] || spoken(record.method), record.method_detail].filter(Boolean).join(" "), record.category, money(record.amount_cents), money(record.open_cents), record.currency, record.memo, record.quickbooks ? spoken(record.quickbooks.state) : ""
  ])
);
export const jobsCsv = (jobs: JobRow[]) => file(
  ["Project", "Customer", "Address", "Status", "Start", "End", "Contract", "Collected", "Owed", "To invoice", "Expected cost", "Cost to date", "Expected profit", "Margin %"],
  jobs.map((job) => [job.project.title, job.party?.name || "", job.project.address, spoken(job.state), job.window.start, job.window.end, money(job.contract_cents), money(job.collected_cents), money(job.owed_cents), money(job.to_invoice_cents), money(job.cost_cents), money(job.cost_to_date_cents), money(job.profit_cents), job.margin == null ? "" : (job.margin * 100).toFixed(1)])
);
