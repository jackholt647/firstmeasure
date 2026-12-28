// The marketing piece workspace (GP-755, config `flow_template/marketing_piece_edit`): a postcard, flyer or business
// card opened in Templates › Marketing is an agentic workspace about that piece (subject `marketing_piece`, one
// conversation per piece), as templates (documents/template-flow.ts) are: the conversation on the left and the piece in
// the document editor beside it (apps/documents/marketing.js, its host widget `piece`). The agent changes it with the
// shared assistant's marketing_* tools (assistant.ts); every change is saved on the piece and the open editor follows.
// The rules of marketing are the tools' own: public data only, the person's word before a photo of a home, no claims.

import { cleanText } from "../../agents/util.js";
import { registerAgenticContext, registerAgenticDone, registerAgenticOpening, registerAgenticReopen } from "../../flows/agentic.js";
import { hasPermission, requireCapability, type PlatformAuthContext } from "../../platform/auth.js";
import { forbidden } from "../../platform/errors.js";
import { DOCUMENT_CAPABILITIES } from "../capability_policy.js";
import { readPiece, unconfirmed, realPhotos } from "./pieces.js";
import { marketingOf, photoSlots } from "./public-data.js";
import { variantsOf } from "./declaration.js";

export const PIECE_EDIT_FLOW_ID = "marketing_piece_edit";

/** Whoever may change marketing, about one of this organization's pieces: as the marketing routes (api.ts `maker`). */
export async function requirePieceEditing(ctx: PlatformAuthContext, pieceId: string) {
  if (!hasPermission(ctx, "manage_company_settings")) throw forbidden("permission_denied", "Company settings permission is required to change marketing.");
  await requireCapability(ctx, DOCUMENT_CAPABILITIES.studio);
  return readPiece(ctx.orgId, pieceId);
}

const read = (ctx: PlatformAuthContext, id: string) => id ? readPiece(ctx.orgId, id).catch(() => null) : Promise.resolve(null);
const PLACEHOLDER = "Say what to change...";
/** What suits this piece: only what it has is offered. */
function repliesFor(open: NonNullable<Awaited<ReturnType<typeof read>>>) {
  return ["Make the headline shorter", ...(photoSlots(open.definition).length ? ["Use another photo"] : []), ...(open.piece.made_from === "user" ? ["Add someone else"] : []), ...(variantsOf(open.definition).length > 1 ? ["Try another look"] : []), "Is it ready to print?"].slice(0, 4);
}

export async function pieceContext(ctx: PlatformAuthContext, id: string) {
  const open = await requirePieceEditing(ctx, id).catch(() => null);
  if (!open) return "";
  const { item, piece, definition } = open, meta = marketingOf(definition), looks = variantsOf(definition), waiting = unconfirmed(await realPhotos(ctx.orgId, definition, piece).catch(() => []), piece.consent);
  return `The open piece: "${cleanText(item.name)}" (piece ${id}), a ${cleanText(meta.product) || "marketing piece"}, made ${piece.made_from === "project" ? `about a job (project_id ${piece.project_id})` : piece.made_from === "user" ? `for ${piece.user_ids.length} ${piece.user_ids.length === 1 ? "person" : "people"}` : "for the company"}. ${looks.length > 1 ? `Looks: ${looks.map((entry) => entry.name).join(", ")}; now ${looks.find((entry) => entry.id === piece.variant)?.name || looks[0]!.name}. ` : ""}${waiting.length ? "It has photos of a home the person has not confirmed yet, so it cannot be printed until they do." : ""}

You are beside this piece in its editor, where the person can also change it by hand, so read it with marketing_view before you change it. "This", "it" and "the postcard" mean this piece: pass piece ${id} to marketing_view, marketing_change (its job, people, photos, look and options), marketing_edit (its words and layout) and marketing_print. Every change is saved and shows in the open editor at once, and the person can undo it there. After a change say in one short line what is different; do not describe the whole piece or give its link, they are looking at it. Do not make another piece unless asked for one.`;
}

registerAgenticOpening(PIECE_EDIT_FLOW_ID, async (ctx, subject, lines) => {
  const open = await read(ctx, cleanText(subject.piece_id));
  if (!open) return lines;
  return [{ content: `This is your ${cleanText(marketingOf(open.definition).product).toLowerCase() || "piece"}. Tell me what to change and I'll do it here, or edit it yourself.`, suggested_replies: repliesFor(open), composer_placeholder: PLACEHOLDER }];
});
registerAgenticContext(PIECE_EDIT_FLOW_ID, (ctx, about) => pieceContext(ctx, cleanText(about.piece_id)));
registerAgenticReopen(PIECE_EDIT_FLOW_ID, async (ctx, { record }) => {
  const open = await read(ctx, record);
  return open ? { content: `What would you like to change on ${cleanText(open.item.name) || "this piece"}?`, suggested_replies: repliesFor(open), composer_placeholder: PLACEHOLDER } : null;
});
registerAgenticDone(PIECE_EDIT_FLOW_ID, () => true);
