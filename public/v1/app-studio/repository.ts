import { createHash, randomUUID } from "node:crypto";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import type { SqlStore } from "../platform/sql_store.js";
import { LIMITS, isBinaryPath, pathIssue, type CommitAuthor, type FileChange } from "./contracts.js";
import { appStudioStore, json, num, text, type Row } from "./storage.js";

/**
 * An app's repository (docs/architecture/app-studio.md, "The repository"). History is a line of commits; each
 * commit holds its whole tree (`path -> blob`), so any commit can be read, built or restored without walking
 * history. Nothing is ever rewritten: going back is a new commit whose tree is the old one.
 */
export type TreeEntry = { sha: string; size: number };
export type Tree = Record<string, TreeEntry>;
export type CommitChange = { path: string; kind: "added" | "modified" | "deleted" };
export type Commit = {
  id: string; parent_id: string; seq: number; message: string; author: CommitAuthor; thread_id: string; turn_id: string;
  changes: CommitChange[]; created_at: number;
};

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const commitOf = (row: Row): Commit => ({
  id: text(row.id), parent_id: text(row.parent_id), seq: num(row.seq), message: text(row.message),
  author: { kind: text(row.author_kind) as CommitAuthor["kind"], id: text(row.author_id), name: text(row.author_name) },
  thread_id: text(row.thread_id), turn_id: text(row.turn_id), changes: json<CommitChange[]>(row.changes_json, []), created_at: num(row.created_at)
});

function decode(change: Extract<FileChange, { content: string }>): { stored: string; encoding: "utf8" | "base64"; size: number } {
  const binary = isBinaryPath(change.path);
  if (binary && change.encoding !== "base64") throw badRequest("app_file_encoding", `${change.path} is a picture: send it as base64.`);
  if (!binary && change.encoding === "base64") {
    const decoded = Buffer.from(change.content, "base64").toString("utf8");
    return { stored: decoded, encoding: "utf8", size: Buffer.byteLength(decoded) };
  }
  if (binary) {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(change.content)) throw badRequest("app_file_encoding", `${change.path} is not valid base64.`);
    const size = Buffer.from(change.content, "base64").length;
    return { stored: change.content, encoding: "base64", size };
  }
  if (change.content.includes("\u0000")) throw badRequest("app_file_binary", `${change.path} contains binary data.`);
  return { stored: change.content, encoding: "utf8", size: Buffer.byteLength(change.content) };
}

export async function readCommit(organizationId: string, appId: string, commitId: string, db: SqlStore = appStudioStore()) {
  const row = await db.prepare("SELECT * FROM app_studio_commits WHERE organization_id=? AND app_id=? AND id=?").get(organizationId, appId, commitId);
  return row ? { commit: commitOf(row), tree: json<Tree>(row.tree_json, {}) } : null;
}

async function requireCommit(organizationId: string, appId: string, commitId: string, db?: SqlStore) {
  const found = await readCommit(organizationId, appId, commitId, db);
  if (!found) throw notFound("app_commit_not_found", "That point in the app's history does not exist.");
  return found;
}

export async function readTree(organizationId: string, appId: string, commitId: string): Promise<Tree> {
  return commitId ? (await requireCommit(organizationId, appId, commitId)).tree : {};
}

export async function readBlob(organizationId: string, sha: string, db: SqlStore = appStudioStore()) {
  const row = await db.prepare("SELECT encoding, size, content FROM app_studio_blobs WHERE organization_id=? AND sha=?").get(organizationId, sha);
  return row ? { encoding: text(row.encoding) as "utf8" | "base64", size: num(row.size), content: text(row.content) } : null;
}

export async function readFile(organizationId: string, appId: string, commitId: string, path: string) {
  const tree = await readTree(organizationId, appId, commitId);
  const entry = tree[path];
  if (!entry) return null;
  const blob = await readBlob(organizationId, entry.sha);
  return blob ? { path, sha: entry.sha, ...blob } : null;
}

