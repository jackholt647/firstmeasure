import { isCapabilityEnabled } from "../platform/capabilities.js";
import { z } from "zod";
import { runModuleCode } from "../documents/modules/runtime.js";
import { forbidden } from "../platform/errors.js";
import { calculationOutputSchema } from "./calculus-contract.js";
import { orderQuantity } from "./calculus.js";
import { measuresFromValue, measurementDefaultsCalculus, pricebookItems, readMeasurementDefaults } from "./measurement-defaults.js";
import type { ProjectManifest } from "../firstmeasure/storage.js";

/**
 * The roof report's materials page from the organization's measurement defaults (GP-297): the same formula the
 * Operations Materials list is generated from, evaluated against the report's own measurements.
 *
 * It runs the defaults' calculation exactly as generating a project's materials does (measurementDefaultsCalculus, its
 * sandboxed source, the same measured amounts and package arithmetic) but writes nothing: a report is drawn from it and
 * a later change to the formula shows on the next report. Gutter rules apply only to a report that measured gutters.
 *
 * Which organizations' reports use it: those with `firstmeasure.report_org_materials` on that saved their own defaults (`stored`). Everyone else keeps the report's
 * own materials page. That decision is `appliesTo`, the one place to change it.
 */
export type ReportMaterialLine = {
  key: string; name: string; group: string; quantity: number; unit: string; order_quantity: number; order_unit: string;
  explanation: string; low_slope: boolean;
};
export type ReportMaterials = {
  applies: boolean; stored: boolean; revision: number; lines: ReportMaterialLine[]; warnings: string[];
  /** The formula has low-slope lines, so the report keeps its steep and flat pages. */
  low_slope: boolean;
};

// Behind `firstmeasure.report_org_materials` (default off, GP-294): every other organization's report is unchanged.
const appliesTo = async (orgId: string, defaults: { stored: boolean; settings: { materials: { enabled: boolean } } }) => defaults.stored && defaults.settings.materials.enabled
  && await isCapabilityEnabled(orgId, "firstmeasure.report_org_materials").catch(() => false);
const LOW_SLOPE_GROUP = /\b(low[\s-]?slope|flat)\b/i;
type Term = { measurement: string; factor: number; pitch?: { above?: number; up_to?: number } };
/** A rule that only reads squares at 2/12 or below (the report's flat squares) is bought for the low-slope roof. */
const lowSlopeTerm = (term: Term) => term.measurement === "roof.flat_squares" || (term.measurement === "roof.squares_at_pitch" && term.pitch?.up_to !== undefined && term.pitch.up_to <= 2);
function lowSlopeRule(rule: { group?: string; terms: Term[] } | undefined) {
  if (!rule) return false;
  if (LOW_SLOPE_GROUP.test(rule.group || "")) return true;
  const adds = (rule.terms || []).filter((term) => term.factor > 0);
  return adds.length > 0 && adds.every(lowSlopeTerm);
}

/**
 * Evaluates the organization's measurement defaults against a measurement value (`{ measurements: { roofSquares: … } }`,
 * as a dataset holds it). `force` evaluates even when the organization's reports do not use it (tests, previews).
 */
export async function evaluateMeasurementDefaults(orgId: string, value: unknown, options: { gutters?: boolean; force?: boolean } = {}): Promise<ReportMaterials> {
  const defaults = await readMeasurementDefaults(orgId);
  const applies = await appliesTo(orgId, defaults);
  const empty = { applies, stored: defaults.stored, revision: defaults.revision, lines: [], warnings: [], low_slope: false };
  if ((!applies && !options.force) || !defaults.settings.materials.enabled) return empty;
  const definition = measurementDefaultsCalculus(defaults.settings, await pricebookItems(orgId));
  const measured = measuresFromValue(value, definition.defaults.rules);
  if (!(Number(measured.measures["roof.squares"]?.amount) > 0)) return empty;
  const values = { ...definition.defaults, ...measured, work: [], measurement_source: "report", gutters: options.gutters === true };
  const result = await runModuleCode({ source: definition.source, inputs: { document: {}, values }, state: {}, mode: "evaluate", now: new Date().toISOString() }, {
    read: async () => { throw forbidden("calculus_pure", "The measurement defaults read nothing."); },
    invoke: async () => { throw forbidden("calculus_pure", "Materials calculation cannot invoke actions."); }
  });
  const output = calculationOutputSchema.parse(result.outputs);
  const rules = new Map((definition.defaults.rules as { key: string; group?: string; terms: Term[] }[]).map((rule) => [rule.key, rule]));
  const lines = output.lines.map((line) => ({
    key: line.key, name: line.name, group: line.group || "Materials", quantity: line.quantity, unit: line.unit, ...orderQuantity(line),
    explanation: line.explanation, low_slope: lowSlopeRule(rules.get(line.key))
  }));
  return { ...empty, lines, warnings: output.warnings, low_slope: lines.some((line) => line.low_slope) };
}

/** What the report's page sends: its own totals, as the editor saves them (`pdf_state.report`). */
const reportInput = z.object({
  report: z.object({
    materials: z.object({
      linear: z.record(z.number().finite()).optional(), squares: z.record(z.number().finite()).optional(),
      totalSquares: z.number().finite().optional(), ventilationSquares: z.number().finite().optional()
    }).passthrough(),
    lines: z.array(z.object({ type: z.string().max(60), length: z.number().finite() }).passthrough()).max(20000).optional()
  }).passthrough().optional(),
  gutters: z.boolean().optional()
}).passthrough();

/**
 * The materials a report shows: its organization's measurement defaults against the report's measurements, those it
 * sends (the page being drawn) or else those saved with it. Gutters as the page says, else as the report was ordered.
 */
export async function reportMaterials(manifest: ProjectManifest, input: unknown = {}): Promise<ReportMaterials | null> {
  const orgId = (await import("../firstmeasure/access.js")).projectOrganizationId(manifest);
  if (!orgId) return null;
  const body = reportInput.parse(input || {});
  const datasets = await import("../platform/publication/firstmeasure-datasets.js");
  const value = body.report ? { measurements: datasets.measurementPayloadFromSavedReport({ report: body.report }) } : await datasets.readFirstMeasureMeasurements(manifest);
  const gutters = body.gutters ?? (manifest as { include_gutter_measurements?: unknown }).include_gutter_measurements === true;
  return evaluateMeasurementDefaults(orgId, value, { gutters });
}
