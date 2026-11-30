// The calculations editor assistant's setup checklist (GP-308, docs/architecture/global-assistant.md, "Material
// calculations").
//
// Each of the organization's calculations conversations (GP-331: one for everyone, as the defaults are; `material-calculations`, `labor-calculations`,
// `equipment-calculations`) keeps a hidden list of what is left to set up: materials, then labor, then equipment, in
// that order unless the person's answers change it. It is the assistant's, never shown in the editor: the per-turn
// prompt lists the next item, the remaining ones in order and those done or skipped, and the
// `material_calculations_checklist` tool marks, reorders and adds items. The state lives in the agents database beside
// the conversation (agent_meta, keyed by the thread), found only through the organization's thread.

import { getAgentsDatabase, readAgentMeta, writeAgentMeta } from "../agents/storage.js";
import { findSharedThread, sharedThreadLock } from "../assistant/shared-conversations.js";
import { asObject, cleanText } from "../agents/util.js";
import type { PlatformAuthContext } from "../platform/auth.js";

export type ChecklistList = "materials" | "labor" | "equipment";
export type ChecklistStatus = "pending" | "done" | "skipped";
export type ChecklistItem = { id: string; label: string; list: ChecklistList; status: ChecklistStatus; note?: string };
export type CalculationsChecklist = { thread_id: string; items: ChecklistItem[] };

const LISTS: ChecklistList[] = ["materials", "labor", "equipment"];
const LIST_OF_SUBJECT: Record<string, ChecklistList> = { "material-calculations": "materials", "labor-calculations": "labor", "equipment-calculations": "equipment" };

/** The default order an organization's roofing defaults are set up in (roofs only: no gutters, GP-305). */
export const DEFAULT_CALCULATIONS_CHECKLIST: readonly Omit<ChecklistItem, "status">[] = [
  { id: "shingles", list: "materials", label: "Shingles: the brand and line they use, and bundles a square" },
  { id: "starter", list: "materials", label: "Starter strip" },
  { id: "hip_ridge_cap", list: "materials", label: "Hip and ridge cap" },
  { id: "drip_edge", list: "materials", label: "Drip edge" },
  { id: "ice_water", list: "materials", label: "Ice and water shield: where they put it (eaves, valleys, how far up)" },
  { id: "underlayment", list: "materials", label: "Underlayment" },
  { id: "valley_metal", list: "materials", label: "Valley metal (or a woven or closed-cut valley with none)" },
  { id: "flashing", list: "materials", label: "Step and headwall flashing" },
  { id: "ventilation", list: "materials", label: "Ridge vent and other ventilation" },
  { id: "nails", list: "materials", label: "Nails and fasteners" },
  { id: "accessories", list: "materials", label: "Accessories: pipe boots, sealant, paint" },
  { id: "low_slope", list: "materials", label: "Low-slope roofing sheets on the flat parts" },
  { id: "roof_waste", list: "materials", label: "The roof's waste" },
  { id: "labor_overview", list: "labor", label: "Switch to labor (material_calculations_show) and explain, briefly, how each item is sized from the roof report" },
  { id: "labor_differences", list: "labor", label: "What their crew does, and does differently: work they skip or subcontract, steep roofs, extra layers to tear off" },
  { id: "equipment_dumpster", list: "equipment", label: "Switch to equipment (material_calculations_show): the dumpster and the container sizes their hauler offers" },
  { id: "equipment_other", list: "equipment", label: "Anything else they bring to a job: roof jacks, a lift, a dump trailer" }
];

const metaKey = (threadId: string) => `calculations_checklist:${threadId}`;
/** The list a subject's checklist starts on, or "" for a conversation without a checklist (launched topics have their own purpose). */
export const checklistListOf = (subject: string) => LIST_OF_SUBJECT[cleanText(subject)] || "";

/** The default checklist with the list the conversation is about first, then the others in the default order. */
export function defaultCalculationsChecklist(first: ChecklistList = "materials"): ChecklistItem[] {
  const order = [first, ...LISTS.filter((list) => list !== first)];
  return order.flatMap((list) => DEFAULT_CALCULATIONS_CHECKLIST.filter((item) => item.list === list).map((item) => ({ ...item, status: "pending" as const })));
}

/** The organization's conversation for a subject (GP-331, shared-conversations.ts), never another organization's. */
async function ownThreadId(ctx: PlatformAuthContext, subject: string) {
  const row = await getAgentsDatabase().transaction((database) => findSharedThread(database, ctx.orgId, ctx.userId, subject), sharedThreadLock(ctx.orgId, subject));
  return cleanText(asObject(row).id);
}

function parsed(threadId: string, raw: string): CalculationsChecklist | null {
  try {
    const value = asObject(JSON.parse(raw));
    const items = (Array.isArray(value.items) ? value.items : []).map(asObject).map((item): ChecklistItem => ({
      id: cleanText(item.id), label: cleanText(item.label),
      list: LISTS.includes(item.list as ChecklistList) ? item.list as ChecklistList : "materials",
      status: (["pending", "done", "skipped"] as const).includes(item.status as ChecklistStatus) ? item.status as ChecklistStatus : "pending",
      ...(cleanText(item.note) ? { note: cleanText(item.note) } : {})
    })).filter((item) => item.id && item.label);
    return items.length ? { thread_id: threadId, items } : null;
  } catch { return null; }
}

/** Starts a conversation's checklist from the default, replacing any it had (a conversation opened afresh). */
export async function seedCalculationsChecklist(threadId: string, first: ChecklistList) {
  const checklist = { thread_id: threadId, items: defaultCalculationsChecklist(first) };
  await writeAgentMeta(metaKey(threadId), JSON.stringify({ items: checklist.items }));
  return checklist;
}

