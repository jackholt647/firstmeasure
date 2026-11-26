// The material calculations editor's assistant (GP-296, docs/architecture/global-assistant.md, "Material calculations").
//
// The calculations editor (libraries/apps/materials/calculations-editor.js) is the organization's measurement defaults
// (materials/measurement-defaults.ts) as an artifact on the left and the shared global assistant on the right, in the
// person's private `material-calculations` conversation. There is no calculations agent: the `material_calculations_*`
// tools are the assistant's everywhere, under the person's own `manage_company_settings`. Each edit is one save of the
// defaults with its revision checked, so the editor, which reads the defaults while a turn runs, shows every change as it
// lands; the reply's `material_calculation` renders name the lines changed.

import type { FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { appendAgentMessage, createAgentThread, getAgentsDatabase } from "../agents/storage.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, requireCapability, requirePlatformAuth, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { readOrganizationPricebook } from "../pricebook/storage.js";
import {
  describeMeasurementDefaults, measurementDefaultsCatalog, parseMeasurementDefaults, PITCH_BANDS, readMeasurementDefaults, saveMeasurementDefaults,
  type MeasurementDefaults, type MeasurementDefaultsRule
} from "./measurement-defaults.js";
import { calculationsLaunchContext, ensureLaunchedCalculationsConversation, isCalculationsSubject, parseCalculationsLaunch } from "./scope-variants-assistant.js";

export const MATERIAL_CALCULATIONS_SUBJECT = "material-calculations";
const PERMISSION = "manage_company_settings";

/** The first message of the conversation: these are the defaults, which shingles, and a file can be turned into rules. */
export const MATERIAL_CALCULATIONS_OPENING = `These are your default material calculations: what every roof report's materials page and every new work order buys from its measurements, sorted into categories on the left.

Right now the shingles are generic architectural shingles. Which brands do you use: Owens Corning, GAF, CertainTeed, something else? Tell me how you like to order (for example "GAF Timberline NS on roofs under 10/12, and 4 bundles a square above that") and I'll change the lines as we go.

If you already have a material calculation sheet, attach it here (a spreadsheet, PDF or photo) and I'll turn it into rules, asking about anything that isn't clear.`;

const GUIDE = `A line is a rule: { key, label, group (its category: Shingles, Dry-in, Flashing, Ventilation, Fasteners, Accessories, Low slope, Gutters, or a new one), enabled, terms, fixed, waste, package, product_id, product_type, only_with, alternatives, cases }.
- terms: measurements added together, each times its factor: [{ measurement: "roof.squares", factor: 1 }, { measurement: "roof.flat_squares", factor: -1 }]. Use only measurement ids from the list, never feet and squares in one line. Squares over a pitch: { measurement: "roof.squares_at_pitch", factor: 1, pitch: { above: 10 } } (over 10/12), { ..., pitch: { up_to: 10 } } (up to 10/12), or both.
- fixed: a count bought on every roof, added to the terms: pipe boots 3. A line with no terms buys just the count.
- waste: "roof" (the roof's own waste from hips, valleys and pitch) or a percent number.
- package: how it is bought: { unit: "bundle", coverage: 0.3333 } is 3 bundles a square; { unit: "roll", coverage: 10 } is a roll per 10 squares; coverage is in the line's unit (squares or feet; each for a count). Omit to buy the line's own unit.
- product_id: a price book product id from material_calculations_products; product_type: its item type, used when the id is missing. The label names the line when there is no product.
- only_with: "gutters" buys the line only when the report measured gutters.
- cases: up to 6 cases, the first whose every condition holds replaces the line's parts it names (label, terms, fixed, waste, package, product_id, product_type) or leaves the line out with skip: true. Conditions: { pitch: "main" | "steepest", op: "<" | "<=" | ">" | ">=" | "=", value: 10 } (x/12; the main pitch has the most squares) or { measurement: "roof.valley_length", op: ">", value: 0 }.
  Example, "GAF Timberline NS on roofs under 10/12": on the shingles line, cases: [{ when: [{ pitch: "main", op: "<", value: 10 }], product_id: "<the NS product id>", label: "GAF Timberline NS" }].
  Example, "4 bundles a square over 10/12" for just those squares: the shingles line's terms narrowed to { measurement: "roof.squares_at_pitch", factor: 1, pitch: { up_to: 10 } } and a second line with pitch { above: 10 } and package { unit: "bundle", coverage: 0.25 }.
- Lines are bought in whole packages after waste.`;

export const materialCalculationsInstructions = `## Material calculations
The organization's default material calculations (Settings > Reports > Default materials and labor; the Ops tab's Materials list and every roof report's materials page) are rules worked out from a roof's measurements. material_calculations_read shows them in plain English with the format; material_calculations_save_line adds or changes one line, material_calculations_remove_line removes one, material_calculations_waste sets the roof waste, and material_calculations_products finds price book products. Describe lines in plain words, never as JSON or ids.`;

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("material_calculations_user", "A signed-in user is required to change material calculations.");
  if (!hasPermission(run.ctx, PERMISSION)) throw forbidden("material_calculations_permission", "Changing material calculations needs permission to manage company settings.");
  return run.ctx;
}
const issues = (error: unknown) => error instanceof ZodError ? error.issues.map((issue) => `${issue.path.join(".") || "line"}: ${issue.message}`) : [errorMessage(error)];

