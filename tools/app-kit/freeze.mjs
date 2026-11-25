#!/usr/bin/env node
// Freeze an app kit version (docs/architecture/app-studio.md, "The kit"): record the hash of every file in
// public/app-kit/v<N>/ in public/app-kit/versions.json and mark the version frozen. After this the files never
// change; tests/app-kit.test.mjs fails if they do. To change the kit, copy the folder to the next number.
//
//   node tools/app-kit/freeze.mjs 1            freeze version 1
//   node tools/app-kit/freeze.mjs 1 --check    say whether the recorded hashes still match
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/app-kit");
const [version, flag] = process.argv.slice(2);
if (!/^[1-9][0-9]{0,2}$/.test(String(version))) { console.error("Usage: node tools/app-kit/freeze.mjs <version> [--check]"); process.exit(2); }

const TEXT = /\.(?:html|css|js|json|md|txt|svg)$/i;
function hashes(dir) {
  const out = {};
  const walk = (folder, prefix) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) walk(path.join(folder, entry.name), `${prefix}${entry.name}/`);
      // Text is hashed with line endings normalized, so a checkout on Windows and one on Linux agree; fonts and pictures by their bytes.
      else out[prefix + entry.name] = createHash("sha256").update(TEXT.test(entry.name) ? fs.readFileSync(path.join(folder, entry.name), "utf8").replace(/\r\n/g, "\n") : fs.readFileSync(path.join(folder, entry.name))).digest("hex");
    }
  };
  walk(dir, "");
  return out;
}

const indexPath = path.join(root, "versions.json");
const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
const entry = index.versions.find((item) => item.id === version);
if (!entry) { console.error(`Version ${version} is not in versions.json.`); process.exit(1); }
const now = hashes(path.join(root, `v${version}`));
if (flag === "--check") {
  const changed = Object.keys({ ...now, ...entry.files }).filter((file) => now[file] !== entry.files[file]);
  console.log(entry.status === "frozen" ? (changed.length ? `Changed since it was frozen: ${changed.join(", ")}` : "Unchanged.") : `Version ${version} is ${entry.status}: nothing is pinned yet.`);
  process.exit(entry.status === "frozen" && changed.length ? 1 : 0);
}
if (entry.status === "frozen") { console.error(`Version ${version} is already frozen. Copy it to a new version to change it.`); process.exit(1); }
entry.status = "frozen";
entry.released = new Date().toISOString().slice(0, 10);
entry.files = now;
fs.writeFileSync(indexPath, JSON.stringify(index, null, 2) + "\n");
console.log(`Version ${version} is frozen: ${Object.keys(now).length} files.`);
