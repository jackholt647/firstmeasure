// The proposal builder's tools (GP-317): Generate Proposal is an agentic flow (`flow_template/proposal_generate`,
// docs/architecture/flows.md, "Agentic flows") played beside a draft proposal in the documents app. These are ordinary
// assistant tools that name the document they work on: read it, correct its measurements, generate its lines from the
// organization's default configuration (the same price book generation the stepped workflow's Line items step runs,
// pricebook/scope-generation.ts) and change lines. Every write is a patch of the draft (patchDocumentInstance), so the
// document's history, department access and signing locks apply, and the workspace's preview shows the document itself.
// The opening's "shingle roof" reply, and sending or presenting from a preview, are canned answers (GP-315).

import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { generatePieceScope, quantityFromBase, quantityRounding, roundQuantity, scopeGenerationSupports } from "../pricebook/scope-generation.js";
import { readOrganizationPricebook } from "../pricebook/storage.js";
import { moneyDisplay, proposalScopeTotalCents, scopeId, scopeItemSelected, scopeItemPriceResult } from "../proposals/scope.js";
import { closeWidgetRender, parseAgenticSubject, pushNextRender, pushWidgetRender, registerAgenticDone, registerAgenticFollowUps, registerAgenticOpening, registerAgenticPresets, registerAgenticSubflowDone, replyOptions, uploadOfferRender } from "../flows/agentic.js";
import { defaultScheduleParams, deliveryAgain, deliveryNext, deliveryStepOf, ESIGN, esignOff, esignOn, isSending, proposalDeliveryState, saveSendMode, SCHEDULE_REPLIES, scheduleQuestion, scheduleStillToAsk, scheduleWords, SEND_MODE, setProposalSchedule, startSending, type SchedulePayment } from "./proposal-delivery.js";
import { PAYMENTS_SUBMITTED, paymentsSubmitted } from "../payments/agent-setup.js";
import { readCompanyProfile } from "../company-profile/profile.js";
import { setUpProposals } from "./setup-assistant.js";
import { listAssistantMemories, saveAssistantMemory } from "../assistant/personalization.js";
import { presendQuestion } from "./editing-assistant.js";
import { agentDocumentWrite, announceDocumentWork } from "./agent-turn.js";
import { changeProposalWording, documentSetupApplied, markProposalWordingReviewed, proposalWording, proposalWordingReviewed, readDocumentSetup } from "./setup.js";
import { userPublicationContext } from "../platform/publication/context.js";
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
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  return parsed?.flowId === PROPOSAL_FLOW_ID ? parsed.record : "";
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
  const params = asObject(document.params), saved = asObject(params.measurements);
  // A part of the roof priced apart (a flat section) is left out of the default lines (`measurements` override).
  const measurements = { ...saved, ...asObject(args.measurements) };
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
  for (const line of (Array.isArray(args.extra_lines) ? args.extra_lines : []).map(asObject)) roots.push({ id: scopeId(), type: "scope_item", unit: "sq", selection: { mode: "fixed", selected: true }, ...line });
  // The company's usual payment schedule goes on every proposal it makes (GP-393), unless this one has its own.
  const schedule = await defaultScheduleParams(ctx.orgId, document).catch(() => ({}));
  const written = await agentDocumentWrite(run, id, () => patchDocumentInstance(ctx.orgId, id, { params: { scope_items: roots, scope_generated_from: stampOf(saved), customer_choice_count: choiceCount(roots), ...schedule } }, ctx));
  run.changeLog.push(`Generated the proposal's lines from your default configuration.`);
  previewRender(run, written);
  return { saved: written, skipped, roots };
}

/** The price book item a line names: the same name, else the one item whose name holds it. */
function priceBookItem(items: JsonObject[], name: string) {
  const wanted = name.toLowerCase();
  if (!wanted) return null;
  const exact = items.find((item) => cleanText(item.name).toLowerCase() === wanted);
  if (exact) return exact;
  const partial = items.filter((item) => cleanText(item.name).toLowerCase().includes(wanted));
  return partial.length === 1 ? partial[0] : null;
}

const read = { effect: "read" as const };
function tool(name: string, description: string, properties: JsonObject, required: string[], effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return { name, description, parameters: { type: "object", properties, required, additionalProperties: false }, permission: PERMISSION, ...(effect === "read" ? { publication: read } : {}),
    async execute(run, args, key) {
      // The open preview shows the assistant is working on this proposal (agent-turn.ts, GP-373).
      try { announceDocumentWork(run, documentIdOf(run, asObject(args))); } catch { /* never in the way */ }
      try { return await execute(run, args, key); } catch (error) { return toolError(errorMessage(error)); }
    } };
}
const documentId = { type: "string", description: "The proposal's document id. Default: the one this conversation is about." };

