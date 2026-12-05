import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readBranchModule, saveBranchModule, type JsonObject } from "../platform/storage.js";
import { badRequest, conflict } from "../platform/errors.js";
import { systemPublicationContext } from "../platform/publication/context.js";
import type { PublicationContext } from "../platform/publication/contracts.js";
import { listMeasurementDefinitions, measurementAmounts, measurementSchema } from "../platform/publication/measurement-schemas.js";
import { listWorkSchemas, workItem, workRequirements } from "../platform/publication/work-items.js";
import { readOrganizationPricebook } from "../pricebook/storage.js";
import { legacyMeasurements } from "../labor/pay-sheet-publication.js";
import { industryLaborQuantities, laborQuantitiesSchema } from "../labor/quantities.js";
import { materialsCommand, publishDefaultsMaterialArtifact, readMaterialsLedger } from "./calculus.js";
import { checkScope, resolveScopeAnswers, scopeConditionsFor, scopeGroupApplies, scopeGroupSchema, scopeWorkflowSchema } from "./scope-variants.js";

/**
 * An organization's measurement defaults: what a roof needs, worked out from its measurements alone, for a project no
 * document has defined yet. "I just got a roof report and want the materials now."
 *
 * The defaults are data the organization edits (Settings > Reports > Default materials and labor). Each material rule
 * adds dictionary measurements together, adds a waste allowance and names a price book product and its package. Labor
 * is the work items the job includes; how anyone is paid for them stays on their pay sheet.
 *
 * They reach a project as a published artifact: one set in its materials ledger, origin `defaults`, whose calculation
 * interprets the rules. Generating evaluates and applies it through the ledger's own commands, so it has the same
 * history, revision checks and orders as any other set. A document that has published a scope overrides them
 * completely: nothing is published once one has, and the requirements ignore a defaults set beside one
 * (`projectScopeSets`).
 */
export const MEASUREMENT_DEFAULTS_MODULE = "measurement_defaults";
export const MEASUREMENT_DEFAULTS_KEY = "measurement_defaults";
const SCHEMA_ID = "roofing";
const GUTTER_WORK = ["gutters.remove", "gutters.install"];

const key = z.string().trim().regex(/^[a-z][a-z0-9_]{0,59}$/);
const definitionId = z.string().trim().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/).max(120);
const percent = z.number().finite().min(0).max(100);
const packageSchema = z.object({ unit: z.string().trim().min(1).max(40), coverage: z.number().finite().positive().max(1e6) }).strict();
/**
 * A measurement added into a line, times its factor. `pitch` narrows squares at each pitch (`roof.squares_at_pitch`)
 * to the squares over `above` and up to `up_to` (x/12), as the pitch bands are cut: "squares over 10/12" (GP-296).
 */
const termSchema = z.object({
  measurement: definitionId, factor: z.number().finite().min(-10).max(10),
  pitch: z.object({ above: z.number().finite().min(-1).max(30).optional(), up_to: z.number().finite().min(0).max(30).optional() }).strict().optional()
}).strict();
const comparison = z.enum(["<", "<=", ">", ">=", "="]);
/**
 * What a case asks of the roof (GP-296): a measured amount ("valleys over 0 ft"), or the roof's main pitch (the pitch
 * with the most squares) or its steepest, in x/12. A pitch the report only has in bands is decided from the band when
 * the band decides it, and otherwise the case does not apply and the line says so.
 */
const conditionSchema = z.union([
  z.object({ measurement: definitionId, op: comparison, value: z.number().finite().min(-1e6).max(1e6) }).strict(),
  z.object({ pitch: z.enum(["main", "steepest"]), op: comparison, value: z.number().finite().min(0).max(30) }).strict()
]);
/**
 * One case of a rule (GP-296): when every condition holds, the line is worked out with the case's own measurements,
 * count, waste, product and package, and the rule's own for anything the case leaves out; `skip` buys nothing. The
 * first case that holds wins; with none, the rule's own. "GAF Timberline NS on roofs under 10/12."
 */
const caseSchema = z.object({
  when: z.array(conditionSchema).min(1).max(4),
  label: z.string().trim().min(1).max(120).optional(),
  terms: z.array(termSchema).min(1).max(8).optional(),
  fixed: z.number().finite().min(0).max(10000).optional(),
  waste: z.union([z.literal("roof"), percent]).optional(),
  package: packageSchema.optional(),
  product_id: z.string().trim().max(120).optional(), product_type: z.string().trim().max(120).optional(),
  skip: z.boolean().optional()
}).strict();
const ruleSchema = z.object({
  key, enabled: z.boolean().default(true),
  /** `group` is the line's category: the Materials list's sections and the calculations editor's (Shingles, Dry-in, ...). */
  label: z.string().trim().min(1).max(120), group: z.string().trim().max(80).default("Materials"),
  /** Measurements added together, each times its factor. A negative factor takes a part away (flat squares from all squares). */
  terms: z.array(termSchema).max(8),
  /** A count bought on every roof the rule applies to, added to the measured amount: three pipe boots, two cans of paint (GP-296). */
  fixed: z.number().finite().min(0).max(10000).optional(),
  /** `roof` is the roof's own waste, from its hips, valleys and pitch; a number is a fixed allowance. */
  waste: z.union([z.literal("roof"), percent]).default(0),
  /** How it is bought: one package covers this much of the line's unit. */
  package: packageSchema.optional(),
  /** The price book product, by id; else the first product of this item type. */
  product_id: z.string().trim().max(120).default(""), product_type: z.string().trim().max(120).default(""),
  /** Only when the report measured this too (GP-294): gutter lines are bought only for a report with gutters. */
  only_with: z.enum(["gutters"]).optional(),
  /**
   * Another product when another rule's product has an attribute (price book item `attributes`): the starter rule
   * buys a coloured starter when the shingle it goes with has `reveals_starter`. Only one the price book has holds; of
   * those, one from the same maker as the product the other rule buys wins, else the first (GP-307).
   */
  alternatives: z.array(z.object({
    when: z.object({ rule: key, attribute: z.string().trim().regex(/^[a-z][a-z0-9_]{0,59}$/), equals: z.union([z.boolean(), z.string().max(120), z.number()]).default(true) }).strict(),
    product_id: z.string().trim().min(1).max(120),
    package: packageSchema.optional()
  }).strict()).max(8).default([]),
  cases: z.array(caseSchema).max(6).optional()
}).strict();
const wasteSchema = z.object({
  base_percent: percent, per_cut_foot_percent: z.number().finite().min(0).max(10), steep_percent: percent,
  min_percent: percent, max_percent: percent
}).strict();
/**
 * The equipment a job needs from its measurements (GP-294): somewhere for the torn-off roof to go. The debris is the
 * work rule's `disposal.debris` (cubic yards); it is put in the smallest container size that holds it, and in more of
 * the largest when none does.
 */
/**
 * A labor or equipment formula (GP-296): measurements added together, a count on every roof, and cases that change
 * them (or leave the line out) by the roof's measurements or pitch, as a material rule does. No waste, product or
 * package: labor is in its work item's unit, equipment in its own.
 */
const formulaCaseSchema = z.object({
  when: z.array(conditionSchema).min(1).max(4),
  terms: z.array(termSchema).min(1).max(8).optional(),
  fixed: z.number().finite().min(0).max(10000).optional(),
  skip: z.boolean().optional()
}).strict();
const formulaFields = {
  terms: z.array(termSchema).max(8).optional(),
  fixed: z.number().finite().min(0).max(10000).optional(),
  cases: z.array(formulaCaseSchema).max(6).optional()
};
/**
 * A labor item: a work item the default work order lists. With no formula it is sized as the work schema sizes it (the
 * standard); a formula is the organization's own. An item outside the roofing schema needs a formula.
 */
const laborItemSchema = z.object({
  item: definitionId, enabled: z.boolean().default(true),
  /** `group`: the category a labor item is in, so a scope-of-work variant can turn it on or off (GP-298); none is every job. */
  group: z.string().trim().max(80).optional(),
  ...formulaFields
}).strict();
/** A piece of equipment the default work order lists beside the dumpster, by its own formula (GP-296). */
const equipmentItemSchema = z.object({
  key, enabled: z.boolean().default(true), label: z.string().trim().min(1).max(120), unit: z.string().trim().min(1).max(20).default("ea"),
  ...formulaFields
}).strict();
const equipmentSchema = z.object({
  enabled: z.boolean(),
  dumpster: z.object({ label: z.string().trim().min(1).max(80), sizes: z.array(z.number().finite().positive().max(200)).min(1).max(8) }).strict(),
  items: z.array(equipmentItemSchema).max(20).optional()
}).strict();
export const measurementDefaultsSchema = z.object({
  version: z.literal(1).default(1),
  materials: z.object({ enabled: z.boolean(), waste: wasteSchema, rules: z.array(ruleSchema).max(60) }).strict(),
  /** `group`: the category a labor item is in, so a scope-of-work variant can turn it on or off (GP-298); none is every job. */
  /**
   * `quantities`: how every work order reads the measurements (labor/quantities.ts): the waste added to roof squares
   * (the roof's own, from the report, by default) and how a measured piece-rate quantity rounds (up to a whole square by
   * default). A pay sheet may override either for one input or entry.
   */
  labor: z.object({ enabled: z.boolean(), items: z.array(laborItemSchema).max(60), quantities: laborQuantitiesSchema.default(industryLaborQuantities()) }).strict(),
  equipment: equipmentSchema.default({ enabled: true, dumpster: { label: "Dumpster", sizes: [10, 15, 20, 30, 40] } }),
  /**
   * Scope-of-work variants (GP-298, materials/scope-variants.ts), both optional and absent by default: `groups` tag the
   * categories in plain English with the answers each needs, and `workflow` is the questions a job is asked.
   */
  groups: z.array(scopeGroupSchema).max(40).optional(),
  workflow: scopeWorkflowSchema.optional()
}).strict();
export type MeasurementDefaults = z.infer<typeof measurementDefaultsSchema>;
export type MeasurementDefaultsRule = z.infer<typeof ruleSchema>;
type Rule = MeasurementDefaultsRule;
type Term = z.infer<typeof termSchema>;
export type MeasurementDefaultsCondition = z.infer<typeof conditionSchema>;
export type LaborItem = z.infer<typeof laborItemSchema>;
export type EquipmentItem = z.infer<typeof equipmentItemSchema>;
type Formula = { terms?: Term[]; fixed?: number; cases?: z.infer<typeof formulaCaseSchema>[] };
/** A labor item or piece of equipment has its own formula: something to add up, or cases. */
export const hasFormula = (entry: Formula) => !!(entry.terms?.length || entry.fixed !== undefined || entry.cases?.length);
/** The pitch partition the bands cut, over `above` and up to `upTo` (x/12), as the dictionary derives them. */
export const PITCH_BANDS: [string, number, number | null][] = [["roof.flat_squares", -1, 2], ["roof.squares_2_to_4", 2, 4], ["roof.squares_4_to_6", 4, 6], ["roof.squares_6_to_8", 6, 8], ["roof.squares_9_to_12", 8, 12], ["roof.squares_13_plus", 12, null]];
const AT_PITCH = "roof.squares_at_pitch";

