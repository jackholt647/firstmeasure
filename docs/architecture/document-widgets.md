# Document widgets: the contract

Status: the contract for everything placed on a document that shows or collects
data: line items, a payment schedule, the amount due, a signature, a logo, a
photo grid, and any widget the assistant or an organization builds. Read this
before adding or changing a widget, its preview, its settings or its tools.
Related: [document templates](document-templates.md),
[publication architecture](publication-architecture.md),
[request security](request-security.md), [config library](config-library.md).

## One definition

A widget is one definition. Every surface (the template editor, "Edit
manually", the customer's page, the PDF) reads the same one, and no surface
adds settings, samples or behaviour of its own.

| Part | Field | What it is |
|---|---|---|
| Identity | `id`, `version`, `title`, `icon`, `category`, `description` | A placed widget names `id@version` (`props.widget`). |
| Data in | `inputs` | Named inputs, each with a type and where it is read from. |
| Calculation and drawing | `code` | One function body run in the module sandbox: inputs and settings in; `view` and `outputs` back. |
| Settings | `settings`, `looks` | The fields the tray offers, with defaults; named sets of them ("Table", "Cards"). |
| Samples | `samples`, `preview` | Several named situations, and the controls that vary them. |
| Data out | `outputs` | Named values other widgets, the document and the platform may read. |
| Going deeper | `full_view` | Optional. The larger configuration view (below). |

Three places hold definitions, all read through
`documents/widgets/library.ts`:

- **Platform widgets** (`doc.*`) are drawn by our own code in
  `libraries/doc-widgets`. They declare the same settings, samples, preview
  controls and full view, in `libraries/doc-widgets/widget-previews.js`. The
  code in them is ours, so it does not run in the sandbox.
- **Library widgets** (`fm.*`) are config library entries of kind
  `document_widget`, written in exactly the contract below. `fm.line_items` is
  one of them: line items are not special.
- **An organization's widgets** (`org.*`) are made by its people and the
  assistant, saved in the organization's `document_widgets` store.

**Signature and payment are behaviours, not drawings.** Signing
(`doc.signature`) and charging (`doc.pay_now`) stay platform widgets. Their look
and wording are settings. A definition may not declare a `signature` or
`payment` output, so no custom code can stand in for either.

## Inputs

```jsonc
"inputs": {
  "items": { "type": "rows", "label": "Line items", "required": true,
             "source": { "kind": "document", "path": "coalesce(params.scope_rows, params.scope_items)" },
             "fields": { "name": "text", "quantity": "number", "unit": "text", "amount_cents": "money" } }
}
```

`type` is `rows`, `text`, `number`, `money` (whole cents), `date`, `boolean`,
`image` or `object`. `source` is the default place it is read from:

- `document`: an expression over the document's data (`params`, `computed`,
  `project`, `customer`, `org`, `doc`, `outputs`), in the document model's own
  expression language.
- `published`: a published provider's export and a selection
  (`{ "kind":"published", "provider", "export", "version", "select" }`), read
  through `readPublishedData` **as the person resolving the document**, with
  their permissions. With nobody signed in there is no read, and the input is
  empty. What was read is frozen with the document's snapshot.
- `widget`: another widget's output (`{ "kind":"widget", "node", "output" }`).
  Two widgets never keep two copies of one list: the second reads the first, or
  both read the document's.

