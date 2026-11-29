import { randomUUID } from "node:crypto";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, conflict, notFound, PlatformError } from "../platform/errors.js";
import { editModeAccess, requireEditMode, type EditModeDestination, type EditModeVia } from "./access.js";
import { applyOps, findConflicts, opsBetween, targetsOf, TARGET_PATTERN, validPath, type Conflict, type EditOp, type Json, type JsonObject } from "./ops.js";
import { listChangesets, readChangeset, readDraft, recordChangeset, writeDraft, type ChangesetTarget, type DraftBase } from "./store.js";
import { editTarget, type EditTargetAdapter, type TargetRead } from "./targets.js";

/**
 * Edit mode's drafts, publishes, history and reverts (docs/architecture/edit-mode.md, "Save, undo, preview and
 * publish", "Concurrent edits"). Every function here runs as the signed-in caller and asks `editModeAccess` again.
 */

const MAX_OPS = 1000;
const MAX_VALUE_BYTES = 64 * 1024;
const text = (value: unknown) => String(value ?? "").trim();
const authorOf = (ctx: PlatformAuthContext) => text((ctx.identity as JsonObject | undefined)?.email) || ctx.userId;
function nameOf(ctx: PlatformAuthContext) {
  const user = (ctx.user || {}) as JsonObject;
  return text(user.name) || [text(user.first_name), text(user.last_name)].filter(Boolean).join(" ") || authorOf(ctx);
}
const isObject = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);
const isEmpty = (value: JsonObject | null | undefined) => !value || !Object.keys(value).length;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function requireTarget(target: string) {
  if (!TARGET_PATTERN.test(target)) throw badRequest("edit_mode_target_invalid", `"${target}" is not an edit target.`);
  const found = editTarget(target);
  if (!found) throw badRequest("edit_mode_target_unknown", `Nothing on this platform edits ${target.split(":")[0]} targets.`);
  return found;
}

async function readFor(adapter: EditTargetAdapter, orgId: string, id: string, destination: EditModeDestination): Promise<TargetRead> {
  if (destination === "library") {
    if (!adapter.library) throw badRequest("edit_mode_library_unsupported", `${adapter.prefix} targets have no library defaults.`);
    return adapter.library.read(id);
  }
  return adapter.read(orgId, id);
}

/** Checks a draft body: operation shapes, targets that exist, paths, sizes. */
function parseOps(value: unknown): EditOp[] {
  if (!Array.isArray(value)) throw badRequest("edit_mode_ops_invalid", "ops must be a list.");
  if (value.length > MAX_OPS) throw badRequest("edit_mode_draft_too_large", `A draft holds at most ${MAX_OPS} changes. Publish or discard some first.`);
  return value.map((raw, index) => {
    if (!isObject(raw)) throw badRequest("edit_mode_ops_invalid", `Change ${index + 1} is not an object.`);
    const op: EditOp = { id: text(raw.id).slice(0, 60) || `op${index}`, target: text(raw.target), op: raw.op === "unset" ? "unset" : "set", path: raw.path as string[] };
    if (raw.op !== "set" && raw.op !== "unset") throw badRequest("edit_mode_ops_invalid", `Change ${index + 1} must set or unset.`);
    requireTarget(op.target);
    if (!validPath(op.path)) throw badRequest("edit_mode_ops_invalid", `Change ${index + 1} has an invalid path.`);
    if (op.op === "set") {
      if (raw.value === undefined) throw badRequest("edit_mode_ops_invalid", `Change ${index + 1} sets no value.`);
      if (JSON.stringify(raw.value).length > MAX_VALUE_BYTES) throw badRequest("edit_mode_ops_invalid", `Change ${index + 1} is too large.`);
      op.value = raw.value as Json;
    }
    return op;
  });
}
function parseBases(value: unknown, targets: string[]): Record<string, DraftBase> {
  const bases: Record<string, DraftBase> = {};
  const raw = isObject(value) ? value : {};
  for (const target of targets) {
    const base = raw[target];
    if (!isObject(base)) continue;
    const baseValue = base.value === null || base.value === undefined ? null : base.value;
    if (baseValue !== null && (!isObject(baseValue) || JSON.stringify(baseValue).length > MAX_VALUE_BYTES)) throw badRequest("edit_mode_base_invalid", `The base of ${target} is not valid.`);
    bases[target] = { revision: Math.max(0, Math.floor(Number(base.revision) || 0)), value: baseValue as JsonObject | null };
  }
  return bases;
}