const UNIT_WORDS: Record<string, string> = { roofing_square: "sq", ft: "lf", ft2: "sq ft" };
const definitions = () => new Map(listMeasurementDefinitions().map((definition) => [definition.id, definition]));
/**
 * The unit a rule's line is in: its measurements' unit ("sq", "lf"). A package's coverage is in this unit, so a coverage
 * written in another (pieces, or packages already) must not be copied onto the rule.
 */
export function ruleLineUnit(rule: Pick<Rule, "terms">) { return UNIT_WORDS[definitions().get(rule.terms[0]?.measurement || "")?.unit || ""] || "ea"; }
/** A rule as one case of it buys: the case's own parts over the rule's (GP-296). */
export function ruleCase(rule: Rule, entry: NonNullable<Rule["cases"]>[number]): Rule {
  return {
    ...rule,
    ...(entry.label ? { label: entry.label } : {}),
    ...(entry.terms ? { terms: entry.terms, fixed: entry.fixed } : entry.fixed !== undefined ? { fixed: entry.fixed } : {}),
    ...(entry.waste !== undefined ? { waste: entry.waste } : {}),
    ...(entry.package ? { package: entry.package } : {}),
    // A case naming its own product drops the rule's alternatives: they choose between the rule's own products.
    // A case naming only a label buys that, by name: the rule's product is what the case replaces.
    ...(entry.product_id !== undefined || entry.product_type !== undefined || entry.label ? { product_id: entry.product_id || "", product_type: entry.product_type || "", alternatives: [] } : {}),
    cases: undefined
  };
}
const roofingMeasurements = () => new Set(measurementSchema(SCHEMA_ID).measurements.map((entry) => entry.definition));
const roofingWork = () => listWorkSchemas().find((schema) => schema.id === SCHEMA_ID)?.items || [];

function check(settings: MeasurementDefaults) {
  const known = definitions(), allowed = roofingMeasurements(), keys = new Set<string>();
  const invalid = (message: string, path: string) => badRequest("measurement_defaults_invalid", message, { path });
  const measurement = (rule: Rule, id: string, path: string) => {
    const definition = known.get(id);
    if (!definition || !allowed.has(id)) throw invalid(`${rule.label} reads ${id}, which is not a roofing measurement.`, path);
    return definition;
  };
  const terms = (rule: Rule, list: Term[], at: string) => {
    const units = new Set<string>();
    list.forEach((term, termIndex) => {
      units.add(measurement(rule, term.measurement, `${at}.${termIndex}.measurement`).unit);
      if (term.pitch && term.measurement !== AT_PITCH) throw invalid(`${rule.label}: only squares at each pitch (${AT_PITCH}) can be narrowed by pitch.`, `${at}.${termIndex}.pitch`);
      if (term.pitch && term.pitch.above !== undefined && term.pitch.up_to !== undefined && term.pitch.above >= term.pitch.up_to) throw invalid(`${rule.label}: a pitch range must go up.`, `${at}.${termIndex}.pitch`);
    });
    // Feet and squares are never added together.
    if (units.size > 1) throw invalid(`${rule.label} adds measurements in different units.`, at);
  };
  settings.materials.rules.forEach((rule, index) => {
    const at = `materials.rules.${index}`;
    if (keys.has(rule.key)) throw invalid(`Two material rules use the key ${rule.key}.`, `${at}.key`);
    keys.add(rule.key);
    terms(rule, rule.terms, `${at}.terms`);
    const counted = (list: Term[] | undefined, fixed: number | undefined) => (list?.length || 0) > 0 || Number(fixed) > 0;
    if (!counted(rule.terms, rule.fixed) && !(rule.cases || []).some((entry) => entry.skip || counted(entry.terms, entry.fixed))) throw invalid(`${rule.label} needs measurements to add or a count bought on every roof.`, `${at}.terms`);
    (rule.cases || []).forEach((entry, caseIndex) => {
      const where = `${at}.cases.${caseIndex}`;
      if (entry.terms) terms(rule, entry.terms, `${where}.terms`);
      // A case that changes nothing about the line is a mistake, not a rule.
      if (!entry.skip && !entry.terms && entry.fixed === undefined && entry.waste === undefined && !entry.package && entry.product_id === undefined && entry.product_type === undefined && !entry.label) throw invalid(`${rule.label}: case ${caseIndex + 1} changes nothing.`, where);
      if (!entry.skip && !counted(entry.terms || rule.terms, entry.fixed ?? rule.fixed)) throw invalid(`${rule.label}: case ${caseIndex + 1} buys nothing; use skip to leave the line out.`, where);
      entry.when.forEach((condition, conditionIndex) => { if ("measurement" in condition) measurement(rule, condition.measurement, `${where}.when.${conditionIndex}.measurement`); });
    });
  });
  settings.materials.rules.forEach((rule, index) => rule.alternatives.forEach((alternative, at) => {
    if (!keys.has(alternative.when.rule) || alternative.when.rule === rule.key) throw badRequest("measurement_defaults_invalid", `${rule.label} depends on ${alternative.when.rule}, which is not another rule.`, { path: `materials.rules.${index}.alternatives.${at}.when.rule` });
  }));
  if (settings.materials.waste.min_percent > settings.materials.waste.max_percent) throw badRequest("measurement_defaults_invalid", "The lowest waste is above the highest.", { path: "materials.waste.min_percent" });
  const offered = new Set(roofingWork().map((entry) => entry.item)), items = new Set<string>();
  // A formula reads roofing measurements, never feet and squares together, and buys something unless a case skips.
  const formula = (name: string, entry: Formula, at: string) => {
    const owner = { label: name } as Rule;
    if (entry.terms) terms(owner, entry.terms, `${at}.terms`);
    if (!hasFormula(entry)) return;
    const counted = (list: Term[] | undefined, fixed: number | undefined) => (list?.length || 0) > 0 || Number(fixed) > 0;
    if (!counted(entry.terms, entry.fixed) && !(entry.cases || []).some((option) => option.skip || counted(option.terms, option.fixed))) throw invalid(`${name} needs measurements to add or a count on every roof.`, `${at}.terms`);
    (entry.cases || []).forEach((option, caseIndex) => {
      const where = `${at}.cases.${caseIndex}`;
      if (option.terms) terms(owner, option.terms, `${where}.terms`);
      if (!option.skip && !option.terms && option.fixed === undefined) throw invalid(`${name}: case ${caseIndex + 1} changes nothing.`, where);
      option.when.forEach((condition, conditionIndex) => { if ("measurement" in condition) measurement(owner, condition.measurement, `${where}.when.${conditionIndex}.measurement`); });
    });
  };
  settings.labor.items.forEach((entry, index) => {
    const definition = workItem(entry.item);
    // Roofing work is sized by the schema unless the organization gives a formula; other work only by its own formula.
    if (!definition || definition.kind !== "work" && !offered.has(entry.item) || !offered.has(entry.item) && !hasFormula(entry)) throw badRequest("measurement_defaults_invalid", `${entry.item} is not roofing work${definition ? "; give it a formula to list it" : ""}.`, { path: `labor.items.${index}.item` });
    formula(definition.label, entry, `labor.items.${index}`);
    if (items.has(entry.item)) throw badRequest("measurement_defaults_invalid", `${entry.item} is listed twice.`, { path: `labor.items.${index}.item` });
    items.add(entry.item);
  });
  const scope = checkScope(settings);
  if (scope) throw badRequest("measurement_defaults_invalid", scope.message, { path: scope.path });
  const equipmentKeys = new Set<string>();
  (settings.equipment.items || []).forEach((entry, index) => {
    if (equipmentKeys.has(entry.key) || entry.key === "dumpster") throw invalid(`Two pieces of equipment use the key ${entry.key}.`, `equipment.items.${index}.key`);
    equipmentKeys.add(entry.key);
    if (!hasFormula(entry)) throw invalid(`${entry.label} needs measurements to add or a count on every roof.`, `equipment.items.${index}.terms`);
    formula(entry.label, entry, `equipment.items.${index}`);
  });
  return settings;
}
export function parseMeasurementDefaults(value: unknown): MeasurementDefaults { return check(measurementDefaultsSchema.parse(value)); }