export const proposalBuilderTools: AgentTool[] = [
  tool("proposal_builder_read", "A draft proposal as the proposal builder sees it: its roof measurements, the work it prices, its lines (id, name, quantity, unit, unit price, which are options) and its total.", { document_id: documentId }, [], "read", async (run, args) => {
    const { document } = await readProposal(run, args);
    const params = asObject(document.params);
    const remembered = (await listAssistantMemories(run.ctx!.orgId, run.ctx!.userId).catch(() => [] as unknown[])).map(asObject).map((entry) => cleanText(entry.content)).filter((text) => text.startsWith("Proposals: ")).map((text) => text.slice(11));
    return { ...summary(document), roof: roofShape(asObject(params.measurements)), ...(remembered.length ? { remembered_defaults: remembered } : {}), measurements: proposalMeasurementRows(asObject(params.measurements)), work: (Array.isArray(params.scope_pieces) && params.scope_pieces.length ? params.scope_pieces : DEFAULT_PIECES).map(asObject).map((piece) => cleanText(piece.name || piece.template_id)),
      payment_schedule: scheduleWords(params.payment_schedule) || "none",
      line_items: linesOf(Array.isArray(params.scope_items) ? params.scope_items : []).slice(0, 120) };
  }),
  tool("proposal_builder_remember", "Remember a proposal default for next time, after the person says yes to keeping a change (e.g. \"Good, better, best: GAF Timberline NS, HDZ, UHDZ\" or \"Flat sections are TPO\"). Shows \"Remembered for next time\" under your reply.", {
    note: { type: "string", description: "The default in a short sentence." }
  }, ["note"], "write", async (run, args) => {
    const ctx = auth(run), note = cleanText(args.note).slice(0, 400);
    if (!note) return toolError("Say what to remember.");
    await saveAssistantMemory(ctx.orgId, ctx.userId, `Proposals: ${note}`);
    run.changeLog.push(`Remembered for next time: ${note}`);
    return { ok: true, remembered: note };
  }),
  tool("proposal_builder_measurements", "Correct a draft proposal's roof measurements (they came from the project's roof report). Then generate again so the lines follow.", {
    document_id: documentId,
    values: { type: "object", description: `Measurements to set, by key: ${PROPOSAL_MEASUREMENTS.map(([key, label, unit]) => `${key} (${label}, ${unit})`).join(", ")}.`, additionalProperties: { type: "number" } }
  }, ["values"], "write", async (run, args) => {
    const { ctx, id, document } = await readProposal(run, args);
    const known = new Set(PROPOSAL_MEASUREMENTS.map(([key]) => key));
    const values = Object.fromEntries(Object.entries(asObject(args.values)).filter(([key, value]) => known.has(key) && Number.isFinite(Number(value)) && Number(value) >= 0).map(([key, value]) => [key, Number(value)]));
    if (!Object.keys(values).length) return toolError(`Name at least one of ${[...known].join(", ")}.`);
    const saved = await agentDocumentWrite(run, id, () => patchDocumentInstance(ctx.orgId, id, { params: { measurements: { ...asObject(asObject(document.params).measurements), ...values } } }, ctx));
    run.changeLog.push("Changed the proposal's measurements.");
    pushWidgetRender(run, { widget: "measurements", open: true });
    return { ok: true, measurements: proposalMeasurementRows(asObject(asObject(saved.params).measurements)) };
  }),
  tool("proposal_builder_generate", "Generate a draft proposal's lines from its measurements with the organization's default configuration (its price book's roof replacement and the products it offers), replacing the lines it has. Squares and feet come out after waste, rounded up to whole numbers. Shows the preview.", {
    document_id: documentId,
    variant: { type: "string", enum: ["", "options"], description: "\"options\" prices the roof as Good / Better / Best packages the customer picks from. Default: one roof with product choices." }
  }, [], "write", async (run, args) => {
    const { saved, skipped } = await generateProposalLines(run, args);
    return { ok: true, ...summary(saved), ...(skipped.length ? { not_priced: skipped } : {}) };
  }),
  tool("proposal_builder_lines", "Change a draft proposal's lines: quantity, unit price (dollars), name, pick an option or not, remove a line, or add one. A new line in squares or feet is rounded up to a whole number: add the waste first. A new line with no unit price takes its price (and unit) from the organization's price book when an item there has its name; the answer lists the new lines that still have no price. On a proposal with no lines, adding them builds it by line items, with no measurements needed. Shows the preview.", {
    document_id: documentId,
    changes: { type: "array", items: { type: "object", properties: {
      line_id: { type: "string" }, quantity: { type: "number" }, unit_price: { type: "number" }, name: { type: "string" }, selected: { type: "boolean" }, remove: { type: "boolean" }
    }, required: ["line_id"], additionalProperties: false }, description: "Changes to lines by their id (from proposal_builder_read)." },
    add: { type: "array", items: { type: "object", properties: { name: { type: "string" }, quantity: { type: "number" }, unit: { type: "string" }, unit_price: { type: "number" }, description: { type: "string" } }, required: ["name"], additionalProperties: false }, description: "New lines, added at the end. Leave unit_price out to price a line from the price book." }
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
    const adding = (Array.isArray(args.add) ? args.add : []).map(asObject);
    // A line written without a price (a proposal by line items, GP-388): the price book's item of that name prices it.
    const catalog = adding.some((line) => line.unit_price === undefined) ? ((await readOrganizationPricebook(ctx.orgId)).catalog.items || []) as unknown as JsonObject[] : [];
    const unpriced: string[] = [];
    for (const line of adding) {
      const host = items.length ? asObject(items[items.length - 1]) : null;
      const match = line.unit_price === undefined ? priceBookItem(catalog, cleanText(line.name)) : null;
      const price = Math.max(0, number(line.unit_price ?? match?.unit_price ?? match?.base_price));
      if (line.unit_price === undefined && !(price > 0)) unpriced.push(cleanText(line.name));
      const unit = cleanText(line.unit) || cleanText(match?.unit) || "ea", rounding = quantityRounding(unit);
      const added = { id: scopeId(), type: "scope_item", name: cleanText(line.name), display_name: cleanText(line.name), description: cleanText(line.description), unit, quantity: rounding.mode === "up" ? roundQuantity(Math.max(0, number(line.quantity) || 1), rounding) : Math.max(0, number(line.quantity) || 1), unit_price: price, base_price: price, ...(cleanText(match?.id) ? { pricebook_ref: { item_id: cleanText(match?.id) } } : {}), selection: { mode: "fixed", selected: true } };
      if (host && Array.isArray(host.children)) host.children.push(added); else items.push(added);
    }
    const saved = await agentDocumentWrite(run, id, () => patchDocumentInstance(ctx.orgId, id, { params: { scope_items: items, customer_choice_count: choiceCount(items) } }, ctx));
    run.changeLog.push("Changed the proposal's lines.");
    previewRender(run, saved);
    return { ok: true, ...summary(saved), ...(missing.length ? { not_found: missing } : {}), ...(unpriced.length ? { no_price: unpriced } : {}) };
  }),
  tool("proposal_builder_wording", "The wording every proposal starts with (the organization's own proposal template): its title and sections, each a heading and its text. With no changes it reads them. changes rewrites text by node id (the whole new text, paragraphs separated by blank lines), remove takes out sections, add puts in new ones; the template is published again with nothing else changed and this proposal follows it, as every proposal after it will. Shows the preview.", {
    document_id: documentId,
    changes: { type: "object", description: "New text by node id (a section's heading or text, from reading).", additionalProperties: { type: "string" } },
    remove: { type: "array", items: { type: "string" }, description: "Sections to take out, by section id (only removable ones)." },
    add: { type: "array", items: { type: "object", properties: { after: { type: "string", description: "The section id it goes after." }, heading: { type: "string" }, text: { type: "string" } }, required: ["after", "text"], additionalProperties: false }, description: "New sections." }
  }, [], "write", async (run, args) => {
    const ctx = auth(run);
    const read = async () => {
      const wording = await proposalWording(ctx.orgId);
      const textOf = (id: string) => wording.fields.find((field) => field.node_id === id)?.text ?? "";
      return { template_id: wording.template_id, sections: wording.sections.map((section) => ({ section_id: section.id, ...(section.title ? { title: true } : {}),
        heading: section.heading ? { node_id: section.heading, text: textOf(section.heading) } : null, text: section.texts.map((id) => ({ node_id: id, text: textOf(id) })), removable: section.removable })) };
    };
    const changes = Object.fromEntries(Object.entries(asObject(args.changes)).filter(([, value]) => typeof value === "string").map(([key, value]) => [cleanText(key), String(value).trim()]).filter(([key]) => key));
    const removed = (Array.isArray(args.remove) ? args.remove : []).map(cleanText).filter(Boolean);
    const added = (Array.isArray(args.add) ? args.add : []).map(asObject).filter((entry) => cleanText(entry.after) && (cleanText(entry.text) || cleanText(entry.heading)));
    if (!Object.keys(changes).length && !removed.length && !added.length) return { ok: true, ...(await read()) };
    if (!hasPermission(ctx, "manage_company_settings")) return toolError("Changing the wording on every proposal needs permission to manage company settings: change this proposal's own text instead (document_edit_text).");
    const stamp = Date.now().toString(36), copy: Record<string, string> = { ...changes }, sections = { removed, added: [] as { id: string; after: string }[] };
    added.forEach((entry, at) => {
      const id = `wording_${stamp}_${at}`;
      sections.added.push({ id, after: cleanText(entry.after) });
      if (cleanText(entry.heading)) copy[`${id}_h`] = cleanText(entry.heading);
      if (cleanText(entry.text)) copy[`${id}_t`] = String(entry.text).trim();
    });
    const result = await changeProposalWording(userPublicationContext(ctx, { executionKind: "agent", mode: "command" }), ctx, { copy, copy_sections: sections });
    await markProposalWordingReviewed(ctx.orgId, ctx.userId).catch(() => null);
    run.changeLog.push("Changed the wording on your proposals, this one and every one after it.");
    // This draft follows the template just published, as every new proposal will.
    const { id, document } = await readProposal(run, args);
    const templateId = cleanText(result.template_id), follows = cleanText(asObject(document.template_ref).template_id) === templateId && cleanText(document.status || "draft") === "draft";
    const saved = follows ? await agentDocumentWrite(run, id, () => patchDocumentInstance(ctx.orgId, id, { template_ref: { template_id: templateId } }, ctx)) : document;
    previewRender(run, saved);
    return { ok: true, ...(follows ? {} : { this_proposal: "Uses another template or has left draft, so it keeps its own wording: change its text with document_edit_text if they want it here too." }), ...(await read()) };
  }),
  // Delivering it (GP-393, proposal-delivery.ts): the payment schedule, then what is asked before sending, step by step.
  tool("proposal_builder_payment_schedule", "Set a proposal's payment schedule from what the person says (\"25% down and the rest when it's done\", \"a $2,000 deposit, then 50% at start\"). Each payment is a percent of the total or an amount, due at signing, when the work starts, when it's done, or on a date; percentages alone must add up to 100. By default it is also kept as the company's usual schedule for every proposal from now on (only_this_proposal when they say it's just for this one). Answers the schedule in words and, when they are sending it, the next step to say.", {
    document_id: documentId,
    payments: { type: "array", items: { type: "object", properties: {
      label: { type: "string", description: "Optional: e.g. Deposit, Materials, Final payment." }, percent: { type: "number", description: "Percent of the total." }, amount: { type: "number", description: "Dollars, when it is a fixed amount." },
      when: { type: "string", enum: ["signing", "start", "completion", "date", "manual"] }, date: { type: "string", description: "YYYY-MM-DD, with when: date." }
    }, additionalProperties: false }, description: "The payments in order." },
    only_this_proposal: { type: "boolean", description: "True when it is only for this proposal, not their usual schedule." }
  }, ["payments"], "write", async (run, args) => {
    const { ctx, id, document } = await readProposal(run, args);
    if (LOCKED.includes(cleanText(document.status))) return toolError("This proposal was sent and signed or closed: its schedule cannot change now.");
    const onlyThis = args.only_this_proposal === true || !hasPermission(ctx, "manage_company_settings");
    const { saved, words } = await setProposalSchedule(run, ctx, id, (Array.isArray(args.payments) ? args.payments : []).map(asObject) as SchedulePayment[], { onlyThis });
    previewRender(run, saved);
    const sending = await isSending(ctx.orgId, id);
    const next = sending ? await deliveryNext(run, ctx, id) : null;
    // Not sending yet (GP-396: a schedule typed at the first preview): back to the preview's question, not on to sending.
    if (!next) replyOptions(run, AFTER_PREVIEW, "Or tell me what else to change...");
    return { ok: true, schedule: words, kept_as_default: !onlyThis, ...(onlyThis && args.only_this_proposal !== true ? { not_default: "They may not change company settings, so it is on this proposal only." } : {}),
      ...(next ? { next_step: next.content, note: "Say one short line that you updated it (and that you'll use it from now on, when kept as the default), then next_step as written: its replies are already shown." }
        : { next_step: "Anything else you'd like to change, or does the rest look good?", note: "They have not asked to send it: say one short line that you updated it (and that you'll use it from now on, when kept as the default), then next_step; its replies are already shown. Do not call proposal_builder_delivery until they ask to send it." }) };
  }),
  tool("proposal_builder_delivery", "Before sending a proposal: where its delivery stands (payment schedule, payments set up or not, e-signature, portal link or PDF) and, with next, the next thing to ask (each is asked once, in order: the usual payment schedule, payments, e-signature, how to send it), else the send screen. Call it with next when they want to send it, and again after you handled an answer in your own words. e_signature is their answer to the e-signature question (on checks that their notifications will tell them when it is signed). After you answered a side question in the middle of a step (a fee, who the partner is), call it with again: the open question is asked again with its replies. send_mode keeps how they send proposals from now on.", {
    document_id: documentId,
    next: { type: "boolean", description: "Say the next step: its line and replies are put under your reply." },
    again: { type: "boolean", description: "Ask the open question again (after a side question): its line and replies are put under your reply." },
    e_signature: { type: "string", enum: ["on", "off"], description: "Their answer to the e-signature question: on (keep it, and check their notifications for a signed proposal) or off. Goes on to the next step." },
    send_mode: { type: "string", enum: ["portal", "pdf"], description: "Optional: a link to the customer portal alone, or the link with the PDF attached, from now on. The link always goes (it is where they sign): there is no PDF without it." }
  }, [], "write", async (run, args) => {
    const { ctx, id, document } = await readProposal(run, args);
    const mode = cleanText(args.send_mode);
    if (mode === "portal" || mode === "pdf") {
      if (!hasPermission(ctx, "manage_company_settings")) return toolError("Changing how proposals are sent needs permission to manage company settings: they can choose for this one in the send screen.");
      await saveSendMode(ctx, mode);
      run.changeLog.push(mode === "pdf" ? "Proposals now go with the PDF attached and the portal link." : "Proposals now go as a link to your customer portal.");
    }
    // GP-396: what was saved, in words, so a "PDF only" is never said: the link goes on every proposal, it is where they sign.
    const sends = mode === "pdf" ? { sends: "The PDF attached and the link to the customer portal: the link always goes, since it is where they sign (and pay). Say that; never say it goes without the link." } : mode === "portal" ? { sends: "A link to the customer portal, without the PDF attached." } : {};
    const said = (next: { content: string }) => ({ ok: true, ...sends, say: next.content, note: "Say `say` word for word (you may lead with one short line of your own); its replies are already shown. Never say it was sent: they press Send." });
    // Their answer to the e-signature question, as a tap on its replies is answered (the notification check when on).
    if (cleanText(args.e_signature) === "on" || cleanText(args.e_signature) === "off") {
      await startSending(ctx, id);
      return said(cleanText(args.e_signature) === "on" ? await esignOn(run, ctx, id) : await esignOff(run, ctx, id));
    }
    if (args.again === true) return said(await deliveryAgain(run, ctx, id));
    if (args.next === true) {
      await startSending(ctx, id);
      return said(await deliveryNext(run, ctx, id));
    }
    return { ok: true, ...(await proposalDeliveryState(run, ctx, document)) };
  })

];

