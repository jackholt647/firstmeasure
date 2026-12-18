# Editing a document as sent

> **GP-169 (2026-11-24):** "Edit manually" now opens the full document editor
> (FMDocEditor / FMVisualEditor, the editor Template Studio uses) for every
> organization, and the separate as-sent editor (`FMDocSentEditor`) was removed
> from the browser at Jack's direction. The Template Studio flag
> (`documents.templates_studio`) only hides the global Template Studio tab. The
> server side below (traced resolution, input rules, `POST .../as-sent`) is
> unchanged and is what the full editor is to build on to show the finished
> document with click-to-edit data and live totals; until then, the sections
> about "the editor" describe the retired `FMDocSentEditor` (see git history).

"Edit manually" on a document opens it **exactly as the customer will get
it**: the same static render the PDF is made from, with line items expanded,
totals computed and every field filled. There are no variables on the page.
A person edits it like the PDF they were about to send, and the document
system decides what each edit means.

This is a general mechanism of the document engine, not an estimate feature:
any template whose text binds data gets it. Entry points:

| Piece | Where |
|---|---|
| Provenance (`trace`) and the helpers below | `public/libraries/doc-model/firstmate-doc-model.js`, section "Bound inputs" |
| Traced resolution, input kinds, the write route | `public/v1/documents/service.ts` (`resolveDocumentInstance({ trace })`, `editDocumentAsSent`), `public/v1/documents/inputs.ts` |
| Routes | `POST /organizations/:orgId/documents/:id/resolve { trace: true }`, `POST /organizations/:orgId/documents/:id/as-sent` |
| The editor | Retired (GP-169); "Edit manually" is `openFullEditor()` in `public/libraries/apps/documents/project.js`, the full editor |
| Click to edit on a preview | `public/libraries/doc-inline-edit/doc-inline-edit.js` (`FMDocInlineEdit`, GP-330), on Generate Proposal's preview (`mountEmbeddedViewer(..., { edit: true })`) |
| Tests | `public/v1/tests/document-as-sent-editing.test.ts` |

## What every value on the page is

`FMDocModel.resolveBindings(doc, data, { trace: true })` renders exactly what
an untraced resolution renders. It also records, on every bound text run,
`run.binding = { expr, path, format, format_args, value, kind }`:

- `path` is the data the run shows, as a dotted path
  (`params.scope_items.0.children.3.quantity`). It follows the expression to
  the reference it displays: through formatters (`| money`), the branch a
  ternary took and the argument `coalesce` used. An expression that combines
  several values (`a + b`, `concat(...)`) has no path.
- Rows of a list keep where they live. A repeater over a plain path stamps
  each row with `source_path`; a projection the server builds (the flat
  `params.scope_rows` of a scope tree) carries `source_path` back to the tree
  row it shows. So `item.quantity` in a repeated line row resolves to the
  scope item itself, never to the projection.
- Nodes made from data (repeater rows, component instances, repeated nodes
  and pages) carry `generated: true`.

`kind` says what a person can do with the value:

| kind | What it is | In the editor |
|---|---|---|
| `input` | The document's own data: a `params.*` value that is stored on the document | Click and type. The data changes and everything derived from it recomputes |
| `derived` | Computed from inputs: `computed.*`, a line amount that is the sum of its lines, a resolver projection | Read only, with a note saying it follows the values it comes from |
| `upstream` | Another record: `project.*`, `customer.*`, `org.*`, `doc.*` | Read only; "Type over it here" pins a different text in this document only |
| `output` | What the customer filled in (`outputs.*`) | Read only |
| `calculated` | An expression with no single source | Read only |
| `pinned` | A value typed over in this document (see below) | Kept; flagged when the record changes |

The server refines `input` (`public/v1/documents/inputs.ts`): a params key the
resolver computes every time (`scope_rows`, `scope_packages`, `account`, ...)
or one that is neither stored nor declared is `derived`, and a registered
**input rule** classifies and stores values inside a kind of data. Rules are
per kind of data, not per template, so every document showing the same data
behaves the same.

### Line items

The built-in rule `documents.line_items` owns rows of `scope_items`,
`line_items`, the option slots, `proposal_options[n].items` and
`pricing_adjustments`, at any depth of `children`:

- A line's quantity, name, display name, description and unit are inputs.
- Its amount is an input on a line that prices itself. A typed amount is
  stored as the line's unit price (amount / quantity, whole cents); when no
  whole-cent unit price gives the amount exactly (or the line takes its price
  from a variation) the typed amount is kept as the line's explicit amount.
  Changing the quantity later drops that explicit amount, so quantity x unit
  price applies again.
- A group line's amount (the sum of its lines), a line priced by a formula,
  a non-chargeable line, and the pricing engine's own fields (`selected`,
  `show_amount`, `depth`, ...) are derived.

**The rule for derived values:** totals and anything else computed are never
typed. They always equal what the document's data adds up to, and the sent
document, its payments and its signature all agree with its lines. To change
a total, change a line.

Measurements are inputs like any other param (`params.measurements.*`). As in
the workflow's Line items step, a measurement typed in does not rewrite line
quantities generated from the old measurements (that would discard edits made
to those lines); the Line items step shows those lines as stale and
regenerates them on request.

### Writing an input

`POST /documents/:id/as-sent { writes: [{ path, text }] }`
(`editDocumentAsSent`):

1. Resolves the document traced and accepts only paths it shows as `input`
   (409 `document_input_not_writable` otherwise). The client cannot write a
   path the document does not show.
2. Parses the text the way the value is formatted
   (`FMDocModel.parseBoundInput`: money is typed in currency and stored in
   cents, quantities drop their unit).
3. Applies it through the owning input rule, or sets the path.
4. Saves the changed params keys with `patchDocumentInstance`, the same
   writer every document edit uses (department access, signing locks,
   revision check). The edit is a document revision, which the document
   version history shows.
5. Returns the fresh traced resolution: line amounts, subtotals, tax and
   totals are recomputed by the same resolver the PDF uses.

A draft estimate's line items are the document's data until it is accepted;
the project's lists are produced from the accepted document
(`proposals/document_artifacts.ts`), so an as-sent edit never writes project
lists directly and needs no project-history entry of its own. Upstream
records (project, customer, measurement dataset, price book) are never
written from a document: "local overrides are distinct from writes back to
the producer" (`data-actions-continuity.md`).

## Text edits

Text that is not data is edited in place. Only text nodes that exist in the
template (or were inserted by an override) can be edited; text inside rows
made from data is part of the row's layout.

On save the editor reads the edited node back into blocks (block and run
elements carry `data-block-index` / `data-run-index` from the renderer) and
`FMDocModel.boundBlocksToTemplate` turns them into template blocks:

- a bound run becomes its binding again, so **the value stays live**;
- typed text is literal (`literal: true` when it contains `{{`: a person
  typing braces never writes an expression);
- a run typed over an upstream value becomes `{ text, literal: true,
  pinned: { expr, value } }`.

`POST /documents/:id/as-sent { text: { node_id, blocks, base } }` keeps one
override per node,
`{ op: "node.set", node_id, prop: "props.blocks", value, base, source: "as_sent" }`,
replacing that node's earlier text overrides and appended last (so it applies
after a `node.insert` that created the node). The server accepts only nodes
the traced document marks editable, and saves through `patchDocumentInstance`
with the revision it read, so the edit is a document revision like every
other; `blocks: null` removes the override. `base` is `FMDocModel.fingerprint`
of the template node's own blocks when the edit was made. Paragraph style (`style_ref`), bold, italic and
underline are run and block properties of the same override.

### When things change later

