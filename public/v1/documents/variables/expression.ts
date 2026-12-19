// The formulas a document template stores (FMDocModel's expressions), as a tree that can be changed and written back.
// Pure: no organization, no names. What they mean to a person is variables/describe.ts.

import type { JsonObject } from "../../platform/storage.js";
import { FMDocModel } from "../schemas.js";

export type Ast =
  | { type: "literal"; value: string | number | boolean | null }
  | { type: "path_root"; name: string }
  | { type: "member"; object: Ast; property: string }
  | { type: "index"; object: Ast; index: Ast }
  | { type: "mapchain"; object: Ast; chain: Array<{ kind: "member"; property: string } | { kind: "index"; index: Ast } | { kind: "flatmap" }> }
  | { type: "call"; name: string; args: Ast[] }
  | { type: "format"; name: string; input: Ast; args: Ast[] }
  | { type: "unary"; op: string; operand: Ast }
  | { type: "binary"; op: string; left: Ast; right: Ast }
  | { type: "ternary"; test: Ast; consequent: Ast; alternate: Ast };

export const literal = (value: string | number | boolean | null): Ast => ({ type: "literal", value });
export const call = (name: string, ...args: Ast[]): Ast => ({ type: "call", name, args });
export const format = (input: Ast, name: string, args: Array<string | number> = []): Ast => ({ type: "format", name, input, args: args.map(literal) });

/** `{{ x }}` and `x` are the same formula. */
export function bare(expr: unknown): string {
  const text = String(expr ?? "").trim();
  return text.startsWith("{{") && text.endsWith("}}") && !text.slice(2, -2).includes("{{") ? text.slice(2, -2).trim() : text;
}

export function parse(expr: unknown): Ast | null {
  try { return FMDocModel.parseExpression(bare(expr)) as unknown as Ast; } catch { return null; }
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED = new Set(["true", "false", "null"]);
const quote = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/** A path from its parts: `project.custom_field_values['gate code']`. */
export function path(parts: Array<string | number>): Ast {
  let node: Ast = { type: "path_root", name: String(parts[0]) };
  for (const part of parts.slice(1)) node = typeof part === "string" && IDENT.test(part) && !RESERVED.has(part) ? { type: "member", object: node, property: part } : { type: "index", object: node, index: literal(part) };
  return node;
}
/** The other way round; null when it is not a plain path. */
export function pathParts(ast: Ast): string[] | null {
  if (ast.type === "path_root") return [ast.name];
  if (ast.type === "member") { const parent = pathParts(ast.object); return parent && [...parent, ast.property]; }
  if (ast.type === "index" && ast.index.type === "literal" && (typeof ast.index.value === "string" || typeof ast.index.value === "number")) { const parent = pathParts(ast.object); return parent && [...parent, String(ast.index.value)]; }
  return null;
}

const LEVEL: Record<string, number> = { "||": 2, "&&": 3, "==": 4, "!=": 4, "<": 5, ">": 5, "<=": 5, ">=": 5, "+": 6, "-": 6, "*": 7, "/": 7, "%": 7 };
const level = (ast: Ast) => ast.type === "format" ? 0 : ast.type === "ternary" ? 1 : ast.type === "binary" ? LEVEL[ast.op]! : ast.type === "unary" ? 8 : 9;
const within = (ast: Ast, least: number): string => level(ast) < least ? `(${print(ast)})` : print(ast);

/** The formula as text. Parsing it again gives the same tree. */
export function print(ast: Ast): string {
  switch (ast.type) {
    case "literal": return typeof ast.value === "string" ? quote(ast.value) : typeof ast.value === "number" && ast.value < 0 ? `(0 - ${Math.abs(ast.value)})` : String(ast.value);
    case "path_root": return ast.name;
    case "member": return `${within(ast.object, 9)}.${ast.property}`;
    case "index": return `${within(ast.object, 9)}[${print(ast.index)}]`;
    case "mapchain": return within(ast.object, 9) + "[]" + ast.chain.map((part) => part.kind === "member" ? `.${part.property}` : part.kind === "index" ? `[${print(part.index)}]` : "[]").join("");
    case "call": return `${ast.name}(${ast.args.map(print).join(", ")})`;
    // A formatter applies to everything on its left, so a chain of them needs no brackets.
    case "format": return `${ast.input.type === "format" ? print(ast.input) : within(ast.input, 2)} | ${ast.name}${ast.args.length ? `(${ast.args.map(print).join(", ")})` : ""}`;
    case "unary": return `${ast.op}${within(ast.operand, 8)}`;
    // Left to right: the right side of an equal level keeps its brackets.
    case "binary": return `${within(ast.left, level(ast))} ${ast.op} ${within(ast.right, level(ast) + 1)}`;
    case "ternary": return `${within(ast.test, 2)} ? ${within(ast.consequent, 1)} : ${within(ast.alternate, 1)}`;
  }
}

/** The direct sub-formulas of a node, in reading order. Their position is what `at` in a description counts. */
export function childrenOf(ast: Ast): Ast[] {
  switch (ast.type) {
    case "member": return [ast.object];
    case "index": return [ast.object, ast.index];
    case "mapchain": return [ast.object];
    case "call": return ast.args;
    case "format": return [ast.input, ...ast.args];
    case "unary": return [ast.operand];
    case "binary": return [ast.left, ast.right];
    case "ternary": return [ast.test, ast.consequent, ast.alternate];
    default: return [];
  }
}

/** The node at `at` ("1.0": the first child of the second child; "" is the whole). */
export function nodeAt(ast: Ast, at: string): Ast | null {
  let node: Ast | undefined = ast;
  for (const step of at ? at.split(".") : []) { node = node && childrenOf(node)[Number(step)]; if (!node) return null; }
  return node || null;
}

/** The same formula with one node replaced; everything else is untouched. */
export function replaceAt(ast: Ast, at: string, next: Ast): Ast {
  if (!at) return next;
  const [first, ...rest] = at.split("."), index = Number(first), deeper = rest.join(".");
  const swap = (child: Ast) => replaceAt(child, deeper, next);
  switch (ast.type) {
    case "member": case "mapchain": return { ...ast, object: swap(ast.object) };
    case "index": return index === 0 ? { ...ast, object: swap(ast.object) } : { ...ast, index: swap(ast.index) };
    case "call": return { ...ast, args: ast.args.map((arg, n) => n === index ? swap(arg) : arg) };
    case "format": return index === 0 ? { ...ast, input: swap(ast.input) } : { ...ast, args: ast.args.map((arg, n) => n === index - 1 ? swap(arg) : arg) };
    case "unary": return { ...ast, operand: swap(ast.operand) };
    case "binary": return index === 0 ? { ...ast, left: swap(ast.left) } : { ...ast, right: swap(ast.right) };
    case "ternary": return index === 0 ? { ...ast, test: swap(ast.test) } : index === 1 ? { ...ast, consequent: swap(ast.consequent) } : { ...ast, alternate: swap(ast.alternate) };
    default: return ast;
  }
}

export const sameAst = (a: Ast, b: Ast) => print(a) === print(b);

/** What a value sits in: the template's own details and calculations, and the lists repeated around it. */
export type VariableContext = {
  /** The template's param definitions: key -> { type, label, source, pick, default }. */
  params: JsonObject;
  /** Its calculations: key -> formula. */
  computed: JsonObject;
  /** Repeated lists around the value, outermost first: the name each row has, and the list's formula. */
  rows: Array<{ as: string; source: string }>;
};
