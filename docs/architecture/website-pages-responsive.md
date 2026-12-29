# Website pages at phone and tablet widths

A website page is designed at one width (720pt, 960px). Its sections hold absolutely placed items, stored as shares of
that width. `libraries/doc-renderer/firstmate-doc-renderer.js` decides what a page looks like at every other width, for
the editor, its device previews, the customer portal and the published site alike (`syncViewSectionWidths`).

- **Phone (600px and narrower).** A section with its own mobile version (Magic Mobile) shows that. Any other section is
  one column: `FMDocModel.phoneStackPlan` reads its geometry into reading order and roles, and `stackViewFrame` draws
  the plan as a CSS grid. A picture or panel that other items were placed on keeps them (it spans their rows). A short
  single row (a header) stays a row and wraps. A flow section keeps its flow with less padding.
- **Between a phone and the design width.** The authored layout stays. Headings come down with the width, body text
  stays readable, and text that needs more lines moves what is below it (`relaxViewFrame`), so nothing is cut off.
- **Design width and wider.** The authored layout; only text its box would cut off grows.

At every width a form is as tall as its fields: what is below it moves down, and it is never cut off or scrolled inside.

Rules:

- This is drawing only. It is laid over the authored inline styles and taken off again at the next width; it is never
  written to the document, so a template or a seed needs no mobile version of its own.
- Text size is one CSS `zoom` per text item (`--fmdoc-text-zoom`), never a changed `font-size`: editors read font sizes
  back from the page.
- In the editor's phone preview an item in such a column can be selected and typed in but not dragged, resized or
  rotated: its place there is not its place in the design (`stackedOnPhone`). For a phone layout of its own, the section
  gets a mobile version.
- The published site is laid out at the visitor's width. Never scale the design width down to fit a phone.
- Workflow pages (`metadata.workflow_page`) are controls with a width of their own and are left alone. Paged documents
  and PDFs never come through here.

Run `public/v1/tests/website-responsive-browser.test.mjs` (with `CHROME_PATH`) for changes here.