async function described(orgId: string, settings: MeasurementDefaults) {
  const plain = new Map((await describeMeasurementDefaults(orgId, settings)).map((entry) => [entry.key, entry]));
  return (rule: MeasurementDefaultsRule) => plain.get(rule.key)!;
}
/** Saves the defaults with one change, checked against the revision just read, and tells the editor which line changed. */
async function change(run: AgentRun, edit: (settings: MeasurementDefaults) => { key: string; change: string }) {
  const ctx = auth(run);
  const current = await readMeasurementDefaults(ctx.orgId);
  const next = structuredClone(current.settings) as MeasurementDefaults;
  const done = edit(next);
  const saved = await saveMeasurementDefaults(ctx.orgId, { settings: next, expected_revision: current.revision });
  run.changeLog.push(done.change);
  run.renders.push({ type: "material_calculation", key: done.key, revision: saved.revision });
  const rule = saved.settings.materials.rules.find((entry) => entry.key === done.key);
  return { ok: true, revision: saved.revision, ...(rule ? { line: { key: rule.key, label: rule.label, category: rule.group, plain: (await described(ctx.orgId, saved.settings))(rule).summary } } : {}) };
}
function tool(name: string, description: string, properties: JsonObject, required: string[], effect: "read" | "write", execute: AgentTool["execute"]): AgentTool {
  return {
    name, description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    permission: PERMISSION,
    ...(effect === "read" ? { publication: { effect: "read" as const } } : {}),
    async execute(run, args, key) {
      try { return await execute(run, args, key); } catch (error) { return toolError(...issues(error)); }
    }
  };
}

