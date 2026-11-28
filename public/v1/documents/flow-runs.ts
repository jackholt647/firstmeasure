import { randomUUID } from "node:crypto";
import type { JsonObject } from "../platform/storage.js";

/**
 * A document's flow run (docs/architecture/flows.md, "What phase 4 built"; decision 19): with the organization's
 * `platform.flows_documents` switch on, the run of a document's workflow, decoded by `document_workflow@1`, mirrors the
 * stepper. Navigation stays in the browser; the run is started and kept in step at the moments the stepper already
 * saves its state (`updateDocumentWorkflowState`), inside that same save, which records `workflow_state.run_id`.
 * Fills keep the existing write path through `saveDocumentInstance`, so document revisions are unchanged; the run
 * holds the path and step, and no answers (every block of a decoded document flow fills the document).
 *
 * A customer-portal token route never creates a run: those routes write no workflow state today, so no run starts
 * before the moment they would write. A run is never played through `/v1/flows` routes: it is the document's.
 */
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

export type DocumentWorkflowState = { current_step: string; completed_steps: string[]; run_id?: string };
/** The id a document run's flow has: the workflow it decodes. */
export const documentRunFlowId = (workflowId: string) => `document_workflow:${workflowId}`;

/**
 * Starts or moves the document's run to `state` and returns the run id to record (or the one already recorded when
 * the switch is off, so an older run stays readable). Never throws: a run that cannot be kept is logged, and the
 * document's save goes on as it always has.
 */
export async function syncDocumentRun(orgId: string, document: JsonObject, definition: JsonObject, state: DocumentWorkflowState, userId: string): Promise<string> {
  const recorded = text(object(document.workflow_state).run_id);
  try {
    const { isAppFlagEnabled } = await import("../platform/app_flags.js");
    if (!(await isAppFlagEnabled(orgId, "platform", "flows_documents"))) return recorded;
    const [{ decodeDocumentWorkflow }, { flowHash }, storage] = await Promise.all([
      import("../flows/decode/document-workflow-v1.js"), import("../flows/decode/guided-steps-v1.js"), import("../flows/storage.js")]);
    const ref = object(document.workflow_ref), template = object(document.template_ref);
    const workflowId = text(ref.workflow_id), version = Number(ref.version || 0);
    const produces = { module: { id: text(template.template_id) || "document", ...(Number(template.version) > 0 ? { version: Number(template.version) } : {}) },
      ...(text(document.document_type) ? { document_type: text(document.document_type).slice(0, 80) } : {}), ...(text(template.template_id) ? { template_id: text(template.template_id).slice(0, 120) } : {}) };
    const flow = decodeDocumentWorkflow(definition, { produces, id: workflowId }) as JsonObject;
    const steps = array(flow.steps).map(object);
    // Stored step ids are what the stepper saves; the run names the decoded step each plays as.
    const decodedId = (stored: string) => text(steps.find((step) => text(object(object(step.presentation).step).id) === stored)?.id);
    const stepId = decodedId(state.current_step) || text(steps[0]?.id);
    const path = state.completed_steps.map(decodedId).filter(Boolean);
    const done = steps.length > 0 && steps.every((step) => path.includes(text(step.id)));
    const time = new Date().toISOString();
    const hash = flowHash(flow);
    const flowId = documentRunFlowId(workflowId);
    const actor = (events: Array<{ type: "started" | "entered" | "left" | "abandoned"; step_id?: string; data?: JsonObject }>, run: { step_id: string; path: string[]; status: string }) =>
      events.map((event) => ({ type: event.type, at: time, actor_id: userId, step_id: event.step_id || "", block_id: "", data: event.data || {}, state: { step_id: run.step_id, path: run.path, status: run.status } }));
    const existing = recorded ? await storage.readRun(orgId, recorded) : null;
    if (existing && existing.flow_id === flowId && existing.flow_version === version && existing.definition_hash === hash) {
      const left = path.filter((id) => !existing.path.includes(id));
      const status = done ? "done" : "open";
      if (existing.step_id === stepId && !left.length && existing.status === status && existing.path.length === path.length) return existing.id;
      const next = { ...existing, step_id: stepId, path, status: status as "open" | "done", updated_at: time, finished_at: done ? existing.finished_at || time : "" };
      if (!(await storage.updateRun(orgId, next, existing.revision))) return existing.id;
      await storage.appendRunEvents(orgId, existing.id, actor([...left.map((id) => ({ type: "left" as const, step_id: id })),
        ...(existing.step_id !== stepId ? [{ type: "entered" as const, step_id: stepId }] : [])], next));
      return existing.id;
    }
    // A different workflow (or version) than the recorded run's: that run is left behind, abandoned, and a new one starts.
    if (existing && existing.status === "open") {
      const ended = { ...existing, status: "abandoned" as const, updated_at: time, finished_at: time };
      if (await storage.updateRun(orgId, ended, existing.revision)) await storage.appendRunEvents(orgId, existing.id, actor([{ type: "abandoned", data: { reason: "workflow_changed" } }], ended));
    }
    const projectId = text(document.project_id);
    const run = {
      id: `flowrun_${randomUUID().replace(/-/g, "")}`, flow_id: flowId, flow_version: version, status: (done ? "done" : "open") as "open" | "done", step_id: stepId, path, answers: {},
      contact_id: "", project_id: projectId, call_id: "", outcome_id: "", source: { kind: "document", ...(projectId ? { project_id: projectId } : {}) }, started_by: userId,
      started_at: time, updated_at: time, finished_at: done ? time : "", revision: 1,
      schema_version: 1, definition_hash: hash, forward: [], style: { id: "document_stepper" }, audience: text(flow.audience) || "staff",
      deliverable: { document_id: text(document.id), workflow_id: workflowId, workflow_version: version, ...(text(template.template_id) ? { template_id: text(template.template_id) } : {}) },
      subject: { document_id: text(document.id), ...(projectId ? { project_id: projectId } : {}) }, effects: []
    };
    await storage.insertRun(orgId, run);
    await storage.appendRunEvents(orgId, run.id, actor([{ type: "started", data: { flow_version: version, definition_hash: hash, schema_version: 1, decoded_from: object(object(flow.metadata).decoded_from), source: run.source } },
      ...path.map((id) => ({ type: "left" as const, step_id: id })), { type: "entered", step_id: stepId }], run));
    return run.id;
  } catch (error) {
    console.warn("A document's flow run could not be kept; the document saves as before.", error);
    return recorded;
  }
}
