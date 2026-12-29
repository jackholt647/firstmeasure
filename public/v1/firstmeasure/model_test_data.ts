/**
 * What test attempts start from (model_tests.ts), kept per property: the height map and photos as the pipeline uses them, the quad view, and the flat
 * surfaces measured on them. The first attempt fetches what it uses, later ones get the same files, and each counts what fetching took and cost at the
 * time. What the parts are and how they are made is the pipeline's business (`.auto_draft/starting.mjs`). See docs/architecture/auto-draft.md.
 *
 * A property has copies, and a copy has parts. Fetching again makes a new copy and leaves the old ones to the attempts that used them. A part that
 * was missing can be added to a copy later; one that is there only changes when the pipeline can no longer read its format.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

import { deleteInternalDocument, readInternalDocument, saveInternalDocument } from "../internal/storage.js";
import { acquireFirstMeasureLock } from "./locks.js";

type Json = Record<string, unknown>;
/** cost_usd: null when nobody knows. */
export type Part = { photoFirst?: boolean; id: string; part: string; format: string; made_at: string; ms: number; cost_usd: number | null; note?: string; count?: number; items?: Json[]; partial?: boolean };
export type Copy = { id: string; made_at: string; place: string; token?: string; parts: Record<string, Part> };
type Lack = { why: string; at: string };
export type Kept = { current?: string | null; copies?: Record<string, Copy>; missing?: Record<string, Lack>; failed?: Lack | null };
export type Needs = { photoFirst?: boolean; wants: string[]; format: Record<string, string>; place: string };
/** Makes parts, given the files of those the copy has. `lack`: there is none, and why. */
export type Gather = (need: string[], files: Record<string, string>, keep: (part: string, bytes: Uint8Array, about: Json) => Promise<void>, lack: (part: string, why: string) => Promise<void>) => Promise<void>;
export type Start = { copy: Copy; parts: Part[]; fetched: string[]; missing: Record<string, string>; files: Record<string, string>; folder: string; release: () => void };

/** One small record per property, and each part's bytes apart: never list the second one. */
const DATA = "model_test_data", PARTS = "model_test_data_parts", FOLDERS = 8;
const pack = promisify(gzip), unpack = promisify(gunzip), now = () => new Date().toISOString(), newId = () => randomBytes(8).toString("hex");
export const keptFor = async (projectId: string) => ((await readInternalDocument(DATA, projectId))?.data ?? {}) as Kept;

/** On this server's disk for as long as it runs, so a batch reads the database once. Attempts work from these files directly. */
let root = ""; const folders = new Map<string, { users: number }>();
const folderOf = (copy: string) => path.join(root ||= mkdtempSync(path.join(tmpdir(), "fm-model-tests-data-")), copy);
async function use(copy: string) {
  const entry = folders.get(copy) ?? { users: 0 }; entry.users++; folders.delete(copy); folders.set(copy, entry); await mkdir(folderOf(copy), { recursive: true });
  for (const [old, { users }] of [...folders].slice(0, -FOLDERS)) if (!users) { folders.delete(old); await rm(folderOf(old), { recursive: true, force: true }).catch(() => null); }
  let over = false; return () => { if (!over) { over = true; entry.users--; } };
}
export const dropKeptFiles = async () => { folders.clear(); if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => null); root = ""; };
async function write(file: string, bytes: Uint8Array) { const part = `${file}.${newId()}`; await writeFile(part, bytes); await rename(part, file); }
/** A part's file, or null when its bytes are gone. */
async function fileOf(copy: string, part: Part) {
  const file = path.join(folderOf(copy), part.id); if (existsSync(file)) return file;
  const data = ((await readInternalDocument(PARTS, part.id))?.data as Json | undefined)?.data; if (!data) return null; await write(file, await unpack(Buffer.from(String(data), "base64"))); return file;
}

/** One at a time per property: whoever comes while it is being fetched waits, and then finds it there. The lock is for a second server. */
const lines = new Map<string, Promise<unknown>>();
export function inTurn<T>(projectId: string, work: () => Promise<T>): Promise<T> {
  const mine = (lines.get(projectId) ?? Promise.resolve()).catch(() => null).then(async () => { const release = await acquireFirstMeasureLock(`model_test_data:${projectId}`, { ttlMs: 60_000, waitMs: 10 * 60_000, retryMs: 500 }); try { return await work(); } finally { await release().catch(() => null); } });
  lines.set(projectId, mine); void mine.catch(() => null).then(() => { if (lines.get(projectId) === mine) lines.delete(projectId); }); return mine;
}

/**
 * The files to start from, fetching only what is not there. asked.copy: work from this one, whatever is newest (an attempt that goes on, or a follow-up).
 * asked.token: made by "fetch again"; the first with it fetches everything, the others of the same click share that. asked.since: when it was asked for. Something
 * found missing after that is not looked for again, so that a batch does not try once for each attempt.
 */