export const materialCalculationsTools: AgentTool[] = [
  tool("material_calculations_read", "The organization's default material calculations: every line by category with its rule and its plain-English summary, the roof waste, the measurements a line can read and the line format. Read before changing anything: the user may have edited them by hand.", {}, [], "read", async (run) => {
    const ctx = auth(run);
    const read = await readMeasurementDefaults(ctx.orgId), { revision, stored } = read;
    // As JSON: the industry defaults an organization has never saved carry undefined parts (no package), which a tool result cannot.
    const settings = JSON.parse(JSON.stringify(read.settings)) as MeasurementDefaults;
    const plain = await described(ctx.orgId, settings);
    const categories: { category: string; lines: JsonObject[] }[] = [];
    for (const rule of settings.materials.rules) {
      let category = categories.find((entry) => entry.category === rule.group);
      if (!category) categories.push(category = { category: rule.group, lines: [] });
      category.lines.push({ plain: plain(rule).summary, ...(plain(rule).product ? { product: plain(rule).product } : {}), rule: rule as unknown as JsonObject });
    }
    return {
      revision, saved_by_organization: stored, materials_on: settings.materials.enabled, roof_waste: settings.materials.waste, categories,
      measurements: measurementDefaultsCatalog().measurements, pitch_bands: PITCH_BANDS.map(([id, above, upTo]) => ({ id, over: above, up_to: upTo })),
      format: GUIDE
    };
  }),
  tool("material_calculations_save_line", "Add a line to the default material calculations, or change one: the whole rule, replacing the line with the same key. Change one line per call so the user sees each change.", {
    line: { type: "string", description: "The whole rule as a JSON object string, in the format material_calculations_read gives. A new line needs a new key (lowercase letters, digits and _)." },
    before: { type: "string", description: "Optional: the key of the line to put it before (to place a new line, or move one). Default: where it is, or last in its category." }
  }, ["line"], "write", async (run, args) => change(run, (settings) => {
    const rule = parseJsonArg(args.line, "line") as unknown as MeasurementDefaultsRule;
    const rules = settings.materials.rules, at = rules.findIndex((entry) => entry.key === rule.key), before = cleanText(args.before);
    const existed = at >= 0;
    if (existed && !before) rules[at] = rule;
    else {
      if (existed) rules.splice(at, 1);
      const target = before ? rules.findIndex((entry) => entry.key === before) : -1;
      const lastInGroup = rules.map((entry) => entry.group).lastIndexOf(cleanText(rule.group) || "Materials");
      rules.splice(target >= 0 ? target : lastInGroup >= 0 ? lastInGroup + 1 : rules.length, 0, rule);
    }
    parseMeasurementDefaults(settings);
    return { key: rule.key, change: `${existed ? "Changed" : "Added"} the material line "${cleanText(rule.label) || rule.key}".` };
  })),
  tool("material_calculations_remove_line", "Remove a line from the default material calculations. To stop buying it for now, save it with enabled false instead.", {
    key: { type: "string", description: "The line's key." }
  }, ["key"], "write", async (run, args) => change(run, (settings) => {
    const key = cleanText(args.key), rule = settings.materials.rules.find((entry) => entry.key === key);
    if (!rule) throw new Error(`There is no line with the key ${key}.`);
    settings.materials.rules = settings.materials.rules.filter((entry) => entry !== rule);
    for (const other of settings.materials.rules) if (other.alternatives.some((entry) => entry.when.rule === key)) throw new Error(`${other.label} depends on ${rule.label}; change it first.`);
    return { key, change: `Removed the material line "${rule.label}".` };
  })),
  tool("material_calculations_waste", "Set the roof waste the lines with waste \"roof\" use: base_percent, plus per_cut_foot_percent for each foot of hip and valley per square, plus steep_percent times the share of squares over 8/12, kept between min_percent and max_percent.", {
    waste: { type: "string", description: "JSON object string with any of base_percent, per_cut_foot_percent, steep_percent, min_percent, max_percent." }
  }, ["waste"], "write", async (run, args) => change(run, (settings) => {
    const given = parseJsonArg(args.waste, "waste");
    settings.materials.waste = { ...settings.materials.waste, ...Object.fromEntries(Object.entries(given).filter(([name]) => name in settings.materials.waste)) } as MeasurementDefaults["materials"]["waste"];
    return { key: "", change: "Changed the roof waste." };
  })),
  tool("material_calculations_products", "Find products in the organization's price book to name on a material line: id, name, item type, unit and cost.", {
    search: { type: "string", description: "Words in the product's name or type, e.g. \"timberline ns\" or \"pipe boot\". Empty lists the first products." },
    limit: { type: "integer", description: "At most 40. Default 20." }
  }, [], "read", async (run, args) => {
    const ctx = auth(run);
    const words = cleanText(args.search).toLowerCase().split(/\s+/).filter(Boolean);
    let items: Record<string, unknown>[] = [];
    try { items = (await readOrganizationPricebook(ctx.orgId)).catalog.items as unknown as Record<string, unknown>[]; } catch { return { products: [], note: "This organization has no price book yet: name lines by their label." }; }
    const text = (item: Record<string, unknown>) => `${item.name} ${item.type} ${item.category} ${item.id}`.toLowerCase();
    const found = items.filter((item) => words.every((word) => text(item).includes(word)));
    const limit = Math.min(40, Math.max(1, Number(args.limit) || 20));
    return { total: found.length, products: found.slice(0, limit).map((item) => ({ id: item.id, name: item.name, type: item.type || item.category || "", unit: item.unit || "", cost: Number(item.internal_cost ?? item.base_cost ?? item.unit_price) || null })) };
  })
];

