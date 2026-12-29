import type { HowToEntry } from "../types.js";

// Filing receipts a person hands the assistant (GP-595, payments/receipt-publication.ts), exercised in
// tests/publication-receipts.test.ts and tests/assistant-api.test.ts.
export const fileReceiptsFromChat: HowToEntry = {
  id: "file_receipts_from_chat",
  title: "File receipts the person attached in the conversation",
  use_when: "The user attaches pictures or PDFs of receipts or invoices and asks to file, upload, submit or log them, to be paid back for them, or to put them on a project's costs.",
  keywords: ["receipt", "receipts", "invoice", "expense", "reimburse", "reimbursement", "paid back", "upload", "file these", "categorize"],
  steps: [
    {
      title: "Find the attached files",
      detail: "Each attachment is listed with the person's message as [Attached files: name (type, media_id ...)]. One receipt per file; if a picture is not a receipt, say so and skip it."
    },
    {
      title: "File each receipt",
      detail: "Call platform_invoke receipts.file once per file with target { scope: \"organization\", organizationId } and input { media_id }. Add project_id when they named the job (find it with search_platform). Add title or total_cents only when they said them: the receipt is read for vendor, total, date and lines. Add reimbursement { funding_source: \"personal\" } only when they said they paid with their own money (\"company_card\" when they used a company card). A refusal (no receipt upload permission, a project they are not assigned to) means they may not do that: tell them, do not try another way.",
      refs: { actions: ["receipts.file"], tools: ["platform_invoke", "assistant.search_platform"] }
    },
    {
      title: "Ask to be paid back later",
      detail: "For a receipt already filed, receipts.reimbursement.request with target.id the receipt id. Find their receipts with receipts.list. The office approves or declines it on the receipt, in Financials › Money out; the assistant never approves a reimbursement, for anyone.",
      refs: { actions: ["receipts.reimbursement.request", "receipts.list"] }
    },
    {
      title: "Office: fix, attach and categorize",
      detail: "Someone who manages projects can correct what was read (receipts.receipt.update), attach a receipt without a project (receipts.receipt.assignProject) and put it on the project's expense lists (receipts.receipt.categorize with target_keys from receipts.expenseLists, or the receipt's suggested_expense_lists with accepted_suggestion true).",
      refs: { actions: ["receipts.receipt.update", "receipts.receipt.assignProject", "receipts.receipt.categorize", "receipts.expenseLists"] }
    },
    {
      title: "Report what was filed",
      detail: "List each receipt with its title, total and project, any reimbursement status or reimbursement_error, and point out duplicate_of_receipt_id (filed before) and status needs_review (total not read: ask for it)."
    }
  ],
  notes: [
    "Every action runs as the person with the same checks as Financials: filing needs the upload receipts permission (or access to every project), a request needs the request reimbursements permission and their own receipt.",
    "Approving or paying a reimbursement is not an action the assistant has."
  ]
};
