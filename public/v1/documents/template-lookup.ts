// Templates first (GP-616): when the person asks the shared assistant for a document ("can I build a contingency
// agreement?"), it looks through every template it could use before writing one itself: the organization's own (pinned in
// New document or under More) and the library's, including templates this organization is never shown (another trade's,
// a bill of lading for a roofer, or ones made only on request). One that fits is started on the project
// (document_start, which makes the organization's copy of a library template first). When none fits, the assistant
// says so, asks up to three questions and builds the organization's own template (document_template_build) from the
// library's plain base (`tpl_custom_document_base`: the letterhead, a title, an opening, headed parts and, when it is
// signed, the customer's signature, with its workflow `wfl_custom_document`).

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { userPublicationContext } from "../platform/publication/context.js";
import { libraryEntries } from "../config-library/library.js";
import { DOCUMENT_TEMPLATE_KIND } from "../config-library/kinds/document-shared.js";
import type { DocumentTemplateEntry } from "../config-library/kinds/document-template.js";
import { ensureDefaultDocumentAssets, ensureLibraryTemplate, libraryAssetDefinition } from "./library-copies.js";
import { createDocumentTemplate, createDocumentWorkflow, listDocumentTemplates, readDocumentTemplate, readDocumentWorkflow } from "./storage.js";
import { DEFAULT_PINNED_TEMPLATE_IDS, readPinnedTemplateIds } from "./settings.js";
import { documentCapabilityState, requireDocumentTypeEnabled } from "./capability_policy.js";
import { applyCopy, copyIndex } from "./setup.js";
import { documentType } from "./types/registry.js";
import { refuseDrawnBlanks } from "./text-edits.js";

/** The library's plain base a template the assistant builds starts from, and its workflow (config library data). */
export const CUSTOM_DOCUMENT_BASE = "tpl_custom_document_base";
export const CUSTOM_DOCUMENT_WORKFLOW = "wfl_custom_document";
/** The document types a built template may be: plain ones with no behavior of their own. */
export const BUILT_DOCUMENT_TYPES = ["contract", "generic"] as const;

type Where = "pinned" | "more" | "library";
export type TemplateChoice = { id: string; name: string; document_type: string; description: string; where: Where };

const WORDS_SKIPPED = new Set(["the", "and", "for", "with", "from", "that", "this", "our", "your", "can", "build", "make", "create", "need", "want", "document", "documents", "template", "templates", "form", "please", "new", "out"]);
const words = (value: string) => cleanText(value).toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !WORDS_SKIPPED.has(word));
const stem = (word: string) => word.replace(/(ies|es|s|ing|ed)$/, "");

/** How well a template matches what was asked: words of the request in its name count double, in its type or description once. */
export function templateScore(choice: Pick<TemplateChoice, "name" | "description" | "document_type">, query: string) {
  const asked = words(query).map(stem);
  if (!asked.length) return 0;
  const name = new Set(words(choice.name).map(stem));
  const rest = new Set([...words(choice.description), ...words(choice.document_type.replace(/_/g, " ")), ...words(cleanText(documentType(choice.document_type)?.label))].map(stem));
  return asked.reduce((score, word) => score + (name.has(word) ? 2 : rest.has(word) ? 1 : 0), 0);
}

const startable = (metadata: unknown) => asObject(metadata).system !== true && cleanText(asObject(metadata).intake) !== "upload";

/**
 * Every template the organization could start: its own and its library copies (pinned in New document, or under More),
 * then the library's templates it has no copy of (never shown to it, but the assistant may use them).
 */
export async function templateChoices(orgId: string): Promise<TemplateChoice[]> {
  await ensureDefaultDocumentAssets(orgId).catch(() => null);
  const own = (await listDocumentTemplates(orgId)).filter((template) => cleanText(template.status) !== "archived" && startable(template.metadata));
  const pinned = new Set((await readPinnedTemplateIds(orgId).catch(() => null)) ?? DEFAULT_PINNED_TEMPLATE_IDS);
  const had = new Set(own.map((template) => cleanText(template.id)));
  // A library copy a pinned template was made from (the documents setup's invoice) is that template: New document does
  // not offer it beside it, and neither does this list.
  const madeFrom = new Set(own.filter((template) => pinned.has(cleanText(template.id))).map((template) => cleanText(asObject(asObject(template.metadata).document_setup).based_on)).filter(Boolean));
  const replaced = (template: JsonObject) => asObject(template.metadata).preset === true && madeFrom.has(cleanText(asObject(template.metadata).preset_id) || cleanText(template.id));
  const choices: TemplateChoice[] = own.filter((template) => !replaced(template)).map((template) => ({
    id: cleanText(template.id), name: cleanText(template.name), document_type: cleanText(template.document_type), description: cleanText(template.description),
    where: pinned.has(cleanText(template.id)) ? "pinned" : "more"
  }));
  for (const entry of libraryEntries<DocumentTemplateEntry>(DOCUMENT_TEMPLATE_KIND)) {
    const data = entry.data;
    if (had.has(entry.id) || data.status === "archived" || !startable(data.metadata) || !startable(data.initial_metadata)) continue;
    choices.push({ id: entry.id, name: cleanText(data.name), document_type: cleanText(data.document_type), description: cleanText(data.description), where: "library" });
  }
  return choices;
}

