import type { HowToEntry } from "../types.js";

// Sending, reminding and recording are exercised in tests/invoice-batches.test.ts and tests/payments-reminders.test.ts.
// The screens that show the same: docs/architecture/financials-app.md.
export const getPaid: HowToEntry = {
  id: "get_paid",
  title: "Get paid: invoice jobs, send, remind who is late, record or take a payment, send a statement",
  use_when: "The user asks who owes money, to invoice a job or everything that is ready, to remind or chase customers, to record or take a payment, or to send a customer their statement.",
  keywords: ["invoice", "bill the customer", "who owes us", "overdue", "late", "remind", "reminder", "chase", "collect", "payment", "paid by check", "cash", "card", "deposit", "statement", "account", "accounts receivable"],
  steps: [
    {
      title: "See what is owed and what is ready",
      detail: "Read financials.attention for what needs doing, or financials.records with args { direction: \"in\" } and types or states for one question: states [\"overdue\"] is who is late, types [\"scheduled\"] with states [\"ready\", \"overdue\"] is what can be invoiced now. `totals` counts every match. For one job use a project target. Show the list with the widget financials.list ({ direction: \"in\", list: \"overdue\" }), not a table you type.",
      refs: { data: ["financials.attention", "financials.records", "financials.summary"], tools: ["platform_show_widget"] }
    },
    {
      title: "Invoice what is due",
      detail: "For one or many jobs read payments.invoices.billable, say who would get an invoice and for how much, and call payments.invoices.batch.send once the user said to send. It makes and emails each invoice and answers per project: say which did not go and why (no email address is the usual reason). A deposit or an amount that is not on the job's payment schedule: open the form with the widget financials.form ({ form: \"invoice\" }, project target).",
      refs: { actions: ["payments.invoices.billable", "payments.invoices.batch.send"], tools: ["platform_show_widget"] }
    },
    {
      title: "Remind who is late",
      detail: "payments.invoices.remind takes the invoice ids, one or many, and answers for each: sent, or why not. Asked to remind everyone who is overdue, that is the go-ahead: read the overdue invoices, remind them all, then say how many went and name the ones that did not. For reminders by themselves from now on, payments.reminders.save turns them on: it starts off, so ask before you do.",
      refs: { data: ["financials.records"], actions: ["payments.invoices.remind", "payments.reminders.read", "payments.reminders.save"] }
    },
    {
      title: "Record a payment that already happened",
      detail: "Cash, a check or a transfer the customer already made: payments.payment.record with the project, the amount, the method, the day and the check number when they gave one. It goes to the oldest open amount unless they named an invoice. Never record a payment nobody said was received.",
      refs: { actions: ["payments.payment.record"] }
    },
    {
      title: "Take a card or bank payment",
      detail: "You never see or type a card number. Open the form in the conversation with the widget financials.form ({ form: \"payment\" }, project target): the person or their customer types it there. When payments are not set up, financials.attention says `payments_setup`: offer payments.setup.start.",
      refs: { tools: ["platform_show_widget"], actions: ["payments.setup.start"] }
    },
    {
      title: "Send a statement",
      detail: "payments.statement.read shows a customer's opening balance, invoices, payments and what is left for a period; payments.statement.email sends it. Say the closing balance and the address it goes to before sending.",
      refs: { actions: ["payments.statement.read", "payments.statement.email"] }
    }
  ],
  notes: [
    "Say amounts as the reads give them. Never add records up yourself: `totals` and financials.summary have the sums.",
    "Sending to customers happens only when the user asked for it in this conversation."
  ]
};
