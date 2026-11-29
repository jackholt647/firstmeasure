import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest } from "../platform/errors.js";
import { authoringAccess, editModeAccess } from "./access.js";
import { registerEditModeAdapters } from "./adapters.js";
import { applyOps, changedPaths, targetsOf, type EditOp, type JsonObject } from "./ops.js";
import { getDraft, publishDraft, putDraft } from "./service.js";
import { readDraft, type Draft } from "./store.js";
import { editTarget, splitTarget } from "./targets.js";

/**
 * Test mode (docs/architecture/edit-mode.md, "Test mode"; flows-slots-decisions.md 14a). It is not a second draft:
 * it is the person's own edit-mode draft, reached through the assistant's authoring tools (`authoringAccess`) as well
 * as the visual editor. Whatever the draft adds or changes is drawn for its owner only, outside edit mode too, with a
 * **Test** pill, and a flow started from a Test button is a test run (every effect a dry run, flows/runs.ts). Publish
 * writes the whole draft as one changeset: the flow's version (`flowdef:`) and its button (`slot:`) together.
 */

// The slot and flow adapters are what this reads and writes through (registered once, also by the routes).
registerEditModeAdapters();

export const VIA = { authoring: true } as const;
const text = (value: unknown) => String(value ?? "").trim();
const isObject = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
let opCounter = 0;
const opId = () => `tm${Date.now().toString(36)}${(opCounter++).toString(36)}`;

async function canSeeOwnDraft(ctx: PlatformAuthContext) {
  if (authoringAccess(ctx).allowed) return true;
  return (await editModeAccess(ctx)).allowed;
}

/** What each target of a draft is now (published) and will be (published with the draft applied). */
async function draftTargets(ctx: PlatformAuthContext, draft: Draft) {
  const out: Array<{ target: string; prefix: string; id: string; label: string; published: JsonObject | null; next: JsonObject }> = [];
  for (const target of targetsOf(draft.ops)) {
    const found = editTarget(target);
    if (!found) continue;
    const { prefix, id } = splitTarget(target);
    const current = await found.adapter.read(ctx.orgId, id);
    out.push({ target, prefix, id, label: found.adapter.label?.(id) || id, published: current.value, next: applyOps(current.value, draft.ops, target) });
  }
  return out;
}

/** Item ids a slot draft adds or changes compared with what is published (the ones drawn with a Test pill). */
function changedItems(published: JsonObject | null, next: JsonObject) {
  const ids = new Set<string>();
  const before = new Map(((published?.added || []) as JsonObject[]).map((item) => [text(item.id), item]));
  for (const item of (next.added || []) as JsonObject[]) if (!same(before.get(text(item.id)), item)) ids.add(text(item.id));
  const was = isObject(published?.changes) ? published!.changes as JsonObject : {};
  for (const [id, change] of Object.entries(isObject(next.changes) ? next.changes as JsonObject : {})) if (!same(was[id], change)) ids.add(id);
  return [...ids];
}

/**
 * The owner's test draft as a page draws it (`GET /v1/platform/organizations/:orgId/slots` adds it as `test`): each
 * slot's whole overlay with the draft applied, the items to mark Test, and the flows whose newest version a Test
 * button plays. Null when the person has no draft or may no longer use one. Never anyone else's draft.
 */
export async function testView(ctx: PlatformAuthContext) {
  const draft = await readDraft(ctx.orgId, ctx.userId);
  if (!draft.ops.length || draft.destination !== "organization") return null;
  if (!(await canSeeOwnDraft(ctx))) return null;
  const slots: Record<string, JsonObject> = {}, items: Record<string, string[]> = {}, flows = new Set<string>();
  for (const entry of await draftTargets(ctx, draft)) {
    if (entry.prefix === "flowdef") { flows.add(entry.id); continue; }
    if (entry.prefix !== "slot") continue;
    slots[entry.id] = entry.next;
    const changed = changedItems(entry.published, entry.next);
    if (changed.length) items[entry.id] = changed;
    for (const item of (entry.next.added || []) as JsonObject[]) {
      const action = isObject(item.action) ? item.action : null;
      if (action?.type === "flow" && changed.includes(text(item.id))) flows.add(text(action.flow_id));
    }
  }
  return { revision: draft.revision, slots, items, flows: [...flows] };
}

