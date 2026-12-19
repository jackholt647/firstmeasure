// What the values a document can print are called: the platform's own fields, in plain words. An organization's custom
// fields and a template's own details bring their own labels (variables/catalog.ts); anything not listed here is named
// from its key by `humanize`, so a person never meets a key.

export type FieldType = "text" | "name" | "phone" | "email" | "address" | "money" | "dollars" | "date" | "number" | "quantity" | "percent" | "yes_no" | "image" | "list" | "record";

export type VariableField = {
  /** Where it is inside its record: "name", "custom_field_values.gate_code". */
  key: string;
  label: string;
  type: FieldType;
  /** For the company only: it is marked wherever it is offered or described for a document the customer sees. */
  internal?: boolean;
  hint?: string;
  /** Named, but not offered when choosing. */
  unlisted?: boolean;
  custom?: boolean;
  /** A custom field this person may not see: never named, sampled or offered. */
  hidden?: boolean;
  sample?: unknown;
  words?: string;
};

const f = (key: string, label: string, type: FieldType = "text", more: Partial<VariableField> = {}): VariableField => ({ key, label, type, ...more });

export const CONTACT_FIELDS: VariableField[] = [
  f("name", "Name", "name"), f("phone", "Phone", "phone", { words: "mobile cell telephone number" }), f("email", "Email", "email"), f("address", "Address", "address", { words: "home mailing" }),
  f("company", "Company", "text", { words: "business employer" }), f("role", "Role"), f("birthday", "Birthday", "date", { internal: true }), f("notes", "Notes", "text", { internal: true }),
  f("first_name", "First name", "name", { unlisted: true }), f("last_name", "Last name", "name", { unlisted: true }), f("id", "Reference", "text", { unlisted: true })
];
export const PROJECT_FIELDS: VariableField[] = [
  f("title", "Title", "text", { words: "project name job name" }), f("address", "Address", "address", { words: "property site job" }),
  f("created_at", "Created date", "date", { internal: true }), f("status", "Status", "text", { internal: true, unlisted: true }), f("stage", "Stage", "text", { internal: true, unlisted: true }),
  f("name", "Name", "text", { unlisted: true }), f("customer_name", "Customer name", "name", { unlisted: true }), f("measurements", "Measurements", "record", { unlisted: true }),
  f("notes", "Notes", "text", { internal: true, unlisted: true }), f("id", "Reference", "text", { internal: true, unlisted: true })
];
export const COMPANY_FIELDS: VariableField[] = [
  f("name", "Name"), f("phone", "Phone", "phone"), f("email", "Email", "email"), f("address", "Address", "address"), f("website", "Website", "text", { words: "site url" }), f("logo_url", "Logo", "image")
];
/** The project's account (documents/account.ts): what was agreed, what was paid. */
export const AGREEMENT_FIELDS: VariableField[] = [
  f("contract_title", "Title", "text", { words: "agreement contract name amends" }), f("contract_cents", "Original amount", "money", { words: "contract price" }), f("change_orders_cents", "Approved change orders", "money"),
  f("total_cents", "Total", "money", { words: "contract total", hint: "The original amount and the approved change orders" }), f("paid_cents", "Paid so far", "money", { words: "payments received" }), f("balance_cents", "Balance due", "money", { words: "remaining owed" }),
  f("has_contract", "Has an agreement", "yes_no", { unlisted: true }), f("schedule", "Payments", "list", { unlisted: true }), f("bill_options", "What can be billed", "list", { unlisted: true }), f("contract_document_id", "Reference", "text", { unlisted: true })
];
/** Another document on the project (variables/project-documents.ts fills these in). */
export const PROJECT_DOCUMENT_FIELDS: VariableField[] = [
  f("title", "Title"), f("signed_at", "Signed date", "date"), f("sent_at", "Sent date", "date"), f("created_at", "Created date", "date"), f("total_cents", "Total", "money", { words: "amount price" }),
  f("status", "Status", "text", { unlisted: true, internal: true })
];
export const DOC_FIELDS: VariableField[] = [
  f("title", "Document title"), f("sent_at", "Sent date", "date"), f("signed_at", "Signed date", "date"), f("expires_at", "Expiry date", "date", { words: "valid until expires" }), f("valid_days", "Days it stays valid", "number"),
  f("status", "Document status", "text", { unlisted: true }), f("id", "Reference", "text", { unlisted: true }), f("document_type", "Document type", "text", { unlisted: true }),
  f("first_viewed_at", "First opened", "date", { internal: true, unlisted: true }), f("last_viewed_at", "Last opened", "date", { internal: true, unlisted: true }), f("number", "Document number", "text", { unlisted: true })
];