export const proposalBuilderInstructions = `## Proposals
proposal_builder_read reads a draft proposal (measurements, lines, total); proposal_builder_measurements corrects its measurements, proposal_builder_generate prices it from the organization's default configuration, and proposal_builder_lines changes its lines. Talk about them in plain words: never ids or JSON.
proposal_builder_wording reads and changes the wording every proposal starts with (their proposal template's sections): a change there is on this proposal and every one after it, while document_edit_text changes only this one. The first proposal goes over the wording once, after its style: when they say what to change, or say they changed it in the document (read it with document_read and carry their words over), use proposal_builder_wording. To match a proposal or contract they upload, read it, then put its wording into the matching sections, add sections it has that theirs lack and remove ones it leaves out only if they say so; then say in one short line what you changed.
A proposal by line items (GP-388): only when the person asks for it themselves (an estimate without measurements, "just do it by line items"; never offer it as a suggested reply), build it from lines you write: skip the measurements, the report order and the first-time proposal setup, add the lines with proposal_builder_lines (a line with no price is priced from their price book; ask what they charge for any it lists as having no price), and never generate from measurements on it unless they give you measurements and ask. In the Generate Proposal workspace they can also type the lines into its line items widget.
Delivering it (GP-393): when they want to send it, call proposal_builder_delivery with next and say what it answers: it asks, once each, their usual payment schedule (kept as the default for every proposal), payments (set them up in the payments form, skip, or a reminder tomorrow; waiting for approval goes without the payment link), the e-signature (they sign from the link; you let them know when it is signed, so their notifications must be on) and, the first time, a customer portal link or a PDF, then shows the send screen. When they answer one of those in their own words, do what they said (proposal_builder_payment_schedule for a schedule, proposal_builder_delivery e_signature or send_mode, the payments or notifications sub-workflow, create_agent for a reminder at another time) and, while they are sending it, call proposal_builder_delivery with next again; never before they ask to send it. When they ask something else in the middle of a step (a fee, who the partner is), answer it, then call proposal_builder_delivery with again so the question and its replies are back. A schedule they mention any time is proposal_builder_payment_schedule. They can skip any of it: then go on.
Material is bought whole: a line's squares (and feet) are the measured area plus waste, rounded up to a whole number (3.17 squares with 10% waste is 4 squares). Quote the line's quantity, never the measured area as what goes on the proposal; when you add or change a squares line yourself, add the waste and round up the same way.`;

