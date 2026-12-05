import { newGenerationId, recordGeneration } from "../history/storage.js";
import { withChangeSource } from "../history/source.js";
import { lineFacts } from "../history/diff.js";
import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { measurementSchemaIdsForScope } from "../platform/publication/measurement-schemas.js";
import { createMaterialVersion, patchMaterialList, readMaterialList } from "../materials/storage.js";
import { ASSIGNEE_TYPE_BY_KIND, readAssignee, requireActor, requireAssignee, type Actor, type Assignee } from "./assignees.js";
import { workItem } from "../platform/publication/work-items.js";
import { projectScope, requiredWork, type RequiredWork } from "./scope-artifacts.js";
import { capabilitiesFor } from "./capabilities.js";
import { evaluatePaySheet, listPaySheets, paySheetWork, type PayContext, type PaySheet } from "./pay-sheets.js";
import { projectPayContext } from "./pay-sheet-publication.js";

/**
 * A labor list's lines come from its assignee's pay sheet. Generating prices the project on that sheet and writes the
 * result as the list's lines: pay lines, the equipment the assignee brings, and a line for anything that could not be
 * priced yet, so nothing is silently left out. Lines someone added by hand are kept. Generating again replaces only
 * what generation wrote. Nothing here is committed: committing the list is a separate step.
 */
const id = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/);
const numbers = z.record(z.string().max(200), z.number().finite());
/** `legacy_measurements` is what the Project tab holds for a project with no measurement dataset; see legacyMeasurements. */
const legacy = z.record(z.string().max(120), z.object({ value: z.number().finite().nonnegative(), unit: z.string().max(40) }).strict());
export const generateInputSchema = z.object({ list_id: id, sheet_id: id.optional(), manual: numbers.optional(), fields: numbers.optional(), legacy_measurements: legacy.optional() }).strict();

const text = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): JsonObject => (value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {});
const GENERATED = "generated_from_pay_sheet";

/** The work items a list has been told to leave to someone else. Everything else its assignee's sheet covers is the list's. */
export function listExcludedWork(list: JsonObject): string[] {
  const excluded = obj(obj(list.metadata).work_scope).excluded_items;
  return Array.isArray(excluded) ? [...new Set(excluded.map(text).filter(Boolean))] : [];
}
/**
 * What a sheet is evaluated against for one list: what the project requires, and the items that are this list's to
 * do. With nothing left to someone else there is no scope, which means all of it.
 */
export function workContext(sheet: PaySheet, required: RequiredWork[], excluded: string[]): Pick<PayContext, "work" | "scope"> {
  const work = required.map((row) => ({ item: row.item, quantity: row.quantity }));
  if (!excluded.length) return { work };
  const handled = new Set([...paySheetWork(sheet).keys(), ...sheet.work.map((entry) => entry.item)]);
  return { work, scope: [...handled].filter((item) => !excluded.includes(item)) };
}
/** The assignee a list is assigned to, in assignee terms, or null when it is not assigned. */
export function listAssignee(list: JsonObject): (Assignee & { name: string }) | null {
  const reference = obj(obj(list.assignment).work_resource_ref), type = ASSIGNEE_TYPE_BY_KIND[text(reference.kind)];
  return type && text(reference.id) ? { type, id: text(reference.id), name: text(reference.name) } : null;
}
/**
 * The one pay sheet that applies to this list: the sheet asked for, else the assignee's sheet for the list's kind of
 * work, else the assignee's only sheet. More than one candidate and no way to tell is an error, never a guess.
 */