/** Plain-language list of what the draft would publish, for the assistant to tell the person. */
export async function describeTestDraft(ctx: PlatformAuthContext) {
  const { draft } = await getDraft(ctx, VIA);
  const changes: JsonObject[] = [];
  for (const entry of await draftTargets(ctx, draft)) {
    if (entry.prefix === "flowdef") {
      const { readVersion } = await import("../flows/storage.js");
      const version = Number(entry.next.version) || 0;
      const found = version ? await readVersion(ctx.orgId, entry.id, version) : null;
      changes.push({ target: entry.target, kind: "flow", flow_id: entry.id, name: found?.name || entry.id, version, published_version: Number(entry.published?.version) || 0 });
      continue;
    }
    if (entry.prefix === "slot") {
      const ids = changedItems(entry.published, entry.next);
      const added = ((entry.next.added || []) as JsonObject[]).filter((item) => ids.includes(text(item.id)));
      const changed = ids.filter((id) => !added.some((item) => text(item.id) === id)).map((id) => ({ item_id: id, change: ((entry.next.changes || {}) as JsonObject)[id] || null }));
      changes.push({ target: entry.target, kind: "slot", slot: entry.id, label: entry.label,
        added: added.map((item) => ({ item_id: text(item.id), label: item.label ?? "", icon: item.icon || "", emphasis: item.emphasis || "default", action: item.action || null })), changed });
      continue;
    }
    changes.push({ target: entry.target, kind: entry.prefix, paths: changedPaths(entry.published, entry.next).map((path) => path.join(".")) });
  }
  return { revision: draft.revision, empty: !draft.ops.length, changes };
}

/** The owner's open pages redraw their slots (only theirs: the event names them), so a Test button appears in place. */
async function tellOwner(ctx: PlatformAuthContext) {
  const { publishRealtimeEvent } = await import("../platform/realtime.js");
  await publishRealtimeEvent({ organization_id: ctx.orgId, topic: "platform.slots.test_draft", user_ids: [ctx.userId], payload: { by: ctx.userId } }).catch(() => undefined);
}

/**
 * Adds operations to the person's draft (one save, the draft's revision checked). Each target the draft did not touch
 * yet gets its base from the published value now, as the editor's saves do.
 */
export async function changeTestDraft(ctx: PlatformAuthContext, ops: Array<Omit<EditOp, "id">>) {
  if (!ops.length) throw badRequest("test_mode_nothing", "Nothing to change.");
  const current = await readDraft(ctx.orgId, ctx.userId);
  if (current.ops.length && current.destination !== "organization") throw badRequest("test_mode_library_draft", "Your draft is for library defaults. Publish or discard it in edit mode first.");
  const next = [...current.ops, ...ops.map((op) => ({ ...op, id: opId() }))];
  const saved = await putDraft(ctx, { destination: "organization", ops: next, bases: current.bases, expected_revision: current.revision }, VIA);
  await tellOwner(ctx);
  return saved.draft;
}

/** Drops the whole draft (test buttons and the flow versions they pointed at; the saved versions stay in history). */
export async function discardTestDraft(ctx: PlatformAuthContext) {
  const current = await readDraft(ctx.orgId, ctx.userId);
  if (!current.ops.length) return { discarded: 0 };
  await putDraft(ctx, { destination: current.destination, ops: [], bases: {}, expected_revision: current.revision }, VIA);
  await tellOwner(ctx);
  return { discarded: targetsOf(current.ops).length };
}

/** Publishes the draft as one changeset, with who approved it in the note. The approval itself is checked by the caller. */
export async function publishTestDraft(ctx: PlatformAuthContext, input: { note: string }) {
  const current = await readDraft(ctx.orgId, ctx.userId);
  const result = await publishDraft(ctx, { draft_revision: current.revision, note: input.note.replace(/[<>]/g, "").slice(0, 200) }, VIA);
  await tellOwner(ctx);
  return result;
}