/** Details of the document itself that its template does not label. `hint` says where a worked-out one comes from. */
export const DOCUMENT_FIELDS: VariableField[] = [
  f("structure", "Structure"), f("title", "Title"), f("notes", "Notes"), f("reason", "Reason for the change"), f("change_date", "Change date", "date"), f("tax_percent", "Tax rate", "percent"),
  f("change_cents", "Price of this change", "money", { hint: "Added up from this change order's lines" }), f("new_total_cents", "New contract total", "money", { hint: "The agreement's total and this change" }), f("due_now_cents", "Due on approval", "money", { hint: "From this change order's payments" }),
  f("invoice_number", "Invoice number"), f("issue_date", "Issue date", "date"), f("due_date", "Due date", "date"), f("amount_due_cents", "Amount due", "money", { hint: "What this document asks to be paid" }), f("status", "Payment status"),
  f("report_title", "Report title"), f("coverage_label", "Period covered"), f("generated_at", "Report date", "date"), f("period_from", "Period start", "date"), f("period_to", "Period end", "date"),
  f("receipt_number", "Receipt number"), f("payment_date", "Payment date", "date"), f("amount_cents", "Amount paid", "money"), f("payment_method", "Payment method"),
  f("po_number", "Purchase order number"), f("order_date", "Order date", "date"), f("delivery_label", "Requested delivery"), f("intro", "Message"), f("terms", "Terms"), f("subtotal_cents", "Subtotal", "money"), f("delivery_cents", "Delivery charge", "money"), f("total_cents", "Total", "money"), f("deposit_cents", "Deposit", "money"),
  f("supplier.name", "Supplier name"), f("supplier.details", "Supplier details"), f("ship_to.name", "Ship to name"), f("ship_to.details", "Ship to address"), f("buyer.name", "Buyer name"), f("buyer.details", "Buyer details"),
  f("work_order_title", "Work order title"), f("assignee", "Assigned to", "name"), f("assignee_name", "Assigned to", "name"), f("scheduled_date", "Scheduled date", "date"), f("total_label", "Total"), f("crew_notes", "Notes for the work"),
  f("list_date", "List date", "date"), f("signer_name", "Signed by", "name"), f("signed_on", "Signed on"), f("completed_at", "Completion date", "date"), f("work_summary", "Work completed"), f("punch_list", "Items still to finish"), f("warranty_start", "Warranty start", "date"), f("warranty_summary", "Warranty"),
  f("hero_photo", "Main photo", "image"), f("color", "Material color"), f("roof_squares", "Roof area", "number"), f("waste_percent", "Material waste", "percent"), f("rate_cents", "Price per square", "money"), f("package_cents", "Package price", "money"),
  f("service_category", "Service type"), f("diagnosis", "Diagnosis and proposed work"), f("customer_name", "Customer name", "name"), f("property_address", "Property address", "address"), f("contract_date", "Contract date", "date"), f("shingle_selection", "Shingle brand and color"), f("material_notes", "Materials and selections"),
  f("scope_rows", "Lines", "list"), f("scope_items", "Lines", "list"), f("line_items", "Other charges", "list"), f("line_rows", "Other charges", "list"), f("scope_packages", "Options", "list"), f("content_blocks", "Photos and descriptions", "list"), f("rows", "Rows", "list"), f("lines", "Lines", "list"), f("billing.lines", "What is billed", "list"),
  f("pricing_rows", "Price adjustments", "list"), f("pricing_adjustments", "Price adjustments", "list"), f("payment_schedule", "Payments", "list"), f("operations_work", "Work", "list"), f("scope_pieces", "Kinds of work", "list", { unlisted: true }), f("columns", "Columns", "list", { unlisted: true }),
  f("show_line_prices", "Print each line price", "yes_no", { unlisted: true }), f("deposit_at_signing", "Deposit at signing", "yes_no", { unlisted: true }), f("customer_choice_count", "Choices the customer makes", "number", { unlisted: true }), f("prices_complete", "Every price is known", "yes_no", { unlisted: true }),
  f("collect_final_payment", "Collect the remaining balance", "yes_no", { unlisted: true }), f("bill", "What to bill", "text", { unlisted: true }), f("source_document_id", "Document it belongs to", "record", { unlisted: true }), f("scope_generated_from", "How the lines were made", "record", { unlisted: true }),
  f("measurement_requirements", "Measurements needed", "list", { unlisted: true }), f("signature_required", "Needs a signature", "yes_no", { unlisted: true }), f("ridge_vent", "Ridge ventilation", "yes_no", { unlisted: true })
];
export const CALCULATION_FIELDS: VariableField[] = [
  f("subtotal_cents", "Subtotal", "money"), f("tax_cents", "Tax", "money"), f("total_cents", "Total", "money", { words: "price grand total amount" }), f("adjustments_cents", "Price adjustments", "money"), f("discount_cents", "Discount", "money"), f("deposit_cents", "Deposit", "money")
];

