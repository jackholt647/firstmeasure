import type { HowToEntry } from "../types.js";

// A design's looks and options (docs/architecture/marketing-suite.md, "What a design declares"), exercised in
// tests/marketing-looks.test.ts.
export const marketingDesignLooks: HowToEntry = {
  id: "marketing_design_looks",
  title: "Give a marketing design new looks or new things to ask",
  use_when: "The user wants a design in another style (\"a dark yard sign\", \"photo on the left\"), wants to pick or type something when a piece is made, or is building a new kind of piece with its own choices.",
  keywords: ["marketing", "look", "style", "variant", "dark", "light", "option", "choice", "headline", "offer", "new kind", "design"],
  steps: [
    {
      title: "Read the design",
      detail: "marketing_design with the design: what it asks (asks), its looks and their changes, and its parts by id. pictures true draws every look and says what is wrong with each."
    },
    {
      title: "Change it, and look first",
      detail: "marketing_design_change with every change at once and preview true. A look is only what differs from the design: set fields of parts or pages (colors, frames, fonts; null clears one), remove parts, add parts (a component_ref reuses one of the design's components). Make looks that really differ: light or dark, where the photo is, the headline's treatment. An option is add_option with a key, a label in plain words, a default and choices when it is a pick; use it in text as {{params.<key>}} with marketing_edit, or show a part only for one choice with show_when. Look at every picture it answers with."
    },
    {
      title: "Save it",
      detail: "The same call without preview saves the design's draft. It is refused, with the reason in words, when a look would print badly (words that do not fit, text that cannot be read on what is behind it, the logo or a photo cut off): fix what it says and try again. Then document_template_publish when they say so; pieces already made keep the version they were made from."
    }
  ],
  notes: [
    "Never copy a design to make a look, and never make looks or options nobody asked for: one look means no Style is shown.",
    "Marketing has no themes: colors come from the company's brand. A look changes the design itself."
  ]
};