/*
 * Canned answers: the opening's shingle roof (the default configuration prices a shingled roof replacement), and from
 * a preview, sending, presenting or downloading it. Every other reply goes to the model.
 */
const AFTER_PREVIEW = ["Looks good, send it to the customer", "Present it to the customer", "Download it", "Change something"];
const STEEP = ["Shingles", "Metal", "Tile"];
const FLAT = ["TPO", "Torch down", "PVC"];
const NO_FLAT = "We're not doing the flat section";
const asArrayOf = (value: unknown) => (Array.isArray(value) ? value : []).map(asObject);
/** The roof's steep and flat parts, in squares, from the proposal's measurements. */
function roofShape(measurements: JsonObject) {
  const total = number(measurements.roofSquares), flat = Math.min(total, Math.max(0, number(measurements.flatRoofSquares)));
  return { total: round(total), flat: round(flat), steep: round(total - flat) };
}
/*
 * The opening asks about the roof the measurements show (Jack, GP-317): the measurements first, then one question. A
 * steep roof: what kind of roof; a flat one: what kind of flat roof; a roof with both is asked about the steep part and
 * then the flat section. With no measurements it asks for them.
 */
/*
 * One flow from the first proposal on (Jack, GP-317): the setup is part of it. What it does not know yet is asked first,
 * then the proposal: the company (its type and work, with their widgets), then, the first time, how they write proposals
 * (best shot / a proposal of theirs to match / talk it through), then the roof the measurements show.
 */
