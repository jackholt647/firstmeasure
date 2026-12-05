import { z } from "zod";
import { validateMetricSpec } from "../../stats/metrics.js";
import { widgetDefinition } from "../widgets/catalog.js";
import { STAT_FORMATS, STAT_VISUALS, overviewLayoutSchema } from "./layout.js";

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

const MAX_LAYOUT_BYTES = 24_000;

/** Everything wrong with a layout, in words an agent can act on; empty when it can be saved. */
export function overviewLayoutProblems(value: unknown): string[] {
  const parsed = overviewLayoutSchema.safeParse(value);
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
    } else if (tile.config && Object.keys(tile.config).length) {
      problems.push(`${label}: a ${tile.tile} tile takes no config.`);
    }
  }
  return problems;
}