/** Every text file of a commit, for a build or a search. Pictures come back as base64. */
export async function readFiles(organizationId: string, appId: string, commitId: string) {
  const tree = await readTree(organizationId, appId, commitId);
  const paths = Object.keys(tree).sort();
  const blobs = await Promise.all(paths.map((path) => readBlob(organizationId, tree[path]!.sha)));
  return paths.flatMap((path, index) => blobs[index] ? [{ path, sha: tree[path]!.sha, ...blobs[index]! }] : []);
}

export async function listCommits(organizationId: string, appId: string, options: { limit?: number; beforeSeq?: number } = {}) {
  const limit = Math.min(200, Math.max(1, Math.round(options.limit ?? 50)));
  const rows = options.beforeSeq
    ? await appStudioStore().prepare("SELECT * FROM app_studio_commits WHERE organization_id=? AND app_id=? AND seq<? ORDER BY seq DESC LIMIT ?").all(organizationId, appId, options.beforeSeq, limit)
    : await appStudioStore().prepare("SELECT * FROM app_studio_commits WHERE organization_id=? AND app_id=? ORDER BY seq DESC LIMIT ?").all(organizationId, appId, limit);
  return rows.map(commitOf);
}

export type CommitInput = {
  organizationId: string; appId: string;
  /** The head the writer saw. A different head means someone else saved first. Omit to write on top of whatever is there. */
  expectedHead?: string;
  changes: FileChange[]; message: string; author: CommitAuthor; threadId?: string; turnId?: string;
};

/**
 * Apply a set of file changes as one commit and move the development head to it. Runs in one transaction under the
 * app's lock, so two writers never interleave. Returns the unchanged head when nothing actually changed.
 */
