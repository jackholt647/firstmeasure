import type { HowToEntry } from "../types.js";

// Recording, and the next run taking it off, are exercised in tests/payroll-back-pay-payments.test.ts.
export const recordPaymentAlreadyMade: HowToEntry = {
  id: "record_payment_already_made",
  title: "Record a payment already made outside a pay run: an advance, cash, a check",
  use_when: "The user says someone was already paid (\"I gave Chris 100 cash\", \"we paid Sam by check\", \"I already paid them some of it\") or got an advance on their pay.",
  keywords: ["advance", "already paid", "paid cash", "paid by check", "off cycle", "outside payroll", "back pay paid", "undo recorded payment"],
  steps: [
    {
      title: "Know who, how much, when and for what",
      detail: "Who and how much must be the user's: ask for whichever is missing. Find the person with search_platform (types \"person\"): their `ref` is the payee. The day is today unless they said another. Then read payroll.records with args { payee_type, payee_id, states [\"accrued\"] } for the kinds of earning still owed to them (hourly, commission...): use the one they named, or the only one owed. Several and none named: ask which.",
      refs: { data: ["payroll.records"], tools: ["assistant.search_platform"] }
    },
    {
      title: "Record it once",
      detail: "Call payroll.offCycle.record with the payee, kind, amount_cents, paid_on, a `reference` such as a check number when they gave one and a short `note`. It pays nobody: say it is recorded and that the next pay run takes it off. To undo one, payroll.offCycle.list gives its id for payroll.offCycle.remove.",
      refs: { actions: ["payroll.offCycle.record", "payroll.offCycle.list", "payroll.offCycle.remove"] }
    }
  ],
  notes: ["When payroll.attention lists `back_pay` for the person and that is what was paid, give its id as entry_id with its kind and whole amount instead."]
};
