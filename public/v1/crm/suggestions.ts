import type { PlatformAuthContext } from "../platform/auth.js";
import { viewIdeas } from "./defaults.js";
import { kindInReach, offeredKinds } from "./kinds/index.js";
import { settleLayout, viewDefinitionSchema } from "./views.js";

/**
 * What New view offers to start from (docs/architecture/crm.md, "New view"): the config library's `crm_view_default`
 * entries marked `use: "idea"`, of the kinds this person may see. The page opens one as an unsaved view; nothing is
 * saved until they save it.
 */
export async function listIdeas(ctx: PlatformAuthContext) {
  const offered = new Set((await offeredKinds(ctx)).filter(kind => kindInReach(ctx, kind.id)).map(kind => kind.id));
  return viewIdeas().filter(idea => offered.has(idea.collection))
    .map(idea => ({ id: idea.key, name: idea.name, collection: idea.collection, definition: settleLayout(viewDefinitionSchema.parse({ ...idea.definition, suggestion: idea.key })) }));
}
