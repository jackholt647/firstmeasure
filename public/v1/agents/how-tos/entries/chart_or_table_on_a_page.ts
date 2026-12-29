import type { HowToEntry } from "../types.js";

// Charts and tables made of the page's own items (documents/layout-parts.ts, GP-758), exercised in
// tests/document-layout-parts.test.ts.
export const chartOrTableOnAPage: HowToEntry = {
  id: "chart_or_table_on_a_page",
  title: "Put a chart, or a table that adds itself up, on a document, slide or page",
  use_when: "The user wants numbers shown as a chart or a table on a template, a document, a folder document, a slide, a marketing piece or a website page (\"a chart of how long roofs last\", \"a table that totals its last column\").",
  keywords: ["chart", "graph", "bar", "column", "table", "total", "sum", "add up", "website", "slide", "presentation", "template", "numbers"],
  steps: [
    {
      title: "Find the place",
      detail: "Read what is open with its own reader (document_template_read, document_read, folder_document_read, presentation_read, website_page_read, marketing_view) and take the id of the text or section it belongs with. A chart or table goes right after the words about it.",
      refs: { tools: ["assistant.document_template_read", "assistant.document_read", "assistant.folder_document_read", "assistant.presentation_read", "assistant.website_page_read", "assistant.marketing_view"] }
    },
    {
      title: "Numbers they give: draw them",
      detail: "The surface's layout tool (document_template_layout, document_layout, folder_document_layout, presentation_edit, website_page_layout, marketing_edit) with insert_chart { after, data: [{ label, value }], kind: bars or columns, title, before_number, after_number }. It is boxes and text drawn to scale, so they can change it by hand. For a table: insert_table { after, rows, totals: [column numbers] }: the last row's cells in those columns add up what is above them by themselves, also after someone types another price. Never type a sum yourself.",
      refs: { tools: ["assistant.document_template_layout", "assistant.document_layout", "assistant.folder_document_layout", "assistant.presentation_edit", "assistant.website_page_layout", "assistant.marketing_edit"] }
    },
    {
      title: "A job's own numbers: a widget",
      detail: "Numbers that belong to the job (its price by section, its measurements) are different in every document, so they are not typed: use a widget that reads them. document_widgets_list shows the ones there are; document_widget_write makes a new one, and document_widget_place puts it on the page.",
      refs: { tools: ["assistant.document_widgets_list", "assistant.document_widget_write", "assistant.document_widget_place"] }
    },
    {
      title: "Look at it",
      detail: "Use the surface's view tool and put right what is cut off or too close to something. Then say in one sentence what is there now."
    }
  ],
  notes: [
    "Never make up the numbers: ask for them, or say where they come from.",
    "There is no code on a website page: a chart there is drawn from the numbers given and does not change by itself."
  ]
};
