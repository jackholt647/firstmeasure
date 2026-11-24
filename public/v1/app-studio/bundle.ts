import { createHash } from "node:crypto";
import vm from "node:vm";
import { LIMITS, MANIFEST_PATH, SURFACE_KINDS, extensionOf, isBinaryPath, isScriptPath, parseManifest, type AppManifest, type Diagnostic, type SurfaceKind } from "./contracts.js";
import { kitVersion } from "./kit.js";

/**
 * Builds an app's files into what a frame runs (docs/architecture/app-studio.md, "The build"): one script, one
 * stylesheet and the pictures. Each source file is an ES module; it is compiled on its own and linked by path, so an
 * app cannot import anything that is not in its own repository or the kit. The build never runs app code.
 *
 * Styles are checked, not trusted: an app's stylesheet goes in the `app` cascade layer under the kit's, and may not
 * load fonts or outside files, use `!important`, or redefine the kit's tokens. That is what keeps custom apps looking
 * like FirstMate when the kit moves on.
 */
export type BuildFile = { path: string; encoding: "utf8" | "base64"; content: string };
/** `map[i]` is the source line (from 1) that line `i` of the module's built code came from; 0 where the compiler added the line. */
export type BundleModule = { id: string; line: number; lines: number; map?: number[] };
export type Bundle = {
  manifest: AppManifest;
  kit: string;
  js: string;
  css: string;
  assets: Record<string, string>;
  entries: Partial<Record<SurfaceKind, string>>;
  modules: BundleModule[];
  hash: string;
  bytes: number;
};
export type BuildResult = { ok: boolean; bundle: Bundle | null; diagnostics: Diagnostic[] };

const KIT_MODULE = "firstmate";
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml" };
type TypeScript = typeof import("typescript");
let compiler: Promise<TypeScript> | undefined;
const typescript = () => compiler ??= import("typescript").then((module) => (module as unknown as { default?: TypeScript }).default ?? module as unknown as TypeScript);

const dirname = (path: string) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
function joinPath(base: string, relative: string): string | null {
  const parts = base ? base.split("/") : [];
  for (const part of relative.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") { if (!parts.length) return null; parts.pop(); continue; }
    parts.push(part);
  }
  return parts.join("/");
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** Source line of each built line, from a source map's `mappings`. Only lines are kept: that is what an error report needs. */
function lineMap(mappings: string, builtLines: number): number[] {
  const result = new Array<number>(builtLines).fill(0);
  let sourceLine = 0;
  mappings.split(";").forEach((line, index) => {
    let first = true;
    for (const segment of line.split(",")) {
      if (!segment) continue;
      const values: number[] = [];
      let value = 0, shift = 0;
      for (const char of segment) {
        const digit = BASE64.indexOf(char);
        if (digit < 0) break;
        value += (digit & 31) << shift;
        if (digit & 32) { shift += 5; continue; }
        values.push(value & 1 ? -(value >> 1) : value >> 1);
        value = 0; shift = 0;
      }
      if (values.length < 4) continue;
      sourceLine += values[2]!;
      if (first && index < builtLines) { result[index] = sourceLine + 1; first = false; }
    }
  });
  return result;
}

/** Where an import in `from` points: a file of the app, the kit, or nothing an app may load. */
function resolveImport(from: string, specifier: string, files: Map<string, BuildFile>): { id: string } | { error: string } {
  if (specifier === KIT_MODULE) return { id: KIT_MODULE };
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
    return { error: /^[a-z]+:|^\/\//i.test(specifier)
      ? `"${specifier}" is an outside address. An app cannot load code from the network.`
      : `"${specifier}" is a package. Apps have no packages: import from "firstmate" or from your own files with a relative path.` };
  }
  const base = joinPath(dirname(from), specifier);
  if (base === null) return { error: `"${specifier}" points outside the app.` };
  const candidates = [base, ...["js", "mjs", "ts", "json"].map((extension) => `${base}.${extension}`), ...["js", "ts"].map((extension) => `${base}/index.${extension}`)];
  if (/\.js$/.test(base)) candidates.push(base.replace(/\.js$/, ".ts"));
  const found = candidates.find((candidate) => files.has(candidate));
  return found ? { id: found } : { error: `"${specifier}" was not found (looked for ${base}).` };
}

