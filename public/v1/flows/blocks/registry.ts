import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { validateConditions } from "../../work/conditions.js";

/**
 * The block registry (docs/architecture/flows.md, "The block registry"): the only place a flow gains capability. Each
 * kind is registered once, at load, by its family file (`core.ts`, `records.ts`, `actions.ts`, `widget.ts`,
 * `check.ts`) with its schema on the shared envelope, the value it collects, the audiences it may play to, what it
 * needs from a style and what effects it has. The browser renderer of each kind is in `libraries/flows/blocks/`.
 * Kinds only grow: never change what a registered kind's stored fields mean.
 */
export const AUDIENCES = ["staff", "customer", "public"] as const;
export type Audience = (typeof AUDIENCES)[number];
export type BlockEffects = "none" | "declared" | "authored";
export type JsonSchema = Record<string, unknown>;
/** What a block needs from the style it plays in. The editor warns when a style offers less (`fit.ts`); it never refuses. */
export type BlockNeeds = { width?: number; fill?: boolean; agent?: boolean; deliverable?: boolean; record?: "project" | "contact" | null };
export type BlockIssue = { path: Array<string | number>; message: string };
export type AnyBlock = { id: string; kind: string; key?: string; label?: string; required?: boolean; when?: unknown; [field: string]: unknown };

export type BlockKind = {
  kind: string;
  /** The browser file that renders it: `libraries/flows/blocks/<family>.js`. */
  family: string;
  title: string;
  description: string;
  /** The whole block: the envelope extended with the kind's own fields, strict. */
  schema: z.AnyZodObject;
  /** Whether it collects an answer (under its `key`). */
  collects: boolean;
  /** What its answer is (JSON Schema); null when it collects nothing. */
  value: (block: AnyBlock) => JsonSchema | null;
  audiences: readonly Audience[];
  needs: BlockNeeds;
  /** `authored`: organization-authored reads or effects (staff only); `declared`: a platform-owned effect; `none`. */
  effects: BlockEffects;
  /** A capability the organization must have to publish a flow with this kind. */
  capability?: string;
  /** Only in a document flow (one that `produces` a document): the editor offers it nowhere else (phase 4). */
  documentOnly?: boolean;
  /** Rolling a run back past this block: `keep` lists its effect as kept (default); `never` refuses (signatures, payments). */
  rollback?: "keep" | "never";
  /** Cross-checks beyond the schema, each with a path relative to the block. */
  validate?: (block: AnyBlock, flow: { steps: Array<{ id: string }>; outcomes: Array<{ id: string }> }) => BlockIssue[];
  /** Coerces one answer for this block, throwing a person-readable error; `undefined` means no answer. */
  answer?: (block: AnyBlock, raw: unknown) => unknown;
};

const kinds = new Map<string, BlockKind>();

export function registerBlockKind(definition: BlockKind) {
  const existing = kinds.get(definition.kind);
  if (existing && existing !== definition) throw new Error(`Flow block kind "${definition.kind}" is registered twice.`);
  if (definition.audiences.includes("public") && definition.effects === "authored") throw new Error(`Flow block kind "${definition.kind}" has authored effects and cannot be public.`);
  kinds.set(definition.kind, definition);
  union = null; leafUnion = null;
  return definition;
}
export function blockKind(kind: string) {
  return kinds.get(kind) || null;
}
/** The kinds that may be used for an audience (and, optionally, that a flow on a surface may use), for palettes and checks. */
export function listBlockKinds(filter: { audience?: Audience } = {}) {
  return [...kinds.values()].filter((definition) => !filter.audience || definition.audiences.includes(filter.audience));
}
/** The registry as data, for the editor's palette and the assistant's guide. */
export function describeBlockKinds(filter: { audience?: Audience } = {}) {
  return listBlockKinds(filter).map((definition) => ({ kind: definition.kind, family: definition.family, title: definition.title, description: definition.description,
    audiences: [...definition.audiences], effects: definition.effects, needs: definition.needs, collects: definition.collects, ...(definition.capability ? { capability: definition.capability } : {}),
    ...(definition.documentOnly ? { document_only: true } : {}),
    fields: kindFields(definition) }));
}

/** Envelope fields every editor draws itself (the block's identity, `when`, `each`, `fills`), so a kind's form leaves them out. */
const ENVELOPE_ONLY = new Set(["id", "kind", "when", "fills", "each", "when_expr", "doc"]);
const fieldsCache = new WeakMap<BlockKind, JsonSchema>();
/**
 * A kind's own fields as JSON Schema (`{ type: "object", properties, required }`), from its registered schema: the
 * editor generates the kind's settings form from it. Blocks a kind holds (`group`) are a plain array here; the editor
 * edits them as JSON rather than expanding the whole registry into every form.
 */