const term = (measurement: string, factor = 1) => ({ measurement, factor });
const shingled = [term("roof.squares"), term("roof.flat_squares", -1)];
const rule = (key: string, label: string, group: string, terms: Rule["terms"], waste: Rule["waste"], pack: Rule["package"], product_id: string, product_type = ""): Rule => ({ key, enabled: true, label, group, terms, waste, package: pack, product_id, product_type, alternatives: [] });
/** Gutters run along the eaves, as the report's gutter page measures them; a downspout about every 35 ft (report.js). */
const eaves = [term("roof.eave_length")];
/**
 * The coloured starters a designer shingle needs (its starter course shows, so it is bought in the shingle's colour), one
 * a maker, by the roofing catalog's ids: CertainTeed Presidential Shake takes Presidential Starter, never black (GP-307).
 */
const COLOURED_STARTERS: [string, number][] = [
  ["lib-starter-gaf-startermatch", 60], ["lib-starter-ct-presidential", 36.67], ["lib-starter-oc-woodstart", 53.3],
  ["lib-starter-malarkey-windsor", 70], ["lib-starter-pabco-paramount-starter", 73.3]
];
const colouredStarter = (): Rule["alternatives"] => COLOURED_STARTERS.map(([product_id, coverage]) => ({ when: { rule: "shingles", attribute: "reveals_starter", equals: true }, product_id, package: { unit: "bundle", coverage } }));
const gutter = (key: string, label: string, waste: Rule["waste"], pack: Rule["package"]): Rule => ({ ...rule(key, label, "Gutters", eaves, waste, pack, ""), only_with: "gutters" });
/**
 * Industry defaults for a shingle roof replacement, in a roofer's categories: Shingles, Dry-in, Flashing, Ventilation,
 * Fasteners, Accessories, Low slope and Gutters (GP-296). Every number is a starting point an organization changes in
 * Settings or the calculations editor; the product ids are the roofing library's, and a price book without them falls back to the item type, or
 * to the rule's own name with no product.
 */
export function industryMeasurementDefaults(): MeasurementDefaults {
  return {
    version: 1,
    materials: {
      enabled: true,
      // 10% on a plain gable, more for every foot of hip and valley cut per square, more again for steep squares.
      waste: { base_percent: 10, per_cut_foot_percent: 0.8, steep_percent: 3, min_percent: 8, max_percent: 25 },
      rules: [
        rule("shingles", "Architectural shingles", "Shingles", shingled, "roof", { unit: "bundle", coverage: 1 / 3 }, "lib-shingle-gaf-hdz", "Shingles"),
        // Black starter, or the coloured starter of the shingle's maker when the shingle's starter course shows (GP-307).
        { ...rule("starter", "Starter strip", "Shingles", [term("roof.eave_length"), term("roof.rake_length")], 5, { unit: "bundle", coverage: 120 }, "lib-starter-gaf-prostart", "Starter"), alternatives: colouredStarter() },
        rule("hip_ridge", "Hip and ridge cap", "Shingles", [term("roof.hip_length"), term("roof.ridge_length")], 5, { unit: "bundle", coverage: 25 }, "lib-ridge-gaf-seal-a-ridge", "Hip & Ridge"),
        rule("drip_edge", "Drip edge", "Dry-in", [term("roof.eave_length"), term("roof.rake_length")], 5, { unit: "pc", coverage: 10 }, "lib-drip-edge-alum-white"),
        // One 36 in course along the eaves and one down each valley; colder climates double the eave course.
        rule("ice_water", "Ice and water shield", "Dry-in", [term("roof.eave_length"), term("roof.valley_length")], 10, { unit: "roll", coverage: 66.7 }, "lib-iws-gaf-weatherwatch", "Ice & Water"),
        rule("underlayment", "Synthetic underlayment", "Dry-in", shingled, 10, { unit: "roll", coverage: 10 }, "lib-underlay-gaf-feltbuster", "Underlayment"),
        rule("valley_metal", "Valley metal", "Flashing", [term("roof.valley_length")], 5, { unit: "pc", coverage: 10 }, "lib-valley-w-galv"),
        // A 5 x 7 in piece at every course: a bundle of 100 runs about 46 ft of wall.
        rule("step_flashing", "Step flashing", "Flashing", [term("roof.side_wall_length"), term("roof.chimney_step_length")], 10, { unit: "bundle", coverage: 46 }, "lib-step-flashing"),
        rule("headwall_flashing", "Headwall and counter flashing", "Flashing", [term("roof.head_wall_length"), term("roof.chimney_apron_length")], 5, { unit: "pc", coverage: 10 }, "lib-counter-flashing"),
        rule("ridge_vent", "Ridge vent", "Ventilation", [term("roof.ridge_length")], 0, { unit: "pc", coverage: 4 }, "lib-ridge-vent-cobra-rigid"),
        // About 320 nails a square at 4 a shingle with starter and ridge, so a 7,200 box does 22.5 squares; 20 leaves room
        // for six-nail courses at the rakes and eaves.
        rule("coil_nails", "Coil roofing nails", "Fasteners", shingled, "roof", { unit: "box", coverage: 20 }, "lib-coil-nails-1.25"),
        // Synthetic underlayment takes roughly 150 to 300 caps a square, by its maker's pattern, so a pail of about 3,000
        // does 10 to 20 squares. 20 assumes the lighter pattern, as the shingles hold it once they are on; a company that
        // fastens to the full pattern sets 10 in Settings.
        rule("cap_nails", "Plastic cap nails", "Fasteners", shingled, 0, { unit: "pail", coverage: 20 }, "lib-cap-nails-1"),
        // Not measured by the report: a count for a usual house, which the job's list changes (GP-296).
        { ...rule("pipe_boots", "Pipe boots", "Accessories", [], 0, undefined, "lib-pipe-boot-1.5-3", "Penetrations"), fixed: 3 },
        rule("sealant", "Roof sealant", "Accessories", shingled, 0, { unit: "tube", coverage: 10 }, "lib-sealant-roof-cement-tube", "Sealants"),
        { ...rule("paint", "Flashing and vent paint", "Accessories", [], 0, undefined, "lib-spray-paint-flashing"), fixed: 2 },
        rule("low_slope_base", "Low-slope base sheet", "Low slope", [term("roof.flat_squares")], 10, { unit: "roll", coverage: 2 }, "lib-modbit-base-sheet"),
        rule("low_slope_cap", "Low-slope cap sheet", "Low slope", [term("roof.flat_squares")], 10, { unit: "roll", coverage: 1 }, "lib-modbit-cap-sheet"),
        // Only for a report that measured gutters, in their own section so they come off in one go.
        gutter("gutter", "Seamless gutter", 5, undefined),
        gutter("downspouts", "Downspouts", 0, { unit: "ea", coverage: 35 }),
        gutter("gutter_hangers", "Gutter hangers", 0, { unit: "ea", coverage: 2 }),
        gutter("gutter_outlets", "Gutter outlets", 0, { unit: "ea", coverage: 35 }),
        // Three elbows a downspout: two at the eave, one at the ground.
        gutter("downspout_elbows", "Downspout elbows", 0, { unit: "ea", coverage: 35 / 3 }),
        // About one run, so two end caps, every 40 ft of eave.
        gutter("gutter_end_caps", "Gutter end caps", 0, { unit: "ea", coverage: 20 })
      ]
    },
    labor: { enabled: true, items: roofingWork().map((entry) => ({ item: entry.item, enabled: true })), quantities: industryLaborQuantities() },
    equipment: { enabled: true, dumpster: { label: "Dumpster", sizes: [10, 15, 20, 30, 40] } }
  };
}

/** The organization's defaults, or the industry defaults when it has never saved its own. */
export async function readMeasurementDefaults(orgId: string) {
  let stored: Awaited<ReturnType<typeof readBranchModule>> | null = null;
  try { stored = await readBranchModule(orgId, "default", MEASUREMENT_DEFAULTS_MODULE); }
  catch (error) { const code = (error as { statusCode?: number; code?: string }); if (code.statusCode !== 404 && code.code !== "ENOENT") throw error; }
  const data = stored?.data as JsonObject | undefined;
  if (!stored || !data || !Object.keys(data).length) return { settings: industryMeasurementDefaults(), stored: false, revision: 0 };
  return { settings: parseMeasurementDefaults(data), stored: true, revision: Number(stored.revision || 0) };
}
export async function saveMeasurementDefaults(orgId: string, input: unknown) {
  const body = z.object({ settings: z.unknown(), expected_revision: z.number().int().nonnegative().optional() }).strict().parse(input);
  const settings = parseMeasurementDefaults(body.settings);
  const current = await readMeasurementDefaults(orgId);
  if (body.expected_revision !== undefined && body.expected_revision !== current.revision) throw conflict("measurement_defaults_revision", "Someone else changed these defaults. Reload them before saving.");
  const saved = await saveBranchModule(orgId, "default", MEASUREMENT_DEFAULTS_MODULE, { data: settings as unknown as JsonObject }, { replace: true });
  return { settings, stored: true, revision: Number(saved.revision || 0) };
}
/** What the editor offers: the roofing measurements a rule can read and the roofing work labor can include. */
export function measurementDefaultsCatalog() {
  const known = definitions(), optional = new Map(roofingWork().map((entry) => [entry.item, !!entry.optional]));
  return {
    measurements: [...roofingMeasurements()].map((id) => known.get(id)!).filter((definition) => !!definition.key).map((definition) => ({ id: definition.id, label: definition.label, unit: UNIT_WORDS[definition.unit] || definition.unit })),
    work_items: roofingWork().map((entry) => { const item = workItem(entry.item)!; return { id: item.id, label: item.label, unit: item.unit, kind: item.kind, description: item.description, optional: optional.get(item.id) || false, under: entry.under || "" }; })
  };
}

/**
 * How a formula is worked out (GP-296): shared by the materials calculation and the equipment one, so the two read
 * measurements, pitch and cases the same way. It expects m (the measured amounts), v and warnings to be defined.
 */
