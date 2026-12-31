import type { HowToEntry } from "../types.js";

// Visualizations, pop-ups and taps on a slide (docs/architecture/presentation-visuals.md), exercised in
// tests/presentation-edit-flow.test.ts.
export const presentationThatOpensUp: HowToEntry = {
  id: "presentation_that_opens_up",
  title: "Show the roof, home or room in 3D on a slide, and open more when it is tapped",
  use_when: "The user wants a presentation slide with 3D, layers, products or colors to choose (\"our roof system layer by layer\", \"pick the siding and see it\"), a pop-up, tabs or a button.",
  keywords: ["presentation", "slide", "3d", "layers", "roof system", "visualization", "configure", "shingle", "siding", "kitchen", "bath", "pop-up", "popup", "tap", "click", "button", "tabs", "interactive", "before and after"],
  steps: [
    {
      title: "Open the presentation",
      detail: "Presentations are changed in their own workspace. Beside an open one the presentation_* tools work on it; anywhere else, take them there first."
    },
    {
      title: "Find it",
      detail: "presentation_find with plain words: the company's own trade comes first, others holds what another trade would use. Then presentation_find with its kind and id: its layers, its choices with their options and colors, its views, or a widget's settings."
    },
    {
      title: "Put it on the slide",
      detail: "presentation_interact: add it with room around it (a visualization wants most of the slide). config.start says what it shows first. When the estimate has the same choice, link it with config.links so that picking a shingle in the picture also changes the price."
    },
    {
      title: "Make taps do something",
      detail: "In the same call: popup makes a pop-up (as: \"more\"), tap or button opens it (page: \"$more\"), and config.taps does it for one layer or view of a visualization. Then put words in the pop-up with presentation_edit, by its id, and look at both with presentation_view."
    },
    {
      title: "Their own version",
      detail: "presentation_make with copy_of the closest one and only what differs, then presentation_interact config on the slide's visualization with set: its new id. It can be used on every presentation of theirs."
    }
  ],
  notes: [
    "Facts about a product (what it seals, how long it lasts) come from the person or from the entry's own about. Never write a warranty, rating or size nobody gave.",
    "On a home with a FirstMeasure report the 3D roof and walls are that home's own; until then a sample house stands in.",
    "Say what a tap opens in a word or two on the thing itself; a slide needs no sentence explaining it."
  ]
};
