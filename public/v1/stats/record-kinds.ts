// The record kinds of the stats warehouse (GP-538): every published store the stats can read besides projects and
// the work-event log, each mirrored into the one generic `stats_records` table (storage.ts) by its adapter in
// records.ts and read by the metric DSL as its own `source`. A kind names which generic column holds what (a crew
// is `subject_id`, an invoice's due date is `second_at`), so adding a kind is a catalog entry plus an adapter, never
// a new table or a new query path. Every kind also has every project field as `project_<key>` (metrics.ts).

export type RecordColumn =
  | "type" | "status" | "subject_kind" | "subject_id" | "subject_type" | "user_id" | "contact_id" | "label"
  | "amount_cents" | "quantity" | "duration_minutes" | "occurred_at" | "ended_at" | "second_at";

export type RecordFieldSpec = {
  key: string;
  kind: "dimension" | "measure" | "date";
  label: string;
  description: string;
  column?: RecordColumn;
  /** A kind-specific value kept in attrs_json. */
  attr?: string;
  ref?: "user";
  /** A computed value; `column` is `r.<column>` when one is named. */
  sql?: (column: string, helpers: { daysBetween: (later: string, earlier: string) => string; now: string }) => string;
};

export type RecordKind = {
  kind: string;
  source: string;
  label: string;
  description: string;
  timeField: string;
  fields: RecordFieldSpec[];
};

const assignee = (what = "assignee", description = "The crew (group of users), person or outside company (subcontractor)"): RecordFieldSpec[] => [
  { key: `${what}_id`, column: "subject_id", kind: "dimension", label: what === "assignee" ? "Assignee" : what[0]!.toUpperCase() + what.slice(1), description: `${description}; rows are named in group_label` },
  { key: `${what}_kind`, column: "subject_kind", kind: "dimension", label: `${what} kind`, description: "user (a person), group (a crew or team of users), company (an outside company / subcontractor), equipment" },
  { key: `${what}_type`, column: "subject_type", kind: "dimension", label: `${what} type`, description: "The assignee's type: a group's type (e.g. Roofing crew), a company's type (e.g. Gutter subcontractor), a person's role" }
];

const hours = (label: string, description: string): RecordFieldSpec => ({ key: "hours", kind: "measure", label, description, sql: () => "(r.duration_minutes / 60.0)" });
const days = (key: string, label: string, description: string, later: string, earlier: string, open = false): RecordFieldSpec => ({
  key, kind: "measure", label, description,
  sql: (_column, helpers) => `CASE WHEN ${earlier} IS NOT NULL AND ${earlier} <> '' ${open ? "" : `AND ${later} IS NOT NULL AND ${later} <> '' `}THEN ${helpers.daysBetween(open ? `COALESCE(NULLIF(${later}, ''), ${helpers.now})` : later, earlier)} END`
});
const attrDate = (attr: string) => `NULLIF(${"ATTR:" + attr}, '')`;

