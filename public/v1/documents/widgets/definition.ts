// A document widget's definition (docs/architecture/document-widgets.md): what it reads, the code that draws it, its
// settings and looks, its sample situations and what it publishes. Library widgets (fm.*, config library kind
// `document_widget`) and an organization's own (org.*) are both written in it. This file is the shape and the checks
// that need no run; widgets/run.ts runs one.

import { z } from "zod";
import type { JsonObject } from "../../platform/storage.js";
import { FMDocModel } from "../schemas.js";

const key = z.string().regex(/^[a-z][a-z0-9_]{0,59}$/, "Use lowercase letters, numbers and underscores.");
const line = (max: number) => z.string().trim().min(1).max(max);
const record = z.record(z.unknown());

export const WIDGET_INPUT_TYPES = ["rows", "text", "number", "money", "date", "boolean", "image", "object"] as const;
export const WIDGET_SETTING_KINDS = ["text", "textarea", "number", "toggle", "select", "color", "media", "list", "range"] as const;
export const WIDGET_OUTPUT_TYPES = ["rows", "text", "number", "money", "date", "boolean", "object"] as const;
export const FULL_VIEW_SECTIONS = ["data", "price_book_lines", "settings", "calculation", "outputs"] as const;

export const widgetSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("document"), path: line(400) }).strict(),
  z.object({ kind: z.literal("published"), provider: line(120), export: line(120), version: z.string().max(40).optional(), args: record.optional(), path: z.string().max(300).optional() }).strict(),
  z.object({ kind: z.literal("widget"), node: line(120), output: key }).strict()
]);
export type WidgetSource = z.infer<typeof widgetSourceSchema>;

const inputSchema = z.object({
  type: z.enum(WIDGET_INPUT_TYPES), label: line(80), description: z.string().trim().max(400).default(""),
  required: z.boolean().default(false), source: widgetSourceSchema.optional(),
  /** For rows: the columns each row has, and what they are. */
  fields: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,59}$/), z.enum(["text", "number", "money", "date", "boolean", "image", "object"])).optional()
}).strict();

const settingSchema = z.object({
  key, label: line(80), kind: z.enum(WIDGET_SETTING_KINDS), help: z.string().trim().max(240).optional(),
  default: z.unknown(), options: z.array(z.union([z.string().max(80), z.object({ value: z.union([z.string().max(80), z.number()]), label: line(80) }).strict()])).max(40).optional(),
  min: z.number().optional(), max: z.number().optional(), step: z.number().optional(), placeholder: z.string().max(120).optional(),
  when: z.object({ key, equals: z.unknown().optional(), in: z.array(z.unknown()).optional() }).strict().optional(),
  advanced: z.boolean().optional()
}).strict();

const previewControlSchema = z.object({ key, kind: z.literal("range"), label: line(60), input: key, min: z.number().int().min(0).max(200).default(1), max: z.number().int().min(1).max(200).default(40) }).strict();

export const documentWidgetDefinitionSchema = z.object({
  schema_version: z.literal(1).default(1),
  title: line(80), icon: z.string().trim().regex(/^fa-[a-z0-9-]+$/).default("fa-cube"), category: z.enum(["data", "commerce", "media", "layout", "input"]).default("data"),
  description: line(400),
  inputs: z.record(key, inputSchema).default({}),
  settings: z.array(settingSchema).max(40),
  looks: z.array(z.object({ id: key, title: line(40), settings: record }).strict()).max(12).default([]),
  samples: z.array(z.object({ id: key, title: line(60), inputs: record, settings: record.optional() }).strict()).max(12),
  preview: z.array(previewControlSchema).max(4).default([]),
  outputs: z.record(key, z.object({ type: z.enum(WIDGET_OUTPUT_TYPES), label: line(80), description: z.string().trim().max(400).default("") }).strict()).default({}),
  code: z.string().min(1).max(60_000),
  /** What the widget does, in plain steps a person can read. */
  explain: z.array(line(400)).max(12).default([]),
  full_view: z.object({ title: line(80), button: line(60), sections: z.array(z.enum(FULL_VIEW_SECTIONS)).min(1).max(5) }).strict().optional(),
  frame: z.object({ w: z.number().min(40).max(800), h: z.number().min(10).max(1000) }).strict().default({ w: 540, h: 200 }),
  /** What changed in this version, said to whoever updates to it. */
  changes: z.string().trim().max(400).optional(),
  /** Off the list of widgets to add; keeps working where it is placed. */
  retired: z.boolean().optional()
}).strict();
export type DocumentWidgetDefinition = z.infer<typeof documentWidgetDefinitionSchema>;