export async function getAccess(ctx: PlatformAuthContext) {
  const access = await editModeAccess(ctx);
  const organization = access.allowed ? { id: ctx.orgId, name: text((ctx.organization as JsonObject | undefined)?.name) } : undefined;
  return { ok: true, ...access, ...(organization ? { organization } : {}) };
}

/** The caller's own draft, and the published value of each target it touches (so a page can preview at once). */
export async function getDraft(ctx: PlatformAuthContext, via: EditModeVia = {}) {
  await requireEditMode(ctx, "organization", via);
  const draft = await readDraft(ctx.orgId, ctx.userId);
  const published = await readTargets(ctx, targetsOf(draft.ops), draft.destination, via);
  return { ok: true, draft, published: published.targets };
}

export async function putDraft(ctx: PlatformAuthContext, body: unknown, via: EditModeVia = {}) {
  const input = isObject(body) ? body : {};
  const destination: EditModeDestination = input.destination === "library" ? "library" : "organization";
  await requireEditMode(ctx, destination, via);
  const ops = parseOps(input.ops ?? []);
  const targets = targetsOf(ops);
  const bases = parseBases(input.bases ?? input.base_revisions, targets);
  for (const target of targets) {
    // A base the browser did not send is the published value now.
    if (!bases[target]) {
      const { adapter, id } = requireTarget(target);
      const read = await readFor(adapter, ctx.orgId, id, destination);
      bases[target] = { revision: read.revision, value: read.value };
    }
  }
  const expected = Math.max(0, Math.floor(Number(input.expected_revision) || 0));
  const draft = await writeDraft(ctx.orgId, ctx.userId, { destination, ops, bases }, expected);
  return { ok: true, draft };
}

/**
 * Published values (organization or library) for a list of targets. A target whose kind nothing registered, or that
 * has no library defaults, is listed in `unavailable` (the page may show editables before their library's adapter is
 * on the server); the editor shows those read-only.
 */
export async function readTargets(ctx: PlatformAuthContext, targets: string[], destination: EditModeDestination = "organization", via: EditModeVia = {}) {
  if (targets.length > 100) throw badRequest("edit_mode_too_many_targets", "Ask for at most 100 targets at once.");
  await requireEditMode(ctx, destination, via);
  const out: Record<string, TargetRead & { label: string }> = {};
  const unavailable: string[] = [];
  for (const target of targets) {
    if (!TARGET_PATTERN.test(target)) throw badRequest("edit_mode_target_invalid", `"${target}" is not an edit target.`);
    const found = editTarget(target);
    if (!found || (destination === "library" && !found.adapter.library)) { unavailable.push(target); continue; }
    const read = await readFor(found.adapter, ctx.orgId, found.id, destination);
    out[target] = { ...read, label: found.adapter.label?.(found.id) || found.id };
  }
  return { ok: true, destination, targets: out, unavailable };
}

type Prepared = { target: string; adapter: EditTargetAdapter; id: string; label: string; current: TargetRead; value: JsonObject | null; conflicts: Conflict[]; errors: string[] };

/**
 * The core of publish and revert: applies operations to the value of each target as it is now, refuses the whole
 * change when any target conflicts (the same property changed by someone else since `bases`) or fails its checks, then
 * writes every changed target and records one changeset. Targets are in different stores, so a write that fails part
 * way puts the targets already written back to what they were before returning the error.
 */
