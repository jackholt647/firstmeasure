/** One organization's money with a record of every type in every state (docs/architecture/financials-app.md), as stored. */
import type { JsonObject, PlatformCollection } from "../../platform/storage.js";

/** The day the fixture is read on. */
export const TODAY = "2026-07-15";
type Document = [collection: PlatformCollection, id: string, data: JsonObject];

const MAPLE = "fin_maple", CEDAR = "fin_cedar", HARBOR = "fin_harbor", WILLOW = "fin_willow";
const at = (day: string, time = "15:00") => `${day}T${time}:00.000Z`;

export function financialsDocuments(ownerId = "fin_owner"): Document[] {
  const project = (id: string, title: string, address: string, customer: string, more: JsonObject = {}): Document => ["projects", id, { title, address, primary_contact_name: customer, primary_contact_id: `contact_${id}`, branch_id: "default", stage: "in_progress", created_at: at("2026-06-01"), ...more }];
  const job = (start: string, end: string) => ({ events: [{ id: `event_${start}`, title: "Work", schedule_item_kind: "production", start_at: at(start, "12:00"), end_at: at(end, "21:00") }] });
  const amount = (id: string, project_id: string, amount_cents: number, more: JsonObject = {}): Document => ["payment_obligations", id, { project_id, amount_cents, allocated_cents: 0, direction: "inbound", status: "due", label: "Payment", due_rule: "date", source: { type: "proposal", id: "doc_1" }, created_at: at("2026-06-02"), ...more }];
  const invoice = (number: number, project_id: string, total_cents: number, status: string, obligation_ids: string[], more: JsonObject = {}): Document => ["payment_invoices", `inv_${number}`, {
    project_id, invoice_number: `INV-${number}`, title: "Roof replacement", total_cents, status, obligation_ids, issue_date: "2026-06-20", due_date: "2026-07-20", customer: { id: `contact_${project_id}` },
    line_items: [{ id: "line_1", description: "Roof replacement", quantity: 1, unit_cents: total_cents, amount_cents: total_cents }], created_at: at("2026-06-20"), created_by_user_id: ownerId, ...(status === "draft" ? {} : { portal_published_at: at("2026-06-20"), emailed_at: at("2026-06-20") }), ...more
  }];
  const payment = (id: string, project_id: string, amount_cents: number, status: string, day: string, method: JsonObject, more: JsonObject = {}): Document => ["payment_transactions", id, { project_id, amount_cents, status, direction: "inbound", kind: "customer_payment", method, received_at: at(day), created_at: at(day), created_by_user_id: ownerId, ...more }];
  const refund = (id: string, of: string, project_id: string, amount_cents: number, day: string, more: JsonObject = {}, metadata: JsonObject = {}): Document => ["payment_transactions", id, { project_id, amount_cents, status: "settled", direction: "outbound", kind: "customer_refund", method: { type: "card", label: "Visa 4242" }, received_at: at(day), created_at: at(day), notes: "Shingle upgrade returned", metadata: { related_payment_id: of, ...metadata }, ...more }];
  const allocation = (id: string, project_id: string, payment_id: string, obligation_id: string, amount_cents: number): Document => ["payment_allocations", id, { project_id, payment_id, obligation_id, amount_cents, status: "active", created_at: at("2026-06-25") }];
  const bill = (id: string, project_id: string, amount_cents: number, more: JsonObject = {}): Document => ["payment_payables", id, { project_id, amount_cents, paid_cents: 0, status: "open", kind: "materials", vendor: { id: "vendor_abc", name: "ABC Supply" }, bill_number: id.replace("bill_", "S-"), bill_date: "2026-06-28", due_at: "2026-07-28", memo: "Shingles and underlayment", created_at: at("2026-06-28"), ...more }];
  const receipt = (id: string, project_id: string, total_cents: number, status: string, vendor: string, more: JsonObject = {}): Document => ["payment_receipts", id, {
    project_id, status, file: { media_id: `media_${id}`, file_name: `${id}.jpg`, content_type: "image/jpeg" }, uploaded_by: { user_id: ownerId, name: "Riley Chen" }, uploaded_at: at("2026-07-08"), created_at: at("2026-07-08"),
    extraction: total_cents ? { status: "complete", total_cents, currency: "USD", vendor_name: vendor, purchase_date: "2026-07-08", document_number: "R-55120", line_items: [{ description: "Ridge vent", quantity: 4, unit_price_cents: total_cents / 4, total_cents }] } : {}, ...more
  }];
  const event = (id: string, project_id: string, type: string, day: string, payload: JsonObject, time?: string): Document => ["payment_events", id, { type, payload, actor_user_id: ownerId, created_at: at(day, time), metadata: { project_id } }];
  const VISA = { type: "card", label: "Visa 4242" }, CHECK = { type: "check", label: "#4471" }, ACH = { type: "ach", label: "Chase 8890" };

  return [
    ["users", ownerId, { name: "Riley Chen", email: "riley@example.test", status: "active" }],
    project(MAPLE, "Maple Street roof", "12 Maple Street, Columbus, OH", "Dana Whitfield", job("2026-07-06", "2026-07-17")),
    project(CEDAR, "Cedar Lane siding", "408 Cedar Lane, Columbus, OH", "Marcus Bell", job("2026-06-22", "2026-07-03")),
    project(HARBOR, "Harbor Road gutters", "77 Harbor Road, Dublin, OH", "Priya Nair", { ...job("2026-06-10", "2026-06-12"), status: "completed", lifecycle: { status: "closed" } }),
    project(WILLOW, "Willow Court repair", "5 Willow Court, Dublin, OH", "Owen Park", { money_settings: { retainage_percent: 10 } }),
    ["payment_schedules", "schedule_maple_old", { project_id: MAPLE, status: "superseded", created_at: at("2026-06-01") }],

    // Maple Street: the deposit is paid, the second invoice in part, the last is a draft.
    amount("ob_replaced", MAPLE, 1_500_000, { schedule_id: "schedule_maple_old", label: "Deposit of the first proposal" }),
    amount("ob_deposit", MAPLE, 500_000, { label: "Deposit", allocated_cents: 500_000, status: "paid", due_at: "2026-06-20" }),
    amount("ob_progress", MAPLE, 800_000, { label: "Materials on site", allocated_cents: 300_000, status: "partially_paid", due_at: "2026-07-20" }),
    amount("ob_final", MAPLE, 620_000, { label: "Final payment", due_at: "2026-08-10", status: "pending" }),
    amount("ob_ready", MAPLE, 90_000, { label: "Skylight installed", due_rule: "node", due_at: "2026-07-14", metadata: { recognized_at: at("2026-07-14") } }),
    invoice(1001, MAPLE, 500_000, "paid", ["ob_deposit"], { title: "Deposit", line_items: [{ id: "line_1", description: "Deposit", quantity: 1, amount_cents: 500_000 }] }),
    invoice(1002, MAPLE, 800_000, "due", ["ob_progress"], { title: "Materials on site", production_hold: { enabled: true, note: "Wait for the check to clear" }, line_items: [{ id: "line_1", description: "Architectural shingles", quantity: 32, unit_cents: 20_000, amount_cents: 640_000 }, { id: "line_2", description: "Synthetic underlayment", quantity: 1, unit_cents: 160_000, amount_cents: 160_000 }] }),
    invoice(1003, MAPLE, 620_000, "draft", ["ob_final"], { title: "Final payment", due_date: "2026-08-10", created_at: at("2026-07-10"), issue_date: "" }),
    payment("pay_cleared", MAPLE, 500_000, "settled", "2026-06-24", VISA, { payout_id: "payout_arrived", fee_cents: 14_530, cleared_at: at("2026-06-26") }),
    payment("pay_received", MAPLE, 350_000, "settled", "2026-07-14", CHECK),
    allocation("alloc_1", MAPLE, "pay_cleared", "ob_deposit", 500_000),
    allocation("alloc_2", MAPLE, "pay_received", "ob_progress", 300_000),
    ["material_lists", "list_shingles", { project_id: MAPLE, title: "Roofing materials", resource_type: "material", status: "active", current_items: [{ id: "m1", projected_total: 4200, quoted_total: 4100 }], created_at: at("2026-06-25") }],
    bill("bill_1187", MAPLE, 410_000, { expense_target_keys: ["scope_resource_list:list_shingles"], attachments: [{ media_id: "media_bill", file_name: "ABC invoice S-1187.pdf", content_type: "application/pdf" }] }),
    receipt("rec_applied", MAPLE, 410_000, "applied", "ABC Supply Co.", { target_keys: ["scope_resource_list:list_shingles"], attribution: { target_keys: ["scope_resource_list:list_shingles"], target_snapshots: [{ title: "Roofing materials", resource_type: "material" }] } }),
    receipt("rec_ready", MAPLE, 18_640, "ready", "Home Depot"),
    ["financing_applications", "financing_maple", { id: "financing_maple", project_id: MAPLE, offer_id: "upstart_personal_loan", provider: "Upstart", product: "Personal loan", type: "personal_loan", state: "applied", opened_at: "2026-07-08T15:00:00.000Z", applied_at: "2026-07-09T15:00:00.000Z", created_at: "2026-07-08T15:00:00.000Z" }],
    receipt("rec_payback", MAPLE, 6_420, "ready", "Speedway", { reimbursement_request: { id: "reimbursement_request_rec_payback", status: "submitted", funding_source: "personal", amount_cents: 6_420, currency: "USD", note: "Fuel for the supply run", requested_by: { user_id: ownerId, name: "Riley Chen" }, requested_at: at("2026-07-09") } }),
    ["payment_expense_items", "exp_planned", { project_id: MAPLE, title: "Dumpster", category: "equipment", status: "active", projected_cents: 45_000, vendor: { name: "Rumpke" }, created_at: at("2026-07-01") }],
    ["payment_expense_items", "exp_paid", { project_id: MAPLE, title: "Permit", category: "other", status: "active", projected_cents: 12_000, actual_override_cents: 12_500, spent_at: "2026-07-02", vendor: { name: "City of Columbus" }, created_at: at("2026-07-02") }],
    ["payment_expense_items", "exp_void", { project_id: MAPLE, title: "Crane", category: "equipment", status: "void", projected_cents: 90_000, created_at: at("2026-07-02") }],

    // Cedar Lane: late, disputed, part credited.
    amount("ob_cedar", CEDAR, 1_120_000, { label: "Siding", allocated_cents: 150_000, credited_cents: 50_000, credits: { credit_applied: 50_000 }, status: "partially_paid", due_at: "2026-06-30" }),
    amount("payment_obligation_inv_1004", CEDAR, 84_000, { label: "Sales tax", due_at: "2026-06-30", source: { type: "invoice", id: "inv_1004" } }),
    amount("ob_cedar_late", CEDAR, 240_000, { label: "Trim and soffit", due_at: "2026-07-08" }),
    amount("ob_cedar_later", CEDAR, 310_000, { label: "Final payment", due_at: "2026-08-01", status: "pending" }),
    amount("ob_cedar_tm", CEDAR, 0, { label: "Rot repair, time and materials", amount_expression: "hours * rate", status: "pending", due_rule: "project_completion" }),
    invoice(1004, CEDAR, 1_204_000, "due", ["ob_cedar"], { title: "Siding", due_date: "2026-06-30", issue_date: "2026-06-15", tax_cents: 84_000, tax_percent: 7.5, supplemental_receivable_cents: 84_000, line_items: [{ id: "line_1", description: "Fiber cement siding", quantity: 14, unit_cents: 80_000, amount_cents: 1_120_000 }] }),
    invoice(1005, CEDAR, 75_000, "void", [], { title: "Gutter guards" }),
    payment("pay_disputed", CEDAR, 100_000, "settled", "2026-06-20", VISA, { payout_id: "payout_way", fee_cents: 2_930 }),
    payment("pay_failed", CEDAR, 200_000, "returned", "2026-07-09", ACH, { failure_reason: "Insufficient funds" }),
    payment("pay_pending", CEDAR, 240_000, "pending", "2026-07-15", ACH),
    payment("pay_void", CEDAR, 100_000, "voided", "2026-06-19", CHECK),
    allocation("alloc_3", CEDAR, "pay_disputed", "ob_cedar", 100_000),
    ["payment_credits", "credit_applied", { kind: "credit", project_id: CEDAR, invoice_id: "inv_1004", amount_cents: 50_000, applied_cents: 50_000, status: "applied", reason: "Color mismatch on the north wall", contact_ref: { id: `contact_${CEDAR}` }, applications: [{ invoice_id: "inv_1004", obligation_id: "ob_cedar", amount_cents: 50_000, applied_at: at("2026-07-01") }], created_at: at("2026-07-01"), created_by_user_id: ownerId }],
    ["payment_credits", "credit_open", { kind: "credit", project_id: CEDAR, amount_cents: 25_000, applied_cents: 0, status: "open", reason: "Delay", applications: [], created_at: at("2026-07-03"), created_by_user_id: ownerId }],
    ["payment_credits", "credit_void", { kind: "credit", project_id: CEDAR, amount_cents: 10_000, applied_cents: 0, status: "void", reason: "Entered twice", applications: [], created_at: at("2026-07-03") }],
    ...([["needs", "open", {}, "2026-07-20"], ["sent", "open", { status: "submitted" }, "2026-07-10"], ["won", "won", { status: "submitted" }, "2026-05-10"], ["lost", "lost", {}, "2026-05-20"]] as const).map(([id, status, response, respond_by]): Document => ["payment_disputes", `dispute_${id}`, { project_id: CEDAR, transaction_id: id === "needs" ? "pay_disputed" : "", amount_cents: id === "needs" ? 100_000 : 30_000, status, response, respond_by, reason: "Product not as described", opened_at: at("2026-07-06"), created_at: at("2026-07-06") }]),
    bill("bill_2201", CEDAR, 380_000, { due_at: "2026-07-06", vendor: { id: "vendor_james", name: "Beacon Building Products" }, memo: "Fiber cement siding" }),
    bill("bill_2202", CEDAR, 260_000, { paid_cents: 100_000, status: "partially_paid", due_at: "2026-07-30", kind: "subcontractor", vendor: { id: "vendor_crew", name: "Ortiz Siding Crew" }, memo: "Labor, first half", line_items: [{ id: "l1", description: "Install", quantity: 40, unit_cents: 6_500, amount_cents: 260_000 }] }),
    bill("bill_2203", CEDAR, 52_000, { paid_cents: 52_000, status: "paid", vendor: { id: "vendor_abc", name: "ABC Supply" } }),
    bill("bill_2204", CEDAR, 52_000, { status: "void" }),
    ["payment_disbursements", "paid_1", { project_id: CEDAR, payable_ids: ["bill_2202"], amount_cents: 100_000, kind: "bill", method: CHECK, status: "paid", paid_at: at("2026-07-05"), created_at: at("2026-07-05") }],
    ["payment_disbursements", "paid_2", { project_id: CEDAR, payable_ids: ["bill_2203"], amount_cents: 52_000, kind: "bill", method: ACH, status: "paid", paid_at: at("2026-07-07"), created_at: at("2026-07-07") }],

    // Harbor Road: finished and paid, partly given back, and nobody recorded a cost.
    amount("ob_harbor", HARBOR, 300_000, { label: "Gutters", allocated_cents: 260_000, status: "partially_paid", due_at: "2026-07-31" }),
    invoice(1006, HARBOR, 300_000, "due", ["ob_harbor"], { title: "Gutters", due_date: "2026-07-31" }),
    invoice(1007, HARBOR, 45_000, "due", [], { title: "Downspout repair", due_date: "2026-07-25" }),
    payment("pay_part", HARBOR, 300_000, "partially_refunded", "2026-06-15", VISA, { refunded_cents: 40_000, cleared_at: at("2026-06-17") }),
    payment("pay_back", HARBOR, 20_000, "refunded", "2026-06-16", VISA, { refunded_cents: 20_000 }),
    refund("ref_done", "pay_part", HARBOR, 40_000, "2026-07-02"),
    refund("ref_pending", "pay_back", HARBOR, 20_000, "2026-07-14", { notes: "Paid twice" }, { provider_refund_status: "pending" }),
    refund("ref_failed", "pay_part", HARBOR, 10_000, "2026-07-01", { status: "failed" }),
    allocation("alloc_4", HARBOR, "pay_part", "ob_harbor", 300_000), allocation("alloc_5", HARBOR, "ref_done", "ob_harbor", -40_000),
    ["payment_credits", "writeoff_1", { kind: "writeoff", project_id: HARBOR, amount_cents: 5_000, applied_cents: 0, status: "open", reason: "Rounding", applications: [], created_at: at("2026-07-04"), created_by_user_id: ownerId }],

    // Willow Court: a tenth is held back until the end.
    amount("ob_willow", WILLOW, 360_000, { label: "Repair", due_at: "2026-07-29" }),
    amount("payment_obligation_retainage_inv_1008", WILLOW, 40_000, { label: "Retainage", due_rule: "retainage", status: "pending", metadata: { retainage_of: "inv_1008" } }),
    invoice(1008, WILLOW, 400_000, "due", ["ob_willow"], { title: "Repair", due_date: "2026-07-29", retained_cents: 40_000, issue_date: "2026-07-08" }),
    ["payment_disbursements", "paid_3", { project_id: WILLOW, amount_cents: 30_000, kind: "materials", method: { type: "cash" }, status: "paid", notes: "Lumber", paid_at: at("2026-07-10"), created_at: at("2026-07-10") }],

    // On no project.
    ...([["arrived", "completed", 485_470, 14_530, at("2026-06-27")], ["way", "pending", 97_070, 2_930, ""], ["failed", "returned", 12_000, 0, ""]] as const).map(([id, status, amount_cents, fee_cents, arrived_at]): Document => ["payment_payouts", `payout_${id}`, { amount_cents, fee_cents, status, arrived_at, expected_arrival_at: at("2026-07-16"), created_at: at("2026-06-26") }]),
    payment("pay_unmatched", "", 64_000, "settled", "2026-07-13", VISA, { kind: "provider_payment", metadata: { provider_unmatched: true } }),
    bill("bill_3301", "", 42_000, { kind: "other", vendor: { id: "vendor_ins", name: "Buckeye Insurance" }, memo: "Liability insurance", due_at: "2026-07-19", bill_date: "2026-07-01" }),
    receipt("rec_reading", "", 0, "processing", ""), receipt("rec_unread", "", 0, "needs_review", ""),
    receipt("rec_credit", "", 24_000, "applied", "ABC Supply", { target_keys: ["expense_category:material_order"], extraction: { status: "complete", total_cents: 24_000, currency: "USD", vendor_name: "ABC Supply", purchase_date: "2026-07-11", amount_direction: "credit" } }),
    receipt("rec_office", "", 3_750, "applied", "Staples", { target_keys: ["expense_category:other"] }), receipt("rec_void", "", 9_900, "void", "Shell"),

    event("ev_1", MAPLE, "invoice.created", "2026-06-20", { invoice_id: "inv_1002" }), event("ev_2", MAPLE, "invoice.marked_due", "2026-06-20", { invoice_id: "inv_1002" }, "15:10"), event("ev_3", MAPLE, "invoice.emailed", "2026-06-20", { invoice_id: "inv_1002", to: "dana@example.test" }, "15:10"),
    event("ev_4", MAPLE, "invoice.production_hold_set", "2026-06-21", { invoice_id: "inv_1002", reason: "Wait for the check to clear" }), event("ev_5", MAPLE, "payment.received", "2026-07-14", { payment_id: "pay_received", amount_cents: 350_000 }),
    event("ev_6", CEDAR, "payment_credit.created", "2026-07-01", { credit_id: "credit_applied", invoice_id: "inv_1004", amount_cents: 50_000, reason: "Color mismatch on the north wall" }),
    event("ev_7", CEDAR, "payment_disbursement.created", "2026-07-05", { disbursement_id: "paid_1", amount_cents: 100_000 })
  ];
}