export const RECORD_KINDS: RecordKind[] = [
  {
    kind: "schedule", source: "schedule", label: "Schedule events",
    description: "One row per schedule event (sales appointments, installs, inspections, deliveries) with its primary assignee. Count appointments, hours booked, lead time; for who was on what, use assignments.",
    timeField: "starts_at",
    fields: [
      { key: "event_type", column: "type", kind: "dimension", label: "Event type", description: "The event type id (e.g. sales_appointment, project_work, inspection)" },
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "scheduled, unscheduled, completed, canceled" },
      { key: "title", column: "label", kind: "dimension", label: "Title", description: "The event's title" },
      ...assignee("assignee", "The event's primary assignee: a crew, person or outside company"),
      { key: "starts_at", column: "occurred_at", kind: "date", label: "Starts", description: "When the event starts" },
      { key: "ends_at", column: "ended_at", kind: "date", label: "Ends", description: "When the event ends" },
      { key: "completed_at", column: "second_at", kind: "date", label: "Completed", description: "When the event was marked completed" },
      { key: "created_at", attr: "created_at", kind: "date", label: "Booked", description: "When the event was put on the schedule" },
      hours("Hours", "Scheduled length in hours"),
      { key: "assignee_count", column: "quantity", kind: "measure", label: "Assignees", description: "How many crews, people and companies are on the event" },
      { key: "customer_visible", attr: "customer_visible", kind: "dimension", label: "Customer visible", description: "1 when the customer sees the event" },
      days("lead_time_days", "Lead time (days)", "Days from booking the event to its start", "r.occurred_at", attrDate("created_at"))
    ]
  },
  {
    kind: "assignment", source: "assignments", label: "Assignments (who was on what)",
    description: "One row per assignee on each schedule event, to-do and labor list (work order): crews, people, outside companies (subcontractors) and equipment. A crew's members are also credited, with role 'member'. Crew leaderboards: count_distinct project_id grouped by assignee_id, filtered assignee_kind eq group.",
    timeField: "starts_at",
    fields: [
      ...assignee(),
      { key: "role", attr: "role", kind: "dimension", label: "Role", description: "crew (doing the work), operator, equipment, member (credited through their crew), assigned (a to-do), labor (a work order's assignee)" },
      { key: "crew_id", attr: "crew_id", kind: "dimension", label: "Through crew", description: "For role member: the crew (group) they were on it with" },
      { key: "via", column: "type", kind: "dimension", label: "Assigned through", description: "schedule (a schedule event), task (a to-do / work item), labor (a labor list / work order)" },
      { key: "event_type", attr: "event_type", kind: "dimension", label: "Event type", description: "For schedule assignments: the event type" },
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "The status of the event, to-do or work order" },
      { key: "title", column: "label", kind: "dimension", label: "Title", description: "The event, to-do or work order's title" },
      { key: "starts_at", column: "occurred_at", kind: "date", label: "Date", description: "When the work starts (an event's start, a to-do's due or created date, a work order's scheduled or created date)" },
      { key: "ends_at", column: "ended_at", kind: "date", label: "Ends", description: "When the work ends or was completed" },
      hours("Hours", "Scheduled hours on the event (0 for to-dos and work orders)"),
      { key: "amount_cents", column: "amount_cents", kind: "measure", label: "Work order value", description: "For labor assignments: the work order's total in cents" }
    ]
  },
  {
    kind: "payment", source: "payments", label: "Payments (cash in and out)",
    description: "One row per payment transaction: customer payments, refunds and payments out. Cash collected by month uses received_at, not the project's dates.",
    timeField: "received_at",
    fields: [
      { key: "payment_kind", column: "type", kind: "dimension", label: "Payment kind", description: "customer_payment, customer_refund, payment_out, ..." },
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "settled, pending, failed, partially_refunded, refunded" },
      { key: "direction", attr: "direction", kind: "dimension", label: "Direction", description: "inbound (money in) or outbound (refunds, payouts)" },
      { key: "method", attr: "method", kind: "dimension", label: "Method", description: "card, ach, cash, check, financing, ..." },
      { key: "customer_id", column: "contact_id", kind: "dimension", label: "Customer", description: "The paying contact" },
      { key: "amount_cents", column: "amount_cents", kind: "measure", label: "Amount", description: "Amount in cents" },
      { key: "net_amount_cents", kind: "measure", label: "Net amount", description: "Amount in cents, negative for outbound (refunds), so a sum is net cash", sql: () => `CASE WHEN ${"ATTR:direction"} = 'outbound' THEN -r.amount_cents ELSE r.amount_cents END` },
      { key: "fee_cents", attr: "fee_cents", kind: "measure", label: "Processing fee", description: "Processor fee in cents" },
      { key: "received_at", column: "occurred_at", kind: "date", label: "Received", description: "When the payment was received" },
      { key: "settled_at", column: "second_at", kind: "date", label: "Settled", description: "When it settled" }
    ]
  },
  {
    kind: "invoice", source: "invoices", label: "Invoices and payment schedule (receivables)",
    description: "One row per amount a customer owes (deposit, progress payment, final invoice): due dates, what is paid and what is overdue (accounts receivable aging).",
    timeField: "due_at",
    fields: [
      { key: "title", column: "label", kind: "dimension", label: "Title", description: "Deposit, Final payment, ..." },
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "paid, partially_paid, scheduled (not due yet), overdue, void" },
      { key: "invoice_kind", column: "type", kind: "dimension", label: "Kind", description: "The kind of receivable" },
      { key: "customer_id", column: "contact_id", kind: "dimension", label: "Customer", description: "The customer who owes it" },
      { key: "amount_cents", column: "amount_cents", kind: "measure", label: "Amount", description: "Amount due in cents" },
      { key: "paid_cents", attr: "paid_cents", kind: "measure", label: "Paid", description: "Paid so far in cents" },
      { key: "balance_cents", column: "quantity", kind: "measure", label: "Balance", description: "Still owed in cents" },
      { key: "created_at", column: "occurred_at", kind: "date", label: "Created", description: "When it was created" },
      { key: "due_at", column: "second_at", kind: "date", label: "Due", description: "When it is due" },
      { key: "days_overdue", kind: "measure", label: "Days overdue", description: "Days past due while a balance remains (null when not due yet or paid)", sql: (_column, helpers) => `CASE WHEN r.quantity > 0 AND r.second_at IS NOT NULL AND r.second_at <> '' AND r.second_at < ${helpers.now} THEN ${helpers.daysBetween(helpers.now, "r.second_at")} END` }
    ]
  },
  {
    kind: "expense", source: "expenses", label: "Expenses and bills (what was spent)",
    description: "What the company spent, each cost once, on the day the money left: bill payments, receipts and other purchases, and whole pay runs (who earned what is in payroll). Expenses by month use spent_at, the same days as the cash chart. A bill still to pay is a row with status open or overdue, a balance and no spent_at. Refunds to customers are payments, not expenses.",
    timeField: "spent_at",
    fields: [
      ...assignee("payee", "Who is paid: a crew, person, outside company or vendor"),
      { key: "expense_kind", column: "type", kind: "dimension", label: "Kind", description: "What it was for: material, labor, equipment, other, one of the organization's own expense categories, or payroll (a pay run)" },
      { key: "title", column: "label", kind: "dimension", label: "Paid to", description: "The supplier, or what was bought" },
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "paid (the money left), open or overdue (still to pay)" },
      { key: "amount_cents", column: "amount_cents", kind: "measure", label: "Amount", description: "Amount in cents" },
      { key: "paid_cents", attr: "paid_cents", kind: "measure", label: "Paid", description: "Paid so far in cents" },
      { key: "balance_cents", column: "quantity", kind: "measure", label: "Balance", description: "Still owed in cents" },
      { key: "spent_at", column: "occurred_at", kind: "date", label: "Spent", description: "The day the money left; none while it is still to pay" },
      { key: "due_at", column: "second_at", kind: "date", label: "Due", description: "When it is due" }
    ]
  },
  {
    kind: "document", source: "documents", label: "Documents (estimates, proposals, contracts, invoices)",
    description: "One row per document: when it was made, sent, viewed and signed, and its amount. Proposal win rate = signed / sent.",
    timeField: "created_at",
    fields: [
      { key: "document_type", column: "type", kind: "dimension", label: "Document type", description: "estimate, proposal, contract, invoice, change_order, ... (as the template names it)" },
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "draft, open, sent, viewed, completed / signed, void, expired" },
      { key: "title", column: "label", kind: "dimension", label: "Title", description: "The document's title" },
      { key: "template_id", attr: "template_id", kind: "dimension", label: "Template", description: "The template it was made from" },
      { key: "created_by", column: "user_id", kind: "dimension", label: "Made by", description: "Who made it", ref: "user" },
      { key: "amount_cents", column: "amount_cents", kind: "measure", label: "Amount", description: "The document's total in cents (where it has one)" },
      { key: "send_count", column: "quantity", kind: "measure", label: "Times sent", description: "How many times it was sent" },
      { key: "created_at", column: "occurred_at", kind: "date", label: "Created", description: "When it was made" },
      { key: "sent_at", column: "second_at", kind: "date", label: "Sent", description: "When it was first sent" },
      { key: "viewed_at", attr: "viewed_at", kind: "date", label: "First viewed", description: "When the customer first opened it" },
      { key: "signed_at", column: "ended_at", kind: "date", label: "Signed", description: "When it was signed / accepted" },
      days("days_to_sign", "Days to sign", "Days from sending to signature", "r.ended_at", "r.second_at"),
      days("days_to_send", "Days to send", "Days from making it to sending it", "r.second_at", "r.occurred_at")
    ]
  },
  {
    kind: "labor", source: "labor", label: "Labor lists (work orders) and pay",
    description: "One row per labor list / work order: who it is assigned to, its value, when it was committed and finalized. Labor cost by crew or subcontractor.",
    timeField: "created_at",
    fields: [
      ...assignee("assignee", "The crew, person or outside company the work order is for"),
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "open, committed, finalized, archived" },
      { key: "delivery_status", attr: "delivery_status", kind: "dimension", label: "Delivery status", description: "Whether it was sent to the assignee" },
      { key: "title", column: "label", kind: "dimension", label: "Title", description: "The work order's title" },
      { key: "amount_cents", column: "amount_cents", kind: "measure", label: "Value", description: "The work order's total pay in cents" },
      { key: "paid_cents", attr: "paid_cents", kind: "measure", label: "Paid", description: "Paid so far in cents" },
      { key: "line_count", column: "quantity", kind: "measure", label: "Lines", description: "Lines on the work order" },
      { key: "created_at", column: "occurred_at", kind: "date", label: "Created", description: "When it was made" },
      { key: "committed_at", column: "second_at", kind: "date", label: "Committed", description: "When it was committed to the assignee" },
      { key: "finalized_at", column: "ended_at", kind: "date", label: "Finalized", description: "When the work was finalized (done and locked)" }
    ]
  },
  {
    kind: "material", source: "materials", label: "Material lists and orders",
    description: "One row per material list (projected and paid cost) and per material order (vendor, status). Material cost per job, by vendor, by month.",
    timeField: "created_at",
    fields: [
      { key: "record_type", column: "type", kind: "dimension", label: "Record", description: "list (a material list) or order (an order placed with a vendor)" },
      ...assignee("vendor", "The supplier an order was placed with"),
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "The list or order status" },
      { key: "title", column: "label", kind: "dimension", label: "Title", description: "The list's or order's title" },
      { key: "amount_cents", column: "amount_cents", kind: "measure", label: "Cost", description: "Projected (lists) or quoted/paid (orders) cost in cents" },
      { key: "paid_cents", attr: "paid_cents", kind: "measure", label: "Paid", description: "Paid in cents" },
      { key: "created_at", column: "occurred_at", kind: "date", label: "Created", description: "When the list was made or the order placed" }
    ]
  },
  {
    kind: "time_entry", source: "time_entries", label: "Time clock",
    description: "One row per clock-in shift: who, how long, on which project. Hours by person, overtime, labor hours per job.",
    timeField: "clocked_in_at",
    fields: [
      { key: "user_id", column: "subject_id", kind: "dimension", label: "Person", description: "Who clocked in" },
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "active (still clocked in) or closed" },
      { key: "clocked_in_at", column: "occurred_at", kind: "date", label: "Clocked in", description: "When the shift started" },
      { key: "clocked_out_at", column: "ended_at", kind: "date", label: "Clocked out", description: "When the shift ended" },
      hours("Hours worked", "Hours worked, breaks taken out"),
      { key: "break_hours", attr: "break_hours", kind: "measure", label: "Break hours", description: "Hours on break" }
    ]
  },
  {
    kind: "payroll", source: "payroll", label: "Payroll earnings",
    description: "One row per earning posted to the payroll ledger (commission, piece rate, hourly, bonus): who earned what, when.",
    timeField: "worked_at",
    fields: [
      ...assignee("payee", "Who earned it: a person, crew or outside company"),
      { key: "earning_kind", column: "type", kind: "dimension", label: "Kind", description: "commission, piece_rate, hourly, bonus, adjustment, ..." },
      { key: "subgroup", attr: "subgroup", kind: "dimension", label: "Subgroup", description: "The earning's subgroup" },
      { key: "worker_type", attr: "worker_type", kind: "dimension", label: "Worker type", description: "employee or contractor" },
      { key: "state", column: "status", kind: "dimension", label: "State", description: "accrued, eligible, paid, voided" },
      { key: "amount_cents", column: "amount_cents", kind: "measure", label: "Amount", description: "Earned in cents" },
      { key: "worked_at", column: "occurred_at", kind: "date", label: "Worked", description: "When the work was done (or the earning became eligible)" }
    ]
  },
  {
    kind: "task", source: "tasks", label: "To-dos and work items",
    description: "One row per to-do / actionable work item: who it is assigned to, when it was due and done. Overdue tasks, on-time rate, tasks done per person.",
    timeField: "created_at",
    fields: [
      { key: "title", column: "label", kind: "dimension", label: "Title", description: "The to-do's title" },
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "pending, ready, active, completed, skipped, canceled" },
      { key: "assignee_id", column: "subject_id", kind: "dimension", label: "Assignee", description: "The first person (or crew) it is assigned to" },
      { key: "assignee_kind", column: "subject_kind", kind: "dimension", label: "Assignee kind", description: "user or group" },
      { key: "plan", column: "type", kind: "dimension", label: "Work plan", description: "The scope / plan template it belongs to" },
      { key: "priority", column: "quantity", kind: "measure", label: "Priority", description: "Priority number" },
      { key: "created_at", column: "occurred_at", kind: "date", label: "Created", description: "When it was created" },
      { key: "due_at", column: "second_at", kind: "date", label: "Due", description: "When it is due" },
      { key: "completed_at", column: "ended_at", kind: "date", label: "Completed", description: "When it was done" },
      days("days_to_complete", "Days to complete", "Days from creation to completion", "r.ended_at", "r.occurred_at"),
      days("days_late", "Days late", "Days past due: done late, or still open past its due date (negative = early)", "r.ended_at", "r.second_at", true)
    ]
  },
  {
    kind: "stage", source: "stages", label: "Pipeline stages (time in stage)",
    description: "One row per pipeline stage a project went through: when it entered and left, and how long it sat there. Average days in each stage; stage conversion.",
    timeField: "entered_at",
    fields: [
      { key: "stage", column: "label", kind: "dimension", label: "Stage", description: "The stage's title" },
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "active (the project is in it now), completed (passed), skipped, canceled, pending" },
      { key: "plan", column: "type", kind: "dimension", label: "Pipeline", description: "The scope / pipeline template the stage belongs to" },
      { key: "position", column: "quantity", kind: "measure", label: "Order", description: "The stage's position in its pipeline" },
      { key: "entered_at", column: "occurred_at", kind: "date", label: "Entered", description: "When the project entered the stage" },
      { key: "left_at", column: "ended_at", kind: "date", label: "Left", description: "When it left the stage" },
      days("days_in_stage", "Days in stage", "Days spent in the stage (until now while it is still there)", "r.ended_at", "r.occurred_at", true)
    ]
  },
  {
    kind: "call", source: "calls", label: "Phone calls",
    description: "One row per customer phone call: direction, who took it, answered or missed, talk time.",
    timeField: "started_at",
    fields: [
      { key: "direction", column: "type", kind: "dimension", label: "Direction", description: "inbound or outbound" },
      { key: "state", column: "status", kind: "dimension", label: "Outcome", description: "ended (connected), no_answer, busy, failed, canceled, ..." },
      { key: "answered", attr: "answered", kind: "measure", label: "Answered", description: "1 when the call connected, 0 when not: avg it for an answer rate (x100 for percent)" },
      { key: "user_id", column: "user_id", kind: "dimension", label: "Person", description: "Who made or took the call", ref: "user" },
      { key: "contact_id", column: "contact_id", kind: "dimension", label: "Customer", description: "The contact on the call" },
      { key: "started_at", column: "occurred_at", kind: "date", label: "Started", description: "When the call started" },
      { key: "ended_at", column: "ended_at", kind: "date", label: "Ended", description: "When it ended" },
      { key: "talk_minutes", column: "duration_minutes", kind: "measure", label: "Talk minutes", description: "Minutes connected" }
    ]
  },
  {
    kind: "message", source: "messages", label: "Texts and emails",
    description: "One row per text message or email sent or received.",
    timeField: "sent_at",
    fields: [
      { key: "channel", column: "type", kind: "dimension", label: "Channel", description: "sms or email (and others)" },
      { key: "direction", attr: "direction", kind: "dimension", label: "Direction", description: "inbound or outbound" },
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "queued, sent, delivered, failed, received" },
      { key: "purpose", attr: "purpose", kind: "dimension", label: "Purpose", description: "customer_care, marketing, notification, ..." },
      { key: "user_id", column: "user_id", kind: "dimension", label: "Sent by", description: "Who sent it", ref: "user" },
      { key: "contact_id", column: "contact_id", kind: "dimension", label: "Customer", description: "The contact" },
      { key: "sent_at", column: "occurred_at", kind: "date", label: "Sent", description: "When it was sent or received" }
    ]
  },
  {
    kind: "media", source: "photos", label: "Photos and files",
    description: "One row per photo, video or file uploaded.",
    timeField: "uploaded_at",
    fields: [
      { key: "media_kind", column: "type", kind: "dimension", label: "Kind", description: "image, video, document, ..." },
      { key: "content_type", attr: "content_type", kind: "dimension", label: "File type", description: "The file's content type" },
      { key: "uploaded_by", column: "user_id", kind: "dimension", label: "Uploaded by", description: "Who uploaded it", ref: "user" },
      { key: "size_mb", column: "quantity", kind: "measure", label: "Size (MB)", description: "File size in megabytes" },
      { key: "uploaded_at", column: "occurred_at", kind: "date", label: "Uploaded", description: "When it was uploaded" }
    ]
  },
  {
    kind: "contact", source: "contacts", label: "Contacts (customers)",
    description: "One row per contact: people and companies, when they were added, how many projects they have (repeat customers).",
    timeField: "created_at",
    fields: [
      { key: "contact_kind", column: "type", kind: "dimension", label: "Kind", description: "person or company" },
      { key: "name", column: "label", kind: "dimension", label: "Name", description: "The contact's name" },
      { key: "tag", attr: "tag", kind: "dimension", label: "First tag", description: "The contact's first tag" },
      { key: "project_count", column: "quantity", kind: "measure", label: "Projects", description: "Projects the contact is on (more than 1 = repeat customer)" },
      { key: "created_at", column: "occurred_at", kind: "date", label: "Added", description: "When the contact was added" }
    ]
  },
  {
    kind: "review", source: "reviews", label: "Reviews and customer feedback",
    description: "One row per feedback / review request: sent, opened, rated, and the rating.",
    timeField: "sent_at",
    fields: [
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "created, sent, opened, rated, ..." },
      { key: "review_source", attr: "source", kind: "dimension", label: "Source", description: "Where the request came from" },
      { key: "rating", column: "quantity", kind: "measure", label: "Rating", description: "The rating given (avg for an average rating)" },
      { key: "rating_scale", attr: "rating_scale", kind: "measure", label: "Rating scale", description: "The highest rating possible" },
      { key: "sent_at", column: "occurred_at", kind: "date", label: "Requested", description: "When it was requested" },
      { key: "rated_at", column: "ended_at", kind: "date", label: "Rated", description: "When the customer rated" }
    ]
  },
  {
    kind: "spend", source: "marketing_spend", label: "Marketing spend",
    description: "One row per amount of marketing spend entered for a CRM source and period. Cost per lead / per sale by source: formula spend / leads, both grouped by lead_source_id (projects have lead_source_id too).",
    timeField: "period_start",
    fields: [
      { key: "lead_source_id", column: "subject_id", kind: "dimension", label: "CRM source (campaign)", description: "The CRM source, sub-source or campaign the money was spent on" },
      { key: "channel", attr: "channel", kind: "dimension", label: "Channel", description: "web, phone, referral, canvass, event, aggregator, paid, email, walk_in, other" },
      { key: "note", column: "label", kind: "dimension", label: "Note", description: "What the spend was" },
      { key: "amount_cents", column: "amount_cents", kind: "measure", label: "Spend", description: "Amount spent in cents" },
      { key: "period_start", column: "occurred_at", kind: "date", label: "Period start", description: "First day the spend covers" },
      { key: "period_end", column: "ended_at", kind: "date", label: "Period end", description: "Last day the spend covers" }
    ]
  },
  {
    kind: "checklist_item", source: "checklist_items", label: "Checklist items",
    description: "One row per field checklist item: done or not, who completed it, when.",
    timeField: "created_at",
    fields: [
      { key: "title", column: "label", kind: "dimension", label: "Item", description: "The checklist item" },
      { key: "checklist_kind", column: "type", kind: "dimension", label: "Checklist kind", description: "The checklist's kind" },
      { key: "status", column: "status", kind: "dimension", label: "Status", description: "pending or completed" },
      { key: "completed_by", column: "user_id", kind: "dimension", label: "Completed by", description: "Who checked it off", ref: "user" },
      { key: "created_at", column: "occurred_at", kind: "date", label: "Created", description: "When the item was added" },
      { key: "completed_at", column: "ended_at", kind: "date", label: "Completed", description: "When it was checked off" }
    ]
  }
];

/** `ATTR:<name>` in a computed field's SQL is that attrs_json value as text. */
export const ATTR_TOKEN = /ATTR:([a-z0-9_]+)/g;

export function recordKindForSource(source: string): RecordKind | null {
  return RECORD_KINDS.find((kind) => kind.source === source) || null;
}
