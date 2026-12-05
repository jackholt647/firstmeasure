import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { registerAction } from "../publication/actions.js";
import { registerDataProvider } from "../publication/providers.js";
import { backendImplementationDigest } from "../publication/implementation.js";
import type { JsonSchema, PublicationContext } from "../publication/contracts.js";
import { badRequest, forbidden } from "../errors.js";
import { libraryData } from "../../config-library/library.js";
import { patchIdentity, readIdentity } from "../storage.js";
import { publishRealtimeEvent } from "../realtime.js";
import {
  OVERVIEW_COLUMNS, OVERVIEW_LAYOUT_DEFAULT_ID, OVERVIEW_LAYOUT_KIND, OVERVIEW_STAGES, overviewLayoutSchema, overviewTileCatalog,
  type OverviewLayout
} from "./layout.js";
import { overviewLayoutProblems } from "./checks.js";

/**
 * The project Overview's layout on the publication layer (GP-503, docs/architecture/project-overview.md), so the
 * person's agent can read and change what their Overview shows:
 *
 * - `project-overview.layout`: the layout the person sees (their own, else the default), the default, and the tile
 *   kinds it can use. Anyone signed in may read their own; reads never write.
 * - `overview.layout.save`: replaces the person's own layout (checked as the config library checks the default) and
 *   tells their open Overview tabs (realtime topic `overview.layout`), which redraw at once.
 * - `overview.layout.reset`: puts the default back for the person.
 *
 * Both write only the caller's own preferences, so they need no permission; they never change anyone else's layout or
 * the organization's default.
 */
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" }) as JsonSchema;
const saveInput = z.object({ layout: overviewLayoutSchema }).strict();
const resetInput = z.object({}).strict();
const layoutAnswer = z.object({
  layout: overviewLayoutSchema,
  source: z.enum(["person", "default"]),
  default_layout: overviewLayoutSchema,
  columns: z.number(),
  stages: z.array(z.string()),
  tiles: z.array(z.object({ id: z.string(), title: z.string(), description: z.string(), default_stages: z.array(z.string()) }).strict())
}).strict();

const asObject = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const EMPTY: OverviewLayout = { version: 1, tiles: [] };

export function defaultOverviewLayout(): OverviewLayout {
  const entry = libraryData<OverviewLayout>(OVERVIEW_LAYOUT_KIND, OVERVIEW_LAYOUT_DEFAULT_ID);
  return entry && !overviewLayoutProblems(entry).length ? entry : EMPTY;
}

function person(ctx: PublicationContext) {
  if (!ctx.auth?.identityId) throw forbidden("overview_layout_person", "An overview layout belongs to a person; ask as them.");
  return ctx.auth;
}

async function ownLayout(identityId: string): Promise<OverviewLayout | null> {
  const identity = asObject(await readIdentity(identityId).catch(() => null));
  const own = asObject(asObject(asObject(identity.preferences).overview_layouts).project);
  return Object.keys(own).length && !overviewLayoutProblems(own).length ? own as OverviewLayout : null;
}

async function writeOwnLayout(ctx: PublicationContext, layout: OverviewLayout | null) {
  const auth = person(ctx);
  const identity = asObject(await readIdentity(auth.identityId));
  const preferences = asObject(identity.preferences);
  const layouts = { ...asObject(preferences.overview_layouts) };
  if (layout) layouts.project = layout; else delete layouts.project;
  await patchIdentity(auth.identityId, { preferences: { ...preferences, overview_layouts: layouts } });
  const effective = layout || defaultOverviewLayout();
  await publishRealtimeEvent({ organization_id: ctx.organizationId, topic: "overview.layout", user_ids: [auth.userId], payload: { layout: effective, source: layout ? "person" : "default" } });
  return { ok: true, layout: effective, source: layout ? "person" : "default" };
}

let registered = false;
export function registerOverviewPublication() {
  if (registered) return;
  registered = true;
  registerDataProvider({ id: "project-overview", version: "1", apps: ["projects"], exports: {
    layout: {
      description: `The project window's Overview tab as this person sees it: a grid of ${OVERVIEW_COLUMNS} columns of tiles, each { key, tile, w (columns), h (height share 1-4), stages (where it shows: ${OVERVIEW_STAGES.join(", ")}; left out, the tile's default_stages), config }. Rows share the tab's height; a tile hides at stages it does not list. Also the default layout, and the tile kinds (tiles) with what each shows. Change it with overview.layout.save (the whole layout) or put the default back with overview.layout.reset.`,
      schema: json(layoutAnswer), schemaVersion: "1",
      access: { scopes: ["organization", "project"], permissions: [] },
      read: async (ctx) => {
        const auth = person(ctx);
        const own = await ownLayout(auth.identityId);
        const fallback = defaultOverviewLayout();
        return { value: { layout: own || fallback, source: own ? "person" : "default", default_layout: fallback, columns: OVERVIEW_COLUMNS, stages: [...OVERVIEW_STAGES], tiles: overviewTileCatalog() } };
      }
    }
  } });
  registerAction({ id: "overview.layout.save", version: "1", domain: "projects", implementation: backendImplementationDigest(),
    description: `Replace this person's own project Overview layout (read project-overview.layout first and change it): { layout: { version: 1, tiles: [{ key, tile, w (1-${OVERVIEW_COLUMNS} columns), h (1-4), stages?, config? }] } }. Tiles fill rows left to right in order; a wider tile takes more of its row, a higher h more of the height. Use a stat tile for a number from Stats about this project and a widget tile for a platform widget. Their open Overview redraws at once. Changes only this person's view, never anyone else's or the default.`,
    inputSchema: json(saveInput) as Record<string, unknown>, outputSchema: { type: "object", additionalProperties: true },
    effect: "write", idempotency: "required", executionKinds: ["api", "agent"],
    policy: { scopes: ["organization", "project"], permissions: [] },
    validateInput: (value) => {
      const input = saveInput.safeParse(value);
      if (!input.success) throw badRequest("overview_layout_invalid", input.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" "));
      const problems = overviewLayoutProblems(input.data.layout);
      if (problems.length) throw badRequest("overview_layout_invalid", problems.join(" "));
    },
    execute: async (ctx, _target, value) => writeOwnLayout(ctx, saveInput.parse(value).layout) });
  registerAction({ id: "overview.layout.reset", version: "1", domain: "projects", implementation: backendImplementationDigest(),
    description: "Put the default project Overview layout back for this person (drops their own). Their open Overview redraws at once.",
    inputSchema: json(resetInput) as Record<string, unknown>, outputSchema: { type: "object", additionalProperties: true },
    effect: "write", idempotency: "required", executionKinds: ["api", "agent"],
    policy: { scopes: ["organization", "project"], permissions: [] },
    validateInput: (value) => { resetInput.parse(value ?? {}); },
    execute: async (ctx) => writeOwnLayout(ctx, null) });
}
