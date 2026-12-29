import type { JsonObject } from "../../platform/storage.js";

/**
 * Document type registry — the "what kind of thing is this" layer.
 * Types are code registered under stable ids and referenced from data,
 * exactly like registerWorkAutomation in the work engine.
 */
export type DocumentTypeDefinition = {
  id: string;
  label: string;
  icon: string;
  param_schema: JsonObject;
  output_schema: JsonObject;
  default_theme_id?: string;
  /** Workflow attached to new instances when neither the caller nor the template picks one (types are bundles: contract + template + workflow). */
  default_workflow_id?: string;
  seeded_templates?: string[];
  behaviors?: { on_signed?: string[] };
  /**
   * Never the customer's (GP-231): kept out of their portal, and sent only as a PDF to the people the sender names
   * (a purchase order goes to its supplier), with no portal link.
   */
  private?: boolean;
  /** Not a document of a job, so not offered where a kind of document is chosen (marketing has its own tab). */
  apart?: boolean;
};

/** A document of this type is never shown or linked to the customer. */
export function documentTypeIsPrivate(id: unknown) {
  return documentType(String(id ?? ""))?.private === true;
}

const registry = new Map<string, DocumentTypeDefinition>();

export function registerDocumentType(id: string, definition: Omit<DocumentTypeDefinition, "id">) {
  const cleaned = String(id || "").trim().toLowerCase();
  if (!cleaned) throw new Error("registerDocumentType requires an id.");
  registry.set(cleaned, { ...definition, id: cleaned });
}

export function documentType(id: string): DocumentTypeDefinition | null {
  return registry.get(String(id || "").trim().toLowerCase()) || null;
}

export function listDocumentTypes(): DocumentTypeDefinition[] {
  return [...registry.values()].filter((type) => !type.apart);
}

// ---------------------------------------------------------------------------
// Built-in types (v1)
// ---------------------------------------------------------------------------

registerDocumentType("proposal", {
  label: "Proposal",
  icon: "fa-file-signature",
  param_schema: {
    project: { type: "entity", entity: "project" },
    customer: { type: "entity", entity: "contact" },
    scope_items: { type: "list", items: { type: "pricebook_line" } },
    // Measurements come from the project/scope by default — the creation flow
    // interpolates this at issue time so users never hand-enter them.
    measurements: { type: "measurements", label: "Measurements", default: "{{project.measurements}}" },
    payment_schedule: { type: "payment_schedule", label: "Payment schedule" },
    deposit_cents: { type: "currency", label: "Deposit" },
    hero_photo: { type: "media", kinds: ["image"], label: "Hero photo" },
    tax_percent: { type: "percent", label: "Tax percent" }
  },
  output_schema: {
    sig_customer: { type: "signature", required: true, signer: "customer" },
    selections: { type: "select", from_widget: "doc.line_items" },
    deposit_payment: { type: "payment", obligation: "deposit", required_for: "completed" }
  },
  default_theme_id: "thm_margin",
  // The roofing pack's itemized proposal; each proposal template pins its own workflow.
  seeded_templates: ["tpl_instant_roofing_detailed"],
  behaviors: { on_signed: ["scopes.activateFromProposal.v1", "payments.ensureReceivables.v1"] }
});

registerDocumentType("invoice", {
  label: "Invoice",
  icon: "fa-file-invoice-dollar",
  param_schema: {
    project: { type: "entity", entity: "project" },
    customer: { type: "entity", entity: "contact" },
    invoice_number: { type: "string" },
    issue_date: { type: "date" },
    due_date: { type: "date" },
    line_items: { type: "list", items: { type: "pricebook_line" } },
    tax_percent: { type: "percent" },
    amount_due_cents: { type: "currency" }
  },
  output_schema: {
    payment: { type: "payment", required_for: "completed" }
  },
  default_theme_id: "thm_margin",
  seeded_templates: ["tpl_invoice_default"]
});

