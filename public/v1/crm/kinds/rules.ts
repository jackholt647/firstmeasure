import type { PlatformAuthContext } from "../../platform/auth.js";
import type { JsonObject } from "../../platform/storage.js";
import { resolveConditionTime } from "../../work/conditions.js";
import { badRequest } from "../../platform/errors.js";
import type { CollectionResult, CrmField, CrmRow } from "../records.js";
import { rowMatcher, type ViewDefinition } from "../views.js";
import type { KindContext, ViewKind } from "./contracts.js";

/**
 * A kind's filter is the view's ordinary filter (work/conditions.ts). What the database can do it does; every row is
 * then matched against the whole filter, so a rule nobody pushed down is still honoured.
 */
const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const str = (value: unknown) => String(value ?? "").trim();

type KindInput = Parameters<NonNullable<ViewKind["page"]>>[1];

/** A kind that checks who may see each thing needs to know who is asking. */
export function viewerOf(from: KindContext): PlatformAuthContext {
  if (!from.ctx) throw badRequest("view_kind_needs_viewer", "This kind of view is read as a person.");
  return from.ctx;
}
/** Whether a row meets the view's whole filter, tapped filters included. The search is the kind's own. */
export function kindMatcher(fields: CrmField[], input: KindInput, ctx: PlatformAuthContext): (row: CrmRow) => boolean {
  return rowMatcher({ rows: [], fields, labels: {} } as CollectionResult, { ...input.definition, filter: input.filter, segments: [], segment: "", search: "" } as ViewDefinition, ctx);
}
/** The rules every row must meet, by field: those of an "all" filter, and a group of choices of one field (`match: any`). */
export function kindRules(input: KindInput) {
  const list = (value: unknown) => (Array.isArray(value) ? value : []).map(obj);
  const flat = (group: JsonObject): JsonObject[] => str(group.match) === "any" ? [] : list(group.rules).filter(rule => !rule.negate).flatMap(rule => {
    if (!Array.isArray(rule.rules)) return rule.field ? [rule] : [];
    const choices = list(rule.rules), field = choices[0]?.field;
    if (str(rule.match) !== "any") return flat(rule);
    // "Any of these people": each choice names the same field, so the row must be one of them.
    return field && choices.every(choice => choice.field === field && !choice.negate && ["in", "equals", "contains"].includes(str(choice.operator))) ? [{ field, operator: "in", value: choices.flatMap(choice => choice.value as unknown) }] : [];
  });
  const rules = flat(obj(input.filter));
  const values = (rule: JsonObject) => (Array.isArray(rule.value) ? rule.value : [rule.value]).map(value => str(value)).filter(Boolean);
  return {
    /** The values a field must be one of, or undefined when no rule says. */
    oneOf(field: string) {
      const rule = rules.find(rule => rule.field === field && ["in", "equals"].includes(str(rule.operator)));
      return rule ? values(rule) : undefined;
    },
    flag(field: string) {
      const value = this.oneOf(field)?.[0];
      return value === undefined ? undefined : value === "true";
    },
    /** The dates a field must be between, as ISO dates. */
    between(field: string) {
      const at = (operator: string) => {
        const times = rules.filter(rule => rule.field === field && rule.operator === operator).map(rule => resolveConditionTime(rule.value)).filter(Number.isFinite);
        return times.length ? new Date(operator === "after" ? Math.max(...times) : Math.min(...times)).toISOString() : undefined;
      };
      return { from: at("after"), until: at("before") };
    }
  };
}

// ---- Cursors ------------------------------------------------------------------
export const cursorOf = (at: string, id: string) => Buffer.from(JSON.stringify([at, id])).toString("base64url");
export function readCursor(value: unknown): { at: string; id: string } | null {
  if (!str(value)) return null;
  try { const [at, id] = JSON.parse(Buffer.from(str(value), "base64url").toString("utf8")) as string[]; if (str(at) && str(id)) return { at: str(at), id: str(id) }; } catch { /* not one of ours */ }
  throw badRequest("view_cursor_invalid", "Load this view again.");
}

/** The most records one page looks at before it answers with what it has (and says there is more). */
const SCAN = 1500;
/**
 * Fills a page: reads batches in order, keeps what `keep` lets through, and stops when the page is full or there is no
 * more. The cursor is that of the last record looked at, so what was refused is not read again.
 */
export async function fillPage<R, T>(options: { limit: number; after: { at: string; id: string } | null; read: (after: { at: string; id: string } | null, limit: number) => Promise<R[]>; key: (record: R) => { at: string; id: string }; keep: (record: R) => Promise<T | null> }) {
  const items: T[] = [];
  let after = options.after, looked = 0, more = true;
  while (more && items.length < options.limit && looked < SCAN) {
    const size = Math.min(200, Math.max(20, Math.ceil((options.limit - items.length) * 1.25) + 1));
    const batch = await options.read(after, size);
    more = batch.length === size; looked += batch.length;
    const kept = await Promise.all(batch.map(options.keep));
    for (let i = 0; i < batch.length; i++) {
      if (items.length >= options.limit) { more = true; break; }
      after = options.key(batch[i]!);
      const item = kept[i]; if (item) items.push(item);
    }
  }
  return { items, next: more && after ? cursorOf(after.at, after.id) : "" };
}
