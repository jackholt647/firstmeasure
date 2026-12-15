import type { JsonObject } from "../platform/storage.js";
import { getWorkDatabase, nodeFromRow, planFromRow } from "../work/storage.js";

// Lost leads for the CRM overview's Lost lane (docs/architecture/crm-overview.md, "Lost lane"). A loss is the
// `opportunity.lost` work event `setOpportunityOutcome` emits for each sales plan it closes; nothing is stored for the
// lane. Which stage a lead was lost from is the plan's stage when the loss canceled it: a manual stage override on
// the plan, else the stage node the loss canceled while it was active (else ready), read from the node's transition
// history, else the last stage it completed. With none of those it is `null`, "stage unknown".

export const LOST_WINDOW_DAYS = 30;
const DAY = 86_400_000;
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const parse = (value: unknown) => { try { return object(JSON.parse(text(value) || "{}")); } catch { return {}; } };

export type LostRecord = {
  plan_id: string; project_id: string; template_id: string;
  /** The template's stage node id (bare, not `<template>:<stage>`), or null when it cannot be told. */
  stage_id: string | null;
  /** Empty when no reason was recorded (the default "lost" is not a reason). */
  reason: string;
  value_cents: number; at: string;
};

/** The stage a lost plan was in, from its stage nodes as the loss left them. */
export function lostStage(plan: JsonObject, nodes: JsonObject[]): string | null {
  const manual = text(object(object(plan.metadata).manual_stage_override).stage_id);
  if (manual) return manual;
  const stages = nodes.filter(node => text(node.terminology_key).endsWith("stage"));
  const canceledFrom = (node: JsonObject) => {
    if (text(node.status) !== "canceled") return "";
    const history = list(object(node.metadata).history).map(object);
    return text([...history].reverse().find(entry => text(entry.to) === "canceled")?.from);
  };
  const at = stages.find(node => canceledFrom(node) === "active") || stages.find(node => canceledFrom(node) === "ready")
    || [...stages].reverse().find(node => ["completed", "skipped"].includes(text(node.status)));
  return at ? text(at.template_node_id) || null : null;
}

/**
 * Sales plans marked lost in the last `days` days, one record per plan, for projects `valueOf` knows (the viewer's
 * visible opportunity rows: branch and department access). Reads the window's `opportunity.lost` events, then the lost
 * plans and their nodes in one read each.
 */
export async function recentLosses(orgId: string, valueOf: Map<string, number>, options: { days?: number; now?: number } = {}): Promise<LostRecord[]> {
  const since = new Date((options.now ?? Date.now()) - (options.days ?? LOST_WINDOW_DAYS) * DAY).toISOString();
  const events = await getWorkDatabase().prepare(`SELECT project_id,plan_id,payload_json,created_at FROM work_events
    WHERE organization_id=? AND type='opportunity.lost' AND created_at>=? AND plan_id IS NOT NULL AND plan_id<>'' ORDER BY created_at`).all(orgId, since) as JsonObject[];
  const latest = new Map<string, JsonObject>();
  for (const event of events) if (valueOf.has(text(event.project_id))) latest.set(text(event.plan_id), event);
  // The lost plans and their stage nodes, each in one read (in chunks, to bound the statement).
  const ids = [...latest.keys()];
  const plans = new Map<string, JsonObject>(), nodesByPlan = new Map<string, JsonObject[]>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500), marks = chunk.map(() => "?").join(",");
    for (const row of await getWorkDatabase().prepare(`SELECT * FROM work_plans WHERE organization_id=? AND id IN (${marks})`).all(orgId, ...chunk)) {
      const plan = planFromRow(row); plans.set(text(plan.id), plan);
    }
    for (const row of await getWorkDatabase().prepare(`SELECT * FROM work_nodes WHERE organization_id=? AND plan_id IN (${marks}) ORDER BY depth ASC, sort_order ASC, created_at ASC`).all(orgId, ...chunk)) {
      const node = nodeFromRow(row); nodesByPlan.set(text(node.plan_id), [...(nodesByPlan.get(text(node.plan_id)) || []), node]);
    }
  }
  const records = [...latest.values()].map((event): LostRecord | null => {
    const plan = plans.get(text(event.plan_id));
    if (!plan || plan.sales !== true || text(plan.outcome) !== "lost" || !text(plan.template_id)) return null;
    const reason = text(parse(event.payload_json).reason || plan.outcome_reason);
    return {
      plan_id: text(plan.id), project_id: text(event.project_id), template_id: text(plan.template_id),
      stage_id: lostStage(plan, nodesByPlan.get(text(plan.id)) || []),
      reason: reason === "lost" ? "" : reason, value_cents: valueOf.get(text(event.project_id)) || 0, at: text(event.created_at)
    };
  });
  return records.filter((record): record is LostRecord => !!record);
}

export type WonRecord = { plan_id: string; project_id: string; template_id: string; value_cents: number; at: string };

/**
 * Sales plans won in the last `days` days and still won, one record per plan, for projects `valueOf` knows: the
 * overview's Won outcome. Reads the window's `opportunity.won` events, then the plans in one read.
 */
export async function recentWins(orgId: string, valueOf: Map<string, number>, options: { days?: number; now?: number } = {}): Promise<WonRecord[]> {
  const since = new Date((options.now ?? Date.now()) - (options.days ?? LOST_WINDOW_DAYS) * DAY).toISOString();
  const events = await getWorkDatabase().prepare(`SELECT project_id,plan_id,created_at FROM work_events
    WHERE organization_id=? AND type='opportunity.won' AND created_at>=? AND plan_id IS NOT NULL AND plan_id<>'' ORDER BY created_at`).all(orgId, since) as JsonObject[];
  const latest = new Map<string, JsonObject>();
  for (const event of events) if (valueOf.has(text(event.project_id))) latest.set(text(event.plan_id), event);
  const ids = [...latest.keys()], plans = new Map<string, JsonObject>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500), marks = chunk.map(() => "?").join(",");
    for (const row of await getWorkDatabase().prepare(`SELECT * FROM work_plans WHERE organization_id=? AND id IN (${marks})`).all(orgId, ...chunk)) {
      const plan = planFromRow(row); plans.set(text(plan.id), plan);
    }
  }
  return [...latest.values()].flatMap((event): WonRecord[] => {
    const plan = plans.get(text(event.plan_id));
    if (!plan || plan.sales !== true || text(plan.outcome) !== "won" || !text(plan.template_id)) return [];
    return [{ plan_id: text(plan.id), project_id: text(event.project_id), template_id: text(plan.template_id), value_cents: valueOf.get(text(event.project_id)) || 0, at: text(event.created_at) }];
  });
}
