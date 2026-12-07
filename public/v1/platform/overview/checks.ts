import { z } from "zod";
import { validateMetricSpec } from "../../stats/metrics.js";
import { widgetDefinition } from "../widgets/catalog.js";
import { validateConditions } from "../../work/conditions.js";
import { CREW_JOB_ACTION_BUTTONS, CREW_JOB_CONDITION_FIELDS, STAT_FORMATS, STAT_VISUALS, crewJobLayoutSchema, crewJobVariantsSchema, overviewLayoutSchema, type OverviewSurface } from "./layout.js";

/** The checks on an overview layout (GP-503) that need Stats and the widget catalog (layout.ts stays import-free). */
const statConfigSchema = z.object({
  label: z.string().trim().min(1).max(40),
  metric: z.record(z.unknown()),
  visual: z.enum(STAT_VISUALS).optional(),
  goal: z.number().finite().optional(),
  format: z.enum(STAT_FORMATS).optional(),
  unit: z.string().trim().max(24).optional()
}).strict();
const widgetConfigSchema = z.object({
  id: z.string().trim().min(1).max(120),
  version: z.string().trim().min(1).max(20).optional(),
  config: z.record(z.unknown()).optional()
}).strict();

const actionsConfigSchema = z.object({
  buttons: z.array(z.enum(CREW_JOB_ACTION_BUTTONS)).min(1).max(CREW_JOB_ACTION_BUTTONS.length).optional()
}).strict();

const MAX_LAYOUT_BYTES = 24_000;

/** Everything wrong with a layout for a surface (the project Overview or the crew job view), in words an agent can act on; empty when it can be saved. */
export function overviewLayoutProblems(value: unknown, surface: OverviewSurface = "project"): string[] {
  const parsed = (surface === "crew_job" ? crewJobLayoutSchema : overviewLayoutSchema).safeParse(value);
  if (!parsed.success) return parsed.error.issues.map((issue) => `${issue.path.join(".") || "layout"}: ${issue.message}`);
  const problems: string[] = [];
  if (JSON.stringify(parsed.data).length > MAX_LAYOUT_BYTES) problems.push(`The layout is larger than ${MAX_LAYOUT_BYTES} bytes.`);
  const keys = new Set<string>();
  for (const tile of parsed.data.tiles) {
    const label = `tile ${tile.key}`;
    if (keys.has(tile.key)) problems.push(`${label}: another tile has the same key.`);
    keys.add(tile.key);
    if (tile.tile === "stat") {
      const config = statConfigSchema.safeParse(tile.config ?? {});
      if (!config.success) problems.push(...config.error.issues.map((issue) => `${label}: config.${issue.path.join(".")} ${issue.message}`));
      else {
        try { validateMetricSpec(config.data.metric); }
        catch (error) { problems.push(`${label}: metric: ${String((error as { message?: string })?.message || error)}`); }
      }
    } else if (tile.tile === "widget") {
      const config = widgetConfigSchema.safeParse(tile.config ?? {});
      if (!config.success) problems.push(...config.error.issues.map((issue) => `${label}: config.${issue.path.join(".")} ${issue.message}`));
      else {
        let surfaces: string[] = [];
        try { surfaces = widgetDefinition(config.data.id, config.data.version || "1").surfaces || []; }
        catch { problems.push(`${label}: ${config.data.id} version ${config.data.version || "1"} is not a platform widget.`); continue; }
        if (!surfaces.includes("project")) problems.push(`${label}: ${config.data.id} does not show on a project.`);
      }
    } else if (tile.tile === "actions" && surface === "crew_job") {
      const config = actionsConfigSchema.safeParse(tile.config ?? {});
      if (!config.success) problems.push(...config.error.issues.map((issue) => `${label}: config.${issue.path.join(".")} ${issue.message}`));
      else if (config.data.buttons && new Set(config.data.buttons).size !== config.data.buttons.length) problems.push(`${label}: config.buttons names a button twice.`);
    } else if (tile.config && Object.keys(tile.config).length) {
      problems.push(`${label}: a ${tile.tile} tile takes no config.`);
    }
  }
  return problems;
}


/** True when what is stored at a crew job key is a list of variants rather than one layout. */
export function isCrewJobVariants(value: unknown): boolean {
  return !!value && typeof value === "object" && Array.isArray((value as { variants?: unknown }).variants);
}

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

/**
 * Everything wrong with what is stored at a crew job key: one layout (overviewLayoutProblems), or variants, each a
 * layout with an optional `when` that reads only CREW_JOB_CONDITION_FIELDS. A variant after one with no `when` would
 * never be chosen, so it is refused.
 */
export function crewJobValueProblems(value: unknown): string[] {
  if (!isCrewJobVariants(value)) return overviewLayoutProblems(value, "crew_job");
  const parsed = crewJobVariantsSchema.safeParse(value);
  if (!parsed.success) return parsed.error.issues.map((issue) => `${issue.path.join(".") || "layout"}: ${issue.message}`);
  const problems: string[] = [];
  const ids = new Set<string>();
  let fallback = "";
  for (const variant of parsed.data.variants) {
    const label = `variant ${variant.id}`;
    if (ids.has(variant.id)) problems.push(`${label}: another variant has the same id.`);
    ids.add(variant.id);
    if (fallback) problems.push(`${label}: it comes after ${fallback}, which has no when and is chosen for anyone, so it would never show. Put it before ${fallback}.`);
    if (variant.when && Object.keys(variant.when).length) {
      problems.push(...validateConditions(variant.when, `${label}.when`));
      for (const field of conditionFields(variant.when)) {
        if (!(CREW_JOB_CONDITION_FIELDS as readonly string[]).includes(field)) problems.push(`${label}.when: ${field} cannot be read here; use ${CREW_JOB_CONDITION_FIELDS.join(", ")}.`);
      }
    } else fallback = variant.id;
    problems.push(...overviewLayoutProblems(variant.layout, "crew_job").map((problem) => `${label}: ${problem}`));
  }
  if (JSON.stringify(parsed.data).length > MAX_LAYOUT_BYTES * 4) problems.push(`The variants are larger than ${MAX_LAYOUT_BYTES * 4} bytes.`);
  return problems;
}
