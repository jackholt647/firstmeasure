// Variables in the shared assistant (docs/architecture/document-variables.md): find one, say what a template's are, put
// one in, change one step of one, and turn words into one or one into words. The same catalog, describer and text
// operations the editor uses; each save is the template's draft.

import type { AgentTool } from "../../agents/types.js";
import { asArray, asObject, cleanText, toolError, type JsonObject } from "../../agents/util.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { forbidden } from "../../platform/errors.js";
import { FMDocModel } from "../schemas.js";
import type { WidgetToolHost } from "../widget-assistant.js";
import { VariableBlocks, type VariableUse } from "./blocks.js";
import { contextFrom, describeScope, listVariables } from "./catalog.js";
import { changeVariable, type VariableChange } from "./change.js";
import { describe, describeCondition, type DescribeScope } from "./describe.js";
import { bare, parse, type VariableContext } from "./expression.js";
import { refField } from "./references.js";
import { valuesIn } from "./value.js";

type Host = Omit<WidgetToolHost, "read" | "onScreen"> & { read(run: Parameters<AgentTool["execute"]>[0], templateId: string): Promise<{ definition: JsonObject; revision: number; documentType: string }> };
const person = (run: { ctx?: PlatformAuthContext | null }) => { if (!run.ctx) throw forbidden("templates_user", "A signed-in user is required to work with document templates."); return run.ctx; };

function nodeOf(definition: JsonObject, nodeId: string): JsonObject | null {
  let found: JsonObject | null = null;
  VariableBlocks.walk(definition, (node) => { if (!found && cleanText(node.id) === nodeId) found = node; });
  return found;
}

/** Writes a value back where it was found: in text, in an item's setting, in a list or in a rule. */
function writeUse(node: JsonObject, use: VariableUse, next: string) {
  const bind = asObject(node.bind), swap = (value: unknown) => String(value).includes("{{") ? String(value).replace(/\{\{([\s\S]+?)\}\}/g, (token, inner) => bare(inner) === use.expr ? `{{${next}}}` : token) : next;
  if (use.where === "text" && use.place) {
    const path = use.path || "blocks", props = asObject(node.props);
    FMDocModel.setPath(props, path, VariableBlocks.setExpr(asArray(FMDocModel.getPath(props, path)) as JsonObject[], use.place, next));
    node.props = props;
  } else if (use.where === "condition") node.bind = { ...bind, if: swap(bind.if) };
  else if (use.where === "list" && asObject(bind.repeat).for) node.bind = { ...bind, repeat: { ...asObject(bind.repeat), for: swap(asObject(bind.repeat).for) } };
  else if (use.path && asObject(bind.props)[use.path] !== undefined) node.bind = { ...bind, props: { ...asObject(bind.props), [use.path]: swap(asObject(bind.props)[use.path]) } };
  else { const props = asObject(node.props), path = use.path || "source"; FMDocModel.setPath(props, path, swap(FMDocModel.getPath(props, path))); node.props = props; }
}

/** What is wrong with a formula someone wrote, in words that say what to do; "" when it can be used here. */
export function variableProblem(expr: string, scope: DescribeScope): string {
  const ast = parse(expr);
  if (!ast) return "That variable can't be read. Take one from document_template_variables_find.";
  const { context, catalog } = scope;
  for (const { value } of valuesIn(ast, context)) {
    const ref = value.ref;
    if (refField(ref, catalog, context).hidden) return "This user can't see one of the fields in it, so it can't be put in for them.";
    if (ref.on === "document" && !(ref.field.split(".")[0]! in context.params)) return `The template does not ask for "${ref.field.split(".")[0]}". Add it with document_template_set_data first.`;
    if (ref.on === "calculation" && !(ref.field.split(".")[0]! in context.computed)) return `The template has no calculation "${ref.field.split(".")[0]}".`;
    if (ref.on === "row" && !context.rows.some((row) => row.as === ref.as)) return "That value is from a repeated list, and this text is not inside one.";
  }
  return "";
}