export async function paySheetForList(orgId: string, list: JsonObject, assignee: Assignee, sheetId = ""): Promise<PaySheet> {
  const sheets = (await listPaySheets(orgId)).filter((sheet) => sheet.subject.type === assignee.type && sheet.subject.id === assignee.id);
  if (!sheets.length) throw badRequest("labor_generate_no_sheet", "This assignee has no pay sheet yet, so there is nothing to generate from.");
  if (sheetId) { const chosen = sheets.find((sheet) => sheet.id === sheetId); if (!chosen) throw badRequest("pay_sheet_unknown", "That pay sheet does not belong to this list's assignee."); return chosen; }
  if (sheets.length === 1) return sheets[0]!;
  let schemas: string[] = [];
  const templateId = text(list.scope_template_id);
  if (templateId) {
    const { readScopeTemplateVersion } = await import("../scopes/storage.js");
    schemas = measurementSchemaIdsForScope(obj((await readScopeTemplateVersion(orgId, text(list.branch_id) || "default", templateId).catch(() => null))?.definition));
  }
  const matching = sheets.filter((sheet) => (schemas.length ? sheet.schema_ids.some((schema) => schemas.includes(schema)) : !sheet.schema_ids.length));
  if (matching.length === 1) return matching[0]!;
  throw badRequest("labor_generate_sheet_ambiguous", "This assignee has more than one pay sheet that could apply. Choose which to use.");
}

/** A measured line's quantity in words: what was measured with its waste, and the rounding that made it this. */
function quantityWords(line: { quantity: number | null; unit: string; waste_percent?: number; exact_quantity?: number }) {
  const exact = line.exact_quantity ?? Number(line.quantity), unit = line.unit ? ` ${line.unit}` : "";
  const waste = line.waste_percent ? ` with ${Math.round(line.waste_percent * 100) / 100}% waste` : "";
  return `${Math.round(exact * 100) / 100}${unit}${waste}${line.exact_quantity !== undefined ? `, rounded to ${line.quantity}${unit}` : ""}`;
}

