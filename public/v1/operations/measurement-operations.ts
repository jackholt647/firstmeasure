import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { PlatformAuthContext } from "../platform/auth.js";
import { readDocument, type JsonObject } from "../platform/storage.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { registerAction } from "../platform/publication/actions.js";
import { backendImplementationDigest } from "../platform/publication/implementation.js";
import { systemPublicationContext, userPublicationContext } from "../platform/publication/context.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import { contentHash } from "../platform/publication/validation.js";
import { newGenerationId, recordGeneration } from "../history/storage.js";
import { withChangeSource } from "../history/source.js";
import { evaluateEquipmentFormulas, generateFromMeasurementDefaults, readMeasurementDefaults } from "../materials/measurement-defaults.js";
import { describeScope, resolveScopeAnswers, type ScopeAnswers } from "../materials/scope-variants.js";
import { readMaterialsLedger } from "../materials/calculus.js";
import { createMaterialList, createMaterialVersion, listProjectMaterialLists, patchMaterialList, systemMaterialContext } from "../materials/storage.js";
import { equipmentListsAllowed } from "../materials/resource-types.js";
import { projectScope, requiredWork, type RequiredWork } from "../labor/scope-artifacts.js";
import { projectPayContext } from "../labor/pay-sheet-publication.js";
import { generateWorkOrderDocument, workOrderDocumentId } from "../labor/work-order-documents.js";

/**
 * Operations from measurements alone (GP-294): a project's default work order, made without anyone clicking through a
 * setup, whenever it has roof measurements (a delivered report, or measurements entered by hand).
 *
 * The work order is the driver. It is a `work_order` document (labor/work-order-documents.ts) whose metadata says
 * which lists it drives, and those lists are what it is made of:
 * - materials: the organization's measurement defaults published as the project's `defaults` artifact
 *   (materials/measurement-defaults.ts), gutter lines in their own section and only for a report that measured gutters;
 * - labor: one unassigned labor list, a piece-rate line for each kind of work the job requires (install so many feet
 *   of edge metal), with no price and nobody assigned; each line covers its work item;
 * - equipment: one equipment list with the dumpster that takes the job's debris; it provides `disposal.debris`.
 * The requirements are those same work items (labor/requirements.ts), accounted for by these lines.
 *
 * A document that published a scope overrides all of it, as it overrides the defaults. Generating again replaces only
 * what this wrote: lines people added by hand stay, a labor list someone assigned and priced on a pay sheet or
 * finalized is left alone. Without `force` nothing is written when the work order already reflects the project's
 * measurements, so this can run on every report delivery, manual save and visit to the Operations tab.
 *
 * Scope-of-work variants (GP-298, materials/scope-variants.ts): when the organization's defaults ask questions about
 * the job, its answers are kept on the work order (`scope_answers`) and the lists are made for them; a job nobody
 * answered for takes each question's default. New answers (`answers`) make the lists again.
 */
const GENERATOR = "operations.measurements";
const MARK = "measurement_operations";
type Trigger = "report" | "manual" | "open" | "regenerate";
type Kind = "labor" | "equipment";

const text = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): JsonObject => (value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {});
const items = (list: JsonObject) => (Array.isArray(list.current_items) ? list.current_items : []).map(obj);
const archived = (list: JsonObject) => !!text(list.archived_at) || text(list.status) === "archived";
const ours = (item: JsonObject) => obj(item.metadata)[MARK] === true;
const round = (value: number) => Math.round(value * 100) / 100;
/** The names the lists this writes go by (GP-399): Ops shows them as the list's name. */
const LIST_TITLES: Record<Kind, string> = { labor: "Labor", equipment: "Equipment" };
/** No name of its own: empty, a placeholder, or what a list falls back to (storage names an untitled list "Materials"). */
const untitled = (list: JsonObject) => obj(list.metadata).placeholder_title === true || ["", "default", "materials"].includes(text(list.title).toLowerCase());
/** The words a list shows for a work item's unit, as the measurement defaults write them (sq, lf). */
const UNIT_WORDS: Record<string, string> = { roofing_square: "sq", ft: "lf", ft2: "sq ft", yd3: "yd³" };