/** Text with comments and string contents blanked, same length and line breaks, so a rule can look at code only. */
function codeOnly(source: string, css = false): string {
  let out = "", index = 0;
  const blank = (segment: string) => segment.replace(/[^\n]/g, " ");
  while (index < source.length) {
    const two = source.slice(index, index + 2), one = source[index]!;
    if (two === "/*") { const end = source.indexOf("*/", index + 2); const stop = end < 0 ? source.length : end + 2; out += blank(source.slice(index, stop)); index = stop; continue; }
    if (!css && two === "//") { const end = source.indexOf("\n", index); const stop = end < 0 ? source.length : end; out += blank(source.slice(index, stop)); index = stop; continue; }
    if (one === '"' || one === "'" || (!css && one === "`")) {
      let end = index + 1;
      while (end < source.length && source[end] !== one) { if (source[end] === "\\") end += 1; if (!css && one !== "`" && source[end] === "\n") break; end += 1; }
      const stop = Math.min(source.length, end + 1);
      out += one + blank(source.slice(index + 1, Math.max(index + 1, stop - 1))) + (stop - 1 > index ? source[stop - 1] : "");
      index = stop; continue;
    }
    out += one; index += 1;
  }
  return out;
}
const lineAt = (source: string, offset: number) => { let line = 1; for (let index = 0; index < offset && index < source.length; index += 1) if (source.charCodeAt(index) === 10) line += 1; return line; };

