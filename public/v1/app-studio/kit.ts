import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The app kit: the SDK, UI styles and frame shell a custom app runs on (docs/architecture/app-studio.md, "The kit").
 * A kit version is a folder, `public/app-kit/v<N>/`, that never changes once it is frozen: an app names the version
 * it was written against and keeps getting exactly those files. `public/app-kit/versions.json` lists the versions and,
 * for frozen ones, the hash of every file; tests/app-kit-frozen.test.mjs fails when a frozen file's bytes change.
 * Improving the kit means adding a version, never editing one that apps already run on.
 */
export type KitVersion = { id: string; status: "draft" | "frozen" | "retired"; released: string; files: Record<string, string>; notes: string };
type KitIndex = { current: string; versions: KitVersion[] };

const FALLBACK: KitIndex = { current: "1", versions: [{ id: "1", status: "draft", released: "", files: {}, notes: "" }] };
let cached: { at: number; root: string; index: KitIndex } | undefined;

/** The folder that holds the browser files: `public/` in a checkout, the release's `public/` on a host. */
export function publicRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    if (fs.existsSync(path.join(dir, "libraries")) && fs.existsSync(path.join(dir, "portal"))) return dir;
    dir = path.dirname(dir);
  }
  return "";
}

function load(): KitIndex {
  if (cached && Date.now() - cached.at < 15_000) return cached.index;
  const root = publicRoot();
  let index = FALLBACK;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, "app-kit", "versions.json"), "utf8")) as KitIndex;
    if (parsed && Array.isArray(parsed.versions) && parsed.versions.length) index = parsed;
  } catch {
    // A checkout without the kit folder (a narrow test fixture) still knows version 1.
  }
  cached = { at: Date.now(), root, index };
  return index;
}

export const kitVersions = () => load().versions;
export const currentKitVersion = () => load().current;
export const kitVersion = (id: string) => load().versions.find((version) => version.id === id && version.status !== "retired") || null;

/** A file of a kit version (`kit.js`, `kit.css`, `shell.html`, `docs/...`), or null. Only names the index knows or plain doc files. */
export function readKitFile(version: string, file: string): string | null {
  if (!/^[1-9][0-9]{0,2}$/.test(version) || !/^[a-z0-9][a-z0-9./-]{0,80}$/i.test(file) || file.includes("..")) return null;
  const root = publicRoot();
  if (!root) return null;
  try { return fs.readFileSync(path.join(root, "app-kit", `v${version}`, file), "utf8"); } catch { return null; }
}

export const kitFileHash = (content: string) => createHash("sha256").update(content).digest("hex");