export async function saveFinancialsFixture(orgId: string, ownerId?: string) {
  const { upsertDocument } = await import("../../platform/storage.js");
  for (const [collection, id, { metadata, ...data }] of financialsDocuments(ownerId)) {
    if (collection === "users" && ownerId) continue;
    await upsertDocument(orgId, collection, { id, data: { id, ...data, ...(metadata && collection !== "payment_events" ? { metadata } : {}) }, metadata: (metadata || { project_id: data.project_id || "" }) as JsonObject }, { replace: true, contactsProjection: collection === "projects" });
  }
}

/** A sample QuickBooks connection that holds one invoice, refused one payment and waits for the rest. */
export async function connectFinancialsQuickBooks(orgId: string) {
  const { save } = await import("../../integrations/storage.js"), { QUICKBOOKS_KIND } = await import("../../integrations/quickbooks/connection.js");
  await save(orgId, QUICKBOOKS_KIND, "qb_1", { status: "connected", enabled: true, mode: "sample", connectedAt: at("2026-06-01"), settings: { startDate: "2026-06-01", send: { invoices: true, payments: true, refunds: true, bills: true, expenses: true, deposits: true } } }, 0);
  await save(orgId, "quickbooks-link", "qb_1:invoice:inv_1001", { kind: "invoice", ourId: "inv_1001", qbId: "145", state: "sent" }, 0);
  await save(orgId, "quickbooks-link", "qb_1:payment:pay_received", { kind: "payment", ourId: "pay_received", state: "failed", error: "Duplicate Document Number Error" }, 0);
}
