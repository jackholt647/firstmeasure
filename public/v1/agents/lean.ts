/**
 * What a language model is handed of a published answer (docs/architecture/global-assistant.md "Lean answers"). A page and
 * the API get every field; a model gets the same facts without the record keeping, so a pay run of thirty people fits in
 * one answer instead of being cut off, and each step is quicker. Only names listed here are left out, and empty text.
 */
import type { JsonObject } from "./util.js";

const RULES: Array<{ ids: RegExp; omit: string[] }> = [
  { ids: /^payroll\./, omit: ["organization_id", "schema_version", "source_event_id", "source_trigger_id", "schedule_snapshot", "recognition_basis", "subgroup", "created_at", "updated_at", "voided_at", "client_path", "request", "definition_rule_id", "entered_by", "email"] },
  // Who is in a run and what each is paid; the earnings behind them are payroll.batch, one run at a time.
  { ids: /^payroll\.(upcoming|dashboard|batch\.(create|action|item\.update))(\.read)?$/, omit: ["entries"] },
  { ids: /^payroll\.batch(\.read)?$/, omit: ["pay_schedule", "version", "completed_at", "earned_at", "applied_cents"] },
  // A shift says all of its record in fields of its own.
  { ids: /^payroll\.(timesheets(\.list|\.me)?|my_timesheets|timesheet\.\w+)$/, omit: ["metadata", "events", "latitude", "longitude", "accuracy_meters"] }
];

export function leanForModel<T>(id: string, value: T): T {
  const rules = RULES.filter((rule) => rule.ids.test(id));
  if (!rules.length) return value;
  const omit = new Set(rules.flatMap((rule) => rule.omit));
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const out: JsonObject = {};
    for (const [key, entry] of Object.entries(node)) if (!omit.has(key) && entry !== "" && entry !== undefined) out[key] = walk(entry);
    return out;
  };
  return walk(value) as T;
}