const OPEN_ROOTS = ["params", "computed", "outputs", "org", "project", "customer", "doc"];

/** The document fields an expression reads (`params.scope_items`); null when it cannot be read. */
export function expressionPaths(expr: string): string[] | null {
  try {
    const found = new Set<string>();
    const path = (node: JsonObject): string => {
      const type = String(node.type || "");
      if (type === "path_root") return String(node.name || "");
      if (type === "member") { const base = path(node.object as JsonObject); return base ? `${base}.${String(node.property)}` : ""; }
      return "";
    };
    const visit = (value: unknown): void => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) { value.forEach(visit); return; }
      const node = value as JsonObject, own = path(node);
      if (own) { found.add(own); return; }
      Object.values(node).forEach(visit);
    };
    visit((FMDocModel as unknown as { parseExpression(value: string): unknown }).parseExpression(expr));
    return [...found];
  } catch { return null; }
}

/** What is wrong with a definition before it is run; one sentence each. */
/** The tray and the full view never explain in prose: a short label, and at most one short sentence behind an info button. */
const TRAY_WORDS = { label: 40, help: 110, step: 140, steps: 4 };
function wordyProblems(definition: DocumentWidgetDefinition): string[] {
  const problems: string[] = [];
  const fits = (what: string, words: string | undefined, most: number) => { if ((words || "").length > most || /\n/.test(words || "")) problems.push(`${what} is too long: ${most} characters at most, on one line. A tray has short labels, never an explanation.`); };
  for (const field of definition.settings) { fits(`The label of setting ${field.key}`, field.label, TRAY_WORDS.label); fits(`The help of setting ${field.key}`, field.help, TRAY_WORDS.help); }
  for (const [name, input] of Object.entries(definition.inputs)) { fits(`The label of input ${name}`, input.label, TRAY_WORDS.label); fits(`The description of input ${name}`, input.description, TRAY_WORDS.help); }
  if (definition.explain.length > TRAY_WORDS.steps) problems.push(`explain has ${definition.explain.length} steps: ${TRAY_WORDS.steps} at most.`);
  for (const step of definition.explain) fits("A step of explain", step, TRAY_WORDS.step);
  if (definition.full_view?.sections.every((section) => section === "calculation")) problems.push("A full view needs something to see or change: data, price_book_lines, settings or outputs.");
  return problems;
}

export function widgetDefinitionProblems(definition: DocumentWidgetDefinition): string[] {
  const problems: string[] = wordyProblems(definition);
  if (!definition.settings.length) problems.push("It has no settings. Every widget offers something a person can change in its tray.");
  const settings = new Map(definition.settings.map((field) => [field.key, field]));
  if (settings.size !== definition.settings.length) problems.push("Two settings have the same key.");
  if (definition.settings.length && definition.settings.every((field) => field.advanced)) problems.push("Every setting is advanced, so the tray would open empty. Keep the common ones out of advanced.");
  for (const field of definition.settings) {
    if (field.default === undefined) problems.push(`Setting ${field.key} has no default.`);
    if (field.kind === "select" && !field.options?.length) problems.push(`Setting ${field.key} is a choice with no options.`);
    if (field.when && !settings.has(field.when.key)) problems.push(`Setting ${field.key} depends on ${field.when.key}, which is not a setting.`);
  }
  if (definition.samples.length < 2) problems.push("It needs at least two samples, each a different real situation.");
  const bodies = definition.samples.map((sample) => JSON.stringify([sample.inputs, sample.settings || {}]));
  if (new Set(bodies).size !== bodies.length) problems.push("Two samples are the same. Each must be a different situation.");
  if (new Set(definition.samples.map((sample) => sample.id)).size !== definition.samples.length) problems.push("Two samples have the same id.");
  for (const sample of definition.samples) {
    for (const [name, input] of Object.entries(definition.inputs)) {
      const value = sample.inputs[name];
      if (input.required && (value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length))) problems.push(`Sample "${sample.title}" has no ${input.label}, which the widget requires.`);
      if (input.type === "rows" && value !== undefined && !Array.isArray(value)) problems.push(`Sample "${sample.title}": ${name} must be a list of rows.`);
    }
    for (const name of Object.keys(sample.inputs)) if (!definition.inputs[name]) problems.push(`Sample "${sample.title}" gives ${name}, which is not an input.`);
    for (const name of Object.keys(sample.settings || {})) if (!settings.has(name)) problems.push(`Sample "${sample.title}" sets ${name}, which is not a setting.`);
  }
  for (const look of definition.looks) for (const name of Object.keys(look.settings)) if (!settings.has(name)) problems.push(`Look "${look.title}" sets ${name}, which is not a setting.`);
  for (const control of definition.preview) {
    if (definition.inputs[control.input]?.type !== "rows") problems.push(`Preview control ${control.key} must change an input that is a list of rows.`);
    if (control.min > control.max) problems.push(`Preview control ${control.key} has its smallest above its largest.`);
  }
  for (const [name, input] of Object.entries(definition.inputs)) {
    if (input.source?.kind === "document") problems.push(...sourceProblems(name, input.source));
  }
  return problems;
}

