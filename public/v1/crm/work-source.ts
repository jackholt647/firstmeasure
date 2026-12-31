import type { JsonObject } from "../platform/storage.js";
import { MADE_TODO_SOURCES } from "../work/followups.js";
import { getWorkDatabase, listPlanRecords } from "../work/storage.js";
import { keptByStamp, stampsFrom } from "./kept.js";

// The work the CRM's collections are built from (crm/records.ts), read narrowly: a company's plans and nodes grow with
// every scope ever started, and a row needs a handful of their fields.

const text = (value: unknown) => String(value ?? "").trim();
const parse = (value: unknown) => { try { const v = JSON.parse(text(value) || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v as JsonObject : {}; } catch { return {}; } };

/** Every plan field and metadata key the row builders read. One that starts reading another must add it here. */
const PLAN_COLUMNS = "id,project_id,template_id,title,status,source_type,sales,outcome,outcome_at,outcome_reason,metadata_json,started_at,completed_at,canceled_at,created_at";
const PLAN_METADATA = ["scope_category_ids", "hide_from_boards", "rescission"];

function planFrom(row: JsonObject): JsonObject {
  const { metadata_json, ...plan } = row, metadata = parse(metadata_json), sales = Number(row.sales || 0) === 1;
  return { ...plan, sales, outcome: text(row.outcome) || (sales ? "open" : ""), outcome_at: text(row.outcome_at), outcome_reason: text(row.outcome_reason),
    metadata: Object.fromEntries(PLAN_METADATA.filter(key => Object.hasOwn(metadata, key)).map(key => [key, metadata[key]])) as JsonObject };
}

// `xmin` is the transaction that wrote the row as it is now, so it differs after every write.
const kept = keptByStamp<JsonObject>(async (org, ids) => (await getWorkDatabase()
  .prepare(`SELECT ${PLAN_COLUMNS},xmin::text AS stamp FROM work_plans WHERE organization_id=? AND id IN (${ids.map(() => "?").join(",")})`).all(org, ...ids))
  .map(({ stamp, ...row }) => ({ id: text(row.id), stamp: text(stamp), value: planFrom(row as JsonObject) })));

/** Every plan of the organization, oldest first, with the fields the rows read. */
export async function crmPlans(org: string): Promise<JsonObject[]> {
  if (!getWorkDatabase().isPostgres) return listPlanRecords(org, {});
  const row = await getWorkDatabase().prepare("SELECT string_agg(id || ' ' || xmin::text, E'\\n' ORDER BY created_at ASC) AS stamps FROM work_plans WHERE organization_id=?").get(org);
  return kept(org, stampsFrom(row?.stamps));
}

/** When each plan reached the stage it is in (days in stage, GP-521), keyed `<plan>:<stage>`. */
export async function stageTimes(org: string) {
  const out = new Map<string, string>();
  for (const node of await getWorkDatabase().prepare(`SELECT plan_id,template_node_id,started_at,ready_at FROM work_nodes
    WHERE organization_id=? AND status = 'active' AND terminology_key LIKE '%stage' ORDER BY depth ASC, sort_order ASC, created_at ASC`).all(org)) {
    const at = text(node.started_at || node.ready_at);
    if (at) out.set(`${text(node.plan_id)}:${text(node.template_node_id)}`, at);
  }
  return out;
}

/** When the next to-do of each project is due: one somebody made (a call to make included), never a step of its scope. */
export async function nextTodos(org: string) {
  const out = new Map<string, string>();
  for (const node of await getWorkDatabase().prepare(`SELECT project_id,due_at FROM work_nodes WHERE organization_id=? AND actionable = 1
    AND status NOT IN ('completed','skipped','canceled') AND due_at IS NOT NULL AND due_at <> '' AND project_id IS NOT NULL
    AND plan_id IN (SELECT id FROM work_plans WHERE organization_id=? AND source_type IN (${MADE_TODO_SOURCES.map(() => "?").join(",")}))`).all(org, org, ...MADE_TODO_SOURCES)) {
    const at = text(node.due_at), projectId = text(node.project_id), current = out.get(projectId);
    if (projectId && at && (!current || at < current)) out.set(projectId, at);
  }
  return out;
}

/** How long finished stays in each stage took, in days, over the last year: `<template>:<stage>` -> every stay. */
export async function stageStays(org: string, now = Date.now()) {
  const out = new Map<string, number[]>();
  for (const node of await getWorkDatabase().prepare(`SELECT p.template_id,n.template_node_id,n.started_at,n.ready_at,n.completed_at FROM work_nodes n
    JOIN work_plans p ON p.organization_id=n.organization_id AND p.id=n.plan_id
    WHERE n.organization_id=? AND n.status='completed' AND n.terminology_key LIKE '%stage' AND n.completed_at>=?`).all(org, new Date(now - 365 * 86_400_000).toISOString())) {
    const from = Date.parse(text(node.started_at || node.ready_at)), to = Date.parse(text(node.completed_at));
    if (!text(node.template_id) || !(to >= from)) continue;
    const key = `${text(node.template_id)}:${text(node.template_node_id)}`, stays = out.get(key), days = (to - from) / 86_400_000;
    if (stays) stays.push(days); else out.set(key, [days]);
  }
  return out;
}