const WHERE_SAID: Record<Where, string> = {
  pinned: "pinned in their New document",
  more: "in their New document, under More",
  library: "in the library only: not shown in their New document; document_start adds it for them"
};
const short = (value: string, max: number) => value.length > max ? `${value.slice(0, max - 1)}…` : value;

function person(run: AgentRun, permission: string, doing: string): PlatformAuthContext {
  if (!run.ctx) throw forbidden("document_templates_user", `A signed-in person is needed to ${doing}.`);
  if (!hasPermission(run.ctx, permission)) throw forbidden("document_templates_permission", `You need permission to ${doing}.`);
  return run.ctx;
}
/** The project the conversation is about (a project window's agent), when the call names none. */
function projectOf(run: AgentRun, args: JsonObject) {
  const ui = asObject(run.input.ui_context);
  return cleanText(args.project_id) || cleanText(ui.projectId) || cleanText(ui.project_id);
}

/** A free id for the organization's own template and workflow made from `name`. */
async function freeIds(orgId: string, name: string) {
  const slug = cleanText(name).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "document";
  for (let n = 1; n < 50; n += 1) {
    const suffix = n === 1 ? "" : `_${n}`;
    const ids = { template: `tpl_own_${slug}${suffix}`, workflow: `wfl_own_${slug}${suffix}` };
    const taken = await Promise.all([readDocumentTemplate(orgId, ids.template).catch(() => null), readDocumentWorkflow(orgId, ids.workflow).catch(() => null)]);
    if (!taken.some(Boolean)) return ids;
  }
  throw new Error("There is no free id for that template's name. Choose another name.");
}

/** Every `template_ref` to the base in a workflow definition, pointed at the template made from it. */
function retarget(value: unknown, to: string): unknown {
  if (Array.isArray(value)) return value.map((entry) => retarget(entry, to));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as JsonObject).map(([key, entry]) => [key, key === "template_ref" && entry === CUSTOM_DOCUMENT_BASE ? to : retarget(entry, to)]));
}

/** Takes the signature widgets (and a frame left holding nothing) out of a definition's pages. */
function withoutSignatures(definition: JsonObject) {
  const signature = (node: JsonObject) => /^doc\.signature/.test(cleanText(asObject(node.props).widget || node.widget));
  const prune = (children: unknown): unknown[] => asArray(children).map(asObject).flatMap((node) => {
    if (signature(node)) return [];
    if (!Array.isArray(node.children) || !node.children.length) return [node];
    const kept = prune(node.children);
    return kept.length ? [{ ...node, children: kept }] : [];
  });
  for (const page of asArray(definition.pages).map(asObject)) page.children = prune(page.children);
  const outputs = asObject(definition.outputs);
  for (const [key, output] of Object.entries(outputs)) if (cleanText(asObject(output).type) === "signature") delete outputs[key];
  return definition;
}

export type BuiltTemplateInput = { name: string; description?: string; document_type?: string; title: string; opening?: string; sections: { heading: string; text: string }[]; signed?: boolean };

/**
 * The definition of a template made from the base: its title, opening and parts (each a heading and its text, in the
 * base's own styles), with the customer's signature or none.
 */
export function builtDefinition(base: JsonObject, input: BuiltTemplateInput) {
  const definition = structuredClone(base);
  const { fields, sections } = copyIndex(definition);
  const title = fields.find((field) => field.role === "title");
  const opening = sections.find((section) => section.title);
  if (!title || !opening) throw new Error("The library's base template has no title to build from.");
  const copy: Record<string, string> = { [title.node_id]: input.title };
  const firstText = opening.texts[0];
  if (firstText) copy[firstText] = cleanText(input.opening) || " ";
  const added: { id: string; after: string }[] = [];
  input.sections.forEach((section, at) => {
    const id = `part${at + 1}`;
    added.push({ id, after: at ? `part${at}` : opening.id });
    copy[`${id}_h`] = section.heading;
    copy[`${id}_t`] = section.text;
  });
  const removed = sections.filter((section) => section.removable && !section.title).map((section) => section.id);
  applyCopy(definition, copy, { removed, added }, sections);
  return input.signed === false ? withoutSignatures(definition) : definition;
}

