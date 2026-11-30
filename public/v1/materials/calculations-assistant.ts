// The material calculations editor's assistant (GP-296, docs/architecture/global-assistant.md, "Material calculations").
//
// The calculations editor (libraries/apps/materials/calculations-editor.js) is the organization's measurement defaults
// (materials/measurement-defaults.ts) as an artifact on the right and the shared global assistant on the left, in the
// organization's `material-calculations` conversation (one for everyone, GP-331: the defaults are the organization's). There is no calculations agent: the `material_calculations_*`
// tools are the assistant's everywhere, under the person's own `manage_company_settings`. Each edit is one save of the
// defaults with its revision checked, so the editor, which reads the defaults while a turn runs, shows every change as it
// lands; the reply's `material_calculation` renders name the lines changed.

import type { FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { appendAgentMessage, getAgentsDatabase } from "../agents/storage.js";
import { createSharedThread, findSharedThread, sharedThreadLock } from "../assistant/shared-conversations.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, parseJsonArg, parseJsonValue, toolError, type JsonObject } from "../agents/util.js";
import { hasPermission, requireCapability, requirePlatformAuth, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { readOrganizationPricebook } from "../pricebook/storage.js";
import { listWorkItems } from "../platform/publication/work-items.js";
import {
  describeMeasurementDefaults, describeWorkOrderDefaults, measurementDefaultsCatalog, parseMeasurementDefaults, PITCH_BANDS, pricebookItems, readMeasurementDefaults, saveMeasurementDefaults,
  type MeasurementDefaults, type MeasurementDefaultsRule
} from "./measurement-defaults.js";
import { calculationsLaunchContext, ensureLaunchedCalculationsConversation, isCalculationsSubject, parseCalculationsLaunch } from "./scope-variants-assistant.js";
import { calculationsChecklistPrompt, readCalculationsChecklist, seedCalculationsChecklist, updateCalculationsChecklist } from "./calculations-checklist.js";

export const MATERIAL_CALCULATIONS_SUBJECT = "material-calculations";
/** One conversation per list the editor starts on: its opening message and first context differ (GP-296). */
export const CALCULATIONS_SUBJECTS = { materials: MATERIAL_CALCULATIONS_SUBJECT, labor: "labor-calculations", equipment: "equipment-calculations" } as const;
type Focus = keyof typeof CALCULATIONS_SUBJECTS;
const focusOf = (subject: string) => (Object.entries(CALCULATIONS_SUBJECTS).find(([, value]) => value === subject)?.[0] || "") as Focus | "";
const PERMISSION = "manage_company_settings";

/** A conversation's first lines (GP-304, two since GP-305): what the list is and how to talk to the assistant, then a
 * first question with suggested replies (`suggested_replies`, drawn just above the composer under the last message; a tap
 * sends it as the person's own message) and the composer's placeholder while it is the last message (`composer_placeholder`,
 * GP-310: says they can type their own answer). The editor plays them in one by one until the person writes. */
type OpeningLine = { content: string; suggested_replies?: string[]; composer_placeholder?: string; upload?: JsonObject };
const OPENINGS: Record<Focus, OpeningLine[]> = {
  materials: [
    { content: "Hi! These are the materials every new work order buys, sized from its roof report. Tell me how you work and I'll update them." },
    { content: "First up: which shingle brand do you use most?", suggested_replies: ["GAF", "Owens Corning", "CertainTeed", "Malarkey"], composer_placeholder: "Or type any other brand...", upload: { label: "Attach my material sheet", accept: ".pdf,.csv,.xls,.xlsx,image/*", message: "Here is my material calculation sheet. Turn it into lines, and ask me about anything unclear." } }
  ],
  labor: [
    { content: "Hi! This is the labor on every new work order, sized from its roof report. Tell me how your crew works and I'll update it." },
    { content: "First up: does your crew do all of this work?", suggested_replies: ["Yes, all of it", "We subcontract the tear-off", "Steep roofs take us longer"], composer_placeholder: "Or tell me how your crew works..." }
  ],
  equipment: [
    { content: "Hi! This is the equipment on every new work order, starting with a dumpster sized for the tear-off. Tell me what you use." },
    { content: "First up: which container sizes does your hauler offer?", suggested_replies: ["15, 20 and 30 yard roll-offs", "We use a dump trailer", "Add roof jacks on steep roofs"], composer_placeholder: "Or type the sizes you use..." }
  ]
};
/**
 * Each maker's usual architectural line (GP-315): the opening's brand answer puts it on the shingles line, its label and
 * its product by the roofing library's id (a price book without it names the line by the label), with that maker's
 * starter for the next question. The keys are the opening's suggested replies, lowercase.
 */
const SHINGLE_LINES: Record<string, { label: string; product_id: string; starter?: string }> = {
  gaf: { label: "GAF Timberline HDZ", product_id: "lib-shingle-gaf-hdz", starter: "GAF Pro-Start" },
  "owens corning": { label: "Owens Corning Duration", product_id: "lib-shingle-oc-duration", starter: "Owens Corning Starter Strip Plus" },
  certainteed: { label: "CertainTeed Landmark", product_id: "lib-shingle-ct-landmark", starter: "CertainTeed SwiftStart" },
  malarkey: { label: "Malarkey Vista", product_id: "lib-shingle-malarkey-vista" }
};
/** The opening of a launched conversation without its own (scope-variants-assistant.ts): the materials' first line. */
export const MATERIAL_CALCULATIONS_OPENING = OPENINGS.materials[0]!.content;
const THREAD_TITLE = "Ops configuration";

const GUIDE = `A line is a rule: { key, label, group (its category: Shingles, Dry-in, Flashing, Ventilation, Fasteners, Accessories, Low slope, Gutters, or a new one), enabled, terms, fixed, waste, package, product_id, product_type, only_with, alternatives, cases }.
- terms: measurements added together, each times its factor: [{ measurement: "roof.squares", factor: 1 }, { measurement: "roof.flat_squares", factor: -1 }]. Use only measurement ids from the list, never feet and squares in one line. Squares over a pitch: { measurement: "roof.squares_at_pitch", factor: 1, pitch: { above: 10 } } (over 10/12), { ..., pitch: { up_to: 10 } } (up to 10/12), or both.
- fixed: a count bought on every roof, added to the terms: pipe boots 3. A line with no terms buys just the count.
- waste: "roof" (the roof's own waste from hips, valleys and pitch) or a percent number.
- package: how it is bought: { unit: "bundle", coverage: 0.3333 } is 3 bundles a square; { unit: "roll", coverage: 10 } is a roll per 10 squares; coverage is in the line's unit (squares or feet; each for a count). Omit to buy the line's own unit.
- product_id: a price book product id from material_calculations_products; product_type: its item type, used when the id is missing. The label names the line when there is no product.
- only_with: "gutters" buys the line only when the report measured gutters.
- alternatives: another product when the product another line buys has an attribute; only one in the price book counts, and of those the one by the same maker as that other line's product wins. The starter line buys black starter, or the shingle maker's coloured starter when the shingles line's product shows its starter course (designer shingles such as CertainTeed Presidential Shake, GAF Grand Sequoia, Owens Corning Woodcrest need a starter in their colour): alternatives: [{ when: { rule: "shingles", attribute: "reveals_starter", equals: true }, product_id: "<the coloured starter's id>", package: { unit: "bundle", coverage: 36.67 } }], up to 8. Keep them when changing the starter's or the shingles' product; to always buy one starter, save alternatives: [].
- cases: up to 6 cases, the first whose every condition holds replaces the line's parts it names (label, terms, fixed, waste, package, product_id, product_type) or leaves the line out with skip: true. Conditions: { pitch: "main" | "steepest", op: "<" | "<=" | ">" | ">=" | "=", value: 10 } (x/12; the main pitch has the most squares) or { measurement: "roof.valley_length", op: ">", value: 0 }.
  Example, "GAF Timberline NS on roofs under 10/12": on the shingles line, cases: [{ when: [{ pitch: "main", op: "<", value: 10 }], product_id: "<the NS product id>", label: "GAF Timberline NS" }].
  Example, "4 bundles a square over 10/12" for just those squares: the shingles line's terms narrowed to { measurement: "roof.squares_at_pitch", factor: 1, pitch: { up_to: 10 } } and a second line with pitch { above: 10 } and package { unit: "bundle", coverage: 0.25 }.
- Lines are bought in whole packages after waste.

Labor and equipment formulas (the default work order's Ops tab lists only, never the roof report PDF) use the same terms, fixed and cases, without waste, product or package; a case has when plus terms, fixed or skip.
- A labor item is { item (a work item id), enabled, terms?, fixed?, cases? } in its work item's unit. With no formula it is the standard: the roofing work schema sizes it (its plain text says how). Give it a formula to change that, e.g. edge metal from the eaves only: { item: "roofing.edge_metal", terms: [{ measurement: "roof.eave_length", factor: 1 }] }; steep install counted 1.25 times: cases [{ when: [{ pitch: "main", op: ">", value: 9 }], terms: [{ measurement: "roof.squares", factor: 1.25 }] }]. Work outside the roofing list (work_items) can be listed only with a formula. standard: true goes back to the schema's sizing.
- A piece of equipment beside the dumpster is { key, label, unit (e.g. "ea", "pair", "day"), enabled, terms?, fixed?, cases? }: roof jacks, a pair for every 2 squares over 7/12: { key: "roof_jacks", label: "Roof jacks", unit: "pair", terms: [{ measurement: "roof.squares_at_pitch", factor: 0.5, pitch: { above: 7 } }] }. The dumpster itself is sized from the debris (the labor item disposal.debris).`;

export const materialCalculationsInstructions = `## Default work order calculations
The organization's default work order (Settings > Reports > Default materials and labor; the Ops tab's lists and every roof report's materials page) is worked out from a roof's measurements: material rules, labor items and the dumpster. material_calculations_read shows all three in plain English with the material format; material_calculations_save_line adds or changes one material line, material_calculations_remove_line removes one, material_calculations_waste sets the roof waste, material_calculations_products finds price book products, calculations_labor_save switches labor items on or off, calculations_labor_formula sets one labor item's formula, calculations_equipment_save sets the dumpster, and calculations_equipment_item / calculations_equipment_remove add, change or remove other equipment by formula. Labor and equipment are for the Ops tab's lists only; the roof report PDF shows only materials. Describe them in plain words, never as JSON or ids.`;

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
async function change(run: AgentRun, edit: (settings: MeasurementDefaults) => { key: string; change: string; list?: "labor" | "equipment" }) {
  const ctx = auth(run);
  const current = await readMeasurementDefaults(ctx.orgId);
  const next = structuredClone(current.settings) as MeasurementDefaults;
  const done = edit(next);
  const saved = await saveMeasurementDefaults(ctx.orgId, { settings: next, expected_revision: current.revision });
  run.changeLog.push(done.change);
  run.renders.push({ type: "material_calculation", list: done.list || "materials", key: done.key, revision: saved.revision });
  const work = describeWorkOrderDefaults(saved.settings);
  if (done.list === "labor") { const line = work.labor.items.find((entry) => entry.item === done.key); return { ok: true, revision: saved.revision, labor_on: saved.settings.labor.enabled, labor: work.labor.items.filter((entry) => entry.enabled).map((entry) => entry.label), ...(line ? { line: { item: line.item, label: line.label, plain: line.summary } } : {}) }; }
  if (done.list === "equipment") return { ok: true, revision: saved.revision, equipment: { dumpster: work.equipment.summary, items: work.equipment.items.map((entry) => ({ key: entry.key, label: entry.label, plain: entry.summary })) } };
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
    const work = describeWorkOrderDefaults(settings);
    return {
      revision, saved_by_organization: stored, materials_on: settings.materials.enabled, roof_waste: settings.materials.waste, categories,
      labor: { on: work.labor.enabled, items: work.labor.items.map((entry) => { const own = settings.labor.items.find((row) => row.item === entry.item); return { item: entry.item, label: entry.label, unit: entry.unit, listed: entry.enabled, plain: entry.summary, ...(entry.standard ? { standard: true } : { formula: { terms: own?.terms, fixed: own?.fixed, cases: own?.cases } }) }; }) },
      equipment: { on: settings.equipment.enabled, dumpster: { label: settings.equipment.dumpster.label, sizes_yd: settings.equipment.dumpster.sizes, plain: work.equipment.summary }, items: (settings.equipment.items || []).map((entry) => ({ ...entry, plain: work.equipment.items.find((row) => row.key === entry.key)?.summary || "" })) },
      work_items: listWorkItems().filter((entry) => entry.kind === "work").slice(0, 120).map((entry) => ({ id: entry.id, label: entry.label, unit: entry.unit })),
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
  tool("calculations_labor_save", "Switch the default work order's labor items on or off (the roofing work from material_calculations_read; each is sized from the measurements), or all labor with on.", {
    items: { type: "string", description: "JSON array of { item, listed } for the items to change, e.g. [{\"item\":\"roofing.valleys\",\"listed\":false}]." },
    on: { type: "boolean", description: "Optional: all default labor on or off." }
  }, [], "write", async (run, args) => change(run, (settings) => {
    const given = Array.isArray(parseJsonValue(args.items, "items")) ? parseJsonValue(args.items, "items") as { item?: unknown; listed?: unknown }[] : [];
    const order = describeWorkOrderDefaults(settings).labor.items.map((entry) => entry.item);
    for (const entry of given) {
      const item = cleanText(entry.item);
      if (!order.includes(item)) throw new Error(`${item} is not roofing work: use an item from material_calculations_read.`);
      const found = settings.labor.items.find((row) => row.item === item);
      if (found) found.enabled = entry.listed !== false;
      else settings.labor.items.push({ item, enabled: entry.listed !== false });
    }
    settings.labor.items.sort((a, b) => order.indexOf(a.item) - order.indexOf(b.item));
    if (typeof args.on === "boolean") settings.labor.enabled = args.on;
    return { key: cleanText(given[0]?.item), list: "labor", change: "Changed the default labor." };
  })),
  tool("calculations_equipment_save", "Set the default work order's dumpster: what it is called, the container sizes the hauler offers (cubic yards) and whether it is listed at all.", {
    equipment: { type: "string", description: "JSON object with any of label (e.g. \"Roll-off\"), sizes (cubic yards, e.g. [10, 20, 30]) and on (boolean)." }
  }, ["equipment"], "write", async (run, args) => change(run, (settings) => {
    const given = parseJsonArg(args.equipment, "equipment");
    if (typeof given.on === "boolean") settings.equipment.enabled = given.on;
    if (cleanText(given.label)) settings.equipment.dumpster.label = cleanText(given.label);
    if (Array.isArray(given.sizes)) settings.equipment.dumpster.sizes = [...new Set(given.sizes.map(Number).filter((size) => size > 0))].sort((a, b) => a - b);
    return { key: "dumpster", list: "equipment", change: "Changed the default equipment." };
  })),
  tool("calculations_labor_formula", "Set one labor item's formula on the default work order (it is listed too), or put it back to the standard sizing with standard true. One item per call so the user sees each change.", {
    formula: { type: "string", description: "JSON object { item, terms?, fixed?, cases?, standard? } in the format material_calculations_read gives." }
  }, ["formula"], "write", async (run, args) => change(run, (settings) => {
    const given = parseJsonArg(args.formula, "formula"), item = cleanText(given.item);
    const own = given.standard === true ? {} : Object.fromEntries(["terms", "fixed", "cases"].filter((name) => given[name] !== undefined).map((name) => [name, given[name]]));
    const at = settings.labor.items.findIndex((row) => row.item === item);
    const entry = { item, enabled: true, ...own } as MeasurementDefaults["labor"]["items"][number];
    if (at >= 0) settings.labor.items[at] = entry; else settings.labor.items.push(entry);
    parseMeasurementDefaults(settings);
    return { key: item, list: "labor", change: `${given.standard === true ? "Put back the standard sizing for" : "Changed the formula for"} ${item}.` };
  })),
  tool("calculations_equipment_item", "Add or change one piece of equipment the default work order lists beside the dumpster, by its formula: the whole item, replacing the one with the same key.", {
    item: { type: "string", description: "JSON object { key, label, unit, enabled, terms?, fixed?, cases? } in the format material_calculations_read gives." }
  }, ["item"], "write", async (run, args) => change(run, (settings) => {
    const entry = parseJsonArg(args.item, "item") as unknown as NonNullable<MeasurementDefaults["equipment"]["items"]>[number];
    const items = settings.equipment.items = settings.equipment.items || [];
    const at = items.findIndex((row) => row.key === entry.key);
    if (at >= 0) items[at] = entry; else items.push(entry);
    parseMeasurementDefaults(settings);
    return { key: cleanText(entry.key), list: "equipment", change: `${at >= 0 ? "Changed" : "Added"} the equipment "${cleanText(entry.label) || entry.key}".` };
  })),
  tool("calculations_equipment_remove", "Remove a piece of equipment (not the dumpster) from the default work order.", {
    key: { type: "string", description: "The equipment's key." }
  }, ["key"], "write", async (run, args) => change(run, (settings) => {
    const key = cleanText(args.key), found = (settings.equipment.items || []).find((row) => row.key === key);
    if (!found) throw new Error(`There is no equipment with the key ${key}.`);
    settings.equipment.items = (settings.equipment.items || []).filter((row) => row !== found);
    return { key, list: "equipment", change: `Removed the equipment "${found.label}".` };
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
  }),
  // GP-310: the reply's suggested replies and the composer's placeholder, as the opening has (OPENINGS); the assistant
  // drawer reads them from the reply's renders while it is the last message.
  tool("calculations_reply_options", "With a question to the user, offer short answers to tap (shown just above the message box) and set the message box's placeholder to say they can type their own answer, e.g. suggested_replies [\"GAF\", \"Owens Corning\", \"CertainTeed\", \"Malarkey\"] with placeholder \"Or type any other brand...\". They show while your reply is the last message.", {
    placeholder: { type: "string", description: "What the message box says until the user types, at most 60 characters: what else they can type, e.g. \"Or type your own waste percent...\"." },
    suggested_replies: { type: "array", items: { type: "string" }, description: "Optional: up to 4 short answers, a few words each." }
  }, ["placeholder"], "read", async (run, args) => {
    auth(run);
    const placeholder = cleanText(args.placeholder).slice(0, 80);
    const replies = (Array.isArray(args.suggested_replies) ? args.suggested_replies : []).map((entry) => cleanText(entry).slice(0, 60)).filter(Boolean).slice(0, 4);
    const earlier = run.renders.findIndex((render) => render.type === "reply_options");
    if (earlier >= 0) run.renders.splice(earlier, 1);
    run.renders.push({ type: "reply_options", ...(placeholder ? { composer_placeholder: placeholder } : {}), ...(replies.length ? { suggested_replies: replies } : {}) });
    return { ok: true, shown_with_your_reply: true };
  }),
  // GP-308: the hidden setup checklist of the calculations conversation (the organization's since GP-331, calculations-checklist.ts).
  tool("material_calculations_checklist", "Update your own setup checklist in the calculations editor's conversation (it is in your context, never shown to the user): mark items done or skipped, reopen them, note what the user said, add items and reorder what is left. Call it in the same turn as each change, then ask about the next remaining item.", {
    done: { type: "array", items: { type: "string" }, description: "Ids of items now set up or settled." },
    skipped: { type: "array", items: { type: "string" }, description: "Ids of items the user does not use or wants to leave." },
    pending: { type: "array", items: { type: "string" }, description: "Ids of items to reopen." },
    notes: { type: "array", items: { type: "object", properties: { id: { type: "string" }, note: { type: "string" } }, required: ["id", "note"], additionalProperties: false }, description: "A short note per item of what the user said, e.g. { id: \"shingles\", note: \"GAF Timberline HDZ\" }." },
    add: { type: "array", items: { type: "object", properties: { label: { type: "string" }, list: { type: "string", enum: ["materials", "labor", "equipment"] }, before: { type: "string", description: "Optional: the id of the item it comes before. Default: after the last item of its list." } }, required: ["label"], additionalProperties: false }, description: "New items to go through." },
    order: { type: "array", items: { type: "string" }, description: "Ids to bring to the front, in this order; the others keep their order after them." }
  }, [], "write", async (run, args) => {
    const ctx = auth(run);
    const ids = (value: unknown) => Array.isArray(value) ? value.map(cleanText).filter(Boolean) : [];
    const { checklist, added } = await updateCalculationsChecklist(ctx, cleanText(run.scratch.threadSubjectId || run.subjectId), {
      done: ids(args.done), skipped: ids(args.skipped), pending: ids(args.pending), order: ids(args.order),
      notes: Object.fromEntries((Array.isArray(args.notes) ? args.notes : []).map(asObject).map((entry) => [cleanText(entry.id), cleanText(entry.note)])),
      add: (Array.isArray(args.add) ? args.add : []).map(asObject).map((entry) => ({ label: cleanText(entry.label), list: cleanText(entry.list), before: cleanText(entry.before) }))
    });
    const pending = checklist.items.filter((item) => item.status === "pending");
    return { ok: true, added, next: pending[0] ? { id: pending[0].id, list: pending[0].list, label: pending[0].label } : null, remaining: pending.slice(1).map((item) => item.id), done: checklist.items.filter((item) => item.status === "done").map((item) => item.id), skipped: checklist.items.filter((item) => item.status === "skipped").map((item) => item.id) };
  })
];

/** The organization's calculations conversation for the list the editor starts on (GP-331), opened with what it is for. A
 * conversation the person never wrote in gets the current opening (GP-304 shortened it). */
export async function ensureMaterialCalculationsConversation(ctx: PlatformAuthContext, focus: Focus = "materials") {
  if (!hasPermission(ctx, PERMISSION)) throw forbidden("material_calculations_permission", "Material calculations need permission to manage company settings.");
  await requireCapability(ctx, "apps.assistant");
  const subject = CALCULATIONS_SUBJECTS[focus] || MATERIAL_CALCULATIONS_SUBJECT;
  const opening = OPENINGS[focus] || OPENINGS.materials;
  let fresh = false;
  const thread = asObject(await getAgentsDatabase().transaction(async (database) => {
    // The organization's calculations, so the organization's conversation (GP-331, shared-conversations.ts).
    const existing = await findSharedThread(database, ctx.orgId, ctx.userId, subject);
    if (existing) {
      const id = cleanText(asObject(existing).id);
      const messages = (await database.prepare("SELECT role, content, data_json FROM agent_messages WHERE thread_id=? ORDER BY created_at, id").all(id)).map(asObject);
      const untouched = messages.every((message) => cleanText(message.role) === "assistant" && cleanText(asObject(safeJson(message.data_json)).source) === "calculations_opening");
      // The same opening: its lines, replies and placeholders (GP-310) unchanged.
      const stored = messages.map((message) => { const data = asObject(safeJson(message.data_json)); return JSON.stringify([String(message.content), data.suggested_replies || [], cleanText(data.composer_placeholder)]); });
      if (!untouched || stored.join("\n") === opening.map((line) => JSON.stringify([line.content, line.suggested_replies || [], line.composer_placeholder || ""])).join("\n")) return existing;
      await database.prepare("DELETE FROM agent_messages WHERE thread_id=?").run(id);
      await database.prepare("UPDATE agent_threads SET title=? WHERE id=?").run(THREAD_TITLE, id);
      fresh = true;
      return { ...asObject(existing), title: THREAD_TITLE };
    }
    fresh = true;
    return createSharedThread({ orgId: ctx.orgId, branchId: ctx.branchId, subjectId: subject, title: THREAD_TITLE });
  }, sharedThreadLock(ctx.orgId, subject)));
  if (fresh) {
    // A conversation opened afresh starts its setup checklist over (GP-308).
    await seedCalculationsChecklist(cleanText(thread.id), focus in CALCULATIONS_SUBJECTS ? focus : "materials");
    // One millisecond apart, so the lines keep their order.
    const at = Date.now();
    for (const [index, line] of opening.entries()) {
      await appendAgentMessage("assistant", ctx.orgId, cleanText(thread.id), { role: "assistant", content: line.content, created_at: new Date(at + index).toISOString(), data: { source: "calculations_opening", focus, ...(line.suggested_replies ? { suggested_replies: line.suggested_replies } : {}), ...(line.composer_placeholder ? { composer_placeholder: line.composer_placeholder } : {}), ...(line.upload ? { upload: line.upload } : {}) } });
    }
  }
  return thread;
}
const safeJson = (value: unknown) => { try { return JSON.parse(String(value || "{}")); } catch { return {}; } };

export async function materialCalculationsConversationContext(ctx: PlatformAuthContext | null, subject: string) {
  // A launched conversation (GP-298, `material-calculations:<topic>`) is about the materials unless it says otherwise.
  const focus = focusOf(subject) || (isCalculationsSubject(subject) ? "materials" : "");
  if (!focus) return "";
  if (!ctx) throw forbidden("material_calculations_user", "Sign in to work on material calculations.");
  if (!hasPermission(ctx, PERMISSION)) throw forbidden("material_calculations_permission", "Material calculations need permission to manage company settings.");
  // The editor's own conversations keep a setup checklist (GP-308); a launched one has its own purpose.
  const checklist = await readCalculationsChecklist(ctx, subject);
  return `## Calculations editor
You are the left side of the calculations editor, in the organization's conversation about its ${focus === "materials" ? "materials" : focus}. The right side shows the organization's default work order as lists, each line in plain English: materials by category (what every roof report and new work order buys), labor (the work each job includes, sized from the measurements, unpriced) and equipment (the dumpster); the navigation metadata's tab names the lists on screen and any line the user opened. Requests are about the ${focus} unless the user says otherwise. Different work orders per kind of job come later. The user is usually a roofer, not technical: talk about shingles, bundles and squares, never JSON, keys or formulas unless they ask.
${calculationsGuideLines(checklist ? "their defaults: the next item on your setup checklist (below)" : "this list (for materials: shingles, then starter and ridge cap, underlayment, ice and water, ventilation, waste)")}
- The right side has tabs: materials, labor, equipment and workflow (the scope-of-work questions, GP-298). Switch to the one you are working on with material_calculations_show; the user can click them too. When they want the lists to differ by kind of roof, offer scope-of-work variants (see that section) and build them here.
${checklist ? `${calculationsChecklistPrompt(checklist)}\n` : ""}${await calculationsLaunchContext(ctx, subject)}`;
}

/** How the calculations are talked through and changed, the same in the editor's own conversations and the Ops configuration flow (GP-374). */
export function calculationsGuideLines(next: string, replyTool = "calculations_reply_options") {
  return `- Talking about a line: use its plain text's wording ("roof squares with the roof's waste, not counting flat roof squares; 3 bundles a square"), never operators or formula notation (no "-", "+", "×") unless the user asks for the math.
- Setting up: the opening asked a first question. After each change, say in one short sentence what you changed, then ask the next question that sets up ${next}, one at a time, until the user says they are done. Ask each question with ${replyTool}: up to 4 short answers to tap and a placeholder saying what else they can type ("Or type any other brand...").
- Shingles: when you ask for the brand (the opening or the first question), put that maker's usual architectural line on the shingles line, its label and its product both (${Object.values(SHINGLE_LINES).map((line) => `${line.label}: ${line.product_id}`).join("; ")}; another maker's from material_calculations_products), so the line reads e.g. "GAF Timberline HDZ", never still "Architectural shingles". Then go on to the next item; do not ask whether they use a different line on some roofs (they bring that up themselves).
- Roofs only for now: the editor does not show gutter lines (only_with "gutters"). Do not bring up gutters or add gutter lines unless the user asks.
- Read with material_calculations_read before your first change and whenever the user may have edited by hand. Then change one line per material_calculations_save_line call: the editor scrolls to each line and types the change out as it lands. Do not repeat the lines back in full; say in a sentence what you changed.
- Brands and products: find them with material_calculations_products and name them by product_id. When the price book lacks a product the user names, keep the line's label as the product name (e.g. "GAF Timberline NS") and say it is not in their price book yet.
- Conditions ("on roofs under 10/12", "when there are valleys") are cases on the line; "3 bundles a square over 10/12" may also mean counting only the squares over 10/12 (terms with a pitch range). If you cannot tell which, ask.
- Labor: every organization starts with the standard sizing of each roofing work item; switch items on or off with calculations_labor_save and give one its own formula (or add work outside the list) with calculations_labor_formula. Pay is set elsewhere later. Equipment: the dumpster with calculations_equipment_save; anything else (roof jacks, a lift, a dump trailer) by formula with calculations_equipment_item. Labor and equipment are only for the Ops tab's lists, never the roof report PDF.
- A file of their own material calculation: read it, map each of its lines onto a line here (change, add or turn off), and ask about anything ambiguous (units, package sizes, which measurement it means) before saving. Then save line by line.`;
}

/*
 * Canned answers (GP-315): a tap on one of the editor's opening suggested replies (or the same words typed) is answered
 * here, without the model: the same edit its tools would make, through the same save (so the editor types the change
 * out), the checklist kept, and the next question with its replies. Anything else, and any opening reply without an
 * answer here, goes to the model as usual. The person cannot tell the difference: it is a speed and cost saving.
 */
type Preset = (run: AgentRun, subject: string) => Promise<{ content: string }>;
const reply = (run: AgentRun, suggested_replies: string[], composer_placeholder: string) =>
  run.renders.push({ type: "reply_options", composer_placeholder, suggested_replies });
async function nextChecklistItem(run: AgentRun, subject: string, change: Parameters<typeof updateCalculationsChecklist>[2]) {
  try { return (await updateCalculationsChecklist(auth(run), subject, change)).checklist.items.find((item) => item.status === "pending") || null; } catch { return null; }
}
const bundlesWords = (rule: MeasurementDefaultsRule) => rule.package?.unit === "bundle" && rule.package.coverage > 0 ? `, ${Math.round(100 / rule.package.coverage) / 100} bundles a square` : "";

/** Puts a maker's usual line on the shingles line (GP-315): the same save the tools make, so the editor types it out. */
export async function applyShingleBrand(run: AgentRun, brand: string) {
  const line = SHINGLE_LINES[brand];
  if (!line) return null;
  await change(run, (settings) => {
    const rule = settings.materials.rules.find((entry) => entry.key === "shingles");
    if (!rule) throw new Error("There is no shingles line.");
    Object.assign(rule, { label: line.label, product_id: line.product_id, product_type: rule.product_type || "Shingles", enabled: true });
    parseMeasurementDefaults(settings);
    return { key: "shingles", change: `Changed the material line "${line.label}".` };
  });
  const ctx = auth(run), { settings } = await readMeasurementDefaults(ctx.orgId);
  const plain = await described(ctx.orgId, settings);
  const shingles = settings.materials.rules.find((entry) => entry.key === "shingles")!;
  const listed = plain(shingles).product ? "" : ` It isn't in your price book yet, so the line goes by that name.`;
  const starter = settings.materials.rules.find((entry) => entry.key === "starter" && entry.enabled);
  const current = starter ? plain(starter).product || starter.label : "";
  return {
    line, done: `Done: your shingles are ${line.label}${bundlesWords(shingles)}.${listed}`,
    // The starter question that follows, with the maker's own starter offered (GP-315).
    starter: starter ? { content: `Next, the starter strip: every roof gets ${current} along the eaves and rakes. Is that the one you use?`,
      replies: ["Yes, that one", ...(line.starter && !current.toLowerCase().startsWith(line.starter.toLowerCase()) ? [`${line.starter} instead`] : []), "Only on the eaves", "We don't use starter"].slice(0, 4) } : null
  };
}
/**
 * Puts a product on one material line, or makes it generic (GP-379: the Ops configuration's ice and water and underlayment
 * suggestions): the label names it, the product by the roofing library's id when there is one, else none, so the line
 * buys its item type. The same save the tools make, so the editor types it out. Says whether the price book has it.
 */
export async function applyLineProduct(run: AgentRun, key: string, product: { label: string; product_id?: string }) {
  const label = cleanText(product.label).slice(0, 120), productId = cleanText(product.product_id);
  if (!label) return null;
  await change(run, (settings) => {
    const rule = settings.materials.rules.find((entry) => entry.key === key);
    if (!rule) throw new Error(`There is no ${key} line.`);
    Object.assign(rule, { label, product_id: productId, enabled: true });
    parseMeasurementDefaults(settings);
    return { key, change: `Changed the material line "${label}".` };
  });
  if (!productId) return { label, listed: true };
  const ctx = auth(run), { settings } = await readMeasurementDefaults(ctx.orgId);
  const rule = settings.materials.rules.find((entry) => entry.key === key)!;
  return { label, listed: !!(await described(ctx.orgId, settings))(rule).product };
}
/** The makers the opening's brand question offers (lowercase), each answered by applyShingleBrand. */
export const SHINGLE_BRANDS = Object.keys(SHINGLE_LINES);

function shingleBrand(brand: string): Preset {
  return async (run, subject) => {
    const applied = (await applyShingleBrand(run, brand))!;
    let content = applied.done;
    const next = await nextChecklistItem(run, subject, { done: ["shingles"], notes: { shingles: applied.line.label } });
    if (next?.id === "starter" && applied.starter) {
      content += `\n\n${applied.starter.content}`;
      reply(run, applied.starter.replies, "Or type the starter you use...");
    } else {
      content += "\n\nWhat would you like to set up next?";
      reply(run, [], "Tell me what to change...");
    }
    return { content };
  };
}
function dumpsterSizes(sizes: number[], label: string): Preset {
  return async (run, subject) => {
    await change(run, (settings) => {
      settings.equipment.enabled = true;
      settings.equipment.dumpster = { label, sizes };
      return { key: "dumpster", list: "equipment", change: "Changed the default equipment." };
    });
    const next = await nextChecklistItem(run, subject, { done: ["equipment_dumpster"], notes: { equipment_dumpster: `${label}: ${sizes.join(", ")} yd` } });
    let content = `Done: every job now gets a ${label.toLowerCase()}, ${sizes.slice(0, -1).join(", ")} or ${sizes.at(-1)} yards, sized for its tear-off.`;
    if (next?.id === "equipment_other") {
      content += "\n\nDo you bring anything else to a job, like roof jacks or a lift?";
      reply(run, ["Roof jacks on steep roofs", "A dump trailer", "Nothing else"], "Or type what else you bring...");
    } else {
      content += "\n\nWhat would you like to set up next?";
      reply(run, [], "Tell me what to change...");
    }
    return { content };
  };
}
const PRESETS: Partial<Record<Focus, Record<string, Preset>>> = {
  materials: Object.fromEntries(Object.keys(SHINGLE_LINES).map((brand) => [brand, shingleBrand(brand)])),
  equipment: { "15, 20 and 30 yard roll-offs": dumpsterSizes([15, 20, 30], "Roll-off") }
};

/** The canned answer to a person's message, when it is one of the opening's suggested replies that has one; else null. */
export async function materialCalculationsPresetReply(run: AgentRun, message: string, previous: JsonObject | null) {
  const data = asObject(previous?.data), focus = cleanText(data.focus) as Focus;
  const subject = cleanText(run.scratch.threadSubjectId || run.subjectId);
  // Only the editor's own conversation, answering the opening's question.
  if (cleanText(data.source) !== "calculations_opening" || !focus || CALCULATIONS_SUBJECTS[focus] !== subject) return null;
  const said = cleanText(message).toLowerCase().replace(/[.!]+$/, "");
  const tapped = (Array.isArray(data.suggested_replies) ? data.suggested_replies : []).map((entry) => cleanText(entry).toLowerCase()).find((entry) => entry === said);
  const preset = tapped ? PRESETS[focus]?.[tapped] : undefined;
  return preset ? preset(run, subject) : null;
}

export function registerMaterialCalculationsAssistantApi(app: FastifyInstance) {
  app.post("/organizations/:orgId/calculations/conversation", async (request) => {
    const { orgId } = request.params as { orgId: string };
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true });
    // `focus` (GP-296): which list's conversation; `launch` (GP-298): the lists, tab and groups to open on, and a topic
    // with its own conversation and starting context.
    const focus = cleanText(asObject(request.body).focus) as Focus;
    const launch = parseCalculationsLaunch((request.body as { launch?: unknown } | null)?.launch);
    const own = (person: PlatformAuthContext) => ensureMaterialCalculationsConversation(person, focus in CALCULATIONS_SUBJECTS ? focus : "materials");
    return { ok: true, thread: await ensureLaunchedCalculationsConversation(ctx, launch, own, MATERIAL_CALCULATIONS_OPENING), launch };
  });
}