export async function commitChanges(input: CommitInput): Promise<{ commit: Commit | null; head: string; tree: Tree }> {
  if (!input.changes.length) throw badRequest("app_commit_empty", "A save needs at least one file.");
  if (input.changes.length > LIMITS.files) throw badRequest("app_commit_too_large", `A save changes at most ${LIMITS.files} files.`);
  const seen = new Set<string>();
  for (const change of input.changes) {
    const issue = pathIssue(change.path);
    if (issue) throw badRequest("app_path_invalid", `${change.path}: ${issue}`);
    if (seen.has(change.path)) throw badRequest("app_path_repeated", `${change.path} is in this save twice.`);
    seen.add(change.path);
  }
  return appStudioStore().transaction(async (tx) => {
    const app = await tx.prepare("SELECT head_commit_id, status FROM app_studio_apps WHERE organization_id=? AND id=?").get(input.organizationId, input.appId);
    if (!app) throw notFound("app_not_found", "This app does not exist.");
    if (text(app.status) !== "active") throw conflict("app_archived", "This app is archived. Restore it to change it.");
    const head = text(app.head_commit_id);
    if (input.expectedHead !== undefined && input.expectedHead !== head) throw conflict("app_head_moved", "The app changed since you read it. Read the files again and reapply your change.", { head });
    const parent = head ? await requireCommit(input.organizationId, input.appId, head, tx) : null;
    const tree: Tree = { ...(parent?.tree || {}) };
    const changes: CommitChange[] = [];
    const now = Date.now();
    for (const change of input.changes) {
      if ("delete" in change) {
        if (tree[change.path]) { delete tree[change.path]; changes.push({ path: change.path, kind: "deleted" }); }
        continue;
      }
      const { stored, encoding, size } = decode(change);
      const limit = encoding === "base64" ? LIMITS.assetBytes : LIMITS.fileBytes;
      if (size > limit) throw badRequest("app_file_too_large", `${change.path} is ${size} bytes; the limit is ${limit}.`);
      const sha = sha256(`${encoding}\n${stored}`);
      if (tree[change.path]?.sha === sha) continue;
      await tx.prepare("INSERT INTO app_studio_blobs (organization_id, sha, encoding, size, content, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(organization_id, sha) DO NOTHING")
        .run(input.organizationId, sha, encoding, size, stored, now);
      changes.push({ path: change.path, kind: tree[change.path] ? "modified" : "added" });
      tree[change.path] = { sha, size };
    }
    if (!changes.length) return { commit: null, head, tree };
    const paths = Object.keys(tree);
    if (paths.length > LIMITS.files) throw badRequest("app_too_many_files", `An app has at most ${LIMITS.files} files.`);
    const total = paths.reduce((sum, path) => sum + tree[path]!.size, 0);
    if (total > LIMITS.treeBytes) throw badRequest("app_too_large", `An app's files total at most ${LIMITS.treeBytes} bytes; this would be ${total}.`);
    const sorted = Object.fromEntries(paths.sort().map((path) => [path, tree[path]!]));
    const seq = (parent?.commit.seq || 0) + 1;
    const id = "c_" + sha256([head, JSON.stringify(sorted), input.message, input.author.kind, input.author.id, now, randomUUID()].join("\n")).slice(0, 24);
    const message = input.message.trim().slice(0, LIMITS.commitMessage) || "Update";
    await tx.prepare(`INSERT INTO app_studio_commits (organization_id, app_id, id, parent_id, seq, tree_json, message, author_kind, author_id, author_name, thread_id, turn_id, changes_json, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(input.organizationId, input.appId, id, head, seq, JSON.stringify(sorted), message, input.author.kind, input.author.id,
      input.author.name.slice(0, 120), input.threadId || "", input.turnId || "", JSON.stringify(changes), now);
    await tx.prepare("UPDATE app_studio_apps SET head_commit_id=?, updated_by=?, updated_at=?, revision=revision+1 WHERE organization_id=? AND id=?")
      .run(id, input.author.id, now, input.organizationId, input.appId);
    return { commit: { id, parent_id: head, seq, message, author: input.author, thread_id: input.threadId || "", turn_id: input.turnId || "", changes, created_at: now }, head: id, tree: sorted };
  }, `app:${input.organizationId}:${input.appId}`);
}

/** Make the development files what they were at an earlier commit, as a new commit. */
export async function restoreCommit(input: { organizationId: string; appId: string; commitId: string; author: CommitAuthor; expectedHead?: string; threadId?: string; turnId?: string }) {
  const target = await requireCommit(input.organizationId, input.appId, input.commitId);
  const app = await appStudioStore().prepare("SELECT head_commit_id FROM app_studio_apps WHERE organization_id=? AND id=?").get(input.organizationId, input.appId);
  if (!app) throw notFound("app_not_found", "This app does not exist.");
  const head = text(app.head_commit_id);
  if (head === input.commitId) return { commit: null, head, tree: target.tree };
  const current = head ? (await requireCommit(input.organizationId, input.appId, head)).tree : {};
  const changes: FileChange[] = [];
  for (const path of Object.keys(current)) if (!target.tree[path]) changes.push({ path, delete: true });
  for (const [path, entry] of Object.entries(target.tree)) {
    if (current[path]?.sha === entry.sha) continue;
    const blob = await readBlob(input.organizationId, entry.sha);
    if (!blob) throw conflict("app_blob_missing", `${path} could not be read from history.`);
    changes.push({ path, content: blob.content, encoding: blob.encoding });
  }
  if (!changes.length) return { commit: null, head, tree: current };
  return commitChanges({ organizationId: input.organizationId, appId: input.appId, expectedHead: input.expectedHead ?? head, changes,
    message: `Restore to "${target.commit.message.slice(0, 120)}"`, author: input.author, threadId: input.threadId, turnId: input.turnId });
}

export type FileDiff = { path: string; kind: "added" | "modified" | "deleted"; binary: boolean; added: number; removed: number; hunks: DiffHunk[]; truncated: boolean };
export type DiffHunk = { old_start: number; new_start: number; lines: { kind: " " | "+" | "-"; text: string }[] };

/** Line diff of two texts (Myers, bounded). Returns null when the texts are too different to be worth drawing. */
export function diffLines(before: string, after: string, context = 3, maxEdits = 4000): { hunks: DiffHunk[]; added: number; removed: number } | null {
  const a = before === "" ? [] : before.split("\n"), b = after === "" ? [] : after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  const n = endA - start, m = endB - start, max = n + m;
  if (max > 40_000) return null;
  const trace: Map<number, number>[] = [];
  let v = new Map<number, number>([[1, 0]]);
  let found = -1;
  for (let d = 0; d <= Math.min(max, maxEdits); d += 1) {
    const next = new Map<number, number>();
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1));
      let x = down ? (v.get(k + 1) ?? 0) : (v.get(k - 1) ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) { x += 1; y += 1; }
      next.set(k, x);
      if (x >= n && y >= m) { found = d; break; }
    }
    trace.push(next);
    v = next;
    if (found >= 0) break;
  }
  if (found < 0) return null;
  const ops: { kind: " " | "+" | "-"; text: string }[] = [];
  let x = n, y = m;
  for (let d = found; d > 0; d -= 1) {
    const prev = trace[d - 1]!;
    const k = x - y;
    const down = k === -d || (k !== d && (prev.get(k - 1) ?? -1) < (prev.get(k + 1) ?? -1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = prev.get(prevK) ?? 0, prevY = prevX - prevK;
    while (x > prevX + (down ? 0 : 1) && y > prevY + (down ? 1 : 0)) { x -= 1; y -= 1; ops.push({ kind: " ", text: a[start + x]! }); }
    if (down) { y -= 1; ops.push({ kind: "+", text: b[start + y]! }); } else { x -= 1; ops.push({ kind: "-", text: a[start + x]! }); }
  }
  while (x > 0 && y > 0) { x -= 1; y -= 1; ops.push({ kind: " ", text: a[start + x]! }); }
  ops.reverse();
  const all = [...a.slice(0, start).map((line) => ({ kind: " " as const, text: line })), ...ops, ...a.slice(endA).map((line) => ({ kind: " " as const, text: line }))];
  const hunks: DiffHunk[] = [];
  let oldLine = 1, newLine = 1, added = 0, removed = 0, current: DiffHunk | null = null, trailing = 0;
  for (let index = 0; index < all.length; index += 1) {
    const op = all[index]!;
    if (op.kind !== " ") {
      if (!current) {
        const lead = all.slice(Math.max(0, index - context), index).filter((line) => line.kind === " ");
        current = { old_start: oldLine - lead.length, new_start: newLine - lead.length, lines: [...lead] };
        hunks.push(current);
      }
      current.lines.push(op);
      trailing = 0;
      if (op.kind === "+") { added += 1; newLine += 1; } else { removed += 1; oldLine += 1; }
      continue;
    }
    if (current) {
      current.lines.push(op);
      trailing += 1;
      const upcoming = all.slice(index + 1, index + 1 + context).some((line) => line.kind !== " ");
      if (trailing >= context && !upcoming) { current = null; trailing = 0; }
    }
    oldLine += 1; newLine += 1;
  }
  return { hunks, added, removed };
}

/** What changed between two commits, file by file. `fromCommit` empty means "from nothing". */
export async function diffCommits(organizationId: string, appId: string, fromCommit: string, toCommit: string, options: { paths?: string[]; maxFiles?: number } = {}): Promise<FileDiff[]> {
  const [before, after] = await Promise.all([readTree(organizationId, appId, fromCommit), readTree(organizationId, appId, toCommit)]);
  const only = options.paths?.length ? new Set(options.paths) : null;
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path]?.sha !== after[path]?.sha && (!only || only.has(path))).sort();
  const result: FileDiff[] = [];
  for (const path of paths.slice(0, options.maxFiles ?? 60)) {
    const kind = !before[path] ? "added" : !after[path] ? "deleted" : "modified";
    if (isBinaryPath(path)) { result.push({ path, kind, binary: true, added: 0, removed: 0, hunks: [], truncated: false }); continue; }
    const [oldBlob, newBlob] = await Promise.all([before[path] ? readBlob(organizationId, before[path]!.sha) : null, after[path] ? readBlob(organizationId, after[path]!.sha) : null]);
    const diff = diffLines(oldBlob?.content ?? "", newBlob?.content ?? "");
    if (!diff) { result.push({ path, kind, binary: false, added: 0, removed: 0, hunks: [], truncated: true }); continue; }
    const lines = diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
    result.push({ path, kind, binary: false, added: diff.added, removed: diff.removed, hunks: lines > 1200 ? [] : diff.hunks, truncated: lines > 1200 });
  }
  return result;
}
