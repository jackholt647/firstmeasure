import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { listActions, registerAction } from "../publication/actions.js";
import { registerDataProvider } from "../publication/providers.js";
import { backendImplementationDigest } from "../publication/implementation.js";
import type { JsonSchema, PublicationContext } from "../publication/contracts.js";
import { badRequest, forbidden } from "../errors.js";
import { hasPermission } from "../auth.js";
import { libraryEntries } from "../../config-library/library.js";
import type { JsonObject } from "../storage.js";
import { VISIT_WORKFLOW_KIND, visitWorkflowProblems, visitWorkflowSchema, type LibraryVisitWorkflow } from "../../config-library/kinds/visit_workflow.js";
import { CREW_JOB_CONDITION_FIELDS, CREW_JOB_KEY_PATTERN } from "./layout.js";
import { crewJobVisitContext } from "./crew-job.js";
import { evaluateConditions } from "../../work/conditions.js";

/**
 * The visit stages an administrator's agent sets (docs/architecture/project-overview.md "Visit stages"): a board's visit
 * workflow, `metadata.visit_workflow` on its scope template, read and written as published data and an action so the
 * assistant changes it with platform_read / platform_invoke. A board without one gets the platform's (config library
 * kind `visit_workflow`), which this reads but never writes. Saving checks the workflow as the library kind does.
 */
export const VISIT_WORKFLOW_EDIT_PERMISSION = "manage_company_settings";
const text = (value: unknown) => String(value ?? "").trim();
const asObject = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" }) as JsonSchema;

/**
 * The platform's visit workflow for a visit whose boards have none (config library `visit_workflow`): the first entry,
 * by id, that is enabled, is for the visit's event type (when it names any) and whose `when` holds for the visit.
 * A notify that names a customer text the appointment type turned off is dropped (the step stays).
 */
export function platformVisitWorkflow(eventValue: JsonObject, entries: Array<{ id: string; data: LibraryVisitWorkflow }>, boards: readonly string[] = []): JsonObject | null {
  const event = asObject(eventValue);
  const eventType = text(event.event_type_default_id || event.type_id || event.kind).toLowerCase();
  const texts = asObject(asObject(event.appointment_configuration).customer_texts);
  const context = { visit: crewJobVisitContext(event, boards) };
  const withNotify = (action: JsonObject) => {
    const notify = asObject(action.notify);
    if (!Object.keys(notify).length) return action;
    const { customer_text: customerText, ...message } = notify;
    if (customerText && texts[text(customerText)] === false) { const { notify: _off, ...rest } = action; return rest; }
    return { ...action, notify: message };
  };
  for (const entry of [...entries].sort((a, b) => a.id.localeCompare(b.id))) {
    const workflow = entry.data;
    if (!workflow || workflow.enabled === false || !workflow.steps?.length) continue;
    const types = (workflow.event_types || []).map((type) => text(type).toLowerCase());
    if (types.length && !types.includes(eventType)) continue;
    if (workflow.when && Object.keys(workflow.when).length && !evaluateConditions(workflow.when, context as Record<string, unknown>, { payloadFallback: false })) continue;
    const steps = workflow.steps.map((step) => ({
      ...step,
      ...(step.action ? { action: withNotify(step.action as JsonObject) } : {}),
      ...(step.actions ? { actions: step.actions.map((action) => withNotify(action as JsonObject)) } : {})
    }));
    return { id: workflow.id, title: workflow.title, generated_default: true, event_types: eventType ? [eventType] : [], steps };
  }
  return null;
}

/** A board's own visit workflow, wherever its definition keeps it. */
export function boardVisitWorkflow(template: JsonObject): JsonObject | null {
  const definition = asObject(template.definition);
  const workflow = asObject(asObject(definition.metadata).visit_workflow || asObject(asObject(definition.work_plan).metadata).visit_workflow);
  return Object.keys(workflow).length ? workflow : null;
}

const boardSchema = z.string().regex(CREW_JOB_KEY_PATTERN).describe("The board (scope template id) whose visits these stages are for.");
const saveInput = z.object({ board: boardSchema, workflow: visitWorkflowSchema.nullable().describe("The whole workflow, or null to drop the board's own so the platform's shows.") }).strict();
const checkSave = (value: unknown) => {
  const input = saveInput.safeParse(value);
  if (!input.success) throw badRequest("visit_workflow_invalid", input.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" "));
  const problems = input.data.workflow ? visitWorkflowProblems(input.data.workflow) : [];
  if (problems.length) throw badRequest("visit_workflow_invalid", problems.join(" "));
};

