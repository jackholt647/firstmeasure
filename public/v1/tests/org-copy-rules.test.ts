import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { COLLECTION_RULES, TABLE_RULES } from "../platform/org-copy/rules.js";
import { PLATFORM_DOCUMENT_COLLECTIONS } from "../platform/storage.js";

// docs/architecture/signup-journey.md, "Copying an organization": every store has one clone rule, so copying an
// organization never misses a store in silence.
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (["node_modules", "dist", "tests", ".tmp"].includes(name)) return [];
    return statSync(full).isDirectory() ? sources(full) : name.endsWith(".ts") ? [full] : [];
  });
}

function createdTables() {
  const tables = new Set<string>();
  for (const file of sources(path.resolve(import.meta.dirname, ".."))) {
    const code = readFileSync(file, "utf8");
    for (const match of code.matchAll(/CREATE (?:UNLOGGED |VIRTUAL |TEMP |TEMPORARY )?TABLE (?:IF NOT EXISTS )?(\$\{\w+\}|[A-Za-z_]\w*)\s*(?:\(|USING)/g)) {
      // A name held in a constant of the same file (const TABLE = "name") is that name.
      const constant = /^\$\{(\w+)\}$/.exec(match[1]!)?.[1];
      const named = constant ? new RegExp(`const ${constant}\\s*=\\s*["'\`]([A-Za-z_]\\w*)["'\`]`).exec(code)?.[1] : undefined;
      tables.add(named || match[1]!);
    }
  }
  return tables;
}

test("every table the code creates has a clone rule", () => {
  const constants: Record<string, string> = { "${PROJECT_SEARCH_TABLE_NAME}": "project_search" };
  const missing = [...createdTables()].map((name) => constants[name] || name).filter((name) => !TABLE_RULES[name]);
  assert.deepEqual(missing, [], "add these tables to TABLE_RULES in platform/org-copy/rules.ts: copy, skip (with why), unsupported or global");
});

test("every document collection has a clone rule, and every skip says why", () => {
  const missing = ["global", ...PLATFORM_DOCUMENT_COLLECTIONS].filter((name) => !COLLECTION_RULES[name]);
  assert.deepEqual(missing, [], "add these collections to COLLECTION_RULES in platform/org-copy/rules.ts");
  for (const [name, rule] of [...Object.entries(TABLE_RULES), ...Object.entries(COLLECTION_RULES)]) {
    if (rule.copy !== "copy") assert.ok((rule as { why?: string }).why?.length, `${name} says why it is not copied`);
  }
});
