// The proposal builder's tools (GP-317): Generate Proposal is an agentic flow (`flow_template/proposal_generate`,
// docs/architecture/flows.md, "Agentic flows") played beside a draft proposal in the documents app. These are ordinary
// assistant tools that name the document they work on: read it, correct its measurements, generate its lines from the
// organization's default configuration (the same price book generation the stepped workflow's Line items step runs,
// pricebook/scope-generation.ts) and change lines. Every write is a patch of the draft (patchDocumentInstance), so the
// document's history, department access and signing locks apply, and the workspace's preview shows the document itself.
// The opening's "shingle roof" reply, and sending or presenting from a preview, are canned answers (GP-315).

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { generatePieceScope, scopeGenerationSupports } from "../pricebook/scope-generation.js";
import { readOrganizationPricebook } from "../pricebook/storage.js";
import { moneyDisplay, proposalScopeTotalCents, scopeId, scopeItemSelected, scopeItemPriceResult } from "../proposals/scope.js";
import { pushWidgetRender, registerAgenticPresets, replyOptions } from "../flows/agentic.js";
import { patchDocumentInstance, requireDocumentDepartmentAccess } from "./service.js";
import { readDocumentInstance } from "./storage.js";

export const PROPOSAL_FLOW_ID = "proposal_generate";
const PERMISSION = "view_projects";
/** The roof measurements a proposal reads (the stepped workflow's Roof step), in its order. */
export const PROPOSAL_MEASUREMENTS: Array<[string, string, string]> = [
  ["roofSquares", "Roof area", "sq"], ["wastePercent", "Waste", "%"], ["eavesLf", "Eaves", "ft"], ["rakesLf", "Rakes", "ft"], ["ridgesLf", "Ridges", "ft"],
  ["hipsLf", "Hips", "ft"], ["valleyLf", "Valleys", "ft"], ["sideWallLf", "Sidewalls", "ft"], ["headWallLf", "Headwalls", "ft"], ["pipeBootsEa", "Pipe boots", "ea"],
  ["skylightsEa", "Skylights", "ea"], ["chimneysEa", "Chimneys", "ea"], ["gutterLf", "Gutters", "ft"], ["downspoutLf", "Downspouts", "ft"]
];
const DEFAULT_PIECES = [{ id: "piece_roof_replacement", template_id: "roof_replacement", name: "Roof Replacement" }];
const LOCKED = ["signed", "completed", "declined", "expired", "void"];

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("proposal_builder_user", "A signed-in user is required to work on a proposal.");
  if (!hasPermission(run.ctx, PERMISSION)) throw forbidden("proposal_builder_permission", "Working on proposals needs access to projects.");
  return run.ctx;
}
/** The document named, or the one the conversation is about. */
function documentIdOf(run: AgentRun, args: JsonObject) {
  const named = cleanText(args.document_id);
  if (named) return named;
  const subject = cleanText(run.scratch.threadSubjectId || run.subjectId);
  return subject.startsWith(`agentic-flow:${PROPOSAL_FLOW_ID}:`) ? subject.slice(`agentic-flow:${PROPOSAL_FLOW_ID}:`.length) : "";
}
async function readProposal(run: AgentRun, args: JsonObject) {
  const ctx = auth(run);
  const id = documentIdOf(run, args);
  if (!id) throw new Error("Say which document (document_id).");
  const document = await readDocumentInstance(ctx.orgId, id);
  requireDocumentDepartmentAccess(ctx, document, PERMISSION);
  return { ctx, id, document };
}
const number = (value: unknown) => { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; };
const round = (value: number) => Math.round(value * 100) / 100;
export function proposalMeasurementRows(measurements: JsonObject) {
  return PROPOSAL_MEASUREMENTS.filter(([key]) => number(measurements[key]) > 0).map(([key, label, unit]) => ({ key, label, value: round(number(measurements[key])), unit }));
}
/** The lines as the agent reads them: one row per line, in the order of the document, with what it costs. */
function linesOf(items: unknown[]) {
  const rows: JsonObject[] = [];
  const visit = (list: unknown[], depth: number) => list.map(asObject).forEach((item) => {
    const selection = asObject(item.selection), mode = cleanText(selection.mode) || "fixed";
    rows.push({ id: cleanText(item.id), name: cleanText(item.display_name || item.name), depth, quantity: number(item.quantity), unit: cleanText(item.unit), unit_price: number(item.unit_price ?? item.base_price),
      ...(mode !== "fixed" ? { pick: mode === "choice" ? `option of ${cleanText(selection.group_title || selection.group_id)}` : "optional", selected: scopeItemSelected(item) } : {}),
      amount: moneyDisplay(scopeItemPriceResult(item).amount_cents) });
    if (Array.isArray(item.children)) visit(item.children, depth + 1);
  });
  visit(items, 0);
  return rows;
}
function summary(document: JsonObject) {
  const params = asObject(document.params), items = Array.isArray(params.scope_items) ? params.scope_items : [];
  const total = proposalScopeTotalCents({ root_items: items });
  return { title: cleanText(document.title), status: cleanText(document.status) || "draft", lines: linesOf(items).length, total: moneyDisplay(total), total_cents: total };
}
function previewRender(run: AgentRun, document: JsonObject, open = true) {
  const shown = summary(document);
  pushWidgetRender(run, { widget: "preview", open, inline: true, title: shown.title || "Proposal", rows: [{ label: "Total", value: shown.total }, { label: "Lines", value: String(shown.lines) }] });
}
/** Same as the documents app's applyScopePieceMetadata: the piece a root came from, its choice groups kept apart per piece. */
function pieceRoot(root: JsonObject, piece: JsonObject, index: number) {
  const templateId = cleanText(piece.template_id || piece.id), pieceId = cleanText(piece.id) || `piece_${templateId}_${index}`;
  root.scope_piece_id = pieceId;
  root.scope_template_id = templateId;
  root.display_name = cleanText(piece.name) || cleanText(root.display_name || root.name) || "Project piece";
  root.name = root.display_name;
  if (cleanText(piece.color)) root.scope_color = cleanText(piece.color);
  const prefix = (item: JsonObject) => {
    const selection = asObject(item.selection);
    if (cleanText(selection.group_id) && !String(selection.group_id).includes(":")) item.selection = { ...selection, group_id: `${pieceId}:${selection.group_id}` };
    (Array.isArray(item.children) ? item.children : []).map(asObject).forEach(prefix);
  };
  prefix(root);
  return root;
}
/** The stamp the Line items step compares to know the lines follow these measurements (firstmate-doc-workflow.js stampOf). */
const stampOf = (value: JsonObject) => JSON.stringify(Object.keys(value).sort().map((key) => [key, value[key]]));
function choiceCount(items: unknown[]) {
  const groups = new Map<string, number>();
  let optional = 0;
  const visit = (list: unknown[]) => list.map(asObject).forEach((item) => {
    const selection = asObject(item.selection);
    if (cleanText(selection.mode) === "choice" && cleanText(selection.group_id)) groups.set(cleanText(selection.group_id), (groups.get(cleanText(selection.group_id)) || 0) + 1);
    if (cleanText(selection.mode) === "optional") optional += 1;
    if (Array.isArray(item.children)) visit(item.children);
  });
  visit(items);
  return [...groups.values()].filter((count) => count > 1).length + optional;
}