const FIRST_TIME = { replies: ["Give it your best shot", "Let's talk it through"], placeholder: "Or tell me how you do your proposals...",
  upload: { label: "Upload a proposal you use", accept: ".pdf,.doc,.docx,image/*", message: "Here is a proposal we use. Match it: how it's laid out, what it includes and how it's priced. Ask me about anything unclear, then set up our proposals that way." } };
const firstTimeContent = "Looks like we haven't made a proposal before. Do you want me to give it my best shot, or do you have one I can use as a reference, or do you want to talk it through?";
async function roofQuestion(ctx: PlatformAuthContext, documentId: string) {
  const shape = roofShape(asObject(asObject((await readDocumentInstance(ctx.orgId, documentId)).params).measurements));
  if (!(shape.total > 0)) return { content: "This project has no roof measurements yet. Enter them in the measurements, or tell me the roof's size, and I'll build the proposal from them.", replies: [] as string[], placeholder: "Or tell me the roof size..." };
  if (shape.steep < 0.5) return { content: "It looks like this is a flat roof. What are we installing?", replies: FLAT, placeholder: "Or tell me what we're installing..." };
  return { content: "What kind of roof are we installing?", replies: STEEP, placeholder: "Or tell me what we're installing..." };
}
/*
 * No measurements yet (Jack, GP-342): proposals are built from the project's measurements, so the agent asks first whether
 * to order a measurement report (the agentic report order, `measurement_order`, in the same workspace) or enter them by
 * hand. It never says it pulled measurements in when there are none.
 */
const ORDER_REPORT = "Order a measurement report", ENTER_MANUALLY = "Enter them manually";
// Entering them by hand (Jack, GP-381): the widget opens only then, with a reply for when they are in and one to order a
// report after all.
const ENTERED = "I entered the measurements", ORDER_INSTEAD = "Let's just order a report";
async function manualReplies(ctx: PlatformAuthContext, documentId: string) {
  return [ENTERED, ...(await canOrderReport(ctx, documentId) ? [ORDER_INSTEAD] : [])];
}
async function canOrderReport(ctx: PlatformAuthContext, documentId: string) {
  if (!hasPermission(ctx, "order_reports") || (await can(ctx, "firstmeasure.report_orders").catch(() => true)) === false) return false;
  return !!cleanText(asObject(await readDocumentInstance(ctx.orgId, documentId).catch(() => null)).project_id);
}
async function noMeasurementsLine(ctx: PlatformAuthContext, documentId: string) {
  return await canOrderReport(ctx, documentId)
    ? { content: "We build proposals from the project's measurements, and this project doesn't have any yet. Do you want to order a measurement report, or enter them manually now?", replies: [ORDER_REPORT, ENTER_MANUALLY], placeholder: "Or tell me the roof size..." }
    : { content: "We build proposals from the project's measurements, and this project doesn't have any yet. Enter them in the measurements, or tell me the roof's size, and I'll build the proposal from them.", replies: [] as string[], placeholder: "Or tell me the roof size..." };
}
/*
 * After the first proposal's style, its wording (Jack, GP-385): the sections every proposal starts with (their proposal
 * template's), changed by telling the agent, in the document, or to match a proposal or contract of theirs, for this
 * proposal and every one after it (proposal_builder_wording). Asked once per organization: the document setup records it.
 */
const WORDING = { done: "The wording's good", placeholder: "Or tell me what to change...",
  upload: { label: "Upload a proposal or contract", accept: ".pdf,.doc,.docx,image/*", message: "Here is a proposal or contract we use. Use its wording for our proposal's sections, on this proposal and every one after it." } };
async function wordingQuestion(ctx: PlatformAuthContext) {
  if (!(await documentSetupApplied(ctx.orgId, "proposal")) || await proposalWordingReviewed(ctx.orgId).catch(() => true)) return null;
  const wording = await proposalWording(ctx.orgId).catch(() => null);
  if (!wording) return null;
  await markProposalWordingReviewed(ctx.orgId, ctx.userId).catch((error) => console.warn("[proposal-assistant] the wording could not be marked reviewed", error));
  const headings = wording.sections.filter((section) => section.heading && !section.title && section.texts.length).map((section) => wording.fields.find((field) => field.node_id === section.heading)?.text.trim() || "").filter(Boolean);
  // Short (Jack, GP-392): which sections, and the three ways to change them.
  const sections = headings.length > 1 ? `The ${headings.slice(0, -1).join(", ")} and ${headings.at(-1)} sections go on every proposal.` : headings.length ? `The ${headings[0]} section goes on every proposal.` : "A few sections go on every proposal.";
  return `Next, the wording. ${sections} Tell me what to change, edit it in the document, or upload a proposal you already use and I'll match it.`;
}
registerAgenticOpening(PROPOSAL_FLOW_ID, async (ctx, subject, lines) => {
  const id = cleanText(subject.document_id);
  if (!id) return lines;
  const profile = await readCompanyProfile(ctx.orgId);
  if (!(profile.answered as { type?: boolean }).type) return [{ content: "Let's get set up." }, { content: "Before we get started, I need to know what kind of company you are. Select one from the list, or let me know in the chat.", widgets: ["company_type"], composer_placeholder: "Type something that's not in the list..." }];
  const shape = roofShape(asObject(asObject((await readDocumentInstance(ctx.orgId, id)).params).measurements));
  if (!(shape.total > 0)) {
    const none = await noMeasurementsLine(ctx, id);
    return [{ content: none.content, ...(none.replies.length ? { suggested_replies: none.replies } : { widgets: ["measurements"] }), composer_placeholder: none.placeholder }];
  }
  const pulled = { content: "I pulled in the measurements for your project.", widgets: ["measurements"] };
  if (!(await documentSetupApplied(ctx.orgId, "proposal"))) return [pulled, { content: firstTimeContent, suggested_replies: FIRST_TIME.replies, composer_placeholder: FIRST_TIME.placeholder, upload: FIRST_TIME.upload }];
  const question = await roofQuestion(ctx, id);
  return [pulled, { content: question.content, ...(question.replies.length ? { suggested_replies: question.replies } : {}), composer_placeholder: question.placeholder }];
});
/**
 * Its work is done once the proposal has lines (generated) or has left draft: opened again, it asks how to edit it (GP-370).
 * A delivery question still open (GP-396: the schedule, payments, e-signature or send mode, or a sub-workflow they started)
 * is not done: opened again, it is asked again with its replies.
 */
