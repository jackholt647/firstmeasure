// libraries/doc-fields/variable-blocks.js for the server: the same text operations the editor uses.

import { createRequire } from "node:module";
import type { JsonObject } from "../../platform/storage.js";
import { browserLibraryFile } from "../widgets/samples.js";
import type { VariableContext } from "./expression.js";

export type VariablePlace = { block: number; run: number; token: number | null };
export type VariableUse = { expr: string; node: string; where: "text" | "prop" | "list" | "condition"; rows: VariableContext["rows"]; path?: string; place?: VariablePlace & { expr: string } };
type Blocks = JsonObject[];
type VariableBlocks = {
  runs(blocks: Blocks): Array<VariablePlace & { expr: string }>;
  insert(blocks: Blocks, place: { block: number; offset: number }, expr: string): { blocks: Blocks; run: [number, number] };
  wrap(blocks: Blocks, range: { block: number; from: number; to: number }, expr: string): { blocks: Blocks; run: [number, number] };
  toText(blocks: Blocks, place: VariablePlace, words: string): Blocks;
  setExpr(blocks: Blocks, place: VariablePlace, expr: string): Blocks;
  plain(blocks: Blocks, name: (expr: string) => string): string;
  lengthOf(block: JsonObject): number;
  contextFor(definition: JsonObject, nodeId: string): VariableContext;
  walk(definition: JsonObject, visit: (node: JsonObject, at: { rows: VariableContext["rows"] }) => void): void;
  uses(definition: JsonObject): VariableUse[];
  applyPatch(definition: JsonObject, patch: JsonObject | null): JsonObject;
  search<T extends { label: string; items: Array<{ title: string }> }>(groups: T[], query: string): T[];
};
export const VariableBlocks = createRequire(import.meta.url)(browserLibraryFile("doc-fields/variable-blocks.js", import.meta.url)) as VariableBlocks;