registerDocumentType("change_order", {
  label: "Change Order",
  icon: "fa-pen-to-square",
  param_schema: {
    project: { type: "entity", entity: "project" },
    customer: { type: "entity", entity: "contact" },
    source_document_id: { type: "string" },
    reason: { type: "text" },
    scope_items: { type: "list", items: { type: "pricebook_line" } },
    amount_cents: { type: "currency" },
    payment_schedule: { type: "payment_schedule" }
  },
  // A change order is complete once approved; whether money is due on
  // approval is its payment schedule's business.
  output_schema: {
    sig_customer: { type: "signature", required: true, signer: "customer" },
    payment: { type: "payment" }
  },
  default_theme_id: "thm_margin",
  seeded_templates: ["tpl_change_order_default"],
  // Signed change orders APPEND obligations to the project's receivables —
  // contract total becomes base + change orders without touching the base
  // schedule (documents/receivables.ts picks append mode for this type).
  behaviors: { on_signed: ["payments.ensureReceivables.v1"] }
});

registerDocumentType("contract", {
  label: "Contract",
  icon: "fa-file-contract",
  param_schema: {
    project: { type: "entity", entity: "project" },
    customer: { type: "entity", entity: "contact" },
    body: { type: "text" },
    effective_date: { type: "date" }
  },
  output_schema: {
    sig_customer: { type: "signature", required: true, signer: "customer" },
    sig_company: { type: "signature", required: false, signer: "internal" }
  },
  default_theme_id: "thm_margin",
  seeded_templates: ["tpl_roofing_paper_upload"]
});

registerDocumentType("work_order", {
  label: "Work Order",
  icon: "fa-clipboard-list",
  param_schema: {
    project: { type: "entity", entity: "project" },
    customer: { type: "entity", entity: "contact" },
    scope_items: { type: "list", items: { type: "pricebook_line" } },
    scheduled_date: { type: "date" },
    crew_notes: { type: "text" }
  },
  output_schema: {
    sig_crew: { type: "signature", required: false, signer: "internal" }
  },
  default_theme_id: "thm_margin",
  seeded_templates: ["tpl_work_order_default"]
});

registerDocumentType("completion_certificate", {
  label: "Completion Certificate",
  icon: "fa-flag-checkered",
  param_schema: {
    project: { type: "entity", entity: "project" },
    customer: { type: "entity", entity: "contact" },
    completed_at: { type: "date", label: "Completion date" },
    work_summary: { type: "text", label: "Work completed" },
    punch_list: { type: "text", label: "Items still to finish" },
    warranty_start: { type: "date", label: "Warranty starts" },
    warranty_summary: { type: "text", label: "Warranty" },
    amount_due_cents: { type: "currency", label: "Final payment" }
  },
  // Signing completes the certificate; the balance can be paid then or later.
  output_schema: {
    completion_ack: { type: "select", required: true },
    sig_customer: { type: "signature", required: true, signer: "customer" },
    final_payment: { type: "payment", obligation: "final" }
  },
  default_theme_id: "thm_margin",
  default_workflow_id: "wfl_roofing_completion_signoff",
  seeded_templates: ["tpl_roofing_completion_certificate"],
  behaviors: { on_signed: ["projects.recordCompletionSigned.v1", "payments.ensureReceivables.v1"] }
});

// Internal-facing money/job-cost reports generated from the Money tab. Built
// on the same template/snapshot/PDF pipeline as customer documents so future
// customization rides for free, but with no outputs — a report is never
// signed, and nothing surfaces it in the customer portal or media editor.
registerDocumentType("report", {
  label: "Report",
  icon: "fa-chart-column",
  param_schema: {
    project: { type: "entity", entity: "project" },
    report_title: { type: "string", label: "Report title" },
    period_from: { type: "date", label: "Period start" },
    period_to: { type: "date", label: "Period end" },
    notes: { type: "text", label: "Notes" }
  },
  output_schema: {},
  default_theme_id: "thm_margin",
  seeded_templates: ["tpl_money_report_default"]
});

registerDocumentType("payroll_report", {
  label: "Payroll Report",
  icon: "fa-file-invoice-dollar",
  param_schema: {
    report_title: { type: "string", label: "Report title" },
    coverage_label: { type: "string", label: "Coverage" },
    generated_at: { type: "date", label: "Generated" },
    columns: { type: "list", items: { type: "object" } },
    rows: { type: "list", items: { type: "object" } }
  },
  output_schema: {},
  default_theme_id: "thm_margin",
  seeded_templates: ["tpl_payroll_report_default"]
});

registerDocumentType("payment_receipt", {
  label: "Payment Receipt",
  icon: "fa-receipt",
  param_schema: {
    project: { type: "entity", entity: "project" },
    customer: { type: "entity", entity: "contact" },
    receipt_number: { type: "string" },
    payment_date: { type: "date" },
    amount_cents: { type: "currency" },
    payment_method: { type: "string" },
    status: { type: "string" }
  },
  output_schema: {},
  default_theme_id: "thm_margin",
  seeded_templates: ["tpl_payment_receipt_default"]
});

