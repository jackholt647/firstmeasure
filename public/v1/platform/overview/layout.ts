import { z } from "zod";

/**
 * The project overview's layout (GP-503, docs/architecture/project-overview.md): which tiles the Overview tab shows,
 * how wide and how tall, and at which of the project's stages. A layout is data. The default is the config library
 * entry `project_overview_layout/default`; a person's own layout is `overview_layouts.project` in their preferences,
 * written by `overview.layout.save` (the person, or their agent acting for them). Tiles are drawn by the Overview's
 * browser code; a layout names tile kinds and never carries markup or script. This module imports nothing of the
 * platform (Stats reaches it again through the publication bootstrap); the checks that need Stats and the widget
 * catalog are in checks.ts.
 */
export const OVERVIEW_LAYOUT_KIND = "project_overview_layout";
export const OVERVIEW_LAYOUT_DEFAULT_ID = "default";
export const OVERVIEW_STAGES = ["lead", "sold", "work", "done", "lost"] as const;
export type OverviewStage = typeof OVERVIEW_STAGES[number];
/** The tab is a grid of this many columns; a tile's `w` is how many it spans. */
export const OVERVIEW_COLUMNS = 4;
export const OVERVIEW_TILE_LIMIT = 16;

type TileKind = { title: string; description: string; stages: readonly OverviewStage[] };
/** The kinds of tile the Overview can draw. Their renderers live in apps/project-overview/app.js. */
export const OVERVIEW_TILE_KINDS: Record<string, TileKind> = {
  schedule: { title: "Schedule", stages: ["lead", "sold", "work"], description: "A calendar page: before the sale the next (or last) appointment, after it the next day of work. Tapping books one when there is none." },
  proposal: { title: "Proposal", stages: ["lead", "sold"], description: "The document that tells the sale's story (signed, waiting for a signature, or a draft) with its status; with none, starts a proposal." },
  money: { title: "Money", stages: ["sold", "work", "done"], description: "A ring of what was collected of the contract total, and what is left to collect." },
  materials: { title: "Materials", stages: ["sold", "work"], description: "A ring of the material lists ordered (before work) or delivered (once work starts)." },
  checklists: { title: "Checklists", stages: ["work", "done"], description: "A ring of the project's checklist items done." },
  photos: { title: "Photos", stages: ["lead", "sold", "work", "done", "lost"], description: "The project's photos as a mosaic, newest largest; with none yet, a place to add them. Takes the room it is given and is the first to shrink on a short screen." },
  stat: { title: "Stat", stages: ["lead", "sold", "work", "done"], description: "One number from Stats for this project only. config: { label, metric (a Stats metric spec, as get_stats_schema describes; this project is added as a filter, so do not filter by project), visual: \"number\" | \"ring\", goal (for a ring: the value that fills it), format: \"number\" | \"currency\" | \"percent\" | \"duration\", unit (a short word after the number) }." },
  widget: { title: "Widget", stages: ["lead", "sold", "work", "done", "lost"], description: "A platform widget that can show on a project (platform_widgets lists them, surface \"project\"), such as the 3D roof, measurements or a material list. config: { id, version, config (the widget's own configuration) }." }
};
export const OVERVIEW_TILE_IDS = Object.keys(OVERVIEW_TILE_KINDS) as [string, ...string[]];

export const STAT_VISUALS = ["number", "ring"] as const;
export const STAT_FORMATS = ["number", "currency", "percent", "duration"] as const;

export const overviewTileSchema = z.object({
  /** Unique in the layout; how a refresh keeps the tile in place. */
  key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
  tile: z.enum(OVERVIEW_TILE_IDS),
  /** Columns it spans (of 4). */
  w: z.number().int().min(1).max(OVERVIEW_COLUMNS),
  /** Its share of the height, against the other rows (1 to 4). */
  h: z.number().int().min(1).max(4),
  /** The stages it shows at; left out, the tile kind's own. */
  stages: z.array(z.enum(OVERVIEW_STAGES)).min(1).max(OVERVIEW_STAGES.length).optional(),
  config: z.record(z.unknown()).optional()
}).strict();
export const overviewLayoutSchema = z.object({
  version: z.literal(1),
  tiles: z.array(overviewTileSchema).max(OVERVIEW_TILE_LIMIT)
}).strict();
export type OverviewTile = z.infer<typeof overviewTileSchema>;
export type OverviewLayout = z.infer<typeof overviewLayoutSchema>;

/** The tile kinds as the agent reads them. */
export function overviewTileCatalog() {
  return Object.entries(OVERVIEW_TILE_KINDS).map(([id, kind]) => ({ id, title: kind.title, description: kind.description, default_stages: [...kind.stages] }));
}
