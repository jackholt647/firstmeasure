import { z } from "zod";

import { validateConditions } from "../../work/conditions.js";
import { workflowItemKind, registerBuiltinWorkflowItemKinds, WORKFLOW_WRITE_PATH_PATTERN } from "./kinds.js";

registerBuiltinWorkflowItemKinds();

/**
 * Workflow definition schema (contract §8):
 * { schema_version:1, name, contract:{params,outputs},
 *   steps:[{ id, title, when?, audience?, items:[{ kind, writes, ... }] }],
 *   audiences:{...} }
 *
 * Publish validation: every item's kind must be registered, its item object
 * must satisfy the kind's schema, and its writes path must be a params.* /
 * outputs.* path the kind allows AND (when the workflow declares a contract)
 * reference a declared contract key.
 */

const jsonObject = z.object({}).passthrough();

/**
 * The one condition contract, for a call script: a rule its map cannot say as one expression (`when`), kept as it is. A
 * document's pages and lines are shown by `when` alone.
 */
const conditions = z.unknown().superRefine((value, ctx) => {
  for (const issue of validateConditions(value, "conditions")) ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue });
}).optional();
/** How the pages are shown (libraries/flows/stage.js); without one, a call script's `cards` and a document's `pages`. */
export const WORKFLOW_LAYOUTS = ["cards", "pages", "long", "focus"] as const;

export const workflowAudienceSchema = z.enum(["internal", "customer", "field"]);

export const workflowItemEnvelopeSchema = z.object({
  kind: z.string().trim().min(1),
  writes: z.string().trim().optional(),
  label: z.string().trim().max(300).optional(),
  when: z.string().trim().optional(),
  conditions,
  /** Lines that follow each other share a row where there is room. */
  width: z.enum(["half", "third"]).optional(),
  required: z.boolean().optional()
}).passthrough();

export const workflowSectionSchema = z.object({
  id: z.string().trim().min(1).max(120),
  title: z.string().trim().max(300).optional(),
  when: z.string().trim().optional(),
  items: z.array(workflowItemEnvelopeSchema).optional(),
  style: jsonObject.optional(),
  layout: jsonObject.optional(),
  transition: jsonObject.optional()
}).passthrough();

/**
 * Where a page goes (docs/architecture/flows.md, "One editor"). Absent: the page after it, as always; null: the workflow
 * ends; a page's id; or branches, the first whose `when` (an expression, as everywhere in a workflow) passes. An option
 * of a choice may say it too: `to` (a page id or "$finish") and, on a call script, `outcome` (how the call ends).
 */
export const WORKFLOW_FINISH = "$finish";
const pageId = z.string().trim().min(1).max(120);
export const workflowNextSchema = z.union([z.null(), pageId, z.object({
  branches: z.array(z.object({ when: z.string().trim().max(2000), to: pageId, conditions }).strict()).max(20),
  otherwise: z.union([z.null(), pageId]).optional()
}).strict()]);
/** How a call script's call ends (flows/contracts.ts outcomeSchema, which its compiled flow is checked against). */
const workflowOutcomeSchema = z.object({ id: pageId, label: z.string().trim().max(160).optional(), color: z.string().trim().max(40).optional() }).passthrough();

export const workflowStepSchema = z.object({
  id: z.string().trim().min(1).max(120),
  title: z.string().trim().max(300).optional(),
  kind: z.string().trim().optional(),
  when: z.string().trim().optional(),
  conditions,
  audience: z.array(workflowAudienceSchema).optional(),
  items: z.array(workflowItemEnvelopeSchema).optional(),
  sections: z.array(workflowSectionSchema).optional(),
  preview: jsonObject.optional(),
  next: workflowNextSchema.optional()
}).passthrough();

export const workflowContractSchema = z.object({
  params: jsonObject.optional(),
  outputs: jsonObject.optional()
}).passthrough();