async function publishOps(ctx: PlatformAuthContext, input: { destination: EditModeDestination; ops: EditOp[]; bases: Record<string, DraftBase>; note: string; reverts?: string }) {
  const { destination, ops, bases } = input;
  const prepared: Prepared[] = [];
  // Everything this publish writes, so a check can count what the same changeset publishes (a button's new flow).
  const publishing = { targets: targetsOf(ops) };
  for (const target of targetsOf(ops)) {
    const { adapter, id } = requireTarget(target);
    if (!(await adapter.exists(ctx, id))) {
      prepared.push({ target, adapter, id, label: id, current: { value: null, revision: 0 }, value: null, conflicts: [], errors: [`${target} does not exist.`] });
      continue;
    }
    const current = await readFor(adapter, ctx.orgId, id, destination);
    const base = bases[target] ?? { revision: current.revision, value: current.value };
    const conflicts = base.revision === current.revision ? [] : findConflicts(target, base.value, current.value, ops);
    const applied = applyOps(current.value, ops, target);
    const value = isEmpty(applied) ? null : applied;
    const check = destination === "library" ? adapter.library?.check ?? adapter.check : adapter.check;
    const errors = value ? await check(ctx, id, value, publishing) : [];
    prepared.push({ target, adapter, id, label: adapter.label?.(id) || id, current, value, conflicts, errors });
  }
  const conflicts = prepared.flatMap((entry) => entry.conflicts);
  if (conflicts.length) {
    throw conflict("edit_mode_conflict", `Someone else published ${[...new Set(conflicts.map((c) => c.target))].join(", ")} since you started. Choose whose change to keep.`, {
      conflicts, current: Object.fromEntries(prepared.filter((entry) => entry.conflicts.length).map((entry) => [entry.target, entry.current]))
    });
  }
  const errors = prepared.flatMap((entry) => entry.errors.map((message) => ({ target: entry.target, message })));
  if (errors.length) throw badRequest("edit_mode_invalid", `Not published: ${errors.slice(0, 3).map((e) => e.message).join(" ")}`, { errors });

  // Targets that publish something others depend on (a flow version) are written first, so a failure part way never
  // leaves a published button pointing at an unpublished flow.
  const changed = prepared.filter((entry) => !same(entry.value, isEmpty(entry.current.value) ? null : entry.current.value))
    .sort((a, b) => (a.adapter.order ?? 100) - (b.adapter.order ?? 100));
  const changesetId = "emc_" + randomUUID().replace(/-/g, "").slice(0, 20);
  const by = authorOf(ctx);
  const written: Array<{ entry: Prepared; revision: number }> = [];
  const write = (entry: Prepared, value: JsonObject | null, expected: number) => destination === "library"
    ? entry.adapter.library!.write({ ctx, author: { kind: "person", id: by } }, entry.id, value, expected, input.note || `Edit mode ${changesetId}`)
    : entry.adapter.write(ctx, entry.id, value, expected, { note: input.note, changeset_id: changesetId, by });
  try {
    for (const entry of changed) written.push({ entry, revision: (await write(entry, entry.value, entry.current.revision)).revision });
  } catch (error) {
    for (const done of written.reverse()) await write(done.entry, done.entry.current.value, done.revision).catch(() => undefined);
    if (error instanceof PlatformError && error.statusCode === 409) {
      throw conflict("edit_mode_conflict", "Someone published at the same moment. Try again.", { conflicts: [], current: {} });
    }
    throw error;
  }
  if (!written.length) return { changeset: null, targets: [] as ChangesetTarget[] };
  const targets: ChangesetTarget[] = written.map(({ entry, revision }) => ({
    target: entry.target, label: entry.label, before: entry.current.value, after: entry.value, revision_before: entry.current.revision, revision_after: revision
  }));
  const changeset = await recordChangeset({
    id: changesetId, organization_id: ctx.orgId, destination, author_id: by, author_name: nameOf(ctx), note: input.note.slice(0, 200), reverts: input.reverts || "", targets
  });
  const { publishRealtimeEvent } = await import("../platform/realtime.js");
  await publishRealtimeEvent({
    organization_id: ctx.orgId, topic: "ui_overlays.changed",
    payload: { changeset_id: changeset.id, destination, by: changeset.author_name, targets: targets.map((t) => ({ target: t.target, label: t.label, revision: t.revision_after })) }
  }).catch(() => undefined);
  return { changeset, targets };
}

