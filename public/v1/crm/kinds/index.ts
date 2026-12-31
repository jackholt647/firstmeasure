import { can, hasAppAccess, type PlatformAuthContext } from "../../platform/auth.js";
import type { ViewKind } from "./contracts.js";
import { CORE_KINDS } from "./core.js";
import { PEOPLE_KIND } from "./people.js";
import { MONEY_KIND } from "./money.js";
import { DOCUMENTS_KIND } from "./documents.js";
import { photosKind } from "./photos.js";
import { activityKind } from "./activity.js";
import { scheduleKind } from "./schedule.js";
import { teamKind } from "./team.js";

// Every kind of view, declared once each (docs/architecture/crm.md, "Kinds"). To add one: its own file here and its name
// in KINDS. A declaration loads nothing heavy; what reads its rows is imported when a view of it is read.

const KINDS: ViewKind[] = [...CORE_KINDS, scheduleKind, PEOPLE_KIND, MONEY_KIND, DOCUMENTS_KIND, photosKind, activityKind, teamKind];

/** The layouts the CRM draws itself; a kind can bring more of its own (`own_layouts`). */
export const SHARED_LAYOUTS = ["list", "board", "calendar", "overview", "map", "tiles", "pipeline", "assistant"];

const byId = new Map<string, ViewKind>();
for (const kind of [...KINDS].sort((a, b) => a.order - b.order)) {
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(kind.id)) throw new Error(`View kind ${kind.id} has an invalid name.`);
  if (byId.has(kind.id)) throw new Error(`View kind ${kind.id} is declared twice.`);
  const known = new Set([...SHARED_LAYOUTS, ...(kind.own_layouts || []).map(layout => layout.id)]);
  for (const layout of [...kind.layouts, ...kind.usual_layouts]) if (!known.has(layout)) throw new Error(`View kind ${kind.id} names a layout nobody draws: ${layout}.`);
  if (!kind.usual_layouts.length || kind.usual_layouts.some(layout => !kind.layouts.includes(layout))) throw new Error(`View kind ${kind.id} offers a layout it does not have.`);
  if (!kind.rowless && !kind.rows === !kind.page) throw new Error(`View kind ${kind.id} needs either rows or its own page.`);
  if (kind.own_layouts?.length && !kind.client) throw new Error(`View kind ${kind.id} draws a layout itself, so it must name its browser file.`);
  if (kind.page && !kind.fields) throw new Error(`View kind ${kind.id} pages by itself, so it must say its fields.`);
  byId.set(kind.id, kind);
}

export const viewKinds = () => [...byId.values()];
export const viewKindIds = () => [...byId.keys()];
export const viewKind = (id: unknown): ViewKind | null => byId.get(String(id ?? "").trim()) || null;

/** Whether this person may have views of a kind: its feature is on and it is offered to them. One that no longer exists is offered to no one. */
export async function kindOffered(ctx: PlatformAuthContext, id: unknown) {
  const kind = viewKind(id);
  if (!kind || !await can(ctx, kind.home?.capability || "crm.views").catch(() => false)) return false;
  return await Promise.resolve(kind.offered(ctx)).catch(() => false) === true;
}
/** The apps views are opened in: the CRM's own tab, and each app a kind names as its home. Written out so the access gate of the view routes can be read. */
export const VIEW_APPS = ["portal.crm", "portal.photos_feed", "portal.scheduling"];
for (const kind of viewKinds()) if (kind.home && !VIEW_APPS.includes(kind.home.app)) throw new Error(`View kind ${kind.id} is opened in ${kind.home.app}: add that app to VIEW_APPS.`);
/** Whether this person has an app a view of this kind is opened in. */
export const kindInReach = (ctx: PlatformAuthContext, id: unknown) => hasAppAccess(ctx, ["portal.crm", ...(viewKind(id)?.home ? [viewKind(id)!.home!.app] : [])]);
/** The kinds this person may have views of. */
export async function offeredKinds(ctx: PlatformAuthContext) {
  const offered = await Promise.all(viewKinds().map(kind => kindOffered(ctx, kind.id)));
  return viewKinds().filter((_, index) => offered[index]);
}

/** A kind as the browser gets it (GET …/meta): everything it needs to draw, filter and open one. */
export function describeKind(kind: ViewKind) {
  return {
    id: kind.id, label: kind.many.label, term: kind.many.term || "", one: kind.one, counted: kind.counted || null, icon: kind.icon,
    layouts: kind.layouts, usual_layouts: kind.usual_layouts, own_layouts: kind.own_layouts || [], app: kind.home?.app || "portal.crm",
    group_by: kind.group_by, quick: kind.quick || [], card: kind.card || null, start: kind.start || null, row_keys: kind.row_keys || null,
    rowless: kind.rowless === true, paged: !!kind.page, movable: kind.movable || "", opens: kind.opens, subject: kind.subject || "", client: kind.client || ""
  };
}