function contractRootKey(path: string) {
  const rest = path.split(".").slice(1).join(".");
  return rest.split(/[.[]/)[0] || "";
}

/** Every place a page, an answer or the start may go is a page (or outcome) of this workflow. */
function checkRoutes(definition: { start?: string | undefined; outcomes?: Array<{ id: string }> | undefined; steps: Array<z.infer<typeof workflowStepSchema>> }, ctx: z.RefinementCtx) {
  const pages = new Set(definition.steps.map((step) => step.id)), outcomes = new Set((definition.outcomes || []).map((outcome) => outcome.id));
  const page = (to: unknown, path: Array<string | number>) => {
    if (typeof to === "string" && to && to !== WORKFLOW_FINISH && !pages.has(to)) ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `This goes to "${to}", which is not a page of this workflow.` });
  };
  if (definition.start !== undefined && !pages.has(definition.start)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["start"], message: `It starts on "${definition.start}", which is not a page of this workflow.` });
  definition.steps.forEach((step, s) => {
    if (step.next && typeof step.next === "object") { step.next.branches.forEach((branch, b) => page(branch.to, ["steps", s, "next", "branches", b, "to"])); page(step.next.otherwise, ["steps", s, "next", "otherwise"]); }
    else page(step.next, ["steps", s, "next"]);
    const lists: Array<[unknown[], Array<string | number>]> = [[step.items || [], ["steps", s, "items"]], ...(step.sections || []).map((section, n) => [section.items || [], ["steps", s, "sections", n, "items"]] as [unknown[], Array<string | number>])];
    for (const [items, path] of lists) items.forEach((item, i) => {
      const options = (item as { options?: unknown }).options;
      (Array.isArray(options) ? options : []).forEach((entry, o) => {
        const option = entry && typeof entry === "object" ? entry as { to?: unknown; outcome?: unknown } : {};
        page(option.to, [...path, i, "options", o, "to"]);
        if (typeof option.outcome === "string" && option.outcome && !outcomes.has(option.outcome)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, i, "options", o, "outcome"], message: `This ends with "${option.outcome}", which is not an outcome of this script.` });
      });
    });
  });
}