const FORMULA_JS = `const amount = (id) => { const x = m[id]; return x && typeof x.amount === 'number' && Number.isFinite(x.amount) ? x.amount : null; };
const fmt = (n) => String(Math.round(n * 100) / 100);
// Squares at each exact pitch when the report has them; else only the bands, each over its low pitch and up to its high.
const exact = Object.entries(v.pitches || {}).map(([p, x]) => [Number(p), Number(x)]).filter(([p, x]) => Number.isFinite(p) && x > 0);
const bands = (v.bands || []).map((b) => [b[1], b[2] == null ? 99 : b[2], amount(b[0]) || 0]).filter((b) => b[2] > 0);
// The roof's main or steepest pitch as a range: one exact pitch, or the band it falls in.
const pitchRange = (which) => {
  if (exact.length) { const p = which === 'steepest' ? Math.max(...exact.map((e) => e[0])) : exact.reduce((a, e) => e[1] > a[1] ? e : a)[0]; return [p, p, true]; }
  if (!bands.length) return null;
  const b = which === 'steepest' ? bands.reduce((a, e) => e[1] > a[1] ? e : a) : bands.reduce((a, e) => e[2] > a[2] ? e : a);
  return [b[0], b[1], false];
};
const decide = (low, high, closed, op, value) => {
  if (closed) return op === '<' ? low < value : op === '<=' ? low <= value : op === '>' ? low > value : op === '>=' ? low >= value : low === value;
  // Every pitch over low and up to high.
  if (op === '>') return low >= value ? true : high <= value ? false : null;
  if (op === '>=') return low >= value ? true : high < value ? false : null;
  if (op === '<') return high < value ? true : low >= value ? false : null;
  if (op === '<=') return high <= value ? true : low >= value ? false : null;
  return null;
};
const compare = (x, op, value) => op === '<' ? x < value : op === '<=' ? x <= value : op === '>' ? x > value : op === '>=' ? x >= value : Math.abs(x - value) < 1e-9;
// true, false, or null when the report cannot tell (a pitch it has only in bands).
const holds = (c) => {
  if (c.pitch) { const r = pitchRange(c.pitch); return r ? decide(r[0], r[1], r[2], c.op, c.value) : null; }
  return compare(amount(c.measurement) || 0, c.op, c.value);
};
const termAmount = (term, label) => {
  if (!term.pitch) return amount(term.measurement);
  const above = term.pitch.above ?? -1, upTo = term.pitch.up_to ?? 99;
  if (exact.length) return exact.filter((e) => e[0] > above && e[0] <= upTo).reduce((t, e) => t + e[1], 0);
  let total = 0, unsure = false;
  for (const b of bands) { if (b[0] >= above && b[1] <= upTo) total += b[2]; else if (b[1] > above && b[0] < upTo) unsure = true; }
  if (unsure) warnings.push(label + ': this report has pitch bands, not exact pitches, so only whole bands were counted.');
  return total;
};
// The first case of a formula whose conditions all hold, else the formula itself.
const pick = (f, label) => {
  for (const c of f.cases || []) {
    const results = c.when.map(holds);
    if (results.every((r) => r === true)) return c;
    if (results.some((r) => r === null) && !results.some((r) => r === false)) warnings.push(label + ": the report has the roof's pitch only in bands, so a case that depends on it was not used.");
  }
  return f;
};
// What a formula adds up to: its measurements, each times its factor, and its count on every roof, with the working.
const measure = (line, label) => {
  let total = 0; const parts = [];
  for (const term of line.terms || []) {
    const x = termAmount(term, label);
    if (x === null || x === 0) continue;
    total += term.factor * x;
    const name = (m[term.measurement] && m[term.measurement].label) || term.measurement;
    parts.push((term.factor < 0 ? '- ' : parts.length ? '+ ' : '') + (Math.abs(term.factor) !== 1 ? fmt(Math.abs(term.factor)) + ' x ' : '') + (term.pitch ? name.replace(/ at each pitch$/, '') + ' ' + (term.pitch.above != null && term.pitch.above >= 0 ? 'over ' + fmt(term.pitch.above) + '/12' : '') + (term.pitch.up_to != null ? (term.pitch.above != null && term.pitch.above >= 0 ? ' ' : '') + 'up to ' + fmt(term.pitch.up_to) + '/12' : '') : name) + ' ' + fmt(x));
  }
  const fixed = Number(line.fixed) > 0 ? Number(line.fixed) : 0;
  if (fixed) parts.push((parts.length ? '+ ' : '') + fmt(fixed) + ' on every roof');
  return { measured: total, fixed, total: Math.max(0, total) + fixed, parts };
};
// A labor or equipment formula as the case that holds makes it: null when the case leaves it out.
const resolve = (f, label) => {
  const c = pick(f, label);
  if (c === f) return { line: f, because: '' };
  if (c.skip) return null;
  return { line: { terms: c.terms || f.terms, fixed: c.terms ? c.fixed : (c.fixed !== undefined ? c.fixed : f.fixed) }, because: c.because || '' };
};
`;

/**
 * The calculation the artifact carries. It only interprets what it is given: the rules and waste (its defaults, taken
 * from the organization's settings when published), the labor formulas, and the project's measured amounts and work
 * (its values, read on the server when generated). It reads nothing itself. A labor item with the organization's own
 * formula is stated with its quantity; the others are left for the work schema to size (GP-296).
 */
const SOURCE = `const v = inputs.values, m = v.measures || {}, w = v.waste || {}, lines = [], warnings = (v.notes || []).slice();
${FORMULA_JS}
// The job's scope-of-work answers (GP-298): a rule whose category needs other answers is not this job's.
const answers = v.answers || {};
const answered = (rule) => (rule.applies || []).every((c) => (!c.in || c.in.includes(answers[c.question])) && (!c.not_in || !c.not_in.includes(answers[c.question])));
const squares = amount('roof.squares');
if (!(squares > 0)) throw new Error('This project has no roof squares measured yet. Finish its measurement report, then generate again.');
const cut = (amount('roof.hip_length') || 0) + (amount('roof.valley_length') || 0);
const steep = (amount('roof.squares_9_to_12') || 0) + (amount('roof.squares_13_plus') || 0);
// The measurement report's own waste when it has one (GP-423), so the shingles match its "Squares with waste"; else
// the organization's roof waste. No measurement a rule reads already includes waste, so it is added once.
const reported = typeof v.report_waste === 'number' && Number.isFinite(v.report_waste) && v.report_waste >= 0;
let roofWaste = Number(w.base_percent || 0) + Number(w.per_cut_foot_percent || 0) * cut / squares + Number(w.steep_percent || 0) * steep / squares;
roofWaste = reported ? v.report_waste : Math.min(Number(w.max_percent ?? 100), Math.max(Number(w.min_percent ?? 0), Math.round(roofWaste * 2) / 2));
for (const rule of v.rules || []) {
  if (rule.enabled === false) continue;
  if (rule.only_with === 'gutters' && v.gutters !== true) continue;
  if (!answered(rule)) continue;
  const line = pick(rule, rule.label);
  if (line.skip) continue;
  const sum = measure(line, line.label);
  if (!(sum.measured > 0) && !sum.fixed) continue;
  const pct = line.waste === 'roof' ? roofWaste : Number(line.waste || 0);
  const quantity = Math.round(sum.total * (1 + pct / 100) * 100) / 100;
  lines.push({ key: rule.key, product_id: (line.product && line.product.id) || ('default:' + rule.key), name: (line.product && line.product.name) || line.label, quantity, unit: line.unit, group: rule.group || 'Materials',
    explanation: sum.parts.join(' ') + ' ' + line.unit + (pct ? ' + ' + fmt(pct) + '% waste' + (line.waste === 'roof' ? (reported ? ' (roof waste from the measurement report)' : ' (roof waste from hips, valleys and pitch)') : '') : '') + (line !== rule && line.because ? ' (' + line.because + ')' : ''),
    ...(line.package ? { packaging: line.package } : {}), ...(line.product && typeof line.product.unit_cost === 'number' ? { unit_cost: line.product.unit_cost } : {}) });
}
const labor = v.labor || {}, work = [];
for (const entry of v.work || []) {
  const own = labor[entry.item];
  if (!own) { work.push(entry); continue; }
  const chosen = resolve(own, own.label);
  if (!chosen) continue;
  const sum = measure(chosen.line, own.label);
  if (!(sum.total > 0)) continue;
  work.push({ item: entry.item, quantity: Math.round(sum.total * 100) / 100, explanation: (sum.parts.join(' ') + ' ' + own.unit + (chosen.because ? ' (' + chosen.because + ')' : '')).slice(0, 4000) });
}
return { outputs: { lines, warnings, work } };`;

/** The equipment beside the dumpster, by the organization's formulas: the same formula code, in the same sandbox. */
const EQUIPMENT_SOURCE = `const v = inputs.values, m = v.measures || {}, lines = [], warnings = [];
${FORMULA_JS}
for (const item of v.items || []) {
  if (item.enabled === false) continue;
  const chosen = resolve(item, item.label);
  if (!chosen) continue;
  const sum = measure(chosen.line, item.label);
  if (!(sum.total > 0)) continue;
  lines.push({ key: item.key, label: item.label, quantity: Math.round(sum.total * 100) / 100, unit: item.unit, explanation: sum.parts.join(' ') + ' ' + item.unit + (chosen.because ? ' (' + chosen.because + ')' : '') });
}
return { outputs: { lines, warnings } };`;

type PricebookItem = { id: string; name: string; type: string; unit: string; cost: number; manufacturer?: string; attributes?: Record<string, unknown> };
const lower = (value: unknown) => String(value ?? "").trim().toLowerCase();
/**
 * The price book product a rule names, its cost per unit of the line where its own unit is the package's. Kept to six
 * places, not cents, so whole packages are priced at the package's own cost (calculus.ts `lineCost`): a $49.98 box of
 * 22.5 squares is 2.221333 a square, and two boxes are $99.96.
 */
