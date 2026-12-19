// One printed value inside a formula: what it points at, how it is written, and what prints when there is nothing.
// `coalesce(params.customer.name, customer.name, 'Customer')` is "the customer's name, or Customer". Reading one and
// writing it back keeps what prints the same.

import { call, childrenOf, format as formatAst, literal, path, pathParts, print, type Ast, type VariableContext } from "./expression.js";
import type { FieldType } from "./fields.js";
import { refAst, refOf, sameRef, type Ref } from "./references.js";

export type ValueFormat = { name: string; args: Array<string | number>; /** qty(item.unit): the argument is another value. */ with?: Ast };
export type ValueShape = {
  ref: Ref;
  /** Where the first value is read from, in order: the document's own copy of the customer, then the project's. */
  own: boolean;
  /** Tried in turn when the value is empty. */
  fallbacks: Ast[];
  formats: ValueFormat[];
  /** Printed when there is nothing; null when nothing was said. */
  empty: string | number | boolean | null;
};

const isText = (ast: Ast | undefined): ast is Extract<Ast, { type: "literal" }> => ast?.type === "literal";
/** What a test says is there: not_empty(x), coalesce(x, '') != ''. */
export function presenceOf(test: Ast): Ast | null {
  if (test.type === "call" && test.name === "not_empty" && test.args.length === 1) return test.args[0]!;
  if (test.type === "binary" && test.op === "!=" && isText(test.right) && test.right.value === "" ) return test.left;
  return null;
}

export function readValue(ast: Ast, context: VariableContext): ValueShape | null {
  if (ast.type === "format") {
    const inner = readValue(ast.input, context);
    if (!inner) return null;
    if (ast.name === "default" && isText(ast.args[0])) return { ...inner, empty: ast.args[0].value };
    const plain = ast.args.every((arg) => arg.type === "literal");
    if (!plain && ast.args.length !== 1) return null;
    return { ...inner, formats: [...inner.formats, plain ? { name: ast.name, args: ast.args.map((arg) => (arg as { value: string | number }).value) } : { name: ast.name, args: [], with: ast.args[0]! }] };
  }
  if (ast.type === "ternary") {
    const present = presenceOf(ast.test), tested = present && readValue(present, context), shown = tested && isText(ast.alternate) ? readValue(ast.consequent, context) : null;
    return shown && sameRef(shown.ref, tested!.ref) ? { ...shown, empty: (ast.alternate as { value: string }).value } : null;
  }
  if (ast.type === "call" && ast.name === "coalesce") {
    const flat = (node: Ast): Ast[] => node.type === "call" && node.name === "coalesce" ? node.args.flatMap(flat) : [node];
    const arms = flat(ast), stop = arms.findIndex((arm) => arm.type === "literal");
    const values = stop < 0 ? arms : arms.slice(0, stop), first = values[0] && readValue(values[0], context);
    if (!first) return null;
    const fallbacks: Ast[] = [];
    let own = first.own, formats = first.formats;
    for (const arm of values.slice(1)) {
      const read = readValue(arm, context);
      // The same value from the document's own copy and from the project is one value, not a fallback.
      if (read && sameRef(read.ref, first.ref) && JSON.stringify(read.formats) === JSON.stringify(formats)) own = own || read.own;
      else fallbacks.push(arm);
    }
    return { ref: first.ref, own, fallbacks: [...first.fallbacks, ...fallbacks], formats, empty: stop < 0 ? first.empty : (arms[stop] as { value: string }).value };
  }
  const ref = refOf(ast, context);
  if (!ref) return null;
  const parts = pathParts(ast);
  return { ref, own: parts?.[0] === "params" && (ref.on === "contact" || ref.on === "project"), fallbacks: [], formats: [], empty: null };
}

// These print something for nothing ("$0.00", "0%"), so "when empty" has to ask first.
const PRINTS_NOTHING = new Set(["money", "number", "percent", "qty"]);

