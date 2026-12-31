import type { LibraryKind } from "../contracts.js";
import { PRESENTATION_ACTIVITY_DEFAULTS_ID, PRESENTATION_ACTIVITY_DEFAULTS_KIND, presentationActivityDefaultsSchema, type PresentationActivityDefaults } from "../../documents/modules/presentation-activity-defaults.js";

/**
 * What counts as somebody looking at a presentation, what a link may send, how long it is kept and from how many sittings
 * a figure is shown (docs/architecture/presentation-visuals.md, "What is recorded"). One entry, `default`.
 */
export const presentationActivityDefaultsKind: LibraryKind<PresentationActivityDefaults> = {
  kind: PRESENTATION_ACTIVITY_DEFAULTS_KIND,
  title: "Presentation activity",
  description: "When a presentation counts as looked at, what a customer's link may send, how long it is kept, and how many sittings a figure needs.",
  idPattern: /^default$/,
  schema: presentationActivityDefaultsSchema as unknown as LibraryKind<PresentationActivityDefaults>["schema"],
  titleOf: () => "Presentation activity",
  validate(_data, ctx) {
    return ctx.id === PRESENTATION_ACTIVITY_DEFAULTS_ID ? [] : [`There is one presentation activity entry, ${PRESENTATION_ACTIVITY_DEFAULTS_ID}.`];
  }
};