- **Data changes** (a quantity, a price, a customer's name): edited text
  keeps its bindings, so it shows the new values. Nothing to reconcile.
- **The template changes the same text** (a draft follows its template's
  current version): the override is kept and wins, and the traced resolution
  marks the node `as_sent.conflict` because `base` no longer matches. The
  editor shows "The template's text changed after this was edited" with
  **Keep mine** (re-save with the current fingerprint) or **Use the
  template's** (drop the override). An edit is never silently dropped and
  never silently overwrites newer template text without saying so. Template
  text nobody edited follows the template.
- **A pinned value's record changes**: the pinned text stays and its run is
  flagged (`binding.conflict`, with the record's `current` value). The
  editor offers **Keep mine** or **Use the data again** (the run becomes a
  binding).

"Use template text" on any edited node removes its override.

## Click to edit on the preview (GP-330)

Generate Proposal's preview is a light face of the same path, not a second
editor: `mountEmbeddedViewer(host, doc, { edit: true })` resolves the draft
traced and `FMDocInlineEdit.attach` marks the page. A value from the data
(`input`) is typed over in place, text a template wrote is edited in place
(Shift+Enter starts a paragraph); Enter or leaving saves through
`POST .../as-sent`, Escape puts it back, and the viewer redraws the fresh
resolution at the same zoom and scroll (`update()`). Calculated values show a
tip that they follow the lines.

A photo is replaced by uploading another (`PlatformAPI.media.upload`, the
upload the document editor uses). A traced resolution gives a bound image
`media_binding = { expr, path, kind }`, classified like a run: when it is the
document's own data (`params.content_blocks.2.media`) the new photo is written
there with the documents patch; any other image the template has (the bound
company logo) gets two overrides on this document only, `bind.props = {}` and
`props.media`. A photo inside rows made from other data is not offered.

## The assistant edits the same way (GP-329)

The assistant's document tools (`public/v1/documents/editing-assistant.ts`, registered on the shared assistant and
explained by `documentEditingInstructions`) are this mechanism for a model:

- `document_read` gives the model the traced resolution as an outline (pages, nodes, the text each shows, which text is
  editable, values with their `path` and `kind`), the lines with their paths, the styles in use and the template;
  `detail: "full"` adds the template with the document's overrides as DocModel JSON.
- `document_view` renders the pages with the PDF harness (`documents/render.ts`, `deferPayload`, the payload sent to
  the page with `sendJsonToPage`) and hands them to the model as pictures (`model_images`, the agent runtime puts them
  in the next round as image input). The Document Designer's `view_pages` draws the editor's unsaved definition the
  same way.
- `document_set_values` writes inputs through the input rules (`applyDocumentInput`), also inputs the page does not
  show (a line's unit price on a summary that prints only totals), as one `manual_edit` revision. Totals stay derived.
- `document_edit_text` is the as-sent text override (`editDocumentAsSent { text }`), with bindings kept.
- `document_layout` turns insert text or photos, page breaks (`page_break` in a paginating body), new pages, move,
  remove, replace photo and style into override ops (`node.insert`, `node.set`, `page.insert`, ...), checked with
  `validateDocument` and saved together with `patchDocumentInstance`, or not at all.
- `document_photos` lists the project's photos and shows chosen ones to the model; `document_style` reads and sets the
  theme overrides; `document_templates` lists and applies a template of the same document type (overrides dropped).
- `document_check` is the quiet look before sending or presenting: a price 8x or more off its line's price book
  snapshot, a chosen line with no price, a zero quantity, a $0 total, and obvious typos (one small model call,
  purpose `document_presend_check`). Generate Proposal's canned send and present ask about a finding first
  (`presendQuestion`), with "Send it as it is" and "Fix it for me"; the model is told to run it silently before it
  sends or presents and to mention only obvious mistakes.

## Without a connection

A draft that is on the device can be edited as sent with no connection
([offline](offline.md#documents)). The editor sends each typed value with
`parsed`, the value as it is stored (`FMDocModel.parseBoundInput`); the
server ignores it and works the value out itself, as above. The edit waits
on the device, the page shows the last resolved document with the typed
value in place and everything derived from it marked "updates when you
reconnect", and when it is sent it is checked against the document as it is
then: the row is found by its id, and only the same value changed by someone
else asks.

## The PDF is the page

The editor renders the traced resolution with `FMDocRenderer` in static mode,
the same renderer and mode the PDF harness (`documents/render.ts`) runs on the
same resolution without tracing. Tracing only splits runs that mixed text and
tokens into runs of the same style, so the page and the PDF are the same
document. Every edit is stored as data or as an override, never as rendered
HTML, so the next resolution (preview, PDF, snapshot at send) includes it.

## Limits

- Values drawn by widgets (`doc.line_items`, `doc.payment_schedule`, ...) are
  rendered by the widget from server data, not text runs; they are not typed
  into in place. Change them where their data is edited. The seeded estimates
  draw their lines with repeaters, which are fully editable.
- Pages and layout (adding, moving or removing blocks) are the template
  editor's job: "Edit layout" opens it from the as-sent editor.
- Module-owned documents (`module_ref`) refuse params and overrides, as they
  do for every other editor.
- Not built: each typed value resolves the document twice (validate, then
  return the new page); see [the optimization backlog](../optimization-backlog.md).