/** The report the project's measurements were read from, when they come from one, and whether it measured gutters. */
async function reportGutters(ctx: PublicationContext, projectId: string, datasetId: string) {
  if (!datasetId) return false;
  try {
    const { listProjectDatasets } = await import("../platform/publication/datasets.js");
    const role = text((await listProjectDatasets(ctx, { scope: "project", organizationId: ctx.organizationId, projectId })).find((row) => row.id === datasetId)?.role);
    if (!role.startsWith("firstmeasure:")) return false;
    const { readManifest } = await import("../firstmeasure/storage.js");
    return (await readManifest(role.slice("firstmeasure:".length))).include_gutter_measurements === true;
  } catch { return false; }
}

/** Publishes the measurements of the delivered report a project links as its dataset; true when there are some. */
async function publishLinkedReportMeasurements(orgId: string, projectId: string) {
  try {
    const project = await readDocument(orgId, "projects", projectId);
    const { linkedReportId, reportDeliveredToProject } = await import("../firstmeasure/project-events.js");
    const reportId = linkedReportId(obj(project?.data));
    if (!reportId) return false;
    const { readManifest } = await import("../firstmeasure/storage.js");
    const manifest = await readManifest(reportId);
    if (!reportDeliveredToProject(manifest as unknown as JsonObject) || text(obj(manifest.organization_ref).id) !== orgId) return false;
    const { publishCompletedFirstMeasureDataset } = await import("../platform/publication/firstmeasure-datasets.js");
    await publishCompletedFirstMeasureDataset(manifest, projectId);
    return true;
  } catch (error) {
    console.warn("Publishing a linked report's measurements failed", projectId, error instanceof Error ? error.message : error);
    return false;
  }
}

/** How many containers of which size take this much debris: the smallest that holds it, else as many of the largest. */
export function dumpsters(cubicYards: number, sizes: number[]) {
  const sorted = [...new Set(sizes.filter((size) => size > 0))].sort((a, b) => a - b);
  if (!(cubicYards > 0) || !sorted.length) return null;
  const fits = sorted.find((size) => size >= cubicYards);
  if (fits) return { size: fits, count: 1 };
  const largest = sorted[sorted.length - 1]!;
  return { size: largest, count: Math.ceil(cubicYards / largest) };
}

/** The lines this writes on the labor list: each kind of work the job requires, as much as it requires, unpriced. */
export function laborLines(required: RequiredWork[]): JsonObject[] {
  return required.filter((row) => row.kind === "work" && typeof row.quantity === "number" && row.quantity > 0).map((row) => ({
    id: `mo_${row.item.replace(/[^a-z0-9]+/gi, "_")}`, section: "labor", name: row.label, quantity: round(row.quantity!), unit: UNIT_WORDS[row.unit] || row.unit || "ea",
    ...(row.measure ? { description: row.measure } : {}),
    metadata: { [MARK]: true, covers: [row.item], compensation_kind: "piece_rate", unpriced: true }
  }));
}

/** The lines this writes on the equipment list: the dumpster for the job's debris. */
export function equipmentLines(required: RequiredWork[], dumpster: { label: string; sizes: number[] }): JsonObject[] {
  const debris = required.find((row) => row.item === "disposal.debris");
  const fit = debris && typeof debris.quantity === "number" ? dumpsters(debris.quantity, dumpster.sizes) : null;
  if (!debris || !fit) return [];
  return [{
    id: "mo_dumpster", section: "equipment", name: `${fit.size} yd ${dumpster.label.toLowerCase()}`, quantity: fit.count, unit: "ea",
    description: `${round(debris.quantity!)} yd³ of debris`,
    metadata: { [MARK]: true, provides: [{ item: "disposal.debris", quantity: round(debris.quantity!) }], dumpster_size_yd: fit.size, unpriced: true }
  }];
}

/** The equipment lines the organization's own formulas add (measurement defaults `equipment.items`). */
export function formulaEquipmentLines(lines: { key: string; label: string; quantity: number; unit: string; explanation: string }[]): JsonObject[] {
  return lines.map((line) => ({ id: `mo_equipment_${line.key}`, section: "equipment", name: line.label, quantity: round(line.quantity), unit: line.unit, description: line.explanation, metadata: { [MARK]: true, equipment_formula: line.key, unpriced: true } }));
}

