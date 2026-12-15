import type { LibraryKind } from "../contracts.js";
import { CANVASSING_OUTCOMES_ID, CANVASSING_OUTCOMES_KIND, canvassingOutcomesSchema, type CanvassingOutcomes } from "../../canvassing/outcomes.js";

/**
 * What can happen when a rep knocks a door (docs/architecture/canvassing.md): label, colour, icon, and what the outcome
 * means (a conversation, a possible lead, an appointment, do not knock, when the door is due again). One entry,
 * `default`. A branch that edited its list in Canvassing settings keeps its own copy.
 */
export const canvassingOutcomesKind: LibraryKind<CanvassingOutcomes> = {
  kind: CANVASSING_OUTCOMES_KIND,
  title: "Canvassing outcomes",
  description: "The outcomes a canvasser picks at a door, and what each means, until a branch sets its own.",
  idPattern: /^default$/,
  schema: canvassingOutcomesSchema as unknown as LibraryKind<CanvassingOutcomes>["schema"],
  titleOf: () => "Canvassing outcomes",
  validate(_data, ctx) {
    return ctx.id === CANVASSING_OUTCOMES_ID ? [] : [`There is one canvassing outcomes entry, ${CANVASSING_OUTCOMES_ID}.`];
  }
};
