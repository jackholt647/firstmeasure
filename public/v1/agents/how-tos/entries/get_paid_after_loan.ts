import type { HowToEntry } from "../types.js";

// Who is told, what `send` and `invoice` act on and when it leaves the list: tests/financials-attention.test.ts.
// How a loan is followed and what is never kept: docs/architecture/financing.md, "Funding".
export const getPaidAfterLoan: HowToEntry = {
  id: "get_paid_after_loan",
  title: "A customer's loan came through: get paid",
  use_when: "The user says a customer's financing or loan was approved, funded or came through, asks where a customer's financing stands, or got a notice that a loan was funded.",
  keywords: ["loan", "financing", "financed", "funded", "loan came through", "lender", "upstart", "heloc", "personal loan", "pay with financing", "approved for financing"],
  steps: [
    {
      title: "See where the loan stands",
      detail: "Read financials.records with args { types: [\"financing\"] }, with a project target for one job, or show it with the widget financials.list ({ direction: \"in\", list: \"financing\" }). States: opened (looked at an offer), submitted (applied), funded (the lender paid the customer), check (the lender took that back), paid. Nothing there means the customer did not agree to share it, or never opened an offer: say so and ask what the customer told them.",
      refs: { data: ["financials.records"], tools: ["platform_show_widget"] }
    },
    {
      title: "Mark it funded when the customer says so",
      detail: "The lender's notice usually does this by itself. When the user says the customer has the money and it is still opened, submitted or check, call financing.record.funded with the financing_id (the record's id without \"financing:\"). Only on somebody's word, never on a guess.",
      refs: { actions: ["financing.record.funded"] }
    },
    {
      title: "Ask the customer for the money",
      detail: "Read financials.record for the loan: `financing.owed_cents` is what the project still owes, and `record.next_id` the invoice or scheduled payment due first. An invoice: say who it goes to and for how much, and send it with payments.invoice.send once the user said to. A scheduled payment: payments.invoices.batch.send for that project makes and sends its invoice. No next_id: nothing is ready to invoice, so open the form with the widget financials.form ({ form: \"invoice\" }, project target).",
      refs: { data: ["financials.record"], actions: ["payments.invoice.send", "payments.invoices.batch.send"], tools: ["platform_show_widget"] }
    },
    {
      title: "Record the payment when it arrives",
      detail: "The money is the customer's until they pay it. When they pay by card or bank on the invoice it is recorded by itself; a check or a transfer is payments.payment.record. The loan then shows as paid once nothing is left to pay.",
      refs: { actions: ["payments.payment.record"] }
    },
    {
      title: "Put away one that came to nothing",
      detail: "financing.record.close takes it off the list and financing.record.reopen brings it back. Neither tells the customer or the lender anything.",
      refs: { actions: ["financing.record.close", "financing.record.reopen"] }
    }
  ],
  notes: [
    "A funded loan is money the customer has, never money received: do not count it as paid, collected or income.",
    "FirstMate never knows the amount, the rate or whether a customer was refused. Do not guess at any of them, and do not quote rates or terms: the financing page has the lender's own words.",
    "Turning financing on or off on the customer portal, documents and emails is financing.settings.save, for someone who manages the company's settings."
  ]
};