/** Writes this run's lines onto the list of its kind, creating it the first time. Returns the list id, or "" when left alone. */
async function writeList(orgId: string, projectId: string, kind: Kind, lines: JsonObject[], auth: PlatformAuthContext, driver: string, generationId: string, fingerprint: string) {
  const lists = (await listProjectMaterialLists(orgId, projectId)).filter((list) => !archived(list) && text(list.resource_type) === kind);
  const mine = lists.find((list) => text(obj(list.metadata)[MARK]) === kind);
  const stamped = lines.map((line) => ({ ...line, metadata: { ...obj(line.metadata), generation_id: generationId } }));
  const meta = { [MARK]: kind, driver_document_id: driver, measurement_fingerprint: fingerprint, generation_id: generationId };
  if (!mine) {
    // Someone already keeps their own list of this kind: the work order is theirs to fill in, not ours to add beside.
    if (lists.length || !lines.length) return "";
    const created = await createMaterialList(orgId, projectId, { title: LIST_TITLES[kind], resource_type: kind, items: stamped, metadata: meta }, auth);
    return text(created.id);
  }
  // Assigned and priced on a pay sheet, or finalized: the work order belongs to someone now, and is not rewritten.
  if (kind === "labor" && Object.keys(obj(obj(mine.metadata).labor_generation)).length) return text(mine.id);
  if (kind === "labor") {
    const { assertLaborListOpen } = await import("../labor/completion.js");
    if (await assertLaborListOpen(orgId, text(mine.id), { strict: true }).then(() => false, () => true)) return text(mine.id);
  }
  const kept = items(mine).filter((item) => !ours(item));
  await createMaterialVersion(orgId, text(mine.id), { expected_revision: Number(mine.revision), reason: "revision", notes: "Generated from measurements", items: [...stamped, ...kept] }, auth);
  const current = (await listProjectMaterialLists(orgId, projectId)).find((list) => text(list.id) === text(mine.id))!;
  // GP-399: a list left with no name (or a placeholder one) gets its kind's name back when it is generated again.
  const named = untitled(current) ? { title: LIST_TITLES[kind] } : {};
  await patchMaterialList(orgId, text(mine.id), { expected_revision: Number(current.revision), ...named, metadata: { ...obj(current.metadata), ...meta, ...(named.title ? { placeholder_title: false } : {}) } }, auth);
  return text(mine.id);
}

export type EnsureResult = {
  status: "generated" | "exists" | "unmeasured" | "document" | "off";
  work_order_document_id?: string; material_set_id?: string; labor_list_id?: string; equipment_list_id?: string;
  gutters?: boolean; warnings?: string[];
  /** The organization's scope-of-work questions with this job's answers and the groups they turn on (GP-298); only when it has any. */
  scope?: ReturnType<typeof describeScope>;
};

/**
 * Makes or brings up to date the project's measurement work order and the lists it drives. `auth` is the person who
 * asked; without one (a report delivered in the worker) it runs as the system for this project only.
 */