function product(rule: Rule, items: PricebookItem[]) {
  const found = (rule.product_id && items.find((item) => item.id === rule.product_id))
    || (rule.product_type && (items.find((item) => lower(item.type) === lower(rule.product_type) && (!rule.package || lower(item.unit) === lower(rule.package.unit))) || items.find((item) => lower(item.type) === lower(rule.product_type))));
  if (!found) return null;
  const perPackage = rule.package && lower(found.unit) === lower(rule.package.unit) && found.cost > 0 ? found.cost / rule.package.coverage : null;
  return { id: found.id, name: found.name, ...(perPackage !== null ? { unit_cost: Math.round(perPackage * 1e6) / 1e6 } : {}) };
}
const ATTRIBUTE_WORDS: Record<string, string> = { reveals_starter: "show their starter course", colored_starter: "are a coloured starter" };
/**
 * A rule's alternatives in plain English, with the products named from the price book (GP-307): "When the Architectural
 * shingles product shows its starter course: GAF StarterMatch or CertainTeed Presidential Starter instead, by the
 * shingle's maker." Empty for a rule without any.
 */
export function alternativesText(rule: Rule, rules: Rule[], items: PricebookItem[]) {
  const groups = new Map<string, Rule["alternatives"]>();
  for (const entry of rule.alternatives) { const at = JSON.stringify(entry.when); groups.set(at, [...(groups.get(at) || []), entry]); }
  return [...groups.values()].map((entries) => {
    const when = entries[0]!.when, other = rules.find((entry) => entry.key === when.rule)?.label || when.rule;
    // In the editor's wording (GP-305): "When the architectural shingles show their starter course: GAF StarterMatch or
    // CertainTeed Presidential Starter instead, whichever matches their maker."
    const condition = when.equals === true ? ATTRIBUTE_WORDS[when.attribute] || `have ${when.attribute.replace(/_/g, " ")}` : `have ${when.attribute.replace(/_/g, " ")} ${String(when.equals)}`;
    const names = entries.map((entry) => items.find((item) => item.id === entry.product_id)?.name).filter((name): name is string => !!name);
    // None of them in the price book: the line always buys its own product, so there is nothing to say.
    if (!names.length) return "";
    return `When the ${lowerFirst(other)} ${condition}: ${names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0]} instead${names.length > 1 ? ", whichever matches their maker" : ""}.`;
  }).filter(Boolean).join(" ");
}
/** The artifact's definition for these settings, with each rule's product looked up in the price book now. */
export function measurementDefaultsCalculus(settings: MeasurementDefaults, items: PricebookItem[]) {
  const missing: string[] = [];
  const enabled = (settings.materials.enabled ? settings.materials.rules : []).filter((entry) => entry.enabled);
  // Each rule's own product first, so an alternative can read the attributes of the product another rule buys.
  const chosen = new Map(enabled.map((entry) => [entry.key, product(entry, items)]));
  const bought = (ruleKey: string) => items.find((item) => item.id === chosen.get(ruleKey)?.id);
  const attributes = (ruleKey: string) => bought(ruleKey)?.attributes || {};
  // The alternatives that hold, the one from the same maker as the other rule's product first: a CertainTeed shingle
  // gets CertainTeed's coloured starter even when the price book also has GAF's (GP-307).
  const alternativeFor = (rule: Rule) => {
    const held = rule.alternatives.filter((entry) => String(attributes(entry.when.rule)[entry.when.attribute] ?? false) === String(entry.when.equals) && items.some((item) => item.id === entry.product_id));
    const maker = (id: string | undefined) => lower(items.find((item) => item.id === id)?.manufacturer);
    return held.find((entry) => !!maker(entry.product_id) && maker(entry.product_id) === maker(bought(entry.when.rule)?.id)) || held[0];
  };
  const resolve = (entry: Rule) => {
    const found = product(entry, items);
    if (!found && (entry.product_id || entry.product_type)) missing.push(entry.label);
    return { label: entry.label, terms: entry.terms, ...(entry.fixed ? { fixed: entry.fixed } : {}), waste: entry.waste, unit: ruleLineUnit(entry), ...(entry.package ? { package: entry.package } : {}), ...(found ? { product: found } : {}) };
  };
  const rules = enabled.map((rawEntry) => {
    const alternative = alternativeFor(rawEntry);
    const entry = alternative ? { ...rawEntry, product_id: alternative.product_id, product_type: "", ...(alternative.package ? { package: alternative.package } : {}) } : rawEntry;
    const found = alternative ? product(entry, items) : chosen.get(entry.key) ?? null;
    if (!found && (entry.product_id || entry.product_type)) missing.push(entry.label);
    // Each case as the line it buys, its product looked up now like the rule's own; the calculation only picks one.
    const cases = (rawEntry.cases || []).map((option) => ({ when: option.when, because: conditionsText(option.when), ...(option.skip ? { skip: true } : resolve(ruleCase(entry, option))) }));
    const applies = scopeConditionsFor(settings, entry.group);
    return { key: entry.key, label: entry.label, group: entry.group, ...(applies.length ? { applies } : {}), terms: entry.terms, ...(entry.fixed ? { fixed: entry.fixed } : {}), waste: entry.waste, unit: ruleLineUnit(entry), ...(entry.only_with ? { only_with: entry.only_with } : {}), ...(entry.package ? { package: entry.package } : {}), ...(found ? { product: found } : {}), ...(cases.length ? { cases } : {}) };
  });
  // The organization's own labor formulas, by work item: the calculation states these items' quantities (GP-296).
  const labor = Object.fromEntries((settings.labor.enabled ? settings.labor.items : []).filter((entry) => entry.enabled && hasFormula(entry)).map((entry) => [entry.item, formulaInput(entry, workItem(entry.item)?.label || entry.item, WORK_UNITS[workItem(entry.item)?.unit || ""] || workItem(entry.item)?.unit || "")]));
  const notes = [
    ...(rules.length ? ["Pipe boots, vents and other penetrations are not in the measurement report: the defaults buy a usual count. Check them for this roof."] : []),
    ...(missing.length ? [`Not in the price book, so named from the defaults: ${[...new Set(missing)].join(", ")}.`] : [])
  ];
  return {
    type: "materials_calculus" as const, key: MEASUREMENT_DEFAULTS_KEY, title: "Materials from measurements", source: SOURCE, bindings: {},
    inputSchema: { type: "object", properties: { rules: { type: "array" }, waste: { type: "object" }, notes: { type: "array" }, measures: { type: "object" }, work: { type: "array" }, measurement_source: { type: "string" }, gutters: { type: "boolean" }, pitches: { type: "object" }, bands: { type: "array" }, answers: { type: "object" }, labor: { type: "object" }, report_waste: { type: "number" } }, required: ["rules", "waste"], additionalProperties: false },
    // The workflow's defaults, so a job nobody answered for gets the default formula.
    defaults: { rules, waste: settings.materials.waste, notes, measures: {}, work: [], pitches: {}, bands: PITCH_BANDS, answers: resolveScopeAnswers(settings), labor }
  };
}

/** A labor or equipment formula as the calculation reads it: each case with the words for why it applies. */
function formulaInput(entry: Formula, label: string, unit: string) {
  return { label, unit, terms: entry.terms || [], ...(entry.fixed !== undefined ? { fixed: entry.fixed } : {}), ...(entry.cases?.length ? { cases: entry.cases.map((option) => ({ ...option, because: conditionsText(option.when) })) } : {}) };
}
/** What every labor and equipment formula reads, for the measured amounts (`measuresFromValue`). */
export function formulaMeasuring(settings: MeasurementDefaults) {
  return [...settings.labor.items, ...(settings.equipment.items || [])].filter(hasFormula).map((entry) => ({ terms: entry.terms || [], ...(entry.cases ? { cases: entry.cases } : {}) }));
}

/**
 * The equipment beside the dumpster, by the organization's formulas (GP-296), for a measurement value as a dataset holds
 * it. Run in the module sandbox with the same formula code as the materials; it reads nothing and writes nothing.
 */
export async function evaluateEquipmentFormulas(settings: MeasurementDefaults, value: unknown) {
  const items = (settings.equipment.items || []).filter((entry) => entry.enabled && hasFormula(entry)).map((entry) => ({ key: entry.key, enabled: true, ...formulaInput(entry, entry.label, entry.unit) }));
  if (!settings.equipment.enabled || !items.length) return { lines: [] as { key: string; label: string; quantity: number; unit: string; explanation: string }[], warnings: [] as string[] };
  const { runModuleCode } = await import("../documents/modules/runtime.js");
  const values = { items, bands: PITCH_BANDS, ...measuresFromValue(value, formulaMeasuring(settings)) };
  const result = await runModuleCode({ source: EQUIPMENT_SOURCE, inputs: { document: {}, values }, state: {}, mode: "evaluate", now: new Date().toISOString() }, {
    read: async () => { throw badRequest("equipment_formula_pure", "Equipment formulas read nothing."); },
    invoke: async () => { throw badRequest("equipment_formula_pure", "Equipment formulas invoke nothing."); }
  });
  const output = z.object({
    lines: z.array(z.object({ key, label: z.string().max(120), quantity: z.number().finite().nonnegative(), unit: z.string().max(20), explanation: z.string().max(4000) }).strict()).max(20),
    warnings: z.array(z.string().max(2000)).max(100)
  }).strict().parse(result.outputs);
  return output;
}

