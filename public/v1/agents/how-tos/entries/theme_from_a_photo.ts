import type { HowToEntry } from "../types.js";

// The theme editor's assistant (documents/theme-assistant.ts, GP-756 and GP-758).
export const themeFromAPhoto: HowToEntry = {
  id: "theme_from_a_photo",
  title: "Make a theme look like a photo, a brochure or another document",
  use_when: "The user attaches a picture or names something to match (\"make the theme look like this\", \"use the colors of our truck\").",
  keywords: ["theme", "colors", "photo", "picture", "brochure", "brand", "match", "fonts", "look"],
  steps: [
    {
      title: "Read the theme",
      detail: "document_theme_get with the theme that is open, or the one they name (document_themes_list). It answers with its colors, fonts and page layout.",
      refs: { tools: ["assistant.document_theme_get", "assistant.document_themes_list"] }
    },
    {
      title: "Take the look from the picture",
      detail: "You see the attached picture. Pick the few colors that carry it (the strongest one as the main color, a quiet one for surfaces, a dark one for text) and the font we have that is closest to its lettering. Keep text easy to read on what is behind it: a pale color never becomes the text color."
    },
    {
      title: "Change it all at once and look",
      detail: "document_theme_change with every color and font in one call, then document_theme_view_pages: headings, tables and the total box have to be readable. Fix what is not in one more change. It is a draft; document_theme_publish only when they ask.",
      refs: { tools: ["assistant.document_theme_change", "assistant.document_theme_view_pages", "assistant.document_theme_publish"] }
    }
  ],
  notes: ["The company's own logo and brand colors are the brand, not a theme: change those only when they ask for the brand itself."]
};