registerAgenticDone(PROPOSAL_FLOW_ID, async (ctx, { record }, data) => {
  if (!record) return null;
  const renders = (Array.isArray(data.renders) ? data.renders : []).map(asObject);
  if (deliveryStepOf({ data }) || renders.some((render) => render.type === "reply_options" && cleanText(asObject(render.subflow).id))) return false;
  const document = asObject(await readDocumentInstance(ctx.orgId, record).catch(() => null));
  if (!cleanText(document.id)) return null;
  const items = asObject(document.params).scope_items;
  return cleanText(document.status || "draft") !== "draft" || (Array.isArray(items) && items.length > 0);
});
/** After the company widgets (the same answers as the setup's): the next unknown, then the first-time question or the roof. */
registerAgenticFollowUps(PROPOSAL_FLOW_ID, async (run, said, { previous, record }) => {
  // The payments form says when its application is submitted (GP-393): where payments stand, then on with sending.
  if (said.replace(/[.!]+$/, "").toLowerCase() === PAYMENTS_SUBMITTED.toLowerCase()) {
    const ctx = auth(run), outcome = await paymentsSubmitted(run);
    closeWidgetRender(run, "payments_setup");
    if (await isSending(ctx.orgId, record)) return deliveryNext(run, ctx, record, outcome.content);
    replyOptions(run, AFTER_PREVIEW, "Or tell me what else to change...");
    return { content: outcome.content };
  }
  const renders = Array.isArray(asObject(previous.data).renders) ? asObject(previous.data).renders as JsonObject[] : [];
  // The widget the last message asked with, never one it closed: the "Got it" that closes company_services and asks
  // about measurements with chips (no widget) must not answer every later message again (GP-359).
  const asked = cleanText(renders.filter((render) => render?.type === "agentic_widget" && !render.close).at(-1)?.widget);
  if (asked !== "company_type" && asked !== "company_services") return null;
  const ctx = auth(run), profile = await readCompanyProfile(ctx.orgId);
  const answered = profile.answered as { type?: boolean; services?: boolean };
  if ((asked === "company_type" && !answered.type) || (asked === "company_services" && !answered.services)) return null;
  const got = asked === "company_type" ? `Got it: you're ${/^[aeiou]/i.test(cleanText(profile.company_type_label)) ? "an" : "a"} ${cleanText(profile.company_type_label).toLowerCase() || "contractor"}.` : "Got it.";
  closeWidgetRender(run, "company_type");
  if (!answered.services) {
    pushWidgetRender(run, { widget: "company_services", open: true, inline: true });
    replyOptions(run, [], "Or type the work you do...");
    return { content: `${got}\n\nNext, what kinds of work do you do?` };
  }
  closeWidgetRender(run, "company_services");
  const shape = roofShape(asObject(asObject((await readDocumentInstance(ctx.orgId, record)).params).measurements));
  if (!(shape.total > 0)) {
    const none = await noMeasurementsLine(ctx, record);
    if (!none.replies.length) pushWidgetRender(run, { widget: "measurements", open: true, inline: true });
    replyOptions(run, none.replies, none.placeholder);
    return { content: `${got}\n\n${none.content}` };
  }
  pushWidgetRender(run, { widget: "measurements", open: true, inline: true });
  if (!(await documentSetupApplied(ctx.orgId, "proposal"))) {
    replyOptions(run, FIRST_TIME.replies, FIRST_TIME.placeholder);
    uploadOfferRender(run, FIRST_TIME.upload);
    return { content: `${got} I pulled in the measurements for your project.\n\n${firstTimeContent}` };
  }
  const question = await roofQuestion(ctx, record);
  replyOptions(run, question.replies, question.placeholder);
  return { content: `${got} I pulled in the measurements for your project.\n\n${question.content}` };
});
/** A sub-workflow of the delivery ended (payments skipped or submitted, notifications on or not): on with sending (GP-393). */
registerAgenticSubflowDone(PROPOSAL_FLOW_ID, async (run, { subflow, outcome }) => {
  if (subflow === "payments") closeWidgetRender(run, "payments_setup");
  if (outcome === "settings") return null;
  const { ctx, id } = await readProposal(run, {});
  if (!(await isSending(ctx.orgId, id))) return null;
  return deliveryNext(run, ctx, id);
});
registerAgenticPresets(PROPOSAL_FLOW_ID, async (run, said, { previous }) => {
  const words = said.toLowerCase();
  // A delivery step's own replies (GP-393, proposal-delivery.ts).
  const step = deliveryStepOf(previous);
  const scheduled = step === "schedule" ? Object.keys(SCHEDULE_REPLIES).find((key) => key.toLowerCase() === words) : undefined;
  if (scheduled) {
    const { ctx, id } = await readProposal(run, {});
    const onlyThis = !hasPermission(ctx, "manage_company_settings");
    const { saved } = await setProposalSchedule(run, ctx, id, SCHEDULE_REPLIES[scheduled]!, { onlyThis, label: scheduled });
    previewRender(run, saved);
    const lead = onlyThis ? "Great, I updated that on the proposal." : "Great, I updated that on the proposal, and I'll use it for your proposals from now on.";
    if (await isSending(ctx.orgId, id)) return deliveryNext(run, ctx, id, lead);
    replyOptions(run, AFTER_PREVIEW, "Or tell me what else to change...");
    return { content: `${lead} Anything else you'd like to change, or does the rest look good?` };
  }
  if (step === "esign" && (words === ESIGN.yes.toLowerCase() || words === ESIGN.no.toLowerCase())) {
    const { ctx, id } = await readProposal(run, {});
    return words === ESIGN.yes.toLowerCase() ? esignOn(run, ctx, id) : esignOff(run, ctx, id);
  }
  if (step === "send_mode" && (words === SEND_MODE.portal.toLowerCase() || words === SEND_MODE.pdf.toLowerCase())) {
    const { ctx, id } = await readProposal(run, {});
    const pdf = words === SEND_MODE.pdf.toLowerCase();
    if (hasPermission(ctx, "manage_company_settings")) await saveSendMode(ctx, pdf ? "pdf" : "portal");
    return deliveryNext(run, ctx, id, pdf ? "Got it: the PDF goes attached, and the email still has the link so they can sign it." : "Great, the portal link it is.");
  }
  const generateWith = async (args: JsonObject, note = "") => {
    try {
      const presentation = cleanText(asObject((await readDocumentSetup(auth(run).orgId)).kinds.proposal).presentation);
      const { saved, roots } = await generateProposalLines(run, { ...args, ...(presentation === "options" ? { variant: "options" } : {}) });
      const shown = summary(saved);
      // The first proposal asks about its style before anything else (GP-317).
      const styled = (await listAssistantMemories(auth(run).orgId, auth(run).userId).catch(() => [] as unknown[])).map(asObject).some((entry) => cleanText(entry.content) === "Proposals: style confirmed");
      if (!styled) {
        replyOptions(run, ["I like it", "Show me other styles"], "Or tell me what to change...");
        // Short (Jack, GP-366): on a phone it sits under the document, one message tall.
        return { content: `Here's your proposal: ${shown.total}.${note} Do you like this style?` };
      }
      if (presentation === "options") {
        // Good / better / best from the defaults, named by what each puts on the roof.
        const packages = asArrayOf(asObject(roots[0]).children).filter((item) => cleanText(asObject(item.selection).mode) === "choice");
        const named = packages.map((item) => { const shingle = asArrayOf(item.children).map((child) => cleanText(child.display_name || child.name)).find((name) => /shingle|timberline|landmark|duration|vista|presidential|grand/i.test(name)); return `${cleanText(item.display_name || item.name)}: ${shingle || "your default products"}`; });
        replyOptions(run, ["Looks good, send it to the customer", "Change the options", "Present it to the customer"], "Or tell me what to change...");
        return { content: `Here's good, better, best${named.length ? ` (${named.join("; ")})` : ""}: ${shown.total} for the one picked.${note} Want different options?` };
      }
      replyOptions(run, AFTER_PREVIEW, "Or tell me what to change...");
      return { content: `Here's your proposal: ${shown.lines} lines, ${shown.total}.${note} What do you think?` };
    } catch (error) {
      run.renders = []; run.changeLog = [];
      pushWidgetRender(run, { widget: "measurements", open: true });
      replyOptions(run, [], "Tell me the measurements, or what to do...");
      return { content: `I couldn't generate it yet: ${errorMessage(error).replace(/\.$/, "")}.` };
    }
  };
  // No measurements yet (GP-342): order the report in this workspace (the agentic report order), or enter them by hand.
  if (words === ORDER_REPORT.toLowerCase() || words === ORDER_INSTEAD.toLowerCase()) {
    const next = await pushNextRender(run, "measurement_order");
    if (!next) return null;
    return { content: "Let's order the measurement report. When it's in, we'll come back to the proposal." };
  }
  if (words === ENTER_MANUALLY.toLowerCase()) {
    pushWidgetRender(run, { widget: "measurements", open: true, inline: true });
    replyOptions(run, await manualReplies(auth(run), documentIdOf(run, {})), "Or tell me the roof size...");
    return { content: "Enter them in the measurements, or tell me the roof's size, and I'll build the proposal from them." };
  }
  // They are in (GP-381): read again, then on as with a project that had them (the first-time question, or the roof).
  if (words === ENTERED.toLowerCase()) {
    const ctx = auth(run), { id, document } = await readProposal(run, {});
    if (!(roofShape(asObject(asObject(document.params).measurements)).total > 0)) {
      pushWidgetRender(run, { widget: "measurements", open: true });
      replyOptions(run, await manualReplies(ctx, id), "Or tell me the roof size...");
      return { content: "I don't see a roof area yet. Enter it in the measurements, or tell me the roof's size." };
    }
    if (!(await documentSetupApplied(ctx.orgId, "proposal"))) {
      replyOptions(run, FIRST_TIME.replies, FIRST_TIME.placeholder);
      uploadOfferRender(run, FIRST_TIME.upload);
      return { content: `Got them.\n\n${firstTimeContent}` };
    }
    const question = await roofQuestion(ctx, id);
    replyOptions(run, question.replies, question.placeholder);
    return { content: `Got them.\n\n${question.content}` };
  }
  // The first proposal (GP-317): set up the way most roofers write them, then the roof.
  if (words === "give it your best shot") {
    const ctx = auth(run), { id, document } = await readProposal(run, {});
    try { await setUpProposals(run, { presentation: "single", customer_changes: "ask", detail: "itemized", scope_write_up: false }); }
    catch (error) { return { content: `I couldn't set up your proposals yet: ${errorMessage(error).replace(/\.$/, "")}.` }; }
    // This draft follows the template just made (its style), as every new proposal will.
    if (cleanText(asObject(document.template_ref).template_id) !== "tpl_setup_proposal") await agentDocumentWrite(run, id, () => patchDocumentInstance(ctx.orgId, id, { template_ref: { template_id: "tpl_setup_proposal" } }, ctx)).catch(() => null);
    const question = await roofQuestion(ctx, id);
    replyOptions(run, question.replies, question.placeholder);
    return { content: `Done: I set up your proposals the way most roofers write them, one estimate with every line priced. You can change that, or the default formula it prices from, any time.\n\n${question.content}` };
  }
  if (words === "i like it" || words === "this one's good" || words === "this one is good") {
    const ctx = auth(run);
    await saveAssistantMemory(ctx.orgId, ctx.userId, "Proposals: style confirmed").catch(() => null);
    closeWidgetRender(run, "styles");
    run.changeLog.push("Remembered for next time: your proposal style.");
    const { document } = await readProposal(run, {});
    previewRender(run, document);
    const wording = await wordingQuestion(ctx);
    if (wording) {
      replyOptions(run, [WORDING.done], WORDING.placeholder);
      uploadOfferRender(run, WORDING.upload);
      return { content: `Great, that's your style from now on.\n\n${wording}` };
    }
    // Then, once the preview is up, their usual payment schedule (GP-393), asked once.
    if (await scheduleStillToAsk(ctx, document)) return scheduleQuestion(run, ctx, "Great, that's your style from now on.");
    replyOptions(run, AFTER_PREVIEW, "Or tell me what else to change...");
    return { content: "Great, that's your style from now on. Anything else you'd like to change, or does the rest look good?" };
  }
  if (words === WORDING.done.toLowerCase()) {
    const { ctx, document } = await readProposal(run, {});
    previewRender(run, document);
    if (await scheduleStillToAsk(ctx, document)) return scheduleQuestion(run, ctx, "Good.");
    replyOptions(run, AFTER_PREVIEW, "Or tell me what else to change...");
    return { content: "Good. Anything else you'd like to change, or does the rest look good?" };
  }
  if (words === "show me other styles" || words === "show me the other options") {
    pushWidgetRender(run, { widget: "styles", open: true });
    replyOptions(run, ["This one's good"], "Or tell me what to change...");
    return { content: "Here are the styles, each with this proposal. Pick one to try it on, and tell me when it's the one." };
  }
  const shapeNow = async () => roofShape(asObject(asObject((await readProposal(run, {})).document.params).measurements));
  // The steep part: shingles are the default configuration; with a flat section, that is asked next.
  if (["shingles", "it's a shingle roof", "shingle roof"].includes(words)) {
    const shape = await shapeNow();
    if (shape.flat >= 0.5 && shape.steep >= 0.5) {
      replyOptions(run, [...FLAT, NO_FLAT], "Or tell me what we're doing there...");
      return { content: `Shingles on the steep part. I see there's a flat section too (${shape.flat} squares). What do we want to do there?` };
    }
    return generateWith({});
  }
  // The flat section of a roof that also has a steep part: left out, or priced as its own line.
  if (words === NO_FLAT.toLowerCase() || FLAT.map((entry) => entry.toLowerCase()).includes(words)) {
    const shape = await shapeNow();
    if (!(shape.steep >= 0.5)) return null; // a flat roof alone is the model's: the default configuration is shingles
    const steepOnly = { roofSquares: shape.steep, flatRoofSquares: 0 };
    if (words === NO_FLAT.toLowerCase()) return generateWith({ measurements: steepOnly }, ` I left the flat section out.`);
    const kind = FLAT.find((entry) => entry.toLowerCase() === words)!;
    const { ctx, document } = await readProposal(run, {});
    const catalog = (await readOrganizationPricebook(ctx.orgId)).catalog;
    const items = (catalog.items || []) as unknown as JsonObject[];
    const match = items.find((item) => new RegExp(kind === "Torch down" ? "torch|modified bitumen|mod bit" : kind, "i").test(`${cleanText(item.name)} ${cleanText(item.type)}`));
    const price = number(match?.unit_price ?? match?.base_price);
    // Squares are bought whole: the measured area plus waste, rounded up, as every generated line is (GP-328).
    const measurements = asObject(asObject(document.params).measurements), waste = number(measurements.wastePercent);
    const line = quantityFromBase(catalog, { name: `${kind} flat roof`, display_name: `${kind} flat roof`, unit: "sq", unit_price: price, base_price: price, ...(cleanText(match?.id) ? { pricebook_ref: { item_id: cleanText(match?.id) } } : {}) }, shape.flat, measurements);
    const squares = `${number(line.quantity)} squares${waste > 0 ? ` after ${round(waste)}% waste` : ""}`;
    line.description = `The flat section: ${shape.flat} squares measured, ${squares}.`;
    return generateWith({ measurements: steepOnly, extra_lines: [line] }, price > 0 ? ` The flat section is ${kind}, ${squares}.` : ` The flat section is ${kind}, ${squares}; your price book has no ${kind} price yet, so tell me what you charge a square.`);
  }
  // The quiet look before sending or presenting (GP-329): an obvious mistake is asked about first; "as it is" goes on.
  if (["looks good, send it to the customer", "looks good, send it", "send it to the customer", "send it", "send it instead"].includes(words)) {
    const asked = await presendQuestion(run, "send");
    if (asked) return asked;
  }
  // Before the send screen, what delivering it needs (GP-393): the schedule, payments, e-signature, portal link or PDF.
  if (["looks good, send it to the customer", "looks good, send it", "send it to the customer", "send it", "send it instead", "send it as it is"].includes(words)) {
    const { ctx, id } = await readProposal(run, {});
    await startSending(ctx, id);
    return deliveryNext(run, ctx, id);
  }
  if (["present it to the customer", "present it", "present it instead"].includes(words)) {
    const asked = await presendQuestion(run, "present");
    if (asked) return asked;
  }
  if (["present it to the customer", "present it", "present it instead", "present it as it is"].includes(words)) {
    pushWidgetRender(run, { widget: "present", open: true });
    replyOptions(run, ["Send it instead", "Change something"], "Or tell me what to change first...");
    return { content: "Here's the presentation: check what it shows, then press Launch presentation." };
  }
  if (words === "download it" || words === "print it") {
    const { document } = await readProposal(run, {});
    previewRender(run, document);
    replyOptions(run, ["Looks good, send it to the customer", "Present it to the customer"], "Or tell me what to change...");
    return { content: "The preview has Download and Print in its top left corner." };
  }
  return null;
});

export { asObject as proposalObject };
