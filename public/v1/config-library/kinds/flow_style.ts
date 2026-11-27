import { z } from "zod";
import { AUDIENCES } from "../../flows/blocks/registry.js";
import { FLOW_SURFACES } from "../../flows/contracts.js";
import { FLOW_STYLE_KIND, paramAccepts, STYLE_FRAMES } from "../../flows/styles.js";
import type { LibraryKind } from "../contracts.js";

/**
 * Flow styles (docs/architecture/flows.md, "Styles"): the data half of a style; the browser frame module
 * (`libraries/flows/styles/<id>.js`) is the other half. The entry id is the frame's id. It sets the label people see,
 * the parameter defaults organizations start from, and what the style offers blocks (the editor's fit warnings).
 * Organizations set parameters on these styles; they do not add styles (decision 3).
 */
export const flowStyleEntrySchema = z.object({
  label: z.string().trim().min(1).max(60),
  description: z.string().trim().max(400).default(""),
  params: z.record(z.unknown()).default({}),
  offers: z.object({
    width: z.tuple([z.number().int().min(0).max(4000), z.number().int().min(0).max(4000)]).optional(),
    fill: z.boolean().optional(), agent: z.boolean().optional(), preview: z.boolean().optional(),
    audiences: z.array(z.enum(AUDIENCES)).optional(),
    surfaces: z.array(z.enum(FLOW_SURFACES)).optional()
  }).strict().default({})
}).strict();
export type FlowStyleEntry = z.infer<typeof flowStyleEntrySchema>;

export const flowStyleKind: LibraryKind<FlowStyleEntry> = {
  kind: FLOW_STYLE_KIND,
  title: "Flow styles",
  description: "How flows look: a window, a panel, a call script. The entry id is a style frame the player has; it sets the label, the parameter defaults and what the style offers blocks.",
  schema: flowStyleEntrySchema as unknown as z.ZodType<FlowStyleEntry>,
  titleOf: (data) => data.label,
  validate(data, ctx) {
    const id = ctx.id;
    const frame = STYLE_FRAMES[String(id || "")];
    if (!frame) return [`There is no style frame "${String(id)}". Frames: ${Object.keys(STYLE_FRAMES).join(", ")}.`];
    const problems: string[] = [];
    for (const [key, value] of Object.entries(data.params)) {
      const param = frame.params.find((entry) => entry.key === key);
      if (!param) problems.push(`"${key}" is not a parameter of ${frame.id}.`);
      else if (!paramAccepts(param, value)) problems.push(`${frame.id} does not accept ${JSON.stringify(value)} for "${key}".`);
    }
    for (const surface of data.offers.surfaces || []) if (!frame.offers.surfaces.includes(surface)) problems.push(`The ${frame.id} frame cannot be shown on the ${surface} surface.`);
    if (data.offers.width && data.offers.width[0] > data.offers.width[1]) problems.push("offers.width is [smallest, largest].");
    return problems;
  }
};