A template may remap an input without touching the widget: `props.inputs.<name>`
holds a source and wins over the default. This is what makes a widget usable in
any template. When one is placed, `widgetInputGaps` lists required inputs whose
default source the template does not have; the tray asks for each ("Where do the
line items come from?"), listing the template's fields of a fitting type, and
the widget keeps showing its sample until it is answered. A missing input is
never an error on a document: the widget gets `null` (or `[]` for rows).

## Code

The `code` string is a function body. It runs in the **existing** module sandbox
(`documents/modules/runtime.ts`: QuickJS in a worker, no network, DOM, time,
randomness or imports), on the server, never in the portal, the customer's page
or the PDF renderer.

It gets `inputs`, `settings`, `ui` (drawing helpers) and `pricing` (the
platform's money functions), and returns `{ view, outputs }`.

```js
const total = await pricing.total(inputs.items);
return {
  view: ui.stack([
    ui.row([ui.text('Item', {weight: 700}), ui.text('Amount', {weight: 700, align: 'right', width: 90})], {fill: 'primary', color: '#fff', pad: [5, 8]}),
    ui.rows(inputs.items.map((item) => ui.row([ui.text(item.name), ui.text(ui.money(item.amount_cents), {align: 'right', width: 90})], {pad: [6, 8]}))),
    ui.text('Total  ' + ui.money(total), {align: 'right', weight: 800})
  ]),
  outputs: { total_cents: total }
};
```

`ui` returns ordinary document nodes (frame, text, image, shape, repeater), so
there is no second drawing language: `validateModuleView` checks them, the
document renderer draws them, the theme's fonts and colours reach them, and
`ui.rows` breaks between rows across pages as repeated rows already do. There
is no HTML, CSS or script in a view.

**Typing over a line.** `ui.text(value, { of: [row, 'quantity', 'qty'] })` says the text is that field of one of the
document's own rows (`source_path`). A traced resolution keeps it as an ordinary input binding, so "Edit manually" and
click to edit write the row through `editDocumentAsSent` and its input rules; an untraced one (the customer's page, the
PDF) carries none of it.

**Money is ours.** Code never adds, multiplies or takes a percentage of money.
`pricing.total(rows)`, `pricing.line(row)`, `pricing.percent(cents, percent)`,
`pricing.schedule(rows, totalCents)` are calls to the platform's pricing code
(`proposals/scope.ts`, `payments/schedule_terms.ts`), and `pricing.document()`
returns the document's own subtotal, tax and total. Enforced, not only asked:
`ui.money(cents)` records what it prints and the run records every amount that
came in or that `pricing` returned; an amount in neither set, printed or
published, fails the run.

## Same on every surface

The server runs the code when it resolves the document and stores the checked
view in `widget_data[node_id]`. The editor, the customer's page and the PDF draw
that view with the same renderer. A snapshot freezes `widget_data`, so a signed
document is never run again and cannot change.

A run is a pure function of the definition, settings and inputs, so identical
runs are answered from a small in-process cache. If a run fails the widget
shows nothing on a document, the problem is recorded for staff
(`widget_problems`), and the document still opens.

## Samples and previews

**Nothing in the template editor is ever a gray box, a key name or "nothing here
yet".** Every widget shows itself, finished, with sample data.

- A definition has at least two `samples`, each a different real situation:
  few lines, many lines, grouped, long descriptions; a deposit and a balance,
  several milestones, one payment. Each has an `id`, a `title` and `inputs`.
- `preview` lists controls: `{ "key":"count", "kind":"range", "label":"Sample
  lines", "input":"items", "min":1, "max":40 }` repeats or trims a sample's rows.
- Samples exist only while a template is edited. The choice is kept by the
  editor for the session, never in the template. The renderer receives samples
  only through the editor's `samplePreviews` option, the assistant's picture
  of a template and the Template Studio's card pictures
  ([document thumbnails](document-thumbnails.md)). `resolveDocumentInstance`, snapshots, the customer's page and
  the PDF have no path to them; a widget with no data on a real document draws
  nothing, or its own real empty state.
- The older line lists (a header, a repeated row and totals made of components)
  show sample rows the same way and are selected as **one** item.

## The tray

Click an item and one tray slides in from the right. It has no tabs.

**No paragraphs and no explanatory text in a tray or a full view.** Short
labels and controls only. If something needs explaining, it goes in a tooltip
or an info button beside the words it is about (`tip` in `widget-tray.js`: it
opens on hover, keyboard focus and tap, and closes with Escape). This holds for
our widgets, an organization's and the assistant's, and for the template's own
settings tray. Validation enforces the part a definition can break (below).

1. **Preview**: samples and preview controls, in a marked section; its info
   button says it changes only what you see here.
2. **Look**: the widget's `looks` as small pictures, when it has more than one.
3. **Settings**: the fields of `settings` without `"advanced": true`. The fields
   are the editor's panel fields (text, number, toggle, select, colour, media,
   list, binding).
4. **More settings**: `advanced` fields, then position, size and style for a
   designer, and **Remove**. Closed by default.
5. The button into the full view, when there is one.

**Every preview control is followed as it moves.** A slider, a situation or a
look redraws the page in the frame it was touched, at most once a frame, with
totals and payments in the same redraw; the tray is not drawn again and the
selection, scroll place and template are untouched (a preview never marks the
template changed or saves). No control may debounce or wait for the server.
A widget gets this without doing anything: when its tray opens,
`samples.warm()` fetches its drawing, and that of every widget following it,
for each position of each `preview` control and each sample, nearest first
(`runWidgetMany` makes a dozen in one sandbox start, about what one costs). So
a control's range is at most 200 positions, and its positions are whole
numbers. A position asked for before it arrived shows the last drawing until
then.

What the widget does (`explain`) is the info button beside the title, in the
tray and in the full view. The tray has no button for the assistant: it is
already open beside the document and knows what is selected.

It is closed until an item is clicked. Another item changes its contents in
place: the tray and the document do not move. Clicking a paragraph, or empty
page, leaves it as it was. Only its close button closes it. This is the same in
Doc and Visual mode.

A tray never opens on a formula.

## The full view

For the few widgets that need more room. The definition says so:

```jsonc
"full_view": { "title": "How line items work", "button": "See how lines are made",
               "sections": ["data", "price_book_lines", "settings", "outputs"] }
```

It takes the place of the toolbar, the document and the tray together, sliding
in; the conversation stays open on the left. **Back** returns to exactly what
was there: scroll, zoom, selection, tray and undo, because the document is
covered, not closed. It is not a dialog.

The sections are the editor library's; a definition names them and never
supplies interface code:

| Section | Shows |
|---|---|
| `data` | Every input: where it is read from (changeable), and its rows with the chosen sample |
| `price_book_lines` | Each generated line, its quantity rule in words, the measurements it uses, the result; sample measurements can be changed to test |
| `settings` | All settings, with room |
| `outputs` | What it publishes and the current values |

`calculation` is still accepted in older definitions and draws nothing: a
widget's steps are the info button beside the full view's title.

The assistant opens and closes it (`document_widget_open`) and is told which
one is on screen, so "why is this 34 bundles?" needs no more explaining.

**Do line items need one? Yes, to check, not to edit formulas.** A template has
no lines in it. Lines are made when a document is: the chosen pieces of work
(`params.scope_pieces`) each name a price book template; every product in it has
a quantity rule (measurements × numbers, waste, rounding); the rule is run on the
job's measurements (`params.measurements`) and priced (`generatePieceScope`),
which gives `params.scope_items`. So "where did this line come from" is a real
question with a many-part answer, too big for a tray. But the rule belongs to
the **price book**, which every proposal, scope and materials list shares.
Editing it inside one template would silently change all the others. The full
view therefore shows each rule working on test measurements, changes what
belongs to this widget (its data, columns, grouping), and sends a rule change to
the price book.

**Edit in price book.** Rules are view only here. Beside each is a button, for
people who may change the price book (`can_edit` from
`GET .../document-widgets/price-book`, the price book's own write permission).
It first says the change affects every proposal and materials list that uses the
rule, then opens the price book over the document at that item with its quantity
rule (`FirstMatePricebook.open({ itemId, quantityRule: true })`). Closing it
saves what was typed (`flush()`; half a formula is never saved) and the full
view reads the rules again, with everything else as it was. The assistant makes
the same change with the published `pricebook.item.calculation.set` action,
after the same warning and a yes, and the open full view reads the new result
after its reply.

## Versions and the library

- A version is immutable once published. A placed widget names its version, so a
  template, and every document made from it, keeps the one it was made with.
- A newer version reaches a template only when someone chooses it: the tray says
  "A newer version is available" with **Update**. Settings the new version no
  longer has are dropped and the tray says which.
- A library entry is one version of one widget (`line_items-1`), and the kind
  refuses a change to a published one; a new version is a new entry. Entries are
  written on dev with the config library tools like every other default.
- An organization's widget has a draft and published versions, like a template.
  Saved to the library means published and listed: it is offered in the widget
  section of every template, indefinitely. Retired ones leave the list and keep
  working where they are placed.

## Validation

`validateWidgetDefinition` refuses, with a sentence for each problem, a
definition that:

- explains itself in prose: a label over 40 characters, a setting's `help` (an
  info button) over 110, more than 4 `explain` steps or one over 140, or a full
  view with nothing but `calculation` (`TRAY_WORDS` in `widgets/definition.ts`);

- has no samples, fewer than two, or two that are the same;
- has no settings: every widget must offer something to change;
- has a setting with no default, or a look naming an unknown setting;
- has a sample that leaves out a required input;
- declares a signature or payment output;
- names an unpublished source, or a path outside the document's data.

Then it **runs** every sample with every look. A run fails the widget if it
throws, draws nothing, prints a key name or "undefined", prints an amount our
pricing did not produce, or leaves out a declared output. Nothing is saved to a
library that has not passed. `tests/document-widgets.test.ts` holds every
registered widget and every library template to the same rule.

## For the assistant

The same assistant edits templates and widgets. Its tools, beside the
`document_template_*` ones:

| Tool | |
|---|---|
| `document_widgets_list` | What can be placed: platform, library and this company's, with inputs and settings |
| `document_widget_read` | One definition in full, with its code |
| `document_widget_write` | Create or change one of the company's widgets (a draft). Validates and runs every sample; a refusal lists what to fix |
| `document_widget_view` | Pictures of it: a sample, a look, settings |
| `document_widget_publish` | Publish the draft to the company's library, when the person is happy with it |
| `document_widget_place` | Put a widget on the template, map its data, change settings or update its version |
| `document_widget_open` | Select an item, open its tray or full view, go back, or change the preview sample |

To change a platform or library widget beyond its settings, the assistant copies
it (`document_widget_write` with `copy_of`) and changes the copy. Line items can be
copied like any other.

Its working order: read what exists and prefer a setting or a copy to a new
widget; write the inputs and two or more real samples first; then code and
settings; look at every sample and look; place it; say what it did in a sentence
and point at the settings. It never writes sample values into a template, never
computes money, and never claims a widget signs or charges.

## Where things are

| | |
|---|---|
| `documents/widgets/definition.ts` | The schema, validation and gaps |
| `documents/widgets/run.ts` | Sandbox run, `ui`, `pricing`, the money check, cache |
| `documents/widgets/library.ts` | Finding a definition by `id@version`; the organization's store |
| `documents/widgets/registry.ts` | Server data for each placed widget |
| `documents/widget-assistant.ts` | The assistant's tools |
| `config-library/kinds/document_widget.ts` | The library kind |
| `libraries/doc-widgets/widget-previews.js` | Platform widgets' samples, looks and tray settings |
| `libraries/doc-editor/widget-tray.js` | The tray and the full view (one implementation, an option of the editor) |

Run `tests/document-widgets.test.ts` and
`tests/document-widget-tray-browser.test.ts` for changes here.

The assistant sees a widget as pictures and, in `to_fix`, in words: what goes past the widget's edge and which text does
not fit its column (`renderDocumentPageImages`, `layoutProblems`). A template's column is not the picture's width, so a
bar or column that should fill what is left uses `grow: true` (`ui.bar(share, { grow: true, start })` for timelines),
never a width worked out from the page.

The full view lies over the document only: the agent beside it stays visible and usable, and "Back to document" starts
the header row after the way back to the templates.