/** Publishes the caller's draft as one changeset; what was published leaves the draft. */
export async function publishDraft(ctx: PlatformAuthContext, body: unknown, via: EditModeVia = {}) {
  const input = isObject(body) ? body : {};
  const draft = await readDraft(ctx.orgId, ctx.userId);
  await requireEditMode(ctx, draft.destination, via);
  if (input.draft_revision !== undefined && Number(input.draft_revision) !== draft.revision) {
    throw conflict("edit_mode_draft_conflict", "Your draft changed in another tab. Check it and publish again.", { revision: draft.revision });
  }
  if (input.destination !== undefined && input.destination !== draft.destination) throw badRequest("edit_mode_destination_mismatch", "The draft is for another destination.");
  if (!draft.ops.length) throw badRequest("edit_mode_nothing_to_publish", "There are no changes to publish.");
  const note = text(input.note).slice(0, 200);
  if (/[<>]/.test(note)) throw badRequest("edit_mode_note_invalid", "A note is plain text.");
  const result = await publishOps(ctx, { destination: draft.destination, ops: draft.ops, bases: draft.bases, note });
  const cleared = await writeDraft(ctx.orgId, ctx.userId, { destination: draft.destination, ops: [], bases: {} }, draft.revision);
  return { ok: true, changeset: result.changeset, draft: cleared };
}

export async function history(ctx: PlatformAuthContext, query: { target?: unknown; limit?: unknown }) {
  const access = await requireEditMode(ctx);
  const target = text(query.target);
  if (target && !TARGET_PATTERN.test(target)) throw badRequest("edit_mode_target_invalid", "Not an edit target.");
  const changesets = await listChangesets(ctx.orgId, { ...(target ? { target } : {}), library: access.destinations.includes("library"), limit: Number(query.limit) || 50 });
  return { ok: true, changesets };
}

/** Publishes the earlier state of a changeset's targets as a new changeset (refused where someone changed the same property since). */
export async function revertChangeset(ctx: PlatformAuthContext, changesetId: string, body: unknown) {
  const changeset = await readChangeset(changesetId);
  if (!changeset) throw notFound("edit_mode_changeset_missing", "No such changeset.");
  if (changeset.destination === "organization" && changeset.organization_id !== ctx.orgId) throw notFound("edit_mode_changeset_missing", "No such changeset.");
  await requireEditMode(ctx, changeset.destination);
  const input = isObject(body) ? body : {};
  const ops: EditOp[] = [];
  const bases: Record<string, DraftBase> = {};
  for (const target of changeset.targets) {
    ops.push(...opsBetween(target.target, target.after, target.before, `revert_${target.target}_`));
    bases[target.target] = { revision: target.revision_after, value: target.after };
  }
  if (!ops.length) throw badRequest("edit_mode_nothing_to_publish", "That changeset changed nothing.");
  const note = text(input.note).slice(0, 200) || `Revert ${changeset.note || changeset.id}`.slice(0, 200);
  const result = await publishOps(ctx, { destination: changeset.destination, ops, bases, note, reverts: changeset.id });
  if (!result.changeset) throw badRequest("edit_mode_nothing_to_publish", "Those targets already have their earlier state.");
  return { ok: true, changeset: result.changeset };
}