export function documentVariableTools(host: Host): AgentTool[] {
  const { tool, templateProp, templateArg, save } = host;
  const nodeProp = { type: "string", description: "The text node (document_template_read)." };
  const open = async (run: Parameters<AgentTool["execute"]>[0], args: JsonObject) => {
    const templateId = await templateArg(run, args), { definition: stored, revision, documentType } = await host.read(run, templateId);
    const definition = FMDocModel.deepClone(stored), nodeId = cleanText(args.node_id), node = nodeId ? nodeOf(definition, nodeId) : null;
    if (nodeId && !node) throw new Error(`There is nothing called ${nodeId} in this template. Read it with document_template_read.`);
    const scopeFor = (context: VariableContext) => describeScope(person(run), { documentType, context: contextFrom(context) });
    return { templateId, definition, revision, node, nodeId, scopeFor, scope: await scopeFor(VariableBlocks.contextFor(definition, nodeId)) };
  };
  const mark = (internal: boolean) => internal ? { company_only: "The customer sees this document: only put it in when the person asks for exactly this." } : {};
  /** The variable someone means in a node: by its name, or by its formula. */
  const pick = (definition: JsonObject, nodeId: string, wanted: string, occurrence: number, scope: DescribeScope) => {
    const uses = VariableBlocks.uses(definition).filter((use) => use.node === nodeId);
    const same = uses.filter((use) => use.expr === bare(wanted) || describe(use.expr, scope).title.toLowerCase() === wanted.toLowerCase());
    const found = same[Math.max(0, (occurrence || 1) - 1)];
    if (!found) throw new Error(`"${wanted}" is not in ${nodeId}. It has: ${[...new Set(uses.map((use) => describe(use.expr, scope).title))].join(", ") || "no variables"}.`);
    return found;
  };

  return [
    tool("document_template_variables_find", "Search what a document template can print from the job: the customer, the project, the company, the signed agreement, other documents and people on the project, the company's own fields, and what this template asks for or works out. Returns each variable's name, a sample and the formula to use. Use it instead of guessing {{bindings}}.", {
      template: templateProp, query: { type: "string", description: "Plain words: customer first name, deposit, adjuster phone." }, node_id: { ...nodeProp, description: "The node it is for: a node inside a repeated list can also print that list's own values." }, accepts: { type: "string", enum: ["text", "image", "list"] }
    }, ["query"], false, async (run, args) => {
      const { scope } = await open(run, args), accepts = args.accepts === "image" || args.accepts === "list" ? args.accepts : "text";
      const groups = VariableBlocks.search(listVariables(scope, accepts), cleanText(args.query));
      return { found: groups.flatMap((group) => group.items.slice(0, 8).map((item) => ({ name: item.title, from: group.label, sample: item.sample, variable: item.expr, ...mark(item.internal === true) }))).slice(0, 30), note: "Put one in with document_template_variable_insert. A formula may also combine them: concat(a, ' ', b), a + b, test ? a : b, sum(params.list[].amount_cents) | money." };
    }),
    tool("document_template_variables_read", "What a document template's variables are, in plain words: where each value comes from, what prints when it is empty, and, with node_id, the steps each is chosen by and what each step could be instead. Say these names to the person, never a formula.", { template: templateProp, node_id: { ...nodeProp, description: "One node, with every step and its choices. Leave out for a short list of the whole template." } }, [], false, async (run, args) => {
      const { definition, nodeId, scope, scopeFor } = await open(run, args), scopes = new Map<string, DescribeScope>();
      const uses = VariableBlocks.uses(definition).filter((use) => !nodeId || use.node === nodeId), out: JsonObject[] = [];
      for (const use of uses.slice(0, 250)) {
        const key = JSON.stringify(use.rows);
        if (!scopes.has(key)) scopes.set(key, nodeId && use.where === "text" ? scope : await scopeFor({ ...scope.context, rows: use.rows }));
        const at = scopes.get(key)!;
        if (use.where === "condition") { out.push({ node_id: use.node, shown_when: describeCondition(use.expr, at), ...(nodeId ? { variable: use.expr } : {}) }); continue; }
        const told = describe(use.expr, at);
        out.push({
          node_id: use.node, name: told.title, comes_from: told.summary, ...(told.internal ? { company_only: true } : {}),
          ...(nodeId ? { variable: use.expr, sample: told.sample, when_empty: told.empty, steps: told.steps.filter((step) => step.choices.length).map((step) => ({ step: step.id, now: step.value, choices: step.choices.map((choice) => ({ id: choice.id, label: choice.label })) })), formats: told.format?.choices.map(({ id, label, sample }) => ({ id, label, sample })), made_of: told.parts, words: told.texts } : {})
        });
      }
      return { template_variables: out, ...(uses.length > 250 ? { note: `${uses.length - 250} more; read one node at a time.` } : {}) };
    }),
    tool("document_template_variable_insert", "Put a variable into a document template's text, keeping the formatting. Give `replace` to turn words that are there now into the variable (\"Dear John\" to Dear + customer first name), or `after` to put it right after some words; with neither it goes at the end.", {
      template: templateProp, node_id: nodeProp, variable: { type: "string", description: "The formula from document_template_variables_find, or one that combines them." },
      replace: { type: "string", description: "The exact words it takes the place of." }, after: { type: "string", description: "The exact words it goes after." }
    }, ["node_id", "variable"], true, async (run, args) => {
      const { templateId, definition, revision, node, scope } = await open(run, args), expr = bare(args.variable);
      if (!node || cleanText(node.type) !== "text") return toolError("That is not text. Nothing was saved.");
      const problem = variableProblem(expr, scope);
      if (problem) return toolError(`${problem} Nothing was saved.`);
      const props = asObject(node.props), blocks = asArray(props.blocks).map(asObject), words = String(args.replace ?? "") || String(args.after ?? "");
      // Each variable counts as one character, so a find in this text gives a position the text operations take.
      const lines = blocks.map((block) => [...VariableBlocks.plain([block], () => "\uFFFC")].join(""));
      const block = words ? lines.findIndex((line) => line.includes(words)) : lines.length - 1;
      if (block < 0) return toolError(words ? `"${words}" is not in that text as written. Nothing was saved.` : "That text is empty. Nothing was saved.");
      const from = words ? lines[block]!.indexOf(words) : lines[block]!.length;
      const done = args.replace ? VariableBlocks.wrap(blocks, { block, from, to: from + words.length }, expr) : VariableBlocks.insert(blocks, { block, offset: from + words.length }, expr);
      node.props = { ...props, blocks: done.blocks };
      const told = describe(expr, scope), needed = listVariables(scope).flatMap((group) => group.items).find((item) => item.expr === expr)?.definition_patch || null;
      return { ...(await save(run, templateId, VariableBlocks.applyPatch(definition, needed), revision, `Put ${told.title} into a document template.`)), name: told.title, comes_from: told.summary, sample: told.sample, ...mark(told.internal) };
    }),
    tool("document_template_variable_change", "Change one thing about a variable already in a document template and leave the rest of it as it is: one step of where it comes from (step and choice: whose name, which document, which field), how it is written (format: first name only, full month), what prints when it is empty (empty), or words inside it (at and text). Ids come from document_template_variables_read with the node. Choosing which agreement a document is about changes its amounts too. To swap in a different variable give variable_to. To make it plain text give plain_text: true: it becomes the words it shows now (in a template, the sample job's), as ordinary text with its formatting, and is no longer a variable; the person then edits those words like any other text. Give to_words instead only when the person says which words.", {
      template: templateProp, node_id: nodeProp, variable: { type: "string", description: "Its name (Customer name) or formula." }, occurrence: { type: "integer", description: "Which one, when the same is there more than once (1 is the first)." },
      at: { type: "string", description: "A value or words inside it (made_of, words)." }, step: { type: "string" }, choice: { type: "string" }, format: { type: "string" }, empty: { type: "string" }, text: { type: "string" }, variable_to: { type: "string" }, plain_text: { type: "boolean", description: "Make it plain text: the words it shows now." }, to_words: { type: "string" }
    }, ["node_id", "variable"], true, async (run, args) => {
      const { templateId, definition, revision, node, nodeId, scope, scopeFor } = await open(run, args), use = pick(definition, nodeId, cleanText(args.variable), Number(args.occurrence), scope), before = describe(use.expr, scope);
      if (args.to_words !== undefined || args.plain_text === true) {
        // Plain text is the words it shows now, as the editor's Plain text does; to_words are words the person gave.
        const words = args.to_words !== undefined ? String(args.to_words) : String(before.sample ?? "");
        if (use.where !== "text" || !use.place) return toolError("Only a variable in text can become words. Nothing was saved.");
        const path = use.path || "blocks", props = asObject(node!.props);
        FMDocModel.setPath(props, path, VariableBlocks.toText(asArray(FMDocModel.getPath(props, path)) as JsonObject[], use.place, words));
        node!.props = props;
        return { ...(await save(run, templateId, definition, revision, `Turned ${before.title} into words in a document template.`)), was: before.title, now_text: words };
      }
      let expr = bare(args.variable_to), patch: JsonObject | null = null;
      if (expr) {
        const problem = variableProblem(expr, scope);
        if (problem) return toolError(`${problem} Nothing was saved.`);
        patch = listVariables(scope).flatMap((group) => group.items).find((item) => item.expr === expr)?.definition_patch || null;
      } else {
        const change = Object.fromEntries(["at", "step", "choice", "format", "empty", "text"].filter((key) => args[key] !== undefined).map((key) => [key, String(args[key])])) as VariableChange;
        if (!Object.keys(change).some((key) => key !== "at")) return toolError("Say what to change: step and choice, format, empty, text, variable_to, plain_text or to_words.");
        ({ expr, definition_patch: patch } = changeVariable(use.expr, change, scope));
      }
      writeUse(node!, use, expr);
      const next = VariableBlocks.applyPatch(definition, patch), told = describe(expr, await scopeFor(VariableBlocks.contextFor(next, nodeId)));
      return { ...(await save(run, templateId, next, revision, `Changed ${before.title} in a document template.`)), was: before.title, name: told.title, comes_from: told.summary, sample: told.sample, ...(patch ? { also: "The amounts taken from that agreement changed with it." } : {}), ...mark(told.internal) };
    })
  ];
}

export const documentVariableInstructions = `### Variables in a template
Values from the job are variables. Never write {{...}} from memory: search with document_template_variables_find, put one in with document_template_variable_insert (replace turns words into it), see what is there with document_template_variables_read, and change one step with document_template_variable_change. Talk about them by name ("Customer name, from the primary contact on the project"); never show a formula, path or key. You may combine variables or do math in a formula; say the result in plain words. What is marked company only (costs, notes, inside documents) goes into a document the customer sees only when the person asks for exactly that.`;
