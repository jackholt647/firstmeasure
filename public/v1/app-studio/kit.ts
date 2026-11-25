import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The app kit: the SDK, UI styles and frame shell a custom app runs on (docs/architecture/app-studio.md, "The kit").
 * A kit version is a folder, `public/app-kit/v<N>/`, that never changes once it is frozen: an app names the version
 * it was written against and keeps getting exactly those files. `public/app-kit/versions.json` lists the versions and,
 * for frozen ones, the hash of every file; tests/app-kit.test.mjs fails when a frozen file's bytes change.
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
    if (fs.existsSync(path.join(dir, "libraries")) && fs.existsSync(path.join(dir, "app-kit"))) return dir;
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

/**
 * The frame's document as the content host serves it (docs/architecture/app-studio.md, "The content host"): the same
 * locks as the policy inside shell.html, plus `sandbox`, which only a header can set.
 */
export const FRAME_POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";

/**
 * A kit version's shell with the headers it is served with, or null. A frozen version's bytes never change, so a
 * browser may keep it for a year; a draft can still change and is kept for five minutes.
 */
export function frameDocument(version: string): { body: string; headers: Record<string, string> } | null {
  const kit = kitVersion(version);
  const body = kit ? readKitFile(version, "shell.html") : null;
  if (!kit || body === null) return null;
  return { body, headers: {
    "Content-Security-Policy": FRAME_POLICY, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "cross-origin",
    "Cache-Control": kit.status === "frozen" ? "public, max-age=31536000, immutable" : "public, max-age=300"
  } };
}

/**
 * The origin of the content host, from `APP_STUDIO_CONTENT_ORIGIN` (for example `https://1m8usercontent.com`), or ""
 * when it is not set: frames then run from `srcdoc` only. It must be a bare https origin; anything else counts as unset.
 */
export function contentOrigin(value: string | undefined = process.env.APP_STUDIO_CONTENT_ORIGIN): string {
  const text = String(value || "").trim().replace(/\/$/, "");
  if (!text) return "";
  try { const url = new URL(text); return url.protocol === "https:" && url.origin === text.toLowerCase() ? url.origin : ""; } catch { return ""; }
}
