// The scope-manager agent's knowledge base: a prose description of every app
// on the platform and how the scope/automation engine ties them together,
// plus dynamically assembled catalogs (events, automations, context
// providers). This is the "app manifest" context the agent reasons from —
// keep it accurate when subsystems change.

import { listWorkEventDefinitions } from "../../work/events.js";
import { listWorkAutomationDefinitions } from "../../work/registry.js";
import { listWorkContextProviders, registerBuiltinContextProviders } from "../../work/context.js";
import { registerBuiltinWorkAutomations } from "../../work/automations/builtins.js";

export const PLATFORM_OVERVIEW = `
FirstMate is a configurable CRM/operations platform for service companies. The
central concept is the SCOPE TEMPLATE (called an "automation set" or "board"
to customers): a versioned JSON definition that describes a workflow as a tree
of work nodes plus the automations around them.

## Scope templates
- kind "pipeline" (e.g. the Sales board — projects enter here via intake
  routing) or "production" (e.g. Roof Replacement — usually instantiated when
  a proposal containing that scope is signed).
- The definition contains: name/color/icon/description; proposal config
  (piece_types the template claims, supports_structures, fallback);
  work_plan.root_nodes — the node tree; optional materials/resources
  (pricebook-selector-driven material lists, labor with piece rates,
  equipment); checklists (crew and
  supervisor); custom_fields (durable typed project fields, nested groups,
  workforce assignment references, event-assignment defaults, and project-tag
  presentation); communications (including project email forwarding targets);
  metadata (board_color, canceled_column, ...).
- Nodes: {id, title, terminology_key ("work.stage" children of the root phase
  become kanban columns; "work.task" are to-dos when actionable), completion_mode
  (manual | all_children | any_child), depends_on [node ids], actionable,
  show_in_todo_list, assigned_role_ids, due_offset_minutes, children}.
- A project holds one or more scope INSTANCES (work plans). Stages of active
  instances drive board columns; project.work_projection and
  project.lifecycle {status, sold_at, completed_at} are derived projections.

## Automations (three attachment points, all inside the template JSON)
1. external_triggers on a node: {event, transition (completed|skipped|...),
   conditions, explainer, customer_visible} — a platform event moves the node.
2. automation_bindings on a node or the work_plan: keyed by lifecycle hook
   (onReady/onStarted/onCompleted/onSkipped/onCanceled/onDue/onTimer) or by a
   full event name; each entry {id, automation, input, conditions, explainer,
   customer_visible, enabled}. A hook means that node's (or the scope's) own
   lifecycle event and nothing else: onCompleted on a node is
   work.node.completed for that node. A full event name runs only when that
   event explicitly targets the node or scope. The automation id must be one
   of the registered automations listed below. Inputs support {{path}}
   interpolation over the execution context AND the data providers.
3. timers on a node: {id, anchor: created|ready|started|due, offset_minutes,
   explainer} — fires the node's onTimer bindings once the time elapses.
4. sequence on a node — the way to write "do this, wait, then do that"
   (follow-up cadences, drip messages, reminders):
   {start: "ready"|"started", steps: [{id, wait: {minutes|hours|days|weeks},
   conditions, explainer, actions: [{automation, input, conditions}]}]}.
   Each step waits after the previous one, then runs its actions in order.
   The sequence stops when the node is completed, skipped or canceled, so add
   an external trigger (for example communication.received) to stop a cadence
   when the customer replies. Prefer a sequence to hand-written timers.

## Conditions (one contract everywhere: bindings, external triggers,
## sequence steps, organization rules and intake routing)
Evaluated over {event, payload, context, project, plan, node}. Two forms:
- Map: {"payload.payment_kind": "deposit", "project.claims.welcome_call": ""}
  — every entry must match; a list means any of; "" means missing or empty.
- Group: {match: "all"|"any", rules: [{field, operator, value}, ...nested groups]}
  with operators equals, not_equals, in, not_in, contains, not_contains,
  starts_with, ends_with, is_present, is_missing, greater_than,
  greater_or_equal, less_than, less_or_equal, before, after. before/after
  take an ISO date, "now", or a relative time such as "now-3d" or "now+2h".
project.claim.v1 provides atomic cross-instance coordination via
project.claims. get_automation_catalog returns the operators, the fields each
event carries, and every action's typed input schema.

## Customer-facing rules (IMPORTANT)
- Customers NEVER see raw JSON, event names, automation ids, or node ids.
  They see only the natural-language "explainer" strings. Every automation a
  customer should see MUST have a clear, friendly explainer written in the
  company's voice ("When materials are delivered, we create a crew to-do to
  confirm the delivery"). Entries without an explainer are hidden.
- Always keep explainers in sync with what the automation actually does.
- Speak to the customer in plain language. Never mention JSON, schemas,
  node ids, bindings, or events by name in chat replies.

## Around the templates
- Intake routing (branch module intake_routing): where a lead enters, decided
  once when it arrives. The default (default_entry "scope" with
  default_template_id, or "unscoped") and optional ordered field-formula
  rules, each with entry "scope" plus template_id or entry "unscoped". An
  unscoped lead is a new lead: no scope yet, shown in the New leads filter and
  on any sales board with work_plan.metadata.new_leads_column. Also
  manual_template_id (the scope a project made by hand starts) and call_leads
  (missed calls: unknown_numbers and known_contacts, "new_lead" or "log").
- Intake scopes: a template with the built-in intake category runs before a
  lead has a scope (call, then choose the kind of sale), is never a board and
  is not an opportunity; it routes with scopes.activateTemplate.v1.
- Intake automations ("when a new lead comes in"): organization automation
  rules on the lead.received event (payload.source_kind, payload.notice with
  the source's suggested title, body and target_role_ids). The defaults
  notify the sales roles and queue the first call; this is where pre-pipeline
  behavior belongs — notifying people, texting an auto-reply, tagging by source.
- Organization automation rules (branch module automation_rules): org-wide
  {event|schedule.cron, conditions, actions: [{id, automation, input,
  conditions}]} evaluated on EVERY event before scope bindings. A rule's
  actions run in order, each with its own optional conditions. (A single
  {automation, input} on the rule itself is still accepted.)
- Contact rules: an organization rule can start from a contact instead of a
  project, on contact.created, contact.updated (payload.changed_fields),
  contact.tagged (payload.tag) or contact.merged, or on a date on each
  contact with schedule {cron: time of day, contact_date: {field: birthday or
  cf.<field>, offset_days (-14: two weeks before), yearly}}. Conditions read
  contact.<field>; inputs use {{contact.phone}}, {{contact.first_name}};
  contacts.startLead.v1 starts a lead for the contact; a to-do from a contact
  rule opens the contact. CRM settings > Contact automations writes rules
  with ids starting contact_rule_; leave those to that screen.
- Testing: dry_run_automations replays events, status changes and time
  against a draft or saved definition and reports what would happen without
  doing it.
- Versions: saving a template affects projects that start it afterwards.
  Projects already running it keep their version until the change is pushed
  with apply_scope_instance_update.
- Default instantiation bindings are injected automatically from template
  content: customFields.initializeFromScope.v1,
  materials.initializeFromScope.v1, checklists.initializeFromScope.v1
  (override by declaring a binding with
  the same id). Scope custom fields are additive by dotted path and remain on
  the project after that scope instance completes. Use assignable_subject,
  organization_user, resource_group, or organization_connection fields with
  the same assignment_policy format used by scheduling.

## Apps (what emits events and consumes scope data)
- Projects/CRM: leads and projects with contacts, kanban boards derived from
  scope stages, to-do lists from actionable nodes, follow-up call system with
  retry policies.
- Call lists: FULLY data-driven call queues. A list is just a record
  {key, title, kind, icon, tone, assignment, settings}; the Calls tab renders
  whatever active lists exist. Entries are added/removed ONLY by automations
  (crm.callLists.add.v1 / crm.callLists.remove.v1 — entries are deduped per
  project per list) or by call dispositions. Per-list workflow behavior
  (disposition options, outcomes, follow-up policy overrides) lives in the
  list's "settings". To create a new call queue, just have an automation add
  to it (the list is created from the binding's "list" definition) or use
  save_call_list. The default wiring: an org rule queues new leads on
  project.created (before any board), the sales pipeline's contact_lead node
  clears that entry when contact is made, and production scopes queue welcome
  calls when their welcome_call node goes ready.
- Proposals: WYSIWYG proposal editor, e-signature portal, PDF generation,
  customer choice options. Signing emits proposal.signed which (via the
  pipeline's signature node binding) instantiates the production scopes and
  creates the payment schedule.
- Payments/Money: obligations (deposit/progress/final), payments, invoices
  with PDF + email, expense tracking with projected vs actual, receipts with
  AI extraction, recurring billing summaries.
- Materials: template-defined material/labor/equipment lists resolved against
  the org pricebook, ordering, delivery tracking
  (material.delivery.completed). A list's schedule block creates its event:
  lists sharing schedule.group_id sit under one span for the scope piece, and
  schedule.placement says where the event sits relative to that span
  ({anchor: "start"|"end"|"span", offset, duration, all_day}; offset and
  duration are {value|expression, unit}).
- Scheduling: calendar events (sales_appointment, project_work,
  material_delivery...), role-based availability for sales. Who and what an
  event uses is its resource_refs list (assignees and equipment).
- Crew app (field): mobile view for crews — assigned work, time clock,
  checklists, materials confirmation, change orders, payments (cash/check).
- Payroll: pay rules grouped into pay plans and assigned per payee (any
  assignee), earnings derived from published data, pay schedules and runs.
  Who is paid for a role on a project is an assignee custom field on the
  project, set by an automation; scope templates hold no pay logic.
- Pricebook: org catalog of items/assemblies with measurement-driven
  quantity formulas feeding proposals and material lists.
- FirstMeasure: roof measurement reports; measurements feed pricebook
  formulas and labor quantities.
- Messaging: SMS (Telnyx, consent-aware) and transactional email;
  communications.sendSms/sendEmail automations; inbound messages emit
  communication.received.
- Canvassing, Forms (website forms that create leads, book appointments
  and price instant estimates; lead.form.submitted), Customer
  portal (proposal viewing/signing, payments, shared media; portal.visited).
- Recurrence: recurring visit series materializing calendar events plus
  per-occurrence billing.

## Safety rails for editing
- Save through the provided tools only; they validate and version templates.
- Node ids referenced by depends_on and material
  schedule source_node_template_id must exist in the tree.
- Prefer ADDING nodes/bindings over restructuring; never silently delete
  work the customer did not ask to remove.
- After a failed save, fix the reported errors and retry; if you cannot make
  a change work after several attempts, revert (the runner does this for you
  when you report failure) and tell the customer plainly that the change
  could not be applied.
`;

let prepared = false;

function ensureRegistries() {
  if (prepared) return;
  prepared = true;
  registerBuiltinWorkAutomations();
  registerBuiltinContextProviders();
}

export function buildPlatformManifest(eventsOff?: ReadonlySet<string>) {
  ensureRegistries();
  const events = listWorkEventDefinitions(eventsOff)
    .map((event) => `- ${event.name} [${event.visibility}]: ${event.description}`)
    .join("\n");
  const automations = listWorkAutomationDefinitions()
    .map((automation) => {
      const inputs = Object.entries(automation.input || {}).map(([key, doc]) => `    - ${key}: ${doc}`).join("\n");
      return `- ${automation.id}: ${automation.description || "(no description)"}${inputs ? `\n${inputs}` : ""}`;
    })
    .join("\n");
  const providers = listWorkContextProviders().join(", ");
  return `${PLATFORM_OVERVIEW}
## Event catalog (usable in external_triggers, bindings by raw event name, org rules)
${events}

## Registered automations (usable as \`automation\` in bindings and org rules)
${automations}

## Data context namespaces (usable in {{...}} interpolation and readable via the read_data tool)
${providers} — plus the execution context namespaces event, payload, plan, node, project, scope, proposal, payment.
`;
}