/** What generating would write, without writing it: the evaluation and the lines it becomes. Reads only. */
export async function previewLaborList(orgId: string, input: unknown) {
  const parsed = generateInputSchema.parse(input);
  const list = await readMaterialList(orgId, parsed.list_id);
  if (text(list.resource_type) !== "labor") throw badRequest("labor_generate_not_labor", "Only a labor list is generated from a pay sheet.");
  if (text(list.status) === "archived") throw badRequest("labor_generate_archived", "This list is archived.");
  const assignee = listAssignee(list);
  if (!assignee) throw badRequest("labor_generate_unassigned", "Assign this list before generating it.");
  await requireAssignee(orgId, assignee);
  const sheet = await paySheetForList(orgId, list, assignee, parsed.sheet_id);
  // A number only a person can supply, paid directly at a rate (hours at an hourly rate, extra layers at a price each),
  // is typed into the list as that line's quantity. What is already typed there is what the job is priced on.
  const current = (Array.isArray(list.current_items) ? list.current_items : []).map(obj);
  const typedInList = sheet.entries.flatMap((entry) => { const source = sheet.inputs.find((candidate) => candidate.name === entry.input); return entry.id && (source?.source.kind === "manual" || source?.source.kind === "work_hours") && (entry.kind === "hourly" || entry.kind === "piece_rate" || entry.kind === "cost_rate") ? [{ entry, input: source }] : []; });
  const typed: Record<string, number> = {};
  for (const { entry, input: source } of typedInList) {
    const line = current.find((item) => obj(item.metadata)[GENERATED] === true && obj(item.metadata).pay_entry_id === entry.id && obj(item.metadata).pay_sheet_id === sheet.id);
    const quantity = Number(line?.quantity);
    // An estimate that generation wrote is not something a person typed: it is worked out again. A changed one is.
    const stillEstimate = obj(line?.metadata).quantity_estimated === true && Number(obj(line?.metadata).estimated_quantity) === quantity;
    if (quantity > 0 && !stillEstimate) typed[source.name] = quantity / (entry.multiplier ?? 1);
  }
  const base = await projectPayContext(orgId, text(list.project_id), { fields: parsed.fields, manual: { ...typed, ...(parsed.manual || {}) }, legacy_measurements: parsed.legacy_measurements });
  const required = requiredWork((await projectScope(orgId, text(list.project_id))).sets, base);
  const context = { ...base, ...workContext(sheet, required, listExcludedWork(list)) };
  const evaluation = evaluatePaySheet(sheet, context);
  // Which requirements a line accounts for travels with the line, so the list itself says what it covers.
  const cover = (line: { covers?: string[]; adjusts?: string[]; covers_outside?: string[] }): JsonObject => ({ ...(line.covers?.length ? { covers: line.covers } : {}), ...(line.adjusts?.length ? { adjusts: line.adjusts } : {}), ...(line.covers_outside?.length ? { covers_outside: line.covers_outside } : {}) });
  const stamp = (extra: JsonObject = {}) => ({ [GENERATED]: true, pay_sheet_id: sheet.id, pay_sheet_revision: sheet.revision, ...extra });
  const items: JsonObject[] = [];
  evaluation.lines.forEach((line, index) => {
    // Salary is recorded on the sheet and paid through payroll; it is not a cost of this job.
    if (line.kind === "salary") return;
    const quantity = Number(line.quantity) || 0, total = (line.total_cents || 0) / 100;
    items.push({
      id: `ps_${line.entry_id}${line.structure_id ? `_${line.structure_id}` : ""}${line.kind === "minimum" ? "_min" : ""}_${index}`, section: "labor",
      name: line.structure_name ? `${line.label} - ${line.structure_name}` : line.label, quantity, unit: line.unit || "ea",
      // The list multiplies quantity by unit price; the line total is stated too so rounding never moves it.
      projected_unit_price: quantity ? total / quantity : total, projected_total: total,
      ...(line.structure_id ? { structure_id: line.structure_id, structure_name: line.structure_name } : {}),
      // How a measured quantity came to be what it is: "14.04 sq with 10% waste, rounded".
      ...(line.waste_percent || line.exact_quantity !== undefined ? { description: quantityWords(line) } : {}),
      metadata: stamp({ pay_entry_id: line.entry_id, compensation_kind: line.kind === "hourly" || line.kind === "cost_rate" ? line.kind : "piece_rate", ...(line.kind === "cost_rate" ? { projection_only: true } : {}), ...(line.estimated ? { quantity_estimated: true, estimated_quantity: quantity } : {}), ...(line.waste_percent ? { waste_percent: line.waste_percent } : {}), ...(line.exact_quantity !== undefined ? { exact_quantity: line.exact_quantity } : {}), ...cover(line) })
    });
  });
  // A typed line that has no quantity yet is on the list at its rate, waiting for the number. Nothing is asked up front.
  const written = new Set(evaluation.lines.map((line) => line.entry_id));
  for (const { entry, input: source } of typedInList) {
    if (written.has(entry.id!)) continue;
    items.push({ id: `ps_${entry.id}_typed`, section: "labor", name: entry.label, quantity: 0, unit: entry.unit || (entry.kind === "piece_rate" ? "ea" : "hour"), projected_unit_price: entry.rate_cents / 100, projected_total: 0, metadata: stamp({ pay_entry_id: entry.id, compensation_kind: entry.kind, ...(entry.kind === "cost_rate" ? { projection_only: true } : {}), quantity_needed: source.required, quantity_label: source.label || source.name, ...cover(evaluation.unresolved.find((row) => row.entry_id === entry.id) || {}) }) });
  }
  const typedIds = new Set(typedInList.map(({ entry }) => entry.id));
  // Anything else that could not be priced is on the list as a line with no price, saying what it is waiting for.
  evaluation.unresolved.filter((entry) => !typedIds.has(entry.entry_id)).forEach((entry, index) => items.push({ id: `ps_unresolved_${entry.entry_id}_${index}`, section: "labor", name: entry.label, quantity: 0, unit: "", description: entry.reason, metadata: stamp({ pay_entry_id: entry.entry_id, unresolved: true, unresolved_reason: entry.reason, unresolved_input: entry.input, ...cover(entry) }) }));
  evaluation.equipment.forEach((entry, index) => items.push({ id: `ps_equipment_${index}`, section: "labor", name: entry.name, quantity: 1, unit: "job", projected_unit_price: entry.total_cents / 100, projected_total: entry.total_cents / 100, metadata: stamp({ equipment: true, equipment_included: entry.included, ...(entry.equipment_type_id ? { equipment_type_id: entry.equipment_type_id } : {}), ...(entry.provides.length ? { provides: entry.provides } : {}) }) }));
  // The unpriced work a measurement work order listed (GP-294) is what the sheet now prices, so it is replaced too.
  const kept = current.filter((item) => obj(item.metadata)[GENERATED] !== true && obj(item.metadata).measurement_operations !== true);
  // Numbers a person must supply that are not a line's quantity (a gate, a duration) still have to be asked for.
  const typedInputs = new Set(typedInList.map(({ input: source }) => source.name));
  const ask = sheet.inputs.filter((candidate) => candidate.source.kind === "manual" && !typedInputs.has(candidate.name)).map((candidate) => ({ name: candidate.name, label: candidate.label || candidate.name, required: candidate.required }));
  // What the sheet was given, kept with each generation so what people change afterwards can be traced to it
  // (docs/architecture/project-history.md): the measurements, the products on the project, the project's fields, the
  // numbers typed in, and the work the job requires.
  const inputs = { pay_sheet: { id: sheet.id, revision: sheet.revision, name: sheet.name }, assignee, measurement_source: context.measurement_source, measurements: base.measurements, materials: base.materials, fields: base.fields, manual: base.manual, required_work: required.map((row) => ({ item: row.item, quantity: row.quantity, unit: row.unit })), excluded_work: listExcludedWork(list) };
  return { list, assignee, sheet, evaluation, items: [...items, ...kept], kept: kept.length, ask, measurement_source: context.measurement_source, inputs };
}

