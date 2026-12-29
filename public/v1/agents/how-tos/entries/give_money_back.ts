import type { HowToEntry } from "../types.js";

// Exercised in tests/payments-refunds.test.ts and tests/payments-credits.test.ts.
export const giveMoneyBack: HowToEntry = {
  id: "give_money_back",
  title: "Give money back or owe less: refund, credit, write-off, void",
  use_when: "The user asks to refund a customer, take something off what they owe, give a credit, write off money that will not come, or cancel an invoice.",
  keywords: ["refund", "money back", "credit", "credit memo", "discount", "write off", "bad debt", "void", "cancel invoice", "goodwill"],
  steps: [
    {
      title: "Choose which of the four it is",
      detail: "The customer paid and gets money back: a refund, of that payment. They still owe and should owe less: a credit on the invoice. They will never pay: a write-off, which closes the invoice. The invoice was wrong and nobody paid any of it: void it. When the words fit two of these, ask which.",
      refs: { data: ["financials.records", "financials.record"] }
    },
    {
      title: "Refund",
      detail: "Read the payment with financials.record: `can` holds refund only while there is something left to give back. Say who, how much and how it goes back (a card refund reaches the card in some days; cash and checks are given back by hand and only recorded), and call payments.payment.refund only on the user's clear yes to that amount. An answer that is not certain is not a failure: say it is being checked, never send it again.",
      refs: { data: ["financials.record"], actions: ["payments.payment.refund"] }
    },
    {
      title: "Credit or write-off",
      detail: "payments.credit.create on the invoice (or on the project, to use later with payments.credit.apply), kind credit or writeoff, with the reason in the user's words. payments.credit.void puts it back.",
      refs: { actions: ["payments.credit.create", "payments.credit.apply", "payments.credit.void"] }
    },
    {
      title: "Void",
      detail: "payments.invoice.void for an invoice with no payment on it. One that was partly paid is not voided: refund or credit it.",
      refs: { actions: ["payments.invoice.void"] }
    }
  ],
  notes: ["These need the permission to refund payments. A refusal means the user may not do it: say who can."]
};
