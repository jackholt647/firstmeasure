/**
 * Development-only: the demo company's other ways through a sale (Jack, 2026-12-15: "put the system through its
 * paces"). A lead can leave Sales part-way: at Appointment or Proposal the result **Insurance claim** starts the
 * **Insurance claim** board (contingency to approval, which starts Roofing) and **Small repair** starts the **Repair**
 * board; a signed job tagged Repair starts Repair beside the trades. Leads from the **Free inspection web form** enter
 * Sales at Appointment. All of it is ordinary data: result outcomes that only record (`action: "none"`), stage triggers
 * on `crm.disposition.recorded` with the one condition contract, `scopes.activateTemplate.v1` hand-offs, a catalog
 * source and an intake rule with an entry stage (docs/architecture/crm-overview.md, "Leaving part-way and entering
 * part-way"). Nothing sends a text or an email.
 */
import type { JsonObject } from '../../platform/storage.js';

export const DEMO_INSURANCE_BOARD = 'insurance_claim';
export const DEMO_REPAIR_BOARD = 'repair';
export const DEMO_EXIT_OUTCOMES = [
  { id: 'insurance_claim', label: 'Insurance claim', action: 'none', color: '#7c3aed' },
  { id: 'small_repair', label: 'Small repair', action: 'none', color: '#ca8a04' }
] as const;
export const DEMO_INSPECTION_SOURCE = {
  id: 'free_inspection_form', label: 'Free inspection web form', channel: 'web', parent_id: '', active: true,
  // A real website form named "Free roof inspection", or a lead the Signup Suite issues from this source.
  rules: { match: 'any', rules: [
    { field: 'lead_source.form_name', operator: 'equals', value: 'Free roof inspection' },
    { field: 'lead_source.provider', operator: 'equals', value: 'Free inspection web form' }
  ] }
};
export const demoInspectionRoutingRule = (salesId: string, appointmentId: string) => ({
  id: 'free_inspection_to_appointment', enabled: true, title: 'Free inspections go straight to an appointment',
  description: 'A lead from the free inspection web form has asked for an inspection, so it skips the first call and starts at Appointment.',
  formula: { match: 'all', conditions: [{ field: 'lead_source.source_id', operator: 'equals', value: DEMO_INSPECTION_SOURCE.id }] },
  entry: 'scope', template_id: salesId, stage_id: appointmentId
});

const EXITS = DEMO_EXIT_OUTCOMES.map((outcome) => outcome.id);
const stage = (id: string, title: string, color: string, extra: JsonObject = {}): JsonObject => ({ id, title, terminology_key: 'work.stage', completion_mode: 'manual', metadata: { color }, ...extra });
const todo = (key: string, title: string, message: string, extra: JsonObject = {}): JsonObject => ({
  id: key, automation: 'work.createTodo.v1', input: { title, message, key, priority: 2, ...(extra.input as JsonObject || {}) },
  title: String(extra.title || title), description: String(extra.description || message), explainer: message,
  ...(extra.conditions ? { conditions: extra.conditions } : {})
});
const terminology = { phase: 'Phase', stage: 'Stage', task: 'To-do', board: 'Board' };