async function saveBoardWorkflow(ctx: PublicationContext, board: string, workflow: JsonObject | null) {
  if (!ctx.auth || !hasPermission(ctx.auth, VISIT_WORKFLOW_EDIT_PERMISSION)) throw forbidden("visit_workflow_permission", "Changing a visit's stages needs permission to manage company settings.");
  const { readScopeTemplate, saveScopeTemplate } = await import("../../scopes/storage.js");
  if (workflow) {
    // The published actions its buttons run must exist (the library kind checks the same through its registries).
    const known = new Set(listActions().map((entry) => entry.id));
    const missing = visitWorkflowProblems(workflow as never, { registries: { action: (id: string) => known.has(id), conditions: () => [] } as never });
    if (missing.length) throw badRequest("visit_workflow_invalid", missing.join(" "));
  }
  const branchId = text(ctx.branchId) || "default";
  const template = asObject(await readScopeTemplate(ctx.organizationId, branchId, board));
  const definition = asObject(template.definition);
  const metadata = { ...asObject(definition.metadata) };
  if (workflow) metadata.visit_workflow = workflow; else delete metadata.visit_workflow;
  const saved = asObject(await saveScopeTemplate(ctx.organizationId, branchId, { ...definition, id: board, metadata, expected_version: Number(template.version || 0) }, { publicationAuthorId: text(ctx.auth?.userId) }));
  return { ok: true, board, version: Number(saved.version || 0), workflow };
}

let registered = false;
export function registerVisitWorkflowPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "visit-workflow", version: "1", apps: ["crew", "projects"], exports: {
    stages: {
      description: `The visit stages of every board: each board's own visit workflow (scope template metadata.visit_workflow, null when it has none) and the platform's (by id; a board without its own gets the first whose when holds for the visit). A workflow: { enabled, id, title, event_types (appointment event types it is for), when? (the one condition contract over ${CREW_JOB_CONDITION_FIELDS.join(", ")}), steps: [{ id, title, navigation_title, kind, description, action? | actions?: [{ id, label, transition, icon?, tone?, notify?, do? }], target_tab?, when? }] }. A button's do starts a flow ({ type: "flow", flow_id }) that must end before the stage is done, or runs a published action as the person ({ type: "action", action_id, input? }). Also whether this person may change them (can_edit).`,
      schema: { type: "object", additionalProperties: true } as JsonSchema, schemaVersion: "1",
      access: { scopes: ["organization", "project"], permissions: [] },
      read: async (ctx) => {
        const { listScopeTemplates } = await import("../../scopes/storage.js");
        const templates = await listScopeTemplates(ctx.organizationId, text(ctx.branchId) || "default").catch(() => [] as JsonObject[]);
        return { value: {
          boards: templates.filter((template) => template.enabled !== false && text(template.status) !== "archived").map((template) => ({ id: text(template.id), name: text(template.name) || text(template.id), workflow: boardVisitWorkflow(template) })),
          platform: Object.fromEntries(libraryEntries<LibraryVisitWorkflow>(VISIT_WORKFLOW_KIND).map((entry) => [entry.id, entry.data])),
          can_edit: !!ctx.auth && hasPermission(ctx.auth, VISIT_WORKFLOW_EDIT_PERMISSION)
        } };
      }
    }
  } });
  registerAction({ id: "visit-workflow.save", version: "1", domain: "workforce", implementation: backendImplementationDigest(), outputSchema: { type: "object", additionalProperties: true },
    effect: "write", idempotency: "required", executionKinds: ["api", "agent"],
    description: "Replace one board's visit stages: { board (a scope template id from visit-workflow.stages), workflow (the whole visit workflow, as visit-workflow.stages describes) or null to drop the board's own so the platform's shows }. Read visit-workflow.stages first and change only what was asked. New visits and open job views use it at once; a visit keeps the stages it has already done. Needs permission to manage company settings.",
    inputSchema: json(saveInput) as Record<string, unknown>,
    policy: { scopes: ["organization", "project"], permissions: [VISIT_WORKFLOW_EDIT_PERMISSION] },
    validateInput: checkSave,
    execute: async (ctx, _target, value) => { const input = saveInput.parse(value); return saveBoardWorkflow(ctx, input.board, (input.workflow as JsonObject | null) || null); } });
}
