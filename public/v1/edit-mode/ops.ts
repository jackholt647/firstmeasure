/**
 * Edit mode's draft operations (docs/architecture/edit-mode.md, "Save, undo, preview and publish").
 *
 * A target's value is plain JSON: a slot overlay (`{ added: SlotItem[], changes: { [item]: {...} } }`, slots.md) or a
 * flow presentation override (`{ presentation: {...} }`). An editor's draft is a list of operations, each setting or
 * removing one path in one target's value. A path walks objects by key, and lists of `{ id }` objects by `@<id>` (a
 * slot overlay's `added`: `["added", "@org_x", "label"]`), so every operation names one item and one property, never a
 * position, and a path says by itself whether a missing container is a list or an object.
 *
 * Because a draft is operations rather than a copy, a publish applies them to the value as it is now, and a conflict
 * is only the same property of the same item changed by someone else since the draft's base (`findConflicts`).
 *
 * The browser has the same functions in public/libraries/edit-mode/ops.js; tests/edit-mode-ops.test.ts keeps the two
 * giving the same answers.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };
export type EditOp = { id: string; target: string; op: "set" | "unset"; path: string[]; value?: Json };
export type Conflict = { target: string; path: string[]; base: Json | undefined; theirs: Json | undefined; mine: Json | undefined };

export const TARGET_PATTERN = /^[a-z][a-z0-9_]{0,20}:[A-Za-z0-9_.:-]{1,160}$/;
export const SEGMENT_PATTERN = /^@?[A-Za-z0-9_.:-]{1,120}$/;
export const MAX_DEPTH = 6;
const FORBIDDEN = new Set(["__proto__", "prototype", "constructor"]);

export function validPath(path: unknown): path is string[] {
  return Array.isArray(path) && path.length >= 1 && path.length <= MAX_DEPTH
    && path.every((segment) => typeof segment === "string" && SEGMENT_PATTERN.test(segment) && !FORBIDDEN.has(segment));
}

const isObject = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);
const keyedArray = (value: unknown): value is JsonObject[] => Array.isArray(value) && value.every((entry) => isObject(entry) && typeof entry.id === "string");
const clone = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

export function getIn(value: Json | undefined, path: string[]): Json | undefined {
  let node: Json | undefined = value;
  for (const segment of path) {
    if (segment.startsWith("@")) node = Array.isArray(node) ? node.find((entry) => isObject(entry) && entry.id === segment.slice(1)) : undefined;
    else if (isObject(node)) node = Object.prototype.hasOwnProperty.call(node, segment) ? node[segment] : undefined;
    else return undefined;
    if (node === undefined) return undefined;
  }
  return node;
}

/** Sets `path` in a copy of `value`. A missing container is a list for an `@id` segment, else an object. */
export function setIn(value: Json | undefined, path: string[], next: Json): Json {
  if (!path.length) return clone(next);
  const [head, ...rest] = path as [string, ...string[]];
  if (head.startsWith("@")) {
    const id = head.slice(1);
    const list = (Array.isArray(value) ? value.map(clone) : []).filter(isObject) as JsonObject[];
    const index = list.findIndex((entry) => entry.id === id);
    const current = index >= 0 ? list[index] : undefined;
    let entry = setIn(current, rest, next);
    if (isObject(entry)) entry = { ...entry, id };
    if (index >= 0) list[index] = entry as JsonObject; else list.push(entry as JsonObject);
    return list;
  }
  const object: JsonObject = isObject(value) ? clone(value) : {};
  object[head] = setIn(object[head], rest, next);
  return object;
}

/** Removes `path` from a copy of `value`, pruning containers it leaves empty (an id'd entry with only its id). */
export function unsetIn(value: Json | undefined, path: string[]): Json | undefined {
  if (value === undefined) return undefined;
  if (!path.length) return undefined;
  const [head, ...rest] = path as [string, ...string[]];
  if (head.startsWith("@")) {
    if (!Array.isArray(value)) return clone(value);
    const index = value.findIndex((entry) => isObject(entry) && entry.id === head.slice(1));
    // An entry's id is what names it: removing only the id would leave an entry nothing can name.
    if (index < 0 || (rest.length === 1 && rest[0] === "id")) return clone(value);
    const list = value.map(clone) as JsonObject[];
    const child = rest.length ? unsetIn(list[index], rest) : undefined;
    if (child === undefined || (isObject(child) && Object.keys(child).every((key) => key === "id"))) list.splice(index, 1);
    else list[index] = child as JsonObject;
    return list.length ? list : undefined; // a list left empty is pruned like an object
  }
  if (!isObject(value) || !Object.prototype.hasOwnProperty.call(value, head)) return clone(value);
  const object = clone(value);
  const child = rest.length ? unsetIn(object[head], rest) : undefined;
  if (child === undefined || (isObject(child) && !Object.keys(child).length)) delete object[head];
  else object[head] = child;
  return object;
}