export function writeValue(shape: ValueShape): Ast {
  const main = refAst(shape.ref), arms: Ast[] = [main];
  if (shape.own && ((shape.ref.on === "contact" && shape.ref.which === "primary") || shape.ref.on === "project")) arms.unshift(path(["params", shape.ref.on === "contact" ? "customer" : "project", ...shape.ref.field.split(".")]));
  arms.push(...shape.fallbacks);
  const join = (list: Ast[]): Ast => list.length === 1 ? list[0]! : call("coalesce", ...list);
  const styled = shape.formats.reduce<Ast>((node, entry) => entry.with ? { type: "format", name: entry.name, input: node, args: [entry.with] } : formatAst(node, entry.name, entry.args), join(arms));
  if (shape.empty === null) return styled;
  if (!shape.formats.length) return join([...arms, literal(shape.empty)]);
  if (shape.formats.some((entry) => PRINTS_NOTHING.has(entry.name))) return { type: "ternary", test: call("not_empty", join(arms)), consequent: styled, alternate: literal(shape.empty) };
  return call("coalesce", styled, literal(shape.empty));
}

/** How a kind of value is written unless someone chooses otherwise. */
export function defaultFormats(type: FieldType, ref: Ref): ValueFormat[] {
  if (type === "money" || type === "dollars" || type === "date" || type === "phone" || type === "percent" || type === "yes_no") return [{ name: type, args: [] }];
  if (type === "quantity" && ref.on === "row" && ref.field === "quantity") return [{ name: "qty", args: [], with: path([ref.as, "unit"]) }];
  return [];
}

export type FormatChoice = { id: string; label: string; formats: ValueFormat[] };
const named = (id: string, label: string, ...formats: ValueFormat[]): FormatChoice => ({ id, label, formats });
const one = (name: string, ...args: Array<string | number>): ValueFormat => ({ name, args });
export function formatChoices(type: FieldType, ref: Ref): FormatChoice[] {
  switch (type) {
    case "name": return [named("full", "Full name"), named("first", "First name only", one("first_name")), named("last", "Last name only", one("last_name")), named("caps", "All capitals", one("upper"))];
    case "date": return [named("short", "Short month", one("date")), named("long", "Full month", one("date", "MMMM d, yyyy")), named("numbers", "Numbers", one("date", "M/d/yyyy")), named("month", "Month and year", one("date", "MMMM yyyy"))];
    case "phone": return [named("phone", "With brackets", one("phone")), named("plain", "As it was typed")];
    case "percent": return [named("sign", "Whole percent", one("percent")), named("exact", "Two decimals", one("percent", 2)), named("plain", "Without the % sign")];
    case "number": return [named("plain", "Plain"), named("commas", "With commas", one("number")), named("whole", "Rounded", one("number", 0))];
    case "quantity": return [...(ref.on === "row" && ref.field === "quantity" ? [named("unit", "With its unit", ...defaultFormats(type, ref))] : []), named("plain", "Number only")];
    case "text": case "email": case "address": return [named("plain", "As written"), named("caps", "All capitals", one("upper"))];
    default: return [];
  }
}
export const sameFormats = (a: ValueFormat[], b: ValueFormat[]) => {
  const key = (list: ValueFormat[]) => JSON.stringify(list.map((entry) => [entry.name, entry.args, entry.with ? print(entry.with) : ""]));
  return key(a) === key(b);
};

/** Every separate value in a formula, with where it is. */
export function valuesIn(ast: Ast, context: VariableContext): Array<{ at: string; ast: Ast; value: ValueShape }> {
  const found: Array<{ at: string; ast: Ast; value: ValueShape }> = [];
  const visit = (node: Ast, at: string) => {
    const value = readValue(node, context);
    if (value) { found.push({ at, ast: node, value }); return; }
    childrenOf(node).forEach((child, index) => visit(child, at ? `${at}.${index}` : String(index)));
  };
  visit(ast, "");
  return found;
}
