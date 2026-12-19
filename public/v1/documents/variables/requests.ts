// What the page asks about a template's values, checked and answered for one person. The routes only add the sign-in.

import { z } from "zod";
import { asObject } from "../../agents/util.js";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { contextFrom, describeScope, listVariables } from "./catalog.js";
import { changeVariable } from "./change.js";
import { describe } from "./describe.js";

const expr = z.string().min(1).max(4000);
const at = z.string().regex(/^\d+(\.\d+){0,30}$/);
const place = { document_type: z.string().max(80).default("generic"), context: z.record(z.string(), z.unknown()).default({}) };
const describeVariablesSchema = z.object({ ...place, exprs: z.array(expr).min(1).max(300), at: z.union([at, z.literal("")]).default("") }).strict();
const listVariablesSchema = z.object({ ...place, accepts: z.enum(["text", "image", "list"]).default("text") }).strict();
const changeVariableSchema = z.object({
  ...place, expr,
  change: z.object({ at: z.union([at, z.literal("")]).optional(), step: z.string().max(40).optional(), choice: z.string().max(200).optional(), format: z.string().max(40).optional(), empty: z.string().max(400).optional(), text: z.string().max(1000).optional() }).strict()
}).strict();

export async function answerVariables(ctx: PlatformAuthContext, what: "describe" | "list" | "change", input: unknown) {
  const scopeOf = (body: { document_type: string; context: Record<string, unknown> }) => describeScope(ctx, { documentType: body.document_type, context: contextFrom(body.context) });
  if (what === "describe") {
    const body = describeVariablesSchema.parse(input ?? {}), scope = await scopeOf(body);
    return { variables: body.exprs.map((value) => describe(value, scope, body.at)) };
  }
  if (what === "list") {
    const body = listVariablesSchema.parse(input ?? {});
    return { groups: listVariables(await scopeOf(body), body.accepts) };
  }
  const body = changeVariableSchema.parse(input ?? {}), scope = await scopeOf(body), changed = changeVariable(body.expr, body.change, scope);
  // A choice kept on the template (which agreement) changes what the value is, so it is described as it is after.
  const after = changed.definition_patch ? await describeScope(ctx, { documentType: body.document_type, context: { ...scope.context, params: { ...scope.context.params, ...asObject(changed.definition_patch.params) } } }) : scope;
  return { ...changed, variable: describe(changed.expr, after), part: body.change.at ? describe(changed.expr, after, body.change.at) : null };
}
