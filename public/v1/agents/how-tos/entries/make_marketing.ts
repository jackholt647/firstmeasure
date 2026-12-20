import type { HowToEntry } from "../types.js";

// The marketing suite (docs/architecture/marketing-suite.md), exercised in tests/marketing-suite.test.ts and
// tests/marketing-looks.test.ts.
export const makeMarketing: HowToEntry = {
  id: "make_marketing",
  title: "Make a postcard, flyer, door hanger, business card or other marketing",
  use_when: "The user wants something printed to hand out or mail: \"a door hanger for the Lincoln Ave job\", \"business cards for the team\", \"a postcard about storm damage\", or a new kind of piece.",
  keywords: ["marketing", "postcard", "flyer", "door hanger", "business card", "yard sign", "referral card", "rack card", "leave behind", "print", "mailer", "brochure", "neighborhood"],
  steps: [
    {
      title: "Find the design",
      detail: "marketing_list: the designs with their size, photo places, what each needs (nothing, a project, or people), its looks and what it asks (asks), and the pieces already made. When two fit, choose the one that suits what they asked and say which."
    },
    {
      title: "Find what it is about",
      detail: "For a job: marketing_jobs with the words they used; if more than one fits, ask which. marketing_jobs with project_id and design lists its photos and the ones that would be chosen; look at them. For business cards: people by name, or [\"everyone\"]."
    },
    {
      title: "Make it",
      detail: "marketing_make with the design and project_id or people, the look they asked for (look, by id) and answers to what it asks (options); what is not given is the design's first look and its defaults. With a job's own photos it answers needs_permission: look for house numbers, plates and faces, then ask the person its one question and stop. On their yes, call it again with photo_permission quoting their words. library_photos true uses our own photos and needs no permission."
    },
    {
      title: "Look at it and fix it",
      detail: "It answers with pictures. marketing_change swaps photos, people, the job, the look or the answers. A new look on a piece changed in the editor answers edited: say that it replaces those changes and pass replace_edits only on their yes. marketing_edit changes words and layout. Never add the customer's name, street address, a price or a note about the job, nor a rating, year, license, warranty or discount the company has not entered."
    },
    {
      title: "Give them the file",
      detail: "marketing_print: bleed for a print shop, trim for an office printer, marks when the printer asks for crop marks. Pass on any warning that a photo is too small. Link the piece so they can open and edit it."
    }
  ],
  notes: [
    "A new kind of piece: marketing_new_design from the closest design with the new size, made_from user when it carries somebody's name or number. Fitted, with its parts: one marketing_edit with design changes its words and parts; its options and looks follow marketing_design_looks. Publish when they say so.",
    "Their logo, colors, phone and website come from company settings. Change them there, not on each piece.",
    "A QR code goes to the company's website; with no website there is none."
  ]
};
