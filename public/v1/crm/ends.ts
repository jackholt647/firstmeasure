import type { JsonObject } from "../platform/storage.js";
import { movementRules, ruleFromStages, templateStageOrder } from "../work/movement-rules.js";
import { LOST_WINDOW_DAYS, recentLosses } from "./lost.js";
import type { CollectionResult, CrmRow } from "./records.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { rowMatcher, type PageEnds, type ViewDefinition } from "./views.js";

// The ends of a leads view grouped by stage (docs/architecture/crm.md, "Lost and Cancelled on a leads board"). Lost and
// Cancelled are not stages: a lead keeps the last stage it was in and gets an outcome. A board and a list draw them as
// groups after the stages, the way the overview draws its outcome boards.
//
// A view that lists lost leads itself shows the ones it lists. Any other view shows the leads lost in the last
// LOST_WINDOW_DAYS that it would still list had they not been lost: its filter is asked about the lead as it was, open.
// Whether a loss is a cancellation is the pipeline map's rule (crm/map.ts scopeOutcomes): it left a stage a movement
// rule lets a lead be cancelled from, or it carries the cancellation window's reason.

export const LOST_END = "end:lost", CANCELLED_END = "end:cancelled";
const DAY = 86_400_000;
const text = (value: unknown) => String(value ?? "").trim();

/** The stages each template's rules let a lead reach an end from, as row stage ids; a rule of its own per kind. */
function endRules(templates: JsonObject[]) {
  const from = { lost: new Map<string, string[]>(), cancelled: new Map<string, string[]>() };
  for (const template of templates) {
    const id = text(template.id), stages = templateStageOrder(template.definition);
    for (const rule of movementRules(template.definition)) {
      if (!rule.enabled || (rule.to.kind !== "lost" && rule.to.kind !== "cancelled")) continue;
      const own = from[rule.to.kind], ids = ruleFromStages(rule, stages).map(stage => `${id}:${stage}`);
      if (ids.length) own.set(id, [...new Set([...(own.get(id) || []), ...ids])]);
    }
  }
  return from;
}

/** The lead as it was before it was lost, for the view's filter. */
function asOpen(row: CrmRow): CrmRow {
  const neverStarted = !text(row.stage_id) && !text(row.scope_template_id);
  return { ...row, state: neverStarted ? "new_lead" : "open", new_lead: neverStarted, lost_at: "", lost_reason: "", open_opportunities: neverStarted ? 0 : 1 };
}

export async function leadEnds(orgId: string, result: CollectionResult, matched: CrmRow[], definition: ViewDefinition, ctx: PlatformAuthContext | null): Promise<PageEnds | null> {
  if (definition.group_by !== "stage_id") return null;
  const isLost = (row: CrmRow) => text(row.state) === "lost";
  const listed = matched.filter(isLost), windowed = !listed.length;
  const since = Date.now() - LOST_WINDOW_DAYS * DAY;
  const keeps = rowMatcher(result, definition, ctx);
  const lost = windowed ? result.rows.filter(row => isLost(row) && Date.parse(result.lostOn?.get(row.id) || "") >= since && keeps(asOpen(row))) : listed;
  // A view of leads that are over some other way (won ones) has no use for a Lost column.
  if (!lost.length && matched.length && !matched.some(row => ["open", "new_lead"].includes(text(row.state)))) return null;
  const { listScopeTemplates } = await import("../scopes/storage.js");
  const { isSalesTemplate } = await import("../scopes/categories.js");
  const { CANCELLED_IN_WINDOW_REASON } = await import("./rescission.js");
  const drawn = new Set([...matched, ...lost].map(row => text(row.scope_template_id)).filter(Boolean));
  const templates = (await listScopeTemplates(orgId, "default", { include_disabled: true }).catch(() => [] as JsonObject[]))
    .filter(template => drawn.has(text(template.id)) && isSalesTemplate(template.definition));
  const rules = endRules(templates);
  const cancelled = new Set<string>();
  if (rules.cancelled.size && lost.length) {
    // The stage each loss left, as the map reads it.
    const losses = await recentLosses(orgId, new Map(lost.map(row => [text(row.project_id), 0])));
    const left = new Map(losses.map(loss => [loss.plan_id, `${loss.template_id}:${loss.stage_id || ""}`]));
    for (const row of lost) {
      const from = rules.cancelled.get(text(row.scope_template_id)); if (!from) continue;
      if (from.includes(left.get(text(row.plan_id)) || text(row.stage_id)) || text(row.lost_reason) === CANCELLED_IN_WINDOW_REASON) cancelled.add(row.id);
    }
  }
  const ids = new Set(lost.map(row => row.id));
  const window = windowed ? { window_days: LOST_WINDOW_DAYS } : {};
  const from = (kind: "lost" | "cancelled") => [...rules[kind].values()].flat();
  return {
    of: row => !ids.has(row.id) ? "" : cancelled.has(row.id) ? CANCELLED_END : LOST_END,
    groups: [
      ...(rules.cancelled.size ? [{ value: CANCELLED_END, label: "Cancelled", color: "#f79009", icon: "fa-ban", end: "cancelled" as const, from: from("cancelled"), ...window }] : []),
      // A sales pipeline can always lose a lead, so its board always has somewhere to put one.
      ...(templates.length || lost.length > cancelled.size ? [{ value: LOST_END, label: "Lost", color: "#d92d20", icon: "fa-circle-xmark", end: "lost" as const, from: from("lost"), ...window }] : [])
    ],
    extra: windowed ? lost : []
  };
}