const SCRIPT_HINTS: [RegExp, string, string][] = [
  [/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bnavigator\.sendBeacon\b/g, "app_network", "An app has no network. Read with fm.data, change things with fm.actions, and reach outside services through Connections."],
  [/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|\bdocument\.cookie\b/g, "app_browser_storage", "Browser storage is not available in an app. Use fm.storage."],
  [/\bwindow\.(parent|top|opener)\b|\bparent\.postMessage\b/g, "app_parent", "An app cannot reach the page around it. Use the fm object."],
  [/\beval\s*\(|\bnew\s+Function\s*\(/g, "app_eval", "eval and new Function are blocked in an app."],
  [/\b(alert|confirm|prompt)\s*\(/g, "app_dialog", "Browser dialogs are blocked in an app. Use fm.ui.alert, fm.ui.confirm or fm.ui.prompt."]
];

function lintScript(path: string, source: string, diagnostics: Diagnostic[]) {
  const code = codeOnly(source);
  for (const [pattern, id, message] of SCRIPT_HINTS) {
    pattern.lastIndex = 0;
    const match = pattern.exec(code);
    if (match) diagnostics.push({ severity: "warning", file: path, line: lineAt(code, match.index), code: id, message });
  }
}

const STYLE_RULES: [RegExp, string, string][] = [
  [/@import\b/gi, "style_import", "@import is not allowed: list stylesheets in app.json \"styles\"."],
  [/@font-face\b/gi, "style_font_face", "Apps use FirstMate's fonts. @font-face is not allowed."],
  [/\bfont-family\s*:/gi, "style_font_family", "Apps use FirstMate's fonts. Remove font-family (use var(--fm-font-mono) through the .fm-mono class for code)."],
  [/!\s*important\b/gi, "style_important", "!important is not allowed: it would override the kit. Use a more specific class of your own."],
  [/(^|[\s;{])--fm-[a-z0-9-]+\s*:/gi, "style_token_override", "The --fm- tokens belong to the kit and cannot be redefined. Define your own with another prefix."],
  [/@layer\b/gi, "style_layer", "@layer is not allowed: app styles already run in the app layer."],
  [/\bexpression\s*\(|\bbehavior\s*:|-moz-binding/gi, "style_script", "This style runs code and is not allowed."]
];

function lintStyle(path: string, source: string, diagnostics: Diagnostic[], assets: Record<string, string>): string {
  const code = codeOnly(source, true);
  for (const [pattern, id, message] of STYLE_RULES) {
    pattern.lastIndex = 0;
    const match = pattern.exec(code);
    if (match) diagnostics.push({ severity: "error", file: path, line: lineAt(code, match.index), code: id, message });
  }
  let depth = 0;
  for (const char of code) { if (char === "{") depth += 1; else if (char === "}") depth -= 1; if (depth < 0) break; }
  if (depth !== 0) diagnostics.push({ severity: "error", file: path, code: "style_braces", message: "This stylesheet's braces do not match." });
  // url(): only the app's own pictures, inlined, or data: pictures. Anything else would be a request the frame cannot make.
  return source.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (whole, _quote: string, target: string, offset: number) => {
    const value = target.trim();
    if (/^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/i.test(value) || value.startsWith("#")) return whole;
    const resolved = /^[a-z]+:|^\/\//i.test(value) ? null : joinPath(dirname(path), value.replace(/^\.\//, ""));
    const data = resolved ? assets[resolved] : undefined;
    if (!data) {
      diagnostics.push({ severity: "error", file: path, line: lineAt(source, offset), code: "style_url", message: `url(${value}) is not one of this app's pictures. Add the file to the app, or use a data: picture.` });
      return "none";
    }
    return `url("${data}")`;
  });
}

/** Build a set of files. Deterministic: the same files always give the same bundle and hash. */
export async function buildApp(files: BuildFile[]): Promise<BuildResult> {
  const diagnostics: Diagnostic[] = [];
  const byPath = new Map(files.map((file) => [file.path, file]));
  const manifestFile = byPath.get(MANIFEST_PATH);
  if (!manifestFile) return { ok: false, bundle: null, diagnostics: [{ severity: "error", file: MANIFEST_PATH, code: "manifest_missing", message: "The app has no app.json." }] };
  const parsed = parseManifest(manifestFile.content);
  diagnostics.push(...parsed.diagnostics);
  const manifest = parsed.manifest;
  if (!manifest) return { ok: false, bundle: null, diagnostics };
  if (!kitVersion(manifest.kit)) diagnostics.push({ severity: "error", file: MANIFEST_PATH, code: "kit_unknown", message: `Kit version ${manifest.kit} does not exist.` });

  const assets: Record<string, string> = {};
  for (const file of files) {
    const extension = extensionOf(file.path);
    if (isBinaryPath(file.path)) assets[file.path] = `data:${MIME[extension]};base64,${file.content}`;
    else if (extension === "svg") assets[file.path] = `data:image/svg+xml;base64,${Buffer.from(file.content, "utf8").toString("base64")}`;
  }

  const ts = await typescript();
  const entries: Partial<Record<SurfaceKind, string>> = {};
  const queue: string[] = [];
  for (const kind of SURFACE_KINDS) {
    const surface = manifest.surfaces[kind];
    if (!surface) continue;
    if (!byPath.has(surface.entry)) { diagnostics.push({ severity: "error", file: MANIFEST_PATH, code: "entry_missing", message: `surfaces.${kind}.entry is ${surface.entry}, which is not in the app.` }); continue; }
    entries[kind] = surface.entry;
    queue.push(surface.entry);
  }

  const compiled = new Map<string, { code: string; imports: Record<string, string>; mappings?: string }>();
  while (queue.length) {
    const id = queue.shift()!;
    if (compiled.has(id)) continue;
    const file = byPath.get(id)!;
    const extension = extensionOf(id);
    if (extension === "json") {
      try { compiled.set(id, { code: `module.exports = ${JSON.stringify(JSON.parse(file.content))};`, imports: {} }); }
      catch (error) { diagnostics.push({ severity: "error", file: id, code: "json_invalid", message: `Not valid JSON: ${error instanceof Error ? error.message : "parse error"}` }); compiled.set(id, { code: "", imports: {} }); }
      continue;
    }
    if (assets[id]) { compiled.set(id, { code: `module.exports = { __esModule: true, default: ${JSON.stringify(assets[id])} };`, imports: {} }); continue; }
    if (extension === "css") { compiled.set(id, { code: "", imports: {} }); continue; }
    if (!isScriptPath(id)) { diagnostics.push({ severity: "error", file: id, code: "import_type", message: `${id} cannot be imported as code.` }); compiled.set(id, { code: "", imports: {} }); continue; }
    lintScript(id, file.content, diagnostics);
    const imports: Record<string, string> = {};
    // The compiler is a recursive parser: code nested thousands deep can overflow it. That is a problem with the file, not the server.
    let info: ReturnType<TypeScript["preProcessFile"]>;
    let output: ReturnType<TypeScript["transpileModule"]>;
    try {
      info = ts.preProcessFile(file.content, true, true);
      output = ts.transpileModule(file.content, {
        fileName: id, reportDiagnostics: true,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, allowJs: true, esModuleInterop: true, isolatedModules: true, removeComments: false, sourceMap: true, newLine: ts.NewLineKind.LineFeed }
      });
    } catch {
      diagnostics.push({ severity: "error", file: id, code: "syntax", message: "This file could not be compiled: it is nested too deeply. Break the expression into smaller parts." });
      compiled.set(id, { code: "", imports: {} });
      continue;
    }
    for (const reference of info.importedFiles) {
      const resolved = resolveImport(id, reference.fileName, byPath);
      if ("error" in resolved) { diagnostics.push({ severity: "error", file: id, line: lineAt(file.content, reference.pos), code: "import_unresolved", message: resolved.error }); continue; }
      imports[reference.fileName] = resolved.id;
      if (resolved.id !== KIT_MODULE) queue.push(resolved.id);
    }
    const reported = new Set<number>();
    for (const diagnostic of output.diagnostics || []) {
      if (diagnostic.category !== ts.DiagnosticCategory.Error) continue;
      const position = diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start) : null;
      // One mistake often reads as several to the parser; the first on a line is the one worth showing.
      if (position) { if (reported.has(position.line)) continue; reported.add(position.line); }
      diagnostics.push({ severity: "error", file: id, ...(position ? { line: position.line + 1, column: position.character + 1 } : {}), code: "syntax", message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " ") });
    }
    let mappings = "";
    try { mappings = String((JSON.parse(output.sourceMapText || "{}") as { mappings?: string }).mappings || ""); } catch { mappings = ""; }
    compiled.set(id, { code: output.outputText.replace(/\s*\/\/# sourceMappingURL=\S*\s*$/, ""), imports, mappings });
  }

  // Link: every module is a function keyed by its path; `require` inside it only knows that module's own imports.
  const ids = [...compiled.keys()].sort();
  const head = `(function(){"use strict";var __m={`;
  const parts: string[] = [head];
  const modules: BundleModule[] = [];
  let line = 1;
  ids.forEach((id, index) => {
    const { code, imports, mappings } = compiled.get(id)!;
    const body = code.replace(/\r\n/g, "\n").replace(/\n+$/, "");
    const open = `${index ? "," : ""}${JSON.stringify(id)}:[function(require,module,exports){\n`;
    line += 1;
    const lines = body.split("\n").length;
    modules.push({ id, line, lines, ...(mappings ? { map: lineMap(mappings, lines) } : {}) });
    parts.push(open, body, `\n},${JSON.stringify(imports)}]`);
    line += lines;
  });
  parts.push(`};var __c={};function __r(id){if(id===${JSON.stringify(KIT_MODULE)})return self.__fmKitModule;var hit=__c[id];if(hit)return hit.exports;var def=__m[id];if(!def)throw new Error("Module not found: "+id);`
    + `var module=__c[id]={exports:{}};def[0].call(module.exports,function(name){var to=def[1][name];if(!to)throw new Error("Cannot import "+name+" from "+id);return __r(to);},module,module.exports);return module.exports;}`
    + `self.__fmApp={entries:${JSON.stringify(entries)},require:__r};})();`);
  const js = parts.join("");
  if (!diagnostics.some((item) => item.severity === "error")) {
    try { new vm.Script(js, { filename: "app-bundle.js" }); } catch (error) {
      const stack = String((error as Error)?.stack || "");
      const at = Number(/app-bundle\.js:(\d+)/.exec(stack)?.[1] || 0);
      const where = sourceLocation(modules, at);
      diagnostics.push({ severity: "error", file: where?.file || MANIFEST_PATH, ...(where ? { line: where.line } : {}), code: "syntax",
        message: /await is only valid/.test(String((error as Error)?.message)) ? "await at the top of a file is not supported. Put it inside an async function." : String((error as Error)?.message || "The app's code does not parse.") });
    }
  }

  const stylePaths = manifest.styles ?? files.map((file) => file.path).filter((path) => extensionOf(path) === "css").sort();
  const styles: string[] = [];
  for (const path of stylePaths) {
    const file = byPath.get(path);
    if (!file) { diagnostics.push({ severity: "error", file: MANIFEST_PATH, code: "style_missing", message: `styles lists ${path}, which is not in the app.` }); continue; }
    styles.push(`/* ${path} */\n${lintStyle(path, file.content, diagnostics, assets)}`);
  }
  const css = styles.length ? `@layer app {\n${styles.join("\n")}\n}\n` : "";
  const assetBytes = Object.values(assets).reduce((sum, value) => sum + value.length, 0);
  const bytes = Buffer.byteLength(js) + Buffer.byteLength(css) + assetBytes;
  if (bytes > LIMITS.bundleBytes) diagnostics.push({ severity: "error", file: MANIFEST_PATH, code: "bundle_too_large", message: `The built app is ${bytes} bytes; the limit is ${LIMITS.bundleBytes}. Remove or shrink pictures first.` });
  if (diagnostics.some((item) => item.severity === "error")) return { ok: false, bundle: null, diagnostics };
  const hash = createHash("sha256").update(JSON.stringify([manifest, js, css, Object.keys(assets).sort().map((path) => [path, assets[path]])])).digest("hex");
  return { ok: true, bundle: { manifest, kit: manifest.kit, js, css, assets, entries, modules, hash, bytes }, diagnostics };
}

/** Where a line of the built script came from, for turning a frame's error into a file and line the author knows. */
export function sourceLocation(modules: BundleModule[], bundleLine: number): { file: string; line: number } | null {
  const owner = modules.find((module) => bundleLine >= module.line && bundleLine < module.line + module.lines);
  if (!owner) return null;
  const offset = bundleLine - owner.line;
  // A line the compiler added (the module preamble) reports the nearest source line after it.
  const mapped = owner.map ? owner.map.slice(offset).find((line) => line > 0) || owner.map.slice(0, offset).reverse().find((line) => line > 0) : 0;
  return { file: owner.id, line: mapped || offset + 1 };
}