// Written by the payments app for a project or a contact (payments/statements.ts), never started by hand.
registerDocumentType("customer_statement", {
  label: "Customer Statement",
  icon: "fa-file-lines",
  param_schema: {
    project: { type: "entity", entity: "project" },
    customer: { type: "entity", entity: "contact" },
    period: { type: "string" },
    through: { type: "date" },
    closing_balance_cents: { type: "currency" },
    lines: { type: "list", items: { type: "object" } },
    aging: { type: "object" },
    retained_cents: { type: "currency" }
  },
  output_schema: {},
  default_theme_id: "thm_margin",
  seeded_templates: ["tpl_customer_statement_default"]
});

// One purchase order per supplier on an order, written by the Materials order
// window (materials/ordering.ts) or started in Documents; both run the
// template's workflow (wfl_purchase_order, config library) and go to the
// supplier, never to the customer (GP-231). The shopping list is written by
// the order window only. Neither is signed.
registerDocumentType("purchase_order", {
  label: "Purchase Order",
  icon: "fa-file-invoice",
  param_schema: {
    project: { type: "entity", entity: "project" },
    po_number: { type: "string", label: "PO number" },
    order_date: { type: "date", label: "Order date" },
    delivery_label: { type: "string", label: "Requested delivery" },
    supplier: { type: "object", label: "Supplier" },
    ship_to: { type: "object", label: "Ship to" },
    lines: { type: "list", items: { type: "object" } },
    total_cents: { type: "currency" },
    notes: { type: "text", label: "Notes" },
    terms: { type: "text", label: "Terms" }
  },
  output_schema: {},
  default_theme_id: "thm_margin",
  seeded_templates: ["tpl_purchase_order_default"],
  private: true
});

registerDocumentType("shopping_list", {
  label: "Shopping List",
  icon: "fa-basket-shopping",
  param_schema: {
    project: { type: "entity", entity: "project" },
    title: { type: "string", label: "Title" },
    list_date: { type: "date", label: "Date" },
    assignee: { type: "string", label: "Picked up by" },
    rows: { type: "list", items: { type: "object" } }
  },
  output_schema: {},
  default_theme_id: "thm_margin",
  seeded_templates: ["tpl_shopping_list_default"]
});

// A project checklist written out for paper (workforce/checklist-documents.ts): for anyone without the crew app, with
// a signature line when the checklist asks for a sign-off. Nothing is signed on it electronically.
registerDocumentType("checklist", {
  label: "Checklist",
  icon: "fa-list-check",
  param_schema: {
    project: { type: "entity", entity: "project" },
    title: { type: "string", label: "Title" },
    list_date: { type: "date", label: "Date" },
    assignee: { type: "string", label: "Assigned to" },
    rows: { type: "list", items: { type: "object" } },
    signature_required: { type: "boolean", label: "Needs a signature" },
    signer_name: { type: "string", label: "Signed by" },
    signed_on: { type: "string", label: "Signed on" }
  },
  output_schema: {},
  default_theme_id: "thm_margin",
  seeded_templates: ["tpl_checklist_default"]
});

registerDocumentType("scope_of_work", {
  label: "Scope of work", icon: "fa-list-check",
  param_schema: { project: { type: "entity", entity: "project" }, scope_items: { type: "list", items: { type: "pricebook_line" } } },
  output_schema: {}, default_theme_id: "thm_margin"
});

// Postcards, flyers, cards and signs (docs/architecture/marketing-suite.md). Public, so never a job's document: made in
// Template Studio's Marketing tab, kept in its folder and filled in from documents/marketing/public-data.ts alone.
registerDocumentType("marketing", {
  label: "Marketing",
  icon: "fa-bullhorn",
  param_schema: {},
  output_schema: {},
  default_theme_id: "thm_clean",
  private: true,
  apart: true
});

registerDocumentType("generic", {
  label: "Document",
  icon: "fa-file-lines",
  param_schema: {
    project: { type: "entity", entity: "project" },
    customer: { type: "entity", entity: "contact" },
    title: { type: "string" },
    body: { type: "text" }
  },
  output_schema: {},
  default_theme_id: "thm_margin"
});
