// Authoring contract for registered work automations ("actions").
//
// The registry holds the handlers; this file holds what an editor or an agent
// needs to build a valid binding without reading handler source: a title, a
// category, and a JSON Schema for the binding's `input`.
//
// Schema conventions:
//   - Text inputs accept {{template}} interpolation, so numeric inputs are
//     typed ["number","string"].
//   - `x-control` names the editor widget for a property. It is a hint only;
//     the runtime ignores it.
//   - `additionalProperties` stays true: handlers tolerate extra fields and
//     saved definitions carry them.
//   - `internal: true` marks setup/machinery actions that run from defaults
//     and are not offered in an action picker.
//
// Runtime input validation for published actions stays in
// platform/publication/work-actions.ts. tests/automation-contracts.test.ts
// keeps the two in step.

import type { JsonSchema } from "../../platform/publication/contracts.js";

export type ActionCategory = "communication" | "tasks" | "project" | "scheduling" | "documents" | "pipeline" | "payments" | "payroll" | "code" | "setup";

export type ActionCatalogEntry = {
  title: string;
  category: ActionCategory;
  internal?: boolean;
  input_schema: JsonSchema;
};

type Property = Record<string, unknown>;
const template = (title: string, description: string, extra: Property = {}): Property => ({ type: "string", title, description, "x-control": "template_text", ...extra });
const longText = (title: string, description: string): Property => template(title, description, { "x-control": "template_long_text" });
const idList = (title: string, description: string, control: string): Property => ({ type: "array", items: { type: "string" }, title, description, "x-control": control });
const choice = (title: string, description: string, values: string[], fallback?: string): Property => ({ type: "string", enum: values, title, description, ...(fallback ? { default: fallback } : {}) });
const json = (title: string, description: string): Property => ({ type: "object", additionalProperties: true, title, description, "x-control": "json" });
const numeric = (title: string, description: string, extra: Property = {}): Property => ({ type: ["number", "string"], title, description, ...extra });
const schema = (properties: Record<string, Property> = {}, required: string[] = []): JsonSchema => ({
  type: "object", additionalProperties: true, properties, ...(required.length ? { required } : {})
}) as JsonSchema;

const roles = idList("Roles", "Everyone holding one of these roles.", "role_ids");
const users = idList("People", "Specific organization users.", "user_ids");
const groups = idList("Crews and groups", "Resource groups such as crews.", "resource_group_ids");
const recipients: Property = { type: "array", title: "Recipients", description: "Alternative to a single destination: a list of addresses or recipient objects.", items: {}, "x-control": "recipients" };
const deliver = choice("Delivery", "How the customer receives it.", ["portal", "email", "none"], "none");