export const workflowDefinitionSchema = z.object({
  schema_version: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(200),
  /** The icon Template Studio shows for it (documents/workflows/icon.ts); without one it is worked out. */
  icon: z.string().regex(/^fa-[a-z0-9-]{1,60}$/, "An icon is a Font Awesome name such as fa-file-signature.").optional(),
  contract: workflowContractSchema.optional(),
  steps: z.array(workflowStepSchema).min(1),
  /** The page it starts on; without one, the first. */
  start: pageId.optional(),
  outcomes: z.array(workflowOutcomeSchema).max(40).optional(),
  layout: z.enum(WORKFLOW_LAYOUTS).optional(),
  audiences: jsonObject.optional()
}).passthrough().superRefine((definition, ctx) => {
  checkRoutes(definition, ctx);
  const contract = definition.contract || {};
  const declaredParams = Object.keys((contract.params as Record<string, unknown>) || {});
  const declaredOutputs = Object.keys((contract.outputs as Record<string, unknown>) || {});
  const seenSteps = new Set<string>();
  definition.steps.forEach((step, stepIndex) => {
    const stepPath = ["steps", stepIndex];
    if (seenSteps.has(step.id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...stepPath, "id"], message: `Duplicate step id '${step.id}'.` });
    }
    seenSteps.add(step.id);
    const itemGroups = [
      { items: step.items || [], path: [...stepPath, "items"] },
      ...(step.sections || []).map((section, sectionIndex) => ({ items: section.items || [], path: [...stepPath, "sections", sectionIndex, "items"] }))
    ];
    const seenSections = new Set<string>();
    (step.sections || []).forEach((section, sectionIndex) => {
      if (seenSections.has(section.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...stepPath, "sections", sectionIndex, "id"], message: `Duplicate section id '${section.id}'.` });
      seenSections.add(section.id);
    });
    itemGroups.forEach((group) => group.items.forEach((item, itemIndex) => {
      const itemPath = [...group.path, itemIndex];
      const kind = workflowItemKind(item.kind);
      if (!kind) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...itemPath, "kind"], message: `Unknown workflow item kind '${item.kind}'.` });
        return;
      }
      const parsed = kind.schema.safeParse(item);
      if (!parsed.success) {
        for (const issue of parsed.error.issues.slice(0, 5)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...itemPath, ...issue.path], message: issue.message });
        }
      }
      // The whole page is sent to the customer, so what is the company's own cannot be on it.
      if (step.audience?.includes("customer") && ["note", "widget"].includes(kind.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...itemPath, "kind"], message: `${kind.id === "note" ? "A note" : "A widget"} is for your team only, and the customer fills in the page "${step.title || step.id}": put it on a page of your own.` });
        return;
      }
      const writes = String(item.writes || "").trim();
      const writeCheck = kind.validate_write(writes);
      if (!writeCheck.ok) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...itemPath, "writes"], message: writeCheck.reason || "Invalid writes path." });
        return;
      }
      if (!writes) return;
      if (!WORKFLOW_WRITE_PATH_PATTERN.test(writes)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...itemPath, "writes"], message: `writes must be a params.* or outputs.* path (got '${writes}').` });
        return;
      }
      // Contract check: when the workflow declares contract keys, every write
      // must target a declared key so fills never write undeclared data.
      const rootKey = contractRootKey(writes);
      if (writes.startsWith("params.") && declaredParams.length && !declaredParams.includes(rootKey)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...itemPath, "writes"], message: `writes references params.${rootKey}, which the workflow contract does not declare.` });
      }
      if (writes.startsWith("outputs.") && declaredOutputs.length && !declaredOutputs.includes(rootKey)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...itemPath, "writes"], message: `writes references outputs.${rootKey}, which the workflow contract does not declare.` });
      }
    }));
  });
});

// --- asset CRUD schemas (mirror templates/themes) ---------------------------

const optionalIdSchema = z.string().trim().max(160).optional();
const assetStatusSchema = z.enum(["draft", "active", "archived"]);

export const createWorkflowSchema = jsonObject.extend({
  department_ids: z.array(z.string().trim().min(1).max(160)).max(100).optional(),
  department_access: z.enum(["shared", "restricted"]).optional(),
  id: optionalIdSchema,
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  tags: z.array(z.string().trim()).optional(),
  status: assetStatusSchema.optional(),
  definition: workflowDefinitionSchema.optional(),
  metadata: jsonObject.optional()
}).passthrough();

export const patchWorkflowSchema = jsonObject.extend({
  department_ids: z.array(z.string().trim().min(1).max(160)).max(100).optional(),
  department_access: z.enum(["shared", "restricted"]).optional(),
  expected_revision: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).optional(),
  tags: z.array(z.string().trim()).optional(),
  status: assetStatusSchema.optional(),
  metadata: jsonObject.optional(),
  /** The unpublished working copy (a call script's, GP-706: what its editor and agent are changing); null clears it. */
  draft: z.union([z.null(), z.object({ definition: workflowDefinitionSchema, saved_at: z.string().trim().max(40).optional() }).strict()]).optional()
}).passthrough();

export const publishWorkflowSchema = jsonObject.extend({
  definition: workflowDefinitionSchema,
  expected_version: z.number().int().min(0).optional()
}).passthrough();

/** Body for POST /documents/:documentId/workflow/state. */
export const workflowStateUpdateSchema = jsonObject.extend({
  current_step: z.string().trim().max(120).optional(),
  complete_step: z.string().trim().max(120).optional(),
  completed_steps: z.array(z.string().trim()).optional(),
  expected_revision: z.number().int().positive().optional()
}).passthrough();
