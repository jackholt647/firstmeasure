import type { HowToEntry } from "../types.js";

export const moneyQuestions: HowToEntry = {
  id: "money_questions",
  title: "Answer money questions: profit, cash, which jobs make or lose money, what was spent",
  use_when: "The user asks how the company or a job is doing, about profit, margin, cash, costs, spending, sales tax or whether there is enough money.",
  keywords: ["profit", "margin", "losing money", "cash", "cash flow", "enough money", "how did we do", "revenue", "costs", "over budget", "spent", "sales tax", "retainage"],
  steps: [
    {
      title: "Read the figure, never work it out",
      detail: "financials.summary with from and through has the company's collected, spent, profit, owed, to pay and cash; with a project target, one job's contract, costs planned and to date, and profit expected and to date. Those two profits are different things: say which one you mean. Null is not known: say why (`cash_unknown`, no costs entered), never $0.",
      refs: { data: ["financials.summary"] }
    },
    {
      title: "Compare jobs",
      detail: "financials.jobs: { result: \"loss\" } for the ones losing money, sort margin or profit for best and worst. `totals.cost_unknown` is how many jobs are not in the sum because nobody entered a cost: mention it when there are any. Show it with the widget financials.jobs.",
      refs: { data: ["financials.jobs"], tools: ["platform_show_widget"] }
    },
    {
      title: "Look ahead",
      detail: "financials.cash_flow from today: what is certain and what is expected, and the balance when a balance to start from is set in Financials › Settings. Show it with the widget financials.overview.",
      refs: { data: ["financials.cash_flow"], tools: ["platform_show_widget"] }
    },
    {
      title: "Spending, tax and retainage",
      detail: "Spending by kind: financials.records with { direction: \"out\", category, from, through } and its `totals`. Sales tax collected by rate and period: payments.salesTax.report. What customers hold back until a job is finished: payments.retainage.read.",
      refs: { data: ["financials.records"], actions: ["payments.salesTax.report", "payments.retainage.read"] }
    }
  ],
  notes: ["The books are QuickBooks'. These are job figures: do not give them as tax or accounting advice."]
};
