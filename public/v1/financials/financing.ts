/** Where a customer's loan stands beside the project's money (docs/architecture/financing.md, "Funding"). Worked out, never stored. */
import type { JsonObject } from "../platform/storage.js";
import type { ProjectMoney } from "./facts.js";
import { isRefund, paymentDay, receivables, wasReceived } from "./figures.js";
import type { RecordState } from "./query.js";
import type { FinanceRecord, RecordAction, Row } from "./records.js";
import { dayIn, sum, text } from "./values.js";

const WORDS: Record<string, RecordState> = { opened: "opened", applied: "submitted", funded: "funded", check: "check", closed: "void" };

/** What the project still owes: its open invoices, and what is scheduled and not on one. */
export function owedOnProject(money: ProjectMoney, today: string) {
  const { invoices, scheduled } = receivables(money, today);
  return sum(invoices, (row) => row.open_cents) + sum(scheduled, (row) => row.open_cents);
}
/** Funded, paid for since, and nothing left to pay is `paid`: there is nothing more to do about it. */
export function financingState(loan: JsonObject, money: ProjectMoney, today: string): RecordState {
  const state = WORDS[text(loan.state)] || "opened";
  if (state !== "funded") return state;
  const funded = dayIn(loan.funded_at, money.timeZone), paid = money.payments.some((payment) => !isRefund(payment) && wasReceived(payment) && paymentDay(payment, money.timeZone) >= funded);
  return paid && owedOnProject(money, today) === 0 ? "paid" : "funded";
}

/** What to ask the customer for: the open invoice due first (a draft is one), else the next amount nobody has invoiced, else nothing yet. What is retained waits for the work, not for a loan. */
export function toCollect(rows: Row[]): Row | undefined {
  const first = (found: Row[]) => found.sort((a, b) => (a.record.due_date || "9999").localeCompare(b.record.due_date || "9999") || a.record.id.localeCompare(b.record.id))[0];
  return first(rows.filter(({ record }) => record.type === "invoice" && record.open_cents > 0)) || first(rows.filter(({ record }) => record.type === "scheduled" && record.kind !== "retainage" && record.can.includes("invoice")));
}
/** What can be done about a loan, and on which record: getting paid when it was funded, and what the customer said when the lender did not say it. */
export function financingSteps(state: RecordState, next: Row | undefined): Pick<FinanceRecord, "can" | "next" | "next_id"> {
  const can: RecordAction[] = state === "funded" ? [next?.record.type === "invoice" ? "send" : "invoice", "close"] : state === "void" ? ["reopen"] : state === "paid" ? [] : ["funded", "close"];
  return { can, next: can.find((action) => ["send", "invoice", "funded"].includes(action)) || "", ...(state === "funded" && next ? { next_id: next.record.id } : {}) };
}
/** The customer was asked for the money since the loan came through: it is their turn, and a late invoice is in Overdue. */
export function askedSince(loan: JsonObject, next: Row | undefined) {
  if (next?.record.type !== "invoice") return false;
  return [next.item.sent_at, next.item.portal_published_at].some((at) => !!text(at) && Date.parse(text(at)) >= Date.parse(text(loan.funded_at)));
}