/** The person's private calculations conversation, opened with what the editor is for. */
export async function ensureMaterialCalculationsConversation(ctx: PlatformAuthContext) {
  if (!hasPermission(ctx, PERMISSION)) throw forbidden("material_calculations_permission", "Material calculations need permission to manage company settings.");
  await requireCapability(ctx, "apps.assistant");
  let created = false;
  const thread = asObject(await getAgentsDatabase().transaction(async (database) => {
    const existing = await database
      .prepare("SELECT * FROM agent_threads WHERE agent_id=? AND organization_id=? AND created_by_user_id=? AND subject_id=? ORDER BY created_at LIMIT 1")
      .get("assistant", ctx.orgId, ctx.userId, MATERIAL_CALCULATIONS_SUBJECT);
    if (existing) return existing;
    created = true;
    return createAgentThread({ agent_id: "assistant", organization_id: ctx.orgId, branch_id: ctx.branchId || "default", subject_id: MATERIAL_CALCULATIONS_SUBJECT, title: "Material calculations", created_by_user_id: ctx.userId });
  }, `material-calculations-thread:${ctx.orgId}:${ctx.userId}`));
  if (created) await appendAgentMessage("assistant", ctx.orgId, cleanText(thread.id), { role: "assistant", content: MATERIAL_CALCULATIONS_OPENING, data: { source: "material_calculations_opening" } });
  return thread;
}

export async function materialCalculationsConversationContext(ctx: PlatformAuthContext | null, subject: string) {
  if (!isCalculationsSubject(subject)) return "";
  if (!ctx) throw forbidden("material_calculations_user", "Sign in to work on material calculations.");
  if (!hasPermission(ctx, PERMISSION)) throw forbidden("material_calculations_permission", "Material calculations need permission to manage company settings.");
  return `## Material calculations editor
You are the right side of the material calculations editor, in the user's private conversation about it. The left side shows the organization's default material calculations by category, each line in plain English; it is the default work order's material order, which every roof report and new work order buys from (different orders per kind of job come later). The user is usually a roofer, not technical: talk about shingles, bundles and squares, never JSON, keys or formulas unless they ask.
- Read with material_calculations_read before your first change and whenever the user may have edited by hand. Then change one line per material_calculations_save_line call: the editor scrolls to each line and types the change out as it lands. Do not repeat the lines back in full; say in a sentence what you changed.
- Brands and products: find them with material_calculations_products and name them by product_id. When the price book lacks a product the user names, keep the line's label as the product name (e.g. "GAF Timberline NS") and say it is not in their price book yet.
- Conditions ("on roofs under 10/12", "when there are valleys") are cases on the line; "3 bundles a square over 10/12" may also mean counting only the squares over 10/12 (terms with a pitch range). If you cannot tell which, ask.
- A file of their own material calculation: read it, map each of its lines onto a line here (change, add or turn off), and ask about anything ambiguous (units, package sizes, which measurement it means) before saving. Then save line by line.
- The left side has tabs: materials, labor, equipment and workflow (the scope-of-work questions, GP-298). Switch to the one you are working on with material_calculations_show; the user can click them too. When they want the lists to differ by kind of roof, offer scope-of-work variants (see that section) and build them here.
${await calculationsLaunchContext(ctx, subject)}`;
}

export function registerMaterialCalculationsAssistantApi(app: FastifyInstance) {
  app.post("/organizations/:orgId/calculations/conversation", async (request) => {
    const { orgId } = request.params as { orgId: string };
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true });
    // `launch` (GP-298): the lists, tab and groups to open on, and a topic with its own conversation and starting context.
    const launch = parseCalculationsLaunch((request.body as { launch?: unknown } | null)?.launch);
    return { ok: true, thread: await ensureLaunchedCalculationsConversation(ctx, launch, ensureMaterialCalculationsConversation, MATERIAL_CALCULATIONS_OPENING), launch };
  });
}
