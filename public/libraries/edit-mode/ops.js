/* public/libraries/edit-mode/ops.js
 *
 * Edit mode's draft operations for the browser: the same functions as public/v1/edit-mode/ops.ts (generated from it
 * with esbuild; tests/edit-mode-ops.test.ts keeps the two giving the same answers). A draft is a list of operations,
 * each setting or removing one path in one target's value; a path walks objects by key and lists of { id } by "@<id>".
 */
const TARGET_PATTERN = /^[a-z][a-z0-9_]{0,20}:[A-Za-z0-9_.:-]{1,160}$/;
const SEGMENT_PATTERN = /^@?[A-Za-z0-9_.:-]{1,120}$/;
const MAX_DEPTH = 6;
const FORBIDDEN = new Set(["__proto__", "prototype", "constructor"]);
function validPath(path) {
  return Array.isArray(path) && path.length >= 1 && path.length <= MAX_DEPTH && path.every((segment) => typeof segment === "string" && SEGMENT_PATTERN.test(segment) && !FORBIDDEN.has(segment));
}
const isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const keyedArray = (value) => Array.isArray(value) && value.every((entry) => isObject(entry) && typeof entry.id === "string");
const clone = (value) => value === void 0 ? value : JSON.parse(JSON.stringify(value));
function getIn(value, path) {
  let node = value;
  for (const segment of path) {
    if (segment.startsWith("@")) node = Array.isArray(node) ? node.find((entry) => isObject(entry) && entry.id === segment.slice(1)) : void 0;
    else if (isObject(node)) node = Object.prototype.hasOwnProperty.call(node, segment) ? node[segment] : void 0;
    else return void 0;
    if (node === void 0) return void 0;
  }
  return node;
}
function setIn(value, path, next) {
  if (!path.length) return clone(next);
  const [head, ...rest] = path;
  if (head.startsWith("@")) {
    const id = head.slice(1);
    const list = (Array.isArray(value) ? value.map(clone) : []).filter(isObject);
    const index = list.findIndex((entry2) => entry2.id === id);
    const current = index >= 0 ? list[index] : void 0;
    let entry = setIn(current, rest, next);
    if (isObject(entry)) entry = { ...entry, id };
    if (index >= 0) list[index] = entry;
    else list.push(entry);
    return list;
  }
  const object = isObject(value) ? clone(value) : {};
  object[head] = setIn(object[head], rest, next);
  return object;
}
function unsetIn(value, path) {
  if (value === void 0) return void 0;
  if (!path.length) return void 0;
  const [head, ...rest] = path;
  if (head.startsWith("@")) {
    if (!Array.isArray(value)) return clone(value);
    const index = value.findIndex((entry) => isObject(entry) && entry.id === head.slice(1));
    if (index < 0 || rest.length === 1 && rest[0] === "id") return clone(value);
    const list = value.map(clone);
    const child2 = rest.length ? unsetIn(list[index], rest) : void 0;
    if (child2 === void 0 || isObject(child2) && Object.keys(child2).every((key) => key === "id")) list.splice(index, 1);
    else list[index] = child2;
    return list.length ? list : void 0;
  }
  if (!isObject(value) || !Object.prototype.hasOwnProperty.call(value, head)) return clone(value);
  const object = clone(value);
  const child = rest.length ? unsetIn(object[head], rest) : void 0;
  if (child === void 0 || isObject(child) && !Object.keys(child).length) delete object[head];
  else object[head] = child;
  return object;
}
function applyOp(value, op) {
  return op.op === "unset" ? unsetIn(value, op.path) : setIn(value, op.path, op.value === void 0 ? null : op.value);
}
function applyOps(value, ops, target) {
  let next = value ?? {};
  for (const op of ops) if (!target || op.target === target) next = applyOp(next, op);
  return isObject(next) ? next : {};
}
function leaves(value, prefix = [], out = /* @__PURE__ */ new Map()) {
  if (isObject(value)) for (const [key, child] of Object.entries(value)) leaves(child, [...prefix, key], out);
  else if (Array.isArray(value) && value.length && keyedArray(value)) for (const entry of value) leaves(entry, [...prefix, "@" + entry.id], out);
  else if (value !== void 0 && prefix.length) out.set(prefix.join("\0"), { path: prefix, value });
  return out;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const overlaps = (a, b) => a.slice(0, Math.min(a.length, b.length)).every((segment, i) => segment === b[i]);
function changedPaths(before, after) {
  const a = leaves(before), b = leaves(after);
  const paths = [];
  for (const [key, entry] of a) if (!b.has(key) || !same(entry.value, b.get(key).value)) paths.push(entry.path);
  for (const [key, entry] of b) if (!a.has(key)) paths.push(entry.path);
  return paths;
}
function findConflicts(target, base, current, ops) {
  const mine = ops.filter((op) => op.target === target);
  if (!mine.length) return [];
  const theirs = changedPaths(base, current);
  if (!theirs.length) return [];
  const result = applyOps(current ?? {}, mine);
  const conflicts = [];
  for (const path of theirs) {
    if (!mine.some((op) => overlaps(op.path, path))) continue;
    const after = getIn(result, path), now = getIn(current, path);
    if (same(after, now)) continue;
    conflicts.push({ target, path, base: getIn(base, path), theirs: now, mine: after });
  }
  return conflicts;
}
function opsBetween(target, from, to, idPrefix = "op") {
  const ops = [];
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
function targetsOf(ops) {
  return [...new Set(ops.map((op) => op.target))];
}
export {
  MAX_DEPTH,
  SEGMENT_PATTERN,
  TARGET_PATTERN,
  applyOp,
  applyOps,
  changedPaths,
  findConflicts,
  getIn,
  leaves,
  opsBetween,
  setIn,
  targetsOf,
  unsetIn,
  validPath
};
