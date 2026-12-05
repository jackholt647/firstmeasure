// What a new proposal covers, filled in from the project (one proposal for every trade: the workflow's piece step
// decides it, and the person usually just confirms). A workflow's `piece_select` item that writes params.scope_pieces,
// lists its own `pieces` (each with the measurement schemas, i.e. kinds of work, it is measured as) and says
// `prefill: "project.work"` starts with the pieces for the kinds of work the project already has: the measurement
// schemas of the scope templates its work plans run, and any project tag that names a kind of work ("Gutters").
// Nothing known leaves the template's own default.

import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import { listMeasurementSchemas, measurementSchemaIdsForScope } from "../platform/publication/measurement-schemas.js";
import { readDocument } from "../platform/storage.js";

export const PROJECT_WORK_PREFILL = "project.work";

/** The kinds of work (measurement schema ids) a project already has, in the dictionary's order. */
export async function projectWorkKinds(orgId: string, projectId: string): Promise<string[]> {
  if (!projectId) return [];
  const found = new Set<string>();
  const project = asObject(asObject(await readDocument(orgId, "projects", projectId).catch(() => null)).data);
  const { listPlanRecords } = await import("../work/storage.js");
  const { readScopeTemplateVersion } = await import("../scopes/storage.js");
  const plans = (await listPlanRecords(orgId, { project_id: projectId }).catch(() => [])).map(asObject).filter((plan) => cleanText(plan.status) !== "canceled");
  const branchId = cleanText(project.branch_id) || "default";
  for (const templateId of new Set(plans.map((plan) => cleanText(plan.template_id)).filter(Boolean))) {
    const template = await readScopeTemplateVersion(orgId, branchId, templateId).catch(() => null);
    for (const kind of measurementSchemaIdsForScope(asObject(template).definition)) found.add(kind);
  }
  const schemas = listMeasurementSchemas().map(asObject);
  const tags = new Set(asArray(project.tags).map((tag) => cleanText(tag).toLowerCase()).filter(Boolean));
  for (const schema of schemas) if (tags.has(cleanText(schema.id).toLowerCase()) || tags.has(cleanText(schema.title).toLowerCase())) found.add(cleanText(schema.id));
  const order = schemas.map((schema) => cleanText(schema.id));
  return [...found].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/** The piece step a workflow pre-fills from the project, if it has one. */
export function projectPieceStep(workflowDefinition: unknown): JsonObject | null {
  for (const step of asArray(asObject(workflowDefinition).steps).map(asObject)) {
    for (const item of asArray(step.items).map(asObject)) {
      if (cleanText(item.kind) === "piece_select" && cleanText(item.writes) === "params.scope_pieces" && cleanText(item.prefill) === PROJECT_WORK_PREFILL && asArray(item.pieces).length) return item;
    }
  }
  return null;
}

/** A selected piece as the workflow writes it (firstmate-doc-workflow.js piece_select). */
export function selectedPiece(piece: JsonObject): JsonObject {
  const id = cleanText(piece.id || piece.template_id);
  return { id: `piece_${id}`, template_id: id, ...(cleanText(piece.variant) ? { variant: cleanText(piece.variant) } : {}), name: cleanText(piece.name) || id, ...(cleanText(piece.icon) ? { icon: cleanText(piece.icon) } : {}) };
}

/** The step's pieces for these kinds of work, in the step's order. */
export function piecesForWorkKinds(pieces: unknown, kinds: string[]): JsonObject[] {
  const wanted = new Set(kinds);
  return asArray(pieces).map(asObject).filter((piece) => asArray(piece.measurement_schema_ids).some((kind) => wanted.has(cleanText(kind)))).map(selectedPiece);
}

/** params.scope_pieces for a new document from this workflow, or null to keep the template's default. */
export async function prefillScopePieces(orgId: string, projectId: string, workflowDefinition: unknown): Promise<JsonObject[] | null> {
  const step = projectPieceStep(workflowDefinition);
  if (!step || !projectId) return null;
  const pieces = piecesForWorkKinds(step.pieces, await projectWorkKinds(orgId, projectId));
  return pieces.length ? pieces : null;
}