export function applyOp(value: Json | undefined, op: EditOp): Json | undefined {
  return op.op === "unset" ? unsetIn(value, op.path) : setIn(value, op.path, op.value === undefined ? null : op.value);
}

/** The value after a draft's operations for one target (operations for other targets are skipped). */
export function applyOps(value: Json | undefined | null, ops: EditOp[], target?: string): JsonObject {
  let next: Json | undefined = value ?? {};
  for (const op of ops) if (!target || op.target === target) next = applyOp(next, op);
  return isObject(next) ? next : {};
}

/** Every leaf of a value by path: objects by key, lists of `{ id }` by `@id`, anything else (and `id`) is a leaf. */
export function leaves(value: Json | undefined, prefix: string[] = [], out = new Map<string, { path: string[]; value: Json }>()) {
  if (isObject(value)) for (const [key, child] of Object.entries(value)) leaves(child, [...prefix, key], out);
  else if (Array.isArray(value) && value.length && keyedArray(value)) for (const entry of value) leaves(entry, [...prefix, "@" + (entry.id as string)], out);
  else if (value !== undefined && prefix.length) out.set(prefix.join("\u0000"), { path: prefix, value });
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const overlaps = (a: string[], b: string[]) => a.slice(0, Math.min(a.length, b.length)).every((segment, i) => segment === b[i]);

/** Paths whose leaf differs between two values. */
export function changedPaths(before: Json | undefined, after: Json | undefined) {
  const a = leaves(before), b = leaves(after);
  const paths: string[][] = [];
  for (const [key, entry] of a) if (!b.has(key) || !same(entry.value, b.get(key)!.value)) paths.push(entry.path);
  for (const [key, entry] of b) if (!a.has(key)) paths.push(entry.path);
  return paths;
}

/**
 * Where a draft made against `base` would overwrite someone else's change in `current`: a path they changed since the
 * base that one of the draft's operations also touches, where the result would not be what they left.
 */
export function findConflicts(target: string, base: Json | undefined, current: Json | undefined, ops: EditOp[]): Conflict[] {
  const mine = ops.filter((op) => op.target === target);
  if (!mine.length) return [];
  const theirs = changedPaths(base, current);
  if (!theirs.length) return [];
  const result = applyOps(current ?? {}, mine);
  const conflicts: Conflict[] = [];
  for (const path of theirs) {
    if (!mine.some((op) => overlaps(op.path, path))) continue;
    const after = getIn(result, path), now = getIn(current, path);
    if (same(after, now)) continue;
    conflicts.push({ target, path, base: getIn(base, path), theirs: now, mine: after });
  }
  return conflicts;
}

/** Operations that turn `from` into `to` (a revert, or "keep theirs"). */
export function opsBetween(target: string, from: Json | undefined, to: Json | undefined, idPrefix = "op"): EditOp[] {
  const ops: EditOp[] = [];
  const toLeaves = leaves(to);
  const fromLeaves = leaves(from);
  let n = 0;
  for (const [key, entry] of fromLeaves) if (!toLeaves.has(key)) ops.push({ id: `${idPrefix}${n++}`, target, op: "unset", path: entry.path });
  for (const [key, entry] of toLeaves) {
    const old = fromLeaves.get(key);
    if (!old || !same(old.value, entry.value)) ops.push({ id: `${idPrefix}${n++}`, target, op: "set", path: entry.path, value: entry.value });
  }
  return ops;
}

/** The targets a draft touches, in the order it first touched them. */
export function targetsOf(ops: EditOp[]) {
  return [...new Set(ops.map((op) => op.target))];
}