/** Generates the draft's lines from its measurements and the organization's price book, and saves them. */
export async function generateProposalLines(run: AgentRun, args: JsonObject) {
  const { ctx, id, document } = await readProposal(run, args);
  if (LOCKED.includes(cleanText(document.status))) throw new Error("This proposal was sent and signed or closed: amend it with a change order instead.");
  const params = asObject(document.params), measurements = asObject(params.measurements);
  if (!(number(measurements.roofSquares) > 0)) throw new Error("This proposal has no roof area yet: enter the measurements first (proposal_builder_measurements), or order a roof report.");
  const pieces = (Array.isArray(params.scope_pieces) && params.scope_pieces.length ? params.scope_pieces : DEFAULT_PIECES).map(asObject);
  const catalog = (await readOrganizationPricebook(ctx.orgId)).catalog;
  const variant = cleanText(args.variant);
  const roots: JsonObject[] = [], skipped: string[] = [];
  for (const [index, piece] of pieces.entries()) {
    const templateId = cleanText(piece.template_id || piece.id);
    if (!scopeGenerationSupports(templateId)) { skipped.push(cleanText(piece.name) || templateId); continue; }
    roots.push(pieceRoot(generatePieceScope(catalog, templateId, measurements, templateId === "roof_replacement" ? variant : ""), piece, index));
  }
  if (!roots.length) throw new Error(`Your default configuration cannot price ${skipped.join(", ") || "this work"} yet: add lines by hand.`);
  const saved = await patchDocumentInstance(ctx.orgId, id, { params: { scope_items: roots, scope_generated_from: stampOf(measurements), customer_choice_count: choiceCount(roots) } }, ctx);
  run.changeLog.push(`Generated the proposal's lines from your default configuration.`);
  previewRender(run, saved);
  return { saved, skipped };
}