/** Makes the organization's own template (and, when it is signed, its workflow) from what the assistant was told. */
export async function buildOwnTemplate(ctx: PlatformAuthContext, input: BuiltTemplateInput) {
  const orgId = ctx.orgId;
  const name = cleanText(input.name);
  if (!name || !cleanText(input.title) || !input.sections.length) throw new Error("A name, a title and at least one part are needed.");
  const type = (BUILT_DOCUMENT_TYPES as readonly string[]).includes(cleanText(input.document_type)) ? cleanText(input.document_type) : input.signed === false ? "generic" : "contract";
  requireDocumentTypeEnabled(await documentCapabilityState(orgId), type);
  const base = await libraryAssetDefinition("template", orgId, CUSTOM_DOCUMENT_BASE);
  if (!base) throw new Error("The library's base template is missing; a template cannot be built right now.");
  const definition = builtDefinition(base.definition, input);
  const ids = await freeIds(orgId, name);
  const signed = input.signed !== false;
  const description = cleanText(input.description);
  const baseMetadata = asObject(base.data.metadata);
  let workflowId = "";
  if (signed) {
    const workflow = await libraryAssetDefinition("workflow", orgId, CUSTOM_DOCUMENT_WORKFLOW);
    if (workflow) {
      await createDocumentWorkflow(orgId, {
        id: ids.workflow, name, description, status: "active", definition: retarget({ ...workflow.definition, name }, ids.template) as JsonObject,
        metadata: { built_by_assistant: true, based_on_workflow: CUSTOM_DOCUMENT_WORKFLOW }
      }, ctx);
      workflowId = ids.workflow;
    }
  }
  const template = await createDocumentTemplate(orgId, {
    id: ids.template, name, description, document_type: type, status: "active", definition,
    metadata: {
      ...(baseMetadata.customer_presentation ? { customer_presentation: baseMetadata.customer_presentation } : {}),
      ...(workflowId ? { default_workflow_id: workflowId } : { disable_default_workflow: true }),
      built_by_assistant: true, based_on: CUSTOM_DOCUMENT_BASE
    }
  }, ctx);
  return { template_id: cleanText(asObject(template).id) || ids.template, workflow_id: workflowId || null, document_type: type, name };
}

/** Starts a draft document on a project from a template, making the organization's copy of a library one first. */
export async function startFromTemplate(ctx: PlatformAuthContext, projectId: string, templateId: string, title = "") {
  const orgId = ctx.orgId;
  let template = await readDocumentTemplate(orgId, templateId).catch(() => null);
  if (!template || cleanText(template.status) === "archived") {
    template = await ensureLibraryTemplate(orgId, templateId, ctx, { asked: true }).catch(() => null);
    if (!template) throw new Error("There is no template with that id. Look it up with document_templates_find.");
  }
  const { invokeAction } = await import("../platform/publication/actions.js");
  const values: JsonObject = { template_id: cleanText(template.id), document_type: cleanText(template.document_type), ...(cleanText(title) ? { title: cleanText(title) } : {}) };
  const { value } = await invokeAction(userPublicationContext(ctx, { executionKind: "agent", mode: "command", projectId }),
    { action: "documents.instance.create", target: { scope: "project", organizationId: orgId, projectId } }, { values },
    { idempotencyKey: `assistant-document-start:${orgId}:${projectId}:${cleanText(template.id)}:${Date.now()}` });
  const result = asObject(value);
  const document = asObject(result.document);
  return { document_id: cleanText(document.id), title: cleanText(document.title), template: cleanText(template.name), missing: asArray(result.missing_params).map(cleanText).filter(Boolean) };
}

function tool(name: string, description: string, properties: JsonObject, required: string[], permission: string, effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return {
    name, description, parameters: { type: "object", properties, required, additionalProperties: false }, permission,
    ...(effect === "read" ? { publication: { effect: "read" as const } } : {}),
    async execute(run, args, key) { try { return await execute(run, args, key); } catch (error) { return toolError(errorMessage(error)); } }
  };
}