/** Prices the project on the list's assignee's pay sheet and writes the result as the list's lines. */
export async function generateLaborList(orgId: string, input: unknown, actor: Actor) {
  requireActor(orgId, actor, "manage_projects", "labor_generate_denied", "Generating labor requires project management access.");
  const parsed = generateInputSchema.parse(input);
  // A list finalized for payment is locked: generating would rewrite lines someone has already confirmed as done.
  // Generating rewrites every generated line, so a list with any line paid out is not generated again.
  await (await import("./completion.js")).assertLaborListOpen(orgId, parsed.list_id, { strict: true });
  const preview = await previewLaborList(orgId, parsed);
  const auth = actor as PlatformAuthContext;
  // The run is recorded with what it was given, and every line it writes carries the run, so what people do to those
  // lines afterwards is told apart from what the sheet made.
  const generationId = newGenerationId(), generatorVersion = `${preview.sheet.id}@${preview.sheet.revision}`;
  const items = preview.items.map((item) => (obj(item.metadata)[GENERATED] === true ? { ...item, metadata: { ...obj(item.metadata), generation_id: generationId } } : item));
  await recordGeneration(orgId, { id: generationId, project_id: text(preview.list.project_id), generator: "labor.pay_sheet", generator_version: generatorVersion, subject_type: "material_list", subject_id: parsed.list_id, user_id: text(actor.userId), inputs: preview.inputs, output: { lines: items.filter((item) => obj(item.metadata)[GENERATED] === true).map(lineFacts), kept: preview.kept, total_cents: preview.evaluation.total_cents, complete: preview.evaluation.complete } });
  return await withChangeSource({ kind: "generator", generator: "labor.pay_sheet", generator_version: generatorVersion, generation_id: generationId }, async () => {
  const version = await createMaterialVersion(orgId, parsed.list_id, { expected_revision: Number(preview.list.revision), reason: "revision", notes: `Generated from ${preview.sheet.name}`, items }, auth);
  const current = await readMaterialList(orgId, parsed.list_id);
  // What it was generated from, so the list can say when its sheet or its inputs have moved on.
  const generation = { pay_sheet_id: preview.sheet.id, pay_sheet_revision: preview.sheet.revision, pay_sheet_name: preview.sheet.name, generated_at: new Date().toISOString(), generated_by_user_id: text(actor.userId), duration_days: preview.evaluation.duration_days, work_items: preview.evaluation.work.items, estimated_hours: preview.evaluation.work.hours, measurement_source: preview.measurement_source, complete: preview.evaluation.complete, total_cents: preview.evaluation.total_cents, manual: parsed.manual || {}, missing_inputs: preview.evaluation.missing_inputs.map((entry) => ({ name: entry.name, label: entry.label, required: entry.required, kind: entry.source.kind, reason: entry.reason })) };
  const list = await patchMaterialList(orgId, parsed.list_id, { expected_revision: Number(current.revision), metadata: { ...obj(current.metadata), labor_generation: { ...generation, generation_id: generationId } } }, auth);
  return { list, version, evaluation: preview.evaluation, kept: preview.kept, measurement_source: preview.measurement_source };
  });
}

