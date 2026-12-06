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

/**
 * The crew job view (docs/architecture/project-overview.md "The crew job view"): the same layout shape on a second
 * surface, the job window a crew member opens on their phone (the crew Visit tab). Tiles stack in one column on a phone
 * and two on a wider screen, so `w` is 1 or 2 and the height is the tile's own (`h`, if given, is ignored). Stages are
 * the visit's: scheduled, on the way, on site, completed. A crew job layout is keyed by board (scope template id), with
 * `default` for any job; see crew-job.ts for who may change which and how one is chosen.
 */
export const OVERVIEW_SURFACES = ["project", "crew_job"] as const;
export type OverviewSurface = typeof OVERVIEW_SURFACES[number];
export const CREW_JOB_LAYOUT_KIND = "crew_job_layout";
export const CREW_JOB_DEFAULT_KEY = "default";
export const CREW_JOB_STAGES = ["scheduled", "en_route", "on_site", "completed"] as const;
export type CrewJobStage = typeof CREW_JOB_STAGES[number];
export const CREW_JOB_COLUMNS = 2;
export const CREW_JOB_ACTION_BUTTONS = ["directions", "call", "text", "time", "complete"] as const;

type CrewTileKind = { title: string; description: string; stages: readonly CrewJobStage[] };
const ALL_CREW_STAGES = CREW_JOB_STAGES;
/** The kinds of tile the crew job view can draw. Their renderers live in apps/crew/job-layout.js. */
export const CREW_JOB_TILE_KINDS: Record<string, CrewTileKind> = {
  job_header: { title: "Job header", stages: ALL_CREW_STAGES, description: "The street (a tap opens the phone's maps app), the customer's phone (call or text), the visit's time or window and its status. The customer's name is in the window title." },
  actions: { title: "Action bar", stages: ALL_CREW_STAGES, description: `Buttons for the job, each only when it applies: time (I've arrived, which records the arrival and can clock the person in; then time on this job), complete the visit, and optionally directions, call and text. config: { buttons (which, in order; any of ${CREW_JOB_ACTION_BUTTONS.join(", ")}; left out, time and complete) }. Last in a layout, it sits at the bottom of the screen.` },
  arrival: { title: "Arrival", stages: ["scheduled", "en_route"], description: "The arrival window (or time) and the estimated arrival: the drive from where the person is (live location when tracking is on, else the stop before), flagged when it falls outside the window." },
  visit: { title: "Visit steps", stages: ALL_CREW_STAGES, description: "The board's visit workflow: on my way, arrived, the work, payment, sign-off and outcomes, one step at a time. Large: it does not fit one phone screen with much else." },
  pinned: { title: "Pinned", stages: ALL_CREW_STAGES, description: "Notes the office pinned for the crew on this project (project notes pinned by someone who manages projects): the text, who wrote it and when, a long one cut to three lines with Show all. The other notes stay in the Notes tray." },
  todos: { title: "To-dos", stages: ALL_CREW_STAGES, description: "The person's open to-dos on this job, such as a board's on-the-job to-dos; the most relevant tile, so first." },
  checklists: { title: "Checklists", stages: ALL_CREW_STAGES, description: "The job's checklists, one per slide swiped sideways (name, progress, Open for the full Checklists tab at that list), plain items ticked in place. It takes the screen's spare height and its items scroll inside it, so it suits the middle of a layout." },
  materials: { title: "Materials", stages: ALL_CREW_STAGES, description: "The job's material lists and their delivery status." },
  photos: { title: "Photos", stages: ALL_CREW_STAGES, description: "The job's newest photos and a button to add more." },
  widget: { title: "Widget", stages: ALL_CREW_STAGES, description: "A platform widget that can show on a project (platform_widgets lists them, surface \"project\"), such as the 3D roof, measurements or a material list. config: { id, version, config (the widget's own configuration) }." }
};
/** Kinds that were taken out: a stored layout that still names one draws the rest of its tiles (crew-job.ts drops these when reading). */
export const RETIRED_CREW_JOB_TILES: readonly string[] = ["notes"];
export const CREW_JOB_TILE_IDS = Object.keys(CREW_JOB_TILE_KINDS) as [string, ...string[]];
export const CREW_JOB_TILE_LIMIT = 16;

export const crewJobTileSchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
  tile: z.enum(CREW_JOB_TILE_IDS),
  /** Columns it spans (of 2; a phone shows one column, so every tile is full width there). */
  w: z.number().int().min(1).max(CREW_JOB_COLUMNS),
  h: z.number().int().min(1).max(4).optional(),
  stages: z.array(z.enum(CREW_JOB_STAGES)).min(1).max(CREW_JOB_STAGES.length).optional(),
  config: z.record(z.unknown()).optional()
}).strict();
export const crewJobLayoutSchema = z.object({
  version: z.literal(1),
  tiles: z.array(crewJobTileSchema).max(CREW_JOB_TILE_LIMIT)
}).strict();
export type CrewJobTile = z.infer<typeof crewJobTileSchema>;
export type CrewJobLayout = z.infer<typeof crewJobLayoutSchema>;
/** A board's key: a scope template id, or `default` for any job. */
export const CREW_JOB_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,79}$/;

export function crewJobTileCatalog() {
  return Object.entries(CREW_JOB_TILE_KINDS).map(([id, kind]) => ({ id, title: kind.title, description: kind.description, default_stages: [...kind.stages] }));
}