/** One row of a repeated list: what it is called, and what each has. */
export type ListWords = { one: string; fields: VariableField[] };
const LINE: VariableField[] = [
  f("name", "Name", "text"), f("display_name", "Name", "text", { unlisted: true }), f("description", "Description"), f("details", "Details"), f("quantity", "Quantity", "quantity"), f("unit", "Unit"), f("amount_cents", "Amount", "money", { words: "price total" }), f("unit_price_cents", "Unit price", "money"), f("total_cents", "Total", "money"),
  f("badge", "Badge", "text", { hint: "Such as Optional or Included", unlisted: true }), f("variant_summary", "Chosen options"), f("image", "Photo", "image"), f("sku", "Item number"), f("supplier", "Supplier"), f("address", "Address", "address"), f("label", "Label"), f("detail", "Detail"), f("done_by", "Done by", "name"), f("checked", "Done", "yes_no"),
  f("show_amount", "Its price is shown", "yes_no", { unlisted: true }), f("selected", "Chosen", "yes_no", { unlisted: true }), f("depth", "Level", "number", { unlisted: true }), f("cost_cents", "Cost", "money", { internal: true, unlisted: true })
];
const only = (...keys: string[]) => keys.map((key) => LINE.find((field) => field.key === key)!);
const LISTS: Record<string, ListWords> = {
  scope_rows: { one: "Line", fields: LINE }, scope_items: { one: "Line", fields: LINE }, line_items: { one: "Charge", fields: LINE }, line_rows: { one: "Charge", fields: LINE }, lines: { one: "Line", fields: LINE }, rows: { one: "Item", fields: LINE }, operations_work: { one: "Work", fields: LINE },
  "billing.lines": { one: "Charge", fields: only("label", "detail", "amount_cents") }, pricing_rows: { one: "Adjustment", fields: LINE }, pricing_adjustments: { one: "Adjustment", fields: LINE },
  content_blocks: { one: "Section", fields: [f("title", "Title"), f("body", "Text"), f("media", "Photo", "image"), f("display", "How it is shown", "text", { unlisted: true }), f("video.url", "Video", "record", { unlisted: true }), f("video", "Video", "record", { unlisted: true }), f("gif", "Video preview", "image", { unlisted: true })] },
  scope_packages: { one: "Option", fields: [f("name", "Name"), f("price_cents", "Price", "money"), f("highlights", "Highlights", "list", { unlisted: true }), f("selected", "Chosen", "yes_no", { unlisted: true })] },
  payment_schedule: { one: "Payment", fields: [f("label", "Name"), f("amount_cents", "Amount", "money"), f("percent", "Percent", "percent"), f("due_text", "When it is due")] }
};
export const listWords = (key: string): ListWords => LISTS[key] || { one: "Item", fields: LINE };

/** A key as words: "deposit_at_signing" is "Deposit at signing"; units and storage words are left out. */
export function humanize(key: string): string {
  const words = String(key).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ").filter(Boolean)
    .filter((word, index, all) => !(index === all.length - 1 && all.length > 1 && /^(cents|id|ids|at|json|ref)$/i.test(word)));
  const text = words.map((word) => /^[A-Z0-9]{2,}$/.test(word) ? word : /^(po|id|zip|url|sku|hoa)$/i.test(word) ? word.toUpperCase() : word.toLowerCase()).join(" ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Value";
}
/** A label inside a sentence: "Phone number" becomes "phone number", "PO number" stays. */
export const inSentence = (label: string) => /^[A-Z][^A-Z]/.test(label) || label.length === 1 ? label.charAt(0).toLowerCase() + label.slice(1) : label;
/** A name of ours (a kind of document, a word for a contact) inside a sentence: "Change Order" becomes "change order". */
export const lowered = (label: string) => label.split(" ").map((word) => /^[A-Z][a-z]/.test(word) || word.length === 1 ? word.toLowerCase() : word).join(" ");
export const capital = (label: string) => label.charAt(0).toUpperCase() + label.slice(1);

/** The field a key names among some, from the key and what it looks like when none is listed. */
export function fieldFor(fields: VariableField[], key: string): VariableField {
  const listed = fields.find((field) => field.key === key);
  if (listed) return listed;
  const last = key.split(".").pop() || key;
  const type: FieldType = /_cents$/.test(last) ? "money" : /(_at|_date|_on)$|^date$/.test(last) ? "date" : /percent$/.test(last) ? "percent" : /phone/.test(last) ? "phone" : /email/.test(last) ? "email" : /address/.test(last) ? "address" : "text";
  return { key, label: humanize(last), type, unlisted: true };
}