/**
 * Who could do this list's work, and what each would be paid for it, so one can be chosen. Every assignee with a pay
 * sheet is priced on the same job; an assignee with several sheets is priced on the one that applies. `overlap` is how
 * many of the job's open work items the assignee does: by their sheet, or, with no sheet, by what they are marked as
 * able to do, in which case they are listed with no price. Someone whose work has nothing in common with the job's is
 * not worth offering. A project with no work order yet is compared the same way, by its project id.
 */
export async function compareAssigneesForList(orgId: string, input: unknown) {
  const parsed = z.object({ list_id: id.optional(), project_id: id.optional(), manual: numbers.optional(), fields: numbers.optional(), legacy_measurements: legacy.optional() }).strict().refine((value) => !!value.list_id !== !!value.project_id, "Name one list or one project.").parse(input);
  const list: JsonObject = parsed.list_id ? await readMaterialList(orgId, parsed.list_id) : { project_id: parsed.project_id!, resource_type: "labor", metadata: {} };
  if (text(list.resource_type) !== "labor") throw badRequest("labor_generate_not_labor", "Only a labor list is priced from pay sheets.");
  const context = await projectPayContext(orgId, text(list.project_id), { fields: parsed.fields, manual: parsed.manual, legacy_measurements: parsed.legacy_measurements });
  const sheets = await listPaySheets(orgId);
  const assignees = new Map<string, Assignee>();
  for (const sheet of sheets) assignees.set(`${sheet.subject.type}:${sheet.subject.id}`, sheet.subject);
  // Assignees with no pay sheet are still offered when they are marked as able to do some of the work.
  const withoutSheets: Assignee[] = [];
  try {
    const { listResourceGroups } = await import("../workforce/storage.js"), { listOrganizationConnections } = await import("../connections/storage.js");
    for (const group of await listResourceGroups(orgId, {})) if (!group.archived_at && text(group.status) !== "archived") withoutSheets.push({ type: "resource_group", id: text(group.id) });
    for (const connection of await listOrganizationConnections(orgId, {})) if (!connection.archived_at && text(connection.status) !== "archived") withoutSheets.push({ type: "organization_connection", id: text(connection.id) });
  } catch { /* an organization without groups or companies offers only those with pay sheets */ }
  const capabilities = await capabilitiesFor(orgId, [...assignees.values(), ...withoutSheets.filter((assignee) => !assignees.has(`${assignee.type}:${assignee.id}`))]);
  const excluded = listExcludedWork(list);
  const projectWork = requiredWork((await projectScope(orgId, text(list.project_id))).sets, context);
  const wanted = new Set(projectWork.map((row) => row.item).filter((item) => !excluded.includes(item)));
  const overlapOf = (items: Iterable<string>) => [...new Set(items)].filter((item) => wanted.has(item)).length;
  const rows = [];
  for (const assignee of assignees.values()) {
    const found = await requireAssignee(orgId, assignee).catch(() => null);
    if (!found) continue;
    const sheet = await paySheetForList(orgId, list, assignee).catch(() => null);
    if (!sheet) { rows.push({ assignee: { ...assignee, name: found.name }, sheet: null, total_cents: null, complete: false, hourly_rate_cents: null, cost_rate_cents: null, awaiting_hours: false, duration_days: null, duration_basis: null, unresolved: [], missing_inputs: [], equipment: [], work_items: [], not_covered: [], not_capable: [], estimated_hours: null, overlap: overlapOf(capabilities.get(`${assignee.type}:${assignee.id}`)?.items || []), reason: "More than one pay sheet could apply." }); continue; }
    const work = workContext(sheet, projectWork, excluded);
    const evaluation = evaluatePaySheet(sheet, { ...context, ...work });
    // What this job requires that the sheet says nothing about is left for someone else, and is said up front.
    const handled = new Set(evaluation.work.items.map((entry) => entry.item)), required = projectWork.filter((row) => !excluded.includes(row.item) && row.schemas.some((schema) => sheet.schema_ids.includes(schema)));
    const able = capabilities.get(`${assignee.type}:${assignee.id}`);
    const label = (item: string) => ({ item, label: workItem(item)?.label || item });
    const hourly = sheet.entries.find((entry) => entry.kind === "hourly"), costed = sheet.entries.find((entry) => entry.kind === "cost_rate");
    // An assignee priced on time has no job price until hours are typed into its list; it is described by its rate instead.
    const timed = (entryId: string) => { const kind = sheet.entries.find((candidate) => candidate.id === entryId)?.kind; return kind === "hourly" || kind === "cost_rate"; };
    const awaitingHours = !evaluation.complete && !!(hourly || costed) && evaluation.unresolved.every((entry) => timed(entry.entry_id));
    rows.push({ assignee: { ...assignee, name: found.name }, sheet: { id: sheet.id, name: sheet.name, revision: sheet.revision }, total_cents: evaluation.total_cents, complete: evaluation.complete, hourly_rate_cents: hourly ? hourly.rate_cents : null, cost_rate_cents: costed ? costed.rate_cents : null, awaiting_hours: awaitingHours, duration_days: evaluation.duration_days, duration_basis: evaluation.duration_basis, unresolved: evaluation.unresolved, missing_inputs: evaluation.missing_inputs, equipment: evaluation.equipment, work_items: evaluation.work.items, not_covered: required.filter((row) => !handled.has(row.item)).map((row) => label(row.item)), not_capable: able?.known ? [...handled].filter((item) => !able.items.includes(item)).map(label) : [], estimated_hours: evaluation.work.hours, overlap: overlapOf(handled), reason: "" });
  }
  for (const assignee of withoutSheets) {
    if (assignees.has(`${assignee.type}:${assignee.id}`)) continue;
    const able = capabilities.get(`${assignee.type}:${assignee.id}`), overlap = able?.known ? overlapOf(able.items) : 0;
    if (!overlap) continue;
    const found = await readAssignee(orgId, assignee);
    if (!found) continue;
    rows.push({ assignee: { ...assignee, name: found.name }, sheet: null, total_cents: null, complete: false, hourly_rate_cents: null, cost_rate_cents: null, awaiting_hours: false, duration_days: null, duration_basis: null, unresolved: [], missing_inputs: [], equipment: [], work_items: [], not_covered: [], not_capable: [], estimated_hours: null, overlap, reason: "No pay sheet yet, so there is no price." });
  }
  return rows.sort((a, b) => Number(b.overlap > 0) - Number(a.overlap > 0) || Number(b.complete) - Number(a.complete) || (a.total_cents ?? Infinity) - (b.total_cents ?? Infinity) || a.assignee.name.localeCompare(b.assignee.name));
}
