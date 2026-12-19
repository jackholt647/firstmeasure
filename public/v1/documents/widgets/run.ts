// Runs a widget (docs/architecture/document-widgets.md): its code in the module sandbox with the kit in front, its
// view checked as a document, and every amount it shows or publishes checked against what came in and what our pricing
// code returned. The same inputs, settings and code always give the same view, so a run is remembered for a while.

import { createHash } from "node:crypto";
import type { JsonObject } from "../../platform/storage.js";
import { errorMessage } from "../../agents/util.js";
import { normalizeScheduleRows, resolveScheduleItems } from "../../payments/schedule_terms.js";
import { scopeItemPriceResult } from "../../proposals/scope.js";
import { runModuleCode } from "../modules/runtime.js";
import { validateModuleView } from "../modules/schemas.js";
import { FMDocModel } from "../schemas.js";
import { sampleInputs, widgetDefinitionProblems, widgetSettings, type DocumentWidgetDefinition } from "./definition.js";
import { WIDGET_KIT } from "./kit.js";

export type WidgetTotals = { subtotal_cents?: number; adjustments_cents?: number; tax_cents?: number; total_cents?: number };
export type WidgetRun = { view: JsonObject; outputs: JsonObject };

const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const cents = (value: unknown) => Math.round(Number(value) || 0);
const AMOUNT = /\$\s?([\d,]+(?:\.\d{1,2})?)/g;
const amountOf = (digits: string) => Math.round(Number(digits.replace(/,/g, "")) * 100);

/** Our pricing code, as a widget's code may ask for it. Nothing here is the widget's own arithmetic. */
function price(request: JsonObject, totals: WidgetTotals): JsonObject {
  // A projected row (params.scope_rows) already has its price, children rolled into their parent.
  const rowCents = (row: JsonObject) => row.selected === false || obj(row.selection).selected === false ? 0
    : row.amount_cents !== null && row.amount_cents !== undefined && Number.isFinite(Number(row.amount_cents)) ? cents(row.amount_cents)
    : scopeItemPriceResult(row).amount_cents;
  switch (String(request.op || "")) {
    case "total": return { cents: list(request.rows).map(obj).filter((row) => !(Number(row.depth) > 0)).reduce((sum, row) => sum + rowCents(row), 0) };
    case "line": return { cents: rowCents(obj(request.row)) };
    case "percent": return { cents: Math.round(cents(request.cents) * Math.round((Number(request.percent) || 0) * 100) / 10_000) };
    case "schedule": {
      const rows = list(request.rows).map(obj);
      const resolved = new Map(resolveScheduleItems(normalizeScheduleRows(rows), { total_cents: cents(request.total_cents) }).map((item) => [String(item.id || ""), item]));
      return { rows: rows.map((row, index) => ({ ...row, amount_cents: resolved.get(String(row.id || `schedule_row_${index + 1}`))?.amount_cents ?? cents(row.amount_cents) })) };
    }
    case "document": return { subtotal_cents: cents(totals.subtotal_cents ?? totals.total_cents), adjustments_cents: cents(totals.adjustments_cents), tax_cents: cents(totals.tax_cents), total_cents: cents(totals.total_cents ?? totals.subtotal_cents) };
    default: throw new Error("There is no such pricing function.");
  }
}

function amountsIn(value: unknown, into: Set<number>, depth = 0) {
  if (depth > 20) return;
  if (typeof value === "number" && Number.isFinite(value)) { into.add(Math.abs(Math.round(value))); into.add(Math.abs(Math.round(value * 100))); }
  else if (typeof value === "string") for (const match of value.matchAll(AMOUNT)) into.add(amountOf(match[1]!));
  else if (value && typeof value === "object") for (const entry of Object.values(value)) amountsIn(entry, into, depth + 1);
}

/** Every line of text a view prints. */
export function viewTexts(node: unknown, into: string[] = []): string[] {
  if (Array.isArray(node)) { node.forEach((entry) => viewTexts(entry, into)); return into; }
  if (!node || typeof node !== "object") return into;
  const item = node as JsonObject;
  for (const block of list(obj(item.props).blocks)) into.push(list(obj(block).runs).map((run) => String(obj(run).text ?? "")).join(""));
  return viewTexts(item.children || [], into);
}
const hasPicture = (node: unknown): boolean => Array.isArray(node) ? node.some(hasPicture) : obj(node).type === "image" || list(obj(node).children).some(hasPicture);

/** Ids unique on the page: a widget's nodes carry the id of the node it is placed in. */
export function placedView(view: JsonObject, nodeId: string): JsonObject {
  return { ...view, id: `${nodeId}--${String(view.id)}`, ...(Array.isArray(view.children) ? { children: view.children.map((child) => placedView(obj(child), nodeId)) } : {}) };
}

const cache = new Map<string, Promise<WidgetRun>>();
const CACHE_SIZE = 400;

/** One run. Throws a sentence a person can act on when the widget must not be shown. */
export async function runWidget(definition: DocumentWidgetDefinition, input: { inputs: JsonObject; settings?: JsonObject; totals?: WidgetTotals }): Promise<WidgetRun> {
  const settings = widgetSettings(definition, input.settings);
  const inputs: JsonObject = {};
  for (const [name, declared] of Object.entries(definition.inputs)) inputs[name] = input.inputs[name] ?? (declared.type === "rows" ? [] : null);
  const totals = input.totals || {};
  const key = createHash("sha256").update(JSON.stringify([definition.code, definition.outputs, settings, inputs, totals])).digest("hex");
  const known = cache.get(key);
  if (known) { cache.delete(key); cache.set(key, known); return structuredClone(await known); }
  const running = execute(definition, inputs, settings, totals);
  cache.set(key, running);
  running.catch(() => cache.delete(key));
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return structuredClone(await running);
}