const read = { effect: "read" as const };
function tool(name: string, description: string, properties: JsonObject, required: string[], effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return { name, description, parameters: { type: "object", properties, required, additionalProperties: false }, permission: PERMISSION, ...(effect === "read" ? { publication: read } : {}),
    async execute(run, args, key) { try { return await execute(run, args, key); } catch (error) { return toolError(errorMessage(error)); } } };
}
const documentId = { type: "string", description: "The proposal's document id. Default: the one this conversation is about." };

export const proposalBuilderTools: AgentTool[] = [
  tool("proposal_builder_read", "A draft proposal as the proposal builder sees it: its roof measurements, the work it prices, its lines (id, name, quantity, unit, unit price, which are options) and its total.", { document_id: documentId }, [], "read", async (run, args) => {
    const { document } = await readProposal(run, args);
    const params = asObject(document.params);
    return { ...summary(document), measurements: proposalMeasurementRows(asObject(params.measurements)), work: (Array.isArray(params.scope_pieces) && params.scope_pieces.length ? params.scope_pieces : DEFAULT_PIECES).map(asObject).map((piece) => cleanText(piece.name || piece.template_id)),
      line_items: linesOf(Array.isArray(params.scope_items) ? params.scope_items : []).slice(0, 120) };
  }),
  tool("proposal_builder_measurements", "Correct a draft proposal's roof measurements (they came from the project's roof report). Then generate again so the lines follow.", {
    document_id: documentId,
    values: { type: "object", description: `Measurements to set, by key: ${PROPOSAL_MEASUREMENTS.map(([key, label, unit]) => `${key} (${label}, ${unit})`).join(", ")}.`, additionalProperties: { type: "number" } }
  }, ["values"], "write", async (run, args) => {
    const { ctx, id, document } = await readProposal(run, args);
    const known = new Set(PROPOSAL_MEASUREMENTS.map(([key]) => key));
    const values = Object.fromEntries(Object.entries(asObject(args.values)).filter(([key, value]) => known.has(key) && Number.isFinite(Number(value)) && Number(value) >= 0).map(([key, value]) => [key, Number(value)]));
    if (!Object.keys(values).length) return toolError(`Name at least one of ${[...known].join(", ")}.`);
    const saved = await patchDocumentInstance(ctx.orgId, id, { params: { measurements: { ...asObject(asObject(document.params).measurements), ...values } } }, ctx);
    run.changeLog.push("Changed the proposal's measurements.");
    pushWidgetRender(run, { widget: "measurements", open: true });
    return { ok: true, measurements: proposalMeasurementRows(asObject(asObject(saved.params).measurements)) };
  }),
  tool("proposal_builder_generate", "Generate a draft proposal's lines from its measurements with the organization's default configuration (its price book's roof replacement and the products it offers), replacing the lines it has. Shows the preview.", {
    document_id: documentId,
    variant: { type: "string", enum: ["", "options"], description: "\"options\" prices the roof as Good / Better / Best packages the customer picks from. Default: one roof with product choices." }
  }, [], "write", async (run, args) => {
    const { saved, skipped } = await generateProposalLines(run, args);
    return { ok: true, ...summary(saved), ...(skipped.length ? { not_priced: skipped } : {}) };
  }),
  tool("proposal_builder_lines", "Change a draft proposal's lines: quantity, unit price (dollars), name, pick an option or not, remove a line, or add one. Shows the preview.", {
    document_id: documentId,
    changes: { type: "array", items: { type: "object", properties: {
      line_id: { type: "string" }, quantity: { type: "number" }, unit_price: { type: "number" }, name: { type: "string" }, selected: { type: "boolean" }, remove: { type: "boolean" }
    }, required: ["line_id"], additionalProperties: false }, description: "Changes to lines by their id (from proposal_builder_read)." },
    add: { type: "array", items: { type: "object", properties: { name: { type: "string" }, quantity: { type: "number" }, unit: { type: "string" }, unit_price: { type: "number" }, description: { type: "string" } }, required: ["name"], additionalProperties: false }, description: "New lines, added at the end." }
  }, [], "write", async (run, args) => {
    const { ctx, id, document } = await readProposal(run, args);
    const items = structuredClone(Array.isArray(asObject(document.params).scope_items) ? asObject(document.params).scope_items : []) as JsonObject[];
    const missing: string[] = [];
    for (const change of (Array.isArray(args.changes) ? args.changes : []).map(asObject)) {
      const target = cleanText(change.line_id);
      let found = false;
      const visit = (list: JsonObject[]): JsonObject[] => list.flatMap((item) => {
        if (cleanText(item.id) === target) {
          found = true;
          if (change.remove === true) return [];
          if (Number.isFinite(Number(change.quantity)) && change.quantity !== undefined) { item.quantity = Math.max(0, Number(change.quantity)); item.manual_quantity = true; }
          if (Number.isFinite(Number(change.unit_price)) && change.unit_price !== undefined) { item.unit_price = Math.max(0, Number(change.unit_price)); item.base_price = item.unit_price; }
          if (cleanText(change.name)) { item.name = cleanText(change.name); item.display_name = item.name; }
          if (typeof change.selected === "boolean" && cleanText(asObject(item.selection).mode) !== "fixed") {
            const selection = asObject(item.selection);
            // One option of a choice group at a time.
            if (change.selected && cleanText(selection.mode) === "choice") for (const other of list) { const own = asObject(other.selection); if (other !== item && cleanText(own.group_id) === cleanText(selection.group_id)) other.selection = { ...own, selected: false }; }
            item.selection = { ...selection, selected: change.selected };
          }
        }
        if (Array.isArray(item.children)) item.children = visit(item.children.map(asObject));
        return [item];
      });
      items.splice(0, items.length, ...visit(items));
      if (!found) missing.push(target);
    }
    for (const line of (Array.isArray(args.add) ? args.add : []).map(asObject)) {
      const host = items.length ? asObject(items[items.length - 1]) : null;
      const added = { id: scopeId(), type: "scope_item", name: cleanText(line.name), display_name: cleanText(line.name), description: cleanText(line.description), unit: cleanText(line.unit) || "ea", quantity: Math.max(0, number(line.quantity) || 1), unit_price: Math.max(0, number(line.unit_price)), base_price: Math.max(0, number(line.unit_price)), selection: { mode: "fixed", selected: true } };
      if (host && Array.isArray(host.children)) host.children.push(added); else items.push(added);
    }
    const saved = await patchDocumentInstance(ctx.orgId, id, { params: { scope_items: items, customer_choice_count: choiceCount(items) } }, ctx);
    run.changeLog.push("Changed the proposal's lines.");
    previewRender(run, saved);
    return { ok: true, ...summary(saved), ...(missing.length ? { not_found: missing } : {}) };
  })
];

