// Lists every language key the slots name (declarations, their context fields, the library's own copy and the
// defaults fixtures) that the catalog source does not have yet; `--write` adds them with their English fallback.
//   npx tsx scripts/slot-language-keys.ts [--write]   (in public/v1; then npm run localization:build)
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SLOT_DECLARATIONS } from "../platform/slots/registry.js";

const v1 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceFile = path.join(v1, "platform/localization/catalog-source.json");
const catalog = JSON.parse(readFileSync(sourceFile, "utf8")) as Record<string, Record<string, string>>;
const found = new Map<string, string>();
const walk = (value: unknown) => {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) { value.forEach(walk); return; }
  const entry = value as Record<string, unknown>;
  if (typeof entry.key === "string" && typeof entry.fallback === "string" && Object.keys(entry).length === 2) found.set(entry.key, entry.fallback);
  Object.values(entry).forEach(walk);
};
walk(SLOT_DECLARATIONS);
const fixtures = path.join(v1, "tests/fixtures/slots");
for (const file of readdirSync(fixtures).filter((name) => name.endsWith(".json"))) walk(JSON.parse(readFileSync(path.join(fixtures, file), "utf8")));
// The library's own copy (app-slots.js) and the work order items' labels (materials/project.js's source).
for (const [key, text] of Object.entries({
  "platform.slot_more": "More", "platform.slot_date_from": "From", "platform.slot_date_to": "To",
  "materials.slot_work_order_generate": "Generate work order", "materials.slot_work_order_open": "Open work order",
  "materials.slot_work_order_download": "Download work order PDF", "materials.slot_work_order_update": "Update work order"
})) found.set(key, text);
const missing = [...found].filter(([key]) => { const [namespace, ...rest] = key.split("."); return catalog[namespace]?.[rest.join(".")] === undefined; });
for (const [key, text] of missing) console.log(`${key}\t${text}`);
if (process.argv.includes("--write") && missing.length) {
  for (const [key, text] of missing) { const [namespace, ...rest] = key.split("."); (catalog[namespace] ||= {})[rest.join(".")] = text; }
  writeFileSync(sourceFile, `${JSON.stringify(catalog, null, 2)}\n`);
  console.log(`added ${missing.length} keys to ${path.relative(v1, sourceFile)}`);
}
