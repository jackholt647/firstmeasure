// Writes the platform list actions (docs/architecture/list-actions.md) into the dev config library, one entry of kind
// `list_action` per file in ./defaults. They are data: run this once after the kind is on dev, then edit entries with
// tools/config-library/cli.mjs like any default. An entry that already matches is left alone.
//   node tools/list-actions/put-defaults.mjs [--dry]
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, "../config-library/cli.mjs");
const dry = process.argv.includes("--dry");
let failed = 0;
for (const file of readdirSync(path.join(here, "defaults")).filter((name) => name.endsWith(".json")).sort()) {
  const full = path.join(here, "defaults", file);
  const id = JSON.parse(readFileSync(full, "utf8")).id;
  if (dry) { console.log(`would put list_action ${id}`); continue; }
  const run = spawnSync(process.execPath, [cli, "put", "list_action", id, full, "--note", "List action defaults"], { stdio: "inherit" });
  if (run.status !== 0) failed++;
}
process.exit(failed ? 1 : 0);