export const proposalBuilderInstructions = `## Proposals
proposal_builder_read reads a draft proposal (measurements, lines, total); proposal_builder_measurements corrects its measurements, proposal_builder_generate prices it from the organization's default configuration, and proposal_builder_lines changes its lines. Talk about them in plain words: never ids or JSON.`;

/*
 * Canned answers: the opening's shingle roof (the default configuration prices a shingled roof replacement), and from
 * a preview, sending, presenting or downloading it. Every other reply goes to the model.
 */
const AFTER_PREVIEW = ["Looks good, send it to the customer", "Present it to the customer", "Download it", "Change something"];
registerAgenticPresets(PROPOSAL_FLOW_ID, async (run, said) => {
  const words = said.toLowerCase();
  if (words === "it's a shingle roof" || words === "shingle roof") {
    try {
      const { saved } = await generateProposalLines(run, {});
      const shown = summary(saved);
      replyOptions(run, AFTER_PREVIEW, "Or tell me what to change...");
      return { content: `I generated a proposal from your default configuration: ${shown.lines} lines, ${shown.total} in all. Here's your preview. What do you think?` };
    } catch (error) {
      run.renders = []; run.changeLog = [];
      pushWidgetRender(run, { widget: "measurements", open: true });
      replyOptions(run, [], "Tell me the measurements, or what to do...");
      return { content: `I couldn't generate it yet: ${errorMessage(error).replace(/\.$/, "")}.` };
    }
  }
  if (["looks good, send it to the customer", "looks good, send it", "send it to the customer", "send it", "send it instead"].includes(words)) {
    pushWidgetRender(run, { widget: "send", open: true });
    replyOptions(run, ["Present it instead", "Download it"], "Or tell me what to change first...");
    return { content: "Here's the send screen on the right: check who it goes to and the message, then press Send." };
  }
  if (["present it to the customer", "present it", "present it instead"].includes(words)) {
    pushWidgetRender(run, { widget: "present", open: true });
    replyOptions(run, ["Send it instead", "Change something"], "Or tell me what to change first...");
    return { content: "Here's the presentation on the right: check what it shows, then press Launch presentation." };
  }
  if (words === "download it" || words === "print it") {
    const { document } = await readProposal(run, {});
    previewRender(run, document);
    replyOptions(run, ["Looks good, send it to the customer", "Present it to the customer"], "Or tell me what to change...");
    return { content: "The preview on the right has Download and Print in its top left corner." };
  }
  return null;
});

export { asObject as proposalObject };
