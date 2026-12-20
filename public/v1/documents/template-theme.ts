// The theme a template's documents are drawn in (docs/architecture/document-templates.md, "The theme"). A template either
// has a theme chosen for it (`definition.theme_ref`) or follows the organization's default: no theme is stored, and each
// new document takes the default as it is then. A document keeps the theme it was made with (style-pins.ts).

import { asObject, cleanText, type JsonObject } from "../agents/util.js";
import { templateFollowsLibrary } from "./library-copies.js";
import { readDefaultDocumentThemeId } from "./settings.js";
import { fallbackThemeId } from "./style-pins.js";

/** The theme chosen for a template, or null when it follows the default. What a library template suggests is not a choice. */
export function chosenThemeRef(template: JsonObject | null, definition: JsonObject): JsonObject | null {
  const own = asObject(definition.theme_ref);
  return cleanText(own.theme_id) && !(template && templateFollowsLibrary(template)) ? own : null;
}
/** The theme new documents of a type get from a template that follows the default. */
export async function defaultThemeId(orgId: string, type: string): Promise<string> {
  // A marketing design takes a theme's colors and fonts, and its own default (documents/service.ts marketingTheme).
  const chosen = type === "marketing" ? "" : cleanText(await readDefaultDocumentThemeId(orgId, type).catch(() => null));
  return chosen || fallbackThemeId(type);
}
/** The theme a new document made from this template would have now. */
export async function templateThemeId(orgId: string, template: JsonObject, definition: JsonObject): Promise<string> {
  return cleanText(chosenThemeRef(template, definition)?.theme_id) || await defaultThemeId(orgId, cleanText(template.document_type) || "generic");
}