export async function pricebookItems(orgId: string): Promise<PricebookItem[]> {
  try {
    // A product the roofing catalog marks (a designer shingle, a coloured starter) carries that mark in any price book.
    const { roofingProductAttributes } = await import("../pricebook/setups/roofing.js");
    const known = roofingProductAttributes();
    return (await readOrganizationPricebook(orgId)).catalog.items.map((raw) => {
      const item = raw as Record<string, unknown>, cost = Number(item.internal_cost ?? item.base_cost);
      const own = item.attributes && typeof item.attributes === "object" && !Array.isArray(item.attributes) ? item.attributes as Record<string, unknown> : {};
      const attributes = { ...known.get(String(item.id || "")), ...own };
      return { id: String(item.id || ""), name: String(item.name || item.id || ""), type: String(item.type || item.category || ""), unit: String(item.unit || ""), cost: Number.isFinite(cost) && cost > 0 ? cost : Number(item.unit_price) || 0, manufacturer: String(item.manufacturer || ""), attributes };
    });
  } catch { return []; } // An organization without a price book still gets its lines, by the defaults' own names.
}

type Measured = Record<string, unknown>;
const record = (value: unknown): Measured => (value && typeof value === "object" && !Array.isArray(value) ? value as Measured : {});
/** Squares at each exact pitch ("6" for 6/12), from the project's totals or else its structures; empty when the report has only bands. */
export function exactPitchSquares(value: unknown) {
  const read = (source: unknown) => {
    const out: Record<string, number> = {};
    for (const [name, entry] of Object.entries(record(source))) {
      const match = name.match(/^pitch(\d+(?:\.\d+)?)Squares$/), amount = record(entry).value;
      if (match && typeof amount === "number" && Number.isFinite(amount) && amount > 0 && record(entry).unit === "roofing_square") out[match[1]!] = (out[match[1]!] || 0) + amount;
    }
    return out;
  };
  const own = read(record(value).measurements);
  if (Object.keys(own).length) return own;
  const total: Record<string, number> = {};
  for (const structure of Array.isArray(record(value).structures) ? record(value).structures as unknown[] : []) for (const [pitch, amount] of Object.entries(read(record(structure).measurements))) total[pitch] = (total[pitch] || 0) + amount;
  return total;
}
type Measuring = { terms: { measurement: string }[]; cases?: { when: MeasurementDefaultsCondition[]; terms?: { measurement: string }[] }[] };
/** The measured amounts every rule, its cases and the waste read, from a measurement dataset's value (a project's, or a report's own). */
export function measuresFromValue(value: unknown, rules: Measuring[]) {
  const known = definitions();
  const read = (entry: Measuring) => [...entry.terms.map((t) => t.measurement), ...(entry.cases || []).flatMap((option) => [...(option.terms || []).map((t) => t.measurement), ...option.when.flatMap((condition) => ("measurement" in condition ? [condition.measurement] : []))])];
  const ids = new Set(["roof.squares", "roof.hip_length", "roof.valley_length", ...PITCH_BANDS.map((band) => band[0]), ...rules.flatMap(read)]);
  const measures = Object.fromEntries([...ids].map((id) => [id, { amount: measurementAmounts(value, id).total, label: known.get(id)?.label || id, unit: known.get(id)?.unit || "" }]));
  return { measures, pitches: exactPitchSquares(value) };
}
/** The measured amounts every rule, its cases, the waste and the work read, from the project's dataset or, with none selected, what the Project tab holds. */
async function projectMeasures(orgId: string, projectId: string, rules: Measuring[], legacy: unknown) {
  const { effectiveProjectMeasurements } = await import("../platform/publication/firstmeasure-datasets.js");
  const measured = await effectiveProjectMeasurements(systemPublicationContext({ kind: "work", organizationId: orgId, projectId, operations: ["datasets.value"] }), projectId);
  const value: unknown = measured.status === "ready" ? measured.value : { measurements: legacyMeasurements(legacy) };
  const source = measured.status === "ready" ? "dataset" : Object.keys(legacyMeasurements(legacy)).length ? "project" : "none";
  return { value, source, ...measuresFromValue(value, rules), report_waste: measured.status === "ready" ? await datasetReportWaste(value) : null };
}
/**
 * The waste percent the FirstMeasure report a dataset was read from prints (GP-423), from its saved PDF state; null for
 * a dataset from anything else (an instant estimate, measurements typed in) or a report that saved none.
 */
export async function datasetReportWaste(value: unknown) {
  const artifacts = Array.isArray(record(value).artifacts) ? record(value).artifacts as unknown[] : [];
  const reportId = String(record(artifacts.find((entry) => record(entry).kind === "firstmeasure.report")).id || "");
  if (!reportId) return null;
  const [{ readPdfState }, { reportWastePercent }] = await Promise.all([import("../firstmeasure/storage.js"), import("../platform/publication/firstmeasure-datasets.js")]);
  return reportWastePercent(await readPdfState(reportId).catch(() => null));
}

/**
 * The organization's roof waste for a roof (its `materials.waste`): a base, more for every foot of hip and valley cut per
 * square, more for steep squares, kept within its bounds, to the half percent. The same figure the defaults' calculation
 * works out in the sandbox (SOURCE); null when the roof has no squares measured.
 */
export function organizationRoofWaste(waste: MeasurementDefaults["materials"]["waste"], value: unknown) {
  const total = (id: string) => measurementAmounts(value, id).total || 0;
  const squares = total("roof.squares");
  if (!(squares > 0)) return null;
  const cut = total("roof.hip_length") + total("roof.valley_length"), steep = total("roof.squares_9_to_12") + total("roof.squares_13_plus");
  const raw = waste.base_percent + waste.per_cut_foot_percent * cut / squares + waste.steep_percent * steep / squares;
  return Math.min(waste.max_percent, Math.max(waste.min_percent, Math.round(raw * 2) / 2));
}
/**
 * A roof's waste as the materials take it: the measurement report's own when it prints one (GP-423), else the
 * organization's roof waste. `value` is the measurement dataset value, `dataset` whether it is a selected dataset (only
 * a dataset can name its report). Null when neither can be worked out.
 */
export async function roofWaste(settings: MeasurementDefaults, value: unknown, dataset: boolean): Promise<{ percent: number; source: "report" | "organization" } | null> {
  const reported = dataset ? await datasetReportWaste(value).catch(() => null) : null;
  if (typeof reported === "number" && Number.isFinite(reported) && reported >= 0) return { percent: reported, source: "report" };
  const own = organizationRoofWaste(settings.materials.waste, value);
  return own === null ? null : { percent: own, source: "organization" };
}

/**
 * Publishes the organization's defaults as this project's artifact and generates it: evaluate, then apply, as the
 * `materials.calculus` generator. Nothing happens when both halves are switched off, or when a document has published
 * a scope, which overrides the defaults. Generating again re-applies the calculation to the defaults as they stand.
 */
export async function generateFromMeasurementDefaults(ctx: PublicationContext, projectId: string, input: unknown = {}) {
  // `gutters`: the report measured gutters, so the gutter rules and gutter work apply (GP-294). `driver_document_id`: the
  // work order this artifact is generated for, recorded on its origin so the Documents tab can say what drives it.
  // `answers`: the job's scope-of-work answers (GP-298), kept on its work order; missing ones are the workflow's defaults.
  const parsed = z.object({ legacy_measurements: z.record(z.unknown()).optional(), gutters: z.boolean().optional(), driver_document_id: z.string().trim().max(200).optional(), answers: z.record(z.string()).optional() }).strict().parse(input || {});
  const orgId = ctx.organizationId;
  const { settings } = await readMeasurementDefaults(orgId);
  if (!settings.materials.enabled && !settings.labor.enabled) return { status: "off" as const };
  const before = await readMaterialsLedger(ctx, projectId);
  if ((before.sets as unknown as { origin?: { type?: string } }[]).some((set) => set.origin?.type === "document")) return { status: "document" as const };
  const definition = measurementDefaultsCalculus(settings, settings.materials.enabled ? await pricebookItems(orgId) : []);
  const measured = await projectMeasures(orgId, projectId, [...definition.defaults.rules, ...formulaMeasuring(settings)], parsed.legacy_measurements);
  if (measured.measures["roof.squares"]?.amount == null) throw badRequest("measurement_defaults_unmeasured", "This project has no roof measurements yet. Finish its measurement report, then generate again.");
  // Work the job includes, left unsized so the scope set sizes it from the measurements. An item only some roofs have
  // (valleys, wall flashing) is included where this one has some.
  const sized = new Map(workRequirements([SCHEMA_ID], { measurements: measured.value }, { includeEmpty: true }).map((row) => [row.item, row.quantity]));
  const optional = new Map(roofingWork().map((entry) => [entry.item, !!entry.optional]));
  // An item with the organization's own formula is always passed on: its formula decides whether this roof needs it.
  const answers = resolveScopeAnswers(settings, parsed.answers);
  const work = settings.labor.enabled ? settings.labor.items.filter((entry) => entry.enabled && scopeGroupApplies(settings, entry.group, answers) && (hasFormula(entry) || !optional.get(entry.item) || Number(sized.get(entry.item)) > 0)).map((entry) => ({ item: entry.item })) : [];
  // Gutter work only for a report that measured gutters, sized by the gutters schema from the same eaves.
  if (settings.labor.enabled && parsed.gutters) for (const item of GUTTER_WORK) if (workItem(item) && !work.some((entry) => entry.item === item)) work.push({ item });
  const published = await publishDefaultsMaterialArtifact(orgId, projectId, definition, { title: "Measurement defaults", branch_id: ctx.branchId || "default", ...(parsed.driver_document_id ? { driver_document_id: parsed.driver_document_id } : {}) });
  const command = async (revision: number, operation: string, payload: Record<string, unknown>) => materialsCommand(ctx, projectId, { key: `defaults_${operation}_${randomUUID()}`, expected_revision: revision, operation, input: payload });
  const current = await readMaterialsLedger(ctx, projectId);
  const evaluated = await command(current.revision, "evaluate", { set_id: published.set_id, values: { measures: measured.measures, pitches: measured.pitches, work, measurement_source: measured.source, gutters: parsed.gutters === true, answers, ...(measured.report_waste != null ? { report_waste: measured.report_waste } : {}) } });
  const evaluationId = String((evaluated.result as { evaluation_id?: string }).evaluation_id);
  const applied = await command(evaluated.ledger.revision, "apply", { set_id: published.set_id, evaluation_id: evaluationId, reason: "Generate from measurement defaults" });
  const set = (applied.ledger.sets as unknown as { id: string; lines: unknown[]; work?: unknown[]; evaluations: { id: string; warnings: string[] }[] }[]).find((entry) => entry.id === published.set_id);
  return { status: "generated" as const, set_id: published.set_id, lines: set?.lines.length || 0, work: (set?.work || []).length, warnings: set?.evaluations.find((entry) => entry.id === evaluationId)?.warnings || [], measurement_source: measured.source, answers, ledger: applied.ledger };
}

