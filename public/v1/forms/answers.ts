import type { JsonObject } from "../platform/storage.js";
import { conditionsMatch, type FormDefinition, type FormItem } from "./contracts.js";
import { normalizeFormAnswer } from "./answer-rules.js";

export { normalizeFormAnswer };
const normalize = normalizeFormAnswer;

export type AnswerIssue = { item_id: string; param: string; message: string };

const str = (value: unknown, max = 4000) => String(value ?? "").trim().slice(0, max);
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

function requiredMessage(item: FormItem) {
  if (item.kind === "consent") return "Please check this box to continue.";
  if (item.kind === "appointment") return "Choose an appointment time.";
  if (item.kind === "select" || item.kind === "multi_select") return "Choose an option.";
  return "This field is required.";
}

/**
 * Validates raw answers against the definition in step order, applying the
 * same visibility rules as the embed. Answers to hidden blocks are dropped.
 * `provided` seeds server-owned values (measurements) that conditions may read.
 */
export function collectAnswers(definition: FormDefinition, raw: unknown, provided: JsonObject = {}) {
  const input = obj(raw);
  const answers: JsonObject = { ...provided };
  const issues: AnswerIssue[] = [];
  for (const step of definition.steps) {
    if (!conditionsMatch(step.visible_when, answers)) continue;
    for (const item of step.items) {
      if (!item.param || item.kind === "property_measurement") continue;
      if (!conditionsMatch(item.visible_when, answers)) continue;
      const result = normalize(item, input[item.param]);
      if (result.error) issues.push({ item_id: item.id, param: item.param, message: result.error });
      else if (result.value !== undefined) answers[item.param] = result.value;
      else if (item.required || item.kind === "consent") issues.push({ item_id: item.id, param: item.param, message: requiredMessage(item) });
    }
  }
  return { answers, issues };
}

/** Labelled answers for staff views and notification emails. */
export function summarizeAnswers(definition: FormDefinition, answers: JsonObject) {
  const rows: Array<{ label: string; value: string }> = [];
  for (const step of definition.steps) for (const item of step.items) {
    if (!item.param || !Object.hasOwn(answers, item.param)) continue;
    const value = answers[item.param];
    const label = item.label || step.title || item.param;
    if (item.kind === "contact" || item.kind === "property_measurement" || item.kind === "consent") continue;
    if (item.kind === "appointment") continue;
    if (item.kind === "select") rows.push({ label, value: item.options.find((option) => option.value === value)?.label || str(value) });
    else if (item.kind === "multi_select") rows.push({ label, value: (Array.isArray(value) ? value : []).map((entry) => item.options.find((option) => option.value === entry)?.label || str(entry)).join(", ") });
    else if (item.kind === "boolean") rows.push({ label, value: value ? "Yes" : "No" });
    else if (item.kind === "number") rows.push({ label, value: `${value}${item.unit ? ` ${item.unit}` : ""}` });
    else rows.push({ label, value: str(value) });
  }
  return rows;
}