export function kindFields(definition: BlockKind): JsonSchema {
  const cached = fieldsCache.get(definition);
  if (cached) return cached;
  const shape = definition.schema.shape as Record<string, z.ZodTypeAny>;
  const own = Object.fromEntries(Object.entries(shape).filter(([key]) => !ENVELOPE_ONLY.has(key))
    .map(([key, field]) => [key, key === "blocks" ? z.array(z.record(z.unknown())).default([]) : field]));
  const schema = zodToJsonSchema(z.object(own), { $refStrategy: "none", target: "jsonSchema7" }) as JsonSchema;
  delete schema.$schema;
  delete schema.additionalProperties;
  fieldsCache.set(definition, schema);
  return schema;
}

// ── The shared envelope ───────────────────────────────────────────────────

export const id = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9_.:-]+$/, "Use letters, numbers, dots, dashes and underscores.");
export const label = (max = 200) => z.string().trim().max(max).default("");
export const conditions = z.unknown().superRefine((value, ctx) => {
  for (const issue of validateConditions(value, "when")) ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue });
});
/** Where an answer is written when its step is left: a contact or project field, or a custom field (`cf.<path>`). */
export const SAVES_TO = /^(contact|project)\.(cf\.[A-Za-z0-9_.-]+|name|first_name|last_name|email|phone|address|title|summary|notes)$/;
export const savesTo = z.string().trim().regex(SAVES_TO);
/** `each`: the block once per row of a published read (`{ read: "<provider>.<export>", args?, path?, row_key }`). */
export const eachSchema = z.object({
  read: z.string().trim().regex(/^[a-z0-9-]+\.[a-z0-9_-]+$/i, "Name a published read as provider.export."),
  args: z.record(z.unknown()).default({}),
  path: z.string().trim().max(200).optional(),
  row_key: z.string().trim().min(1).max(80)
}).strict();

/**
 * Fields every block may have. `key` (the run's `answers.<key>`), `required` and `saves_to` are added by the kinds that
 * collect a value. `when` hides the block (and skips its effect) when false, except on `action`, where it decides
 * whether the action runs and is checked where it runs (v1). `fills` is only for a document flow (phase 4).
 */
export const envelope = {
  id,
  label: label(300),
  description: z.string().trim().max(1200).optional(),
  when: conditions.optional(),
  fills: z.string().trim().regex(/^(params|outputs)\.[A-Za-z0-9_.-]+$/, "fills names params.<x> or outputs.<y>.").optional(),
  each: eachSchema.optional(),
  /** Blocks that follow each other share a row where there is room (the stage's layouts; GP-746). */
  width: z.enum(["half", "third"]).optional(),
  /** `footer`: a style with a footer note area (the rail) draws the block there, beside its buttons; others inline. */
  place: z.enum(["footer", "aside"]).optional(),
  /**
   * A document flow (phase 4, decoded from `document_workflow@1`): an expression in the document model's language
   * (`FMDocModel.evaluateSafe`, `{{...}}` interpolation allowed) over `{ params, outputs, contract }`. The block shows
   * only while it is truthy, as a stored item's `when` did. Read through `documents/flows/when-expr.ts`.
   */
  when_expr: z.string().trim().max(2000).optional(),
  /**
   * A document flow: the stored workflow item (or section) this block was decoded from, verbatim. The document
   * renderers draw from it exactly as the document stepper always did (labels, options, presentation, config), so a
   * decoded flow looks and behaves the same; the block's own fields are what the registry, runs and the editor read.
   */
  doc: z.record(z.unknown()).optional()
};

let union: z.ZodTypeAny | null = null;
let leafUnion: z.ZodTypeAny | null = null;
function build(filter: (definition: BlockKind) => boolean) {
  const options = [...kinds.values()].filter(filter).map((definition) => definition.schema);
  if (options.length < 2) throw new Error("The flow block registry is empty.");
  return z.discriminatedUnion("kind", options as unknown as [z.AnyZodObject, z.AnyZodObject, ...z.AnyZodObject[]]);
}
/** Every registered kind, one of them per block. Built on first use, after every family registered. */
export function blockUnion() {
  return union ??= build(() => true);
}
/** What a `group` holds: every kind except `group` (one level). */
export function leafBlockUnion() {
  return leafUnion ??= build((definition) => definition.kind !== "group");
}
