import type { HowToEntry } from "../types.js";

// Exercised in tests/payments-bills.test.ts. The screens that show the same: docs/architecture/financials-app.md.
export const payBills: HowToEntry = {
  id: "pay_bills",
  title: "Money out: enter a vendor bill, pay it, add an expense, see what is due",
  use_when: "The user asks what the company has to pay, to enter or change a bill from a vendor or supplier, to record that a bill was paid, or to add a cost to a job.",
  keywords: ["bill", "bills", "vendor", "supplier", "accounts payable", "owe", "due this week", "pay a bill", "expense", "cost", "spent", "undo payment"],
  steps: [
    {
      title: "See what is due",
      detail: "financials.records with { direction: \"out\", types: [\"bill\"], states: [\"open\", \"partial\", \"overdue\"], sort: \"due\", dir: \"asc\" }; add through and date_field \"due\" for \"this week\". Show it with the widget financials.list ({ direction: \"out\", list: \"to_pay\" }).",
      refs: { data: ["financials.records"], tools: ["platform_show_widget"] }
    },
    {
      title: "Enter the bill",
      detail: "Find the vendor with payments.vendors.list and make one with payments.vendor.create only when there is none by that name. Then payments.bill.create with the vendor, amount, due date and bill number, and the project when it is for a job. A picture or PDF of the bill they attached: file it as in the how-to file_receipts_from_chat. The same cost is entered once: look for a receipt or material order of the same vendor and amount on that project first, and ask when there is one.",
      refs: { actions: ["payments.vendors.list", "payments.vendor.create", "payments.bill.create", "payments.bill.update"], data: ["financials.records"] }
    },
    {
      title: "Say it was paid",
      detail: "payments.bill.pay records a payment in full or in part, with its day, method and check number. FirstMate does not send the money: say it is recorded as paid. A payment entered by mistake: payments.bill.payment.undo. A bill that should not be there: payments.bill.void.",
      refs: { actions: ["payments.bill.pay", "payments.bill.payment.undo", "payments.bill.void"] }
    },
    {
      title: "Add a cost that is already paid",
      detail: "payments.expense.create with the project, amount, day and category. With a receipt, file the receipt instead: the cost comes from it.",
      refs: { actions: ["payments.expense.create"] }
    }
  ],
  notes: ["Vendor bills go to QuickBooks by themselves when it is connected. Pay for our own people is Payroll's: how-to payroll_run."]
};