export async function ensureMeasurementOperations(orgId: string, projectId: string, options: { auth?: PlatformAuthContext | null; trigger: Trigger; force?: boolean; answers?: Record<string, string> }): Promise<EnsureResult> {
  if (!orgId || !projectId || !await isCapabilityEnabled(orgId, "platform.materials").catch(() => false)) return { status: "off" };
  const project = await readDocument(orgId, "projects", projectId).catch(() => null);
  if (!project) return { status: "off" };
  const branchId = text(obj(project.data).branch_id) || "default";
  const ctx: PublicationContext = options.auth ? userPublicationContext(options.auth, { projectId, mode: "command" })
    : systemPublicationContext({ kind: "work", organizationId: orgId, projectId, branchId, mode: "command", operations: ["materials.calculus.command", "materials.calculus.read", "datasets.value"] });
  const auth = options.auth || systemMaterialContext(orgId, branchId);

  const ledger = await readMaterialsLedger(ctx, projectId);
  if ((ledger.sets as unknown as { origin?: { type?: string } }[]).some((set) => set.origin?.type === "document")) return { status: "document" };

  // What the measurements are now. Without roof squares there is nothing to work a roof out from.
  const { effectiveProjectMeasurements } = await import("../platform/publication/firstmeasure-datasets.js");
  let measured = await effectiveProjectMeasurements(systemPublicationContext({ kind: "work", organizationId: orgId, projectId, operations: ["datasets.value"] }), projectId);
  let pay = await projectPayContext(orgId, projectId, {});
  // A delivered report the project links whose measurements never became the project's (one that was already done
  // when it was linked, like an instant report, GP-294): publish them now, as delivery would have.
  if (pay.measurement_source === "none" && await publishLinkedReportMeasurements(orgId, projectId)) {
    measured = await effectiveProjectMeasurements(systemPublicationContext({ kind: "work", organizationId: orgId, projectId, operations: ["datasets.value"] }), projectId);
    pay = await projectPayContext(orgId, projectId, {});
  }
  if (pay.measurement_source === "none") return { status: "unmeasured" };
  const gutters = measured.status === "ready" ? await reportGutters(systemPublicationContext({ kind: "work", organizationId: orgId, projectId, operations: ["datasets.value"] }), projectId, String(measured.datasetId || "")) : false;
  const driver = workOrderDocumentId({ project_id: projectId });
  const { readDocumentInstance } = await import("../documents/storage.js");
  const existing = await readDocumentInstance(orgId, driver).catch(() => null);
  const current = existing && text(existing.status) !== "void" && obj(existing.metadata)[MARK] === true ? existing : null;

  // The job's scope-of-work answers: those just given, else those its work order was made for, else the defaults.
  const { settings } = await readMeasurementDefaults(orgId);
  const answers: ScopeAnswers = resolveScopeAnswers(settings, options.answers ?? obj(current?.metadata).scope_answers);
  const variants = !!settings.workflow || !!settings.groups?.length;
  const scope = variants ? { scope: describeScope(settings, answers) } : {};
  // Without questions there are no answers, and the fingerprint is what it always was.
  const fingerprint = contentHash({ measurements: pay.measurements, gutters, ...(Object.keys(answers).length ? { answers } : {}) });

  if (!options.force && current && text(obj(current.metadata).measurement_fingerprint) === fingerprint) {
    return { status: "exists", work_order_document_id: driver, gutters, ...scope };
  }

  // 1. Materials: the measurement defaults as this project's artifact, with the work it includes.
  let defaults: Awaited<ReturnType<typeof generateFromMeasurementDefaults>>;
  try { defaults = await generateFromMeasurementDefaults(ctx, projectId, { gutters, driver_document_id: driver, answers }); }
  catch (error) {
    if ((error as { code?: string }).code === "measurement_defaults_unmeasured") return { status: "unmeasured" };
    throw error;
  }
  if (defaults.status === "document") return { status: "document" };

  // 2. Labor and equipment from what that adds up to, recorded as one generator run.
  const required = requiredWork((await projectScope(orgId, projectId)).sets, pay);
  const labor = settings.labor.enabled ? laborLines(required) : [];
  const equipmentAllowed = await equipmentListsAllowed(orgId);
  // The dumpster for the debris, then the organization's own equipment by its formulas (GP-296).
  const formulaEquipment = settings.equipment.enabled && equipmentAllowed ? await evaluateEquipmentFormulas(settings, pay.measurements) : { lines: [], warnings: [] };
  const equipment = settings.equipment.enabled && equipmentAllowed ? [...equipmentLines(required, settings.equipment.dumpster), ...formulaEquipmentLines(formulaEquipment.lines)] : [];
  const generationId = newGenerationId();
  await recordGeneration(orgId, {
    id: generationId, project_id: projectId, generator: GENERATOR, generator_version: "1", subject_type: "project", subject_id: projectId,
    user_id: text(options.auth?.userId), inputs: { trigger: options.trigger, measurement_source: pay.measurement_source, measurements: pay.measurements as JsonObject, gutters, ...(Object.keys(answers).length ? { scope_answers: answers } : {}), required_work: required.map((row) => ({ item: row.item, quantity: row.quantity })) },
    output: { labor: labor.map((line) => ({ name: line.name, quantity: line.quantity, unit: line.unit })), equipment: equipment.map((line) => ({ name: line.name, quantity: line.quantity })) }
  });
  const written = await withChangeSource({ kind: "generator", generator: GENERATOR, generator_version: "1", generation_id: generationId }, async () => ({
    labor: await writeList(orgId, projectId, "labor", labor, auth, driver, generationId, fingerprint),
    equipment: equipmentAllowed ? await writeList(orgId, projectId, "equipment", equipment, auth, driver, generationId, fingerprint) : ""
  }));

  // 3. The work order: the document that drives them, written from the labor and equipment lists as they now stand.
  const setId = defaults.status === "generated" ? defaults.set_id : "";
  const drives = [
    ...(setId ? [{ kind: "material_set", id: setId, title: "Materials", resource_type: "material" }] : []),
    ...(written.labor ? [{ kind: "material_list", id: written.labor, title: "Labor", resource_type: "labor" }] : []),
    ...(written.equipment ? [{ kind: "material_list", id: written.equipment, title: "Equipment", resource_type: "equipment" }] : [])
  ];
  let documentId = "";
  if (written.labor || written.equipment) {
    const entry = await generateWorkOrderDocument(orgId, projectId, {}, auth, { metadata: { [MARK]: true, drives, measurement_fingerprint: fingerprint, generation_id: generationId, scope_answers: answers } });
    documentId = entry.document_id;
  }
  return {
    status: "generated", work_order_document_id: documentId || undefined, material_set_id: setId || undefined,
    labor_list_id: written.labor || undefined, equipment_list_id: written.equipment || undefined, gutters,
    warnings: [...(defaults.status === "generated" ? defaults.warnings : []), ...formulaEquipment.warnings], ...scope
  };
}

