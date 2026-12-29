/** Where a customer's loan stands beside the project's money (docs/architecture/financing.md, "Funding"). Worked out, never stored. */
import type { JsonObject } from "../platform/storage.js";
import type { ProjectMoney } from "./facts.js";
import { isRefund, receivables, wasReceived } from "./figures.js";
import type { RecordState } from "./query.js";
import { sum, text } from "./values.js";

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
  const funded = text(loan.funded_at), paid = money.payments.some((payment) => !isRefund(payment) && wasReceived(payment) && text(payment.received_at || payment.settled_at || payment.created_at) >= funded);
  return paid && owedOnProject(money, today) === 0 ? "paid" : "funded";
}
