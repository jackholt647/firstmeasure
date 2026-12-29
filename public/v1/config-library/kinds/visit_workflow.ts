import { z } from "zod";
import type { LibraryKind, ValidationContext } from "../contracts.js";
import { CREW_JOB_CONDITION_FIELDS } from "../../platform/overview/layout.js";

/**
 * The guided field visit (docs/architecture/project-overview.md "Visit stages"): the steps a person goes through on one
 * visit, each with its buttons. A board (scope template) carries its own at `metadata.visit_workflow`; a visit whose
 * boards have none gets the platform's, the entries of this kind (`production`, `sales`), the first whose `when` holds
 * for the visit (workforce/crew_api.ts resolveVisitWorkflow). Progress is kept on the visit's event (`visit_state`).
 *
 * A step's button advances the visit (`transition`) and may first do something (`do`): start a flow, which must end
 * before the step is done, or run a published action as the person. `do` is the slot action contract
 * (docs/architecture/slots.md), limited to those two.
 */
export const VISIT_WORKFLOW_KIND = "visit_workflow";
const id = z.string().trim().min(1).max(180);
const label = z.string().trim().min(1).max(300);

export const visitDoSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("flow"), flow_id: id, surface: z.enum(["modal", "panel"]).optional(), input: z.record(z.unknown()).optional() }).strict(),
  z.object({ type: z.literal("action"), action_id: id, input: z.record(z.unknown()).optional(), confirm: z.string().trim().min(1).max(300).optional() }).strict()
]);
export type VisitDo = z.infer<typeof visitDoSchema>;

/**
 * A button either advances the visit (`transition`, after its `do`, `notify` and `effect`) or only opens one of the
 * job window's tabs (`target_tab` and no `transition`: the work is done there, the stage stays where it is).
 */
export const visitActionSchema = z.object({
  id: id.optional(),
  label,
  transition: id.optional(),
  target_tab: id.optional(),
  icon: z.string().trim().max(120).optional(),
  tone: z.enum(["success", "warning", "neutral", "danger"]).optional(),
  /** An empty message is the business's own to write (Settings › Scheduling › Confirmations, "On my way"); nothing is texted until then.
   *  `customer_text` names the appointment type's customer text (`appointment_configuration.customer_texts`) that turns this message off. */
  notify: z.object({ channel: z.enum(["sms", "email"]), message: z.string().trim().max(2000), customer_text: id.optional() }).strict().optional(),
  /** Sends the project's prepared workflow document (the board's, `scope_template_id`, else the first) to the customer:
   *  a portal link, and the PDF too with `include_pdf`. */
  effect: z.object({ kind: z.enum(["send_workflow_to_portal"]), scope_template_id: id.optional(), include_pdf: z.boolean().optional() }).strict().optional(),
  do: visitDoSchema.optional()
}).strict().refine((action) => !!action.transition || (!!action.target_tab && !action.do && !action.effect && !action.notify), {
  message: "A button needs a transition, or only a target_tab (a button that opens a tab does nothing else)."
});

export const visitStepSchema = z.object({
  id,
  title: label,
  navigation_title: label,
  kind: z.enum(["notification", "status", "workflow_prepare", "outcome", "workflow", "notes_followup", "follow_up", "summary", "complete", "checklist", "payment"]),
  description: z.string().trim().max(2000),
  action: visitActionSchema.optional(),
  actions: z.array(visitActionSchema).max(10).optional(),
  scope_template_id: id.optional(),
  target_tab: id.optional(),
  requires: z.enum(["workflow_complete", "payment_due", "workflows"]).optional(),
  when: z.object({ step_id: id, action_ids: z.array(id).min(1) }).strict().optional()
}).strict();

const workflowFields = {
  enabled: z.boolean(),
  id,
  title: label,
  /** Which visits it is for, read as a job layout variant's `when` (CREW_JOB_CONDITION_FIELDS). */
  when: z.record(z.unknown()).optional(),
  steps: z.array(visitStepSchema).min(1).max(30)
};
/** On a board (scope template `metadata.visit_workflow`): for the appointments of these event types. */
export const visitWorkflowSchema = z.object({ ...workflowFields, event_types: z.array(id).min(1).max(20) }).strict();
/** The platform's: for any visit its `when` holds for (event types optional). */
export const libraryVisitWorkflowSchema = z.object({ ...workflowFields, event_types: z.array(id).max(20).optional() }).strict();
export type LibraryVisitWorkflow = z.infer<typeof libraryVisitWorkflowSchema>;

/** The field names a condition reads, at any depth. */
function conditionFields(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) { for (const item of value) conditionFields(item, out); return out; }
  if (!value || typeof value !== "object") return out;
  const record = value as Record<string, unknown>;
  const field = String(record.field ?? record.path ?? "").trim();
  if (field) out.push(field);
  for (const key of ["rules", "all", "any", "conditions"]) if (record[key] !== undefined) conditionFields(record[key], out);
  return out;
}

/** What is wrong with a visit workflow's references: its `when`, step ids, and the published actions its buttons run. */
export function visitWorkflowProblems(data: { when?: Record<string, unknown>; steps: z.infer<typeof visitStepSchema>[] }, ctx?: Pick<ValidationContext, "registries">): string[] {
  const problems: string[] = [];
  if (data.when && Object.keys(data.when).length) {
    if (ctx) problems.push(...ctx.registries.conditions(data.when, "when"));
    for (const field of conditionFields(data.when)) {
      if (!(CREW_JOB_CONDITION_FIELDS as readonly string[]).includes(field)) problems.push(`when: ${field} cannot be read here; use ${CREW_JOB_CONDITION_FIELDS.join(", ")}.`);
    }
  }
  const ids = new Set<string>();
  for (const step of data.steps) {
    if (ids.has(step.id)) problems.push(`step ${step.id}: another step has the same id.`);
    ids.add(step.id);
    for (const action of [...(step.action ? [step.action] : []), ...(step.actions || [])]) {
      if (action.do?.type === "action" && ctx && !ctx.registries.action(action.do.action_id)) problems.push(`step ${step.id}: there is no published action ${action.do.action_id}.`);
    }
    if (step.when && !data.steps.some((other) => other.id === step.when!.step_id)) problems.push(`step ${step.id}: when names step ${step.when.step_id}, which is not in this workflow.`);
  }
  return problems;
}

export const visitWorkflowKind: LibraryKind<LibraryVisitWorkflow> = {
  kind: VISIT_WORKFLOW_KIND,
  title: "Visit workflow",
  description: "The platform's guided field visit for a visit whose boards have none of their own: its steps (the visit stages), each with its buttons (advance, start a flow, run a published action), chosen by a when over the visit (visit.kind sales or production, visit.event_type, visit.department_ids) and who is looking.",
  idPattern: /^[a-z][a-z0-9_]{0,79}$/,
  schema: libraryVisitWorkflowSchema,
  titleOf: (data, entryId) => data.title || entryId,
  validate(data, ctx) {
    return visitWorkflowProblems(data, ctx);
  }
};