export const startingData = (projectId: string, needs: Needs, asked: { copy?: string; token?: string; since?: string; reuseCompanion?: boolean }, gather: Gather): Promise<Start> => inTurn(projectId, async () => {
  const kept = await keptFor(projectId), copies = { ...kept.copies }, missing = { ...kept.missing }, readable = (c?: Copy) => c && c.parts.ground?.format === needs.format.ground ? c : undefined, newest = kept.current ? copies[kept.current] : undefined;
  let copy = readable(asked.copy ? copies[asked.copy] : undefined) ?? (asked.token ? readable(Object.values(copies).find((c) => c.token === asked.token)) : newest?.place === needs.place ? readable(newest) : undefined);
  // A new attempt must not inherit tile-only imagery. Keep the original copy for
  // resumes, and share untouched part IDs (including paid photos) with its successor.
  const angled = (name: string) => name === "quad" || name === "near";
  const upgrade = needs.photoFirst && !asked.copy && copy && needs.wants.some(name =>
    angled(name) && copy!.parts[name] && !copy!.parts[name]!.photoFirst);
  if (upgrade && copy) {
    const parts = { ...copy.parts };
    for (const name of ["quad", "near"]) if (!parts[name]?.photoFirst) delete parts[name];
    copy = { id: newId(), made_at: now(), place: copy.place, parts };
  }
  const files: Record<string, string> = {}, look = async (c: Copy, part: string) => { const p = c.parts[part]; const file = p && p.format === needs.format[part] ? await fileOf(c.id, p) : null; if (file) files[part] = file; return Boolean(file); };
  let release = copy ? await use(copy.id) : () => undefined as void;
  try {
    if (copy && !await look(copy, "ground")) { release(); copy = undefined; } const old = Boolean(copy), need: string[] = [];
    if (!copy) { const id = newId(); copy = { id, made_at: now(), place: needs.place, ...(asked.token ? { token: asked.token } : {}), parts: {} }; release = await use(id);
      // Refreshing the regular imagery alone keeps the paid part available.
      const prior = newest?.parts.companion;
      if (asked.reuseCompanion && !asked.copy && newest?.place === needs.place && prior && prior.format === needs.format.companion) {
        copy.parts.companion = prior;
        if (needs.wants.includes("companion")) await look(copy, "companion");
      }
      need.push(...needs.wants.filter(p=>!files[p])); }
    else for (const part of needs.wants) if (part !== "ground" && !await look(copy, part) && !(!upgrade && asked.since && missing[part] && missing[part]!.at > asked.since)) need.push(part);
    const mine = copy, fetched: string[] = [], gone: string[] = [];
    if (need.length) {
      const parts = { ...mine.parts };
      await gather(need, files, async (part, bytes, about) => {
        const id = newId(), was = parts[part], ms = Math.round(Number(about.ms) || 0), cost = about.cost_usd == null ? null : Number(about.cost_usd) || 0;
        await saveInternalDocument(PARTS, id, { data: { id, project_id: projectId, copy: mine.id, part, data: (await pack(bytes)).toString("base64") } }); const file = path.join(folderOf(mine.id), id); await write(file, bytes); files[part] = file;
        parts[part] = { id, part, ...(needs.photoFirst && angled(part) ? { photoFirst: true } : {}), format: String(needs.format[part] ?? ""), made_at: now(), ms, cost_usd: cost, ...(typeof about.count === "number" ? { count: about.count } : {}), ...(about.note ? { note: String(about.note) } : {}), ...(Array.isArray(about.items) ? { items: about.items as Json[] } : {}), ...(about.partial ? { partial: true } : {}) }; fetched.push(part); delete missing[part]; if (was && !Object.values(copies).some(c=>c.id!==mine.id && c.parts[part]?.id===was.id)) gone.push(was.id);
      }, async (part, why) => { missing[part] = { why: String(why).slice(0, 300), at: now() }; });
      if (!parts.ground) throw new Error("the starting data did not arrive");
      copy = { ...mine, parts }; copies[mine.id] = copy; // one with a photo that could not be read serves whoever fetched it, and nobody after
      await saveInternalDocument(DATA, projectId, { data: { copies, missing, failed: null, ...((!old || upgrade) && !parts.ground.partial ? { current: mine.id } : {}) } }); for (const id of gone) await deleteInternalDocument(PARTS, id).catch(() => null);
    }
    const used = needs.wants.filter((p) => files[p] && copy!.parts[p]);
    return { copy, parts: used.map((p) => copy!.parts[p]!), fetched, missing: Object.fromEntries(needs.wants.filter((p) => !used.includes(p)).map((p) => [p, missing[p]?.why ?? "it was not kept"])), files: Object.fromEntries(used.map((p) => [p, files[p]!])), folder: folderOf(copy.id), release };
  } catch (error) { release(); throw error; }
});

/** The files of a copy as it is, for its pictures. Null when it is gone. */
export async function openCopy(projectId: string, id: string): Promise<Start | null> {
  const copy = (await keptFor(projectId)).copies?.[id]; if (!copy) return null; const release = await use(id), files: Record<string, string> = {};
  try { for (const part of Object.values(copy.parts)) { const file = await fileOf(id, part); if (file) files[part.part] = file; } if (!files.ground) { release(); return null; } } catch (error) { release(); throw error; }
  return { copy, parts: Object.values(copy.parts), fetched: [], missing: {}, files, folder: folderOf(id), release };
}

export const fetchFailed = (projectId: string, why: string) => saveInternalDocument(DATA, projectId, { data: { failed: { why, at: now() } } });
/** Everything kept for a property, on disk too. Attempts keep their drawings, times and costs. Returns the copies there were. */
export const forgetData = (projectId: string) => inTurn(projectId, async () => {
  const copies = Object.values((await keptFor(projectId)).copies ?? {}); for (const c of copies) { for (const p of Object.values(c.parts)) await deleteInternalDocument(PARTS, p.id); folders.delete(c.id); if (root) await rm(folderOf(c.id), { recursive: true, force: true }).catch(() => null); }
  await deleteInternalDocument(DATA, projectId); return copies.map((c) => c.id);
});