/*
 * Plain English for a rule (GP-296): what the calculations editor shows on each line, with the exact formula under it as
 * a small math snippet, and what the assistant reads back. It only describes the data; the calculation is SOURCE's.
 * One way of saying each thing (GP-305): what is counted joined with "and" ("Eaves and rakes"), waste as "with 5% waste",
 * what is taken out as "not counting flat roof squares", the package as its own sentence. No operators in the words.
 */
const OP_WORDS: Record<string, string> = { "<": "under", "<=": "at most", ">": "over", ">=": "at least", "=": "exactly" };
const UNIT_NAMES: Record<string, [string, string]> = { sq: ["square", "squares"], lf: ["ft", "ft"], "sq ft": ["sq ft", "sq ft"], ea: ["each", "each"] };
const number = (value: number) => String(Math.round(value * 100) / 100);
const lowerFirst = (value: string) => value.replace(/^([A-Z])(?=[a-z])/, (letter) => letter.toLowerCase());
const PACKAGE_WORDS: Record<string, string> = { pc: "piece", pcs: "piece", ea: "piece", rl: "roll", bdl: "bundle", bx: "box" };
const packageWord = (unit: string) => PACKAGE_WORDS[unit.toLowerCase()] || unit;
const plural = (unit: string, count: number) => count === 1 || /s$/.test(unit) ? unit : /(ch|sh|x)$/.test(unit) ? `${unit}es` : `${unit}s`;
function measurementName(id: string, pitch?: Term["pitch"]) {
  const label = definitions().get(id)?.label || id;
  if (!pitch) return label;
  const above = pitch.above !== undefined && pitch.above >= 0 ? `over ${number(pitch.above)}/12` : "";
  const upTo = pitch.up_to !== undefined ? `up to ${number(pitch.up_to)}/12` : "";
  return `Squares ${[above, upTo].filter(Boolean).join(" ")}`.trim();
}
function conditionText(condition: MeasurementDefaultsCondition) {
  if ("pitch" in condition) return `the ${condition.pitch === "main" ? "main" : "steepest"} pitch is ${OP_WORDS[condition.op]} ${number(condition.value)}/12`;
  const definition = definitions().get(condition.measurement), name = lowerFirst(definition?.label || condition.measurement), unit = UNIT_WORDS[definition?.unit || ""] || definition?.unit || "";
  if (condition.value === 0 && condition.op === ">") return `the roof has ${name}`;
  if (condition.value === 0 && (condition.op === "=" || condition.op === "<=")) return `the roof has no ${name}`;
  return `${name} ${OP_WORDS[condition.op]} ${number(condition.value)} ${UNIT_NAMES[unit]?.[1] || unit}`.trim();
}
/** Every condition of a case, in words: "the main pitch is under 10/12 and the roof has valleys". */
export function conditionsText(when: MeasurementDefaultsCondition[]) { return when.map(conditionText).join(" and "); }
function conditionMath(condition: MeasurementDefaultsCondition) {
  const op = { "<": "<", "<=": "≤", ">": ">", ">=": "≥", "=": "=" }[condition.op];
  if ("pitch" in condition) return `${condition.pitch === "main" ? "main pitch" : "steepest pitch"} ${op} ${number(condition.value)}/12`;
  return `${definitions().get(condition.measurement)?.label || condition.measurement} ${op} ${number(condition.value)}`;
}
/** "eaves", "eaves and rakes", "eaves, rakes and valleys". */
const andList = (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] || "";
const wasteWords = (rule: Pick<Rule, "waste">) => rule.waste === "roof" ? "with the roof's waste" : Number(rule.waste) > 0 ? `with ${number(Number(rule.waste))}% waste` : "";
/** What a rule counts: "roof squares with the roof's waste, not counting flat roof squares", "eaves and rakes with 5% waste". */
function quantityWords(rule: Rule) {
  const named = (term: Term) => { const name = lowerFirst(measurementName(term.measurement, term.pitch)); return Math.abs(term.factor) !== 1 ? `${number(Math.abs(term.factor))} × ${name}` : name; };
  const counted = rule.terms.filter((term) => term.factor >= 0).map(named), left = rule.terms.filter((term) => term.factor < 0).map(named);
  // A count bought one by one names what it buys: "2 tubes on every roof".
  const each = !rule.terms.length && rule.package?.coverage === 1 ? ` ${plural(packageWord(rule.package.unit), rule.fixed || 0)}` : "";
  let amount = counted.length ? andList(counted) : left.length ? `minus ${andList(left)}` : "";
  if (rule.fixed) amount = amount ? `${amount} plus ${number(rule.fixed)}` : `${number(rule.fixed)}${each} on every roof`;
  const waste = wasteWords(rule);
  return `${[amount, waste].filter(Boolean).join(rule.fixed && rule.terms.length ? ", " : " ")}${counted.length && left.length ? `, not counting ${andList(left)}` : ""}`;
}
const sentence = (value: string) => value ? `${value.replace(/^./, (letter) => letter.toUpperCase())}.` : "";
function packageWords(rule: Rule) {
  if (!rule.package || (!rule.terms.length && rule.package.coverage === 1)) return "";
  const unit = ruleLineUnit(rule), names = UNIT_NAMES[unit] || [unit, unit], coverage = rule.package.coverage, pack = packageWord(rule.package.unit);
  const per = 1 / coverage;
  if (coverage < 1 && Math.abs(per - Math.round(per)) < 0.02) return `${Math.round(per)} ${plural(pack, Math.round(per))} a ${names[0]}`;
  if (unit === "ea") return `bought in ${plural(pack, 2)} of ${number(coverage)}`;
  return `a ${pack} covers ${number(coverage)} ${coverage === 1 ? names[0] : names[1]}`;
}
function formula(rule: Rule, unitWord?: string) {
  const terms = rule.terms.map((term, index) => `${term.factor < 0 ? "− " : index ? "+ " : ""}${Math.abs(term.factor) !== 1 ? `${number(Math.abs(term.factor))} × ` : ""}${measurementName(term.measurement, term.pitch)}`);
  if (rule.fixed) terms.push(`${terms.length ? "+ " : ""}${number(rule.fixed)}`);
  let expression = terms.join(" ") || "0";
  // A sum is bracketed before it is multiplied or divided: "⌈ (Roof squares − Flat roof squares) ÷ 20 ⌉".
  let sum = terms.length > 1;
  const waste = rule.waste === "roof" ? "(1 + roof waste)" : Number(rule.waste) > 0 ? number(1 + Number(rule.waste) / 100) : "";
  if (waste) { expression = `${sum ? `(${expression})` : expression} × ${waste}`; sum = false; }
  const unit = ruleLineUnit(rule);
  if (!rule.package) return `${expression} ${unitWord ?? (UNIT_NAMES[unit]?.[1] || unit)}`;
  const per = 1 / rule.package.coverage;
  const grouped = sum ? `(${expression})` : expression;
  const scaled = rule.package.coverage === 1 ? expression : rule.package.coverage < 1 && Math.abs(per - Math.round(per)) < 0.02 ? `${grouped} × ${Math.round(per)}` : `${grouped} ÷ ${number(rule.package.coverage)}`;
  return `⌈ ${scaled} ⌉ ${plural(packageWord(rule.package.unit), 2)}`;
}
type Described = { key: string; label: string; group: string; enabled: boolean; product: string; summary: string; formula: { when: string; expression: string }[]; cases: { when: string; summary: string; product: string }[] };
/** One rule in plain English: a summary, how each case changes it, and the formula as math, one line per case. */
export function describeMeasurementRule(rule: Rule, productName: (rule: Rule) => string = () => "") {
  const line = (entry: Rule) => [quantityWords(entry), packageWords(entry)].map(sentence).filter(Boolean).join(" ");
  const cases = (rule.cases || []).map((option) => {
    const when = conditionsText(option.when);
    if (option.skip) return { when, summary: "not bought", product: "" };
    // Only what the case changes: its product, its amount, its package.
    const entry = ruleCase(rule, option), own = option.product_id !== undefined || option.product_type !== undefined || option.label !== undefined;
    // A case that changes only the waste says only that: "with 15% waste".
    const amount = option.terms || option.fixed !== undefined ? quantityWords(entry) : option.waste !== undefined ? wasteWords(entry) || "no waste" : "";
    return { when, summary: [own ? productName(entry) || entry.label : "", amount, option.package ? packageWords(entry) : ""].filter(Boolean).join(", "), product: productName(entry) };
  });
  const gate = rule.only_with === "gutters" ? " Only when the report measured gutters." : "";
  const summary = `${line(rule) || "Nothing."}${cases.map((entry) => ` When ${entry.when}: ${entry.summary}.`).join("")}${cases.length ? " Otherwise as above." : ""}${gate}`;
  const math = [
    ...(rule.cases || []).map((option) => {
      const entry = ruleCase(rule, option), named = option.product_id !== undefined || option.product_type !== undefined || option.label !== undefined ? productName(entry) || entry.label : "";
      return { when: `if ${option.when.map(conditionMath).join(" and ")}`, expression: option.skip ? "nothing" : `${formula(entry)}${named ? ` of ${named}` : ""}` };
    }),
    { when: rule.cases?.length ? "otherwise" : "", expression: formula(rule) }
  ];
  const described: Described = { key: rule.key, label: rule.label, group: rule.group, enabled: rule.enabled, product: productName(rule), summary, formula: math, cases };
  return described;
}
/** Every rule described, with each one's product named from the organization's price book. */
export async function describeMeasurementDefaults(orgId: string, settings: MeasurementDefaults) {
  const items = await pricebookItems(orgId);
  const name = (rule: Rule) => product(rule, items)?.name || "";
  // With the products a line buys instead (a coloured starter for a designer shingle, GP-307) after its own summary.
  return settings.materials.rules.map((rule) => {
    const described = describeMeasurementRule(rule, name), instead = alternativesText(rule, settings.materials.rules, items);
    return instead ? { ...described, summary: `${described.summary} ${instead}` } : described;
  });
}

