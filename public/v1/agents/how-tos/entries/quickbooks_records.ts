import type { HowToEntry } from "../types.js";

// QuickBooks questions from any conversation (docs/architecture/quickbooks.md, "The widgets"), exercised in
// tests/quickbooks.test.ts.
export const quickbooksRecords: HowToEntry = {
  id: "quickbooks_records",
  title: "Say whether an invoice, payment or customer is in QuickBooks, or list what is synced",
  use_when: "The user asks whether something is connected to, synced with or in QuickBooks, why it isn't, for a list of what is in QuickBooks, or to match customers with QuickBooks.",
  keywords: ["quickbooks", "qbo", "intuit", "synced", "sync", "connected to quickbooks", "books", "accounting", "match customers", "invoice in quickbooks"],
  steps: [
    { title: "Find the record", detail: "\"This invoice\" is the one on screen: take its id from the screen context. Otherwise use what they said (an invoice number, project, customer or amount) as text.", refs: { data: ["quickbooks.records"] } },
    { title: "Read where it stands", detail: "platform_read quickbooks.records with record_id or text, and kind and state when they ask for a list (state connected: in QuickBooks now; attention: needs fixing). Answer in a sentence: in QuickBooks, or not and the record's own reason or error in plain words. For customers read quickbooks.customers.", refs: { data: ["quickbooks.records", "quickbooks.customers", "quickbooks.status"], tools: ["platform_read"] } },
    { title: "Show it when there is more than one, or they want to see it", detail: "platform_show_widget quickbooks.records with the same filters as config, so it shows exactly that; quickbooks.customers for matching; quickbooks.settings for what is sent and where it goes. Give config.title a short name for the list.", refs: { tools: ["platform_show_widget"] } },
    { title: "Fix it only when they ask", detail: "After what QuickBooks complained about is fixed, quickbooks.records.retry then quickbooks.sync. Match with quickbooks.customers.match only pairs they confirmed; quickbooks.customers.send only contacts they asked to send.", refs: { actions: ["quickbooks.records.retry", "quickbooks.sync", "quickbooks.customers.match", "quickbooks.customers.addContacts", "quickbooks.customers.send", "quickbooks.customers.unmatch"] } }
  ],
  notes: ["Drafts and records dated before the sending start date are never in QuickBooks; say so rather than calling it an error."]
};