export function demoInsuranceClaimDefinition(roofingBoardId: string): JsonObject {
  const timer = { match: 'all', rules: [{ field: 'payload.timer_id', operator: 'equals', value: 'decision_14_days' }] };
  return {
    id: DEMO_INSURANCE_BOARD, name: 'Insurance claim', category_ids: ['sales'], color: '#7c3aed', icon: 'fa-house-chimney-crack', status: 'active',
    description: 'A storm-damage claim from the signed contingency to the carrier\'s approval.',
    details: 'Contingency agreement, adjuster meeting, adjuster inspection, claim decision, supplement and approval. An approved claim starts the Roofing job.',
    work_plan: {
      title: 'Insurance claim', terminology,
      metadata: { board_color: '#7c3aed', canceled_column: { id: 'cancelled', title: 'Denied', color: '#667085' } },
      root_nodes: [{ id: 'insurance_phase', title: 'Insurance claim', terminology_key: 'work.phase', completion_mode: 'all_children', children: [
        stage('ins_contingency', 'Contingency agreement', '#7c3aed', { automation_bindings: { onReady: [
          todo('send_contingency', 'Send the contingency agreement', 'Have the homeowner sign the contingency agreement before the claim is filed, so the job is ours if the carrier approves it.')
        ] } }),
        stage('ins_meeting', 'Adjuster meeting scheduled', '#6366f1', { depends_on: ['ins_contingency'], automation_bindings: { onReady: [
          todo('confirm_adjuster_meeting', 'Confirm the adjuster meeting', 'Confirm the date and time with the homeowner and the carrier\'s adjuster, and put it on the schedule.', { input: { due_offset_minutes: 1440 } })
        ] } }),
        stage('ins_inspection', 'Adjuster inspection', '#0891b2', { depends_on: ['ins_meeting'], automation_bindings: { onReady: [
          todo('meet_adjuster', 'Meet the adjuster on the roof', 'Bring the measurement report and the storm-date photos; walk every slope and point out hail and wind damage.')
        ] } }),
        stage('ins_decision', 'Claim decision', '#0284c7', {
          depends_on: ['ins_inspection'],
          timers: [{ id: 'decision_14_days', anchor: 'ready', offset_minutes: 14 * 24 * 60 }],
          automation_bindings: {
            onReady: [todo('get_scope_of_loss', 'Get the scope of loss', 'Ask the carrier for the claim decision and the scope of loss.')],
            onTimer: [
              { id: 'decision_stalled_notice', automation: 'notification.create.v1', conditions: timer,
                input: { id: 'claim_decision_stalled_{{project.id}}', title: 'A claim decision has waited 14 days', body: '{{project.title}} has been waiting on the carrier for two weeks.', category: 'tasks' },
                title: 'Nudge after 14 days', description: 'When a claim has waited 14 days for the carrier\'s decision, the team is told.', explainer: 'Fourteen days without a claim decision notifies the team.' },
              todo('decision_stalled_call', 'Call the adjuster about the claim decision', 'The claim has waited 14 days. Call the adjuster and ask when the decision comes.',
                { conditions: timer, title: 'Call the adjuster after 14 days', description: 'After 14 days without a decision, a to-do to call the adjuster.' })
            ]
          }
        }),
        stage('ins_supplement', 'Supplement', '#4f46e5', { depends_on: ['ins_decision'], automation_bindings: { onReady: [
          todo('send_supplement', 'Send the supplement', 'List what the scope of loss missed (drip edge, starter, ice and water shield, code items, overhead and profit) with photos, and send it to the adjuster.')
        ] } }),
        stage('ins_approved', 'Approved', '#9333ea', { depends_on: ['ins_supplement'], automation_bindings: { onCompleted: [
          { id: 'approved_starts_roofing', automation: 'scopes.activateTemplate.v1', input: { template_id: roofingBoardId, instance_key: 'insurance' },
            title: 'Start the roofing job', description: 'An approved claim starts the Roofing pipeline.', explainer: 'When the claim is approved, the job starts on the Roofing board.' }
        ] } })
      ] }]
    },
    metadata: { demo_company: true }
  };
}

export function demoRepairDefinition(): JsonObject {
  return {
    id: DEMO_REPAIR_BOARD, name: 'Repair', category_ids: ['production'], color: '#ca8a04', icon: 'fa-screwdriver-wrench', status: 'active',
    description: 'A small repair from scheduling to payment.',
    details: 'Repair scheduled, repair done, invoiced and paid.',
    work_plan: {
      title: 'Repair', terminology, metadata: { board_color: '#ca8a04' },
      root_nodes: [{ id: 'repair_phase', title: 'Repair', terminology_key: 'work.phase', completion_mode: 'all_children', children: [
        stage('rep_scheduled', 'Repair scheduled', '#ca8a04', { automation_bindings: { onReady: [
          todo('schedule_repair', 'Schedule the repair', 'Agree a day with the homeowner and put the repair on the schedule.')] } }),
        stage('rep_done', 'Repair done', '#0891b2', { depends_on: ['rep_scheduled'], automation_bindings: { onReady: [
          todo('repair_photos', 'Add before and after photos', 'Photograph the repair before and after, for the homeowner and the warranty.')] } }),
        stage('rep_paid', 'Invoiced / Paid', '#4f46e5', { depends_on: ['rep_done'], automation_bindings: { onReady: [
          todo('invoice_repair', 'Send the invoice', 'Send the repair invoice and collect payment.')] } })
      ] }]
    },
    metadata: { demo_company: true }
  };
}

const exitRule = (status: string[], outcomes: string[] = EXITS) => ({ match: 'all', rules: [
  { field: 'payload.outcome_id', operator: 'in', value: outcomes },
  { field: 'event.project_id', operator: 'is_present' },
  { field: 'node.status', operator: 'in', value: status }
] });
/** The stage the lead is in finishes on an exit result (and hands off); a later stage is skipped. Each result is its own
 * trigger, named for the result, so the map can say which one makes which arrow. */