/*
 * The default work order's labor and equipment in plain English (GP-296): the calculations editor shows them beside
 * the materials. Labor is the roofing work schema's items, each sized from the measurements by the schema (config
 * library data); the organization switches each on or off. Equipment is the dumpster sized from the debris item.
 */
const FIELD_WORDS: Record<string, string> = { existing_layers: "the layers being torn off" };
/** A field a standard sizing multiplies by, one at a time: "for each layer torn off". */
const FIELD_EACH: Record<string, string> = { existing_layers: "layer torn off" };
const WORK_UNITS: Record<string, string> = { roofing_square: "squares", ft: "ft", yd3: "cubic yards", ea: "each", job: "once a job" };
/** A labor or equipment formula as a rule, so it is described the way a material line is (no waste, product or package). */
const formulaRule = (entry: Formula, label: string): Rule => ({ key: "formula", enabled: true, label, group: "", terms: entry.terms || [], ...(entry.fixed !== undefined ? { fixed: entry.fixed } : {}), waste: 0, product_id: "", product_type: "", alternatives: [] });
/** The organization's own labor or equipment formula in plain English, with the formula as math, one row per case. */
const MATH_UNITS: Record<string, string> = { squares: "sq", "cubic yards": "yd³", "once a job": "a job" };
function describeFormula(entry: Formula, label: string, unit: string) {
  const math = MATH_UNITS[unit] || unit;
  const base = formulaRule(entry, label);
  const words = (rule: Rule) => { const amount = quantityWords(rule) || "nothing"; return `${amount}${!rule.terms.length || amount.toLowerCase().includes(unit) ? "" : `, in ${unit}`}`; };
  const caseRule = (option: NonNullable<Formula["cases"]>[number]) => formulaRule({ terms: option.terms || entry.terms, fixed: option.terms ? option.fixed : option.fixed ?? entry.fixed }, label);
  const cases = (entry.cases || []).map((option) => ` When ${conditionsText(option.when)}: ${option.skip ? "not listed" : lowerFirst(words(caseRule(option)))}.`).join("");
  return {
    summary: `${words(base).replace(/^./, (letter) => letter.toUpperCase())}.${cases}${cases ? " Otherwise as above." : ""}`,
    formula: [
      ...(entry.cases || []).map((option) => ({ when: `if ${option.when.map(conditionMath).join(" and ")}`, expression: option.skip ? "nothing" : formula(caseRule(option), math) })),
      { when: entry.cases?.length ? "otherwise" : "", expression: formula(base, math) }
    ]
  };
}
/** The work schema's standard sizing of an item as math: "(Eaves + Rakes) ft", "0.4 × Roof squares × layers torn off". */
function schemaFormula(quantity: { fixed?: number; measurements?: string[]; factor?: number; scale?: { field: string; default: number }[] } | undefined, unit: string) {
  if (!quantity) return "";
  if (quantity.fixed !== undefined) return `${number(quantity.fixed)} ${MATH_UNITS[unit] || unit}`;
  const names = (quantity.measurements || []).map((id) => measurementName(id));
  let expression = names.length > 1 ? `(${names.join(" + ")})` : names[0] || "0";
  if (quantity.factor !== undefined && quantity.factor !== 1) expression = `${number(quantity.factor)} × ${expression}`;
  for (const entry of quantity.scale || []) expression += ` × ${FIELD_WORDS[entry.field] || entry.field.replace(/_/g, " ")}`;
  return `${expression} ${MATH_UNITS[unit] || unit}`;
}
/**
 * A labor item in plain English: the organization's own formula when it has one, else how the roofing work schema
 * sizes it (the standard every organization starts with).
 */
export function describeLaborItem(entry: { item: string; enabled: boolean } & Formula) {
  const schema = roofingWork().find((row) => row.item === entry.item), item = workItem(entry.item);
  const unit = WORK_UNITS[item?.unit || ""] || item?.unit || "";
  const label = item?.label || entry.item, parent = schema?.under ? workItem(schema.under)?.label : "";
  const common = { item: entry.item, label, enabled: entry.enabled, unit, description: item?.description || "", standard: !hasFormula(entry), in_schema: !!schema };
  if (hasFormula(entry)) return { ...common, ...describeFormula(entry, label, unit) };
  const quantity = schema?.quantity as { fixed?: number; measurements?: string[]; factor?: number; scale?: { field: string; default: number }[] } | undefined;
  let summary = "";
  if (quantity && "fixed" in quantity && quantity.fixed !== undefined) summary = item?.unit === "job" && quantity.fixed === 1 ? "Once a job" : `${number(quantity.fixed)} ${unit} on every roof`;
  else if (quantity?.measurements?.length) {
    const names = andList(quantity.measurements.map((id) => lowerFirst(measurementName(id))));
    // "0.4 cubic yards per roof square, for each layer torn off (1 if not known)".
    const measured = UNIT_WORDS[definitions().get(quantity.measurements[0]!)?.unit || ""] || "";
    const per = quantity.measurements.length === 1 ? names.replace(/s$/, "") : `${UNIT_NAMES[measured]?.[0] || "unit"} of ${names}`;
    const scale = (quantity.scale || []).map((entry) => `, for each ${FIELD_EACH[entry.field] || (FIELD_WORDS[entry.field] || entry.field.replace(/_/g, " "))} (${number(entry.default)} if not known)`).join("");
    summary = quantity.factor !== undefined && quantity.factor !== 1 ? `${number(quantity.factor)} ${unit} per ${per}${scale}` : `${names}${names.includes(unit) ? "" : `, in ${unit}`}${scale}`;
  } else summary = "Sized by hand";
  return {
    ...common, formula: [{ when: "", expression: schemaFormula(quantity, unit) }].filter((row) => row.expression),
    summary: `${summary.replace(/^./, (letter) => letter.toUpperCase())}.${schema?.optional ? " Only on roofs that have them." : ""}${parent ? ` Part of ${lowerFirst(parent)}.` : ""}`
  };
}
/** The dumpster, and each piece of equipment the organization lists by its own formula. */
export function describeEquipment(equipment: MeasurementDefaults["equipment"]) {
  const sizes = equipment.dumpster.sizes.map((size) => number(size));
  const list = sizes.length > 1 ? `${sizes.slice(0, -1).join(", ")} or ${sizes.at(-1)}` : sizes[0];
  return {
    key: "dumpster", label: equipment.dumpster.label, enabled: equipment.enabled, sizes: equipment.dumpster.sizes,
    summary: `The smallest ${lowerFirst(equipment.dumpster.label)} that holds the tear-off debris (${list} yd), or more than one of the largest when none is big enough.`,
    formula: [{ when: "", expression: `smallest size ≥ Debris disposal yd³ (${sizes.join(", ")} yd)` }],
    items: (equipment.items || []).map((entry) => ({ key: entry.key, label: entry.label, enabled: entry.enabled, unit: entry.unit, ...describeFormula(entry, entry.label, plural(packageWord(entry.unit), 2)) }))
  };
}
/** How work orders read roof squares, in plain English: "Roof squares with the roof's waste, rounded up to a whole square". */
export function describeLaborQuantities(quantities: MeasurementDefaults["labor"]["quantities"]) {
  const waste = quantities.waste === "roof" ? "with the roof's waste (the measurement report's when it has one)" : quantities.waste > 0 ? `with ${number(quantities.waste)}% waste` : "with no waste";
  const step = quantities.rounding === "none" ? "" : quantities.rounding.increment === 1 ? "a whole square" : `the nearest ${number(quantities.rounding.increment)}`;
  const rounding = quantities.rounding === "none" ? "kept exact" : quantities.rounding.direction === "up" ? `rounded up to ${step}` : quantities.rounding.direction === "down" ? `rounded down to ${step}` : `rounded to ${step}`;
  return `Work orders pay roof squares ${waste}, ${rounding}.`;
}
/** The default work order's labor (every roofing work item, listed or not) and equipment, described. */
export function describeWorkOrderDefaults(settings: MeasurementDefaults) {
  const listed = new Map(settings.labor.items.map((entry) => [entry.item, entry]));
  const schema = new Set(roofingWork().map((row) => row.item));
  return {
    labor: { enabled: settings.labor.enabled, items: [
      ...roofingWork().map((row) => { const own = listed.get(row.item); return describeLaborItem({ ...(own || {}), item: row.item, enabled: own?.enabled === true }); }),
      // Work outside the roofing schema the organization lists by its own formula.
      ...settings.labor.items.filter((entry) => !schema.has(entry.item)).map((entry) => describeLaborItem(entry))
    ], quantities: { ...settings.labor.quantities, summary: describeLaborQuantities(settings.labor.quantities) } },
    equipment: describeEquipment(settings.equipment)
  };
}