export const ACTION_CATALOG: Record<string, ActionCatalogEntry> = {
  "communications.sendSms.v1": { title: "Send a text message", category: "communication", input_schema: schema({
    to: template("To", "Destination phone number, usually {{project.contacts.0.phone}}."),
    text: longText("Message", "The text to send, in the business's own words: ask for them, and write a draft only when asked to. Left empty, nothing is sent. The first text to a customer gets the opt-out line by itself."),
    recipients
  }, ["text"]) },
  "communications.sendEmail.v1": { title: "Send an email", category: "communication", input_schema: schema({
    to: template("To", "Destination email address, usually {{project.contacts.0.email}}."),
    subject: template("Subject", "Subject line."),
    text: longText("Message", "Plain-text body."),
    html: longText("HTML body", "Optional HTML version of the body."),
    recipients
  }, ["subject"]) },
  "notification.create.v1": { title: "Notify the team", category: "communication", input_schema: schema({
    id: template("Dedupe id", "Stable id; a repeat with the same id updates rather than duplicates."),
    notification_id: { type: "string", title: "Declared notification", description: "Required from scope code: the id of a notification declared on the scope." },
    title: template("Title", "Headline."),
    body: longText("Message", "Body text."),
    target_department_ids: { type:"array", items:{type:"string"}, description:"Current members of these departments." }, target_role_ids: roles, target_user_ids: users,
    notify_event_assignees: { type: "boolean", title: "Tell whoever is on the appointment", description: "Also notifies the people on the appointment the trigger names (payload.event_id), such as the salesperson on an appointment set at the door, and the members of its groups. With nobody on it and no other audience, nothing is sent.", default: false },
    kind: choice("Style", "A quiet notification or a celebration.", ["passive", "celebration"], "passive"),
    category: choice("Kind", "What the notification is about; people see it as the notification's icon.", ["leads", "messages", "mentions", "tasks", "scheduling", "payments", "celebrations", "measurements", "system"], "tasks"),
    sound: choice("Sound", "Played when it arrives, for everyone who has sound on for it: a ding (for something to act on now) or a chime. Empty plays the usual sound.", ["", "ding", "chime"], ""),
    push: { type: "boolean", title: "Send push", description: "Also deliver as a push notification.", default: false },
    celebration: json("Celebration", "Celebration payload: {size: small|large, reason, text, devices: [\"desktop\"] to play it only there}."),
    frontend_action: json("When clicked", "Click-through action, for example {kind:\"open_project\", project_id:\"{{project.id}}\"}.")
  }, ["title"]) },
  "feedback.requestReview.v1": { title: "Ask the customer for feedback", category: "communication", input_schema: schema({
    channels: { type: "array", items: { type: "string", enum: ["sms", "email", "portal"] }, title: "Channels", description: "Defaults to the Feedback settings." },
    message_overrides: json("Wording overrides", "Per-run copy: sms_text, email_subject, email_body, portal_title, portal_body, portal_cta."),
    source_key: template("Request key", "Change it to create a separate request for the same project."),
    resend: { type: "boolean", title: "Send again", description: "Deliver the existing request again.", default: false },
    project_id: template("Project", "Defaults to the workflow project."),
    branch_id: template("Branch", "Defaults to the workflow branch.")
  }) },

  "feedback.requestFinished.v1": { title: "Ask recent customers for feedback", category: "communication", input_schema: schema({
    after: choice("After", "What finished: the work, the final payment, or the crew's closeout checklist.", ["work_finished", "final_payment", "crew_closeout"], "work_finished"),
    min_days: numeric("At least (days)", "Only projects that finished at least this many days ago.", { minimum: 0, maximum: 90 }),
    max_days: numeric("At most (days)", "Only projects that finished at most this many days ago.", { minimum: 1, maximum: 120 })
  }) },

  "payments.sendInvoiceReminders.v1": { title: "Remind customers about unpaid invoices", category: "communication", input_schema: schema({
    send_hour: numeric("Earliest hour", "The hour of the day, 0 to 23, from which reminders go out, in the organization's time.", { minimum: 0, maximum: 23 }),
    steps: { type: "array", title: "Reminders", description: "One email per invoice and step. Never sent for an invoice that is paid, void, disputed or on hold.", maxItems: 12, items: { type: "object", additionalProperties: false, required: ["id", "offset_days", "subject", "message"], properties: {
      id: { type: "string", title: "Id", description: "Stays the same when the wording changes, so nobody is reminded twice." },
      offset_days: { type: "integer", minimum: -60, maximum: 365, title: "Days from the due date", description: "-3 is three days before it is due, 0 the day it is due, 7 a week after." },
      subject: { type: "string", title: "Subject", description: "{company}, {customer}, {invoice}, {amount}, {due_date} and {days_past_due} are filled in." },
      message: { type: "string", title: "Message", description: "Takes the same placeholders." }
    } } }
  }, ["steps"]) },

  "work.createTodo.v1": { title: "Create a to-do", category: "tasks", input_schema: schema({
    title: template("Title", "What needs doing."),
    message: longText("Details", "Description shown on the to-do."),
    department_ids: { type:"array", items:{type:"string"}, description:"Responsible departments; omitted inherits the current work item." }, assigned_role_ids: roles, assigned_user_ids: users, assigned_resource_group_ids: groups,
    key: { type: "string", title: "Once per job", description: "A short name that makes this to-do once per project, and once per scheduled visit when it is assigned to whoever is on the job, however many boards or reschedules fire it (e.g. call_customer).", maxLength: 80 },
    assign_to_event_assignees: { type: "boolean", title: "Assign to whoever is on the job", description: "Also assigns the to-do to the people and groups on the scheduled event this was triggered by (a project.event_scheduled completion), and ties it to that event.", default: false },
    priority: numeric("Priority", "0 (normal) to 9 (highest).", { minimum: 0, maximum: 9 }),
    due_offset_minutes: numeric("Due after (minutes)", "Minutes from creation until it is due.", { "x-control": "duration_minutes" }),
    metadata: json("Advanced", "kind, type_tags, frontend_action.")
  }, ["title"]) },
  "crm.callLists.add.v1": { title: "Add to a call list", category: "tasks", input_schema: schema({
    list: { type: "object", additionalProperties: true, title: "Call list", description: "The list is created if it does not exist.", "x-control": "call_list", required: ["key"],
      properties: { key: { type: "string", title: "Key" }, title: { type: "string", title: "Name" }, description: { type: "string", title: "Description" }, kind: { type: "string", title: "Kind" }, icon: { type: "string", title: "Icon" }, tone: { type: "string", title: "Tone" }, sort_order: { type: "number", title: "Order" }, assigned_role_ids: roles, assigned_user_ids: users, metadata: json("Advanced", "List metadata.") } },
    title: template("Entry title", "What the caller sees for this entry.")
  }, ["list"]) },
  "crm.callLists.remove.v1": { title: "Remove from call lists", category: "tasks", input_schema: schema() },
  "lists.add.v1": { title: "Add to a list", category: "tasks", input_schema: schema({
    list: { type: "object", additionalProperties: true, title: "List", description: "The list is created if it does not exist.", "x-control": "call_list", required: ["key"],
      properties: { key: { type: "string", title: "Key" }, title: { type: "string", title: "Name" }, description: { type: "string", title: "Description" },
        list_kind: { type: "string", enum: ["call", "mixed", "flow"], title: "What the list is", description: "call: every entry is a call. mixed: a worklist, the person chooses to call, text, email or skip. flow: a flow is played per entry.", default: "call" },
        flow_id: { type: "string", title: "Flow", description: "The flow a flow list plays per entry; on a call list, the call script." },
        assigned_role_ids: roles, assigned_user_ids: users, metadata: json("Advanced", "List metadata.") } },
    subject: choice("What goes on the list", "The project, or its contact alone.", ["project", "contact"], "project"),
    per_day: { type: "boolean", title: "A new list each day", description: "Keeps one list per day, such as today's calls.", default: false },
    reopen: { type: "boolean", title: "Put back if already worked", description: "false leaves an entry that was already worked as it is.", default: true },
    title: template("Entry title", "What the person working the list sees for this entry.")
  }, ["list"]) },
  "lists.remove.v1": { title: "Remove from a list", category: "tasks", input_schema: schema({
    list_key: template("List", "The list's key; empty removes from every list."),
    subject: choice("What comes off", "The project, or its contact alone.", ["project", "contact"], "project")
  }) },
  "contacts.startLead.v1": { title: "Start a lead for the contact", category: "pipeline", input_schema: schema({
    title: template("Lead title", "Defaults to the contact's address or name."),
    summary: longText("What it is for", "Shown on the new lead, such as Yearly gutter cleaning."),
    source_kind: template("Source", "How the lead arrived, for reports and source rules; defaults to contact_rule."),
    role: template("Contact's role", "Their role on the new project, such as Homeowner."),
    address: template("Address", "Defaults to the contact's address."),
    notify: { type: ["boolean", "string"], title: "Send the new-lead notice", description: "false skips the notice the lead.received rules act on.", default: true }
  }) },
  "contacts.setField.v1": { title: "Set a contact field", category: "pipeline", input_schema: schema({
    field: { type: "string", title: "Field", description: "A contact field's path (Settings › Fields, contacts), such as partner_stage; cf. in front is allowed.", "x-control": "contact_field" },
    value: template("Value", "The value to set; for a choice field, one of its options. Empty clears the field.")
  }, ["field"]) },
  "punchlist.request.v1": { title: "Ask the customer for a punch list", category: "tasks", input_schema: schema({
    title: template("Heading", "Shown to the customer."), description: longText("Message", "Body copy shown to the customer."),
    instance_key: template("List key", "Distinguishes several lists on one project."),
    terminology_key: { type: "string", title: "Terminology key", description: "The noun to use; defaults to punch_list." },
    labels: json("Wording overrides", "noun, request_title, request_body, submit_cta, accept_cta."),
    config: json("Rules", "required, customer_can_add, customer_can_edit, max_items, require_photo, require_comment, allow_empty, require_submit_signature, require_accept_signature.")
  }) },

  "project.patch.v1": { title: "Update project fields", category: "project", input_schema: schema({
    values: { type: "object", additionalProperties: true, title: "Fields", description: "Field names and the values to write. Values support {{template}} interpolation.", "x-control": "field_values" }
  }, ["values"]) },
  "project.claim.v1": { title: "Claim a one-time key", category: "project", input_schema: schema({
    key: template("Key", "Claim name, for example welcome_call. The first caller wins; later steps can condition on project.claims.<key>.holder."),
    holder: template("Holder", "Defaults to this scope instance.")
  }, ["key"]) },

  "scheduling.createRequirement.v1": { title: "Add an appointment to schedule", category: "scheduling", input_schema: schema({
    event_type_default_id: { type: "string", title: "Appointment type", description: "Calendar event type.", "x-control": "event_type" },
    title: template("Title", "Event title."),
    kind: { type: "string", title: "Kind", description: "project_work, material_delivery, ..." },
    resource_refs: { type: "array", items: {}, title: "Assigned resources", description: "Concrete assignments: [{kind:\"equipment_unit\", id, name, role}].", "x-control": "json" },
    resource_requirements: { type: "array", items: {}, title: "Required resources", description: "Type-only requirements: [{kind:\"equipment_type\", equipment_type_id, label, quantity}].", "x-control": "json" }
  }, ["event_type_default_id"]) },
  "scheduling.createRequirements.v1": { title: "Add several appointments to schedule", category: "scheduling", input_schema: schema({
    requirements: { type: "array", items: { type: "object", additionalProperties: true }, title: "Appointments", description: "A list of appointment requirements (same fields as a single one).", "x-control": "json" }
  }, ["requirements"]) },
  "scheduling.createPerStructure.v1": { title: "Add one appointment per structure", category: "scheduling", input_schema: schema({
    event_type_default_id: { type: "string", title: "Appointment type", description: "Calendar event type used for each structure.", "x-control": "event_type" }
  }, ["event_type_default_id"]) },

  "documents.issue.v1": { title: "Issue a document", category: "documents", input_schema: schema({
    document_type: { type: "string", title: "Document type", description: "Uses the organization's default template for the type.", "x-control": "document_type" },
    template_id: { type: "string", title: "Template", description: "A specific document template; overrides the type.", "x-control": "document_template" },
    title: template("Title", "Optional document title."),
    params: { type: "object", additionalProperties: true, title: "Document values", description: "Values for the document's parameters; support {{template}} interpolation.", "x-control": "field_values" },
    deliver,
    recipients,
    consent_contact: template("Consent contact", "Contact whose messaging consent applies."),
    workflow_id: { type: "string", title: "Workflow", description: "Optional workflow document to attach." }
  }) },
  "completion.request.v1": { title: "Request completion sign-off", category: "documents", input_schema: schema({
    mode: choice("Experience", "Document, guided workflow, or both.", ["document", "workflow", "hybrid"], "document"),
    deliver,
    params: json("Details", "Completion date, work summary, warranty summary and final payment."),
    tab: json("Portal tab", "Optional customer portal tab descriptor.")
  }) },

  "scopes.activateTemplate.v1": { title: "Start another scope", category: "pipeline", input_schema: schema({
    template_id: { type: "string", title: "Scope", description: "The scope template to start on this project.", "x-control": "scope_template" },
    instance_key: template("Instance key", "Set to allow the same scope to start more than once.")
  }, ["template_id"]) },
  "scopes.activateFromProposal.v1": { title: "Start the scopes sold on the proposal", category: "pipeline", input_schema: schema() },
  "sales.markWon.v1": { title: "Mark the sale won", category: "pipeline", input_schema: schema({
    reason: template("Note", "Optional note kept with the outcome.")
  }) },
  "sales.markLost.v1": { title: "Mark the sale lost", category: "pipeline", input_schema: schema({
    reason: template("Reason", "Why it was lost; kept with the outcome.")
  }) },
  "sales.reopen.v1": { title: "Reopen a won sale", category: "pipeline", input_schema: schema({
    reason: template("Reason", "Why the sale is open again.")
  }) },
  "work.finishItem.v1": { title: "Finish this to-do", category: "tasks", input_schema: schema({
    transition: choice("How", "Completed counts it as done; skipped closes it without doing it.", ["completed", "skipped"]),
    reason: template("Reason", "Why it finished, for the history.")
  }) },
  "sales.startRescission.v1": { title: "Start the cancellation window", category: "pipeline", input_schema: schema({
    rule_id: template("Rule", "A rescission rule to use instead of the first one whose conditions match.")
  }) },

  "payments.ensureReceivables.v1": { title: "Create the payment schedule", category: "payments", internal: true, input_schema: schema() },
  "payments.reconcileRecognition.v1": { title: "Recognize milestone payments", category: "payments", internal: true, input_schema: schema() },
  "documents.dispatchOnSigned.v1": { title: "Run a signed document's behaviors", category: "documents", internal: true, input_schema: schema() },

  "payroll.refreshEarnings.v1": { title: "Refresh earnings from pay rules", category: "payroll", input_schema: schema({
    payee_type: choice("Payee type", "Refresh one payee. Leave out to refresh everyone with a pay setup.", ["organization_user", "resource_group", "organization_connection"]),
    payee_id: { type: "string", title: "Payee", description: "That payee's id." }
  }) },

  "customFields.initializeFromScope.v1": { title: "Add the scope's project fields", category: "setup", internal: true, input_schema: schema() },
  "materials.initializeFromScope.v1": { title: "Generate the scope's resource lists", category: "setup", internal: true, input_schema: schema() },
  "checklists.initializeFromScope.v1": { title: "Create the scope's checklists", category: "setup", internal: true, input_schema: schema() },
  "checklists.addStageDefaults.v1": { title: "Add the stage's default checklists", category: "setup", internal: true, input_schema: schema() },
  "scopes.reconcileProjectResources.v1": { title: "Reconcile resources", category: "setup", internal: true, input_schema: schema() },

  "scope.code.run.v1": { title: "Run custom code", category: "code", input_schema: {
    type: "object", additionalProperties: false, required: ["id", "source", "inputSchema", "outputSchema"],
    properties: {
      id: { type: "string", title: "Program id", description: "Stable id for this program within the scope." },
      source: { type: "string", title: "Code", description: "JavaScript run in the bounded sandbox.", "x-control": "code" },
      policy: { type: "string", enum: ["live", "frozen"], default: "frozen", title: "Code version", description: "Frozen pins the code a running instance started with." },
      mode: { type: "string", enum: ["evaluate", "command"], default: "evaluate", title: "Mode", description: "Evaluate only reads; command may invoke declared actions." },
      inputs: { type: "object", title: "Inputs", description: "Values passed to the program.", "x-control": "json" },
      inputSchema: { type: "object", title: "Input schema", "x-control": "json" },
      outputSchema: { type: "object", title: "Output schema", "x-control": "json" },
      bindings: { type: "object", title: "Data and actions", description: "The published data sources and actions this program may use.", "x-control": "json" }
    }
  } as JsonSchema }
};

export function actionCatalogEntry(id: string): ActionCatalogEntry | null {
  return ACTION_CATALOG[String(id || "").trim()] || null;
}