const leaveTriggers = (completes: boolean): JsonObject[] => [
  ...(completes ? DEMO_EXIT_OUTCOMES.map((outcome) => ({ id: `result_${outcome.id}`, event: 'crm.disposition.recorded', transition: 'completed', conditions: exitRule(['ready', 'active'], [outcome.id]),
    title: `Result: ${outcome.label}`, description: `Recording the result "${outcome.label}" on a lead in this stage finishes the stage, and the lead leaves Sales.` })) : []),
  { id: 'exit_result_skips', event: 'crm.disposition.recorded', transition: 'skipped', conditions: exitRule(['blocked', 'pending']),
    title: 'Skipped after a claim or repair result', description: 'A lead whose result was "Insurance claim" or "Small repair" at an earlier stage never comes to this one.' }
];
const SALES_APPOINTMENT = { 'payload.event_type_default_id': 'sales_appointment' };
const signedProposal = { id: 'proposal_signed', event: 'proposal.signed', transition: 'completed', title: 'Proposal signed' };
const sentProposal = { id: 'proposal_sent', event: 'document.sent', transition: 'completed', conditions: { 'payload.document_type': 'proposal' }, title: 'Proposal sent' };
/** What moves a lead along Sales by itself, by the stage it leaves (as the library's sales templates do). */
const FORWARD: Record<'first_call' | 'appointment' | 'proposal', JsonObject[]> = {
  first_call: [
    { id: 'appointment_booked', event: 'project.event_scheduled', transition: 'completed', conditions: SALES_APPOINTMENT, title: 'Sales appointment booked', description: 'Booking a sales appointment moves the lead to Appointment.' },
    { ...sentProposal, description: 'Sending the proposal finishes the first call.' },
    { ...signedProposal, description: 'A signed proposal finishes the first call.' }
  ],
  appointment: [
    { id: 'appointment_done', event: 'project.event.completed', transition: 'completed', conditions: SALES_APPOINTMENT, title: 'Sales appointment completed', description: 'Completing the sales appointment moves the lead to Proposal.' },
    { ...sentProposal, description: 'Sending the proposal moves the lead to Proposal.' },
    { ...signedProposal, description: 'A signed proposal finishes the appointment.' }
  ],
  proposal: [{ ...signedProposal, description: 'Signing the proposal moves the lead to Signed.' }]
};
/** Where Sales leads may be lost or cancelled from (work/movement-rules.ts), drawn on the map and enforced. */
export const demoMovementRules = (signedId: string): JsonObject[] => [
  { id: 'lost_before_signed', title: 'Lost before the sale is signed', description: 'A lead can be marked lost from any stage before Signed. Once the customer has signed, a lost sale is a cancellation.',
    to: { kind: 'lost' }, from: { before: signedId }, enforce: true },
  { id: 'cancelled_once_signed', title: 'Cancelled once the sale is signed', description: 'Only a signed sale can be cancelled.',
    to: { kind: 'cancelled' }, from: { from_stage: signedId }, enforce: true }
];
const handOffs = (where: string, boards: { insurance: boolean; repair: boolean }): JsonObject[] => [
  ...(boards.insurance ? [{ id: `${where}_to_insurance_claim`, automation: 'scopes.activateTemplate.v1', input: { template_id: DEMO_INSURANCE_BOARD, instance_key: 'claim' },
    conditions: { match: 'all', rules: [{ field: 'payload.outcome_id', operator: 'equals', value: 'insurance_claim' }] },
    title: 'Go to the insurance claim', description: `A lead whose ${where} result is "Insurance claim" leaves Sales and starts the Insurance claim pipeline.`,
    explainer: 'Recording the result "Insurance claim" starts the Insurance claim pipeline.' }] : []),
  ...(boards.repair ? [{ id: `${where}_to_repair`, automation: 'scopes.activateTemplate.v1', input: { template_id: DEMO_REPAIR_BOARD, instance_key: 'repair' },
    conditions: { match: 'all', rules: [{ field: 'payload.outcome_id', operator: 'equals', value: 'small_repair' }] },
    title: 'Go to a repair', description: `A lead whose ${where} result is "Small repair" skips the proposal and starts the Repair pipeline.`,
    explainer: 'Recording the result "Small repair" starts the Repair pipeline.' }] : [])
];

/** Adds what moves a lead through Sales and out of it part-way to the Sales board's stages (in place). */
export function addSalesMoves(nodes: JsonObject[], ids: { first_call: string; appointment: string; proposal: string; signed: string }, boards: { insurance: boolean; repair: boolean }) {
  const byId = new Map(nodes.map((node) => [String(node.id), node]));
  for (const key of ['first_call', 'appointment', 'proposal'] as const) { const node = byId.get(ids[key]); if (node) node.external_triggers = structuredClone(FORWARD[key]); }
  if (!boards.insurance && !boards.repair) return;
  for (const [key, where] of [['appointment', 'appointment'], ['proposal', 'proposal']] as const) {
    const node = byId.get(ids[key]);
    if (!node) continue;
    node.external_triggers = [...((node.external_triggers as JsonObject[]) || []), ...leaveTriggers(true)];
    const bindings = (node.automation_bindings || {}) as JsonObject;
    node.automation_bindings = { ...bindings, onCompleted: [...((bindings.onCompleted as JsonObject[]) || []), ...handOffs(where, boards)] };
  }
  const signed = byId.get(ids.signed);
  if (!signed) return;
  signed.external_triggers = leaveTriggers(false);
  if (boards.repair) {
    const bindings = (signed.automation_bindings || {}) as JsonObject;
    signed.automation_bindings = { ...bindings, onCompleted: [...((bindings.onCompleted as JsonObject[]) || []), {
      id: 'start_repair', automation: 'scopes.activateTemplate.v1', input: { template_id: DEMO_REPAIR_BOARD, instance_key: 'sold' },
      conditions: { match: 'all', rules: [{ field: 'project.tags', operator: 'contains', value: 'Repair' }] },
      title: 'Start the repair', description: 'A signed job tagged Repair starts on the Repair board.', explainer: 'A signed job tagged Repair starts on the Repair board.'
    }] };
  }
}