/**
 * Conversations whose checklist is seeded from data rather than the default (GP-374: the Ops configuration agentic flow,
 * `agentic-flow:ops_configuration`, goes through its flow's steps in their order). The seed reads the organization's copy.
 */
type ChecklistSeed = (ctx: PlatformAuthContext) => Promise<Omit<ChecklistItem, "status">[]>;
const SEEDS = new Map<string, ChecklistSeed>();
export function registerCalculationsChecklistSeed(subject: string, seed: ChecklistSeed) { SEEDS.set(cleanText(subject), seed); }

/** The caller's checklist for one of their calculations conversations, seeded on first use; null without one. */
export async function readCalculationsChecklist(ctx: PlatformAuthContext, subject: string) {
  const first = checklistListOf(subject), seed = SEEDS.get(cleanText(subject));
  if (!first && !seed) return null;
  const threadId = await ownThreadId(ctx, subject);
  if (!threadId) return null;
  const stored = parsed(threadId, await readAgentMeta(metaKey(threadId)));
  if (stored) return stored;
  if (!seed) return seedCalculationsChecklist(threadId, first as ChecklistList);
  const items = (await seed(ctx).catch(() => [])).filter((item) => cleanText(item.id) && cleanText(item.label)).map((item) => ({ ...item, status: "pending" as const }));
  const checklist = { thread_id: threadId, items: items.length ? items : defaultCalculationsChecklist("materials") };
  await writeAgentMeta(metaKey(threadId), JSON.stringify({ items: checklist.items }));
  return checklist;
}

export type ChecklistChange = { done?: string[]; skipped?: string[]; pending?: string[]; notes?: Record<string, string>; add?: { label: string; list?: string; before?: string }[]; order?: string[] };

const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "item";

/** Applies one change to the caller's own checklist: statuses and notes, new items, then the order. */
export async function updateCalculationsChecklist(ctx: PlatformAuthContext, subject: string, change: ChecklistChange) {
  const checklist = await readCalculationsChecklist(ctx, subject);
  if (!checklist) throw new Error("The setup checklist belongs to the calculations editor's own conversation.");
  const items = checklist.items;
  const find = (id: string) => {
    const item = items.find((entry) => entry.id === cleanText(id));
    if (!item) throw new Error(`There is no checklist item ${cleanText(id)}: use an id from the checklist.`);
    return item;
  };
  for (const [status, ids] of [["done", change.done], ["skipped", change.skipped], ["pending", change.pending]] as const) for (const id of ids || []) find(id).status = status;
  for (const [id, note] of Object.entries(change.notes || {})) { const item = find(id); if (cleanText(note)) item.note = cleanText(note).slice(0, 200); else delete item.note; }
  const added: string[] = [];
  for (const entry of change.add || []) {
    const label = cleanText(entry.label).slice(0, 200);
    if (!label) throw new Error("A new checklist item needs a label.");
    let id = slug(label);
    for (let n = 2; items.some((item) => item.id === id); n++) id = `${slug(label)}_${n}`;
    const list = LISTS.includes(entry.list as ChecklistList) ? entry.list as ChecklistList : "materials";
    const item: ChecklistItem = { id, label, list, status: "pending" };
    const before = cleanText(entry.before) ? items.indexOf(find(cleanText(entry.before))) : -1;
    // Without a place: after the last item of its list.
    const last = items.map((row) => row.list).lastIndexOf(list);
    items.splice(before >= 0 ? before : last >= 0 ? last + 1 : items.length, 0, item);
    added.push(id);
  }
  if (change.order?.length) {
    // The items named come first, in that order; the rest keep theirs after them.
    const named = [...new Set(change.order.map((id) => find(id)))];
    checklist.items = [...named, ...items.filter((item) => !named.includes(item))];
  }
  await writeAgentMeta(metaKey(checklist.thread_id), JSON.stringify({ items: checklist.items }));
  return { checklist, added };
}

/** What the assistant is told every turn: the next item, the rest in order, and what is done or skipped. */
export function calculationsChecklistPrompt(checklist: CalculationsChecklist, options: { switchLists?: boolean } = {}) {
  const pending = checklist.items.filter((item) => item.status === "pending");
  const line = (item: ChecklistItem) => `${item.id} [${item.list}]: ${item.label}${item.note ? ` (${item.note})` : ""}`;
  const closed = (status: ChecklistStatus) => checklist.items.filter((item) => item.status === status);
  return `## Your setup checklist
Your own list of what to go through with the user to set up their defaults, in order: materials, then labor, then equipment unless something they said changes it. It is not shown to the user; do not read it out or mention it, just work through it.
- Next: ${pending[0] ? line(pending[0]) : "nothing left. Ask whether there is anything else they want to change."}
${pending.length > 1 ? `- Then, in order:\n${pending.slice(1).map((item) => `  - ${line(item)}`).join("\n")}` : "- Then: nothing."}
- Done: ${closed("done").map(line).join("; ") || "none yet"}
- Skipped: ${closed("skipped").map(line).join("; ") || "none"}
Keep it current with material_calculations_checklist in the same turn as each change: mark an item done when it is set up or the user is happy with it (with a short note of what they said), skipped when they do not use it or want to leave it, reorder when what they said changes what should come next, and add an item for anything new they bring up. Answers that cover later items (a shingle line's own starter and ridge cap) close those too. Then ask about the next remaining item, one at a time.${options.switchLists === false ? "" : " When the next item is labor or equipment, switch the editor to it with material_calculations_show before asking."}`;
}