/**
 * Measurements entered by hand are saved a field at a time; the work order follows once they settle, in this process,
 * a few seconds after the last save. A run that fails is logged: the next visit to Operations brings it up to date.
 */
const pending = new Map<string, NodeJS.Timeout>();
export function scheduleMeasurementOperations(orgId: string, projectId: string, auth: PlatformAuthContext | null, delayMs = 2500) {
  const key = `${orgId}:${projectId}`;
  clearTimeout(pending.get(key));
  const timer = setTimeout(() => {
    pending.delete(key);
    void ensureMeasurementOperations(orgId, projectId, { auth, trigger: "manual" })
      .catch((error) => console.warn("Measurement work order after manual measurements failed", projectId, error instanceof Error ? error.message : error));
  }, delayMs);
  timer.unref?.();
  pending.set(key, timer);
}

/** `answers`: the job's scope-of-work answers (GP-298), by question key; the host that asked them (a flow, a setup) sends them here. */
const inputSchema = z.object({ force: z.boolean().optional(), answers: z.record(z.string().trim().max(60)).optional() }).strict();
export function registerMeasurementOperationsPublication() {
  registerAction({
    id: "operations.measurements.ensure", version: "1", domain: "operations", implementation: backendImplementationDigest(),
    description: "Make or bring up to date the project's default work order from its measurements (a delivered report or measurements entered by hand), and the lists it drives: materials from the organization's measurement defaults (gutters only when the report measured them), an unassigned labor list of unpriced piece-rate work, and an equipment list with the dumpster. Nothing changes when it is already up to date, unless `force`. `answers` are the job's scope-of-work answers when the organization asks any (what kind of roof this is): they are kept on the work order and the lists are made for them. A published scope document overrides it.",
    inputSchema: zodToJsonSchema(inputSchema, { $refStrategy: "none" }) as Record<string, unknown>,
    outputSchema: { type: "object" },
    policy: { scopes: ["project"], permissions: ["manage_projects"], capabilities: ["platform.materials"] },
    effect: "write", executionKinds: ["api", "agent", "module"], idempotency: "required",
    validateInput: (input) => { inputSchema.parse(input); },
    execute: async (ctx, target, input) => {
      const parsed = inputSchema.parse(input || {});
      return ensureMeasurementOperations(ctx.organizationId, target.projectId!, { auth: ctx.auth, trigger: parsed.force || parsed.answers ? "regenerate" : "open", force: parsed.force, answers: parsed.answers });
    }
  });
}