/** A source an input may be read from: an expression over the document's own data. */
export function sourceProblems(name: string, source: WidgetSource): string[] {
  if (source.kind !== "document") return [];
  const paths = expressionPaths(source.path);
  if (!paths) return [`Input ${name}: "${source.path}" is not a valid expression.`];
  if (!paths.length || paths.some((path) => !OPEN_ROOTS.includes(path.split(".")[0]!))) return [`Input ${name} must read from ${OPEN_ROOTS.join(", ")}.`];
  return [];
}

/** Every setting's default, with what is set on top (unknown keys dropped). */
export function widgetSettings(definition: DocumentWidgetDefinition, ...layers: unknown[]): JsonObject {
  const out: JsonObject = {};
  for (const field of definition.settings) out[field.key] = field.default as never;
  for (const layer of layers) {
    if (!layer || typeof layer !== "object" || Array.isArray(layer)) continue;
    for (const field of definition.settings) if ((layer as JsonObject)[field.key] !== undefined) out[field.key] = (layer as JsonObject)[field.key];
  }
  return out;
}

/** A sample's inputs with the preview controls applied: rows repeated or trimmed to the count asked for. */
export function sampleInputs(definition: DocumentWidgetDefinition, sampleId?: string, controls: JsonObject = {}, countRows?: (rows: unknown[], count: number) => unknown[]): { sample: string; inputs: JsonObject; settings: JsonObject } {
  const sample = definition.samples.find((entry) => entry.id === sampleId) || definition.samples[0]!;
  const inputs: JsonObject = JSON.parse(JSON.stringify(sample.inputs));
  for (const control of definition.preview) {
    const asked = Number(controls[control.key]), rows = inputs[control.input];
    if (!Number.isFinite(asked) || controls[control.key] === null || !Array.isArray(rows) || !rows.length) continue;
    const count = Math.max(control.min, Math.min(control.max, Math.round(asked)));
    inputs[control.input] = countRows ? countRows(rows, count) : Array.from({ length: count }, (_, index) => {
      const row = rows[index % rows.length];
      return index < rows.length || !row || typeof row !== "object" ? row : { ...row, ...((row as JsonObject).id ? { id: `${String((row as JsonObject).id)}_${index + 1}` } : {}) };
    });
  }
  return { sample: sample.id, inputs, settings: (sample.settings || {}) as JsonObject };
}

/** Rows the service derives from a template's own list (service.ts enrichLineItemParams). */
const DERIVED_PARAMS: Record<string, string> = { scope_rows: "scope_items", line_rows: "line_items", pricing_rows: "pricing_adjustments" };

/** Required inputs whose source this template does not have, so the tray asks where they come from. */
export function widgetInputGaps(definition: DocumentWidgetDefinition, document: JsonObject, mapped: JsonObject = {}): Array<{ input: string; label: string; type: string }> {
  const params = (document.params || {}) as JsonObject, computed = (document.computed || {}) as JsonObject;
  const known = (path: string) => {
    const [root, name] = path.split(".");
    if (root === "params") return !name || Object.hasOwn(params, name) || (DERIVED_PARAMS[name] !== undefined && Object.hasOwn(params, DERIVED_PARAMS[name]!));
    if (root === "computed") return !name || Object.hasOwn(computed, name);
    return true;
  };
  return Object.entries(definition.inputs).flatMap(([name, input]) => {
    if (!input.required) return [];
    const source = (mapped[name] || input.source) as WidgetSource | undefined;
    const ok = source && (source.kind !== "document" || (expressionPaths(source.path) || []).some(known));
    return ok ? [] : [{ input: name, label: input.label, type: input.type }];
  });
}