export const documentTemplateTools: AgentTool[] = [
  tool("document_templates_find", "Every document template you can use, best matches first: the organization's own (pinned in New document or under More) and the library's, including templates this organization is never shown (another trade's, insurance documents, ones made on request). Call it FIRST whenever the person asks for a document, before writing one yourself. Matches are by words; read the whole list too (a direction to pay is an assignment of benefits).", {
    query: { type: "string", description: "What they asked for, in their words (\"contingency agreement\", \"bill of lading\")." }
  }, [], "view_documents", "read", async (run, args) => {
    const ctx = person(run, "view_documents", "see document templates");
    const choices = await templateChoices(ctx.orgId);
    const query = cleanText(args.query);
    const scored = choices.map((choice) => ({ choice, score: templateScore(choice, query) })).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score);
    return {
      matches: scored.slice(0, 8).map(({ choice }) => ({ id: choice.id, name: choice.name, type: choice.document_type, description: short(choice.description, 220), where: WHERE_SAID[choice.where] })),
      all: choices.slice(0, 120).map((choice) => ({ id: choice.id, name: choice.name, type: choice.document_type, where: choice.where })),
      next: scored.length ? "Offer the best match by name; start it with document_start when they want it." : "No template's words match: check the whole list for one under another name. If none fits, say you have no template for it but can build one, and ask up to three short questions."
    };
  }),
  tool("document_start", "Start a draft document on a project from a template (an id from document_templates_find; a library template is first added to the organization's own). Returns the new document's id: fill and change it with the document_* editing tools, and open the project's Documents tab for them with platform_navigate.", {
    template_id: { type: "string" },
    project_id: { type: "string", description: "Default: the project this conversation is about." },
    title: { type: "string", description: "Optional: the document's title." }
  }, ["template_id"], "manage_documents", "write", async (run, args) => {
    const ctx = person(run, "manage_documents", "start documents");
    const projectId = projectOf(run, args);
    if (!projectId) return toolError("Which project is it for? Find it (search_platform) and pass its project_id.");
    const started = await startFromTemplate(ctx, projectId, cleanText(args.template_id), cleanText(args.title));
    run.changeLog.push(`Started ${started.title || started.template}.`);
    return { ok: true, project_id: projectId, ...started };
  }),
  tool("document_template_build", "Build the organization's own template when no template fits (after asking the person up to three questions): a title, an opening paragraph and headed parts in their style, signed by the customer unless signed is false. It is saved as their template (under More in New document, and found by document_templates_find from now on); then start it with document_start.", {
    name: { type: "string", description: "The template's name as New document lists it (\"Bill of lading\")." },
    description: { type: "string", description: "One sentence: what it is for." },
    title: { type: "string", description: "The title on the page." },
    opening: { type: "string", description: "The opening paragraph under the title." },
    sections: { type: "array", minItems: 1, maxItems: 15, items: { type: "object", properties: { heading: { type: "string" }, text: { type: "string", description: "Paragraphs separated by a blank line. {{...}} prints a value from the job (document_template_variables_find); never blanks drawn with underscores." } }, required: ["heading", "text"], additionalProperties: false } },
    signed: { type: "boolean", description: "Signed by the customer (default true). false: a letter or notice nobody signs." },
    document_type: { type: "string", enum: [...BUILT_DOCUMENT_TYPES], description: "contract (signed, the default) or generic." }
  }, ["name", "title", "sections"], "manage_company_settings", "write", async (run, args) => {
    const ctx = person(run, "manage_company_settings", "save document templates");
    const sections = asArray(args.sections).map(asObject).map((section) => ({ heading: cleanText(section.heading), text: String(section.text ?? "").trim() })).filter((section) => section.heading || section.text);
    for (const words of [args.opening, ...sections.map((section) => section.text)]) refuseDrawnBlanks(words);
    const built = await buildOwnTemplate(ctx, {
      name: cleanText(args.name), description: cleanText(args.description), title: cleanText(args.title), opening: String(args.opening ?? "").trim(),
      sections, signed: args.signed !== false, document_type: cleanText(args.document_type)
    });
    run.changeLog.push(`Saved the template ${built.name}.`);
    // Where templates are made (New in Templates), it opens in its editor like any other; elsewhere it is for a project.
    const { openMadeInTemplates } = await import("../flows/agentic.js");
    if (openMadeInTemplates(run, "template", built.template_id, built.name)) {
      return { ok: true, ...built, next: "It is open for editing. Look at it with document_template_view and put right what is off." };
    }
    return { ok: true, ...built, next: "Start it on the project with document_start when they want one." };
  })
];

export const documentTemplateInstructions = `## Documents: templates first
When the person asks for a document (a contingency agreement, a direction to pay, a bill of lading, anything that is not a proposal, invoice, change order or completion certificate with its own flow), call document_templates_find with their words BEFORE writing anything yourself. It lists every template you can use, also library templates their New document never shows.
- A template fits: say which one in a sentence and, when it is for a project, start it with document_start (a library one is added to their templates on the way). Then fill what you know with the document_* editing tools and take them to it (platform_navigate to the project's documents tab).
- None fits: say so plainly ("I don't have a template for a bill of lading, but I can build one with you."), then ask at most three short questions in one message: only what you need to write it (who signs, what it must cover, any amounts or terms). With the answers, build it with document_template_build (it becomes their own template), then start it with document_start.
- Never claim a template exists without document_templates_find saying so.`;
