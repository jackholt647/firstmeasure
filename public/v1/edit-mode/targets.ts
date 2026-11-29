import type { PlatformAuthContext } from "../platform/auth.js";
import type { Json, JsonObject } from "./ops.js";

/**
 * The server half of edit mode's registration contract (docs/architecture/edit-mode.md, "What is stored").
 *
 * Edit mode stores no slot or flow data of its own kind: each library that has editables registers a **target
 * adapter** for its prefix (`slot`, `flow`, `flows`), which reads the organization's published value with its
 * revision, checks a value before it is published (the slot exists and accepts it, actions are real and the publisher
 * may run them, labels are text, presentation values are declared), and writes it. Edit mode keeps the drafts, applies
 * them, finds conflicts, writes one changeset across every target a publish touches and keeps the history.
 *
 * A library whose values have no store yet (flow presentation overrides) uses `uiOverlayTarget`, which keeps them in
 * edit mode's `ui_overlays` table (store.ts). Slot overlays live in the slot library's own store
 * (`platform_slot_overlays`, slots.md) and its adapter writes there.
 */

export type TargetRead = { value: JsonObject | null; revision: number };
export type TargetWriteMeta = { note: string; changeset_id: string; by: string };
export type PublishingSet = { targets: string[] };
export type LibraryCaller = { ctx: PlatformAuthContext; author: { kind: "person"; id: string } };

export type EditTargetAdapter = {
  /** The part before the colon: `slot` for `slot:project.header.actions`. */
  prefix: string;
  /** What the edit bar and history call a target ("Project header buttons"), when the browser did not say. */
  label?(id: string): string;
  /** Whether the id names something real (a declared slot, a flow of this organization). Unknown ids are refused. */
  exists(ctx: PlatformAuthContext, id: string): Promise<boolean> | boolean;
  /** The organization's published value and its revision (0 and null: nothing published). */
  read(orgId: string, id: string): Promise<TargetRead>;
  /**
   * Every problem with publishing `value` (empty: fine). Runs as the publisher: actions they could not run are refused.
   * `publishing.targets` is every target the same changeset writes (a button whose flow it also publishes passes).
   */
  check(ctx: PlatformAuthContext, id: string, value: JsonObject, publishing?: PublishingSet): Promise<string[]> | string[];
  /** Write order inside one publish, lower first (default 100): what others point at goes first. */
  order?: number;
  /**
   * Writes `value` (null: back to the defaults) when the stored revision is `expected`, and returns the new revision.
   * Throws a 409 PlatformError otherwise. Called only after every target of the publish passed `check`.
   */
  write(ctx: PlatformAuthContext, id: string, value: JsonObject | null, expected: number, meta: TargetWriteMeta): Promise<{ revision: number }>;
  /**
   * The library defaults destination (platform administrators only), when this kind of target has one: the same
   * value shape, written through the config library's writer with its author, revision and note.
   */
  library?: {
    read(id: string): Promise<TargetRead>;
    check?(ctx: PlatformAuthContext, id: string, value: JsonObject): Promise<string[]> | string[];
    write(caller: LibraryCaller, id: string, value: JsonObject | null, expected: number, note: string): Promise<{ revision: number }>;
  };
};

const adapters = new Map<string, EditTargetAdapter>();

export function registerEditTarget(adapter: EditTargetAdapter) {
  if (!/^[a-z][a-z0-9_]{0,20}$/.test(adapter.prefix)) throw new Error(`Edit target prefix "${adapter.prefix}" is not valid.`);
  adapters.set(adapter.prefix, adapter);
}
export function unregisterEditTargetForTests(prefix: string) { adapters.delete(prefix); }
export function editTargetPrefixes() { return [...adapters.keys()].sort(); }

export function splitTarget(target: string) {
  const at = target.indexOf(":");
  return { prefix: target.slice(0, at), id: target.slice(at + 1) };
}
export function editTarget(target: string) {
  const { prefix, id } = splitTarget(target);
  const adapter = adapters.get(prefix);
  return adapter ? { adapter, id } : null;
}

/**
 * A target kept in edit mode's own `ui_overlays` table, for libraries whose values have no store of their own.
 * The library supplies what is real and the checks; edit mode supplies storage and revisions.
 */
export function uiOverlayTarget(options: {
  prefix: string;
  label?(id: string): string;
  exists(ctx: PlatformAuthContext, id: string): Promise<boolean> | boolean;
  check(ctx: PlatformAuthContext, id: string, value: JsonObject, publishing?: PublishingSet): Promise<string[]> | string[];
  library?: EditTargetAdapter["library"];
}): EditTargetAdapter {
  const target = (id: string) => `${options.prefix}:${id}`;
  return {
    prefix: options.prefix,
    ...(options.label ? { label: options.label } : {}),
    exists: options.exists,
    check: options.check,
    async read(orgId, id) {
      const { readUiOverlay } = await import("./store.js");
      const row = await readUiOverlay(orgId, target(id));
      return { value: row?.value ?? null, revision: row?.revision ?? 0 };
    },
    async write(ctx, id, value, expected, meta) {
      const { writeUiOverlay } = await import("./store.js");
      return writeUiOverlay(ctx.orgId, target(id), value, expected, meta.by);
    },
    ...(options.library ? { library: options.library } : {})
  };
}

/** Published values of the `ui_overlays` kind for an organization, for libraries that read them (flow presentation). */
export async function readUiOverlays(orgId: string, prefix?: string): Promise<Record<string, { value: Json; revision: number }>> {
  const { listUiOverlays } = await import("./store.js");
  const rows = await listUiOverlays(orgId);
  return Object.fromEntries(rows.filter((row) => !prefix || row.target.startsWith(prefix + ":")).map((row) => [row.target, { value: row.value, revision: row.revision }]));
}
