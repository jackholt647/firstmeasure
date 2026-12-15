# The salesperson's app

There is no separate sales app. A salesperson opens the one field app (the core mobile app's Home, Schedule,
Earnings and job view), and what they see is configuration: their role's apps, the job view's layout for a sales
visit, the visit's stages and the disposition flow. Everything here is data an organization (or its assistant) can
change; nothing decides a sale in code.

## The sales process it supports

1. Inside sales books a sales appointment and assigns a salesperson (the scheduler; `event_type_default_id`
   `sales_appointment`).
2. The rep sees it on Home (today) and Schedule, drives there, arrives, inspects and takes photos.
3. The rep builds the proposal and presents it on the device, by email or in the customer portal (the project's
   proposals app, `project.crew_signatures` in present mode).
4. The rep closes and takes the deposit (`project.crew_payments`).
5. The rep finishes the appointment with the disposition flow. Signing already marks the sale won; the sales
   board's own scope bindings move it to production. The disposition never does that itself.
6. A rep may create their own leads (see "Open").

## Role

The system **Salesperson** persona (`factoryPersonaDefinitions` in `workforce/access.ts`), the platform default an
organization can change in People:

- **Apps:** Home (`portal.crew_overview`, time clock off), Schedule (`portal.crew_schedule`), Earnings
  (`portal.crew_payouts` with `presentation: "commissions"`), and on a job the job view (`project.crew_overview`),
  Customer, Photos, proposals (present), payments and checklists (complete). No time clock, timesheets, receipts,
  materials or change orders. Canvassing is not shown; an organization shows it in App experience.
- **Preset upgrades:** a change here bumps `ACCESS_ROLE_PRESET_REVISION`. An organization that edited a system role's
  permissions or apps has it marked `customized_at`; an upgrade then only adds what the role lacks and keeps every
  value the organization set. An uncustomized role is replaced by the new preset (app options kept).
- **Permissions:** the crew reads for their own work (`crew.dashboard.view`, `crew.schedule.view`,
  `crew.projects.view`), present and sign (`crew.signatures.present`), build the proposal workflow
  (`crew.workflows.add`), take payments, complete checklists, and the sales facade's own reads and follow-ups.
- The old separate sales apps (`portal.sales_*`, `project.sales_overview`, capability `apps.sales`) are no longer
  shown by the role.

## Canvasser

The system **Canvasser** persona (`canvasser`, GP-641) is the door-knocking side of sales
([canvassing](canvassing.md)):

- **Apps:** Canvassing (`portal.canvassing`, the phone's home app: `experience.params.home.mobile`, see
  [app experience](app-experience.md), "Order, home app and sections"), Schedule (`portal.crew_schedule`) and Earnings
  (`portal.crew_payouts` with `presentation: "commissions"`). No office apps and no project views; `arrange_apps`,
  `project_button_todo` and `project_button_activity` off, as for the crew.
- **Permissions:** `crew.dashboard.view`, `crew.schedule.view` and the sales facade's own reads
  (`sales.dashboard.view`, `sales.schedule.view`, `sales.earnings.view`, `sales.stats.view_own`). Canvassing's routes
  need only the app; `manage_canvassing`, `view_canvassing`, `manage_company_settings` and `manage_company_users` are
  not the canvasser's.
- **Requires** `canvassing.app`: a person invited for canvassing is given it only while the organization has
  Canvassing on. An organization that already had its own role with the id `canvasser` keeps it; the seeded persona
  is not added over it.

A salesperson's own sales appointments are their work: `allAssignedProjects` (Home, Schedule) and `assignedProject`
(every project route) accept `assignedSalesAppointmentEvents` beside assigned project work.

## Disposition: `flow_template/sales_disposition`

"Finish the appointment", a library flow (`plays: true`) an organization plays as it is until it saves its own copy.
Its first step asks tactics used, selling points the customer liked, objections and notes. It then branches on the
project record, so it needs no read of its own:

| Project | Step | Choices → outcome |
| --- | --- | --- |
| `lifecycle.sold_at` set | Sold | `sold`, no effect (signing already recorded it) |
| `signature_requirements.document_count` > 0 | Proposal out | closed → `sales.markWon.v1`; follow-up appointment → `scheduling.createRequirement.v1` (sales_appointment) and a to-do; still deciding → call-back to-do; lost → reason → `sales.markLost.v1` |
| otherwise | No proposal | send one → "Send the proposal" to-do by a date; follow-up appointment; lost → reason → `sales.markLost.v1` |

Answers stay on the run. Outcome effects are automations the work engine runs on `flow.run.completed`, filled with
`{{answers.*}}` and `{{run.started_by}}`. A run of an uncopied library flow (version 0) takes its effects from the
template it pinned (`flowAutomationsForEvent` in `flows/runs.ts`). Run `tests/sales-disposition-flow.test.ts` for
changes here.

## Job view and stages on a sales visit

A rep's appointment project usually sits on the board production uses, so the sales job view is a **variant**
chosen by the kind of visit, not a layout per board. Both are platform config library entries (the production variant
is the previous default, unchanged):

- `crew_job_layout/default`, ONE variant `sales` (when `visit.kind` is `sales`), no per-board copies: header, stages, to-dos, pinned, photos, the `buttons` tile (slot
  `crew_job.actions`), action bar [directions, call, text]. Tabs: job view, Customer, Photos, proposals, payments, checklists. Buttons are SlotItems in `crew_job.actions` (slot tools), never
  tile config; "View dispo" is the handler `flows.run_view`.
- `visit_workflow/sales`: On my way (optional, with Skip) → Arrived → Inspect and photos → Build the proposal →
  Present → Close and take the deposit → Finish the appointment (`do: { type: "flow", flow_id: "sales_disposition" }`,
  transition `completed`). It is the platform fallback `visit_workflow/sales` (when `visit.kind` is `sales`), or a board's own through `visit-workflow.save`; it replaces the hard-coded `default_sales_visit` in `resolveVisitWorkflow`. A run started
  there carries source `{ kind: "visit", project_id, event_id, step_id, action_id }`.

A done stage that played a flow opens its run in the flow run viewer, so the finished disposition is one tap away.
Repair visits and production work match the fallback variant and the production stages.

## Flow access

Someone with project access (`view_projects` or `manage_projects`) plays any flow. Without it, a person plays a flow
only when all of these hold (`requirePlayer` in `flows/runs.ts`):

- the run's subject is a project they are assigned to, themselves or through an active group, on a work event or a
  sales appointment, and the visit the run names, if any, is one of theirs (`userAssignedToProject` in
  `workforce/assignment_scope.ts`, read from the stored project and run, never from what the caller says);
- the flow is a staff flow, not agentic, with no records blocks (contact, project) and no setup code (`fieldPlayable`).

The same rule answers every later step, button, jump and rollback, and the runs list (only an assigned project's).
Action blocks run as the person through the publication layer, checked as usual. Outcome effects are automations the
organization configured on the flow, run by the work engine like its rules. Run `tests/flow-field-access.test.ts` for
changes here.

## Repair and service technicians

They use the production job view and the field visit stages: on my way, arrive, the work, payment, sign-off, done.
They need no layout of their own. A repairman is the solo field persona (`repairman`), and repair visits share the
production variant by its condition.

## Master defaults

The Signup Suite master ("Fully set up") already seeds reps (Kyle, Jasmine, Ben with the Salesperson role), their
upcoming sales appointments and past ones marked won or lost. The disposition flow and the role are platform data,
so a fresh clone has them.

## Open

- Reps create their own leads with `sales.leads.create` (Salesperson has it): the existing `POST /leads` route, from
  the field app (`portal.crew_overview`), always as a `manual_lead` with `entered_by_user_id`, and only through
  `receiveLead`. The field app has no "New lead" button yet, and nothing assigns such a lead to its rep until an
  appointment is booked for them; that is intake routing on `lead.received` (an organization rule), not code.
- The assistant cannot change a role's apps; that is People › App experience.

How-to: `set_up_sales_visits`.
