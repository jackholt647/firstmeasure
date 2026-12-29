/**
 * Generates the browser copies of three server modules, so pages and the server decide the same way:
 *
 *   work/conditions.ts         -> public/libraries/conditions/conditions.js       (window.FirstMateConditions)
 *   platform/slots/resolve.ts  -> public/libraries/app-runtime/slot-resolve.js   (window.FirstMateSlotResolve)
 *   flows/decode/form-v1.ts    -> public/libraries/flows/form-as-flow.js         (window.FirstMateFormAsFlow)
 *
 * Run `npx tsx scripts/build-browser-conditions.ts` in public/v1 after changing either source; `--check` exits 1
 * when a generated file is out of date (tests/slots-resolve.test.ts runs the same check).
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const v1 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.resolve(v1, "..");

function transpile(file: string) {
  const source = readFileSync(path.join(v1, file), "utf8");
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, removeComments: false } }).outputText;
  return output.replace(/^export \{\};?\s*$/m, "").replace(/^export (?=(async )?function |const |let |class )/gm, "").trim();
}

const indent = (text: string) => text.split("\n").map((line) => (line ? `  ${line}` : line)).join("\n");
const header = (source: string) => `/* Generated from public/v1/${source} by public/v1/scripts/build-browser-conditions.ts. Do not edit: change the source and run the script. */`;

export function generatedBrowserFiles(): Record<string, string> {
  const conditions = transpile("work/conditions.ts");
  const resolve = transpile("platform/slots/resolve.ts")
    .replace(/^import \{ evaluateConditions \} from "\.\.\/\.\.\/work\/conditions\.js";\s*$/m,
      "const evaluateConditions = (conditions, context, options) => root.FirstMateConditions.evaluate(conditions, context, options);");
  if (/^import /m.test(resolve)) throw new Error("platform/slots/resolve.ts may import only the condition contract.");
  const formAsFlow = transpile("flows/decode/form-v1.ts");
  if (/^import /m.test(formAsFlow)) throw new Error("flows/decode/form-v1.ts may import nothing: the form editor plays drafts with it.");
  return {
    "libraries/flows/form-as-flow.js": `${header("flows/decode/form-v1.ts")}
(function(root){
  'use strict';
  if (root.FirstMateFormAsFlow) return;
${indent(formAsFlow)}
  /** A form definition as the flow a visitor's browser plays. */
  root.FirstMateFormAsFlow = Object.freeze({ decode: decodeForm, view: (definition, name) => publicFlowView(decodeForm(definition, { name })) });
})(typeof window !== 'undefined' ? window : globalThis);
`,
    "libraries/conditions/conditions.js": `${header("work/conditions.ts")}
(function(root){
  'use strict';
  if (root.FirstMateConditions) return;
${indent(conditions)}
  root.FirstMateConditions = Object.freeze({
    evaluate: evaluateConditions, explain: explainConditions, validate: validateConditions, all: allConditions,
    isGroup: isConditionGroup, fieldValue: conditionFieldValue, resolveTime: resolveConditionTime, operators: CONDITION_OPERATORS
  });
})(typeof window !== 'undefined' ? window : globalThis);
`,
    "libraries/app-runtime/slot-resolve.js": `${header("platform/slots/resolve.ts")}
(function(root){
  'use strict';
  if (root.FirstMateSlotResolve) return;
${indent(resolve)}
  root.FirstMateSlotResolve = Object.freeze({ resolveSlot, SETTINGS_GROUP, SETTINGS_PRIORITY });
})(typeof window !== 'undefined' ? window : globalThis);
`
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  let stale = 0;
  for (const [relative, content] of Object.entries(generatedBrowserFiles())) {
    const target = path.join(publicDir, relative);
    let current = "";
    try { current = readFileSync(target, "utf8").replace(/\r\n/g, "\n"); } catch { current = ""; }
    if (current === content) continue;
    if (check) { stale += 1; console.error(`${relative} is out of date: run npx tsx scripts/build-browser-conditions.ts`); continue; }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
    console.log(`wrote ${relative}`);
  }
  if (stale) process.exit(1);
}