async function execute(definition: DocumentWidgetDefinition, inputs: JsonObject, settings: JsonObject, totals: WidgetTotals): Promise<WidgetRun> {
  const allowed = new Set<number>([0]);
  amountsIn(inputs, allowed);
  amountsIn(settings, allowed);
  const result = await runModuleCode({ source: `${WIDGET_KIT}\n${definition.code}`, inputs, state: { settings }, mode: "evaluate", now: "1970-01-01T00:00:00.000Z", limits: { milliseconds: 2500, calls: 48 } }, {
    read: async () => { throw new Error("A widget reads its inputs, nothing else."); },
    invoke: async (name, request) => {
      if (name !== "pricing") throw new Error("A widget may only call pricing.");
      const answer = price(obj(request), totals);
      amountsIn(answer, allowed);
      return answer;
    }
  }) as unknown as JsonObject;
  const view = obj(obj(result).view);
  if (!view.type) throw new Error("The code must return { view, outputs }, with view made by ui.");
  // Checked as a document: node shapes, ids, and no active content.
  const checked = validateModuleView({ ...FMDocModel.createDocument({ kind: "view" }), root: FMDocModel.createNode("frame", { id: "widget_root", children: [view] }) });
  const drawn = obj(list(obj(checked.root).children)[0]);
  for (const text of viewTexts(drawn)) {
    for (const match of text.matchAll(AMOUNT)) {
      if (!allowed.has(amountOf(match[1]!))) throw new Error(`It prints ${match[0]}, which is neither in its data nor from our pricing. Use pricing.total, line, percent or schedule instead of working money out in the code.`);
    }
  }
  const outputs = obj(result.outputs), published: JsonObject = {};
  for (const [name, declared] of Object.entries(definition.outputs)) {
    const value = outputs[name];
    if (value === undefined) throw new Error(`It did not return its output ${name}.`);
    if (declared.type === "money" && value !== null && (!Number.isInteger(value) || !allowed.has(Math.abs(Number(value))))) throw new Error(`Output ${name} is an amount our pricing did not produce.`);
    published[name] = value;
  }
  return { view: drawn, outputs: published };
}

/** Why a drawn sample is not fit to show, or "". */
export function previewProblem(view: JsonObject): string {
  const texts = viewTexts(view);
  if (!texts.some((text) => text.trim()) && !hasPicture(view)) return "it draws nothing";
  const bad = texts.find((text) => /\bundefined\b|\[object Object\]|\bNaN\b|\{\{|\bnull\b/.test(text));
  if (bad) return `it prints "${bad.slice(0, 60)}"`;
  const keyName = texts.find((text) => /^[a-z]+(?:_[a-z0-9]+)+$/.test(text.trim()));
  return keyName ? `it prints the key name "${keyName}"` : "";
}

/** What a customer should never read: words to whoever makes the document, standing where something is not known yet. */
const TO_THE_AUTHOR = /\b(?:TBD|TBA|N\/A|to be (?:determined|confirmed|set)|not (?:set|entered|provided|specified|available|yet set)|(?:set|add|enter|choose|pick|select) (?:a|an|the|your)?\s*(?:[a-z]+ )?(?:date|name|phase|row|item|value|amount|price|start))\b/i;

/** The whole check: the definition, then every sample with every look. Empty when the widget may be saved to a library. */
export async function checkWidget(definition: DocumentWidgetDefinition): Promise<string[]> {
  const problems = widgetDefinitionProblems(definition);
  if (problems.length) return problems;
  const looks: Array<{ title: string; settings: JsonObject }> = [{ title: "", settings: {} }, ...definition.looks];
  const runs = definition.samples.flatMap((sample) => looks.map((look) => ({ sample, look })));
  // A few at a time: each run is its own worker.
  for (let at = 0; at < runs.length; at += 4) {
    const found = await Promise.all(runs.slice(at, at + 4).map(async ({ sample, look }) => {
      const where = `Sample "${sample.title}"${look.title ? ` in the ${look.title} look` : ""}`;
      try {
        const { view } = await runWidget(definition, { inputs: sampleInputs(definition, sample.id).inputs, settings: { ...look.settings, ...(sample.settings || {}) } });
        const problem = previewProblem(view);
        return problem ? `${where}: ${problem}.` : "";
      } catch (error) { return `${where}: ${errorMessage(error)}`; }
    }));
    problems.push(...found.filter(Boolean));
  }
  // A real document may not have everything yet: the first sample again without what is optional.
  const optional = Object.entries(definition.inputs).filter(([, input]) => !input.required).map(([name]) => name);
  if (optional.length && !problems.length) {
    const { inputs, settings } = sampleInputs(definition);
    for (const name of optional) inputs[name] = definition.inputs[name]!.type === "rows" ? [] : null;
    try {
      const { view } = await runWidget(definition, { inputs, settings });
      const said = viewTexts(view).find((text) => TO_THE_AUTHOR.test(text)), odd = said ? "" : viewTexts(view).length ? previewProblem(view) : "";
      if (said) problems.push(`Without its optional data (${optional.join(", ")}) it prints "${said.slice(0, 60)}" to the customer. Leave the line or column out instead.`);
      else if (odd) problems.push(`Without its optional data (${optional.join(", ")}): ${odd}.`);
    } catch (error) { problems.push(`Without its optional data (${optional.join(", ")}): ${errorMessage(error)}`); }
  }
  return [...new Set(problems)].slice(0, 12);
}
